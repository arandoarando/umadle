// The concert effects (concert-rig.js) on top of stage.js's original ones: which are on, how strong,
// and, for daily rolls, which the roll's score has earned. The page loads this on every host; the
// Stage FX test panel (installConcertPanel) is only built on test hosts.
import { createConcertRig } from "./concert-rig.js?v=b6cdc389";

// The prototype's main set (its Crowd Wave was dropped 12-15), then the experiments that stayed.
const main = [
  ["lasers", "Laser Show", "レーザーショー"],
  ["audience", "Glowstick Audience", "サイリウムの観客"],
  ["tiles", "LED Dancefloor", "LEDダンスフロア"],
  ["eq", "Equalizer Wall", "イコライザーウォール"],
];
const trials = [
  ["echo", "Dance Afterimages", "ダンスの残像"],
  ["trails", "Light Trails", "光の軌跡"],
  ["shock", "Bass Shockwave", "低音の衝撃波"],
  ["impact", "Anime Impact Frames", "アニメ風の決めカット"],
  ["mirror", "Mirror Sheen", "鏡面フロア"],
];
const effects = [...main, ...trials];
export const CONCERT_KEYS = effects.map(([key]) => key);
const keys = CONCERT_KEYS;

// Glowstick crowd sizes 1-5. 3 is the crowd the prototype shipped with.
export const CROWD_LEVELS = 5, CROWD_DEFAULT = 3;
export const validCrowd = n => Number.isFinite(+n) ? Math.min(CROWD_LEVELS, Math.max(1, Math.round(+n))) : CROWD_DEFAULT;
// How many sweeping spotlights (stage.js): 3 is the original rig.
export const SPOTS_MAX = 6, SPOTS_DEFAULT = 3;
export const validSpots = n => Number.isFinite(+n) ? Math.min(SPOTS_MAX, Math.max(1, Math.round(+n))) : SPOTS_DEFAULT;

// Daily rolls build the show up with the score (out of 1000): the original effects first, all of
// them by 375, then one new thing at a time, starting with the glowsticks, whose crowd grows in
// steps up to the full 5 at 900, and more spotlights (3 up to 6). Mirror Sheen comes with the LED
// dancefloor. [score, effect, { crowd } or { spots }]
export const DAILY_LAYERS = [
  [0, "jukebox"], [100, "floor"], [150, "spots", { spots: 3 }], [215, "outline"], [270, "backdrop"], [325, "punch"], [375, "drops"],
  [425, "audience", { crowd: 1 }], [520, "audience", { crowd: 2 }], [540, "tiles"], [560, "lasers"], [580, "shock"],
  [600, "spots", { spots: 4 }], [640, "audience", { crowd: 3 }], [685, "eq"], [725, "trails"], [765, "audience", { crowd: 4 }],
  [790, "spots", { spots: 5 }], [845, "echo"], [875, "impact"], [890, "spots", { spots: 6 }], [900, "audience", { crowd: 5 }],
];
export function dailyLayers(score) {
  const on = {};
  let crowd = 1, spots = SPOTS_DEFAULT;
  for (const [at, key, extra] of DAILY_LAYERS) {
    on[key] ??= false;
    if (score >= at) {
      on[key] = true;
      crowd = extra?.crowd ?? crowd;
      spots = extra?.spots ?? spots;
    }
  }
  on.mirror = on.tiles;
  return { on, crowd, spots };
}

const channels = {
  Intro: new Set(["mirror", "audience", "spots"]),
  Verse: new Set(["tiles", "spots", "jukebox", "trails", "audience", "floor"]),
  Build: new Set(["lasers", "eq", "tiles", "outline", "audience", "echo", "jukebox"]),
  Blackout: new Set(["outline"]),
  Drop: new Set(["impact", "lasers", "shock", "tiles", "drops", "punch", "audience", "outline"]),
  Chorus: new Set(["lasers", "eq", "audience", "trails", "tiles", "jukebox", "punch"]),
  Breakdown: new Set(["mirror", "eq", "backdrop", "trails", "audience"]),
  Finale: new Set([...keys, "drops", "outline", "spots", "punch", "jukebox"]),
};
const clamp = x => Math.max(0, Math.min(1, x));

