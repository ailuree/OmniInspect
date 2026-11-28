"""Resume the official VisA archive by range; publish only the 12 selected cases."""

import csv
import hashlib
import io
import subprocess
import tarfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import httpx

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".runtime/visa"
URL = "https://amazon-visual-anomaly.s3.us-west-2.amazonaws.com/VisA_20220922.tar"
CSV = (
    "https://raw.githubusercontent.com/amazon-science/spot-diff/main/split_csv/1cls.csv"
)
SIZE = 1929840640
BLOCK = 2**22


def fetch(url, start=None, end=None):
    for attempt in range(8):
        try:
            if attempt % 2 == 0:
                source = url.replace(
                    "amazon-visual-anomaly.s3.us-west-2.amazonaws.com",
                    "s3.us-west-2.amazonaws.com/amazon-visual-anomaly",
                )
                args = ["curl", "-fsSL", "--connect-timeout", "10", "--max-time", "65"]
                if start is not None:
                    args += ["--range", f"{start}-{end}"]
                res = subprocess.run([*args, source], capture_output=True)
                if res.returncode == 0 and (
                    start is None or len(res.stdout) == end - start + 1
                ):
                    return res.stdout
            with httpx.Client(
                timeout=45, trust_env=attempt % 3 == 2, follow_redirects=True
            ) as client:
                headers = {"Range": f"bytes={start}-{end}"} if start is not None else {}
                r = client.get(url, headers=headers)
                r.raise_for_status()
                if headers and (
                    r.status_code != 206
                    or not r.headers.get("Content-Range", "").startswith(
                        f"bytes {start}-{end}/"
                    )
                    or len(r.content) != end - start + 1
                ):
                    raise ValueError("range mismatch")
                return r.content
        except (httpx.HTTPError, ValueError):
            if attempt == 7:
                raise
            time.sleep(1)


def block(i):
    folder = CACHE / "blocks"
    folder.mkdir(parents=True, exist_ok=True)
    p = folder / str(i)
    start = i * BLOCK
    end = min(start + BLOCK, SIZE) - 1
    if not p.exists() or p.stat().st_size != end - start + 1:
        payload = fetch(URL, start, end)
        tmp = p.with_suffix(".part")
        tmp.write_bytes(payload)
        tmp.replace(p)
    return p


def headers(buf):
    for j in range(0, len(buf) - 512, 512):
        if buf[j + 257 : j + 262] != b"ustar":
            continue
        try:
            h = tarfile.TarInfo.frombuf(buf[j : j + 512], "utf8", "strict")
        except (ValueError, tarfile.HeaderError, UnicodeError):
            continue
        yield j, h


def category(i):
    for off, h in headers(block(i).read_bytes()):
        return h.name.split("/")[0]
    raise ValueError("archive block without headers")


def prepare():
    CACHE.mkdir(parents=True, exist_ok=True)
    manifest = CACHE / "split.csv"
    if not manifest.exists():
        manifest.write_bytes(fetch(CSV))
    # Categories are stored in alphabetic order in the 2022 tar.
    total = (SIZE + BLOCK - 1) // BLOCK

    def boundary(after):
        lo, hi = 0, total
        while lo < hi:
            mid = (lo + hi) // 2
            name = category(mid)
            if name < "pcb1" or (after and name == "pcb1"):
                lo = mid + 1
            else:
                hi = mid
        return lo

    first = max(0, boundary(False) - 1)
    last = min(total, boundary(True) + 1)
    print("PCB archive blocks", first, last, flush=True)
    with ThreadPoolExecutor(10) as pool:
        paths = list(pool.map(block, range(first, last)))
    data = b"".join(p.read_bytes() for p in paths)
    for off, h in headers(data):
        if not h.isfile() or not h.name.startswith("pcb1/"):
            continue
        rel = Path(h.name)
        if ".." in rel.parts:
            raise ValueError("invalid member")
        out = CACHE / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(data[off + 512 : off + 512 + h.size])
    rows = [
        r
        for r in csv.DictReader(manifest.read_text().splitlines())
        if r["object"] == "pcb1"
    ]
    for r in rows:
        for col in ("image", "mask"):
            if r[col] and not (CACHE / r[col]).is_file():
                raise ValueError("Missing " + r[col])
    print("Verified members for", len(rows), "PCB1 images", flush=True)


if __name__ == "__main__":
    prepare()
