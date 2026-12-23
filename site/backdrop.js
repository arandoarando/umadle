// 3D stage backdrops: a real location behind the umas instead of the flat wash.
// Locations come from stages/stages.json, built by tools/ds1_stage.py (Dark Souls maps, with the game's
// lighting) and tools/glb_stage.py (every other placer model, with a baked sky light, or for Source 2 maps the
// game's own lightmap and exposure). Purely cosmetic: never part of
// a roll, a share link or sync. Never remembered: every visit starts on the plain wash.
//
// The shader follows Dark Souls' own forward shader as noclip.website reimplements it (MIT; see
// Maps/Shaders/Shared/noclip-source): g_Diffuse blended into g_Diffuse_2 by vertex alpha, lit by the
// build's baked DrawParam lighting (_rad) plus the g_Lightmap, times vertex colour, then the area's
// fog, light scattering and tone correction. Everything is worked in the game's own (gamma) space
// and written out as is, like the game.
import * as THREE from "three";
import { assetUrl } from "./asset-v.js?v=38d89f23";

const WHITE = new THREE.Color(1, 1, 1);
// Frees a loader's material and every texture on it but `keep` (ImageBitmaps closed too: GLTFLoader
// decodes images into them, and they hold their pixels until closed).
function dropMaterial(m, keep = null) {
  for (const v of Object.values(m)) if (v?.isTexture && v !== keep) { v.dispose(); v.source?.data?.close?.(); }
  m.dispose();
}

const VERT = `
precision highp float;
uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix;
attribute vec3 position;
attribute vec2 uv, uv1, uv2;
attribute vec4 color;
attribute vec4 _rad;
varying vec2 vUv0, vUv1, vUv2;
varying vec4 vCol;
varying vec3 vRad, vWorld;
#ifdef USER_SHADE
attribute vec3 normal;
varying float vShade;
#endif
void main() {
#ifdef USER_SHADE
  // A model the player imported (model-import.js): plain 0..1 texture coordinates, no baked light, so a
  // soft light from above and in front gives it shape.
  vUv0 = uv; vUv1 = uv;
  vec3 n = normalize(mat3(modelMatrix) * normal);
  vShade = 0.6 + 0.28 * max(dot(n, normalize(vec3(0.35, 0.9, 0.45))), 0.0) + 0.12 * (n.y * 0.5 + 0.5);
#else
  vUv0 = uv / 1024.0; vUv1 = uv1 / 1024.0; // the game's S16 texture coordinates
#endif
#ifdef LM_ATLAS
  vUv2 = uv2; // already 0..1 in the build's lightmap atlas
#else
  vUv2 = uv2 / 1024.0;
#endif
  vRad = _rad.rgb * _rad.rgb; // stored square-root encoded
#ifdef PACKED
  vCol = vec4(1.0, 1.0, 1.0, _rad.a); // the vertex colour is already in the light; its alpha is the diffuse blend
#elif defined(USER_SHADE) && !defined(USER_VCOLOR)
  vCol = vec4(1.0);
#else
  vCol = color;
#endif
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAG = `
precision highp float;
uniform vec3 cameraPosition;
uniform sampler2D map, map2, lightMap;
uniform vec3 dmc;
uniform float radScale, exposure, shoulder, dim, opacity, skyDistance, linearOut;
uniform vec4 fogParams;   // near, far, max density, -
uniform vec3 fogColor;
uniform vec4 lsParams;    // betaRay, betaMie, HGg, distanceMul
uniform vec3 sunDir, sunColor, reflectance;
uniform float lsBlend;
uniform mat4 toneCorrect;
varying vec2 vUv0, vUv1, vUv2;
varying vec4 vCol;
varying vec3 vRad, vWorld;
#ifdef USER_SHADE
varying float vShade;
uniform float userAlpha; // an imported material's own opacity (glass and the like)
#endif

