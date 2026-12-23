import { createMirror } from "./concert-scenes.js?v=882a8933";
import * as THREE from "three";
import { MAX_UMAS } from "./duets.js?v=76c9c45e";

const unit = () => new THREE.PlaneGeometry(1, 1);
const screen = `varying vec2 v;
void main(){ v=uv; gl_Position=vec4(position.xy*2.,0.,1.); }`;
const behindBounds = `varying vec2 v;
uniform float backDepth;
uniform vec4 bounds;
void main(){
  v=mix(bounds.xy,bounds.zw,uv);
  gl_Position=vec4(v*2.-1.,backDepth,1.);
}`;
const world = `varying vec2 v;
void main(){ v=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`;
const common = `
varying vec2 v;
uniform vec3 a,b;
uniform float beat,pulse,energy,hit,aspect,build;
uniform vec2 origin;
float hash(float x){return fract(sin(mod(x,593.)*78.233)*4375.5453);}
float sat(float x){return clamp(x,0.,1.);}
float sq(float x){return x*x;}
`;

const tiles = `
uniform float strength,tileMode,tilePulse;
uniform vec2 count;
void main(){
  float fade=1.-smoothstep(.28,.52,max(abs(v.x-.5),abs(v.y-.5)));
  if(fade<=.001) discard;
  vec2 p=(v-.5)*count, cell=floor(p)+.5;
  float phase=tileMode<.5?cell.x+cell.y:tileMode<1.5?cell.x*.6+cell.y*.4:abs(cell.x)+abs(cell.y);
  float lit=.5+.5*cos(3.14159*(phase-beat));
  vec2 edge=abs(fract(p)-.5);
  float border=max(edge.x,edge.y);
  float cellMask=1.-smoothstep(.435,.49,border);
  if(cellMask<=.001) discard;
  vec3 c=mix(a,b,lit)+.25*smoothstep(.37,.48,border);
  gl_FragColor=vec4(c,strength*fade*(tilePulse+.58*lit)*cellMask);
  #include <colorspace_fragment>
}`;

// 54 instanced bar quads: each column's height, color and horizontal fade are computed
// once in the vertex shader, and geometry stops right above the floating cap cell.
const eqVertex = `
uniform vec3 a,b;
uniform float beat,pulse,energy,strength,beatFloor,beatBlend,eqGain;
varying float vy,vBars,vCapRow,vAlpha;
varying vec3 vCol;
float hash(float x){return fract(sin(mod(x,593.)*78.233)*4375.5453);}
void main(){
  float id=float(gl_InstanceID);
  float h=mix(hash(id*3.+beatFloor),hash(id*3.+beatFloor+1.),beatBlend);
  float bars=(.13+.45*h)*eqGain;
  float capRow=floor(bars*36.)+1.;
  float topY=min(1.,(capRow+1.05)/36.);
  float vx=(id+.09+.91*uv.x)/54.;
  vy=uv.y*topY;
  vBars=bars;
  vCapRow=capRow;
  vCol=mix(a,b,.5+.45*cos(id*.23+beat*.4));
  vAlpha=(1.-smoothstep(.35,.5,abs((id+.5)/54.-.5)))*strength;
  vec3 p=vec3(vx-.5,vy-.5,0.);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
}`;
const equalizer = `
varying float vy,vBars,vCapRow,vAlpha;
varying vec3 vCol;
void main(){
  float cy=vy*36.;
  float fill=(1.-smoothstep(vBars,vBars+.015,vy))*step(.15,fract(cy));
  float cap=step(abs(floor(cy)-vCapRow),.1);
  float alpha=(fill*.28+cap*.39)*vAlpha;
  if(alpha<=.001) discard;
  gl_FragColor=vec4(vCol+.3*cap,alpha);
  #include <colorspace_fragment>
}`;

const lasers = `
uniform float strength,laserFan,laserInvFan,laserSweep,laserGain;
void main(){
  vec2 p=vec2((v.x-.5)*2.,v.y);
  float edgeFade=1.-smoothstep(.78,1.,max(abs(p.x),p.y));
  if(edgeFade<=.001) discard;
  vec3 light=vec3(0.); float opacity=0.;
  for(int i=0;i<2;i++){
    float side=float(i)*2.-1.;
    vec2 d=p-vec2(side*.38,.035);
    float r=length(d);
    float glow=r<.25 ? exp(-r*32.) : 0.;
    float ray=0., core=0.;
    float angle=atan(d.x,d.y)+side*laserSweep;
    float n=angle*laserInvFan;
    if(abs(n)<=4.5){
      float dist=abs(fract(n+.5)-.5)*laserFan*r;
      if(dist<.075){
        float e520=exp(-dist*520.);
        ray=e520+.34*exp(-dist*96.);
        core=e520;
      }
    }
    float raw=ray+glow;
    if(raw>.001){
      float power=sat(raw*laserGain);
      vec3 col=mix(i==0?a:b,vec3(1.),.35*core+glow*.6);
      light=mix(light,col,sat(power/max(.001,power+opacity)+.3*power));
      opacity=sat(opacity+power);
    }
  }
  float alpha=opacity*edgeFade;
  if(alpha<=.002) discard;
  gl_FragColor=vec4(light,alpha);
  #include <colorspace_fragment>
}`;

// Only shade the lower strip of the screen. The wash also separates the
// silhouettes from bright stages without putting a hard line behind them.
const footlightVertex = `
varying vec2 v;
void main(){
  v=uv;
  gl_Position=vec4(uv.x*2.-1.,uv.y*.4-1.,0.,1.);
}`;
const footlight = `
uniform float strength;
void main(){
  float shade=.44*(1.-smoothstep(0.,1.,v.y));
  gl_FragColor=vec4(.005,.003,.018,shade*strength);
  #include <colorspace_fragment>
}`;

// Two tight quads per spectator in one InstancedMesh draw call:
// Quad 0 (part=0): tight body+arm box; Quad 1 (part=1): oriented glowstick ribbon.
// Eliminates ~80% empty-space overdraw and moves all per-spectator vectors into the vertex shader.
function spectatorGeometry() {
  const pos = new Float32Array([
    // Quad 0: body + arm
    -0.5, -0.5, 0,  0.5, -0.5, 0,  0.5, 0.5, 0,  -0.5, 0.5, 0,
    // Quad 1: glowstick OBB
    -0.5, -0.5, 0,  0.5, -0.5, 0,  0.5, 0.5, 0,  -0.5, 0.5, 0,
  ]);
  const uvs = new Float32Array([
    0, 0,  1, 0,  1, 1,  0, 1,
    0, 0,  1, 0,  1, 1,  0, 1,
  ]);
  const part = new Float32Array([0, 0, 0, 0, 1, 1, 1, 1]);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  g.setAttribute("part", new THREE.BufferAttribute(part, 1));
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  return g;
}

