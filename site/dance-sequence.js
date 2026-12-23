const KEY = "uma-dance-sequence";
const MAX_STEPS = 32; // raised from 16 on request (#697)
const boundBars = n => Math.max(1, Math.min(32, Math.round(Number(n)) || 1));
const MAX_TIMESTAMP = 86400;
const validTime = value => Number.isFinite(value) && value >= 0 && value <= MAX_TIMESTAMP;

export function readDanceSteps(steps, known) {
  return Array.isArray(steps) ? steps.slice(0, MAX_STEPS)
    .filter(step => known.includes(step?.dance))
    .map(({ dance, bars, at }) => ({ dance, bars: boundBars(bars), ...(validTime(at) ? { at } : {}) })) : [];
}

// Explicit times anchor subsequent bar-count steps. If two steps land at the same time,
// the later row wins. Both live playback and export use this timeline.
export function sequenceTimeline(steps, period) {
  let start = 0, length = 0;
  const cues = new Map();
  for (const [step, row] of steps.entries()) {
    const at = row.at ?? start;
    start = at + row.bars * 4 * period;
    length = Math.max(length, start);
    cues.set(at, { dance: row.dance, at, step });
  }
  return { length, cues: [...cues.values()].sort((a, b) => a.at - b.at) };
}

export function createDanceSequence({ dances, danceName, picture, byName, available, stored, store, onChange, onEnable,
  clock, formatTimestamp, parseTimestamp, t }) {
  const root = document.getElementById("mix-sequence");
  const enable = root.querySelector("#mix-sequence-on");
  const list = root.querySelector("ol");
  const add = root.querySelector("#mix-sequence-add");
  const empty = root.querySelector("#mix-sequence-empty");
  const template = root.querySelector("template");
  // Names arrive after this is built (anims/names.json loads late), so label rows on each refresh.
  const sorted = () => dances.map(dance => [dance, danceName(dance)]).sort((a, b) => byName(a[1], b[1]));
  let saved;
  try { saved = JSON.parse(stored(KEY)); } catch {}
  enable.checked = saved?.enabled === true;
  const steps = readDanceSteps(saved?.steps, dances);

  function syncStatus() {
    const pool = available();
    empty.hidden = !enable.checked || steps.some(step => pool.includes(step.dance));
  }

  function save() {
    store(KEY, JSON.stringify({ enabled: enable.checked, steps }));
    syncStatus();
    onChange();
  }
  // A change by hand: an enabled sequence with a step she can dance plays through Dance mix, so make
  // sure that's on (not on restore/replace, and not for an empty sequence, which would be a random mix).
  function edited() {
    save();
    const pool = available();
    if (enable.checked && steps.some(step => pool.includes(step.dance))) onEnable?.();
  }

  function refresh() {
    const pool = new Set(available()), labels = sorted();
    list.replaceChildren(...steps.map((step, index) => {
      const row = template.content.firstElementChild.cloneNode(true);
      const select = row.querySelector("select"), bars = row.querySelector('input[type="number"]');
      const time = row.querySelector('input[type="text"]');
      for (const [dance, label] of labels) {
        if (dance !== step.dance && !pool.has(dance)) continue;
        const option = new Option(label, dance);
        option.disabled = !pool.has(dance);
        option.setAttribute("translate", "no");
        select.add(option);
      }
      select.value = step.dance;
      const pic = row.querySelector("img"), show = () => { pic.style.visibility = ""; pic.src = picture(step.dance); };
      pic.onerror = () => { pic.style.visibility = "hidden"; };
      show();
      select.onchange = () => { step.dance = select.value; show(); edited(); };
      bars.value = step.bars;
      bars.onchange = () => { bars.value = step.bars = boundBars(bars.value); edited(); };
      const showTime = () => { time.value = step.at === undefined ? "" : formatTimestamp(step.at); };
      showTime();
      time.oninput = () => time.setCustomValidity("");
      time.onchange = () => {
        const value = parseTimestamp(time.value);
        if (value === null) delete step.at;
        else if (validTime(value)) step.at = Math.round(value * 10) / 10;
        else {
          time.setCustomValidity(t("Enter seconds or a time such as 1:23.4."));
          time.reportValidity();
          return;
        }
        showTime();
        edited();
      };
      row.querySelector("[data-capture]").onclick = () => {
        const value = clock();
        if (!validTime(value)) return;
        step.at = Math.round(value * 10) / 10;
        time.setCustomValidity("");
        showTime();
        edited();
      };
      for (const button of row.querySelectorAll("[data-move]")) {
        const next = index + Number(button.dataset.move);
        button.disabled = next < 0 || next >= steps.length;
        button.onclick = () => {
          steps.splice(index, 1);
          steps.splice(next, 0, step);
          refresh();
          edited();
          const moved = list.children[next];
          (moved.querySelector(`[data-move="${button.dataset.move}"]:enabled`) ?? moved.querySelector("select")).focus();
        };
      }
      row.querySelector("[data-remove]").onclick = () => {
        steps.splice(index, 1);
        refresh();
        save();
        (list.children[Math.min(index, steps.length - 1)]?.querySelector("[data-remove]") ?? add).focus();
      };
      return row;
    }));
    add.disabled = steps.length >= MAX_STEPS || !pool.size;
    syncStatus();
  }

  enable.onchange = edited; // the sequence plays through Dance mix
  add.onclick = () => {
    const pool = available(), last = steps.at(-1)?.dance;
    if (!pool.length || steps.length >= MAX_STEPS) return;
    steps.push({ dance: pool.find(d => d !== last) ?? pool[0], bars: 4 });
    if (steps.length === 1) enable.checked = true; // a first step turns the sequence on
    refresh();
    edited();
    list.lastElementChild.querySelector("select").focus();
  };

  return {
    replace(next, enabled = next.length > 0) {
      steps.splice(0, steps.length, ...readDanceSteps(next, dances));
      enable.checked = enabled;
      refresh();
      save();
    },
    get enabled() { return enable.checked; },
    get steps() { return steps.map(step => ({ ...step })); },
    get active() {
      if (!enable.checked) return [];
      const pool = new Set(available());
      return steps.filter(step => pool.has(step.dance)).map(step => ({ ...step }));
    },
    refresh,
    // Names loaded late (anims/names.json): relabel the rows, but not under someone typing in one.
    relabel() {
      if (list.contains(document.activeElement)) list.addEventListener("focusout", () => setTimeout(() => this.relabel()), { once: true });
      else refresh();
    },
  };
}
