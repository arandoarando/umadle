// Low quality mode for the 3D stage: the scene as a starved video stream would show it.
// Rendered at 256p (2x supersampled), run through a real 8x8 DCT with harsh JPEG quantization
// (chroma harsher still), shown blurrily upscaled at a choppy frame rate. Blocks that barely
// changed keep their old pixels until the next keyframe, smearing motion the way P-frames do.
import * as THREE from "three";

// JPEG's standard quantization tables (ITU T.81 Annex K), row by row.
const LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99, ...Array(32).fill(99)];

// libjpeg's quality scaling: lower quality multiplies every step.
const scaled = (table, quality) => {
  const s = quality < 50 ? 5000 / quality : 200 - 2 * quality;
  return Float32Array.from(table, q => Math.min(255, Math.max(1, Math.floor((q * s + 50) / 100))) / 255);
};

const PASS = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const COMMON = `
  const float PI = 3.14159265;
  float basis(int x, int k) { return cos(float(2 * x + 1) * float(k) * PI / 16.0); }
  float norm(int k) { return k == 0 ? 0.70710678 : 1.0; }`;

// Forward DCT + quantization. Each texel of the output holds one coefficient of its 8x8 block;
// alpha 1 at a block's first texel means "keep the previous frame's pixels here".
const ENCODE = `
  uniform sampler2D scene, shown;
  uniform float qY[64], qC[64], keyframe, threshold;
  ${COMMON}
  vec3 srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  vec3 ycc(vec3 c) { return vec3(dot(c, vec3(0.299, 0.587, 0.114)), dot(c, vec3(-0.168736, -0.331264, 0.5)), dot(c, vec3(0.5, -0.418688, -0.081312))); }
  vec3 pixel(ivec2 p) {
    ivec2 s = p * 2;
    return srgb((texelFetch(scene, s, 0).rgb + texelFetch(scene, s + ivec2(1, 0), 0).rgb +
                 texelFetch(scene, s + ivec2(0, 1), 0).rgb + texelFetch(scene, s + ivec2(1, 1), 0).rgb) * 0.25);
  }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy), block = p / 8 * 8, k = p - block;
    vec3 sum = vec3(0.0);
    float change = 0.0;
    for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) {
      vec3 c = pixel(block + ivec2(x, y));
      change += length(c - texelFetch(shown, block + ivec2(x, y), 0).rgb);
      sum += (ycc(c) - vec3(0.5, 0.0, 0.0)) * basis(x, k.x) * basis(y, k.y);
    }
    sum *= 0.25 * norm(k.x) * norm(k.y);
    int i = k.y * 8 + k.x;
    vec3 q = vec3(qY[i], qC[i], qC[i]);
    gl_FragColor = vec4(round(sum / q) * q, keyframe < 0.5 && change / 64.0 < threshold ? 1.0 : 0.0);
  }`;

// Inverse DCT back to pixels, or the previous frame's pixels for skipped blocks.
const DECODE = `
  uniform sampler2D coeffs, shown;
  ${COMMON}
  vec3 rgb(vec3 c) { return vec3(c.x + 1.402 * c.z, c.x - 0.344136 * c.y - 0.714136 * c.z, c.x + 1.772 * c.y); }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy), block = p / 8 * 8, k = p - block;
    if (texelFetch(coeffs, block, 0).a > 0.5) { gl_FragColor = texelFetch(shown, p, 0); return; }
    vec3 f = vec3(0.0);
    for (int v = 0; v < 8; v++) for (int u = 0; u < 8; u++)
      f += norm(u) * norm(v) * texelFetch(coeffs, block + ivec2(u, v), 0).rgb * basis(k.x, u) * basis(k.y, v);
    gl_FragColor = vec4(clamp(rgb(f * 0.25 + vec3(0.5, 0.0, 0.0)), 0.0, 1.0), 1.0);
  }`;

const SHOW = `uniform sampler2D frame; varying vec2 vUv; void main() { gl_FragColor = texture2D(frame, vUv); }`;

