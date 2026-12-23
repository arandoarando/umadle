// Reads how one person moves in a video, away from the page so it stays smooth. Nothing leaves the device: the
// models come to the video (site/capture, see LICENSES.txt there), and run on the graphics card where the browser can.
//
// In:  { do: "load" }, { do: "open", id, file }, { do: "people", id, t, frame? }, { do: "run", run, from, to, fps, box, loose }, { do: "still", id, box } (the pose in the
//      picture last sent with "people"), { do: "stop" }, { do: "end" },
//      { do: "frame", n, frame } (an answer to "need", for a video only the page can decode)
// What comes back carries the id or run it's about, so anything late can be told from what's wanted now.
// Out: { do: "loading", x }, { do: "ready", gpu }, { do: "opened", ok, ... }, { do: "people", t, people, w, h }, { do: "need", t },
//      { do: "pose", i, count, params, cam, dots, box } (params null where the person's out of sight), { do: "forget", from, to }
//      (those frames were somebody else), { do: "look", frame },
//      { do: "still", id, params, cam, dots }, { do: "done", moving }, { do: "failed", message }
import * as mb from "../vendor/mediabunny.min.mjs?v=2";

const HERE = new URL("../", import.meta.url), FILES = [["people", "capture/people.onnx?v=1", 10126570], ["body", "capture/body.onnx?v=1", 80001364], ["fit", "capture/fit.onnx?v=1", 3040904]];
const SIZE = 288, FIND = 416, WIDE = 1920; // the pose model's picture, the person finder's, and the most of a frame that's kept
const BODY = [...Array(21).keys(), 41, 62, 63, 64, 65, 66, 67, 68, 69]; // which of the 70 points are the body's own, not fingers
const post = (msg, move) => self.postMessage(msg, move ?? []), clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// --- The models ---------------------------------------------------------------------------------------------
let ort = null, models = null, loading = null;
async function fetchAll(onProgress) {
  const total = FILES.reduce((s, f) => s + f[2], 0), got = {}, kept = await caches.open("studio-capture").catch(() => null); // kept by the browser, so it's downloaded once
  let done = 0;
  for (const [name, path, size] of FILES) {
    const url = new URL(path, HERE).href, was = await kept?.match(url).catch(() => null), start = done;
    let data = was ? new Uint8Array(await was.arrayBuffer()) : null;
    if (!data || data.length !== size) {
      const res = await fetch(url);
      if (!res.ok || !res.body) throw new Error("Couldn't download the motion tracker. Check your connection and try again.");
      data = new Uint8Array(size);
      let at = 0;
      for (const reader = res.body.getReader(); ;) { const { done: end, value } = await reader.read(); if (end) break; if (at + value.length > size) throw new Error("The motion tracker didn't finish downloading. Try again."); data.set(value, at); at += value.length; onProgress((start + at) / total); }
      if (at !== size) throw new Error("The motion tracker didn't finish downloading. Try again.");
      await kept?.put(url, new Response(data, { headers: { "Content-Type": "application/octet-stream" } })).catch(() => {});
    }
    got[name] = data; done = start + size; onProgress(done / total);
  }
  return got;
}
async function load({ cpu = false } = {}) {
  if (models) return models;
  return loading ??= (async () => {
    const files = await fetchAll(x => post({ do: "loading", x }));
    post({ do: "loading", x: 1 });
    ort = await import("../capture/ort/ort.webgpu.min.mjs");
    ort.env.wasm.wasmPaths = new URL("capture/ort/", HERE).href;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    ort.env.logLevel = "error";
    // The models are at half precision, which a graphics card has to know.
    const adapter = cpu ? null : await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" }).catch(() => null), make = (file, on) => ort.InferenceSession.create(file, { executionProviders: [on] });
    let gpu = !!adapter?.features.has("shader-f16"), body, people;
    if (gpu) try { body = await make(files.body, "webgpu"); people = await make(files.people, "webgpu"); await body.run({ image: new ort.Tensor("uint8", new Uint8Array(SIZE * SIZE * 3), [1, SIZE, SIZE, 3]), cliff_cond: new ort.Tensor("float32", new Float32Array(3), [1, 3]) }); } catch (e) { console.warn("Motion capture on the graphics card failed; using the processor.", e); gpu = false; }
    if (!gpu) { body = await make(files.body, "wasm"); people = await make(files.people, "wasm"); }
    const fit = await make(files.fit, "wasm"); // thousands of tiny sums: quicker here
    return models = { body, people, fit, gpu, link: fit.inputNames.find(n => !["crop_box", "cam"].includes(n)) };
  })().catch(e => { loading = null; throw e; });
}

