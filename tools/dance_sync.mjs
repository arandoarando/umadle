// Analyses every .umac dance in site/anims/ against its BPM in site/score-table.json and writes
// site/dance-sync.json: each dance's bounce count, hip-bounce phase (low), and detected "Beat 1 /
// big move" bounce (hit) so site/beatsync.js can lock the dance's phrase and big moves to the
// song's bars and drops (not just any individual beat).
// Each dance's energy is its percentile rank by average full-body motion at native speed.
//
// tools/dance-sync-overrides.json: { "<dance_name>": <bounce_index> } nudges a dance's big-move beat
// by hand ({ "hit": i } too; site/hits.html sets these), and { "slower": 0.2, "faster": 0.5 } are how far
// beat sync may stretch that dance (site/speed.html sets these; written out as is). Re-run this
// script (node tools/dance_sync.mjs) after changing it, or any dance.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(root);
const siteDir = path.join(repo, "site");
const tablePath = path.join(siteDir, "score-table.json");
const overridesPath = path.join(root, "dance-sync-overrides.json");
const previewPath = path.join(root, "dance-preview-bpm.json");
const outPath = path.join(siteDir, "dance-sync.json");

const BONE_WEIGHTS = {
  Hip: 2.8, Waist: 1.6, Chest: 1.6, Neck: 0.7, Head: 1.0,
  Shoulder_L: 1.5, Arm_L: 2.2, Elbow_L: 1.8, Wrist_L: 1.0,
  Shoulder_R: 1.5, Arm_R: 2.2, Elbow_R: 1.8, Wrist_R: 1.0,
  Thigh_L: 1.9, Knee_L: 1.6, Ankle_L: 1.1,
  Thigh_R: 1.9, Knee_R: 1.6, Ankle_R: 1.1,
};

const mod1 = (a, n) => ((a % n) + n) % n;

function readUmac(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x43414d55) throw new Error(`${file} is not a .umac file`);
  const hl = buf.readUInt32LE(4);
  const header = JSON.parse(buf.subarray(8, 8 + hl).toString("utf8"));
  const data = new Float32Array(buf.buffer, buf.byteOffset + 8 + hl, (buf.byteLength - 8 - hl) / 4);
  return { header, data };
}