void main() {
  vec4 d = vec4(1.0);
#ifdef HAS_MAP
  d = texture2D(map, vUv0);
#endif
#ifdef HAS_MAP2
  d = mix(d, texture2D(map2, vUv1), vCol.a);
#endif
  d.rgb *= dmc;
  vec4 c = d;
#if defined(UNLIT) && defined(PACKED)
  c.rgb *= vRad * radScale; // just the vertex colour
#endif
#ifdef USER_SHADE
  c.rgb *= vShade;
  c.a *= userAlpha;
#endif
#ifndef UNLIT
  vec3 incoming = vRad * radScale;
#ifdef HAS_LIGHTMAP
  incoming += texture2D(lightMap, vUv2).rgb;
#endif
  c.rgb = d.rgb * incoming;
#endif
  c *= vCol;
#ifdef ALPHA_TEST
  if (c.a < 0.5) discard;
#endif
  vec3 toEye = cameraPosition - vWorld;
  float dist = skyDistance > 0.0 ? skyDistance : length(toEye);
  // Fog (CalcFog)
  float f = clamp((dist - fogParams.x) / max(fogParams.y - fogParams.x, 1e-3), 0.0, 1.0);
  f = min(f, fogParams.z);
  f *= f;
  c.rgb = mix(c.rgb, fogColor, f);
  // Light scattering (CalcLightScattering, after Preetham et al.)
  vec3 betaRayMie = vec3(0.00000695264823003256, 0.000011757209601555067, 0.000024379749829784592) * lsParams.x
                  + vec3(0.0057405970869032425, 0.007399685656442677, 0.010514310340700878) * lsParams.y;
  vec3 betaDashRay = vec3(4.149556250207996e-7, 7.017067593956183e-7, 0.0000014550591362827545) * lsParams.x;
  vec3 betaDashMie = vec3(0.0013337874491672784, 0.0017344573631061092, 0.0024976186028727978) * lsParams.y;
  float sd = dist * lsParams.w;
  vec3 extinction = exp(-betaRayMie * sd * 1.4426950408889634);
  float VoL = dot(normalize(toEye), sunDir);
  float viewRay = 1.0 + VoL * VoL;
  float g = lsParams.z;
  float viewMie = (1.0 - g * g) / pow(max((-2.0 * g) * VoL + g + 1.0, 1e-4), 1.5);
  vec3 inscatter = ((betaDashRay * viewRay + betaDashMie * viewMie) * sunColor * (vec3(1.0) - extinction)) / betaRayMie;
  c.rgb = mix(c.rgb, c.rgb * reflectance * extinction + inscatter, lsBlend);
  // Tone correction (the game's post pass), the page's exposure and the concert dimming
  c.rgb = (toneCorrect * vec4(c.rgb * exposure, 1.0)).rgb;
  // Highlights past the shoulder roll off toward white instead of clipping (the game tone maps; 0 = off)
  float peak = max(c.r, max(c.g, c.b));
  if (shoulder > 0.0 && peak > shoulder)
    c.rgb *= (shoulder + (1.0 - shoulder) * (1.0 - exp((shoulder - peak) / (1.0 - shoulder)))) / peak;
  c.rgb = clamp(c.rgb * dim, 0.0, 1.0);
  if (linearOut > 0.5)
    c.rgb = mix(c.rgb / 12.92, pow((c.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, c.rgb));
#ifdef TRANSLUCENT
  gl_FragColor = vec4(c.rgb, c.a * opacity);
#else
  gl_FragColor = vec4(c.rgb, opacity); // the page's canvas has alpha: solid means 1
#endif
}`;

// A stage's skybox (stages.json "skybox": { file, fog }): an equirectangular panorama on a sphere centred on
// the camera, drawn behind the stage. Its horizon fades into the fog colour, so far terrain (fogged to that
// colour) meets the sky without a seam; the closer the fog, the higher the haze climbs.
const SKY_VERT = `
precision highp float;
uniform mat4 modelViewMatrix, projectionMatrix;
attribute vec3 position;
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const SKY_FRAG = `
precision highp float;
uniform sampler2D skyMap;
uniform vec4 fogParams;
uniform vec3 fogColor;
uniform float skyHaze, dim, opacity, linearOut;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec2 uv = vec2(0.5 + atan(d.z, d.x) / 6.283185307179586, 0.5 + asin(clamp(d.y, -1.0, 1.0)) / 3.141592653589793);
  vec3 c = texture2D(skyMap, uv).rgb;
  float h = 1.0 - smoothstep(-0.02, skyHaze, d.y);
  c = mix(c, fogColor, h * fogParams.z);
  c = clamp(c * dim, 0.0, 1.0);
  if (linearOut > 0.5)
    c = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  gl_FragColor = vec4(c, opacity);
}`;
const SKY_RADIUS = 600; // inside BACKDROP_FAR (index.html)

export function createBackdrops(app) {
  // app: { scene, camera, loader, stageFx, paintBackdrop(), onChange(id), onProgress({ name, loaded, total, done }),
  //        onLook(on) }
  let list = null, current = null, loading = null, loaded = null;
  const surfaceRay = new THREE.Raycaster();
  const surfaceHits = [], surfaceNormal = new THREE.Vector3();
  const floorTolerance = 0.02;

  function collectSurfaces(root) {
    root.updateWorldMatrix(true, true);
    const surfaces = [];
    root.traverseVisible(mesh => {
      if (!mesh.isMesh || !mesh.material.visible || !mesh.material.userData.solid
          || mesh.material.uniforms.skyDistance.value || mesh.material.defines.ALPHA_TEST !== undefined) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const bounds = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
      if (bounds.max.y <= floorTolerance) return;
      surfaces.push({ mesh, bounds, normalMatrix: new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld) });
    });
    return surfaces;
  }

  function propHit(maxY) {
    if (!loaded?.root.visible) return null;
    let nearest = null;
    const { ray } = surfaceRay;
    for (const { mesh, bounds, normalMatrix } of loaded.surfaces) {
      if (bounds.min.y > maxY || !ray.intersectsBox(bounds)) continue;
      surfaceHits.length = 0;
      mesh.raycast(surfaceRay, surfaceHits);
      for (const hit of surfaceHits) {
        if (hit.point.y <= floorTolerance || hit.point.y > maxY
            || (nearest && nearest.distance <= hit.distance)) continue;
        if (surfaceNormal.copy(hit.face.normal).applyNormalMatrix(normalMatrix).y > 0.7) nearest = hit;
      }
    }
    return nearest?.point ?? null;
  }

  function propHeight(x, z, maxY) {
    surfaceRay.ray.origin.set(x, maxY + floorTolerance, z);
    surfaceRay.ray.direction.set(0, -1, 0);
    surfaceRay.far = maxY;
    return propHit(maxY)?.y ?? 0;
  }

  // Resolve the visible top under the pointer before the vertical support check at the clamped position.
  function propUnderPointer(ray, floorDistance, maxY) {
    surfaceRay.ray.copy(ray);
    surfaceRay.far = floorDistance;
    return propHit(maxY);
  }
  // Scene lighting: the umas are unlit, so on a location they're tinted by the light she stands in
  // (stages.json umaLight, measured by the build), through the same exposure and tone correction as
  // the location, never brighter than unlit. umaTint is the colour to multiply theirs by (linear).
  const umaTint = new THREE.Color(1, 1, 1), tintTo = new THREE.Color(1, 1, 1), tmpTint = new THREE.Color();
  let sceneLighting = true;
  const shared = {
    radScale: { value: 4 }, exposure: { value: 1 }, shoulder: { value: 0 }, dim: { value: 1 }, opacity: { value: 1 }, linearOut: { value: 0 },
    fogParams: { value: new THREE.Vector4() }, fogColor: { value: new THREE.Color() },
    lsParams: { value: new THREE.Vector4() }, sunDir: { value: new THREE.Vector3() }, sunColor: { value: new THREE.Color() },
    reflectance: { value: new THREE.Color() }, lsBlend: { value: 0 }, toneCorrect: { value: new THREE.Matrix4() },
  };
  let dimTo = 1, fade = null;
  // The visitor's fog (Customise > Stage): a colour in place of the stage's own, and how close it comes
  // (a multiplier on the stage's near and far). Kept across stage switches for the visit, never remembered.
  const fogPick = { color: null, distance: 1 };
  const skyUniforms = { skyHaze: { value: 0.1 } }, skyAt = new THREE.Vector3();

  async function stages() {
    list ??= fetch("stages/stages.json", { cache: "no-cache" }).then(r => r.ok ? r.json() : []).catch(() => []);
    return list;
  }
  // The player's imported stages join the list (and leave it): see loadUser.
  async function addStage(info) {
    const all = await stages();
    const at = all.findIndex(s => s.id === info.id);
    if (at >= 0) all[at] = info; else all.push(info);
    return all;
  }
  async function removeStage(id) {
    const all = await stages(), at = all.findIndex(s => s.id === id);
    if (at >= 0) all.splice(at, 1);
    if (current === id || loaded?.info.id === id) await set("");
    return all;
  }

  // The stage's own fog (a skybox may bring its horizon colour), then the visitor's pick over it. A stage
  // without fog gets the usual 25..85 m once the visitor pulls the fog in.
  function stageFog(info) {
    const F = info.look.fog, sky = info.skybox?.fog;
    return { near: F.near, far: F.far, max: F.max, color: new THREE.Color().setRGB(...(sky ?? F.color)) };
  }
  function fogOf(info) {
    const f = stageFog(info), m = fogPick.distance;
    if (fogPick.color) f.color.copy(fogPick.color);
    if (m !== 1) {
      if (f.max === 0) Object.assign(f, { near: 25, far: 85, max: 1 });
      f.near *= m; f.far *= m;
    }
    return f;
  }

  function lookOf(info) {
    const L = info.look;
    shared.radScale.value = L.radScale;
    shared.exposure.value = info.exposure ?? 1;
    shared.shoulder.value = L.shoulder ?? 0;
    const fog = fogOf(info);
    shared.fogParams.value.set(fog.near, fog.far, fog.max, 0);
    shared.fogColor.value.copy(fog.color);
    skyUniforms.skyHaze.value = fog.max > 0 ? Math.min(0.9, Math.max(0.03, 0.08 * 85 / fog.far)) : 0.03;
    const S = L.scatter;
    shared.lsParams.value.set(S.betaRay, S.betaMie, S.hgg, S.distanceMul);
    shared.sunDir.value.set(...S.sunDir).normalize();
    shared.sunColor.value.setRGB(...S.sunColor);
    shared.reflectance.value.setRGB(...S.reflectance);
    shared.lsBlend.value = S.blend;
    shared.toneCorrect.value.set(...L.toneCorrect.flat());
    // The tint, worked like the shader (gamma space): the light times the exposure, tone corrected
    // (its matrix only: the offsets would darken her flat), at most 1, then into linear for three.js.
    const v = new THREE.Vector3(...(info.umaLight ?? [0.5, 0.5, 0.5])).multiplyScalar(shared.exposure.value);
    v.applyMatrix3(new THREE.Matrix3().setFromMatrix4(shared.toneCorrect.value));
    v.divideScalar(Math.max(1, v.x, v.y, v.z));
    tintTo.setRGB(...[v.x, v.y, v.z].map(c => Math.max(0.3, c) ** 2.2));
  }

  // The game's material for one mesh (its glTF material carries the build's settings in extras.ds).
  async function material(src, parser) {
    const ds = src.userData.ds ?? {};
    const raw = async i => {
      if (i === undefined) return null;
      const t = await parser.getDependency("texture", i);
      t.colorSpace = THREE.NoColorSpace; // the game's maths is in gamma space: sample the bytes as they are
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 4;
      t.needsUpdate = true;
      return t;
    };
    const [map2, lightMap] = await Promise.all([raw(ds.diffuse2), raw(ds.lightmap)]);
    const map = src.map;
    if (map) { map.colorSpace = THREE.NoColorSpace; map.anisotropy = 4; map.needsUpdate = true; }
    const defines = {};
    if (map) defines.HAS_MAP = "";
    if (map2) defines.HAS_MAP2 = "";
    if (lightMap) defines.HAS_LIGHTMAP = "";
    if (ds.lmAtlas) defines.LM_ATLAS = "";
    if (ds.packed) defines.PACKED = "";
    if (ds.unlit) defines.UNLIT = "";
    if (ds.blend === 1) defines.ALPHA_TEST = "";
    if (ds.blend >= 2) defines.TRANSLUCENT = "";
    const m = new THREE.RawShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, defines,
      uniforms: { ...shared, map: { value: map }, map2: { value: map2 }, lightMap: { value: lightMap },
                  dmc: { value: new THREE.Vector3(...(ds.dmc ?? [1, 1, 1])) }, skyDistance: { value: ds.sky ? 1400 : 0 } },
      side: src.side, fog: false,
    });
    if (ds.blend === 2) Object.assign(m, { transparent: true, depthWrite: false });
    else if (ds.blend === 4) Object.assign(m, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    else if (ds.blend === 5) Object.assign(m, { transparent: true, depthWrite: false, blending: THREE.SubtractiveBlending });
    if (ds.sky) Object.assign(m, { depthWrite: false });
    m.userData.solid = !m.transparent;
    return m;
  }

  // Downloads and sets up one location. Each pick is its own request (set's `req`): only the latest may
  // report progress or be shown, and a superseded one is aborted while it downloads, or thrown away (with
  // everything it made) once it's past that. `live()` says whether this request is still the latest.
  // A stage the player imported (info.user: model-import.js): info.load() gives its meshes, each drawn by the
  // stage shader in its plain-model mode, with the model's own colour, texture and transparency.
  function userMaterial(src, geometry) {
    const map = src?.map ?? null;
    if (map) { map.colorSpace = THREE.NoColorSpace; map.anisotropy = 4; map.needsUpdate = true; } // gamma space, as the game's
    const defines = { UNLIT: "", USER_SHADE: "" };
    if (map) defines.HAS_MAP = "";
    if (src?.vertexColors && geometry.attributes.color) defines.USER_VCOLOR = "";
    if (src?.alphaTest > 0) defines.ALPHA_TEST = "";
    const translucent = !!src?.transparent && (src.opacity < 1 || !!map);
    if (translucent) defines.TRANSLUCENT = "";
    const color = src?.color ? src.color.clone().convertLinearToSRGB() : WHITE;
    const m = new THREE.RawShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, defines,
      uniforms: { ...shared, map: { value: map }, map2: { value: null }, lightMap: { value: null },
                  dmc: { value: new THREE.Vector3(color.r, color.g, color.b) }, skyDistance: { value: 0 },
                  userAlpha: { value: translucent ? src.opacity ?? 1 : 1 } },
      side: THREE.DoubleSide, fog: false,
    });
    if (translucent) Object.assign(m, { transparent: true, depthWrite: false });
    m.userData.solid = !m.transparent;
    return m;
  }
  async function loadUser(info, live) {
    app.onProgress?.({ id: info.id, name: info.name, loaded: 0, total: 1 });
    const root = await info.load();
    if (!live()) { release(root); throw new DOMException("superseded", "AbortError"); }
    root.traverse(o => {
      if (!o.isMesh) return;
      const old = o.material;
      const src = [old].flat()[0];
      o.material = userMaterial(src, o.geometry); // one each (model-import.js splits the rest)
      for (const m of [old].flat()) if (m) dropMaterial(m, src?.map); // the stage shader keeps only the colour map
      o.onBeforeRender = renderer => { shared.linearOut.value = renderer.getRenderTarget() ? 1 : 0; };
    });
    return { info, root, sky: null, skybox: null };
  }

  async function load(info, signal, live) {
    if (info.user) return loadUser(info, live);
    // Progress in the build's own byte count (stages.json): a compressing host's Content-Length is the
    // compressed size, while what arrives is counted after it's unpacked.
    const total = info.bytes ?? 0, report = (loaded, done = false) => {
      if (live()) app.onProgress?.({ id: info.id, name: info.name, loaded: Math.min(loaded, total || loaded), total: total || loaded, done });
    };
    report(0);
    const res = await fetch(assetUrl(info.file), { signal });
    if (!res.ok) throw new Error(`${info.file}: HTTP ${res.status}`);
    let data;
    if (res.body) {
      const reader = res.body.getReader(), parts = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        report(got);
      }
      data = new Uint8Array(got);
      let at = 0;
      for (const p of parts) { data.set(p, at); at += p.length; }
      data = data.buffer;
    } else data = await res.arrayBuffer();
    if (!live()) throw new DOMException("superseded", "AbortError");
    report(total, false);
    const gltf = await app.loader.parseAsync(data, info.file.replace(/[^/]*$/, ""));
    const root = gltf.scene;
    if (!live()) { release(root); throw new DOMException("superseded", "AbortError"); }
    const jobs = [];
    let sky = null;
    root.traverse(o => {
      if (o.name === "skydome") sky = o;
      if (!o.isMesh) return;
      o.frustumCulled = o.parent?.name !== "skydome";
      jobs.push(material(o.material, gltf.parser).then(m => {
        o.material.dispose();
        o.material = m;
        o.onBeforeRender = renderer => { shared.linearOut.value = renderer.getRenderTarget() ? 1 : 0; };
      }));
    });
    try { await Promise.all(jobs); }
    catch (e) { release(root); throw e; }
    if (sky) sky.traverse(o => { if (o.isMesh) o.renderOrder = -900; }); // drawn first, behind everything
    let skybox = null;
    if (info.skybox) {
      try { skybox = skyboxMesh(await new THREE.TextureLoader().loadAsync(info.skybox.file ?? info.skybox)); }
      catch (e) { console.warn("Skybox failed to load", e); }
      if (!live()) { release(root); if (skybox) release(skybox); throw new DOMException("superseded", "AbortError"); }
      if (skybox) root.add(skybox);
    }
    return { info, root, sky, skybox };
  }

  function skyboxMesh(tex) {
    tex.colorSpace = THREE.NoColorSpace; // worked in gamma space like the stage
    tex.anisotropy = 4;
    const m = new THREE.RawShaderMaterial({
      vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false,
      uniforms: { ...shared, ...skyUniforms, skyMap: { value: tex }, skyDistance: { value: SKY_RADIUS } }, // skyDistance: not a surface
    });
    m.userData.solid = true;
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 64, 32), m);
    Object.assign(mesh, { name: "skybox", renderOrder: -1000, frustumCulled: false });
    mesh.onBeforeRender = renderer => { shared.linearOut.value = renderer.getRenderTarget() ? 1 : 0; };
    return mesh;
  }

  // Frees everything a location made on the GPU and in memory: geometry, materials and their textures
  // (whether or not its materials were set up yet).
  function release(root) {
    root.parent?.remove(root);
    const textures = new Set();
    root.traverse(o => {
      if (!o.isMesh) return;
      o.geometry.dispose();
      const m = o.material;
      for (const t of [m.map, ...["map", "map2", "lightMap", "skyMap"].map(k => m.uniforms?.[k]?.value)]) if (t) textures.add(t);
      m.dispose();
    });
    for (const t of textures) { t.dispose(); t.source?.data?.close?.(); } // an ImageBitmap holds its pixels until closed
  }
  const dispose = entry => release(entry.root);

  // Background, fog and the camera's reach while a location is on; the wash again when it's off.
  function apply() {
    const on = !!loaded;
    app.stageFx.settings.location = on;
    if (on) {
      lookOf(loaded.info);
      app.scene.background = shared.fogColor.value.clone();
    } else {
      app.paintBackdrop();
      umaTint.setRGB(1, 1, 1);
    }
    app.onLook?.(on);
  }

  // Picks a location (or none: "" takes it down for the wash). `current` is the pick, `loaded` what's on
  // screen; the stage there stays until its replacement is ready. Each call is a new request, even for the
  // same id, and supersedes the one before: that one's download is aborted and its result dropped.
  let req = 0, abort = null;
  async function set(id) {
    if (id && app.blocked?.()) return;
    const my = ++req, live = () => my === req;
    abort?.abort();
    abort = null;
    loading = null;
    current = id || null;
    app.onChange?.(current);
    const want = current;
    if (!want) {
      app.onProgress?.(null); // anything still loading is dropped
      if (loaded) { dispose(loaded); loaded = null; }
      apply();
      return;
    }
    const info = (await stages()).find(s => s.id === want);
    if (!live()) return;
    // Back to what's on screen: the picker shows that (or the wash), and the bar goes.
    const fallBack = () => { current = loaded?.info.id ?? null; app.onChange?.(current); };
    if (!info) { app.onProgress?.(null); return fallBack(); }
    if (loaded?.info.id === want) { app.onProgress?.(null); return; } // already showing
    const t0 = performance.now(), ac = abort = new AbortController();
    loading = want;
    let entry;
    try {
      entry = await load(info, ac.signal, live);
    } catch (e) {
      if (!live()) return; // superseded: its result (or failure) doesn't matter now
      abort = null;
      loading = null;
      console.warn("Backdrop failed to load; keeping what's showing.", e);
      fallBack();
      app.onProgress?.({ id: want, name: info.name, failed: true });
      return;
    }
    if (!live()) { dispose(entry); return; } // picked something else meanwhile
    abort = null;
    loading = null;
    if (loaded) dispose(loaded);
    loaded = entry;
    loaded.loadMs = performance.now() - t0;
    app.scene.add(entry.root);
    entry.surfaces = collectSurfaces(entry.root);
    apply();
    app.onProgress?.({ id: want, name: info.name, loaded: info.bytes, total: info.bytes, done: true });
    // Fade in over 400 ms (solid materials are see-through only while it lasts).
    fade = { at: performance.now(), ms: 400, fromTint: umaTint.clone() };
    entry.root.traverse(o => { if (o.isMesh && o.material.userData.solid) o.material.transparent = true; });
    shared.opacity.value = 0;
  }

  // Every frame: the sky stays centred on the camera, the fade and the concert dimming ease along.
  function update(camera, { concert = false } = {}) {
    if (!loaded) return;
    if (loaded.sky) loaded.sky.position.copy(camera.position);
    if (loaded.skybox) loaded.skybox.position.copy(loaded.root.worldToLocal(skyAt.copy(camera.position)));
    if (fade) {
      const t = Math.min(1, (performance.now() - fade.at) / fade.ms);
      shared.opacity.value = t * t * (3 - 2 * t);
      if (t === 1) {
        fade = null;
        loaded.root.traverse(o => { if (o.isMesh && o.material.userData.solid) o.material.transparent = false; });
      }
    }
    dimTo = concert && !loaded.info.night ? 0.35 : 1;
    shared.dim.value += (dimTo - shared.dim.value) * 0.08;
    // The umas' tint follows the fade in, and eases when Scene lighting is switched.
    const want = sceneLighting ? tintTo : WHITE, k = fade ? 1 : 0.1;
    umaTint.lerp(fade ? tmpTint.copy(fade.fromTint).lerp(want, shared.opacity.value) : want, k);
    if (!fade && Math.abs(umaTint.r - want.r) + Math.abs(umaTint.g - want.g) + Math.abs(umaTint.b - want.b) < 1e-3) umaTint.copy(want);
  }

  const stats = () => {
    if (!loaded) return null;
    let triangles = 0, drawCalls = 0;
    loaded.root.traverse(o => {
      if (!o.isMesh) return;
      drawCalls++;
      triangles += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
    });
    return { id: loaded.info.id, triangles, drawCalls, loadMs: Math.round(loaded.loadMs), bytes: loaded.info.bytes };
  };

  // Fog from Customise: { color: "#rrggbb" | null (the stage's own), distance: multiplier (1 = the stage's) }.
  function setFog({ color, distance } = {}) {
    if (color !== undefined) fogPick.color = color ? new THREE.Color().setStyle(color, THREE.LinearSRGBColorSpace) : null; // raw bytes: the shader works in gamma space
    if (distance !== undefined) fogPick.distance = distance;
    if (loaded) { lookOf(loaded.info); app.scene.background = shared.fogColor.value.clone(); }
  }
  const fogShown = () => {
    const f = loaded ? fogOf(loaded.info) : null;
    return { color: f ? "#" + f.color.getHexString(THREE.LinearSRGBColorSpace) : null, distance: fogPick.distance, custom: !!fogPick.color || fogPick.distance !== 1 };
  };

  return {
    stages, addStage, removeStage, set, update, stats, setFog, fogShown, propHeight, propUnderPointer, uniforms: shared, umaTint,
    get sceneLighting() { return sceneLighting; },
    set sceneLighting(on) { sceneLighting = !!on; },
    get current() { return current; },
    get shown() { return loaded?.info.id ?? null; },
    get on() { return !!loaded; },
    get loading() { return loading; },
    get fading() { return !!fade; },
    get root() { return loaded?.root ?? null; },
  };
}

