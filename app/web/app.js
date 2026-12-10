// Umadle app (Windows): the user's music library, playlists, YouTube downloads,
// device-audio beat sync and imported models, added to the site's free mode. The page itself is
// the site's index.html, served with window.UMADLE_APP set; it plays library tracks through its own
// custom-track queue via window.umadleHooks (see index.html), and asks window.umadleApp for a random
// song and to remember tempo fixes. Rust does the scanning, analysis, downloads and capture
// (app/src-tauri). See docs/pc-app-spec.md.

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

// --- Small helpers -----------------------------------------------------------------------------
const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "style" || k.includes("-")) el.setAttribute(k, v);
    else el[k] = v;
  }
  for (const k of kids.flat()) if (k != null && k !== false && k !== "") el.append(k);
  return el;
};
const fmtTime = s => !(s > 0) ? "" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });
const hooksReady = () => new Promise(resolve => {
  const check = () => window.umadleHooks && document.getElementById("group-music") ? resolve(window.umadleHooks) : setTimeout(check, 50);
  check();
});
function toast(text, ms = 3500) {
  let el = document.getElementById("app-toast");
  if (!el) document.body.append(el = h("div", { id: "app-toast", role: "status" }));
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, ms);
}

// A library file the page can treat as a File: it's only read when it plays (Range requests on the
// app's own protocol), so a big library costs nothing up front.
class LazyFile {
  constructor(url, name, size, type, start = 0, end = size) {
    Object.assign(this, { url, name, type, start, end, fullSize: size });
  }
  get size() { return this.end - this.start; }
  slice(a = 0, b = this.size) {
    const clamp = v => Math.max(0, Math.min(this.size, v < 0 ? this.size + v : v));
    return new LazyFile(this.url, this.name, this.fullSize, this.type, this.start + clamp(a), this.start + clamp(b));
  }
  async arrayBuffer() {
    if (this.size <= 0) return new ArrayBuffer(0);
    const whole = this.start === 0 && this.end === this.fullSize;
    const r = await fetch(this.url, whole ? {} : { headers: { Range: `bytes=${this.start}-${this.end - 1}` } });
    if (!r.ok) throw new Error(`${this.name}: ${r.status}`);
    return r.arrayBuffer();
  }
}
const MIME = { mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", flac: "audio/flac", ogg: "audio/ogg", oga: "audio/ogg",
               opus: "audio/ogg", wav: "audio/wav", webm: "audio/webm", mka: "audio/x-matroska", aif: "audio/aiff", aiff: "audio/aiff" };

// --- Library state ---------------------------------------------------------------------------------
let store = { folders: [], tracks: {}, playlists: [] };
let tracks = []; // A-Z
let view = { list: "all", query: "" }; // "all" or a playlist id
let progress = null;

const trackTempo = t => {
  if (t.userTempo) return { custom: true, ...t.userTempo };
  const a = t.analysis;
  if (!a || !(a.bpm > 0)) return null;
  return { custom: true, bpm: a.bpm, offset: a.offset, confidence: a.confidence, down: a.down, energy: a.energy, drops: a.drops,
           ...(a.doubt ? { bpmDoubt: true } : {}) };
};
const pageItem = t => {
  const ext = t.path.split(".").pop().toLowerCase();
  const name = t.path.split(/[\\/]/).pop();
  const title = t.artist && !t.title.includes(" - ") ? `${t.artist} - ${t.title}` : t.title;
  const tempo = trackTempo(t);
  return {
    file: new LazyFile(`library/${t.id}`, name, t.size, MIME[ext] ?? "audio/*"),
    title, libraryId: t.id,
    ...(tempo ? { tempo } : {}),
    ...(t.hasCover ? {} : { embeddedCover: null }),
  };
};
function currentList() {
  let list = view.list === "all" ? tracks
    : (store.playlists.find(p => p.id === view.list)?.tracks ?? []).map(id => store.tracks[id]).filter(Boolean);
  const q = view.query.trim().toLowerCase();
  if (q) list = list.filter(t => `${t.title} ${t.artist ?? ""} ${t.album ?? ""}`.toLowerCase().includes(q));
  return list;
}

