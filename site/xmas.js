// Christmas on Umadle. The season, by the roll's day (UTC, as everything else):
//   December 5-25      the festive stage (below) and festive share videos
//   December 5-13      the run-up: a roll's fakeout, when it gets one, is a Christmas one half the
//                      time (any of the 12, at random) and a usual one the other half (isRunUp)
//   December 14-25     the 12 days of Christmas, counting down to Christmas Day: every roll gets
//                      that day's Christmas fakeout, the same one for everyone (twelfthOf), and
//                      share videos dress up for it
//                      and the festive stage: snow, fairy lights and a hat on the jukebox, snowflake and
//                      bell notes, a snowy wash and sleigh bells (the snowflake button, top left)
// Nothing Christmassy happens on any other day: before the 5th or after Christmas Day. Outside the
// run-up the 12 fakeouts are NEVER in the random pool (fakeouts.js); in the 12 days a roll only gets
// its day's fakeoutOfDay. Test hosts can preview it with ?xmas (Christmas Day), ?xmas=<1-12> (that
// day of the 12) or ?xmas=runup (5 December), as seasonDay() works out.

// In the 12 days' order: 14 December's first, Christmas Day's (the presents) last.
export const XMAS_FAKEOUTS = ["advent", "snowball", "gingerbread", "snowglobe", "ornament", "snowpile",
                              "treestar", "jingle", "cracker", "stocking", "sleigh", "presents"];
export const XMAS_NAMES = {
  presents: "Present Swap", stocking: "Lump of Coal", cracker: "Christmas Cracker", snowball: "Snowball Fight",
  treestar: "Tree Topper", gingerbread: "Gingerbread", jingle: "Jingle Bells", snowglobe: "Snow Globe",
  ornament: "Bauble Drop", snowpile: "Snowed In", advent: "Advent Calendar", sleigh: "Santa's Sleigh",
};

// Which of the 12 days `day` (YYYY-MM-DD) is, 0 (14 Dec) to 11 (Christmas Day), or -1.
export function twelfthOf(day) {
  const d = +day.slice(8, 10);
  return day.slice(5, 7) === "12" && d >= 14 && d <= 25 ? d - 14 : -1;
}
// Which day of the whole season `day` is, 0 (5 Dec) to 20 (Christmas Day), or -1.
export function festiveDayOf(day) {
  const d = +day.slice(8, 10);
  return day.slice(5, 7) === "12" && d >= 5 && d <= 25 ? d - 5 : -1;
}
export const isFestive = day => festiveDayOf(day) >= 0;
// 5-13 December: fakeouts are Christmas ones half the time (RUNUP_XMAS_ODDS), at random.
export const isRunUp = day => isFestive(day) && twelfthOf(day) < 0;
export const RUNUP_XMAS_ODDS = 0.5;
// The Christmas fakeout everyone gets on `day`, or null outside the 12 days.
export const fakeoutOfDay = day => XMAS_FAKEOUTS[twelfthOf(day)] ?? null;

// The day the season is worked out from: today, unless a test host asks for a pretend one.
export function seasonDay(today, testHost, params) {
  if (!testHost || !params.has("xmas")) return today;
  const v = params.get("xmas"), y = today.slice(0, 4);
  if (v === "runup") return `${y}-12-05`;
  const n = Math.min(12, Math.max(1, Math.round(+v) || 12));
  return `${y}-12-${13 + n}`;
}

// --- The 12 Christmas fakeouts, run from fakeouts.js's runReelSpin after its usual spin, with
// what they need from it (`h`): the reel, its helpers and sounds, the winner and the decoys. ---

// Sleigh bells: a quick shake of small high bells (filtered noise for the jingle, a few sine pings).
export function sleighBells({ noiseBurst, beep, ctx }, at = 0, level = 0.16, shakes = 4) {
  if (ctx.state !== "running") return;
  for (let k = 0; k < shakes; k++) {
    const t = at + k * 0.045 + Math.random() * 0.012;
    noiseBurst(0.05, { at: t, level: level * 0.8, cutoff: 6500, type: "highpass" });
    beep(2600 + Math.random() * 500, t, 0.08, level * 0.45, "sine");
    beep(3900 + Math.random() * 600, t + 0.004, 0.06, level * 0.3, "sine");
  }
}

