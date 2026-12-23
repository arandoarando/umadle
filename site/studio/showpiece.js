// The show's own pieces, each standing by itself to be moved, turned, copied and keyframed: the LED dancefloor,
// the lasers, the equaliser wall, the disco ball, the Christmas tree, and another jukebox. They're the same ones the
// effects draw round the cast (concert-rig.js, stage.js), borrowed from there and set out from the object's own spot.
import * as THREE from "three";
import { createConcertRig } from "../concert-rig.js?v=b6cdc389";
import { createStageFx, tintPair } from "../stage.js?v=36c31799";

export const JUKE_SCALE = 0.66;
const PINK = [new THREE.Color("#ff37a7"), new THREE.Color("#09dcff")]; // what the concert effects are in when no colour's picked
const FLOOR = [4.4, 5.04], BACK = [5.39, 2.744]; // as big as they are round one uma
const BALL = 1.576, BALL_R = 0.1443, USUAL = 0.8; // how high the ball hangs, how big it is, and how strong the effects usually are
const NAMES = { tiles: "LED tiles", lasers: "Laser fans", eq: "Equalizer wall" };
const BOXES = {
  tiles: [-FLOOR[0] / 2, 0, -FLOOR[1] / 2, FLOOR[0] / 2, 0.02, FLOOR[1] / 2],
  lasers: [-BACK[0] / 2, 0, -0.01, BACK[0] / 2, BACK[1], 0.01], eq: [-BACK[0] / 2, 0, -0.01, BACK[0] / 2, BACK[1], 0.01],
  disco: [-0.17, -0.17, -0.17, 0.17, 0.17, 0.17], tree: [-0.62, 0, -0.55, 0.62, 1.86, 0.72],
};
let donor = null; // a rig that's never drawn, to take them from

// One of the LED tiles, lasers or equaliser wall: what's drawn, with its own strength and colours.
function glow(kind) {
  donor ??= createConcertRig(new THREE.Group(), () => [], () => null).group;
  const from = donor.getObjectByName(NAMES[kind]), mat = from.material.clone(), u = mat.uniforms;
  const mesh = from.isInstancedMesh ? new THREE.InstancedMesh(from.geometry, mat, from.count) : new THREE.Mesh(from.geometry, mat);
  mesh.renderOrder = from.renderOrder;
  mesh.name = from.name;
  if (kind === "tiles") { mesh.rotation.x = -Math.PI / 2; mesh.scale.set(...FLOOR, 1); mesh.position.y = 0.007; u.count.value.set(16, 12); }
  else { mesh.scale.set(...BACK, 1); mesh.position.y = BACK[1] / 2; }
  return {
    parts: [mesh],
    // b: the beat (stage.js beatAt). calm: steady, for whoever flashing troubles.
    pose({ b, strength, color, calm }, holder) {
      if (kind === "tiles") mesh.position.y = 0.007 / holder.scale.y; // (just clear of the floor, whatever its size)
      const pulse = calm ? 0 : Math.exp(-b.frac * 4), hit = calm ? 0 : Math.exp(-b.dropAge * 2), beats = calm ? 0 : b.beats, energy = calm ? 0.6 : b.energy, k = strength * Math.sqrt(USUAL);
      const [c0, c1] = tintPair(color) ?? PINK;
      u.a.value.copy(c0); u.b.value.copy(c1);
      u.beat.value = beats; u.pulse.value = pulse; u.hit.value = hit; u.energy.value = energy; u.build.value = 0; u.strength.value = k;
      mesh.visible = k > 0;
      if (kind === "tiles") { u.tileMode.value = ((Math.floor(beats / 8) % 3) + 3) % 3; u.tilePulse.value = 0.14 + 0.2 * pulse; }
      else if (kind === "lasers") { const fan = 0.105 + 0.074 * hit; u.laserFan.value = fan; u.laserInvFan.value = 1 / fan; u.laserSweep.value = 0.34 + 0.46 * Math.cos(beats * 0.7854); u.laserGain.value = (0.8 + 0.45 * pulse + hit) * k; }
      else { const whole = Math.floor(beats); u.beatFloor.value = whole; u.beatBlend.value = THREE.MathUtils.smoothstep(beats - whole, 0, 0.85); u.eqGain.value = (0.35 + 0.65 * energy) * (0.8 + 0.2 * pulse); }
    },
    free() { mat.dispose(); },
  };
}

// The disco ball and the tree come from a set of stage effects of their own, with everything else in it off.
const scenery = () => { const fx = createStageFx(new THREE.Group()); Object.assign(fx.settings, { enabled: false, on: {}, spread: 1, centerX: 0, centerZ: 0, tall: false, crowd: { x: 0, z: 0.15, width: 2.2, depth: 1.8 } }); return fx; };
const freeAll = list => { for (const root of list) root.traverse(x => { x.geometry?.dispose(); x.material?.dispose(); x.dispose?.(); }); };

function disco() {
  const fx = scenery();
  fx.settings.disco = true;
  fx.pose(null, null, { playing: false, time: 0, video: true });
  const [rig, floor, air] = fx.group.getObjectByName("disco ball").children, room = new THREE.Group();
  room.add(floor, air); // the spots of light it throws stay on the floor, wherever it hangs
  let last = null;
  const pose = cam => { fx.pose(last.b, cam && { quaternion: cam.quaternion, position: cam.position, userData: {}, zoom: 1, updateProjectionMatrix() {} }, { playing: true, time: last.time, video: true }); rig.position.set(0, 0, 0); };
  return {
    parts: [rig], room,
    pose({ b, time, strength, color, colors, calm, dark, location }, holder) {
      const pair = tintPair(color) ?? colors;
      fx.settings.reduced = calm; fx.settings.location = location;
      fx.setLook({ colors: pair, intensity: strength * USUAL, dark });
      last = { b, time };
      const p = holder.position, s = Math.min(6, Math.max(0.3, p.y / BALL));
      room.position.set(p.x, 0, p.z); room.scale.setScalar(s);
      room.visible = strength > 0;
    },
    face: cam => { if (last) pose(cam); },
    free() { freeAll([rig, floor, air, fx.group]); },
  };
}

