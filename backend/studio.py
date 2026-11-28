"""Single-worker, resumable PCB inspection for the local workstation."""

import json
import re
import shutil
import sqlite3
import subprocess
import threading
import uuid
from contextlib import closing
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Literal

import cv2
import numpy as np
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from . import pcb
from .vision import decode


def runtime():
    from .main import runtime as data_path

    return data_path()


router = APIRouter(prefix="/studio")
ROOT = Path(__file__).resolve().parents[1]
CASES = ROOT / "fixtures/pcb1"
STOP = threading.Event()
WAKE = threading.Event()
THREAD = None
STATES = {"candidate": "疑似异常", "clear": "未检出异常", "uncertain": "待补拍"}


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def directory(key):
    if not re.fullmatch("[a-f0-9]{32}", key):
        raise HTTPException(404)
    return runtime() / "studio" / key


def connect():
    con = sqlite3.connect(runtime() / "studio.sqlite", timeout=15)
    con.execute(
        "CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, state TEXT, rev INTEGER, doc TEXT)"
    )
    con.execute(
        "CREATE TABLE IF NOT EXISTS snapshots(id TEXT,rev INTEGER,doc TEXT,PRIMARY KEY(id,rev))"
    )
    return con


def load(key):
    with closing(connect()) as con:
        r = con.execute("SELECT doc FROM jobs WHERE id=?", (key,)).fetchone()
    if not r:
        raise HTTPException(404, "任务不存在")
    return json.loads(r[0])


def persist(d, new=False):
    old = d["revision"]
    d["revision"] += 1
    raw = json.dumps(d, ensure_ascii=False)
    with closing(connect()) as con, con:
        if new:
            con.execute(
                "INSERT INTO jobs VALUES(?,?,?,?)",
                (d["id"], d["state"], d["revision"], raw),
            )
        elif not con.execute(
            "UPDATE jobs SET state=?,rev=?,doc=? WHERE id=? AND rev=?",
            (d["state"], d["revision"], raw, d["id"], old),
        ).rowcount:
            raise HTTPException(409, "任务已更新，请重新打开")
        if d["state"] == "ready":
            con.execute(
                "INSERT INTO snapshots VALUES(?,?,?)", (d["id"], d["revision"], raw)
            )
    return d


def event(d, tool, detail):
    d["events"].append(dict(tool=tool, detail=detail, time=stamp()))


def catalog():
    return json.loads((CASES / "catalog.json").read_text(encoding="utf8"))


def case_of(key):
    case = next((v for v in catalog()["cases"] if v["id"] == key), None)
    if not case:
        raise HTTPException(404, "案例不存在")
    return case


@router.get("/cases")
def cases():
    return catalog()


@router.get("/cases/{key}/{kind}")
def case_asset(key: str, kind: Literal["photo", "thumb", "heat", "truth"]):
    case = case_of(key)
    if kind == "truth" and not case["mask_source"]:
        raise HTTPException(404)
    return FileResponse(
        CASES / key / (kind + (".jpg" if kind in ("photo", "thumb") else ".png"))
    )


def run(args, timeout=60):
    res = subprocess.run(args, capture_output=True, timeout=timeout)
    if res.returncode:
        raise ValueError("媒体处理失败：" + Path(args[0]).name)
    return res.stdout


def probe(path):
    return json.loads(
        run(
            [
                "ffprobe",
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-show_format",
                "-show_streams",
                "-of",
                "json",
                str(path),
            ]
        )
    )


def store_upload(upload, path, limit):
    size = 0
    with path.open("wb") as f:
        while chunk := upload.file.read(1024 * 1024):
            size += len(chunk)
            if size > limit:
                raise ValueError("文件超过大小限制")
            f.write(chunk)
    if size == 0:
        raise ValueError("文件为空")


def duration(info):
    return float(info["format"].get("duration", 0))


def frame_times(path):
    doc = json.loads(
        run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_frames",
                "-show_entries",
                "frame=best_effort_timestamp_time",
                "-of",
                "json",
                str(path),
            ]
        )
    )
    ts = [float(f["best_effort_timestamp_time"]) for f in doc["frames"]]
    if not ts:
        raise ValueError("视频缺少可定位的帧")
    return [round((v - ts[0]) * 1000) for v in ts]


@lru_cache(maxsize=1)
def transcriber():
    from faster_whisper import WhisperModel

    local = ROOT / ".runtime/whisper-tiny"
    name = str(local) if (local / "model.bin").is_file() else "tiny"
    return WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=2)


def transcribe(path):
    import wave

    # Ingest already normalized the recording to mono, 16 kHz signed PCM.
    with wave.open(str(path), "rb") as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (
            16000,
            1,
            2,
        ):
            raise ValueError("转写输入需要单声道 16 kHz PCM")
        samples = (
            np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2").astype(
                np.float32
            )
            / 32768
        )
    segments, _ = transcriber().transcribe(
        samples, language="zh", beam_size=3, condition_on_previous_text=False
    )
    return "".join(s.text for s in segments).strip()


