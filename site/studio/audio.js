// Studio's sound: the jukebox's songs and any sound tracks, as clips on the timeline. The same scheduling
// plays them live and mixes them for an export (an OfflineAudioContext), so both sound alike. The songs'
// beat grids live here too: what the effects, beat sync and the timeline's beat lines keep time with.
import { beatGrid } from "../stage.js?v=36c31799";
import { beatData, songAudioUrl, songs, songTitle } from "./library.js?v=04d8ef28";
import { clamp } from "./util.js?v=aacc31de";
import { media, setSetting, settings } from "./store.js?v=e3dfaa0a";
import { EPS, endOf, heard, valueOf } from "./model.js?v=28ee42dd";

export const sourceKey = clip => clip.song ? `song:${clip.song}` : clip.media ? `media:${clip.media}` : null;
const LEAD = 0.06; // seconds between pressing play and the first sample

export function createAudio({ doc, onLoaded, notice }) {
  let ctx = null, master = null, beats = null, songList = null;
  const sources = new Map(); // key -> { buffer, peaks, grid, tempo, failed, promise, title }
  beatData().then(b => { beats = b; for (const [key, s] of sources) if (s.buffer) s.grid = gridOf(key, s); onLoaded?.(); }).catch(e => console.warn("Beat data didn't load", e));
  songs().then(s => { songList = s; }).catch(() => {});

  function context() {
    if (!ctx) {
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}
      ctx = new AudioContext();
      master = ctx.createGain();
      master.connect(ctx.destination);
      volume();
    }
    return ctx;
  }
  // The site's songs are loud: its own slider tops out at the same level (index.html MAX_GAIN).
  function volume() { if (master) master.gain.value = settings.muted ? 0 : 0.4 * settings.volume ** 2; }
  function setVolume(v) { setSetting("volume", clamp(v, 0, 1)); if (settings.muted && v > 0) setSetting("muted", false); volume(); }
  function setMuted(on) { setSetting("muted", on); volume(); }

  const tempoOf = key => { const id = key.startsWith("media:") && key.slice(6); return id ? doc.project?.media[id]?.tempo ?? null : null; };
  function gridOf(key, s) {
    const d = s.buffer.duration;
    if (key.startsWith("media:")) { const t = tempoOf(key); return t ? beatGrid(d, null, { custom: true, bpm: t.bpm, offset: t.offset }) : null; }
    const file = key.slice(5);
    return beatGrid(d, beats?.beats[file], beats?.table.songs[file]);
  }
  // A clip's sound, loading it the first time it's asked for. Null until it's in.
  function info(clip) {
    const key = sourceKey(clip);
    if (!key) return null;
    let s = sources.get(key);
    if (!s) { s = { title: clip.song ? songTitle(clip.song) : null }; sources.set(key, s); s.promise = load(key, s); }
    return s.buffer ? s : null;
  }
  async function load(key, s) {
    try {
      let data;
      if (key.startsWith("song:")) {
        const res = await fetch(songAudioUrl(songList?.resolve(key.slice(5)) ?? key.slice(5)));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.arrayBuffer();
      } else {
        const rec = await media.get(key.slice(6));
        if (!rec) throw new Error("it isn't on this device");
        s.title = songTitle(rec.name);
        if (rec.kind === "image") { s.failed = true; return; }
        if (rec.kind === "video") { s.video = true; s.buffer = await videoSound(rec.file); if (!s.buffer) { s.failed = true; onLoaded?.(); return; } } else data = await rec.file.arrayBuffer();
      }
      // Decoding needs a context but not a playing one, so no press is needed for this.
      s.buffer ??= await new OfflineAudioContext(2, 1, 48000).decodeAudioData(data);
      s.grid = s.video ? null : gridOf(key, s);
      s.peaks = peaksOf(s.buffer);
      if (key.startsWith("media:") && !s.video && !tempoOf(key)) detect(key, s);
    } catch (e) {
      s.failed = true;
      notice?.(`${s.title ?? "A sound"} couldn't be loaded: ${e.message}`);
    }
    onLoaded?.();
  }
  // A video's own sound, or null if it hasn't any.
  async function videoSound(file) {
    const mb = await import("../vendor/mediabunny.min.mjs?v=2"), input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
    try {
      const track = await input.getPrimaryAudioTrack();
      if (!track) return null;
      if (!globalThis.AudioDecoder || !await track.canDecode()) return await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.arrayBuffer());
      const own = await input.getPrimaryVideoTrack(), first = own ? await own.getFirstTimestamp() : 0, base = first > 0.5 ? first : 0; // (screens.js does the same with the picture)
      const rate = track.sampleRate, out = new AudioBuffer({ numberOfChannels: track.numberOfChannels, length: Math.max(1, Math.ceil((await input.computeDuration() - base) * rate)), sampleRate: rate });
      for await (const { buffer, timestamp } of new mb.AudioBufferSink(track).buffers()) {
        const at = Math.round((timestamp - base) * rate), from = Math.max(0, -at);
        for (let c = 0; c < out.numberOfChannels; c++) { const part = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)).subarray(from); if (at + from < out.length) out.copyToChannel(part.subarray(0, out.length - at - from), c, at + from); }
      }
      return out;
    } finally { input.dispose?.(); }
  }
  function peaksOf(buffer) { // 100 a second
    const a = buffer.getChannelData(0), n = Math.max(1, Math.floor(buffer.duration * 100)), per = a.length / n, out = new Float32Array(n);
    let top = 0;
    for (let i = 0; i < n; i++) { let m = 0; for (let j = Math.floor(i * per), end = Math.min(a.length, Math.floor((i + 1) * per)); j < end; j += 4) { const v = Math.abs(a[j]); if (v > m) m = v; } out[i] = m; if (m > top) top = m; }
    if (top > 0) for (let i = 0; i < n; i++) out[i] /= top;
    return out;
  }
  // An imported sound's tempo, listened for by the site's own worker (bpm-worker.js).
  function detect(key, s) {
    const worker = new Worker(new URL("../bpm-worker.js?v=1cd791bd", import.meta.url)), timer = setTimeout(() => worker.terminate(), 12000), b = s.buffer;
    const stride = Math.max(1, Math.floor(b.sampleRate / 6000)), length = Math.min(b.length, Math.round(90 * b.sampleRate)), from = Math.floor((b.length - length) / 2);
    const samples = new Float32Array(Math.floor(length / stride)), chans = Math.min(2, b.numberOfChannels);
    for (let c = 0; c < chans; c++) { const d = b.getChannelData(c); for (let i = 0, at = from; i < samples.length; i++, at += stride) { let x = 0; for (let j = 0; j < stride; j++) x += d[at + j]; samples[i] += x / (stride * chans); } }
    worker.onmessage = ({ data }) => {
      clearTimeout(timer); worker.terminate();
      if (data?.bpm >= 60 && data.bpm <= 200) setTempo(key.slice(6), { bpm: data.bpm, offset: data.offset ?? 0 });
    };
    worker.onerror = () => { clearTimeout(timer); worker.terminate(); };
    worker.postMessage({ samples, sampleRate: b.sampleRate / stride, start: from / b.sampleRate }, [samples.buffer]);
  }
  function setTempo(id, tempo) {
    const rec = doc.project?.media[id];
    if (!rec) return;
    rec.tempo = tempo;
    const s = sources.get(`media:${id}`);
    if (s?.buffer) s.grid = gridOf(`media:${id}`, s);
    doc.touch();
    doc.commit("Set tempo");
    onLoaded?.();
  }

  // The song the jukebox is playing at `t` (the last one to start wins), and where it is in it.
  function musicAt(t) {
    const juke = doc.project?.objects.find(o => o.type === "jukebox");
    if (!juke || juke.hidden) return null;
    let clip = null;
    for (const c of juke.clips) if (c.start <= t + EPS && endOf(c) > t + EPS && (!clip || c.start >= clip.start)) clip = c;
    if (!clip) return null;
    const s = info(clip), songT = t - clip.start + clip.offset;
    if (!s) return { clip, songT, grid: null, key: sourceKey(clip), duration: 0 };
    if (!clip.loop && songT >= s.buffer.duration) return null;
    return { clip, songT, grid: s.grid, key: sourceKey(clip), duration: s.buffer.duration };
  }

  // What a sound row (or the jukebox) is playing at `t`: { buffer, t: how far into it }. Muted rows count, so a voice can
  // move her mouth without being heard twice.
  function soundAt(o, t) {
    const clip = o.clips.findLast(c => heard(c) && c.start <= t + EPS && endOf(c) > t + EPS), s = clip && info(clip);
    if (!s) return null;
    const d = s.buffer.duration, into = (t - clip.start) * (clip.speed ?? 1) + clip.offset;
    return clip.loop ? { buffer: s.buffer, t: ((into % d) + d) % d } : into < d ? { buffer: s.buffer, t: into } : null;
  }

  // Every sound clip between `from` and `to`, started on context `c` so `from` is at its time `at`.
  function schedule(c, out, from, to, at, objects = doc.project.objects) {
    const nodes = [];
    for (const o of objects) {
      if (!o.clips.some(heard) || o.hidden) continue;
      const track = c.createGain();
      track.connect(out);
      const fixed = !o.tracks.volume?.length;
      track.gain.value = valueOf(o, "volume", from);
      if (!fixed) {
        const n = Math.max(2, Math.min(20000, Math.ceil((to - from) * 30))), curve = new Float32Array(n);
        for (let i = 0; i < n; i++) curve[i] = valueOf(o, "volume", from + (to - from) * i / (n - 1));
        track.gain.setValueCurveAtTime(curve, at, Math.max(0.01, to - from));
      }
      for (const clip of o.clips) {
        const s = info(clip), start = Math.max(from, clip.start);
        let end = Math.min(to, endOf(clip));
        // One song at a time on the jukebox: the next one starting ends this one.
        for (const x of o.clips) if (o.type === "jukebox" && x.start > clip.start && x.start < end) end = x.start;
        if (!s || end <= start) continue;
        const node = c.createBufferSource(), g = c.createGain(), dur = s.buffer.duration, speed = clip.speed ?? 1;
        node.buffer = s.buffer;
        node.playbackRate.value = speed;
        node.loop = clip.loop;
        let into = (start - clip.start) * speed + clip.offset;
        if (clip.loop) into %= dur; else if (into >= dur) continue;
        node.connect(g).connect(track);
        const level = t => clip.volume * Math.min(1, clip.fadeIn > 0 ? (t - clip.start) / clip.fadeIn : 1, clip.fadeOut > 0 ? (endOf(clip) - t) / clip.fadeOut : 1);
        const when = t => at + t - from;
        g.gain.setValueAtTime(clamp(level(start), 0, 4), when(start));
        for (const t of [clip.start + clip.fadeIn, endOf(clip) - clip.fadeOut, end]) if (t > start && t <= end) g.gain.linearRampToValueAtTime(clamp(level(t), 0, 4), when(t));
        node.start(when(start), Math.max(0, into));
        node.stop(when(end));
        nodes.push(node);
      }
      nodes.push({ stop() {}, disconnect() { track.disconnect(); } });
    }
    return nodes;
  }

  // --- Playing ---
  let playing = null; // { from, at, nodes }
  function play(from, to) {
    stop();
    const c = context();
    c.resume().catch(() => {});
    const at = c.currentTime + LEAD;
    playing = { from, at, started: performance.now() + LEAD * 1000, nodes: schedule(c, master, from, to, at), c };
  }
  const quiet = p => { for (const n of p?.nodes ?? []) { try { n.stop(); } catch {} n.disconnect(); } };
  function stop() { quiet(playing); quiet(next); playing = next = null; }
  // The scene after this one, lined up to start on the very sample this one ends, so music carries across a cut.
  let next = null;
  function queue(objects, from, to, end) {
    if (!playing || next) return;
    const at = playing.at + end - playing.from;
    next = { from, at, started: playing.started + (end - playing.from) * 1000, nodes: schedule(playing.c, master, from, to, at, objects), c: playing.c };
  }
  function takeNext() { if (!next) return false; const was = playing; playing = next; next = null; setTimeout(() => quiet(was), 400); return true; }
  // Where the project is, as it's heard now. A context that can't run (no press yet, no sound device) goes by the clock.
  function clock() {
    if (!playing) return null;
    const { c, at, from, started } = playing;
    if (c.state !== "running" || c.currentTime === 0) return from + Math.max(0, (performance.now() - started) / 1000);
    return from + Math.max(0, c.currentTime - at - Math.min(0.25, c.outputLatency || c.baseLatency || 0));
  }
  // The mix for an export, as one stereo AudioBuffer: pieces one after another, [{ from, to, objects }]. All in one go,
  // so music carried across a cut carries on to the sample. Null if there's nothing to hear.
  const RATE = 48000;
  let held = null; // how many samples late the limiter lets sound out: it looks ahead, by an amount that's the browser's own
  function limiter(c) {
    const limit = c.createDynamicsCompressor(); // only catches several loud tracks at once
    Object.assign(limit.threshold, { value: -2 }); Object.assign(limit.ratio, { value: 20 }); Object.assign(limit.knee, { value: 0 }); Object.assign(limit.attack, { value: 0.002 }); Object.assign(limit.release, { value: 0.1 });
    limit.connect(c.destination);
    return limit;
  }
  const lateness = () => held ??= (async () => {
    const c = new OfflineAudioContext(1, 4096, RATE), b = c.createBuffer(1, 1, RATE), n = c.createBufferSource();
    b.getChannelData(0)[0] = 0.5; n.buffer = b; n.connect(limiter(c)); n.start();
    return Math.max(0, (await c.startRendering()).getChannelData(0).findIndex(v => Math.abs(v) > 0.1));
  })();
  async function renderAll(parts) {
    for (const p of parts) await ready(p.objects);
    const late = await lateness(), starts = [];
    let t = 0;
    for (const p of parts) { starts.push(t); t += p.to - p.from; }
    const length = Math.max(1, Math.round(t * RATE)), c = new OfflineAudioContext(2, length + late, RATE), out = c.createGain();
    out.gain.value = 0.7;
    out.connect(limiter(c));
    let any = false;
    parts.forEach((p, i) => { any = schedule(c, out, p.from, p.to, starts[i], p.objects).some(n => n instanceof AudioBufferSourceNode) || any; });
    if (!any) return null;
    const got = await c.startRendering(), mix = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: RATE });
    for (let ch = 0; ch < 2; ch++) {
      const to = mix.getChannelData(ch);
      to.set(got.getChannelData(ch).subarray(late, late + length));
      // A cut between different songs would click: a few milliseconds' fade each side, only where the sound jumps.
      for (const s of starts.slice(1)) { const at = Math.round(s * RATE); if (Math.abs(to[at] - to[at - 1]) > 0.04) for (let j = 0; j < 160; j++) { const k = j / 160; if (at - 1 - j >= 0) to[at - 1 - j] *= k; if (at + j < length) to[at + j] *= k; } }
    }
    return mix;
  }
  async function ready(objects = doc.project?.objects) {
    for (const o of objects ?? []) for (const c of o.clips) if (heard(c)) info(c);
    await Promise.all([...sources.values()].map(s => s.promise));
  }
  // The beats between two times, for the timeline and snapping: [{ t, bar }].
  function beatsBetween(a, b, max = 4000) {
    const out = [], juke = doc.project?.objects.find(o => o.type === "jukebox");
    for (const clip of juke?.clips ?? []) {
      const s = sources.get(sourceKey(clip)), g = s?.grid;
      if (!g || endOf(clip) < a || clip.start > b) continue;
      const loop = g.source === "custom" ? s.buffer.duration : g.n * g.period, from = Math.max(a, clip.start), to = Math.min(b, endOf(clip));
      const first = Math.floor((from - clip.start + clip.offset) / loop), last = clip.loop ? Math.ceil((to - clip.start + clip.offset) / loop) : 0;
      for (let l = first; l <= last && out.length < max; l++) for (let k = 0; k < g.n && out.length < max; k++) {
        const t = clip.start - clip.offset + l * loop + g.offset + k * g.period;
        if (t >= from - EPS && t < to - EPS) out.push({ t, bar: (((k - g.down) % 4) + 4) % 4 === 0, drop: g.drops.includes(k) });
      }
    }
    return out;
  }
  // A few seconds of a sound to try before using it.
  let trying = null;
  async function tryOut(clip) {
    stopTrying();
    const c = context();
    c.resume().catch(() => {});
    const token = trying = { key: sourceKey(clip) };
    info(clip);
    await sources.get(sourceKey(clip))?.promise;
    const s = info(clip);
    if (trying !== token || !s) return;
    const n = c.createBufferSource();
    n.buffer = s.buffer; n.loop = !!clip.song;
    n.connect(master); n.start();
    token.node = n;
    n.onended = () => { if (trying === token) stopTrying(); };
  }
  function stopTrying() { const x = trying; trying = null; if (x?.node) { x.node.onended = null; x.node.stop(); x.node.disconnect(); } api.onTry?.(null); }

  // Sounds no clip uses any more are let go, all but the last few (decoded, a song's 10 MB; an imported track can be 100).
  function prune() {
    const used = new Set(doc.project?.scenes.flatMap(s => s.objects).flatMap(o => o.clips.map(sourceKey)));
    let room = 6e7;
    for (const [key, s] of [...sources].reverse()) if (!used.has(key) && (s.buffer || s.failed) && !(trying && trying.key === key) && (room -= (s.buffer?.length ?? 0) * 8) < 0) sources.delete(key);
  }
  // A file that wasn't here, and now is.
  function retry(id) { const key = `media:${id}`; if (sources.get(key)?.failed) { sources.delete(key); onLoaded?.(); } }
  const api = { info, retry, musicAt, soundAt, queue, takeNext, renderAll, play, unlock() { context().resume().catch(() => {}); }, stop, clock, ready, beatsBetween, tryOut, stopTrying, setVolume, setMuted, setTempo, prune, tempoOf, songKeyTempo: key => key.startsWith("media:") ? tempoOf(key) : null,
    titleOf: clip => clip.song ? songTitle(clip.song) : songTitle(doc.project?.media[clip.media]?.name ?? "Sound"),
    get table() { return beats?.table ?? null; }, get sync() { return beats?.sync ?? null; }, get playing() { return !!playing; }, get loading() { return [...sources.values()].filter(s => !s.buffer && !s.failed).length; } };
  return api;
}