// Glowstick crowd sizes 1-5 as a share of the base crowd. Each row has a fixed run of instances,
// sized for the biggest crowd, so a crowd that grows keeps everyone in their row.
const CROWD_DENSITY = [0, 0.4, 0.7, 1, 1.4, 1.85];
const CROWD_BACK = Math.ceil(72 * CROWD_DENSITY[5]), CROWD_MID = Math.ceil(CROWD_BACK * 0.79);
const CROWD_MAX = CROWD_BACK + CROWD_MID + Math.ceil(CROWD_BACK * 0.56);
const CROWD_FADE = 1.1; // seconds for the crowd to rise into view when it switches on
const CROWD_GROW = 0.35; // time constant (s) of a crowd size change

const spectator = `
varying vec2 local,grip,head,vShoulder,vElbow,vStick;
varying vec3 ink;
varying float seed,bodySize,vPart,vStickLen,vRowAlpha,vRadius,vShine;
`;
const sticksVertex = `attribute float part;
` + spectator + `
uniform float beat,hit,aspect,liftEnergy,barPhase,rise;
uniform vec3 a,b,c3,c4,crowdN;
float randomId(float id){return fract(sin(id*52.87+1.7)*371.87);}
vec3 colour(float k){
  float hue=mod(k,4.);
  return hue<1.?a:hue<2.?b:hue<3.?c3:c4;
}
vec3 moveCrowd(float mode,float t,float x,float zone,float sd,float rw){
  float bow=sin((t+.035*zone)*3.14159);
  float u=fract(t-(mode>2.5?x*1.5:0.));
  float jump=4.*u*(1.-u);
  float wave=sin((t-x*1.65)*3.14159);
  float sway=sin((t*.5+.11*sd+.05*rw)*3.14159);
  float tilt=mode<.5?.73*sway:mode<1.5?.16*sway:mode<2.5?.28*bow:.68*wave;
  return vec3(tilt,bow*(mode>.5&&mode<1.5?1.18:.32),jump*(mode>1.5?.03:.009));
}
void main(){
  float id=float(gl_InstanceID);
  seed=randomId(id);
  float back=${CROWD_BACK}., middle=${CROWD_MID}.;
  float row=id<back?0.:id<back+middle?1.:2.;
  float n=row<.5?crowdN.x:row<1.5?crowdN.y:crowdN.z;
  float slot=row<.5?id:row<1.5?id-back:id-back-middle;
  // n eases between whole counts as the crowd grows: whoever's slot it passes rises into view.
  float enter=clamp(n-slot,0.,1.);
  if(enter<=0.){gl_Position=vec4(0.,0.,2.,1.);return;}
  // Slots fill from the middle out (0, -1, 1, -2, ...), so newcomers join at both edges while the
  // rest close up, instead of everyone jumping to a new spot.
  float p=mod(slot,2.)<.5?slot*.5:-(slot+1.)*.5;
  float x=(p+.5*n+.5+.5*(seed-.5))/n;
  float zone=floor(x*8.);
  float t=beat-.05*row-.12*seed;
  float bar=barPhase-.10*seed-.035*row;
  float mode=mod(floor(bar/4.),4.);
  vec3 prev=moveCrowd(mod(mode+3.,4.),t,x,zone,seed,row);
  vec3 now=moveCrowd(mode,t,x,zone,seed,row);
  vec3 motion=mix(prev,now,smoothstep(0.,.90,mod(bar,4.)));
  float lift=motion.z*(.50+.74*liftEnergy)+.009*hit;
  float tilt=motion.x+.24*(seed-.5)+.19*hit*sin(6.283*t+seed);
  float pitch=motion.y+.23;
  float perspective=1.+.17*sin(pitch);
  float h=(.066+.023*seed+.005*row)*perspective*(.24+.76*cos(pitch));
  bodySize=.78+.235*row+.22*(seed-.5);
  float hand=randomId(id+78.)>.5?1.:-1.;
  head=vec2(.005*sin(t*1.57+x*7.),.056-.016*row+.016*(seed-.5)+lift*.70);
  grip=head+vec2(hand*.020*bodySize-.016*sin(tilt),.015+.009*seed+lift*.30-.012*sin(pitch));
  vec2 tip=grip+vec2(-sin(tilt),cos(tilt))*h;
  vShoulder=head+vec2(hand*.018,-.027)*bodySize;
  vElbow=mix(vShoulder,grip,.43)+vec2(hand*.009,-.001)*bodySize;
  float hue=floor(t)+zone+row+floor(seed*3.);
  ink=mix(colour(hue-1.),colour(hue),smoothstep(0.,.30,fract(t)));
  vShine=(.74+.26*pow(.5+.5*cos(6.283*t),4.))*(.76+.11*row);
  vRowAlpha=.38+.20*row;
  vRadius=.0023+.00042*row;
  vPart=part;
  if(part<.5){
    vec2 low=min(head-vec2(.036*bodySize,.13),min(vShoulder,min(vElbow,grip))-.008*bodySize);
    low.y=0.;
    vec2 high=max(head+vec2(.036,.026)*bodySize,max(vShoulder,max(vElbow,grip))+.008*bodySize);
    local=mix(low,high,uv);
    vStick=vec2(0.);
    vStickLen=0.;
  } else {
    vec2 start=mix(grip,tip,.145);
    vec2 axis=tip-start;
    float sLen=max(length(axis),.0001);
    vec2 dir=axis/sLen, perp=vec2(-dir.y,dir.x);
    float along=mix(-.0165,sLen+.0165,uv.y);
    float across=(uv.x*2.-1.)*.0165;
    local=start+dir*along+perp*across;
    vStick=vec2(along,across);
    vStickLen=sLen;
  }
  vec2 at=vec2(x,0.)+local/vec2(aspect,1.);
  at.y-=.2*max(rise,1.-smoothstep(0.,1.,enter)); // below the frame until they stand up
  gl_Position=vec4(at*2.-1.,0.,1.);
}`;
const sticks = spectator + `
uniform float strength,invH,coreBoost;
float segment(vec2 p,vec2 start,vec2 end){
  vec2 axis=end-start;
  return length(p-start-axis*sat(dot(p-start,axis)/max(dot(axis,axis),.000001)));
}
void main(){
  if(vPart>.5){
    float dx=max(0.,max(-vStick.x,vStick.x-vStickLen));
    float d=length(vec2(dx,vStick.y));
    if(d>.016) discard;
    float aa=max(.00065,invH*.75);
    float core=1.-smoothstep(vRadius-aa,vRadius+aa,d);
    float glow=.64*exp(-d*235.)*(1.-smoothstep(.010,.016,d));
    float light=sat(core+glow)*vShine;
    if(light<=.003) discard;
    vec3 c=mix(ink,vec3(1.),core*coreBoost);
    gl_FragColor=vec4(c,light*strength);
  } else {
    vec2 p=(local-head)/bodySize;
    float hair=.012+.002*seed;
    float crown=length(vec2(p.x*(1.+.14*smoothstep(0.,.014,-p.y)),p.y*.85))-hair;
    float neck=segment(p,vec2(0.,-.008),vec2(0.,-.023))-.0066;
    float shoulders=length(vec2(p.x,max(0.,p.y+.042)*1.46))-.032;
    float body=min(crown,min(neck,shoulders));
    if(seed>.76) body=min(body,length(p-vec2(-.006,.014))-.0058);
    else if(seed<.26) body=min(body,length(vec2(p.x,max(0.,abs(p.y+.008)-.012)))-.0127);
    float arm=min(segment(local,vShoulder,vElbow)-.0056*bodySize,
                  segment(local,vElbow,grip)-.0039*bodySize);
    arm=min(arm,length(local-grip)-.0053*bodySize);
    float edge=min(body*bodySize,arm);
    float aa=max(.0008,invH*.85);
    float person=(1.-smoothstep(-aa,aa,edge))*vRowAlpha;
    if(person<=.003) discard;
    gl_FragColor=vec4(.003,.002,.012,person*strength);
  }
  #include <colorspace_fragment>
}`;

