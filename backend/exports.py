"""Create artifacts from one immutable revision of a reviewed inspection."""

import html
import json
import os
import subprocess
import threading
import uuid
from pathlib import Path
from typing import Literal

from fastapi import HTTPException
from fastapi.responses import FileResponse
from PIL import Image, ImageDraw, ImageFont

from .studio import ROOT, STATES, connect, directory, router
from contextlib import closing

EXPORT_LOCK = threading.Lock()
DECISIONS = {"confirmed": "确认异常", "dismissed": "驳回疑点", "reshoot": "要求补拍"}


def review_target(d, review):
    region = review.get("region")
    target = "整图" if region is None else f"区域 R{region + 1:02}"
    if d["kind"] == "video":
        frame = next(f for f in d["frames"] if f["index"] == review["index"])
        return f"{frame['ms'] / 1000:.3f} 秒 · {target}"
    return target


def summary(d):
    count = sum(f["status"] == "candidate" for f in d["frames"])
    unknown = sum(f["status"] == "uncertain" for f in d["frames"])
    msg = f"本次巡检共检查 {len(d['frames'])} 张影像，其中 {count} 张发现疑似异常，{unknown} 张需要补拍。"
    if d["reviews"]:
        last = d["reviews"][-1]
        reason = last["reason"].strip()
        msg += f"最近一次人工复核对象为{review_target(d, last)}，结论为{DECISIONS[last['decision']]}。依据：{reason}"
        if not reason.endswith(("。", "！", "？", ".", "!", "?")):
            msg += "。"
    else:
        msg += "尚待人工复核。"
    return msg


