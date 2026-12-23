// A camera's tracking, worked out from one moment alone: which of its target's movements count, and the zoom that
// keeps the target the same size. (Used by the engine, and by framing.js, which has nothing loaded.)
import { clamp } from "./util.js?v=aacc31de";

export const TRACKABLE = ["uma", "prop", "video", "piece", "set", "jukebox"];
// The parts of an uma it can aim at; "body" and "feet" stand still while she dances. Things have a middle and a bottom.
export const PARTS = [["head", "Head"], ["chest", "Chest"], ["hips", "Hips"], ["handL", "Left hand"], ["handR", "Right hand"], ["body", "Steady centre"], ["feet", "Feet"]];
export const THING_PARTS = [["body", "Middle"], ["feet", "Bottom"]];
export const PART_BONES = { chest: "Chest", hips: "Hip", handL: "Hand_Attach_L", handR: "Hand_Attach_R" };

// Where the target counts as being: a direction that isn't tracked stays where it was (`from`) when that was turned off.
export const heldAt = (at, from, across, up) => [across ? at[0] : from[0], up ? at[1] : from[1], across ? at[2] : from[2]];
// The view that shows something `far` away at the size it'd be when it was `was` away.
export function zoomed(fov, was, far) {
  if (!(was > 0.01) || !(far > 0.01)) return fov;
  return clamp(Math.atan(Math.tan(fov * Math.PI / 360) * was / far) * 360 / Math.PI, 1, 150);
}
export const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