// Shockwave ring: only shades pixels inside the moving outward wave band.
// Copies the framebuffer ONLY when shock > 0.002 (never for impact alone).
const shockVertex = `
uniform vec2 origin;
uniform float aspect,innerR,outerR;
varying vec2 v;
void main(){
  // position.xy lies on unit circle rings: radius 0.5 -> innerR, radius 1.0 -> outerR
  float r=length(position.xy);
  vec2 dir=r>0. ? position.xy/r : vec2(0.);
  float rad=mix(innerR,outerR,clamp((r-.5)*2.,0.,1.));
  vec2 ndcPos=origin*2.-1.+vec2(dir.x/aspect,dir.y)*rad*2.;
  v=ndcPos*.5+.5;
  gl_Position=vec4(ndcPos,0.,1.);
}`;
const shockFrag = `
uniform float shock,travel;
uniform sampler2D frame;
void main(){
  vec2 delta=v-origin;
  vec2 p=delta*vec2(aspect,1.);
  float r=length(p);
  float wave=(r-.86*travel)/.066;
  float bend=shock*wave*exp(-sq(wave))*.032;
  if(abs(bend)<.00015) discard;
  vec3 rgb=texture2D(frame,clamp(v+delta/max(r,.01)*bend,0.,1.)).rgb;
  gl_FragColor=vec4(rgb,1.);
}`;

// Anime Impact Frames: pure alpha-blended overlay (ZERO framebuffer copy!).
// Reads precomputed 4x-MSAA 8-tap circular rim from contours.a ONLY inside the dancers' screen
// bounds (zero texture fetches across ~75% of the screen, 2 fetches inside bounds instead of 9).
const impactFrag = `
uniform float impact;
uniform vec3 accentA,accentB;
uniform vec4 bounds;
uniform sampler2D mask,contours;
void main(){
  float body=0., rim=0.;
  if(v.x>=bounds.x && v.x<=bounds.z && v.y>=bounds.y && v.y<=bounds.w){
    body=texture2D(mask,v).r;
    if(body>.995) discard;
    rim=texture2D(contours,v).a;
  }
  vec2 p=(v-origin)*vec2(aspect,1.);
  float r=length(p);
  float angle=atan(p.y,p.x)*21.;
  float lines=smoothstep(.32,.62,r+hash(floor(angle))*.14)*pow(abs(sin(angle*2.)),9.);
  float alpha=impact*(.32*lines+.5*rim)*(1.-body);
  if(alpha<=.002) discard;
  vec3 accent=mix(accentA,accentB,v.x);
  gl_FragColor=vec4(accent,alpha);
}`;

// Precomputed contour/rim pass at mask resolution into RGBA channels of contourRT:
// mode=0 writes smooth circular Dance Afterimages contour into R/G/B; mode=1 writes smooth 8-tap Impact rim into A.
const contourFrag = `
varying vec2 v;
uniform sampler2D raw;
uniform float aspect,mode;
void main(){
  if(mode>.5){
    vec2 d=vec2(.0042/aspect,.0042);
    vec2 x=vec2(d.x,0.), y=vec2(0.,d.y), g=d*.707107;
    float halo=(
      texture2D(raw,v+x).r+texture2D(raw,v-x).r+
      texture2D(raw,v+y).r+texture2D(raw,v-y).r+
      texture2D(raw,v+g).r+texture2D(raw,v-g).r+
      texture2D(raw,v+vec2(g.x,-g.y)).r+texture2D(raw,v+vec2(-g.x,g.y)).r
    )*.125;
    float rim=smoothstep(.04,.55,halo);
    gl_FragColor=vec4(0.,0.,0.,rim);
  } else {
    vec2 d=vec2(.0040/aspect,.0040);
    vec2 x=vec2(d.x,0.), y=vec2(0.,d.y), g=d*.707107;
    float center=texture2D(raw,v).r;
    float ring=(
      texture2D(raw,v+x).r+texture2D(raw,v-x).r+
      texture2D(raw,v+y).r+texture2D(raw,v-y).r+
      texture2D(raw,v+g).r+texture2D(raw,v-g).r+
      texture2D(raw,v+vec2(g.x,-g.y)).r+texture2D(raw,v+vec2(-g.x,g.y)).r
    );
    float blur=(center*2.+ring)*.1;
    // 4*blur*(1-blur) peaks smoothly at 1.0 along the silhouette edge with zero zipper crease.
    float edge=4.*blur*(1.-blur);
    float c=.093*blur+.42*edge;
    gl_FragColor=vec4(c,c,c,1.);
  }
}`;

// Full-res main pass for Dance Afterimages: 1 texture fetch + 1 dot product (down from 27 taps!),
// bounded to the dancers' screen-space box.
const afterimages = `
uniform sampler2D contours;
uniform vec3 weights,ghostColor;
uniform float echo;
void main(){
  float trace=dot(texture2D(contours,v).rgb,weights);
  if(trace<=.004) discard;
  gl_FragColor=vec4(ghostColor,echo*min(.40,trace));
  #include <colorspace_fragment>
}`;

const _noop = () => {};
const _origSkelUpdate = THREE.Skeleton.prototype.update;
const FACE_DECAL_RE = /_(mayu|cheek|mouth|eye|tear|blush)/i;

// Cache each dancer's direct mesh lists and unique skeletons once so Mirror and Mask passes
// skip ~180 bone/locator nodes per dancer, outline hulls, and (in masks/crowds) tiny face decals.
const dancerPartsCache = new WeakMap();
function getDancerParts(root) {
  let cached = dancerPartsCache.get(root);
  if (cached) return cached;
  const solid = [], mirror = [], skelSet = new Set();
  root.traverse(o => {
    if (!o.isMesh || o.userData?.outline) return;
    mirror.push(o);
    if (o.isSkinnedMesh && o.skeleton) skelSet.add(o.skeleton);
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    const isDecal = o.isSkinnedMesh && (
      mat?.userData?.faceLocator ||
      mat?.userData?.blend === "multiply" ||
      FACE_DECAL_RE.test(mat?.name || "") ||
      o.name.startsWith("DizzySwirl")
    );
    if (!isDecal) solid.push(o);
  });
  cached = { solid, mirror, skeletons: [...skelSet] };
  dancerPartsCache.set(root, cached);
  return cached;
}