async function refresh() {
  const wasEmpty = !tracks.length;
  store = await invoke("library_state");
  tracks = Object.values(store.tracks).sort(byTitle);
  if (view.list !== "all" && !store.playlists.some(p => p.id === view.list)) view.list = "all";
  render();
  // The first songs just arrived (first run, or a folder added to an empty library): start one.
  if (loaded && wasEmpty && tracks.length && !hooks?.playing()) window.umadleApp.randomSong();
}
const savePlaylists = () => invoke("playlists_set", { playlists: store.playlists });

let hooks;
function play(list, index) {
  if (!list.length) return;
  stopLive();
  hooks.playTracks(list.map(pageItem), index);
  setTimeout(render, 50);
}

// The page asks for a song (start, the random button, Auto mix): a random one from what's shown.
let loaded = false;
window.umadleApp = {
  randomSong() {
    if (!loaded) return; // the library isn't read yet: start-up plays one once it is
    const list = currentList().length ? currentList() : tracks;
    if (!list.length) {
      if (!store.folders.length) showWelcome();
      return;
    }
    const playing = hooks?.playing()?.libraryId;
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && list[i].id === playing) i = (i + 1) % list.length;
    play(list, i);
  },
  tempoChanged(track) {
    if (!track.libraryId) return;
    const { bpm, offset, confidence } = track.tempo;
    invoke("track_tempo", { id: track.libraryId, tempo: { bpm, offset, confidence } });
    const t = store.tracks[track.libraryId];
    if (t) t.userTempo = { bpm, offset, confidence };
  },
};

// --- Music panel: library card -----------------------------------------------------------------------
let card, listEl, statusEl, playlistSel, folderEl, shown = 150;
function buildLibraryCard(group) {
  playlistSel = h("select", { id: "app-playlist", "aria-label": "Playlist", onchange: () => { view.list = playlistSel.value; shown = 150; render(); } });
  const search = h("input", { type: "search", id: "app-search", placeholder: "Search your music", autocomplete: "off", spellcheck: false,
    oninput: () => { view.query = search.value; shown = 150; renderList(); } });
  folderEl = h("div", { className: "app-folders" });
  statusEl = h("small", { className: "app-status", role: "status" });
  listEl = h("ol", { className: "app-tracks", "aria-label": "Songs" });
  const playlistMenu = h("details", { className: "app-menu" },
    h("summary", { title: "Playlist options", "aria-label": "Playlist options" }, "⋯"),
    h("div", {},
      h("button", { type: "button", textContent: "New playlist", onclick: e => { e.target.closest("details").open = false; newPlaylist(); } }),
      h("button", { type: "button", textContent: "Rename", className: "pl-only", onclick: e => { e.target.closest("details").open = false; renamePlaylist(); } }),
      h("button", { type: "button", textContent: "Delete playlist", className: "pl-only danger", onclick: e => { e.target.closest("details").open = false; deletePlaylist(); } }),
    ));
  card = h("section", { className: "duet-card app-library", id: "app-library", "aria-labelledby": "app-library-title" },
    h("div", { className: "app-head" },
      h("h3", { id: "app-library-title" }, "Your music"),
      h("button", { type: "button", className: "app-play-all", textContent: "Shuffle", title: "Play this list in a random order",
        onclick: () => { const l = currentList(); if (l.length) play([...l].sort(() => Math.random() - 0.5), 0); } }),
    ),
    h("div", { className: "music-row app-list-row" }, playlistSel, playlistMenu),
    search,
    listEl,
    statusEl,
    h("details", { className: "app-folder-box" }, h("summary", {}, "Music folders"), folderEl),
  );
  group.prepend(card);
}

