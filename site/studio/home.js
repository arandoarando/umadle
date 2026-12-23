// The page Studio opens on: start a project from a template, open a file, or carry on with a recent one.
import { thumb, umas } from "./library.js?v=04d8ef28";
import { cleanProject } from "./model.js?v=28ee42dd";
import { FILE_EXT, projects, toFile } from "./store.js?v=e3dfaa0a";
import { SHAPES, TEMPLATES, fromTemplate } from "./templates.js?v=4363c234";
import { shapePicker } from "./files.js?v=26295fa0";
import { ago, confirmBox, dialog, download, h, icon, iconButton, menu, numField, promptBox, selectField, timecode, toast } from "./util.js?v=aacc31de";

const SKY = { basic: ["#fff3f8", "#ffc2dc"], dance: ["#fff0c9", "#ffb0cd"], concert: ["#2a1c4d", "#93358c"], short: ["#dff0ff", "#a5c8fb"], pose: ["#eaf7e2", "#b0e0b4"], empty: ["#f1ecf5", "#dcd2e6"] };

export function createHome(S) {
  const el = document.getElementById("home"), app = document.getElementById("app");
  const grid = h("div.recents"), starts = h("div.starts"), search = h("input.search", { type: "search", placeholder: "Search projects", ariaLabel: "Search projects", hidden: true, oninput: () => paint() });
  const back = h("button.btn", { type: "button", hidden: true, onclick: () => hide() }, icon("prev", 16), h("span", "Back"));
  const small = (ic, label, run) => h("button.icon-btn.texted", { type: "button", ariaLabel: label, title: label, onclick: run }, icon(ic, 16), h("span", label));
  const top = h("div.home-top", h("div.pillbar", h("a.icon-btn.texted", { href: "./", style: { textDecoration: "none" } }, icon("home", 16), h("span", "Umadle"))), h("div.pillbar", small("bug", "Report a bug", () => S.feedback.report()), h("a.icon-btn.texted.help", { ariaLabel: "Help", title: "Help", href: "studio/tutorials.html", style: { textDecoration: "none" } }, icon("help", 16), h("span", "Help")), small("gear", "Settings", () => S.settingsBox())));
  const hero = h("div.home-hero", h("h1", h("span", "Umadle Studio"), h("b.beta", "Beta")), h("div.btns", back, h("button.btn.primary", { type: "button", onclick: () => create("basic") }, icon("plus", 18), "New project"), h("button.btn", { type: "button", onclick: () => S.files.pick() }, icon("folder", 17), "Open file")));
  const main = h("div.home-wrap", hero, h("section.home-card", h("div.home-head", h("h2", "Templates")), starts), h("section.home-card", h("div.home-head", h("h2", "Your projects"), search), grid));
  const changes = h("button.btn.home-news", { type: "button", "aria-haspopup": "dialog", onclick: () => S.feedback.news() }, icon("star", 16), "What's new", h("i.new-dot", { title: "New" }));
  changes.hidden = !S.feedback.any;
  const sync = () => { changes.lastChild.hidden = !S.feedback?.fresh; };
  let rows = [];

  function drawStarts(U) {
    const pool = U?.charas.filter(c => c.mini.length) ?? [], tallPool = U?.charas.map(c => ({ tall: c.tall.filter(m => !c.mini.includes(m)) })).filter(c => c.tall.length) ?? [], one = (list, k) => { const c = list[Math.floor(Math.random() * list.length)]; return c ? thumb("outfits", c[k][Math.floor(Math.random() * c[k].length)]) : null; };
    const pics = { basic: [["mini"]], dance: [["mini"]], concert: [["mini", "back"], ["mini"], ["mini", "back"]], short: [["short"]], pose: [["tall"]], empty: [] };
    starts.replaceChildren(...TEMPLATES.map(t => h("button.start", { type: "button", onclick: () => create(t.id) }, h("span.art", { style: { "--sky1": SKY[t.id][0], "--sky2": SKY[t.id][1] } }, pics[t.id].map(([k, cls]) => { const src = k === "short" ? "studio/art/short.webp" : one(k === "tall" ? tallPool : pool, k); return src && h("img", { src, alt: "", class: cls, loading: "lazy", onerror: e => e.target.remove() }); }), t.id === "empty" && icon("plus", 30)), h("span.words", h("b", t.name), h("small", t.about)))));
  }
  function paint() {
    const q = search.value.trim().toLowerCase(), list = rows.filter(r => r.name.toLowerCase().includes(q));
    search.hidden = rows.length < 7;
    if (!rows.length) { grid.className = ""; grid.replaceChildren(h("p.home-empty", "No projects yet.")); return; }
    grid.className = "recents";
    grid.replaceChildren(...list.map(r => h("div.recent",
      h("button.open", { type: "button", onclick: () => openIt(r) }, h("span.shot", r.thumb ? h("img", { src: r.thumb, alt: "" }) : icon("film", 30)), h("b", r.name), h("small", `${ago(r.modified)}, ${timecode(r.duration, r.fps).replace(/:\d\d$/, "")}${r.scenes > 1 ? `, ${r.scenes} scenes` : ""}, ${SHAPES.find(s => s[2] === r.width && s[3] === r.height)?.[1].toLowerCase() ?? `${r.width} × ${r.height}`}`)),
      iconButton("more", `Options for ${r.name}`, e => menu([
        { label: "Open", run: () => openIt(r) }, { label: "Rename…", run: async () => { const name = await promptBox({ title: "Rename project", label: "Name", value: r.name, ok: "Rename" }); if (name) act(() => projects.rename(r.id, name)); } }, { label: "Duplicate", run: () => act(() => projects.duplicate(r.id)) },
        { label: "Save to file", icon: "save", run: () => act(async () => { const p = await projects.load(r.id); download(await toFile(p), `${p.name}${FILE_EXT}`); }) }, { label: "Earlier versions…", run: () => S.files.versions(r.id, r.name) }, "-",
        { label: "Delete…", danger: true, run: async () => { if (await confirmBox({ title: `Delete ${r.name}?`, text: "Removes it and its earlier versions from this browser. Saved files aren't affected.", ok: "Delete", danger: true })) { if (S.isOpen && S.doc.project.id === r.id) { S.isOpen = false; sessionStorage.removeItem("studio-open"); } act(() => projects.remove(r.id)); } } },
      ], { anchor: e.currentTarget })))));
    if (!list.length) grid.replaceChildren(h("p.empty", "No matching projects."));
  }
  const act = async f => { try { await f(); } catch (e) { console.error(e); toast(e.message, { tone: "bad" }); } load(); };
  async function load() {
    try { rows = await projects.list(); } catch (e) { console.error(e); rows = []; toast("Browser storage is unavailable (you may be in a private window). Save your work to files.", { tone: "bad", ms: 9000 }); }
    back.hidden = !S.isOpen;
    if (S.isOpen) back.lastChild.textContent = `Back to ${S.doc.project.name}`;
    paint();
  }
  function openIt(r) {
    if (S.isOpen && S.doc.project.id === r.id) return hide();
    S.files.leave(() => S.files.openStored(r.id).catch(e => { console.error(e); toast(e.message, { tone: "bad" }); load(); }));
  }

  // --- A new project ---
  function create(template) {
    let T = TEMPLATES.find(t => t.id === template), shape = T.shape ?? [1920, 1080];
    const used = new Set(rows.map(r => r.name)), base = T.id === "basic" || T.id === "empty" ? "Untitled" : T.name;
    let name = base, i = 2;
    while (used.has(name)) name = `${base} ${i++}`;
    const nameBox = h("input.text", { type: "text", value: name, maxLength: 80, autofocus: true, ariaLabel: "Name" }), start = selectField({ value: T.id, options: TEMPLATES.map(t => [t.id, t.name]), label: "Start from", onInput: v => { T = TEMPLATES.find(t => t.id === v); about.textContent = `${T.about}.`; len.value = T.duration; if (T.shape) choose(T.shape); } });
    const about = h("p.note", `${T.about}.`), len = numField({ value: T.duration, min: 1, max: 3600, step: 1, label: "Length", unit: " s" }), fps = selectField({ value: "30", options: [["24", "24"], ["30", "30"], ["60", "60"], ["120", "120"]], label: "Frame rate", onInput() {} });
    const shapes = shapePicker(shape.join("x"), (w, hh) => { shape = [w, hh]; }), choose = s => { shape = s; for (const b of shapes.children) b.setAttribute("aria-checked", String(b.lastChild.textContent === `${s[0]} × ${s[1]}`)); };
    const row = (label, ...x) => h("div.row", h("span.row-label", label), h("div.row-ctl", x));
    const d = dialog({ title: "New project", body: [row("Name", nameBox), row("Start from", start.el), about, shapes, row("Length", len.el), row("Frame rate", fps.el)], actions: [{ label: "Cancel" }, { label: "Create", primary: true, run: () => { make(); } }] });
    nameBox.select();
    nameBox.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); d.close("Create"); make(); } });
    const make = () => S.files.leave(async () => {
      try {
        const p = cleanProject(await fromTemplate(T.id, { name: nameBox.value.trim() || name, width: shape[0], height: shape[1], fps: +fps.el.value, duration: len.value }));
        S.files.open(p, { saved: false });
        const first = p.objects.find(o => o.type === "uma");
        if (first) S.doc.select({ ids: [first.id] });
        if (T.id === "concert" || T.id === "short") S.viewport.setView("live");
      } catch (e) { console.error(e); toast(`Couldn't create project: ${e.message}`, { tone: "bad" }); }
    });
  }
  function show({ fresh = false } = {}) {
    S.player?.pause();
    if (S.posing) S.posing.on = false;
    el.hidden = false; app.inert = true;
    sync();
    load();
    if (fresh) create("basic");
    tour();
  }
  // Where the help is: once, the first time this page is up with nothing over it (see ../guide.js).
  const SEEN = "uma-guide-studio";
  let touring = false;
  async function tour() {
    const seen = () => { try { return !!localStorage.getItem(SEEN); } catch { return true; } };
    if (touring || seen()) return;
    touring = true;
    try {
      const { guide, styled } = await import("../guide.js?v=29beca36");
      await styled();
      await new Promise(r => setTimeout(r, 700));
      let how = "busy", shown = false;
      while (how === "busy") { // (it makes way for a dialog, and comes back)
        while (!S.started || !document.hasFocus() /* choosing a file, say */ || document.querySelector("dialog[open], .menu")) { if (el.hidden) return; await new Promise(r => setTimeout(r, 200)); }
        if (el.hidden || !shown && seen()) return;
        how = await guide([{ at: "#home .help", press: "leave", text: "New here or stuck? Watch video tutorials here or find them in the Help menu inside a project." }], { opened: () => { shown = true; localStorage.setItem(SEEN, "1"); } });
      }
      if (how === "pressed") el.querySelector(".help").click();
    } catch (e) { console.warn("The guide didn't load", e); } finally { touring = false; }
  }
  function hide() { if (!S.isOpen) return; el.hidden = true; app.inert = false; S.viewport.resize(); S.timeline.redraw(); S.files.status(); }

  el.addEventListener("dragover", e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); el.classList.add("dropping"); } });
  el.addEventListener("dragleave", e => { if (!el.contains(e.relatedTarget)) el.classList.remove("dropping"); });
  el.addEventListener("drop", e => { e.preventDefault(); el.classList.remove("dropping"); const f = e.dataTransfer.files[0]; if (f) S.files.leave(() => S.files.fromDisk(f)); });
  el.replaceChildren(top, main, changes);
  drawStarts(null);
  umas().then(drawStarts).catch(() => {});
  return { show, hide, load, sync, get hidden() { return el.hidden; } };
}
