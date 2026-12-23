// What a Studio project is: the kinds of object, every property they have (and which can be keyframed),
// how a keyframed value moves between its keys, and how a project from a file is checked before it's used.
// Plain data in, plain data out: no stage, no page.
//
// project = { app: "umadle-studio", v, id, name, created, modified, settings: { width, height, fps },
//             scenes: [scene, ...], scene: the open one's id, film: [shot, ...], media: { id: { name, kind } } }
// scene   = { id, name, duration, markers: [{ id, t, name }], range: [in, out] | null, objects: [object, ...], thumb }
// shot    = { id, scene, from, to (null: all of it), join, joinTime, skip }: the scenes strung together, in order. A scene
//           can be in more than one shot. `join` is how a shot comes in from the one before (JOINS).
// object  = { id, type, name, plate, hidden, locked, open, props: { path: value }, tracks: { path: [{ t, v, e, p? }] }, clips: [clip] }
// A key's `e` is how the value leaves it for the next key (EASES, or [x1, y1, x2, y2] for a drawn curve). A
// position key's `p` is the points its path to the next key goes through.
//
// Objects in different scenes can share an id: the same uma carried on from one to the next, so the stage needn't
// load her again. bindScene gives a project `objects`, `markers`, `range` and `settings.duration` for the open scene,
// which is what nearly everything works on.
import { clamp, round, uid } from "./util.js?v=aacc31de";
import { BEAT_SHAKES, BEAT_WHEN, SHAKES } from "./shake.js?v=26b6d840";
import { PARTS } from "./tracking.js?v=c3ee4e24";

export const VERSION = 2;

// The eight bracket colours of a Japanese race card (white, black, red, blue, yellow, green, orange, pink).
// Every object wears one, so she's the same colour in the scene list, the timeline and the viewport.
export const PLATES = [
  { name: "White", bg: "#f3f1f6", ink: "#2a2730", line: "#c3b7cd" }, { name: "Black", bg: "#17151a", ink: "#ffffff", line: "#7d7590" }, // `line`: where white or black wouldn't show
  { name: "Red", bg: "#e23b3f", ink: "#ffffff" }, { name: "Blue", bg: "#3372d8", ink: "#ffffff" },
  { name: "Yellow", bg: "#f2c919", ink: "#2a2730" }, { name: "Green", bg: "#25a05a", ink: "#ffffff" },
  { name: "Orange", bg: "#f08322", ink: "#2a2730" }, { name: "Pink", bg: "#f484b3", ink: "#2a2730" },
];

// --- Properties ---------------------------------------------------------------------------------------
// type: num, vec3, color ("#rrggbb", or null where `auto`) move between keys; bool, enum, text, ref (another
// object's id) and asset (a stage, outfit, prop, file) switch at each key.
const MOVING = new Set(["num", "vec3", "color"]);
export const isStep = def => !MOVING.has(def.type) || !!def.step1;
const p = (path, label, type, def, opts = {}) => ({ path, label, type, def, key: true, ...opts });
const num = (path, label, def, min, max, step = 0.01, opts = {}) => p(path, label, "num", def, { min, max, step, slider: Number.isFinite(min) && Number.isFinite(max), ...opts });
const pos = (path = "position", label = "Position", def = [0, 0, 0], opts = {}) => p(path, label, "vec3", def, { step: 0.01, unit: "", ...opts });
const rot = (def = [0, 0, 0], opts = {}) => p("rotation", "Rotation", "vec3", def, { step: 1, unit: "°", ...opts });
const visible = p("visible", "Visible", "bool", true);

export const FX_COLORS = ["#ff6fb5", "#3a7bff"];
// [key, label, default colour allowed]: stage.js's effects, then concert-rig.js's (fx-menu.js FX_GROUPS).
export const FX = [
  ["jukebox", "Jukebox lamp and notes", false], ["floor", "Floor pulse", true], ["spots", "Spotlights", true], ["outline", "Outline glow", true],
  ["backdrop", "Backdrop pulse", true], ["punch", "Camera punch", false], ["drops", "Drop bursts", true],
  ["audience", "Glowstick crowd", true], ["tiles", "LED dancefloor", true], ["mirror", "Mirror floor", true], ["lasers", "Laser show", true],
  ["eq", "Equaliser wall", true], ["trails", "Light trails", true], ["shock", "Bass shockwave", false], ["echo", "Dance afterimages", true], ["impact", "Impact frames", true],
];
export const SET_KINDS = [["tiles", "LED dancefloor"], ["lasers", "Laser show"], ["eq", "Equaliser wall"], ["disco", "Disco ball"], ["tree", "Christmas tree"], ["jukebox", "Extra jukebox"]];
export const glows = kind => kind !== "tree" && kind !== "jukebox";
export const FX_KEYS = FX.map(f => f[0]);
export const ATTACH_BONES = [["Hand_Attach_L", "Left hand"], ["Hand_Attach_R", "Right hand"], ["Head", "Head"], ["Chest", "Chest"], ["Hip", "Hips"], ["Ankle_L", "Left foot"], ["Ankle_R", "Right foot"]];

