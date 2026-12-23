// What the buttons, menus and shortcuts do to a project: adding things, putting moves and songs on the
// timeline, cutting between cameras, copying, and the ready-made camera moves and line-ups.
import { distance, heldAt } from "./tracking.js?v=c3ee4e24";
import * as THREE from "three";
import { isFoot, limbName } from "./holds.js?v=1e07e6fe";
import { nameOf } from "./library.js?v=04d8ef28";
import { EPS, SET_KINDS, TYPES, defMap, endOf, heard, isStep, keyBefore, newClip, pathOf, readModel, sceneOf, splitEase, valueOf, showsVideo } from "./model.js?v=28ee42dd";
import { strengthOf } from "./showpiece.js?v=b7c00aa9";
import { settings } from "./store.js?v=e3dfaa0a";
import { clamp, round, toast, uid } from "./util.js?v=aacc31de";

export function createActions({ doc, engine, audio, viewport, labelOf = () => "clip" }) {
  const { U, D, E, P, S } = engine.catalog;
  const D_ = () => doc.project.settings.duration, scene = () => doc.project.objects.find(o => o.type === "scene"), juke = () => doc.project.objects.find(o => o.type === "jukebox");
  const now = (o, path) => valueOf(o, path, doc.time);
  const done = (label, ids, select = true) => { doc.touch(ids ?? null); doc.commit(label); if (ids && select) doc.select({ ids: [ids].flat() }); };

  // --- The cast and the set ---
  function freeSpot(tall) {
    const step = tall ? 1 : 0.75, taken = doc.project.objects.filter(o => o.type === "uma").map(o => now(o, "position"));
    for (let i = 0; i < 40; i++) { const x = round(Math.ceil(i / 2) * step * (i % 2 ? 1 : -1)), clear = taken.every(p => Math.hypot(p[0] - x, p[2]) > step * 0.8); if (clear) return [x + 0, 0, 0]; }
    return [0, 0, -1];
  }
  function addUma(model, at = null) {
    const m = readModel(model);
    if (!m) return null;
    const o = doc.add("uma", nameOf(m.outfit)[0], { model, position: at ?? freeSpot(m.tall) });
    done(`Add ${o.name}`, o.id);
    return o;
  }
  // The same uma in the project's other scenes: carried on from one to the next, or added again in the same outfit.
  const elsewhere = o => { const model = now(o, "model"); return doc.project.scenes.filter(s => s.id !== doc.project.scene).flatMap(s => s.objects.filter(x => x.type === "uma" && (x.id === o.id || x.props.model === model)).map(x => ({ scene: s.id, o: x }))); };
  function changeUma(o, model, { everywhere = false } = {}) {
    const old = now(o, "model"), was = nameOf(readModel(old)?.outfit)[0], next = nameOf(readModel(model)?.outfit)[0];
    const rename = x => { if (x.name === was || /^.+ \d+$/.test(x.name) && x.name.startsWith(was)) x.name = next; };
    if (everywhere) {
      const swap = x => { if (x.props.model === old || !x.tracks.model?.length) x.props.model = model; for (const k of x.tracks.model ?? []) if (k.v === old) k.v = model; rename(x); };
      for (const x of elsewhere(o)) { swap(x.o); doc.reached(x.scene); }
      swap(o);
    } else { doc.set(o.id, "model", model); rename(o); }
    done("Change outfit", o.id, false);
  }
  function addProp(id, at = null) {
    const entry = P.byId.get(id);
    if (!entry) return null;
    const front = doc.activeUma ? now(doc.activeUma, "position") : [0, 0, 0];
    const o = doc.add("prop", entry.name, { model: id, position: at ?? [round(front[0] + 0.45), 0, round(front[2] + 0.35)] });
    done(`Add ${o.name}`, o.id);
    return o;
  }
  // Into a hand (or onto a bone) at the playhead, keeping where she held it before that in keys if it's been moved about.
  function attach(o, ref) {
    const entry = P.byId.get(now(o, "model")), size = now(o, "size"), high = (entry?.size?.[1] ?? 0.2) * (entry?.scale ?? 1) * size, bone = ref.split("|")[1];
    const keyed = doc.time > EPS && (settings.autoKey || ["attach", "position", "rotation"].some(p => o.tracks[p]?.length));
    const th = engine.things.get(o.id), at = ref ? /^Hand/.test(bone) ? [[0, 0, round(-0.3 * high)], [90, 0, 0]] : [[0, bone === "Head" ? 0.25 : 0, 0], [0, 0, 0]] : null;
    let [pos, rot] = at ?? [];
    if (!at) { const p = th?.holder.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(); pos = [round(p.x), round(engine.groundAt(p.x, p.z)), round(p.z)]; rot = [0, now(o, "rotation")[1], 0]; }
    if (keyed) for (const path of ["attach", "position", "rotation"]) { // it changes hands in one frame, so what it did before holds until then
      if (!o.tracks[path]?.length) doc.putKey(o, path, 0, structuredClone(valueOf(o, path, 0)), "hold");
      const track = o.tracks[path], prev = [...track].reverse().find(k => k.t < doc.time - EPS);
      if (prev && path !== "attach") { const v = structuredClone(valueOf(o, path, doc.time)); if (prev.e !== "hold") doc.putKey(o, path, doc.time - 1 / doc.project.settings.fps, v, "hold"); }
    }
    for (const [path, v] of [["attach", ref], ["position", pos], ["rotation", rot]]) doc.set(o.id, path, v, { key: keyed });
    done(ref ? "Pick up" : "Put down", o.id, false);
  }
  function setStage(id) { doc.set(scene().id, "stage", id); done(id ? `Stage: ${S.byId.get(id)?.name}` : "Plain backdrop", scene().id, false); }
  function addCamera(from = viewport.asCamera()) {
    const n = doc.project.objects.filter(o => o.type === "camera").length + 1;
    const o = doc.add("camera", `Camera ${n}`, from);
    done(`Add ${o.name}`, o.id);
    viewport.setView(o.id); // moving about is aiming it, from here on
    return o;
  }
  // Sets what jumps from one frame to the next where it's keyed: it stays as it was right up to the playhead, rather than
  // drifting there from the keyframe before.
  function jump(o, path, v) {
    const t = doc.time;
    if (t > EPS && (o.tracks[path]?.length || settings.autoKey)) {
      const old = structuredClone(valueOf(o, path, t));
      if (!o.tracks[path]?.length) doc.putKey(o, path, 0, structuredClone(valueOf(o, path, 0)), "hold");
      const prev = o.tracks[path].findLast(k => k.t < t - EPS);
      if (prev && prev.e !== "hold") doc.putKey(o, path, Math.max(prev.t, t - 1 / doc.project.settings.fps), old, "hold");
    }
    doc.set(o.id, path, v);
  }
  // Something for a camera to track, in the middle of the picture. (Moving with it, it goes from where it is.)
  function follow(o, id, mode = now(o, "followMode")) {
    const s = engine.cameraState(o, true), ride = id && mode === "ride", sized = s.point && s.mode !== "ride" && now(o, "trackSize");
    if (sized && (ride || s.follow !== id)) jump(o, "fov", round(s.fov, 100)); // it stays as near as tracking had it
    doc.set(o.id, "follow", id);
    doc.set(o.id, "followMode", mode);
    const point = id && engine.pointOf(id, now(o, "followPart"))?.toArray(), was = s.anchor && s.mode === "ride";
    if (point && s.follow !== id) trackedFrom(o, point, s.position); else if (point && s.mode !== mode) doc.set(o.id, "trackFar", round(distance(s.position, point)));
    const at = point && heldAt(point, now(o, "trackFrom"), now(o, "trackAcross"), now(o, "trackUp"));
    if (at) jump(o, "aimOffset", s.follow === id ? s.target.map((n, i) => round(n - at[i])) : [0, 0, 0]); else if (s.anchor) jump(o, "target", s.target.map(n => round(n)));
    if (at ? ride || was : was) jump(o, "position", s.position.map((n, i) => round(ride && at ? n - at[i] : n)));
    doc.commit(id ? "Track target" : "Stop tracking");
  }
  function trackedFrom(o, point, position) { doc.set(o.id, "trackFrom", point.map(n => round(n))); doc.set(o.id, "trackFar", round(distance(position, point))); }
  // Another part of it to aim at. The camera itself stays where it is.
  function trackPart(o, part) {
    const s = engine.cameraState(o, true), id = now(o, "follow"), point = engine.pointOf(id, part)?.toArray();
    doc.set(o.id, "followPart", part);
    if (point) {
      if (s.mode !== "ride" && now(o, "trackSize")) jump(o, "fov", round(s.fov, 100));
      trackedFrom(o, point, s.position);
      if (s.mode === "ride") jump(o, "position", s.position.map((n, i) => round(n - point[i])));
    }
    doc.commit("Aim at");
  }
  // Which of the target's movements count, and whether it's kept the same size: from how things are now.
  function trackHow(o, path, on) {
    const s = engine.cameraState(o, true);
    if (s.point && path === "trackSize" && on) doc.set(o.id, "trackFar", round(distance(s.position, s.point)));
    if (s.point && path !== "trackSize") {
      const from = [...now(o, "trackFrom")];
      for (const i of path === "trackUp" ? [1] : [0, 2]) from[i] = round(s.point[i]);
      doc.set(o.id, "trackFrom", from);
      if (s.mode === "ride" && on) doc.set(o.id, "position", s.position.map((n, i) => round(n - ((path === "trackUp") === (i === 1) ? s.point[i] : s.anchor[i]))));
    }
    doc.set(o.id, path, on);
    doc.commit("Track target");
  }
  // Everyone who's here in the picture: the camera looks the same way from as near as it can.
  function fitEveryone(o) {
    const s = engine.cameraState(o, true), V3 = a => new THREE.Vector3().fromArray(a), cam = new THREE.PerspectiveCamera(), pts = [];
    for (const u of doc.project.objects) {
      const g = u.type === "uma" && engine.things.get(u.id);
      if (!g?.group?.visible) continue;
      const p = now(u, "position"), k = now(u, "size") * (g.group.userData.canonicalScale ?? 1), high = (g.entry.tall ? 1.72 : 1.15) * k, wide = (g.entry.tall ? 0.42 : 0.34) * k;
      for (const y of [0, high]) for (const [x, z] of [[-wide, 0], [wide, 0], [0, -wide], [0, wide]]) pts.push(new THREE.Vector3(p[0] + x, p[1] + y, p[2] + z));
    }
    if (!pts.length) return void toast("There are no umas in this scene.");
    cam.position.copy(V3(s.position)); cam.lookAt(V3(s.target)); if (s.roll) cam.rotateZ(-s.roll * Math.PI / 180); cam.updateMatrixWorld();
    const turn = cam.quaternion.clone().invert(), local = pts.map(p => p.clone().applyQuaternion(turn)), H = Math.tan((now(o, "trackSize") && s.point ? now(o, "fov") : s.fov) * Math.PI / 360) * 0.88, W = H * doc.project.settings.width / doc.project.settings.height;
    // Looking that way, the nearest place both sides of the frame clear everyone, and top and bottom.
    const span = (axis, t) => { let a = -Infinity, b = Infinity; for (const p of local) { const c = p.getComponent(axis), z = p.z; a = Math.max(a, c / t + z); b = Math.min(b, c / t - z); } return { back: (a - b) / 2, at: (a + b) / 2 * t }; };
    const x = span(0, W), y = span(1, H), back = Math.max(x.back, y.back), middle = local.reduce((n, p) => n + p.z, 0) / local.length, at = new THREE.Vector3(x.at, y.at, back), to = new THREE.Vector3(x.at, y.at, Math.min(middle, back - 0.3));
    const out = v => v.applyQuaternion(cam.quaternion).toArray(), position = out(at), target = out(to), a = s.anchor;
    doc.set(o.id, "position", position.map((n, i) => round(a && s.mode === "ride" ? n - a[i] : n)));
    if (a) doc.set(o.id, "aimOffset", target.map((n, i) => round(n - a[i]))); else doc.set(o.id, "target", target.map(n => round(n)));
    if (s.point) doc.set(o.id, "trackFar", round(distance(position, s.point)));
    doc.commit("Fit all umas");
  }

  // --- Videos and pictures on the stage, and bits of the stage itself ---
  // On a screen behind whoever's here, or on the one that's given (from the playhead on).
  // over: laid over the picture instead, from the playhead on.
  async function addVideo(media, { o = null, t = doc.time, at = null, over = false } = {}) {
    const info = engine.screens.info(media) ?? (await engine.screens.ready(), engine.screens.info(media));
    if (!info) return null;
    const still = info.seconds === Infinity;
    const fresh = !showsVideo(o) || o.locked, name = (doc.project.media[media]?.name ?? "").replace(/\.[^.]+$/, "");
    if (fresh && over) o = doc.add("layer", name || TYPES.layer.label);
    else if (fresh) {
      const who = doc.activeUma, front = who ? now(who, "position") : [0, 0, 0], tall = doc.project.objects.some(x => x.type === "uma" && readModel(now(x, "model"))?.tall);
      o = doc.add("video", name || TYPES.video.label, { size: tall ? 2.6 : 1.7, position: at ?? [round(front[0]), round(engine.groundAt(front[0], front[2] - 1.4, 1), 1000), round(front[2] - 1.4)] });
      t = 0;
    }
    t = Math.min(t, D_() - 0.1);
    const room = nextStart(o, ["video"], t) - t, clip = doc.placeClip(o, newClip("video", t, still ? room : Math.min(room, info.seconds), { media }), ["video"]);
    done("Add video", o.id);
    if (o.type === "layer") throughCamera();
    return clip;
  }
  // A bit of the stage, by where it was clicked (scenery.js): to be moved, or another of it.
  function addPiece(from, { copy = false } = {}) {
    const g = engine.scenery?.group(from, 1);
    if (!g) return null;
    const o = doc.add("piece", "Scenery", { stage: engine.stage, from, reach: 1, copy, position: engine.scenery.foot(g.box).map(n => round(n)) });
    if (copy) o.props.position[0] = round(o.props.position[0] + g.box[3] - g.box[0] + 0.1);
    done(copy ? "Duplicate scenery" : "Move scenery", o.id);
    if (viewport.tool === "select") viewport.tool = "translate";
    return o;
  }
  // More or less of what's around it goes too. It stays put: what it's moved by is under its middle, and that's changed.
  function reachOf(o, reach) {
    const S = engine.scenery, a = S?.group(o.props.from, o.props.reach ?? 1), b = S?.group(o.props.from, reach);
    if (!a || !b) return;
    const from = S.foot(a.box), to = S.foot(b.box), by = to.map((n, i) => n - from[i]), q = new THREE.Quaternion(), e = new THREE.Euler();
    const shift = (v, t) => { const r = valueOf(o, "rotation", t), k = valueOf(o, "size", t), st = valueOf(o, "stretch", t); const d = new THREE.Vector3(...by.map((n, i) => n * k * st[i])).applyQuaternion(q.setFromEuler(e.set(...r.map(n => n * Math.PI / 180), "YXZ"))); return v.map((n, i) => round(n + d.getComponent(i))); };
    if (o.tracks.position) for (const k of o.tracks.position) { k.v = shift(k.v, k.t); if (k.p) k.p = k.p.map(v => shift(v, k.t)); }
    o.props.position = shift(o.props.position, 0);
    o.props.reach = reach;
    done("Scenery size", o.id, false);
  }
  // One of the show's own pieces (model.js SET_KINDS), round whoever's here.
  function addSet(what) {
    const who = doc.activeUma, p = who ? now(who, "position") : [0, 0, 0], big = doc.project.objects.some(x => x.type === "uma" && readModel(now(x, "model"))?.tall) ? 1.4 : 1;
    const by = { tiles: [0, 0, 0], lasers: [0, 0, -1], eq: [0, 0, -1.9], disco: [0, 1.58, -0.15], tree: [1.3, 0, -1.6], jukebox: [-0.9, 0, -0.2] }[what].map(n => n * big);
    const x = p[0] + by[0], z = p[2] + by[2], y = what === "disco" ? p[1] + by[1] : engine.groundAt(x, z, p[1] + 1);
    const o = doc.add("set", SET_KINDS.find(k => k[0] === what)[1], { what, size: big, position: [round(x), round(y), round(z)] });
    done("Add stage piece", o.id);
    return o;
  }
  // One of the stage effects as a piece of its own, right where it is, with its colour, strength and keyframes.
  function takeFx(key) {
    const fx = doc.project.objects.find(o => o.type === "fx"), what = key === "festive" ? "tree" : key, at = engine.whereFx(what), level = k => round(clamp(strengthOf(k, now(fx, "intensity")), 0, 1.5));
    const o = doc.add("set", SET_KINDS.find(k => k[0] === what)[1], { what, position: at.position.map(n => round(n)), size: round(at.size), stretch: at.stretch.map(n => round(n)) });
    // It's seen while both its own switch and the effects' are on.
    const times = [...new Set([0, ...["on", key].flatMap(p => (fx.tracks[p] ?? []).map(k => k.t))])].sort((a, b) => a - b);
    if (fx.tracks[key] || fx.tracks.on) o.tracks.visible = times.map(t => ({ t, v: valueOf(fx, "on", t) && valueOf(fx, key, t), e: "hold" })).filter((k, i, all) => !i || k.v !== all[i - 1].v);
    if (what === "tree") o.props.taken = true; // (the snow stays with the effects)
    else {
      if (what !== "disco") {
        o.props.strength = level(fx.props[`${key}Level`] ?? 1); o.props.color = fx.props[`${key}Color`] ?? null;
        for (const [from, to, f] of [["Level", "strength", level], ["Color", "color", v => v]]) if (fx.tracks[key + from]) { o.tracks[to] = fx.tracks[key + from].map(k => ({ ...k, v: f(k.v) })); delete fx.tracks[key + from]; }
      } else o.props.strength = level(1);
      fx.props[key] = false;
      delete fx.tracks[key];
    }
    done("Turn effect into a stage piece", o.id);
    if (viewport.tool === "select") viewport.tool = "translate";
    return o;
  }
  function putBack(o) { doc.remove([o.id]); doc.touch(null); doc.commit("Put scenery back"); doc.emit("select"); }
  function addLight(kind = "spot") {
    const n = doc.project.objects.filter(o => o.type === "light").length, side = n % 2 ? -1 : 1;
    const o = doc.add("light", kind === "sun" ? "Sun" : kind === "point" ? "Point light" : "Spotlight", { kind, position: kind === "sun" ? [2, 4, 3] : [1.5 * side, kind === "point" ? 1.4 : 2.6, kind === "point" ? 1 : 1.8], color: ["#ffd9ec", "#9fd0ff", "#ffe3a3", "#c9b3ff"][n % 4], intensity: kind === "sun" ? 0.6 : 1.2 });
    // Lights add to what's there, so the cast starts a little darker the first time.
    const dim = scene().props.castLight ?? 1;
    if (!n && !scene().tracks.castLight && dim > 0.7) { scene().props.castLight = round(dim * 0.62); toast("Dimmed the cast so the light shows. Select Stage to change Cast brightness in Lighting."); }
    done(`Add ${o.name}`, o.id);
    return o;
  }
  // Overlays are part of the picture, so they're only seen through a camera.
  const throughCamera = () => { if (["free", "top", "front", "side"].includes(viewport.view)) viewport.setView("live"); };
  function addText() { const o = doc.add("text", "Text"); done("Add text", o.id); throughCamera(); return o; }
  function addImage(id) { const o = doc.add("image", doc.project.media[id]?.name?.replace(/\.[^.]+$/, "") ?? "Picture", { image: id }); done("Add picture", o.id); throughCamera(); return o; }
  function addSound() { const o = doc.add("audio", "Sound"); return o; }

  // --- Moves and music on the timeline ---
  const nextStart = (o, kinds, t) => Math.min(D_(), ...o.clips.filter(c => kinds.includes(c.kind) && c.start > t + EPS).map(c => c.start));
  function needUma() { const o = doc.activeUma; if (!o) toast("Add an uma from the Umas tab first."); return o; }
  function addMove(kind, ref, { o = needUma(), t = doc.time } = {}) {
    if (!o) return null;
    if (o.type !== "uma") o = needUma();
    if (!o) return null;
    if (o.locked) return void toast(`${o.name} is locked.`);
    t = Math.min(t, D_() - 0.1);
    const tall = !!readModel(valueOf(o, "model", t))?.tall;
    let clip;
    if (kind === "dance") {
      const entry = D.byId.get(ref);
      if (!entry) return null;
      if (tall && !entry.tall) return void toast(`${entry.name} only comes in mini size.`);
      const here = o.clips.find(c => c.kind === "dance" && Math.abs(c.start - t) < 0.5 / doc.project.settings.fps);
      const own = entry.motion ? { ref, sync: false, loop: false } : { ref }, room = nextStart(o, ["dance"], t) - t, long = entry.motion ? round(Math.min(room, entry.seconds)) : room; // a captured move plays once, as it was filmed
      const once = here && D.byId.get(here.ref)?.motion; // it took a captured move's place: that one's length and settings go with it
      if (here) { Object.assign(here, { offset: 0, ...own, ...(entry.motion ? { duration: long, speed: 1 } : once ? { duration: round(room), sync: true, loop: true, speed: 1 } : {}) }); clip = here; }
      else clip = doc.placeClip(o, newClip("dance", t, long, own), ["dance"]);
    } else {
      const entry = E.byId.get(ref);
      if (!entry) return null;
      const long = entry.idle ? 4 : tall ? entry.tallDuration : entry.duration;
      const here = o.clips.find(c => c.kind === "emote" && Math.abs(c.start - t) < 0.5 / doc.project.settings.fps); // on the start of another: that one changes
      if (here) { Object.assign(here, { ref, offset: 0, loop: !!entry.idle, duration: round(Math.min(nextStart(o, ["emote"], t) - t, long)) }); clip = here; }
      else clip = doc.placeClip(o, newClip("emote", t, Math.min(D_() - t, long), { ref, loop: !!entry.idle }), ["emote"]);
    }
    doc.touch(o.id);
    doc.commit(kind === "dance" ? "Add dance" : "Add emote");
    doc.select({ ids: [o.id], clips: [clip] });
    return clip;
  }
  // A walk along a drawn path: two position keys with the path between them, and a walking emote in step with it.
  async function walkPath(o, points, { ref = "walk" } = {}) {
    const t = Math.min(doc.time, D_() - 0.5), id = o.id, pace = await engine.paceOf(o, ref);
    o = doc.get(id);
    if (!o || !points.length) return null;
    const from = valueOf(o, "position", t).slice(), end = points.at(-1), mid = points.slice(0, -1), long = pathOf({ v: from, p: mid }, { v: end }).length;
    if (long < 0.05) return null;
    const full = long / pace, secs = round(Math.max(0.3, Math.min(full, D_() - t)));
    if (o.tracks.position) o.tracks.position = o.tracks.position.filter(k => k.t <= t + EPS || k.t > t + secs + EPS);
    const a = doc.putKey(o, "position", t, from, [0.12, 0.04, 0.88, 0.96]);
    if (mid.length) a.p = mid; else delete a.p;
    delete doc.putKey(o, "position", t + secs, end, "ease").p;
    const clip = doc.placeClip(o, newClip("emote", t, secs, { ref, loop: true, stride: true, face: true, blendIn: 0.2, blendOut: 0.3 }), ["emote"]);
    clip.duration = secs;
    o.open = true;
    doc.touch(o.id); doc.commit("Walk"); doc.select({ ids: [o.id], clips: [clip] });
    if (full > secs * 1.25) toast(`Walk sped up to fit the ${Math.round(secs * 10) / 10} s left in this scene.`, { ms: 4200 });
    return clip;
  }
  // The position keys a walk goes along: they move, stretch and go with it.
  const walkKeys = (o, c) => c.stride ? (o.tracks.position ?? []).filter(k => k.t >= c.start - 0.02 && k.t <= endOf(c) + 0.02) : [];
  function dropWalk(o, c) {
    const own = walkKeys(o, c);
    if (own.length < 2) return;
    delete own[0].p;
    o.tracks.position = o.tracks.position.filter(k => k === own[0] || !own.includes(k));
    if (o.tracks.position.length === 1) doc.keepHeld(o, () => { o.props.position = own[0].v; delete o.tracks.position; });
  }
  // Holds a hand or foot from the playhead on: a foot flat on the floor, a hand on the prop it's touching, or where it is.
  // One that's held already is selected instead.
  function addHold(limb, { o = needUma(), t = doc.time, to = null } = {}) {
    if (!o) return null;
    if (o.locked) return void toast(`${o.name} is locked.`);
    const H = engine.holds, same = c => c.kind === "hold" && c.limb === limb, on = o.clips.findLast(c => same(c) && (c.start <= t + EPS && endOf(c) > t + EPS || H.active(o, c, t)));
    if (on) { doc.select({ ids: [o.id], clips: [on] }); return on; }
    let spot = H.spotOf(o, limb);
    if (!spot) return void toast("She's still loading.");
    t = Math.min(t, D_() - 0.1);
    const foot = isFoot(limb), prop = to ?? H.within(o, limb, spot);
    if (prop) spot = H.onto(o, limb, prop, spot);
    else if (foot) { const down = H.flat(o, limb, spot); if (spot.p.y - down.p.y < H.heightOf(o) * 0.12) spot = down; }
    if (prop && !H.reaches(o, limb, spot)) toast(`${doc.get(prop).name} is out of reach. Bring it closer, or turn on Move whole body.`, { ms: 5000 });
    const next = Math.min(D_(), ...o.clips.filter(c => same(c) && c.start > t + EPS).map(c => c.start));
    const clip = doc.placeClip(o, newClip("hold", t, next - t, { limb, ...H.kept(o, limb, prop ?? "", spot), follow: foot, blendIn: t > EPS ? 0.2 : 0 }), same);
    o.open = true;
    doc.touch(o.id);
    doc.commit(`Hold ${limbName(limb).toLowerCase()}`);
    doc.select({ ids: [o.id], clips: [clip] });
    return clip;
  }
  // Limp from the playhead on (limp.js), for a few seconds. One that's there already is selected instead.
  function addRagdoll({ o = needUma(), t = doc.time } = {}) {
    if (!o) return null;
    if (o.locked) return void toast(`${o.name} is locked.`);
    const same = c => c.kind === "ragdoll", last = o.clips.find(c => same(c) && endOf(c) > t && endOf(c) - t < 2.5 / doc.project.settings.fps && endOf(c) < D_() - 0.1);
    if (last) t = endOf(last); // a frame or two before the end of one is after it: she's hit again
    const on = o.clips.findLast(c => same(c) && c.start <= t + EPS && (endOf(c) > t + EPS || endOf(c) >= D_() - EPS));
    if (on) { doc.select({ ids: [o.id], clips: [on] }); return on; }
    t = Math.min(t, D_() - 0.5);
    const next = Math.min(D_(), ...o.clips.filter(c => same(c) && c.start > t + EPS).map(c => c.start)), room = next - t;
    const clip = doc.placeClip(o, newClip("ragdoll", t, room < 5 ? room : 4), same); // (to the end, if she'd only just be up)
    o.open = true;
    doc.touch(o.id);
    doc.commit("Add ragdoll clip");
    doc.select({ ids: [o.id], clips: [clip] });
    return clip;
  }
  // From the end of a ragdoll on she's where she landed, not back where she fell from.
  function standWhereLanded(c) {
    const o = doc.ownerOf(c), end = endOf(c);
    if (!o || o.locked) return void toast(`${o?.name ?? "She"} is locked.`);
    if (end >= D_() - EPS) return void toast("This clip lasts until the scene ends. Shorten it to give her time to get up.");
    const was = doc.time, at = round(Math.max(c.start, end - Math.min(c.blendOut, c.duration))), f = 1 / doc.project.settings.fps;
    engine.update(Math.max(c.start, at - 0.001), { dt: 0, film: true });
    const lie = engine.limp.lying(o, Math.max(c.start, at - 0.001)), th = engine.things.get(o.id);
    engine.update(was, { dt: 0 });
    if (!lie || !th?.entry) return void toast("She's still loading.");
    const spot = [round(lie.spot.x), round(Math.abs(lie.floor - lie.place.p[1]) < 0.03 ? lie.place.p[1] : lie.floor), round(lie.spot.z)], track = o.tracks.position, now0 = structuredClone(valueOf(o, "position", at));
    const later = track?.find(k => k.t > at + EPS), e = track && keyBefore(track, at) >= 0 ? track[keyBefore(track, at)].e : null;
    if (!track?.length) doc.putKey(o, "position", 0, now0, "hold");
    else if (keyBefore(track, at - f / 2) >= 0) { const k = track[keyBefore(track, at - f / 2)]; if (k.t < at - f * 1.5 && k.e !== "hold") doc.putKey(o, "position", round(at - f), now0, "hold"); else k.e = "hold"; }
    doc.putKey(o, "position", at, spot, later && e && e !== "hold" ? e : "hold");
    o.open = true;
    done("Get up where she lands", o.id, false);
  }
  function addSong({ song = null, media = null, name = "", tempo = null }, { o = null, t = doc.time, label = "Add music" } = {}) {
    let lane = o?.type === "audio" ? o : media && o?.type !== "jukebox" && !song ? null : juke();
    if (!lane) lane = doc.project.objects.find(x => x.type === "audio" && doc.sel.ids.has(x.id)) ?? addSound();
    t = Math.min(t, D_() - 0.1);
    if (media) doc.project.media[media] ??= { name, kind: "audio", ...(tempo ? { tempo } : {}) };
    const here = lane.clips.find(c => Math.abs(c.start - t) < 0.5 / doc.project.settings.fps);
    let clip;
    if (here) { Object.assign(here, { song, media, offset: 0, loop: !!song }); clip = here; }
    else clip = doc.placeClip(lane, newClip("sound", t, nextStart(lane, ["sound"], t) - t, { song, media, loop: !!song }), ["sound"]);
    doc.touch(lane.id);
    doc.commit(label);
    doc.select({ ids: [lane.id], clips: [clip] });
    // A file plays once, for as long as it is (known when it's loaded).
    if (media) { audio.info(clip); const wait = setInterval(() => { const s = audio.info(clip); if (!s) return; clearInterval(wait); if (clip.start + s.buffer.duration < endOf(clip) - EPS && doc.ownerOf(clip)) { clip.duration = round(s.buffer.duration); doc.touch(lane.id); doc.commit(label, { merge: true }); } }, 200); setTimeout(() => clearInterval(wait), 20000); }
    return clip;
  }
  // The selected uma's moves, for the whole cast (each keeps her own place).
  function shareMoves() {
    const from = doc.activeUma, others = doc.project.objects.filter(o => o.type === "uma" && o !== from && !o.locked);
    if (!from || !others.length) return void toast("Add at least two umas first.");
    for (const o of others) {
      const own = o.clips.filter(c => c.kind === "hold" && c.to), limbs = new Set(own.map(c => c.limb)); // what each is holding is hers to keep
      o.clips = [...own, ...JSON.parse(JSON.stringify(from.clips.filter(c => c.kind !== "hold" || !c.to && !limbs.has(c.limb)))).map(c => ({ ...c, id: uid("k") }))].sort((a, b) => a.start - b.start);
    }
    done("Same moves for everyone", from.id, false);
    toast(`Copied ${from.name}'s moves to everyone.`);
  }
  // Moves starting one after another along the line: a wave.
  function stagger(by = 0.15) {
    const umas = doc.project.objects.filter(o => o.type === "uma" && !o.locked).sort((a, b) => now(a, "position")[0] - now(b, "position")[0]);
    umas.forEach((o, i) => { for (const c of o.clips) { if (c.kind === "hold") continue; if (c.kind === "dance") { c.sync = false; c.offset = round(c.offset - i * by); } else c.start = round(Math.min(c.start + i * by, D_() - 0.1)); } });
    done("Stagger the cast", umas.map(o => o.id), false);
  }
  const FORMATIONS = {
    line: (n, i) => [i - (n - 1) / 2, 0], vee: (n, i) => { const k = Math.ceil(i / 2) * (i % 2 ? 1 : -1); return [k, -Math.abs(k) * 0.75]; },
    rows: (n, i) => { const w = Math.ceil(Math.sqrt(n * 1.6)), row = Math.floor(i / w), inRow = Math.min(w, n - row * w); return [i % w - (inRow - 1) / 2 + (row % 2 && inRow === w ? 0.5 : 0), -row]; },
    circle: (n, i) => { const r = Math.max(0.9, n / (2 * Math.PI) * 1.1), a = i / n * 2 * Math.PI; return [Math.sin(a) * r, Math.cos(a) * r - r]; },
  };
  function formation(kind) {
    const umas = doc.project.objects.filter(o => o.type === "uma" && !o.locked), step = umas.some(o => readModel(now(o, "model"))?.tall) ? 1.05 : 0.8;
    umas.forEach((o, i) => { const [x, z] = FORMATIONS[kind](umas.length, i); doc.set(o.id, "position", [round(x * step), now(o, "position")[1], round(z * step)]); });
    done("Line up the cast", umas.map(o => o.id), false);
  }
  function toGround() {
    for (const o of [...doc.sel.ids].map(doc.get)) if (o && ["uma", "prop", "jukebox", "video", "piece", "set"].includes(o.type) && !o.locked) { const p = now(o, "position"); doc.set(o.id, "position", [p[0], round(engine.groundAt(p[0], p[2], Math.max(0.5, p[1] + 1.5)), 1000), p[2]]); }
    done("Drop to the ground");
  }

  // --- Directing ---
  function cutTo(id, t = doc.time) { doc.set(scene().id, "camera", id, { t, key: true }); scene().open = true; done(`Cut to ${doc.get(id)?.name}`, null); }
  function autoCut(bars = 2) {
    const cams = doc.project.objects.filter(o => o.type === "camera" && !o.hidden);
    if (cams.length < 2) return void toast("Add a second camera first to cut between them.");
    const [a, b] = doc.project.range ?? [0, D_()];
    let marks = audio.beatsBetween(a, b).filter(x => x.bar).map(x => x.t);
    if (marks.length < 2) { const bar = 240 / (scene().props.bpm ?? 120); marks = []; for (let t = a; t < b - EPS; t += bar) marks.push(t); }
    const sc = scene(), fps = doc.project.settings.fps, keep = (sc.tracks.camera ?? []).filter(k => k.t < a - EPS || k.t >= b - EPS);
    sc.tracks.camera = keep;
    let last = null;
    const at = [a, ...marks.filter((t, i) => i % bars === 0 && t > a + 0.5)];
    for (const t of at) { const next = cams.filter(c => c.id !== last), pick = next[Math.floor(Math.random() * next.length)]; last = pick.id; doc.putKey(sc, "camera", Math.round(t * fps) / fps, pick.id, "hold"); }
    sc.open = true;
    done("Cut on the beat", null);
    toast(`Added ${at.length} cuts between ${cams.length} cameras.`);
  }
  // Ready-made moves, from where the camera is at the playhead. f(k) for k from 0 to 1 -> { position, target, fov }.
  const V = (a, b) => a.map((n, i) => n + b[i]), scaleTo = (p, t, k) => p.map((n, i) => t[i] + (n - t[i]) * k);
  const turned = (p, t, deg) => { const a = deg * Math.PI / 180, x = p[0] - t[0], z = p[2] - t[2]; return [t[0] + x * Math.cos(a) + z * Math.sin(a), p[1], t[2] - x * Math.sin(a) + z * Math.cos(a)]; };
  const side = (s, k) => { const d = [s.target[0] - s.position[0], s.target[2] - s.position[2]], l = Math.hypot(...d) || 1, far = Math.hypot(...s.position.map((n, i) => n - s.target[i])) * k; return [-d[1] / l * far, 0, d[0] / l * far]; };
  const MOVES = {
    "Circle left": [8, (s, k) => ({ position: turned(s.position, s.target, -90 * k) })], "Circle right": [8, (s, k) => ({ position: turned(s.position, s.target, 90 * k) })],
    "All the way round": [16, (s, k) => ({ position: turned(s.position, s.target, 360 * k) })],
    "Push in": [1, (s, k) => ({ position: scaleTo(s.position, s.target, 1 - 0.5 * k) })], "Pull back": [1, (s, k) => ({ position: scaleTo(s.position, s.target, 1 + 0.9 * k) })],
    "Slide left": [1, (s, k) => { const d = side(s, -0.45 * k); return { position: V(s.position, d), target: V(s.target, d) }; }], "Slide right": [1, (s, k) => { const d = side(s, 0.45 * k); return { position: V(s.position, d), target: V(s.target, d) }; }],
    "Crane up": [1, (s, k) => ({ position: [s.position[0], s.position[1] + 1.6 * k, s.position[2]] })], "Rise from the floor": [1, (s, k) => ({ position: [s.position[0], 0.12 + (s.position[1] - 0.12) * k, s.position[2]] })],
    "Zoom in": [1, (s, k) => ({ fov: s.fov * (1 - 0.5 * k) })],
    "Dolly zoom": [4, (s, k) => { const m = 1 - 0.55 * k; return { position: scaleTo(s.position, s.target, m), fov: 2 * Math.atan(Math.tan(s.fov * Math.PI / 360) / m) * 180 / Math.PI }; }],
  };
  function cameraMove(o, name, seconds = 4) {
    const [n, f] = MOVES[name], s = { ...engine.cameraState(o, true), fov: now(o, "fov") }, t0 = doc.time, span = Math.min(seconds, D_() - t0), a = s.anchor;
    if (span < 0.2) return void toast("Not enough room on the timeline. Move the playhead earlier.");
    for (const path of ["position", "target", "aimOffset", "fov"]) if (o.tracks[path]) o.tracks[path] = o.tracks[path].filter(k => k.t < t0 - EPS || k.t > t0 + span + EPS);
    for (let i = 0; i <= n; i++) {
      const v = f(s, i / n), t = t0 + span * i / n, e = i === n ? "hold" : n > 1 ? "smooth" : "ease";
      if (v.position) doc.putKey(o, "position", t, v.position.map((x, j) => round(a && s.mode === "ride" ? x - a[j] : x)), e);
      if (v.target) doc.putKey(o, a ? "aimOffset" : "target", t, v.target.map((x, j) => round(a ? x - a[j] : x)), e);
      if (v.fov) doc.putKey(o, "fov", t, round(clamp(v.fov, 5, 120)), e);
    }
    o.open = true;
    done(name, o.id, false);
  }

  // --- Copying, splitting, deleting ---
  let board = null;
  function copy() {
    const { keys, clips, ids } = doc.sel;
    if (clips.size) { const list = [...clips].map(c => ({ type: doc.ownerOf(c)?.type, owner: doc.ownerOf(c)?.id, clip: JSON.parse(JSON.stringify(c)) })); board = { what: "clips", from: Math.min(...list.map(x => x.clip.start)), list }; }
    else if (keys.size) {
      const list = [];
      for (const o of doc.project.objects) { for (const [path, track] of Object.entries(o.tracks)) for (const k of track) if (keys.has(k)) list.push({ id: o.id, type: o.type, path, t: k.t, v: structuredClone(k.v), e: k.e, p: structuredClone(k.p) }); for (const c of o.clips) for (const k of c.keys ?? []) if (keys.has(k)) list.push({ id: o.id, type: o.type, pose: true, t: c.start + k.t, bones: structuredClone(k.bones), e: k.e, tall: c.tall }); }
      board = { what: "keys", from: Math.min(...list.map(x => x.t)), list };
    } else if (ids.size) board = { what: "objects", list: [...ids].map(doc.get).filter(o => o && !TYPES[o.type].single).map(o => JSON.parse(JSON.stringify(o))) };
    else return false;
    const n = board.list.length;
    if (!n) return void toast("The stage, effects and picture rows can't be copied.");
    toast(`Copied ${n} ${board.what === "keys" ? "keyframe" : board.what === "clips" ? "clip" : "object"}${n === 1 ? "" : "s"}.`, { ms: 1400 });
    return true;
  }
  function paste() {
    if (!board) return;
    if (board.what === "objects") {
      const made = board.list.map(o => doc.add(o.type, o.name, { ...structuredClone(o.props), ...(o.type === "piece" ? { copy: true } : o.type === "set" ? { taken: false } : {}) }, { tracks: structuredClone(o.tracks), clips: structuredClone(o.clips).map(c => ({ ...c, id: uid("k") })) }));
      doc.relink(new Map(board.list.map((o, i) => [o.id, made[i].id])), made);
      return done("Paste", made.map(o => o.id));
    }
    const at = doc.time - board.from, target = doc.first, added = [], touched = new Set(), several = new Set(board.list.map(x => x.owner)).size > 1;
    if (board.what === "clips") {
      const takes = (q, k) => k === "sound" ? ["jukebox", "audio"].includes(q?.type) : k === "video" ? showsVideo(q) : q?.type === "uma";
      for (const x of board.list) {
        const o = several && doc.get(x.owner) ? doc.get(x.owner) : takes(target, x.clip.kind) ? target : doc.get(x.owner) ?? doc.project.objects.find(q => takes(q, x.clip.kind));
        if (!takes(o, x.clip.kind) || o.locked) continue;
        const c = { ...structuredClone(x.clip), id: uid("k"), start: round(Math.max(0, x.clip.start + at)) };
        if (c.limb) doc.placeClip(o, c, x => x.limb === c.limb); else { o.clips.push(c); o.clips.sort((a, b) => a.start - b.start); }
        added.push(c); touched.add(o.id);
      }
      doc.touch([...touched]); doc.commit("Paste"); doc.select({ ids: [...touched], clips: added.filter(doc.ownerOf) });
      return;
    }
    const poses = board.list.filter(x => x.pose), plain = board.list.filter(x => !x.pose);
    for (const x of plain) { const o = target?.type === x.type ? target : doc.get(x.id); if (!o || !defMap[o.type][x.path]) continue; const k = doc.putKey(o, x.path, x.t + at, structuredClone(x.v), x.e); if (x.p) k.p = structuredClone(x.p); doc.tagKey(k, o.id, x.path); added.push(k); touched.add(o.id); o.open = true; }
    if (poses.length) {
      const o = doc.activeUma;
      if (o) {
        const last = Math.max(...poses.map(x => x.t)) + at;
        let c = doc.clipAt(o, doc.time, ["pose"]);
        if (!c) { const s = round(Math.max(0, doc.time - 0.3)); c = doc.placeClip(o, newClip("pose", s, Math.max(1, last - s + 0.6), { tall: poses[0].tall })); }
        for (const x of poses) { const k = { t: round(Math.max(0, x.t + at - c.start)), e: x.e, bones: structuredClone(x.bones) }; c.keys = c.keys.filter(q => Math.abs(q.t - k.t) > 0.5 / doc.project.settings.fps); c.keys.push(k); added.push(k); }
        c.keys.sort((a, b) => a.t - b.t);
        c.duration = Math.max(c.duration, round(c.keys.at(-1).t + 0.3));
        touched.add(o.id);
      }
    }
    doc.touch([...touched]); doc.commit("Paste"); doc.select({ ids: [...touched], keys: added });
  }
  // Alt-dragging leaves the originals where they are: copies are made, and the drag takes those.
  function copyInPlace() {
    const clips = [], keys = [];
    for (const o of doc.project.objects) {
      for (const c of o.clips.slice()) if (doc.sel.clips.has(c)) { const n = { ...JSON.parse(JSON.stringify(c)), id: uid("k") }; o.clips.push(n); clips.push(n); }
      for (const [path, track] of Object.entries(o.tracks)) for (const k of track.slice()) if (doc.sel.keys.has(k)) { const n = doc.tagKey({ ...structuredClone(k) }, o.id, path); track.push(n); keys.push(n); }
      for (const c of o.clips) for (const k of (c.keys ?? []).slice()) if (doc.sel.keys.has(k)) { const n = structuredClone(k); c.keys.push(n); keys.push(n); }
    }
    doc.sel.clips.clear(); doc.sel.keys.clear();
    for (const c of clips) doc.sel.clips.add(c);
    for (const k of keys) doc.sel.keys.add(k);
  }
  function remove() {
    const { keys, clips, ids } = doc.sel;
    if (keys.size) { doc.removeKeys(new Set(keys)); doc.touch(null); return void doc.commit("Delete keyframes"); }
    if (clips.size && !unlocked().length) return;
    if (clips.size) {
      const gone = new Set(clips), fill = [];
      for (const o of doc.project.objects) if (!o.locked) {
        // Several that went one after another leave the one gap.
        let run = null;
        const gap = () => { const to = run && stand(o, run, gone); if (to) fill.push([o.id, to]); run = null; };
        for (const c of o.clips) if (["dance", "sound"].includes(c.kind)) { if (!gone.has(c)) gap(); else if (run && run.kind === c.kind) run.duration = Math.max(run.duration, endOf(c) - run.start); else { gap(); run = { kind: c.kind, start: c.start, duration: c.duration }; } }
        gap();
        for (const c of o.clips) if (gone.has(c)) dropWalk(o, c); o.clips = o.clips.filter(c => !gone.has(c)); }
      const label = gone.size === 1 ? `Deleted ${labelOf([...gone][0])}.` : `Deleted ${gone.size} clips.`;
      doc.sel.clips.clear(); doc.touch(null); doc.commit("Delete clips");
      const rev = doc.rev;
      if (fill.length) toast(label, { ms: 5000, action: { label: "Fill gap", run: () => { if (doc.rev !== rev) return void toast("The timeline changed. Can't fill the gap automatically."); for (const [, to] of fill) to.put(); doc.touch(fill.map(f => f[0])); doc.commit("Fill gap"); } } });
      return;
    }
    if (!ids.size) return;
    // Taking away a bit of the stage leaves it out. (Without its row it'd be back where it was.)
    const out = [...ids].map(doc.get).filter(o => o?.type === "piece" && !o.props.copy && !o.hidden);
    if (out.length) {
      for (const o of out) { o.hidden = true; ids.delete(o.id); }
      if (ids.size) doc.remove(ids);
      doc.touch(null); doc.commit("Hide scenery"); doc.select({ ids: out.map(o => o.id) });
      return void toast(out.length > 1 ? "Scenery hidden." : `${out[0].name} hidden.`, { action: { label: "Put back", run: () => { doc.remove(out.map(o => o.id)); doc.touch(null); doc.commit("Put scenery back"); doc.emit("select"); } } });
    }
    // A camera that was tracking one of them stays as it is.
    for (const cam of doc.project.objects) if (cam.type === "camera" && !ids.has(cam.id) && !cam.tracks.follow?.length && ids.has(cam.props.follow)) {
      const s = engine.cameraState(cam, true), a = s.anchor, off = v => v.map((n, i) => round(n + a[i])), carry = path => { if (cam.props[path]) cam.props[path] = off(cam.props[path]); for (const k of cam.tracks[path] ?? []) { k.v = off(k.v); if (k.p) k.p = k.p.map(off); } };
      if (!a) continue;
      if (s.mode === "ride") carry("position"); else if (now(cam, "trackSize") && !cam.tracks.fov?.length) cam.props.fov = round(s.fov, 100);
      cam.props.aimOffset ??= [0, 0, 0];
      carry("aimOffset");
      cam.props.target = cam.props.aimOffset; cam.props.aimOffset = [0, 0, 0];
      if (cam.tracks.aimOffset?.length) cam.tracks.target = cam.tracks.aimOffset; else delete cam.tracks.target;
      delete cam.tracks.aimOffset;
    }
    const n = doc.remove(ids);
    if (!n) return void toast(doc.first?.type === "camera" ? "A project needs at least one camera." : "This row can't be deleted. Hide it instead.");
    doc.touch(null); doc.commit("Delete"); doc.emit("select");
  }
  // --- Time for the whole scene ---
  // More of it, from `t` on: what's playing there goes on for longer, and everything after comes that much later.
  function insertTime(by, t = doc.time) {
    const s = doc.scene;
    by = Math.min(by, round(3600 - s.duration));
    if (by < EPS) return void toast("A scene can be an hour long at most.");
    const late = x => x >= t - EPS ? round(x + by) : x;
    for (const o of s.objects) {
      for (const track of Object.values(o.tracks)) for (const k of track) k.t = late(k.t);
      const after = (kind, limb) => o.clips.some(c => c.kind === kind && c.limb === limb && Math.abs(c.start - t) < 0.02);
      const longer = o.clips.filter(c => c.start < t - EPS && (endOf(c) > t + EPS || Math.abs(endOf(c) - t) <= 0.02 && after(c.kind, c.limb)));
      for (const c of o.clips) {
        if (!longer.includes(c)) { c.start = late(c.start); continue; }
        for (const k of c.keys ?? []) if (c.start + k.t >= t - EPS) k.t = round(k.t + by);
        c.duration = round(c.duration + by);
      }
    }
    for (const m of s.markers) m.t = late(m.t);
    if (s.range) s.range = s.range.map(late);
    for (const f of doc.project.film) if (f.scene === s.id) for (const k of ["from", "to"]) if (f[k] !== null) f[k] = late(f[k]);
    s.duration = round(s.duration + by);
    doc.film(); doc.touch(null); doc.commit("Insert time");
  }
  // Puts a keyframe at t that leaves how it moves as it was: what it gives back does so. (Worked out before any are put there.)
  function keyOn(o, path, t) {
    const track = o.tracks[path], i = keyBefore(track, t), k = track[i], next = track[i + 1];
    if (!k || !next || t - k.t < EPS) return () => {};
    const v = structuredClone(valueOf(o, path, t)), x = (t - k.t) / (next.t - k.t), e = k.e === "smooth" && k.p ? "ease" : k.e, two = e === "hold" ? ["hold", "hold"] : splitEase(e, x);
    if (two) return () => { const n = track[track.indexOf(k) + 1], own = splitEase(k.e === "smooth" ? "ease" : k.e, (t - k.t) / (n.t - k.t)) ?? two, made = doc.putKey(o, path, t, v, own[1]); if (made !== k) k.e = own[0]; made.e = own[1]; };
    // One that goes by its neighbours, or bounces: a few on the way, close enough together.
    const n = Math.min(40, Math.ceil((next.t - k.t) / 0.15)), on = [t, ...Array.from({ length: n - 1 }, (_, j) => k.t + (next.t - k.t) * (j + 1) / n)].filter(u => u > k.t + 0.03 && u < next.t - 0.03 && (u === t || Math.abs(u - t) > 0.05)).map(u => [u, u === t ? v : structuredClone(valueOf(o, path, u))]);
    if (!on.some(q => q[0] === t)) on.push([t, v]);
    return () => { k.e = "linear"; for (const [u, w] of on) doc.putKey(o, path, u, w, "linear").e = "linear"; };
  }
  // And less: everything from a to b goes, and what comes after moves up to a.
  function removeTime(a, b) {
    const s = doc.scene, by = b - a, sooner = x => x >= b - EPS ? round(x - by) : Math.min(x, a), D0 = s.duration;
    if (D0 - by < 0.5) return void toast("A scene needs at least half a second.");
    for (const o of s.objects) {
      const clips = [];
      doc.keepHeld(o, () => { for (const [path, track] of Object.entries(o.tracks)) {
        const def = defMap[o.type][path], moves = def && !isStep(def) && track.length > 1 && track[0].t < b - EPS && track.at(-1).t > a + EPS, f = 1 / doc.project.settings.fps;
        if (moves) { // up to the cut and after it, it moves just as it did
          const then = structuredClone(valueOf(o, path, b)), until = a > f + EPS && track[0].t >= a - f ? structuredClone(valueOf(o, path, a - f)) : undefined; // (nothing's happened yet by the cut: it stays so)
          for (const put of [keyOn(o, path, b), a > f + EPS && track[0].t < a - f && keyOn(o, path, a - f)]) if (put) put();
          if (until !== undefined) doc.putKey(o, path, round(a - f), until, "linear");
          if (!track.some(k => k.t >= b - EPS)) doc.putKey(o, path, b, then, "linear");
          o.tracks[path] = o.tracks[path].filter(k => k.t <= a - f + EPS || k.t >= b - EPS);
          for (const k of o.tracks[path]) if (k.t >= b - EPS) k.t = round(k.t - by); else if (Math.abs(k.t - a + f) < EPS) { delete k.p; if (o.tracks[path].at(-1) !== k) k.e = "linear"; }
          continue;
        }
        const gone = track.filter(k => k.t > a + EPS && k.t < b - EPS), then = gone.length ? structuredClone(valueOf(o, path, b)) : null;
        const left = track.filter(k => !gone.includes(k)), meets = left.some(k => Math.abs(k.t - b) <= EPS);
        for (const k of left) if (k.t >= b - EPS) k.t = round(k.t - by);
        o.tracks[path] = left.filter((k, i) => !(meets && i + 1 < left.length && Math.abs(left[i + 1].t - k.t) < EPS));
        if (gone.length && !meets && !def?.event) doc.putKey(o, path, a, then, gone.at(-1).e); // where it had got to by the end of what's gone
      } });
      for (const c of [...o.clips]) {
        const end = endOf(c), inside = k => c.start + k.t > a + EPS && c.start + k.t < b - EPS;
        if (end <= a + EPS) clips.push(c);
        else if (c.start >= b - EPS) { c.start = round(c.start - by); clips.push(c); }
        else if (c.start < a - EPS && end > b + EPS && (c.keys || c.limb || c.stride)) { if (c.keys) { c.keys = c.keys.filter(k => !inside(k)); for (const k of c.keys) if (c.start + k.t >= b - EPS) k.t = round(k.t - by); } c.duration = round(c.duration - by); clips.push(c); }
        else {
          const rest = end > b + 0.03 ? doc.splitClip(o, c, b) : null, by0 = b - c.start;
          if (!rest && end > b + 0.03 && by0 > 0) { // it had only just begun
            if ("offset" in c) c.offset = round(c.offset + by0 * (c.speed ?? 1));
            c.start = round(a); c.duration = round(c.duration - by0); clips.push(c);
            continue;
          }
          if (c.start < a - 0.03) { c.duration = round(a - c.start); if (c.keys) c.keys = c.keys.filter(k => k.t <= c.duration + EPS); clips.push(c); }
          if (rest) { rest.start = round(a); clips.push(rest); }
        }
      }
      o.clips = clips.sort((x, y) => x.start - y.start);
    }
    s.markers = s.markers.filter(m => m.t <= a + EPS || m.t >= b - EPS);
    for (const m of s.markers) m.t = sooner(m.t);
    s.range = null;
    for (const f of doc.project.film) if (f.scene === s.id) for (const k of ["from", "to"]) if (f[k] !== null) f[k] = sooner(f[k]);
    doc.project.film = doc.project.film.filter((f, i, all) => f.scene !== s.id || f === doc.shot || f.from === null || f.to === null || f.to - f.from > 0.02); // (a use of the scene that was all in what's gone)
    s.duration = round(D0 - by);
    doc.film(); doc.touch(null); doc.commit("Cut out time"); doc.setTime(Math.min(a, s.duration)); doc.emit("select");
  }
  // What could take the place of a clip that goes: the one before it carries on, or else the one after starts sooner.
  function stand(o, c, but = new Set([c])) {
    const like = o.clips.filter(x => x.kind === c.kind && (x.limb ?? "") === (c.limb ?? "") && !but.has(x)), dance = c.kind === "dance";
    const before = like.findLast(x => x.start < c.start && endOf(x) <= c.start + 0.05), after = like.find(x => x.start >= endOf(c) - 0.05);
    if (before && (dance || endOf(before) >= c.start - 0.05) && (before.loop || c.kind === "pose" || c.kind === "hold")) return { x: before, put() { before.duration = round((after && endOf(c) > after.start - 0.05 ? after.start : endOf(c)) - before.start); } };
    if (after && (dance || after.start <= endOf(c) + 0.05) && !after.stride) return { x: after, put() { const by = after.start - c.start; after.start = round(c.start); if (after.loop) after.duration = round(after.duration + by); } };
    return null;
  }
  function removeAndFill(o, c) {
    const to = stand(o, c);
    o.clips = o.clips.filter(x => x !== c);
    to?.put();
    doc.sel.clips.clear(); done("Delete and fill gap", o.id, false); doc.emit("select");
  }
  // The selected clips that can be changed; it says so if none can.
  function unlocked() { const all = [...doc.sel.clips], list = all.filter(c => !doc.ownerOf(c)?.locked); if (all.length && !list.length) toast(`${doc.ownerOf(all[0]).name} is locked.`); return list; }
  function duplicate() {
    const { clips, keys, ids } = doc.sel;
    if (clips.size) { const made = []; const list = unlocked().filter(doc.ownerOf); if (!list.length) return; for (const c of list) { const o = doc.ownerOf(c), n = { ...JSON.parse(JSON.stringify(c)), id: uid("k"), start: round(endOf(c)) }; if (n.start >= D_() - 0.05) continue; if (n.limb) doc.placeClip(o, n, x => x.limb === n.limb); else { o.clips.push(n); o.clips.sort((a, b) => a.start - b.start); } made.push(n); } if (!made.length) return void toast("No room left after this clip. Extend the scene in Project settings."); doc.touch(null); doc.commit("Duplicate"); return doc.select({ clips: made }); }
    if (keys.size) { copy(); return paste(); }
    const made = doc.duplicate([...ids], { wide: Object.fromEntries([...ids].map(id => { const o = doc.get(id), th = engine.things.get(id); return [id, o?.type === "piece" && th?.made ? th.half.x * 2 * now(o, "size") + 0.1 : o?.type === "video" ? (th?.wide ?? 1.8) * now(o, "size") + 0.1 : o?.type === "set" && th?.made ? Math.min(1.2, th.half.x * 2 * now(o, "size") + 0.1) : 0]; })) });
    // The jukebox plays the songs, so there's only one: another of it is just for show.
    for (const j of [...ids].map(doc.get)) if (j?.type === "jukebox") {
      const by = v => [round(v[0] + 0.8 * now(j, "size")), v[1], v[2]], tracks = structuredClone(Object.fromEntries(["position", "rotation", "size", "visible"].filter(k => j.tracks[k]).map(k => [k, j.tracks[k]])));
      for (const k of tracks.position ?? []) { k.v = by(k.v); if (k.p) k.p = k.p.map(by); }
      made.push(doc.add("set", "Extra jukebox", { what: "jukebox", position: by(j.props.position ?? now(j, "position")), rotation: [...now(j, "rotation")], size: now(j, "size") }, { tracks }));
    }
    if (made.length) done("Duplicate", made.map(o => o.id));
  }
  function split(t = doc.time) {
    const list = doc.sel.clips.size ? unlocked() : doc.project.objects.filter(o => !doc.sel.ids.size || doc.sel.ids.has(o.id)).flatMap(o => o.locked ? [] : o.clips.filter(c => c.start < t && endOf(c) > t));
    if (doc.sel.clips.size && !list.length) return;
    const made = list.map(c => doc.splitClip(doc.ownerOf(c), c, t)).filter(Boolean);
    if (!made.length) return void toast("Put the playhead over a clip to split it.");
    doc.touch(null); doc.commit("Split"); doc.select({ clips: made });
  }
  // Keys for where the selected things are now.
  function keyPlace() {
    const paths = { uma: ["position", "rotation", "size"], prop: ["position", "rotation", "size"], video: ["position", "rotation", "size"], piece: ["position", "rotation", "size"], set: ["position", "rotation", "size", "strength"], jukebox: ["position", "rotation"], camera: ["position", "target", "fov"], light: ["position", "target", "intensity"], text: ["x", "y", "size", "angle", "opacity"], image: ["x", "y", "size", "angle", "opacity"], layer: ["x", "y", "size", "angle", "opacity"] };
    let n = 0;
    for (const id of doc.sel.ids) { const o = doc.get(id); for (const path of [...paths[o?.type] ?? [], ...o?.type === "camera" && o.tracks.roll?.length ? ["roll"] : []]) { if (path === "target" && now(o, "follow")) continue; doc.putKey(o, path, doc.time, structuredClone(now(o, path))); o.open = true; n++; } }
    if (!n) return void toast("Select something to keyframe first.");
    doc.touch(null); doc.commit("Add keyframes");
  }
  function jumpKey(by) {
    const times = new Set(), only = doc.sel.ids.size ? [...doc.sel.ids].map(doc.get) : doc.project.objects;
    for (const o of only) { for (const track of Object.values(o.tracks)) for (const k of track) times.add(k.t); for (const c of o.clips) { times.add(c.start); times.add(endOf(c)); for (const k of c.keys ?? []) times.add(round(c.start + k.t)); } }
    const list = [...times].filter(t => t <= D_()).sort((a, b) => a - b), e = 0.4 / doc.project.settings.fps, t = by > 0 ? list.find(x => x > doc.time + e) : list.findLast(x => x < doc.time - e);
    if (t !== undefined) doc.setTime(t);
  }
  return { insertTime, removeTime, stand, removeAndFill, elsewhere, follow, trackPart, trackHow, fitEveryone, addVideo, addPiece, addSet, takeFx, reachOf, putBack, addUma, changeUma, addProp, attach, setStage, addCamera, addLight, addText, addImage, addSound, addMove, addHold, addRagdoll, standWhereLanded, addSong, walkPath, walkKeys, shareMoves, stagger, formation, toGround, cutTo, autoCut, cameraMove, MOVES: Object.keys(MOVES),
    copy, paste, copyInPlace, remove, duplicate, split, keyPlace, jumpKey, scene, juke, get canPaste() { return !!board; } };
}
