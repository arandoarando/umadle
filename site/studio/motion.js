// Motion taken from a video: from what the pose model saw in each frame to a move an uma can do.
//
//   solve()     cleans up the raw poses: misread frames, jitter, the camera's tilt, where the floor is, and when
//               each foot's planted, which also says how the body travelled. What comes out is a `motion`.
//   encode() / decode()   a motion as a small file, kept with the project like an imported sound.
//   retarget()  a motion as an animation for a mini or a full-size uma: her bones turn as the person's do, her hips
//               travel scaled to her legs, and her planted feet stay where they were put.
//
// motion = { fps, n, q: Float32Array (n x JOINTS x 4), root: Float32Array (n x 3), plant: Uint8Array (n), leg, stand }
// q holds how far each joint has turned from the person's rest pose, in the world: X her left, Y up, Z forwards. root is
// her hips in metres over the floor; plant has a bit for each of left heel, left toes, right heel, right toes.
//
// The person's skeleton is Meta's Momentum Human Rig (capture/rig.json), which InstantHMR's poses are written for.
import * as THREE from "three";
import { JOINTS, decode } from "./motion-file.js?v=cf166011";
import { reach } from "./ik.js?v=2351dbe3";

export { decode, encode } from "./motion-file.js?v=cf166011";
const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion();
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const { clamp, smoothstep, lerp } = THREE.MathUtils;

const AT = Object.fromEntries(JOINTS.map(([name], i) => [name, i])), J = JOINTS.length;
const ANKLE = [4, 20], TOE = [8, 24], HIPS = [2, 18], KNEES = [3, 19], NECK = 110, REST = [78, 42, 113]; // the last: wrists and head, which she can stand on too
const isFinger = name => /^(Thumb|Index|Middle|Ring|Pinky)/.test(name);

// --- The person's skeleton ----------------------------------------------------------------------------
let bodyP = null;
export const loadBody = () => bodyP ??= fetch("capture/rig.json").then(r => { if (!r.ok) throw new Error(`capture/rig.json: ${r.status}`); return r.json(); }).then(createBody).catch(e => { bodyP = null; throw e; });
export function createBody({ parents, offsets, pre, drive }) {
  const n = parents.length, joint = new Float64Array(n * 7), turn = Q(), v = V();
  const own = pre.map(p => new THREE.Quaternion(...p)), off = offsets.map(o => new THREE.Vector3(...o)), depth = i => parents[i] < 0 ? 0 : 1 + depth(parents[i]), order = parents.map((_, i) => i).sort((a, b) => depth(a) - depth(b));
  // Places (centimetres) and turns of every joint for the model's 204 numbers.
  function pose(params, out = { p: Array.from({ length: n }, V), q: Array.from({ length: n }, Q), s: new Float64Array(n) }) {
    joint.fill(0);
    for (const [row, col, k] of drive) joint[row] += params[col] * k;
    for (const i of order) {
      const at = i * 7, k = parents[i];
      euler(joint[at + 3], joint[at + 4], joint[at + 5], turn).premultiply(own[i]);
      v.set(joint[at], joint[at + 1], joint[at + 2]).add(off[i]);
      const size = 2 ** joint[at + 6];
      if (k < 0) { out.p[i].copy(v); out.q[i].copy(turn); out.s[i] = size; }
      else { out.p[i].copy(v).multiplyScalar(out.s[k]).applyQuaternion(out.q[k]).add(out.p[k]); out.q[i].multiplyQuaternions(out.q[k], turn).normalize(); out.s[i] = out.s[k] * size; }
    }
    return out;
  }
  const rest = pose(new Float64Array(204));
  // Which way a joint bends, in the world at rest: the axis its own number turns it about.
  const axisOf = (i, col) => { const a = new Float64Array(204); a[col] = 0.4; const q = pose(a).q[i].clone().multiply(rest.q[i].clone().invert()); return new THREE.Vector3(q.x, q.y, q.z).normalize(); };
  return { pose, rest, axisOf };
}
const euler = (x, y, z, out) => { // roll, pitch, yaw
  const a = Math.cos(x / 2), b = Math.sin(x / 2), c = Math.cos(y / 2), d = Math.sin(y / 2), e = Math.cos(z / 2), f = Math.sin(z / 2);
  return out.set(b * c * e - a * d * f, a * d * e + b * c * f, a * c * f - b * d * e, a * c * e + b * d * f);
};

