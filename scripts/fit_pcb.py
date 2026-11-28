"""Train and calibrate on training normals, then evaluate the complete official PCB1 test split."""

import csv, hashlib, json, random, shutil, sys, time
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend import pcb

CACHE = ROOT / ".runtime/visa"
DEMO = ROOT / "fixtures/pcb1"
SEED = 20261128


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf8")


def read(path):
    return cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ranked(rows):
    return sorted(
        rows, key=lambda r: hashlib.sha256((str(SEED) + r["image"]).encode()).digest()
    )


def fit(train, cal):
    rng = np.random.default_rng(SEED)
    projection = None
    samples = []
    centers = []
    for row in train:
        feat = pcb.features(read(CACHE / row["image"]))
        if projection is None:
            projection = rng.normal(0, 1 / 8, (feat.shape[-1], 64)).astype(np.float32)
        vec = (feat @ projection).reshape(-1, 64)
        centers.append(vec.mean(axis=0))
        samples.append(vec[rng.choice(len(vec), 192, replace=False)])
    # Greedy farthest-first coreset on a fixed subsample of normal patches.
    pool = np.concatenate(samples)
    nearest = np.full(len(pool), np.inf)
    selected = []
    index = 0
    for _ in range(768):
        selected.append(index)
        delta = pool - pool[index]
        nearest = np.minimum(nearest, np.einsum("ij,ij->i", delta, delta))
        index = int(nearest.argmax())
    p = dict(
        bank=pool[selected], projection=projection, center=np.mean(centers, axis=0)
    )
    fields = []
    domains = []
    clarity = []
    for row in cal:
        field, domain, sharp = pcb.score_map(read(CACHE / row["image"]), p)
        fields.append(field)
        domains.append(domain)
        clarity.append(sharp)
    p.update(
        cutoff=np.quantile([f.max() for f in fields], 0.95),
        pixel_cutoff=np.quantile(fields, 0.999),
        domain_max=max(domains) * 1.8,
        sharp_min=min(clarity) * 0.18,
    )
    np.savez_compressed(pcb.MODEL / "pcb1-bank.npz", **p)


def label(row):
    return row["label"] == "anomaly"


def main():
    cv2.setNumThreads(2)
    rows = [
        r
        for r in csv.DictReader((CACHE / "split.csv").read_text().splitlines())
        if r["object"] == "pcb1"
    ]
    normals = ranked([r for r in rows if r["split"] == "train" and not label(r)])
    train, cal = normals[:64], normals[64:96]
    test = ranked([r for r in rows if r["split"] == "test"])
    picks = [
        r
        for val in (True, False)
        for r in [row for row in test if label(row) == val][:6]
    ]
    assert len(picks) == 12
    DEMO.mkdir(parents=True, exist_ok=True)
    dump(
        DEMO / "selection.json",
        dict(
            seed=SEED,
            train=[r["image"] for r in train],
            calibration=[r["image"] for r in cal],
            demo=[r["image"] for r in picks],
        ),
    )
    fit(train, cal)
    scores = []
    labels = []
    times = []
    ious = []
    counts = {"tp": 0, "fp": 0, "tn": 0, "fn": 0, "uncertain": 0}
    results = []
    measurements = []
    extra = set()
    for row in test:
        src = CACHE / row["image"]
        img = read(src)
        tic = time.perf_counter()
        info, heat, mask = pcb.infer(img)
        elapsed = (time.perf_counter() - tic) * 1000
        score = info["score"]
        yes = label(row)
        pred = info["status"] == "candidate"
        truth = read(CACHE / row["mask"])[:, :, 0] > 0 if yes else None
        if yes:
            guess = mask > 0 if pred else np.zeros_like(mask, bool)
            ious.append(
                np.count_nonzero(guess & truth)
                / max(1, np.count_nonzero(guess | truth))
            )
        outcome = (
            "uncertain"
            if info["status"] == "uncertain"
            else (("tp" if yes else "fp") if pred else ("fn" if yes else "tn"))
        )
        counts[outcome] += 1
        measurements.append(
            dict(
                image=row["image"],
                label=row["label"],
                status=info["status"],
                outcome=outcome,
                score=score,
                iou=round(ious[-1], 6) if yes else None,
                ms=round(elapsed, 1),
            )
        )
        scores.append(score)
        labels.append(yes)
        times.append(elapsed)
        if row not in picks and (outcome not in ("fp", "fn") or outcome in extra):
            continue
        if row not in picks:
            extra.add(outcome)
        case = ("a" if yes else "n") + src.stem
        folder = DEMO / case
        folder.mkdir(exist_ok=True)
        shutil.copyfile(src, folder / "photo.jpg")
        if yes:
            cv2.imwrite(str(folder / "truth.png"), np.uint8(truth) * 255)
        cv2.imwrite(str(folder / "heat.png"), heat)
        cv2.imwrite(
            str(folder / "thumb.jpg"),
            cv2.resize(img, (180, round(180 * img.shape[0] / img.shape[1]))),
        )
        results.append(
            dict(
                id=case,
                source=row["image"],
                mask_source=row["mask"],
                sha256=digest(src),
                label=row["label"],
                width=img.shape[1],
                height=img.shape[0],
                outcome=outcome,
                demo=row in picks,
                **info,
            )
        )
    a = np.array(scores)[labels]
    n = np.array(scores)[~np.array(labels)]
    metrics = dict(
        dataset="VisA PCB1",
        method="SqueezeNet · PatchCore-style 768-patch coreset",
        seed=SEED,
        train=len(train),
        calibration=len(cal),
        test=len(test),
        normal=len(n),
        anomaly=len(a),
        auc=float(((a[:, None] > n).mean() + 0.5 * (a[:, None] == n).mean())),
        mean_iou=float(np.mean(ious)),
        median_ms=float(np.median(times)),
        **counts,
    )
    results.sort(
        key=lambda v: (
            not v["demo"],
            next((i for i, r in enumerate(picks) if r["image"] == v["source"]), 99),
        )
    )
    dump(DEMO / "catalog.json", dict(cases=results, metrics=metrics))
    dump(DEMO / "test-results.json", measurements)
    print(metrics, flush=True)


if __name__ == "__main__":
    main()
