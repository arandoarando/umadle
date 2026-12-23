// The open project: every edit goes through here, so undo, autosave, the timeline and the stage all hear
// about it. A drag edits the project as it goes (`live`) and becomes one undo step when it ends (`commit`).
import { EPS, TYPES, defMap, endOf, findObject, isStep, keyAt, newObject, newScene, newShot, renumber, sceneOf, shotSpan, splitPath, valueOf } from "./model.js?v=28ee42dd";
import { clamp, emitter, round, uid } from "./util.js?v=aacc31de";
import { settings } from "./store.js?v=e3dfaa0a";
import { rebase } from "./holds.js?v=1e07e6fe";

const UNDO_MAX = 200, UNDO_LEAST = 20, UNDO_ROOM = 5e7; // steps, and the letters they may hold between them: a long pose animation is half a million a step
export function createDoc() {
  const { on, emit } = emitter();
  let project = null, rev = 0, savedRev = 0;
  // Undo steps hold only the parts that changed: { label, scene, before: Map(part -> json), after: Map }. The parts are
  // the project's own ("head"), each scene's ("s1#") and each object's ("s1/u42").
  let undo = [], redo = [], shown = new Map(), live = false, lastLabel = "", lastAt = 0;
  const sel = { ids: new Set(), keys: new Set(), clips: new Set(), part: null }; // object ids, key objects, clip objects
  let time = 0, shot = null;
  const times = new Map(); // scene id -> where its playhead was left

  const sceneParts = s => {
    const parts = new Map([[`${s.id}#`, JSON.stringify({ name: s.name, duration: s.duration, markers: s.markers, range: s.range, order: s.objects.map(o => o.id) })]]);
    for (const o of s.objects) parts.set(`${s.id}/${o.id}`, JSON.stringify(o));
    return parts;
  };
  // Only the open scene, and any other an edit reached into, is read again.
  let parted = new Map(), stale = new Set();
  function partsOf(p) {
    const next = new Map(), parts = new Map([["head", JSON.stringify({ name: p.name, settings: p.settings, media: p.media, film: p.film, scenes: p.scenes.map(s => s.id) })]]);
    for (const s of p.scenes) { const own = s.id === p.scene || stale.has(s.id) || !parted.has(s.id) ? sceneParts(s) : parted.get(s.id); next.set(s.id, own); for (const [k, v] of own) parts.set(k, v); }
    parted = next;
    stale.clear();
    return parts;
  }
  function open(next) {
    project = next;
    rev++; savedRev = rev;
    undo = []; redo = [];
    parted = new Map();
    shown = partsOf(project);
    live = false;
    sel.ids.clear(); sel.keys.clear(); sel.clips.clear(); sel.part = null;
    times.clear();
    time = 0;
    shot = project.film.find(f => f.scene === project.scene)?.id ?? null;
    emit("open");
    emit("change", { all: true });
    emit("scene");
    emit("select");
  }
  // Something changed: the stage and panels redraw. `ids`: the objects touched (all when left out).
  function touch(ids) { rev++; live = true; emit("change", { ids: ids ? new Set([ids].flat()) : null, all: !ids }); }
  function commit(label = "Edit", { merge = false } = {}) {
    const own = sel.clips.size && new Set(project.objects.flatMap(o => o.clips)), gone = [...sel.clips].filter(c => !own.has(c));
    if (gone.length) { for (const c of gone) sel.clips.delete(c); emit("select"); }
    if (grouped) return false;
    const now = partsOf(project), before = new Map(), after = new Map();
    for (const [k, v] of now) if (shown.get(k) !== v) { before.set(k, shown.get(k) ?? null); after.set(k, v); }
    for (const [k, v] of shown) if (!now.has(k)) { before.set(k, v); after.set(k, null); }
    live = false;
    if (!before.size) return false;
    const last = undo.at(-1);
    if (merge && last && lastLabel === label && performance.now() - lastAt < 900 && [...before.keys()].every(k => last.after.has(k))) for (const [k, v] of after) last.after.set(k, v);
    else undo.push({ label, scene: project.scene, before, after });
    trim();
    redo = [];
    shown = now;
    lastLabel = label; lastAt = performance.now();
    project.modified = Date.now();
    emit("commit", label);
    return true;
  }
  function trim() {
    let from = Math.max(0, undo.length - UNDO_MAX), room = UNDO_ROOM;
    for (let i = undo.length - 1; i >= from; i--) { for (const v of undo[i].before.values()) room -= v?.length ?? 0; if (room < 0 && undo.length - i > UNDO_LEAST) from = i + 1; }
    if (from) undo.splice(0, from);
  }
  function apply(parts, at) {
    const was = project.scene, scenes = new Map(project.scenes.map(s => [s.id, s])), changed = new Map(); // scene id -> { head, objects: Map }
    let head = null;
    for (const [k, v] of parts) {
      if (k === "head") { head = JSON.parse(v); continue; }
      const [, id, sign, rest] = /^([^#/]+)([#/])(.*)$/.exec(k), c = changed.get(id) ?? changed.set(id, { head: undefined, objects: new Map() }).get(id);
      if (sign === "#") c.head = v && JSON.parse(v); else c.objects.set(rest, v);
    }
    for (const [id, c] of changed) {
      if (c.head === null) { scenes.delete(id); continue; }
      let s = scenes.get(id);
      if (!s) scenes.set(id, s = { id, objects: [], thumb: null });
      const map = new Map(s.objects.map(o => [o.id, o]));
      for (const [oid, v] of c.objects) if (v === null) map.delete(oid); else map.set(oid, JSON.parse(v));
      const { order, ...rest } = c.head ?? { order: s.objects.map(o => o.id) };
      Object.assign(s, rest);
      s.objects = order.map(oid => map.get(oid)).filter(Boolean);
      stale.add(id);
    }
    if (head) { const { scenes: order, settings: set, ...rest } = head; Object.assign(project, rest); Object.assign(project.settings, set); project.scenes = order.map(id => scenes.get(id)).filter(Boolean); }
    // Back to the scene the edit was made in, so it's seen.
    const to = scenes.has(at) && project.scenes.some(s => s.id === at) ? at : project.scenes.some(s => s.id === was) ? was : project.scenes[0].id;
    project.scene = to;
    shown = partsOf(project);
    if (to !== was) { times.set(was, time); sel.ids.clear(); sel.keys.clear(); sel.clips.clear(); time = Math.min(times.get(to) ?? 0, project.settings.duration); }
    if (!project.film.some(f => f.id === shot && f.scene === to)) shot = project.film.find(f => f.scene === to)?.id ?? null;
    const map = new Map(project.objects.map(o => [o.id, o]));
    // The selection carries over by where things are.
    const keys = [...sel.keys].map(k => k._at).filter(Boolean), clips = new Set([...sel.clips].map(c => c.id));
    sel.keys.clear(); sel.clips.clear();
    for (const id of [...sel.ids]) if (!map.has(id)) sel.ids.delete(id);
    for (const o of project.objects) for (const c of o.clips) if (clips.has(c.id)) sel.clips.add(c);
    for (const [id, path, t] of keys) { const k = keyAt(map.get(id)?.tracks[path], t); if (k) sel.keys.add(tagKey(k, id, path)); }
    rev++;
    live = false;
    time = Math.min(time, project.settings.duration);
    emit("change", { all: true });
    emit("scene");
    emit("select");
    if (to !== was) emit("time", time);
  }
  function step(from, to, side) {
    if (live) commit("Edit");
    const s = from.pop();
    if (!s) return null;
    to.push(s);
    lastLabel = "";
    apply(s[side], s.scene);
    emit("commit", null);
    return s.label;
  }

  // --- Scenes ---
  // Opens another scene (or the same one at another shot of the film). Not an edit: nothing to undo, nothing to save.
  function goScene(id, { shot: at = null, t = null } = {}) {
    if (!project.scenes.some(s => s.id === id)) return;
    const f = project.film.find(x => x.id === at) ?? (project.film.find(x => x.id === shot && x.scene === id) ?? project.film.find(x => x.scene === id));
    if (id !== project.scene) {
      if (live) commit("Edit");
      const clean = rev === savedRev;
      times.set(project.scene, time);
      project.scene = id;
      sel.ids.clear(); sel.keys.clear(); sel.clips.clear(); sel.part = null;
      rev++;
      if (clean) savedRev = rev;
      shot = f?.id ?? null;
      time = clamp(t ?? times.get(id) ?? 0, 0, project.settings.duration);
      emit("change", { all: true, scene: true });
      emit("scene");
      emit("select");
      emit("time", time);
      return;
    }
    if (f && f.id !== shot) { shot = f.id; emit("scene"); }
    if (t !== null) setTime(t);
  }
  const setTime = t => { time = Math.max(0, Math.min(project?.settings.duration ?? 0, t)); emit("time", time); };
  const freeName = base => { const used = new Set(project.scenes.map(s => s.name)); let n = base, i = 2; const stem = base.replace(/ \d+$/, ""); while (used.has(n)) n = `${stem} ${i++}`; return n; };
  // Puts a scene in the project, after the shot that's open, and opens it.
  function addScene(made, label = "Add scene") {
    made.name = freeName(made.name);
    renumber(made);
    const f = newShot(made.id), at = project.film.findIndex(x => x.id === shot);
    project.scenes.push(made);
    project.film.splice(at < 0 ? project.film.length : at + 1, 0, f);
    touch([]);
    commit(label);
    goScene(made.id, { shot: f.id, t: 0 });
    return made;
  }
  const emptyScene = () => newScene(`Scene ${project.scenes.length + 1}`, project.settings.duration);
  const copyScene = (id = project.scene) => ({ ...JSON.parse(JSON.stringify(sceneOf(project, id))), id: uid("s"), name: sceneOf(project, id).name.replace(/( copy| \d+)?$/, m => m && m !== " copy" ? m : " copy") });
  function removeShot(id) {
    const i = project.film.findIndex(f => f.id === id), f = project.film[i];
    if (!f) return null;
    const last = project.film.filter(x => x.scene === f.scene).length === 1;
    if (last && project.scenes.length === 1) return null;
    const next = project.film[i + 1] ?? project.film[i - 1];
    if (id === shot || last && f.scene === project.scene) { const to = last && next.scene === f.scene ? project.film.find(x => x.scene !== f.scene) : next; goScene(to.scene, { shot: to.id }); }
    project.film = project.film.filter(x => x.id !== id);
    if (last) { project.scenes = project.scenes.filter(s => s.id !== f.scene); }
    touch([]);
    commit(last ? "Delete scene" : "Take out of the video");
    emit("scene");
    return last ? "scene" : "shot";
  }
  const film = () => { touch([]); emit("scene"); };
  const reached = id => { stale.add(id); }; // an edit changed a scene that isn't open

  // Remembers where a key is (non-enumerable, so it's never saved).
  function tagKey(k, id, path) { Object.defineProperty(k, "_at", { value: [id, path, k.t], writable: true, configurable: true, enumerable: false }); return k; }
  const get = id => project ? findObject(project, id) : null;

  // --- Values and keys ---
  function putKey(obj, path, t, v, e) {
    t = round(Math.max(0, t));
    const track = obj.tracks[path] ??= [], near = keyAt(track, t, 0.5 / project.settings.fps - EPS);
    if (near) { near.v = v; if (e) near.e = e; return near; }
    const def = defMap[obj.type][path], i = track.findIndex(k => k.t > t), prev = track[(i < 0 ? track.length : i) - 1];
    const key = tagKey({ t, v, e: e ?? prev?.e ?? (isStep(def) ? "hold" : settings.defaultEase) }, obj.id, path);
    if (prev?.p && i > 0) { const [a, b] = splitPath(prev, track[i], (t - prev.t) / (track[i].t - prev.t)); if (a.length) prev.p = a; else delete prev.p; if (b.length) key.p = b; }
    if (i < 0) track.push(key); else track.splice(i, 0, key);
    return key;
  }
  // Setting a value, the way animation programs do: on a property that has keys (or with Auto-key on) it
  // sets the key at the playhead; otherwise it's the value for the whole project.
  function set(id, path, v, { t = time, key = null } = {}) {
    const obj = get(id), def = defMap[obj?.type]?.[path];
    if (!def) return;
    const track = obj.tracks[path];
    if (def.key && (track?.length || (key ?? settings.autoKey))) {
      if (!track?.length && t > EPS) putKey(obj, path, 0, valueOf(obj, path, 0)); // so it moves from where it was
      putKey(obj, path, t, v);
    } else obj.props[path] = v;
    touch(id);
  }
  // Runs `f`, which may take away the keys she moves by. Where she was put changes with that; what's held in the world doesn't.
  function keepHeld(o, f) {
    const was = { position: o.props.position, rotation: o.props.rotation };
    f();
    if (o.type === "uma" && (was.position !== o.props.position || was.rotation !== o.props.rotation)) for (const c of o.clips) if (c.kind === "hold" && !c.to) rebase(c, was, o.props);
  }
  // Several changes that undo as one.
  let grouped = false;
  function group(label, f, merge) { grouped = true; try { return f(); } finally { grouped = false; commit(label, merge); } }
  function toggleKey(id, path, t = time) {
    const obj = get(id), paths = [path].flat(), here = p => keyAt(obj.tracks[p], t, 0.5 / project.settings.fps), near = paths.some(here); // (several that are one thing in the panel go together)
    for (const p of paths) {
      const track = obj.tracks[p], k = here(p);
      if (k) {
        track.splice(track.indexOf(k), 1);
        sel.keys.delete(k);
        if (!track.length) keepHeld(obj, () => { obj.props[p] = k.v; delete obj.tracks[p]; });
      } else if (!near) {
        putKey(obj, p, t, defMap[obj.type][p].event ? true : structuredClone(valueOf(obj, p, t)));
        obj.open = true;
      }
    }
    touch(id);
    commit(near ? "Remove keyframe" : "Add keyframe");
  }
  function removeKeys(keys) {
    for (const o of project.objects) {
      keepHeld(o, () => { for (const [path, track] of Object.entries(o.tracks)) {
        const left = track.filter(k => !keys.has(k));
        if (left.length === track.length) continue;
        if (left.length) o.tracks[path] = left; else { o.props[path] = track[0].v; delete o.tracks[path]; }
      } });
      for (const c of o.clips) if (c.keys) c.keys = c.keys.filter(k => !keys.has(k));
    }
    sel.keys.clear();
  }

  // --- Objects ---
  function add(type, name, props, extra) {
    if (TYPES[type].single) return project.objects.find(o => o.type === type);
    const used = new Set(project.objects.map(o => o.name));
    let n = name ?? TYPES[type].label, i = 2;
    while (used.has(n)) n = `${name ?? TYPES[type].label} ${i++}`;
    const obj = newObject(type, n, props, extra);
    // After the last of its kind, else above the stage's rows.
    const kin = project.objects.findLastIndex(o => o.type === type), single = project.objects.findIndex(o => TYPES[o.type].single);
    project.objects.splice(kin >= 0 ? kin + 1 : single < 0 ? project.objects.length : type === "uma" ? 0 : single, 0, obj);
    renumber(project);
    return obj;
  }
  function remove(ids) {
    const gone = new Set([...ids].filter(id => { const o = get(id); return o && !TYPES[o.type].single; }));
    const cams = project.objects.filter(o => o.type === "camera");
    if (cams.length && cams.every(c => gone.has(c.id))) gone.delete(cams[0].id); // there's always a camera to film with
    if (!gone.size) return 0;
    project.objects = project.objects.filter(o => !gone.has(o.id));
    // Anything that pointed at them lets go.
    for (const o of project.objects) for (const d of Object.values(defMap[o.type])) {
      if (d.type !== "ref") continue;
      const lost = v => gone.has(String(v ?? "").split("|")[0]);
      const stand = d.path === "camera" ? project.objects.find(x => x.type === "camera")?.id ?? "" : "";
      if (lost(o.props[d.path])) o.props[d.path] = stand;
      for (const k of o.tracks[d.path] ?? []) if (lost(k.v)) k.v = stand;
    }
    for (const id of gone) sel.ids.delete(id);
    sel.clips.clear(); sel.keys.clear();
    return gone.size;
  }
  // wide: how far to step each to the side, by id, for what's bigger than a step.
  function duplicate(ids, { wide = {} } = {}) {
    const made = [], ids2 = new Map(), list = ids.map(get).filter(o => o && !TYPES[o.type].single);
    const shift = Math.max(list.some(o => o.type === "uma") ? 0.7 : 0.3, ...list.map(o => wide[o.id] ?? 0)), move = v => [round(v[0] + shift), v[1], v[2]]; // all of them by as much, so a hand on a prop's still on it
    for (const o of list) {
      const copy = JSON.parse(JSON.stringify(o));
      if (o.type === "set") copy.props.taken = false;
      if (o.type === "piece") copy.props.copy = true; // the one that's in the stage's model can only be taken out once
      const made1 = add(o.type, o.name.replace(/ \d+$/, "") || o.name, copy.props, { tracks: copy.tracks, clips: copy.clips.map(c => ({ ...c, id: uid("k") })) });
      if (["uma", "prop", "light", "video", "piece", "set"].includes(o.type)) { // a step to the side, keys and all, but for what's in somebody's hand
        const free = t => o.type !== "prop" || !valueOf(o, "attach", t);
        if (free(0)) made1.props.position = move(copy.props.position ?? defMap[o.type].position.def);
        for (const k of made1.tracks.position ?? []) if (free(k.t)) { k.v = move(k.v); if (k.p) k.p = k.p.map(move); }
      }
      made.push(made1);
      ids2.set(o.id, made1.id);
    }
    relink(ids2, made);
    return made;
  }
  // Things copied together hold on to each other's copies, not the ones they were copied from. ids: old -> new.
  function relink(ids, list) {
    const other = v => { const [id, bone] = String(v ?? "").split("|"); return ids.has(id) ? `${ids.get(id)}|${bone}` : v; };
    for (const o of list) {
      for (const c of o.clips) if (c.kind === "hold" && ids.has(c.to)) c.to = ids.get(c.to);
      if (o.props.attach) o.props.attach = other(o.props.attach);
      for (const k of o.tracks.attach ?? []) k.v = other(k.v);
    }
  }

  // --- Clips ---
  const clipAt = (obj, t, kinds) => obj.clips.filter(c => (!kinds || kinds.includes(c.kind)) && c.start <= t + EPS && endOf(c) > t + EPS).sort((a, b) => b.start - a.start)[0] ?? null;
  // Puts a clip in at its start: whatever of `over` kinds is playing there stops for it.
  // over: the kinds it takes the place of, or a test for them.
  function placeClip(obj, clip, over = []) {
    const same = typeof over === "function" ? over : c => over.includes(c.kind);
    for (const c of obj.clips) if (same(c) && c.start < clip.start - EPS && endOf(c) > clip.start + EPS) c.duration = round(clip.start - c.start);
    obj.clips = obj.clips.filter(c => !(same(c) && c.start >= clip.start - EPS && endOf(c) <= endOf(clip) + EPS));
    for (const c of [...obj.clips]) if (same(c) && Math.abs(c.start - clip.start) <= EPS) { // it starts here too, and goes on for longer: the rest of it comes after
      const rest = splitClip(obj, c, endOf(clip));
      if (rest && "blendIn" in rest) rest.blendIn = c.blendIn || 0.2;
      obj.clips.splice(obj.clips.indexOf(c), 1);
    }
    for (const c of obj.clips) if (same(c) && c.start >= clip.start && c.start < endOf(clip) - EPS) clip.duration = round(c.start - clip.start);
    obj.clips.push(clip);
    obj.clips.sort((a, b) => a.start - b.start);
    return clip;
  }
  let locked = () => false; // whether a dance is going by the music at t, wherever its clip starts (main.js says)
  function splitClip(obj, clip, t) {
    if (t <= clip.start + 0.02 || t >= endOf(clip) - 0.02) return null;
    const at = t - clip.start, right = JSON.parse(JSON.stringify(clip));
    Object.assign(right, { id: uid("k"), start: round(t), duration: round(clip.duration - at) });
    clip.duration = round(at);
    if (clip.kind === "pose") { right.keys = right.keys.filter(k => k.t >= at - EPS).map(k => ({ ...k, t: round(k.t - at) })); clip.keys = clip.keys.filter(k => k.t <= at + EPS); }
    else if (clip.kind === "ragdoll") right.push = right.lift = 0; // (she goes on from how she's lying)
    else if (clip.kind !== "hold" && !locked(clip, t)) right.offset = round((clip.offset ?? 0) + at * (clip.speed ?? 1));
    if ("fadeIn" in clip) { right.fadeIn = 0; clip.fadeOut = 0; } else if (clip.kind === "hold") right.blendIn = clip.blendIn || 0.2; else if (clip.kind !== "ragdoll") right.blendIn = clip.blendOut = 0; // (one hold runs into the next, so moving the second half makes a move of it)
    obj.clips.push(right);
    obj.clips.sort((a, b) => a.start - b.start);
    return right;
  }
  const ownerOf = clip => project.objects.find(o => o.clips.includes(clip)) ?? null;

  // --- Selection ---
  function select({ ids = null, keys = null, clips = null, add: more = false, part = null } = {}) {
    if (!more) { if (ids || clips || keys) { sel.keys.clear(); sel.clips.clear(); } if (ids) sel.ids.clear(); }
    for (const id of ids ?? []) more && sel.ids.has(id) && !clips && !keys ? sel.ids.delete(id) : sel.ids.add(id);
    for (const k of keys ?? []) more && sel.keys.has(k) ? sel.keys.delete(k) : sel.keys.add(k);
    for (const c of clips ?? []) more && sel.clips.has(c) ? sel.clips.delete(c) : sel.clips.add(c);
    sel.part = part;
    emit("select");
  }
  function clearSelection() { sel.ids.clear(); sel.keys.clear(); sel.clips.clear(); sel.part = null; emit("select"); }

  return {
    on, emit, open, touch, commit, goScene, addScene, emptyScene, copyScene, removeShot, film, reached, set, putKey, toggleKey, removeKeys, keepHeld, group, tagKey, add, remove, duplicate, relink, clipAt, placeClip, splitClip, ownerOf, select, clearSelection, get, sel,
    get project() { return project; }, get rev() { return rev; }, get dirty() { return rev !== savedRev; },
    saved(at = rev) { savedRev = at; emit("saved"); },
    undo: () => step(undo, redo, "before"), redo: () => step(redo, undo, "after"),
    get canUndo() { return undo.length > 0 || live; }, get canRedo() { return redo.length > 0; },
    get time() { return time; },
    setTime,
    get shot() { return project?.film.find(f => f.id === shot) ?? project?.film.find(f => f.scene === project.scene) ?? null; },
    get scene() { return project ? sceneOf(project) : null; },
    // Runs `f` with another scene open, quietly: for a picture of it.
    peek(id, t, f) { const was = [project.scene, time]; project.scene = id; time = t; try { return f(); } finally { [project.scene, time] = was; } },
    span: () => shotSpan(project, project.film.find(f => f.id === shot) ?? project.film[0]),
    set locked(f) { locked = f; }, byMusic: (clip, t) => locked(clip, t),
    get first() { const id = [...sel.ids].at(-1); return id ? get(id) : null; },
    // The uma an action is for: the selected one, else the only one or the first.
    get activeUma() { const s = [...sel.ids].map(get).find(o => o?.type === "uma"); return s ?? project?.objects.find(o => o.type === "uma") ?? null; },
    valueNow: (id, path) => valueOf(get(id), path, time),
  };
}
