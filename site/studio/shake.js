// Camera shake: how somebody (or something) carrying the camera moves it, and how the music does. All of it is worked
// out from the time alone, so scrubbing, playing and exporting film the same thing. A shake is { x, y, z } metres to the
// camera's right, up and forward, { pitch, yaw, roll } degrees, and `zoom` (1: none).
import { clamp } from "./util.js?v=aacc31de";

export const SHAKES = [["handheld", "Handheld"], ["walk", "Walking"], ["run", "Running"], ["car", "Bumpy ride"], ["sea", "At sea"], ["quake", "Earthquake"]];
export const BEAT_SHAKES = [["kick", "Upward kick"], ["jolt", "Random jolt"], ["sway", "Side to side"], ["zoom", "Zoom"]];
export const BEAT_WHEN = [["beat", "Every beat"], ["two", "Every other beat"], ["bar", "First of each bar"], ["drop", "Drops only"]];

const TAU = Math.PI * 2, DEG = Math.PI / 180, { sin, cos, exp, floor } = Math;
const hash = (i, s) => { const x = sin(i * 127.1 + s * 311.7) * 43758.5453; return x - floor(x); };
const soft = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
// Smooth and never repeating, -1 to 1, about once a unit.
const noise = (t, s) => { const i = floor(t), a = hash(i, s), b = hash(i + 1, s); return (a + (b - a) * soft(t - i)) * 2 - 1; };
const none = () => ({ x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, zoom: 1 });

// --- Being carried: `t` seconds in (at the shake's own speed), at full strength ---
const STYLES = {
  // Two steps to a stride: up and down with each step, over to the side with each stride.
  walk(t, s) {
    const a = TAU * 0.95 * t;
    return { x: 0.035 * sin(a), y: -0.035 * cos(2 * a), z: 0, pitch: 0.5 * cos(2 * a - 0.7) + 0.35 * noise(t * 1.1, s), yaw: 0.5 * sin(a + 0.4) + 0.4 * noise(t * 0.9, s + 1), roll: 0.9 * sin(a - 0.3) };
  },
  // In the air between steps, with a jolt at each landing.
  run(t, s) {
    const steps = 2.9 * t, k = floor(steps), u = steps - k, side = k % 2 ? 1 : -1, land = soft(u / 0.12) * exp(-6 * u) * (1 - u), hop = 4 * u * (1 - u), a = Math.PI * steps;
    return { x: -0.05 * cos(a), y: 0.09 * (hop - 0.6) - 0.05 * land, z: 0.02 * hop, pitch: -3.2 * land + 0.5 * noise(t * 2.1, s), yaw: 0.9 * sin(a + 0.5) + 0.6 * noise(t * 1.7, s + 1), roll: 1.3 * cos(a) + 1.6 * side * land };
  },
  // A buzz from the road, and every so often a bump.
  car(t, s) {
    let bump = 0, tip = 0;
    for (const i of [floor(t / 0.6) - 1, floor(t / 0.6)]) {
      const at = i * 0.6 + hash(i, s + 9) * 0.35, age = t - at, size = hash(i, s + 8);
      if (size < 0.55 || age <= 0) continue;
      const b = (size - 0.3) * 1.4 * soft(age / 0.04) * exp(-age / 0.13) * soft((0.85 - age) / 0.2);
      bump += b * cos(TAU * 3.6 * age); tip += b * sin(TAU * 2.4 * age) * (hash(i, s + 7) < 0.5 ? -1 : 1);
    }
    return { x: 0.012 * noise(t * 5, s), y: 0.012 * noise(t * 13, s + 1) + 0.1 * bump, z: 0, pitch: 0.22 * noise(t * 15, s + 2) + 2 * bump, yaw: 0.16 * noise(t * 11, s + 3) + 0.5 * noise(t * 0.8, s + 4), roll: 0.25 * noise(t * 9, s + 5) + 0.6 * noise(t * 0.7, s + 6) + 1.8 * tip };
  },
  sea(t, s) {
    const a = TAU * 0.13 * t;
    return { x: 0.1 * sin(a * 0.71 + s), y: 0.13 * sin(a * 1.27 + s * 2), z: 0.03 * sin(a * 0.9), pitch: 1.7 * sin(a * 1.27 + s * 2 - 1.1) + 0.4 * sin(a * 2.3 + 1), yaw: 0.9 * sin(a * 0.53 + 2), roll: 4.6 * sin(a + s) + 1.2 * sin(a * 1.83 + 0.6) };
  },
  quake(t, s) {
    const k = 0.7 + 0.3 * noise(t * 0.9, s + 20), n = i => k * (0.65 * noise(t * 11, s + i) + 0.35 * noise(t * 23, s + i + 40)), slow = i => noise(t * 1.6, s + i + 60);
    return { x: 0.09 * n(0) + 0.05 * slow(0), y: 0.09 * n(1), z: 0.03 * n(2), pitch: 2.8 * n(3), yaw: 2.4 * n(4) + 0.8 * slow(1), roll: 3 * n(5) + 1 * slow(2) };
  },
};
// (Handheld isn't here: it's the one every camera had before there were others, and the engine films it as it always did.)
export const carried = (kind, t, seed) => ({ ...none(), ...STYLES[kind]?.(t, seed) });

