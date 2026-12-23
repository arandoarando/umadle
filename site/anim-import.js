// Animations the player imports (free mode: the dance gallery's Import animation): an MMD motion (.vmd),
// a BVH capture (.bvh), or the animation in an .fbx (Mixamo and the like), .glb or .gltf, retargeted on the
// page onto the mini's and the full-size uma's body (anims/rigs.json, tools/rig_rest.mjs) the way the dance
// kit does it offline (fortnite/xiv/retarget.py, vmd.py): every mapped uma bone turns, in world space, the
// way its source bone turns away from the source's rest pose, after a fixed turn that lines the two rests'
// limbs up; the hips travel as the source's do, scaled by leg length.
//
// Sources are read into one shape first: a skeleton (names, parents, rest) and its world pose at 30 fps,
// turned so that up is +Y, the dancer faces +Z and her left is +X (from her own rest: hips to head, right
// leg to left), whatever the file's axes. Bones are found by what they are, not one naming scheme: the
// spine is whatever lies between the hips and the neck, limbs by their usual names (Mixamo, Unreal, CMU
// and other BVHs, VRM / VRoid, Bip01, and the uma's own).
import * as THREE from "three";
import { importManager, revokingObjectUrls, disposeModel } from "./model-import.js?v=ab67f233";

export const IMPORT_FPS = 30;
const MAX_SECONDS = 600;
export const ANIM_EXTENSIONS = ["vmd", "bvh", "fbx", "glb", "gltf"];

const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion();
const fromTo = (a, b) => Q().setFromUnitVectors(a.clone().normalize(), b.clone().normalize());

// --- One source shape -------------------------------------------------------------------------
// { names, parents, restP: Vector3[] world, restQ: Quaternion[] world, frames, fps,
//   pose: (f) => { p: Vector3[] world, q: Quaternion[] world } }
// World poses are kept in flat arrays (a minute at 30 fps of a 60-bone rig is a few MB).
// Sampled poses kept at most (frames × bones): about 90 MB, e.g. 10 minutes of a 160-bone rig.
const MAX_SAMPLES = 3_000_000;
function packed(names, parents, restP, restQ, frames, fill) {
  if (frames * names.length > MAX_SAMPLES) throw new Error("This animation is too long for its number of bones.");
  const n = names.length, P = new Float32Array(frames * n * 3), R = new Float32Array(frames * n * 4);
  const p = Array.from({ length: n }, V), q = Array.from({ length: n }, Q);
  for (let f = 0; f < frames; f++) {
    fill(f, p, q);
    for (let i = 0; i < n; i++) {
      p[i].toArray(P, (f * n + i) * 3);
      q[i].toArray(R, (f * n + i) * 4);
    }
  }
  return {
    names, parents, restP, restQ, frames, fps: IMPORT_FPS,
    pose(f, out = { p: Array.from({ length: n }, V), q: Array.from({ length: n }, Q) }) {
      for (let i = 0; i < n; i++) {
        out.p[i].fromArray(P, (f * n + i) * 3);
        out.q[i].fromArray(R, (f * n + i) * 4);
      }
      return out;
    },
  };
}

// World transforms from local ones, parents first.
function worldOf(parents, lt, lq, wp, wq) {
  for (let i = 0; i < parents.length; i++) {
    const k = parents[i];
    if (k < 0) { wp[i].copy(lt[i]); wq[i].copy(lq[i]); }
    else { wp[i].copy(lt[i]).applyQuaternion(wq[k]).add(wp[k]); wq[i].multiplyQuaternions(wq[k], lq[i]); }
  }
}

