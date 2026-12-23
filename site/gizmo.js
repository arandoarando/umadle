// A Blender-style move / rotate / scale gizmo for one thing on the stage at a time (three's
// TransformControls, vendored), driven from capture-phase pointer listeners here rather than its
// own DOM ones, so a press on a handle never reaches the camera, the stage taps or a drag.
//
// The caller owns the real object: the gizmo moves `proxy`, and `onChange(mode, proxy)` reads it
// back each move (then `onEnd()` once the drag ends, to save). Before showing, and each frame while
// it's not being dragged, the caller copies its object into `proxy` (sync callback).
//
// Only one gizmo shows at a time: switching one on releases the other (`onRelease` lets its owner
// forget its tool). An owner may leave its gizmo on after its card closes, so it stays usable.
//
// `keep` limits a mode to some of its handles by name, e.g. { rotate: ["Y"], scale: ["XYZ"] } for
// an uma, who only turns about her own axis and only grows evenly.
//
// `onCancel`, if given, is called when the right button is pressed during a drag, which ends it there.
//
// `faces`: Move goes by the setting below (which way the arrows point).
//
// `size` makes it that many times the usual size. `under(e)`, if given, says there's something at the
// pointer that a press should go to instead (a joint of the pose under one of the handles).
import * as THREE from "three";
import { TransformControls } from "./vendor/three/TransformControls.js";

let active = null;

// Move's arrows in line with the stage, or turned the way the thing itself is: one setting for every gizmo made with `faces`.
const FACING_KEY = "uma-move-facing", faced = new Set();
let facing = false;
try { facing = localStorage.getItem(FACING_KEY) === "1"; } catch {}
export function setFacing(on) {
  facing = !!on;
  try { localStorage.setItem(FACING_KEY, facing ? "1" : "0"); } catch {}
  for (const f of faced) f();
}
// The switches for it (`buttons`), shown while `mode()` is Move. Gives back what puts them right.
export function facingSwitches(buttons, mode) {
  const sync = () => { for (const b of buttons) { b.hidden = mode() !== "translate"; b.setAttribute("aria-checked", String(facing)); } };
  for (const b of buttons) b.onclick = () => setFacing(!facing);
  faced.add(sync);
  sync();
  return sync;
}

export function createGizmo({ scene, camera, canvas, editable, sync, onChange, onStart, onEnd, onRelease, onCancel, under = null, size = 1, keep = {}, space = {}, faces = false }) {
  const proxy = new THREE.Object3D();
  proxy.name = "gizmo-target";
  scene.add(proxy);
  const controls = new TransformControls(camera(), null); // no DOM listeners of its own
  const root = controls.getHelper();
  scene.add(root);
  for (const [mode, names] of Object.entries(keep)) {
    for (const group of [controls._gizmo.gizmo[mode], controls._gizmo.picker[mode]]) {
      for (const child of [...(group?.children ?? [])]) if (!names.includes(child.name)) group.remove(child);
    }
  }
  const coarse = matchMedia("(pointer: coarse)");
  const big = () => size * (coarse.matches ? 1.05 : 0.85);
  let mode = null, drag = null, hidden = false, spent = null; // spent: a cancelled drag's pointer, until it lifts

  const ndc = e => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1, button: e.button };
  };
  function refresh() {
    controls.camera = camera();
    if (mode && !drag) { sync(proxy); proxy.updateMatrixWorld(true); }
  }
  function hit(e) {
    if (!mode || !controls.object || hidden || !root.visible) return false;
    if (under?.(e)) { controls.axis = null; return false; }
    refresh();
    root.updateMatrixWorld(true);
    controls.pointerHover(ndc(e));
    return controls.axis !== null;
  }
  controls.addEventListener("objectChange", () => {
    // From its middle a thing grows up and to the right and shrinks the other way. (Three goes by how many times further off
    // the pointer is than where it started, which from right by the middle is dozens of times at the first nudge.)
    if (mode === "scale" && controls.axis === "XYZ" && drag?.scale) proxy.scale.copy(drag.scale).multiplyScalar(Math.exp((drag.to.x - drag.from.x + drag.from.y - drag.to.y) / 140));
    onChange(mode, proxy);
  });

  addEventListener("pointerdown", e => {
    if (e.pointerId === spent) spent = null; // its lift was missed (off the window)
    if (drag || e.button !== 0 || !e.isPrimary || e.target !== canvas || !editable() || !hit(e)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    root.updateMatrixWorld(true); // the drag plane faces the axis just picked
    controls.pointerDown(ndc(e));
    drag = { id: e.pointerId, scale: proxy.scale.clone(), from: { x: e.clientX, y: e.clientY }, to: { x: e.clientX, y: e.clientY } };
    document.body.classList.add("dragging-prop");
    onStart?.(mode);
  }, true);
  addEventListener("pointermove", e => {
    if (drag) {
      if (e.pointerId !== drag.id) return;
      e.stopImmediatePropagation();
      if (onCancel && e.pointerType === "mouse" && e.buttons & 2) { // a second button is a move, not a press
        spent = e.pointerId;
        end(e);
        onCancel();
        return;
      }
      drag.to = { x: e.clientX, y: e.clientY };
      controls.pointerMove({ ...ndc(e), button: -1 }); // it only follows moves with no button change
      return;
    }
    if (spent !== null && e.pointerId === spent) { e.stopImmediatePropagation(); return; }
    if (e.pointerType === "mouse" && mode && e.target === canvas && editable()) {
      const was = controls.axis;
      hit(e);
      if (was !== controls.axis) canvas.classList.toggle("prop-gizmo-hover", controls.axis !== null);
    }
  }, true);
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, e => {
    if (spent !== null && e.pointerId === spent) { spent = null; e.stopImmediatePropagation(); return; }
    if (!drag || e.pointerId !== drag.id) return;
    e.stopImmediatePropagation();
    end(e);
  }, true);
  function end(e = null) {
    if (!drag) return;
    controls.pointerUp(e ? { ...ndc(e), button: 0 } : null);
    drag = null;
    document.body.classList.remove("dragging-prop");
    onEnd?.(mode);
  }

  const respace = () => { if (mode) controls.setSpace(space[mode] ?? (mode === "translate" && !(faces && facing) ? "world" : "local")); };
  if (faces) faced.add(respace);
  // mode: "translate" | "rotate" | "scale" | null
  function setMode(next) {
    if (drag) end();
    mode = next || null;
    canvas.classList.remove("prop-gizmo-hover");
    if (!mode) {
      controls.detach();
      if (active === api) active = null;
      return;
    }
    if (active && active !== api) active.release();
    active = api;
    controls.setMode(mode);
    respace();
    controls.setSize(big());
    refresh();
    controls.attach(proxy);
  }
  // Each frame: follow the object (unless it's being dragged), and hide while filming etc.
  function update(show = true) {
    hidden = !show;
    root.visible = show && !!mode && !!controls.object;
    if (root.visible) refresh();
  }
  function release() {
    if (drag) end();
    mode = null;
    controls.detach();
    root.visible = false;
    if (active === api) active = null;
    onRelease?.();
  }
  const api = {
    proxy,
    controls,
    setMode,
    update,
    end,
    get mode() { return mode; },
    get dragging() { return !!drag; },
    // How far its handles reach on screen, in px (for keeping a card clear of them).
    reach: height => Math.round(height * 0.24 * big()),
    release,
  };
  return api;
}
