// Performance benchmarks for the site, in one headless Edge on this PC's real GPU (ANGLE D3D11).
//   node tools/bench.mjs load  [--runs=3] [--base=http://localhost:8767/]          page load + roll + score timings
//   node tools/bench.mjs fps   [--counts=1,6,10,20] [--stage=ow-kings-row] [--secs=6]  live stage frame rate / work ms
//   node tools/bench.mjs video [--scene=solo|six] [--speed=slow|normal|fast] [--quality=default|720|1080|1440|4k]
//                              [--fps=30|60] [--codec=auto|avc|vp9|av1|hevc] [--runs=1] [--out=dir]
//   (video: several configs at once with --matrix=file.json: [{scene, speed, quality, fps, codec}, ...])
// Prints one JSON line per measurement (prefixed "BENCH ") so results can be collected with grep.
// The fps mode launches with vsync and the frame-rate limit off, so the rate is what the PC can draw.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";
import puppeteer from "./render-worker/node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js";

os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
const [mode = "video", ...rest] = process.argv.slice(2);
const args = new Map(rest.map(a => a.slice(2).split(/=(.*)/s, 2)));
const BASE = args.get("base") ?? "http://localhost:8767/";
const STAGE = args.get("stage") ?? "ow-kings-row";
const SIX = ["1001 Special Week - Supreme Commander of the Rising Sun", "1002 Silence Suzuka - Trailblazer Bash! [B]",
  "1004 Maruzensky - Gate of Infinity [A]", "1005 Fuji Kiseki - Snowy Integrity", "1006 Oguri Cap - Tracen-ken Outfit",
  "1008 Vodka - 5.5th Anniversary Outfit (Pants)"];
const SOLO = "1016 Narita Brian - Maverick";
const DANCE = "anm_min_eve_type00_dance01_loop";
const SONG = "wowaka - Rolling Girl.mp3";
const emit = o => console.log("BENCH " + JSON.stringify(o));

const gpuUtil = () => { try { return execFileSync("nvidia-smi", ["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"]).toString().trim(); } catch { return "?"; } };

async function launch(extra = []) {
  return puppeteer.launch({
    executablePath: process.env.EDGE_PATH ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: true, defaultViewport: { width: 1280, height: 800 }, protocolTimeout: 1800000,
    args: ["--use-angle=d3d11", "--disable-background-networking", "--disable-component-update", "--mute-audio",
           "--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling",
           "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", ...extra],
  });
}

// A visitor's browser already has its graphics process up (it draws the browser itself); a freshly launched
// headless one starts it on the first WebGL context, which would land on the page's first load as ~0.4 s
// that no real visit pays. So the load benches start it first, on a blank tab (--gpuwarm=0 to skip).
async function warmGpu(browser) {
  if (args.get("gpuwarm") === "0") return;
  const tab = await browser.newPage();
  await tab.evaluate(() => { const gl = document.createElement("canvas").getContext("webgl2", { antialias: true, stencil: true }); gl.getExtension("EXT_color_buffer_float"); gl.clear(gl.COLOR_BUFFER_BIT); gl.finish(); });
  await tab.close();
}

// A free-mode scene: one uma with the jukebox on the Adaptive wash, or six on a 3D stage.
function sceneFor(base, kind, count) {
  const outfits = kind === "solo" ? [SOLO] : Array.from({ length: count }, (_, i) => SIX[i % SIX.length]);
  const n = outfits.length, nulls = () => Array(n).fill(null);
  return { ...base, group: { v: 1, slots: outfits.map(outfit => ({ outfit, tall: null })), tall: false, places: [], transforms: [] },
    dances: Array(n).fill(DANCE), speeds: nulls(), emotes: [], headtracking: [], song: SONG, songStart: 0,
    stage: kind === "solo" ? "@adaptive" : STAGE, tails: nulls(), earSizes: nulls(), ears: nulls(), exprs: nulls(), faces: nulls(),
    camera: false, props: [], hideJukebox: false, unison: false, lamp: 3, notes: "#3a7bff" };
}