// --- MMD motion (.vmd) ----------------------------------------------------------------------
// A rest skeleton for a TDA-style model (vmd.py's), in the mini's space: MMD is left-handed and faces -Z,
// so Z is reflected on the way in.
function mmdRest() {
  const bones = [];
  const add = (name, parent, p) => bones.push({ name, parent, p });
  add("全ての親", null, [0, 0, 0]);
  add("センター", "全ての親", [0, 8.7, 0]);
  add("グルーブ", "センター", [0, 8.7, 0]);
  add("腰", "グルーブ", [0, 9.0, 0]);
  add("下半身", "腰", [0, 9.0, 0]);
  add("上半身", "腰", [0, 10.1, 0]);
  add("上半身2", "上半身", [0, 12.05, 0]);
  add("首", "上半身2", [0, 14, 0]);
  add("頭", "首", [0, 14.85, 0]);
  for (const [side, sign] of [["左", 1], ["右", -1]]) {
    for (const [name, parent, [x, y, z]] of [
      ["肩P", "上半身2", [0.65, 13.55, 0]], ["肩", side + "肩P", [0.65, 13.55, 0]], ["腕", side + "肩", [1.45, 13.45, 0]],
      ["腕捩", side + "腕", [2.3, 12.8, 0]], ["ひじ", side + "腕捩", [3.15, 12.15, 0]], ["手捩", side + "ひじ", [3.95, 11.55, 0]],
      ["手首", side + "手捩", [4.75, 10.95, 0]], ["手先", side + "手首", [5.45, 10.43, 0]], ["足", "下半身", [0.85, 9.25, 0]],
      ["ひざ", side + "足", [0.85, 5.2, 0.25]], ["足首", side + "ひざ", [0.85, 1.15, 0]], ["足IK親", "全ての親", [0.85, 0, 0]],
      ["足ＩＫ", side + "足IK親", [0.85, 1.15, 0]],
    ]) add(side + name, parent, [sign * x, y, z]);
  }
  const names = bones.map(b => b.name);
  const parents = bones.map(b => names.indexOf(b.parent));
  const world = bones.map(b => V().fromArray(b.p));
  const local = bones.map((b, i) => parents[i] < 0 ? world[i].clone() : world[i].clone().sub(world[parents[i]]));
  return { names, parents, local };
}

function readVmd(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  const magic = new TextDecoder("ascii").decode(bytes.subarray(0, 25));
  if (magic !== "Vocaloid Motion Data 0002") throw new Error("This isn't a VMD motion (Vocaloid Motion Data 0002).");
  const count = view.getUint32(50, true), size = 111;
  if (54 + count * size > bytes.length) throw new Error("This VMD file is cut short.");
  const sjis = new TextDecoder("shift_jis");
  const tracks = new Map();
  for (let k = 0, at = 54; k < count; k++, at += size) {
    const raw = bytes.subarray(at, at + 15);
    const end = raw.indexOf(0);
    const name = sjis.decode(end < 0 ? raw : raw.subarray(0, end));
    if (!name) continue;
    const frame = view.getUint32(at + 15, true);
    const v = Array.from({ length: 7 }, (_, j) => view.getFloat32(at + 19 + j * 4, true));
    // A key that only moves the bone often writes a zero rotation, which MMD reads as none.
    const len = Math.hypot(v[3], v[4], v[5], v[6]);
    if (!(len > 1e-6)) { v[3] = v[4] = v[5] = 0; v[6] = 1; }
    else for (let j = 3; j < 7; j++) v[j] /= len;
    // MMD is left-handed and faces -Z: reflect Z.
    v[2] = -v[2]; v[3] = -v[3]; v[4] = -v[4];
    const curve = Array.from(bytes.subarray(at + 47, at + 63)); // x1, y1, x2, y2 for X, Y, Z, rotation
    if (!tracks.has(name)) tracks.set(name, new Map());
    tracks.get(name).set(frame, { v, curve });
  }
  return tracks;
}

// MMD's Bézier easing (vmd.py ease): channel c of a key's curve, at 0..1 of the way to it.
function ease(curve, c, x) {
  const x1 = curve[c] / 127, y1 = curve[4 + c] / 127, x2 = curve[8 + c] / 127, y2 = curve[12 + c] / 127;
  let lo = 0, hi = 1, u = 0.5;
  for (let i = 0; i < 16; i++) {
    u = (lo + hi) / 2;
    const v = 1 - u, bx = 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u;
    if (bx < x) lo = u; else hi = u;
  }
  u = (lo + hi) / 2;
  const v = 1 - u;
  return 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u;
}

