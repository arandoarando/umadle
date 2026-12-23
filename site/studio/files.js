// The open project as a file: saving in the browser and to disk, autosave, earlier versions and the
// project's own settings.
import { pickFile } from "../user-files.js?v=683c8222";
import { cleanProject, endOf, mediaUsed, showsVideo } from "./model.js?v=28ee42dd";
import { syncMotions } from "./library.js?v=04d8ef28";
import { FILE_EXT, fromFile, media, projects, setSetting, settings, toFile } from "./store.js?v=e3dfaa0a";
import { ago, bytes, clamp, dialog, download, flagField, h, lostFiles, numField, promptBox, round, timecode, toast, uid } from "./util.js?v=aacc31de";
import { widenCameras } from "./framing.js?v=742807f8";
import { SHAPES } from "./templates.js?v=4363c234";

export function createFiles(S) {
  const { doc } = S;
  let lastSave = 0, savedAt = 0, saving = null, failed = false, stored = false; // stored: it's among the saved projects, whichever of its versions is open

  // --- Opening ---
  // Anything that replaces the open project asks about unsaved work first.
  async function leave(then) {
    if (S.isOpen && doc.dirty) {
      const d = dialog({ title: `Save ${doc.project.name}?`, cls: "small", body: h("p", "You have unsaved changes."), actions: [{ label: "Cancel" }, { label: "Don't save" }, { label: "Save", primary: true }] }), r = await d.result;
      if (r === "Save") { if (!await save({ quiet: true })) return; } else if (r === "Don't save") { (stored ? projects.forget(doc.project.id) : projects.remove(doc.project.id)).catch(() => {}); doc.saved(); } else return; // (never saved: `keep` may have put it with the others)
    }
    return then();
  }
  function open(project, { saved = true, known = saved, note = "" } = {}) {
    S.player.pause();
    S.posing.on = false;
    doc.open(project);
    S.isOpen = true;
    savedAt = saved ? project.modified : 0;
    stored = known;
    lastSave = Date.now();
    failed = false;
    S.home.hide();
    sessionStorage.setItem("studio-open", project.id);
    if (project.scenes.length > 1 && !settings.showScenes) setSetting("showScenes", true);
    S.engine.tidy({ all: true });
    S.viewport.setLayout("single");
    if (note) toast(note);
    status();
  }
  async function openStored(id) {
    const project = await projects.load(id), kept = await projects.kept(id).catch(() => null);
    if (kept && kept.at > project.modified) {
      const d = dialog({ title: "Pick up where you left off?", cls: "small", body: h("p", `${project.name} has unsaved changes from ${ago(kept.at)}.`), actions: [{ label: "Open saved version" }, { label: "Restore changes", primary: true }] });
      const r = await d.result;
      if (!r) return void sessionStorage.removeItem("studio-open"); // closed without choosing: both are still there
      if (r === "Restore changes") { open(cleanProject(JSON.parse(kept.data)), { saved: false, known: true }); doc.touch([]); return; }
      projects.forget(id).catch(() => {});
    }
    open(project);
  }
  async function fromDisk(file) {
    const wait = toast(`Opening ${file.name}…`, { ms: 0 });
    let project;
    try { project = await fromFile(file, { lost: lostFiles }); await syncMotions(mediaUsed(project)); } catch (e) { toast(e.message, { tone: "bad", ms: 7000 }); return; } finally { wait.close(); }
    const known = await projects.has(project.id).catch(() => null);
    if (known) {
      const newer = project.modified > known.modified + 1000, same = Math.abs(project.modified - known.modified) <= 1000;
      if (!same) {
        const d = dialog({ title: "You already have this project", cls: "small", body: h("p", `${known.name} is already saved here (edited ${ago(known.modified)}). This file is ${newer ? "newer" : "older"} (${ago(project.modified)}).`), actions: [{ label: "Cancel" }, { label: "Keep both" }, { label: "Use the file", primary: true }] }), r = await d.result;
        if (r === "Keep both") Object.assign(project, { id: uid("p") + uid(), name: `${project.name} copy` }); else if (r !== "Use the file") return;
      }
    }
    open(project, { saved: false, known: !!known && known.id === project.id });
    await save({ quiet: true });
    missing();
  }
  // A scene sent over from Free mode (from-free.js), as a new project. false: there was none to open.
  async function fromFreeMode() {
    history.replaceState(history.state, "", location.pathname + location.search); // a reload carries on with the project instead
    const wait = toast("Opening your scene…", { ms: 0 });
    try {
      const made = await (await import("./from-free.js?v=294d9927")).fromFree();
      if (!made) return false;
      return await leave(() => { open(made.project, { saved: false }); doc.touch([]); if (made.first) doc.select({ ids: [made.first] }); S.viewport.setView("live"); return true; }) ?? false;
    } catch (e) { console.error(e); toast("Couldn't open the scene from Free mode. Go back and try again.", { tone: "bad", ms: 7000 }); return false; } finally { wait.close(); }
  }
  async function pick() { const file = await pickFile(`${FILE_EXT},.json,application/gzip`); if (file) await fromDisk(file); }
  // Imported dances, props and stages stay on the device they were imported on: say which a project's short of.
  async function missing() {
    const kept = new Set((await Promise.all(["video", "image"].map(k => media.list(k).catch(() => [])))).flat().map(r => r.id));
    const { D, P, S: St } = S.engine.catalog, lost = new Set();
    for (const o of doc.project.scenes.flatMap(s => s.objects)) {
      for (const c of o.clips) if (c.kind === "dance" && c.ref && !D.byId.has(c.ref)) lost.add("a dance");
      const has = (list, path, what) => { for (const v of [o.props[path], ...(o.tracks[path] ?? []).map(k => k.v)]) if (v && !list.byId.has(v)) lost.add(what); };
      if (o.type === "prop") has(P, "model", "a prop");
      if (o.type === "scene") has(St, "stage", "a stage");
      if (showsVideo(o)) for (const c of o.clips) if (c.media && !kept.has(c.media)) lost.add(doc.project.media[c.media]?.name ?? "a video");
    }
    if (lost.size) toast(`This project uses ${[...lost].join(" and ")} not on this device. Import it here to show it.`, { ms: 9000 });
  }

  // --- Saving ---
  // The project's picture, for its card: only once everything in it's there, or it'd show the project before it.
  function picture() {
    if (S.player.playing || S.engine.loading || S.engine.fading || S.engine.shows !== doc.project) return null;
    const p = S.exporter.thumbnail();
    S.viewport.render();
    return p;
  }
  function later(id, tries = 40) {
    setTimeout(() => { if (doc.project?.id !== id) return; const p = picture(); if (p) projects.picture(id, p).catch(() => {}); else if (tries) later(id, tries - 1); }, 500);
  }
  function save({ why = "save", quiet = false } = {}) {
    if (saving) return saving.then(() => doc.dirty ? save({ why, quiet }) : true);
    const at = doc.rev;
    return saving = (async () => {
      status("Saving…");
      try {
        doc.project.modified = Date.now();
        const thumb = picture();
        if (!thumb) later(doc.project.id);
        await projects.save(doc.project, { thumb, why });
        doc.saved(at);
        savedAt = lastSave = Date.now();
        stored = true;
        failed = false;
        if (why === "save" && !quiet) toast(settings.tips && !localStorage.getItem("uma-studio-file-tip") ? "Saved in your browser. Save to a file to back it up or move it elsewhere." : "Saved.", { ms: 2600, action: settings.tips && !localStorage.getItem("uma-studio-file-tip") ? { label: "Save to a file", run: () => toDisk() } : null });
        try { localStorage.setItem("uma-studio-file-tip", "1"); } catch {}
        return true;
      } catch (e) {
        console.error(e);
        failed = true;
        lastSave = Date.now(); // the next autosave waits its turn
        toast(e.message, { tone: "bad", ms: 9000, action: { label: "Save to a file", run: () => toDisk() } });
        return false;
      } finally { saving = null; status(); }
    })();
  }
  async function toDisk() {
    const wait = toast("Saving project file…", { ms: 0 });
    try { const blob = await toFile(doc.project); download(blob, `${doc.project.name}${FILE_EXT}`); toast(blob.left?.length ? `Saved ${doc.project.name}${FILE_EXT} without ${blob.left.join(", ")}, which ${blob.left.length > 1 ? "are" : "is"} too big. Keep ${blob.left.length > 1 ? "those files" : "that file"} with it.` : `Saved ${doc.project.name}${FILE_EXT} (${bytes(blob.size)}).`, { tone: blob.left?.length ? "" : "good", ms: blob.left?.length ? 9000 : undefined }); }
    catch (e) { console.error(e); toast(`Couldn't save file: ${e.message}`, { tone: "bad" }); }
    finally { wait.close(); }
  }
  async function copy() {
    const name = await promptBox({ title: "Save as a copy", label: "Name", value: `${doc.project.name} copy`, ok: "Save copy" });
    if (!name) return;
    if (doc.dirty && !await save({ quiet: true })) return;
    const project = cleanProject(JSON.parse(JSON.stringify(doc.project)));
    Object.assign(project, { id: uid("p") + uid(), name, created: Date.now(), modified: Date.now() });
    open(project, { saved: false });
    await save({ quiet: true });
    toast(`Switched to ${name}.`);
  }
  async function rename() {
    const name = await promptBox({ title: "Rename project", label: "Name", value: doc.project.name, ok: "Rename" });
    if (name) { doc.project.name = name; doc.touch([]); doc.commit("Rename project"); }
  }
  async function versions(id = doc.project.id, name = doc.project.name) {
    const list = await projects.versions(id), box = h("div.versions");
    const d = dialog({ title: "Earlier versions", body: [h("p.note", `Keeps the last ${8} saves of ${name}.`), box], actions: [{ label: "Close" }] });
    box.append(...list.length ? list.map(v => h("div", h("span", h("b", ago(v.at)), ` ${v.why === "autosave" ? "autosave" : v.why === "recovery" ? "unsaved work" : "saved"}, ${new Date(v.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`), h("button.btn.small", { type: "button", onclick: () => { d.close(); leave(() => { open(cleanProject(JSON.parse(v.data)), { saved: false, known: true, note: `Restored version from ${ago(v.at)}. Save to keep it.` }); doc.touch([]); }); } }, "Open"))) : [h("p.empty", "No saved versions yet.")]);
  }

  // --- Project settings ---
  function projectSettings() {
    const P = doc.project, s = P.settings, name = h("input.text", { type: "text", value: P.name, maxLength: 80, ariaLabel: "Name", onkeydown: e => e.stopPropagation() });
    const F = (value, min, max, step, label, unit = "") => numField({ value, min, max, step, label, unit }), w = F(s.width, 64, 7680, 2, "Width"), hh = F(s.height, 64, 7680, 2, "Height"), fps = F(s.fps, 1, 240, 1, "Frame rate"), len = F(s.duration, 0.5, 3600, 0.1, "Length", " s"), many = P.scenes.length > 1;
    const row = (label, ...els) => h("div.row", h("span.row-label", label), h("div.row-ctl", els)), last = Math.max(0, ...P.objects.flatMap(o => [...o.clips.map(c => c.duration > 3599 ? 0 : endOf(c)), ...Object.values(o.tracks).flatMap(t => t.map(k => k.t))]));
    const was = s.width / s.height, keep = flagField({ value: true, label: "Keep everyone in shot", ic: "people", onInput: v => { fit = v; } }), keepRow = h("div.flags", { hidden: true }, keep.el), narrow = () => { keepRow.hidden = !(w.value / hh.value < was - 0.005); };
    let fit = true;
    const shapes = shapePicker(`${s.width}x${s.height}`, (a, b) => { w.value = a; hh.value = b; narrow(); });
    for (const f of [w, hh]) f.el.addEventListener("focusout", narrow);
    dialog({ title: "Project settings", body: [row("Name", name), shapes, row("Size", w.el, "×", hh.el), keepRow, row("Frame rate", fps.el), row(many ? "Scene length" : "Length", len.el), last > 0.5 && h("button.btn.small", { type: "button", style: { justifySelf: "start" }, onclick: () => { len.value = round(last, 1000); } }, `Fit to content (${timecode(last, s.fps)})`)],
      actions: [{ label: "Cancel" }, { label: "Save", primary: true, run: () => {
        P.name = name.value.trim() || P.name;
        Object.assign(s, { width: Math.round(w.value / 2) * 2, height: Math.round(hh.value / 2) * 2, fps: Math.round(fps.value) });
        if (fit) for (const x of P.scenes) { widenCameras(x, was, s.width / s.height, S.engine.catalog.U.tallHeights); doc.reached(x.id); }
        doc.touch(null); doc.commit("Project settings");
        if (Math.abs(len.value - s.duration) > 1e-4) S.commands.sceneLength(len.value);
        S.viewport.resize();
      } }] });
  }

  // --- Autosave, and the words by the project's name ---
  function status(text) {
    const el = document.getElementById("save-state"), nm = document.getElementById("project-name");
    if (!doc.project) return;
    nm.textContent = doc.project.name;
    document.title = `${doc.dirty ? "• " : ""}${doc.project.name} - Umadle Studio`;
    el.textContent = text ?? (failed ? "Not saved" : doc.dirty ? (settings.autosave ? "Unsaved changes" : "Unsaved (autosave off)") : savedAt ? `Saved ${ago(savedAt)}` : "Not saved yet");
    el.dataset.tone = failed ? "bad" : "";
  }
  setInterval(() => {
    if (!S.isOpen || document.hidden) return;
    if (settings.autosave && doc.dirty && Date.now() - lastSave > settings.autosave * 60000 && !S.exporter.busy && !S.viewport.busy) save({ why: "autosave", quiet: true });
    else status();
  }, 10000);
  doc.on("change", () => status()); doc.on("saved", () => status());
  const keep = async () => { if (S.isOpen && doc.dirty) await projects.keep(doc.project, !stored); }, quietly = () => { keep().catch(() => {}); };
  document.addEventListener("visibilitychange", () => { if (document.hidden) quietly(); });
  addEventListener("pagehide", quietly);
  addEventListener("beforeunload", e => { if (S.isOpen && doc.dirty) { quietly(); e.preventDefault(); } });
  return { leave, open, openStored, fromDisk, fromFreeMode, pick, save, keep, toDisk, copy, rename, versions, projectSettings, status, missing };
}

// The sizes a project can be, as little frames of that shape.
export function shapePicker(current, onPick) {
  const el = h("div.shapes", { role: "radiogroup", ariaLabel: "Aspect ratio" }, SHAPES.map(([id, label, w, hh]) => { const k = 32 / Math.max(w, hh); return h("button", { type: "button", role: "radio", "aria-checked": String(id === current), onclick: e => { for (const b of el.children) b.setAttribute("aria-checked", String(b === e.currentTarget)); onPick(w, hh); } }, h("span.shape", h("i", { style: { width: `${w * k}px`, height: `${hh * k}px` } })), h("span", label), h("small", `${w} × ${hh}`)); }));
  return el;
}
