"""Measurements use marker centres in the plane of the calibrated four-slot tray."""

from io import BytesIO

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

DICTIONARY = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
TEMPLATE = [
    (11, "相机机身标签", "左上"),
    (12, "电池标签", "右上"),
    (13, "线缆标签", "左下"),
    (17, "接收器袋标签", "右下"),
]
SLOTS = ["左上", "右上", "左下", "右下"]
MAX_BYTES = 8 * 1024 * 1024


def decode(data):
    if not data or len(data) > MAX_BYTES:
        raise ValueError("请选择 8 MB 以内的 JPEG 或 PNG 照片")
    try:
        with Image.open(BytesIO(data)) as im:
            if im.format not in {"JPEG", "PNG"} or im.width * im.height > 16_000_000:
                raise ValueError("仅支持 1600 万像素以内的 JPEG 或 PNG")
            return np.array(ImageOps.exif_transpose(im).convert("RGB"))
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise ValueError("无法读取这张图片，请换一张照片") from exc


def measure(rgb):
    corners, ids, _ = cv2.aruco.ArucoDetector(DICTIONARY).detectMarkers(
        cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    )
    height, width = rgb.shape[:2]
    detections = {}
    duplicates = set()
    for marker, polygon in zip([] if ids is None else ids.ravel(), corners):
        key = int(marker)
        if key in detections:
            duplicates.add(key)
        detections[key] = polygon.reshape(4, 2)
    for key in duplicates:
        detections.pop(key)
    transform = None
    if all(key in detections for key in range(4)):
        anchors = np.float32([detections[key].mean(axis=0) for key in range(4)])
        if cv2.isContourConvex(anchors) and cv2.contourArea(anchors) > 400:
            transform = cv2.getPerspectiveTransform(
                anchors, np.float32([[0, 0], [1, 0], [1, 1], [0, 1]])
            )
    items = []
    for key, name, expected in TEMPLATE:
        polygon = detections.get(key)
        observed = None
        box = None
        if polygon is not None:
            low, high = polygon.min(axis=0), polygon.max(axis=0)
            box = [
                round(float(v), 5)
                for v in (*(low / [width, height]), *(high / [width, height]))
            ]
            if transform is not None:
                x, y = cv2.perspectiveTransform(
                    polygon.mean(axis=0).reshape(1, 1, 2), transform
                )[0, 0]
                if 0 < x < 1 and 0 < y < 1 and min(abs(x - 0.5), abs(y - 0.5)) > 0.035:
                    observed = SLOTS[int(y > 0.5) * 2 + int(x > 0.5)]
        status = (
            "unknown"
            if observed is None
            else ("ok" if observed == expected else "misplaced")
        )
        hint = (
            f"请拍清 {key} 号标签和箱体四角"
            if status == "unknown"
            else f"请将 {key} 号标签对应物品放回{expected}格"
            if status == "misplaced"
            else "格位符合清单"
        )
        items.append(
            dict(
                key=str(key),
                name=name,
                expected=expected,
                observed=observed,
                status=status,
                bbox=box,
                hint=hint,
            )
        )
    items.append(
        dict(
            key="contents",
            name="袋内接收器",
            expected="实物可见",
            observed=None,
            status="unknown",
            bbox=None,
            hint="请打开收纳袋补拍，由复核人确认实物",
        )
    )
    return items


def jpeg(rgb):
    buf = BytesIO()
    Image.fromarray(rgb).save(buf, format="JPEG", quality=92)
    return buf.getvalue()
