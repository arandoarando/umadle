//! Real-time beat tracking for device audio (whatever the PC or phone is playing).
//!
//! Push interleaved samples as they're captured. About twice a second (`update`) it re-reads the
//! last 8 s of onset envelope for the tempo (the same autocorrelation as the file analysis, with
//! hysteresis so it doesn't flip between tempos), lines a comb up with the last 6 s for the phase,
//! and reports how long until the next beat, counted from the newest sample pushed.

use realfft::{RealFftPlanner, RealToComplex};
use serde::Serialize;
use std::sync::Arc;

const SR: f64 = 22050.0;
const N_FFT: usize = 1024;
const HOP: usize = 256;
const FPS: f64 = SR / HOP as f64;
const KEEP_FRAMES: usize = (12.0 * FPS) as usize;
const TEMPO_FRAMES: usize = (8.0 * FPS) as usize;
const PHASE_FRAMES: usize = (6.0 * FPS) as usize;
const UPDATE_FRAMES: usize = (0.5 * FPS) as usize;
const ONSET_LEAD: f64 = 0.02;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LiveBeat {
    pub bpm: f64,
    /// Seconds from the newest sample pushed until the next beat.
    pub next: f64,
    pub confidence: f64,
    /// Loudness, 0-1 against the last minute or so.
    pub level: f64,
    /// A clearly louder section just started.
    pub drop: bool,
    /// Nothing much is playing.
    pub silent: bool,
}

pub struct LiveTracker {
    in_rate: f64,
    channels: usize,
    // Streaming downmix and resample to SR.
    pos: f64,
    acc: f32,
    acc_n: u32,
    ring: Vec<f32>,
    since_hop: usize,
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
    prev_mag: Vec<f32>,
    env: Vec<f32>,
    /// Onset strength under ~200 Hz (the kick).
    low: Vec<f32>,
    db: Vec<f32>,
    since_update: usize,
    // Tempo state.
    period: Option<f64>,
    candidate: Option<(f64, u32)>,
    lo_db: f32,
    hi_db: f32,
    last_drop_frame: usize,
    frames_total: usize,
}

