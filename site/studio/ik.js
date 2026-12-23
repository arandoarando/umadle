// Bending a leg or an arm so its end gets somewhere: for moves out of a video (motion.js) and held hands and feet (holds.js).
import * as THREE from "three";

const Q = () => new THREE.Quaternion(), X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1), { clamp, smoothstep } = THREE.MathUtils;
// A leg or arm from `a` by its middle joint `b` to its end `c`, bent to put the end at `to`: the turns (in the world) for
// its two bones. It bends the way it's bent already. hinge: the axis the middle joint turns about (it's changed here). As it nears full stretch it slows rather than snapping straight.
const ab = new THREE.Vector3(), bc = new THREE.Vector3(), ac = new THREE.Vector3(), at = new THREE.Vector3(), nrm = new THREE.Vector3(), mid = new THREE.Vector3();
export function reach(a, b, c, to, hinge = null) {
  ab.subVectors(b, a); bc.subVectors(c, b); ac.subVectors(c, a); at.subVectors(to, a);
  const l1 = ab.length(), l2 = bc.length(), full = l1 + l2, want = at.length();
  if (l1 < 1e-6 || l2 < 1e-6 || want < 1e-6) return [Q(), Q()];
  const soft = full * 0.985, room = full * 0.9995 - soft, d = clamp(want <= soft ? want : soft + room * (1 - Math.exp(-(want - soft) / room)), Math.abs(l1 - l2) + full * 0.02, full * 0.9995);
  // The plane it bends in. Nearly straight, the bend it has is noise, and the wrong way round it's a mistake: the joint's own way takes
  // over well before either (a knee never folds forwards).
  nrm.crossVectors(ab, bc).divideScalar(l1 * l2);
  const bent = nrm.length();
  if (hinge) {
    hinge.normalize();
    nrm.divideScalar(Math.max(bent, 1e-6));
    const k = smoothstep(bent, 0.05, 0.25) * smoothstep(nrm.dot(hinge), 0, 0.5);
    nrm.multiplyScalar(k).addScaledVector(hinge, 1 - k);
  } else if (bent < 0.06) nrm.crossVectors(ac, Z).lengthSq() < 1e-8 && nrm.copy(X);
  const from = ac.lengthSq() > 1e-10 ? ac.clone().normalize() : ab.clone().normalize(), dir = at.clone().normalize();
  nrm.addScaledVector(from, -nrm.dot(from)).normalize().applyQuaternion(Q().setFromUnitVectors(from, dir));
  nrm.addScaledVector(dir, -nrm.dot(dir)).normalize();
  const angle = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  mid.copy(dir).applyAxisAngle(nrm, -angle).multiplyScalar(l1);
  const end = dir.clone().multiplyScalar(d).sub(mid);
  return [Q().setFromUnitVectors(ab.normalize(), mid.clone().normalize()), Q().setFromUnitVectors(bc.normalize(), end.normalize())];
}
