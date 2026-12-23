// Camera motion presets (Scene → Camera motion): the free camera moves around its target on its own
// during playback and in saved videos. One speed (°/s, the Motion speed slider) drives every preset.
// cameraMotion() is a pure function of the time since the motion started from `base` (the camera's
// offset from its target then), so the page and video.js put the camera in the same place.
import * as THREE from "three";

// [id, label]. "off" first; the rest are listed in this order in the menu.
export const CAMERA_MOTIONS = [
  ["off", "Off"],
  ["orbit", "Orbit"],
  ["zoom", "Slow zoom"],
  ["orbit-zoom", "Orbit + zoom"],
  ["sway", "Sway"],
  ["sway-zoom", "Sway + zoom"],
  ["crane", "Crane"],
  ["spiral", "Spiral"],
  // The camera rides along with one uma's head (index.html followHead; video.js per frame). It keeps
  // its own offset, so cameraMotion() leaves it as it is.
  ["head", "Follow head"],
  // Views saved at times in the song (camera-path.js), which cameraMotion() leaves as they are too.
  ["path", "Keyframes"],
];
export const CAMERA_MOTION_IDS = new Set(CAMERA_MOTIONS.map(([id]) => id));

const SWAY = THREE.MathUtils.degToRad(35); // sway reaches this far either side
const CRANE = THREE.MathUtils.degToRad(16); // crane rises and dips this much
const ZOOM = 0.22;                          // slow zoom pushes in and out by this share of the distance
const BREATH = 192;                         // zoom and crane: one cycle per BREATH / speed seconds (16 s at 12°/s)
const UP = new THREE.Vector3(0, 1, 0), sph = new THREE.Spherical();

// The offset from the target, `t` seconds after the motion started at `base`, into `out`.
export function cameraMotion(mode, base, t, speed, out = new THREE.Vector3()) {
  out.copy(base);
  if (!mode || mode === "off") return out;
  const rate = THREE.MathUtils.degToRad(speed), cycle = 2 * Math.PI * t * speed / BREATH;
  let yaw = 0, lift = 0, scale = 1;
  if (mode === "orbit" || mode === "orbit-zoom" || mode === "spiral") yaw = -rate * t;
  if (mode === "sway" || mode === "sway-zoom") yaw = SWAY * Math.sin(rate * t / SWAY); // peaks at `speed`
  if (mode === "zoom" || mode === "orbit-zoom" || mode === "sway-zoom") scale = 1 - ZOOM * Math.sin(cycle);
  if (mode === "crane" || mode === "spiral") lift = CRANE * Math.sin(cycle);
  if (lift) {
    sph.setFromVector3(out);
    sph.phi = THREE.MathUtils.clamp(sph.phi - lift, 0.12, Math.PI / 2 - 0.02);
    out.setFromSpherical(sph);
  }
  if (yaw) out.applyAxisAngle(UP, yaw);
  return out.multiplyScalar(scale);
}
