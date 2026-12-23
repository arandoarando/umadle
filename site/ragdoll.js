// Ragdoll (free mode): an uma goes limp, flops to the floor, and can be picked up and thrown about by
// whichever part of her is pressed. A shared stage's viewer runs it too.
//
// Her body is 15 rigid parts (PARTS) held together at the joints, each joint kept to how far it really
// turns. It's position-based dynamics in many small steps (Müller et al., "Detailed Rigid Body
// Simulation with Extended Position Based Dynamics"), worked out in her model's own space, so any
// size, tilt or Tall uma is the same sum: gravity and the floor are turned into her space instead.
// What each part weighs up against (its shape) is measured from her own mesh, once per model.
// She goes to sleep once she's lying still, and then costs only the writing of her bones.
//
// Like the pose layer (pose.js) this sits over whatever animates her: apply() writes her limp bones over
// the animated ones after the mixers (and the pose), and lift() puts those back before they run again.
import * as THREE from "three";

const PARTS = [
  // name, bone, parent part, mass
  ["pelvis", "Hip", null, 7], ["torso", "Waist", "pelvis", 10], ["head", "Neck", "torso", 5],
  ...["L", "R"].flatMap(s => [
    [`arm${s}`, `Arm_${s}`, "torso", 2.4], [`fore${s}`, `Elbow_${s}`, `arm${s}`, 1.8], [`hand${s}`, `Wrist_${s}`, `fore${s}`, 1],
    [`thigh${s}`, `Thigh_${s}`, "pelvis", 5], [`shin${s}`, `Knee_${s}`, `thigh${s}`, 3], [`foot${s}`, `Ankle_${s}`, `shin${s}`, 1.4],
  ]),
];
// Bones that go limp with her: the parts' own, and the ones between and beyond them.
const HELD = /^(Position|Hip|UpBody_Ctrl|Waist|Spine|Chest|Neck|Head|(Shoulder|Arm|Elbow|Wrist|Thigh|Knee|Ankle|Ankle_offset|Toe|Toe_offset|ArmRoll|ShoulderRoll|(Thumb|Index|Middle|Ring|Pinky)_0[1-3])_[LR])$/;
const FINGER = /^(Thumb|Index|Middle|Ring|Pinky)_/;
// Parts that keep out of each other (joined ones and the ones beside them are left out).
const APART = [["handL", "handR"], ["foreL", "foreR"], ["thighL", "thighR"], ["shinL", "shinR"], ["footL", "footR"],
  ...["L", "R"].flatMap(s => ["torso", "pelvis", "head", "thighL", "thighR"].flatMap(p => [[`hand${s}`, p], [`fore${s}`, p]])),
  ...["L", "R"].flatMap(s => [[`arm${s}`, "torso"], [`shin${s}`, "torso"], [`shin${s}`, "head"], [`thigh${s}`, "torso"]])];

const DEG = Math.PI / 180, TAU = Math.PI * 2;
export const GRAVITY = 9, MAX_SPEED = 9, MAX_SPIN = 30, FRICTION = 0.75, GRAB_GIVE = 1.2e-5;
const FALL_BLEND = 0.18, RISE = 0.45; // seconds: into the ragdoll from her dance, and back
const FAR = 7; // how far from her spot she can be thrown

const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = THREE.MathUtils.clamp;

// --- A part's sums -----------------------------------------------------------------------------------
// Scratch for rotate(): a vector by a part's rotation, or back.
export let X = 0, Y = 0, Z = 0;
export function rotate(b, x, y, z) {
  const { qx, qy, qz, qw } = b, tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  X = x + qw * tx + qy * tz - qz * ty; Y = y + qw * ty + qz * tx - qx * tz; Z = z + qw * tz + qx * ty - qy * tx;
}
function unrotate(b, x, y, z) {
  const qx = -b.qx, qy = -b.qy, qz = -b.qz, qw = b.qw, tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  X = x + qw * tx + qy * tz - qz * ty; Y = y + qw * ty + qz * tx - qx * tz; Z = z + qw * tz + qx * ty - qy * tx;
}
function turn(b, x, y, z) { // by a small rotation vector
  const { qx, qy, qz, qw } = b;
  x *= 0.5; y *= 0.5; z *= 0.5;
  const nx = qx + x * qw + y * qz - z * qy, ny = qy + y * qw + z * qx - x * qz, nz = qz + z * qw + x * qy - y * qx, nw = qw - x * qx - y * qy - z * qz;
  const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
  b.qx = nx * l; b.qy = ny * l; b.qz = nz * l; b.qw = nw * l;
}
// How readily it gives at offset r along n (r and n in her space).
function give(b, rx, ry, rz, nx, ny, nz) {
  unrotate(b, ry * nz - rz * ny, rz * nx - rx * nz, rx * ny - ry * nx);
  return b.im + X * X * b.ix + Y * Y * b.iy + Z * Z * b.iz;
}
function push(b, rx, ry, rz, px, py, pz) {
  b.x += px * b.im; b.y += py * b.im; b.z += pz * b.im;
  spin(b, ry * pz - rz * py, rz * px - rx * pz, rx * py - ry * px);
}
function spin(b, x, y, z) {
  unrotate(b, x, y, z);
  rotate(b, X * b.ix, Y * b.iy, Z * b.iz);
  turn(b, X, Y, Z);
}
// Turns b against a by `angle` about n, each as readily as it goes.
function twist(a, b, nx, ny, nz, angle) {
  unrotate(a, nx, ny, nz); const wa = X * X * a.ix + Y * Y * a.iy + Z * Z * a.iz;
  unrotate(b, nx, ny, nz); const wb = X * X * b.ix + Y * Y * b.iy + Z * Z * b.iz;
  const k = angle / (wa + wb || 1);
  spin(a, nx * k, ny * k, nz * k);
  spin(b, -nx * k, -ny * k, -nz * k);
}

