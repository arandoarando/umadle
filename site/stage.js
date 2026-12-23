// Stage effects that keep time with the song: the jukebox's lamp and notes on the beat, a pulse
// across the floor, the backdrop breathing, her outline glowing, spotlights sweeping, a burst
// when the drop hits and a little camera punch on each bar. Everything is posed from a beat
// state (beatAt) so the page and saved videos draw the same thing for the same moment of the song.
//
// Where the beats fall comes from beats.json (tools/beats.py): a whole number of beats over each
// song's loop, the first beat's time, which beat is a bar's "1", each beat's loudness and the
// drops. Without an entry, the score table's BPM spread whole over the loop from its start
// (beats line up but bars and drops aren't known); without a sure BPM, no beat at all, and the
// spotlights just drift.
import * as THREE from "three";

export const EFFECTS = [
  ["jukebox", "Jukebox lamp + notes"],
  ["floor", "Floor pulse"],
  ["backdrop", "Backdrop breathing"],
  ["outline", "Outline glow"],
  ["spots", "Spotlights"],
  ["drops", "Drop bursts"],
  ["punch", "Camera punch"],
];
// Movement that reduced motion (settings.reduced: the OS setting or Settings' toggle) holds still; colour changes stay.
// settings.hideMoving (the page sets it; a free-mode pick beats the OS setting) turns these and the concert effects off.
const MOVES = new Set(["drops", "punch"]);

// The playing song's beat grid, from its decoded loop length (`duration`), its beats.json entry
// (`b`) and its score-table entry (`s`), or null when there's no sure tempo.
export function beatGrid(duration, b, s) {
  if (!duration) return null;
  if (s?.custom && s.bpm > 0 && !s.bpmDoubt) {
    // The app's analysed tracks also bring bars (down), per-beat loudness (energy, 0-9 digits) and drops.
    const period = 60 / s.bpm;
    return { source: "custom", n: Math.max(1, Math.ceil(duration / period)), period, duration,
             offset: mod(s.offset ?? 0, period), down: s.down ?? 0, energy: s.energy ? [...s.energy].map(c => +c / 9) : null,
             drops: s.drops ?? [], bpm: s.bpm };
  }
  if (b?.n) {
    const period = duration / b.n;
    return { source: "beats.json", n: b.n, period, offset: ((b.o % period) + period) % period, down: b.d ?? 0,
             energy: b.e ? [...b.e].map(c => +c / 9) : null, drops: b.x ?? [], bpm: 60 / period };
  }
  if (s?.bpm && !s.bpmDoubt) {
    const n = Math.max(1, Math.round(duration * s.bpm / 60)), period = duration / n;
    return { source: "loop", n, period, offset: 0, down: 0, energy: null, drops: [], bpm: 60 / period };
  }
  return null;
}
// The same tempo squeezed or stretched to a whole number of beats over `seconds`, from 0, with
// no drops: for a GIF, which repeats one dance cycle with no song to keep time with.
export function cycleGrid(grid, seconds) {
  const n = Math.max(1, Math.round(seconds / grid.period));
  return { source: grid.source, n, period: seconds / n, offset: 0, down: 0, energy: null, drops: [], bpm: 60 * n / seconds };
}

// Where `t` seconds into the song (counting on past the loop's end) falls in the grid.
const mod = (a, n) => ((a % n) + n) % n;
export function beatAt(grid, t) {
  const elapsed = grid.duration && t >= grid.duration ? t % grid.duration : t;
  const beats = (elapsed - grid.offset) / grid.period, k = Math.floor(beats), frac = beats - k;
  const kl = mod(k, grid.n);
  let dropAge = Infinity, dropSeed = 0;
  for (const x of grid.drops) {
    if (k < x) continue; // not reached yet on the song's first time through
    const age = mod(kl - x, grid.n) + frac;
    if (age < dropAge) [dropAge, dropSeed] = [age, x + 1];
  }
  return { t, beats, k, frac, kl, inBar: mod((grid.source === "custom" ? k : kl) - grid.down, 4), bar: Math.floor((k - grid.down) / 4),
           energy: grid.energy ? grid.energy[kl] : 0.7, dropAge: dropAge * grid.period, dropSeed,
           period: grid.period, offset: grid.offset };
}

const easeOut = x => 1 - (1 - x) ** 3;
const WHITE = new THREE.Color("#ffffff");

// A picked effect colour (free mode's Choose effects, "#rrggbb") as the colours an effect cycles
// through: the colour, a lighter one, and two a little either side of its hue. null: Auto.
const tints = new Map();
export function tintPair(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
  let t = tints.get(hex);
  if (!t) {
    const c = new THREE.Color(hex);
    t = [c, c.clone().lerp(WHITE, 0.3), c.clone().offsetHSL(-0.05, 0, 0.04), c.clone().offsetHSL(0.05, 0, 0.04)];
    if (tints.size > 64) tints.clear();
    tints.set(hex, t);
  }
  return t;
}

// Particle shapes for the drop burst, by genre (score-table's genre): white, tinted per particle.
const SHAPES = { pop: "heart", idol: "heart", edm: "star", rock: "bolt", metal: "bolt", punk: "bolt",
                 hiphop: "sparkle", funk: "circle", chill: "circle" };
function shapeTexture(shape) {
  const c = Object.assign(document.createElement("canvas"), { width: 64, height: 64 }), g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.beginPath();
  if (shape === "heart") {
    g.moveTo(32, 56);
    g.bezierCurveTo(4, 36, 6, 10, 22, 10);
    g.bezierCurveTo(28, 10, 32, 15, 32, 19);
    g.bezierCurveTo(32, 15, 36, 10, 42, 10);
    g.bezierCurveTo(58, 10, 60, 36, 32, 56);
  } else if (shape === "star" || shape === "sparkle") {
    const points = shape === "star" ? 5 : 4, inner = shape === "star" ? 11 : 6;
    for (let i = 0; i < points * 2; i++) {
      const r = i % 2 ? inner : 28, a = i * Math.PI / points - Math.PI / 2;
      g.lineTo(32 + r * Math.cos(a), 32 + r * Math.sin(a));
    }
  } else if (shape === "bolt") {
    for (const [x, y] of [[38, 4], [14, 36], [30, 36], [24, 60], [50, 26], [34, 26], [42, 4]]) g.lineTo(x, y);
  } else {
    g.arc(32, 32, 24, 0, Math.PI * 2);
  }
  g.closePath();
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const textures = {};
const shapeFor = genre => textures[SHAPES[genre] ?? "circle"] ??= shapeTexture(SHAPES[genre] ?? "circle");

// A seeded 0-1 random for particle `i` of burst `seed`.
const rnd = (seed, i, j) => {
  let h = Math.imul(seed * 374761393 + i * 668265263 + j * 2246822519, 0x27d4eb2d) >>> 0;
  h = Math.imul(h ^ h >>> 15, 0x85ebca6b) >>> 0;
  return ((h ^ h >>> 13) >>> 0) / 4294967296;
};

// A soft round dot (snowflakes, the fairy lights' glow), made once.
let glowMap = null;
function glowTexture() {
  if (glowMap) return glowMap;
  const c = Object.assign(document.createElement("canvas"), { width: 64, height: 64 }), g = c.getContext("2d");
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, "rgba(255,255,255,1)"); r.addColorStop(0.35, "rgba(255,255,255,.85)"); r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  glowMap = new THREE.CanvasTexture(c);
  glowMap.colorSpace = THREE.SRGBColorSpace;
  return glowMap;
}

// A crisp rounded-square mirror reflection speck for the disco ball's sweeping light spots, made once.
let speckMap = null;
function speckTexture() {
  if (speckMap) return speckMap;
  const c = Object.assign(document.createElement("canvas"), { width: 64, height: 64 }), g = c.getContext("2d");
  const halo = g.createRadialGradient(32, 32, 4, 32, 32, 31);
  halo.addColorStop(0, "rgba(255,255,255,0.95)");
  halo.addColorStop(0.42, "rgba(255,255,255,0.55)");
  halo.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = halo;
  g.fillRect(0, 0, 64, 64);
  g.save();
  g.translate(32, 32);
  g.rotate(Math.PI / 4);
  const sq = g.createLinearGradient(-15, -15, 15, 15);
  sq.addColorStop(0, "rgba(255,255,255,0.92)");
  sq.addColorStop(0.5, "rgba(255,255,255,1)");
  sq.addColorStop(1, "rgba(255,255,255,0.85)");
  g.fillStyle = sq;
  g.beginPath();
  g.roundRect(-13, -13, 26, 26, 5);
  g.fill();
  g.restore();
  speckMap = new THREE.CanvasTexture(c);
  speckMap.colorSpace = THREE.SRGBColorSpace;
  return speckMap;
}