// The graphics card's share is only let go straight away when it's asked for.
async function end() {
  const had = await loading?.catch(() => null);
  models = null;
  for (const m of [had?.body, had?.people, had?.fit]) await m?.release().catch(() => {});
  try { (await ort?.env.webgpu?.device)?.destroy(); } catch {}
}

// --- The video ------------------------------------------------------------------------------------------------
const canvas = (w, h, often = false) => { const c = new OffscreenCanvas(w, h); return [c, c.getContext("2d", { willReadFrequently: often })]; };
const [frame, G] = canvas(16, 16), [crop, CG] = canvas(SIZE, SIZE, true), [find, FG] = canvas(FIND, FIND, true), [tiny, TG] = canvas(96, 54, true), [patch, PG] = canvas(16, 16, true);
for (const g of [G, CG, FG, TG, PG]) g.imageSmoothingQuality = "medium";
let film = null, opens = 0, running = null, asks = 0; // film: the video that's open, { sink, first }
const waiting = new Map(); // question -> what to do with the frame
async function open(file) {
  const mine = ++opens, old = film;
  running = film = null;
  old?.input?.dispose?.();
  let input = null, next, said;
  try {
    input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
    const track = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw new Error("it can't be decoded here");
    const stats = await track.computePacketStats(120).catch(() => null), first = await track.getFirstTimestamp();
    next = { input, first, sink: new mb.VideoSampleSink(track) };
    said = { ok: true, length: await track.computeDuration().catch(() => 0) - first, fps: stats?.averagePacketRate ?? 30 };
  } catch (e) { console.info("The page will play this video for the tracker:", e?.message); next = { input, first: 0, sink: null }; said = { ok: false, length: 0, fps: 30 }; }
  said.sound = !!await input?.getPrimaryAudioTrack().catch(() => null);
  if (mine !== opens) { input?.dispose?.(); return null; } // another was opened meanwhile
  film = next;
  return said;
}
function fit(w, h) { const k = Math.min(1, WIDE / Math.max(w, h)), W = Math.max(2, Math.round(w * k)), H = Math.max(2, Math.round(h * k)); if (frame.width !== W || frame.height !== H) { frame.width = W; frame.height = H; G.imageSmoothingQuality = "medium"; } return [W, H]; }
function put(sample) { const [W, H] = fit(sample.displayWidth, sample.displayHeight); sample.draw(G, 0, 0, W, H); sample.close(); }
function putBitmap(b) { const [W, H] = fit(b.width, b.height); G.drawImage(b, 0, 0, W, H); b.close(); }
const ask = t => new Promise(r => { const n = ++asks; waiting.set(n, r); post({ do: "need", n, t }); }), giveUp = () => { for (const r of waiting.values()) r(null); waiting.clear(); };
// Each frame wanted, drawn on `frame`. Yields false where the video has none.
async function* frames(times, { sink, first }) {
  if (sink) { for await (const s of sink.samplesAtTimestamps(times.map(t => t + first))) { if (s) put(s); yield !!s; } }
  else for (const t of times) { const b = await ask(t); if (b) putBitmap(b); yield !!b; }
}