// --- Filters over time ----------------------------------------------------------------------------------
// Each works on `w` numbers a frame. Nothing lags: they look the same distance either way.
const angleAt = (a, i, b, j) => 2 * Math.acos(Math.min(1, Math.abs(a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2] + a[i + 3] * b[j + 3])));
function gauss(list, w, n, sigma, unit = false) { // sigma: a number, or one for each frame
  const out = new Float32Array(list.length);
  for (let f = 0; f < n; f++) {
    const s = typeof sigma === "number" ? sigma : sigma[f], r = Math.ceil(s * 2.6);
    let sum = 0;
    for (let j = Math.max(0, f - r); j <= Math.min(n - 1, f + r); j++) {
      const k = s > 0.05 ? Math.exp(-0.5 * ((j - f) / s) ** 2) : +(j === f);
      let sign = 1;
      if (unit) { let d = 0; for (let c = 0; c < 4; c++) d += list[j * w + c] * list[f * w + c]; if (d < 0) sign = -1; }
      for (let c = 0; c < w; c++) out[f * w + c] += list[j * w + c] * k * sign;
      sum += k;
    }
    if (unit) sum = Math.hypot(out[f * 4], out[f * 4 + 1], out[f * 4 + 2], out[f * 4 + 3]) || 1;
    for (let c = 0; c < w; c++) out[f * w + c] /= sum;
  }
  return out;
}
// A turn far from all its neighbours is a misread: the most typical of the five frames round it goes in instead.
function despike(q, n, most) {
  const out = q.slice();
  for (let f = 0; f < n; f++) {
    const near = [];
    for (let j = Math.max(0, f - 2); j <= Math.min(n - 1, f + 2); j++) near.push(j);
    let best = f, least = Infinity;
    for (const a of near) { let s = 0; for (const b of near) s += angleAt(q, a * 4, q, b * 4); if (s < least) { least = s; best = a; } }
    if (best !== f && angleAt(q, f * 4, q, best * 4) > most) for (let c = 0; c < 4; c++) out[f * 4 + c] = q[best * 4 + c];
  }
  return out;
}
// Seen from the side or upside down, one picture can be read as facing either way, and the reading flips from frame to frame. Of all the
// ways through the frames, this keeps the one that turns the least for the fewest left out. Those left out become not `good`.
function agree(good, lists, n, fps) {
  const k = fps / 30, far = Math.max(2, Math.round(12 * k)), at = [];
  for (let f = 0; f < n; f++) if (good[f]) at.push(f);
  const cost = new Float64Array(at.length), from = new Int32Array(at.length).fill(-1);
  for (let i = 0; i < at.length; i++) {
    cost[i] = i <= far ? i : Infinity;
    for (let j = Math.max(0, i - 1 - far); j < i; j++) {
      let turn = 0;
      for (const q of lists) turn += angleAt(q, at[i] * 4, q, at[j] * 4) / lists.length;
      const x = cost[j] + i - j - 1 + 14 * k * clamp((turn * 180 / Math.PI - Math.min(120, 35 + 15 * (at[i] - at[j]) / k)) / 60, 0, 1);
      if (x < cost[i]) { cost[i] = x; from[i] = j; }
    }
  }
  let end = at.length - 1;
  for (let i = Math.max(0, at.length - 1 - far); i < at.length; i++) if (cost[i] + at.length - 1 - i < cost[end] + at.length - 1 - end) end = i;
  const keep = new Set();
  for (let i = end; i >= 0; i = from[i]) keep.add(at[i]);
  for (const f of at) good[f] = keep.has(f);
}
// Quick turns are kept sharp and slow ones smoothed more, which is where jitter shows.
function steady(q, n, fps, slow, fast) {
  const k = fps / 30, first = gauss(q, 4, n, 1.4 * k, true), speed = new Float32Array(n);
  for (let f = 0; f < n; f++) { const a = Math.max(0, f - 1), b = Math.min(n - 1, f + 1); speed[f] = angleAt(first, a * 4, first, b * 4) / Math.max(1, b - a) * fps; }
  const calm = gauss(speed, 1, n, 1.5 * k), sigma = new Float32Array(n);
  for (let f = 0; f < n; f++) sigma[f] = lerp(slow, fast, smoothstep(calm[f], 0.6, 6)) * k;
  return gauss(q, 4, n, sigma, true);
}
const median = list => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
const percentile = (list, p) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

