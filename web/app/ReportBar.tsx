"use client";
import { useEffect, useState } from "react";
import { base, Job, request } from "./studio-types";
const decisions: Record<string, string> = {
  confirmed: "确认异常",
  dismissed: "驳回疑点",
  reshoot: "要求补拍",
};
export default function ReportBar({ job, index }: { job: Job; index: number }) {
  const [revisions, setRevisions] = useState<number[]>([job.revision]),
    [version, setVersion] = useState(job.revision);
  const [snapshot, setSnapshot] = useState(job),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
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
  const prefix = base + "/jobs/" + job.id + "/reports/" + version + "/";
  return (
    <div className="exports">
      <strong>报告与导出</strong>
      <select
        aria-label="报告版本"
        value={version}
        onChange={(e) => setVersion(+e.target.value)}
      >
        {revisions.map((v) => (
          <option key={v} value={v}>
            修订 {v}
          </option>
        ))}
      </select>
      <span>{snapshot.reviews.length} 条复核</span>
      {["png", "json", "pdf", "wav"].map((k) => (
        <a key={k} href={prefix + k + "?index=" + index} download>
          {k.toUpperCase()} ↓
        </a>
      ))}
      <audio controls preload="none" src={prefix + "wav"} />
      {snapshot.reviews.length > 0 && (
        <p>
          {decisions[snapshot.reviews.at(-1)!.decision]} ·{" "}
          {snapshot.reviews.at(-1)!.reason}
        </p>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
