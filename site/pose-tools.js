// Pose mode's maths: mirroring her left and right, ready-made hand shapes, and bending an arm or leg
// to where its hand or foot is dragged. No stage or menu in here: pose.js calls it with a bone's
// `axes` = { rest, frame } (its rotation at rest, and its parent's at rest in the uma's own axes:
// X her left, Y up, Z forwards), as pose-limits.js does.
import * as THREE from "three";
import { turnTo } from "./pose-limits.js?v=edddd0de";

const Q = () => new THREE.Quaternion(), V = () => new THREE.Vector3();

// --- Mirroring ------------------------------------------------------------------------------------
// The bone on her other side (Arm_L → Arm_R, Ear_L__x → Ear_R__x); a middle bone is its own.
export const mirrorName = name => name.replace(/_([LR])(?=_|$)/, (_, s) => s === "L" ? "_R" : "_L");
export const sideOf = name => /_([LR])(?=_|$)/.exec(name)?.[1] ?? null;
const flip = q => q.set(q.x, -q.y, -q.z, q.w); // a turn seen in a mirror across her X axis
const atRest = a => a.frame.clone().multiply(a.rest);

// A bone's whole local rotation, for the bone on the other side.
export function mirrorTurn(q, from, to) {
  const turn = from.frame.clone().multiply(q).multiply(from.rest.clone().invert()).multiply(from.frame.clone().invert());
  return to.frame.clone().invert().multiply(flip(turn)).multiply(to.frame).multiply(to.rest).normalize();
}
// A change made on top of a base (base × change): the same on the other side, whatever the base.
export function mirrorChange(q, from, to) {
  const a = atRest(from), b = atRest(to);
  return b.clone().invert().multiply(flip(a.clone().multiply(q).multiply(a.invert()))).multiply(b).normalize();
}
// A place, or a move, in the parent's space.
export function mirrorPlace(p, from, to) {
  const out = p.clone().applyQuaternion(from.frame);
  out.x = -out.x;
  return out.applyQuaternion(to.frame.clone().invert());
}
// A size along the bone's own axes, which can point other ways on the other side.
export function mirrorSize(s, from, to) {
  const a = atRest(from), b = atRest(to).invert(), out = V();
  for (const i of [0, 1, 2]) {
    const axis = V().setComponent(i, 1).applyQuaternion(a);
    axis.x = -axis.x;
    axis.applyQuaternion(b);
    for (const k of [0, 1, 2]) out.setComponent(k, out.getComponent(k) + axis.getComponent(k) ** 2 * s.getComponent(i));
  }
  return out;
}

// --- Hand shapes ----------------------------------------------------------------------------------
// Each finger joint's turn from a flat hand in her axes, in degrees ([twist, sideways, curl] for the
// left hand; the right is mirrored): the usual hands of the site's own Tall dances. Mini hands are a
// mitten (Index) and a thumb, so the shapes told apart by single fingers are Tall only.
const FIST = {
  Thumb: [[18, 14, -6], [8, 40, -2], [6, 30, -2]],
  Index: [[8, 14, -65], [11, 18, -96], [8, 13, -77]],
  Middle: [[1, -5, -78], [-5, -2, -111], [-3, 0, -91]],
  Ring: [[-19, -19, -75], [-25, -22, -107], [-17, -11, -89]],
  Pinky: [[-33, -27, -69], [-51, -43, -92], [-36, -25, -79]],
};
const FLAT = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
const OPEN = {
  Thumb: [[-4, -10, 12], ...FLAT.slice(1)],
  Index: [[-3, -8, 5], ...FLAT.slice(1)],
  Middle: [[-2, -1, 7], ...FLAT.slice(1)],
  Ring: [[-3, 6, 7], ...FLAT.slice(1)],
  Pinky: [[-3, 14, 7], ...FLAT.slice(1)],
};
export const HAND_SHAPES = [
  { id: "relaxed", label: "Relaxed", turns: {
    Thumb: [[4, 2, 5], [2, 8, 0], [1, 3, 0]],
    Index: [[1, 6, -14], [2, 2, -30], [2, 1, -25]],
    Middle: [[-1, -4, -16], [-1, 3, -36], [-1, 2, -30]],
    Ring: [[-3, -8, -18], [-5, 1, -38], [-4, 1, -32]],
    Pinky: [[-7, -12, -20], [-12, -3, -38], [-10, -1, -32]],
  } },
  { id: "open", label: "Open hand", turns: OPEN },
  { id: "fist", label: "Fist", turns: FIST },
  { id: "point", label: "Pointing", tall: true, turns: { ...FIST, Index: FLAT } },
  { id: "peace", label: "Peace sign", tall: true, turns: {
    ...FIST, Index: [[0, -12, 2], ...FLAT.slice(1)], Middle: [[0, 9, 2], ...FLAT.slice(1)],
  } },
  { id: "thumbs-up", label: "Thumb up", turns: { ...FIST, Thumb: [[-20, -30, 25], [0, 0, 0], [0, 0, 0]] } },
];
const FINGER = /^(Thumb|Index|Middle|Ring|Pinky)_0([1-3])_([LR])$/;
export const isFinger = name => FINGER.test(name);
// The bone's local rotation in a shape, or null for a bone the shape doesn't hold.
export function shapeTurn(shape, name, { rest, frame }) {
  const m = FINGER.exec(name), turn = m && shape.turns[m[1]]?.[m[2] - 1];
  return turn && rest && frame ? turnTo(name, turn, rest, frame) : null;
}