function sampleVmd(keys, frames) {
  const times = [...keys.keys()].sort((a, b) => a - b);
  const p = Array.from({ length: frames }, V), q = Array.from({ length: frames }, Q);
  const qa = Q(), qb = Q();
  let k = 0; // the first key after this frame
  for (let f = 0; f < frames; f++) {
    while (k < times.length && times[k] <= f) k++;
    if (k === 0 || k === times.length) { // before the first key or from the last: hold it
      const { v } = keys.get(times[k === 0 ? 0 : times.length - 1]);
      p[f].set(v[0], v[1], v[2]);
      q[f].set(v[3], v[4], v[5], v[6]);
      continue;
    }
    const t0 = times[k - 1], t1 = times[k], a = keys.get(t0), b = keys.get(t1), x = (f - t0) / (t1 - t0);
    for (let c = 0; c < 3; c++) p[f].setComponent(c, a.v[c] + ease(b.curve, c, x) * (b.v[c] - a.v[c]));
    qa.set(a.v[3], a.v[4], a.v[5], a.v[6]);
    qb.set(b.v[3], b.v[4], b.v[5], b.v[6]);
    q[f].slerpQuaternions(qa, qb, ease(b.curve, 3, x));
  }
  return { p, q };
}

// The legs follow MMD's foot IK (vmd.py leg_ik): each frame, bend thigh and knee to put the ankle on the
// IK target, the knee pointing the way the lower body faces, and the foot turned as the target is.
function aim(parentQ, rest, dir) {
  const base = rest.clone().normalize().applyQuaternion(parentQ);
  return fromTo(base, dir).multiply(parentQ);
}

function vmdSource(buffer) {
  const tracks = readVmd(buffer);
  const rest = mmdRest();
  const { names, parents } = rest;
  let last = 0;
  for (const name of names) for (const f of tracks.get(name)?.keys() ?? []) last = Math.max(last, f);
  if (!last && !names.some(n => tracks.has(n))) throw new Error("This motion has no body bones an uma can use (it may be a camera or face motion).");
  const frames = Math.min(last + 1, MAX_SECONDS * IMPORT_FPS);
  const sampled = names.map(n => tracks.has(n) ? sampleVmd(tracks.get(n), frames) : null);
  const n = names.length, lt = Array.from({ length: n }, V), lq = Array.from({ length: n }, Q);
  const idx = Object.fromEntries(names.map((nm, i) => [nm, i]));
  const restP = Array.from({ length: n }, V), restQ = Array.from({ length: n }, Q);
  worldOf(parents, rest.local, rest.local.map(() => Q()), restP, restQ);
  const fwd = V(), axis = V(), pole = V(), bent = V(), tmp = V();
  return packed(names, parents, restP, restQ, frames, (f, wp, wq) => {
    for (let i = 0; i < n; i++) {
      lt[i].copy(rest.local[i]);
      lq[i].identity();
      const s = sampled[i];
      if (s) { lt[i].add(s.p[f]); lq[i].copy(s.q[f]); }
    }
    worldOf(parents, lt, lq, wp, wq);
    let solved = false;
    for (const side of ["左", "右"]) {
      if (!tracks.has(side + "足ＩＫ")) continue;
      const thigh = idx[side + "足"], knee = idx[side + "ひざ"], ankle = idx[side + "足首"], ik = idx[side + "足ＩＫ"];
      const l1 = rest.local[knee].length(), l2 = rest.local[ankle].length();
      axis.subVectors(wp[ik], wp[thigh]);
      const length = axis.length();
      axis.divideScalar(Math.max(length, 1e-8));
      const reach = THREE.MathUtils.clamp(length, Math.abs(l1 - l2) + 1e-5, l1 + l2 - 1e-5);
      const parentQ = wq[parents[thigh]];
      fwd.set(0, 0, 1).applyQuaternion(parentQ);
      pole.copy(fwd).addScaledVector(axis, -fwd.dot(axis));
      pole.divideScalar(Math.max(pole.length(), 1e-8));
      const along = (reach * reach + l1 * l1 - l2 * l2) / (2 * reach);
      bent.copy(axis).multiplyScalar(along).addScaledVector(pole, Math.sqrt(Math.max(0, l1 * l1 - along * along)));
      const thighW = aim(parentQ, rest.local[knee], bent);
      const kneeW = aim(thighW, rest.local[ankle], tmp.copy(axis).multiplyScalar(reach).sub(bent));
      lq[thigh].copy(parentQ).invert().multiply(thighW);
      lq[knee].copy(thighW).invert().multiply(kneeW);
      lq[ankle].copy(kneeW).invert().multiply(wq[ik]);
      solved = true;
    }
    if (solved) worldOf(parents, lt, lq, wp, wq);
  });
}

