// Files the player imported into free mode (animations, prop and stage models), kept on this device in
// IndexedDB so they're there next visit. They never leave it: links and syncs only carry their ids, which
// mean nothing anywhere else (the page skips what it doesn't have).
//
// A record: { id, kind: "anim" | "prop" | "stage", name, ext, file (Blob), at, ...extra }. The id is a
// hash of the file and its kind, so the same file imported twice is one record.
const DB = "umadle-imports", STORE = "files";
export const MAX_IMPORT_BYTES = 200 * 1024 * 1024;

let dbP = null;
function db() {
  return dbP ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbP = null; reject(req.error); };
    req.onblocked = () => { dbP = null; reject(new Error("Imports are open in another tab being upgraded.")); };
  });
}
function run(mode, act) {
  return db().then(d => new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, mode), store = tx.objectStore(STORE);
    let out;
    const req = act(store);
    if (req) req.onsuccess = () => { out = req.result; };
    tx.oncomplete = () => resolve(out);
    tx.onerror = tx.onabort = () => { // the browser's own reason (e.g. out of space) is for the console
      if (tx.error) console.warn(tx.error);
      reject(new Error("The browser refused to store the file."));
    };
  }));
}

export async function fileId(file, kind) {
  const bytes = await file.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return kind[0] + [...hash.slice(0, 6)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export const extOf = name => String(name).split(".").pop().toLowerCase();
// "Hip Hop Dancing.fbx" -> "Hip Hop Dancing"
export const titleOf = name => String(name).replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim().slice(0, 60) || "Imported";

export const userFiles = {
  async put(record) { await run("readwrite", s => s.put(record)); return record; },
  get: id => run("readonly", s => s.get(id)),
  // Everything of one kind, oldest first.
  list: kind => run("readonly", s => s.getAll()).then(rows => (rows ?? []).filter(r => r.kind === kind).sort((a, b) => a.at - b.at))
    .catch(e => { console.warn("Imported files aren't available", e); return []; }),
  remove: id => run("readwrite", s => s.delete(id)),
  async rename(id, name) {
    const r = await this.get(id);
    if (r) await this.put({ ...r, name });
  },
};

// A file picker for `accept` (".vmd,.bvh"...): resolves the File, or null if she backs out.
export function pickFile(accept, multiple = false) {
  return new Promise(resolve => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept, multiple });
    input.style.display = "none";
    document.body.append(input);
    let done = false;
    const finish = files => { if (done) return; done = true; input.remove(); resolve(files); };
    input.onchange = () => finish(multiple ? [...input.files] : input.files[0] ?? null);
    input.oncancel = () => finish(multiple ? [] : null);
    // Browsers without a cancel event: focus coming back with nothing picked means she backed out.
    addEventListener("focus", () => setTimeout(() => { if (!input.files?.length) finish(multiple ? [] : null); }, 600), { once: true });
    input.click();
  });
}