async function openFree(browser, storage = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
  await page.evaluateOnNewDocument(s => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  await page.goto(BASE + "?free", { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForFunction(() => window._umaScene && !document.getElementById("save").disabled, { timeout: 120000, polling: 200 });
  return { page, errors };
}

async function setScene(page, kind, count = 6) {
  const t0 = Date.now();
  await page.evaluate(async (scene) => {
    const panel = document.getElementById("crowd-panel");
    const go = new MutationObserver(() => { if (panel.open) { panel.returnValue = "go"; panel.close("go"); } });
    go.observe(panel, { attributes: true });
    await window._umaScene.apply(scene);
  }, sceneFor(await page.evaluate(() => window._umaScene.build()), kind, count));
  // Loaded: the snapshot builds (no uma still loading) with the right count, the stage is up, the save button's free.
  await page.waitForFunction(n => {
    try { const s = window._umaScene.build(); return s.group.slots.length === n && !document.getElementById("save").disabled; } catch { return false; }
  }, { timeout: 300000, polling: 250 }, kind === "solo" ? 1 : count);
  await new Promise(r => setTimeout(r, 2500)); // stage and textures settling
  return Date.now() - t0;
}

async function videoRun(page, cfg) {
  return page.evaluate(async cfg => {
    const fmt = cfg.format ?? "mp4", aa = cfg.aa ?? "fast", shape = cfg.shape ?? "default", length = cfg.length ?? 30;
    const store = { format: fmt, shape, speed: cfg.speed, aa, ytAudio: "silent",
      mp4: { quality: cfg.quality, fps: cfg.fps, length, bitrate: "auto", codec: cfg.codec } };
    localStorage.setItem("uma-download", JSON.stringify(store));
    let got;
    const done = new Promise(r => got = r);
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.download) got({ href: this.href, name: this.download }); else click.call(this); };
    document.getElementById("save").click();
    await new Promise(r => setTimeout(r, 400));
    // The sheet reads the stored settings when it was made: set its controls to match.
    const seg = (id, attr, v) => document.querySelector(`#${id} [data-${attr}="${v}"]`)?.click();
    seg("dl-format", "format", fmt);
    if (fmt === "gif") seg("gif-bg", "bg", cfg.bg ?? "stage");
    seg("dl-speed", "speed", cfg.speed);
    const sel = (id, v) => { const el = document.getElementById(id); if (el && [...el.options].some(o => o.value == v)) { el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); } };
    sel("mp4-quality", cfg.quality); sel("mp4-fps", cfg.fps); sel("mp4-codec", cfg.codec); sel("mp4-length", length); sel("dl-aa", aa); sel("dl-shape", shape);
    await new Promise(r => setTimeout(r, 1200));
    if (document.getElementById("save-go").disabled) { document.querySelector("#save-sheet")?.close?.(); HTMLAnchorElement.prototype.click = click; throw new Error("unsupported: " + (document.getElementById("dl-size")?.textContent ?? "")); }
    const probe = window._umaPerf; probe?.reset();
    const t0 = performance.now();
    document.getElementById("save-go").click();
    const timeout = new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 1500000));
    const fail = new Promise((_, no) => { const iv = setInterval(() => { const l = document.querySelector("#save span")?.textContent; if (/Couldn/.test(l ?? "")) { clearInterval(iv); no(new Error(l + " " + (document.querySelector(".toast,#say")?.textContent ?? ""))); } }, 200); done.then(() => clearInterval(iv)); });
    const { href, name } = await Promise.race([done, timeout, fail]);
    const ms = performance.now() - t0;
    const marks = {};
    for (const m of performance.getEntriesByType("mark")) if (m.name.startsWith("video:") && m.startTime >= t0) marks[m.name.slice(6)] ??= Math.round(m.startTime - t0);
    performance.clearMarks();
    const liveFrames = probe?.frames ?? 0;
    HTMLAnchorElement.prototype.click = click;
    const blob = await (await fetch(href)).blob();
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { ms, name, bytes: blob.size, liveFps: liveFrames / (ms / 1000), marks, b64: btoa(bin) };
  }, cfg);
}

function probeFile(file) {
  try {
    const j = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,width,height,r_frame_rate,nb_frames,bit_rate:format=duration", "-of", "json", file]).toString());
    const v = j.streams.find(s => s.width), a = j.streams.find(s => !s.width);
    return { vcodec: v?.codec_name, size: `${v?.width}x${v?.height}`, rate: v?.r_frame_rate, frames: +v?.nb_frames, acodec: a?.codec_name, dur: +j.format.duration };
  } catch (e) { return { probe: e.message.slice(0, 100) }; }
}

