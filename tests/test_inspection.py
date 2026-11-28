import json as jsonlib

import pytest
from fastapi.testclient import TestClient

from backend import agent
from backend.main import ROOT, app

client = TestClient(app)


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("OMNIINSPECT_DATA", str(tmp_path))
    monkeypatch.delenv("DASHSCOPE_API_KEY", raising=False)


def create(sample="aligned", **kwargs):
    r = client.post("/inspections", data={"sample": sample, **kwargs})
    assert r.status_code == 201, r.text
    return r.json()


def by_item(doc, key):
    return next(i for i in doc["findings"] if i["key"] == key)


@pytest.mark.parametrize(
    "sample,expected",
    [
        ("aligned", ["ok"] * 4),
        ("misplaced", ["ok", "ok", "ok", "misplaced"]),
        ("occluded", ["ok", "ok", "ok", "unknown"]),
        ("uncalibrated", ["unknown"] * 4),
        ("rotated", ["ok"] * 4),
    ],
)
def test_scene(sample, expected):
    doc = create(sample)
    assert [f["status"] for f in doc["findings"]] == expected + ["unknown"]
    for item in doc["findings"]:
        if item["bbox"]:
            x, y, r, b = item["bbox"]
            assert 0 <= x < r <= 1 and 0 <= y < b <= 1
    assert by_item(doc, "contents")["bbox"] is None


def test_supplement_review_and_reload():
    doc = create("occluded")
    base = "/inspections/" + doc["id"]
    form = {"item": "17", "revision": 1}
    photo = {
        "file": ("new.png", (ROOT / "fixtures/aligned.png").read_bytes(), "image/png")
    }
    new = client.post(base + "/supplements", data=form, files=photo).json()
    assert new["revision"] == 2 and by_item(new, "17")["status"] == "ok"
    assert by_item(new, "11") == by_item(doc, "11")
    assert by_item(new, "17")["asset"] != by_item(doc, "17")["asset"]
    assert client.post(base + "/supplements", data=form, files=photo).status_code == 409
    update = {"revision": 2, "status": "unknown", "reason": "需确认收纳袋内实物"}
    saved = client.patch(base + "/items/17", json=update).json()
    assert saved["revision"] == 3 and saved["reviews"][-1]["before"]["status"] == "ok"
    assert by_item(saved, "17")["source"] == "human"
    assert client.patch(base + "/items/17", json=update).status_code == 409
    assert client.get(base).json() == client.get(base + "/report").json() == saved
    assert client.get(base + "/media/" + new["assets"][1]).content[:2] == b"\xff\xd8"
    assert client.get(base + "/media/other").status_code == 404
    assert client.get("/inspections").json()[0]["revision"] == 3


def test_bad_inputs():
    assert (
        client.post(
            "/inspections", files={"file": ("a.png", b"bad", "image/png")}
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/inspections", files={"file": ("a.jpg", b"0" * (8 * 1024**2 + 1))}
        ).status_code
        == 422
    )
    assert client.post("/inspections", data={"sample": "unknown"}).status_code == 422
    assert (
        client.post(
            "/inspections",
            headers={"Origin": "https://example.org"},
            data={"sample": "aligned"},
        ).status_code
        == 403
    )


def test_qwen_without_credentials():
    doc = create(mode="qwen")
    assert doc["events"][-1]["status"] == "fallback"
    assert by_item(doc, "17")["status"] == "ok"


def test_qwen_tool_roundtrip(monkeypatch):
    calls = []

    class Stub:
        def __init__(self, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def post(self, url, headers, json):
            calls.append(json)
            if len(calls) == 1:
                message = {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "a1",
                            "type": "function",
                            "function": {"name": "lookup_rule", "arguments": "{}"},
                        }
                    ]
                }
            else:
                assert json["messages"][-1]["role"] == "tool"
                message = {"content": "请补拍袋内物品"}
            return agent.httpx.Response(
                200,
                text="data: "
                + jsonlib.dumps({"choices": [{"delta": message}]})
                + "\n\ndata: [DONE]\n",
                request=agent.httpx.Request("POST", url),
            )

    monkeypatch.setenv("DASHSCOPE_API_KEY", "test")
    monkeypatch.setattr(agent.httpx, "Client", Stub)
    events = agent.qwen_session(b"fixture", [], "")
    assert [e["tool"] for e in events] == ["lookup_rule", "qwen"]
    assert len(calls) == 2
