// Emote folders and the emote rows' gallery button. Customise's Moves tab and the per-uma stage menu
// open the shared #gallery as Dance does (index.html's emoteGallery): every emote's preview
// (thumbs/emotes/<id>.webp, made by thumbs.html?emotes) in a collapsible dropdown per folder. The
// emote sequence's step selects list them in <optgroup>s by the same folders.

const RACE = /^(victory|runner-up-\d+|defeated-\d+)$/;
const IDLE = new Set(["standing-idle", "sitting-idle"]);
const MOODS = new Set(["happy", "laugh", "surprised", "bashful", "exasperated", "tired", "arms-crossed"]);
export const EMOTE_FOLDERS = ["Idle", "Gestures", "Moods", "Cheers", "Party Dances", "Lobby", "Race Results"];
export function emoteFolder(id) {
  if (IDLE.has(id)) return "Idle";
  if (RACE.test(id)) return "Race Results";
  if (MOODS.has(id)) return "Moods";
  return "Gestures";
}
// An entry's folder: its own "folder" (tools/extract_mode.py's), else by id.
const folderOf = entry => entry.folder ?? emoteFolder(entry.id);
// [[folder, entries]] in folder order, skipping empty folders.
export const emoteGroups = entries => EMOTE_FOLDERS
  .map(folder => [folder, entries.filter(entry => folderOf(entry) === folder)])
  .filter(([, list]) => list.length);

// Options for a <select> of emotes, in <optgroup>s by folder.
export function groupedEmoteOptions(entries, t) {
  return emoteGroups(entries).map(([folder, list]) => {
    const group = document.createElement("optgroup");
    group.label = t(folder);
    group.append(...list.map(({ name, id }) => new Option(t(name), id)));
    return group;
  });
}

export const emoteThumb = id => `thumbs/emotes/${encodeURIComponent(id)}.webp`;

// The emote row's button, as Dance's: the current emote's preview and name over the (hidden) select,
// which stays the source of truth (emote-sequence.js and uma-menu.js set its options, value and
// disabled state). Clicking it calls open(button), which opens the gallery. Returns { sync }.
export function emoteGalleryButton(select, { t = s => s, open }) {
  const wrap = select.closest(".expr-select-wrap");
  wrap.classList.add("emote-choice-wrap");
  select.classList.add("emote-select");
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");
  const button = Object.assign(document.createElement("button"), { type: "button", className: "choice emote-choice" });
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  const img = Object.assign(document.createElement("img"), { alt: "", hidden: true, decoding: "async" });
  const text = document.createElement("span");
  button.append(img, text);
  wrap.append(button);
  const label = wrap.closest(".field")?.querySelector(`label[for="${select.id}"]`);
  if (label) { label.htmlFor = ""; label.onclick = () => button.focus(); }
  button.onclick = () => { if (!select.disabled) open(button); };
  function sync() {
    const option = select.selectedOptions[0] ?? select.options[0];
    const value = option?.value ?? "";
    const pictured = !!value && value !== "sequence";
    img.hidden = !pictured;
    if (pictured && !img.src.endsWith(emoteThumb(value))) img.src = emoteThumb(value);
    text.textContent = option?.text ?? "";
    button.title = option?.text ?? "";
    button.disabled = select.disabled;
  }
  new MutationObserver(sync).observe(select, { attributes: true, attributeFilter: ["disabled"] });
  select.addEventListener("change", sync);
  sync();
  return { sync, button };
}

// Which gallery dropdowns are shut, kept on this device (all open at first).
const CLOSED_KEY = "uma-emote-folders-closed";
let closed;
try { closed = new Set(JSON.parse(localStorage.getItem(CLOSED_KEY)) || []); } catch { closed = new Set(); }
export const emoteFolderOpen = folder => !closed.has(folder);
export function setEmoteFolderOpen(folder, open) {
  if (open) closed.delete(folder); else closed.add(folder);
  try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed])); } catch {}
}