// --- Finding people -------------------------------------------------------------------------------------------
const GRID = [8, 16, 32].flatMap(s => { const n = FIND / s, out = []; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out.push([x, y, s]); return out; });
const overlap = (a, b) => { const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]); if (w <= 0 || h <= 0) return 0; const i = w * h; return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i); };
// Animals (and teddy bears) on two legs have a body that can be read too, but the finder's seldom sure what they are. loose: anything
// alive counts, however faint; near: and anything at all where the body was last seen.
const ALIVE = [14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 77];
async function people(least = 0.35, loose = false, near = null) { // [{ box: [x1, y1, x2, y2] in the frame, score, loose }], surest first
  const W = frame.width, H = frame.height, k = Math.min(FIND / W, FIND / H);
  FG.fillStyle = "rgb(114,114,114)"; FG.fillRect(0, 0, FIND, FIND);
  FG.drawImage(frame, 0, 0, Math.round(W * k), Math.round(H * k));
  const px = FG.getImageData(0, 0, FIND, FIND).data, n = FIND * FIND, x = new Float32Array(n * 3);
  for (let i = 0, p = 0; i < n; i++, p += 4) { x[i] = px[p + 2]; x[n + i] = px[p + 1]; x[2 * n + i] = px[p]; }
  const out = (await models.people.run({ images: new ort.Tensor("float32", x, [1, 3, FIND, FIND]) })).output.data, list = [];
  GRID.forEach(([gx, gy, s], i) => {
    const o = i * 85, there = out[o + 4], man = there * out[o + 5], sure = man >= least;
    let score = man;
    if (!sure) {
      if (!loose || there < 0.2) return;
      for (const c of ALIVE) score = Math.max(score, there * out[o + 5 + c] * 0.9);
      if (score < 0.16 && !near) return;
    }
    const cx = (out[o] + gx) * s / k, cy = (out[o + 1] + gy) * s / k, w = Math.exp(out[o + 2]) * s / k, h = Math.exp(out[o + 3]) * s / k;
    const box = [clamp(cx - w / 2, 0, W), clamp(cy - h / 2, 0, H), clamp(cx + w / 2, 0, W), clamp(cy + h / 2, 0, H)];
    if (!sure && score < 0.16 && overlap(box, near) < 0.45) return;
    list.push({ score: sure ? score : Math.min(score, least - 0.01), box, loose: !sure }); // (never surer than a person)
  });
  const keep = [];
  for (const p of list.sort((a, b) => b.score - a.score)) if (p.box[2] - p.box[0] > 8 && p.box[3] - p.box[1] > 12 && !keep.some(q => overlap(q.box, p.box) > 0.55)) keep.push(p);
  return keep.slice(0, 20);
}
// What someone's wearing, roughly: the colours of their top and of what's below it. Tells people apart when they cross.
function looks([x1, y1, x2, y2]) {
  const w = x2 - x1, h = y2 - y1, bins = new Float32Array(128);
  for (const [part, y] of [[0, 0.2], [64, 0.46]]) {
    PG.drawImage(frame, x1 + w * 0.3, y1 + h * y, w * 0.4, h * 0.22, 0, 0, 16, 16);
    const px = PG.getImageData(0, 0, 16, 16).data;
    for (let i = 0; i < px.length; i += 4) bins[part | (px[i] >> 6) << 4 | (px[i + 1] >> 6) << 2 | px[i + 2] >> 6] += 1 / 512;
  }
  return bins;
}
const alike = (a, b) => { let s = 0; for (let i = 0; i < 128; i++) s += Math.sqrt(a[i] * b[i]); return s; };
const misfit = (a, b) => { const k = Math.max((a[2] - a[0]) / (b[2] - b[0]), (a[3] - a[1]) / (b[3] - b[1])); return k < 0.45 || Math.min((a[2] - a[0]) / (b[2] - b[0]), (a[3] - a[1]) / (b[3] - b[1])) > 2.2; }; // too small or big to be the same one, a moment later
const apart = (a, b) => Math.hypot(a[0] + a[2] - b[0] - b[2], a[1] + a[3] - b[1] - b[3]) / 2 / Math.max(1, a[3] - a[1], b[3] - b[1]); // in heights
// Who's surely somebody else: seen away from the one being followed, both at once. One body can be found twice, as itself and a part of
// it, so what's a part's size has to be seen well away, and more than once.
function strangers(cast) {
  const me = cast.find(c => c.me && c.at);
  if (me) for (const c of cast) if (c !== me && c.at && overlap(c.box, me.box) < 0.05) {
    const tall = b => b[3] - b[1], aside = Math.min(c.box[2], me.box[2]) - Math.max(c.box[0], me.box[0]) < 0.12 * Math.min(c.box[2] - c.box[0], me.box[2] - me.box[0]);
    if (aside && Math.min(tall(c.box), tall(me.box)) > 0.55 * Math.max(tall(c.box), tall(me.box))) c.other += 2; else if (apart(c.box, me.box) > 0.4) c.other++;
  }
}
// Everyone in the picture, followed from one look to the next, so that nobody's taken for somebody else as they pass.
// cast: [{ box, wear, me, gone, other }]. here: where the pose says the one being followed is.
function matchUp(cast, found, here, faint = 0.45) {
  const pairs = [], wear = found.map(p => looks(p.box)), took = new Set(), clear = p => !found.some(q => q !== p && overlap(q.box, p.box) > 0.08);
  for (const c of cast) for (const [j, p] of found.entries()) {
    if (c.me && misfit(p.box, c.box)) continue;
    const near = Math.max(overlap(c.box, p.box), c.me && here ? overlap(here, p.box) : 0), far = apart(c.box, p.box);
    const own = alike(c.wear, wear[j]), cost = 0.6 * (1 - near) + 1.1 * (1 - own) + 0.35 * far - (c.me ? 0.02 : 0), stayed = !c.gone && near > 0.45 && far < 0.35; // upside down, or when the lights change, the same clothes look different
    if (stayed || cost < 1.05 && own > 0.6 && far < 0.5 + c.gone * 0.15) pairs.push([cost, c, j]);
  }
  for (const c of cast) c.at = null;
  for (const [, c, j] of pairs.sort((a, b) => a[0] - b[0])) {
    if (c.at || took.has(j)) continue;
    took.add(j); c.at = found[j]; c.box = found[j].box; c.gone = 0;
    if (clear(found[j])) for (let k = 0, by = alike(c.wear, wear[j]) < 0.4 ? 0.4 : 0.15; k < 128; k++) c.wear[k] += (wear[j][k] - c.wear[k]) * by;
  }
  for (const c of cast) if (!c.at) c.gone++;
  for (const [j, p] of found.entries()) if (!took.has(j) && p.score > faint) cast.push({ box: p.box, wear: wear[j], me: false, gone: 0, at: p, other: 0 });
  strangers(cast);
  const left = cast.filter(c => !c.me && c.gone > 8);
  for (const c of left) cast.splice(cast.indexOf(c), 1);
  return left; // those who've gone
}