const toBeat = (v, o) => v("beatShake") > 0 || o.tracks.beatShake?.length > 0;
export const TYPES = {
  scene: { label: "Stage", icon: "stage", single: true, groups: [
    ["Set", [
      p("stage", "Stage", "asset", "", { asset: "stage" }),
      p("bgTop", "Backdrop top", "color", "#fff6f9"), p("bgBottom", "Backdrop bottom", "color", "#ffe3ef"),
      p("bgImage", "Backdrop picture", "asset", "", { asset: "image" }),
      p("shadows", "Ground shadows", "bool", true),
    ]],
    ["Lighting", [
      num("stageLight", "Stage brightness", 1, 0, 2), num("castLight", "Cast brightness", 1, 0, 2),
      p("castTint", "Cast tint", "color", "#ffffff"), p("matchStage", "Match stage light", "bool", true),
    ]],
    ["Fog", [p("fogColor", "Fog colour", "color", null, { auto: true }), num("fogDistance", "Fog distance", 1, 0.1, 8, 0.05)]],
    ["Direction", [p("camera", "Live camera", "ref", "", { of: "camera" }), num("bpm", "Tempo without music", 120, 40, 220, 1, { unit: " BPM", key: false })]],
  ] },
  fx: { label: "Stage effects", icon: "fx", single: true, groups: [
    ["Show", [
      p("on", "Enable effects", "bool", true), num("intensity", "Intensity", 0.8, 0, 1.5),
      p("colorA", "Main colour", "color", FX_COLORS[0]), p("colorB", "Second colour", "color", FX_COLORS[1]),
      p("pairFrom", "Colours at first", "text", FX_COLORS.join(""), { key: false, own: true }), // (the concert effects keep their own pink and cyan while the two are still these)
      p("room", "Glow style", "enum", "auto", { options: [["auto", "Auto"], ["dark", "Dark stage"], ["light", "Bright stage"]] }),
      p("follow", "Follow umas", "bool", true), pos("position", "Centre", [0, 0, 0], { when: v => !v("follow") }), num("size", "Size", 1, 0.3, 4),
      p("hit", "Drop hit", "event", false, { event: true, hint: "Triggers drop effects at each keyframe" }),
    ]],
    ["Classic", FX.slice(0, 7).flatMap(([k, label, tint]) => fxProps(k, label, tint, ["floor", "spots", "outline"].includes(k)))
      .concat([num("spotCount", "Spotlight count", 3, 1, 6, 1, { whole: true })])],
    ["Concert", FX.slice(7).flatMap(([k, label, tint]) => fxProps(k, label, tint, false)).concat([num("crowdLevel", "Crowd size", 3, 1, 5, 1, { whole: true })])],
    ["Extras", [p("disco", "Disco ball", "bool", false), p("festive", "Snow and tree", "bool", false)]],
  ] },
  post: { label: "Picture", icon: "screen", single: true, groups: [
    ["Grade", [
      num("exposure", "Exposure", 0, -2, 2), num("contrast", "Contrast", 1, 0, 2), num("saturation", "Saturation", 1, 0, 2),
      num("temperature", "Warmth", 0, -1, 1), num("hue", "Hue shift", 0, -180, 180, 1, { unit: "°" }),
    ]],
    ["Lens", [
      num("glow", "Glow", 0, 0, 1), num("vignette", "Vignette", 0, 0, 1), num("split", "Colour split", 0, 0, 1),
      num("blur", "Blur", 0, 0, 1), num("grain", "Film grain", 0, 0, 1), num("pixelate", "Pixelate", 0, 0, 1),
    ]],
    ["Frame", [num("bars", "Cinema bars", 0, 0, 0.4), p("fadeColor", "Fade to", "color", "#000000"), num("fade", "Fade", 0, 0, 1)]],
  ] },
  uma: { label: "Uma", icon: "uma", clips: true, groups: [
    ["Uma", [p("model", "Outfit", "asset", "", { asset: "uma" }), visible]],
    // (On Rotation's own line, once she has somewhere to go.)
    ["Transform", [pos(), rot(), p("facePath", "Face path direction", "bool", false, { beside: true, when: (v, o) => v("facePath") || o.tracks.facePath?.length > 0 || o.tracks.position?.length > 1 }),
      num("size", "Size", 1, 0.05, 10, 0.01, { slider: false }), p("stretch", "Stretch", "vec3", [1, 1, 1], { step: 0.01, min: 0.1, max: 10 })]],
    ["Singing", [p("sing", "Sing along to", "ref", "", { of: "sound" }), num("singAmount", "Mouth opening", 1, 0.2, 2, 0.01, { when: v => v("sing") })]],
    ["Face", [p("expression", "Expression", "enum", "Auto", { options: "faces" }), p("eyes", "Eyes", "enum", "Auto", { options: "faces" }), p("mouth", "Mouth", "enum", "Auto", { options: "faces" })]],
    ["Look at", [p("look", "Look at", "ref", "", { of: "look" }), num("lookAmount", "Strength", 1, 0, 1)]],
    ["Appearance", [num("light", "Brightness", 1, 0, 2), p("tint", "Tint", "color", "#ffffff"), num("glow", "Outline glow", 0, 0, 1), p("glowColor", "Glow colour", "color", "#ff4fa0"),
      p("ears", "Ears", "bool", true), num("earSize", "Ear size", 1, 0.5, 8), p("tail", "Tail", "bool", true), p("cloth", "Hair and cloth physics", "bool", true, { key: false }),
      p("idle", "Idle pose", "enum", "standing-idle", { key: false, options: [["standing-idle", "Standing"], ["sitting-idle", "Sitting"], ["none", "Rest pose"]] })]],
  ] },
  prop: { label: "Prop", icon: "prop", groups: [
    ["Prop", [p("model", "Prop", "asset", "", { asset: "prop" }), visible]],
    ["Transform", [pos(), rot(), num("size", "Size", 1, 0.05, 20, 0.01, { slider: false }), p("stretch", "Stretch", "vec3", [1, 1, 1], { step: 0.01, min: 0.1, max: 10 })]],
    ["Hold", [p("attach", "Held by", "ref", "", { of: "bone" }), num("spin", "Spin", 0, -720, 720, 1, { unit: "°/s", key: false })]],
  ] },
  // A video (or a picture) on a flat or curved screen, standing on the stage like a prop. Its clips are what's on it.
  video: { label: "Screen", icon: "video", clips: true, groups: [
    ["Transform", [pos(), rot(), num("size", "Size", 1.6, 0.05, 60, 0.01, { unit: " m", slider: false }), p("stretch", "Stretch", "vec3", [1, 1, 1], { step: 0.01, min: 0.1, max: 10 })]], // (its size is how tall it is)
    ["Screen", [num("opacity", "Opacity", 1, 0, 1), num("light", "Brightness", 1, 0, 2), num("curve", "Curve", 0, -1, 1), num("volume", "Volume", 1, 0, 2), visible]],
    ["Remove colour", cutProps()],
  ] },
  // One of the show's own pieces, standing by itself (showpiece.js). `taken`: the tree that's taken over from the effects' own.
  set: { label: "Stage piece", icon: "fx", groups: [
    ["Stage piece", [p("what", "Type", "enum", "tiles", { key: false, options: SET_KINDS }), visible, num("strength", "Strength", 1, 0, 1.5, 0.01, { when: v => glows(v("what")) }), p("color", "Colour", "color", null, { auto: true, when: v => glows(v("what")) }), p("taken", "Taken", "bool", false, { key: false, own: true })]],
    ["Transform", [pos(), rot(), num("size", "Size", 1, 0.05, 20, 0.01, { slider: false }), p("stretch", "Stretch", "vec3", [1, 1, 1], { step: 0.01, min: 0.1, max: 10 })]],
  ] },
  // A bit of the stage's own model, taken out to be moved (scenery.js). `copy`: another of it, the first staying where it was.
  piece: { label: "Scenery", icon: "chair", groups: [
    ["Scenery", [visible, p("stage", "Stage", "text", "", { key: false, own: true }), p("from", "From", "text", "", { key: false, own: true }), num("reach", "Amount", 1, 0, 6, 1, { key: false, own: true, whole: true }), p("copy", "Copy", "bool", false, { key: false, own: true })]],
    ["Transform", [pos(), rot(), num("size", "Size", 1, 0.05, 20, 0.01, { slider: false }), p("stretch", "Stretch", "vec3", [1, 1, 1], { step: 0.01, min: 0.1, max: 10 })]],
  ] },
  // (`target` and `roll` are one Rotation in the panel: camera-turn.js.)
  camera: { label: "Camera", icon: "camera", groups: [
    ["Camera", [pos("position", "Position", [0, 0.75, 4]), pos("target", "Rotation", [0, 0.6, 0], { turn: true, curve: "Look at" }), num("fov", "Field of view", 30, 5, 120, 0.5, { unit: "°" }), num("roll", "Roll", 0, -1080, 1080, 0.5, { unit: "°", own: true })]],
    // (Its parts: tracking.js. trackFrom and trackFar are where the target was, and how far off, when what needs them was set.)
    ["Track target", [
      p("follow", "Target", "ref", "", { of: "follow" }),
      p("followMode", "Movement", "enum", "aim", { options: [["aim", "Turn"], ["ride", "Move with"]], tiles: true, when: v => v("follow") }),
      p("followPart", "Aim at", "enum", "body", { options: PARTS, when: v => v("follow") }),
      p("trackAcross", "Across floor", "bool", true, { key: false, when: v => v("follow") }), p("trackUp", "Up and down", "bool", true, { key: false, when: v => v("follow") }),
      p("trackSize", "Keep same size", "bool", false, { key: false, hint: "Zoom in or out to keep the target the same size on screen", when: v => v("follow") && v("followMode") !== "ride" }),
      pos("aimOffset", "Aim offset", [0, 0, 0], { when: v => v("follow") }),
      p("trackFrom", "From", "vec3", [0, 0, 0], { step1: true, own: true, quiet: true }), num("trackFar", "Distance", 0, 0, 1000, 0.01, { step1: true, own: true, quiet: true }), // (step1: no in-between; quiet: no row for its keys)
    ]],
    ["Camera shake", [ // (shake.js)
      p("shakeKind", "Style", "enum", "handheld", { options: SHAKES }), num("shake", "Strength", 0, 0, 1), num("shakeSpeed", "Speed", 1, 0.1, 5, 0.05),
      num("beatShake", "Beat strength", 0, 0, 1), p("beatKind", "Beat style", "enum", "kick", { options: BEAT_SHAKES, when: toBeat }), p("beatOn", "Shake on", "enum", "beat", { options: BEAT_WHEN, when: toBeat }),
      num("beatSense", "Sensitivity", 0.6, 0, 1, 0.01, { hint: "Turn it down to shake only on strong beats, or up to include quieter ones.", when: (v, o) => toBeat(v, o) && (v("beatOn") !== "drop" || o.tracks.beatOn?.length > 0) }),
    ]],
  ] },
  light: { label: "Light", icon: "light", groups: [
    ["Light", [p("kind", "Type", "enum", "spot", { key: false, options: [["point", "Point"], ["spot", "Spot"], ["sun", "Sun"]] }), p("on", "Enabled", "bool", true),
      p("color", "Colour", "color", "#ffd9ec"), num("intensity", "Strength", 1.2, 0, 6), pos("position", "Position", [1.5, 2.6, 2]),
      pos("target", "Point at", [0, 0.5, 0], { when: v => v("kind") !== "point" }), num("range", "Range", 8, 0.5, 40, 0.1, { when: v => v("kind") !== "sun" }),
      num("angle", "Cone", 32, 4, 85, 0.5, { unit: "°", when: v => v("kind") === "spot" }), num("soft", "Soft edge", 0.5, 0, 1, 0.01, { when: v => v("kind") === "spot" }),
      num("beam", "Visible beam", 0.25, 0, 1, 0.01, { when: v => v("kind") === "spot" })]],
    ["Lights up", [p("onCast", "Umas and props", "bool", true, { key: false }), p("onStage", "Stage", "bool", true, { key: false }), num("strobe", "Strobe on the beat", 0, 0, 1)]],
  ] },
  jukebox: { label: "Jukebox", icon: "jukebox", single: true, clips: true, groups: [
    ["Jukebox", [visible, num("volume", "Volume", 1, 0, 2)]],
    ["Transform", [pos("position", "Position", [-0.6, 0, -0.35]), rot([0, 28, 0]), num("size", "Size", 1, 0.05, 10, 0.01, { slider: false })]],
    ["Lamp and notes", [
      p("lampMode", "Lamp", "enum", "colour", { options: [["colour", "One colour"], ["rainbow", "Rainbow"], ["off", "Off"]] }), p("lamp", "Lamp colour", "color", "#ff6fb5", { when: v => v("lampMode") === "colour" }),
      p("notes", "Music notes", "bool", true), p("noteMode", "Note style", "enum", "colour", { options: [["colour", "One colour"], ["rainbow", "Rainbow"]] }), p("noteColor", "Note colour", "color", "#3a7bff", { when: v => v("noteMode") === "colour" }),
    ]],
  ] },
  audio: { label: "Sound", icon: "audio", clips: true, groups: [["Sound", [num("volume", "Volume", 1, 0, 2)]]] },
  text: { label: "Text", icon: "text", groups: [
    ["Text", [p("text", "Text", "text", "Umapyoi!"), p("font", "Font", "enum", "display", { options: [["display", "Umadle"], ["sans", "Sans"], ["serif", "Serif"], ["round", "Rounded"], ["mono", "Typewriter"]] }),
      p("bold", "Bold", "bool", true), p("align", "Alignment", "enum", "center", { options: [["left", "Left"], ["center", "Centre"], ["right", "Right"]] }),
      p("color", "Colour", "color", "#ffffff"), p("stroke", "Outline", "color", "#b02266", { auto: true }), num("strokeWidth", "Outline width", 0.11, 0, 0.5)]],
    ["Place", overlayProps(12)],
  ] },
  // A video laid over the picture. Its clips are what's in it, as on a screen.
  layer: { label: "Video overlay", icon: "video", clips: true, groups: [["Video", [num("volume", "Volume", 1, 0, 2)]], ["Place", overlayProps(40)], ["Remove colour", cutProps()]] },
  image: { label: "Picture overlay", icon: "image", groups: [["Picture", [p("image", "File", "asset", "", { asset: "image" })]], ["Place", overlayProps(40)]] },
};
function fxProps(k, label, tint, on) {
  return [p(k, label, "bool", on, { fx: "switch" }), num(k + "Level", `${label}: strength`, 1, 0, 1.5, 0.01, { fx: "level", when: v => v(k), short: "Strength" }),
    tint && p(k + "Color", `${label}: colour`, "color", null, { auto: true, fx: "color", when: v => v(k), short: "Colour" })].filter(Boolean);
}
function cutProps() {
  return [p("cut", "Colour", "color", null, { auto: true }), num("cutRange", "Colour range", 0.35, 0, 1, 0.01, { when: v => v("cut") }), num("cutSoft", "Soft edges", 0.15, 0, 1, 0.01, { when: v => v("cut") })];
}
function overlayProps(size) {
  return [visible, num("x", "X position", 50, -50, 150, 0.1, { unit: "%", slider: false }), num("y", "Y position", size === 12 ? 82 : 50, -50, 150, 0.1, { unit: "%", slider: false }),
    num("size", "Size", size, 0.5, 300, 0.1, { unit: "%", slider: false }), num("angle", "Rotation", 0, -720, 720, 0.5, { unit: "°", slider: false }), num("opacity", "Opacity", 1, 0, 1)];
}

