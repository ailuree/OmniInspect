"""Score the five synthetic fixtures against their known layouts and time local measurements."""

from pathlib import Path
from statistics import median
import sys
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.vision import decode, measure

root = Path(__file__).resolve().parents[1] / "fixtures"
cases = {
    "aligned": ["ok"] * 4,
    "misplaced": ["ok", "ok", "ok", "misplaced"],
    "occluded": ["ok", "ok", "ok", "unknown"],
    "uncalibrated": ["unknown"] * 4,
    "rotated": ["ok"] * 4,
}

for name, expected in cases.items():
    raw = (root / (name + ".png")).read_bytes()
    times = []
    for _ in range(5):
        start = perf_counter()
        findings = measure(decode(raw))
        times.append((perf_counter() - start) * 1000)
    passed = [it["status"] for it in findings] == expected + ["unknown"]
    print(f"{name:14} {'PASS' if passed else 'FAIL'}  median={median(times):.1f} ms")
    if not passed:
        sys.exit(1)
