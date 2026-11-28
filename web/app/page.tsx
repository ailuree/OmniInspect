"use client";
import { useEffect, useRef, useState } from "react";
import Viewer, { Layer } from "./Viewer";
import {
  base,
  Case,
  reviewTarget,
  Job,
  labels,
  Metrics,
  request,
  stages,
} from "./studio-types";
import "./studio.css";
import ReportBar from "./ReportBar";
const outcome: Record<string, string> = {
  fp: "误报",
  fn: "漏报",
  tp: "命中",
  tn: "正常",
  uncertain: "待核实",
};
const verdict: Record<string, string> = {
  confirmed: "确认异常",
  dismissed: "驳回疑点",
  reshoot: "要求补拍",
};
function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, string> = {
    scan: "M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5 M7 12h10",
    upload: "M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5",
    history: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l4 2",
    arrow: "M5 12h14m-6-6 6 6-6 6",
    layers: "m3 8 9-5 9 5-9 5zm0 5 9 5 9-5m-18 5 9 5 9-5",
    target: "M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5m5-4h8m-4-4v8",
    folder: "M3 6h6l2 2h10v12H3z",
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] || paths.scan} />
    </svg>
  );
}
export default function Page() {
  const [cases, setCases] = useState<Case[]>([]),
    [metrics, setMetrics] = useState<Metrics | null>(null),
    [sample, setSample] = useState(""),
    [job, setJob] = useState<Job | null>(null);
  const [layer, sl] = useState<Layer>("heat"),
    [opacity, so] = useState(76),
    [zoom, sz] = useState(1),
    [region, sr] = useState<number | null>(null),
    [idx, si] = useState(0);
  const [panel, sp] = useState(""),
    [history, sh] = useState<Job[]>([]),
    [filter, sf] = useState("demo"),
    [error, se] = useState(""),
    [busy, sb] = useState(false);
  const [file, sv] = useState<File | null>(null),
    [voice, sa] = useState<File | null>(null),
    [note, sn] = useState(""),
    [text, st] = useState(""),
    [drafts, setDrafts] = useState<
      Record<string, { reason: string; decision: string }>
    >({});
  const [split, setSplit] = useState(35);
  const mediaLimit = file?.name.toLowerCase().endsWith(".mp4") ? 40 : 8;
  const fileError = !file
    ? ""
    : file.size === 0
      ? "文件为空，请重新选择。"
      : !/\.(jpe?g|png|mp4)$/i.test(file.name)
        ? "请选择 JPEG、PNG 或 H.264 MP4 文件。"
        : file.size > mediaLimit * 1024 ** 2
          ? `文件超过 ${mediaLimit} MB，请缩小后重试。`
          : "";
  const voiceError = !voice
    ? ""
    : voice.size === 0 || voice.size > 5 * 1024 ** 2
      ? "请选择非空且不超过 5 MB 的语音文件。"
      : "";
  const [consult, setConsult] = useState(false);
  const [recording, rec] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null),
    video = useRef<HTMLVideoElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const c = cases.find((v) => v.id === (job ? job.case : sample)),
    frame = job?.frames[idx],
    info = frame ?? (!job ? c : undefined);
  const draftKey = [job?.id, frame?.index, region ?? "whole"].join("/");
  const draft = drafts[draftKey] ?? { reason: "", decision: "" };
  function updateDraft(change: Partial<typeof draft>) {
    setDrafts((all) => ({ ...all, [draftKey]: { ...draft, ...change } }));
  }
  function newUpload() {
    sv(null);
    sa(null);
    sn("");
    setConsult(false);
    se("");
    sp("upload");
  }
  const source = job ? job.title : "PCB1 / " + (c?.id.toUpperCase() ?? "…");
  const src = job
    ? base + "/jobs/" + job.id + "/media/"
    : base + "/cases/" + sample + "/";
  const photo = job ? src + "frame-" + frame?.index + ".jpg" : src + "photo";
  const overlay =
    layer === "truth" && c
      ? base + "/cases/" + c.id + "/truth"
      : layer === "heat" || layer === "compare"
        ? job
          ? src + "heat-" + frame?.index + ".png"
          : src + "heat"
        : null;
  function reset() {
    si(0);
    sr(null);
    sz(1);
    sl("heat");
    setDrafts({});
    setSplit(35);
    se("");
  }
  function pick(k: string, compare = false) {
    setJob(null);
    setSample(k);
    reset();
    if (compare) sl("compare");
    sp("");
    const params = new URLSearchParams({ case: k });
    if (compare) params.set("view", "compare");
    window.history.replaceState(null, "", "/?" + params);
  }
  function selectLayer(next: Layer) {
    sl(next);
    if (!job) {
      const params = new URLSearchParams({ case: sample });
      if (next !== "heat") params.set("view", next);
      window.history.replaceState(null, "", "/?" + params);
    }
  }
  function openJob(d: Job) {
    setJob(d);
    reset();
    st(d.transcript ?? "");
    sp("");
    window.history.replaceState(null, "", "/?job=" + d.id);
  }
  async function act(fn: () => Promise<void>) {
    sb(true);
    se("");
    try {
      await fn();
    } catch (e) {
      se((e as Error).message);
    } finally {
      sb(false);
    }
  }
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.has("id")) {
      location.replace("/kit" + location.search);
      return;
    }
    void act(async () => {
      const data = await request<{ cases: Case[]; metrics: Metrics }>("/cases");
      setCases(data.cases);
      setMetrics(data.metrics);
      const chosen =
        data.cases.find((v) => v.id === params.get("case")) ??
        data.cases.find(
          (v) => v.demo && v.status === "candidate" && v.label === "anomaly",
        ) ??
        data.cases[0];
      setSample(chosen.id);
      if (params.has("job")) {
        openJob(await request("/jobs/" + params.get("job")));
      } else {
        const view = params.get("view");
        if (
          view === "photo" ||
          view === "compare" ||
          (view === "truth" && chosen.mask_source)
        )
          sl(view);
        if (view === "compare" && ["fp", "fn"].includes(chosen.outcome))
          sf("errors");
        else if (!chosen.demo) sf("all");
      }
    });
    return () => {
      if (recorder.current?.state === "recording") recorder.current.stop();
    };
  }, []);
  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.state)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const d = await request<Job>("/jobs/" + job.id);
        if (active) {
          setJob(d);
          if (d.state === "awaiting_transcript") st(d.transcript ?? "");
          if (["queued", "running"].includes(d.state))
            timer = setTimeout(poll, 750);
        }
      } catch (e) {
        if (active) {
          se((e as Error).message);
          timer = setTimeout(poll, 2000);
        }
      }
    };
    timer = setTimeout(poll, 500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job?.id, job?.state]);
  useEffect(() => {
    if (panel) {
      dialog.current?.showModal();
    } else dialog.current?.close();
  }, [panel]);
  async function submit(example = false) {
    await act(async () => {
      const form = new FormData();
      if (example) form.append("case", sample);
      else if (file) form.append("file", file);
      else throw Error("请选择照片或短视频");
      if (!example && voice) form.append("voice", voice);
      form.append("note", example ? "" : note);
      form.append("consult", String(!example && consult));
      openJob(await request("/jobs", { method: "POST", body: form }));
    });
  }
  async function edit(transcript = false) {
    if (!job) return;
    await act(async () => {
      const d = await request<Job>("/jobs/" + job.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: job.revision,
          text: transcript ? text : draft.reason.trim(),
          decision: transcript ? null : draft.decision,
          index: frame?.index,
          region,
        }),
      });
      setJob(d);
      if (!transcript) updateDraft({ reason: "", decision: "" });
    });
  }
  async function record() {
    if (recording) {
      recorder.current?.stop();
      return;
    }
    await act(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      recorder.current = mr;
      const chunks: BlobPart[] = [];
      mr.ondataavailable = (e) => chunks.push(e.data);
      const timer = setTimeout(() => {
        if (mr.state === "recording") mr.stop();
      }, 29000);
      mr.onstop = () => {
        clearTimeout(timer);
        stream.getTracks().forEach((t) => t.stop());
        sa(new File(chunks, "巡检说明.webm", { type: mr.mimeType }));
        rec(false);
      };
      mr.start();
      rec(true);
    });
  }
  function chooseFrame(i: number) {
    si(i);
    sr(null);
    sz(1);
    if (video.current && job)
      video.current.currentTime = job.frames[i].ms / 1000;
  }
  const listed = cases.filter((v) =>
    filter === "errors"
      ? ["fp", "fn"].includes(v.outcome)
      : filter === "all" || v.demo,
  );
  return (
    <div className="studio">
      <div className="top">
        <a className="wordmark" href="/">
          <i>
            <Icon name="scan" size={24} />
          </i>
          OmniInspect
        </a>
        <div className="toplinks">
          <button
            onClick={() => {
              if (cases.length) pick(sample);
            }}
            className="on"
          >
            巡检工作台
          </button>
          <button
            onClick={() =>
              void act(async () => {
                sh(await request("/jobs"));
                sp("history");
              })
            }
          >
            任务记录
          </button>
          <a href="/kit">设备箱工具 ↗</a>
        </div>
        <span className="local">
          <i /> 本机工作空间
        </span>
      </div>
      <div className="desk">
        <div className="titlebar">
          <div>
            <div className="path">工作空间 &nbsp;/&nbsp; 视觉检测</div>
            <h1>
              电路板巡检<span>PCB1</span>
            </h1>
          </div>
          <div className="tools">
            <button onClick={() => sp("metrics")}>评测结果</button>
            <button className="blue" onClick={newUpload}>
              <Icon name="upload" /> 新建巡检
            </button>
          </div>
        </div>
        {error && !panel && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        <div className="workgrid">
          <div className="workspace">
            <div className="assethead">
              <div>
                <Icon name="scan" />
                <strong>{source}</strong>
                <small>{job ? stages[job.state] : "VisA 实拍案例"}</small>
              </div>
              <span>
                {info ? (frame ?? c)?.width + " × " + (frame ?? c)?.height : ""}
              </span>
            </div>
            {info && (
              <>
                <div className="view-wrap">
                  <Viewer
                    photo={photo}
                    overlay={overlay}
                    truth={
                      c?.mask_source ? base + "/cases/" + c.id + "/truth" : null
                    }
                    split={split}
                    width={(frame ?? c)!.width}
                    height={(frame ?? c)!.height}
                    layer={layer}
                    opacity={opacity}
                    info={info}
                    region={region}
                    select={sr}
                    zoom={zoom}
                    setZoom={sz}
                  />
                </div>
                {layer === "compare" && (
                  <label className="comparison-control">
                    <span>模型热图</span>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={split}
                      aria-label="对照分界位置"
                      aria-valuetext={`模型热图占 ${split}%`}
                      onChange={(e) => setSplit(Number(e.target.value))}
                    />
                    <span>
                      {c?.mask_source
                        ? "官方标注"
                        : c?.label === "normal"
                          ? "官方正常 · 原图"
                          : "上传原图"}
                    </span>
                  </label>
                )}
                <div className="viewtools">
                  <div className="segments">
                    {[
                      ["photo", "原图"],
                      ["heat", "检测热图"],
                      ["compare", "分屏对照"],
                      ...(c?.mask_source ? [["truth", "官方标注"]] : []),
                    ].map(([k, v]) => (
                      <button
                        key={k}
                        aria-pressed={layer === k}
                        onClick={() => selectLayer(k as Layer)}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                  <div className="zoom">
                    <button
                      aria-label="缩小"
                      onClick={() => sz(Math.max(1, zoom - 0.5))}
                    >
                      −
                    </button>
                    <button
                      onClick={() => {
                        sz(1);
                        sr(null);
                      }}
                      title="适应画布"
                    >
                      {zoom.toFixed(1)}×
                    </button>
                    <button
                      aria-label="放大"
                      onClick={() => sz(Math.min(6, zoom + 0.5))}
                    >
                      ＋
                    </button>
                    <button
                      onClick={() =>
                        sz(
                          Math.max(
                            1,
                            (frame ?? c)!.width /
                              (document
                                .querySelector(".view-image")!
                                .getBoundingClientRect().width /
                                zoom),
                          ),
                        )
                      }
                    >
                      1:1
                    </button>
                  </div>
                </div>
              </>
            )}
            {!info && (
              <div className="waiting" role="status">
                {job ? stages[job.state] : "正在载入实拍案例…"}
                <small>{job?.events.at(-1)?.detail}</small>
              </div>
            )}
            {job?.state === "awaiting_transcript" && (
              <div className="inline-form">
                <label>
                  校对中文转写
                  <textarea value={text} onChange={(e) => st(e.target.value)} />
                </label>
                <button
                  className="blue"
                  disabled={busy}
                  onClick={() => edit(true)}
                >
                  确认并检测
                </button>
              </div>
            )}
            {job?.kind === "video" && (
              <div className="video-strip">
                <video
                  ref={video}
                  controls
                  preload="metadata"
                  src={src + job.filename}
                />
                <div>
                  <b>视频证据帧</b>
                  <div className="frames">
                    {job.frames.map((f, i) => (
                      <button
                        key={f.index}
                        aria-pressed={i === idx}
                        onClick={() => chooseFrame(i)}
                      >
                        <img src={src + "frame-" + f.index + ".jpg"} alt="" />
                        {(f.ms / 1000).toFixed(3)} s
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
          <div className="inspector">
            <div className="inspect-title">
              <Icon name="layers" />
              <h2>证据复核</h2>
            </div>
            {info && (
              <>
                <div className={"verdict " + info.status}>
                  <i />
                  {labels[info.status]}
                </div>
                <div className="score">
                  <small>图像异常分数</small>
                  <strong>{info.score.toFixed(3)}</strong>
                  <span>阈值 {info.threshold.toFixed(3)}</span>
                </div>
                <div className="data-line">
                  <span>检测方法</span>
                  <b>PatchCore 局部特征</b>
                </div>
                <div className="data-line">
                  <span>素材来源</span>
                  <b>{c ? "Amazon VisA" : "本机上传"}</b>
                </div>
                {c && layer === "compare" && (
                  <div className="case-comparison">
                    <strong>
                      {info.status === "uncertain"
                        ? "待核实"
                        : c.label === "normal"
                          ? info.status === "candidate"
                            ? "误报"
                            : "正常"
                          : info.status === "candidate"
                            ? "命中"
                            : "漏报"}
                    </strong>
                    <span>
                      官方{c.label === "normal" ? "正常" : "异常"} · 模型
                      {labels[info.status]}
                    </span>
                  </div>
                )}
                <div className="regiontitle">
                  <h3>疑似区域</h3>
                  <b>{info.regions.length}</b>
                </div>
                <div className="regions">
                  {info.regions.length ? (
                    info.regions.map((b, i) => (
                      <button
                        key={i}
                        aria-pressed={region === i}
                        onClick={() => {
                          sr(i);
                          sz(2.5);
                          selectLayer("heat");
                        }}
                      >
                        <svg
                          viewBox={[
                            (b[0] + b[2]) / 2 - 0.12,
                            (b[1] + b[3]) / 2 - 0.09,
                            0.24,
                            0.18,
                          ].join(" ")}
                          className="crop"
                          aria-hidden="true"
                        >
                          <image
                            href={photo}
                            width="1"
                            height="1"
                            preserveAspectRatio="none"
                          />
                          <rect
                            x={b[0]}
                            y={b[1]}
                            width={b[2] - b[0]}
                            height={b[3] - b[1]}
                            fill="none"
                            stroke="#ffae55"
                            strokeWidth=".005"
                          />
                        </svg>
                        <span>
                          R{String(i + 1).padStart(2, "0")} · 局部外观差异
                          <small>
                            中心 {Math.round(50 * (b[0] + b[2]))}% ·{" "}
                            {Math.round(50 * (b[1] + b[3]))}%
                          </small>
                        </span>
                        <Icon name="target" size={17} />
                      </button>
                    ))
                  ) : (
                    <p>
                      {info.status === "uncertain"
                        ? info.quality
                        : "当前影像未检出超阈值区域。"}
                    </p>
                  )}
                </div>
                {info.focus && (
                  <p className="focusnote">
                    {info.focus.label}复查 · 超阈值像素{" "}
                    {(info.focus.fraction * 100).toFixed(2)}%
                  </p>
                )}
                <label className="alpha">
                  图层透明度{" "}
                  <input
                    type="range"
                    min="10"
                    max="100"
                    value={opacity}
                    onChange={(e) => so(+e.target.value)}
                  />
                </label>
                {!job ? (
                  <button
                    className="run"
                    disabled={busy}
                    onClick={() => submit(true)}
                  >
                    重新检测并复核 <Icon name="arrow" />
                  </button>
                ) : (
                  job.state === "ready" && (
                    <div className="reviewform">
                      <div className="review-scope">
                        <strong>
                          复核对象 · {reviewTarget(frame!, region, job.kind)}
                        </strong>
                        {region !== null && (
                          <button onClick={() => sr(null)}>改为整图复核</button>
                        )}
                      </div>
                      <select
                        aria-label="复核结论"
                        value={draft.decision}
                        onChange={(e) =>
                          updateDraft({ decision: e.target.value })
                        }
                      >
                        <option value="" disabled>
                          选择复核结论
                        </option>
                        {Object.entries(verdict).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                      <input
                        placeholder="填写判断依据"
                        aria-label="复核依据"
                        maxLength={500}
                        value={draft.reason}
                        onChange={(e) =>
                          updateDraft({ reason: e.target.value })
                        }
                      />
                      <button
                        className="blue"
                        disabled={
                          busy || !draft.reason.trim() || !draft.decision
                        }
                        onClick={() => edit()}
                      >
                        保存复核
                      </button>
                    </div>
                  )
                )}
              </>
            )}
            {c && (
              <details className="details">
                <summary>照片来源与校验</summary>
                <p>{c.source}</p>
                <p className="hash">SHA-256 · {c.sha256}</p>
                <a href="https://registry.opendata.aws/visa/">
                  Amazon VisA · CC BY 4.0 ↗
                </a>
              </details>
            )}
            {job && (
              <details className="details">
                <summary>任务轨迹 · {job.events.length}</summary>
                {job.events.map((e, i) => (
                  <p key={i}>
                    <code>{e.tool}</code> {e.detail}
                  </p>
                ))}
              </details>
            )}
          </div>
        </div>
        {job?.state === "ready" && frame && (
          <ReportBar key={job.id} job={job} index={frame.index} />
        )}
        <section className="library">
          <div className="libhead">
            <div>
              <h2>实拍案例库</h2>
              <span>Amazon VisA · PCB1</span>
            </div>
            <select
              aria-label="筛选案例"
              value={filter}
              onChange={(e) => {
                const value = e.target.value;
                sf(value);
                const next = cases.find((v) =>
                  value === "errors"
                    ? ["fp", "fn"].includes(v.outcome)
                    : value === "all" || v.demo,
                );
                if (
                  next &&
                  (value === "errors" || (!job && value === "demo" && !c?.demo))
                )
                  pick(next.id, value === "errors");
              }}
            >
              <option value="demo">固定样本 · 12</option>
              <option value="errors">误报 / 漏报</option>
              <option value="all">全部收录</option>
            </select>
          </div>
          <div className="film">
            {listed.map((v) => (
              <button
                key={v.id}
                aria-pressed={c?.id === v.id}
                onClick={() => pick(v.id, filter === "errors")}
              >
                <img
                  src={base + "/cases/" + v.id + "/thumb"}
                  alt={"电路板 " + v.id}
                />
                <div>
                  <b>{v.id.toUpperCase()}</b>
                  <small>
                    {filter === "errors" ? outcome[v.outcome] : "实拍"}
                  </small>
                </div>
              </button>
            ))}
            {listed.length === 0 && <p>当前收录样本无此类记录。</p>}
          </div>
        </section>
        <footer>
          <a href="https://registry.opendata.aws/visa/">VisA 数据与署名 ↗</a>
          <span>OmniInspect 0.2 · Local inspection studio</span>
        </footer>
      </div>
      <dialog
        aria-labelledby="studio-dialog-title"
        ref={dialog}
        onCancel={(e) => {
          e.preventDefault();
          if (!recording && !busy) sp("");
        }}
      >
        <div className="dialoghead">
          <h2 id="studio-dialog-title">
            {
              {
                upload: "新建巡检",
                metrics: "PCB1 测试集评测",
                history: "任务记录",
              }[panel]
            }
          </h2>
          <button
            aria-label="关闭"
            disabled={recording || busy}
            onClick={() => sp("")}
          >
            ×
          </button>
        </div>
        {panel && error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        {panel === "upload" && (
          <div className="dialogbody">
            <label>
              照片或短视频
              <input
                type="file"
                accept="image/png,image/jpeg,video/mp4"
                aria-invalid={!!fileError}
                aria-describedby="media-hint"
                onChange={(e) => sv(e.target.files?.[0] ?? null)}
              />
              {fileError && <small role="alert">{fileError}</small>}
              <small id="media-hint">
                PCB1 同型号 · JPEG / PNG ≤ 8 MB，H.264 MP4 ≤ 30 秒、40 MB
              </small>
            </label>
            <label>
              巡检说明
              <textarea
                placeholder="例如：重点看右上角"
                maxLength={500}
                value={note}
                onChange={(e) => sn(e.target.value)}
              />
            </label>
            <label>
              中文语音说明
              <input
                type="file"
                accept="audio/*"
                aria-invalid={!!voiceError}
                onChange={(e) => sa(e.target.files?.[0] ?? null)}
              />
              <small>最多 30 秒、5 MB，可在下一步校对转写。</small>
            </label>
            <label className="opt-in">
              <input
                type="checkbox"
                checked={consult}
                onChange={(e) => setConsult(e.target.checked)}
              />{" "}
              可选 Qwen 复核（发送关键帧与说明，需配置凭据）
            </label>
            <button onClick={record} disabled={busy}>
              {recording ? "停止录音" : "录制语音（最多 30 秒）"}
            </button>
            {voice && <small>{voice.name}</small>}
            {voiceError && <small role="alert">{voiceError}</small>}
            <button
              className="blue"
              disabled={
                busy || recording || !file || !!fileError || !!voiceError
              }
              onClick={() => submit()}
            >
              提交巡检
            </button>
          </div>
        )}
        {panel === "history" && (
          <div className="dialogbody">
            <a href="/kit">查看旧版设备箱记录 ↗</a>
            {history.map((d) => (
              <button
                className="joblink"
                key={d.id}
                onClick={() =>
                  void act(async () => openJob(await request("/jobs/" + d.id)))
                }
              >
                {d.title}
                <small>
                  {stages[d.state]} · {new Date(d.created).toLocaleString()}
                </small>
              </button>
            ))}
            {!history.length && <p>尚无提交的任务。</p>}
          </div>
        )}
        {panel === "metrics" && metrics && (
          <div className="dialogbody">
            <p>
              仅用正常训练照片建立参考库，使用独立正常样本校准阈值。官方标注用于本表评分。
            </p>
            {[
              [
                "测试集",
                metrics.test +
                  " 张 · 正常 " +
                  metrics.normal +
                  " / 异常 " +
                  metrics.anomaly,
              ],
              ["训练 / 校准", metrics.train + " / " + metrics.calibration],
              ["图像 AUROC", metrics.auc.toFixed(3)],
              ["异常图平均 IoU", metrics.mean_iou.toFixed(3)],
              [
                "误报 / 漏报 / 待核实",
                metrics.fp + " / " + metrics.fn + " / " + metrics.uncertain,
              ],
              ["CPU 推理中位耗时", metrics.median_ms.toFixed(0) + " ms"],
            ].map(([k, v]) => (
              <div className="data-line" key={k}>
                <span>{k}</span>
                <b>{v}</b>
              </div>
            ))}
            <button
              onClick={() => {
                sf("errors");
                const first = cases.find((v) =>
                  ["fp", "fn"].includes(v.outcome),
                );
                if (first) pick(first.id, true);
                else sp("");
                document
                  .querySelector(".workgrid")
                  ?.scrollIntoView({ block: "start" });
              }}
            >
              查看误报 / 漏报案例 →
            </button>
          </div>
        )}
      </dialog>
    </div>
  );
}
