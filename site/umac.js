// Loads models and .umac animations written by tools/convert.py.
import * as THREE from "three";
import { assetUrl } from "./asset-v.js?v=38d89f23";
export { assetUrl };

// Face locators hold atlas cell numbers: blending two dances' cells (a crossfade) would flick
// through every expression in between. Typed "bool", the mixer takes the stronger dance's cell
// instead (it switches halfway through the fade). Ear weights still blend. A subclass, so clones keep it.
class FaceCellTrack extends THREE.NumberKeyframeTrack {}
FaceCellTrack.prototype.ValueTypeName = "bool";
const TRACKS = { position: THREE.VectorKeyframeTrack, scale: THREE.VectorKeyframeTrack, quaternion: THREE.QuaternionKeyframeTrack };
const FACE_LOCATORS = ["Eye_L_Ctrl", "Eye_R_Ctrl", "Mayu_L_Ctrl", "Mayu_R_Ctrl", "Mouth_Ctrl", "Cheek_Ctrl"];
const EAR_BONES = ["Ear_01", "Ear_02", "Ear_03"];
export const EXPRESSIONS = {
  "Auto": null,
  "Neutral": [0, 0, 1, 0],
  "Smile": [0, 0, 0, 1],
  "Open Smile": [0, 0, 0, 2],
  "Closed-Eye Smile": [9, 9, 0, 1],
  "Happy": [9, 9, 0, 2],
  "Beam": [9, 9, 0, 17],
  "Starry-Eyed": [12, 12, 0, 2],
  "Wink": [9, 0, 0, 1],
  "Cool": [2, 2, 4, 8],
  "Cool Wink": [9, 2, 4, 6],
  "Hype": [7, 7, 0, 9],
  "Cute": [0, 0, 1, 15],
  "Confident": [0, 0, 5, 1],
  "Serious": [6, 6, 4, 1],
  "Determined": [6, 6, 5, 1],
  "Fired Up": [7, 7, 5, 7],
  "Surprised": [1, 1, 7, 0],
  "Shocked": [1, 1, 7, 5],
  "Flustered": [12, 12, 2, 11],
  "Wry Smile": [9, 9, 2, 1],
  "Nervous Laugh": [9, 9, 2, 2],
  "Dizzy": [14, 14, 3, 11],
  "Dizzy Happy": [14, 14, 8, 17],
  "Dizzy Grin": [14, 14, 8, 9],
  "Hungry": [13, 13, 0, 12],
  "Pout": [11, 11, 5, 10],
  "Sleepy": [10, 10, 1, 12],
  "Sleeping": [10, 10, 1, 2],
  "Angry": [2, 2, 5, 3],
  "Furious": [2, 2, 5, 5],
  "Annoyed": [2, 2, 5, 8],
  "Glare": [6, 6, 5, 3],
  "Scowl": [6, 6, 5, 4],
  "Troubled": [2, 2, 2, 3],
  "Worried": [2, 2, 2, 4],
  "Wincing": [7, 7, 2, 3],
  "Sad": [2, 2, 3, 3],
  "Crying": [2, 2, 3, 13],
  "Hurt": [6, 6, 2, 3],
  "Heartbroken": [6, 6, 2, 13],
  "Downcast": [3, 3, 2, 4],
  "Dejected": [3, 3, 2, 13],
};
// The distinct eye (both eyes and brows) and mouth cells across EXPRESSIONS, each keyed for its preview
// image (thumbs/face-parts/eyes-<l>-<r>-<brows>.webp, mouth-<cell>.webp) and named after the first
// expression that uses it: { eyes: Map(key -> name), mouths: Map(key -> name) }.
export const eyesKey = name => EXPRESSIONS[name]?.slice(0, 3).join("-") ?? null;
export const mouthKey = name => EXPRESSIONS[name]?.[3] ?? null;
// The whole face (Expression's picker): every cell, so each expression has its own
// (thumbs/face-parts/face-<eyeL>-<eyeR>-<brows>-<mouth>.webp).
export const faceKey = name => EXPRESSIONS[name]?.join("-") ?? null;
export function faceKeys() {
  const eyes = new Map(), mouths = new Map();
  for (const name of Object.keys(EXPRESSIONS)) {
    if (!EXPRESSIONS[name]) continue;
    if (!eyes.has(eyesKey(name))) eyes.set(eyesKey(name), name);
    if (!mouths.has(String(mouthKey(name)))) mouths.set(String(mouthKey(name)), name);
  }
  return { eyes, mouths };
}
const expressionParts = { Eye_L_Ctrl: 0, Eye_R_Ctrl: 1, Mayu_L_Ctrl: 2, Mayu_R_Ctrl: 2, Mouth_Ctrl: 3 };
// These Tall head variants put eyewear on a separate primitive that shares the opaque hair atlas.
// Keep tinted lenses and visors stronger than clear glasses. Other Alpha0 pieces include hair.
const LENS_OPACITY = {
  "1017_90": 0.18, "1023_02": 0.38, "1032_02": 0.18, "1047_00": 0.18, "1047_01": 0.18, "1047_23": 0.18,
  "1050_16": 0.18, "1063_00": 0.18, "1063_10": 0.18, "1087_90": 0.18, "1093_23": 0.18, "1103_00": 0.34,
  "1105_23": 0.18, "1111_00": 0.18, "1119_00": 0.32, "1119_46": 0.24, "9049_00": 0.18,
};

