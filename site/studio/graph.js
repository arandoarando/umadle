// The curves: every value that moves, drawn over the same time as the timeline. Keys drag up and down as well as
// along, and the handles beside a picked key shape how it leaves and arrives. A key's shape is the same
// `e` the timeline uses, so either view can finish what the other starts.
import { EASES, EPS, defMap, defsOf, ease, isStep, keyBefore, sample } from "./model.js?v=28ee42dd";
import { clamp, curveIcon, h, icon, iconButton, menu, perFrame, round } from "./util.js?v=aacc31de";

const AXES = [["X", "#e0464f"], ["Y", "#2f9e4c"], ["Z", "#3a7be0"]], INKS = ["#e0559a", "#f08a24", "#1fa39a", "#8a5cf0", "#d8a800", "#3a7be0", "#d0473f", "#4a9a3a"];
// The named shapes as handles, for when one's dragged into a shape of its own.
const HANDLES = { linear: [1 / 3, 1 / 3, 2 / 3, 2 / 3], ease: [0.65, 0, 0.35, 1], in: [0.5, 0, 0.9, 0.4], out: [0.1, 0.6, 0.5, 1], back: [0.3, 1.5, 0.6, 1], bounce: [0.3, 0.6, 0.5, 1], elastic: [0.2, 1.4, 0.5, 1], hold: [0.65, 0, 0.35, 1] };
const clampE = e => [round(clamp(e[0], 0, 1), 1e3), round(clamp(e[1], -3, 4), 1e3), round(clamp(e[2], 0, 1), 1e3), round(clamp(e[3], -3, 4), 1e3)];

