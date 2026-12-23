// Free Mode DJ transitions. Keep the new deck at 1x so the stage, seek and
// recording clocks always use the original song's timeline.
const modes = ["auto", "blend", "bass", "echo", "filter", "drop", "vinyl", "random"];
const mod = (n, d) => ((n % d) + d) % d;
export function tempoGap(a, b) {
  if (!(a > 0 && b > 0)) return Infinity;
  return Math.abs(Math.log2(b / a) - Math.round(Math.log2(b / a)));
}

// Compare the last and first bar. Only committed transitions enter recent,
// so a pause, reschedule or Mix now keeps the effect shown in the preview.
function autoTransition(a, b, match, beats, recent) {
  const mean = values => values?.length ? values.reduce((sum, v) => sum + v, 0) / values.length : .5;
  const out = mean(a?.energy?.slice(-4)), intro = mean(b?.energy?.slice(0, 4));
  const gap = tempoGap(a?.bpm, b?.bpm);
  const scores = {
    filter: (gap < .23 ? 2.6 : 2) + Math.max(0, out - intro) * 3,
    echo: (gap >= .23 ? 3 : 1.5) + (1 - intro) * 2.5,
  };
  if (match) {
    scores.blend = 4 + (beats === 16 ? .7 : 0) + (gap < .04 ? .6 : 0) - Math.abs(out - intro);
    scores.bass = 2.4 + 3.6 * Math.min(out, intro);
  }
  if (a && b) {
    if (intro > .65 || b.drops?.includes(0)) scores.drop = 3 + (intro - out) * 4 + (beats === 4 ? 1 : 0);
    if (!match && gap >= .23 && out > intro + .2) scores.vinyl = 4.5;
  }
  if (recent[1] in scores) scores[recent[1]] -= 1.4;
  return Object.keys(scores).filter(mode => mode !== recent[0]).sort((x, y) => scores[y] - scores[x])[0];
}

export function planMix(settings, a, b, duration, incoming, elapsed, now, recent = []) {
  const match = a && b && tempoGap(a.bpm, b.bpm) <= Math.log2(1.08);
  let mode = settings.mode;
  const choices = match ? ["blend", "bass", "filter", "drop", "echo", "vinyl"] : ["filter", "drop", "echo", "vinyl"];
  if (mode === "random") mode = choices[Math.floor(Math.random() * choices.length)];
  if (mode === "auto") mode = autoTransition(a, b, match, settings.beats, recent);
  if (!match && ["blend", "bass"].includes(mode)) mode = "echo";
  const sync = match && (["blend", "bass"].includes(mode) || (settings.mode === "auto" && mode === "filter"));
  const rate = sync ? 2 ** (Math.log2(b.bpm / a.bpm) - Math.round(Math.log2(b.bpm / a.bpm))) : 1;
  const period = b?.period || a?.period || .5;
  const cap = Math.min(duration / 3, incoming / 3, 10);
  const beats = Math.min(settings.beats, mode === "drop" ? 1 : mode === "vinyl" ? 4 : mode === "echo" ? 6 : 16);
  const length = Math.min(cap, Math.max(.15, Math.floor(cap / period) * period), beats * period);
  const first = b ? b.offset + (mode === "drop" ? 0 : b.down * period) : 0;
  const earliest = elapsed + .35;
  const base = Math.floor(earliest / duration) * duration;
  let at = now ? earliest : base + duration - length * rate;
  // Align the incoming bar's first kick to an outgoing downbeat without skipping the intro.
  // When preloading finishes late, shorten the overlap instead of waiting a full loop.
  if (a && b && (sync || mode === "drop")) {
    const bar = a.period * 4, origin = base + a.offset + a.down * a.period - first * rate;
    const aligned = origin + Math.floor((at - origin) / bar) * bar;
    at = now || aligned < earliest ? origin + Math.ceil((earliest - origin) / bar) * bar : aligned;
  }
  at = Math.max(earliest, at);
  return { mode, rate, at, length, first, beat: a?.period || .5, bpm: [a?.bpm, b?.bpm] };
}

