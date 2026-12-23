import { emoteGalleryButton, emoteGroups, groupedEmoteOptions } from "./emote-picker.js?v=ea27c39e";
const GAP_KEY = "uma-emote-gap";
const SEQUENCE_KEY = "uma-emote-sequence";
const LOOP_KEY = "uma-emote-loop";
const DEFAULT_GAP = 1;
const MAX_STEPS = 16;
const STANDING = "standing-idle";
// The face-cell locators' tracks: umac.js writes them as `<locator>.position[x]` (the cell number).
const FACE_TRACK = /^(Eye_[LR]_Ctrl|Mayu_[LR]_Ctrl|Mouth_Ctrl|Cheek_Ctrl)\.position(\[x\])?$/;
const clipFaceTracks = new WeakMap();
function faceTracksFor(clip) {
  if (!clipFaceTracks.has(clip)) {
    clipFaceTracks.set(clip, clip.tracks.flatMap(track => {
      const m = FACE_TRACK.exec(track.name);
      return m ? [{ name: m[1], x: !!m[2], interpolant: track.createInterpolant() }] : [];
    }));
  }
  return clipFaceTracks.get(clip);
}

export function boundEmoteGap(value) {
  const seconds = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  return Number.isFinite(seconds) ? Math.round(Math.max(0, Math.min(5, seconds)) * 10) / 10 : DEFAULT_GAP;
}

export function readEmoteSteps(steps, catalog) {
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, MAX_STEPS).filter(step => catalog.has(step?.emote))
    .map(({ emote, gap }) => ({ emote, gap: boundEmoteGap(gap) }));
}

export function emoteTimeline(steps, catalog, tall) {
  const phases = [];
  let length = 0;
  const duration = id => tall ? catalog.get(id).tallDuration : catalog.get(id).duration;
  function add(id, span, gap = false) {
    if (span <= 0) return;
    phases.push({ id, at: length, span, duration: duration(id), gap });
    length += span;
  }
  for (const step of steps) {
    add(step.emote, duration(step.emote));
    if (!catalog.get(step.emote).idle) add(STANDING, step.gap, true);
  }
  return { length, phases };
}

export function emoteFrame({ length, phases }, elapsed) {
  const at = elapsed % length;
  const index = phases.findLastIndex(phase => phase.at <= at);
  const phase = phases[index];
  const offset = at - phase.at;
  const previous = phases[index - 1] ?? (elapsed >= length ? phases.at(-1) : null);
  const weight = Math.min(1, offset / Math.min(0.18, phase.span / 2));
  const frame = { id: phase.id, time: phase.gap ? offset % phase.duration : offset };
  if (previous && previous.id !== phase.id && weight < 1) {
    frame.from = {
      id: previous.id, weight: 1 - weight,
      time: previous.gap ? previous.span % previous.duration : previous.duration,
    };
  }
  return frame;
}

export function emoteLoopFrame(id, [start, end], elapsed, blend = false) {
  if (elapsed < end) return { id, time: elapsed };
  const span = end - start;
  const offset = (elapsed - end) % span;
  const frame = { id, time: start + offset };
  const fade = Math.min(0.15, span / 2);
  if (blend && offset < fade) {
    // Hold the last action pose as the next cycle starts. Both samples stay
    // within the action window, including when the clip has an outro.
    const progress = offset / fade;
    frame.from = { id, time: end, weight: 1 - progress * progress * (3 - 2 * progress) };
  }
  return frame;
}

export function needsEmoteLoopBlend(clip, [start, end]) {
  return clip.tracks.some(track => {
    const interpolant = track.createInterpolant();
    const first = interpolant.evaluate(Math.fround(start)).slice();
    const last = interpolant.evaluate(Math.fround(end));
    // Opposite quaternion signs describe the same orientation.
    const sign = track.ValueTypeName === "quaternion" &&
      first.reduce((dot, value, i) => dot + value * last[i], 0) < 0 ? -1 : 1;
    return first.some((value, i) => Math.abs(value - sign * last[i]) > 1e-6);
  });
}

export function randomEmote(entries, current, random = Math.random) {
  const candidates = entries.length > 1 ? entries.filter(({ id }) => id !== current) : entries;
  return candidates[Math.floor(random() * candidates.length)]?.id;
}