// How far into its shaking it is: the seconds gone by, each counted at the speed it had. (Just the time multiplied by
// a speed that's changing would race through everything that's been.)
const STEP = 1 / 30, sums = new WeakMap(); // the speed's keyframes -> { sig, at: [the sum at each step] }
export function phaseAt(track, speed, t) { // speed: time -> speed
  if (!track?.length) return t * speed(t);
  const sig = JSON.stringify(track);
  let S = sums.get(track);
  if (S?.sig !== sig) sums.set(track, S = { sig, at: [0], last: speed(0) });
  const i = Math.max(0, floor(t / STEP + 1e-6));
  while (S.at.length <= i) { const v = speed(S.at.length * STEP); S.at.push(S.at.at(-1) + (S.last + v) / 2 * STEP); S.last = v; }
  return S.at[i] + (speed(i * STEP) + speed(t)) / 2 * Math.max(0, t - i * STEP);
}

// --- To the beat ---
// How each beat of a song ranks among them all, 0 (the quietest) to 1: how loud it is, then where it falls in its bar.
const ranks = new WeakMap(), IN_BAR = [0.3, 0, 0.2, 0.1], mod = (a, n) => ((a % n) + n) % n;
function rankOf(grid, k) {
  const place = mod(k - grid.down, 4);
  if (!grid.energy) return [0.88, 0.13, 0.63, 0.38][place];
  let R = ranks.get(grid.energy);
  if (!R) {
    const n = grid.energy.length, loud = i => grid.energy[i] * 9 + IN_BAR[mod(i - grid.down, 4)] + (grid.drops.includes(i) ? 5 : 0), order = Array.from({ length: n }, (_, i) => i).sort((a, b) => loud(a) - loud(b) || hash(a, 3) - hash(b, 3));
    R = new Float32Array(n);
    order.forEach((i, at) => { R[i] = (at + 0.5) / n; });
    ranks.set(grid.energy, R);
  }
  return R[mod(k, R.length)];
}
// How hard beat `k` shakes it. sense: 0, the loudest few in a hundred; 1, every one.
export function beatWeight(grid, k, on, sense) {
  if (on === "drop" || on === "two" && mod(k - grid.down, 2) || on === "bar" && mod(k - grid.down, 4)) return 0;
  const w = soft((rankOf(grid, k) - (0.96 - 1.06 * sense)) / (0.02 + 0.08 * sense));
  return w * (grid.energy ? 0.6 + 0.4 * grid.energy[mod(k, grid.energy.length)] : 0.9);
}
const HITS = {
  kick: (age, i, m, w) => { const d = w * soft(age / 0.03) * exp(-age / (0.11 * m)) * cos(TAU * 4 * Math.max(0, age - 0.03)); return { y: 0.05 * d, pitch: 2.6 * d }; },
  jolt: (age, i, m, w) => { const d = w * soft(age / 0.03) * exp(-age / (0.1 * m)) * cos(TAU * 6 * Math.max(0, age - 0.03)), a = TAU * hash(i, 5); return { x: 0.03 * d * cos(a), y: 0.03 * d * sin(a), pitch: 2.4 * d * sin(a), yaw: 2.4 * d * cos(a), roll: 2 * d * (hash(i, 6) < 0.5 ? -1 : 1) }; },
  sway: (age, i, m, w) => { const d = w * soft(age / 0.09) * exp(-age / (0.24 * m)) * (mod(i, 2) ? 1 : -1); return { x: 0.07 * d, yaw: 1.2 * d, roll: 3.2 * d }; },
  zoom: (age, i, m, w) => ({ zoom: 0.18 * w * soft(age / 0.035) * exp(-age / (0.16 * m)) }),
};
// b: { grid, t (seconds into the song), dropAge, dropSeed }
export function onTheBeat(b, kind, on, sense) {
  const out = none(), { grid } = b, hit = HITS[kind] ?? HITS.kick, add = d => { for (const k in d) out[k] += d[k]; };
  const looped = grid.duration && b.t >= grid.duration, beats = ((looped ? b.t % grid.duration : b.t) - grid.offset) / grid.period, k = floor(beats), LAST = 1.1;
  for (let i = k; (beats - i) * grid.period < LAST; i--) { // the last few are still settling
    if (i < 0 && !looped) break;
    const age = (beats - i) * grid.period, w = beatWeight(grid, i, on, sense);
    if (w > 0) add(hit(age, i, 1, w * soft((LAST - age) / 0.2)));
  }
  if (b.dropAge > 0 && b.dropAge < 2) add(hit(b.dropAge, b.dropSeed, 2.2, 1.5 * soft((2 - b.dropAge) / 0.5)));
  return out;
}

// Moves a camera ({ position, target, roll, fov }, changed in place) by a shake `k` times as strong.
export function applyShake(s, d, k = 1) {
  const f = s.target.map((n, i) => n - s.position[i]), far = Math.hypot(...f) || 1, flat = Math.hypot(f[0], f[2]);
  const F = f.map(n => n / far), R = flat > 1e-6 ? [-f[2] / flat, 0, f[0] / flat] : [1, 0, 0], U = [R[1] * F[2] - R[2] * F[1], R[2] * F[0] - R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
  const p = d.pitch * k * DEG, y = d.yaw * k * DEG, a = cos(p) * cos(y), b = cos(p) * sin(y), c = sin(p);
  for (let i = 0; i < 3; i++) {
    s.position[i] += (R[i] * d.x + U[i] * d.y + F[i] * d.z) * k;
    s.target[i] = s.position[i] + (F[i] * a + R[i] * b + U[i] * c) * far;
  }
  s.roll += d.roll * k;
  if (d.zoom !== 1) s.fov = Math.atan(Math.tan(s.fov * DEG / 2) / (1 + (d.zoom - 1) * k)) * 2 / DEG;
  return s;
}
