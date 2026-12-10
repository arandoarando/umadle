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
import * as THREE from "three";
import { TransformControls } from "./vendor/three/TransformControls.js";

let active = null;

export function createGizmo({ scene, camera, canvas, editable, sync, onChange, onStart, onEnd, onRelease, keep = {}, space = {} }) {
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
  let mode = null, drag = null, hidden = false;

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
    refresh();
    root.updateMatrixWorld(true);
    controls.pointerHover(ndc(e));
    return controls.axis !== null;
  }
  controls.addEventListener("objectChange", () => onChange(mode, proxy));

  addEventListener("pointerdown", e => {
    if (drag || e.button !== 0 || !e.isPrimary || e.target !== canvas || !editable() || !hit(e)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    root.updateMatrixWorld(true); // the drag plane faces the axis just picked
    controls.pointerDown(ndc(e));
    drag = { id: e.pointerId };
    document.body.classList.add("dragging-prop");
    onStart?.(mode);
  }, true);
  addEventListener("pointermove", e => {
    if (drag) {
      if (e.pointerId !== drag.id) return;
      e.stopImmediatePropagation();
      controls.pointerMove({ ...ndc(e), button: -1 }); // it only follows moves with no button change
      return;
    }
    if (e.pointerType === "mouse" && mode && e.target === canvas && editable()) {
      const was = controls.axis;
      hit(e);
      if (was !== controls.axis) canvas.classList.toggle("prop-gizmo-hover", controls.axis !== null);
    }
  }, true);
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, e => {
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
    controls.setSpace(space[mode] ?? (mode === "translate" ? "world" : "local"));
    controls.setSize(coarse.matches ? 1.05 : 0.85);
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
    reach: height => Math.round(height * 0.24 * (coarse.matches ? 1.05 : 0.85)),
    release,
  };
  return api;
}
