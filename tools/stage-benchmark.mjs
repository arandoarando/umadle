// Run under Idle priority on Windows:
// cmd /c start "" /low /b /wait node tools/stage-benchmark.mjs --out=stage-results.json
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "./render-worker/node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = new Map(process.argv.slice(2).map(arg => arg.slice(2).split(/=(.*)/s, 2)));
const counts = (args.get("counts") ?? "1,10,30,100").split(",").map(Number);
const repeats = Number(args.get("repeats") ?? 3);
const windowMs = Number(args.get("window") ?? 1800);
const variants = (args.get("variants") ?? "normal").split(",");
const output = path.resolve(args.get("out") ?? "stage-results.json");
const source = args.get("source");
const compareSource = args.get("compare-source");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
os.setPriority(os.constants.priority.PRIORITY_LOW);
const siteFile = name => path.join(root, "site", name);
const originals = ["index.html", "umac.js"];
if (args.has("snapshot")) {
  const folder = path.resolve(args.get("snapshot"));
  mkdirSync(folder, { recursive: true });
  for (const name of originals) writeFileSync(path.join(folder, name), readFileSync(siteFile(name)), { flag: "wx" });
}
const code = (name, directory) => readFileSync(directory && originals.includes(name) ? path.join(directory, name) : siteFile(name), "utf8");
const probe = readFileSync(new URL("stage-benchmark-probe.js", import.meta.url), "utf8");
function insert(html, before, injection, after) {
  if (!html.includes(before)) throw new Error(`Benchmark hook is out of date: ${before}`);
  return html.replace(before, () => injection + before + (after ?? ""));
}
function instrument(html) {
  const hooks = [
    ["  const dt = clock.getDelta();", "  bench.frameStart();\n"],
    ["  const songT = stageClock();\n  keepTime", "  let started = performance.now();\n"],
    ["  mixer?.update(dt);", '  bench.endSection("beat", started); started = performance.now();\n'],
    ["  popUma();\n  animateHops();", '  bench.endSection("mixers", started);\n'],
    ["  uma?.userData.updateFace();", "  started = performance.now();\n"],
    ["  uma?.userData.updateCloth?.(dt);", '  bench.endSection("face", started); started = performance.now();\n'],
    ["  placeExtraSpinners();\n  umaMenu?.update();", '  bench.endSection("springs", started); started = performance.now();\n'],
    ["  const now = performance.now() / 1000;\n  const beat = songT", '  bench.endSection("stageUI", started);\n'],
    ["  renderStage();\n});", '  started = performance.now(); const gpuQuery = bench.startRender();\n'],
  ];
  for (const [anchor, code] of hooks) html = insert(html, anchor, code);
  html = html.replace("  renderStage();\n});",
    '  renderStage();\n  bench.endSection("renderJS", started); bench.endRender(gpuQuery);\n});');
  html = html.replace("function stageClock() {",
    "function stageClock() {\n  if (bench.songStarted) return (performance.now() - bench.songStarted) / 1000;");
  html = html.replace("if (IS_FREE_URL && duet.extras.length >= SAFE_UMAS",
    'if (bench.variant !== "full-outlines" && IS_FREE_URL && duet.extras.length >= SAFE_UMAS');
  return insert(html, "if (GOLDEN) goldenFreddy();", probe + "\nif (URL_PARAMS.has('stage-benchmark')) {} else ");
}
const listener = net.createServer();
await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
const { port } = listener.address();
await new Promise(resolve => listener.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const python = path.join(root, "tools", ".venv", "Scripts", "python.exe");
const server = spawn(python, ["serve.py", String(port)], { cwd: root, windowsHide: true, stdio: "ignore" });
let browser;
const results = [];

function percentile(values, p) {
  const ordered = values.toSorted((a, b) => a - b);
  return ordered[Math.max(0, Math.ceil(p * ordered.length) - 1)];
}
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
function summarize({ frames, resources, gpu }) {
  const intervals = frames.slice(1).map((f, i) => f.at - frames[i].at);
  const passes = Object.fromEntries(
    ["js", "mixers", "face", "springs", "beat", "stageUI", "renderJS"].map(key => [key, mean(frames.map(f => f[key]))]));
  return { frames: frames.length, meanMs: mean(intervals), p95Ms: percentile(intervals, 0.95), fps: 1000 / mean(intervals),
    ...passes, gpuMs: gpu.length ? mean(gpu) : null, ...resources };
}

async function withPage(task, directory = source) {
  const index = code("index.html", directory);
  const html = args.has("smoke") ? index : instrument(index);
  browser = await puppeteer.launch({ executablePath: process.env.EDGE_PATH ??
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true,
    args: ["--use-angle=d3d11", "--disable-background-networking", "--disable-component-update", "--mute-audio"] });
  try {
    const page = await browser.newPage();
    const system = await browser.target().createCDPSession();
    const idle = async () => {
      const { processInfo } = await system.send("SystemInfo.getProcessInfo");
      for (const { id } of processInfo) {
        try { os.setPriority(id, os.constants.priority.PRIORITY_LOW); }
        catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
    };
    await idle();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.setBypassServiceWorker(true);
    const cdp = await page.createCDPSession();
    await cdp.send("Network.enable");
    await cdp.send("Network.setBlockedURLs", { urls: ["https://*", "http://umadle.me/*", "http://arando.uk/*"] });
    await cdp.send("Fetch.enable", { patterns: [
      { urlPattern: origin + "/*", resourceType: "Document" },
      { urlPattern: origin + "/*.php*" },
      ...(directory ? [{ urlPattern: origin + "/umac.js*" }] : []),
    ] });
    cdp.on("Fetch.requestPaused", ({ requestId, request, resourceType }) => {
      const isPhp = new URL(request.url).pathname.endsWith(".php");
      const response = isPhp ? "{}" : resourceType === "Document" ? html : code("umac.js", directory);
      const contentType = isPhp ? "application/json" : resourceType === "Document" ? "text/html" : "text/javascript";
      cdp.send("Fetch.fulfillRequest", { requestId, responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: contentType + "; charset=utf-8" }],
        body: Buffer.from(response).toString("base64") }).catch(error => errors.push(error.message));
    });
    const result = await task(page, cdp, idle);
    if (errors.length) throw new Error(errors.join("\n"));
    return result;
  } finally {
    await browser.close();
    browser = undefined;
  }
}

