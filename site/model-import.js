// Models the player imports (free mode) as a prop (the prop catalogue's Import model) or a stage (the
// backdrop gallery's Import stage): a .glb / .gltf / .vrm, .fbx or .obj, read on the page and kept on this
// device (user-files.js). Everything comes in as plain static meshes (a skinned model at its rest pose, as
// prop-model.js does the game's props), so it clones cheaply and nothing animates it.
//
// The stage is unlit, like the umas: an imported prop gets a soft matcap over its own colours and textures,
// so it has shape without any lights; an imported stage is drawn by the stage shader (backdrop.js) in its
// plain-model mode, so fog, the fade-in, concert dimming and the umas' tint all work on it.
import * as THREE from "three";

export const MODEL_EXTENSIONS = ["glb", "gltf", "vrm", "fbx", "obj"];
export const MODEL_ACCEPT = MODEL_EXTENSIONS.map(e => "." + e).join(",");
// Loaders for files the player brings in: nothing outside the file is fetched (a glTF or FBX naming
// remote buffers or textures gets nothing for them), and the blob: URLs FBXLoader makes for its
// embedded textures are let go once they've had time to load.
export function importManager() {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => /^(data|blob):/i.test(url) ? url : "data:,");
  return manager;
}
export function revokingObjectUrls(run) {
  const made = [], create = URL.createObjectURL;
  URL.createObjectURL = function (o) { const u = create.call(URL, o); made.push(u); return u; };
  try { return run(); }
  finally {
    URL.createObjectURL = create;
    if (made.length) setTimeout(() => made.forEach(u => URL.revokeObjectURL(u)), 30000);
  }
}

export // Frees a loader's material and every texture on it but `keep` (ImageBitmaps closed too: GLTFLoader
// decodes images into them, and they hold their pixels until closed).
function dropMaterial(m, keep = null) {
  for (const v of Object.values(m)) if (v?.isTexture && v !== keep) { v.dispose(); v.source?.data?.close?.(); }
  m.dispose();
}
// Frees everything a model holds (geometry, materials, textures): for one that's done with.
export function disposeModel(root) {
  root?.traverse(o => {
    o.geometry?.dispose();
    for (const m of [o.material ?? []].flat()) dropMaterial(m, m.matcap ?? null); // never the shared matcap
  });
}

const PROP_SIDE = 0.6; // an imported prop's longest side at size 1 (a mini uma is about 0.94 tall)

let gltfLoader = null;
async function parse(file) {
  const ext = file.name.split(".").pop().toLowerCase(), buffer = await file.arrayBuffer();
  if (ext === "glb" || ext === "vrm" || ext === "gltf") {
    const { GLTFLoader } = await import("./vendor/three/GLTFLoader.js");
    gltfLoader ??= new GLTFLoader(importManager());
    const gltf = await gltfLoader.parseAsync(ext === "gltf" ? new TextDecoder().decode(buffer) : buffer, "");
    return gltf.scene;
  }
  if (ext === "fbx") {
    const { FBXLoader } = await import("./vendor/three/FBXLoader.js");
    const manager = importManager();
    let started = false;
    manager.onStart = () => { started = true; };
    const done = new Promise(resolve => { manager.onLoad = manager.onError = resolve; });
    const root = revokingObjectUrls(() => new FBXLoader(manager).parse(buffer, ""));
    if (started) await Promise.race([done, new Promise(resolve => setTimeout(resolve, 15000))]); // textures in
    return root;
  }
  if (ext === "obj") {
    const { OBJLoader } = await import("./vendor/three/OBJLoader.js");
    return new OBJLoader(importManager()).parse(new TextDecoder().decode(buffer));
  }
  throw new Error(`Models can be ${MODEL_EXTENSIONS.map(e => "." + e).join(", ")}.`);
}

// The file's meshes as plain meshes in one group, each at its place in the file.
export async function readModel(file) {
  const scene = await parse(file);
  scene.updateMatrixWorld(true);
  const out = new THREE.Group();
  let triangles = 0;
  scene.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const geometry = o.geometry.clone();
    geometry.deleteAttribute("skinIndex");
    geometry.deleteAttribute("skinWeight");
    for (const k of Object.keys(geometry.morphAttributes)) delete geometry.morphAttributes[k];
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    // One material per mesh: a mesh with several is split into one per material group (sharing buffers).
    const materials = [o.material].flat();
    const parts = materials.length > 1 && geometry.groups.length ? geometry.groups : [null];
    for (const part of parts) {
      let geo = geometry;
      if (part) {
        geo = new THREE.BufferGeometry();
        for (const [k, a] of Object.entries(geometry.attributes)) geo.setAttribute(k, a);
        if (geometry.index) geo.setIndex(geometry.index);
        geo.setDrawRange(part.start, part.count);
      }
      const mesh = new THREE.Mesh(geo, materials[part?.materialIndex ?? 0] ?? materials[0]);
      mesh.name = o.name;
      mesh.applyMatrix4(o.matrixWorld);
      out.add(mesh);
    }
    triangles += (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3;
  });
  scene.traverse(o => o.geometry?.dispose()); // the clones above are what's kept
  if (!out.children.length) throw new Error("There's no 3D mesh in this file.");
  out.userData.triangles = Math.round(triangles);
  return out;
}