@router.post("/jobs", status_code=202)
def submit(
    case: str | None = Form(None),
    file: UploadFile | None = File(None),
    voice: UploadFile | None = File(None),
    note: str = Form("", max_length=500),
    consult: bool = Form(False),
):
    if bool(case) == bool(file):
        raise HTTPException(422, "请选择一个案例或上传素材")
    key = uuid.uuid4().hex
    folder = directory(key)
    folder.mkdir(parents=True)
    try:
        kind = "photo"
        filename = "photo.jpg"
        seconds = None
        if case:
            c = case_of(case)
            shutil.copyfile(CASES / c["id"] / "photo.jpg", folder / filename)
        else:
            is_video = (file.filename or "").lower().endswith(".mp4")
            kind = "video" if is_video else "photo"
            filename = "source.mp4" if is_video else "photo.jpg"
            store_upload(file, folder / filename, (40 if is_video else 8) * 1024**2)
            if is_video:
                info = probe(folder / filename)
                seconds = duration(info)
                stream = next(
                    (s for s in info["streams"] if s["codec_type"] == "video"), {}
                )
                if (
                    not 0 < seconds <= 30.1
                    or stream.get("codec_name") != "h264"
                    or stream.get("width", 0) * stream.get("height", 0) > 8294400
                ):
                    raise ValueError("请选择 30 秒以内的 H.264 MP4 视频")
            else:
                rgb = decode((folder / filename).read_bytes())
                cv2.imwrite(
                    str(folder / filename), cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
                )
        if voice:
            store_upload(voice, folder / "voice.input", 5 * 1024**2)
            meta = probe(folder / "voice.input")
            if not any(s["codec_type"] == "audio" for s in meta["streams"]):
                raise ValueError("语音文件没有音轨")
            # Browser WebM recordings can omit duration; cap decoded samples as well.
            pcm = run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-i",
                    str(folder / "voice.input"),
                    "-t",
                    "31",
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-f",
                    "s16le",
                    "pipe:1",
                ]
            )
            if len(pcm) > 30 * 32000 or not pcm:
                raise ValueError("语音说明限 30 秒")
            import wave

            with wave.open(str(folder / "voice.wav"), "wb") as out:
                out.setparams((1, 2, 16000, 0, "NONE", ""))
                out.writeframes(pcm)
        d = dict(
            id=key,
            revision=0,
            created=stamp(),
            kind=kind,
            case=case,
            filename=filename,
            duration=seconds,
            title=f"PCB1 / {case}" if case else Path(file.filename or "巡检").name[:80],
            state="queued",
            note=note,
            voice=bool(voice),
            consult=consult,
            transcript=None,
            frames=[],
            events=[],
            reviews=[],
            decision=None,
            detector="PCB1 / SqueezeNet 1.1 / patch memory v0.2.0",
            provenance=dict(
                dataset="Amazon VisA",
                member=c["source"],
                sha256=c["sha256"],
                license="CC BY 4.0",
                url="https://registry.opendata.aws/visa/",
            )
            if case
            else {"dataset": None, "type": "local_upload"},
        )
        event(d, "ingest", "素材已保存")
        persist(d, True)
    except Exception as e:
        shutil.rmtree(folder, ignore_errors=True)
        if isinstance(e, HTTPException):
            raise
        raise HTTPException(422, str(e)[:180]) from e
    WAKE.set()
    return d


def frame_record(d, i, ms):
    folder = directory(d["id"])
    dest = folder / f"frame-{i}.jpg"
    if d["kind"] == "video":
        run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-threads",
                "1",
                "-i",
                str(folder / d["filename"]),
                "-vf",
                f"select=eq(n\\,{i})",
                "-frames:v",
                "1",
                "-q:v",
                "2",
                str(dest),
            ]
        )
    else:
        shutil.copyfile(folder / d["filename"], dest)
    img = cv2.imread(str(dest))
    result, heat, mask = pcb.infer(img)
    cv2.imwrite(str(folder / f"heat-{i}.png"), heat)
    frame = dict(index=i, ms=ms, width=img.shape[1], height=img.shape[0], **result)
    note = d["note"] + " " + (d["transcript"] or "")
    for words, x, y in [
        (("右上", "upper right"), 0.5, 0),
        (("左上", "upper left"), 0, 0),
        (("右下", "lower right"), 0.5, 0.5),
        (("左下", "lower left"), 0, 0.5),
    ]:
        if any(s in note.lower() for s in words):
            h, w = mask.shape
            area = mask[
                int(y * h) : int((y + 0.5) * h), int(x * w) : int((x + 0.5) * w)
            ]
            frame["focus"] = dict(
                box=[x, y, x + 0.5, y + 0.5],
                label=words[0],
                fraction=round(float((area > 0).mean()), 5),
            )
            break
    return frame