if (mode === "video") {
  const matrix = args.has("matrix") ? JSON.parse(readFileSync(args.get("matrix"), "utf8"))
    : [{ scene: args.get("scene") ?? "solo", speed: args.get("speed") ?? "normal", quality: args.get("quality") ?? "default",
         fps: +(args.get("fps") ?? 30), codec: args.get("codec") ?? "auto" }];
  const runs = +(args.get("runs") ?? 1), out = args.get("out") ?? os.tmpdir();
  mkdirSync(out, { recursive: true });
  const browser = await launch();
  try {
    const byScene = new Map();
    for (const cfg of matrix) {
      let s = byScene.get(cfg.scene);
      if (!s) {
        for (const old of byScene.values()) await old.page.close();
        byScene.clear();
        s = await openFree(browser, { "uma-download": "{}" });
        s.setupMs = await setScene(s.page, cfg.scene, cfg.count ?? 6);
        byScene.set(cfg.scene, s);
      }
      for (let r = 0; r < runs; r++) {
        try {
          const res = await videoRun(s.page, cfg);
          const file = `${out}/${cfg.scene}-${cfg.speed}-${cfg.quality}-${cfg.fps}-${cfg.codec}${cfg.tag ? "-" + cfg.tag : ""}-${r}.${(cfg.format ?? "mp4")}`;
          writeFileSync(file, Buffer.from(res.b64, "base64"));
          emit({ mode, ...cfg, run: r, ms: Math.round(res.ms), bytes: res.bytes, liveFps: +res.liveFps.toFixed(1), marks: res.marks, ...probeFile(file), file, gpu: gpuUtil(), pageErrors: s.errors.splice(0) });
        } catch (e) {
          emit({ mode, ...cfg, run: r, error: e.message.slice(0, 300), errors: s.errors.slice(-3) });
        }
      }
    }
  } finally { await browser.close(); }
}

if (mode === "fps") {
  const counts = (args.get("counts") ?? "1,6,10,20").split(",").map(Number), secs = +(args.get("secs") ?? 6);
  const browser = await launch(["--disable-gpu-vsync", "--disable-frame-rate-limit"]);
  try {
    const s = await openFree(browser, { "uma-perf-auto": "0" }); // no pixel governor: same resolution throughout
    for (const n of counts) {
      const setupMs = await setScene(s.page, n === 1 ? "solo-stage" : "six", n);
      const r = await s.page.evaluate(async secs => {
        const p = window._umaPerf; p.reset();
        const t0 = performance.now();
        await new Promise(r => setTimeout(r, secs * 1000));
        const ms = performance.now() - t0, w = [...p.work].sort((a, b) => a - b);
        const q = f => w[Math.min(w.length - 1, Math.floor(w.length * f))];
        return { fps: p.frames / (ms / 1000), workAvg: w.reduce((a, b) => a + b, 0) / w.length, workP50: q(0.5), workP95: q(0.95),
                 ratio: devicePixelRatio, canvas: [document.getElementById("stage").width, document.getElementById("stage").height] };
      }, secs);
      emit({ mode, count: n, setupMs, fps: +r.fps.toFixed(1), frameMs: +(1000 / r.fps).toFixed(2), workAvg: +r.workAvg.toFixed(2),
             workP50: +r.workP50.toFixed(2), workP95: +r.workP95.toFixed(2), canvas: r.canvas.join("x"), gpu: gpuUtil() });
    }
    if (s.errors.length) console.log(s.errors.slice(-5).join("\n"));
  } finally { await browser.close(); }
}