const VMD_MAP = side => ({
  hips: "下半身", spine: ["上半身", "上半身2"], neck: "首", head: "頭",
  L: { shoulder: "左肩", arm: "左腕", forearm: "左ひじ", hand: "左手首", handTip: "左手先", thigh: "左足", calf: "左ひざ", foot: "左足首" },
  R: { shoulder: "右肩", arm: "右腕", forearm: "右ひじ", hand: "右手首", handTip: "右手先", thigh: "右足", calf: "右ひざ", foot: "右足首" },
})[side] ?? null;

// --- Files three.js loads (.bvh, .fbx, .glb / .gltf) ------------------------------------------------
// Sampled by playing the clip on the file's own skeleton with a mixer.
function sceneSource(root, clip) {
  const bones = [];
  root.traverse(o => { if (o.isBone) bones.push(o); });
  if (!bones.length) {
    // Some exports keep the skeleton as plain nodes: take the animated ones and their ancestors.
    const animated = new Set(clip.tracks.map(t => THREE.PropertyBinding.parseTrackName(t.name).nodeName));
    root.traverse(o => { if (o !== root && animated.has(o.name)) bones.push(o); });
    for (let k = 0; k < bones.length; k++) {
      const p = bones[k].parent;
      if (p && p !== root && !bones.includes(p)) bones.push(p);
    }
  }
  if (!bones.length) throw new Error("This file has no skeleton to take the animation from.");
  const set = new Set(bones);
  const depth = o => { let d = 0; for (let p = o.parent; p; p = p.parent) d++; return d; };
  bones.sort((a, b) => depth(a) - depth(b));
  const names = bones.map(b => b.name);
  const parents = bones.map(b => { let p = b.parent; while (p && !set.has(p)) p = p.parent; return p ? bones.indexOf(p) : -1; });
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert(), m = new THREE.Matrix4(), s = V();
  const read = (p, q) => bones.forEach((b, i) => { m.multiplyMatrices(inv, b.matrixWorld).decompose(p[i], q[i], s); });
  const restP = names.map(V), restQ = names.map(Q);
  read(restP, restQ);
  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true; // the last frame is the clip's last pose, not its first again
  action.play();
  if (!(clip.duration > 0) || !Number.isFinite(clip.duration)) throw new Error("This animation is a single frame.");
  const frames = Math.max(2, Math.min(Math.round(clip.duration * IMPORT_FPS) + 1, MAX_SECONDS * IMPORT_FPS));
  const src = packed(names, parents, restP, restQ, frames, (f, p, q) => {
    mixer.setTime(Math.min(f / IMPORT_FPS, clip.duration - 1e-4)); // at the very end a mixer would show the start
    root.updateMatrixWorld(true);
    read(p, q);
  });
  mixer.stopAllAction();
  return src;
}

// The longest animation in a file with several.
const longest = clips => clips.filter(c => c.tracks.length).sort((a, b) => b.duration - a.duration)[0];

async function loadSource(file) {
  const ext = file.name.split(".").pop().toLowerCase(), buffer = await file.arrayBuffer();
  if (ext === "vmd") return { src: vmdSource(buffer), kind: "mmd" };
  if (ext === "bvh") {
    const { BVHLoader } = await import("./vendor/three/BVHLoader.js");
    const { skeleton, clip } = new BVHLoader().parse(new TextDecoder().decode(buffer));
    const root = new THREE.Group();
    root.add(skeleton.bones[0]);
    return { src: sceneSource(root, clip), kind: "bvh" };
  }
  if (ext === "fbx") {
    const { FBXLoader } = await import("./vendor/three/FBXLoader.js");
    const root = revokingObjectUrls(() => new FBXLoader(importManager()).parse(buffer, ""));
    const clip = longest(root.animations ?? []);
    if (!clip) { disposeModel(root); throw new Error("This FBX has no animation in it."); }
    try { return { src: sceneSource(root, clip), kind: "rig" }; } finally { disposeModel(root); } // only its motion is kept
  }
  if (ext === "glb" || ext === "gltf") {
    const { GLTFLoader } = await import("./vendor/three/GLTFLoader.js");
    const gltf = await new GLTFLoader(importManager()).parseAsync(ext === "gltf" ? new TextDecoder().decode(buffer) : buffer, "");
    const clip = longest(gltf.animations ?? []);
    if (!clip) { disposeModel(gltf.scene); throw new Error("This model has no animation in it."); }
    try { return { src: sceneSource(gltf.scene, clip), kind: "rig" }; } finally { disposeModel(gltf.scene); }
  }
  throw new Error(`Animations can be ${ANIM_EXTENSIONS.map(e => "." + e).join(", ")}.`);
}

