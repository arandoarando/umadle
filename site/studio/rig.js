// One uma's body. Unlike the site's live stage (three.js mixers, which remember where they were), her pose
// here is worked out afresh from a list of layers each time, so any moment of the project gives the same
// picture whether it's scrubbed to, played or exported.
//
// layers, bottom to top: { clip, time, w, mirror } (a dance or emote at a time) or { bones: Map(name -> { q, p?, s? }), w }
// (posed). Each covers what's below it by its weight; a clip covers her whole body, a pose only the bones it has.
import * as THREE from "three";
import { mirrorName, mirrorPlace, mirrorTurn } from "../pose-tools.js?v=fb5d5340";

export const EDITABLE = /^(Hip|Waist|Spine|Chest|Neck|Head|(Shoulder|Arm|Elbow|Wrist|Thigh|Knee|Ankle|Toe)_[LR]|(Thumb|Index|Middle|Ring|Pinky)_0[1-3]_[LR])$/;
const HELD = /^(Position|UpBody_Ctrl|Ankle_offset_[LR]|Toe_offset_[LR]|ArmRoll_[LR]|ShoulderRoll_[LR]|Hand_Attach_[LR])$/;
export const posable = name => EDITABLE.test(name) || HELD.test(name);
const FACE = /^(Eye_[LR]_Ctrl|Mayu_[LR]_Ctrl|Mouth_Ctrl|Cheek_Ctrl|Ear_[LR]__\w+)$/;
const KINDS = { quaternion: 4, position: 3, scale: 3 };

// Every bone's rotation at rest and its parent's, in her own axes (anims/rigs.json), for mirroring, joint
// limits and bending limbs.
let restP = null;
export const loadRest = () => restP ??= fetch("anims/rigs.json").then(r => { if (!r.ok) throw new Error(`rigs.json: ${r.status}`); return r.json(); }).then(json => {
  const out = {};
  for (const size of ["mini", "tall"]) {
    const world = [], axes = new Map();
    json[size].forEach(([name, parent, , q], i) => {
      const rest = new THREE.Quaternion(...q), frame = parent < 0 ? new THREE.Quaternion() : world[parent];
      world[i] = frame.clone().multiply(rest);
      axes.set(name, { rest, frame });
    });
    out[size] = { axes, hipY: json[size].find(b => b[0] === "Hip")[2][1] };
  }
  return out;
}).catch(e => { restP = null; throw e; });