// Draw each medium into the same canvas-backed background for the viewport and capture sizes.
export function drawCustomBackdrop(texture, frame, { fit, zoom, x, y }) {
  if (!frame) return;
  const canvas = texture.image, g = canvas.getContext("2d");
  const { width, height } = canvas;
  const fw = frame.videoWidth || frame.displayWidth || frame.naturalWidth;
  const fh = frame.videoHeight || frame.displayHeight || frame.naturalHeight;
  if (!fw || !fh) return;
  let w = width, h = height;
  if (fit !== "stretch") {
    const scale = (fit === "contain" ? Math.min : Math.max)(width / fw, height / fh);
    w = fw * scale; h = fh * scale;
  }
  w *= zoom; h *= zoom;
  g.fillStyle = "#000";
  g.fillRect(0, 0, width, height);
  g.drawImage(frame, (width - w) / 2 + width * x, (height - h) / 2 + height * y, w, h);
  texture.needsUpdate = true;
}

function waitForMedia(el, event, signal, start, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const events = Array.isArray(event) ? event : [event];
    let done = false;
    const ready = () => finish(resolve);
    const failed = () => finish(reject, el.error || new Error("Background media failed to load"));
    const aborted = () => finish(reject, signal.reason);
    const timeout = setTimeout(failed, timeoutMs);
    function finish(fn, value) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      for (const name of events) el.removeEventListener(name, ready);
      el.removeEventListener("error", failed);
      signal?.removeEventListener("abort", aborted);
      fn(value);
    }
    if (signal?.aborted) return aborted();
    for (const name of events) el.addEventListener(name, ready, { once: true });
    el.addEventListener("error", failed, { once: true });
    signal?.addEventListener("abort", aborted, { once: true });
    try { start(); } catch (error) { finish(reject, error); }
  });
}

