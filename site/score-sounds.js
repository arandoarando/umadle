// Recorded VSCO 2 Community Edition brass and drums (CC0).
// The renderer updates the sample offsets and digest together.
// BEGIN generated
const bankFile = "./score-brass.mp3?sha=5fd0f253c21f";
const clips = {
  "up": [0.0, 0.97],
  "decent": [1.07, 1.1075],
  "nice": [2.2775, 1.245],
  "good": [3.6225, 1.6575],
  "great": [5.38, 1.795],
  "epic": [7.275, 2.4825],
  "legendary": [9.8575, 2.7575],
  "mythic": [12.715, 3.5825],
  "godlike": [16.3975, 4.9575],
  "down": [21.455, 1.17669],
  "bad": [22.73169, 0.70181],
  "awful": [23.5335, 1.28631],
  "cursed": [24.91981, 1.89969],
  "dreadful": [26.9195, 2.41669],
  "disaster": [29.43619, 3.27181],
  "catastrophe": [32.808, 3.79181],
  "doomed": [36.69981, 5.94459],
  "48": [42.74441, 0.58],
  "55": [43.42441, 0.58],
  "60": [44.10441, 0.58],
  "64": [44.78441, 0.58],
};
// END generated

// Original bottom-tier cues. Keep the noise buffers across replays.
function createLossSounds(ctx) {
  const rand = (a, b) => a + Math.random() * (b - a);
  let out;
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
  const sounds = {
    bad: () => note(196, 0, 0.55, { type: "sawtooth", level: 0.22, glide: 140, cutoff: 700 }),
    awful: () => [[233, 0], [220, 0.45]].forEach(([f, t]) => note(f, t, 0.38, { type: "sawtooth", level: 0.22, glide: f * 0.94, cutoff: 900 })),
    cursed: () => womp(),
    dreadful: () => { womp(); thunder(1.9, 0.55); },
    disaster: () => { thunder(0, 0.4, 1.8); womp(0.5, 0.94); drone(73.4, 0.5, 3.2); thunder(2.4, 0.65, 3); },
    catastrophe: () => { thunder(0, 0.6, 2.4); womp(0.4, 0.89, 0.6, 2.4); drone(65.4, 0.3, 4.6, 0.13); thunder(1.9, 0.5); thunder(3.2, 0.75, 3.2); },
    doomed: () => { thunder(0, 0.75, 3.2); dirge(0.6); thunder(1.85, 0.6); thunder(3.1, 0.8, 3.4); thunder(5.4, 0.7, 3.4); },
  };

  return (name, bus) => {
    out = bus;
    sounds[name]();
  };
}

export function createScoreSounds(ctx, out, music) {
  const playLoss = createLossSounds(ctx);
  let bank, pending, previous, request = 0;
  function preload() {
    if (!pending) {
      pending = fetch(new URL(bankFile, import.meta.url)).then(response => {
        if (!response.ok) throw new Error('Score audio HTTP ' + response.status);
        return response.arrayBuffer();
      }).then(bytes => ctx.decodeAudioData(bytes)).then(buffer => bank = buffer).catch(error => {
        pending = null;
        console.warn("Could not load score audio", error);
      });
    }
    return pending;
  }

  function cue(name, bus, t, rate = 1) {
    const source = ctx.createBufferSource();
    source.buffer = bank;
    source.playbackRate.value = rate;
    source.connect(bus);
    const [offset, length] = clips[name];
    source.start(t, offset, length);
    return length;
  }

  async function play(name, top) {
    if (ctx.state !== "running") return;
    const id = ++request;
    const originalLoss = !top && name !== "down";
    if (!originalLoss && !bank) await preload();
    if ((!originalLoss && !bank) || id !== request || ctx.state !== "running") return;
    const now = ctx.currentTime, bus = ctx.createGain();
    if (previous?.start === now) previous.bus.disconnect();
    else if (previous) previous.bus.gain.setTargetAtTime(0, now, .008);
    previous = { start: now, bus };
    bus.connect(out);
    if (originalLoss) {
      // Release any ducking left by a win and use the original mix.
      music.gain.cancelScheduledValues(now);
      music.gain.setTargetAtTime(1, now, .025);
      playLoss(name, bus);
      return;
    }
    bus.gain.value = 1.16;
    const duration = cue(name, bus, now);
    // Bring the song back as the room tail begins.
    const volume = music.gain;
    volume.cancelScheduledValues(now);
    volume.setTargetAtTime(top ? .46 : .39, now, .025);
    volume.setTargetAtTime(1, now + duration - (top ? .475 : .18), .105);
  }

  const scale = [48, 50, 52, 55, 57, 60, 62, 64];
  function part(i, ratio) {
    if (ctx.state !== "running") return;
    if (!bank) { preload(); return; }
    const note = ratio < .35 ? 48 : scale[Math.min(i, scale.length - 1)];
    const root = [48,55,60,64].reduce((a,b) => Math.abs(note-b) < Math.abs(note-a) ? b : a);
    const t = ctx.currentTime;
    cue(root, out, t, 2 ** ((note-root)/12));
    if (ratio >= .72 && note !== 55) cue(55, out, t + .06);
    if (ratio >= .92 && note !== 60) cue(60, out, t + .12);
  }
  return { play, part, preload };
}
