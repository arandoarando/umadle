// Videos on the stage. While Studio's being used each clip has a <video> of its own that keeps up with the playhead
// (near enough to the frame, and ready ahead of time for the next clip); for an export the very frame is decoded
// instead (mediabunny), so it comes out right however long each frame takes to draw.
import * as THREE from "three";
import { clamp } from "./util.js?v=aacc31de";

const WIDEST = 3840, IDLE = 2500;
const once = (el, name, ms) => new Promise(r => { const done = ok => { clearTimeout(timer); el.removeEventListener(name, yes); el.removeEventListener("error", no); r(ok); }, yes = () => done(true), no = () => done(false), timer = setTimeout(no, ms); el.addEventListener(name, yes); el.addEventListener("error", no); });
const newVideo = url => Object.assign(document.createElement("video"), { muted: true, playsInline: true, preload: "auto", disableRemotePlayback: true, src: url });
function drop(el) { el.pause(); el.removeAttribute("src"); el.load(); }
const newTexture = image => Object.assign(new THREE.Texture(image), { colorSpace: THREE.NoColorSpace, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: 4 });

// How a video's drawn, on the stage or over the picture: its light, how see-through it is, and a colour taken out.
const VIDEO_FRAG = `uniform sampler2D map; uniform float light, opacity, keyed, range, soft, linear, linearOut; uniform vec3 cut; varying vec2 vUv;
  vec2 chroma(vec3 c) { return vec2(dot(c, vec3(-0.1687, -0.3313, 0.5)), dot(c, vec3(0.5, -0.4187, -0.0813))); }
  void main() {
    vec4 c = texture2D(map, vUv);
    if (linear > 0.5) c.rgb = mix(c.rgb * 12.92, 1.055 * pow(max(c.rgb, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c.rgb));
    if (keyed > 0.5) {
      float d = distance(chroma(c.rgb), chroma(cut)), from = range * 0.4;
      c.a *= smoothstep(from, from + 0.01 + soft * 0.3, d);
      c.rgb = mix(c.rgb, vec3(dot(c.rgb, vec3(0.299, 0.587, 0.114))), 0.7 * (1.0 - smoothstep(from, from + 0.18, d))); // what the colour behind has cast on the edges
    }
    c.rgb = min(c.rgb * light, 1.0);
    c.a *= opacity;
    if (c.a < 0.02) discard;
    if (linearOut > 0.5) c.rgb = mix(c.rgb / 12.92, pow((c.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, c.rgb));
    gl_FragColor = c;
  }`;