impl LiveTracker {
    pub fn new(in_rate: u32, channels: u16) -> Self {
        let fft = RealFftPlanner::<f32>::new().plan_fft_forward(N_FFT);
        let window = (0..N_FFT).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / N_FFT as f32).cos()).collect();
        LiveTracker {
            in_rate: in_rate as f64, channels: channels.max(1) as usize, pos: 0.0, acc: 0.0, acc_n: 0,
            ring: vec![0.0; N_FFT], since_hop: 0, fft, window, prev_mag: vec![0.0; N_FFT / 2 + 1],
            env: Vec::with_capacity(KEEP_FRAMES + 64), low: Vec::with_capacity(KEEP_FRAMES + 64), db: Vec::with_capacity(KEEP_FRAMES + 64), since_update: 0,
            period: None, candidate: None, lo_db: -50.0, hi_db: -10.0, last_drop_frame: 0, frames_total: 0,
        }
    }

    /// Push interleaved samples; returns a new estimate whenever one is due.
    pub fn push(&mut self, interleaved: &[f32]) -> Option<LiveBeat> {
        let ratio = self.in_rate / SR;
        let mut out = None;
        for frame in interleaved.chunks(self.channels) {
            self.acc += frame.iter().sum::<f32>() / self.channels as f32;
            self.acc_n += 1;
            self.pos += 1.0;
            if self.pos >= ratio {
                self.pos -= ratio;
                let s = self.acc / self.acc_n as f32;
                self.acc = 0.0;
                self.acc_n = 0;
                self.ring.rotate_left(1);
                self.ring[N_FFT - 1] = s;
                self.since_hop += 1;
                if self.since_hop >= HOP {
                    self.since_hop = 0;
                    self.frame();
                    self.since_update += 1;
                    if self.since_update >= UPDATE_FRAMES {
                        self.since_update = 0;
                        out = self.update();
                    }
                }
            }
        }
        out
    }

    fn frame(&mut self) {
        let mut input: Vec<f32> = self.ring.iter().zip(&self.window).map(|(s, w)| s * w).collect();
        let energy: f32 = self.ring.iter().map(|s| s * s).sum::<f32>() / N_FFT as f32;
        let mut spec = self.fft.make_output_vec();
        self.fft.process(&mut input, &mut spec).ok();
        let (mut flux, mut low) = (0f32, 0f32);
        let low_bins = (200.0 / (SR / N_FFT as f64)) as usize;
        for (b, c) in spec.iter().enumerate().skip(1) {
            let m = (1.0 + 1000.0 * c.norm()).ln();
            let rise = (m - self.prev_mag[b]).max(0.0);
            flux += rise;
            if b <= low_bins {
                low += rise;
            }
            self.prev_mag[b] = m;
        }
        self.env.push(flux / spec.len() as f32);
        self.low.push(low / low_bins.max(1) as f32);
        self.db.push(10.0 * (energy + 1e-9).log10());
        self.frames_total += 1;
        if self.env.len() > KEEP_FRAMES {
            let cut = self.env.len() - KEEP_FRAMES;
            self.env.drain(..cut);
            self.low.drain(..cut);
            self.db.drain(..cut);
        }
    }

    fn update(&mut self) -> Option<LiveBeat> {
        let n = self.env.len();
        if n < (4.0 * FPS) as usize {
            return None;
        }
        // Loudness: the last half second against a slowly adapting quiet-loud range.
        let recent_db = mean(&self.db[n - UPDATE_FRAMES..]);
        self.hi_db = if recent_db > self.hi_db { recent_db } else { self.hi_db - 0.05 };
        self.lo_db = if recent_db < self.lo_db { recent_db } else { self.lo_db + 0.02 };
        let level = ((recent_db - self.lo_db) / (self.hi_db - self.lo_db).max(6.0)).clamp(0.0, 1.0) as f64;
        let silent = recent_db < -55.0;

        let tempo_env = smooth(&self.env[n.saturating_sub(TEMPO_FRAMES)..]);
        let estimate = estimate_period(&tempo_env);
        // Hysteresis: small moves are followed smoothly; a different tempo has to be seen three
        // updates running (1.5 s) before it's taken.
        if let Some((p, _)) = estimate {
            match self.period {
                Some(cur) if (p / cur - 1.0).abs() < 0.03 => self.period = Some(cur * 0.8 + p * 0.2),
                Some(_) => {
                    let seen = match self.candidate {
                        Some((c, k)) if (p / c - 1.0).abs() < 0.03 => k + 1,
                        _ => 1,
                    };
                    self.candidate = Some((p, seen));
                    if seen >= 3 {
                        self.period = Some(p);
                        self.candidate = None;
                    }
                }
                None => self.period = Some(p),
            }
        }
        let period = self.period?;
        let confidence = estimate.map_or(0.0, |(_, c)| c);

        // Phase over the last 6 s at this period: where the newest beat fell, then the next.
        let phase_env = smooth(&self.env[n.saturating_sub(PHASE_FRAMES)..]);
        let pf = period * FPS;
        let steps = (pf.ceil() as usize).max(8) * 2;
        // Mean of `curve` on the grid whose newest point is `shift` frames back from its end.
        let grid = |curve: &[f32], shift: f64| -> f64 {
            let m = curve.len();
            let (mut sum, mut k) = (0.0, 0);
            loop {
                let x = (m - 1) as f64 - shift - k as f64 * pf;
                if x < 1.0 {
                    break;
                }
                let i = x.floor() as usize;
                let f = (x - i as f64) as f32;
                sum += (curve[i] * (1.0 - f) + curve[(i + 1).min(m - 1)] * f) as f64;
                k += 1;
            }
            sum / k.max(1) as f64
        };
        let (mut best, mut best_shift) = (f64::MIN, 0.0);
        for s in 0..steps {
            let shift = s as f64 * pf / steps as f64;
            let v = grid(&phase_env, shift);
            if v > best {
                best = v;
                best_shift = shift;
            }
        }
        // Off-beat hats can out-score the beat; the kick sits on it (as in the file analysis).
        let low_env = smooth(&self.low[n.saturating_sub(PHASE_FRAMES)..]);
        let half = (best_shift + pf / 2.0) % pf;
        if grid(&low_env, half) > 1.3 * grid(&low_env, best_shift) {
            best_shift = half;
        }
        // The newest beat was best_shift frames ago (plus the onset lead and the FFT window's centre).
        let ago = best_shift / FPS + (N_FFT as f64 / 2.0) / SR - ONSET_LEAD;
        let next = (period - ago).rem_euclid(period);

        // Drops: the last 2 s clearly louder than the 8 s before, at most every 8 s.
        let two = (2.0 * FPS) as usize;
        let mut drop = false;
        if n > two * 5 && self.frames_total - self.last_drop_frame > (8.0 * FPS) as usize {
            let now_db = mean(&self.db[n - two..]);
            let before = mean(&self.db[n - two * 5..n - two]);
            let range = (self.hi_db - self.lo_db).max(6.0);
            if (now_db - before) / range > 0.25 && level > 0.6 {
                drop = true;
                self.last_drop_frame = self.frames_total;
            }
        }
        Some(LiveBeat {
            bpm: (6000.0 / period).round() / 100.0,
            next,
            confidence: (confidence * 100.0).round() / 100.0,
            level: (level * 100.0).round() / 100.0,
            drop,
            silent,
        })
    }
}

