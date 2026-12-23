// Expression / Eyes / Mouth pickers (Customise's Uma tab and the per-uma stage menu): ‹ [preview ▾] › [reset].
// The button opens a grid of previews (thumbs/face-parts, made by face-thumbs.html) under its row,
// one per distinct atlas cell (EXPRESSIONS often share one), or for Expression one whole face per
// expression, plus Auto: the dance's own face.
import { EXPRESSIONS, eyesKey, faceKey, faceKeys, mouthKey } from "./umac.js?v=ce70a3f1";

const RESET_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
export const resetIcon = () => RESET_ICON;

// field: the .field element to fill. part: "face" | "eyes" | "mouth". get(): the current name ("Auto" or an
// EXPRESSIONS name). set(name): applies one. t: translates. Returns { sync, close }.
export function facePicker(field, { part, label, get, set, t = s => s, disabled = () => false }) {
  const keys = part === "face" ? new Map(Object.keys(EXPRESSIONS).filter(name => EXPRESSIONS[name]).map(name => [faceKey(name), name]))
    : faceKeys()[part === "eyes" ? "eyes" : "mouths"];
  const keyOf = part === "face" ? faceKey : part === "eyes" ? eyesKey : name => (mouthKey(name) === null ? null : String(mouthKey(name)));
  const options = [["Auto", null], ...[...keys].map(([key, name]) => [name, key])];
  const src = key => `thumbs/face-parts/${part === "eyes" ? "eyes" : part === "face" ? "face" : "mouth"}-${key}.webp`;
  const id = field.dataset.id;
  field.classList.add("face-part", `face-part-${part}`);
  field.innerHTML = `<label for="${id}">${t(label)}</label><div class="cycle">` +
    `<button type="button" class="step prev" aria-label="${t("Previous")} ${t(label).toLowerCase()}"></button>` +
    `<button type="button" class="choice" id="${id}" aria-expanded="false" aria-controls="${id}-grid"><img alt="" hidden><span></span></button>` +
    `<button type="button" class="step" aria-label="${t("Next")} ${t(label).toLowerCase()}"></button>` +
    `<button type="button" class="rand reset" title="${t("Reset to Auto")}" aria-label="${t("Reset")} ${t(label).toLowerCase()}">${RESET_ICON}</button></div>` +
    `<div class="face-grid" id="${id}-grid" role="listbox" aria-label="${t(label)}" hidden></div>`;
  const [prev, choice, next, reset] = field.querySelectorAll(".cycle > button");
  const img = choice.querySelector("img"), text = choice.querySelector("span"), grid = field.querySelector(".face-grid");
  const current = () => { const key = get() === "Auto" ? null : keyOf(get()); return Math.max(0, options.findIndex(([, k]) => k === key)); };
  const choose = i => { if (!disabled()) set(options[i][0]); };

  function fillGrid() {
    if (grid.childElementCount) return;
    grid.append(...options.map(([name, key], i) => {
      const tile = Object.assign(document.createElement("button"), { type: "button", className: "face-tile", title: t(name) });
      tile.setAttribute("role", "option");
      tile.dataset.i = i;
      if (key === null) tile.append(Object.assign(document.createElement("b"), { textContent: t("Auto") }));
      else tile.append(Object.assign(document.createElement("img"), { src: src(key), alt: t(name), loading: "lazy", decoding: "async" }));
      tile.onclick = () => { choose(i); close(); choice.focus(); };
      return tile;
    }));
  }
  function open(on) {
    if (on) fillGrid();
    grid.hidden = !on;
    choice.setAttribute("aria-expanded", on);
    if (on) { sync(); grid.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }
  }
  function close() { open(false); }
  function sync() {
    const i = current(), [name, key] = options[i];
    const own = get();
    img.hidden = key === null;
    if (key !== null && !img.src.endsWith(src(key))) img.src = src(key);
    text.textContent = key === null ? t("Auto") : t(own !== "Auto" && keyOf(own) === key ? own : name);
    reset.disabled = key === null || disabled();
    for (const b of [prev, next, choice]) b.disabled = disabled();
    for (const tile of grid.children) tile.setAttribute("aria-selected", +tile.dataset.i === i);
  }
  choice.onclick = () => open(grid.hidden);
  prev.onclick = () => choose((current() - 1 + options.length) % options.length);
  next.onclick = () => choose((current() + 1) % options.length);
  reset.onclick = () => choose(0);
  grid.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.stopPropagation(); close(); choice.focus(); return; }
    const tiles = [...grid.children], at = tiles.indexOf(document.activeElement);
    if (at < 0) return;
    const cols = Math.max(1, Math.round(grid.clientWidth / tiles[0].offsetWidth));
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + cols, ArrowUp: at - cols }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    tiles[Math.min(tiles.length - 1, Math.max(0, to))].focus();
  });
  sync();
  return { sync, close };
}
