// Headless Edge (or --browser=firefox) for quick checks (low priority, one browser):
//   node tools/qa.mjs <url> [--browser=firefox] [--wait=ms] [--shot=file.png] [--eval=file.js] [--size=WxH] [--until=js-expression] [--mobile] [--lang=ja] [--prefs=json]
// --prefs (Firefox only): extra about:config prefs, e.g. '{"dom.media.webcodecs.enabled":false}' for Firefox on Android (no WebCodecs).
// --mobile (Edge only): an Android phone (touch, hover: none, pointer: coarse, mobile UA).
// Prints console errors and the --eval script's result (it runs as an async function body: return a value).
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import puppeteer from "./render-worker/node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js";

os.setPriority(os.constants.priority.PRIORITY_LOW);
const [url, ...rest] = process.argv.slice(2);
const args = new Map(rest.map(a => a.slice(2).split(/=(.*)/s, 2)));
const [w, h] = (args.get("size") ?? "1280x800").split("x").map(Number);
const firefox = args.get("browser") === "firefox";
const browser = await puppeteer.launch(firefox ? {
  browser: "firefox", executablePath: process.env.FIREFOX_PATH ?? "C:/Program Files/Mozilla Firefox/firefox.exe",
  headless: true, defaultViewport: { width: w, height: h },
  extraPrefsFirefox: { "media.autoplay.default": 0, "media.volume_scale": "0.0", ...JSON.parse(args.get("prefs") ?? "{}") },
} : {
  executablePath: process.env.EDGE_PATH ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true, defaultViewport: { width: w, height: h },
  args: ["--edge-skip-compat-layer-relaunch", "--use-angle=d3d11", "--disable-background-networking", "--disable-component-update", "--mute-audio", "--autoplay-policy=no-user-gesture-required"],
});
const out = [];
try {
  const page = await browser.newPage();
  page.on("console", m => { if (["error", "warning"].includes(m.type()) || args.has("log")) out.push(`[${m.type()}] ${m.text()}`.slice(0, 400)); });
  page.on("pageerror", e => out.push(`[pageerror] ${e.message}`.slice(0, 600)));
  page.on("requestfailed", r => out.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`.slice(0, 300)));
  if (args.has("mobile") && !firefox) {
    await page.emulate({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36",
      viewport: { width: w, height: h, deviceScaleFactor: 2, isMobile: true, hasTouch: true } });
  }
  if (args.has("lang")) await page.evaluateOnNewDocument(l => Object.defineProperty(navigator, "languages", { get: () => [l] }) && Object.defineProperty(navigator, "language", { get: () => l }), args.get("lang"));
  if (args.has("storage")) await page.evaluateOnNewDocument(s => { for (const [k, v] of Object.entries(JSON.parse(s))) localStorage.setItem(k, v); }, args.get("storage"));
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  if (args.has("until")) await page.waitForFunction(args.get("until"), { timeout: Number(args.get("wait") ?? 60000), polling: 500 }).catch(e => out.push("[until] " + e.message));
  else await new Promise(r => setTimeout(r, Number(args.get("wait") ?? 5000)));
  if (args.has("eval")) {
    const body = readFileSync(args.get("eval"), "utf8");
    const result = await page.evaluate(`(async () => { ${body} })()`).catch(e => "EVAL ERROR: " + e.message);
    console.log(typeof result === "string" ? result : JSON.stringify(result, null, 1));
  }
  if (args.has("shot")) await page.screenshot({ path: args.get("shot") });
} finally {
  await browser.close();
  if (out.length) console.log(out.join("\n"));
}
