"""PatchCore-style normal patch memory. This module only reads deployed model weights."""

from functools import lru_cache
from pathlib import Path
from threading import Lock

import cv2
import numpy as np

MODEL = Path(__file__).resolve().parents[1] / "models"
LOCK = Lock()
SIZE = 384
LAYERS = ["onnx_node!squeezenet0_concat1", "onnx_node!squeezenet0_concat3"]


@lru_cache(maxsize=1)
def network():
    return cv2.dnn.readNetFromONNX(str(MODEL / "squeezenet.onnx"))


def features(bgr):
    rgb = (
        cv2.cvtColor(
            cv2.resize(bgr, (SIZE, SIZE), interpolation=cv2.INTER_AREA),
            cv2.COLOR_BGR2RGB,
        ).astype("float32")
        / 255
    )
    rgb = (rgb - np.float32([0.485, 0.456, 0.406])) / np.float32([0.229, 0.224, 0.225])
    with LOCK:
        net = network()
        net.setInput(rgb.transpose(2, 0, 1)[None].copy())
        levels = net.forward(LAYERS)
    h, w = levels[0].shape[2:]
    patches = []
    for level in levels:
        layer = level[0].transpose(1, 2, 0).copy()
        local = cv2.blur(layer, (3, 3))
        if local.shape[:2] != (h, w):
            local = cv2.resize(local, (w, h))
        local /= np.maximum(np.linalg.norm(local, axis=2, keepdims=True), 1e-6)
        patches.append(local)
    return np.concatenate(patches, axis=2)


@lru_cache(maxsize=1)
def parameters():
    with np.load(MODEL / "pcb1-bank.npz") as f:
        return {k: f[k] for k in f}


def distances(patches, bank):
    h, w, d = patches.shape
    matches = cv2.BFMatcher(cv2.NORM_L2).match(patches.reshape(-1, d).copy(), bank)
    out = np.empty(h * w, np.float32)
    for m in matches:
        out[m.queryIdx] = m.distance
    return cv2.GaussianBlur(out.reshape(h, w), (3, 3), 0.65)


def score_map(bgr, p):
    patches = features(bgr) @ p["projection"]
    field = distances(patches, p["bank"])
    domain = float(np.linalg.norm(patches.mean(axis=(0, 1)) - p["center"]))
    sharp = float(
        cv2.Laplacian(
            cv2.resize(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY), (384, 384)), cv2.CV_32F
        ).var()
    )
    return field, domain, sharp


def infer(bgr):
    p = parameters()
    field, domain, sharp = score_map(bgr, p)
    score = float(field.max())
    threshold = float(p["cutoff"])
    reject = domain > float(p["domain_max"]) or sharp < float(p["sharp_min"])
    status = "uncertain" if reject else ("candidate" if score > threshold else "clear")
    h, w = bgr.shape[:2]
    heat = cv2.resize(field, (w, h))
    mask = np.uint8(heat > float(p["pixel_cutoff"])) * 255
    regions = []
    if status == "candidate":
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in sorted(contours, key=cv2.contourArea, reverse=True)[:5]:
            x, y, r, b = cv2.boundingRect(c)
            regions.append([x / w, y / h, (x + r) / w, (y + b) / h])
    intensity = np.clip((heat / float(p["pixel_cutoff"]) - 0.70) / 0.55, 0, 1)
    layer = np.zeros((h, w, 4), np.uint8)
    layer[:, :, :3] = (24, 96, 255)
    layer[:, :, 3] = 0 if reject else np.uint8(205 * intensity)
    return (
        {
            "status": status,
            "score": round(score, 5),
            "threshold": round(threshold, 5),
            "regions": regions,
            "quality": "外观与参考板差异较大或影像模糊，请补拍"
            if reject
            else "参考外观校验通过",
        },
        layer,
        mask,
    )