// --- Props ---------------------------------------------------------------------------------------
let matcapTex = null;
function matcap() {
  if (matcapTex) return matcapTex;
  const size = 128, c = Object.assign(document.createElement("canvas"), { width: size, height: size });
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(size * 0.42, size * 0.36, size * 0.04, size / 2, size / 2, size * 0.52);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.55, "#ecebee");
  grad.addColorStop(0.85, "#bdb8c2");
  grad.addColorStop(1, "#9d97a3");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  matcapTex = new THREE.CanvasTexture(c);
  matcapTex.colorSpace = THREE.SRGBColorSpace;
  return matcapTex;
}
function matcapMaterial(m) {
  const out = new THREE.MeshMatcapMaterial({
    matcap: matcap(), map: m?.map ?? null, color: m?.color?.clone() ?? new THREE.Color(1, 1, 1),
    transparent: !!m?.transparent, opacity: m?.opacity ?? 1, alphaTest: m?.alphaTest ?? 0,
    vertexColors: !!m?.vertexColors, side: THREE.DoubleSide,
  });
  out.toneMapped = false;
  out.name = m?.name ?? "";
  return out;
}
const eachMaterial = (root, fn) => root.traverse(o => {
  if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(fn) : fn(o.material);
});

// A prop: stood on the floor and centred, its longest side PROP_SIDE at size 1. Returns { root, size, scale }
// in prop-model.js's terms (size: the box at scale 1; scale: what the catalogue's entry.scale should be).
export function propFromModel(group) {
  const old = new Set();
  eachMaterial(group, m => { if (m) old.add(m); return matcapMaterial(m); });
  for (const m of old) dropMaterial(m, m.map);
  const box = new THREE.Box3().setFromObject(group), size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  for (const m of group.children) m.position.sub(new THREE.Vector3(mid.x, box.min.y, mid.z));
  const longest = Math.max(size.x, size.y, size.z, 1e-6);
  return { root: group, size: size.toArray().map(v => Math.round(v * 1000) / 1000), scale: PROP_SIDE / longest };
}

// --- Stages ----------------------------------------------------------------------------------------
// A stage: in metres (an FBX in centimetres, or anything taller than 60 units, is taken as centimetres), and
// raised or lowered so the floor under the middle (the first surface straight down from above it) is at 0.
// A model built away from its origin is moved over it.
export function stageFromModel(group) {
  let box = new THREE.Box3().setFromObject(group);
  const height = box.max.y - box.min.y;
  const scale = height > 60 ? 0.01 : 1;
  group.scale.setScalar(scale);
  group.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(group);
  const mid = box.getCenter(new THREE.Vector3());
  const offset = new THREE.Vector3();
  if (box.min.x > 0 || box.max.x < 0 || box.min.z > 0 || box.max.z < 0) offset.set(-mid.x, 0, -mid.z);
  const ray = new THREE.Raycaster(new THREE.Vector3(-offset.x, box.max.y + 1, -offset.z), new THREE.Vector3(0, -1, 0));
  const hit = ray.intersectObject(group, true).find(h => h.face && h.face.normal.clone().transformDirection(h.object.matrixWorld).y > 0.5);
  offset.y = -(hit ? hit.point.y : box.min.y);
  const root = new THREE.Group();
  group.position.copy(offset);
  root.add(group);
  root.updateMatrixWorld(true);
  const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  return { root, radius: Math.max(size.x, size.z) / 2 };
}

// --- Thumbnails ------------------------------------------------------------------------------------
// A small preview for the catalogue / gallery, drawn once at import on its own little renderer.
export function thumbnail(object, { width = 192, height = 192, stage = false } = {}) {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: !stage, preserveDrawingBuffer: true });
  try {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    if (stage) scene.background = new THREE.Color("#cfd6e6");
    const shown = object.clone();
    if (stage) eachMaterial(shown, matcapMaterial);
    scene.add(shown);
    const box = new THREE.Box3().setFromObject(shown), sphere = box.getBoundingSphere(new THREE.Sphere());
    sphere.radius = Math.max(sphere.radius, 1e-3); // a model with no size still gets a working camera
    const camera = new THREE.PerspectiveCamera(stage ? 50 : 30, width / height, sphere.radius / 100, sphere.radius * 100);
    const dir = stage ? new THREE.Vector3(0.0, 0.55, 1) : new THREE.Vector3(0.75, 0.55, 1);
    const dist = sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * (stage ? 0.75 : 1.02);
    camera.position.copy(sphere.center).addScaledVector(dir.normalize(), dist);
    camera.lookAt(stage ? new THREE.Vector3(sphere.center.x, Math.max(0, box.min.y), sphere.center.z) : sphere.center);
    renderer.render(scene, camera);
    if (stage) shown.traverse(o => { if (o.isMesh) [o.material].flat().forEach(m => m.dispose()); }); // its matcap copies
    return canvas.toDataURL("image/webp", 0.85);
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
