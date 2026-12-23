// The Picture object's look: a pass over the finished frame (grade, lens effects), then text and picture
// overlays, then cinema bars and the fade. The frame's copied off the canvas as it stands, so with
// everything at rest nothing's touched and the scene looks just as it does in Free mode.
import * as THREE from "three";
import { videoLook } from "./screens.js?v=fd3b17df";

const FRAG = `
precision highp float;
uniform sampler2D frame;
uniform vec2 px;
uniform float exposure, contrast, saturation, temperature, hue, glow, vignette, split, blur, grain, pixelate, seed, ratio;
varying vec2 vUv;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21) + seed); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec3 soft(vec2 uv, float lod) { // a few taps of a smaller copy, so the copy's squares don't show
  vec2 s = px * exp2(lod) * 0.75;
  return (textureLod(frame, uv, lod).rgb * 4.0
    + (textureLod(frame, uv + vec2(s.x, 0.0), lod).rgb + textureLod(frame, uv - vec2(s.x, 0.0), lod).rgb + textureLod(frame, uv + vec2(0.0, s.y), lod).rgb + textureLod(frame, uv - vec2(0.0, s.y), lod).rgb) * 2.0
    + textureLod(frame, uv + s, lod).rgb + textureLod(frame, uv - s, lod).rgb + textureLod(frame, uv + vec2(s.x, -s.y), lod).rgb + textureLod(frame, uv + vec2(-s.x, s.y), lod).rgb) / 16.0;
}
vec3 take(vec2 uv) { return blur > 0.0 ? soft(uv, blur) : textureLod(frame, uv, 0.0).rgb; }
void main() {
  vec2 uv = vUv;
  if (pixelate > 0.0) { vec2 n = vec2(ratio, 1.0) * mix(270.0, 24.0, pixelate); uv = (floor(uv * n) + 0.5) / n; }
  vec2 out2 = (uv - 0.5) * split * 0.03;
  vec3 c = split > 0.0 ? vec3(take(uv + out2).r, take(uv).g, take(uv - out2).b) : take(uv);
  if (glow > 0.0) {
    // What's brighter than the picture as a whole glows: in a pale scene that's next to nothing, or it'd wash out.
    float whole = dot(textureLod(frame, vec2(0.5), 20.0).rgb, vec3(0.299, 0.587, 0.114)), t = mix(0.42, 1.0, smoothstep(0.2, 0.8, whole));
    vec3 g = max(soft(uv, 3.0) - t, 0.0) + max(soft(uv, 4.5) - t * 0.92, 0.0) + max(soft(uv, 6.0) - t * 0.84, 0.0);
    c = 1.0 - (1.0 - clamp(c, 0.0, 1.0)) * (1.0 - clamp(g * glow, 0.0, 1.0));
  }
  c *= exp2(exposure);
  c = (c - 0.5) * contrast + 0.5;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, saturation);
  c *= vec3(1.0 + 0.18 * temperature, 1.0, 1.0 - 0.18 * temperature);
  if (hue != 0.0) {
    float s = sin(hue), k = cos(hue); vec3 w = vec3(0.57735);
    c = c * k + cross(w, c) * s + w * dot(w, c) * (1.0 - k);
  }
  c *= 1.0 - vignette * smoothstep(0.25, 0.95, length((vUv - 0.5) * vec2(mix(1.0, ratio, 0.35), 1.0) * 1.15));
  if (grain > 0.0) c += (hash(floor(vUv / px)) - 0.5) * grain * 0.28;
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export const FONTS = { display: '"UmadleDisplay", system-ui, sans-serif', sans: "system-ui, sans-serif", serif: "Georgia, 'Times New Roman', serif", round: "ui-rounded, 'Arial Rounded MT Bold', 'Comic Sans MS', sans-serif", mono: "'Courier New', monospace" };

export function createPost(renderer) {
  const scene = new THREE.Scene(), ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  const u = Object.fromEntries(["exposure", "contrast", "saturation", "temperature", "hue", "glow", "vignette", "split", "blur", "grain", "pixelate", "seed", "ratio"].map(k => [k, { value: 0 }]));
  Object.assign(u, { frame: { value: null }, px: { value: new THREE.Vector2() } });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: u, depthTest: false, depthWrite: false,
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }", fragmentShader: FRAG }));
  quad.frustumCulled = false;
  scene.add(quad);
  // Overlays and the bars: one quad each, placed in frame units (x -ratio..ratio, y -1..1).
  const over = new THREE.Scene(), plane = new THREE.PlaneGeometry(1, 1);
  const flat = () => new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: "#000", transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
  const barTop = flat(), barBottom = flat(), fade = flat();
  barTop.renderOrder = barBottom.renderOrder = 9000; fade.renderOrder = 9001;
  over.add(barTop, barBottom, fade);

  const frames = new Map(); // "WxH" -> the copied frame
  function frameFor(w, h) {
    const key = `${w}x${h}`;
    let t = frames.get(key);
    if (!t) {
      t = new THREE.FramebufferTexture(w, h);
      Object.assign(t, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
      frames.set(key, t);
      if (frames.size > 4) { const [k, old] = frames.entries().next().value; old.dispose(); frames.delete(k); }
    } else { frames.delete(key); frames.set(key, t); }
    return t;
  }
  const corner = new THREE.Vector2(0, 0);
  // look: the Picture object's values. w, h: the drawn size in pixels (from the canvas's bottom left).
  function grade(look, w, h, t) {
    const still = !look.exposure && look.contrast === 1 && look.saturation === 1 && !look.temperature && !look.hue && !look.glow && !look.vignette && !look.split && !look.blur && !look.grain && !look.pixelate;
    if (still) return;
    const frame = frameFor(w, h);
    renderer.copyFramebufferToTexture(frame, corner);
    if (look.glow || look.blur) { // three doesn't make the smaller copies glow and blur read from
      const gl = renderer.getContext();
      renderer.state.bindTexture(gl.TEXTURE_2D, renderer.properties.get(frame).__webglTexture);
      gl.generateMipmap(gl.TEXTURE_2D);
      renderer.state.unbindTexture();
    }
    for (const k of ["exposure", "contrast", "saturation", "temperature", "glow", "vignette", "split", "grain", "pixelate"]) u[k].value = look[k];
    u.hue.value = look.hue * Math.PI / 180;
    u.blur.value = look.blur * (Math.log2(Math.max(2, h)) - 3.5); // the same softness whatever the size
    u.seed.value = (Math.round(t * 24) % 97) / 97;
    u.ratio.value = w / h;
    u.px.value.set(1 / w, 1 / h);
    u.frame.value = frame;
    renderer.render(scene, ortho);
  }

  // --- Text and pictures ---
  const items = new Map(); // object id -> { mesh, key, w, h }
  function drawText(s) {
    const c = document.createElement("canvas"), g = c.getContext("2d"), size = 160, font = `${s.bold ? 700 : 500} ${size}px ${FONTS[s.font] ?? FONTS.sans}`;
    const lines = String(s.text || " ").split("\n").slice(0, 20), pad = size * (0.25 + s.strokeWidth);
    g.font = font;
    const widths = lines.map(x => g.measureText(x).width), wide = Math.max(...widths, 1), high = size * 1.16;
    c.width = Math.min(4096, Math.ceil(wide + pad * 2)); c.height = Math.min(4096, Math.ceil(high * lines.length + pad * 2));
    Object.assign(g, { font, textBaseline: "middle", lineJoin: "round" });
    lines.forEach((line, i) => {
      const x = s.align === "left" ? pad : s.align === "right" ? c.width - pad - widths[i] : (c.width - widths[i]) / 2, y = pad + high * (i + 0.5);
      if (s.stroke && s.strokeWidth > 0) { g.strokeStyle = s.stroke; g.lineWidth = size * s.strokeWidth * 2; g.strokeText(line, x, y); }
      g.fillStyle = s.color;
      g.fillText(line, x, y);
    });
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    return { map, w: c.width / size, h: c.height / size }; // in letter heights
  }
  // list: [{ id, type, order, visible, x, y, size, angle, opacity, ... text's look | texture }]
  function overlays(list, ratio) {
    const seen = new Set();
    for (const s of list) {
      seen.add(s.id);
      let it = items.get(s.id);
      if (!it) { it = { mesh: flat(), key: null, w: 1, h: 1 }; it.mesh.material.color.set("#fff"); items.set(s.id, it); over.add(it.mesh); }
      const { mesh } = it;
      if (s.type === "layer" && !it.film) { mesh.material.dispose(); it.film = mesh.material = videoLook({ transparent: true, depthTest: false, depthWrite: false }); mesh.onBeforeRender = r => { it.film.uniforms.linearOut.value = r.getRenderTarget() ? 1 : 0; }; }
      const m = mesh.material;
      if (s.type === "text") {
        const key = JSON.stringify([s.text, s.font, s.bold, s.align, s.color, s.stroke, s.strokeWidth, fontsReady]);
        if (key !== it.key) { m.map?.dispose(); const d = drawText(s); Object.assign(it, { key, w: d.w, h: d.h, own: true }); m.map = d.map; m.needsUpdate = true; }
      } else if (it.film) {
        const u = m.uniforms;
        Object.assign(it, { w: s.wide, h: 1 });
        u.map.value = s.texture; u.linear.value = s.linear; u.opacity.value = s.opacity;
        u.keyed.value = s.cut ? 1 : 0; u.range.value = s.cutRange; u.soft.value = s.cutSoft;
        if (s.cut) u.cut.value.setStyle(s.cut, THREE.LinearSRGBColorSpace); // (as it's written: the sums are done in screen colours)
      } else if (it.key !== s.texture?.uuid) {
        it.key = s.texture?.uuid;
        m.map = s.texture ?? null;
        m.needsUpdate = true;
        it.h = 1; it.w = s.texture?.userData.ratio ?? 1;
      }
      const k = s.size / 100 * 2;
      mesh.visible = s.visible && s.opacity > 0 && !!(it.film ? s.texture : m.map);
      mesh.scale.set(it.w * k, it.h * k, 1);
      const side = s.type !== "text" || s.align === "center" ? 0 : (s.align === "left" ? 0.5 : -0.5) * it.w * k, a = -s.angle * Math.PI / 180;
      mesh.position.set((s.x / 50 - 1) * ratio + side * Math.cos(a), 1 - s.y / 50 + side * Math.sin(a), -1);
      mesh.rotation.z = a;
      mesh.renderOrder = s.order;
      m.opacity = s.opacity;
    }
    for (const [id, it] of items) if (!seen.has(id)) { over.remove(it.mesh); if (it.own) it.mesh.material.map?.dispose(); it.mesh.material.dispose(); items.delete(id); }
  }
  let fontsReady = 0;
  document.fonts?.load?.('700 40px "UmadleDisplay"').then(() => { fontsReady++; api.onFonts?.(); }, () => {});
  function finish(look, ratio) {
    barTop.visible = barBottom.visible = look.bars > 0.001;
    for (const [bar, y] of [[barTop, 1 - look.bars], [barBottom, -1 + look.bars]]) { bar.scale.set(ratio * 2.01, look.bars * 2, 1); bar.position.set(0, y, -1); }
    fade.visible = look.fade > 0.001;
    fade.material.color.set(look.fadeColor);
    fade.material.opacity = look.fade;
    fade.scale.set(ratio * 2.01, 2.01, 1);
    fade.position.z = -1;
    if (!barTop.visible && !fade.visible && ![...items.values()].some(it => it.mesh.visible)) return;
    ortho.left = -ratio; ortho.right = ratio;
    ortho.updateProjectionMatrix();
    ortho.position.set(off[0] * ratio * 2, -off[1] * 2, 0);
    renderer.render(over, ortho);
  }
  // --- Transitions: the last picture of the scene before, going, over the one that's coming in ---
  let last = null;
  const J = { from: { value: null }, k: { value: 0 }, kind: { value: 0 }, ratio: { value: 1 } }, KINDS = { dissolve: 0, fade: 1, white: 2, wipe: 3, slide: 4, push: 5, circle: 6, zoom: 7 };
  const joinScene = new THREE.Scene(), joinQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: J, transparent: true, depthTest: false, depthWrite: false,
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `uniform sampler2D from; uniform float k, ratio; uniform int kind; varying vec2 vUv;
      void main() {
        float s = k * k * (3.0 - 2.0 * k); vec4 c = vec4(texture2D(from, vUv).rgb, 1.0);
        if (kind == 0) c.a = 1.0 - s;
        else if (kind == 1 || kind == 2) { vec3 ink = vec3(kind == 1 ? 0.0 : 1.0); c = k < 0.5 ? vec4(mix(c.rgb, ink, smoothstep(0.0, 0.5, k)), 1.0) : vec4(ink, 1.0 - smoothstep(0.5, 1.0, k)); }
        else if (kind == 3) c.a = smoothstep(s * 1.08 - 0.08, s * 1.08, vUv.x);
        else if (kind == 4) { vec2 p = vec2(vUv.x + s, vUv.y); c = vec4(texture2D(from, p).rgb * (1.0 - 0.25 * smoothstep(0.985, 1.0, p.x)), p.x <= 1.0 ? 1.0 : 0.0); }
        else if (kind == 5) { vec2 p = vec2(vUv.x, vUv.y - s); c = vec4(texture2D(from, p).rgb, p.y >= 0.0 ? 1.0 : 0.0); }
        else if (kind == 6) { float r = length((vUv - 0.5) * vec2(ratio, 1.0)), R = s * length(vec2(ratio, 1.0)) * 0.52; c.a = smoothstep(R - 0.006, R + 0.006, r); }
        else { vec2 p = (vUv - 0.5) / (1.0 + s * 1.2) + 0.5; c = vec4(texture2D(from, p).rgb, 1.0 - s); }
        gl_FragColor = c;
      }` }));
  joinQuad.frustumCulled = false;
  joinScene.add(joinQuad);
  function hold(w, h) { // keeps what's drawn now
    if (!last || last.image.width !== w || last.image.height !== h) { last?.dispose(); last = new THREE.FramebufferTexture(w, h); Object.assign(last, { generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping }); }
    renderer.copyFramebufferToTexture(last, corner);
  }
  function join(kind, k, ratio) {
    if (!last) return;
    J.from.value = last; J.k.value = k; J.kind.value = KINDS[kind] ?? 0; J.ratio.value = ratio;
    renderer.render(joinScene, ortho);
  }
  // Copies of the frame at sizes that aren't being drawn any more (an export's can be 8K).
  function free() { for (const t of frames.values()) t.dispose(); frames.clear(); last?.dispose(); last = J.from.value = u.frame.value = null; }
  // Part of a pixel to the right and down, as shares of the frame.
  let off = [0, 0];
  const nudge = (x, y) => { off = [x, y]; };
  const api = { nudge, grade, overlays, finish, hold, join, free, boundsOf: id => { const it = items.get(id); return it?.mesh.visible ? { x: it.mesh.position.x, y: it.mesh.position.y, w: it.mesh.scale.x, h: it.mesh.scale.y, a: it.mesh.rotation.z } : null; } };
  return api;
}
