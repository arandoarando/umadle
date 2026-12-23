//! Where a whole song's beats, bars and drops fall, for the page's beat sync and stage effects.
//!
//! The site's songs are beat-cut loops analysed offline (tools/beats.py, with BPMs from score.py);
//! a user's songs are whole tracks, analysed here once and cached. The result is the page's custom
//! track tempo (`track.tempo`, see index.html customTempoFor and stage.js beatGrid) plus the bar,
//! loudness and drop data beats.json gives the site's songs:
//!
//! - `bpm`, `offset` (s, the first beat at or after 0), `confidence` 0-1
//! - `doubt`: the tempo isn't steady enough (or clear enough) to dance in time to
//! - `down`: which of beats 0-3 is a bar's "1"
//! - `energy`: each beat's loudness, 0-9 as a string, between the track's quiet and loud parts
//! - `drops`: beat indexes where a clearly louder section starts

use serde::{Deserialize, Serialize};

mod decode;
pub mod live;
pub use decode::{decode_mono, DecodeError};

pub const SR: u32 = 22050;
const N_FFT: usize = 2048;
const HOP: usize = 256;
const MIN_BPM: f64 = 60.0;
const MAX_BPM: f64 = 200.0;
const ONSET_LEAD: f64 = 0.025;
/// Bumped whenever the analysis changes, so cached results are redone.
pub const VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Analysis {
    pub version: u32,
    pub duration: f64,
    pub bpm: f64,
    pub offset: f64,
    pub confidence: f64,
    pub doubt: bool,
    pub down: u8,
    pub energy: String,
    pub drops: Vec<u32>,
}

/// Analyse an audio file on disk.
pub fn analyse_file(path: &std::path::Path) -> Result<Analysis, DecodeError> {
    let samples = decode_mono(path, SR)?;
    Ok(analyse(&samples))
}

/// Per-frame features at SR / HOP frames a second.
struct Features {
    fps: f64,
    /// Onset strength over all bands, 0-1.
    env: Vec<f32>,
    /// Onset strength under ~200 Hz (the kick), 0-1.
    low: Vec<f32>,
    /// 12 pitch-class energies per frame, each frame summing to 1.
    chroma: Vec<[f32; 12]>,
    /// Loudness in dB.
    db: Vec<f32>,
}

fn features(y: &[f32]) -> Features {
    use realfft::RealFftPlanner;
    let fft = RealFftPlanner::<f32>::new().plan_fft_forward(N_FFT);
    let window: Vec<f32> = (0..N_FFT)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / N_FFT as f32).cos())
        .collect();
    let bins = N_FFT / 2 + 1;
    let hz = SR as f32 / N_FFT as f32;
    let low_bins = (200.0 / hz) as usize;
    // Pitch class per bin, for 55 Hz to 5 kHz.
    let pitch: Vec<Option<usize>> = (0..bins)
        .map(|b| {
            let f = b as f32 * hz;
            (55.0..5000.0).contains(&f).then(|| ((12.0 * (f / 440.0).log2() + 69.0).round() as i32).rem_euclid(12) as usize)
        })
        .collect();

    let frames = y.len() / HOP + 1;
    let (mut env, mut low, mut chroma, mut db) = (vec![0f32; frames], vec![0f32; frames], vec![[0f32; 12]; frames], vec![0f32; frames]);
    let mut input = fft.make_input_vec();
    let mut spectrum = fft.make_output_vec();
    let mut prev = vec![0f32; bins];
    let mut cur = vec![0f32; bins];
    for f in 0..frames {
        // Centred frames (as librosa's): frame f's window is centred on sample f * HOP.
        let start = (f * HOP) as isize - (N_FFT / 2) as isize;
        let mut energy = 0f32;
        for i in 0..N_FFT {
            let at = start + i as isize;
            let s = if at < 0 { 0.0 } else { y.get(at as usize).copied().unwrap_or(0.0) };
            energy += s * s;
            input[i] = s * window[i];
        }
        db[f] = 10.0 * (energy / N_FFT as f32 + 1e-9).log10();
        fft.process(&mut input, &mut spectrum).ok();
        let (mut flux, mut low_flux) = (0f32, 0f32);
        let mut c = [0f32; 12];
        for b in 1..bins {
            let mag = spectrum[b].norm();
            // Log-compressed magnitude, as a mel/dB onset strength does.
            cur[b] = (1.0 + 1000.0 * mag).ln();
            let rise = (cur[b] - prev[b]).max(0.0);
            flux += rise;
            if b <= low_bins {
                low_flux += rise;
            }
            if let Some(p) = pitch[b] {
                c[p] += mag * mag;
            }
        }
        std::mem::swap(&mut prev, &mut cur);
        env[f] = flux / bins as f32;
        low[f] = low_flux / low_bins.max(1) as f32;
        let total: f32 = c.iter().sum::<f32>().max(1e-9);
        chroma[f] = c.map(|v| v / total);
    }
    // The first frame rises from silence.
    env[0] = 0.0;
    low[0] = 0.0;
    normalise(&mut env);
    normalise(&mut low);
    Features { fps: SR as f64 / HOP as f64, env, low, chroma, db }
}