function collectVisibleMeshes(node, out, hiddenOutlines) {
  if (!node.visible) return;
  if (node.userData?.outline) {
    hiddenOutlines.push(node);
    node.visible = false;
    return;
  }
  if (node.isMesh) {
    out.push(node);
    // Also hide any outline children attached to this mesh.
    const ch = node.children;
    for (let i = 0; i < ch.length; i++) {
      if (ch[i].userData?.outline && ch[i].visible) {
        ch[i].visible = false;
        hiddenOutlines.push(ch[i]);
      }
    }
    return;
  }
  const ch = node.children;
  for (let i = 0; i < ch.length; i++) collectVisibleMeshes(ch[i], out, hiddenOutlines);
}

// Fast single-sample R8 mask + precomputed 3-channel RGB contour history buffer.
// Cuts VRAM ~65x (73 MB -> 1.1 MB), draws ~4x, tris ~2.2x, and fullscreen contour taps 27x -> 1x.
function createMasks() {
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  scene.background = new THREE.Color(0);
  // Minimal silhouette override material (FrontSide backface culling, zero UV/fog/colorspace overhead).
  scene.overrideMaterial = new THREE.ShaderMaterial({
    side: THREE.FrontSide,
    depthTest: false,
    depthWrite: false,
    vertexShader: `
      #include <common>
      #include <skinning_pars_vertex>
      void main() {
        #include <begin_vertex>
        #include <skinbase_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
      }`,
    fragmentShader: `void main(){ gl_FragColor=vec4(1.); }`,
  });

  const rawMask = new THREE.WebGLRenderTarget(1, 1, {
    format: THREE.RedFormat,
    type: THREE.UnsignedByteType,
    samples: 4,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const contourRT = new THREE.WebGLRenderTarget(1, 1, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });

  const contourScene = new THREE.Scene();
  const contourCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const contourMat = new THREE.ShaderMaterial({
    uniforms: { raw: { value: rawMask.texture }, aspect: { value: 1 }, mode: { value: 0 } },
    vertexShader: screen,
    fragmentShader: contourFrag,
    depthTest: false,
    depthWrite: false,
  });
  contourScene.add(new THREE.Mesh(unit(), contourMat));

  let lastBeat, lastDancers = [], lastHeldLen = 0, lastRenderer, saved = 0, head = 0, nextSlot = 0;
  let lastW = 0, lastH = 0, needsContourClear = true, lastRawAt = -Infinity;
  const lastCamMat = new Float32Array(16);
  const hiddenOutlines = [];
  const wArr = [0, 0, 0];

  function camMoved(cam) {
    const me = cam.matrixWorld.elements;
    for (let i = 0; i < 16; i++) if (Math.abs(me[i] - lastCamMat[i]) > 0.002) return true;
    return false;
  }

  function willRender(renderer, cam, dancers, held, beat, echo, current, aspect, isVideo, now) {
    const h = Math.max(1, Math.min(480, Math.round(768 / aspect)));
    const w = Math.max(1, Math.round(h * aspect));
    const changed = lastRenderer !== renderer || dancers.length !== lastDancers.length || held.length !== lastHeldLen ||
      lastW !== w || lastH !== h || dancers.some((obj, i) => obj !== lastDancers[i]);
    const resetEcho = changed || beat < lastBeat || beat > lastBeat + 1;
    const snap = echo > 0 && (resetEcho || lastBeat !== beat);
    const needCurrent = current && (isVideo || changed || snap || camMoved(cam) || (now - lastRawAt) >= 0.032);
    return snap || needCurrent;
  }

  function capture(renderer, cam, dancers, held, beat, echo, current, uniforms, weights, between, aspect, isVideo, now) {
    const h = Math.max(1, Math.min(480, Math.round(768 / aspect)));
    const w = Math.max(1, Math.round(h * aspect));
    const changed = dancers.length !== lastDancers.length || held.length !== lastHeldLen ||
      dancers.some((obj, i) => obj !== lastDancers[i]);
    if (lastRenderer !== renderer || changed || beat < lastBeat || beat > lastBeat + 1 || lastW !== w || lastH !== h) {
      if (lastW !== w || lastH !== h) {
        rawMask.setSize(w, h);
        contourRT.setSize(w, h);
        lastW = w;
        lastH = h;
      }
      lastBeat = undefined;
      saved = 0;
      head = 0;
      nextSlot = 0;
      needsContourClear = true;
      lastRawAt = -Infinity;
    }
    lastRenderer = renderer;
    lastDancers.length = dancers.length;
    for (let i = 0; i < dancers.length; i++) lastDancers[i] = dancers[i];
    lastHeldLen = held.length;

    if (!echo) {
      if (saved > 0) needsContourClear = true;
      saved = 0;
      lastBeat = undefined;
    }
    const snap = echo > 0 && lastBeat !== beat;
    const needCurrent = current && (isVideo || snap || camMoved(cam) || (now - lastRawAt) >= 0.032);

    if (snap || needCurrent) {
      const prev = renderer.getRenderTarget(), clear = renderer.autoClear, prevSort = renderer.sortObjects;
      const children = scene.children;
      children.length = 0;
      hiddenOutlines.length = 0;
      for (let i = 0; i < dancers.length; i++) {
        const d = dancers[i];
        const hulls = d.userData?.outlineHulls;
        if (hulls) {
          for (let j = 0; j < hulls.length; j++) {
            if (hulls[j].visible) { hulls[j].visible = false; hiddenOutlines.push(hulls[j]); }
          }
        }
        const solid = getDancerParts(d).solid;
        for (let j = 0; j < solid.length; j++) {
          if (solid[j].visible) children.push(solid[j]);
        }
      }
      for (let i = 0; i < held.length; i++) collectVisibleMeshes(held[i], children, hiddenOutlines);

      const gl = renderer.getContext();
      try {
        renderer.autoClear = true;
        renderer.sortObjects = false;
        renderer.setRenderTarget(rawMask);
        renderer.render(scene, cam);
        lastRawAt = now;
        lastCamMat.set(cam.matrixWorld.elements);

        if (snap || needCurrent) {
          renderer.setRenderTarget(contourRT);
          if (needsContourClear) {
            gl.colorMask(true, true, true, true);
            renderer.clear(true, false, false);
            needsContourClear = false;
          }
          contourMat.uniforms.aspect.value = aspect;
          renderer.autoClear = false;
          if (snap) {
            contourMat.uniforms.mode.value = 0;
            gl.colorMask(nextSlot === 0, nextSlot === 1, nextSlot === 2, false);
            renderer.render(contourScene, contourCam);
            head = nextSlot;
            nextSlot = (nextSlot + 1) % 3;
            lastBeat = beat;
            saved = Math.min(3, saved + 1);
          }
          if (needCurrent) {
            contourMat.uniforms.mode.value = 1;
            gl.colorMask(false, false, false, true);
            renderer.render(contourScene, contourCam);
          }
          gl.colorMask(true, true, true, true);
        }
      } finally {
        gl.colorMask(true, true, true, true);
        children.length = 0;
        for (let i = 0; i < hiddenOutlines.length; i++) hiddenOutlines[i].visible = true;
        hiddenOutlines.length = 0;
        renderer.sortObjects = prevSort;
        renderer.setRenderTarget(prev);
        renderer.autoClear = clear;
      }
      uniforms.mask.value = rawMask.texture;
    }

    uniforms.contours.value = contourRT.texture;
    wArr[0] = wArr[1] = wArr[2] = 0;
    if (saved >= 1) wArr[head] = between;
    if (saved >= 2) wArr[(head + 2) % 3] = 1 - 0.54 * between;
    if (saved >= 3) wArr[(head + 1) % 3] = 0.46 * (1 - between);
    weights.set(wArr[0], wArr[1], wArr[2]);
  }

  return {
    capture,
    willRender,
    reset() { lastDancers.length = 0; lastHeldLen = 0; lastBeat = undefined; saved = 0; needsContourClear = true; lastRawAt = -Infinity; },
  };
}

// One tapered strip per wrist/ankle. Uses a zero-allocation ring buffer and reads
// already-updated bone world matrices directly (no per-bone ancestor matrix walks).
function createTrails(group) {
  const steps = 46, indices = [], eye = new THREE.Vector3();
  const vertices = steps * 8 * MAX_UMAS;
  const g = new THREE.BufferGeometry();
  const posArr = new Float32Array(vertices * 3);
  const colArr = new Float32Array(vertices * 4);
  const xyz = new THREE.BufferAttribute(posArr, 3).setUsage(THREE.DynamicDrawUsage);
  const rgba = new THREE.BufferAttribute(colArr, 4).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute("position", xyz);
  g.setAttribute("color", rgba);
  for (let j = 0; j < 4 * MAX_UMAS; j++) for (let i = 1; i < steps; i++) {
    const n = 2 * (j * steps + i);
    indices.push(n - 2, n - 1, n, n, n - 1, n + 1);
  }
  g.setIndex(indices);
  const side = new THREE.BufferAttribute(new Float32Array(vertices), 1);
  for (let i = 0; i < side.count; i++) side.setX(i, i % 2 ? 1 : -1);
  g.setAttribute("across", side);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    transparent: true, side: THREE.DoubleSide, depthWrite: false, forceSinglePass: true,
    vertexShader: `attribute float across; attribute vec4 color;
      varying float lane; varying vec4 tint;
      void main(){ lane=across; tint=color; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying float lane; varying vec4 tint;
      void main(){
        if(tint.a<=.003) discard;
        float r=abs(lane);
        float core=1.-smoothstep(.04,.25,r);
        float alpha=.79*(1.-smoothstep(.25,.97,r))+.21*core;
        gl_FragColor=vec4(mix(tint.rgb,vec3(1.),core*.87),alpha*tint.a);
        #include <colorspace_fragment>
      }`,
  }));
  mesh.frustumCulled = false;
  mesh.name = "Light trails";
  mesh.renderOrder = 8;
  group.add(mesh);

  let tracks = new WeakMap();
  function sample(root, b, strength, scale, colors, time, offset) {
    let tr = tracks.get(root);
    if (!tr) {
      const bones = ["Hand_Attach_L", "Hand_Attach_R", "Ankle_L", "Ankle_R"].map(k => root.getObjectByName(k));
      tr = { bones, pts: new Float32Array(steps * 12), times: new Float64Array(steps), head: 0, len: 0 };
      tracks.set(root, tr);
    }
    const { bones, pts, times } = tr;
    if (tr.len > 0) {
      const latestT = times[tr.head];
      if (time < latestT || time - latestT > 0.18) tr.len = 0;
    }
    let writeSlot;
    if (tr.len > 1 && time - times[(tr.head + 1) % steps] < 0.014) {
      writeSlot = tr.head; // overwrite newest sample when sub-14ms apart
    } else {
      writeSlot = (tr.head - 1 + steps) % steps;
      tr.head = writeSlot;
      if (tr.len < steps) tr.len++;
    }
    times[writeSlot] = time;
    const base = writeSlot * 12;
    for (let j = 0; j < 4; j++) {
      const bone = bones[j];
      if (bone) {
        const e = bone.matrixWorld.elements;
        pts[base + j * 3] = e[12];
        pts[base + j * 3 + 1] = e[13];
        pts[base + j * 3 + 2] = e[14];
      }
    }

    const lifetime = THREE.MathUtils.clamp(b.period * 1.18, 0.46, 0.65);
    const invLife = 1 / lifetime;
    const ex = eye.x, ey = eye.y, ez = eye.z;
    const len = tr.len, head = tr.head;

    for (let j = 0; j < 4; j++) {
      if (!bones[j]) {
        const start = offset + 2 * j * steps;
        colArr.fill(0, start * 4, (start + 2 * steps) * 4);
        continue;
      }
      const col = colors[(j + b.bar) & 1];
      const cr = col.r, cg = col.g, cb = col.b;
      const wBase = scale * (j < 2 ? 0.044 : 0.032);
      const j3 = j * 3;
      const stripOff = offset + 2 * j * steps;
      for (let i = 0; i < steps; i++) {
        const idx = i < len ? (head + i) % steps : (head + len - 1) % steps;
        const fade = Math.max(0, 1 - (time - times[idx]) * invLife);
        const pOff = idx * 12 + j3;
        const px = pts[pOff], py = pts[pOff + 1], pz = pts[pOff + 2];
        const v0 = stripOff + 2 * i;
        const p3 = v0 * 3, c4 = v0 * 4;
        if (fade <= 0 || i >= len) {
          posArr[p3] = posArr[p3 + 3] = px;
          posArr[p3 + 1] = posArr[p3 + 4] = py;
          posArr[p3 + 2] = posArr[p3 + 5] = pz;
          colArr[c4 + 3] = colArr[c4 + 7] = 0;
          continue;
        }
        const prevIdx = i > 0 ? (head + Math.min(i - 1, len - 1)) % steps : idx;
        const nextIdx = (head + Math.min(i + 1, len - 1)) % steps;
        const aOff = prevIdx * 12 + j3, bOff = nextIdx * 12 + j3;
        const dx = pts[aOff] - pts[bOff];
        const dy = pts[aOff + 1] - pts[bOff + 1];
        const dz = pts[aOff + 2] - pts[bOff + 2];
        // cross(d, eye)
        let ax = dy * ez - dz * ey;
        let ay = dz * ex - dx * ez;
        let az = dx * ey - dy * ex;
        const sq = ax * ax + ay * ay + az * az;
        const sf = Math.sqrt(fade);
        if (sq > 1e-12) {
          const mul = (wBase * sf) / Math.sqrt(sq);
          ax *= mul; ay *= mul; az *= mul;
        } else {
          ax = ay = az = 0;
        }
        posArr[p3] = px - ax; posArr[p3 + 1] = py - ay; posArr[p3 + 2] = pz - az;
        posArr[p3 + 3] = px + ax; posArr[p3 + 4] = py + ay; posArr[p3 + 5] = pz + az;
        const al = sf * strength;
        colArr[c4] = cr; colArr[c4 + 1] = cg; colArr[c4 + 2] = cb; colArr[c4 + 3] = al;
        colArr[c4 + 4] = cr; colArr[c4 + 5] = cg; colArr[c4 + 6] = cb; colArr[c4 + 7] = al;
      }
    }
  }

  return (models, b, cam, strength, colors, time) => {
    const count = Math.min(models?.length ?? 0, MAX_UMAS);
    if (!count || !strength) {
      if (mesh.visible) tracks = new WeakMap();
      mesh.visible = false;
      return false;
    }
    mesh.visible = true;
    cam.getWorldDirection(eye);
    for (let i = 0; i < count; i++) {
      models[i].updateMatrixWorld();
      sample(models[i], b, strength, dancerHeight(models[i]), colors, time, i * steps * 8);
    }
    g.setDrawRange(0, count * 4 * (steps - 1) * 6);
    const verts = count * steps * 8;
    xyz.clearUpdateRanges(); xyz.addUpdateRange(0, verts * 3); xyz.needsUpdate = true;
    rgba.clearUpdateRanges(); rgba.addUpdateRange(0, verts * 4); rgba.needsUpdate = true;
    return true;
  };
}