// --- Reading a pose -------------------------------------------------------------------------------------------
// hide: people to leave out of the picture (a person draws the model's eye away from an animal beside them).
async function read(box, hide = []) {
  const W = frame.width, H = frame.height, focal = 1.05 * Math.hypot(W, H), cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
  if (!(box[2] - box[0] > 4 && box[3] - box[1] > 4)) return null;
  const size = Math.max(box[2] - box[0], box[3] - box[1]) / 0.866 * 0.9, half = size * 0.6, x = Math.floor(cx - half), y = Math.floor(cy - half), w = Math.ceil(cx + half) - x, h = Math.ceil(cy + half) - y; // the framing it was trained on
  CG.fillStyle = "#000"; CG.fillRect(0, 0, SIZE, SIZE);
  CG.drawImage(frame, x, y, w, h, 0, 0, SIZE, SIZE);
  if (hide.length) {
    const kx = SIZE / w, ky = SIZE / h, own = [Math.max(0, box[0]), Math.max(0, box[1]), Math.min(W, box[2]) - Math.max(0, box[0]), Math.min(H, box[3]) - Math.max(0, box[1])];
    CG.fillStyle = "#777";
    for (const [a, b, c, d] of hide) CG.fillRect((a - x) * kx, (b - y) * ky, (c - a) * kx, (d - b) * ky);
    CG.drawImage(frame, ...own, (own[0] - x) * kx, (own[1] - y) * ky, own[2] * kx, own[3] * ky);
  }
  const px = CG.getImageData(0, 0, SIZE, SIZE).data, rgb = new Uint8Array(SIZE * SIZE * 3);
  for (let i = 0, p = 0; p < px.length; p += 4) { rgb[i++] = px[p]; rgb[i++] = px[p + 1]; rgb[i++] = px[p + 2]; }
  const f32 = (list, dims) => new ort.Tensor("float32", Float32Array.from(list), dims);
  const seen = await models.body.run({ image: new ort.Tensor("uint8", rgb, [1, SIZE, SIZE, 3]), cliff_cond: f32([Math.atan((cx - W / 2) / focal), Math.atan((cy - H / 2) / focal), size / focal], [1, 3]) });
  const out = await models.fit.run({ [models.link]: seen[models.link], crop_box: f32([x, y, w, h], [1, 4]), cam: f32([focal, W / 2, H / 2], [1, 3]) });
  const r = { params: Float32Array.from(out.mhr_params.data), cam: [...out.cam_trans.data], dots: Float32Array.from(out.joints_2d.data) };
  return [r.params, r.cam, r.dots].every(l => l.every(Number.isFinite)) ? r : null; // (a graphics card can give nonsense)
}
// Where they'll be in the next frame: round their joints, as tightly as the finder would draw it.
function around(dots) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const i of BODY) { const x = dots[i * 2], y = dots[i * 2 + 1]; a = Math.min(a, x); c = Math.max(c, x); b = Math.min(b, y); d = Math.max(d, y); }
  const W = frame.width, H = frame.height, mx = (a + c) / 2, my = (b + d) / 2, w = (c - a) * 0.65 * 0.866, h = (d - b) * 0.65 * 0.866;
  return [clamp(mx - w, 0, W), clamp(my - h, 0, H), clamp(mx + w, 0, W), clamp(my + h, 0, H)];
}

