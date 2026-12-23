// Export: films the project frame by frame at any size, off the clock, so a slow computer only takes longer. Video
// (MP4, MOV, WebM or MKV, in whichever codecs the browser has), GIF, a picture, every frame as pictures, or the
// sound. Everything's made in the browser. The dialog's in export-ui.js.
import { Color } from "three";
import { createGlance, createMix } from "./mix.js?v=b39e5c9b";
import { createUnseen } from "./unseen.js?v=a60a43e5";
import { clamp, rest } from "./util.js?v=aacc31de";
import { BAYER, crc32, encodeStill } from "./still.js?v=7b5c879f";
import { landing } from "./landing.js?v=1fb8c3c6";
import { widening } from "./framing.js?v=742807f8";
import { createYuv, wantsYuv } from "./yuv.js?v=cb936c2c";

export const CONTAINERS = { mp4: { label: "MP4", video: ["avc", "hevc", "av1", "vp9"], audio: ["aac", "opus", "flac"], mime: "video/mp4", make: (mb, start) => new mb.Mp4OutputFormat({ fastStart: start }) },
  mov: { label: "MOV", video: ["avc", "hevc", "av1", "vp9"], audio: ["aac", "pcm-s16", "pcm-s24"], mime: "video/quicktime", make: (mb, start) => new mb.MovOutputFormat({ fastStart: start }) },
  webm: { label: "WebM", video: ["vp9", "av1", "vp8"], audio: ["opus", "vorbis"], mime: "video/webm", make: mb => new mb.WebMOutputFormat() },
  mkv: { label: "MKV", video: ["avc", "hevc", "av1", "vp9", "vp8"], audio: ["aac", "opus", "flac", "pcm-s16", "pcm-s24"], mime: "video/x-matroska", make: mb => new mb.MkvOutputFormat() } };
export const CODECS = { avc: "H.264", hevc: "H.265 (HEVC)", av1: "AV1", vp9: "VP9", vp8: "VP8" };
export const SOUNDS = { aac: "AAC", opus: "Opus", vorbis: "Vorbis", flac: "FLAC", "pcm-s16": "Uncompressed 16-bit", "pcm-s24": "Uncompressed 24-bit" };
const PCM = /^pcm|^flac/;
export const media = () => import("../vendor/mediabunny.min.mjs?v=2");
let aacReady = null;
export async function canSound(codec) { const mb = await media(); if (codec === "aac") await (aacReady ??= mb.canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: 48000 }).then(async ok => { if (!ok) (await import("../vendor/mediabunny-aac-encoder.min.mjs?v=2")).registerAacEncoder(); }).catch(() => {})); return mb.canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: 48000 }).catch(() => false); }
// How the bits are shared out: { mode: "variable" | "constant" | "quality", bitrate, quality (1 to 100) }.
export function qualityOf(mb, codec, { mode, bitrate, quality }) {
  if (mode !== "quality") return new mb.Quality({ bitrate: Math.round(bitrate), bitrateMode: mode });
  const top = codec === "avc" || codec === "hevc" ? 51 : 63;
  return new mb.Quality({ quantizer: clamp(Math.round(top * (0.86 - 0.0078 * quality)), 1, top) });
}
// Chrome's own H.264 encoder (used when the graphics card's can't) counts any speed as 60 at most, and so spends
// too much on anything faster: asked for less, it lands where it should.
async function thrifty(o) {
  if (o.codec !== "avc" || o.fps <= 60 || o.mode === "quality" || !navigator.userAgentData) return o;
  const card = o.engine !== "prefer-software" && await canVideo("avc", { ...o, engine: "prefer-hardware" });
  return card ? o : { ...o, bitrate: o.bitrate * 60 / o.fps };
}
export async function canVideo(codec, o) {
  if (!globalThis.VideoEncoder) return false;
  const mb = await media();
  try { return await mb.canEncodeVideo(codec, { width: o.w, height: o.hgt, frameRate: o.fps, quality: qualityOf(mb, codec, o), hardwareAcceleration: o.engine ?? "no-preference", ...(o.clear ? { alpha: "keep" } : {}) }); } catch { return false; }
}

