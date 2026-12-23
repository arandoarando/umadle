// A Free mode scene as the start of a project. Free mode's "Open scene in Studio" (index.html) leaves the scene in this
// browser's storage and comes here; it's picked up once, and what Studio has no use for is left out. Everything read
// from it is checked: whatever isn't what it should be is skipped, and the project's cleaned like one from a file.
import * as THREE from "three";
import { CAMERA_MOTION_IDS, cameraMotion } from "../camera-motion.js?v=1adc44ff";
import { EXPRESSIONS } from "../umac.js?v=ce70a3f1";
import { pathSampler, pathView, readCameraPath } from "../camera-path.js?v=c96652fc";
import { readDanceSteps, sequenceTimeline } from "../dance-sequence.js?v=bdce4764";
import { dances, emoteFor, emotes, nameOf, props, songs, stages, umas } from "./library.js?v=04d8ef28";
import { FX, cleanProject, newClip, newObject, newProject, renumber } from "./model.js?v=28ee42dd";
import { media, projects } from "./store.js?v=e3dfaa0a";
import { clamp, round } from "./util.js?v=aacc31de";

export const FREE_SCENE = "#free-scene";
const KEY = "studio-scene", FRESH = 3600000, NAME = "Free mode scene", LONGEST = 180, USUAL = 30;