function analyseDance(name, bpm) {
  const file = path.join(siteDir, "anims", `${name}.umac`);
  if (!fs.existsSync(file)) return null;
  const { header, data } = readUmac(file);
  const dur = header.duration;
  const fps = header.fps || 30;
  const n = Math.max(1, Math.round(bpm * dur / 60));
  const period = dur / n;

  // 1. Hip-bounce phase (exact same Fourier fit as site/beatsync.js bounceOf)
  const hipPos = header.tracks.find(t => t.bone === "Hip" && t.path === "position");
  let low = 0;
  if (hipPos && hipPos.count > 2) {
    const vals = data.subarray(hipPos.offset, hipPos.offset + hipPos.count * 3);
    const w = 2 * Math.PI / period;
    const last = hipPos.count - 1;
    let c = 0, s = 0;
    for (let i = 0; i < last; i++) {
      const y = vals[i * 3 + 1], t = i / fps;
      c += y * Math.cos(w * t);
      s += y * Math.sin(w * t);
    }
    if (Math.hypot(c, s) > 1e-6) {
      const high = Math.atan2(s, c) / w;
      low = mod1(high + period / 2, period);
    }
  }

  const frames = Math.max(2, Math.round(dur * fps));
  const energy = new Float64Array(frames);

  // 2. Full-body kinetic energy & vertical impact per frame
  const bodyTracks = header.tracks.filter(t => t.count > 1 && BONE_WEIGHTS[t.bone] && (t.path === "quaternion" || (t.bone === "Hip" && t.path === "position")));
  for (const t of bodyTracks) {
    const w = BONE_WEIGHTS[t.bone];
    const vals = data.subarray(t.offset, t.offset + t.count * t.size);
    const count = Math.min(frames, t.count);
    if (t.path === "position") {
      for (let f = 0; f < count; f++) {
        const prev = (f - 1 + count) % count;
        const next = (f + 1) % count;
        const dx = vals[f * 3] - vals[prev * 3];
        const dy = vals[f * 3 + 1] - vals[prev * 3 + 1];
        const dz = vals[f * 3 + 2] - vals[prev * 3 + 2];
        const vel = Math.hypot(dx, dy, dz) * fps;
        // Vertical landing/jump acceleration (sharpest at bounces, stomps, hops)
        const ay = Math.abs(vals[next * 3 + 1] - 2 * vals[f * 3 + 1] + vals[prev * 3 + 1]) * fps * fps;
        energy[f] += w * (vel * 4.0 + ay * 0.12);
      }
    } else if (t.path === "quaternion") {
      for (let f = 0; f < count; f++) {
        const prev = (f - 1 + count) % count;
        const dot = Math.abs(
          vals[f * 4] * vals[prev * 4] +
          vals[f * 4 + 1] * vals[prev * 4 + 1] +
          vals[f * 4 + 2] * vals[prev * 4 + 2] +
          vals[f * 4 + 3] * vals[prev * 4 + 3]
        );
        const ang = 2 * Math.acos(Math.min(1, dot)) * fps; // rad/s
        energy[f] += w * ang;
      }
    }
  }

  // 3. Per-bounce kinetic energy & pose novelty (comparing consecutive bounces / bars)
  const bounceE = new Float64Array(n);
  const bouncePeak = new Float64Array(n);
  // Build compact pose signature per bounce (avg quaternion per key limb + hip y)
  const poseDims = bodyTracks.reduce((sum, t) => sum + t.size, 0);
  const bouncePose = Array.from({ length: n }, () => new Float64Array(poseDims));
  const bounceSamples = new Float64Array(n);

  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    const bIdx = Math.floor(mod1(t - low + period * 0.5, dur) / period) % n;
    bounceE[bIdx] += energy[f];
    if (energy[f] > bouncePeak[bIdx]) bouncePeak[bIdx] = energy[f];
    bounceSamples[bIdx]++;
    let off = 0;
    const p = bouncePose[bIdx];
    for (const tr of bodyTracks) {
      const idx = Math.min(f, tr.count - 1) * tr.size;
      for (let k = 0; k < tr.size; k++) p[off + k] += data[tr.offset + idx + k];
      off += tr.size;
    }
  }
  for (let j = 0; j < n; j++) {
    const cnt = bounceSamples[j] || 1;
    bounceE[j] /= cnt;
    const p = bouncePose[j];
    for (let k = 0; k < poseDims; k++) p[k] /= cnt;
  }

  const norm = arr => {
    let mean = 0;
    for (const v of arr) mean += v;
    mean /= arr.length || 1;
    let varSum = 0;
    for (const v of arr) varSum += (v - mean) ** 2;
    const sd = Math.sqrt(varSum / (arr.length || 1)) || 1;
    return arr.map(v => (v - mean) / sd);
  };

  // Pose novelty entering bounce j: how big a choreography change happens between beat j-1 and beat j
  const nov = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const a = bouncePose[j], b = bouncePose[(j - 1 + n) % n];
    let dist = 0;
    for (let k = 0; k < poseDims; k++) dist += (a[k] - b[k]) ** 2;
    nov[j] = Math.sqrt(dist);
  }

  const zE = norm(Array.from(bounceE));
  const zPeak = norm(Array.from(bouncePeak));
  const zNov = norm(Array.from(nov));

  // 4. Find the dance's primary Beat 1 / Big Move bounce (`hit`)
  let hit = 0;
  if (n >= 4) {
    // First, find which beat-in-bar position (0..3) acts as "Beat 1" across the loop
    let bestPhase = 0;
    if (n % 4 === 0) {
      let bestScore = -Infinity;
      for (let m = 0; m < 4; m++) {
        let sum = 0, cnt = 0;
        for (let j = m; j < n; j += 4) {
          sum += zNov[j] * 0.9 + zPeak[j] * 0.6 + zE[j] * 0.5;
          cnt++;
        }
        // Slight prior for m=0: choreographed loops usually cut cleanly on Beat 1
        const score = sum / cnt + (m === 0 ? 0.25 : 0);
        if (score > bestScore) { bestScore = score; bestPhase = m; }
      }
      // Among the bars starting on bestPhase, find which bar has the biggest energy rise / move
      const bars = [];
      for (let b = bestPhase; b < n; b += 4) bars.push(b);
      if (bars.length === 1) {
        hit = bars[0];
      } else {
        const barMean = b => (bounceE[b] + bounceE[(b + 1) % n] + bounceE[(b + 2) % n] + bounceE[(b + 3) % n]) / 4;
        const barMeans = bars.map(barMean);
        const zBar = norm(barMeans);
        let bestBarScore = -Infinity;
        for (let i = 0; i < bars.length; i++) {
          const b = bars[i];
          const prev = bars[(i - 1 + bars.length) % bars.length];
          const rise = zBar[i] - zBar[(i - 1 + bars.length) % bars.length];
          // Pose change across the full bar boundary (big move / section switch)
          let barNov = 0;
          for (let k = 0; k < poseDims; k++) {
            const cur = (bouncePose[b][k] + bouncePose[(b + 1) % n][k]) / 2;
            const prv = (bouncePose[(b - 2 + n) % n][k] + bouncePose[(b - 1 + n) % n][k]) / 2;
            barNov += (cur - prv) ** 2;
          }
          barNov = Math.sqrt(barNov);
          const score = rise * 0.75 + zBar[i] * 0.55 + zPeak[b] * 0.5 + zNov[b] * 0.45 + barNov * 0.25 + (b === bestPhase ? 0.15 : 0);
          if (score > bestBarScore) { bestBarScore = score; hit = b; }
        }
      }
    } else {
      // Non-4-multiple loop (e.g. 7, 9, 10, 15, 17 bounces): pick the strongest peak + novelty bounce
      let bestScore = -Infinity;
      for (let j = 0; j < n; j++) {
        const prev = (j - 1 + n) % n;
        const rise = zE[j] - zE[prev];
        const score = rise * 0.65 + zPeak[j] * 0.7 + zNov[j] * 0.6 + (j === 0 ? 0.2 : 0);
        if (score > bestScore) { bestScore = score; hit = j; }
      }
    }
  } else if (n === 2) {
    hit = (zPeak[1] + zNov[1] > zPeak[0] + zNov[0] + 0.35) ? 1 : 0;
  }

  const intensity = energy.reduce((sum, frame) => sum + frame, 0) / frames;
  const info = {
    n,
    low: +low.toFixed(4),
    hit,
    // Exact timestamp (s) in the clip where the big move / Beat 1 lands (on the hip bounce low)
    t: +mod1(low + hit * period, dur).toFixed(4),
  };
  return { info, intensity };
}

