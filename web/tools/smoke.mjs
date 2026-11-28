import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = path.join(root, "output/playwright");
const url = "http://127.0.0.1:3017";
await mkdir(dir, {recursive:true});
const browser = await chromium.launch({channel:process.env.PW_CHANNEL || undefined});
try {
  const page = await browser.newPage({viewport:{width:1440,height:1024},deviceScaleFactor:1});
  page.setDefaultTimeout(12000);
  const failures=[];
  page.on("pageerror",error=>failures.push(error.message));
  if (process.argv.includes("--resume")) {
    const {id,asset,revision} = JSON.parse(await readFile(path.join(dir,"latest.json"),"utf8"));
    await page.goto(url+"/kit?id="+id);
    await page.getByRole("heading",{name:"检查单复核"}).waitFor();
    await page.getByText("需确认接收器实物",{exact:true}).first().waitFor();
    const doc=await (await page.request.get(url+"/api/inspections/"+id)).json();
    assert.equal(doc.revision,revision);
    assert.equal(doc.findings.find(f=>f.key==="17").asset,asset);
    assert.equal((await page.request.get(url+"/api/inspections/"+id+"/media/"+asset)).status(),200);
    console.log("PASS: review, evidence and revision survived restart",id);
  } else {
    await page.goto(url+"/kit");
    await page.getByLabel("上传巡检照片",{exact:true}).setInputFiles(path.join(root,"fixtures/misplaced.png"));
    await page.getByRole("button",{name:"开始巡检"}).click();
    await page.getByRole("heading",{name:"检查单复核"}).waitFor();
    await page.getByRole("button",{name:"查看原图"}).click();
    await page.getByRole("button",{name:"显示标注"}).click();
    await page.locator(".canvas img").evaluate(img=>img.decode());
    await page.screenshot({path:path.join(dir,"review.png")});
    await page.getByLabel("上传补拍照片").setInputFiles(path.join(root,"fixtures/aligned.png"));
    await page.getByRole("button",{name:"照片 2",exact:true}).waitFor();
    await page.getByRole("button",{name:"照片 1",exact:true}).click();
    await page.getByRole("button",{name:"照片 2",exact:true}).click();
    await page.getByLabel("人工复核结论").selectOption("unknown");
    await page.getByLabel("复核依据").fill("需确认接收器实物");
    await page.getByRole("button",{name:"保存复核结论"}).click();
    await page.getByText("需确认接收器实物",{exact:true}).first().waitFor();
    const promise=page.waitForEvent("download");
    await page.getByRole("link",{name:"导出检查单 JSON"}).click();
    const download=await promise;
    const doc=JSON.parse(await readFile(await download.path(),"utf8"));
    assert.equal(doc.revision,3);
    assert.equal(doc.findings.find(f=>f.key==="17").source,"human");
    assert.equal(doc.reviews.length,2);
    await page.getByRole("button",{name:"历史记录"}).click();
    await page.getByRole("button",{name:/上传照片/}).first().click();
    await page.getByRole("heading",{name:"检查单复核"}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("id"),doc.id);
    await writeFile(path.join(dir,"latest.json"),JSON.stringify({id:doc.id,asset:doc.assets[1],revision:doc.revision}));
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    console.log("PASS: upload, overlay, supplement, evidence navigation, review, JSON, history, mobile layout",doc.id);
  }
  assert.deepEqual(failures,[]);
} finally {
  await browser.close();
}