// --- Her body, measured from her model ---------------------------------------------------------------
function measure(model) {
  let skeleton = null, bones = new Map();
  const skins = [];
  model.traverse(o => {
    if (o.isBone && !bones.has(o.name)) bones.set(o.name, o);
    if (o.isSkinnedMesh && !o.userData.outline) { skins.push(o); if (!skeleton || o.skeleton.bones.length > skeleton.bones.length) skeleton = o.skeleton; }
  });
  const space = bones.get("Position")?.parent;
  if (!space || !skeleton) return null;
  // Where every bone is in the model's T pose.
  const bind = new Map(), m = new THREE.Matrix4();
  for (const { skeleton: s } of skins) s.bones.forEach((bone, i) => {
    if (bind.has(bone.name)) return;
    m.copy(s.boneInverses[i]).invert();
    const at = { p: v(), q: new THREE.Quaternion() };
    m.decompose(at.p, at.q, v());
    bind.set(bone.name, at);
  });
  if (PARTS.some(([, bone]) => !bones.has(bone) || !bind.has(bone))) return null;
  const partOf = new Map(PARTS.map(([, bone], i) => [bone, i]));
  // Her own flesh by part: hair, skirt and tail (the springs) aren't what she lies on.
  const points = PARTS.map(() => []), hair = [], p = v();
  for (const o of skins) {
    const { position, skinIndex, skinWeight } = o.geometry.attributes, every = Math.max(1, Math.floor(position.count / 5000));
    const owner = o.skeleton.bones.map(bone => {
      for (let b = bone; b && b !== space; b = b.parent) {
        if (/^Sp_.*Hair/i.test(b.name)) return -2;
        if (/^Sp_|_Ear|^Ear|^Tail/.test(b.name)) return -1;
        if (partOf.has(b.name)) return partOf.get(b.name);
      }
      return -1;
    });
    for (let i = 0; i < position.count; i += every) {
      let best = 0, w = -1;
      for (let k = 0; k < 4; k++) if (skinWeight.getComponent(i, k) > w) { w = skinWeight.getComponent(i, k); best = skinIndex.getComponent(i, k); }
      const part = owner[best];
      if (part !== -1) (part < 0 ? hair : points[part]).push(p.fromBufferAttribute(position, i).applyMatrix4(o.bindMatrix).clone());
    }
  }
  const height = bind.get("Head").p.y;
  // Her fringe and the hair close round her head do hold it off the floor; the lengths of it don't.
  const head = points[PARTS.findIndex(q => q[0] === "head")], middle = new THREE.Box3().setFromPoints(head).getCenter(v());
  const skull = Math.max(0, ...head.map(q => q.distanceTo(middle))) * 1.06;
  for (const q of hair) if (q.distanceTo(middle) < skull) head.push(q);
  const parts = PARTS.map(([name, bone, parent, mass], i) => {
    const joint = bind.get(bone).p, next = PARTS.findIndex(q => q[2] === name && name !== "pelvis" && name !== "torso");
    const end = next >= 0 ? bind.get(PARTS[next][1]).p : name === "torso" ? bind.get("Neck").p : null;
    const list = points[i];
    if (list.length < 8) for (const s of [-1, 1]) for (const a of ["x", "y", "z"]) { const c = (end ?? joint).clone(); c[a] += s * height * 0.03; list.push(c, joint.clone()); }
    const box = new THREE.Box3().setFromPoints(list), at = box.getCenter(v()), size = box.getSize(v()).multiplyScalar(0.5);
    // The corners she lies on: the furthest point each way, 26 ways round.
    const corners = new Set();
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      if (!x && !y && !z) continue;
      let far = -Infinity, pick = null;
      for (const q of list) { const d = q.x * x + q.y * y + q.z * z; if (d > far) { far = d; pick = q; } }
      corners.add(pick);
    }
    // A capsule inside it, for parts that keep apart and for being picked up by.
    const a = end ? joint.clone() : at.clone(), b = end ? end.clone() : at.clone(), line = b.clone().sub(a), off = v();
    const away = list.map(q => { const t = line.lengthSq() ? clamp(off.copy(q).sub(a).dot(line) / line.lengthSq(), 0, 1) : 0; return off.copy(q).sub(a).addScaledVector(line, -t).length(); }).sort((s, t) => s - t);
    const radius = Math.max(away[Math.floor(away.length * (end ? 0.6 : 0.5))], height * 0.02);
    const solid = Math.max(height * 0.035, 0.01), hx = Math.max(size.x, solid), hy = Math.max(size.y, solid), hz = Math.max(size.z, solid);
    return { name, bone, parent: PARTS.findIndex(q => q[0] === parent), mass, at, joint: joint.clone().sub(at), radius,
      a: a.sub(at), b: b.sub(at), corners: [...corners].map(c => c.clone().sub(at)), reach: Math.max(...[...corners].map(c => c.distanceTo(at))),
      inertia: [hy * hy + hz * hz, hx * hx + hz * hz, hx * hx + hy * hy].map(n => 3 / (mass * n)) };
  });
  // Bones top down, each with its place in the T pose under its parent.
  const held = [], q = new THREE.Quaternion();
  const walk = (bone, up) => {
    let row = up;
    if (bone.isBone && HELD.test(bone.name) && bind.has(bone.name)) {
      const own = bind.get(bone.name), over = up >= 0 ? bind.get(held[up].bone.name) : { p: v(), q: new THREE.Quaternion() };
      q.copy(over.q).invert();
      held.push({ bone, up, part: partOf.get(bone.name) ?? -1, bind: own.q, finger: FINGER.test(bone.name),
        rest: { p: own.p.clone().sub(over.p).applyQuaternion(q), q: q.clone().multiply(own.q), s: v(1, 1, 1) },
        was: { p: v(), q: new THREE.Quaternion(), s: v() }, from: { p: v(), q: new THREE.Quaternion(), s: v() }, world: new THREE.Quaternion() });
      row = held.length - 1;
    }
    for (const child of bone.children) if (child.isBone) walk(child, row);
  };
  walk(bones.get("Position"), -1);
  return { model, space, parts, held, height, hipY: bind.get("Hip").p.y, skins, meshes: null };
}

// How far each joint turns, in the T pose's own directions (x to her left, y up, z forward).
function jointsOf(body) {
  const { parts } = body, at = name => parts.findIndex(p => p.name === name), out = [];
  const dir = (x, y, z) => { const n = v(x, y, z).normalize(); return [n.x, n.y, n.z]; };
  const add = (name, limits) => {
    const b = at(name), a = parts[b].parent, joint = parts[b].joint.clone().add(parts[b].at);
    out.push({ a, b, ra: joint.clone().sub(parts[a].at), rb: parts[b].joint, drag: 3, ...limits });
  };
  // cone: her limb's direction (axis) stays within `wide` of `mid`; twist: how far it rolls about itself.
  add("torso", { axis: dir(0, 1, 0), mid: dir(0, 1, 0.25), wide: 34 * DEG, side: dir(1, 0, 0), roll: 28 * DEG, drag: 6 });
  add("head", { axis: dir(0, 1, 0), mid: dir(0, 1, 0.12), wide: 42 * DEG, side: dir(1, 0, 0), roll: 45 * DEG, drag: 6 });
  for (const [s, k] of [["L", 1], ["R", -1]]) {
    add(`arm${s}`, { axis: dir(k, 0, 0), mid: dir(k * 0.75, -0.2, 0.55), wide: 98 * DEG, side: dir(0, 1, 0), roll: 60 * DEG });
    // hinge: she bends about this one line, from `low` to `high` (the forearm and shin may roll a little too).
    add(`fore${s}`, { hinge: dir(0, -k, 0), slack: 10 * DEG, axis: dir(k, 0, 0), low: 0, high: 138 * DEG });
    add(`hand${s}`, { axis: dir(k, 0, 0), mid: dir(k, 0, 0), wide: 58 * DEG, side: dir(0, 1, 0), roll: 40 * DEG });
    add(`thigh${s}`, { axis: dir(0, -1, 0), mid: dir(k * 0.22, -0.72, 0.62), wide: 62 * DEG, side: dir(1, 0, 0), roll: 38 * DEG });
    add(`shin${s}`, { hinge: dir(1, 0, 0), slack: 6 * DEG, axis: dir(0, -1, 0), low: 0, high: 142 * DEG });
    add(`foot${s}`, { axis: dir(0, -1, 0), mid: dir(0, -1, -0.15), wide: 36 * DEG, side: dir(1, 0, 0), roll: 18 * DEG });
  }
  return out;
}

