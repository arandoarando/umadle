// The library panel: tabs of everything that can go in the scene. Click to add (at the playhead for moves and
// music), or drag onto the picture or the timeline. Long lists fill in as they're scrolled.
import { IMPORTS, dances, dropMotion, emotes, importFile, matcher, nameOf, propThumb, props, songThumb, songTitle, songs, stageThumb, stages, thumb, umas } from "./library.js?v=04d8ef28";
import { emoteGroups, emoteThumb } from "../emote-picker.js?v=ea27c39e";
import { pickFile } from "../user-files.js?v=683c8222";
import { SET_KINDS, valueOf, readModel, showsVideo } from "./model.js?v=28ee42dd";
import { media, setSetting, settings } from "./store.js?v=e3dfaa0a";
import { confirmBox, dialog, h, icon, iconButton, promptBox, toast } from "./util.js?v=aacc31de";

export const DRAG = "application/x-umadle-studio";
const TABS = [["umas", "Umas", "uma"], ["dances", "Dances", "dance"], ["emotes", "Emotes", "emote"], ["poses", "Poses", "pose"], ["props", "Props", "prop"], ["stages", "Stages", "stage"], ["music", "Music", "music"], ["extras", "Extras", "camera"]];
let dragged = null;

export function createBrowser({ root, doc, actions, audio, engine, posing, viewport, capture, commands }) { // commands: () => commands.js's
  const strip = h("div.lib-tabs", { role: "tablist", ariaLabel: "Library" }), search = h("input.search", { type: "search", placeholder: "Search", ariaLabel: "Search the library", spellcheck: false }), tools = h("div.lib-tools"), list = h("div.lib-list", { tabIndex: -1 });
  const title = h("h2"), bringIn = iconButton("plus", "Import a file", () => bring());
  root.append(strip, h("div.lib-main", h("header", title, h("div.lib-search", icon("search", 14), search), bringIn), tools, list));
  let tab = TABS.some(t => t[0] === settings.tab) ? settings.tab : "umas", chara = null, swap = null, token = 0, filters = {}, onlySize = null, everywhere = true;
  for (const [id, label, ic] of TABS) strip.append(h("button", { type: "button", role: "tab", ariaLabel: label, data: { tab: id, tip: `tab.${id}` }, onclick: () => open(id) }, icon(ic, 20), h("span", label)));
  strip.addEventListener("keydown", e => { const by = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0; if (!by) return; e.preventDefault(); const at = TABS.findIndex(t => t[0] === tab), next = TABS[(at + by + TABS.length) % TABS.length][0]; open(next); strip.querySelector(`[data-tab="${next}"]`).focus(); });
  search.addEventListener("input", () => fill());
  search.addEventListener("keydown", e => { e.stopPropagation(); if (e.key === "Escape") { search.value = ""; fill(); search.blur(); } if (e.key === "Enter") list.querySelector(".tile, .song")?.click(); });

  // open(tab, { change: object }): picking then changes that object instead of adding another.
  function open(id, { change = null } = {}) {
    if (id !== tab) { search.value = ""; chara = null; }
    tab = id;
    swap = change;
    setSetting("tab", id);
    if (id !== "music") audio.stopTrying();
    fill();
    list.scrollTop = 0;
  }
  const seg = (options, value, pick, label) => h("div.seg", { role: "group", ariaLabel: label }, options.map(([v, text]) => h("button", { type: "button", "aria-pressed": String(v === value), onclick: () => pick(v) }, text)));
  const chips = (options, value, pick) => h("div.chips", options.map(([v, text]) => h("button", { type: "button", "aria-pressed": String(v === value), onclick: () => pick(v === value ? null : v) }, text)));

  // Fills the list a screenful at a time.
  let watcher = null;
  function show(items, make, { cls = "tiles", empty = "Nothing matches." } = {}) {
    watcher?.disconnect();
    const holder = h(`div.${cls}`), end = h("div.lib-end");
    list.replaceChildren(holder, end);
    if (!items.length) { list.replaceChildren(h("p.empty", empty)); return; }
    let at = 0;
    const more = () => { const next = items.slice(at, at += 60); holder.append(...next.map(make)); if (at >= items.length) watcher.disconnect(); };
    watcher = new IntersectionObserver(e => { if (e.some(x => x.isIntersecting)) { more(); if (at < items.length) { watcher.unobserve(end); watcher.observe(end); } } }, { root: list, rootMargin: "600px" });
    more();
    if (at < items.length) watcher.observe(end);
  }
  function tile({ img, name, sub, drag, run, on, tag, contain, more }) {
    const el = h("button.tile", { type: "button", title: sub ? `${name}, ${sub}` : name, class: `${on ? "on" : ""} ${contain ? "contain" : ""}`, onclick: () => run() }, h("span.pic", !img ? icon({ dances: "dance", poses: "pose", stages: "image" }[tab] ?? "prop", 24) : h("img", { src: img, alt: "", loading: "lazy", decoding: "async", draggable: false, onerror: e => { e.target.style.visibility = "hidden"; } })), h("span.tile-name", name), tag && h("span.tag", tag));
    if (drag) { el.draggable = true; el.addEventListener("dragstart", e => { dragged = drag; e.dataTransfer.setData(DRAG, JSON.stringify(drag)); e.dataTransfer.effectAllowed = "copy"; }); el.addEventListener("dragend", () => { dragged = null; }); }
    if (more) el.addEventListener("contextmenu", e => { e.preventDefault(); more(e); });
    return el;
  }

  async function fill() {
    if (!doc.project) return; // it's filled when one opens
    const my = ++token, live = () => my === token, find = matcher(search.value);
    const [, label] = TABS.find(t => t[0] === tab);
    title.textContent = label;
    for (const b of strip.children) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
    bringIn.hidden = !["dances", "props", "stages", "music"].includes(tab);
    search.parentElement.hidden = tab === "extras";
    if (!list.children.length || !live()) list.replaceChildren(h("p.empty", "Loading…"));
    if (swap && !doc.get(swap.id)) swap = null;
    const changing = swap && h("div.changing", h("span", `Changing ${doc.get(swap.id).name}`), h("button.link", { type: "button", onclick: () => { swap = null; fill(); } }, "Add new instead"));
    try {
      if (tab === "umas") await fillUmas(find, live, changing);
      else if (tab === "dances") await fillDances(find, live);
      else if (tab === "emotes") await fillEmotes(find, live);
      else if (tab === "poses") fillPoses(find, live);
      else if (tab === "props") await fillProps(find, live, changing);
      else if (tab === "stages") await fillStages(find, live);
      else if (tab === "music") await fillMusic(find, live);
      else fillExtras();
    } catch (e) {
      console.warn(e);
      if (live()) list.replaceChildren(h("p.empty", "This list didn't load. ", h("button.link", { type: "button", onclick: () => fill() }, "Try again")));
    }
  }

  async function fillUmas(find, live, changing) {
    const L = await umas();
    if (!live()) return;
    const size = filters.size ?? "mini", kind = size;
    const sizes = seg([["mini", "Mini"], ["tall", "Tall"]], size, v => { filters.size = v; fill(); }, "Size");
    const others = swap?.type === "uma" && actions.elsewhere(doc.get(swap.id)).length;
    if (others) changing.append(seg([[true, "All scenes"], [false, "This scene"]], everywhere, v => { everywhere = v; fill(); }, "Change in"));
    const pickOutfit = m => { const model = `${size}:${m}`; if (swap?.type === "uma") { actions.changeUma(doc.get(swap.id), model, { everywhere: everywhere && !!others }); const c = tools.querySelector(".changing span"); if (c) c.textContent = `Changing ${doc.get(swap.id).name}`; } else actions.addUma(model); };
    const asTile = m => tile({ img: thumb(size === "tall" ? "tall" : "outfits", m), name: nameOf(m)[1], sub: nameOf(m)[0], contain: true, drag: { kind: "uma", id: `${size}:${m}` }, run: () => pickOutfit(m), on: swap && valueOf(swap, "model", doc.time) === `${size}:${m}` });
    const c = chara && L.charas.find(x => x.id === chara);
    if (c) {
      tools.replaceChildren(...[changing, h("div.crumb", h("button.link", { type: "button", onclick: () => { chara = null; fill(); } }, icon("prev", 12), "All umas"), h("b", c.name)), sizes].filter(Boolean));
      const own = c[kind].filter(m => find(nameOf(m)[1]));
      return show(own, asTile, { empty: c[kind].length ? "No matching outfits." : `${c.name} has no ${size} models.` });
    }
    tools.replaceChildren(...[changing, sizes].filter(Boolean));
    const rows = L.charas.filter(x => x[kind].length && find(x.name));
    // A search that names an outfit goes straight to it.
    if (search.value.trim() && rows.length < 3) return show([...rows.map(x => ({ chara: x })), ...L.charas.flatMap(x => x[kind]).filter(m => find(nameOf(m).join(" "))).slice(0, 300).map(m => ({ outfit: m }))], x => x.chara ? charaTile(x.chara, kind) : asTile(x.outfit));
    show(rows, x => charaTile(x, kind));
  }
  const charaTile = (x, kind) => tile({ img: thumb("faces", x.id), name: x.name, sub: `${x[kind].length} outfit${x[kind].length === 1 ? "" : "s"}`, tag: String(x[kind].length), drag: { kind: "uma", id: `${kind}:${x[kind][0]}` }, run: () => { chara = x.id; search.value = ""; fill(); list.scrollTop = 0; } });

  const activeTall = () => { const o = doc.activeUma; return !!o && !!readModel(valueOf(o, "model", doc.time))?.tall; };
  async function fillDances(find, live) {
    const L = await dances();
    if (!live()) return;
    const tall = activeTall(), sources = [...new Set(L.list.map(d => d.source))].sort((a, b) => (b === "Original") - (a === "Original") || a.localeCompare(b));
    onlySize = tall;
    tools.replaceChildren(h("div.crumb", target("For "), h("button.btn.small", { type: "button", title: "Turn a video into a move", onclick: () => capture() }, icon("video", 15), "From a video")), chips(sources.map(s => [s, s]), filters.source ?? null, v => { filters.source = v; fill(); }));
    show(L.list.filter(d => (!filters.source || d.source === filters.source) && (!tall || d.tall) && find(d.name)), d => tile({ img: d.user ? null : thumb("dances", d.id), name: d.name, sub: d.source, drag: { kind: "dance", id: d.id }, run: () => actions.addMove("dance", d.id),
      more: d.motion && (async () => { if (await confirmBox({ title: `Delete ${d.name}?`, text: "Projects using it will lose this move.", ok: "Delete", danger: true })) { await dropMotion(d); fill(); } }) }));
  }
  const target = text => { const o = doc.activeUma; return h("p.note", o ? [text, h("b", o.name)] : "Add an uma first."); };
  async function fillEmotes(find, live) {
    const L = await emotes();
    if (!live()) return;
    tools.replaceChildren(target("For "));
    const holder = h("div");
    for (const [folder, entries] of emoteGroups(L.list)) { const own = entries.filter(e => find(e.name)); if (own.length) holder.append(h("h3", folder), h("div.tiles", own.map(e => tile({ img: emoteThumb(e.id), name: e.name, drag: { kind: "emote", id: e.id }, run: () => actions.addMove("emote", e.id) })))); }
    watcher?.disconnect();
    list.replaceChildren(holder.children.length ? holder : h("p.empty", "No matching emotes."));
  }
  function fillPoses(find) {
    watcher?.disconnect();
    const o = doc.activeUma, saved = posing.saved().filter(p => find(p.name || "Pose"));
    tools.replaceChildren(target("For "));
    const catch1 = h("button.btn.wide", { type: "button", disabled: !o, onclick: async () => {
      const name = await promptBox({ title: "Save this pose", label: "Name", value: `Pose ${posing.saved().length + 1}`, ok: "Save" });
      if (!name) return;
      if (posing.savePose(name, viewport.portrait?.(o.id))) { toast(`Saved ${name}.`); fill(); } else toast("This browser is out of space for poses.", { tone: "bad" });
    } }, icon("plus", 14), "Save current pose");
    list.replaceChildren(catch1, h("div.tiles", saved.map(p => tile({ img: p.thumb, name: p.name || "Pose", tag: p.tall ? "Tall" : null, drag: { kind: "pose", id: String(p.at) }, run: () => { if (!doc.activeUma) return void toast("Add an uma first."); posing.on = true; posing.usePose(p); },
      more: async () => { if (await confirmBox({ title: `Delete ${p.name || "this pose"}?`, text: "This removes it from Studio and Free mode.", ok: "Delete", danger: true })) { posing.forget(p.at); fill(); } } }))),
      saved.length ? "" : h("p.empty", "No saved poses yet. Press P to pose an uma."));
  }
  async function fillProps(find, live, changing) {
    const L = await props();
    if (!live()) return;
    tools.replaceChildren(...[changing, chips(L.categories.map(c => [c.id, c.name]), filters.prop ?? null, v => { filters.prop = v; fill(); })].filter(Boolean));
    show(L.list.filter(p => (!filters.prop || p.category === filters.prop) && find(p.name)), p => tile({ img: propThumb(p), name: p.name, contain: true, drag: { kind: "prop", id: p.id }, run: () => { if (swap?.type === "prop") { doc.set(swap.id, "model", p.id); doc.commit("Change prop"); } else actions.addProp(p.id); } }));
  }
  async function fillStages(find, live) {
    const L = await stages();
    if (!live()) return;
    const games = [...new Set(L.list.map(s => s.game || "Other"))], pick = h("select.sel", { ariaLabel: "Game", onchange: e => { filters.game = e.target.value || null; fill(); } }, new Option("All games", ""), games.map(g => new Option(g, g)));
    pick.value = filters.game ?? "";
    const cur = valueOf(actions.scene(), "stage", doc.time);
    tools.replaceChildren(pick);
    show([{ plain: true }, ...L.list.filter(s => (!filters.game || (s.game || "Other") === filters.game) && find(`${s.name} ${s.game ?? ""}`))], s => s.plain ? tile({ name: "Plain backdrop", on: !cur, drag: { kind: "stage", id: "" }, run: () => { actions.setStage(""); fill(); } })
      : tile({ img: stageThumb(s), name: s.name, sub: s.game, on: s.id === cur, drag: { kind: "stage", id: s.id }, run: () => { actions.setStage(s.id); fill(); } }), { cls: "tiles wide" });
  }
  async function fillMusic(find, live) {
    const [L, mine] = await Promise.all([songs(), media.list("audio").catch(() => [])]);
    if (!live()) return;
    const kind = filters.music ?? "all";
    tools.replaceChildren(seg([["all", "All"], ["uma", "Uma Musume"], ["mine", "Your files"]], kind, v => { filters.music = v; fill(); }, "Songs"));
    const rows = kind === "mine" ? mine.filter(m => find(m.name)).map(m => ({ media: m })) : L.list.filter(f => (kind !== "uma" || L.uma.has(f)) && find(songTitle(f))).map(song => ({ song }));
    show(rows, r => songRow(L, r), { cls: "songs", empty: kind === "mine" ? "Import audio with +, or drop a file on the timeline." : undefined });
  }
  let trying = null;
  function songRow(L, { song, media: m }) {
    const name = songTitle(song ?? m.name), cut = name.indexOf(" - "), key = song ?? m.id;
    const play = iconButton("play", `Listen to ${name}`, e => { e.stopPropagation(); if (trying === key) return audio.stopTrying(); audio.tryOut(song ? { song } : { media: m.id }); trying = key; paint(); });
    play.dataset.key = key;
    const el = h("div.song", { tabIndex: 0, role: "button", title: `Add ${name}`, draggable: true, onclick: () => add(), onkeydown: e => { if (e.target === el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); add(); } } },
      song ? h("img", { src: songThumb(L, song), alt: "", loading: "lazy", draggable: false }) : h("span.cover", icon("audio", 16)), h("span.song-name", h("b", cut > 0 ? name.slice(cut + 3) : name), cut > 0 && h("small", name.slice(0, cut))), play,
      m && iconButton("trash", `Delete ${name}`, async e => { e.stopPropagation(); if (await confirmBox({ title: `Delete ${name}?`, text: "Projects using it won't play this sound.", ok: "Delete", danger: true })) { await media.remove(m.id); fill(); } }));
    const add = () => { audio.stopTrying(); actions.addSong(song ? { song } : { media: m.id, name: m.name }); };
    el.addEventListener("dragstart", e => { dragged = song ? { kind: "song", id: song } : { kind: "media", id: m.id, name: m.name }; e.dataTransfer.setData(DRAG, JSON.stringify(dragged)); });
    el.addEventListener("dragend", () => { dragged = null; });
    return el;
  }
  const paint = () => { for (const b of list.querySelectorAll(".song .icon-btn[data-key]")) b.replaceChildren(icon(b.dataset.key === trying ? "pause" : "play")); };
  audio.onTry = () => { trying = null; paint(); };
  function fillExtras() {
    watcher?.disconnect();
    tools.replaceChildren();
    const row = (ic, name, text, run) => h("button.extra", { type: "button", onclick: run }, h("span.ico-tile", icon(ic, 18)), h("span", h("b", name), text && h("small", text)));
    list.replaceChildren(h("div.extras", h("h3", "On the stage"), row("video", "Video screen", "", () => pickScreen()), row("image", "Picture screen", "", () => pickScreen({ picture: true })), row("chair", "Move scenery", "", () => commands().run("scenery")),
      h("h3", "Stage pieces"), SET_KINDS.filter(k => k[0] !== "jukebox").map(([id, label]) => row({ tiles: "grid", lasers: "lasers", eq: "bars", disco: "ball", tree: "tree" }[id], label, "", () => actions.addSet(id))),
      h("h3", "Cameras"), row("camera", "Camera", "Uses your current view", () => actions.addCamera()),
      h("h3", "Lights"), row("light", "Spotlight", "Focused beam", () => actions.addLight("spot")), row("light", "Point light", "Shines in all directions", () => actions.addLight("point")), row("light", "Sun", "Light from one direction", () => actions.addLight("sun")),
      h("h3", "Overlays"), row("text", "Text", "", () => actions.addText()), row("video", "Video overlay", "", () => pickScreen({ over: true })), row("image", "Picture overlay", "", () => pictureMenu(id => actions.addImage(id))),
      h("h3", "Sound"), row("audio", "Sound row", "Voices and effects", () => { const o = actions.addSound(); doc.touch(null); doc.commit("Add sound row"); doc.select({ ids: [o.id] }); })));
  }
  // A video or picture for a screen on the stage: a new one, one that's there (o), or in place of what a clip shows.
  // over: laid over the picture.
  async function pickScreen({ o = null, clip = null, picture = false, over = false } = {}) {
    if (shut(o)) return;
    const kind = picture ? "image" : "video", file = await pickFile(IMPORTS[kind].accept);
    if (file) await putScreen(kind, file, { o, clip, over });
  }
  const shut = o => !!o && !!doc.get(o.id)?.locked && (toast(`${o.name} is locked.`), true);
  // Files take a moment: whatever they're for is still where they're wanted. Goes back to that scene; false if its project's been closed.
  function spot() { const { id, scene } = doc.project; return () => { const P = doc.project; if (P?.id !== id || !P.scenes.some(s => s.id === scene)) return false; if (P.scene !== scene) doc.goScene(scene); return true; }; }
  async function putScreen(kind, file, { o = null, clip = null, t = doc.time, at, over = false } = {}) {
    if (shut(o)) return null;
    const back = spot(), rec = await bringFile(kind, file);
    if (!rec || !back() || o && !doc.get(o.id) || shut(o)) return null;
    doc.project.media[rec.id] = { name: rec.name, kind };
    const own = clip && doc.project.objects.flatMap(x => x.clips).find(c => c.id === clip.id);
    if (own) { Object.assign(own, { media: rec.id, offset: 0 }); doc.touch(doc.ownerOf(own).id); doc.commit("Change video"); return own; }
    return actions.addVideo(rec.id, { o: o && doc.get(o.id), t, at, over });
  }
  async function pictureMenu(use) {
    const file = await pickFile(IMPORTS.image.accept);
    if (!file) return;
    const back = spot(), rec = await bringFile("image", file);
    if (rec && back()) { doc.project.media[rec.id] = { name: rec.name, kind: "image" }; use(rec.id); }
  }

  // --- Bringing files in ---
  async function bringFile(kind, file) {
    const t = toast(`Importing ${file.name}…`, { ms: 0 });
    try { const rec = await importFile(kind, file); audio.retry(rec.id); engine.screens.retry(rec.id); t.set(`Imported ${rec.name}.`); setTimeout(t.close, 2200); return rec; }
    catch (e) { console.warn(e); t.close(); toast(`${file.name} couldn't be imported. ${e.message}`, { tone: "bad", ms: 7000 }); return null; }
  }
  async function bring() {
    const kind = { dances: "dance", props: "prop", stages: "stage", music: "audio" }[tab], files = await pickFile(IMPORTS[kind].accept, true);
    for (const f of files) await bringFile(kind, f);
    if (files.length) { if (kind === "dance") filters.source = "Imported"; if (kind === "prop") filters.prop = "imported"; if (kind === "stage") filters.game = "Imported"; if (kind === "audio") filters.music = "mine"; fill(); }
  }
  // A file dropped anywhere on Studio, put to use by what it is.
  async function dropFile(file, where = {}) {
    where = { t: doc.time, ...where };
    const back = spot();
    const ext = file.name.split(".").pop().toLowerCase();
    if (["mp3", "wav", "ogg", "m4a", "flac", "opus", "aac"].includes(ext) || /^audio\//.test(file.type)) { const r = await bringFile("audio", file); if (r && back()) actions.addSong({ media: r.id, name: r.name }, where); }
    else if (/^video\//.test(file.type) || ["mp4", "mov", "webm", "mkv", "m4v"].includes(ext)) {
      const o = where.o && doc.get(where.o.id);
      if (o?.type === "uma") return capture(file);
      let over = false;
      if (showsVideo(o) && shut(o)) return;
      if (!showsVideo(o)) { const d = dialog({ title: file.name, cls: "small", body: h("p", "How would you like to use this video?"), actions: [{ label: "Copy the moves" }, { label: "Lay over the picture" }, { label: "Show on stage", primary: true }] }), r = await d.result; if (r === "Copy the moves") return capture(file); if (!r) return; over = r === "Lay over the picture"; }
      await putScreen("video", file, { o: showsVideo(o) ? o : null, t: where.t, at: where.at, over });
    } else if (/^image\//.test(file.type) && where.o && doc.get(where.o.id)?.type === "video") await putScreen("image", file, where);
    else if (/^image\//.test(file.type)) { const r = await bringFile("image", file); if (r && back()) { doc.project.media[r.id] = { name: r.name, kind: "image" }; actions.addImage(r.id); } }
    else if (["vmd", "bvh"].includes(ext)) { const r = await bringFile("dance", file); if (r && back()) actions.addMove("dance", r.id, where); }
    else if (["glb", "gltf", "vrm", "fbx", "obj"].includes(ext)) { const r = await bringFile("prop", file); if (r && back()) actions.addProp(r.id, where.at); }
    else toast(`Studio can't use .${ext} files.`, { tone: "bad" });
    fill();
  }
  // The dance and emote lists are for whoever's selected.
  doc.on("select", () => { if (["dances", "emotes", "poses"].includes(tab)) { const n = tools.querySelector(".note"); if (tab === "dances" && activeTall() !== onlySize) return fill(); if (n) n.replaceWith(target("For ")); } if (swap && !doc.sel.ids.has(swap.id)) { swap = null; if (tab === "umas" || tab === "props") fill(); } });
  doc.on("open", () => { swap = chara = null; fill(); });
  fill();
  return { open, fill, dropFile, pictureMenu, pickScreen, focusSearch() { search.focus(); search.select(); }, get tab() { return tab; } };
}

// What's being dragged in from the library (the data itself can't be read until it's dropped).
export const dropped = {
  accepts: (e, kinds = null) => (dragged ? !kinds || kinds.includes(dragged.kind) : e.dataTransfer.types.includes("Files")),
  read(e) { try { const d = JSON.parse(e.dataTransfer.getData(DRAG)); return typeof d?.kind === "string" && typeof d.id === "string" ? d : null; } catch { return null; } },
};