async function openBackdropVideo(url, signal, live) {
  const video = document.createElement("video");
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.loop = true;
  video.preload = "auto";
  video.setAttribute("aria-hidden", "true");
  video.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;pointer-events:none";
  document.body.append(video);
  const dispose = () => {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
  };
  try {
    await waitForMedia(video, ["loadeddata", "canplay"], signal, () => {
      video.src = url;
      video.load();
      if (video.readyState >= video.HAVE_CURRENT_DATA) video.dispatchEvent(new Event("loadeddata"));
    }, 30000);
    if (!video.videoWidth || !video.videoHeight) {
      throw new Error("Unsupported video codec");
    }
    if (live) video.play().catch(() => {});
    signal?.throwIfAborted();
    return { video, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

// Retain durations and a single decoded frame per cursor, even for long GIFs.
function gifCursor(decoder, count) {
  const ends = [];
  let index = -1, frame = null, closed = false;
  async function decode(i) {
    const { image } = await decoder.decode({ frameIndex: i });
    if (closed) { image.close(); return; }
    frame?.close();
    frame = image;
    index = i;
    if (ends.length === i) ends.push((ends[i - 1] ?? 0) + Math.max(0.02, (image.duration ?? 100000) / 1e6));
  }
  return {
    get frame() { return frame; },
    async frameAt(time) {
      while (!closed && ends.length < count && time >= (ends.at(-1) ?? 0)) await decode(ends.length);
      if (closed) return null;
      if (ends.length === count) time %= ends.at(-1);
      const next = ends.findIndex(end => end > time);
      if (next !== index) await decode(next);
      return frame;
    },
    dispose() { closed = true; frame?.close(); frame = null; },
  };
}

function seekBackdropVideo(video, at, signal) {
  return new Promise((resolve, reject) => {
    const target = Number.isFinite(video.duration) && video.duration > 0.005
      ? Math.min(Math.max(0, at), Math.max(0, video.duration - 0.002))
      : 0;
    if (Math.abs(video.currentTime - target) <= 0.001 && video.readyState >= video.HAVE_CURRENT_DATA) {
      resolve(video);
      return;
    }
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("loadeddata", onData);
      video.removeEventListener("canplay", onData);
      video.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
      fn(value);
    };
    const onData = () => { if (!video.seeking && video.readyState >= video.HAVE_CURRENT_DATA) finish(resolve, video); };
    const onSeeked = () => {
      if (video.readyState >= video.HAVE_CURRENT_DATA) finish(resolve, video);
      else {
        video.addEventListener("loadeddata", onData, { once: true });
        video.addEventListener("canplay", onData, { once: true });
      }
    };
    const onError = () => finish(reject, video.error || new Error("Background media failed to seek"));
    const onAbort = () => finish(reject, signal.reason);
    const timeout = setTimeout(() => finish(resolve, video), 3000);
    if (signal?.aborted) return onAbort();
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      video.currentTime = target;
      if (!video.seeking && video.readyState >= video.HAVE_CURRENT_DATA) finish(resolve, video);
    } catch (error) {
      finish(reject, error);
    }
  });
}

export async function openAnimatedBackdrop(file, kind, signal) {
  const url = URL.createObjectURL(file);
  let release = () => {};
  const dispose = () => { release(); URL.revokeObjectURL(url); };
  try {
    if (kind === "video") {
      const live = await openBackdropVideo(url, signal, true);
      release = live.dispose;
      return {
        file, dispose, get frame() { return live.video; }, get stamp() { return live.video.currentTime; },
        active(on) { if (on) live.video.play().catch(() => {}); else live.video.pause(); },
        async exportFrames(exportSignal) {
          const { video, dispose } = await openBackdropVideo(url, exportSignal, false);
          try { await video.play(); } catch {}
          video.pause();
          let primed = false;
          return {
            dispose,
            async frameAt(time) {
              const at = Number.isFinite(video.duration) && video.duration > 0.005 ? time % video.duration : 0;
              if (!primed) {
                primed = true;
                const probe = Number.isFinite(video.duration) && video.duration > 0.05 ? Math.min(0.002, video.duration * 0.25) : at;
                if (probe !== at) await seekBackdropVideo(video, probe, exportSignal);
              }
              return seekBackdropVideo(video, at, exportSignal);
            },
          };
        },
      };
    }

    const image = new Image();
    await waitForMedia(image, "load", signal, () => { image.src = url; });
    const still = { dispose, src: url, frame: image, stamp: image };
    if (!globalThis.ImageDecoder) return still;
    let decoder, live;
    try {
      decoder = new ImageDecoder({ type: "image/gif", data: file.stream() });
      const activeDecoder = decoder;
      release = () => {
        live?.dispose();
        if (decoder) { decoder = null; activeDecoder.close(); }
      };
      signal?.addEventListener("abort", dispose, { once: true });
      await decoder.completed;
      const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
      if (count < 2) { release(); return still; }
      live = gifCursor(decoder, count);
      await live.frameAt(0);
      const start = performance.now();
      let pending = false, failed = false;
      return {
        ...still,
        get frame() { return failed ? image : live.frame; },
        get stamp() { return this.frame; },
        tick() {
          if (pending || failed) return;
          pending = true;
          live.frameAt((performance.now() - start) / 1000).catch(() => { failed = true; })
            .finally(() => { pending = false; });
        },
        exportFrames() { return failed ? null : gifCursor(decoder, count); },
      };
    } catch {
      release();
      release = () => {};
      signal?.throwIfAborted();
      return still;
    } finally {
      signal?.removeEventListener("abort", dispose);
    }
  } catch (error) {
    dispose();
    throw error;
  }
}

// Live camera backdrop (free mode only): device camera video behind the umas so they dance over the
// real world. Full plane-tracking AR could come later via WebXR (immersive-ar + hit-test) on Android.
export function createCameraBackdrop(app) {
  // app: { scene, renderer, onChange(on), onDevices(), onError(msg), blocked() }
  let active = false, stream = null, video = null, texture = null;
  let mirrored = false, facing = null, deviceId = null, canFlip = false, switching = false;
  let req = 0, lastFitKey = "";

  const isMobile = () => matchMedia("(pointer: coarse)").matches || /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || "");

  function stopTracks(s) {
    if (!s) return;
    for (const tr of s.getTracks()) {
      tr.onended = null;
      try { tr.stop(); } catch {}
    }
  }

  function releaseMedia() {
    stopTracks(stream);
    stream = null;
    if (video) {
      video.pause();
      video.onloadedmetadata = video.onresize = null;
      video.srcObject = null;
      video.remove();
      video = null;
    }
    if (texture) {
      texture.dispose();
      texture = null;
    }
    lastFitKey = "";
  }

  function fit(aspectOverride = null) {
    if (!active || !texture || !video) return;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    const el = app.renderer.domElement;
    const ca = aspectOverride || ((el.clientWidth || el.width || 1) / (el.clientHeight || el.height || 1));
    if (!Number.isFinite(ca) || ca <= 0) return;
    const key = `${vw}x${vh}@${ca.toFixed(4)}:${mirrored ? 1 : 0}`;
    if (key === lastFitKey) return;
    lastFitKey = key;
    const va = vw / vh;
    const sx = va > ca ? ca / va : 1;
    const sy = va > ca ? 1 : va / ca;
    const rx = mirrored ? -sx : sx;
    const tx = mirrored ? (1 + sx) / 2 : (1 - sx) / 2;
    const ty = (1 - sy) / 2;
    texture.matrixAutoUpdate = false;
    texture.matrix.setUvTransform(tx, ty, rx, sy, 0, 0, 0);
  }

  function touch() {
    if (texture && video && video.readyState >= video.HAVE_CURRENT_DATA) texture.needsUpdate = true;
  }

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) {
      if (canFlip) { canFlip = false; app.onDevices?.(); }
      return [];
    }
    try {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput");
      const next = cams.length > 1;
      if (next !== canFlip) { canFlip = next; app.onDevices?.(); }
      return cams;
    } catch {
      return [];
    }
  }

  const onDeviceChange = () => { if (active) refreshDevices(); };
  navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);

  function errorMessage(err) {
    const name = err?.name || "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError")
      return "Camera permission was denied.";
    if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError")
      return "No camera was found on this device.";
    if (name === "NotReadableError" || name === "TrackStartError")
      return "Camera is in use by another app.";
    return "Couldn't start the camera.";
  }

  function detectFront(track, requestedFacing) {
    const s = track?.getSettings?.() ?? {};
    if (s.facingMode === "user") return true;
    if (s.facingMode === "environment") return false;
    const label = track?.label || "";
    if (/\b(front|user|selfie|facetime)\b/i.test(label)) return true;
    if (/\b(back|rear|environment)\b/i.test(label)) return false;
    return requestedFacing === "user";
  }

  async function openStream(constraints, fallbackPlain = false) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
    } catch (err) {
      if (fallbackPlain && (err?.name === "OverconstrainedError" || err?.name === "ConstraintNotSatisfiedError")) {
        return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
      throw err;
    }
  }

  async function attachStream(nextStream, requestedFacing, live) {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.setAttribute("playsinline", "");
    v.setAttribute("muted", "");
    v.autoplay = true;
    // In the page but invisible: iOS Safari can stop decoding a video that isn't, which leaves
    // the backdrop black or frozen on iPhones and iPads.
    v.style.cssText = "position: fixed; left: 0; top: 0; width: 1px; height: 1px; opacity: 0; pointer-events: none;";
    v.setAttribute("aria-hidden", "true");
    document.body.append(v);
    v.srcObject = nextStream;
    try {
    await new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, arg) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        v.onloadedmetadata = v.onloadeddata = v.onerror = null;
        fn(arg);
      };
      const ready = () => { if (v.videoWidth > 0 && v.videoHeight > 0) finish(resolve); };
      const timer = setTimeout(() => finish(resolve), 2500);
      v.onloadedmetadata = ready;
      v.onloadeddata = ready;
      v.onerror = () => finish(reject, new Error("Video failed to start"));
      v.play().then(ready).catch(err => {
        if (err?.name === "AbortError") return;
        finish(reject, err);
      });
    });
    } catch (err) { v.remove(); throw err; }
    if (!live()) {
      v.pause();
      v.srcObject = null;
      v.remove();
      stopTracks(nextStream);
      return false;
    }
    const track = nextStream.getVideoTracks()[0];
    const s = track?.getSettings?.() ?? {};
    const tex = new THREE.VideoTexture(v);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;

    releaseMedia();
    stream = nextStream;
    video = v;
    texture = tex;
    deviceId = s.deviceId || null;
    facing = s.facingMode || requestedFacing || null;
    mirrored = detectFront(track, requestedFacing);
    active = true;
    lastFitKey = "";
    v.onresize = () => { lastFitKey = ""; fit(); };
    if (track) {
      track.onended = () => {
        if (stream === nextStream && active && !switching) {
          stop();
          app.onError?.("Camera stopped.");
        }
      };
    }
    app.scene.background = texture;
    fit();
    touch();
    return true;
  }

  async function start() {
    if (app.blocked?.()) return false;
    if (!window.isSecureContext) {
      app.onError?.("Camera requires HTTPS.");
      return false;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      app.onError?.("Camera isn't available in this browser.");
      return false;
    }
    const my = ++req, live = () => my === req;
    const mobile = isMobile();
    const wantFacing = mobile ? "environment" : null;
    const constraints = mobile
      ? { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      : { width: { ideal: 1920 }, height: { ideal: 1080 } };
    let nextStream;
    try {
      nextStream = await openStream(constraints, true);
    } catch (err) {
      if (!live()) return false;
      app.onError?.(errorMessage(err));
      return false;
    }
    if (!live()) { stopTracks(nextStream); return false; }
    try {
      const ok = await attachStream(nextStream, wantFacing, live);
      if (!ok) return false;
    } catch (err) {
      stopTracks(nextStream);
      if (!live()) return false;
      app.onError?.(errorMessage(err));
      return false;
    }
    app.onChange?.(true);
    await refreshDevices();
    return true;
  }

  async function flip() {
    if (!active || switching || !navigator.mediaDevices?.getUserMedia) return false;
    const cams = await refreshDevices();
    if (cams.length < 2) return false;
    const my = ++req, live = () => my === req;
    switching = true;
    const prevDevice = deviceId;
    const nextFacing = facing === "user" ? "environment" : facing === "environment" ? "user" : null;
    const idx = cams.findIndex(c => c.deviceId && c.deviceId === prevDevice);
    const nextCam = cams[(idx + 1) % cams.length];
    // Stop the active stream first: many phones lock the camera hardware until released.
    stopTracks(stream);
    stream = null;
    let nextStream = null;
    try {
      if (nextFacing) {
        try {
          nextStream = await openStream({ facingMode: { exact: nextFacing }, width: { ideal: 1920 }, height: { ideal: 1080 } });
        } catch (err) {
          if (err?.name !== "OverconstrainedError" && err?.name !== "NotFoundError") throw err;
        }
      }
      if (!nextStream && nextCam?.deviceId) {
        nextStream = await openStream({ deviceId: { exact: nextCam.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }, true);
      }
      if (!nextStream) nextStream = await openStream(true);
      if (!live()) { stopTracks(nextStream); switching = false; return false; }
      const ok = await attachStream(nextStream, nextFacing, live);
      switching = false;
      if (!ok) return false;
      app.onChange?.(true);
      await refreshDevices();
      return true;
    } catch (err) {
      switching = false;
      if (!live()) return false;
      stop();
      app.onError?.(errorMessage(err));
      return false;
    }
  }

  function stop({ silent = false } = {}) {
    req++;
    switching = false;
    const was = active;
    active = false;
    mirrored = false;
    facing = null;
    deviceId = null;
    canFlip = false;
    const oldTex = texture;
    releaseMedia();
    if (oldTex && app.scene.background === oldTex) app.scene.background = null;
    if (was && !silent) app.onChange?.(false);
  }

  return {
    start, stop, flip, fit, touch,
    get on() { return active; },
    get texture() { return texture; },
    get mirrored() { return mirrored; },
    get facing() { return facing; },
    get canFlip() { return active && canFlip; },
  };
}