// --- Bending a limb -------------------------------------------------------------------------------
// The two joints above a hand or foot, and the way the middle one bends (the axis it turns about, in
// her axes at rest): elbows forwards, knees backwards.
export function limbOf(name) {
  const m = /^(Wrist|Ankle)_([LR])$/.exec(name);
  if (!m) return null;
  const arm = m[1] === "Wrist";
  return { bones: [`${arm ? "Arm" : "Thigh"}_${m[2]}`, `${arm ? "Elbow" : "Knee"}_${m[2]}`, name], leg: !arm,
           hinge: arm ? V().set(0, m[2] === "L" ? -1 : 1, 0) : V().set(1, 0, 0) };
}
const square = (v, to) => v.addScaledVector(to, -v.dot(to)).normalize(); // what's left of v across `to`
function basis(along, normal) { // both unit, `normal` nearly across already
  const n = square(normal.clone(), along);
  return Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(along, n, V().crossVectors(along, n)));
}
// joints: root, middle and end, each { p, w, l }: its place and rotation in the model's space, and its
// local rotation, as the drag began. target: where the end should go, in the model's space. Returns
// the three local rotations; past the limb's reach it points there, straight.
export function bendLimb([a, b, c], target, { hinge, leg }, midRest) {
  const ab = b.p.clone().sub(a.p), bc = c.p.clone().sub(b.p), ac = c.p.clone().sub(a.p), to = target.clone().sub(a.p);
  const lab = ab.length(), lbc = bc.length();
  if (lab < 1e-6 || lbc < 1e-6) return [a.l.clone(), b.l.clone(), c.l.clone()];
  const reach = to.length();
  const d = THREE.MathUtils.clamp(reach, Math.abs(lab - lbc) + 0.02 * (lab + lbc), (lab + lbc) * 0.9999);
  const from = ac.lengthSq() > 1e-10 ? ac.clone().normalize() : ab.clone().normalize();
  const dir = reach > 1e-6 ? to.clone().divideScalar(reach) : from.clone();
  // The plane it bends in: the one it's bent in now, or (as good as straight) the joint's own way.
  const n = V().crossVectors(ab, bc);
  if (n.length() < 0.1 * lab * lbc) n.copy(hinge).applyQuaternion(b.w.clone().multiply(midRest.clone().invert()));
  square(n, from);
  const n2 = square(n.clone().applyQuaternion(Q().setFromUnitVectors(from, dir)), dir);
  const bend = Math.acos(THREE.MathUtils.clamp((lab * lab + d * d - lbc * lbc) / (2 * lab * d), -1, 1));
  const ab2 = dir.clone().applyAxisAngle(n2, -bend);
  const bc2 = dir.clone().multiplyScalar(d).addScaledVector(ab2, -lab).normalize();
  const turnA = basis(ab2, n2).multiply(basis(ab.normalize(), n).invert());
  const turnB = basis(bc2, n2).multiply(basis(bc.normalize(), n).invert());
  // Turns in the model's space as local rotations (the parent's own turn taken off).
  const local = (j, parentTurn, turn) => j.l.clone().multiply(j.w.clone().invert())
    .multiply(parentTurn.clone().invert()).multiply(turn).multiply(j.w).normalize();
  // A foot keeps facing as it did, flat on the floor; a hand goes along with its forearm.
  return [local(a, Q(), turnA), local(b, turnA, turnB), leg ? local(c, turnB, Q()) : c.l.clone()];
}
