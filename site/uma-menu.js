// Per-uma floating customiser (free mode): click/tap any uma on stage to highlight her and open a
// compact card beside her to change her Uma, Outfit or Dance — works for 1 to 10 umas, including
// crowds. Reuses the page's gallery, stepping,
// randomising, unison, Tall pools and Dance mix rules.
//
// Uses from the page through `app` getters: DAILY, SHARED, camera, controls, curDance, duet,
// extraSpot, freeCamera, galleryHidden, isBusy, isClean, isDragging, isPhoto, isPopping,
// nameOf, openEmoteGallery, openUmaGallery, picker, playHop, preview, randomUma, reducedMotion, renderer, scene,
// slot, stepUma, tall, thumb, uma, umaShadow, umaX, umaZ, danceName, closePickerOnMobile.
import * as THREE from "three";
import { keyOf } from "./keys.js?v=887c564c";
import { createGizmo, facingSwitches } from "./gizmo.js?v=f00f2ca0";
import { menuPin, bindSections } from "./menu-pin.js?v=eda9af6e";
import { facePicker } from "./face-picker.js?v=b4ee84b9";
import { createAxisFields, splitStretch } from "./axis-fields.js?v=3ee08c3a";

const TAP_MAX_PX = 6;
const TAP_MAX_MS = 500;
const TOUCH_CLICK_MAX_MS = 500;
const GUTTER = 16;
// The uma's even size and stretch limits (duets.js setTransform clamps to these too).
const UMA_LIMITS = { sizeMin: 0.25, sizeMax: 3, stretchMin: 0.2, stretchMax: 5 };
// The tools' number boxes, as tooltips: X / Y / Z per tool (Scale's fourth is even size).
export const AXIS_TITLES = {
  translate: ["Side to side", "Height", "Front to back"],
  rotate: ["Tilt", "Turn", "Roll"],
  scale: ["Stretch sideways", "Stretch up", "Stretch front to back", "Even size"],
};

// Soft glowing pink disc + crisp ring painted onto a canvas texture so it stays smooth and visible
// on both light (pastel white-pink) and dark / concert / 3D stage backdrops.
export function makeSelectionRing() {
  const size = 256, c = Object.assign(document.createElement("canvas"), { width: size, height: size });
  const g = c.getContext("2d"), mid = size / 2;

  const disc = g.createRadialGradient(mid, mid, 0, mid, mid, mid);
  disc.addColorStop(0.00, "rgba(255, 110, 180, 0.24)");
  disc.addColorStop(0.55, "rgba(255, 95, 170, 0.14)");
  disc.addColorStop(0.68, "rgba(224, 65, 145, 0.55)");
  disc.addColorStop(0.75, "rgba(255, 225, 240, 0.98)");
  disc.addColorStop(0.81, "rgba(255, 79, 160, 0.92)");
  disc.addColorStop(0.89, "rgba(255, 95, 175, 0.34)");
  disc.addColorStop(1.00, "rgba(255, 95, 175, 0.00)");
  g.fillStyle = disc;
  g.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.86), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.012;
  mesh.renderOrder = 2;
  mesh.visible = false;
  return mesh;
}

// Analytical ray vs vertical cylinder intersection (xz radius `r`, y in `[y0, y1]`).
// Returns nearest non-negative distance along `ray`, or null on miss.
function intersectCylinder(ray, cx, cz, y0, y1, r) {
  const ox = ray.origin.x - cx, oz = ray.origin.z - cz;
  const dx = ray.direction.x, dz = ray.direction.z;
  const a = dx * dx + dz * dz;
  let tCylMin, tCylMax;
  if (a < 1e-10) {
    if (ox * ox + oz * oz > r * r) return null;
    tCylMin = -Infinity;
    tCylMax = Infinity;
  } else {
    const b = 2 * (ox * dx + oz * dz);
    const c = ox * ox + oz * oz - r * r;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const s = Math.sqrt(disc);
    tCylMin = (-b - s) / (2 * a);
    tCylMax = (-b + s) / (2 * a);
  }
  const dy = ray.direction.y;
  let tYMin, tYMax;
  if (Math.abs(dy) < 1e-10) {
    if (ray.origin.y < y0 || ray.origin.y > y1) return null;
    tYMin = -Infinity;
    tYMax = Infinity;
  } else {
    const ty1 = (y0 - ray.origin.y) / dy, ty2 = (y1 - ray.origin.y) / dy;
    tYMin = Math.min(ty1, ty2);
    tYMax = Math.max(ty1, ty2);
  }
  const tEnter = Math.max(tCylMin, tYMin, 0);
  const tExit = Math.min(tCylMax, tYMax);
  return tEnter <= tExit && tExit > 0 ? tEnter : null;
}

