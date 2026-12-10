// Loads models and .umac animations written by tools/convert.py.
import * as THREE from "three";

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
  root.traverse(o => {
    // Bones are only ever turned by their quaternions (the mixer, springs, face, head tracking), and
    // nothing reads their Euler `rotation`: three.js would otherwise recompute it on every quaternion
    // write, a few times per bone per frame (a tenth of the frame with a crowd on stage).
    if (o.isBone) o.quaternion._onChange(noEulerSync);
    // GLTFLoader gives each tail primitive its own skinned mesh, with the outline as its child.
    if (o.isMesh && /^mtl_m?tail\d/i.test(o.material?.name)) tails.push([o, o.visible]);
    for (const m of [o.material ?? []].flat()) {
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
      rig.push({ cells: targets[part], side, loc, bones, shown: -1 });
    }
  }
  // Tall heads have no swirl eyes, so Dizzy (atlas cell 14) lays a spiral over each eye instead.
  const swirls = targets ? ["L", "R"].map(side => {
    const eye = root.getObjectByName(`Eye_locator_${side}`);
    if (!eye) return null;
    const mesh = new THREE.Mesh(swirlGeometry(), new THREE.MeshBasicMaterial({
      map: swirlTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4,
    }));
    mesh.name = `DizzySwirl_${side}`;
    mesh.renderOrder = 3;
    mesh.visible = false;
    mesh.userData.side = side === "L" ? 1 : -1;
    eye.add(mesh);
    return mesh;
  }).filter(Boolean) : [];
  let swirlShown = false;
  const tmpQ = new THREE.Quaternion();
  function poseFace(r) {
    const i = expressionCell(r.loc);
    if (i === r.shown) return;
    r.shown = i;
    for (const b of r.bones.values()) { b.bone.position.copy(b.p); b.bone.quaternion.copy(b.q); b.bone.scale.copy(b.s); }
    for (const [name, dx, dy, dz, rx, ry, rz, sx, sy, sz] of r.cells[i]?.[r.side] ?? []) {
      const b = r.bones.get(name);
      if (!b) continue;
      b.bone.position.set(b.p.x + dx, b.p.y + dy, b.p.z + dz);
      b.bone.quaternion.copy(b.q).multiply(fromMayaEuler(euler.set(rx, ry, rz), tmpQ));
      b.bone.scale.set(b.s.x + sx, b.s.y + sy, b.s.z + sz);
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
    if (swirls.length) {
      const dizzy = expressionCell("Eye_L_Ctrl") === 14;
      if (dizzy !== swirlShown) for (const s of swirls) s.visible = dizzy;
      swirlShown = dizzy;
    }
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
      entry.ready = loader.loadAsync(url, onProgress).then(({ scene }) => {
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
    const hull = new OutlineMesh(geometry, material);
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

// Normals averaged over every vertex at the same position.
function smoothNormals(geometry) {
  const pos = geometry.attributes.position, nrm = geometry.attributes.normal;
  const sums = new Map(), keys = [];
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    keys.push(key);
    const s = sums.get(key) ?? sums.set(key, new THREE.Vector3()).get(key);
    s.x += nrm.getX(i); s.y += nrm.getY(i); s.z += nrm.getZ(i);
  }
  const out = new Float32Array(pos.count * 3);
  keys.forEach((key, i) => sums.get(key).clone().normalize().toArray(out, i * 3));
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
  const load = name => {
    const t = new THREE.TextureLoader().load(dir + name);
    t.flipY = false; // glTF convention, as the model's own textures
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const lamps = Array.from({ length: 6 }, (_, i) => {
    const t = load(`jukebox_lamp_${i}.png`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  });
  const uniforms = { lampMap: { value: lamps[5] }, maskMap: { value: load("jukebox_mask.png") },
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
      uniforms.lampMode.value = 2;
      uniforms.lampOn.value = 1;
    } else if (typeof n === "string") {
      uniforms.lampTint.value.set(n);
      uniforms.lampMode.value = 1;
      uniforms.lampOn.value = 1;
    } else {
      const idx = lamps[n] ? n : 0;
      uniforms.lampMap.value = lamps[idx];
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
// a white outline and a white fill (tinted by the sprites as the notes are). Made once.
let festiveFrames = null;
function festiveSheets() {
  if (festiveFrames) return festiveFrames;
  const draw = (frame, outline) => {
    const c = Object.assign(document.createElement("canvas"), { width: 128, height: 128 }), g = c.getContext("2d");
    g.translate(64, 64);
    g.strokeStyle = g.fillStyle = "#fff";
    g.lineCap = g.lineJoin = "round";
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
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return festiveFrames = { outlines: [0, 1, 2].map(f => draw(f, true)), fills: [0, 1, 2].map(f => draw(f, false)) };
}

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
  for (const n of spawns) n.born = n.time;
  function setBeat(beat) {
    for (const n of spawns)
      n.born = beat ? beat.offset + Math.round((n.time - beat.offset) / beat.period) * beat.period : n.time;
  }

  const sheet = name => noteSheets[dir + name] ??= (() => { // shared, so later copies start loaded
    const t = new THREE.TextureLoader().load(dir + name);
    t.colorSpace = THREE.SRGBColorSpace;
    return [0, 1, 2].map(f => { // frames run left to right, top to bottom
      const c = t.clone();
      c.repeat.set(0.5, 0.5);
      c.offset.set((f % 2) * 0.5, f < 2 ? 0.5 : 0);
      return c;
    });
  })();
  const noteOutlines = sheet("jukebox_notes_outline.png"), noteFills = sheet("jukebox_notes_fill.png");
  let outlines = noteOutlines, fills = noteFills;
  // Snowflakes and bells (festive) or the notes.
  function setFestive(on) {
    ({ outlines, fills } = on ? festiveSheets() : { outlines: noteOutlines, fills: noteFills });
  }
  setFestive(festive);
  const WHITE = new THREE.Color("#fff"), RAINBOW_PERIOD = 6;
  const rainbowCycle = period / Math.max(1, Math.round(period / RAINBOW_PERIOD));
  let rainbow = color === "rainbow";
  const outlineColor = new THREE.Color(rainbow ? "#ff5fa8" : color), fillColor = outlineColor.clone().lerp(WHITE, 0.8);
  const tmpOutline = new THREE.Color(), tmpFill = new THREE.Color();
  const group = new THREE.Group();
  const pool = [];
  const sprite = (color, order, map) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map, color, depthTest: false, depthWrite: false, transparent: true }));
    sp.renderOrder = order; // over everything, as the game draws them
    group.add(sp);
    return sp;
  };

  function render(seconds, bop = 0) {
    let used = 0;
    for (const n of spawns) {
      // Every age this note has right now, counting its repeats one period apart.
      for (let age = ((seconds - n.born) % period + period) % period; age < n.life; age += period) {
        const [outline, fill] = pool[used] ??= [sprite(outlineColor, 20, outlines[0]), sprite(fillColor, 21, fills[0])];
        used++;
        if (rainbow) {
          const h = ((seconds / rainbowCycle + n.angle / (Math.PI * 2) * 0.35) % 1 + 1) % 1;
          tmpOutline.setHSL(h, 0.92, 0.56);
          tmpFill.copy(tmpOutline).lerp(WHITE, 0.8);
          outline.material.color.copy(tmpOutline);
          fill.material.color.copy(tmpFill);
        }
        const x = age / n.life, i = Math.min(STEPS, Math.round(x * STEPS));
        const wobble = (wobbleRise[0][i] * (1 - n.blend) + wobbleRise[1][i] * n.blend) * n.life;
        const out = n.r + NOTE_DRIFT * age / 0.3; // in ring radii, the game's being 0.3
        const size = n.size * lerpCurve(NOTE_SIZE, x) * (1 + 0.35 * bop);
        for (const [sp, maps] of [[outline, outlines], [fill, fills]]) {
          sp.visible = true;
          sp.material.map = maps[n.frame];
          sp.position.set(center.x + Math.cos(n.angle) * out * radius.x,
                          center.y + Math.sin(n.angle) * out * radius.y + NOTE_RISE * age + wobble, center.z);
          sp.scale.setScalar(size);
        }
      }
    }
    for (let i = used; i < pool.length; i++) pool[i][0].visible = pool[i][1].visible = false;
  }
  function setColor(color) {
    rainbow = color === "rainbow";
    if (rainbow) return;
    outlineColor.set(color);
    fillColor.copy(outlineColor).lerp(WHITE, 0.8);
    for (const [outline, fill] of pool) {
      outline.material.color.copy(outlineColor);
      fill.material.color.copy(fillColor);
    }
  }
  function dispose() {
    for (const [outline, fill] of pool) { outline.material.dispose(); fill.material.dispose(); }
    pool.length = 0;
    group.clear();
  }
  return { group, render, setColor, setBeat, setFestive, dispose };
}

// The tall Dizzy eye: a spiral on a pale oval, drawn once. The plane sits just in front of the
// eye locator, which faces out of the eye; disposing it only frees the upload, so sharing is fine.
let swirlCanvasTexture = null;
function swirlTexture() {
  if (swirlCanvasTexture) return swirlCanvasTexture;
  const size = 128, c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  g.translate(size / 2, size / 2);
  g.fillStyle = "rgba(255, 252, 250, 0.96)";
  g.beginPath();
  g.arc(0, 0, size * 0.47, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "#3b2a4a";
  g.lineWidth = size * 0.055;
  g.lineCap = "round";
  g.beginPath();
  for (let a = 0; a < Math.PI * 7; a += 0.05) {
    const r = size * 0.43 * a / (Math.PI * 7);
    g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  g.stroke();
  swirlCanvasTexture = new THREE.CanvasTexture(c);
  swirlCanvasTexture.colorSpace = THREE.SRGBColorSpace;
  return swirlCanvasTexture;
}
function swirlGeometry() {
  const geo = new THREE.PlaneGeometry(0.031, 0.037);
  geo.translate(0, 0.002, 0.004);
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

export async function loadUmac(url, fetcher = fetch) {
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
  const buf = await fetcher(url).then(r => {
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
      const track = new THREE.NumberKeyframeTrack(`${t.bone}.position[x]`, times, values);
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
  let elCondorRacewear = false;
  root.traverse(o => {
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
                 depth: legMask ? depth : null, disp: new THREE.Vector3(), ring: null });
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

  const pos = new THREE.Vector3(), restTip = new THREE.Vector3(), next = new THREE.Vector3(), v = new THREE.Vector3();
  const ca = new THREE.Vector3(), cb = new THREE.Vector3(), seg = new THREE.Vector3(), q = new THREE.Quaternion();
  const pq = new THREE.Quaternion(), from = new THREE.Vector3(), to = new THREE.Vector3(), scaleV = new THREE.Vector3();
  const pPos = new THREE.Vector3(), pScale = new THREE.Vector3(), turned = new THREE.Quaternion();
  // Pushes p out of the capsule a-b (radius ra at a, rb at b), or with `inside` keeps it within.
  const capsule = (p, a, b, ra, rb, inside = false) => {
    seg.subVectors(b, a);
    const len2 = seg.lengthSq();
    const t = len2 > 1e-10 ? THREE.MathUtils.clamp(v.subVectors(p, a).dot(seg) / len2, 0, 1) : 0;
    const c = v.copy(a).addScaledVector(seg, t), r = ra + (rb - ra) * t;
    const d = p.distanceTo(c);
    if ((inside ? d <= r : d >= r) || d < 1e-8) return;
    p.sub(c).multiplyScalar(Math.max(r, 0) / d).add(c);
  };
  // Keeps `next` within the bone's limit: an elliptical cone about where its pose points (restTip),
  // the angle about its x axis up to limit[0] and about its y up to limit[1].
  const ax = new THREE.Vector3(), ay = new THREE.Vector3(), fwd = new THREE.Vector3(), d = new THREE.Vector3();
  const limitCone = (n, o) => {
    const e = o.matrixWorld.elements;
    fwd.subVectors(restTip, pos).normalize();
    ax.set(e[0], e[1], e[2]).normalize().cross(fwd); // where turning about x moves the tip
    ay.set(e[4], e[5], e[6]).normalize().cross(fwd); // and about y
    const okX = ax.lengthSq() > 0.01, okY = ay.lengthSq() > 0.01;
    if (!okX && !okY) return;
    ax.normalize(); ay.normalize();
    d.subVectors(next, pos);
    const f = d.dot(fwd);
    let a = okX ? Math.atan2(d.dot(ax), f) : 0, b = okY ? Math.atan2(d.dot(ay), f) : 0;
    const r = (a / n.limit[0]) ** 2 + (b / n.limit[1]) ** 2;
    if (r <= 1) return;
    const k = 1 / Math.sqrt(r);
    a *= k; b *= k;
    next.copy(fwd);
    if (okX) next.addScaledVector(ax, Math.tan(a));
    if (okY) next.addScaledVector(ay, Math.tan(b));
    next.add(pos);
  };
  let carry = 0, lastRoot = null;
  const update = (dt, { film = false } = {}) => {
    root.updateMatrixWorld(true);
    const s = root.matrixWorld.getMaxScaleOnAxis ? root.matrixWorld.getMaxScaleOnAxis() : 1;
    // A jump (placed elsewhere, a long pause): start from the pose instead of whipping across.
    root.getWorldPosition(scaleV);
    const reset = !lastRoot || (!film && dt > 0.25) || lastRoot.distanceTo(scaleV) > 0.5 * s;
    (lastRoot ??= new THREE.Vector3()).copy(scaleV);
    carry = reset ? STEP : Math.min(carry + dt, STEP * (film ? 16 : 4));
    while (carry >= STEP) {
      carry -= STEP;
      placeColliders();
      for (const n of nodes) {
        const o = n.o;
        // Its world matrix at rest (as o.quaternion = rest then updateWorldMatrix would make it), without
        // writing the quaternion yet: each write recomputes the bone's Euler, so it's written once, below.
        o.matrix.compose(o.position, n.rest, o.scale);
        o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
        pos.setFromMatrixPosition(o.matrixWorld);
        restTip.copy(n.tipLocal).applyMatrix4(o.matrixWorld);
        const len = restTip.distanceTo(pos);
        if (reset || !n.live) { n.tip.copy(restTip); n.prev.copy(restTip); n.disp.set(0, 0, 0); n.live = true; }
        next.subVectors(n.tip, n.prev).multiplyScalar(n.keep).add(n.tip)
          .addScaledVector(v.subVectors(restTip, n.tip), n.stiffness);
        next.y -= n.gravity * s;
        if (n.ring) { // toward the neighbouring panels' swing (their last step's)
          v.set(0, 0, 0);
          for (const m of n.ring) v.add(m.disp);
          v.divideScalar(n.ring.length).add(restTip).sub(next);
          next.addScaledVector(v, RING_PULL);
        }
        next.sub(pos).setLength(len).add(pos);
        for (const c of n.cols) {
          if (c.swung) placeCollider(c);
          // Inner colliders (big spheres holding braids near the head) keep the tip inside them.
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
          if (skirt.long && leg.ankle) capsule(next, leg.wk, leg.wn, r, r * 0.8);
        }
        if (n.limit) limitCone(n, o);
        next.sub(pos).setLength(len).add(pos);
        n.disp.subVectors(next, restTip);
        n.prev.copy(n.tip);
        n.tip.copy(next);
        // Turn the bone so its tip points at the simulated one.
        from.subVectors(restTip, pos).normalize();
        to.subVectors(n.tip, pos).normalize();
        q.setFromUnitVectors(from, to);
        // The parent's world matrix is current here (the skeleton was updated at the start, and each
        // spring bone updates itself as it's turned), so it's read as it is, not rebuilt up the chain.
        o.parent.matrixWorld.decompose(pPos, pq, pScale);
        turned.copy(n.rest).premultiply(pq).premultiply(q).premultiply(pq.invert());
        o.quaternion.copy(turned);
        o.updateWorldMatrix(false, false);
      }
    }
    // Each spring bone's world matrix is current; the bones below the chains' ends get theirs when the
    // scene's drawn (the renderer updates every world matrix), so the whole tree isn't walked again here.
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