fn mean(v: &[f32]) -> f32 {
    v.iter().sum::<f32>() / v.len().max(1) as f32
}

fn smooth(env: &[f32]) -> Vec<f32> {
    (0..env.len())
        .map(|i| 0.25 * env.get(i.wrapping_sub(1)).copied().unwrap_or(0.0) + 0.5 * env[i] + 0.25 * env.get(i + 1).copied().unwrap_or(0.0))
        .collect()
}

/// The beat period (s) of an onset envelope at FPS, with a 0-1 confidence.
fn estimate_period(env: &[f32]) -> Option<(f64, f64)> {
    let n = env.len();
    let mean = env.iter().sum::<f32>() / n as f32;
    let c: Vec<f32> = env.iter().map(|v| v - mean).collect();
    let e0: f64 = c.iter().map(|v| (*v as f64).powi(2)).sum::<f64>();
    if e0 < 1e-9 {
        return None;
    }
    let min_lag = (60.0 * FPS / 200.0).floor() as usize;
    let max_lag = (60.0 * FPS / 60.0).ceil() as usize;
    let len = (3 * max_lag + 2).min(n);
    let mut ac = vec![0f64; len];
    for lag in min_lag / 2..len {
        ac[lag] = (lag..n).map(|i| (c[i] * c[i - lag]) as f64).sum::<f64>() / e0;
    }
    let near = |l: usize| (l.saturating_sub(1)..=l + 1).filter_map(|j| ac.get(j).copied()).fold(0.0, f64::max);
    let mut best: Option<(f64, f64, f64)> = None;
    for lag in min_lag..=max_lag.min(len.saturating_sub(2)) {
        if ac[lag] <= 0.0 || ac[lag] < ac[lag - 1] || ac[lag] < ac[lag + 1] {
            continue;
        }
        let (l, m, r) = (ac[lag - 1], ac[lag], ac[lag + 1]);
        let d = l - 2.0 * m + r;
        let shift = if d.abs() > 1e-12 { (0.5 * (l - r) / d).clamp(-0.5, 0.5) } else { 0.0 };
        let fl = lag as f64 + shift;
        let bpm = 60.0 * FPS / fl;
        let score = m + 0.30 * near(lag * 2) + 0.18 * near(lag * 3) - 0.15 * (bpm / 115.0).log2().abs();
        if best.map_or(true, |b| score > b.0) {
            best = Some((score, fl, m));
        }
    }
    best.map(|(_, fl, m)| (fl / FPS, m.clamp(0.0, 1.0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_a_click_track() {
        let rate = 48000u32;
        let bpm = 124.0;
        let period = 60.0 / bpm;
        let mut t = LiveTracker::new(rate, 2);
        let mut last = None;
        let chunk = 480; // 10 ms
        let total = (20.0 * rate as f64) as usize;
        let mut i = 0;
        while i < total {
            let mut buf = vec![0f32; chunk * 2];
            for j in 0..chunk {
                let time = (i + j) as f64 / rate as f64;
                let since = time.rem_euclid(period);
                let s = if since < 0.05 { ((-since / 0.01).exp() * (2.0 * std::f64::consts::PI * 70.0 * since).sin()) as f32 } else { 0.0 };
                buf[j * 2] = s;
                buf[j * 2 + 1] = s;
            }
            i += chunk;
            if let Some(b) = t.push(&buf) {
                last = Some((b, i as f64 / rate as f64));
            }
        }
        let (b, at) = last.unwrap();
        assert!((b.bpm - bpm).abs() < 1.0, "{b:?}");
        // Next beat predicted to within 25 ms of the real one.
        let real_next = period - at.rem_euclid(period);
        let err = (b.next - real_next).abs().min(period - (b.next - real_next).abs());
        assert!(err < 0.025, "next {} real {} ({b:?})", b.next, real_next);
    }
}