// --- From raw poses to a motion ---------------------------------------------------------------------------
// seen: a list of { params (204), cam: [x, y, z] metres from the camera } or null where nobody was found.
// opts: { fps, smooth (0 to 2), travel, still: the camera stayed put, tilt: extra degrees [forwards, sideways] }.
export function solve(body, seen, { fps = 30, smooth = 1, travel = true, still = true, tilt = [0, 0] } = {}) {
  const n = seen.length, sound = s => !!s && s.params.every(Number.isFinite) && s.cam.every(Number.isFinite), good = seen.map(sound), k = fps / 30;
  if (good.filter(Boolean).length < Math.max(3, n * 0.1)) throw new Error("Couldn't track anyone in this part of the video.");
  const q = JOINTS.map(() => new Float32Array(n * 4)), cam = new Float32Array(n * 3), feet = [0, 1, 2, 3].map(() => new Float32Array(n * 3)), rests = REST.map(() => new Float32Array(n * 3)), neck = new Float32Array(n * 3), legs = [], out = body.pose(new Float64Array(204)), d = Q(), v = V();
  const restInv = JOINTS.map(([, j]) => body.rest.q[j].clone().invert());
  let hipDrop = 0;
  for (let f = 0; f < n; f++) {
    if (!good[f]) continue;
    body.pose(seen[f].params, out);
    JOINTS.forEach(([, j], i) => d.multiplyQuaternions(out.q[j], restInv[i]).toArray(q[i], f * 4));
    const root = out.p[1], rel = (list, j) => v.copy(out.p[j]).sub(root).multiplyScalar(0.01).toArray(list, f * 3);
    const [cx, cy, cz] = seen[f].cam;
    cam.set([cx + root.x * 0.01, -cy + root.y * 0.01, -cz + root.z * 0.01], f * 3); // the model's camera looks along +Z with Y down
    rel(feet[0], ANKLE[0]); rel(feet[1], TOE[0]); rel(feet[2], ANKLE[1]); rel(feet[3], TOE[1]); rel(neck, NECK); REST.forEach((j, i) => rel(rests[i], j));
    legs.push([0, 1].reduce((s, i) => s + out.p[HIPS[i]].distanceTo(out.p[KNEES[i]]) + out.p[KNEES[i]].distanceTo(out.p[ANKLE[i]]), 0) / 200);
    hipDrop ||= (body.rest.p[1].y - body.rest.p[2].y) * 0.01;
  }
  const found = good.filter(Boolean).length / n;
  agree(good, [q[AT.hip], q[AT.neck]], n, fps);
  // Frames where nobody was found, or that don't go with the rest, are filled in from either side.
  const before = new Int32Array(n), after = new Int32Array(n); // the nearest good frame either way
  for (let f = 0, last = -1; f < n; f++) before[f] = last = good[f] ? f : last;
  for (let f = n - 1, next = n; f >= 0; f--) after[f] = next = good[f] ? f : next;
  const fill = (list, w) => { for (let f = 0; f < n; f++) { if (good[f]) continue; const a = before[f], b = after[f], A = a < 0 ? b : a, B = b >= n ? a : b, t = A === B ? 0 : (f - A) / (B - A); let s = 1; if (w === 4) { let dot = 0; for (let c = 0; c < 4; c++) dot += list[A * 4 + c] * list[B * 4 + c]; if (dot < 0) s = -1; } let len = 0; for (let c = 0; c < w; c++) { const x = lerp(list[A * w + c], list[B * w + c] * s, t); list[f * w + c] = x; len += x * x; } if (w === 4) { len = Math.sqrt(len) || 1; for (let c = 0; c < 4; c++) list[f * 4 + c] /= len; } } };
  for (const list of q) fill(list, 4);
  for (const list of [cam, neck, ...feet, ...rests]) fill(list, 3);
  JOINTS.forEach(([name], i) => {
    const calm = despike(q[i], n, isFinger(name) ? 0.6 : 0.8);
    q[i] = smooth > 0 ? steady(calm, n, fps, ...(isFinger(name) ? [4.2, 2] : name.startsWith("hand") ? [3, 1.1] : [2.4, 0.75]).map(s => s * smooth)) : calm;
  });
  const soft = Math.max(0.4, smooth) * k;
  const points = feet.map(l => gauss(l, 3, n, 1.1 * soft)), props = rests.map(l => gauss(l, 3, n, 1.1 * soft)), spine = gauss(neck, 3, n, 2 * soft);

  // Which way is up. The camera's rarely level, but over a whole clip a person stands upright on average: the frames
  // where she's at full height say how far the picture leans.
  const lean = V(), tall = [];
  for (let f = 0; f < n; f++) { const at = v.fromArray(spine, f * 3).clone(); for (let c = 0; c < 3; c++) at.setComponent(c, at.getComponent(c) - (points[0][f * 3 + c] + points[2][f * 3 + c]) / 2); tall.push(at); }
  const full = percentile(tall.map(t => t.length()), 0.95), upright = tall.filter((t, f) => good[f] && t.length() > full * 0.95 && t.y > t.length() * 0.8);
  if (upright.length >= Math.max(5, n * 0.04)) for (const t of upright) lean.add(t.normalize());
  const level = Q();
  if (lean.lengthSq() > 0 && lean.normalize().angleTo(Y) < 0.5) level.setFromUnitVectors(lean, Y);
  level.premultiply(Q().setFromEuler(new THREE.Euler(tilt[0] * Math.PI / 180, 0, tilt[1] * Math.PI / 180)));
  const turned = list => { for (let f = 0; f < n; f++) v.fromArray(list, f * 3).applyQuaternion(level).toArray(list, f * 3); return list; };
  for (const list of q) for (let f = 0; f < n; f++) d.fromArray(list, f * 4).premultiply(level).toArray(list, f * 4);
  for (const list of [...points, ...props]) turned(list);
  // How far away she is is the least sure number there is, so it's smoothed the most.
  const across = turned(gauss(cam, 3, n, 1.6 * soft)), deep = turned(gauss(cam, 3, n, 7 * soft)), path = new Float32Array(n * 3);
  for (let f = 0; f < n; f++) { path[f * 3] = across[f * 3]; path[f * 3 + 1] = across[f * 3 + 1]; path[f * 3 + 2] = deep[f * 3 + 2]; }
  // A camera that moves makes her seem to: only her quicker moves about where she was are hers.
  if (!still) { const slow = gauss(path, 3, n, 9 * k); for (let i = 0; i < path.length; i++) path[i] -= slow[i]; }

  // Planted feet: a heel or toes that hardly move, near the lowest she goes: feet held still in the air are over her hands or head.
  const clear = [ANKLE[0], TOE[0]].map(j => (body.rest.p[j].y) * 0.01), CLEAR = [clear[0], clear[1], clear[0], clear[1]];
  const height = points.map((l, i) => Float32Array.from({ length: n }, (_, f) => path[f * 3 + 1] + l[f * 3 + 1] - CLEAR[i])), under = Float32Array.from({ length: n }, (_, f) => path[f * 3 + 1] + Math.min(props[0][f * 3 + 1] - 0.03, props[1][f * 3 + 1] - 0.03, props[2][f * 3 + 1] - 0.08)), lowest = Float32Array.from({ length: n }, (_, f) => Math.min(under[f] + 0.05, ...height.map(h => h[f])));
  // The floor is where her lower foot goes, but for bumps too short to be anything but a jump. It may drift: so does the picture.
  const span = Math.round(0.42 * fps), over = (list, pick) => Float32Array.from({ length: n }, (_, f) => { let x = list[f]; for (let j = Math.max(0, f - span); j <= Math.min(n - 1, f + span); j++) x = pick(x, list[j]); return x; });
  const floor = gauss(over(over(gauss(lowest, 1, n, 0.8 * k), Math.min), Math.max), 1, n, 4 * k);
  const planted = points.map((l, i) => {
    const on = new Uint8Array(n), speed = f => { const a = Math.max(0, f - 1), b = Math.min(n - 1, f + 1), t = Math.max(1, b - a) / fps, g = c => (l[b * 3 + c] + path[b * 3 + c] - l[a * 3 + c] - path[a * 3 + c]) / t; return Math.hypot(g(0), g(1), g(2) * 0.35); };
    let was = false;
    for (let f = 0; f < n; f++) { const s = speed(f), h = height[i][f] - floor[f]; was = height[i][f] - under[f] < 0.25 && h < (was ? 0.1 : 0.075) && s < (was ? 0.42 : 0.27); on[f] = +was; }
    const flip = (value, most) => { for (let f = 0; f < n;) { let g = f; while (g < n && on[g] === on[f]) g++; if (on[f] === value && g - f <= most && f > 0 && g < n) on.fill(1 - value, f, g); f = g; } };
    flip(0, Math.round(2 * k)); flip(1, Math.round(2 * k));
    return on;
  });

  // How she travels: a planted foot doesn't move, so the hips move against it. Between steps, and over time, the
  // place the camera saw her corrects it.
  const moved = new Float32Array(n * 3);
  moved.set(path.subarray(0, 3));
  for (let f = 1; f < n; f++) for (const c of [0, 2]) {
    let s = 0, m = 0;
    planted.forEach((on, i) => { if (on[f] && on[f - 1]) { s -= points[i][f * 3 + c] - points[i][(f - 1) * 3 + c]; m++; } });
    moved[f * 3 + c] = moved[(f - 1) * 3 + c] + (m ? s / m : path[f * 3 + c] - path[(f - 1) * 3 + c]);
  }
  const off = moved.map((x, i) => x - path[i]), driftX = still ? gauss(off, 3, n, 12 * k) : new Float32Array(n * 3), driftZ = still ? gauss(off, 3, n, 40 * k) : driftX;
  // Her height: a planted foot is on the floor. In the air she's as high as the camera saw her.
  const up = new Float32Array(n).fill(NaN);
  for (let f = 0; f < n; f++) {
    let best = -Infinity;
    planted.forEach((on, i) => { if (on[f]) best = Math.max(best, CLEAR[i] - points[i][f * 3 + 1]); });
    if (best > -Infinity) up[f] = best - path[f * 3 + 1]; else if (lowest[f] - floor[f] < 0.045) up[f] = -lowest[f]; // shuffling: a foot's down, though it's moving
  }
  const lift = gauss(between(up, n, () => -median(floor)), 1, n, 1.2 * k);
  const root = new Float32Array(n * 3);
  for (let f = 0; f < n; f++) { root[f * 3] = moved[f * 3] - driftX[f * 3]; root[f * 3 + 1] = path[f * 3 + 1] + lift[f]; root[f * 3 + 2] = moved[f * 3 + 2] - driftZ[f * 3 + 2]; }
  if (!travel) { const slow = gauss(root, 3, n, 14 * k); for (let f = 0; f < n; f++) for (const c of [0, 2]) root[f * 3 + c] -= slow[f * 3 + c]; }
  else { const [x, , z] = root; for (let f = 0; f < n; f++) { root[f * 3] -= x; root[f * 3 + 2] -= z; } }

  const all = new Float32Array(n * J * 4), plant = new Uint8Array(n);
  for (let f = 0; f < n; f++) { for (let i = 0; i < J; i++) all.set(q[i].subarray(f * 4, f * 4 + 4), (f * J + i) * 4); planted.forEach((on, i) => { if (on[f]) plant[f] |= 1 << i; }); if (under[f] + 0.05 < Math.min(...height.map(h => h[f])) && lowest[f] - floor[f] < 0.06) plant[f] |= 16; } // 16: she's on her hands or her head
  const leg = median(legs);
  return { fps, n, q: all, root, plant, leg, stand: leg + clear[0] + hipDrop, lean: [level.x, level.z].map(x => Math.round(2 * Math.asin(clamp(x, -1, 1)) * 1800 / Math.PI) / 10), found };
}
// Numbers with gaps (NaN), the gaps running straight from one side to the other.
function between(list, n, none) {
  const out = list.slice(), has = [];
  for (let f = 0; f < n; f++) if (!Number.isNaN(list[f])) has.push(f);
  if (!has.length) return out.fill(none());
  for (let f = 0, i = 0; f < n; f++) { while (i < has.length - 1 && has[i + 1] <= f) i++; const a = has[i], b = has[Math.min(i + 1, has.length - 1)]; out[f] = f <= a || a === b ? list[a] : lerp(list[a], list[b], (f - a) / (b - a)); }
  return out;
}