if (mode === "load") {
  // Page load: daily (new visitor, then Roll) and free mode, cold and warm cache, optionally on an emulated
  // connection (--net=cable: 40 ms RTT, 50 Mbps down, the CDN-ish case; none: localhost as is).
  const runs = +(args.get("runs") ?? 3), net = args.get("net") ?? "none";
  const pages = (args.get("pages") ?? "daily,free").split(",");
  const NETS = { cable: { latency: 40, downloadThroughput: 50e6 / 8, uploadThroughput: 10e6 / 8 }, fast4g: { latency: 85, downloadThroughput: 9e6 / 8, uploadThroughput: 3e6 / 8 } };
  for (let r = 0; r < runs; r++) for (const which of pages) for (const cache of ["cold", "warm"]) {
    const browser = await launch();
    try {
      await warmGpu(browser);
      const page = await browser.newPage();
      const cdp = await page.createCDPSession();
      await cdp.send("Network.enable");
      if (NETS[net]) await cdp.send("Network.emulateNetworkConditions", { offline: false, ...NETS[net] });
      await page.evaluateOnNewDocument(() => {
        let seed = 12345; // the same roll every run (the page rolls with Math.random when there's no sync.php)
        Math.random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
        window.__long = [];
        try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true }); } catch {}
      });
      const url = BASE + (which === "free" ? "?free" : "");
      const readyFn = which === "free"
        ? () => { try { return window._umaScene && !document.getElementById("save").disabled && window._umaScene.build().group.slots.length > 0; } catch { return false; } }
        : () => document.getElementById("roll-button") && !document.getElementById("roll-button").disabled && window._umaPerf?.frames > 0;
      if (cache === "warm") {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
        await page.waitForFunction(readyFn, { timeout: 180000, polling: 50 }).catch(() => {});
        await new Promise(r => setTimeout(r, 4000)); // let background fetches land in the cache
        await page.evaluate(() => localStorage.clear());
      } else {
        await cdp.send("Network.clearBrowserCache");
      }
      let bytes = 0, requests = 0;
      const onFinish = e => { bytes += e.encodedDataLength; requests++; };
      cdp.on("Network.loadingFinished", onFinish);
      const t0 = Date.now();
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
      await page.waitForFunction(readyFn, { timeout: 180000, polling: 20 });
      const ready = Date.now() - t0;
      const atReady = { bytes, requests };
      const nav = await page.evaluate(() => {
        const n = performance.getEntriesByType("navigation")[0], paint = Object.fromEntries(performance.getEntriesByType("paint").map(p => [p.name, p.startTime]));
        const long = window.__long ?? [];
        return { fcp: paint["first-contentful-paint"], dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd, firstFrame: window._umaPerf?.first,
                 tbt: long.reduce((a, [, d]) => a + Math.max(0, d - 50), 0), longest: Math.max(0, ...long.map(([, d]) => d)), longCount: long.length };
      });
      let roll = {};
      if (which === "daily") {
        roll = await page.evaluate(async () => {
          window.__long = [];
          const wp = window._umaPerf; wp.reset();
          document.getElementById("roll-button").click();
          await new Promise((res, rej) => { const iv = setInterval(() => { if (performance.getEntriesByName("roll:score").length) { clearInterval(iv); res(); } }, 20); setTimeout(() => { clearInterval(iv); rej(new Error("roll timeout")); }, 120000); });
          const m = k => performance.getEntriesByName("roll:" + k)[0]?.startTime;
          const c = m("click"), w = [...wp.work];
          return { rollLoaded: m("loaded") - c, rollReveal: m("reveal") - c, rollScore: m("score") - c,
                   rollTbt: window.__long.reduce((a, [, d]) => a + Math.max(0, d - 50), 0), rollWorstFrame: Math.max(...w) };
        }).catch(e => ({ rollError: e.message }));
      }
      const round = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? Math.round(v) : v]));
      emit({ mode, page: which, cache, net, run: r, ready, ...round(nav), ...round(roll), requests: atReady.requests, mb: +(atReady.bytes / 1e6).toFixed(2), mbTotal: +(bytes / 1e6).toFixed(2) });
    } catch (e) { emit({ mode, page: which, cache, net, run: r, error: e.message.slice(0, 200) }); }
    finally { await browser.close(); }
  }
}

