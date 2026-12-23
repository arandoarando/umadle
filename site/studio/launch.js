// The arrows on a ragdoll clip that's selected: how she's thrown as it starts. The flat one's for which way and how hard (Direction
// and Push), and the one standing at its end is for how far up (Upward push). They're as long as the throw is strong, and pulled
// about by their heads.
import * as THREE from "three";
import { clamp, round } from "./util.js?v=aacc31de";

const DEG = Math.PI / 180, REACH = 0.28; // metres of arrow for each m/s
const MOST = 9;

// camera(): the one the view's drawn with. clip(): the clip they're for just now, or null. where(clip): { p: [x, y, z] on the floor under
// her as it starts, face: which way she's facing then (radians), size }. editable(): whether they can be taken hold of. steps(): whether it goes in steps.
export function createLaunch({ helpers, camera, canvas, clip, where, editable, steps, onStart, onChange, onEnd }) {
  const root = new THREE.Group(), axis = new THREE.CylinderGeometry(1, 1, 1, 12).translate(0, 0.5, 0), point = new THREE.ConeGeometry(1, 2.4, 20).translate(0, 1.2, 0);
  const ink = c => new THREE.MeshBasicMaterial({ color: c, depthTest: false, depthWrite: false, transparent: true, opacity: 0.95 });
  const arrow = (id, color) => { const m = ink(color), a = { id, color: new THREE.Color(color), m, shaft: new THREE.Mesh(axis, m), head: new THREE.Mesh(point, m), at: new THREE.Vector3(), from: new THREE.Vector3() }; root.add(a.shaft, a.head); return a; };
  const push = arrow("push", "#f0418f"), lift = arrow("lift", "#35b56a"), both = [push, lift];
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.955, 1, 56).rotateX(-Math.PI / 2), ink("#f0418f"));
  root.add(ring);
  root.traverse(x => { x.renderOrder = 600; x.frustumCulled = false; x.raycast = () => {}; });
  root.visible = false;
  helpers.add(root);

  const UP = new THREE.Vector3(0, 1, 0), O = new THREE.Vector3(), dir = new THREE.Vector3(), aside = new THREE.Vector3(), v = new THREE.Vector3(), w = new THREE.Vector3(), plane = new THREE.Plane(), ray = new THREE.Raycaster(), side = new THREE.Quaternion();
  const coarse = matchMedia("(pointer: coarse)");
  let hover = null, drag = null, near = 0, rise = 0, size = 0; // near: how far out the flat one starts; rise: how high the other's head is with no upward push

  function lay() {
    const c = clip(), at = c && where(c);
    root.visible = !!at;
    if (!at) { if (hover) point_(null); return; }
    O.fromArray(at.p).y += 0.012;
    const h = clamp(O.distanceTo(camera().position) * 0.013, 0.012, 0.6);
    if (!drag) { near = Math.max(0.42 * at.size, h * 3); rise = h * 4; }
    dir.set(Math.sin(at.face + c.turn * DEG), 0, Math.cos(at.face + c.turn * DEG));
    size = h;
    push.from.copy(O).addScaledVector(dir, near);
    push.at.copy(O).addScaledVector(dir, near + h + c.push * REACH);
    // Stood to one side when the flat one points straight at the view or away from it, so neither's behind the other.
    aside.set(dir.z, 0, -dir.x);
    w.copy(O).sub(camera().position).setY(0).normalize();
    lift.from.copy(push.at).addScaledVector(dir, h * 1.2).addScaledVector(aside, h * 4 * w.dot(dir) ** 8);
    lift.at.copy(lift.from).addScaledVector(UP, rise + c.lift * REACH);
    ring.position.copy(O);
    ring.scale.setScalar(near);
    for (const a of both) {
      side.setFromUnitVectors(UP, a === push ? dir : UP);
      a.shaft.position.copy(a.from); a.shaft.quaternion.copy(side); a.shaft.scale.set(h * 0.34, Math.max(1e-4, a.from.distanceTo(a.at)), h * 0.34);
      a.head.position.copy(a.at); a.head.quaternion.copy(side); a.head.scale.setScalar(h);
      const held = (drag?.a ?? hover) === a;
      if (held) a.head.scale.multiplyScalar(1.3);
      a.m.color.copy(a.color).multiplyScalar(held ? 0.72 : 1);
    }
    root.updateMatrixWorld(true);
  }
  const point_ = a => { if (a !== hover) { hover = a; canvas.classList.toggle("prop-gizmo-hover", !!a); } };

  const middle = (a, out) => out.copy(a.at).addScaledVector(a === push ? dir : UP, size * 1.2); // of its head
  // The arrow under the pointer: by its head, or along it.
  const spot = p => { v.copy(p).project(camera()); const r = canvas.getBoundingClientRect(); return v.z > 1 ? null : [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; };
  function under(e) {
    if (!root.visible || !editable()) return null;
    let best = null, least = coarse.matches ? 30 : 17;
    for (const a of both) {
      middle(a, w);
      const b = spot(w), s = spot(a.from);
      if (!b) continue;
      let d = Math.hypot(e.clientX - b[0], e.clientY - b[1]);
      if (s) { const x = b[0] - s[0], y = b[1] - s[1], k = clamp(((e.clientX - s[0]) * x + (e.clientY - s[1]) * y) / (x * x + y * y || 1), 0, 1); d = Math.min(d, Math.hypot(e.clientX - s[0] - x * k, e.clientY - s[1] - y * k) + 9); }
      if (d < least) { least = d; best = a; }
    }
    return best;
  }
  // Where the pointer is, on the floor she's on (or, seen from nearly level with it, on a wall facing the view) or straight up from the flat one's end.
  function reach(e, a, out) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera({ x: (e.clientX - r.left) / r.width * 2 - 1, y: 1 - (e.clientY - r.top) / r.height * 2 }, camera());
    const look = ray.ray.direction;
    if (a === push && Math.abs(look.y) > 0.1) plane.setFromNormalAndCoplanarPoint(UP, O);
    else { w.set(look.x, 0, look.z); if (a === lift && w.length() < 0.15) return null; plane.setFromNormalAndCoplanarPoint(w.normalize(), drag?.by ?? a.at); }
    return ray.ray.intersectPlane(plane, out);
  }

  addEventListener("pointerdown", e => {
    if (drag || e.button !== 0 || !e.isPrimary || e.target !== canvas) return;
    lay();
    const a = under(e);
    if (!a) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    const c = clip(), at = where(c);
    drag = { a, id: e.pointerId, clip: c, face: at.face, by: a.at.clone(), foot: lift.from.clone(), off: new THREE.Vector3(), y: e.clientY, was: c.lift, px: null };
    const p = reach(e, a, v);
    if (p) middle(a, drag.off).sub(p);
    // Seen from straight above, up is up the picture.
    else drag.px = 2 * Math.tan(camera().fov * DEG / 2) * camera().position.distanceTo(a.at) / canvas.clientHeight;
    point_(a);
    document.body.classList.add("dragging-prop");
    onStart?.(c);
  }, true);
  addEventListener("pointermove", e => {
    if (!drag) { if (e.pointerType === "mouse" && !e.buttons && (root.visible || hover)) { const was = hover; point_(e.target === canvas ? under(e) : null); if (was !== hover) onChange?.(null); } return; }
    if (e.pointerId !== drag.id) return;
    e.stopImmediatePropagation();
    const c = clip();
    if (!c || c !== drag.clip) return end();
    const step = steps() ? 0.5 : 0.1;
    if (drag.a === lift) {
      const p = drag.px ? null : reach(e, lift, v), up = drag.px ? drag.was + (drag.y - e.clientY) * drag.px / REACH : p ? (p.y + drag.off.y - drag.foot.y - rise - size * 1.2) / REACH : c.lift;
      onChange(c, { lift: round(clamp(Math.round(up / step) * step, 0, MOST), 100) });
    } else {
      const p = reach(e, push, v);
      if (!p) return;
      p.add(drag.off).sub(O).setY(0);
      const far = p.length(), turn = steps() ? 5 : 1;
      if (far < 0.02) return;
      const a = Math.round((Math.atan2(p.x, p.z) - drag.face) / DEG / turn) * turn;
      onChange(c, { turn: a - 360 * Math.round(a / 360), push: round(clamp(Math.round((far - near - size * 2.2) / REACH / step) * step, 0, MOST), 100) });
    }
  }, true);
  function end() { if (!drag) return; const c = drag.clip; drag = null; document.body.classList.remove("dragging-prop"); point_(null); onEnd?.(c); }
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, e => { if (drag && e.pointerId === drag.id) { e.stopImmediatePropagation(); end(); } }, true);

  return { lay, end, root, spots: () => both.map(a => spot(middle(a, w))), get dragging() { return !!drag; } };
}