// A cue sheet inferred from the loop, not vocal section labels. Keep the 1/2 beat
// blackout tied to a known drop. A tempo-only loop gets a repeatable 16-bar show.
export function cueAt(b, grid, out = null) {
  const n = grid?.n || 64, pos = b.kl + b.frac;
  const drops = grid?.drops?.length ? grid.drops : n >= 16 ? [4 * Math.floor(n / 8)] : [];
  let until = Infinity, since = b.dropAge / b.period;
  for (let i = 0; i < drops.length; i++) {
    const d = drops[i];
    const delta = (pos - d + n) % n;
    if (b.k >= d || grid?.source === "custom") since = Math.min(since, delta);
    until = Math.min(until, n - delta);
  }
  const start = Math.floor(pos / 4) * 4;
  const energy = grid?.energy;
  let mean = 0;
  for (let i = 0; i < 4; i++) mean += (energy?.[(start + i) % n] ?? 0.6) * 0.25;
  const section = since < 2 ? "Drop" : until <= 0.5 ? "Blackout" :
    until <= Math.min(8, n / 4) ? "Build" :
    b.k < 0 || pos < Math.min(4, n / 8) ? "Intro" : pos >= n - Math.min(8, n / 6) ? "Finale" :
    since < 10 || mean > 0.78 ? "Chorus" : mean < 0.38 || (!energy && since < 16) ? "Breakdown" : "Verse";
  const progress = section === "Build" ? clamp(1 - until / 8) : 0;
  const audience = section === "Build" ? clamp((until - 0.5) * 2) : section === "Drop" ? clamp(since * 3) : 1;
  if (out) {
    out.section = section; out.progress = progress; out.audience = audience;
    return out;
  }
  return { section, progress, audience };
}

// The show the stage poses each frame. stage.settings.on / .level / .crowdLevel say what's on and
// how strong (the page fills them from the free-mode mix or the daily roll). `debug` holds the
// test panel's dynamic cues and test beat; elsewhere it stays empty. `mirrorQuality(video)`: 0-3.
export function createConcertShow({ stage, base, debug = {}, models, heldProps, propGroup, getGrid, mirrorQuality = () => 2 }) {
  const s = stage.settings, levels = {};
  const entryKeys = [...effects, ...base].map(([k]) => k);
  const demo = { n: 64, down: 0, period: 0.5, offset: 0, drops: [24, 56], source: "test", bpm: 120,
    energy: Array.from({ length: 64 }, (_, i) => i < 4 || i >= 36 && i < 44 ? 0.25 : i % 4 ? 0.62 : 1) };
  // Export batches interleave with live draws. Never mix their framebuffers or pose histories.
  const rigs = [];
  let rig, cue = null, sqrtIntensity = 1;
  const liveCue = { section: undefined, progress: 0, audience: 1, beat: null };
  const videoCue = { section: undefined, progress: 0, audience: 1, beat: null };
  const visibleModels = [];
  const amount = key => s.on[key] ? levels[key] * sqrtIntensity : 0;
  const active = () => {
    for (let i = 0; i < keys.length; i++) if (s.on[keys[i]]) return true;
    return false;
  };
  const show = {
    levels, active, demo,
    get cue() { return cue; },
    preview: () => debug.testBeat ? { grid: demo, time: performance.now() / 1000 - debug.testBeat } : null,
    pose(b, cam, intensity, video) {
      const isActive = active();
      const dynamic = debug.dynamic && !s.reduced && b && isActive;
      const grid = b && (b.grid ?? (debug.testBeat && !video ? demo : getGrid()));
      let current = null;
      if (b) {
        current = video ? videoCue : liveCue;
        if (dynamic) cueAt(b, grid, current);
        else { current.section = undefined; current.progress = 0; current.audience = 1; }
        current.beat = b;
      }
      if (!video) cue = current;
      const allowedSet = dynamic ? channels[current.section] : null;
      const lvl = s.level;
      for (let i = 0; i < entryKeys.length; i++) {
        const k = entryKeys[i];
        const allowed = !allowedSet || k === "shock" || allowedSet.has(k);
        levels[k] = allowed ? (lvl?.[k] ?? 1) : 0;
      }
      if (rig) rig.group.visible = false;
      rig = rigs[Number(video)];
      if (!b || (s.hideMoving ?? s.reduced) || !isActive) { rig?.hide(); return; }
      if (!rig) rig = rigs[Number(video)] = createConcertRig(stage.group, heldProps, propGroup);
      sqrtIntensity = Math.sqrt(intensity);
      const rawModels = models();
      visibleModels.length = 0;
      for (let i = 0; i < rawModels.length; i++) {
        if (rawModels[i]?.visible) visibleModels.push(rawModels[i]);
      }
      // Live audio timestamps can repeat or move back slightly. Age motion samples
      // on a monotonic clock, keeping the export deterministic at its frame time.
      rig.pose(b, cam, s, visibleModels, amount, dynamic ? current : null, grid,
        video ? b.t : performance.now() / 1000, !!video);
    },
    prepare(renderer, cam) {
      if (rig) {
        const isVideo = rig === rigs[1];
        rig.prepare(renderer, cam, mirrorQuality(isVideo), isVideo);
      }
    },
    finish() {
      if (rig) rig.finish();
    },
  };
  s.show = show;
  return show;
}

