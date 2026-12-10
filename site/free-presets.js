import { PRESET_LIMIT, presetName } from "./account.js?v=73e2a106";

export function setupPresetPicker(root, { account, kind, busy, capture, load, remove, t }) {
  const form = root.querySelector("form"), select = root.querySelector("select");
  const name = form.querySelector("input"), status = root.querySelector("[role=status]");
  const loadButton = root.querySelector("[data-load]");
  const renameButton = root.querySelector("[data-rename]");
  const removeButton = root.querySelector("[data-delete]");
  let working = false;
  const selected = () => account.listPresets(kind).find(row => row.id === select.value);
  const say = message => { status.textContent = t(message); status.hidden = !message; };
  function refresh(id = select.value) {
    const entries = account.listPresets(kind);
    select.replaceChildren(new Option(t("Choose a saved entry"), ""),
      ...entries.map(row => Object.assign(new Option(row.name, row.id), { translate: false })));
    select.value = entries.some(row => row.id === id) ? id : "";
    for (const button of [loadButton, renameButton, removeButton]) button.disabled = working || !select.value;
    form.querySelector("[type=submit]").disabled = working || entries.length >= PRESET_LIMIT;
  }
  select.onchange = () => { name.value = selected()?.name ?? ""; refresh(); say(""); };
  account.onChange(() => refresh());

  async function act(fn) {
    if (busy() || working) return;
    working = true;
    refresh();
    say("");
    try { await fn(); }
    catch (error) {
      console.warn("Free mode preset:", error);
      say(error?.presetMessage ?? "Couldn’t apply that saved entry.");
    } finally {
      working = false;
      refresh();
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const label = presetName(name.value);
    if (!label || account.listPresets(kind).length >= PRESET_LIMIT) return;
    act(async () => {
      const id = account.newPresetId();
      const data = await capture(id);
      if (!account.editPreset(kind, { id, name: label, data })) {
        await remove?.(id);
        return say("Couldn’t save that entry.");
      }
      refresh(id);
      name.value = label;
      say("Saved.");
    });
  };
  // Refresh can clear the text field before an operation starts, so capture the entry first.
  loadButton.onclick = () => {
    const row = selected();
    if (row) act(async () => say(await load(row.data, row.id) ?? "Loaded."));
  };
  renameButton.onclick = () => {
    const row = selected(), label = presetName(name.value);
    if (row && label) act(() => {
      if (account.editPreset(kind, { ...row, name: label })) { name.value = label; say("Renamed."); }
    });
  };
  removeButton.onclick = () => {
    const row = selected();
    if (row) act(async () => {
      if (account.editPreset(kind, { id: row.id, deleted: true })) {
        name.value = "";
        await remove?.(row.id);
        say("Deleted.");
      }
    });
  };
  refresh();
}

// Local media and filenames stay on the device. Keep the original store for existing presets.
export async function presetLocalMedia(id, value) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("umadle-free-presets", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("audio");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("audio", value === undefined ? "readonly" : "readwrite");
      const audio = transaction.objectStore("audio");
      const request = value === undefined ? audio.get(id) : value === null ? audio.delete(id) : audio.put(value, id);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
