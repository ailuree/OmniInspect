"use client";
import { useEffect, useRef, useState } from "react";
import { Evidence } from "./studio-types";
export type Layer = "photo" | "heat" | "truth" | "compare";
type Props = {
  photo: string;
  overlay: string | null;
  truth: string | null;
  split: number;
  width: number;
  height: number;
  layer: Layer;
  opacity: number;
  info: Evidence;
  region: number | null;
  select: (n: number | null) => void;
  zoom: number;
  setZoom: (n: number) => void;
};
export default function Viewer(p: Props) {
  const view = useRef<HTMLDivElement>(null),
    drag = useRef<{ x: number; y: number; l: number; t: number } | null>(null);
  const [size, setSize] = useState({ w: 600, h: 420 });
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const o = new ResizeObserver(() =>
      setSize({ w: v.clientWidth, h: v.clientHeight }),
    );
    o.observe(v);
    return () => o.disconnect();
  }, []);
  const scale =
    Math.min((size.w - 30) / p.width, (size.h - 30) / p.height) * p.zoom;
  const w = Math.round(scale * p.width),
    h = Math.round(scale * p.height);
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const box = p.region !== null ? p.info.regions[p.region] : null;
    if (box) {
      v.scrollLeft = ((box[0] + box[2]) / 2) * w - size.w / 2;
      v.scrollTop = ((box[1] + box[3]) / 2) * h - size.h / 2;
    } else if (p.zoom === 1) {
      v.scrollLeft = 0;
      v.scrollTop = 0;
    }
  }, [p.region, p.zoom, p.photo, w, h, size.w, size.h, p.info.regions]);
  return (
    <div
      className="scope-view"
      ref={view}
      tabIndex={0}
      aria-label="证据画布，可缩放和平移"
      onPointerDown={(e) => {
        if (
          e.button !== 0 ||
          !view.current ||
          (e.target instanceof Element && e.target.closest("button"))
        )
          return;
        drag.current = {
          x: e.clientX,
          y: e.clientY,
          l: view.current.scrollLeft,
          t: view.current.scrollTop,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (drag.current && view.current) {
          view.current.scrollLeft = drag.current.l + drag.current.x - e.clientX;
          view.current.scrollTop = drag.current.t + drag.current.y - e.clientY;
        }
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      <div
        className="view-stage"
        style={{
          width: Math.max(w + 30, size.w),
          height: Math.max(h + 30, size.h),
        }}
      >
        <div className="view-image" style={{ width: w, height: h }}>
          <img src={p.photo} alt="电路板原始巡检影像" draggable={false} />
          {p.layer !== "photo" && p.overlay && (
            <img
              className={"image-layer " + p.layer}
              src={p.overlay}
              alt={p.layer === "truth" ? "官方异常区域" : "模型异常热图"}
              draggable={false}
              style={{
                opacity: p.opacity / 100,
                clipPath:
                  p.layer === "compare"
                    ? `inset(0 ${100 - p.split}% 0 0)`
                    : undefined,
              }}
            />
          )}
          {p.layer === "compare" && (
            <>
              {p.truth && (
                <img
                  src={p.truth}
                  className="image-layer truth"
                  alt="分界右侧的官方异常区域"
                  style={{
                    opacity: p.opacity / 100,
                    clipPath: `inset(0 0 0 ${p.split}%)`,
                  }}
                />
              )}
              <div
                className="comparison-divider"
                style={{ left: p.split + "%" }}
                aria-hidden="true"
              />
            </>
          )}
          {p.layer === "heat" &&
            p.info.regions.map(([x, y, r, b], i) => (
              <button
                key={i}
                className={"scope-box " + (p.region === i ? "chosen" : "")}
                style={{
                  left: x * 100 + "%",
                  top: y * 100 + "%",
                  width: (r - x) * 100 + "%",
                  height: (b - y) * 100 + "%",
                }}
                aria-label={"定位疑点 " + (i + 1)}
                onClick={() => {
                  p.select(i);
                  p.setZoom(Math.max(2, p.zoom));
                }}
              >
                <span>R{String(i + 1).padStart(2, "0")}</span>
              </button>
            ))}
          {p.info.focus && p.layer === "heat" && (
            <div
              className="focus-box"
              style={{
                left: p.info.focus.box[0] * 100 + "%",
                top: p.info.focus.box[1] * 100 + "%",
              }}
            >
              <span>{p.info.focus.label}复查</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
