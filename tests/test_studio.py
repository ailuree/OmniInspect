import hashlib
import json
import time

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend import studio, pcb


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("OMNIINSPECT_DATA", str(tmp_path))
    with TestClient(app) as client:
        yield client


def wait_ready(api, key):
    for _ in range(200):
        d = api.get("/studio/jobs/" + key).json()
        if d["state"] == "ready":
            return d
        assert d["state"] != "failed", d
        time.sleep(0.05)
    pytest.fail("worker timeout")


def test_locked_real_samples(api):
    catalog = api.get("/studio/cases").json()
    selected = [c for c in catalog["cases"] if c["demo"]]
    assert len(selected) == 12 and sum(c["label"] == "normal" for c in selected) == 6
    manifest = json.loads((studio.CASES / "selection.json").read_text())
    assert not set(manifest["train"]) & set(manifest["calibration"])
    assert not (set(manifest["train"]) | set(manifest["calibration"])) & set(
        manifest["demo"]
    )
    for c in selected:
        raw = api.get(f"/studio/cases/{c['id']}/photo").content
        assert hashlib.sha256(raw).hexdigest() == c["sha256"]
    m = catalog["metrics"]
    assert m["tp"] + m["fp"] + m["tn"] + m["fn"] + m["uncertain"] == m["test"] == 200


def test_inference_without_ground_truth(api, tmp_path, monkeypatch):
    c = studio.catalog()["cases"][0]
    raw = (studio.CASES / c["id"] / "photo.jpg").read_bytes()
    # Make the entire dataset catalogue, labels and masks unavailable to the worker.
    monkeypatch.setattr(studio, "CASES", tmp_path / "absent")
    r = api.post(
        "/studio/jobs",
        data={"note": "请复查右上角"},
        files={"file": ("board.jpg", raw, "image/jpeg")},
    )
    assert r.status_code == 202, r.text
    key = r.json()["id"]
    d = wait_ready(api, key)
    f = d["frames"][0]
    assert f["focus"]["label"] == "右上"
    path = "/studio/jobs/" + key
    body = {
        "revision": d["revision"],
        "decision": "reshoot",
        "text": "请补拍焊点",
        "index": 0,
    }
    checked = api.patch(path, json=body).json()
    assert checked["reviews"][-1]["reason"] == "请补拍焊点"
    assert api.patch(path, json=body).status_code == 409
    old = api.get(path + f"/reports/{d['revision']}/json").json()
    assert old["reviews"] == [] and old["revision"] == d["revision"]
    assert api.get(path + f"/reports/{checked['revision']}/png").content.startswith(
        b"\x89PNG"
    )
    png = path + f"/reports/{checked['revision']}/png"
    binary = api.get(png, params={"binary": True})
    assert binary.headers["content-type"] == "application/octet-stream"
    assert binary.content == api.get(png).content
    assert api.get(png).content.startswith(b"\x89PNG")
    assert api.get(path + "/media/truth.png").status_code == 404


def test_unrelated_input_and_validation(api):
    img = np.zeros((350, 400, 3), np.uint8)
    assert pcb.infer(img)[0]["status"] == "uncertain"
    assert (
        api.post("/studio/jobs", files={"file": ("empty.jpg", b"x")}).status_code == 422
    )
    assert api.post("/studio/jobs", data={"case": "unknown"}).status_code == 404


def test_resume_uses_persisted_frames(api):
    key = api.post(
        "/studio/jobs", data={"case": studio.catalog()["cases"][0]["id"]}
    ).json()["id"]
    d = wait_ready(api, key)
    original = d["frames"][0]
    d["state"] = "running"
    studio.persist(d)
    studio.WAKE.set()
    resumed = wait_ready(api, key)
    assert resumed["frames"] == [original]
    assert sum(e["tool"] == "patch_memory" for e in resumed["events"]) == 1


def test_spoken_summary_identifies_the_reviewed_region_and_video_timestamp():
    from backend.exports import summary

    doc = {
        "kind": "video",
        "frames": [{"index": 48, "ms": 2000, "status": "candidate"}],
        "reviews": [
            {"index": 48, "region": 0, "decision": "dismissed", "reason": "反光"}
        ],
    }
    assert "2.000 秒 · 区域 R01" in summary(doc)
    doc["reviews"][0]["region"] = None
    assert "2.000 秒 · 整图" in summary(doc)
