// Keeping everyone in shot when a picture's made narrower than the project (a vertical video of a wide scene).
// A camera's height of view stays the same in any shape, so the sides are what's lost. This works out how much wider it
// has to look so nobody who was in the picture is cut off: once for each stretch between cuts, so the view doesn't
// breathe in and out as they dance. Someone alone in the middle needs nothing, and stays as big as she was.
import { EPS, readModel, valueOf } from "./model.js?v=28ee42dd";
import { distance, heldAt, zoomed } from "./tracking.js?v=c3ee4e24";
import { clamp } from "./util.js?v=aacc31de";

const sub = (a, b) => a.map((n, i) => n - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const l = Math.hypot(...v) || 1; return v.map(n => n / l); };
export const wider = (fov, k) => k === 1 ? fov : 2 * Math.atan(Math.tan(fov * Math.PI / 360) * k) * 180 / Math.PI;

// heights: Map(tall outfit -> how tall she's built). -> { uma, p, high, wide } for everyone who's there at t
function people(s, t, heights) {
  return s.objects.filter(o => o.type === "uma" && !o.hidden && valueOf(o, "visible", t)).map(o => { const m = readModel(valueOf(o, "model", t)), k = valueOf(o, "size", t) * (m?.tall ? heights?.get(m.outfit) ?? 1 : 1); return { o, p: valueOf(o, "position", t), high: (m?.tall ? 1.72 : 1.15) * k, wide: (m?.tall ? 0.42 : 0.34) * k }; });
}
const liveAt = (s, t) => { const sc = s.objects.find(o => o.type === "scene"), id = sc && valueOf(sc, "camera", t); return s.objects.find(o => o.id === id && o.type === "camera") ?? s.objects.find(o => o.type === "camera"); };
// Near enough to engine.cameraState, without anything having to be loaded.
function stateAt(s, cam, t, cast) {
  const position = valueOf(cam, "position", t).slice(), target = valueOf(cam, "target", t).slice(), id = valueOf(cam, "follow", t), who = id && s.objects.find(o => o.id === id);
  let fov = valueOf(cam, "fov", t);
  if (who) {
    const part = valueOf(cam, "followPart", t), her = cast.find(c => c.o === who), base = valueOf(who, "position", t) ?? [0, 0, 0], at = [base[0], base[1] + (her ? her.high * ({ feet: 0, hips: 0.35, chest: 0.5, head: 0.86 }[part] ?? 0.5) : 0), base[2]], held = heldAt(at, valueOf(cam, "trackFrom", t), valueOf(cam, "trackAcross", t), valueOf(cam, "trackUp", t)), off = valueOf(cam, "aimOffset", t), ride = valueOf(cam, "followMode", t) === "ride";
    for (let i = 0; i < 3; i++) { target[i] = held[i] + off[i]; if (ride) position[i] += held[i]; }
    if (!ride && valueOf(cam, "trackSize", t)) fov = zoomed(fov, valueOf(cam, "trackFar", t), distance(position, at));
  }
  return { position, target, fov, roll: valueOf(cam, "roll", t) * Math.PI / 180 };
}
// How much wider `cam` has to look at t: 1 (as it is) up to `was / aspect` (as wide as the project's own picture).
function needAt(s, cam, t, was, aspect, heights) {
  const cast = people(s, t, heights), { position, target, fov, roll } = stateAt(s, cam, t, cast), f = unit(sub(target, position)), level = cross(f, [0, 1, 0]), flat = Math.hypot(...level) < 1e-6 ? [1, 0, 0] : unit(level), up = cross(flat, f), c0 = Math.cos(roll), s0 = Math.sin(roll), r = flat.map((n, i) => n * c0 - up[i] * s0), u = up.map((n, i) => n * c0 + flat[i] * s0), high = Math.tan(fov * Math.PI / 360), side = high * was;
  let need = 0;
  for (const c of cast) {
    let a = Infinity, b = -Infinity, lo = Infinity, hi = -Infinity;
    for (const y of [0, c.high]) for (const k of [-1, 1]) {
      const d = sub([c.p[0] + flat[0] * c.wide * k, c.p[1] + y, c.p[2] + flat[2] * c.wide * k], position), z = dot(d, f);
      if (z < 0.15) continue;
      const x = dot(d, r) / z, v = dot(d, u) / z;
      a = Math.min(a, x); b = Math.max(b, x); lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    if (a > b || a > side || b < -side || lo > high || hi < -high) continue; // not in the project's own picture either
    need = Math.max(need, Math.min(side, Math.max(-a, b) * 1.03));
  }
  return clamp(need / (high * aspect), 1, was / aspect);
}
// For an export: t -> how much wider, for one scene. was, aspect: the project's shape and the one it's to be.
export function widening(s, was, aspect, heights) {
  if (aspect >= was - 0.005) return () => 1;
  const D = s.duration, sc = s.objects.find(o => o.type === "scene"), cuts = [0, ...(sc?.tracks.camera ?? []).map(k => k.t).filter(t => t > EPS && t < D), D], spans = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1], cam = liveAt(s, a), n = Math.min(400, Math.max(2, Math.ceil((b - a) * 4)));
    let k = 1;
    if (cam) for (let j = 0; j <= n; j++) k = Math.max(k, needAt(s, cam, Math.min(a + (b - a) * j / n, b - 1e-3), was, aspect, heights));
    if (spans.at(-1)?.cam === cam) { spans.at(-1).b = b; spans.at(-1).k = Math.max(spans.at(-1).k, k); } else spans.push({ a, b, k, cam });
  }
  return t => (spans.findLast(x => x.a <= t + EPS) ?? spans[0])?.k ?? 1;
}
// For good: every camera's own view, when the project's shape is changed. Changes the scene it's given.
export function widenCameras(s, was, aspect, heights) {
  if (aspect >= was - 0.005) return;
  const D = s.duration, sc = s.objects.find(o => o.type === "scene");
  for (const cam of s.objects.filter(o => o.type === "camera")) {
    let k = 1, live = 0;
    const n = Math.min(600, Math.max(4, Math.ceil(D * 4)));
    for (let j = 0; j <= n; j++) { const t = Math.min(D * j / n, D - 1e-3); if (liveAt(s, t) === cam) { live++; k = Math.max(k, needAt(s, cam, t, was, aspect, heights)); } }
    if (!live) for (let j = 0; j <= n; j++) k = Math.max(k, needAt(s, cam, Math.min(D * j / n, D - 1e-3), was, aspect, heights)); // one that's not been cut to yet
    if (k === 1) continue;
    const to = v => Math.min(120, Math.round(wider(v, k) * 100) / 100);
    cam.props.fov = to(cam.props.fov ?? 30);
    for (const key of cam.tracks.fov ?? []) key.v = to(key.v);
  }
}
