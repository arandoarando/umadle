// Slot-reel spin & 58 surprise fakeout variations (+12 Christmas ones in xmas.js, only on their own day) for the daily roll (index.html).
// All visual choreography uses the Web Animations API and Web Audio synthesis — zero extra downloads.
// Fakeouts still play under reduced motion (OS or Settings toggle), with flashes, shakes and rapid
// strobing slot flips replaced by calm alternatives; lamp flashes and reel kicks are also skipped.

import { XMAS_FAKEOUTS, XMAS_NAMES } from "./xmas.js?v=c7bc63e6";
import { runXmasFakeout, sleighBells } from "./xmas-fakeouts.js?v=ebd891e9";

export const FAKEOUTS = [
  "creep", "snapback", "stall", "doubletake", "turbo",
  "marathon", "yoyo", "bounce", "glitch", "showdown",
  "bsod", "scratch", "slot3", "magnet", "gravity",
  "flip3d", "typewriter", "heartbeat", "slingshot", "sneeze",
  "rewind", "buffering", "pinball", "shutter", "tug",
  "claw", "stamp", "matrix", "drunk", "radar",
  "dialup", "earthquake", "spotlight", "zoom", "dice",
  "wrongparty", "pendulum", "shrink", "captcha", "curtain",
  "splitflap", "conveyor", "freeze", "balloon", "photobomb",
  "jigsaw", "liftoff", "magic", "shellgame", "channel",
  "snooze", "lightning", "pixel", "hiccup", "jackbox",
  "xray", "taffy", "poll",
];
// The 12 Christmas ones (xmas.js) are never picked at random: only on their own day of 14-25 Dec,
// as fakeoutOfDay says. ALL_FAKEOUTS is for the collection and the test-host preview buttons.
export const ALL_FAKEOUTS = [...FAKEOUTS, ...XMAS_FAKEOUTS];

export const FAKEOUT_NAMES = {
  creep: "Slow Creep", snapback: "Snapback", stall: "Stall", doubletake: "Double Take", turbo: "Turbo Spin",
  marathon: "Marathon", yoyo: "Yo-Yo", bounce: "Bounce", glitch: "Glitch", showdown: "Showdown",
  bsod: "Blue Screen", scratch: "DJ Scratch", slot3: "Triple Slot", magnet: "Magnet", gravity: "Trapdoor",
  flip3d: "3D Card Flip", typewriter: "Typewriter", heartbeat: "Heartbeat", slingshot: "Slingshot", sneeze: "Achoo!",
  rewind: "VHS Rewind", buffering: "Buffering", pinball: "Pinball", shutter: "Camera Shutter", tug: "Tug of War",
  claw: "Claw Machine", stamp: "Rejected Stamp", matrix: "Matrix Code", drunk: "Wobbly", radar: "Radar Lock",
  dialup: "Dial-Up", earthquake: "Earthquake", spotlight: "Spotlight", zoom: "Dramatic Zoom", dice: "Dice Roll",
  wrongparty: "Wrong Party", pendulum: "Pendulum", shrink: "Shrink Ray", captcha: "Captcha", curtain: "Stage Curtain",
  splitflap: "Departures Board", conveyor: "Conveyor Belt", freeze: "Frozen Solid", balloon: "Balloon Float", photobomb: "Photobomb",
  jigsaw: "Jigsaw Swap", liftoff: "Blast Off", magic: "Magic Hat", shellgame: "Shell Game", channel: "Channel Surf",
  snooze: "Snooze Alarm", lightning: "Lightning Strike", pixel: "Pixelate", hiccup: "Hiccup", jackbox: "Jack-in-the-Box",
  xray: "X-Ray Scan", taffy: "Taffy Pull", poll: "Live Poll",
  ...XMAS_NAMES,
};

export const FAKEOUT_CHANCE = 0.8; // how often a daily roll gets a fakeout at all
const RARE_FAVS = ["doubletake", "turbo", "glitch", "slot3", "heartbeat", "flip3d", "bsod", "rewind", "shutter", "curtain", "spotlight", "radar", "matrix", "stamp", "claw",
                   "freeze", "lightning", "shellgame", "magic", "splitflap", "xray"];

