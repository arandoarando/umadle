// The pin on the uma and prop cards: pinned, they sit at the left edge instead of beside what
// they edit, out of the way. One setting for both cards, kept in this browser.
const KEY = "uma-menu-pinned";
const listeners = new Set();
let pinned = false;
try { pinned = localStorage.getItem(KEY) === "1"; } catch {}
document.body.classList.toggle("menus-pinned", pinned);

export const menuPin = {
  get on() { return pinned; },
  // Pinned only counts on wide screens; phones always get the bottom sheet.
  get active() { return pinned && innerWidth > 700; },
  set(on) {
    pinned = !!on;
    try { pinned ? localStorage.setItem(KEY, "1") : localStorage.removeItem(KEY); } catch {}
    document.body.classList.toggle("menus-pinned", pinned);
    for (const fn of listeners) fn(pinned);
  },
  // Wires a card's pin button; `onChange` re-places the card.
  bind(button, onChange) {
    const sync = () => {
      button.setAttribute("aria-pressed", String(pinned));
      const label = pinned ? "Unpin from the side" : "Pin to the left side"; // i18n.js translates titles as they change
      button.title = label;
      button.setAttribute("aria-label", label);
    };
    button.onclick = () => this.set(!pinned);
    listeners.add(() => { sync(); onChange?.(); });
    sync();
  },
};

// The cards' collapsible sections (<section class="menu-sec" data-sec>): open unless closed,
// and which ones are closed is kept in this browser, for both cards.
const SECTIONS_KEY = "uma-menu-closed";
let closedSecs = new Set();
try { closedSecs = new Set(JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "[]")); } catch {}
export function bindSections(root, onToggle) {
  for (const sec of root.querySelectorAll(".menu-sec")) {
    const head = sec.querySelector(".menu-sec-head"), body = sec.querySelector(".menu-sec-body");
    const show = open => {
      head.setAttribute("aria-expanded", String(open));
      sec.classList.toggle("closed", !open);
      body.hidden = !open;
    };
    show(!closedSecs.has(sec.dataset.sec));
    head.onclick = () => {
      const open = sec.classList.contains("closed");
      show(open);
      open ? closedSecs.delete(sec.dataset.sec) : closedSecs.add(sec.dataset.sec);
      try { localStorage.setItem(SECTIONS_KEY, JSON.stringify([...closedSecs])); } catch {}
      onToggle?.();
    };
  }
}