export const defsOf = {};
export const defMap = {};
for (const [type, T] of Object.entries(TYPES)) {
  defsOf[type] = T.groups.flatMap(([, list]) => list);
  defMap[type] = Object.fromEntries(defsOf[type].map(d => [d.path, d]));
}

// --- Easing -------------------------------------------------------------------------------------------
export const EASES = [["smooth", "Flowing"], ["ease", "Ease in and out"], ["linear", "Steady"], ["in", "Ease in"], ["out", "Ease out"], ["hold", "Hold until next keyframe"], ["back", "Overshoot"], ["bounce", "Bounce"], ["elastic", "Spring"]];
const EASE_NAMES = new Set(EASES.map(e => e[0]));
const bounce = x => {
  const n = 7.5625, d = 2.75;
  if (x < 1 / d) return n * x * x;
  if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75;
  if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375;
  return n * (x -= 2.625 / d) * x + 0.984375;
};
function bezier([x1, y1, x2, y2], x) {
  let u = x;
  for (let i = 0; i < 8; i++) {
    const at = 3 * u * (1 - u) ** 2 * x1 + 3 * u * u * (1 - u) * x2 + u ** 3 - x;
    const slope = 3 * (1 - u) ** 2 * x1 + 6 * u * (1 - u) * (x2 - x1) + 3 * u * u * (1 - x2);
    if (Math.abs(at) < 1e-5 || Math.abs(slope) < 1e-6) break;
    u = clamp(u - at / slope, 0, 1);
  }
  return 3 * u * (1 - u) ** 2 * y1 + 3 * u * u * (1 - u) * y2 + u ** 3;
}
export function ease(e, x) {
  if (Array.isArray(e)) return bezier(e, x);
  switch (e) {
    case "linear": return x;
    case "in": return x * x * x;
    case "out": return 1 - (1 - x) ** 3;
    case "hold": return x >= 1 ? 1 : 0;
    case "back": { const c = 1.70158, k = x - 1; return 1 + (c + 1) * k ** 3 + c * k * k; }
    case "bounce": return bounce(x);
    case "elastic": return x <= 0 ? 0 : x >= 1 ? 1 : 2 ** (-9 * x) * Math.sin((x * 10 - 0.75) * 2 * Math.PI / 3) + 1;
    default: return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2; // ease, and smooth where there's no curve to follow
  }
}
const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const lin = v => (v / 255) ** 2.2, unlin = v => Math.round(255 * clamp(v, 0, 1) ** (1 / 2.2));
export function mixColor(a, b, k) {
  if (!a || !b) return k < 0.5 ? a : b;
  const A = hex(a), B = hex(b);
  return "#" + A.map((x, i) => unlin(lin(x) + (lin(B[i]) - lin(x)) * k).toString(16).padStart(2, "0")).join("");
}
export const EPS = 1e-4;
// A curve cut in two at x (0 to 1), as two that make the same shape between them; null where it isn't one curve.
const CURVES = { linear: [1 / 3, 1 / 3, 2 / 3, 2 / 3], ease: [0.65, 0, 0.35, 1], in: [0.32, 0, 0.67, 0], out: [0.33, 1, 0.68, 1], back: [0.34, 1.56, 0.64, 1] };
export function splitEase(e, x) {
  if (e === "linear") return ["linear", "linear"];
  const c = Array.isArray(e) ? e : CURVES[e];
  if (!c) return null;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) { const u = (lo + hi) / 2; if (3 * u * (1 - u) ** 2 * c[0] + 3 * u * u * (1 - u) * c[2] + u ** 3 < x) lo = u; else hi = u; }
  const mix = (p, q) => [p[0] + (q[0] - p[0]) * lo, p[1] + (q[1] - p[1]) * lo], [A, B, C, D] = [[0, 0], [c[0], c[1]], [c[2], c[3]], [1, 1]], ab = mix(A, B), bc = mix(B, C), cd = mix(C, D), l = mix(ab, bc), r = mix(bc, cd), m = mix(l, r);
  const fit = (p, q, a, b) => { const w = q[0] - p[0], h = q[1] - p[1]; return w < 1e-6 || Math.abs(h) < 1e-4 ? "linear" : [(a[0] - p[0]) / w, (a[1] - p[1]) / h, (b[0] - p[0]) / w, (b[1] - p[1]) / h].map((n, i) => round(i % 2 ? clamp(n, -0.6, 1.8) : clamp(n, 0, 1))); };
  return [fit(A, m, ab, l), fit(m, D, r, cd)];
}
// The last key at or before t (-1: none).
export function keyBefore(track, t) {
  let lo = 0, hi = track.length - 1, at = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (track[m].t <= t + EPS) { at = m; lo = m + 1; } else hi = m - 1; }
  return at;
}
export const keyAt = (track, t, within = EPS) => track?.find(k => Math.abs(k.t - t) <= within) ?? null;
// Flowing keys follow one curve through all their neighbours (zero speed at the first and last).
function flow(track, i, x, get) {
  const a = track[i], b = track[i + 1], span = b.t - a.t;
  const slope = j => { const k = track[j - 1], n = track[j + 1]; return !k || !n ? 0 : (get(n) - get(k)) / (n.t - k.t); };
  const p0 = get(a), p1 = get(b), m0 = slope(i) * span, m1 = slope(i + 1) * span, x2 = x * x, x3 = x2 * x;
  return (2 * x3 - 3 * x2 + 1) * p0 + (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) * p1 + (x3 - x2) * m1;
}
export function sample(track, def, t) {
  const i = keyBefore(track, t);
  if (i < 0) return track[0].v;
  const a = track[i], b = track[i + 1];
  if (!b || isStep(def) || a.e === "hold") return a.v;
  const x = clamp((t - a.t) / Math.max(b.t - a.t, 1e-6), 0, 1);
  if (a.p?.length && def.type === "vec3") return alongPath(a, b, a.e === "smooth" ? ease("ease", x) : ease(a.e, x));
  if (def.type === "color") return mixColor(a.v, b.v, clamp(ease(a.e, x), 0, 1));
  if (a.e === "smooth") return def.type === "vec3" ? [0, 1, 2].map(c => flow(track, i, x, k => k.v[c])) : flow(track, i, x, k => k.v);
  const k = ease(a.e, x);
  return def.type === "vec3" ? a.v.map((v, c) => v + (b.v[c] - v) * k) : a.v + (b.v - a.v) * k;
}
// A path drawn between two position keys: a curve through its points, walked at an even pace (the easing's on top).
const paths = new WeakMap(); // key -> { sig, at: [[x, y, z, how far along]], length }
export function pathOf(a, b) {
  const pts = [a.v, ...a.p, b.v], sig = pts.join();
  let P = paths.get(a);
  if (P?.sig === sig) return P;
  const at = [[...pts[0], 0]], N = 14;
  for (let i = 0; i + 1 < pts.length; i++) {
    const p1 = pts[i], p2 = pts[i + 1], p0 = pts[i - 1] ?? p1.map((n, c) => 2 * n - p2[c]), p3 = pts[i + 2] ?? p2.map((n, c) => 2 * n - p1[c]);
    // Centripetal Catmull-Rom: no loops or overshoot where points are close together.
    const gap = (u, v) => Math.max(1e-4, Math.sqrt(Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]))), t1 = gap(p0, p1), t2 = t1 + gap(p1, p2), t3 = t2 + gap(p2, p3);
    for (let k = 1; k <= N; k++) {
      const t = t1 + (t2 - t1) * k / N, mix = (u, v, s, e) => u.map((n, c) => n + (v[c] - n) * (t - s) / (e - s));
      const A1 = mix(p0, p1, 0, t1), A2 = mix(p1, p2, t1, t2), A3 = mix(p2, p3, t2, t3), q = mix(mix(A1, A2, 0, t2), mix(A2, A3, t1, t3), t1, t2), z = at.at(-1);
      at.push([...q, z[3] + Math.hypot(q[0] - z[0], q[1] - z[1], q[2] - z[2])]);
    }
  }
  P = { sig, at, length: at.at(-1)[3] };
  paths.set(a, P);
  return P;
}
function alongPath(a, b, k) {
  const { at, length } = pathOf(a, b), want = clamp(k, 0, 1) * length;
  let lo = 0, hi = at.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (at[m][3] <= want) lo = m; else hi = m; }
  const p = at[lo], q = at[hi], f = (want - p[3]) / Math.max(q[3] - p[3], 1e-9);
  return [0, 1, 2].map(c => p[c] + (q[c] - p[c]) * f);
}
// A key put down part-way along a path: the points before it stay with the path's start, the rest go on from the new key.
export function splitPath(a, b, x) {
  const { at, length } = pathOf(a, b), want = clamp(a.e === "smooth" ? ease("ease", x) : ease(a.e, x), 0, 1) * length;
  const before = a.p.filter((_, i) => at[(i + 1) * 14][3] < want - 0.02), after = a.p.filter((_, i) => at[(i + 1) * 14][3] > want + 0.02);
  return [before, after];
}
const FALLBACK = { type: "num", def: 0 };
export function valueOf(obj, path, t) {
  const def = defMap[obj.type]?.[path] ?? FALLBACK, track = obj.tracks[path];
  let v = track?.length ? sample(track, def, t) : obj.props[path];
  if (v === undefined) v = def.def;
  if (def.type === "num") { if (def.whole) v = Math.round(v); if (def.min !== undefined) v = clamp(v, def.min, def.max); }
  return v;
}

