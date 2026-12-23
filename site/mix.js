// Dance mix (Free and Daily modes; its readout and globalThis.danceMix only on test hosts): plays a song and keeps chaining dances to match each
// section's tempo and energy, preloading a bar ahead and crossfading centred on the downbeat.
// Uses from the page via `app`: allowed, TEST_HOST, animUrl, applyBeatSync, beatMatch, beatTable,
// beatsSongs, busy, crossfadeToDance, curDance, curSong, danceAction, danceLock, danceName,
// danceSync, slotDancePool, slotTall, loadUmac, manifest, mixer, newSong, playingGrid, playingSong,
// resumeAudio, uma.
import * as THREE from "three";
import { sequenceTimeline } from "./dance-sequence.js?v=bdce4764";

const MIX_REACH = 1.4; // widened stretch multiplier in mix mode (tall cap still enforced by beatsync)
const RECENT_KEEP = 4; // avoid repeating the last N dances in addition to the current one
const PRELOAD_BEATS = 4; // start fetching the next dance clip 1 bar ahead of the switch
const MIN_EARLY_BEATS = 8; // earliest beat count to switch on a drop or big energy shift (2 bars)
const PHRASE_BEATS = 16; // normal hold: switch on the first 16-beat phrase start after this many beats
const MAX_BEATS = 32; // hard ceiling so a dance never drags on (8 bars)
const ENERGY_SHIFT = 0.2; // mean 8-beat energy change that triggers an early switch on a half-phrase
const LATE_BEATS = 0.5; // a fade that can't start within half a beat of its time waits for the next bar
// Songs with no beat grid (unsure BPM): dances still change, every 16 "beats" of a 120 BPM clock (8 s).
const PLAIN_GRID = { source: "loop", n: 16, period: 0.5, offset: 0, down: 0, energy: null, drops: [], bpm: 120 };
const HISTORY_MAX = 100;

const mod = (a, n) => ((a % n) + n) % n;
const stageMixes = new WeakMap();

export function automaticMixFor(duet) {
  const mix = stageMixes.get(duet);
  return mix?.automatic ? mix : null;
}

// Mean energy over `len` beats starting at absolute beat `startK` (0.6 if the song has no energy map).
function meanEnergy(grid, startK, len = 16) {
  const e = grid?.energy;
  if (!e || !e.length) return 0.6;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += e[mod(startK + i, grid.n)];
  return sum / len;
}