// --- Watching the background, for cuts and a camera that moves -----------------------------------------------------
function grey() { TG.drawImage(frame, 0, 0, 96, 54); const px = TG.getImageData(0, 0, 96, 54).data, out = new Float32Array(96 * 54); for (let i = 0; i < out.length; i++) out[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11; return out; }
const unlike = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
// Did any quarter of the picture, people aside, slide by a pixel or more (of 96) since `a`?
function slid(a, b, boxes) {
  const kx = 96 / frame.width, ky = 54 / frame.height, busy = new Uint8Array(96 * 54);
  for (const [x1, y1, x2, y2] of boxes) for (let y = Math.max(0, Math.floor(y1 * ky) - 2); y < Math.min(54, y2 * ky + 2); y++) for (let x = Math.max(0, Math.floor(x1 * kx) - 2); x < Math.min(96, x2 * kx + 2); x++) busy[y * 96 + x] = 1;
  let moved = 0, seen = 0;
  for (const [qx, qy] of [[5, 5], [49, 5], [5, 28], [49, 28]]) {
    const cost = (dx, dy) => { let s = 0, n = 0; for (let y = qy; y < qy + 21; y++) for (let x = qx; x < qx + 42; x++) { const i = y * 96 + x, j = (y + dy) * 96 + x + dx; if (busy[i] || busy[j]) continue; s += Math.abs(a[i] - b[j]); n++; } return n > 250 ? s / n : NaN; };
    const here = cost(0, 0);
    if (Number.isNaN(here)) continue;
    seen++;
    let best = here;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) if (dx || dy) { const c = cost(dx, dy); if (c < best) best = c; }
    if (here > 2.5 && best < here * 0.6) moved++;
  }
  return seen ? moved / seen : 0;
}

