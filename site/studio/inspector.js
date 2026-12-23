// The right-hand panel: everything about what's selected. A diamond beside a value keyframes it. Selected
// clips and keyframes get a card of their own at the top; posing takes the panel over (pose-panel.js).
import { EXPRESSIONS, eyesKey, faceKey, faceKeys, mouthKey } from "../umac.js?v=ce70a3f1";
import { emoteThumb } from "../emote-picker.js?v=ea27c39e";
import { createPosePanel } from "./pose-panel.js?v=954b7bfa";
import { HAND_SHAPES } from "./posing.js?v=9344b71a";
import { isFoot, limbName } from "./holds.js?v=1e07e6fe";
import { turnIntoPoses } from "./to-poses.js?v=08866219";
import { aimAt, aimPath, sweep, turnCamera, turnOf } from "./camera-turn.js?v=96fb930b";
import { PARTS, THING_PARTS, TRACKABLE } from "./tracking.js?v=c3ee4e24";
import { JOIN_ICON } from "./film.js?v=2252d292";
import { dances, emotes, nameOf, propThumb, props, songThumb, songTitle, songs, stageThumb, stages, thumb } from "./library.js?v=04d8ef28";
import { ATTACH_BONES, EASES, JOINS, LIMBS, PLATES, TYPES, defMap, ease, endOf, isStep, lineOf, readModel, shotSpan, valueOf, showsVideo } from "./model.js?v=28ee42dd";
import { setSetting, settings } from "./store.js?v=e3dfaa0a";
import { clamp, colorField, curveIcon, flagField, h, icon, iconButton, menu, numField, perFrame, round, selectField, textField, timecode, parseTime, toolButton } from "./util.js?v=aacc31de";

