// The short guides everybody gets once: on the daily page (up to Roll, then the controls once that's played out), in Free mode,
// and on Studio's project page. Bubbles in a modal dialog, so the page under it is out of reach, with a gap in the dimming
// round what's being pointed at. The pages say when, and keep whether it's been seen.

// A step: `text` (and `title`); `at` (what it points at; none: it's in the middle); `press` (that can be pressed: "stay" just
// presses it, "toggle" too, and what it opens (`shows`) is lit with it until the next step; "try" is for what takes over the
// page: the guide makes way, and goes on to the next step afterwards; "pick" has its links to choose from;
// "next" goes on; "leave" ends the guide with "pressed"); `must` (it's the only way on: no Skip, and Esc only puts the guide
// away, "later"); `enter` (run on the way in, for what has to be opened first); `within` (what stays lit, when that's more than
// the button itself).
const WELCOME = { title: "Welcome to Umadle", text: "In Daily mode, a random 3D uma dances for you every day." };
const HOW = { title: "How it works", text: "Roll once a day for a random uma, outfit, dance and song, scored out of 1,000. Roll again tomorrow at 00:00 UTC." };
const THEME = { at: "#theme", press: "stay", text: "Try switching between light and dark mode now." };
export const BEFORE_ROLL = [WELCOME, HOW, THEME, { at: "#roll-button", press: "leave", must: true, text: "Press Roll to meet today's uma." }];
export const AFTER_ROLL = [
  { at: "#info", press: "toggle", shows: "#who", text: "Press her name or the song title for details about her outfit, dance and song." },
  { at: "#mute", press: "try", text: "Use the speaker to mute the sound or adjust the volume." },
  { at: "#hide-ui", press: "try", text: "Hide all buttons to see the stage. Right-click, press Esc or long-press to bring them back." },
  { at: "#share-score", press: "stay", text: "This copies a text summary of your score to paste into a chat with friends." },
  { at: "#share [data-open-photo]", press: "try", text: "In Photo mode, turn the camera to find your angle and save a picture." },
  { at: "#share-mp4", press: "try", text: "This downloads your roll as a video." },
  { at: "#share-link", press: "stay", text: "Share copies a link to your roll. Wait a few seconds before pasting it somewhere like Discord so friends can play the video right in the chat." },
  { at: "#picker-toggle", text: "Customise the stage here." }, // (not to be pressed: too much to change under the guide)
  { at: "#modes, #mode", press: "pick", text: "Swap between the modes here. Pick anything in Free or make your own scenes and videos in Studio." },
];
// For someone who had already rolled today when the guide came out.
export const ROLLED = [WELCOME, HOW, THEME, ...AFTER_ROLL];
// `tab(id)` opens Customise on that tab; `open`: it is already, so there's no need to say how.
export const FREE = (tab, open) => [
  ...open ? [] : [{ at: "#picker-toggle", press: "next", text: "In Free mode, open Customise to change everything." }],
  ...[["tab-umas", "Choose your uma and her outfit, or add more umas."], ["tab-dance", "Choose how she dances."], ["tab-music", "Pick a song, use your own file or paste a YouTube link."], ["tab-stage", "Change the backdrop, effects and props."]].map(([id, text]) =>
    ({ at: `#${id}`, within: "#picker .panel", enter: () => tab(id), text })),
  { at: "#save", text: "Export saves what's on stage as a video." },
];

const PAD = 5, GAP = 14, EDGE = 12, WAIT = 1500;
const isShown = el => { const r = el?.getBoundingClientRect(); return !!r?.width && el.checkVisibility?.({ visibilityProperty: true }) !== false; };
const find = sel => [...document.querySelectorAll(sel)].find(isShown);

