// Finished frames as YUV (NV12, BT.709), made on the graphics card and read back while the next one's being drawn.
// For Firefox: a frame it's handed as a canvas costs it five times as long, holds nearly three times the memory, and comes
// out in the wrong colours (converted by the old TV standard, labelled as the HD one). Other browsers take the canvas as is.
import * as THREE from "three";
import { rest } from "./util.js?v=aacc31de";

export const wantsYuv = /Firefox\//.test(navigator.userAgent);
const SLOTS = 2; // frames on their way back from the card at once

export function createYuv(renderer, w, h) {
  const gl = renderer.getContext(), wide = Math.ceil(w / 4), high = h + Math.ceil(h / 2), size = wide * 4 * high;
  const target = new THREE.WebGLRenderTarget(wide, high, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  const scene = new THREE.Scene(), ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), corner = new THREE.Vector2(0, 0), u = { frame: { value: null }, size: { value: new THREE.Vector2(w, h) }, flip: { value: 0 } };
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: u, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
    // Each pixel written holds four bytes of the file: four brightnesses, or two pairs of colour (each the average of 2 x 2).
    fragmentShader: `precision highp float;
      uniform sampler2D frame; uniform vec2 size; uniform float flip; out vec4 bytes;
      const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
      vec3 at(vec2 p) { vec2 uv = min(p, size - 0.5) / size; return textureLod(frame, vec2(uv.x, flip > 0.5 ? uv.y : 1.0 - uv.y), 0.0).rgb; }
      float light(float x, float y) { return (16.0 + 219.0 * dot(at(vec2(x + 0.5, y + 0.5)), LUMA)) / 255.0; }
      vec2 tint(float x, float y) { vec3 c = at(vec2(x * 2.0 + 1.0, y * 2.0 + 1.0)); float l = dot(c, LUMA); return (128.0 + 224.0 * vec2((c.b - l) / 1.8556, (c.r - l) / 1.5748)) / 255.0; }
      void main() {
        vec2 p = floor(gl_FragCoord.xy);
        if (p.y < size.y) { float x = p.x * 4.0; bytes = vec4(light(x, p.y), light(x + 1.0, p.y), light(x + 2.0, p.y), light(x + 3.0, p.y)); }
        else { float x = p.x * 2.0, y = p.y - size.y; bytes = vec4(tint(x, y), tint(x + 1.0, y)); }
      }` }));
  quad.frustumCulled = false;
  scene.add(quad);
  let copy = null, px = null, tight = null;
  const free = Array.from({ length: SLOTS }, () => { const b = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ); return b; }), away = [];
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  const task = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });

  // Takes the frame that's on `from`: the WebGL canvas itself, a texture, or a flat canvas. It's on its way back when this returns.
  function send(from, note) {
    if (from === renderer.domElement) {
      if (!copy) { copy = new THREE.FramebufferTexture(w, h); Object.assign(copy, { generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }); }
      renderer.copyFramebufferToTexture(copy, corner);
      u.flip.value = 0;
    } else if (from.isTexture) u.flip.value = 0;
    else {
      copy ??= Object.assign(new THREE.CanvasTexture(from), { flipY: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      copy.needsUpdate = true;
      u.flip.value = 1;
    }
    u.frame.value = from.isTexture ? from : copy;
    renderer.setRenderTarget(target);
    renderer.render(scene, ortho);
    const buffer = free.pop();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.readPixels(0, 0, wide, high, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    renderer.setRenderTarget(null);
    away.push({ buffer, note, fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) });
    gl.flush();
  }
  // The oldest one sent, as a VideoFrame, once it's back.
  async function next() {
    const s = away.shift();
    for (let i = 0; gl.clientWaitSync(s.fence, 0, 0) === gl.TIMEOUT_EXPIRED; i++) { if (gl.isContextLost()) throw new Error("The graphics card stopped"); await (i < 50 ? task() : rest(2)); }
    gl.deleteSync(s.fence);
    px ??= new Uint8Array(size);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, s.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    free.push(s.buffer);
    // Rows come back a multiple of four long. Other widths are closed up: Firefox's encoder doesn't heed a stride.
    if (w % 4) { tight ??= new Uint8Array(w * high); for (let y = 0; y < high; y++) tight.set(px.subarray(y * wide * 4, y * wide * 4 + w), y * w); }
    const { t, d } = s.note;
    return new VideoFrame(tight ?? px, { format: "NV12", codedWidth: w, codedHeight: h, timestamp: Math.round(t * 1e6), duration: Math.round(d * 1e6), colorSpace: { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false } });
  }
  return { send, next, get full() { return !free.length; }, get waiting() { return away.length; },
    free() { for (const s of away) { gl.deleteSync(s.fence); gl.deleteBuffer(s.buffer); } for (const b of free) gl.deleteBuffer(b); away.length = free.length = 0; copy?.dispose(); target.dispose(); quad.geometry.dispose(); quad.material.dispose(); px = tight = null; } };
}