// --- Finding the bones ----------------------------------------------------------------------------
// Parts of a name that mean it isn't a body joint (substrings: none of them hides in a joint's name).
const SKIP = /twist|roll|nub|helper|pole|target|offset|attach|jiggle|ctrl|socket|weapon|corrective|bust|breast|skirt|hair|tail|cloth/;
const SKIP_TOKENS = new Set(["ik", "sp", "end", "fk", "mch", "org", "vb", "dummy"]);
const PREFIX_TOKENS = new Set(["bip01", "bip001", "bip", "j", "c", "def", "b", "bn", "bone", "jnt", "joint", "valvebiped", "armature", "character", "mixamorig", "cc", "base", "rig"]);
const PARTS = [
  ["finger", /thumb|index|middle|ring|pinky|little|pinkie/],
  ["forearm", /forearm|lowerarm|elbow|radius|lowarm|ulna|loarm/],
  ["arm", /upperarm|humerus|uparm|^arm\d*$|^shoulderarm$/],
  ["shoulder", /clavicle|shoulder|collar|clav/],
  ["hand", /hand|wrist/],
  ["thigh", /upleg|upperleg|thigh|femur|^hip\d*$|^leg\d*up$/],
  ["calf", /lowerleg|calf|knee|shin|tibia|^leg\d*$|lowleg|loleg/],
  ["foot", /foot|ankle/],
  ["toe", /toe|ball/],
];
const CMU_SIDE = /^([lr])(shoulder|collar|clavicle|humerus|uparm|upperarm|arm|elbow|forearm|lowerarm|radius|wrist|hand|femur|thigh|upleg|upperleg|hip|knee|tibia|leg|lowerleg|shin|calf|foot|ankle|toe|thumb|index|middle|ring|pinky|finger)/;

function classify(name) {
  const lower = name.toLowerCase();
  if (SKIP.test(lower.replace(/^mixamorig\d*:?/, ""))) return null;
  let tokens = lower.replace(/^mixamorig\d*:?/, "").replace(/([a-z])(\d)/g, "$1 $2").split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.some(t => SKIP_TOKENS.has(t))) return null;
  let side = null;
  if (tokens.includes("l") || /left/.test(lower)) side = "L";
  if (tokens.includes("r") || /right/.test(lower)) side = side ? null : "R";
  tokens = tokens.filter(t => !PREFIX_TOKENS.has(t) && t !== "l" && t !== "r");
  let s = tokens.filter(t => !/^\d+$/.test(t)).join("").replace(/left|right/g, "");
  const digits = tokens.filter(t => /^\d+$/.test(t)).join("");
  if (!side) {
    const m = CMU_SIDE.exec(s);
    if (m) { side = m[1].toUpperCase(); s = s.slice(1); }
  }
  const part = side ? PARTS.find(([, re]) => re.test(s) || re.test(s + digits))?.[0] : null;
  if (part) {
    const finger = part === "finger" ? (/thumb/.test(s) ? "thumb" : /index/.test(s) ? "index" : /middle/.test(s) ? "middle" : /ring/.test(s) ? "ring" : "pinky") : null;
    return { side, part, finger };
  }
  if (/hips|pelvis|^hip$|^root$|^cog$/.test(s)) return { part: "hips" };
  if (/neck/.test(s)) return { part: "neck" };
  if (/^head$|^head\d*$/.test(s) || (/head/.test(s) && !/top|end|nub/.test(s))) return { part: "head" };
  if (/spine|chest|back|torso|abdomen|waist|belly|stomach/.test(s)) return { part: "spine" };
  return null;
}