const RAGDOLL = [
  { label: "Ragdoll", title: "Let her go limp, then drag her around and let go to drop or throw her." },
  { label: "Get up", title: "Help her back to her feet so she can dance again." },
];
export function createUmaMenu(app) {
  const root = document.getElementById("uma-menu");
  const nameEl = document.getElementById("uma-menu-name");
  const slotEl = document.getElementById("uma-menu-slot");
  const closeBtn = root.querySelector(".close");
  const unisonNote = root.querySelector(".unison-note");
  const buttons = {
    chara: root.querySelector('.choice[data-kind="chara"]'),
    outfit: root.querySelector('.choice[data-kind="outfit"]'),
    dance: root.querySelector('.choice[data-kind="dance"]'),
  };
  const danceRow = buttons.dance.closest(".field");
  const emotePicker = root.querySelector("#uma-menu-emote");
  const emotePrev = root.querySelector("#uma-menu-emote-prev");
  const emoteNext = root.querySelector("#uma-menu-emote-next");
  const emoteRandom = root.querySelector("#uma-menu-emote-rand");
  const emoteOptions = root.querySelector("#uma-menu-emote-options");
  const emoteLoop = root.querySelector("#uma-menu-emote-loop");
  const emoteGap = root.querySelector("#uma-menu-emote-gap");
  const syncEmoteFields = app.createEmoteFields({
    picker: emotePicker, danceRow, loopButton: emoteLoop, gap: emoteGap,
    output: root.querySelector('output[for="uma-menu-emote-gap"]'), t: app.t,
    openGallery: button => { if (selected !== null) app.openEmoteGallery(selected, button, true); },
  });

  const ring = makeSelectionRing();
  app.scene.add(ring);

  const raycaster = new THREE.Raycaster();
  const box = new THREE.Box3(), hit = new THREE.Vector3();
  const anchor = new THREE.Vector3(), sidePt = new THREE.Vector3(), camRight = new THREE.Vector3();

  let selected = null; // null, lead slot 0, or an extra's slot
  let target = null; // the uma the gizmo's on: the open one, or the last one after the card closes
  let opener = null;
  let preferSide = "right";
  let suppressed = false; // true while filming / photo / clean
  let highlightedModel = null;
  let lastLeft = null, lastTop = null;

  const isFree = () => !app.DAILY && app.SHARED === null;
  // This uma's size: her own Tall switch (below), else the Tall switch's.
  const isTall = idx => app.slotTall?.(idx) ?? app.tall;
  const tallBtn = document.getElementById("uma-menu-tall");
  const addBtn = document.getElementById("uma-menu-add");
  const removeBtn = document.getElementById("uma-menu-remove");
  const earsBtn = document.getElementById("uma-menu-hide-ears");
  const tailBtn = document.getElementById("uma-menu-hide-tail");
  const earSizeInput = document.getElementById("uma-menu-ear-size");
  const earSizeOut = root.querySelector('output[for="uma-menu-ear-size"]');
  const floatBtn = document.getElementById("uma-menu-float");
  const headtrackingBtn = document.getElementById("uma-menu-headtracking");
  const lockGazeBtn = document.getElementById("uma-menu-lock-gaze");
  const lookTarget = document.getElementById("uma-menu-look-target");
  // Pose mode (pose.js, app.poser): the card becomes the pose panel for an uma that's posed. Her
  // head tracking controls move into it, the Face section stays.
  const poseBtn = document.getElementById("uma-menu-pose");
  const poseSection = root.querySelector(".uma-pose");
  const gazeBox = root.querySelector(".uma-menu-gaze"), gazeHome = gazeBox?.parentElement;
  const posing = idx => !!app.poser?.isPosing(idx);
  const limp = idx => !!app.ragdolls?.isLimp(idx); // ragdoll.js
  const ragdollBtn = document.getElementById("uma-menu-ragdoll");
  let poseUi = null;
  // Her own Expression (a preview of each face) and Eyes / Mouth, over the Customise ones.
  const facePickers = [];
  if (app.slotExpression && app.setSlotAppearance) facePickers.push(facePicker(document.querySelector('#uma-menu [data-id="uma-menu-expression"]'), {
    part: "face", label: "Expression", t: app.t ?? (s => s), disabled: () => selected === null,
    get: () => (selected === null ? "Auto" : app.slotExpression(selected)),
    set: name => { if (selected !== null) app.setSlotAppearance(selected, { expression: name }); },
  }));
  if (app.slotFaceParts) for (const part of ["eyes", "mouth"]) facePickers.push(facePicker(document.querySelector(`#uma-menu [data-id="uma-menu-${part}"]`), {
    part, label: part === "eyes" ? "Eyes" : "Mouth", t: app.t ?? (s => s), disabled: () => selected === null,
    get: () => (selected === null ? "Auto" : app.slotFaceParts(selected)[part]),
    set: name => { if (selected !== null) app.setSlotAppearance(selected, { [part]: name }); },
  }));

  function pointerNdc(e) {
    const r = app.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1,
    );
  }

  function* candidates() {
    if (app.uma?.visible) yield [0, app.uma, app.umaShadow];
    if (!app.duet.on) return;
    for (let i = 0; i < app.duet.extras.length; i++) {
      const { uma, shadow } = app.duet.extras[i];
      if (uma?.visible) yield [i + 1, uma, shadow];
    }
  }

  // Two-pass picking:
  // 1) Tight vertical cylinder around each visible uma's body so a front-row uma's wide AABB never
  //    steals clicks aimed at a back-row uma standing in the gap behind her.
  // 2) Fallback to each model's Three.js bounding box if no cylinder was hit (ears/arms/accessories).
  function pickCylinderAt(e) {
    const at = pointerNdc(e);
    raycaster.setFromCamera(at, app.camera);
    const ray = raycaster.ray;
    let best = null;
    for (const [slot, model, shadow] of candidates()) {
      if (limp(slot)) continue;
      const size = app.sizeFor(slot);
      const r = isTall(slot) ? 0.30 : 0.24, h = isTall(slot) ? 1.62 : 0.94;
      const d = intersectCylinder(ray, model.position.x, model.position.z, model.position.y - 0.02, model.position.y + h * size, r * size);
      if (d === null) continue;
      if (!best || d < best.d) best = { slot, model, shadow, d, at };
    }
    return best;
  }

  // First the posed meshes themselves (three r169 raycasts skinned meshes in their current pose), so
  // an arm or ear in front of another uma picks its owner; then the cylinders (taps in the gaps
  // between limbs), then the bounding boxes.
  function pickAt(e) {
    const at = pointerNdc(e);
    const fallen = app.ragdolls?.pick(e); // (her mesh's own bounds stay where she danced)
    if (fallen) { const [slot, model, shadow] = [...candidates()].find(c => c[0] === fallen.slot) ?? []; if (model) return { slot, model, shadow, d: fallen.d, at, mesh: true }; }
    raycaster.setFromCamera(at, app.camera);
    const ray = raycaster.ray;
    const boxed = [];
    for (const [slot, model, shadow] of candidates()) {
      if (limp(slot)) continue;
      box.setFromObject(model);
      if (box.isEmpty() || !ray.intersectBox(box, hit)) continue;
      boxed.push({ slot, model, shadow, d: box.containsPoint(ray.origin) ? 0 : hit.distanceTo(ray.origin), at });
    }
    boxed.sort((a, b) => a.d - b.d);
    let best = null;
    for (const c of boxed) {
      if (best && c.d > best.d) break;
      const h = raycaster.intersectObject(c.model, true)
        .find(({ object }) => object.visible && (!object.userData.outline || object.parent?.visible));
      if (h && (!best || h.distance < best.d)) best = { ...c, d: h.distance, mesh: true };
    }
    // The jukebox's own mesh in front (app.jukeboxDistance) beats an uma behind it, and her loose
    // cylinder and box below, so a press on it isn't taken by the uma standing next to it.
    const juke = app.jukeboxDistance?.(e) ?? Infinity;
    if (best) return best.d < juke ? best : null;
    if (juke < Infinity) return null;
    const cyl = pickCylinderAt(e);
    if (cyl) return cyl;
    return boxed[0] ?? null;
  }

  function modelFor(idx) {
    if (idx === null) return null;
    return idx === 0 ? app.uma : (app.duet.on ? app.duet.extras[idx - 1]?.uma ?? null : null);
  }

  function spotFor(idx) {
    const m = modelFor(idx), lies = app.ragdolls?.placeOf(idx, sidePt);
    if (lies) return { x: lies.x, z: lies.z };
    if (m) return { x: m.position.x, z: m.position.z };
    if (idx === 0) return { x: app.umaX, z: app.umaZ };
    return app.extraSpot(idx - 1);
  }

  function isSlotValid(idx) {
    if (idx === null || !isFree()) return false;
    if (idx === 0) return !!app.uma;
    return app.duet.on && idx - 1 < app.duet.extras.length;
  }

  function clearOutline() {
    const o = highlightedModel?.userData?.selectOutline;
    if (o) {
      o.width.value = 0;
      o.glow.value = 0;
    }
    highlightedModel = null;
  }

  function setChoice(btn, src, label) {
    btn.querySelector("img").replaceWith(app.preview(src));
    btn.querySelector("span").textContent = label;
    btn.title = label;
  }

  const syncSpeed = app.createSpeedEditor(root.querySelector("#uma-speed"), () => selected, { floating: true });
  // Move / Rotate / Scale (or G, R, S): a gizmo on her, as on a prop: arrows (height included),
  // rings to turn her any way (yaw, tilt, roll), and handles to stretch her or the cube to resize.
  // The tool stays on her after the card closes (until Escape, or the tool's button again).
  // Two sets of controls drive it: this card's (for the uma it's open on) and Customise's Uma tab
  // (for its Editing Uma). Each has the buttons, a readout line and the number boxes.
  const DEG = Math.PI / 180;
  const resetTransform = root.querySelector("#uma-transform-reset");
  const turn = new THREE.Euler();
  const wrapDeg = d => THREE.MathUtils.euclideanModulo(d + 180, 360) - 180;
  const gizmo = createGizmo({
    scene: app.scene, camera: () => app.camera, canvas: app.renderer.domElement, faces: true,
    editable: () => target !== null && !suppressed && isFree() && !app.isBusy() && !app.isPhoto() && !app.isClean(),
    sync: proxy => {
      const m = target === null ? null : modelFor(target);
      if (!m) return;
      const { yaw, tilt, roll, size, sx, sy, sz } = app.transformFor(target);
      proxy.position.set(m.position.x, app.heightFor(target), m.position.z);
      proxy.rotation.set(tilt * DEG, yaw * DEG, roll * DEG, "YXZ");
      proxy.scale.set(size * sx, size * sy, size * sz);
    },
    onChange: (mode, proxy) => {
      if (target === null) return;
      if (mode === "translate") app.gizmoMove(target, proxy.position);
      else if (mode === "rotate") {
        turn.setFromQuaternion(proxy.quaternion, "YXZ");
        app.changeTransform(target, { yaw: wrapDeg(turn.y / DEG), tilt: wrapDeg(turn.x / DEG), roll: wrapDeg(turn.z / DEG) }, { live: true });
      } else if (mode === "scale") {
        // Even (the middle cube): just her size. One handle: a stretch along that axis, her size
        // the cube root of the three, so the stretches stay about 1 on average.
        const [a, b, c] = proxy.scale.toArray().map(v => Math.max(Math.abs(v), 0.01));
        const now = app.transformFor(target);
        if (Math.abs(a - b) < 1e-6 && Math.abs(b - c) < 1e-6) app.changeTransform(target, { size: a / now.sx }, { live: true });
        else {
          // The handle being pulled is the axis that changed most; the other two keep their size.
          const was = [now.size * now.sx, now.size * now.sy, now.size * now.sz], all = [a, b, c];
          const i = [0, 1, 2].reduce((m, k) => Math.abs(Math.log(all[k] / was[k])) > Math.abs(Math.log(all[m] / was[m])) ? k : m, 0);
          app.changeTransform(target, splitStretch(all, i, UMA_LIMITS), { live: true });
        }
      }
      syncTransform();
    },
    onRelease: () => { target = null; syncToolButtons(); }, // a prop's gizmo took over
    onEnd: mode => {
      if (mode === "translate") app.gizmoMoveEnd();
      else { app.saveTransforms(); app.settleTransform?.(); }
      syncTransform();
    },
  });
  // The tool on `slot` (or off): the same tool on the same uma again turns it off.
  function setTool(next, slot = selected) {
    const same = next === gizmo.mode && target === slot;
    const tool = next && !same && slot !== null && isSlotValid(slot) ? next : null;
    target = tool ? slot : null;
    gizmo.setMode(tool);
    syncToolButtons();
    place(true);
  }
  // Off for good (Escape with the card closed, or her leaving the stage). True if it was on.
  function dropTool() {
    if (!gizmo.mode) return false;
    target = null;
    gizmo.setMode(null);
    syncToolButtons();
    return true;
  }
  addEventListener("keydown", e => {
    if (selected === null || root.hidden || e.ctrlKey || e.metaKey || e.altKey || posing(selected)) return;
    if (e.target.closest?.("input, select, textarea, [contenteditable]")) return;
    const tool = { g: "translate", r: "rotate", s: "scale" }[keyOf(e)];
    if (!tool) return;
    e.preventDefault();
    owner = panels[0];
    setTool(tool);
  });

  // A set of tool controls for the uma `slotOf()` names. Its numbers show while the tool is on her.
  const panels = [];
  let owner = null; // the controls that turned the tool on: Customise's follow its Editing Uma
  function addToolPanel(el, slotOf) {
    if (!el) return;
    const panel = { el, slotOf, buttons: [...el.querySelectorAll("[data-tool]")], readout: el.querySelector(".prop-readout") };
    const mine = () => target !== null && target === slotOf();
    for (const b of panel.buttons) b.onclick = () => { owner = panel; setTool(b.dataset.tool, slotOf()); };
    // Typed / scrubbed numbers for the tool that's on (see axis-fields.js), in the gizmo's terms:
    // her place and height, her tilt / turn / roll, and her size along each axis (or evenly).
    panel.fields = createAxisFields(el.querySelector(".axis-fields"), {
      t: app.t ?? (s => s), titles: AXIS_TITLES,
      get: mode => {
        const m = mine() ? modelFor(target) : null;
        if (!m) return null;
        const { yaw, tilt, roll, size, sx, sy, sz } = app.transformFor(target);
        return mode === "translate" ? [m.position.x, app.heightFor(target), m.position.z]
          : mode === "rotate" ? [tilt, yaw, roll]
          : [size * sx, size * sy, size * sz, size];
      },
      set: (mode, i, v, done) => {
        const m = mine() ? modelFor(target) : null;
        if (!m) return;
        const clamp = THREE.MathUtils.clamp;
        if (mode === "translate") {
          const at = [m.position.x, app.heightFor(target), m.position.z];
          at[i] = v;
          app.gizmoMove(target, { x: at[0], y: at[1], z: at[2] });
          if (done) app.gizmoMoveEnd();
        } else if (mode === "rotate") {
          app.changeTransform(target, { [["tilt", "yaw", "roll"][i]]: wrapDeg(v) }, { live: !done });
        } else {
          const now = app.transformFor(target);
          if (i === 3) app.changeTransform(target, { size: clamp(v, 0.25, 3) }, { live: !done });
          else {
            const all = [now.size * now.sx, now.size * now.sy, now.size * now.sz];
            all[i] = Math.max(v, 0.01);
            app.changeTransform(target, splitStretch(all, i, UMA_LIMITS), { live: !done });
          }
        }
        if (done && mode !== "translate") { app.saveTransforms(); app.settleTransform?.(); }
        syncTransform();
      },
    });
    panel.mode = () => (mine() ? gizmo.mode : null);
    panel.facing = facingSwitches(el.querySelectorAll(".move-facing"), panel.mode);
    panels.push(panel);
  }
  addToolPanel(root, () => selected);
  addToolPanel(app.toolPanel, () => app.editSlot?.() ?? null);
  bindSections(app.picker); // Customise's, on every tab

  // Customise's Editing Uma changed: a tool it turned on moves to her.
  function editSlotChanged() {
    const slot = app.editSlot?.();
    if (gizmo.mode && owner && owner === panels[1] && slot !== null && isSlotValid(slot) && slot !== target) {
      target = slot;
      gizmo.setMode(gizmo.mode);
    }
    syncToolButtons();
  }
  function syncToolButtons() {
    for (const p of panels) {
      const mode = p.mode();
      for (const b of p.buttons) b.setAttribute("aria-pressed", String(b.dataset.tool === mode));
      p.el.classList.toggle("tooling", !!mode);
      p.fields.refresh(true, mode);
      p.facing();
    }
    syncTransform();
  }
  // One line under each set of tools: what the active one does, and her numbers.
  function syncTransform() {
    const t = app.t ?? (s => s), f = n => (+n.toFixed(2)).toString();
    for (const p of panels) {
      const slot = p.slotOf();
      if (slot === null || !isSlotValid(slot)) continue;
      const { yaw, tilt, roll, size, height, sx, sy, sz } = app.transformFor(slot), mode = p.mode();
      const stretch = [sx, sy, sz].some(v => v !== 1);
      const text = mode === "translate" ? `${t("Drag an arrow to move along it")} · ${t("Height")} ${f(height)}`
        : mode === "rotate" ? `${t("Drag a ring to turn her")} · ${Math.round(yaw)}° ${Math.round(tilt)}° ${Math.round(roll)}°`
        : mode === "scale" ? `${t("Drag a handle to stretch her, the middle to resize")} · ×${f(size)}${stretch ? ` (${f(sx)}, ${f(sy)}, ${f(sz)})` : ""}`
        : t("Pick a tool to move, turn or resize her");
      if (p.readout && p.readout.textContent !== text) p.readout.textContent = text;
    }
    if (selected === null) return;
    const tf = app.transformFor(selected), { yaw, tilt, roll, size, depth, height, sx, sy, sz } = tf;
    resetTransform.disabled = !yaw && !tilt && !roll && size === 1 && !depth && !height && [sx, sy, sz].every(v => v === 1);
    floatBtn?.setAttribute("aria-checked", String(!!tf.float));
  }
  resetTransform.onclick = () => {
    if (selected === null) return;
    app.changeTransform(selected, { yaw: 0, tilt: 0, roll: 0, size: 1, sx: 1, sy: 1, sz: 1, depth: 0, height: 0 });
    app.saveTransforms();
    syncTransform();
  };

  function syncHeadtracking() {
    const { headEnabled, locked, target } = app.headtracking.stateFor(selected);
    headtrackingBtn.setAttribute("aria-checked", headEnabled);
    lockGazeBtn.setAttribute("aria-checked", locked);
    lockGazeBtn.disabled = !headEnabled && !locked;
    lookTarget.parentElement.hidden = !headEnabled;
    if (!headEnabled) return;

    const options = [new Option(app.t("Camera"), "camera")];
    const count = app.duet.on ? app.duet.extras.length + 1 : 1;
    for (let idx = 0; idx < count; idx++) {
      if (idx === selected || !modelFor(idx)) continue;
      const label = app.t(`Uma ${idx + 1}`);
      const outfit = app.slot(idx)?.outfit;
      const name = outfit ? app.nameOf(outfit)[0] : "";
      options.push(new Option(name ? `${label} · ${name}` : label, String(idx)));
    }
    lookTarget.replaceChildren(...options);
    lookTarget.value = String(target);
    if (lookTarget.selectedIndex === -1) lookTarget.value = "camera";
    lookTarget.title = lookTarget.selectedOptions[0].textContent;
  }

  function syncEmotes() {
    if (!app.emotes || !isSlotValid(selected)) return;
    emoteOptions.hidden = false;
    emotePicker.disabled = emotePrev.disabled = emoteNext.disabled = emoteRandom.disabled = false;
    syncEmoteFields(app.emotes.getState(selected));
  }

  function sync() {
    if (selected === null) return;
    if (!isSlotValid(selected)) {
      close(false);
      return;
    }
    syncPose();
    syncEmotes();
    syncSpeed();
    syncTransform();
    tallBtn.hidden = !app.TALL_OK;
    tallBtn.setAttribute("aria-checked", isTall(selected));
    if (addBtn) addBtn.disabled = (app.umaCount?.() ?? 1) >= (app.maxUmas ?? 100);
    // The lead can't leave (she's the one the rest follow), so only the others have Remove.
    if (removeBtn) removeBtn.hidden = selected === 0;
    if (earsBtn && app.slotHideEars) earsBtn.setAttribute("aria-checked", !!app.slotHideEars(selected));
    tailBtn?.setAttribute("aria-checked", app.slotHideTail(selected));
    syncEarSize();
    syncHeadtracking();
    for (const picker of facePickers) picker.sync();
    const s = app.slot(selected);
    const unison = app.duet.on && app.duet.unison;
    unisonNote.hidden = !unison;
    slotEl.hidden = !app.duet.on;
    slotEl.textContent = app.duet.on ? `Uma ${selected + 1}` : "";
    if (!s?.outfit) return;
    const [name, outfit] = app.nameOf(s.outfit);
    const dance = unison && app.curDance ? app.curDance : s.dance;
    nameEl.textContent = name;
    setChoice(buttons.chara, app.thumb("faces", s.chara), name);
    setChoice(buttons.outfit, app.thumb(isTall(selected) ? "tall" : "outfits", s.outfit), outfit);
    if (dance) setChoice(buttons.dance, app.thumb("dances", dance), app.danceName(dance));
  }

  function syncRagdoll() {
    if (!ragdollBtn) return;
    ragdollBtn.hidden = !app.ragdolls;
    const on = selected !== null && limp(selected), text = RAGDOLL[on ? 1 : 0], t = app.t ?? (s => s);
    ragdollBtn.setAttribute("aria-pressed", String(on));
    ragdollBtn.querySelector("span").textContent = t(text.label);
    ragdollBtn.title = t(text.title);
  }
  if (ragdollBtn) ragdollBtn.onclick = () => {
    if (selected === null || !app.ragdolls || app.isBusy()) return;
    if (!limp(selected) && target === selected) dropTool();
    app.ragdolls.toggle(selected);
    sync();
  };

  function syncPose() {
    syncRagdoll();
    const on = selected !== null && posing(selected);
    root.classList.toggle("posing", on);
    if (poseBtn) poseBtn.hidden = !app.poser;
    if (gazeBox) {
      const home = on ? poseSection.querySelector(".pose-gaze") : gazeHome;
      if (gazeBox.parentElement !== home) home.append(gazeBox);
    }
    if (on && !poseUi && app.createPoseUi) poseUi = app.createPoseUi(app.poser, poseSection, {
      t: app.t ?? (s => s), scene: app.scene, camera: () => app.camera, canvas: app.renderer.domElement, renderer: () => app.renderer,
      selected: () => selected, modelFor, isOpen: () => selected !== null && !root.hidden,
      live: () => !suppressed && !app.isClean() && !app.isPhoto() && !app.isBusy(), askConfirm: app.askConfirm, fromPicture: app.poseFromPicture,
    });
    if (poseUi) poseUi.sync();
    else if (poseSection) poseSection.hidden = true;
  }
  // Pose her (the gizmo on her goes: the bones' takes over), or take her pose off, after asking (closing
  // the card, or Done, keeps it).
  async function togglePose(idx = selected) {
    if (idx === null || !app.poser || app.isBusy()) return;
    if (!posing(idx)) {
      if (target === idx) dropTool();
      if (limp(idx)) app.ragdolls.toggle(idx); // up first, or the pose wouldn't show
      app.poser.enter(idx);
      app.emotes?.syncPanel?.();
      sync();
      if (window.innerWidth <= 700) poseUi?.setTool("rotate"); // a bottom sheet: start small, so she's in view
      place(true);
      return;
    }
    const { undo, deltas } = app.poser.stateAt(idx);
    if (undo.length || deltas.size) { // nothing to lose otherwise
      const ok = await app.askConfirm({ title: "Remove pose?", text: "This will revert your pose. Are you sure?", ok: "Remove pose" });
      if (!ok || !posing(idx)) return;
    }
    poseUi?.drop();
    app.poser.exit(idx);
    sync();
    place(true);
  }

  function projectAnchor(idx) {
    const { x, z } = spotFor(idx);
    const size = app.sizeFor(idx);
    const yMid = app.heightFor(idx) + (isTall(idx) ? 0.88 : 0.48) * size;
    app.camera.updateMatrixWorld();
    if (app.ragdolls?.placeOf(idx, anchor)) anchor.project(app.camera);
    else anchor.set(x, yMid, z).project(app.camera);
    const r = app.renderer.domElement.getBoundingClientRect();
    const sx = r.left + (anchor.x + 1) * 0.5 * r.width;
    const sy = r.top + (1 - anchor.y) * 0.5 * r.height;
    // Visual half-width on screen so the card clears her silhouette cleanly.
    camRight.setFromMatrixColumn(app.camera.matrixWorld, 0).normalize();
    (app.ragdolls?.placeOf(idx, sidePt) ?? sidePt.set(x, yMid, z)).addScaledVector(camRight, (isTall(idx) ? 0.36 : 0.25) * size).project(app.camera);
    const sx2 = r.left + (sidePt.x + 1) * 0.5 * r.width;
    const halfW = THREE.MathUtils.clamp(Math.abs(sx2 - sx), 48, 128);
    return { sx, sy, halfW, behind: anchor.z > 1 };
  }

  let holdMenu = false;
  root.addEventListener("pointerdown", () => { holdMenu = true; });
  addEventListener("pointerup", () => { holdMenu = false; });
  addEventListener("pointercancel", () => { holdMenu = false; });

  function place(force = false) {
    if (selected === null || root.hidden) return;
    if (!force && (holdMenu || root.matches(":hover") || (document.activeElement && root.contains(document.activeElement) && document.activeElement !== root))) return;
    if (window.innerWidth <= 700 || menuPin.active) { // a bottom sheet, or pinned at the left (CSS)
      if (lastLeft !== null || lastTop !== null) {
        root.style.left = "";
        root.style.top = "";
        lastLeft = lastTop = null;
      }
      return;
    }
    const { sx, sy, halfW, behind } = projectAnchor(selected);
    const w = root.offsetWidth || 308;
    const h = root.offsetHeight || 226;
    const pickerOpen = app.picker.classList.contains("open");
    const pickerSide = document.body.classList.contains("picker-side") && pickerOpen;
    const rightLimit = pickerSide ? app.picker.offsetLeft - 16 : window.innerWidth - GUTTER; // clear of the docked/floating window
    let bottomLimit = window.innerHeight - GUTTER;
    if (pickerOpen && !pickerSide) {
      const pickerTop = app.picker.getBoundingClientRect().top;
      if (pickerTop - 12 - h >= GUTTER) bottomLimit = Math.min(bottomLimit, pickerTop - 12);
    }

    let left;
    if (behind) {
      left = (rightLimit - w) / 2;
    } else {
      const clear = gizmo.mode ? Math.max(halfW, gizmo.reach(app.renderer.domElement.clientHeight)) : halfW;
      const rightX = sx + clear + 14;
      const leftX = sx - clear - 14 - w;
      const rightFits = rightX + w <= rightLimit;
      const leftFits = leftX >= GUTTER;
      if (preferSide === "right") {
        left = rightFits ? rightX : leftFits ? leftX : rightX;
      } else {
        left = leftFits ? leftX : rightFits ? rightX : leftX;
      }
    }
    // Clear of the pinned camera controls (top left), where there's room beside them.
    const dock = document.getElementById("camera-dock"), dockRight = dock?.hidden === false ? dock.offsetLeft + dock.offsetWidth + 8 : 0;
    if (left < dockRight && sy - h * 0.5 < dock.offsetTop + dock.offsetHeight + 8 && dockRight + w <= rightLimit) left = dockRight;
    const maxLeft = Math.max(GUTTER, rightLimit - w);
    const maxTop = Math.max(GUTTER, bottomLimit - h);
    const clampedLeft = Math.round(THREE.MathUtils.clamp(left, GUTTER, maxLeft));
    const clampedTop = Math.round(THREE.MathUtils.clamp(sy - h * 0.5, GUTTER, maxTop));
    if (force || clampedLeft !== lastLeft) {
      root.style.left = `${clampedLeft}px`;
      lastLeft = clampedLeft;
    }
    if (force || clampedTop !== lastTop) {
      root.style.top = `${clampedTop}px`;
      lastTop = clampedTop;
    }
  }

  function open(idx, openerEl = null) {
    if (!isSlotValid(idx) || app.isBusy() || app.isClean() || app.isPhoto()) return;
    const wasOpen = selected !== null;
    if (!wasOpen) {
      opener = openerEl instanceof HTMLElement ? openerEl
        : (document.activeElement instanceof HTMLElement && !root.contains(document.activeElement) ? document.activeElement : null);
    }
    if (selected !== idx) {
      app.closeStageGallery?.();
    }
    if (selected !== idx) poseUi?.drop();
    selected = idx;
    if (gizmo.mode && !posing(idx)) { target = idx; gizmo.setMode(gizmo.mode); } // the tool moves onto her
    else if (gizmo.mode) dropTool();
    if (window.innerWidth <= 700) app.closePickerOnMobile?.();
    const { sx } = projectAnchor(idx);
    preferSide = sx <= window.innerWidth * 0.52 ? "right" : "left";
    root.hidden = false;
    root.dataset.slot = String(idx);
    sync();
    syncToolButtons();
    lastLeft = lastTop = null;
    place(true);
    update();
    if (!wasOpen) root.focus({ preventScroll: true });
  }

  function close(restoreFocus = false) {
    for (const picker of facePickers) picker.close();
    if (selected === null && root.hidden) return;
    selected = null; // the gizmo (if any) stays on her
    root.hidden = true;
    delete root.dataset.slot;
    ring.visible = false;
    clearOutline();
    poseUi?.drop();
    lastLeft = lastTop = null;
    app.closeStageGallery?.();
    const back = opener;
    opener = null;
    if (restoreFocus && back?.isConnected && back.getClientRects().length && !back.closest("[inert]")) {
      back.focus({ preventScroll: true });
    }
  }

  function setSuppressed(on) {
    suppressed = !!on;
    if (suppressed) {
      gizmo.update(false);
      poseUi?.update(false);
      ring.visible = false;
      clearOutline();
    } else {
      update();
    }
  }

  function onStageChange() {
    if (target !== null && !isSlotValid(target)) dropTool();
    if (selected !== null && !isSlotValid(selected)) close(false);
    else sync();
  }

  function update() {
    const live = !suppressed && !app.isClean() && !app.isPhoto() && !app.isBusy();
    if (target !== null && !isSlotValid(target)) dropTool();
    gizmo.update(live && target !== null && isFree());
    for (const p of panels) p.fields.refresh(false, p.mode());
    poseUi?.update(live && selected !== null && !root.hidden && posing(selected));
    const showVisuals = selected !== null && live;
    if (!showVisuals) {
      ring.visible = false;
      clearOutline();
      return;
    }
    if (!isSlotValid(selected)) {
      close(false);
      return;
    }
    const { x, z } = spotFor(selected);
    const pulse = app.reducedMotion.matches ? 0 : Math.sin(performance.now() * 0.0036);
    const baseScale = (isTall(selected) ? 1.38 : 1) * app.sizeFor(selected);
    ring.visible = true;
    ring.position.set(x, Math.max(0.012, app.heightFor(selected) + 0.012), z);
    ring.scale.setScalar(baseScale * (1 + pulse * 0.035));
    ring.material.opacity = 0.88 + pulse * 0.10;

    const model = modelFor(selected);
    if (model !== highlightedModel) clearOutline();
    if (model?.visible && model.userData?.selectOutline) {
      highlightedModel = model;
      model.userData.selectOutline.width.value = isTall(selected) ? 0.0055 : 0.004;
      model.userData.selectOutline.glow.value = app.reducedMotion.matches ? 0.85 : 0.78 + pulse * 0.14;
    }

    place(false);
  }

  // --- Card button wiring ---
  closeBtn.onclick = () => close(true);
  menuPin.bind(root.querySelector(".pin"), () => { lastLeft = lastTop = null; place(true); });
  bindSections(root, () => place(true));
  emotePicker.onchange = () => app.emotes?.choose(selected, emotePicker.value);
  emotePrev.onclick = () => app.emotes?.step(selected, -1);
  emoteNext.onclick = () => app.emotes?.step(selected, 1);
  emoteRandom.onclick = () => app.emotes?.random(selected);
  emoteLoop.onclick = () => app.emotes?.setLoop(selected, !app.emotes.getState(selected).loopEnabled);
  emoteGap.onchange = () => app.emotes?.setGap(selected, emoteGap.value);
  danceRow.addEventListener("click", () => {
    if (selected !== null && !app.isBusy()) app.emotes?.stopSlot(selected);
  }, { capture: true });
  for (const kind of ["chara", "outfit", "dance"]) {
    buttons[kind].onclick = () => {
      if (selected === null) return;
      app.openUmaGallery(kind, selected, buttons[kind]);
    };
  }
  for (const b of root.querySelectorAll(".step[data-kind]")) {
    b.onclick = () => {
      if (selected === null) return;
      app.stepUma(b.dataset.kind, selected, b.classList.contains("prev") ? -1 : 1);
    };
  }
  for (const b of root.querySelectorAll(".rand[data-kind]")) {
    b.onclick = () => {
      if (selected === null) return;
      app.randomUma(b.dataset.kind, selected);
    };
  }
  // Her own Tall switch: just this uma full-size (or a mini again). Busy until she's swapped.
  if (addBtn) addBtn.onclick = () => {
    if (selected === null || app.isBusy()) return;
    app.addUma?.();
    sync();
  };
  if (removeBtn) removeBtn.onclick = () => {
    if (selected === null || selected === 0 || app.isBusy()) return;
    const idx = selected;
    if (!app.removeUma?.(idx)) return;
    dropTool(); // the slots after hers move down one
    close(true);
  };
  tallBtn.onclick = () => {
    if (selected === null || tallBtn.classList.contains("busy")) return;
    const idx = selected, on = !isTall(idx);
    tallBtn.classList.add("busy");
    tallBtn.setAttribute("aria-checked", on);
    app.setSlotTall(idx, on)
      .catch(e => console.warn("Tall uma didn't load", e))
      .finally(() => { tallBtn.classList.remove("busy"); sync(); });
  };
  if (earsBtn && app.setSlotAppearance) {
    earsBtn.onclick = () => {
      if (selected === null) return;
      app.setSlotAppearance(selected, { ears: !app.slotHideEars(selected) });
    };
  }
  // Her own ear size (Customise's Ear size sets everyone's, and clears these).
  function syncEarSize() {
    if (!earSizeInput || selected === null || !app.slotEarSize) return;
    const size = app.slotEarSize(selected);
    if (document.activeElement !== earSizeInput) earSizeInput.value = size;
    const text = `${+(+size).toFixed(2)}×`;
    if (earSizeOut.textContent !== text) earSizeOut.textContent = text;
    earSizeInput.setAttribute("aria-valuetext", text);
  }
  if (earSizeInput && app.setSlotAppearance) {
    earSizeInput.oninput = () => {
      if (selected === null || app.busy?.()) return syncEarSize();
      app.setSlotAppearance(selected, { earSize: earSizeInput.valueAsNumber });
      syncEarSize();
    };
    const resetEarSize = () => {
      if (selected === null || app.busy?.()) return;
      app.setSlotAppearance(selected, { earSize: 1 });
      syncEarSize();
    };
    earSizeInput.ondblclick = resetEarSize;
    let earDown = null, earLast = null;
    earSizeInput.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      earDown = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
    });
    earSizeInput.addEventListener("pointerup", e => {
      if (!earDown || e.pointerId !== earDown.id) return;
      const d = earDown; earDown = null;
      const now = performance.now();
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14 || now - d.at > 300) { earLast = null; return; }
      if (earLast && now - earLast.at < 350 && Math.hypot(e.clientX - earLast.x, e.clientY - earLast.y) <= 28) {
        earLast = null;
        resetEarSize();
      } else earLast = { x: e.clientX, y: e.clientY, at: now };
    });
    earSizeInput.addEventListener("pointercancel", () => { earDown = null; earLast = null; });
  }
  if (tailBtn && app.setSlotAppearance) {
    tailBtn.onclick = () => {
      if (selected === null || app.busy?.()) return;
      app.setSlotAppearance(selected, { tail: !app.slotHideTail(selected) });
    };
  }
  // Float: dragging her keeps her height rather than setting her down on what's under her.
  if (floatBtn) floatBtn.onclick = () => {
    if (selected === null) return;
    const on = !app.transformFor(selected).float;
    app.changeTransform(selected, { float: on, ...(on ? {} : { height: Math.min(app.transformFor(selected).height, app.heightMax ?? 1.9) }) });
    app.saveTransforms();
    syncTransform();
  };
  function changeGaze(change) {
    if (selected === null) return;
    change(selected);
    syncHeadtracking();
    place(true);
  }
  headtrackingBtn.onclick = () => changeGaze(index => app.headtracking.toggle(index));
  lockGazeBtn.onclick = () => changeGaze(app.headtracking.toggleLock);
  lookTarget.onchange = () => {
    if (selected === null) return;
    const { value } = lookTarget;
    app.headtracking.setTarget(selected, value === "camera" ? value : Number(value));
    lookTarget.title = lookTarget.selectedOptions[0].textContent;
  };

  if (poseBtn) poseBtn.onclick = () => togglePose();
  poseSection?.querySelector(".pose-done")?.addEventListener("click", () => close(true));
  poseSection?.querySelector(".pose-remove")?.addEventListener("click", () => togglePose());

  // --- Stage click / tap picking (distinguishes tap from orbit or Move umas drags) ---
  let tap = null, openingTapUntil = 0;
  const touching = new Set(); // pointers down on the stage: with two (a pinch or pan) it's no tap
  const stage = app.renderer.domElement;
  const blocked = () => app.isDragging() || app.isClean() || app.isPhoto()
    || !!document.querySelector("dialog[open]")
    || document.body.classList.contains("golden") || document.body.classList.contains("rolling");

  // Some touch browsers hit-test compatibility mouse events (mousedown/mouseup/click) again
  // after pointerup reveals the card — mousedown moves <input type="range"> sliders directly.
  // A new press (even immediately on the same spot) or a keyboard click can use the card.
  addEventListener("pointerdown", () => { openingTapUntil = 0; }, true);
  for (const type of ["mousedown", "mouseup"]) {
    root.addEventListener(type, e => {
      if (!openingTapUntil || performance.now() > openingTapUntil) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }
  root.addEventListener("click", e => {
    if (!openingTapUntil || e.detail === 0 || performance.now() > openingTapUntil) return;
    openingTapUntil = 0;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  stage.addEventListener("pointerdown", e => {
    // A primary pointer means no other is down: forget any whose pointerup never came (released
    // outside the window, say), which would otherwise make every later tap look like a pinch.
    if (e.isPrimary) touching.clear();
    touching.add(e.pointerId);
    if (touching.size > 1) { tap = null; return; }
    if (e.button !== 0 || blocked()) return;
    tap = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.pointerType === "mouse" ? null : performance.now() };
  });
  addEventListener("pointerup", e => {
    touching.delete(e.pointerId);
    if (!tap || e.pointerId !== tap.id) return;
    const t0 = tap;
    tap = null;
    // The page closes an open picker on pointerdown outside it. Let that same stage click pick
    // another slot once the picker is closed.
    if (blocked() || !app.galleryHidden()) return;
    if (Math.hypot(e.clientX - t0.x, e.clientY - t0.y) > TAP_MAX_PX) return;
    if (t0.at !== null && performance.now() - t0.at > TAP_MAX_MS) return;
    const best = pickAt(e);
    if (isFree()) {
      // A prop in front of the uma (or with no uma under the tap) takes it: props.js selects it.
      // Only her own mesh counts as in front: her loose cylinder and box would swallow props beside her.
      if (!app.isBusy() && app.onFollowTap?.(best)) return; // Follow head's "tap an uma" comes first
      if (!app.isBusy() && app.onPropTap?.(e, best?.mesh ? best.d : Infinity)) return;
      if (!app.isBusy() && app.onStageTap?.(e, best)) return;
      if (!best) {
        if (selected !== null) close(false);
        return;
      }
      if (app.isBusy()) return;
      if (t0.at !== null) openingTapUntil = performance.now() + TOUCH_CLICK_MAX_MS;
      open(best.slot);
      if (!app.isPopping(best.slot) && !posing(best.slot)) {
        best.model.userData.hop = { at: performance.now(), dur: 520, shadow: best.shadow };
        app.playHop();
      }
      return;
    }
    // Daily / shared rolls: keep the joyful hop, never open the menu.
    if (!best) {
      app.onJukeboxTap?.(e);
      return;
    }
    if (app.isPopping(best.slot)) return;
    best.model.userData.hop = { at: performance.now(), dur: 520, shadow: best.shadow };
    app.playHop();
  });
  addEventListener("pointercancel", e => { touching.delete(e.pointerId); if (tap && e.pointerId === tap.id) tap = null; });

  // Petting: press on an uma's head and rub side to side. She reacts through app.pet (a happy face,
  // perked ears, a hop and hearts). A plain tap on the head still opens her menu / hops as before.
  // The press holds the camera still, so stroking doesn't orbit it.
  let pet = null;
  const headAt = e => {
    const best = pickAt(e);
    if (!best?.model) return null;
    const tallOne = isTall(best.slot), h = (tallOne ? 1.62 : 0.94) * app.sizeFor(best.slot);
    const y = raycaster.ray.at(best.d, new THREE.Vector3()).y - best.model.position.y;
    return y > h * (tallOne ? 0.82 : 0.52) ? best : null;
  };
  const endPet = () => {
    if (pet && app.controls && pet.controls !== undefined) app.controls.enabled = pet.controls;
    pet = null;
  };
  stage.addEventListener("pointerdown", e => {
    const first = !e.isPrimary && e.pointerType === "touch" ? pet : null;
    endPet();
    // A second finger turns a press on her head into a two-finger camera gesture.
    if (first && app.controls?.enabled && !app.controls._pointers?.length) {
      try { app.controls._onPointerDown({ pointerId: first.id, pointerType: "touch", pageX: first.pageX, pageY: first.pageY, button: 0 }); }
      catch {}
      return;
    }
    if (!app.pet || e.button !== 0 || !e.isPrimary || blocked() || app.isBusy() || !app.galleryHidden()) return;
    const hit = headAt(e);
    if (!hit || posing(hit.slot)) return;
    pet = { id: e.pointerId, slot: hit.slot, model: hit.model, x: e.clientX, y: e.clientY, pageX: e.pageX, pageY: e.pageY,
            travel: 0, dir: 0, flips: 0, last: 0, controls: app.controls?.enabled };
    if (app.controls) app.controls.enabled = false;
  }, true);
  addEventListener("pointermove", e => {
    if (!pet || e.pointerId !== pet.id) return;
    const dx = e.clientX - pet.x;
    pet.x = e.clientX;
    pet.pageX = e.pageX;
    pet.pageY = e.pageY;
    if (Math.abs(e.clientY - pet.y) > 120) return endPet(); // dragged well off her head
    if (!dx) return;
    const dir = Math.sign(dx);
    if (pet.dir && dir !== pet.dir) pet.flips++;
    pet.dir = dir;
    pet.travel += Math.abs(dx);
    const now = performance.now();
    if (pet.travel > 36 && (pet.flips >= 1 || pet.travel > 90) && now - pet.last > 700) {
      pet.last = now;
      pet.travel = 0;
      pet.flips = 0;
      app.pet(pet.slot, pet.model, e);
    }
  });
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, e => { if (pet && e.pointerId === pet.id) endPet(); });

  // Pointer affordance on desktop hover in free mode.
  stage.addEventListener("pointermove", e => {
    if (!isFree() || e.pointerType !== "mouse" || app.freeCamera || app.isBusy() || blocked() || !app.galleryHidden()) {
      stage.classList.remove("uma-hover");
      return;
    }
    stage.classList.toggle("uma-hover", !!pickCylinderAt(e));
  });
  stage.addEventListener("pointerleave", () => stage.classList.remove("uma-hover"));

  addEventListener("resize", () => place(true));

  return {
    get open() { return selected !== null && !root.hidden; },
    get selected() { return selected; },
    ring,
    gizmo: gizmo.controls,
    get tool() { return gizmo.mode; },
    get target() { return target; },
    dropTool,
    editSlotChanged,
    openMenu: open,
    togglePose,
    get posing() { return selected !== null && posing(selected); },
    close,
    sync,
    syncEmotes,
    syncSpeed,
    syncTransform,
    place,
    update,
    setSuppressed,
    onStageChange,
    pickAt,
  };
}