// --- Following one person ----------------------------------------------------------------------------------------
async function run({ run: id, from, to, fps, box, look = 3, loose = false }) {
  const mine = running = {}, video = film, count = Math.max(2, Math.round((to - from) * fps) + 1), times = Array.from({ length: count }, (_, i) => Math.min(to, from + i / fps)), tell = msg => post({ ...msg, run: id });
  const calm = Math.max(3, Math.round(fps / 4)), busy = Math.max(2, Math.round(fps / (models.gpu ? 12 : 6)));
  let i = 0, lost = false, me = null, cast = [], known = [], others = [], checked = 0, sure = 0, next = 0, past = null, calmer = [], long = null, longAt = 0, slides = [], cuts = 0, hide = [];
  const report = (r, b) => tell({ do: "pose", i, count, t: times[i], params: r?.params ?? null, cam: r?.cam ?? null, dots: r?.dots ?? null, box: b });
  // known: those who've left, as { wear, box (where they were; null in another shot) }. cut: they were lost at a new shot, where they could be anywhere.
  let cut = false;
  const other = c => c !== me && c.other > 1, not = list => { known.push(...list.filter(other)); };
  function lose(shot = false) { if (shot) { not(cast); for (const c of known) c.box = null; cast = []; cut = true; } else cast = cast.filter(c => c !== me); lost = true; }
  // How far somebody in the picture could be `who`: dressed like them, and near where they were.
  const like = (who, c) => alike(who.wear, c.wear) - (cut ? 0 : who.box ? 0.12 * Math.min(1.5, apart(c.box, who.box)) : 0.09);
  // Could it be the one being followed? Clearly more so than anybody else who isn't in the picture already.
  // (One that isn't surely a person, as the one being followed isn't, needn't stand out from the people who've been about.)
  const could = c => !other(c) && (loose && c.at?.loose) ? alike(me.wear, c.wear) > 0.76 && (cut || !misfit(c.box, me.box) && apart(c.box, me.box) < 0.7 && (c.box[2] - c.box[0]) * (c.box[3] - c.box[1]) > 0.25 * (me.box[2] - me.box[0]) * (me.box[3] - me.box[1])) && c.box[3] - c.box[1] > frame.height * 0.15 : !other(c) && (cut || !misfit(c.box, me.box)) && alike(me.wear, c.wear) > (loose ? 0.88 : cut ? 0.86 : 0.62) && [...known, ...cast.filter(x => other(x) && !x.at)].every(x => like(me, c) > like(x, c) + 0.03);
  const again = () => cast.filter(c => c.at && c !== me && could(c)).sort((a, b) => like(me, b) - like(me, a))[0] ?? null;
  function take(c) { cast = cast.filter(x => x !== me && x !== c); cast.push(Object.assign(me, { box: c.box, at: c.at, gone: 0 })); lost = cut = false; box = me.box; }
  for await (const ok of frames(times, video)) {
    if (running !== mine) return;
    if (!ok) { report(null, null); i++; continue; }
    const g = grey();
    const jump = past ? unlike(past, g) : 0, usual = Math.max(...calmer, 4);
    if ((jump > 38 || loose && calmer.length > 5 && jump > 20 && jump > usual * 2.4) && !(long && unlike(long, g) < 20)) { if (me) lose(true); hide = []; cuts++; long = null; calmer = []; } // a different shot
    else if (past) { calmer.push(jump); if (calmer.length > fps) calmer.shift(); }
    if (long && i - longAt >= fps / 3) { slides.push(slid(long, g, others)); long = null; }
    if (!long) { long = g; longAt = i; }
    past = g;
    let r = null, here = null;
    const see = async b => { r = await read(b, hide); here = r && around(r.dots); };
    if (!lost) await see(box);
    if (lost || i >= next) {
      const found = await people(0.3, loose, loose ? here : null);
      others = found.map(p => p.box);
      hide = loose ? found.filter(p => !p.loose && overlap(p.box, me?.box ?? box) < 0.12).map(p => p.box) : [];
      if (!me) { // the first look: everyone gets a place, and this is theirs
        const who = found.map(p => [overlap(p.box, box), p]).sort((a, b) => b[0] - a[0])[0], own = who?.[0] > 0.3 ? who[1] : null;
        cast = found.map(p => ({ box: p.box, wear: looks(p.box), me: p === own, gone: 0, at: p, other: 0 }));
        me = cast.find(c => c.me); strangers(cast); if (!me) cast.push(me = { box, wear: looks(box), me: true, gone: 0, at: null, other: 0 });
      } else if (lost) {
        not(matchUp(cast, found, null, loose ? 0.16 : 0.45));
        const back = again();
        if (back) { take(back); await see(box); }
      } else {
        not(matchUp(cast, found, here));
        const held = here && cast.filter(c => c.at && !c.me).sort((a, b) => overlap(b.box, here) - overlap(a.box, here))[0], theirs = held ? overlap(held.box, here) : 0;
        if (me.at ? theirs > 0.4 && overlap(me.box, here) < theirs - 0.12 : theirs > 0.45) {
          // The pose has gone over to somebody in front of them: it's put back, and what it saw since the last look isn't theirs.
          // (Unless that's them as well: one body, found twice.)
          const same = could(held) || loose && held.at.loose;
          if (same) take(held); else tell({ do: "forget", from: checked + 1, to: i });
          if (same) {} else if (me.at) { box = me.box; await see(box); if (here && overlap(held.box, here) > overlap(me.box, here) + 0.12) r = null; } else { lose(); r = null; }
        } else if (!me.at) {
          // They weren't where they were expected: somewhere near, or the pose is on its own for a while, or on somebody else.
          const back = again();
          if (back && !(here && overlap(back.box, here) > 0.45)) { take(back); await see(box); } else if (back) take(back);
          else if (me.gone >= (loose ? 14 : 3) && !(here && cast.some(c => c.at && !other(c) && overlap(c.box, here) > 0.2))) { tell({ do: "forget", from: sure + 1, to: i }); lose(); r = null; } // what the pose made of nobody
        }
      }
      checked = i; if (me.at) sure = i;
      const crowd = me.at && others.some(b => b !== me.box && (overlap(b, me.box) > 0.02 || apart(b, me.box) < 0.45));
      next = i + (crowd || !me.at ? busy : calm);
    }
    if (running !== mine) return;
    report(lost ? null : r, here);
    if (!lost) box = r ? here : me.box;
    i++;
    if (i % look === 0) await show(id);
  }
  if (running === mine) { running = null; tell({ do: "done", moving: slides.length ? slides.filter(s => s >= 0.5).length / slides.length : 0, cuts }); }
}
async function show(run) { const k = Math.min(1, 720 / Math.max(frame.width, frame.height)), b = await createImageBitmap(frame, { resizeWidth: Math.round(frame.width * k), resizeHeight: Math.round(frame.height * k) }); post({ do: "look", run, frame: b, w: frame.width, h: frame.height }, [b]); }