// The H.264 setup (an avcC) out of the SPS and PPS a key frame carries. Firefox on Windows hands back a broken one,
// which Chrome and Discord won't play; the key frame's own copies are right (video.js has the same).
function avcSetup(data) {
  const nals = {};
  for (let at = 0; at < data.length;) {
    const size = at + 4 <= data.length ? new DataView(data.buffer, data.byteOffset).getUint32(at) : 0;
    if (!size || at + 4 + size > data.length) return null; // not NALs with their lengths in front
    const nal = data.subarray(at + 4, at + 4 + size);
    nals[nal[0] & 31] ??= nal;
    at += 4 + size;
  }
  const sps = nals[7], pps = nals[8];
  return sps && pps ? new Uint8Array([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255, ...sps, 1, pps.length >> 8, pps.length & 255, ...pps, ...([66, 77, 88].includes(sps[1]) ? [] : [0xfd, 0xf8, 0xf8, 0])]) : null;
}

const FOUR = [[-0.375, -0.125], [0.125, -0.375], [0.375, 0.125], [-0.125, 0.375]]; // four spots in a pixel, none in line with another

export function createExporter({ canvas, doc, engine, audio, viewport, film, pause }) {
  let busy = false, unseen = null, making = null, joint = null; // joint: the transition at the frame being filmed

  // One frame of the project as the live camera films it, on the canvas at w x h.
  // before: called once everyone's in place, with what the camera can't see left out of the drawing after it.
  function shoot(t, w, hgt, { film: filming = true, dt, bare = null, flows = false, unseen = null, before = null } = {}) {
    engine.update(t, { dt, film: filming, flows });
    before?.();
    const less = unseen?.hide();
    try { engine.draw({ key: "export", state: engine.now.live, w, h: hgt, finished: true, bare }); } finally { if (less) unseen.show(); }
  }
  // Takes over the canvas at another size, and gives it back whatever happens.
  async function filming(w, hgt, act) {
    busy = true;
    pause(true);
    const { renderer } = engine, ratio = renderer.getPixelRatio(), was = [doc.project.scene, doc.shot?.id, doc.time];
    try {
      await engine.ready();
      engine.screens.begin();
      renderer.setPixelRatio(1);
      renderer.setSize(w, hgt, false);
      const gl = renderer.getContext();
      if (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== hgt) throw new Error(`Your graphics card can't render ${w} × ${hgt}. Try a smaller size or turn off extra smoothing.`);
      return await act();
    } finally {
      engine.join = engine.fit = engine.nudge = null;
      making?.free(); unseen?.free(); making = unseen = null;
      await engine.screens.end();
      film.forget();
      engine.post.free();
      renderer.setPixelRatio(ratio);
      busy = false;
      doc.goScene(was[0], { shot: was[1], t: was[2] });
      pause(false);
      viewport.resize();
    }
  }
  const nextTask = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
  // Hair and cloth settle for a moment before the first frame, from where they'd be.
  function rollUp(from) { for (let i = 24; i > 0; i--) engine.update(Math.max(0, from - i / 30), { dt: 1 / 30, film: true }); engine.update(from, { dt: 0, film: true }); }

  // What's filmed: a list of { row (a shot of the video, or null for the open scene), a, b }.
  function partsOf(what) {
    if (what === "video") return film.list().map(row => ({ row, a: row.a, b: row.b, objects: row.scene.objects }));
    const [a, b] = what === "range" && doc.project.range ? doc.project.range : [0, doc.project.settings.duration];
    return [{ row: null, a, b, objects: doc.project.objects }];
  }
  const lengthOf = parts => parts.reduce((n, p) => n + p.b - p.a, 0);

  // How many times the size it's drawn at.
  const sizeOf = ({ smooth = 1, blur = 0 }) => blur > 1 ? 1 : smooth;
  // Films every frame. Where each one's made of several (extra smoothing draws at twice the size; motion blur mixes moments
  // either side) or is see-through, the graphics card puts them together (mix.js). The finished one is `lens.out`: the canvas
  // itself, or a flat copy. `card`: it's wanted on the card, as `lens.texture` (or, if there's none, as it is on the canvas).
  function lensFor({ w, hgt, fps, smooth = 1, blur = 0, clear = false, plain = false, card = false, once = false }) {
    const n = Math.max(1, blur), sharp = n > 1 && smooth > 1, k = sizeOf({ smooth, blur }), W = w * k, H = hgt * k, mix = smooth > 1 || blur > 0 || clear ? createMix(engine.renderer, { W, H, w, h: hgt, n, clear }) : null;
    // Firefox takes an age to put one canvas on another, so there it's handed the pixels.
    unseen ??= clear || once ? null : createUnseen(engine);
    const byHand = clear || wantsYuv && !!mix, flat = !card && (clear || plain || !!mix && (k > 1 || byHand)), out = flat ? new OffscreenCanvas(w, hgt) : canvas, g = flat && out.getContext("2d", { willReadFrequently: byHand || plain });
    // Canvases this big are let go by hand: a browser can take its time noticing they're finished with.
    return making = { W, H, w, hgt, out, texture: mix && !flat && card ? mix.texture : null, free() { mix?.free(); if (flat && !once) out.width = out.height = 1; }, take(t, dt, flows) {
      const open = 0.5 / fps, when = j => Math.max(0, t + (n > 1 ? ((j + 0.5) / n - 0.5) * open : 0)); // the shutter's open for half of each frame
      for (let j = 0; j < n; j++) {
        engine.join = joint;
        // Several mixed together smooth the edges as well, if each is a different part of a pixel over: no need to draw them any bigger.
        engine.nudge = !sharp ? null : n === 4 ? FOUR[j] : [(0.5 + j * 0.7548776662) % 1 - 0.5, (0.5 + j * 0.569840291) % 1 - 0.5];
        const at = when(j);
        if (clear) {
          engine.update(at, { dt: dt / n, film: true, flows });
          for (const bare of [BLACK, WHITE]) { engine.draw({ key: "export", state: engine.now.live, w: W, h: H, finished: true, bare }); mix.keep(bare === WHITE); }
        } else { shoot(at, W, H, { dt: dt / n, flows, unseen, before: j ? null : () => unseen?.ready(at, when(n - 1), W, H, flows, n) }); mix?.keep(); }
        mix?.add(j);
      }
      engine.nudge = null;
      if (card) return;
      if (mix && !byHand) mix.show();
      if (!flat) return;
      if (byHand) g.putImageData(mix.pixels(), 0, 0); else g.drawImage(canvas, 0, canvas.height - hgt, w, hgt, 0, 0, w, hgt);
    } };
  }
  async function frames(o, each) {
    const { parts, fps, lens, signal, progress, only = null } = o, total = lengthOf(parts), n = Math.max(1, Math.round(total * fps));
    const starts = []; let sum = 0;
    for (const p of parts) { starts.push(sum); sum += p.b - p.a; }
    const glance = o.look && wantsYuv && lens.out === canvas ? createGlance(engine.renderer) : null;
    let k = -1, done = 0, seen = 0;
    try {
    for (let i = 0; i < n; i++) {
      if (only && !only.has(i)) continue;
      signal.throwIfAborted();
      const T = i / fps;
      let next = Math.max(0, k), fresh = false;
      while (next + 1 < parts.length && T >= starts[next + 1] - 1e-6) next++;
      if (next !== k) {
        const p = parts[next];
        if (p.row) { film.go(p.row); if (next + 1 < parts.length) film.warm(parts[next + 1].row); }
        await engine.ready();
        fresh = true;
        k = next;
      }
      const t = Math.min(parts[k].b, parts[k].a + T - starts[k]);
      if (parts[k].row) {
        doc.setTime(t);
        const was = fresh && parts[k].row.shot.join !== "cut" && film.before(parts[k].row); // a transition starts with the last frame of the shot before
        if (was) await engine.still(was.scene, Math.max(was.a, was.b - 0.5 / doc.project.settings.fps));
        joint = film.prepare(lens.W, lens.H, { film: true });
      } else joint = null;
      await engine.still(doc.scene, t);
      if (fresh || only) rollUp(t);
      lens.take(t, fresh || only ? 0 : 1 / fps, fresh);
      if (o.look && (!done || performance.now() - seen > 400)) { seen = performance.now(); const c = glance ? glance.look(lens.texture, lens.w, lens.hgt) : lens.out; o.look(c, [Math.min(c.width, glance ? c.width : lens.w), Math.min(c.height, glance ? c.height : lens.hgt)]); }
      await each(i, T, n);
      progress(++done / (only?.size ?? n));
      if (done % 4 === 0) await nextTask(); // the page stays alive (and Cancel works)
    }
    joint = null;
    } finally { glance?.free(); }
  }

  async function video(o) {
    const mb = await media(), { parts, fps, signal, status, container, codec } = o, C = CONTAINERS[container];
    if (!globalThis.VideoEncoder) throw new Error("This browser can't export video. Update Chrome, Edge, Firefox or Safari, or export frames instead.");
    if (!await canVideo(codec, o)) throw new Error(`This browser can't export ${CODECS[codec]} at ${o.w} × ${o.hgt} and ${o.fps} fps with these settings. Try another codec or a smaller size.`);
    let sound = null;
    if (o.sound) {
      status("Mixing sound…");
      sound = await audio.renderAll(parts.map(p => ({ from: p.a, to: p.b, objects: p.objects })));
      if (sound && !await canSound(o.soundCodec)) throw new Error(`This browser can't export ${SOUNDS[o.soundCodec]} audio. Choose another under Sound.`);
    }
    signal.throwIfAborted();
    // Past 4K, Chrome's AV1 encoder can't read a frame off the graphics card, so it gets one in ordinary memory.
    const card = wantsYuv && !o.clear, lens = lensFor({ ...o, card, plain: codec === "av1" && Math.max(o.w, o.hgt) > 4096 }), n = Math.max(1, Math.round(lengthOf(parts) * fps));
    // A big one's written out as it's made, with room left at the front for its index (so it still starts playing at once).
    const big = o.file || (o.mode === "quality" ? o.w * o.hgt * n * 0.1 : o.bitrate * n / fps) / 8 > 6e7, land = await landing({ file: o.file, big });
    const output = new mb.Output({ format: C.make(mb, big ? "reserve" : "in-memory"), target: new mb.StreamTarget(land.stream, { chunked: true, chunkSize: 2 ** 22 }) }), yuv = card ? createYuv(engine.renderer, o.w, o.hgt) : null, queue = pace(yuv ? 24 : 8);
    let late = null; // Firefox's H.264 encoder on Windows says every frame is a frame later than it was told, which puts the picture behind the sound
    // Firefox makes AV1 and VP9 on the processor, and at its most careful that's five times slower for no better a picture.
    const how = { codec, quality: qualityOf(mb, codec, await thrifty(o)), keyFrameInterval: o.keyEvery, hardwareAcceleration: o.engine, latencyMode: wantsYuv && (codec === "av1" || codec === "vp9") ? "realtime" : "quality", onEncodedPacket: (p, meta) => { queue.out(); late ??= p.timestamp; if (late > 0 && late < 0.5) p.timestamp = Math.max(0, p.timestamp - late); const setup = codec === "avc" && meta?.decoderConfig && avcSetup(p.data); if (setup) meta.decoderConfig.description = setup; }, ...(o.clear ? { alpha: "keep" } : {}) }, source = yuv ? new mb.VideoSampleSource(how) : new mb.CanvasSource(lens.out, how);
    output.addVideoTrack(source, { frameRate: fps, maximumPacketCount: n + 8 });
    const track = sound && new mb.AudioBufferSource({ codec: o.soundCodec, ...(PCM.test(o.soundCodec) ? {} : { quality: new mb.Quality({ bitrate: o.soundRate * 1000 }) }) });
    if (track) output.addAudioTrack(track, { maximumPacketCount: Math.ceil(sound.length / (o.soundCodec === "opus" ? 240 : 512)) + 16 });
    const hand = async () => { const sample = new mb.VideoSample(await yuv.next()); try { queue.in(); await source.add(sample); } finally { sample.close(); } };
    try {
      await output.start();
      if (track) { await track.add(sound); track.close(); }
      status("Rendering…");
      await frames({ ...o, lens }, async (i, t) => {
        if (yuv) { yuv.send(lens.texture ?? canvas, { t, d: 1 / fps }); if (yuv.full) await hand(); } else { queue.in(); await source.add(t, 1 / fps); }
        await queue.room(signal);
      });
      while (yuv?.waiting) await hand();
      source.close();
      status("Saving video…");
      await output.finalize();
      return await land.done(C.mime);
    } catch (e) { await output.cancel().catch(() => {}); await land.drop(); throw e; } finally { yuv?.free(); }
  }
  // Keeps the encoder fed without burying it. A 4K frame is 33 MB, and a browser's own count of what's waiting can't be
  // relied on (Firefox calls a frame dealt with once it's been handed over), so this goes by what's come out. An encoder
  // looks a few frames ahead before it gives anything back, and how many is its own business: when nothing's coming, and
  // it isn't busy, it's allowed a few more.
  function pace(room) {
    let inside = 0, wake = null, lastOut = performance.now();
    return {
      in() { inside++; },
      out() { inside--; lastOut = performance.now(); wake?.(); },
      async room(signal) {
        while (inside >= room) {
          signal.throwIfAborted();
          const came = await Promise.race([new Promise(r => { wake = () => r(true); }), rest(120).then(() => false)]);
          wake = null;
          if (!came && performance.now() - lastOut > 350) { if (room >= 72) return; room += 4; lastOut = performance.now(); }
        }
      },
    };
  }
  const BLACK = new Color(0, 0, 0), WHITE = new Color(1, 1, 1);

  // A GIF: filmed once in glimpses to choose its colours, then all the way through.
  async function gif(o) {
    const { GifWriter, paletteSampler } = await import("../gif.js?v=3fcf1e55"), { w, hgt, status, clear, colours, dither } = o, delay = Math.max(2, Math.round(100 / o.fps)), fps = 100 / delay, lens = lensFor({ ...o, fps });
    const n = Math.max(1, Math.round(lengthOf(o.parts) * fps)), pal = paletteSampler({ alpha: clear }), pick = new Set(Array.from({ length: Math.min(n, 20) }, (_, i) => Math.floor(i * n / Math.min(n, 20))));
    let flat = null;
    const px = () => { if (lens.out !== canvas) return lens.out.getContext("2d").getImageData(0, 0, w, hgt).data; flat ??= new OffscreenCanvas(w, hgt).getContext("2d", { willReadFrequently: true }); flat.drawImage(canvas, 0, 0); return flat.getImageData(0, 0, w, hgt).data; };
    status("Choosing colours…");
    await frames({ ...o, fps, lens, only: pick, progress: x => o.progress(x * 0.12) }, () => pal.add(px()));
    const P = pal.finish(colours), out = new GifWriter(w, hgt, P, { alpha: clear });
    status("Rendering…");
    await frames({ ...o, fps, lens, progress: x => o.progress(0.12 + x * 0.88) }, () => { const d = px(); if (dither === "pattern") pattern(d, w, colours); else if (dither === "smooth") diffuse(d, w, hgt, P, clear); out.addFrame(d, delay); });
    return loops(out.finish(), o.loop);
  }
  // A GIF has few colours, so a soft backdrop would come out in bands. A fixed pattern of slight differences
  // mixes neighbouring colours by eye instead (fixed, so a still background still costs nothing).
  function pattern(d, w, colours) { const s = 8 * Math.cbrt(256 / colours); for (let i = 0, p = 0; p < d.length; i++, p += 4) { const k = (BAYER[(Math.floor(i / w) & 3) << 2 | i % w & 3] - 0.5) * s; d[p] += k; d[p + 1] += k; d[p + 2] += k; } }
  // Or each pixel's error's passed on to its neighbours: smoother, but it shimmers and makes a bigger file.
  function diffuse(d, w, hgt, { rgb, map }, clear) {
    let now = new Float32Array((w + 2) * 3), next = new Float32Array((w + 2) * 3);
    for (let y = 0; y < hgt; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4, e = (x + 1) * 3;
        if (clear && d[p + 3] < 128) continue;
        const v = [0, 1, 2].map(c => clamp(d[p + c] + now[e + c], 0, 255)), k = map[v[0] >> 3 << 10 | v[1] >> 3 << 5 | v[2] >> 3] * 3;
        for (let c = 0; c < 3; c++) { const off = (v[c] - rgb[k + c]) * 0.9; d[p + c] = rgb[k + c]; now[e + 3 + c] += off * 7 / 16; next[e - 3 + c] += off * 3 / 16; next[e + c] += off * 5 / 16; next[e + 3 + c] += off / 16; }
      }
      [now, next] = [next, now]; next.fill(0);
    }
  }
  // How often it plays is in a block near the start: 0 is for ever, and without the block it plays once.
  async function loops(blob, times) {
    if (!times) return blob;
    const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer()), mark = [..."NETSCAPE2.0"].map(c => c.charCodeAt(0)), at = head.findIndex((_, i) => mark.every((c, j) => head[i + j] === c)) - 3;
    if (at < 0) return blob;
    return times === 1 ? new Blob([blob.slice(0, at), blob.slice(at + 19)], { type: "image/gif" }) : new Blob([blob.slice(0, at + 16), new Uint8Array([times - 1 & 255, times - 1 >> 8]), blob.slice(at + 18)], { type: "image/gif" });
  }
  async function stills(o) {
    const zip = zipper(), lens = lensFor(o);
    o.status("Rendering…");
    await frames({ ...o, lens }, async i => { zip.add(`frame-${String(i + 1).padStart(5, "0")}.${o.still.type}`, new Uint8Array(await (await encodeStill(flatOf(lens, o), { ...o.still, clear: o.clear })).arrayBuffer())); });
    return zip.finish();
  }
  const flatOf = (lens, { w, hgt }) => { if (lens.out !== canvas) return lens.out; const c = new OffscreenCanvas(w, hgt); c.getContext("2d").drawImage(canvas, 0, 0); return c; };
  async function picture(o) {
    const lens = lensFor({ ...o, fps: doc.project.settings.fps, once: true });
    const r = film.on && film.here(), was = r && r.shot.join !== "cut" && film.before(r); // a transition's drawn from the end of the shot before
    if (was) await engine.still(was.scene, Math.max(was.a, was.b - 0.5 / doc.project.settings.fps));
    joint = film.on ? film.prepare(lens.W, lens.H, { film: true }) : null;
    await engine.still(doc.scene, o.at);
    rollUp(o.at);
    lens.take(o.at, 0, false);
    joint = null;
    const flat = flatOf(lens, o); // copied now: the drawing's gone once this task ends
    o.status("Saving picture…");
    await nextTask();
    return encodeStill(flat, { ...o.still, clear: o.clear });
  }
  async function sound(o) {
    const buffer = await audio.renderAll(o.parts.map(p => ({ from: p.a, to: p.b, objects: p.objects })));
    if (!buffer) throw new Error("There's no music or sound to export.");
    if (o.type === "wav") return wav(buffer, o.bits);
    const mb = await media(), codec = o.type === "m4a" ? "aac" : "opus";
    if (!await canSound(codec)) throw new Error(`This browser can't export ${o.type.toUpperCase()} files. Try WAV instead.`);
    const land = await landing(), output = new mb.Output({ format: o.type === "m4a" ? new mb.Mp4OutputFormat({ fastStart: "in-memory" }) : new mb.OggOutputFormat(), target: new mb.StreamTarget(land.stream, { chunked: true, chunkSize: 2 ** 20 }) }), track = new mb.AudioBufferSource({ codec, quality: new mb.Quality({ bitrate: o.soundRate * 1000 }) });
    output.addAudioTrack(track);
    await output.start(); await track.add(buffer); track.close(); await output.finalize();
    return land.done(o.type === "m4a" ? "audio/mp4" : "audio/ogg");
  }
  function wav(buffer, bits = 16) {
    const n = buffer.length, by = bits / 8, size = n * 2 * by, out = new DataView(new ArrayBuffer(44 + size)), text = (at, s) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
    text(0, "RIFF"); out.setUint32(4, 36 + size, true); text(8, "WAVEfmt "); out.setUint32(16, 16, true); out.setUint16(20, bits === 32 ? 3 : 1, true); out.setUint16(22, 2, true); out.setUint32(24, buffer.sampleRate, true); out.setUint32(28, buffer.sampleRate * 2 * by, true); out.setUint16(32, 2 * by, true); out.setUint16(34, bits, true); text(36, "data"); out.setUint32(40, size, true);
    const ch = [buffer.getChannelData(0), buffer.getChannelData(1)];
    for (let i = 0, at = 44; i < n; i++) for (const c of ch) { const v = clamp(c[i], -1, 1); if (bits === 16) out.setInt16(at, v * 32767, true); else if (bits === 32) out.setFloat32(at, c[i], true); else { const k = Math.round(v * 8388607); out.setUint8(at, k & 255); out.setInt16(at + 1, k >> 8, true); } at += by; }
    return new Blob([out], { type: "audio/wav" });
  }
  // Makes it: o.kind is "video", "gif", "frames", "picture" or "sound" (export-ui.js fills in the rest).
  function run(o) {
    o.parts = partsOf(o.what);
    if (!o.parts.length) throw new Error("Every scene is left out of the video.");
    if (o.kind === "sound") return sound(o);
    const k = sizeOf(o), fit = o.fit && fitFor(o.w / o.hgt);
    return filming(o.w * k, o.hgt * k, () => { engine.fit = fit || null; return ({ video, gif, frames: stills, picture })[o.kind](o); });
  }
  // Every scene's cameras, wide enough for everyone in a picture of this shape.
  function fitFor(aspect) {
    const S = doc.project.settings, was = S.width / S.height, made = new Map();
    if (aspect >= was - 0.005) return null;
    return (id, t) => { if (!made.has(id)) made.set(id, widening(doc.project.scenes.find(s => s.id === id), was, aspect, engine.catalog.U.tallHeights)); return made.get(id)(t); };
  }
  // A small picture of the project, for its card on the project page (and a scene's on the strip).
  function thumbnail(w = 384, quality = 0.8) {
    const S = doc.project.settings, hgt = Math.round(w * S.height / S.width), k = Math.min(1, canvas.width / w, canvas.height / hgt), W = Math.max(2, Math.round(w * k)), H = Math.max(2, Math.round(hgt * k)), c = document.createElement("canvas");
    c.width = W; c.height = H;
    try { engine.draw({ key: "thumb", state: engine.now.live, w: W, h: H, finished: true }); engine.copyTo(c, W, H); return c.toDataURL("image/webp", quality); } catch { return null; }
  }
  // The same as a canvas, for the export's preview.
  function glimpse(w, hgt, clear, fit = false) {
    engine.fit = fit ? fitFor(w / hgt) : null;
    try { return glimpsed(w, hgt, clear); } finally { engine.fit = null; }
  }
  function glimpsed(w, hgt, clear) {
    const k = Math.min(1, canvas.width / w, canvas.height / hgt), W = Math.max(2, Math.round(w * k)), H = Math.max(2, Math.round(hgt * k)), c = document.createElement("canvas");
    c.width = W; c.height = H;
    if (!clear) { engine.draw({ key: "thumb", state: engine.now.live, w: W, h: H, finished: true }); engine.copyTo(c, W, H); return c; }
    const [a, b] = [BLACK, WHITE].map(bare => { engine.draw({ key: "thumb", state: engine.now.live, w: W, h: H, finished: true, bare }); engine.copyTo(c, W, H); return c.getContext("2d").getImageData(0, 0, W, H); });
    for (let i = 0; i < a.data.length; i += 4) a.data[i + 3] = 255 - Math.min(b.data[i] - a.data[i], b.data[i + 1] - a.data[i + 1], b.data[i + 2] - a.data[i + 2]);
    c.getContext("2d").putImageData(a, 0, 0);
    return c;
  }
  return { run, partsOf, lengthOf, thumbnail, glimpse, open: () => {}, get busy() { return busy; } };
}