export function videoLook(opts) {
  const u = { map: { value: null }, light: { value: 1 }, opacity: { value: 1 }, keyed: { value: 0 }, range: { value: 0 }, soft: { value: 0 }, linear: { value: 0 }, linearOut: { value: 0 }, cut: { value: new THREE.Color() } };
  return new THREE.ShaderMaterial({ uniforms: u, vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }", fragmentShader: VIDEO_FRAG, ...opts });
}

export function createScreens({ media, track, changed }) {
  // --- The files ---
  const files = new Map(); // media id -> { url, file, w, h, seconds, poster, clear, used } | { failed }
  function info(id) {
    if (!id) return null;
    let f = files.get(id);
    if (!f) { files.set(id, f = { used: 0 }); f.promise = track(open(id, f), "A video"); }
    f.used = performance.now();
    return f.seconds ? f : null;
  }
  async function open(id, f) {
    try {
      const rec = await media.get(id);
      if (!rec) throw new Error("missing");
      f.kind = rec.kind;
      if (rec.kind === "image") { const b = await createImageBitmap(rec.file); Object.assign(f, { w: b.width, h: b.height, seconds: Infinity, ...small(b, b.width, b.height) }); b.close(); changed(); return; }
      Object.assign(f, await readVideo(rec.file), { file: rec.file });
      changed();
    } catch (e) { f.failed = true; throw e; }
  }

  // --- Playing along ---
  const live = new Map(); // key -> { el, tex, id, seeking, shown, used }
  function player(key, id) {
    const f = info(id);
    if (!f?.url) return null;
    let p = live.get(key);
    if (p && p.id !== id) { close(key); p = null; }
    if (!p) {
      const el = newVideo(f.url), fresh = () => { if (!el.width) return; p.tex.needsUpdate = true; p.shown = true; if (!p.seeking) p.stale = false; changed(); };
      p = { el, id, tex: newTexture(el), seeking: false, shown: false, want: 0, used: 0 };
      el.addEventListener("seeked", () => { p.seeking = false; if (el.paused && Math.abs(el.currentTime - p.want) > 0.02) seek(p, p.want); if (!el.requestVideoFrameCallback) fresh(); else if (!p.seeking) setTimeout(() => { if (p.stale && !p.seeking && !p.gone) fresh(); }, 120); }); // (it says nothing when it's the same frame again)
      el.addEventListener("loadedmetadata", () => { el.width = el.videoWidth; el.height = el.videoHeight; }); // (three.js goes by these)
      el.addEventListener("loadeddata", () => { if (!p.seeking) fresh(); });
      if (el.requestVideoFrameCallback) { const next = () => { if (p.gone) return; fresh(); el.requestVideoFrameCallback(next); }; el.requestVideoFrameCallback(next); }
      live.set(key, p);
    }
    p.used = performance.now();
    return p;
  }
  function seek(p, t) { p.want = t; if (p.seeking) return; p.seeking = p.stale = true; p.el.currentTime = t; }
  function close(key) { const p = live.get(key); if (!p) return; p.gone = true; drop(p.el); p.tex.dispose(); live.delete(key); }
  // The picture at `t` seconds into a file. rolling: it's playing, `speed` times as fast as usual.
  function frame(key, id, t, { rolling = false, speed = 1 } = {}) {
    if (exact) return exact.get(key)?.id === id ? exact.get(key).tex : null;
    const p = player(key, id), f = files.get(id);
    if (!p) return null;
    const { el } = p, to = clamp(t, 0, Math.max(0, f.seconds - 0.02));
    if (rolling && t < f.seconds) {
      const off = el.currentTime - to;
      if (el.paused) { if (Math.abs(off) > 0.05) seek(p, to); if (el.readyState > 1) el.play().catch(() => {}); }
      else if (Math.abs(off) > 0.3) seek(p, to);
      const rate = clamp(speed * (Math.abs(off) > 0.03 ? 1 - clamp(off, -0.15, 0.15) : 1), 0.07, 16); // it drifts back rather than jumps
      if (Math.abs(el.playbackRate - rate) > 0.004) el.playbackRate = rate;
      if (!el.requestVideoFrameCallback && el.readyState > 1) p.tex.needsUpdate = true;
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - to) > 0.012 || p.seeking) seek(p, to);
    }
    if (el.readyState > 1 && el.width && !p.shown) { p.shown = true; p.tex.needsUpdate = true; }
    return p.shown ? p.tex : null;
  }
  // Whatever's not been asked for lately is let go; the files themselves when no clip has them.
  function tidy(used) {
    const at = performance.now();
    for (const [key, p] of live) if (at - p.used > IDLE) close(key);
    for (const [id, f] of files) if (!used.has(id) && at - f.used > 20000 && (f.url || f.failed || f.kind === "image")) { for (const [key, p] of live) if (p.id === id) close(key); if (f.url) URL.revokeObjectURL(f.url); files.delete(id); }
  }

  // --- Frame by frame ---
  let exact = null; // key -> { id, tex, canvas, read }
  async function reader(id) { // -> async t => draws the frame at t, or false
    await files.get(id)?.promise;
    const f = files.get(id);
    if (!f?.file) return null;
    const k = Math.min(1, WIDEST / Math.max(f.w, f.h)), w = Math.max(1, Math.round(f.w * k)), h = Math.max(1, Math.round(f.h * k)), canvas = new OffscreenCanvas(w, h), g = canvas.getContext("2d"), tex = newTexture(canvas);
    let last = null, input = null, frame = null;
    const put = draw => { g.clearRect(0, 0, w, h); draw(); tex.image = canvas; tex.needsUpdate = true; }, letGo = () => { frame?.close(); frame = null; };
    // Straight to the graphics card, with no canvas on the way (Firefox takes three times as long by way of one). It's
    // kept until the next: the card isn't given it until the screen's drawn.
    const hand = sample => { const was = frame; frame = sample.toVideoFrame(); if (frame.displayWidth !== w || frame.displayHeight !== h) { letGo(); frame = was; return false; } was?.close(); tex.image = Object.assign(frame, { width: w, height: h }); /* (three.js goes by these) */ tex.needsUpdate = true; return true; };
    try {
      const mb = await import("../vendor/mediabunny.min.mjs?v=2");
      input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(f.file) });
      const own = await input.getPrimaryVideoTrack();
      if (!own || !await own.canDecode()) throw new Error("not one WebCodecs has");
      const sink = new mb.VideoSampleSink(own), start = await own.getFirstTimestamp(), base = start > 0.5 ? start : 0; // (a cut-up recording can begin at any time; a player calls that 0)
      const plain = !f.clear && k === 1;
      let run = null, now = null, next = null;
      const stop = async () => { now?.close(); next?.close(); now = next = null; await run?.return?.(); run = null; };
      return { id, tex, canvas, free: async () => { await stop(); letGo(); input.dispose?.(); tex.dispose(); canvas.width = canvas.height = 1; },
        async read(t) {
          t = Math.max(start, base + t + 1e-4);
          if (!run || t < (now?.timestamp ?? 0) - 1e-4 || t > (now?.timestamp ?? 0) + 2) { await stop(); run = sink.samples(t); now = (await run.next()).value ?? null; next = now && ((await run.next()).value ?? null); }
          while (next && next.timestamp <= t) { now.close(); now = next; next = (await run.next()).value ?? null; }
          if (now && now.timestamp !== last) { last = now.timestamp; if (!(plain && !now.rotation && hand(now))) put(() => now.draw(g, 0, 0, w, h)); }
        } };
    } catch (e) { console.info(`Reading ${id} by playing it:`, e?.message); input?.dispose?.(); }
    // Something the browser can play but not hand over frame by frame.
    const el = newVideo(f.url);
    if (el.readyState < 2) await once(el, "loadeddata", 15000);
    return { id, tex, canvas, free: async () => { drop(el); tex.dispose(); canvas.width = canvas.height = 1; },
      async read(t) { t = clamp(t, 0, Math.max(0, f.seconds - 0.02)); if (last !== null && Math.abs(last - t) < 1e-4) return; last = t; if (Math.abs(el.currentTime - t) > 1e-3) { const wait = once(el, "seeked", 8000); el.currentTime = t + 1e-3; await wait; } put(() => g.drawImage(el, 0, 0, w, h)); } };
  }
  return {
    info, frame, tidy, poster: id => { const f = files.get(id); if (!f) info(id); return f?.poster ?? null; },
    ready: () => Promise.allSettled([...files.values()].map(f => f.promise)),
    // From here on it's frame by frame: seek(list) before each one, with every video that's on then ([{ key, id, t }]).
    begin() { exact ??= new Map(); },
    async seek(list) {
      const keys = new Set(list.map(x => x.key)), mine = exact;
      if (!mine) return;
      for (const [key, r] of exact) if (!keys.has(key)) { exact.delete(key); await r.free(); }
      await Promise.all(list.map(async ({ key, id, t }) => {
        let r = exact.get(key);
        if (r && r.id !== id) { exact.delete(key); await r.free(); r = null; }
        if (!r) { r = await reader(id); if (!r) return; if (exact !== mine) return void await r.free().catch(() => {}); mine.set(key, r); } // (cancelled meanwhile)
        await r.read(t);
      }));
    },
    async end() { const was = exact; exact = null; for (const r of was?.values() ?? []) await r.free().catch(() => {}); },
    drop() { for (const key of [...live.keys()]) close(key); for (const f of files.values()) if (f.url) URL.revokeObjectURL(f.url); files.clear(); },
    // Whether any that's been asked for since then is still on its way to its frame.
    late: since => !exact && [...live.values()].some(p => p.used >= since && (p.stale || !p.shown)),
    // A file that wasn't here, and now is.
    retry(id) { if (!files.get(id)?.failed) return; files.delete(id); changed(); },
    get size() { return live.size; },
  };
}

