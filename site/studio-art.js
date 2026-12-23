// Dev-only (not deployed): cut-outs of umas and the jukebox on a clear background, for Umadle
// Studio's link picture (studio-embed.html).
import * as THREE from "three";
import { GLTFLoader } from "./vendor/three/GLTFLoader.js";
import { addOutline, loadUmac, prepareJukebox, prepareModel } from "./umac.js";

const SIDE = 1400, loader = new GLTFLoader(), rad = THREE.MathUtils.degToRad;
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, stencil: true });
renderer.setClearColor(0, 0);
renderer.setSize(SIDE, SIDE, false);

// A picture of the scene, `half` metres each way round `middle` metres up. `ppm` is its scale (pixels a
// metre) and `ground` the row the floor is on, so draw() can stand it anywhere at any size.
function shoot(scene, half, middle, up = 0.05, x = 0) {
  const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 50);
  camera.position.set(x, middle + up, half / Math.tan(rad(10)));
  camera.lookAt(x, middle, 0);
  renderer.render(scene, camera);
  const c = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
  c.getContext("2d").drawImage(renderer.domElement, 0, 0);
  const ppm = SIDE / 2 / half;
  return { c, ppm, ground: SIDE / 2 + middle * ppm };
}

const kept = new Map();
// `face` is an expression's name; `half`, `middle` and `up` frame a closer picture.
export async function cutUma(model, tall, dance, t, yaw = 0, { face = null, half = tall ? 1.15 : 0.8, middle = tall ? 0.95 : 0.66, up = 0.05 } = {}) {
  const url = `${tall ? "tall" : "models"}/${encodeURIComponent(model)}.glb`;
  if (!kept.has(url)) {
    const scene = new THREE.Scene(), uma = addOutline(prepareModel((await loader.loadAsync(url)).scene));
    scene.add(uma);
    kept.set(url, { scene, uma });
  }
  const { scene, uma } = kept.get(url), mixer = new THREE.AnimationMixer(uma);
  uma.rotation.y = rad(yaw);
  mixer.clipAction(await loadUmac(dance.endsWith(".umac") ? dance : `anims/${tall ? "tall/" : ""}${/^(music|dance)\d/.test(dance) ? "anm_min_eve_type00_" : ""}${dance}_loop.umac`)).play();
  mixer.setTime(t);
  uma.userData.expression = face;
  uma.userData.updateFace();
  uma.updateMatrixWorld(true);
  const out = shoot(scene, half, middle, up);
  mixer.stopAllAction();
  mixer.uncacheRoot(uma);
  return out;
}

// Only an uma's face as the game draws it (eyes, brows and mouth), on skin of one flat colour, framed as
// the close-up portraits the flat heads were drawn over. For the mode icons (tools/mode-icons/).
export async function cutFace(model, face, skin, yaw = 0) {
  const scene = new THREE.Scene(), uma = prepareModel((await loader.loadAsync(`models/${encodeURIComponent(model)}.glb`)).scene);
  scene.add(uma);
  uma.rotation.y = rad(yaw);
  const mixer = new THREE.AnimationMixer(uma);
  mixer.clipAction(await loadUmac("anims/emotes/standing-idle.umac")).play();
  mixer.setTime(0.5);
  uma.userData.expression = face;
  uma.userData.updateFace();
  uma.updateMatrixWorld(true);
  uma.traverse(o => {
    if (!o.isMesh) return;
    const n = [o.material].flat()[0].name;
    if (/_face/i.test(n)) o.material = new THREE.MeshBasicMaterial({ color: skin, toneMapped: false });
    else if (!/eye|mouth|mayu|cheek/i.test(n)) o.visible = false;
  });
  return shoot(scene, 0.46, 0.88, 0.02);
}