// CPU profile helper: top self-time functions of a CDP profile.
function topSelf(profile, top = 45) {
  const self = new Map(), total = profile.samples.length, byId = new Map(profile.nodes.map(n => [n.id, n])), counts = new Map();
  for (const id of profile.samples) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const [id, c] of counts) {
    const f = byId.get(id).callFrame, key = `${f.functionName || "(anon)"} ${f.url.split("/").pop().split("?")[0]}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + c);
  }
  return [...self].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, c]) => `${(100 * c / total).toFixed(1).padStart(5)}%  ${k}`).join("\n");
}
function topTotal(profile, top = 40) {
  const byId = new Map(profile.nodes.map(n => [n.id, n])), counts = new Map(), total = profile.samples.length;
  for (const id of profile.samples) counts.set(id, (counts.get(id) ?? 0) + 1);
  const key = n => `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop().split("?")[0]}:${n.callFrame.lineNumber + 1}`;
  const agg = new Map();
  const walk = (n, seen) => {
    const k = key(n), first = !seen.has(k);
    let sub = counts.get(n.id) ?? 0;
    const next = first ? new Set(seen).add(k) : seen;
    for (const c of n.children ?? []) sub += walk(byId.get(c), next);
    if (first) agg.set(k, (agg.get(k) ?? 0) + sub);
    return sub;
  };
  walk(profile.nodes[0], new Set());
  return [...agg].filter(([k]) => !/^\((root|program|idle|garbage)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, top)
    .map(([k, c]) => `${(100 * c / total).toFixed(1).padStart(5)}%  ${k}`).join("\n");
}
// CPU profile of a daily roll on a fresh page (node tools/bench.mjs rprofile).
if (mode === "rprofile") {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => { let seed = 12345; Math.random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296); });
    page.on("console", m => { if (["error", "warning"].includes(m.type())) console.log(`[${m.type()}] ${m.text().slice(0, 300)}`); });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => !document.getElementById("roll-button")?.disabled && window._umaPerf?.frames > 0, { timeout: 120000 });
    await new Promise(r => setTimeout(r, 2000));
    const cdp = await page.createCDPSession();
    await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 }); await cdp.send("Profiler.start");
    const net = [], t0 = Date.now(), started = new Map();
    page.on("request", r => started.set(r, Date.now() - t0));
    page.on("requestfinished", r => { const t = r.timing?.() ?? {}; net.push(`${String(started.get(r)).padStart(5)} -> ${String(Date.now() - t0).padStart(5)}  ${r.url().split("/").slice(3).join("/").slice(0, 70)}  [queue ${Math.round(t.connectStart ?? -1)}ms send ${Math.round(t.sendStart ?? -1)} hdr ${Math.round(t.receiveHeadersEnd ?? -1)}]`); });
    const marks = await page.evaluate(async () => {
      document.getElementById("roll-button").click();
      await new Promise(r => { const iv = setInterval(() => { if (performance.getEntriesByName("roll:score").length) { clearInterval(iv); r(); } }, 20); });
      const c = performance.getEntriesByName("roll:click")[0].startTime;
      return Object.fromEntries(performance.getEntriesByType("mark").filter(m => m.name.startsWith("roll:")).map(m => [m.name, Math.round(m.startTime - c)]));
    });
    const { profile } = await cdp.send("Profiler.stop");
    console.log(JSON.stringify(marks)); console.log(net.join("\n"));
    console.log(topSelf(profile, 30)); console.log("--- inclusive ---\n" + topTotal(profile, 40));
  } finally { await browser.close(); }
}

// CPU profile of a cold page load up to ready (node tools/bench.mjs cprofile [--free]): long tasks, and the
// functions inside the longest one.
if (mode === "cprofile") {
  const browser = await launch();
  try {
    await warmGpu(browser);
    const page = await browser.newPage();
    const cdp = await page.createCDPSession();
    await cdp.send("Network.enable"); await cdp.send("Network.clearBrowserCache");
    await page.evaluateOnNewDocument(() => {
      let seed = 12345; Math.random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
      window.__long = [];
      try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask", buffered: true }); } catch {}
    });
    await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 }); await cdp.send("Profiler.start");
    const free = args.has("free");
    await page.goto(BASE + (free ? "?free" : ""), { waitUntil: "domcontentloaded" });
    await page.waitForFunction(free
      ? () => { try { return window._umaScene && !document.getElementById("save").disabled && window._umaScene.build().group.slots.length > 0; } catch { return false; } }
      : () => !document.getElementById("roll-button")?.disabled && window._umaPerf?.frames > 0, { timeout: 120000, polling: 20 });
    const { profile } = await cdp.send("Profiler.stop");
    const info = await page.evaluate(() => ({ long: window.__long, origin: performance.timeOrigin }));
    console.log("long tasks [start, ms]:", JSON.stringify(info.long));
    // Samples inside the longest task: profile timestamps are in microseconds on the monotonic clock.
    const [ls, ld] = info.long.reduce((a, b) => b[1] > a[1] ? b : a, [0, 0]);
    const t0 = profile.startTime; let t = t0; const times = profile.timeDeltas.map(d => (t += d));
    // Align: the profiler started a moment before navigation, so find the offset with performance.timeOrigin
    const offset = (info.origin * 1000 - (Date.now() * 1000 - (profile.endTime - profile.startTime) - 0)) ; // rough, unused
    const startUs = profile.startTime;
    const sub = { ...profile, samples: [], timeDeltas: [] };
    // Use a window search: the densest run of non-idle samples of ld ms near ls.
    const byId = new Map(profile.nodes.map(n => [n.id, n]));
    const busy = profile.samples.map(id => !/^\((idle|program)\)/.test(byId.get(id).callFrame.functionName));
    let best = 0, bestAt = 0, w = 0, j = 0;
    for (let i = 0; i < times.length; i++) { while (times[i] - times[j] > ld * 1000) { w -= busy[j]; j++; } w += busy[i]; if (w > best) { best = w; bestAt = j; } }
    for (let i = bestAt; i < times.length && times[i] - times[bestAt] <= ld * 1000; i++) sub.samples.push(profile.samples[i]);
    console.log(`longest task ${ld} ms at ${ls}; ${sub.samples.length} samples`);
    console.log(topSelf(sub, 30)); console.log("--- inclusive ---\n" + topTotal(sub, 45));
    console.log("=== whole load ===\n" + topTotal(profile, 30));
    // Inclusive ms of a few named functions over the whole load (sample time deltas).
    const keyOf = n => `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop().split("?")[0]}`;
    const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const want = (args.get("fns") ?? "onFirstUse three.module.min.js,buildDecor stage.js,getContext three.module.min.js,compileAsync three.module.min.js,adaptiveThumb ").split(",");
    const ms = Object.fromEntries(want.map(w => [w, 0]));
    profile.samples.forEach((id, i) => {
      const d = (profile.timeDeltas[i + 1] ?? 0) / 1000, seen = new Set();
      for (let n = id; n != null; n = parent.get(n)) { const k = keyOf(byId.get(n)); for (const w of want) if (!seen.has(w) && k.startsWith(w)) { ms[w] += d; seen.add(w); } }
    });
    if (args.has("callers")) { // who's under the named function: the nearest caller outside three, in ms
      const target = args.get("callers") === true || args.get("callers") === "true" ? "onFirstUse" : args.get("callers"), by = new Map();
      profile.samples.forEach((id, i) => {
        const d = (profile.timeDeltas[i + 1] ?? 0) / 1000; let hit = false, path = [];
        for (let n = id; n != null; n = parent.get(n)) { const f = byId.get(n).callFrame; if (f.functionName === target) hit = true; else if (hit && !/three\.module/.test(f.url) && f.functionName) path.push(`${f.functionName}:${f.lineNumber + 1}`); if (path.length >= 4) break; }
        if (hit) { const k = path.join(" < "); by.set(k, (by.get(k) ?? 0) + d); }
      });
      console.log([...by].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${Math.round(v).toString().padStart(5)} ms  ${k}`).join("\n"));
    }
    if (args.has("tree")) { // the named function's callees, inclusive ms, two levels down
      const [fn, line] = args.get("tree").split(":"), incl = new Map();
      const dOf = new Map(); profile.samples.forEach((id, i) => dOf.set(id, (dOf.get(id) ?? 0) + (profile.timeDeltas[i + 1] ?? 0) / 1000));
      const sum = id => { if (incl.has(id)) return incl.get(id); const n = byId.get(id); let t = dOf.get(id) ?? 0; for (const c of n.children ?? []) t += sum(c); incl.set(id, t); return t; };
      const label = n => `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop().split("?")[0]}:${n.callFrame.lineNumber + 1}`;
      const merge = ids => { const m = new Map(); for (const id of ids) { const k = label(byId.get(id)); const e = m.get(k) ?? { t: 0, ids: [] }; e.t += sum(id); e.ids.push(id); m.set(k, e); } return [...m].sort((a, b) => b[1].t - a[1].t); };
      const roots = profile.nodes.filter(n => (n.callFrame.functionName || "(anon)") === fn && (!line || n.callFrame.lineNumber + 1 === +line)).map(n => n.id);
      for (const [k, e] of merge(roots)) {
        console.log(`${Math.round(e.t)} ms  ${k}`);
        for (const [k2, e2] of merge(e.ids.flatMap(id => byId.get(id).children ?? [])).slice(0, 25)) {
          if (e2.t < 4) continue; console.log(`   ${Math.round(e2.t).toString().padStart(5)} ms  ${k2}`);
          for (const [k3, e3] of merge(e2.ids.flatMap(id => byId.get(id).children ?? [])).slice(0, 6)) if (e3.t >= 8) console.log(`         ${Math.round(e3.t).toString().padStart(5)} ms  ${k3}`);
        }
      }
    }
    console.log("inclusive ms:", JSON.stringify(Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.round(v)]))));
  } finally { await browser.close(); }
}