// --- Onto an uma -----------------------------------------------------------------------------------------------
// A kept move's clip for either size of uma, read the first time it's wanted. change: something to do to the move first.
export function clipsOf(rec, id, change = m => m) {
  let read = null;
  return async tall => {
    const [m, body, rigs] = await Promise.all([read ??= rec.file.arrayBuffer().then(b => change(decode(b))).catch(e => { read = null; throw e; }), loadBody(), import("../anim-import.js?v=86aa242a").then(A => A.loadRigs())]);
    return retarget(m, body, rigs[tall ? "tall" : "mini"], id);
  };
}
// The turn of a frame whose X runs `along` and whose Y is what's left of `other` across it.
const frame = (along, other) => { const a = along.clone().normalize(), b = other.clone().addScaledVector(a, -other.dot(a)).normalize(); return Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, V().crossVectors(a, b))); };

// Which of the person's joints each bone follows, and the fixed turn that lines her rest pose up with theirs.
function mapping(body, rig) {
  const at = i => body.rest.p[i], dir = (a, b) => at(b).clone().sub(at(a)), has = n => rig.index.has(n), wp = n => rig.wp[rig.index.get(n)], own = (a, b) => wp(b).clone().sub(wp(a)), map = new Map();
  const put = (bone, joint, align = Q()) => { if (has(bone)) map.set(bone, { j: AT[joint], align }); }, line = (sd, so, dd, dO) => frame(sd, so).multiply(frame(dd, dO).invert());
  put("Hip", "hip"); put("Waist", has("Spine") ? "low" : "mid"); put("Spine", "high"); put("Chest", "chest"); put("Neck", "neck"); put("Head", "head");
  for (const [s, k, arm, fore, hand, thigh, knee, foot, toe, fingers] of [["L", 1, 75, 76, 78, 2, 3, 4, 8, [97, 92, 88, 84, 80]], ["R", -1, 39, 40, 42, 18, 19, 20, 24, [61, 56, 52, 48, 44]]]) {
    put(`Shoulder_${s}`, `clav${s}`);
    // An elbow folds the forearm forwards, a knee folds the shin back: the axis each bends about tells its twist.
    const fold = V().crossVectors(dir(arm, fore), dir(fore, hand)), hinge = new THREE.Vector3(0, -k, 0);
    put(`Arm_${s}`, `arm${s}`, line(dir(arm, fore), fold, own(`Arm_${s}`, `Elbow_${s}`), hinge));
    put(`Elbow_${s}`, `fore${s}`, line(dir(fore, hand), fold, own(`Elbow_${s}`, `Wrist_${s}`), hinge));
    const middle = has(`Middle_01_${s}`) ? `Middle_01_${s}` : `Index_01_${s}`, last = has(`Pinky_01_${s}`) ? `Pinky_01_${s}` : `Ring_01_${s}`;
    const acrossS = dir(fingers[1], fingers[4]), acrossD = has(last) ? own(`Index_01_${s}`, last) : new THREE.Vector3(0, 0, -1), palmS = dir(hand, fingers[2]), palmD = has(last) && !has(`Middle_01_${s}`) ? own(`Wrist_${s}`, `Index_01_${s}`).add(own(`Wrist_${s}`, last)) : own(`Wrist_${s}`, middle);
    put(`Wrist_${s}`, `hand${s}`, line(palmS, acrossS, palmD, acrossD));
    const bend = body.axisOf(knee, s === "L" ? 62 : 53);
    if (bend.x < 0) bend.negate();
    put(`Thigh_${s}`, `thigh${s}`, line(dir(thigh, knee), bend, own(`Thigh_${s}`, `Knee_${s}`), X));
    put(`Knee_${s}`, `knee${s}`, line(dir(knee, foot), bend, own(`Knee_${s}`, `Ankle_${s}`), X));
    const out = Q().setFromUnitVectors(Z, dir(foot, toe).setY(0).normalize());
    put(`Ankle_${s}`, `foot${s}`, out); put(`Toe_${s}`, `toe${s}`, out.clone());
    const palm = V().crossVectors(palmS, acrossS), palmOwn = V().crossVectors(palmD, acrossD);
    ["Thumb", "Index", "Middle", "Ring", "Pinky"].forEach((f, i) => {
      const chain = [1, 2, 3].map(x => `${f}_0${x}_${s}`).filter(has), steps = has(`${f}_02_${s}`) ? [0, 1, 2] : [0, 1];
      chain.forEach((bone, x) => { const a = fingers[i] + steps[x], next = chain[x + 1], d = next ? own(bone, next) : own(chain[x - 1] ?? `Wrist_${s}`, bone); put(bone, `${f}${steps[x] + 1}${s}`, f === "Thumb" ? line(dir(a, a + 1), palm, d, palmOwn) : line(dir(a, a + 1), acrossS, d, acrossD)); });
    });
  }
  return map;
}
// rig: one size from anim-import.js's loadRigs (names, parents, index, lq, wp, wq, hands). hands: false keeps hers relaxed.
export function retarget(m, body, rig, name, { hands = m.hands !== false } = {}) {
  const map = mapping(body, rig), { names, parents } = rig, n = m.n, idx = b => rig.index.get(b), lt = names.map((_, i) => parents[i] < 0 ? rig.wp[i].clone() : rig.wp[i].clone().sub(rig.wp[parents[i]]).applyQuaternion(rig.wq[parents[i]].clone().invert()));
  if (!hands) for (const bone of [...map.keys()]) if (/^(Thumb|Index|Middle|Ring|Pinky)_/.test(bone)) map.delete(bone);
  const wq = names.map(Q), wp = names.map(V), t = Q(), u = Q(), v = V(), hip = idx("Hip"), world = names.map(() => new Float32Array(n * 4)), hips = new Float32Array(n * 3);
  const sides = ["L", "R"].map(s => ({ thigh: idx(`Thigh_${s}`), knee: idx(`Knee_${s}`), ankle: idx(`Ankle_${s}`), toe: idx(`Toe_${s}`) })), legOf = s => rig.wp[s.thigh].distanceTo(rig.wp[s.knee]) + rig.wp[s.knee].distanceTo(rig.wp[s.ankle]);
  const scale = legOf(sides[0]) / m.leg, twists = ["L", "R"].map(s => ({ elbow: idx(`Elbow_${s}`), wrist: idx(`Wrist_${s}`), axis: rig.wp[idx(`Wrist_${s}`)].clone().sub(rig.wp[idx(`Elbow_${s}`)]).normalize() }));
  // Every bone's turn in the world.
  for (let f = 0; f < n; f++) {
    for (let i = 0; i < names.length; i++) {
      const k = parents[i], to = map.get(names[i]);
      if (to) wq[i].fromArray(m.q, (f * J + to.j) * 4).normalize().multiply(to.align).multiply(rig.wq[i]);
      else wq[i].multiplyQuaternions(k >= 0 ? wq[k] : t.identity(), rig.lq[i]);
      wq[i].toArray(world[i], f * 4);
    }
    // A forearm twists along its whole length, not all at the wrist.
    for (const { elbow, wrist, axis } of twists) {
      t.copy(wq[elbow]).multiply(u.copy(rig.wq[elbow]).invert()).invert().multiply(wq[wrist]).multiply(u.copy(rig.wq[wrist]).invert());
      let turn = 2 * Math.atan2(t.x * axis.x + t.y * axis.y + t.z * axis.z, t.w);
      if (turn > Math.PI) turn -= 2 * Math.PI; else if (turn < -Math.PI) turn += 2 * Math.PI;
      wq[elbow].multiply(u.copy(rig.wq[elbow]).invert()).multiply(t.setFromAxisAngle(axis, clamp(turn, -2.4, 2.4) * 0.5)).multiply(rig.wq[elbow]).toArray(world[elbow], f * 4);
    }
    hips.set([m.root[f * 3] * scale + rig.wp[hip].x, (m.root[f * 3 + 1] - m.stand) * scale + rig.wp[hip].y, m.root[f * 3 + 2] * scale + rig.wp[hip].z], f * 3);
  }
  // Feet flat on the floor lie flat, whatever her shoes.
  const flat = [0, 1].map(s => gauss(Float32Array.from({ length: n }, (_, f) => (m.plant[f] >> s * 2 & 3) === 3 ? 1 : 0), 1, n, 1.5 * m.fps / 30));
  sides.forEach(({ ankle, toe }, s) => {
    for (let f = 0; f < n; f++) {
      if (flat[s][f] < 0.01) continue;
      t.fromArray(world[ankle], f * 4).multiply(u.copy(rig.wq[ankle]).invert());
      const face = v.copy(Z).applyQuaternion(t).setY(0);
      if (face.lengthSq() < 0.09) continue;
      u.setFromUnitVectors(Z, face.normalize());
      for (const i of [ankle, toe]) if (i !== undefined) { const to = u.clone().multiply(rig.wq[i]); t.fromArray(world[i], f * 4).slerp(to, flat[s][f] * 0.9).toArray(world[i], f * 4); }
      if (toe !== undefined && parents[toe] !== ankle) t.fromArray(world[ankle], f * 4).multiply(rig.lq[parents[toe]]).toArray(world[parents[toe]], f * 4); // the bone between them goes with it
    }
  });
  const chain = i => { const out = []; for (let k = i; k >= 0 && k !== hip; k = parents[k]) out.unshift(k); return out; }, chains = new Map(sides.flatMap(s => [s.thigh, s.knee, s.ankle, s.toe]).filter(i => i !== undefined).map(i => [i, chain(i)]));
  const place = (i, f, out) => { out.fromArray(hips, f * 3); for (const k of chains.get(i)) out.add(v.copy(lt[k]).applyQuaternion(t.fromArray(world[parents[k]], f * 4))); return out; };
  // Her planted feet meet the floor; in the air she keeps the height between.
  const head = idx("Head"), restHead = rig.wq[head].clone().invert(), tall = sides.some(s => s.toe !== undefined), CLEAR = tall ? 0.045 : 0.03, TOP = tall ? [0.1, 0.12] : [BIG_HEAD.up, BIG_HEAD.r[1]], wrists = ["L", "R"].map(s => ["Arm", "Elbow", "Wrist"].map(x => idx(`${x}_${s}`))); // TOP: the middle of her head over the neck joint, and its size
  for (const i of [head, ...wrists.flat()]) chains.set(i, chain(i));
  const headLow = f => place(head, f, p).add(v.set(0, TOP[0], 0).applyQuaternion(t.fromArray(world[head], f * 4).multiply(restHead))).y - TOP[1], handsLow = f => Math.min(...wrists.map(w => place(w[2], f, p).y)) - CLEAR;
  const marks = sides.flatMap((s, i) => [[s.ankle, i * 2], [s.toe, i * 2 + 1]]).filter(([i]) => i !== undefined), p = V(), fix = new Float32Array(n).fill(NaN), low = new Float32Array(n), any = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let touch = Infinity;
    low[f] = Infinity;
    for (const [i, bit] of marks) { const h = place(i, f, p).y - rig.wp[i].y; low[f] = Math.min(low[f], h); if (m.plant[f] >> bit & 1 || (sides[bit >> 1].toe === undefined && m.plant[f] >> bit & 3)) touch = Math.min(touch, h); }
    const other = Math.min(headLow(f), handsLow(f));
    if (touch < Infinity) fix[f] = -touch; else if (m.plant[f] & 16) fix[f] = -Math.min(low[f], other);
    any[f] = Math.min(low[f], other);
  }
  const raise = gauss(between(fix, n, () => -percentile(any, 0.1)), 1, n, m.fps / 30);
  const long = legOf(sides[0]);
  for (let f = 0; f < n; f++) hips[f * 3 + 1] += Math.max(raise[f], -low[f] - long * 0.06); // a toe that dips a little is her leg's to lift (below)
  // And stay where they're put: each stretch of being planted has one place, and her leg bends to reach it.
  const shifts = sides.map((s, i) => {
    const both = f => m.plant[f] >> i * 2 & 3, shift = new Float32Array(n * 2).fill(NaN), end = Math.round(m.fps * 0.25);
    for (let f = 0; f < n;) {
      if (!both(f)) { f++; continue; }
      let g = f;
      while (g < n && both(g)) g++;
      let toes = 0;
      for (let j = f; j < g; j++) toes += both(j) & 2 ? 1 : 0;
      const pin = s.toe !== undefined && toes > (g - f) / 2 ? s.toe : s.ankle, xs = [], zs = [];
      for (let j = f; j < g; j++) { place(pin, j, p); xs.push(p.x); zs.push(p.z); }
      const x = median(xs), z = median(zs);
      for (let j = f; j < g; j++) { shift[j * 2] = x - xs[j - f]; shift[j * 2 + 1] = z - zs[j - f]; }
      f = g;
    }
    // Off the floor, the correction fades out, or runs into the next step's.
    for (const c of [0, 1]) {
      const own = Float32Array.from({ length: n }, (_, f) => shift[f * 2 + c]);
      for (let f = 0; f < n;) {
        if (!Number.isNaN(own[f])) { f++; continue; }
        let g = f;
        while (g < n && Number.isNaN(own[g])) g++;
        const a = f ? own[f - 1] : 0, b = g < n ? own[g] : 0, len = g - f + 1;
        for (let j = f; j < g; j++) { const x = (j - f + 1) / len; own[j] = len > end * 2 ? a * (1 - smoothstep(j - f + 1, 0, end)) + b * smoothstep(j, g - end, g) : lerp(a, b, smoothstep(x, 0, 1)); }
        f = g;
      }
      for (let f = 0; f < n; f++) shift[f * 2 + c] = own[f];
    }
    return shift;
  });
  // How far her foot should come up, out of the floor, or down on to it if it's planted.
  const down = sides.map((_, i) => gauss(Float32Array.from({ length: n }, (_, f) => m.plant[f] >> i * 2 & 3 ? 1 : 0), 1, n, 1.2 * m.fps / 30));
  const rise = (s, i, f) => { const over = Math.min(...[s.ankle, s.toe].filter(k => k !== undefined).map(k => place(k, f, p).y - rig.wp[k].y)); return over < 0 ? -over : -over * down[i][f]; };
  // Where that's further than her leg goes, she comes down a little.
  const dip = new Float32Array(n), h = V(), knee = V(), ankle = V(), to = V(), hinge = V(), most = long * 0.982;
  sides.forEach((s, i) => {
    for (let f = 0; f < n; f++) {
      if (!(m.plant[f] >> i * 2 & 3)) continue;
      place(s.thigh, f, h); place(s.ankle, f, ankle);
      const flat = Math.min(Math.hypot(ankle.x + shifts[i][f * 2] - h.x, ankle.z + shifts[i][f * 2 + 1] - h.z), most * 0.9), by = Math.min(h.y - ankle.y - rise(s, i, f) - Math.sqrt(most * most - flat * flat), long * 0.12);
      for (let j = Math.max(0, f - 2); j <= Math.min(n - 1, f + 2); j++) dip[j] = Math.max(dip[j], by);
    }
  });
  const sink = gauss(dip, 1, n, 2 * m.fps / 30);
  for (let f = 0; f < n; f++) hips[f * 3 + 1] -= sink[f];
  sides.forEach((s, i) => {
    const shift = shifts[i], restInv = rig.wq[s.thigh].clone().invert();
    for (let f = 0; f < n; f++) {
      const y = rise(s, i, f), far = Math.hypot(shift[f * 2], shift[f * 2 + 1], y);
      if (far < 1e-5) continue;
      place(s.thigh, f, h); place(s.knee, f, knee); place(s.ankle, f, ankle);
      to.set(ankle.x + shift[f * 2], ankle.y + y, ankle.z + shift[f * 2 + 1]);
      const [a, b] = reach(h, knee, ankle, to, hinge.copy(X).applyQuaternion(t.fromArray(world[s.thigh], f * 4).multiply(restInv)));
      if (far < 0.003) for (const turn of [a, b]) turn.slerp(u.identity(), 1 - smoothstep(far, 0, 0.003)); // no jump from a frame that needs none
      t.fromArray(world[s.thigh], f * 4).premultiply(a).toArray(world[s.thigh], f * 4);
      t.fromArray(world[s.knee], f * 4).premultiply(b).toArray(world[s.knee], f * 4);
    }
  });

  onFloor({ m, rig, world, hips, place, wrists, sides, CLEAR, headLow, handsLow });
  const flatten = () => handsFlat({ m, rig, world, place, wrists, chains, chain, tall });
  flatten();
  if (!tall) { handsOut({ m, rig, world, place, wrists, head, chains, chain }); flatten(); }

  // Back to each bone's own turn from its parent.
  const times = Float32Array.from({ length: n }, (_, f) => f / m.fps), tracks = [new THREE.VectorKeyframeTrack("Hip.position", times, hips)];
  for (const [bone] of map) {
    const i = idx(bone), k = parents[i], values = new Float32Array(n * 4);
    for (let f = 0; f < n; f++) {
      // An unmapped bone in between (UpBody_Ctrl) rides along with the nearest one that moves.
      let up = k; u.identity();
      while (up >= 0 && !map.has(names[up])) { u.premultiply(rig.lq[up]); up = parents[up]; }
      if (up >= 0) u.premultiply(t.fromArray(world[up], f * 4));
      u.invert().multiply(t.fromArray(world[i], f * 4)).normalize();
      if (f && u.x * values[f * 4 - 4] + u.y * values[f * 4 - 3] + u.z * values[f * 4 - 2] + u.w * values[f * 4 - 1] < 0) u.set(-u.x, -u.y, -u.z, -u.w);
      u.toArray(values, f * 4);
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, times, values));
  }
  for (const [bone, q] of Object.entries(rig.hands ?? {})) if (!map.has(bone)) tracks.push(new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, [0], q));
  return new THREE.AnimationClip(name, (n - 1) / m.fps, tracks);
}