fn normalise(v: &mut [f32]) {
    let max = v.iter().cloned().fold(0f32, f32::max);
    if max > 0.0 {
        v.iter_mut().for_each(|x| *x /= max);
    }
}

/// Mean of `curve` at each time (s), linear between frames.
fn mean_at(curve: &[f32], fps: f64, first: f64, period: f64, n: usize) -> f64 {
    let mut sum = 0.0;
    let mut count = 0;
    for k in 0..n {
        let x = (first + k as f64 * period) * fps;
        let i = x.floor() as usize;
        if i + 1 >= curve.len() {
            break;
        }
        let frac = (x - i as f64) as f32;
        sum += (curve[i] * (1.0 - frac) + curve[i + 1] * frac) as f64;
        count += 1;
    }
    if count == 0 { 0.0 } else { sum / count as f64 }
}

/// Analyse mono samples at `SR`.
pub fn analyse(y: &[f32]) -> Analysis {
    let duration = y.len() as f64 / SR as f64;
    let unknown = Analysis { version: VERSION, duration, bpm: 0.0, offset: 0.0, confidence: 0.0, doubt: true, down: 0, energy: String::new(), drops: vec![] };
    if duration < 6.0 {
        return unknown;
    }
    let ft = features(y);
    let fps = ft.fps;
    // Mean-removed, smoothed onset envelope: what the tempo and phase searches read.
    let smooth: Vec<f32> = (0..ft.env.len())
        .map(|i| {
            let a = if i > 0 { ft.env[i - 1] } else { 0.0 };
            let c = ft.env.get(i + 1).copied().unwrap_or(0.0);
            0.25 * a + 0.5 * ft.env[i] + 0.25 * c
        })
        .collect();
    if smooth.iter().cloned().fold(0f32, f32::max) < 1e-4 {
        return unknown;
    }

    // --- Tempo: autocorrelation of the onset envelope (as bpm-worker.js), favouring lags whose
    // double and triple also correlate, with a mild pull towards 120 BPM.
    let mean = smooth.iter().sum::<f32>() / smooth.len() as f32;
    let centred: Vec<f32> = smooth.iter().map(|v| v - mean).collect();
    let min_lag = (60.0 * fps / MAX_BPM).floor() as usize;
    let max_lag = (60.0 * fps / MIN_BPM).ceil() as usize;
    let ac_len = 3 * max_lag + 2;
    let mut ac = vec![0f64; ac_len];
    let n = centred.len();
    let e0: f64 = centred.iter().map(|v| (*v as f64).powi(2)).sum::<f64>().max(1e-9);
    for lag in min_lag / 2..ac_len.min(n) {
        let mut s = 0f64;
        for i in lag..n {
            s += (centred[i] * centred[i - lag]) as f64;
        }
        ac[lag] = s / e0;
    }
    let near = |l: usize| -> f64 { (l.saturating_sub(1)..=l + 1).filter_map(|j| ac.get(j).copied()).fold(f64::MIN, f64::max) };
    let mut best: Option<(f64, f64)> = None; // (score, lag)
    for lag in min_lag..=max_lag.min(ac_len - 2) {
        if ac[lag] <= 0.0 || ac[lag] < ac[lag - 1] || ac[lag] < ac[lag + 1] {
            continue;
        }
        let (l, m, r) = (ac[lag - 1], ac[lag], ac[lag + 1]);
        let denom = l - 2.0 * m + r;
        let shift = if denom.abs() > 1e-12 { (0.5 * (l - r) / denom).clamp(-0.5, 0.5) } else { 0.0 };
        let fl = lag as f64 + shift;
        let bpm = 60.0 * fps / fl;
        let score = m + 0.30 * near(lag * 2) + 0.18 * near(lag * 3) - 0.15 * (bpm / 115.0).log2().abs();
        if best.map_or(true, |(s, _)| score > s) {
            best = Some((score, fl));
        }
    }
    let Some((_, lag)) = best else { return unknown };

    // --- Period and phase: a comb over the whole track at periods within 2% of the estimate. A long
    // song needs the period exact to a fraction of a percent, or the grid drifts off by the end.
    let comb = |period: f64| -> (f64, f64) {
        let steps = (period * fps).ceil() as usize * 2;
        let beats = (duration / period) as usize;
        (0..steps)
            .map(|s| {
                let first = s as f64 * period / steps as f64;
                (mean_at(&smooth, fps, first, period, beats), first)
            })
            .fold((f64::MIN, 0.0), |a, b| if b.0 > a.0 { b } else { a })
    };
    let coarse = lag / fps;
    let mut grid = (f64::MIN, 0.0, coarse); // (score, first beat, period)
    for i in -40..=40 {
        let period = coarse * (1.0 + i as f64 * 0.0005);
        let (score, first) = comb(period);
        if score > grid.0 {
            grid = (score, first, period);
        }
    }
    let (_, mut first, period) = grid;
    let beats = ((duration - first) / period).floor().max(1.0) as usize;
    // Off-beat hats can out-score the beat itself; the kick sits on the beat.
    let half = (first + period / 2.0) % period;
    if mean_at(&ft.low, fps, half, period, beats) > 1.3 * mean_at(&ft.low, fps, first, period, beats) {
        first = half;
    }

    // --- Confidence and steadiness: how far the grid's onsets stand above the envelope's average,
    // and whether each 20 s window still lines up with the same grid (a drifting live band or a
    // tempo change doesn't).
    let avg = smooth.iter().map(|v| *v as f64).sum::<f64>() / smooth.len() as f64;
    let on_grid = mean_at(&smooth, fps, first, period, beats);
    let contrast = (on_grid / avg.max(1e-9) - 1.0).max(0.0);
    let confidence = (contrast / 2.0).min(1.0);
    let window = (20.0 / period).round().max(8.0) as usize;
    let (mut windows, mut steady) = (0, 0);
    let mut w = 0;
    while w + window <= beats {
        let t0 = first + w as f64 * period;
        // Best phase within this window, as a fraction of a beat from the global grid.
        let steps = 24;
        let (mut bs, mut bp) = (f64::MIN, 0);
        for s in 0..steps {
            let shift = (s as f64 / steps as f64 - 0.5) * period;
            let v = mean_at(&smooth, fps, t0 + shift, period, window);
            if v > bs {
                bs = v;
                bp = s as i32 - steps as i32 / 2;
            }
        }
        windows += 1;
        if bp.abs() <= 2 {
            steady += 1;
        }
        w += window;
    }
    let steadiness = if windows == 0 { 1.0 } else { steady as f64 / windows as f64 };
    let doubt = confidence < 0.12 || steadiness < 0.6;

    // --- Beat times, from the first beat at or after 0. Spectral flux rises as a hit enters the
    // window, about 25 ms before the hit itself (measured on a click track and against beats.json).
    let first = (first + ONSET_LEAD).rem_euclid(period);
    let n_beats = ((duration - first) / period).floor() as usize + 1;
    let times: Vec<f64> = (0..n_beats).map(|k| first + k as f64 * period).collect();
    let frame = |t: f64| ((t * fps).round() as usize).min(ft.env.len() - 1);
    let bounds: Vec<usize> = times.iter().map(|t| frame(*t)).chain(std::iter::once(ft.env.len())).collect();

    // --- Downbeat: kick and harmony change, per beat-in-bar position.
    let beat_chroma: Vec<[f32; 12]> = bounds
        .windows(2)
        .map(|w| {
            let (a, b) = (w[0], w[1].max(w[0] + 1).min(ft.chroma.len()));
            let mut c = [0f32; 12];
            for f in a..b {
                for p in 0..12 {
                    c[p] += ft.chroma[f][p];
                }
            }
            c.map(|v| v / (b - a).max(1) as f32)
        })
        .collect();
    let novelty: Vec<f64> = (0..n_beats)
        .map(|k| if k == 0 { 0.0 } else { beat_chroma[k].iter().zip(&beat_chroma[k - 1]).map(|(a, b)| ((a - b) as f64).powi(2)).sum::<f64>().sqrt() })
        .collect();
    let kick: Vec<f64> = times.iter().map(|t| ft.low[frame(*t)] as f64).collect();
    let z = |v: &[f64]| -> Vec<f64> {
        let m = v.iter().sum::<f64>() / v.len().max(1) as f64;
        let sd = (v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / v.len().max(1) as f64).sqrt();
        v.iter().map(|x| (x - m) / if sd > 0.0 { sd } else { 1.0 }).collect()
    };
    let (zk, zn) = (z(&kick), z(&novelty));
    let per_pos: Vec<f64> = (0..4.min(n_beats))
        .map(|m| {
            let idx: Vec<usize> = (m..n_beats).step_by(4).collect();
            idx.iter().map(|&i| zk[i] + zn[i]).sum::<f64>() / idx.len().max(1) as f64
        })
        .collect();
    let down = per_pos.iter().enumerate().fold((0, f64::MIN), |a, (i, v)| if *v > a.1 { (i, *v) } else { a }).0 as u8;

    // --- Loudness per beat, 0-1 between the track's 5th and 95th percentile.
    let beat_db: Vec<f64> = bounds
        .windows(2)
        .map(|w| {
            let (a, b) = (w[0], w[1].max(w[0] + 1).min(ft.db.len()));
            ft.db[a..b].iter().map(|v| *v as f64).sum::<f64>() / (b - a).max(1) as f64
        })
        .collect();
    let mut sorted = beat_db.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let pct = |p: f64| sorted[((sorted.len() - 1) as f64 * p).round() as usize];
    let (lo, hi) = (pct(0.05), pct(0.95));
    let level: Vec<f64> = beat_db.iter().map(|v| ((v - lo) / if hi > lo { hi - lo } else { 1.0 }).clamp(0.0, 1.0)).collect();
    let energy: String = level.iter().map(|v| char::from(b'0' + (v * 10.0).min(9.0) as u8)).collect();

    // --- Drops: per bar from the downbeat, the next four bars against the four before (no wrap:
    // these are whole songs, not loops). At most eight, eight bars apart.
    let bar_starts: Vec<usize> = (down as usize..n_beats).step_by(4).collect();
    let bars: Vec<f64> = bar_starts.iter().map(|&s| (s..(s + 4).min(n_beats)).map(|k| level[k]).sum::<f64>() / 4.0).collect();
    let mut cands = vec![];
    for b in 4..bars.len().saturating_sub(3) {
        let after = bars[b..b + 4].iter().sum::<f64>() / 4.0;
        let before = bars[b - 4..b].iter().sum::<f64>() / 4.0;
        if after - before > 0.12 && after > 0.5 {
            cands.push((after - before, b));
        }
    }
    cands.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    let mut picked: Vec<usize> = vec![];
    for (_, b) in cands {
        if picked.len() == 8 {
            break;
        }
        if picked.iter().all(|c| c.abs_diff(b) >= 8) {
            picked.push(b);
        }
    }
    let mut drops: Vec<u32> = picked.iter().map(|&b| bar_starts[b] as u32).collect();
    drops.sort();

    Analysis {
        version: VERSION,
        duration,
        bpm: (6000.0 / period).round() / 100.0,
        offset: (first * 10000.0).round() / 10000.0,
        confidence: (confidence * 100.0).round() / 100.0,
        doubt,
        down,
        energy,
        drops,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A click track: the analysis must find its tempo and phase.
    #[test]
    fn click_track() {
        let bpm = 128.0;
        let offset = 0.31;
        let secs = 60.0;
        let mut y = vec![0f32; (secs * SR as f64) as usize];
        let period = 60.0 / bpm;
        let mut k = 0;
        loop {
            let t = offset + k as f64 * period;
            if t >= secs { break; }
            let at = (t * SR as f64) as usize;
            // Kick on every beat, louder on the bar's 1.
            let amp = if k % 4 == 2 { 1.0 } else { 0.5 };
            for i in 0..2000 {
                if let Some(s) = y.get_mut(at + i) {
                    *s += amp * (-(i as f32) / 300.0).exp() * (2.0 * std::f32::consts::PI * 60.0 * i as f32 / SR as f32).sin();
                }
            }
            k += 1;
        }
        let a = analyse(&y);
        assert!((a.bpm - bpm).abs() < 0.3, "bpm {}", a.bpm);
        assert!((a.offset - offset).abs() < 0.02 || (a.offset - offset).abs() > period - 0.02, "offset {}", a.offset);
        assert!(!a.doubt, "{a:?}");
    }
}