export function createGraph({ root, doc, timeline, commands }) {
  const V = timeline.view, list = h("div.graph-list"), canvas = h("canvas", { tabIndex: 0, ariaLabel: "Curves" }), box = h("div.marquee", { hidden: true });
  const eases = EASES.map(([id, label]) => h("button.icon-btn", { type: "button", title: label, ariaLabel: label, data: { id }, onclick: () => { for (const k of doc.sel.keys) k.e = id; doc.touch(null); doc.commit("Change easing"); } }, curveIcon(x => ease(id, x))));
  const tools = h("div.graph-tools.pillbar", eases, h("span.sep"), iconButton("fit", "Fit curves in view", () => fit())), main = h("div.graph-main", canvas, box, tools), el = h("div.graph", { hidden: true }, list, main);
  root.append(el);
  let on = false, shown = new Set(), solo = "", lo = 0, hi = 1, W = 0, H = 0, C = {}, ratio = 1;

  // --- What there is to see: one channel per number (a place or a turn is three) ---
  function channels() {
    const out = [], pick = [...doc.sel.ids].map(doc.get).filter(Boolean), from = pick.some(o => moving(o).length) ? pick : (doc.project?.objects ?? []).filter(o => moving(o).length);
    let n = 0;
    for (const o of from) for (const d of moving(o)) {
      if (d.type === "vec3") AXES.forEach(([axis, color], c) => out.push({ id: `${o.id}|${d.path}|${c}`, o, d, c, color, label: `${d.curve ?? d.label} ${axis}` }));
      else out.push({ id: `${o.id}|${d.path}`, o, d, c: null, color: INKS[n++ % INKS.length], label: d.label });
    }
    return out;
  }
  const moving = o => defsOf[o.type].filter(d => !isStep(d) && d.type !== "color" && o.tracks[d.path]?.length);
  const visible = () => channels().filter(x => shown.has(x.id));
  const part = (x, v) => x.c === null ? v : v[x.c], at = (x, t) => part(x, sample(x.o.tracks[x.d.path], x.d, t));
  function choose() { // a new selection starts with its first property's curves
    const all = channels(), now = all.map(x => `${x.o.id}|${x.d.path}`).join();
    if (now === solo) return;
    solo = now;
    if (all.some(x => shown.has(x.id))) return;
    const first = all.find(x => doc.sel.keys.size && x.o.tracks[x.d.path].some(k => doc.sel.keys.has(k))) ?? all[0];
    shown = new Set(first ? all.filter(x => x.o === first.o && x.d === first.d).map(x => x.id) : []);
    fit(false);
  }
  function drawList() {
    const all = channels(), parts = [];
    let who = null;
    for (const x of all) {
      if (x.o !== who) { who = x.o; parts.push(h("b", x.o.name)); }
      parts.push(h("button", { type: "button", "aria-pressed": String(shown.has(x.id)), title: "Shift-click to show multiple curves", style: { "--c": x.color }, onclick: e => { if (e.shiftKey || e.ctrlKey || e.metaKey) { if (!shown.delete(x.id)) shown.add(x.id); } else { const own = all.filter(y => y.o === x.o && y.d === x.d).map(y => y.id); shown = shown.size === 1 && shown.has(x.id) ? new Set(own) : new Set([x.id]); } fit(); drawList(); } }, h("i"), h("span", x.label)));
    }
    if (!all.length) parts.push(h("p.empty", "No keyframes yet. Click a diamond to animate a property."));
    list.replaceChildren(...parts);
  }

  // --- Drawing ---
  const X = V.X, T = V.T, Y = v => 14 + (hi - v) / (hi - lo) * (H - 28), VAL = y => hi - (y - 14) / (H - 28) * (hi - lo);
  function fit(all = true) {
    const list1 = visible(), [a, b] = [Math.max(0, T(0)), T(W || 600)];
    let min = Infinity, max = -Infinity;
    for (const x of list1) { const track = x.o.tracks[x.d.path], from = all ? a : track[0].t, to = all ? b : track.at(-1).t; for (let i = 0; i <= 120; i++) { const v = at(x, from + (to - from) * i / 120); min = Math.min(min, v); max = Math.max(max, v); } }
    if (!Number.isFinite(min)) [min, max] = [0, 1];
    const d = Math.max(max - min, Math.abs(max) * 0.02, 0.05), mid = (min + max) / 2;
    lo = mid - d * 0.64; hi = mid + d * 0.64;
    redraw();
  }
  function colours() { const s = getComputedStyle(root), v = n => s.getPropertyValue(n).trim(); C = { bg: v("--tl-bg"), line: v("--tl-line"), text: v("--text"), soft: v("--soft"), past: v("--tl-past"), select: v("--key-on"), accent: v("--accent"), bar: v("--tl-bar") }; }
  // The handles of a stretch between two keys, as [time, value] (null where there's nothing to shape).
  function handles(x, i) {
    const track = x.o.tracks[x.d.path], a = track[i], b = track[i + 1];
    if (!a || !b || a.p?.length || a.e === "hold") return null;
    const p = part(x, a.v), q = part(x, b.v), dt = b.t - a.t, e = shapeOf(x, i);
    return { a, b, p, q, dt, e, out: [a.t + e[0] * dt, p + e[1] * (q - p)], in: [a.t + e[2] * dt, p + e[3] * (q - p)] };
  }
  function shapeOf(x, i) {
    const track = x.o.tracks[x.d.path], a = track[i], b = track[i + 1];
    if (Array.isArray(a.e)) return a.e;
    if (a.e !== "smooth") return HANDLES[a.e] ?? HANDLES.ease;
    const get = k => part(x, k.v), slope = j => { const k = track[j - 1], n = track[j + 1]; return !k || !n ? 0 : (get(n) - get(k)) / (n.t - k.t); }, d = get(b) - get(a), dt = b.t - a.t;
    return Math.abs(d) < 1e-6 ? [1 / 3, 0, 2 / 3, 1] : [1 / 3, slope(i) * dt / 3 / d, 2 / 3, 1 - slope(i + 1) * dt / 3 / d];
  }
  function shapely() { // [{ x, i, end: "out" | "in", px, py, kx, ky }] for the picked keys
    const out = [];
    for (const x of visible()) x.o.tracks[x.d.path].forEach((k, i) => {
      if (!doc.sel.keys.has(k)) return;
      const o = handles(x, i), n = handles(x, i - 1), kx = X(k.t), ky = Y(part(x, k.v));
      if (o) out.push({ x, i, end: "out", px: X(o.out[0]), py: Y(o.out[1]), kx, ky });
      if (n) out.push({ x, i: i - 1, end: "in", px: X(n.in[0]), py: Y(n.in[1]), kx, ky });
    });
    return out;
  }
  function draw() {
    if (!on || !doc.project) return;
    W = main.clientWidth; H = main.clientHeight; ratio = Math.min(devicePixelRatio, 2);
    if (W < 10 || H < 10) return;
    if (canvas.width !== Math.round(W * ratio) || canvas.height !== Math.round(H * ratio)) { canvas.width = Math.round(W * ratio); canvas.height = Math.round(H * ratio); canvas.style.width = `${W}px`; canvas.style.height = `${H}px`; }
    const g = canvas.getContext("2d"), D = doc.project.settings.duration;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
    g.font = "500 10.5px system-ui, sans-serif"; g.textBaseline = "middle";
    const span = hi - lo, rough = span / Math.max(2, H / 38), mag = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 5, 10].map(n => n * mag).find(n => n >= rough);
    const lines = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) { const y = Math.round(Y(v)); g.fillStyle = Math.abs(v) < step / 1e3 ? C.bar : C.line; g.fillRect(0, y, W, 1); lines.push([v, y]); }
    g.fillStyle = C.past; if (X(D) < W) g.fillRect(X(D), 0, W - X(D), H);
    const list1 = visible();
    for (const x of list1) {
      const track = x.o.tracks[x.d.path], a = X(track[0].t), b = X(track.at(-1).t);
      g.strokeStyle = x.color; g.lineJoin = "round";
      const run = (from, to, dash) => { if (to <= from) return; g.setLineDash(dash); g.globalAlpha = dash.length ? 0.45 : 1; g.lineWidth = dash.length ? 1.5 : 2.2; g.beginPath(); for (let px = from; ; px = Math.min(to, px + 1.5)) { const y = Y(at(x, T(px))); if (px === from) g.moveTo(px, y); else g.lineTo(px, y); if (px >= to) break; } g.stroke(); };
      run(0, Math.min(W, a), [3, 4]); run(Math.max(0, a), Math.min(W, b), []); run(Math.max(0, b), W, [3, 4]);
      g.setLineDash([]); g.globalAlpha = 1;
    }
    for (const s of shapely()) { g.strokeStyle = C.soft; g.lineWidth = 1.2; g.beginPath(); g.moveTo(s.kx, s.ky); g.lineTo(s.px, s.py); g.stroke(); g.beginPath(); g.arc(s.px, s.py, 4.6, 0, 7); g.fillStyle = C.bg; g.fill(); g.strokeStyle = s.x.color; g.lineWidth = 2.2; g.stroke(); }
    for (const x of list1) for (const k of x.o.tracks[x.d.path]) {
      const px = X(k.t), py = Y(part(x, k.v)), sel = doc.sel.keys.has(k), r = sel ? 6.5 : 5.2;
      if (px < -9 || px > W + 9) continue;
      g.beginPath(); g.moveTo(px, py - r); g.lineTo(px + r, py); g.lineTo(px, py + r); g.lineTo(px - r, py); g.closePath();
      g.fillStyle = sel ? C.select : x.color; g.fill(); g.strokeStyle = C.bg; g.lineWidth = 1.6; g.stroke();
    }
    g.fillStyle = C.soft;
    for (const [v, y] of lines) g.fillText(String(round(v, 1e4)), 6, y - 7);
    for (const b of eases) { b.disabled = !doc.sel.keys.size; b.setAttribute("aria-pressed", String(doc.sel.keys.size > 0 && [...doc.sel.keys].every(k => k.e === b.dataset.id))); }
  }

  // --- Pointing ---
  const point = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function hitAt(px, py) {
    const s = shapely().find(s => Math.hypot(s.px - px, s.py - py) < 9);
    if (s) return { type: "handle", ...s };
    let best = null;
    for (const x of visible()) for (const k of x.o.tracks[x.d.path]) { const d = Math.hypot(X(k.t) - px, Y(part(x, k.v)) - py); if (d < 10 && (!best || d < best.d)) best = { type: "key", x, k, d }; }
    if (best) return best;
    for (const x of visible()) { const d = Math.abs(Y(at(x, T(px))) - py); if (d < 7 && (!best || d < best.d)) best = { type: "line", x, d }; }
    return best;
  }
  function dragging(e, move, up) {
    canvas.setPointerCapture(e.pointerId);
    const done = ev => { canvas.removeEventListener("pointermove", move); canvas.removeEventListener("pointerup", done); canvas.removeEventListener("pointercancel", done); V.unsnap(); up?.(ev); };
    canvas.addEventListener("pointermove", move); canvas.addEventListener("pointerup", done); canvas.addEventListener("pointercancel", done);
  }
  const pick = (x, k, more) => { doc.tagKey(k, x.o.id, x.d.path); if (!doc.sel.keys.has(k) || more) doc.select({ ids: doc.sel.ids.has(x.o.id) ? null : [x.o.id], keys: [k], add: more }); };
  canvas.addEventListener("pointerdown", e => {
    const [px, py] = point(e), more = e.shiftKey || e.ctrlKey || e.metaKey;
    canvas.focus({ preventScroll: true });
    if (e.button === 1) { e.preventDefault(); const l0 = V.left, from = [lo, hi]; return dragging(e, ev => { const [x, y] = point(ev), d = (y - py) / (H - 28) * (from[1] - from[0]); [lo, hi] = [from[0] + d, from[1] + d]; V.setLeft(l0 - (x - px) / V.pps); }); }
    if (e.button) return;
    const hit = hitAt(px, py);
    if (hit?.x.o.locked) return;
    if (hit?.type === "handle") return shape(e, hit);
    if (hit?.type === "key") { pick(hit.x, hit.k, more); return moveKeys(e, hit); }
    let moved = false;
    dragging(e, ev => {
      const [x, y] = point(ev);
      if (!moved && Math.hypot(x - px, y - py) < 5) return;
      moved = true;
      const l = Math.min(x, px), r = Math.max(x, px), t = Math.min(y, py), b = Math.max(y, py), keys = new Set();
      Object.assign(box.style, { left: `${l}px`, width: `${r - l}px`, top: `${t}px`, height: `${b - t}px` });
      box.hidden = false;
      for (const c of visible()) for (const k of c.o.tracks[c.d.path]) { const kx = X(k.t), ky = Y(part(c, k.v)); if (kx >= l && kx <= r && ky >= t && ky <= b) keys.add(doc.tagKey(k, c.o.id, c.d.path)); }
      doc.select({ keys: [...keys] });
    }, () => { box.hidden = true; if (moved) return; if (!more) doc.select({ keys: [] }); doc.setTime(timeline.frame(clamp(T(px), 0, doc.project.settings.duration))); });
  });
  function shape(e, { x, i, end }) {
    const track = x.o.tracks[x.d.path], a = track[i], b = track[i + 1], start = [...shapeOf(x, i)], p = part(x, a.v), q = part(x, b.v);
    let moved = false;
    dragging(e, ev => {
      const [px, py] = point(ev), n = [...start], u = (T(px) - a.t) / (b.t - a.t), v = Math.abs(q - p) > 1e-6 ? (VAL(py) - p) / (q - p) : null, j = end === "out" ? 0 : 2;
      n[j] = u; if (v !== null) n[j + 1] = ev.shiftKey ? (end === "out" ? 0 : 1) : v; // Shift: level
      a.e = clampE(n);
      moved = true;
      doc.touch(x.o.id);
    }, () => { if (moved) doc.commit("Shape curve"); });
  }
  function moveKeys(e, hit) {
    const x0 = T(point(e)[0]), y0 = VAL(point(e)[1]), seen = visible(), start = [];
    // Up and down moves the curve that was grabbed: the other two of a place or a turn share its keys, not its value.
    for (const c of seen) for (const k of c.o.tracks[c.d.path]) if (doc.sel.keys.has(k) && !c.o.locked) start.push({ c, k, t: k.t, v: part(c, k.v), up: c.id === hit.x.id });
    let moved = false, way = null;
    V.gather(doc.sel.keys);
    dragging(e, ev => {
      const [px, py] = point(ev);
      let dt = T(px) - x0, dv = VAL(py) - y0;
      if (!moved && Math.abs(dt) * V.pps < 4 && Math.abs(Y(y0) - py) < 4) return;
      moved = true;
      if (ev.shiftKey) { way ??= Math.abs(dt) * V.pps > Math.abs(Y(y0) - py) ? "t" : "v"; if (way === "t") dv = 0; else dt = 0; } else way = null;
      if (dt) { dt += V.snapBy(start.map(s => s.t + dt), ev.altKey); dt = Math.max(dt, -Math.min(...start.map(s => s.t))); }
      for (const s of start) {
        const { d } = s.c, v = round(clamp(s.v + dv, d.min ?? -1e6, d.max ?? 1e6), d.step >= 1 ? 10 : 1e3);
        s.k.t = round(timeline.frame(s.t + dt));
        if (!s.up) continue;
        if (s.c.c === null) s.k.v = d.whole ? Math.round(v) : v; else { s.k.v = [...s.k.v]; s.k.v[s.c.c] = v; }
      }
      timeline.tidy();
      doc.touch(null);
    }, () => { if (!moved) { if (doc.sel.keys.size > 1 && !(e.shiftKey || e.ctrlKey || e.metaKey)) doc.select({ keys: [hit.k] }); return; } timeline.dropDoubles(doc.sel.keys); doc.commit("Move keyframes"); });
  }
  canvas.addEventListener("pointermove", e => { if (e.buttons) return; const hit = hitAt(...point(e)); canvas.style.cursor = hit?.type === "handle" ? "grab" : hit?.type === "key" ? "move" : hit ? "copy" : ""; canvas.title = hit?.type === "line" ? `${hit.x.label}. Double-click to add a keyframe` : ""; });
  canvas.addEventListener("dblclick", e => {
    const [px, py] = point(e), hit = hitAt(px, py);
    if (hit?.type !== "line" || hit.x.o.locked) return;
    const t = timeline.frame(T(px)), { o, d } = hit.x, track = o.tracks[d.path], i = keyBefore(track, t), k = doc.putKey(o, d.path, t, structuredClone(sample(track, d, t)), track[Math.max(0, i)].e);
    doc.touch(o.id); doc.commit("Add keyframe"); pick(hit.x, k, false);
  });
  canvas.addEventListener("contextmenu", e => { e.preventDefault(); const hit = hitAt(...point(e)); if (hit?.type === "key") { pick(hit.x, hit.k, false); menu(timeline.keyMenu(), { x: e.clientX, y: e.clientY }); } });
  canvas.addEventListener("wheel", e => {
    e.preventDefault();
    const [px, py] = point(e);
    if (e.ctrlKey || e.metaKey) V.zoomAt(Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 30 ? 0.01 : 0.0022)), px);
    else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) V.setLeft(V.left + (e.deltaX || e.deltaY) / V.pps);
    else { const v = VAL(py), k = Math.exp(e.deltaY * 0.0016); lo = v - (v - lo) * k; hi = v + (hi - v) * k; redraw(); }
  }, { passive: false });

  const redraw = perFrame(draw), full = perFrame(() => { if (!on) return; choose(); drawList(); draw(); });
  doc.on("change", full); doc.on("select", full); doc.on("scene", () => { solo = ""; full(); });
  V.onMove(redraw);
  new ResizeObserver(redraw).observe(main);
  colours();
  return { get on() { return on; }, set on(v) { on = v; el.hidden = !v; if (v) { solo = ""; choose(); fit(false); full(); } doc.emit("tool"); }, fit: () => { if (on) fit(false); }, recolour() { colours(); redraw(); }, handles: shapely, hitAt };
}
