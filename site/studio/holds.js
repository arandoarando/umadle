// Hands and feet held still while the rest of her moves: on the floor, at a spot in the air, or on a prop, which takes
// them with it. Each is a clip of kind "hold" on her: which hand or foot, and where the middle of its palm or sole is kept,
// from where she was put (so they go along when she's moved, copied or resized) or from the prop. They're worked out after
// everyone's posed, so a dance goes on round a planted foot.
import * as THREE from "three";
import { HAND_SHAPES, isFinger, limbOf, shapeTurn } from "../pose-tools.js?v=fb5d5340";
import { reach } from "./ik.js?v=2351dbe3";
import { EPS, LIMBS, defMap, endOf, valueOf } from "./model.js?v=28ee42dd";
import { round, smooth01 } from "./util.js?v=aacc31de";

export const isFoot = limb => limb.startsWith("Ankle");
export const limbName = limb => LIMBS.find(l => l[0] === limb)?.[1] ?? "Limb";
const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion(), ONE = V().set(1, 1, 1), RAD = Math.PI / 180;
// Where she was put, whatever her keyframes do from there: a still foot shouldn't slide along with a walk.
function baseOf(props, out) {
  const p = props.position ?? defMap.uma.position.def, r = props.rotation ?? defMap.uma.rotation.def;
  return out.compose(V().fromArray(p), Q().setFromEuler(new THREE.Euler(r[0] * RAD, r[1] * RAD, r[2] * RAD, "YXZ")), ONE);
}
const six = list => list.map(n => round(n, 1e6)); // (a prop can be modelled in any units)
// A hold in the world kept where it is, for somebody whose starting place has changed (film.js).
export function rebase(c, from, to) {
  const m = new THREE.Matrix4().compose(V().fromArray(c.at), Q().fromArray(c.q).normalize(), ONE).premultiply(baseOf(from, new THREE.Matrix4())).premultiply(baseOf(to, new THREE.Matrix4()).invert()), p = V(), q = Q();
  m.decompose(p, q, V());
  c.at = six(p.toArray()); c.q = six(q.toArray());
}

