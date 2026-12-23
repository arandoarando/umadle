// The stage: turns the project at a moment in time into a picture. update(t) poses everything from the
// project's values at t (nothing remembers the frame before, but for hair and cloth, which swing), then
// draw(view) films it through a camera. The site's own modules do the drawing: umac.js the umas, stage.js
// and concert-*.js the effects, backdrop.js the locations.
import * as THREE from "three";
import { GLTFLoader } from "../vendor/three/GLTFLoader.js";
import { EXPRESSIONS, LAMP_PERIOD_MS, OUTLINE_WIDTH, TALL_OUTLINE_WIDTH, addOutline, createNotes, createOutfitLoader, disposeModel, loadCover, prepareJacket, prepareJukebox, prepareModel } from "../umac.js?v=ce70a3f1";
import { EFFECTS, beatAt, createStageFx } from "../stage.js?v=36c31799";
import { createConcertShow } from "../concert-lab.js?v=f5c1b002";
import { createBackdrops } from "../backdrop.js?v=31b36b9a";
import { createBeatSync } from "../beatsync.js?v=f9470556";
import { emoteLoopFrame } from "../emote-sequence.js?v=7d75e693";
import { propTemplate } from "../prop-model.js?v=8dd6d87e";
import { animation, danceUrl, dropAnimation, dances, emoteFor, emotes, props, songs, stages, umaUrl, umas, userPropModel } from "./library.js?v=04d8ef28";
import { createRig, loadRest, posable, poseAt } from "./rig.js?v=2a0f9133";
import { createBeam, lightStage, lightTree, lightUma, newAmbient, setLights, watchShaders } from "./lights.js?v=d4d7d940";
import { createPost } from "./post.js?v=864acd39";
import { createScenery } from "./scenery.js?v=a475e5c7";
import { JUKE_SCALE, createShowpiece, whereNow } from "./showpiece.js?v=b7c00aa9";
import { applyShake, carried, onTheBeat, phaseAt } from "./shake.js?v=26b6d840";
import { PART_BONES, distance, heldAt, zoomed } from "./tracking.js?v=c3ee4e24";
import { createScreens, videoLook } from "./screens.js?v=fd3b17df";
import { EPS, FX, FX_KEYS, defMap, defsOf, ease, endOf, heard, keyBefore, readModel, sceneOf, valueOf, isOverlay, showsVideo } from "./model.js?v=28ee42dd";
import { wider } from "./framing.js?v=742807f8";
import { createHolds } from "./holds.js?v=1e07e6fe";
import { createLimp } from "./limp.js?v=3c70ba0b";
import { SHUT, createLips } from "./lips.js?v=30459e7b";
import { plantsOf, strideOf, turnedYaw, walked } from "./walk.js?v=1ebc6d85";
import { media, settings } from "./store.js?v=e3dfaa0a";
import { clamp, mod, smooth01 } from "./util.js?v=aacc31de";

const DEG = Math.PI / 180, FAR = 60, STAGE_FAR = 900;
const SHUT_CELLS = new Set([0, 1, 3, 4, 8, 10, 15]);