function findRoles(src) {
  const { names, parents } = src;
  const depth = i => { let d = 0; for (let k = parents[i]; k >= 0; k = parents[k]) d++; return d; };
  const kinds = names.map(classify);
  const ancestors = i => { const a = []; for (let k = parents[i]; k >= 0; k = parents[k]) a.push(k); return a; };
  const shallowest = test => names.map((_, i) => i).filter(i => kinds[i] && test(kinds[i]))
    .sort((a, b) => depth(a) - depth(b))[0] ?? -1;
  const roles = { L: { fingers: {} }, R: { fingers: {} } };
  for (const side of ["L", "R"]) {
    const r = roles[side];
    for (const part of ["shoulder", "arm", "forearm", "hand", "thigh", "calf", "foot", "toe"])
      r[part] = shallowest(k => k.side === side && k.part === part);
    // A rig without a separate clavicle names the upper arm "shoulder" (some BVHs): then it's the arm.
    if (r.arm < 0 && r.shoulder >= 0 && r.forearm >= 0) { r.arm = r.shoulder; r.shoulder = -1; }
    for (const finger of ["thumb", "index", "middle", "ring", "pinky"]) {
      const chain = names.map((_, i) => i).filter(i => kinds[i]?.side === side && kinds[i].finger === finger)
        .sort((a, b) => depth(a) - depth(b)).slice(0, 3);
      if (chain.length) r.fingers[finger] = chain;
    }
  }
  roles.head = shallowest(k => k.part === "head");
  roles.neck = shallowest(k => k.part === "neck");
  const thighs = [roles.L.thigh, roles.R.thigh].filter(i => i >= 0);
  roles.hips = shallowest(k => k.part === "hips");
  if (thighs.length === 2) {
    // The hips are the thighs' nearest common ancestor (a "root" above it doesn't count).
    const a = new Set([thighs[0], ...ancestors(thighs[0])]);
    const common = [thighs[1], ...ancestors(thighs[1])].find(i => a.has(i));
    if (common !== undefined) roles.hips = common;
  }
  const top = roles.neck >= 0 ? roles.neck : roles.head;
  roles.spine = [];
  if (top >= 0 && roles.hips >= 0) {
    for (let k = parents[top]; k >= 0 && k !== roles.hips; k = parents[k]) roles.spine.unshift(k);
    if (!ancestors(top).includes(roles.hips)) roles.spine = [];
  }
  return roles;
}

function vmdRoles(src) {
  const at = n => src.names.indexOf(n);
  const side = s => {
    const m = VMD_MAP(s);
    return { shoulder: at(m.shoulder), arm: at(m.arm), forearm: at(m.forearm), hand: at(m.hand), handTip: at(m.handTip),
             thigh: at(m.thigh), calf: at(m.calf), foot: at(m.foot), toe: -1, fingers: {} };
  };
  return { hips: at("下半身"), spine: [at("上半身"), at("上半身2")], neck: at("首"), head: at("頭"), L: side("L"), R: side("R") };
}

// --- The uma's rest (anims/rigs.json) ---------------------------------------------------------------
let rigsP = null;
export const loadRigs = () => rigsP ??= fetch("anims/rigs.json").then(r => {
  if (!r.ok) throw new Error(`anims/rigs.json: ${r.status}`);
  return r.json();
}).then(({ hands = {}, ...data }) => Object.fromEntries(Object.entries(data).map(([kind, rows]) => {
  const names = rows.map(r => r[0]), parents = rows.map(r => r[1]);
  const lt = rows.map(r => V().fromArray(r[2])), lq = rows.map(r => Q().fromArray(r[3]));
  const wp = names.map(V), wq = names.map(Q);
  worldOf(parents, lt, lq, wp, wq);
  return [kind, { names, parents, lt, lq, wp, wq, index: new Map(names.map((n, i) => [n, i])), hands: hands[kind] ?? {} }];
}))).catch(e => { rigsP = null; throw e; });

// The basis turning the source's world so up is +Y, she faces +Z and her left is +X.
function canonical(src, roles) {
  const { restP } = src;
  const top = roles.head >= 0 ? roles.head : roles.neck;
  const pairs = [[roles.L.thigh, roles.R.thigh], [roles.L.arm, roles.R.arm], [roles.L.shoulder, roles.R.shoulder]];
  const pair = pairs.find(([l, r]) => l >= 0 && r >= 0);
  if (top < 0 || roles.hips < 0 || !pair) return Q();
  const up = restP[top].clone().sub(restP[roles.hips]).normalize();
  const left = restP[pair[0]].clone().sub(restP[pair[1]]);
  left.addScaledVector(up, -left.dot(up)).normalize();
  const fwd = V().crossVectors(left, up);
  const basis = new THREE.Matrix4().makeBasis(left, up, fwd);
  return Q().setFromRotationMatrix(basis).invert();
}

