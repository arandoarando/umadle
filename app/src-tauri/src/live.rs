//! Device audio: listen to whatever is playing and send the beat to the page ("live-beat" events).
//!
//! Windows captures the default output device by WASAPI loopback (cpal opens an input stream on
//! an output device), so no driver or virtual cable is needed.

use std::collections::VecDeque;
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Instant;

use tauri::{AppHandle, Emitter};
use umadle_audio::live::LiveTracker;

/// Samples captured on the audio thread, on their way to the tracker thread.
pub enum Msg {
    Samples(Vec<f32>),
    /// The last this-many seconds heard, for a video export.
    Clip(f64, mpsc::Sender<Clip>),
    Stop,
}

/// Recorded device audio: 16-bit stereo, interleaved.
pub struct Clip {
    pub rate: u32,
    pub samples: Vec<i16>,
}

/// How much device audio is kept for exports.
pub const RECORD_SECONDS: f64 = 180.0;

/// The last few minutes heard, kept in step with the clock: loopback sends nothing while nothing
/// plays, so the gaps are filled with silence (else a clip would squash quiet stretches out of time).
struct Recorder {
    rate: u32,
    channels: usize,
    cap: usize,
    buf: VecDeque<i16>,
    start: Option<Instant>,
    frames: u64,
}

impl Recorder {
    fn new(rate: u32, channels: u16) -> Self {
        let cap = (RECORD_SECONDS * rate as f64) as usize * 2;
        Recorder { rate, channels: channels.max(1) as usize, cap, buf: VecDeque::with_capacity(cap), start: None, frames: 0 }
    }

    fn push_frame(&mut self, l: i16, r: i16) {
        if self.buf.len() + 2 > self.cap {
            self.buf.drain(..2);
        }
        self.buf.push_back(l);
        self.buf.push_back(r);
        self.frames += 1;
    }

    fn push(&mut self, s: &[f32]) {
        let start = *self.start.get_or_insert_with(Instant::now);
        let incoming = (s.len() / self.channels) as u64;
        let expected = (start.elapsed().as_secs_f64() * self.rate as f64) as u64;
        // More than a tenth of a second behind the clock: the device went quiet.
        if expected > self.frames + incoming + self.rate as u64 / 10 {
            for _ in 0..(expected - self.frames - incoming).min(self.cap as u64 / 2) {
                self.push_frame(0, 0);
            }
        }
        let q = |v: f32| (v.clamp(-1.0, 1.0) * 32767.0) as i16;
        for f in s.chunks_exact(self.channels) {
            let (l, r) = if self.channels == 1 { (f[0], f[0]) } else { (f[0], f[1]) };
            self.push_frame(q(l), q(r));
        }
    }

    fn clip(&self, seconds: f64) -> Clip {
        let n = ((seconds * self.rate as f64) as usize * 2).min(self.buf.len());
        Clip { rate: self.rate, samples: self.buf.iter().skip(self.buf.len() - n).copied().collect() }
    }
}

pub struct Live {
    tx: Mutex<Option<mpsc::Sender<Msg>>>,
}

impl Default for Live {
    fn default() -> Self {
        Live { tx: Mutex::new(None) }
    }
}

impl Live {
    /// The last `seconds` heard (fewer if it hasn't been listening that long).
    pub fn clip(&self, seconds: f64) -> Result<Clip, String> {
        let tx = self.tx.lock().unwrap().clone().ok_or("Device audio isn't on")?;
        let (reply, rx) = mpsc::channel();
        tx.send(Msg::Clip(seconds, reply)).map_err(|_| "Device audio stopped")?;
        rx.recv_timeout(std::time::Duration::from_secs(5)).map_err(|e| e.to_string())
    }

    pub fn stop(&self) {
        if let Some(tx) = self.tx.lock().unwrap().take() {
            let _ = tx.send(Msg::Stop);
        }
    }

