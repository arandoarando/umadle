// Umadle Studio: puts the parts together, draws the frames, and looks after the panels.
//   doc.js      the open project and undo         engine.js    the scene at any moment
//   viewport.js the picture and its handles       timeline.js  clips and keyframes
//   browser.js  the library                       inspector.js what's selected
//   commands.js menus and shortcuts               files.js     saving
import { createActions } from "./actions.js?v=dd4b0ee6";
import { createAudio } from "./audio.js?v=673caf60";
import { createBrowser, dropped } from "./browser.js?v=f0c4dc7a";
import { createCommands } from "./commands.js?v=ff8fbb1a";
import { createDoc } from "./doc.js?v=a2feeced";
import { createEngine } from "./engine.js?v=c25143db";
import { createExporter } from "./export.js?v=6d17b703";
import { createExportDialog } from "./export-ui.js?v=c5ed83ec";
import { createFeedback } from "./feedback.js?v=d66aaf8f";
import { createFiles } from "./files.js?v=26295fa0";
import { createFilm, createStrip } from "./film.js?v=2252d292";
import { createGraph } from "./graph.js?v=1de80284";
import { createHome } from "./home.js?v=ed483ba6";
import { createInspector } from "./inspector.js?v=ff447609";
import { createPlayer } from "./player.js?v=867bd956";
import { createPosing } from "./posing.js?v=9344b71a";
import { createTimeline } from "./timeline.js?v=b844acde";
import { createViewport } from "./viewport.js?v=13f1e49e";
import { settingsDialog } from "./settings-ui.js?v=c42224ba";
import { FILE_EXT, onSetting, projects, setSetting, settings } from "./store.js?v=e3dfaa0a";
import { startTips } from "./tips.js?v=db3d75e1";
import { IOS, TEST_HOST, clamp, dialog, h, icon, iconButton, menu, named, numField, parseTime, timecode, toast } from "./util.js?v=aacc31de";
import { sweep } from "./landing.js?v=1fb8c3c6";

const $ = id => document.getElementById(id), root = document.documentElement, app = $("app");
const S = { isOpen: false }; // every part, for the ones that need each other

// --- iPhones and iPads --------------------------------------------------------------------------------------
if (IOS) {
  // Sound plays like a video's does, whatever the silent switch says, and tapping a small field doesn't zoom the page in.
  try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}
  document.querySelector('meta[name="viewport"]').content += ", maximum-scale=1";
  // They don't say when something's been pressed and held. This does, as other phones do, for the menus that open that way.
  let from = null, timer = 0;
  const drop = () => { clearTimeout(timer); from = null; }, quiet = e => { e.preventDefault(); e.stopPropagation(); };
  addEventListener("pointerdown", e => {
    drop();
    if (e.pointerType !== "touch" || !e.isPrimary || e.target.closest("input, select, textarea, #screen")) return;
    from = e;
    timer = setTimeout(() => {
      const { target, clientX, clientY, pointerId } = from, ask = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY });
      drop();
      target.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId, pointerType: "touch", clientX, clientY })); // it isn't a drag
      if (target.dispatchEvent(ask)) return; // nothing took it
      addEventListener("click", quiet, { capture: true, once: true }); // nor a tap
      addEventListener("pointerup", () => setTimeout(() => removeEventListener("click", quiet, { capture: true }), 400), { capture: true, once: true });
    }, 500);
  }, true);
  addEventListener("pointermove", e => { if (from && Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > 9) drop(); }, true);
  for (const k of ["pointerup", "pointercancel", "scroll"]) addEventListener(k, e => { if (e.isTrusted || k !== "pointercancel") drop(); }, true);
}

// --- How it looks -----------------------------------------------------------------------------------------
function dress() {
  let site = "light";
  try { site = localStorage.getItem("uma-theme") ?? "light"; } catch {}
  root.dataset.look = ["light", "dark", "midnight"].includes(settings.theme) ? settings.theme : site === "dark" ? "dark" : "light"; // "auto": Umadle's own
  root.dataset.density = settings.density;
  root.dataset.motion = settings.motion;
  const own = settings.accent !== "#e0559a"; // Umadle's pink keeps the site's exact shades
  root.classList.toggle("own-accent", own);
  if (own) root.style.setProperty("--accent", settings.accent); else root.style.removeProperty("--accent");
  root.style.setProperty("--ui", settings.scale);
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue("--paper").trim() || "#ffedf4";
}

