// Free mode's ready-made presets (Customise > Presets): whole scenes with their settings, the same for everyone. They
// can't be changed or removed. Each is a scene like a saved one (index.html buildSceneSnapshot / applyScenePreset),
// written as what differs from a plain stage. Their pictures are thumbs/presets/<id>.webp.
import { CONCERT_KEYS } from "./concert-lab.js?v=f5c1b002";

const pick = list => list[Math.floor(Math.random() * list.length)];
const DJ = { on: false, mode: "auto", beats: 8, smart: true, fx: true };
// umas: [[outfit, dance, { tall, at: [x, z] }]]: at, in metres, or the usual line-up
function scene(umas, { playback = {}, ...rest }) {
  return {
    v: 1,
    group: { v: 1, slots: umas.map(([outfit, , o]) => ({ outfit, tall: o?.tall ?? null })), tall: false, places: umas.flatMap(([, , o], i) => o?.at ? [[i, ...o.at]] : []), transforms: [] },
    dances: umas.map(([, dance]) => dance), speeds: umas.map(() => null), emotes: [], headtracking: [], poses: [], unison: false,
    sequence: { enabled: false, steps: [] }, mix: false, originalDances: false, stage: "@default", wash: "default", sceneLighting: true,
    concert: false, disco: false, festive: false, fx: true, fxMix: null, hideNotes: false, hideJukebox: false, juke: null, props: [], lamp: 5, notes: "#ff6fb5",
    hideEars: false, hideTail: false, earSize: 1, expression: "Auto", faceParts: { eyes: "Auto", mouth: "Auto" }, freeCamera: true, moveCamera: false, motion: "off", cameraPath: [],
    follow: 0, spinSpeed: 12, lensZoom: 1, fov: null, paint: false, random: [false, false, false, false, false],
    ...rest,
    playback: { musicPaused: false, animationPaused: false, autoplay: "off", dj: DJ, shuffleDance: false, shuffleUma: false, autoRandomOn: false, crowdOn: false, crowdVolume: 50, ...playback },
  };
}

// make({ songs, outfits, dances, dark }): what there is to pick from, and whether the page is dark. `both`: its picture has a
// dark one too (<id>-dark.webp).
export const SITE_PRESETS = [
  { id: "dj", both: true, name: "DJ mode", about: "Put on a non-stop mix and unwind.",
    make: ({ songs, outfits, dances, dark }) => scene([[pick(outfits), pick(dances)]], {
      song: pick(songs), mix: true, stage: "@adaptive", wash: "adaptive", concert: dark, disco: true, fxMix: { n: [...CONCERT_KEYS] }, lamp: "rainbow", notes: "rainbow",
      random: [false, false, false, false, true], // no shared outfits
      playback: { autoplay: "random", shuffleUma: true, dj: { on: true, mode: "auto", beats: 16, smart: false, fx: true } },
    }) },
  { id: "cortisol", name: "Low Cortisol", about: "Agnes Tachyon does the Low Cortisol dance.",
    make: () => scene([["1032 Agnes Tachyon - Tach-nology", "fn_low_cortisol_loop"]], { song: "TIA - Ai đưa em về (Cukak Remix).mp3", hideJukebox: true }) },
  { id: "live", name: "Winning Live", about: "Three umas perform Umapyoi Densetsu under the lasers.",
    make: () => scene([["1001 Special Week - Starting Future", "anm_min_stage_cir_type00_03_501_loop", { at: [0, 0.2] }], ["1002 Silence Suzuka - Starting Future", , { at: [-0.95, -0.1] }], ["1003 Tokai Teio - Starting Future", , { at: [0.95, -0.1] }]], {
      song: "Special Week - うまぴょい伝説.mp3", unison: true, stage: "uma-racecourse", concert: true, hideJukebox: true, fxMix: { n: ["lasers", "audience"] }, notes: "rainbow", playback: { crowdOn: true } }) },
  { id: "caramell", name: "Caramelldansen", about: "Five umas dance in sync under rainbow lights.",
    make: () => scene([["1006 Oguri Cap - Starlight Beat", "fn_caramelldansen_loop", { at: [0, 0.35] }], ["1007 Gold Ship - Red Strife", , { at: [-0.9, 0.1] }], ["1052 Haru Urara - Bestest Prize♪", , { at: [0.9, 0.1] }], ["1030 Rice Shower - Dreams of Roses", , { at: [-1.7, -0.3] }], ["1061 King Halo - King of Emeralds", , { at: [1.7, -0.3] }]], {
      song: "Caramella Girls - Caramelldansen.mp3", unison: true, concert: true, disco: true, hideJukebox: true, fxMix: { n: ["tiles"] }, lamp: "rainbow", notes: "rainbow" }) },
  { id: "cafe", name: "Café break", about: "Manhattan Cafe and Agnes Tachyon sway to Nujabes.",
    make: () => scene([["1025 Manhattan Cafe - Creeping Black", "fn_lo_fi_headbang_loop", { at: [0.42, 0] }], ["1032 Agnes Tachyon - Tach-nology", "fn_lo_fi_headbang_loop", { at: [-0.42, 0] }]], {
      song: "Nujabes - Luv(sic) pt3.mp3", stage: "uma-cafe", hideJukebox: true, hideNotes: true, fxMix: { f: ["punch", "drops", "spots", "floor", "outline"] }, motion: "sway", spinSpeed: 5 }) },
  { id: "studio", name: "Photo studio", about: "See an outfit from every angle or take pictures.",
    make: () => scene([["1006 Oguri Cap - Starlight Beat", "fn_lo_fi_headbang_loop", { tall: true }]], {
      song: "Nujabes - Luv.mp3", emotes: [[0, "standing-idle", 0, 1]], stage: "@default", wash: "default", fx: false, hideJukebox: true, hideNotes: true, lensZoom: 0.9, motion: "orbit", spinSpeed: 10 }) },
];

export function setupSitePresets(root, { t, busy, choices, load }) {
  const list = root.querySelector(".site-presets"), status = root.querySelector("[role=status]"), say = text => { status.textContent = text; status.hidden = !text; };
  let working = false;
  list.replaceChildren(...SITE_PRESETS.map(p => {
    const b = Object.assign(document.createElement("button"), { type: "button" }), words = document.createElement("span");
    b.dataset.id = p.id;
    words.append(Object.assign(document.createElement("strong"), { textContent: t(p.name) }), Object.assign(document.createElement("small"), { textContent: t(p.about) }));
    const picture = (name, cls = "") => Object.assign(new Image(), { className: cls, src: `thumbs/presets/${name}.webp?v=2`, alt: "", loading: "lazy", width: 256, height: 144 });
    b.append(...p.both ? [picture(p.id, "light"), picture(`${p.id}-dark`, "dark")] : [picture(p.id)], words);
    b.onclick = async () => {
      if (working || busy()) return;
      working = true; say(""); b.setAttribute("aria-busy", "true");
      try { say(t(await load(p.make(choices())) ?? "")); }
      catch (e) { console.warn("Ready-made preset:", e); say(t("Couldn’t apply that saved entry.")); }
      finally { working = false; b.removeAttribute("aria-busy"); }
    };
    return b;
  }));
}
