// Umadle Studio's small helpers: building elements, icons, menus, dialogs, toasts and the fields the
// inspector is made of. Nothing in here knows about projects or the stage.

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const mod = (a, n) => ((a % n) + n) % n;
export const round = (n, k = 1e4) => Math.round(n * k) / k;
export const uid = (p = "") => p + Math.random().toString(36).slice(2, 9);
export const smooth01 = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
export const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;
export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform ?? "");
export const TEST_HOST = /^(arando\.uk|localhost|127\.0\.0\.1)$/.test(location.hostname);

// h("button.icon.small", { title, onclick }, child, "text", ...). `on*` props are listeners, `data` a map of
// data attributes, `style` an object; anything the element has as a property is set as one.
export function h(tag, props = {}, ...children) {
  if (typeof props !== "object" || props === null || props instanceof Node || Array.isArray(props)) { children.unshift(props); props = {}; }
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k === "class") el.className = `${el.className} ${v}`.trim();
    else if (k === "style") for (const [p, x] of Object.entries(v)) p.startsWith("--") ? el.style.setProperty(p, x) : el.style[p] = x;
    else if (k === "data") Object.assign(el.dataset, v);
    else if (k.startsWith("on") || (k in el && k !== "list" && k !== "role")) el[k] = v;
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(3)) if (c !== null && c !== undefined && c !== false) el.append(c);
}

