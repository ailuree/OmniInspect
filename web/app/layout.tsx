import type { Metadata } from "next";
import "./style.css";

export const metadata: Metadata = {
  title: "OmniInspect · 巡检工作台",
  description: "设备交接巡检、可回放证据与人工复核",
};
export default function Layout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