// Soft radial light rays behind the disco ball, made once.
let discoHaloMap = null;
function discoHaloTexture() {
  if (discoHaloMap) return discoHaloMap;
  const c = Object.assign(document.createElement("canvas"), { width: 128, height: 128 }), g = c.getContext("2d");
  const core = g.createRadialGradient(64, 64, 6, 64, 64, 62);
  core.addColorStop(0, "rgba(255,255,255,0.55)");
  core.addColorStop(0.35, "rgba(255,255,255,0.18)");
  core.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = core;
  g.fillRect(0, 0, 128, 128);
  g.save();
  g.translate(64, 64);
  for (let i = 0; i < 12; i++) {
    g.rotate(Math.PI / 6);
    const ray = g.createLinearGradient(0, 0, 62, 0);
    ray.addColorStop(0, "rgba(255,255,255,0.34)");
    ray.addColorStop(0.45, "rgba(255,255,255,0.10)");
    ray.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = ray;
    g.beginPath();
    g.moveTo(8, -1.2);
    g.lineTo(62, -5.5);
    g.lineTo(62, 5.5);
    g.lineTo(8, 1.2);
    g.closePath();
    g.fill();
  }
  g.restore();
  discoHaloMap = new THREE.CanvasTexture(c);
  discoHaloMap.colorSpace = THREE.SRGBColorSpace;
  return discoHaloMap;
}