// --- Icons (24 px, drawn with the text's colour) ---
const ICONS = {
  uma: '<circle cx="12" cy="7.5" r="4"/><path d="M4.500 21v-1.500a7.500 6 0 0 1 15 0V21"/>',
  dance: '<circle cx="12" cy="4.300" r="2"/><path d="M4 5.500 9 9.500h6l5-4M9.500 9.500 10 14l-4.500 6.500M14.500 9.500 14 14l4.500 6.500M10 14h4"/>',
  emote: '<circle cx="12" cy="12" r="9"/><path d="M8 14c1 2 2.400 3 4 3s3-1 4-3M9 9.500v.01M15 9.500v.01"/>',
  pose: '<circle cx="12" cy="4" r="2"/><path d="M12 7.500v6M5 10l7-2.500L19 5M12 13.500 8.500 21M12 13.500l4 3.500 1 4"/>',
  prop: '<path d="M12 3 4 7v10l8 4 8-4V7zM4 7l8 4 8-4M12 11v10"/>',
  stage: '<path d="M4 5h16v14H4zM4 9c2.500 0 3.500-1.500 3.500-4M20 9c-2.500 0-3.500-1.500-3.500-4M4 15c2.500 0 3.500 1.500 3.500 4M20 15c-2.500 0-3.500 1.500-3.500 4"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  camera: '<path d="M3 7h11v10H3zM14 11l7-4v10l-7-4z"/>',
  light: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5.9 1.2.9 2.1h5.2c0-.9.3-1.6.9-2.1A6 6 0 0 0 12 3z"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  image: '<path d="M3 5h18v14H3z"/><circle cx="8.5" cy="10" r="1.6"/><path d="m4 18 5.5-5 3.5 3 3-2.6 4 3.6"/>',
  audio: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10.5v3"/>',
  jukebox: '<path d="M6 21V10a6 6 0 0 1 12 0v11zM9 21v-5h6v5M9 11h6"/>',
  fx: '<path d="m10 4 1.700 5.300L17 11l-5.300 1.700L10 18l-1.700-5.300L3 11l5.300-1.700zM18.500 3.500v4M16.500 5.500h4M18.500 16v4M16.500 18h4"/>',
  screen: '<path d="M3 5h18v12H3zM8 21h8M12 17v4"/><path d="m7 13 3-3 2 2 4-4"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none"/>',
  chair: '<path d="M7 3v9h10V3M7 6.500h10M5.500 12h13v4h-13zM7 16v5M17 16v5"/>',
  lasers: '<path d="M8 20 3 5M8 20 9.500 4M8 20 16 7M16 20l5-15M16 20 14.500 4M6 20h12"/>',
  bars: '<path d="M4 20v-6M8 20V8M12 20V4M16 20V10M20 20v-4"/>',
  ball: '<path d="M12 2v4M5 13a7 7 0 1 0 14 0 7 7 0 0 0-14 0zM5.500 10.500h13M5.500 15.500h13M12 6c-2.500 1.800-3.500 4-3.500 7s1 5.200 3.500 7c2.500-1.800 3.500-4 3.500-7S14.500 7.800 12 6z"/>',
  tree: '<path d="m12 3 4.500 6H14l4 5h-3l4 5H5l4-5H6l4-5H7.500zM12 19v3"/>',
  minus: '<path d="M5 12h14"/>', people: '<circle cx="8" cy="8" r="3"/><circle cx="16.500" cy="8.500" r="2.500"/><path d="M2.500 20v-1a5.500 5 0 0 1 11 0v1M16 14a5 4.500 0 0 1 5.500 4.500V20"/>',
  first: '<path d="M6 5v14M19 5 9 12l10 7z"/>', last: '<path d="M18 5v14M5 5l10 7-10 7z"/>',
  prev: '<path d="M16 5 7 12l9 7z"/>', next: '<path d="m8 5 9 7-9 7z"/>',
  loop: '<path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20M16.5 2.5 20 6l-3.5 3.500M20 13v1.500A3.5 3.5 0 0 1 16.5 18H4M7.5 21.5 4 18l3.5-3.5"/>',
  record: '<circle cx="12" cy="12" r="6" fill="currentColor"/>',
  key: '<path d="M12 4 20 12 12 20 4 12z"/>', keyOn: '<path d="M12 4 20 12 12 20 4 12z" fill="currentColor"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M4 4l16 16M9.5 5.900A9 9 0 0 1 12 5.500c6 0 9.5 6.5 9.5 6.500a16 16 0 0 1-3 3.700M6.2 7.700A16 16 0 0 0 2.5 12S6 18.5 12 18.500a9 9 0 0 0 4-.9"/>',
  lock: '<path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>', unlock: '<path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.6-1.6"/>',
  caret: '<path d="m9 6 6 6-6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="M6 6l12 12M18 6 6 18"/>', check: '<path d="m5 12.5 4.5 4.500L19 7.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>',
  copy: '<path d="M8 8h12v12H8zM4 16V4h12"/>', split: '<path d="M12 3v18M8 8 4 12l4 4M16 8l4 4-4 4"/>',
  undo: '<path d="M8 5 4 9l4 4M4 9h10a5.500 5.500 0 0 1 0 11h-3"/>', redo: '<path d="m16 5 4 4-4 4M20 9H10a5.5 5.5 0 0 0 0 11h3"/>',
  axes: '<path d="M10 14V4M10 14h10M10 14l-6 6M7.5 6.5 10 4l2.5 2.5M17.5 11.5 20 14l-2.5 2.5M4 16.5V20h3.5"/>',
  select: '<path d="m6 3 12 9.5-5.5.800L9.5 19z"/>', move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  rotate: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="9" ry="3.600"/><ellipse cx="12" cy="12" rx="3.600" ry="9"/>', scale: '<rect x="9" y="9" width="6" height="6" rx="1"/><path d="M4 9V4h5M20 15v5h-5M4 4l5 5M20 20l-5-5"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>', folder: '<path d="M3 6h6l2 2.500h10V19H3z"/>', save: '<path d="M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6"/>',
  gear: '<circle cx="12" cy="12" r="3.200"/><path d="M12 2.800v2.700M12 18.500v2.700M2.800 12h2.700M18.500 12h2.700M5.500 5.500l1.900 1.900M16.600 16.600l1.900 1.900M5.500 18.500l1.900-1.900M16.600 7.400l1.900-1.900"/>',
  bug: '<path d="M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0zM8 12H3.500M20.5 12H16M8 8 5 5.500M16 8l3-2.500M8 16l-3 2.500M16 16l3 2.500M9.5 5 8.5 3M14.5 5l1-2"/>',
  film: '<path d="M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5.5 5.5"/>', popout: '<path d="M10 5H5v14h14v-5M14 4h6v6M20 4l-9 9"/>',
  grid: '<path d="M4 4h16v16H4zM4 9.300h16M4 14.700h16M9.3 4v16M14.7 4v16"/>', layout: '<path d="M3 4h18v16H3zM14 4v16M14 12h7"/>',
  marker: '<path d="M7 21V3M7 4h11l-3 4 3 4H7"/>', magnet: '<path d="M5 4h4v8a3 3 0 0 0 6 0V4h4v8a7 7 0 0 1-14 0zM5 8h4M15 8h4"/>',
  more: '<circle cx="5.5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.900L3.5 9.700l5.9-.8z"/>',
  mirror: '<path d="M12 3v18M9 7 3 17h6zM15 7l6 10h-6z"/>', home: '<path d="m3 11 9-7 9 7M6 9v11h12V9"/>', help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.500a2.5 2.5 0 1 1 3.7 2.200c-.8.4-1.2 1-1.2 1.800M12 16.800v.01"/>',
  mute: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.5 9.500zM16 9.500l5 5M21 9.500l-5 5"/>', volume: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.5 9.500zM15.5 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>',
  fit: '<path d="M3 12h18M6.500 8.500 3 12l3.500 3.500M17.500 8.500 21 12l-3.500 3.500M3 5v14M21 5v14"/>',
  shirt: '<path d="M9 4 4 7l1.500 4L8 10v10h8V10l2.500 1L20 7l-5-3a3 3 0 0 1-6 0z"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  walk: '<circle cx="12.500" cy="4" r="2"/><path d="M12.500 8 11 14l3.500 3 1 4.500M11 14l-2 4-3 3M12.500 8l-4 2-1.500 3.500M12.500 8l2.500 3 3.500 1"/>',
  path: '<circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/><path d="M7 19h8a3.500 3.500 0 0 0 0-7H9a3.500 3.500 0 0 1 0-7h8" stroke-dasharray="0.100 3.400"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3.500M9 21.500h6"/>',
  curve: '<path d="M3 19c7 0 6-14 13-14h5"/><circle cx="3.500" cy="19" r="1.500" fill="currentColor"/><circle cx="20.500" cy="5" r="1.500" fill="currentColor"/>',
  keys: '<path d="m7 8 4 4-4 4-4-4zM17 8l4 4-4 4-4-4z"/>',
  scenes: '<path d="M3 8h13v11H3zM7 4.500h14V15"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1"/>',
  cut: '<path d="M12 4v16"/>',
  dissolve: '<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/>',
  fadeDark: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M12 5h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-6z" fill="currentColor"/>',
  fadeLight: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M12 8v1M12 11.500v1M12 15v1M15.500 9.500v1M15.500 13v1"/>',
  wipe: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M11 5v14M14 12h3M15.500 10.500 17 12l-1.500 1.500"/>',
  slide: '<path d="M13 5h7v14h-7M10 12H3M6 9l-3 3 3 3"/>',
  push: '<path d="M5 13v7h14v-7M12 10V3M9 6l3-3 3 3"/>',
  iris: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="12" cy="12" r="3.500"/>',
  updown: '<path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4"/>',
  zoomIn: '<rect x="8.500" y="9" width="7" height="6" rx="1"/><path d="M4 8V5h3M20 8V5h-3M4 16v3h3M20 16v3h-3"/>',
  toLeft: '<circle cx="7" cy="12" r="3" fill="currentColor"/><circle cx="18" cy="12" r="2.500"/><path d="M12 5v14" stroke-dasharray="2 3"/><path d="M7 5.500h7M11.500 3l2.500 2.500L11.500 8"/>',
  toRight: '<circle cx="17" cy="12" r="3" fill="currentColor"/><circle cx="6" cy="12" r="2.500"/><path d="M12 5v14" stroke-dasharray="2 3"/><path d="M17 5.500h-7M12.500 3 10 5.500 12.500 8"/>',
  reset: '<path d="M4 12a8 8 0 1 0 2.500-5.800M4 3.500V8h4.500"/>',
  paste: '<path d="M8 5H5v16h14V5h-3M8 3h8v4H8zM9 13h6M9 17h4"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  ghost: '<path d="M5 21V10a7 7 0 0 1 14 0v11l-2.500-2-2.200 2L12 19l-2.300 2-2.200-2zM9.500 10v.01M14.500 10v.01"/>',
  body: '<circle cx="12" cy="4.500" r="2.300"/><path d="M7 9h10M12 9v6M8.500 21 12 15l3.500 6"/>',
  limit: '<path d="M4 18 18 4M4 18h15M4 18a14 14 0 0 1 14 0" /><path d="M11 11.500a9 9 0 0 1 2.500 6.500"/>',
  ragdoll: '<path d="M2.500 20.500h19"/><circle cx="4.800" cy="15.500" r="2.300"/><path d="M8 16.500l6 .4 3.800-4.400 2.700 4.400M9.500 16.500l1.300-5.500 3.200-2.500"/>',
  foot: '<path d="M4 4.500v8c0 3 .5 6.500 3 6.500h11.500c1.500 0 2.500-1 2.500-2.200 0-2.300-2.500-2.800-5-3.800-2.300-1-3.500-3-3.500-5.500v-3M4 8.500h8.500M4 15.500h16.500"/>',
  hand: '<path d="M8 12V5.500a1.500 1.500 0 0 1 3 0V11M11 10.500V4a1.500 1.500 0 0 1 3 0v6.500M14 11V5.500a1.500 1.500 0 0 1 3 0V14c0 4-2 7-5.500 7-3 0-4.500-1.500-6-4.500L4 13c-.5-1.500 1.500-2.500 2.500-1l1.500 2"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z" fill="currentColor"/>',
  gif: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 10.200A2 2 0 1 0 10 13v-1H8.800M13 9.800v4.400M16 14.200V9.800h2.300M16 12h2"/>',
  frames: '<path d="M4 7h11v11H4zM8 4h12v11"/><path d="m5 16 3-3 2.500 2 1.500-1.500 2.500 2.500"/>',
  chip: '<rect x="7" y="7" width="10" height="10" rx="1.500"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  shake: '<path d="M8 6.500h8v11H8zM4.500 8 3 10l1.500 2L3 14l1.500 2M19.500 8 21 10l-1.500 2 1.500 2-1.500 2"/>',
  target: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>',
  ear: '<path d="M6 20c-1-6 0-13 3-17 3 3 4 8 4 12M18 20c1-4 .5-8-1-11"/>',
  tail: '<path d="M5 4c6 0 9 4 8 9s1 7 6 7"/>',
  wind: '<path d="M3 9h11a3 3 0 1 0-3-3M3 14h15a3 3 0 1 1-3 3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M5.600 18.400 7 17M17 7l1.400-1.400"/>',
  fog: '<path d="M4 8h13M7 12h13M4 16h12M9 20h9"/>',
  disk: '<path d="M4 6c0-1.700 3.600-3 8-3s8 1.300 8 3-3.600 3-8 3-8-1.300-8-3zM4 6v12c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3"/>',
  keyboard: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10v.01M11 10v.01M15 10v.01M8 14h8"/>',
};
const drawn = new Map(); // read out of its markup once, copied after that
export function icon(name, size = 16) {
  const key = `${name}|${size}`, made = drawn.get(key);
  if (made) return made.cloneNode(true);
  const span = document.createElement("span");
  span.className = "ico";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ""}</svg>`;
  drawn.set(key, span.cloneNode(true));
  return span;
}
export const iconButton = (name, title, onclick, props = {}) =>
  h("button.icon-btn", { type: "button", title, ariaLabel: title.replace(/ \(.+\)$/, ""), onclick, ...props }, icon(name));
// What an icon button's called, with its tooltip (tips.js) telling more: no title of the browser's own then.
export const named = (el, name, tip = el.dataset.tip) => { el.dataset.name = name; el.dataset.tip = tip; el.removeAttribute("title"); return el; };

// An icon over a word, as Free mode's tabs are.
export const toolButton = (ic, label, onclick, props = {}) => h("button.tool", { type: "button", onclick, data: { tip: `button.${label}` }, ...props }, icon(ic, 18), h("span", label));
// A curve's shape as a small picture (for the easings). fn: 0 to 1 -> 0 to 1, or a little past.
export function curveIcon(fn) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 30 22"); svg.setAttribute("class", "ease"); svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", Array.from({ length: 41 }, (_, i) => `${i ? "L" : "M"}${(3 + i / 40 * 24).toFixed(1)} ${(18 - fn(i / 40) * 14).toFixed(1)}`).join(""));
  svg.append(path);
  return svg;
}

// --- Time ---
// 83.5 s at 30 fps -> "1:23:15" (minutes, seconds, frames).
export function timecode(t, fps) {
  const f = Math.round(Math.max(0, t) * fps), s = Math.floor(f / fps);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}:${String(f - s * fps).padStart(2, "0")}`;
}
// "1:23:15", "1:23", "83.5" or "83.5s" -> seconds, or null.
export function parseTime(text, fps) {
  const s = String(text).trim().replace(/s$/i, "");
  if (/^\d+(\.\d+)?$/.test(s)) return +s;
  const m = /^(\d+):(\d{1,2})(?::(\d{1,3}))?$/.exec(s);
  return m ? +m[1] * 60 + +m[2] + (m[3] ? +m[3] / fps : 0) : null;
}
export function ago(at) {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 45) return "just now";
  for (const [n, unit] of [[60, "minute"], [3600, "hour"], [86400, "day"]].reverse()) {
    if (s >= n * 0.9) { const k = Math.max(1, Math.round(s / n)); return `${k} ${unit}${k === 1 ? "" : "s"} ago`; }
  }
  return "just now";
}
export const bytes = n => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;

