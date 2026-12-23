// Studio's lights. Umadle's models are drawn unlit (their shading's painted on), so three.js lights do
// nothing to them: these are worked in the models' own shaders instead, on top of what's there. Umas take them
// the way their own shading's painted: lit or not, with a hard edge between. A face counts as one round shape, so
// a nose or the patch her mouth's drawn on doesn't catch the light by itself. Props and the jukebox take them more
// softly, and a stage as pools of light.
import * as THREE from "three";

export const MAX_LIGHTS = 8;
// The lists are sent to a shader only when they've changed since it last had them: a stage has hundreds of materials
// but only a few shaders, and three.js would send them again for every one, every frame.
let version = 1, using = null;
export function watchShaders(gl) { const use = gl.useProgram; gl.useProgram = function (p) { using = p; return use.call(this, p); }; }
const list = size => { const sent = new WeakMap(); return { value: new Float32Array(MAX_LIGHTS * size), get needsUpdate() { if (using && sent.get(using) === version) return false; if (using) sent.set(using, version); return true; } }; };
export const lightUniforms = { stCount: { value: 0 }, stPos: list(4), stDir: list(4), stCol: list(4), stFor: list(2) };
// stPos: place, kind (0 point, 1 spot, 2 sun). stDir: way it points, cosine of the cone's edge. stCol: colour x strength, reach.
// stFor: (how far in from the edge full light starts, as a cosine; who it lights: 1 the cast, 2 the stage, 3 both)
const GLSL = `
uniform int stCount;
uniform vec4 stPos[${MAX_LIGHTS}], stDir[${MAX_LIGHTS}], stCol[${MAX_LIGHTS}];
uniform vec2 stFor[${MAX_LIGHTS}];
vec3 stLight(vec4 P, vec4 A, vec4 C, float edge, vec3 p, out vec3 way) { // (a stage's older GLSL can only index arrays in the loop itself)
  vec3 to = P.xyz - p;
  float d = length(to), fall = 1.0;
  way = d > 0.0 ? to / d : vec3(0.0, 1.0, 0.0);
  if (P.w > 1.5) way = -A.xyz;
  else {
    float k = clamp(1.0 - pow(d / C.w, 2.0), 0.0, 1.0);
    fall = k * k;
    if (P.w > 0.5) fall *= smoothstep(A.w, edge, dot(-way, A.xyz));
  }
  return C.rgb * fall;
}`;