function tree() {
  const fx = scenery();
  fx.settings.festive = true;
  const pose = o => { fx.settings.reduced = !!o.calm; fx.settings.location = false; fx.setLook({ intensity: USUAL, dark: o.dark }); fx.pose(o.b, null, { playing: true, time: o.time, ambientPeriod: 9, video: true }); };
  pose({ b: null, time: 0 });
  const root = fx.group.getObjectByName("festive tree");
  return { parts: [root], pose(o) { pose(o); root.position.set(0, 0, 0); root.visible = true; }, free() { freeAll([root, fx.group]); } };
}

// model: the scene's jukebox, whose lamp and cover this one shows too.
function jukebox(model) {
  const root = model.clone(true), from = [];
  model.traverse(x => from.push(x));
  let i = 0;
  root.traverse(x => { const y = from[i++]; if (x.isMesh) x.onBeforeRender = y.onBeforeRender; });
  root.scale.multiplyScalar(JUKE_SCALE);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  return { parts: [root], box: [...box.min, ...box.max], pose() {}, free() {} };
}

// solid: the group for what's really there; light: for what's only light.
export function createShowpiece({ solid, light, jukeModel }) {
  const holder = new THREE.Group(), half = new THREE.Vector3(), hit = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  holder.rotation.order = "YXZ";
  hit.visible = false; // (only there to be clicked)
  let kind = null, it = null;
  const clear = () => { if (!it) return; it.free(); for (const x of it.parts) holder.remove(x); it.room?.removeFromParent(); it = null; kind = null; self.made = null; };
  const self = {
    holder, half, hit, box: null, made: null,
    hide() { holder.visible = false; if (it?.room) it.room.visible = false; },
    // at: { kind, on, strength, color, b, time, colors, calm, dark, location }; place(holder) puts it where it goes.
    update(at, place) {
      if (at.kind !== kind) {
        clear();
        const model = at.kind === "jukebox" && jukeModel();
        if (at.kind === "jukebox" && !model) { place(holder); return self.hide(); }
        kind = at.kind;
        it = kind === "disco" ? disco() : kind === "tree" ? tree() : kind === "jukebox" ? jukebox(model) : glow(kind);
        const b = self.box = it.box ?? BOXES[kind];
        half.set(b[3] - b[0], b[4] - b[1], b[5] - b[2]).multiplyScalar(0.5);
        hit.scale.copy(half).multiplyScalar(2); hit.position.set(b[0] + half.x, b[1] + half.y, b[2] + half.z);
        holder.add(...it.parts, hit);
        self.made = it;
      }
      const group = kind === "tree" || kind === "jukebox" ? solid : light;
      if (holder.parent !== group) group.add(holder);
      if (it.room && it.room.parent !== light) light.add(it.room);
      place(holder);
      holder.visible = at.on;
      if (at.on) it.pose(at, holder); else self.hide();
      holder.updateMatrixWorld(true);
    },
    face(cam) { if (holder.visible) it?.face?.(cam); },
    drop() { clear(); holder.removeFromParent(); hit.geometry.dispose(); hit.material.dispose(); },
  };
  return self;
}

// Where one of the effects is right now, for a piece to take over from it: { position, size, stretch }.
// group: the stage effects'; crowd: how big they've been told the cast is ({ x, z, width, depth }).
export function whereNow(kind, group, crowd) {
  const mesh = kind === "tree" ? group.getObjectByName("festive tree") : kind === "disco" ? group.getObjectByName("disco ball")?.children[0] : group.getObjectByName(NAMES[kind]);
  const live = !!mesh?.visible && (() => { for (let x = mesh; x && x !== group; x = x.parent) if (!x.visible) return false; return true; })(), p = mesh?.position, s = mesh?.scale;
  if (kind === "tree") return { position: live ? [p.x, 0, p.z] : [1.3, 0, -2.3], size: 1, stretch: [1, 1, 1] };
  if (kind === "disco") return live ? { position: p.toArray(), size: mesh.children[2].scale.x / BALL_R, stretch: [1, 1, 1] } : { position: [crowd.x, BALL, crowd.z - 0.15], size: 1, stretch: [1, 1, 1] };
  if (kind === "tiles") { const w = live ? s.x : crowd.width * 2, d = live ? s.y : crowd.depth * 2.8, k = w / FLOOR[0]; return { position: live ? [p.x, 0, p.z] : [crowd.x, 0, crowd.z], size: k, stretch: [1, 1, d / FLOOR[1] / k] }; }
  const w = live ? s.x : crowd.width * 2.45, h = live ? s.y : Math.max(1.12, crowd.width * 0.23) * 2.45, k = h / BACK[1];
  return { position: live ? [p.x, p.y - s.y / 2, p.z] : [crowd.x, 0, crowd.z - crowd.depth * 0.56 - (kind === "eq" ? 2 : 0)], size: k, stretch: [w / BACK[0] / k, 1, 1] };
}
export const strengthOf = (level, intensity) => level * Math.sqrt(intensity / USUAL); // an effect's own strength, as a piece's
