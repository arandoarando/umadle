//! Feed songs to the live tracker in 10 ms chunks (as a capture would) and compare its tempo and
//! beat prediction with the whole-file analysis.
//! cargo run -p umadle-audio --example live_check --release -- <song> [<song> ...]
use umadle_audio::live::LiveTracker;

fn main() {
    let (mut tempo_ok, mut phase_ok, mut n) = (0, 0, 0);
    for path in std::env::args().skip(1) {
        let path = std::path::PathBuf::from(path);
        let rate = 44100u32;
        let Ok(y) = umadle_audio::decode_mono(&path, rate) else { continue };
        let Ok(file) = umadle_audio::analyse_file(&path) else { continue };
        if file.doubt { continue; }
        let mut t = LiveTracker::new(rate, 1);
        let mut last = None;
        for (i, chunk) in y.chunks(441).enumerate() {
            if let Some(b) = t.push(chunk) {
                last = Some((b, (i + 1) as f64 * 441.0 / rate as f64));
            }
        }
        let Some((b, at)) = last else { continue };
        n += 1;
        let period = 60.0 / file.bpm;
        let ratio = b.bpm / file.bpm;
        let same = (ratio - 1.0).abs() < 0.03;
        if same { tempo_ok += 1; }
        // Where the whole-file grid says the next beat after `at` is.
        let real_next = (file.offset - at).rem_euclid(period);
        let d = (b.next - real_next).rem_euclid(period);
        let err = d.min(period - d);
        if same && err < 0.04 { phase_ok += 1; }
        println!("{:5.1} vs {:5.1} next err {:3.0} ms conf {:.2}  {}", b.bpm, file.bpm, err * 1000.0, b.confidence,
                 path.file_name().unwrap().to_string_lossy());
    }
    println!("\n{n} songs: tempo matches {tempo_ok}, next beat within 40 ms {phase_ok}");
}
