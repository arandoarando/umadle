// Walking: how far she's come along the path her position keys make, which way that's heading, and how fast an
// emote's feet cover the ground, so her steps can keep to it. All worked out from the project, so any moment
// gives the same step whether it's played, scrubbed to or exported.
import * as THREE from "three";
import { endOf, valueOf } from "./model.js?v=28ee42dd";
import { clamp, mod, smooth01 } from "./util.js?v=aacc31de";

const HZ = 60, TURN = 0.4; // seconds she takes to turn onto the path, and back

// Ground covered since the clip began, sampled once per edit: clip -> { rev, far }.
const tables = new WeakMap();
export function walked(o, c, t, rev = 0) {
  let T = tables.get(c);
  if (!T || T.rev !== rev || T.start !== c.start || T.duration !== c.duration) {
    const n = Math.min(60000, Math.ceil(c.duration * HZ) + 1), far = new Float32Array(n);
    let was = valueOf(o, "position", c.start);
    for (let i = 1; i < n; i++) { const p = valueOf(o, "position", c.start + i / HZ); far[i] = far[i - 1] + Math.hypot(p[0] - was[0], p[2] - was[2]); was = p; }
    tables.set(c, T = { rev, start: c.start, duration: c.duration, far });
  }
  const at = s => { const x = clamp((s - c.start) * HZ, 0, T.far.length - 1), i = Math.min(T.far.length - 2, Math.floor(x)); return i < 0 ? 0 : T.far[i] + (T.far[i + 1] - T.far[i]) * (x - i); };
  const a = Math.max(c.start, t - 0.05), b = Math.min(endOf(c), t + 0.05);
  return { far: at(t), speed: (at(b) - at(a)) / Math.max(1e-3, b - a) };
}

// Which way she's moving at t, in degrees: from where she was a moment before to a moment after, inside [a, b].
// Standing still, it's the way she was last going (or will first go).
function headingAt(o, t, a, b) {
  const way = (s, r = 0.09) => { const p = valueOf(o, "position", Math.max(a, s - r)), q = valueOf(o, "position", Math.min(b, s + r)), x = q[0] - p[0], z = q[2] - p[2]; return Math.hypot(x, z) > 2e-3 ? Math.atan2(x, z) * 180 / Math.PI : null; };
  const here = way(t);
  if (here !== null) return here;
  for (let d = 0.1; d < b - a; d += 0.1) { const h = t - d >= a ? way(t - d) : null; if (h !== null) return h; }
  for (let d = 0.1; d < b - a; d += 0.1) { const h = t + d <= b ? way(t + d) : null; if (h !== null) return h; }
  return null;
}
const swing = (from, to, k) => from + (((to - from) % 360 + 540) % 360 - 180) * k;
// Her turn at t, once any walk she's on (or has been on) has had its say.
export function turnedYaw(o, t, base) {
  let yaw = base;
  for (const c of o.clips) {
    if (!c.face || c.start > t) continue;
    const end = endOf(c), h = headingAt(o, Math.min(t, end), c.start, end);
    if (h === null) continue;
    yaw = swing(yaw, h, smooth01((t - c.start) / Math.min(TURN, c.duration / 2)));
    if (c.turnBack && t > end) yaw = swing(yaw, base, smooth01((t - end) / TURN));
  }
  return yaw;
}

