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

// The cards' and Customise's collapsible sections (<section class="menu-sec" data-sec>): open unless
// closed, except for the less-used ones in START_CLOSED. What's been opened and closed is kept in this
// browser, for all of them.
const SECTIONS_KEY = "uma-menu-closed", OPENED_KEY = "uma-menu-opened";
const START_CLOSED = new Set(["cz-face", "cz-options", "cz-random", "cz-props", "cz-speed"]);
let closedSecs = new Set();
try { closedSecs = new Set(JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "[]")); } catch {}
let openedSecs = new Set();
try { openedSecs = new Set(JSON.parse(localStorage.getItem(OPENED_KEY) ?? "[]")); } catch {}
export function bindSections(root, onToggle) {
  for (const sec of root.querySelectorAll(".menu-sec")) {
    const head = sec.querySelector(".menu-sec-head"), body = sec.querySelector(".menu-sec-body");
    const show = open => {
      head.setAttribute("aria-expanded", String(open));
      sec.classList.toggle("closed", !open);
      body.hidden = !open;
    };
    const id = sec.dataset.sec, startsClosed = START_CLOSED.has(id);
    show(startsClosed ? openedSecs.has(id) : !closedSecs.has(id));
    head.onclick = () => {
      const open = sec.classList.contains("closed");
      show(open);
      const [key, kept, keep] = startsClosed ? [OPENED_KEY, openedSecs, open] : [SECTIONS_KEY, closedSecs, !open];
      keep ? kept.add(id) : kept.delete(id);
      try { localStorage.setItem(key, JSON.stringify([...kept])); } catch {}
      onToggle?.();
    };
  }
}
