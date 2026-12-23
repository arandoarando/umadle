// A finished frame out of several drawn ones: extra smoothing (drawn at twice the size), motion blur (moments either side
// mixed together) and see-through backgrounds. It's all done on the graphics card. Going by way of a 2D canvas, Firefox
// fetched every one of them back into ordinary memory first: 8 moments at 8K took it over a second a frame.
import * as THREE from "three";

const VERT = "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }";
const HEAD = "precision highp float; uniform sampler2D frame, other; uniform float k; uniform int size, high; uniform bool turned; out vec4 colour;";
const quad = (frag, extra = {}) => {
  const uniforms = { frame: { value: null }, other: { value: null }, k: { value: 1 }, size: { value: 1 }, high: { value: 1 }, turned: { value: false } };
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, vertexShader: VERT, fragmentShader: HEAD + frag, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending, ...extra }));
  m.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(m);
  return { scene, u: uniforms, material: m.material, free() { m.geometry.dispose(); m.material.dispose(); } };
};
const ADD = { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor };

// W x H: what's drawn on the canvas. w x h: what comes out. n: how many are mixed into each.
export function createMix(renderer, { W, H, w, h, n = 1, clear = false }) {
  const size = Math.round(W / w), ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), corner = new THREE.Vector2(0, 0), gl = renderer.getContext();
  const copyOf = () => Object.assign(new THREE.FramebufferTexture(W, H), { generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const a = copyOf(), b = clear ? copyOf() : null;
  // More bits than the picture has, so the sum comes out exact.
  const sum = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  // Drawn over black and over white, the difference is how see-through each pixel is.
  const add = quad(clear ? `
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy) * size; vec4 c = vec4(0.0);
      for (int y = 0; y < size; y++) for (int x = 0; x < size; x++) {
        vec3 dark = texelFetch(frame, p + ivec2(x, y), 0).rgb, d = texelFetch(other, p + ivec2(x, y), 0).rgb - dark;
        float a = 1.0 - min(d.r, min(d.g, d.b)); a = a < 3.5 / 255.0 ? 0.0 : a > 251.5 / 255.0 ? 1.0 : a;
        c += a == 0.0 ? vec4(0.0) : vec4(min(dark, vec3(a)), a);
      }
      colour = c * k;
    }` : `
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy) * size; vec3 c = vec3(0.0);
      for (int y = 0; y < size; y++) for (int x = 0; x < size; x++) c += texelFetch(frame, p + ivec2(x, y), 0).rgb;
      colour = vec4(c * k, k * float(size * size));
    }`, ADD);
  const put = quad("void main() { ivec2 p = ivec2(gl_FragCoord.xy); if (turned) p.y = high - 1 - p.y; vec4 c = texelFetch(frame, p, 0); colour = c.a > 0.0 ? vec4(c.rgb / c.a, c.a) : vec4(0.0); }");
  let flat = null, bytes = null;
  const pass = (q, target) => {
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.render(q.scene, ortho);
    renderer.setRenderTarget(null);
    renderer.autoClear = auto;
  };
  return {
    get texture() { return sum.texture; },
    // Takes what's on the canvas (for a see-through one, over black, then over white with `second`).
    keep(second = false) { renderer.copyFramebufferToTexture(second ? b : a, corner); },
    // Adds it to the frame that's being made; the first starts it afresh.
    add(j) {
      add.material.blending = j ? THREE.CustomBlending : THREE.NoBlending;
      add.u.frame.value = a; add.u.other.value = b; add.u.size.value = size; add.u.k.value = 1 / (n * size * size);
      pass(add, sum);
    },
    // The finished frame onto the canvas, in its bottom left corner.
    show() {
      const ratio = renderer.getPixelRatio();
      renderer.setViewport(0, 0, w / ratio, h / ratio);
      put.u.frame.value = sum.texture; put.u.turned.value = false;
      pass(put, null);
    },
    // Or as pixels, top row first.
    pixels() {
      flat ??= new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
      bytes ??= new ImageData(w, h);
      put.u.frame.value = sum.texture; put.u.turned.value = true; put.u.high.value = h;
      pass(put, flat);
      renderer.setRenderTarget(flat);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(bytes.data.buffer));
      renderer.setRenderTarget(null);
      return bytes;
    },
    free() { a.dispose(); b?.dispose(); sum.dispose(); flat?.dispose(); add.free(); put.free(); bytes = null; },
  };
}

// A small look at a frame for the export's preview, without fetching the whole of it back.
export function createGlance(renderer) {
  const q = quad(`
    void main() { // a few of the pixels that fall in this one
      vec2 all = vec2(textureSize(frame, 0)), each = all / vec2(float(size), float(high)), from = vec2(gl_FragCoord.x - 0.5, float(high) - gl_FragCoord.y - 0.5) * each; vec3 c = vec3(0.0);
      for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) c += texelFetch(frame, min(ivec2(from + (vec2(x, y) + 0.5) / 4.0 * each), ivec2(all) - 1), 0).rgb;
      colour = vec4(c / 16.0, 1.0);
    }`), ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), corner = new THREE.Vector2(0, 0), canvas = document.createElement("canvas"), gl = renderer.getContext();
  let target = null, own = null;
  return {
    // texture: the frame, or null for what's on the canvas (w x h of it).
    look(texture, w, h) {
      const W = Math.min(w, 640), H = Math.max(1, Math.round(W * h / w));
      if (!target || target.width !== W || target.height !== H) { target?.dispose(); target = new THREE.WebGLRenderTarget(W, H, { depthBuffer: false, generateMipmaps: false }); canvas.width = W; canvas.height = H; }
      if (!texture) { if (own?.image.width !== w || own.image.height !== h) { own?.dispose(); own = Object.assign(new THREE.FramebufferTexture(w, h), { generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); } renderer.copyFramebufferToTexture(own, corner); }
      q.u.frame.value = texture ?? own; q.u.size.value = W; q.u.high.value = H;
      renderer.setRenderTarget(target);
      renderer.render(q.scene, ortho);
      const px = new ImageData(W, H);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(px.data.buffer));
      renderer.setRenderTarget(null);
      canvas.getContext("2d").putImageData(px, 0, 0);
      return canvas;
    },
    free() { target?.dispose(); own?.dispose(); q.free(); canvas.width = canvas.height = 1; },
  };
}
