// Customise > Stage > Choose effects (free mode): a panel, in Settings' style, that turns each stage
// effect on or off, sets its strength and colour, and sizes the glowstick crowd. The page owns the mix
// (on, level, color, crowd, spots) and its saving, sharing and undo; this only draws and edits it.
const ico = d => `<svg viewBox="0 0 24 24" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

// [key, name, what it does, icon]. Classic: stage.js's originals. Concert: concert-rig.js's, in the
// order daily rolls add them.
export const FX_GROUPS = [
  ["Classic", [
    ["jukebox", "Jukebox lamp + notes", "Lamp and notes keep the beat", '<rect x="5" y="3" width="14" height="18" rx="7"/><path d="M9 16h6M12 7v5"/>'],
    ["floor", "Floor pulse", "A ring pulses across the floor", '<ellipse cx="12" cy="16" rx="9" ry="3.5"/><ellipse cx="12" cy="16" rx="4" ry="1.4"/><path d="M12 4v6M9 7l3 3 3-3"/>'],
    ["spots", "Spotlights", "Beams sweep across the stage", '<path d="M9 3h6l-1 6h-4z"/><path d="M10 9 5 21h14L14 9"/>'],
    ["outline", "Outline glow", "Her outline glows on the beat", '<circle cx="12" cy="7" r="3.5"/><path d="M5 21c0-4 3-7 7-7s7 3 7 7"/>'],
    ["backdrop", "Backdrop breathing", "The background swells with the music", '<rect x="3" y="4" width="18" height="15" rx="2"/><path d="M3 15c3-3 6 1 9-1s6-3 9-1"/>'],
    ["punch", "Camera punch", "The camera kicks on each bar", '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'],
    ["drops", "Drop bursts", "A burst of shapes when the drop hits", '<path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M5 19l3-3M16 8l3-3"/>'],
  ]],
  ["Concert", [
    ["audience", "Glowstick audience", "Fans waving penlights at the front", '<path d="M6 21 9.5 7M18 21 14.5 7"/><path d="M9.5 7 10.5 3M14.5 7 13.5 3"/>'],
    ["tiles", "LED dancefloor", "Light-up tiles under the dancers", '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>'],
    ["mirror", "Mirror sheen", "A glossy floor that reflects the dancers", '<path d="M3 13h18"/><path d="M7 13V8a5 5 0 0 1 10 0v5"/><path d="M8 17h8M10 20.5h4"/>'],
    ["lasers", "Laser show", "Laser fans behind the stage", '<path d="M12 21 3 5M12 21 8.5 3M12 21l3.5-18M12 21l9-16"/>'],
    ["eq", "Equalizer wall", "Bars dance on the back wall", '<path d="M4 20v-7M9 20V6M14 20v-9M19 20V9"/>'],
    ["trails", "Light trails", "Hands and feet leave streaks of light", '<path d="M3 19c6 0 8-13 15-13"/><path d="M3 14c4 0 6-7 10-8" opacity=".55"/><circle cx="19.5" cy="6" r="1.8"/>'],
    ["shock", "Bass shockwave", "The picture ripples on the drop", '<circle cx="12" cy="12" r="2"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="10" opacity=".55"/>'],
    ["echo", "Dance afterimages", "Echoes of each move trail behind", '<circle cx="15" cy="7" r="3"/><path d="M10 21c0-3.5 2-6 5-6s5 2.5 5 6"/><path d="M8.5 4.3a3 3 0 0 0 0 5.4M4 21c0-3 1.5-5.6 4-6.4" opacity=".55"/>'],
    ["impact", "Anime impact frames", "Speed lines flash on the drop", '<path d="M12 3l2.3 6.2L21 9.5l-5.2 4.2L17.5 21 12 17.2 6.5 21l1.7-7.3L3 9.5l6.7-.3z"/>'],
  ]],
];

// Effects with a Colour line: every one that draws in colour, but not the jukebox (Customise has its
// lamp and notes colours), the camera punch or the shockwave (it only bends the picture).
export const FX_COLOR_KEYS = ["floor", "spots", "outline", "backdrop", "drops", "audience", "tiles", "mirror", "lasers", "eq", "trails", "echo", "impact"];
const FX_SWATCHES = [["Pink", "#ff4fa3"], ["Red", "#ff3b3b"], ["Yellow", "#ffd23f"], ["Green", "#3ddc84"], ["Cyan", "#2fd6ff"], ["White", "#ffffff"]];

// opts: dialog, opener (the Customise button), mix() → { on, level, color, crowd, spots }, change(next, final):
// hands back an edited copy (final: a slider was let go or a switch flipped), master: { get(), set(on) },
// defaults() → the mix Reset effects goes back to, reducedMotion, levels: { min, max }.
export function createFxMenu({ dialog, opener, mix, change, master, defaults, reducedMotion, crowdLevels = 5, spotsMax = 6 }) {
  const rows = new Map();
  const copy = () => { const m = mix(); return { on: { ...m.on }, level: { ...m.level }, color: { ...m.color }, crowd: m.crowd, spots: m.spots }; };
  const masterBtn = dialog.querySelector("#fx-master");
  for (const [title, list] of FX_GROUPS) {
    const card = dialog.querySelector(`[data-fx-group="${title}"]`);
    for (const [key, name, about, icon] of list) {
      const row = document.createElement("div");
      row.className = "set-row fx-row";
      row.dataset.fx = key;
      row.innerHTML = `<span class="set-ico">${ico(icon)}</span><span class="set-txt"><span class="label"></span><small></small></span>` +
        `<button type="button" class="fx-switch" role="switch" aria-checked="false"><span class="set-track"><span class="set-knob"></span></span></button>` +
        `<div class="set-sub fx-level"><span class="fx-sub-label">Intensity</span><input type="range" min="10" max="150" step="5" aria-label="Intensity"><output translate="no"></output></div>`;
      row.querySelector(".label").textContent = name;
      row.querySelector("small").textContent = about;
      const toggle = row.querySelector(".fx-switch"), range = row.querySelector("input"), out = row.querySelector("output");
      toggle.setAttribute("aria-label", name);
      const flip = () => {
        const next = copy();
        next.on[key] = !next.on[key];
        if (next.on[key] && !master.get()) master.set(true); // turning one on wakes the whole show
        change(next, true);
        sync();
      };
      toggle.onclick = e => { e.stopPropagation(); flip(); };
      row.onclick = e => { if (!e.target.closest(".set-sub")) flip(); };
      const setLevel = final => {
        const next = copy(), v = +range.value / 100;
        if (v === 1) delete next.level[key];
        else next.level[key] = v;
        out.textContent = range.value + "%";
        change(next, final);
      };
      range.oninput = () => setLevel(false);
      range.onchange = () => setLevel(true);
      range.ondblclick = () => { range.value = 100; setLevel(true); };
      let crowd = null, count = null, paint = null;
      if (key === "spots") { // how many: a second slider under the strength
        const sub = document.createElement("div");
        sub.className = "set-sub fx-level fx-count";
        sub.innerHTML = `<span class="fx-sub-label">Count</span><input type="range" min="1" max="${spotsMax}" step="1" aria-label="Count"><output translate="no"></output>`;
        const input = sub.querySelector("input"), shown = sub.querySelector("output");
        const setCount = final => {
          const next = copy();
          next.spots = +input.value;
          shown.textContent = input.value;
          change(next, final);
        };
        input.oninput = () => setCount(false);
        input.onchange = () => setCount(true);
        count = { input, shown };
        row.append(sub);
      }
      if (key === "audience") {
        crowd = document.createElement("div");
        crowd.className = "set-sub fx-crowd";
        crowd.innerHTML = `<span class="fx-sub-label">Crowd size</span><div class="fx-steps" role="group" aria-label="Crowd size"></div>`;
        const steps = crowd.querySelector(".fx-steps");
        for (let n = 1; n <= crowdLevels; n++) {
          const b = Object.assign(document.createElement("button"), { type: "button", textContent: n });
          b.setAttribute("translate", "no");
          b.setAttribute("aria-pressed", "false");
          b.onclick = () => { const next = copy(); next.crowd = n; change(next, true); sync(); };
          steps.append(b);
        }
        row.append(crowd);
      }
      if (FX_COLOR_KEYS.includes(key)) { // Auto (its own colours), a swatch, or any colour
        const sub = document.createElement("div");
        sub.className = "set-sub fx-color";
        sub.innerHTML = `<span class="fx-sub-label">Colour</span><div class="fx-swatches" role="group" aria-label="Colour">` +
          `<button type="button" class="fx-auto" aria-pressed="false">Auto</button></div>`;
        const box = sub.querySelector(".fx-swatches");
        const setColor = (hex, final) => {
          const next = copy();
          if (hex) next.color[key] = hex;
          else delete next.color[key];
          change(next, final);
          if (final) sync();
        };
        box.querySelector(".fx-auto").onclick = () => setColor(null, true);
        const swatches = FX_SWATCHES.map(([name, hex]) => {
          const b = Object.assign(document.createElement("button"), { type: "button", title: name });
          b.setAttribute("aria-label", name);
          b.setAttribute("aria-pressed", "false");
          b.style.background = hex;
          b.dataset.hex = hex;
          b.onclick = () => setColor(hex, true);
          box.append(b);
          return b;
        });
        const custom = Object.assign(document.createElement("label"), { className: "fx-custom", title: "Custom colour" });
        custom.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
        const input = Object.assign(document.createElement("input"), { type: "color", value: "#ff4fa3" });
        input.setAttribute("aria-label", "Custom colour");
        input.oninput = () => setColor(input.value, false);
        input.onchange = () => setColor(input.value, true);
        custom.append(input);
        box.append(custom);
        paint = { auto: box.querySelector(".fx-auto"), swatches, custom, input };
        row.append(sub);
      }
      rows.set(key, { row, toggle, range, out, crowd, count, paint });
      card.append(row);
    }
  }
  function sync() {
    const m = mix(), on = master.get();
    masterBtn.setAttribute("aria-checked", on);
    dialog.classList.toggle("fx-all-off", !on);
    for (const [key, { row, toggle, range, out, crowd, count, paint }] of rows) {
      const lit = !!m.on[key];
      toggle.setAttribute("aria-checked", lit);
      row.classList.toggle("off", !lit);
      for (const sub of row.querySelectorAll(".set-sub")) sub.hidden = !lit;
      if (document.activeElement !== range) {
        range.value = Math.round((m.level[key] ?? 1) * 100);
        out.textContent = range.value + "%";
      }
      if (crowd) for (const b of crowd.querySelectorAll("button")) b.setAttribute("aria-pressed", +b.textContent === m.crowd);
      if (count && document.activeElement !== count.input) count.input.value = count.shown.textContent = m.spots;
      if (paint) {
        const hex = m.color?.[key] ?? null, preset = paint.swatches.find(b => b.dataset.hex === hex);
        paint.auto.setAttribute("aria-pressed", !hex);
        for (const b of paint.swatches) b.setAttribute("aria-pressed", b === preset);
        const own = !!hex && !preset;
        paint.custom.dataset.active = own;
        paint.custom.style.background = own ? hex : "";
        if (hex && document.activeElement !== paint.input) paint.input.value = hex;
      }
    }
  }
  masterBtn.onclick = () => { master.set(!master.get()); sync(); };
  // Turn all on / Turn all off: every effect's switch at once (strengths and crowd size stay put).
  const setAll = on => {
    const next = copy();
    for (const key of rows.keys()) next.on[key] = on;
    if (on && !master.get()) master.set(true);
    change(next, true);
    sync();
  };
  dialog.querySelector("#fx-all").onclick = () => setAll(true);
  dialog.querySelector("#fx-none").onclick = () => setAll(false);
  dialog.querySelector("#fx-reset").onclick = () => { change(defaults(), true); sync(); };
  function close() {
    if (!dialog.open || dialog.classList.contains("closing")) return;
    if (reducedMotion.matches) return dialog.close();
    dialog.classList.add("closing");
    let done = false;
    const finish = () => { if (done) return; done = true; dialog.classList.remove("closing"); dialog.close(); };
    dialog.addEventListener("animationend", e => { if (e.target === dialog) finish(); }, { once: true });
    setTimeout(finish, 400);
  }
  dialog.querySelector(".head .close").onclick = close;
  dialog.addEventListener("click", e => { if (e.target === dialog) close(); });
  dialog.addEventListener("cancel", e => { e.preventDefault(); close(); });
  dialog.addEventListener("close", () => opener?.setAttribute("aria-expanded", "false"));
  opener.onclick = () => {
    if (dialog.open) return;
    sync();
    dialog.showModal();
    opener.setAttribute("aria-expanded", "true");
  };
  return { sync, close };
}