export function createDanceMix(app) {
  let on = false;
  let plannedSong = null, plannedGrid = null; // playingSong (and its grid) this schedule was built for
  let danceStartBeat = 0; // absolute beat where the current dance began
  let curSectionEnergy = 0.6;
  let plan = null; // { beat, why, step? }
  let sequence = [];
  let timedCues = null, timedStep = null;
  const missedCues = new Set();
  let filmTimeline = null, lastFilmCues = null, liveCapture = null;
  let preload = null; // the next clips and the slots' sizes when they were picked
  let preloadToken = 0, songPickToken = 0;
  let lastBeats = null;
  let switches = 0;
  const recent = []; // last RECENT_KEEP dances played (excluding curDance)
  const history = [];

  const isBar = (grid, b) => mod(mod(b, grid.n) - (grid.down ?? 0), 4) === 0;
  const isPhrase = (grid, b) => mod(mod(b, grid.n) - (grid.down ?? 0), 16) === 0;
  const isHalfPhrase = (grid, b) => mod(mod(b, grid.n) - (grid.down ?? 0), 8) === 0;

  function nextBarAfter(grid, minBeat) {
    for (let b = minBeat; b <= minBeat + 8; b++) if (isBar(grid, b)) return b;
    return minBeat;
  }

  function sequencePlan(grid, beat, step) {
    return { beat: nextBarAfter(grid, beat), why: "sequence", step };
  }

  function afterBars(grid, beat, bars) {
    for (let i = 0; i < bars; i++) beat = nextBarAfter(grid, beat + 1);
    return beat;
  }

  function clearPreload() {
    preloadToken++;
    preload = null;
  }

  function resetSchedule() {
    clearPreload();
    plan = null;
    plannedSong = null;
    lastBeats = null;
    timedCues = timedStep = null;
    missedCues.clear();
    filmTimeline = null;
    liveCapture = null;
  }

  function pushRecent(dance, dances = recent) {
    if (!dance) return;
    const idx = dances.indexOf(dance);
    if (idx >= 0) dances.splice(idx, 1);
    dances.push(dance);
    if (dances.length > RECENT_KEEP) dances.shift();
  }

  // Finds the next switch beat & reason from `nowK`, given the current dance started at `startK`.
  function planNextSwitch(grid, nowK, startK, curEnergy, immediate) {
    if (immediate) {
      // Song just changed: switch at the next bar line at least 1 bar out so the clip can preload.
      return { beat: nextBarAfter(grid, nowK + PRELOAD_BEATS), why: "song" };
    }
    const drops = grid.drops?.length ? new Set(grid.drops) : null;
    const hasStructure = grid.source !== "loop" && (!!grid.energy || !!drops);
    if (!hasStructure) {
      return { beat: nextBarAfter(grid, Math.max(nowK + 1, startK + PHRASE_BEATS)), why: "phrase" };
    }
    const isDrop = b => !!drops && drops.has(mod(b, grid.n));
    const minEarly = Math.max(nowK + 1, startK + MIN_EARLY_BEATS);
    const maxB = Math.max(nowK + 1, startK + MAX_BEATS);
    for (let b = minEarly; b <= maxB; b++) {
      const played = b - startK;
      if (isDrop(b)) return { beat: b, why: "drop" };
      if (isPhrase(grid, b) && played >= PHRASE_BEATS) return { beat: b, why: "phrase" };
      if (isHalfPhrase(grid, b) && grid.energy && Math.abs(meanEnergy(grid, b, 8) - curEnergy) >= ENERGY_SHIFT)
        return { beat: b, why: "energy" };
    }
    // Hard ceiling at 64 beats: land on the latest bar line <= maxB still ahead, else maxB.
    for (let b = maxB; b >= Math.max(nowK + 1, maxB - 3); b--) if (isBar(grid, b)) return { beat: b, why: "max" };
    return { beat: maxB, why: "max" };
  }

  // Picks the next dance for the section starting at `targetPlan.beat`.
  function chooseNextDance(grid, targetPlan, {
    slot = 0, cur = app.curDance, exclude = null, dances = recent, song = app.playingSong,
  } = {}) {
    const all = app.slotDancePool(slot);
    if (!all.length) return null;
    const recentSet = new Set(dances);
    let pool = all.filter(d => d !== cur && !recentSet.has(d) && !exclude?.has(d));
    if (!pool.length) pool = all.filter(d => d !== cur && !exclude?.has(d));
    if (!pool.length) pool = all.filter(d => d !== cur && !dances.slice(-2).includes(d));
    if (!pool.length) pool = all.filter(d => d !== cur);
    if (!pool.length) pool = all;

    const sectionEnergy = meanEnergy(grid, targetPlan.beat, 16);
    // Drops nudge selection toward high-energy dances even if the 16-beat mean is moderate.
    const targetEnergy = targetPlan.why === "drop" ? Math.min(1, sectionEnergy + 0.18) : sectionEnergy;
    const table = app.beatTable;
    const songInfo = app.customTempoFor?.(song) ?? (song ? table?.songs?.[song] : null);
    if (!table || !songInfo?.bpm || songInfo.bpmDoubt) {
      return { dance: pool[Math.floor(Math.random() * pool.length)], rate: 1, synced: false, sectionEnergy, targetEnergy };
    }

    const synced = [], unsynced = [];
    for (const d of pool) {
      const m = app.beatMatch(table, d, song);
      if (!m.d?.bpm || !m.nearest) continue; // skip dances missing from score-table.json
      const beatDist = Math.abs(Math.log2(m.nearest));
      const danceEnergy = app.danceSync?.[d]?.energy ?? 0.5;
      const effEnergy = danceEnergy * Math.sqrt(m.why === "synced" ? m.rate : 1);
      const energyDist = Math.abs(effEnergy - targetEnergy);
      if (m.why === "synced") {
        synced.push({ dance: d, rate: m.rate, synced: true, cost: beatDist * 0.9 + energyDist * 1.3 + Math.random() * 0.12 });
      } else {
        unsynced.push({ dance: d, rate: 1, synced: false, cost: beatDist + energyDist * 0.15 + Math.random() * 0.05 });
      }
    }
    const list = synced.length ? synced : unsynced;
    if (!list.length) {
      return { dance: pool[Math.floor(Math.random() * pool.length)], rate: 1, synced: false, sectionEnergy, targetEnergy };
    }
    list.sort((a, b) => a.cost - b.cost);
    // One of the best three (weighted 3:2:1), so the same song doesn't always open with the same dance.
    const top = list.slice(0, 3), weights = [3, 2, 1].slice(0, top.length);
    let r = Math.random() * weights.reduce((a, b) => a + b, 0), best = top[0];
    for (let i = 0; i < top.length; i++) if ((r -= weights[i]) < 0) { best = top[i]; break; }
    return { dance: best.dance, rate: best.rate, synced: best.synced, sectionEnergy, targetEnergy };
  }

  const duetExtraCount = () => app.duet?.on ? app.duet.extras?.length ?? 0 : 0;
  const preloadSizes = count => Array.from({ length: count + 1 }, (_, i) => app.slotTall(i)).join(",");
  const mixBlend = (grid, scripted = false) => THREE.MathUtils.clamp(2 * grid.period, scripted ? 0 : 0.5, 1.2);

  function chooseExtraDance(grid, targetPlan, lead, used, unison, options) {
    const pick = unison
      ? (app.unisonDanceAvailable(options.slot, lead.dance) ? lead : null)
      : chooseNextDance(grid, targetPlan, { ...options, exclude: used });
    if (pick) used.add(pick.dance);
    return pick;
  }

  function startPreload(grid, targetPlan) {
    const step = sequence[targetPlan.step];
    const energy = step ? meanEnergy(grid, targetPlan.beat) : null;
    const choice = step ? { dance: step.dance, targetEnergy: energy } : chooseNextDance(grid, targetPlan);
    if (!choice) return;
    const token = ++preloadToken;
    const extraCount = duetExtraCount();
    const unison = !!app.duet?.unison, used = new Set([choice.dance]);
    const extras = extraCount ? app.duet.extras.map((e, i) => {
      if (!e?.uma || e.want) return null;
      const ex = chooseExtraDance(grid, targetPlan, choice, used, unison || !!step, { slot: i + 1, cur: e.dance });
      if (!ex) return null;
      return { ...ex, slot: e, clip: null, failed: false };
    }) : null;
    const entry = { ...choice, sizes: preloadSizes(extraCount), unison, extras, token, clip: null, failed: false };
    preload = entry;
    const clips = new Map();
    const fetchClip = (dance, target, i) => {
      const url = app.animUrl(dance, app.slotTall(i), i);
      if (!clips.has(url)) clips.set(url, app.loadUmac(url));
      clips.get(url).then(c => {
        if (token !== preloadToken || preload !== entry) return;
        target.clip = c;
      }, e => {
        if (token !== preloadToken || preload !== entry) return;
        console.warn("Dance mix preload failed:", dance, e);
        target.failed = true;
      });
    };
    fetchClip(choice.dance, entry, 0);
    extras?.forEach((ex, i) => { if (ex) fetchClip(ex.dance, ex, i + 1); });
  }

  // The encoder samples song time directly and may render frames more than once. Build its
  // cues once, using the live selection rules without advancing the live scheduler or mixers,
  // and return an `attach()` handle so the live stage follows the exact same switches while filming.
  async function recordingTimeline({ grid, start, length, slots, signal, loopDuration = 0 }) {
    signal?.throwIfAborted();
    grid ??= PLAIN_GRID;
    const blend = mixBlend(grid);
    const song = app.playingSong, unison = !!app.duet?.unison;
    const startSongT = app.stageClock?.() ?? null;
    const dances = [], clips = new Map(), events = [];
    const tracks = slots.map(({ uma, slot, dance, clip, lock, rate }) => ({
      uma, slot, cues: [{ at: start, dance, clip, lock, rate, phase: start * rate }],
    }));
    const loadPick = (choice, track) => {
      if (!choice) return null;
      const current = track.cues.at(-1);
      if (choice.dance === current.dance) return current.clip;
      const url = app.animUrl(choice.dance, app.slotTall(track.slot), track.slot);
      if (!clips.has(url)) clips.set(url, app.loadUmac(url).catch(e => {
        console.warn("Dance mix clip couldn't be loaded for Save:", choice.dance, e);
        return null;
      }));
      return clips.get(url);
    };

    const firstBeat = Math.floor((start - grid.offset) / grid.period);
    let next = planNextSwitch(grid, firstBeat, firstBeat, meanEnergy(grid, firstBeat, 8), true);
    let at = grid.offset + next.beat * grid.period - blend / 2;
    while (at < start + length) {
      signal?.throwIfAborted();
      const current = tracks[0].cues.at(-1).dance;
      const lead = chooseNextDance(grid, next, { cur: current, dances, song });
      if (!lead) break;
      const used = new Set([lead.dance]);
      const picks = [lead, ...tracks.slice(1).map(track => chooseExtraDance(grid, next, lead, used, unison, {
        slot: track.slot, cur: track.cues.at(-1).dance, dances, song,
      }))];
      const loaded = await Promise.all(picks.map((pick, i) => loadPick(pick, tracks[i])));
      signal?.throwIfAborted();
      if (loaded[0]) {
        const extras = tracks.slice(1).map((track, idx) => {
          const pick = picks[idx + 1], clip = loaded[idx + 1];
          const slot = app.duet?.extras?.[track.slot - 1];
          return pick && clip && slot ? { ...pick, slot, clip } : null;
        });
        tracks.forEach(({ cues }, i) => {
          if (!loaded[i] || picks[i].dance === cues.at(-1).dance) return;
          cues.push({ at, dance: picks[i].dance, clip: loaded[i], rate: picks[i].rate });
        });
        if (picks[0].dance !== current || extras.some(Boolean)) {
          events.push({
            at, beat: next.beat, why: next.why,
            dance: picks[0].dance, clip: loaded[0], rate: picks[0].rate, targetEnergy: picks[0].targetEnergy,
            extras,
          });
        }
        pushRecent(current, dances);
      }
      const beat = next.beat;
      next = planNextSwitch(grid, beat, beat, meanEnergy(grid, beat, 8), false);
      at = grid.offset + next.beat * grid.period - blend / 2;
    }
    const timeline = {
      song, grid, start, length, blend, loopDuration, events,
      startSongT, lap: 0, lastRawT: null, startContinuousT: null, firedIdx: -1,
    };
    const attach = () => {
      if (!on || app.playingSong !== song || app.sequence?.length) return () => {};
      timeline.lap = 0;
      timeline.lastRawT = null;
      timeline.startContinuousT = null;
      timeline.firedIdx = -1;
      filmTimeline = timeline;
      lastFilmCues = events.map(e => ({ at: +e.at.toFixed(3), beat: e.beat, dance: e.dance, why: e.why }));
      return () => {
        if (filmTimeline !== timeline) return;
        filmTimeline = null;
        clearPreload();
        if (lastBeats !== null) {
          const k = Math.floor(lastBeats);
          plan = planNextSwitch(grid, k, danceStartBeat, curSectionEnergy, false);
        } else {
          plan = null;
        }
      };
    };
    return { length, blend, slots: tracks, attach };
  }

  // Records the live stage's Dance Mix switches during real-time audio capture (YouTube tab/mic)
  // so the saved video replays the exact dances and timestamps seen on stage while recording.
  function beginLiveCapture({ grid, start, slots }) {
    grid ??= PLAIN_GRID;
    const blend = mixBlend(grid);
    const tracks = slots.map(({ uma, slot, dance, clip, lock, rate }) => ({
      uma, slot, cues: [{ at: start, dance, clip, lock, rate, phase: start * rate }],
    }));
    const entry = { song: app.playingSong, grid, start, blend, tracks };
    liveCapture = entry;
    return {
      finish(length) {
        if (liveCapture === entry) liveCapture = null;
        lastFilmCues = tracks[0].cues.slice(1).map(c => ({ at: +c.at.toFixed(3), dance: c.dance, why: c.why ?? "live" }));
        return { length, blend, slots: tracks };
      },
      cancel() {
        if (liveCapture === entry) liveCapture = null;
      },
    };
  }

  function mapFilmTime(ft, songT, continuousT = null) {
    if (songT === null || songT === undefined) return null;
    let unwrapped;
    if (continuousT !== null && continuousT !== undefined) {
      unwrapped = continuousT;
    } else {
      const loopLen = ft.loopDuration > 0 ? ft.loopDuration : 0;
      if (ft.lastRawT !== null && loopLen > 0) {
        const threshold = Math.min(1, loopLen * 0.5);
        if (songT < ft.lastRawT - threshold) ft.lap++;
      }
      ft.lastRawT = songT;
      unwrapped = ft.lap * loopLen + songT;
    }
    if (ft.startContinuousT === null) ft.startContinuousT = unwrapped;
    const elapsed = Math.max(0, unwrapped - ft.startContinuousT);
    const t = Math.min(ft.start + ft.length, ft.start + elapsed);
    return { lap: ft.lap, t };
  }

  function tickFilmTimeline(grid, songT, k, continuousT = null) {
    const ft = filmTimeline;
    if (!ft || ft.song !== app.playingSong || sequence.length) return false;
    const pos = mapFilmTime(ft, songT, continuousT);
    if (!pos) return false;
    const { t } = pos;
    let hit = -1;
    for (let i = ft.firedIdx + 1; i < ft.events.length; i++) {
      if (ft.events[i].at <= t) hit = i;
      else break;
    }
    const upcoming = ft.events.find((e, i) => i > ft.firedIdx && e.at > t) ?? null;
    if (upcoming) {
      plan = { beat: upcoming.beat, why: upcoming.why };
      preload = { dance: upcoming.dance, clip: upcoming.clip };
    } else {
      clearPreload();
    }
    if (hit < 0 || app.busy || app.umaLoading) return true;
    const ev = ft.events[hit];
    const prev = app.curDance;
    const keepLead = ev.dance === prev;
    const extraChanges = ev.extras?.some(ep => ep && ep.slot.dance !== ep.dance);
    if (keepLead && !extraChanges) { ft.firedIdx = hit; return true; }
    if (!app.crossfadeToDance(ev.dance, ev.clip, ft.blend, ev.extras, { keepLead })) return true;
    ft.firedIdx = hit;
    if (!keepLead) pushRecent(prev);
    switches++;
    danceStartBeat = k;
    curSectionEnergy = meanEnergy(grid, ev.beat, 8);
    if (history.length >= HISTORY_MAX) history.shift();
    history.push({
      atSongT: +songT.toFixed(3), atFilmT: +t.toFixed(3), beat: ev.beat, from: prev, to: ev.dance, why: ev.why,
      rate: +(app.danceLock?.rate ?? app.danceAction?.getEffectiveTimeScale() ?? 1).toFixed(3),
      sectionEnergy: +curSectionEnergy.toFixed(2), targetEnergy: +(ev.targetEnergy ?? curSectionEnergy).toFixed(2),
      blend: +ft.blend.toFixed(2),
    });
    return true;
  }

  // Picks a random song for mix mode, preferring songs that have a beat grid when loaded.
  function pickSong(list = app.manifest?.music) {
    if (!list?.length) return undefined;
    const beats = app.beatsSongs, songs = app.beatTable?.songs;
    const good = beats || songs
      ? list.filter(s => s !== app.curSong && (beats?.[s]?.n || (songs?.[s]?.bpm && !songs?.[s]?.bpmDoubt)))
      : list.filter(s => s !== app.curSong);
    const pool = good.length ? good : list;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function setOn(next, { pickSong: shouldPickSong = true, ensureSong = true } = {}) {
    if (!app.allowed || (next && app.canEnable?.() === false)) return false;
    const want = !!next;
    if (want === on) return on;
    on = want;
    app.onToggle?.(on);
    resetSchedule();
    recent.length = 0;
    if (on) {
      app.applyBeatSync();
      if (shouldPickSong) {
        app.resumeAudio?.();
        // Waits for the tempo data (so it can choose a song with a beat grid); dropped if mix is
        // turned off or another song is chosen meanwhile.
        const token = ++songPickToken, asked = app.curSong, generation = app.musicGeneration;
        Promise.resolve(app.tempoReady?.()).then(() => {
          if (on && token === songPickToken && app.curSong === asked && app.musicGeneration === generation && app.manifest?.music?.length) app.newSong(pickSong());
        });
      }
    } else {
      songPickToken++; // a random song still waiting for the tempo data isn't wanted now
      if (ensureSong && !app.curSong) app.newSong(); // ...but ?free&mix's start skipped the usual one, so play one
      app.applyBeatSync(); // drops back to normal reach and clears the mix debug line
    }
    return on;
  }

  function onSongChange() {
    if (!on) return;
    resetSchedule();
  }

  function onManualDance() {
    if (!on) return;
    setOn(false);
  }

  function onPoolChange({ replan = false } = {}) {
    if (!on) return;
    if (replan) resetSchedule();
    else clearPreload(); // never crossfade a mini clip onto a tall model or vice versa
  }

  function tickTimedSequence(grid, songT, k) {
    const time = app.sequenceTime(songT);
    const active = timedCues.findLast(cue => cue.at <= time && !missedCues.has(cue.step));
    const upcoming = timedCues.find(cue => cue.at > time && !missedCues.has(cue.step));
    const target = active && active.step !== timedStep ? active : upcoming;
    if (!active) timedStep = null;
    if (!target || time < target.at - PRELOAD_BEATS * grid.period) return;
    if (plan.step !== target.step || plan.why !== "timestamp") {
      clearPreload();
      plan = { step: target.step, beat: Math.floor((target.at - grid.offset) / grid.period), why: "timestamp" };
    }
    if (!preload) startPreload(grid, plan);
    if (preload?.failed) {
      missedCues.add(target.step);
      clearPreload();
      return;
    }
    if (time < target.at || app.busy || app.umaLoading || !preload?.clip) return;
    const blend = Math.min(0.3, grid.period);
    if (!app.crossfadeToDance(preload.dance, preload.clip, blend, preload.extras, { keepLead: app.curDance === preload.dance })) return;
    timedStep = target.step;
    danceStartBeat = k;
    switches++;
    clearPreload();
  }

  // Called every frame from the render loop right after keepTime when mix is on and playingGrid exists.
  // The audible handoff commits the new song and resets its schedule via onSongChange.
  function tick(songT, continuousT = null) {
    const grid = app.playingGrid ?? (app.playingSong ? PLAIN_GRID : null);
    if (!on || app.paused || !grid || songT === null) return;
    if (!app.uma || !app.mixer || !app.danceAction) return;

    const beats = (songT - grid.offset) / grid.period;
    const k = Math.floor(beats);
    lastBeats = beats;

    // First tick for this playing song: anchor here and plan a bar-line switch to a matched dance.
    // (A grid arriving mid-song, e.g. beats.json loading late, changes what a beat is: plan again.)
    const gridKey = `${grid.period}:${grid.offset}:${grid.down}`;
    if (plannedSong !== app.playingSong || !plan || plannedGrid !== gridKey) {
      plannedSong = app.playingSong;
      plannedGrid = gridKey;
      danceStartBeat = k;
      curSectionEnergy = meanEnergy(grid, k, 8);
      clearPreload();
      sequence = app.sequence ?? [];
      timedCues = sequence.some(step => step.at !== undefined) ? sequenceTimeline(sequence, grid.period).cues : null;
      timedStep = null;
      missedCues.clear();
      plan = sequence.length ? sequencePlan(grid, k + PRELOAD_BEATS, 0)
        : planNextSwitch(grid, k, danceStartBeat, curSectionEnergy, true);
    }

    if (tickFilmTimeline(grid, songT, k, continuousT)) return;
    if (preload && (preload.sizes !== preloadSizes(duetExtraCount()) || preload.unison !== !!app.duet?.unison)) clearPreload();
    if (timedCues) return tickTimedSequence(grid, songT, k);

    // Woke from a backgrounded tab well past the planned beat: re-anchor cleanly instead of bursting.
    if (k > plan.beat + 4 || k < danceStartBeat - 1) {
      clearPreload(); // chosen for a section that has passed
      danceStartBeat = k;
      curSectionEnergy = meanEnergy(grid, k, 8);
      plan = sequence.length ? sequencePlan(grid, k + PRELOAD_BEATS, plan.step)
        : planNextSwitch(grid, k, danceStartBeat, curSectionEnergy, false);
    }

    // Start preloading ~1 bar ahead of the switch point.
    if (!preload && k >= plan.beat - PRELOAD_BEATS) startPreload(grid, plan);

    const blend = mixBlend(grid, sequence.length > 0);
    const switchTime = grid.offset + plan.beat * grid.period;
    if (songT < switchTime - blend / 2) return;

    // Missed its moment (a backgrounded tab, a save, a slow frame): wait for the next bar line
    // rather than starting the fade off the beat.
    if (songT > switchTime - blend / 2 + LATE_BEATS * grid.period) {
      const minBeat = sequence.length ? Math.max(k + 2, plan.beat + 1) : k + 2;
      plan = { ...plan, beat: nextBarAfter(grid, minBeat) };
      return;
    }

    // Pause switching while filming a video or loading another uma/tall swap (the window above
    // moves it on to the next bar line once this one has passed).
    if (app.busy || app.umaLoading) return;

    // Skip an unavailable clip and try the following step at the next bar line.
    if (preload?.failed) {
      clearPreload();
      const beat = nextBarAfter(grid, Math.max(k + 2, plan.beat + 1));
      plan = sequence.length ? sequencePlan(grid, beat, (plan.step + 1) % sequence.length) : { ...plan, beat };
      return;
    }

    // Wait only for the lead clip. Extras still loading can join a later switch.
    if (!preload?.clip) {
      plan = { ...plan, beat: nextBarAfter(grid, Math.max(k + 1, plan.beat + 1)) };
      if (!preload) startPreload(grid, plan);
      return;
    }

    const next = preload;
    const prev = app.curDance;
    const partners = next.extras;
    const keepLead = sequence.length > 0 && next.dance === prev;
    if (!app.crossfadeToDance(next.dance, next.clip, blend, partners, { keepLead })) {
      plan = { ...plan, beat: nextBarAfter(grid, Math.max(k + 1, plan.beat + 1)) };
      return;
    }

    if (liveCapture && liveCapture.song === app.playingSong) {
      const cueAt = Math.max(liveCapture.start, songT);
      const leadTrack = liveCapture.tracks[0];
      if (leadTrack && !keepLead && next.dance !== leadTrack.cues.at(-1).dance) {
        leadTrack.cues.push({
          at: cueAt, dance: next.dance, clip: next.clip, why: plan.why,
          rate: app.danceLock?.rate ?? app.danceAction?.getEffectiveTimeScale() ?? next.rate ?? 1,
        });
      }
      if (app.duet?.on && Array.isArray(partners)) {
        for (const tr of liveCapture.tracks.slice(1)) {
          const ep = partners[tr.slot - 1];
          if (ep?.clip && ep.slot === app.duet.extras[tr.slot - 1] && ep.dance !== tr.cues.at(-1).dance) {
            tr.cues.push({
              at: cueAt, dance: ep.dance, clip: ep.clip, why: plan.why,
              rate: ep.slot.lock?.rate ?? ep.slot.action?.getEffectiveTimeScale() ?? ep.rate ?? 1,
            });
          }
        }
      }
    }

    pushRecent(prev);
    switches++;
    const switchedAt = plan.beat;
    const why = plan.why;
    danceStartBeat = switchedAt;
    curSectionEnergy = meanEnergy(grid, switchedAt, 8);
    if (history.length >= HISTORY_MAX) history.shift();
    history.push({
      atSongT: +songT.toFixed(3), beat: switchedAt, from: prev, to: next.dance, why,
      rate: +(app.danceLock?.rate ?? app.danceAction?.getEffectiveTimeScale() ?? 1).toFixed(3),
      sectionEnergy: +curSectionEnergy.toFixed(2), targetEnergy: +next.targetEnergy.toFixed(2),
      blend: +blend.toFixed(2),
    });
    clearPreload();
    plan = sequence.length ? sequencePlan(grid, afterBars(grid, switchedAt, sequence[plan.step].bars), (plan.step + 1) % sequence.length)
      : planNextSwitch(grid, Math.max(k, switchedAt), danceStartBeat, curSectionEnergy, false);
  }

  function debugLine() {
    if (!on || !app.allowed) return "";
    const cur = app.curDance ? app.danceName(app.curDance) : "–";
    if (!app.playingSong) return `mix: ${cur} · loading song…`;
    const plain = !app.playingGrid ? " · no beat grid, every 8 s" : "";
    const rate = (app.danceAction?.getEffectiveTimeScale() ?? 1).toFixed(2);
    const left = plan && lastBeats !== null ? Math.max(0, Math.ceil(plan.beat - lastBeats)) : "–";
    const why = plan?.why ?? "–";
    const next = preload?.dance ? `${app.danceName(preload.dance)}${preload.clip ? "" : "…"}` : "–";
    return `mix: ${cur} ×${rate} · section energy ${curSectionEnergy.toFixed(2)} · switch in ${left} beats (why: ${why}) · next: ${next}${plain}`;
  }

  const api = {
    get on() { return on; },
    get automatic() { return on && !app.sequence?.length; },
    get reach() { return on ? MIX_REACH : 1; },
    setOn,
    tick,
    onSongChange,
    onManualDance,
    onPoolChange,
    pickSong,
    recordingTimeline,
    beginLiveCapture,
    debugLine,
    now: () => ({
      on,
      song: app.playingSong,
      dance: app.curDance,
      danceName: app.curDance ? app.danceName(app.curDance) : null,
      rate: app.danceAction?.getEffectiveTimeScale() ?? null,
      beats: lastBeats,
      danceStartBeat,
      sectionEnergy: curSectionEnergy,
      plan: plan ? { ...plan } : null,
      nextDance: preload?.dance ?? null,
      nextLoaded: !!preload?.clip,
      switches,
      recent: recent.slice(),
      history: history.slice(),
      filmCues: filmTimeline ? filmTimeline.events.map(e => ({ at: +e.at.toFixed(3), beat: e.beat, dance: e.dance, why: e.why })) : lastFilmCues,
      actions: app.mixer?._actions?.length ?? 0,
    }),
  };

  // Save and the live scheduler receive separate app adapters for the same stage.
  stageMixes.set(app.duet, api);
  if (app.TEST_HOST) globalThis.danceMix = api;
  return api;
}