// --- Toasts ---
let toastBox = null;
// For a project file (store.js) that opened without everything that was in it.
export const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1; // (an iPad says it's a Mac)
export const lostFiles = n => toast(n === 1 ? "A sound, picture or move in that file was damaged, so it was left out." : `${n} sounds, pictures or moves in that file were damaged, so they were left out.`, { tone: "bad", ms: 7000 });
export function toast(text, { tone = "", ms = 3200, action = null } = {}) {
  toastBox ??= document.body.appendChild(h("div.toasts", { role: "status", "aria-live": "polite" }));
  const el = h("div.toast", { data: { tone } }, h("span", text), action && h("button", { type: "button", onclick: () => { action.run(); el.remove(); } }, action.label));
  toastBox.append(el);
  while (toastBox.children.length > 4) toastBox.firstChild.remove();
  let timer = ms ? setTimeout(() => el.remove(), ms) : 0;
  return { set(t) { el.firstChild.textContent = t; }, close() { clearTimeout(timer); el.remove(); } };
}

// --- Dialogs ---
// dialog({ title, body, actions: [{ label, primary, danger, run }] }): each action closes it unless its run
// returns false. Resolves with the action's label (or null when dismissed).
// stay: while it says so, a click outside or Esc leaves it open (there's work in it to lose).
export function dialog({ title, body, actions = [], cls = "", onClose = null, dismissable = true, stay = () => false }) {
  let done;
  const result = new Promise(r => { done = r; });
  const el = h("dialog.dlg", { class: cls, "aria-label": title });
  const close = value => { if (el.open) el.close(); el.remove(); done(value ?? null); onClose?.(); };
  const buttons = actions.map(a => h("button.btn", { type: "button", class: a.primary ? "primary" : a.danger ? "danger" : "", onclick: async () => {
    const r = await a.run?.();
    if (r !== false) close(a.label);
  } }, a.label));
  el.append(
    h("header", h("h2", title), dismissable && iconButton("close", "Close", () => close(null))),
    h("div.dlg-body", body),
    buttons.length ? h("footer", buttons) : "",
  );
  el.addEventListener("cancel", e => { e.preventDefault(); if (dismissable && !stay()) close(null); });
  el.addEventListener("pointerdown", e => { if (e.target === el && dismissable) el._press = true; });
  el.addEventListener("click", e => { if (e.target === el && el._press && dismissable && !stay()) close(null); el._press = false; });
  document.body.append(el);
  el.showModal();
  const primary = buttons[actions.findIndex(a => a.primary)];
  (el.querySelector("[autofocus]") ?? primary ?? el).focus({ preventScroll: true });
  return { el, close, result, buttons };
}
export async function confirmBox({ title, text, ok = "OK", danger = false }) {
  const d = dialog({ title, body: h("p", text), cls: "small", actions: [{ label: "Cancel" }, { label: ok, primary: !danger, danger }] });
  return await d.result === ok;
}
export async function promptBox({ title, label, value = "", ok = "OK", maxLength = 80 }) {
  const input = h("input.text", { type: "text", value, maxLength, autofocus: true });
  const d = dialog({ title, cls: "small", body: h("label.stack", label, input), actions: [{ label: "Cancel" }, { label: ok, primary: true }] });
  input.select();
  input.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); d.buttons[1].click(); } };
  return await d.result === ok ? input.value.trim() : null;
}

