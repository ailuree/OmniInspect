"use client";
import { useEffect, useRef, useState } from "react";

type Status = "ok" | "misplaced" | "unknown";
type Finding = {
  key: string;
  name: string;
  expected: string;
  observed: string | null;
  status: Status;
  bbox: number[] | null;
  hint: string;
  asset: string;
  source: string;
};
type Summary = {
  id: string;
  created: string;
  sample: string | null;
  revision: number;
};
type Review = {
  item: string;
  before: Finding;
  after: Finding;
  reason: string;
  time: string;
};
type Inspection = Summary & {
  mode: string;
  assets: string[];
  findings: Finding[];
  events: {
    tool: string;
    detail: string;
    time: string;
    status: string;
    asset: string;
  }[];
  reviews: Review[];
};
const samples: Record<string, string> = {
  misplaced: "错放样例",
  aligned: "归位样例",
  occluded: "遮挡样例",
  uncalibrated: "缺少参照",
  rotated: "旋转图像",
};
const statuses: Record<Status, string> = {
  ok: "符合",
  misplaced: "错放",
  unknown: "待核实",
};
const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : "请求失败";
async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const r = await fetch("/api" + path, { cache: "no-store", ...options });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(
      typeof data.detail === "string"
        ? data.detail
        : "请求失败 (" + r.status + ")",
    );
  }
  return r.json();
}
function Logo() {
  return (
    <svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
      <rect x="1" y="1" width="34" height="34" rx="10" fill="#c6f07c" />
      <path
        d="M9 15V9h6m6 0h6v6m0 6v6h-6m-6 0H9v-6"
        fill="none"
        stroke="#182720"
        strokeWidth="2.4"
      />
      <circle cx="18" cy="18" r="4" fill="#182720" />
    </svg>
  );
}
export default function Page() {
  const [doc, setDoc] = useState<Inspection | null>(null),
    [list, setList] = useState<Summary[]>([]);
  const [tab, setTab] = useState("巡检工作台"),
    [sample, setSample] = useState("misplaced"),
    [mode, setMode] = useState("offline");
  const [file, setFile] = useState<File | null>(null),
    [note, setNote] = useState(""),
    [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [key, setKey] = useState("17"),
    [overlay, setOverlay] = useState(true);
  const [asset, setAsset] = useState(""),
    [reason, setReason] = useState(""),
    [decision, setDecision] = useState<Status>("unknown");
  const [configured, setConfigured] = useState(false),
    [online, setOnline] = useState(false);
  const upload = useRef<HTMLInputElement>(null),
    extra = useRef<HTMLInputElement>(null);
  const current = doc?.findings.find((f) => f.key === key);
  function choose(f: Finding) {
    setKey(f.key);
    setAsset(f.asset);
    setDecision(f.status);
    setReason("");
  }
  function display(d: Inspection, wanted = "17") {
    setDoc(d);
    choose(d.findings.find((f) => f.key === wanted) ?? d.findings[0]);
    window.history.replaceState(null, "", "?id=" + d.id);
    setTab("巡检工作台");
  }
  async function refresh() {
    setList(await api<Summary[]>("/inspections"));
  }
  useEffect(() => {
    async function init() {
      try {
        const health = await api<{ qwen_configured: boolean }>("/health");
        setOnline(true);
        setConfigured(health.qwen_configured);
        await refresh();
        const id = new URLSearchParams(location.search).get("id");
        if (id)
          display(
            await api<Inspection>("/inspections/" + encodeURIComponent(id)),
          );
      } catch (e) {
        setErr(errorMessage(e));
      }
    }
    void init();
  }, []);
  useEffect(() => {
    if (!file) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function reset() {
    setDoc(null);
    setAsset("");
    setFile(null);
    setNote("");
    setErr("");
    setTab("巡检工作台");
    window.history.replaceState(null, "", "/kit");
  }
  function start() {
    void act(async () => {
      const form = new FormData();
      if (file) form.append("file", file);
      else form.append("sample", sample);
      form.append("mode", mode);
      form.append("note", note);
      display(
        await api<Inspection>("/inspections", { method: "POST", body: form }),
      );
      await refresh();
    });
  }
  function supplement(f: File) {
    void act(async () => {
      if (!doc) return;
      const form = new FormData();
      form.append("file", f);
      form.append("item", key);
      form.append("revision", String(doc.revision));
      display(
        await api<Inspection>("/inspections/" + doc.id + "/supplements", {
          method: "POST",
          body: form,
        }),
        key,
      );
      await refresh();
    });
  }
  function save() {
    void act(async () => {
      if (!doc) return;
      display(
        await api<Inspection>("/inspections/" + doc.id + "/items/" + key, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            revision: doc.revision,
            status: decision,
            reason,
          }),
        }),
        key,
      );
      await refresh();
    });
  }
  const img = doc
    ? "/api/inspections/" + doc.id + "/media/" + asset
    : preview || "/api/samples/" + sample;
  const regions = new Map<string, Finding>();
  if (doc) {
    const observations = [
      ...doc.reviews.flatMap((review) => [review.before, review.after]),
      ...doc.findings,
    ];
    for (const finding of observations) {
      if (finding.asset === asset && finding.bbox) regions.set(finding.key, finding);
    }
  }
  const refItems = Array.from(regions.values());
  return (
    <div className="shell">
      <aside>
        <div className="brand">
          <Logo /> OmniInspect
        </div>
        <div className="navlabel">工作空间</div>
        {["巡检工作台", "历史记录"].map((v, i) => (
          <button
            className={"nav " + (v === tab ? "active" : "")}
            onClick={() => setTab(v)}
            key={v}
          >
            <span aria-hidden>{i ? "◷" : "▦"}</span>
            {v}
          </button>
        ))}
        <div className="sidefoot">
          <i className={online ? "dot" : "dot off"} />
          {online ? "本机服务在线" : "正在连接本机"}
          <small>v0.1.0</small>
        </div>
      </aside>
      <main>
        <header>
          <div className="breadcrumb">
            工作空间 <b>/</b> {tab}
          </div>
          <span className="mono">KIT–A &nbsp; / &nbsp; LOCAL</span>
        </header>
        <section className="heading">
          <div>
            <h1>
              {tab === "历史记录" ? tab : doc ? "检查单复核" : "设备交接巡检"}
            </h1>
            <p>
              {tab === "历史记录"
                ? "重新打开已保存的检查单与证据。"
                : doc
                  ? "检查标签位置，补充证据并记录复核结论。"
                  : "核对设备箱格位，记录错放与待核实的物品。"}
            </p>
          </div>
          {(doc || tab === "历史记录") && (
            <button className="primary" disabled={busy} onClick={reset}>
              ＋ 新建巡检
            </button>
          )}
        </section>
        {err && (
          <div role="alert" className="error">
            {err}
          </div>
        )}
        {tab === "历史记录" ? (
          <section className="card">
            <h2>
              巡检记录 <small>{list.length}</small>
            </h2>
            {list.length === 0 ? (
              <p>尚无记录。创建第一份巡检后将在此显示。</p>
            ) : (
              list.map((d) => (
                <button
                  className="history"
                  key={d.id}
                  onClick={() =>
                    void act(async () =>
                      display(await api<Inspection>("/inspections/" + d.id)),
                    )
                  }
                >
                  <strong>{samples[d.sample ?? ""] ?? "上传照片"}</strong>
                  <span>
                    {new Date(d.created).toLocaleString("zh-CN")} · v
                    {d.revision}
                  </span>
                  <b>打开 →</b>
                </button>
              ))
            )}
          </section>
        ) : (
          <div className="grid">
            <div>
              <section className="card evidence">
                <div className="cardhead">
                  <div>
                    <div className="overline">VISUAL EVIDENCE</div>
                    <h2>现场影像</h2>
                  </div>
                  {doc ? (
                    <button onClick={() => setOverlay(!overlay)}>
                      {overlay ? "查看原图" : "显示标注"}
                    </button>
                  ) : (
                    <span className="chip">
                      {file ? "上传预览" : "合成样例"}
                    </span>
                  )}
                </div>
                <div className="viewer">
                  <div className="canvas">
                    <img src={img} alt="设备箱巡检照片" />
                    {doc &&
                      overlay &&
                      refItems.map((f) => {
                        const b = f.bbox!;
                        return (
                          <button
                            aria-label={"定位 " + f.name}
                            key={f.key}
                            onClick={() => {
                              const latest = doc.findings.find(item => item.key === f.key);
                              if (latest) choose(latest);
                            }}
                            className={
                              "box " + f.status + (key === f.key ? " sel" : "")
                            }
                            style={{
                              left: b[0] * 100 + "%",
                              top: b[1] * 100 + "%",
                              width: (b[2] - b[0]) * 100 + "%",
                              height: (b[3] - b[1]) * 100 + "%",
                            }}
                          >
                            <span>#{f.key}</span>
                          </button>
                        );
                      })}
                  </div>
                </div>
                <div className="caption">
                  <span>
                    {doc
                      ? "证据 " +
                        (doc.assets.indexOf(asset) + 1) +
                        " / " +
                        doc.assets.length
                      : file
                        ? file.name
                        : samples[sample] + " · 四格设备箱"}
                  </span>
                  <span className="mono">
                    {doc ? "REV " + doc.revision : "KIT-A / V1"}
                  </span>
                </div>
                {doc && doc.assets.length > 1 && (
                  <div className="versions">
                    {doc.assets.map((a, i) => (
                      <button
                        key={a}
                        aria-pressed={asset === a}
                        onClick={() => setAsset(a)}
                      >
                        照片 {i + 1}
                      </button>
                    ))}
                  </div>
                )}
              </section>
              {doc && (
                <section className="card log">
                  <h2>执行记录</h2>
                  {doc.events.map((e, i) => (
                    <div className="event" key={i}>
                      <i />
                      <div>
                        <code>{e.tool}</code>
                        <p>{e.detail}</p>
                      </div>
                      <small>
                        {e.status === "rule"
                          ? "离线规则"
                          : e.status === "model"
                            ? "模型"
                            : "回退"}
                      </small>
                    </div>
                  ))}
                  {doc.reviews.length > 0 && (
                    <>
                      <h3>复核记录</h3>
                      {doc.reviews.map((r, i) => (
                        <p key={i}>
                          #{r.item} · {statuses[r.before.status]} →{" "}
                          {statuses[r.after.status]} · {r.reason}
                        </p>
                      ))}
                    </>
                  )}
                </section>
              )}
            </div>
            {!doc ? (
              <section className="card form">
                <div className="overline">INSPECTION SETUP</div>
                <h2>新建巡检</h2>
                <label>交接清单</label>
                <div className="template">
                  设备箱 A <small>四格 · 4 个物品标签</small>
                </div>
                <label htmlFor="sample">演示样例</label>
                <select
                  id="sample"
                  value={sample}
                  onChange={(e) => {
                    setSample(e.target.value);
                    setFile(null);
                  }}
                >
                  {Object.entries(samples).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <button
                  className="upload"
                  onClick={() => upload.current?.click()}
                >
                  {file ? "更换照片" : "↑ 上传自己的照片"}
                  <small>JPEG / PNG · 最大 8 MB</small>
                </button>
                <input
                  type="file"
                  hidden
                  ref={upload}
                  accept="image/jpeg,image/png"
                  aria-label="上传巡检照片"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    e.target.value = "";
                  }}
                />
                <label htmlFor="mode">分析方式</label>
                <select
                  id="mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                >
                  <option value="offline">离线规则 · OpenCV</option>
                  <option value="qwen" disabled={!configured}>
                    Qwen 多模态
                    {configured ? " · 照片将发送至模型服务" : " · 未配置"}
                  </option>
                </select>
                {mode === "qwen" && (
                  <>
                    <label htmlFor="note">巡检说明</label>
                    <input
                      id="note"
                      value={note}
                      maxLength={500}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </>
                )}
                <button
                  className="primary wide"
                  disabled={busy || !online}
                  onClick={start}
                >
                  {busy ? "正在分析…" : "开始巡检 →"}
                </button>
              </section>
            ) : (
              <div>
                <section className="card checklist">
                  <div className="overline">INSPECTION RESULTS</div>
                  <h2>
                    逐项检查单 <small>{doc.findings.length} 项</small>
                  </h2>
                  {doc.findings.map((f) => (
                    <button
                      key={f.key}
                      className={"row " + (key === f.key ? "selected" : "")}
                      onClick={() => choose(f)}
                    >
                      <span>
                        {f.name}
                        <small>
                          {f.key === "contents"
                            ? "人工核实"
                            : "标签 #" + f.key + " · 预期" + f.expected}
                        </small>
                      </span>
                      <b className={"badge " + f.status}>
                        {statuses[f.status]}
                      </b>
                    </button>
                  ))}
                </section>
                {current && (
                  <section className="card form">
                    <h2>{current.name}</h2>
                    <p className="detail">{current.hint}</p>
                    <small>
                      观测：{current.observed ?? "未判定"} ·{" "}
                      {current.source === "human" ? "人工复核" : "离线规则"}
                    </small>
                    <button
                      disabled={busy}
                      className="upload"
                      onClick={() => extra.current?.click()}
                    >
                      ＋ 为此项补拍
                    </button>
                    <input
                      hidden
                      type="file"
                      aria-label="上传补拍照片"
                      ref={extra}
                      accept="image/jpeg,image/png"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) supplement(f);
                        e.target.value = "";
                      }}
                    />
                    <label htmlFor="decision">人工复核结论</label>
                    <select
                      id="decision"
                      value={decision}
                      onChange={(e) => setDecision(e.target.value as Status)}
                    >
                      {Object.entries(statuses).map(([k, v]) => (
                        <option value={k} key={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                    <label htmlFor="reason">复核依据</label>
                    <input
                      id="reason"
                      maxLength={300}
                      placeholder="记录目视依据或仍待确认的原因"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                    <button
                      disabled={busy || !reason.trim()}
                      className="primary wide"
                      onClick={save}
                    >
                      保存复核结论
                    </button>
                    <a
                      className="export"
                      download
                      href={"/api/inspections/" + doc.id + "/report"}
                    >
                      ↓ 导出检查单 JSON
                    </a>
                  </section>
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