function dancerHeight(model) {
  return (model.userData.isTall ? 1.65 : 1.12) * model.scale.y * model.children[0].scale.y;
}

const screenAspect = cam => cam.view?.enabled ? cam.view.width / cam.view.height : cam.aspect;
const colors = [new THREE.Color("#ff37a7"), new THREE.Color("#09dcff")];
// The glowsticks' other two hues (linear) and the impact frames' pastel pair (written as sRGB),
// when no colour's picked.
const STICK_HUES = [new THREE.Color(0.74, 0.21, 1), new THREE.Color(1, 0.52, 0.075)];
const IMPACT_HUES = [new THREE.Color(1, 0.65, 0.79), new THREE.Color(0.45, 0.93, 1)];
const uniforms = values => Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]));

export function createConcertRig(parent, heldProps, propGroup) {
  const group = new THREE.Group();
  group.name = "Concert lab";
  parent.add(group);
  const shared = uniforms({
    a: new THREE.Color(), b: new THREE.Color(), beat: 0, pulse: 0, energy: 0, hit: 0,
    aspect: 1, origin: new THREE.Vector2(), build: 0, mask: null, contours: null,
  });

  function layer(name, vertex, frag, extra, order, flat = false, instances = 0, geo = null) {
    const u = { ...shared, ...uniforms(extra) };
    const material = new THREE.ShaderMaterial({
      uniforms: u, vertexShader: vertex, fragmentShader: common + frag,
      transparent: true, depthWrite: false, depthTest: !flat, side: THREE.DoubleSide, forceSinglePass: true,
    });
    const geom = geo ?? unit();
    const mesh = instances ? new THREE.InstancedMesh(geom, material, instances) : new THREE.Mesh(geom, material);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    group.add(mesh);
    return { mesh, u };
  }

  const mirror = createMirror(layer);
  // Effects with a colour of their own (settings.tint) get their own a/b instead of the shared pair.
  const own = () => ({ a: new THREE.Color(), b: new THREE.Color() });
  const floor = layer("LED tiles", world, tiles, { ...own(), strength: 0, count: new THREE.Vector2(), tileMode: 0, tilePulse: 0.14 }, -8);
  floor.mesh.rotation.x = -Math.PI / 2;
  const fans = layer("Laser fans", world, lasers, { ...own(), strength: 0, laserFan: 0.105, laserInvFan: 9.5, laserSweep: 0.34, laserGain: 0.8 }, -10);
  const wall = layer("Equalizer wall", eqVertex, equalizer, { ...own(), strength: 0, beatFloor: 0, beatBlend: 0, eqGain: 0.5 }, -11, false, 54);
  const shade = layer("Audience shade", footlightVertex, footlight, { strength: 0 }, 69, true);
  const audience = layer(
    "Penlights", sticksVertex, sticks,
    { ...own(), c3: new THREE.Color(), c4: new THREE.Color(), strength: 0, barPhase: 0, crowdN: new THREE.Vector3(72, 56, 40), rise: 0, liftEnergy: 0, hit: 0, invH: 1 / 800, coreBoost: 0.34 },
    70, true, CROWD_MAX, spectatorGeometry(),
  );
  shade.u.strength = audience.u.strength;

  const ghosts = layer(
    "Motion contours", behindBounds, afterimages,
    { echo: 0, weights: new THREE.Vector3(), ghostColor: new THREE.Color(), backDepth: 1, bounds: new THREE.Vector4(0, 0, 1, 1) },
    -4,
  );
  const shockMesh = layer(
    "Bass shockwave", shockVertex, shockFrag,
    { frame: null, shock: 0, travel: 0, innerR: 0, outerR: 0.22 },
    100, true, 0, new THREE.RingGeometry(0.5, 1.0, 48, 1),
  );
  const impactMesh = layer("Anime impact", screen, impactFrag,
    { impact: 0, accentA: new THREE.Color(), accentB: new THREE.Color(), bounds: ghosts.u.bounds.value }, 101, true);
  // An effect's colours: its picked colour's (stage.js tintPair), else the rig's own pink and cyan.
  let tintOf = null;
  const pal = key => tintOf?.(key) ?? colors;
  const paint = (u, key) => { const p = pal(key); u.a.value.copy(p[0]); u.b.value.copy(p[1]); return p; };

  const masks = createMasks(), trail = createTrails(group);
  const size = new THREE.Vector2(), anchor = new THREE.Vector3();
  const _center = new THREE.Vector3(), _back = new THREE.Vector3(), _corner = new THREE.Vector3();
  const _skels = [], _frozenMatrices = [];
  let dancers = null, beat = null, lastTime, showMasks = false, backDistance = 1;
  // The crowd's entrance (0-1), its eased row sizes and the clock they follow. A daily roll's score
  // switches the crowd on and grows it as the total counts up: these ease both instead of popping.
  let crowdIn = 0, crowdClock;
  const crowdN = new THREE.Vector3(), crowdTarget = new THREE.Vector3();
  let dancersMatrixFresh = false, poseClock = 0;
  let formLeft = 0, formRight = 0, formBack = 0, formFront = 0, formTop = 1.12;

  function finish() {
    for (let i = 0; i < _skels.length; i++) _skels[i].update = _origSkelUpdate;
    _skels.length = 0;
    for (let i = 0; i < _frozenMatrices.length; i++) _frozenMatrices[i].matrixWorldAutoUpdate = true;
    _frozenMatrices.length = 0;
  }

  // Copy the framebuffer ONLY while the drop shockwave ring is actually visible (never for impact alone).
  shockMesh.mesh.onBeforeRender = renderer => {
    const target = renderer.getRenderTarget();
    if (target) size.set(target.width, target.height);
    else renderer.getDrawingBufferSize(size);
    const texture = shockMesh.u.frame.value;
    if (!texture || texture.image.width !== size.x || texture.image.height !== size.y) {
      texture?.dispose();
      const next = shockMesh.u.frame.value = new THREE.FramebufferTexture(size.x, size.y);
      next.minFilter = next.magFilter = THREE.LinearFilter;
    }
    renderer.copyFramebufferToTexture(shockMesh.u.frame.value);
  };

  function hide() {
    finish();
    dancersMatrixFresh = false;
    group.visible = false;
    dancers = null;
    masks.reset();
    mirror.reset();
    trail(null);
  }

  function pose(b, cam, settings, models, amount, cue, grid, time, video = false) {
    finish();
    if (b.t < lastTime - 0.08 || b.t - lastTime > 0.5) hide();
    lastTime = b.t;
    poseClock = time;
    beat = b;
    dancers = models;
    group.visible = true;
    const age = b.dropAge;
    let height = settings.tall ? 1.65 : 1.12;
    const crowd = settings.crowd;
    let width = Math.max(height * 1.75, crowd?.width ?? 1.85 * settings.spread);
    let depth = Math.max(height, crowd?.depth ?? height);
    let x = crowd?.x ?? settings.centerX, z = crowd?.z ?? settings.centerZ;
    let left = x - width * 0.5, right = x + width * 0.5, back = z - depth * 0.5, front = z + depth * 0.5, top = height;
    if (models.length === 1) {
      const m = models[0], p = m.position, h = dancerHeight(m);
      const r = (m.userData.isTall ? 0.65 : 0.48) * m.children[0].scale.x;
      left = p.x - r; right = p.x + r; back = p.z - h * 0.5; front = p.z + h * 0.5; top = p.y + h * 1.1;
    } else if (models.length > 1) {
      left = Infinity; right = -Infinity; front = -Infinity; back = Infinity; top = height;
      for (let i = 0; i < models.length; i++) {
        const m = models[i], p = m.position, h = dancerHeight(m);
        const r = (m.userData.isTall ? 0.54 : 0.36) * m.children[0].scale.x;
        if (p.x - r < left) left = p.x - r;
        if (p.x + r > right) right = p.x + r;
        if (p.z - h * 0.45 < back) back = p.z - h * 0.45;
        if (p.z + h * 0.45 > front) front = p.z + h * 0.45;
        if (p.y + h > top) top = p.y + h;
      }
      height = top;
      x = (left + right) * 0.5;
      z = (back + front) * 0.5;
      width = Math.max(width, right - left);
      depth = Math.max(depth, front - back);
    }
    formLeft = left; formRight = right; formBack = back; formFront = front; formTop = top;
    backDistance = depth;

    const hitVal = Math.exp(-age * 2);
    const pulseVal = Math.exp(-b.frac * 4);
    const buildVal = cue?.progress ?? 0;
    shared.a.value.copy(colors[0]);
    shared.b.value.copy(colors[1]);
    tintOf = settings.tint;
    shared.beat.value = b.beats;
    shared.hit.value = hitVal;
    shared.pulse.value = pulseVal;
    shared.energy.value = b.energy;
    shared.build.value = buildVal;

    const tileStr = amount("tiles");
    floor.u.strength.value = tileStr;
    floor.mesh.visible = tileStr > 0;
    if (tileStr > 0) {
      paint(floor.u, "tiles");
      floor.mesh.scale.set(width * 2, depth * 2.8, 1);
      floor.mesh.position.set(x, 0.007, z);
      floor.u.count.value.set(16, 12);
      const m = Math.floor(b.beats / 8) % 3;
      floor.u.tileMode.value = m < 0 ? m + 3 : m;
      floor.u.tilePulse.value = 0.14 + 0.2 * pulseVal;
    }

    const rigHeight = Math.max(height, width * 0.23, depth * 0.20);
    mirror.pose(amount("mirror"), b.beats - (grid?.down ?? 0), x, z, width, depth, pal("mirror")[0]);

    const laserStr = amount("lasers");
    fans.u.strength.value = laserStr;
    fans.mesh.visible = laserStr > 0;
    if (laserStr > 0) {
      paint(fans.u, "lasers");
      const fan = 0.105 + 0.074 * hitVal - 0.071 * buildVal;
      fans.u.laserFan.value = fan;
      fans.u.laserInvFan.value = 1 / fan;
      fans.u.laserSweep.value = 0.34 + 0.46 * Math.cos(b.beats * 0.7854);
      fans.u.laserGain.value = (0.8 + 0.45 * pulseVal + hitVal) * laserStr;
      fans.mesh.position.set(x, rigHeight * 1.225, z - depth * 0.56);
      fans.mesh.scale.set(width * 2.45, rigHeight * 2.45, 1);
    }

    const eqStr = amount("eq");
    wall.u.strength.value = eqStr;
    wall.mesh.visible = eqStr > 0;
    if (eqStr > 0) {
      paint(wall.u, "eq");
      const bf = Math.floor(b.beats);
      const f = b.beats - bf;
      wall.u.beatFloor.value = bf;
      wall.u.beatBlend.value = THREE.MathUtils.smoothstep(f, 0, 0.85);
      wall.u.eqGain.value = (0.35 + 0.65 * b.energy) * (0.8 + 0.2 * pulseVal);
      wall.mesh.position.set(x, rigHeight * 1.225, z - depth * 0.56 - height * 1.8);
      wall.mesh.scale.set(width * 2.45, rigHeight * 2.45, 1);
    }

    // Ease off the frame clock (the video's own time in a saved video). A saved video's first frame
    // (or a jump back) starts the crowd as it is, so the video doesn't replay its entrance. Live, the
    // rig only runs while some concert effect is on, so a gap means the crowd wasn't there: it enters
    // fresh. Slow frames ease in steps.
    const crowdSnap = video && !(time >= crowdClock);
    if (!video && !(time - crowdClock <= 1)) crowdIn = 0;
    const crowdDt = crowdSnap || !(time >= crowdClock) ? 0 : Math.min(0.25, time - crowdClock);
    crowdClock = time;
    const crowdWas = crowdIn;
    crowdIn = !settings.on.audience ? 0 : crowdSnap ? 1 : Math.min(1, crowdIn + crowdDt / CROWD_FADE);
    const crowdShow = THREE.MathUtils.smoothstep(crowdIn, 0, 1);
    const audStr = amount("audience") * (cue?.audience ?? 1) * crowdShow;
    audience.u.strength.value = audStr;
    audience.u.rise.value = 1 - crowdShow;
    shade.mesh.visible = audience.mesh.visible = audStr > 0;
    if (audStr > 0) {
      const sticks = paint(audience.u, "audience"), hues = sticks === colors ? STICK_HUES : sticks.slice(2);
      audience.u.c3.value.copy(hues[0]);
      audience.u.c4.value.copy(hues[1]);
      const density = CROWD_DENSITY[THREE.MathUtils.clamp(Math.round(settings.crowdLevel ?? 3), 1, 5)];
      const columns = THREE.MathUtils.clamp(
        Math.round(38 * screenAspect(cam) * density), Math.round(16 * density), Math.round(72 * density),
      );
      crowdTarget.set(columns, Math.floor(columns * 0.79), Math.floor(columns * 0.56));
      if (crowdSnap || crowdWas === 0) crowdN.copy(crowdTarget); // a crowd that's just arriving rises as a whole
      else {
        crowdN.lerp(crowdTarget, 1 - Math.exp(-crowdDt / CROWD_GROW));
        if (crowdN.distanceToSquared(crowdTarget) < 1e-4) crowdN.copy(crowdTarget);
      }
      audience.u.crowdN.value.copy(crowdN);
      audience.mesh.count = CROWD_MAX;
      audience.u.barPhase.value = b.beats - (grid?.down ?? 0);
      const previous = grid?.energy?.[b.kl === 0 ? grid.n - 1 : b.kl - 1] ?? b.energy;
      audience.u.liftEnergy.value = THREE.MathUtils.lerp(previous, b.energy, THREE.MathUtils.smoothstep(b.frac, 0, 0.28));
      const audHit = hitVal * THREE.MathUtils.smoothstep(age, 0, 0.09);
      audience.u.hit.value = audHit;
      audience.u.coreBoost.value = 0.34 + 0.23 * pulseVal + 0.18 * audHit;
    }

    const echoStr = amount("echo");
    ghosts.u.echo.value = echoStr;
    ghosts.mesh.visible = !!(models.length && echoStr > 0);
    if (ghosts.mesh.visible) {
      const ghost = pal("echo");
      ghosts.u.ghostColor.value.copy(ghost[1]).lerp(ghost[0], 0.33 + 0.35 * pulseVal).addScalar(0.15);
    }

    const travel = Math.min(1, age / 0.55);
    const shockStr = amount("shock") * (1 - THREE.MathUtils.smoothstep(travel, 0.2, 1));
    shockMesh.u.travel.value = travel;
    shockMesh.u.shock.value = shockStr;
    shockMesh.mesh.visible = shockStr > 0.002;
    if (shockMesh.mesh.visible) {
      const centerR = 0.86 * travel;
      shockMesh.u.innerR.value = Math.max(0, centerR - 0.22);
      shockMesh.u.outerR.value = centerR + 0.22;
    }

    const impactStr = models.length ? amount("impact") * (1 - THREE.MathUtils.smoothstep(age, 0.025, 0.21)) : 0;
    impactMesh.u.impact.value = impactStr;
    impactMesh.mesh.visible = impactStr > 0.002;
    if (impactMesh.mesh.visible) {
      // The impact shader writes its colours as they are (no colorspace step), so a picked
      // colour (linear, like the other effects') goes back to sRGB here; the pastel pair is sRGB.
      const tint = tintOf?.("impact");
      if (tint) {
        impactMesh.u.accentA.value.copy(tint[1]).convertLinearToSRGB();
        impactMesh.u.accentB.value.copy(tint[0]).convertLinearToSRGB();
      } else {
        impactMesh.u.accentA.value.copy(IMPACT_HUES[0]);
        impactMesh.u.accentB.value.copy(IMPACT_HUES[1]);
      }
    }

    showMasks = impactMesh.mesh.visible;
    if (!showMasks && !ghosts.mesh.visible) masks.reset();
    dancersMatrixFresh = trail(models, b, cam, amount("trails"), pal("trails"), time);
    anchor.set(models.length === 1 ? models[0].position.x : x, height * 0.5, models.length === 1 ? models[0].position.z : z);
  }

  function prepare(renderer, cam, mirrorQuality, isVideo = false) {
    finish();
    if (!group.visible || !parent.visible) return;
    cam.updateMatrixWorld();

    if (audience.mesh.visible) {
      const rt = renderer.getRenderTarget();
      if (rt) size.set(rt.width, rt.height);
      else renderer.getDrawingBufferSize(size);
      audience.u.invH.value = 1 / Math.max(1, size.y);
    }

    const aspect = shared.aspect.value = screenAspect(cam);
    const props = mirror.isVisible() && dancers?.length && mirrorQuality > 0 ? propGroup?.() : null;
    const willMirror = mirror.needsRender(renderer, cam, dancers, props, mirrorQuality, isVideo, poseClock);
    const needMasks = !!(dancers?.length && (showMasks || ghosts.mesh.visible));
    const held = needMasks ? heldProps() : null;
    let sampleInt = 0, between = 0;
    if (needMasks) {
      const sample = beat.t / THREE.MathUtils.clamp(beat.period / 5, 0.065, 0.11);
      sampleInt = Math.floor(sample);
      between = sample - sampleInt;
    }
    const willMask = needMasks && masks.willRender(
      renderer, cam, dancers, held, sampleInt, ghosts.u.echo.value, showMasks, aspect, isVideo, poseClock,
    );

    // Update each dancer's world matrices and unique skeleton boneTexture ONCE across
    // trails, mirror, masks AND the immediately following main renderer.render() call.
    // Restored immediately in finish() (called from drawStage/video finally).
    const fresh = dancersMatrixFresh;
    dancersMatrixFresh = false;
    if (willMirror || willMask || fresh) {
      if (dancers?.length) {
        if (!fresh) {
          for (let i = 0; i < dancers.length; i++) dancers[i].updateMatrixWorld();
        }
        for (let i = 0; i < dancers.length; i++) {
          const d = dancers[i];
          if (d.matrixWorldAutoUpdate) {
            d.matrixWorldAutoUpdate = false;
            _frozenMatrices.push(d);
          }
        }
        if (willMirror || willMask) {
          for (let i = 0; i < dancers.length; i++) {
            const sk = getDancerParts(dancers[i]).skeletons;
            for (let j = 0; j < sk.length; j++) {
              const s = sk[j];
              _origSkelUpdate.call(s);
              s.update = _noop;
              _skels.push(s);
            }
          }
        }
      }
      if (willMirror && props && props.visible && props.children?.length) props.updateMatrixWorld();
      if (willMask && held && held.length) {
        for (let i = 0; i < held.length; i++) held[i].updateMatrixWorld();
      }
    }

    try {
      mirror.reflect(renderer, cam, dancers, props, mirrorQuality, getDancerParts, collectVisibleMeshes, isVideo, poseClock);
      _center.copy(anchor).project(cam);
      cam.getWorldDirection(_back).multiplyScalar(backDistance).add(anchor).project(cam);
      ghosts.u.backDepth.value = _back.z;
      shared.origin.value.set(0.5 + 0.5 * _center.x, 0.5 + 0.5 * _center.y);

      if (needMasks) {
        if (ghosts.mesh.visible || impactMesh.mesh.visible) {
          let minX = 1, minY = 1, maxX = 0, maxY = 0;
          const xs = [formLeft, formRight], ys = [0, formTop], zs = [formBack, formFront];
          for (let ix = 0; ix < 2; ix++) {
            for (let iy = 0; iy < 2; iy++) {
              for (let iz = 0; iz < 2; iz++) {
                _corner.set(xs[ix], ys[iy], zs[iz]).project(cam);
                const ux = 0.5 + 0.5 * _corner.x, uy = 0.5 + 0.5 * _corner.y;
                if (ux < minX) minX = ux;
                if (ux > maxX) maxX = ux;
                if (uy < minY) minY = uy;
                if (uy > maxY) maxY = uy;
              }
            }
          }
          const padX = 0.06, padY = 0.06;
          ghosts.u.bounds.value.set(
            Math.max(0, minX - padX), Math.max(0, minY - padY),
            Math.min(1, maxX + padX), Math.min(1, maxY + padY),
          );
        }
        masks.capture(
          renderer, cam, dancers, held, sampleInt,
          ghosts.u.echo.value, showMasks, shared, ghosts.u.weights.value, between, aspect, isVideo, poseClock,
        );
      }
    } catch (e) {
      finish();
      throw e;
    }
  }

  return { pose, prepare, finish, hide, group };
}