// festive(): whether the festive stage is on (xmas.js), for sleigh bells in the ticks and the landing.
export function createReelSpinner({ reel, ctx, gain, beep, sleep, pick, thumb, CHARAS, NOTE_COLORS, setLamp, notes, uiFx, reducedMotion, festive = () => false }) {
  const stepLamp = i => {
    if (reducedMotion.matches) return;
    setLamp(1 + (((i % 5) + 5) % 5));
    notes.setColor(NOTE_COLORS[((i % NOTE_COLORS.length) + NOTE_COLORS.length) % NOTE_COLORS.length]);
  };

  function makeSlot([id, name], { blur = false, label } = {}) {
    const slot = document.createElement("div");
    slot.className = "slot";
    const img = Object.assign(document.createElement("img"), { alt: "", src: thumb("faces", id) });
    if (blur) img.style.filter = "blur(8px) brightness(.65)";
    img.onerror = () => img.style.display = "none";
    slot.append(img, Object.assign(document.createElement("span"), { textContent: label ?? name }));
    return slot;
  }

  function spinTo(entry, tick, dir = 1) {
    reel.style.setProperty("--tick", `${tick}ms`);
    const rm = !!reducedMotion?.matches;
    const inCls = dir < 0 ? "in-rev" : "in", outCls = dir < 0 ? "out-rev" : "out";
    for (const old of reel.querySelectorAll(".slot")) {
      if (rm) { old.remove(); continue; }
      old.classList.remove("in", "in-rev");
      old.classList.add(outCls);
      setTimeout(() => old.remove(), tick);
    }
    const slot = makeSlot(entry);
    if (rm) slot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Math.min(180, tick), easing: "ease-out" });
    else slot.classList.add(inCls);
    reel.append(slot);
    return slot;
  }

  function kickReel() {
    if (reducedMotion.matches) return;
    reel.classList.remove("tick-kick");
    void reel.offsetWidth;
    reel.classList.add("tick-kick");
  }

  // --- Synthesised tactile SFX for the reel & fakeouts ---
  function reelTick(progress) {
    if (ctx.state !== "running") return;
    const f = 520 + Math.max(0, Math.min(1, progress)) * 460;
    beep(f, 0, 0.045, 0.32, "triangle");
    beep(f * 2.02, 0, 0.018, 0.12, "sine");
    if (festive()) sleighBells({ noiseBurst, beep, ctx }, 0, 0.05, 1);
  }

  function glide(from, to, dur, { type = "triangle", level = 0.3, delay = 0, cutoff } = {}) {
    if (ctx.state !== "running") return;
    const t = ctx.currentTime + delay, osc = ctx.createOscillator(), env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, to), t + dur);
    env.gain.setValueAtTime(level, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.03);
    let node = osc.connect(env);
    if (cutoff) {
      const flt = ctx.createBiquadFilter();
      flt.type = "lowpass";
      flt.frequency.value = cutoff;
      node = env.connect(flt);
    }
    node.connect(gain);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  const snapSound = (from = 340, to = 790, dur = 0.14) => glide(from, to, dur, { level: 0.32 });
  const creakSound = () => { if (ctx.state !== "running") return; beep(360, 0, 0.055, 0.24, "triangle"); beep(280, 0.04, 0.05, 0.16, "sine"); };
  const glitchSound = () => { if (ctx.state !== "running") return; [180, 1420, 310, 1980, 240].forEach((f, i) => beep(f, i * 0.045, 0.04, 0.22, "sawtooth")); };

  function turboWhirr(seconds = 1.05) {
    if (ctx.state !== "running") return;
    const t = ctx.currentTime, osc = ctx.createOscillator(), env = ctx.createGain(), flt = ctx.createBiquadFilter();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.exponentialRampToValueAtTime(1650, t + seconds * 0.85);
    osc.frequency.exponentialRampToValueAtTime(420, t + seconds);
    flt.type = "lowpass";
    flt.frequency.setValueAtTime(900, t);
    flt.frequency.exponentialRampToValueAtTime(2800, t + seconds * 0.85);
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(0.14, t + 0.12);
    env.gain.setValueAtTime(0.14, t + seconds * 0.82);
    env.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(flt).connect(env).connect(gain);
    osc.start(t);
    osc.stop(t + seconds + 0.05);
  }

  function scratchSound() {
    if (ctx.state !== "running") return;
    glide(820, 210, 0.085, { type: "sawtooth", level: 0.22, cutoff: 1800 });
    glide(240, 1180, 0.09, { type: "sawtooth", level: 0.22, delay: 0.095, cutoff: 2100 });
    glide(980, 260, 0.085, { type: "sawtooth", level: 0.2, delay: 0.2, cutoff: 1700 });
    glide(300, 960, 0.08, { type: "sawtooth", level: 0.18, delay: 0.29, cutoff: 2000 });
  }

  function bsodSound() {
    if (ctx.state !== "running") return;
    beep(110, 0, 0.42, 0.2, "sawtooth");
    beep(116.5, 0, 0.42, 0.14, "square");
  }

  function rebootChime() {
    if (ctx.state !== "running") return;
    [[523.25, 0], [659.25, 0.07], [783.99, 0.14], [1046.5, 0.22]].forEach(([f, at]) => beep(f, at, 0.32, 0.28, "sine"));
  }

  function heartbeatSound() {
    if (ctx.state !== "running") return;
    glide(110, 48, 0.11, { type: "sine", level: 0.45 });
    glide(96, 44, 0.14, { type: "sine", level: 0.34, delay: 0.14 });
  }

  function shutterSound() {
    if (ctx.state !== "running") return;
    beep(1800, 0, 0.022, 0.32, "square");
    beep(920, 0.032, 0.028, 0.24, "triangle");
  }

  function keyClick() {
    if (ctx.state !== "running") return;
    beep(1050 + Math.random() * 350, 0, 0.022, 0.18, "triangle");
  }

  function dialupSound() {
    if (ctx.state !== "running") return;
    [[1480, 0, 0.08], [2100, 0.08, 0.09], [980, 0.17, 0.07], [2400, 0.24, 0.11], [1220, 0.35, 0.08], [1860, 0.43, 0.12]]
      .forEach(([f, at, len]) => beep(f, at, len, 0.16, "square"));
  }

  function radarPing(at = 0, freq = 1320) {
    if (ctx.state !== "running") return;
    beep(freq, at, 0.28, 0.24, "sine");
    beep(freq * 2, at, 0.12, 0.08, "sine");
  }

  function rumbleSound(seconds = 0.72) {
    if (ctx.state !== "running") return;
    const t = ctx.currentTime, osc = ctx.createOscillator(), env = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(58, t);
    osc.frequency.linearRampToValueAtTime(76, t + seconds);
    const flt = ctx.createBiquadFilter();
    flt.type = "lowpass";
    flt.frequency.value = 180;
    env.gain.setValueAtTime(0.01, t);
    env.gain.linearRampToValueAtTime(0.32, t + seconds * 0.75);
    env.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(flt).connect(env).connect(gain);
    osc.start(t);
    osc.stop(t + seconds + 0.05);
  }

  function drumroll(seconds = 0.42) {
    if (ctx.state !== "running") return;
    for (let i = 0; i < 10; i++) beep(190 + (i % 2) * 35, i * (seconds / 10), 0.035, 0.18 + i * 0.014, "triangle");
  }

  // --- Helpers for fakeouts 41-60 ---
  // A short burst of filtered white noise (cracks, static, thuds), routed through the page's gain.
  function noiseBurst(dur, { at = 0, level = 0.2, cutoff = 3000, type = "lowpass" } = {}) {
    if (ctx.state !== "running") return;
    const t = ctx.currentTime + at, len = Math.max(1, Math.round(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate), data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(), flt = ctx.createBiquadFilter(), env = ctx.createGain();
    src.buffer = buf;
    flt.type = type;
    flt.frequency.value = cutoff;
    env.gain.value = level;
    src.connect(flt).connect(env).connect(gain);
    src.start(t);
  }
  const clack = () => { noiseBurst(0.022, { level: 0.24, cutoff: 4200, type: "highpass" }); beep(1250 + Math.random() * 300, 0, 0.016, 0.1, "square"); };
  // An overlay on the reel (static markup only; names go in with textContent).
  const overlayEl = (className, html = "") => {
    const el = document.createElement("div");
    el.className = className;
    el.innerHTML = html;
    reel.append(el);
    return el;
  };
  const loadImg = src => new Promise(done => { const im = new Image(); im.onload = im.onerror = () => done(im); im.src = src; });
  // Where a slot's portrait sits, from the reel's left edge (for props that sit on her).
  const faceX = slot => { const img = slot?.querySelector("img"); return img ? img.offsetLeft + img.offsetWidth / 2 : reel.clientWidth / 2; };

  // Split-flap: the top half of `from` folds down over the bottom, showing `to` (a departures board).
  async function flapTo(from, to, ms) {
    if (reducedMotion?.matches) {
      const s = makeSlot(to);
      reel.replaceChildren(s);
      clack();
      await s.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Math.min(200, ms), easing: "ease-out" }).finished;
      return;
    }
    const half = ms / 2, P = "perspective(240px) ";
    const newTop = makeSlot(to), oldBot = makeSlot(from), oldTop = makeSlot(from), newBot = makeSlot(to);
    newTop.classList.add("flap-top");
    oldTop.classList.add("flap-top", "flap-move");
    oldBot.classList.add("flap-bot");
    newBot.classList.add("flap-bot", "flap-move");
    newBot.style.transform = `${P}rotateX(90deg)`;
    reel.replaceChildren(newTop, oldBot, oldTop, newBot);
    clack();
    await oldTop.animate([{ transform: `${P}rotateX(0deg)` }, { transform: `${P}rotateX(-90deg)` }], { duration: half, easing: "ease-in", fill: "forwards" }).finished;
    await newBot.animate([{ transform: `${P}rotateX(90deg)` }, { transform: `${P}rotateX(0deg)` }], { duration: half, easing: "ease-out", fill: "forwards" }).finished;
  }
  // Conveyor belt: slots slide in from the right and out to the left.
  function slideTo(entry, ms) {
    const ease = "cubic-bezier(.3, .6, .4, 1)";
    for (const old of reel.querySelectorAll(".slot:not(.gone)")) {
      old.classList.add("gone");
      old.animate([{ transform: "translateX(0)" }, { transform: "translateX(-100%)" }], { duration: ms, easing: ease, fill: "forwards" });
      setTimeout(() => old.remove(), ms + 20);
    }
    const s = makeSlot(entry);
    reel.append(s);
    s.animate([{ transform: "translateX(100%)" }, { transform: "translateX(0)" }], { duration: ms, easing: ease });
    return s;
  }

  let lastFakeout = null;
  // A Christmas one only with `xmasOdds` (the run-up, 5-13 Dec: xmas.js isRunUp); in the 12 days
  // they come as the day's fakeoutOfDay (xmas.js), passed in as `fakeout`.
  function pickFakeout(tease, xmasOdds = 0) {
    if (Math.random() >= FAKEOUT_CHANCE) return null; // a plain spin the rest of the time
    if (xmasOdds && Math.random() < xmasOdds) return lastFakeout = pick(XMAS_FAKEOUTS, lastFakeout);
    const pool = tease && Math.random() < 0.45 ? RARE_FAVS : FAKEOUTS;
    return lastFakeout = pick(pool, lastFakeout);
  }

  function resetReelFx() {
    reel.classList.remove("entering", "tick-kick", "turbo", "glitching", "bsod", "vhs", "slot3", "matrix", "radar", "dark-reel",
                         "board", "conveyor", "belt-stop", "shell", "tv", "storm", "unmasked", "xm-night");
    reel.getAnimations().forEach(a => a.cancel());
    reel.style.transform = "";
    reel.style.transformOrigin = "";
  }

  // Runs the full slot reel spin onto `winnerEntry`, with optional rare tease & every fakeout.
  // `fakeout` picks one (null for a plain spin); else it's chosen at random, a Christmas one with `xmasOdds`.
  async function runReelSpin(winnerEntry, { tease = "", fakeout, xmasOdds = 0 } = {}) {
    const winnerChara = winnerEntry[0], winnerName = winnerEntry[1];
    const pool = CHARAS.filter(([id]) => id !== winnerChara);
    const chosenFakeout = fakeout === undefined ? pickFakeout(tease, xmasOdds) : fakeout;
    let lastPick = winnerEntry;
    const nextEntry = () => lastPick = pick(pool, lastPick);
    const decoys = Array.from({ length: 16 }, nextEntry);

    // Preload decoys & winner portraits early so no face flashes blank mid-fakeout.
    for (const [id] of [...decoys.slice(0, 12), winnerEntry]) new Image().src = thumb("faces", id);
    const teaseNow = () => { if (tease) reel.classList.add(`tease-${tease}`); };
    const rm = () => !!reducedMotion?.matches;
    // Spins once more onto a decoy and leaves her there, alone, for a fakeout to play with.
    async function landDecoy(entry = decoys[0], ms = 300, hold = 350) {
      const cur = spinTo(entry, ms);
      await sleep(hold);
      for (const el of [...reel.children]) if (el !== cur) el.remove();
      cur.classList.remove("in");
      return cur;
    }

    // --- Full-spin curve overrides (turbo, marathon, slot3) ---
    if (chosenFakeout === "turbo") {
      if (rm()) {
        const calm = [220, 220, 240, 260, 300];
        const seq = calm.map(nextEntry);
        reel.classList.remove("entering");
        turboWhirr(1.05);
        for (let k = 0; k < calm.length; k++) {
          spinTo(seq[k], calm[k]);
          reelTick(0.25 + k * 0.14);
          if (tease && k >= calm.length - 2) reel.classList.add(`tease-${tease}`);
          await sleep(calm[k]);
        }
        snapSound(1100, 260, 0.22);
        spinTo(winnerEntry, 320);
        if (tease) reel.classList.add(`tease-${tease}`);
        await sleep(320);
      } else {
        const intro = [110, 90, 72, 55];
        const hyper = Array.from({ length: 44 }, () => 22);
        const brake = [55, 95, 165, 290];
        const seq = [...intro, ...hyper, ...brake].map(nextEntry);
        for (const [id] of [...seq.slice(0, 10), ...seq.slice(-8)]) new Image().src = thumb("faces", id);
        let step = 0;
        for (const ms of intro) { spinTo(seq[step], ms); stepLamp(step); reelTick(0.15 + step * 0.08); step++; await sleep(ms); }
        reel.classList.remove("entering");
        reel.classList.add("turbo");
        turboWhirr(1.05);
        for (let k = 0; k < hyper.length; k++) {
          spinTo(seq[step], 24);
          if (k % 2 === 0) stepLamp(step);
          if (k % 3 === 0) beep(900 + k * 24, 0, 0.018, 0.16, "triangle");
          step++; await sleep(22);
        }
        reel.classList.remove("turbo");
        snapSound(1100, 260, 0.22);
        for (let k = 0; k < brake.length; k++) {
          const ms = brake[k];
          spinTo(seq[step], ms); stepLamp(step); reelTick(0.75 + k * 0.07);
          if (tease && k >= brake.length - 2) reel.classList.add(`tease-${tease}`);
          kickReel(); step++; await sleep(ms);
        }
        spinTo(winnerEntry, 320);
        if (tease) reel.classList.add(`tease-${tease}`);
        await sleep(320);
      }
    } else if (chosenFakeout === "marathon") {
      const ticks = [];
      for (let tick = rm() ? 220 : 48; tick < 520; tick *= rm() ? 1.18 : 1.082) ticks.push(tick);
      const seq = ticks.map(nextEntry);
      for (const [id] of seq) new Image().src = thumb("faces", id);
      for (let i = 0; i < ticks.length; i++) {
        const tick = ticks[i];
        spinTo(seq[i], tick); stepLamp(i);
        if (tease && i >= ticks.length - 3) reel.classList.add(`tease-${tease}`);
        if (tick >= 145) kickReel();
        reelTick(i / ticks.length);
        await sleep(tick);
      }
      spinTo(winnerEntry, 520);
      if (tease) reel.classList.add(`tease-${tease}`);
      await sleep(520);
    } else if (chosenFakeout === "slot3") {
      // Vegas 3-reel jackpot: three portraits spin side-by-side in a centred row and lock one by one onto the winner!
      reel.classList.remove("entering");
      reel.classList.add("slot3");
      const row = document.createElement("div");
      row.className = "slot slot3-row";
      const cols = Array.from({ length: 3 }, () => {
        const col = document.createElement("div");
        col.className = "slot3-col";
        const img = Object.assign(document.createElement("img"), { alt: "" });
        col.append(img);
        return col;
      });
      row.append(...cols);
      reel.replaceChildren(row);
      const calm = rm();
      const stopAt = calm ? [3, 5, 7] : [10, 17, 25];
      const totalF = calm ? 8 : 26;
      for (let f = 0; f <= totalF; f++) {
        for (let c = 0; c < 3; c++) {
          if (f < stopAt[c]) {
            const [id] = nextEntry();
            cols[c].firstChild.src = thumb("faces", id);
          } else if (f === stopAt[c]) {
            cols[c].firstChild.src = thumb("faces", winnerChara);
            cols[c].classList.add("locked");
            beep(660 + c * 220, 0, 0.24, 0.36, "sine");
            kickReel();
            if (c === 2 && tease) reel.classList.add(`tease-${tease}`);
          }
        }
        stepLamp(f);
        if (f < stopAt[2]) reelTick(f / totalF);
        await sleep(calm ? 240 : f < 10 ? 65 : f < 17 ? 80 : f < 22 ? 95 : 150);
      }
      await sleep(300);
      reel.classList.remove("slot3");
      reel.replaceChildren(makeSlot(winnerEntry));
    } else if (chosenFakeout === "splitflap") {
      // Departures board: the whole spin is split-flap panels clacking over, slowing onto the winner.
      reel.classList.remove("entering");
      reel.classList.add("board");
      const ticks = [];
      for (let tick = rm() ? 220 : 70; tick < (rm() ? 360 : 300); tick *= rm() ? 1.16 : 1.14) ticks.push(tick);
      const seq = [...ticks.map(nextEntry), winnerEntry];
      for (const [id] of seq) new Image().src = thumb("faces", id);
      reel.replaceChildren(makeSlot(seq[0]));
      for (let i = 1; i < seq.length; i++) {
        const last = i === seq.length - 1;
        if (last) teaseNow();
        await flapTo(seq[i - 1], seq[i], last ? 420 : ticks[i]);
        stepLamp(i);
        reelTick(i / seq.length);
      }
      reel.replaceChildren(makeSlot(winnerEntry));
      await sleep(140);
      reel.classList.remove("board");
    } else if (chosenFakeout === "conveyor") {
      // Factory line: umas ride a conveyor belt sideways, it clunks to a stop on a decoy, then lurches on to the winner.
      reel.classList.remove("entering");
      reel.classList.add("conveyor");
      const ticks = [];
      for (let tick = rm() ? 220 : 80; tick < (rm() ? 360 : 330); tick *= rm() ? 1.18 : 1.15) ticks.push(tick);
      const seq = ticks.map(nextEntry);
      for (const [id] of seq) new Image().src = thumb("faces", id);
      for (let i = 0; i < seq.length; i++) {
        slideTo(seq[i], ticks[i]);
        stepLamp(i);
        reelTick(i / seq.length);
        await sleep(ticks[i]);
      }
      reel.classList.add("belt-stop");
      beep(140, 0, 0.09, 0.32, "square"); // clunk
      noiseBurst(0.07, { level: 0.22, cutoff: 700 });
      kickReel();
      await sleep(560);
      glide(110, 330, 0.5, { type: "sawtooth", level: 0.14, cutoff: 650 }); // the motor winds back up
      reel.classList.remove("belt-stop");
      await sleep(180);
      const hopMs = rm() ? 240 : 170;
      slideTo(nextEntry(), hopMs);
      await sleep(hopMs);
      teaseNow();
      slideTo(winnerEntry, 380);
      await sleep(400);
      reel.classList.add("belt-stop");
      beep(170, 0, 0.07, 0.26, "square");
      kickReel();
      await sleep(120);
      reel.classList.remove("conveyor", "belt-stop");
    } else {
      // Standard initial spin (trimmed slightly for multi-beat endings so total duration stays snappy).
      const shortSpin = new Set(["yoyo", "showdown", "rewind", "typewriter", "heartbeat", "tug", "bsod", "claw", "matrix", "radar", "drunk", "pendulum", "curtain", "zoom", "dice",
                                 "shellgame", "channel", "snooze", "poll", "liftoff", "jackbox", "hiccup", "jigsaw", "pixel", ...XMAS_FAKEOUTS]);
      const cap = shortSpin.has(chosenFakeout) ? 195 : 330;
      const ticks = [];
      if (rm()) ticks.push(...(shortSpin.has(chosenFakeout) ? [240, 290] : [220, 260, 310]));
      else for (let tick = 50; tick < cap; tick *= 1.12) ticks.push(tick);
      const sequence = ticks.map(nextEntry);
      for (const [id] of sequence) new Image().src = thumb("faces", id);

      const hideTeaseEarly = new Set(["doubletake", "glitch", "bsod", "scratch", "flip3d", "gravity", "rewind", "buffering", "shutter", "sneeze",
                                      "claw", "stamp", "matrix", "radar", "dialup", "earthquake", "spotlight", "dice", "wrongparty", "shrink", "captcha", "curtain",
                                      "freeze", "balloon", "photobomb", "jigsaw", "liftoff", "magic", "shellgame", "channel", "snooze", "lightning",
                                      "pixel", "hiccup", "jackbox", "xray", "taffy", "poll", ...XMAS_FAKEOUTS]);
      let lastSlot = null;
      for (let i = 0; i < ticks.length; i++) {
        const tick = ticks[i];
        lastSlot = spinTo(sequence[i], tick);
        stepLamp(i);
        if (tease && !hideTeaseEarly.has(chosenFakeout) && i >= ticks.length - 2) reel.classList.add(`tease-${tease}`);
        if (tick >= 135) kickReel();
        reelTick(i / ticks.length);
        await sleep(tick);
      }
      for (const el of [...reel.children]) if (el !== lastSlot) el.remove();
      lastSlot?.classList.remove("in", "in-rev", "out", "out-rev");

      if (XMAS_FAKEOUTS.includes(chosenFakeout))
        await runXmasFakeout(chosenFakeout, { reel, ctx, beep, glide, noiseBurst, sleep, kickReel, stepLamp, creakSound, rumbleSound, makeSlot, landDecoy,
                                              overlayEl, faceX, thumb, winnerEntry, decoys, teaseNow, reducedMotion });
      else switch (chosenFakeout) {
        case "creep": {
          await sleep(430);
          creakSound();
          const w = makeSlot(winnerEntry);
          reel.append(w);
          if (tease) reel.classList.add(`tease-${tease}`);
          const dur = 640, ease = "cubic-bezier(.68, 0, .24, 1)";
          await Promise.all([
            lastSlot?.animate([{ transform: "translateY(0%)" }, { transform: "translateY(100%)" }], { duration: dur, easing: ease }).finished,
            w.animate([{ transform: "translateY(-100%)" }, { transform: "translateY(0%)" }], { duration: dur, easing: ease }).finished,
          ]);
          lastSlot?.remove();
          reelTick(1);
          kickReel();
          break;
        }
        case "snapback": {
          const w = makeSlot(winnerEntry), d = makeSlot(decoys[0]);
          reel.append(w, d);
          if (tease) reel.classList.add(`tease-${tease}`);
          setTimeout(() => reelTick(0.95), 240);
          const e1 = "cubic-bezier(.25, .6, .45, 1)";
          await Promise.all([
            lastSlot?.animate([{ transform: "translateY(0%)" }, { transform: "translateY(100%)" }], { duration: 300, easing: "ease-in", fill: "forwards" }).finished,
            w.animate([{ transform: "translateY(-100%)" }, { transform: "translateY(54%)" }], { duration: 480, easing: e1, fill: "forwards" }).finished,
            d.animate([{ transform: "translateY(-200%)" }, { transform: "translateY(-46%)" }], { duration: 480, easing: e1, fill: "forwards" }).finished,
          ]);
          lastSlot?.remove();
          creakSound();
          await Promise.all([
            w.animate([{ transform: "translateY(54%)" }, { transform: "translateY(58%)" }, { transform: "translateY(53%)" }], { duration: 260, easing: "ease-in-out", fill: "forwards" }).finished,
            d.animate([{ transform: "translateY(-46%)" }, { transform: "translateY(-42%)" }, { transform: "translateY(-47%)" }], { duration: 260, easing: "ease-in-out", fill: "forwards" }).finished,
          ]);
          snapSound();
          kickReel();
          await Promise.all([
            w.animate([{ transform: "translateY(53%)" }, { transform: "translateY(0%)" }], { duration: 320, easing: "cubic-bezier(.22, 1.45, .36, 1)" }).finished,
            d.animate([{ transform: "translateY(-47%)" }, { transform: "translateY(-100%)" }], { duration: 320, easing: "cubic-bezier(.22, 1.45, .36, 1)" }).finished,
          ]);
          w.getAnimations().forEach(a => a.cancel());
          d.remove();
          break;
        }
        case "stall": {
          const w = makeSlot(winnerEntry);
          reel.append(w);
          if (tease) reel.classList.add(`tease-${tease}`);
          const e1 = "cubic-bezier(.2, .85, .35, 1)";
          await Promise.all([
            lastSlot?.animate([{ transform: "translateY(0%)" }, { transform: "translateY(44%)" }], { duration: 420, easing: e1, fill: "forwards" }).finished,
            w.animate([{ transform: "translateY(-100%)" }, { transform: "translateY(-56%)" }], { duration: 420, easing: e1, fill: "forwards" }).finished,
          ]);
          creakSound();
          await Promise.all([
            lastSlot?.animate([{ transform: "translateY(44%)" }, { transform: "translateY(47%)" }, { transform: "translateY(43%)" }, { transform: "translateY(46%)" }], { duration: 300, easing: "ease-in-out", fill: "forwards" }).finished,
            w.animate([{ transform: "translateY(-56%)" }, { transform: "translateY(-53%)" }, { transform: "translateY(-57%)" }, { transform: "translateY(-54%)" }], { duration: 300, easing: "ease-in-out", fill: "forwards" }).finished,
          ]);
          reelTick(1);
          kickReel();
          const e2 = "cubic-bezier(.55, 0, .2, 1.25)";
          await Promise.all([
            lastSlot?.animate([{ transform: "translateY(46%)" }, { transform: "translateY(100%)" }], { duration: 340, easing: e2 }).finished,
            w.animate([{ transform: "translateY(-54%)" }, { transform: "translateY(0%)" }], { duration: 340, easing: e2 }).finished,
          ]);
          w.getAnimations().forEach(a => a.cancel());
          lastSlot?.remove();
          break;
        }
        case "doubletake": {
          spinTo(decoys[0], 360);
          await sleep(360);
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("landed");
          beep(659, 0, 0.18, 0.45, "triangle");
          beep(740, 0.08, 0.22, 0.35, "triangle");
          await sleep(460);
          reel.classList.remove("landed");
          uiFx.play("whoosh");
          if (rm()) await sleep(240);
          else await reel.animate([
            { transform: "translate(-50%, -50%) rotate(0deg)" },
            { transform: "translate(calc(-50% - 7px), -50%) rotate(-1.5deg)" },
            { transform: "translate(calc(-50% + 7px), -50%) rotate(1.5deg)" },
            { transform: "translate(calc(-50% - 5px), -50%) rotate(-1deg)" },
            { transform: "translate(-50%, -50%) rotate(0deg)" },
          ], { duration: 240, easing: "ease-in-out" }).finished;
          if (tease) reel.classList.add(`tease-${tease}`);
          const hops = rm() ? [[decoys[1], 240], [decoys[2], 260]] : [[decoys[1], 75], [decoys[2], 95], [decoys[3], 140]];
          for (const [idx, [entry, ms]] of hops.entries()) {
            spinTo(entry, ms); stepLamp(idx + 2); reelTick(0.75 + idx * 0.08);
            await sleep(ms);
          }
          spinTo(winnerEntry, 240);
          await sleep(240);
          break;
        }
        case "yoyo": {
          const legs = [
            { dir: -1, steps: [[decoys[0], 125], [decoys[1], 115], [decoys[2], 140], [decoys[3], 200]], pause: 150 },
            { dir: 1,  steps: [[decoys[4], 120], [decoys[5], 115], [decoys[6], 145], [decoys[7], 210]], pause: 160 },
            { dir: -1, steps: [[decoys[8], 145], [decoys[9], 205], [winnerEntry, 310]], pause: 0 },
          ];
          let step = 0;
          for (const leg of legs) {
            snapSound(leg.dir < 0 ? 640 : 420, leg.dir < 0 ? 400 : 720, 0.1);
            for (let j = 0; j < leg.steps.length; j++) {
              const [entry, fast] = leg.steps[j], ms = rm() ? Math.max(220, fast) : fast; // no rapid flips under reduced motion
              spinTo(entry, ms, leg.dir);
              stepLamp(step += leg.dir);
              if (tease && leg === legs[legs.length - 1] && j >= leg.steps.length - 2) reel.classList.add(`tease-${tease}`);
              if (ms >= 150) kickReel();
              reelTick(leg.dir < 0 ? 0.65 - j * 0.1 : 0.55 + j * 0.1);
              await sleep(ms);
            }
            if (leg.pause) await sleep(leg.pause);
          }
          break;
        }
        case "bounce": {
          const w = makeSlot(winnerEntry);
          reel.append(w);
          if (tease) reel.classList.add(`tease-${tease}`);
          const aOut = lastSlot?.animate([{ transform: "translateY(0%)" }, { transform: "translateY(100%)" }], { duration: 220, easing: "ease-in", fill: "forwards" });
          setTimeout(() => { snapSound(300, 560, 0.08); kickReel(); }, 210);
          setTimeout(() => snapSound(360, 660, 0.07), 500);
          setTimeout(() => snapSound(440, 740, 0.06), 710);
          await w.animate([
            { transform: "translateY(-100%)", easing: "cubic-bezier(.55, 0, 1, 1)" },
            { transform: "translateY(22%)", offset: 0.24, easing: "cubic-bezier(0, .55, .45, 1)" },
            { transform: "translateY(-36%)", offset: 0.44, easing: "cubic-bezier(.55, 0, 1, 1)" },
            { transform: "translateY(11%)", offset: 0.61, easing: "cubic-bezier(0, .55, .45, 1)" },
            { transform: "translateY(-14%)", offset: 0.76, easing: "cubic-bezier(.55, 0, 1, 1)" },
            { transform: "translateY(4%)", offset: 0.88, easing: "cubic-bezier(0, .55, .45, 1)" },
            { transform: "translateY(0%)" },
          ], { duration: 920 }).finished;
          await aOut?.finished;
          lastSlot?.remove();
          break;
        }
        case "glitch": {
          spinTo(decoys[0], 320);
          await sleep(460);
          reel.classList.remove("entering", "tick-kick");
          if (!rm()) reel.classList.add("glitching");
          glitchSound();
          const steps = rm() ? 3 : 6, pace = rm() ? 240 : 55;
          for (let g = 0; g < steps; g++) {
            reel.replaceChildren(makeSlot(g % 2 ? winnerEntry : decoys[1 + g]));
            stepLamp(g * 2);
            await sleep(pace);
          }
          reel.classList.remove("glitching");
          reel.replaceChildren(makeSlot(winnerEntry));
          if (tease) reel.classList.add(`tease-${tease}`);
          kickReel();
          break;
        }
        case "showdown": {
          const rival = decoys[0];
          const duel = [rival, winnerEntry, rival, winnerEntry, rival, winnerEntry];
          const pace = [115, 145, 190, 250, 330, 410];
          for (let j = 0; j < duel.length; j++) {
            const ms = rm() ? Math.max(220, pace[j]) : pace[j];
            spinTo(duel[j], ms);
            stepLamp(j);
            if (tease && j >= duel.length - 2) reel.classList.add(`tease-${tease}`);
            if (ms >= 180) kickReel();
            reelTick(0.55 + j * 0.085);
            await sleep(ms);
          }
          break;
        }
        case "bsod": {
          // Freezes on a decoy, crashes to a blue screen error, then reboots onto the winner!
          spinTo(decoys[0], 300);
          await sleep(360);
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("bsod");
          bsodSound();
          reel.innerHTML = `<div class="slot bsod-msg"><b>:(</b><span>UMA_ROLL_ERR · rebooting…</span></div>`;
          await sleep(660);
          reel.classList.remove("bsod");
          rebootChime();
          if (tease) reel.classList.add(`tease-${tease}`);
          const w = makeSlot(winnerEntry);
          reel.replaceChildren(w);
          await w.animate([{ opacity: 0, transform: "scale(.88)" }, { opacity: 1, transform: "scale(1)" }], { duration: 260, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished;
          kickReel();
          break;
        }
        case "scratch": {
          // DJ record scratch: whips backwards & forwards like a vinyl turntable before dropping on the winner!
          const cur = spinTo(decoys[0], 300);
          await sleep(340);
          for (const el of [...reel.children]) if (el !== cur) el.remove();
          cur.classList.remove("in");
          scratchSound();
          const scrub = rm() ? [decoys[1], decoys[0]] : [decoys[1], decoys[0], decoys[2], decoys[0]];
          const ms = rm() ? 240 : 85;
          for (let k = 0; k < scrub.length; k++) {
            spinTo(scrub[k], ms, k % 2 ? 1 : -1);
            stepLamp(k);
            await sleep(ms + 3);
          }
          if (tease) reel.classList.add(`tease-${tease}`);
          spinTo(winnerEntry, 220, 1);
          await sleep(220);
          kickReel();
          break;
        }
        case "magnet": {
          // Overshoots 2 full slots past the winner, then magnetically yanks the winner right back into center!
          spinTo(winnerEntry, 190); reelTick(0.85); await sleep(190);
          spinTo(decoys[0], 220); reelTick(0.92); await sleep(220);
          const far = spinTo(decoys[1], 290); reelTick(0.98); await sleep(340);
          for (const el of [...reel.children]) if (el !== far) el.remove();
          far.classList.remove("in");
          glide(240, 920, 0.42, { type: "sine", level: 0.26 });
          if (rm()) await sleep(340);
          else await reel.animate([
            { transform: "translate(-50%, -50%) rotate(0deg)" },
            { transform: "translate(-50%, -50%) rotate(-3deg) scale(1.03)" },
            { transform: "translate(-50%, -50%) rotate(0deg) scale(1)" },
          ], { duration: 420, easing: "ease-in-out" }).finished;
          const backMs = rm() ? 240 : 110;
          spinTo(decoys[0], backMs, -1); await sleep(backMs);
          if (tease) reel.classList.add(`tease-${tease}`);
          spinTo(winnerEntry, 150, -1);
          snapSound(520, 1120, 0.14);
          await sleep(165);
          kickReel();
          break;
        }
        case "gravity": {
          // Reel tilts like a broken trapdoor, decoy falls out the bottom, winner drops in!
          const cur = spinTo(decoys[0], 300);
          await sleep(380);
          for (const el of [...reel.children]) if (el !== cur) el.remove();
          cur.classList.remove("in");
          glide(780, 170, 0.42, { type: "sine", level: 0.28 });
          const tilt = reel.animate([
            { transform: "translate(-50%, -50%) rotate(0deg)" },
            { transform: "translate(-50%, -50%) rotate(11deg)", offset: 0.45 },
            { transform: "translate(-50%, -50%) rotate(0deg)" },
          ], { duration: 760, easing: "cubic-bezier(.3, .7, .3, 1)" });
          await cur.animate([
            { transform: "translateY(0%) rotate(0deg)", opacity: 1 },
            { transform: "translateY(130%) rotate(14deg)", opacity: 0 },
          ], { duration: 380, easing: "cubic-bezier(.55, 0, 1, 1)" }).finished;
          cur.remove();
          if (tease) reel.classList.add(`tease-${tease}`);
          const w = makeSlot(winnerEntry);
          reel.append(w);
          snapSound(400, 740, 0.12);
          await w.animate([
            { transform: "translateY(-120%) scale(.9)", opacity: 0 },
            { transform: "translateY(8%) scale(1.03)", opacity: 1, offset: 0.72 },
            { transform: "translateY(0%) scale(1)", opacity: 1 },
          ], { duration: 380, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished;
          await tilt.finished;
          kickReel();
          break;
        }
        case "flip3d": {
          // Lands on a decoy, then the whole reel does a crisp 3D card flip to reveal the winner on the back!
          spinTo(decoys[0], 320);
          await sleep(460);
          uiFx.play("whoosh");
          await reel.animate([
            { transform: "translate(-50%, -50%) perspective(700px) rotateY(0deg)" },
            { transform: "translate(-50%, -50%) perspective(700px) rotateY(90deg) scale(1.06)" },
          ], { duration: 220, easing: "ease-in", fill: "forwards" }).finished;
          reel.replaceChildren(makeSlot(winnerEntry));
          if (tease) reel.classList.add(`tease-${tease}`);
          snapSound(480, 960, 0.14);
          await reel.animate([
            { transform: "translate(-50%, -50%) perspective(700px) rotateY(-90deg) scale(1.06)" },
            { transform: "translate(-50%, -50%) perspective(700px) rotateY(0deg) scale(1)" },
          ], { duration: 280, easing: "cubic-bezier(.22, 1.35, .36, 1)" }).finished;
          reel.getAnimations().forEach(a => a.cancel());
          break;
        }
        case "typewriter": {
          // Lands on a mysterious blurred "???", then types the winner's name letter by letter as her face focuses!
          const mystery = makeSlot(winnerEntry, { blur: true, label: "???" });
          const old = [...reel.children];
          reel.append(mystery);
          await Promise.all([
            ...old.map(o => o.animate([{ transform: "translateY(0%)" }, { transform: "translateY(100%)" }], { duration: 280, easing: "ease-in" }).finished.then(() => o.remove())),
            mystery.animate([{ transform: "translateY(-100%)" }, { transform: "translateY(0%)" }], { duration: 280, easing: "ease-out" }).finished,
          ]);
          await sleep(280);
          const img = mystery.querySelector("img"), span = mystery.querySelector("span");
          if (tease) reel.classList.add(`tease-${tease}`);
          const chars = [...winnerName];
          const perChar = Math.max(38, Math.min(75, Math.round(780 / Math.max(chars.length, 4))));
          for (let c = 1; c <= chars.length; c++) {
            span.textContent = chars.slice(0, c).join("") + (c < chars.length ? "▌" : "");
            const frac = c / chars.length;
            img.style.filter = `blur(${(1 - frac) * 8}px) brightness(${0.65 + frac * 0.35})`;
            keyClick();
            await sleep(perChar);
          }
          img.style.filter = "";
          kickReel();
          break;
        }
        case "heartbeat": {
          // 3 heavy lub-DUB heartbeat thumps building dread/hype before snapping onto the winner!
          for (let b = 0; b < 3; b++) {
            heartbeatSound();
            if (b === 1 && tease) reel.classList.add(`tease-${tease}`);
            if (rm()) await sleep(320 - b * 30);
            else await reel.animate([
              { transform: "translate(-50%, -50%) scale(1)" },
              { transform: "translate(-50%, -50%) scale(1.09)", offset: 0.22 },
              { transform: "translate(-50%, -50%) scale(1.01)", offset: 0.42 },
              { transform: "translate(-50%, -50%) scale(1.06)", offset: 0.62 },
              { transform: "translate(-50%, -50%) scale(1)" },
            ], { duration: 420 - b * 55, easing: "ease-out" }).finished;
            const ms = rm() ? 240 : 130;
            spinTo(b < 2 ? decoys[b] : winnerEntry, ms);
            stepLamp(b * 2);
            await sleep(ms);
          }
          break;
        }
        case "slingshot": {
          // Pulls the reel downward like a taut slingshot, then launches upward past 3 Umas onto the winner!
          spinTo(decoys[0], 300);
          await sleep(340);
          glide(460, 220, 0.42, { type: "triangle", level: 0.22 });
          if (rm()) {
            await sleep(360);
            snapSound(240, 1180, 0.2);
            for (let k = 1; k <= 2; k++) { spinTo(decoys[k], 240, -1); reelTick(0.65 + k * 0.12); await sleep(240); }
          } else {
            await reel.animate([
              { transform: "translate(-50%, -50%) scale(1, 1)" },
              { transform: "translate(-50%, calc(-50% + 20px)) scale(.93, 1.15)" },
            ], { duration: 420, easing: "cubic-bezier(.4, 0, .6, 1)", fill: "forwards" }).finished;
            await sleep(160);
            snapSound(240, 1180, 0.2);
            reel.animate([
              { transform: "translate(-50%, calc(-50% + 20px)) scale(.93, 1.15)" },
              { transform: "translate(-50%, calc(-50% - 14px)) scale(1.06, .92)", offset: 0.45 },
              { transform: "translate(-50%, -50%) scale(1, 1)" },
            ], { duration: 300, easing: "cubic-bezier(.22, 1.35, .36, 1)" });
            for (let k = 1; k <= 3; k++) {
              spinTo(decoys[k], 55, -1); stepLamp(k); reelTick(0.65 + k * 0.1);
              await sleep(55);
            }
          }
          if (tease) reel.classList.add(`tease-${tease}`);
          spinTo(winnerEntry, rm() ? 240 : 170, -1);
          await sleep(rm() ? 240 : 185);
          reel.getAnimations().forEach(a => a.cancel());
          break;
        }
        case "sneeze": {
          // Calm stop on decoy -> big dramatic inhale -> ACHOO! violently knocks decoy sideways out of frame!
          const cur = spinTo(decoys[0], 300);
          await sleep(380);
          for (const el of [...reel.children]) if (el !== cur) el.remove();
          cur.classList.remove("in");
          glide(320, 580, 0.34, { type: "sine", level: 0.18 });
          if (rm()) {
            await sleep(380);
            glide(920, 190, 0.15, { type: "sawtooth", level: 0.28, cutoff: 1400 });
            const w = makeSlot(winnerEntry);
            reel.append(w);
            if (tease) reel.classList.add(`tease-${tease}`);
            await Promise.all([
              cur.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: "ease-in", fill: "forwards" }).finished,
              w.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: "ease-out" }).finished,
            ]);
          } else {
            await reel.animate([
              { transform: "translate(-50%, -50%) scale(1) rotate(0deg)" },
              { transform: "translate(-50%, calc(-50% - 8px)) scale(1.09) rotate(-4deg)" },
            ], { duration: 360, easing: "ease-out", fill: "forwards" }).finished;
            await sleep(110);
            // ACHOO!
            glide(920, 190, 0.15, { type: "sawtooth", level: 0.28, cutoff: 1400 });
            const w = makeSlot(winnerEntry);
            reel.append(w);
            if (tease) reel.classList.add(`tease-${tease}`);
            await Promise.all([
              reel.animate([
                { transform: "translate(-50%, calc(-50% - 8px)) scale(1.09) rotate(-4deg)" },
                { transform: "translate(calc(-50% + 14px), calc(-50% + 6px)) scale(.95) rotate(6deg)", offset: 0.3 },
                { transform: "translate(-50%, -50%) scale(1) rotate(0deg)" },
              ], { duration: 340, easing: "cubic-bezier(.22, 1.35, .36, 1)" }).finished,
              cur.animate([{ transform: "translateX(0%)", opacity: 1 }, { transform: "translateX(120%) rotate(12deg)", opacity: 0 }], { duration: 240, easing: "ease-in" }).finished,
              w.animate([{ transform: "translateX(-90%)", opacity: 0 }, { transform: "translateX(0%)", opacity: 1 }], { duration: 280, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished,
            ]);
          }
          reel.getAnimations().forEach(a => a.cancel());
          cur.remove();
          break;
        }
        case "rewind": {
          // VHS tape rewind: ◀◀ REW badge, high-pitched rewind whirr, 7 rapid backward flips, VCR clunk -> winner!
          spinTo(decoys[0], 300);
          await sleep(400);
          reel.classList.add("vhs");
          const badge = Object.assign(document.createElement("em"), { className: "vhs-tag", textContent: "◀◀ REW" });
          reel.append(badge);
          glide(700, 1380, 0.56, { type: "sawtooth", level: 0.12, cutoff: 1900 });
          const rewCount = rm() ? 3 : 7, rewMs = rm() ? 240 : 62;
          for (let k = 1; k <= rewCount; k++) {
            spinTo(decoys[k], rewMs, -1);
            if (!reel.contains(badge)) reel.append(badge);
            stepLamp(-k);
            if (k % 2 === 0) beep(1150, 0, 0.025, 0.14, "sine");
            await sleep(rewMs + 2);
          }
          badge.textContent = "▶ PLAY";
          creakSound(); // VCR clunk
          await sleep(170);
          reel.classList.remove("vhs");
          badge.remove();
          if (tease) reel.classList.add(`tease-${tease}`);
          spinTo(winnerEntry, 260, 1);
          await sleep(260);
          kickReel();
          break;
        }
        case "buffering": {
          // Fake 99% loading spinner overlay over a frozen decoy, then cheeky pop onto the real winner!
          spinTo(decoys[0], 300);
          await sleep(320);
          const ov = document.createElement("div");
          ov.className = "reel-buf";
          ov.innerHTML = `<i></i><span>Loading 99%…</span>`;
          reel.append(ov);
          beep(440, 0, 0.08, 0.16, "sine");
          await sleep(700);
          ov.remove();
          if (tease) reel.classList.add(`tease-${tease}`);
          const w = makeSlot(winnerEntry);
          reel.replaceChildren(w);
          snapSound(540, 1080, 0.13);
          await w.animate([{ opacity: 0, transform: "scale(.86)" }, { opacity: 1, transform: "scale(1)" }], { duration: 240, easing: "cubic-bezier(.22, 1.35, .36, 1)" }).finished;
          kickReel();
          break;
        }
        case "pinball": {
          // Fighting-game tag-in: winning Uma smacks the decoy horizontally off the left edge!
          const cur = spinTo(decoys[0], 300);
          await sleep(390);
          for (const el of [...reel.children]) if (el !== cur) el.remove();
          cur.classList.remove("in");
          const w = makeSlot(winnerEntry);
          reel.append(w);
          if (tease) reel.classList.add(`tease-${tease}`);
          snapSound(280, 880, 0.12);
          setTimeout(() => beep(160, 0, 0.09, 0.35, "triangle"), 110);
          await Promise.all([
            cur.animate([{ transform: "translateX(0%)" }, { transform: "translateX(-115%) rotate(-8deg)", opacity: 0 }], { duration: 260, easing: "cubic-bezier(.4, 0, 1, 1)" }).finished,
            w.animate([{ transform: "translateX(105%)" }, { transform: "translateX(-6%)", offset: 0.65 }, { transform: "translateX(0%)" }], { duration: 340, easing: "cubic-bezier(.22, 1.35, .36, 1)" }).finished,
          ]);
          cur.remove();
          kickReel();
          break;
        }
        case "shutter": {
          // Camera blink: reel snaps shut like an eyelid/shutter with a click & flash, reopens on the winner!
          spinTo(decoys[0], 300);
          await sleep(420);
          shutterSound();
          if (rm()) {
            await reel.animate([{ opacity: 1 }, { opacity: 0.15 }], { duration: 150, easing: "ease-in", fill: "forwards" }).finished;
            reel.replaceChildren(makeSlot(winnerEntry));
            if (tease) reel.classList.add(`tease-${tease}`);
            await sleep(80);
            await reel.animate([{ opacity: 0.15 }, { opacity: 1 }], { duration: 200, easing: "ease-out" }).finished;
          } else {
            await reel.animate([
              { transform: "translate(-50%, -50%) scaleY(1)" },
              { transform: "translate(-50%, -50%) scaleY(.04)", filter: "brightness(1.7)" },
            ], { duration: 130, easing: "ease-in", fill: "forwards" }).finished;
            reel.replaceChildren(makeSlot(winnerEntry));
            if (tease) reel.classList.add(`tease-${tease}`);
            await sleep(80);
            await reel.animate([
              { transform: "translate(-50%, -50%) scaleY(.04)", filter: "brightness(1.7)" },
              { transform: "translate(-50%, -50%) scaleY(1)", filter: "brightness(1)" },
            ], { duration: 190, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished;
          }
          reel.getAnimations().forEach(a => a.cancel());
          break;
        }
        case "tug": {
          // Tug-of-war: decoy and winner fight back and forth over the center before the winner slams home!
          const cur = lastSlot ?? spinTo(decoys[0], 260);
          const w = makeSlot(winnerEntry);
          reel.append(w);
          const framesW = [
            { transform: "translateY(-100%)" },
            { transform: "translateY(-35%)", offset: 0.22 },
            { transform: "translateY(-72%)", offset: 0.42 },
            { transform: "translateY(-18%)", offset: 0.64 },
            { transform: "translateY(-54%)", offset: 0.80 },
            { transform: "translateY(0%)" },
          ];
          const framesC = [
            { transform: "translateY(0%)" },
            { transform: "translateY(65%)", offset: 0.22 },
            { transform: "translateY(28%)", offset: 0.42 },
            { transform: "translateY(82%)", offset: 0.64 },
            { transform: "translateY(46%)", offset: 0.80 },
            { transform: "translateY(100%)" },
          ];
          [0, 210, 420, 650, 820].forEach((ms, idx) => setTimeout(() => {
            if (idx === 4 && tease) reel.classList.add(`tease-${tease}`);
            idx % 2 ? creakSound() : snapSound(380 + idx * 70, 620 + idx * 90, 0.09);
          }, ms));
          await Promise.all([
            cur.animate(framesC, { duration: 1020, easing: "ease-in-out" }).finished,
            w.animate(framesW, { duration: 1020, easing: "ease-in-out" }).finished,
          ]);
          cur.remove();
          kickReel();
          break;
        }
        case "claw": {
          // Arcade claw machine lowers from the top, snatches the decoy away, and drops the real winner in!
          const cur = spinTo(decoys[0], 290);
          await sleep(360);
          for (const el of [...reel.children]) if (el !== cur) el.remove();
          cur.classList.remove("in");
          const claw = document.createElement("div");
          claw.className = "reel-claw";
          claw.innerHTML = `<svg viewBox="0 0 36 28" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 0v9M18 9l-10 8 4 8M18 9l10 8-4 8"/></svg>`;
          reel.append(claw);
          glide(320, 240, 0.28, { type: "triangle", level: 0.2 });
          await claw.animate([{ transform: "translate(-50%, -115%)" }, { transform: "translate(-50%, -10%)" }], { duration: 300, easing: "ease-out", fill: "forwards" }).finished;
          beep(620, 0, 0.06, 0.28, "square"); // clamp!
          await sleep(90);
          glide(260, 480, 0.34, { type: "triangle", level: 0.22 });
          await Promise.all([
            claw.animate([{ transform: "translate(-50%, -10%)" }, { transform: "translate(-50%, -135%)" }], { duration: 340, easing: "ease-in", fill: "forwards" }).finished,
            cur.animate([{ transform: "translateY(0%)" }, { transform: "translateY(-120%)", opacity: 0 }], { duration: 340, easing: "ease-in" }).finished,
          ]);
          cur.remove();
          const w = makeSlot(winnerEntry);
          reel.append(w);
          if (tease) reel.classList.add(`tease-${tease}`);
          await Promise.all([
            claw.animate([{ transform: "translate(-50%, -135%)" }, { transform: "translate(-50%, -25%)" }], { duration: 240, easing: "ease-out", fill: "forwards" }).finished,
            w.animate([{ transform: "translateY(-115%)" }, { transform: "translateY(0%)" }], { duration: 280, easing: "cubic-bezier(.22, 1.35, .36, 1)" }).finished,
          ]);
          snapSound(520, 880, 0.1);
          claw.animate([{ transform: "translate(-50%, -25%)" }, { transform: "translate(-50%, -140%)" }], { duration: 220, easing: "ease-in" }).finished.then(() => claw.remove());
          kickReel();
          break;
        }
        case "stamp": {
          // Slams a big red REJECTED stamp over the decoy, then slides to the winner with an APPROVED stamp!
          const cur = spinTo(decoys[0], 300);
          await sleep(360);
          for (const el of [...reel.children]) if (el !== cur) el.remove();
          cur.classList.remove("in");
          const rej = Object.assign(document.createElement("div"), { className: "reel-stamp bad", textContent: "REJECTED" });
          reel.append(rej);
          beep(130, 0, 0.14, 0.42, "sawtooth");
          await rej.animate([
            { transform: "translate(-50%, -50%) rotate(-14deg) scale(2.4)", opacity: 0 },
            { transform: "translate(-50%, -50%) rotate(-10deg) scale(1)", opacity: 1 },
          ], { duration: 180, easing: "cubic-bezier(.2, 1.3, .3, 1)", fill: "forwards" }).finished;
          kickReel();
          await sleep(400);
          rej.remove();
          if (tease) reel.classList.add(`tease-${tease}`);
          const w = makeSlot(winnerEntry);
          reel.append(w);
          await Promise.all([
            cur.animate([{ transform: "translateX(0%)" }, { transform: "translateX(-110%)", opacity: 0 }], { duration: 220, easing: "ease-in" }).finished,
            w.animate([{ transform: "translateX(100%)" }, { transform: "translateX(0%)" }], { duration: 260, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished,
          ]);
          cur.remove();
          const ok = Object.assign(document.createElement("div"), { className: "reel-stamp ok", textContent: "APPROVED" });
          reel.append(ok);
          beep(784, 0, 0.12, 0.3, "triangle");
          await ok.animate([
            { transform: "translate(-50%, -50%) rotate(8deg) scale(2)", opacity: 0 },
            { transform: "translate(-50%, -50%) rotate(6deg) scale(1)", opacity: 1, offset: 0.32 },
            { transform: "translate(-50%, -50%) rotate(6deg) scale(1)", opacity: 1, offset: 0.72 },
            { transform: "translate(-50%, -50%) rotate(6deg) scale(1.12)", opacity: 0 },
          ], { duration: 540, easing: "ease-out" }).finished;
          ok.remove();
          break;
        }
        case "matrix": {
          // Dark green Matrix code decode: scrambles katakana/hex glyphs and decodes left-to-right into the winner!
          spinTo(decoys[0], 290);
          await sleep(320);
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("matrix");
          const w = makeSlot(winnerEntry, { blur: true });
          const img = w.querySelector("img"), span = w.querySelector("span");
          reel.replaceChildren(w);
          const glyphs = "ｱｶｻﾀﾅﾊﾏﾔﾗﾜ0123456789#$%&*";
          const target = [...winnerName];
          const steps = rm() ? Math.min(8, Math.max(5, Math.ceil(target.length / 2))) : Math.max(12, target.length + 4);
          const pace = rm() ? 160 : 58;
          for (let s = 0; s <= steps; s++) {
            const locked = Math.floor((s / steps) * target.length);
            span.textContent = target.map((ch, idx) => idx < locked || ch === " " ? ch : glyphs[Math.floor(Math.random() * glyphs.length)]).join("");
            const frac = s / steps;
            img.style.filter = `hue-rotate(${(1 - frac) * 95}deg) blur(${(1 - frac) * 5}px)`;
            if (s % 2 === 0) beep(720 + s * 42, 0, 0.03, 0.16, "square");
            stepLamp(s);
            await sleep(pace);
          }
          img.style.filter = "";
          reel.classList.remove("matrix");
          if (tease) reel.classList.add(`tease-${tease}`);
          kickReel();
          break;
        }
        case "drunk": {
          // Dizzy wobbly reel sways left and right with warped hiccup sounds before sobering up on the winner!
          const wob = rm() ? null : reel.animate([
            { transform: "translate(-50%, -50%) rotate(0deg)" },
            { transform: "translate(calc(-50% - 8px), -50%) rotate(-7deg)" },
            { transform: "translate(calc(-50% + 9px), -50%) rotate(7.5deg)" },
            { transform: "translate(calc(-50% - 6px), -50%) rotate(-5.5deg)" },
            { transform: "translate(calc(-50% + 5px), -50%) rotate(4.5deg)" },
            { transform: "translate(-50%, -50%) rotate(0deg)" },
          ], { duration: 1200, easing: "ease-in-out" });
          const picks = [decoys[0], decoys[1], decoys[2], winnerEntry];
          for (let k = 0; k < picks.length; k++) {
            const ms = k === 3 ? 280 : 270;
            spinTo(picks[k], ms, k === 1 ? -1 : 1);
            glide(k % 2 ? 460 : 340, k % 2 ? 310 : 520, 0.2, { type: "sine", level: 0.24 });
            stepLamp(k);
            if (k === 2 && tease) reel.classList.add(`tease-${tease}`);
            await sleep(ms);
          }
          await wob?.finished;
          kickReel();
          break;
        }
        case "radar": {
          // Dark radar scanner sweeps and pings 3 times (TARGETING -> LOCKED!) onto the winning portrait!
          spinTo(decoys[0], 290);
          await sleep(300);
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("radar");
          const w = makeSlot(winnerEntry, { blur: true, label: "SCANNING…" });
          const sweep = Object.assign(document.createElement("div"), { className: "radar-sweep" });
          const ret = Object.assign(document.createElement("div"), { className: "radar-reticle" });
          reel.replaceChildren(w, sweep, ret);
          const span = w.querySelector("span"), img = w.querySelector("img");
          for (let p = 0; p < 3; p++) {
            radarPing(0, 1100 + p * 260);
            stepLamp(p * 2);
            if (p === 1) span.textContent = "LOCKING…";
            if (p === 2) {
              span.textContent = winnerName;
              img.style.filter = "";
              ret.classList.add("locked");
            }
            await sleep(p < 2 ? 320 : 280);
          }
          sweep.remove();
          ret.remove();
          reel.classList.remove("radar");
          if (tease) reel.classList.add(`tease-${tease}`);
          kickReel();
          break;
        }
        case "dialup": {
          // 90s 56k dial-up chirp + progressive top-to-bottom chunky scanline reveal!
          spinTo(decoys[0], 290);
          await sleep(340);
          dialupSound();
          const w = makeSlot(winnerEntry);
          const img = w.querySelector("img");
          reel.replaceChildren(w);
          const stages = [
            { clip: "inset(0 0 78% 0)", blur: 10 },
            { clip: "inset(0 0 52% 0)", blur: 6 },
            { clip: "inset(0 0 24% 0)", blur: 3 },
            { clip: "inset(0 0 0% 0)", blur: 0 },
          ];
          for (const st of stages) {
            w.style.clipPath = st.clip;
            img.style.filter = st.blur ? `blur(${st.blur}px)` : "";
            await sleep(165);
          }
          w.style.clipPath = "";
          if (tease) reel.classList.add(`tease-${tease}`);
          kickReel();
          break;
        }
        case "earthquake": {
          // Rising seismic rumble shakes the decoy loose until it drops away and the winner falls into place!
          const cur = spinTo(decoys[0], 300);
          await sleep(350);
          for (const el of [...reel.children]) if (el !== cur) el.remove();
          cur.classList.remove("in");
          rumbleSound(0.76);
          const frames = Array.from({ length: 18 }, (_, i) => {
            const amp = 1.5 + (i / 17) * 8;
            return { transform: i === 17 ? "translate(-50%, -50%)" : `translate(calc(-50% + ${(i % 2 ? 1 : -1) * amp}px), calc(-50% + ${((i % 3) - 1) * amp * 0.6}px))` };
          });
          const quake = rm() ? null : reel.animate(frames, { duration: 760, easing: "linear" });
          await sleep(460);
          const w = makeSlot(winnerEntry);
          reel.append(w);
          if (tease) reel.classList.add(`tease-${tease}`);
          await Promise.all([
            cur.animate(rm() ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: "translateY(0%)" }, { transform: "translateY(115%) rotate(9deg)", opacity: 0 }], { duration: 280, easing: "ease-in" }).finished,
            w.animate(rm() ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: "translateY(-115%)" }, { transform: "translateY(0%)" }], { duration: 300, easing: "cubic-bezier(.22, 1.35, .36, 1)" }).finished,
            quake?.finished,
          ]);
          cur.remove();
          break;
        }
        case "spotlight": {
          // Breaker-switch blackout, sweeping theatre spotlight searches the dark reel and locks onto the winner!
          spinTo(decoys[0], 290);
          await sleep(340);
          beep(190, 0, 0.06, 0.34, "square"); // breaker clack
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("dark-reel");
          const w = makeSlot(winnerEntry);
          const beam = Object.assign(document.createElement("div"), { className: "reel-spot" });
          reel.replaceChildren(w, beam);
          await sleep(220);
          glide(280, 620, 0.55, { type: "sine", level: 0.16 });
          await beam.animate([
            { left: "14%" },
            { left: "86%", offset: 0.45 },
            { left: "50%" },
          ], { duration: 640, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "forwards" }).finished;
          beep(1046.5, 0, 0.16, 0.28, "sine");
          beam.remove();
          reel.classList.remove("dark-reel");
          if (tease) reel.classList.add(`tease-${tease}`);
          kickReel();
          break;
        }
        case "zoom": {
          // Hyperspace tunnel: 4 portraits zoom rapidly straight past the camera before the winner locks in!
          const seq = [decoys[0], decoys[1], decoys[2], decoys[3], winnerEntry];
          for (let k = 0; k < seq.length; k++) {
            const s = makeSlot(seq[k]);
            reel.replaceChildren(s);
            stepLamp(k);
            const last = k === seq.length - 1;
            if (last && tease) reel.classList.add(`tease-${tease}`);
            glide(320 + k * 140, last ? 980 : 720 + k * 140, last ? 0.24 : 0.16, { type: "triangle", level: 0.24 });
            await s.animate(rm()
              ? (last ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0 }, { opacity: 1, offset: 0.45 }, { opacity: 0 }])
              : last
                ? [{ transform: "scale(.25)", opacity: 0 }, { transform: "scale(1.08)", opacity: 1, offset: 0.72 }, { transform: "scale(1)", opacity: 1 }]
                : [{ transform: "scale(.25)", opacity: 0 }, { transform: "scale(1)", opacity: 1, offset: 0.45 }, { transform: "scale(2.1)", opacity: 0 }],
              { duration: rm() ? 260 : (last ? 280 : 210), easing: "cubic-bezier(.25, .6, .35, 1)" }).finished;
          }
          kickReel();
          break;
        }
        case "dice": {
          // Lands on decoy -> tumbling 🎲 rolls across the reel 3 times with clacks -> pops open into the winner!
          spinTo(decoys[0], 290);
          await sleep(340);
          const die = Object.assign(document.createElement("div"), { className: "reel-dice", textContent: "🎲" });
          reel.append(die);
          const faces = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
          const roll = die.animate([
            { transform: "translate(-150px, -50%) rotate(0deg) scale(.7)" },
            { transform: "translate(-45px, calc(-50% - 14px)) rotate(260deg) scale(1.15)", offset: 0.32 },
            { transform: "translate(35px, calc(-50% + 4px)) rotate(520deg) scale(1.05)", offset: 0.62 },
            { transform: "translate(0px, -50%) rotate(720deg) scale(1.22)" },
          ], { duration: 680, easing: "cubic-bezier(.22, .85, .36, 1)", fill: "forwards" });
          for (let d = 0; d < 6; d++) {
            beep(560 + d * 80, 0, 0.04, 0.24, "triangle");
            if (d === 5) die.textContent = faces[5];
            await sleep(110);
          }
          await roll.finished;
          await sleep(120);
          die.remove();
          if (tease) reel.classList.add(`tease-${tease}`);
          const w = makeSlot(winnerEntry);
          reel.replaceChildren(w);
          snapSound(520, 1080, 0.14);
          await w.animate([{ transform: "scale(.75)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 240, easing: "cubic-bezier(.22, 1.4, .36, 1)" }).finished;
          kickReel();
          break;
        }
        case "wrongparty": {
          // Lands on decoy with a pathetic little party horn toot -> "Wait, wrong uma!" -> zips to winner!
          spinTo(decoys[0], 310);
          await sleep(350);
          glide(310, 250, 0.26, { type: "sawtooth", level: 0.2, cutoff: 850 }); // sad tiny party horn
          await sleep(340);
          const msg = document.createElement("div");
          msg.className = "reel-buf";
          msg.innerHTML = `<span>Wait, wrong uma!</span>`;
          reel.append(msg);
          beep(520, 0, 0.08, 0.24, "triangle");
          beep(680, 0.09, 0.1, 0.24, "triangle");
          await sleep(460);
          msg.remove();
          if (tease) reel.classList.add(`tease-${tease}`);
          const hopMs = rm() ? 240 : 80;
          spinTo(decoys[1], hopMs); await sleep(hopMs);
          spinTo(winnerEntry, 200);
          await sleep(210);
          kickReel();
          break;
        }
        case "pendulum": {
          // Reel swings from a top pivot like a heavy clock pendulum, clicking a new Uma on each swing apex!
          reel.style.transformOrigin = "50% -80px";
          const swings = [
            { deg: 14, entry: decoys[0], dur: 280 },
            { deg: -11, entry: decoys[1], dur: 290 },
            { deg: 7, entry: decoys[2], dur: 280 },
            { deg: -3.5, entry: winnerEntry, dur: 270 },
            { deg: 0, entry: null, dur: 240 },
          ];
          let prevDeg = 0;
          for (let k = 0; k < swings.length; k++) {
            const s = swings[k];
            await reel.animate([
              { transform: `translate(-50%, -50%) rotate(${prevDeg}deg)` },
              { transform: `translate(-50%, -50%) rotate(${s.deg}deg)` },
            ], { duration: s.dur, easing: "ease-in-out", fill: "forwards" }).finished;
            prevDeg = s.deg;
            if (s.entry) {
              spinTo(s.entry, 150, k % 2 ? -1 : 1);
              stepLamp(k);
              beep(k % 2 ? 640 : 520, 0, 0.055, 0.28, "triangle"); // tick-tock
              if (k === 3 && tease) reel.classList.add(`tease-${tease}`);
            }
          }
          reel.getAnimations().forEach(a => a.cancel());
          reel.style.transformOrigin = "";
          break;
        }
        case "shrink": {
          // Decoy shrinks down to a microscopic dot with a descending slide whistle, then winner inflates with a pop!
          const cur = spinTo(decoys[0], 300);
          await sleep(360);
          for (const el of [...reel.children]) if (el !== cur) el.remove();
          cur.classList.remove("in");
          glide(920, 180, 0.36, { type: "sine", level: 0.26 });
          await cur.animate([
            { transform: "scale(1) rotate(0deg)", opacity: 1 },
            { transform: "scale(.05) rotate(-180deg)", opacity: 0 },
          ], { duration: 380, easing: "cubic-bezier(.55, 0, .85, .3)" }).finished;
          cur.remove();
          await sleep(100);
          if (tease) reel.classList.add(`tease-${tease}`);
          const w = makeSlot(winnerEntry);
          reel.append(w);
          snapSound(240, 980, 0.2);
          await w.animate([
            { transform: "scale(.05)", opacity: 0 },
            { transform: "scale(1.14)", opacity: 1, offset: 0.68 },
            { transform: "scale(1)", opacity: 1 },
          ], { duration: 340, easing: "cubic-bezier(.22, 1.45, .36, 1)" }).finished;
          kickReel();
          break;
        }
        case "captcha": {
          // Cheeky checkbox overlay: "[ ] Swap for better uma?" ticks itself [✓] and swaps to the winner!
          spinTo(decoys[0], 300);
          await sleep(340);
          const ov = document.createElement("div");
          ov.className = "reel-captcha";
          ov.innerHTML = `<span class="box"></span><span>Swap uma?</span>`;
          reel.append(ov);
          beep(480, 0, 0.06, 0.18, "sine");
          await sleep(420);
          ov.querySelector(".box").classList.add("checked");
          ov.querySelector(".box").textContent = "✓";
          beep(880, 0, 0.09, 0.3, "triangle");
          beep(1175, 0.06, 0.12, 0.24, "sine");
          await sleep(320);
          ov.remove();
          if (tease) reel.classList.add(`tease-${tease}`);
          spinTo(winnerEntry, 210);
          await sleep(220);
          kickReel();
          break;
        }
        case "curtain": {
          // Crimson theatre curtains sweep closed, quick drumroll plays, curtains sweep open onto the winner!
          spinTo(decoys[0], 290);
          await sleep(340);
          const leftC = Object.assign(document.createElement("div"), { className: "reel-curtain left" });
          const rightC = Object.assign(document.createElement("div"), { className: "reel-curtain right" });
          reel.append(leftC, rightC);
          await Promise.all([
            leftC.animate([{ transform: "translateX(-100%)" }, { transform: "translateX(0%)" }], { duration: 280, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "forwards" }).finished,
            rightC.animate([{ transform: "translateX(100%)" }, { transform: "translateX(0%)" }], { duration: 280, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "forwards" }).finished,
          ]);
          for (const el of reel.querySelectorAll(".slot")) el.remove();
          reel.prepend(makeSlot(winnerEntry));
          if (tease) reel.classList.add(`tease-${tease}`);
          drumroll(0.42);
          await sleep(430);
          await Promise.all([
            leftC.animate([{ transform: "translateX(0%)" }, { transform: "translateX(-105%)" }], { duration: 320, easing: "cubic-bezier(.22, 1.15, .36, 1)" }).finished,
            rightC.animate([{ transform: "translateX(0%)" }, { transform: "translateX(105%)" }], { duration: 320, easing: "cubic-bezier(.22, 1.15, .36, 1)" }).finished,
          ]);
          leftC.remove();
          rightC.remove();
          kickReel();
          break;
        }
        case "freeze": {
          // Ice age: frost creeps over the decoy, cracks, then shatters into shards on the winner.
          const cur = await landDecoy();
          reel.classList.remove("entering", "tick-kick");
          const ice = overlayEl("reel-ice", `<svg viewBox="0 0 312 66" preserveAspectRatio="none"><path d="M150 0 161 21 146 35 158 66M161 21 196 16 232 29M146 35 108 41 74 30M158 49 192 55M196 16 214 0"/></svg>`);
          [2400, 2900, 3400, 2700, 3800].forEach((f, i) => beep(f, i * 0.07, 0.12, 0.07, "sine"));
          await ice.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 440, easing: "ease-out", fill: "forwards" }).finished;
          await sleep(260);
          ice.classList.add("cracked");
          noiseBurst(0.1, { level: 0.3, cutoff: 2600, type: "highpass" });
          kickReel();
          await sleep(340);
          cur.replaceWith(makeSlot(winnerEntry));
          teaseNow();
          ice.remove();
          noiseBurst(0.3, { level: 0.32, cutoff: 3800, type: "highpass" });
          [3100, 2500, 3600, 2200].forEach((f, i) => beep(f, 0.02 + i * 0.04, 0.09, 0.1, "triangle"));
          const shards = [[0, 0, 50, 0], [50, 0, 100, 0], [100, 0, 100, 100], [100, 100, 50, 100], [50, 100, 0, 100], [0, 100, 0, 0]];
          await Promise.all(shards.map(([x1, y1, x2, y2], i) => {
            const sh = overlayEl("reel-ice shard");
            sh.style.clipPath = `polygon(${x1}% ${y1}%, ${x2}% ${y2}%, 50% 50%)`;
            const ang = Math.atan2((y1 + y2) / 2 - 50, (x1 + x2) / 2 - 50);
            return sh.animate([
              { transform: "none", opacity: 1 },
              { transform: `translate(${Math.cos(ang) * 110}px, ${Math.sin(ang) * 46}px) rotate(${(i % 2 ? 1 : -1) * (24 + i * 9)}deg)`, opacity: 0 },
            ], { duration: 440, easing: "cubic-bezier(.2, .7, .4, 1)", fill: "forwards" }).finished.then(() => sh.remove());
          }));
          kickReel();
          break;
        }
        case "balloon": {
          // The decoy gets tied to a balloon and floats off out of the top; the winner drifts down in her place.
          const cur = await landDecoy();
          reel.classList.add("unmasked");
          const b = Object.assign(document.createElement("span"), { className: "reel-balloon", textContent: "🎈" });
          b.style.left = `${faceX(cur) + 8}px`;
          cur.append(b);
          glide(320, 980, 0.32, { type: "sine", level: 0.2 }); // squeaky inflate
          await b.animate([{ transform: "translate(-50%, 0) scale(0)" }, { transform: "translate(-50%, 0) scale(1.15)", offset: 0.7 }, { transform: "translate(-50%, 0) scale(1)" }], { duration: 360, easing: "ease-out", fill: "forwards" }).finished;
          await sleep(160);
          glide(380, 1300, 0.7, { type: "sine", level: 0.14 });
          await cur.animate([
            { transform: "translate(0, 0)" },
            { transform: "translate(-6px, -30%)", offset: 0.35 },
            { transform: "translate(6px, -75%)", offset: 0.7 },
            { transform: "translate(-3px, -160%)" },
          ], { duration: 760, easing: "ease-in", fill: "forwards" }).finished;
          cur.remove();
          reel.classList.remove("unmasked");
          teaseNow();
          const w = makeSlot(winnerEntry);
          reel.append(w);
          beep(659, 0, 0.12, 0.22, "triangle");
          await w.animate([
            { transform: "translateY(-115%) rotate(-5deg)" },
            { transform: "translateY(-40%) rotate(4deg)", offset: 0.5 },
            { transform: "translateY(4%) rotate(-1.5deg)", offset: 0.82 },
            { transform: "translateY(0) rotate(0deg)" },
          ], { duration: 560, easing: "ease-out" }).finished;
          kickReel();
          break;
        }
        case "photobomb": {
          // Photobomb: the winner's face peeks in at one edge, ducks out, peeks in at the other, then shoves the decoy out.
          const cur = await landDecoy();
          for (const side of ["right", "left"]) {
            const p = Object.assign(document.createElement("img"), { className: `reel-peek ${side}`, alt: "", src: thumb("faces", winnerChara) });
            reel.append(p);
            const out = side === "right" ? "100%" : "-100%", peek = side === "right" ? "35%" : "-35%", r = side === "right" ? -16 : 16;
            beep(side === "right" ? 880 : 988, 0.08, 0.06, 0.2, "sine");
            beep(side === "right" ? 1175 : 1319, 0.15, 0.07, 0.16, "sine");
            await p.animate([
              { transform: `translate(${out}, -50%) rotate(${r}deg)` },
              { transform: `translate(${peek}, -50%) rotate(${r}deg)`, offset: 0.3 },
              { transform: `translate(${peek}, -50%) rotate(${r * 0.6}deg)`, offset: 0.68 },
              { transform: `translate(${out}, -50%) rotate(${r}deg)` },
            ], { duration: 720, easing: "ease-in-out" }).finished;
            p.remove();
            await sleep(110);
          }
          teaseNow();
          const w = makeSlot(winnerEntry);
          reel.append(w);
          glide(260, 760, 0.12, { type: "triangle", level: 0.26 });
          setTimeout(() => noiseBurst(0.06, { level: 0.24, cutoff: 900 }), 120); // bump
          await Promise.all([
            cur.animate([{ transform: "translateX(0)" }, { transform: "translateX(-110%) rotate(-6deg)", opacity: 0 }], { duration: 300, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" }).finished,
            w.animate([{ transform: "translateX(110%)" }, { transform: "translateX(-5%)", offset: 0.7 }, { transform: "translateX(0)" }], { duration: 360, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished,
          ]);
          cur.remove();
          kickReel();
          break;
        }
        case "jigsaw": {
          // Jigsaw: the winner assembles out of four pieces that fly in over the decoy, clicking into place.
          await landDecoy();
          const quads = [["inset(0 50% 50% 0)", -110, -50, -28], ["inset(0 0 50% 50%)", 110, -50, 24], ["inset(50% 0 0 50%)", 110, 50, -30], ["inset(50% 50% 0 0)", -110, 50, 20]];
          for (const [k, [clip, x, y, r]] of quads.entries()) {
            const piece = makeSlot(winnerEntry);
            piece.classList.add("jig");
            piece.style.clipPath = clip;
            reel.append(piece);
            if (k === quads.length - 1) teaseNow();
            glide(500 + k * 90, 300 + k * 90, 0.12, { type: "sine", level: 0.14 });
            await piece.animate([{ transform: `translate(${x}px, ${y}px) rotate(${r}deg)`, opacity: 0 }, { transform: "none", opacity: 1 }],
                                { duration: 250, easing: "cubic-bezier(.22, 1.2, .36, 1)" }).finished;
            beep(760 + k * 130, 0, 0.05, 0.28, "triangle"); // click
            stepLamp(k);
            if (k === quads.length - 1) kickReel();
          }
          await sleep(140);
          reel.replaceChildren(makeSlot(winnerEntry));
          break;
        }
        case "liftoff": {
          // Mission control: a 3-2-1 countdown, then the decoy blasts off out of the top on a rocket flame.
          const cur = await landDecoy();
          reel.classList.remove("entering", "tick-kick");
          const count = overlayEl("reel-count");
          for (const n of ["3", "2", "1"]) {
            count.textContent = n;
            beep(n === "1" ? 880 : 660, 0, 0.1, 0.3, "square");
            count.animate([{ transform: "translateY(-50%) scale(1.7)", opacity: 0 }, { transform: "translateY(-50%) scale(1)", opacity: 1 }], { duration: 200, easing: "cubic-bezier(.2, 1.3, .3, 1)", fill: "forwards" });
            kickReel();
            await sleep(330);
          }
          count.remove();
          reel.classList.add("unmasked");
          const flame = Object.assign(document.createElement("span"), { className: "reel-flame", textContent: "🔥" });
          flame.style.left = `${faceX(cur)}px`;
          cur.append(flame);
          rumbleSound(0.6);
          glide(180, 900, 0.6, { type: "sawtooth", level: 0.1, cutoff: 1400 });
          await cur.animate([
            { transform: "translateY(0)" },
            { transform: "translate(-2px, 3%)", offset: 0.15 },
            { transform: "translate(2px, -6%)", offset: 0.3 },
            { transform: "translateY(-170%)" },
          ], { duration: 620, easing: "cubic-bezier(.55, 0, .9, .4)", fill: "forwards" }).finished;
          cur.remove();
          reel.classList.remove("unmasked");
          teaseNow();
          const w = makeSlot(winnerEntry);
          reel.append(w);
          [784, 988, 1175].forEach((f, i) => beep(f, i * 0.06, 0.12, 0.2, "triangle"));
          await w.animate([{ transform: "translateY(110%)" }, { transform: "translateY(-8%)", offset: 0.7 }, { transform: "translateY(0)" }], { duration: 380, easing: "cubic-bezier(.22, 1.2, .36, 1)" }).finished;
          kickReel();
          break;
        }
        case "magic": {
          // Magic act: a top hat drops over the decoy, sparkles twinkle, and the hat lifts on the winner.
          const cur = await landDecoy();
          const hat = overlayEl("reel-hat", "🎩");
          hat.style.left = `${faceX(cur)}px`;
          glide(700, 300, 0.26, { type: "sine", level: 0.16 });
          await hat.animate([{ transform: "translate(-50%, -170%)" }, { transform: "translate(-50%, -52%)" }], { duration: 280, easing: "cubic-bezier(.5, 0, .75, 0)", fill: "forwards" }).finished;
          noiseBurst(0.06, { level: 0.26, cutoff: 800 }); // thud
          cur.style.opacity = "0";
          kickReel();
          await sleep(120);
          const sparkles = [[-46, -14], [40, -18], [-30, 16], [52, 10], [0, -24], [-60, 4]].map(([dx, dy], i) => {
            const s = overlayEl("reel-sparkle", "✨");
            s.style.left = `${faceX(cur) + dx}px`;
            s.style.top = `calc(50% + ${dy}px)`;
            s.animate([{ transform: "translate(-50%, -50%) scale(0) rotate(0deg)", opacity: 0 }, { transform: "translate(-50%, -50%) scale(1.1) rotate(90deg)", opacity: 1, offset: 0.4 }, { transform: "translate(-50%, -50%) scale(0) rotate(180deg)", opacity: 0 }],
                      { duration: 460, delay: i * 70, easing: "ease-out", fill: "both" });
            return s;
          });
          [1047, 1319, 1568, 2093, 2637].forEach((f, i) => beep(f, i * 0.075, 0.16, 0.16, "sine"));
          await sleep(780);
          sparkles.forEach(s => s.remove());
          const w = makeSlot(winnerEntry);
          cur.replaceWith(w);
          teaseNow();
          glide(400, 1200, 0.2, { type: "triangle", level: 0.22 });
          await Promise.all([
            hat.animate([{ transform: "translate(-50%, -52%)" }, { transform: "translate(-50%, -180%) rotate(-18deg)" }], { duration: 320, easing: "cubic-bezier(.3, .7, .4, 1)", fill: "forwards" }).finished,
            w.animate([{ transform: "scale(.8)", opacity: 0 }, { transform: "scale(1.06)", opacity: 1, offset: 0.65 }, { transform: "scale(1)" }], { duration: 340, easing: "ease-out" }).finished,
          ]);
          hat.remove();
          kickReel();
          break;
        }
        case "shellgame": {
          // Shell game: the winner hides under one of three cups, they shuffle, the first lift is a decoy, the second is her.
          await landDecoy(decoys[0], 290, 240);
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("shell", "unmasked");
          const X = [-78, 0, 78];
          const cups = [decoys[1], winnerEntry, decoys[2]].map((entry, i) => {
            const el = document.createElement("div");
            el.className = "shell-cup";
            el.innerHTML = `<img alt=""><i></i>`;
            el.querySelector("img").src = thumb("faces", entry[0]);
            el.style.transform = `translateX(${X[i]}px)`;
            return { el, at: i, entry, cup: el.querySelector("i") };
          });
          reel.replaceChildren(...cups.map(c => c.el));
          const lift = (c, up) => c.cup.animate([{ transform: `translateY(${up ? 0 : -44}px)` }, { transform: `translateY(${up ? -44 : 0}px)` }], { duration: 200, easing: "cubic-bezier(.3, .7, .4, 1)", fill: "forwards" }).finished;
          for (const c of cups) c.cup.animate([{ transform: "translateY(-44px)" }], { duration: 0, fill: "forwards" });
          await sleep(420); // a look at where she is
          await Promise.all(cups.map(c => lift(c, false)));
          noiseBurst(0.05, { level: 0.2, cutoff: 900 });
          const swaps = [[0, 1], [1, 2], [0, 2], [0, 1], [1, 2], [0, 1]];
          for (const [k, [a, b]] of swaps.entries()) {
            const ca = cups.find(c => c.at === a), cb = cups.find(c => c.at === b), ms = 210 - k * 14;
            glide(300 + k * 40, 520 + k * 40, ms / 1000, { type: "sine", level: 0.12 });
            await Promise.all([
              ca.el.animate([{ transform: `translateX(${X[a]}px)` }, { transform: `translate(${(X[a] + X[b]) / 2}px, -9px)` }, { transform: `translateX(${X[b]}px)` }], { duration: ms, easing: "ease-in-out", fill: "forwards" }).finished,
              cb.el.animate([{ transform: `translateX(${X[b]}px)` }, { transform: `translate(${(X[a] + X[b]) / 2}px, 9px)` }, { transform: `translateX(${X[a]}px)` }], { duration: ms, easing: "ease-in-out", fill: "forwards" }).finished,
            ]);
            [ca.at, cb.at] = [b, a];
            stepLamp(k);
          }
          await sleep(220);
          const right = cups.find(c => c.entry === winnerEntry);
          const wrong = cups.find(c => c !== right && c.at === 1) ?? cups.find(c => c !== right);
          await lift(wrong, true);
          beep(150, 0, 0.18, 0.26, "sawtooth"); // nope
          await sleep(380);
          await lift(wrong, false);
          await sleep(120);
          teaseNow();
          await lift(right, true);
          [988, 1319].forEach((f, i) => beep(f, i * 0.08, 0.16, 0.28, "triangle"));
          await sleep(360);
          reel.classList.remove("shell", "unmasked");
          const w = makeSlot(winnerEntry);
          reel.replaceChildren(w);
          await w.animate([{ transform: "scale(.85)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished;
          kickReel();
          break;
        }
        case "channel": {
          // Channel surfing: an on-screen channel number and a burst of static between each, until channel 7 has her.
          await landDecoy(decoys[0], 290, 260);
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("tv");
          const osd = overlayEl("reel-osd");
          osd.textContent = "CH 02";
          const snow = overlayEl("reel-static");
          await sleep(240);
          for (const [entry, ch, hold] of [[decoys[1], 3, 300], [decoys[2], 4, 320], [decoys[3], 5, 440], [winnerEntry, 7, 420]]) {
            if (!rm()) snow.classList.add("on");
            noiseBurst(0.13, { level: 0.22, cutoff: 5000, type: "highpass" });
            await sleep(120);
            reel.querySelectorAll(".slot").forEach(el => el.remove());
            reel.prepend(makeSlot(entry));
            osd.textContent = `CH ${String(ch).padStart(2, "0")}`;
            beep(1600, 0, 0.03, 0.12, "square");
            snow.classList.remove("on");
            if (entry === winnerEntry) teaseNow();
            stepLamp(ch);
            await sleep(hold);
          }
          osd.remove();
          snow.remove();
          reel.classList.remove("tv");
          kickReel();
          break;
        }
        case "snooze": {
          // Nap time: the reel nods off on a decoy (z z Z), an alarm clock rings, and it jolts awake onto the winner.
          await landDecoy();
          reel.classList.remove("entering", "tick-kick");
          const droop = reel.animate([{ transform: "translate(-50%, -50%) rotate(0deg)" }, { transform: "translate(-50%, calc(-50% + 4px)) rotate(4deg)" }],
                                     { duration: 1000, easing: "ease-in-out", fill: "forwards" });
          for (let z = 0; z < 3; z++) {
            const zz = overlayEl("reel-z", z === 2 ? "Z" : "z");
            zz.style.right = `${16 + z * 15}px`;
            zz.animate([{ transform: "translateY(10px) scale(.6)", opacity: 0 }, { transform: "translateY(-4px) scale(1)", opacity: 1, offset: 0.4 }, { transform: "translateY(-26px) scale(1.25)", opacity: 0 }],
                       { duration: 900, easing: "ease-out", fill: "forwards" }).finished.then(() => zz.remove());
            glide(z % 2 ? 150 : 190, z % 2 ? 200 : 130, 0.34, { type: "sine", level: 0.2 }); // snore
            await sleep(340);
          }
          await droop.finished;
          await sleep(180);
          const clock = overlayEl("reel-alarm", "⏰");
          for (let k = 0; k < 9; k++) beep(k % 2 ? 2100 : 1760, k * 0.055, 0.045, 0.2, "square");
          if (rm()) {
            droop.cancel();
            await sleep(420);
          } else {
            clock.animate([{ transform: "translateY(-50%) rotate(-16deg)" }, { transform: "translateY(-50%) rotate(16deg)" }], { duration: 55, iterations: 9, direction: "alternate" });
            droop.cancel();
            await reel.animate([
              { transform: "translate(-50%, calc(-50% + 4px)) rotate(4deg)" },
              { transform: "translate(-50%, calc(-50% - 7px)) rotate(-2deg)", offset: 0.3 },
              { transform: "translate(-50%, -50%) rotate(0deg)" },
            ], { duration: 480, easing: "cubic-bezier(.22, 1.4, .36, 1)" }).finished;
          }
          clock.remove();
          const wakeMs = rm() ? 240 : 90;
          spinTo(decoys[1], wakeMs);
          await sleep(wakeMs);
          teaseNow();
          spinTo(winnerEntry, 230);
          await sleep(240);
          kickReel();
          break;
        }
        case "lightning": {
          // Thunderstorm: the reel darkens, lightning strikes the decoy, she's left charred and crumbles away.
          const cur = await landDecoy();
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("storm");
          rumbleSound(0.6);
          await sleep(420);
          const bolt = overlayEl("reel-bolt", `<svg viewBox="0 0 30 66"><path d="M19 0 6 30h9L8 66 26 24h-9L24 0z"/></svg>`);
          bolt.style.left = `${faceX(cur)}px`;
          const flash = rm() ? null : overlayEl("reel-flash");
          noiseBurst(0.4, { level: 0.45, cutoff: 1800 });
          beep(70, 0, 0.42, 0.34, "sawtooth");
          flash?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing: "ease-out", fill: "forwards" });
          await bolt.animate([{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 80, fill: "forwards" }).finished;
          cur.classList.add("charred");
          kickReel();
          await sleep(240);
          bolt.remove();
          noiseBurst(0.4, { level: 0.14, cutoff: 1200 }); // crumble
          await cur.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(35%) scale(.92)", opacity: 0, filter: "brightness(.1) blur(3px)" }], { duration: 420, easing: "ease-in", fill: "forwards" }).finished;
          cur.remove();
          reel.classList.remove("storm");
          teaseNow();
          const w = makeSlot(winnerEntry);
          reel.prepend(w);
          flash?.animate([{ opacity: 0.7 }, { opacity: 0 }], { duration: 320, easing: "ease-out", fill: "forwards" }).finished.then(() => flash.remove());
          [880, 1319].forEach((f, i) => beep(f, i * 0.07, 0.16, 0.26, "sine"));
          await w.animate([{ transform: "scale(.88)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 260, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished;
          kickReel();
          break;
        }
        case "pixel": {
          // 8-bit: the decoy pixelates down to a few big blocks, and the blocks sharpen back up as the winner.
          const cur = await landDecoy();
          const img = cur.querySelector("img"), span = cur.querySelector("span");
          const won = await loadImg(thumb("faces", winnerChara));
          if (!img?.naturalWidth || !won.naturalWidth) { // a portrait that didn't load: just land
            reel.replaceChildren(makeSlot(winnerEntry));
            teaseNow();
            break;
          }
          const cv = Object.assign(document.createElement("canvas"), { className: "reel-pixel" });
          const g = cv.getContext("2d");
          const draw = (src, n) => {
            cv.width = cv.height = n;
            const side = Math.min(src.naturalWidth, src.naturalHeight);
            g.drawImage(src, (src.naturalWidth - side) / 2, 0, side, side, 0, 0, n, n); // as the img's cover, top
          };
          draw(img, 40);
          img.replaceWith(cv);
          const steps = [[img, 20], [img, 10], [img, 5], [img, 3], [won, 3], [won, 5], [won, 10], [won, 20]];
          for (const [k, [src, n]] of steps.entries()) {
            draw(src, n);
            if (span && src === won && span.textContent !== winnerName) span.textContent = winnerName;
            beep(k < 4 ? 880 - k * 140 : 320 + (k - 4) * 200, 0, 0.07, 0.2, "square");
            stepLamp(k);
            if (k === steps.length - 1) teaseNow();
            await sleep(k === 3 ? 220 : 110);
          }
          reel.replaceChildren(makeSlot(winnerEntry));
          [1047, 1319, 1568].forEach((f, i) => beep(f, i * 0.05, 0.08, 0.2, "square"));
          kickReel();
          break;
        }
        case "hiccup": {
          // Hiccups: it lands on the winner, then hics back to a decoy, hics back to her, and gulps it down.
          spinTo(winnerEntry, 340);
          await sleep(360);
          beep(784, 0, 0.14, 0.26, "triangle");
          beep(988, 0.07, 0.16, 0.22, "triangle");
          await sleep(420);
          const hic = async (entry, dir) => {
            const tag = overlayEl("reel-hic", "hic!");
            glide(500, 1000, 0.07, { type: "square", level: 0.18, cutoff: 1800 });
            reel.animate([{ transform: "translate(-50%, -50%)" }, { transform: "translate(-50%, calc(-50% - 9px)) scale(1.04)", offset: 0.35 }, { transform: "translate(-50%, -50%)" }],
                         { duration: 260, easing: "cubic-bezier(.3, 1.5, .5, 1)" });
            spinTo(entry, 150, dir);
            tag.animate([{ transform: "translateY(4px) scale(.6)", opacity: 0 }, { transform: "none", opacity: 1, offset: 0.3 }, { transform: "translateY(-10px)", opacity: 0 }],
                        { duration: 560, fill: "forwards" }).finished.then(() => tag.remove());
            await sleep(440);
          };
          await hic(decoys[0], -1);
          await hic(winnerEntry, 1);
          await sleep(180);
          glide(420, 200, 0.2, { type: "sine", level: 0.24 }); // gulp
          teaseNow();
          kickReel();
          break;
        }
        case "jackbox": {
          // Jack-in-the-box: the decoy is boxed up, the crank plays a little tune, and POP, the winner springs out.
          const cur = await landDecoy();
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("unmasked");
          const box = overlayEl("reel-jbox");
          box.style.left = `${faceX(cur)}px`;
          noiseBurst(0.05, { level: 0.2, cutoff: 900 });
          await Promise.all([
            box.animate([{ transform: "translate(-50%, 110%)" }, { transform: "translate(-50%, 0)" }], { duration: 220, easing: "cubic-bezier(.22, 1.2, .36, 1)", fill: "forwards" }).finished,
            cur.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: "forwards" }).finished,
          ]);
          const tune = [523, 587, 659, 523, 659, 784, 698, 880];
          for (const [k, f] of tune.entries()) {
            beep(f, 0, 0.16, 0.22, "sine");
            beep(f * 2, 0, 0.06, 0.06, "sine");
            beep(2400, 0, 0.008, 0.06, "square"); // crank click
            box.animate([{ transform: `translate(-50%, 0) rotate(${k % 2 ? 3 : -3}deg)` }, { transform: "translate(-50%, 0)" }], { duration: 140 });
            stepLamp(k);
            await sleep(k === tune.length - 1 ? 260 : 135);
          }
          cur.remove();
          noiseBurst(0.08, { level: 0.3, cutoff: 2500 }); // POP
          glide(260, 1250, 0.22, { type: "triangle", level: 0.28 });
          teaseNow();
          const w = makeSlot(winnerEntry);
          w.style.transformOrigin = "50% 100%";
          reel.insertBefore(w, box);
          await Promise.all([
            box.animate([{ transform: "translate(-50%, 0)" }, { transform: "translate(-50%, 120%) rotate(10deg)" }], { duration: 300, easing: "ease-in", fill: "forwards" }).finished,
            w.animate([
              { transform: "translateY(60%) scaleY(.2)" },
              { transform: "translateY(-14%) scaleY(1.18)", offset: 0.4 },
              { transform: "translateY(5%) scaleY(.9)", offset: 0.65 },
              { transform: "translateY(-2%) scaleY(1.04)", offset: 0.85 },
              { transform: "none" },
            ], { duration: 560, easing: "ease-out" }).finished,
          ]);
          box.remove();
          w.style.transformOrigin = "";
          reel.classList.remove("unmasked");
          kickReel();
          break;
        }
        case "xray": {
          // X-ray scan: a scanner line sweeps the decoy and shows who's really underneath: the winner, in x-ray.
          const cur = await landDecoy();
          reel.classList.remove("entering", "tick-kick");
          const ghost = makeSlot(winnerEntry);
          ghost.classList.add("xray-ghost");
          reel.append(ghost);
          const bar = overlayEl("reel-scan");
          glide(180, 260, 0.9, { type: "sawtooth", level: 0.08, cutoff: 700 }); // hum
          const sweep = 860;
          ghost.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)" }], { duration: sweep, easing: "linear", fill: "forwards" });
          for (let k = 0; k < 4; k++) beep(1500, k * 0.2, 0.03, 0.08, "sine");
          await bar.animate([{ left: "0%" }, { left: "100%" }], { duration: sweep, easing: "linear", fill: "forwards" }).finished;
          bar.remove();
          cur.remove();
          [1319, 1319].forEach((f, i) => beep(f, i * 0.12, 0.08, 0.24, "square")); // match
          await sleep(320);
          if (!rm()) {
            const flash = overlayEl("reel-flash");
            flash.animate([{ opacity: 0.8 }, { opacity: 0 }], { duration: 300, easing: "ease-out", fill: "forwards" }).finished.then(() => flash.remove());
          }
          ghost.getAnimations().forEach(a => a.cancel());
          ghost.classList.remove("xray-ghost");
          teaseNow();
          kickReel();
          break;
        }
        case "taffy": {
          // Taffy pull: the decoy stretches wider and wider until she snaps in two, and the winner springs back into shape.
          const cur = await landDecoy();
          glide(170, 540, 0.62, { type: "sawtooth", level: 0.12, cutoff: 900 }); // stretch
          await cur.animate([
            { transform: "scaleX(1)" },
            { transform: "scaleX(1.5) skewX(-6deg)", offset: 0.4 },
            { transform: "scaleX(1.35) skewX(4deg)", offset: 0.6 },
            { transform: "scaleX(2.3) scaleY(.8)" },
          ], { duration: 640, easing: "ease-in", fill: "forwards" }).finished;
          noiseBurst(0.05, { level: 0.36, cutoff: 3000, type: "highpass" }); // snap!
          beep(1200, 0, 0.05, 0.28, "square");
          const right = cur.cloneNode(true);
          cur.style.clipPath = "inset(0 50% 0 0)";
          right.style.clipPath = "inset(0 0 0 50%)";
          reel.append(right);
          const w = makeSlot(winnerEntry);
          reel.append(w);
          teaseNow();
          glide(260, 780, 0.22, { type: "triangle", level: 0.26 }); // boing
          const split = to => [{ transform: "scaleX(2.3) scaleY(.8)", opacity: 1 }, { transform: `translateX(${to}) scaleX(.6)`, opacity: 0 }];
          await Promise.all([
            cur.animate(split("-90%"), { duration: 300, easing: "cubic-bezier(.2, .8, .3, 1)", fill: "forwards" }).finished,
            right.animate(split("90%"), { duration: 300, easing: "cubic-bezier(.2, .8, .3, 1)", fill: "forwards" }).finished,
            w.animate([{ transform: "scaleX(.15)", opacity: 0 }, { transform: "scaleX(1.18) scaleY(.92)", opacity: 1, offset: 0.55 }, { transform: "scaleX(.95) scaleY(1.04)", offset: 0.8 }, { transform: "none" }],
                      { duration: 480, easing: "ease-out" }).finished,
          ]);
          cur.remove();
          right.remove();
          kickReel();
          break;
        }
        case "poll": {
          // Live poll: the decoy and the winner go head to head, the decoy leads most of the count, the winner edges it.
          await landDecoy();
          reel.classList.remove("entering", "tick-kick");
          reel.classList.add("unmasked");
          const poll = overlayEl("reel-poll");
          const row = ([id, name]) => {
            const r = document.createElement("div");
            r.className = "poll-row";
            const bar = document.createElement("i"), pc = document.createElement("em");
            r.append(Object.assign(document.createElement("img"), { alt: "", src: thumb("faces", id) }), Object.assign(document.createElement("b"), { textContent: name }), bar, pc);
            poll.append(r);
            return { r, bar, pc };
          };
          const A = row(decoys[0]), B = row(winnerEntry);
          const counts = [[0, 0], [14, 9], [29, 18], [41, 30], [55, 37], [61, 39], [57, 43], [52, 48], [50, 50], [49, 51]];
          for (const [k, [a, b]] of counts.entries()) {
            A.bar.style.setProperty("--p", a / 100);
            B.bar.style.setProperty("--p", b / 100);
            A.pc.textContent = `${a}%`;
            B.pc.textContent = `${b}%`;
            beep(600 + k * 45, 0, 0.03, 0.14, "triangle");
            if (k === 8) creakSound();
            stepLamp(k);
            await sleep(k < 5 ? 110 : k < 8 ? 200 : 320);
          }
          B.r.classList.add("won");
          A.r.classList.add("lost");
          [988, 1319].forEach((f, i) => beep(f, i * 0.08, 0.16, 0.28, "triangle"));
          await sleep(480);
          poll.remove();
          reel.classList.remove("unmasked");
          teaseNow();
          const w = makeSlot(winnerEntry);
          reel.replaceChildren(w);
          await w.animate([{ transform: "scale(.85)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.22, 1.3, .36, 1)" }).finished;
          kickReel();
          break;
        }
        default: {
          spinTo(winnerEntry, 400);
          if (tease) reel.classList.add(`tease-${tease}`);
          await sleep(400);
          break;
        }
      }
    }

    resetReelFx();
    reel.classList.add("landed");
    const landNotes = tease === "rainbow" ? [784, 988, 1175, 1568, 1976, 2349]
      : tease === "gold" ? [784, 988, 1175, 1480, 1760]
      : [784, 988, 1175, 1568];
    landNotes.forEach((f, i) => beep(f, i * 0.06, 0.55, tease ? 0.85 : 0.8));
    if (festive()) sleighBells({ noiseBurst, beep, ctx }, 0.04, 0.14, 6);
    return chosenFakeout;
  }

  return { runReelSpin, bells: (at, level, shakes) => sleighBells({ noiseBurst, beep, ctx }, at, level, shakes) };
}