// The cast's own brightness and tint (each uma has hers): multiplied in with the lights.
export const newAmbient = () => ({ value: new THREE.Color(1, 1, 1) });
const known = new WeakMap(); // material -> its ambient uniform holder
// cel: { centre: the middle of her head, round: how far this part's shaded as a ball round it (0 to 1) }, for an uma's.
export function lightMaterial(m, ambient, cel = null) {
  if (!m?.isMeshBasicMaterial || m.userData.blend === "multiply" || m.blending === THREE.MultiplyBlending || m.userData.jukeboxLamp) return;
  if (known.has(m)) { known.get(m).ambient = ambient; return; }
  const holder = { ambient };
  known.set(m, holder);
  const before = m.onBeforeCompile, own = Object.hasOwn(m, "customProgramCacheKey") ? m.customProgramCacheKey.bind(m) : () => before.toString();
  m.onBeforeCompile = function (shader, renderer) {
    before.call(this, shader, renderer);
    Object.assign(shader.uniforms, lightUniforms);
    Object.defineProperty(shader.uniforms, "stAmbient", { get: () => holder.ambient, enumerable: true, configurable: true });
    if (cel?.round) { // before she's posed, so it turns with her head
      shader.uniforms.stHead = { value: new THREE.Vector4(...cel.centre.toArray(), cel.round) };
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform vec4 stHead;")
        .replace("#include <skinnormal_vertex>", "vec3 stBall = (position - stHead.xyz) * vec3(1.0, 0.6, 1.0);\nobjectNormal = mix(objectNormal, stBall / max(length(stBall), 1e-5), stHead.w);\n#include <skinnormal_vertex>");
    }
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vStP, vStN;")
      .replace("#include <project_vertex>", `#include <project_vertex>
        vStP = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #if defined(USE_SKINNING) || defined(USE_ENVMAP)
          vStN = mat3(modelMatrix) * objectNormal;
        #else
          vStN = mat3(modelMatrix) * normal;
        #endif`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nvarying vec3 vStP, vStN; uniform vec3 stAmbient;${GLSL}`)
      .replace("#include <opaque_fragment>", `{
        vec3 stSum = vec3(0.0), stWay;
        float stLen = length(vStN);
        vec3 stN = stLen > 0.0 ? vStN / stLen : vec3(0.0, 1.0, 0.0);
        for (int i = 0; i < ${MAX_LIGHTS}; i++) {
          if (i >= stCount) break;
          if (mod(stFor[i].y, 2.0) < 0.5) continue;
          vec3 c = stLight(stPos[i], stDir[i], stCol[i], stFor[i].x, vStP, stWay);
          float stTo = dot(stN, stWay);
          ${cel ? "float stEdge = max(fwidth(stTo), 0.012); stSum += c * smoothstep(-stEdge, stEdge, stTo - 0.1);" : "stSum += c * smoothstep(-0.12, 0.42, stTo);"}
        }
        // Past full brightness, light mostly colours her: she only gets a little brighter, so the shading painted
        // on her isn't washed out.
        float stOwn = max(stAmbient.r, max(stAmbient.g, stAmbient.b)), stFull = max(stOwn, 1.0);
        vec3 stAll = stAmbient + stSum;
        float stTop = max(stAll.r, max(stAll.g, stAll.b));
        if (stTop > stFull) {
          float stTo = stFull + 0.4 * (1.0 - exp((stFull - stTop) / 0.9));
          stAll = mix(stAmbient + stSum * (stTo - stOwn) / (stTop - stOwn), stAll * stTo / stTop, 0.55);
        }
        vec3 stWas = outgoingLight * stAmbient;
        outgoingLight *= stAll;
        // Nor do the brightest parts turn white: they ease up to it with their colour kept.
        float stMax = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b)), stKnee = max(0.8, max(stWas.r, max(stWas.g, stWas.b)));
        if (stMax > stKnee) outgoingLight *= stKnee < 1.0 ? (stKnee + (1.0 - stKnee) * (1.0 - exp((stKnee - stMax) / (1.0 - stKnee)))) / stMax : stKnee / stMax;
      }
      #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => `${own()}|studio${cel ? cel.round ? "|ball" : "|cel" : ""}`;
  m.needsUpdate = true;
}
export function lightTree(root, ambient) {
  root.traverse(o => { for (const m of [o.material ?? []].flat()) lightMaterial(m, ambient); });
}
const FACE = /_m?chr\d+_\d+_(face|mouth|eye|mayu)/i, HAIR = /_m?chr\d+_\d+_hair/i;
export function lightUma(root, ambient) {
  const head = new THREE.Box3();
  root.traverse(o => { if (o.isSkinnedMesh && /_face/i.test(o.material.name)) { o.geometry.computeBoundingBox(); head.union(o.geometry.boundingBox); } });
  const centre = head.isEmpty() ? null : head.getCenter(new THREE.Vector3());
  root.traverse(o => { for (const m of [o.material ?? []].flat()) lightMaterial(m, ambient, { centre, round: centre && o.isSkinnedMesh ? FACE.test(m.name) ? 1 : HAIR.test(m.name) ? 0.5 : 0 : 0 }); });
}
// A stage's own shader (backdrop.js), which works in screen colours.
export function lightStage(root) {
  root.traverse(o => {
    const m = o.material;
    if (!m?.isRawShaderMaterial || m.userData.studioLit || !m.fragmentShader.includes("// Fog (CalcFog)")) return;
    m.userData.studioLit = true;
    Object.assign(m.uniforms, lightUniforms);
    m.fragmentShader = m.fragmentShader.replace("void main() {", `${GLSL}\nvoid main() {`).replace("// Fog (CalcFog)", `if (skyDistance == 0.0) for (int i = 0; i < ${MAX_LIGHTS}; i++) {
      if (i >= stCount) break;
      if (stFor[i].y < 1.5) continue;
      vec3 stWay;
      c.rgb += (d.rgb * 0.75 + 0.06) * stLight(stPos[i], stDir[i], stCol[i], stFor[i].x, vWorld, stWay) * 0.8;
    }
    // Fog`);
    m.needsUpdate = true;
  });
}
// states: [{ kind, position, target, color, intensity, range, angle, soft, onCast, onStage }]
const c = new THREE.Color(), a = new THREE.Vector3(), b = new THREE.Vector3();
export function setLights(states) {
  const u = lightUniforms;
  let n = 0;
  const put = (to, ...v) => { const at = n * v.length; for (let i = 0; i < v.length; i++) { const x = Math.fround(v[i]); if (to.value[at + i] !== x) { to.value[at + i] = x; changed = true; } } };
  let changed = false;
  for (const s of states) {
    if (n >= MAX_LIGHTS || s.intensity <= 0 || !(s.onCast || s.onStage)) continue;
    a.fromArray(s.position); b.fromArray(s.target).sub(a);
    if (b.lengthSq() < 1e-8) b.set(0, -1, 0);
    b.normalize();
    const edge = Math.cos(THREE.MathUtils.degToRad(s.angle)), inner = Math.cos(THREE.MathUtils.degToRad(s.angle * (1 - 0.95 * s.soft)));
    c.set(s.color).multiplyScalar(s.intensity);
    put(u.stPos, a.x, a.y, a.z, s.kind === "sun" ? 2 : s.kind === "spot" ? 1 : 0);
    put(u.stDir, b.x, b.y, b.z, edge);
    put(u.stCol, c.r, c.g, c.b, s.range);
    put(u.stFor, Math.max(inner, edge + 1e-3), (s.onCast ? 1 : 0) + (s.onStage ? 2 : 0));
    n++;
  }
  if (changed) version++;
  u.stCount.value = n;
}

// A spotlight's visible beam: a soft cone from the light to where it points.
const coneGeometry = new THREE.CylinderGeometry(0.02, 1, 1, 40, 1, true).translate(0, -0.5, 0).rotateX(-Math.PI / 2);
export function createBeam() {
  const mesh = new THREE.Mesh(coneGeometry, new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color() }, alpha: { value: 0 } },
    vertexShader: `varying float vAlong, vEdge;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vEdge = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz))); vAlong = uv.y; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 color; uniform float alpha; varying float vAlong, vEdge;
      void main() { gl_FragColor = vec4(color, alpha * pow(vEdge, 1.6) * pow(vAlong, 1.4));
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 12;
  mesh.raycast = () => {};
  return mesh;
}