export async function cutProp(id, yaw = 0, pitch = 0, half = 0.3) {
  const scene = new THREE.Scene(), model = addOutline(prepareModel((await loader.loadAsync(`props/lib/${id}.glb`)).scene));
  const middle = new THREE.Box3().setFromObject(model).getCenter(new THREE.Vector3());
  model.position.sub(middle);
  const stand = new THREE.Group().add(model);
  stand.rotation.set(rad(pitch), rad(yaw), 0);
  scene.add(stand);
  return shoot(scene, half, 0, 0);
}

// The jukebox as on the page, lamps pink. `tall` is its height in metres.
export async function cutJukebox(yaw = 0) {
  const model = (await loader.loadAsync("props/jukebox.glb")).scene, scene = new THREE.Scene();
  prepareJukebox(model, 5);
  addOutline(model);
  const stand = new THREE.Group().add(model); // its pop-in turns the model itself
  stand.rotation.y = rad(yaw);
  scene.add(stand);
  const mixer = new THREE.AnimationMixer(model), pop = mixer.clipAction(await loadUmac("props/jukebox_in.umac"));
  pop.setLoop(THREE.LoopOnce).clampWhenFinished = true;
  pop.play();
  mixer.update(10);
  // Its lamp, mask and glass pictures load on their own.
  await new Promise(done => { const m = THREE.DefaultLoadingManager; m.onLoad = done; setTimeout(done, 2500); });
  const out = shoot(scene, 0.85, 0.72, 0.12);
  return { ...out, tall: 1.4 };
}

// The same cut-out filled with one colour (or a run from one to another, top to bottom).
export function solid({ c, ...rest }, from, to = from) {
  const s = Object.assign(document.createElement("canvas"), { width: c.width, height: c.height }), g = s.getContext("2d");
  g.drawImage(c, 0, 0);
  g.globalCompositeOperation = "source-in";
  const run = g.createLinearGradient(0, c.height * 0.12, 0, c.height * 0.9);
  run.addColorStop(0, from);
  run.addColorStop(1, to);
  g.fillStyle = run;
  g.fillRect(0, 0, s.width, s.height);
  return { c: s, ...rest };
}

// Stands a cut-out with its feet at x, y; `scale` is pixels a metre. `edge` adds a sticker's border.
export function draw(g, cut, x, y, scale, { edge = 0, edgeColour = "#fff", flip = false } = {}) {
  const k = scale / cut.ppm, w = cut.c.width * k;
  g.save();
  g.translate(x, y - cut.ground * k);
  if (flip) g.scale(-1, 1);
  g.imageSmoothingQuality = "high";
  if (edge) {
    const { c } = solid(cut, edgeColour);
    for (let i = 0; i < 48; i++) g.drawImage(c, -w / 2 + Math.cos(i / 48 * 2 * Math.PI) * edge, Math.sin(i / 48 * 2 * Math.PI) * edge, w, w);
  }
  g.drawImage(cut.c, -w / 2, 0, w, w);
  g.restore();
}

// Music notes from the page's own sheet: [which (0-2), x, y, size, tilt], all as shares of `S`.
const sheet = new Image();
sheet.src = "props/jukebox_notes_outline.png";
await sheet.decode();
export function notes(g, S, colour, glow, list) {
  const half = sheet.width / 2;
  for (const [i, x, y, size, tilt] of list) {
    const n = Object.assign(document.createElement("canvas"), { width: half, height: half }), ng = n.getContext("2d");
    ng.drawImage(sheet, -(i % 2) * half, -(i < 2 ? 0 : 1) * half);
    ng.globalCompositeOperation = "source-in";
    ng.fillStyle = colour;
    ng.fillRect(0, 0, half, half);
    g.save();
    g.translate(x * S, y * S);
    g.rotate(rad(tilt));
    if (glow) { g.shadowColor = glow; g.shadowBlur = size * S * 0.12; }
    g.imageSmoothingQuality = "high";
    g.drawImage(n, -size * S / 2, -size * S / 2, size * S, size * S);
    g.restore();
  }
}