// Waveform similarity overlap-add. Only stretch a short outgoing clip. Search
// near each expected grain for a common stereo splice to preserve vocal pitch.
export function renderTail(ctx, buffer, section, plan) {
  const sr = buffer.sampleRate, count = Math.ceil(plan.length * sr);
  const out = ctx.createBuffer(buffer.numberOfChannels, count, sr);
  const size = Math.max(1, Math.round(section.length * sr)), start = Math.round(section.start * sr);
  const pos = Math.round(mod(plan.at, section.length) * sr);
  const span = Math.ceil(count * Math.max(1, plan.rate)) + Math.ceil(sr * .1);
  const channels = Array.from({length: buffer.numberOfChannels}, (_, c) => {
    const src = buffer.getChannelData(c), data = new Float32Array(span);
    for (let i = 0; i < span; i++) data[i] = src[Math.min(src.length - 1, start + (pos + i) % size)];
    return { data, dest: out.getChannelData(c) };
  });
  const hop = Math.round(sr * .042), overlap = Math.round(sr * .014), radius = Math.round(sr * .007);
  const { data, dest } = channels[0];
  for (let i = 0; i < count; i += hop) {
    let index = Math.round(i * plan.rate);
    if (i && Math.abs(plan.rate - 1) > .0001) {
      let best = Infinity;
      const target = index, n = Math.min(overlap, count - i);
      for (let k = target - radius; k <= target + radius; k += 2) {
        let error = 0;
        for (let j = 0; j < n; j += 8) {
          const delta = dest[i+j] - data[k+j];
          error += delta * delta;
          if (error >= best) break;
        }
        if (error < best) { best = error; index = k; }
      }
    }
    for (const {data, dest} of channels) {
      const end = Math.min(count - i, hop + overlap);
      for (let j = 0; j < end; j++) {
        const mix = i ? Math.min(1, j / overlap) : 1;
        dest[i+j] += (data[index+j] - dest[i+j]) * mix;
      }
    }
  }
  if (plan.mode === "echo") {
    const delay = Math.max(1, Math.round(sr * Math.min(plan.beat * .75, plan.length / 3)));
    for (const {dest} of channels) for (let i = delay; i < count; i++) {
      const dry = Math.max(0, 1 - (i - delay) / delay);
      dest[i] = dry * dest[i] + (1 - dry) * .72 * dest[i-delay];
    }
  }
  return out;
}

export function scheduleTail(ctx, input, from, section, plan, at, curve) {
  const node = ctx.createBufferSource(), eq = ctx.createBiquadFilter(), gain = ctx.createGain();
  node.buffer = renderTail(ctx, from.buffer, section, plan);
  const end = at + plan.length;
  eq.type = "highpass";
  eq.Q.value = -3;
  eq.frequency.setValueAtTime(20, at);
  eq.frequency.exponentialRampToValueAtTime(plan.mode === "filter" ? 3500 : plan.mode === "bass" ? 380 : 110,
    at + plan.length * (plan.mode === "bass" ? .52 : .95));
  if (plan.mode === "vinyl") {
    node.playbackRate.setValueAtTime(1, at);
    node.playbackRate.exponentialRampToValueAtTime(.08, end);
  }
  const splice = Math.min(.018, plan.length * .1);
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(1, at + splice);
  gain.gain.setValueCurveAtTime(curve, at + splice, plan.length - splice);
  node.connect(eq).connect(gain).connect(input);
  node.onended = () => { node.disconnect(); eq.disconnect(); gain.disconnect(); };
  node.start(at);
  node.stop(end + .01);
  from.level.gain.setValueAtTime(1, at);
  from.level.gain.linearRampToValueAtTime(0, at + splice);
  return node;
}

export function incomingEQ(ctx, node, level, plan, at) {
  if (!["bass", "filter"].includes(plan.mode)) return null;
  const eq = ctx.createBiquadFilter();
  eq.type = "lowshelf";
  eq.frequency.value = 220;
  eq.gain.value = -18;
  eq.gain.setValueAtTime(-18, at + plan.length * .35);
  eq.gain.linearRampToValueAtTime(0, at + plan.length * .62);
  node.connect(eq).connect(level);
  return eq;
}