try {
  for (let tries = 0; ; tries++) {
    try { await fetch(origin + "/app.webmanifest"); break; }
    catch (error) { if (tries === 30) throw error; await sleep(100); }
  }
  if (args.has("smoke")) {
    for (const [mode, query] of [["Free", "?free"], ["Daily", ""]]) {
      await withPage(async (page, cdp, idle) => {
        await page.goto(origin + "/" + query, { waitUntil: "domcontentloaded", timeout: 45000 });
        await idle();
        await page.waitForSelector("body.ready", { timeout: 30000 });
        if (mode === "Daily") {
          const roll = await page.waitForSelector("#roll-button", { visible: true, timeout: 5000 });
          await roll.click();
          await page.waitForSelector("body.rolled", { timeout: 20000 });
        } else {
          await page.click("#picker-toggle");
          await page.click("#pick-duet");
          await page.$eval("#pick-count", slider => {
            slider.value = slider.max;
            slider.dispatchEvent(new Event("input"));
            slider.dispatchEvent(new Event("change"));
          });
          await page.waitForSelector("#crowd-panel[open]", { timeout: 5000 });
          await page.click("#crowd-panel .close");
          await page.waitForFunction(() => document.getElementById("pick-count").value === "2", { timeout: 5000 });
        }
        await sleep(1500);
      });
      console.log(`${mode} loaded without console errors`);
    }
  } else {
    const sources = [{ label: compareSource ? "before" : "current", directory: source }];
    if (compareSource) sources.push({ label: "after", directory: compareSource });
    for (let run = 0; run < repeats; run++) for (const variant of variants) for (const count of counts) {
      for (const { label, directory } of run % 2 ? sources.toReversed() : sources) {
        const result = await withPage(async (page, cdp, idle) => {
          await page.goto(origin + "/?free&stage-benchmark", { waitUntil: "domcontentloaded", timeout: 45000 });
          await page.waitForFunction(() => !!window.stageBenchmark, { timeout: 30000 });
          await idle();
          const fixedPose = args.has("fixed-pose");
          const loaded = await page.evaluate((n, v, fixed) => window.stageBenchmark.init(n, v, fixed), count, variant, fixedPose);
          if (fixedPose) {
            const image = await page.evaluate(() => window.stageBenchmark.fixedPose());
            writeFileSync(`${output}.${count}-${label}-pose.png`, Buffer.from(image, "base64"));
            return { run: run + 1, label, variant, count, ...loaded };
          }
          await sleep(1100);
          await cdp.send("HeapProfiler.collectGarbage");
          const heap = await cdp.send("Runtime.getHeapUsage");
          await idle();
          const sample = await page.evaluate(duration => window.stageBenchmark.run(duration), windowMs);
          if (sample.frames.length < 4) throw new Error("Fewer than four frames in the sample");
          let comparison;
          if (args.has("compare-outlines") && label !== "before" && variant === "normal" && run === 0) {
            const { full, lod, ...change } = await page.evaluate(() => window.stageBenchmark.compareOutlines());
            writeFileSync(`${output}.${count}-full.png`, Buffer.from(full, "base64"));
            writeFileSync(`${output}.${count}-lod.png`, Buffer.from(lod, "base64"));
            comparison = change;
          }
          if (args.has("verify-pool")) console.log(await page.evaluate(() => window.stageBenchmark.verifyPool()));
          return { run: run + 1, label, variant, count, ...loaded, ...summarize(sample), heap, comparison, sample };
        }, directory);
        results.push(result);
        const { sample, ...summary } = result;
        console.log(JSON.stringify(summary));
        writeFileSync(output, JSON.stringify({ counts, repeats, windowMs, results }, null, 2));
      }
    }
  }
} finally {
  try { await browser?.close(); }
  finally { server.kill(); }
}