export function createEmoteFields({ picker, danceRow, loopButton, gap, output, t, openGallery = () => {} }) {
  const emoteRow = picker.closest(".field");
  let entries;
  const preview = emoteGalleryButton(picker, { t, open: openGallery });
  const showGap = () => { output.value = Number(gap.value).toFixed(1); };
  gap.oninput = showGap;
  return state => {
    const { selection, active, loopSupported, loopEnabled, gapDisabled } = state;
    if (entries !== state.entries) {
      entries = state.entries;
      picker.append(...groupedEmoteOptions(entries, t));
    }
    const sequence = picker.options[picker.options.length - 1]?.value === "sequence";
    if (selection === "sequence" && !sequence) picker.append(new Option(t("Emote sequence"), "sequence"));
    else if (selection !== "sequence" && sequence) picker.remove(picker.options.length - 1);
    picker.value = selection ?? "";
    danceRow.classList.toggle("is-muted", active);
    emoteRow.classList.toggle("is-muted", !active);
    loopButton.disabled = !loopSupported;
    loopButton.setAttribute("aria-checked", loopSupported && loopEnabled);
    loopButton.querySelector(".label").textContent = t(
      selection && selection !== "sequence" && !loopSupported ? "Emote unsupported" : "Loop action"
    );
    gap.value = state.gap;
    gap.disabled = gapDisabled;
    showGap();
    preview.sync();
  };
}

