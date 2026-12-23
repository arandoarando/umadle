// The project's scenes strung together into one video: where each shot falls, playing across the cuts, the
// transitions between them, and the strip of scenes over the timeline.
import { Euler } from "three";
import { rebase } from "./holds.js?v=1e07e6fe";
import { syncMotions } from "./library.js?v=04d8ef28";
import { JOINS, ease, endOf, filmLength, mediaUsed, newClip, newShot, playing, sceneOf, shotSpan, valueOf } from "./model.js?v=28ee42dd";
import { projects, setSetting, settings, FILE_EXT, fromFile } from "./store.js?v=e3dfaa0a";
import { turnedYaw } from "./walk.js?v=1ebc6d85";
import { poseAt } from "./rig.js?v=2a0f9133";
import { pickFile } from "../user-files.js?v=683c8222";
import { ago, clamp, dialog, h, icon, lostFiles, menu, perFrame, promptBox, round, timecode, toast, uid } from "./util.js?v=aacc31de";

export const JOIN_ICON = { cut: "cut", dissolve: "dissolve", fade: "fadeDark", white: "fadeLight", wipe: "wipe", slide: "slide", push: "push", circle: "iris", zoom: "zoomIn" };
export const joinName = id => JOINS.find(j => j[0] === id)?.[1] ?? "Cut";

export function createFilm({ doc, engine, canvas }) {
  // Every shot that plays, with where it starts in the video: [{ shot, scene, a, b, start }].
  let made = { key: "", film: null, list: [] };
  function list() {
    const P = doc.project, key = P.film.map(f => `${f.id}${f.scene}${f.from}${f.to}${f.skip}`).join() + P.scenes.map(s => s.id + s.duration).join();
    if (key !== made.key || made.film !== P.film || made.scenes !== P.scenes) { let start = 0; made = { film: P.film, scenes: P.scenes, key, list: playing(P).map(shot => { const [a, b] = shotSpan(P, shot), row = { shot, scene: sceneOf(P, shot.scene), a, b, start }; start += b - a; return row; }) }; }
    return made.list;
  }
  const here = () => { const L = list(), s = doc.shot; return L.find(r => r.shot === s) ?? L.find(r => r.shot.id === s?.id) ?? null; };
  const after = r => list()[list().indexOf(r) + 1] ?? null, before = r => list()[list().indexOf(r) - 1] ?? null;
  const go = (r, t = r.a) => doc.goScene(r.shot.scene, { shot: r.shot.id, t });
  // The transition at the playhead: { kind, k } while this shot's still coming in.
  function joinAt(r, t) { if (!r || r.shot.join === "cut" || !before(r)) return null; const k = (t - r.a) / Math.min(r.shot.joinTime, r.b - r.a); return k >= 0 && k < 1 ? { kind: r.shot.join, k } : null; }
  // The last picture of the shot before, which the transition goes from.
  let held = "";
  function hold(r, w, hgt, { film = false } = {}) {
    const p = before(r), key = `${p.shot.id}|${p.b}|${doc.rev}|${w}x${hgt}`;
    if (key === held) return;
    const began = performance.now();
    doc.peek(p.shot.scene, p.b, () => {
      engine.update(Math.max(p.a, p.b - 0.5 / doc.project.settings.fps), { dt: 0, film });
      engine.join = null;
      engine.draw({ key: "hold", state: engine.now.live, w, h: hgt, finished: true });
      engine.post.hold(w, hgt);
    });
    held = engine.screens.late(began) ? "" : key; // (a video that isn't at its last frame yet: once more when it is)
  }
  // Called before each frame's drawn: works out the transition, if there's one here.
  function prepare(w = canvas.width, hgt = canvas.height, opts) {
    const r = api.on || opts?.film ? here() : null, j = joinAt(r, doc.time);
    if (j) hold(r, w, hgt, opts);
    engine.join = j;
    return j;
  }
  const api = {
    list, here, after, before, go, prepare, total: () => filmLength(doc.project), forget() { held = ""; },
    get on() { return settings.film && !!doc.project && list().length > 1 && !!here(); }, set on(v) { setSetting("film", v); },
    warm(r) { if (r && r.shot.scene !== doc.project.scene) engine.warmUp(r.scene); },
    // Where the playhead is in the whole video.
    get time() { const r = here(); return r ? r.start + clamp(doc.time - r.a, 0, r.b - r.a) : 0; },
    seek(T) { const L = list(), r = L.findLast(x => x.start <= T + 1e-6) ?? L[0]; if (r) go(r, Math.min(r.b, r.a + T - r.start)); },
  };
  return api;
}

