// What Free mode shares with Studio: the dances made from videos (Studio's "motion" media, so either page's are in both),
// and the tracker's window (capture.html) in a frame over Free mode's stage. 
import { media } from "./store.js?v=e3dfaa0a";
import { checkMotion, JOINTS } from "./motion-file.js?v=cf166011";
import { motionOf, motionRef } from "./model.js?v=28ee42dd";

// In Studio a move plays through once. In Free mode it goes round and round: its end is blended into its start, and
// whatever it had travelled by then is taken out evenly along the way.
export function looped(m) {
  const J = JOINTS.length * 4, k = Math.min(Math.round(m.fps * 0.4), Math.floor(m.n / 4)), n = m.n - k;
  if (k < 2) return m;
  const q = m.q.slice(0, n * J), root = m.root.slice(0, n * 3), smooth = x => x * x * (3 - 2 * x);
  for (const c of [0, 2]) { const off = m.root[n * 3 + c] - m.root[c]; for (let f = 0; f < m.n; f++) { const x = m.root[f * 3 + c] - off * f / n; if (f < n) root[f * 3 + c] = x; } }
  for (let f = 0; f < k; f++) {
    const w = smooth((f + 1) / (k + 1)), late = n + f; // the frame that would have come next, giving way to the start
    for (let i = 0; i < J; i += 4) {
      let dot = 0, len = 0;
      for (let c = 0; c < 4; c++) dot += m.q[late * J + i + c] * m.q[f * J + i + c];
      for (let c = 0; c < 4; c++) { const x = m.q[late * J + i + c] * (1 - w) * (dot < 0 ? -1 : 1) + m.q[f * J + i + c] * w; q[f * J + i + c] = x; len += x * x; }
      len = Math.sqrt(len) || 1;
      for (let c = 0; c < 4; c++) q[f * J + i + c] /= len;
    }
    for (let c = 0; c < 3; c++) { const off = c === 1 ? 0 : (m.root[n * 3 + c] - m.root[c]) * late / n; root[f * 3 + c] = (m.root[late * 3 + c] - off) * (1 - w) + root[f * 3 + c] * w; }
  }
  return { ...m, n, q, root, plant: m.plant.slice(0, n) };
}

// [{ id, name, clip(tall) }], newest first. Any that can't be read are left out.
async function entry(rec) { await checkMotion(rec.file); const id = motionRef(rec.id); let made = null;
  return { id, name: rec.name, clip: async tall => (await (made ??= import("./motion.js?v=d87c0b3e").then(M => M.clipsOf(rec, id, looped)).catch(e => { made = null; throw e; })))(tall) }; }
export const motions = async () => (await Promise.all((await media.list("motion").catch(() => [])).map(rec => entry(rec).catch(() => null)))).filter(Boolean);
export const motion = async id => entry(await media.get(id));
export const removeMotion = dance => media.remove(motionOf(dance));

// Opens the window for an uma: kind "move" or "pose". Comes back with what was made ({ move } or { pose }), or null.
let open = null;
export function openCapture({ kind, outfit, tall, name, status }) {
  open?.();
  return new Promise(resolve => {
    const box = Object.assign(document.createElement("dialog"), { className: "capture-frame" }), frame = document.createElement("iframe");
    const note = Object.assign(document.createElement("p"), { textContent: status.loading });
    note.setAttribute("role", "status");
    frame.allow = "camera";
    frame.style.colorScheme = document.documentElement.dataset.theme === "dark" ? "dark" : "light"; // the same as its page's, or it isn't see-through
    frame.title = status.title;
    frame.src = new URL(`studio/capture.html?${new URLSearchParams({ kind, uma: `${tall ? "tall" : "mini"}:${outfit}`, name })}`, document.baseURI).href;
    const close = result => { if (!open) return; open = null; removeEventListener("message", heard); clearTimeout(slow); box.close(); box.remove(); resolve(result); };
    const fail = () => { status.failed(); close(null); }, slow = setTimeout(fail, 60000);
    function heard(e) {
      if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
      const { umadleCapture: what, move, pose } = e.data ?? {};
      if (what === "ready") { clearTimeout(slow); note.remove(); frame.classList.add("in"); frame.contentWindow.focus(); }
      else if (what === "failed") fail();
      else if (what === "done") setTimeout(() => close(move ? { move } : pose ? { pose } : null), 60); // (its own window's closing)
    }
    addEventListener("message", heard);
    open = () => close(null);
    box.addEventListener("cancel", e => { e.preventDefault(); if (note.isConnected) close(null); }); // once it's in, Escape is the window's own
    box.append(note, frame);
    document.body.append(box);
    box.showModal();
  });
}
