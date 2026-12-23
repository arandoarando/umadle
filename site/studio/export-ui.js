// The Export dialog: what to make, how big, how fast and how well, with what this browser can't do left out or
// said. The choices are remembered (localStorage uma-studio-export). export.js does the making.
import { CODECS, CONTAINERS, SOUNDS, canSound, canVideo } from "./export.js?v=6d17b703";
import { STILLS, canAvif } from "./still.js?v=7b5c879f";
import { bytes, clamp, dialog, download, flagField, h, icon, iconButton, numField, round, selectField, timecode, toast, toolButton } from "./util.js?v=aacc31de";

const KEY = "uma-studio-export", KINDS = [["video", "video", "Video"], ["gif", "gif", "GIF"], ["picture", "image", "Picture"], ["frames", "frames", "Frames"], ["sound", "music", "Sound"]];
const FORMS = [["", "Project"], ["9:16", "Tall 9:16", 9 / 16], ["4:5", "Portrait 4:5", 4 / 5], ["1:1", "Square 1:1", 1], ["16:9", "Wide 16:9", 16 / 9]];
const BASE = { shape: "", form: "", fit: true, kind: "video", size: "project", w: 0, hgt: 0, fps: 0, container: "mp4", codec: "avc", mode: "variable", rate: "high", mbps: 12, quality: 75, keyEvery: 2, engine: "no-preference", smooth: 1, blur: 0, sound: true, soundCodec: "aac", soundRate: 192, clear: false,
  gifSize: "480", gifDelay: 5, colours: 256, dither: "pattern", loop: 0, still: "png", stillQuality: 90, stillColours: 0, tight: false, stillSize: "project", audio: "wav", bits: 16 };
const SHORT = { 240: "240p", 360: "360p", 480: "480p", 720: "720p", 1080: "1080p", 1440: "1440p", 2160: "4K", 4320: "8K" };
// Bits for each pixel of each frame, and how much further each codec makes them go.
const RATES = { small: ["Small", 0.05], good: ["Good", 0.1], high: ["High", 0.19], best: ["Best", 0.36] }, THRIFT = { avc: 1, hevc: 0.68, vp9: 0.72, av1: 0.58, vp8: 1.15 };
const even = n => Math.max(2, Math.round(n / 2) * 2);

