// Ragdolls: clips of kind "ragdoll" on an uma, in a row of their own. For as long as one lasts she's limp, and her dance or pose
// goes on underneath, so she gets up into it.
//
// A fall can't be worked out for one moment by itself, so it's run ahead from where the clip starts, in even steps, and every
// step is kept: any moment of it is the same whether it's scrubbed to, played or exported. It's run again when something that
// goes into it has changed (`keyOf`). Everyone limp in a scene falls in one go, so they land on each other. The sums are the
// free mode's (../ragdoll.js).
import * as THREE from "three";
import { X, Y, Z, bodyOf, partsNow, rotate, solveJoints, substep } from "../ragdoll.js?v=388fe372";
import { EPS, endOf, valueOf } from "./model.js?v=28ee42dd";
import { clamp, smooth01 } from "./util.js?v=aacc31de";

const RATE = 60, SUBS = 10, DEG = Math.PI / 180;
const SPENT = 14; // ms a frame for catching up, while editing
const FAR = 40; // metres from where she fell
const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion(), M = () => new THREE.Matrix4();
const isLimp = c => c.kind === "ragdoll";
export const limpClips = o => o.clips.filter(isLimp);

// at(t, f): runs f as if it were t. stand(e, place): puts an uma where `place` says. placeOf(o, e): where she'd be at now.t.
// layersOf(o, t, e): her moves without this. stageAt(t), stageNow(): the stage's id then, and what's shown now (null: still loading).
export function createLimp({ doc, things, at, stand, placeOf, layersOf, groundAt, stageAt, stageNow, changed }) {
  const sims = new Map(); // scene id -> { stamp, runs, tick, from }
  let behind = false, skip = () => false;

  const v1 = V(), v2 = V(), q1 = Q(), q2 = Q(), m1 = M();
  const r3 = n => Math.round(n * 1e3) / 1e3;
  const before = (o, c) => o.clips.findLast(d => isLimp(d) && d !== c && d.start < c.start && Math.abs(endOf(d) - c.start) < 0.02) ?? null;
  const after = (o, c) => o.clips.find(d => isLimp(d) && d !== c && d.start > c.start && Math.abs(d.start - endOf(c)) < 0.02) ?? null;

  // How she is as a clip starts: her parts and their speeds, in her own space then. Null while she's still loading.
  function startOf(o, c) {
    const e = things.get(o.id)?.entryAt(valueOf(o, "model", c.start));
    if (!e?.rig) return null;
    const body = bodyOf(e.rig.model);
    if (!body) return null;
    const pose = t => at(t, () => { const p = placeOf(o, e); stand(e, p); e.rig.pose(layersOf(o, t, e)); e.posed = false; e.group.updateMatrixWorld(true); return p; });
    const place = pose(c.start), space = body.space.matrixWorld.clone(), parts = partsNow(body, space);
    const fingers = body.held.filter(h => h.finger).map(h => h.bone.quaternion.clone());
    const by = Math.min(1 / 30, c.start);
    if (by > 0.01) {
      pose(c.start - by);
      partsNow(body, space).forEach((was, i) => {
        const b = parts[i];
        v1.set(b.x - was.x, b.y - was.y, b.z - was.z).divideScalar(by).clampLength(0, 4 / space.getMaxScaleOnAxis());
        b.vx = v1.x; b.vy = v1.y; b.vz = v1.z;
        q1.set(b.qx, b.qy, b.qz, b.qw).multiply(q2.set(-was.qx, -was.qy, -was.qz, was.qw));
        if (q1.w < 0) q1.set(-q1.x, -q1.y, -q1.z, -q1.w);
        v1.set(q1.x, q1.y, q1.z).multiplyScalar(2 / by).clampLength(0, 8);
        b.wx = v1.x; b.wy = v1.y; b.wz = v1.z;
      });
    }
    return { e, body, place, space, parts, fingers };
  }
  // What a fall depends on, as text.
  function keyOf(o, c, S, stage) {
    return [c.id, c.start, c.push, c.turn, c.lift, before(o, c)?.id ?? "", stage, S.e.outfit, S.e.tall, ...S.space.elements.map(r3), ...S.parts.flatMap(b => [b.x, b.y, b.z, b.qx, b.qy, b.qz, b.qw, b.vx * 0.1, b.vy * 0.1, b.vz * 0.1].map(r3))].join();
  }
  const others = o => ["position", "size", "visible", "model"].map(p => JSON.stringify(o.tracks[p] ?? o.props[p] ?? null)).join() + o.hidden;

  function check(scene, stamp) {
    const list = [];
    for (const o of scene.objects) if (o.type === "uma" && !o.hidden) for (const c of limpClips(o)) list.push([o, c]);
    let sim = sims.get(scene.id);
    if (!list.length) { sims.delete(scene.id); return null; }
    list.sort((a, b) => a[1].start - b[1].start || (a[1].id < b[1].id ? -1 : 1));
    const runs = [], cast = scene.objects.filter(o => o.type === "uma").map(others).join(";");
    for (const [o, c] of list) {
      const S = startOf(o, c);
      if (!S) continue;
      // Another stage may be up by now: the one she fell on is what counts, and it's kept as it was.
      const id = stageAt(c.start), here = stageNow(), old = sim?.runs.find(r => r.id === c.id), stage = here.id === id || !old ? `${here.id}|${here.ready}|${here.key}` : old.stage;
      runs.push({ id: c.id, uma: o.id, start: c.start, end: endOf(c), stage, key: keyOf(o, c, S, stage), S });
    }
    const key = runs.map(r => r.key).join("\n") + cast;
    if (sim?.key === key) { for (const r of runs) { const x = sim.runs.find(q => q.id === r.id); if (r.end > x.end + EPS && x.done) { sim = null; break; } x.end = r.end; } }
    if (sim?.key !== key) sims.set(scene.id, sim = { key, runs, tick: 0, from: runs[0]?.start ?? 0 });
    sim.stamp = stamp;
    while (sims.size > 4) sims.delete(sims.keys().next().value);
    return sim;
  }

  // --- The fall ----------------------------------------------------------------------------------
  function floorUnder(r, first = false) {
    const b = r.parts[0], y0 = r.S.place.p[1];
    v1.set(b.x, b.y, b.z).applyMatrix4(r.S.space);
    const y = groundAt(v1.x, v1.z, first ? y0 + 0.15 * r.scale : v1.y + 0.05);
    const floor = Number.isFinite(y) ? y : 0;
    if (first ? true : Math.abs(floor - r.floor) > 0.005) { r.floor = first ? Math.min(floor, y0 > floor - 0.15 * r.scale ? floor : y0) : floor; level(r); if (!first) wake(r); }
  }
  // The floor and which way is up, in her own space.
  function level(r) {
    const e = r.S.space.elements, len = Math.max(Math.hypot(e[1], e[5], e[9]), 0.05);
    r.plane = { x: e[1] / len, y: e[5] / len, z: e[9] / len, d: (e[13] - r.floor) / len, scale: len };
  }
  const wake = r => { r.asleep = false; r.still = r.calm = 0; };
  function begin(r, c, prev) {
    const { S } = r;
    Object.assign(r, { body: S.body, grab: null, touching: false, asleep: false, still: 0, calm: 0, tall: S.e.tall, frames: [], begun: true });
    if (prev) { S.space = prev.S.space; S.place = prev.S.place; S.fingers = prev.S.fingers; r.body = S.body = prev.body; r.tall = prev.tall; r.scale = prev.scale; r.floor = prev.floor; }
    r.parts = prev ? prev.parts.map(b => ({ ...b })) : S.parts.map(b => ({ ...b }));
    r.scale = S.space.getMaxScaleOnAxis();
    if (prev) level(r); else floorUnder(r, true);
    if (!prev) for (let i = 0; i < 12; i++) solveJoints(r);
    // The push, more of it higher up so she goes over. Nobody just stands there: without one she leans, each her own way.
    const e = S.space.elements, face = Math.atan2(e[8], e[10]) + c.turn * DEG, back = m1.copy(S.space).invert(), h = r.body.height * r.scale;
    let lean = 0;
    for (const ch of c.id) lean = (lean * 31 + ch.charCodeAt(0)) % 6283;
    const still = !prev && Math.max(...r.parts.map(b => Math.hypot(b.vx, b.vz))) * r.scale < 0.6, idle = still && c.push < 0.3 ? 0.5 * h : 0, a = lean / 1000;
    for (const b of r.parts) {
      const high = clamp((v1.set(b.x, b.y, b.z).applyMatrix4(S.space).y - r.floor) / h, 0, 1.3), k = c.push * (0.6 + 0.6 * high);
      v2.set(Math.sin(face) * k + Math.cos(a) * idle * high, c.lift, Math.cos(face) * k + Math.sin(a) * idle * high).transformDirection(back);
      const far = Math.hypot(Math.sin(face) * k + Math.cos(a) * idle * high, c.lift, Math.cos(face) * k + Math.sin(a) * idle * high) / r.scale;
      b.vx += v2.x * far; b.vy += v2.y * far; b.vz += v2.z * far;
    }
    record(r);
  }
  function record(r) {
    if (r.asleep && r.frames.length && r.slept) return void r.frames.push(r.frames.at(-1));
    const f = new Float32Array(3 + r.parts.length * 4), p = r.parts[0];
    f[0] = p.x; f[1] = p.y; f[2] = p.z;
    r.parts.forEach((b, i) => { f[3 + i * 4] = b.qx; f[4 + i * 4] = b.qy; f[5 + i * 4] = b.qz; f[6 + i * 4] = b.qw; });
    r.slept = r.asleep;
    r.frames.push(f);
  }
  function step(r, n) {
    if (r.asleep) return;
    if (n % 6 === 0) floorUnder(r);
    let fast = 0;
    for (let i = 0; i < SUBS; i++) fast = Math.max(fast, substep(r, 1 / RATE / SUBS));
    const b0 = r.parts[0], away = Math.hypot(b0.x, b0.z) * r.scale;
    if (!Number.isFinite(b0.x + b0.y + b0.z + b0.qw)) { r.parts = r.S.parts.map(b => ({ ...b, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 })); r.asleep = true; return; }
    if (away > FAR) for (const b of r.parts) b.vx = b.vz = 0;
    if (!r.touching) { r.still = r.calm = 0; return; }
    r.calm = Math.min(5, r.calm + 1 / RATE);
    r.still = fast < (r.calm > 4 ? 1 : 0.05 + r.calm * 0.05) ? r.still + 1 / RATE : 0;
    if (r.still > 0.4) { r.asleep = true; for (const b of r.parts) b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0; }
  }
  // Off each other, and off whoever's still up (three balls where she stands; the limp ones are a ball a part).
  const spots = [];
  function bump(scene, sim, t) {
    const live = sim.runs.filter(r => r.begun && !r.done);
    if (!live.some(r => !r.asleep)) return;
    let n = 0;
    const put = (who, run, part, r, p) => { const s = spots[n++] ??= { p: V() }; s.who = who; s.run = run; s.part = part; s.r = r; s.p.copy(p); };
    const down = new Set(live.map(r => r.uma));
    for (const r of live) for (const b of r.parts) if (b.part.radius > r.body.height * 0.04) put(r.uma, r, b, b.part.radius * r.scale, v1.set(b.x, b.y, b.z).applyMatrix4(r.S.space));
    for (const o of scene.objects) {
      if (o.type !== "uma" || o.hidden || down.has(o.id) || !valueOf(o, "visible", t)) continue;
      const e = things.get(o.id)?.entryAt(valueOf(o, "model", t));
      if (!e?.rig) continue;
      const p = valueOf(o, "position", t), k = valueOf(o, "size", t) * (e.group.userData.canonicalScale ?? 1);
      for (const [bone, r] of [["Hip", e.tall ? 0.14 : 0.1], ["Chest", e.tall ? 0.14 : 0.1], ["Head", e.tall ? 0.13 : 0.2]]) { const s = e.rig.spots.get(bone); if (s) put(o.id, null, null, r * k, v1.set(p[0], p[1] + (s.y + (bone === "Head" && !e.tall ? 0.12 : 0)) * k, p[2])); }
    }
    const nudge = (s, x, y, z) => {
      const e = s.run.S.space.elements, k = 1 / s.run.scale ** 2, lx = (e[0] * x + e[1] * y + e[2] * z) * k, ly = (e[4] * x + e[5] * y + e[6] * z) * k, lz = (e[8] * x + e[9] * y + e[10] * z) * k, g = RATE * 0.35;
      s.part.x += lx; s.part.y += ly; s.part.z += lz; s.part.vx += lx * g; s.part.vy += ly * g; s.part.vz += lz * g;
    };
    for (let i = 0; i < n; i++) {
      const a = spots[i];
      if (!a.run || a.run.asleep) continue;
      for (let j = 0; j < n; j++) {
        const b = spots[j];
        if (b.who === a.who || b.run && !b.run.asleep && j < i) continue;
        const dx = a.p.x - b.p.x, dy = a.p.y - b.p.y, dz = a.p.z - b.p.z, r = a.r + b.r, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r * r || d2 < 1e-10) continue;
        const d = Math.sqrt(d2), k = Math.min(r - d, 0.05) / d * (b.run ? 0.3 : 0.6);
        nudge(a, dx * k, dy * k, dz * k);
        if (b.run) { if (b.run.asleep && r - d > 0.012) wake(b.run); if (!b.run.asleep) nudge(b, -dx * k, -dy * k, -dz * k); }
      }
    }
  }
  // On to t, or as far as there's time for.
  function advance(scene, sim, t, whole) {
    const until = performance.now() + SPENT, last = Math.max(...sim.runs.map(r => r.end)), to = Math.min(t, last) + 2 / RATE;
    for (;;) {
      const now = sim.from + sim.tick / RATE;
      if (now > to) return false;
      if (!whole && performance.now() > until) return true;
      for (const r of sim.runs) {
        if (r.begun || r.start > now + EPS) continue;
        const o = scene.objects.find(x => x.id === r.uma), c = o?.clips.find(x => x.id === r.id);
        if (!c) continue;
        const p = before(o, c), prev = p && sim.runs.find(x => x.id === p.id && x.begun);
        begin(r, c, prev);
        if (prev) prev.done = true;
      }
      bump(scene, sim, now);
      for (const r of sim.runs) {
        if (!r.begun || r.done) continue;
        step(r, r.frames.length);
        record(r);
        if (r.start + (r.frames.length - 1) / RATE > r.end + 3 / RATE) r.done = true;
      }
      sim.tick++;
    }
  }

  // --- For the engine -----------------------------------------------------------------------------
  // Before anyone's posed: everyone's falls worked out as far as t. whole: however long that takes (an export).
  function prepare(scene, t, stamp, whole) {
    behind = false;
    let sim = sims.get(scene.id);
    if (!sim || sim.stamp !== stamp) sim = check(scene, stamp);
    if (sim?.runs.length && advance(scene, sim, t, whole)) { behind = true; changed(); }
  }
  // The clip that has her at t, and by how much.
  function clipAt(o, t) {
    if (!o.clips.some(isLimp) || skip(o)) return null;
    const c = o.clips.findLast(c => isLimp(c) && c.start <= t + EPS), stop = c && endOf(c), end = doc.project.settings.duration;
    if (!c || t >= stop - EPS && stop < end - EPS) return null;
    const into = c.start <= EPS || !c.blendIn || before(o, c) ? 1 : smooth01((t - c.start) / Math.min(c.blendIn, c.duration));
    const out = !c.blendOut || stop >= end - EPS || after(o, c) ? 1 : smooth01((stop - t) / Math.min(c.blendOut, c.duration));
    return { c, w: Math.min(into, out) };
  }
  const weight = (o, t) => clipAt(o, t)?.w ?? 0;
  // Her as she lies: { w, place, floor, spot, bones, tall }, or null when she's up.
  const p0 = V(), qa = Q(), qb = Q(), P = [];
  function lying(o, t) {
    const has = clipAt(o, t);
    if (!has) return null;
    const r = sims.get(doc.project.scene)?.runs.find(x => x.id === has.c.id);
    if (!r?.begun) return null;
    const f = clamp((t - r.start) * RATE, 0, r.frames.length - 1), i = Math.floor(f), k = f - i, A = r.frames[i], B = r.frames[Math.min(i + 1, r.frames.length - 1)];
    const { held } = r.body, rest = r.rows ??= held.map(row => ({ name: row.bone.name, v: { q: Q(), p: V(), s: new THREE.Vector3(1, 1, 1) }, world: Q() }));
    for (let n = 0; n < r.parts.length; n++) (P[n] ??= Q()).copy(qa.fromArray(A, 3 + n * 4)).slerp(qb.fromArray(B, 3 + n * 4), k).normalize();
    p0.set(A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k, A[2] + (B[2] - A[2]) * k);
    let finger = 0;
    held.forEach((row, n) => {
      const out = rest[n], up = row.up >= 0 ? rest[row.up].world : null;
      out.v.p.copy(row.rest.p);
      if (row.part >= 0) {
        out.world.copy(P[row.part]).multiply(row.bind);
        out.v.q.copy(up ? qa.copy(up).invert().multiply(out.world) : out.world);
        if (row.part === 0) { const j = r.parts[0].part.joint, q = P[0]; rotate({ qx: q.x, qy: q.y, qz: q.z, qw: q.w }, j.x, j.y, j.z); out.v.p.set(p0.x + X, p0.y + Y, p0.z + Z); }
      } else {
        out.v.q.copy(row.finger ? r.S.fingers[finger] : row.rest.q);
        out.world.copy(out.v.q);
        if (up) out.world.premultiply(up);
      }
      if (row.finger) finger++;
    });
    return { w: has.w, place: r.S.place, floor: r.floor, tall: r.tall, clip: has.c, spot: p0.clone().applyMatrix4(r.S.space), bones: new Map(rest.map(x => [x.name, x.v])) };
  }

  // Where she is as a clip of hers starts, for aiming it: the floor under her, which way "forwards" is, and her size.
  function aimOf(c) {
    const r = sims.get(doc.project.scene)?.runs.find(x => x.id === c.id);
    if (!r) return null;
    const { S } = r, e = S.space.elements, f = r.begun ? r.frames[0] : null, b = S.parts[0];
    p0.set(f ? f[0] : b.x, f ? f[1] : b.y, f ? f[2] : b.z).applyMatrix4(S.space);
    return { p: [p0.x, r.begun ? r.floor : S.place.p[1], p0.z], face: Math.atan2(e[8], e[10]), size: S.space.getMaxScaleOnAxis() * (S.e.tall ? 1.3 : 1) };
  }

  return { prepare, aimOf, lying, weight, clipAt, get behind() { return behind; }, set skip(f) { skip = f; }, forget: () => sims.clear(), sims };
}
