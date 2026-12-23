// Everything Studio can be told to do, by name: the menus, the shortcuts (which can be changed in Settings), the
// right-click menus and the command search all run these.
import { keyOf } from "../keys.js?v=887c564c";
import { emoteThumb } from "../emote-picker.js?v=ea27c39e";
import { dances, emotes, nameOf, propThumb, props, songThumb, songTitle, songs, stageThumb, stages, thumb, umas } from "./library.js?v=04d8ef28";
import { ATTACH_BONES, EPS, LIMBS, PLATES, TYPES, endOf, valueOf, showsVideo } from "./model.js?v=28ee42dd";
import { setSetting, settings } from "./store.js?v=e3dfaa0a";
import { turnIntoPoses } from "./to-poses.js?v=08866219";
import { IS_MAC, clamp, closeMenus, dialog, h, icon, menu, numField, promptBox, round, toast, uid } from "./util.js?v=aacc31de";

export const GROUPS = ["File", "Edit", "Playback", "Timeline", "Scenes", "Tools", "View", "Add", "Animate", "Help"];

export function createCommands(S) {
  const { doc } = S, C = {};
  const def = (id, group, label, key, run, more = {}) => { C[id] = { id, group, label, key, run, ...more }; };
  const fps = () => doc.project.settings.fps, D = () => doc.project.settings.duration, frame = t => Math.round(t * fps()) / fps();
  const seek = t => doc.setTime(clamp(frame(t), 0, D()));
  const flip = (key, label) => () => { setSetting(key, !settings[key]); if (label) toast(`${label} ${settings[key] ? "on" : "off"}.`, { ms: 1100 }); };
  const uma = () => { const o = doc.activeUma; if (!o) toast("Add an uma from the Umas tab first."); return o; };
  const cams = () => doc.project.objects.filter(o => o.type === "camera");
  const selected = () => doc.sel.ids.size || doc.sel.clips.size || doc.sel.keys.size;

  // File
  def("new", "File", "New project…", "Alt+N", () => S.files.leave(() => S.home.show({ fresh: true })));
  def("open", "File", "Open file…", "Ctrl+O", () => S.files.leave(() => S.files.pick()));
  def("projects", "File", "Projects", "", () => S.files.leave(() => S.home.show()));
  def("save", "File", "Save", "Ctrl+S", () => S.files.save());
  def("save-file", "File", "Save to a file…", "Ctrl+Shift+S", () => S.files.toDisk());
  def("save-copy", "File", "Save as a copy…", "", () => S.files.copy());
  def("versions", "File", "Earlier versions…", "", () => S.files.versions());
  def("project-settings", "File", "Project settings…", "Alt+Enter", () => S.files.projectSettings());
  def("export", "File", "Export…", "Ctrl+E", () => S.exporter.open());
  def("snapshot", "File", "Export current frame…", "", () => S.exporter.open({ kind: "picture" }));
  // Edit
  def("undo", "Edit", "Undo", "Ctrl+Z", () => { const l = doc.undo(); if (l) toast(`Undid: ${l}`, { ms: 1100 }); }, { when: () => doc.canUndo, repeat: true });
  def("redo", "Edit", "Redo", "Ctrl+Y", () => { const l = doc.redo(); if (l) toast(`Redid: ${l}`, { ms: 1100 }); }, { when: () => doc.canRedo, also: "Ctrl+Shift+Z", repeat: true });
  def("cut", "Edit", "Cut", "Ctrl+X", () => { if (S.actions.copy()) S.actions.remove(); }, { when: selected });
  def("copy", "Edit", "Copy", "Ctrl+C", () => S.actions.copy(), { when: selected });
  def("paste", "Edit", "Paste at playhead", "Ctrl+V", () => S.actions.paste(), { when: () => S.actions.canPaste });
  def("duplicate", "Edit", "Duplicate", "Ctrl+D", () => S.actions.duplicate(), { when: selected });
  def("delete", "Edit", "Delete", "Delete", () => S.actions.remove(), { also: "Backspace", when: selected });
  def("select-all", "Edit", "Select all", "Ctrl+A", () => doc.select({ ids: doc.project.objects.map(o => o.id), clips: doc.project.objects.flatMap(o => o.clips), keys: doc.project.objects.flatMap(o => Object.entries(o.tracks).flatMap(([p, t]) => t.map(k => doc.tagKey(k, o.id, p)))) }));
  def("deselect", "Edit", "Deselect", "Escape", () => { if (S.viewport.endWalk() || S.viewport.endScenery() || S.viewport.endTether()) return; if (S.posing.bone) S.posing.bone = null; else if (S.posing.on) S.posing.on = false; else doc.clearSelection(); });
  def("rename", "Edit", "Rename…", "F2", async () => {
    const o = doc.first;
    if (!o) return S.files.rename();
    if (TYPES[o.type].single) return toast("This row can't be renamed.");
    const name = await promptBox({ title: "Rename", label: "Name", value: o.name, ok: "Rename", maxLength: 60 });
    if (name) { doc.get(o.id).name = name; doc.touch(o.id); doc.commit("Rename"); }
  });
  def("settings", "Edit", "Settings…", "Ctrl+,", () => S.settingsBox());
  // Playback
  def("play", "Playback", "Play or pause", "Space", () => S.player.toggle());
  def("start", "Playback", "Go to start", "Home", () => doc.setTime(doc.project.range && doc.time > doc.project.range[0] + EPS ? doc.project.range[0] : 0));
  def("end", "Playback", "Go to end", "End", () => doc.setTime(doc.project.range && doc.time < doc.project.range[1] - EPS ? doc.project.range[1] : D()));
  def("back", "Playback", "Back a frame", "Left", () => seek(doc.time - 1 / fps()), { repeat: true });
  def("forward", "Playback", "Forward a frame", "Right", () => seek(doc.time + 1 / fps()), { repeat: true });
  def("back-second", "Playback", "Back a second", "Shift+Left", () => seek(doc.time - 1), { repeat: true });
  def("forward-second", "Playback", "Forward a second", "Shift+Right", () => seek(doc.time + 1), { repeat: true });
  def("prev-key", "Playback", "Previous keyframe or clip", "Up", () => S.actions.jumpKey(-1), { repeat: true });
  def("next-key", "Playback", "Next keyframe or clip", "Down", () => S.actions.jumpKey(1), { repeat: true });
  def("loop", "Playback", "Loop", "Shift+L", flip("loop", "Loop"), { checked: () => settings.loop });
  // Timeline
  def("auto-key", "Timeline", "Auto-keyframe", "K", flip("autoKey", "Auto-keyframe"), { checked: () => settings.autoKey });
  def("snap", "Timeline", "Timeline snapping", "N", flip("snap", "Timeline snapping"), { checked: () => settings.snap });
  def("key-place", "Timeline", "Add keyframe", "I", () => S.actions.keyPlace());
  def("split", "Timeline", "Split at playhead", "Ctrl+K", () => S.actions.split());
  def("marker", "Timeline", "Add marker", "M", () => { const P = doc.project, near = P.markers.find(m => Math.abs(m.t - doc.time) < 0.5 / fps()); if (near) return R.renameMarker(near); P.markers.push({ id: uid("m"), t: round(doc.time), name: "" }); P.markers.sort((a, b) => a.t - b.t); doc.touch([]); doc.commit("Add marker"); });
  def("range-in", "Timeline", "Set range start", "B", () => setRange(doc.time, null));
  def("range-out", "Timeline", "Set range end", "Shift+N", () => setRange(null, doc.time));
  def("insert-time", "Timeline", "Insert time at playhead…", "", () => insertTime());
  def("cut-time", "Timeline", "Cut out marked range", "", () => S.actions.removeTime(...doc.project.range), { when: () => !!doc.project.range });
  def("range-clear", "Timeline", "Clear range", "Shift+B", () => { doc.project.range = null; doc.touch([]); doc.commit("Clear range"); }, { when: () => !!doc.project.range });
  def("zoom-in", "Timeline", "Zoom in", "=", () => S.timeline.zoomAt(1.35), { repeat: true });
  def("zoom-out", "Timeline", "Zoom out", "-", () => S.timeline.zoomAt(1 / 1.35), { repeat: true });
  def("fit", "Timeline", "Fit in view", "Shift+Z", () => { S.timeline.fit(); S.graph.fit(); });
  def("curves", "Timeline", "Curve editor", "Shift+E", () => { S.layout.show("timeline", true); S.graph.on = !S.graph.on; }, { icon: "curve", checked: () => S.graph.on });
  // Scenes
  def("scenes", "Scenes", "Scene strip", "Alt+4", () => { setSetting("showScenes", !settings.showScenes); if (settings.showScenes) S.layout.show("timeline", true); }, { icon: "scenes", checked: () => settings.showScenes });
  def("scene-carry", "Scenes", "Continue in new scene", "", () => S.strip.carry(), { icon: "last" });
  def("scene-copy", "Scenes", "Copy this scene", "", () => { S.player.pause(); S.strip.snap(); doc.addScene(doc.copyScene(), "Copy scene"); }, { icon: "copy" });
  def("scene-empty", "Scenes", "New empty scene", "", () => { S.player.pause(); S.strip.snap(); doc.addScene(doc.emptyScene()); }, { icon: "plus" });
  def("scene-rename", "Scenes", "Rename scene…", "", () => S.strip.rename());
  def("scene-prev", "Scenes", "Previous scene", "PageUp", () => S.strip.next(-1));
  def("scene-next", "Scenes", "Next scene", "PageDown", () => S.strip.next(1));
  def("play-all", "Scenes", "Play the whole video", "Shift+Space", () => S.strip.playAll(), { icon: "play" });
  def("through", "Scenes", "Play across scenes", "", flip("film"), { checked: () => settings.film });
  // Tools
  let limbTool = "translate"; // hands, feet and hips are dragged about, unless they were last turned
  S.posing.onPick = name => { if (S.posing.on && S.posing.canMove(name) && S.viewport.tool !== limbTool) S.viewport.tool = limbTool; };
  for (const [id, label, key, ic] of [["select", "Select", "V", "select"], ["translate", "Move", "G", "move"], ["rotate", "Rotate", "R", "rotate"], ["scale", "Resize", "S", "scale"]]) def(`tool-${id}`, "Tools", label, key, () => { S.viewport.tool = id; if (S.posing.on && S.posing.canMove(S.posing.bone)) limbTool = id; }, { icon: ic, checked: () => S.viewport.tool === id });
  def("pose", "Tools", "Pose", "P", () => { if (S.posing.wanted) { S.posing.on = false; return; } const o = uma(); if (!o) return; if (!doc.sel.ids.has(o.id)) doc.select({ ids: [o.id] }); S.player.pause(); if (S.viewport.tool === "scale") S.viewport.tool = "rotate"; S.posing.on = true; S.layout.show("right", true); if (S.viewport.view === "free") S.viewport.frame(o.id); }, { icon: "pose", checked: () => S.posing.wanted });
  def("walk", "Tools", "Draw walk path", "W", () => {
    if (S.viewport.walking) return void S.viewport.endWalk();
    const o = uma();
    if (!o) return;
    if (o.locked) return void toast(`${o.name} is locked.`);
    if (S.posing.on) S.posing.on = false;
    S.player.pause();
    doc.select({ ids: [o.id] });
    if (S.viewport.view === "live" || doc.get(S.viewport.view)?.type === "camera") S.viewport.setView("free");
    S.viewport.drawWalk(o.id, pts => S.actions.walkPath(doc.get(o.id), pts));
  }, { icon: "walk", checked: () => S.viewport.walking });
  def("scenery", "Tools", "Move scenery", "Y", () => {
    if (S.viewport.choosing) return void S.viewport.endScenery();
    if (!S.engine.scenery) return void toast("Choose a stage first.");
    if (S.posing.on) S.posing.on = false;
    S.viewport.endWalk();
    S.player.pause();
    S.viewport.chooseScenery(from => S.actions.addPiece(from));
  }, { icon: "chair", checked: () => S.viewport.choosing });
  def("own-axes", "Tools", "Local move arrows", "", flip("ownAxes"), { icon: "axes", checked: () => settings.ownAxes });
  def("snap-move", "Tools", "Snap to grid", "", flip("snapMove", "Grid snapping"), { checked: () => settings.snapMove });
  // View
  def("view-free", "View", "Free view", "1", () => S.viewport.setView("free"), { checked: () => S.viewport.view === "free" });
  def("view-live", "View", "Live camera", "2", () => S.viewport.setView("live"), { checked: () => S.viewport.view === "live" });
  for (let i = 0; i < 7; i++) def(`view-cam-${i + 1}`, "View", `Look through camera ${i + 1}`, String(i + 3), () => { const c = cams()[i]; if (c) S.viewport.setView(c.id); else toast(`There's no camera ${i + 1}.`, { ms: 1500 }); }, { quiet: true });
  def("frame", "View", "Frame selection", "F", () => S.viewport.frame());
  def("home-view", "View", "Reset free view", "Shift+F", () => S.viewport.homeView());
  def("monitor", "View", "New camera view", "Alt+V", () => S.viewport.addMonitor(S.viewport.view === "live" ? cams()[1]?.id ?? cams()[0].id : "live", S.layout.phone ? "float" : "float"));
  def("layout-single", "View", "One view", "", () => S.viewport.setLayout("single"));
  def("layout-split", "View", "Two views", "", () => S.viewport.setLayout("split"));
  def("layout-quad", "View", "Four views", "", () => S.viewport.setLayout("quad"));
  def("guides", "View", "Frame guides", "Shift+G", () => { S.viewport.guides = !settings.frameGuides; }, { checked: () => settings.frameGuides });
  def("grid", "View", "Floor grid", "", flip("grid"), { checked: () => settings.grid });
  def("paths", "View", "Motion paths", "", flip("motionPaths"), { checked: () => settings.motionPaths });
  def("panel-left", "View", "Library", "Alt+1", () => S.layout.toggle("left"), { checked: () => S.layout.open("left") });
  def("panel-right", "View", "Properties", "Alt+2", () => S.layout.toggle("right"), { checked: () => S.layout.open("right") });
  def("panel-timeline", "View", "Timeline", "Alt+3", () => S.layout.toggle("timeline"), { checked: () => S.layout.open("timeline") });
  def("panels", "View", "Hide or show all panels", "Ctrl+\\", () => S.layout.toggleAll());
  def("fullscreen", "View", "Full screen", "Alt+F", () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => toast("Couldn't enter full screen.")); });
  def("workspace-default", "View", "Animate", "", () => S.layout.workspace("animate"));
  def("workspace-direct", "View", "Direct", "", () => S.layout.workspace("direct"));
  def("workspace-build", "View", "Build scene", "", () => S.layout.workspace("build"));
  // Add
  const tab = id => () => { S.browser.open(id); S.layout.show("left", true); };
  def("add-uma", "Add", "Uma…", "Shift+1", tab("umas"), { icon: "uma" });
  def("add-dance", "Add", "Dance…", "Shift+2", tab("dances"), { icon: "dance" });
  def("add-video", "Add", "Move from a video…", "", () => S.capture(), { icon: "video" });
  def("pose-picture", "Add", "Pose from a picture…", "", () => S.capture(null, { still: true }), { icon: "image", when: () => !!S.doc.activeUma && !S.doc.activeUma.locked });
  def("add-screen", "Add", "Video on the stage…", "", () => S.browser.pickScreen(), { icon: "video" });
  def("add-board", "Add", "Picture on the stage…", "", () => S.browser.pickScreen({ picture: true }), { icon: "image" });
  def("add-emote", "Add", "Emote…", "Shift+3", tab("emotes"), { icon: "emote" });
  def("add-pose", "Add", "Saved pose…", "", tab("poses"), { icon: "pose" });
  def("add-prop", "Add", "Prop…", "Shift+4", tab("props"), { icon: "prop" });
  def("add-stage", "Add", "Stage…", "Shift+5", tab("stages"), { icon: "stage" });
  def("add-music", "Add", "Music…", "Shift+6", tab("music"), { icon: "music" });
  def("add-camera", "Add", "Camera from this view", "Shift+C", () => S.actions.addCamera(), { icon: "camera" });
  def("add-spot", "Add", "Spotlight", "", () => S.actions.addLight("spot"), { icon: "light" });
  def("add-point", "Add", "Point light", "", () => S.actions.addLight("point"), { icon: "light" });
  def("add-sun", "Add", "Sun", "", () => S.actions.addLight("sun"), { icon: "light" });
  def("add-text", "Add", "Text", "Shift+T", () => S.actions.addText(), { icon: "text" });
  def("add-layer", "Add", "Video overlay…", "", () => S.browser.pickScreen({ over: true }), { icon: "video" });
  def("add-image", "Add", "Picture overlay…", "", () => S.browser.pictureMenu(id => S.actions.addImage(id)), { icon: "image" });
  def("add-sound", "Add", "Sound row", "", () => { const o = S.actions.addSound(); doc.touch(null); doc.commit("Add sound row"); doc.select({ ids: [o.id] }); }, { icon: "audio" });
  // Animate
  def("cut-here", "Animate", "Cut to active camera", "C", () => { const id = S.viewport.view, c = doc.get(id)?.type === "camera" ? doc.get(id) : doc.first?.type === "camera" ? doc.first : null; if (!c) return toast("Look through a camera first (keys 3 to 9), or select one."); S.actions.cutTo(c.id); });
  for (let i = 0; i < 9; i++) def(`cut-${i + 1}`, "Animate", `Cut to camera ${i + 1}`, `Alt+Shift+${i + 1}`, () => { const c = cams()[i]; if (c) S.actions.cutTo(c.id, frame(doc.time)); }, { quiet: true });
  def("auto-cut", "Animate", "Cut on the beat…", "", () => autoCut());
  def("camera-moves", "Animate", "Camera moves…", "", () => { const c = doc.first?.type === "camera" ? doc.first : S.engine.liveCamera(doc.time); menu(R.movesItems(c), { anchor: document.querySelector("#menus [data-menu='Animate']") ?? document.querySelector("#viewbar button") }); });
  def("share-moves", "Animate", "Copy moves to all umas", "", () => S.actions.shareMoves());
  def("stagger", "Animate", "Stagger cast moves", "", () => S.actions.stagger());
  for (const [id, label] of [["line", "In a line"], ["vee", "In a V"], ["rows", "In rows"], ["circle", "In a circle"]]) def(`form-${id}`, "Animate", `Line up: ${label.toLowerCase()}`, "", () => S.actions.formation(id), { short: label });
  for (const [limb, label] of LIMBS) def(`hold-${limb}`, "Animate", `Hold ${label.toLowerCase()} in place`, "", () => S.actions.addHold(limb), { short: label, icon: limb.startsWith("Ankle") ? "foot" : "hand" });
  def("ragdoll", "Animate", "Add ragdoll clip", "", () => S.actions.addRagdoll(), { icon: "ragdoll" });
  def("ground", "Animate", "Drop to ground", "Shift+D", () => S.actions.toGround(), { when: () => doc.sel.ids.size > 0 });
  // Help
  def("tutorials", "Help", "Video tutorials", "", () => open(new URL("studio/tutorials.html", document.baseURI), "_blank", "noopener"));
  def("palette", "Help", "Search everything", "/", () => palette());
  def("shortcuts", "Help", "Keyboard shortcuts", "?", () => S.feedback.shortcuts());
  def("news", "Help", "What's new in Studio", "", () => S.feedback.news());
  def("report", "Help", "Report a bug", "", () => S.feedback.report());
  def("umadle", "Help", "Go to Umadle", "", () => S.files.leave(() => { location.href = new URL("./", document.baseURI).href; }));

  function setRange(a, b) {
    const P = doc.project, was = P.range ?? [0, D()], min = 1 / fps();
    let next = [a ?? was[0], b ?? was[1]];
    if (next[1] - next[0] < min) next = a !== null ? [a, D()] : [0, b];
    if (next[1] - next[0] < min) return toast("Move the playhead first.");
    P.range = next.map(t => round(t));
    doc.touch([]); doc.commit("Set range");
  }
  let inserted = 2;
  function insertTime(t = doc.time) {
    const secs = numField({ value: inserted, min: 0.1, max: 600, step: 0.1, unit: " s", label: "Seconds to add" });
    dialog({ title: "Insert time", cls: "small", body: h("div.row", h("span.row-label", "Seconds to add"), h("div.row-ctl", secs.el)), actions: [{ label: "Cancel" }, { label: "Insert time", primary: true, run: () => { inserted = secs.value; S.actions.insertTime(secs.value, t); } }] });
  }
  function autoCut() {
    if (cams().filter(c => !c.hidden).length < 2) return toast("Add a second camera first to cut between them.");
    const bars = numField({ value: 2, min: 1, max: 16, step: 1, label: "Bars between cuts" });
    dialog({ title: "Cut on the beat", cls: "small", body: [h("p.note", doc.project.range ? "Replaces existing cuts inside the marked range." : "Replaces any existing camera cuts."), h("div.row", h("span.row-label", "Bars between cuts"), h("div.row-ctl", bars.el))], actions: [{ label: "Cancel" }, { label: "Make cuts", primary: true, run: () => S.actions.autoCut(Math.round(bars.value)) }] });
  }

  // --- Shortcuts -----------------------------------------------------------------------------------------
  const NAMES = { " ": "Space", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", "+": "=", _: "-" };
  function chord(e) {
    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
    const letter = keyOf(e), digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code ?? "")?.[1];
    const key = /^[a-z]$/.test(letter) ? letter.toUpperCase() : digit ?? NAMES[e.key] ?? e.key, plain = key.length > 1 || /[A-Z0-9]/.test(key);
    return `${e.ctrlKey || e.metaKey ? "Ctrl+" : ""}${e.altKey ? "Alt+" : ""}${e.shiftKey && plain ? "Shift+" : ""}${key}`;
  }
  const keyFor = id => settings.keys[id] ?? C[id].key;
  const show = k => !k ? "" : k.split("+").map(x => IS_MAC ? { Ctrl: "⌘", Alt: "⌥", Shift: "⇧", Delete: "⌫" }[x] ?? x : { Delete: "Del", Escape: "Esc" }[x] ?? x).join(IS_MAC ? "" : " ");
  const keyLabel = id => show(keyFor(id));
  const byKey = k => Object.values(C).find(c => keyFor(c.id) === k) ?? Object.values(C).find(c => c.also === k && settings.keys[c.id] === undefined) ?? null;
  function run(id) {
    const c = C[id];
    if (!c || !doc.project) return;
    if (c.when && !c.when()) return;
    c.run();
    S.ui?.refresh();
  }
  const typing = el => el?.matches?.("textarea, select, [contenteditable], input:not([type=button]):not([type=checkbox]):not([type=color]):not([type=range])");
  addEventListener("keydown", e => {
    if (!doc.project || !S.home || !S.home.hidden || document.querySelector("dialog[open]") || e.defaultPrevented || e.isComposing) return;
    const k = chord(e);
    if (!k || typing(e.target) && !["Ctrl+S", "Ctrl+Shift+S"].includes(k)) return;
    if ((k === "Space" || k === "Enter") && e.target.matches?.("button:focus-visible, [role=button]:focus-visible, [role=separator]")) return; // a button reached with Tab still presses
    if (/^(Left|Right|Up|Down)$/.test(k) && e.target.closest?.("[role=tablist], [role=separator], [role=radiogroup]")) return;
    const c = byKey(k);
    if (!c) return;
    e.preventDefault();
    if (k === "Space" && document.activeElement?.matches("button, [role=button]")) document.activeElement.blur();
    if (e.repeat && !c.repeat) return;
    run(c.id);
  });

  // --- Menus ---------------------------------------------------------------------------------------------
  const item = (id, over = {}) => { const c = C[id]; return { label: c.label, key: keyLabel(id), icon: c.icon, checked: c.checked?.(), disabled: c.when ? !c.when() : false, tip: `command.${id}`, run: () => run(id), ...over }; };
  const MENUS = {
    File: () => [item("new"), item("open"), item("projects"), "-", item("save"), item("save-copy"), item("save-file"), item("versions"), "-", item("project-settings"), "-", item("export"), item("snapshot")],
    Edit: () => [item("undo"), item("redo"), "-", item("cut"), item("copy"), item("paste"), item("duplicate"), item("delete"), "-", item("select-all"), item("deselect"), item("rename"), "-", item("settings")],
    View: () => [
      { label: "Look through", sub: S.viewport.viewItems(S.viewport.view, v => S.viewport.setView(v)) }, { label: "Layout", sub: ["layout-single", "layout-split", "layout-quad"].map(id => item(id)) }, item("monitor"), "-",
      item("frame"), item("home-view"), "-", item("guides"), item("grid"), item("paths"), "-",
      { label: "Workspace", sub: ["workspace-default", "workspace-direct", "workspace-build"].map(id => item(id)) }, item("panel-left"), item("panel-right"), item("panel-timeline"), item("panels"), item("fullscreen")],
    Add: () => [...["add-uma", "add-dance", "add-emote", "add-video", "pose-picture", "add-prop", "add-stage", "add-music"].map(id => item(id)), "-", ...["add-screen", "add-board", "scenery"].map(id => item(id)), "-", ...["add-camera", "add-spot", "add-point", "add-sun", "add-text", "add-layer", "add-image", "add-sound"].map(id => item(id))],
    Animate: () => [item("auto-key"), item("key-place"), item("split"), item("marker"), item("curves"), "-", item("pose"), item("walk"), item("ragdoll"), { label: "Hold in place", sub: LIMBS.map(([id]) => item(`hold-${id}`, { label: C[`hold-${id}`].short })) }, "-", { label: "Camera moves", sub: R.movesItems(doc.first?.type === "camera" ? doc.first : S.engine.liveCamera(doc.time)) }, item("cut-here"), item("auto-cut"), "-",
      { label: "Line up the cast", sub: ["line", "vee", "rows", "circle"].map(id => item(`form-${id}`, { label: C[`form-${id}`].short })) }, item("share-moves"), item("stagger"), item("ground"), "-", item("range-in"), item("range-out"), item("range-clear"), "-", item("insert-time"), item("cut-time")],
    Scenes: () => [item("scenes"), item("play-all"), item("through"), "-", item("scene-carry"), item("scene-copy"), item("scene-empty"), { label: "Reuse a scene", icon: "link", sub: S.strip.addItems().find(x => x !== "-" && x.sub)?.sub ?? [] }, S.strip.addItems().at(-1), "-", { label: "Transition in", disabled: doc.project.film[0]?.id === doc.shot?.id, sub: S.strip.joinItems(doc.shot).slice(1) }, item("scene-rename"), item("scene-prev"), item("scene-next")],
    Help: () => [item("tutorials"), "-", item("palette"), item("shortcuts"), "-", ...(S.feedback.any ? [item("news")] : []), item("report"), "-", item("umadle")],
  };

  const go = (kind, clip) => { if (kind === "video") return void S.browser.pickScreen({ clip, picture: S.engine.screens.info(clip.media)?.seconds === Infinity }); doc.setTime(clip.start); S.browser.open(kind === "sound" ? "music" : kind === "dance" ? "dances" : "emotes"); S.layout.show("left", true); toast(`Pick the ${kind === "sound" ? "song" : kind} to use instead.`, { ms: 2600 }); };
  let moveSecs = 4, songList = null;
  songs().then(L => { songList = L; }).catch(() => {});
  const R = {
    C, run, item, MENUS, keyFor, keyLabel, show, chord, byKey, closeMenus, palette,
    say: (text, opts) => toast(text, opts),
    // Clips that ran to the old end run to the new one.
    sceneLength(t) {
      const s = doc.scene, before = s.duration;
      s.duration = round(clamp(t, 0.5, 3600));
      if (s.duration > before) for (const o of s.objects) for (const c of o.clips) if (Math.abs(endOf(c) - before) < 0.01 && (c.loop || c.limb) && !c.stride) c.duration = round(s.duration - c.start);
      if (s.range) s.range = s.range[0] >= s.duration ? null : [s.range[0], Math.min(s.range[1], s.duration)];
      doc.film(); doc.commit("Scene length"); doc.setTime(Math.min(doc.time, s.duration)); S.timeline.fit();
    },
    clipPicture: c => c.kind === "video" ? S.engine.screens.poster(c.media) : c.kind === "dance" ? (S.engine.catalog.D.byId.get(c.ref)?.user ? null : thumb("dances", c.ref)) : c.kind === "emote" ? emoteThumb(c.ref) : c.song && songList ? songThumb(songList, c.song) : null,
    portrait: id => S.viewport.portrait(id),
    copyInPlace: () => S.actions.copyInPlace(), walkKeys: c => S.actions.walkKeys(doc.ownerOf(c), c),
    scrubbing: v => S.player.hold(v), hold: (limb, o) => limb === "ragdoll" ? S.actions.addRagdoll({ o }) : S.actions.addHold(limb, { o }), labelOf: c => S.labelOf(c),
    pointOf: (id, part) => S.engine.pointOf(id, part)?.toArray() ?? null,
    showLibrary: () => S.layout.show("left", true),
    lookThrough: id => S.viewport.setView(id),
    // Asks for something to track: the next thing clicked, in the view or on the timeline.
    tethering: () => !!S.viewport?.tether,
    tether(id) {
      if (S.viewport.tether) return void S.viewport.endTether();
      const phone = S.layout.phone;
      S.player.pause();
      if (S.posing.on) S.posing.on = false;
      if (phone) S.layout.show("right", false);
      S.viewport.startTether(id, to => { const o = doc.get(id); if (!o) return; S.actions.follow(o, to); doc.select({ ids: [id] }); if (phone) S.layout.show("right", true); });
    },
    pickVideo: o => S.browser.pickScreen(o),
    replaceClip: c => { doc.select({ ids: [doc.ownerOf(c).id], clips: [c] }); go(c.kind, c); },
    refLabel(d, v) {
      if (!v) return d.of === "look" ? "From move" : d.of === "follow" ? "None" : "Nobody";
      if (v === "camera") return "Live camera";
      const [id, bone] = String(v).split("|"), name = doc.get(id)?.name ?? "Missing";
      return bone ? `${name}, ${ATTACH_BONES.find(b => b[0] === bone)?.[1].toLowerCase() ?? bone}` : name;
    },
    assetLabel: (kind, v) => S.inspector?.assetLook(kind, v)[1] ?? "",
    async renameMarker(m) {
      const name = await promptBox({ title: "Marker", label: "Name", value: m.name, ok: "Save", maxLength: 60 });
      if (name === null) return;
      const x = doc.project.markers.find(q => q.id === m.id);
      if (x) { x.name = name; doc.touch([]); doc.commit("Rename marker"); }
    },
    // Double-clicking a row: what it most likely wants there.
    addAt(o, path, t) {
      doc.setTime(t);
      if (o.locked) return;
      if (path) return doc.toggleKey(o.id, path, t);
      if (o.type === "uma") { S.browser.open("dances"); S.layout.show("left", true); }
      else if (o.type === "jukebox" || o.type === "audio") { S.browser.open("music"); S.layout.show("left", true); }
      else if (showsVideo(o)) S.browser.pickScreen({ o });
      else if (["camera", "prop", "light", "text", "image", "piece", "set"].includes(o.type)) S.actions.keyPlace();
    },
    movesItems: o => [{ heading: `Over ${moveSecs} ${moveSecs === 1 ? "second" : "seconds"} from playhead` }, { label: "Duration", sub: [1, 2, 4, 6, 8, 12, 20].map(n => ({ label: `${n} ${n === 1 ? "second" : "seconds"}`, checked: moveSecs === n, run: () => { moveSecs = n; toast(`Camera moves now take ${n} ${n === 1 ? "second" : "seconds"}.`, { ms: 1500 }); } })) }, "-", ...S.actions.MOVES.map(name => ({ label: name, tip: `cameraMove.${name}`, run: () => { S.actions.cameraMove(doc.get(o.id), name, moveSecs); toast(`Added ${name.toLowerCase()} to ${o.name}.`, { ms: 1800 }); } }))],
    movesMenu: (o, anchor) => menu(R.movesItems(o), { anchor }),
    tempo(clip) {
      const now = S.audio.tempoOf(`media:${clip.media}`) ?? { bpm: 120, offset: 0 }, bpm = numField({ value: now.bpm, min: 20, max: 400, step: 0.1, label: "Tempo", unit: " BPM" }), offset = numField({ value: now.offset, min: 0, max: 30, step: 0.01, label: "First beat", unit: " s" });
      let taps = [];
      const tap = h("button.btn.wide", { type: "button", onclick: () => { const t = performance.now(); if (taps.length && t - taps.at(-1) > 2500) taps = []; taps.push(t); if (taps.length > 3) bpm.value = Math.round(600000 * (taps.length - 1) / (taps.at(-1) - taps[0])) / 10; tap.textContent = taps.length > 3 ? `${bpm.value} BPM, keep tapping` : "Keep tapping"; } }, "Tap along with the beat");
      const line = (label, f) => h("div.row", h("span.row-label", label), h("div.row-ctl", f.el));
      dialog({ title: "Tempo", cls: "small", body: [h("p.note", "Used by beat lines, synced dances and stage effects."), line("Tempo", bpm), line("First beat at", offset), tap, h("button.btn.wide", { type: "button", onclick: () => { S.audio.tryOut(clip); taps = []; } }, icon("play", 14), "Play")],
        actions: [{ label: "Cancel" }, { label: "Set tempo", primary: true, run: () => S.audio.setTempo(clip.media, { bpm: bpm.value, offset: offset.value }) }], onClose: () => S.audio.stopTrying() });
    },
    objectMenu(o) {
      const T = TYPES[o.type], live = () => doc.get(o.id), t = o.type;
      const set = (label, f) => { f(live()); doc.touch(o.id); doc.commit(label); };
      return [
        t === "camera" && { label: "Cut to camera here", icon: "film", run: () => S.actions.cutTo(o.id) }, t === "camera" && { label: "Look through camera", icon: "eye", run: () => S.viewport.setView(o.id) },
        t === "camera" && { label: "Open in new view", icon: "popout", run: () => S.viewport.addMonitor(o.id, "float") }, t === "camera" && { label: "Camera moves", sub: R.movesItems(o) }, t === "camera" && { label: "Fit all umas", icon: "people", run: () => S.actions.fitEveryone(live()) },
        showsVideo(o) && { label: "Add video…", icon: "video", run: () => S.browser.pickScreen({ o: live() }) }, t === "video" && { label: "Add picture…", icon: "image", run: () => S.browser.pickScreen({ o: live(), picture: true }) }, t === "piece" && !o.props.copy && { label: "Put back", icon: "reset", run: () => S.actions.putBack(live()) },
        t === "uma" && { label: "Change outfit…", icon: "uma", run: () => { doc.select({ ids: [o.id] }); S.browser.open("umas", { change: live() }); S.layout.show("left", true); } }, t === "uma" && { label: "Pose", icon: "pose", key: keyLabel("pose"), run: () => { doc.select({ ids: [o.id] }); if (!S.posing.on) run("pose"); } }, t === "uma" && { label: "Draw walk path", icon: "walk", key: keyLabel("walk"), run: () => { doc.select({ ids: [o.id] }); run("walk"); } },
        t === "uma" && { label: "Copy moves to all umas", run: () => { doc.select({ ids: [o.id] }); S.actions.shareMoves(); } }, t === "uma" && { label: "Clear moves", disabled: !o.clips.length, run: () => set("Clear moves", x => { x.clips = []; }) },
        t === "prop" && { label: "Held by", sub: [{ label: "Nobody", checked: !valueOf(o, "attach", doc.time), run: () => S.actions.attach(live(), "") }, "-", ...doc.project.objects.filter(x => x.type === "uma").map(u => ({ label: u.name, sub: ATTACH_BONES.map(([b, label]) => ({ label, checked: valueOf(o, "attach", doc.time) === `${u.id}|${b}`, run: () => S.actions.attach(live(), `${u.id}|${b}`) })) }))] },
        ["uma", "prop", "camera", "light", "jukebox", "video", "piece", "set"].includes(t) && { label: "Frame in view", key: keyLabel("frame"), run: () => S.viewport.frame(o.id) }, "-",
        ["uma", "prop", "camera", "light", "text", "image", "layer", "jukebox", "video", "piece", "set"].includes(t) && { label: "Add keyframe", icon: "key", key: keyLabel("key-place"), run: () => { doc.select({ ids: [o.id] }); S.actions.keyPlace(); } },
        { label: "Clear all keyframes", disabled: !Object.keys(o.tracks).length, run: () => set("Clear keys", x => { doc.keepHeld(x, () => { for (const [p, tr] of Object.entries(x.tracks)) x.props[p] = valueOf(x, p, doc.time) ?? tr[0].v; x.tracks = {}; }); x.open = false; }) }, "-",
        !T.single && { label: "Rename…", key: keyLabel("rename"), run: () => run("rename") }, (!T.single || t === "jukebox") && { label: "Duplicate", key: keyLabel("duplicate"), run: () => { doc.select({ ids: [o.id] }); S.actions.duplicate(); } }, !T.single && { label: "Copy", key: keyLabel("copy"), run: () => { doc.select({ ids: [o.id] }); S.actions.copy(); } },
        { label: "Colour", sub: PLATES.map((p, i) => ({ label: p.name, swatch: p.bg, run: () => set("Colour", x => { x.plate = i; }) })) }, { label: o.hidden ? "Show" : "Hide", icon: o.hidden ? "eye" : "eyeOff", run: () => set(o.hidden ? "Show" : "Hide", x => { x.hidden = !x.hidden; }) }, { label: o.locked ? "Unlock" : "Lock", icon: o.locked ? "unlock" : "lock", run: () => set(o.locked ? "Unlock" : "Lock", x => { x.locked = !x.locked; }) },
        !T.single && "-", !T.single && { label: "Delete", key: keyLabel("delete"), danger: true, run: () => { doc.select({ ids: [o.id] }); S.actions.remove(); } },
      ].filter(Boolean);
    },
    clipMenu(c, t) {
      const o = doc.ownerOf(c), set = (label, f) => { f(); doc.touch(o.id); doc.commit(label); }, sound = c.kind === "sound", video = c.kind === "video", info = sound && S.audio.info(c), film = video && S.engine.screens.info(c.media), length = info ? info.buffer.duration - (c.offset % info.buffer.duration) : film && film.seconds < Infinity ? (film.seconds - c.offset % film.seconds) / c.speed : 0, stand = S.actions.stand(o, c);
      const next = Math.min(D(), ...o.clips.filter(x => x !== c && x.limb === c.limb && x.start >= endOf(c) - EPS).map(x => x.start));
      return [
        c.stride && { label: "Redraw walk path", icon: "walk", run: () => { doc.setTime(c.start); doc.select({ ids: [o.id] }); run("walk"); } },
        c.limb ? null : c.kind !== "pose" ? { label: `Change ${sound ? "music" : c.kind}…`, run: () => R.replaceClip(c) } : { label: "Edit pose", icon: "pose", run: () => { doc.setTime(clamp(doc.time, c.start, endOf(c) - 0.01)); if (!S.posing.on) run("pose"); } },
        { label: "Split here", icon: "split", run: () => { doc.setTime(t); S.actions.split(t); } }, o.type === "uma" && !c.limb && { label: "Ragdoll here", icon: "ragdoll", run: () => S.actions.addRagdoll({ o, t }) }, "-",
        { label: "Extend to next clip or end", disabled: endOf(c) >= next - EPS, run: () => set("Edit clip", () => { c.duration = round(next - c.start); }) }, (sound || length > 0) && { label: "Play once in full", disabled: !length, run: () => set("Edit clip", () => { c.duration = round(Math.min(length, D() - c.start)); c.loop = false; }) },
        ["dance", "emote"].includes(c.kind) && !c.stride && { label: "Turn into poses…", icon: "key", run: () => turnIntoPoses({ doc, engine: S.engine, audio: S.audio, commands: R }, o.id, c.id) }, c.loop !== undefined && { label: "Loop", checked: !!c.loop, run: () => set("Edit clip", () => { c.loop = !c.loop; }) }, c.mirror !== undefined && { label: "Mirror", checked: !!c.mirror, run: () => set("Edit clip", () => { c.mirror = !c.mirror; }) }, c.kind === "dance" && { label: "Sync to music", checked: !!c.sync, run: () => set("Edit clip", () => { c.sync = !c.sync; }) },
        { label: "Set as marked range", run: () => { doc.project.range = [c.start, Math.min(D(), endOf(c))]; doc.touch([]); doc.commit("Set range"); } }, "-",
        { label: "Copy", key: keyLabel("copy"), run: () => S.actions.copy() }, { label: "Duplicate", key: keyLabel("duplicate"), run: () => S.actions.duplicate() }, { label: "Delete", key: keyLabel("delete"), danger: true, run: () => S.actions.remove() }, stand && doc.sel.clips.size < 2 && { label: "Delete and fill gap", danger: true, run: () => S.actions.removeAndFill(o, c) },
      ].filter(Boolean);
    },
    // Over a bit of the stage.
    sceneryMenu: from => [
      { label: "Move this part", icon: "chair", run: () => S.actions.addPiece(from) }, { label: "Duplicate this part", icon: "copy", run: () => S.actions.addPiece(from, { copy: true }) },
      { label: "Hide this part", icon: "eyeOff", run: () => { const o = S.actions.addPiece(from); if (o) { doc.select({ ids: [o.id] }); S.actions.remove(); } } }],
    rowMenu(o, t) {
      const at = f => () => { doc.setTime(t); if (o) doc.select({ ids: [o.id] }); f(); }, open = id => at(() => { S.browser.open(id); S.layout.show("left", true); });
      return [
        o?.type === "uma" && { label: "Add dance here…", icon: "dance", run: open("dances") }, o?.type === "uma" && { label: "Add emote here…", icon: "emote", run: open("emotes") }, o?.type === "uma" && { label: "Pose here", icon: "pose", run: at(() => { if (!S.posing.on) run("pose"); }) }, o?.type === "uma" && { label: "Draw walk path here", icon: "walk", run: at(() => run("walk")) }, o?.type === "uma" && { label: "Ragdoll here", icon: "ragdoll", run: at(() => run("ragdoll")) },
        (o?.type === "jukebox" || o?.type === "audio") && { label: "Add music here…", icon: "music", run: open("music") },
        showsVideo(o) && { label: "Add video here…", icon: "video", run: at(() => S.browser.pickScreen({ o: doc.get(o.id) })) },
        o?.type === "camera" && { label: "Cut to camera here", icon: "film", run: at(() => S.actions.cutTo(o.id, t)) },
        o?.type === "scene" && { label: "Change stage here…", icon: "stage", run: at(() => { S.browser.open("stages"); S.layout.show("left", true); if (t > EPS && !o.tracks.stage) { doc.toggleKey(o.id, "stage", 0); doc.toggleKey(o.id, "stage", t); } }) }, o?.type === "scene" && { label: "Cut to", sub: cams().map(c => ({ label: c.name, swatch: PLATES[c.plate].bg, run: at(() => S.actions.cutTo(c.id, t)) })) },
        o?.type === "fx" && { label: `Turn effects ${valueOf(o, "on", t) ? "off" : "on"} here`, icon: "fx", run: at(() => { const v = valueOf(o, "on", t); doc.set(o.id, "on", !v, { t, key: true }); doc.get(o.id).open = true; doc.commit("Effects"); }) }, o?.type === "fx" && { label: "Add drop hit here", run: at(() => { doc.putKey(doc.get(o.id), "hit", t, true, "hold"); doc.get(o.id).open = true; doc.touch(o.id); doc.commit("Drop hit"); }) },
        o && !["scene", "fx", "post", "audio"].includes(o.type) && { label: "Add keyframe here", icon: "key", run: at(() => S.actions.keyPlace()) }, o && "-",
        { label: "Paste here", key: keyLabel("paste"), disabled: !S.actions.canPaste, run: at(() => S.actions.paste()) }, { label: "Add marker here", icon: "marker", run: at(() => run("marker")) }, "-",
        ...(o ? [{ label: TYPES[o.type].single ? "This row" : o.name, sub: R.objectMenu(o) }] : [{ label: "Add", sub: MENUS.Add() }]),
      ].filter(Boolean);
    },
    rulerMenu(t, m) {
      const edit = (label, f) => () => { f(); doc.touch([]); doc.commit(label); };
      return [
        ...(m ? [{ heading: m.name || "Marker" }, { label: "Rename…", run: () => R.renameMarker(m) }, { label: "Delete marker", danger: true, run: edit("Delete marker", () => { doc.project.markers = doc.project.markers.filter(x => x.id !== m.id); }) }, "-"] : [{ label: "Add marker here", icon: "marker", run: () => { doc.setTime(t); run("marker"); } }]),
        { label: "Set range start", run: () => setRange(t, null) }, { label: "Set range end", run: () => setRange(null, t) }, { label: "Clear range", disabled: !doc.project.range, run: () => run("range-clear") }, "-",
        { label: "Insert time here…", run: () => insertTime(t) }, { label: "Cut out marked range", disabled: !doc.project.range, run: () => run("cut-time") }, "-",
        { label: "End scene here", disabled: t < 0.5, run: edit("Change length", () => { doc.project.settings.duration = round(t); }) }, { label: "Delete all markers", disabled: !doc.project.markers.length, run: edit("Delete markers", () => { doc.project.markers = []; }) },
      ];
    },
  };

  // --- Search everything ------------------------------------------------------------------------------------
  let things = null;
  async function index() {
    if (things) return things;
    const [U, D_, E, P, St, L] = await Promise.all([umas(), dances(), emotes(), props(), stages(), songs()]);
    return things = [
      ...U.charas.flatMap(c => ["mini", "tall"].flatMap(k => c[k].map(m => ({ text: `${c.name} ${nameOf(m)[1]} ${k}`, label: `${c.name}, ${nameOf(m)[1]}`, kind: k === "tall" ? "Tall uma" : "Uma", img: thumb(k === "tall" ? "tall" : "outfits", m), run: () => S.actions.addUma(`${k}:${m}`) })))),
      ...D_.list.map(d => ({ text: `${d.name} dance`, label: d.name, kind: "Dance", img: d.user ? null : thumb("dances", d.id), run: () => S.actions.addMove("dance", d.id) })), ...E.list.map(e => ({ text: `${e.name} emote`, label: e.name, kind: "Emote", img: emoteThumb(e.id), run: () => S.actions.addMove("emote", e.id) })),
      ...P.list.map(p => ({ text: `${p.name} prop`, label: p.name, kind: "Prop", img: propThumb(p), run: () => S.actions.addProp(p.id) })), ...St.list.map(s => ({ text: `${s.name} ${s.game ?? ""} stage`, label: s.name, kind: "Stage", img: stageThumb(s), run: () => S.actions.setStage(s.id) })),
      ...L.list.map(f => ({ text: `${songTitle(f)} song`, label: songTitle(f), kind: "Song", img: songThumb(L, f), run: () => S.actions.addSong({ song: f }) })),
    ].map(x => ({ ...x, text: plain(x.text) }));
  }
  const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  function palette() {
    const input = h("input.search", { type: "search", placeholder: "Search commands, umas, dances, songs…", ariaLabel: "Search everything", autofocus: true, spellcheck: false }), list = h("ul", { role: "listbox" });
    let rows = [], at = 0;
    const d = dialog({ title: "Search everything", cls: "palette", body: [input, list] });
    const pick = i => { const r = rows[i]; if (!r) return; d.close(); r.run(); };
    async function fill() {
      const words = plain(input.value).split(/\s+/).filter(Boolean), hit = t => words.every(w => t.includes(w)), rank = t => words.length && t.startsWith(words[0]) ? 0 : 1;
      const own = Object.values(C).filter(c => !c.quiet && c.id !== "palette" && (!c.when || c.when()) && hit(plain(`${c.label} ${c.group}`))).map(c => ({ label: c.label.replace(/…$/, ""), kind: c.group, key: keyLabel(c.id), ic: c.icon, run: () => run(c.id), text: plain(c.label) }));
      const found = words.join("").length > 1 ? (things ?? await index()).filter(x => hit(x.text)) : [];
      if (words.join(" ") !== plain(input.value).split(/\s+/).filter(Boolean).join(" ")) return;
      rows = [...own, ...found].sort((a, b) => rank(a.text) - rank(b.text)).slice(0, 60);
      at = 0;
      list.replaceChildren(...rows.length ? rows.map((r, i) => h("li", { role: "option", onclick: () => pick(i), onpointermove: () => { if (at !== i) { at = i; mark(); } } }, r.img ? h("img", { src: r.img, alt: "", width: 28, height: 28, loading: "lazy", style: { objectFit: "contain", borderRadius: "4px" } }) : r.ic ? icon(r.ic, 16) : "", h("span", r.label), r.key ? h("kbd", r.key) : "", h("small", r.kind))) : [h("p.empty", "Nothing matches.")]);
      mark();
    }
    const mark = () => { [...list.children].forEach((li, i) => li.setAttribute("aria-selected", String(i === at))); };
    input.addEventListener("input", fill);
    input.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.preventDefault(); d.close(); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); at = clamp(at + (e.key === "ArrowDown" ? 1 : -1), 0, rows.length - 1); mark(); list.children[at]?.scrollIntoView({ block: "nearest" }); }
      else if (e.key === "Enter") { e.preventDefault(); pick(at); }
    });
    index().then(() => { if (input.value.trim().length > 1) fill(); }).catch(() => {});
    fill();
  }
  return R;
}
