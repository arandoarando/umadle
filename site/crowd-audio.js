// The crowd: real crowd recordings from the game (tools/crowd_audio.py writes crowd/ and crowd.json),
// loaded the first time the crowd is turned on. It bypasses the song effects, then joins the music
// at the master volume.
// - A bed of crowd murmur that swells into a roar with the song's energy, and for a few bars after a drop.
// - On a drop (the stage effects' drops, beats.json), the crowd goes off a moment later, as people do:
//   two or three cheers from different spots, sometimes whistles.
// - Now and then on a loud bar's downbeat, a lone "woo" or "yeah" somewhere in the crowd.
// - A cheer when a song starts, and a bigger one with applause when it loops or changes.
// Levels: at 100% the murmur sits about 9 dB under a song (songs are about -15 dB RMS) and a cheer's
// loudest second matches the song.
const DIR = "./crowd/";
const SMOOTH = 1.2; // how slowly the bed follows the energy (s)
const AFTER_DROP = 8; // beats the bed stays roused after a drop
export function createCrowdAudio(ctx, master) {
  let output, volume = 0, loading = null, sounds = null, bed = null;
  let lastEndCheer = -Infinity, lastDrop = null, lastBar = null, lastK = -Infinity;
  const jitter = (min, max) => min + Math.random() * (max - min);
  const pick = list => list[Math.floor(Math.random() * list.length)];

  function load() {
    if (loading) return loading;
    output = ctx.createGain();
    output.gain.value = volume;
    output.connect(master);
    loading = (async () => {
      const manifest = await (await fetch(`${DIR}crowd.json`)).json();
      const get = async file => ctx.decodeAudioData(await (await fetch(DIR + file)).arrayBuffer());
      const beds = Object.fromEntries(await Promise.all(Object.entries(manifest.beds).map(async ([name, b]) =>
        [name, { buffer: await get(b.file), start: manifest.pad, end: manifest.pad + b.length }])));
      const cheers = await Promise.all(manifest.cheers.map(async c => ({ ...c, buffer: await get(c.file) })));
      const of = kind => cheers.filter(c => c.kind === kind);
      sounds = { beds, big: of("big"), small: of("small"), whistle: of("whistle"), clap: of("clap") };
    })().catch(e => { console.warn("Crowd audio didn't load", e); loading = null; });
    return loading;
  }

  // One cheer at `at`, `level` of its full loudness, somewhere in the crowd (left to right).
  function play(sound, at, level, pan = jitter(-0.6, 0.6)) {
    if (!sound) return;
    const source = ctx.createBufferSource(), gain = ctx.createGain(), panner = ctx.createStereoPanner();
    source.buffer = sound.buffer;
    source.playbackRate.value = jitter(0.94, 1.06); // a slightly different crowd each time
    gain.gain.value = level;
    panner.pan.value = pan;
    source.connect(gain).connect(panner).connect(output);
    source.onended = () => { source.disconnect(); gain.disconnect(); panner.disconnect(); };
    source.start(Math.max(ctx.currentTime, at));
  }
  // Up to `count` different sounds from `list`.
  const several = (list, count) => [...list].sort(() => Math.random() - 0.5).slice(0, count);

  function startBed(now) {
    bed = Object.fromEntries(Object.entries(sounds.beds).map(([name, b]) => {
      const source = ctx.createBufferSource(), gain = ctx.createGain();
      source.buffer = b.buffer;
      source.loop = true;
      source.loopStart = b.start;
      source.loopEnd = b.end;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(name === "calm" ? 1 : 0, now + 0.6);
      source.connect(gain).connect(output);
      source.start(now, b.start + jitter(0, b.end - b.start));
      return [name, { source, gain }];
    }));
  }
  function stopBed(now) {
    for (const { source, gain } of Object.values(bed)) {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(0, now, 0.08);
      source.stop(now + 0.5);
    }
    bed = null;
  }
  // How roused the crowd is, 0-1: the song's energy, and a drop's afterglow.
  function rouse(beat) {
    if (!beat) return 0.25;
    const energy = Math.min(1, Math.max(0, (beat.energy - 0.45) / 0.45));
    const afterDrop = beat.dropAge < AFTER_DROP * beat.period ? 1 - beat.dropAge / (AFTER_DROP * beat.period) : 0;
    return Math.max(energy * 0.75, afterDrop);
  }

  // `beat`: stage.js's beatAt for the song now (null without a beat grid).
  function update(nextVolume, playing, beat = null) {
    const now = ctx.currentTime;
    if (nextVolume > 0) load();
    if (volume !== nextVolume) {
      volume = nextVolume;
      output?.gain.setTargetAtTime(volume, now, 0.035);
    }
    if (!sounds) return;
    if (volume > 0 && playing && !bed) startBed(now);
    else if (bed && (!volume || !playing)) stopBed(now);
    if (!bed) return;
    const r = rouse(beat);
    bed.calm.gain.gain.setTargetAtTime(1 - 0.55 * r, now, SMOOTH);
    bed.hype.gain.gain.setTargetAtTime(r, now, SMOOTH);
    if (!beat) return;
    if (beat.k < lastK) lastDrop = lastBar = null; // the song looped round: its drops come again
    lastK = beat.k;

    // A drop: once per drop (the beat it fell on), only when it's just happened.
    const dropBeat = Number.isFinite(beat.dropAge) ? beat.k - Math.floor(beat.dropAge / beat.period + 1e-6) : null;
    if (dropBeat !== null && dropBeat !== lastDrop && beat.dropAge < 0.4) {
      const react = now + jitter(0.08, 0.25) - beat.dropAge;
      several(sounds.big, Math.random() < 0.5 ? 3 : 2).forEach((s, i) => play(s, react + i * jitter(0.05, 0.3), jitter(0.6, 1)));
      if (Math.random() < 0.6) play(pick(sounds.whistle), react + jitter(0.3, 0.9), jitter(0.35, 0.6));
    }
    if (dropBeat !== null) lastDrop = dropBeat;

    // A lone voice on a loud bar's downbeat, now and then.
    if (beat.inBar === 0 && beat.bar !== lastBar) {
      lastBar = beat.bar;
      if (beat.energy > 0.6 && beat.dropAge > 2 * beat.period && Math.random() < 0.25 * beat.energy) {
        play(pick(sounds.small), now + jitter(0.05, 0.3), jitter(0.25, 0.5), jitter(-0.9, 0.9));
      }
    }
  }

  // A song starting (end false), or ending its loop or changing (end true).
  function cheer(end) {
    const now = ctx.currentTime;
    if (!volume || !sounds || (end && now - lastEndCheer < 0.35)) return;
    if (end) lastEndCheer = now;
    const delay = !end && now - lastEndCheer < 0.35 ? 0.4 : 0;
    if (end) {
      several(sounds.big, 2).forEach((s, i) => play(s, now + delay + i * jitter(0.1, 0.35), jitter(0.7, 1)));
      play(pick(sounds.whistle), now + delay + jitter(0.2, 0.6), jitter(0.35, 0.55));
      for (let i = 0; i < 3; i++) play(sounds.clap[0], now + delay + jitter(0.3, 1.6), jitter(0.35, 0.6));
    } else {
      play(pick(sounds.small), now + delay + jitter(0, 0.2), jitter(0.5, 0.8));
      if (Math.random() < 0.5) play(pick(sounds.small), now + delay + jitter(0.2, 0.6), jitter(0.3, 0.5));
    }
  }

  return { update, cheer };
}
