// Celebrations (and commiserations) for daily rolls in the top 15% or bottom 20%: a banner,
// something across the screen and a sound, growing at each rarer step. All drawn and synthesised
// here, nothing to download. Under reduced motion (html.reduce-motion: the OS setting or Settings'
// toggle) only the banner (fading) and the sound.

// Rarest first on each side, so the first match is the one: `at` is the share of rolls scoring
// this or better (top) or this or worse (bottom), as the score's "Top X%" label says.
export const TIERS = [
  { name: "godlike", top: true, at: 0.0001, title: "One in ten thousand!" },
  { name: "mythic", top: true, at: 0.001, title: "Mythic roll!" },
  { name: "legendary", top: true, at: 0.005, title: "Legendary roll!" },
  { name: "epic", top: true, at: 0.01, title: "Incredible roll!" },
  { name: "great", top: true, at: 0.025, title: "UMAzing roll!" },
  { name: "good", top: true, at: 0.05, title: "Great roll!" },
  { name: "nice", top: true, at: 0.10, title: "Nice roll!" },
  { name: "decent", top: true, at: 0.15, title: "Not bad!" },
  { name: "doomed", top: false, at: 0.001, title: "Rock bottom" },
  { name: "catastrophe", top: false, at: 0.01, title: "Catastrophe" },
  { name: "disaster", top: false, at: 0.02, title: "Disaster" },
  { name: "dreadful", top: false, at: 0.05, title: "Yikes" },
  { name: "cursed", top: false, at: 0.10, title: "Womp womp wommmp" },
  { name: "awful", top: false, at: 0.15, title: "Womp womp" },
  { name: "bad", top: false, at: 0.20, title: "Oof" },
];
export const tierOf = score => score ? TIERS.find(t => t.top === score.top && score.share <= t.at) ?? null : null;
const BY_NAME = Object.fromEntries(TIERS.map(t => [t.name, t]));
// As rare as `name` (a tier on the same side), or rarer.
const atLeast = (tier, name) => tier.top === BY_NAME[name].top && tier.at <= BY_NAME[name].at;

const CSS = `
#fx { position: fixed; inset: 0; z-index: 40; pointer-events: none; overflow: hidden; }
#fx .banner { position: absolute; left: 50%; top: 24%; z-index: 2; max-width: calc(100vw - 32px); text-align: center; white-space: nowrap;
              font: 700 clamp(28px, 7vw, 60px)/1.05 var(--display, "UmadleDisplay", system-ui, sans-serif); letter-spacing: .02em; text-transform: uppercase;
              filter: drop-shadow(0 3px 10px rgba(0,0,0,.18)); }
#fx .banner.mild { font-size: clamp(22px, 5vw, 40px); }
#fx .banner span { background: linear-gradient(90deg, #ff7eb3, #e0559a); -webkit-background-clip: text; background-clip: text; color: transparent; }
#fx .banner.gold span { background-image: linear-gradient(90deg, #f6c445, #ffe9a3, #f0a92b, #ffe9a3, #f6c445); background-size: 200% 100%;
                        animation: fx-slide 1.6s linear infinite; }
#fx .banner.rainbow span { background-image: linear-gradient(90deg, #ff4d6d, #ffa53b, #ffe14d, #4dd77a, #4dc3ff, #9d6bff, #ff4d6d);
                           background-size: 200% 100%; animation: fx-slide 1.1s linear infinite; }
#fx .banner.sad span { background: none; color: #8c93a0; }
#fx .banner.storm span { background: none; color: #56607a; }
#fx .banner.doom span { background: linear-gradient(180deg, #ff5a5a, #a11d1d); -webkit-background-clip: text; background-clip: text; color: transparent; }
#fx .banner.storm { filter: drop-shadow(0 3px 14px rgba(0,0,0,.45)); }
#fx .banner.doom { filter: drop-shadow(0 0 14px rgba(255,40,40,.55)) drop-shadow(0 3px 10px rgba(0,0,0,.6)); }
#fx .banner small { display: block; margin-top: 6px; font-size: .32em; font-weight: 700; letter-spacing: .14em; color: var(--soft, #555); }
#fx .banner:is(.storm, .doom) small { color: #c9ced8; }
@keyframes fx-slide { to { background-position: -200% 0; } }
html.reduce-motion #fx .banner.gold span, html.reduce-motion #fx .banner.rainbow span { animation: none; background-size: 100% 100%; }
#fx i { position: absolute; left: 0; top: 0; display: block; }
#fx .flash, #fx .dark { inset: 0; }
#fx .flash { background: #fff; z-index: 1; }
#fx .dark { background: radial-gradient(ellipse at 50% 40%, rgba(12,16,28,.78), rgba(4,6,12,1) 75%); }
#fx .drop { z-index: 1; width: 2px; height: 18px; border-radius: 2px; background: linear-gradient(transparent, rgba(110,130,165,.7)); }
#fx svg { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 1; overflow: visible; }
`;