export function createRig(model, { tall, rest }) {
  const nodes = new Map(), channels = new Map(); // "Arm_L.quaternion" -> channel
  model.traverse(o => { if (o.name && !nodes.has(o.name) && (o.isBone || FACE.test(o.name))) nodes.set(o.name, o); });
  // How the model was built: a layer's bones start from here, so it's all read before anything moves.
  const built = new Map([...nodes].map(([name, o]) => [name, { quaternion: o.quaternion.toArray(), position: o.position.toArray(), scale: o.scale.toArray() }]));
  const axes = rest?.[tall ? "tall" : "mini"].axes ?? new Map();
  // Where each joint is as she's built, standing on the floor.
  const spots = new Map(), home = (model.parent ?? model);
  home.updateMatrixWorld(true);
  for (const [name, o] of nodes) if (o.isBone) spots.set(name, home.worldToLocal(new THREE.Vector3().setFromMatrixPosition(o.matrixWorld)));
  function channel(name, kind) {
    const key = `${name}.${kind}`;
    let c = channels.get(key);
    if (c !== undefined) return c;
    const node = nodes.get(name);
    if (!node) { channels.set(key, null); return null; }
    const start = Float32Array.from(built.get(name)[kind]);
    c = { name, kind, node, size: KINDS[kind], rest: start, cur: start.slice(), tmp: start.slice(), face: FACE.test(name) };
    channels.set(key, c);
    return c;
  }
  for (const name of nodes.keys()) if (posable(name)) for (const kind of Object.keys(KINDS)) channel(name, kind);
  for (const name of nodes.keys()) if (FACE.test(name)) channel(name, "position");

  const samplers = new Map(); // clip -> [{ c, at, interp }]
  function samplerOf(clip) {
    let s = samplers.get(clip);
    if (s) return s;
    s = [];
    for (const track of clip.tracks) {
      const m = /^([^.[\]]+)\.(quaternion|position|scale)(\[x\])?$/.exec(track.name);
      const c = m && channel(m[1], m[2]);
      if (c) s.push({ c, x: !!m[3], interp: track.createInterpolant() });
    }
    samplers.set(clip, s);
    if (samplers.size > 24) samplers.delete(samplers.keys().next().value);
    return s;
  }
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), va = new THREE.Vector3();
  function mix(c, from, w) { // c.cur towards `from` by w
    if (w >= 1) { c.cur.set(from); return; }
    if (c.size === 4) qa.fromArray(c.cur).slerp(qb.fromArray(from).normalize(), w).toArray(c.cur);
    else if (c.face && !c.name.startsWith("Ear")) { if (w >= 0.5) c.cur.set(from); } // face cells are numbers of pictures: one or the other
    else for (let i = 0; i < c.size; i++) c.cur[i] += (from[i] - c.cur[i]) * w;
  }
  function mirrorTmp() {
    const flipped = [];
    for (const c of channels.values()) {
      if (!c || c.kind === "scale") continue;
      const mate = channels.get(`${mirrorName(c.name)}.${c.kind}`);
      if (!mate) continue;
      if (c.face) { flipped.push([mate, c.tmp.slice()]); continue; }
      const a = axes.get(c.name), b = axes.get(mate.name);
      if (!a || !b) continue; // the twist bones: near enough as they are
      flipped.push([mate, Float32Array.from((c.kind === "quaternion" ? mirrorTurn(qa.fromArray(c.tmp), a, b) : mirrorPlace(va.fromArray(c.tmp), a, b)).toArray())]);
    }
    for (const [c, v] of flipped) c.tmp.set(v);
  }
  function pose(layers) {
    for (const c of channels.values()) c?.cur.set(c.rest);
    for (const layer of layers) {
      if (layer.w <= 0) continue;
      if (layer.clip) {
        const rows = samplerOf(layer.clip), t = THREE.MathUtils.clamp(layer.time, 0, layer.clip.duration);
        for (const c of channels.values()) c?.tmp.set(c.rest);
        for (const r of rows) { const v = r.interp.evaluate(t); if (r.x) r.c.tmp[0] = v[0]; else for (let i = 0; i < r.c.size; i++) r.c.tmp[i] = v[i]; }
        if (layer.mirror) mirrorTmp();
        for (const c of channels.values()) if (c) mix(c, c.tmp, layer.w);
      } else {
        for (const [name, v] of layer.bones) for (const [k, kind] of [["q", "quaternion"], ["p", "position"], ["s", "scale"]]) {
          const c = v[k] && channel(name, kind);
          if (c) mix(c, v[k].toArray(c.tmp), layer.w);
        }
      }
    }
    for (const c of channels.values()) if (c) c.node[c.kind].fromArray(c.cur);
  }

  // Her head turned towards a point in the world, by `amount`: what headtrack.js does live, without the easing.
  const head = nodes.get("Head"), dir = new THREE.Vector3(), aim = new THREE.Quaternion(), angles = new THREE.Euler(0, 0, 0, "YXZ");
  const deg = THREE.MathUtils.degToRad, { clamp, smoothstep } = THREE.MathUtils;
  function lookAt(point, amount) {
    if (!head || amount <= 0) return;
    head.parent.updateWorldMatrix(true, false);
    head.parent.worldToLocal(dir.copy(point)).sub(head.position);
    if (dir.lengthSq() < 1e-8) return;
    const yaw = Math.atan2(dir.x, dir.z), pitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
    const w = amount * (1 - smoothstep(Math.abs(yaw), deg(90), deg(120))) * (1 - smoothstep(Math.abs(pitch), deg(45), deg(75)));
    if (w <= 0) return;
    angles.set(-clamp(pitch, -deg(40), deg(40)), clamp(yaw, -deg(70), deg(70)), 0);
    head.quaternion.slerp(aim.setFromEuler(angles), w);
  }
  // Her pose now as a pose key's bones: { name: [q, p?] } (places only where they matter: her hips and root).
  function capture(only = null) {
    const bones = {}, r = n => Math.round(n * 1e5) / 1e5;
    for (const [name, node] of nodes) {
      if (!node.isBone || !posable(name) || (only && !only.has(name))) continue;
      const row = node.quaternion.toArray().map(r), c = channels.get(`${name}.position`), s = channels.get(`${name}.scale`);
      const placed = name === "Hip" || name === "Position" || Math.abs(node.position.distanceTo(va.fromArray(c.rest))) > 1e-5;
      const sized = Math.abs(node.scale.distanceTo(va.fromArray(s.rest))) > 1e-5;
      if (placed || sized) row.push(...node.position.toArray().map(r));
      if (sized) row.push(...node.scale.toArray().map(r));
      bones[name] = row;
    }
    return bones;
  }
  return { model, tall, nodes, axes, spots, pose, lookAt, capture, head, hip: nodes.get("Hip") ?? null, hipY: rest?.[tall ? "tall" : "mini"].hipY ?? 0.3,
    hand: name => nodes.get(name) ?? null, restOf: name => channels.get(`${name}.quaternion`)?.rest, homeOf: name => [...built.get(name).position, ...built.get(name).scale], forget: () => samplers.clear() };
}