function small(from, w, h) { const k = 96 / Math.max(1, Math.min(w, h)), c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k)); const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(from, 0, 0, c.width, c.height); try { const { data } = g.getImageData(0, 0, c.width, c.height); let clear = false; for (let i = 3; i < data.length && !clear; i += 4) clear = data[i] < 250; return { poster: c.toDataURL("image/webp", 0.7), clear }; } catch { return { poster: null, clear: false }; } }
// What a video file is, and a small picture of it. -> { url, w, h, seconds, poster, clear: whether it's see-through anywhere }
export async function readVideo(file) {
  const url = URL.createObjectURL(file), el = newVideo(url);
  try {
    if (el.readyState < 2 && !await once(el, "loadeddata", 20000) || !el.videoWidth) throw new Error("This browser can't play that video. Try an MP4 (H.264) or WebM file.");
    if (!Number.isFinite(el.duration)) { const wait = once(el, "durationchange", 5000); el.currentTime = 1e7; await wait; } // a recording that doesn't say how long it is
    const seconds = Number.isFinite(el.duration) ? el.duration : el.currentTime;
    const back = once(el, "seeked", 5000);
    el.currentTime = Math.min(1, seconds / 3);
    await back;
    return { url, w: el.videoWidth, h: el.videoHeight, seconds, ...small(el, el.videoWidth, el.videoHeight) };
  } catch (e) { URL.revokeObjectURL(url); throw e; } finally { drop(el); }
}
