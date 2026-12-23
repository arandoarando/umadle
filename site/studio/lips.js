// Lip sync: listens to a sound once and works out how open her mouth should be, and what shape, ten times a second.
// It goes by how loud the voice is and how bright (ee and eh ring high, oh and oo low), so it suits any language.
// On a stereo song it listens to the middle of the mix, where the singer is.
import { clamp } from "./util.js?v=aacc31de";

const RATE = 16000, SIZE = 1024, FPS = 30, HOLD = 3; // a mouth shape lasts three frames of thirty
// The mouths she has (umac.js EXPRESSIONS, by a face that wears each): ah, big ah, ee, eh, oh, oo.
const SHAPES = { a: "Open Smile", wide: "Beam", i: "Cool Wink", e: "Hype", o: "Shocked", u: "Crying" };
export const SHUT = "Smile";

const cos = new Float32Array(SIZE / 2), sin = new Float32Array(SIZE / 2), hann = new Float32Array(SIZE), order = new Uint16Array(SIZE);
for (let i = 0; i < SIZE / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / SIZE); sin[i] = Math.sin(2 * Math.PI * i / SIZE); }
for (let i = 0; i < SIZE; i++) { hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE); let r = 0; for (let b = 0; 1 << b < SIZE; b++) if (i >> b & 1) r |= SIZE >> 1 >> b; order[i] = r; }
// In place. Two real signals go in as the real and imaginary parts, and are told apart after.
function fft(re, im) {
  for (let i = 0; i < SIZE; i++) { const j = order[i]; if (j > i) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; } }
  for (let n = 2; n <= SIZE; n <<= 1) for (let half = n >> 1, step = SIZE / n, i = 0; i < SIZE; i += n) for (let k = 0; k < half; k++) {
    const c = cos[k * step], s = sin[k * step], a = i + k, b = a + half, x = re[b] * c + im[b] * s, y = im[b] * c - re[b] * s;
    re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
  }
}
const percentile = (list, p) => list.length ? list[Math.min(list.length - 1, Math.floor(p * list.length))] : 0;
const breathe = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });

async function analyse(buffer) {
  const L = buffer.getChannelData(0), R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L, k = buffer.sampleRate / RATE, count = Math.max(1, Math.ceil(buffer.duration * FPS));
  const loud = new Float32Array(count), bright = new Float32Array(count), re = new Float32Array(SIZE), im = new Float32Array(SIZE), bin = hz => Math.round(hz * SIZE / RATE), lo = bin(220), mid = bin(1300), top = bin(3600);
  let since = performance.now();
  for (let f = 0; f < count; f++) {
    const at = Math.round((f + 0.5) / FPS * RATE) - SIZE / 2;
    for (let i = 0; i < SIZE; i++) {
      const a = Math.floor((at + i) * k), b = Math.min(L.length, Math.floor((at + i + 1) * k));
      let l = 0, r = 0;
      for (let j = Math.max(0, a); j < b; j++) { l += L[j]; r += R[j]; }
      const n = Math.max(1, b - a);
      re[i] = (l + r) / n * hann[i]; im[i] = (l - r) / n * hann[i]; // the middle, and the sides
    }
    fft(re, im);
    let low = 0, high = 0;
    for (let b = lo; b < top; b++) {
      const c = SIZE - b, m = Math.hypot(re[b] + re[c], im[b] - im[c]) / 2, s = Math.hypot(im[b] + im[c], re[c] - re[b]) / 2, v = Math.max(0, m - 1.1 * s) ** 2;
      if (b < mid) low += v; else high += v;
    }
    loud[f] = 10 * Math.log10(low + high + 1e-7);
    bright[f] = Math.log((high + 1e-7) / (low + 1e-7));
    if (performance.now() - since > 12) { await breathe(); since = performance.now(); }
  }
  const sorted = Float32Array.from(loud).sort(), peak = percentile(sorted, 0.95), gate = peak - 24, busy = sorted.filter(x => x > gate).length / count > 0.85;
  const open = new Float32Array(count);
  for (let f = 0; f < count; f++) {
    let o = clamp((loud[f] - gate) / 20, 0, 1);
    if (busy) { // music under the voice never goes quiet: go by the syllables standing out of it
      let floor = Infinity;
      for (let j = Math.max(0, f - 12); j <= Math.min(count - 1, f + 12); j++) floor = Math.min(floor, loud[j]);
      o *= clamp((loud[f] - floor - 1) / 5, 0, 1);
    }
    open[f] = peak < -45 ? 0 : o;
  }
  // Bright and dark are judged against the rest of this voice, so everyone gets the whole range of shapes.
  // A mouth wide open and one barely open are ranked apart: loud singing sounds darker all round.
  const all = Float32Array.from(bright.filter((_, f) => open[f] > 0.15)).sort(), big = Float32Array.from(bright.filter((_, f) => open[f] > 0.42)).sort(), slots = Math.ceil(count / HOLD), out = { open: new Float32Array(slots), bright: new Float32Array(slots), quiet: new Uint8Array(slots) };
  const rank = (v, o) => { const sung = o > 0.42 && big.length > 40 ? big : all; let a = 0, b = sung.length; while (a < b) { const m = (a + b) >> 1; if (sung[m] < v) a = m + 1; else b = m; } return sung.length ? a / sung.length : 0.5; };
  for (let i = 0; i < slots; i++) { let o = 0, b = 0; for (let j = 0; j < HOLD; j++) { const f = Math.min(count - 1, i * HOLD + j); if (open[f] > o) { o = open[f]; b = bright[f]; } } out.open[i] = o; out.bright[i] = rank(b, o); }
  for (let i = 0; i < slots; i++) { let any = false; for (let j = Math.max(0, i - 7); j <= Math.min(slots - 1, i + 7); j++) any ||= out.open[j] > 0.15; out.quiet[i] = any ? 0 : 1; }
  return out;
}

export function createLips({ onReady }) {
  const heard = new WeakMap(), busy = new Set();
  function listen(buffer) {
    const got = heard.get(buffer);
    if (got !== undefined) return got;
    heard.set(buffer, null);
    const p = analyse(buffer).then(x => heard.set(buffer, x), e => console.warn("Lip sync", e)).finally(() => { busy.delete(p); onReady?.(); });
    busy.add(p);
    return null;
  }
  return {
    listen,
    // at: { buffer, t }. A face whose mouth fits, SHUT between syllables, or null while nobody's singing.
    mouthAt({ buffer, t }, amount = 1) {
      const T = listen(buffer), i = T ? Math.floor(t * FPS / HOLD) : -1;
      if (!T || i < 0 || i >= T.open.length || T.quiet[i]) return null;
      const o = T.open[i] * amount, b = T.bright[i];
      if (o < 0.16) return SHUT;
      if (o < 0.42) return b > 0.55 ? SHAPES.i : SHAPES.u;
      return b > 0.76 ? (o > 0.75 ? SHAPES.e : SHAPES.i) : b > 0.27 ? (o > 0.9 ? SHAPES.wide : SHAPES.a) : SHAPES.o;
    },
    ready: () => Promise.all([...busy]), get busy() { return busy.size; },
  };
}
