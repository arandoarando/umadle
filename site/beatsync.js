// Moved out of index.html's main module (createBeatSync): the "Beat sync" sections and those after
// it up to "Stage effects". The page's own state comes in through `app`, whose getters (and
// setters, for its lets) read and write the page's variables, so app.uma is always the uma on stage now.
// Uses from the page: beatTable, clip, curDance, curSong, danceAction, danceLock, duet, playingGrid, playingSong, refreshStage
import * as THREE from "three";

export function createBeatSync(app) {
  // --- Beat sync: when the playing song's tempo is within reach (up to 20%
  // slower or 50% faster unless set per dance; 10% at most for tall umas) of the dance's hip bounce (or half, double, a quarter or 4x it), she dances that much faster or
  // slower so the bounce keeps time with the song. Further off, she dances at her own speed, as off
  // the beat as the score's Tempo match says. Only the speed: scores don't change (the score's tempo
  // match already fades out about 11% apart, so a bigger stretch looks in time but scores as a poor
  // match), and where the beats fall isn't known, so she can still be part of a beat early or late.
  // The tempos come from score-table.json; songs whose detected BPM is unsure (bpmDoubt) don't sync. ---
  // Chosen by eye on the test site, per dance where site/speed.html set it (dance-sync.json's slower
  // and faster). Full-size umas (free mode's Tall) look rushed or sluggish sooner, so they stretch
  // at most 10% either way.
  const reach = dance => {
    const s = app.danceSync?.[dance], mult = app.mixReach ?? 1;
    const slower = Math.min(0.65, (s?.slower ?? 0.20) * mult), faster = (s?.faster ?? 0.50) * mult;
    return app.tall ? { slower: Math.min(slower, 0.10), faster: Math.min(faster, 0.10) } : { slower, faster };
  };
  const BEAT_MULTIPLES = [1, 0.5, 2, 0.25, 4]; // song beats per bounce (3:2 bounces never look on the beat)
  const danceIndexes = new WeakMap();
  const beatReach = (r, dance) => { const R = reach(dance); return r >= 1 - R.slower && r <= 1 + R.faster; };
  // The whole-beat fit within reach (closest to 1x if widened mix reach spans an octave),
  // else the nearest: { rate, nearest, k, d, s, why }.
  function beatMatch(table, dance, song, info = app.customTempoFor?.(song)) {
    if (!table) return { rate: 1, why: "tempos not loaded yet" };
    let dances = danceIndexes.get(table.dances);
    if (!dances) {
      dances = new Map(table.dances.map(row => [row.name, row]));
      danceIndexes.set(table.dances, dances);
    }
    const d = dances.get(dance), s = info ?? (song ? table.songs[song] : null);
    if (!d?.bpm) return { rate: 1, why: "dance not in the score table", s };
    if (!s?.bpm) return { rate: 1, why: song ? "song tempo unknown" : "no song playing", d };
    if (s.bpmDoubt) return { rate: 1, why: "song BPM unsure (bpmDoubt)", d, s };
    const fits = BEAT_MULTIPLES.map(k => [k, s.bpm * k / d.bpm]);
    const closer = (a, b) => Math.abs(Math.log2(b[1])) < Math.abs(Math.log2(a[1])) ? b : a;
    // Outside mix mode, the first fit in BEAT_MULTIPLES order as before (some per-dance reaches
    // already span an octave, and this keeps their normal-play speed unchanged).
    // 32 bounces in the Passinho loop need about 1.25× at the song's 113 BPM.
    // Allow this pairing through the Tall cap so it uses the same phase lock as Mini.
    const passinho = dance === "fn_passinho_do_jamal_loop" && song === "Prod.Nifour - Ela ké Leitada.mp3";
    const inReach = fits.filter(([k, r]) => beatReach(r, dance) || passinho && k === 1 && r >= 1 && r <= 1.3);
    const reached = !inReach.length ? null : (app.mixReach ?? 1) > 1 ? inReach.reduce(closer) : inReach[0];
    const [k, nearest] = reached ?? fits.reduce(closer);
    return { rate: reached ? nearest : 1, nearest, k, d, s, why: reached ? "synced" : "too far to sync" };
  }
  const beatRate = (table, dance, song) => beatMatch(table, dance, song).rate;

  // --- Phrase & Beat lock: a synced dance is locked not just to individual beats, but to the
  // song's musical bars and drops. Each dance's detected "Beat 1 / big move" bounce comes from
  // dance-sync.json (tools/dance_sync.mjs, which analyses full-body kinetic energy & pose novelty
  // across every .umac loop), snapped to the hip-bounce low so feet still hit every beat cleanly.
  // That big move is lined up directly with the song's strongest drop (or loudest bar "1") from
  // beats.json. When a dance or song starts, `applyBeatSync({ snap: true })` starts the clip on
  // the exact phrase frame from frame 1 (no 1-2 s catch-up drift), and `keepTime` holds the full
  // clip phase tight against Web Audio clock jitter.
  //
  // Future Option 3 note: to fine-tune individual dances by hand later, create
  // tools/dance-sync-overrides.json ({ "<dance_name>": <bounce_index> }) and re-run
  // `node tools/dance_sync.mjs`. ---
  const bounces = new WeakMap(); // clip → { low, period } (s into the clip), or null
  let BOUNCE_LAND = "low"; // which part of the bounce goes on the beat ("high" to compare, on the test site)
  function bounceOf(clip, bpm) {
    const key = `${BOUNCE_LAND}:${bpm}`, known = bounces.get(clip);
    if (known?.key === key) return known.b;
    const n = Math.max(1, Math.round(bpm * clip.duration / 60)), period = clip.duration / n;
    const track = clip.tracks.find(t => t.name === "Hip.position");
    let b = null;
    if (track && track.times.length > 2) {
      // y ≈ A·cos(w·t − φ) at the bounce's own frequency: highest at φ/w, lowest half a bounce on.
      const w = 2 * Math.PI / period, last = track.times.length - 1;
      let c = 0, s = 0;
      for (let i = 0; i < last; i++) { // the last frame repeats the first
        const y = track.values[i * 3 + 1], t = track.times[i];
        c += y * Math.cos(w * t);
        s += y * Math.sin(w * t);
      }
      if (Math.hypot(c, s) > 1e-6) {
        const high = Math.atan2(s, c) / w;
        b = { low: mod1(high + (BOUNCE_LAND === "low" ? period / 2 : 0), period), period, n };
      }
    }
    bounces.set(clip, { key, b });
    return b;
  }
  const mod1 = (a, n) => ((a % n) + n) % n;

  // Picks the song's musical phrase anchor beat: the strongest detected drop (already on a bar "1"),
  // else the loudest bar "1" in the loop, else the first bar's "1" (grid.down).
  function songAnchorBeat(grid) {
    const n = grid.n, e = grid.energy;
    if (grid.drops?.length) {
      if (!e || e.length < n) return { beat: grid.drops[0], kind: "drop" };
      let best = grid.drops[0], bestJump = -Infinity;
      for (const x of grid.drops) {
        let after = 0, before = 0;
        const span = Math.min(16, Math.max(4, Math.floor(n / 4)));
        for (let i = 0; i < span; i++) {
          after += e[mod1(x + i, n)];
          before += e[mod1(x - 1 - i, n)];
        }
        const jump = (after - before) / span + after / span * 0.35;
        if (jump > bestJump) { bestJump = jump; best = x; }
      }
      return { beat: best, kind: "drop" };
    }
    if (e && e.length >= 4) {
      const bars = [];
      for (let b = grid.down ?? 0; b < n; b += 4) bars.push(b);
      if (bars.length) {
        const avg = b => (e[b] + e[mod1(b + 1, n)] + e[mod1(b + 2, n)] + e[mod1(b + 3, n)]) / 4;
        const vals = bars.map(avg);
        let best = bars[0], bestScore = -Infinity;
        for (let i = 0; i < bars.length; i++) {
          const prev = vals[(i - 1 + bars.length) % bars.length];
          const score = vals[i] + (vals[i] - prev) * 0.5;
          if (score > bestScore) { bestScore = score; best = bars[i]; }
        }
        return { beat: best, kind: "peak bar" };
      }
    }
    return { beat: grid.down ?? 0, kind: "bar 1" };
  }

  // For a synced dance on the playing song's grid: exact speed (from the grid, which can't drift)
  // and exact clip start time at song t = 0 so the dance's big move (`hitTime`) lands on the song's
  // drop / peak bar (`anchor`). `low` holds `hitTime` so GIFs also open cleanly on Beat 1.
  function beatLock(dance, clip, grid = app.playingGrid) {
    const m = beatMatch(app.beatTable, dance, app.playingSong);
    if (m.why !== "synced" || !grid || !clip) return null;
    const b = bounceOf(clip, m.d.bpm);
    if (!b) return null;
    const info = app.danceSync?.[dance];
    const hit = info && !handPicked && info.auto !== undefined ? info.auto : info?.hit; // the test site can compare
    const hitBounce = Number.isFinite(hit) ? mod1(hit, b.n) : 0;
    const hitTime = mod1(b.low + hitBounce * b.period, clip.duration);
    const rate = b.period * m.k / grid.period; // a bounce every 1/k beats
    const anchorInfo = songAnchorBeat(grid);
    const anchor = grid.offset + anchorInfo.beat * grid.period;
    const start = mod1(hitTime - anchor * rate, clip.duration);
    return { rate, start, low: hitTime, bounce: b.period, dur: clip.duration, k: m.k,
             hitBounce, n: b.n, anchorBeat: anchorInfo.beat, anchorKind: anchorInfo.kind };
  }

  // Snaps `action` directly to its exact synced phrase position for `songT` (used on reveal, song
  // change, or dance swap so she is locked in from frame 1 without a 1-2 s catch-up).
  function snapToLock(action, mixer, lock, songT) {
    if (!action || !lock || songT === null) return;
    action.time = mod1(lock.start + lock.rate * songT, lock.dur);
    action.setEffectiveTimeScale(lock.rate);
    mixer?.update(0);
    lock.off = 0;
  }

  // Holds `action` locked to the full clip phrase at song time `songT` (every frame, before the
  // mixer moves on). Tiny clock drift steers smoothly; large jumps (e.g. waking a backgrounded tab)
  // snap back cleanly instead of running fast-forward for seconds.
  const rateRamps = new WeakMap();
  const rates = new WeakMap(); // target rate, without live phase steering or an in-progress ease

  function setRate(action, rate, smooth) {
    if (!Number.isFinite(rate) || rate <= 0) rate = 1;
    const current = action.getEffectiveTimeScale();
    const from = Number.isFinite(current) && current > 0 ? current : 1;
    if (smooth && rates.get(action) !== rate) {
      rateRamps.set(action, { from, to: rate, elapsed: 0 });
    } else if (!smooth) {
      rateRamps.delete(action);
      action.setEffectiveTimeScale(rate);
    }
    rates.set(action, rate);
  }

  function keepTime(action, lock, songT, dt = 0) {
    if (!action) return;
    const ramp = rateRamps.get(action);
    if (ramp) {
      ramp.elapsed += dt;
      const u = Math.min(1, ramp.elapsed / 0.35);
      action.setEffectiveTimeScale(THREE.MathUtils.lerp(ramp.from, ramp.to, u * u * (3 - 2 * u)));
      if (u === 1) rateRamps.delete(action);
      if (!lock || songT === null) return;
    }
    if (!lock) return;
    if (songT === null) return void action.setEffectiveTimeScale(lock.rate);
    const D = lock.dur, P = lock.bounce;
    const target = mod1(lock.start + lock.rate * songT, D);
    if (!Number.isFinite(action.time)) action.time = target;
    const off = mod1(target - action.time + D / 2, D) - D / 2;
    if (!Number.isFinite(off)) {
      action.time = target;
      lock.off = 0;
      lock.acquire = null;
      action.setEffectiveTimeScale(lock.rate);
      return;
    }
    lock.off = off;
    if (lock.acquire) {
      const a = lock.acquire;
      // Hold the first pose, then ease the shortest phase error down over subsequent frames.
      // A longer correction for large offsets limits how much the dance speeds up or slows down.
      if (a.offset === undefined) {
        a.offset = off;
        a.elapsed = 0;
        a.duration = Math.max(0.75, Math.abs(off) / (lock.rate * 0.45));
        action.setEffectiveTimeScale(lock.rate);
        return;
      }
      if (dt <= 1e-6) return;
      a.elapsed = Number.isFinite(a.elapsed) ? a.elapsed : 0;
      const u = Math.min(1, a.elapsed / a.duration);
      a.elapsed += dt;
      const v = Math.min(1, a.elapsed / a.duration);
      const ease = x => x * x * (3 - 2 * x);
      action.time = mod1(target - a.offset * (1 - ease(u)), D);
      const nextRate = lock.rate + a.offset * (ease(v) - ease(u)) / dt;
      action.setEffectiveTimeScale(Number.isFinite(nextRate) && nextRate > 0 ? nextRate : lock.rate);
      if (v >= 1) lock.acquire = null;
      return;
    }
    if (Math.abs(off) > Math.max(P * 2.2, 1.2)) {
      action.time = target;
      lock.off = 0;
      action.setEffectiveTimeScale(lock.rate);
      return;
    }
    action.setEffectiveTimeScale(lock.rate * (1 + THREE.MathUtils.clamp(1.5 * off / P, -0.25, 0.25)));
  }

  // The song's Last.fm page (score-table.json's fm: the track tools/score.py matched it to), under
  // the umas in the who's-dancing card. Left out until the table's in, and for songs it has no page for.
  const songLink = Object.assign(document.createElement("a"), { id: "song-link", target: "_blank", rel: "noopener", hidden: true,
    innerHTML: '<span>Song on Last.fm</span><svg viewBox="0 0 24 24" fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 5h5v5m0-5-8 8m6 1v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4"/></svg>' });
  const lastFmUrl = ([artist, title]) => {
    const part = s => encodeURIComponent(s).replace(/%20/g, "+");
    return `https://www.last.fm/music/${part(artist)}/_/${part(title)}`;
  };
  function updateSongLink() {
    const fm = app.curSong && app.beatTable?.songs[app.curSong]?.fm;
    songLink.hidden = !fm;
    if (fm) {
      songLink.href = lastFmUrl(fm);
      songLink.title = `${fm[0]} – ${fm[1]} on Last.fm`;
    } else {
      songLink.removeAttribute("href");
    }
  }
  function syncAction(action, mixer, dance, clip, oldLock, speed, { snap, smooth, songT }) {
    if (!action) return null;
    const manual = speed?.sync === false;
    const lock = manual ? null : beatLock(dance, clip);
    const rate = manual ? app.manualRate(speed, dance) : lock?.rate ?? beatRate(app.beatTable, dance, app.playingSong);
    if (!lock) {
      setRate(action, rate, smooth || (rateRamps.has(action) && rates.get(action) === rate));
      return null;
    }
    rateRamps.delete(action);
    rates.set(action, rate);
    if (snap) snapToLock(action, mixer, lock, songT);
    else if (smooth) lock.acquire = { elapsed: 0 };
    else if (oldLock?.acquire && oldLock.rate === lock.rate && oldLock.start === lock.start) lock.acquire = oldLock.acquire;
    else action.setEffectiveTimeScale(rate);
    return lock;
  }

  function syncExtraBeat(e, { snap = false, smooth = false, songT = app.stageClock?.() ?? null } = {}) {
    const speed = app.duet.on && app.duet.unison ? app.leadSpeed : e.speed;
    if (speed?.sync === false && e.fade) e.fade.oldLock = null;
    e.lock = syncAction(e.action, e.mixer, e.dance, e.clip, e.lock, speed, { snap, smooth, songT });
  }

  function applyBeatSync({ snap = false, snapExtras = snap, autoSnap = true, smooth = false } = {}) {
    app.refreshStage();
    const songT = app.stageClock?.() ?? null;
    const autoBase = autoSnap && (!app.uma?.visible || (app.popAt !== null && app.uma.scale.x < 0.05) || (songT !== null && songT < 0.4));
    const snapExtra = (e, i) => !app.isEmoting(i + 1) &&
      (autoBase || snapExtras === true || (snapExtras instanceof Set && snapExtras.has(e)));
    const lead = app.leadSpeed;
    if (lead?.sync === false) app.clearLeadFadeLock?.();
    app.danceLock = syncAction(app.danceAction, app.mixer, app.curDance, app.clip, app.danceLock, lead,
      { snap: !app.isEmoting(0) && (snap || autoBase), smooth: smooth === true || smooth === 0, songT });
    app.duet.extras.forEach((e, i) => syncExtraBeat(e, { snap: snapExtra(e, i), smooth: smooth === true || smooth === i + 1, songT }));
    showBeatDebug();
    document.dispatchEvent(new Event("uma:download")); // a GIF's size follows the dance's loop
  }
  // Debugging aids live only on the test site (arando.uk) and local runs, never on umadle.me: the
  // beatSync console helper, the dance speed readout along the top, and ?fx's effect buttons.
  const TEST_HOST = /^(arando\.uk|localhost|127\.0\.0\.1)$/.test(location.hostname);
  // For checking from the console: beatSync.rate(dance, song), beatSync.now().
  if (TEST_HOST) globalThis.beatSync = { rate: (dance, song) => beatRate(app.beatTable, dance, song),
                                         now: () => ({ dance: app.curDance, song: app.playingSong, rate: app.danceAction?.getEffectiveTimeScale(), time: app.danceAction?.time, lock: app.danceLock }),
                                         // beatSync.land("high") puts the top of her bounce on the beat instead, to compare by eye
                                         land: part => { BOUNCE_LAND = part === "high" ? "high" : "low"; applyBeatSync({ snap: true }); return BOUNCE_LAND; } };

  // Test site only: switches the big moves picked by hand (site/hits.html) off and on, to compare
  // with what tools/dance_sync.mjs found by itself. Remembered per browser.
  let handPicked = !TEST_HOST || localStorage.getItem("uma-auto-hits") !== "1";
  if (TEST_HOST) {
    const toggle = Object.assign(document.createElement("button"), { id: "hits-toggle", type: "button" });
    toggle.style.cssText = "position: fixed; top: 54px; right: 12px; z-index: 1000; padding: 4px 10px; border: 0; border-radius: 8px;" +
      "background: rgba(0,0,0,.72); color: #fff; font: 12px/1.45 ui-monospace, Consolas, monospace; cursor: pointer;";
    const label = () => { toggle.textContent = `big moves: ${handPicked ? "hand-picked" : "automatic"}`; };
    toggle.onclick = () => {
      handPicked = !handPicked;
      localStorage.setItem("uma-auto-hits", handPicked ? "0" : "1");
      label();
      applyBeatSync({ snap: true });
    };
    label();
    document.body.append(toggle);
  }

  // The dance's speed along the top.
  const beatDebug = TEST_HOST ? Object.assign(document.createElement("div"), { id: "beat-debug", ariaHidden: "true" }) : null;
  if (beatDebug) {
    beatDebug.style.cssText = "position: fixed; top: 54px; left: 50%; transform: translateX(-50%); z-index: 1000; pointer-events: none;" +
      "max-width: calc(100vw - 32px); padding: 4px 10px; border-radius: 8px; background: rgba(0,0,0,.72); color: #fff;" +
      "font: 12px/1.45 ui-monospace, Consolas, monospace; white-space: pre-wrap; text-align: center;";
    document.body.append(beatDebug);
    setInterval(() => (app.danceLock || app.mixDebug?.()) && showBeatDebug(), 250); // how far off the beat lock is, as it settles
  }
  const BEATS_PER_BOUNCE = { 1: "1 beat per bounce", 0.5: "2 beats per bounce", 2: "2 bounces per beat",
                             0.25: "4 beats per bounce", 4: "4 bounces per beat" };
  function showBeatDebug() {
    if (!beatDebug) return;
    const m = beatMatch(app.beatTable, app.curDance, app.playingSong), live = app.danceAction?.getEffectiveTimeScale() ?? 1;
    const pct = r => `${r >= 1 ? "+" : "−"}${(Math.abs(r - 1) * 100).toFixed(1)}%`;
    const head = `speed ×${live.toFixed(3)}${live !== 1 ? ` (${pct(live)})` : ""} · ${m.why}`;
    const bpms = m.d && m.s ? `dance ${m.d.bpm.toFixed(1)}${m.rate !== 1 ? ` → ${(m.d.bpm * m.rate).toFixed(1)}` : ""} BPM · song ${m.s.bpm} BPM` +
                              (m.k ? ` · ${BEATS_PER_BOUNCE[m.k]}` : "") +
                              (m.rate === 1 && m.nearest ? ` · needs ${pct(m.nearest)}, limit −${Math.round(reach(app.curDance).slower * 100)}%/+${Math.round(reach(app.curDance).faster * 100)}%` : "")
               : "";
    const l = app.danceLock;
    const lock = l ? `\nphrase-locked (dance hit ${l.hitBounce}/${l.n}${handPicked ? "" : " auto"} → song ${l.anchorKind} @ beat ${l.anchorBeat}) · ${l.off === undefined ? "settling" : `${Math.round(l.off * 1000)} ms off`}` : "";
    const mixLine = app.mixDebug?.();
    beatDebug.textContent = (bpms ? `${head}\n${bpms}` : head) + lock + (mixLine ? `\n${mixLine}` : "");
  }


  return { TEST_HOST, applyBeatSync, beatLock, beatMatch, beatRate, keepTime, mod1, reach, targetRate: action => rates.get(action), songLink, syncExtraBeat, updateSongLink };
}
