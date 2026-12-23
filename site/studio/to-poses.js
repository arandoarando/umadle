// A dance, emote or captured move turned into poses that can be changed by hand: only as many keys as it takes for
// Studio's in-betweens to look like the real thing, each a whole pose.
import { squad } from "./rig.js?v=2a0f9133";
import { endOf, newClip } from "./model.js?v=28ee42dd";
import { clamp, dialog, h, round, toast } from "./util.js?v=aacc31de";

const BODY = /^(Hip|Position|Waist|Spine|Chest|Neck|Head|(Shoulder|Arm|Elbow|Wrist|Thigh|Knee|Ankle|Toe)_[LR])$/;
const HOW = [["loose", "Loose", 26], ["close", "Close", 13], ["exact", "Very close", 5]]; // degrees a joint may be out by
const LESS = /^(Shoulder|Wrist|Toe|Neck|Head)/; // where it shows less, or nothing hangs off them
const FINGER = /^(Thumb|Index|Middle|Ring|Pinky)_/, moves = (frames, b) => { const a = frames[0].get(b); return frames.some(f => { const q = f.get(b); return Math.abs(a[0] * q[0] + a[1] * q[1] + a[2] * q[2] + a[3] * q[3]) < 0.995; }); }; // by more than 11 degrees
const r5 = n => Math.round(n * 1e5) / 1e5;

// Which of `frames` to keep as keys.
function choose(frames, times, degrees, hipTall) {
  const n = frames.length, names = [...frames[0].keys()].filter(b => BODY.test(b) || FINGER.test(b) && moves(frames, b)), rows = names.map(b => frames.map(f => f.get(b))), give = names.map(b => FINGER.test(b) ? 3 : LESS.test(b) ? 1.7 : 1), keys = new Set([0, n - 1]), far = degrees * Math.PI / 180, off = hipTall * degrees * 0.0035;
  const least = Math.max(1, Math.round(0.066 / ((times[1] ?? 1) - times[0]))); // no two keys closer than this
  let stale = null; // the frames whose in-betweens have changed; null for all
  for (let round = 0; round < 40; round++) {
    const list = [...keys].sort((a, b) => a - b), add = [];
    for (let s = 0; s + 1 < list.length; s++) {
      const a = list[s], b = list[s + 1];
      if (b - a < 2 * least || stale && !stale.some(x => x >= (list[s - 1] ?? a) && x <= (list[s + 2] ?? b))) continue;
      let worst = 1, at = -1;
      const near = rows.map(r => [list[s - 1], a, b, list[s + 2]].map(i => i === undefined ? null : { t: times[i], row: r[i] })), first = near[0][0] ? 1 : 0;
      const tracks = near.map(t => t.filter(Boolean));
      for (let i = a + least; i <= b - least; i++) {
        const x = (times[i] - times[a]) / (times[b] - times[a]);
        for (let j = 0; j < rows.length; j++) {
          const q = squad(tracks[j], first, x), p = rows[j][i], len = Math.hypot(q[0], q[1], q[2], q[3]) || 1, dot = Math.min(1, Math.abs(q[0] * p[0] + q[1] * p[1] + q[2] * p[2] + q[3] * p[3]) / len);
          const err = Math.max(2 * Math.acos(dot) / (far * give[j]), names[j] === "Hip" || names[j] === "Position" ? Math.hypot(q[4] - p[4], q[5] - p[5], q[6] - p[6]) / off : 0);
          if (err > worst) { worst = err; at = i; }
        }
      }
      if (at >= 0) add.push(at);
    }
    if (!add.length) break;
    for (const i of add) keys.add(i);
    stale = add;
  }
  return [...keys].sort((a, b) => a - b);
}

export function turnIntoPoses({ doc, engine, audio, commands }, uma, id) {
  const o = doc.get(uma), c = o?.clips.find(x => x.id === id);
  if (!c) return;
  if (o.locked) return void toast(`${o.name} is locked.`);
  const fps = Math.min(60, doc.project.settings.fps), end = Math.min(endOf(c), doc.project.settings.duration), n = Math.max(2, Math.round((end - c.start) * fps) + 1);
  if (end - c.start > 180) return void toast("Too long to turn into poses. Split it into clips of 3 minutes or less.", { tone: "bad", ms: 5000 });
  const move = engine.catalog.D.byId.get(c.ref), grown = engine.things.get(o.id)?.entry?.tall;
  if (c.kind === "dance" && (!move || grown && !move.tall)) return void toast(move ? `${move.name} only comes in mini size.` : "That move isn't on this device any more.", { tone: "bad" });
  const times = Array.from({ length: n }, (_, i) => Math.min(end - 2e-3, c.start + i / fps)), traced = engine.traceOf(o, c, times);
  if (!traced) return void toast("Still loading this move. Try again in a moment.");
  const { frames, tall, rig } = traced, moved = new Map(); // which bones are ever anywhere but home, or another size
  for (const [name, row] of frames[0]) { const home = rig.homeOf(name); moved.set(name, [frames.some(f => { const r = f.get(name); return Math.hypot(r[4] - home[0], r[5] - home[1], r[6] - home[2]) > 1e-5; }) || name === "Hip", frames.some(f => { const r = f.get(name); return Math.hypot(r[7] - home[3], r[8] - home[4], r[9] - home[5]) > 1e-5; })]); }
  // A move puts every bone in its place, moved or not. So must its poses, over anything that would show through from underneath.
  for (const x of o.clips) if (x !== c && !x.limb && x.start < end && endOf(x) > c.start) {
    if (x.kind === "pose") for (const k of x.keys) for (const [name, v] of Object.entries(k.bones)) { const m = moved.get(name); if (m) { m[0] ||= v.length > 4; m[1] ||= v.length > 7; } }
    if (x.kind !== "pose") for (const [name, m] of moved) if (BODY.test(name)) m[0] = true;
  }
  const chosen = new Map(), pick = how => { if (!chosen.has(how)) chosen.set(how, choose(frames, times, HOW.find(x => x[0] === how)[2], rig.hipY)); return chosen.get(how); };
  let how = "close";
  const count = h("p.note"), seg = h("div.seg"), paint = () => { count.textContent = `${pick(how).length} poses over ${round(end - c.start, 10)} seconds.`; seg.replaceChildren(...HOW.map(([v, label]) => h("button", { type: "button", "aria-pressed": String(v === how), onclick: () => { how = v; paint(); } }, label))); };
  paint();
  dialog({ title: "Turn into poses", cls: "small", body: [seg, count], actions: [{ label: "Cancel" }, { label: "Turn into poses", primary: true, run: () => {
    const x = doc.get(uma), at = x?.clips.findIndex(k => k.id === id) ?? -1;
    if (at < 0) return;
    const keys = pick(how).map(i => ({ t: round(clamp(times[i] - c.start, 0, c.duration)), e: "smooth", bones: Object.fromEntries([...frames[i]].map(([name, r]) => { const [p, s] = moved.get(name); return [name, r.slice(0, s ? 10 : p ? 7 : 4).map(r5)]; })) }));
    const clip = newClip("pose", c.start, end - c.start, { name: commands.labelOf?.(c) ?? "Poses", tall, blendIn: c.blendIn, blendOut: c.blendOut, keys });
    x.clips.splice(at, 1, clip);
    doc.touch(x.id); doc.commit("Turn into poses");
    doc.select({ ids: [x.id], clips: [clip] });
  } }] });
}