// A new scene that starts just as this one ends: everyone where they were left, the music and moves playing on.
export function carriedOn(doc, engine) {
  const from = doc.scene, r = doc.shot, t = r?.to ?? from.duration, D = from.duration, next = { id: uid("s"), name: from.name.replace(/( \d+)?$/, (m) => m ? ` ${+m + 1}` : " 2"), duration: D, markers: [], range: null, thumb: null, objects: [] };
  for (const o of from.objects) {
    const c = JSON.parse(JSON.stringify(o));
    for (const path of Object.keys(o.tracks)) c.props[path] = structuredClone(valueOf(o, path, t));
    c.tracks = {};
    c.open = false;
    if (o.type === "uma") { const base = (valueOf(o, "rotation", t) ?? [0, 0, 0]).slice(), yaw = round(turnedYaw(o, t, base[1]), 100); if (yaw !== base[1]) c.props.rotation = [base[0], yaw, base[2]]; }
    c.clips = [];
    for (const k of o.clips) {
      if (k.start > t - 0.02 || endOf(k) < t - 0.02) continue; // over already, or never began
      if (k.kind === "emote" && !k.loop) continue;
      const n = { ...JSON.parse(JSON.stringify(k)), id: uid("k"), start: 0, duration: D, ...("blendIn" in k && { blendIn: 0 }) };
      if (k.stride) continue;
      if (k.kind === "ragdoll") { // lying as she's ended up, where that is
        const lie = engine.limp.lying(o, t), r1 = x => round(x, 1e5);
        if (!lie || lie.w < 0.5) continue;
        const turn = new Euler().setFromQuaternion(lie.place.q, "YXZ");
        c.props.position = lie.place.p.map(x => round(x)); c.props.rotation = [turn.x, turn.y, turn.z].map(x => round(x * 180 / Math.PI, 100)); c.props.facePath = false;
        c.clips.push(newClip("pose", 0, D, { name: "Ragdoll", tall: lie.tall, blendIn: 0, blendOut: 0, keys: [{ t: 0, e: "ease", bones: Object.fromEntries([...lie.bones].map(([name, v]) => [name, [...v.q.toArray(), ...v.p.toArray()].map(r1)])) }] }));
        continue;
      }
      if (k.kind === "hold") { if (!n.to) rebase(n, o.props, c.props); c.clips.push(n); continue; }
      if (k.kind === "pose") {
        const bones = {};
        for (const [name, v] of poseAt(k, t - k.start, ease, doc.rev)) bones[name] = [...v.q.toArray(), ...(v.p?.toArray() ?? []), ...(v.p && v.s ? v.s.toArray() : [])].map(x => round(x, 1e5));
        n.keys = [{ t: 0, e: "ease", bones }];
      } else { if (!doc.byMusic(k, t)) n.offset = round(k.offset + (t - k.start) * (k.speed ?? 1)); if ("fadeIn" in k) n.fadeIn = 0; }
      c.clips.push(n);
    }
    next.objects.push(c);
  }
  return next;
}

