// A move from a video: pick a video or film one, say who to follow and which part, and an uma does what they did.
// capture-worker.js watches the video, motion.js turns what it saw into a move. The raw poses are kept while the
// window's open, so smoothing and the rest can be changed and seen at once, without watching it again.
// A pose from a picture (`still`) goes the same way, with one picture in place of the video.
// Free mode has it too, in a page of its own (capture-page.js), which hands what comes of it back: S.give.
import * as THREE from "three";
import { encode, loadBody, retarget, solve } from "./motion.js?v=d87c0b3e";
import { loadRigs } from "../anim-import.js?v=86aa242a";
import { pickFile } from "../user-files.js?v=683c8222";
import { addMotion } from "./library.js?v=04d8ef28";
import { readModel, valueOf } from "./model.js?v=28ee42dd";
import { media } from "./store.js?v=e3dfaa0a";
import { bytes, clamp, dialog, flagField, h, icon, iconButton, numField, round, selectField, timecode, toast } from "./util.js?v=aacc31de";

const MOST = 300; // seconds in one go
const VIDEO = "video/*,.mp4,.mov,.webm,.mkv,.m4v", PICTURE = "image/*";
// The lines drawn over the person: their left side, their right, and the middle. Points as the model numbers them.
const BONES = [["l", [[5, 7], [7, 62], [9, 11], [11, 13], [13, 17], [17, 15], [62, 49], [49, 46], [62, 53], [53, 50], [62, 61], [62, 45], [45, 42]]], ["r", [[6, 8], [8, 41], [10, 12], [12, 14], [14, 20], [20, 18], [41, 28], [28, 25], [41, 32], [32, 29], [41, 40], [41, 24], [24, 21]]], ["m", [[0, 69], [69, 5], [69, 6], [5, 9], [6, 10], [9, 10], [5, 6]]]];
const INK = { l: "#ff5fa8", r: "#4fa8ff", m: "#ffffff" };

