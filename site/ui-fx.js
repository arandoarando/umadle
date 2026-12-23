// Tactile UI polish: soft game-like click/toggle sounds (through the page's master gain so they
// follow the volume slider and mute), pointer ripples, gliding tab/pill highlights, and quick
// tile entrance cascades. Respects reduced motion (the page's reducedMotion: OS setting or Settings' toggle).

export function createUiFx({ ctx, gain, reducedMotion }) {
  const reduced = () => !!reducedMotion?.matches;

  // --- Soft Web Audio UI sounds ---
  // Kept gentle and crisp so clicking feels responsive without ever overpowering the music.
  function tone(freqStart, freqEnd, dur, level, type = "sine", delay = 0) {
    if (!ctx || !gain || ctx.state !== "running") return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t);
    if (freqEnd !== freqStart) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t + dur);
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(level, t + Math.min(0.006, dur * 0.25));
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(env).connect(gain);
    osc.start(t);
    osc.stop(t + dur + 0.01);
  }

  const SOUNDS = {
    tap:       () => tone(620, 440, 0.038, 0.22, "triangle"),
    step:      () => tone(740, 560, 0.032, 0.18, "triangle"),
    tab:       () => tone(560, 720, 0.042, 0.19, "sine"),
    toggleOn:  () => { tone(520, 720, 0.055, 0.22, "sine", 0); tone(780, 960, 0.065, 0.20, "sine", 0.032); },
    toggleOff: () => { tone(600, 420, 0.055, 0.19, "sine", 0); },
    open:      () => { tone(440, 620, 0.075, 0.18, "sine", 0); tone(660, 880, 0.085, 0.15, "triangle", 0.035); },
    close:     () => { tone(560, 380, 0.07, 0.16, "sine", 0); },
    swatch:    (i = 0) => tone(520 + (i % 8) * 58, 760 + (i % 8) * 68, 0.07, 0.20, "sine"),
    whoosh:    () => { tone(260, 680, 0.18, 0.24, "sine", 0); tone(420, 920, 0.14, 0.14, "triangle", 0.04); },
    pop:       () => { tone(480, 980, 0.08, 0.26, "sine", 0); tone(980, 1320, 0.09, 0.18, "triangle", 0.045); },
    pet:       () => { const p = 0.95 + Math.random() * 0.1; tone(660 * p, 990 * p, 0.09, 0.16, "sine", 0); tone(880 * p, 1320 * p, 0.11, 0.12, "sine", 0.07); },
    hop:       () => { const p = 0.94 + Math.random() * 0.14; tone(360 * p, 780 * p, 0.095, 0.22, "sine", 0); tone(620 * p, 960 * p, 0.075, 0.12, "triangle", 0.035); },
  };

  function play(name, arg) {
    if (!ctx || !gain) return;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    if (ctx.state !== "running") return;
    SOUNDS[name]?.(arg);
  }

  // --- Pointer click ripple ---
  // Spawns a lightweight expanding ring right where the user clicked/tapped an interactive control.
  function spawnRipple(x, y, { color, size = 34, burst = false, host = document.body } = {}) {
    if (reduced() || (!x && !y)) return;
    const r = document.createElement("span");
    r.className = "ui-ripple" + (burst ? " burst" : "");
    r.style.left = `${x}px`;
    r.style.top = `${y}px`;
    r.style.setProperty("--r-size", `${size}px`);
    if (color) r.style.setProperty("--r-color", color);
    (host || document.body).append(r);
    r.addEventListener("animationend", () => r.remove(), { once: true });
    setTimeout(() => r.remove(), 600);
  }

  // Global delegated feedback so every button, tab, swatch, switch, and clickable row feels alive.
  const INTERACTIVE = "button:not(:disabled), a.btn, a#mode, #info, #start, #account-panel a.row, #account-panel .cal-day";
  document.addEventListener("pointerdown", e => {
    if (e.button && e.button !== 0) return;
    const el = e.target.closest?.(INTERACTIVE);
    if (!el || el.hidden) return;

    // Determine ripple style & color
    let color = null, size = 36, burst = false;
    if (el.closest("#picker .swatches")) {
      color = getComputedStyle(el).backgroundColor;
      if (!color || color === "rgba(0, 0, 0, 0)") color = null;
      size = 44;
      burst = true;
    } else if (el.matches("#roll-button, #share button, body.shared #mode, .btn.pink, #save-sheet .go, #start")) {
      color = "rgba(255,255,255,.9)";
      size = 52;
      burst = true;
    } else if (el.closest("#gallery .grid")) {
      size = 42;
    }
    const host = el.closest("dialog[open]") ?? document.body;
    spawnRipple(e.clientX, e.clientY, { color, size, burst, host });
  }, { passive: true });

  // Play tasteful UI sound on click (after ARIA states update via microtask / next frame for switches)
  document.addEventListener("click", e => {
    const el = e.target.closest?.(INTERACTIVE);
    if (!el || el.hidden || el.id === "mute" || el.id === "roll-button") return;
    if (el.matches('[role="switch"]')) {
      queueMicrotask(() => play(el.getAttribute("aria-checked") === "true" ? "toggleOn" : "toggleOff"));
    } else if (el.matches('[role="tab"], .view-toggle button, #dl-format button, #dl-overlay button')) {
      play("tab");
    } else if (el.closest("#picker .swatches")) {
      const idx = [...el.parentElement.children].indexOf(el);
      play("swatch", idx);
    } else if (el.matches(".close, #picker-close, #score .hide")) {
      play("close");
    } else if (el.matches("#picker-toggle")) {
      queueMicrotask(() => play(el.getAttribute("aria-expanded") === "true" ? "open" : "close"));
    } else if (el.matches("#account, #save, #share-mp4, #about-toggle, #picker .choice, #score-pill")) {
      play("open");
    } else if (el.matches("#picker .step, .cal-step")) {
      play("step");
    } else {
      play("tap");
    }
  });

  // --- Gliding highlight indicators for tablists and segmented toggles ---
  // Tracks the active child's bounding box inside `container` using a CSS-animated `.glide` bar/pill.
  function attachSlider(container, { activeSelector, kind = "underline" } = {}) {
    if (!container) return null;
    container.classList.add("has-glide", `glide-${kind}`);
    const bar = document.createElement("i");
    bar.className = "glide";
    bar.setAttribute("aria-hidden", "true");
    container.prepend(bar);

    let positioned = false;
    function update(instant = false) {
      const active = container.querySelector(activeSelector);
      if (!active || active.offsetParent === null || !active.offsetWidth) {
        bar.style.opacity = "0";
        positioned = false;
        return;
      }
      const x = active.offsetLeft;
      const w = active.offsetWidth;
      if (instant || !positioned || reduced()) {
        bar.style.transition = "none";
        bar.style.transform = `translateX(${x}px)`;
        bar.style.width = `${w}px`;
        bar.style.opacity = "1";
        requestAnimationFrame(() => { bar.style.transition = ""; });
      } else {
        bar.style.transform = `translateX(${x}px)`;
        bar.style.width = `${w}px`;
        bar.style.opacity = "1";
      }
      positioned = true;
    }

    const mo = new MutationObserver(() => requestAnimationFrame(() => update(false)));
    mo.observe(container, { attributes: true, subtree: true, attributeFilter: ["aria-selected", "aria-pressed", "hidden", "class"] });
    const ro = new ResizeObserver(() => update(true));
    ro.observe(container);
    for (const child of container.children) if (child !== bar) ro.observe(child);

    requestAnimationFrame(() => update(true));
    return { update };
  }

  // --- Fast wave stagger for thumbnail grids ---
  function stagger(container, selector = ":scope > button, :scope > .tile-wrap", stepMs = 12, maxItems = 24) {
    if (!container || reduced()) return;
    let i = 0;
    for (const el of container.querySelectorAll(selector)) {
      if (el.hidden) continue;
      if (i < maxItems) {
        el.classList.remove("tile-in");
        el.style.setProperty("--stagger", `${i * stepMs}ms`);
        void el.offsetWidth;
        el.classList.add("tile-in");
        i++;
      } else {
        el.classList.remove("tile-in");
        el.style.removeProperty("--stagger");
      }
    }
  }

  return { play, spawnRipple, attachSlider, stagger };
}