// dst bone -> [src bone, src child, dst child] (children line the rests' limbs up; null keeps the rests).
function boneMap(rig, roles, kind) {
  const has = n => rig.index.has(n);
  const map = new Map();
  const set = (dst, src, srcChild = -1, dstChild = null, extra = null) => {
    if (has(dst) && src >= 0) map.set(dst, { src, srcChild: dstChild && has(dstChild) && srcChild >= 0 ? srcChild : -1, dstChild, ...extra });
  };
  set("Hip", roles.hips);
  const spine = roles.spine;
  if (spine.length) {
    set("Waist", spine[0]);
    set("Chest", spine[spine.length - 1]);
    if (has("Spine") && spine.length >= 3) set("Spine", spine[Math.floor(spine.length / 2)]);
  }
  set("Neck", roles.neck);
  set("Head", roles.head);
  const tall = has("Middle_01_L");
  for (const side of ["L", "R"]) {
    const r = roles[side];
    // T-pose rigs (Mixamo and the like) rest with their clavicles ~12.5° above relaxed: lifting the uma's
    // rest by that keeps her shoulders from shrugging (fortnite/xiv/mixamo.py); MMD rests relaxed.
    set(`Shoulder_${side}`, r.shoulder, -1, null, kind === "mmd" ? null : { lift: side === "L" ? 12.5 : -12.5 });
    set(`Arm_${side}`, r.arm, r.forearm, `Elbow_${side}`);
    set(`Elbow_${side}`, r.forearm, r.hand, `Wrist_${side}`);
    const knuckle = r.fingers.index?.[0] ?? r.fingers.middle?.[0] ?? r.handTip ?? -1;
    set(`Wrist_${side}`, r.hand, knuckle, `Index_01_${side}`);
    set(`Thigh_${side}`, r.thigh, r.calf, `Knee_${side}`);
    set(`Knee_${side}`, r.calf, r.foot, `Ankle_${side}`);
    set(`Ankle_${side}`, r.foot, r.toe, `Toe_${side}`);
    if (r.toe >= 0) set(`Toe_${side}`, r.toe);
    const fingers = { Thumb: r.fingers.thumb, Index: r.fingers.index, Middle: r.fingers.middle,
                      Ring: r.fingers.ring ?? r.fingers.pinky, Pinky: r.fingers.pinky ?? r.fingers.ring };
    if (!tall) fingers.Ring = r.fingers.ring ?? r.fingers.middle ?? r.fingers.pinky;
    for (const [name, chain] of Object.entries(fingers)) {
      if (!chain?.length) continue;
      const joints = tall ? ["01", "02", "03"] : ["01", "03"];
      // Each joint lines up by its own child, the tip as it rests (fortnite/xiv/mixamo.py).
      joints.forEach((j, k) => {
        const dst = `${name}_${j}_${side}`, next = joints[k + 1] ? `${name}_${joints[k + 1]}_${side}` : null;
        if (chain[k] !== undefined) set(dst, chain[k], chain[k + 1] ?? -1, next);
      });
    }
  }
  return map;
}