export function createHolds({ doc, things, now, groundAt, plants, limp }) {
  const v1 = V(), q1 = Q(), q2 = Q(), s1 = V();
  let placed = new Set(), skip = null;
  const sizeOf = th => { const s = th.group.children[0].scale; return (s.x + s.y + s.z) / 3; }; // for how far is far
  // Everything's worked out in her own space, before she's stretched, where bones only ever turn. inv: from the world to there;
  // lin: back, but for where she is; turn: the way she's facing, and back: undone. A hand's or foot's `q` in the world is without the stretch.
  function spaceOf(th) {
    const inner = th.group.children[0], turn = Q();
    inner.updateWorldMatrix(true, false);
    inner.matrixWorld.decompose(V(), turn, V());
    return { inv: inner.matrixWorld.clone().invert(), lin: new THREE.Matrix3().setFromMatrix4(inner.matrixWorld), turn, back: turn.clone().invert() };
  }
  const mw = new THREE.Matrix4();
  function inOwn(node, S, p = V(), q = Q(), s = V()) { node.updateWorldMatrix(true, false); mw.multiplyMatrices(S.inv, node.matrixWorld).decompose(p, q, s); return { p, q, s }; }
  // From a wrist or ankle turned `q` to a point it sees at `v`.
  const away = (S, q, v) => v.clone().applyQuaternion(S.back.clone().multiply(q)).applyMatrix3(S.lin);

  // Whose hand a prop's in, and which: ["", ""] for nobody's.
  const carrier = id => { const o = doc.get(id), [who = "", bone = ""] = o?.type === "prop" ? String(valueOf(o, "attach", now.t) ?? "").split("|") : []; return [who, bone]; };
  const carried = id => { const [who] = carrier(id); return !who || !!things.get(who)?.group?.visible; };
  // What a hold's place is measured in: from where she was put, or a prop's own space, however it's stretched. { m, q (which way it's
  // turned) }, or null if the prop's gone or isn't in yet, or whoever's carrying it isn't there.
  function frameOf(her, to) {
    const m = new THREE.Matrix4(), q = Q();
    if (!to) { baseOf(her.props, m).decompose(v1, q, s1); return { m, q }; }
    const th = things.get(to), o = doc.get(to);
    if (o?.type !== "prop" || !th?.holder || !carried(to)) return null;
    if (!placed.has(to)) { placed.add(to); th.update(o); } // it may be in someone's hand
    if (!th.entry) return null;
    th.body.updateWorldMatrix(true, false);
    th.holder.matrixWorld.decompose(v1, q, s1);
    return { m: m.copy(th.body.matrixWorld), q };
  }
  // Where a hold has her wrist or ankle: { p, q } in the world.
  function worldOf(o, c) {
    const th = things.get(o.id), F = th?.rig && frameOf(o, c.to), touch = F && contact(th.rig, c.limb);
    if (!touch) return null;
    const q = F.q.multiply(q1.fromArray(c.q).normalize()).multiply(touch.rest);
    return { p: V().fromArray(c.at).applyMatrix4(F.m).sub(away(spaceOf(th), q, touch.spot)), q };
  }
  // The other way: a wrist or ankle in the world, as a hold keeps it.
  function kept(o, limb, to, { p, q }) {
    const th = things.get(o.id), F = th?.rig && frameOf(o, to), touch = F && contact(th.rig, limb);
    if (!touch) return null;
    const at = away(spaceOf(th), q, touch.spot).add(p).applyMatrix4(F.m.invert());
    return { to, at: six(at.toArray()), q: six(F.q.invert().multiply(q1.copy(q)).multiply(q2.copy(touch.rest).invert()).normalize().toArray()) };
  }
  // Where a hand or foot is as she's drawn.
  function spotOf(o, limb) {
    const th = things.get(o.id), node = th?.rig?.nodes.get(limb);
    if (!node) return null;
    const S = spaceOf(th), { q } = inOwn(node, S);
    return { p: V().setFromMatrixPosition(node.matrixWorld), q: q.premultiply(S.turn) };
  }
  // The part of it that touches: the middle of the palm or the sole, and the way that faces, as the wrist or ankle sees them.
  const contacts = new WeakMap(); // rig -> { limb: { spot, face, rest } }
  function contact(rig, limb) { let all = contacts.get(rig); if (!all) contacts.set(rig, all = {}); return all[limb] ??= touching(rig, limb); }
  function touching(rig, limb) {
    const at = n => rig.spots.get(n), end = at(limb), a = rig.axes.get(limb), s = limb.slice(-2);
    if (!end || !a) return null;
    const rest = a.frame.clone().multiply(a.rest), back = rest.clone().invert(), spot = V(), face = V();
    if (isFoot(limb)) { spot.copy(at(`Toe${s}`) ?? end).add(end).multiplyScalar(0.5).setY(0).sub(end); face.set(0, -1, 0); }
    else {
      const mid = at(`Middle_01${s}`) ?? at(`Index_01${s}`) ?? end, first = at(`Index_01${s}`), last = at(`Pinky_01${s}`) ?? at(`Ring_01${s}`);
      spot.copy(mid).sub(end);
      if (first && last) face.crossVectors(spot, v1.copy(last).sub(first)).normalize(); else face.set(0, -1, 0);
      if (face.y > 0) face.negate(); // palms are down in the pose she's built in
      spot.multiplyScalar(0.8).addScaledVector(face, spot.length() * 0.16);
    }
    return { spot: spot.applyQuaternion(back), face: face.applyQuaternion(back), rest, long: (isFoot(limb) ? at(`Toe${s}`) : at(`Middle_01${s}`) ?? at(`Index_01${s}`))?.distanceTo(end) ?? 0.05 };
  }
  // A foot set down flat, pointing the way it does.
  function flat(o, limb, spot) {
    const th = things.get(o.id), a = th.rig.axes.get(limb), rest = a.frame.clone().multiply(a.rest), turn = spot.q.clone().multiply(q1.copy(rest).invert());
    const q = Q().set(0, turn.y, 0, turn.w);
    if (q.lengthSq() < 1e-6) q.identity();
    q.normalize().multiply(rest);
    return { p: spot.p.clone().setY(groundAt(spot.p.x, spot.p.z, spot.p.y + 0.3) - away(spaceOf(th), q, contact(th.rig, limb).spot).y), q };
  }
  const tri = new THREE.Triangle(), near = V(), out = V(), v3 = V();
  // The prop as it's shown now, in the world: { meshes: [{ W, idx, n, both (sides show) }], box, mid }. A prop keeps the shapes it's been before, hidden.
  function surfaceOf(to) {
    const model = frameOf(null, to) && things.get(to).model, meshes = [], box = new THREE.Box3();
    model?.traverseVisible(mesh => {
      if (!mesh.isMesh || mesh.material?.side === THREE.BackSide) return;
      mesh.updateWorldMatrix(true, false);
      const pos = mesh.geometry.attributes.position, idx = mesh.geometry.index, W = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) { mesh.getVertexPosition(i, v1).applyMatrix4(mesh.matrixWorld).toArray(W, i * 3); box.expandByPoint(v1); }
      meshes.push({ W, idx, n: idx ? idx.count : pos.count, both: [mesh.material].flat().some(m => m?.side === THREE.DoubleSide) });
    });
    return meshes.length ? { meshes, box, mid: box.getCenter(V()) } : null;
  }
  function each({ meshes }, run) {
    for (const { W, idx, n, both } of meshes) for (let i = 0; i + 2 < n; i += 3) {
      const [a, b, c] = idx ? [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)] : [i, i + 1, i + 2];
      tri.a.fromArray(W, a * 3); tri.b.fromArray(W, b * 3); tri.c.fromArray(W, c * 3);
      if (tri.getArea() > 1e-12) run(both);
    }
  }
  // A sheet that shows both ways, and not the side of something with an inside, whose faces look away from its middle.
  const sheet = (surface, p, n) => v3.copy(p).sub(surface.mid).dot(n) < 0.1 * v3.length();
  // The best place on a prop for something at `point`: the nearest, but for what `cost` has against the way a face looks. Not near anywhere
  // in `shut`. { p, n (the way out), far, price }.
  function nearest(surface, point, cost = () => 0, shut = [], room = 0) {
    let best = null;
    if (surface) each(surface, both => {
      tri.closestPointToPoint(point, near);
      const far = near.distanceTo(point);
      if (best && far >= best.price || shut.some(p => p.distanceTo(near) < room)) return;
      tri.getNormal(out);
      let behind = far > 0.01 && v1.copy(point).sub(near).dot(out) < 0;
      if (behind && both && sheet(surface, near, out)) { out.negate(); behind = false; }
      const price = far * (behind ? 2 : 1) + cost(out);
      if (!best || price < best.price - 1e-6) best = { p: near.clone(), n: out.clone(), far, price };
    });
    return best;
  }
  // How much of a palm or sole of this size has the prop under it there.
  function under(surface, { p, n }, size) {
    const x = V().crossVectors(n, Math.abs(n.y) < 0.9 ? v1.set(0, 1, 0) : v1.set(1, 0, 0)).normalize(), z = V().crossVectors(n, x), spots = [x, z, x.clone().negate(), z.clone().negate()].map(d => d.multiplyScalar(size * 0.45).add(p));
    const on = spots.map(() => false);
    each(surface, both => { tri.getNormal(out); const d = out.dot(n); if (d < 0.5 && !(both && d < -0.5)) return; spots.forEach((s, i) => { if (!on[i] && tri.closestPointToPoint(s, near).distanceTo(s) < size * 0.18) on[i] = true; }); });
    return on.filter(Boolean).length / 4;
  }
  // Where a foot could stand: looking down on the prop, every level with room for a foot and what's over it. The best for one at `point`.
  function stand(surface, point, size, leg) {
    const { min, max } = surface.box, step = Math.max(size * 0.25, (max.x - min.x) / 56, (max.z - min.z) / 56, 1e-3), W = Math.ceil((max.x - min.x) / step) + 1, D = Math.ceil((max.z - min.z) / step) + 1, cells = Array.from({ length: W * D }, () => []);
    each(surface, both => {
      const { a, b, c } = tri, d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
      if (Math.abs(d) < 1e-12) return; // on edge
      tri.getNormal(out);
      if (both && out.y < 0 && sheet(surface, tri.getMidpoint(near), out)) out.negate();
      const from = (list, low) => Math.ceil((Math.min(...list) - low) / step), to = (list, low) => Math.floor((Math.max(...list) - low) / step), xs = [a.x, b.x, c.x], zs = [a.z, b.z, c.z];
      for (let i = from(xs, min.x); i <= to(xs, min.x); i++) for (let j = from(zs, min.z); j <= to(zs, min.z); j++) {
        const x = min.x + i * step, z = min.z + j * step, u = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d, v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d;
        if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) cells[i * D + j].push({ y: u * a.y + v * b.y + (1 - u - v) * c.y, n: out.clone() });
      }
    });
    const tops = cells.map(list => { list.sort((a, b) => b.y - a.y); return list.filter((s, i) => s.n.y > 0.5 && !(list.slice(0, i).some(o => o.y - s.y > size * 0.05 && o.y - s.y < leg * 2))); }), r = Math.max(1, Math.round(size * 0.45 / step));
    let best = null;
    for (let i = 0; i < W; i++) for (let j = 0; j < D; j++) for (const s of tops[i * D + j]) {
      const p = v1.set(min.x + i * step, s.y, min.z + j * step), far = p.distanceTo(point);
      if (best && far >= best.price) continue;
      let held = 0;
      for (const [x, z] of [[r, 0], [-r, 0], [0, r], [0, -r]]) if (i + x >= 0 && i + x < W && j + z >= 0 && j + z < D && tops[(i + x) * D + j + z].some(o => Math.abs(o.y - s.y) < size * 0.3)) held++;
      const price = far + (s.n.y > 0.88 ? 0 : leg * 0.4) + (1 - held / 4) * leg * 0.5;
      if (!best || price < best.price) best = { p: p.clone(), n: s.n, far, price };
    }
    return best;
  }
  // A palm or sole laid on a prop: near where it is, on something its own size and not a strap or an edge if it can be, without wringing the
  // wrist. A foot goes on top.
  function onto(o, limb, to, spot) {
    const th = things.get(o.id), touch = contact(th.rig, limb), k = sizeOf(th), foot = isFoot(limb), S = spaceOf(th), surface = surfaceOf(to);
    if (!touch || !surface) return spot;
    const at = away(S, spot.q, touch.spot).add(spot.p), face = V().copy(touch.face).applyQuaternion(spot.q), size = touch.long * k, [A, B, C] = limbOf(limb).bones.map(n => th.rig.spots.get(n)), arm = (A && B && C ? A.distanceTo(B) + B.distanceTo(C) : 0.5) * k;
    const turned = n => Q().setFromUnitVectors(face, V().copy(n).negate()).multiply(spot.q), wrist = ({ p, n }, q = turned(n)) => ({ p: p.clone().sub(away(S, q, touch.spot)), q });
    let hit = foot ? stand(surface, at, size, arm) : null;
    const cost = n => Math.max(0, Math.acos(Math.min(1, Math.max(-1, -n.dot(face)))) - 1) * arm * 0.35, shut = [], joint = th.rig.nodes.get(limbOf(limb).bones[0]), from = joint?.getWorldPosition(V()) ?? at, own = joint && inOwn(joint, S).p;
    // From where the hand is, then nearer to her shoulder, which her arm may reach when it can't the nearest, then further and further round.
    for (const [back, room] of foot && hit ? [] : foot ? [[0, 0]] : [[0, 0], [0.3, 0], [0.55, 0], [0.8, 0], [0, 0.8], [0, 1.2], [0, 1.8], [0, 2.6]]) {
      let x = nearest(surface, back ? at.clone().lerp(from, back) : at, cost, room ? shut : [], size * room);
      if (!x) break;
      shut.push(x.p);
      // Not half off the edge: in towards the middle, if it's still the same face there.
      const inward = surface.mid.clone().sub(x.p);
      inward.addScaledVector(x.n, -inward.dot(x.n));
      if (inward.length() > 1e-3) { const step = inward.setLength(Math.min(inward.length(), size * 0.6)).add(x.p), next = nearest(surface, step, cost); if (next && next.far < size * 0.4 && next.n.dot(x.n) > 0.6) x = next; } // (a rounded edge gives way to the face beside it)
      const share = under(surface, x, size), short = foot || !own ? 0 : Math.max(0, wrist(x).p.applyMatrix4(S.inv).distanceTo(own) * k - arm * 0.985); // (as far as her arm goes before she's stretched)
      x.price = x.p.distanceTo(at) + cost(x.n) + (1 - share) * arm * 0.8 + short * 4;
      if (!hit || x.price < hit.price) hit = x;
      if (!short && share > 0.7 && !back) break;
    }
    return hit ? wrist(hit) : spot;
  }
  // The prop a hand's all but touching, if there is one.
  function within(o, limb, spot) {
    const th = things.get(o.id), touch = contact(th.rig, limb), k = sizeOf(th), at = touch && away(spaceOf(th), spot.q, touch.spot).add(spot.p);
    let best = null;
    for (const x of doc.project.objects) if (at && x.type === "prop" && things.get(x.id)?.holder?.visible && !sameHand(o, limb, x.id)) { const hit = nearest(surfaceOf(x.id), at); if (hit && hit.far < (th.entry.tall ? 0.16 : 0.1) * k && (!best || hit.far < best.far)) best = { id: x.id, far: hit.far }; }
    return best?.id ?? null;
  }

  // A hand can't hold on to what it's carrying itself, nor a foot.
  const sameHand = (o, limb, to) => { const [who, bone] = carrier(to); return who === o.id && bone.slice(-2) === limb.slice(-2) && (isFoot(limb) ? /^(Toe|Ankle|Knee|Thigh)/ : /^(Wrist|Hand|Elbow|Arm|Shoulder)/).test(bone); };
  // Whether her arm or leg is long enough to get there from where she is now.
  function reaches(o, limb, { p }) {
    const th = things.get(o.id), S = spaceOf(th), nodes = limbOf(limb).bones.map(n => th.rig.nodes.get(n));
    if (!nodes.every(Boolean)) return true;
    const [a, b, c] = nodes.map(n => inOwn(n, S).p);
    return a.distanceTo(p.clone().applyMatrix4(S.inv)) < (a.distanceTo(b) + b.distanceTo(c)) * 1.03;
  }
  const heightOf = o => { const th = things.get(o.id); return th?.rig ? V().set(0, th.rig.spots.get("Head")?.y ?? 1, 0).applyMatrix3(spaceOf(th).lin).length() : 1; };

  // Whether a hold is doing anything at t: it's on (one that runs to the end of the scene is on at the very end too), and what it's to is
  // there to be held.
  const there = (o, c) => !c.to || !sameHand(o, c.limb, c.to) && doc.get(c.to)?.type === "prop" && !!things.get(c.to)?.entry && carried(c.to);
  const active = (o, c, t = now.t) => c.kind === "hold" && c.start <= t + EPS && (t < endOf(c) - EPS || endOf(c) >= doc.project.settings.duration - EPS) && there(o, c);
  // How much of a hand or foot a hold has at t, before a later one takes its share. Where another starts right where it ends, it goes on
  // until that has it, so the hand goes from one to the other and not by way of her dance. mine: whether it's to something she's carrying,
  // which is done last (apply).
  function weightOf(o, c, t, mine) {
    const end = doc.project.settings.duration, stop = endOf(c), last = stop >= end - EPS, beside = (x, y) => o.clips.find(d => d.kind === "hold" && d.limb === c.limb && d !== c && Math.abs(x(d) - y) < 0.02 && there(o, d));
    if (c.start > t + EPS || !there(o, c)) return 0;
    const next = last ? null : beside(d => d.start, stop), prev = beside(endOf, c.start), over = x => Math.min(x.blendIn, x.duration); // how long one takes to take over
    const grip = x => endOf(x) >= end - EPS || !x.blendOut || o.clips.some(d => d.kind === "hold" && d.limb === c.limb && d !== x && Math.abs(d.start - endOf(x)) < 0.02 && there(o, d)) ? 1 : smooth01((endOf(x) - t) / Math.min(x.blendOut, x.duration)); // how much she's still holding on
    const took = x => x.start <= EPS || over(x) < EPS ? 1 : smooth01((t - x.start) / over(x));
    // Two at once share her hand between them. They're done one after the other, so what's under has to make up for what goes over it.
    const share = (own, above) => above > 1 - 1e-6 ? 1 : own / (1 - above);
    if (next && t >= next.start) {
      if (t >= next.start + over(next) - EPS) return 0;
      const left = grip(next) * (1 - took(next));
      return mine(c) && !mine(next) ? left : share(left, grip(next) * took(next));
    }
    if (t >= stop - EPS && !last && !next) return 0;
    const now = grip(c) * took(c);
    if (!prev || t >= c.start + over(c)) return prev ? now : Math.min(grip(c), took(c));
    return mine(prev) && !mine(c) ? share(now, grip(c) * (1 - took(c))) : now;
  }
  // The hold a hand or foot is in now, if any.
  const holding = (o, limb) => o?.clips.findLast(c => (!limb || c.limb === limb) && active(o, c, doc.time)) ?? null;

  // --- Every frame ---
  // Everyone's, whoever's carrying a prop before anybody who's holding on to it now. Where two hold on to what the other's carrying,
  // the later hold gives way: it goes by where the other was before hers.
  function applyAll(list) {
    placed = new Set();
    const by = new Map(list.map(x => [x[0].id, x])), needs = new Map(list.map(x => [x[0].id, new Set()])), done = new Set();
    const ties = list.flatMap(([o]) => o.clips.filter(c => c.kind === "hold" && c.to && weightOf(o, c, now.t, () => false) > 0).map(c => ({ id: o.id, who: carrier(c.to)[0], start: c.start }))).filter(x => x.who !== x.id && by.has(x.who)).sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
    const waits = (a, b, seen = new Set()) => a === b || !seen.has(a) && (seen.add(a), [...needs.get(a)].some(x => waits(x, b, seen)));
    for (const x of ties) if (!waits(x.who, x.id)) needs.get(x.id).add(x.who);
    const visit = id => {
      if (done.has(id)) return;
      done.add(id);
      for (const x of needs.get(id)) visit(x);
      apply(...by.get(id));
      for (const x of doc.project.objects) if (x.type === "prop" && carrier(x.id)[0] === id) placed.delete(x.id);
    };
    for (const id of by.keys()) visit(id);
  }
  function apply(o, th) {
    const e = th.entry, rig = th.rig;
    if (!rig || !e.group?.visible || skip === o.id) return;
    const t = now.t, mine = c => !!c.to && carrier(c.to)[0] === o.id, up = 1 - limp.weight(o, t); // (limp, she lets go)
    if (up <= 0) return;
    // Where each hand or foot is to go: limb -> { p, q, bones, w, follow }.
    const gather = (clips, planted = []) => {
      const goals = new Map(), goal = limb => { let g = goals.get(limb); if (!g) { const bones = limbOf(limb).bones.map(n => rig.nodes.get(n)), s = bones.every(Boolean) && spotOf(o, limb); if (!s) return null; goals.set(limb, g = { ...s, bones, w: 0, follow: 0, limb }); } return g; };
      for (const x of planted) { const g = goal(x.limb); if (g) { g.p.addScaledVector(x.by, x.w * up); g.w = x.w * up; } }
      for (const c of clips) {
        const w = weightOf(o, c, t, mine) * up, to = w > 0 && worldOf(o, c), g = to && goal(c.limb);
        if (!g) continue;
        g.p.lerp(to.p, w); g.q.slerp(to.q, w); g.w = Math.max(g.w, w); g.follow += ((c.follow ? 1 : 0) - g.follow) * w;
        const shape = c.shape && HAND_SHAPES.find(s => s.id === c.shape);
        if (shape) for (const [name, node] of rig.nodes) if (isFinger(name) && name.endsWith(c.limb.slice(-2))) { const a = rig.axes.get(name), q = a && shapeTurn(shape, name, a); if (q) node.quaternion.slerp(q, w); }
      }
      return [...goals.values()];
    };
    const holds = o.clips.filter(c => c.kind === "hold"), goals = gather(holds.filter(c => !mine(c)), plants(o, e));
    // Out of reach of a planted foot, her body goes with it.
    const S = spaceOf(th), pulls = goals.filter(g => g.follow > 0);
    for (let i = 0; i < 5 && pulls.length && rig.hip; i++) {
      const shift = V();
      let n = 0;
      for (const g of pulls) {
        const [a, b, c] = g.bones.map(x => inOwn(x, S).p), full = a.distanceTo(b) + b.distanceTo(c), d = v1.copy(g.p).applyMatrix4(S.inv).sub(a), over = d.length() - full * 0.975;
        if (over > 0) { shift.addScaledVector(d.normalize(), over * g.follow); n++; }
      }
      if (!n || shift.lengthSq() < 1e-10) break;
      const up = inOwn(rig.hip.parent, S);
      rig.hip.position.add(shift.divideScalar(n).applyQuaternion(up.q.invert()).divide(up.s));
      rig.hip.updateWorldMatrix(false, true);
    }
    for (const g of goals) bend(rig, g, S);
    if (goals.length) e.group.updateMatrixWorld(true);
    // Then a hand on something her other hand's carrying, now that's where it'll be.
    const own = holds.filter(mine);
    if (!own.length) return;
    for (const c of own) placed.delete(c.to);
    const more = gather(own);
    for (const g of more) bend(rig, g, S);
    if (more.length) e.group.updateMatrixWorld(true);
  }
  function bend(rig, { bones: [A, B, C], p, q, w, limb }, S) {
    const was = [A, B, C].map(x => x.quaternion.clone()), { hinge, leg } = limbOf(limb), [{ p: a, q: qa }, { p: b, q: qb }, { p: c }] = [A, B, C].map(x => inOwn(x, S)), ax = rig.axes.get(A.name);
    p = p.clone().applyMatrix4(S.inv); q = S.back.clone().multiply(q);
    // The way an elbow or knee that's dead straight would bend.
    if (ax) hinge.applyQuaternion(q2.copy(qa).multiply(q1.copy(ax.frame).multiply(ax.rest).invert()));
    const [ta, tb] = reach(a, b, c, p, hinge);
    qa.premultiply(ta); qb.premultiply(tb);
    A.quaternion.copy(inOwn(A.parent, S).q.invert().multiply(qa));
    B.quaternion.copy(q1.copy(qa).invert().multiply(qb));
    C.quaternion.copy(q1.copy(qb).invert().multiply(q));
    const rest = rig.restOf(C.name);
    if (!leg && rest) {
      // A turned wrist takes half its twist from the forearm, so the arm doesn't wring.
      const along = v1.copy(C.position).normalize(), turn = q1.copy(C.quaternion).multiply(q2.fromArray(rest).invert()), k = along.x * turn.x + along.y * turn.y + along.z * turn.z;
      const twist = q2.set(along.x * k, along.y * k, along.z * k, turn.w);
      if (twist.lengthSq() > 1e-6) {
        twist.normalize(); if (twist.w < 0) twist.set(-twist.x, -twist.y, -twist.z, -twist.w);
        const half = Q().slerp(twist, 0.5 * w);
        B.quaternion.multiply(half);
        C.quaternion.premultiply(half.invert());
      }
    }
    // Only just taking hold: from her own arm, so it starts from exactly where that was.
    if (w < 0.25) [A, B, C].forEach((x, i) => x.quaternion.copy(q1.copy(was[i]).slerp(x.quaternion, smooth01(w / 0.25))));
  }
  return { applyAll, active, holding, sameHand, worldOf, kept, spotOf, flat, onto, within, reaches, heightOf, get skip() { return skip; }, set skip(c) { skip = c; } };
}