def process(d):
    folder = directory(d["id"])
    if d["voice"] and d["transcript"] is None:
        try:
            d["transcript"] = transcribe(folder / "voice.wav")
            event(d, "transcribe", "本地中文转写完成，请核对方位和编号")
        except Exception as exc:
            d["transcript"] = ""
            event(d, "transcribe", "转写失败，可输入文字继续：" + type(exc).__name__)
        d["state"] = "awaiting_transcript"
        persist(d)
        return
    d["state"] = "running"
    persist(d)
    ts = frame_times(folder / d["filename"]) if d["kind"] == "video" else [0]
    initial = list(
        dict.fromkeys(
            np.linspace(0, len(ts) - 1, min(6, len(ts))).round().astype(int).tolist()
        )
    )

    def inspect(indices):
        done = {f["index"] for f in d["frames"]}
        for i in indices:
            if STOP.is_set():
                return
            if i in done:
                continue
            f = frame_record(d, i, ts[i])
            d["frames"].append(f)
            done.add(i)
            event(d, "patch_memory", f"证据 {ts[i]} ms · {STATES[f['status']]}")
            persist(d)

    inspect(initial)
    if STOP.is_set():
        return
    if len(ts) > len(initial):
        extras = []
        for f in sorted(d["frames"], key=lambda v: -v["score"]):
            if f["index"] not in initial or f["status"] != "candidate":
                continue
            step = max(1, len(ts) // 24)
            extras.extend(
                [max(0, f["index"] - step), min(len(ts) - 1, f["index"] + step)]
            )
        inspect([i for i in dict.fromkeys(extras) if i not in initial][:6])
    if STOP.is_set():
        return
    d["frames"].sort(key=lambda f: f["ms"])
    if d.get("consult") and not d.get("consulted"):
        from .agent import qwen_session

        highest = max(d["frames"], key=lambda f: f["score"])
        photo = (folder / f"frame-{highest['index']}.jpg").read_bytes()
        for step in qwen_session(
            photo,
            [],
            (d["note"] + " " + (d["transcript"] or "")).strip()
            or "复核此帧的 PCB 疑点",
            pcb_frame=highest,
        ):
            event(d, step["tool"], step["detail"])
        d["consulted"] = True
        persist(d)
    d["state"] = "ready"
    event(d, "review", "证据已就绪，等待人工复核")
    persist(d)


def work():
    while not STOP.is_set():
        with closing(connect()) as c:
            row = c.execute(
                "SELECT doc FROM jobs WHERE state IN ('queued','running') ORDER BY rowid LIMIT 1"
            ).fetchone()
        if row:
            d = json.loads(row[0])
            try:
                process(d)
            except Exception as exc:
                d = load(d["id"])
                d["state"] = "failed"
                event(d, "error", str(exc)[:200])
                persist(d)
        else:
            WAKE.wait(1)
            WAKE.clear()


def start():
    global THREAD
    if THREAD and THREAD.is_alive():
        return
    STOP.clear()
    THREAD = threading.Thread(target=work, daemon=True)
    THREAD.start()


def stop():
    STOP.set()
    WAKE.set()
    if THREAD:
        THREAD.join(timeout=3)


@router.get("/jobs")
def history():
    with closing(connect()) as con:
        rows = con.execute(
            "SELECT doc FROM jobs ORDER BY rowid DESC LIMIT 100"
        ).fetchall()
    return [
        {
            k: d[k]
            for k in ("id", "title", "case", "kind", "state", "created", "revision")
        }
        for (s,) in rows
        for d in [json.loads(s)]
    ]


@router.get("/jobs/{key}")
def detail(key: str):
    return load(key)


class Edit(BaseModel):
    revision: int
    text: str = Field(max_length=500)
    decision: Literal["confirmed", "dismissed", "reshoot"] | None = None
    index: int | None = None
    region: int | None = None


@router.patch("/jobs/{key}")
def edit(key: str, edit: Edit):
    d = load(key)
    if d["revision"] != edit.revision:
        raise HTTPException(409, "任务已更新")
    if d["state"] == "awaiting_transcript":
        d["transcript"] = edit.text
        d["state"] = "queued"
        event(d, "instruction", "已核对巡检说明")
    elif d["state"] == "ready" and edit.decision and edit.text.strip():
        f = next((f for f in d["frames"] if f["index"] == edit.index), None)
        if f is None or (
            edit.region is not None and not 0 <= edit.region < len(f["regions"])
        ):
            raise HTTPException(422, "证据引用无效")
        entry = dict(
            decision=edit.decision,
            reason=edit.text,
            index=edit.index,
            region=edit.region,
            time=stamp(),
        )
        d["reviews"].append(entry)
        d["decision"] = entry
    else:
        raise HTTPException(422, "请填写复核依据")
    persist(d)
    WAKE.set()
    return d


@router.get("/jobs/{key}/media/{name}")
def asset(key: str, name: str):
    d = load(key)
    allowed = {d["filename"]} | {
        f"{prefix}-{f['index']}.{ext}"
        for f in d["frames"]
        for prefix, ext in [("frame", "jpg"), ("heat", "png")]
    }
    if d["voice"]:
        allowed.add("voice.wav")
    if name not in allowed:
        raise HTTPException(404)
    return FileResponse(directory(key) / name)