const defaults = { on: false, mode: "auto", beats: 8, smart: true, fx: true };
export function createDJ({ t, stored, store, change, audition }) {
  const el = id => document.getElementById("dj-" + id);
  const toggle = el("on"), panel = el("settings"), mode = el("mode"), smart = el("smart"), fx = el("fx");
  const beats = [...el("beats").querySelectorAll("input")], button = el("now");
  const next = el("next"), status = el("status"), hint = el("hint");
  const prefs = { ...defaults };
  const setText = (target, text) => { if (target.textContent !== text) target.textContent = text; };
  function sync() {
    toggle.setAttribute("aria-checked", prefs.on);
    panel.inert = mode.hidden = !prefs.on;
    mode.value = prefs.mode;
    for (const radio of beats) radio.checked = +radio.value === prefs.beats;
    smart.checked = prefs.smart;
    fx.checked = prefs.fx;
  }
  function restore(saved) {
    for (const key of ["on","smart","fx"]) prefs[key] = typeof saved?.[key] === "boolean" ? saved[key] : defaults[key];
    prefs.mode = modes.includes(saved?.mode) ? saved.mode : defaults.mode;
    prefs.beats = [4,8,16].includes(saved?.beats) ? saved.beats : defaults.beats;
    sync();
  }
  let saved;
  try { saved = JSON.parse(stored("uma-dj") ?? stored("uma-dj-test")); } catch {}
  restore(saved);
  toggle.hidden = el("group").hidden = false;
  function save(key, value) {
    prefs[key] = value;
    sync();
    store("uma-dj", JSON.stringify(prefs));
    change(key);
  }
  toggle.onclick = () => save("on", !prefs.on);
  mode.onchange = () => save("mode", mode.value);
  for (const radio of beats) radio.onchange = () => save("beats", +radio.value);
  smart.onchange = () => save("smart", smart.checked);
  fx.onchange = () => save("fx", fx.checked);
  button.onclick = audition;

  let last = null;
  const recent = [];
  return {
    prefs, recent,
    restore(saved) { restore(saved); store("uma-dj", JSON.stringify(prefs)); },
    started(plan, end) {
      last = { plan, end };
      recent.unshift(plan.mode);
      if (recent.length > 2) recent.pop();
    },
    controls(order, busy) {
      for (const control of [toggle, mode, smart, fx, ...beats]) control.disabled = busy;
      smart.parentElement.hidden = !prefs.on || order !== "random";
      setText(hint, t(order !== "off" ? "Blend songs during autoplay"
        : prefs.on ? "Choose Next song or Random song to resume" : "Turns on Next song and blends tracks"));
    },
    update(order, record, scheduled, time, paused, loading, locked) {
      if (!prefs.on || panel.closest("[hidden]")) return;
      const mixing = last && time < last.end && !paused && last.plan === record?.djPlan;
      const plan = mixing ? last.plan : scheduled?.plan;
      button.disabled = !scheduled?.plan || paused || !!mixing || locked;
      button.hidden = order === "off";
      const message = order === "off" ? "Autoplay is off"
        : !record ? "Choose a song."
        : record.youtube ? "Choose a song or local file"
        : paused ? "Playback paused"
        : !plan ? loading ? "Preparing next song…" : "Waiting for a second song…"
        : mixing ? "Mixing now" : null;
      const title = scheduled?.next.track?.title || scheduled?.next.id.replace(/\.mp3$/i, "");
      setText(next, message ? t(message) : title);
      next.title = next.textContent;
      const effect = plan && mode.options[modes.indexOf(plan.mode)].textContent;
      const bpm = plan?.bpm.every(Boolean) ? " · " + plan.bpm.map(Math.round).join(" → ") + " BPM" : "";
      const seconds = mixing ? plan.length.toFixed(1) : Math.max(0, Math.ceil((scheduled?.at ?? time) - time));
      setText(status, plan && (!message || mixing) ? effect + bpm + " · " + seconds + "s" : "");
    },
  };
}
