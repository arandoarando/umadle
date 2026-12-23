// The picture in the middle: which camera it looks through, moving around, picking things, the handles that
// move them, and the monitors (extra camera views, docked beside it, floating, or in their own windows).
//
// One WebGL canvas draws everything. The main view is that canvas; each monitor is drawn in its corner first
// and copied out, so any number of views costs drawing time but no more memory.
import { TRACKABLE } from "./tracking.js?v=c3ee4e24";
import * as THREE from "three";
import { OrbitControls } from "../vendor/three/OrbitControls.js";
import { createGizmo } from "../gizmo.js?v=f00f2ca0";
import { nearest, turnCamera } from "./camera-turn.js?v=96fb930b";
import { boneLabel } from "./posing.js?v=9344b71a";
import { defMap, lineOf, pathOf, valueOf, isOverlay } from "./model.js?v=28ee42dd";
import { setSetting, settings } from "./store.js?v=e3dfaa0a";
import { createLaunch } from "./launch.js?v=0d2aebe8";
import { clamp, h, icon, iconButton, menu, round, toast, uid } from "./util.js?v=aacc31de";

const DEG = Math.PI / 180;
const HOME = { position: [1.7, 1.35, 4.2], target: [0, 0.55, 0] };
export const FIXED_VIEWS = [["free", "Free view"], ["live", "Live camera"]];
const SIDES = { top: ["Top view", [0, 14, 0.001]], front: ["Front view", [0, 0.6, 14]], side: ["Side view", [14, 0.6, 0]] };

