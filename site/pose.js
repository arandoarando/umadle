// Pose mode (free mode): the uma menu's Pose button holds an uma still in a pose built from an emote
// (Standing Idle at first, or any emote at any moment of it, or a saved pose) and lets every body
// bone, down to the finger joints, be turned, moved and resized with a gizmo or typed numbers.
//
// The pose is a layer over whatever animates her: her dance, Dance mix, an emote, a film's own
// mixers. apply() writes the posed values over the animated ones each frame (after the mixers, and
// before head tracking, props in her hands, the cloth and the draw), remembering the animated values;
// lift() puts those back before the mixers run again. three's PropertyMixer only writes a value that
// changed, so without lift() a still dance would leave the pose stuck on her after posing ends.
// Head tracking stays on top of the pose (headtrack.js turns the posed head).
//
// Each uma's pose is kept per stage entry (as headtrack.js does), so it survives an outfit or Tall
// swap; deltas are per bone name. Saved poses (up to 100) live on this device (localStorage).
import * as THREE from "three";
import { loadUmac } from "./umac.js?v=ce70a3f1";
import { createGizmo } from "./gizmo.js?v=f00f2ca0";
import { createAxisFields } from "./axis-fields.js?v=3ee08c3a";
import { keyOf } from "./keys.js?v=887c564c";
import { limitTurn } from "./pose-limits.js?v=edddd0de";
import { mirrorName, sideOf, mirrorTurn, mirrorChange, mirrorPlace, mirrorSize, HAND_SHAPES, isFinger, shapeTurn, limbOf, bendLimb } from "./pose-tools.js?v=fb5d5340";
import { emoteGroups, emoteThumb, groupedEmoteOptions } from "./emote-picker.js?v=ea27c39e";
import { FINGER, FINGERS, createFigure, handIcon } from "./pose-figure.js?v=f75db5b3";

export const MAX_POSES = 100;
const POSES_KEY = "uma-poses", LIMITS_KEY = "uma-pose-limits", BEND_KEY = "uma-pose-bend", LOCAL_KEY = "uma-pose-local", FINGERS_KEY = "uma-pose-fingers";
const DEFAULT_BASE = "standing-idle";
const UNDO_MAX = 100;
const DEG = Math.PI / 180;

// Joints by group, for the menu's list (her left and right). Twist helpers (ArmRoll, ShoulderRoll) and the
// hands' prop sockets are held with the pose but aren't edited directly.
export const POSE_CATEGORIES = [
  { id: "body", label: "Body", test: /^(Hip|Waist|Spine|Chest)$/ },
  { id: "head", label: "Head", test: /^(Neck|Head)$/ },
  { id: "armL", label: "Left arm", test: /^(Shoulder|Arm|Elbow|Wrist)_L$/ },
  { id: "armR", label: "Right arm", test: /^(Shoulder|Arm|Elbow|Wrist)_R$/ },
  { id: "handL", label: "Left hand", test: /^(Thumb|Index|Middle|Ring|Pinky)_0[1-3]_L$/ },
  { id: "handR", label: "Right hand", test: /^(Thumb|Index|Middle|Ring|Pinky)_0[1-3]_R$/ },
  { id: "legL", label: "Left leg", test: /^(Thigh|Knee|Ankle|Toe)_L$/ },
  { id: "legR", label: "Right leg", test: /^(Thigh|Knee|Ankle|Toe)_R$/ },
];
// Held still while posed (besides the editable ones): the root, the upper-body and ankle offsets,
// the twist bones and the hands' prop sockets.
const HELD = /^(Position|UpBody_Ctrl|Ankle_offset_[LR]|Toe_offset_[LR]|ArmRoll_[LR]|ShoulderRoll_[LR]|Hand_Attach_[LR])$/;
const PART = {
  Hip: "Hips", Waist: "Waist", Spine: "Spine", Chest: "Chest", Neck: "Neck", Head: "Head",
  Shoulder: "Shoulder", Arm: "Upper arm", Elbow: "Elbow", Wrist: "Wrist",
  Thigh: "Thigh", Knee: "Knee", Ankle: "Ankle", Toe: "Toes",
  Thumb: "Thumb", Index: "Index finger", Middle: "Middle finger", Ring: "Ring finger", Pinky: "Little finger",
};
const categoryOf = name => POSE_CATEGORIES.find(c => c.test.test(name))?.id ?? null;
const editable = name => categoryOf(name) !== null;
const posable = name => editable(name) || HELD.test(name);
// The face's animation locators (umac.js: the dance's expression and ear tracks drive their x).
// Posed, they hold the base's values (0, a plain face, where it has none), so her face stops
// following the dance; the Expression / Eyes / Mouth pickers still win over them.
const FACE = /^(Eye_[LR]_Ctrl|Mayu_[LR]_Ctrl|Mouth_Ctrl|Cheek_Ctrl|Ear_[LR]__\w+)$/;

const v3 = () => new THREE.Vector3(), q4 = () => new THREE.Quaternion(), one = () => new THREE.Vector3(1, 1, 1);
const flag = (key, on = false) => { try { const v = localStorage.getItem(key); return v === null ? on : v === "1"; } catch { return on; } };
const setFlag = (key, on) => { try { localStorage.setItem(key, on ? "1" : "0"); } catch {} };
const round = (n, k = 1e5) => Math.round(n * k) / k;