def annotation(d, frame):
    folder = directory(d["id"])
    with Image.open(folder / f"frame-{frame['index']}.jpg") as im:
        img = im.convert("RGBA")
    with Image.open(folder / f"heat-{frame['index']}.png") as im:
        img.alpha_composite(im.convert("RGBA"))
    draw = ImageDraw.Draw(img)
    for i, (x, y, r, b) in enumerate(frame["regions"], 1):
        box = [
            int(x * img.width),
            int(y * img.height),
            int(r * img.width),
            int(b * img.height),
        ]
        draw.rectangle(box, outline="#ffae49", width=max(2, img.width // 350))
        draw.text(
            (box[0], box[1]),
            f"R{i:02}",
            fill="white",
            stroke_width=2,
            stroke_fill="black",
            font_size=20,
        )
    sheet = Image.new("RGB", (img.width, img.height + 40), "#142337")
    sheet.paste(img.convert("RGB"))
    review = next(
        (r for r in reversed(d["reviews"]) if r["index"] == frame["index"]),
        None,
    )
    caption = "pending"
    if review:
        region = review.get("region")
        scope = "whole frame" if region is None else f"R{region + 1:02}"
        caption = f"{scope} / {review['decision']}"
    ImageDraw.Draw(sheet).text(
        (10, img.height + 9),
        f"PCB1  |  rev {d['revision']}  |  {frame['ms']} ms  |  {frame['status']}  |  review: {caption}",
        fill="white",
        font_size=16,
    )
    return sheet


def pdf(d, folder, path):
    esc = lambda s: html.escape(str(s))
    sections = []
    for f in d["frames"]:
        thumb = folder / f"evidence-{f['index']}.jpg"
        im = annotation(d, f)
        im.thumbnail((900, 600))
        im.save(thumb, quality=82)
        sections.append(
            f'<section><h3>证据 {f["index"]} · {f["ms"] / 1000:.3f} 秒</h3><img src="{thumb.name}"><p>{STATES[f["status"]]} · 分数 {f["score"]:.4f} · 阈值 {f["threshold"]:.4f}</p></section>'
        )
    rows = "".join(
        f"<li>{review_target(d, r)} · {DECISIONS[r['decision']]} · {esc(r['reason'])}</li>"
        for r in d["reviews"]
    )
    source = (
        "用户本机上传"
        if not d["case"]
        else "Amazon VisA · PCB1 · CC BY 4.0 · " + d["case"]
    )
    body = f"""<!doctype html><meta charset=utf-8><style>@page{{size:A4;margin:16mm}}body{{font:14px 'Microsoft YaHei', sans-serif;color:#1f303c}}h1{{font-size:30px}}img{{max-height:340px;max-width:100%}}section{{break-inside:avoid;border-top:1px solid #ccd2d7}}small{{color:#596879}}</style><h1>电路板巡检报告</h1><p>{esc(d["title"])} · 修订 {d["revision"]} · {esc(d["created"])}</p><small>{esc(source)} · SqueezeNet / PatchCore 局部特征</small><h2>复核摘要</h2><p>{esc(summary(d))}</p><p>巡检说明：{esc(d["note"])} {esc(d["transcript"] or "")}</p><ul>{rows}</ul>{"".join(sections)}"""
    page = folder / "report.html"
    page.write_text(body, encoding="utf8")
    subprocess.run(
        ["node", str(ROOT / "web/tools/pdf.mjs"), str(page), str(path)],
        check=True,
        timeout=75,
        capture_output=True,
    )


@router.get("/jobs/{key}/revisions")
def revisions(key: str):
    with closing(connect()) as con:
        return [
            r[0]
            for r in con.execute(
                "SELECT rev FROM snapshots WHERE id=? ORDER BY rev DESC", (key,)
            )
        ]


@router.get("/jobs/{key}/reports/{rev}/{kind}")
def export(
    key: str,
    rev: int,
    kind: Literal["png", "wav", "pdf", "json"],
    index: int | None = None,
    binary: bool = False,
):
    base = directory(key)
    with closing(connect()) as c:
        row = c.execute(
            "SELECT doc FROM snapshots WHERE id=? AND rev=?", (key, rev)
        ).fetchone()
    if row is None:
        raise HTTPException(404, "找不到此版本的报告")
    d = json.loads(row[0])
    folder = base / "reports" / str(rev) / "scoped"
    folder.mkdir(parents=True, exist_ok=True)
    frame = (
        next((f for f in d["frames"] if f["index"] == index), None)
        if index is not None
        else max(d["frames"], key=lambda f: f["score"])
    )
    if frame is None:
        raise HTTPException(422, "请选择已有证据帧")
    target = folder / (
        f"frame-{frame['index']}.png" if kind == "png" else "report." + kind
    )
    with EXPORT_LOCK:
        if not target.exists():
            temp = folder / ("building-" + uuid.uuid4().hex + "." + kind)
            try:
                if kind == "json":
                    temp.write_text(
                        json.dumps(d, ensure_ascii=False, indent=2), encoding="utf8"
                    )
                elif kind == "png":
                    annotation(d, frame).save(temp)
                elif kind == "pdf":
                    pdf(d, folder, temp)
                else:
                    source = folder / "speech.txt"
                    source.write_text(summary(d), encoding="utf-8-sig")
                    subprocess.run(
                        [
                            "powershell.exe",
                            "-NoProfile",
                            "-ExecutionPolicy",
                            "Bypass",
                            "-File",
                            str(ROOT / "scripts/speak.ps1"),
                            str(source),
                            str(temp),
                        ],
                        capture_output=True,
                        check=True,
                        timeout=80,
                    )
                temp.replace(target)
            except (OSError, subprocess.SubprocessError) as exc:
                raise HTTPException(
                    503, "生成失败，请检查本机浏览器或中文语音后单独重试"
                ) from exc
            finally:
                temp.unlink(missing_ok=True)
    if binary:
        # JavaScript saves the bytes using the file extension. Keep native playback
        # and direct attachment downloads on the default representation.
        return FileResponse(target, media_type="application/octet-stream")
    return FileResponse(target, filename=f"PCB-{key[:6]}-v{rev}-{target.name}")