// Applies what glTF can't express (marked in extras by convert.py) and sets up the face:
// clips drive invisible locator objects, and root.userData.updateFace() turns them into
// expression atlas offsets and ear poses. Call it after every mixer.update()/setTime().
const noEulerSync = () => {};
export function prepareModel(root) {
  const face = [];
  const tails = [];
  let headId = null;
  root.traverse(o => {
    // Bones are only ever turned by their quaternions (the mixer, springs, face, head tracking), and
    // nothing reads their Euler `rotation`: three.js would otherwise recompute it on every quaternion
    // write, a few times per bone per frame (a tenth of the frame with a crowd on stage).
    if (o.isBone) o.quaternion._onChange(noEulerSync);
    // GLTFLoader gives each tail primitive its own skinned mesh, with the outline as its child.
    if (o.isMesh && /^mtl_m?tail\d/i.test(o.material?.name)) tails.push([o, o.visible]);
    for (const m of [o.material ?? []].flat()) {
      if (!headId) {
        const hm = /^mtl_(chr\d{4}_\d{2})_(?:face|eye)$/.exec(m.name);
        if (hm) headId = hm[1];
      }
      if (m.userData.blend === "multiply") {
        Object.assign(m, { blending: THREE.MultiplyBlending, premultipliedAlpha: true, transparent: true, depthWrite: false });
        o.renderOrder = 1;
      }
      const lens = /^mtl_chr(\d{4}_\d{2})_hair_Alpha0$/.exec(m.name);
      const opacity = lens ? LENS_OPACITY[lens[1]] : undefined;
      if (opacity !== undefined) {
        Object.assign(m, { transparent: true, opacity, depthWrite: false });
        o.renderOrder = 2;
      }
      if (m.userData.depthPull) {
        // Tall brows: drawn over the fringe by testing depth as if they sat this much nearer the camera.
        const pull = m.userData.depthPull.toFixed(4);
        m.onBeforeCompile = s => {
          s.vertexShader = s.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
            vec4 pulledClip = projectionMatrix * vec4(mvPosition.xy, min(mvPosition.z + ${pull}, -0.001), 1.0);
            gl_Position.z = pulledClip.z / pulledClip.w * gl_Position.w;`);
        };
        m.customProgramCacheKey = () => `depthPull${pull}`;
      }
      if (m.userData.faceLocator && m.map) {
        m.map = m.map.clone(); // each part scrolls its own offset over the shared atlas
        face.push({ material: m, ...m.userData });
      }
    }
  });

  const earTargets = root.userData.earTargets ?? {};
  const locator = name => {
    const o = new THREE.Object3D();
    o.name = name;
    root.add(o);
    return o;
  };
  const locators = Object.fromEntries(FACE_LOCATORS.map(n => [n, locator(n)]));
  const ears = ["L", "R"].map(side => ({
    bones: EAR_BONES.map(b => root.getObjectByName(`${b}_${side}`)),
    weights: Object.keys(earTargets).map(type => ({
      locator: locator(`Ear_${side}__${type}`),
      poses: EAR_BONES.map(b => earTargets[type][`${b}_${side}`]),
      value: NaN,
    })),
    pose: EAR_BONES.map(() => new THREE.Quaternion()),
  }));
  const earRoots = ["L", "R"].map(side => root.getObjectByName(`Sp_He_Ear0_${side}_00`)
    ?? root.getObjectByName(`Ear_01_${side}`)).filter(Boolean)
    .map(bone => ({ bone, scale: bone.scale.clone() }));
  let earsHidden = false, earSize = 1, earPulse = 1;
  const scaleEars = () => {
    for (const { bone, scale } of earRoots) bone.scale.copy(scale).multiplyScalar(earsHidden ? 0.001 : earSize * earPulse);
  };
  root.userData.setEarsHidden = hidden => { earsHidden = hidden; scaleEars(); };
  root.userData.setEarSize = size => { earSize = size; scaleEars(); };
  // A short perk of the ears (petting): 1 is rest.
  root.userData.setEarPulse = f => { if (f !== earPulse) { earPulse = f; scaleEars(); } };
  root.userData.setTailHidden = hidden => {
    for (const [mesh, visible] of tails) mesh.visible = visible && !hidden;
  };
  // Which atlas cell each face part shows. In order: a passing reaction (petting, a pose), then the
  // separate Eyes / Mouth choices, then the whole-face Expression, then the dance's own animation.
  // userData.faceParts = { eyes, mouth } names from EXPRESSIONS; eyes covers the eyes and brows.
  const expressionCell = name => {
    const part = expressionParts[name], ud = root.userData;
    const react = ud.react && ud.react.until > performance.now() ? EXPRESSIONS[ud.react.expr] : null;
    const own = part === 3 ? ud.faceParts?.mouth : ud.faceParts?.eyes;
    return react?.[part] ?? EXPRESSIONS[own]?.[part] ?? EXPRESSIONS[ud.expression]?.[part]
      ?? Math.max(0, Math.round(locators[name].position.x));
  };

  // Full-size (tall) heads have no atlas: each atlas cell maps to facial bone offsets (tools/tall.py).
  // Eyes and brows list right then left; the mouth has one side.
  const targets = root.userData.facialTargets;
  const rig = [];
  if (targets) {
    const parts = [["eye", 1, "Eye_L_Ctrl"], ["eye", 0, "Eye_R_Ctrl"], ["brow", 1, "Mayu_L_Ctrl"],
                   ["brow", 0, "Mayu_R_Ctrl"], ["mouth", 0, "Mouth_Ctrl"]];
    for (const [part, side, loc] of parts) {
      const bones = new Map();
      const seen = new Set();
      for (const cell of Object.values(targets[part]))
        for (const [name] of cell[side] ?? []) {
          if (seen.has(name)) continue;
          seen.add(name);
          const b = root.getObjectByName(name);
          if (b)
            bones.set(name, { bone: b, p: b.position.clone(), q: b.quaternion.clone(), s: b.scale.clone() });
        }
      if (part === "eye") {
        // Capture rest poses for all eye/eyelash bones so EyeHideA (loaded lazily for Dizzy) restores cleanly.
        const suffix = side === 1 ? "_L" : "_R";
        root.traverse(b => {
          if (b.isBone && !seen.has(b.name) && b.name.endsWith(suffix) && /^(?:Eye|Eyelashes|M_Tear)_/.test(b.name)) {
            seen.add(b.name);
            bones.set(b.name, { bone: b, p: b.position.clone(), q: b.quaternion.clone(), s: b.scale.clone() });
          }
        });
      }
      rig.push({ part, cells: targets[part], side, loc, bones, shown: -1, hideTag: 0 });
    }
  }
  // Tall heads have no swirl eyes: Dizzy (atlas cell 14) hides the real eyes with EyeHideA and
  // places the game's dizzy spiral over each eye locator instead.
  const swirls = targets ? ["L", "R"].map(side => {
    const eye = root.getObjectByName(`Eye_locator_${side}`);
    if (!eye) return null;
    const mesh = new THREE.Mesh(swirlGeometry(), new THREE.MeshBasicMaterial({
      map: swirlTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4,
    }));
    mesh.name = `DizzySwirl_${side}`;
    mesh.scale.x = side === "R" ? -1 : 1;
    mesh.renderOrder = 3;
    mesh.visible = false;
    mesh.userData.side = side === "L" ? 1 : -1;
    mesh.userData.ctrl = `Eye_${side}_Ctrl`;
    eye.add(mesh);
    return mesh;
  }).filter(Boolean) : [];
  const tmpQ = new THREE.Quaternion();
  function poseFace(r) {
    const i = expressionCell(r.loc);
    const useHide = r.part === "eye" && i === 14 && headId;
    if (useHide && !eyeHideData && (i !== r.shown || performance.now() >= eyeHideRetryAt)) loadEyeHide();
    const hideRows = useHide ? eyeHideFor(headId, r.side) : null;
    const hideTag = hideRows ? 1 : 0;
    if (i === r.shown && hideTag === r.hideTag) return;
    r.shown = i;
    r.hideTag = hideTag;
    for (const b of r.bones.values()) { b.bone.position.copy(b.p); b.bone.quaternion.copy(b.q); b.bone.scale.copy(b.s); }
    for (const [name, dx, dy, dz, rx = 0, ry = 0, rz = 0, sx = 0, sy = 0, sz = 0] of hideRows ?? r.cells[i]?.[r.side] ?? []) {
      const b = r.bones.get(name);
      if (!b) continue;
      b.bone.position.set(b.p.x + dx, b.p.y + dy, b.p.z + dz);
      if (rx || ry || rz) b.bone.quaternion.copy(b.q).multiply(fromMayaEuler(euler.set(rx, ry, rz), tmpQ));
      if (sx || sy || sz) b.bone.scale.set(b.s.x + sx, b.s.y + sy, b.s.z + sz);
    }
  }

  const euler = new THREE.Vector3(), tmpEar = new THREE.Vector3();
  root.userData.updateFace = () => {
    for (const f of face) {
      const i = expressionCell(f.faceLocator);
      if (i === f.shown) continue;
      f.shown = i;
      f.material.map.offset.set(f.cell[0] * (i % f.perRow), f.cell[1] * Math.floor(i / f.perRow));
    }
    for (const r of rig) poseFace(r);
    for (const s of swirls) s.visible = expressionCell(s.userData.ctrl) === 14;
    for (const ear of ears) {
      let changed = false;
      for (const weight of ear.weights) {
        const value = weight.locator.position.x;
        if (weight.value !== value) {
          weight.value = value;
          changed = true;
        }
      }
      if (changed) {
        for (let k = 0; k < ear.pose.length; k++) {
          if (!ear.bones[k]) continue;
          euler.set(0, 0, 0);
          for (const { value, poses } of ear.weights) {
            const e = poses[k];
            if (value && e) euler.addScaledVector(tmpEar.set(e[0], e[1], e[2]), value);
          }
          fromMayaEuler(euler, ear.pose[k]);
        }
      }
      // The mixer may also target these bones, so reapply the pose even at constant weights.
      for (let k = 0; k < ear.pose.length; k++) ear.bones[k]?.quaternion.copy(ear.pose[k]);
    }
  };
  root.userData.isDizzy = () => targets ? (expressionCell("Eye_L_Ctrl") === 14 || expressionCell("Eye_R_Ctrl") === 14) : false;
  root.userData.waitDizzyAssets = () => Promise.all([loadEyeHide(), (swirlTexture(), swirlPromise)]);
  root.userData.updateCloth = createCloth(root);
  return root;
}

// Keep one parsed GLB for each outfit in use. Geometry and texture sources are immutable.
// Each dancer owns her bones, morph weights, materials and face-atlas offsets.
const outfitOwners = new WeakMap();
const outfitResources = new WeakSet();

export function createOutfitLoader(loader) {
  const outfits = new Map();
  return async function loadOutfit(url, onProgress) {
    let entry = outfits.get(url);
    if (!entry) {
      entry = {
        uses: 0,
        root: null,
        release() {
          if (--this.uses > 0) return;
          outfits.delete(url);
          if (this.root) disposeTree(this.root, true);
        },
      };
      entry.ready = loader.loadAsync(assetUrl(url), onProgress).then(({ scene }) => {
        scene.traverse(o => {
          if (o.geometry) outfitResources.add(o.geometry);
          for (const m of [o.material ?? []].flat()) {
            for (const value of Object.values(m)) if (value?.isTexture) outfitResources.add(value);
          }
        });
        // Scene extras are read-only input to prepareModel. Keep them out of Object3D.clone's
        // deep copy, especially the Tall facial pose tables.
        entry.extras = scene.userData;
        scene.userData = {};
        entry.root = scene;
      });
      outfits.set(url, entry);
    }
    entry.uses++;
    try {
      await entry.ready;
      const scene = cloneOutfit(entry.root);
      Object.assign(scene.userData, entry.extras);
      outfitOwners.set(scene, entry);
      return { scene };
    } catch (error) {
      entry.release();
      throw error;
    }
  };
}

function cloneOutfit(template) {
  const copies = new Map(), skeletons = new Map(), materials = new Map();
  const copy = source => {
    const part = source.clone(false);
    copies.set(source, part);
    for (const child of source.children) part.add(copy(child));
    return part;
  };
  const root = copy(template);
  const material = original => {
    if (!materials.has(original)) materials.set(original, original.clone());
    return materials.get(original);
  };
  for (const [source, part] of copies) {
    if (source.material) part.material = Array.isArray(source.material) ? source.material.map(material) : material(source.material);
    if (!source.isSkinnedMesh) continue;
    const skin = source.skeleton;
    if (!skeletons.has(skin)) {
      skeletons.set(skin, new THREE.Skeleton(skin.bones.map(bone => copies.get(bone)), skin.boneInverses));
    }
    part.bind(skeletons.get(skin), source.bindMatrix);
  }
  return root;
}

// Frees a model's GPU memory once it's off the stage: three.js keeps every geometry, material,
// texture and skeleton until it's disposed, so a model that's only removed from the scene stays in
// video memory for good. Takes everything under `root`, its outline hulls included, each once
// (the hulls share their part's texture and skeleton).
export function disposeModel(root) {
  disposeTree(root, false);
}

function disposeTree(root, shared) {
  const seen = new Set();
  const owners = [];
  const bitmaps = new Set();
  const free = x => {
    if (!x || seen.has(x) || (!shared && outfitResources.has(x))) return;
    seen.add(x);
    if (shared && x.isTexture && typeof ImageBitmap !== "undefined" && x.image instanceof ImageBitmap) bitmaps.add(x.image);
    x.dispose();
  };
  root.traverse(o => {
    const owner = outfitOwners.get(o);
    if (owner) {
      outfitOwners.delete(o);
      owners.push(owner);
    }
    free(o.geometry);
    free(o.skeleton);
    for (const m of [o.material ?? []].flat()) {
      for (const v of Object.values(m)) if (v?.isTexture) free(v);
      free(m);
    }
  });
  for (const bitmap of bitmaps) bitmap.close();
  for (const owner of owners) owner.release();
}

// Draws a mini's (or the jukebox's) cel outline the way the game does, as an inverted hull:
// each part again, back faces only, pushed out along its normals (averaged where the mesh has
// hard edges, so the hull doesn't split) and coloured as a darker shade of the texture
// beneath. The face's eyes, brows, mouth and blush, and the jukebox's shadow, don't get one.
// `width` is in model units. `glow` ({ glow, glowColor } uniforms, shared by whoever passes them)
// tints it toward glowColor by glow (0-1): the stage effects' beat pulse (stage.js).
// The face's own outline is drawn only outside the face: the face and its eyes, brows and mouth
// mark their pixels in the stencil buffer (each uma with her own number), and her face outline
// skips them. Otherwise, seen from above or below, the face folding over its recessed mouth and
// eyes drew a stray line across them. It still edges her jaw against her body, hair, the stage or
// another uma's face. (A renderer made without a stencil buffer just draws it everywhere, as before.)
let faceStencil = 0;
const FACE_PART = /_(face|mouth|eye|mayu)/i;

class OutlineMesh extends THREE.SkinnedMesh {
  updateMatrixWorld(force) {
    if (this.parent?.matrixWorld === this.matrixWorld) return;
    super.updateMatrixWorld(force);
  }

  computeBoundingSphere() {
    // The hull is this mesh's child with the same geometry, bind pose and skeleton.
    // Its shader expands the vertices later, after Three's frustum test.
    if (!this.parent?.isSkinnedMesh) return super.computeBoundingSphere();
    if (!this.parent.boundingSphere) this.parent.computeBoundingSphere();
    this.boundingSphere = this.parent.boundingSphere;
  }
}

export const OUTLINE_WIDTH = 0.0045;
export const TALL_OUTLINE_WIDTH = 0.0027; // 40% thinner for tall models

export function addOutline(root, width = OUTLINE_WIDTH, glow = null) {
  const parts = [], faceParts = [];
  root.traverse(o => {
    const m = o.material;
    if (o.isMesh && !Array.isArray(m) && FACE_PART.test(m.name) && !m.transparent) faceParts.push(m);
    if (!o.isSkinnedMesh || Array.isArray(m) || !m.map || m.userData.faceLocator || m.userData.blend ||
        m.alphaTest > 0 || m.transparent || /mouth|eye|mayu/i.test(m.name)) return;
    parts.push(o);
  });
  const stencilRef = faceStencil = faceStencil % 255 + 1;
  for (const m of faceParts) {
    Object.assign(m, { stencilWrite: true, stencilRef, stencilFunc: THREE.AlwaysStencilFunc,
                       stencilZPass: THREE.ReplaceStencilOp });
  }
  const selectOutline = root.userData.selectOutline = {
    width: { value: 0 },
    glow: { value: 0 },
    color: { value: new THREE.Color(0xff4fa0) },
  };
  root.userData.outlineWidth = width;
  const hulls = root.userData.outlineHulls = [];
  for (const o of parts) {
    const geometry = o.geometry;
    if (!geometry.hasAttribute("outlineNormal")) geometry.setAttribute("outlineNormal", smoothNormals(geometry));
    const material = new THREE.MeshBasicMaterial({ map: o.material.map, side: THREE.BackSide });
    material.onBeforeCompile = shader => {
      shader.uniforms.outlineWidth = { value: width };
      shader.uniforms.selectWidth = selectOutline.width;
      shader.uniforms.glow = glow?.glow ?? { value: 0 };
      shader.uniforms.glowColor = glow?.glowColor ?? { value: new THREE.Color() };
      shader.uniforms.selectGlow = selectOutline.glow;
      shader.uniforms.selectColor = selectOutline.color;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec3 outlineNormal;\nuniform float outlineWidth;\nuniform float selectWidth;")
        .replace("#include <beginnormal_vertex>", "vec3 objectNormal = outlineNormal;")
        .replace("#include <project_vertex>", `#include <project_vertex>
          vec3 outward = normalize(normalMatrix * objectNormal);
          mvPosition.xy += outward.xy * (outlineWidth + selectWidth);
          gl_Position = projectionMatrix * mvPosition;`);
      // A darker, richer shade of the colour under it, as in-game (not plain black).
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float glow;\nuniform vec3 glowColor;\nuniform float selectGlow;\nuniform vec3 selectColor;")
        .replace("#include <map_fragment>",
                 "#include <map_fragment>\ndiffuseColor.rgb = mix(mix(diffuseColor.rgb * diffuseColor.rgb * 0.45, glowColor, glow), selectColor, selectGlow);");
    };
    const hull = new OutlineMesh(outlinedGeometry(geometry), material);
    if (FACE_PART.test(o.material.name)) {
      Object.assign(material, { stencilWrite: true, stencilRef, stencilFunc: THREE.NotEqualStencilFunc });
      hull.renderOrder = 1; // after the face and its parts have marked the stencil
    }
    hull.bind(o.skeleton, o.bindMatrix);
    // The child stays at the part's origin. Keep the exact matrices the parent has
    // already composed and inverted, including during each spring pose update.
    hull.matrixWorld = o.matrixWorld;
    hull.bindMatrixInverse = o.bindMatrixInverse;
    hull.frustumCulled = o.frustumCulled;
    hull.name = `${o.name} outline`;
    hull.userData.outline = true;
    o.add(hull);
    hulls.push(hull);
  }
  return root;
}

// The game outlines only vertices whose colour has green (tools/mini.py writes it as _OUTLINE):
// inner layers, like a flared hem's lining, have none, and their back faces would show through.
function outlinedGeometry(geometry) {
  const mask = geometry.attributes._outline, index = geometry.index;
  if (!mask || !index) return geometry;
  const kept = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (mask.getX(a) > 0 && mask.getX(b) > 0 && mask.getX(c) > 0) kept.push(a, b, c);
  }
  if (kept.length === index.count) return geometry;
  const hull = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geometry.attributes)) hull.setAttribute(name, attr);
  hull.morphAttributes = geometry.morphAttributes;
  hull.morphTargetsRelative = geometry.morphTargetsRelative;
  hull.setIndex(kept);
  return hull;
}

// Normals averaged over every vertex at the same position (zero-string typed-array hash table).
function smoothNormals(geometry) {
  const pos = geometry.attributes.position, nrm = geometry.attributes.normal;
  const n = pos.count;
  // Power-of-two open-addressed table (load factor <= 0.5).
  let cap = 16;
  while (cap < n * 2) cap <<= 1;
  const mask = cap - 1;
  const used = new Uint8Array(cap);
  const kx = new Int32Array(cap), ky = new Int32Array(cap), kz = new Int32Array(cap);
  const sx = new Float32Array(cap), sy = new Float32Array(cap), sz = new Float32Array(cap);
  const slotOf = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const qx = Math.round(pos.getX(i) * 10000);
    const qy = Math.round(pos.getY(i) * 10000);
    const qz = Math.round(pos.getZ(i) * 10000);
    let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
    while (used[h] && (kx[h] !== qx || ky[h] !== qy || kz[h] !== qz)) h = (h + 1) & mask;
    if (!used[h]) { used[h] = 1; kx[h] = qx; ky[h] = qy; kz[h] = qz; }
    sx[h] += nrm.getX(i); sy[h] += nrm.getY(i); sz[h] += nrm.getZ(i);
    slotOf[i] = h;
  }
  // Normalize each unique bucket once, then write out.
  for (let h = 0; h < cap; h++) {
    if (!used[h]) continue;
    const len = Math.hypot(sx[h], sy[h], sz[h]);
    if (len > 0) { sx[h] /= len; sy[h] /= len; sz[h] /= len; }
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const h = slotOf[i], o = i * 3;
    out[o] = sx[h]; out[o + 1] = sy[h]; out[o + 2] = sz[h];
  }
  return new THREE.BufferAttribute(out, 3);
}

// Sets up a jukebox from tools/props.py: multiply-blended shadow, and the lamp tube redone as the
// game draws it, a lamp colour texture scrolling through a mask over the dark tube. Lamp 0 is
// unlit; 1-5 are orange, blue, lime, cyan, pink. Returns setLamp(n) to change it later.
// The lamp scrolls with the clock unless root.userData.lampScroll (0-1) is set, and shines
// root.userData.lampBoost times as bright (1 if unset).
export const LAMP_PERIOD_MS = 4000;

export function prepareJukebox(root, lamp = 5, dir = "props/") {
  prepareModel(root);
  const texLoader = new THREE.TextureLoader();
  const load = (name, repeat = false) => {
    const t = texLoader.load(dir + name);
    t.flipY = false; // glTF convention, as the model's own textures
    t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };
  // Only fetch the active lamp texture at startup; the other 5 load on demand when switched.
  const lamps = new Array(6);
  const lampTex = idx => lamps[idx] ??= load(`jukebox_lamp_${idx}.png`, true);
  const uniforms = { lampMap: { value: null }, maskMap: { value: load("jukebox_mask.png") },
                     glassMap: { value: load("jukebox_glass.png") }, lampOn: { value: 1 }, scroll: { value: 0 }, boost: { value: 1 },
                     lampMode: { value: 0 }, lampTint: { value: new THREE.Color("#ff6fb5") } };
  let lampAt = null;
  root.traverse(o => {
    if (!o.material?.userData.jukeboxLamp) return;
    o.material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = "uniform sampler2D lampMap, maskMap, glassMap; uniform float lampOn, scroll, boost, lampMode; uniform vec3 lampTint;\n" +
        shader.fragmentShader.replace("#include <map_fragment>", `
          vec3 base = texture2D(map, vMapUv).rgb;
          float lampV = vMapUv.y + scroll;
          vec3 texLight = texture2D(lampMap, vec2(vMapUv.x, lampV)).rgb;
          float lampWave = 0.5 - 0.5 * cos(lampV * 6.2831853);
          vec3 customLight = mix(lampTint * 0.72, mix(lampTint, vec3(1.0), 0.55), lampWave);
          vec3 rb = clamp(abs(mod(lampV * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
          vec3 rainbowLight = pow(mix(rb, vec3(1.0), 0.25), vec3(2.2));
          vec3 activeLight = lampMode < 0.5 ? texLight : lampMode < 1.5 ? customLight : rainbowLight;
          vec3 light = mix(texture2D(glassMap, vMapUv).rgb * 0.5, activeLight, lampOn);
          diffuseColor.rgb *= base + light * boost * texture2D(maskMap, vMapUv).rgb;`);
    };
    o.onBeforeRender = () => {
      // Without a beat the lamp drifts on from wherever it last was, so losing the beat grid doesn't jump it.
      const now = performance.now();
      uniforms.scroll.value = root.userData.lampScroll ?? (uniforms.scroll.value + (now - (lampAt ?? now)) / LAMP_PERIOD_MS) % 1;
      lampAt = now;
      uniforms.boost.value = root.userData.lampBoost ?? 1;
    };
  });
  function apply(n) {
    if (n === "rainbow") {
      uniforms.lampMap.value ??= lampTex(5);
      uniforms.lampMode.value = 2;
      uniforms.lampOn.value = 1;
    } else if (typeof n === "string") {
      uniforms.lampMap.value ??= lampTex(5);
      uniforms.lampTint.value.set(n);
      uniforms.lampMode.value = 1;
      uniforms.lampOn.value = 1;
    } else {
      const idx = n >= 0 && n < 6 ? n : 0;
      uniforms.lampMap.value = lampTex(idx);
      uniforms.lampMode.value = 0;
      uniforms.lampOn.value = idx > 0 ? 1 : 0;
    }
  }
  apply(lamp);
  return apply;
}

// The jukebox's jacket panel, which in the game shows the playing song's cover. Returns
// setCover(texture), null putting back the model's own crest; the last cover set is disposed.
export function prepareJacket(root) {
  let jacket;
  root.traverse(o => { if (o.material?.name === "mtl_env_home10001_add003_000_jukebox01") jacket = o.material; });
  if (!jacket) return () => {};
  const crest = jacket.map;
  return cover => {
    const next = cover ?? crest;
    if (jacket.map === next) return;
    if (jacket.map !== crest) jacket.map.dispose();
    jacket.map = next;
    jacket.needsUpdate = true;
  };
}

// A song's cover for setCover: art/<song without extension>.jpg (tools/album_art.py), or null
// if it fails to load.
const coverLoader = new THREE.TextureLoader();
export function loadCoverUrl(url) {
  if (!url) return Promise.resolve(null);
  return new Promise(resolve => {
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; resolve(null); }, 3500);
    coverLoader.loadAsync(url).then(texture => {
      clearTimeout(timer);
      if (timedOut) { texture.dispose(); return; }
      texture.flipY = false; // glTF convention, as the crest it replaces
      texture.colorSpace = THREE.SRGBColorSpace;
      resolve(texture);
    }, () => { clearTimeout(timer); resolve(null); });
  });
}
export function loadCover(song, dir = "art/") {
  return loadCoverUrl(dir + encodeURIComponent(song.replace(/\.[^.]+$/, "")) + ".jpg");
}

// The jukebox's floating music notes (pfb_eff_jukebox_01_02), as a pure function of time so a
// recording of one `period` loops seamlessly. Like the game's particles: 2 a second, born on a
// ring (here an ellipse, `radius` {x, y}, to spread them beside the uma rather than above),
// living 3-4 s, drifting outward (plus a gentle rise) with a wobble, growing slowly then
// shrinking away; each a random one of three notes, a coloured outline behind a pale fill.
// Returns { group, render(seconds, bop), setColor(color), setBeat(beat), setFestive(on) }: `bop` (0-1) swells
// every note for a beat pulse, and setBeat({ period, offset }) moves each note's birth onto the
// nearest beat (offset: when one falls, on render's clock), null putting them back.
const NOTE_RATE = 2, NOTE_DRIFT = 0.1, NOTE_RISE = 0.03;
const NOTE_SIZE = [[0, 0], [0.856, 0.662], [1, 0]]; // size over life
const NOTE_WOBBLE = [ // vertical velocity over life; each note picks a blend of the two
  [[0, 0], [0.079, 0.129], [0.167, -0.114], [0.253, 0.064], [0.356, -0.036], [0.479, 0.21], [0.601, -0.188], [0.707, 0.12], [0.834, -0.101], [1, 0]],
  [[0, 0], [0.108, 0.277], [0.189, -0.208], [0.273, 0.185], [0.379, -0.082], [0.488, 0.308], [0.641, -0.233], [0.754, 0.296], [0.88, -0.283], [1, 0.163]],
];

const noteSheets = {};

// The festive notes (xmas.js): two snowflakes and a bell in place of the three notes, drawn here as
// a 2x2 atlas (matching jukebox_notes_outline/fill.png's frame layout) so all notes batch into 2 draws.
let festiveAtlas = null;
function festiveSheets() {
  if (festiveAtlas) return festiveAtlas;
  const drawAtlas = outline => {
    const c = Object.assign(document.createElement("canvas"), { width: 256, height: 256 }), g = c.getContext("2d");
    g.strokeStyle = g.fillStyle = "#fff";
    g.lineCap = g.lineJoin = "round";
    for (let frame = 0; frame < 3; frame++) {
      g.save();
      // Canvas Y=0 is top; UV offset (f%2)*0.5, f<2?0.5:0 maps frames 0,1 to top half, 2 to bottom-left.
      g.translate((frame % 2) * 128 + 64, (frame < 2 ? 0 : 128) + 64);
      if (frame === 1) { // a bell, with its clapper and a bow on top
        const bell = () => {
          g.beginPath();
          g.moveTo(-34, 30); g.quadraticCurveTo(-30, 18, -26, -4); g.quadraticCurveTo(-22, -36, 0, -38);
          g.quadraticCurveTo(22, -36, 26, -4); g.quadraticCurveTo(30, 18, 34, 30); g.closePath();
        };
        bell();
        if (outline) { g.lineWidth = 18; g.stroke(); } else g.fill();
        g.beginPath(); g.arc(0, 36, outline ? 14 : 8, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(0, -42, outline ? 12 : 6, 0, Math.PI * 2); g.fill();
      } else { // a snowflake: six arms with little branches (the second smaller and plainer)
        const arm = frame === 0 ? 42 : 36;
        g.lineWidth = outline ? 20 : 8;
        for (let k = 0; k < 6; k++) {
          g.save();
          g.rotate(k * Math.PI / 3);
          g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -arm);
          g.moveTo(0, -arm * 0.55); g.lineTo(-arm * 0.3, -arm * 0.8); g.moveTo(0, -arm * 0.55); g.lineTo(arm * 0.3, -arm * 0.8);
          if (frame === 0) { g.moveTo(0, -arm * 0.28); g.lineTo(-arm * 0.2, -arm * 0.44); g.moveTo(0, -arm * 0.28); g.lineTo(arm * 0.2, -arm * 0.44); }
          g.stroke();
          g.restore();
        }
      }
      g.restore();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return festiveAtlas = { outline: drawAtlas(true), fill: drawAtlas(false) };
}

const _noteQuadGeo = new THREE.PlaneGeometry(1, 1);

export function createNotes({ color, center, radius = { x: 0.3, y: 0.3 }, period = 60, seed = 1, dir = "props/", festive = false }) {
  let s = seed >>> 0;
  const rand = () => { // mulberry32
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const lerpCurve = (curve, x) => {
    for (let i = 1; i < curve.length; i++)
      if (x <= curve[i][0]) return curve[i - 1][1] + (curve[i][1] - curve[i - 1][1]) * (x - curve[i - 1][0]) / (curve[i][0] - curve[i - 1][0]);
    return curve.at(-1)[1];
  };
  // The wobble is a velocity; integrate it once so position is a lookup.
  const STEPS = 64;
  const wobbleRise = NOTE_WOBBLE.map(c => {
    const out = [0];
    for (let i = 1; i <= STEPS; i++) out.push(out[i - 1] + lerpCurve(c, (i - 0.5) / STEPS) / STEPS);
    return out;
  });

  const count = Math.max(1, Math.round(period * NOTE_RATE));
  const spawns = Array.from({ length: count }, (_, i) => ({
    time: (i + rand() * 0.8) * period / count,
    angle: rand() * Math.PI * 2, r: 0.8 + 0.2 * rand(),
    life: 3 + rand(), size: 0.2 + 0.2 * rand(), frame: Math.floor(rand() * 3), blend: rand(),
  }));
  for (const n of spawns) {
    n.born = n.time;
    n.cosA = Math.cos(n.angle);
    n.sinA = Math.sin(n.angle);
    n.uvX = (n.frame % 2) * 0.5;
    n.uvY = n.frame < 2 ? 0.5 : 0;
  }
  function setBeat(beat) {
    for (const n of spawns)
      n.born = beat ? beat.offset + Math.round((n.time - beat.offset) / beat.period) * beat.period : n.time;
  }

  const sheet = name => noteSheets[dir + name] ??= (() => {
    const t = new THREE.TextureLoader().load(dir + name);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const noteOutlineTex = sheet("jukebox_notes_outline.png"), noteFillTex = sheet("jukebox_notes_fill.png");
  const WHITE = new THREE.Color("#fff"), RAINBOW_PERIOD = 6;
  const rainbowCycle = period / Math.max(1, Math.round(period / RAINBOW_PERIOD));
  let rainbow = color === "rainbow";
  const outlineColor = new THREE.Color(rainbow ? "#ff5fa8" : color), fillColor = outlineColor.clone().lerp(WHITE, 0.8);
  const tmpOutline = new THREE.Color(), tmpFill = new THREE.Color();
  const group = new THREE.Group();

  // Two instanced billboard draw calls (all outlines + all fills) instead of 2 Sprites per note.
  let cap = 32;
  let posArr, uvArr, outColArr, fillColArr;
  let posAttr, uvAttr, outColAttr, fillColAttr;
  const outGeo = new THREE.InstancedBufferGeometry();
  const fillGeo = new THREE.InstancedBufferGeometry();
  for (const geo of [outGeo, fillGeo]) {
    geo.index = _noteQuadGeo.index;
    geo.setAttribute("position", _noteQuadGeo.attributes.position);
    geo.setAttribute("uv", _noteQuadGeo.attributes.uv);
    geo.instanceCount = 0;
  }
  function alloc(n) {
    cap = n;
    posArr = new Float32Array(n * 4);
    uvArr = new Float32Array(n * 2);
    outColArr = new Float32Array(n * 3);
    fillColArr = new Float32Array(n * 3);
    posAttr = new THREE.InstancedBufferAttribute(posArr, 4).setUsage(THREE.DynamicDrawUsage);
    uvAttr = new THREE.InstancedBufferAttribute(uvArr, 2).setUsage(THREE.DynamicDrawUsage);
    outColAttr = new THREE.InstancedBufferAttribute(outColArr, 3).setUsage(THREE.DynamicDrawUsage);
    fillColAttr = new THREE.InstancedBufferAttribute(fillColArr, 3).setUsage(THREE.DynamicDrawUsage);
    outGeo.setAttribute("iPosSize", posAttr);
    outGeo.setAttribute("iUvOff", uvAttr);
    outGeo.setAttribute("iCol", outColAttr);
    fillGeo.setAttribute("iPosSize", posAttr);
    fillGeo.setAttribute("iUvOff", uvAttr);
    fillGeo.setAttribute("iCol", fillColAttr);
  }
  alloc(cap);

  const noteMat = map => new THREE.ShaderMaterial({
    uniforms: { map: { value: map } },
    vertexShader: `attribute vec4 iPosSize; attribute vec2 iUvOff; attribute vec3 iCol;
      varying vec2 vUv; varying vec3 vCol;
      void main() {
        vUv = uv * 0.5 + iUvOff;
        vCol = iCol;
        vec4 mv = modelViewMatrix * vec4(iPosSize.xyz, 1.0);
        vec2 sc = vec2(length(modelViewMatrix[0].xyz), length(modelViewMatrix[1].xyz));
        mv.xy += position.xy * iPosSize.w * sc;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying vec3 vCol;
      void main() {
        vec4 tex = texture2D(map, vUv);
        if (tex.a <= 0.004) discard;
        gl_FragColor = vec4(tex.rgb * vCol, tex.a);
        #include <colorspace_fragment>
      }`,
    depthTest: false, depthWrite: false, transparent: true,
  });
  const outMat = noteMat(noteOutlineTex), fillMat = noteMat(noteFillTex);
  const outMesh = new THREE.Mesh(outGeo, outMat);
  const fillMesh = new THREE.Mesh(fillGeo, fillMat);
  outMesh.frustumCulled = fillMesh.frustumCulled = false;
  outMesh.renderOrder = 20;
  fillMesh.renderOrder = 21;
  group.add(outMesh, fillMesh);

  function setFestive(on) {
    const f = on ? festiveSheets() : null;
    outMat.uniforms.map.value = f ? f.outline : noteOutlineTex;
    fillMat.uniforms.map.value = f ? f.fill : noteFillTex;
  }
  setFestive(festive);

  function render(seconds, bop = 0) {
    let used = 0;
    const rx = radius.x, ry = radius.y, cx = center.x, cy = center.y, cz = center.z;
    const bopMul = 1 + 0.35 * bop;
    const ocr = outlineColor.r, ocg = outlineColor.g, ocb = outlineColor.b;
    const fcr = fillColor.r, fcg = fillColor.g, fcb = fillColor.b;
    for (let si = 0; si < spawns.length; si++) {
      const n = spawns[si];
      for (let age = ((seconds - n.born) % period + period) % period; age < n.life; age += period) {
        if (used >= cap) {
          const oldP = posArr, oldU = uvArr, oldO = outColArr, oldF = fillColArr;
          alloc(cap * 2);
          posArr.set(oldP); uvArr.set(oldU); outColArr.set(oldO); fillColArr.set(oldF);
        }
        const x = age / n.life, idx = Math.min(STEPS, Math.round(x * STEPS));
        const wobble = (wobbleRise[0][idx] * (1 - n.blend) + wobbleRise[1][idx] * n.blend) * n.life;
        const out = n.r + NOTE_DRIFT * age / 0.3;
        const size = n.size * lerpCurve(NOTE_SIZE, x) * bopMul;
        const p4 = used * 4, u2 = used * 2, c3 = used * 3;
        posArr[p4] = cx + n.cosA * out * rx;
        posArr[p4 + 1] = cy + n.sinA * out * ry + NOTE_RISE * age + wobble;
        posArr[p4 + 2] = cz;
        posArr[p4 + 3] = size;
        uvArr[u2] = n.uvX;
        uvArr[u2 + 1] = n.uvY;
        if (rainbow) {
          const h = ((seconds / rainbowCycle + n.angle / (Math.PI * 2) * 0.35) % 1 + 1) % 1;
          tmpOutline.setHSL(h, 0.92, 0.56);
          tmpFill.copy(tmpOutline).lerp(WHITE, 0.8);
          outColArr[c3] = tmpOutline.r; outColArr[c3 + 1] = tmpOutline.g; outColArr[c3 + 2] = tmpOutline.b;
          fillColArr[c3] = tmpFill.r; fillColArr[c3 + 1] = tmpFill.g; fillColArr[c3 + 2] = tmpFill.b;
        } else {
          outColArr[c3] = ocr; outColArr[c3 + 1] = ocg; outColArr[c3 + 2] = ocb;
          fillColArr[c3] = fcr; fillColArr[c3 + 1] = fcg; fillColArr[c3 + 2] = fcb;
        }
        used++;
      }
    }
    outGeo.instanceCount = fillGeo.instanceCount = used;
    outMesh.visible = fillMesh.visible = used > 0;
    if (used > 0) {
      posAttr.clearUpdateRanges(); posAttr.addUpdateRange(0, used * 4); posAttr.needsUpdate = true;
      uvAttr.clearUpdateRanges(); uvAttr.addUpdateRange(0, used * 2); uvAttr.needsUpdate = true;
      outColAttr.clearUpdateRanges(); outColAttr.addUpdateRange(0, used * 3); outColAttr.needsUpdate = true;
      fillColAttr.clearUpdateRanges(); fillColAttr.addUpdateRange(0, used * 3); fillColAttr.needsUpdate = true;
    }
  }
  function setColor(color) {
    rainbow = color === "rainbow";
    if (rainbow) return;
    outlineColor.set(color);
    fillColor.copy(outlineColor).lerp(WHITE, 0.8);
  }
  function dispose() {
    outGeo.dispose(); fillGeo.dispose();
    outMat.dispose(); fillMat.dispose();
    group.clear();
  }
  return { group, render, setColor, setBeat, setFestive, dispose };
}

// The tall Dizzy eye: the game's dizzy spiral (pfb_eff_chr_emo_eye_000, transparent) paired with
// each head's EyeHideA bone pose (tall/eye-hide.json, loaded lazily on first Dizzy use).
let eyeHideData = null, eyeHidePromise = null, eyeHideRetryAt = 0;
const eyeHideCache = new Map();
function loadEyeHide() {
  if (eyeHideData) return Promise.resolve(eyeHideData);
  if (eyeHidePromise) return eyeHidePromise;
  const p = fetch(new URL("./tall/eye-hide.json", import.meta.url).href)
    .then(r => {
      if (!r.ok) throw new Error(`eye-hide.json HTTP ${r.status}`);
      return r.json();
    })
    .then(d => {
      if (!(d?.b && d?.p && d?.h)) throw new Error("Invalid eye-hide.json");
      eyeHideData = d;
      eyeHideRetryAt = 0;
      return d;
    })
    .catch(() => {
      if (eyeHidePromise === p) {
        eyeHidePromise = null;
        eyeHideRetryAt = performance.now() + 2000;
      }
      return null;
    });
  eyeHidePromise = p;
  return p;
}
function eyeHideFor(headId, side) {
  if (!eyeHideData) return null;
  const key = `${headId}:${side}`;
  if (eyeHideCache.has(key)) return eyeHideCache.get(key);
  const idx = eyeHideData.h[headId];
  const raw = idx === undefined ? null : eyeHideData.p[idx]?.[side];
  const rows = raw ? raw.map(([bi, ...rest]) => [eyeHideData.b[bi], ...rest]) : null;
  eyeHideCache.set(key, rows);
  return rows;
}
let swirlMap = null, swirlPromise = null;
function swirlTexture() {
  if (swirlMap && swirlPromise) return swirlMap;
  const url = new URL("./icons/dizzy-eye.webp", import.meta.url).href;
  let resolve;
  const p = new Promise(r => { resolve = r; });
  swirlPromise = p;
  if (swirlMap) {
    new THREE.ImageLoader().load(url, img => {
      swirlMap.image = img;
      swirlMap.needsUpdate = true;
      resolve(swirlMap);
    }, undefined, () => {
      if (swirlPromise === p) swirlPromise = null;
      resolve(null);
    });
  } else {
    swirlMap = new THREE.TextureLoader().load(url, tex => {
      tex.needsUpdate = true;
      resolve(tex);
    }, undefined, () => {
      if (swirlPromise === p) swirlPromise = null;
      resolve(null);
    });
    swirlMap.colorSpace = THREE.SRGBColorSpace;
  }
  return swirlMap;
}
function swirlGeometry() {
  const geo = new THREE.PlaneGeometry(0.048, 0.048);
  geo.translate(0, 0.002, 0.006);
  return geo;
}

// Gallop.Math.FromMayaEuler (degrees, Unity space): qZ * qY * qX, then mirrored into glTF space.
const _qx = new THREE.Quaternion(), _qy = new THREE.Quaternion(), _qz = new THREE.Quaternion();
function fromMayaEuler(e, out) {
  const r = THREE.MathUtils.DEG2RAD / 2;
  _qx.set(Math.sin(e.x * r), 0, 0, Math.cos(e.x * r));
  _qy.set(0, Math.sin(e.y * r), 0, Math.cos(e.y * r));
  _qz.set(0, 0, Math.sin(e.z * r), Math.cos(e.z * r));
  _qz.multiply(_qy).multiply(_qx);
  return out.set(_qz.x, -_qz.y, -_qz.z, _qz.w);
}

// Coalesce simultaneous requests for the same track data. Keep a small, byte-bounded cache
// for switching between dances. Give each caller a clip identity of its own for mixer fades.
const CLIP_CACHE_BYTES = 24 * 1024 * 1024;
const recentClips = new Map(), pendingClips = new Map();
let recentClipBytes = 0;

// Clips made on the page rather than downloaded (an animation the player imported, anim-import.js):
// registerClip(url, make) answers loadUmac(url) with make()'s clip (made once, a fresh copy each time).
const virtualClips = new Map();
export function registerClip(url, make) {
  virtualClips.set(url, { make, clip: null });
}
export function unregisterClip(url) { virtualClips.delete(url); }
export async function loadUmac(url, fetcher = fetch) {
  const virtual = virtualClips.get(url);
  if (virtual) {
    virtual.clip ??= Promise.resolve().then(virtual.make).catch(e => { virtual.clip = null; throw e; });
    const made = await virtual.clip;
    return new THREE.AnimationClip(made.name, made.duration, made.tracks.slice());
  }
  let data;
  if (fetcher !== fetch) {
    data = await readUmac(url, fetcher);
  } else if (recentClips.has(url)) {
    data = recentClips.get(url);
    recentClips.delete(url);
    recentClips.set(url, data);
  } else {
    if (!pendingClips.has(url)) {
      pendingClips.set(url, readUmac(url, fetcher).then(clip => {
        if (clip.bytes <= CLIP_CACHE_BYTES) {
          recentClips.set(url, clip);
          recentClipBytes += clip.bytes;
          while (recentClipBytes > CLIP_CACHE_BYTES) {
            const oldest = recentClips.keys().next().value;
            recentClipBytes -= recentClips.get(oldest).bytes;
            recentClips.delete(oldest);
          }
        }
        return clip;
      }).finally(() => pendingClips.delete(url)));
    }
    data = await pendingClips.get(url);
  }
  return new THREE.AnimationClip(data.name, data.duration, data.tracks.slice());
}

async function readUmac(url, fetcher) {
  const buf = await fetcher(fetcher === fetch ? assetUrl(url) : url).then(r => {
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.arrayBuffer();
  });
  const view = new DataView(buf);
  if (view.getUint32(0, true) !== 0x43414d55) throw new Error(`${url} is not a .umac file`);
  const headerLength = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, headerLength)));
  const data = new Float32Array(buf, 8 + headerLength);
  const allTimes = Float32Array.from({ length: Math.round(header.duration * header.fps) + 1 }, (_, i) => i / header.fps);
  // Go Live was authored facing away on both rigs. Correct its root motion before blending,
  // inside the floor pivot that also applies the user's rotation and scale.
  const turnHip = header.name === "fn_go_live_loop";

  const tracks = header.tracks.map(t => {
    let values = data.subarray(t.offset, t.offset + t.count * t.size);
    if (turnHip && t.bone === "Hip") {
      if (t.path === "quaternion") {
        values = values.slice();
        for (let i = 0; i < values.length; i += 4) {
          const [x, y, z, w] = values.subarray(i, i + 4);
          values.set([z, w, -x, -y], i); // (0, 1, 0, 0) × q
        }
      } else if (t.path === "position") {
        values = values.slice();
        for (let i = 0; i < values.length; i += 3) {
          values[i] *= -1;
          values[i + 2] *= -1;
        }
      }
    }
    const times = t.count === 1 ? [0] : allTimes.subarray(0, t.count);
    if (t.path === "weight") {
      // Face/ear locator weights ride on the locator's x position (see prepareModel).
      const Track = FACE_LOCATORS.includes(t.bone) ? FaceCellTrack : THREE.NumberKeyframeTrack;
      const track = new Track(`${t.bone}.position[x]`, times, values);
      if (t.step) track.setInterpolation(THREE.InterpolateDiscrete);
      return track;
    }
    return new TRACKS[t.path](`${t.bone}.${t.path}`, times, values);
  });
  return { name: header.name, duration: header.duration, tracks, bytes: buf.byteLength + allTimes.byteLength };
}

// Spring bones (tools/mini.py's and tall.py's cloth extras: the game's own CySpring setup for the
// hair, ears, skirt, tail and ribbons). Each bone's tip swings toward where the animated pose puts it,
// with the game's stiffness, drag and gravity, kept off the game's colliders; skirt bones also keep
// off the legs (thigh to knee, the game's knee collider radius), so the dances don't kick through
// them. Returns updateCloth(dt) (call it after the mixer's update and updateFace), or a no-op.
const STEP = 1 / 60;
function createCloth(root) {
  const data = root.userData.cloth;
  if (!data) return () => {};
  const bone = name => {
    let found = null;
    root.traverse(o => { if (!found && o.isBone && o.name === name) found = o; });
    return found;
  };
  const colliders = {};
  for (const [name, [b, type, r, a, a2, inner]] of Object.entries(data.colliders)) {
    const o = bone(b);
    if (o) colliders[name] = { o, type, r, inner, a: new THREE.Vector3(...a), b: new THREE.Vector3(...a2) };
  }
  const skirt = data.skirt;
  const legs = (skirt?.knee ?? []).map(k => bone(k)).map(knee => knee && { knee, thigh: knee.parent, ankle: bone(knee.name.replace("Knee", "Ankle")) });
  const nodes = [];
  // The game's limit (degrees about the bone's own x and y, 90 or more being none) in radians, or null.
  const coneOf = limit => {
    if (!limit || (limit[0] >= 90 && limit[1] >= 90)) return null;
    return limit.map(a => THREE.MathUtils.degToRad(THREE.MathUtils.clamp(a, 1, 85)));
  };
  let elCondorRacewear = false, labCoat = false;
  root.traverse(o => {
    if (!labCoat && [o.material ?? []].flat().some(m => m?.name === "mtl_mbdy1032_00")) labCoat = true;
    if (!elCondorRacewear && [o.material ?? []].flat().some(m => m?.name === "mtl_bdy1014_00")) elCondorRacewear = true;
  });
  const add = ([name, stiffness, drag, gravity, radius, cols, kids, limit], legMask, depth = 0) => {
    const o = bone(name);
    // A full-size uma's ears are left to the expressions; a mini's swing too (data.ears, tools/mini.py),
    // her expressions turning the ear on top of the swung base.
    if (!o || (!data.ears && /_Ear\d/.test(name))) return;
    if (skirt?.bones[name]) depth = 0; // a skirt panel's chain starts here
    legMask = skirt?.bones[name] ?? legMask;
    // Its tip is the next spring bone down the chain (a mini ear's first child is the expression bone
    // at its base), else its first child away from it.
    const child = (kids[0] && bone(kids[0][0])) || o.children.find(c => c.isBone && c.position.lengthSq() > 1e-12);
    // An end bone's tip continues its own bone's direction for the same length.
    const tipLocal = child ? child.position.clone() : o.position.clone().applyQuaternion(o.quaternion.clone().invert());
    // Tall El Condor Pasa's base racewear (bdy1014_00) was originally exported before spring limits;
    // enforce the game's 5-6 deg CySpring sleeve limits even if a browser serves a cached GLB.
    const sleeve = elCondorRacewear && !limit ? /^Sp_El_Sleeve[01]_[LR]_(\d+)$/.exec(name) : null;
    const effLimit = sleeve ? (sleeve[1] === "00" ? [6, 5] : [5, 5]) : limit;
    nodes.push({ o, tipLocal, rest: o.quaternion.clone(), stiffness: Math.min(0.5, stiffness * 0.0006),
                 keep: 1 - THREE.MathUtils.clamp(drag / 1000, 0.1, 0.9), gravity: gravity * 6e-6, radius,
                 cols: cols.map(c => colliders[c]).filter(Boolean), legs: legMask, limit: coneOf(effLimit),
                 tip: new THREE.Vector3(), prev: new THREE.Vector3(), live: false,
                 depth: legMask ? depth : null, disp: new THREE.Vector3(), ring: null,
                 restMat: new THREE.Matrix4(), rpx: NaN, rpy: NaN, rpz: NaN, rsx: NaN, rsy: NaN, rsz: NaN });
    for (const k of kids) add(k, legMask, depth + 1);
  };
  for (const s of data.springs) add(s, null);
  if (!nodes.length) return () => {};
  // Colliders and legs on bones the springs don't move stay put through a step: they're placed once a
  // step (placeColliders), not once for every spring bone that checks them.
  const springBones = new Set(nodes.map(n => n.o));
  const swung = o => { for (let p = o; p && p !== root; p = p.parent) if (springBones.has(p)) return true; return false; };
  const colliderList = Object.values(colliders);
  for (const c of colliderList) Object.assign(c, { swung: swung(c.o), wa: new THREE.Vector3(), wb: new THREE.Vector3() });
  for (const leg of legs) if (leg) Object.assign(leg, { swung: [leg.thigh, leg.knee, leg.ankle].some(b => b && swung(b)),
    wt: new THREE.Vector3(), wk: new THREE.Vector3(), wn: new THREE.Vector3() });
  const placeCollider = c => {
    c.wa.copy(c.a).applyMatrix4(c.o.matrixWorld);
    if (c.type === 2) c.wb.copy(c.b).applyMatrix4(c.o.matrixWorld);
  };
  const placeLeg = leg => {
    leg.wt.setFromMatrixPosition(leg.thigh.matrixWorld);
    leg.wk.setFromMatrixPosition(leg.knee.matrixWorld);
    if (leg.ankle) leg.wn.setFromMatrixPosition(leg.ankle.matrixWorld);
  };
  const placeColliders = () => {
    for (const c of colliderList) if (!c.swung) placeCollider(c);
    for (const leg of legs) if (leg && !leg.swung) placeLeg(leg);
  };
  // Skirt panels swing on their own springs, so a thigh pushing one panel out left a gap beside the
  // next, showing the leg through it (Air Messiah's casual skirt). Each panel bone is linked to its
  // neighbours at the same depth around the hips, and part of their swing carries over (RING_PULL),
  // so the hem moves together. Neighbours across a wider than usual gap (a slit) aren't linked.
  const RING_PULL = 0.4;
  const hipBone = bone("Hip");
  if (skirt && hipBone) {
    root.updateMatrixWorld(true);
    const hip = new THREE.Vector3().setFromMatrixPosition(hipBone.matrixWorld), at = new THREE.Vector3();
    const levels = new Map();
    for (const n of nodes) if (n.depth !== null) (levels.get(n.depth) ?? levels.set(n.depth, []).get(n.depth)).push(n);
    for (const level of levels.values()) {
      if (level.length < 4) continue;
      for (const n of level) { at.setFromMatrixPosition(n.o.matrixWorld).sub(hip); n.angle = Math.atan2(at.x, at.z); }
      level.sort((a, b) => a.angle - b.angle);
      const gaps = level.map((n, i) => THREE.MathUtils.euclideanModulo(level[(i + 1) % level.length].angle - n.angle, Math.PI * 2));
      const usual = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
      level.forEach((n, i) => {
        const j = (i + 1) % level.length;
        if (gaps[i] > usual * 1.8) return;
        (n.ring ??= []).push(level[j]);
        (level[j].ring ??= []).push(n);
      });
    }
  }

  const pos = new THREE.Vector3(), restTip = new THREE.Vector3(), next = new THREE.Vector3(), mid = new THREE.Vector3();
  const q = new THREE.Quaternion(), pq = new THREE.Quaternion(), from = new THREE.Vector3(), to = new THREE.Vector3();
  const scaleV = new THREE.Vector3(), turned = new THREE.Quaternion();
  // Fast inline rotation-quaternion extraction from a 4x4 matrix's upper-left 3x3 (avoids Matrix4.decompose's
  // scratch Matrix4, Vector3 writes, and determinant unless handedness is inverted).
  const extractRotQuat = (e, out) => {
    let m11 = e[0], m21 = e[1], m31 = e[2];
    let m12 = e[4], m22 = e[5], m32 = e[6];
    let m13 = e[8], m23 = e[9], m33 = e[10];
    let sx = Math.sqrt(m11 * m11 + m21 * m21 + m31 * m31) || 1;
    const sy = Math.sqrt(m12 * m12 + m22 * m22 + m32 * m32) || 1;
    const sz = Math.sqrt(m13 * m13 + m23 * m23 + m33 * m33) || 1;
    // Check handedness (det < 0 => negate X column as Matrix4.decompose does).
    const det = m11 * (m22 * m33 - m32 * m23) - m12 * (m21 * m33 - m31 * m23) + m13 * (m21 * m32 - m31 * m22);
    if (det < 0) sx = -sx;
    const ix = 1 / sx, iy = 1 / sy, iz = 1 / sz;
    m11 *= ix; m21 *= ix; m31 *= ix;
    m12 *= iy; m22 *= iy; m32 *= iy;
    m13 *= iz; m23 *= iz; m33 *= iz;
    const tr = m11 + m22 + m33;
    if (tr > 0) {
      const s = 0.5 / Math.sqrt(tr + 1);
      out.set((m32 - m23) * s, (m13 - m31) * s, (m21 - m12) * s, 0.25 / s);
    } else if (m11 > m22 && m11 > m33) {
      const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
      out.set(0.25 * s, (m12 + m21) / s, (m13 + m31) / s, (m32 - m23) / s);
    } else if (m22 > m33) {
      const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
      out.set((m12 + m21) / s, 0.25 * s, (m23 + m32) / s, (m13 - m31) / s);
    } else {
      const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
      out.set((m13 + m31) / s, (m23 + m32) / s, 0.25 * s, (m21 - m12) / s);
    }
  };
  // Pushes p out of the capsule a-b (radius ra at a, rb at b), or with `inside` keeps it within.
  const capsule = (p, a, b, ra, rb, inside = false) => {
    const ax = a.x, ay = a.y, az = a.z;
    const sx = b.x - ax, sy = b.y - ay, sz = b.z - az;
    const len2 = sx * sx + sy * sy + sz * sz;
    let t = 0;
    if (len2 > 1e-10) {
      t = ((p.x - ax) * sx + (p.y - ay) * sy + (p.z - az) * sz) / len2;
      if (t < 0) t = 0; else if (t > 1) t = 1;
    }
    const cx = ax + sx * t, cy = ay + sy * t, cz = az + sz * t;
    const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    const r = ra + (rb - ra) * t;
    if (d2 < 1e-16) return;
    if (inside ? d2 <= r * r : d2 >= r * r) return;
    const scale = (r > 0 ? r : 0) / Math.sqrt(d2);
    p.x = cx + dx * scale; p.y = cy + dy * scale; p.z = cz + dz * scale;
  };
  // Keeps `next` within the bone's limit: an elliptical cone about where its pose points (restTip),
  // the angle about its x axis up to limit[0] and about its y up to limit[1].
  const limitCone = (n, o) => {
    const e = o.matrixWorld.elements;
    let fx = restTip.x - pos.x, fy = restTip.y - pos.y, fz = restTip.z - pos.z;
    const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    const exl = Math.sqrt(e[0] * e[0] + e[1] * e[1] + e[2] * e[2]) || 1;
    const exx = e[0] / exl, exy = e[1] / exl, exz = e[2] / exl;
    let axx = exy * fz - exz * fy, axy = exz * fx - exx * fz, axz = exx * fy - exy * fx;
    const eyl = Math.sqrt(e[4] * e[4] + e[5] * e[5] + e[6] * e[6]) || 1;
    const eyx = e[4] / eyl, eyy = e[5] / eyl, eyz = e[6] / eyl;
    let ayx = eyy * fz - eyz * fy, ayy = eyz * fx - eyx * fz, ayz = eyx * fy - eyy * fx;
    const ax2 = axx * axx + axy * axy + axz * axz, ay2 = ayx * ayx + ayy * ayy + ayz * ayz;
    const okX = ax2 > 0.01, okY = ay2 > 0.01;
    if (!okX && !okY) return;
    if (okX) { const il = 1 / Math.sqrt(ax2); axx *= il; axy *= il; axz *= il; }
    if (okY) { const il = 1 / Math.sqrt(ay2); ayx *= il; ayy *= il; ayz *= il; }
    const dx = next.x - pos.x, dy = next.y - pos.y, dz = next.z - pos.z;
    const f = dx * fx + dy * fy + dz * fz;
    let a = okX ? Math.atan2(dx * axx + dy * axy + dz * axz, f) : 0;
    let b = okY ? Math.atan2(dx * ayx + dy * ayy + dz * ayz, f) : 0;
    const l0 = n.limit[0], l1 = n.limit[1];
    const r = (a / l0) * (a / l0) + (b / l1) * (b / l1);
    if (r <= 1) return;
    const k = 1 / Math.sqrt(r);
    a *= k; b *= k;
    let nx = fx, ny = fy, nz = fz;
    if (okX) { const ta = Math.tan(a); nx += axx * ta; ny += axy * ta; nz += axz * ta; }
    if (okY) { const tb = Math.tan(b); nx += ayx * tb; ny += ayy * tb; nz += ayz * tb; }
    next.x = pos.x + nx; next.y = pos.y + ny; next.z = pos.z + nz;
  };
  const clothObjSet = new Set(nodes.map(n => n.o));
  const tipSubtrees = [];
  for (const n of nodes) {
    for (const ch of n.o.children) if (!clothObjSet.has(ch)) tipSubtrees.push(ch);
  }
  // Agnes Tachyon's lab coat (mbdy1032_00) has sleeves far longer than a mini's arms: with her hands on her hips (Low
  // Cortisol) they hang inside her and come out through her thighs. While a hand is that close in, its cuff draws up out
  // of sight, as it would in a pocket.
  const tucks = !labCoat || !hipBone ? [] : ["L", "R"].map(side => ({ wrist: bone(`Wrist_${side}`), cuffs: ["01", "02"].map(i => bone(`Sp_El_Sleeve0_${side}_${i}`)).filter((o, i, all) => o && !all.includes(o.parent)), at: -1 })).filter(k => k.wrist && k.cuffs.length);
  const inHip = new THREE.Matrix4(), hand = new THREE.Vector3();
  const tuck = snap => {
    if (!tucks.length) return;
    inHip.copy(hipBone.matrixWorld).invert();
    for (const k of tucks) {
      hand.setFromMatrixPosition(k.wrist.matrixWorld).applyMatrix4(inHip);
      const near = Math.hypot(hand.x / 0.125, hand.z / 0.075, Math.max(0, Math.abs(hand.y - 0.06) - 0.07) / 0.04);
      const want = 1 - THREE.MathUtils.smoothstep(near, 0.88, 1);
      k.at = snap || k.at < 0 ? want : k.at + (want - k.at) * (want > k.at ? 0.04 : 0.2); // (an arm only swinging past doesn't count)
      for (const o of k.cuffs) o.scale.setScalar(1 - 0.8 * k.at);
    }
  };
  let carry = 0, lastRoot = null;
  const update = (dt, { film = false } = {}) => {
    // Only update root's own world matrix first; skip full 186-bone matrixWorld traversal on
    // high-refresh frames where carry < STEP and the 60 Hz cloth solver does not need to step.
    root.updateWorldMatrix(true, false);
    const s = root.matrixWorld.getMaxScaleOnAxis ? root.matrixWorld.getMaxScaleOnAxis() : 1;
    const re = root.matrixWorld.elements;
    scaleV.set(re[12], re[13], re[14]);
    const reset = !lastRoot || (!film && dt > 0.25) || lastRoot.distanceTo(scaleV) > 0.5 * s;
    (lastRoot ??= new THREE.Vector3()).copy(scaleV);
    carry = reset ? STEP : Math.min(carry + dt, STEP * (film ? 16 : 4));
    if (carry < STEP) return;
    root.updateMatrixWorld(true);
    placeColliders();
    // Limp (ragdoll.js): hair and tail hang by their weight and lie on the floor at this height. Her skirt
    // keeps its shape about her legs instead, whichever way up she is.
    const limp = root.userData.limpFloor, lying = limp !== undefined;
    while (carry >= STEP) {
      carry -= STEP;
      tuck(reset);
      for (let ni = 0; ni < nodes.length; ni++) {
        const n = nodes[ni], o = n.o, op = o.position, os = o.scale;
        if (op.x !== n.rpx || op.y !== n.rpy || op.z !== n.rpz || os.x !== n.rsx || os.y !== n.rsy || os.z !== n.rsz) {
          n.restMat.compose(op, n.rest, os);
          n.rpx = op.x; n.rpy = op.y; n.rpz = op.z; n.rsx = os.x; n.rsy = os.y; n.rsz = os.z;
        }
        o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, n.restMat);
        const mw = o.matrixWorld.elements;
        const px = pos.x = mw[12], py = pos.y = mw[13], pz = pos.z = mw[14];
        const tl = n.tipLocal;
        const rx = restTip.x = mw[0] * tl.x + mw[4] * tl.y + mw[8] * tl.z + px;
        const ry = restTip.y = mw[1] * tl.x + mw[5] * tl.y + mw[9] * tl.z + py;
        const rz = restTip.z = mw[2] * tl.x + mw[6] * tl.y + mw[10] * tl.z + pz;
        const lx = rx - px, ly = ry - py, lz = rz - pz;
        const len = Math.sqrt(lx * lx + ly * ly + lz * lz);
        if (reset || !n.live) { n.tip.set(rx, ry, rz); n.prev.set(rx, ry, rz); n.disp.set(0, 0, 0); n.live = true; }
        const tx = n.tip.x, ty = n.tip.y, tz = n.tip.z;
        const keep = n.keep, skirted = lying && n.legs, stiff = !lying ? n.stiffness : skirted ? 0.5 : n.stiffness * 0.3;
        const weight = !lying ? n.gravity : skirted ? 0 : Math.max(n.gravity * 2, 0.0012);
        let nx = tx + (tx - n.prev.x) * keep + (rx - tx) * stiff;
        let ny = ty + (ty - n.prev.y) * keep + (ry - ty) * stiff - weight * s;
        let nz = tz + (tz - n.prev.z) * keep + (rz - tz) * stiff;
        if (n.ring && !skirted) { // toward the neighbouring panels' swing (their last step's)
          let rdx = 0, rdy = 0, rdz = 0;
          const ring = n.ring, rl = ring.length;
          for (let ri = 0; ri < rl; ri++) { const md = ring[ri].disp; rdx += md.x; rdy += md.y; rdz += md.z; }
          const inv = 1 / rl;
          nx += (rdx * inv + rx - nx) * RING_PULL;
          ny += (rdy * inv + ry - ny) * RING_PULL;
          nz += (rdz * inv + rz - nz) * RING_PULL;
        }
        let ddx = nx - px, ddy = ny - py, ddz = nz - pz;
        let dl = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        if (dl > 0) { const sc = len / dl; nx = px + ddx * sc; ny = py + ddy * sc; nz = pz + ddz * sc; }
        next.set(nx, ny, nz);
        const cols = n.cols;
        for (let ci = 0; ci < cols.length; ci++) {
          const c = cols[ci];
          if (c.swung) placeCollider(c);
          const r = (c.inner ? c.r - n.radius : c.r + n.radius) * s;
          if (c.type === 2) capsule(next, c.wa, c.wb, r, r, c.inner);
          else capsule(next, c.wa, c.wa, r, r, c.inner);
        }
        if (n.legs) for (let i = 0; i < n.legs.length; i++) {
          const leg = legs[i];
          if (!n.legs[i] || !leg) continue;
          if (leg.swung) placeLeg(leg);
          const r = (skirt.radius + n.radius) * s;
          capsule(next, leg.wt, leg.wk, r * 0.6, r);
          // Its middle too: a long panel bone on a tight skirt cleared the leg at its tip while the
          // thigh, raised forward, came out through the cloth halfway down (Nice Nature's casual skirt).
          // Pushing the middle out turns the bone twice as far at the tip.
          mid.set((px + next.x) / 2, (py + next.y) / 2, (pz + next.z) / 2);
          const mx = mid.x, my = mid.y, mz = mid.z;
          capsule(mid, leg.wt, leg.wk, r * 0.6, r);
          next.x += 2 * (mid.x - mx); next.y += 2 * (mid.y - my); next.z += 2 * (mid.z - mz);
          if (skirt.long && leg.ankle) capsule(next, leg.wk, leg.wn, r, r * 0.8);
        }
        if (n.limit) limitCone(n, o);
        if (lying && !skirted && next.y < limp + n.radius * s) next.y = limp + n.radius * s;
        ddx = next.x - px; ddy = next.y - py; ddz = next.z - pz;
        dl = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        if (dl > 0) { const sc = len / dl; next.x = px + ddx * sc; next.y = py + ddy * sc; next.z = pz + ddz * sc; }
        n.disp.set(next.x - rx, next.y - ry, next.z - rz);
        n.prev.set(tx, ty, tz);
        n.tip.copy(next);
        // Turn the bone so its tip points at the simulated one.
        const invLen = len > 0 ? 1 / len : 1;
        from.set((rx - px) * invLen, (ry - py) * invLen, (rz - pz) * invLen);
        to.set((next.x - px) * invLen, (next.y - py) * invLen, (next.z - pz) * invLen);
        q.setFromUnitVectors(from, to);
        extractRotQuat(o.parent.matrixWorld.elements, pq);
        turned.copy(n.rest).premultiply(pq).premultiply(q).premultiply(pq.invert());
        o.quaternion.copy(turned);
        o.matrix.compose(op, o.quaternion, os);
        o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
      }
    }
    for (let ti = 0; ti < tipSubtrees.length; ti++) tipSubtrees[ti].updateMatrixWorld(true);
  };
  update.save = () => ({
    carry,
    lastRoot: lastRoot ? lastRoot.clone() : null,
    nodes: nodes.map(n => ({ tip: n.tip.clone(), prev: n.prev.clone(), live: n.live, q: n.o.quaternion.clone() })),
  });
  update.restore = snap => {
    if (!snap) return;
    carry = snap.carry;
    lastRoot = snap.lastRoot ? snap.lastRoot.clone() : null;
    nodes.forEach((n, i) => {
      const s = snap.nodes[i];
      n.tip.copy(s.tip); n.prev.copy(s.prev); n.live = s.live; n.o.quaternion.copy(s.q);
    });
    root.updateMatrixWorld(true);
  };
  update.reset = () => {
    carry = 0;
    lastRoot = null;
    for (const n of nodes) { n.live = false; n.o.quaternion.copy(n.rest); }
    root.updateMatrixWorld(true);
  };
  return update;
}
