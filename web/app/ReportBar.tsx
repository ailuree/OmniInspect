"use client";
import { useEffect, useState } from "react";
import { base, Job, request, reviewTarget } from "./studio-types";
const decisions: Record<string, string> = {
  confirmed: "确认异常",
  dismissed: "驳回疑点",
  reshoot: "要求补拍",
};
export default function ReportBar({ job, index }: { job: Job; index: number }) {
  const [revisions, setRevisions] = useState<number[]>([job.revision]),
    [version, setVersion] = useState(job.revision);
  const [exporting, setExporting] = useState("");
  const [snapshot, setSnapshot] = useState(job),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    setVersion(job.revision);
    setSnapshot(job);
    request<number[]>("/jobs/" + job.id + "/revisions")
      .then((r) => {
        if (active) setRevisions(r);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [job]);
  useEffect(() => {
    let active = true;
    if (version !== job.revision)
      request<Job>("/jobs/" + job.id + "/reports/" + version + "/json")
        .then((r) => {
          if (active) setSnapshot(r);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    else setSnapshot(job);
    return () => {
      active = false;
    };
  }, [job, version]);
  const loaded = snapshot.id === job.id && snapshot.revision === version;
  const prefix = base + "/jobs/" + job.id + "/reports/" + version + "/";
  async function download(kind: string, url: string) {
    if (exporting) return;
    setExporting(kind);
    setError("");
    try {
      const endpoint = new URL(url);
      endpoint.searchParams.set("binary", "true");
      const response = await fetch(endpoint, { cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          typeof body.detail === "string" ? body.detail : "下载失败，请重试",
        );
      }
      const data = await response.blob();
      if (!data.size) throw new Error("文件内容为空，请重试");
      const objectUrl = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = objectUrl;
      const suffix = kind === "png" ? "-frame-" + index : "";
      link.download = `PCB-${job.id.slice(0, 6)}-v${version}${suffix}.${kind}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    } catch (e) {
      setError(kind.toUpperCase() + " · " + (e as Error).message);
    } finally {
      setExporting("");
    }
  }
  return (
    <div className="exports">
      <strong>报告与导出</strong>
      <select
        aria-label="报告版本"
        value={version}
        disabled={!!exporting}
        onChange={(e) => {
          setError("");
          setVersion(+e.target.value);
        }}
      >
        {revisions.map((v) => (
          <option key={v} value={v}>
            修订 {v}
          </option>
        ))}
      </select>
      <span role="status">
        {loaded
          ? snapshot.reviews.length + " 条复核"
          : error
            ? "该版本未载入"
            : "正在载入所选版本…"}
      </span>
      {["png", "json", "pdf", "wav"].map((k) => (
        <a
          key={k}
          href={prefix + k + "?index=" + index}
          download
          aria-disabled={!!exporting}
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            void download(k, e.currentTarget.href);
          }}
        >
          {k.toUpperCase()} ↓
        </a>
      ))}
      {exporting && (
        <span role="status">正在生成 {exporting.toUpperCase()}…</span>
      )}
      <audio controls preload="none" src={prefix + "wav"} />
      {loaded && snapshot.reviews.length > 0 && (
        <details className="review-history" key={job.id} open>
          <summary>人工复核记录</summary>
          <ol>
            {snapshot.reviews
              .slice()
              .reverse()
              .map((r, i) => {
                const f = snapshot.frames.find(
                  (item) => item.index === r.index,
                );
                return (
                  <li key={snapshot.reviews.length - i}>
                    <strong>
                      {f
                        ? reviewTarget(f, r.region, snapshot.kind)
                        : "证据 " + r.index}{" "}
                      · {decisions[r.decision]}
                    </strong>
                    <p>{r.reason}</p>
                  </li>
                );
              })}
          </ol>
        </details>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
