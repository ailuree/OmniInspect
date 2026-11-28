import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "playwright";
const root = fileURLToPath(new URL("../../", import.meta.url));
const out = path.join(root, "output/playwright"),
  input = path.join(root, ".runtime/studio-test");
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  channel: process.env.PW_CHANNEL || "chrome",
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const url = "http://127.0.0.1:3017";
  await page.goto(url);
  await page.getByRole("button", { name: "官方标注", exact: true }).waitFor();
  await page
    .locator(".view-image img")
    .first()
    .evaluate((el) => el.decode());
  await page
    .locator(".film img,.view-image img")
    .evaluateAll((imgs) => Promise.all(imgs.map((img) => img.decode())));
  await page.screenshot({ path: path.join(out, "pcb-workbench.png") });
  await page.getByRole("button", { name: "官方标注", exact: true }).click();
  await page.locator("img.truth").evaluate((el) => el.decode());
  await page.getByRole("button", { name: "放大", exact: true }).click();
  await page.getByRole("button", { name: "评测结果" }).click();
  await page.getByRole("button", { name: "查看误报 / 漏报案例" }).click();
  assert.ok((await page.locator(".film button").count()) > 0);
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 812, height: 375 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "新建巡检" }).click();
  await page
    .locator("dialog input[type=file]")
    .nth(0)
    .setInputFiles(path.join(input, "sequence.mp4"));
  await page
    .locator("dialog input[type=file]")
    .nth(1)
    .setInputFiles(path.join(input, "note.wav"));
  await page.getByRole("button", { name: "提交巡检" }).click();
  await page.getByLabel("校对中文转写").waitFor({ timeout: 180000 });
  const transcript = await page.getByLabel("校对中文转写").inputValue();
  assert.ok(transcript.length > 0, "real ASR output required");
  await page.getByLabel("校对中文转写").fill("重点检查右上角");
  await page.getByRole("button", { name: "确认并检测" }).click();
  await page.getByLabel("复核结论").waitFor({ timeout: 120000 });
  await page.locator(".frames button").last().click();
  const t = await page.locator("video").evaluate((v) => v.currentTime);
  assert.ok(t > 0);
  await page.getByLabel("复核依据").fill("已对照关键帧，要求复拍右上角。");
  await page.getByLabel("复核结论").selectOption("reshoot");
  await page.getByRole("button", { name: "保存复核", exact: true }).click();
  await page.locator(".exports p").waitFor();
  const files = {};
  for (const k of ["PNG", "WAV", "PDF", "JSON"]) {
    const link = page.getByRole("link", { name: k + " ↓", exact: true });
    const pending = page.waitForEvent("download", { timeout: 120000 });
    await link.click();
    const dl = await pending;
    const bytes = await readFile(await dl.path());
    files[k] = bytes.length;
    if (k === "JSON") {
      const d = JSON.parse(bytes);
      assert.equal(d.reviews.at(-1).decision, "reshoot");
      assert.ok(d.frames.length >= 6 && d.frames.length <= 12);
      assert.equal(d.frames[0].focus.label, "右上");
    }
    if (k === "PDF") assert.equal(bytes.toString("ascii", 0, 4), "%PDF");
    if (k === "WAV") assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    if (k === "PNG") assert.equal(bytes.toString("ascii", 1, 4), "PNG");
  }
  const evidence = { url: page.url(), transcript, videoTime: t, files };
  await writeFile(
    path.join(out, "studio-smoke.json"),
    JSON.stringify(evidence, null, 2),
  );
  console.log(evidence);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
