"""Optional vision/tool session. Authoritative findings always come from measurements and review."""

import base64
import json
import os

import httpx

from .vision import TEMPLATE

TOOLS = {
    "locate_tags": "Read OpenCV measurements for this photo.",
    "lookup_rule": "Read the kit template and expected slots.",
    "request_evidence": "List findings which need another photo or human review.",
}


def assemble_reply(response):
    """Assemble streamed text and parallel function calls, ignoring reasoning deltas."""
    text = []
    calls = {}
    for line in response.iter_lines():
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            break
        choices = json.loads(data).get("choices", [])
        if not choices:
            continue
        delta = choices[0].get("delta", {})
        text.append(delta.get("content") or "")
        for chunk in delta.get("tool_calls") or []:
            call = calls.setdefault(
                chunk["index"],
                {
                    "id": "",
                    "type": "function",
                    "function": {"name": "", "arguments": ""},
                },
            )
            if chunk.get("id"):
                call["id"] = chunk["id"]
            for field in ("name", "arguments"):
                call["function"][field] += (chunk.get("function") or {}).get(
                    field
                ) or ""
    if not calls and not any(text):
        raise ValueError("empty model response")
    return {"content": "".join(text), "tool_calls": list(calls.values())}


def qwen_session(photo, findings, note, *, pcb_frame=None):
    events = []
    token = os.getenv("DASHSCOPE_API_KEY")
    if not token:
        return [
            {
                "tool": "qwen",
                "detail": "未配置模型凭据，已使用离线规则",
                "status": "fallback",
            }
        ]
    model = os.getenv("QWEN_MODEL", "qwen3.8-omni-flash")
    endpoint = os.getenv(
        "QWEN_BASE_URL", "https://dashscope.aliyuncs.com/compatible-mode/v1"
    ).rstrip("/")
    content = [
        {"type": "text", "text": note or "按清单核对设备箱，指出哪些项目需要补拍。"},
        {
            "type": "image_url",
            "image_url": {
                "url": "data:image/jpeg;base64," + base64.b64encode(photo).decode()
            },
        },
    ]
    prompt = "你在复核设备箱。先调用工具核实画面和规则。最后用一句中文提出复核建议。"
    descriptions = TOOLS
    if pcb_frame is not None:
        prompt = "复核 PCB1。调用工具读取实测疑点和指定复查区域，用中文建议下一步取证，引用帧时间。"
        descriptions = {
            "inspect_regions": "Read measured candidate regions and timestamps.",
            "inspect_focus": "Read requested quadrant measurements.",
        }
    messages = [
        {
            "role": "system",
            "content": prompt,
        },
        {"role": "user", "content": content},
    ]
    tools = [
        {
            "type": "function",
            "function": {
                "name": k,
                "description": v,
                "parameters": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
            },
        }
        for k, v in descriptions.items()
    ]
    outputs = {
        "locate_tags": findings,
        "lookup_rule": TEMPLATE,
        "request_evidence": [f["hint"] for f in findings if f["status"] == "unknown"],
    }
    if pcb_frame is not None:
        outputs = {
            "inspect_regions": pcb_frame,
            "inspect_focus": pcb_frame.get("focus"),
        }
    try:
        with httpx.Client(timeout=25) as client:
            for _ in range(3):
                res = client.post(
                    endpoint + "/chat/completions",
                    headers={"Authorization": "Bearer " + token},
                    json={
                        "model": model,
                        "messages": messages,
                        "tools": tools,
                        "stream": True,
                        "enable_thinking": False,
                    },
                )
                res.raise_for_status()
                reply = assemble_reply(res)
                calls = reply.get("tool_calls") or []
                if not calls:
                    events.append(
                        {
                            "tool": "qwen",
                            "detail": str(reply.get("content") or "模型结束")[:500],
                            "status": "model",
                        }
                    )
                    return events
                if len(calls) > 3:
                    raise ValueError("tool budget")
                messages.append(
                    {
                        "role": "assistant",
                        "content": reply.get("content"),
                        "tool_calls": calls,
                    }
                )
                for call in calls:
                    name = call["function"]["name"]
                    if (
                        name not in outputs
                        or json.loads(call["function"]["arguments"]) != {}
                    ):
                        raise ValueError("invalid tool request")
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": call["id"],
                            "content": json.dumps(outputs[name], ensure_ascii=False),
                        }
                    )
                    events.append(
                        {
                            "tool": name,
                            "detail": f"{model} 请求并读取工具结果",
                            "status": "model",
                        }
                    )
        reason = "达到模型轮数上限"
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as exc:
        reason = "模型调用失败：" + type(exc).__name__
        if isinstance(exc, httpx.HTTPStatusError):
            reason += f" (HTTP {exc.response.status_code})"
    return events + [
        {"tool": "qwen", "detail": reason + "，保留离线检查单", "status": "fallback"}
    ]
