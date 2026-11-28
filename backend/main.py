import json
import os
import sqlite3
import time
import uuid
from contextlib import closing, asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import cv2
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .agent import qwen_session
from .vision import MAX_BYTES, decode, jpeg, measure

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = {"aligned", "misplaced", "occluded", "uncalibrated", "rotated"}


@asynccontextmanager
async def lifespan(app):
    studio.start()
    try:
        yield
    finally:
        studio.stop()


app = FastAPI(title="OmniInspect", version="0.2.1", lifespan=lifespan)
app.add_middleware(
    TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"]
)


@app.middleware("http")
async def local_origin(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and origin not in {
        "http://127.0.0.1:3017",
        "http://localhost:3017",
        "http://127.0.0.1:8017",
        "http://localhost:8017",
    }:
        return JSONResponse({"detail": "只接受本机工作台请求"}, status_code=403)
    return await call_next(request)


def runtime():
    path = Path(os.getenv("OMNIINSPECT_DATA", ROOT / ".runtime" / "data"))
    path.mkdir(parents=True, exist_ok=True)
    return path


def db():
    conn = sqlite3.connect(runtime() / "inspections.db", timeout=10)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS inspections (id TEXT PRIMARY KEY, revision INTEGER, doc TEXT NOT NULL)"
    )
    return conn


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load(inspection_id):
    with closing(db()) as conn:
        row = conn.execute(
            "SELECT doc FROM inspections WHERE id=?", (inspection_id,)
        ).fetchone()
    if not row:
        raise HTTPException(404, "任务不存在")
    return json.loads(row[0])


def save(doc, old=None):
    doc["revision"] = 1 if old is None else old + 1
    payload = json.dumps(doc, ensure_ascii=False)
    with closing(db()) as conn, conn:
        if old is None:
            conn.execute(
                "INSERT INTO inspections VALUES(?,?,?)", (doc["id"], 1, payload)
            )
        elif not conn.execute(
            "UPDATE inspections SET revision=?,doc=? WHERE id=? AND revision=?",
            (doc["revision"], payload, doc["id"], old),
        ).rowcount:
            raise HTTPException(409, "检查单已更新，请刷新后重试")
    return doc


def collect(data, mode, note):
    started = time.monotonic()
    try:
        rgb = decode(data)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    findings = measure(rgb)
    photo = jpeg(rgb)
    elapsed = round((time.monotonic() - started) * 1000)
    hits = sum(bool(f["bbox"]) for f in findings)
    events = [
        {
            "tool": "locate_tags",
            "status": "rule",
            "detail": f"识别到 {hits} 个登记标签 · {elapsed} ms",
        },
        {
            "tool": "lookup_rule",
            "status": "rule",
            "detail": "已核对 KIT-A / v1 的四个登记格位",
        },
    ]
    if any(f["status"] == "unknown" for f in findings):
        events.append(
            {
                "tool": "request_evidence",
                "status": "rule",
                "detail": "存在待核实项目，请查看对应补拍提示",
            }
        )
    if mode == "qwen":
        events.extend(qwen_session(photo, findings, note))
    asset = uuid.uuid4().hex
    for f in findings:
        f.update(asset=asset, source="rule")
    for event in events:
        event.update(asset=asset, time=now())
    return photo, asset, findings, events


def store_photo(doc, photo, asset, old=None):
    path = runtime() / (asset + ".jpg")
    path.write_bytes(photo)
    try:
        return save(doc, old)
    except Exception:
        path.unlink(missing_ok=True)
        raise


@app.get("/health")
def health():
    return {
        "status": "ok",
        "version": "0.2.1",
        "qwen_configured": bool(os.getenv("DASHSCOPE_API_KEY")),
    }


@app.get("/samples/{sample}")
def sample_file(sample: str):
    if sample not in SAMPLES:
        raise HTTPException(404)
    return FileResponse(ROOT / "fixtures" / (sample + ".png"))


@app.post("/inspections", status_code=201)
def create(
    file: UploadFile | None = File(None),
    sample: str | None = Form(None),
    mode: Literal["offline", "qwen"] = Form("offline"),
    note: str = Form("", max_length=500),
):
    if file and sample:
        raise HTTPException(422, "请选择一种图片来源")
    if file:
        data = file.file.read(MAX_BYTES + 1)
    elif sample in SAMPLES:
        data = (ROOT / "fixtures" / (sample + ".png")).read_bytes()
    else:
        raise HTTPException(422, "请选择照片或样例")
    photo, asset, findings, events = collect(data, mode, note)
    doc = dict(
        id=uuid.uuid4().hex,
        created=now(),
        template="KIT-A/v1",
        mode=mode,
        note=note,
        sample=sample,
        assets=[asset],
        findings=findings,
        events=events,
        reviews=[],
    )
    return store_photo(doc, photo, asset)


@app.get("/inspections")
def history():
    with closing(db()) as conn:
        rows = conn.execute(
            "SELECT doc FROM inspections ORDER BY rowid DESC LIMIT 80"
        ).fetchall()
    return [
        {k: d[k] for k in ("id", "created", "sample", "revision")}
        for (raw,) in rows
        for d in [json.loads(raw)]
    ]


@app.get("/inspections/{iid}")
def detail(iid: str):
    return load(iid)


@app.get("/inspections/{iid}/media/{asset}")
def media(iid: str, asset: str):
    if asset not in load(iid)["assets"]:
        raise HTTPException(404)
    return FileResponse(runtime() / (asset + ".jpg"), media_type="image/jpeg")


@app.post("/inspections/{iid}/supplements")
def supplement(
    iid: str,
    item: str = Form(...),
    revision: int = Form(...),
    file: UploadFile = File(...),
):
    doc = load(iid)
    if revision != doc["revision"]:
        raise HTTPException(409, "检查单已更新")
    current = next((f for f in doc["findings"] if f["key"] == item), None)
    if current is None:
        raise HTTPException(404)
    photo, asset, findings, events = collect(
        file.file.read(MAX_BYTES + 1), doc["mode"], doc["note"]
    )
    new = next(f for f in findings if f["key"] == item)
    doc["reviews"].append(
        dict(
            item=item,
            before=current.copy(),
            after=new.copy(),
            reason="补拍复查",
            time=now(),
        )
    )
    current.update(new)
    doc["assets"].append(asset)
    doc["events"].extend(events)
    return store_photo(doc, photo, asset, revision)


class Review(BaseModel):
    revision: int
    status: Literal["ok", "misplaced", "unknown"]
    reason: str = Field(min_length=1, max_length=300)


@app.patch("/inspections/{iid}/items/{item}")
def review(iid: str, item: str, body: Review):
    doc = load(iid)
    if doc["revision"] != body.revision:
        raise HTTPException(409, "检查单已更新")
    entry = next((f for f in doc["findings"] if f["key"] == item), None)
    if entry is None:
        raise HTTPException(404)
    reason = body.reason.strip()
    if not reason:
        raise HTTPException(422, "请填写改判依据")
    before = entry.copy()
    entry.update(status=body.status, source="human", hint=reason)
    doc["reviews"].append(
        dict(item=item, before=before, after=entry.copy(), reason=reason, time=now())
    )
    return save(doc, body.revision)


@app.get("/inspections/{iid}/report")
def report(iid: str):
    doc = load(iid)
    return Response(
        json.dumps(doc, ensure_ascii=False, indent=2),
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="inspection-{iid[:8]}-v{doc["revision"]}.json"'
        },
    )


from . import studio, exports

app.include_router(studio.router)