// What Free mode left, taken out of its store (free-presets.js presetLocalMedia): null if there's nothing, or it's old.
async function pickUp() {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("umadle-free-presets", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("audio");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    const left = await new Promise((resolve, reject) => {
      const tx = db.transaction("audio", "readwrite"), store = tx.objectStore("audio"), req = store.get(KEY);
      req.onsuccess = () => store.delete(KEY);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
    return left?.v === 1 && Math.abs(Date.now() - left.at) < FRESH ? left : null;
  } finally { db.close(); }
}

const num = (v, d, a = -1000, b = 1000) => Number.isFinite(v) ? clamp(v, a, b) : d;
const vec = (v, d) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.map(n => round(clamp(n, -1000, 1000))) : d;
const list = v => Array.isArray(v) ? v : [];
const hex = v => typeof v === "string" && /^#?[0-9a-f]{6}$/i.test(v) ? `#${v.replace("#", "").toLowerCase()}` : null;
const words = v => typeof v === "string" ? v.slice(0, 200) : "";
const look = v => typeof v === "string" && Object.hasOwn(EXPRESSIONS, v) ? v : "Auto";

// -> the project, or null if there was no scene to pick up
export async function fromFree() {
  const left = await pickUp();
  if (!left || !left.scene || typeof left.scene !== "object") return null;
  const [U, D, E, P, S, St, known] = await Promise.all([umas(), dances(), emotes(), props(), songs(), stages(), projects.list().catch(() => [])]);
  const data = left.scene, music = left.music && typeof left.music === "object" ? left.music : {}, used = new Set(known.map(r => r.name));
  let name = NAME, n = 2;
  while (used.has(name)) name = `${NAME} ${n++}`;
  const song = music.song && !music.file && !music.youtube ? S.resolve(words(music.song)) : null, long = num(music.length, 0, 0, 1e5);
  // Umadle's own songs are loops of a few bars, gone round enough times to make a scene of; your own plays through.
  const duration = round(long <= 0.5 ? USUAL : music.file ? Math.min(long, LONGEST) : song && S.all.has(song) ? Math.min(long * Math.max(1, Math.round(USUAL / long)), LONGEST) : USUAL);
  const p = newProject({ name, duration }), at = type => p.objects.find(o => o.type === type), scene = at("scene"), fx = at("fx"), juke = at("jukebox"), cam = at("camera");

  // --- Umas, and what each is doing ---
  const slots = list(data.group?.slots).slice(0, 100), cast = [];
  const period = num(left.beat?.period, 0.5, 0.05, 5), first = num(left.beat?.first, 0, 0, 60);
  const steps = data.mix === true && data.sequence?.enabled === true ? readDanceSteps(data.sequence.steps, D.list.map(d => d.id)) : [];
  slots.forEach((slot, i) => {
    const live = list(left.umas)[i] ?? {}, tall = live.tall === true, outfit = words(slot?.outfit);
    if (!(tall ? U.tallSet : U.miniSet).has(outfit)) { cast.push(null); return; }
    const expression = look(list(data.exprs)[i] ?? data.expression), face = list(data.faces)[i], part = k => look(face?.[k] ?? data.faceParts?.[k]);
    const o = newObject("uma", nameOf(outfit)[0] || "Uma", { model: `${tall ? "tall" : "mini"}:${outfit}`, position: vec(live.position, [0, 0, 0]), rotation: vec(live.rotation, [0, 0, 0]),
      size: num(live.size, 1, 0.05, 10), stretch: vec(live.stretch, [1, 1, 1]), ears: live.hideEars !== true, tail: live.hideTail !== true,
      earSize: num(list(data.earSizes)[i] ?? data.earSize, 1, 0.5, 8), expression, eyes: part("eyes"), mouth: part("mouth") });
    cast.push(o);
    const pose = live.pose, bones = pose?.bones && typeof pose.bones === "object" ? pose.bones : null, moves = list(data.emotes).find(r => Array.isArray(r) && r[0] === i);
    if (bones) {
      const base = E.byId.get(pose.emote);
      if (expression === "Auto" && base) o.props.expression = emoteFor(base, outfit)?.expression ?? "Auto";
      o.clips.push(newClip("pose", 0, duration, { name: "Pose", tall: pose.tall === true, blendIn: 0, blendOut: 0, keys: [{ t: 0, e: "ease", bones }] }));
    } else if (!(moves && emoteClips(o, moves, tall, outfit))) danceClips(o, i, tall, live);
  });

  function danceClips(o, i, tall, live) {
    const fits = id => D.byId.has(id) && (!tall || D.byId.get(id).tall), rate = num(live.rate, null, 0.05, 10), how = rate === null ? {} : { sync: false, speed: rate };
    const put = (id, start, end) => { if (fits(id) && end - start > 0.05) o.clips.push(newClip("dance", start, end - start, { ref: id, ...how, ...(start ? {} : { blendIn: 0 }) })); };
    if (!steps.length) return put(list(data.dances)[i], 0, duration);
    // The steps in turn, on the song's bars; and round again, unless they're timed.
    const { length, cues } = sequenceTimeline(steps, period), timed = steps.some(s => s.at !== undefined), starts = [];
    for (let lap = 0; starts.length < 400; lap++) { for (const c of cues) starts.push([timed ? c.at : lap || c.at ? first + lap * length + c.at : 0, c.dance]); if (timed || first + (lap + 1) * length >= duration) break; }
    if (timed && starts[0][0] > 0) starts.unshift([0, list(data.dances)[i]]);
    const own = starts.filter(([t, id]) => t < duration && fits(id)); // (a tall uma carries on through a dance that's only for minis)
    own.forEach(([t, id], k) => { if (k && own[k - 1][1] === id) return; let j = k + 1; while (own[j]?.[1] === id) j++; put(id, k ? t : 0, own[j]?.[0] ?? duration); });
  }
  function emoteClips(o, [, what, more, loops], tall, outfit) {
    const all = (what === "sequence" ? list(more).filter(Array.isArray) : [[what, more]]).map(([id, gap]) => ({ e: emoteFor(E.byId.get(id), outfit), id, gap: num(gap, 0, 0, 600) })).filter(x => x.e);
    if (!all.length) return false;
    const put = (id, t, secs, extra) => o.clips.push(newClip("emote", t, Math.min(secs, duration - t), { ref: id, loop: false, blendIn: t ? 0.18 : 0, blendOut: 0.18, ...extra }));
    const [one] = all, only = all.length === 1 && what !== "sequence";
    if (only && (one.e.idle || loops && one.e[tall ? "tallLoop" : "loop"])) { put(one.id, 0, duration, { loop: true }); return true; }
    for (let t = 0, k = 0; t < duration - 0.05 && k < 400; k++) { const x = all[k % all.length], secs = Math.max(0.1, num(tall ? x.e.tallDuration : x.e.duration, 1, 0.1, 600)); put(x.id, t, secs, { loop: !!x.e.idle }); t += secs + (x.e.idle ? 0 : x.gap); }
    return true;
  }
  // Who's looking at whom. A head that was held still is a pose of just that.
  for (const row of list(data.headtracking)) {
    if (!Array.isArray(row)) continue;
    const [i, to, held, ...q] = row, o = cast[i];
    if (!o) continue;
    if (!held) o.props.look = to === "c" ? "camera" : cast[to]?.id ?? "camera";
    else if (q.length === 4 && q.every(Number.isFinite)) {
      const pose = o.clips.find(c => c.kind === "pose");
      if (pose) pose.keys[0].bones = { ...pose.keys[0].bones, Head: q };
      else o.clips.push(newClip("pose", 0, duration, { name: "Head", tall: list(left.umas)[i]?.tall === true, blendIn: 0, blendOut: 0, keys: [{ t: 0, e: "ease", bones: { Head: q } }] }));
    }
  }

  // --- Props: [id, x, y, z, yaw, tilt, roll, size, stretch x, y, z, whose hand] ---
  const things = [];
  for (const row of list(data.props).slice(0, 200)) {
    const entry = Array.isArray(row) && P.byId.get(row[0]);
    if (!entry) continue;
    const held = Number.isInteger(row[11]) ? cast[row[11] >> 1] : null;
    if (Number.isInteger(row[11]) && !held) continue;
    things.push(newObject("prop", entry.name, { model: entry.id, position: [1, 2, 3].map(k => num(row[k], 0)), rotation: [num(row[5], 0), num(row[4], 0), num(row[6], 0)], size: num(row[7], 1, 0.05, 20),
      stretch: [8, 9, 10].map(k => num(row[k], 1, 0.1, 10)), ...(held ? { attach: `${held.id}|Hand_Attach_${row[11] & 1 ? "R" : "L"}` } : {}) }));
  }
  p.objects.unshift(...cast.filter(Boolean));
  p.objects.splice(p.objects.indexOf(scene), 0, ...things);

  // --- The stage ---
  const back = left.backdrop && typeof left.backdrop === "object" ? left.backdrop : {}, top = hex(back.top), bottom = hex(back.bottom);
  if (top) scene.props.bgTop = top;
  if (bottom) scene.props.bgBottom = bottom;
  if (St.byId.has(back.stage)) Object.assign(scene.props, { stage: back.stage, stageLight: num(back.light, 1, 0, 2), ...(back.fog ? { fogColor: hex(back.fog.color), fogDistance: num(back.fog.distance, 1, 0.1, 8) } : {}) });
  if (back.image instanceof Blob) {
    try {
      (await createImageBitmap(back.image)).close();
      const label = (words(back.name).replace(/\.[^.]+$/, "") || "Backdrop"), rec = await media.add(new File([back.image], `${label}.jpg`, { type: "image/jpeg" }), "image");
      p.media[rec.id] = { name: label, kind: "image" };
      Object.assign(scene.props, { bgImage: rec.id, castTint: hex(back.tint) ?? "#ffffff", castLight: num(back.brightness, 1, 0, 2) }); // (its tint is on everyone, too)
    } catch (e) { console.warn("The background didn't come along", e); }
  }
  if (data.sceneLighting === false) scene.props.matchStage = false;

  // --- The jukebox and the effects ---
  const lamp = left.lamp === "rainbow" ? "rainbow" : hex(left.lamp), notes = data.notes === "rainbow" ? "rainbow" : hex(data.notes);
  Object.assign(juke.props, { visible: data.hideJukebox !== true, position: vec(left.jukebox?.position, [-0.6, 0, -0.35]), rotation: [0, round(num(left.jukebox?.yaw, 28, -3600, 3600)), 0], size: num(left.jukebox?.size, 1, 0.05, 10),
    lampMode: lamp === "rainbow" ? "rainbow" : lamp ? "colour" : "off", ...(lamp && lamp !== "rainbow" ? { lamp } : {}), notes: data.hideNotes !== true, noteMode: notes === "rainbow" ? "rainbow" : "colour", ...(notes && notes !== "rainbow" ? { noteColor: notes } : {}) });
  // What's kept is what differs from the original effects being on and the concert ones off (index.html fxMixDiff).
  const mix = data.fxMix && typeof data.fxMix === "object" ? data.fxMix : {}, on = new Set(list(mix.n)), off = new Set(list(mix.f));
  FX.forEach(([k, , tint], i) => {
    fx.props[k] = i < 7 ? !off.has(k) : on.has(k);
    if (Number.isFinite(mix.l?.[k])) fx.props[`${k}Level`] = clamp(mix.l[k], 0, 1.5);
    if (tint && hex(mix.h?.[k])) fx.props[`${k}Color`] = hex(mix.h[k]);
  });
  Object.assign(fx.props, { on: data.fx !== false, intensity: num(left.look?.intensity, 0.7, 0, 1.5), room: left.look?.dark ? "dark" : "light", disco: data.disco === true, festive: data.festive === true,
    crowdLevel: Math.round(num(mix.c, 3, 1, 5)), spotCount: Math.round(num(mix.s, 3, 1, 6)), ...(lamp && lamp !== "rainbow" ? { colorA: lamp } : {}), ...(notes && notes !== "rainbow" ? { colorB: notes } : {}) });
  fx.props.pairFrom = fx.props.colorA + fx.props.colorB; // Free mode's two only light the jukebox and the floor

  // --- The camera ---
  const eye = vec(left.camera?.position, [0, 0.75, 4]), aim = vec(left.camera?.target, [0, 0.55, 0]), lens = (fov, zoom) => round(clamp(Math.atan(Math.tan(fov * Math.PI / 360) / zoom) * 360 / Math.PI, 5, 120), 100);
  Object.assign(cam.props, { position: eye, target: aim, fov: lens(num(left.camera?.fov, 30, 5, 120), num(left.camera?.zoom, 1, 0.1, 10)) });
  const mode = data.freeCamera === false || !CAMERA_MOTION_IDS.has(data.motion) ? "off" : data.motion, r3 = v => v.toArray().map(x => round(x));
  if (mode === "path" && data.cameraPathStopped !== true) {
    // The views as keyframes, over and over. Where it swings round somebody there are more on the way, so it doesn't cut across.
    const { keys } = readCameraPath(data.cameraPath), sampler = pathSampler(keys), view = pathView();
    if (sampler) {
      const T = { position: [], target: [], fov: [] }, way = keys.map((k, i) => { const a = sampler(i, pathView()), b = sampler(i + 0.5, pathView()), c = sampler(i + 1, pathView()), d = x => x.position.clone().sub(x.target); return Math.max(1, Math.ceil((d(a).angleTo(d(b)) + d(b).angleTo(d(c))) / 0.4)); });
      const put = (t, s) => { const x = sampler(s, view); T.position.push({ t: round(t), v: r3(x.position), e: "smooth" }); T.target.push({ t: round(t), v: r3(x.target), e: "smooth" }); T.fov.push({ t: round(t), v: lens(x.fov, x.zoom), e: "smooth" }); };
      for (let i = 0, t = 0, k = 0; t <= duration + 1e-3 && T.position.length < 900; k++) {
        put(t, i + k / way[i]);
        const step = keys[i].seconds / way[i];
        if (t < duration - 1e-3 && t + step > duration + 1e-3) put(duration, i + (k + (duration - t) / step) / way[i]); // as far as it gets
        t += keys[i].seconds / way[i];
        if (k + 1 >= way[i]) { k = -1; i = (i + 1) % keys.length; }
      }
      const still = a => a.every(k => String(k.v) === String(a[0].v));
      for (const [path, track] of Object.entries(T)) { cam.props[path] = track[0].v; if (!still(track)) cam.tracks[path] = track; }
    }
  } else if (mode === "head") {
    const i = Number.isInteger(data.follow) ? data.follow : 0, who = cast[i], head = vec(left.camera?.head, null);
    // Studio's own point on a head is a little above the joint (engine.js pointOf).
    if (who && head) { const from = [head[0], head[1] + (list(left.umas)[i]?.tall === true ? 0.08 : 0.12) * who.props.size, head[2]], rel = v => v.map((x, k) => round(x - from[k])); Object.assign(cam.props, { follow: who.id, followMode: "ride", followPart: "head", position: rel(eye), aimOffset: rel(aim), trackFrom: from.map(x => round(x)), trackFar: round(Math.hypot(...rel(eye))) }); }
  } else if (mode !== "off") {
    // Round and round, or to and fro: a keyframe every so often along the way.
    const speed = num(data.spinSpeed, 12, 0.5, 360), base = new THREE.Vector3().fromArray(eye).sub(new THREE.Vector3().fromArray(aim)), step = clamp(/orbit|spiral/.test(mode) ? 30 / speed : 24 / speed, duration / 600, 6), track = [];
    for (let k = 0; k <= Math.ceil(duration / step); k++) track.push({ t: round(k * step), v: r3(cameraMotion(mode, base, k * step, speed).add(new THREE.Vector3().fromArray(aim))), e: "smooth" });
    cam.tracks.position = track;
  }

  // --- The music ---
  if (music.file instanceof Blob) {
    try {
      const label = words(music.title) || "Music", rec = await media.add(music.file instanceof File ? music.file : new File([music.file], label), "audio"), start = num(music.start, 0, 0, 36000);
      p.media[rec.id] = { name: label, kind: "audio", ...(Number.isFinite(music.tempo?.bpm) ? { tempo: { bpm: music.tempo.bpm, offset: num(music.tempo.offset, 0) } } : {}) };
      juke.clips.push(newClip("sound", 0, duration, { media: rec.id, offset: start, loop: false }));
    } catch (e) { console.warn("The music didn't come along", e); }
  } else if (song && S.all.has(song)) juke.clips.push(newClip("sound", 0, duration, { song }));
  else if (Number.isFinite(music.bpm)) scene.props.bpm = clamp(Math.round(music.bpm), 40, 220);

  renumber(p);
  const out = cleanProject(JSON.parse(JSON.stringify(p)));
  return { project: out, first: out.objects.find(o => o.type === "uma")?.id ?? null };
}