// A walk that's animated on the spot: { pace, the metres a second her feet would cover (how fast the planted one slides
// back), and gait, where each foot's toes are through a loop and when they're on the floor }.
const FEET = ["Ankle_L", "Toe_L", "Ankle_R", "Toe_R"], v = new THREE.Vector3();
export function strideOf(rig, clip, body) {
  const N = 72, dt = clip.duration / N, nodes = FEET.map(n => rig.nodes.get(n)).filter(Boolean), rows = [];
  if (!nodes.length) return { pace: 0.5, gait: null };
  for (let i = 0; i < N; i++) {
    rig.pose([{ clip, time: i * dt, w: 1 }]);
    body.updateMatrixWorld(true);
    rows.push(nodes.map(n => { body.worldToLocal(v.setFromMatrixPosition(n.matrixWorld)); return [v.y, v.z, v.x]; }));
  }
  // The lowest point is the one on the floor. Of its speeds, the middle one by distance slides least for each metre walked.
  const back = rows.map((a, i) => { const b = rows[(i + 1) % N]; let low = 0; a.forEach((p, k) => { if (p[0] < a[low][0]) low = k; }); return (a[low][1] - b[low][1]) / dt; }).filter(x => x > 0).sort((a, b) => a - b);
  let left = back.reduce((s, x) => s + x, 0) / 2;
  const pace = back.find(x => (left -= x) <= 0) ?? 0;
  if (!(pace > 0.03)) return { pace: 0.5, gait: null };
  const gait = ["Ankle_L", "Ankle_R"].map(limb => { // (a mini has no toes: her ankle does)
    const at = [`Toe${limb.slice(-2)}`, limb].map(name => nodes.findIndex(n => n.name === name)).find(i => i >= 0), toe = rows.map(r => r[at ?? 0]), low = Math.min(...toe.map(p => p[0])), high = Math.max(...toe.map(p => p[0]));
    const down = toe.map((p, i) => { const speed = (toe[(i + N - 1) % N][1] - toe[(i + 1) % N][1]) / (2 * dt); return p[0] < low + (high - low) * 0.3 && speed > pace * 0.35; });
    const runs = []; // [first sample, how many] each time it's down
    for (let i = 0; i < N; i++) if (down[i] && !down[(i + N - 1) % N]) { let n = 1; while (n < N && down[(i + n) % N]) n++; if (n > N * 0.12) runs.push([i, n]); }
    return { limb, toe, runs };
  });
  return { pace, gait, span: clip.duration, N };
}
// How far each planted foot should be shifted to stay where it was set down: [{ limb, by, w }]. placeAt(t) is where she
// stands and faces, size how big she is, pace in the world.
export function plantsOf({ o, c, stride: { gait, span, N }, t, rev, pace, size, placeAt }) {
  const out = [], step = walked(o, c, t, rev), here = step.far / pace + c.offset, i = mod(here, span) / span * N, w = smooth01(step.speed / (pace * 0.2)), total = walked(o, c, endOf(c), rev).far;
  if (w <= 0) return out;
  const spot = (toe, at) => { const a = Math.floor(at), k = at - a, p = toe[mod(a, N)], q = toe[mod(a + 1, N)]; return [p[2] + (q[2] - p[2]) * k, p[1] + (q[1] - p[1]) * k]; };
  const world = ({ p, yaw }, [x, z], ahead = 0) => { x *= size * (c.mirror ? -1 : 1); z = z * size + ahead; const s = Math.sin(yaw), k = Math.cos(yaw); return [p[0] + x * k + z * s, p[2] - x * s + z * k]; };
  for (const { limb, toe, runs } of gait) for (const [a, n] of runs) {
    const u = mod(i - a, N);
    if (u > n) continue;
    // The middle of this step: when she was (or will be) there, and where that put her toes.
    const far = (here + (n / 2 - u) / N * span - c.offset) * pace;
    let lo = c.start, hi = endOf(c);
    for (let k = 0; k < 22; k++) { const m = (lo + hi) / 2; if (walked(o, c, m, rev).far < far) lo = m; else hi = m; }
    const was = world(placeAt((lo + hi) / 2), spot(toe, a + n / 2), far - clamp(far, 0, total)), now = world(placeAt(t), spot(toe, i)), by = new THREE.Vector3(was[0] - now[0], 0, was[1] - now[1]);
    if (by.length() > span * pace * 0.5) continue; // a sharp turn, not a slip
    out.push({ limb: c.mirror ? (limb === "Ankle_L" ? "Ankle_R" : "Ankle_L") : limb, by, w: w * smooth01(Math.min(u, n - u) / (n * 0.16)) });
  }
  return out;
}