// Draw calls and programs per live frame (node tools/bench.mjs draws --count=6).
if (mode === "draws") {
  const n = +(args.get("count") ?? 6);
  const browser = await launch();
  try {
    const s = await openFree(browser, { "uma-perf-auto": "0" });
    await setScene(s.page, n === 1 ? "solo" : "six", n);
    if (args.has("eval")) console.log(JSON.stringify(await s.page.evaluate(`(async () => { ${readFileSync(args.get("eval"), "utf8")} })()`), null, 1));
    console.log(JSON.stringify(await s.page.evaluate(async () => {
      const proto = WebGL2RenderingContext.prototype, counts = { drawElements: 0, drawArrays: 0, drawElementsInstanced: 0, drawArraysInstanced: 0, useProgram: 0, texSubImage2D: 0, uniformMatrix4fv: 0, bindTexture: 0 };
      const orig = {};
      for (const k of Object.keys(counts)) { orig[k] = proto[k]; proto[k] = function (...a) { counts[k]++; return orig[k].apply(this, a); }; }
      const f0 = window._umaPerf.frames;
      await new Promise(r => setTimeout(r, 2000));
      const frames = window._umaPerf.frames - f0;
      for (const k of Object.keys(counts)) proto[k] = orig[k];
      return Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, +(v / frames).toFixed(1)]));
    })));
  } finally { await browser.close(); }
}