    /// Start the tracker for a capture at `rate`/`channels`; returns where to send samples.
    pub fn start_tracker(&self, app: AppHandle, rate: u32, channels: u16) -> mpsc::Sender<Msg> {
        self.stop();
        let (tx, rx) = mpsc::channel::<Msg>();
        *self.tx.lock().unwrap() = Some(tx.clone());
        std::thread::spawn(move || {
            let mut tracker = LiveTracker::new(rate, channels);
            let mut recorder = Recorder::new(rate, channels);
            while let Ok(msg) = rx.recv() {
                match msg {
                    Msg::Samples(s) => {
                        recorder.push(&s);
                        if let Some(beat) = tracker.push(&s) {
                            let _ = app.emit("live-beat", beat);
                        }
                    }
                    Msg::Clip(seconds, reply) => {
                        let _ = reply.send(recorder.clip(seconds));
                    }
                    Msg::Stop => break,
                }
            }
            let _ = app.emit("live-stopped", ());
        });
        tx
    }
}

/// A clip as a 16-bit stereo WAV file.
pub fn write_wav(path: &std::path::Path, clip: &Clip) -> std::io::Result<()> {
    let data = clip.samples.len() as u32 * 2;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&clip.rate.to_le_bytes());
    out.extend_from_slice(&(clip.rate * 4).to_le_bytes());
    out.extend_from_slice(&4u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for v in &clip.samples {
        out.extend_from_slice(&v.to_le_bytes());
    }
    std::fs::write(path, out)
}

/// Loopback-capture the default output device until stopped.
pub fn start(app: AppHandle, live: &Live) -> Result<String, String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    let host = cpal::default_host();
    let device = host.default_output_device().ok_or("No audio output device")?;
    let name = device.name().unwrap_or_else(|_| "Speakers".into());
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let rate = config.sample_rate().0;
    let channels = config.channels();
    let tx = live.start_tracker(app.clone(), rate, channels);
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    // The stream lives on its own thread (cpal streams aren't Send) until the tracker hangs up.
    std::thread::spawn(move || {
        let err_app = app.clone();
        let data_tx = tx.clone();
        let stream_config: cpal::StreamConfig = config.config();
        let stream = match config.sample_format() {
            cpal::SampleFormat::F32 => device.build_input_stream(
                &stream_config,
                move |data: &[f32], _| { let _ = data_tx.send(Msg::Samples(data.to_vec())); },
                move |e| { let _ = err_app.emit("live-error", e.to_string()); },
                None,
            ),
            cpal::SampleFormat::I16 => device.build_input_stream(
                &stream_config,
                move |data: &[i16], _| { let _ = data_tx.send(Msg::Samples(data.iter().map(|s| *s as f32 / 32768.0).collect())); },
                move |e| { let _ = err_app.emit("live-error", e.to_string()); },
                None,
            ),
            f => { let _ = ready_tx.send(Err(format!("Unsupported sample format {f:?}"))); return; }
        };
        let stream = match stream {
            Ok(s) => s,
            Err(e) => { let _ = ready_tx.send(Err(e.to_string())); return; }
        };
        if let Err(e) = stream.play() {
            let _ = ready_tx.send(Err(e.to_string()));
            return;
        }
        let _ = ready_tx.send(Ok(()));
        // Hold the stream while the tracker runs: a send fails once it has stopped.
        loop {
            std::thread::sleep(std::time::Duration::from_millis(250));
            if tx.send(Msg::Samples(Vec::new())).is_err() {
                break;
            }
        }
        drop(stream);
    });
    ready_rx.recv().map_err(|e| e.to_string())??;
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorder_keeps_time_and_cuts_clips() {
        let mut r = Recorder::new(1000, 2);
        r.push(&vec![0.5; 2000]); // 1 s of stereo
        let c = r.clip(0.5);
        assert_eq!(c.samples.len(), 1000);
        assert!(c.samples.iter().all(|v| *v == 16383));
        // Half a second of quiet (nothing sent), then more sound: the gap comes back as silence.
        r.start = Some(Instant::now() - std::time::Duration::from_millis(1500));
        r.push(&vec![-0.5; 200]); // 0.1 s
        assert!(r.frames >= 1500, "{} frames", r.frames);
        let c = r.clip(10.0);
        assert!(c.samples.contains(&0));
        assert_eq!(*c.samples.last().unwrap(), -16383);
        // Mono comes out as stereo.
        let mut m = Recorder::new(1000, 1);
        m.push(&[0.25, -0.25]);
        assert_eq!(m.clip(1.0).samples, vec![8191, 8191, -8191, -8191]);
    }
}