// --- Panels -----------------------------------------------------------------------------------------------
const small = matchMedia("(max-width: 760px), (pointer: coarse) and (max-height: 520px)");
S.layout = (() => {
  const SHOW = { left: "showLeft", right: "showRight", timeline: "showTimeline" };
  let sheet = null, hiddenAll = null;
  const phone = () => small.matches, isOpen = side => phone() ? side === "timeline" ? !sheet && settings[SHOW[side]] : sheet === side : settings[SHOW[side]];
  function apply() {
    const p = phone(), style = getComputedStyle(root), rem = parseFloat(style.fontSize), H = innerHeight, gap = p ? 0.35 * rem : settings.density === "compact" ? 0.32 * rem : 0.5 * rem, strip = Math.round(4 * rem);
    root.classList.toggle("phone", p);
    app.dataset.side = settings.side;
    if (p) app.dataset.sheet = sheet ?? ""; else delete app.dataset.sheet;
    app.toggleAttribute("data-noright", !p && !settings.showRight);
    const scenes = settings.showScenes ? Math.round(3.3 * rem) : 0, bar = Math.round(3 * rem) + scenes, left = settings.showLeft ? clamp(settings.leftW, 210, innerWidth * 0.42) : strip, right = clamp(settings.rightW, 250, innerWidth * 0.42), time = settings.showTimeline ? clamp(settings.timelineH + scenes, 130, H * 0.74) : bar;
    app.style.setProperty("--left", `${left}px`); app.style.setProperty("--right", `${right}px`);
    root.style.setProperty("--time", p ? settings.showTimeline ? `${Math.round(H * 0.38)}px` : `${bar}px` : `${time}px`);
    $("library").classList.toggle("folded", !p && !settings.showLeft);
    document.querySelector(".lib-main") && (document.querySelector(".lib-main").hidden = !p && !settings.showLeft);
    const a = $("split-left"), b = $("split-right"), t = $("split-timeline"), flip = settings.side === "right", top = `top:${3.15 * rem + gap}px;bottom:${time + gap * 2}px;`;
    a.hidden = !settings.showLeft; b.hidden = !settings.showRight; t.hidden = !settings.showTimeline || p;
    a.style.cssText = `${top}${flip ? `right:${left + gap * 1.5 - 6}px` : `left:${left + gap * 1.5}px`}`;
    b.style.cssText = `${top}${flip ? `left:${right + gap * 1.5}px` : `right:${right + gap * 1.5 - 6}px`}`;
    t.style.bottom = `${time + gap * 1.5 - 6}px`;
    S.ui?.refresh();
  }
  function show(side, on = true) { if (phone() && side !== "timeline") { sheet = on ? side : sheet === side ? null : sheet; apply(); } else { if (side === "timeline" && on) sheet = null; if (settings[SHOW[side]] !== on) setSetting(SHOW[side], on); apply(); } hiddenAll = null; }
  function drag(el, read) {
    el.addEventListener("pointerdown", e => {
      if (e.button) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.classList.add("on");
      const from = read(null), x = e.clientX, y = e.clientY, move = ev => { read(from, ev.clientX - x, ev.clientY - y); apply(); };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", () => { el.classList.remove("on"); el.removeEventListener("pointermove", move); }, { once: true });
    });
    el.addEventListener("keydown", e => { const d = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[e.key]; if (!d) return; e.preventDefault(); e.stopPropagation(); read(read(null), ...d); apply(); });
  }
  const way = () => settings.side === "right" ? -1 : 1;
  drag($("split-left"), (from, dx) => from === null ? settings.leftW : setSetting("leftW", Math.round(clamp(from + dx * way(), 210, innerWidth * 0.42))));
  drag($("split-right"), (from, dx) => from === null ? settings.rightW : setSetting("rightW", Math.round(clamp(from - dx * way(), 250, innerWidth * 0.42))));
  drag($("split-timeline"), (from, dx, dy) => from === null ? settings.timelineH : setSetting("timelineH", Math.round(clamp(from - dy, 110, innerHeight * 0.72))));
  addEventListener("resize", apply);
  small.addEventListener("change", apply);
  return {
    apply, show, open: isOpen, toggle: side => show(side, !isOpen(side)), get phone() { return phone(); },
    toggleAll() {
      if (hiddenAll) { const was = hiddenAll; for (const s of Object.keys(SHOW)) setSetting(SHOW[s], was[s]); hiddenAll = null; }
      else { const was = Object.fromEntries(Object.entries(SHOW).map(([s, k]) => [s, settings[k]])); for (const k of Object.values(SHOW)) setSetting(k, false); hiddenAll = was; }
      sheet = null;
      apply();
    },
    // Ready-made arrangements for the three things Studio's used for.
    workspace(name) {
      const W = { animate: { leftW: 300, rightW: 316, timelineH: 300, showLeft: true, showRight: true, showTimeline: true }, direct: { leftW: 270, rightW: 300, timelineH: 230, showLeft: false, showRight: true, showTimeline: true }, build: { leftW: 380, rightW: 316, timelineH: 170, showLeft: true, showRight: true, showTimeline: true } }[name];
      for (const [k, v] of Object.entries(W)) setSetting(k, v);
      apply();
      S.viewport.setLayout(name === "direct" ? "split" : "single");
      if (name === "build") S.browser.open("props");
    },
  };
})();

