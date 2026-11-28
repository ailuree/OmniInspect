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
  const selected = page.locator('.film button[aria-pressed="true"]');
  assert.match(await selected.innerText(), /误报|漏报/);
  await page.getByText("官方正常 · 原图", { exact: true }).waitFor();
  await page
    .locator(".film button")
    .filter({ hasText: "漏报" })
    .first()
    .click();
  const split = page.getByRole("slider", { name: "对照分界位置" });
  assert.equal(new URL(page.url()).searchParams.get("view"), "compare");
  await page.reload();
  await selected.waitFor();
  assert.match(await selected.innerText(), /漏报/);
  await split.press("End");
  assert.equal(await split.inputValue(), "100");
  await split.press("Home");
  assert.equal(await split.inputValue(), "0");
  await page
    .locator(".view-image img")
    .evaluateAll((imgs) => Promise.all(imgs.map((img) => img.decode())));
  assert.equal(await page.locator(".view-image .truth").count(), 1);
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
  const openUpload = page.getByRole("button", { name: "新建巡检" });
  await openUpload.click();
  const media = page.locator("dialog input[type=file]").first();
  await media.setInputFiles({
    name: "empty.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(0),
  });
  await page.getByRole("alert").filter({ hasText: "文件为空" }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "提交巡检" }).isEnabled(),
    false,
  );
  await media.setInputFiles(path.join(input, "sequence.mp4"));
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await openUpload.click();
  assert.equal(
    await page.getByRole("button", { name: "提交巡检" }).isEnabled(),
    false,
  );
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
  const reason = page.getByLabel("复核依据");
  await reason.fill("首帧草稿");
  await page.locator(".frames button").last().click();
  assert.equal(await reason.inputValue(), "");
  await page.locator(".frames button").first().click();
  assert.equal(await reason.inputValue(), "首帧草稿");
  await page.locator(".frames button").last().click();
  const t = await page.locator("video").evaluate((v) => v.currentTime);
  assert.ok(t > 0);
  await page.getByLabel("复核依据").fill("已对照关键帧，要求复拍右上角。");
  await page.getByLabel("复核结论").selectOption("reshoot");
  await page.getByRole("button", { name: "保存复核", exact: true }).click();
  await page.locator(".exports p").waitFor();
  assert.match(
    await page.locator(".review-history strong").innerText(),
    /秒 · 整图/,
  );
  await page.route(
    "**/reports/*/pdf?*",
    (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "请重试生成" }),
      }),
    { times: 1 },
  );
  await page.getByRole("link", { name: "PDF ↓", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "请重试生成" }).waitFor();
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