export function createViewport({ root, canvas, doc, engine, posing, playing, onPick }) {
  const { renderer } = engine;
  const pane = root.querySelector("#pane"), grid = root.querySelector("#panes"), overlay = h("canvas.handles"), hud = h("div.hud"), frameLines = h("div.guides", { hidden: true }, h("i"), h("i"), h("i"), h("i"), h("b"));
  const tag = h("div.tether-tag", { hidden: true }); // what the pointer's on while a camera's being tethered
  canvas.after(overlay, frameLines, hud, tag);
  const freeCam = new THREE.PerspectiveCamera(35, 1, 0.03, 900), orbitCam = freeCam.clone();
  freeCam.position.fromArray(HOME.position);
  const freeTarget = new THREE.Vector3().fromArray(HOME.target);
  let view = "free", tool = "translate", shown = freeCam, dirty = 0;
  const wake = (frames = 45) => { dirty = Math.max(dirty, frames); };

  // --- What it's looking through ---
  const camObject = (v = view) => v === "free" || SIDES[v] ? null : v === "live" ? engine.liveCamera(doc.time) : doc.get(v);
  const viewName = v => v === "free" ? "Free view" : v === "live" ? "Live camera" : SIDES[v]?.[0] ?? doc.get(v)?.name ?? "Camera";
  function setView(v) {
    if (view === "free") { freeCam.position.copy(orbitCam.position); freeTarget.copy(controls.target); }
    view = v !== "free" && v !== "live" && !SIDES[v] && doc.get(v)?.type !== "camera" ? "free" : v;
    if (view === "free") { orbitCam.position.copy(freeCam.position); controls.target.copy(freeTarget); }
    controls.update();
    resize();
    doc.emit("view");
    wake();
  }

  // --- Moving around ---
  const controls = new OrbitControls(orbitCam, canvas);
  orbitCam.position.copy(freeCam.position);
  controls.target.copy(freeTarget);
  Object.assign(controls, { enableDamping: false, minDistance: 0.15, maxDistance: 400, zoomSpeed: 1.1, screenSpacePanning: true });
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
  let orbiting = false, moved = false, told = 0;
  controls.addEventListener("start", () => { orbiting = true; moved = false; syncOrbit(true); });
  controls.addEventListener("change", () => {
    if (!orbiting) return;
    const o = camObject();
    if (o) {
      if (o.locked) { if (performance.now() - told > 3000) { told = performance.now(); toast(`${o.name} is locked. Unlock it on the timeline to move it.`); } return; }
      const s = engine.cameraState(o, true), a = s.anchor, p = orbitCam.position.toArray(), t = controls.target.toArray();
      if (Math.hypot(...p.map((n, i) => n - s.position[i])) < 1e-5 && Math.hypot(...t.map((n, i) => n - s.target[i])) < 1e-5) return;
      doc.set(o.id, "position", p.map((n, i) => round(a && s.mode === "ride" ? n - a[i] : n)));
      if (a) doc.set(o.id, "aimOffset", t.map((n, i) => round(n - a[i]))); else doc.set(o.id, "target", t.map(n => round(n)));
    }
    moved = true;
    wake();
  });
  controls.addEventListener("end", () => { orbiting = false; if (moved && camObject()) doc.commit("Move camera", { merge: true }); wake(2); });
  // The orbit follows the camera it's looking through, except while it's the one moving it.
  function syncOrbit(force = false) {
    const o = camObject();
    if ((orbiting && !force) || !o) return;
    const s = engine.cameraState(o, true);
    orbitCam.position.fromArray(s.position);
    controls.target.fromArray(s.target);
    orbitCam.lookAt(controls.target);
    orbitCam.fov = s.fov;
    orbitCam.updateProjectionMatrix();
  }

  // --- Handles on the selected thing ---
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), q1 = new THREE.Quaternion(), s1 = new THREE.Vector3(), m1 = new THREE.Matrix4(), m2 = new THREE.Matrix4();
  const target = () => { const o = heldNow() ? doc.ownerOf(heldNow()) : doc.first; return o && !o.locked && !o.hidden && ["uma", "prop", "camera", "light", "jukebox", "video", "piece", "set"].includes(o.type) ? o : null; };
  const now = (o, path) => valueOf(o, path, doc.time);
  const holderOf = o => { const [id, bone] = String(now(o, "attach") ?? "").split("|"); return o.type === "prop" && id ? engine.things.get(id)?.rig?.hand(bone) ?? null : null; };
  // A held hand or foot that's selected, while it's held: the handles are on that.
  const heldNow = () => { if (posing.on || doc.sel.clips.size !== 1) return null; const [c] = doc.sel.clips; const o = doc.ownerOf(c); return o && engine.holds.active(o, c, doc.time) ? c : null; };
  // Which tools this thing takes, and so the one in use.
  function toolFor(o) {
    if (o && heldNow()) return tool === "select" ? null : tool === "rotate" ? "rotate" : "translate";
    if (posing.on) return posing.bone ? (tool === "translate" && posing.canMove(posing.bone) ? "translate" : tool === "select" ? null : "rotate") : null;
    if (!o || tool === "select") return null;
    if (doc.sel.part === "target") return "translate";
    if ((o.type === "camera" || o.type === "light") && tool === "scale") return "translate";
    if (o.id === camObject()?.id) return null; // it can't grab itself
    return tool;
  }
  function near(prev, e) { // the same turn, said in the angles nearest to where they were
    const a = [e.x, e.y, e.z].map(n => n / DEG), b = [180 - a[0], a[1] + 180, a[2] + 180];
    const close = r => r.map((n, i) => n + 360 * Math.round((prev[i] - n) / 360)), d = r => r.reduce((s, n, i) => s + Math.abs(n - prev[i]), 0);
    const A = close(a), B = close(b);
    return (d(B) < d(A) - 1e-3 ? B : A).map(n => round(n, 100));
  }
  let grab = null;
  const snapped = (n, step) => settings.snapMove ? Math.round(n / step) * step : n;
  // Where Move has got to, in steps: of the stage's own, or along the arrows from where it was when those are turned with it.
  function stepped(proxy, step) {
    const from = grab.from?.position ?? grab.at;
    if (!settings.snapMove || !settings.ownAxes || doc.sel.part === "target" || !from) return proxy.position.toArray().map(n => snapped(n, step));
    v1.fromArray(from);
    const by = v2.copy(proxy.position).sub(v1).applyQuaternion(q1.copy(proxy.quaternion).invert());
    return v1.add(by.set(snapped(by.x, step), snapped(by.y, step), snapped(by.z, step)).applyQuaternion(proxy.quaternion)).toArray();
  }
  // The others selected, which go along when one of them's moved.
  const follow = o => {
    grab.at = [...now(o, "position")];
    return [...doc.sel.ids].map(doc.get).filter(x => x && x !== o && !x.locked && Array.isArray(now(x, "position")) && !holderOf(x) && !(x.type === "camera" && engine.cameraState(x, true).anchor))
      .map(x => ({ o: x, at: [...now(x, "position")], aim: x.type === "camera" || x.type === "light" ? [...now(x, "target")] : null }));
  };
  function drag(mode, proxy) {
    wake();
    if (!grab) return;
    if (grab.pose !== undefined) { if (grab.pose) posing.move(proxy); return; }
    const { o } = grab, step = 0.05, place = () => stepped(proxy, step).map(n => round(n, 1000));
    if (grab.held) { const next = engine.holds.kept(o, grab.held.limb, grab.held.to, { p: proxy.position, q: proxy.quaternion }); if (next) { Object.assign(grab.held, next); doc.touch(o.id); } return; }
    if (doc.sel.part === "target") return doc.set(o.id, "target", place());
    if (o.type === "camera" || o.type === "light") {
      const a = o.type === "camera" && grab.from.anchor, ride = a && grab.from.mode === "ride";
      if (mode === "translate") {
        const p = place(), d = p.map((n, i) => n - grab.from.position[i]);
        doc.set(o.id, "position", p.map((n, i) => round(ride ? n - a[i] : n)));
        if (!a && o.type === "camera") doc.set(o.id, "target", grab.from.target.map((n, i) => round(n + d[i]))); // the camera slides along; its aim's a handle of its own
      } else {
        const t = v1.set(0, 0, -1).applyQuaternion(proxy.quaternion).multiplyScalar(Math.max(0.3, grab.dist)).add(v2.fromArray(grab.from.position)).toArray();
        // The blue ring tips it over, and the outer one and the ball do both. The other two only point it, so the horizon stays level.
        const ring = gizmo.controls.axis, tip = o.type === "camera" && !["X", "Y"].includes(ring);
        let roll = null;
        if (tip) {
          q1.setFromRotationMatrix(m1.lookAt(v2.fromArray(grab.from.position), v1, v3.set(0, 1, 0))).invert().multiply(proxy.quaternion);
          const was = now(o, "roll");
          roll = nearest(-2 * Math.atan2(q1.z, q1.w) / DEG, was);
          if (settings.snapMove) roll = Math.round(roll / 5) * 5;
        }
        if (o.type === "light") doc.set(o.id, "target", t.map(n => round(n))); else turnCamera(doc, o, grab.from, ring === "Z" ? null : t, roll);
      }
      return;
    }
    const bone = holderOf(o);
    if (mode === "scale") {
      const s = proxy.scale, even = Math.abs(s.x - s.y) < 1e-4 && Math.abs(s.y - s.z) < 1e-4;
      if (even || !grab.stretch) doc.set(o.id, "size", round(clamp(grab.size * (even ? s.x : Math.max(s.x, s.y, s.z)), 0.05, 20), 1000));
      else doc.set(o.id, "stretch", [s.x, s.y, s.z].map((n, i) => round(clamp(grab.stretch[i] * n, 0.1, 10), 1000)));
      return;
    }
    if (bone) { m2.compose(proxy.position, proxy.quaternion, s1.set(1, 1, 1)).premultiply(engine.boneFrame(bone, m1).invert()).decompose(v1, q1, s1); }
    else { v1.copy(proxy.position); q1.copy(proxy.quaternion); }
    if (mode === "translate") doc.set(o.id, "position", (bone ? v1.toArray() : stepped(proxy, step)).map(n => round(n, 1000)));
    else doc.set(o.id, "rotation", near(now(o, "rotation"), new THREE.Euler().setFromQuaternion(q1, "YXZ")).map(n => settings.snapMove ? Math.round(n / 5) * 5 : n));
  }
  const gizmo = createGizmo({
    scene: engine.helpers, camera: () => shown, canvas, size: 1.5,
    under: e => { const b = posing.on ? handleAt(e) : null; return !!b && b !== posing.bone; },
    editable: () => !walk && !choosing && !tether && !document.querySelector("dialog[open]"),
    sync(proxy) {
      if (posing.on) return void posing.sync(proxy);
      const o = target();
      if (!o) return;
      proxy.scale.set(1, 1, 1);
      const held = heldNow(), at = held && engine.holds.worldOf(o, held);
      if (held) { if (at) { proxy.position.copy(at.p); proxy.quaternion.copy(at.q); } return; }
      if (doc.sel.part === "target") { proxy.position.fromArray(now(o, "target")); proxy.quaternion.identity(); return; }
      if (o.type === "camera") {
        const s = engine.cameraState(o, true);
        proxy.position.fromArray(s.position);
        proxy.quaternion.setFromRotationMatrix(m1.lookAt(proxy.position, v1.fromArray(s.target), v2.set(0, 1, 0))).multiply(q1.setFromAxisAngle(v1.set(0, 0, 1), -s.roll * DEG));
        return;
      }
      proxy.position.fromArray(now(o, "position"));
      if (o.type === "light") { proxy.quaternion.setFromRotationMatrix(m1.lookAt(proxy.position, v1.fromArray(now(o, "target")), v2.set(0, 1, 0))); return; }
      const r = now(o, "rotation");
      proxy.rotation.set(r[0] * DEG, r[1] * DEG, r[2] * DEG, "YXZ");
      const bone = holderOf(o);
      if (bone) { m2.compose(proxy.position, proxy.quaternion, s1.set(1, 1, 1)).premultiply(engine.boneFrame(bone, m1)).decompose(proxy.position, proxy.quaternion, s1); proxy.scale.set(1, 1, 1); }
    },
    onStart(mode) {
      const o = target();
      if (posing.on) { grab = { pose: posing.start(mode) }; return; }
      if (heldNow()) { grab = { o, held: heldNow() }; return; }
      grab = { o, size: now(o, "size"), stretch: now(o, "stretch")?.slice?.(), dist: null };
      if (o.type === "camera" || o.type === "light") { const s = o.type === "camera" ? engine.cameraState(o, true) : { position: now(o, "position"), target: now(o, "target") }; grab.from = s; grab.dist = v1.fromArray(s.target).distanceTo(v2.fromArray(s.position)); }
      if (mode === "translate" && doc.sel.part !== "target" && !holderOf(o)) grab.rest = follow(o);
    },
    onChange(mode, proxy) {
      drag(mode, proxy);
      if (!grab?.rest?.length) return;
      const by = now(grab.o, "position").map((n, i) => n - grab.at[i]);
      for (const { o, at, aim } of grab.rest) {
        doc.set(o.id, "position", at.map((n, i) => round(n + by[i], 1000)));
        if (aim) doc.set(o.id, "target", aim.map((n, i) => round(n + by[i], 1000)));
      }
      // A camera that's carried along by one of them has moved already.
      const cam = grab.o, ride = cam.type === "camera" && grab.from.anchor && grab.from.mode === "ride" && grab.rest.some(r => r.o.id === now(cam, "follow"));
      if (ride) doc.set(cam.id, "position", grab.at.map((n, i) => now(cam, i === 1 ? "trackUp" : "trackAcross") ? n : round(n + by[i], 1000)));
    },
    onEnd(mode) { const g = grab; grab = null; if (g?.pose !== undefined) posing.end(); else doc.commit(mode === "rotate" ? "Rotate" : mode === "scale" ? "Resize" : "Move"); wake(); },
  });
  // A ragdoll clip that's selected: arrows for how she's thrown, in place of Move's.
  const falling = () => {
    if (posing.on || walk || choosing || tether || view === "live" || tool === "rotate" || tool === "scale" || doc.sel.clips.size !== 1) return null;
    const [c] = doc.sel.clips, o = c.kind === "ragdoll" ? doc.ownerOf(c) : null;
    return o && !o.locked && !o.hidden ? c : null;
  };
  const launch = createLaunch({
    helpers: engine.helpers, camera: () => shown, canvas, clip: () => playing() ? null : falling(), where: c => engine.limp.aimOf(c), steps: () => settings.snapMove,
    editable: () => !document.querySelector("dialog[open]"),
    onChange(c, to) { if (c) { Object.assign(c, to); doc.touch(doc.ownerOf(c).id); } wake(); },
    onEnd(c) { if (doc.ownerOf(c)) doc.commit("Edit clip"); wake(); },
  });
  let lastTool = null;
  function syncGizmo() {
    launch.lay();
    const o = target(), want = walk || choosing || tether || view === "live" && !posing.on || falling() ? null : toolFor(o), held = heldNow(), key = `${want}|${o?.id}|${doc.sel.part}|${posing.bone}|${held?.id}|${settings.ownAxes}`;
    if (key !== lastTool && !gizmo.dragging) {
      lastTool = key;
      gizmo.setMode(want);
      if (want) gizmo.controls.setSpace(posing.on ? (want === "translate" ? "world" : "local") : want === "translate" && (held || doc.sel.part === "target" || !settings.ownAxes && !holderOf(o ?? {})) ? "world" : "local");
    }
    gizmo.update(!!want);
  }

  // --- Icons for cameras and lights, paths, the floor grid (only in the free view) ---
  const H = engine.helpers, floor = new THREE.GridHelper(20, 40, 0x8a8494, 0x8a8494);
  Object.assign(floor.material, { transparent: true, opacity: 0.28, depthWrite: false });
  floor.position.y = 0.001;
  floor.raycast = () => {};
  H.add(floor);
  const icons = new Map(), lineMat = c => new THREE.LineBasicMaterial({ color: c, depthTest: false, transparent: true });
  const camShape = (() => { const f = 0.26, a = 0.15, b = 0.085, P = [[0, 0, 0], [-a, b, -f], [a, b, -f], [a, -b, -f], [-a, -b, -f]], E = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [2, 3], [3, 4], [4, 1], [1, 2]]; const up = [[-0.05, b + 0.02, -f], [0, b + 0.075, -f], [0, b + 0.075, -f], [0.05, b + 0.02, -f], [0.05, b + 0.02, -f], [-0.05, b + 0.02, -f]]; return new THREE.BufferGeometry().setFromPoints([...E.flat().map(i => new THREE.Vector3(...P[i])), ...up.map(p => new THREE.Vector3(...p))]); })();
  const lightShape = (() => { const pts = []; for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, c = Math.cos(a), s = Math.sin(a); pts.push([c * 0.05, s * 0.05, 0], [c * 0.09, s * 0.09, 0]); } for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8, b = (i + 1) * Math.PI / 8; pts.push([Math.cos(a) * 0.038, Math.sin(a) * 0.038, 0], [Math.cos(b) * 0.038, Math.sin(b) * 0.038, 0]); } return new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(...p))); })();
  const cube = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), box3 = new THREE.Box3();
  const dot = new THREE.SphereGeometry(0.03, 12, 8), ringGeo = new THREE.RingGeometry(0.42, 0.46, 48).rotateX(-Math.PI / 2);
  function syncIcons() {
    floor.visible = settings.grid && !engine.stageOn;
    const seen = new Set(), over = tether?.over, selected = over ? new Set([tether.id, over]) : doc.sel.ids;
    for (const o of doc.project.objects) {
      const kind = o.type === "camera" || o.type === "light" ? o.type : null, ring = ["uma", "prop", "jukebox", "video", "piece", "set"].includes(o.type) && selected.has(o.id);
      const path = settings.motionPaths && selected.has(o.id) && (o.tracks.position?.length ?? 0) > 1 && !(o.type === "prop" && holderOf(o));
      if ((!kind || o.hidden) && !ring && !path) continue;
      seen.add(o.id);
      let it = icons.get(o.id);
      if (!it) {
        it = { root: new THREE.Group(), color: null };
        if (kind) { it.shape = new THREE.LineSegments(kind === "camera" ? camShape : lightShape, lineMat("#fff")); it.root.add(it.shape); it.aim = new THREE.Mesh(dot, new THREE.MeshBasicMaterial({ depthTest: false, transparent: true })); it.line = new THREE.Line(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3)), lineMat("#fff")); it.root.add(it.aim, it.line); }
        else if (o.type === "video" || o.type === "piece" || o.type === "set") { it.frame = new THREE.LineSegments(cube, lineMat("#fff")); it.root.add(it.frame); }
        else { it.ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false })); it.root.add(it.ring); }
        it.path = new THREE.Line(new THREE.BufferGeometry(), lineMat("#fff"));
        it.bends = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 9, sizeAttenuation: false, depthTest: false, transparent: true }));
        it.dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 11, sizeAttenuation: false, depthTest: false, transparent: true }));
        it.root.add(it.path, it.bends, it.dots);
        it.root.traverse(x => { x.frustumCulled = false; x.renderOrder = 500; });
        icons.set(o.id, it);
        H.add(it.root);
      }
      it.root.visible = true;
      const on = selected.has(o.id), color = kind === "light" ? now(o, "color") : lineOf(o.plate), bright = on ? 1 : 0.62;
      for (const x of it.root.children) { x.material.color.set(color); if (x !== it.ring) x.material.opacity = bright; }
      if (kind) {
        const s = kind === "camera" ? engine.cameraState(o, true) : { position: now(o, "position"), target: now(o, "target"), roll: 0 }, away = it.shape.position.fromArray(s.position).distanceTo(shown.position), k = clamp(away * 0.22, 0.4, 5), own = o.id === camObject()?.id;
        it.shape.visible = !own;
        if (kind === "camera") { it.shape.up.set(0, 1, 0); it.shape.quaternion.setFromRotationMatrix(m1.lookAt(it.shape.position, v1.fromArray(s.target), v2.set(0, 1, 0))); it.shape.rotateZ(-s.roll * DEG); } else it.shape.quaternion.copy(shown.quaternion);
        it.shape.scale.setScalar(k);
        it.aim.visible = it.line.visible = on && !own && !(kind === "light" && now(o, "kind") === "point");
        it.aim.position.fromArray(s.target);
        it.aim.scale.setScalar(clamp(it.aim.position.distanceTo(shown.position) * 0.2, 0.3, 4));
        const a = it.line.geometry.attributes.position, to = over && o.id === tether.id ? engine.pointOf(over, now(o, "followPart"))?.toArray() ?? s.target : s.target;
        if (to !== s.target) it.aim.position.fromArray(to);
        a.setXYZ(0, ...s.position); a.setXYZ(1, ...to); a.needsUpdate = true;
        it.target = it.aim.visible ? s.target : null;
        it.at = s.position;
      } else if (it.frame) { // a box round it
        const th = engine.things.get(o.id), B = o.type === "video" ? th?.mesh?.geometry.boundingBox : th?.made && v1.fromArray(th.box) && box3.set(v1, v2.fromArray(th.box, 3));
        it.frame.visible = on && !!B && !!th.holder.visible;
        if (it.frame.visible) { it.frame.matrixAutoUpdate = false; B.getCenter(v1); B.getSize(s1).addScalar(1e-3); it.frame.matrix.multiplyMatrices(th.holder.matrixWorld, m1.compose(v1, q1.identity(), s1)); it.frame.matrixWorldNeedsUpdate = true; }
      } else {
        const p = holderOf(o) ? engine.things.get(o.id).holder.getWorldPosition(v1).toArray() : now(o, "position"), w = o.type === "uma" ? (engine.things.get(o.id)?.entry?.tall ? 1.3 : 0.9) : o.type === "jukebox" ? 1 : 0.55;
        it.ring.visible = on;
        it.ring.position.set(p[0], p[1] + 0.006, p[2]);
        it.ring.scale.setScalar(w * (now(o, "size") ?? 1));
      }
      it.path.visible = it.dots.visible = it.bends.visible = path;
      if (path && it.rev !== doc.rev) {
        it.rev = doc.rev;
        const keys = o.tracks.position, a = keys[0].t, b = keys.at(-1).t, n = Math.min(400, Math.max(16, Math.ceil((b - a) * 24)));
        it.path.geometry.dispose(); it.path.geometry = new THREE.BufferGeometry().setFromPoints(Array.from({ length: n + 1 }, (_, i) => new THREE.Vector3().fromArray(valueOf(o, "position", a + (b - a) * i / n))));
        it.dots.geometry.dispose(); it.dots.geometry = new THREE.BufferGeometry().setFromPoints(keys.map(k => new THREE.Vector3().fromArray(k.v)));
        const bends = keys.flatMap(k => k.p ?? []);
        it.bends.geometry.dispose(); it.bends.geometry = new THREE.BufferGeometry().setFromPoints(bends.length ? bends.map(p => new THREE.Vector3().fromArray(p)) : [new THREE.Vector3(0, -999, 0)]);
      }
    }
    for (const [id, it] of icons) if (!seen.has(id)) { it.root.visible = false; if (!doc.get(id)) { H.remove(it.root); icons.delete(id); } }
  }

  // --- Picking ---
  const ray = new THREE.Raycaster(), seg = new THREE.Vector3(), seg2 = new THREE.Vector3(), onRay = new THREE.Vector3();
  const ndc = e => { const r = canvas.getBoundingClientRect(); return new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2); };
  // Text and pictures lie on the finished picture, so they're picked by where they are in the frame.
  // Gives { id, corner } (corner: the handle that resizes it).
  function overlayAt(e) {
    if (!camObject() || posing.on) return null;
    const p = ndc(e), ratio = canvas.width / canvas.height, near = 9 / canvas.clientHeight * 2, x = p.x * ratio;
    for (const o of doc.project.objects) {
      if (!isOverlay(o) || o.hidden) continue;
      const b = engine.post.boundsOf(o.id);
      if (!b) continue;
      const c = Math.cos(-b.a), s = Math.sin(-b.a), dx = (x - b.x) * c - (p.y - b.y) * s, dy = (x - b.x) * s + (p.y - b.y) * c;
      if (doc.sel.ids.has(o.id) && Math.abs(dx - b.w / 2) < near && Math.abs(dy + b.h / 2) < near) return { id: o.id, corner: true };
      if (Math.abs(dx) <= b.w / 2 && Math.abs(dy) <= b.h / 2) return { id: o.id };
    }
    return null;
  }
  // --- Picking up a bit of the stage: whatever's under the pointer lights up, and a click takes it ---
  const glow = new THREE.MeshBasicMaterial({ color: "#ff5fae", transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  // --- Tether: the next thing clicked is what a camera tracks, whether here or on the timeline ---
  let tether = null; // { id, done, over }
  const canTrack = o => !!o && !o.hidden && TRACKABLE.includes(o.type);
  function startTether(id, done) { endWalk(); endScenery(); tether = { id, done, over: null }; canvas.style.cursor = "crosshair"; doc.emit("tool"); wake(); }
  function endTether() { if (!tether) return false; tether = null; tag.hidden = true; canvas.style.cursor = ""; doc.emit("tool"); wake(); return true; }
  function tetherTo(id) {
    const o = doc.get(id);
    if (!canTrack(o)) { if (o && o.id !== tether.id) toast(`${o.name} can't be tracked.`, { ms: 1800 }); return false; }
    const { done } = tether;
    endTether();
    done(id);
    return true;
  }
  canvas.addEventListener("pointermove", e => {
    if (!tether || e.buttons) return;
    const over = pick(e, canTrack)?.id ?? null, r = canvas.getBoundingClientRect(), base = hud.offsetParent?.getBoundingClientRect() ?? r;
    if (over !== tether.over) { tether.over = over; tag.textContent = over ? doc.get(over).name : ""; tag.hidden = !over; wake(); }
    if (over) { tag.style.left = `${e.clientX - base.left}px`; tag.style.top = `${e.clientY - base.top}px`; }
  });
  canvas.addEventListener("pointerleave", () => { if (tether) { tether.over = null; tag.hidden = true; wake(); } });
  doc.on("pose", () => { if (posing.on) endTether(); });
  for (const name of ["open", "scene"]) doc.on(name, () => { endTether(); });

  let later = 0, choosing = null; // { done, lit, part, busy }
  function unlight() { if (choosing?.lit) { H.remove(...choosing.lit.meshes); choosing.lit.drop(); choosing.lit = null; } if (choosing) choosing.part = null; }
  function sceneryAt(e) { ray.setFromCamera(ndc(e), shown); return engine.scenery?.hit(ray) ?? null; }
  function light(e) {
    clearTimeout(later);
    if (!choosing || e.buttons) return;
    const wait = choosing.busy - performance.now();
    if (wait > 0) return void (later = setTimeout(light, wait, e)); // where the pointer ends up always counts
    const from = performance.now(), hit = sceneryAt(e), own = hit && pick(e);
    if (own && own.d < hit.d) unlight();
    else if (!hit) unlight();
    else if (hit.part !== choosing.part) {
      unlight();
      const lit = engine.scenery.show(hit.from(), 1, glow);
      if (lit) { for (const m of lit.meshes) { m.renderOrder = 400; m.raycast = () => {}; } H.add(...lit.meshes); Object.assign(choosing, { lit, part: hit.part }); }
    }
    choosing.busy = performance.now() + (performance.now() - from) * 2; // a big stage takes a while to look through
    wake(2);
  }
  function chooseScenery(done) { endTether(); if (camObject()) setView("free"); choosing = { done, lit: null, part: null, busy: 0 }; canvas.style.cursor = "crosshair"; doc.emit("tool"); wake(); }
  function endScenery() { if (!choosing) return false; clearTimeout(later); unlight(); choosing = null; canvas.style.cursor = ""; doc.emit("tool"); wake(); return true; }
  canvas.addEventListener("pointermove", light);
  canvas.addEventListener("pointerleave", () => { if (choosing) { clearTimeout(later); unlight(); wake(2); } });

  // --- Paths on the floor: the points something moves through can be dragged, and a walk can be drawn ---
  const FLOOR = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), px2 = (p, r) => { v1.fromArray(p).project(shown); return v1.z > 1 ? null : [(v1.x + 1) / 2 * r.width, (1 - v1.y) / 2 * r.height]; };
  function pathAt(e) { // { o, k: the key, i: which of its points (-1: the key itself) }
    if ((view !== "free" && !SIDES[view]) || posing.on || walk || !settings.motionPaths) return null;
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null;
    for (const o of [...doc.sel.ids].map(doc.get)) {
      if (!o || o.locked || (o.tracks.position?.length ?? 0) < 2 || o.type === "prop" && holderOf(o)) continue;
      for (const k of o.tracks.position) [k.v, ...(k.p ?? [])].forEach((p, i) => { const q = px2(p, r), d = q ? Math.hypot(q[0] - x, q[1] - y) : 99; if (d < 10 && (!best || d < best.d)) best = { o, k, i: i - 1, d }; });
    }
    return best;
  }
  const onFloor = (e, high) => { ray.setFromCamera(ndc(e), shown); FLOOR.constant = -high; const p = ray.ray.intersectPlane(FLOOR, new THREE.Vector3()); return p && p.distanceTo(shown.position) < 80 ? p : null; };
  let bend = null, walk = null;
  canvas.addEventListener("pointerdown", e => {
    if (e.button) return;
    if (walk) { e.stopImmediatePropagation(); canvas.setPointerCapture(e.pointerId); walk.down = true; walk.pts = [floorAt(e)]; wake(); return; }
    const hit = e.shiftKey ? null : pathAt(e);
    if (hit) { bend = { id: hit.o.id, k: hit.k, i: hit.i, high: hit.i < 0 ? hit.k.v[1] : hit.k.p[hit.i][1], moved: false, x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); e.stopImmediatePropagation(); }
  });
  canvas.addEventListener("pointermove", e => {
    if (walk) { if (walk.down) { const p = floorAt(e), z = walk.pts.at(-1); if (Math.hypot(p[0] - z[0], p[2] - z[2]) > 0.04) walk.pts.push(p); } else walk.at = floorAt(e); wake(2); return; }
    if (!bend) return;
    if (!bend.moved && Math.hypot(e.clientX - bend.x, e.clientY - bend.y) < 4) return;
    const p = onFloor(e, bend.high), o = doc.get(bend.id);
    if (!p || !o) return;
    bend.moved = true;
    const to = [round(p.x, 1000), o.type === "uma" ? round(engine.groundAt(p.x, p.z, bend.high + 0.6), 1000) : bend.high, round(p.z, 1000)];
    if (bend.i < 0) bend.k.v = to; else bend.k.p[bend.i] = to;
    doc.touch(bend.id);
  });
  function dropBend() { if (bend) { if (bend.moved) doc.commit("Move path"); else if (bend.i < 0) doc.setTime(bend.k.t); bend = null; press = null; } }
  canvas.addEventListener("pointerup", e => { if (walk?.down) { const { pts, done } = walk; e.stopImmediatePropagation(); endWalk(); done(tidied(pts)); } else if (bend) { e.stopImmediatePropagation(); dropBend(); } });
  canvas.addEventListener("pointercancel", () => { dropBend(); endWalk(); });
  // A drawn line cut down to the few points that make its shape.
  function tidied(pts) {
    const off = (p, a, b) => { const x = b[0] - a[0], z = b[2] - a[2], l = x * x + z * z, k = l ? clamp(((p[0] - a[0]) * x + (p[2] - a[2]) * z) / l, 0, 1) : 0; return Math.hypot(p[0] - a[0] - x * k, p[2] - a[2] - z * k); };
    const keep = (a, b) => { let far = 0, at = -1; for (let i = a + 1; i < b; i++) { const d = off(pts[i], pts[a], pts[b]); if (d > far) { far = d; at = i; } } return far > 0.045 ? [...keep(a, at), at, ...keep(at, b)] : []; };
    const out = pts.length < 3 ? pts : [0, ...keep(0, pts.length - 1), pts.length - 1].map(i => pts[i]);
    return out.filter((p, i) => i === out.length - 1 || Math.hypot(p[0] - out[i + 1][0], p[2] - out[i + 1][2]) > 0.1);
  }
  // Asks for a path from someone's feet: drawn, or a click for straight there. done(points).
  function drawWalk(id, done) { endTether(); walk = { id, done, pts: [], at: null, down: false }; canvas.style.cursor = "crosshair"; doc.emit("tool"); wake(); }
  function endWalk() { if (!walk) return false; walk = null; canvas.style.cursor = ""; doc.emit("tool"); wake(); return true; }
  // A point added on the path nearest the pointer, or one taken away.
  function pathMenu(e) {
    const r = canvas.getBoundingClientRect(), hit = pathAt(e), x = e.clientX - r.left, y = e.clientY - r.top, edit = (id, label, f) => { f(); doc.touch(id); doc.commit(label); };
    if (hit?.i >= 0) return [{ label: "Remove point", danger: true, run: () => edit(hit.o.id, "Remove point", () => { hit.k.p.splice(hit.i, 1); if (!hit.k.p.length) delete hit.k.p; }) }];
    if (hit) return null;
    for (const o of [...doc.sel.ids].map(doc.get)) {
      const T = o?.tracks.position;
      if (!T || T.length < 2 || o.locked || view !== "free" && !SIDES[view]) continue;
      for (let i = 0; i + 1 < T.length; i++) {
        const { at } = pathOf({ ...T[i], p: T[i].p ?? [] }, T[i + 1]);
        const j = at.findIndex(p => { const q = px2(p, r); return q && Math.hypot(q[0] - x, q[1] - y) < 8; });
        if (j > 0 && j < at.length - 1) return [{ label: "Add point here", icon: "plus", run: () => edit(o.id, "Add point", () => { (T[i].p ??= []).splice(Math.floor(j / 14), 0, at[j].slice(0, 3).map(n => round(n, 1000))); }) }];
      }
    }
    return null;
  }

  let slide = null; // the one being dragged
  canvas.addEventListener("pointerdown", e => {
    const hit = e.button === 0 && !e.shiftKey ? overlayAt(e) : null, o = hit && doc.get(hit.id);
    if (!o || o.locked) return;
    if (!doc.sel.ids.has(o.id)) doc.select({ ids: [o.id] });
    const b = engine.post.boundsOf(o.id), at = ndc(e), ratio = canvas.width / canvas.height;
    slide = { id: o.id, corner: !!hit.corner, x: e.clientX, y: e.clientY, from: [now(o, "x"), now(o, "y")], size: now(o, "size"), away: Math.max(0.02, Math.hypot(at.x * ratio - b.x, at.y - b.y)), middle: b, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", e => {
    if (!slide) { if (!e.buttons && camObject() && !posing.on) { const h1 = overlayAt(e); canvas.style.cursor = h1 ? (h1.corner ? "nwse-resize" : "move") : ""; } return; }
    const dx = e.clientX - slide.x, dy = e.clientY - slide.y;
    if (!slide.moved && Math.hypot(dx, dy) < 4) return;
    slide.moved = true;
    if (slide.corner) { const at = ndc(e), k = Math.hypot(at.x * canvas.width / canvas.height - slide.middle.x, at.y - slide.middle.y) / slide.away; doc.set(slide.id, "size", round(clamp(slide.size * k, 0.5, 300), 10)); return; }
    const put = [slide.from[0] + dx / canvas.clientWidth * 100, slide.from[1] + dy / canvas.clientHeight * 100].map(n => round(!e.altKey && Math.abs(n - 50) < 1 ? 50 : n, 10)); // it catches on the middle (not with Alt)
    doc.set(slide.id, "x", put[0]); doc.set(slide.id, "y", put[1]);
  });
  const letGo = () => { if (slide?.moved) doc.commit(slide.corner ? "Resize" : "Move"); slide = null; };
  canvas.addEventListener("pointerup", letGo); canvas.addEventListener("pointercancel", letGo);

  // only: what else than everything it may be (o => boolean)
  function pick(e, only = null) {
    const over = !only && overlayAt(e);
    if (over) return { id: over.id };
    const at = ndc(e), r = canvas.getBoundingClientRect();
    const px = p => { v1.fromArray(p).project(shown); return v1.z > 1 ? Infinity : Math.hypot((v1.x - at.x) * r.width / 2, (v1.y - at.y) * r.height / 2); };
    if (view === "free" && !only) {
      for (const [id, it] of icons) if (it.root.visible && it.target && px(it.target) < 13) return { id, part: "target" };
      let best = null;
      for (const [id, it] of icons) if (it.root.visible && it.at && it.shape.visible) { const d = px(it.at); if (d < 22 && (!best || d < best.d)) best = { id, d }; }
      if (best) return best;
    }
    ray.setFromCamera(at, shown);
    let hit = null;
    const take = (id, d) => { if ((!only || only(doc.get(id))) && (!hit || d < hit.d)) hit = { id, d }; };
    for (const o of doc.project.objects) {
      const th = engine.things.get(o.id);
      if (o.type === "uma" && th?.group?.visible && th.rig.hip) {
        // Near enough to the line from her feet to the top of her head.
        th.rig.head.getWorldPosition(seg);
        const k = th.group.children[0].scale.x, tall = th.entry.tall;
        seg.y += (tall ? 0.12 : 0.22) * k; seg2.copy(th.group.position).lerp(th.rig.hip.getWorldPosition(v2).setY(th.group.position.y), 0.8);
        if (Math.sqrt(ray.ray.distanceSqToSegment(seg2, seg, onRay)) < (tall ? 0.2 : 0.24) * k) take(o.id, onRay.distanceTo(ray.ray.origin));
      } else if (["prop", "video", "piece", "set"].includes(o.type) && th?.holder.visible && (o.type !== "video" || th.mesh.visible)) { const x = ray.intersectObject(th.hit ?? th.holder, !th.hit)[0]; if (x) take(o.id, x.distance); }
      else if (o.type === "jukebox" && engine.juke.group.visible) { const x = ray.intersectObject(engine.juke.group, true)[0]; if (x) take(o.id, x.distance); }
    }
    return hit;
  }
  let press = null;
  canvas.addEventListener("pointerdown", e => { press = { x: e.clientX, y: e.clientY, b: e.button, bone: posing.on ? handleAt(e) : null }; if (press.bone) { posing.bone = press.bone; } canvas.focus({ preventScroll: true }); });
  canvas.addEventListener("pointerup", e => {
    const p = press;
    press = null;
    if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5 || p.b !== e.button || p.bone) return;
    if (e.button === 2) { const own = pathMenu(e); if (own) return void menu(own, { x: e.clientX, y: e.clientY }); const hit = pick(e), at = !posing.on && engine.scenery ? sceneryAt(e) : null; return void onPick.menu(hit && !(at && ["video", "piece", "set"].includes(doc.get(hit.id)?.type) && at.d < hit.d - 0.01) ? hit : null, e, at?.from() ?? null); }
    if (e.button !== 0) return;
    if (tether) { const to = pick(e, canTrack) ?? pick(e); if (to) tetherTo(to.id); return wake(); }
    let hit = pick(e);
    const more = e.shiftKey || e.ctrlKey || e.metaKey, wall = !choosing && hit?.d && ["video", "piece", "set"].includes(doc.get(hit.id)?.type) ? sceneryAt(e) : null;
    if (wall && wall.d < hit.d - 0.01) hit = null; // it's behind something
    if (choosing) {
      const at = sceneryAt(e), { done } = choosing;
      if (hit && !(at && at.d < hit.d)) { endScenery(); doc.select({ ids: [hit.id] }); return wake(); }
      if (!at) return;
      endScenery();
      return void done(at.from());
    }
    if (posing.on && (!hit || hit.id === doc.activeUma?.id || doc.get(hit.id)?.locked)) { posing.bone = null; wake(); return; }
    if (hit && doc.get(hit.id)?.locked && !more) toast(`${doc.get(hit.id).name} is locked.`, { ms: 1800 });
    if (hit) doc.select({ ids: [hit.id], add: more, part: hit.part ?? null });
    else if (!more) doc.clearSelection();
    wake();
  });
  canvas.addEventListener("dblclick", e => { const hit = pick(e); if (hit) frame(hit.id); });
  canvas.addEventListener("contextmenu", e => e.preventDefault());

  // --- Pose handles: a dot on each joint ---
  const FINGERS = /^(Thumb|Index|Middle|Ring|Pinky)_/;
  let dots = [], hover = null;
  // --- One uma by herself, see-through around her: the ghosts of the poses either side, and saved poses' pictures ---
  const PAPER = [new THREE.Color(0, 0, 0), new THREE.Color(1, 1, 1)];
  function solo(id, t, camera, w, hgt, dye = null) {
    engine.update(t, { dt: 0 });
    for (const [k, th] of engine.things) { const own = th.group ?? th.holder; if (own && k !== id) own.visible = false; }
    engine.juke.group.visible = engine.notes.group.visible = false;
    const [a, b] = PAPER.map(bare => { const c = new OffscreenCanvas(w, hgt), g = c.getContext("2d", { willReadFrequently: true }); engine.draw({ key: "solo", camera, w, h: hgt, bare }); g.drawImage(canvas, 0, canvas.height - hgt, w, hgt, 0, 0, w, hgt); return g.getImageData(0, 0, w, hgt); });
    const d = a.data, q = b.data;
    for (let i = 0; i < d.length; i += 4) {
      const k = 255 - Math.min(q[i] - d[i], q[i + 1] - d[i + 1], q[i + 2] - d[i + 2]);
      if (dye) for (let c = 0; c < 3; c++) d[i + c] = d[i + c] * 0.45 + dye[c] * 0.55;
      d[i + 3] = k < 6 ? 0 : dye ? k * 0.5 : k;
    }
    const out = document.createElement("canvas");
    out.width = w; out.height = hgt;
    out.getContext("2d").putImageData(a, 0, 0);
    return out;
  }
  // Just her, on another canvas (the window that shows a move before it's kept).
  function alone(target, id, camera, dt, paper) {
    const k = Math.min(1, canvas.width / target.width, canvas.height / target.height), w = Math.max(2, Math.floor(target.width * k)), hgt = Math.max(2, Math.floor(target.height * k));
    engine.update(doc.time, { dt });
    for (const [i, th] of engine.things) if (i !== id) th.hide();
    engine.juke.group.visible = engine.notes.group.visible = false;
    engine.draw({ key: "alone", camera, w, h: hgt, bare: paper });
    engine.copyTo(target, w, hgt);
  }
  // The view as it was, over the canvas while that's drawn on for something else.
  let still = null;
  function hold(on) {
    still?.remove(); still = null;
    if (!on) return wake(3);
    render();
    still = h("canvas", { width: canvas.width, height: canvas.height, style: { position: "absolute", inset: 0, width: "100%", height: "100%", zIndex: 5 } });
    still.getContext("2d").drawImage(canvas, 0, 0);
    root.append(still);
  }
  // Red is the pose before, blue the one after. Only worked out again when those or the view change.
  // Where they'd cover how she stands now they're cut away, so she stays clear. They're slow to work out, so there
  // are none while it plays, and they wait for the playhead to stop.
  // They're flat pictures, so they only show from where they were made (not while the view's being turned). While a
  // joint's dragged the poses stay as they were, and only what's cut away follows her, more roughly.
  const ghosts = { key: "", list: [], whole: [], from: "", show: false, cut: 0, at: 0, time: null, since: 0, due: 0 };
  const eye = () => [...shown.matrixWorld.elements.map(n => Math.round(n * 1e4)), shown.fov, canvas.width, canvas.height].join();
  function cutGhosts(id, k) {
    const c0 = ghosts.whole[0], self = solo(id, doc.time, shown, Math.max(2, Math.round(c0.width * k)), Math.max(2, Math.round(c0.height * k))), r = Math.max(2, c0.height / 160) * (k < 1 ? 1.8 : 1);
    const rim = [[0, 0], ...Array.from({ length: 12 }, (_, i) => [Math.cos(i / 6 * Math.PI) * r, Math.sin(i / 6 * Math.PI) * r])]; // a little wider than she is, or hair that has swung leaves an edge all round
    ghosts.list.forEach((c, i) => { const g = c.getContext("2d"); g.globalCompositeOperation = "copy"; g.drawImage(ghosts.whole[i], 0, 0); g.globalCompositeOperation = "destination-out"; for (const [x, y] of rim) g.drawImage(self, x, y, c.width, c.height); });
    Object.assign(ghosts, { cut: doc.rev, at: performance.now() });
  }
  function layGhosts() {
    ghosts.show = ghosts.from === eye();
    const o = doc.activeUma, clip = posing.on && settings.ghosts && !orbiting && !gizmo.dragging ? posing.clipNow() : null;
    if (!posing.on || !settings.ghosts) { ghosts.key = ""; ghosts.list = []; return false; }
    if (gizmo.dragging && ghosts.show && ghosts.list.length && ghosts.cut !== doc.rev && performance.now() - ghosts.at > 90) {
      cutGhosts(o.id, 0.5);
      engine.update(doc.time, { dt: 0 });
      return true;
    }
    if (!clip) { if (!orbiting && !gizmo.dragging) { ghosts.key = ""; ghosts.list = []; } return false; }
    if (playing() || doc.time !== ghosts.time) {
      Object.assign(ghosts, { key: "", list: [], time: doc.time, since: performance.now() });
      clearTimeout(ghosts.due);
      ghosts.due = setTimeout(() => wake(2), 140);
      return false;
    }
    if (performance.now() - ghosts.since < 120) return false;
    const t = doc.time - clip.start, half = 0.5 / doc.project.settings.fps, before = clip.keys.findLast(k => k.t < t - half), after = clip.keys.find(k => k.t > t + half);
    const key = JSON.stringify([o.id, doc.rev, doc.time, before?.t, after?.t, eye()]);
    if (key === ghosts.key) return false;
    ghosts.key = key;
    const w = Math.max(2, Math.round(canvas.width / 2)), hgt = Math.max(2, Math.round(canvas.height / 2));
    ghosts.whole = [[before, [226, 59, 63]], [after, [51, 114, 216]]].filter(([k]) => k).map(([k, dye]) => solo(o.id, clip.start + k.t, shown, w, hgt, dye));
    ghosts.list = ghosts.whole.map(c => Object.assign(document.createElement("canvas"), { width: c.width, height: c.height }));
    Object.assign(ghosts, { from: eye(), show: true });
    if (ghosts.list.length) cutGhosts(o.id, 1);
    engine.update(doc.time, { dt: 0 });
    return true;
  }
  function portrait(id) {
    const at = engine.pointOf(id, "body"), th = engine.things.get(id), o = doc.get(id);
    if (!at || !th?.group) return null;
    const cam = new THREE.PerspectiveCamera(26, 1, 0.05, 100), k = (th.entry.tall ? 1.95 : 1.3) * now(o, "size"), a = th.group.rotation.y;
    cam.position.set(at.x + Math.sin(a + 0.25) * k * 2.3, at.y + k * 0.12, at.z + Math.cos(a + 0.25) * k * 2.3);
    cam.lookAt(at);
    cam.updateMatrixWorld();
    const side = Math.min(180, canvas.width, canvas.height), c = solo(id, doc.time, cam, side, side);
    engine.update(doc.time, { dt: 0 });
    wake();
    return c.toDataURL("image/webp", 0.85);
  }
  function layHandles() {
    const g = overlay.getContext("2d"), w = canvas.clientWidth, hgt = canvas.clientHeight, ratio = Math.min(devicePixelRatio, 2);
    if (overlay.width !== Math.round(w * ratio) || overlay.height !== Math.round(hgt * ratio)) { overlay.width = Math.round(w * ratio); overlay.height = Math.round(hgt * ratio); overlay.style.cssText = canvas.style.cssText; }
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, hgt);
    dots = [];
    const flat = !posing.on && camObject() ? [...doc.sel.ids].map(doc.get).filter(o => isOverlay(o) && !o.hidden) : [];
    overlay.hidden = !posing.on && !flat.length && !walk;
    if (walk) { // the path being drawn
      const o = doc.get(walk.id), from = o && now(o, "position"), line = (walk.down ? walk.pts : walk.at ? [walk.at] : []).map(p => px2(p, { width: w, height: hgt })).filter(Boolean), a = from && px2(from, { width: w, height: hgt });
      if (a && line.length) {
        g.lineCap = g.lineJoin = "round";
        for (const [c, n] of [["rgba(255,255,255,.95)", 7], [lineOf(o.plate), 3.5]]) { g.strokeStyle = c; g.lineWidth = n; g.setLineDash(walk.down ? [] : [1, 9]); g.beginPath(); g.moveTo(...a); for (const p of line) g.lineTo(...p); g.stroke(); }
        g.setLineDash([]);
        const z = line.at(-1); g.beginPath(); g.arc(z[0], z[1], 6, 0, 7); g.fillStyle = lineOf(o.plate); g.fill(); g.lineWidth = 2.5; g.strokeStyle = "#fff"; g.stroke();
      }
    }
    if (flat.length) for (const o of flat) { // a frame round selected text and pictures, with a corner to resize by
      const b = engine.post.boundsOf(o.id), k = hgt / 2;
      if (!b) continue;
      g.save();
      g.translate(w / 2 + b.x * k, hgt / 2 - b.y * k); g.rotate(-b.a);
      g.strokeStyle = "rgba(20,14,24,.7)"; g.lineWidth = 3; g.strokeRect(-b.w * k / 2, -b.h * k / 2, b.w * k, b.h * k);
      g.strokeStyle = "#fff"; g.lineWidth = 1.5; g.strokeRect(-b.w * k / 2, -b.h * k / 2, b.w * k, b.h * k);
      g.fillStyle = "#fff"; g.fillRect(b.w * k / 2 - 5, b.h * k / 2 - 5, 10, 10); g.strokeStyle = "rgba(20,14,24,.8)"; g.lineWidth = 1; g.strokeRect(b.w * k / 2 - 5, b.h * k / 2 - 5, 10, 10);
      g.restore();
    }
    if (!posing.on) return;
    if (ghosts.show) for (const c of ghosts.list) g.drawImage(c, 0, 0, w, hgt);
    const rig = posing.rigNow(), at = new Map();
    const side = FINGERS.test(posing.bone ?? "") || /^Wrist/.test(posing.bone ?? "") ? posing.bone.slice(-2) : null; // the hand being worked on
    for (const name of posing.bones()) {
      if (FINGERS.test(name) && !(settings.fingers === true || side && name.endsWith(side))) continue;
      v1.setFromMatrixPosition(rig.nodes.get(name).matrixWorld).project(shown);
      if (v1.z < 1) at.set(name, [(v1.x + 1) / 2 * w, (1 - v1.y) / 2 * hgt]);
    }
    g.lineWidth = 1.5;
    g.strokeStyle = "rgba(255,255,255,.55)";
    g.shadowColor = "rgba(0,0,0,.6)"; g.shadowBlur = 2;
    for (const [name, p] of at) { let up = rig.nodes.get(name).parent; while (up && !at.has(up.name)) up = up.parent; if (up) { const q = at.get(up.name); g.beginPath(); g.moveTo(...p); g.lineTo(...q); g.stroke(); } }
    const accent = getComputedStyle(root).getPropertyValue("--accent").trim() || "#e0559a", keyed = posing.keyNow()?.bones ?? {};
    for (const [name, [x, y]] of at) {
      const on = name === posing.bone, fine = FINGERS.test(name), r = on ? 7 : name === hover ? 6.5 : fine ? 3 : 5;
      g.beginPath();
      if (posing.canMove(name)) g.roundRect(x - r, y - r, r * 2, r * 2, 2); else g.arc(x, y, r, 0, 7);
      g.fillStyle = on ? accent : name === hover ? "#ffffff" : keyed[name] ? "#ffe9f3" : "rgba(255,255,255,.75)";
      g.fill();
      g.strokeStyle = on ? "#fff" : "rgba(40,30,45,.8)";
      g.stroke();
      dots.push({ name, x, y, r: fine ? 7 : 12 });
    }
    if (hover && at.has(hover)) { const [x, y] = at.get(hover), text = boneLabel(hover); g.font = "600 12px system-ui, sans-serif"; const tw = g.measureText(text).width; g.shadowBlur = 0; g.fillStyle = "rgba(30,26,36,.92)"; g.beginPath(); g.roundRect(x + 12, y - 11, tw + 14, 22, 5); g.fill(); g.fillStyle = "#fff"; g.textBaseline = "middle"; g.fillText(text, x + 19, y + 0.5); }
  }
  const handleAt = e => { const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return dots.map(d => ({ ...d, d: Math.hypot(d.x - x, d.y - y) })).filter(d => d.d < d.r).sort((a, b) => a.d - b.d)[0]?.name ?? null; };
  canvas.addEventListener("pointermove", e => { if (!posing.on || e.buttons) return; const was = hover; hover = handleAt(e); if (was !== hover) { canvas.style.cursor = hover ? "pointer" : ""; wake(2); } });
  // A press on a joint picks it rather than turning the view.
  addEventListener("pointerdown", e => { if (e.target === canvas && e.button === 0) controls.enabled = !(walk || (posing.on ? handleAt(e) : overlayAt(e) || pathAt(e))); }, true);
  addEventListener("pointerup", () => { controls.enabled = true; });

  // --- Size and pixels ---
  const ratioOf = () => doc.project ? doc.project.settings.width / doc.project.settings.height : 16 / 9;
  function resize() {
    const r = pane.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return;
    let w = r.width, hgt = r.height;
    const bar = camObject() ? (root.querySelector("#viewbar")?.offsetHeight ?? 0) + 4 : 0;
    canvas.classList.toggle("framed", !!camObject());
    if (camObject()) { const a = ratioOf(), pad = 16; w = Math.min(r.width - pad, (r.height - pad - bar) * a); hgt = w / a; } // through a camera, just what it films, clear of the tools
    w = Math.max(8, Math.floor(w)); hgt = Math.max(8, Math.floor(hgt));
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2) * settings.quality);
    renderer.setSize(w, hgt, false);
    Object.assign(canvas.style, { width: `${w}px`, height: `${hgt}px`, left: `${Math.floor((r.width - w) / 2)}px`, top: `${Math.floor((r.height + bar - hgt) / 2)}px` });
    Object.assign(frameLines.style, { width: canvas.style.width, height: canvas.style.height, left: canvas.style.left, top: canvas.style.top });
    overlay.width = 0;
    orbitCam.aspect = w / hgt;
    orbitCam.updateProjectionMatrix();
    wake();
  }
  new ResizeObserver(resize).observe(pane);

  // --- Monitors ---
  // place: "dock" (beside the main view), "float" (over it) or "window".
  const monitors = [];
  function addMonitor(v = "live", place = "float", at = null) {
    const screen = h("canvas"), m = { id: uid("v"), view: v, place, screen, win: null };
    const name = h("button.mon-name", { type: "button", title: "Choose view", onclick: e => menu(viewItems(m.view, x => { m.view = x; label(); wake(); }), { anchor: e.currentTarget }) });
    const label = m.label = () => { name.replaceChildren(icon("camera", 12), h("span", viewName(m.view)), icon("down", 11)); if (m.win) m.win.document.title = `${viewName(m.view)}, Umadle Studio`; };
    m.el = h(`div.monitor.${place}`, h("div.mon-bar", name, h("span.grow"),
      iconButton("select", "Swap with main view", () => { const was = view; setView(m.view); m.view = SIDES[was] || was === "free" || was === "live" || doc.get(was) ? was : "live"; label(); }),
      iconButton("popout", "Open in a new window", () => popOut(m)), iconButton("close", "Close", () => removeMonitor(m))), screen);
    label();
    if (place === "dock") grid.append(m.el);
    else {
      root.append(m.el);
      Object.assign(m.el.style, at ?? { right: "14px", bottom: "14px" });
      m.el.querySelector(".mon-bar").addEventListener("pointerdown", e => {
        if (e.target.closest("button")) return;
        const b = root.getBoundingClientRect(), r = m.el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const move = ev => Object.assign(m.el.style, { right: "auto", bottom: "auto", left: `${clamp(ev.clientX - b.left - dx, 0, b.width - 80)}px`, top: `${clamp(ev.clientY - b.top - dy, 0, b.height - 40)}px` });
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", () => el.removeEventListener("pointermove", move), { once: true });
      });
      new ResizeObserver(() => wake(3)).observe(m.el);
    }
    monitors.push(m);
    layout();
    return m;
  }
  function removeMonitor(m) { m.win?.close(); m.el.remove(); monitors.splice(monitors.indexOf(m), 1); layout(); }
  function popOut(m) {
    const w = window.open("", `studio-${m.id}`, `popup,width=960,height=${Math.round(960 / ratioOf())}`);
    if (!w) return void toast("The browser blocked the window. Allow pop-ups for this page and try again.", { tone: "bad" });
    w.document.title = `${viewName(m.view)}, Umadle Studio`;
    w.document.body.style.cssText = "margin:0;background:#17151a;display:grid;place-items:center;height:100vh;overflow:hidden";
    const screen = w.document.createElement("canvas");
    w.document.body.replaceChildren(screen);
    m.win = w; m.screen = screen; m.place = "window";
    m.el.remove();
    w.addEventListener("pagehide", () => { if (monitors.includes(m)) { monitors.splice(monitors.indexOf(m), 1); layout(); } });
    w.addEventListener("resize", () => wake(3));
    layout();
  }
  addEventListener("pagehide", () => { for (const m of monitors) m.win?.close(); });
  function layout() {
    const docked = monitors.filter(m => m.place === "dock").length;
    grid.dataset.count = docked + 1;
    pane.classList.toggle("alone", !docked);
    resize();
  }
  // "single", "split" or "quad": how many views share the middle.
  function setLayout(kind) {
    for (const m of monitors.filter(m => m.place === "dock")) { m.el.remove(); monitors.splice(monitors.indexOf(m), 1); }
    const cams = doc.project.objects.filter(o => o.type === "camera").map(o => o.id);
    const want = kind === "split" ? ["live"] : kind === "quad" ? ["live", cams[1] ?? "front", cams[2] ?? "top"] : [];
    for (const v of want) addMonitor(v, "dock");
    layout();
    return kind;
  }
  const viewItems = (current, run) => [
    ...FIXED_VIEWS.map(([v, label]) => ({ label, checked: current === v, run: () => run(v) })), "-",
    ...doc.project.objects.filter(o => o.type === "camera").map(o => ({ label: o.name, checked: current === o.id, run: () => run(o.id) })), "-",
    ...Object.entries(SIDES).map(([v, [label]]) => ({ label, checked: current === v, run: () => run(v) })),
  ];

  // --- Drawing ---
  const sideCam = new THREE.PerspectiveCamera(12, 1, 0.1, 900);
  function drawView(v, key, w, hgt, main) {
    if (SIDES[v]) {
      const p = SIDES[v][1], c = doc.activeUma ? now(doc.activeUma, "position") : [0, 0, 0];
      sideCam.position.set(c[0] + p[0], p[1], c[2] + p[2]); sideCam.up.set(0, 1, 0); sideCam.lookAt(c[0], v === "top" ? 0 : 0.6, c[2]);
      sideCam.aspect = w / hgt; sideCam.updateProjectionMatrix(); sideCam.updateMatrixWorld();
      return engine.draw({ key, camera: sideCam, w, h: hgt, helpers: true });
    }
    const o = v === "free" ? null : v === "live" ? engine.liveCamera(doc.time) : doc.get(v);
    if (!o) { const c = main || view === "free" ? orbitCam : freeCam; if (!main) { c.aspect = w / hgt; c.updateProjectionMatrix(); } c.updateMatrixWorld(); return engine.draw({ key, camera: c, w, h: hgt, helpers: true }); }
    const state = main && orbiting ? engine.cameraState(o, true) : v === "live" ? engine.now.live : engine.cameraState(o);
    return engine.draw({ key, state, w, h: hgt, finished: true, helpers: main && (posing.on || (view !== "live" && !!toolFor(target()))) });
  }
  let tick = 0;
  function render() {
    tick++;
    // Monitors first: each is drawn in the canvas's corner, then copied out before the main view covers it.
    const quick = monitors.length > 1 && tick % 2;
    for (const m of [...monitors]) {
      if (m.win?.closed) { monitors.splice(monitors.indexOf(m), 1); layout(); continue; }
      if (quick && monitors.indexOf(m) % 2) continue; // several take turns
      const box = m.win ? { w: m.win.innerWidth, h: m.win.innerHeight } : { w: m.el.clientWidth, h: m.el.clientHeight - m.el.firstChild.offsetHeight };
      if (box.w < 20 || box.h < 20 || document.hidden) continue;
      const free = !camObject(m.view), a = free ? box.w / box.h : ratioOf(), cssW = Math.min(box.w, box.h * a), cssH = cssW / a, k = Math.min(m.win?.devicePixelRatio ?? devicePixelRatio, 2) * Math.min(1, settings.quality);
      const fit = Math.min(1, canvas.width / (cssW * k), canvas.height / (cssH * k)), w = Math.max(2, Math.round(cssW * k * fit)), hgt = Math.max(2, Math.round(cssH * k * fit));
      if (m.screen.width !== w || m.screen.height !== hgt) { m.screen.width = w; m.screen.height = hgt; }
      Object.assign(m.screen.style, { width: `${cssW}px`, height: `${cssH}px` });
      floor.visible = settings.grid && !engine.stageOn;
      const root2 = gizmo.controls.getHelper(), was = root2.visible;
      root2.visible = false;
      drawView(m.view, m.id, w, hgt, false);
      root2.visible = was;
      engine.copyTo(m.screen, w, hgt);
    }
    syncOrbit();
    if (view === "free") { orbitCam.aspect = canvas.width / canvas.height; orbitCam.fov = 35; orbitCam.updateProjectionMatrix(); }
    const o = camObject();
    if (o) { shown = mainCam; engine.aim(mainCam, orbiting ? engine.cameraState(o, true) : engine.cameraState(o), canvas.width / canvas.height); } else if (SIDES[view]) shown = sideCam; else { orbitCam.updateMatrixWorld(); shown = orbitCam; }
    syncIcons();
    syncGizmo();
    if (layGhosts()) syncIcons();
    for (const it of icons.values()) if (view !== "free" && it.root.visible) it.root.visible = !!it.path?.visible && !!SIDES[view];
    if (view !== "free") floor.visible = !!SIDES[view];
    shown = drawView(view, "main", canvas.width, canvas.height, true) ?? shown;
    layHandles();
  }
  const mainCam = new THREE.PerspectiveCamera();

  // The view turned to look at something, close enough to fill it.
  function frame(id = null) {
    if (camObject()) return void toast("Switch to Free view to frame objects.", { ms: 2000 });
    if (SIDES[view]) setView("free");
    const ids = id ? [id] : doc.sel.ids.size ? [...doc.sel.ids] : doc.project.objects.filter(o => o.type === "uma").map(o => o.id), box = new THREE.Box3();
    for (const x of ids) { const o = doc.get(x), p = engine.pointOf(x, "body"); if (p && (o.type === "video" || o.type === "piece" || o.type === "set")) { const th = engine.things.get(x), k = now(o, "size"), r = Math.max(0.2, o.type !== "video" ? (th?.half ? Math.max(...th.half.toArray()) : 0.6) * k : k * Math.max(1, th?.wide ?? 1.8) / 2); box.expandByPoint(v1.copy(p).addScalar(r * 0.8)); box.expandByPoint(v1.copy(p).addScalar(-r * 0.8)); } else if (p) { const r = o.type === "uma" ? (engine.things.get(x)?.entry?.tall ? 0.95 : 0.62) * now(o, "size") : 0.35; box.expandByPoint(v1.copy(p).add(v2.set(r * 0.6, r, r * 0.6))); box.expandByPoint(v1.copy(p).sub(v2)); } }
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), span = box.getSize(v2), size = Math.max(span.y, span.x / orbitCam.aspect, span.z / orbitCam.aspect) * 0.58, dir = orbitCam.position.clone().sub(controls.target).normalize();
    controls.target.copy(c);
    orbitCam.position.copy(c).addScaledVector(dir, Math.max(0.6, size / Math.tan(17.5 * DEG)));
    controls.update();
    wake();
  }
  function homeView() { setView("free"); orbitCam.position.fromArray(HOME.position); controls.target.fromArray(HOME.target); controls.update(); wake(); }

  // Where a thing dropped on the picture goes: the floor (or a stage's surface) under the pointer.
  function floorAt(e) {
    ray.setFromCamera(ndc(e), shown);
    const p = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (!p || p.distanceTo(shown.position) > 60) return [0, 0, 0];
    return [round(p.x, 100), round(engine.groundAt(p.x, p.z, 0.6), 1000), round(p.z, 100)];
  }
  // This view as a camera's place, for "New camera from this view".
  function asCamera() { const c = shown === orbitCam || camObject() ? { position: orbitCam.position.toArray(), target: controls.target.toArray() } : { position: [...defMap.camera.position.def], target: [...defMap.camera.target.def] }; return { position: c.position.map(n => round(n)), target: c.target.map(n => round(n)), fov: camObject() ? now(camObject(), "fov") : 35, ...(camObject() && now(camObject(), "roll") ? { roll: now(camObject(), "roll") } : {}) }; }
  const api = {
    render, launch, resize, setView, setLayout, addMonitor, portrait, alone, hold, frame, homeView, floorAt, asCamera, viewItems, viewName, wake, pick, hud,
    get camera() { return shown; }, get view() { return view; }, get dots() { return dots; }, get ghosts() { return ghosts; }, get tool() { return tool; }, set tool(t) { tool = t; doc.emit("tool"); wake(); }, get dirty() { return dirty > 0; }, spend() { if (dirty > 0) dirty--; }, get busy() { return orbiting || gizmo.dragging || !!slide || !!bend || !!walk; }, drawWalk, endWalk, get walking() { return !!walk; }, startTether, endTether, tetherTo, get tether() { return tether; }, chooseScenery, endScenery, get choosing() { return !!choosing; }, sceneryAt, get monitors() { return monitors; },
    set guides(on) { frameLines.hidden = !on; setSetting("frameGuides", on); }, relabel() { for (const m of monitors) m.label(); },
  };
  frameLines.hidden = !settings.frameGuides;
  doc.on("open", () => { for (const [, it] of icons) H.remove(it.root); icons.clear(); view = "free"; homeView(); });
  doc.on("change", () => { if (view !== "free" && view !== "live" && !SIDES[view] && !doc.get(view)) setView("free"); wake(); });
  for (const name of ["select", "time", "pose"]) doc.on(name, () => wake());
  return api;
}
