import { chromium } from "playwright";
import { pathToFileURL } from "node:url";
let browser;
for (const channel of [
  process.env.PW_CHANNEL,
  "chrome",
  "msedge",
  undefined,
].filter((v, i, a) => a.indexOf(v) === i)) {
  try {
    browser = await chromium.launch({ channel });
    break;
  } catch {}
}
if (!browser) throw new Error("Chromium browser required");
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(process.argv[2]).href);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({
    path: process.argv[3],
    preferCSSPageSize: true,
    printBackground: true,
  });
} finally {
  await browser.close();
}
