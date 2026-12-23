/* Classic worker. The page transfers a bounded, downmixed excerpt at a reduced sample rate. */
self.onmessage = ({ data: { samples, sampleRate, start = 0 } }) => {
  const hop = Math.round(sampleRate / 100), step = hop / sampleRate;
  const size = Math.floor(samples.length / hop);
  const unknown = { bpm: null, offset: 0, confidence: 0 };
  if (size < 350) return self.postMessage(unknown);
  const envelope = new Float32Array(size);
  const lowpass = 1 - Math.exp(-2 * Math.PI * 160 / sampleRate);
  let low = 0, previousBass = 0, previousHigh = 0, mean = 0, peak = 0;
  for (let i = 0; i < size; i++) {
    let bass = 0, high = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) {
      low += lowpass * (samples[j] - low);
      bass += low * low;
      high += (samples[j] - low) ** 2;
    }
    bass = Math.log1p(60 * Math.sqrt(bass / hop));
    high = Math.log1p(60 * Math.sqrt(high / hop));
    const attack = 0.65 * Math.max(0, bass - previousBass) + 0.35 * Math.max(0, high - previousHigh);
    previousBass = bass;
    previousHigh = high;
    mean += 0.025 * (attack - mean);
    envelope[i] = Math.max(0, attack - mean * 0.7);
    if (i > 0) peak = Math.max(peak, envelope[i]);
  }
  envelope[0] = 0; // an excerpt may begin in the middle of a note
  if (peak < 0.015) return self.postMessage(unknown);

  const minLag = Math.ceil(60 / (200 * step)), maxLag = Math.floor(60 / (60 * step));
  const ac = new Float32Array(3 * maxLag + 2);
  for (let lag = Math.floor(minLag / 2); lag < ac.length; lag++) {
    let sum = 0, a2 = 0, b2 = 0;
    for (let i = lag; i < size; i++) {
      const a = envelope[i], b = envelope[i - lag];
      sum += a * b;
      a2 += a * a;
      b2 += b * b;
    }
    ac[lag] = sum / (Math.sqrt(a2 * b2) || 1);
  }
  const near = lag => Math.max(ac[lag - 1] ?? 0, ac[lag] ?? 0, ac[lag + 1] ?? 0);
  const peaks = [];
  for (let i = 2; i < size - 2; i++) {
    const v = envelope[i];
    if (v < peak * 0.12 || v <= envelope[i - 1] || v < envelope[i + 1]) continue;
    peaks.push(i);
  }

  // Refine a candidate using onsets spaced several beats apart. Small lag rounding errors
  // accumulate over a full excerpt, especially near the ends of the searched tempo range.
  function refine(lag) {
    let sum = 0, weight = 0, j = 0;
    const spacing = Math.min(12, Math.max(2, Math.floor(size / (lag * 8))));
    for (const i of peaks) {
      const at = i + lag * spacing;
      while (j + 1 < peaks.length && Math.abs(peaks[j + 1] - at) < Math.abs(peaks[j] - at)) j++;
      const delta = peaks[j] - i;
      if (Math.abs(delta - lag * spacing) > Math.min(14, lag * 0.24)) continue;
      const w = envelope[i] * envelope[peaks[j]];
      sum += delta / spacing * w;
      weight += w;
    }
    return weight ? sum / weight : lag;
  }

  let best = null;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (ac[lag] < 0.12 || (lag > minLag && ac[lag] < ac[lag - 1]) || (lag < maxLag && ac[lag] < ac[lag + 1])) continue;
    const left = ac[lag - 1], middle = ac[lag], right = ac[lag + 1];
    const shift = Math.max(-0.5, Math.min(0.5, 0.5 * (left - right) / (left - 2 * middle + right) || 0));
    const refined = refine(lag + shift);
    let x = 0, y = 0, weight = 0;
    for (const i of peaks) {
      const angle = i * 2 * Math.PI / refined;
      x += envelope[i] * Math.cos(angle);
      y += envelope[i] * Math.sin(angle);
      weight += envelope[i];
    }
    // A half-time grid can correlate very strongly, while placing every other hit between beats.
    // Favor candidates that explain the phase of those attacks as well as the repeating interval.
    const coherence = Math.hypot(x, y) / (weight || 1);
    const bpm = 60 / (refined * step);
    const score = middle + 0.30 * near(lag * 2) + 0.18 * near(lag * 3) + 0.65 * coherence
      - 0.035 * Math.abs(Math.log2(bpm / 120));
    if (!best || score > best.score) best = { score, lag: refined, confidence: Math.min(1, 0.5 * (middle + coherence)) };
  }
  if (!best) return self.postMessage(unknown);
  const period = Math.max(0.3, Math.min(1, best.lag * step));
  const bins = new Float32Array(96);
  for (const i of peaks) {
    const phase = ((i + 0.5) * step / period) % 1;
    const bin = Math.round(phase * bins.length);
    for (let d = -3; d <= 3; d++) bins[(bin + d + bins.length) % bins.length] += envelope[i] * (4 - Math.abs(d));
  }
  let phaseBin = 0;
  for (let i = 1; i < bins.length; i++) if (bins[i] > bins[phaseBin]) phaseBin = i;
  const offset = (start + period * phaseBin / bins.length) % period;
  self.postMessage({ bpm: Math.round(6000 / period) / 100, offset, confidence: best.confidence });
};
