// Where projects live: this browser's IndexedDB ("umadle-studio"), never a server. Also the earlier
// versions autosave keeps, imported sound and picture files, project files (.umastudio) and Studio's settings.
//
// A project file is the project's JSON with the files it uses inside (base64), gzipped.
import { checkMotion } from "./motion-file.js?v=cf166011";
import { cleanProject, filmLength, mediaUsed } from "./model.js?v=28ee42dd";
import { uid } from "./util.js?v=aacc31de";

const DB = "umadle-studio", KEEP_VERSIONS = 8;
export const FILE_EXT = ".umastudio";
let dbP = null;
function db() {
  return dbP ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore("projects", { keyPath: "id" }); // { id, meta: {...}, data: json }
      d.createObjectStore("meta", { keyPath: "id" }); // the project page's cards, without loading every project
      d.createObjectStore("versions", { keyPath: "key" }).createIndex("project", "project"); // { key, project, at, why, data }
      d.createObjectStore("media", { keyPath: "id" }); // { id, name, kind ("audio", "image", "motion", "video"), file, at }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbP = null; reject(req.error); };
    req.onblocked = () => { dbP = null; reject(new Error("Studio is open in another tab that needs reloading.")); };
  });
}
// last: nothing else is coming, so it's written at once, even as the page closes.
function run(stores, mode, act, last = false) {
  return db().then(d => new Promise((resolve, reject) => {
    const tx = d.transaction(stores, mode);
    let out;
    const req = act(...[stores].flat().map(s => tx.objectStore(s)));
    if (req) req.onsuccess = () => { out = req.result; };
    if (last) tx.commit?.();
    tx.oncomplete = () => resolve(out);
    tx.onerror = tx.onabort = () => reject(tx.error?.name === "QuotaExceededError" ? new Error("Browser storage is full. Delete old projects or save this one to a file.") : tx.error ?? new Error("Your browser couldn't save the project."));
  }));
}

const metaOf = (project, thumb) => ({ id: project.id, name: project.name, modified: project.modified, created: project.created,
  duration: filmLength(project) || project.settings.duration, fps: project.settings.fps, width: project.settings.width, height: project.settings.height,
  scenes: project.scenes.length, umas: new Set(project.scenes.flatMap(s => s.objects.filter(o => o.type === "uma").map(o => o.id))).size, thumb: thumb ?? null });