function render() {
  if (!card) return;
  playlistSel.replaceChildren(
    h("option", { value: "all", textContent: `All songs (${tracks.length})` }),
    ...store.playlists.map(p => h("option", { value: p.id, translate: false, textContent: `${p.name} (${p.tracks.length})` })),
  );
  playlistSel.value = view.list;
  card.classList.toggle("in-playlist", view.list !== "all");
  folderEl.replaceChildren(
    ...store.folders.map(f => h("div", { className: "app-folder" }, h("span", { textContent: f, title: f, translate: false }),
      h("button", { type: "button", textContent: "Remove", onclick: () => invoke("library_remove_folder", { path: f }).then(refresh) }))),
    h("div", { className: "music-row" },
      h("button", { type: "button", textContent: store.folders.length ? "Add folder" : "Choose music folder", onclick: pickFolder }),
      h("button", { type: "button", textContent: "Rescan", onclick: () => invoke("library_rescan") })),
  );
  renderList();
  renderStatus();
}

function renderStatus() {
  if (!statusEl) return;
  const analysing = progress?.phase === "analyse" ? `Finding the beat: ${progress.done} / ${progress.total}` : progress?.phase === "scan" ? "Looking for music…" : "";
  statusEl.textContent = analysing || (store.folders.length ? "" : "Choose a folder of music to get started.");
  statusEl.hidden = !statusEl.textContent;
}

function renderList() {
  const list = currentList();
  const playing = hooks?.playing()?.libraryId;
  const inPlaylist = view.list !== "all";
  const rows = list.slice(0, shown).map((t, i) => {
    const a = t.userTempo ?? t.analysis;
    const bpm = a?.bpm ? `${Math.round(a.bpm)}` : t.failed ? "" : "…";
    const row = h("li", { className: "app-track" + (t.id === playing ? " playing" : ""), dataset: { id: t.id } },
      h("button", { type: "button", className: "app-track-main", onclick: () => play(list, i), title: t.path },
        h("img", { className: "app-cover", alt: "", loading: "lazy", decoding: "async",
          src: t.hasCover ? `library-cover/${t.id}` : "app/note.svg", onerror() { this.src = "app/note.svg"; } }),
        h("span", { className: "app-track-text", translate: false }, h("b", { textContent: t.title }), h("small", { textContent: [t.artist, fmtTime(t.duration)].filter(Boolean).join(" · ") })),
        h("span", { className: "music-badge app-bpm", textContent: bpm, title: a?.doubt ? "Unsteady tempo: she dances at her own speed" : "BPM" }),
      ),
      inPlaylist
        ? h("span", { className: "app-row-tools" },
            h("button", { type: "button", title: "Move up", "aria-label": "Move up", textContent: "↑", onclick: () => movePlaylistTrack(t.id, -1) }),
            h("button", { type: "button", title: "Remove from playlist", "aria-label": "Remove from playlist", textContent: "✕", onclick: () => removeFromPlaylist(t.id) }))
        : h("button", { type: "button", className: "app-add", title: "Add to a playlist", "aria-label": "Add to a playlist", textContent: "+", onclick: e => addMenu(e.currentTarget, t.id) }),
    );
    return row;
  });
  if (list.length > shown) rows.push(h("li", { className: "app-more" }, h("button", { type: "button", textContent: `Show more (${list.length - shown})`, onclick: () => { shown += 300; renderList(); } })));
  if (!list.length) rows.push(h("li", { className: "app-empty", textContent: view.query ? "No matches" : inPlaylist ? "Empty: add songs with + in All songs" : store.folders.length ? "No music found yet" : "No music folder yet" }));
  listEl.replaceChildren(...rows);
}

