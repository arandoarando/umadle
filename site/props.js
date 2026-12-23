// Free mode props: game props (tools/props_lib.py -> props/lib/<id>.glb, thumbs/props/<id>.webp)
// the player places on the stage. "+ Add prop" (Customise > Uma > Props, or the uma menu) opens
// #prop-catalog: categories with image previews. A placed prop is tapped to select it (#prop-menu),
// and dragged while selected to slide it over the floor. The card's Move, Rotate and Scale tools
// (or G, R, S) put a Blender-style gizmo on it (gizmo.js): arrows, rings, or per-axis scale
// handles with an even-scale cube in the middle. The tool stays on it after the card closes.
//
// The props are plain objects in the scene, so videos, GIFs and photos film them where they stand
// (the gizmo and ring hide while filming). Their state is a list of rows,
// [id, x, y, z, yaw°, tilt°, roll°, size, sx?, sy?, sz?]: size times the prop's default scale, then
// an optional stretch along the prop's own axes (left off when it's 1, 1, 1). They're kept in
// localStorage (uma-props) in Free mode and carried by scene presets, the last-scene snapshot and
// share links (index.html: buildSceneSnapshot, freeShareParams "o").
import * as THREE from "three";
import { propTemplate, PROP_DIR } from "./prop-model.js?v=8dd6d87e";
import { keyOf } from "./keys.js?v=887c564c";
import { createGizmo, facingSwitches } from "./gizmo.js?v=f00f2ca0";
import { menuPin, bindSections } from "./menu-pin.js?v=eda9af6e";
import { makeSelectionRing, AXIS_TITLES } from "./uma-menu.js?v=d31cdf75";
import { createAxisFields, splitStretch } from "./axis-fields.js?v=3ee08c3a";

export const PROPS_KEY = "uma-props";
export const MAX_PROPS = 60;
const DEG = Math.PI / 180;
const TAP_MAX_PX = 6;
const GUTTER = 16;
const LIMITS = { xz: 40, yMin: -2, yMax: 12, sizeMin: 0.05, sizeMax: 20, stretchMin: 0.1, stretchMax: 10, held: 1.5 };
// Small props (not furniture, at most HOLD_SIZE across) can go in an uma's hand: dragged onto her,
// a prop takes the free hand nearest the pointer (one per hand). Held, its x/y/z/yaw/tilt/roll are
// an offset from the game's own Hand_Attach bone, and its size follows hers (the bone's world scale
// is 1 on a mini or tall uma at size 1, so it's her size, stretch and pop-in as they are).
const HOLD_SIZE = 0.5, HANDS = ["Hand_Attach_L", "Hand_Attach_R"];
const r3 = n => Math.round(n * 1000) / 1000;
const wrapDeg = d => THREE.MathUtils.euclideanModulo(d + 180, 360) - 180;