export function createStageFx(scene) {
  const group = new THREE.Group();
  group.name = "stage fx";
  scene.add(group);
  const colors = [new THREE.Color("#ff6fb5"), new THREE.Color("#3a7bff")];
  const look = { intensity: 0.7, dark: false, sad: false, genre: null };
  // Shared with the uma's outline (addOutline's glow).
  const outline = { glow: { value: 0 }, glowColor: { value: new THREE.Color() } };

  const blend = (material, dark) => {
    const b = dark ? THREE.AdditiveBlending : THREE.NormalBlending;
    if (material.blending !== b) { material.blending = b; material.needsUpdate = true; }
  };

  // --- Floor: a ring spreading out from under her on each beat, and a glow where she stands.
  const FLOOR = 4;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR, FLOOR), new THREE.ShaderMaterial({
    uniforms: { radius: { value: 0 }, width: { value: 0.07 }, color: { value: new THREE.Color() }, ring: { value: 0 }, glow: { value: 0 }, size: { value: new THREE.Vector2(FLOOR, FLOOR) } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `uniform float radius, width, ring, glow; uniform vec3 color; uniform vec2 size; varying vec2 vUv;
      void main() {
        float d = length((vUv - 0.5) * size);
        float a = ring * (1.0 - smoothstep(0.0, width, abs(d - radius))) + glow * (1.0 - smoothstep(0.0, 0.7, d));
        gl_FragColor = vec4(color, clamp(a, 0.0, 1.0));
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false,
  }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.004;
  group.add(floor);

  // --- Backdrop: a wash of colour behind everything, rising from the floor.
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { a: { value: new THREE.Color() }, b: { value: new THREE.Color() }, alpha: { value: 0 }, flash: { value: 0 } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.99999, 1.0); }",
    fragmentShader: `uniform vec3 a, b; uniform float alpha, flash; varying vec2 vUv;
      void main() {
        float d = distance(vUv * vec2(1.6, 1.0), vec2(0.8, 0.12));
        float w = alpha * (1.0 - smoothstep(0.0, 1.1, d)) + flash;
        gl_FragColor = vec4(mix(a, b, vUv.y), clamp(w, 0.0, 1.0));
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false,
  }));
  backdrop.frustumCulled = false;
  backdrop.renderOrder = -1000;
  group.add(backdrop);

  // --- Spotlights: soft cones from above and behind, onto pools on the floor.
  const coneGeometry = new THREE.CylinderGeometry(0.03, 0.42, 1, 32, 1, true).translate(0, -0.5, 0).rotateX(-Math.PI / 2);
  // How far past the pool the cone runs (times its length there), so its tilted open end is all
  // below the floor; scaled up evenly from its tip, it's just as wide where it lands.
  const CONE_REACH = 1.35;
  // settings.spotCount of these (1-6) show: the first 3 are the original rig. The others hang wider
  // and higher, sweeping at their own pace (rate) and further (swing); row spreads them over a crowd's depth.
  const SPOTS = [
    { from: new THREE.Vector3(-1.5, 2.8, -1.1), at: new THREE.Vector3(-0.45, 0, 0.15), phase: 0, row: -1 },
    { from: new THREE.Vector3(1.3, 2.8, -1.1), at: new THREE.Vector3(0.45, 0, 0.15), phase: Math.PI, row: 0 },
    { from: new THREE.Vector3(-0.1, 3.1, -1.6), at: new THREE.Vector3(0, 0, -0.1), phase: Math.PI / 2, row: 1 },
    { from: new THREE.Vector3(-2.4, 2.5, -0.5), at: new THREE.Vector3(-0.8, 0, 0.35), phase: Math.PI / 3, row: 0, rate: 0.75, swing: 0.6 },
    { from: new THREE.Vector3(2.3, 2.5, -0.5), at: new THREE.Vector3(0.8, 0, 0.35), phase: 4 * Math.PI / 3, row: 0, rate: 0.75, swing: 0.6 },
    { from: new THREE.Vector3(0.6, 3.4, -2), at: new THREE.Vector3(0.15, 0, 0.05), phase: 5 * Math.PI / 6, row: -1, rate: 1.5, swing: 0.7 },
  ];
  const poolGeometry = new THREE.CircleGeometry(0.42, 40);
  for (const s of SPOTS) {
    s.cone = new THREE.Mesh(coneGeometry, new THREE.ShaderMaterial({
      uniforms: { color: { value: new THREE.Color() }, alpha: { value: 0 }, reach: { value: CONE_REACH } },
      vertexShader: `varying float vAlong, vEdge, vHeight;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vEdge = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
          vAlong = uv.y;
          vHeight = (modelMatrix * vec4(position, 1.0)).y;
          gl_Position = projectionMatrix * mv;
        }`,
      // The cone runs on past the floor (CONE_REACH) so it meets it all the way round, and stops
      // there. It fades along its length as if it ended at the pool's centre.
      fragmentShader: `uniform vec3 color; uniform float alpha, reach; varying float vAlong, vEdge, vHeight;
        void main() {
          if (vHeight < 0.0) discard;
          float along = 1.0 - min(1.0, (1.0 - vAlong) * reach);
          gl_FragColor = vec4(color, alpha * pow(vEdge, 1.4) * (0.3 + 0.7 * along) * smoothstep(0.0, 0.012, vHeight));
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    s.pool = new THREE.Mesh(poolGeometry, new THREE.ShaderMaterial({
      uniforms: { color: { value: new THREE.Color() }, alpha: { value: 0 } },
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `uniform vec3 color; uniform float alpha; varying vec2 vUv;
        void main() {
          gl_FragColor = vec4(color, alpha * (1.0 - smoothstep(0.1, 0.5, length(vUv - 0.5))));
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
    }));
    s.pool.rotation.x = -Math.PI / 2;
    s.pool.scale.y = 0.75;
    group.add(s.cone, s.pool);
  }
  const target = new THREE.Vector3();

  // Shared instanced billboard factory: replaces dozens of individual THREE.Sprite draw calls
  // (festive fairy-light halos, drop bursts) with 1 draw call each while matching Sprite sizing.
  const _quadGeo = new THREE.PlaneGeometry(1, 1);
  function createBillboards({ map, count, blending = THREE.NormalBlending, renderOrder = 13 }) {
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = _quadGeo.index;
    geo.setAttribute("position", _quadGeo.attributes.position);
    geo.setAttribute("uv", _quadGeo.attributes.uv);
    const pos = new Float32Array(count * 3);
    const sr = new Float32Array(count * 2);
    const col = new Float32Array(count * 4);
    const posAttr = new THREE.InstancedBufferAttribute(pos, 3);
    const srAttr = new THREE.InstancedBufferAttribute(sr, 2);
    const colAttr = new THREE.InstancedBufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("iPos", posAttr);
    geo.setAttribute("iSR", srAttr);
    geo.setAttribute("iCol", colAttr);
    geo.instanceCount = count;
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: map } },
      vertexShader: `attribute vec3 iPos; attribute vec2 iSR; attribute vec4 iCol;
        varying vec2 vUv; varying vec4 vCol;
        void main() {
          vUv = uv; vCol = iCol;
          vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
          float c = cos(iSR.y), s = sin(iSR.y);
          vec2 p = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * iSR.x;
          vec2 sc = vec2(length(modelViewMatrix[0].xyz), length(modelViewMatrix[1].xyz));
          mv.xy += p * sc;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying vec4 vCol;
        void main() {
          vec4 tex = texture2D(map, vUv);
          float a = tex.a * vCol.a;
          if (a <= 0.002) discard;
          gl_FragColor = vec4(tex.rgb * vCol.rgb, a);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, blending,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.raycast = () => {}; // drawn at iPos: a press can't hit it where it looks
    mesh.frustumCulled = false;
    mesh.renderOrder = renderOrder;
    return { mesh, geo, mat, pos, sr, col, posAttr, srAttr, colAttr };
  }

  // --- Drop burst: shapes thrown up and out from her, falling slowly (1 instanced draw call).
  const BURST = 20, BURST_SECONDS = 2, GRAVITY = -1.6, DRAG = 1.4, ORIGIN = new THREE.Vector3(0, 0.75, 0.1);
  const burst = createBillboards({ map: null, count: BURST, renderOrder: 15 });
  burst.posAttr.setUsage(THREE.DynamicDrawUsage);
  burst.srAttr.setUsage(THREE.DynamicDrawUsage);
  burst.mesh.visible = false;
  group.add(burst.mesh);
  const BURST_EXTRA = [new THREE.Color("#ffffff"), new THREE.Color("#ffd23f")];
  const fling = new THREE.Vector3();

  // --- Festive (xmas.js; settings.festive): snow drifting down over the stage, glinting on the beat,
  // and fairy lights and a Santa hat on the jukebox, the lights blinking in time. These show whether
  // or not the other effects are on (they have their own switch), and are posed by time as the rest
  // are, so a looping video's snow joins up.
  const SNOW = 150, SNOW_TOP = 2.7, SNOW_PERIOD = 9;
  const snowGeometry = new THREE.BufferGeometry();
  snowGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SNOW * 3), 3));
  const snow = new THREE.Points(snowGeometry, new THREE.PointsMaterial({ map: glowTexture(), size: 0.05, transparent: true, depthWrite: false, color: "#ffffff" }));
  snow.frustumCulled = false;
  snow.renderOrder = 14;
  snow.visible = false;
  group.add(snow);
  const flakes = Array.from({ length: SNOW }, (_, i) => ({
    x: (rnd(11, i, 0) - 0.5) * 5.2, z: -2.4 + rnd(11, i, 1) * 3.4, y0: rnd(11, i, 2), laps: 1 + Math.floor(rnd(11, i, 3) * 2),
    phase: rnd(11, i, 4) * Math.PI * 2, sways: 1 + Math.floor(rnd(11, i, 5) * 3), reach: 0.04 + 0.08 * rnd(11, i, 6),
  }));
  const decor = { root: null, lights: [], bulbs: null, halos: null, built: false, lastKey: "" };
  const LIGHT_COLORS = ["#ff3b4e", "#ffd23f", "#3ddc84", "#4dc3ff", "#ff8a3d", "#ffffff"].map(c => new THREE.Color(c));
  const _bulbMat = new THREE.Matrix4(), _bulbCol = new THREE.Color();
  // Exact precomputed surface points for site/props/jukebox.glb (verts [1768,250,4,4]), avoiding
  // ~1000 raycasts (~85 ms) on every page load. Any modified jukebox falls back to raycasting.
  const JUKEBOX_DECOR_PRESET = {
    verts: "1768,250,4,4",
    pts: [[-0.24809,0.51029,0.21261],[-0.24809,0.61208,0.21535],[-0.26826,0.71386,0.21769],[-0.26826,0.81565,0.20853],
          [-0.22792,0.91743,0.2097],[-0.20775,1.01922,0.12054],[-0.17313,1.0956,0.09827],[-0.1385,1.10903,0.11128],
          [-0.10388,1.0956,0.11264],[-0.06925,1.14495,0.11689],[-0.03463,1.11955,0.11283],[0,1.13298,0.11279],
          [0.03462,1.11955,0.11283],[0.06925,1.14495,0.11689],[0.10387,1.0956,0.11264],[0.1385,1.10903,0.11129],
          [0.17312,1.0956,0.09827],[0.20775,1.01922,0.12055],[0.22792,0.91743,0.2097],[0.26826,0.81565,0.20853],
          [0.26826,0.71386,0.21769],[0.24809,0.61208,0.21535],[0.24809,0.51029,0.21261]],
    hatPos: [0, 1.10211, 0], bulbR: 0.021783, haloS: 0.133121, coneR: 0.122633, bulbYOff: 0.01437,
  };
  // Fairy lights up the jukebox's sides and over its top, and a Santa hat on top, sized to it. Built
  // once, when it's first wanted with the jukebox standing still (not popping in).
  function buildDecor(jukebox) {
    decor.built = true;
    const solids = [], vertSig = [];
    jukebox.traverse(o => {
      if (!o.isMesh || !o.geometry || o.userData.outline) return;
      solids.push(o);
      vertSig.push(o.geometry.attributes?.position?.count ?? 0);
    });
    if (!solids.length) return;
    let points, hatPos, bulbR, haloS, r, bulbYOff;
    if (vertSig.join(",") === JUKEBOX_DECOR_PRESET.verts) {
      points = JUKEBOX_DECOR_PRESET.pts.map(p => new THREE.Vector3(p[0], p[1], p[2]));
      hatPos = JUKEBOX_DECOR_PRESET.hatPos;
      ({ bulbR, haloS, coneR: r, bulbYOff } = JUKEBOX_DECOR_PRESET);
    } else {
      jukebox.updateMatrixWorld(true);
      const box = new THREE.Box3(), part = new THREE.Box3(), toLocal = jukebox.matrixWorld.clone().invert();
      for (const o of solids) {
        if (o.isSkinnedMesh) o.computeBoundingSphere();
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        box.union(part.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld).applyMatrix4(toLocal));
      }
      if (box.isEmpty()) return;
      const size = box.getSize(new THREE.Vector3());
      const w = size.x, h = size.y, d = size.z, cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
      const ray = new THREE.Raycaster();
      const targets = solids.map(o => {
        if (!o.isSkinnedMesh) return o;
        const from = o.geometry.attributes.position, at = new Float32Array(from.count * 3), v = new THREE.Vector3();
        for (let i = 0; i < from.count; i++) o.getVertexPosition(i, v).toArray(at, i * 3);
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(at, 3));
        g.setIndex(o.geometry.index);
        g.groups = o.geometry.groups;
        g.drawRange = o.geometry.drawRange;
        const posed = new THREE.Mesh(g, o.material);
        posed.matrixWorld.copy(o.matrixWorld);
        return posed;
      });
      const surface = (from, dir) => {
        ray.set(jukebox.localToWorld(from.clone()), dir.clone().transformDirection(jukebox.matrixWorld));
        const hit = ray.intersectObjects(targets, false)[0];
        return hit ? jukebox.worldToLocal(hit.point.clone()) : null;
      };
      const ahead = box.max.z + d, lift = Math.max(w, h) * 0.022, back = new THREE.Vector3(0, 0, -1);
      const edge = (y, dir) => {
        for (let x = cx - dir * w * 0.8; dir * (cx - x) > 0; x += dir * w / 60)
          if (surface(new THREE.Vector3(x, y, ahead), back)) return x;
        return cx;
      };
      const onFront = (x, y) => {
        for (let k = 0; k < 10; k++, y -= h * 0.02) {
          const p = surface(new THREE.Vector3(x, y, ahead), back);
          if (p) return p.setZ(p.z + lift);
        }
        return null;
      };
      const path = [], row = i => box.min.y + h * (0.42 + 0.085 * i), inset = w * 0.045;
      for (let i = 0; i <= 5; i++) path.push([edge(row(i), 1) + inset, row(i)]);
      const left = edge(row(5), 1) + inset, right = edge(row(5), -1) - inset, body = edge(row(3), -1) - edge(row(3), 1);
      for (let i = 1; i < 12; i++) {
        const u = i / 12;
        path.push([left + (right - left) * u, box.min.y + h * (0.97 - 0.03 * Math.abs(Math.sin(u * Math.PI * 3)))]);
      }
      for (let i = 5; i >= 0; i--) path.push([edge(row(i), -1) - inset, row(i)]);
      points = path.map(([x, y]) => onFront(x, y)).filter(Boolean);
      bulbR = Math.max(w, h) * 0.018;
      haloS = Math.max(w, h) * 0.11;
      bulbYOff = h * 0.012;
      r = body * 0.19;
      const top = surface(new THREE.Vector3(cx, box.max.y + h, cz), new THREE.Vector3(0, -1, 0));
      hatPos = [cx, (top?.y ?? box.max.y) + r * 0.1, cz];
      for (const t of targets) if (!solids.includes(t)) t.geometry.dispose();
    }
    const root = new THREE.Group();
    root.name = "festive decor";
    const wire = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: "#1d5c34" }));
    wire.raycast = () => {}; // a ray "hits" a line from 1 unit away, so presses all round the jukebox would grab it
    root.add(wire);
    const bulbGeo = new THREE.SphereGeometry(bulbR, 10, 8);
    const bulbs = new THREE.InstancedMesh(bulbGeo, new THREE.MeshBasicMaterial({ color: "#ffffff" }), points.length);
    const glowTex = glowTexture();
    const halos = createBillboards({ map: glowTex, count: points.length, blending: THREE.AdditiveBlending, renderOrder: 13 });
    points.forEach((at, i) => {
      const color = LIGHT_COLORS[i % LIGHT_COLORS.length];
      const y = at.y - bulbYOff;
      _bulbMat.makeTranslation(at.x, y, at.z);
      bulbs.setMatrixAt(i, _bulbMat);
      bulbs.setColorAt(i, color);
      halos.pos[i * 3] = at.x; halos.pos[i * 3 + 1] = y; halos.pos[i * 3 + 2] = at.z;
      halos.sr[i * 2] = haloS; halos.sr[i * 2 + 1] = 0;
      halos.col[i * 4] = color.r; halos.col[i * 4 + 1] = color.g; halos.col[i * 4 + 2] = color.b; halos.col[i * 4 + 3] = 0.6;
      decor.lights.push(color);
    });
    bulbs.instanceMatrix.needsUpdate = true;
    if (bulbs.instanceColor) bulbs.instanceColor.needsUpdate = true;
    halos.posAttr.needsUpdate = true;
    halos.srAttr.needsUpdate = true;
    halos.colAttr.needsUpdate = true;
    root.add(bulbs, halos.mesh);
    decor.bulbs = bulbs;
    decor.halos = halos;
    // The hat: a red cone flopping to one side, a white brim and a bobble, on the top of the cabinet.
    const hat = new THREE.Group();
    const red = new THREE.MeshBasicMaterial({ color: "#d8344a", side: THREE.DoubleSide }), white = new THREE.MeshBasicMaterial({ color: "#f7f7f7" });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, r * 2.1, 24, 1, true), red);
    cone.position.set(r * 0.35, r * 1.05, 0);
    cone.rotation.z = -0.35;
    const brim = new THREE.Mesh(new THREE.TorusGeometry(r * 1.02, r * 0.24, 10, 28), white);
    brim.rotation.x = Math.PI / 2;
    const bobble = new THREE.Mesh(new THREE.SphereGeometry(r * 0.3, 14, 10), white);
    bobble.position.set(r * 1.05, r * 1.95, 0);
    hat.add(cone, brim, bobble);
    hat.position.set(hatPos[0], hatPos[1], hatPos[2]);
    hat.rotation.z = -0.22;
    root.add(hat);
    jukebox.add(root);
    decor.root = root;
  }

  // A big Christmas tree behind her (back right), presents under it, and snow lying on the floor (user
  // request #134). All static vertex-coloured parts merge into 1 BufferGeometry (44 draws -> 1) and
  // bulbs into 1 InstancedMesh, built lazily only when Festive scenery is actually shown.
  const TREE_AT = new THREE.Vector3(1.3, 0, -2.3), SUN = new THREE.Vector3(-0.45, 0.8, 0.55).normalize();
  const tree = { root: new THREE.Group(), lights: [], bulbs: null, halos: null, star: null, staticMesh: null, built: false, lastKey: "" };
  tree.root.name = "festive tree";
  tree.root.visible = false;
  group.add(tree.root);
  const ground = new THREE.Group();
  ground.name = "festive snow";
  ground.visible = false;
  group.add(ground);

  // Bakes flat-shaded vertex colours onto a geometry in its posed space, returning { pos, col } arrays for merging.
  const _nrmMat = new THREE.Matrix3(), _nVec = new THREE.Vector3(), _pVec = new THREE.Vector3(), _tCol = new THREE.Color();
  function bakeToonPart(geometry, color, matrix, ambient = 0.62) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    g.computeVertexNormals();
    const pos = g.attributes.position, nrm = g.attributes.normal, count = pos.count;
    const outP = new Float32Array(count * 3), outC = new Float32Array(count * 3);
    _tCol.set(color);
    _nrmMat.getNormalMatrix(matrix);
    for (let i = 0; i < count; i++) {
      _pVec.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      _nVec.fromBufferAttribute(nrm, i).applyMatrix3(_nrmMat).normalize();
      const k = ambient + (1 - ambient) * Math.max(0, _nVec.dot(SUN));
      outP[i * 3] = _pVec.x; outP[i * 3 + 1] = _pVec.y; outP[i * 3 + 2] = _pVec.z;
      outC[i * 3] = _tCol.r * k; outC[i * 3 + 1] = _tCol.g * k; outC[i * 3 + 2] = _tCol.b * k;
    }
    if (g !== geometry) g.dispose();
    geometry.dispose();
    return { pos: outP, col: outC };
  }
  function mergeToonParts(parts) {
    const total = parts.reduce((s, p) => s + p.pos.length, 0);
    const pos = new Float32Array(total), col = new Float32Array(total);
    let off = 0;
    for (const p of parts) { pos.set(p.pos, off); col.set(p.col, off); off += p.pos.length; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true }));
  }
  let liveSceneryFrames = 0;
  function ensureTree() {
    if (tree.built) return;
    tree.built = true;
    const root = tree.root, H = 2.15, parts = [], m = new THREE.Matrix4(), m2 = new THREE.Matrix4();
    const q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const mat = (px, py, pz, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
      m.compose(p.set(px, py, pz), q.setFromEuler(e.set(rx, ry, rz)), s.set(sx, sy, sz));
    parts.push(bakeToonPart(new THREE.CylinderGeometry(0.07, 0.09, 0.3, 10), "#6b4226", mat(0, 0.15, 0)));
    const tiers = [[0.62, 0.78, 0.22], [0.5, 0.66, 0.66], [0.38, 0.54, 1.06], [0.25, 0.44, 1.42]];
    tiers.forEach(([r, h, y], i) => {
      parts.push(bakeToonPart(new THREE.ConeGeometry(r, h, 11, 1), i % 2 ? "#2f8f4e" : "#26804a", mat(0, y + h / 2, 0, 0, i * 0.6, 0)));
      parts.push(bakeToonPart(new THREE.TorusGeometry(r * 0.93, 0.03, 5, 22), "#ffffff", mat(0, y + 0.035, 0, Math.PI / 2, 0, 0), 0.8));
    });
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const a = Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 0.055 : 0.13;
      i ? shape.lineTo(Math.cos(a) * r, Math.sin(a) * r) : shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    parts.push(bakeToonPart(new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: false }), "#ffd23f", mat(0, H - 0.02, -0.02), 0.85));
    const glowTex = glowTexture();
    const starGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: "#ffe680", transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    starGlow.scale.setScalar(0.34);
    starGlow.position.set(0, H - 0.02, -0.02);
    starGlow.renderOrder = 13;
    root.add(starGlow);
    tree.star = starGlow;
    const BAUBLES = ["#d8344a", "#ffd23f", "#4dc3ff", "#e6e6f0", "#d8344a", "#b05cff"];
    const onCone = (u, turn, out = 0.02) => {
      const f = Math.min(tiers.length - 1e-6, u * tiers.length), [r, h, y] = tiers[Math.floor(f)], v = 0.12 + 0.45 * (f % 1);
      const rad = r * (1 - v) + out, a = turn * Math.PI * 2;
      return new THREE.Vector3(Math.sin(a) * rad, y + h * v, Math.cos(a) * rad);
    };
    for (let i = 0; i < 18; i++) {
      const u = 0.06 + 0.82 * rnd(31, i, 0), at = onCone(u, rnd(31, i, 1) * 0.5 - 0.25 + (i % 2 ? 0.08 : -0.08));
      parts.push(bakeToonPart(new THREE.SphereGeometry(0.045, 10, 8), BAUBLES[i % BAUBLES.length], mat(at.x, at.y, at.z), 0.7));
    }
    const bulbPts = [];
    for (let i = 0; i < 34; i++) {
      const u = i / 34, at = onCone(u, u * 4 - 0.35, 0.03);
      if (at.z < -0.05) continue; // the back of the spiral can't be seen
      bulbPts.push([at, LIGHT_COLORS[i % LIGHT_COLORS.length]]);
    }
    const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.022, 8, 6), new THREE.MeshBasicMaterial({ color: "#ffffff" }), bulbPts.length);
    const halos = createBillboards({ map: glowTex, count: bulbPts.length, blending: THREE.AdditiveBlending, renderOrder: 13 });
    bulbPts.forEach(([at, color], i) => {
      _bulbMat.makeTranslation(at.x, at.y, at.z);
      bulbs.setMatrixAt(i, _bulbMat);
      bulbs.setColorAt(i, color);
      halos.pos[i * 3] = at.x; halos.pos[i * 3 + 1] = at.y; halos.pos[i * 3 + 2] = at.z;
      halos.sr[i * 2] = 0.16; halos.sr[i * 2 + 1] = 0;
      halos.col[i * 4] = color.r; halos.col[i * 4 + 1] = color.g; halos.col[i * 4 + 2] = color.b; halos.col[i * 4 + 3] = 0.7;
      tree.lights.push(color);
    });
    bulbs.instanceMatrix.needsUpdate = true;
    if (bulbs.instanceColor) bulbs.instanceColor.needsUpdate = true;
    halos.posAttr.needsUpdate = true;
    halos.srAttr.needsUpdate = true;
    halos.colAttr.needsUpdate = true;
    root.add(bulbs, halos.mesh);
    tree.bulbs = bulbs;
    tree.halos = halos;
    // Presents round its foot.
    [[-0.55, 0.32, "#d8344a", "#ffd23f", 0.26, 0.2], [0.5, 0.36, "#3d7fe0", "#ffffff", 0.22, 0.26], [0.05, 0.6, "#2fa35a", "#d8344a", 0.3, 0.17],
     [-0.25, 0.7, "#f2f2f2", "#d8344a", 0.18, 0.15]].forEach(([x, z, paper, ribbon, sz, h], i) => {
      const boxM = new THREE.Matrix4().compose(p.set(x, h / 2, z), q.setFromEuler(e.set(0, 0.4 * i - 0.3, 0)), s.set(1, 1, 1));
      parts.push(bakeToonPart(new THREE.BoxGeometry(sz, h, sz), paper, boxM, 0.6));
      parts.push(bakeToonPart(new THREE.BoxGeometry(sz * 1.02, h * 1.02, sz * 0.18), ribbon, boxM, 0.75));
      parts.push(bakeToonPart(new THREE.BoxGeometry(sz * 0.18, h * 1.02, sz * 1.02), ribbon, boxM, 0.75));
      m2.makeTranslation(0, h / 2 + sz * 0.12, 0).premultiply(boxM);
      parts.push(bakeToonPart(new THREE.TorusGeometry(sz * 0.16, sz * 0.05, 6, 14), ribbon, m2, 0.8));
    });
    tree.staticMesh = mergeToonParts(parts);
    root.add(tree.staticMesh);
    root.scale.setScalar(0.8);
    root.position.copy(TREE_AT);

    // Blend the feathered drifts on one surface, plus 4 merged snow mounds (1 draw call).
    const drift = new THREE.Mesh(new THREE.PlaneGeometry(7, 4.1), new THREE.ShaderMaterial({
      uniforms: { tint: { value: new THREE.Color("#f6faff") } },
      vertexShader: `varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `uniform vec3 tint; varying vec2 vUv;
        float drift(vec2 p, vec2 center, vec2 radius) {
          float d = length((p - center) / radius);
          return mix(0.95, 0.75, smoothstep(0.125, 0.65, d)) * (1.0 - smoothstep(0.65, 1.0, d));
        }
        void main() {
          vec2 p = (vUv - 0.5) * vec2(7.0, -4.1) + vec2(0.0, -0.95);
          float snow = drift(p, vec2(0.0, -0.8), vec2(3.5, 1.9));
          snow = max(snow, drift(p, vec2(1.3, -2.2), vec2(1.3, 0.8)));
          snow = max(snow, drift(p, vec2(-1.9, -1.4), vec2(1.1, 0.7)));
          gl_FragColor = vec4(mix(tint, vec3(1.0), smoothstep(0.75, 0.95, snow)), snow);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
    }));
    drift.rotation.x = -Math.PI / 2;
    drift.position.set(0, 0.003, -0.95);
    drift.renderOrder = -1;
    ground.add(drift);
    const moundParts = [[-1.85, -1.9, 0.34], [2.3, -1.2, 0.26], [-2.5, -0.6, 0.22], [0.45, -2.6, 0.3]].map(([x, z, r], i) =>
      bakeToonPart(new THREE.SphereGeometry(r, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), "#ffffff", mat(x, 0, z, 0, i, 0, 1, 0.38, 1), 0.82));
    ground.add(mergeToonParts(moundParts));
  }

  // --- Disco ball (free mode; settings.disco): built lazily only when enabled. ---
  const DISCO_PERIOD = 12, DISCO_FLOOR = 44, DISCO_AIR = 56;
  const disco = { root: new THREE.Group(), rig: new THREE.Group(), built: false };
  disco.root.name = "disco ball";
  disco.root.visible = false;
  disco.root.add(disco.rig);
  group.add(disco.root);
  let discoRod, discoCap, discoBallMat, discoBall, discoHalo, discoFloorMat, discoFloor, discoAirMat, discoAir, discoFloorSpecs, discoAirSpecs;
  const discoDummy = new THREE.Object3D(), discoCol = new THREE.Color();
  const DISCO_GOLD = new THREE.Color("#ffe580"), DISCO_CYAN = new THREE.Color("#88eeff"), DISCO_SILVER = new THREE.Color("#eef3ff");
  function ensureDisco() {
    if (disco.built) return;
    disco.built = true;
    discoRod = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0045, 0.0045, 2.8, 6, 1).translate(0, 1.4, 0),
      new THREE.MeshBasicMaterial({ color: "#b7c0d0" }),
    );
    discoCap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.28, 0.14, 12),
      new THREE.MeshBasicMaterial({ color: "#8e97aa" }),
    );
    discoBallMat = new THREE.ShaderMaterial({
      uniforms: {
        colorA: { value: new THREE.Color("#ff6fb5") },
        colorB: { value: new THREE.Color("#3a7bff") },
        spin: { value: 0 },
        pulse: { value: 0 },
        dark: { value: 0 },
      },
      vertexShader: `varying vec3 vLocal, vWorldPos;
        void main() {
          vLocal = normalize(position);
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: `uniform vec3 colorA, colorB; uniform float spin, pulse, dark;
        varying vec3 vLocal, vWorldPos;
        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        void main() {
          float phi = acos(clamp(vLocal.y, -1.0, 1.0));
          float theta = atan(vLocal.z, vLocal.x);
          float rows = 14.0;
          float row = floor(phi * rows / 3.14159265);
          float rowPhi = (row + 0.5) * 3.14159265 / rows;
          float cols = max(6.0, floor(2.0 * rows * sin(rowPhi) + 0.5));
          float colF = (theta + 3.14159265) / 6.2831853 * cols;
          float col = mod(floor(colF), cols);
          vec2 tileUv = vec2(fract(colF), fract(phi * rows / 3.14159265));
          float edge = min(min(tileUv.x, 1.0 - tileUv.x), min(tileUv.y, 1.0 - tileUv.y));
          float tileMask = smoothstep(0.035, 0.10, edge);
          float h1 = hash21(vec2(row, col));
          float h2 = hash21(vec2(row + 19.7, col + 7.3));
          float h3 = hash21(vec2(row + 3.1, col + 41.9));
          float colPhi = rowPhi + (h1 - 0.5) * 0.085;
          float colTheta = ((col + 0.5) / cols) * 6.2831853 - 3.14159265 + (h2 - 0.5) * 0.12;
          vec3 tn = vec3(sin(colPhi) * cos(colTheta), cos(colPhi), sin(colPhi) * sin(colTheta));
          float cs = cos(spin), sn = sin(spin);
          vec3 N = normalize(vec3(tn.x * cs + tn.z * sn, tn.y, -tn.x * sn + tn.z * cs));
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 R = reflect(-V, N);
          float horizon = smoothstep(-0.35, 0.55, R.y);
          vec3 silverDark = mix(vec3(0.09, 0.11, 0.16), vec3(0.14, 0.16, 0.22), dark);
          vec3 silverBright = vec3(0.76, 0.80, 0.88);
          vec3 env = mix(silverDark, silverBright, horizon);
          vec3 tint = mix(colorA, colorB, smoothstep(-0.6, 0.6, R.x + (h3 - 0.5) * 0.6));
          env = mix(env, tint * (0.65 + 0.45 * horizon), 0.34 + 0.22 * pulse);
          float s1 = pow(max(dot(R, normalize(vec3(0.55, 0.72, 0.65))), 0.0), 22.0);
          float s2 = pow(max(dot(R, normalize(vec3(-0.62, 0.42, 0.66))), 0.0), 18.0);
          float s3 = pow(max(dot(R, normalize(vec3(0.32, 0.20, 0.92))), 0.0), 28.0);
          float s4 = pow(max(dot(R, normalize(vec3(-0.25, 0.82, -0.42))), 0.0), 16.0);
          float boost = 1.0 + 0.75 * pulse;
          vec3 glint = (vec3(1.0, 0.98, 0.95) * (s1 * 1.45 + s3 * 1.25) + colorA * s2 * 1.25 + colorB * s4 * 1.1) * boost;
          vec3 tileCol = env + glint;
          float rim = pow(1.0 - max(dot(normalize(vec3(vLocal.x * cs + vLocal.z * sn, vLocal.y, -vLocal.x * sn + vLocal.z * cs)), V), 0.0), 2.6);
          tileCol = mix(tileCol, mix(vec3(0.28, 0.32, 0.40), vec3(0.92, 0.95, 1.0), dark), rim * (dark > 0.5 ? 0.32 : 0.45));
          vec3 grout = mix(vec3(0.18, 0.20, 0.26), vec3(0.05, 0.06, 0.09), dark);
          vec3 colOut = mix(grout, tileCol, tileMask);
          gl_FragColor = vec4(colOut, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    discoBall = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 20), discoBallMat);
    discoHalo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: discoHaloTexture(), color: "#ffffff", transparent: true, depthWrite: false, opacity: 0.45,
    }));
    discoHalo.renderOrder = 6;
    disco.rig.add(discoRod, discoCap, discoBall, discoHalo);

    discoFloorMat = new THREE.MeshBasicMaterial({ map: speckTexture(), transparent: true, depthWrite: false, color: "#ffffff" });
    discoFloor = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), discoFloorMat, DISCO_FLOOR);
    discoFloor.frustumCulled = false;
    discoFloor.renderOrder = 7;
    disco.root.add(discoFloor);

    discoAirMat = new THREE.MeshBasicMaterial({ map: speckTexture(), transparent: true, depthWrite: false, color: "#ffffff" });
    discoAir = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), discoAirMat, DISCO_AIR);
    discoAir.frustumCulled = false;
    discoAir.renderOrder = 8;
    disco.root.add(discoAir);

    discoFloorSpecs = Array.from({ length: DISCO_FLOOR }, (_, i) => ({
      az: rnd(71, i, 0) * Math.PI * 2,
      el: 0.28 + rnd(71, i, 1) * 0.86,
      size: 0.065 + rnd(71, i, 2) * 0.06,
      role: i % 5,
      phase: rnd(71, i, 3) * Math.PI * 2,
      dir: i % 7 === 0 ? -1 : 1,
    }));
    discoAirSpecs = Array.from({ length: DISCO_AIR }, (_, i) => ({
      az: rnd(88, i, 0) * Math.PI * 2,
      y: 0.18 + rnd(88, i, 1) * 2.15,
      rad: 1.55 + rnd(88, i, 2) * 1.65,
      size: 0.045 + rnd(88, i, 3) * 0.055,
      role: i % 5,
      phase: rnd(88, i, 4) * Math.PI * 2,
      tilt: rnd(88, i, 5) * Math.PI,
      wobble: 0.06 + rnd(88, i, 6) * 0.14,
    }));
  }

  // location: a 3D backdrop is on (backdrop.js), so the wash only shows the drop flash, at half strength.
  // festive: the Christmas stage (snow, the jukebox's lights and hat).
  // disco: free-mode hanging mirrored disco ball and sweeping light specks.
  // on / level: each effect's switch and strength (0-1.5); crowdLevel: concert-lab.js's glowstick crowd size;
  // spotCount: how many spotlights (1-6); color: picked colours by effect ("#rrggbb", none = Auto),
  // tint(key): that effect's colours (tintPair), or Studio's two for all of them (settings.pair), or null for its own.
  const settings = { on: Object.fromEntries(EFFECTS.map(([k]) => [k, true])), level: {}, color: {}, crowdLevel: 3, spotCount: 3, enabled: true, reduced: false, spread: 1, location: false, festive: false, disco: false, tall: false, centerX: -0.22, centerZ: 0,
                     tint: key => tintPair(settings.color?.[key]) ?? settings.pair ?? null };
  const state = { bop: 0 };
  // Continuous live-view state so randomizing / switching songs keeps lights sweeping,
  // lamp scroll advancing, and colors/intensity crossfading smoothly instead of teleporting
  // back to t=0. Ignored when `video` is true so exports stay a pure function of time.
  const livePhase = {
    init: false, lastTime: 0, sweep: 0, discoSpin: 0,
    colors: [colors[0].clone(), colors[1].clone()],
    intensity: look.intensity,
    bar: 0, beatK: 0, lampOffset: 0, lastLampScroll: 0, lastBeat: null,
  };

  function setLook({ colors: [a, b] = [], intensity, dark, sad, genre }) {
    if (a) colors[0].set(a);
    if (b) colors[1].set(b);
    Object.assign(look, { intensity, dark, sad, genre });
  }

  // Poses everything for `beat` (beatAt, or null when there's no beat to keep: then only the
  // spotlights drift, by `time`, and only if `playing`). `cam` gets the punch. `notes` (umac.js)
  // are moved onto the beat on their own clock, `notesClock` being now on it; `jukebox` is the
  // jukebox model (`settled` once it's popped in). `video` leaves the lamp's own scroll alone when that effect is off.
  // Afterwards `bop` is the notes' swell for this moment, for notes.render.
  function pose(beat, cam, { playing = !!beat, time = 0, ambientPeriod = 0, notes, notesClock = 0, jukebox, settled = true, video = false } = {}) {
    const live = settings.enabled && playing;
    const level = k => (settings.show ? settings.show.levels[k] : settings.level?.[k]) ?? 1;
    const on = k => live && settings.on[k] && level(k) > 0 && !((settings.hideMoving ?? settings.reduced) && MOVES.has(k));
    const dark = look.dark, reduced = settings.reduced;
    const lap = ambientPeriod ? ambientPeriod / Math.max(1, Math.round(ambientPeriod / 9)) : 9;
    let I = look.intensity, useColors = colors;
    let liveLampScroll = null, liveSweep = null, liveBar = null, liveBeatK = null, liveDiscoSpin = null;
    if (!video) {
      if (!livePhase.init && (live || settings.festive || settings.disco)) {
        livePhase.init = true;
        livePhase.lastTime = time;
        livePhase.sweep = reduced ? 0 : mod((beat ? beat.beats / 8 : time / lap) * Math.PI * 2, Math.PI * 4);
        livePhase.discoSpin = reduced ? 0 : mod((time / DISCO_PERIOD) * Math.PI * 2, Math.PI * 2);
        livePhase.colors[0].copy(colors[0]);
        livePhase.colors[1].copy(colors[1]);
        livePhase.intensity = look.intensity;
      }
      if (livePhase.init) {
        const dt = Math.min(Math.max(time - livePhase.lastTime, 0), 0.1);
        livePhase.lastTime = time;
        const ease = 1 - Math.exp(-dt * 8);
        livePhase.colors[0].lerp(colors[0], ease);
        livePhase.colors[1].lerp(colors[1], ease);
        livePhase.intensity += (look.intensity - livePhase.intensity) * ease;
        if (on("spots") && !reduced) {
          const rate = beat ? (Math.PI * 2 / 8) / beat.period : (Math.PI * 2) / lap;
          livePhase.sweep = mod(livePhase.sweep + dt * rate, Math.PI * 4);
        }
        if (settings.disco && !reduced) {
          const discoRate = beat ? (Math.PI * 2 / 24) / beat.period : (Math.PI * 2) / DISCO_PERIOD;
          livePhase.discoSpin = mod(livePhase.discoSpin + dt * discoRate, Math.PI * 2);
        }
        if (beat) {
          const rawScroll = (beat.k + easeOut(Math.min(beat.frac * 3, 1))) / 8;
          const prev = livePhase.lastBeat;
          const sameClock = prev && Math.abs(beat.period - prev.period) < 1e-5
            && Math.abs(beat.offset - prev.offset) < 1e-5
            && beat.t >= prev.t - 0.05 && beat.t - prev.t < 0.5;
          const continuousK = sameClock && beat.k >= prev.k && beat.k - prev.k <= 2;
          if (!prev) {
            livePhase.bar = beat.bar;
            livePhase.beatK = beat.k;
          } else {
            if (sameClock) {
              if (beat.bar !== prev.bar && (continuousK || beat.inBar === 0)) livePhase.bar++;
              if (beat.k !== prev.k) livePhase.beatK++;
            }
            if (!continuousK) livePhase.lampOffset = mod(livePhase.lastLampScroll - rawScroll, 1);
          }
          livePhase.lastLampScroll = mod(rawScroll + livePhase.lampOffset, 1);
          livePhase.lastBeat = { period: beat.period, offset: beat.offset, t: beat.t, k: beat.k, bar: beat.bar };
        }
        I = livePhase.intensity;
        useColors = livePhase.colors;
        liveLampScroll = livePhase.lastLampScroll;
        liveSweep = livePhase.sweep;
        liveBar = livePhase.bar;
        liveBeatK = livePhase.beatK;
        liveDiscoSpin = livePhase.discoSpin;
      }
    }
    settings.show?.pose(live ? beat : null, cam, I, video);
    const P = beat ? Math.exp(-beat.frac * 6) : 0;             // a pulse on every beat
    const down = beat && beat.inBar === 0 ? Math.exp(-beat.frac * 3) : 0; // and a longer one on each bar's 1
    const e = beat ? 0.35 + 0.65 * beat.energy : 0.6;
    const drop = beat && on("drops") ? beat.dropAge : Infinity;

    // Jukebox and notes.
    state.bop = 0;
    if (jukebox) {
      if (on("jukebox") && beat) {
        jukebox.userData.lampScroll = liveLampScroll ?? mod((beat.k + easeOut(Math.min(beat.frac * 3, 1))) / 8, 1);
        jukebox.userData.lampBoost = 1 + 1.1 * I * level("jukebox") * Math.max(P * 0.6, down);
      } else {
        if (!video) delete jukebox.userData.lampScroll;
        jukebox.userData.lampBoost = 1;
      }
    }
    if (notes) {
      const beatOn = on("jukebox") && beat;
      const offset = beatOn ? beat.offset + (notesClock - beat.t) : 0;
      const key = beatOn ? `${beat.period.toFixed(5)}:${offset.toFixed(3)}` : null;
      if (key !== notes.beatKey) { // each set of notes keeps its own (the page's, a video's)
        notes.setBeat(beatOn ? { period: beat.period, offset } : null);
        notes.beatKey = key;
      }
      if (beatOn && !reduced) state.bop = I * P * level("jukebox");
    }

    const crowd = settings.crowd;
    const tint = settings.tint;
    // Floor.
    floor.visible = on("floor") && !!beat;
    if (floor.visible) {
      const u = floor.material.uniforms;
      blend(floor.material, dark);
      u.color.value.copy((tint("floor") ?? useColors)[beat.inBar === 0 ? 0 : 1]);
      const reach = crowd ? Math.hypot(crowd.width, crowd.depth) / 2 : 1.5;
      u.radius.value = reduced ? reach * (0.7 / 1.5) : 0.15 + (reach - 0.15) * easeOut(beat.frac);
      const width = crowd ? crowd.width + 0.5 : FLOOR, depth = crowd ? crowd.depth + 0.5 : FLOOR;
      floor.scale.set(width / FLOOR, depth / FLOOR, 1);
      floor.position.set(crowd?.x ?? 0, 0.004, crowd?.z ?? 0);
      u.size.value.set(width, depth);
      u.ring.value = I * (dark ? 0.9 : 0.6) * (1 - beat.frac) ** 1.5 * (beat.inBar === 0 ? 1 : 0.55) * e;
      u.glow.value = I * (dark ? 0.5 : 0.3) * Math.max(P, down) * e;
      u.ring.value *= level("floor");
      u.glow.value *= level("floor");
    }

    // Backdrop.
    const flash = (Number.isFinite(drop) ? 0.35 * Math.exp(-drop * 5) : 0) * (settings.location ? 0.5 : 1);
    const breathe = on("backdrop") && !!beat && !settings.location;
    backdrop.visible = breathe || flash > 0.002;
    if (backdrop.visible) {
      const u = backdrop.material.uniforms;
      blend(backdrop.material, dark);
      const wash = (breathe ? tint("backdrop") : tint("drops")) ?? useColors; // the drop's flash alone: the burst's colour
      u.a.value.copy(wash[0]);
      u.b.value.copy(wash[1]);
      u.alpha.value = breathe ? I * (dark ? 1.4 : 1) * (0.05 + 0.1 * P * e + 0.2 * down) : 0;
      u.alpha.value *= level("backdrop");
      u.flash.value = flash * I * level("drops");
    }

    // Outline.
    outline.glow.value = on("outline") && beat ? level("outline") * I * 0.85 * Math.max(down, 0.55 * P) : 0;
    outline.glowColor.value.copy((tint("outline") ?? useColors)[0]).lerp(WHITE, dark ? 0.35 : 0.1);

    // Spotlights.
    const spots = on("spots");
    // Two bars a sweep when there's a beat; else a slow drift, whole laps over a looping video.
    const sweep = reduced ? 0 : liveSweep ?? (beat ? beat.beats / 8 * Math.PI * 2 : time / lap * Math.PI * 2);
    const spotCount = Math.round(settings.spotCount ?? 3), spotColors = tint("spots") ?? useColors;
    SPOTS.forEach((s, i) => {
      s.cone.visible = s.pool.visible = spots && i < spotCount;
      if (!s.cone.visible) return;
      const color = spotColors[mod(i + (liveBar ?? (beat ? beat.bar : 0)), 2)];
      const spread = crowd ? crowd.width / 1.8 : settings.spread;
      target.copy(s.at);
      const turn = sweep * (s.rate ?? 1);
      target.x = (target.x + (s.swing ?? 0.42) * Math.sin(turn + s.phase)) * spread;
      target.z += 0.22 * Math.cos(turn * 0.5 + s.phase);
      s.cone.position.copy(s.from);
      s.cone.position.x *= spread;
      if (crowd) {
        const depth = crowd.depth / 1.5;
        target.x += crowd.x;
        target.z = crowd.z + target.z * depth + s.row * crowd.depth * 0.23;
        s.cone.position.x = crowd.x + s.from.x * crowd.width / 3;
        s.cone.position.z = crowd.z - crowd.depth / 2 - 0.5;
        s.cone.position.y += crowd.depth * 0.25;
      }
      s.cone.lookAt(target);
      s.cone.scale.set(CONE_REACH, CONE_REACH, s.cone.position.distanceTo(target) * CONE_REACH);
      s.pool.position.set(target.x, 0.005 + i * 0.0005, target.z);
      const a = I * level("spots") * (dark ? 0.5 : 0.24) * (beat ? 0.55 + 0.45 * Math.max(P * e, down) : 0.7);
      blend(s.cone.material, dark);
      s.cone.material.uniforms.color.value.copy(color);
      blend(s.pool.material, dark);
      s.pool.material.uniforms.color.value.copy(color);
      s.cone.material.uniforms.alpha.value = a;
      s.pool.material.uniforms.alpha.value = a * (dark ? 1.3 : 1.6);
    });

    // Drop burst (1 instanced draw call).
    const bursting = drop < BURST_SECONDS;
    burst.mesh.visible = bursting;
    if (bursting) {
      burst.mat.uniforms.map.value = shapeFor(look.genre);
      const t = drop, life = t / BURST_SECONDS;
      const travel = (1 - Math.exp(-DRAG * t)) / DRAG;
      const dropY = 0.5 * GRAVITY * t * t * 0.35;
      const alpha = level("drops") * 0.85 * Math.min(1, (1 - life) / 0.5) * Math.min(1, t * 12);
      const grow = 0.6 + 0.4 * Math.min(1, t * 6);
      const seed = beat.dropSeed;
      const bp = burst.pos, bsr = burst.sr, bc = burst.col, picked = tint("drops");
      const burstColors = picked ?? useColors, extra = picked ? [WHITE, picked[3]] : BURST_EXTRA;
      for (let i = 0; i < BURST; i++) {
        const angle = rnd(seed, i, 0) * Math.PI * 2, up = 0.3 + 0.9 * rnd(seed, i, 1), speed = 1 + 1.6 * rnd(seed, i, 2);
        const v = fling.set(Math.cos(angle) * (1 - up * 0.5), up, Math.sin(angle) * 0.5 - 0.3).normalize().multiplyScalar(speed);
        bp[i * 3] = ORIGIN.x + v.x * travel;
        bp[i * 3 + 1] = ORIGIN.y + v.y * travel + dropY;
        bp[i * 3 + 2] = ORIGIN.z + v.z * travel;
        bsr[i * 2] = (0.03 + 0.025 * rnd(seed, i, 5)) * grow;
        bsr[i * 2 + 1] = (rnd(seed, i, 4) - 0.5) * 6 * t;
        const c = rnd(seed, i, 3) < 0.7 ? burstColors[i & 1] : extra[i & 1];
        bc[i * 4] = c.r; bc[i * 4 + 1] = c.g; bc[i * 4 + 2] = c.b; bc[i * 4 + 3] = alpha;
      }
      burst.posAttr.needsUpdate = true;
      burst.srAttr.needsUpdate = true;
      burst.colAttr.needsUpdate = true;
    }

    // Festive: snow, and the jukebox's lights blinking in pairs on each beat (a slow twinkle without one).
    const festive = settings.festive;
    snow.visible = festive;
    if (festive) {
      const cycle = ambientPeriod ? ambientPeriod / Math.max(1, Math.round(ambientPeriod / SNOW_PERIOD)) : SNOW_PERIOD;
      const t = reduced ? 0 : time, pos = snowGeometry.attributes.position.array;
      flakes.forEach((f, i) => {
        pos[i * 3] = f.x * settings.spread + f.reach * Math.sin(Math.PI * 2 * f.sways * t / cycle + f.phase);
        pos[i * 3 + 1] = SNOW_TOP - mod(f.y0 * SNOW_TOP + t * f.laps * SNOW_TOP / cycle, SNOW_TOP);
        pos[i * 3 + 2] = f.z;
      });
      snowGeometry.attributes.position.needsUpdate = true;
      snow.material.size = 0.05 * (1 + (beat && !reduced ? 0.35 * P * e : 0));
    }
    // The tree and the lying snow: the plain stage only, and spread out with a duet's line.
    // Defer building the tree geometry by 1 live frame so initial page load paints immediately
    // during #stage's fade-in; filming/non-live updates (ambientPeriod set) always build immediately.
    const scenery = festive && !settings.location;
    const treeReady = scenery && (tree.built || !!ambientPeriod || liveSceneryFrames++ >= 1);
    if (treeReady) ensureTree();
    tree.root.visible = ground.visible = treeReady;
    if (treeReady) {
      // On a narrow (phone) screen it stands further back and in, so it's still in the picture.
      let x = TREE_AT.x * Math.max(1, settings.spread), z = TREE_AT.z;
      if (cam?.isPerspectiveCamera) {
        if (cam.aspect < 0.8) z -= 1.1;
        const half = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) * Math.max(1, cam.position.z - z) * cam.aspect / (cam.zoom || 1);
        x = Math.max(0.55, Math.min(x, half * 0.92 - 0.45));
      }
      tree.root.position.set(x, 0, z);
      ground.scale.x = Math.max(1, settings.spread);
      const k = beat ? (liveBeatK ?? beat.k) : Math.floor(time * 1.5);
      const pulseBright = beat ? 0.7 + 0.3 * Math.max(P, down) : 1;
      const treeKey = `${k}:${dark ? 1 : 0}:${Math.round(pulseBright * 200)}`;
      if (treeKey !== tree.lastKey) {
        tree.lastKey = treeKey;
        const hMul = dark ? 0.95 : 0.7, hCol = tree.halos.col;
        for (let i = 0; i < tree.lights.length; i++) {
          const color = tree.lights[i], lit = (i + k) % 3 !== 0, bright = lit ? pulseBright : 0.2;
          _bulbCol.copy(color).multiplyScalar(0.35 + 0.65 * bright);
          tree.bulbs.setColorAt(i, _bulbCol);
          hCol[i * 4 + 3] = hMul * bright;
        }
        if (tree.bulbs?.instanceColor) tree.bulbs.instanceColor.needsUpdate = true;
        tree.halos.colAttr.needsUpdate = true;
      }
      tree.star.material.opacity = 0.75 + 0.25 * (beat && !reduced ? Math.max(P, down) : 0.5 + 0.5 * Math.sin(time * 2));
    }
    if (jukebox && festive && !decor.built && settled) buildDecor(jukebox);
    if (decor.root) {
      decor.root.visible = festive;
      if (festive) {
        const k = beat ? (liveBeatK ?? beat.k) : Math.floor(time * 1.5);
        const pulseBright = beat ? 0.7 + 0.3 * Math.max(P, down) : 1;
        const decorKey = `${k}:${dark ? 1 : 0}:${Math.round(pulseBright * 200)}`;
        if (decorKey !== decor.lastKey) {
          decor.lastKey = decorKey;
          const hMul = dark ? 0.9 : 0.6, hCol = decor.halos.col;
          for (let i = 0; i < decor.lights.length; i++) {
            const color = decor.lights[i], lit = (i + k) % 2 === 0, bright = lit ? pulseBright : 0.25;
            _bulbCol.copy(color).multiplyScalar(0.35 + 0.65 * bright);
            decor.bulbs.setColorAt(i, _bulbCol);
            hCol[i * 4 + 3] = hMul * bright;
          }
          if (decor.bulbs?.instanceColor) decor.bulbs.instanceColor.needsUpdate = true;
          decor.halos.colAttr.needsUpdate = true;
        }
      }
    }

    // Disco ball: hanging mirrored sphere spinning above the stage, casting moving light spots on
    // the floor and around the scene, pulsing with the beat when available.
    const discoOn = settings.disco;
    if (discoOn) ensureDisco();
    disco.root.visible = discoOn;
    if (discoOn) {
      const spinPeriod = ambientPeriod ? ambientPeriod / Math.max(1, Math.round(ambientPeriod / DISCO_PERIOD)) : DISCO_PERIOD;
      const spinAngle = reduced ? 0 : (liveDiscoSpin ?? mod((time / spinPeriod) * Math.PI * 2, Math.PI * 2));
      const pulse = beat ? Math.max(P * e, down) : (reduced ? 0.2 : 0.25 + 0.15 * Math.sin(time * 2.4));
      const cx = crowd ? crowd.x : (settings.centerX ?? -0.22) - (settings.spread <= 1.05 ? 0.08 : 0);
      const cz = crowd ? crowd.z - 0.15 : (settings.centerZ ?? 0) - 0.24;
      const baseH = settings.tall ? 1.84 : 1.36;
      const ballY = crowd ? baseH + Math.min(0.65, crowd.depth * 0.12) : baseH;
      const radius = (settings.tall ? 0.16 : 0.13) * (crowd ? Math.min(1.7, 1 + crowd.width * 0.05) : 1);
      const spreadScale = crowd ? Math.max(1.2, Math.hypot(crowd.width, crowd.depth) / 3.2) : Math.max(1, settings.spread);

      disco.rig.position.set(cx, ballY, cz);
      discoBall.scale.setScalar(radius);
      discoBall.rotation.y = spinAngle;
      discoCap.scale.setScalar(radius);
      discoCap.position.y = radius * 0.96;
      discoRod.position.y = radius;

      const bu = discoBallMat.uniforms;
      bu.colorA.value.copy(useColors[0]);
      bu.colorB.value.copy(useColors[1]);
      bu.spin.value = spinAngle;
      bu.pulse.value = pulse * I;
      bu.dark.value = dark || settings.location ? 1 : 0;

      const additive = dark || settings.location;
      blend(discoHalo.material, additive);
      discoHalo.material.color.copy(useColors[0]).lerp(WHITE, 0.55);
      discoHalo.material.opacity = (additive ? 0.44 : 0.28) + 0.28 * pulse * I;
      discoHalo.material.rotation = -spinAngle * 0.5;
      discoHalo.scale.setScalar(radius * (4.2 + 0.95 * pulse * I));

      blend(discoFloorMat, additive);
      discoFloorMat.opacity = (additive ? 0.72 : 0.62) + 0.24 * pulse * I;
      blend(discoAirMat, additive);
      discoAirMat.opacity = (additive ? 0.74 : 0.64) + 0.24 * pulse * I;

      const pickCol = (role, twinkle) => {
        if (role === 0) discoCol.copy(DISCO_SILVER);
        else if (role === 1) discoCol.copy(useColors[0]);
        else if (role === 2) discoCol.copy(useColors[1]);
        else if (role === 3) discoCol.copy(DISCO_GOLD);
        else discoCol.copy(DISCO_CYAN);
        if (!additive) {
          // On light backdrops, keep mirror specks saturated enough to pop crisply against bright washes.
          if (role === 0) discoCol.copy(useColors[0]).lerp(useColors[1], 0.5).lerp(WHITE, 0.22);
          else discoCol.lerp(WHITE, 0.12);
          return discoCol;
        }
        return discoCol.multiplyScalar(0.55 + 0.55 * twinkle + 0.35 * pulse * I);
      };

      const floorHeight = ballY - 0.008;
      for (let i = 0; i < DISCO_FLOOR; i++) {
        const f = discoFloorSpecs[i];
        const a = f.az + spinAngle * f.dir;
        const el = f.el + 0.05 * Math.sin(a * 2 + f.phase);
        const dist = Math.min(3.4 * spreadScale, floorHeight * Math.tan(el) * (0.75 + 0.35 * spreadScale));
        const x = cx + Math.cos(a) * dist, z = cz + Math.sin(a) * dist;
        const twinkle = 0.45 + 0.55 * Math.pow(0.5 + 0.5 * Math.sin(a * 3 + f.phase), 2);
        const fade = Math.max(0.15, 1 - dist / (3.8 * spreadScale));
        const sz = f.size * (0.85 + 0.32 * pulse * I) * (0.7 + 0.4 * twinkle) * fade * (settings.tall ? 1.2 : 1);
        discoDummy.position.set(x, 0.008 + (i % 4) * 0.0003, z);
        discoDummy.rotation.set(0, -a, 0);
        discoDummy.scale.set(sz * (1 + 0.28 * dist), 1, sz);
        discoDummy.updateMatrix();
        discoFloor.setMatrixAt(i, discoDummy.matrix);
        discoFloor.setColorAt(i, pickCol(f.role, twinkle * fade));
      }
      discoFloor.instanceMatrix.needsUpdate = true;
      if (discoFloor.instanceColor) discoFloor.instanceColor.needsUpdate = true;

      for (let i = 0; i < DISCO_AIR; i++) {
        const f = discoAirSpecs[i];
        const a = f.az + spinAngle;
        const rad = f.rad * spreadScale;
        const x = cx + Math.cos(a) * rad;
        const z = cz + Math.sin(a) * rad;
        const y = (f.y + f.wobble * Math.sin(a * 2 + f.phase)) * (settings.tall ? 1.28 : 1);
        // Keep the narrow corridor directly between the camera and the uma's face clear.
        const frontMask = z > 0.35 && Math.abs(x - cx) < 0.65 ? 0 : 1;
        const twinkle = 0.3 + 0.7 * Math.pow(0.5 + 0.5 * Math.sin(a * 2 + f.phase), 2);
        const sz = f.size * frontMask * (0.8 + 0.38 * pulse * I) * (0.65 + 0.45 * twinkle) * (settings.tall ? 1.2 : 1);
        discoDummy.position.set(x, y, z);
        if (cam) discoDummy.quaternion.copy(cam.quaternion);
        else discoDummy.quaternion.identity();
        discoDummy.rotateZ(f.tilt + spinAngle * 0.4);
        discoDummy.scale.set(sz, sz, 1);
        discoDummy.updateMatrix();
        discoAir.setMatrixAt(i, discoDummy.matrix);
        discoAir.setColorAt(i, pickCol(f.role, twinkle * frontMask));
      }
      discoAir.instanceMatrix.needsUpdate = true;
      if (discoAir.instanceColor) discoAir.instanceColor.needsUpdate = true;
    }

    // Camera punch.
    if (cam) {
      // On top of the lens zoom (index.html's Zoom slider, carried into video cameras by clone()).
      const zoom = (cam.userData.lensZoom ?? 1) * (on("punch") && beat ? 1 + I * level("punch") * (0.022 * down + (Number.isFinite(drop) ? 0.05 * Math.exp(-drop * 3) : 0)) : 1);
      if (cam.zoom !== zoom) {
        cam.zoom = zoom;
        cam.updateProjectionMatrix();
      }
    }
  }

  return {
    group, settings, outline, setLook, pose,
    get bop() { return state.bop; },
    // Static opaque meshes inside stageFx (merged festive tree) eligible for static FBO caching.
    staticObjects: (isFestive = settings.festive) => {
      if (isFestive && !settings.location) ensureTree();
      return [tree.staticMesh].filter(o => o && tree.root.visible);
    },
    // Whether anything would be drawn for a playing song (videos render the song's full length then).
    active: () => settings.enabled && (EFFECTS.some(([k]) => settings.on[k]) || settings.show?.active() || false),
  };
}