self.onmessage = async ({ data }) => {
  const { id, run: which } = data;
  try {
    if (data.do === "load") { const m = await load(data); post({ do: "ready", gpu: m.gpu }); }
    else if (data.do === "open") { giveUp(); const o = await open(data.file); if (o) post({ do: "opened", id, ...o }); }
    else if (data.do === "people") {
      await load(data);
      if (data.frame) putBitmap(data.frame);
      else { const { sink, first } = film, s = await sink.getSample(data.t + first) ?? await sink.getSample(first); if (!s) throw new Error("Couldn't read that frame. Try moving the start slightly."); put(s); }
      let seen = await people();
      if (!seen.length) seen = (await people(0.35, true)).slice(0, 6); // nobody: anything alive, then
      post({ do: "people", id, t: data.t, people: seen, w: frame.width, h: frame.height });
    } else if (data.do === "still") {
      await load(data);
      let r = await read(data.box);
      const near = r && await read(around(r.dots)); // again, framed by the body itself
      if (near && overlap(around(near.dots), around(r.dots)) > 0.5) r = near;
      post({ do: "still", id, params: r?.params ?? null, cam: r?.cam ?? null, dots: r?.dots ?? null });
    } else if (data.do === "run") { await load(data); await run(data); }
    else if (data.do === "frame") { const r = waiting.get(data.n); waiting.delete(data.n); if (r) r(data.frame); else data.frame?.close(); }
    else if (data.do === "stop") { running = null; giveUp(); }
    else if (data.do === "end") { running = null; giveUp(); await end(); self.close(); }
  } catch (e) { console.error(e); post({ do: "failed", id, run: which, message: String(e?.message ?? e).split("\n")[0].slice(0, 300) }); }
};
