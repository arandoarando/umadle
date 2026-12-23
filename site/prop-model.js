// Loads a free-mode prop (props/lib/<id>.glb, built by tools/props_lib.py) as a plain static
// object. The GLBs carry a one-bone skin (the game meshes are skinned); its rest pose is the
// identity, so each skinned mesh becomes an ordinary mesh with the same geometry, which clones
// cheaply (a cloned SkinnedMesh would share its skeleton). Used by props.js and prop-thumbs.html.
import * as THREE from "three";
import { assetUrl } from "./asset-v.js?v=38d89f23";

export const PROP_DIR = "props/lib/";

export function propObject(gltfScene) {
  const out = new THREE.Group();
  gltfScene.updateMatrixWorld(true);
  gltfScene.traverse(o => {
    if (!o.isMesh) return;
    const geometry = o.geometry;
    geometry.deleteAttribute("skinIndex");
    geometry.deleteAttribute("skinWeight");
    for (const m of [o.material].flat()) {
      m.side = THREE.DoubleSide; // thin game props (paper, leaves, fans) are often single sheets
      m.toneMapped = false;
    }
    const mesh = new THREE.Mesh(geometry, o.material);
    mesh.name = o.name;
    mesh.applyMatrix4(o.matrixWorld);
    out.add(mesh);
  });
  return out;
}

const templates = new Map();
// One template per prop id; callers clone it (meshes share geometry and materials).
export function propTemplate(loader, id) {
  if (!templates.has(id)) {
    templates.set(id, loader.loadAsync(assetUrl(PROP_DIR + encodeURIComponent(id) + ".glb"))
      .then(gltf => propObject(gltf.scene))
      .catch(err => { templates.delete(id); throw err; }));
  }
  return templates.get(id);
}