// --- Playlists ---------------------------------------------------------------------------------
const newId = () => "pl-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
async function newPlaylist(firstTrack) {
  const name = (await ask("New playlist", "Playlist name", `Playlist ${store.playlists.length + 1}`))?.trim();
  if (!name) return null;
  const p = { id: newId(), name, tracks: firstTrack ? [firstTrack] : [] };
  store.playlists.push(p);
  await savePlaylists();
  if (!firstTrack) view.list = p.id;
  render();
  return p;
}
async function renamePlaylist() {
  const p = store.playlists.find(p => p.id === view.list);
  const name = p && (await ask("Rename playlist", "Playlist name", p.name))?.trim();
  if (!name) return;
  p.name = name;
  await savePlaylists();
  render();
}
async function deletePlaylist() {
  const p = store.playlists.find(p => p.id === view.list);
  if (!p || !(await confirmBox(`Delete “${p.name}”? The songs stay in your library.`))) return;
  store.playlists = store.playlists.filter(x => x !== p);
  view.list = "all";
  await savePlaylists();
  render();
}
function addMenu(anchor, trackId) {
  document.getElementById("app-add-menu")?.remove();
  const close = () => menu.remove();
  const menu = h("div", { id: "app-add-menu", className: "app-popover", role: "menu" },
    ...store.playlists.map(p => h("button", { type: "button", role: "menuitem", textContent: p.name + (p.tracks.includes(trackId) ? " ✓" : ""),
      onclick: async () => { close(); if (!p.tracks.includes(trackId)) { p.tracks.push(trackId); await savePlaylists(); render(); toast(`Added to ${p.name}`); } } })),
    h("button", { type: "button", role: "menuitem", textContent: "New playlist…", onclick: async () => { close(); const p = await newPlaylist(trackId); if (p) toast(`Added to ${p.name}`); } }),
  );
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${Math.min(innerHeight - menu.offsetHeight - 8, r.bottom + 4)}px`;
  menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  setTimeout(() => addEventListener("pointerdown", e => { if (!menu.contains(e.target)) close(); }, { once: true }), 0);
}
async function movePlaylistTrack(id, by) {
  const p = store.playlists.find(p => p.id === view.list);
  const i = p?.tracks.indexOf(id);
  if (!(i > 0) && by < 0) return;
  p.tracks.splice(i, 1);
  p.tracks.splice(i + by, 0, id);
  await savePlaylists();
  render();
}
async function removeFromPlaylist(id) {
  const p = store.playlists.find(p => p.id === view.list);
  if (!p) return;
  p.tracks = p.tracks.filter(x => x !== id);
  await savePlaylists();
  render();
}

// Prompt and confirm boxes in the page's own dialog style.
function ask(title, label, value = "") {
  return new Promise(resolve => {
    const input = h("input", { type: "text", value, "aria-label": label, maxLength: 80 });
    const dlg = h("dialog", { className: "app-dialog" },
      h("form", { method: "dialog" }, h("h3", { textContent: title }), input,
        h("div", { className: "music-row" }, h("button", { value: "cancel", textContent: "Cancel" }), h("button", { value: "ok", textContent: "OK", className: "primary" }))));
    dlg.onclose = () => { resolve(dlg.returnValue === "ok" ? input.value : null); dlg.remove(); };
    document.body.append(dlg);
    dlg.showModal();
    input.select();
  });
}
function confirmBox(text) {
  return new Promise(resolve => {
    const dlg = h("dialog", { className: "app-dialog" },
      h("form", { method: "dialog" }, h("p", { textContent: text }),
        h("div", { className: "music-row" }, h("button", { value: "cancel", textContent: "Cancel" }), h("button", { value: "ok", textContent: "OK", className: "primary" }))));
    dlg.onclose = () => { resolve(dlg.returnValue === "ok"); dlg.remove(); };
    document.body.append(dlg);
    dlg.showModal();
  });
}

async function pickFolder() {
  const path = await invoke("library_pick_folder");
  if (!path) return false;
  try {
    await invoke("library_add_folder", { path });
  } catch (e) {
    toast(String(e));
    return false;
  }
  await refresh();
  return true;
}

// First run: ask for the music folder.
function showWelcome() {
  if (document.getElementById("app-welcome")) return;
  const dlg = h("dialog", { id: "app-welcome", className: "app-dialog app-welcome" },
    h("h2", { textContent: "Welcome to Umadle" }),
    h("p", { textContent: "Umas dance to your own music. Choose the folder your music is in: Umadle finds the beat of every song (once, then it remembers), and you can make playlists from them." }),
    h("div", { className: "music-row" },
      h("button", { type: "button", textContent: "Not now", onclick: () => dlg.close() }),
      h("button", { type: "button", className: "primary", textContent: "Choose music folder", onclick: async () => { if (await pickFolder()) dlg.close(); } })),
  );
  dlg.onclose = () => dlg.remove();
  document.body.append(dlg);
  dlg.showModal();
}

// --- YouTube download card -------------------------------------------------------------------------
const ytJobs = new Map();
let ytList;
function buildYoutubeCard(group) {
  const input = h("input", { type: "text", inputMode: "url", placeholder: "Paste a YouTube video or playlist link", "aria-label": "YouTube link", autocomplete: "off", spellcheck: false });
  ytList = h("ul", { className: "app-yt-jobs" });
  const form = h("form", { className: "music-row app-yt-form", onsubmit: async e => {
    e.preventDefault();
    const url = input.value.trim();
    if (!url) return;
    try {
      const job = await invoke("yt_download", { url });
      ytJobs.set(job, { state: "setup", title: url, percent: 0 });
      input.value = "";
      renderYt();
    } catch (err) {
      toast(String(err));
    }
  } }, input, h("button", { type: "submit", textContent: "Download" }));
  group.querySelector(".song-card")?.after(h("section", { className: "duet-card app-yt", "aria-labelledby": "app-yt-title" },
    h("h3", { id: "app-yt-title" }, "Download from YouTube"),
    form,
    h("small", { textContent: "Saves the audio into your music folder (YouTube), then finds its beat. Only download what you have the right to." }),
    ytList));
}
function renderYt() {
  ytList.replaceChildren(...[...ytJobs.entries()].reverse().slice(0, 8).map(([, j]) => h("li", { className: `app-yt-job ${j.state}` },
    h("span", { textContent: j.title || "YouTube", translate: false }),
    h("small", { textContent: j.state === "setup" ? "Getting ready…" : j.state === "error" ? j.message : j.state === "done" ? "Done" :
      `${j.count > 1 ? `${j.index} of ${j.count}: ` : ""}${Math.round(j.percent)}%` }),
    h("i", { style: `--p:${j.state === "done" ? 100 : j.percent}%` }))));
}

// --- Device audio ----------------------------------------------------------------------------------
// Beat sync to whatever the device is playing: a silent loop stands in for the song, and the live
// beat (from Rust) keeps its tempo and offset up to date, so the page's dance sync, stage effects and
// crowd follow the music.
let live = null; // { latency, dropAt }
const liveBtn = h("button", { type: "button", "data-source": "live", "aria-pressed": "false", textContent: "Device audio" });
const liveCard = h("div", { id: "app-live", className: "music-source", hidden: true });
function silentWav(seconds = 60, rate = 8000) {
  const n = seconds * rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  return new File([buf], "Device audio.wav", { type: "audio/wav" });
}
async function startLive() {
  let device;
  try {
    device = await invoke("live_start");
  } catch (e) {
    toast(String(e));
    return;
  }
  live = { latency: Number(localStorage.getItem("uma-app-live-latency") ?? 0) || 0, dropAt: 0, device };
  await playSilentLoop();
  renderLive();
}
const playSilentLoop = () => hooks.playTracks([{ file: silentWav(), title: "Device audio", live: true, embeddedCover: null,
                                                 tempo: { custom: true, bpm: 120, offset: 0, confidence: 0, bpmDoubt: true } }], 0);
function stopLive() {
  if (!live) return;
  live = null;
  invoke("live_stop");
  renderLive();
}
function renderLive(beat) {
  liveBtn.setAttribute("aria-pressed", String(!!live));
  liveCard.replaceChildren(...[
    h("div", { className: "music-row" },
      live ? h("button", { type: "button", textContent: "Stop listening", onclick: stopLive })
           : h("button", { type: "button", className: "primary", textContent: "Listen to device audio", onclick: startLive }),
      live && h("span", { className: "music-badge", id: "app-live-bpm", textContent: beat && !beat.silent ? `${Math.round(beat.bpm)} BPM` : "Listening…" })),
    live && h("div", { className: "music-row" },
      h("small", { textContent: "In time?" }),
      h("button", { type: "button", textContent: "Earlier", onclick: () => nudgeLive(-0.02) }),
      h("output", { id: "app-live-latency", textContent: `${Math.round(live.latency * 1000)} ms` }),
      h("button", { type: "button", textContent: "Later", onclick: () => nudgeLive(0.02) })),
    h("small", { textContent: `Listens to what this PC is playing${live?.device ? ` (${live.device})` : ""} and dances to the beat. A saved video has the last part it heard.` }),
  ].filter(Boolean)); // live && … leaves false/null, which replaceChildren would print
}
function nudgeLive(by) {
  live.latency = Math.round((live.latency + by) * 1000) / 1000;
  try { localStorage.setItem("uma-app-live-latency", String(live.latency)); } catch {}
  document.getElementById("app-live-latency").textContent = `${Math.round(live.latency * 1000)} ms`;
}
function onLiveBeat(beat) {
  if (!live || live.exporting) return;
  if (!hooks.playing()?.live) return stopLive(); // something else is playing now
  const bpmEl = document.getElementById("app-live-bpm");
  if (bpmEl) bpmEl.textContent = beat.silent ? "Listening…" : `${Math.round(beat.bpm)} BPM`;
  const t = hooks.songTime();
  if (t == null) return;
  const period = 60 / beat.bpm;
  // The next beat, in the silent loop's own time (what the page's grid counts in).
  const next = t + beat.next + live.latency;
  const offset = ((next % period) + period) % period;
  const n = Math.max(1, Math.ceil(hooks.duration() / period));
  const k = Math.floor((t - offset) / period);
  const now = performance.now();
  if (beat.drop) live.dropAt = now;
  const unsure = beat.silent || beat.confidence < 0.12;
  hooks.setTempo({
    bpm: beat.bpm, offset, confidence: beat.confidence,
    energy: String(Math.min(9, Math.floor(beat.level * 10))).repeat(n),
    drops: now - live.dropAt < 6000 ? [((k % n) + n) % n] : [],
    ...(unsure ? { bpmDoubt: true } : {}),
  });
}

// Saving a video while listening: the last part heard (as long as the video) becomes the song for
// it, its beat found like a library song's, playing silently while it's filmed; then back to listening.
document.addEventListener("click", async e => {
  const go = e.target.closest?.("#save-go");
  if (!go || !live || live.exporting === "go") return;
  const { format, length } = hooks.exportSettings();
  if (format === "gif" || go.classList.contains("busy")) return; // a GIF has no sound; busy: Cancel
  e.preventDefault();
  e.stopImmediatePropagation();
  if (live.exporting) return;
  const seconds = typeof length === "number" ? length : 30;
  live.exporting = "clip";
  let clip;
  try {
    clip = await invoke("live_clip", { seconds });
  } catch (err) {
    live.exporting = null;
    return toast(`Device audio: ${err}`);
  }
  const a = clip.analysis;
  hooks.mute(true);
  try {
    await hooks.playTracks([{ file: new LazyFile(clip.url, "Device audio.wav", clip.size, "audio/wav"), title: "Device audio", liveClip: true,
                              embeddedCover: null, tempo: trackTempo({ analysis: a }) ?? { custom: true, bpm: 120, offset: 0, confidence: 0, bpmDoubt: true } }], 0);
    live.exporting = "go";
    go.click();
    live.exporting = "filming";
    while (hooks.filming()) await new Promise(r => setTimeout(r, 300));
  } finally {
    hooks.mute(false);
    if (live) {
      live.exporting = null;
      await playSilentLoop();
    }
  }
}, true);

// --- Imports (Stage tab) ---------------------------------------------------------------------------
let importList;
function buildImportCard(group) {
  importList = h("ul", { className: "app-imports" });
  group.append(h("section", { className: "duet-card app-import", "aria-labelledby": "app-import-title" },
    h("h3", { id: "app-import-title" }, "Your models"),
    h("div", { className: "music-row" },
      h("button", { type: "button", textContent: "Import prop", title: "A .glb, .gltf or .vrm model to place in Props", onclick: () => importModel("prop") }),
      h("button", { type: "button", textContent: "Import stage", title: "A .glb scene to use as a stage", onclick: () => importModel("stage") })),
    h("small", { textContent: "Imported models stay on this device. Props show up under Your models in Props; stages under Your stages." }),
    importList));
  renderImports();
}
async function renderImports() {
  const items = await invoke("import_list");
  importList.replaceChildren(...items.map(i => h("li", { className: "app-import-item" },
    h("img", { alt: "", src: i.hasThumb ? `thumbs/${i.kind === "stage" ? "stages" : "props"}/${i.id}.webp` : "app/cube.svg" }),
    h("span", {}, h("b", { textContent: i.name, translate: false }), h("small", { textContent: i.kind === "stage" ? `Stage · ${i.scale === 1 ? "metres" : `×${i.scale}`}` : "Prop" })),
    i.kind === "stage" && h("button", { type: "button", textContent: "Size", title: "Change the stage's size", onclick: () => restage(i) }),
    h("button", { type: "button", textContent: "Remove", onclick: async () => {
      if (await confirmBox(`Remove ${i.name}?`)) { await invoke("import_remove", { id: i.id }); renderImports(); toast("Removed. It goes from the lists when Umadle restarts."); }
    } }))));
}
async function measure(id, kind, scale) {
  const THREE = await import("three");
  const { GLTFLoader } = await import("../vendor/three/GLTFLoader.js");
  const gltf = await new GLTFLoader().loadAsync(`props/lib/${id}.glb`);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const big = Math.max(size.x, size.y, size.z) || 1;
  // Props are scaled to fit an uma's hands or stand beside her; stages are taken as metres
  // (centimetre exports, a few hundred units across or more, are scaled down).
  scale ??= kind === "prop" ? 0.6 / big : big > 400 ? 0.01 : 1;
  // A thumbnail from three-quarters above.
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(256, 256, false);
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, 5, 4);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 2.2), sun, root);
  const cam = new THREE.PerspectiveCamera(30, 1, big / 100, big * 20);
  const dist = big * 2.1;
  cam.position.set(center.x + dist * 0.6, center.y + dist * 0.45, center.z + dist * 0.75);
  cam.lookAt(center);
  renderer.render(scene, cam);
  const thumb = renderer.domElement.toDataURL("image/webp", 0.85);
  renderer.dispose();
  return { size: [size.x, size.y, size.z], minY: box.min.y, center: [center.x, center.z], scale, thumb };
}
async function importModel(kind, path) {
  let item;
  try {
    item = await invoke(path ? "import_path" : "import_pick", path ? { kind, path } : { kind });
  } catch (e) {
    return toast(String(e));
  }
  if (!item) return;
  toast(`Reading ${item.name}…`, 20000);
  try {
    const m = await measure(item.id, kind);
    await invoke("import_finish", { m: { id: item.id, name: item.name, ...m } });
  } catch (e) {
    await invoke("import_remove", { id: item.id });
    return toast(`Couldn't use that model: ${e.message ?? e}`);
  }
  toast(kind === "prop" ? "Imported. Reloading so it's in Props…" : "Imported. Reloading so it's in the stage list…");
  if (!window.__noReload) setTimeout(() => location.reload(), 1200);
  return item.id;
}
async function restage(i) {
  const v = await ask(`Size of ${i.name}`, "Scale (1 = the model is in metres)", String(i.scale));
  const scale = Number(v);
  if (!(scale > 0)) return;
  const m = await measure(i.id, "stage", scale);
  await invoke("import_finish", { m: { id: i.id, name: i.name, ...m, thumb: null } });
  toast("Resized. Reloading…");
  setTimeout(() => location.reload(), 1000);
}