export const projects = {
  // Newest first, for the project page.
  list: () => run("meta", "readonly", s => s.getAll()).then(rows => (rows ?? []).sort((a, b) => b.modified - a.modified)),
  async load(id) {
    const row = await run("projects", "readonly", s => s.get(id));
    if (!row) throw new Error("That project is no longer in this browser.");
    return cleanProject(JSON.parse(row.data));
  },
  // Its picture, once there's one to take.
  async picture(id, thumb) { const was = thumb && await run("meta", "readonly", s => s.get(id)); if (was) await run("meta", "readwrite", s => { s.put({ ...was, thumb }); }); },
  // `why` ("save", "autosave") also keeps this state as an earlier version you can go back to.
  async save(project, { thumb = null, why = "save" } = {}) {
    const data = JSON.stringify(project), at = Date.now();
    const old = await run("meta", "readonly", s => s.get(project.id));
    await run(["projects", "meta", "versions"], "readwrite", (p, m, v) => {
      p.put({ id: project.id, data });
      m.put(metaOf(project, thumb ?? old?.thumb));
      v.put({ key: `${project.id}:${at}`, project: project.id, at, why, data });
      v.delete(`${project.id}:recovery`);
    });
    const keys = (await run("versions", "readonly", s => s.index("project").getAllKeys(project.id))).sort();
    if (keys.length > KEEP_VERSIONS) await run("versions", "readwrite", s => { for (const k of keys.slice(0, -KEEP_VERSIONS)) s.delete(k); });
    navigator.storage?.persist?.().catch(() => {}); // asked once the player has something worth keeping
  },
  // A copy of unsaved work, kept as the tab's hidden or closed. Saving properly clears it. fresh: it's never been saved,
  // so this goes with the others. It's all asked for at once: the page may be gone before an answer could come back.
  async keep(project, fresh = false) {
    const id = project.id, data = JSON.stringify(project), at = Date.now();
    if (fresh) return void await run(["projects", "meta"], "readwrite", (p, m) => { p.put({ id, data }); m.put(metaOf(project, null)); }, true);
    await run("versions", "readwrite", v => { v.put({ key: `${id}:recovery`, project: id, at, why: "recovery", data }); }, true);
  },
  kept: id => run("versions", "readonly", s => s.get(`${id}:recovery`)).then(r => r ?? null),
  forget: id => run("versions", "readwrite", s => { s.delete(`${id}:recovery`); }),
  has: id => run("meta", "readonly", s => s.get(id)).then(r => r ?? null),
  versions: id => run("versions", "readonly", s => s.index("project").getAll(id)).then(rows => (rows ?? []).sort((a, b) => b.at - a.at)),
  async remove(id) {
    const keys = await run("versions", "readonly", s => s.index("project").getAllKeys(id));
    await run(["projects", "meta", "versions"], "readwrite", (p, m, v) => { p.delete(id); m.delete(id); for (const k of keys) v.delete(k); });
  },
  async rename(id, name) {
    const project = await this.load(id), meta = await run("meta", "readonly", s => s.get(id));
    Object.assign(project, { name, modified: Date.now() });
    await run(["projects", "meta"], "readwrite", (p, m) => { p.put({ id, data: JSON.stringify(project) }); m.put(metaOf(project, meta?.thumb)); });
  },
  async duplicate(id) {
    const project = await this.load(id), meta = await run("meta", "readonly", s => s.get(id));
    Object.assign(project, { id: uid("p") + uid(), name: `${project.name} copy`, created: Date.now(), modified: Date.now() });
    await this.save(project, { thumb: meta?.thumb });
    return project;
  },
};

// Imported sounds and pictures. The id is a hash of the file, so the same one twice is one record.
export const media = {
  // id: what the project it came in calls it. One that's here by that name already is left as it is.
  async add(file, kind, id = null) {
    if (id) { const here = await this.get(id).catch(() => null); if (here) return here; }
    // (A long one isn't all read into memory at once: it goes by the hashes of its pieces.)
    let whole = file;
    if (!id && file.size >= 6e7) { const parts = [String(file.size)]; for (let at = 0; at < file.size; at += 3.2e7) parts.push(await crypto.subtle.digest("SHA-256", await file.slice(at, at + 3.2e7).arrayBuffer())); whole = new Blob(parts); }
    const hash = id ? [] : new Uint8Array(await crypto.subtle.digest("SHA-256", await whole.arrayBuffer()));
    const rec = { id: id ?? kind[0] + [...hash.slice(0, 8)].map(b => b.toString(16).padStart(2, "0")).join(""), name: String(file.name ?? "File").slice(0, 120), kind, file, at: Date.now() };
    await run("media", "readwrite", s => s.put(rec));
    return rec;
  },
  get: id => run("media", "readonly", s => s.get(id)),
  list: kind => run("media", "readonly", s => s.getAll()).then(rows => (rows ?? []).filter(r => r.kind === kind).sort((a, b) => b.at - a.at)),
  remove: id => run("media", "readwrite", s => s.delete(id)),
};

// --- Project files ------------------------------------------------------------------------------------
const pipe = (blob, stream) => new Response(blob.stream().pipeThrough(stream)).blob();
const toBase64 = blob => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",", 2)[1]);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
const fromBase64 = (text, type) => fetch(`data:${/^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream"};base64,${text}`).then(r => r.blob());

