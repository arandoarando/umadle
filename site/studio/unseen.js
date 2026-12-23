// Leaves out the parts of a stage the camera can't see, while exporting. Some stages are a whole building in a thousand
// pieces, one for each material, and all but a few dozen are behind a wall: motion blur draws the lot up to sixteen times
// for every frame. What shows is found by drawing the stage's solid pieces as one mesh, each in a colour of its own, and
// asking the graphics card which colours are left in the picture. Nothing's guessed from the frame before: each frame's
// looked at from where its shutter shuts, and anything seen since the last one's shut counts too.
import * as THREE from "three";

const FEW = 60; // a stage of fewer pieces than this is quicker just drawn
const KEEP = 96, SURE = 24, EACH = 4; // looks a piece is kept for after it was last seen; looks from one spot before it's settled
const WIDE = 1024;

function gather(root) {
  const meshes = [];
  root.updateMatrixWorld(false);
  root.traverseVisible(m => {
    const u = m.isMesh && m.material.userData?.solid && m.material.uniforms;
    if (u && u.skyDistance?.value === 0 && m.material.visible && m.material.defines?.ALPHA_TEST === undefined && m.geometry.attributes.position) meshes.push(m);
  });
  return meshes;
}
// All of them in one mesh, in the world's own terms: { geometry, material }.
function together(meshes) {
  let points = 0, corners = 0;
  for (const m of meshes) { points += m.geometry.attributes.position.count; corners += m.geometry.index?.count ?? m.geometry.attributes.position.count; }
  const at = new Float32Array(points * 3), tag = new Float32Array(points), index = new Uint32Array(corners), v = new THREE.Vector3();
  let p = 0, c = 0;
  meshes.forEach((m, k) => {
    const P = m.geometry.attributes.position, I = m.geometry.index?.array, e = m.matrixWorld.elements, inter = P.isInterleavedBufferAttribute, A = inter ? P.data.array : P.array, step = inter ? P.data.stride : P.itemSize, from = inter ? P.offset : 0, n = P.count;
    const by = !P.normalized || A instanceof Float32Array ? 1 : 1 / (A instanceof Int16Array ? 32767 : A instanceof Int8Array ? 127 : A instanceof Uint16Array ? 65535 : 255);
    // Which side of it shows, as the card will see it.
    const side = m.material.side === THREE.DoubleSide ? 0 : (m.material.side === THREE.FrontSide) === (m.matrixWorld.determinant() > 0) ? 1 : 2;
    for (let i = 0; i < n; i++) {
      const o = from + i * step; let x = A[o] * by, y = A[o + 1] * by, z = A[o + 2] * by;
      if (by !== 1) { x = Math.max(x, -1); y = Math.max(y, -1); z = Math.max(z, -1); }
      const q = (p + i) * 3;
      at[q] = e[0] * x + e[4] * y + e[8] * z + e[12]; at[q + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; at[q + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      tag[p + i] = (k + 1) * 4 + side;
    }
    const many = I?.length ?? n;
    for (let i = 0; i < many; i++) index[c + i] = p + (I ? I[i] : i);
    p += n; c += many;
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(at, 3).onUpload(function () { this.array = null; }));
  geometry.setAttribute("tag", new THREE.BufferAttribute(tag, 1).onUpload(function () { this.array = null; }));
  geometry.setIndex(new THREE.BufferAttribute(index, 1).onUpload(function () { this.array = null; }));
  geometry.boundingSphere = new THREE.Sphere(); // (so nobody looks for the points to work it out: they're only on the card)
  return geometry;
}

export function createUnseen(engine) {
  const { renderer } = engine, gl = renderer.getContext(), cam = new THREE.PerspectiveCamera(), was = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene(), spots = new THREE.Scene(), none = new THREE.Camera();
  scene.matrixWorldAutoUpdate = spots.matrixWorldAutoUpdate = false;
  const paint = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, side: THREE.DoubleSide, blending: THREE.NoBlending,
    vertexShader: "precision highp float; uniform mat4 viewMatrix, projectionMatrix; in vec3 position; in float tag; out float v; void main() { v = tag; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }",
    fragmentShader: `precision highp float; in float v; out vec4 c;
      void main() { int n = int(v + 0.5), side = n & 3; if (side == 1 && !gl_FrontFacing || side == 2 && gl_FrontFacing) discard; n >>= 2; c = vec4(float(n & 255), float(n >> 8), 0.0, 255.0) / 255.0; }` });
  const U = { ids: { value: null }, wide: { value: 1 }, high: { value: 1 } };
  // A point for every pixel, put on the spot that's its piece's own.
  const mark = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: U, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    vertexShader: `precision highp float; precision highp int; uniform highp sampler2D ids; uniform int wide, high;
      void main() { ivec4 c = ivec4(texelFetch(ids, ivec2(gl_VertexID % wide, gl_VertexID / wide), 0) * 255.0 + 0.5); int n = c.r + c.g * 256; gl_PointSize = 1.0;
        gl_Position = n == 0 ? vec4(2.0, 2.0, 2.0, 1.0) : vec4((vec2(float(n % ${WIDE}), float(n / ${WIDE})) + 0.5) / vec2(${WIDE}.0, float(high)) * 2.0 - 1.0, 0.0, 1.0); }`,
    fragmentShader: "precision highp float; out vec4 c; void main() { c = vec4(1.0); }" });
  const cloud = new THREE.BufferGeometry(), points = new THREE.Points(cloud, mark);
  points.frustumCulled = false;
  cloud.boundingSphere = new THREE.Sphere();
  spots.add(points);
  let root = null, key = "", meshes = [], solid = null, seen = null, ids = null, marks = null, px = null, look = 0, still = 0, last = null, hidden = null, out = [];
  function build() {
    free();
    root = engine.stageRoot; key = engine.stageKey;
    if (!root) return;
    const list = gather(root);
    if (list.length < FEW) return;
    meshes = list;
    solid = new THREE.Mesh(together(meshes), paint);
    solid.frustumCulled = false;
    scene.add(solid);
    seen = new Int32Array(meshes.length + 1).fill(-1e9);
    const high = Math.ceil((meshes.length + 1) / WIDE);
    marks = new THREE.WebGLRenderTarget(WIDE, high, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    px = new Uint8Array(WIDE * high * 4);
    U.high.value = high;
  }
  function free() {
    for (const m of [solid]) if (m) { scene.remove(m); m.geometry.dispose(); }
    ids?.dispose(); marks?.dispose();
    solid = ids = marks = px = seen = hidden = last = root = null; meshes = []; out = []; key = ""; still = 0;
  }
  // From where `cam` is now, w x h: whatever shows is noted down once it's asked for (read).
  function glimpse(w, h) {
    const n = look++, k = Math.max(1, Math.round(w / 2048)), W = Math.ceil(w / k), H = Math.ceil(h / k), auto = renderer.autoClear;
    if (ids?.width !== W || ids.height !== H) { ids?.dispose(); ids = new THREE.WebGLRenderTarget(W, H, { generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); U.ids.value = ids.texture; U.wide.value = W; cloud.setDrawRange(0, W * H); }
    cam.setViewOffset(W, H, (n * 0.7548776662) % 1 - 0.5, (n * 0.569840291) % 1 - 0.5, W, H); // never quite the same spots twice
    renderer.autoClear = false;
    renderer.setRenderTarget(ids); clear(true); renderer.render(scene, cam);
    renderer.setRenderTarget(marks); if (!out.length) clear(false); renderer.render(spots, none);
    renderer.setRenderTarget(null);
    renderer.autoClear = auto;
    out.push(n);
  }
  function clear(depth) { renderer.state.buffers.color.setMask(true); gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]); if (depth) { renderer.state.buffers.depth.setMask(true); gl.clearBufferfv(gl.DEPTH, 0, [1]); } }
  function read() {
    if (!out.length) return;
    renderer.setRenderTarget(marks);
    gl.readPixels(0, 0, marks.width, marks.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
    renderer.setRenderTarget(null);
    for (let i = 1; i <= meshes.length; i++) if (px[i * 4]) seen[i] = look;
    out = [];
  }
  const spot = () => [...cam.position.toArray(), ...cam.quaternion.toArray(), cam.fov].join();
  return {
    // Before a frame's drawn, `times` over and w x h: its shutter's open from `from` to `to`. fresh: it doesn't follow on from the last one.
    ready(from, to, w, h, fresh, times = 8) {
      hidden = null;
      if (engine.stageRoot !== root || engine.stageKey !== key) build();
      if (!solid) return;
      if (fresh) last = null;
      engine.lensAt(to, cam, w / h);
      const here = spot();
      if (last && here === last.spot && still >= SURE) { hidden = last.hidden; return; } // nothing's moved, and it's been looked at enough
      // Looking takes about as long as drawing it all once. So a frame that's only drawn once is looked at when the camera's stopped.
      if (times < 3 && !(last && here === last.spot)) { last = { spot: here, to, hidden: null, rest: true }; still = 0; return; }
      if (!last || last.rest) { still = 0; seen.fill(-1e9); for (const t of [from, (from + to) / 2, to]) for (let i = 0; i < SURE / 3; i++) { engine.lensAt(t, cam, w / h); glimpse(w, h); } still = here === (engine.lensAt(from, cam, w / h), spot()) ? SURE : 0; }
      else {
        // The further it's gone, the more looks on the way. Too far, and everything's drawn.
        const n = Math.max(1, Math.ceil(Math.max(cam.quaternion.angleTo(was.quaternion) / 0.03, cam.position.distanceTo(was.position) / 0.15, Math.abs(cam.fov - was.fov) / 3)));
        still = here === last.spot ? still + 1 : 0;
        if (n > 6 || !(to > last.to)) { last = null; return; }
        const looks = Math.max(n, EACH);
        for (let i = 1; i <= looks; i++) { engine.lensAt(last.to + (to - last.to) * i / looks, cam, w / h); glimpse(w, h); }
      }
      engine.lensAt(to, cam, w / h);
      was.copy(cam);
      read();
      hidden = meshes.filter((m, i) => seen[i + 1] < look - KEEP);
      last = { spot: here, to, hidden };
    },
    // Round the drawing itself.
    hide() { if (hidden && engine.stageRoot === root) { for (const m of hidden) m.visible = false; return true; } return false; },
    show() { for (const m of hidden) m.visible = true; },
    get count() { return [hidden?.length ?? 0, meshes.length]; },
    free() { free(); paint.dispose(); mark.dispose(); cloud.dispose(); },
  };
}