export function createRollFx({ ctx, out, stage, onPlay, reducedMotion }) {
  const style = Object.assign(document.createElement("style"), { textContent: CSS });
  const root = Object.assign(document.createElement("div"), { id: "fx" });
  root.setAttribute("aria-hidden", "true");
  document.head.append(style);
  document.body.append(root);
  const reduced = () => reducedMotion ? !!reducedMotion.matches : document.documentElement.classList.contains("reduce-motion");
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = list => list[Math.floor(Math.random() * list.length)];
  const piece = (cls, css) => { const el = document.createElement("i"); el.className = cls; Object.assign(el.style, css); root.append(el); return el; };
  const gone = (el, anim) => anim.finished.then(() => el.remove(), () => el.remove());
  const later = (ms, fn) => setTimeout(fn, ms);
  const SVG = "http://www.w3.org/2000/svg";
  const svg = () => { const el = document.createElementNS(SVG, "svg"); root.append(el); return el; };
  const line = (parent, points, attrs) => {
    const el = document.createElementNS(SVG, "polyline");
    el.setAttribute("points", points.map(p => p.join(",")).join(" "));
    for (const [k, v] of Object.entries({ fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round", ...attrs })) el.setAttribute(k, v);
    parent.append(el);
    return el;
  };

  // --- Pictures ---
  function banner(tier, label) {
    const el = document.createElement("div");
    const look = tier.top ? (atLeast(tier, "mythic") ? "rainbow" : atLeast(tier, "legendary") ? "gold" : atLeast(tier, "good") ? "" : "mild")
      : atLeast(tier, "catastrophe") ? "doom" : atLeast(tier, "dreadful") ? "storm" : "sad";
    el.className = `banner ${look}`;
    el.innerHTML = "<span></span><small></small>";
    el.querySelector("span").textContent = tier.title;
    el.querySelector("small").textContent = label;
    root.append(el);
    const long = tier.top ? (atLeast(tier, "legendary") ? 3600 : atLeast(tier, "good") ? 2600 : 2000)
      : atLeast(tier, "doomed") ? 6500 : atLeast(tier, "catastrophe") ? 4800 : atLeast(tier, "dreadful") ? 3600 : 2600;
    const frames = reduced() ? [{ opacity: 0, transform: "translate(-50%, -50%)" }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.85 }, { opacity: 0, transform: "translate(-50%, -50%)" }]
      : tier.top ? [{ opacity: 0, transform: "translate(-50%, -50%) scale(.3)" }, { opacity: 1, transform: "translate(-50%, -50%) scale(1.12)", offset: 0.1 },
                    { transform: "translate(-50%, -50%) scale(1)", offset: 0.16 }, { opacity: 1, transform: "translate(-50%, -50%) scale(1.03)", offset: 0.85 },
                    { opacity: 0, transform: "translate(-50%, -70%) scale(1.03)" }]
      : atLeast(tier, "doomed") ? // it drops in hard, hangs crooked, then falls off the bottom
        [{ opacity: 0, transform: "translate(-50%, -260%) scale(1.3)" }, { opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.06 },
         { transform: "translate(-50%, -44%) rotate(2deg)", offset: 0.09 }, { transform: "translate(-50%, -48%) rotate(-5deg)", offset: 0.25 },
         { transform: "translate(-50%, -46%) rotate(-9deg)", offset: 0.75 }, { opacity: 1, transform: "translate(-50%, 0%) rotate(-14deg)", offset: 0.86 },
         { opacity: 0, transform: "translate(-50%, 400%) rotate(-28deg)" }]
      : [{ opacity: 0, transform: "translate(-50%, -110%)" }, { opacity: 1, transform: "translate(-50%, -50%)", offset: 0.12 },
         { transform: "translate(-50%, -46%) rotate(-3deg)", offset: 0.5 }, { opacity: 1, transform: "translate(-50%, -42%) rotate(-4deg)", offset: 0.85 },
         { opacity: 0, transform: "translate(-50%, 0%) rotate(-6deg)" }];
    gone(el, el.animate(frames, { duration: long, easing: "ease-out", fill: "both" }));
  }
  const PINK = ["#ff7eb3", "#e0559a", "#ffd1e6", "#fff"], GOLD = ["#f6c445", "#ffe9a3", "#f0a92b", "#fff7d6"];
  const RAINBOW = ["#ff4d6d", "#ffa53b", "#ffe14d", "#4dd77a", "#4dc3ff", "#9d6bff"];
  function confetti(count, colours, seconds = 3) {
    const w = innerWidth, h = innerHeight;
    for (let n = 0; n < count; n++) {
      const size = rand(6, 11), x = rand(0, w), drift = rand(-120, 120), spin = rand(-900, 900);
      const el = piece("", { width: `${size}px`, height: `${size * rand(1.2, 1.8)}px`, background: pick(colours), borderRadius: Math.random() < 0.3 ? "50%" : "2px" });
      gone(el, el.animate([{ transform: `translate(${x}px, -30px) rotate(0deg)` },
                           { transform: `translate(${x + drift}px, ${h + 30}px) rotate(${spin}deg)` }],
                          { duration: rand(2000, 3400) * seconds / 3, delay: rand(0, 900 * seconds / 3), easing: "cubic-bezier(.25,.4,.6,1)", fill: "both" }));
    }
  }
  function burstAt(x, y, count, colours, reach = 160) {
    for (let n = 0; n < count; n++) {
      const a = n / count * Math.PI * 2 + rand(-0.15, 0.15), d = rand(reach * 0.5, reach), size = rand(4, 8);
      const el = piece("", { width: `${size}px`, height: `${size}px`, borderRadius: "50%", background: pick(colours), boxShadow: `0 0 8px ${pick(colours)}` });
      gone(el, el.animate([{ transform: `translate(${x}px, ${y}px) scale(1.3)`, opacity: 1 },
                           { transform: `translate(${x + Math.cos(a) * d}px, ${y + Math.sin(a) * d + 30}px) scale(.3)`, opacity: 0 }],
                          { duration: rand(700, 1100), easing: "cubic-bezier(.15,.7,.3,1)", fill: "both" }));
    }
  }
  function fireworks(bursts, seconds) {
    for (let n = 0; n < bursts; n++) {
      const at = n / bursts * seconds * 1000 + rand(0, 200);
      later(at, () => {
        burstAt(rand(0.15, 0.85) * innerWidth, rand(0.12, 0.5) * innerHeight, 28, pick([RAINBOW, GOLD, PINK]), rand(110, 190));
        if (ctx.state === "running") pop(ctx.currentTime);
      });
    }
  }
  function flash(strength, colour) {
    const el = piece("flash", colour ? { background: colour } : {});
    gone(el, el.animate([{ opacity: strength }, { opacity: 0 }], { duration: 700, easing: "ease-out" }));
  }
  function shake(px) {
    stage?.animate(Array.from({ length: 10 }, (_, i) => ({ transform: i === 9 ? "none" : `translate(${rand(-px, px)}px, ${rand(-px, px)}px)` })),
                   { duration: 500, easing: "linear" });
  }
  function rain(count, seconds) {
    const w = innerWidth, h = innerHeight;
    for (let n = 0; n < count; n++) {
      const x = rand(-40, w + 60);
      const el = piece("drop", {});
      gone(el, el.animate([{ transform: `translate(${x}px, -30px) rotate(12deg)` }, { transform: `translate(${x - 90}px, ${h + 30}px) rotate(12deg)` }],
                          { duration: rand(650, 1000), delay: rand(0, seconds * 1000), easing: "linear", fill: "both" }));
    }
  }
  function grey(seconds) {
    stage?.animate([{ filter: "none" }, { filter: "grayscale(1) brightness(.88)", offset: 0.12 }, { filter: "grayscale(1) brightness(.88)", offset: 0.8 }, { filter: "none" }],
                   { duration: seconds * 1000, easing: "ease-in-out" });
  }
  // Storm clouds closing in: the screen's edges (and, strong enough, all of it) go dark for a while.
  function dark(strength, seconds) {
    const el = piece("dark", {});
    gone(el, el.animate([{ opacity: 0 }, { opacity: strength, offset: 0.15 }, { opacity: strength, offset: 0.8 }, { opacity: 0 }],
                        { duration: seconds * 1000, easing: "linear" }));
  }
  // A forked bolt from the top of the screen, with a cold flash.
  function lightning() {
    const w = innerWidth, h = innerHeight, s = svg();
    let x = rand(0.12, 0.88) * w, y = -10;
    const main = [[x, y]], end = rand(0.45, 0.85) * h, forks = [];
    while (y < end) {
      x += rand(-45, 45);
      y += rand(25, 60);
      main.push([x, y]);
      if (Math.random() < 0.22) {
        const fork = [[x, y]];
        let fx = x, fy = y, dir = Math.sign(rand(-1, 1)) || 1;
        for (let k = 0; k < 4; k++) fork.push([fx += dir * rand(10, 40), fy += rand(20, 45)]);
        forks.push(fork);
      }
    }
    for (const pts of [main, ...forks]) {
      const main_ = pts === main;
      line(s, pts, { stroke: "rgba(170,200,255,.55)", "stroke-width": main_ ? 12 : 6, style: "filter: blur(4px)" });
      line(s, pts, { stroke: "#fff", "stroke-width": main_ ? 3.5 : 1.8 });
    }
    flash(0.55, "#dfe8ff");
    gone(s, s.animate([{ opacity: 1 }, { opacity: 0.15, offset: 0.12 }, { opacity: 1, offset: 0.22 }, { opacity: 0 }], { duration: 520, easing: "ease-out" }));
  }
  // The screen cracks like glass, out from a point near the middle, and stays cracked a while.
  function crack(seconds) {
    const w = innerWidth, h = innerHeight, s = svg();
    const cx = w * rand(0.4, 0.6), cy = h * rand(0.42, 0.58), reach = Math.hypot(w, h) * 0.6;
    const spokes = 11;
    const ends = [];
    for (let n = 0; n < spokes; n++) {
      const a = n / spokes * Math.PI * 2 + rand(-0.2, 0.2), pts = [[cx, cy]];
      let r = 0;
      while (r < reach * rand(0.55, 1)) {
        r += rand(30, 90);
        const b = a + rand(-0.12, 0.12);
        pts.push([cx + Math.cos(b) * r, cy + Math.sin(b) * r]);
      }
      ends.push(pts);
      line(s, pts, { stroke: "rgba(0,0,0,.35)", "stroke-width": 3.5 });
      line(s, pts, { stroke: "rgba(255,255,255,.85)", "stroke-width": 1.4 });
    }
    // rings joining neighbouring spokes, nearer the middle
    for (const ring of [0.18, 0.4]) {
      for (let n = 0; n < spokes; n++) {
        if (Math.random() < 0.3) continue;
        const a = ends[n], b = ends[(n + 1) % spokes];
        const i = Math.min(a.length, b.length) - 1, k = Math.max(1, Math.round(i * ring));
        if (a[k] && b[k]) line(s, [a[k], [(a[k][0] + b[k][0]) / 2 + rand(-8, 8), (a[k][1] + b[k][1]) / 2 + rand(-8, 8)], b[k]],
                               { stroke: "rgba(255,255,255,.7)", "stroke-width": 1.1 });
      }
    }
    gone(s, s.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "scale(1)", offset: 0.02 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }],
                      { duration: seconds * 1000, easing: "ease-out", fill: "both" }));
  }
  const sparkleAround = (el, count, colours) => {
    const r = el?.getBoundingClientRect();
    if (r?.width) burstAt(r.left + r.width / 2, r.top + r.height / 2, count, colours, 90);
  };

  // --- Sounds, through `out` (after the volume, so they follow the slider and mute) ---
  function note(freq, at, length, { type = "triangle", level = 0.3, attack = 0.01, glide, vibrato, cutoff } = {}) {
    const t = ctx.currentTime + at, osc = ctx.createOscillator(), env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (glide) osc.frequency.exponentialRampToValueAtTime(glide, t + length);
    if (vibrato) {
      const lfo = ctx.createOscillator(), depth = ctx.createGain();
      lfo.frequency.value = vibrato.rate;
      depth.gain.setValueAtTime(0, t);
      depth.gain.linearRampToValueAtTime(freq * vibrato.depth, t + length * 0.4);
      lfo.connect(depth).connect(osc.frequency);
      lfo.start(t);
      lfo.stop(t + length);
    }
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(level, t + attack);
    env.gain.setValueAtTime(level, t + Math.max(attack, length * 0.6));
    env.gain.exponentialRampToValueAtTime(0.0001, t + length);
    let node = osc.connect(env);
    if (cutoff) {
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = cutoff;
      node = env.connect(f);
    }
    node.connect(out);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }
  const chime = (freq, at, level = 0.22) => { note(freq, at, 1.1, { type: "sine", level }); note(freq * 2.76, at, 0.4, { type: "sine", level: level * 0.25 }); };
  const brass = (freq, at, length, level = 0.16) => {
    note(freq, at, length, { type: "sawtooth", level, attack: 0.03, cutoff: 2400 });
    note(freq * 1.004, at, length, { type: "sawtooth", level: level * 0.6, attack: 0.03, cutoff: 1800 });
  };
  let noise, rumbleNoise;
  function pop(t) {
    noise ??= (() => {
      const b = ctx.createBuffer(1, ctx.sampleRate * 0.4, ctx.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
      return b;
    })();
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = noise;
    f.type = "bandpass";
    f.frequency.value = rand(900, 2200);
    g.gain.value = 0.5;
    src.connect(f).connect(g).connect(out);
    src.start(t);
  }
  // Thunder: a sharp crack, then brown noise rolling away under a low-pass.
  function thunder(at, level = 0.6, seconds = 2.6) {
    rumbleNoise ??= (() => {
      const b = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate), d = b.getChannelData(0);
      let last = 0;
      for (let i = 0; i < d.length; i++) d[i] = last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      for (let i = 0; i < d.length; i++) d[i] *= 3.5;
      return b;
    })();
    const t = ctx.currentTime + at;
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = rumbleNoise;
    f.type = "lowpass";
    f.frequency.setValueAtTime(900, t);
    f.frequency.exponentialRampToValueAtTime(140, t + seconds);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.04);
    g.gain.setValueAtTime(level * 0.8, t + 0.35);
    g.gain.linearRampToValueAtTime(level, t + 0.6);   // a second roll
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    src.connect(f).connect(g).connect(out);
    src.start(t, rand(0, 0.5));
    src.stop(t + seconds + 0.05);
    pop(t); // the crack
  }
  const C5 = 523.25, E5 = 659.25, G5 = 783.99, C6 = 1046.5;
  const fanfare = (at, k = 1) => {
    [[392 * k, 0], [C5 * k, 0.15], [E5 * k, 0.3]].forEach(([f, t]) => brass(f, at + t, 0.16));
    brass(G5 * k, at + 0.45, 0.9);
    [C5 * k, E5 * k, G5 * k].forEach(f => brass(f, at + 0.45, 0.9, 0.1));
  };
  const glitter = (at, n = 8, from = C6) => { for (let i = 0; i < n; i++) chime(from * 2 ** (i * 2 / 12), at + i * 0.05, 0.1); };
  // The sad trombone: falling womps, the last one long and wobbling. k pitches it, step slows it.
  const womp = (at = 0, k = 1, step = 0.45, last = 1.6) => {
    [233, 220, 207.7].forEach((f, i) => note(f * k, at + i * step, step * 0.9, { type: "sawtooth", level: 0.22, glide: f * k * 0.96, cutoff: 900 }));
    note(196 * k, at + 3 * step, last, { type: "sawtooth", level: 0.24, glide: 185 * k, cutoff: 900, vibrato: { rate: 5.5, depth: 0.03 } });
  };
  const drone = (freq, at, length, level = 0.1) => {
    note(freq, at, length, { type: "sawtooth", level, attack: 0.5, cutoff: 420 });
    note(freq * 1.5, at, length, { type: "sawtooth", level: level * 0.5, attack: 0.7, cutoff: 380 });
  };
  // A funeral march in B flat minor (Chopin, long out of copyright), low and heavy.
  const dirge = at => {
    const Bb = 233.08, A = 220, C = 261.63, Db = 277.18, beat = 0.62;
    [[Bb, 0, 0.9], [Bb, 1, 0.7], [Bb, 1.75, 0.22], [Bb, 2, 1.8],
     [Db, 4, 0.7], [C, 4.75, 0.22], [C, 5, 0.7], [Bb, 5.75, 0.22], [Bb, 6, 0.7], [A, 6.75, 0.22], [Bb, 7, 2.2]]
      .forEach(([f, b, len]) => {
        note(f, at + b * beat, len * beat, { type: "sawtooth", level: 0.2, attack: 0.02, cutoff: 1100 });
        note(f / 2, at + b * beat, len * beat, { type: "triangle", level: 0.22, attack: 0.02 });
      });
    drone(58.27, at, 9 * beat, 0.14); // Bb1 under it all
  };
  const SOUNDS = {
    decent: () => chime(1318.5, 0, 0.16),
    nice: () => [C6, 1318.5].forEach((f, i) => chime(f, i * 0.1, 0.19)),
    good: () => [C6, 1318.5, 1568].forEach((f, i) => chime(f, i * 0.1)),
    great: () => { [C5, E5, G5, C6].forEach((f, i) => note(f, i * 0.08, 0.35, { level: 0.3 })); chime(2093, 0.4); },
    epic: () => { fanfare(0); glitter(0.5); },
    legendary: () => { fanfare(0); glitter(0.45, 10); brass(130.8, 0.45, 1.4, 0.18); brass(G5, 1.45, 0.14); brass(C6, 1.6, 1.1); glitter(1.6, 8, 1568); },
    mythic: () => {
      fanfare(0); glitter(0.45, 10); brass(130.8, 0.45, 1.4, 0.18);
      fanfare(1.45, 2 ** (2 / 12)); glitter(1.9, 12, 1175); brass(146.8, 1.9, 1.8, 0.18);
      [C5, E5, G5, C6].forEach(f => note(f * 2 ** (2 / 12), 1.9, 2.4, { type: "sine", level: 0.06, attack: 0.6 }));
    },
    godlike: () => { SOUNDS.mythic(); fanfare(3.3, 2 ** (4 / 12)); glitter(3.75, 16, 1319); },
    bad: () => note(196, 0, 0.55, { type: "sawtooth", level: 0.22, glide: 140, cutoff: 700 }),
    awful: () => [[233, 0], [220, 0.45]].forEach(([f, t]) => note(f, t, 0.38, { type: "sawtooth", level: 0.22, glide: f * 0.94, cutoff: 900 })),
    cursed: () => womp(),
    dreadful: () => { womp(); thunder(1.9, 0.55); },
    disaster: () => { thunder(0, 0.4, 1.8); womp(0.5, 0.94); drone(73.4, 0.5, 3.2); thunder(2.4, 0.65, 3); },
    catastrophe: () => { thunder(0, 0.6, 2.4); womp(0.4, 0.89, 0.6, 2.4); drone(65.4, 0.3, 4.6, 0.13); thunder(1.9, 0.5); thunder(3.2, 0.75, 3.2); },
    doomed: () => { thunder(0, 0.75, 3.2); dirge(0.6); thunder(1.85, 0.6); thunder(3.1, 0.8, 3.4); thunder(5.4, 0.7, 3.4); },
  };

  // --- Each tier: the banner, its sound, and more across the screen the rarer it is ---
  function play(tier, label, { anchor } = {}) {
    if (!tier) return;
    if (ctx.state === "running") SOUNDS[tier.name]();
    banner(tier, label);
    if (reduced()) return;
    onPlay?.(tier);
    const bolt = (ms, px) => later(ms, () => { lightning(); if (px) shake(px); });
    switch (tier.name) {
      case "decent": sparkleAround(anchor, 10, PINK); break;
      case "nice": sparkleAround(anchor, 14, PINK); break;
      case "good": sparkleAround(anchor, 18, PINK); confetti(25, PINK, 2); break;
      case "great": sparkleAround(anchor, 24, PINK); confetti(60, PINK, 2.5); break;
      case "epic": sparkleAround(anchor, 28, PINK); confetti(120, [...PINK, ...GOLD], 3); break;
      case "legendary": flash(0.5); shake(5); sparkleAround(anchor, 32, GOLD); confetti(160, GOLD, 3.5); break;
      case "mythic": flash(0.7); shake(7); sparkleAround(anchor, 40, RAINBOW); confetti(220, RAINBOW, 4); fireworks(5, 2.4); break;
      case "godlike":
        flash(0.9); shake(9); sparkleAround(anchor, 48, RAINBOW); confetti(300, [...RAINBOW, ...GOLD], 5); fireworks(12, 4.5);
        later(3300, () => { flash(0.6); shake(6); });
        break;
      case "bad": break;
      case "awful": rain(70, 2); break;
      case "cursed": rain(160, 3.2); grey(4); break;
      case "dreadful": rain(200, 3.6); grey(4.5); dark(0.35, 4.2); bolt(1850); break;
      case "disaster": rain(260, 4.2); grey(5); dark(0.5, 5); bolt(0, 3); bolt(2350, 5); break;
      case "catastrophe": rain(330, 5); grey(6); dark(0.65, 6); bolt(0, 4); bolt(1850, 3); bolt(3150, 7); break;
      case "doomed":
        rain(440, 6.5); grey(8); dark(0.9, 8.5); bolt(0, 6); bolt(1800, 4);
        later(3050, () => { lightning(); shake(12); crack(4.5); }); bolt(5350, 6);
        break;
    }
  }
  return { play };
}