const table = JSON.parse(fs.readFileSync(tablePath, "utf8"));
const overrides = fs.existsSync(overridesPath) ? JSON.parse(fs.readFileSync(overridesPath, "utf8")) : {};
delete overrides._about;
const scored = new Set(table.dances.filter(d => d?.bpm).map(d => d.name));
const indexed = new Set(JSON.parse(fs.readFileSync(path.join(siteDir, "anims", "index.json"), "utf8")));
const preview = fs.existsSync(previewPath) ? JSON.parse(fs.readFileSync(previewPath, "utf8")) : {};
const pending = Object.entries(preview)
  .filter(([name, bpm]) => indexed.has(name) && !scored.has(name) && Number.isFinite(bpm) && bpm > 0)
  .map(([name, bpm]) => ({ name, bpm, preview: true }));
const dances = {};
const intensities = [];
for (const d of [...table.dances, ...pending]) {
  if (!d?.bpm) continue;
  const o = typeof overrides[d.name] === "object" ? overrides[d.name] : { hit: overrides[d.name] };
  const analysis = analyseDance(d.name, d.bpm);
  if (!analysis) continue;
  const { info, intensity } = analysis;
  // How far beat sync may slow her down or speed her up (fractions), from site/speed.html.
  if (typeof o.slower === "number") info.slower = o.slower;
  if (typeof o.faster === "number") info.faster = o.faster;
  if (Number.isInteger(o.hit)) {
    const file = path.join(siteDir, "anims", `${d.name}.umac`);
    const { header } = readUmac(file);
    const period = header.duration / info.n;
    info.auto = info.hit; // what it found, for site/hits.html
    info.hit = mod1(o.hit, info.n);
    info.t = +mod1(info.low + info.hit * period, header.duration).toFixed(4);
    info.override = true;
  }
  dances[d.name] = info;
  if (d.preview) info.previewBpm = d.bpm;
  else intensities.push({ info, intensity });
}

intensities.sort((a, b) => a.intensity - b.intensity);
const rankDenominator = Math.max(1, intensities.length - 1);
intensities.forEach(({ info }, rank) => {
  info.energy = +(rank / rankDenominator).toFixed(2);
});

fs.writeFileSync(outPath, JSON.stringify({ version: 1, dances }, null, 2) + "\n");
console.log(`${intensities.length} dances analysed -> site/dance-sync.json`);
for (const k of Object.keys(dances).slice(0, 25)) {
  const v = dances[k];
  console.log(`  ${k.padEnd(36)} n=${String(v.n).padStart(2)}  hit=${String(v.hit).padStart(2)}  t=${v.t.toFixed(2)}s  low=${v.low.toFixed(2)}s`);
}
