// The Settings dialog. Changes apply as they're made; onSetting listeners (main.js) do the applying.
import { EASES } from "./model.js?v=28ee42dd";
import { GROUPS } from "./commands.js?v=baf284d4";
import { media, projects, resetSettings, setSetting, settings } from "./store.js?v=e3dfaa0a";
import { bytes, confirmBox, dialog, h, icon, iconButton, selectField, toast, toggleField } from "./util.js?v=aacc31de";

const THEMES = [["auto", "Match Umadle", null, null], ["light", "Light", "#ffffff", "#ffdcea"], ["dark", "Dark", "#2d2936", "#1c1a21"], ["midnight", "Midnight", "#20222b", "#0c0d11"]];
const ACCENTS = ["#e0559a", "#e23b3f", "#e8842a", "#d8ad14", "#2fa862", "#2b9fb0", "#3f7fe0", "#8c62d8"];

export function settingsDialog(S, first = "general") {
  const page = h("div.set-page"), tabs = h("nav.set-tabs", { role: "tablist" });
  const row = (label, ctl, note) => h("div.row", h("span.row-label", label), h("div.row-ctl", ctl.el ?? ctl), note && h("p.note", note));
  const toggle = (key, label, note) => row(label, toggleField({ value: settings[key], label, onInput: v => setSetting(key, v) }), note);
  const choose = (key, label, options, note, num = false) => row(label, selectField({ value: String(settings[key]), options, label, onInput: v => setSetting(key, num ? +v : v) }), note);
  const PAGES = {
    general: ["General", () => [
      choose("autosave", "Autosave", [["0", "Off"], ["1", "Every minute"], ["2", "Every 2 minutes"], ["5", "Every 5 minutes"], ["10", "Every 10 minutes"], ["15", "Every 15 minutes"], ["30", "Every 30 minutes"]], "Keeps the last 8 saves in your browser under File.", true),
      toggle("tips", "Show tips"),
      toggle("loop", "Loop playback"), toggle("film", "Play across scenes"),
      h("h3", "Reset"), h("div.btns", h("button.btn.small", { type: "button", onclick: async () => { if (await confirmBox({ title: "Reset all settings?", text: "Resets theme, layout, shortcuts and preferences to defaults. Projects aren't affected.", ok: "Reset", danger: true })) { resetSettings(); open("general"); } } }, "Reset all settings")),
    ]],
    look: ["Look and layout", () => {
      const themes = h("div.themes", { role: "radiogroup", ariaLabel: "Theme" }, THEMES.map(([id, label, a, b]) => h("button", { type: "button", role: "radio", "aria-checked": String(settings.theme === id), style: a ? { "--a": a, "--b": b } : {}, onclick: () => { setSetting("theme", id); open("look"); } }, h("i", { class: a ? "" : "split" }), h("span", label))));
      const own = h("input", { type: "color", value: settings.accent, ariaLabel: "Custom colour", oninput: () => setSetting("accent", own.value) });
      return [themes, row("Highlight colour", h("div.accents", ACCENTS.map(c => h("button", { type: "button", style: { "--c": c }, title: c, ariaLabel: `Highlight ${c}`, "aria-pressed": String(settings.accent === c), onclick: () => { setSetting("accent", c); open("look"); } })), own)),
        choose("scale", "Interface size", [["0.85", "Smallest"], ["0.92", "Small"], ["1", "Normal"], ["1.12", "Large"], ["1.25", "Largest"]], null, true), choose("density", "Spacing", [["comfortable", "Comfortable"], ["compact", "Compact"]]),
        choose("side", "Library", [["left", "Left"], ["right", "Right"]], "Properties move to the other side."), choose("motion", "Interface motion", [["auto", "Match device"], ["reduced", "Reduced"], ["full", "Full"]])];
    }],
    stage: ["Viewing", () => [
      choose("quality", "Preview quality", [["0.5", "Half"], ["0.75", "Three quarters"], ["1", "Full"]], "Preview only. Exports are always full quality.", true),
      choose("fpsCap", "Frame rate limit", [["0", "Unlimited"], ["60", "60"], ["30", "30"]], null, true),
      toggle("trueFps", "Match project frame rate", "Preview exact export frames instead of smoother playback."),
      choose("mirror", "Mirror floor", [["0", "Off"], ["1", "Low"], ["2", "Standard"], ["3", "High"]], null, true),
      choose("calm", "Flashing effects", [["auto", "Match device"], ["off", "Show"], ["on", "Pause"]], "Pauses flashing effects while editing. Still exported."),
      h("h3", "Free view"), toggle("grid", "Floor grid"), toggle("motionPaths", "Motion paths", "Show the movement path of the selected item."), toggle("frameGuides", "Frame guides", "Rule of thirds and safe area. Never exported."),
    ]],
    animate: ["Animating", () => [
      choose("defaultEase", "Default easing", EASES.map(e => [e[0], e[1]])),
      toggle("autoKey", "Auto-keyframe", "Set a keyframe at the playhead whenever you edit."),
      toggle("snap", "Timeline snapping", "Beats, clips, keyframes and markers. Hold Alt to bypass."), toggle("snapMove", "Snap to grid", "Move in 5 cm and 5° steps."),
      h("h3", "Posing"), toggle("ghosts", "Show nearby poses", "Red for the previous pose, blue for the next."), toggle("poseWhole", "Keyframe whole body", "When off, only changed joints are keyframed over moves."), toggle("poseLimits", "Joint limits"), toggle("fingers", "Always show fingers"),
    ]],
    keys: ["Shortcuts", () => keysPage()],
    storage: ["Storage", () => storagePage()],
  };
  function keysPage() {
    const { C, keyFor, show, chord, byKey } = S.commands, box = h("div.keys");
    let listening = null;
    const stop = () => { if (listening) { listening.b.classList.remove("listening"); listening.b.textContent = show(keyFor(listening.id)) || "None"; listening = null; } };
    const draw = () => box.replaceChildren(...GROUPS.flatMap(g => [h("h3", g), ...Object.values(C).filter(c => c.group === g).map(c => {
      const b = h("button.bind", { type: "button", ariaLabel: `Shortcut for ${c.label}`, onclick: () => { const was = listening?.b === b; stop(); if (was) return; listening = { id: c.id, b }; b.classList.add("listening"); b.textContent = "Press keys…"; } }, show(keyFor(c.id)) || "None");
      return h("div.keyrow", h("span", c.label.replace(/…$/, "")), h("span.row-ctl", settings.keys[c.id] !== undefined && iconButton("undo", "Reset shortcut", () => { const k = { ...settings.keys }; delete k[c.id]; setSetting("keys", k); draw(); }), b));
    })]));
    box.addEventListener("keydown", e => {
      if (!listening) return;
      e.preventDefault(); e.stopPropagation();
      const k = chord(e);
      if (!k) return;
      if (k === "Escape") return stop();
      const id = listening.id, clash = byKey(k), next = { ...settings.keys, [id]: k === "Backspace" || k === "Delete" ? "" : k };
      if (clash && clash.id !== id && next[id]) { next[clash.id] = ""; toast(`${show(k)} was used by ${clash.label.replace(/…$/, "")}, which now has no shortcut.`, { ms: 4200 }); }
      setSetting("keys", next);
      listening = null;
      draw();
    });
    draw();
    return [h("p.note", "Click a shortcut to rebind, or press Backspace to clear."), h("div.btns", h("button.btn.small", { type: "button", onclick: () => { setSetting("keys", {}); draw(); } }, "Reset all shortcuts")), box];
  }
  function storagePage() {
    const box = h("div.versions"), sum = h("p.note", "Checking storage…");
    (async () => {
      const [list, sounds, pics, used] = await Promise.all([projects.list(), media.list("audio"), media.list("image"), navigator.storage?.estimate?.().catch(() => null)]), kept = await navigator.storage?.persisted?.().catch(() => false);
      sum.textContent = `${list.length} project${list.length === 1 ? "" : "s"} stored${used?.usage ? `, using ${bytes(used.usage)}${used.quota ? ` of ${bytes(used.quota)}` : ""}` : ""}. ${kept ? "Protected from automatic clearing." : "Your browser may clear this if space runs low, so save important projects to files."}`;
      const files = [...sounds, ...pics];
      box.replaceChildren(...files.length ? files.map(f => h("div", h("span", icon(f.kind === "image" ? "image" : "audio", 14), ` ${f.name}, ${bytes(f.file.size)}`), h("button.btn.small", { type: "button", onclick: async () => { if (await confirmBox({ title: `Delete ${f.name}?`, text: "Projects using this file will no longer have it.", ok: "Delete", danger: true })) { await media.remove(f.id); open("storage"); } } }, "Delete"))) : [h("p.empty", "Imported sounds and pictures appear here.")]);
    })().catch(e => { sum.textContent = `Couldn't read browser storage: ${e.message}`; });
    return [sum, h("h3", "Imported sounds and pictures"), box];
  }
  function open(id) {
    for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.id === id));
    page.replaceChildren(...PAGES[id][1]());
    page.scrollTop = 0;
  }
  tabs.append(...Object.entries(PAGES).map(([id, [label]]) => h("button", { type: "button", role: "tab", data: { id }, onclick: () => open(id) }, icon({ general: "gear", look: "sliders", stage: "eye", animate: "key", keys: "keyboard", storage: "disk" }[id], 16), label)));
  open(first);
  return dialog({ title: "Settings", cls: "settings", body: [tabs, page] });
}
