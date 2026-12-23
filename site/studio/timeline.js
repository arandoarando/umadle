// The timeline: a row per object with its clips (moves, songs) and keyframes, under a ruler with the song's
// beats, markers and the range that plays and exports. The rows are drawn on a canvas; the playhead is its own
// element on top, so playing doesn't redraw them.
import { EASES, EPS, FX_KEYS, LANES, PLATES, TYPES, defMap, defsOf, endOf, heard, isStep, keyBefore, lineOf, readModel, valueOf, showsVideo } from "./model.js?v=28ee42dd";
import { settings } from "./store.js?v=e3dfaa0a";
import { clamp, h, icon, iconButton, menu, perFrame, round, timecode } from "./util.js?v=aacc31de";
import { thumb } from "./library.js?v=04d8ef28";

const CLIP_ROW = 40, ROW = 28, SUB = 24, HOLD_ROW = 30, RULER = 30, EDGE = 7;

export function createTimeline({ root, doc, audio, engine, commands, labelOf, onDropAsset }) {
  const heads = h("div.tl-heads"), canvas = h("canvas.tl-canvas", { tabIndex: 0, ariaLabel: "Timeline" }), ruler = h("canvas.tl-ruler"), scroll = h("div.tl-scroll", heads, canvas);
  const needle = h("div.playhead", h("i")), snapLine = h("div.snapline", { hidden: true }), box = h("div.marquee", { hidden: true }), nav = h("div.tl-nav", h("div.tl-thumb", h("i.l"), h("i.r")));
  const corner = h("div.tl-corner"), body = h("div.tl-body", corner, ruler, scroll, h("div.tl-over", snapLine, box, needle), h("div.tl-navcorner"), nav);
  root.append(body);
  let left = 0, pps = 40, rows = [], C = {}, W = 0, HGT = 0;

  const D = () => doc.project?.settings.duration ?? 30, fps = () => doc.project?.settings.fps ?? 30, frame = t => Math.round(t * fps()) / fps();
  const X = t => (t - left) * pps, T = x => left + x / pps;

  // --- Rows ---
  const pathOrder = {};
  for (const type of Object.keys(TYPES)) pathOrder[type] = new Map(defsOf[type].map((d, i) => [d.path, i]));
  function layRows() {
    rows = [];
    let y = 0;
    for (const o of doc.project?.objects ?? []) {
      const hgt = TYPES[o.type].clips ? CLIP_ROW : ROW;
      rows.push({ o, y, h: hgt });
      y += hgt;
      if (!o.open) continue;
      for (const [limb, label] of LANES) if (o.clips.some(c => c.limb === limb)) { rows.push({ o, limb, label, sub: true, y, h: HOLD_ROW }); y += HOLD_ROW; }
      for (const path of Object.keys(o.tracks).filter(p => !defMap[o.type][p]?.quiet).sort((a, b) => pathOrder[o.type].get(a) - pathOrder[o.type].get(b))) { rows.push({ o, path, sub: true, def: defMap[o.type][path], y, h: SUB }); y += SUB; }
    }
    rows.total = y;
  }
  function drawHeads() {
    const dragging = heads.querySelector(".drag");
    if (dragging) return;
    // A row's only made again when what it shows has changed.
    const next = new Map(), list = rows.map(r => {
      const { o } = r, key = `${o.id}|${r.limb ?? ""}|${r.path ?? ""}`, was = made.get(key), look = r.sub ? `${o.plate}|${r.label ?? ""}` : [o.name, o.plate, r.h, doc.sel.ids.has(o.id), o.hidden, o.locked, o.open, rowsIn(o), o.type === "uma" && valueOf(o, "model", 0)].join("|");
      const it = was?.o === o && was.look === look ? was : { o, look, el: r.limb ? holdHead(r) : r.path ? subHead(r) : head(r) };
      next.set(key, it);
      return it.el;
    });
    made = next;
    if (list.length !== heads.children.length || list.some((el, i) => heads.children[i] !== el)) {
      // Made again, the button just pressed goes, and the browser would scroll to the top with it.
      const top = scroll.scrollTop, at = heads.contains(document.activeElement) && document.activeElement, row = at && [...heads.children].findIndex(r => r.contains(at)), nth = at && [...heads.children[row].querySelectorAll("button")].indexOf(at);
      heads.replaceChildren(...list);
      if (at && !at.isConnected) list[row]?.querySelectorAll("button")[nth]?.focus({ preventScroll: true });
      if (scroll.scrollTop !== top) scroll.scrollTop = top;
    }
    heads.style.minHeight = `${rows.total}px`;
    marks = rows.map((r, i) => r.path && [r, list[i].querySelector(".tl-mini.key")]).filter(Boolean);
  }
  let made = new Map(), marks = [];
  const rowsIn = o => Object.keys(o.tracks).filter(p => !defMap[o.type][p]?.quiet).length + o.clips.filter(c => c.limb).length;
  // An uma's icon is her own face, ringed in her row's colour, so two of the same are still told apart.
  function face(o) {
    const m = o.type === "uma" && readModel(valueOf(o, "model", 0));
    return m ? h("span.plate.face", h("img", { src: thumb("faces", m.outfit.split(" ")[0]), alt: "", draggable: false, onerror: e => e.target.replaceWith(icon("uma", 14)) })) : h("span.plate", icon(TYPES[o.type].icon, 13));
  }
  function head({ o, h: hgt }) {
    const p = PLATES[o.plate], n = rowsIn(o), on = doc.sel.ids.has(o.id);
    const el = h("div.tl-head", { class: `${on ? "on" : ""} ${o.hidden ? "off" : ""}`, style: { height: `${hgt}px`, "--plate": lineOf(o.plate), "--plate-ink": p.ink }, data: { id: o.id } },
      h("button.tl-caret", { type: "button", disabled: !n, "aria-expanded": String(!!o.open), ariaLabel: `Show ${o.name}'s keyframes`, onclick: e => { e.stopPropagation(); o.open = !o.open; doc.touch([]); } }, n ? icon("caret", 12) : ""),
      face(o), h("span.tl-name", { title: o.name }, o.name),
      h("button.tl-mini", { type: "button", class: o.hidden ? "set" : "", title: o.type === "audio" ? (o.hidden ? "Unmute" : "Mute") : o.hidden ? "Show" : "Hide", ariaLabel: `${o.type === "audio" ? (o.hidden ? "Unmute" : "Mute") : o.hidden ? "Show" : "Hide"} ${o.name}`, onclick: e => { e.stopPropagation(); o.hidden = !o.hidden; doc.touch(o.id); doc.commit(o.hidden ? "Hide" : "Show"); } }, icon(o.type === "audio" ? (o.hidden ? "mute" : "volume") : o.hidden ? "eyeOff" : "eye", 13)),
      h("button.tl-mini", { type: "button", class: o.locked ? "set" : "", title: o.locked ? "Unlock" : "Lock", ariaLabel: `${o.locked ? "Unlock" : "Lock"} ${o.name}`, onclick: e => { e.stopPropagation(); o.locked = !o.locked; doc.touch(o.id); doc.commit(o.locked ? "Lock" : "Unlock"); } }, icon(o.locked ? "lock" : "unlock", 13)));
    el.addEventListener("pointerdown", e => { if (e.button || e.target.closest("button")) return; doc.select({ ids: [o.id], add: e.shiftKey || e.ctrlKey || e.metaKey }); reorder(e, o, el); });
    el.addEventListener("dblclick", e => { if (!e.target.closest("button")) commands.run("rename"); });
    el.addEventListener("contextmenu", e => { e.preventDefault(); if (!doc.sel.ids.has(o.id)) doc.select({ ids: [o.id] }); menu(commands.objectMenu(o), { x: e.clientX, y: e.clientY }); });
    return el;
  }
  function holdHead({ o, limb, label }) {
    const falls = limb === "ragdoll";
    return h("div.tl-head.sub", { style: { height: `${HOLD_ROW}px`, "--plate": PLATES[o.plate].bg }, title: falls ? label : `${label} held in place` }, h("span.tl-name", { onclick: () => doc.select({ ids: [o.id], clips: o.clips.filter(c => c.limb === limb) }) }, label),
      h("button.tl-mini", { type: "button", title: falls ? "Add ragdoll clip" : "Hold from playhead", ariaLabel: falls ? "Add ragdoll clip" : `Hold ${label.toLowerCase()} from playhead`, onclick: () => commands.hold(limb, o) }, icon("plus", 12)));
  }
  function subHead({ o, path, def }) {
    const go = by => { const track = o.tracks[path], i = keyBefore(track, doc.time + (by < 0 ? -0.5 / fps() : 0)), k = track[by > 0 ? i + 1 : track[i]?.t < doc.time - EPS ? i : i - 1]; if (k) doc.setTime(k.t); };
    return h("div.tl-head.sub", { style: { height: `${SUB}px`, "--plate": PLATES[o.plate].bg }, title: def.label },
      h("span.tl-name", { onclick: () => doc.select({ ids: [o.id], keys: o.tracks[path] }) }, def.short ? def.label : def.label),
      h("button.tl-mini", { type: "button", title: "Previous keyframe", ariaLabel: "Previous keyframe", onclick: () => go(-1) }, icon("prev", 11)),
      h("button.tl-mini.key", { type: "button", title: "Add or remove keyframe", ariaLabel: "Add or remove keyframe at playhead", data: { path }, onclick: () => doc.toggleKey(o.id, path) }, icon("key", 12)),
      h("button.tl-mini", { type: "button", title: "Next keyframe", ariaLabel: "Next keyframe", onclick: () => go(1) }, icon("next", 11)));
  }
  function markKeys() { // the diamonds that say there's a key right here
    const near = 0.5 / fps();
    for (const [r, el] of marks) { const track = r.o.tracks[r.path], i = track ? keyBefore(track, doc.time + near) : -1; el.classList.toggle("set", i >= 0 && Math.abs(track[i].t - doc.time) <= near); }
  }
  // Dragging a row's name up or down reorders the scene list.
  function reorder(e, o, el) {
    const from = e.clientY;
    let to = null;
    const move = ev => {
      if (Math.abs(ev.clientY - from) < 6 && to === null) return;
      el.classList.add("drag");
      const y = ev.clientY - heads.getBoundingClientRect().top, objs = rows.filter(r => !r.sub);
      to = objs.findIndex(r => y < r.y + r.h / 2);
      if (to < 0) to = objs.length;
      heads.style.setProperty("--drop", `${to < objs.length ? objs[to].y : rows.total}px`);
      heads.classList.add("dropping");
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      heads.classList.remove("dropping"); el.classList.remove("drag");
      if (to === null) return;
      const list = doc.project.objects, i = list.indexOf(o), at = to > i ? to - 1 : to;
      if (at !== i) { list.splice(i, 1); list.splice(at, 0, o); doc.touch([]); doc.commit("Reorder"); } else redraw();
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  }

  // --- Drawing ---
  function colours() {
    const s = getComputedStyle(root), v = n => s.getPropertyValue(n).trim();
    C = { bg: v("--tl-bg"), alt: v("--tl-alt"), sub: v("--tl-sub"), line: v("--tl-line"), text: v("--text"), soft: v("--soft"), accent: v("--accent"), past: v("--tl-past"), beat: v("--tl-beat"), bar: v("--tl-bar"), key: v("--key"), select: v("--key-on"), clipInk: v("--clip-ink"), range: v("--tl-range") };
  }
  const fitCanvas = (c, w, hgt) => { const r = Math.min(devicePixelRatio, 2); if (c.width !== Math.round(w * r) || c.height !== Math.round(hgt * r)) { c.width = Math.round(w * r); c.height = Math.round(hgt * r); c.style.width = `${w}px`; c.style.height = `${hgt}px`; } const g = c.getContext("2d"); g.setTransform(r, 0, 0, r, 0, 0); return g; };
  const STEPS = [1 / 60, 1 / 30, 1 / 12, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  function draw() {
    if (!doc.project || !W) return;
    drawRuler();
    const g = fitCanvas(canvas, W, HGT), top = scroll.scrollTop, end = X(D()), objs = doc.project.objects;
    g.fillStyle = C.bg; g.fillRect(0, 0, W, HGT);
    let i = 0;
    for (const r of rows) {
      if (!r.sub) i++;
      const y = r.y - top;
      if (y > HGT || y + r.h < 0) continue;
      g.fillStyle = r.sub ? C.sub : i % 2 ? C.alt : C.bg;
      g.fillRect(0, y, W, r.h);
      if (doc.sel.ids.has(r.o.id) && !r.sub) { g.globalAlpha = 0.09; g.fillStyle = C.accent; g.fillRect(0, y, W, r.h); g.globalAlpha = 1; }
    }
    if (pps > 14) for (const b of audio.beatsBetween(left, T(W), 1500)) { // the song's beats, bars stronger
      if (!b.bar && pps < 34) continue;
      g.fillStyle = b.drop ? C.accent : b.bar ? C.bar : C.beat;
      g.fillRect(Math.round(X(b.t)), 0, 1, HGT);
    }
    g.fillStyle = C.past;
    g.fillRect(end, 0, Math.max(0, W - end), HGT);
    const R = doc.project.range;
    if (R) { g.fillStyle = C.past; g.fillRect(0, 0, Math.max(0, X(R[0])), HGT); g.fillRect(X(R[1]), 0, Math.max(0, end - X(R[1])), HGT); }
    for (const m of doc.project.markers) pole(g, X(m.t), 0, HGT, 0.35);
    g.font = "650 11.5px system-ui, sans-serif";
    g.textBaseline = "middle";
    for (const r of rows) {
      const y = r.y - top;
      if (y > HGT || y + r.h < 0) continue;
      g.globalAlpha = r.o.hidden ? 0.4 : 1;
      if (r.path) drawTrack(g, r, y);
      else if (r.limb) { for (const c of r.o.clips) if (c.limb === r.limb) drawClip(g, r.o, c, y, r.h); }
      else {
        if (TYPES[r.o.type].clips) {
          for (const c of r.o.clips) if (!c.limb) drawClip(g, r.o, c, y); else if (!r.o.open) { g.fillStyle = clipColour(r.o, c); g.fillRect(X(c.start), y + r.h - 4, c.duration * pps, 3); }
          if (!r.o.clips.some(c => !c.limb) && left === 0 && !r.o.hidden) { g.fillStyle = C.soft; g.globalAlpha = 0.75; g.fillText(r.o.type === "uma" ? "Drag a dance or emote here" : r.o.type === "jukebox" ? "Drag a song here" : showsVideo(r.o) ? "Drop a video here" : "Drag audio here", 12, y + r.h / 2, W - 24); g.globalAlpha = 1; }
        }
        drawSummary(g, r, y);
      }
      g.globalAlpha = 1;
      g.fillStyle = C.line; g.fillRect(0, y + r.h - 1, W, 1);
    }
    place();
  }
  // A furlong pole, red and white: a marker.
  function pole(g, x, y, hgt, alpha = 1) {
    if (x < -8 || x > W + 8) return;
    g.save(); g.globalAlpha *= alpha;
    for (let i = 0; i * 6 < hgt; i++) { g.fillStyle = i % 2 ? "#ffffff" : "#e23b3f"; g.fillRect(Math.round(x) - 1, y + i * 6, 2, Math.min(6, hgt - i * 6)); }
    g.restore();
  }
  let ruled = "";
  function drawRuler() {
    const P = doc.project, now = [left, pps, W, D(), fps(), P.range, JSON.stringify(P.markers), devicePixelRatio, C.soft, C.accent, C.text, C.range].join();
    if (now === ruled) return;
    ruled = now;
    const g = fitCanvas(ruler, W, RULER), step = STEPS.find(s => s * pps >= 74) ?? 600, minor = step / (step >= 1 ? (step % 5 === 0 ? 5 : 4) : step >= 0.25 ? 5 : 2);
    g.clearRect(0, 0, W, RULER);
    g.font = "500 10.5px system-ui, sans-serif"; g.textBaseline = "middle";
    for (let k = Math.max(0, Math.floor(left / minor)); k * minor <= T(W); k++) {
      const t = k * minor, x = Math.round(X(t)), big = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      g.fillStyle = C.soft; g.globalAlpha = big ? 0.8 : 0.35;
      g.fillRect(x, big ? RULER - 9 : RULER - 5, 1, big ? 9 : 5);
      if (big) { g.globalAlpha = t > D() + EPS ? 0.4 : 1; g.fillText(step < 1 ? timecode(t, fps()) : timecode(t, fps()).replace(/:\d\d$/, ""), x + 4, RULER - 11); }
    }
    g.globalAlpha = 1;
    const R = doc.project.range ?? [0, D()], a = X(R[0]), b = X(R[1]);
    g.fillStyle = doc.project.range ? C.accent : C.range;
    g.fillRect(a, 0, b - a, 4);
    if (doc.project.range) for (const x of [a - 1, b - 3]) g.fillRect(x, 0, 4, 12);
    for (const m of doc.project.markers) {
      const x = X(m.t);
      if (x < -160 || x > W + 4) continue;
      pole(g, x, 5, RULER - 5);
      g.beginPath(); g.arc(x, 8, 4.5, 0, 7); g.fillStyle = "#fff"; g.fill(); g.lineWidth = 2; g.strokeStyle = "#e23b3f"; g.stroke();
      if (m.name) { g.fillStyle = C.text; g.fillText(m.name, x + 8, 9, 140); }
    }
  }
  const clipColour = (o, c) => c.stride ? "#8fdf9f" : { pose: "#ff9ecb", emote: "#ffd45e", sound: "#7fe0cc", hold: "#cdb4ff", ragdoll: "#ffa9a0", video: "#ffb38a" }[c.kind] ?? "#8dbcff";
  function drawClip(g, o, c, y, row = CLIP_ROW) {
    const x = X(c.start), w = Math.max(3, c.duration * pps), hgt = row - 8, on = doc.sel.clips.has(c), colour = clipColour(o, c);
    if (x > W || x + w < 0) return;
    y += 3;
    g.save();
    g.beginPath(); g.roundRect(x + 0.5, y, w - 1, hgt, 9);
    g.fillStyle = colour; g.globalAlpha *= on ? 1 : 0.86; g.fill();
    g.clip();
    const a = Math.max(0, x), b = Math.min(W, x + w);
    if (heard(c)) wave(g, c, a, b, y, hgt);
    // Fades: where it blends in and out.
    g.fillStyle = "rgba(90,30,70,.2)";
    const fi = (heard(c) ? c.fadeIn : c.start <= EPS ? 0 : c.blendIn) * pps, fo = (heard(c) ? c.fadeOut : endOf(c) >= D() - EPS ? 0 : c.blendOut) * pps;
    if (fi > 2) { g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.min(w, fi), y); g.lineTo(x, y + hgt); g.fill(); }
    if (fo > 2) { g.beginPath(); g.moveTo(x + w, y); g.lineTo(x + w - Math.min(w, fo), y); g.lineTo(x + w, y + hgt); g.fill(); }
    if (c.keys) for (const k of c.keys) { const kx = X(c.start + k.t); diamond(g, kx, y + hgt - 8, 6, doc.sel.keys.has(k) ? C.select : "#fff", "rgba(40,20,40,.6)"); }
    g.globalAlpha = o.hidden ? 0.4 : 1;
    const pic = w > 74 ? picture(c) : null, lead = Math.max(x, 0) + (pic ? hgt + 3 : 8); // its picture, then its name
    if (pic) { g.save(); g.beginPath(); g.roundRect(Math.max(x, 0) + 3, y + 3, hgt - 6, hgt - 6, 7); g.clip(); g.fillStyle = "rgba(255,255,255,.6)"; g.fill(); const k = Math.max((hgt - 6) / pic.width, (hgt - 6) / pic.height); g.drawImage(pic, Math.max(x, 0) + 3 + (hgt - 6 - pic.width * k) / 2, y + 3 + (hgt - 6 - pic.height * k) / 2, pic.width * k, pic.height * k); g.restore(); }
    g.fillStyle = "rgba(48,22,42,.95)";
    const name = labelOf(c);
    if (b - a > 26) g.fillText(name, lead, y + (c.keys ? hgt / 2 - 7 : hgt / 2), Math.max(1, b - lead - 6));
    g.restore();
    if (on) { g.strokeStyle = C.accent; g.lineWidth = 2.5; g.beginPath(); g.roundRect(x + 1.2, y + 1.2, w - 2.4, hgt - 2.4, 8); g.stroke(); }
  }
  const pics = new Map(); // url -> image, once it's in
  function picture(c) {
    const url = commands.clipPicture(c);
    if (!url) return null;
    if (!pics.has(url)) { if (pics.size > 300) pics.clear(); pics.set(url, null); const img = new Image(); img.onload = () => { img.onload = null; pics.set(url, img); redraw(); }; img.src = url; }
    return pics.get(url);
  }
  function wave(g, c, a, b, y, hgt) {
    const s = audio.info(c);
    if (!s?.peaks) return;
    const n = s.peaks.length, dur = s.buffer.duration, mid = y + hgt / 2, k = c.speed ?? 1;
    g.fillStyle = "rgba(12,40,32,.42)";
    for (let x = a; x < b; x += 2) {
      let t = (T(x) - c.start) * k + c.offset;
      if (c.loop) t = ((t % dur) + dur) % dur; else if (t > dur) break;
      const v = s.peaks[Math.min(n - 1, Math.floor(t / dur * n))] * (hgt / 2 - 3);
      g.fillRect(x, mid - v, 1.4, v * 2);
    }
    if (c.loop && dur * pps > 20) { g.fillStyle = "rgba(12,40,32,.55)"; for (let i = Math.ceil(((T(a) - c.start) * k + c.offset) / dur); ; i++) { const x = X(c.start + (i * dur - c.offset) / k); if (x > b) break; if (x > a + 2) g.fillRect(x, y, 1, hgt); } }
  }
  function diamond(g, x, y, r, fill, line) { g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath(); g.fillStyle = fill; g.fill(); if (line) { g.strokeStyle = line; g.lineWidth = 1; g.stroke(); } }
  // A closed object's keys, all on its own row.
  function summary(o) { const at = new Map(); if (!o.open) for (const track of Object.values(o.tracks)) for (const k of track) { const key = Math.round(k.t * 1000); (at.get(key) ?? at.set(key, { t: k.t, keys: [] }).get(key)).keys.push(k); } return [...at.values()]; }
  function drawSummary(g, r, y) {
    const cy = TYPES[r.o.type].clips ? y + r.h - 5 : y + r.h / 2;
    for (const s of summary(r.o)) { const x = X(s.t); if (x > -8 && x < W + 8) diamond(g, x, cy, TYPES[r.o.type].clips ? 3.6 : 5, s.keys.every(k => doc.sel.keys.has(k)) ? C.select : C.key, C.bg); }
  }
  function drawTrack(g, { o, path, def }, y) {
    const track = o.tracks[path] ?? [], cy = y + SUB / 2;
    if (isStep(def) && !def.event) track.forEach((k, i) => { // what it is until the next key
      const a = X(k.t), b = X(track[i + 1]?.t ?? D());
      if (b < 0 || a > W) return;
      const tint = def.of === "camera" ? lineOf(doc.get(k.v)?.plate) : k.v === false || k.v === "" ? "transparent" : C.key;
      g.globalAlpha *= 0.3; g.fillStyle = tint; g.beginPath(); g.roundRect(a + 1, y + 4, Math.max(1, b - a - 2), SUB - 9, 3); g.fill(); g.globalAlpha /= 0.3;
      const x = Math.max(a, 0) + 11, room = b - x - 6;
      if (room > 18) { g.fillStyle = C.text; g.fillText(valueText(o, def, k.v), x, cy, room); }
    });
    else for (let i = 0; i + 1 < track.length; i++) { // a line where it's moving
      const a = X(track[i].t), b = X(track[i + 1].t), same = JSON.stringify(track[i].v) === JSON.stringify(track[i + 1].v);
      if (b < 0 || a > W || def.event) continue;
      if (def.type === "color") { const grad = g.createLinearGradient(a, 0, b, 0); grad.addColorStop(0, track[i].v ?? "#888888"); grad.addColorStop(1, track[i + 1].v ?? "#888888"); g.fillStyle = grad; g.fillRect(a, cy - 3, b - a, 6); continue; }
      g.globalAlpha *= same || track[i].e === "hold" ? 0.25 : 0.75; g.fillStyle = C.key; g.fillRect(a, cy - 1, b - a, 2); g.globalAlpha = o.hidden ? 0.4 : 1;
    }
    for (const k of track) { const x = X(k.t); if (x > -8 && x < W + 8) diamond(g, x, cy, 5.5, doc.sel.keys.has(k) ? C.select : C.key, C.bg); }
  }
  const valueText = (o, def, v) => def.type === "bool" ? (v ? "On" : "Off") : def.type === "ref" ? commands.refLabel(def, v) : def.asset ? commands.assetLabel(def.asset, v) : Array.isArray(def.options) ? def.options.find(x => x[0] === v)?.[1] ?? v : String(v);

  // The needle, and scrolling along with it while it plays.
  function place(follow = false) {
    const x = X(doc.time);
    if (follow && (x > W - 30 || x < 0)) { left = clamp(doc.time - 0.08 * W / pps, 0, Math.max(0, D() + 2 - W / pps)); draw(); layNav(); return; }
    needle.hidden = x < -1 || x > W + 1;
    needle.style.transform = `translateX(${Math.round(x)}px)`;
  }

  // --- The bar underneath: drag it along, or its ends to zoom ---
  function layNav() {
    const all = Math.max(D() + 2, T(W)), w = nav.clientWidth, el = nav.firstChild;
    el.style.left = `${left / all * w}px`; el.style.width = `${Math.max(24, W / pps / all * w)}px`;
  }
  nav.addEventListener("pointerdown", e => {
    const all = Math.max(D() + 2, T(W)), w = nav.clientWidth, side = e.target.className, x0 = e.clientX, from = [left, left + W / pps];
    e.preventDefault();
    if (e.target === nav) { const c = (e.clientX - nav.getBoundingClientRect().left) / w * all; setLeft(c - W / pps / 2); return; }
    nav.setPointerCapture(e.pointerId);
    const move = ev => {
      const d = (ev.clientX - x0) / w * all;
      if (side === "l") { const a = clamp(from[0] + d, 0, from[1] - 0.3); setZoom(W / (from[1] - a), a); }
      else if (side === "r") setZoom(W / Math.max(0.3, from[1] + d - from[0]), from[0]);
      else setLeft(from[0] + d);
    };
    nav.addEventListener("pointermove", move);
    nav.addEventListener("pointerup", () => nav.removeEventListener("pointermove", move), { once: true });
  });
  function setLeft(t) { left = clamp(t, 0, Math.max(0, D() + 4 - W / pps)); redraw(); }
  function setZoom(k, at = null) { pps = clamp(k, 2, 1200); if (at !== null) left = Math.max(0, at); redraw(); }
  function zoomAt(k, x = X(doc.time)) { const t = T(x); pps = clamp(pps * k, 2, 1200); left = Math.max(0, t - x / pps); redraw(); }
  function fit() { const R = doc.project.range ?? [0, D()], pad = (R[1] - R[0]) * 0.02; pps = clamp((W - 10) / (R[1] - R[0] + pad), 2, 1200); left = Math.max(0, R[0] - (R[0] > 0 ? pad / 2 : 0)); redraw(); }

  // --- Finding what's under the pointer ---
  function hitAt(x, y) {
    y += scroll.scrollTop;
    const r = rows.find(r => y >= r.y && y < r.y + r.h);
    if (!r) return { type: "none" };
    const { o } = r, ry = y - r.y;
    if (r.path) { const k = o.tracks[r.path]?.filter(k => Math.abs(X(k.t) - x) < 8).sort((a, b) => Math.abs(X(a.t) - x) - Math.abs(X(b.t) - x))[0]; return k ? { type: "key", o, path: r.path, keys: [k], r } : { type: "row", o, r, path: r.path }; }
    const clipsRow = TYPES[o.type].clips;
    const s = !r.limb && summary(o).filter(s => Math.abs(X(s.t) - x) < 7).sort((a, b) => Math.abs(X(a.t) - x) - Math.abs(X(b.t) - x))[0];
    if (s && (!clipsRow || ry > r.h - 11)) return { type: "key", o, keys: s.keys, r };
    if (clipsRow) for (const c of [...o.clips].reverse()) {
      if ((c.limb ?? null) !== (r.limb ?? null)) continue;
      const a = X(c.start), b = X(endOf(c));
      if (x < a - 3 || x > b + 3) continue;
      const k = c.keys?.reduce((best, k) => { const d = Math.abs(X(c.start + k.t) - x); return d < 10 && (!best || d < best.d) ? { k, d } : best; }, null)?.k;
      if (k && ry > r.h / 2 - 5) return { type: "pose", o, clip: c, keys: [k], r };
      const edge = Math.min(EDGE, (b - a) / 3);
      return { type: "clip", o, clip: c, zone: x < a + edge ? "l" : x > b - edge ? "r" : "body", r };
    }
    return { type: "row", o, r };
  }

  // --- Snapping ---
  let points = [];
  function gather(skipKeys = new Set(), skipClips = new Set()) {
    const p = [0, D(), doc.time, ...doc.project.markers.map(m => m.t), ...(doc.project.range ?? [])];
    for (const o of doc.project.objects) { for (const c of o.clips) if (!skipClips.has(c)) p.push(c.start, endOf(c)); for (const track of Object.values(o.tracks)) for (const k of track) if (!skipKeys.has(k)) p.push(k.t); }
    if (pps > 14) for (const b of audio.beatsBetween(Math.max(0, left - 5), T(W) + 5)) if (b.bar || pps > 34) p.push(b.t);
    points = p;
  }
  // The nearest snapping place to any of `times`: how far to shift them (and a line to show it).
  function snapBy(times, off) {
    snapLine.hidden = true;
    if (!settings.snap !== !!off) return 0;
    let best = null;
    for (const t of times) for (const p of points) { const d = p - t; if (Math.abs(d) * pps < 8 && (best === null || Math.abs(d) < Math.abs(best.d))) best = { d, p }; }
    if (!best) return 0;
    snapLine.hidden = false;
    snapLine.style.transform = `translateX(${Math.round(X(best.p))}px)`;
    return best.d;
  }

  // --- Pressing and dragging ---
  const at = (e, el = canvas) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function dragging(e, el, move, up) {
    el.setPointerCapture(e.pointerId);
    let timer = 0, last = e;
    const edge = () => { const [x] = at(last); if (x < 12 && left > 0) { setLeft(left - 12 / pps); move(last); } else if (x > W - 12) { setLeft(left + 12 / pps); move(last); } };
    const m = ev => { last = ev; move(ev); };
    timer = setInterval(edge, 30);
    const done = ev => { clearInterval(timer); el.removeEventListener("pointermove", m); el.removeEventListener("pointerup", done); el.removeEventListener("pointercancel", done); snapLine.hidden = true; up?.(ev); };
    el.addEventListener("pointermove", m); el.addEventListener("pointerup", done); el.addEventListener("pointercancel", done);
  }
  function scrub(e, el) {
    gather();
    points = points.filter(p => p !== doc.time);
    const go = ev => { let t = T(at(ev, el)[0]); if (ev.shiftKey) t += snapBy([t]); doc.setTime(frame(clamp(t, 0, D()))); };
    commands.scrubbing?.(true);
    go(e);
    dragging(e, el, go, () => commands.scrubbing?.(false));
  }
  ruler.addEventListener("pointerdown", e => {
    if (e.button === 2) return;
    const [x, y] = at(e, ruler), R = doc.project.range, mark = doc.project.markers.find(m => Math.abs(X(m.t) - x) < 7);
    if (R && y < 13) for (const i of [0, 1]) if (Math.abs(X(R[i]) - x) < 8) { gather(); return dragging(e, ruler, ev => { let t = T(at(ev, ruler)[0]); t = frame(t + snapBy([t], ev.altKey)); const next = [...doc.project.range]; next[i] = clamp(t, i ? next[0] + 1 / fps() : 0, i ? D() : next[1] - 1 / fps()); doc.project.range = next; doc.touch([]); }, () => doc.commit("Set range")); }
    if (mark && y < 16) { let moved = false; gather(); return dragging(e, ruler, ev => { if (Math.abs(ev.clientX - e.clientX) > 3) moved = true; if (!moved) return; let t = T(at(ev, ruler)[0]); mark.t = clamp(frame(t + snapBy([t], ev.altKey)), 0, D()); doc.touch([]); }, () => { if (moved) doc.commit("Move marker"); else doc.setTime(mark.t); }); }
    scrub(e, ruler);
  });
  ruler.addEventListener("dblclick", e => { const [x] = at(e, ruler), m = doc.project.markers.find(m => Math.abs(X(m.t) - x) < 7); if (m) commands.renameMarker(m); });
  ruler.addEventListener("contextmenu", e => { e.preventDefault(); const [x] = at(e, ruler), t = clamp(frame(T(x)), 0, D()); menu(commands.rulerMenu(t, doc.project.markers.find(m => Math.abs(X(m.t) - x) < 7)), { x: e.clientX, y: e.clientY }); });

  // With Shift, everything between the last one that was clicked and this: keys along the same row, or clips.
  let anchor = null; // { o, path, limb, t, clip }
  const spot = hit => ({ o: hit.o.id, path: hit.path ?? null, limb: hit.r?.limb ?? null, clip: hit.type === "clip", t: hit.type === "clip" ? hit.clip.start : hit.type === "pose" ? hit.clip.start + hit.keys[0].t : hit.keys[0].t });
  function reachTo(hit) {
    const to = spot(hit), a = anchor;
    if (!a || a.o !== to.o || a.path !== to.path || a.clip !== to.clip || a.limb !== to.limb) return false;
    const { o } = hit, [from, end] = [Math.min(a.t, to.t) - EPS, Math.max(a.t, to.t) + EPS], within = t => t >= from && t <= end, keys = [], clips = [];
    if (to.clip) clips.push(...o.clips.filter(c => (c.limb ?? null) === to.limb && within(c.start)));
    else if (hit.type === "pose") for (const c of o.clips) for (const k of c.keys ?? []) { if (within(c.start + k.t)) { keys.push(k); if (!clips.includes(c)) clips.push(c); } }
    else for (const [path, track] of Object.entries(o.tracks)) if (!to.path || path === to.path) for (const k of track) if (within(k.t)) keys.push(doc.tagKey(k, o.id, path));
    doc.select({ ids: [o.id], keys, clips });
    return true;
  }
  canvas.addEventListener("pointerdown", e => {
    if (e.button === 1) { e.preventDefault(); const x0 = e.clientX, y0 = e.clientY, l0 = left, s0 = scroll.scrollTop; return dragging(e, canvas, ev => { left = clamp(l0 - (ev.clientX - x0) / pps, 0, D() + 4); scroll.scrollTop = s0 - (ev.clientY - y0); redraw(); }); }
    if (e.button) return;
    const [x, y] = at(e), hit = hitAt(x, y), more = e.shiftKey || e.ctrlKey || e.metaKey;
    if (hit.o?.locked && hit.type !== "row") return void doc.select({ ids: [hit.o.id], add: more });
    if (hit.keys || hit.type === "clip") { if (e.shiftKey && reachTo(hit)) return; if (!e.shiftKey) anchor = spot(hit); }
    if (hit.type === "key" || hit.type === "pose") {
      if (hit.type === "key") for (const k of hit.keys) doc.tagKey(k, hit.o.id, hit.path ?? Object.keys(hit.o.tracks).find(p => hit.o.tracks[p].includes(k)));
      const had = hit.keys.every(k => doc.sel.keys.has(k));
      if (!had) doc.select({ ids: [hit.o.id], keys: hit.keys, clips: hit.clip && !(more && doc.sel.clips.has(hit.clip)) ? [hit.clip] : null, add: more });
      return moveThings(e, hit, had && (e.ctrlKey || e.metaKey));
    }
    if (hit.type === "clip") {
      if (!doc.sel.clips.has(hit.clip) || more) doc.select({ ids: [hit.o.id], clips: [hit.clip], add: more });
      return hit.zone === "body" ? moveThings(e, hit) : trim(e, hit);
    }
    // Empty: a drag draws a box round things, a click puts the playhead there.
    const y0 = y + scroll.scrollTop, t0 = T(x);
    let moved = false;
    dragging(e, canvas, ev => {
      const [cx, cy] = at(ev);
      if (!moved && Math.hypot(cx - x, cy - y) < 5) return;
      moved = true;
      const a = Math.min(X(t0), cx), b = Math.max(X(t0), cx), ya = Math.min(y0, cy + scroll.scrollTop), yb = Math.max(y0, cy + scroll.scrollTop);
      Object.assign(box.style, { left: `${a}px`, width: `${b - a}px`, top: `${RULER + ya - scroll.scrollTop}px`, height: `${yb - ya}px` });
      box.hidden = false;
      const keys = [], clips = [], ids = new Set();
      for (const r of rows) {
        if (r.y + r.h < ya || r.y > yb || r.o.locked) continue;
        const within = t => X(t) >= a && X(t) <= b;
        if (r.path) for (const k of r.o.tracks[r.path]) { if (within(k.t)) { keys.push(doc.tagKey(k, r.o.id, r.path)); ids.add(r.o.id); } }
        else if (r.limb) { for (const c of r.o.clips) if (c.limb === r.limb && X(endOf(c)) >= a && X(c.start) <= b) { clips.push(c); ids.add(r.o.id); } }
        else { for (const c of r.o.clips) if (!c.limb && X(endOf(c)) >= a && X(c.start) <= b) { clips.push(c); ids.add(r.o.id); } for (const s of summary(r.o)) if (within(s.t)) { for (const k of s.keys) keys.push(doc.tagKey(k, r.o.id, Object.keys(r.o.tracks).find(p => r.o.tracks[p].includes(k)))); ids.add(r.o.id); } }
      }
      doc.select({ ids: [...ids], keys, clips });
    }, () => {
      box.hidden = true;
      if (moved) return;
      if (hit.o) doc.select({ ids: [hit.o.id], add: more, clips: more ? null : [] }); else doc.clearSelection();
      doc.setTime(frame(clamp(t0, 0, D())));
    });
  });
  function moveThings(e, hit, off = false) { // off: a press on what's selected already takes it out, if it's not dragged
    let keys = doc.sel.keys, clips = doc.sel.clips, copied = false, moved = false;
    const poseOwner = k => { for (const o of doc.project.objects) for (const c of o.clips) if (c.keys?.includes(k)) return c; return null; };
    const start = new Map(), begin = () => {
      start.clear();
      for (const k of keys) { const c = poseOwner(k); if (!c || !clips.has(c) || hit.type === "pose") start.set(k, [k.t, c]); }
      if (hit.type !== "pose") for (const c of clips) if (!doc.ownerOf(c)?.locked) { start.set(c, [c.start, null]); if (c.stride) for (const k of commands.walkKeys(c)) start.set(k, [k.t, null]); }
      gather(keys, clips);
    };
    begin();
    const x0 = T(at(e)[0]);
    dragging(e, canvas, ev => {
      const raw = T(at(ev)[0]) - x0;
      if (!moved && Math.abs(raw) * pps < 4) return;
      if (!moved && ev.altKey && !copied) { copied = true; commands.copyInPlace(); keys = doc.sel.keys; clips = doc.sel.clips; begin(); }
      moved = true;
      let min = Infinity;
      const times = [];
      for (const [x, [t, c]] of start) { const s = c ? c.start + t : t; min = Math.min(min, c ? t : s); times.push(s); if (x.duration) times.push(s + x.duration); }
      let d = Math.max(raw, -min);
      d += snapBy(times.map(t => t + d), ev.altKey && !copied);
      d = Math.max(d, -min);
      for (const [x, [t, c]] of start) if (x.duration !== undefined) x.start = round(Math.max(0, frame(t + d))); else x.t = round(c ? clamp(frame(c.start + t + d) - c.start, 0, c.duration) : Math.max(0, frame(t + d)));
      tidy();
      doc.touch(null);
    }, () => {
      if (!moved && off) { for (const k of hit.keys) doc.sel.keys.delete(k); return void doc.emit("select"); }
      if (!moved) { if (!(e.shiftKey || e.ctrlKey || e.metaKey) && hit.keys?.length === 1 && doc.sel.keys.size > 1) doc.select({ ids: [hit.o.id], keys: hit.keys }); if (hit.type === "pose" && commands.C.pose.checked()) doc.setTime(hit.clip.start + hit.keys[0].t); return; }
      dropDoubles(keys);
      doc.commit(copied ? "Copy" : keys.size && !clips.size ? "Move keyframes" : "Move clips");
    });
  }
  // Keys stay in time order while they're dragged past each other.
  function tidy() { for (const o of doc.project.objects) { for (const track of Object.values(o.tracks)) track.sort((a, b) => a.t - b.t); for (const c of o.clips) c.keys?.sort((a, b) => a.t - b.t); o.clips.sort((a, b) => a.start - b.start); } }
  function dropDoubles(keep) { // a key put down on another takes its place
    const clean = list => list.filter(k => keep.has(k) || !list.some(x => x !== k && keep.has(x) && Math.abs(x.t - k.t) < 0.5 / fps()));
    for (const o of doc.project.objects) { for (const p of Object.keys(o.tracks)) { o.tracks[p] = clean(o.tracks[p]); for (const k of o.tracks[p]) if (keep.has(k)) doc.tagKey(k, o.id, p); } for (const c of o.clips) if (c.keys) c.keys = clean(c.keys); }
  }
  function trim(e, { clip: c, zone }) {
    const from = { start: c.start, duration: c.duration, offset: c.offset, keys: c.keys?.map(k => k.t), path: c.stride ? commands.walkKeys(c).map(k => [k, k.t]) : [] }, x0 = T(at(e)[0]), min = 2 / fps();
    let moved = false;
    gather(new Set(), new Set([c]));
    dragging(e, canvas, ev => {
      let d = T(at(ev)[0]) - x0;
      if (!moved && Math.abs(d) * pps < 3) return;
      moved = true;
      if (zone === "r") { let end = from.start + from.duration + d; end = frame(end + snapBy([end], ev.altKey)); c.duration = round(Math.max(min, end - from.start)); }
      else {
        let s = from.start + d; s = frame(s + snapBy([s], ev.altKey)); s = clamp(s, 0, from.start + from.duration - min);
        if (heard(c) && !c.loop) s = Math.max(s, from.start - from.offset / (c.speed ?? 1));
        const by = s - from.start;
        c.start = round(s); c.duration = round(from.duration - by);
        if (c.stride || c.limb) ; else if (c.keys) c.keys.forEach((k, i) => { k.t = round(Math.max(0, from.keys[i] - by)); });
        else { c.offset = round(from.offset + by * (c.speed ?? 1)); if (heard(c) && c.loop && c.offset < 0) { const s = audio.info(c); if (s) c.offset += s.buffer.duration * Math.ceil(-c.offset / s.buffer.duration); } else if (c.offset < 0 && c.kind === "emote") c.offset = 0; }
      }
      for (const [k, t] of from.path) k.t = round(c.start + (t - from.start) / from.duration * c.duration); // a walk's path goes faster or slower with it
      doc.touch(null);
    }, () => { if (moved) doc.commit("Trim clip"); });
  }
  canvas.addEventListener("pointermove", e => {
    if (e.buttons) return;
    const hit = hitAt(...at(e));
    canvas.style.cursor = hit.type === "clip" ? (hit.zone === "body" ? "grab" : "ew-resize") : hit.type === "key" || hit.type === "pose" ? "pointer" : "";
    canvas.title = hit.type === "clip" ? `${labelOf(hit.clip)} (${timecode(hit.clip.start, fps())} to ${timecode(endOf(hit.clip), fps())})` : "";
  });
  canvas.addEventListener("dblclick", e => { const hit = hitAt(...at(e)); if (hit.r?.limb && hit.type === "row") { doc.setTime(frame(T(at(e)[0]))); commands.hold(hit.r.limb, hit.o); } else if (hit.type === "row") commands.addAt?.(hit.o, hit.path, frame(T(at(e)[0]))); else if (hit.type === "clip" && hit.clip.keys === undefined && !hit.clip.limb) commands.replaceClip?.(hit.clip); });
  canvas.addEventListener("contextmenu", e => {
    e.preventDefault();
    const [x, y] = at(e), hit = hitAt(x, y), t = clamp(frame(T(x)), 0, D());
    if (hit.keys && !hit.keys.every(k => doc.sel.keys.has(k))) { if (hit.type === "key") for (const k of hit.keys) doc.tagKey(k, hit.o.id, hit.path ?? Object.keys(hit.o.tracks).find(p => hit.o.tracks[p].includes(k))); doc.select({ ids: [hit.o.id], keys: hit.keys }); }
    else if (hit.type === "clip" && !doc.sel.clips.has(hit.clip)) doc.select({ ids: [hit.o.id], clips: [hit.clip] });
    menu(hit.keys ? keyMenu() : hit.type === "clip" ? commands.clipMenu(hit.clip, t) : commands.rowMenu(hit.o ?? null, t), { x: e.clientX, y: e.clientY });
  });
  function keyMenu() {
    const keys = [...doc.sel.keys], e = keys.every(k => k.e === keys[0].e) ? keys[0].e : null;
    return [{ heading: "Easing" }, ...EASES.map(([id, label]) => ({ label, tip: `easing.${id}`, checked: e === id, run: () => { for (const k of doc.sel.keys) k.e = id; doc.touch(null); doc.commit("Change easing"); } })), "-",
      { label: "Copy", key: "Ctrl C", run: () => commands.run("copy") }, { label: "Go to keyframe", run: () => { const k = keys[0], c = doc.project.objects.flatMap(o => o.clips).find(c => c.keys?.includes(k)); doc.setTime((c?.start ?? 0) + k.t); } }, { label: "Delete", key: "Del", danger: true, run: () => commands.run("delete") }];
  }
  function wheel(e) {
    const [x] = at(e);
    if (e.ctrlKey || e.metaKey || e.altKey) { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 30 ? 0.01 : 0.0022)), x); }
    else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { e.preventDefault(); setLeft(left + (e.deltaX || e.deltaY) / pps); }
  }
  canvas.addEventListener("wheel", wheel, { passive: false });
  ruler.addEventListener("wheel", e => { e.preventDefault(); if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) setLeft(left + (e.deltaX || e.deltaY) / pps); else zoomAt(Math.exp(-e.deltaY * 0.0022), at(e, ruler)[0]); }, { passive: false });
  // Dances, emotes, songs and poses dragged in from the library.
  canvas.addEventListener("dragover", e => { if (!onDropAsset.accepts(e)) return; e.preventDefault(); gather(); let t = T(at(e)[0]); t += snapBy([t]); snapLine.hidden = false; snapLine.style.transform = `translateX(${Math.round(X(t))}px)`; });
  canvas.addEventListener("dragleave", () => { snapLine.hidden = true; });
  canvas.addEventListener("drop", e => { if (!onDropAsset.accepts(e)) return; e.preventDefault(); snapLine.hidden = true; const [x, y] = at(e); let t = T(x); gather(); t += snapBy([t]); snapLine.hidden = true; onDropAsset.drop(e, { t: clamp(frame(t), 0, D() - 0.1), o: hitAt(x, y).o ?? null }); });

  const movers = [], views = new Map(); // scene id -> how it was zoomed
  const full = perFrame(() => { layRows(); drawHeads(); markKeys(); draw(); layNav(); for (const f of movers) f(); });
  const redraw = perFrame(() => { draw(); layNav(); for (const f of movers) f(); });
  scroll.addEventListener("scroll", redraw);
  new ResizeObserver(() => { W = ruler.clientWidth || ruler.parentElement.clientWidth - heads.offsetWidth; const r = scroll.getBoundingClientRect(); W = Math.max(50, r.width - heads.offsetWidth - (scroll.offsetWidth - scroll.clientWidth)); HGT = Math.max(20, scroll.clientHeight); body.style.setProperty("--heads", `${heads.offsetWidth}px`); redraw(); }).observe(scroll);
  doc.on("change", full);
  doc.on("select", full);
  doc.on("time", () => { place(audio.playing); markKeys(); });
  doc.on("open", () => { left = 0; views.clear(); scened = doc.project.scene; requestAnimationFrame(() => requestAnimationFrame(fit)); });
  let scened = null;
  doc.on("scene", () => { const id = doc.project.scene; if (id === scened) return; views.set(scened, [left, pps]); scened = id; const v = views.get(id); if (v) [left, pps] = v; else fit(); });
  colours();
  const view = { X, T, get left() { return left; }, get pps() { return pps; }, setLeft, zoomAt, gather, snapBy, unsnap() { snapLine.hidden = true; }, onMove(f) { movers.push(f); } };
  return { view, face, tidy, dropDoubles, keyMenu, redraw: full, fit, zoomAt, recolour() { colours(); full(); }, get pps() { return pps; }, frame, reveal(id) { const r = rows.find(r => r.o.id === id && !r.path); if (r && (r.y < scroll.scrollTop || r.y + r.h > scroll.scrollTop + HGT)) scroll.scrollTo({ top: r.y - 20, behavior: "smooth" }); } };
}