// A mini's head is wider than her arms are long: hands that would end up inside it go round it instead.
const BIG_HEAD = { up: 0.135, r: [0.205, 0.19, 0.2] }; // how far over the neck joint its middle is, and its size
// Fingers don't go through the floor: a hand that would bends at the wrist till it lies on it, palm down.
function handsFlat({ m, rig, world, place, wrists, chains, chain, tall }) {
  const n = m.n, own = tall ? 0.012 : 0.01, w = V(), a = V(), b = V(), tip = V(), low = V(), to = V(), out = V(), q = Q(), t = Q();
  wrists.forEach(([, , wrist], side) => {
    const s = side ? "R" : "L", fingers = [...rig.index].filter(([name]) => /^(Thumb|Index|Middle|Ring|Pinky)_/.test(name) && name.endsWith(s)).map(([, i]) => i), last = fingers.filter(i => !fingers.some(j => rig.parents[j] === i)), at = x => rig.index.get(`${x}_01_${s}`);
    const back = V().crossVectors(rig.wp[at("Middle") ?? at("Index")].clone().sub(rig.wp[wrist]), rig.wp[at("Pinky") ?? at("Ring")].clone().sub(rig.wp[at("Index")])).normalize(), rest = rig.wq[wrist].clone().invert();
    if (back.y < 0) back.negate(); // the back of her hand's up in the pose she's built in
    for (const i of last) { chains.set(i, chain(i)); chains.set(rig.parents[i], chain(rig.parents[i])); }
    for (let f = 0; f < n; f++) {
      place(wrist, f, w);
      if (w.y > 0.3) continue;
      for (let pass = 0; pass < 3; pass++) {
        low.y = Infinity;
        for (const i of last) { place(i, f, a); place(rig.parents[i], f, b); tip.copy(a).addScaledVector(b.sub(a), -0.6); if (tip.y < low.y) low.copy(tip); }
        if (low.y >= own - 1e-4) break;
        const dir = low.clone().sub(w), long = dir.length(), y = clamp(Math.max(own - w.y, dir.y), -long * 0.98, long * 0.98);
        out.copy(back).applyQuaternion(q.fromArray(world[wrist], f * 4).multiply(rest)).multiplyScalar(long * 0.3); // straight down, it folds back
        to.copy(dir).add(out).setY(0);
        if (to.lengthSq() < 1e-8) to.copy(Z);
        to.setLength(Math.sqrt(long * long - y * y)).setY(y);
        const turn = t.setFromUnitVectors(dir.divideScalar(long), to.divideScalar(long)).clone();
        for (const i of [wrist, ...fingers]) q.fromArray(world[i], f * 4).premultiply(turn).toArray(world[i], f * 4);
      }
    }
  });
}
// Hands and a head don't go through the floor. In a handstand or a roll it's all of her that comes up. With a foot down, only her
// head lifts her, the leg stretching to stay there, and it's an arm that bends.
function onFloor({ m, rig, world, hips, place, wrists, sides, CLEAR, headLow, handsLow }) {
  const n = m.n, q = Q(), wide = Math.round(m.fps * 0.12), a = V(), b = V(), c = V(), to = V(), hinge = V(), up = new Float32Array(n);
  // Smoothed, then less so, and then whatever's still under.
  for (const soft of [3, 1, 0]) {
    const under = new Float32Array(n), span = soft ? wide : 0;
    for (let f = 0; f < n; f++) { const low = m.plant[f] & 15 ? headLow(f) : Math.min(headLow(f), handsLow(f)); if (low < 0) for (let j = Math.max(0, f - span); j <= Math.min(n - 1, f + span); j++) under[j] = Math.max(under[j], -low); }
    if (!under.some(x => x > 1e-4)) break;
    const lift = soft ? gauss(under, 1, n, soft * m.fps / 30) : under;
    for (let f = 0; f < n; f++) { hips[f * 3 + 1] += lift[f]; up[f] += lift[f]; }
  }
  if (up.some(x => x > 1e-3)) sides.forEach((s, i) => {
    const down = gauss(Float32Array.from({ length: n }, (_, f) => m.plant[f] >> i * 2 & 3 ? 1 : 0), 1, n, 1.5 * m.fps / 30), rest = rig.wq[s.thigh].clone().invert();
    for (let f = 0; f < n; f++) {
      const by = up[f] * down[f];
      if (by < 1e-4) continue;
      place(s.thigh, f, a); place(s.knee, f, b); place(s.ankle, f, c);
      const turns = reach(a, b, c, to.copy(c).setY(c.y - by), hinge.copy(X).applyQuaternion(q.fromArray(world[s.thigh], f * 4).multiply(rest)));
      [s.thigh, s.knee].forEach((k, x) => q.fromArray(world[k], f * 4).premultiply(turns[x]).toArray(world[k], f * 4));
    }
  });
  wrists.forEach(([arm, elbow, wrist], side) => {
    const rest = rig.wq[arm].clone().invert(), up = new Float32Array(n);
    for (let f = 0; f < n; f++) up[f] = Math.max(0, CLEAR - place(wrist, f, c).y);
    if (!up.some(x => x > 1e-3)) return;
    for (let f = 0; f < n; f++) {
      if (up[f] < 1e-4) continue;
      place(arm, f, a); place(elbow, f, b); place(wrist, f, c);
      const turns = reach(a, b, c, to.copy(c).setY(CLEAR), hinge.set(0, side ? 1 : -1, 0).applyQuaternion(q.fromArray(world[arm], f * 4).multiply(rest)));
      [arm, elbow].forEach((i, x) => q.fromArray(world[i], f * 4).premultiply(turns[x]).toArray(world[i], f * 4)); // the hand stays turned as it was: flat on the floor
    }
  });
}
// Hands stay out of her head. Beside her cheek is where they go: they show there, and her face still does.
function handsOut({ m, rig, world, place, wrists, head, chains, chain }) {
  const n = m.n, size = BIG_HEAD.r, q = Q(), c = V(), a = V(), b = V(), w = V(), to = V(), inv = Q(), t = Q(), tip = V(), deepest = V(), hinge = V(), restHead = rig.wq[head].clone().invert();
  const depth = p => Math.hypot(p.x / size[0], p.y / size[1], p.z / size[2]); // 1 on its surface
  wrists.forEach(([arm, elbow, wrist], side) => {
    const s = side ? "R" : "L", out = side ? -1 : 1, restInv = rig.wq[arm].clone().invert(), own = [...rig.index].filter(([name]) => /^(Thumb|Index|Middle|Ring|Pinky)_/.test(name) && name.endsWith(s)), last = own.filter(([name]) => !rig.index.has(name.replace(/0(\d)/, (_, d) => `0${+d + 1}`))).map(([, i]) => i);
    for (const i of last) chains.set(i, chain(i));
    const open = rig.wp[rig.index.get(rig.index.has(`Middle_01_${s}`) ? `Middle_01_${s}` : `Index_01_${s}`)].clone().sub(rig.wp[wrist]).multiplyScalar(1.7).applyQuaternion(rig.wq[wrist].clone().invert());
    // Smoothed at first, so it's a movement and not a jump; what that leaves inside comes out after.
    for (const soft of [2, 1.2, 0.6, 0, 0, 0]) {
      const move = new Float32Array(n * 3);
      let any = false;
      for (let f = 0; f < n; f++) {
        q.fromArray(world[head], f * 4).multiply(restHead); inv.copy(q).invert();
        place(head, f, c).add(to.set(0, BIG_HEAD.up, 0).applyQuaternion(q));
        const local = p => p.sub(c).applyQuaternion(inv);
        place(wrist, f, w);
        tip.copy(open).applyQuaternion(t.fromArray(world[wrist], f * 4)).add(w);
        local(w);
        const d = depth(w);
        if (d < 1) {
          // Barely in, it's just put back out; further in, it goes round to the cheek.
          const x = THREE.MathUtils.smoothstep(1 - d, 0, 0.35);
          to.set(lerp(w.x, out * Math.max(out * w.x, 0.145), x), lerp(w.y, Math.min(w.y, -0.03), x), lerp(w.z, Math.max(w.z, 0) * 0.7 + 0.065, x));
          to.multiplyScalar(1.01 / Math.max(depth(to), 1e-3)).sub(w);
        } else {
          // Her wrist's clear of it, but her fingers may not be.
          let least = depth(local(tip));
          deepest.copy(tip);
          for (const i of last) { const e = depth(local(place(i, f, tip))); if (e < least) { least = e; deepest.copy(tip); } }
          if (least >= 1.03) continue;
          to.copy(deepest).setZ(Math.max(deepest.z, 0.02));
          to.multiplyScalar(1.04 / Math.max(depth(to), 0.3)).sub(deepest);
        }
        to.applyQuaternion(q).toArray(move, f * 3); any = true;
      }
      if (!any) break;
      const calm = soft ? gauss(move, 3, n, soft * m.fps / 30) : move;
      for (let f = 0; f < n; f++) {
        if (Math.hypot(calm[f * 3], calm[f * 3 + 1], calm[f * 3 + 2]) < 1e-4) continue;
        place(arm, f, a); place(elbow, f, b); place(wrist, f, w);
        const turns = reach(a, b, w, to.fromArray(calm, f * 3).add(w), hinge.set(0, -out, 0).applyQuaternion(q.fromArray(world[arm], f * 4).multiply(restInv)));
        [arm, elbow].forEach((i, x) => q.fromArray(world[i], f * 4).premultiply(turns[x]).toArray(world[i], f * 4));
        for (const i of [wrist, ...own.map(x => x[1])]) q.fromArray(world[i], f * 4).premultiply(turns[1]).toArray(world[i], f * 4); // the hand goes with its forearm
      }
    }
  });
}