export function createPoser(app) {
  // app: stageEntries(), slotOf(entry) → index, charaOf(idx), t, askConfirm, scene, camera(), canvas
  const t = app.t ?? (s => s);
  const states = new WeakMap(); // stage entry → pose
  const rigs = new WeakMap(); // model → { bones: [{ bone, name, a: {q,p,s}, w: {q,p,s}, fallback }] }
  let catalog = null, rest = null;
  const clips = new Map();

  const loadCatalog = () => catalog ??= fetch("./emotes.json", { cache: "no-cache" })
    .then(r => { if (!r.ok) throw new Error(`emotes.json: ${r.status}`); return r.json(); })
    .catch(e => { catalog = null; throw e; });
  const loadRest = () => rest ??= fetch("./anims/rigs.json")
    .then(r => { if (!r.ok) throw new Error(`rigs.json: ${r.status}`); return r.json(); })
    .then(json => {
      const out = { frames: {} };
      for (const size of ["mini", "tall"]) {
        out[size] = new Map(json[size].map(([name, , , q]) => [name, new THREE.Quaternion(...q)]));
        // Each bone's parent's rotation in her own axes (parents come first), for the joint limits.
        const world = [];
        out.frames[size] = new Map(json[size].map(([name, parent], i) => {
          const frame = parent < 0 ? q4() : world[parent];
          world[i] = frame.clone().multiply(out[size].get(name));
          return [name, frame];
        }));
      }
      out.hipY = { mini: json.mini.find(b => b[0] === "Hip")[2][1], tall: json.tall.find(b => b[0] === "Hip")[2][1] };
      return out;
    })
    .catch(e => { rest = null; throw e; });
  const loadClip = file => {
    if (!clips.has(file)) clips.set(file, loadUmac(file).catch(e => { clips.delete(file); throw e; }));
    return clips.get(file);
  };

  function rigOf(model) {
    if (!rigs.has(model)) {
      const bones = [];
      model.traverse(o => {
        const face = !o.isBone && FACE.test(o.name);
        if ((face || (o.isBone && posable(o.name))) && !bones.some(b => b.name === o.name)) bones.push({
          bone: o, name: o.name, face, a: { q: q4(), p: v3(), s: v3() }, w: { q: null, p: null, s: null }, fallback: null,
        });
      });
      rigs.set(model, { bones, byName: new Map(bones.map(b => [b.name, b])) });
    }
    return rigs.get(model);
  }

  // The emote's values at `time` for each bone it moves: { q, p? } by name (its position only where
  // the clip moves it: the hips and the hands' sockets). Face tracks are left to the face.
  async function sampleEmote(id, time, tall, chara, part = 0) {
    const list = await loadCatalog();
    let entry = list.find(e => e.id === id) ?? list.find(e => e.id === DEFAULT_BASE);
    if (entry?.charas?.[chara]) entry = { ...entry, ...entry.charas[chara] };
    const clip = await loadClip(tall ? entry.tallFile : entry.file);
    const at = part ? part * clip.duration : THREE.MathUtils.clamp(time, 0, clip.duration);
    const out = new Map();
    for (const track of clip.tracks) {
      const f = /^([^.[\]]+)\.position\[x\]$/.exec(track.name);
      if (f && FACE.test(f[1])) { out.set(f[1], { f: track.createInterpolant().evaluate(at)[0] }); continue; }
      const m = /^([^.[\]]+)\.(quaternion|position|scale)$/.exec(track.name);
      if (!m || !posable(m[1])) continue;
      const v = track.createInterpolant().evaluate(at);
      const row = out.get(m[1]) ?? {};
      if (m[2] === "quaternion") row.q = new THREE.Quaternion().fromArray(v).normalize();
      else if (m[2] === "position") row.p = new THREE.Vector3().fromArray(v);
      else row.s = new THREE.Vector3().fromArray(v);
      out.set(m[1], row);
    }
    return { values: out, duration: clip.duration, at, id: entry.id };
  }

  // A saved pose as base values for this size: rotations as saved; positions only at the same size,
  // except the hips', scaled by the two rigs' hip heights.
  async function savedBase(saved, tall) {
    const r = await loadRest();
    const out = new Map(), same = !!saved.tall === tall;
    for (const [name, row] of Object.entries(saved.bones ?? {})) {
      if (FACE.test(name) && Number.isFinite(row?.f)) { out.set(name, { f: row.f }); continue; }
      if (!posable(name) || !Array.isArray(row?.q)) continue;
      const v = { q: new THREE.Quaternion().fromArray(row.q).normalize() };
      if (row.p && (same || name === "Hip")) {
        v.p = new THREE.Vector3().fromArray(row.p);
        if (!same) v.p.multiplyScalar(r.hipY[tall ? "tall" : "mini"] / r.hipY[saved.tall ? "tall" : "mini"]);
      }
      if (row.s) v.s = new THREE.Vector3().fromArray(row.s);
      out.set(name, v);
    }
    return out;
  }

  // Each held bone's rotation at rest and its parent's, in her own axes (pose-tools.js). The twist bones
  // aren't in rigs.json: theirs come from how the model was skinned.
  function axesOf(r, size, model) {
    const axes = new Map([...r[size]].map(([name, turn]) => [name, { rest: turn, frame: r.frames[size].get(name) }]));
    let skeletons = null;
    for (const { bone, name, face } of rigOf(model).bones) {
      const up = axes.get(bone.parent?.name);
      if (face || axes.has(name) || !up) continue;
      if (!skeletons) { skeletons = new Set(); model.traverse(o => { if (o.skeleton) skeletons.add(o.skeleton); }); }
      const own = q4();
      for (const { bones, boneInverses } of skeletons) {
        const i = bones.indexOf(bone), j = bones.indexOf(bone.parent);
        if (i < 0 || j < 0) continue;
        own.setFromRotationMatrix(new THREE.Matrix4().extractRotation(boneInverses[j].clone().multiply(boneInverses[i].clone().invert())));
        break;
      }
      axes.set(name, { rest: own, frame: up.frame.clone().multiply(up.rest) });
    }
    return axes;
  }
  // A base seen in a mirror: her left as her right was (faces too).
  function mirrorValues(values, axes) {
    const out = new Map();
    for (const [name, v] of values) {
      const mate = mirrorName(name), a = axes.get(name), b = axes.get(mate);
      if (v.f !== undefined) out.set(mate, v);
      else if (!a || !b) out.set(name, v);
      else out.set(mate, {
        ...(v.q ? { q: mirrorTurn(v.q, a, b) } : {}),
        ...(v.p ? { p: mirrorPlace(v.p, a, b) } : {}),
        ...(v.s ? { s: mirrorSize(v.s, a, b) } : {}),
      });
    }
    return out;
  }

  // (Re)build the base for her current size. Until it's ready the pose shows what she was doing.
  async function rebase(state, model) {
    const tall = !!model.userData.isTall, token = ++state.token;
    state.loading = true;
    try {
      const [r, values] = await Promise.all([loadRest(), state.base.kind === "saved"
        ? savedBase(state.base.pose, tall)
        : sampleEmote(state.base.id, state.base.time, tall, app.charaOf(app.slotOf(state.entry)), state.base.part).then(s => {
          if (token === state.token) { // not a slower, older load's
            state.duration = s.duration;
            if (state.base.part) { const { part, ...base } = state.base; state.base = { ...base, time: round(s.at, 100) }; }
          }
          return s.values;
        })]);
      if (token !== state.token) return;
      state.axes = axesOf(r, tall ? "tall" : "mini", model);
      state.values = state.base.mirror ? mirrorValues(values, state.axes) : values;
      state.hipY = r.hipY[tall ? "tall" : "mini"];
      state.rest = r[tall ? "tall" : "mini"];
      state.frames = r.frames[tall ? "tall" : "mini"];
      state.tall = tall;
      state.model = model;
    } catch (e) {
      if (token === state.token) { // hold her in the rest pose instead
        console.warn("Pose base didn't load", e);
        state.values = new Map();
        state.tall = tall;
        state.model = model;
      }
    } finally {
      if (token === state.token) { state.loading = false; app.onChange?.(); }
    }
  }

  const deltaOf = (state, name) => state.deltas.get(name);
  function ensureDelta(state, name) {
    if (!state.deltas.has(name)) state.deltas.set(name, { q: q4(), p: v3(), s: one() });
    return state.deltas.get(name);
  }

  // Her posed local values for one bone (from the base, her animated value, and the bone's change).
  const tq = q4(), tp = v3(), ts = v3();
  function target(state, rb, bare = false) { // bare: without the bone's own change
    const base = state.values.get(rb.name), d = bare ? null : deltaOf(state, rb.name);
    if (rb.face) return { q: null, p: tp.set(base?.f ?? 0, rb.a.p.y, rb.a.p.z), s: null };
    rb.fallback ??= rb.a.q.clone(); // a bone the base doesn't hold: as she was when posing started
    tq.copy(base?.q ?? state.rest?.get(rb.name) ?? rb.fallback);
    // Place and size are held too (as the base has them, else as she was when posing started), so a
    // dance or emote that moves or scales a bone can't show through the pose.
    const p = tp.copy(base?.p ?? (rb.fallbackP ??= rb.a.p.clone()));
    const s = ts.copy(base?.s ?? (rb.fallbackS ??= rb.a.s.clone()));
    if (d) {
      tq.multiply(d.q);
      p.add(d.p);
      s.multiply(d.s);
    }
    return { q: tq, p, s };
  }

  const COMPONENTS = [["q", "quaternion"], ["p", "position"], ["s", "scale"]];
  function writeModel(state, model) {
    const rig = rigOf(model);
    for (const rb of rig.bones) {
      // Whatever isn't what we wrote last is the animation's: remember it.
      for (const [c, key] of COMPONENTS) if (!rb.w[c] || !rb.bone[key].equals(rb.w[c])) rb.a[c].copy(rb.bone[key]);
    }
    if (!state.values) return false; // base still loading
    for (const rb of rig.bones) {
      const v = target(state, rb);
      for (const [c, key] of COMPONENTS) {
        if (v[c]) { rb.bone[key].copy(v[c]); (rb.w[c] ??= c === "q" ? q4() : v3()).copy(v[c]); }
        else { // no longer posed (a reset or undo): give back what the animation had, if we still hold it
          if (rb.w[c] && rb.bone[key].equals(rb.w[c])) rb.bone[key].copy(rb.a[c]);
          rb.w[c] = null;
        }
      }
    }
    model.userData.updateFace?.(); // the held face (the mixers' updateFace saw the dance's)
    model.updateMatrixWorld(true);
    return true;
  }

  // Joint limits (off unless turned on): only turns made while it's on are held to them.
  let limits = flag(LIMITS_KEY);
  function setLimits(on) { limits = on; setFlag(LIMITS_KEY, on); }
  // Turns a bone by `next` (its change from the base), within its limits. state.turning carries a drag
  // or scrub past the limit, per bone; the caller clears it when that ends.
  function turnBone(state, rb, next) {
    const d = ensureDelta(state, rb.name);
    if (!limits) { d.q.copy(next).normalize(); return; }
    const was = target(state, rb).q.clone();
    const base = was.clone().multiply(d.q.clone().invert()), local = base.clone().multiply(next).normalize();
    const last = state.turning?.get(rb.name) ?? null;
    const turn = limitTurn(rb.name, local, { rest: state.rest?.get(rb.name), frame: state.frames?.get(rb.name), base, was }, last);
    (state.turning ??= new Map()).set(rb.name, turn);
    d.q.copy(base.invert().multiply(local)).normalize();
  }

  // Turns a bone to a whole local rotation (its change is what's left over its base).
  const turnTo = (state, rb, local) => turnBone(state, rb, target(state, rb, true).q.clone().invert().multiply(local));

  // --- Hands and feet that take their arm or leg along ---------------------------------------------
  let bend = flag(BEND_KEY, true);
  function setBend(on) { bend = on; setFlag(BEND_KEY, on); }
  const bends = name => bend && !!limbOf(name);
  // A drag of a hand or foot: everything's worked out from how the limb was when it began.
  function startLimb(state, rb) {
    const limb = limbOf(rb.name), model = state.model, rig = model && rigOf(model), axes = limb && state.axes?.get(limb.bones[1]);
    const bones = limb?.bones.map(n => rig?.byName.get(n));
    if (!axes || !state.values || !bones.every(Boolean)) return null;
    model.updateWorldMatrix(true, true);
    const inverse = model.matrixWorld.clone().invert(), m = new THREE.Matrix4();
    const joints = bones.map(b => {
      const j = { p: v3(), w: q4(), l: target(state, b).q.clone() };
      m.multiplyMatrices(inverse, b.bone.matrixWorld).decompose(j.p, j.w, v3());
      return j;
    });
    return { limb, bones, joints, model, target: joints[2].p.clone(), midRest: axes.frame.clone().multiply(axes.rest) };
  }
  // The hand or foot to `drag.target` (in the model's space).
  function moveLimb(state, drag) {
    bendLimb(drag.joints, drag.target, drag.limb, drag.midRest).forEach((local, i) => {
      if (i < 2 || drag.limb.leg) turnTo(state, drag.bones[i], local);
    });
  }

  // Each frame after the mixers (and the paused / photo frames too): every posed uma in her pose.
  function apply() {
    if (pending.size) adoptPending();
    for (const entry of app.stageEntries()) {
      const state = states.get(entry), model = entry?.uma;
      if (!state || !model) continue;
      if (state.model !== model || state.tall !== !!model.userData.isTall) {
        if (!state.loading || state.pendingModel !== model) { state.pendingModel = model; rebase(state, model); }
        if (state.model !== model) { writeModel({ values: null }, model); continue; }
      }
      writeModel(state, model);
    }
  }
  function liftModel(model) {
    const rig = rigs.get(model);
    if (!rig) return;
    for (const rb of rig.bones) for (const [c, key] of COMPONENTS) {
      if (rb.w[c] && rb.bone[key].equals(rb.w[c])) rb.bone[key].copy(rb.a[c]);
      rb.w[c] = null;
    }
  }
  // Before the mixers run: the animated values back where the pose covered them.
  function lift() {
    for (const entry of app.stageEntries()) if (states.has(entry) && entry?.uma) liftModel(entry.uma);
  }

  function enter(idx, from = null, quiet = false) {
    const entry = app.stageEntries()[idx];
    if (!entry?.uma || states.has(entry)) return;
    pending.delete(idx);
    const state = {
      entry, base: from?.base ?? { kind: "emote", id: DEFAULT_BASE, time: 0 }, values: null, rest: null, deltas: from?.deltas ?? new Map(),
      bone: null, undo: [], redo: [], token: 0, loading: false, model: null, tall: null, duration: 0,
    };
    states.set(entry, state);
    rigs.delete(entry.uma); // fresh "as she was" values
    if (!quiet) apply(); // (adoptPending runs inside apply already)
  }
  function exit(idx) {
    const entry = app.stageEntries()[idx], state = entry && states.get(entry);
    if (!state) return;
    state.token++; // a base still loading is dropped
    if (entry.uma) {
      liftModel(entry.uma);
      entry.uma.userData.updateFace?.(); // her own face again, even while paused
      entry.uma.updateMatrixWorld(true);
    }
    states.delete(entry);
    if (entry.uma) rigs.delete(entry.uma);
  }
  // A new scene (a preset, a share link): nobody stays posed.
  function exitAll() {
    pending.clear();
    app.stageEntries().forEach((entry, idx) => { if (states.has(entry)) exit(idx); });
  }
  // Load the base again for her current model (before the first load is done too: that one is dropped).
  function rebaseNow(state) {
    const model = state.model ?? state.entry.uma;
    if (model) { state.pendingModel = model; rebase(state, model); }
  }
  const stateAt = idx => { const e = app.stageEntries()[idx]; return e ? states.get(e) ?? null : null; };
  const isPosing = idx => idx !== null && idx !== undefined && !!stateAt(idx);
  const anyPosing = () => app.stageEntries().some(e => states.has(e));

  // --- Share links and saved scenes --------------------------------------------------------------
  // One row per posed uma: [slot, base, bones]. base is ["e", emote id, time in ms] or ["s", tall 0/1,
  // bones] (a saved pose travels whole: it isn't on the other device), then 1 if it's flipped. bones are [name, flags, ...ints]:
  // flags 1 rotation (4 × 1e4), 2 place (3 × 1e4), 4 size (3 × 1e3), 8 face (1 × 1e4). Arrays, not
  // objects, so a synced scene keeps to sync.php's key rules.
  // Bounds keep to the pose editor's range and to sync.php (numbers within 1e6, arrays of 100).
  const Q = 1e4, P = 1e4, S = 1e3, MAX_ROWS = 100, LIMIT = 1e6;
  const ints = (list, k) => list.map(n => THREE.MathUtils.clamp(Math.round(n * k), -LIMIT, LIMIT));
  function packBone(name, { q, p, s, f }) {
    let flags = 0;
    const out = [];
    if (q) { flags |= 1; out.push(...ints(q, Q)); }
    if (p) { flags |= 2; out.push(...ints(p, P)); }
    if (s) { flags |= 4; out.push(...ints(s, S)); }
    if (Number.isFinite(f)) { flags |= 8; out.push(...ints([f], Q)); }
    return flags ? [name, flags, ...out] : null;
  }
  function unpackBone(row) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || !Number.isInteger(row[1])) return null;
    const [name, flags] = row;
    if (!(posable(name) || FACE.test(name)) || flags < 1 || flags > 15) return null;
    const nums = row.slice(2);
    if (nums.length > 11 || !nums.every(n => Number.isFinite(n) && Math.abs(n) <= LIMIT)) return null;
    let at = 0;
    const take = (n, k) => { const v = nums.slice(at, at + n).map(x => x / k); at += n; return v.length === n ? v : null; };
    const out = {};
    if (flags & 1) out.q = take(4, Q);
    if (flags & 2) out.p = take(3, P);
    if (flags & 4) out.s = take(3, S);
    if (flags & 8) out.f = take(1, Q)?.[0];
    if (Object.values(out).some(v => v === null || v === undefined) || at !== nums.length) return null;
    if (out.q && !out.q.some(n => n !== 0)) return null;
    if (out.q && out.q.some(n => Math.abs(n) > 1.001)) return null;
    if (out.s) out.s = out.s.map(n => THREE.MathUtils.clamp(n, 0.05, 20)); // the editor's range
    return { name, ...out };
  }
  const turned = d => Math.abs(d.q.w) < 1 - 1e-9;
  function exportSlots(count) {
    const rows = [];
    for (let idx = 0; idx < count; idx++) {
      const state = stateAt(idx), wait = pending.get(idx);
      const base = state?.base ?? wait?.base, deltas = state?.deltas ?? wait?.deltas;
      if (!base) continue;
      const head = base.kind === "saved"
        ? ["s", base.pose?.tall ? 1 : 0, Object.entries(base.pose?.bones ?? {}).map(([n, v]) => packBone(n, v)).filter(Boolean).slice(0, MAX_ROWS)]
        : ["e", base.id, THREE.MathUtils.clamp(Math.round((+base.time || 0) * 1000), 0, LIMIT)];
      if (base.mirror) head.push(1);
      const bones = [...deltas].map(([n, d]) => packBone(n, {
        q: turned(d) ? d.q.toArray() : null,
        p: d.p.lengthSq() > 0 ? d.p.toArray() : null,
        s: d.s.x !== 1 || d.s.y !== 1 || d.s.z !== 1 ? d.s.toArray() : null,
      })).filter(Boolean);
      rows.push([idx, head, bones]);
    }
    return rows;
  }
  function readRow(row) {
    if (!Array.isArray(row) || !Number.isInteger(row[0]) || row[0] < 0 || row[0] >= 100 || !Array.isArray(row[1])) return null;
    const [idx, head, list] = row;
    let base;
    if (head[0] === "e" && typeof head[1] === "string" && /^[a-z0-9_-]{1,120}$/i.test(head[1]) && Number.isFinite(head[2])) {
      base = { kind: "emote", id: head[1], time: THREE.MathUtils.clamp(head[2] / 1000, 0, LIMIT / 1000) };
    } else if (head[0] === "s" && Array.isArray(head[2])) {
      const bones = {};
      for (const b of head[2].slice(0, MAX_ROWS)) {
        const v = unpackBone(b);
        if (!v) continue;
        if (FACE.test(v.name)) { if (Number.isFinite(v.f)) bones[v.name] = { f: v.f }; }
        else if (v.q) bones[v.name] = { q: v.q, ...(v.p ? { p: v.p } : {}), ...(v.s ? { s: v.s } : {}) };
      }
      base = { kind: "saved", id: null, pose: { name: "", tall: head[1] === 1, bones } };
    } else return null;
    if (head[3] === 1) base.mirror = true;
    const deltas = new Map();
    for (const b of Array.isArray(list) ? list.slice(0, MAX_ROWS) : []) {
      const v = unpackBone(b);
      if (!v || !posable(v.name) || v.f !== undefined) continue; // (a copied limb brings its twist bones)
      deltas.set(v.name, {
        q: v.q ? new THREE.Quaternion().fromArray(v.q).normalize() : q4(),
        p: v.p ? new THREE.Vector3().fromArray(v.p) : v3(),
        s: v.s ? new THREE.Vector3().fromArray(v.s) : one(),
      });
    }
    return { idx, base, deltas };
  }
  const readRows = rows => new Map((Array.isArray(rows) ? rows.slice(0, 100) : []).map(readRow).filter(Boolean).map(r => [r.idx, r]));
  // A new scene's poses: each uma takes hers once she's on the stage (a link's umas load after it's read).
  const pending = new Map();
  let pendingUntil = 0;
  function importSlots(rows) {
    exitAll();
    for (const [idx, r] of readRows(rows)) pending.set(idx, r);
    pendingUntil = Date.now() + 120_000;
    apply();
  }
  function adoptPending() {
    if (Date.now() > pendingUntil) { pending.clear(); return; }
    const entries = app.stageEntries();
    let any = false;
    for (const [idx, r] of pending) {
      if (!entries[idx]?.uma) continue;
      enter(idx, r, true);
      any = true;
    }
    if (any) app.onChange?.();
  }
  // The stage's slots changed: an uma removed (the ones after her move up one) or the crowd cut down.
  function removePending(idx) {
    const moved = [...pending].filter(([i]) => i !== idx).map(([i, r]) => [i > idx ? i - 1 : i, { ...r, idx: i > idx ? i - 1 : i }]);
    pending.clear();
    for (const [i, r] of moved) pending.set(i, r);
  }
  function prunePending(count) { for (const i of [...pending.keys()]) if (i >= count) pending.delete(i); }
  // --- Undo --------------------------------------------------------------------------------------
  const snapshotOf = state => ({
    base: { ...state.base },
    deltas: [...state.deltas].map(([n, d]) => [n, { q: d.q.clone(), p: d.p.clone(), s: d.s.clone() }]),
  });
  function pushUndo(state) {
    state.undo.push(snapshotOf(state));
    if (state.undo.length > UNDO_MAX) state.undo.shift();
    state.redone = state.redo; // kept until the step proves to be one (dropIdle)
    state.redo = [];
  }
  const isChange = d => turned(d) || d.p.lengthSq() > 0 || d.s.x !== 1 || d.s.y !== 1 || d.s.z !== 1;
  const looks = ({ base, deltas }) => JSON.stringify([base, deltas.filter(([, d]) => isChange(d))
    .map(([n, d]) => [n, ...d.q.toArray(), ...d.p.toArray(), ...d.s.toArray()].map(v => typeof v === "number" ? round(v, 1e7) : v))
    .sort((x, y) => x[0] < y[0] ? -1 : 1)]);
  // A press that moved nothing isn't a step.
  function dropIdle(state) {
    const last = state.undo.at(-1);
    if (!last || looks(last) !== looks(snapshotOf(state))) return;
    state.undo.pop();
    state.deltas = new Map(last.deltas);
    state.redo = state.redone ?? [];
  }
  function step(idx, from, to) {
    const state = stateAt(idx), snap = state?.[from].pop();
    if (!snap) return false;
    state[to].push(snapshotOf(state));
    const rebaseNeeded = JSON.stringify(snap.base) !== JSON.stringify(state.base);
    state.base = snap.base;
    state.deltas = new Map(snap.deltas);
    state.typed = null;
    if (rebaseNeeded) rebaseNow(state);
    return true;
  }
  const undo = idx => step(idx, "undo", "redo"), redo = idx => step(idx, "redo", "undo");

  // --- Mirroring, hand shapes, copying ---------------------------------------------------------------
  const ready = state => !!state?.values && !!state.axes && !state.loading;
  // The whole pose the other way round.
  function flipPose(idx) {
    const state = stateAt(idx);
    if (!ready(state)) return false;
    pushUndo(state);
    const deltas = new Map();
    for (const [name, d] of state.deltas) {
      const mate = mirrorName(name), a = state.axes.get(name), b = state.axes.get(mate);
      if (a && b) deltas.set(mate, { q: mirrorChange(d.q, a, b), p: mirrorPlace(d.p, a, b), s: mirrorSize(d.s, a, b) });
    }
    const { mirror, ...base } = state.base;
    state.base = mirror ? base : { ...base, mirror: true };
    state.deltas = deltas;
    state.typed = null;
    rebaseNow(state);
    return true;
  }
  // The arm (with its hand) or leg a bone belongs to, as it is now, onto her other side; or both (whole).
  const LEG = /^(Thigh|Knee|Ankle|Toe)_/;
  function copyLimb(idx, bone, whole = false) {
    const state = stateAt(idx), side = bone && sideOf(bone);
    if (!side || !ready(state) || !state.model) return false;
    const rig = rigOf(state.model), leg = LEG.test(bone), todo = [];
    for (const rb of rig.bones) {
      const mate = rig.byName.get(mirrorName(rb.name)), a = state.axes.get(rb.name), b = state.axes.get(mate?.name);
      if (rb.face || sideOf(rb.name) !== side || !whole && LEG.test(rb.name) !== leg || !mate || !a || !b) continue;
      const from = target(state, rb), d = state.deltas.get(rb.name);
      const q = mirrorTurn(from.q, a, b), s = mirrorSize(from.s, a, b);
      const p = state.values.get(rb.name)?.p || d?.p.lengthSq() > 0 ? mirrorPlace(from.p, a, b) : null;
      const base = target(state, mate, true);
      const near = q.angleTo(base.q) < 1e-3;
      todo.push([mate.name, {
        q: near ? q4() : base.q.clone().invert().multiply(q).normalize(),
        p: p ? p.sub(base.p) : v3(),
        s: new THREE.Vector3(...[0, 1, 2].map(i => round(s.getComponent(i) / (base.s.getComponent(i) || 1), 1e6))),
      }]);
    }
    if (!todo.length) return false;
    pushUndo(state);
    for (const [name, d] of todo) {
      if (d.p.lengthSq() < 1e-10) d.p.set(0, 0, 0);
      if (isChange(d)) state.deltas.set(name, d); else state.deltas.delete(name);
    }
    dropIdle(state);
    state.typed = null;
    return true;
  }
  // side: "L", "R" or "" for both.
  function shapeHands(idx, id, side = "") {
    const state = stateAt(idx), shape = HAND_SHAPES.find(h => h.id === id);
    if (!shape || !ready(state) || !state.model) return false;
    pushUndo(state);
    for (const rb of rigOf(state.model).bones) {
      const local = (!side || sideOf(rb.name) === side) && state.axes.has(rb.name) ? shapeTurn(shape, rb.name, state.axes.get(rb.name)) : null;
      if (local) ensureDelta(state, rb.name).q.copy(target(state, rb, true).q.clone().invert().multiply(local)).normalize();
    }
    dropIdle(state);
    state.typed = null;
    return true;
  }
  // What Reset bone puts back: the bone, or the whole limb a dragged hand or foot took along.
  const resettable = (state, name) => (bends(name) ? limbOf(name).bones : [name]).filter(n => state.deltas.has(n));
  let copied = null;
  function copyPose(idx) {
    const state = stateAt(idx);
    if (!ready(state)) return false;
    copied = { ...snapshotOf(state), hipY: state.hipY };
    return true;
  }
  function pastePose(idx) {
    const state = stateAt(idx);
    if (!copied || !ready(state)) return false;
    pushUndo(state);
    const k = state.hipY / copied.hipY || 1; // moves, from one size of uma to the other
    state.base = { ...copied.base };
    state.deltas = new Map(copied.deltas.map(([n, d]) => [n, { q: d.q.clone(), p: d.p.clone().multiplyScalar(k), s: d.s.clone() }]));
    state.typed = null;
    dropIdle(state);
    rebaseNow(state);
    return true;
  }

  // --- Saved poses -------------------------------------------------------------------------------
  let saved = null; // the parsed list, until it changes (here or in another tab)
  addEventListener("storage", e => { if (e.key === POSES_KEY || e.key === null) saved = null; });
  function readSaved() {
    if (saved) return saved;
    try { const list = JSON.parse(localStorage.getItem(POSES_KEY)); saved = Array.isArray(list) ? list.filter(p => p?.bones) : []; if (saved.some(p => !p.id)) { saved = saved.map(p => p.id ? p : { ...p, id: newId() }); try { localStorage.setItem(POSES_KEY, JSON.stringify(saved)); } catch {} } return saved; }
    catch { return saved = []; }
  }
  function writeSaved(list) {
    try { localStorage.setItem(POSES_KEY, JSON.stringify(list)); saved = list; return true; } catch { saved = null; return false; }
  }
  const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  // Her whole pose as it shows (absolute local values of every held bone).
  function capture(idx, name) {
    const state = stateAt(idx), model = app.stageEntries()[idx]?.uma;
    if (!state?.values || state.loading || !model) return null; // mid-rebase: the old base's values
    const rig = rigOf(model), bones = {};
    for (const rb of rig.bones) {
      if (rb.face) { const f = round(target(state, rb).p.x); if (f) bones[rb.name] = { f }; continue; }
      // Place and size only where the pose sets them: the rest is her own build, not another uma's.
      const base = state.values.get(rb.name), d = state.deltas.get(rb.name);
      const v = target(state, rb), row = { q: v.q.toArray().map(n => round(n)) };
      if (base?.p || (d && d.p.lengthSq() > 0)) row.p = v.p.toArray().map(n => round(n));
      if (base?.s || (d && (d.s.x !== 1 || d.s.y !== 1 || d.s.z !== 1))) row.s = v.s.toArray().map(n => round(n));
      bones[rb.name] = row;
    }
    return { name, tall: !!model.userData.isTall, at: Date.now(), bones };
  }
  // over: the id of the saved pose to replace (it keeps its name). thumb: its picture (a data URL).
  function savePose(idx, name, { thumb = null, over = null } = {}) {
    const list = [...readSaved()], at = over ? list.findIndex(p => p.id === over) : list.length;
    if (at < 0) return { error: "gone" };
    if (!over && list.length >= MAX_POSES) return { error: "full" };
    const pose = capture(idx, over ? list[at].name : name);
    if (!pose) return { error: "busy" };
    pose.id = over ?? newId();
    list[at] = thumb ? { ...pose, thumb } : pose;
    if (writeSaved(list)) return { pose };
    list[at] = pose; // no room for its picture
    return thumb && writeSaved(list) ? { pose } : { error: "storage" };
  }
  const deletePose = id => writeSaved(readSaved().filter(p => p.id !== id));
  const renamePose = (id, name) => writeSaved(readSaved().map(p => p.id === id ? { ...p, name } : p));
  // A file of saved poses, to keep or take to another device.
  const exportFile = () => JSON.stringify({ app: "umadle", type: "poses", version: 1, poses: readSaved().map(({ id, ...p }) => p) });
  const nums = (list, n, max) => Array.isArray(list) && list.length === n && list.every(v => Number.isFinite(v) && Math.abs(v) <= max);
  function cleanPose(p) { // only what a saved pose holds, or null
    if (!p || typeof p !== "object" || !p.bones || typeof p.bones !== "object") return null;
    const bones = {};
    for (const [name, row] of Object.entries(p.bones).slice(0, 200)) {
      if (FACE.test(name)) { if (Number.isFinite(row?.f)) bones[name] = { f: row.f }; continue; }
      if (!posable(name) || !nums(row?.q, 4, 1.001) || !row.q.some(v => v !== 0)) continue;
      bones[name] = { q: row.q, ...(nums(row.p, 3, 100) ? { p: row.p } : {}),
        ...(nums(row.s, 3, 1e3) ? { s: row.s.map(v => THREE.MathUtils.clamp(v, 0.05, 20)) } : {}) };
    }
    if (!Object.values(bones).some(b => b.q)) return null;
    const thumb = typeof p.thumb === "string" && p.thumb.length < 60000 && /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(p.thumb) ? p.thumb : null;
    return { name: String(p.name ?? "").trim().slice(0, 40), tall: !!p.tall, at: Number.isFinite(p.at) ? p.at : Date.now(), bones, ...(thumb ? { thumb } : {}) };
  }
  // → { added, skipped (already here), left (no room) } or { error }
  function importFile(text) {
    let data;
    try { data = JSON.parse(text); } catch { return { error: "file" }; }
    const found = (Array.isArray(data?.poses) ? data.poses : []).map(cleanPose).filter(Boolean);
    if (!found.length) return { error: "file" };
    const list = [...readSaved()], key = p => JSON.stringify([p.name, p.bones]), have = new Set(list.map(key));
    let added = 0, skipped = 0, left = 0;
    for (const p of found) {
      if (have.has(key(p))) { skipped++; continue; }
      if (list.length >= MAX_POSES) { left++; continue; }
      have.add(key(p));
      list.push({ ...p, id: newId() + list.length.toString(36) });
      added++;
    }
    return !added || writeSaved(list) ? { added, skipped, left } : { error: "storage" };
  }
  function loadPose(idx, id) {
    const state = stateAt(idx), pose = readSaved().find(p => p.id === id);
    if (!state || !pose) return false;
    pushUndo(state);
    const { thumb, ...bare } = pose; // undo compares bases: not their pictures
    state.base = { kind: "saved", id, pose: bare };
    state.deltas = new Map();
    state.typed = null;
    rebaseNow(state);
    return true;
  }
  // A pose made elsewhere ({ tall, bones }, from a picture): hers from now on, like a loaded one.
  function takePose(idx, found) {
    const state = stateAt(idx), pose = cleanPose(found);
    if (!state || !pose) return false;
    pushUndo(state);
    state.base = { kind: "saved", id: null, pose };
    state.deltas = new Map();
    state.typed = null;
    rebaseNow(state);
    return true;
  }
  // part: how far through it (0 to 1), as its length isn't known until it has loaded.
  function setBase(idx, id, part = 0) {
    const state = stateAt(idx);
    if (!state) return;
    pushUndo(state);
    state.base = { kind: "emote", id, time: 0, ...(part ? { part } : {}) };
    rebaseNow(state);
  }
  // Scrubbing the moment: one undo step per scrub (`done` false while dragging).
  function setBaseTime(idx, time, done) {
    const state = stateAt(idx);
    if (!state || state.base.kind !== "emote") return;
    if (!state.scrubbing) { pushUndo(state); state.scrubbing = true; }
    if (done) state.scrubbing = false;
    state.base = { ...state.base, time };
    rebaseNow(state);
  }

  return {
    apply, lift, enter, exit, exitAll, exportSlots, importSlots, removePending, prunePending, isPosing, anyPosing, stateAt, undo, redo, pushUndo, dropIdle, ensureDelta, rigOf, target,
    readSaved, savePose, deletePose, renamePose, exportFile, importFile, loadPose, takePose, setBase, setBaseTime, loadCatalog, turnBone, setLimits,
    flipPose, copyLimb, shapeHands, copyPose, pastePose, bends, startLimb, moveLimb, setBend, resettable, ready,
    get limits() { return limits; },
    get bend() { return bend; },
    get copied() { return !!copied; },
    resetBone(idx, name) {
      const s = stateAt(idx), names = s ? resettable(s, name) : [];
      if (!names.length) return;
      pushUndo(s);
      s.typed = null;
      for (const n of names) s.deltas.delete(n);
    },
    resetAll(idx) { const s = stateAt(idx); if (s?.deltas.size) { pushUndo(s); s.typed = null; s.deltas.clear(); } },
    // Remember an uma's animated values again from scratch (e.g. after the film put the live pose back).
    get size() { return app.stageEntries().filter(e => states.has(e)).length; },
  };
}