// --- A zip without compression (PNGs don't get smaller) ---
export function zipper() {
  const parts = [], index = [];
  let at = 0;
  const head = (sig, size) => { const v = new DataView(new ArrayBuffer(size)); v.setUint32(0, sig, true); return v; };
  return {
    add(name, data) {
      if (at > 4.2e9 || index.length > 130000) throw new Error("Too big for one zip file. Export a shorter range, or use JPG or WebP.");
      const n = new TextEncoder().encode(name), crc = crc32(data), l = head(0x04034b50, 30), c = head(0x02014b50, 46);
      l.setUint16(4, 20, true); l.setUint16(12, 0x21, true); l.setUint32(14, crc, true); l.setUint32(18, data.length, true); l.setUint32(22, data.length, true); l.setUint16(26, n.length, true);
      c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, n.length, true); c.setUint32(42, at, true);
      parts.push(new Uint8Array(l.buffer), n, new Blob([data])); index.push(new Uint8Array(c.buffer), n);
      at += 30 + n.length + data.length;
    },
    finish() {
      const size = index.reduce((s, x) => s + x.length, 0), e = head(0x06054b50, 22), n = index.length / 2;
      e.setUint16(8, n, true); e.setUint16(10, n, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
      return new Blob([...parts, ...index, new Uint8Array(e.buffer)], { type: "application/zip" });
    },
  };
}