// Her measured body, once per model.
const bodies = new WeakMap();
export function bodyOf(model) {
  if (!bodies.has(model)) {
    const body = measure(model);
    if (body) {
      body.joints = jointsOf(body);
      const at = name => body.parts.findIndex(p => p.name === name);
      // Never held further apart than they are in the T pose (a mini's head rests on her shoulders).
      body.apart = APART.map(([a, b]) => {
        const p = body.parts[at(a)], q = body.parts[at(b)], gap = segments(p.a.x + p.at.x, p.a.y + p.at.y, p.a.z + p.at.z, p.b.x + p.at.x, p.b.y + p.at.y, p.b.z + p.at.z,
          q.a.x + q.at.x, q.a.y + q.at.y, q.a.z + q.at.z, q.b.x + q.at.x, q.b.y + q.at.y, q.b.z + q.at.z);
        return { a: at(a), b: at(b), r: Math.min((p.radius + q.radius) * 0.92, gap * 0.95) };
      }).filter(p => p.r > 0.004);
    }
    bodies.set(model, body);
  }
  return bodies.get(model);
}

// --- The steps -----------------------------------------------------------------------------------
export function solveJoints(s) {
  const { parts } = s;
  for (const j of s.body.joints) {
    const a = parts[j.a], b = parts[j.b];
    // The two ends meet.
    rotate(a, j.ra.x, j.ra.y, j.ra.z); let ax = X, ay = Y, az = Z;
    rotate(b, j.rb.x, j.rb.y, j.rb.z); let bx = X, by = Y, bz = Z;
    let dx = b.x + bx - a.x - ax, dy = b.y + by - a.y - ay, dz = b.z + bz - a.z - az;
    const gap = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (gap > 1e-9) {
      dx /= gap; dy /= gap; dz /= gap;
      const k = gap / (give(a, ax, ay, az, dx, dy, dz) + give(b, bx, by, bz, dx, dy, dz));
      push(a, ax, ay, az, dx * k, dy * k, dz * k);
      push(b, bx, by, bz, -dx * k, -dy * k, -dz * k);
    }
    if (j.hinge) {
      // Both sides' hinges stay in line.
      rotate(a, ...j.hinge); let hx = X, hy = Y, hz = Z;
      rotate(b, ...j.hinge); const kx = X, ky = Y, kz = Z;
      let nx = hy * kz - hz * ky, ny = hz * kx - hx * kz, nz = hx * ky - hy * kx;
      const sin = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (sin > 1e-7) { const off = Math.atan2(sin, hx * kx + hy * ky + hz * kz); if (off > j.slack) twist(a, b, nx / sin, ny / sin, nz / sin, off - j.slack); }
      // And she bends no further than an elbow or knee does.
      rotate(a, ...j.hinge); hx = X; hy = Y; hz = Z;
      rotate(a, ...j.axis); ax = X; ay = Y; az = Z;
      rotate(b, ...j.axis); bx = X; by = Y; bz = Z;
      nx = ay * bz - az * by; ny = az * bx - ax * bz; nz = ax * by - ay * bx;
      const bend = Math.atan2(nx * hx + ny * hy + nz * hz, ax * bx + ay * by + az * bz), over = bend < -Math.PI / 2 - 0.4 ? bend + TAU - j.high : bend > j.high ? bend - j.high : bend < j.low ? bend - j.low : 0;
      if (over) twist(a, b, hx, hy, hz, over);
      continue;
    }
    rotate(a, ...j.mid); ax = X; ay = Y; az = Z;
    rotate(b, ...j.axis); bx = X; by = Y; bz = Z;
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const sin = Math.sqrt(nx * nx + ny * ny + nz * nz), cos = ax * bx + ay * by + az * bz, swing = Math.atan2(sin, cos);
    if (sin > 1e-7 && swing > j.wide) twist(a, b, nx / sin, ny / sin, nz / sin, swing - j.wide);
    // How far she's rolled about the limb: her side against the parent's, both seen along the line between them.
    rotate(a, ...j.axis); nx = X + bx; ny = Y + by; nz = Z + bz;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < 0.35) continue; // folded right back: a roll means nothing there
    nx /= l; ny /= l; nz /= l;
    rotate(a, ...j.side); let u = X * nx + Y * ny + Z * nz; ax = X - nx * u; ay = Y - ny * u; az = Z - nz * u;
    rotate(b, ...j.side); u = X * nx + Y * ny + Z * nz; bx = X - nx * u; by = Y - ny * u; bz = Z - nz * u;
    const roll = Math.atan2((ay * bz - az * by) * nx + (az * bx - ax * bz) * ny + (ax * by - ay * bx) * nz, ax * bx + ay * by + az * bz);
    if (Math.abs(roll) > j.roll) twist(a, b, nx, ny, nz, roll - Math.sign(roll) * j.roll);
  }
}
function solveFloor(s, h) {
  const { plane, parts } = s, deep = 1.6 * h * 2; // out of the floor at a walking pace, not in a jump
  for (const b of parts) {
    const high = b.x * plane.x + b.y * plane.y + b.z * plane.z + plane.d;
    if (high > b.part.reach) continue;
    const { corners } = b.part;
    for (let i = 0; i < corners.length; i++) {
      const c = corners[i];
      rotate(b, c.x, c.y, c.z);
      const rx = X, ry = Y, rz = Z, depth = -((b.x + rx) * plane.x + (b.y + ry) * plane.y + (b.z + rz) * plane.z + plane.d);
      if (depth <= 0) continue;
      s.touching = true;
      const k = Math.min(depth, Math.max(deep, depth * 0.25)) / give(b, rx, ry, rz, plane.x, plane.y, plane.z);
      push(b, rx, ry, rz, plane.x * k, plane.y * k, plane.z * k);
      // Friction: the corner stays where it was a moment ago, as far as her weight on it holds.
      rotate(b, c.x, c.y, c.z);
      const nx = X, ny = Y, nz = Z;
      const { qx, qy, qz, qw } = b;
      b.qx = b.ox; b.qy = b.oy; b.qz = b.oz; b.qw = b.ow;
      rotate(b, c.x, c.y, c.z);
      b.qx = qx; b.qy = qy; b.qz = qz; b.qw = qw;
      let dx = b.x + nx - b.px - X, dy = b.y + ny - b.py - Y, dz = b.z + nz - b.pz - Z;
      const up = dx * plane.x + dy * plane.y + dz * plane.z;
      dx -= up * plane.x; dy -= up * plane.y; dz -= up * plane.z;
      const slid = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (slid < 1e-9) continue;
      dx /= slid; dy /= slid; dz /= slid;
      const f = Math.min(slid / give(b, nx, ny, nz, dx, dy, dz), k * FRICTION);
      push(b, nx, ny, nz, -dx * f, -dy * f, -dz * f);
    }
  }
}
function solveApart(s) {
  const { parts } = s;
  for (const pair of s.body.apart) {
    const a = parts[pair.a], b = parts[pair.b], pa = a.part, pb = b.part;
    const cx = b.x - a.x, cy = b.y - a.y, cz = b.z - a.z, near = pa.reach + pb.reach;
    if (cx * cx + cy * cy + cz * cz > near * near) continue;
    rotate(a, pa.a.x, pa.a.y, pa.a.z); const ax = X + a.x, ay = Y + a.y, az = Z + a.z;
    rotate(a, pa.b.x, pa.b.y, pa.b.z); const bx = X + a.x, by = Y + a.y, bz = Z + a.z;
    rotate(b, pb.a.x, pb.a.y, pb.a.z); const dx = X + b.x, dy = Y + b.y, dz = Z + b.z;
    rotate(b, pb.b.x, pb.b.y, pb.b.z);
    const gap = segments(ax, ay, az, bx, by, bz, dx, dy, dz, X + b.x, Y + b.y, Z + b.z);
    if (gap >= pair.r || gap < 1e-6) continue;
    const nx = (Q[3] - Q[0]) / gap, ny = (Q[4] - Q[1]) / gap, nz = (Q[5] - Q[2]) / gap;
    const rx = Q[0] - a.x, ry = Q[1] - a.y, rz = Q[2] - a.z, tx = Q[3] - b.x, ty = Q[4] - b.y, tz = Q[5] - b.z;
    const k = (pair.r - gap) * 0.5 / (give(a, rx, ry, rz, nx, ny, nz) + give(b, tx, ty, tz, nx, ny, nz));
    push(a, rx, ry, rz, -nx * k, -ny * k, -nz * k);
    push(b, tx, ty, tz, nx * k, ny * k, nz * k);
  }
}
export function substep(s, h) {
  const { parts, plane, grab } = s, g = GRAVITY / plane.scale * h, top = MAX_SPEED / plane.scale;
  const air = Math.exp(-0.25 * h), still = Math.exp(-(s.touching ? 3 + s.calm * 6 : 1.2) * h);
  s.touching = false;
  for (const b of parts) {
    b.vx = (b.vx - plane.x * g) * air; b.vy = (b.vy - plane.y * g) * air; b.vz = (b.vz - plane.z * g) * air;
    b.wx *= still; b.wy *= still; b.wz *= still;
    const speed = Math.hypot(b.vx, b.vy, b.vz), w = Math.hypot(b.wx, b.wy, b.wz);
    if (speed > top) { const k = top / speed; b.vx *= k; b.vy *= k; b.vz *= k; }
    if (w > MAX_SPIN) { const k = MAX_SPIN / w; b.wx *= k; b.wy *= k; b.wz *= k; }
    b.px = b.x; b.py = b.y; b.pz = b.z; b.ox = b.qx; b.oy = b.qy; b.oz = b.qz; b.ow = b.qw;
    b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
    turn(b, b.wx * h, b.wy * h, b.wz * h);
  }
  if (grab) {
    const b = parts[grab.part];
    rotate(b, grab.at.x, grab.at.y, grab.at.z);
    const rx = X, ry = Y, rz = Z;
    let dx = grab.to.x - b.x - rx, dy = grab.to.y - b.y - ry, dz = grab.to.z - b.z - rz;
    const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (far > 1e-7) {
      dx /= far; dy /= far; dz /= far;
      const k = Math.min(far, top * 1.3 * h + far * 0.02) / (give(b, rx, ry, rz, dx, dy, dz) + GRAB_GIVE / (h * h));
      push(b, rx, ry, rz, dx * k, dy * k, dz * k);
    }
  }
  solveJoints(s);
  solveApart(s);
  solveFloor(s, h);
  let fast = 0;
  for (const b of parts) {
    b.vx = (b.x - b.px) / h; b.vy = (b.y - b.py) / h; b.vz = (b.z - b.pz) / h;
    // The turn since the step began, as a spin.
    const { ox, oy, oz, ow, qx, qy, qz, qw } = b, k = (qw * ow + qx * ox + qy * oy + qz * oz < 0 ? -2 : 2) / h;
    b.wx = k * (-qw * ox + qx * ow - qy * oz + qz * oy); b.wy = k * (-qw * oy + qx * oz + qy * ow - qz * ox); b.wz = k * (-qw * oz - qx * oy + qy * ox + qz * ow);
    fast = Math.max(fast, Math.hypot(b.vx, b.vy, b.vz) / s.body.height, Math.hypot(b.wx, b.wy, b.wz) * 0.12);
  }
  // Joints aren't oiled: neighbours lose their spin against each other.
  for (const j of s.body.joints) {
    const a = parts[j.a], b = parts[j.b], k = Math.min(1, j.drag * h) * 0.5;
    const dx = (b.wx - a.wx) * k, dy = (b.wy - a.wy) * k, dz = (b.wz - a.wz) * k;
    a.wx += dx * 0.5; a.wy += dy * 0.5; a.wz += dz * 0.5; b.wx -= dx; b.wy -= dy; b.wz -= dz;
  }
  return fast;
}