const still = () => {
  const { motion } = document.documentElement.dataset; // Studio's own setting
  if (motion === "reduced" || motion === "full") return motion === "reduced";
  let asked = null; // Umadle's own Reduce motion, if they've set it
  try { asked = localStorage.getItem("uma-reduce-motion"); } catch {}
  return document.documentElement.classList.contains("reduce-motion") || asked !== "0" && matchMedia("(prefers-reduced-motion: reduce)").matches;
};

let styles = null;
export const styled = () => styles ??= new Promise((res, rej) => {
  const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: new URL("./guide.css?v=405d1acf", import.meta.url).href, onload: res, onerror: () => { styles = null; link.remove(); rej(new Error("guide.css didn't load")); } });
  document.head.append(link);
});

// Shows one. `opened` is called as it comes up. Resolves with "done", "skip", "pressed", "later", or "busy": something that
// was still loading (a dialog, Photo mode) has come up over it. `at.from` is then where to go on from, once that's gone.
// `busy()`: anything else that means that. `news`: the page's notices, shown over the guide instead of under it.
export async function guide(steps, { t = s => s, opened, at, busy, news } = {}) {
  await styled();
  return new Promise(res => {
    const box = document.createElement("dialog"), $ = s => box.querySelector(s);
    box.id = "guide";
    box.classList.toggle("still", still());
    box.innerHTML = `<button type="button" class="gap"></button><i class="ring"></i><div class="bubble"><div class="clip"><div class="words"><h2 id="guide-title"></h2><p id="guide-text" aria-live="polite"></p>
      <div class="foot"><span class="count"></span><button type="button" class="skip"></button><button type="button" class="next"></button></div></div></div></div>`;
    const gap = $(".gap"), ring = $(".ring"), bubble = $(".bubble"), words = $(".words"), next = $(".next"), skip = $(".skip");
    skip.textContent = t("Skip");
    box.setAttribute("aria-describedby", "guide-text");
    document.body.append(box);
    const since = performance.now(), early = e => e.detail > 0 && performance.now() - since < 400; // a tap that was meant for the page (a key press has no detail)
    const opens = () => shown?.press === "toggle" && target?.getAttribute("aria-expanded") === "true"; // what the lit button opens is open
    let picks = []; // on a step to pick from: [link, its own button over it]
    let i = (at?.from ?? 0) - 1, shown = null, target = null, lit = null, lost = 0, placed = "", frame = 0, over = false, moving = false;

    const finish = how => {
      if (over) return;
      over = true;
      if (opens()) target.click();
      cancelAnimationFrame(frame);
      removeEventListener("keydown", keys, true);
      box.close();
      box.remove();
      if (news?.popover) { news.hidePopover(); news.popover = null; }
      res(how);
    };
    // Whatever goes wrong in here, nobody's left behind a page they can't press.
    const safely = f => (...a) => { try { const r = f(...a); r?.catch?.(fail); return r; } catch (e) { fail(e); } };
    const fail = e => { console.warn("The guide stopped", e); finish("skip"); };

    const go = safely(async () => {
      if (moving || over) return;
      moving = true;
      if (opens()) target.click(); // closed again behind us
      for (const [, b] of picks.splice(0)) b.remove();
      const first = !shown;
      let step, el = null;
      do {
        step = steps[++i];
        if (!step) return finish("done");
        step.enter?.();
        // What has just been opened may take a moment to be there.
        for (const until = performance.now() + WAIT; step.at && !(el = find(step.at)) && step.enter && performance.now() < until && !over;) await new Promise(r => setTimeout(r, 50));
      } while (step.at && !el);
      if (over) return;
      // The words go out, everything glides over to the next thing, and the new words come in on the way.
      if (!first) { words.classList.add("out"); await new Promise(r => setTimeout(r, still() ? 0 : 110)); if (over) return; }
      moving = false;
      shown = step;
      if (at) at.from = i;
      // On a page that scrolls, it may be out of sight.
      const seen = el?.getBoundingClientRect();
      if (seen && (seen.top < 0 || seen.bottom > innerHeight)) el.scrollIntoView({ block: "center" });
      [target, lit, lost, placed] = [el, step.within ? find(step.within) ?? el : el, 0, ""];
      $("h2").textContent = step.title ? t(step.title) : "";
      $("h2").hidden = !step.title;
      $("p").textContent = t(step.text);
      $(".count").textContent = steps.length > 1 ? `${i + 1}/${steps.length}` : "";
      const last = !steps.slice(i + 1).some(s => !s.at || s.enter || find(s.at));
      next.textContent = t(last ? "Done" : "Next");
      next.hidden = !!step.must;
      skip.hidden = last || !!step.must;
      gap.disabled = !step.press || step.press === "pick";
      if (step.press === "pick") picks = [...(target.matches("a") ? [target] : target.querySelectorAll("a[href]"))].filter(isShown).map(a => {
        const b = Object.assign(document.createElement("button"), { type: "button", className: "pick", ariaLabel: a.getAttribute("aria-label") || a.innerText.trim(), onclick: e => early(e) || a.click() });
        gap.after(b);
        return [a, b];
      }).reverse();
      state();
      gap.setAttribute("aria-label", target?.getAttribute("aria-label") || target?.innerText.trim() || "");
      box.classList.toggle("middle", !target);
      box.classList.toggle("press", !!step.must);
      ring.hidden = lit === target;
      box.setAttribute("aria-labelledby", step.title ? "guide-title" : "guide-text");
      (step.must ? gap : next).focus({ preventScroll: true });
      words.classList.remove("out");
    });
    // A switch that can be pressed from here says whether it's on.
    const state = () => { for (const k of ["role", "aria-checked"]) { const v = shown.press && target.getAttribute(k); if (v) gap.setAttribute(k, v); else gap.removeAttribute(k); } };
    // Beside its button, wherever that goes as the page is laid out.
    const place = safely(() => {
      frame = requestAnimationFrame(place);
      if (document.querySelector("dialog[open]:not(#guide)") || document.body.classList.contains("clean") || busy?.()) return finish("busy");
      if (moving) return;
      if (target && !isShown(target)) { if (++lost > 20) go(); return; } // gone (midnight, say): on to the next
      lost = 0;
      const w = words.offsetWidth, h = Math.min(words.scrollHeight, innerHeight - EDGE * 2), centre = { left: innerWidth / 2, top: innerHeight / 2, right: innerWidth / 2, bottom: innerHeight / 2, width: 0, height: 0 };
      const r = target?.getBoundingClientRect() ?? centre, more = shown?.shows && target.getAttribute("aria-expanded") === "true" && document.querySelector(shown.shows)?.getBoundingClientRect();
      let g = lit?.getBoundingClientRect() ?? centre;
      if (more?.height) g = new DOMRect(Math.min(g.left, more.left), Math.min(g.top, more.top), Math.max(g.right, more.right) - Math.min(g.left, more.left), Math.max(g.bottom, more.bottom) - Math.min(g.top, more.top));
      const key = [r.left, r.top, r.width, r.height, g.left, g.top, g.width, g.height, w, h, innerWidth, innerHeight].map(Math.round).join();
      if (key === placed) return;
      placed = key;
      const put = (el, q, pad) => Object.assign(el.style, { left: `${q.left - pad}px`, top: `${q.top - pad}px`, width: `${q.width + pad * 2}px`, height: `${q.height + pad * 2}px` });
      put(gap, g, target && lit === target ? PAD : 0);
      gap.style.borderRadius = lit === target ? `${Math.min(g.height / 2 + PAD, 28)}px` : getComputedStyle(lit).borderRadius;
      put(ring, r, 2);
      for (const [a, b] of picks) put(b, a.getBoundingClientRect(), 0);
      const midX = r.left + r.width / 2, midY = r.top + r.height / 2, within = (v, size, room) => Math.max(EDGE, Math.min(room - size - EDGE, v));
      const sit = (where, x, y, arrow, tall = h) => {
        words.style.maxHeight = tall < h ? `${tall}px` : ""; // (its words scroll)
        Object.assign(bubble.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${tall}px` });
        bubble.style.setProperty("--arrow", `${arrow}px`);
        for (const k of ["up", "left", "right"]) bubble.classList.toggle(k, k === where);
      };
      if (!target) return sit("", (innerWidth - w) / 2, (innerHeight - h) / 2, w / 2);
      // Above or below, whichever's further in from the edge, if it fits; else the other; else beside. Beside is first choice
      // for a panel that's lit whole. On a screen too small for any of them, the roomier of above and below, cut to fit.
      const off = GAP + PAD, room = { up: g.top - off - EDGE, down: innerHeight - g.bottom - off - EDGE, left: g.left - off - EDGE, right: innerWidth - g.right - off - EDGE };
      const beside = ["left", "right"].find(d => room[d] >= w), panel = lit !== target, order = panel || midY > innerHeight / 2 ? ["up", "down"] : ["down", "up"];
      const where = panel && beside || order.find(d => room[d] >= h) || beside || (panel ? "over" : room.up > room.down ? "up" : "down");
      if (where === "over") sit("", within(midX - w / 2, w, innerWidth), within(r.bottom + off, h, innerHeight), Math.min(w - 22, Math.max(22, midX - within(midX - w / 2, w, innerWidth)))); // over the panel, under its button
      else if (where === "left" || where === "right") {
        const y = within(panel ? midY - 34 : midY - h / 2, h, innerHeight);
        sit(where, where === "left" ? g.left - off - w : g.right + off, y, Math.min(h - 20, Math.max(20, midY - y)));
      } else {
        const x = within(midX - w / 2, w, innerWidth), tall = Math.min(h, Math.max(56, room[where]));
        sit(where, x, where === "up" ? g.top - off - tall : g.bottom + off, Math.min(w - 22, Math.max(22, midX - x)), tall);
      }
    });
    next.onclick = e => early(e) || go();
    skip.onclick = e => early(e) || finish("skip");
    gap.onclick = safely(e => {
      const how = steps[i]?.press;
      if (early(e) || moving) return;
      if (how === "toggle" && opens() && e.detail) { // what's open is lit too: its own links work, and the rest of it does nothing
        const on = (el, q = el.getBoundingClientRect()) => e.clientX >= q.left && e.clientX <= q.right && e.clientY >= q.top && e.clientY <= q.bottom;
        if (on(target)) { target.click(); state(); } else [...document.querySelectorAll(`${shown.shows} a[href]`)].find(a => isShown(a) && on(a))?.click();
      }
      else if (how === "stay" || how === "toggle") { target.click(); state(); }
      else if (how === "try") { if (at) at.from = i + 1; target.click(); state(); }
      else if (how === "next") go();
      else if (how === "leave") finish("pressed");
    });
    const left = () => finish(shown?.must ? "later" : "skip");
    // Esc closes what's open before it's the guide's turn. One straight after it's come up was for what was there before.
    const esc = () => { if (opens()) { target.click(); state(); } else if (performance.now() - since > 800) left(); };
    box.addEventListener("cancel", e => { e.preventDefault(); esc(); });
    box.addEventListener("close", left);
    // Nothing done here is for the page's own shortcuts, and a key pressed with nothing focused isn't either (Space rolls).
    for (const type of ["keydown", "keyup", "pointerdown", "pointerup", "contextmenu", "wheel", "touchstart", "click"]) box.addEventListener(type, e => e.stopPropagation(), { passive: true });
    const keys = e => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) esc(); return; } if (!box.contains(e.target) && e.key !== "Tab") e.stopImmediatePropagation(); };
    addEventListener("keydown", keys, true);
    safely(() => {
      box.showModal();
      if (news?.showPopover) { news.popover = "manual"; news.showPopover(); }
      opened?.();
    })();
    if (!over) { go(); place(); }
  });
}