export async function runXmasFakeout(kind, h) {
  const { reel, ctx, beep, glide, noiseBurst, sleep, kickReel, stepLamp, creakSound, makeSlot, landDecoy, overlayEl, faceX,
          thumb, winnerEntry, decoys, teaseNow, reducedMotion } = h;
  const rm = !!reducedMotion?.matches;
  const bells = (at, level, shakes) => sleighBells(h, at, level, shakes);
  const chime = (notes = [1047, 1319, 1568, 2093], gap = 0.07) => notes.forEach((f, i) => beep(f, i * gap, 0.18, 0.18, "sine"));
  const sad = () => { if (ctx.state !== "running") return; glide(392, 370, 0.22, { type: "sawtooth", level: 0.12, cutoff: 1200 }); glide(349, 262, 0.42, { type: "sawtooth", level: 0.12, delay: 0.24, cutoff: 1000 }); };
  const thud = () => noiseBurst(0.07, { level: 0.28, cutoff: 600 });
  const face = id => Object.assign(document.createElement("img"), { alt: "", src: thumb("faces", id) });
  const popIn = async w => {
    const frames = rm ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ transform: "scale(.8)", opacity: 0 }, { transform: "scale(1.06)", opacity: 1, offset: 0.65 }, { transform: "none" }];
    await w.animate(frames, { duration: 300, easing: "ease-out" }).finished;
    kickReel();
  };
  const finish = async (extra) => {
    const w = makeSlot(winnerEntry);
    if (extra) w.append(extra);
    reel.replaceChildren(w);
    await popIn(w);
  };

  switch (kind) {
    case "presents": {
      // Two presents drop in. The first holds a decoy (a sad trombone), the second holds the winner.
      await landDecoy(decoys[0], 280, 240);
      reel.classList.add("unmasked");
      const wrap = overlayEl("xm-gifts");
      const gifts = [decoys[1], winnerEntry].map(([id], k) => {
        const g = document.createElement("div");
        g.className = `xm-gift g${k}`;
        g.innerHTML = `<i class="box"></i><i class="lid"></i>`;
        g.prepend(face(id));
        wrap.append(g);
        return g;
      });
      gifts.forEach((g, k) => g.animate([{ transform: "translateY(-130%)" }, { transform: "translateY(5%)", offset: 0.75 }, { transform: "none" }],
                                        { duration: 320, delay: k * 140, easing: "ease-in", fill: "backwards" }));
      thud(); setTimeout(thud, 140);
      await sleep(560);
      const open = async (g, good) => {
        noiseBurst(0.18, { level: 0.2, cutoff: 3500, type: "highpass" }); // paper tearing
        g.querySelector(".lid").animate([{ transform: "none" }, { transform: `translate(${good ? 14 : -14}px, -34px) rotate(${good ? 28 : -28}deg)`, opacity: 0 }],
                                        { duration: 320, easing: "cubic-bezier(.3, .7, .4, 1)", fill: "forwards" });
        await g.querySelector("img").animate([{ transform: "translateY(0)" }, { transform: "translateY(-30px) scale(1.12)", offset: 0.7 }, { transform: "translateY(-26px)" }],
                                             { duration: 340, easing: "ease-out", fill: "forwards" }).finished;
      };
      await open(gifts[0], false);
      sad();
      await gifts[0].animate([{ transform: "none" }, { transform: "rotate(-6deg)" }, { transform: "rotate(5deg)" }, { transform: "none", opacity: 0.4 }],
                             { duration: 520, fill: "forwards" }).finished;
      teaseNow();
      await open(gifts[1], true);
      chime();
      bells(0.05);
      await sleep(320);
      wrap.remove();
      reel.classList.remove("unmasked");
      await finish();
      break;
    }
    case "stocking": {
      // A stocking on the decoy: a rummage pulls out a lump of coal, the next one pulls out the winner.
      const cur = await landDecoy();
      reel.classList.add("unmasked");
      const sock = overlayEl("xm-stocking", "<i></i>");
      sock.style.left = `${faceX(cur)}px`;
      glide(700, 300, 0.24, { type: "sine", level: 0.14 });
      await sock.animate([{ transform: "translate(-50%, -150%)" }, { transform: "translate(-50%, 0)" }], { duration: 260, easing: "cubic-bezier(.5, 0, .75, 0)", fill: "forwards" }).finished;
      cur.querySelector("img").style.opacity = "0";
      thud();
      const rummage = () => {
        for (let k = 0; k < 4; k++) noiseBurst(0.05, { at: k * 0.08, level: 0.12, cutoff: 2400 });
        if (rm) return sleep(320);
        return sock.animate([{ transform: "translate(-50%, 0) rotate(0)" }, { transform: "translate(-50%, 0) rotate(-9deg)" }, { transform: "translate(-50%, 0) rotate(8deg)" },
                             { transform: "translate(-50%, 0) rotate(-5deg)" }, { transform: "translate(-50%, 0) rotate(0)" }], { duration: 380 }).finished;
      };
      const pull = async ([id], coal) => {
        const f = face(id);
        f.className = "xm-pulled" + (coal ? " coal" : "");
        sock.append(f);
        glide(300, 900, 0.18, { type: "triangle", level: 0.2 });
        await f.animate([{ transform: "translate(-50%, 30px) scale(.6)" }, { transform: "translate(-50%, -22px) scale(1)" }], { duration: 280, easing: "cubic-bezier(.22, 1.3, .36, 1)", fill: "forwards" }).finished;
        return f;
      };
      await rummage();
      const coal = await pull(decoys[0], true);
      sad();
      const tag = overlayEl("xm-coal-tag");
      tag.textContent = "Coal!";
      tag.style.left = `${faceX(cur) + 34}px`;
      await sleep(560);
      tag.remove();
      await coal.animate([{ transform: "translate(-50%, -22px)" }, { transform: "translate(-50%, 70px) rotate(40deg)", opacity: 0 }], { duration: 300, easing: "ease-in", fill: "forwards" }).finished;
      thud();
      await rummage();
      teaseNow();
      await pull(winnerEntry, false);
      chime([1319, 1568, 2093]);
      bells(0.04, 0.14);
      await sleep(380);
      sock.remove();
      reel.classList.remove("unmasked");
      await finish();
      break;
    }
    case "cracker": {
      // A Christmas cracker over the decoy: tug, tug, BANG, and the winner's in the middle in a paper crown.
      await landDecoy();
      const cr = overlayEl("xm-cracker", `<i class="half l"></i><i class="half r"></i>`);
      const [l, r] = cr.querySelectorAll(".half");
      await cr.animate([{ transform: "scaleX(.2)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 220, easing: "ease-out", fill: "forwards" }).finished;
      for (let k = 0; k < 3; k++) {
        creakSound();
        const d = 6 + k * 4;
        await Promise.all([l.animate([{ transform: "none" }, { transform: `translateX(-${d}px)` }, { transform: "none" }], { duration: 260, easing: "ease-in-out" }).finished,
                           r.animate([{ transform: "none" }, { transform: `translateX(${d}px)` }, { transform: "none" }], { duration: 260, easing: "ease-in-out" }).finished]);
        stepLamp(k);
        await sleep(90);
      }
      // BANG
      noiseBurst(0.16, { level: 0.5, cutoff: 2600 });
      beep(90, 0, 0.18, 0.4, "square");
      const flash = rm ? null : overlayEl("reel-flash");
      flash?.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: 260, fill: "forwards" });
      teaseNow();
      const crown = document.createElement("i");
      crown.className = "xm-crown";
      const w = makeSlot(winnerEntry);
      reel.prepend(w);
      for (const el of [...reel.children]) if (el.classList.contains("slot") && el !== w) el.remove();
      await Promise.all([
        l.animate([{ transform: "none" }, { transform: "translateX(-190px) rotate(-35deg)", opacity: 0 }], { duration: 380, easing: "cubic-bezier(.2, .8, .3, 1)", fill: "forwards" }).finished,
        r.animate([{ transform: "none" }, { transform: "translateX(190px) rotate(35deg)", opacity: 0 }], { duration: 380, easing: "cubic-bezier(.2, .8, .3, 1)", fill: "forwards" }).finished,
        w.animate(rm ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: "scale(.6)", opacity: 0 }, { transform: "scale(1.08)", opacity: 1, offset: 0.6 }, { transform: "none" }], { duration: 380, easing: "ease-out" }).finished,
      ]);
      cr.remove();
      flash?.remove();
      crown.style.left = `${faceX(w)}px`;
      w.append(crown);
      chime([1568, 2093, 2637]);
      await crown.animate([{ transform: "translate(-50%, -40px) rotate(-20deg)" }, { transform: "translate(-50%, 2px) rotate(4deg)", offset: 0.75 }, { transform: "translate(-50%, 0) rotate(-6deg)" }],
                          { duration: 360, easing: "ease-in", fill: "forwards" }).finished;
      kickReel();
      break;
    }
    case "snowball": {
      // A snowball flies in, splats on the decoy and knocks her off; the winner slides in brushing it off.
      const cur = await landDecoy();
      reel.classList.add("unmasked");
      const x = faceX(cur), ball = overlayEl("xm-snowball");
      glide(900, 500, 0.3, { type: "sine", level: 0.08 }); // whoosh
      noiseBurst(0.3, { level: 0.08, cutoff: 1800, type: "highpass" });
      await ball.animate([{ left: `${reel.clientWidth + 12}px`, top: "4px" }, { left: `${(x + reel.clientWidth) / 2}px`, top: "-6px", offset: 0.45 }, { left: `${x}px`, top: "22px" }],
                         { duration: 360, easing: "linear", fill: "forwards" }).finished;
      ball.remove();
      noiseBurst(0.1, { level: 0.34, cutoff: 900 }); // splat
      const splat = document.createElement("i");
      splat.className = "xm-splat";
      splat.style.left = `${x}px`;
      cur.append(splat);
      splat.animate([{ transform: "translate(-50%, -50%) scale(.3)" }, { transform: "translate(-50%, -50%) scale(1)" }], { duration: 120, easing: "ease-out", fill: "forwards" });
      kickReel();
      await sleep(380);
      sad();
      teaseNow();
      const w = makeSlot(winnerEntry);
      reel.append(w);
      await Promise.all([
        cur.animate([{ transform: "none" }, { transform: "translateX(-20px) rotate(-8deg)", offset: 0.3 }, { transform: "translate(-120%, 30%) rotate(-40deg)", opacity: 0 }],
                    { duration: 480, easing: "ease-in", fill: "forwards" }).finished,
        w.animate([{ transform: "translateX(110%)" }, { transform: "translateX(-5%)", offset: 0.75 }, { transform: "none" }], { duration: 420, delay: 160, easing: "cubic-bezier(.22, 1.2, .36, 1)", fill: "backwards" }).finished,
      ]);
      cur.remove();
      reel.classList.remove("unmasked");
      bells(0, 0.12, 3);
      if (!rm) await w.animate([{ transform: "rotate(0)" }, { transform: "rotate(-4deg)" }, { transform: "rotate(4deg)" }, { transform: "rotate(0)" }], { duration: 260 }).finished; // shakes the snow off
      kickReel();
      break;
    }
    case "treestar": {
      // A Christmas tree grows over the decoy, decoys hang on it as baubles, and the star on top is the winner.
      const cur = await landDecoy();
      const x = faceX(cur), tree = overlayEl("xm-tree", `<i class="cone"></i><i class="trunk"></i>`);
      tree.style.left = `${x}px`;
      glide(200, 600, 0.4, { type: "triangle", level: 0.12 });
      await tree.animate([{ transform: "translateX(-50%) scaleY(0)" }, { transform: "translateX(-50%) scaleY(1.06)", offset: 0.8 }, { transform: "translateX(-50%)" }],
                         { duration: 420, easing: "ease-out", fill: "forwards" }).finished;
      cur.querySelector("img").style.opacity = "0";
      for (const [k, [id]] of decoys.slice(1, 4).entries()) {
        const b = face(id);
        b.className = `xm-bauble-face b${k}`;
        tree.append(b);
        b.animate([{ transform: "scale(0)" }, { transform: "scale(1.2)", offset: 0.7 }, { transform: "scale(1)" }], { duration: 200, easing: "ease-out", fill: "backwards" });
        beep(1319 + k * 330, 0, 0.1, 0.16, "sine");
        stepLamp(k);
        await sleep(170);
      }
      const star = document.createElement("div");
      star.className = "xm-topper";
      star.append(face(winnerEntry[0]));
      tree.append(star);
      teaseNow();
      [1568, 1976, 2349, 3136].forEach((f, i) => beep(f, i * 0.06, 0.24, 0.16, "sine"));
      await star.animate([{ transform: "translateX(-50%) scale(0) rotate(-180deg)" }, { transform: "translateX(-50%) scale(1.2) rotate(10deg)", offset: 0.7 }, { transform: "translateX(-50%)" }],
                         { duration: 420, easing: "ease-out", fill: "forwards" }).finished;
      star.classList.add("lit");
      await sleep(420);
      bells(0, 0.14);
      await tree.animate([{ transform: "translateX(-50%)", opacity: 1 }, { transform: "translateX(-50%) scale(.6)", opacity: 0 }], { duration: 260, easing: "ease-in", fill: "forwards" }).finished;
      tree.remove();
      await finish();
      break;
    }
    case "gingerbread": {
      // The decoy comes out of the oven as gingerbread, gets two bites taken out of her, and crumbles away.
      const cur = await landDecoy();
      beep(1760, 0, 0.12, 0.2, "sine"); beep(1760, 0.18, 0.12, 0.2, "sine"); // oven timer
      cur.classList.add("xm-ginger");
      if (!rm) await cur.animate([{ filter: "none" }, { filter: "brightness(1.4)" }, { filter: "none" }], { duration: 320 }).finished;
      await sleep(260);
      const x = faceX(cur);
      for (const [k, [dx, dy]] of [[16, -12], [18, 10]].entries()) {
        const bite = document.createElement("i");
        bite.className = "xm-bite";
        bite.style.left = `${x + dx}px`;
        bite.style.top = `calc(50% + ${dy}px)`;
        cur.append(bite);
        noiseBurst(0.09, { level: 0.3, cutoff: 3000, type: "highpass" }); // crunch
        beep(220, 0.01, 0.06, 0.12, "square");
        bite.animate([{ transform: "translate(-50%, -50%) scale(0)" }, { transform: "translate(-50%, -50%) scale(1)" }], { duration: 90, fill: "forwards" });
        for (let c = 0; c < 4; c++) {
          const crumb = document.createElement("i");
          crumb.className = "xm-crumb";
          crumb.style.left = `${x + dx + (Math.random() - 0.5) * 14}px`;
          crumb.style.top = `calc(50% + ${dy}px)`;
          cur.append(crumb);
          crumb.animate([{ transform: "translate(0, 0)" }, { transform: `translate(${(Math.random() - 0.5) * 20}px, 40px)`, opacity: 0 }], { duration: 420 + Math.random() * 160, easing: "ease-in", fill: "forwards" });
        }
        kickReel();
        await sleep(k ? 420 : 360);
      }
      sad();
      teaseNow();
      const w = makeSlot(winnerEntry);
      reel.prepend(w);
      await Promise.all([
        cur.animate([{ transform: "none" }, { transform: "translateY(90%) rotate(6deg)", opacity: 0 }], { duration: 380, easing: "ease-in", fill: "forwards" }).finished,
        w.animate([{ transform: "translateY(-100%)" }, { transform: "translateY(6%)", offset: 0.75 }, { transform: "none" }], { duration: 420, delay: 140, easing: "ease-out", fill: "backwards" }).finished,
      ]);
      cur.remove();
      chime();
      kickReel();
      break;
    }
    case "jingle": {
      // Jingle Bells: every note of the chorus's first line swaps her, and the last note lands on the winner.
      await landDecoy(decoys[0], 260, 180);
      reel.classList.add("unmasked");
      const bellL = overlayEl("xm-bell l", "🔔"), bellR = overlayEl("xm-bell r", "🔔");
      const E = 659.25, G = 783.99, C = 523.25, D = 587.33, q = rm ? 240 : 175;
      const tune = [[E, 1], [E, 1], [E, 2], [E, 1], [E, 1], [E, 2], [E, 1], [G, 1], [C, 1.5], [D, 0.5], [E, 3]];
      let pickN = 1;
      for (const [k, [f, len]] of tune.entries()) {
        const last = k === tune.length - 1;
        beep(f, 0, len * q / 1000 * 0.9, 0.3, "triangle");
        beep(f * 2, 0, 0.06, 0.08, "sine");
        bells(0, last ? 0.16 : 0.08, last ? 5 : 2);
        if (!rm) for (const [b, s] of [[bellL, 1], [bellR, -1]])
          b.animate([{ transform: "rotate(0)" }, { transform: `rotate(${s * 26}deg)` }, { transform: "rotate(0)" }], { duration: Math.min(260, len * q) });
        if (last) teaseNow();
        const s = makeSlot(last ? winnerEntry : decoys[pickN++ % decoys.length]);
        for (const el of [...reel.children]) if (el.classList.contains("slot")) el.remove();
        reel.prepend(s);
        stepLamp(k);
        if (!rm) s.animate([{ transform: "scale(1.1)" }, { transform: "none" }], { duration: 120, easing: "ease-out" });
        if (len >= 2) kickReel();
        await sleep(len * q);
      }
      bellL.remove();
      bellR.remove();
      reel.classList.remove("unmasked");
      kickReel();
      break;
    }
    case "snowglobe": {
      // A snow globe over the decoy gets a good shake; when the snow settles it's the winner inside.
      const cur = await landDecoy();
      reel.classList.add("unmasked");
      const x = faceX(cur), globe = overlayEl("xm-globe", `<i class="glass"></i>`);
      globe.style.left = `${x}px`;
      const flakes = Array.from({ length: 18 }, () => {
        const f = document.createElement("i");
        f.className = "xm-gflake";
        f.style.left = `${8 + Math.random() * 40}px`;
        f.style.top = `${40 + Math.random() * 12}px`;
        globe.append(f);
        return f;
      });
      await globe.animate([{ transform: "translateX(-50%) scale(.3)", opacity: 0 }, { transform: "translateX(-50%) scale(1)", opacity: 1 }], { duration: 220, easing: "ease-out", fill: "forwards" }).finished;
      beep(2093, 0, 0.12, 0.12, "sine");
      const swirl = () => flakes.forEach(f => f.animate([{ transform: "translate(0, 0)" },
                                                        { transform: `translate(${(Math.random() - 0.5) * 40}px, ${-20 - Math.random() * 30}px)` },
                                                        { transform: `translate(${(Math.random() - 0.5) * 40}px, ${-10 - Math.random() * 30}px)` }],
                                                       { duration: 700, easing: "ease-out", fill: "forwards" }));
      swirl();
      if (rm) {
        bells(0, 0.08, 3);
        await sleep(420);
      } else {
        for (let k = 0; k < 4; k++) {
          noiseBurst(0.12, { level: 0.14, cutoff: 1400 });
          bells(0, 0.06, 2);
          await globe.animate([{ transform: "translateX(-50%) rotate(0)" }, { transform: `translateX(-50%) rotate(${k % 2 ? 14 : -14}deg)` }, { transform: "translateX(-50%) rotate(0)" }],
                              { duration: 170 }).finished;
        }
      }
      // The swap, behind the thickest of the snow.
      teaseNow();
      const w = makeSlot(winnerEntry);
      cur.replaceWith(w);
      [784, 988, 1175, 1568].forEach((f, i) => beep(f, i * 0.12, 0.3, 0.12, "sine"));
      flakes.forEach((f, i) => f.animate([{ transform: getComputedStyle(f).transform }, { transform: `translate(${(Math.random() - 0.5) * 30}px, 0)` }],
                                         { duration: 900 + i * 20, easing: "ease-in", fill: "forwards" }));
      await sleep(820);
      chime([1568, 2093]);
      await globe.animate([{ transform: "translateX(-50%)", opacity: 1 }, { transform: "translate(-50%, -60px)", opacity: 0 }], { duration: 300, easing: "ease-in", fill: "forwards" }).finished;
      globe.remove();
      reel.classList.remove("unmasked");
      kickReel();
      break;
    }
    case "ornament": {
      // The decoy hangs as a bauble, swings, the thread snaps and she shatters; the winner's bauble lowers in.
      const cur = await landDecoy();
      reel.classList.add("unmasked");
      const x = faceX(cur);
      const bauble = ([id]) => {
        const b = overlayEl("xm-ornament", `<i class="thread"></i><i class="cap"></i>`);
        b.append(face(id));
        b.style.left = `${x}px`;
        return b;
      };
      cur.querySelector("img").style.opacity = "0";
      const b1 = bauble(decoys[0]);
      await b1.animate([{ transform: "translateX(-50%) scale(.85)" }, { transform: "translateX(-50%)" }], { duration: 160, fill: "forwards" }).finished;
      for (const a of [16, -13, 9]) {
        creakSound();
        await b1.animate([{ transform: "translateX(-50%) rotate(0)" }, { transform: `translateX(-50%) rotate(${a}deg)` }, { transform: "translateX(-50%) rotate(0)" }],
                         { duration: 300, easing: "ease-in-out" }).finished;
      }
      beep(3200, 0, 0.04, 0.2, "square"); // the thread snaps
      b1.querySelector(".thread").remove();
      await b1.animate([{ transform: "translateX(-50%)" }, { transform: "translate(-50%, 60px)" }], { duration: 240, easing: "cubic-bezier(.5, 0, .9, .5)", fill: "forwards" }).finished;
      noiseBurst(0.22, { level: 0.3, cutoff: 5200, type: "highpass" }); // shatter
      [2637, 3136, 2349].forEach((f, i) => beep(f, i * 0.03, 0.08, 0.12, "triangle"));
      for (let k = 0; k < 7; k++) {
        const s = overlayEl("xm-shard");
        s.style.left = `${x}px`;
        const a = (k / 7) * Math.PI - Math.PI, d = 30 + Math.random() * 40;
        s.animate([{ transform: "translate(0, 0) rotate(0)", opacity: 1 }, { transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d * 0.6}px) rotate(${Math.random() * 360}deg)`, opacity: 0 }],
                  { duration: 420, easing: "ease-out", fill: "forwards" }).finished.then(() => s.remove());
      }
      b1.remove();
      sad();
      await sleep(380);
      teaseNow();
      cur.querySelector("span").textContent = winnerEntry[1];
      const b2 = bauble(winnerEntry);
      glide(1200, 600, 0.3, { type: "sine", level: 0.12 });
      await b2.animate([{ transform: "translate(-50%, -80px)" }, { transform: "translate(-50%, 4px)", offset: 0.8 }, { transform: "translateX(-50%)" }],
                       { duration: 420, easing: "ease-out", fill: "forwards" }).finished;
      chime();
      bells(0.05, 0.12);
      await sleep(260);
      b2.remove();
      await finish();
      reel.classList.remove("unmasked");
      break;
    }
    case "snowpile": {
      // Snow falls and piles up over the decoy until she's buried; then the drift slides off onto the winner.
      const cur = await landDecoy();
      reel.classList.add("unmasked");
      const fall = overlayEl("xm-fall");
      for (let k = 0; k < 16; k++) {
        const f = document.createElement("i");
        f.style.left = `${Math.random() * 100}%`;
        f.animate([{ transform: "translateY(-10px)" }, { transform: `translate(${(Math.random() - 0.5) * 16}px, 76px)` }],
                  { duration: 700 + Math.random() * 500, delay: Math.random() * 600, iterations: Infinity });
        fall.append(f);
      }
      const drift = overlayEl("xm-drift");
      noiseBurst(1.2, { level: 0.08, cutoff: 900 }); // a soft hush of snow
      await drift.animate([{ height: "0%" }, { height: "115%" }], { duration: 1200, easing: "cubic-bezier(.4, .1, .6, 1)", fill: "forwards" }).finished;
      fall.remove();
      cur.remove();
      teaseNow();
      reel.prepend(makeSlot(winnerEntry));
      await sleep(260);
      h.rumbleSound(0.4);
      if (!rm) await drift.animate([{ transform: "translateX(0)" }, { transform: "translateX(-3px)" }, { transform: "translateX(3px)" }, { transform: "translateX(0)" }], { duration: 300 }).finished;
      noiseBurst(0.4, { level: 0.2, cutoff: 1100 });
      await drift.animate([{ transform: "none" }, { transform: "translate(35%, 120%) rotate(10deg)" }], { duration: 420, easing: "cubic-bezier(.5, 0, .8, .6)", fill: "forwards" }).finished;
      drift.remove();
      reel.classList.remove("unmasked");
      chime();
      bells(0, 0.12);
      kickReel();
      break;
    }
    case "advent": {
      // An advent calendar: one door opens on the wrong uma, another on the winner.
      await landDecoy(decoys[0], 260, 160);
      reel.classList.add("unmasked");
      const cal = overlayEl("xm-advent");
      const nums = new Set();
      while (nums.size < 6) nums.add(1 + Math.floor(Math.random() * 24));
      const doors = [...nums].map((n, k) => {
        const d = document.createElement("div");
        d.className = `xm-door d${k % 2}`;
        d.innerHTML = `<i class="leaf"><b>${n}</b></i>`;
        cal.append(d);
        return d;
      });
      await cal.animate([{ opacity: 0, transform: "scale(.9)" }, { opacity: 1, transform: "none" }], { duration: 200, fill: "forwards" }).finished;
      const [wrong, right] = [1 + Math.floor(Math.random() * 2), 3 + Math.floor(Math.random() * 3)];
      const open = async (k, [id]) => {
        doors[k].prepend(face(id));
        creakSound();
        await doors[k].querySelector(".leaf").animate([{ transform: "perspective(120px) rotateY(0)" }, { transform: "perspective(120px) rotateY(-110deg)" }],
                                                      { duration: 360, easing: "ease-out", fill: "forwards" }).finished;
      };
      for (let k = 0; k < 3; k++) { doors[(k * 2) % 6].animate([{ transform: "none" }, { transform: "scale(1.08)" }, { transform: "none" }], { duration: 160 }); beep(880 + k * 110, 0, 0.05, 0.14, "triangle"); stepLamp(k); await sleep(170); }
      await open(wrong, decoys[1]);
      sad();
      doors[wrong].classList.add("wrong");
      await sleep(560);
      teaseNow();
      await open(right, winnerEntry);
      doors[right].classList.add("right");
      chime();
      bells(0.05, 0.12);
      await sleep(300);
      const r = doors[right].getBoundingClientRect(), box = reel.getBoundingClientRect();
      await cal.animate([{ transform: "none", opacity: 1 }, { transform: `translateX(${box.left + box.width / 2 - (r.left + r.width / 2)}px) scale(1.6)`, opacity: 0 }],
                        { duration: 300, easing: "ease-in", fill: "forwards" }).finished;
      cal.remove();
      reel.classList.remove("unmasked");
      await finish();
      break;
    }
    case "sleigh": {
      // Night falls, a chimney rises, Santa's sleigh flies over and drops the winner down it; up she pops.
      const cur = await landDecoy();
      reel.classList.add("xm-night");
      const x = faceX(cur), chimney = overlayEl("xm-chimney");
      chimney.style.left = `${x}px`;
      await chimney.animate([{ transform: "translate(-50%, 100%)" }, { transform: "translateX(-50%)" }], { duration: 260, easing: "ease-out", fill: "forwards" }).finished;
      thud();
      // The decoy climbs out of the chimney and away first.
      await cur.animate([{ transform: "none" }, { transform: "translateY(-120%)", opacity: 0 }], { duration: 300, easing: "ease-in", fill: "forwards" }).finished;
      sad();
      const sleigh = overlayEl("xm-sleigh", "🦌🦌🛷");
      const W = reel.clientWidth, fly = 1500;
      bells(0, 0.12, 3); bells(0.35, 0.12, 3); bells(0.7, 0.12, 3); bells(1.05, 0.12, 3);
      glide(500, 900, 1.2, { type: "sine", level: 0.06 });
      const flight = sleigh.animate([{ transform: `translateX(${W + 10}px)` }, { transform: "translateX(-110px)" }], { duration: fly, easing: "linear", fill: "forwards" });
      const dropAt = fly * (W + 10 - x + 30) / (W + 120); // when the sleigh is over the chimney
      await sleep(Math.max(0, dropAt));
      const gift = face(winnerEntry[0]);
      gift.className = "xm-drop";
      gift.style.left = `${x}px`;
      reel.insertBefore(gift, chimney);
      glide(1400, 300, 0.35, { type: "sine", level: 0.14 }); // whistle down
      await gift.animate([{ transform: "translate(-50%, -10px) scale(.6)" }, { transform: "translate(-50%, 40px) scale(.6)" }], { duration: 300, easing: "ease-in", fill: "forwards" }).finished;
      gift.remove();
      thud();
      const puff = overlayEl("xm-puff");
      puff.style.left = `${x}px`;
      puff.animate([{ transform: "translate(-50%, 0) scale(.4)", opacity: 0.9 }, { transform: "translate(-50%, -26px) scale(1.6)", opacity: 0 }], { duration: 520, easing: "ease-out", fill: "forwards" });
      await sleep(240);
      teaseNow();
      const w = makeSlot(winnerEntry);
      cur.remove();
      reel.insertBefore(w, chimney);
      glide(300, 1000, 0.2, { type: "triangle", level: 0.24 });
      await w.animate([{ transform: "translateY(70%)" }, { transform: "translateY(-8%)", offset: 0.7 }, { transform: "none" }], { duration: 360, easing: "ease-out" }).finished;
      await flight.finished;
      await chimney.animate([{ transform: "translateX(-50%)" }, { transform: "translate(-50%, 110%)" }], { duration: 220, easing: "ease-in", fill: "forwards" }).finished;
      chimney.remove();
      puff.remove();
      sleigh.remove();
      reel.classList.remove("xm-night");
      chime([1319, 1568, 1976, 2637]);
      kickReel();
      break;
    }
  }
}
