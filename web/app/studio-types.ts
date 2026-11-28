export type Verdict = "candidate" | "clear" | "uncertain";
export type Evidence = {
  status: Verdict;
  score: number;
  threshold: number;
  regions: number[][];
  quality: string;
  focus?: { label: string; box: number[]; fraction: number };
};
export type Case = Evidence & {
  id: string;
  source: string;
  mask_source: string;
  sha256: string;
  width: number;
  height: number;
  label: string;
  outcome: string;
  demo: boolean;
};
export type Metrics = {
  auc: number;
  mean_iou: number;
  test: number;
  normal: number;
  anomaly: number;
  tp: number;
  tn: number;
  fn: number;
  fp: number;
  uncertain: number;
  median_ms: number;
  train: number;
  calibration: number;
};
export type Frame = Evidence & {
  index: number;
  ms: number;
  width: number;
  height: number;
};
export type Job = {
  id: string;
  revision: number;
  state: string;
  kind: string;
  case: string | null;
  filename: string;
  title: string;
  created: string;
  note: string;
  voice: boolean;
  transcript: string | null;
  frames: Frame[];
  events: { tool: string; detail: string; time: string }[];
  reviews: {
    index: number;
    region: number | null;
    reason: string;
    decision: string;
  }[];
};
export const labels = {
  candidate: "疑似异常",
  clear: "未检出异常",
  uncertain: "待补拍",
};
export const stages: Record<string, string> = {
  queued: "排队中",
  running: "检测中",
  ready: "可复核",
  failed: "处理失败",
  awaiting_transcript: "等待校对转写",
};
export const base = "/api/studio";
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(base + path, { cache: "no-store", ...init });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(
      typeof e.detail === "string" ? e.detail : "请求失败 " + r.status,
    );
  }
  return r.json();
}

export function reviewTarget(
  frame: Frame,
  region: number | null,
  kind: string,
) {
  const area =
    region == null ? "整图" : "区域 R" + String(region + 1).padStart(2, "0");
  return kind === "video"
    ? (frame.ms / 1000).toFixed(3) + " 秒 · " + area
    : area;
}