// --- The strip ----------------------------------------------------------------------------------------------
export function createStrip({ root, doc, film, engine, player, exporter, viewport, layout }) {
  const cards = h("div.strip-cards", { role: "list", ariaLabel: "Scenes" }), clock = h("span.strip-time"), play = h("button.strip-play", { type: "button", title: "Play the whole video", ariaLabel: "Play the whole video", onclick: () => playAll() });
  const add = h("button.scene-add", { type: "button", title: "Add a scene", ariaLabel: "Add a scene", onclick: () => menu(addItems(), { anchor: add }) }, icon("plus", 18));
  const line = h("i.strip-head");
  root.append(play, h("div.strip-roll", cards, add), clock);
  const secs = n => n >= 60 ? `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}` : `${Math.round(n * 10) / 10} s`;

  function playAll() {
    if (player.playing && film.on) return player.pause();
    film.on = true;
    if (!film.here()) { const first = film.list()[0]; if (!first) return void toast("All scenes are skipped. Right-click a scene to include it."); film.go(first); }
    if (film.time >= film.total() - 0.1) film.go(film.list()[0]);
    viewport.setView("live");
    player.play();
  }
  // A picture of the open scene for its card, as the live camera sees it.
  function snap() {
    if (!doc.project || player.playing || exporter.busy || !engine.now.live) return;
    const s = doc.scene, was = engine.join;
    engine.join = null;
    const pic = exporter.thumbnail(176, 0.7);
    engine.join = was;
    if (pic && pic !== s.thumb) { s.thumb = pic; draw(); }
    viewport.wake(2);
  }
  let snapAt = 0;
  const snapSoon = () => { clearTimeout(snapAt); snapAt = setTimeout(() => { if (engine.loading) snapSoon(); else if (doc.project && !document.hidden && !viewport.busy) snap(); }, 1400); };
  function open(f) { if (player.playing) player.pause(); if (f.scene !== doc.project.scene) snap(); doc.goScene(f.scene, { shot: f.id, ...(film.on ? { t: shotSpan(doc.project, f)[0] } : {}) }); }

  function draw() {
    if (!doc.project) return;
    const P = doc.project, now = doc.shot, L = film.list();
    root.hidden = !settings.showScenes;
    const parts = [];
    if (!settings.showScenes) return;
    P.film.forEach((f, i) => {
      const s = sceneOf(P, f.scene), [a, b] = shotSpan(P, f), uses = P.film.filter(x => x.scene === f.scene).length, on = f === now || f.id === now?.id;
      if (i) parts.push(h("button.join", { type: "button", title: `${joinName(f.join)}. Click to change transition`, ariaLabel: `Transition into ${s.name}: ${joinName(f.join)}`, class: f.join === "cut" ? "" : "set", onclick: e => menu(joinItems(f), { anchor: e.currentTarget }) }, icon(JOIN_ICON[f.join], 13)));
      const el = h("button.scene-card", { type: "button", role: "listitem", class: `${on ? "on" : ""} ${f.skip ? "skip" : ""}`, data: { id: f.id }, title: `${s.name}${f.skip ? " (skipped)" : ""}`, "aria-current": on ? "true" : null, onclick: () => { if (!dragged) open(f); }, ondblclick: () => rename(f), oncontextmenu: e => { e.preventDefault(); menu(cardItems(f), { x: e.clientX, y: e.clientY }); } },
        h("span.scene-pic", s.thumb ? h("img", { src: s.thumb, alt: "", draggable: false }) : icon("film", 18), h("i.scene-run")), h("span.scene-name", uses > 1 && icon("link", 11), f.skip && icon("eyeOff", 11), h("b", s.name)), h("small", secs(b - a)));
      el.addEventListener("pointerdown", e => drag(e, f, el));
      parts.push(el);
    });
    cards.replaceChildren(...parts);
    play.disabled = L.length < 1;
    tick();
    cards.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  let last = "";
  function tick() { // how far through, on the card and as a time
    const r = film.here(), on = player.playing && film.on, text = film.list().length ? `${timecode(film.time, doc.project.settings.fps).replace(/:\d\d$/, "")} / ${timecode(film.total(), doc.project.settings.fps).replace(/:\d\d$/, "")}` : "";
    if (text !== last) clock.textContent = last = text;
    const run = cards.querySelector(".on .scene-run");
    if (run && r) run.style.width = `${clamp((doc.time - r.a) / (r.b - r.a), 0, 1) * 100}%`;
    if (play.dataset.on !== String(on)) { play.dataset.on = String(on); play.replaceChildren(icon(on ? "pause" : "play", 14), h("span.hide-phone", "Play all")); play.title = play.ariaLabel = on ? "Pause" : "Play the whole video"; }
  }
  let dragged = false;
  function drag(e, f, el) {
    if (e.button) return;
    dragged = false;
    const x0 = e.clientX;
    let to = null;
    const move = ev => {
      if (!dragged && Math.abs(ev.clientX - x0) < 7) return;
      dragged = true;
      el.classList.add("drag");
      const all = [...cards.querySelectorAll(".scene-card")];
      to = all.findIndex(c => { const r = c.getBoundingClientRect(); return ev.clientX < r.left + r.width / 2; });
      if (to < 0) to = all.length;
      const at = all[to] ?? all.at(-1), r = at.getBoundingClientRect(), box = cards.getBoundingClientRect();
      line.style.left = `${(to < all.length ? r.left - 9 : r.right + 5) - box.left + cards.scrollLeft}px`;
      if (!line.isConnected) cards.append(line);
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
      line.remove(); el.classList.remove("drag");
      if (dragged && to !== null) { const F = doc.project.film, i = F.indexOf(f), at = to > i ? to - 1 : to; if (i >= 0 && at !== i) { F.splice(i, 1); F.splice(at, 0, f); doc.film(); doc.commit("Reorder scenes"); } }
      setTimeout(() => { dragged = false; });
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
  }

  const edit = (label, f) => { f(); doc.film(); doc.commit(label); };
  async function rename(f) {
    const s = sceneOf(doc.project, f.scene), name = await promptBox({ title: "Rename scene", label: "Name", value: s.name, ok: "Rename", maxLength: 60 });
    if (name) { const x = sceneOf(doc.project, f.scene); x.name = name; if (x.id !== doc.project.scene) doc.reached(x.id); edit("Rename scene", () => {}); }
  }
  const joinItems = f => [{ heading: "Transition" }, ...JOINS.map(([id, label]) => ({ label, tip: `transition.${id}`, icon: JOIN_ICON[id], checked: f.join === id ? true : undefined, run: () => { edit("Change transition", () => { f.join = id; }); if (id !== "cut") preview(f); } })), "-", { label: "Duration", disabled: f.join === "cut", sub: [0.25, 0.5, 0.75, 1, 1.5, 2].map(n => ({ label: `${n} s`, checked: f.joinTime === n, run: () => edit("Change transition", () => { f.joinTime = n; }) })) }];
  // A look at the transition just picked: from a moment before it.
  function preview(f) { const r = film.list().find(x => x.shot.id === f.id), p = r && film.before(r); if (!p) return; film.on = true; film.go(p, Math.max(p.a, p.b - 0.8)); viewport.setView("live"); player.play({ until: r.start + f.joinTime + 0.6 }); }
  function cardItems(f) {
    const P = doc.project, s = sceneOf(P, f.scene), uses = P.film.filter(x => x.scene === f.scene).length, i = P.film.indexOf(f);
    return [
      { label: "Rename…", run: () => rename(f) }, { label: "Copy scene", icon: "copy", run: () => { snap(); open(f); doc.addScene(doc.copyScene(f.scene), "Copy scene"); } }, { label: "Continue from end", icon: "last", run: () => { open(f); carry(); } },
      { label: "Reuse at end", icon: "link", run: () => again(f.scene) }, "-",
      { label: "Move earlier", disabled: i < 1, run: () => edit("Reorder scenes", () => { P.film.splice(i, 1); P.film.splice(i - 1, 0, f); }) }, { label: "Move later", disabled: i > P.film.length - 2, run: () => edit("Reorder scenes", () => { P.film.splice(i, 1); P.film.splice(i + 1, 0, f); }) },
      { label: "Skip in video", checked: f.skip, run: () => edit(f.skip ? "Put back in the video" : "Leave out of the video", () => { f.skip = !f.skip; }) }, "-",
      { label: uses > 1 ? "Remove from strip" : "Delete scene", danger: true, disabled: P.scenes.length === 1 && uses === 1, run: () => { player.pause(); const what = doc.removeShot(f.id); if (what) toast(what === "scene" ? `Deleted ${s.name}.` : `Removed from strip. ${s.name} is still used elsewhere.`, { action: { label: "Undo", run: () => doc.undo() } }); } },
    ];
  }
  function carry() { player.pause(); snap(); doc.addScene(carriedOn(doc, engine), "Carry on in a new scene"); toast("This scene starts where the last one ended.", { ms: 2600 }); }
  function again(id) { edit("Use a scene again", () => { doc.project.film.push(newShot(id)); }); toast(`${sceneOf(doc.project, id).name} is in the video ${doc.project.film.filter(f => f.scene === id).length} times now. Changing it changes them all.`, { ms: 4200 }); }
  function addItems() {
    return [
      { label: "Continue from this scene", icon: "last", run: carry }, { label: "Copy of this scene", icon: "copy", run: () => { player.pause(); snap(); doc.addScene(doc.copyScene(), "Copy scene"); } }, { label: "Empty scene", icon: "plus", run: () => { player.pause(); snap(); doc.addScene(doc.emptyScene()); } }, "-",
      { label: "Reuse a scene", icon: "link", sub: doc.project.scenes.map(s => ({ label: s.name, run: () => again(s.id) })) }, { label: "From another project…", icon: "folder", run: () => fromElsewhere() },
    ];
  }
  // Scenes out of another project, in this browser or in a file.
  async function fromElsewhere() {
    const rows = (await projects.list().catch(() => [])).filter(r => r.id !== doc.project.id), box = h("div.pickscenes"), chosen = new Set();
    let other = null;
    const d = dialog({ title: "Scenes from another project", body: [box], actions: [{ label: "Cancel" }, { label: "Add scenes", primary: true, run: () => { bring(); } }] }), ok = d.buttons[1];
    const load = async get => { box.replaceChildren(h("p.empty", "Opening…")); try { other = await get(); chosen.clear(); for (const s of other.scenes) chosen.add(s.id); } catch (e) { toast(e.message, { tone: "bad" }); other = null; } paint(); };
    function paint() {
      ok.hidden = !other; ok.disabled = !chosen.size;
      box.replaceChildren(...other ? [h("div.crumb", h("button.link", { type: "button", onclick: () => { other = null; paint(); } }, icon("prev", 12), "Projects"), h("b", other.name)),
        h("div.scenegrid", other.scenes.map(s => h("button.scene-card", { type: "button", "aria-pressed": String(chosen.has(s.id)), class: chosen.has(s.id) ? "on" : "", onclick: () => { if (!chosen.delete(s.id)) chosen.add(s.id); paint(); } }, h("span.scene-pic", s.thumb ? h("img", { src: s.thumb, alt: "" }) : icon("film", 18)), h("span.scene-name", h("b", s.name)), h("small", secs(s.duration)))))]
        : [h("button.btn", { type: "button", onclick: async () => { const file = await pickFile(`${FILE_EXT},.json,application/gzip`); if (file) load(async () => { const p = await fromFile(file, { lost: lostFiles }); await syncMotions(mediaUsed(p)); return p; }); } }, icon("folder", 15), "Open a file"), rows.length ? h("div.versions", rows.map(r => h("button.rowbtn", { type: "button", onclick: () => load(() => projects.load(r.id)) }, r.thumb ? h("img", { src: r.thumb, alt: "" }) : icon("film", 18), h("b", r.name), h("small", `${r.scenes ?? 1} scene${(r.scenes ?? 1) === 1 ? "" : "s"}, ${ago(r.modified)}`)))) : h("p.empty", "No other projects saved in this browser.")]);
    }
    function bring() {
      const P = doc.project, list = other.scenes.filter(s => chosen.has(s.id));
      snap();
      for (const s of list) {
        const copy = JSON.parse(JSON.stringify(s));
        copy.id = uid("s");
        for (const o of copy.objects) for (const c of o.clips) if (c.media && other.media[c.media]) P.media[c.media] ??= other.media[c.media];
        for (const [id, m] of Object.entries(other.media)) if (m.kind !== "audio") P.media[id] ??= m;
        doc.addScene(copy, "Add scenes");
      }
      toast(`Added ${list.length} scene${list.length === 1 ? "" : "s"} from ${other.name}.`);
    }
    paint();
  }

  const redraw = perFrame(draw);
  let count = 1;
  doc.on("scene", () => { const n = doc.project.scenes.length; if (n > count && n > 1 && !settings.showScenes) setSetting("showScenes", true); count = n; redraw(); film.forget(); });
  doc.on("open", () => { count = doc.project.scenes.length; redraw(); });
  doc.on("change", ({ scene } = {}) => { if (!scene) redraw(); });
  doc.on("commit", snapSoon);
  doc.on("time", perFrame(() => { if (doc.project) tick(); }));
  player.on("play", () => tick());
  return { draw: redraw, snap, playAll, carry, addItems, cardItems, joinItems, rename: () => rename(doc.shot), next: by => { const F = doc.project.film, i = F.findIndex(f => f.id === doc.shot?.id), f = F[clamp(i + by, 0, F.length - 1)]; if (f && f.id !== doc.shot?.id) open(f); } };
}