export async function createEngine({ canvas, doc, audio, notice, onLoading }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, powerPreference: "high-performance" });
  renderer.debug.checkShaderErrors = location.search.includes("debug");
  watchShaders(renderer.getContext());
  const scene = new THREE.Scene(), loader = new GLTFLoader(), loadOutfit = createOutfitLoader(loader);
  const sets = new THREE.Group(), cast = new THREE.Group(), propGroup = new THREE.Group(), glowGroup = new THREE.Group(), helpers = new THREE.Group();
  scene.add(sets, cast, propGroup, glowGroup, helpers);

  const [U, D, E, P, S, rest] = await Promise.all([umas(), dances(), emotes(), props(), stages(), loadRest()]);

  // --- What's still loading ---
  const pending = new Set(), complained = new Set();
  let version = 0; // goes up when something arrives, so a still view draws again
  let ownTurns = 0; // the turns of it that were only a fall still being worked out
  function track(promise, what) {
    const p = promise.catch(e => { console.warn(what, e); if (!complained.has(what)) { complained.add(what); notice?.(`${what} couldn't be loaded.`); } }).finally(() => { pending.delete(p); version++; onLoading?.(pending.size); });
    pending.add(p);
    onLoading?.(pending.size);
    return p;
  }
  const anims = new Map(), danced = new Map(); // url -> clip | null while it loads | false if it can't; url -> when it was last wanted
  function anim(url) {
    danced.set(url, performance.now());
    if (!anims.has(url)) {
      anims.set(url, null);
      track(animation(url).then(c => { anims.set(url, c); }, e => { anims.set(url, false); throw e; }), "An animation");
    }
    return anims.get(url) || null;
  }

  // --- Backdrop: two colours or a picture, when there's no 3D stage ---
  const wash = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { top: { value: new THREE.Color() }, bottom: { value: new THREE.Color() }, picture: { value: null }, on: { value: 0 }, fit: { value: new THREE.Vector2(1, 1) } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.999999, 1.0); }",
    fragmentShader: `uniform vec3 top, bottom; uniform sampler2D picture; uniform float on; uniform vec2 fit; varying vec2 vUv;
      vec3 shown(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); } // the card hands a picture over as light, and the colours here go out as they are
      void main() { gl_FragColor = vec4(on > 0.5 ? shown(texture2D(picture, (vUv - 0.5) * fit + 0.5).rgb) : mix(bottom, top, vUv.y), 1.0); }`,
    depthWrite: false, depthTest: false }));
  wash.frustumCulled = false;
  wash.renderOrder = -2000;
  scene.add(wash);
  const rawColor = (u, hex) => u.value.setStyle(hex, THREE.LinearSRGBColorSpace); // written out as they are

  // --- Memory ---
  // An image's pixels stay in ordinary memory after they've gone to the graphics card, and a stage has hundreds. So they're
  // let go once they've been drawn. (If the card loses them Studio reloads, so they're never sent twice.)
  let sent = [], letting = 0;
  function letGo(root) {
    const by = new Map(); // where the pixels are -> the textures made of them
    let bytes = 0;
    root.traverse(o => {
      if (!o.isMesh) return;
      for (const m of [o.material].flat()) for (const t of [...Object.values(m), ...Object.values(m.uniforms ?? {}).map(u => u?.value)]) if (t?.isTexture && t.source?.data) (by.get(t.source) ?? by.set(t.source, new Set()).get(t.source)).add(t);
      for (const a of Object.values(o.geometry.attributes)) bytes += a.array?.byteLength ?? 0;
    });
    for (const [source, list] of by) {
      bytes += (source.data.width ?? 0) * (source.data.height ?? 0) * 5.4;
      if (typeof source.data.close !== "function") continue;
      let once = false;
      for (const t of list) t.onUpdate = () => { if (once) return; once = true; sent.push({ root, source, list }); letting ||= requestAnimationFrame(close); };
    }
    return bytes;
  }
  function close() {
    letting = 0;
    for (const { root, source, list } of sent.splice(0)) if (!root.userData.gone) { for (const t of list) renderer.initTexture(t); source.data?.close?.(); } // (another texture of the same pixels has to have them first)
  }
  const MB = 2 ** 20, ROOM = (navigator.deviceMemory ?? 8) <= 4 || matchMedia("(pointer: coarse)").matches ? 400 * MB : 1200 * MB; // for stages kept ready besides the ones on now and next
  let tidyAt = 0, tidyLater = 0;
  // Lets go of what no scene that's near uses. The last stage and picture taken off stay a little while, for an undo.
  function tidy({ all = false } = {}) {
    if (!doc.project) return;
    const at = performance.now(), LINGER = 20000;
    tidyAt = at;
    const near = warmScenes(), values = (s, type, path) => s.objects.filter(o => o.type === type).flatMap(o => [...allValues(o, path)]);
    let left = ROOM, later = false;
    const keep = new Set(near.slice(0, 2).flatMap(s => values(s, "scene", "stage")));
    for (const s of near.slice(2)) for (const id of values(s, "scene", "stage")) { const L = locations.get(id); if (L && !keep.has(id) && (left -= L.bytes ?? 0) > 0) keep.add(id); }
    const spare = (map, used) => { // the newest one nobody uses, if it's new enough
      const x = [...map].filter(([k, v]) => !used.has(k) && v.used).sort((a, b) => b[1].used - a[1].used)[0];
      if (all || !x || at - x[1].used > LINGER) return null;
      later = true;
      return x[0];
    };
    const last = spare(new Map([...locations].filter(([, L]) => L.ready)), keep);
    for (const [id, L] of locations) if (!keep.has(id) && id !== last && L !== shownStage) dropStage(id, L);
    const shown = near.flatMap(s => s.objects.filter(showsVideo).flatMap(o => o.clips.map(c => c.media)));
    screens.tidy(new Set(shown));
    const pics = new Set([...shown, ...near.flatMap(s => [...values(s, "scene", "bgImage"), ...values(s, "image", "image")])]), lastPic = spare(textures, pics);
    for (const [id, p] of textures) if (!pics.has(id) && id !== lastPic && p.tex) { p.tex.dispose(); textures.delete(id); }
    if (anims.size > 150) for (const [url, c] of anims) if (c && at - (danced.get(url) ?? 0) > 120000) { anims.delete(url); danced.delete(url); dropAnimation(url); if (anims.size <= 100) break; }
    audio.prune();
    clearTimeout(tidyLater);
    if (later) tidyLater = setTimeout(() => { tidy(); version++; }, LINGER + 500);
  }
  function dropStage(id, L) {
    L.dropped = true;
    L.scenery?.free();
    if (L.b.root) L.b.root.userData.gone = true;
    L.b.set(""); // stops it if it's still on its way
    sets.remove(L.holder);
    locations.delete(id);
  }

  const textures = new Map(); // media id -> { tex, used }
  function picture(id) {
    if (!id) return null;
    let p = textures.get(id);
    if (!p) {
      textures.set(id, p = { tex: null, used: 0 });
      p.wait = track(media.get(id).then(async rec => {
        if (!rec) throw new Error("missing");
        const image = await createImageBitmap(rec.file, { imageOrientation: "flipY" }), tex = new THREE.Texture(image);
        Object.assign(tex, { colorSpace: THREE.SRGBColorSpace, flipY: false, anisotropy: 4, needsUpdate: true });
        tex.userData.ratio = image.width / image.height;
        renderer.initTexture(tex);
        image.close();
        p.tex = tex;
      }), "A picture");
    }
    p.used = performance.now();
    return p.tex;
  }

  // --- 3D stages: one backdrop.js each, so the timeline can cut between them ---
  const locations = new Map(); // id -> { b, holder, ready }
  function locationFor(id) {
    if (!id || !S.byId.has(id)) return null;
    let L = locations.get(id);
    if (!L) {
      const holder = Object.assign(new THREE.Group(), { background: null, visible: false });
      const b = createBackdrops({ scene: holder, camera: null, loader, stageFx: { settings: {} }, paintBackdrop() {} });
      L = { b, holder, ready: false, used: performance.now(), fogKey: "" };
      locations.set(id, L);
      sets.add(holder);
      const info = S.byId.get(id);
      track((info.user ? b.addStage(info) : Promise.resolve()).then(() => L.dropped || b.set(id)).then(() => {
        if (L.dropped) return;
        if (!b.on) throw new Error("not loaded");
        lightStage(b.root);
        stayPut(b.root);
        L.scenery = createScenery(b.root);
        L.bytes = letGo(b.root);
        L.ready = true;
      }).catch(e => { if (L.dropped) return; sets.remove(holder); locations.delete(id); bad.add(id); throw e; }), info.name);
    }
    L.used = performance.now();
    return L.ready ? L : null;
  }
  // A stage never moves, all but its sky (which keeps up with the camera), so where its pieces are is worked out once.
  function stayPut(root) {
    const all = root.updateMatrixWorld, skies = ["skydome", "skybox"].map(n => root.getObjectByName(n)).filter(Boolean);
    let done = false;
    root.updateMatrixWorld = function (force) { if (!done) { all.call(root, true); done = true; } else for (const s of skies) s.updateMatrixWorld(true); };
  }
  const bad = new Set();
  let shownStage = null;

  // --- Stage effects ---
  const stageFx = createStageFx(scene);
  let curGrid = null, visibleUmas = [], held = [];
  const show = createConcertShow({ stage: stageFx, base: EFFECTS, models: () => visibleUmas, heldProps: () => held, propGroup: () => propGroup, getGrid: () => curGrid, mirrorQuality: () => filming ? Math.max(2, settings.mirror) : settings.mirror });
  stageFx.settings.reduced = stageFx.settings.hideMoving = false;
  let filming = false;
  const calmAsked = matchMedia("(prefers-reduced-motion: reduce)");

  // --- Beat sync ---
  let syncState = {};
  const sync = createBeatSync(new Proxy({}, { get: (_, k) => k === "beatTable" ? audio.table : k === "danceSync" ? audio.sync : k === "customTempoFor" ? key => { const t = key && audio.songKeyTempo(key); return t ? { ...t, custom: true } : undefined; } : syncState[k], set: () => true }));
  for (const id of ["hits-toggle", "beat-debug"]) document.getElementById(id)?.remove(); // its own test-site readouts
  const locks = new Map();
  function lockFor(dance, clip, tall, m) {
    const key = `${dance}|${tall}|${m.key}|${m.grid.period.toFixed(5)}|${m.grid.offset.toFixed(4)}|${!!audio.table}`;
    if (!locks.has(key)) {
      syncState = { tall, playingSong: m.key.startsWith("song:") ? m.key.slice(5) : m.key, playingGrid: m.grid };
      if (locks.size > 500) locks.clear();
      locks.set(key, sync.beatLock(dance, clip, m.grid));
    }
    return locks.get(key);
  }

  // --- Shadows ---
  const shadowMap = (() => {
    const N = 128, px = new Uint8Array(N * N * 4);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const r = Math.min(1, Math.hypot(x + 0.5 - N / 2, y + 0.5 - N / 2) / (N / 2)), i = (y * N + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = Math.round(0xc4 + (0xff - 0xc4) * r); px[i + 3] = 255;
    }
    const t = new THREE.DataTexture(px, N, N);
    Object.assign(t, { magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, needsUpdate: true });
    return t;
  })();
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadowMap, blending: THREE.MultiplyBlending, premultipliedAlpha: true, transparent: true, depthWrite: false });
  const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const newShadow = () => { const m = new THREE.Mesh(shadowGeo, shadowMat); m.renderOrder = 1; m.raycast = () => {}; return m; };

  // --- Things on the stage: one per object, made and dropped as the project changes ---
  const things = new Map();
  const now = { t: 0, live: null, music: null, castLight: new THREE.Color(1, 1, 1), shadows: true };
  const val = (o, path) => valueOf(o, path, now.t);
  const vec = (o, path) => { const v = val(o, path); return Array.isArray(v) ? v : defMap[o.type][path].def; };
  const allValues = (o, path) => o.tracks[path]?.length ? new Set(o.tracks[path].map(k => k.v)) : new Set([o.props[path] ?? defMap[o.type][path].def]);
  // Scenes are kept ready while they're near: the open one, the last few opened, and whatever comes next in the video.
  // An object with the same id in another scene is the same one, so what it needs there stays loaded too.
  let warm = [];
  const warmScenes = () => { const p = doc.project, list = [p.scene, ...warm].filter((id, i, a) => a.indexOf(id) === i && p.scenes.some(s => s.id === id)).slice(0, 4); warm = list; return list.map(id => sceneOf(p, id)); };
  const everywhere = (o, path) => { const all = allValues(o, path); for (const s of warmNow) if (s.id !== doc.project.scene) { const x = s.objects.find(q => q.id === o.id && q.type === o.type); if (x) for (const v of allValues(x, path)) all.add(v); } return all; };
  let warmNow = [];
  const euler = new THREE.Euler(0, 0, 0, "YXZ"), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), q1 = new THREE.Quaternion(), s1 = new THREE.Vector3(), m1 = new THREE.Matrix4(), m2 = new THREE.Matrix4();
  const setEuler = r => euler.set(r[0] * DEG, r[1] * DEG, r[2] * DEG);

  // three's own compileAsync never finishes if something's taken away while its shaders are still being made.
  async function compiled(root) {
    let left;
    try { left = renderer.compile(root, warmCam, scene); } catch { return; }
    for (;;) {
      for (const m of left) { const p = renderer.properties.get(m).currentProgram; if (!p?.program || p.isReady()) left.delete(m); }
      if (!left.size) return;
      await new Promise(r => setTimeout(r, 10));
    }
  }
  function makeUma() {
    const models = new Map(), shadow = newShadow(), ambient = newAmbient();
    cast.add(shadow);
    let shown = null;
    function want(key) {
      const m = readModel(key);
      if (!m || !(m.tall ? U.tallSet : U.miniSet).has(m.outfit)) return null;
      let e = models.get(key);
      if (!e) {
        e = { ...m, group: null };
        models.set(key, e);
        track(loadOutfit(umaUrl(m.outfit, m.tall)).then(async ({ scene: root }) => {
          if (models.get(key) !== e) { disposeModel(root); return; }
          prepareModel(root);
          root.traverse(o => { if (o.isSkinnedMesh) o.frustumCulled = false; });
          Object.assign(root.userData, { isTall: m.tall, canonicalScale: m.tall ? U.tallHeights.get(m.outfit) ?? 1 : 1 });
          addOutline(root, m.tall ? TALL_OUTLINE_WIDTH : OUTLINE_WIDTH, stageFx.outline);
          lightUma(root, ambient);
          const group = new THREE.Group(), inner = new THREE.Group();
          group.userData = root.userData;
          group.add(inner.add(root));
          group.visible = false;
          group.rotation.order = "YXZ";
          // Once she's posed for this moment (settle), drawing doesn't work her two hundred bones out all over again.
          const all = group.updateMatrixWorld;
          group.updateMatrixWorld = function (force) { if (!e.posed) all.call(group, force); };
          e.rig = createRig(root, { tall: m.tall, rest });
          if (models.get(key) !== e) { disposeModel(group); return; }
          e.group = group;
          cast.add(group);
          await compiled(group);
        }).catch(err => { e.failed = true; throw err; }), m.outfit);
      }
      return e;
    }
    return {
      ambient,
      get entry() { return shown; }, get rig() { return shown?.rig ?? null; }, get group() { return shown?.group ?? null; },
      // Her model for a key, once it's in.
      entryAt: key => { const e = models.get(key); return e?.group ? e : null; },
      load(o) { for (const key of allValues(o, "model")) want(key); },
      hide() { if (shown?.group) shown.group.visible = false; shadow.visible = false; },
      update(o, dt, jumped) {
        const used = everywhere(o, "model");
        for (const key of allValues(o, "model")) want(key);
        for (const [key, e] of models) if (!used.has(key) && e !== shown) { models.delete(key); if (e.group) { cast.remove(e.group); disposeModel(e.group); } }
        const next = want(val(o, "model"));
        if (next?.group && next !== shown) { if (shown?.group) shown.group.visible = false; shown = next; jumped = true; }
        const on = !!shown?.group && (trying?.id === o.id || !o.hidden && val(o, "visible"));
        shadow.visible = on && now.shadows;
        if (!shown?.group) return;
        const { group, rig } = shown, ud = group.userData, inner = group.children[0];
        shown.posed = false;
        group.visible = on;
        if (!on) return;
        const place = standingAt(o, shown), lie = trying?.id === o.id ? null : limp.lying(o, now.t);
        if (lie) { // she's off her spot: where she went down, until she's back up
          place.p = place.p.map((n, i) => n + (lie.place.p[i] - n) * lie.w); place.q.slerp(lie.place.q, lie.w);
          place.s = place.s.map((n, i) => n + (lie.place.s[i] - n) * lie.w);
        }
        const { p } = place;
        if (jumped && now.flows && this.at && Math.hypot(p[0] - this.at[0], p[1] - this.at[1], p[2] - this.at[2]) < 0.25) jumped = false; // carried on from the scene before
        this.at = p.slice();
        stand(shown, place);
        const on2 = lie ? [0, 1, 2].map(i => p[i] + ((i === 1 ? Math.max(lie.floor, lie.spot.y - 0.25 * place.s[1]) : lie.spot.getComponent(i)) - p[i]) * lie.w) : p; // what her shadow's under
        const lift = Math.max(0, on2[1]) / (ud.isTall ? 1.6 : 1), sh = (ud.isTall ? 1.25 : 1) * Math.max(place.s[0], place.s[2]) / (1 + lift * 1.5);
        shadow.position.set(on2[0], Math.min(0, on2[1]) + 0.002, on2[2]);
        shadow.scale.set(0.62 * sh, 1, 0.36 * sh);
        // Her look
        ud.expression = faceOf(o) ?? "Auto";
        ud.faceParts = { eyes: val(o, "eyes"), mouth: singing(o) ?? val(o, "mouth") };
        ud.setEarSize(val(o, "earSize")); ud.setEarsHidden(!val(o, "ears")); ud.setTailHidden(!val(o, "tail"));
        const glow = val(o, "glow");
        ud.selectOutline.glow.value = glow; ud.selectOutline.width.value = glow * 0.006;
        ud.selectOutline.color.value.set(val(o, "glowColor"));
        ambient.value.set(val(o, "tint")).multiply(now.castLight).multiplyScalar(val(o, "light"));
        const layers = layersOf(o, now.t, shown);
        if (lie) layers.push({ bones: shown.tall === lie.tall ? lie.bones : fitBones(lie.bones, lie.tall, shown.tall), w: lie.w });
        rig.pose(layers);
        this.limp = lie?.w ?? 0;
        if (lie && lie.w > 0.5) ud.limpFloor = lie.floor; else delete ud.limpFloor; // her hair and tail lie on it too (umac.js)
        group.updateMatrixWorld(true);
        this.jumped = jumped;
      },
      // After every body's posed (she may look at another): her head, face and cloth.
      settle(o, dt) {
        const e = shown;
        if (!e?.group?.visible) return;
        const look = val(o, "look");
        if (look) { const at = look === "camera" ? now.live && v1.fromArray(now.live.position) : pointOf(look, "head"); if (at) e.rig.lookAt(at, val(o, "lookAmount") * (1 - this.limp)); }
        e.group.userData.updateFace();
        const cloth = e.group.userData.updateCloth;
        if (o.props.cloth === false) { if (e.swinging !== false) { cloth.reset?.(); e.swinging = false; } }
        else {
          if (this.jumped || e.swinging === false) { cloth.reset?.(); for (let i = 0; i < 6; i++) cloth(1 / 60, { film: true }); }
          e.swinging = true;
          cloth(dt, { film: filming });
        }
        e.group.updateMatrixWorld(true);
        e.posed = true;
      },
      drop() { cast.remove(shadow); for (const e of models.values()) if (e.group) { cast.remove(e.group); disposeModel(e.group); } models.clear(); shown = null; },
    };
  }
  const warmCam = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  warmCam.position.set(0, 0.6, 4);

  // Where she stands, faces and how big she is at now.t: { p, q, s }.
  function standingAt(o, e) {
    const st = vec(o, "stretch"), size = val(o, "size") * e.group.userData.canonicalScale;
    return { p: vec(o, "position").slice(), q: new THREE.Quaternion().setFromEuler(setEuler(turnOf(o))), s: st.map(n => n * size) };
  }
  function stand(e, { p, q, s }) {
    e.group.position.fromArray(p);
    e.group.children[0].quaternion.copy(q);
    e.group.children[0].scale.fromArray(s);
  }
  // Bones from one size of body for the other.
  function fitBones(bones, from, to) {
    const out = new Map();
    for (const [name, v] of bones) out.set(name, { q: v.q, s: null, p: v.p && name === "Hip" ? v.p.clone().multiplyScalar(rest[to ? "tall" : "mini"].hipY / rest[from ? "tall" : "mini"].hipY) : null });
    return out;
  }
  function turnOf(o) {
    const r = vec(o, "rotation").slice(), yaw = val(o, "facePath") ? heading(o) : null;
    r[1] = turnedYaw(o, now.t, r[1] + (yaw ?? 0));
    return r;
  }
  // Where she stands and faces at some other time.
  function placeAt(o, t) {
    const was = now.t;
    now.t = t;
    try { return { p: vec(o, "position"), yaw: turnOf(o)[1] * DEG }; } finally { now.t = was; }
  }
  // The way she's walking at t, in degrees, from her position keys: null if she never moves.
  function heading(o) {
    const track = o.tracks.position;
    if (!track || track.length < 2) return null;
    const going = t => { const a = valueOf(o, "position", t - 0.02), b = valueOf(o, "position", t + 0.02), x = b[0] - a[0], z = b[2] - a[2]; return Math.hypot(x, z) > 4e-4 ? Math.atan2(x, z) / DEG : null; };
    const here = going(now.t);
    if (here !== null) return here;
    for (let i = keyBefore(track, now.t); i > 0; i--) { const g = going((track[i - 1].t + track[i].t) / 2 * 0.1 + track[i].t * 0.9); if (g !== null) return g; }
    for (let i = 1; i < track.length; i++) { const g = going(track[i - 1].t * 0.9 + track[i].t * 0.1); if (g !== null) return g; }
    return null;
  }
  // Her expression: her own, else a playing emote's.
  function faceOf(o) {
    const own = val(o, "expression");
    if (own !== "Auto") return own;
    const c = o.clips.filter(c => c.kind === "emote" && c.start <= now.t + EPS && endOf(c) > now.t).at(-1);
    return c ? emoteFor(E.byId.get(c.ref), readModel(val(o, "model"))?.outfit)?.expression ?? null : null;
  }

  // The mouth she sings with: null while she isn't, or between words.
  const lips = createLips({ onReady: () => version++ });
  function singing(o) {
    const id = val(o, "sing");
    if (!id) return null;
    const src = doc.get(id), at = src && audio.soundAt(src, now.t);
    const mouth = at && lips.mouthAt(at, val(o, "singAmount"));
    if (mouth !== SHUT) return mouth;
    // Between syllables it's shut, the way her own face would have it if that's shut too.
    const own = val(o, "mouth") !== "Auto" ? val(o, "mouth") : faceOf(o);
    return own && SHUT_CELLS.has(EXPRESSIONS[own]?.[3]) ? own : SHUT;
  }

  // How much of her a clip has at t, before anything over it takes its share.
  function weightOf(c, clips, t, end) {
    const stop = endOf(c);
    if (c.start > t + EPS) return 0;
    // Something starting right where this ends takes over from it, so it plays on underneath until that's faded in.
    let tail = 0;
    for (const d of clips) if (d !== c && Math.abs(d.start - stop) < 0.02) tail = Math.max(tail, d.blendIn);
    if (t >= stop + tail - EPS && !(t >= end - EPS && stop >= end - EPS)) return 0;
    return Math.min(c.start <= EPS || !c.blendIn ? 1 : smooth01((t - c.start) / c.blendIn), tail || !c.blendOut || stop >= end - EPS ? 1 : smooth01((stop - t) / c.blendOut));
  }
  // --- What an uma's doing at t, as layers for her rig ---
  let trying = null; // a move being looked at before it's kept: { id, clip, time }
  function layersOf(o, t, e) {
    if (trying?.id === o.id) return [{ clip: trying.clip, time: trying.time, w: 1 }];
    const out = [], slot = Math.max(0, doc.project.objects.filter(x => x.type === "uma").findIndex(x => x.id === o.id));
    const idle = o.props.idle ?? "standing-idle";
    if (idle !== "none") { const L = emoteLayer(idle, t + slot * 0.37, e, true); if (L) out.push({ ...L, w: 1 }); }
    const clips = o.clips.filter(c => !c.limb), end = doc.project.settings.duration;
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      if (c.start > t + EPS) break;
      const w = weightOf(c, clips, t, end);
      if (w <= 0) continue;
      if (c.kind === "pose") {
        if (!c.keys.length) continue;
        const bones = poseAt(c, t - c.start, ease, doc.rev);
        if (c.tall !== e.tall) for (const [name, v] of bones) { v.s = null; if (v.p) { if (name === "Hip") v.p.multiplyScalar(rest[e.tall ? "tall" : "mini"].hipY / rest[c.tall ? "tall" : "mini"].hipY); else v.p = null; } }
        out.push({ bones, w });
      } else if (c.kind === "emote") {
        // Walking: her steps come from the ground she's covered, and fade as she slows to a stop.
        const step = c.stride ? walked(o, c, t, doc.rev) : null, pace = step && strideFor(e, c.ref).pace * e.group.children[0].scale.z;
        const L = emoteLayer(c.ref, step ? step.far / pace + c.offset : (t - c.start) * c.speed + c.offset, e, c.loop);
        if (L && step) out.push({ clip: L.clip, time: L.time, w: w * smooth01(step.speed / (pace * 0.2)), mirror: c.mirror });
        else if (L) { if (L.from) out.push({ ...L.from, w, mirror: c.mirror }); out.push({ clip: L.clip, time: L.time, w: L.from ? w * (1 - L.from.weight) : w, mirror: c.mirror }); }
      } else if (c.kind === "dance") for (const L of danceLayers(c, t, e, slot)) out.push({ ...L, w: w * L.w, mirror: c.mirror });
    }
    return out;
  }
  // One clip by itself at each of `times`: her bones each time, as [turn, place, size] (to-poses.js). Null if it isn't in yet.
  function traceOf(o, c, times) {
    const e = things.get(o.id)?.entry, only = { ...o, props: { ...o.props, idle: "none" }, clips: [{ ...c, blendIn: 0, blendOut: 0 }] }, was = [now.t, now.music], out = [];
    if (!e?.rig) return null;
    try {
      for (const t of times) {
        now.t = t; now.music = audio.musicAt(t);
        const layers = layersOf(only, t, e);
        if (!layers.length) return null;
        e.rig.pose(layers);
        out.push(new Map([...e.rig.nodes].filter(([name, n]) => n.isBone && posable(name)).map(([name, n]) => [name, [...n.quaternion.toArray(), ...n.position.toArray(), ...n.scale.toArray()]])));
      }
    } finally { [now.t, now.music] = was; version++; }
    return { frames: out, tall: e.tall, rig: e.rig };
  }
  // How an emote's feet cover the ground (walk.js), at her built size.
  const STANDING = { pace: 0.5, gait: null }; // until its animation's in
  function strideFor(e, id) {
    const entry = emoteFor(E.byId.get(id), e.outfit), clip = entry && anim(e.tall ? entry.tallFile : entry.file);
    if (!clip || !e.rig) return STANDING;
    e.strides ??= new Map();
    if (!e.strides.has(id)) e.strides.set(id, strideOf(e.rig, clip, e.group.children[0]));
    return e.strides.get(id);
  }
  // The same in the world, for someone as she is now, once everything it needs is in.
  async function paceOf(o, id) {
    for (let i = 0; i < 80; i++) {
      const e = things.get(o.id)?.entry;
      if (e?.rig) { const x = emoteFor(E.byId.get(id), e.outfit); if (x && anim(e.tall ? x.tallFile : x.file)) return strideFor(e, id).pace * e.group.children[0].scale.z; }
      await new Promise(r => setTimeout(r, 100));
    }
    return 0.5;
  }
  function emoteLayer(id, t, e, loop) {
    const entry = emoteFor(E.byId.get(id), e.outfit);
    if (!entry) return null;
    const clip = anim(e.tall ? entry.tallFile : entry.file);
    if (!clip) return null;
    const range = entry[e.tall ? "tallLoop" : "loop"];
    if (entry.idle) return { clip, time: mod(t, clip.duration) };
    if (loop && range) { const f = emoteLoopFrame(id, range, Math.max(0, t), true); return { clip, time: f.time, from: f.from ? { clip, time: f.from.time, weight: f.from.weight } : null }; }
    return { clip, time: loop ? mod(t, clip.duration) : clamp(t, 0, clip.duration) };
  }
  function danceLayers(c, t, e, slot) {
    if (!D.byId.has(c.ref) || (e.tall && !D.byId.get(c.ref).tall)) return [];
    const clip = anim(danceUrl(c.ref, e.tall, slot));
    if (!clip) return [];
    const at = m => {
      const lock = c.sync && m?.grid && lockFor(c.ref, clip, e.tall, m);
      const time = lock ? lock.start + lock.rate * m.songT + c.offset : (t - c.start) * c.speed + c.offset;
      return { clip, time: c.loop || lock ? mod(time, clip.duration) : clamp(time, 0, clip.duration), w: 1 };
    };
    const m = now.music, here = at(m);
    // The song just changed under her: ease from the old song's timing into the new one's.
    if (c.sync && m && m.clip.start > c.start + EPS && t - m.clip.start < 0.35) {
      const was = audio.musicAt(m.clip.start - 0.001);
      return [at(was && { ...was, songT: was.songT + t - m.clip.start + 0.001 }), { ...here, w: smooth01((t - m.clip.start) / 0.35) }];
    }
    return [here];
  }

  // --- Props ---
  function makeProp() {
    const holder = new THREE.Group(), body = new THREE.Group(), shadow = newShadow(), shapes = new Map(), ambient = newAmbient();
    holder.add(body);
    propGroup.add(holder, shadow);
    holder.rotation.order = "YXZ";
    let shown = null;
    function want(id) {
      const entry = P.byId.get(id);
      if (!entry) return null;
      let s = shapes.get(id);
      if (!s) {
        shapes.set(id, s = { entry, mesh: null });
        track((entry.user ? userPropModel(id) : propTemplate(loader, id)).then(template => { s.mesh = template.clone(); s.mesh.visible = false; lightTree(s.mesh, propAmbient); body.add(s.mesh); }), entry.name);
      }
      return s;
    }
    return {
      holder, body, ambient,
      get entry() { return shown?.entry ?? null; },
      get model() { return shown?.mesh ?? null; },
      load(o) { for (const id of allValues(o, "model")) want(id); },
      hide() { holder.visible = shadow.visible = false; },
      update(o) {
        for (const id of allValues(o, "model")) want(id);
        const next = want(val(o, "model"));
        if (next?.mesh && next !== shown) { if (shown?.mesh) shown.mesh.visible = false; shown = next; shown.mesh.visible = true; }
        const p = vec(o, "position"), r = vec(o, "rotation"), st = vec(o, "stretch"), k = (shown?.entry.scale ?? 1) * val(o, "size");
        body.scale.set(k * st[0], k * st[1], k * st[2]);
        const [id, bone] = String(val(o, "attach")).split("|"), who = id && things.get(id), node = who?.rig?.hand(bone);
        const on = !o.hidden && val(o, "visible") && (!id || !!who?.group?.visible);
        holder.visible = on;
        setEuler([r[0], r[1] + (o.props.spin ?? 0) * now.t, r[2]]);
        holder.matrixAutoUpdate = !node;
        if (node) {
          holder.matrix.multiplyMatrices(boneFrame(node, m1), m2.compose(v1.fromArray(p), q1.setFromEuler(euler), s1.set(1, 1, 1)));
          holder.matrixWorldNeedsUpdate = true;
        } else { holder.position.fromArray(p); holder.rotation.copy(euler); }
        holder.updateMatrixWorld(true);
        this.held = on && !!node;
        const [sx = 0.3, , sz = 0.3] = shown?.entry.size ?? [];
        shadow.visible = on && !node && now.shadows && Math.abs(r[0]) < 60 && Math.abs(r[2]) < 60 && !!shown?.mesh;
        shadow.position.set(p[0], Math.max(0, p[1] < 0 ? p[1] : 0) + 0.003, p[2]);
        shadow.rotation.y = euler.y;
        const lift = 1 + Math.max(0, p[1]) * 1.2;
        shadow.scale.set(Math.max(sx * k * st[0] * 1.3, 0.06) / lift, 1, Math.max(sz * k * st[2] * 1.3, 0.06) / lift);
      },
      drop() { propGroup.remove(holder, shadow); },
    };
  }
  const propAmbient = newAmbient();

  // --- Videos on the stage ---
  const screens = createScreens({ media, track, changed: () => version++ });
  // Which clip a screen's showing at t, and how far into its file: { clip, t, seconds }.
  function showing(o, t) {
    const clip = o.clips.findLast(c => c.kind === "video" && c.start <= t + EPS && endOf(c) > t + EPS);
    return clip && { clip, ...into(clip, t) };
  }
  function into(clip, t) { const f = screens.info(clip.media), at = (t - clip.start) * clip.speed + clip.offset; return { file: f, t: !f || f.seconds === Infinity ? 0 : clip.loop ? mod(at, f.seconds) : clamp(at, 0, f.seconds), over: !!f && !clip.loop && at > f.seconds }; }
  // What's on it right now, ready to draw: { now, still (a picture), tex, fade, wide }.
  function onIt(o, on) {
    const mid = filming && shot.get(o.id), at = on && showing(o, now.t), x = at && mid && mid.clip !== at.clip ? mid : at, still = x && x.file?.seconds === Infinity;
    const tex = x && (still ? picture(x.clip.media) : screens.frame(`${o.id}/${x.clip.id}`, x.clip.media, x.t, { rolling: !filming && !x.over && !!rolling?.(), speed: x.clip.speed }));
    // The next one's got ready just before it's needed.
    const next = on && !filming && o.clips.find(c => c.kind === "video" && c.start > now.t + EPS && c.start < now.t + 1.5 && c !== x?.clip);
    if (next && screens.info(next.media)?.url) screens.frame(`${o.id}/${next.id}`, next.media, into(next, next.start).t);
    const c = x?.clip, f = x?.file ?? o.clips.map(c => screens.info(c.media)).find(Boolean);
    return { now: x, still, tex, wide: f ? f.w / f.h : 0, fade: c ? Math.max(0, Math.min(1, c.fadeIn > 0 ? (now.t - c.start) / c.fadeIn : 1, c.fadeOut > 0 ? (endOf(c) - now.t) / c.fadeOut : 1)) : 0 };
  }
  function makeVideo() {
    const holder = new THREE.Group(), geo = new THREE.PlaneGeometry(1, 1, 48, 1), mesh = new THREE.Mesh(geo, videoLook({ side: THREE.DoubleSide })), u = mesh.material.uniforms;
    mesh.onBeforeRender = r => { u.linearOut.value = r.getRenderTarget() ? 1 : 0; };
    holder.rotation.order = "YXZ";
    propGroup.add(holder.add(mesh));
    let shape = "";
    function bend(wide, curve) { // it stands on its bottom edge, and curves round whoever's in front
      const key = `${wide.toFixed(4)}|${curve.toFixed(4)}`;
      if (key === shape) return;
      shape = key;
      const p = geo.attributes.position, r = Math.abs(curve) < 1e-3 ? 0 : wide / (curve * Math.PI);
      for (let i = 0; i < p.count; i++) { const x = (i % 49 / 48 - 0.5) * wide; p.setXYZ(i, r ? r * Math.sin(x / r) : x, i < 49 ? 1 : 0, r ? r * (1 - Math.cos(x / r)) : 0); }
      p.needsUpdate = true;
      geo.computeBoundingSphere(); geo.computeBoundingBox();
    }
    return {
      holder, mesh, wide: 16 / 9,
      load(o) { for (const c of o.clips) screens.info(c.media); },
      hide() { holder.visible = false; },
      update(o) {
        const on = !o.hidden && val(o, "visible"), { now: now1, still, tex, wide, fade } = onIt(o, on);
        if (wide) this.wide = wide;
        const st = vec(o, "stretch"), size = val(o, "size"), cut = val(o, "cut");
        bend(this.wide, val(o, "curve"));
        holder.position.fromArray(vec(o, "position")); holder.rotation.copy(setEuler(vec(o, "rotation"))); holder.scale.set(size * st[0], size * st[1], size * st[2]);
        holder.visible = on;
        mesh.visible = !!tex;
        if (tex) {
          u.map.value = tex; u.linear.value = still ? 1 : 0; u.light.value = val(o, "light"); u.opacity.value = val(o, "opacity") * fade;
          u.keyed.value = cut ? 1 : 0; u.range.value = val(o, "cutRange"); u.soft.value = val(o, "cutSoft");
          if (cut) rawColor(u.cut, cut);
          mesh.material.transparent = !!cut || u.opacity.value < 1 || !!now1.file.clear;
        }
        holder.updateMatrixWorld(true);
      },
      drop() { propGroup.remove(holder); geo.dispose(); mesh.material.dispose(); },
    };
  }
  // For an export: the exact frames of whatever a scene has on at t. (With motion blur, a frame just after a cut from one clip to
  // the next is drawn from a moment before it too: only the one that's on in the middle is ready, so it's that all along.)
  const shot = new Map();
  async function still(s, t) {
    shot.clear();
    const list = s.objects.filter(o => showsVideo(o) && !o.hidden && valueOf(o, "visible", t)), wait = list.flatMap(o => o.clips).map(c => { screens.info(c.media); return c; });
    if (!wait.length) return;
    await screens.ready();
    for (const o of list) { const x = showing(o, t); if (x?.file) shot.set(o.id, x); if (x?.file?.seconds === Infinity) { picture(x.clip.media); await textures.get(x.clip.media)?.wait; } }
    await screens.seek(list.map(o => { const x = showing(o, t); return x?.file?.url && { key: `${o.id}/${x.clip.id}`, id: x.clip.media, t: x.t }; }).filter(Boolean));
  }

  // --- Bits of the stage that have been moved ---
  const BACK = new THREE.Matrix4();
  function makePiece() {
    const holder = new THREE.Group(), pivot = new THREE.Vector3(), half = new THREE.Vector3();
    holder.matrixAutoUpdate = false;
    let list = null;
    const clear = () => { holder.clear(); holder.removeFromParent(); list = null; };
    return {
      holder, half, get box() { return list && this.made.box; }, made: null,
      load() {}, hide() { holder.visible = false; },
      update(o) {
        const L = shownStage?.id === o.props.stage ? shownStage : null, made = L && pieces.get(o.id);
        if (!made) { if (list) clear(); this.made = null; return; }
        if (made.list !== list) { holder.clear(); list = made.list; const own = L.scenery.draw(list); if (own.length) holder.add(...own); const b = made.box; half.set(b[3] - b[0], b[4] - b[1], b[5] - b[2]).multiplyScalar(0.5); pivot.fromArray(L.scenery.foot(made.box)); }
        this.made = made;
        if (holder.parent !== L.holder) L.holder.add(holder);
        holder.visible = !o.hidden && val(o, "visible");
        const st = vec(o, "stretch"), k = val(o, "size");
        holder.matrix.compose(v1.fromArray(vec(o, "position")), q1.setFromEuler(setEuler(vec(o, "rotation"))), s1.set(k * st[0], k * st[1], k * st[2])).multiply(BACK.makeTranslation(-pivot.x, -pivot.y, -pivot.z));
        holder.matrixWorldNeedsUpdate = true;
        holder.updateMatrixWorld(true);
      },
      drop: clear,
    };
  }
  let piecesKey = "", pieces = new Map(); // the ones on the stage that's showing: object id -> { list, box }
  function takeOut() {
    const L = shownStage?.ready ? shownStage : null;
    if (!L) { pieces = new Map(); piecesKey = ""; return; }
    const list = doc.project.objects.filter(o => o.type === "piece" && o.props.stage === L.id && o.props.from).map(o => ({ id: o.id, from: o.props.from, reach: o.props.reach ?? 1, copy: !!o.props.copy }));
    piecesKey = JSON.stringify(list);
    pieces = L.scenery.apply(list);
  }
  // How high the ground is: the stage's own, or something that's been put there.
  const down = new THREE.Raycaster(), DOWN = new THREE.Vector3(0, -1, 0), up1 = new THREE.Vector3();
  function groundAt(x, z, maxY = 6) {
    if (!shownStage) return 0;
    let y = shownStage.b.propHeight(x, z, maxY);
    for (const id of pieces.keys()) {
      const h1 = things.get(id)?.holder;
      if (!h1?.visible) continue;
      down.set(up1.set(x, maxY + 0.02, z), DOWN);
      for (const hit of down.intersectObject(h1, true)) if (hit.object.material.userData.solid && hit.point.y > y && up1.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).y > 0.7) y = hit.point.y;
    }
    return y;
  }

  // A bone's frame in the world, evenly scaled by her size.
  function boneFrame(node, out) {
    node.updateWorldMatrix(true, false);
    node.matrixWorld.decompose(v2, q1, s1);
    return out.compose(v2, q1, s1.setScalar((s1.x + s1.y + s1.z) / 3));
  }

  // How far each foot should be shifted to stay where it was set down, while she walks.
  function plants(o, e) {
    const out = [];
    if (!o.clips.some(c => c.stride)) return out;
    const clips = o.clips.filter(c => !c.limb), end = doc.project.settings.duration, legs = (c, s) => c.kind !== "pose" || c.keys.some(k => ["Hip", `Thigh${s}`, `Knee${s}`, `Ankle${s}`].some(b => k.bones[b]));
    clips.forEach((c, i) => {
      const w = c.kind === "emote" && c.stride && E.byId.get(c.ref)?.idle ? weightOf(c, clips, now.t, end) : 0;
      const shows = limb => clips.slice(i + 1).reduce((x, d) => x > 0 && legs(d, limb.slice(-2)) ? x * (1 - weightOf(d, clips, now.t, end)) : x, w); // only as much as the walk still shows, on that leg
      const stride = w > 0 && e.strides?.get(c.ref), size = e.group.children[0].scale.z;
      if (stride?.gait) out.push(...plantsOf({ o, c, stride, t: now.t, rev: doc.rev, pace: stride.pace * size, size, placeAt: x => placeAt(o, x) }).map(x => ({ ...x, w: x.w * shows(x.limb) })));
    });
    return out;
  }
  // Runs `f` with her as her dance or pose has her, before anything's held: for what's read off her into pose keys.
  function unheld(o, f) {
    if (!holds.holding(o)) return f();
    holds.skip = o.id; update(now.t, { dt: 0 });
    try { return f(); } finally { holds.skip = null; update(now.t, { dt: 0 }); }
  }
  const limp = createLimp({ doc, things, groundAt, stand, layersOf, placeOf: standingAt, changed: () => { version++; ownTurns++; },
    at(t, f) { const was = [now.t, now.music]; now.t = t; now.music = audio.musicAt(t); try { return f(); } finally { [now.t, now.music] = was; } },
    stageAt: t => { const o = doc.project.objects.find(x => x.type === "scene"); return o ? valueOf(o, "stage", t) : ""; },
    stageNow: () => ({ id: shownStage?.id ?? "", ready: !!shownStage?.ready, key: piecesKey }),
  });
  const holds = createHolds({ doc, things, now, plants, groundAt, limp });

  // --- The jukebox ---
  const juke = { group: new THREE.Group(), model: null, setLamp: null, setCover: null, cover: null, lamp: null, note: null, ambient: newAmbient(), loading: false };
  juke.group.visible = false;
  juke.group.rotation.order = "YXZ";
  propGroup.add(juke.group);
  const notes = createNotes({ color: "#3a7bff", center: new THREE.Vector3(0.4, 0.64, 0.45), radius: { x: 0.5, y: 0.2 }, seed: 7 });
  notes.group.visible = false;
  scene.add(notes.group);
  const jukeShadowless = new Set();
  function loadJukebox() {
    juke.loading = true;
    track(loader.loadAsync("props/jukebox.glb").then(gltf => {
      juke.model = gltf.scene;
      juke.setLamp = prepareJukebox(juke.model, 5);
      juke.setCover = prepareJacket(juke.model);
      addOutline(juke.model);
      lightTree(juke.model, juke.ambient);
      juke.group.add(juke.model);
    }), "The jukebox");
  }
  let coverFor = "";
  // One of the show's own pieces: the dancefloor, the lasers, a disco ball...
  function makeSet() {
    const piece = createShowpiece({ solid: propGroup, light: glowGroup, jukeModel: () => { if (!juke.loading) loadJukebox(); return juke.model; } });
    return Object.assign(piece, {
      load(o) { if (o.props.what === "jukebox" && !juke.loading) loadJukebox(); },
      show(o, fx, calm) {
        const st = vec(o, "stretch"), size = val(o, "size");
        piece.update({ kind: val(o, "what"), on: !o.hidden && val(o, "visible"), strength: val(o, "strength"), color: val(o, "color"), b: beatNow, time: now.t, colors: [val(fx, "colorA"), val(fx, "colorB")], calm, dark: now.dark, location: !!shownStage },
          g => { g.position.fromArray(vec(o, "position")); g.rotation.copy(setEuler(vec(o, "rotation"))); g.scale.set(size * st[0], size * st[1], size * st[2]); });
      },
    });
  }
  const jukes = () => doc.project.objects.some(x => x.type === "set" && x.props.what === "jukebox" && !x.hidden); // any more of them
  function updateJukebox(o) {
    const on = !o.hidden && val(o, "visible"), more = jukes();
    if ((on || more) && !juke.loading) loadJukebox();
    juke.group.visible = on && !!juke.model;
    notes.group.visible = juke.group.visible && val(o, "notes");
    if (!juke.model || !on && !more) return;
    const p = vec(o, "position"), size = val(o, "size");
    juke.group.position.fromArray(p);
    juke.group.rotation.copy(setEuler(vec(o, "rotation")));
    juke.group.scale.setScalar(JUKE_SCALE * size);
    juke.group.updateMatrixWorld(true);
    juke.ambient.value.copy(now.castLight);
    notes.group.position.fromArray(p);
    notes.group.scale.setScalar(size);
    const mode = val(o, "lampMode"), lamp = mode === "off" ? 0 : mode === "rainbow" ? "rainbow" : val(o, "lamp");
    if (lamp !== juke.lamp) juke.setLamp(juke.lamp = lamp);
    const note = val(o, "noteMode") === "rainbow" ? "rainbow" : val(o, "noteColor");
    if (note !== juke.note) notes.setColor(juke.note = note);
    juke.model.userData.lampScroll = mod(now.t * 1000 / LAMP_PERIOD_MS, 1);
    const song = now.music?.clip.song ?? "";
    if (song !== coverFor) {
      coverFor = song;
      if (!song) juke.setCover(null);
      else track(songs().then(L => L.covers.has(song.replace(/\.[^.]+$/, "") + ".jpg") ? loadCover(song) : null).then(tex => { if (coverFor === song) juke.setCover(tex); else tex?.dispose(); }), "An album cover");
    }
  }

  // --- Cameras ---
  // Where to aim at someone: "uma id" -> a point in the world (null if she isn't there).
  function pointOf(id, part = "body", out = new THREE.Vector3()) {
    const o = doc.get(id), th = things.get(id);
    if (!o) return null;
    if (o.type === "uma") {
      const p = vec(o, "position");
      if (part === "head" && th?.rig?.head && th.group.visible) return out.setFromMatrixPosition(th.rig.head.matrixWorld).add(v2.set(0, (th.entry.tall ? 0.08 : 0.12) * val(o, "size"), 0));
      const node = PART_BONES[part] && th?.group?.visible && th.rig?.hand(PART_BONES[part]);
      if (node) return out.setFromMatrixPosition(node.matrixWorld);
      const k = val(o, "size") * (th?.group?.userData.canonicalScale ?? 1);
      return out.set(p[0], p[1] + (part === "feet" ? 0 : (th?.entry?.tall ? 0.95 : 0.5) * k), p[2]);
    }
    if (o.type === "prop" && th?.holder) return out.setFromMatrixPosition(th.holder.matrixWorld);
    if (o.type === "video" && th?.holder) return out.set(0, part === "feet" ? 0 : 0.5, 0).applyMatrix4(th.holder.matrixWorld);
    if (o.type === "piece" || o.type === "set") return th?.made ? out.set((th.box[0] + th.box[3]) / 2, th.box[1] + (part === "feet" ? 0 : th.half.y), (th.box[2] + th.box[5]) / 2).applyMatrix4(th.holder.matrixWorld) : out.fromArray(vec(o, "position"));
    if (o.props.position || defMap[o.type].position) return out.fromArray(vec(o, "position")).add(v2.set(0, o.type === "jukebox" ? 0.45 * val(o, "size") : 0, 0));
    return null;
  }
  const wave = (t, s) => Math.sin(t * 1.7 + s) * 0.5 + Math.sin(t * 3.1 + s * 2.3) * 0.3 + Math.sin(t * 5.3 + s * 4.1) * 0.2;
  // A camera object at the current time: { position, target, fov, roll }.
  function cameraState(o, still = false) { // still: without its shake (while it's being moved)
    const position = vec(o, "position").slice(), target = vec(o, "target").slice(), follow = val(o, "follow"), mode = val(o, "followMode");
    const point = follow && pointOf(follow, val(o, "followPart"))?.toArray(), at = point && heldAt(point, vec(o, "trackFrom"), val(o, "trackAcross"), val(o, "trackUp"));
    let fov = val(o, "fov");
    if (at) {
      const off = vec(o, "aimOffset");
      for (let i = 0; i < 3; i++) { target[i] = at[i] + off[i]; if (mode === "ride") position[i] += at[i]; }
      if (mode !== "ride" && val(o, "trackSize")) fov = zoomed(fov, val(o, "trackFar"), distance(position, point));
    }
    const s = { id: o.id, position, target, fov, roll: val(o, "roll"), follow: at ? follow : null, anchor: at || null, point: point || null, mode };
    if (!still) shakeIt(o, s);
    return s;
  }
  function shakeIt(o, s) {
    const shake = val(o, "shake"), beat = val(o, "beatShake");
    if (shake > 0) {
      const t = phaseAt(o.tracks.shakeSpeed, u => valueOf(o, "shakeSpeed", u), now.t), seed = o.id.charCodeAt(1) || 1;
      // From one style to the next, both for a moment.
      const T = o.tracks.shakeKind, i = T?.length ? keyBefore(T, now.t) : -1, x = i > 0 ? clamp((now.t - T[i].t) / 0.4, 0, 1) : 1, w = x * x * (3 - 2 * x), kind = val(o, "shakeKind");
      for (const [name, part] of w < 1 && T[i - 1].v !== kind ? [[T[i - 1].v, 1 - w], [kind, w]] : [[kind, 1]]) {
        if (name !== "handheld") { applyShake(s, carried(name, t, seed), shake * part); continue; }
        const k = shake * part * 0.12;
        for (let i = 0; i < 3; i++) { s.position[i] += wave(t, seed + i * 7) * k * 0.4; s.target[i] += wave(t * 1.3, seed + 31 + i * 5) * k; }
        s.roll += wave(t, 91) * (shake * part) * 2;
      }
    }
    if (beat > 0 && beatNow) { // (the beat's from the last update, which can be a moment either side of the time that's asked for)
      const off = now.t - beatNow.made;
      applyShake(s, onTheBeat({ grid: beatNow.grid, t: Math.max(0, beatNow.t + off), dropAge: beatNow.dropAge + off, dropSeed: beatNow.dropSeed }, val(o, "beatKind"), val(o, "beatOn"), val(o, "beatSense")), beat);
    }
  }
  const liveCamera = t => { const sc = doc.get("scene") ?? doc.project.objects.find(o => o.type === "scene"), id = valueOf(sc, "camera", t); return doc.get(id)?.type === "camera" ? doc.get(id) : doc.project.objects.find(o => o.type === "camera"); };
  // Where the live camera is at another moment, with everyone as they are now.
  function lensAt(t, cam, aspect) {
    const was = now.t;
    now.t = t;
    try { const s = cameraState(liveCamera(t)); aim(cam, fit ? { ...s, fov: wider(s.fov, fit(doc.project.scene, t)) } : s, aspect); } finally { now.t = was; }
    cam.updateMatrixWorld();
  }
  function aim(cam, s, aspect) {
    cam.position.fromArray(s.position);
    cam.up.set(0, 1, 0);
    cam.lookAt(v1.fromArray(s.target));
    if (s.roll) cam.rotateZ(-s.roll * DEG);
    cam.fov = s.fov;
    cam.aspect = aspect;
    cam.near = 0.03;
    cam.far = shownStage ? STAGE_FAR : FAR + Math.max(cam.position.length(), 1);
    cam.zoom = 1;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
  }

  // --- Lights ---
  const beams = new Map();
  function updateLights(beat) {
    const states = [], seen = new Set();
    for (const o of doc.project.objects) {
      if (o.type !== "light" || o.hidden || !val(o, "on")) continue;
      const strobe = val(o, "strobe"), pulse = beat ? Math.exp(-beat.frac * 5) : 1;
      const s = { kind: val(o, "kind"), position: vec(o, "position"), target: vec(o, "target"), color: val(o, "color"), intensity: val(o, "intensity") * (1 - strobe + strobe * pulse), range: val(o, "range"), angle: val(o, "angle"), soft: val(o, "soft"), onCast: o.props.onCast !== false, onStage: o.props.onStage !== false };
      states.push(s);
      const beam = s.kind === "spot" ? val(o, "beam") : 0;
      if (beam > 0 && s.intensity > 0) {
        let m = beams.get(o.id);
        if (!m) beams.set(o.id, m = scene.add(createBeam()).children.at(-1));
        seen.add(o.id);
        m.visible = true;
        m.position.fromArray(s.position);
        m.lookAt(v1.fromArray(s.target));
        const len = Math.min(s.range, m.position.distanceTo(v1) * 1.25), r = Math.tan(s.angle * DEG) * len;
        m.scale.set(r, r, len);
        m.material.uniforms.color.value.set(s.color);
        m.material.uniforms.alpha.value = Math.min(1, beam * Math.min(1.6, s.intensity)) * 0.55;
      }
    }
    for (const [id, m] of beams) if (!seen.has(id)) { if (doc.get(id)) m.visible = false; else { scene.remove(m); m.material.dispose(); beams.delete(id); } }
    setLights(states);
  }

  // --- The effects' settings at t ---
  let beatNow = null;
  function beatFor() {
    const m = now.music;
    let grid = m?.grid ?? null, t = m?.songT ?? now.t;
    if (!grid) {
      const sc = doc.project.objects.find(o => o.type === "scene"), period = 60 / (sc.props.bpm ?? 120);
      grid = { source: "custom", n: 1e6, period, duration: 0, offset: 0, down: 0, energy: null, drops: [], bpm: 60 / period };
      t = now.t;
    }
    curGrid = grid;
    const b = beatAt(grid, Math.max(0, t));
    b.grid = grid; b.made = now.t;
    const fx = doc.project.objects.find(o => o.type === "fx"), hits = fx?.tracks.hit, i = hits ? keyBefore(hits, now.t) : -1;
    if (i >= 0 && now.t - hits[i].t < b.dropAge) { b.dropAge = now.t - hits[i].t; b.dropSeed = 100 + i; }
    return b;
  }
  function updateFx(o, sceneObj) {
    const st = stageFx.settings, on = !o.hidden && val(o, "on");
    st.enabled = on;
    st.on = {}; st.level = {}; st.color = {};
    for (const [k, , tint] of FX) { st.on[k] = val(o, k); st.level[k] = val(o, k + "Level"); if (tint) st.color[k] = val(o, k + "Color"); }
    st.crowdLevel = val(o, "crowdLevel"); st.spotCount = val(o, "spotCount");
    st.disco = on && val(o, "disco"); st.festive = on && val(o, "festive");
    st.location = !!shownStage;
    // The concert effects keep their own pink and cyan until the two shared colours are changed from what they started as.
    const a = val(o, "colorA"), b = val(o, "colorB");
    st.pair = a + b === val(o, "pairFrom") ? null : pairOf(a, b);
    // Where the show's centred: around the cast, or where it's put.
    const size = val(o, "size");
    let x = 0, z = 0, w = 0, d = 0, tall = false;
    if (val(o, "follow") && visibleUmas.length) {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const g of visibleUmas) { const p = g.position; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); tall ||= g.userData.isTall; }
      x = (x0 + x1) / 2; z = (z0 + z1) / 2; w = x1 - x0; d = z1 - z0;
    } else { const p = vec(o, "position"); x = p[0]; z = p[2]; tall = visibleUmas.some(g => g.userData.isTall); }
    const k = (tall ? 1.4 : 1) * size;
    st.crowd = { x, z, width: (w + 2.2) * k, depth: (d + 1.8) * k };
    st.spread = st.crowd.width / 1.8; st.centerX = x; st.centerZ = z; st.tall = tall;
    const room = val(o, "room"), lum = c => { const n = parseInt(c.slice(1), 16); return ((n >> 16) * 0.3 + (n >> 8 & 255) * 0.59 + (n & 255) * 0.11) / 255; };
    const dark = room === "auto" ? (shownStage ? S.byId.get(shownStage.id)?.night || val(sceneObj, "stageLight") < 0.6 : lum(val(sceneObj, "bgTop")) + lum(val(sceneObj, "bgBottom")) < 0.7) : room === "dark";
    const file = now.music?.clip.song;
    now.dark = dark;
    stageFx.setLook({ colors: [val(o, "colorA"), val(o, "colorB")], intensity: val(o, "intensity"), dark, sad: false, genre: file ? facets?.[file]?.[0] ?? null : null });
  }
  let lastPair = null, pairFor = "";
  function pairOf(a, b) {
    if (pairFor !== a + b) { pairFor = a + b; const [x, y] = [a, b].map(c => new THREE.Color(c)); lastPair = [x, y, ...[x, y].map(c => c.clone().lerp(new THREE.Color("#ffffff"), 0.3))]; }
    return lastPair;
  }
  let facets = null;
  songs().then(s => { facets = s.facets; }).catch(() => {});

  const whereFx = kind => whereNow(kind, stageFx.group, stageFx.settings.crowd ?? { x: 0, z: 0, width: 2.2, depth: 1.8 });

  function updateScene(o) {
    for (const id of allValues(o, "stage")) if (id && !bad.has(id)) locationFor(id);
    const id = val(o, "stage"), next = bad.has(id) ? null : locationFor(id);
    if (!id || bad.has(id)) shownStage = null; else if (next) shownStage = Object.assign(next, { id });
    for (const [key, L] of locations) L.holder.visible = L === shownStage;
    wash.visible = !shownStage;
    rawColor(wash.material.uniforms.top, val(o, "bgTop"));
    rawColor(wash.material.uniforms.bottom, val(o, "bgBottom"));
    const pic = picture(val(o, "bgImage"));
    wash.material.uniforms.on.value = pic ? 1 : 0;
    wash.material.uniforms.picture.value = pic;
    now.shadows = val(o, "shadows");
    now.castLight.set(val(o, "castTint")).multiplyScalar(val(o, "castLight"));
    if (shownStage) {
      const { b } = shownStage, color = val(o, "fogColor"), distance = val(o, "fogDistance"), key = `${color}|${distance}`;
      if (key !== shownStage.fogKey) { shownStage.fogKey = key; b.setFog({ color, distance }); }
      scene.background = shownStage.holder.background;
      if (val(o, "matchStage")) now.castLight.multiply(b.umaTint);
    } else scene.background = null;
    propAmbient.value.copy(now.castLight);
  }

  // --- Every frame ---
  const MAKERS = { uma: makeUma, prop: makeProp, video: makeVideo, piece: makePiece, set: makeSet };
  let rolling = null; // () => whether it's playing (main.js says)
  let lastT = null, lastScene = null, join = null; // join: the transition being drawn, { kind, k } (film.js)
  let shows = null; // the project it's last been brought up to date with
  function update(t, { dt = 1 / 60, film = false, flows = false } = {}) {
    shows = doc.project;
    filming = film;
    // Calmer effects while editing, for anyone flashes trouble. An export always has them as they are.
    stageFx.settings.reduced = stageFx.settings.hideMoving = !film && (settings.calm === "on" || settings.calm === "auto" && calmAsked.matches);
    const jumped = lastT === null || t < lastT - 1e-3 || t - lastT > Math.max(0.3, dt * 3) || lastScene !== doc.project.scene;
    lastScene = doc.project.scene;
    now.t = t;
    lastT = t;
    now.flows = !!flows;
    warmNow = warmScenes();
    const project = doc.project, find = type => project.objects.find(o => o.type === type);
    now.music = audio.musicAt(t);
    const sceneObj = find("scene");
    updateScene(sceneObj);
    beatNow = beatFor();
    for (const [id, th] of things) if (!doc.get(id)) { if (warmNow.some(s => s.objects.some(o => o.id === id))) th.hide(); else { th.drop(); things.delete(id); } }
    takeOut();
    limp.prepare(sceneOf(project), t, `${doc.rev}|${version - ownTurns}|${pending.size}`, film);
    const list = [];
    for (const o of project.objects) {
      if (!MAKERS[o.type]) continue;
      let th = things.get(o.id);
      if (!th) things.set(o.id, th = MAKERS[o.type]());
      if (o.type === "uma") { th.update(o, dt, jumped); list.push([o, th]); }
    }
    visibleUmas = list.map(([, th]) => th.group).filter(g => g?.visible);
    updateJukebox(find("jukebox"));
    now.live = cameraState(liveCamera(t));
    holds.applyAll(list.filter(([o]) => trying?.id !== o.id));
    for (const [o, th] of list) th.settle(o, dt);
    held = [];
    for (const o of project.objects) if (o.type !== "uma" && o.type !== "set" && MAKERS[o.type]) { const th = things.get(o.id); th.update(o); if (th.held) held.push(th.holder); }
    if (now.live.follow) now.live = cameraState(liveCamera(t)); // someone they follow has turned her head since
    updateLights(beatNow);
    updateFx(find("fx"), sceneObj);
    for (const o of project.objects) if (o.type === "set") things.get(o.id).show(o, find("fx"), stageFx.settings.reduced);
    if (now.live.follow && doc.get(now.live.follow)?.type === "set") now.live = cameraState(liveCamera(t)); // (they've only just been moved)
    if (performance.now() - tidyAt > 1000) tidy();
  }

  const post = createPost(renderer);
  post.onFonts = () => version++;
  const cams = new Map(); // view key -> its camera
  let nudge = null; // [x, y]: the picture shifted by part of a pixel, for an export that smooths by mixing several (export.js)
  let fit = null; // (scene id, t) -> how much wider the live camera looks, for a picture of another shape (framing.js)
  const NEUTRAL = { exposure: 0, contrast: 1, saturation: 1, temperature: 0, hue: 0, glow: 0, vignette: 0, split: 0, blur: 0, grain: 0, pixelate: 0, bars: 0, fade: 0, fadeColor: "#000000" };
  const POST_KEYS = Object.keys(NEUTRAL);
  // Draws one view into the bottom left `w` x `h` pixels of the canvas. view: { key, camera (a THREE camera) or
  // state (cameraState), finished (with the Picture, text and overlays), helpers (gizmos and icons), bare
  // (a colour: only the cast, props and jukebox over it) }.
  function draw({ key = "main", camera = null, state = null, w, h, finished = false, helpers: icons = false, bare = null }) {
    const ratio = renderer.getPixelRatio();
    let cam = camera;
    if (!cam) { cam = cams.get(key); if (!cam) cams.set(key, cam = new THREE.PerspectiveCamera()); aim(cam, fit ? { ...state, fov: wider(state.fov, fit(doc.project.scene, now.t)) } : state, w / h); }
    if (nudge) cam.setViewOffset(w, h, nudge[0], nudge[1], w, h); else if (cam.view?.enabled) cam.clearViewOffset();
    post.nudge(nudge ? nudge[0] / w : 0, nudge ? nudge[1] / h : 0);
    renderer.setViewport(0, 0, w / ratio, h / ratio);
    renderer.setScissor(0, 0, w / ratio, h / ratio);
    renderer.setScissorTest(true);
    helpers.visible = icons;
    if (shownStage) {
      const { b } = shownStage;
      b.update(cam);
      if (filming || !b.fading) b.uniforms.opacity.value = 1;
      b.uniforms.dim.value = valueOf(doc.project.objects.find(o => o.type === "scene"), "stageLight", now.t);
    }
    if (wash.material.uniforms.on.value) { const k = (w / h) / wash.material.uniforms.picture.value.userData.ratio; wash.material.uniforms.fit.value.set(Math.min(1, k), Math.min(1, 1 / k)); }
    const jukeOn = juke.group.visible || !!juke.model && jukes();
    stageFx.pose(beatNow, cam, { playing: true, time: now.t, notes, notesClock: now.t, jukebox: jukeOn ? juke.model : null, settled: true, video: true });
    notes.render(now.t, stageFx.bop);
    if (doc.project.objects.some(o => o.type === "set" && o.props.taken && o.props.what === "tree")) { const own = stageFx.group.getObjectByName("festive tree"); if (own) own.visible = false; }
    for (const th of things.values()) th.face?.(cam);
    const was = bare && { bg: scene.background, hidden: [stageFx.group, glowGroup, sets, wash, ...beams.values()].filter(o => o.visible) };
    if (bare) { for (const o of was.hidden) o.visible = false; scene.background = bare; }
    try {
      if (!bare) show.prepare(renderer, cam);
      renderer.render(scene, cam);
    } finally {
      show.finish();
      if (bare) { scene.background = was.bg; for (const o of was.hidden) o.visible = true; }
      if (cam.zoom !== 1 && camera) { cam.zoom = 1; cam.updateProjectionMatrix(); }
    }
    if (finished) {
      const o = doc.project.objects.find(x => x.type === "post"), look = o.hidden ? NEUTRAL : Object.fromEntries(POST_KEYS.map(k => [k, val(o, k)]));
      const auto = renderer.autoClear;
      renderer.autoClear = false;
      try {
        if (!bare) post.grade(look, w, h, now.t);
        const list = [];
        doc.project.objects.forEach((x, i) => {
          if (!isOverlay(x)) return;
          const s = { id: x.id, type: x.type, order: 8000 - i };
          for (const d of defsOf[x.type]) s[d.path] = val(x, d.path);
          s.visible = s.visible && !x.hidden;
          if (x.type === "image") s.texture = picture(s.image);
          if (x.type === "layer") { const it = onIt(x, s.visible); Object.assign(s, { texture: it.tex || null, linear: it.still ? 1 : 0, wide: it.wide || 16 / 9, opacity: s.opacity * it.fade }); }
          list.push(s);
        });
        post.overlays(list, w / h);
        post.finish(bare ? NEUTRAL : look, w / h);
        if (join && !bare) post.join(join.kind, join.k, w / h);
      } finally { renderer.autoClear = auto; }
    }
    renderer.setScissorTest(false);
    return cam;
  }

  // Copies a drawn view into a 2D canvas (the monitors, thumbnails and pop-out windows).
  function copyTo(target, w, h) {
    const g = target.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(canvas, 0, canvas.height - h, w, h, 0, 0, target.width, target.height);
  }
  // Starts loading everything a scene uses, ahead of it being opened.
  function warmUp(s) {
    if (s.id !== doc.project.scene) warm = [warm[0] ?? doc.project.scene, s.id, ...warm.slice(1).filter(id => id !== s.id)];
    for (const o of s.objects) {
      if (MAKERS[o.type]) { let th = things.get(o.id); if (!th) { things.set(o.id, th = MAKERS[o.type]()); th.hide(); } th.load(o); }
      if (o.type === "scene") { for (const id of allValues(o, "stage")) if (id && !bad.has(id)) locationFor(id); for (const id of allValues(o, "bgImage")) picture(id); }
      if (o.type === "image") for (const id of allValues(o, "image")) picture(id);
      if (o.type === "layer") for (const c of o.clips) screens.info(c.media);
      for (const c of o.clips) if (heard(c)) audio.info(c);
      if (o.type === "uma") for (const id of allValues(o, "sing")) for (const c of s.objects.find(x => x.id === id)?.clips ?? []) if (audio.info(c)) lips.listen(audio.info(c).buffer);
      if (o.type === "uma") for (const key of allValues(o, "model")) {
        const m = readModel(key);
        if (!m) continue;
        const slot = s.objects.filter(x => x.type === "uma").indexOf(o), idle = (o.props.idle ?? "standing-idle") !== "none" && E.byId.get(o.props.idle ?? "standing-idle");
        if (idle) anim(m.tall ? idle.tallFile : idle.file);
        for (const c of o.clips) {
          if (c.kind === "dance" && D.byId.has(c.ref) && (!m.tall || D.byId.get(c.ref).tall)) anim(danceUrl(c.ref, m.tall, slot));
          if (c.kind === "emote") { const x = emoteFor(E.byId.get(c.ref), m.outfit); if (x) anim(m.tall ? x.tallFile : x.file); }
        }
      }
    }
  }
  // Everything the open scene uses, in: resolves once nothing's loading (or after `ms`).
  async function ready(ms = 60000) {
    const until = performance.now() + ms;
    warmUp(sceneOf(doc.project));
    await audio.ready();
    warmUp(sceneOf(doc.project)); // (and what they sing to, now it's here)
    await lips.ready();
    update(now.t);
    while (pending.size && performance.now() < until) await Promise.race([Promise.allSettled([...pending]), new Promise(r => setTimeout(r, 500))]);
    for (const L of locations.values()) { const end = performance.now() + 700; while (L.b.fading && performance.now() < end) { L.b.update(warmCam); await new Promise(r => setTimeout(r, 30)); } }
    update(now.t);
  }

  return {
    renderer, scene, helpers, update, draw, copyTo, ready, cameraState, aim, pointOf, whereFx, boneFrame, things, juke, notes, post, tidy, liveCamera, layersOf, holds, limp, unheld, traceOf, anim, warmUp, paceOf, lips, catalog: { U, D, E, P, S }, rest,
    get join() { return join; }, set join(v) { join = v; }, set fit(f) { fit = f; }, set nudge(v) { nudge = v; },
    get trying() { return trying; }, set trying(v) { trying = v; version++; },
    groundAt, screens, still, showing, get scenery() { return shownStage?.ready ? shownStage.scenery : null; }, get stage() { return shownStage?.id ?? ""; }, get stageRoot() { return shownStage?.ready ? shownStage.b.root : null; }, get stageKey() { return piecesKey; }, lensAt, set rolling(f) { rolling = f; },
    get beat() { return beatNow; }, get now() { return now; }, get version() { return version; }, get loading() { return pending.size; }, get fading() { return !!shownStage?.b.fading; }, get shows() { return shows; }, get stageOn() { return !!shownStage; }, fxKeys: FX_KEYS,
  };
}
