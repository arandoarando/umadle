// Where a file goes while it's being made: the one the player picked, or the browser's own disk space for a big one, or
// memory. mediabunny's own in-memory target sets 4 GB aside for every file, and Firefox really takes it.
const FOLDER = "exports", PAGE = 2 ** 22, OLD = 3600e3;
const folder = make => navigator.storage.getDirectory().then(d => d.getDirectoryHandle(FOLDER, { create: make }));
let mine = null; // the last one this tab made

// Files left from before. One another tab's still making is newer than this.
export async function sweep() {
  try { const d = await folder(false); for await (const [name] of d.entries()) if (Date.now() - parseInt(name) > OLD) await d.removeEntry(name).catch(() => {}); } catch {}
}
async function onDisk() {
  const d = await folder(true);
  if (mine) await d.removeEntry(mine).catch(() => {});
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, file = await d.getFileHandle(name, { create: true }), out = await file.createWritable();
  mine = name;
  const drop = () => d.removeEntry(name).catch(() => {});
  setTimeout(sweep, OLD + 6e4);
  return { stream: out, async done(type) { const f = await file.getFile(); return f.slice(0, f.size, type); }, drop };
}
function inMemory() {
  const pages = [];
  let size = 0;
  const stream = new WritableStream({ write({ data, position }) {
    size = Math.max(size, position + data.length);
    for (let at = 0; at < data.length;) {
      const p = Math.floor((position + at) / PAGE), from = position + at - p * PAGE, n = Math.min(PAGE - from, data.length - at);
      (pages[p] ??= new Uint8Array(PAGE)).set(data.subarray(at, at + n), from);
      at += n;
    }
  } });
  return { stream, async done(type) { // a page at a time, so it's never all there twice
    const parts = [];
    for (let p = 0; p * PAGE < size; p++) { parts.push(new Blob([(pages[p] ?? new Uint8Array(PAGE)).subarray(0, Math.min(PAGE, size - p * PAGE))])); pages[p] = null; }
    return new Blob(parts, { type });
  }, async drop() { pages.length = 0; } };
}
// -> { stream: to write { type: "write", data, position } to, done(type): the finished file, drop(): not wanted after all }
export async function landing({ file = null, big = false } = {}) {
  if (file) return { stream: await file.createWritable(), done: () => file.getFile(), async drop() {} };
  if (big) try { return await onDisk(); } catch (e) { console.info("Making it in memory:", e.message); } // a private window, or no room
  return inMemory();
}