// --- Menus ---
// menu(items, { x, y } | { anchor }): items are { label, key, icon, run, checked, disabled, danger, sub: [...] } or "-".
let openMenus = [];
export function closeMenus() { for (const m of openMenus.splice(0)) { m.el.remove(); m.onClose?.(); } }
addEventListener("pointerdown", e => { if (openMenus.length && !e.target.closest?.(".menu")) closeMenus(); }, true);
addEventListener("blur", () => closeMenus());
addEventListener("keydown", e => {
  if (!openMenus.length) return;
  const m = openMenus.at(-1), rows = [...m.el.querySelectorAll("button:not(:disabled)")], at = rows.indexOf(document.activeElement);
  const go = i => rows[mod(i, rows.length)]?.focus();
  if (e.key === "Escape") { closeMenus(); m.back?.focus?.({ preventScroll: true }); }
  else if (e.key === "ArrowDown") go(at + 1);
  else if (e.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
  else if (e.key === "ArrowRight" && document.activeElement?.dataset.sub) document.activeElement.click();
  else if (e.key === "ArrowLeft" && openMenus.length > 1) { const top = openMenus.pop(); top.el.remove(); top.back?.focus(); }
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
export function menu(items, { x, y, anchor, side = "below", onClose, level = 0, flip = null } = {}) {
  while (openMenus.length > level) { const m = openMenus.pop(); m.el.remove(); m.onClose?.(); }
  const el = h("div.menu", { role: "menu" });
  for (const it of items.filter(Boolean)) {
    if (it === "-") { el.append(h("hr")); continue; }
    if (it.heading) { el.append(h("div.menu-head", it.heading)); continue; }
    const b = h("button", { type: "button", role: it.checked === undefined ? "menuitem" : "menuitemcheckbox", disabled: !!it.disabled, class: it.danger ? "danger" : "",
      "aria-checked": it.checked === undefined ? null : String(!!it.checked), data: { tip: it.tip ?? `menu.${String(it.label).replace(/…$/, "")}`, ...it.sub ? { sub: "1" } : {} } },
      it.face && h("span.menu-face", it.face),
      !it.face && h("span.menu-tick", it.checked ? icon("check", 13) : it.icon ? icon(it.icon, 15) : it.swatch ? h("i.swatch", { style: { background: it.swatch } }) : ""),
      h("span.menu-label", it.label), it.face && it.checked ? icon("check", 14) : "", it.key ? h("kbd", it.key) : it.sub ? icon("caret", 12) : "");
    const openSub = () => { const r = b.getBoundingClientRect(); menu(it.sub, { x: r.right - 3, y: r.top - 5, level: level + 1, flip: r }); };
    b.onclick = () => { if (it.sub) return openSub(); closeMenus(); it.run?.(); };
    b.onpointerenter = e => { if (e.pointerType !== "mouse") return; if (it.sub) openSub(); else while (openMenus.length > level + 1) openMenus.pop().el.remove(); };
    el.append(b);
  }
  // Over an open dialog the menu has to be inside it (the dialog's in the top layer).
  (document.querySelector("dialog[open]:last-of-type") ?? document.body).append(el);
  if (anchor) { const r = anchor.getBoundingClientRect(); x = side === "right" ? r.right + 4 : r.left; y = side === "right" ? r.top : r.bottom + 3; }
  const { width, height } = el.getBoundingClientRect();
  if (flip && x + width > innerWidth - 4 && flip.left - width + 3 > 4) x = flip.left - width + 3; // no room on the right: the other side, never over the menu it came from
  el.style.left = `${clamp(x, 4, Math.max(4, innerWidth - width - 4))}px`;
  el.style.top = `${y + height > innerHeight - 4 ? Math.max(4, anchor && side !== "right" ? anchor.getBoundingClientRect().top - height - 3 : innerHeight - height - 4) : y}px`;
  openMenus.push({ el, onClose, back: anchor ?? document.activeElement });
  return el;
}
export const menuOpen = () => openMenus.length > 0;

// --- Fields ---
// A number you can drag sideways, step with the arrows or type (sums too: "1.5+0.2"). onInput(value, final):
// final is false while it's being dragged.
export function numField({ value = 0, min = -Infinity, max = Infinity, step = 0.01, digits, unit = "", slider = false, label = "", onInput }) {
  digits ??= Math.max(0, Math.min(4, -Math.floor(Math.log10(step) + 1e-9)));
  let v = value, editing = false;
  const show = () => `${Number(v.toFixed(digits))}${unit}`;
  const input = h("input", { type: "text", inputMode: "decimal", spellcheck: false, ariaLabel: label, autocomplete: "off" });
  const el = h("div.num", { class: slider ? "slider" : "" }, h("i.fill"), input);
  function paint() {
    if (!editing) input.value = show();
    if (slider) el.style.setProperty("--fill", `${clamp((v - min) / (max - min), 0, 1) * 100}%`);
  }
  const set = (n, final) => { n = clamp(Number.isFinite(n) ? n : v, min, max); const changed = n !== v; v = n; paint(); if (changed || final) onInput?.(v, final); };
  let drag = null;
  input.addEventListener("pointerdown", e => {
    if (e.button !== 0 || editing) return;
    e.preventDefault();
    drag = { x: e.clientX, from: v, moved: false };
    input.setPointerCapture(e.pointerId);
  });
  input.addEventListener("pointermove", e => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 3) return;
    drag.moved = true;
    el.classList.add("dragging");
    const speed = e.shiftKey ? 0.1 : e.ctrlKey || e.metaKey ? 10 : 1;
    const next = slider && Number.isFinite(max - min) ? drag.from + dx / Math.max(60, el.offsetWidth) * (max - min) * (e.shiftKey ? 0.2 : 1) : drag.from + dx * step * speed;
    set(Math.round(next / step) * step, false);
  });
  const up = () => {
    if (!drag) return;
    const { moved } = drag;
    drag = null;
    el.classList.remove("dragging");
    if (moved) onInput?.(v, true);
    else { editing = true; input.focus(); input.value = String(Number(v.toFixed(digits + 2))); input.select(); } // (leaving another field can change this one)
  };
  input.addEventListener("pointerup", up);
  input.addEventListener("pointercancel", up);
  input.addEventListener("focus", () => { if (!drag && !editing) { editing = true; input.value = String(Number(v.toFixed(digits + 2))); input.select(); } });
  input.addEventListener("blur", () => {
    if (!editing) return;
    editing = false;
    const n = sum(input.value);
    if (n !== null && Math.abs(n - v) > 1e-9) set(n, true); else paint();
  });
  input.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Enter") input.blur();
    else if (e.key === "Escape") { editing = false; paint(); input.blur(); }
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const n = sum(input.value) ?? v;
      set(n + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1), true);
      input.value = String(Number(v.toFixed(digits + 2)));
    }
  });
  paint();
  return { el, set value(n) { if (n === v || drag) return; v = n; paint(); }, get value() { return v; }, get busy() { return !!drag || editing; } };
}
// "12", "1.5+0.2", "360/8" (numbers and + - * / ( ) only) -> a number, or null.
function sum(text) {
  const s = String(text).replace(/[^\d.+\-*/() ]/g, "").trim();
  if (!s) return null;
  if (/^-?\d*\.?\d+$/.test(s)) return +s;
  let at = 0;
  const eat = c => { while (s[at] === " ") at++; if (s[at] === c) { at++; return true; } return false; };
  const atom = () => {
    if (eat("(")) { const v = add(); eat(")"); return v; }
    if (eat("-")) return -atom();
    while (s[at] === " ") at++;
    const m = /^\d*\.?\d+/.exec(s.slice(at));
    if (!m) return NaN;
    at += m[0].length;
    return +m[0];
  };
  const mul = () => { let v = atom(); for (;;) { if (eat("*")) v *= atom(); else if (eat("/")) v /= atom(); else return v; } };
  const add = () => { let v = mul(); for (;;) { if (eat("+")) v += mul(); else if (eat("-")) v -= mul(); else return v; } };
  const v = add();
  return Number.isFinite(v) ? v : null;
}
export function toggleField({ value, label, onInput }) {
  const el = h("button.switch", { type: "button", role: "switch", ariaLabel: label, "aria-checked": String(!!value), onclick: () => { const v = el.getAttribute("aria-checked") !== "true"; el.setAttribute("aria-checked", String(v)); onInput(v, true); } }, h("i"));
  return { el, set value(v) { el.setAttribute("aria-checked", String(!!v)); } };
}
// The same as a chip with its name on it (and a key button, where it has one).
// A pause that's as long as it says. In a tab that isn't in front, a page's own timers wait a whole second at least;
// a worker's don't, and an export's often left to get on with it.
let ticker = null;
export function rest(ms) {
  if (!document.hidden || ticker === false) return new Promise(r => setTimeout(r, ms));
  try {
    if (!ticker) { ticker = new Worker(URL.createObjectURL(new Blob(["onmessage = e => { const p = e.ports[0]; setTimeout(() => p.postMessage(0), e.data); };"], { type: "text/javascript" }))); ticker.onerror = () => { ticker = false; }; }
    return new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); ticker.postMessage(ms, [c.port2]); setTimeout(r, 1000); });
  } catch { ticker = false; return rest(ms); }
}
export function flagField({ value, label, onInput, key = null, ic = null, tip = "" }) {
  const t = toggleField({ value, label, onInput: v => { el.classList.toggle("on", v); onInput(v, true); } });
  const el = h("div.flag", { class: value ? "on" : "", title: tip ? null : label, data: tip ? { tip } : {}, onclick: e => { if (!e.target.closest("button")) t.el.click(); } }, key, ic && icon(ic, 15), h("span", label), t.el);
  return { el, set value(v) { t.value = v; el.classList.toggle("on", !!v); } };
}
export function selectField({ value, options, label, onInput }) {
  const el = h("select.sel", { ariaLabel: label, onchange: () => onInput(el.value, true), onkeydown: e => e.stopPropagation() });
  const fill = list => {
    el.replaceChildren(...list.map(o => o.group ? h("optgroup", { label: o.group }, o.options.map(([v, t]) => new Option(t, v))) : new Option(o[1], o[0])));
  };
  fill(options);
  el.value = value;
  return { el, fill, set value(v) { if (el.value !== v && document.activeElement !== el) el.value = v; } };
}
export function colorField({ value, label, auto = false, onInput }) {
  const input = h("input", { type: "color", ariaLabel: label, value: value ?? "#ffffff" });
  const text = h("input.hex", { type: "text", maxLength: 7, spellcheck: false, ariaLabel: `${label}, hex` });
  const none = auto && h("button.auto", { type: "button", title: "Use default colour", onclick: () => { set(null); onInput(null, true); } }, "Auto");
  const el = h("div.color", h("label.chip", input), text, none);
  function set(v) {
    el.classList.toggle("is-auto", v === null);
    if (v) input.value = v;
    if (document.activeElement !== text) text.value = v ?? "Auto";
    el.style.setProperty("--chip", v ?? "transparent");
    none && none.setAttribute("aria-pressed", String(v === null));
  }
  input.addEventListener("input", () => { set(input.value); onInput(input.value, false); });
  input.addEventListener("change", () => { set(input.value); onInput(input.value, true); });
  text.addEventListener("keydown", e => { e.stopPropagation(); if (e.key === "Enter") text.blur(); });
  text.addEventListener("change", () => {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(text.value.trim());
    if (!m) return set(input.value);
    const c = "#" + (m[1].length === 3 ? [...m[1]].map(x => x + x).join("") : m[1]).toLowerCase();
    set(c);
    onInput(c, true);
  });
  set(value ?? null);
  return { el, set value(v) { set(v ?? null); } };
}
export function textField({ value = "", label, multiline = false, maxLength = 400, onInput }) {
  const el = h(multiline ? "textarea.text" : "input.text", { value, ariaLabel: label, maxLength, rows: 2, onkeydown: e => { e.stopPropagation(); if (e.key === "Enter" && !multiline) el.blur(); } });
  el.addEventListener("input", () => onInput(el.value, false));
  el.addEventListener("change", () => onInput(el.value, true));
  return { el, set value(v) { if (document.activeElement !== el) el.value = v ?? ""; } };
}

export function download(blob, name) {
  const a = h("a", { href: URL.createObjectURL(blob), download: name.replace(/[\\/:*?"<>|]/g, "") });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// One call per frame however often it's asked for.
export function perFrame(fn) {
  let on = 0;
  return () => { on ||= requestAnimationFrame(() => { on = 0; fn(); }); };
}
export function emitter() {
  const map = new Map();
  return {
    on(name, fn) { (map.get(name) ?? map.set(name, new Set()).get(name)).add(fn); return () => map.get(name).delete(fn); },
    emit(name, ...a) { for (const fn of map.get(name) ?? []) fn(...a); },
  };
}
