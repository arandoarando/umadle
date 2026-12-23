// A camera's rotation, in degrees: [up or down, left or right, over onto its side]. It's kept as the point the camera
// looks at (`target`, or `aimOffset` while it follows something) and its `roll`, so that a camera circling somebody
// holds them in the middle between keyframes; this is what turns the two into a rotation, and back.
import { valueOf } from "./model.js?v=28ee42dd";
import { clamp, round } from "./util.js?v=aacc31de";

const DEG = Math.PI / 180;
export const nearest = (n, to) => n + 360 * Math.round((to - n) / 360); // the same turn, said closest to another
export function turnOf(position, target, was = 0) {
  const d = target.map((n, i) => n - position[i]), far = Math.hypot(...d) || 1, flat = Math.hypot(d[0], d[2]);
  return [Math.asin(clamp(d[1] / far, -1, 1)) / DEG, flat < 1e-6 ? was : nearest(Math.atan2(-d[0], -d[2]) / DEG, was)];
}
export function aimAt(position, [x, y], far) {
  const up = clamp(x, -89.9, 89.9) * DEG, a = y * DEG;
  return [position[0] - Math.sin(a) * Math.cos(up) * far, position[1] + Math.sin(up) * far, position[2] - Math.cos(a) * Math.cos(up) * far];
}
export const aimPath = s => s.anchor ? "aimOffset" : "target";

// Points a camera (`s`: its state now) at `target` and rolls it by `roll`; either may be null, to be left as it is.
// The two are one rotation to whoever's turning it, so once either has keyframes a change to the other has them too.
export function turnCamera(doc, o, s, target, roll) {
  const path = aimPath(s), t = doc.time;
  if (target) {
    if (o.tracks.roll?.length && !o.tracks[path]?.length) { const as = valueOf(o, path, t); for (const k of o.tracks.roll) doc.putKey(o, path, k.t, [...as], k.e); doc.putKey(o, path, t, [...as]); }
    doc.set(o.id, path, target.map((n, i) => round(s.anchor ? n - s.anchor[i] : n)));
  }
  if (roll === null) return;
  const was = valueOf(o, "roll", t), keys = o.tracks[path];
  roll = round(roll, 100);
  if (keys?.length && !o.tracks.roll?.length) {
    if (roll === was) return;
    for (const k of keys) doc.putKey(o, "roll", k.t, was, k.e);
    doc.putKey(o, "roll", t, roll);
    doc.touch(o.id);
  } else doc.set(o.id, "roll", roll);
}

// A big turn from the keyframe before to the one at the playhead goes round by way of a few more: between two points alone the
// camera would look straight past itself. `was`: the angles in the panel before it was turned; `to`: what they are now.
export function sweep(doc, o, was, to) {
  const T = o.tracks.target, t = doc.time, half = 0.5 / doc.project.settings.fps, i = T?.findIndex(k => Math.abs(k.t - t) <= half) ?? -1, k = T?.[i], prev = T?.[i - 1];
  if (!k || !prev) return;
  const at = t => valueOf(o, "position", t), far = Math.hypot(...k.v.map((n, j) => n - at(k.t)[j])), a = turnOf(at(prev.t), prev.v, was[1]), by = to[1] - a[1], n = Math.min(24, Math.ceil(Math.abs(by) / 45), Math.floor((k.t - prev.t) / half / 4));
  if (Math.abs(by) < 90 || n < 2) return;
  prev.e = "smooth"; delete prev.p;
  for (let j = 1; j < n; j++) { const u = prev.t + (k.t - prev.t) * j / n; doc.putKey(o, "target", u, aimAt(at(u), [a[0] + (to[0] - a[0]) * j / n, a[1] + by * j / n], far).map(x => round(x)), "smooth"); }
  doc.touch(o.id);
}