// --- Saving exports ----------------------------------------------------------------------------------
// The page saves photos, GIFs and videos with a download link; in the app they go through a save
// dialog straight to disk instead (WebView downloads are clumsy).
function saveLink(a) {
  const name = a.download, href = a.href;
  fetch(href).then(r => r.arrayBuffer()).then(bytes => invoke("save_export", bytes, { headers: { "x-name": encodeURIComponent(name) } }))
    .then(path => path && toast(`Saved ${path.split(/[\\/]/).pop()}`))
    .catch(e => toast(`Couldn't save: ${e}`));
}
const isSave = a => a?.download && /^(blob|data):/.test(a.href);
const realClick = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () {
  if (isSave(this)) return saveLink(this);
  return realClick.call(this);
};
document.addEventListener("click", e => {
  const a = e.target.closest?.("a[download]");
  if (isSave(a)) { e.preventDefault(); saveLink(a); }
}, true);

// --- Start ---------------------------------------------------------------------------------------
(async () => {
  hooks = await hooksReady();
  const group = document.getElementById("group-music");
  buildLibraryCard(group);
  buildYoutubeCard(group);
  const sources = group.querySelector(".music-sources");
  sources?.append(liveBtn);
  sources?.closest(".field")?.after(liveCard);
  liveBtn.onclick = () => {
    for (const b of sources.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === liveBtn));
    group.querySelectorAll(".music-source").forEach(s => { s.hidden = s !== liveCard; });
    renderLive();
  };
  // Back from Device audio to another source: the page's own buttons take over.
  sources?.addEventListener("click", e => { if (e.target.closest("button") && e.target.closest("button") !== liveBtn) liveCard.hidden = true; }, true);
  buildImportCard(document.getElementById("group-stage"));
  renderLive();

  await listen("library-progress", e => { progress = e.payload.phase === "done" ? null : e.payload; renderStatus(); });
  await listen("library-changed", () => refresh());
  // The last events of a job carry no title: keep the one it had.
  await listen("yt-progress", e => { const was = ytJobs.get(e.payload.job); ytJobs.set(e.payload.job, { ...e.payload, title: e.payload.title || was?.title || "" }); renderYt(); if (e.payload.state === "error") toast(e.payload.message); });
  await listen("live-beat", e => onLiveBeat(e.payload));
  await listen("live-error", e => toast(`Device audio: ${e.payload}`));
  // Models dropped on the window: a prop, or a stage when the Stage tab is open.
  await listen("tauri://drag-drop", async e => {
    const models = (e.payload.paths ?? []).filter(p => /\.(glb|gltf|vrm)$/i.test(p));
    if (!models.length) return;
    const kind = !document.getElementById("group-stage")?.hidden && /\.glb$/i.test(models[0]) ? "stage" : "prop";
    await importModel(kind, models[0]);
  });
  await refresh();
  loaded = true;
  if (!store.folders.length) showWelcome();
  else if (!hooks.playing()) window.umadleApp.randomSong();
  // Keep the playing row marked as songs change (autoplay, the queue's own arrows).
  let lastPlaying;
  setInterval(() => {
    const id = hooks.playing()?.libraryId;
    if (id !== lastPlaying) { lastPlaying = id; renderList(); }
  }, 1000);
})();
window.umadleApp.importModel = importModel; // also for drag-and-drop tests