// --- The menu's pose panel ------------------------------------------------------------------------
// ui: the #uma-menu's pose section; ctx: selected(), live(), place(), refresh() (the menu's sync).
export function createPoseUi(poser, section, ctx) {
  const { t = s => s } = ctx;
  const $ = sel => section.querySelector(sel);
  const baseSelect = $(".pose-base"), timeInput = $(".pose-time"), timeOut = $(".pose-time-out");
  const boneSelect = $(".pose-bone"), figureBox = $(".pose-figure"), fingersBox = $(".pose-fingers"), endBtn = $(".pose-end");
  const toolButtons = [...section.querySelectorAll("[data-pose-tool]")];
  const status = $(".pose-status");
  const strip = $(".pose-emote-strip"), savedList = $(".pose-list"), nameInput = $(".pose-name");
  const resetBoneBtn = $(".pose-reset-bone"), resetAllBtn = $(".pose-reset-all"), undoBtn = $(".pose-undo"), redoBtn = $(".pose-redo");
  const saveBtn = $(".pose-save"), deleteBtn = $(".pose-delete"), replaceBtn = $(".pose-replace");
  const exportBtn = $(".pose-export"), importBtn = $(".pose-import"), fileInput = $(".pose-file");
  const limitsBtn = $(".pose-limits"), bendBtn = $(".pose-bend"), localBtn = $(".pose-local"), allFingersBtn = $(".pose-fingers-on");
  const copyLimbBtn = $(".pose-copy-limb"), flipBtn = $(".pose-flip"), copyBtn = $(".pose-copy"), pasteBtn = $(".pose-paste");
  const toRightBtn = $(".pose-to-right"), toLeftBtn = $(".pose-to-left"), shapesBox = $(".pose-shapes");
  const sideButtons = [...section.querySelectorAll("[data-side]")], kindButtons = [...section.querySelectorAll(".pose-kinds [data-kind]")];
  let tool = null, catalogReady = false, shown = false;

  const idx = () => ctx.selected();
  const state = () => (idx() === null ? null : poser.stateAt(idx()));
  const model = () => (idx() === null ? null : ctx.modelFor(idx()));
  const boneOf = name => { const m = model(); return m ? poser.rigOf(m).byName.get(name) ?? null : null; };
  const say = text => { status.textContent = text ? t(text) : ""; };

  let allFingers = flag(FINGERS_KEY), handSide = "", kind = "emotes";
  const fingerSide = name => FINGER.exec(name ?? "")?.[3] ?? /^Wrist_([LR])$/.exec(name ?? "")?.[1] ?? null;

  const partLabel = (name, mitten = false) => { // mitten: a Mini hand, whose four fingers are one
    const m = /^([A-Za-z]+?)(?:_0([1-3]))?_?[LR]?$/.exec(name);
    const part = m ? (mitten && m[1] === "Index" ? "Fingers" : PART[m[1]] ?? m[1]) : name;
    const joint = m?.[2] ? `${t(part)} ${mitten && m[2] === "3" ? 2 : m[2]}` : t(part), side = sideOf(name);
    return side ? `${joint} ${t(side === "L" ? "(left)" : "(right)")}` : joint;
  };

  // Markers on each joint: tap one to pick it.
  const markerGeo = new THREE.SphereGeometry(1, 12, 8);
  const markerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, transparent: true, opacity: 0.9 });
  const pickedMat = new THREE.MeshBasicMaterial({ color: 0xff4fa0, depthTest: false, depthWrite: false, transparent: true, opacity: 1 });
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xc0306f, depthTest: false, depthWrite: false, transparent: true, opacity: 0.9 });
  const markers = new THREE.Group();
  markers.name = "pose-markers";
  markers.visible = false;
  ctx.scene.add(markers);
  const pool = [];
  const at = v3(), cam = v3();
  function markerFor(i) {
    if (!pool[i]) {
      const g = new THREE.Group();
      const outer = new THREE.Mesh(markerGeo, ringMat), inner = new THREE.Mesh(markerGeo, markerMat);
      inner.scale.setScalar(0.7);
      outer.renderOrder = 998; inner.renderOrder = 999;
      g.add(outer, inner);
      g.userData.inner = inner;
      markers.add(g);
      pool[i] = g;
    }
    return pool[i];
  }
  const shownBones = () => {
    const s = state(), m = model();
    if (!s || !m) return [];
    const hand = fingerSide(s.bone); // a hand's finger joints show while it's the one being posed
    return poser.rigOf(m).bones.filter(rb => editable(rb.name) && (allFingers || !FINGER.test(rb.name) || sideOf(rb.name) === hand));
  };
  function updateMarkers(show) {
    const list = show ? shownBones() : [];
    markers.visible = list.length > 0;
    if (!list.length) return;
    const camera = ctx.camera();
    camera.getWorldPosition(cam);
    const s = state();
    list.forEach((rb, i) => {
      const g = markerFor(i);
      g.visible = true;
      rb.bone.getWorldPosition(at);
      g.position.copy(at);
      const fine = /^(Thumb|Index|Middle|Ring|Pinky)/.test(rb.name);
      g.scale.setScalar(at.distanceTo(cam) * (fine ? 0.0028 : 0.0046));
      g.userData.inner.material = rb.name === s.bone ? pickedMat : markerMat;
      g.userData.name = rb.name;
    });
    for (let i = list.length; i < pool.length; i++) pool[i].visible = false;
  }
  // Nearest marker on screen to a press, within a finger's reach.
  function markerAt(e) {
    if (!markers.visible) return null;
    const r = ctx.canvas.getBoundingClientRect(), camera = ctx.camera();
    const reach = e.pointerType === "mouse" ? 11 : 20;
    let best = null;
    for (const g of pool) {
      if (!g.visible) continue;
      at.copy(g.position).project(camera);
      if (at.z > 1) continue;
      const x = r.left + (at.x + 1) / 2 * r.width, y = r.top + (1 - at.y) / 2 * r.height;
      const d = Math.hypot(e.clientX - x, e.clientY - y);
      if (d <= reach && (!best || d < best.d)) best = { d, name: g.userData.name };
    }
    return best?.name ?? null;
  }
  function pick(name) {
    const s = state();
    if (!s) return;
    s.bone = name;
    s.typed = null;
    if (!tool) tool = "rotate";
    gizmo.setMode(tool);
    sync();
  }

  // Right-click lets go of the bone (a right-drag still moves the camera).
  function unpick() {
    const s = state();
    if (!s?.bone) return;
    s.bone = null;
    sync();
  }

  // The bone's gizmo: moved and turned along the world's axes, or its own (the Local axes button);
  // resized along its own. A hand or foot moved takes its arm or leg along (Bend limbs).
  let local = flag(LOCAL_KEY);
  const space = { translate: "world", rotate: "world", scale: "local" };
  const syncSpace = () => { space.translate = space.rotate = local ? "local" : "world"; };
  syncSpace();
  const pq = q4(), ps = v3(), pp = v3(), inv = q4();
  let dragStart = null;
  const gizmo = createGizmo({
    scene: ctx.scene, camera: ctx.camera, canvas: ctx.canvas,
    space,
    editable: () => shown && ctx.live() && !!state()?.values && !!boneOf(state()?.bone),
    sync: proxy => {
      const rb = boneOf(state()?.bone);
      if (!rb) return;
      rb.bone.matrixWorld.decompose(proxy.position, proxy.quaternion, proxy.scale);
    },
    onStart: mode => {
      const s = state(), rb = boneOf(s?.bone);
      if (!s || !rb) return;
      poser.pushUndo(s);
      s.turning = s.typed = null;
      const now = poser.target(s, rb);
      dragStart = { limb: mode === "translate" && poser.bends(rb.name) ? poser.startLimb(s, rb) : null, scale: gizmo.proxy.scale.clone(), local: (now.s ?? rb.bone.scale).clone() };
    },
    onChange: (mode, proxy) => {
      const s = state(), rb = boneOf(s?.bone);
      if (!s || !rb) return;
      if (dragStart?.limb) {
        const { limb } = dragStart;
        limb.target.copy(limb.model.worldToLocal(proxy.position.clone()));
        poser.moveLimb(s, limb);
        poser.apply();
        refreshFields();
        return;
      }
      const parent = rb.bone.parent, d = poser.ensureDelta(s, rb.name);
      parent.updateWorldMatrix(true, false);
      parent.matrixWorld.decompose(pp, pq, ps);
      // Without this bone's own change: where the base puts it.
      const base = poser.target(s, rb, true);
      const baseQ = base.q.clone(), baseP = (base.p ?? rb.a.p).clone(), baseS = (base.s ?? rb.a.s).clone();
      if (mode === "rotate") {
        const local = inv.copy(pq).invert().multiply(proxy.quaternion);
        poser.turnBone(s, rb, baseQ.invert().multiply(local));
      } else if (mode === "translate") {
        const local = parent.worldToLocal(proxy.position.clone());
        d.p.copy(local.sub(baseP));
      } else if (mode === "scale" && dragStart) {
        const ratio = proxy.scale.clone().divide(dragStart.scale);
        const local = dragStart.local.clone().multiply(ratio);
        d.s.set(local.x / (baseS.x || 1), local.y / (baseS.y || 1), local.z / (baseS.z || 1))
          .clampScalar(0.05, 20);
      }
      poser.apply();
      refreshFields();
    },
    onEnd: () => {
      dragStart = null;
      const s = state();
      if (s) { s.turning = null; poser.dropIdle(s); }
      syncButtons();
    },
    onCancel: unpick,
    onRelease: () => { tool = null; syncTools(); },
  });

  // After the gizmo's own handler (registered just above): a press on a joint picks it.
  addEventListener("pointerdown", e => {
    if (e.button !== 0 || !e.isPrimary || e.target !== ctx.canvas || !shown || !ctx.live()) return;
    const name = markerAt(e);
    if (!name) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    pick(name);
  }, true);
  let press = null; // a right press that hasn't moved
  addEventListener("pointerdown", e => {
    press = e.button === 2 && e.pointerType === "mouse" && e.target === ctx.canvas && shown && ctx.live() && state()?.bone
      ? { x: e.clientX, y: e.clientY } : null;
  }, true);
  addEventListener("pointerup", e => {
    if (e.button === 2 && press && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5) unpick();
    press = null;
  }, true);
  addEventListener("contextmenu", e => { if (e.target === ctx.canvas && shown && ctx.live()) e.preventDefault(); }, true);

  // Typed numbers: the bone's own change (moved in cm, turned in degrees, resized ×), or where a hand
  // or foot is when it takes its limb along. A turn can be written as angles many ways, and reading
  // them back from the bone picks one (120 would come back as 180, 60, 180): what was typed is kept
  // (state.typed) while it still says the same turn, and otherwise the way nearest to it is shown.
  const euler = new THREE.Euler(0, 0, 0, "XYZ");
  const wrap = (v, to) => v - 360 * Math.round((v - to) / 360);
  function anglesOf(s, name, q) {
    const typed = s.typed?.name === name ? s.typed : null;
    if (typed && Math.abs(typed.q.dot(q)) > 1 - 1e-12) return [...typed.angles];
    const near = typed?.angles ?? [0, 0, 0];
    euler.setFromQuaternion(q, "XYZ");
    const [x, y, z] = [euler.x / DEG, euler.y / DEG, euler.z / DEG];
    const ways = [[x, y, z], [x + 180, 180 - y, z + 180]].map(way => way.map((v, i) => wrap(v, near[i])));
    const far = way => way.reduce((sum, v, i) => sum + Math.abs(v - near[i]), 0);
    return far(ways[1]) < far(ways[0]) - 1e-6 ? ways[1] : ways[0];
  }
  let limbTyped = null; // a hand or foot being typed or scrubbed
  const limbMode = (mode, name) => mode === "translate" && poser.bends(name);
  const fields = createAxisFields($(".axis-fields"), {
    t,
    get: mode => {
      const s = state(), name = s?.bone;
      if (!name) return null;
      if (limbMode(mode, name)) {
        const rb = boneOf(name), m = model();
        if (!rb || !m) return null;
        return m.worldToLocal(rb.bone.getWorldPosition(v3())).toArray().map(n => n * 100);
      }
      const d = s.deltas.get(name) ?? { q: q4(), p: v3(), s: one() };
      if (mode === "translate") return d.p.toArray().map(n => n * 100);
      if (mode === "rotate") return anglesOf(s, name, d.q);
      return [...d.s.toArray(), Math.cbrt(d.s.x * d.s.y * d.s.z)];
    },
    set: (mode, i, v, done) => {
      const s = state(), name = s?.bone;
      if (!name || !s.values) return;
      const rb = boneOf(name), limb = limbMode(mode, name);
      if (limb && !limbTyped && !(limbTyped = rb && poser.startLimb(s, rb))) return;
      if (!s.typing) { poser.pushUndo(s); s.typing = true; }
      if (done) s.typing = false;
      if (limb) {
        limbTyped.target.setComponent(i, v / 100);
        poser.moveLimb(s, limbTyped);
      } else {
        const d = poser.ensureDelta(s, name);
        if (mode === "translate") d.p.setComponent(i, v / 100);
        else if (mode === "rotate") {
          const angles = anglesOf(s, name, d.q);
          angles[i] = v;
          const asked = q4().setFromEuler(euler.set(angles[0] * DEG, angles[1] * DEG, angles[2] * DEG, "XYZ"));
          if (rb) poser.turnBone(s, rb, asked);
          s.typed = { name, q: asked, angles };
        } else if (i === 3) {
          const even = Math.cbrt(d.s.x * d.s.y * d.s.z) || 1, k = Math.max(v, 0.05) / even;
          d.s.multiplyScalar(k).clampScalar(0.05, 20);
        } else d.s.setComponent(i, THREE.MathUtils.clamp(v, 0.05, 20));
      }
      poser.apply();
      if (done) { limbTyped = null; s.turning = null; poser.dropIdle(s); syncButtons(); }
    },
  });
  const refreshFields = (force = false) => fields.refresh(force, shown && state()?.bone ? tool : null);

  for (const b of toolButtons) b.onclick = () => setTool(b.dataset.poseTool);
  function setTool(next) {
    const s = state();
    if (!s) return;
    if (!s.bone) {
      const first = shownBones()[0];
      if (!first) return;
      s.bone = first.name;
    }
    tool = next === tool ? null : next;
    gizmo.setMode(tool);
    sync();
  }
  function syncTools() {
    for (const b of toolButtons) b.setAttribute("aria-pressed", String(b.dataset.poseTool === tool));
    section.classList.toggle("tooling", !!tool);
    section.closest("#uma-menu")?.classList.toggle("pose-tooling", !!tool);
    refreshFields(true);
  }
  function syncButtons() {
    const s = state();
    resetBoneBtn.disabled = !s?.bone || !poser.resettable(s, s.bone).length;
    resetAllBtn.disabled = !s?.deltas.size;
    undoBtn.disabled = !s?.undo.length;
    redoBtn.disabled = !s?.redo.length;
    copyLimbBtn.disabled = !s?.values || !s.bone || !sideOf(s.bone);
    copyLimbBtn.hidden = !sideOf(s?.bone ?? "");
    pasteBtn.disabled = !poser.copied;
    exportBtn.disabled = !poser.readSaved().length;
    replaceBtn.disabled = flipBtn.disabled = toRightBtn.disabled = toLeftBtn.disabled = copyBtn.disabled = saveBtn.disabled = !s?.values;
    figure?.paint(s?.bone, name => !!s?.deltas.has(name));
  }

  boneSelect.onchange = () => { if (boneSelect.value) pick(boneSelect.value); };
  baseSelect.onchange = () => {
    if (idx() === null) return;
    startFrom(baseSelect.value);
  };
  // A third of the way in, most emotes are in full swing; the idles are as good at their start.
  function startFrom(id) {
    poser.setBase(idx(), id, emotes.find(e => e.id === id)?.folder === "Idle" ? 0 : 0.3);
    sync();
  }
  timeInput.oninput = () => { if (idx() !== null) { poser.setBaseTime(idx(), timeInput.valueAsNumber, false); syncTime(); } };
  timeInput.onchange = () => { if (idx() !== null) { poser.setBaseTime(idx(), timeInput.valueAsNumber, true); syncButtons(); } };
  resetBoneBtn.onclick = () => { const s = state(); if (s?.bone) { poser.resetBone(idx(), s.bone); poser.apply(); sync(); } };
  resetAllBtn.onclick = () => { poser.resetAll(idx()); poser.apply(); sync(); };
  undoBtn.onclick = () => doUndo();
  redoBtn.onclick = () => doUndo(true);
  $(".pose-more").onclick = () => { if (tool) setTool(tool); }; // the tool off: the phone sheet opens up again
  limitsBtn.onclick = () => { poser.setLimits(!poser.limits); syncSwitches(); };
  bendBtn.onclick = () => { poser.setBend(!poser.bend); sync(); };
  localBtn.onclick = () => { setFlag(LOCAL_KEY, local = !local); syncSpace(); if (tool) gizmo.setMode(tool); syncSwitches(); };
  const syncSwitches = () => {
    limitsBtn.setAttribute("aria-checked", String(poser.limits));
    bendBtn.setAttribute("aria-checked", String(poser.bend));
    localBtn.setAttribute("aria-pressed", String(local));
    allFingersBtn.setAttribute("aria-checked", String(allFingers));
  };
  allFingersBtn.onclick = () => { setFlag(FINGERS_KEY, allFingers = !allFingers); syncSwitches(); };
  const act = done => { if (done) { poser.apply(); sync(); } return done; };
  flipBtn.onclick = () => {
    const s = state(), bone = s?.bone;
    if (!s || !poser.flipPose(idx())) return;
    if (bone) s.bone = mirrorName(bone); // the same part of her, now on the other side
    act(true);
  };
  copyLimbBtn.onclick = () => act(poser.copyLimb(idx(), state()?.bone));
  toRightBtn.onclick = () => act(poser.copyLimb(idx(), "Wrist_L", true));
  toLeftBtn.onclick = () => act(poser.copyLimb(idx(), "Wrist_R", true));
  copyBtn.onclick = () => { if (poser.copyPose(idx())) { say("Pose copied."); syncButtons(); } };
  pasteBtn.onclick = () => { if (act(poser.pastePose(idx()))) say(""); };
  // What changes with her size: the figure's joints, and the hands (a Mini's is a mitten and a thumb).
  let rigFor = null, figure = null;
  const SHAPE_WORDS = { relaxed: "Relaxed", open: "Open", fist: "Fist", point: "Point", peace: "Peace", "thumbs-up": "Thumb" };
  function syncRig(m) {
    const bones = m ? poser.rigOf(m).bones.filter(rb => editable(rb.name)).map(rb => rb.name) : [], key = bones.join();
    if (!bones.length || rigFor === key) return;
    rigFor = key;
    const tall = bones.includes("Middle_01_L");
    figure = createFigure({ bones, label: name => partLabel(name, !tall), words: { joints: t("Joints") },
      pick: name => (state()?.bone === name ? unpick() : pick(name)) });
    figureBox.replaceChildren(figure.el);
    shapesBox.replaceChildren(...HAND_SHAPES.filter(h => tall || !h.tall).map(h => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "pose-tile", title: t(h.label) });
      b.append(handIcon(h.id), Object.assign(document.createElement("span"), { textContent: t(SHAPE_WORDS[h.id] ?? h.label) }));
      b.onclick = () => act(poser.shapeHands(idx(), h.id, handSide));
      return b;
    }));
    shapesBox.style.setProperty("--n", shapesBox.children.length);
  }
  for (const b of sideButtons) b.onclick = () => { handSide = b.dataset.side; for (const x of sideButtons) x.setAttribute("aria-pressed", String(x === b)); };
  // The fingers of the hand being posed: press one again for its next joint.
  function syncFingers(s, byName) {
    const hand = fingerSide(s.bone), now = FINGER.exec(s.bone ?? ""), mitten = !byName.has("Middle_01_L");
    const list = hand ? FINGERS.filter(f => byName.has(`${f}_01_${hand}`)) : [];
    fingersBox.hidden = !list.length;
    fingersBox.replaceChildren(...list.map(f => {
      const on = now?.[1] === f, joints = [1, 2, 3].filter(n => byName.has(`${f}_0${n}_${hand}`)), word = t(mitten && f === "Index" ? "Fingers" : PART[f]);
      const b = Object.assign(document.createElement("button"), { type: "button", title: word, textContent: on ? `${joints.indexOf(+now[2]) + 1}/${joints.length}` : mitten ? word : [...word].slice(0, 2).join("") });
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", word);
      b.onclick = () => pick(`${f}_0${on ? joints[(joints.indexOf(+now[2]) + 1) % joints.length] : joints[0]}_${hand}`);
      return b;
    }));
    // An arm or a leg is easiest posed by its hand or foot; with nothing picked, she can be moved whole.
    const limb = /^(Shoulder|Arm|Elbow|Thigh|Knee)_([LR])$/.exec(s.bone ?? ""), leg = limb && /^(Thigh|Knee)$/.test(limb[1]);
    endBtn.hidden = !!s.bone && s.bone !== "Hip" && !(limb && poser.bend);
    endBtn.dataset.to = limb ? `${leg ? "Ankle" : "Wrist"}_${limb[2]}` : "Hip";
    endBtn.lastElementChild.textContent = t(limb ? (leg ? "Drag foot" : "Drag hand") : "Move body");
  }
  endBtn.onclick = () => { tool = "translate"; pick(endBtn.dataset.to); };
  function doUndo(redo = false) {
    if (idx() === null || !(redo ? poser.redo(idx()) : poser.undo(idx()))) return false;
    poser.apply();
    sync();
    return true;
  }

  // Where a pose starts from: an emote's picture, or a saved pose's; a press gives it to her. The saved one picked can
  // be renamed, replaced or deleted.
  for (const b of kindButtons) b.onclick = () => showKind(b.dataset.kind);
  function showKind(next) {
    kind = next;
    for (const b of kindButtons) b.setAttribute("aria-pressed", String(b.dataset.kind === kind));
    $(".pose-emotes").hidden = kind !== "emotes";
    $(".pose-saved").hidden = kind !== "saved";
  }
  $(".pose-all").onclick = () => { showKind("saved"); $(".pose-from").scrollIntoView({ block: "nearest", behavior: "smooth" }); };
  // A cell comes into view along its strip only: the menu itself stays where it is.
  const reveal = cell => { const box = cell?.parentElement; if (box) box.scrollLeft = cell.offsetLeft - (box.clientWidth - cell.offsetWidth) / 2; };
  for (const box of [strip, savedList]) box.addEventListener("wheel", e => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  function cell(src, name, run) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "pose-cell", title: name, onclick: run });
    const pic = document.createElement(src ? "img" : "i");
    if (src) Object.assign(pic, { alt: "", loading: "lazy", src, onerror: () => pic.replaceWith(document.createElement("i")) });
    b.append(pic, Object.assign(document.createElement("span"), { textContent: name }));
    return b;
  }
  let savedId = null, shownList = null;
  function syncSaved() {
    const list = poser.readSaved();
    if (!list.some(p => p.id === savedId)) savedId = null;
    if (list !== shownList) {
      shownList = list;
      savedList.replaceChildren(...list.map(pose => {
        const b = cell(pose.thumb, pose.name || t("Pose"), () => {
          if (idx() === null || !poser.loadPose(idx(), pose.id)) return;
          savedId = pose.id;
          poser.apply();
          sync();
          say("");
        });
        b.dataset.id = pose.id;
        b.translate = false;
        return b;
      }));
      if (!list.length) savedList.append(Object.assign(document.createElement("p"), { textContent: t("No saved poses") }));
    }
    for (const b of savedList.querySelectorAll(".pose-cell")) b.setAttribute("aria-pressed", String(b.dataset.id === savedId));
    $(".pose-picked").hidden = !savedId;
    if (document.activeElement !== nameInput) nameInput.value = list.find(p => p.id === savedId)?.name ?? "";
  }
  // Her picture for the tile: just her, from the front.
  const THUMB_W = 96, THUMB_H = 120, THUMB_LAYER = 30;
  function picture() {
    const m = model(), renderer = ctx.renderer?.(), scene = ctx.scene;
    if (!m || !renderer) return null;
    const box = new THREE.Box3().setFromObject(m, true), size = box.getSize(v3()), mid = box.getCenter(v3());
    if (box.isEmpty()) return null;
    const W = ctx.canvas.width, H = ctx.canvas.height, cropH = Math.min(H, W * THUMB_H / THUMB_W), cropW = cropH * THUMB_W / THUMB_H;
    const half = Math.tan(13 * DEG); // of the part kept
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(m.getWorldQuaternion(q4())).setY(0).normalize();
    const wide = Math.max(size.x, size.z) / 2, away = Math.max(size.y / 2 / half, wide / (half * THUMB_W / THUMB_H)) * 1.06 + wide;
    const cam = new THREE.PerspectiveCamera(2 * Math.atan(half * H / cropH) / DEG, W / H, away / 50, away * 4);
    cam.position.copy(mid).addScaledVector(front, away);
    cam.lookAt(mid);
    cam.layers.set(THUMB_LAYER);
    const lit = [], background = scene.background;
    scene.traverse(o => { if (o.isLight) lit.push(o); });
    m.traverse(o => lit.push(o));
    const was = lit.map(o => o.layers.mask);
    try {
      lit.forEach(o => o.layers.enable(THUMB_LAYER));
      scene.background = new THREE.Color(0xfbeaf2);
      renderer.setRenderTarget(null);
      renderer.render(scene, cam);
      const out = document.createElement("canvas");
      out.width = THUMB_W; out.height = THUMB_H;
      out.getContext("2d").drawImage(ctx.canvas, (W - cropW) / 2, (H - cropH) / 2, cropW, cropH, 0, 0, THUMB_W, THUMB_H);
      const url = out.toDataURL("image/webp", 0.8);
      return url.startsWith("data:image/webp") ? url : out.toDataURL("image/jpeg", 0.8);
    } catch (e) { console.warn("No picture of the pose", e); return null; }
    finally {
      lit.forEach((o, i) => { o.layers.mask = was[i]; });
      scene.background = background;
    }
  }
  // Saved under the next free number, and picked, so its name can be typed over.
  saveBtn.onclick = () => {
    if (idx() === null) return;
    const list = poser.readSaved(), taken = new Set(list.map(p => p.name));
    if (list.length >= MAX_POSES) return say(`You can keep up to ${MAX_POSES} poses. Delete one first.`);
    let n = list.length + 1;
    while (taken.has(`${t("Pose")} ${n}`)) n++;
    const name = `${t("Pose")} ${n}`, { pose, error } = poser.savePose(idx(), name, { thumb: picture() });
    if (error) return say("Couldn’t save that pose.");
    savedId = pose.id;
    showKind("saved");
    syncSaved();
    reveal(savedList.querySelector('[aria-pressed="true"]'));
    status.textContent = `${t("Saved")} ${name}.`;
    syncButtons();
  };
  nameInput.addEventListener("change", () => {
    const typed = nameInput.value.trim().slice(0, 40);
    if (savedId && typed) say(poser.renamePose(savedId, typed) ? "" : "Couldn’t save that pose.");
    syncSaved();
  });
  nameInput.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Enter") nameInput.blur();
    else if (e.key === "Escape") { e.preventDefault(); nameInput.value = poser.readSaved().find(p => p.id === savedId)?.name ?? ""; nameInput.blur(); }
  });
  const pictureBtn = $(".pose-picture");
  if (!ctx.fromPicture) pictureBtn.remove();
  pictureBtn.onclick = async () => {
    const at = idx(), pose = at === null ? null : await ctx.fromPicture(at);
    if (pose && poser.takePose(at, pose)) { poser.apply(); sync(); say(""); }
  };
  replaceBtn.onclick = async () => {
    const id = savedId, pose = poser.readSaved().find(p => p.id === id), slot = idx();
    if (!pose) return;
    const ok = await ctx.askConfirm({ title: "Replace saved pose?", text: `“${pose.name}” ${t("will become the pose on stage now.")}`, ok: "Replace" });
    if (!ok || idx() !== slot || slot === null) return;
    const { error } = poser.savePose(slot, pose.name, { over: id, thumb: picture() });
    if (error) return say("Couldn’t save that pose.");
    syncSaved();
    status.textContent = `${t("Saved")} ${pose.name}.`;
  };
  deleteBtn.onclick = async () => {
    const id = savedId, pose = poser.readSaved().find(p => p.id === id);
    if (!pose) return;
    const ok = await ctx.askConfirm({ title: "Delete saved pose?", text: `“${pose.name}” ${t("will be deleted from this device.")}`, ok: "Delete" });
    if (!ok) return;
    poser.deletePose(id);
    syncSaved();
    syncButtons();
  };
  exportBtn.onclick = () => {
    const url = URL.createObjectURL(new Blob([poser.exportFile()], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "umadle-poses.json" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  importBtn.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    const text = file.size < 2e7 ? await file.text().catch(() => "") : "";
    const { error, added, left } = poser.importFile(text);
    if (error) return say(error === "file" ? "That isn’t a file of Umadle poses." : "Couldn’t save that pose.");
    syncSaved();
    syncButtons();
    if (left) say(`You can keep up to ${MAX_POSES} poses. Delete one first.`);
    else status.textContent = added ? `${t("Poses imported:")} ${added}` : t("You already have those poses.");
  };

  function syncTime() {
    const s = state();
    const emote = s?.base.kind === "emote";
    timeInput.closest(".pose-time-row").hidden = !emote || !(s.duration > 0);
    if (!emote) return;
    timeInput.max = String(Math.max(0.01, s.duration));
    if (document.activeElement !== timeInput) timeInput.value = String(s.base.time);
    timeOut.textContent = `${(+s.base.time).toFixed(1)}s`;
    timeInput.style.setProperty("--fill", `${(100 * timeInput.valueAsNumber / (+timeInput.max || 1)).toFixed(1)}%`);
  }

  let emotes = [];
  async function fillCatalog() {
    if (catalogReady) return;
    try {
      // Only emotes she can hold: every one has both sizes' files.
      const list = (await poser.loadCatalog()).filter(e => e.file && e.tallFile);
      emotes = emoteGroups(list).flatMap(([folder, some]) => some.map(e => ({ ...e, folder })));
      baseSelect.replaceChildren(...groupedEmoteOptions(list, t));
      strip.replaceChildren(...emotes.map(e => {
        const b = cell(emoteThumb(e.id), t(e.name), () => { if (idx() !== null) startFrom(e.id); });
        b.dataset.id = e.id;
        return b;
      }));
      catalogReady = true;
      sync();
    } catch (e) { console.warn("Emotes didn't load", e); }
  }
  let shownEmote;
  function syncEmote(id) {
    if (shownEmote === id) return;
    shownEmote = id;
    for (const b of strip.children) b.setAttribute("aria-pressed", String(b.dataset.id === id));
    const on = strip.querySelector('[aria-pressed="true"]');
    if (on && !strip.matches(":hover")) reveal(on); // picked in the list or undone to, not pressed here
  }

  function sync() {
    const s = state();
    shown = !!s;
    section.hidden = !s;
    if (!s) { if (gizmo.mode) gizmo.setMode(null); tool = null; markers.visible = false; syncTools(); return; }
    fillCatalog();
    const m = model(), { bones, byName } = m ? poser.rigOf(m) : { bones: [], byName: new Map() }, groups = [];
    syncRig(m);
    for (const cat of POSE_CATEGORIES) {
      const list = bones.filter(rb => categoryOf(rb.name) === cat.id);
      if (!list.length) continue;
      const g = document.createElement("optgroup");
      g.label = t(cat.label);
      g.append(...list.map(rb => new Option(`${partLabel(rb.name, !byName.has("Middle_01_L"))}${s.deltas.has(rb.name) ? " •" : ""}`, rb.name)));
      groups.push(g);
    }
    boneSelect.replaceChildren(new Option(t("Pick a joint"), ""), ...groups);
    boneSelect.value = s.bone ?? "";
    if (!boneSelect.value && s.bone && m) s.bone = null;
    syncFingers(s, byName);
    if (!s.bone && gizmo.mode) { gizmo.setMode(null); tool = null; }
    if (catalogReady) {
      if (s.base.kind === "emote") baseSelect.value = s.base.id;
      else if (!baseSelect.querySelector('option[value=""]')) baseSelect.prepend(new Option(t("Saved pose"), ""));
      if (s.base.kind === "saved") baseSelect.value = "";
      else baseSelect.querySelector('option[value=""]')?.remove();
      syncEmote(s.base.kind === "emote" ? s.base.id : null);
    }
    syncTime();
    syncSwitches();
    syncSaved();
    syncTools();
    syncButtons();
    if (s.loading) say("Loading pose…");
    else if (status.textContent === t("Loading pose…")) say("");
  }

  // Each frame (from the menu's update): the markers and the gizmo follow her.
  function update(live) {
    const on = shown && live && !!state();
    gizmo.update(on && !!tool && !!boneOf(state()?.bone));
    updateMarkers(on);
    if (on) refreshFields(false);
  }

  addEventListener("keydown", e => {
    if (!shown || !ctx.isOpen()) return;
    if (e.target.closest?.("input, select, textarea, [contenteditable]") && e.target.type !== "range") return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ["z", "y"].includes(keyOf(e))) {
      doUndo(keyOf(e) === "y" || e.shiftKey); // posing, Ctrl+Z is the pose's: an empty pose history mustn't undo the scene behind it
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const next = { g: "translate", r: "rotate", s: "scale" }[keyOf(e)];
    if (!next || !state()?.bone) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    tool = null; // the same key turns its tool on, not off
    setTool(next);
  }, true);

  return {
    sync, update, setTool: next => { tool = null; setTool(next); },
    get tool() { return tool; },
    get dragging() { return gizmo.dragging; },
    drop() { if (gizmo.mode) gizmo.setMode(null); tool = null; markers.visible = false; syncTools(); },
  };
}
