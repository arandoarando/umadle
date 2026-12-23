// The Vertical short template: Agnes Tachyon stands on a crate and swats Manhattan Cafe on the head with a fly swatter,
// on every half beat of Entry of the Gladiators and twice as fast at the end of each phrase, for as long as the scene lasts.
import { newClip, newObject } from "./model.js?v=28ee42dd";

const SONG = "United States Marine Band - Entry of the Gladiators.mp3", BEAT = 0.48615, FIRST = 0.2322 + 3 * BEAT; // (its first downbeat)
// Tachyon's swatting arm and chest: raised, and landing on the middle, the right and the left of Cafe's head.
const POSES = {
  hit: {"Chest":[-0.1252,-0.1785,-0.084,0.9723],"Arm_L":[0.9715,0.2351,0.0293,0.0103],"Elbow_L":[-0.3238,-0.527,0.2214,0.7539],"Wrist_L":[0.4603,-0.0511,0.0977,0.8809]},
  up: {"Chest":[-0.1573,-0.2075,0.0843,0.9618],"Arm_L":[0.6057,0.5516,-0.2315,0.5246],"Elbow_L":[-0.2882,-0.1984,0.0594,0.9349],"Wrist_L":[0.5282,0.1753,-0.2618,0.7885]},
  hitR: {"Chest":[-0.1176,-0.1714,-0.121,0.9707],"Arm_L":[0.8794,0.3108,-0.1036,0.3453],"Elbow_L":[-0.1173,-0.5683,0.0776,0.8107],"Wrist_L":[0.5768,-0.0083,0.0117,0.8167]},
  hitL: {"Chest":[0.0943,-0.1539,-0.1147,0.9769],"Arm_L":[0.9799,0.1099,0.1415,-0.0883],"Elbow_L":[-0.5315,-0.3568,0.2576,0.7238],"Wrist_L":[0.3892,0.0547,-0.128,0.9106]},
  upL: {"Chest":[-0.1573,-0.2075,0.0843,0.9618],"Arm_L":[0.703,0.3872,-0.1316,0.5818],"Elbow_L":[-0.3148,-0.0169,0.0054,0.949],"Wrist_L":[0.5123,0.1275,-0.2051,0.8242]},
};
const DEG = Math.PI / 180, r4 = n => Math.round(n * 1e4) / 1e4;
const turn = (x, y, z) => { // a small turn, degrees
  const [a, b, c] = [x, y, z].map(d => d * DEG / 2), [cx, cy, cz, sx, sy, sz] = [Math.cos(a), Math.cos(b), Math.cos(c), Math.sin(a), Math.sin(b), Math.sin(c)];
  return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz].map(r4);
};