export function createCapture(S) {
  const { doc, engine, viewport, actions } = S;
  let up = false;

  function open(file = null, { still = false } = {}) {
    if (up || !doc.project) return;
    const o = doc.activeUma, takes = !!o && !o.locked; // hers to do, unless she's locked: then it's only kept in Dances
    if (!o) return void toast("Add an uma from the Umas tab first.");
    up = true;
    S.player.pause();
    S.audio.stopTrying();
    viewport.hold(true);
    const tall = !!readModel(valueOf(o, "model", doc.time))?.tall;
    let worker = null, run = 0, opening = 0, stage = "pick", src = null, name = "", length = 0, rate = 30, from = 0, to = 0, people = [], who = -1, gpu = true, decodes = true, seen = [], fps = 30, asked = 0, stream = null, recorder = null, moving = 0, began = 0, sounds = false, giving = false, url = "", motion = null, last = null, closed = false, wantFps = 0;
    const touch = matchMedia("(pointer: coarse)").matches;
    let shot = null, reads = 0; // still: the picture, on a canvas; and which reading of it is wanted
    const set = { smooth: 1, travel: true, still: true, hands: true, lean: 0, sound: true };

    // --- The picture, with the lines over it, and her beside it ---
    const video = h("video", { playsInline: true, muted: true, preload: "auto" }), photo = h("canvas.cap-photo", { hidden: !still }), over = h("canvas.cap-over", { tabIndex: 0, role: "img", ariaLabel: still ? "The picture" : "The video" }), her = h("canvas.cap-her"), pane = h("div.cap-pane", video, photo, over), side = h("div.cap-pane.her", { hidden: true }, her), view = h("div.cap-view", pane, side);
    video.muted = true;
    const status = h("p.status", { role: "status" }), bar = h("div.bar", h("i")), work = h("div.work", { hidden: true }, status, bar), panel = h("div.cap-panel"), say = (text, tone = "") => { status.textContent = text; status.dataset.tone = tone; work.hidden = !text; };
    const play = iconButton("play", "Play or pause", () => { if (video.paused) { if (video.currentTime >= to - 0.05 || video.currentTime < from) video.currentTime = from; video.play().catch(() => {}); } else video.pause(); }), clock = h("span.cap-clock"), strip = h("canvas.cap-strip"), head = h("i.cap-head"), inn = h("i.cap-cut.in", { tabIndex: 0, role: "slider", ariaLabel: "Start" }), out = h("i.cap-cut.out", { tabIndex: 0, role: "slider", ariaLabel: "End" }), keep = h("i.cap-keep"), line = h("div.cap-line", strip, keep, inn, out, head), transport = h("div.cap-transport", { hidden: true }, play, line, clock);

    const d = dialog({ title: still ? "Pose from a picture" : S.give ? "Dance from a video" : "Move from a video", cls: "capture", body: [view, transport, work, panel], actions: [{ label: "Cancel" }, { label: "Back", run: () => { back(); return false; } }, { label: "Go", primary: true, run: () => { next(); return false; } }], onClose: shut, stay: () => giving || ["film", "work", "done"].includes(stage) });
    const [, backB, go] = d.buttons;
    d.el.addEventListener("keydown", e => { if (e.key === " " && !e.target.closest("button, input, select") && !transport.hidden) { e.preventDefault(); play.click(); } });

    function shut() {
      if (closed) return;
      closed = true; up = false;
      stopFilming();
      engine.trying = null;
      if (worker) { const w = worker; worker = null; w.onmessage = w.onerror = null; w.postMessage({ do: "end" }); setTimeout(() => w.terminate(), 3000); } // the models are big: they go when the window does
      cancelAnimationFrame(tick);
      video.pause(); video.removeAttribute("src"); video.load();
      if (url) URL.revokeObjectURL(url);
      last?.close(); last = null; clearTimeout(find.t);
      viewport.hold(false);
      S.give?.(null);
    }

    // --- Stages ---
    function paint() {
      const make = { pick: pickPage, film: filmPage, set: setPage, work: () => [], done: donePage }[stage]();
      panel.replaceChildren(...[make].flat().filter(Boolean));
      view.hidden = stage === "pick"; transport.hidden = still || !["set", "done"].includes(stage); side.hidden = stage !== "done";
      d.el.dataset.stage = stage;
      backB.hidden = !["set", "film", "done"].includes(stage); backB.textContent = still ? stage === "done" ? "Choose someone else" : "Choose another picture" : stage === "done" ? "Track again" : "Another video";
      go.hidden = !["set", "done"].includes(stage);
      go.textContent = still ? stage === "set" ? "Read pose" : `Apply to ${o.name}` : stage === "set" ? "Track motion" : S.give ? "Save and play" : takes ? `Give it to ${o.name}` : "Save to Dances";
      go.disabled = stage === "set" && (who < 0 || !still && to - from < 0.3);
      if (stage !== "work") bar.hidden = true;
      size();
    }
    function pickPage() {
      const drop = h("div.cap-drop", { ondragover: e => { e.preventDefault(); drop.classList.add("over"); }, ondragleave: () => drop.classList.remove("over"), ondrop: e => { e.preventDefault(); e.stopPropagation(); drop.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) load(f); } },
        icon(still ? "image" : "video", 40), h("b", still ? touch ? "Pick a picture" : "Drop a picture here" : touch ? "Pick a video" : "Drop a video here"), h("p", still ? "A full body works best. Your picture never leaves your device." : "Full-body shots work best. Your video never leaves your device."),
        h("div.btns", h("button.btn.primary", { type: "button", onclick: async () => { const f = await pickFile(still ? PICTURE : VIDEO); if (f) load(f); } }, icon("folder", 16), still ? "Choose a picture" : "Choose a video"), !still && navigator.mediaDevices?.getUserMedia && h("button.btn", { type: "button", onclick: film }, icon("camera", 16), "Film yourself")));
      return drop;
    }
    const flag = (key, label, ic, after) => flagField({ value: set[key], label, ic, onInput: v => { set[key] = v; after?.(); } }).el;
    const row = (label, ...ctl) => h("div.row", h("span.row-label", label), h("div.row-ctl", ctl));
    function setPage() {
      if (still) return h("p.cap-tip", people.length > 1 ? `${touch ? "Tap" : "Click"} the person or character whose pose you want to copy.` : people.length ? "To copy a different pose, draw a box around that body." : asked || !shot ? "Looking for people…" : "Draw a box around the body you want to copy.");
      const speeds = [[15, "15"], [30, "30"], ...(rate > 40 ? [[60, "60"]] : [])], long = to - from, count = Math.round(long * (wantFps || 30));
      return [h("p.cap-tip", people.length > 1 ? `${touch ? "Tap" : "Click"} who to track, then trim the video.` : people.length ? "Drag the ends to trim, or draw a box around someone else." : asked ? "Looking for people…" : "Draw a box around who to track, or move the start of the clip."),
        h("div.cap-opts", row("Frame rate", selectField({ value: String(wantFps || 30), options: speeds.map(([v, t]) => [String(v), t]), label: "Frame rate", onInput: v => { wantFps = +v; paint(); } }).el), h("span.cap-count", `${long < 60 ? `${round(long, 10)} seconds` : `${Math.floor(Math.round(long) / 60)} min ${Math.round(long) % 60} s`}, ${count.toLocaleString()} frames`))];
    }
    function donePage() {
      if (still) return h("div.cap-opts.two", row("Lean", numField({ value: set.lean, min: -45, max: 45, step: 1, unit: "°", slider: true, label: "Lean", onInput: v => { set.lean = v; again(); } }).el), h("div.flags", flag("hands", "Track fingers", "hand", again)));
      const text = h("input.text", { type: "text", value: name, maxLength: 80, ariaLabel: "Name", onkeydown: e => e.stopPropagation(), oninput: () => { name = text.value; } });
      return h("div.cap-opts.two", row("Name", text), row("Smoothing", numField({ value: set.smooth, min: 0, max: 2, step: 0.05, slider: true, label: "Smoothing", onInput: v => { set.smooth = v; again(); } }).el),
        row("Lean", numField({ value: set.lean, min: -25, max: 25, step: 1, unit: "°", slider: true, label: "Lean", onInput: v => { set.lean = v; again(); } }).el),
        h("div.flags", flag("travel", "Move across floor", "walk", again), flag("moved", "Moving camera", "video", () => { set.still = !set.moved; again(); }), flag("hands", "Track fingers", "hand", again), sounds && takes && !S.give && flag("sound", "Include sound", "audio")));
    }
    function back() { video.pause(); engine.trying = null; forget(); if (stage === "done") { stage = "set"; say(""); find(); } else { stopFilming(); stage = "pick"; say(""); } paint(); }
    function next() { if (stage === "set") follow(); else if (stage === "done") accept(); }

    // --- The worker ---
    function ask(msg, move) { if (!worker) { worker = new Worker(new URL("./capture-worker.js?v=ca6bca3f", import.meta.url), { type: "module" }); worker.onmessage = e => heard(e.data); worker.onerror = e => { e.preventDefault?.(); failed("This browser couldn't start motion tracking."); }; worker.postMessage({ do: "load", cpu: open.cpu }); } worker.postMessage(msg, move ?? []); }
    // Whatever's still being worked out about the video that was here isn't wanted any more.
    function forget() { reads++; asked = 0; find.n++; run++; people = []; who = -1; seen = []; motion = null; worker?.postMessage({ do: "stop" }); }
    function failed(message) { if (closed) return; bar.hidden = true; if (stage === "work") stage = "set"; paint(); say(message, "bad"); }
    function heard(m) {
      if (closed || m.run !== undefined && m.run !== run) return m.frame?.close?.();
      if (m.do === "loading") { if (stage === "pick") return; say(m.x < 1 ? `Downloading motion tracker (${Math.round(m.x * 100)}%)` : "Starting motion tracker…"); bar.hidden = false; bar.firstChild.style.width = `${m.x * 100}%`; }
      else if (m.do === "ready") { gpu = m.gpu; if (!gpu && !wantFps) wantFps = 15; if (stage === "set") { say(""); bar.hidden = true; paint(); } }
      else if (m.do === "opened") { if (m.id !== opening) return; decodes = m.ok; if (m.fps > 5) rate = m.fps; if (m.length > 0 && !(length > 0 && Number.isFinite(length))) measured(m.length); sounds = m.sound; if (!length) { say("Couldn't read the video length. Try an MP4 or WebM.", "bad"); return; } find(); }
      else if (m.do === "people") { if (m.id !== asked) return; asked = 0; people = m.people.map(p => ({ ...p, w: m.w, h: m.h })); const worth = p => (p.box[2] - p.box[0]) * (p.box[3] - p.box[1]) * p.score * (1.2 - Math.abs((p.box[0] + p.box[2]) / 2 / p.w - 0.5)); who = people.length ? people.indexOf([...people].sort((a, b) => worth(b) - worth(a))[0]) : -1; if (stage === "set") { say(""); paint(); } }
      else if (m.do === "still") { if (m.id !== reads || stage !== "work") return; if (!m.params) return failed("Couldn't read a pose. Try a picture showing the whole body."); seen = Array(4).fill({ params: m.params, cam: m.cam, dots: m.dots }); finish(); } // (what makes a move of it wants more than one)
      else if (m.do === "need") grab(m.t).then(b => worker?.postMessage({ do: "frame", n: m.n, frame: b }, b ? [b] : []));
      else if (m.do === "pose") {
        seen[m.i] = m.params ? { params: m.params, cam: m.cam, dots: m.dots } : null;
        const x = (m.i + 1) / m.count, s = (performance.now() - began) / 1000;
        bar.firstChild.style.width = `${x * 100}%`;
        say(`Tracking motion${x > 0.03 && s > 2 ? ` (${wait(s / x - s)} left)` : "…"}`);
      } else if (m.do === "forget") { for (let i = m.from; i <= m.to; i++) seen[i] = null;
      } else if (m.do === "look") { if (stage === "work") { last?.close(); last = m.frame; last.full = [m.w, m.h]; drawOver(); } else m.frame.close(); }
      else if (m.do === "done") { moving = m.moving; finish(); }
      else if (m.do === "failed") { if (m.id && m.id !== asked && m.id !== opening && !(still && m.id === reads)) return; asked = 0; failed(m.message); }
    }
    const wait = s => s < 60 ? `${Math.max(5, Math.ceil(s / 5) * 5)} seconds` : `${Math.ceil(s / 60)} minute${s > 60 ? "s" : ""}`;

    // --- The video ---
    // Whether it can be played, once its first picture's in. An iPhone doesn't load that until it's been played, or moved along.
    const firstFrame = v => new Promise(r => {
      const end = ok => { clearTimeout(nudge); clearTimeout(late); r(ok); }, nudge = setTimeout(() => v.play().then(() => v.pause()).catch(() => {}), 900), late = setTimeout(() => { if (v.readyState) end(true); }, 5000);
      v.onloadeddata = () => end(true); v.onerror = () => end(false);
    });
    async function load(file) {
      if (closed) return;
      if (still) return loadPicture(file);
      stopFilming();
      if (url) URL.revokeObjectURL(url);
      src = file; name = String(file.name ?? "Move").replace(/\.[^.]+$/, "").slice(0, 80) || "Move"; url = URL.createObjectURL(file); forget(); opening = -find.n; length = 0; sounds = false;
      stage = "set"; from = 0; to = 0; say("Opening video…"); paint();
      video.srcObject = null; video.src = url; video.loop = false;
      const ok = await firstFrame(video);
      if (closed || src !== file) return;
      if (!ok) { stage = "pick"; paint(); return say(`This browser can't play ${file.name}. Try an MP4 or WebM.`, "bad"); }
      if (Number.isFinite(video.duration)) measured(video.duration);
      else { await new Promise(r => { const seen = () => { if (Number.isFinite(video.duration)) done(); }, done = () => { video.removeEventListener("durationchange", seen); clearTimeout(late); r(); }, late = setTimeout(done, 3000); video.addEventListener("durationchange", seen); video.currentTime = 1e9; }); if (closed || src !== file) return; if (Number.isFinite(video.duration)) measured(video.duration); await seek(video, 0); if (closed || src !== file) return; }
      say(""); paint();
      ask({ do: "open", id: opening, file });
    }
    async function loadPicture(file) {
      const mine = ++opening, at = URL.createObjectURL(file), img = new Image();
      forget(); find.n++; src = file; shot = null; stage = "set"; say(""); paint();
      img.src = at;
      const ok = await img.decode().then(() => img.naturalWidth > 0, () => false);
      URL.revokeObjectURL(at);
      if (closed || mine !== opening) return;
      if (!ok) { stage = "pick"; paint(); return say(`Couldn't open ${file.name || "that picture"}. Try another picture.`, "bad"); }
      const k = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
      photo.width = Math.max(2, Math.round(img.naturalWidth * k)); photo.height = Math.max(2, Math.round(img.naturalHeight * k));
      const g = photo.getContext("2d"); g.imageSmoothingQuality = "high"; g.fillStyle = "#fff"; g.fillRect(0, 0, photo.width, photo.height); g.drawImage(img, 0, 0, photo.width, photo.height);
      shot = photo; find();
    }
    function measured(s) { length = s; from = 0; to = Math.min(s, MOST); film2(); paint(); }
    const seek = (v, t) => new Promise(r => { const done = e => { v.removeEventListener("seeked", done); clearTimeout(late); r(!!e); }, late = setTimeout(done, 4000); v.addEventListener("seeked", done); v.currentTime = t; });
    async function grab(t) { video.pause(); return await seek(video, t) ? createImageBitmap(video).catch(() => null) : null; }
    // Who's there where it starts.
    async function find() {
      if (stage !== "set" || !(still ? shot : length)) return;
      const id = ++find.n; asked = id; people = []; who = -1; paint();
      if (still) { const b = await createImageBitmap(shot).catch(() => null); if (id !== asked) return void b?.close(); return b ? ask({ do: "people", id, t: 0, frame: b }, [b]) : undefined; }
      video.pause(); await seek(video, from);
      if (id !== find.n || closed || stage !== "set") return;
      if (decodes) ask({ do: "people", id, t: from }); else { const b = await createImageBitmap(video).catch(() => null); if (id !== asked) return void b?.close(); if (b) ask({ do: "people", id, t: from, frame: b }, [b]); else { asked = 0; paint(); say("Couldn't read that frame. Try moving the start slightly.", "bad"); } }
    }
    find.n = 0;
    // The strip of little pictures along the bar.
    async function film2() {
      const v = h("video", { playsInline: true, muted: true, preload: "auto" }), my = url;
      v.src = url;
      if (!await firstFrame(v)) return;
      const w = strip.width = Math.max(200, Math.round(line.clientWidth * 1.5)) || 900, hgt = strip.height = 66, each = hgt * v.videoWidth / v.videoHeight, n = Math.max(1, Math.ceil(w / each)), g = strip.getContext("2d");
      for (let i = 0; i < n && my === url && !closed; i++) { await seek(v, Math.min(length - 0.05, (i + 0.5) / n * length)); g.drawImage(v, i * each, 0, each, hgt); }
      v.removeAttribute("src"); v.load();
    }
    // The people in it, from the keyboard.
    over.addEventListener("keydown", e => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!by || stage !== "set" || people.length < 2) return; e.preventDefault(); const order = people.map((p, i) => i).sort((a, b) => people[a].box[0] - people[b].box[0]); who = order[(order.indexOf(who) + by + order.length) % order.length]; over.ariaLabel = `Person ${order.indexOf(who) + 1} of ${order.length} from the left`; });
    let hold = null;
    // Where it starts or ends, no longer than can be followed. From another start, who was in view at the last one isn't known to be.
    function trim(which, t) {
      const was = from;
      if (which === "from") from = clamp(t, Math.max(0, to - MOST), to - 0.3); else to = clamp(t, from + 0.3, Math.min(length, from + MOST));
      video.currentTime = which === "from" ? from : to;
      if (from === was) return false;
      find.n++; asked = 0.5; people = []; who = -1; go.disabled = true; // (0.5: about to be looked for)
      return true;
    }
    line.addEventListener("pointerdown", e => {
      if (!length || stage === "work") return;
      const r = line.getBoundingClientRect(), at = ev => clamp((ev.clientX - r.left) / r.width, 0, 1) * length, x = at(e), near = (touch ? 26 : 14) / r.width * length;
      hold = stage === "done" ? "head" : Math.abs(x - from) < near && Math.abs(x - from) <= Math.abs(x - to) ? "from" : Math.abs(x - to) < near ? "to" : "head";
      line.setPointerCapture(e.pointerId);
      const move = ev => { const t = at(ev); if (hold !== "head") trim(hold, t); else video.currentTime = clamp(t, stage === "done" ? from : 0, stage === "done" ? to : length); marks(); };
      const up1 = () => { line.removeEventListener("pointermove", move); line.removeEventListener("pointerup", up1); line.removeEventListener("pointercancel", up1); if (hold === "from") find(); hold = null; paint(); };
      line.addEventListener("pointermove", move); line.addEventListener("pointerup", up1); line.addEventListener("pointercancel", up1);
      move(e);
    });
    for (const [el, which] of [[inn, "from"], [out, "to"]]) el.addEventListener("keydown", e => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!by || stage !== "set") return; e.preventDefault(); const s = by * (e.shiftKey ? 1 : 1 / 30); if (trim(which, (which === "from" ? from : to) + s)) { clearTimeout(find.t); find.t = setTimeout(find, 350); } paint(); });
    function marks() { const x = t => `${clamp(t / (length || 1), 0, 1) * 100}%`; inn.style.left = x(from); out.style.left = x(to); keep.style.left = x(from); keep.style.right = `${100 - clamp(to / (length || 1), 0, 1) * 100}%`; head.style.left = x(video.currentTime); clock.textContent = `${timecode(video.currentTime, 30)} / ${timecode(length, 30)}`; for (const [el, t] of [[inn, from], [out, to]]) { el.ariaValueMin = "0"; el.ariaValueMax = length.toFixed(1); el.ariaValueNow = t.toFixed(1); el.ariaValueText = timecode(t, 30); } }

    // --- Drawing over it ---
    let tick = 0, box = [0, 0, 1, 1];
    const ratio = Math.min(devicePixelRatio, 2);
    function size() { for (const c of [over, her]) { const r = c.parentElement.getBoundingClientRect(), w = Math.round(r.width * ratio), hgt = Math.round(r.height * ratio); if (w && (c.width !== w || c.height !== hgt)) { c.width = w; c.height = hgt; } } }
    function drawOver() {
      const g = over.getContext("2d"), W = over.width, H = over.height, [vw, vh] = stage === "work" && last ? last.full : still ? [photo.width, photo.height] : [video.videoWidth || 16, video.videoHeight || 9], k = Math.min(W / vw, H / vh);
      box = [(W - vw * k) / 2, (H - vh * k) / 2, k, vw];
      g.clearRect(0, 0, W, H);
      if (stage === "work" && last) g.drawImage(last, box[0], box[1], vw * k, vh * k);
      const at = i => seen[i]?.dots, dots = stage === "work" ? seen.findLast(Boolean)?.dots : stage === "done" ? still ? at(0) : at(clamp(Math.round((video.currentTime - from) * fps), 0, seen.length - 1)) : null;
      if (dots) { const s = vw * k / (frameW || vw), p = i => [box[0] + dots[i * 2] * s, box[1] + dots[i * 2 + 1] * s]; g.lineCap = "round"; for (const pass of [0, 1]) for (const [part, list] of BONES) for (const [a, b] of list) { const small = a > 20 && b > 20 && a < 63 && b < 63; g.lineWidth = (small ? 1.4 : 3) * ratio + (pass ? 0 : 2.2 * ratio); g.strokeStyle = pass ? INK[part] : "rgba(30,14,34,.55)"; g.beginPath(); g.moveTo(...p(a)); g.lineTo(...p(b)); g.stroke(); } }
      if (stage === "set" && Math.abs(video.currentTime - from) < 0.05) people.forEach((p, i) => { const s = vw * k / p.w, [a, b, c, e] = p.box; g.lineWidth = (i === who ? 3.5 : 2) * ratio; g.strokeStyle = i === who ? "#ff5fa8" : "rgba(255,255,255,.85)"; g.fillStyle = i === who ? "rgba(255,95,168,.16)" : "rgba(30,14,34,.18)"; g.beginPath(); g.roundRect(box[0] + a * s, box[1] + b * s, (c - a) * s, (e - b) * s, 10 * ratio); g.fill(); g.stroke(); });
      if (pen) { const [a, b, c, e] = pen; g.setLineDash([8 * ratio, 6 * ratio]); g.lineWidth = 2.5 * ratio; g.strokeStyle = "#ff5fa8"; g.strokeRect(a * ratio, b * ratio, (c - a) * ratio, (e - b) * ratio); g.setLineDash([]); }
    }
    let frameW = 0;
    const under = e => { const r = over.getBoundingClientRect(), x = (e.clientX - r.left) * ratio, y = (e.clientY - r.top) * ratio; return people.map((p, i) => { const s = box[3] * box[2] / p.w, [a, b, c, q] = p.box; return x > box[0] + a * s && x < box[0] + c * s && y > box[1] + b * s && y < box[1] + q * s ? [(c - a) * (q - b), i] : null; }).filter(Boolean).sort((a, b) => a[0] - b[0])[0]?.[1] ?? -1; };
    over.addEventListener("pointermove", e => { over.style.cursor = stage === "set" && (!atStart() || under(e) >= 0) ? "pointer" : ""; });
    const atStart = () => Math.abs(video.currentTime - from) < 0.05;
    // Somebody the finder missed: a box drawn round them.
    let pen = null, drew = 0;
    over.addEventListener("pointerdown", e => {
      if (stage !== "set" || !atStart() || e.button || !(still ? shot : length)) return;
      const r = over.getBoundingClientRect(), at = ev => [clamp(ev.clientX - r.left, 0, r.width), clamp(ev.clientY - r.top, 0, r.height)], [x, y] = at(e);
      over.setPointerCapture(e.pointerId);
      const move = ev => { const [a, b] = at(ev); pen = pen || Math.hypot(a - x, b - y) > 14 ? [Math.min(a, x), Math.min(b, y), Math.max(a, x), Math.max(b, y)] : null; };
      const end = ev => {
        for (const [k, f] of [["pointermove", move], ["pointerup", end], ["pointercancel", end]]) over.removeEventListener(k, f);
        const [a, b, c, q] = pen ?? [], drawn = !!pen && ev.type === "pointerup";
        if (pen) drew = performance.now();
        pen = null;
        if (!drawn || stage !== "set") return;
        const [vw, vh] = still ? [photo.width, photo.height] : [video.videoWidth, video.videoHeight], s = box[2], X = v => clamp((v * ratio - box[0]) / s, 0, vw), Y = v => clamp((v * ratio - box[1]) / s, 0, vh), own = [X(a), Y(b), X(c), Y(q)];
        if (own[2] - own[0] < vw * 0.03 || own[3] - own[1] < vh * 0.05) return;
        const w = people[0]?.w ?? Math.round(vw * Math.min(1, 1920 / Math.max(vw, vh))), k = w / vw; // in the size the tracker sees it at
        asked = 0; find.n++;
        people = [...people.filter(p => !p.drawn), { box: own.map(v => v * k), score: 1, loose: true, drawn: true, w, h: vh * k }]; who = people.length - 1;
        say(""); paint();
      };
      for (const [k, f] of [["pointermove", move], ["pointerup", end], ["pointercancel", end]]) over.addEventListener(k, f);
    });
    over.addEventListener("click", e => { if (stage !== "set" || performance.now() - drew < 60) return; if (!atStart()) { video.pause(); video.currentTime = from; return; } const i = under(e); if (i >= 0) { who = i; paint(); } });
    const cam = new THREE.PerspectiveCamera(24, 1, 0.05, 200), feet = new THREE.Vector3(), aim = new THREE.Vector3();
    const ink = h("canvas", { width: 1, height: 1 }).getContext("2d");
    ink.fillStyle = getComputedStyle(side).backgroundColor; ink.fillRect(0, 0, 1, 1);
    const paper = new THREE.Color().setRGB(...[...ink.getImageData(0, 0, 1, 1).data].slice(0, 3).map(x => x / 255), THREE.SRGBColorSpace);
    let was = performance.now(), jumped = -1, drawn = null, drawnW = 0, settled = 0;
    function loop(now) {
      tick = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - was) / 1000); was = now;
      if (stage === "set" || stage === "done") {
        if (!video.paused && video.currentTime >= to) { if (stage === "done") { video.currentTime = from; video.play().catch(() => {}); } else video.pause(); }
        play.replaceChildren(icon(video.paused ? "play" : "pause", 16));
        marks(); drawOver();
      }
      if (stage === "done" && o && engine.trying) {
        const t = clamp(video.currentTime - from, 0, to - from), back = t < jumped - 0.01;
        if (video.paused && t === jumped && engine.trying.clip === drawn && her.width === drawnW && settled > 40) return; // nothing's moved, and her hair's come to rest
        settled = t === jumped && engine.trying.clip === drawn ? settled + 1 : 0; drawn = engine.trying.clip; drawnW = her.width;
        engine.trying.time = t; jumped = t;
        const base = valueOf(o, "position", doc.time), k = valueOf(o, "size", doc.time), tallness = (tall ? 1.72 : 1.02) * k, a = (valueOf(o, "rotation", doc.time)[1] ?? 0) * Math.PI / 180, hip = engine.things.get(o.id)?.rig?.hip;
        // She stays in the middle of it, however far she goes.
        if (hip && roams) { hip.getWorldPosition(aim).setY(base[1]); if (back || feet.distanceTo(aim) > 2) feet.copy(aim); else feet.lerp(aim, 1 - Math.exp(-dt * (video.paused ? 30 : 5))); } else feet.fromArray(base);
        cam.aspect = her.width / Math.max(1, her.height);
        const far = tallness * (tall ? 1.36 : 1.55) / (2 * Math.tan(cam.fov * Math.PI / 360)) * Math.max(1, 0.72 / cam.aspect);
        cam.position.set(feet.x + Math.sin(a) * far, feet.y + tallness * 0.62, feet.z + Math.cos(a) * far); cam.lookAt(feet.x, feet.y + tallness * (tall ? 0.53 : 0.58), feet.z); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
        viewport.alone(her, o.id, cam, back ? 0 : dt, paper);
      }
    }
    tick = requestAnimationFrame(loop);

    // --- Following them, and what comes of it ---
    let mark = 0, roams = false, asked1 = false;
    async function follow() {
      const p = people[who];
      if (!p) return;
      video.pause();
      if (still) { set.lean = 0; stage = "work"; seen = []; frameW = p.w; paint(); say("Reading pose…"); return ask({ do: "still", id: ++reads, box: p.box }); }
      stage = "work"; seen = []; last = null; fps = wantFps || 30; began = performance.now(); frameW = p.w; mark = to; set.lean = 0;
      paint(); say("Tracking motion…"); bar.hidden = false; bar.firstChild.style.width = "0";
      ask({ do: "run", run: ++run, from, to, fps, box: p.box, loose: !!p.loose, look: gpu ? 4 : 1 });
    }
    async function finish() {
      last?.close(); last = null;
      set.moved = moving > 0.34; set.still = !set.moved;
      if (still) set.travel = set.still = true;
      try { await remake(true); } catch (e) { console.warn(e); return failed(e.message); }
      if (!asked1) { asked1 = true; set.sound = !doc.project.objects.some(x => x.clips.some(c => c.kind === "sound" && c.start < doc.time + to - from && c.start + c.duration > doc.time)); } // not over music that's there already
      stage = "done"; say(motion.found < 0.85 ? `Out of view for ${Math.round((1 - motion.found) * 100)}% of the video. Missing parts were filled in.` : ""); bar.hidden = true;
      paint();
      if (!d.el.contains(document.activeElement) || document.activeElement === d.el) go.focus();
      if (!still) { video.currentTime = from; video.play().catch(() => {}); }
    }
    let busy = false, more = false;
    async function remake() {
      const [body, rigs] = await Promise.all([loadBody(), loadRigs()]);
      if (closed) return;
      motion = solve(body, seen, { fps, smooth: still ? 0 : set.smooth, travel: set.travel, still: set.still, tilt: [set.lean, 0] });
      const xs = [0, 2].map(c => { let a = Infinity, b = -Infinity; for (let f = 0; f < motion.n; f++) { const x = motion.root[f * 3 + c]; a = Math.min(a, x); b = Math.max(b, x); } return b - a; });
      roams = Math.max(...xs) > 0.5;
      if (o) engine.trying = { id: o.id, clip: retarget(motion, body, rigs[tall ? "tall" : "mini"], "trying", { hands: set.hands }), time: engine.trying?.time ?? 0 };
    }
    // Asked for again and again as a slider moves: one at a time, and the latest wins.
    async function again() { if (busy) { more = true; return; } busy = true; try { do { more = false; await remake(); await new Promise(r => setTimeout(r)); } while (more && !closed); } catch (e) { say(e.message, "bad"); } finally { busy = false; } }
    async function accept() {
      giving = true;
      for (const b of d.el.querySelectorAll("footer button, header button")) b.disabled = true;
      try {
        while (busy) await new Promise(r => setTimeout(r, 30));
        if (still) {
          const clip = engine.trying.clip;
          engine.trying = null;
          if (S.give) S.give({ pose: S.posing.read(clip, o) }); else { S.posing.on = true; if (!S.posing.fromClip(clip, o)) throw new Error("Couldn't read a pose. Try a picture showing the whole body."); }
          d.close("done");
          return S.give ? undefined : toast(`${o.name} is holding the new pose.`, { tone: "good", ms: 2600 });
        }
        const title = name.trim() || "Move", blob = encode(motion, { name: title, hands: set.hands }), rec = await media.add(new File([blob], title, { type: blob.type }), "motion"), entry = await addMotion(rec);
        engine.trying = null;
        if (S.give) { S.give({ move: { id: rec.id, name: title } }); return void d.close("done"); }
        const at = doc.time;
        let sound = null, wav = null;
        if (sounds && set.sound && takes) { say("Extracting sound…"); const cut = await soundOf(src, from, to).catch(e => { console.warn(e); return null; }); if (cut) wav = await media.add(new File([cut.blob], `${title}.${cut.ext}`, { type: cut.blob.type }), "audio"); else toast("Couldn't extract sound from the video.", { tone: "bad" }); }
        if (takes) {
          const D = doc.project.settings.duration, label = "Move from a video";
          const clip = doc.group(label, () => {
            doc.project.media[rec.id] = { name: title, kind: "motion" };
            const made = actions.addMove("dance", entry.id, { o, t: at });
            if (wav) sound = actions.addSong({ media: wav.id, name: wav.name }, { t: at, label });
            return made;
          });
          if (clip && entry.seconds > clip.duration + 0.1 && at + entry.seconds > D) toast(`${title} is longer than the remaining scene.`, { ms: 9000, action: { label: "Extend scene", run: () => { const fit = (x, id) => { const c = x?.clips.find(c => c.id === id); if (c) c.duration = Math.min(entry.seconds, ...x.clips.filter(d => d !== c && !d.limb && d.start > c.start + 0.01).map(d => d.start - c.start)); return c; }, c = fit(doc.get(o.id), clip.id); if (!c) return; if (sound) fit(doc.project.objects.find(x => x.clips.some(d => d.id === sound.id)), sound.id); doc.touch(null); S.commands.sceneLength(Math.max(doc.scene.duration, c.start + c.duration)); } } });
        }
        S.browser.fill();
        if (takes) doc.select({ ids: [o.id], clips: o.clips.filter(c => c.ref === entry.id).slice(-1) });
        d.close("done");
        toast(takes ? `Added "${title}" to ${o.name} (${bytes(blob.size)}) and saved it to Dances.` : `Saved "${title}" to Dances.`, { tone: "good", ms: 5000 });
      } catch (e) { console.error(e); giving = false; for (const b of d.el.querySelectorAll("footer button, header button")) b.disabled = false; say(e.message, "bad"); }
    }

    // --- Filming ---
    function stopFilming() { clearInterval(film.count); if (recorder) { recorder.onstop = null; if (recorder.state === "recording") recorder.stop(); recorder = null; } stream?.getTracks().forEach(t => t.stop()); stream = null; video.srcObject = null; pane.classList.remove("mirror"); }
    let wanted = 0; // which time the camera's been asked for: only the last is used, and only if nothing else has happened since
    async function film() {
      const mine = ++wanted;
      let got;
      say("Starting camera…");
      try { got = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false }); }
      catch (e) { return mine === wanted && stage === "pick" ? say(e.name === "NotAllowedError" ? "Camera permission is needed to record." : "Couldn't start the camera.", "bad") : undefined; }
      if (closed || mine !== wanted || stage !== "pick") return got.getTracks().forEach(t => t.stop());
      stopFilming(); stream = got;
      stage = "film"; say(""); paint();
      pane.classList.add("mirror"); video.src = ""; video.srcObject = stream; video.play().catch(() => {});
    }
    function filmPage() {
      const big = h("b.cap-big"), rec = h("button.btn.primary", { type: "button", onclick: start }, icon("record", 16), "Record"), stop = h("button.btn.primary", { type: "button", hidden: true, onclick: () => recorder?.stop() }, "Stop");
      pane.querySelector(".cap-big")?.remove(); pane.append(big);
      function start() {
        let left = 5; rec.hidden = true;
        const count = () => { big.textContent = left || ""; if (left--) return; clearInterval(film.count);
          const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"].find(t => MediaRecorder.isTypeSupported(t)), parts = [], own = recorder = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 8e6 }), t0 = performance.now();
          own.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
          own.onstop = () => { clearInterval(film.count); big.remove(); const kind = own.mimeType || "video/webm"; if (!closed && parts.length) load(new File(parts, `Filmed ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }).replace(":", ".")}.${kind.includes("mp4") ? "mp4" : "webm"}`, { type: kind })); };
          own.start(500); stop.hidden = false;
          film.count = setInterval(() => { const s = (performance.now() - t0) / 1000; say(`Recording ${timecode(s, 30).slice(0, -3)}`); if (s >= MOST) own.stop(); }, 250);
        };
        count(); film.count = setInterval(count, 1000);
      }
      return h("div.btns.mid", rec, stop);
    }

    new ResizeObserver(size).observe(view);
    // Another video dropped on the window takes the first one's place, unless there's work here to lose. Nothing else gets past it.
    d.el.addEventListener("dragover", e => { e.preventDefault(); e.stopPropagation(); });
    d.el.addEventListener("drop", e => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer.files[0]; if (!f || !["pick", "set"].includes(stage) && !(still && stage === "done")) return void (f && stage === "done" && say("Save or cancel this move first.")); if (still) { if (/^image\//.test(f.type)) load(f); else say("That isn't a picture.", "bad"); } else if (/^video\//.test(f.type) || /\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name)) load(f); else say("That isn't a video.", "bad"); });
    // A picture can be pasted in too.
    d.el.addEventListener("paste", e => { const f = still && [...e.clipboardData?.files ?? []].find(f => /^image\//.test(f.type)); if (f && ["pick", "set", "done"].includes(stage)) { e.preventDefault(); load(f); } });
    paint();
    if (file) load(file);
    return d;
  }
  return { open: (file, opts = {}) => { open.cpu = !!opts.cpu; return open(file, opts); }, get up() { return up; } };
}

// The part of a video's sound that goes with the move, as a file of its own. Null if it has none.
export async function soundOf(file, from, to) {
  const mb = await import("../vendor/mediabunny.min.mjs?v=2"), { canSound } = await import("./export.js?v=6d17b703"), aac = await canSound("aac"), opus = !aac && await canSound("opus");
  const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
  if (!await input.getPrimaryAudioTrack()) return null;
  const output = new mb.Output({ format: aac ? new mb.Mp4OutputFormat({ fastStart: "in-memory" }) : opus ? new mb.OggOutputFormat() : new mb.WavOutputFormat(), target: new mb.BufferTarget() });
  const job = await mb.Conversion.init({ input, output, video: { discard: true }, audio: { codec: aac ? "aac" : opus ? "opus" : "pcm-s16", ...(aac || opus ? { bitrate: 160000 } : {}) }, trim: { start: from, end: to } });
  if (!job.isValid) return null;
  await job.execute();
  const [ext, type] = aac ? ["m4a", "audio/mp4"] : opus ? ["ogg", "audio/ogg"] : ["wav", "audio/wav"];
  return { blob: new Blob([output.target.buffer], { type }), ext };
}