// --- Making things ------------------------------------------------------------------------------------
export function newObject(type, name, props = {}, extra = {}) {
  return { id: uid(type[0]), type, name: name ?? TYPES[type].label, plate: null, hidden: false, locked: false, open: false, props, tracks: {}, clips: [], ...extra };
}
// kinds: "dance", "emote", "pose", "hold", "ragdoll" (an uma's), "sound" (jukebox and sound tracks'), "video" (a screen's).
// The hands and feet that can be held somewhere (holds.js).
export const LIMBS = [["Wrist_L", "Left hand"], ["Wrist_R", "Right hand"], ["Ankle_L", "Left foot"], ["Ankle_R", "Right foot"]];
// The rows of their own an uma's clips can have (a clip's `limb`), under her moves.
export const LANES = [...LIMBS, ["ragdoll", "Ragdoll"]];
export function newClip(kind, start, duration, extra = {}) {
  const base = { id: uid("k"), kind, start: round(start), duration: round(duration) };
  // to: a prop's id, or "" for a spot in the world. at, q: where, from there. follow: her body goes along when it's out of reach.
  if (kind === "hold") return { ...base, limb: "Wrist_L", to: "", at: [0, 0, 0], q: [0, 0, 0, 1], shape: "", follow: false, blendIn: 0.2, blendOut: 0.2, ...extra };
  // push, lift: metres a second as it starts. turn: which way, in degrees from the way she faces. (limp.js)
  if (kind === "ragdoll") return { ...base, limb: "ragdoll", push: 0, turn: 0, lift: 0, blendIn: 0.15, blendOut: 0.5, ...extra };
  if (kind === "pose") return { ...base, name: "Pose", tall: false, blendIn: 0.3, blendOut: 0.3, keys: [], ...extra };
  if (kind === "video") return { ...base, media: null, offset: 0, speed: 1, loop: false, volume: 1, fadeIn: 0, fadeOut: 0, ...extra };
  if (kind === "sound") return { ...base, song: null, media: null, offset: 0, loop: true, volume: 1, fadeIn: 0, fadeOut: 0, ...extra };
  // stride: her steps keep to the ground she covers. face: she turns the way she's going (turnBack: and back again after).
  return { ...base, ref: "", speed: 1, offset: 0, sync: kind === "dance", loop: true, mirror: false, blendIn: 0.3, blendOut: 0.3, ...(kind === "emote" ? { stride: false, face: false, turnBack: true } : {}), ...extra };
}
export function newScene(name = "Scene 1", duration = 30) {
  const cam = newObject("camera", "Camera 1", { position: [0, 0.75, 4], target: [0, 0.55, 0] });
  return { id: uid("s"), name, duration, markers: [], range: null, thumb: null,
    objects: [cam, newObject("scene", "Stage", { camera: cam.id }, { id: "scene" }), newObject("fx", "Stage effects", { on: false }, { id: "fx" }), newObject("post", "Picture", {}, { id: "post" }), newObject("jukebox", "Jukebox", {}, { id: "jukebox" })] };
}
export const JOINS = [["cut", "Cut"], ["dissolve", "Dissolve"], ["fade", "Fade through black"], ["white", "Fade through white"], ["wipe", "Wipe"], ["slide", "Slide"], ["push", "Push up"], ["circle", "Circle"], ["zoom", "Zoom"]];
export const newShot = (scene, extra = {}) => ({ id: uid("f"), scene, from: null, to: null, join: "cut", joinTime: 0.5, skip: false, ...extra });
export function newProject({ name = "Untitled", width = 1920, height = 1080, fps = 30, duration = 30 } = {}) {
  const now = Date.now(), first = newScene("Scene 1", duration);
  return bindScene({ app: "umadle-studio", v: VERSION, id: uid("p") + uid(), name, created: now, modified: now,
    settings: { width, height, fps }, scenes: [first], scene: first.id, film: [newShot(first.id)], media: {} }); // (its creator calls renumber when everything's in)
}
export const sceneOf = (project, id = project.scene) => project.scenes.find(s => s.id === id) ?? project.scenes[0];
// The open scene's parts, on the project itself. Not enumerable, so they're never saved twice.
export function bindScene(project) {
  const open = () => sceneOf(project), link = (on, key) => Object.defineProperty(on, key, { get: () => open()[key], set(v) { open()[key] = v; }, enumerable: false, configurable: true });
  for (const key of ["objects", "markers", "range"]) link(project, key);
  link(project.settings, "duration");
  return project;
}
// How long a shot is, and the part of its scene it shows.
export function shotSpan(project, shot) {
  const s = sceneOf(project, shot.scene), a = clamp(shot.from ?? 0, 0, Math.max(0, s.duration - 0.05));
  return [a, clamp(shot.to ?? s.duration, a + 0.05, s.duration)];
}
export const playing = project => project.film.filter(f => !f.skip);
export const filmLength = project => playing(project).reduce((n, f) => { const [a, b] = shotSpan(project, f); return n + b - a; }, 0);
// A new object takes the next bracket colour nobody's wearing (or the least worn), and keeps it.
export function renumber(project) {
  const worn = PLATES.map((_, i) => project.objects.filter(o => o.plate === i).length);
  for (const o of project.objects) if (o.plate === null) { o.plate = worn.indexOf(Math.min(...worn)); worn[o.plate]++; }
}
export const lineOf = plate => PLATES[plate]?.line ?? PLATES[plate]?.bg ?? "#ffffff";
export const showsVideo = o => o?.type === "video" || o?.type === "layer"; // (a screen on the stage, or one over the picture)
export const isOverlay = o => o?.type === "text" || o?.type === "image" || o?.type === "layer";
export const heard = c => c.kind === "sound" || c.kind === "video"; // (a video may have sound)
export const findObject = (project, id) => project.objects.find(o => o.id === id) ?? null;
export const umasOf = project => project.objects.filter(o => o.type === "uma");
export const endOf = clip => clip.start + clip.duration;
// An uma's model value: "mini:1001 Special Week - ..." or "tall:...".
export const readModel = v => { const m = /^(mini|tall):(.+)$/.exec(v ?? ""); return m ? { tall: m[1] === "tall", outfit: m[2] } : null; };