// Her parts, still, as her bones are now (her model's matrices must be up to date).
const m = new THREE.Matrix4(), inverse = new THREE.Matrix4(), p1 = v(), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), s1 = v();
export function partsNow(body, space = body.space.matrixWorld) {
  inverse.copy(space).invert();
  return body.parts.map(part => {
    const bone = body.held.find(h => h.part >= 0 && body.parts[h.part] === part);
    m.multiplyMatrices(inverse, bone.bone.matrixWorld).decompose(p1, q1, s1);
    q1.multiply(q2.copy(bone.bind).invert()).normalize();
    const at = part.joint.clone().applyQuaternion(q1);
    return { x: p1.x - at.x, y: p1.y - at.y, z: p1.z - at.z, qx: q1.x, qy: q1.y, qz: q1.z, qw: q1.w, px: 0, py: 0, pz: 0, ox: 0, oy: 0, oz: 0, ow: 1,
      vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, im: 1 / part.mass, ix: part.inertia[0], iy: part.inertia[1], iz: part.inertia[2], part };
  });
}

export function createRagdolls(app) {
  // app: stageEntries(), slotOf(entry), shadowOf(idx), camera(), canvas, controls(), blocked(e), solids(), groundUnder(point),
  // onTap(idx, e), onChange(), onGrab(on)
  const states = new WeakMap(); // stage entry → her ragdoll
  const pending = new Map(); // slot → a saved lie, for an uma still on her way
  let pendingUntil = 0, live = 0, hold = null; // live: how many there are (a quick way out when none)

  const entries = () => app.stageEntries();
  const stateAt = idx => { const e = entries()[idx]; return e ? states.get(e) ?? null : null; };
  const isLimp = idx => idx !== null && idx !== undefined && (!!stateAt(idx) && !stateAt(idx).rising || pending.has(idx));
  const all = function* () { if (live) for (const e of entries()) { const s = states.get(e); if (s) yield s; } };

  // --- Going limp, and getting up ------------------------------------------------------------------
  function start(idx, saved = null) {
    const entry = entries()[idx];
    if (!entry || idx < 0) return false;
    let s = states.get(entry);
    if (s && !s.rising) return true;
    if (s) { liftOne(s); leave(s); }
    if (!s) { s = { entry }; states.set(entry, s); live++; }
    Object.assign(s, { model: null, body: null, parts: null, saved, rising: null, t: 0, left: 0, still: 0, calm: 0, asleep: false, wrote: s.wrote ?? false, grab: null, floor: null, plane: null });
    return true;
  }
  function stop(idx, now = false) {
    pending.delete(idx);
    const s = stateAt(idx);
    if (!s) return;
    if (hold?.state === s) letGo();
    if (now || !s.body) return drop(s);
    for (const row of s.body.held) { row.from.p.copy(row.bone.position); row.from.q.copy(row.bone.quaternion); row.from.s.copy(row.bone.scale); }
    s.rising = { t: 0 };
  }
  function drop(s) {
    liftOne(s);
    leave(s);
    states.delete(s.entry);
    if (!--live) app.canvas.classList.remove("limp-uma");
  }
  function leave(s) { // her model's no longer limp
    if (!s.model) return;
    delete s.model.userData.limpFloor;
    for (const [mesh, culled] of s.culled ?? []) mesh.frustumCulled = culled;
    s.culled = null;
    const shadow = app.shadowOf(app.slotOf(s.entry)), stage = s.entry.uma;
    if (shadow && stage) { shadow.position.x = stage.position.x; shadow.position.z = stage.position.z; }
  }
  function stopAll() {
    pending.clear();
    entries().forEach((entry, idx) => { if (states.has(entry)) stop(idx, true); });
  }

  function begin(s) {
    const model = s.entry.uma, body = bodyOf(model);
    if (!body) { drop(s); return false; }
    const old = s.parts && s.body ? pack(s) : null, was = old && { x: s.parts[0].x, z: s.parts[0].z }; // an outfit or size swap: she lies as she lay, and where
    leave(s);
    Object.assign(s, { model, body, asleep: false, still: 0, calm: 0, wrote: false });
    save(s);
    for (const row of body.held) { row.from.p.copy(row.was.p); row.from.q.copy(row.was.q); row.from.s.copy(row.was.s); }
    model.updateWorldMatrix(true, true);
    inverse.copy(body.space.matrixWorld).invert();
    s.parts = partsNow(body);
    const lie = old ?? s.saved;
    s.saved = null;
    if (lie) unpack(s, lie);
    if (was) { const dx = was.x - s.parts[0].x, dz = was.z - s.parts[0].z; for (const b of s.parts) { b.x += dx; b.z += dz; } }
    // Every model in the film or on screen draws her wherever she's been dragged.
    s.culled = [];
    model.traverse(o => { if (o.isSkinnedMesh) { s.culled.push([o, o.frustumCulled]); o.frustumCulled = false; } });
    s.t = lie ? 1 : 0;
    ground(s);
    // Put the joints right before anything moves (her dance may have stretched them).
    for (let i = 0; i < 12; i++) solveJoints(s);
    if (lie && !old) s.asleep = true; // just as she was saved
    // A push the way she's leaning, so nobody just stands there.
    if (!lie) {
      const a = Math.random() * TAU, k = body.height * 0.5;
      for (const b of s.parts) { const high = b.y / body.height; b.vx = Math.cos(a) * k * high; b.vz = Math.sin(a) * k * high; }
    }
    app.onChange?.();
    return true;
  }

  // The floor and gravity in her model's space, from where it stands now.
  function ground(s) {
    const e = s.body.space.matrixWorld.elements;
    s.floor ??= Math.min(0, s.entry.uma.position.y);
    const [ax, ay, az] = [e[1], e[5], e[9]], len = Math.max(Math.hypot(ax, ay, az), 0.05), d = (e[13] - s.floor) / len;
    const was = s.plane;
    s.plane = { x: ax / len, y: ay / len, z: az / len, d, scale: len };
    if (was && (Math.abs(was.x - s.plane.x) + Math.abs(was.z - s.plane.z) > 1e-3 || Math.abs(was.d - d) > 1e-3 || Math.abs(was.scale - len) > 1e-3)) wake(s);
  }
  // A raised part of the stage she was standing on (a platform, a car) holds her up as well.
  function findGround(s) {
    const high = s.entry.uma.position.y > 0.02 || s.floor > 0.02;
    if (!high) return;
    const b = s.parts[0];
    p1.set(b.x, b.y, b.z).applyMatrix4(s.body.space.matrixWorld);
    const y = app.groundUnder?.(p1);
    const floor = Number.isFinite(y) ? Math.max(0, y) : 0;
    if (Math.abs(floor - s.floor) > 0.005) { s.floor = floor; ground(s); wake(s); }
  }
  const wake = s => { s.asleep = false; s.still = 0; s.calm = 0; };

  function step(s, dt, fine = true) {
    if (s.asleep || !s.parts) return;
    const h = fine ? 1 / 600 : 1 / 360;
    s.left = Math.min(s.left + dt, 1 / 15);
    let fast = 0, any = false;
    while (s.left >= h) { s.left -= h; fast = Math.max(fast, substep(s, h)); any = true; }
    if (!any) return;
    const b0 = s.parts[0];
    if (!Number.isFinite(b0.x + b0.y + b0.z + b0.qw)) { console.warn("Ragdoll reset"); s.parts = null; s.model = null; return; }
    // Never thrown out of reach.
    const far = FAR / s.plane.scale, away = Math.hypot(b0.x, b0.z);
    if (away > far && !s.grab) { const k = far / away - 1, dx = b0.x * k, dz = b0.z * k; for (const b of s.parts) { b.x += dx; b.z += dz; b.vx *= 0.5; b.vz *= 0.5; } }
    // Asleep once she's lain still; the longer she's been on the floor, the sooner she settles.
    if (s.grab || !s.touching) { s.still = s.calm = 0; return; }
    s.calm = Math.min(5, s.calm + dt);
    s.still = fast < (s.calm > 4 ? 1 : 0.05 + s.calm * 0.05) ? s.still + dt : 0;
    if (s.still > 0.4) { s.asleep = true; for (const b of s.parts) b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0; }
  }

  // --- Bumping into the others on stage, and the jukebox -------------------------------------------
  const spots = [], here = v();
  function bump(dt) {
    if (dt <= 0) return;
    let awake = false;
    for (const s of all()) if (s.parts && !s.asleep) awake = true;
    if (!awake) return;
    // Everyone as a few balls: a limp one's parts, or a dancing one's hips, chest and head.
    let n = 0;
    const put = (who, state, part, r, x, y, z) => { const at = spots[n++] ??= { p: v() }; at.who = who; at.state = state; at.part = part; at.r = r; at.p.set(x, y, z); return at; };
    entries().forEach(entry => {
      const s = states.get(entry), stage = entry?.uma;
      if (!stage?.visible) return;
      if (s?.parts && !s.rising) { for (const b of s.parts) if (b.part.radius > s.body.height * 0.04) put(entry, s, b, b.part.radius * s.plane.scale, b.x, b.y, b.z).p.applyMatrix4(s.body.space.matrixWorld); return; }
      const bones = stage.userData.bumpBones ??= ["Hip", "Chest", "Head", "Knee_L", "Knee_R"].map(name => stage.getObjectByName(name)).filter(Boolean);
      const tall = stage.userData.isTall, scale = stage.children[0]?.scale.x ?? 1;
      for (const bone of bones) { here.setFromMatrixPosition(bone.matrixWorld); put(entry, null, null, (bone.name === "Head" ? tall ? 0.13 : 0.2 : bone.name.startsWith("Knee") ? 0.07 : tall ? 0.14 : 0.1) * scale, here.x, here.y + (bone.name === "Head" && !tall ? 0.12 * scale : 0), here.z); }
    });
    const nudge = (at, x, y, z) => {
      const e = at.state.body.space.matrixWorld.elements, k = 1 / (at.state.plane.scale ** 2);
      const lx = (e[0] * x + e[1] * y + e[2] * z) * k, ly = (e[4] * x + e[5] * y + e[6] * z) * k, lz = (e[8] * x + e[9] * y + e[10] * z) * k;
      at.part.x += lx; at.part.y += ly; at.part.z += lz;
      const v = Math.min(1 / dt, 60) * 0.35;
      at.part.vx += lx * v; at.part.vy += ly * v; at.part.vz += lz * v;
    };
    for (let i = 0; i < n; i++) {
      const a = spots[i];
      if (!a.state || a.state.asleep) continue;
      for (let j = 0; j < n; j++) {
        const b = spots[j];
        if (b.who === a.who || (b.state && !b.state.asleep && j < i)) continue; // (two awake: once each pair)
        const dx = a.p.x - b.p.x, dy = a.p.y - b.p.y, dz = a.p.z - b.p.z, r = a.r + b.r, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r * r || d2 < 1e-10) continue;
        const d = Math.sqrt(d2), k = Math.min(r - d, 0.05) / d * (b.state ? 0.3 : 0.6);
        nudge(a, dx * k, dy * k, dz * k);
        if (b.state) { if (b.state.asleep && r - d > 0.012) wake(b.state); if (!b.state.asleep) nudge(b, -dx * k, -dy * k, -dz * k); }
      }
      for (const solid of app.solids?.() ?? []) { // upright cylinders
        const dx = a.p.x - solid.x, dz = a.p.z - solid.z, r = a.r + solid.r, d = Math.hypot(dx, dz);
        if (a.p.y - a.r > solid.top || d >= r || d < 1e-5) continue;
        const up = solid.top - (a.p.y - a.r);
        if (up < r - d) nudge(a, 0, Math.min(up, 0.05) * 0.6, 0);
        else { const k = Math.min(r - d, 0.05) / d * 0.6; nudge(a, dx * k, 0, dz * k); }
      }
    }
  }

  // --- Her bones -----------------------------------------------------------------------------------
  function save(s) { for (const row of s.body.held) { row.was.p.copy(row.bone.position); row.was.q.copy(row.bone.quaternion); row.was.s.copy(row.bone.scale); } }
  function liftOne(s) {
    if (!s.wrote || !s.body) return;
    for (const row of s.body.held) { row.bone.position.copy(row.was.p); row.bone.quaternion.copy(row.was.q); row.bone.scale.copy(row.was.s); }
    s.wrote = false;
  }
  // Before the mixers (or the pose) write her bones: what they left there last.
  function lift() { if (live) for (const s of all()) liftOne(s); }

  const pq = new THREE.Quaternion();
  function write(s) {
    const { held } = s.body, k = s.t >= 1 ? 1 : smooth(s.t);
    for (const row of held) {
      const { bone, rest } = row, up = row.up >= 0 ? held[row.up].world : null;
      if (row.part >= 0) {
        const b = s.parts[row.part];
        row.world.set(b.qx, b.qy, b.qz, b.qw).multiply(row.bind);
        bone.quaternion.copy(up ? pq.copy(up).invert().multiply(row.world) : row.world);
        if (row.part === 0) { rotate(b, b.part.joint.x, b.part.joint.y, b.part.joint.z); bone.position.set(b.x + X, b.y + Y, b.z + Z); }
        else bone.position.copy(rest.p);
      } else {
        bone.quaternion.copy(row.finger ? row.from.q : rest.q);
        bone.position.copy(rest.p);
        row.world.copy(bone.quaternion);
        if (up) row.world.premultiply(up);
      }
      bone.scale.copy(rest.s);
    }
    if (k < 1) blend(held, 1 - k, "from");
    s.wrote = true;
  }
  const smooth = t => t * t * (3 - 2 * t);
  function blend(held, k, to) { // toward each bone's `from` or `was`
    for (const { bone, [to]: at } of held) { bone.position.lerp(at.p, k); bone.quaternion.slerp(at.q, k); bone.scale.lerp(at.s, k); }
  }

  // Each frame, after the mixers and the pose. dt 0 only draws her as she lies (a film's frames).
  function apply(dt = 0) {
    if (pending.size) adopt();
    if (!live) return;
    if (hold && !entries().includes(hold.state.entry)) letGo();
    live = entries().filter(e => states.has(e)).length; // (one may have left the stage)
    const awake = [...all()].filter(s => !s.asleep && !s.rising).length;
    if (awake) bump(dt);
    let fresh = 0;
    for (const s of all()) {
      const model = s.entry.uma;
      if (!model) continue;
      if (s.rising) {
        liftOne(s);
        s.rising.t += dt / RISE;
        if (s.rising.t >= 1 || s.model !== model) { drop(s); app.onChange?.(); continue; }
        save(s);
        const k = smooth(s.rising.t);
        for (const row of s.body.held) { row.bone.position.lerpVectors(row.from.p, row.was.p, k); row.bone.quaternion.slerpQuaternions(row.from.q, row.was.q, k); row.bone.scale.lerpVectors(row.from.s, row.was.s, k); }
        s.wrote = true;
        shade(s, k);
        continue;
      }
      if (s.model !== model) {
        if (dt && ++fresh > 2) continue; // a crowd goes down over a few frames, not in one long one
        if (!begin(s)) continue;
        findGround(s);
      }
      else { liftOne(s); save(s); }
      model.updateWorldMatrix(true, false);
      s.body.space.updateWorldMatrix(true, false);
      ground(s);
      if (s.grab && hold?.state === s) reach();
      s.t = Math.min(1, s.t + dt / FALL_BLEND);
      step(s, dt, awake <= 6);
      if (!s.parts) continue;
      write(s);
      model.userData.limpFloor = s.floor;
      shade(s, 0);
    }
  }
  // Her shadow goes where she does.
  function shade(s, back) {
    const shadow = app.shadowOf(app.slotOf(s.entry)), stage = s.entry.uma, b = s.parts?.[1];
    if (!shadow || !b) return;
    p1.set(b.x, b.y, b.z).applyMatrix4(s.body.space.matrixWorld);
    shadow.position.x = p1.x + (stage.position.x - p1.x) * back;
    shadow.position.z = p1.z + (stage.position.z - p1.z) * back;
  }

  // Lying still before a film starts, so every frame of it (and the loop's ends) match.
  function settle() {
    letGo();
    lift();
    for (const s of [...all()]) if (s.rising) drop(s);
    apply(0);
    for (const s of all()) {
      for (let i = 0; i < 300 && s.parts && !s.asleep; i++) step(s, 1 / 60, i < 120);
      if (s.parts) { s.asleep = true; s.t = 1; }
    }
    lift();
    apply(0);
  }

  // --- Picking her up ------------------------------------------------------------------------------
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), sheet = new THREE.Plane(), point = v(), a1 = v(), b1 = v(), on = v();
  function aim(e) {
    const r = app.canvas.getBoundingClientRect(), camera = app.camera();
    ndc.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2);
    camera.updateMatrixWorld();
    ray.setFromCamera(ndc, camera);
    return ray.ray;
  }
  // The part of a limp uma under the pointer, the nearest first: { slot, state, part, point, d }.
  function pick(e, loose = 1.12) {
    if (!live) return null;
    const line = aim(e);
    let best = null;
    entries().forEach((entry, slot) => {
      const s = states.get(entry);
      if (!s?.parts || s.rising || !entry.uma?.visible) return;
      s.parts.forEach((b, i) => {
        rotate(b, b.part.a.x, b.part.a.y, b.part.a.z); a1.set(b.x + X, b.y + Y, b.z + Z).applyMatrix4(s.body.space.matrixWorld);
        rotate(b, b.part.b.x, b.part.b.y, b.part.b.z); b1.set(b.x + X, b.y + Y, b.z + Z).applyMatrix4(s.body.space.matrixWorld);
        const r = Math.max(b.part.radius, s.body.height * 0.035) * s.plane.scale * loose;
        const gap = Math.sqrt(line.distanceSqToSegment(a1, b1, on, point));
        if (gap > r) return;
        const d = on.distanceTo(line.origin) - Math.sqrt(Math.max(0, r * r - gap * gap));
        if (!best || d < best.d) best = { slot, state: s, part: i, d, point: line.at(d, v()) };
      });
    });
    return best;
  }
  // The pointer's place on a sheet through where she was picked up, facing the camera, into her space.
  function reach() {
    const { state: s } = hold, line = aim(hold), to = line.intersectPlane(sheet, point);
    if (to) hold.to.copy(to);
    p1.copy(hold.to);
    p1.y = Math.max(p1.y, s.floor + 0.02);
    p1.x = clamp(p1.x, s.entry.uma.position.x - FAR, s.entry.uma.position.x + FAR);
    p1.z = clamp(p1.z, s.entry.uma.position.z - FAR, s.entry.uma.position.z + FAR);
    s.grab.to.copy(p1.applyMatrix4(inverse.copy(s.body.space.matrixWorld).invert()));
    wake(s);
  }
  function letGo() {
    if (!hold) return;
    const { state: s, controls, moved } = hold;
    s.grab = null;
    hold = null;
    const c = app.controls();
    if (c) c.enabled = controls;
    if (s.parts && moved) { wake(s); findGround(s); }
    app.canvas.classList.remove("holding-uma");
    app.onGrab?.(false);
  }
  const TAP_PX = 6;
  addEventListener("pointerdown", e => {
    if (e.target !== app.canvas || !live) return;
    if (hold) { e.stopImmediatePropagation(); return; } // a second finger doesn't move the camera meanwhile
    if (e.button !== 0 || !e.isPrimary || app.blocked(e)) return;
    const hit = pick(e);
    if (!hit || app.inFront?.(e, hit.d)) return;
    e.stopImmediatePropagation();
    const c = app.controls(), s = hit.state, b = s.parts[hit.part];
    hold = { id: e.pointerId, slot: hit.slot, state: s, clientX: e.clientX, clientY: e.clientY, x: e.clientX, y: e.clientY, moved: false, controls: c?.enabled, to: hit.point.clone() };
    if (c) c.enabled = false;
    sheet.setFromNormalAndCoplanarPoint(app.camera().getWorldDirection(v()), hit.point);
    p1.copy(hit.point).applyMatrix4(inverse.copy(s.body.space.matrixWorld).invert());
    unrotate(b, p1.x - b.x, p1.y - b.y, p1.z - b.z);
    hold.at = { part: hit.part, at: v(X, Y, Z), to: p1.clone() };
    try { app.canvas.setPointerCapture(e.pointerId); } catch {}
  }, true);
  addEventListener("pointermove", e => {
    if (hold) {
      if (e.pointerId !== hold.id) return;
      e.stopImmediatePropagation();
      hold.clientX = e.clientX; hold.clientY = e.clientY;
      if (!hold.moved && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > TAP_PX) {
        hold.moved = true;
        hold.state.grab = hold.at;
        app.canvas.classList.add("holding-uma");
        app.onGrab?.(true);
      }
      return;
    }
    if (live && e.pointerType === "mouse" && !e.buttons) app.canvas.classList.toggle("limp-uma", e.target === app.canvas && !app.blocked(e) && !!pick(e));
  }, true);
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, e => {
    if (!hold || e.pointerId !== hold.id) return;
    const { moved, slot } = hold;
    e.stopImmediatePropagation();
    letGo();
    if (!moved && type === "pointerup") app.onTap?.(slot, e);
  }, true);
  addEventListener("blur", letGo);

  // --- Share links and saved scenes ----------------------------------------------------------------
  // How she lies, in about 100 letters: where her hips are (18 bits each way, thousandths of her hip
  // height) and how every part's turned (three of its four numbers, 12 bits each).
  const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const put = (n, letters) => { let out = ""; for (let i = letters - 1; i >= 0; i--) out += ABC[Math.floor(n / 64 ** i) % 64]; return out; };
  function pack(s) {
    const b = s.parts[0];
    return [b.x, b.y, b.z].map(n => put(clamp(Math.round(n / s.body.hipY * 1000) + 131072, 0, 262143), 3)).join("")
      + s.parts.map(({ qx, qy, qz, qw }) => [qx, qy, qz].map(n => put(clamp(Math.round((qw < 0 ? -n : n) * 2047) + 2048, 0, 4095), 2)).join("")).join("");
  }
  const LETTERS = 9 + PARTS.length * 6;
  const readable = text => typeof text === "string" && (text === "" || text.length === LETTERS && /^[\w-]+$/.test(text));
  function unpack(s, text) {
    if (!text) return;
    let i = 0;
    const take = letters => { let n = 0; while (letters--) n = n * 64 + ABC.indexOf(text[i++]); return n; };
    const { parts, body } = s, [x, y, z] = [0, 1, 2].map(() => (take(3) - 131072) / 1000 * body.hipY);
    for (const b of parts) {
      const [qx, qy, qz] = [0, 1, 2].map(() => (take(2) - 2048) / 2047), w = Math.sqrt(Math.max(0, 1 - qx * qx - qy * qy - qz * qz)), l = 1 / Math.hypot(qx, qy, qz, w);
      Object.assign(b, { qx: qx * l, qy: qy * l, qz: qz * l, qw: w * l });
    }
    Object.assign(parts[0], { x, y, z });
    // The rest hang off her hips, joint by joint (PARTS has every part after its parent).
    for (const part of body.parts) {
      const j = body.joints.find(k => body.parts[k.b] === part);
      if (!j) continue;
      const a = parts[j.a], b = parts[j.b];
      rotate(a, j.ra.x, j.ra.y, j.ra.z); const ax = a.x + X, ay = a.y + Y, az = a.z + Z;
      rotate(b, j.rb.x, j.rb.y, j.rb.z);
      b.x = ax - X; b.y = ay - Y; b.z = az - Z;
    }
  }
  // [slot, how she lies] rows ("" while she's still falling: she falls again).
  function exportSlots(count) {
    const rows = [];
    for (let i = 0; i < count; i++) {
      const s = stateAt(i);
      if (s && !s.rising) rows.push([i, !s.parts ? s.saved ?? "" : s.asleep ? pack(s) : ""]);
      else if (pending.has(i)) rows.push([i, pending.get(i)]);
    }
    return rows;
  }
  function importSlots(rows) {
    stopAll();
    for (const row of Array.isArray(rows) ? rows.slice(0, 100) : []) if (Array.isArray(row) && Number.isInteger(row[0]) && row[0] >= 0 && row[0] < 100 && readable(row[1])) pending.set(row[0], row[1]);
    pendingUntil = Date.now() + 120_000;
  }
  function adopt() {
    if (Date.now() > pendingUntil) return pending.clear();
    const list = entries();
    for (const [idx, saved] of pending) if (list[idx]?.uma) { pending.delete(idx); start(idx, saved || null); }
  }
  // Undo: who's limp and how each lies: 0 up, "" still falling.
  const lies = i => { const s = stateAt(i); return pending.get(i) ?? (!s || s.rising ? 0 : s.asleep ? pack(s) : ""); };
  const limp = count => Array.from({ length: count }, (_, i) => lies(i));
  function setLimp(list) {
    list.forEach((lie, i) => {
      if (typeof lie !== "string") { if (isLimp(i)) stop(i); return; }
      if (isLimp(i)) { if (!lie || lie === lies(i)) return; pending.delete(i); stop(i, true); }
      start(i, lie || null);
    });
  }

  return {
    start, stop, stopAll, isLimp, lift, apply, settle, pick, exportSlots, importSlots, limp, setLimp,
    toggle(idx) { if (isLimp(idx)) stop(idx); else start(idx); app.onChange?.(); },
    any: () => live > 0,
    count: () => live + pending.size,
    get holding() { return !!hold?.moved; },
    removePending(idx) { const rows = [...pending].filter(([i]) => i !== idx).map(([i, r]) => [i > idx ? i - 1 : i, r]); pending.clear(); for (const [i, r] of rows) pending.set(i, r); },
    // Where she is now (her middle, in the scene), for her menu.
    placeOf(idx, out) { const s = stateAt(idx), b = s?.parts?.[1]; return b && !s.rising ? out.set(b.x, b.y, b.z).applyMatrix4(s.body.space.matrixWorld) : null; },
    // Her bones as they lie, as a held pose: { name: [turn, place?] } (Studio).
    bonesOf(idx) { const s = stateAt(idx); return s?.wrote && !s.rising ? Object.fromEntries(s.body.held.map(({ bone }) => [bone.name, [...bone.quaternion.toArray(), ...bone.position.toArray()]])) : null; },
    stateAt, step: s => step(s, 1 / 60),
  };
}