export function swat(p, { duration, song }) {
  const at = type => p.objects.find(o => o.type === type), scene = at("scene"), cam = at("camera"), juke = at("jukebox");
  const tachyon = newObject("uma", "Agnes Tachyon", { model: "mini:1032 Agnes Tachyon - Tach-nology", position: [-0.27, 0.56, -0.1], rotation: [0, 34, 0] });
  const cafe = newObject("uma", "Manhattan Cafe", { model: "mini:1025 Manhattan Cafe - Creeping Black", position: [0.19, 0, 0.06], rotation: [0, -8, 0] });
  const crate = newObject("prop", "Wooden Crate", { model: "wooden-crate", position: [-0.3, 0, -0.14], rotation: [0, 16, 0], size: 2.62 });
  const swatter = newObject("prop", "Fly Swatter", { model: "fly-swatter", attach: `${tachyon.id}|Hand_Attach_L`, position: [0, 0, -0.1], rotation: [90, 0, 0], size: 1.35 });
  p.objects.unshift(tachyon, cafe);
  p.objects.push(crate, swatter);
  juke.props.visible = false;
  juke.clips.push(newClip("sound", 0, duration, { song, offset: FIRST }));

  // Every swat: when it lands, how long till the next, and where.
  const swats = [];
  for (let beat = 0; beat * BEAT < Math.min(duration, 1200); beat++) {
    const n = beat % 16 >= 14 ? 4 : 2;
    for (let i = 0; i < n; i++) { const t = (beat + i / n) * BEAT; if (t < duration - 0.03) swats.push({ t, gap: BEAT / n, spot: ["hit", "hitR", "hit", "hitL"][(beat * 2 + i) % 4], quick: n === 4 }); }
  }
  const arm = [], head = [], squash = [], put = (list, t, rest) => { if (t < duration) list.push({ t: Math.round(t * 1e4) / 1e4, ...rest }); };
  swats.forEach(({ t, gap, spot, quick }, i) => {
    const next = swats[i + 1]?.spot ?? "hit", hop = quick ? 0.012 : 0.03, side = { hit: 0, hitR: 1, hitL: -1 }[spot];
    // Down for just over a frame, up, hang for a moment, then down hard.
    put(arm, t, { e: "hold", bones: POSES[spot] });
    put(arm, t + gap * 0.2, { e: "out", bones: POSES[spot] });
    put(arm, t + gap * 0.58, { e: "in", bones: { ...POSES[next === "hitL" ? "upL" : "up"] } });
    // Cafe's head goes with it and comes straight back.
    const k = quick ? 0.6 : 1;
    put(head, t, { e: "out", bones: { Head: turn(0, 0, 0), Neck: turn(0, 0, 0), Chest: turn(0, 0, 0) } });
    put(head, t + gap * 0.2, { e: "ease", bones: { Head: turn(side ? 5 * k : 13 * k, -side * 7 * k, side * -13 * k), Neck: turn(side ? 2 : 7 * k, 0, side * -5 * k), Chest: turn(4 * k, 0, side * -4 * k) } });
    put(head, t + gap * 0.72, { e: "ease", bones: { Head: turn(-4 * k, 0, side * 4 * k), Neck: turn(-2 * k, 0, 0), Chest: turn(-1, 0, 0) } });
    put(squash, t, { v: [1, 1, 1], e: "out" });
    put(squash, t + gap * 0.18, { v: side ? [1.05, 0.93, 1.05] : [1.08, 0.89, 1.08], e: "ease" });
    put(squash, t + gap * 0.6, { v: [0.98, 1.03, 0.98], e: "ease" });
  });
  // In stretches of 128 beats, as one clip only holds so many keys.
  const LONG = Math.round(128 * BEAT * 1e4) / 1e4;
  for (let from = 0; from < duration; from += LONG) for (const [who, name, keys] of [[tachyon, "Swat", arm], [cafe, "Swatted", head]]) {
    const part = keys.filter(k => k.t >= from - 1e-3 && k.t < from + LONG - 1e-3).map(k => ({ ...k, t: Math.max(0, r4(k.t - from)) }));
    if (part.length) who.clips.push(newClip("pose", from, Math.min(LONG, duration - from), { name, blendIn: 0, blendOut: 0, keys: part }));
  }
  cafe.tracks.stretch = squash;
  // One's more and more delighted, the other isn't.
  const third = duration / 3, faces = list => list.map((v, i) => ({ t: Math.round(i * third * 100) / 100, v, e: "hold" }));
  tachyon.tracks.expression = faces(["Confident", "Open Smile", "Beam"]);
  cafe.tracks.expression = faces(["Neutral", "Annoyed", "Dizzy"]);

  Object.assign(cam.props, { position: [0, 1.15, 4.95], target: [-0.09, 0.92, 0], fov: 25 });
  cam.tracks.position = [{ t: 0, v: [0, 1.15, 4.95], e: "ease" }, { t: duration, v: [-0.02, 1.15, 4.7], e: "hold" }];
  Object.assign(scene.props, { stage: "uma-classroom" });
}
export { SONG };