// Live stage CPU profile at N umas (node tools/bench.mjs lprofile --count=100).
if (mode === "lprofile") {
  const n = +(args.get("count") ?? 100);
  const browser = await launch(["--disable-gpu-vsync", "--disable-frame-rate-limit"]);
  try {
    const s = await openFree(browser, { "uma-perf-auto": "0" });
    await setScene(s.page, "six", n);
    const cdp = await s.page.createCDPSession();
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await cdp.send("Profiler.start");
    await new Promise(r => setTimeout(r, 4000));
    const { profile } = await cdp.send("Profiler.stop");
    console.log(topSelf(profile, +(args.get("top") ?? 45)));
    console.log("--- inclusive ---\n" + topTotal(profile, 45));
    if (args.has("save")) writeFileSync(args.get("save"), JSON.stringify(profile));
  } finally { await browser.close(); }
}

// CPU profile of one export: top self-time functions (node tools/bench.mjs profile --scene=six --speed=normal).
if (mode === "profile") {
  const cfg = { scene: args.get("scene") ?? "six", speed: args.get("speed") ?? "normal", quality: args.get("quality") ?? "default",
                fps: +(args.get("fps") ?? 30), codec: args.get("codec") ?? "auto" };
  const browser = await launch();
  try {
    const s = await openFree(browser, { "uma-download": "{}" });
    await setScene(s.page, cfg.scene, 6);
    const cdp = await s.page.createCDPSession();
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    await cdp.send("Profiler.start");
    const res = await videoRun(s.page, cfg);
    const { profile } = await cdp.send("Profiler.stop");
    emit({ mode, ...cfg, ms: Math.round(res.ms), marks: res.marks });
    console.log(topSelf(profile, +(args.get("top") ?? 45)));
    console.log("--- inclusive ---\n" + topTotal(profile, 50));
    if (args.has("save")) writeFileSync(args.get("save"), JSON.stringify(profile));
  } finally { await browser.close(); }
}