// --- The bars ---------------------------------------------------------------------------------------------
S.ui = (() => {
  const syncs = [];
  const tool = (id, ic, title, { cls = "", text = "" } = {}) => {
    const b = iconButton(ic, title, () => S.commands.run(id));
    if (cls) b.className += ` ${cls}`;
    if (text) { b.classList.add("texted"); b.append(h("span", text)); }
    syncs.push(() => { const c = S.commands.C[id], key = S.commands.keyLabel(id); named(b, key ? `${title} (${key})` : title, `command.${id}`); if (c.checked) b.setAttribute("aria-pressed", String(!!c.checked())); if (c.when) b.disabled = !c.when(); });
    return b;
  };
  const sep = () => h("span.sep"), pill = (...x) => h("div.pillbar", x);
  function build() {
    $("home-button").append(h("img", { src: "studio/art/round-96.png?v=1", alt: "" }), h("span", "Studio"), h("b.beta", "Beta"));
    $("home-button").onclick = () => S.home.show();
    $("project-name").onclick = () => S.files.rename();
    for (const [name, items] of Object.entries(S.commands.MENUS)) {
      const b = h("button", { type: "button", "aria-haspopup": "menu", data: { menu: name }, onclick: () => open(b, items), onpointerenter: e => { if (e.pointerType === "mouse" && $("menus").querySelector('[aria-expanded="true"]') && b.getAttribute("aria-expanded") !== "true") open(b, items); } }, name);
      if (name === "Help") { const dot = h("i.new-dot", { title: "New" }); b.append(dot); syncs.push(() => { dot.hidden = !S.feedback.fresh; }); }
      $("menus").append(b);
    }
    const open = (b, items) => { for (const x of $("menus").children) x.removeAttribute("aria-expanded"); b.setAttribute("aria-expanded", "true"); menu(items(), { anchor: b, onClose: () => b.removeAttribute("aria-expanded") }); };
    const more = iconButton("more", "Menu", e => menu(Object.entries(S.commands.MENUS).map(([label, items]) => ({ label, sub: items() })), { anchor: e.currentTarget }));
    more.id = "phone-menu";
    $("bar-end").append(pill(tool("undo", "undo", "Undo"), tool("redo", "redo", "Redo"), h("span.sep.hide-phone"), tool("palette", "search", "Search everything", { cls: "hide-phone" }), tool("settings", "gear", "Settings", { cls: "hide-phone" }), tool("report", "bug", "Report a bug", { cls: "hide-phone" }), more), h("button.btn.primary", { type: "button", onclick: () => S.commands.run("export") }, icon("save", 16), "Export"));
    syncs.push(() => { more.hidden = !S.layout.phone; });

    // Over the picture: what it looks through, the tools, and the view's own buttons.
    const name = h("span"), view = h("button.dropdown", { type: "button", title: "Choose view", onclick: () => menu(S.viewport.viewItems(S.viewport.view, v => S.viewport.setView(v)), { anchor: view }) }, icon("camera", 16), name, icon("down", 13));
    syncs.push(() => { if (S.isOpen) name.textContent = S.viewport.viewName(S.viewport.view); });
    const layout = iconButton("layout", "View layout", e => menu([S.commands.item("layout-single"), S.commands.item("layout-split"), S.commands.item("layout-quad"), "-", S.commands.item("monitor")], { anchor: e.currentTarget }));
    named(layout, "View layout", "button.View layout");
    $("viewbar").append(pill(view), pill(...[["select", "select", "Select"], ["translate", "move", "Move"], ["rotate", "rotate", "Rotate"], ["scale", "scale", "Resize"]].map(([id, ic, label]) => tool(`tool-${id}`, ic, label)), tool("own-axes", "axes", "Local move arrows", { cls: "spare" }), sep(), tool("pose", "pose", "Pose", { text: "Pose" }), tool("walk", "walk", "Draw walk path", { text: "Walk" }), tool("scenery", "chair", "Move scenery", { cls: "spare" })),
      pill(tool("frame", "target", "Frame selection"), tool("guides", "grid", "Frame guides", { cls: "spare" }), layout, tool("monitor", "popout", "New camera view", { cls: "spare" })));

    // Playback, in the middle; keying on the left; how the timeline shows on the right.
    const play = h("button.icon-btn.play", { type: "button", onclick: () => S.player.toggle() });
    const paintPlay = () => { const on = S.player.playing; play.replaceChildren(icon(on ? "pause" : "play", 18)); named(play, `${on ? "Pause" : "Play"} (${S.commands.keyLabel("play")})`, "command.play"); play.ariaLabel = on ? "Pause" : "Play"; };
    S.player.on("play", paintPlay); syncs.push(paintPlay);
    const now = h("input", { type: "text", ariaLabel: "Time", spellcheck: false, onfocus: () => now.select(), onkeydown: e => { e.stopPropagation(); if (e.key === "Enter") now.blur(); if (e.key === "Escape") { now.value = ""; now.blur(); } }, onblur: () => { const t = parseTime(now.value, S.doc.project.settings.fps); if (t !== null && now.value !== shown) S.doc.setTime(t); tick(true); } }), total = h("span");
    let shown = "";
    const tick = force => { if (!S.doc.project) return; const f = S.doc.project.settings.fps, text = timecode(S.doc.time, f); if (text !== shown || force) { shown = text; if (document.activeElement !== now) now.value = text; } };
    S.doc.on("time", () => tick()); syncs.push(() => { if (S.doc.project) { total.textContent = `/ ${timecode(S.doc.project.settings.duration, S.doc.project.settings.fps)}`; tick(true); } });
    const vol = numField({ value: Math.round(settings.volume * 100), min: 0, max: 100, step: 1, slider: true, unit: "%", label: "Volume", onInput: v => { S.audio.setVolume(v / 100); refresh(); } }), mute = iconButton("volume", "Mute", () => { S.audio.setMuted(!settings.muted); refresh(); });
    syncs.push(() => { mute.replaceChildren(icon(settings.muted || !settings.volume ? "mute" : "volume")); named(mute, settings.muted ? "Unmute" : "Mute", "button.Mute"); vol.value = Math.round(settings.volume * 100); });
    const mode = h("div.seg", { role: "group", ariaLabel: "Show" }, [["keys", "keys", "Timeline"], ["curves", "curve", "Curves"]].map(([id, ic, label]) => h("button", { type: "button", data: { id, tip: `button.${label}`, name: id === "keys" ? "Clips and keyframes" : `Curve editor (${S.commands.keyLabel("curves")})` }, onclick: () => { S.graph.on = id === "curves"; } }, icon(ic, 14), h("span.hide-narrow", label))));
    syncs.push(() => { for (const b of mode.children) b.setAttribute("aria-pressed", String((b.dataset.id === "curves") === !!S.graph?.on)); });
    $("transport").append(
      h("div", tool("auto-key", "record", "Automatically keyframe changes", { cls: "rec", text: "Auto-keyframe" }), tool("snap", "magnet", "Timeline snapping"), sep(), tool("key-place", "key", "Add keyframe"), tool("split", "split", "Split at playhead"), tool("marker", "marker", "Add marker"), sep(), tool("scenes", "scenes", "Scene strip", { text: "Scenes" })),
      h("div", tool("start", "first", "Go to start"), tool("prev-key", "prev", "Previous keyframe or clip", { cls: "hide-phone" }), play, tool("next-key", "next", "Next keyframe or clip", { cls: "hide-phone" }), tool("end", "last", "Go to end", { cls: "hide-phone" }), tool("loop", "loop", "Loop"), h("div.clock", now, total)),
      h("div", mode, sep(), h("div.volume.hide-phone.hide-narrow", vol.el), mute, tool("fit", "fit", "Fit in view", { cls: "hide-phone" }), iconButton("caret", "Collapse timeline", () => S.layout.toggle("timeline"))));
    const fold = $("transport").lastChild.lastChild;
    syncs.push(() => { fold.firstChild.style.rotate = settings.showTimeline ? "90deg" : "-90deg"; named(fold, settings.showTimeline ? "Collapse timeline" : "Expand timeline", "button.Collapse timeline"); });

    // A phone's bar along the bottom.
    const pb = (label, ic, side) => { const b = h("button", { type: "button", onclick: () => { S.layout.toggle(side); } }, icon(ic, 18), label); syncs.push(() => b.setAttribute("aria-pressed", String(S.layout.open(side)))); return b; };
    $("phonebar").append(pb("Library", "plus", "left"), pb("Timeline", "key", "timeline"), pb("Properties", "gear", "right"));
  }
  let due = 0;
  const refresh = () => { due ||= requestAnimationFrame(() => { due = 0; if (S.commands && S.viewport) for (const f of syncs) f(); hint(); }); };
  // One line over the picture about what the mouse does just now.
  let tipFor = "";
  function hint() {
    if (!S.viewport || !S.isOpen) return;
    const V = S.viewport, key = id => `<kbd>${S.commands.keyLabel(id)}</kbd>`, o = S.doc.first;
    const tip = V.tether ? `Click what ${escape(S.doc.get(V.tether.id)?.name ?? "the camera")} should track. ${key("deselect")} cancels.` : V.choosing ? `Click the part of the stage you want to move. ${key("deselect")} cancels.` : V.walking ? `Draw a walk path, or click where to go. ${key("deselect")} cancels.` : !settings.tips ? "" : S.posing.wanted ? S.posing.bone ? V.tool === "translate" && S.posing.canMove(S.posing.bone) ? `Drag arrows to move. ${key("tool-rotate")} rotates this joint, ${key("deselect")} deselects.` : `Drag rings to rotate. ${key("tool-translate")} moves hands, feet and hips, ${key("deselect")} deselects.` : "Click a joint to pose it."
      : V.view === "live" ? `Live camera preview. Press ${key("view-free")} for Free view.` : V.view !== "free" ? (S.doc.get(V.view) ? `Looking through ${escape(S.doc.get(V.view).name)}. Drag to aim, ${key("cut-here")} to cut, ${key("view-free")} to exit.` : "")
      : !o ? "Drag to look around, scroll to zoom, right-drag to pan." : "";
    if (tip !== tipFor) { tipFor = tip; V.hud.replaceChildren(...tip ? [h("div.tip", { innerHTML: tip })] : []); }
  }
  const escape = t => t.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  return { build, refresh };
})();