export function createExportDialog(S) {
  const { doc, exporter, film } = S;
  let o = { ...BASE };
  try { const was = JSON.parse(localStorage.getItem(KEY) ?? "{}"); for (const k of Object.keys(BASE)) if (typeof was[k] === typeof BASE[k]) o[k] = was[k]; } catch {}

  return function open(preset = {}) {
    if (exporter.busy) return;
    S.player.pause();
    Object.assign(o, preset);
    const P = doc.project, set = P.settings, was = set.width / set.height, forms = FORMS.filter(f => !f[2] || Math.abs(f[2] - was) > 0.01), shots = film.list().length;
    // A size typed in for a project of another shape isn't wanted for this one.
    const shape = `${set.width}x${set.height}`;
    if (o.shape !== shape) for (const k of ["size", "gifSize", "stillSize"]) if (o[k] === "custom") o[k] = "project";
    o.shape = shape;
    if (!forms.some(f => f[0] === o.form)) o.form = "";
    let ratio = was;
    const reshape = () => { ratio = forms.find(f => f[0] === o.form)?.[2] ?? was; };
    reshape();
    let what = shots > 1 ? "video" : P.range ? "range" : "scene", use = o.codec, able = {}, ac = null, token = 0;
    const name = h("input.text", { type: "text", value: P.name, maxLength: 80, ariaLabel: "File name", onkeydown: e => e.stopPropagation() });

    // --- What the choices come to ---
    const preset2 = short => { let w = ratio >= 1 ? short * ratio : short, hgt = ratio >= 1 ? short : short / ratio; const k = Math.min(1, 8192 / Math.max(w, hgt)); return [even(w * k), even(hgt * k)]; };
    const sizeKey = () => o.kind === "gif" ? "gifSize" : o.kind === "picture" ? "stillSize" : "size";
    function dims() { const s = o[sizeKey()]; return s === "project" ? o.form ? preset2(Math.min(set.width, set.height)) : [even(set.width), even(set.height)] : s === "custom" ? [even(o.w || set.width), even(o.hgt || set.height)] : preset2(+s); }
    const fps = () => o.kind === "gif" ? 100 / o.gifDelay : o.fps || set.fps, secs = () => exporter.lengthOf(exporter.partsOf(what)), count = () => Math.max(1, Math.round(secs() * fps()));
    const autoRate = () => { const [w, hgt] = dims(); return clamp(w * hgt * fps() ** 0.8 * 30 ** 0.2 * RATES[o.rate][1] * THRIFT[use], 3e5, 9e8); };
    const bitrate = () => o.rate === "custom" ? o.mbps * 1e6 : autoRate();
    const clear = () => o.clear && (o.kind === "video" ? o.container === "webm" && use !== "av1" : o.kind === "gif" || (o.kind === "picture" || o.kind === "frames") && o.still !== "jpg");
    const smoothOk = () => { const [w, hgt] = dims(); return w * hgt * 4 <= 3.4e7 && Math.max(w, hgt) * 2 <= 16384; };
    const lossless = () => /^pcm|^flac/.test(o.soundCodec);
    function weight() { // about how big the file will be, or null
      const [w, hgt] = dims();
      if (o.kind === "video") return o.mode === "quality" ? null : (bitrate() + (o.sound ? (lossless() ? 1536 : o.soundRate) * 1000 : 0)) * secs() / 8;
      if (o.kind === "sound") return secs() * (o.audio === "wav" ? 48000 * 2 * o.bits : o.soundRate * 1000) / 8;
      if (o.kind === "gif") return w * hgt * count() * 0.2 * (o.colours / 256) ** 0.35 * (o.dither === "smooth" ? 1.7 : o.dither === "none" ? 0.7 : 1);
      const one = w * hgt * (o.still === "png" ? (o.stillColours ? 0.32 : o.tight ? 0.62 : 0.78) : { jpg: 0.32, webp: 0.2, avif: 0.13 }[o.still] * (0.12 + (o.stillQuality / 100) ** 3 * 1.5));
      return o.kind === "picture" ? one : one * count();
    }

    // --- Controls ---
    const row = (label, ...ctl) => h("div.row", { data: label ? { tip: `export.${label}` } : {} }, h("span.row-label", label), h("div.row-ctl", ctl));
    const chips = (list, now, pick) => h("div.chips", { role: "radiogroup" }, list.filter(Boolean).map(([id, label, off]) => h("button", { type: "button", role: "radio", disabled: !!off, title: typeof off === "string" ? off : "", "aria-checked": String(id === now), onclick: () => { pick(id); paint(); } }, label)));
    const seg = (list, now, pick) => h("div.seg", { role: "radiogroup", style: { flex: 1 } }, list.map(([id, label, off]) => h("button", { type: "button", role: "radio", disabled: !!off, title: typeof off === "string" ? off : "", "aria-checked": String(id === now), onclick: () => { pick(id); paint(); } }, label)));
    const select = (label, options, now, pick) => selectField({ value: String(now), options, label, onInput: v => { pick(v); paint(); } }).el;
    const number = (label, value, opts, pick) => numField({ value, label, ...opts, onInput: (v, final) => { pick(v); facts(); if (final) repaint(); } }).el;
    const flag = (label, k, ic) => flagField({ value: o[k], label, ic, onInput: v => { o[k] = v; paint(); } }).el;
    const tipped = (el, label) => (el.dataset.tip = `export.${label}`, el);
    const card = (title, ...rows) => h("section.x-card", title && h("p.sub", title), rows);

    function sizes(list) {
      const k = sizeKey(), [w, hgt] = dims(), pick = v => { if (v === "custom" && o[k] !== "custom") { [o.w, o.hgt] = dims(); tied = true; } o[k] = v; };
      const own = o.form ? preset2(Math.min(set.width, set.height)) : [set.width, set.height], parts = [row("Shape", chips(forms.map(f => [f[0], f[1]]), o.form, v => { o.form = v; reshape(); for (const x of ["size", "gifSize", "stillSize"]) if (o[x] === "custom") o[x] = "project"; })), w / hgt < was - 0.005 && h("div.flags", flag("Keep everyone in shot", "fit", "people")), chips([["project", `Project (${own[0]} × ${own[1]})`], ...list.map(n => [String(n), SHORT[n]]), ["custom", "Custom"]], o[k], pick)];
      if (o[k] === "custom") {
        const both = (i, v) => { v = even(clamp(v, 16, 8192)); if (i) { o.hgt = v; if (tied) o.w = even(clamp(v * ratio, 16, 8192)); } else { o.w = v; if (tied) o.hgt = even(clamp(v / ratio, 16, 8192)); } if (tied) (i ? wide : high).value = i ? o.w : o.hgt; look(); };
        const side = (i, label, value) => numField({ value, label, min: 16, max: 8192, step: 2, onInput: (v, final) => { both(i, v); facts(); if (final) repaint(); } }), wide = side(0, "Width", w), high = side(1, "Height", hgt);
        const tie = iconButton("link", "Lock aspect ratio", () => { tied = !tied; if (tied) both(0, o.w); paint(); }, { "aria-pressed": String(tied) });
        parts.push(h("div.x-custom", wide.el, "×", high.el, tie));
      }
      return parts;
    }
    const speeds = () => { const list = [24, 25, 30, 48, 50, 60, 90, 120, 144, 240]; if (!list.includes(set.fps)) list.push(set.fps); list.sort((a, b) => a - b); const now = o.fps || set.fps, own = !list.includes(now) || other; return [chips([...list.map(n => [n, String(n)]), ["other", "Other"]], own ? "other" : now, v => { other = v === "other"; if (!other) o.fps = v === set.fps ? 0 : v; }), own && h("div.x-custom", number("Frame rate", now, { min: 1, max: 240, step: 1, unit: " fps" }, v => { o.fps = v; }))]; };
    let tied = Math.abs((o.w || 1) / (o.hgt || 1) - ratio) < 0.02 || !o.w, other = false;

    const smoothing = () => row("Edges", seg([[1, "Smooth"], [2, "Extra smooth", !smoothOk() && "Available up to 4K"]], smoothOk() ? o.smooth : 1, v => { o.smooth = v; }));
    const stillRows = () => [
      h("div.x-pair", { style: { gridTemplateColumns: "1fr" } }, seg(STILLS.map(([id, label]) => [id, label, id === "avif" && able.avif === false && "This browser can't make AVIF"]), o.still, v => { o.still = v; })),
      o.still === "png" ? row("Colours", select("Colours", [[0, "Full colour"], [256, "256"], [128, "128"], [64, "64"], [32, "32"], [16, "16"]], o.stillColours, v => { o.stillColours = +v; })) : row("Quality", number("Quality", o.stillQuality, { min: 1, max: 100, step: 1, slider: true }, v => { o.stillQuality = v; })),
      o.still === "png" && !o.stillColours && row("Compression", seg([[false, "Quick"], [true, "Smallest"]], o.tight, v => { o.tight = v; })),
    ];
    const soundRates = codec => [64, 96, 128, 160, 192, 256, 320, ...(codec === "opus" ? [450] : [])].map(n => [n, `${n} kbps`]);

    // --- The page for each kind ---
    function form() {
      const k = o.kind, out = [];
      const spans = [["scene", shots > 1 ? "This scene" : "Whole scene"], shots > 1 && ["video", "Whole video"], P.range && ["range", "Marked range"]].filter(Boolean);
      if (k !== "picture" && spans.length > 1) out.push(card("", row("Export", seg(spans, what, v => { what = v; }))));
      if (k === "video") {
        const C = CONTAINERS[o.container];
        out.push(card("Size", ...sizes([480, 720, 1080, 1440, 2160, 4320])), card("Frame rate", ...speeds()));
        out.push(card("Format",
          row("File", seg(Object.entries(CONTAINERS).map(([id, c]) => [id, c.label]), o.container, v => { o.container = v; if (!CONTAINERS[v].video.includes(o.codec)) o.codec = CONTAINERS[v].video[0]; if (!CONTAINERS[v].audio.includes(o.soundCodec)) o.soundCodec = CONTAINERS[v].audio[0]; })),
          row("Codec", select("Codec", C.video.map(c => [c, `${CODECS[c]}${able[c] === false ? " (not supported at this size)" : ""}`]), use, v => { o.codec = v; })),
          row("Encoder", select("Encoder", [["no-preference", "Automatic"], ["prefer-hardware", "Graphics card"], ["prefer-software", "Processor"]], o.engine, v => { o.engine = v; }))));
        out.push(card("Quality",
          row("Bitrate", seg([["variable", "Variable"], ["constant", "Constant"], ["quality", "Fixed quality"]], o.mode, v => { o.mode = v; })),
          o.mode === "quality" ? row("Quality", number("Quality", o.quality, { min: 1, max: 100, step: 1, slider: true }, v => { o.quality = v; }))
            : row("", chips([...Object.entries(RATES).map(([id, [label]]) => [id, label]), ["custom", "Custom"]], o.rate, v => { if (v === "custom") o.mbps = round(bitrate() / 1e6, 10); o.rate = v; })),
          o.mode !== "quality" && row("Video bitrate", number("Video bitrate", round(bitrate() / 1e6, 10), { min: 0.1, max: 900, step: 0.1, unit: " Mbps" }, v => { o.mbps = v; o.rate = "custom"; })),
          row("Keyframe every", number("Keyframe every", o.keyEvery, { min: 0.1, max: 20, step: 0.1, unit: " s" }, v => { o.keyEvery = v; })), smoothing(),
          row("Motion blur", seg([[0, "Off"], [4, "Light"], [8, "Smooth"], [16, "Finest"]], o.blur, v => { o.blur = v; }))));
        out.push(card("Sound", h("div.flags", flag("Include sound", "sound", "volume"), o.container === "webm" && use !== "av1" && tipped(flag("Transparent background", "clear", "ghost"), "Transparent background")),
          o.sound && h("div.x-pair", row("Codec", select("Sound codec", C.audio.map(c => [c, `${SOUNDS[c]}${able[c] === false ? " (not supported)" : ""}`]), o.soundCodec, v => { o.soundCodec = v; })), !lossless() && row("Bitrate", select("Sound bitrate", soundRates(o.soundCodec), o.soundRate, v => { o.soundRate = +v; })))));
      } else if (k === "gif") {
        out.push(card("Size", ...sizes([240, 360, 480, 720, 1080])), card("Frame rate", chips([[10, "10"], [8, "12.5"], [7, "14"], [5, "20"], [4, "25"], [3, "33"], [2, "50"]], o.gifDelay, v => { o.gifDelay = v; })));
        out.push(card("Quality", row("Colours", chips([256, 128, 64, 32, 16, 8].map(n => [n, String(n)]), o.colours, v => { o.colours = v; })), row("Blending", seg([["none", "None"], ["pattern", "Pattern"], ["smooth", "Smooth"]], o.dither, v => { o.dither = v; })), smoothing(),
          row("Plays", seg([[0, "Forever"], [1, "Once"], [2, "Twice"], [3, "3 times"]], o.loop, v => { o.loop = v; })), h("div.flags", tipped(flag("Transparent background", "clear", "ghost"), "Transparent background"))));
      } else if (k === "picture") {
        out.push(card("Size", ...sizes([720, 1080, 1440, 2160, 4320])), card("Format", ...stillRows(), smoothing(), o.still !== "jpg" && h("div.flags", tipped(flag("Transparent background", "clear", "ghost"), "Transparent background"))));
      } else if (k === "frames") {
        out.push(card("Size", ...sizes([480, 720, 1080, 1440, 2160, 4320])), card("Frame rate", ...speeds()), card("Format", ...stillRows(), smoothing(), row("Motion blur", seg([[0, "Off"], [4, "Light"], [8, "Smooth"], [16, "Finest"]], o.blur, v => { o.blur = v; })), o.still !== "jpg" && h("div.flags", tipped(flag("Transparent background", "clear", "ghost"), "Transparent background"))));
      } else out.push(card("Format", seg([["wav", "WAV"], ["m4a", "M4A (AAC)"], ["ogg", "OGG"]], o.audio, v => { o.audio = v; }), o.audio === "wav" ? row("Bit depth", seg([[16, "16-bit"], [24, "24-bit"], [32, "32-bit float"]], o.bits, v => { o.bits = v; })) : row("Bitrate", select("Sound bitrate", soundRates(o.audio === "ogg" ? "opus" : "aac"), o.soundRate, v => { o.soundRate = +v; }))));
      return out;
    }

    // --- The side: a look at it, and what it comes to ---
    const shot = h("div.x-shot"), list = h("dl.x-facts"), warn = h("p.x-warn", { hidden: true }), bar = h("div.bar", h("i")), status = h("p.status", { role: "status" }), work = h("div.work", { hidden: true }, status, bar), body = h("div.x-form"), kinds = h("div.tools.x-kinds", { role: "radiogroup", ariaLabel: "Export format" }, KINDS.map(([id, ic, label]) => toolButton(ic, label, () => { o.kind = id; paint(); }, { data: { id }, role: "radio" })));
    // What's typed changes what else there is to choose, but not under the pointer or while something's being typed.
    let down = false, due = false;
    const lift = () => { down = false; if (due) setTimeout(settle); };
    function settle() { if (!due || down || body.contains(document.activeElement) && document.activeElement.matches("input[type=text]")) return; due = false; paint(); }
    function repaint() { due = true; setTimeout(settle); }
    body.addEventListener("pointerdown", () => { down = true; }, true); addEventListener("pointerup", lift); addEventListener("pointercancel", lift);
    body.addEventListener("focusout", () => { if (due) setTimeout(settle); });
    let looked = "";
    function look() {
      const [w, hgt] = dims(), a = w / hgt, fit = o.fit && a < was - 0.005, k = `${o.kind === "sound"}|${a.toFixed(3)}|${clear()}|${fit}`;
      if (k === looked) return;
      looked = k;
      if (o.kind === "sound") { shot.replaceChildren(icon("music", 54)); shot.style.color = "var(--accent)"; return; }
      const box = 300, W = Math.round(Math.min(box, box * 0.68 * a)), pic = exporter.glimpse(W * 2, Math.round(W * 2 / a), clear(), fit);
      pic.classList.toggle("clear", clear());
      shot.replaceChildren(pic);
      S.viewport.wake(3);
    }
    function facts() {
      const [w, hgt] = dims(), big = weight(), k = o.kind, rows = [];
      if (k !== "sound") rows.push(["Size", `${w} × ${hgt}`]);
      if (k === "video" || k === "gif" || k === "frames") rows.push(["Frame rate", `${round(fps(), 10)} fps`], ["Frames", count().toLocaleString()]);
      rows.push(k === "picture" ? ["Time", timecode(doc.time, set.fps)] : ["Length", timecode(secs(), set.fps)]);
      if (k === "video") rows.push(["Codec", CODECS[use]]);
      list.replaceChildren(...rows.flatMap(([a, b]) => [h("dt", a), h("dd", b)]), h("dt", "Estimated size"), h("dd.big", big === null ? "Varies" : bytes(big)));
      const words = k === "video" ? Object.keys(CONTAINERS[o.container].video).length && able.none ? `This browser can't export ${CONTAINERS[o.container].label} at ${w} × ${hgt} and ${fps()} fps. Try a smaller size or lower frame rate.` : use !== o.codec ? `${CODECS[o.codec]} isn't supported at this size and frame rate, so ${CODECS[use]} will be used instead.` : o.sound && able[o.soundCodec] === false ? `This browser can't export ${SOUNDS[o.soundCodec]} audio. Choose another codec.` : "" : k === "gif" && big > 6e7 ? "Large GIF. Try a smaller size or lower frame rate." : "";
      warn.textContent = words; warn.hidden = !words;
      go.disabled = !!ac || k === "video" && (able.none || o.sound && able[o.soundCodec] === false);
      go.textContent = { video: "Export video", gif: "Export GIF", picture: "Export picture", frames: "Export frames", sound: "Export sound" }[k];
    }
    // Which codecs this browser can do at this size, asked afresh when something they depend on changes.
    let asked = "";
    async function ask() {
      if (o.kind !== "video") { if ((o.kind === "picture" || o.kind === "frames") && able.avif === undefined) { able.avif = await canAvif(); if (!able.avif && o.still === "avif") o.still = "png"; paint(); } return; }
      const [w, hgt] = dims(), C = CONTAINERS[o.container], k = JSON.stringify([w, hgt, fps(), o.container, o.mode, o.mode === "quality" ? o.quality : Math.round(bitrate() / 1e6), o.engine, o.clear]);
      if (k === asked) return;
      asked = k;
      const my = ++token, want = { w, hgt, fps: fps(), mode: o.mode, bitrate: bitrate(), quality: o.quality, engine: o.engine, clear: o.clear && o.container === "webm" };
      const got = []; for (const c of C.video) { got.push(await canVideo(c, want)); if (my !== token) return; } // one at a time: trying one out can mean making it
      const heard = await Promise.all(C.audio.map(c => canSound(c)));
      if (my !== token) return;
      const avif = able.avif;
      able = Object.fromEntries([...C.video.map((c, i) => [c, got[i]]), ...C.audio.map((c, i) => [c, heard[i]])]);
      if (avif !== undefined) able.avif = avif;
      able.none = !got.some(Boolean);
      use = able[o.codec] ? o.codec : C.video.find(c => able[c]) ?? o.codec;
      facts(); repaint();
    }
    function paint() {
      due = false;
      const C = CONTAINERS[o.container];
      if (!C.video.includes(use) || able[o.codec] !== false) use = o.codec;
      for (const b of kinds.children) b.setAttribute("aria-pressed", String(b.dataset.id === o.kind));
      const top = d.el.querySelector(".dlg-body").scrollTop;
      body.replaceChildren(kinds, ...form());
      d.el.querySelector(".dlg-body").scrollTop = top;
      look(); facts(); ask();
      try { localStorage.setItem(KEY, JSON.stringify(o)); } catch {}
    }

    const d = dialog({ title: "Export", cls: "export", body: [h("div.x-side", shot, list, warn, name, work), body], actions: [{ label: "Cancel", run: () => { ac?.abort(); } }, { label: "Export", primary: true, run: () => { start(); return false; } }], onClose: () => { ac?.abort(); removeEventListener("pointerup", lift); removeEventListener("pointercancel", lift); S.viewport.wake(3); } }), go = d.buttons[1];
    async function start() {
      if (exporter.busy) return;
      const [w, hgt] = dims(), base = name.value.trim() || P.name, k = o.kind, ext = k === "video" ? o.container : k === "gif" ? "gif" : k === "picture" ? o.still : k === "frames" ? "zip" : o.audio, file = `${base}.${ext}`;
      const job = { kind: k, what, at: doc.time, w, hgt, fps: fps(), fit: o.fit, smooth: smoothOk() ? o.smooth : 1, blur: k === "video" || k === "frames" ? o.blur : 0, clear: clear(), container: o.container, codec: use, mode: o.mode, bitrate: bitrate(), quality: o.quality, keyEvery: o.keyEvery, engine: o.engine, sound: o.sound, soundCodec: o.soundCodec, soundRate: o.soundRate,
        colours: o.colours, dither: o.dither, loop: o.loop, still: { type: o.still, quality: o.stillQuality, colours: o.still === "png" ? o.stillColours : 0, tight: o.tight }, type: o.audio, bits: o.bits };
      // Too big to hold in memory: it's written to disk as it's made.
      if (k === "video" && (weight() ?? 0) > 9e8 && globalThis.showSaveFilePicker) { try { job.file = await showSaveFilePicker({ suggestedName: file.replace(/[\\/:*?"<>|]/g, "") }); } catch { return; } }
      ac = new AbortController();
      const began = performance.now(), say = t => { status.textContent = t; };
      body.inert = true; body.classList.add("off"); name.disabled = true; work.hidden = false; status.dataset.tone = ""; delete status.dataset.left;
      facts();
      work.scrollIntoView({ block: "nearest" });
      say("Preparing export…");
      Object.assign(job, { signal: ac.signal, status: say, progress(x) { bar.firstChild.style.width = `${x * 100}%`; const s = (performance.now() - began) / 1000; if (x > 0.02 && s > 3) status.dataset.left = `About ${eta(s / x - s)} left`; },
        look(from, [fw, fh]) { const c = shot.querySelector("canvas"); if (!c) return; const g = c.getContext("2d"); g.clearRect(0, 0, c.width, c.height); g.drawImage(from, 0, 0, fw, fh, 0, 0, c.width, c.height); } });
      try {
        const blob = await exporter.run(job);
        if (!job.file) download(blob, file);
        const did = { video: "video", gif: "video", picture: "photo" }[job.kind];
        if (did) track(did);
        d.close("done");
        toast(`Exported ${file} (${bytes(blob.size)}).`, { tone: "good", ms: 6000 });
      } catch (e) {
        if (ac?.signal.aborted) { toast("Export cancelled."); return; }
        console.error(e);
        ac = null;
        body.inert = false; body.classList.remove("off"); name.disabled = false; bar.firstChild.style.width = "0"; delete status.dataset.left; looked = "";
        look(); facts();
        status.textContent = /can't|couldn't|too big|no music|left out/.test(e.message) ? e.message : `The export stopped: ${e.message.split("\n")[0].replace(/\.$/, "")}. Try another codec or a smaller size.`;
        status.dataset.tone = "bad";
      }
    }
    paint();
    return d;
  };
}
const eta = s => s < 60 ? `${Math.max(5, Math.ceil(s / 5) * 5)} seconds` : s < 3600 ? `${Math.ceil(s / 60)} minute${s > 60 ? "s" : ""}` : `${round(s / 3600, 10)} hours`;