// The nearest points of two lines a-b and c-d (into Q: x, y, z of each) and how far apart they are.
const Q = new Float64Array(6);
function segments(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) {
  const ux = bx - ax, uy = by - ay, uz = bz - az, wx = dx - cx, wy = dy - cy, wz = dz - cz, rx = ax - cx, ry = ay - cy, rz = az - cz;
  const a = ux * ux + uy * uy + uz * uz, e = wx * wx + wy * wy + wz * wz, f = wx * rx + wy * ry + wz * rz;
  let s = 0, t = 0;
  if (a > 1e-10 && e > 1e-10) {
    const c = ux * rx + uy * ry + uz * rz, b = ux * wx + uy * wy + uz * wz, den = a * e - b * b;
    s = den > 1e-12 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
    t = (b * s + f) / e;
    if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); } else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
  } else if (a > 1e-10) s = Math.min(1, Math.max(0, -(ux * rx + uy * ry + uz * rz) / a));
  else if (e > 1e-10) t = Math.min(1, Math.max(0, f / e));
  Q[0] = ax + ux * s; Q[1] = ay + uy * s; Q[2] = az + uz * s; Q[3] = cx + wx * t; Q[4] = cy + wy * t; Q[5] = cz + wz * t;
  return Math.hypot(Q[0] - Q[3], Q[1] - Q[4], Q[2] - Q[5]);
}