export function createLowBitrate(renderer, { height = 256, quality = 20, fps = 15, keyframeEvery = 15, threshold = 0.02 } = {}) {
  const target = (w, h, opts) => new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, ...opts });
  let sceneRT, coeffRT, frames = [], current = 0;
  const pass = (fragmentShader, uniforms) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: PASS, fragmentShader, uniforms, depthTest: false, depthWrite: false }));
    mesh.frustumCulled = false;
    return mesh;
  };
  const encode = pass(ENCODE, { scene: { value: null }, shown: { value: null }, qY: { value: scaled(LUMA, quality) },
                                qC: { value: scaled(CHROMA, quality) }, keyframe: { value: 1 }, threshold: { value: threshold } });
  const decode = pass(DECODE, { coeffs: { value: null }, shown: { value: null } });
  const show = pass(SHOW, { frame: { value: null } });
  const camera = new THREE.OrthographicCamera();
  let lastTime = -Infinity, count = 0;
  let ready = false, warming = null, warmGen = 0;

  function onContextLost() {
    ready = false;
    warmGen++;
    warming = null;
    reset();
  }
  const canvas = renderer.domElement;
  canvas?.addEventListener?.("webglcontextlost", onContextLost);

  // When the caller renders with skipUnreadyPrograms, warm up encode/decode/show and
  // WebGLBackground's linear-output shader variant asynchronously before blitting through
  // the codec; otherwise unready programs get skipped and show() flashes cleared black frames.
  function warmUp(old) {
    if (warming || renderer.getContext?.()?.isContextLost?.()) return;
    const gen = ++warmGen;
    encode.material.uniforms.scene.value = sceneRT.texture;
    encode.material.uniforms.shown.value = frames[0].texture;
    decode.material.uniforms.coeffs.value = coeffRT.texture;
    decode.material.uniforms.shown.value = frames[0].texture;
    show.material.uniforms.frame.value = frames[0].texture;

    const dummyScene = new THREE.Scene();
    const dummyBg = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    dummyBg.colorSpace = THREE.SRGBColorSpace;
    dummyBg.needsUpdate = true;
    dummyScene.background = dummyBg;

    const prevSkip = renderer.skipUnreadyPrograms;
    let tasks;
    try {
      renderer.setRenderTarget(coeffRT);
      const enc = renderer.compileAsync(encode, camera);
      renderer.setRenderTarget(frames[0]);
      const dec = renderer.compileAsync(decode, camera);
      renderer.setRenderTarget(old);
      const shw = renderer.compileAsync(show, camera);
      // compileAsync ignores scene.background; render a 1x1 sRGB texture background into
      // sceneRT with skipUnreadyPrograms on so WebGLBackground compiles its linear variant async.
      renderer.skipUnreadyPrograms = true;
      renderer.setRenderTarget(sceneRT);
      renderer.render(dummyScene, camera);
      tasks = [enc, dec, shw];
    } catch {
      dummyBg.dispose();
      warming = null;
      return;
    } finally {
      renderer.skipUnreadyPrograms = prevSkip;
      renderer.setRenderTarget(old);
    }

    warming = Promise.all(tasks).then(() => new Promise(resolve => {
      const check = () => {
        if (gen !== warmGen) return resolve();
        const programs = renderer.info?.programs;
        if (!programs || programs.every(p => p.name !== "BackgroundMaterial" || p.isReady())) return resolve();
        setTimeout(check, 10);
      };
      check();
    })).then(() => {
      if (gen !== warmGen) return;
      ready = true;
      reset();
    }).catch(() => {
      // Leave ready false so a later frame can retry.
    }).finally(() => {
      dummyBg.dispose();
      if (gen === warmGen) warming = null;
    });
  }

  function setAspect(aspect) {
    const w = Math.max(8, Math.round(height * aspect / 8) * 8);
    if (sceneRT?.width === w * 2) return;
    [sceneRT, coeffRT, ...frames].forEach(t => t?.dispose());
    sceneRT = target(w * 2, height * 2, { depthBuffer: true, stencilBuffer: true, samples: 4 });
    coeffRT = target(w, height, { type: THREE.HalfFloatType });
    frames = [0, 1].map(() => target(w, height, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }));
    reset();
  }
  // The next frame is a keyframe (fresh everywhere).
  function reset() {
    lastTime = -Infinity;
    count = 0;
  }
  // Draws the scene to the screen through the codec. `seconds` drives the choppy frame rate:
  // between codec frames the last one is shown again.
  function render(scene, cam, seconds) {
    const old = renderer.getRenderTarget();
    const prevSkip = renderer.skipUnreadyPrograms;
    if (prevSkip && !ready) {
      warmUp(old);
      renderer.setRenderTarget(old);
      renderer.render(scene, cam);
      return;
    }
    try {
      if (seconds - lastTime >= 1 / fps - 1e-6) {
        lastTime = seconds;
        // Keep the caller's skipUnreadyPrograms for the scene pass so heavy shaders never stall.
        renderer.setRenderTarget(sceneRT);
        renderer.render(scene, cam);
        const shown = frames[current];
        current ^= 1;
        encode.material.uniforms.scene.value = sceneRT.texture;
        encode.material.uniforms.shown.value = shown.texture;
        encode.material.uniforms.keyframe.value = count++ % keyframeEvery === 0 ? 1 : 0;
        decode.material.uniforms.coeffs.value = coeffRT.texture;
        decode.material.uniforms.shown.value = shown.texture;
        renderer.skipUnreadyPrograms = false;
        try {
          renderer.setRenderTarget(coeffRT);
          renderer.render(encode, camera);
          renderer.setRenderTarget(frames[current]);
          renderer.render(decode, camera);
        } finally {
          renderer.skipUnreadyPrograms = prevSkip;
        }
      }
      show.material.uniforms.frame.value = frames[current].texture;
      renderer.skipUnreadyPrograms = false;
      try {
        renderer.setRenderTarget(old);
        renderer.render(show, camera);
      } finally {
        renderer.skipUnreadyPrograms = prevSkip;
      }
    } finally {
      renderer.skipUnreadyPrograms = prevSkip;
      renderer.setRenderTarget(old);
    }
  }
  function dispose() {
    ready = false;
    warmGen++;
    warming = null;
    canvas?.removeEventListener?.("webglcontextlost", onContextLost);
    [sceneRT, coeffRT, ...frames].forEach(t => t?.dispose());
    sceneRT = coeffRT = null;
    frames = [];
    for (const m of [encode, decode, show]) { m.geometry.dispose(); m.material.dispose(); }
  }
  return { setAspect, reset, render, dispose };
}
