// Pose mode's Joint limits: how far each joint turns from the rest pose (a T-pose), so a knee can't
// fold forwards or a head spin round. Measured over the site's own dances and rounded to what a
// supple person can do.
//
// A turn is read in the uma's own axes at rest (X her left, Y up, Z forwards) as a twist about the
// bone's length plus a swing of it, in degrees: three numbers, [x, y, z], one of them the twist. The
// right side is mirrored onto the left, so both share a row. Hips has no row: it turns her whole body.
import * as THREE from "three";

const X = 0, Y = 1, Z = 2;
const arm = X, trunk = Y, foot = Z; // the axis a bone's length runs along at rest
const LIMITS = {
  Waist: [trunk, [-20, 40], [-30, 30], [-25, 25]],
  Spine: [trunk, [-20, 35], [-20, 20], [-20, 20]],
  Chest: [trunk, [-30, 35], [-35, 35], [-30, 30]],
  Neck: [trunk, [-40, 35], [-40, 40], [-28, 28]],
  Head: [trunk, [-45, 25], [-55, 55], [-26, 26]],
  Shoulder: [arm, [-30, 30], [-35, 30], [-15, 45]],
  Arm: [arm, [-110, 90], [-130, 60], [-100, 100]],
  Elbow: [arm, [-85, 85], [-150, 3], [-20, 35]], // bends forwards only
  Wrist: [arm, [-90, 80], [-40, 40], [-75, 75]],
  Thigh: [trunk, [-125, 30], [-45, 45], [-30, 65]],
  Knee: [trunk, [-3, 150], [-30, 30], [-12, 12]], // bends backwards only
  Ankle: [foot, [-45, 50], [-30, 30], [-25, 20]],
  Toe: [foot, [-35, 40], [-10, 10], [-10, 10]],
  Thumb_01: [arm, [-50, 45], [-45, 30], [-40, 35]],
  Thumb_02: [arm, [-25, 40], [-25, 60], [-25, 25]],
  Thumb_03: [arm, [-25, 40], [-25, 60], [-25, 25]],
  Index_01: [arm, [-20, 25], [-20, 25], [-95, 30]],
  Index_02: [arm, [-10, 20], [-10, 32], [-120, 5]],
  Index_03: [arm, [-10, 20], [-10, 32], [-115, 10]],
  Middle_01: [arm, [-20, 25], [-25, 15], [-95, 30]],
  Middle_02: [arm, [-15, 10], [-20, 12], [-125, 5]],
  Middle_03: [arm, [-15, 10], [-20, 12], [-115, 10]],
  Ring_01: [arm, [-35, 15], [-35, 15], [-95, 30]],
  Ring_02: [arm, [-40, 6], [-45, 10], [-120, 5]],
  Ring_03: [arm, [-40, 6], [-45, 10], [-115, 10]],
  Pinky_01: [arm, [-50, 15], [-45, 20], [-95, 35]],
  Pinky_02: [arm, [-70, 6], [-65, 12], [-110, 5]],
  Pinky_03: [arm, [-70, 6], [-65, 12], [-110, 10]],
};

const DEG = Math.PI / 180, TURN = 2 * Math.PI;
const D = new THREE.Quaternion(), q = new THREE.Quaternion(), tw = new THREE.Quaternion(), v = new THREE.Vector3();

// The joint's turn from rest as [x, y, z] radians (twist on the bone's own axis, swing on the others).
// frame: the parent's rotation at rest, in her axes.
function read(axis, right, local, rest, frame) {
  D.copy(frame).multiply(local).multiply(q.copy(rest).invert()).multiply(q.copy(frame).invert());
  if (right) D.set(D.x, -D.y, -D.z, D.w);
  const c = [D.x, D.y, D.z][axis], len = Math.hypot(c, D.w);
  tw.set(0, 0, 0, 1);
  if (len > 1e-9) { tw.w = D.w / len; tw["xyz"[axis]] = c / len; }
  if (tw.w < 0) tw.set(-tw.x, -tw.y, -tw.z, -tw.w);
  const twist = 2 * Math.atan2(tw["xyz"[axis]], tw.w);
  D.multiply(q.copy(tw).invert());
  if (D.w < 0) D.set(-D.x, -D.y, -D.z, -D.w);
  const s = Math.hypot(D.x, D.y, D.z), k = s < 1e-9 ? 2 : 2 * Math.atan2(s, D.w) / s;
  const out = [D.x * k, D.y * k, D.z * k];
  out[axis] = twist;
  return out;
}
function write(axis, right, turn, rest, frame, local) {
  tw.set(0, 0, 0, Math.cos(turn[axis] / 2));
  tw["xyz"[axis]] = Math.sin(turn[axis] / 2);
  v.fromArray(turn).setComponent(axis, 0);
  const angle = v.length();
  D.setFromAxisAngle(angle > 1e-9 ? v.divideScalar(angle) : v.set(1, 0, 0), angle).multiply(tw);
  if (right) D.set(D.x, -D.y, -D.z, D.w);
  return local.copy(frame).invert().multiply(D).multiply(frame).multiply(rest).normalize();
}

// The local rotation that turns a bone from rest by `degrees` ([x, y, z] as in LIMITS).
export function turnTo(name, degrees, rest, frame) {
  const m = /^(\w+?)(?:_([LR]))?$/.exec(name), axis = LIMITS[m?.[1]]?.[0] ?? X;
  return write(axis, m?.[2] === "R", degrees.map(n => n * DEG), rest, frame, new THREE.Quaternion());
}

// The same turn said another way round (a full turn more or less), nearest to where it was: dragged
// well past a limit it stays at that limit rather than jumping to the other one.
function follow(axis, turn, last) {
  if (!last) return turn;
  const out = [...turn];
  out[axis] += TURN * Math.round((last[axis] - turn[axis]) / TURN);
  const [a, b] = [0, 1, 2].filter(i => i !== axis), len = Math.hypot(turn[a], turn[b]);
  if (len > 1e-6) {
    let best = Infinity;
    for (const n of [-1, 0, 1]) {
      const k = 1 + n * TURN / len, d = Math.hypot(turn[a] * k - last[a], turn[b] * k - last[b]);
      if (d < best - 1e-9) { best = d; out[a] = turn[a] * k; out[b] = turn[b] * k; }
    }
  }
  return out;
}

// Keeps `local` (changed in place) within the bone's limits, or within the pose it started from where
// that already goes further. `was`: the bone's rotation before this change; `last`: what the previous
// call of the same drag returned. Returns the turn asked for, or null for a bone with no limits.
export function limitTurn(name, local, { rest, frame, base, was }, last = null) {
  const m = /^(\w+?)(?:_([LR]))?$/.exec(name), row = LIMITS[m?.[1]];
  if (!row || !rest || !frame) return null;
  const [axis, ...ranges] = row, right = m[2] === "R";
  const asked = follow(axis, read(axis, right, local, rest, frame), last ?? read(axis, right, was, rest, frame));
  const from = read(axis, right, base, rest, frame);
  const held = asked.map((n, i) => THREE.MathUtils.clamp(n, Math.min(ranges[i][0] * DEG, from[i]), Math.max(ranges[i][1] * DEG, from[i])));
  if (held.some((n, i) => Math.abs(n - asked[i]) > 1e-6)) write(axis, right, held, rest, frame, local);
  return asked;
}