// The test hosts' Stage FX panel rows for the concert effects: Dynamic Concert Mode, the 120 BPM test
// beat, presets, Solo and a strength slider per effect. They edit `mix` (the free-mode mix: on, level)
// and call `changed()` after each edit.
export function installConcertPanel({ show, stage, debug, base, mix, changed, row, button, master, enable, lang, resetDrop }) {
  const ja = lang === "ja", tr = (en, jp) => ja ? jp : en;
  const s = stage.settings, boxes = new Map(), sliders = new Map();
  const entries = [...effects, ...base];
  // Discard retired test switches and the panel's old copy of the strengths.
  delete debug.levels;
  const rack = document.createElement("div");
  rack.className = "concert-rack";
  const [autoRow, auto] = row(tr("Dynamic Concert Mode", "ダイナミックライブ"), !!debug.dynamic, checked => {
    debug.dynamic = checked;
    if (checked) {
      power();
      if (!keys.some(k => mix.on[k])) select(true, null, main);
    }
  });
  autoRow.style.fontWeight = "700";
  const power = () => { master.checked = debug.enabled = true; enable(); };
  const select = (on, solo, subset = null) => {
    for (const [k] of entries) mix.on[k] = solo ? k === solo : on && (!subset || subset.some(([id]) => id === k));
    if (solo || !on) auto.checked = debug.dynamic = false;
    if (on || solo) power();
    changed();
  };
  const hint = document.createElement("div");
  hint.style.cssText = "font-size:11px;opacity:.85;margin:3px 0 6px";
  hint.textContent = tr("These rows edit the free-mode mix. Daily rolls layer effects by score (override below).",
    "ここではフリーモードの演出を編集します。デイリーはスコアで演出が増えます（下で変更可）。");
  const status = document.createElement("div");
  status.style.cssText = "font-weight:600;padding:3px 0";
  const [testRow] = row(tr("Test beat · 120 BPM", "テスト用ビート・120 BPM"), false, on => {
    resetDrop();
    debug.testBeat = on ? performance.now() / 1000 : 0;
    if (on) power();
  });
  debug.testBeat = 0;
  const presets = document.createElement("div");
  presets.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;margin:5px 0";
  presets.append(button(tr("Main set", "メインセット"), () => {
    auto.checked = debug.dynamic = false;
    select(true, null, main);
  }), button(tr("Run concert", "ライブ開始"), () => {
    auto.checked = debug.dynamic = true;
    select(true, null, main);
  }), button(tr("Original FX", "元の演出"), () => {
    select(true, null, base);
  }));
  for (const [k, name, jp] of entries) {
    if (k === trials[0][0]) {
      const title = document.createElement("strong");
      title.textContent = tr("Experiments", "試作エフェクト");
      rack.append(title);
    }
    if (k === base[0][0]) {
      const h = document.createElement("strong");
      h.textContent = tr("Original effects", "元のエフェクト");
      rack.append(h);
    }
    const label = ja && jp ? jp : name;
    const line = document.createElement("div");
    line.dataset.fx = k;
    line.style.cssText = "display:grid;grid-template-columns:minmax(0,1fr) 66px auto;align-items:center;gap:5px;min-height:27px";
    const [l, box] = row(label, !!mix.on[k], v => { mix.on[k] = v; if (v) power(); changed(); });
    boxes.set(k, box);
    const slider = Object.assign(document.createElement("input"), { type: "range", min: 0, max: 150, step: 5 });
    slider.style.cssText = "width:100%;min-width:0;margin:0";
    slider.setAttribute("aria-label", label + tr(" intensity", "の強さ"));
    slider.oninput = () => { mix.level[k] = +slider.value / 100; slider.title = slider.value + "%"; changed(); };
    slider.ondblclick = () => { slider.value = 100; slider.oninput(); };
    sliders.set(k, slider);
    const solo = button(tr("Solo", "単独"), () => select(true, k));
    solo.setAttribute("aria-label", solo.textContent + " " + label);
    line.append(l, slider, solo);
    rack.append(line);
  }
  // Daily layers: preview another score's show without rolling for it.
  const layerRow = document.createElement("label");
  layerRow.style.cssText = "display:grid;grid-template-columns:auto minmax(0,1fr) 34px;align-items:center;gap:6px;margin-top:4px";
  const layerBox = Object.assign(document.createElement("input"), { type: "checkbox", checked: Number.isFinite(debug.layerScore) });
  const layerRange = Object.assign(document.createElement("input"), { type: "range", min: 0, max: 1000, step: 5,
    value: Number.isFinite(debug.layerScore) ? debug.layerScore : 500 });
  const layerValue = document.createElement("span");
  const showLayer = () => {
    debug.layerScore = layerBox.checked ? +layerRange.value : null;
    layerValue.textContent = layerRange.value;
    changed();
  };
  layerBox.onchange = layerRange.oninput = showLayer;
  layerValue.textContent = layerRange.value;
  layerRow.append(layerBox, tr("Daily score", "デイリースコア"), layerValue, layerRange);
  layerRange.style.gridColumn = "1 / -1";
  const sync = () => {
    for (const [k, box] of boxes) box.checked = !!mix.on[k];
    for (const [k, slider] of sliders) {
      slider.value = Math.round((mix.level[k] ?? 1) * 100);
      slider.title = slider.value + "%";
    }
  };
  sync();
  return {
    controls: [autoRow, testRow, presets, status, hint, rack, layerRow], sync,
    select(on) {
      auto.checked = debug.dynamic = false;
      select(on);
    },
    update() {
      const cue = show.cue;
      status.textContent = !s.enabled ? tr("Stage FX off", "演出オフ") : s.reduced ? tr("Reduced motion · concert FX paused", "視差効果を減らす・ライブ演出停止中") :
        !cue ? tr("Play music or enable Test beat", "曲を再生するかテスト用ビートをオン") :
        (cue.section ?? tr("Manual", "手動")) + " · " + (debug.testBeat ? "120 BPM" : tr("Song", "楽曲")) +
        " · " + (cue.beat.inBar + 1) + "/4";
    },
  };
}