export async function createEmotes({ root, loadClip, stored, store, busy, activeSlot, mixerFor, charaFor = () => null, onResume, onChange, t, restore = true, openGallery = () => {}, loadHeldProp = null }) {
  const picker = root.querySelector("#pick-emote");
  const danceRow = root.querySelector("#pick-dance").closest(".field");
  const status = root.querySelector("#emote-status");
  const gap = root.querySelector("#emote-gap");
  const gapOutput = root.querySelector('output[for="emote-gap"]');
  const sequence = root.querySelector("#emote-sequence");
  const loopButton = root.querySelector("#emote-loop");
  const prevButton = root.querySelector("#emote-prev");
  const nextButton = root.querySelector("#emote-next");
  const randomButton = root.querySelector("#emote-rand");
  const enable = sequence.querySelector('[role="switch"]:not(#emote-loop)');
  const list = sequence.querySelector("ol");
  const add = sequence.querySelector("[data-add]");
  const template = sequence.querySelector("template");
  let entries;
  try {
    const response = await fetch("./emotes.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`emotes.json: ${response.status}`);
    entries = await response.json();
  } catch (error) {
    console.warn("Emotes didn't load", error);
    status.textContent = t("Couldn’t load emotes.");
    return null;
  }

  const catalog = new Map(entries.map(entry => [entry.id, entry]));
  // An emote with `charas` (Victory Pose, tools/extract_victory.py) plays each uma's own clips: her
  // entry's files, durations and loops, falling back per size to the emote's own (another emote's).
  const resolve = (id, chara) => {
    const entry = catalog.get(id);
    return entry?.charas?.[chara] ? { ...entry, ...entry.charas[chara] } : entry;
  };
  const catalogFor = chara => ({ has: id => catalog.has(id), get: id => resolve(id, chara) });
  const clips = new Map();
  const poses = new WeakMap();
  const slots = new Map();
  function slot(idx) {
    if (!slots.has(idx)) slots.set(idx, {
      selection: null, plan: null, elapsed: 0, gap: DEFAULT_GAP, status: "",
      loopEnabled: false, sequenceEnabled: false, steps: [], request: 0,
    });
    return slots.get(idx);
  }

  const lead = slot(0);
  if (restore) {
    let saved;
    try { saved = JSON.parse(stored(SEQUENCE_KEY)); } catch {}
    lead.steps = readEmoteSteps(saved?.steps, catalog);
    lead.sequenceEnabled = saved?.enabled === true && lead.steps.length > 0;
    lead.loopEnabled = stored(LOOP_KEY) === "1";
    lead.gap = boundEmoteGap(stored(GAP_KEY));
  }
  const syncFields = createEmoteFields({ picker, danceRow, loopButton, gap, output: gapOutput, t, openGallery: button => openGallery(activeSlot(), button) });
  let renderedSlot;

  function loopSupported(selection) {
    const entry = catalog.get(selection);
    return !!entry && !entry.idle && !!(entry.loop || entry.tallLoop);
  }

  const isActive = idx => !!slots.get(idx)?.plan;
  function getState(idx) {
    const { selection, plan, gap, loopEnabled, sequenceEnabled, steps } = slot(idx);
    const supported = loopSupported(selection);
    return {
      selection, active: !!plan, gap, loopEnabled, loopSupported: supported, sequenceEnabled, steps, entries,
      gapDisabled: selection === "sequence" || catalog.get(selection)?.idle === true || (supported && loopEnabled),
    };
  }

  function syncPanel() {
    const idx = activeSlot(), state = slot(idx);
    syncFields(getState(idx));
    status.textContent = state.status;
    enable.setAttribute("aria-checked", state.sequenceEnabled);
    if (renderedSlot !== state) renderSteps(idx, state);
    onChange();
  }

  function choose(idx, id) {
    if (busy()) return syncPanel();
    if (!id) return stopSlot(idx);
    if (!catalog.has(id)) return syncPanel();
    disableSequence(idx, slot(idx));
    return play(idx, id);
  }

  function step(idx, by) {
    const list = emoteGroups(entries).flatMap(([, group]) => group); // the dropdown's order
    const index = list.findIndex(entry => entry.id === slot(idx).selection);
    const next = index < 0 ? (by > 0 ? 0 : list.length - 1) : (index + by + list.length) % list.length;
    return choose(idx, list[next].id);
  }

  function random(idx) {
    return choose(idx, randomEmote(entries, slot(idx).selection));
  }

  function setLoop(idx, on) {
    const state = slot(idx);
    if (busy() || !loopSupported(state.selection)) return syncPanel();
    state.loopEnabled = on;
    if (idx === 0) store(LOOP_KEY, on ? "1" : "0");
    return play(idx, state.selection);
  }

  function setGap(idx, seconds) {
    if (busy()) return syncPanel();
    const state = slot(idx);
    state.gap = boundEmoteGap(seconds);
    if (idx === 0) store(GAP_KEY, String(state.gap));
    if (state.selection && !getState(idx).gapDisabled) return play(idx, state.selection);
    syncPanel();
  }

  function saveSequence(idx, state) {
    if (idx === 0) store(SEQUENCE_KEY, JSON.stringify({ enabled: state.sequenceEnabled, steps: state.steps }));
  }

  function disableSequence(idx, state) {
    if (!state.sequenceEnabled) return;
    state.sequenceEnabled = false;
    saveSequence(idx, state);
  }

  function load(file) {
    if (!clips.has(file)) {
      clips.set(file, loadClip(file).catch(error => {
        clips.delete(file);
        throw error;
      }));
    }
    return clips.get(file);
  }

  async function play(idx, next) {
    const state = slot(idx), token = ++state.request;
    state.selection = next;
    state.status = t("Loading emotes…");
    syncPanel();
    const rows = next === "sequence" ? state.steps : [{ emote: next, gap: state.gap }];
    const chara = charaFor(idx), own = catalogFor(chara);
    state.planChara = chara;
    state.perChara = rows.some(row => catalog.get(row.emote)?.charas);
    const loopEntry = state.loopEnabled && loopSupported(next) ? own.get(next) : null;
    try {
      const prepared = await Promise.all([false, true].map(async tall => {
        const loop = loopEntry?.[tall ? "tallLoop" : "loop"];
        if (loop) {
          const clip = await load(tall ? loopEntry.tallFile : loopEntry.file);
          return {
            id: next, loop, clips: new Map([[next, clip]]),
            blendClip: needsEmoteLoopBlend(clip, loop) ? clip.clone() : null,
          };
        }
        const timeline = emoteTimeline(rows, own, tall);
        const ids = new Set(timeline.phases.map(phase => phase.id));
        const actions = await Promise.all([...ids].map(async id => {
          const { file, tallFile } = own.get(id);
          return [id, await load(tall ? tallFile : file)];
        }));
        return { timeline, clips: new Map(actions) };
      }));
      if (token !== state.request) return;
      state.plan = prepared;
      state.elapsed = 0;
      state.status = "";
      syncPanel();
    } catch (error) {
      if (token !== state.request) return;
      console.warn("An emote didn't load", error);
      resetSlot(idx, state);
      state.status = t("Couldn’t load emotes.");
      syncPanel();
    }
  }

  // A prop the emote puts in her hand (Marche Lorraine's puppet in her Victory Pose: the entry's
  // tallProp/prop, tools/extract_victory.py): its GLB hangs on her attach bone and plays its own clip
  // at the emote's time. One per uma (keyed by her mixer), dropped when the pose ends or changes.
  // loadHeldProp(url) resolves { root, mixer } (a fresh copy each time: it's skinned).
  const held = new Map();
  const disposeProp = root => root.traverse(o => {
    o.geometry?.dispose();
    for (const m of [o.material ?? []].flat()) { m.map?.dispose(); m.dispose(); }
  });
  function dropProp(mixer) {
    const h = held.get(mixer);
    if (!h) return;
    held.delete(mixer);
    if (h.root) { h.root.removeFromParent(); disposeProp(h.root); }
  }
  // Where the prop is at this time: on the bone of its last attach key (keys: [seconds, bone, or
  // null while hidden], as her timeline has them: shown late, moved from hand to head...).
  const propBone = (spec, time) => spec.keys ? (spec.keys.findLast(([at]) => at <= time + 1e-4) ?? spec.keys[0])[1] : spec.bone;
  // At a loop seam the prop crossfades from where the last cycle ended, as her body does.
  function poseProp(h) {
    const name = propBone(h.spec, h.time);
    const bone = name && (h.bones[name] ??= h.model.getObjectByName(name));
    h.root.visible = !!bone;
    if (!bone) return;
    if (h.root.parent !== bone) bone.add(h.root);
    h.action.time = Math.min(h.time, h.clip.duration);
    h.action.setEffectiveWeight(1 - (h.from?.weight ?? 0));
    h.fromAction.time = Math.min(h.from?.time ?? 0, h.clip.duration);
    h.fromAction.setEffectiveWeight(h.from?.weight ?? 0);
    h.mixer.update(0);
  }
  function holdProp(mixer, model, spec, time, from = null) {
    let h = held.get(mixer);
    // Between repeats (her idle in the gap) the prop just hides: it's back on the next one.
    if (!spec && h?.model === model) { if (h.root) h.root.visible = false; return; }
    if (h && (h.spec !== spec || h.model !== model)) { dropProp(mixer); h = null; }
    if (!spec || !loadHeldProp) return;
    if (!h) {
      held.set(mixer, h = { spec, model });
      Promise.all([loadHeldProp(spec.model), load(spec.anim)]).then(([{ root, mixer: propMixer }, clip]) => {
        if (held.get(mixer) !== h) return disposeProp(root);
        Object.assign(h, { root, bones: {}, mixer: propMixer, clip, action: propMixer.clipAction(clip).play(),
                           fromAction: propMixer.clipAction(clip.clone()).play() });
        h.action.paused = h.fromAction.paused = true;
        poseProp(h);
      }).catch(error => console.warn("An emote prop didn't load", error));
    }
    h.time = time;
    h.from = from;
    if (h.action) poseProp(h);
  }

  function clearPose(mixer) {
    dropProp(mixer);
    const actions = poses.get(mixer);
    if (!actions) return;
    for (const [clip, action] of actions) {
      action.stop();
      mixer.uncacheAction(clip);
    }
    poses.delete(mixer);
  }

  function restoreDance(idx) {
    const mixer = mixerFor(idx);
    if (!poses.has(mixer)) return;
    clearPose(mixer);
    mixer.update(0);
  }

  // A film that shows her dance instead (the share embed) mutes the live emote for its frames;
  // the next poseSlot brings it back (weights and prop), so nothing reloads.
  function mutePose(idx) {
    const mixer = mixerFor(idx);
    for (const action of poses.get(mixer)?.values() ?? []) action.setEffectiveWeight(0);
    const h = held.get(mixer);
    if (h?.root) h.root.visible = false;
  }

  function clearPoses() {
    for (const idx of slots.keys()) restoreDance(idx);
  }

  function resetSlot(idx, state) {
    const wasPlaying = !!state.plan;
    state.request++;
    state.selection = state.plan = null;
    state.elapsed = 0;
    state.status = "";
    disableSequence(idx, state);
    restoreDance(idx);
    if (wasPlaying) onResume(idx);
  }

  function stopSlot(idx) {
    const state = slots.get(idx);
    if (!state) return;
    resetSlot(idx, state);
    syncPanel();
  }

  function stopAll() {
    for (const [idx, state] of slots) resetSlot(idx, state);
    syncPanel();
  }

  function prune(count) {
    for (const [idx, state] of slots) {
      if (idx < count) continue;
      state.request++;
      clearPose(mixerFor(idx));
      slots.delete(idx);
    }
  }

  function updateSequence(idx, state) {
    if (!state.steps.length) state.sequenceEnabled = false;
    saveSequence(idx, state);
    if (state.sequenceEnabled) return play(idx, "sequence");
    if (state.selection === "sequence") return stopSlot(idx);
    syncPanel();
  }

  function renderSteps(idx, state) {
    renderedSlot = state;
    const { steps } = state;
    list.replaceChildren(...steps.map((step, index) => {
      const row = template.content.firstElementChild.cloneNode(true);
      const select = row.querySelector("select");
      const input = row.querySelector("input");
      select.append(...groupedEmoteOptions(entries, t));
      select.value = step.emote;
      const syncGap = () => {
        input.disabled = catalog.get(step.emote).idle;
        input.value = input.disabled ? "" : step.gap;
      };
      syncGap();
      select.onchange = () => {
        if (busy()) { select.value = step.emote; return; }
        step.emote = select.value;
        syncGap();
        updateSequence(idx, state);
      };
      input.onchange = () => {
        if (busy()) { syncGap(); return; }
        input.value = step.gap = boundEmoteGap(input.value);
        updateSequence(idx, state);
      };
      for (const button of row.querySelectorAll("[data-move]")) {
        const next = index + Number(button.dataset.move);
        button.disabled = next < 0 || next >= steps.length;
        button.onclick = () => {
          if (busy()) return;
          steps.splice(index, 1);
          steps.splice(next, 0, step);
          renderSteps(idx, state);
          updateSequence(idx, state);
          const moved = list.children[next];
          (moved.querySelector(`[data-move="${button.dataset.move}"]:enabled`) ?? moved.querySelector("select")).focus();
        };
      }
      row.querySelector("[data-remove]").onclick = () => {
        if (busy()) return;
        steps.splice(index, 1);
        renderSteps(idx, state);
        updateSequence(idx, state);
        (list.children[Math.min(index, steps.length - 1)]?.querySelector("[data-remove]") ?? add).focus();
      };
      return row;
    }));
    enable.disabled = !steps.length;
    add.disabled = steps.length >= MAX_STEPS;
  }

  function poseSlot(idx, mixer, model, dance, outgoing, timeOverride) {
    const state = slots.get(idx);
    if (!state?.plan || !mixer || !model) return false;
    // Her uma changed under a per-uma emote: load the new one's clips (this one carries on meanwhile).
    if (state.perChara && charaFor(idx) !== state.planChara && state.selection) play(idx, state.selection);
    const size = Number(!!model.userData.isTall);
    const { id, loop, timeline, clips, blendClip } = state.plan[size];
    const time = Math.max(0, timeOverride ?? state.elapsed);
    const frame = loop ? emoteLoopFrame(id, loop, time, !!blendClip) : emoteFrame(timeline, time);
    if (!poses.has(mixer)) poses.set(mixer, new Map());
    const actions = poses.get(mixer);
    const currentClip = clips.get(frame.id);
    const fromClip = frame.from && (blendClip ?? clips.get(frame.from.id));
    for (const [clip, action] of actions) {
      if (clip === currentClip || clip === fromClip) continue;
      if (clip === blendClip) {
        action.setEffectiveWeight(0);
        continue;
      }
      action.stop();
      mixer.uncacheAction(clip);
      actions.delete(clip);
    }
    function sample(clip, time, weight) {
      if (!actions.has(clip)) {
        const action = mixer.clipAction(clip).play();
        action.paused = true;
        actions.set(clip, action);
      }
      const action = actions.get(clip);
      action.time = Math.min(time, clip.duration);
      action.setEffectiveWeight(weight);
    }
    if (fromClip) sample(fromClip, frame.from.time, frame.from.weight);
    sample(currentClip, frame.time, 1 - (frame.from?.weight ?? 0));
    const propOf = id => catalogFor(state.planChara).get(id)?.[size ? "tallProp" : "prop"];
    const spec = propOf(frame.id);
    if (spec && frame.from && propOf(frame.from.id) === spec) holdProp(mixer, model, spec, frame.time, frame.from);
    else {
      const shown = frame.from?.weight > 0.5 ? frame.from : frame;
      holdProp(mixer, model, propOf(shown.id), shown.time);
    }

    // Sample the emote while holding the mixer clock, including any in-progress dance fade.
    const wasEnabled = dance?.enabled, outgoingEnabled = outgoing?.enabled;
    if (dance) dance.enabled = false;
    if (outgoing) outgoing.enabled = false;
    try { mixer.update(0); }
    finally {
      if (dance) dance.enabled = wasEnabled;
      if (outgoing) outgoing.enabled = outgoingEnabled;
    }
    // Snap discrete face-cell locators to the dominant clip during crossfades so
    // linear blending never sweeps through unrelated expression cells in the atlas.
    if (fromClip) {
      const useFrom = frame.from.weight > 0.5;
      const faceClip = useFrom ? fromClip : currentClip;
      const faceTime = Math.min(useFrom ? frame.from.time : frame.time, faceClip.duration);
      // A clip with no face keys (the standing idle between emotes) shows the neutral cell (0) rather
      // than the other clip's cell scaled down by the fade.
      const own = new Map(faceTracksFor(faceClip).map(track => [track.name, track]));
      for (const { name } of faceTracksFor(useFrom ? currentClip : fromClip)) if (!own.has(name)) own.set(name, null);
      for (const [name, track] of own) {
        const locator = model.getObjectByName(name);
        if (!locator) continue;
        if (!track) locator.position.x = 0;
        else if (track.x) locator.position.x = track.interpolant.evaluate(faceTime)[0];
        else locator.position.fromArray(track.interpolant.evaluate(faceTime));
      }
    }
    return true;
  }

  picker.onchange = () => choose(activeSlot(), picker.value);
  prevButton.onclick = () => step(activeSlot(), -1);
  nextButton.onclick = () => step(activeSlot(), 1);
  randomButton.onclick = () => random(activeSlot());
  picker.disabled = prevButton.disabled = nextButton.disabled = randomButton.disabled = false;
  loopButton.onclick = () => {
    const idx = activeSlot();
    return setLoop(idx, !slot(idx).loopEnabled);
  };
  danceRow.addEventListener("click", () => {
    if (!busy()) stopSlot(activeSlot());
  }, { capture: true });
  sequence.hidden = false;
  gap.onchange = () => setGap(activeSlot(), gap.value);
  enable.onclick = () => {
    const idx = activeSlot(), state = slot(idx);
    if (busy() || !state.steps.length) return;
    state.sequenceEnabled = !state.sequenceEnabled;
    return updateSequence(idx, state);
  };
  add.onclick = () => {
    const idx = activeSlot(), state = slot(idx), { steps } = state;
    if (busy() || steps.length >= MAX_STEPS) return;
    const last = steps.at(-1)?.emote;
    const next = entries.find(entry => !entry.idle && entry.id !== last);
    steps.push({ emote: next.id, gap: DEFAULT_GAP });
    renderSteps(idx, state);
    updateSequence(idx, state);
    list.lastElementChild.querySelector("select").focus();
  };
  function exportSlots(count) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const s = slots.get(i);
      if (!s?.selection) continue;
      if (s.selection === "sequence") {
        if (s.steps.length) out.push([i, "sequence", s.steps.map(st => [st.emote, st.gap])]);
      } else if (catalog.has(s.selection)) {
        out.push([i, s.selection, s.gap, s.loopEnabled ? 1 : 0]);
      }
    }
    return out;
  }

  function importSlots(rows, { persist = false } = {}) {
    stopAll();
    if (!Array.isArray(rows) || !rows.length) return Promise.resolve();
    const pending = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const [i, sel] = row;
      if (!Number.isInteger(i) || i < 0) continue;
      const state = slot(i);
      if (sel === "sequence" && Array.isArray(row[2])) {
        const nextSteps = readEmoteSteps(
          row[2].map(r => Array.isArray(r) ? { emote: r[0], gap: r[1] } : null),
          catalog,
        );
        if (!nextSteps.length) continue;
        state.steps = nextSteps;
        state.sequenceEnabled = true;
        if (persist && i === 0) saveSequence(0, state);
        pending.push(play(i, "sequence"));
      } else if (typeof sel === "string" && catalog.has(sel)) {
        state.sequenceEnabled = false;
        state.gap = boundEmoteGap(row[2]);
        state.loopEnabled = !!row[3];
        if (persist && i === 0) {
          store(GAP_KEY, String(state.gap));
          store(LOOP_KEY, state.loopEnabled ? "1" : "0");
          saveSequence(0, state);
        }
        pending.push(play(i, sel));
      }
    }
    renderedSlot = null;
    syncPanel();
    return Promise.all(pending);
  }

  syncPanel();
  if (restore && lead.sequenceEnabled) play(0, "sequence");
  return {
    isActive, getState, choose, step, random, setLoop, setGap, stopSlot, stopAll, prune, poseSlot, syncPanel, clearPose, clearPoses, mutePose, exportSlots, importSlots,
    advance(dt) {
      for (const state of slots.values()) if (state.plan) state.elapsed += dt;
    },
  };
}
