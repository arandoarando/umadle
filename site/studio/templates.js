// What a new project can start from. Each builds a small, finished scene to change, out of the site's own umas,
// dances, songs and stages (picked afresh each time where it doesn't matter which).
import { dances, songs, umas } from "./library.js?v=04d8ef28";
import { newClip, newObject, newProject, renumber } from "./model.js?v=28ee42dd";
import { SONG, swat } from "./template-swat.js?v=7a7ed9ea";
import { WAVE } from "./template-pose.js?v=ce2b9cbc";

const pick = list => list[Math.floor(Math.random() * list.length)];
export const SHAPES = [["1920x1080", "Widescreen", 1920, 1080], ["1080x1920", "Vertical", 1080, 1920], ["1080x1080", "Square", 1080, 1080], ["1080x1350", "Portrait post", 1080, 1350], ["3840x2160", "4K", 3840, 2160], ["1280x720", "720p", 1280, 720]];
export const TEMPLATES = [
  { id: "basic", name: "Basic stage", about: "One chibi uma to direct", duration: 30, art: ["uma"] },
  { id: "dance", name: "Dance video", about: "Already moving to a song", duration: 20, art: ["dance"] },
  { id: "concert", name: "Concert", about: "Three umas in a live show", duration: 30, art: ["concert"] },
  { id: "short", name: "Vertical short", about: "Made for TikTok and Reels", duration: 30, shape: [1080, 1920], art: ["short"] },
  { id: "pose", name: "Pose animation", about: "A little wave you can edit", duration: 8, art: ["pose"] },
  { id: "empty", name: "Empty", about: "Just lights and a camera", duration: 30, art: [] },
];

export async function fromTemplate(id, { name, width, height, fps, duration }) {
  const T = TEMPLATES.find(t => t.id === id) ?? TEMPLATES[0], p = newProject({ name, width, height, fps, duration });
  const [U, D, S] = await Promise.all([umas(), dances(), songs()]), at = type => p.objects.find(o => o.type === type), tall = height > width;
  const cast = (n, size, { outfits = null } = {}) => {
    const pool = U.charas.filter(c => c[size].length), used = new Set(), made = [];
    while (made.length < n) { const c = pick(pool); if (used.has(c.id)) continue; used.add(c.id); const race = c[size].filter(m => outfits?.test(m)); made.push(newObject("uma", c.name, { model: `${size}:${pick(race.length ? race : c[size])}` })); }
    p.objects.unshift(...made);
    return made;
  };
  const dance = (size = "mini") => pick(D.list.filter(d => !d.user && d.source === "Original" && (size === "mini" || d.tall)) .concat(size === "tall" ? D.list.filter(d => !d.user && d.tall).slice(0, 40) : []));
  const song = () => pick(S.list), move = (o, ref, start = 0, len = duration) => o.clips.push(newClip("dance", start, len, { ref }));
  const cam = p.objects.find(o => o.type === "camera"), camera = (label, props) => { const c = newObject("camera", label, props); p.objects.splice(p.objects.indexOf(cam) + 1, 0, c); return c; };
  const scene = at("scene"), fx = at("fx"), juke = at("jukebox"), post = at("post");
  const hold = t => ({ t, e: "hold" });
  if (tall) Object.assign(cam.props, { position: [0, 0.7, 4.6], target: [0, 0.52, 0], fov: 24 });

  if (T.id === "basic") { cast(1, "mini"); juke.props.visible = false; }
  if (T.id === "empty") juke.props.visible = false;
  if (T.id === "dance") {
    const [a] = cast(1, "mini");
    move(a, dance().id);
    juke.clips.push(newClip("sound", 0, duration, { song: song() }));
    Object.assign(fx.props, { on: true });
    Object.assign(cam.props, { position: [-0.15, 0.72, 4.1], target: [-0.22, 0.56, 0] });
  }
  if (T.id === "concert") {
    const list = cast(3, "mini", { outfits: /Starting Future|Live|Idol|Stage|Dream/i }), d = dance().id;
    list.forEach((o, i) => { o.props.position = [[0, 0, 0.2], [-0.85, 0, -0.15], [0.85, 0, -0.15]][i]; move(o, d); });
    juke.props.visible = false;
    juke.clips.push(newClip("sound", 0, duration, { song: song() }));
    Object.assign(scene.props, { bgTop: "#120d1f", bgBottom: "#3a1540", castLight: 0.95 });
    Object.assign(fx.props, { on: true, intensity: 1, audience: true, lasers: true, tiles: true, mirror: true, eq: true, spotCount: 5, colorA: "#ff5fb0", colorB: "#4fb7ff" });
    Object.assign(post.props, { glow: 0.35, vignette: 0.35 });
    Object.assign(cam, { name: "Wide" }); Object.assign(cam.props, { position: [0, 1.1, 6.2], target: [0, 0.7, 0], fov: 32 });
    const close = camera("Close", { position: [0.5, 0.75, 2.5], target: [0, 0.68, 0.2], fov: 28, follow: list[0].id, followPart: "body", aimOffset: [0, 0.16, 0], shake: 0.12 }), low = camera("Low, sweeping", { fov: 40 });
    low.tracks.position = [{ t: 0, v: [-2.6, 0.22, 3], e: "linear" }, { t: duration, v: [2.6, 0.22, 3], e: "linear" }];
    low.props.target = [0, 0.75, 0];
    const cuts = [cam, close, low], step = duration / 7;
    scene.tracks.camera = Array.from({ length: 7 }, (_, i) => ({ ...hold(Math.round(i * step * fps) / fps), v: cuts[i % 3].id }));
    scene.props.camera = cam.id;
  }
  if (T.id === "short") swat(p, { duration, song: S.resolve(SONG) ?? song() });
  if (T.id === "pose") {
    const [a] = cast(1, "tall");
    juke.props.visible = false;
    Object.assign(cam.props, { position: [0, 1, 4.2], target: [0, 0.85, 0], fov: 32 });
    a.clips.push(newClip("pose", 0, duration, { name: "Wave", tall: true, blendIn: 0, keys: WAVE.map(k => ({ ...k, t: k.t * duration / 8 })) }));
  }
  renumber(p);
  return p;
}