// A soft round shadow under each prop, like the umas' (multiplied onto whatever is below).
function shadowTexture() {
  const size = 128, c = Object.assign(document.createElement("canvas"), { width: size, height: size });
  const g = c.getContext("2d"), mid = size / 2;
  const grad = g.createRadialGradient(mid, mid, 0, mid, mid, mid);
  grad.addColorStop(0, "rgba(0,0,0,0.34)");
  grad.addColorStop(0.55, "rgba(0,0,0,0.2)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createProps(app) {
  const t = app.t ?? (s => s);
  const group = new THREE.Group();
  group.name = "placed-props";
  app.scene.add(group);
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, toneMapped: false });
  const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const ring = makeSelectionRing();
  ring.renderOrder = 3;
  app.scene.add(ring);

  // The game's props (props/lib/index.json), then any the player imported (app.userProps, free mode: an
  // "Imported" tab first, with their own previews and meshes).
  let catalog = null, catalogLoad = null;
  const IMPORTED = { id: "imported", name: "Imported" };
  const loadCatalog = () => catalogLoad ??= Promise.all([
    fetch(PROP_DIR + "index.json", { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error(`props index: ${r.status}`); return r.json(); }),
    app.userProps?.list().catch(() => []) ?? [],
  ]).then(([data, mine]) => {
      catalog = { categories: data.categories ?? [], props: data.props ?? [], byId: new Map() };
      for (const p of catalog.props) catalog.byId.set(p.id, p);
      for (const p of mine) addEntry(p);
      return catalog;
    })
    .catch(err => { catalogLoad = null; throw err; });
  function addEntry(p) {
    if (!catalog.categories.includes(IMPORTED)) catalog.categories.unshift(IMPORTED);
    const was = catalog.byId.get(p.id); // the same file brought in again (maybe under a new name)
    if (was) catalog.props.splice(catalog.props.indexOf(was), 1, p);
    else catalog.props.push(p);
    catalog.byId.set(p.id, p);
  }
  function dropEntry(p) {
    catalog.byId.delete(p.id);
    const at = catalog.props.indexOf(p);
    if (at >= 0) catalog.props.splice(at, 1);
    const tab = catalog.categories.indexOf(IMPORTED);
    if (!catalog.props.some(e => e.user) && tab >= 0) catalog.categories.splice(tab, 1);
  }
  const thumbOf = (id, entry = catalog?.byId.get(id)) => entry?.thumb ?? `thumbs/props/${encodeURIComponent(id)}.webp`;

  const items = []; // { uid, id, x, y, z, yaw, tilt, roll, size, sx, sy, sz, holder, model, shadow }
  let nextUid = 1, selected = null, suppressed = false, generation = 0;

  // --- Placing and posing --------------------------------------------------------------------
  function entryOf(item) { return catalog?.byId.get(item.id); }
  function applyItem(item) {
    const h = item.holder;
    if (!h) return;
    const entry = entryOf(item);
    const scale = (entry?.scale ?? 1) * item.size;
    h.position.set(item.x, item.y, item.z);
    h.rotation.set(0, item.yaw * DEG, 0);
    item.model.rotation.set(item.tilt * DEG, 0, item.roll * DEG, "XZY");
    item.model.scale.set(scale * (item.sx ?? 1), scale * (item.sy ?? 1), scale * (item.sz ?? 1));
    const [sx = 0.3, , sz = 0.3] = entry?.size ?? [];
    // The shadow lies flat under the prop's middle: its footprint, a little bigger.
    item.shadow.scale.set(Math.max(sx * scale * (item.sx ?? 1) * 1.15, 0.06), 1, Math.max(sz * scale * (item.sz ?? 1) * 1.15, 0.06));
    item.shadow.visible = !item.hold && Math.abs(item.tilt) < 60 && Math.abs(item.roll) < 60;
    h.matrixAutoUpdate = !item.hold;
    if (item.hold) followHand(item);
    else h.visible = true;
  }

  // --- Holding ---------------------------------------------------------------------------------
  const holdable = item => {
    const entry = entryOf(item);
    return !!entry && entry.category !== "furniture" && Math.max(...(entry.size ?? [1])) * (entry.scale ?? 1) <= HOLD_SIZE;
  };
  const bones = new WeakMap(); // uma stage group -> its two Hand_Attach bones
  function handBone(slot, hand) {
    const m = app.umaModel?.(slot);
    if (!m) return null;
    let pair = bones.get(m);
    if (!pair) bones.set(m, pair = HANDS.map(name => m.getObjectByName(name) ?? null));
    return pair[hand];
  }
  const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();
  // The hand's frame (its place and turn, scaled by her size), or null when she's not on stage.
  function handFrame(hold, out = new THREE.Matrix4()) {
    const bone = hold && handBone(hold.slot, hold.hand);
    if (!bone) return null;
    let root = bone;
    while (root.parent) root = root.parent;
    if (root !== app.scene) return null;
    bone.updateWorldMatrix(true, false);
    bone.matrixWorld.decompose(_p, _q, _s);
    return out.compose(_p, _q, _s.setScalar((_s.x + _s.y + _s.z) / 3));
  }
  const _f = new THREE.Matrix4(), _local = new THREE.Matrix4();
  function followHand(item) {
    const h = item.holder, frame = handFrame(item.hold, _f);
    h.visible = !!frame;
    if (!frame) return;
    _local.compose(_p.set(item.x, item.y, item.z), _q.setFromEuler(new THREE.Euler(0, item.yaw * DEG, 0)), _s.set(1, 1, 1));
    h.matrix.multiplyMatrices(frame, _local);
    h.matrixWorldNeedsUpdate = true;
  }
  // Each frame (and each frame of a video, from the page's poseStage): held props follow the hands.
  function followHands() {
    for (const item of items) if (item.hold && item.holder) followHand(item);
  }
  const handTaken = (slot, hand, except) => items.some(o => o !== except && o.hold?.slot === slot && o.hold.hand === hand);
  // The free hand of uma `slot` nearest the pointer (or null if both are full).
  function freeHand(slot, e, item) {
    let best = null;
    const r = app.renderer.domElement.getBoundingClientRect();
    for (const hand of [0, 1]) {
      if (handTaken(slot, hand, item)) continue;
      const bone = handBone(slot, hand);
      if (!bone) continue;
      const v = bone.getWorldPosition(new THREE.Vector3()).project(app.camera);
      const d = Math.hypot(r.left + (v.x + 1) / 2 * r.width - e.clientX, r.top + (1 - v.y) / 2 * r.height - e.clientY);
      if (!best || d < best.d) best = { hand, d };
    }
    return best?.hand ?? null;
  }
  function giveTo(item, slot, hand) {
    // The bone's +Z points out of the fist (the thumb side, both hands): the prop stands up along
    // it, its base a little way into her grip, so a stick or handle sits in her hand.
    const entry = entryOf(item), h = (entry?.size?.[1] ?? 0.2) * (entry?.scale ?? 1) * item.size * (item.sy ?? 1);
    item.hold = { slot, hand };
    Object.assign(item, { x: 0, y: 0, z: r3(-0.3 * h), yaw: 0, tilt: 90, roll: 0 });
    applyItem(item);
    app.playPop?.();
    changed();
    syncHold();
  }
  // Back on the floor: where it is now (in front of her for Let go), standing up, facing the same way.
  function letGo(item, { inFront = false } = {}) {
    if (!item.hold) return;
    const frame = handFrame(item.hold, _f);
    const at = new THREE.Vector3(), turn = new THREE.Quaternion();
    if (frame) item.holder.matrix.decompose(at, turn, _s);
    if (inFront || !frame) {
      const m = app.umaModel?.(item.hold.slot);
      if (m) {
        const facing = new THREE.Vector3(0, 0, 1).applyQuaternion(m.children[0]?.getWorldQuaternion(new THREE.Quaternion()) ?? new THREE.Quaternion());
        facing.y = 0;
        facing.normalize();
        at.set(m.position.x, 0, m.position.z).addScaledVector(facing, 0.3 * (app.umaSize?.(item.hold.slot) ?? 1));
      }
    }
    const yaw = new THREE.Euler().setFromQuaternion(turn, "YXZ").y / DEG;
    item.hold = null;
    Object.assign(item, { x: THREE.MathUtils.clamp(at.x, -LIMITS.xz, LIMITS.xz), z: THREE.MathUtils.clamp(at.z, -LIMITS.xz, LIMITS.xz),
                          y: app.surfaceHeight?.(at.x, at.z) ?? 0, yaw: wrapDeg(yaw), tilt: 0, roll: 0 });
    applyItem(item);
    changed();
    syncHold();
  }
  // An uma left the stage: what she held goes down where it is; the umas after her moved up a slot.
  function umaRemoved(slot) {
    for (const item of items) {
      if (item.hold?.slot === slot) letGo(item);
      else if (item.hold?.slot > slot) item.hold.slot--;
    }
    changed();
  }
  async function spawn(item) {
    const gen = generation;
    const holder = new THREE.Group();
    holder.userData.propUid = item.uid;
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.position.y = 0.004;
    shadow.renderOrder = 1;
    holder.add(shadow);
    item.holder = holder;
    item.shadow = shadow;
    item.model = new THREE.Group();
    holder.add(item.model);
    group.add(holder);
    applyItem(item);
    await loadModel(item, gen);
  }
  // Fills item.model with its prop's mesh (a newer load or a replace supersedes an older one).
  async function loadModel(item, gen = generation) {
    const id = item.id, token = item.loadToken = {};
    try {
      const template = entryOf(item)?.user ? await app.userProps.template(id) : await propTemplate(app.loader, id);
      if (gen !== generation || !items.includes(item) || item.loadToken !== token) return;
      item.model.clear();
      const obj = template.clone();
      obj.traverse(o => { if (o.isMesh) o.userData.propUid = item.uid; });
      item.model.add(obj);
      applyItem(item);
    } catch (err) {
      console.warn(`Prop ${id} didn't load`, err);
    }
  }
  // Swaps a placed prop for another, keeping where it stands, its turn, tilt, roll and size.
  async function replaceItem(item, id) {
    if (!items.includes(item) || !catalog.byId.has(id)) return;
    if (id !== item.id) {
      item.id = id;
      if (item.hold && !holdable(item)) letGo(item, { inFront: true });
      applyItem(item);
      loadModel(item);
      app.playPop?.();
      changed();
    }
    open(item);
  }
  function removeItem(item) {
    const i = items.indexOf(item);
    if (i < 0) return;
    items.splice(i, 1);
    item.holder?.removeFromParent();
    if (selected === item) close();
    if (target === item) dropTool();
  }
  function cleanRow(row) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || !catalog.byId.has(row[0])) return null;
    const n = (v, d = 0) => Number.isFinite(v) ? v : d;
    const clamp = THREE.MathUtils.clamp;
    return {
      id: row[0],
      x: clamp(n(row[1]), -LIMITS.xz, LIMITS.xz), y: clamp(n(row[2]), LIMITS.yMin, LIMITS.yMax), z: clamp(n(row[3]), -LIMITS.xz, LIMITS.xz),
      yaw: wrapDeg(n(row[4])), tilt: wrapDeg(n(row[5])), roll: wrapDeg(n(row[6])),
      size: clamp(n(row[7], 1), LIMITS.sizeMin, LIMITS.sizeMax),
      sx: clamp(n(row[8], 1), LIMITS.stretchMin, LIMITS.stretchMax),
      sy: clamp(n(row[9], 1), LIMITS.stretchMin, LIMITS.stretchMax),
      sz: clamp(n(row[10], 1), LIMITS.stretchMin, LIMITS.stretchMax),
      hold: Number.isInteger(row[11]) && row[11] >= 0 && row[11] < 200 ? { slot: row[11] >> 1, hand: row[11] & 1 } : null,
    };
  }
  const stretched = p => [p.sx, p.sy, p.sz].some(v => Math.abs((v ?? 1) - 1) > 1e-3);
  const rowOf = p => {
    const row = [p.id, r3(p.x), r3(p.y), r3(p.z), Math.round(p.yaw), Math.round(p.tilt), Math.round(p.roll), r3(p.size)];
    if (stretched(p) || p.hold) row.push(r3(p.sx ?? 1), r3(p.sy ?? 1), r3(p.sz ?? 1));
    if (p.hold) row.push(p.hold.slot * 2 + p.hold.hand);
    return row;
  };

  let saveTimer = 0;
  function changed() {
    syncControls();
    if (!app.persist()) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 250);
  }
  function save() {
    clearTimeout(saveTimer);
    if (!app.persist()) return;
    app.store(PROPS_KEY, JSON.stringify(items.map(rowOf)));
  }

  // Replaces every prop with `rows` (scene presets, share links, the saved list).
  async function importRows(rows, { persist = false } = {}) {
    const gen = ++generation;
    close();
    if (target) dropTool(); // its prop's going
    for (const item of items.splice(0)) item.holder?.removeFromParent();
    syncControls();
    if (!Array.isArray(rows) || !rows.length) {
      if (persist) save();
      return;
    }
    try { await loadCatalog(); } catch { return; }
    if (gen !== generation) return;
    for (const row of rows.slice(0, MAX_PROPS)) {
      const p = cleanRow(row);
      if (!p) continue;
      const item = { uid: nextUid++, ...p };
      items.push(item);
      spawn(item);
    }
    syncControls();
    if (persist) save();
  }
  function restore() {
    let rows = null;
    try { rows = JSON.parse(app.stored(PROPS_KEY) ?? "null"); } catch {}
    if (Array.isArray(rows) && rows.length) return importRows(rows);
    return Promise.resolve();
  }

  // Where a new prop goes: the floor under the middle of the view, a little to one side if
  // something's already there.
  function dropSpot() {
    // The floor at the lower right of the view, if that's near the lead uma; else beside her.
    const lead = app.leadSpot?.() ?? { x: 0, z: 0 };
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(0.3, -0.5), app.camera);
    const at = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    const spot = at && Math.hypot(at.x - lead.x, at.z - lead.z) < 1.6 ? at : new THREE.Vector3(lead.x + 0.55, 0, lead.z + 0.2);
    for (let k = 0; k < 8 && items.some(p => Math.hypot(p.x - spot.x, p.z - spot.z) < 0.12); k++) spot.x += 0.18;
    return { x: spot.x, z: spot.z, y: app.surfaceHeight?.(spot.x, spot.z) ?? 0 };
  }
  async function add(id, from = null, keep = {}) {
    if (app.isBusy?.()) return null; // not while a video's filming (the catalog may have been open)
    await loadCatalog();
    if (!catalog.byId.has(id)) return null;
    if (items.length >= MAX_PROPS) {
      app.say?.(t(`Up to ${MAX_PROPS} props at once`));
      return null;
    }
    // Face the camera, as the umas do.
    const spot = from ?? dropSpot();
    const toCam = new THREE.Vector3().subVectors(app.camera.position, new THREE.Vector3(spot.x, 0, spot.z));
    const yaw = from?.yaw ?? Math.round(Math.atan2(toCam.x, toCam.z) / DEG);
    const item = { uid: nextUid++, id, x: spot.x, y: spot.y ?? 0, z: spot.z, yaw: wrapDeg(yaw),
                   tilt: from?.tilt ?? 0, roll: from?.roll ?? 0, size: from?.size ?? 1,
                   sx: from?.sx ?? 1, sy: from?.sy ?? 1, sz: from?.sz ?? 1, hold: null, ...keep };
    items.push(item);
    spawn(item);
    open(item);
    app.playPop?.();
    changed();
    return item;
  }

  // --- Picking -------------------------------------------------------------------------------
  const raycaster = new THREE.Raycaster();
  const pointerAt = e => {
    const r = app.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  };
  function pick(e) {
    if (!items.length || !group.visible) return null;
    raycaster.setFromCamera(pointerAt(e), app.camera);
    const hit = raycaster.intersectObject(group, true).find(h => h.object.visible && h.object.userData.propUid);
    return hit ? { item: items.find(p => p.uid === hit.object.userData.propUid), distance: hit.distance } : null;
  }
  const editable = () => app.editable() && !suppressed;

  // Called by uma-menu.js on a stage tap before it looks for an uma: a prop in front of any uma
  // takes the tap (selects it). One in a hand wins against the fingers wrapped round it.
  const HELD_SLACK = 0.25;
  function tapAt(e, umaDistance = Infinity) {
    if (!editable()) return false;
    const hit = pick(e);
    if (!hit?.item || hit.distance > umaDistance + (hit.item.hold ? HELD_SLACK : 0)) {
      if (selected) close();
      return false;
    }
    open(hit.item);
    return true;
  }

  // --- The gizmo (Move, Rotate, Scale) -------------------------------------------------------
  // It moves a stand-in object; each change is read back into the prop's fields. The stand-in's
  // rotation is the prop's whole turn (yaw on the holder, then tilt and roll on the model, which
  // is Euler YXZ), and its scale is size × stretch, along the prop's own axes. `target` is the prop
  // it's on: the open one, or the last one after the card closes.
  let tool = null, target = null, syncFacing = null;
  const euler = new THREE.Euler(), _gf = new THREE.Matrix4(), _gl = new THREE.Matrix4();
  let dragFrame = null; // a held prop's hand frame, fixed for the length of a gizmo drag
  const gizmo = createGizmo({
    scene: app.scene, camera: () => app.camera, canvas: app.renderer.domElement, faces: true,
    editable: () => !!target && editable(),
    // A held prop's stand-in is its offset carried through the hand's frame, and read back through it.
    sync: proxy => {
      if (!target) return;
      proxy.position.set(target.x, target.y, target.z);
      proxy.rotation.set(target.tilt * DEG, target.yaw * DEG, target.roll * DEG, "YXZ");
      proxy.scale.set(target.size * (target.sx ?? 1), target.size * (target.sy ?? 1), target.size * (target.sz ?? 1));
      const frame = target.hold && handFrame(target.hold, _gf);
      if (frame) {
        proxy.updateMatrix();
        proxy.matrix.premultiply(frame).decompose(proxy.position, proxy.quaternion, proxy.scale);
      }
    },
    onChange: (mode, proxy) => {
      const item = target;
      if (!item) return;
      const clamp = THREE.MathUtils.clamp;
      const frame = item.hold && (dragFrame ?? handFrame(item.hold, _gf)); // the hand as it was when the drag began
      const pos = proxy.position.clone(), quat = proxy.quaternion.clone(), scl = proxy.scale.clone();
      if (frame) {
        proxy.updateMatrix();
        _gl.copy(frame).invert().multiply(proxy.matrix).decompose(pos, quat, scl);
      }
      const reach = item.hold ? LIMITS.held : LIMITS.xz;
      item.x = clamp(pos.x, -reach, reach);
      item.y = item.hold ? clamp(pos.y, -reach, reach) : clamp(pos.y, LIMITS.yMin, LIMITS.yMax);
      item.z = clamp(pos.z, -reach, reach);
      if (mode === "rotate") {
        euler.setFromQuaternion(quat, "YXZ");
        item.tilt = wrapDeg(euler.x / DEG);
        item.yaw = wrapDeg(euler.y / DEG);
        item.roll = wrapDeg(euler.z / DEG);
      } else if (mode === "scale") {
        const [a, b, c] = scl.toArray().map(v => Math.max(Math.abs(v), 0.01));
        const even = Math.abs(a - b) < 1e-4 * a && Math.abs(b - c) < 1e-4 * a;
        if (even) item.size = clamp(a / (item.sx ?? 1), LIMITS.sizeMin, LIMITS.sizeMax);
        else {
          // The handle being pulled is the axis that changed most; the other two keep their size.
          const was = [item.size * (item.sx ?? 1), item.size * (item.sy ?? 1), item.size * (item.sz ?? 1)], all = [a, b, c];
          const i = [0, 1, 2].reduce((m, k) => Math.abs(Math.log(all[k] / was[k])) > Math.abs(Math.log(all[m] / was[m])) ? k : m, 0);
          Object.assign(item, splitStretch(all, i, LIMITS));
        }
      }
      applyItem(item);
      syncReadout();
    },
    onStart: () => { dragFrame = target?.hold ? handFrame(target.hold)?.clone() ?? null : null; },
    onEnd: () => { dragFrame = null; changed(); },
    onRelease: () => { tool = null; target = null; syncToolButtons(); }, // an uma's gizmo took over
  });
  const gizmoDragging = () => gizmo.dragging;
  function syncToolButtons() {
    for (const b of toolButtons) b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
    menu.dataset.tool = tool ?? "";
    syncReadout();
    axisFields?.refresh(true, tool);
    syncFacing?.();
  }
  function setTool(next) {
    tool = next && next !== tool && selected ? next : null;
    target = tool ? selected : null;
    gizmo.setMode(tool);
    syncToolButtons();
    place(true);
  }
  // Off for good (Escape with the card closed, or its prop gone). True if it was on.
  function dropTool() {
    if (!tool) return false;
    tool = target = null;
    gizmo.setMode(null);
    syncToolButtons();
    return true;
  }

  // Dragging the selected prop itself: its base follows the pointer over the plane it stands on.
  // A small prop dropped on an uma goes in her free hand nearest the pointer (a tip says so while
  // it's over her); a held one dragged away leaves her hand and slides over the floor again.
  let drag = null;
  const plane = new THREE.Plane();
  const tip = Object.assign(document.createElement("div"), { className: "prop-give-tip", hidden: true });
  document.body.append(tip);
  function hideTip() { tip.hidden = true; if (drag) drag.give = null; }
  function aimGive(e) {
    if (!holdable(selected) || !app.umaAt) return hideTip();
    const now = performance.now();
    if (now - (drag.aimAt ?? 0) < 60) return;
    drag.aimAt = now;
    const uma = app.umaAt(e);
    if (!uma) return hideTip();
    const hand = freeHand(uma.slot, e, selected);
    const name = app.umaName?.(uma.slot) ?? "";
    drag.give = hand === null ? null : { slot: uma.slot, hand };
    tip.textContent = hand === null ? t("Both her hands are full") : `${t("Give to")} ${name}`;
    tip.classList.toggle("full", hand === null);
    tip.style.left = `${e.clientX}px`;
    tip.style.top = `${e.clientY}px`;
    tip.hidden = false;
  }
  addEventListener("pointerdown", e => {
    if (!selected || drag || gizmoDragging() || e.button !== 0 || !e.isPrimary || e.target !== app.renderer.domElement || !editable()) return;
    const hit = pick(e);
    if (hit?.item !== selected) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, moved: false, off: { x: 0, z: 0 }, give: null };
    if (!selected.hold) {
      plane.set(new THREE.Vector3(0, 1, 0), -selected.y);
      raycaster.setFromCamera(pointerAt(e), app.camera);
      const at = raycaster.ray.intersectPlane(plane, new THREE.Vector3());
      if (at) drag.off = { x: selected.x - at.x, z: selected.z - at.z };
    }
    document.body.classList.add("dragging-prop");
  }, true);
  addEventListener("pointermove", e => {
    if (!drag || e.pointerId !== drag.id) return;
    e.stopImmediatePropagation();
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= TAP_MAX_PX) return;
    drag.moved = true;
    if (selected.hold) { // out of her hand, under the pointer
      letGo(selected);
      plane.set(new THREE.Vector3(0, 1, 0), -selected.y);
    }
    if (e.shiftKey) {
      turn((e.clientX - drag.lastX) * 1.1);
      drag.lastX = e.clientX;
      return;
    }
    drag.lastX = e.clientX;
    raycaster.setFromCamera(pointerAt(e), app.camera);
    const at = raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    aimGive(e);
    if (!at) return;
    selected.x = THREE.MathUtils.clamp(at.x + drag.off.x, -LIMITS.xz, LIMITS.xz);
    selected.z = THREE.MathUtils.clamp(at.z + drag.off.z, -LIMITS.xz, LIMITS.xz);
    applyItem(selected);
  }, true);
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, e => {
    if (!drag || e.pointerId !== drag.id) return;
    e.stopImmediatePropagation();
    if (drag.moved && type === "pointerup") { drag.aimAt = 0; aimGive(e); } // where it was let go
    const { moved, give } = drag;
    drag = null;
    tip.hidden = true;
    document.body.classList.remove("dragging-prop");
    if (give && type === "pointerup" && selected) giveTo(selected, give.slot, give.hand);
    else if (moved) changed();
  }, true);
  function turn(degrees) {
    if (!selected) return;
    selected.yaw = wrapDeg(selected.yaw + degrees);
    applyItem(selected);
    syncControls();
    syncReadout();
  }
  addEventListener("wheel", e => {
    if (!drag) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    turn(e.deltaY * 0.25);
    changed();
  }, { capture: true, passive: false });
  addEventListener("keydown", e => {
    if (!selected || !editable() || e.target.closest?.("input, select, textarea, [contenteditable]")) return;
    const k = keyOf(e);
    const keyTool = { g: "translate", r: "rotate", s: "scale" }[k];
    if (keyTool && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      setTool(keyTool);
      return;
    }
    if (k === "q" || k === "e") {
      if (!drag && !menu.contains(document.activeElement)) return;
      e.preventDefault();
      turn(k === "q" ? -15 : 15);
      changed();
    } else if ((e.key === "Delete" || e.key === "Backspace") && (drag || menu.contains(document.activeElement))) {
      e.preventDefault();
      removeItem(selected);
      changed();
    }
  });
  // Pointer affordance over props on desktop.
  app.renderer.domElement.addEventListener("pointermove", e => {
    if (e.pointerType !== "mouse" || drag || gizmoDragging() || !items.length || !editable()) return;
    app.renderer.domElement.classList.toggle("prop-hover", !!pick(e));
  });

  // --- The prop card -------------------------------------------------------------------------
  const menu = document.getElementById("prop-menu");
  const nameEl = document.getElementById("prop-menu-name");
  const thumbEl = menu.querySelector(".prop-menu-thumb");
  const toolButtons = [...menu.querySelectorAll("[data-tool]")];
  for (const b of toolButtons) b.onclick = () => setTool(b.dataset.tool);
  const readout = menu.querySelector(".prop-readout");
  syncFacing = facingSwitches(menu.querySelectorAll(".move-facing"), () => tool);
  const holdSec = menu.querySelector(".prop-hold"), holdText = menu.querySelector(".prop-hold-text");
  const holdSwap = document.getElementById("prop-hold-swap"), holdDrop = document.getElementById("prop-hold-drop");
  // The Hold section: only for props small enough to hold. Who's holding it, or how to give it.
  function syncHold() {
    if (!selected) return;
    holdSec.hidden = !holdable(selected) && !selected.hold;
    const h = selected.hold;
    holdText.textContent = h ? `${app.umaName?.(h.slot) ?? ""} · ${t(h.hand ? "Right hand" : "Left hand")}`
      : t("Drag it onto an uma to put it in her hand.");
    holdText.classList.toggle("tip", !h);
    holdSwap.hidden = holdDrop.hidden = !h;
  }
  holdSwap.onclick = () => {
    const h = selected?.hold;
    if (!h) return;
    const other = items.find(o => o !== selected && o.hold?.slot === h.slot && o.hold.hand === 1 - h.hand);
    if (other) { other.hold.hand = h.hand; applyItem(other); }
    h.hand = 1 - h.hand;
    applyItem(selected);
    changed();
    syncHold();
  };
  holdDrop.onclick = () => { if (selected?.hold) letGo(selected, { inFront: true }); };
  const resetButton = document.getElementById("prop-transform-reset");
  // One line under the tools: what the active one does, and the numbers it changes.
  function syncReadout() {
    if (!selected || (target && target !== selected)) return;
    const f = n => (+n.toFixed(2)).toString();
    const text = tool === "translate" ? `${t("Drag an arrow to move along it")} · ${t("Height")} ${f(selected.y)}`
      : tool === "rotate" ? `${t("Drag a ring to turn")} · ${Math.round(selected.yaw)}° ${Math.round(selected.tilt)}° ${Math.round(selected.roll)}°`
      : tool === "scale" ? `${t("Drag a handle to stretch, the middle to resize")} · ×${f(selected.size)}`
      : t("Pick a tool, or drag the prop to slide it");
    if (readout.textContent !== text) readout.textContent = text;
    resetButton.disabled = !selected.tilt && !selected.roll && Math.abs(selected.size - 1) < 1e-3 && !stretched(selected);
  }
  // Typed / scrubbed numbers for the tool that's on (see axis-fields.js): the prop's place (in her
  // hand's frame when held), its tilt / turn / roll, and its size along each axis (or evenly).
  const axisFields = createAxisFields(menu.querySelector(".axis-fields"), {
    t, titles: AXIS_TITLES,
    get: mode => !target ? null
      : mode === "translate" ? [target.x, target.y, target.z]
      : mode === "rotate" ? [target.tilt, target.yaw, target.roll]
      : [target.size * (target.sx ?? 1), target.size * (target.sy ?? 1), target.size * (target.sz ?? 1), target.size],
    set: (mode, i, v, done) => {
      const item = target;
      if (!item) return;
      const clamp = THREE.MathUtils.clamp;
      if (mode === "translate") {
        const reach = item.hold ? LIMITS.held : LIMITS.xz;
        const key = ["x", "y", "z"][i];
        item[key] = key === "y" && !item.hold ? clamp(v, LIMITS.yMin, LIMITS.yMax) : clamp(v, -reach, reach);
      } else if (mode === "rotate") {
        item[["tilt", "yaw", "roll"][i]] = wrapDeg(v);
      } else if (i === 3) {
        item.size = clamp(v, LIMITS.sizeMin, LIMITS.sizeMax);
      } else {
        const all = [item.size * (item.sx ?? 1), item.size * (item.sy ?? 1), item.size * (item.sz ?? 1)];
        all[i] = Math.max(v, 0.001);
        Object.assign(item, splitStretch(all, i, LIMITS));
      }
      applyItem(item);
      syncReadout();
      if (done) changed();
    },
  });
  resetButton.onclick = () => {
    if (!selected) return;
    Object.assign(selected, { tilt: 0, roll: 0, size: 1, sx: 1, sy: 1, sz: 1 });
    applyItem(selected);
    syncReadout();
    changed();
  };
  document.getElementById("prop-menu-remove").onclick = () => {
    if (!selected) return;
    removeItem(selected);
    changed();
  };
  document.getElementById("prop-menu-copy").onclick = () => {
    if (!selected) return;
    const s = selected;
    if (s.hold) { add(s.id, null, { size: s.size, sx: s.sx, sy: s.sy, sz: s.sz }); return; } // on the floor, not in a hand
    add(s.id, { x: s.x + 0.15, y: s.y, z: s.z + 0.05, yaw: s.yaw, tilt: s.tilt, roll: s.roll, size: s.size, sx: s.sx, sy: s.sy, sz: s.sz });
  };
  document.getElementById("prop-menu-add").onclick = e => openCatalog(e.currentTarget);
  document.getElementById("prop-menu-replace").onclick = e => { if (selected) openCatalog(e.currentTarget, { replace: selected }); };
  menu.querySelector(".close").onclick = () => close(true);
  menuPin.bind(menu.querySelector(".pin"), () => place(true));
  bindSections(menu, () => place(true));
  menu.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); close(true); } });

  let opener = null;
  function open(item) {
    if (!item) return;
    app.closeUmaMenu?.();
    const was = !menu.hidden;
    selected = item;
    const entry = entryOf(item);
    nameEl.textContent = entry?.name ?? item.id;
    thumbEl.src = thumbOf(item.id);
    menu.hidden = false;
    if (!was) opener = document.activeElement;
    if (tool) { target = item; gizmo.setMode(tool); } // the tool moves onto it
    syncToolButtons();
    syncHold();
    place(true);
    if (!was) menu.focus({ preventScroll: true });
  }
  function close(restoreFocus = false) {
    if (!selected && menu.hidden) return;
    selected = null;
    menu.hidden = true;
    ring.visible = false; // the gizmo (if any) stays on it
    const back = opener;
    opener = null;
    if (restoreFocus && back?.isConnected && back.getClientRects().length && !back.closest("[inert]")) back.focus({ preventScroll: true });
  }
  // Beside the prop on wide screens (a bottom sheet on phones, from the CSS), clear of Customise.
  function place(force = false) {
    if (!selected || menu.hidden) return;
    if (!force && (menu.matches(":hover") || menu.contains(document.activeElement) && document.activeElement !== menu)) return;
    if (innerWidth <= 700 || menuPin.active) { menu.style.left = menu.style.top = ""; return; } // a bottom sheet, or pinned (CSS)
    const v = (selected.hold ? selected.holder.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(selected.x, selected.y, selected.z)).project(app.camera);
    const r = app.renderer.domElement.getBoundingClientRect();
    const sx = r.left + (v.x + 1) / 2 * r.width, sy = r.top + (1 - v.y) / 2 * r.height;
    const w = menu.offsetWidth || 296, h = menu.offsetHeight || 260;
    const picker = app.picker, pickerSide = document.body.classList.contains("picker-side") && picker?.classList.contains("open");
    const right = pickerSide ? picker.offsetLeft - GUTTER : innerWidth - GUTTER;
    // Clear of the gizmo when one's showing (its handles reach about a quarter of the view's height).
    const reach = tool ? gizmo.reach(r.height) + 24 : 60;
    let left = sx + reach;
    if (left + w > right) left = sx - reach - w;
    // Clear of the pinned camera controls (top left), where there's room beside them.
    const dock = document.getElementById("camera-dock"), dockRight = dock?.hidden === false ? dock.offsetLeft + dock.offsetWidth + 8 : 0;
    if (left < dockRight && sy - h * 0.6 < dock.offsetTop + dock.offsetHeight + 8 && dockRight + w <= right) left = dockRight;
    menu.style.left = Math.round(THREE.MathUtils.clamp(left, GUTTER, Math.max(GUTTER, right - w))) + "px";
    menu.style.top = Math.round(THREE.MathUtils.clamp(sy - h * 0.6, GUTTER, Math.max(GUTTER, innerHeight - GUTTER - h))) + "px";
  }
  addEventListener("resize", () => place(true));

  // --- The catalogue -------------------------------------------------------------------------
  const dialog = document.getElementById("prop-catalog");
  const tabsEl = dialog.querySelector(".prop-cat-tabs"), grid = dialog.querySelector(".prop-cat-grid");
  const search = dialog.querySelector('input[type="search"]'), empty = dialog.querySelector(".prop-cat-empty");
  let category = "all", built = false;
  function buildCatalog() {
    if (built) return;
    built = true;
    const tab = (id, name) => Object.assign(document.createElement("button"), {
      type: "button", textContent: name, role: "tab", className: "prop-cat-tab",
    });
    for (const [id, name] of [["all", "All"], ...catalog.categories.map(c => [c.id, c.name])]) {
      const b = tab(id, name);
      b.dataset.cat = id;
      b.setAttribute("aria-selected", id === category);
      b.onclick = () => { category = id; filter(); };
      tabsEl.append(b);
    }
    const byName = (a, b) => a.name.localeCompare(b.name);
    for (const p of [...catalog.props].sort(byName)) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "prop-tile";
      b.dataset.id = p.id;
      b.dataset.cat = p.category;
      b.dataset.name = p.name.toLowerCase();
      b.title = p.name;
      const img = Object.assign(document.createElement("img"), { alt: "", loading: "lazy", decoding: "async", src: thumbOf(p.id, p) });
      const label = Object.assign(document.createElement("span"), { textContent: p.name });
      label.translate = false;
      b.append(img, label);
      if (p.user) { // an import: it can go again (from this device, and from the stage)
        const remove = Object.assign(document.createElement("span"), { className: "prop-tile-remove", role: "button", tabIndex: 0, title: t("Remove from this device") });
        remove.setAttribute("aria-label", `${p.name}: ${t("Remove from this device").toLowerCase()}`);
        remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
        const go = async e => {
          e.stopPropagation();
          e.preventDefault();
          if (!await app.userProps.remove(p)) return;
          for (const item of items.filter(it => it.id === p.id)) removeItem(item);
          dropEntry(p);
          if (category === IMPORTED.id && !catalog.categories.includes(IMPORTED)) category = "all"; // its tab is gone
          changed();
          rebuildCatalog();
        };
        remove.onclick = go;
        remove.onkeydown = e => { if (e.key === "Enter" || e.key === " ") go(e); };
        b.append(remove);
      }
      b.onclick = () => {
        const target = replacing;
        dialog.close();
        if (target && items.includes(target)) replaceItem(target, p.id);
        else add(p.id);
      };
      grid.append(b);
    }
  }
  function rebuildCatalog() {
    built = false;
    tabsEl.replaceChildren();
    grid.replaceChildren();
    buildCatalog();
    filter();
  }
  // The catalogue's Import model (free mode): brings in a model, then places it as any prop.
  const importButton = dialog.querySelector(".prop-cat-import");
  if (importButton) {
    importButton.hidden = !app.userProps;
    importButton.onclick = async () => {
      if (!app.userProps || app.isBusy?.()) return;
      const target = replacing;
      const entry = await app.userProps.import();
      if (!entry) return;
      addEntry(entry);
      category = IMPORTED.id;
      rebuildCatalog();
      if (dialog.open) dialog.close();
      if (target && items.includes(target)) replaceItem(target, entry.id);
      else add(entry.id);
    };
  }
  function filter() {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    for (const b of tabsEl.children) b.setAttribute("aria-selected", b.dataset.cat === category);
    for (const b of grid.children) {
      const on = (category === "all" || b.dataset.cat === category) && (!q || b.dataset.name.includes(q));
      b.hidden = !on;
      if (on) shown++;
    }
    empty.hidden = shown > 0;
  }
  search.addEventListener("input", filter);
  dialog.querySelector(".close").onclick = () => dialog.close();
  dialog.addEventListener("click", e => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    replacing = null;
    const back = catalogOpener;
    catalogOpener = null;
    back?.setAttribute?.("aria-expanded", "false");
    if (!selected && back?.isConnected && back.getClientRects().length) back.focus({ preventScroll: true });
  });
  let catalogOpener = null, replacing = null;
  const catalogTitle = document.getElementById("prop-catalog-title");
  // `replace`: a placed prop the pick swaps out, instead of placing a new one.
  async function openCatalog(fromButton = null, { replace = null } = {}) {
    if (!app.editable()) return;
    try { await loadCatalog(); } catch { app.say?.(t("Props didn't load. Try again in a moment.")); return; }
    buildCatalog();
    filter();
    replacing = replace;
    catalogTitle.textContent = t(replace ? "Replace prop" : "Add a prop");
    for (const b of grid.children) b.classList.toggle("current", !!replace && b.dataset.id === replace.id);
    catalogOpener = fromButton;
    fromButton?.setAttribute?.("aria-expanded", "true");
    if (!dialog.open) dialog.showModal();
    if (matchMedia("(hover: hover)").matches) search.focus({ preventScroll: true });
    if (!replace && items.length >= MAX_PROPS) app.say?.(t(`Up to ${MAX_PROPS} props at once`));
  }

  // --- Each frame and outside controls -------------------------------------------------------
  const clearButtons = () => document.querySelectorAll("[data-props-clear]");
  // The Props card lists every placed prop: tapping one opens its card, so a prop hidden behind
  // (or held by) an uma can still be picked and removed without moving her.
  let listKey = "";
  function syncList() {
    const key = items.map(p => `${p.uid}:${p.id}`).join();
    if (key === listKey) return;
    listKey = key;
    for (const list of document.querySelectorAll("[data-props-list]")) {
      list.replaceChildren(...items.map(item => {
        const name = entryOf(item)?.name ?? item.id;
        const b = Object.assign(document.createElement("button"), { type: "button", title: name });
        b.setAttribute("aria-label", name);
        b.setAttribute("translate", "no");
        const img = Object.assign(document.createElement("img"), { src: thumbOf(item.id), alt: "", loading: "lazy", decoding: "async" });
        b.append(img);
        b.onclick = () => { if (items.includes(item)) open(item); };
        return b;
      }));
      list.hidden = !items.length;
    }
  }
  function syncControls() {
    for (const b of clearButtons()) b.disabled = !items.length;
    for (const el of document.querySelectorAll("[data-props-count]")) el.textContent = items.length ? `${items.length}` : "";
    syncList();
  }
  function update() {
    followHands();
    const live = !suppressed && app.editable();
    if (target && !items.includes(target)) dropTool();
    gizmo.update(live && !!target);
    if (!menu.hidden) axisFields.refresh(false, target ? tool : null);
    const show = !!selected && live;
    if (selected && !show && !menu.hidden && (app.isBusy() || app.isPhoto())) close();
    ring.visible = show && !selected.hold;
    if (!show) return;
    if (app.umaMenuOpen?.()) { close(); return; }
    const entry = entryOf(selected);
    const scale = (entry?.scale ?? 1) * selected.size * Math.max(selected.sx ?? 1, selected.sz ?? 1);
    const [sx = 0.3, , sz = 0.3] = entry?.size ?? [];
    const pulse = app.reducedMotion?.matches ? 0 : Math.sin(performance.now() * 0.0036);
    ring.position.set(selected.x, selected.y + 0.012, selected.z);
    ring.scale.setScalar(Math.max(Math.hypot(sx, sz) * scale * 1.25, 0.25) / 0.86 * (1 + pulse * 0.035));
    ring.material.opacity = 0.88 + pulse * 0.1;
    place();
  }
  function setSuppressed(on) {
    suppressed = !!on;
    if (suppressed) { ring.visible = false; gizmo.update(false); }
  }
  function clear({ persist = true } = {}) {
    generation++;
    close();
    dropTool();
    for (const item of items.splice(0)) item.holder?.removeFromParent();
    syncControls();
    if (persist) save();
  }
  syncControls();

  return {
    group,
    get count() { return items.length; },
    get heldHolders() { return items.filter(p => p.hold && p.holder?.visible).map(p => p.holder); },
    get selected() { return selected; },
    get tool() { return tool; },
    setTool,
    gizmo: gizmo.controls, // tests
    get target() { return target; },
    dropTool,
    place,
    followHands,
    umaRemoved,
    giveTo: (item, slot, hand) => giveTo(item, slot, hand), // tests
    holdable: item => holdable(item),
    rows: () => items.map(rowOf),
    importRows,
    restore,
    clear,
    add,
    openCatalog,
    tapAt,
    pick,
    close,
    update,
    setSuppressed,
    loadCatalog,
  };
}