// --- Starting up ------------------------------------------------------------------------------------------
async function start() {
  dress();
  startTips();
  const doc = S.doc = createDoc();
  const notice = text => toast(text, { tone: "bad", ms: 5000 });
  let redraw = 0;
  S.audio = createAudio({ doc, notice, onLoaded: () => { S.timeline?.redraw(); S.inspector?.build(); S.viewport?.wake(3); busy(); } });
  S.engine = await createEngine({ canvas: $("screen"), doc, audio: S.audio, notice, onLoading: () => busy() });
  S.film = createFilm({ doc, engine: S.engine, canvas: $("screen") });
  S.player = createPlayer({ doc, audio: S.audio, film: S.film });
  S.posing = createPosing({ doc, engine: S.engine });
  S.engine.limp.skip = o => S.posing.wanted && !S.exporter?.busy && doc.activeUma === o; // up while she's being posed
  S.commands = createCommands(S);
  S.viewport = createViewport({ root: $("view"), canvas: $("screen"), doc, engine: S.engine, posing: S.posing, playing: () => S.player.playing, onPick: { menu: (hit, e, from) => { const o = hit && doc.get(hit.id); if (o) { doc.select({ ids: [o.id], part: hit.part ?? null }); menu(S.commands.objectMenu(o), { x: e.clientX, y: e.clientY }); } else menu([...from ? [...S.commands.sceneryMenu(from), "-"] : [], ...S.commands.MENUS.Add()], { x: e.clientX, y: e.clientY }); } } });
  S.engine.rolling = () => S.player.playing;
  // A dance that goes by the music carries on from where the song is, so splitting it doesn't change where in the dance it is.
  doc.locked = (c, t) => c.kind === "dance" && c.sync && !!S.audio.musicAt(t)?.grid;
  S.actions = createActions({ doc, engine: S.engine, audio: S.audio, viewport: S.viewport, labelOf: c => S.labelOf(c) });
  S.browser = createBrowser({ root: $("library"), doc, actions: S.actions, audio: S.audio, engine: S.engine, posing: S.posing, viewport: S.viewport, capture: f => S.capture(f), commands: () => S.commands });
  S.inspector = createInspector({ root: $("inspector"), doc, engine: S.engine, actions: S.actions, audio: S.audio, posing: S.posing, browser: S.browser, commands: S.commands });
  const { D, E } = S.engine.catalog;
  const labelOf = S.labelOf = c => c.kind === "dance" ? D.byId.get(c.ref)?.name ?? "Missing dance" : c.kind === "emote" ? E.byId.get(c.ref)?.name ?? "Missing emote" : c.kind === "pose" ? c.name || "Pose" : c.kind === "ragdoll" ? "Ragdoll" : c.kind === "hold" ? (c.to ? `On ${doc.get(c.to)?.name ?? "missing prop"}` : c.limb.startsWith("Ankle") ? "Planted" : "Held in place") : S.audio.titleOf(c);
  S.timeline = createTimeline({ root: $("timeline"), doc, audio: S.audio, engine: S.engine, commands: S.commands, labelOf, onDropAsset: { accepts: e => dropped.accepts(e, ["dance", "emote", "pose", "song", "media", "stage", "uma"]), drop: dropOnTimeline } });
  let held = false;
  S.exporter = createExporter({ canvas: $("screen"), doc, engine: S.engine, audio: S.audio, viewport: S.viewport, film: S.film, pause: v => { held = v; if (v) S.player.pause(); } });
  S.exporter.open = createExportDialog(S);
  S.graph = createGraph({ root: document.querySelector(".tl-body"), doc, timeline: S.timeline, commands: S.commands });
  S.strip = createStrip({ root: $("strip"), doc, film: S.film, engine: S.engine, player: S.player, exporter: S.exporter, viewport: S.viewport });
  S.files = createFiles(S);
  // The motion capture window, fetched the first time it's wanted.
  let capture = null;
  S.capture = async (file, o) => { try { (await (capture ??= import("./capture-ui.js?v=20513345").then(m => m.createCapture(S)))).open(file, o); } catch (e) { capture = null; console.error(e); toast("The motion tracker couldn't be opened. Check your connection and try again.", { tone: "bad" }); } };
  S.feedback = createFeedback(S);
  S.settingsBox = page => settingsDialog(S, page);
  S.home = createHome(S);
  S.ui.build();
  const corner = document.querySelector(".tl-corner");
  corner.append(h("button.btn.small", { type: "button", onclick: e => menu(S.commands.MENUS.Add(), { anchor: e.currentTarget }) }, icon("plus", 13), "Add"));
  // The library's icons: pressing the open one folds the panel away, any opens it.
  $("library").querySelector(".lib-tabs").addEventListener("click", e => { const b = e.target.closest("button"); if (!b || S.layout.phone) return; const same = b.dataset.tab === tabWas; tabWas = b.dataset.tab; S.layout.show("left", !(same && settings.showLeft)); });
  let tabWas = S.browser.tab;

  // What's still coming in.
  function busy() {
    const n = (S.engine?.loading ?? 0) + S.audio.loading, el = $("busy");
    clearTimeout(busy.timer);
    if (!n) { el.hidden = true; return; }
    busy.timer = setTimeout(() => { const left = (S.engine?.loading ?? 0) + S.audio.loading; el.textContent = `Loading ${left} item${left === 1 ? "" : "s"}…`; el.hidden = !left; }, 350);
  }

  // --- Frames ---
  let last = performance.now(), version = -1, saidError = 0;
  function loop(at) {
    requestAnimationFrame(loop);
    if (!S.isOpen || held || !S.home.hidden) { last = at; return; }
    const cap = settings.fpsCap;
    if (cap && at - last < 1000 / cap - 3) return;
    const dt = clamp((at - last) / 1000, 0.001, 0.1), was = doc.time;
    last = at;
    try {
      const playing = S.player.step(), moved = doc.time !== was;
      if (!playing && !moved && !S.viewport.dirty && !S.engine.loading && !S.engine.fading && S.engine.version === version && !redraw) return;
      if (playing && settings.trueFps && !moved && !S.viewport.dirty) return;
      version = S.engine.version;
      redraw = 0;
      S.film.prepare();
      S.engine.update(doc.time, { dt, flows: S.player.crossed });
      S.viewport.render();
      S.viewport.spend();
    } catch (e) {
      console.error(e);
      if (at - saidError > 15000) { saidError = at; toast("Something went wrong drawing that.", { tone: "bad", ms: 8000, action: { label: "Report it", run: () => S.feedback.report() } }); }
    }
  }
  requestAnimationFrame(loop);
  setTimeout(sweep, 8000);
  $("screen").addEventListener("webglcontextlost", e => { e.preventDefault(); S.files.keep().then(() => true, () => false).then(kept => dialog({ title: "Graphics connection lost", cls: "small", body: h("p", `The browser lost its graphics connection, usually from low memory. ${kept ? "Your work is saved. Reload to continue." : "Your work couldn't be saved here. Save it to a file, then reload."}`), dismissable: false, actions: [...kept ? [] : [{ label: "Save to a file", run: () => { S.files.toDisk(); return false; } }], { label: "Reload", primary: true, run: () => { doc.saved(); location.reload(); } }] })); });

  // --- Hearing about changes ---
  for (const name of ["change", "select", "commit", "view", "tool", "pose", "open", "saved", "scene"]) doc.on(name, S.ui.refresh);
  doc.on("change", () => S.viewport.relabel());
  let poseUma = null;
  // While a camera's waiting for something to track, a row or clip clicked on the timeline is it.
  doc.on("select", () => {
    const V = S.viewport;
    if (!V?.tether) return;
    const { ids, clips, keys } = doc.sel, id = [...ids].at(-1) ?? (clips.size ? doc.ownerOf([...clips].at(-1))?.id : null) ?? null;
    if (id && id !== V.tether.id && !keys.size) queueMicrotask(() => { if (V.tether) V.tetherTo(id); });
  });
  // Picking anything but an uma, or one of her clips or keyframes that isn't a pose, leaves posing for that.
  doc.on("select", () => {
    const { ids, clips, keys } = doc.sel;
    if (S.posing.wanted && (ids.size && ![...ids].some(id => doc.get(id)?.type === "uma") || clips.size && ![...clips].some(c => c.kind === "pose") || keys.size && ![...keys].some(k => k.bones))) S.posing.on = false;
  });
  doc.on("select", () => { const o = doc.activeUma?.id; if (S.posing.on && o !== poseUma) S.posing.bone = null; poseUma = o; });
  onSetting(key => {
    if (["theme", "accent", "scale", "density", "motion"].includes(key)) { dress(); S.timeline.recolour(); S.graph.recolour(); }
    if (["scale", "side", "density", "showLeft", "showRight", "showTimeline", "showScenes"].includes(key)) S.layout.apply();
    if (key === "showScenes") S.strip.draw();
    if (key === "film") { S.film.forget(); S.strip.draw(); }
    if (key === "quality") S.viewport.resize();
    if (key === "frameGuides") document.querySelector(".guides").hidden = !settings.frameGuides;
    if (key === "autosave" || key === "tips") S.files.status();
    S.viewport.wake(4);
    S.ui.refresh();
  });

  // --- Dropping things in ---
  function use(d, { o = null, t = doc.time, at = null } = {}) {
    if (d.kind === "uma") S.actions.addUma(d.id, at);
    else if (d.kind === "prop") S.actions.addProp(d.id, at);
    else if (d.kind === "stage") { doc.setTime(t); S.actions.setStage(d.id); }
    else if (d.kind === "dance" || d.kind === "emote") S.actions.addMove(d.kind, d.id, { ...(o?.type === "uma" ? { o } : {}), t });
    else if (d.kind === "song") S.actions.addSong({ song: d.id }, { o, t });
    else if (d.kind === "media") S.actions.addSong({ media: d.id, name: d.name }, { o, t });
    else if (d.kind === "pose") { const p = S.posing.saved().find(x => String(x.at) === d.id); if (o?.type === "uma") doc.select({ ids: [o.id] }); if (p && doc.activeUma) { doc.setTime(t); S.posing.on = true; S.posing.usePose(p); } }
  }
  function dropOnTimeline(e, where) { const d = dropped.read(e); if (d) use(d, where); else for (const f of e.dataTransfer.files) take(f, where); }
  const take = (f, where) => f.name.toLowerCase().endsWith(FILE_EXT) ? S.files.leave(() => S.files.fromDisk(f)) : S.browser.dropFile(f, where);
  const view = $("view");
  view.addEventListener("dragover", e => { if (!dropped.accepts(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; view.classList.add("dropping"); });
  view.addEventListener("dragleave", e => { if (!view.contains(e.relatedTarget)) view.classList.remove("dropping"); });
  view.addEventListener("drop", e => {
    e.preventDefault();
    view.classList.remove("dropping");
    const d = dropped.read(e), hit = e.target === $("screen") ? S.viewport.pick(e) : null, o = hit && doc.get(hit.id), at = e.target === $("screen") ? S.viewport.floorAt(e) : null;
    if (d) use(d, { o, at }); else for (const f of e.dataTransfer.files) take(f, { at });
  });
  // A file dropped anywhere else shouldn't replace the page.
  addEventListener("dragover", e => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
  addEventListener("drop", e => { if (e.defaultPrevented) return; e.preventDefault(); if (S.isOpen && S.home.hidden) for (const f of e.dataTransfer.files) take(f, {}); });

  S.layout.apply();
  await phoneWarning();
  // A reload carries on with what was open; otherwise it's the project page.
  const again = sessionStorage.getItem("studio-open");
  S.home.show();
  track("studio");
  if (TEST_HOST) window.studio = S; // for the console
  if (location.hash === "#free-scene" && await S.files.fromFreeMode()) return void (S.started = true);
  if (again && await projects.has(again).catch(() => null)) await S.files.openStored(again).catch(e => { console.warn(e); });
  // From the bug fixes page (bugs.html): straight to a report.
  if (new URLSearchParams(location.search).has("report")) { history.replaceState(history.state, "", location.pathname); S.feedback.report(); }
  S.started = true; // (home.js's guide waits for this: a project may have been about to open)
}
async function phoneWarning() {
  if (settings.phoneOk || !small.matches) return;
  const d = dialog({ title: "Better on a computer", cls: "small", dismissable: false, body: [h("p", "Studio works best on a computer with a mouse, keyboard and larger screen. You can still use it here, though exporting will be slower."), h("p.note", "Save your project to a file to move it between devices.")], actions: [{ label: "Go to Umadle" }, { label: "Continue anyway", primary: true }] });
  if (await d.result === "Go to Umadle") { location.href = new URL("./", document.baseURI).href; await new Promise(() => {}); }
  setSetting("phoneOk", true);
}

if (TEST_HOST) start().catch(e => {
  console.error(e);
  const box = document.querySelector("#home .opening") ?? $("home");
  box.replaceChildren(document.createTextNode(`Studio couldn't start: ${e.message} `), h("button.link", { type: "button", onclick: () => location.reload() }, "Try again"));
});
