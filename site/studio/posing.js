// Posing: turning an uma's bones by hand, a keyframe at a time. A pose lives in a pose clip in her row of the
// timeline; each key in it holds the bones it sets, and Studio works out everything between keys. Editing where
// there's no pose clip makes one, starting from however she's standing at that moment, so any instant of a dance
// can be caught and changed. Outside the clip she goes back to what's underneath.
import * as THREE from "three";
import { HAND_SHAPES, bendLimb, isFinger, limbOf, mirrorName, mirrorPlace, mirrorTurn, shapeTurn } from "../pose-tools.js?v=fb5d5340";
import { limitTurn } from "../pose-limits.js?v=edddd0de";
import { EDITABLE, posable } from "./rig.js?v=2a0f9133";
import { emoteFor } from "./library.js?v=04d8ef28";
import { EPS, endOf, newClip } from "./model.js?v=28ee42dd";
import { settings } from "./store.js?v=e3dfaa0a";
import { clamp, round } from "./util.js?v=aacc31de";

export { HAND_SHAPES };
export const BONE_GROUPS = [
  ["Body", ["Hip", "Waist", "Spine", "Chest"]], ["Head", ["Neck", "Head"]],
  ["Left arm", ["Shoulder_L", "Arm_L", "Elbow_L", "Wrist_L"]], ["Right arm", ["Shoulder_R", "Arm_R", "Elbow_R", "Wrist_R"]],
  ["Left leg", ["Thigh_L", "Knee_L", "Ankle_L", "Toe_L"]], ["Right leg", ["Thigh_R", "Knee_R", "Ankle_R", "Toe_R"]],
  ...["L", "R"].map(s => [s === "L" ? "Left hand" : "Right hand", ["Thumb", "Index", "Middle", "Ring", "Pinky"].flatMap(f => [1, 2, 3].map(n => `${f}_0${n}_${s}`))]),
];
const PART = { Hip: "Hips", Waist: "Waist", Spine: "Spine", Chest: "Chest", Neck: "Neck", Head: "Head", Shoulder: "shoulder", Arm: "upper arm", Elbow: "elbow", Wrist: "hand", Thigh: "thigh", Knee: "knee", Ankle: "foot", Toe: "toes",
  Thumb: "thumb", Index: "index finger", Middle: "middle finger", Ring: "ring finger", Pinky: "little finger" };
export function boneLabel(name) {
  const m = /^([A-Za-z]+)(?:_0([1-3]))?(?:_([LR]))?$/.exec(name ?? "");
  if (!m) return name ?? "";
  const base = PART[m[1]] ?? m[1];
  return `${m[3] ? (m[3] === "L" ? "Left " : "Right ") : ""}${base}${m[2] ? `, joint ${m[2]}` : ""}`;
}
// What turning a joint each way does, in words, and the order the three are worked out in (the last twists it about its
// own length). [axis, label, something of hers, where a turn that counts up takes it]: which way up is differs from
// joint to joint and side to side, so it's worked out from the rig.
const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1], neg = v => v.map(n => -n);
const TURNS = {
  body: ["YXZ", [["x", "Lean forward", Y, Z], ["y", "Turn left", Z, X], ["z", "Lean left", Y, X]]], head: ["YXZ", [["x", "Look down", Y, Z], ["y", "Turn left", Z, X], ["z", "Tilt left", Y, X]]],
  Shoulder: ["ZYX", [["z", "Raise", "out", Y], ["y", "Move forward", "out", Z], ["x", "Roll", Y, Z]]], Arm: ["ZXY", [["z", "Raise at side", "out", Y], ["x", "Swing forward", "out", Z], ["y", "Twist", Y, Z]]],
  Elbow: ["XZY", [["x", "Bend forward", "out", Z], ["z", "Lift forearm", "out", Y], ["y", "Twist", Y, Z]]], Wrist: ["ZXY", [["z", "Bend up", "out", Y], ["x", "Towards thumb", "out", Z], ["y", "Twist", Y, Z]]],
  Thigh: ["XZY", [["x", "Swing forward", neg(Y), Z], ["z", "Out to side", neg(Y), "out"], ["y", "Twist out", Z, "out"]]], Knee: ["XZY", [["x", "Bend", neg(Y), neg(Z)], ["z", "Sideways", neg(Y), "out"], ["y", "Twist", Z, "out"]]],
  Ankle: ["XZY", [["x", "Point down", Z, neg(Y)], ["z", "Turn out", Z, "out"], ["y", "Tilt sideways", neg(Y), "out"]]], Toe: ["XZY", [["x", "Lift toes", Z, Y], ["z", "Turn out", Z, "out"], ["y", "Tilt sideways", neg(Y), "out"]]],
  Thumb: ["ZXY", [["x", "Curl", "own", neg(Z)], ["z", "Spread", "own", Y], ["y", "Twist", Y, Z]]], finger: ["ZXY", [["x", "Curl", "out", neg(Y)], ["z", "Spread", "out", Z], ["y", "Twist", Y, Z]]],
};
const turnsOf = name => { const part = /^[A-Za-z]+/.exec(name)[0]; return TURNS[part] ?? TURNS[/^(Head|Neck)$/.test(part) ? "head" : isFinger(name) ? "finger" : "body"]; };
const r5 = n => Math.round(n * 1e5) / 1e5;