export async function toFile(project, { withMedia = true } = {}) {
  const files = {}, left = []; // left: what's too big to go in with the rest (a browser can't read back more than this)
  let room = 3.3e8;
  if (withMedia) for (const rec of (await Promise.all([...mediaUsed(project)].map(id => media.get(id).catch(() => null)))).filter(Boolean).sort((a, b) => a.file.size - b.file.size)) {
    const { id } = rec;
    if ((room -= rec.file.size) < 0) { left.push(rec.name); continue; }
    files[id] = { name: rec.name, kind: rec.kind, type: rec.file.type, data: await toBase64(rec.file) };
  }
  // In pieces: each file's text can be long, and one string can only be so long.
  const head = JSON.stringify({ ...project, files: undefined }), rows = Object.entries(files).flatMap(([id, { data, ...f }], i) => [`${i ? "," : ""}${JSON.stringify(id)}:${JSON.stringify(f).slice(0, -1)},"data":"`, data, `"}`]);
  const blob = new Blob([head.slice(0, -1), ',"files":{', ...rows, "}}"], { type: "application/json" }), out = typeof CompressionStream === "function" ? await pipe(blob, new CompressionStream("gzip")) : blob;
  return Object.assign(out, { left });
}
// lost: told how many of the files in it were damaged, or couldn't be kept. The project opens without them.
export async function fromFile(file, { lost } = {}) {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  let raw;
  try {
    const text = await (head[0] === 0x1f && head[1] === 0x8b ? await pipe(file, new DecompressionStream("gzip")) : file).text();
    raw = JSON.parse(text);
  } catch { throw new Error("Couldn't read that file. Choose a .umastudio project file."); }
  const project = cleanProject(raw);
  let bad = 0;
  for (const [id, f] of Object.entries(raw.files ?? {})) try {
    if (!/^[aimv][0-9a-f]{16}$/.test(id) || typeof f?.data !== "string") continue;
    const kind = f.kind === "image" ? "image" : f.kind === "motion" ? "motion" : f.kind === "video" ? "video" : "audio";
    const type = String(f.type ?? "");
    if (kind === "motion" ? type !== "application/x-umadle-motion" : kind === "image" ? !/^image\/(?!svg)/.test(type) : kind === "video" ? type && !/^(video\/|application\/(x-matroska|octet-stream)$)/.test(type) : type && !/^(audio|video)\//.test(type)) throw new Error(`can't be a file of type ${type}`);
    const blob = await fromBase64(f.data, type);
    if (kind === "motion" && !await checkMotion(blob)) throw new Error("not a move");
    await media.add(new File([blob], String(f.name ?? "File").slice(0, 120), { type }), kind, id);
  } catch (e) { bad++; console.info(`Left out of the project: ${id}`, e?.message); }
  if (bad) lost?.(bad);
  return project;
}

// --- Settings (localStorage) --------------------------------------------------------------------------
const SETTINGS_KEY = "uma-studio-settings";
const DEFAULTS = {
  autosave: 10, theme: "auto", accent: "#e0559a", scale: 1, density: "comfortable", side: "left", motion: "auto",
  leftW: 300, rightW: 316, timelineH: 280, showLeft: true, showRight: true, showTimeline: true,
  volume: 0.7, muted: false, autoKey: false, snap: true, loop: true, defaultEase: "ease", grid: true, frameGuides: false, motionPaths: true,
  quality: 1, snapMove: false, ownAxes: false, fingers: false, fpsCap: 0, trueFps: false, calm: "auto", ghosts: true, mirror: 2, film: false, showScenes: false, closed: ["insp:uma:Singing", "insp:uma:Look at", "insp:uma:Appearance", "insp:scene:Fog", "insp:camera:Camera shake", "insp:fx:Extras"], keys: {}, phoneOk: false, tips: true, seenVersion: "", poseWhole: true, poseLimits: false, tab: "umas",
};
let saved = {};
try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") ?? {}; } catch {}
export const settings = { ...DEFAULTS, ...Object.fromEntries(Object.entries(saved).filter(([k, v]) => k in DEFAULTS && typeof v === typeof DEFAULTS[k])) };
const watchers = new Set();
// The first Studio's themes were its own; now they're Umadle's.
if (!["auto", "light", "dark", "midnight"].includes(settings.theme)) settings.theme = "auto";
export function setSetting(key, value) {
  settings[key] = value;
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
  for (const fn of watchers) fn(key, value);
}
export const onSetting = fn => { watchers.add(fn); };
export const resetSettings = () => { for (const [k, v] of Object.entries(DEFAULTS)) if (!["seenVersion", "phoneOk"].includes(k)) setSetting(k, structuredClone(v)); };