export function createInspector({ root, doc, engine, actions, audio, posing, browser, commands }) {
  const body = h("div.insp-body");
  root.append(body);
  let syncs = [], shownFor = "";
  const lists = {};
  for (const [k, f] of [["stage", stages], ["prop", props], ["dance", dances], ["emote", emotes], ["song", songs]]) f().then(l => { lists[k] = l; shownFor = ""; full(); }).catch(() => {});
  const fps = () => doc.project.settings.fps, ICONS = { Uma: "shirt", Transform: "move", Face: "emote", Singing: "mic", "Look at": "eye", Appearance: "sliders", Set: "stage", Lighting: "sun", Fog: "fog", Direction: "camera", Show: "fx", Classic: "disk", Concert: "music", Extras: "star", Grade: "sliders", Lens: "camera", Frame: "screen", Prop: "prop", Hold: "hand", "Hold still": "hand", Camera: "camera", "Track target": "target", "Camera shake": "shake", Light: "light", "Lights up": "sun", Jukebox: "jukebox", Screen: "video", "Remove colour": "ghost", Scenery: "chair", "Lamp and notes": "light", Sound: "audio", Text: "text", Place: "move", Picture: "image" };
  const FLAG_ICONS = { visible: "eye", ears: "ear", tail: "tail", cloth: "wind", shadows: "disk", matchStage: "sun", on: "fx", follow: "target", trackAcross: "move", trackUp: "updown", trackSize: "zoomIn", disco: "disk", festive: "star", onCast: "uma", onStage: "stage", notes: "music", bold: "text" };

  // --- A folding section ---
  function section(id, title, rows, extra = null) {
    const key = `insp:${id}`, open = !settings.closed.includes(key);
    const el = h("section.sec", { class: open ? "" : "closed" }, h("button.sec-head", { type: "button", "aria-expanded": String(open), onclick: e => { const now = el.classList.toggle("closed"); e.currentTarget.setAttribute("aria-expanded", String(!now)); setSetting("closed", now ? [...settings.closed, key] : settings.closed.filter(x => x !== key)); } }, h("span.ico-tile", icon(ICONS[title] ?? "sliders", 15)), h("span", title), extra, icon("caret", 14)), h("div.sec-body", rows));
    return el;
  }
  const row = (label, control, { key = null, cls = "", tip = "" } = {}) => h("div.row", { class: cls, data: tip ? { tip } : {} }, key || h("span.nokey"), h("span.row-label", label), h("div.row-ctl", control));

  // --- One property ---
  // Its diamond, what changes it, and a sync that keeps both up to date. `shell`: the element to hide when it doesn't apply.
  function bind(o, d, key, set, shell) {
    syncs.push(() => {
      const now = doc.get(o.id);
      if (!now) return;
      const track = now.tracks[d.path], here = track?.some(k => Math.abs(k.t - doc.time) <= 0.5 / fps());
      if (key) { key.className = `keybtn ${here ? "here" : track?.length ? "has" : ""}`; key.title = here ? "Remove this keyframe" : track?.length ? "Add a keyframe here" : "Add a keyframe"; }
      if (shell) shell.hidden = d.when ? !d.when(p => valueOf(now, p, doc.time), now) : false;
      set(valueOf(now, d.path, doc.time));
    });
  }
  const keyFor = (o, d) => d.key && h("button.keybtn", { type: "button", ariaLabel: `Keyframe ${d.label}`, onclick: () => doc.toggleKey(o.id, d.path) }, icon("key", 13));
  const flags = list => h("div.flags", list);
  function flagRow(o, d) {
    const key = keyFor(o, d), f = flagField({ value: valueOf(o, d.path, doc.time), label: d.label, key, tip: `property.${o.type}.${d.path}`, ic: key ? null : FLAG_ICONS[d.path], onInput: v => { if (d.path.startsWith("track")) return actions.trackHow(doc.get(o.id), d.path, v); doc.set(o.id, d.path, v); doc.commit(d.label); } });
    if (d.hint) f.el.classList.add("own");
    bind(o, d, key, v => { f.value = v; }, f.el);
    if (o.type === "fx" && (d.path === "disco" || d.path === "festive")) { // (the snow has no place of its own, but the tree does)
      const b = apart(d.path), taken = () => d.path === "festive" && doc.project.objects.some(x => x.type === "set" && x.props.taken && x.props.what === "tree");
      f.el.lastChild.before(b);
      syncs.push(() => { b.hidden = taken() || !valueOf(doc.get(o.id) ?? o, d.path, doc.time); });
    }
    return f.el;
  }
  const apart = key => iconButton("move", "Turn into a movable stage piece", () => actions.takeFx(key));
  // A stage effect: its switch, with its strength and colour once it's on.
  function effectRow(o, [sw, level, tint]) {
    const f = flagRow(o, sw), parts = [], lk = keyFor(o, level), num = numField({ value: 1, min: level.min, max: level.max, step: level.step, slider: true, label: level.label, onInput: (v, final) => { doc.set(o.id, level.path, v); if (final) doc.commit(level.label); } });
    parts.push(lk, num.el);
    bind(o, { ...level, when: null }, lk, v => { num.value = v; });
    if (tint) { const ck = keyFor(o, tint), c = colorField({ value: valueOf(o, tint.path, doc.time), label: tint.label, auto: true, onInput: (v, final) => { doc.set(o.id, tint.path, v); if (final) doc.commit(tint.label); } }); parts.push(ck, c.el); bind(o, { ...tint, when: null }, ck, v => { c.value = v; }); }
    if (["tiles", "lasers", "eq"].includes(sw.path)) parts.push(apart(sw.path));
    const more = h("div.more", parts), el = h("div.effect", f, more);
    syncs.push(() => { const on = !!valueOf(doc.get(o.id) ?? o, sw.path, doc.time); more.hidden = !on; el.classList.toggle("on", on); });
    return el;
  }
  // A section's rows: switches side by side, everything else on a line of its own.
  function rowsOf(o, defs) {
    const out = [];
    defs = defs.filter(d => !d.own); // (what a thing keeps to itself)
    for (let i = 0; i < defs.length; i++) {
      const d = defs[i];
      if (d.fx === "switch") { const own = [d, defs[++i]]; if (defs[i + 1]?.fx === "color") own.push(defs[++i]); out.push(effectRow(o, own)); }
      else if (d.type === "bool") { const own = [flagRow(o, d)]; while (defs[i + 1]?.type === "bool" && !defs[i + 1].fx) own.push(flagRow(o, defs[++i])); out.push(flags(own)); }
      else out.push(propRow(o, d, defs[i + 1]?.beside ? defs[++i] : null));
    }
    return out;
  }
  // A camera's rotation: which way it points, and how far it's tipped over.
  function turnRow(o, d) {
    const id = o.id, state = () => engine.cameraState(doc.get(id), true), was = [0, 0, 0];
    let before = null; // its angles as this change began
    const read = () => { const c = doc.get(id), s = state(), follow = !!s.anchor, r = turnOf(follow ? s.position : valueOf(c, "position", doc.time), follow ? s.target : valueOf(c, "target", doc.time), was[1]); return [...r, valueOf(c, "roll", doc.time)]; };
    const fields = ["X", "Y", "Z"].map((axis, i) => {
      const f = numField({ value: 0, min: i ? -1080 : -89.9, max: i ? 1080 : 89.9, step: i === 2 ? 1 : 0.5, digits: 1, unit: "°", label: `${d.label} ${axis}`, onInput: (v, final) => {
        const c = doc.get(id), s = state(), now = read();
        before ??= [...now];
        if (i === 2) turnCamera(doc, c, s, null, v);
        else { now[i] = was[i] = v; const at = s.anchor ? s.position : valueOf(c, "position", doc.time), to = s.anchor ? s.target : valueOf(c, "target", doc.time); turnCamera(doc, c, s, aimAt(at, now, Math.max(0.3, Math.hypot(...to.map((n, j) => n - at[j])))), null); }
        if (final) { if (i < 2 && !s.anchor) sweep(doc, c, before, now); before = null; doc.commit(d.label); }
      } });
      f.el.dataset.axis = axis.toLowerCase();
      return f;
    });
    const paths = c => { const p = aimPath(state()); return c.tracks.roll?.length ? [p, "roll"] : [p]; };
    const key = h("button.keybtn", { type: "button", ariaLabel: `Keyframe ${d.label}`, onclick: () => doc.toggleKey(id, paths(doc.get(id))) }, icon("key", 13));
    syncs.push(() => {
      const c = doc.get(id);
      if (!c) return;
      const list = paths(c).flatMap(p => c.tracks[p] ?? []), here = list.some(k => Math.abs(k.t - doc.time) <= 0.5 / fps());
      key.className = `keybtn ${here ? "here" : list.length ? "has" : ""}`; key.title = here ? "Remove this keyframe" : list.length ? "Add a keyframe here" : "Add a keyframe";
      read().forEach((n, i) => { was[i] = n; if (!fields[i].el.classList.contains("dragging")) fields[i].value = n; });
    });
    return row(d.label, h("div.vec", fields.map(f => f.el)), { key, cls: "t-vec3", tip: `property.${o.type}.${d.path}` });
  }
  function propRow(o, d, beside = null) { // beside: a switch at the end of its line
    if (d.turn) return turnRow(o, d);
    if (d.of === "follow") return trackRow(o, d);
    const id = o.id, get = () => valueOf(doc.get(id) ?? o, d.path, doc.time);
    const put = (v, final) => { doc.set(id, d.path, v); if (final) doc.commit(d.label); };
    const key = keyFor(o, d);
    let ctl, set = () => {};
    if (d.type === "num") { const f = numField({ value: get(), min: d.min, max: d.max, step: d.step, unit: d.unit, slider: d.slider, label: d.label, onInput: put }); ctl = f.el; set = v => { f.value = v; }; }
    else if (d.type === "vec3") {
      const fields = ["X", "Y", "Z"].map((axis, i) => { const f = numField({ value: get()[i], min: d.min, max: d.max, step: d.step, unit: d.unit, label: `${d.label} ${axis}`, onInput: (v, final) => { const next = [...get()]; next[i] = v; put(next, final); } }); f.el.dataset.axis = axis.toLowerCase(); return f; });
      ctl = h("div.vec", fields.map(f => f.el)); set = v => fields.forEach((f, i) => { f.value = v[i]; });
    } else if (d.type === "color") { const f = colorField({ value: get(), label: d.label, auto: d.auto, onInput: put }); ctl = f.el; set = v => { f.value = v; }; }
    else if (d.type === "event") { ctl = h("button.btn.small", { type: "button", onclick: () => { doc.putKey(doc.get(id), d.path, doc.time, true, "hold"); doc.get(id).open = true; doc.touch(id); doc.commit(d.label); } }, "Add hit here"); }
    else if (d.options === "faces") { const b = h("button.pickbtn", { type: "button", title: d.label, onclick: e => faceMenu(e.currentTarget, d.path, get(), v => put(v, true)) }); ctl = b; set = v => { const src = faceImg(d.path, v); b.replaceChildren(src ? h("img", { src, alt: "" }) : "", h("span", v)); }; }
    else if (d.path === "followMode") { ctl = h("div.seg.grow", { role: "group", ariaLabel: d.label }, d.options.map(([v, label]) => h("button", { type: "button", onclick: () => actions.follow(doc.get(id), doc.valueNow(id, "follow"), v) }, label))); set = v => [...ctl.children].forEach((b, i) => b.setAttribute("aria-pressed", String(d.options[i][0] === v))); }
    else if (d.path === "followPart") { // (props and the jukebox have the one place to aim at)
      const f = selectField({ value: get(), options: PARTS, label: d.label, onInput: v => actions.trackPart(doc.get(id), v) });
      let was = null; ctl = f.el;
      set = v => { const to = doc.get(doc.valueNow(id, "follow"))?.type, list = to === "uma" ? PARTS : THING_PARTS; if (list !== was) { was = list; f.fill(list); f.el.value = ""; } f.value = to === "uma" || v === "feet" ? v : "body"; if (to === "prop" || to === "jukebox") el.hidden = true; };
    }
    else if (d.type === "enum") { const f = selectField({ value: get(), options: d.options, label: d.label, onInput: put }); ctl = f.el; set = v => { f.value = v; }; }
    else if (d.type === "text") { const f = textField({ value: get(), label: d.label, multiline: true, onInput: put }); ctl = f.el; set = v => { f.value = v; }; }
    else if (d.type === "ref") { const options = () => refOptions(d, o), f = selectField({ value: get(), options: options(), label: d.label, onInput: v => { if (d.of === "bone") return actions.attach(doc.get(id), v); put(v, true); } }); ctl = f.el; let was = ""; set = v => { const list = options(), k = JSON.stringify(list); if (k !== was) { was = k; f.fill(list); } f.value = v; if (document.activeElement !== f.el) f.el.value = v; }; }
    else if (d.type === "asset") ctl = assetButton(o, d, get, put, fn => { set = fn; });
    const el = row(d.short ?? d.label, ctl, { key, cls: `t-${d.type} ${d.fx ? `fx-${d.fx}` : ""}`, tip: `property.${o.type}.${d.path}` });
    if (beside) { const f = flagRow(o, beside); f.classList.add("beside"); el.lastChild.before(f); }
    bind(o, d, key, v => set(v), el);
    return el;
  }
  const refOptions = (d, o) => {
    const all = doc.project.objects, umas = all.filter(x => x.type === "uma" && x.id !== o.id).map(x => [x.id, x.name]), things = all.filter(x => ["prop", "video", "piece", "set"].includes(x.type) && x.id !== o.id).map(x => [x.id, x.name]);
    if (d.of === "sound") return [["", "Nothing"], ...all.filter(x => ["jukebox", "audio", "video", "layer"].includes(x.type)).map(x => [x.id, x.type === "jukebox" ? "The jukebox" : x.name])];
    if (d.of === "camera") return all.filter(x => x.type === "camera").map(x => [x.id, x.name]);
    if (d.of === "bone") return [["", "Nobody"], ...umas.flatMap(([id, n]) => [{ group: n, options: ATTACH_BONES.map(([b, l]) => [`${id}|${b}`, `${n}: ${l.toLowerCase()}`]) }])];
    return [["", d.of === "look" ? "Default" : "Nobody"], ...(d.of === "look" ? [["camera", "Live camera"]] : []), ...umas, ...things];
  };
  // What a camera tracks: a list with everyone's face and everything's picture, and Tether, to click it instead.
  function trackRow(o, d) {
    const id = o.id, key = keyFor(o, d), pick = h("button.pickbtn.track", { type: "button", ariaLabel: d.label, onclick: () => {
      const all = doc.project.objects.filter(x => TRACKABLE.includes(x.type)), now = doc.valueNow(id, "follow"), item = x => ({ label: x.name, face: lookOf(x), checked: x.id === now, run: () => actions.follow(doc.get(id), x.id) }), umas = all.filter(x => x.type === "uma"), rest = all.filter(x => x.type !== "uma");
      menu([{ label: "None", face: icon("close", 15), checked: !now, run: () => { if (now) actions.follow(doc.get(id), ""); } }, umas.length && "-", ...umas.map(item), rest.length && "-", ...rest.map(item)], { anchor: pick }).classList.add("pictures");
    } }), tether = h("button.btn.small.tether", { type: "button", data: { tip: "button.Tether" }, onclick: () => commands.tether(id) }, icon("link", 15), "Tether");
    let was = "";
    bind(o, d, key, v => {
      const x = doc.get(v), look = x ? `${v}|${x.name}|${lookKey(x)}` : "";
      if (look !== was || !pick.firstChild) { was = look; pick.replaceChildren(...x ? [h("span.menu-face", lookOf(x))] : [], h("span.grow", x?.name ?? "None"), icon("down", 13)); }
    });
    syncs.push(() => tether.setAttribute("aria-pressed", String(commands.tethering())));
    return h("div.row.track-row", { data: { tip: `property.${o.type}.${d.path}` } }, key, pick, tether);
  }
  const lookKey = x => x.type === "uma" ? valueOf(x, "model", doc.time) : x.type === "prop" ? `${valueOf(x, "model", doc.time)}${!!lists.prop}` : showsVideo(x) ? x.clips.map(c => !!engine.screens.poster(c.media)).join() : "";
  // Its picture: her face, the prop, what's on the screen, or else the icon of its row.
  function lookOf(x) {
    const p = x.type === "prop" && lists.prop?.byId.get(valueOf(x, "model", doc.time)), clip = showsVideo(x) && (x.clips.find(c => doc.time >= c.start && doc.time < endOf(c)) ?? x.clips[0]), src = p ? propThumb(p) : clip ? engine.screens.poster(clip.media) : null;
    return src ? h("img", { src, alt: "", class: p ? "whole" : "" }) : faceOf(x, 16);
  }
  const faceImg = (path, name) => { const k = path === "eyes" ? eyesKey(name) : path === "mouth" ? mouthKey(name) : faceKey(name); return k === null || k === undefined ? null : `thumbs/face-parts/${path === "eyes" ? "eyes" : path === "mouth" ? "mouth" : "face"}-${k}.webp`; };
  function faceMenu(anchor, path, current, pick) {
    const names = path === "expression" ? Object.keys(EXPRESSIONS) : ["Auto", ...(path === "eyes" ? faceKeys().eyes : faceKeys().mouths).values()];
    const el = menu([{ label: "Auto", run() {} }], { anchor });
    el.classList.add("faces");
    el.replaceChildren(...names.map(n => h("button.face", { type: "button", title: n, ariaLabel: n, "aria-pressed": String(n === current), onclick: () => { commands.closeMenus(); pick(n); } }, faceImg(path, n) ? h("img", { src: faceImg(path, n), alt: "", loading: "lazy" }) : h("b", "Auto"))));
    const r = anchor.getBoundingClientRect(), b = el.getBoundingClientRect();
    el.style.left = `${clamp(r.right - b.width, 4, innerWidth - b.width - 4)}px`; el.style.top = `${clamp(r.bottom + 3, 4, innerHeight - b.height - 4)}px`;
  }
  function assetButton(o, d, get, put, onSync) {
    const img = h("img", { alt: "" }), name = h("span"), b = h("button.asset", { type: "button", title: "Change", onclick: () => {
      if (d.asset === "uma") browser.open("umas", { change: o }); else if (d.asset === "prop") browser.open("props", { change: o }); else if (d.asset === "stage") browser.open("stages");
      else if (get()) menu([{ label: "Choose another picture", run: () => browser.pictureMenu(id => put(id, true)) }, { label: "Remove", danger: true, run: () => put("", true) }], { anchor: b }); else browser.pictureMenu(id => put(id, true));
      if (d.asset !== "image") commands.showLibrary();
    } }, img, name, icon("down", 13));
    onSync(v => { const [src, label] = assetLook(d.asset, v); img.hidden = !src; if (src && img.getAttribute("src") !== src) img.src = src; name.textContent = label; });
    return b;
  }
  function assetLook(kind, v) {
    if (kind === "uma") { const m = readModel(v); return m ? [thumb(m.tall ? "tall" : "outfits", m.outfit), `${nameOf(m.outfit)[1]}${m.tall ? " (tall)" : ""}`] : [null, "Choose an outfit"]; }
    if (kind === "prop") { const p = lists.prop?.byId.get(v); return [p ? propThumb(p) : null, p?.name ?? (lists.prop ? "Not on this device" : "…")]; }
    if (kind === "stage") { const s = lists.stage?.byId.get(v); return !v ? [null, "Plain backdrop"] : [s ? stageThumb(s) : null, s?.name ?? (lists.stage ? "Not on this device" : "…")]; }
    return [null, v ? doc.project.media[v]?.name ?? "Picture" : "Choose a picture"];
  }

  // --- Cards for a clip or keyframes ---
  function clipCard(c) {
    const o = doc.ownerOf(c);
    if (!o) return null; // it's just gone
    const id = c.id, live = () => o && doc.project.objects.flatMap(x => x.clips).find(x => x.id === id);
    const put = (k, v, final, label = "Edit clip") => { const x = live(); if (!x) return; x[k] = v; doc.touch(o.id); if (final) doc.commit(label, { merge: true }); };
    const time = (k, label, get, setTo) => { const f = h("input.text.time", { type: "text", ariaLabel: label, onfocus: () => setTimeout(() => f.select()), onkeydown: e => { e.stopPropagation(); if (e.key === "Enter") f.blur(); }, onchange: () => { const t = parseTime(f.value, fps()); if (t !== null) { setTo(t); doc.touch(o.id); doc.commit("Edit clip"); } sync(); } }), sync = () => { const x = live(); if (x && document.activeElement !== f) f.value = timecode(get(x), fps()); }; syncs.push(sync); return row(label, f, { tip: `clip.${k}` }); };
    const num = (k, label, { tip = `clip.${k}`, ...opts }) => { const f = numField({ value: c[k], step: 0.01, label, ...opts, onInput: (v, final) => put(k, v, final) }); syncs.push(() => { const x = live(); if (x) f.value = x[k]; }); return row(label, f.el, { tip }); };
    const flag = (k, label, ic) => { const f = flagField({ value: c[k], label, ic, tip: `clip.${k}`, onInput: v => { put(k, v, true); build(); } }); syncs.push(() => { const x = live(); if (x) f.value = x[k]; }); return f.el; };
    if (c.kind === "ragdoll") return fallCard(o, c, { time, num, live });
    if (c.kind === "hold") return holdCard(o, c, { put, time, num, flag, live });
    const video = c.kind === "video", S = lists.song, D = lists.dance?.byId.get(c.ref), E = lists.emote?.byId.get(c.ref);
    const [img, name, kind] = c.kind === "dance" ? [D && !D.user ? thumb("dances", c.ref) : null, D?.name ?? "Dance", "Dance"] : c.kind === "emote" ? [emoteThumb(c.ref), E?.name ?? "Emote", c.stride ? "Walk" : "Emote"] : c.kind === "pose" ? [null, c.name, `${c.keys.length} pose keyframe${c.keys.length === 1 ? "" : "s"}`] : video ? [commands.clipPicture(c), audio.titleOf(c), engine.screens.info(c.media)?.seconds === Infinity ? "Picture" : "Video"] : [c.song && S ? songThumb(S, c.song) : null, audio.titleOf(c), "Music"];
    const info = audio.info(c), rows = [
      time("start", "Starts", x => x.start, t => { live().start = clamp(t, 0, doc.project.settings.duration); }), time("end", "Ends", x => endOf(x), t => { const x = live(); x.duration = Math.max(0.05, t - x.start); }),
    ];
    if (video) { const still = kind === "Picture", heard = !!audio.info(c); rows.push(...!still ? [num("offset", "Start from", { min: 0, max: 36000, unit: " s" }), num("speed", "Speed", { min: 0.1, max: 8, unit: "×" }), heard && num("volume", "Volume", { min: 0, max: 2, slider: true })] : [], num("fadeIn", "Fade in", { min: 0, max: 30, unit: " s" }), num("fadeOut", "Fade out", { min: 0, max: 30, unit: " s" }), !still && flags([flag("loop", "Loop", "loop")])); }
    else if (c.kind === "sound") rows.push(num("volume", "Volume", { min: 0, max: 2, slider: true }), num("fadeIn", "Fade in", { min: 0, max: 30, unit: " s" }), num("fadeOut", "Fade out", { min: 0, max: 30, unit: " s" }), num("offset", "Start from", { min: 0, max: 3600, unit: " s" }), flags([flag("loop", "Loop", "loop")]), (info?.grid || c.media) && row("Tempo", [info?.grid && h("span.grow", `${Math.round(info.grid.bpm * 10) / 10} BPM`), c.media && h("button.btn.small", { type: "button", onclick: () => commands.tempo(c) }, "Set tempo")], { tip: "clip.tempo" }));
    else {
      if (c.kind !== "pose") {
        if (!c.stride && !(c.kind === "dance" && c.sync && audio.musicAt(c.start + 0.01)?.grid)) rows.push(num("speed", "Speed", { min: 0.05, max: 10, unit: "×" }));
        if (!c.stride) rows.push(num("offset", "Time offset", { min: -600, max: 600, unit: " s" }));
        rows.push(flags([c.kind === "dance" && flag("sync", "Sync to music", "music"), !c.stride && flag("loop", "Loop", "loop"), flag("mirror", "Mirror", "mirror"), c.kind === "emote" && flag("stride", "Keep feet planted", "walk"), c.kind === "emote" && flag("face", "Face path direction", "path"), c.face && flag("turnBack", "Turn back after", "reset")]));
      }
      rows.push(num("blendIn", "Blend in", { min: 0, max: 5, slider: true, unit: " s" }), num("blendOut", "Blend out", { min: 0, max: 5, slider: true, unit: " s" }));
      if (c.kind === "pose") rows.push(h("button.btn.primary.wide", { type: "button", onclick: () => { doc.setTime(clamp(doc.time, c.start, endOf(c) - 0.01)); posing.on = true; } }, icon("pose", 16), "Edit pose"));
      if (c.kind !== "pose" && !c.stride) rows.push(h("button.btn.wide", { type: "button", onclick: () => turnIntoPoses({ doc, engine, audio, commands }, o.id, c.id) }, icon("key", 15), "Turn into poses"));
      if (c.stride) rows.push(h("button.btn.wide", { type: "button", onclick: () => { doc.setTime(c.start); doc.select({ ids: [o.id] }); commands.run("walk"); } }, icon("path", 16), "Redraw walk path"));
    }
    return h("div.card", h("header", img ? h("img", { src: img, alt: "" }) : h("span.card-ico", icon(c.kind === "pose" ? "pose" : video ? "video" : c.kind === "sound" ? "music" : "dance", 19)), h("div", h("b", name), h("small", kind)), c.kind !== "pose" && h("button.btn.small", { type: "button", onclick: () => commands.replaceClip(c) }, "Change")), rows);
  }
  // Limp for as long as it lasts.
  function fallCard(o, c, { time, num, live }) {
    return h("div.card", h("header", h("span.card-ico", icon("ragdoll", 19)), h("div", h("b", "Ragdoll"), h("small", "Limp until the clip ends")), iconButton("trash", "Remove this ragdoll clip", () => actions.remove(), { data: { tip: "button.Remove this ragdoll clip" } })),
      time("start", "Starts", x => x.start, t => { live().start = clamp(t, 0, doc.project.settings.duration); }), time("end", "Ends", x => endOf(x), t => { const x = live(); x.duration = Math.max(0.05, t - x.start); }),
      num("push", "Push", { min: 0, max: 9, step: 0.1, slider: true, unit: " m/s" }), num("turn", "Direction", { min: -180, max: 180, step: 1, slider: true, unit: "°" }), num("lift", "Upward push", { min: 0, max: 9, step: 0.1, slider: true, unit: " m/s" }),
      num("blendOut", "Get up time", { tip: "clip.getUp", min: 0, max: 5, slider: true, unit: " s" }),
      h("button.btn.wide", { type: "button", data: { tip: "button.Get up where she lands" }, onclick: () => { const x = live(); if (x) actions.standWhereLanded(x); } }, "Get up where she lands"));
  }
  // A hand or foot that's held somewhere.
  function holdCard(o, c, { put, time, num, flag, live }) {
    const foot = isFoot(c.limb), name = limbName(c.limb), H = engine.holds, tall = engine.things.get(o.id)?.entry?.tall, gone = c.to && !doc.get(c.to), held = () => H.worldOf(doc.get(o.id), live());
    const options = () => { const to = live()?.to ?? c.to; return [["", foot ? "Floor or fixed spot" : "Fixed spot"], ...doc.project.objects.filter(p => p.type === "prop" && (p.id === to || !H.sameHand(doc.get(o.id), c.limb, p.id))).map(p => [p.id, p.name]), ...(gone ? [[to, "Missing prop"]] : [])]; };
    let offered = JSON.stringify(options());
    const to = selectField({ value: c.to, options: options(), label: "Held to", onInput: v => { if (v && H.sameHand(doc.get(o.id), c.limb, v)) { to.el.value = live().to; return void commands.say(`That ${foot ? "foot" : "hand"} is carrying that prop.`); } const was = held() ?? H.spotOf(o, c.limb), next = H.kept(o, c.limb, v, v ? H.onto(o, c.limb, v, was) : was); if (!next) return void commands.say("That prop is still loading."); Object.assign(live(), next); doc.touch(o.id); doc.commit("Hold to something else"); build(); } });
    // What it's carrying itself, now or later on, isn't something to hold.
    syncs.push(() => { const now = JSON.stringify(options()); if (now === offered || document.activeElement === to.el) return; offered = now; to.fill(options()); to.el.value = live()?.to ?? ""; });
    const place = (label, get) => () => { const x = live(), spot = get(x), next = spot && H.kept(o, c.limb, x.to, spot); if (!next) return; Object.assign(x, next); doc.touch(o.id); doc.commit(label); };
    // Where she'd have it if it weren't held.
    const free = () => engine.unheld(o, () => H.spotOf(o, c.limb)), here = () => doc.time > c.start + 0.02 && doc.time < endOf(live() ?? c) - 0.02;
    const letGo = h("button.btn", { type: "button", data: { tip: "button.Let go here" }, onclick: () => { const x = live(); x.duration = round(doc.time - x.start); doc.touch(o.id); doc.commit("Let go"); sync(); } }, "Let go here");
    const onward = h("button.btn", { type: "button", data: { tip: "button.New place from here" }, onclick: () => { const next = doc.splitClip(doc.get(o.id), live(), doc.time); if (!next) return; doc.touch(o.id); doc.commit("New place"); doc.select({ ids: [o.id], clips: [next] }); } }, "New place from here");
    syncs.push(() => { letGo.disabled = onward.disabled = !here(); });
    return h("div.card", h("header", h("span.card-ico", icon(foot ? "foot" : "hand", 19)), h("div", h("b", name), h("small", "Held in place")), iconButton("trash", "Remove this hold", () => actions.remove())),
      time("start", "Starts", x => x.start, t => { live().start = clamp(t, 0, doc.project.settings.duration); }), time("end", "Ends", x => endOf(x), t => { const x = live(); x.duration = Math.max(0.05, t - x.start); }),
      row("Held to", to.el, { tip: "clip.to" }),
      !foot && row("Fingers", selectField({ value: c.shape, options: [["", "Keep current"], ...HAND_SHAPES.filter(s => tall || !s.tall).map(s => [s.id, s.label])], label: "Fingers", onInput: v => { put("shape", v, true); } }).el, { tip: "clip.shape" }),
      flags([flag("follow", "Move whole body", "body")]),
      num("blendIn", "Blend in", { min: 0, max: 5, slider: true, unit: " s" }), num("blendOut", "Blend out", { min: 0, max: 5, slider: true, unit: " s" }),
      !gone && h("div.btns.even", c.to ? h("button.btn", { type: "button", data: { tip: "button.Snap to prop" }, onclick: place("Snap to prop", x => H.onto(o, c.limb, x.to, held() ?? free(x))) }, "Snap to prop") : foot && h("button.btn", { type: "button", data: { tip: "button.Flat on the floor" }, onclick: place("Set down flat", () => H.flat(o, c.limb, held())) }, "Flat on the floor"),
        h("button.btn", { type: "button", data: { tip: "button.Use current spot" }, onclick: place("Use current spot", free) }, "Use current spot")), h("div.btns.even", letGo, onward));
  }
  // The shape of a change between two keys, with handles to drag.
  function curve(e, onChange) {
    const W = 200, H = 120, P = 18, NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
    const presets = { linear: [0, 0, 1, 1], ease: [0.65, 0, 0.35, 1], in: [0.5, 0, 0.9, 0.4], out: [0.1, 0.6, 0.5, 1], smooth: [0.4, 0, 0.6, 1], back: [0.3, 1.5, 0.6, 1] };
    let pts = Array.isArray(e) ? [...e] : null;
    const X = x => P + x * (W - 2 * P), Y = y => H - P - y * (H - 2 * P) * 0.8 - 6;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const el = h("div.curve", svg);
    const make = (tag, attrs) => { const x = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, v); return x; };
    function paint() {
      const now = pts ?? e, path = Array.from({ length: 61 }, (_, i) => `${i ? "L" : "M"}${X(i / 60).toFixed(1)} ${Y(ease(now, i / 60)).toFixed(1)}`).join("");
      const c = pts ?? presets[e] ?? null;
      svg.replaceChildren(make("path", { d: `M${X(0)} ${Y(0)}H${X(1)}M${X(0)} ${Y(1)}H${X(1)}`, class: "grid" }), make("path", { d: path, class: "line" }));
      if (c) [[c[0], c[1], 0, 0], [c[2], c[3], 1, 1]].forEach(([x, y, ax, ay], i) => { const dot = make("circle", { cx: X(x), cy: Y(y), r: 5.5, class: "dot" }); dot.dataset.i = i; svg.append(make("path", { d: `M${X(ax)} ${Y(ay)}L${X(x)} ${Y(y)}`, class: "arm" }), dot); });
    }
    svg.addEventListener("pointerdown", ev => {
      const i = ev.target.dataset?.i;
      if (i === undefined) return;
      pts ??= [...(presets[e] ?? presets.ease)];
      svg.setPointerCapture(ev.pointerId);
      const move = m => { const r = svg.getBoundingClientRect(), x = ((m.clientX - r.left) / r.width * W - P) / (W - 2 * P), y = (H - P - 6 - (m.clientY - r.top) / r.height * H) / ((H - 2 * P) * 0.8); pts[i * 2] = round(clamp(x, 0, 1), 100); pts[i * 2 + 1] = round(clamp(y, -0.6, 1.8), 100); paint(); onChange([...pts], false); };
      svg.addEventListener("pointermove", move);
      svg.addEventListener("pointerup", () => { svg.removeEventListener("pointermove", move); onChange([...pts], true); }, { once: true });
    });
    paint();
    return el;
  }
  const SHORT = { smooth: "Flowing", ease: "Ease", linear: "Steady", in: "Ease in", out: "Ease out", hold: "Hold", back: "Overshoot", bounce: "Bounce", elastic: "Spring" };
  function keyCard(keys) {
    const same = keys.every(k => JSON.stringify(k.e) === JSON.stringify(keys[0].e)) ? keys[0].e : null, k = keys[0], at = k._at, one = keys.length === 1;
    const def = at && defMap[doc.get(at[0])?.type]?.[at[1]], steps = keys.every(x => { const d = x._at && defMap[doc.get(x._at[0])?.type]?.[x._at[1]]; return d && isStep(d) && !x.bones; });
    const pick = h("div.eases", EASES.map(([id, label]) => h("button", { type: "button", data: { tip: `easing.${id}`, name: label }, ariaLabel: label, "aria-pressed": String(same === id), onclick: () => { for (const x of doc.sel.keys) x.e = id; doc.touch(null); doc.commit("Change easing"); } }, curveIcon(x => ease(id, x)), h("span", SHORT[id]))), h("button", { type: "button", title: "Open the curve editor", onclick: () => { if (!commands.C.curves.checked()) commands.run("curves"); } }, icon("curve", 18), h("span", "Curves")));
    return h("div.card", h("header", h("span.card-ico", icon("keyOn", 16)), h("div", h("b", one ? (k.bones ? "Pose keyframe" : def?.label ?? "Keyframe") : `${keys.length} keyframes`), one && h("small", k.bones ? `${Object.keys(k.bones).length} joint${Object.keys(k.bones).length === 1 ? "" : "s"}` : `At ${timecode(k.t, fps())}`))),
      steps ? null : [pick, same !== null && same !== "hold" && curve(same, (e, final) => { for (const x of doc.sel.keys) x.e = e; doc.touch(null); if (final) doc.commit("Shape easing"); })]);
  }

  const posePanel = createPosePanel({ doc, posing, commands, lists, faceOf });
  // Her face (or what the row is) in a ring of its colour.
  function faceOf(o, size = 18) {
    const m = o.type === "uma" && readModel(valueOf(o, "model", doc.time));
    return m ? h("img", { src: thumb("faces", m.outfit.split(" ")[0]), alt: "", onerror: e => e.target.replaceWith(icon("uma", size)) }) : icon(TYPES[o.type].icon, size);
  }

  // --- What the panel shows ---
  function build() {
    const p = doc.project;
    if (!p) return;
    syncs = [];
    const { ids, clips, keys } = doc.sel, list = [...ids].map(doc.get).filter(Boolean), o = list.at(-1), parts = [];
    if (posing.on && doc.activeUma) { // nothing else to look at meanwhile
      const top = body.scrollTop, was = shownFor;
      body.replaceChildren(posePanel(doc.activeUma, syncs), ...[...keys].some(k => k.bones) ? [keyCard([...keys].filter(k => k.bones))] : []);
      body.scrollTop = was.startsWith("pose") ? top : 0;
      shownFor = "pose";
      return sync();
    }
    if (keys.size) parts.push(keyCard([...keys]));
    else if (clips.size === 1) { const c = [...clips][0], card = clipCard(c); if (card) { parts.push(card); syncs.push(() => { card.inert = !!doc.ownerOf(c)?.locked; }); } }
    else if (clips.size) parts.push(h("div.card", h("header", h("span.card-ico", icon("copy", 16)), h("div", h("b", `${clips.size} clips`), h("small", "Drag one to move them all")))));
    if (list.length > 1) parts.push(h("p.note", `Showing ${o.name} (${list.length} selected).`));
    if (o) {
      const T = TYPES[o.type], name = h("input.objname", { type: "text", value: o.name, maxLength: 60, ariaLabel: "Name", disabled: T.single, onkeydown: e => { e.stopPropagation(); if (e.key === "Enter") name.blur(); }, onchange: () => { const x = doc.get(o.id); x.name = name.value.trim() || T.label; doc.touch(o.id); doc.commit("Rename"); } });
      syncs.push(() => { if (document.activeElement !== name) name.value = doc.get(o.id)?.name ?? ""; });
      parts.push(h("div.objhead", h("button.plate", { type: "button", title: "Colour", ariaLabel: "Colour", style: { "--plate": lineOf(o.plate) }, onclick: e => menu(PLATES.map((c, i) => ({ label: c.name, swatch: c.bg, checked: undefined, run: () => { const x = doc.get(o.id); x.plate = i; doc.touch(o.id); doc.commit("Colour"); } })), { anchor: e.currentTarget }) }, faceOf(o)), name, iconButton("more", "More", e => menu(commands.objectMenu(doc.get(o.id)), { anchor: e.currentTarget }))));
      const lib = id => () => { browser.open(id); commands.showLibrary(); };
      if (o.type === "uma") parts.push(h("div.tools", toolButton("dance", "Dance", lib("dances")), toolButton("emote", "Emote", lib("emotes")), toolButton("pose", "Pose", () => commands.run("pose")), toolButton("walk", "Walk", () => commands.run("walk")), toolButton("ragdoll", "Ragdoll", () => commands.run("ragdoll"), { data: { tip: "command.ragdoll" } })));
      if (o.type === "camera") parts.push(h("div.tools", toolButton("film", "Cut to it", () => actions.cutTo(o.id)), toolButton("eye", "Look through", () => commands.lookThrough(o.id)), toolButton("move", "Moves", e => commands.movesMenu(doc.get(o.id), e.currentTarget)), toolButton("people", "Fit all umas", () => actions.fitEveryone(doc.get(o.id)))));
      if (o.type === "video") parts.push(h("div.tools", toolButton("video", "Add video", () => commands.pickVideo({ o: doc.get(o.id) })), toolButton("image", "Add picture", () => commands.pickVideo({ o: doc.get(o.id), picture: true }))));
      if (o.type === "layer") parts.push(h("div.tools", toolButton("video", "Add video", () => commands.pickVideo({ o: doc.get(o.id) }))));
      if (o.type === "piece") {
        const less = toolButton("minus", "Fewer", () => { const x = doc.get(o.id); actions.reachOf(x, Math.max(0, (x.props.reach ?? 1) - 1)); }), more = toolButton("plus", "More", () => { const x = doc.get(o.id); actions.reachOf(x, Math.min(6, (x.props.reach ?? 1) + 1)); });
        syncs.push(() => { const x = doc.get(o.id), r = x?.props.reach ?? 1, on = !!x && engine.stage === x.props.stage; less.disabled = !on || r <= 0; more.disabled = !on || r >= 6; });
        parts.push(h("div.tools", less, more, toolButton("copy", "Duplicate", () => { doc.select({ ids: [o.id] }); actions.duplicate(); }), !o.props.copy && toolButton("reset", "Put back", () => actions.putBack(doc.get(o.id)))));
      }
      if (o.type === "jukebox" || o.type === "audio") parts.push(h("div.tools", toolButton("music", "Add music", lib("music"))));
      if (o.type === "scene") parts.push(h("div.tools", toolButton("stage", "Stages", lib("stages")), toolButton("chair", "Move scenery", () => commands.run("scenery")), toolButton("light", "Add a light", e => menu(["add-spot", "add-point", "add-sun"].map(id => commands.item(id)), { anchor: e.currentTarget }))));
      T.groups.forEach(([title, defs], i) => { parts.push(section(`${o.type}:${title}`, title, title === "Track target" ? [...rowsOf(o, defs), trackButtons(o)] : rowsOf(o, defs))); if (o.type === "uma" && i === 1) parts.push(section("uma:hold", "Hold still", holdTiles(o))); });
    }
    if (!o && !clips.size && !keys.size) parts.push(sceneCard(p), projectCard(p));
    const top = body.scrollTop;
    body.replaceChildren(...parts);
    body.scrollTop = shownFor === stamp() ? top : 0;
    shownFor = stamp();
    sync();
  }
  function trackButtons(o) {
    const id = o.id, centre = h("button.btn.small", { type: "button", data: { tip: "button.Centre target" }, onclick: () => { doc.set(id, "aimOffset", [0, 0, 0]); doc.commit("Centre target"); } }, "Centre target"), el = h("div.btns.even", centre, h("button.btn.small", { type: "button", data: { tip: "button.Stop tracking" }, onclick: () => actions.follow(doc.get(id), "") }, "Stop tracking"));
    syncs.push(() => { const x = doc.get(id); el.hidden = !x || !valueOf(x, "follow", doc.time); centre.disabled = !x || valueOf(x, "aimOffset", doc.time).every(n => Math.abs(n) < 1e-3); });
    return el;
  }
  function holdTiles(o) {
    const on = limb => engine.holds.holding(doc.get(o.id), limb), tiles = LIMBS.map(([limb, label]) => toolButton(isFoot(limb) ? "foot" : "hand", label, () => commands.hold(limb, doc.get(o.id)), { "aria-pressed": String(!!on(limb)), data: { tip: `command.hold-${limb}` } }));
    tiles.forEach((b, i) => { b.classList.toggle("flip", LIMBS[i][0].endsWith("R")); syncs.push(() => b.setAttribute("aria-pressed", String(!!on(LIMBS[i][0])))); });
    return h("div.tools", tiles);
  }
  // Nothing selected: the scene that's open, how it's used in the video, and the project.
  function sceneCard(p) {
    const s = doc.scene, f = doc.shot, first = p.film[0] === f, edit = (label, run) => { run(); doc.film(); doc.commit(label, { merge: true }); };
    const name = h("input.objname", { type: "text", value: s.name, maxLength: 60, ariaLabel: "Scene name", onkeydown: e => { e.stopPropagation(); if (e.key === "Enter") name.blur(); }, onchange: () => edit("Rename scene", () => { s.name = name.value.trim() || s.name; }) });
    const time = (label, get, set) => { const el = h("input.text.time", { type: "text", value: timecode(get(), fps()), ariaLabel: label, onfocus: () => setTimeout(() => el.select()), onkeydown: e => { e.stopPropagation(); if (e.key === "Enter") el.blur(); }, onchange: () => { const t = parseTime(el.value, fps()); if (t !== null) set(t); el.value = timecode(get(), fps()); } }); syncs.push(() => { if (document.activeElement !== el) el.value = timecode(get(), fps()); }); return row(label, el); };
    const join = selectField({ value: f?.join ?? "cut", options: JOINS, label: "Transition", onInput: v => { edit("Change transition", () => { f.join = v; }); full(); } }), secs = numField({ value: f?.joinTime ?? 0.5, min: 0.1, max: 5, step: 0.05, unit: " s", label: "Transition duration", onInput: (v, final) => { f.joinTime = v; doc.film(); if (final) doc.commit("Change transition"); } });
    return h("div.card", h("header", h("span.card-ico", icon("scenes", 19)), name),
      time("Length", () => s.duration, t => commands.sceneLength(t)),
      p.film.length > 1 && f && [time("Starts at", () => shotSpan(p, f)[0], t => edit("Trim scene", () => { f.from = t > 0.01 ? Math.min(t, shotSpan(p, f)[1] - 0.05) : null; })), time("Ends at", () => shotSpan(p, f)[1], t => edit("Trim scene", () => { f.to = t < s.duration - 0.01 ? Math.max(t, shotSpan(p, f)[0] + 0.05) : null; })),
        !first && row("Transition", [h("span.ico-tile", icon(JOIN_ICON[f.join], 15)), join.el]), !first && f.join !== "cut" && row("Duration", secs.el)]);
  }
  function projectCard(p) {
    const s = p.settings;
    return h("div.card", h("header", h("span.card-ico", icon("film", 19)), h("div", h("b", p.name), h("small", `${s.width} × ${s.height}, ${s.fps} fps`)), h("button.btn.small", { type: "button", onclick: () => commands.run("project-settings") }, "Change")));
  }
  const stamp = () => `${[...doc.sel.ids].join()}|${[...doc.sel.clips].map(c => c.id).join()}|${doc.sel.keys.size}|${posing.on}|${posing.bone}`;
  function sync() { for (const f of syncs) f(); }
  const full = perFrame(() => { if (!body.contains(document.activeElement) || !document.activeElement.matches("input.objname")) { build(); if (doc.project) { structure = shape(); poseKey = poseAt(); } } }), light = perFrame(() => sync());
  doc.on("select", full);
  doc.on("open", full);
  doc.on("scene", full);
  doc.on("pose", full);
  let structure = "", poseKey = null;
  const poseAt = () => !posing.on ? null : posing.keyNow() ? doc.time : !!posing.clipNow(); // which pose key the panel's about
  const shape = () => stamp() + ([...doc.sel.clips].map(c => `${c.kind}${c.ref}${c.song}${c.keys?.length}${c.to}${c.shape}`).join()) + [...doc.sel.keys].map(k => JSON.stringify(k.e)).join() + `${posing.on && !!posing.keyNow()}` + doc.project.name + JSON.stringify(doc.project.settings) + doc.project.scene + doc.shot?.join + doc.scene.name;
  doc.on("change", () => {
    // Values are filled in place; the panel's only rebuilt when there's something else to show.
    const s = shape();
    if (s !== structure && !body.contains(document.activeElement?.closest?.(".num.dragging, .curve"))) { const dragging = body.querySelector(".num.dragging"); if (!dragging) { structure = s; return full(); } }
    light();
  });
  doc.on("commit", light); doc.on("tool", light);
  doc.on("time", () => { if (poseAt() !== poseKey) return full(); light(); });
  return { build: full, sync: light, assetLook, songTitle };
}