export function createPosing({ doc, engine }) {
  let on = false, bone = null, drag = null;
  const uma = () => doc.activeUma, thing = o => o && engine.things.get(o.id), rigOf = o => thing(o)?.rig ?? null;
  const half = () => 0.5 / doc.project.settings.fps + EPS;
  const clipNow = o => o ? doc.clipAt(o, Math.min(doc.time, doc.project.settings.duration - 2 * EPS), ["pose"]) : null;
  const keyNow = clip => clip?.keys.find(k => Math.abs(k.t - (doc.time - clip.start)) <= half()) ?? null;

  // Her bones as her moves have them, whatever's held.
  const free = (o, rig, only = null) => engine.unheld(o, () => rig.capture(only));
  // The pose key being edited: found, or made from how she's standing.
  function ensure(o, bones = null) {
    const rig = rigOf(o);
    if (!rig) return null;
    let clip = clipNow(o);
    if (!clip) {
      const t = doc.time, D = doc.project.settings.duration, start = round(Math.max(0, t - 0.3));
      const next = Math.min(D, ...o.clips.filter(c => c.kind === "pose" && c.start > t + EPS).map(c => c.start));
      // Nothing else for her to do from here: the poses have her until the next ones. Else they take over for a moment.
      const alone = !o.clips.some(c => (c.kind === "dance" || c.kind === "emote") && endOf(c) > t && c.start < next), last = o.clips.findLast(c => c.kind === "pose" && c.start < t);
      if (alone && last?.keys.length) { // on from her last pose
        last.duration = round(next - last.start);
        clip = last;
        doc.touch(o.id);
        engine.update(doc.time, { dt: 0 });
      } else {
        clip = newClip("pose", start, Math.max(0.5, Math.min(alone ? Infinity : 4.3, next - start)), { tall: rig.tall, blendIn: start > 0 ? 0.3 : 0, blendOut: 0.3 });
        doc.placeClip(o, clip);
        o.open = true;
      }
    }
    let key = keyNow(clip);
    if (!key) {
      key = { t: round(Math.max(0, doc.time - clip.start)), e: "ease", bones: settings.poseWhole || !clip.keys.length || !bones ? free(o, rig) : free(o, rig, new Set(bones)) }; // (the first of a pose, or one put down by itself, is all of her)
      clip.keys.push(key);
      clip.keys.sort((a, b) => a.t - b.t);
    } else if (bones) for (const [name, row] of Object.entries(free(o, rig, new Set(bones.filter(b => !key.bones[b]))))) key.bones[name] = row;
    if (clip.tall !== rig.tall) clip.tall = rig.tall;
    return { clip, key, rig };
  }
  function write(key, name, q, p = undefined) {
    const old = key.bones[name] ?? [], row = q.toArray().map(r5);
    if (p) row.push(p.x, p.y, p.z); else row.push(...old.slice(4, 7));
    for (let i = 4; i < row.length; i++) row[i] = r5(row[i]);
    if (old.length >= 10) row.push(...old.slice(7));
    key.bones[name] = row;
  }
  // The keyed rotation of a bone (or where it is now).
  const turnOf = (o, name) => { const k = keyNow(clipNow(o)), row = k?.bones[name], node = rigOf(o)?.nodes.get(name); return row ? new THREE.Quaternion().fromArray(row).normalize() : node?.quaternion.clone() ?? new THREE.Quaternion(); };
  function limited(rig, name, q, was, state) {
    if (!settings.poseLimits) return q;
    const axes = rig.axes.get(name), rest = new THREE.Quaternion().fromArray(rig.restOf(name) ?? [0, 0, 0, 1]);
    state.last = limitTurn(name, q, { rest: axes?.rest, frame: axes?.frame, base: rest, was }, state.last ?? null);
    return q;
  }

  // --- Dragging a handle ---
  const wq = new THREE.Quaternion(), wp = new THREE.Vector3(), ws = new THREE.Vector3(), m = new THREE.Matrix4();
  function start(mode) {
    const o = uma(), held = limbOf(bone) && engine.holds.holding(o, bone);
    if (held) { drag = { o, held }; return true; } // a hand or foot that's held: its place is what moves
    const limb = mode === "translate" ? limbOf(bone) : null, e = ensure(o, limb ? limb.bones : [bone]);
    if (!e) return false;
    drag = { ...e, o, mode, state: {}, was: turnOf(o, bone) };
    if (limb) {
      const inverse = e.rig.model.matrixWorld.clone().invert(), axes = e.rig.axes.get(limb.bones[1]);
      drag.limb = limb;
      drag.joints = limb.bones.map(name => { const node = e.rig.nodes.get(name), j = { p: new THREE.Vector3(), w: new THREE.Quaternion(), l: turnOf(o, name) }; m.multiplyMatrices(inverse, node.matrixWorld).decompose(j.p, j.w, ws); return j; });
      drag.midRest = axes.frame.clone().multiply(axes.rest);
      drag.inverse = inverse;
    }
    return true;
  }
  function move(proxy) {
    if (!drag) return;
    if (drag.held) { const next = engine.holds.kept(drag.o, drag.held.limb, drag.held.to, { p: proxy.position, q: proxy.quaternion }); if (next) { Object.assign(drag.held, next); doc.touch(drag.o.id); } return; }
    const { o, key, rig, mode } = drag, node = rig.nodes.get(bone);
    if (mode === "rotate") {
      node.parent.matrixWorld.decompose(wp, wq, ws);
      write(key, bone, limited(rig, bone, wq.invert().multiply(proxy.quaternion).normalize(), drag.was, drag.state));
    } else if (drag.limb) {
      const local = bendLimb(drag.joints, wp.copy(proxy.position).applyMatrix4(drag.inverse), drag.limb, drag.midRest);
      drag.limb.bones.forEach((name, i) => { if (i < 2 || drag.limb.leg) write(key, name, limited(rig, name, local[i], drag.joints[i].l, drag.state[name] ??= {})); });
    } else if (bone === "Hip") write(key, bone, turnOf(o, bone), node.parent.worldToLocal(wp.copy(proxy.position)));
    doc.touch(o.id);
  }
  function end() { if (drag) { const label = drag.held ? "Move hold" : "Pose"; drag = null; doc.commit(label); } }
  function sync(proxy) {
    const o = uma(), node = rigOf(o)?.nodes.get(bone), held = node && limbOf(bone) && engine.holds.holding(o, bone), at = held && engine.holds.spotOf(o, bone);
    if (!node) return false;
    if (at) { proxy.position.copy(at.p); proxy.quaternion.copy(at.q); proxy.scale.set(1, 1, 1); return true; }
    node.updateWorldMatrix(true, false);
    node.matrixWorld.decompose(proxy.position, proxy.quaternion, ws);
    proxy.scale.set(1, 1, 1);
    return true;
  }

  // --- Whole-pose tools: each ends as one undo step ---
  const done = (o, label) => { doc.touch(o.id); doc.commit(label); return true; };
  function setBones(rows, label, o = uma()) { const e = ensure(o); if (!e) return false; Object.assign(e.key.bones, rows); return done(o, label); }
  // Which way each of a joint's turns counts up, on this rig: [{ axis, label, sign }].
  const signs = new Map();
  function turns(name, o = uma()) {
    const rig = rigOf(o), key = `${rig?.tall}|${name}`;
    if (signs.has(key)) return signs.get(key);
    const a = rig?.axes.get(name), whole = a ? a.frame.clone().multiply(a.rest) : new THREE.Quaternion(), out = [name.endsWith("_R") ? -1 : 1, 0, 0];
    const list = turnsOf(name)[1].map(([axis, label, of, to]) => {
      const about = new THREE.Vector3(+(axis === "x"), +(axis === "y"), +(axis === "z")).applyQuaternion(whole), part = of === "own" ? new THREE.Vector3(0, 1, 0).applyQuaternion(whole) : new THREE.Vector3(...(of === "out" ? out : of));
      return { axis, label, sign: about.cross(part).dot(new THREE.Vector3(...(to === "out" ? out : to))) < 0 ? -1 : 1 };
    });
    if (a) signs.set(key, list);
    return list;
  }
  function euler(name, o = uma()) { // degrees from her rest pose, in the order of turns()
    const rig = rigOf(o), rest = new THREE.Quaternion().fromArray(rig?.restOf(name) ?? [0, 0, 0, 1]);
    const e = new THREE.Euler().setFromQuaternion(rest.invert().multiply(turnOf(o, name)), turnsOf(name)[0]);
    return turns(name, o).map(({ axis, sign }) => sign * e[axis] * 180 / Math.PI);
  }
  function setEuler(name, deg, final) {
    const o = uma(), e = ensure(o, [name]);
    if (!e) return;
    const rest = new THREE.Quaternion().fromArray(e.rig.restOf(name)), by = new THREE.Euler(0, 0, 0, turnsOf(name)[0]);
    turns(name, o).forEach(({ axis, sign }, i) => { by[axis] = sign * deg[i] * Math.PI / 180; });
    write(e.key, name, limited(e.rig, name, rest.multiply(new THREE.Quaternion().setFromEuler(by)), turnOf(o, name), {}));
    doc.touch(o.id);
    if (final) doc.commit("Pose", { merge: true });
  }
  function mirrorRows(rig, rows, only = () => true) {
    const out = {};
    for (const [name, row] of Object.entries(rows)) {
      const mate = mirrorName(name), a = rig.axes.get(name), b = rig.axes.get(mate);
      if (!only(name) || !a || !b) continue;
      const next = mirrorTurn(new THREE.Quaternion().fromArray(row), a, b).toArray().map(r5);
      if (row.length >= 7) next.push(...mirrorPlace(new THREE.Vector3().fromArray(row, 4), a, b).toArray().map(r5));
      if (row.length >= 10) next.push(...row.slice(7));
      out[mate] = next;
    }
    return out;
  }
  function flip() { const o = uma(), rig = rigOf(o); return rig && setBones(mirrorRows(rig, free(o, rig)), "Mirror pose"); }
  function copySide(from) { const o = uma(), rig = rigOf(o); return rig && setBones(mirrorRows(rig, free(o, rig), n => n.endsWith(`_${from}`)), "Copy to the other side"); }
  function hand(shape, side) {
    const o = uma(), rig = rigOf(o), rows = {};
    for (const name of rig?.nodes.keys() ?? []) if (isFinger(name) && (!side || name.endsWith(`_${side}`))) { const a = rig.axes.get(name), q = a && shapeTurn(shape, name, a); if (q) rows[name] = q.toArray().map(r5); }
    return Object.keys(rows).length ? setBones(rows, "Hand shape") : false;
  }
  // A bone (or all of them) back to what she'd be doing without this pose.
  function reset(name = null) {
    const o = uma(), clip = clipNow(o), e = clip && ensure(o), th = thing(o);
    if (!e) return false;
    const hold = clip.keys;
    clip.keys = [];
    e.rig.pose(engine.layersOf(o, doc.time, th.entry));
    const rows = e.rig.capture(name ? new Set([name, ...(limbOf(name)?.bones ?? [])]) : null);
    clip.keys = hold;
    Object.assign(e.key.bones, rows);
    return done(o, name ? "Reset joint" : "Reset pose");
  }
  async function fromEmote(entry, at, final = true) {
    const o = uma(), th = thing(o);
    if (!th?.rig) return false;
    const own = emoteFor(entry, th.entry.outfit), url = th.rig.tall ? own.tallFile : own.file;
    let clip = engine.anim(url);
    for (let i = 0; !clip && i < 60; i++) { await new Promise(r => setTimeout(r, 100)); clip = engine.anim(url); }
    if (!clip) return false;
    th.rig.pose([{ clip, time: clamp(at, 0, 1) * clip.duration, w: 1 }]);
    const rows = th.rig.capture();
    if (final) return setBones(rows, "Use an emote's pose", o);
    const e = ensure(o);
    if (e) { Object.assign(e.key.bones, rows); doc.touch(o.id); }
    return !!e;
  }

  // The pose at the start of a clip that's been made (capture-ui.js): as keyframe rows, or put on her.
  function rowsOf(clip, o) { const rig = rigOf(o); if (!rig) return null; rig.pose([{ clip, time: 0, w: 1 }]); return rig.capture(); }
  const fromClip = (clip, o = uma()) => { const rows = rowsOf(clip, o); return !!rows && setBones(rows, "Pose from a picture", o); };
  const asSaved = rows => Object.fromEntries(Object.entries(rows).map(([n, r]) => [n, { q: r.slice(0, 4), ...(r.length >= 7 ? { p: r.slice(4, 7) } : {}), ...(r.length >= 10 ? { s: r.slice(7) } : {}) }]));
  const read = (clip, o) => { const rows = rowsOf(clip, o); return rows && { tall: rigOf(o).tall, bones: asSaved(rows) }; };

  // --- Saved poses: the same list Free mode's pose tool keeps (localStorage uma-poses) ---
  const SAVED = "uma-poses";
  const saved = () => { try { const list = JSON.parse(localStorage.getItem(SAVED) ?? "[]"); return Array.isArray(list) ? list.filter(p => p?.bones) : []; } catch { return []; } };
  const store = list => { try { localStorage.setItem(SAVED, JSON.stringify(list)); return true; } catch { return false; } };
  function savePose(name, image) {
    const rig = rigOf(uma());
    if (!rig) return false;
    return store([{ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, tall: rig.tall, at: Date.now(), bones: asSaved(rig.capture()), ...(image ? { thumb: image } : {}) }, ...saved()].slice(0, 100));
  }
  function usePose(pose) {
    const o = uma(), rig = rigOf(o), rows = {};
    if (!rig) return false;
    for (const [name, v] of Object.entries(pose.bones)) {
      if (!posable(name) || !Array.isArray(v?.q) || v.q.length !== 4 || !v.q.every(Number.isFinite)) continue;
      const same = !!pose.tall === rig.tall, p = Array.isArray(v.p) && v.p.length === 3 && v.p.every(Number.isFinite) ? v.p : null, k = engine.rest;
      rows[name] = [...v.q, ...(p && same ? p : p && name === "Hip" ? p.map(n => n * k[rig.tall ? "tall" : "mini"].hipY / k[pose.tall ? "tall" : "mini"].hipY) : [])];
    }
    return setBones(rows, "Use a saved pose", o);
  }
  let clipboard = null;
  const api = {
    get on() { return on && !!rigOf(uma()); }, set on(v) { on = v; if (!v) { bone = null; end(); } doc.emit("pose"); },
    get wanted() { return on; },
    get bone() { return bone; }, set bone(name) { const was = bone; bone = name; if (name && name !== was) api.onPick?.(name); doc.emit("pose"); },
    bones: () => { const rig = rigOf(uma()); return rig ? [...rig.nodes.keys()].filter(n => EDITABLE.test(n)) : []; },
    canMove: name => name === "Hip" || !!limbOf(name), rigNow: () => rigOf(uma()), turns, start, move, end, sync, flip, copySide, hand, reset, fromEmote, fromClip, read, euler, setEuler, clipNow: () => clipNow(uma()), keyNow: () => keyNow(clipNow(uma())),
    addKey() { const o = uma(), e = ensure(o); return e && done(o, "Add pose keyframe"); },
    dropKey() { const o = uma(), c = clipNow(o), k = keyNow(c); if (!k) return false; c.keys.splice(c.keys.indexOf(k), 1); return done(o, "Remove pose keyframe"); },
    copy() { const rig = rigOf(uma()); if (!rig) return false; clipboard = { tall: rig.tall, bones: Object.fromEntries(Object.entries(rig.capture()).map(([n, r]) => [n, { q: r.slice(0, 4), p: r.length >= 7 ? r.slice(4, 7) : null }])) }; return true; },
    paste: () => clipboard ? usePose(clipboard) : false, get canPaste() { return !!clipboard; }, saved, savePose, usePose, forget: at => store(saved().filter(p => p.at !== at)),
    keyBy(by) { const c = clipNow(uma()); if (!c) return null; const t = doc.time - c.start, list = c.keys.map(k => k.t), to = by > 0 ? list.find(x => x > t + half()) : list.findLast(x => x < t - half()); return to === undefined ? null : c.start + to; },
    endOf: () => { const c = clipNow(uma()); return c ? endOf(c) : null; },
  };
  return api;
}