// --- Checking a project from a file, or an older version ----------------------------------------------
const str = (v, max = 200) => typeof v === "string" ? v.slice(0, max) : "";
const fin = (v, d, a = -1e6, b = 1e6) => Number.isFinite(v) ? clamp(v, a, b) : d;
const idOk = v => typeof v === "string" && /^[\w-]{1,40}$/.test(v);
function cleanValue(def, v) {
  switch (def.type) {
    case "num": return Number.isFinite(v) ? clamp(v, def.min ?? -1e6, def.max ?? 1e6) : undefined;
    case "vec3": return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.map(n => clamp(n, def.min ?? -1e5, def.max ?? 1e5)) : undefined;
    case "color": return v === null && def.auto ? null : typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined;
    case "bool": case "event": return typeof v === "boolean" ? v : undefined;
    case "enum": return typeof v === "string" && (!Array.isArray(def.options) || def.options.some(o => o[0] === v)) ? v.slice(0, 60) : undefined;
    default: return typeof v === "string" ? v.slice(0, 400) : undefined;
  }
}
const cleanEase = e => EASE_NAMES.has(e) ? e : Array.isArray(e) && e.length === 4 && e.every(Number.isFinite) ? [clamp(e[0], 0, 1), clamp(e[1], -3, 4), clamp(e[2], 0, 1), clamp(e[3], -3, 4)] : "ease";
function cleanPoseKey(k) {
  if (!k || typeof k.bones !== "object" || !k.bones) return null;
  const bones = {};
  for (const [name, row] of Object.entries(k.bones).slice(0, 200)) {
    if (!/^\w{1,40}$/.test(name) || !Array.isArray(row) || ![4, 7, 10].includes(row.length) || !row.every(n => Number.isFinite(n) && Math.abs(n) < 1000)) continue;
    if (Math.hypot(...row.slice(0, 4)) < 1e-3) continue;
    bones[name] = row.slice();
  }
  return { t: fin(k.t, 0, 0), e: cleanEase(k.e), bones };
}
function cleanClip(c, type) {
  if (!c || typeof c !== "object") return null;
  const kinds = type === "uma" ? ["dance", "emote", "pose", "hold", "ragdoll"] : showsVideo({ type }) ? ["video"] : ["sound"];
  if (!kinds.includes(c.kind)) return null;
  const out = newClip(c.kind, fin(c.start, 0, 0, 36000), fin(c.duration, 1, 0.02, 36000));
  if (idOk(c.id)) out.id = c.id;
  for (const [k, d] of Object.entries(out)) {
    if (["id", "kind", "start", "duration", "keys", "at", "q"].includes(k) || c[k] === undefined) continue;
    if (typeof d === "number") out[k] = fin(c[k], d, k === "offset" ? -36000 : 0, 36000);
    else if (typeof d === "boolean") out[k] = !!c[k];
    else out[k] = c[k] === null ? null : str(c[k], 300);
  }
  if (c.kind === "pose") out.keys = (Array.isArray(c.keys) ? c.keys.slice(0, 5000) : []).map(cleanPoseKey).filter(Boolean).sort((a, b) => a.t - b.t);
  else if (c.kind === "hold") {
    if (!LIMBS.some(l => l[0] === out.limb)) return null;
    for (const [k, n] of [["at", 3], ["q", 4]]) if (Array.isArray(c[k]) && c[k].length === n && c[k].every(Number.isFinite)) out[k] = c[k].map(x => clamp(x, -1e6, 1e6));
    if (Math.hypot(...out.q) < 0.1) out.q = [0, 0, 0, 1];
  } else if (c.kind === "ragdoll") {
    out.limb = "ragdoll"; out.push = clamp(out.push, 0, 9); out.lift = clamp(out.lift, 0, 9); out.turn = clamp(fin(c.turn, 0, -180, 180), -180, 180);
  } else if (c.kind !== "sound") out.speed = clamp(out.speed || 1, 0.05, 10);
  if (typeof c.name === "string") out.name = c.name.slice(0, 80);
  return out;
}
function cleanScene(raw, i) {
  const out = { id: idOk(raw.id) ? raw.id : uid("s"), name: str(raw.name, 80) || `Scene ${i + 1}`, duration: fin(raw.duration, 30, 0.5, 3600),
    markers: (Array.isArray(raw.markers) ? raw.markers.slice(0, 500) : []).filter(m => Number.isFinite(m?.t)).map(m => ({ id: uid("m"), t: Math.max(0, m.t), name: str(m.name, 60) })),
    range: Array.isArray(raw.range) && raw.range.length === 2 && raw.range.every(Number.isFinite) && raw.range[1] > raw.range[0] ? raw.range.slice() : null,
    thumb: typeof raw.thumb === "string" && raw.thumb.length < 60000 && /^data:image\/(webp|png|jpeg);base64,[\w+/=]+$/.test(raw.thumb) ? raw.thumb : null, objects: [] };
  const seen = new Set();
  for (const o of (Array.isArray(raw.objects) ? raw.objects : []).slice(0, 1000)) {
    const T = TYPES[o?.type];
    if (!T || !idOk(o.id) || seen.has(o.id) || (T.single && out.objects.some(x => x.type === o.type))) continue;
    seen.add(o.id);
    const obj = newObject(o.type, str(o.name, 80) || T.label, {}, { id: o.id, hidden: !!o.hidden, locked: !!o.locked, open: !!o.open, plate: Math.round(fin(o.plate, 0, 0, 7)) });
    for (const d of defsOf[o.type]) {
      const v = cleanValue(d, o.props?.[d.path]);
      if (v !== undefined) obj.props[d.path] = v;
      const keys = d.key && Array.isArray(o.tracks?.[d.path]) ? o.tracks[d.path].slice(0, 20000) : [];
      const track = keys.map(k => {
        const key = { t: fin(k?.t, 0, 0, 36000), v: cleanValue(d, k?.v), e: cleanEase(k?.e) }, p = d.type === "vec3" && Array.isArray(k?.p) ? k.p.slice(0, 200).map(x => cleanValue(d, x)).filter(Boolean) : [];
        return p.length ? { ...key, p } : key;
      }).filter(k => k.v !== undefined).sort((a, b) => a.t - b.t);
      if (track.length) obj.tracks[d.path] = track;
    }
    if (T.clips) obj.clips = (Array.isArray(o.clips) ? o.clips.slice(0, 2000) : []).map(c => cleanClip(c, o.type)).filter(Boolean);
    out.objects.push(obj);
  }
  for (const [type, id] of [["scene", "scene"], ["fx", "fx"], ["post", "post"], ["jukebox", "jukebox"]]) {
    if (!out.objects.some(o => o.type === type)) out.objects.push(newObject(type, TYPES[type].label, type === "fx" ? { on: false } : {}, { id }));
  }
  if (!out.objects.some(o => o.type === "camera")) out.objects.unshift(newObject("camera", "Camera 1"));
  renumber(out);
  return out;
}
const JOIN_NAMES = new Set(JOINS.map(j => j[0]));
export function cleanProject(raw) {
  // Before scenes (version 1) a project was one scene, its parts on the project itself.
  const list = Array.isArray(raw?.scenes) ? raw.scenes : Array.isArray(raw?.objects) ? [{ id: "s1", name: "Scene 1", duration: raw.settings?.duration, markers: raw.markers, range: raw.range, objects: raw.objects }] : null;
  if (raw?.app !== "umadle-studio" || !list?.length) throw new Error("That isn't an Umadle Studio project.");
  if (raw.v > VERSION) throw new Error("This project was made in a newer version of Studio. Reload the page and try again.");
  const S = raw.settings ?? {}, scenes = [];
  for (const s of list.slice(0, 200)) if (s && typeof s === "object" && !scenes.some(x => x.id === s.id)) scenes.push(cleanScene(s, scenes.length));
  if (!scenes.length) throw new Error("That isn't an Umadle Studio project.");
  const has = id => scenes.some(s => s.id === id);
  const film = (Array.isArray(raw.film) ? raw.film.slice(0, 1000) : []).filter(f => has(f?.scene)).map(f => newShot(f.scene, { ...(idOk(f.id) ? { id: f.id } : {}), from: f.from === null ? null : fin(f.from, null, 0, 3600), to: f.to === null ? null : fin(f.to, null, 0, 3600), join: JOIN_NAMES.has(f.join) ? f.join : "cut", joinTime: fin(f.joinTime, 0.5, 0.1, 5), skip: !!f.skip }));
  for (const s of scenes) if (!film.some(f => f.scene === s.id)) film.push(newShot(s.id));
  const out = { app: "umadle-studio", v: VERSION, id: idOk(raw.id) ? raw.id : uid("p") + uid(), name: str(raw.name, 80) || "Untitled",
    created: fin(raw.created, Date.now(), 0, 1e14), modified: fin(raw.modified, Date.now(), 0, 1e14),
    settings: { width: Math.round(fin(S.width, 1920, 64, 7680)), height: Math.round(fin(S.height, 1080, 64, 7680)), fps: fin(S.fps, 30, 1, 240) },
    scenes, scene: has(raw.scene) ? raw.scene : scenes[0].id, film, media: {} };
  for (const [id, m] of Object.entries(raw.media ?? {}).slice(0, 500)) if (idOk(id) && m) out.media[id] = { name: str(m.name, 120), kind: ["image", "motion", "video"].includes(m.kind) ? m.kind : "audio", ...(m.tempo && Number.isFinite(m.tempo.bpm) ? { tempo: { bpm: clamp(m.tempo.bpm, 20, 400), offset: fin(m.tempo.offset, 0) } } : {}) };
  return bindScene(out);
}
// A move taken from a video is a dance whose id names its file: the file's id, or null for any other dance.
export const motionRef = id => `fn_user_${id}_loop`;
export const motionOf = ref => /^fn_user_(m[0-9a-f]{16})_loop$/.exec(ref ?? "")?.[1] ?? null;
// Every file a project needs that only this device has (its imports): { media ids }.
export function mediaUsed(project) {
  const used = new Set();
  for (const o of project.scenes.flatMap(s => s.objects)) {
    for (const c of o.clips) { if (c.media) used.add(c.media); if (motionOf(c.ref)) used.add(motionOf(c.ref)); }
    for (const d of defsOf[o.type]) if (d.asset === "image") for (const v of [o.props[d.path], ...(o.tracks[d.path] ?? []).map(k => k.v)]) if (v) used.add(v);
  }
  return used;
}
