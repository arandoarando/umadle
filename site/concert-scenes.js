import * as THREE from "three";

const _white = new THREE.Color(1, 1, 1);

// Render only the performers and props from below the stage. Flipping the camera's
// local Y too keeps its basis right-handed, so front faces and skinning work normally.
function createReflection(surface) {
  const scene = new THREE.Scene(), flip = new THREE.Matrix4().makeScale(1, -1, 1);
  scene.matrixWorldAutoUpdate = false;
  // Match the main canvas's sRGB output & tone mapping so Three.js reuses the exact
  // same shader programs and never invalidates materialProperties (initMaterial) per frame.
  const target = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    stencilBuffer: false,
  });
  target.texture.colorSpace = THREE.SRGBColorSpace;
  target.isXRRenderTarget = true;
  const clear = new THREE.Color();
  const lastCamMat = new Float32Array(16);
  const lastProj = new Float32Array(4);
  const lastModels = [];
  let camera, blank = null; // the renderer the target was last cleared on
  let lastW = 0, lastH = 0, lastRenderer = null, lastQuality = -1, lastPropCount = -1, lastReflectAt = -Infinity;
  surface.u.reflection.value = target.texture;
  const hiddenOutlines = [];

  function targetSize(cam, quality) {
    const scale = [0, 0.5, 1, 2][quality] ?? 1;
    const aspect = cam.view?.enabled ? cam.view.width / cam.view.height : cam.aspect;
    const h = Math.max(1, Math.min(Math.round(320 * scale), Math.round(540 * scale / aspect)));
    return [Math.max(1, Math.round(h * aspect)), h];
  }

  function needsRender(renderer, cam, models, props, quality, isVideo, now) {
    if (!surface.mesh.visible || !models?.length || !quality) return false;
    if (isVideo || lastRenderer !== renderer || lastQuality !== quality) return true;
    const [w, h] = targetSize(cam, quality);
    if (w !== lastW || h !== lastH) return true;
    if (models.length !== lastModels.length) return true;
    for (let i = 0; i < models.length; i++) if (models[i] !== lastModels[i]) return true;
    const propCount = props?.visible ? (props.children?.length ?? 0) : 0;
    if (propCount !== lastPropCount) return true;
    // Always update immediately when camera orbits/pans or viewport shifts; small zoom punches
    // reproject accurately on the floor plane via reflViewProj between 30 Hz pose captures.
    const me = cam.matrixWorld.elements;
    for (let i = 0; i < 16; i++) if (Math.abs(me[i] - lastCamMat[i]) > 0.002) return true;
    const pe = cam.projectionMatrix.elements;
    if (Math.abs(pe[0] - lastProj[0]) > 0.02 || Math.abs(pe[5] - lastProj[1]) > 0.02 ||
        Math.abs(pe[8] - lastProj[2]) > 0.002 || Math.abs(pe[9] - lastProj[3]) > 0.002) return true;
    // Live .umac dances are authored at 30 fps; refresh blurred floor reflection at ~30 Hz.
    return (now - lastReflectAt) >= 0.032;
  }

  // quality (Settings > Display > Mirror reflections): 0 off (the sheen only), 1 low, 2 standard, 3 high.
  function reflect(renderer, cam, models, props, quality = 2, getParts = null, collectPropMeshes = null, isVideo = false, now = 0) {
    if (!surface.mesh.visible || !models?.length) return false;
    if (!quality) {
      surface.u.hasRefl.value = 0;
      if (blank === renderer) return false;
      if (lastW !== 1 || lastH !== 1) { target.setSize(1, 1); lastW = lastH = 1; }
      const prev = renderer.getRenderTarget(), alpha = renderer.getClearAlpha();
      renderer.getClearColor(clear);
      renderer.setRenderTarget(target);
      renderer.setClearColor(0, 0);
      renderer.clear(true, false, false);
      renderer.setClearColor(clear, alpha);
      renderer.setRenderTarget(prev);
      blank = renderer;
      lastQuality = 0;
      return false;
    }
    blank = null;
    surface.u.hasRefl.value = 1;
    if (!needsRender(renderer, cam, models, props, quality, isVideo, now)) return false;

    if (!camera || camera.type !== cam.type) {
      camera = cam.clone(false);
      camera.matrixAutoUpdate = false;
    }
    camera.matrix.copy(flip).multiply(cam.matrixWorld).multiply(flip);
    camera.updateMatrixWorld(true);
    camera.projectionMatrix.copy(cam.projectionMatrix);
    camera.projectionMatrix.elements[9] *= -1; // mirror the live viewport offset
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    // Floor plane sits at y=0, where flip*P == P, so cam's viewProj maps floor points to reflection UVs.
    surface.u.reflViewProj.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

    const [w, h] = targetSize(cam, quality);
    if (w !== lastW || h !== lastH) {
      target.setSize(w, h);
      lastW = w;
      lastH = h;
    }

    const prev = renderer.getRenderTarget(), auto = renderer.autoClear, alpha = renderer.getClearAlpha();
    const prevSort = renderer.sortObjects;
    renderer.getClearColor(clear);

    // Push only visible non-outline meshes directly (skipping ~180 bones/locators per dancer).
    // Face decals stay in for every lineup size: without them a group's reflections had no faces.
    const children = scene.children;
    children.length = 0;
    hiddenOutlines.length = 0;
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      const hulls = m.userData?.outlineHulls;
      if (hulls) {
        for (let j = 0; j < hulls.length; j++) {
          if (hulls[j].visible) { hulls[j].visible = false; hiddenOutlines.push(hulls[j]); }
        }
      }
      if (getParts) {
        const parts = getParts(m);
        const list = parts.mirror;
        for (let j = 0; j < list.length; j++) {
          const mesh = list[j];
          if (mesh.visible) children.push(mesh);
        }
      } else {
        children.push(m);
      }
    }
    const propCount = props?.visible ? (props.children?.length ?? 0) : 0;
    if (propCount) {
      if (collectPropMeshes) collectPropMeshes(props, children, hiddenOutlines);
      else children.push(props);
    }

    try {
      renderer.setRenderTarget(target);
      renderer.autoClear = true;
      renderer.sortObjects = true;
      renderer.setClearColor(0, 0);
      renderer.render(scene, camera);
    } finally {
      children.length = 0;
      for (let i = 0; i < hiddenOutlines.length; i++) hiddenOutlines[i].visible = true;
      hiddenOutlines.length = 0;
      renderer.sortObjects = prevSort;
      renderer.setClearColor(clear, alpha);
      renderer.setRenderTarget(prev);
      renderer.autoClear = auto;
    }

    lastRenderer = renderer;
    lastQuality = quality;
    lastPropCount = propCount;
    lastReflectAt = now;
    lastModels.length = models.length;
    for (let i = 0; i < models.length; i++) lastModels[i] = models[i];
    lastCamMat.set(cam.matrixWorld.elements);
    const pe = cam.projectionMatrix.elements;
    lastProj[0] = pe[0]; lastProj[1] = pe[5]; lastProj[2] = pe[8]; lastProj[3] = pe[9];
    return true;
  }

  return { reflect, needsRender, reset() { lastRenderer = null; lastModels.length = 0; lastReflectAt = -Infinity; } };
}