// --- Retargeting -----------------------------------------------------------------------------------
// One clip for a rig ("mini" or "tall") from a source read above.
export function retarget({ src, kind }, rig, name) {
  const roles = kind === "mmd" ? vmdRoles(src) : findRoles(src);
  const map = boneMap(rig, roles, kind);
  if (!map.has("Hip") || map.size < 8) throw new Error("Couldn't find a body in this animation (hips, spine and limbs).");
  const C = canonical(src, roles);
  const n = src.names.length;
  const srcRestP = src.restP.map(p => p.clone().applyQuaternion(C));
  const srcRestQ = src.restQ.map(q => C.clone().multiply(q));
  // The fixed turn per mapped bone that lines its rest up with its source's (retarget.py rest_align).
  const align = new Map();
  for (const [dst, m] of map) {
    const i = rig.index.get(dst);
    if (m.same) { align.set(dst, align.get(m.same) ?? Q()); continue; }
    if (m.lift) { align.set(dst, Q().setFromAxisAngle(V().set(0, 0, 1), THREE.MathUtils.degToRad(m.lift))); continue; }
    if (m.srcChild < 0) { align.set(dst, Q()); continue; }
    const vs = srcRestP[m.srcChild].clone().sub(srcRestP[m.src]);
    const vd = rig.wp[rig.index.get(m.dstChild)].clone().sub(rig.wp[i]);
    align.set(dst, vs.lengthSq() > 1e-12 && vd.lengthSq() > 1e-12 ? fromTo(vs, vd).invert() : Q());
  }
  // Hips travel scaled by leg length (hip height over the ankle's).
  const hipS = map.get("Hip").src, hipD = rig.index.get("Hip");
  const footS = roles.L.foot >= 0 ? roles.L.foot : roles.R.foot;
  const ankleD = rig.index.get("Ankle_L");
  const srcLeg = footS >= 0 ? srcRestP[hipS].y - srcRestP[footS].y : srcRestP[hipS].y;
  const dstLeg = ankleD !== undefined ? rig.wp[hipD].y - rig.wp[ankleD].y : rig.wp[hipD].y;
  const scale = Math.abs(srcLeg) > 1e-6 ? dstLeg / srcLeg : 1;

  const frames = src.frames, names = rig.names, out = new Map(), hip = new Float32Array(frames * 3);
  for (const dst of map.keys()) out.set(dst, new Float32Array(frames * 4));
  const pose = { p: Array.from({ length: n }, V), q: Array.from({ length: n }, Q) };
  const wq = names.map(Q), tmpQ = Q(), tmpP = V(), delta = Q();
  const restInv = srcRestQ.map(q => q.clone().invert());
  const parentInv = Q();
  for (let f = 0; f < frames; f++) {
    src.pose(f, pose);
    for (let i = 0; i < names.length; i++) {
      const k = rig.parents[i], m = map.get(names[i]);
      if (!m) { wq[i].multiplyQuaternions(k >= 0 ? wq[k] : tmpQ.identity(), rig.lq[i]); continue; }
      // world = (source world * source rest⁻¹) * align * uma rest
      delta.copy(C).multiply(pose.q[m.src]).multiply(restInv[m.src]);
      wq[i].copy(delta).multiply(align.get(names[i])).multiply(rig.wq[i]);
      parentInv.copy(k >= 0 ? wq[k] : tmpQ.identity()).invert();
      tmpQ.multiplyQuaternions(parentInv, wq[i]).toArray(out.get(names[i]), f * 4);
    }
    tmpP.copy(pose.p[hipS]).applyQuaternion(C).sub(srcRestP[hipS]).multiplyScalar(scale).add(rig.wp[hipD]);
    // Hip's parent (Position) rests at the origin unturned, so her world place is her local one.
    tmpP.toArray(hip, f * 3);
  }
  // A dancer from a group number is often off to one side: keep her sway, centred.
  let mx = 0, mz = 0;
  for (let f = 0; f < frames; f++) { mx += hip[f * 3]; mz += hip[f * 3 + 2]; }
  mx = mx / frames - rig.wp[hipD].x; mz = mz / frames - rig.wp[hipD].z;
  for (let f = 0; f < frames; f++) { hip[f * 3] -= mx; hip[f * 3 + 2] -= mz; }

  const times = Float32Array.from({ length: frames }, (_, f) => f / src.fps);
  const tracks = [new THREE.VectorKeyframeTrack("Hip.position", times, hip)];
  for (const [dst, values] of out) {
    for (let f = 1; f < frames; f++) { // no sudden flips between neighbouring keys
      let dot = 0;
      for (let c = 0; c < 4; c++) dot += values[f * 4 + c] * values[(f - 1) * 4 + c];
      if (dot < 0) for (let c = 0; c < 4; c++) values[f * 4 + c] *= -1;
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(`${dst}.quaternion`, times, values));
  }
  for (const [bone, q] of Object.entries(rig.hands)) {
    if (!map.has(bone)) tracks.push(new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, [0], q));
  }
  return new THREE.AnimationClip(name, (frames - 1) / src.fps, tracks);
}

// Reads a file once (it's kept for both sizes): resolves the shared source, or throws with a reason.
export async function readAnimation(file) {
  const source = await loadSource(file);
  if (source.src.frames < 2) throw new Error("This animation is a single frame.");
  return source;
}