// A pose clip's bones at `t` seconds into it: each bone goes between the keys that have it.
const qA = new THREE.Quaternion(), qB = new THREE.Quaternion();
const tracksOf = new WeakMap(); // keys array -> { stamp, bones }
export function poseAt(clip, t, easeFn, rev) {
  let cache = tracksOf.get(clip.keys);
  if (!cache || cache.rev !== rev) {
    const bones = new Map();
    for (const k of clip.keys) for (const [name, row] of Object.entries(k.bones)) (bones.get(name) ?? bones.set(name, []).get(name)).push({ t: k.t, e: k.e, row });
    tracksOf.set(clip.keys, cache = { rev, bones });
  }
  const out = new Map();
  for (const [name, list] of cache.bones) {
    let i = list.length - 1;
    while (i > 0 && list[i].t > t + 1e-4) i--;
    const a = list[i], b = list[i + 1];
    let row = a.row;
    if (b && t > a.t && a.e !== "hold") {
      const x = THREE.MathUtils.clamp((t - a.t) / Math.max(b.t - a.t, 1e-6), 0, 1);
      row = a.e === "smooth" ? squad(list, i, x) : between(a.row, b.row, easeFn(a.e, x));
    }
    out.set(name, { q: new THREE.Quaternion().fromArray(row).normalize(), p: row.length >= 7 ? new THREE.Vector3().fromArray(row, 4) : null, s: row.length >= 10 ? new THREE.Vector3().fromArray(row, 7) : null });
  }
  return out;
}
function between(a, b, k) {
  const q = qA.fromArray(a).slerp(qB.fromArray(b), THREE.MathUtils.clamp(k, 0, 1));
  if (k > 1 || k < 0) { // overshoot: carry on past the far end
    const turn = qB.fromArray(b).multiply(qA.fromArray(a).invert());
    if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w);
    const angle = 2 * Math.acos(THREE.MathUtils.clamp(turn.w, -1, 1)), s = Math.sqrt(Math.max(1e-12, 1 - turn.w * turn.w));
    q.setFromAxisAngle(new THREE.Vector3(turn.x / s, turn.y / s, turn.z / s), angle * k).multiply(qA.fromArray(a));
  }
  const row = q.toArray();
  for (let i = 4; i < Math.max(a.length, b.length); i++) { const d = i < 7 ? undefined : 1, x = a[i] ?? b[i] ?? d, y = b[i] ?? a[i] ?? d; row.push(x + (y - x) * k); }
  return row;
}
// Flowing poses: a Catmull-Rom curve through the neighbouring keys, so she doesn't stop at each one.
export function squad(list, i, x) {
  const a = list[i], b = list[i + 1], z = list[i - 1], c = list[i + 2], span = b.t - a.t, n = Math.max(a.row.length, b.row.length);
  const near = (row, to) => { const s = row[0] * to[0] + row[1] * to[1] + row[2] * to[2] + row[3] * to[3] < 0 ? -1 : 1; return j => j < 4 ? row[j] * s : row[j]; };
  const A = j => a.row[j], B = near(b.row, a.row), Z = z && near(z.row, a.row), C = c && near(c.row, [0, 1, 2, 3].map(B)), out = [], x2 = x * x, x3 = x2 * x;
  for (let j = 0; j < n; j++) {
    const p0 = A(j) ?? B(j), p1 = B(j) ?? p0, m0 = z ? (p1 - (Z(j) ?? p0)) / (b.t - z.t) * span : 0, m1 = c ? ((C(j) ?? p1) - p0) / (c.t - a.t) * span : 0;
    out.push((2 * x3 - 3 * x2 + 1) * p0 + (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) * p1 + (x3 - x2) * m1);
  }
  return out;
}