const mirrorVertex = `
uniform mat4 reflViewProj;
varying vec2 v;
varying vec4 clip;
void main(){
  v=uv;
  vec4 wp=modelMatrix*vec4(position,1.);
  gl_Position=projectionMatrix*viewMatrix*wp;
  clip=reflViewProj*wp;
}`;

const mirror = `
varying vec4 clip;
uniform sampler2D reflection;
uniform float strength,phase,rippleT,rippleAmp,glossShift,hasRefl;
uniform vec3 glossCol;
void main(){
  vec2 p=v-.5;
  float r=length(p);
  float fade=1.-smoothstep(.21,.51,r);
  if(fade<=.001) discard;
  float ripple=rippleAmp>.002 ? sin(98.*r-17.*rippleT)*exp(-sq((r-.23*rippleT)*10.))*rippleAmp : 0.;
  float d=p.x-.38*p.y-glossShift;
  float gloss=.11*exp(-sq(d*9.))+.19*exp(-sq(d*90.))+.09*abs(ripple);
  vec4 image=vec4(0.);
  if(hasRefl>.5){
    vec2 uv=clip.xy/clip.w*vec2(.5,-.5)+.5;
    uv.y+=.006*ripple+.0008*sin(uv.y*300.+phase);
    vec2 blur=vec2(.0005,.00175);
    image=.5*(texture2D(reflection,uv+blur)+texture2D(reflection,uv-blur));
    // Reflection target stores sRGB directly to share main-scene shader programs; linearize cheaply.
    image.rgb=image.rgb*(image.rgb*(image.rgb*.305306011+.682171111)+.012522878);
  }
  float opacity=.41*image.a+gloss;
  if(opacity<=.001) discard;
  vec3 color=(image.rgb*.41+gloss*glossCol)/opacity;
  gl_FragColor=vec4(color,strength*fade*opacity);
  #include <colorspace_fragment>
}`;

// Circular floor disc (radius 0.51) avoids shading the 21% empty corners outside fade=0.
function mirrorDisc() {
  const g = new THREE.CircleGeometry(0.51, 32);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) + 0.5, pos.getY(i) + 0.5);
  }
  uv.needsUpdate = true;
  return g;
}

export function createMirror(layer) {
  const floor = layer(
    "Mirror sheen",
    mirrorVertex,
    mirror,
    {
      reflection: null,
      reflViewProj: new THREE.Matrix4(),
      phase: 0,
      strength: 0,
      rippleT: 0,
      rippleAmp: 0,
      glossShift: 0,
      hasRefl: 1,
      glossCol: new THREE.Color(),
    },
    -7,
    false,
    0,
    mirrorDisc(),
  );
  floor.mesh.rotation.x = -Math.PI / 2;
  const refl = createReflection(floor);
  function pose(strength, phase, x, z, width, depth, colorA) {
    floor.mesh.visible = strength > 0;
    floor.u.strength.value = strength;
    if (strength <= 0) return;
    floor.u.phase.value = phase;
    const t = ((phase % 16) + 16) % 16;
    floor.u.rippleT.value = t;
    floor.u.rippleAmp.value = Math.exp(-t);
    const f8 = phase / 8 - Math.floor(phase / 8);
    floor.u.glossShift.value = 1.6 * (f8 - 0.5);
    if (colorA) {
      floor.u.glossCol.value.copy(colorA).lerp(_white, 0.62);
    }
    floor.mesh.position.set(x, 0.009, z);
    floor.mesh.scale.set(width * 2.4, depth * 3.8, 1);
  }
  return { pose, reflect: refl.reflect, needsRender: refl.needsRender, reset: refl.reset, isVisible: () => floor.mesh.visible };
}
