// Small X / Y / Z number boxes under the Move / Rotate / Scale tools (uma and prop cards): type a
// value (Enter or leaving the box applies it, Escape puts it back, ↑/↓ step it, Shift ×10), or drag
// the axis letter sideways to scrub. They follow the gizmo, refreshed each frame by the owner.
//
// get(mode) → the numbers to show (Scale adds a fourth, All: the even size).
// set(mode, index, value, done) → apply one; done is true once a typed value or a scrub ends (save).
const MODES = {
  translate: { axes: ["X", "Y", "Z"], step: 0.01, digits: 2 },
  rotate: { axes: ["X", "Y", "Z"], step: 1, digits: 1 },
  scale: { axes: ["X", "Y", "Z", "All"], step: 0.01, digits: 2, ratio: true },
};

export function createAxisFields(box, { get, set, titles = {}, t = s => s }) {
  let mode = null, fields = [], scrub = null;
  const format = (v, digits) => (+(+v).toFixed(digits)).toString();
  const parse = s => {
    const n = parseFloat(String(s).replace(",", ".").replace(/[^\d.+\-e]/gi, ""));
    return Number.isFinite(n) ? n : null;
  };

  function build(next) {
    mode = next;
    box.replaceChildren();
    fields = [];
    const spec = MODES[mode];
    box.hidden = !spec;
    if (!spec) return;
    box.style.setProperty("--n", spec.axes.length);
    spec.axes.forEach((axis, i) => {
      const label = document.createElement("label");
      label.className = "axis-field";
      label.dataset.axis = axis.toLowerCase();
      const grip = document.createElement("span");
      grip.textContent = axis === "All" ? t("All") : axis;
      const title = titles[mode]?.[i];
      if (title) label.title = t(title);
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "decimal";
      input.enterKeyHint = "done";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("aria-label", title ? t(title) : axis);
      label.append(grip, input);
      box.append(label);
      fields.push({ input, grip });

      const apply = (v, done) => set(mode, i, v, done);
      input.addEventListener("focus", () => input.select());
      input.addEventListener("change", () => {
        const v = parse(input.value);
        if (v !== null) apply(v, true);
        refresh(true);
      });
      input.addEventListener("keydown", e => {
        e.stopPropagation(); // G / R / S, Delete and Escape belong to the box here, not the card
        if (e.key === "Enter") { input.blur(); return; }
        if (e.key === "Escape") { refresh(true); input.blur(); return; }
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        const now = parse(input.value) ?? get(mode)?.[i] ?? 0, dir = e.key === "ArrowUp" ? 1 : -1, big = e.shiftKey ? 10 : 1;
        apply(spec.ratio ? now * Math.pow(1.05, dir * big) : now + dir * big * (spec.step >= 1 ? spec.step : spec.step * 10), true);
        refresh(true);
        input.select();
      });

      // Scrub: drag the letter sideways (Shift for fine). A press without a drag types instead.
      grip.addEventListener("pointerdown", e => {
        if (e.button !== 0) return;
        e.preventDefault();
        try { grip.setPointerCapture(e.pointerId); } catch {}
        scrub = { i, id: e.pointerId, x0: e.clientX, start: get(mode)?.[i] ?? 0, moved: false };
      });
      grip.addEventListener("pointermove", e => {
        if (!scrub || scrub.i !== i || e.pointerId !== scrub.id) return;
        const dx = e.clientX - scrub.x0;
        if (!scrub.moved && Math.abs(dx) < 3) return;
        scrub.moved = true;
        const d = dx * (e.shiftKey ? 0.1 : 1);
        apply(spec.ratio ? scrub.start * Math.exp(d * 0.006) : scrub.start + d * spec.step, false);
        refresh(true);
      });
      const stop = e => {
        if (!scrub || scrub.i !== i || e.pointerId !== scrub.id) return;
        const moved = scrub.moved;
        scrub = null;
        if (moved) { apply(get(mode)?.[i] ?? 0, true); refresh(true); }
        else input.focus();
      };
      grip.addEventListener("pointerup", stop);
      grip.addEventListener("pointercancel", stop);
    });
  }

  // Show the current numbers (each frame is fine: it only writes what changed, and leaves a box
  // being typed in alone unless `force`).
  function refresh(force = false, next = mode) {
    if (next !== mode) build(next);
    if (!mode) return;
    const values = get(mode), spec = MODES[mode];
    if (!values) return;
    fields.forEach(({ input }, i) => {
      if (!force && document.activeElement === input) return;
      const text = format(values[i] ?? 0, spec.digits);
      if (input.value !== text) input.value = text;
    });
  }
  return { refresh, get scrubbing() { return !!scrub; } };
}

// A per-axis size typed into one Scale box (`all`: the three world sizes, `i` the one typed) split
// into an even size and stretches inside the limits, keeping the other two axes as they were
// whenever the limits allow (the even size is the cube root of the three, nudged to fit).
export function splitStretch(all, i, { sizeMin, sizeMax, stretchMin, stretchMax }) {
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const others = all.filter((_, j) => j !== i);
  const lo = Math.max(sizeMin, ...others.map(v => v / stretchMax)), hi = Math.min(sizeMax, ...others.map(v => v / stretchMin));
  const even = Math.cbrt(all[0] * all[1] * all[2]);
  const size = lo <= hi ? clamp(even, lo, hi) : clamp(even, sizeMin, sizeMax);
  const [sx, sy, sz] = all.map(v => clamp(v / size, stretchMin, stretchMax));
  return { size, sx, sy, sz };
}
