//! Compare the analysis with the site's own tables for a sample of site songs.
//! cargo run -p umadle-audio --example check --release -- <site dir> [count]
use rayon::prelude::*;
use std::path::PathBuf;

fn main() {
    let mut args = std::env::args().skip(1);
    let site = PathBuf::from(args.next().expect("site dir"));
    let count: usize = args.next().map(|c| c.parse().unwrap()).unwrap_or(60);
    let table: serde_json::Value = serde_json::from_slice(&std::fs::read(site.join("score-table.json")).unwrap()).unwrap();
    let beats: serde_json::Value = serde_json::from_slice(&std::fs::read(site.join("beats.json")).unwrap()).unwrap();
    let songs = table["songs"].as_object().unwrap();
    let mut names: Vec<&String> = songs.keys().filter(|k| beats["songs"].get(k.as_str()).is_some()).collect();
    names.sort();
    let stride = (names.len() / count).max(1);
    let picked: Vec<&String> = names.iter().step_by(stride).take(count).cloned().collect();
    let t0 = std::time::Instant::now();
    let results: Vec<_> = picked
        .par_iter()
        .map(|name| {
            let path = site.join("music").join(name);
            (name, umadle_audio::analyse_file(&path))
        })
        .collect();
    let elapsed = t0.elapsed();
    let (mut same, mut octave, mut wrong, mut phase_ok, mut phase_n, mut total_secs) = (0, 0, 0, 0, 0, 0.0);
    for (name, r) in &results {
        let Ok(a) = r else { println!("FAIL {name}: {:?}", r.as_ref().err()); continue };
        total_secs += a.duration;
        let want = songs[name.as_str()]["bpm"].as_f64().unwrap_or(0.0);
        let ratio = a.bpm / want;
        let class = if (ratio - 1.0).abs() < 0.03 { same += 1; "ok" }
            else if [0.5, 2.0, 1.5, 2.0 / 3.0].iter().any(|r| (ratio - r).abs() < 0.04) { octave += 1; "oct" }
            else { wrong += 1; "WRONG" };
        let b = &beats["songs"][name.as_str()];
        let mut phase = String::new();
        if class == "ok" {
            if let (Some(n), Some(o)) = (b["n"].as_f64(), b["o"].as_f64()) {
                let period = a.duration / n;
                let d = ((a.offset - o).rem_euclid(period) / period).min(1.0 - (a.offset - o).rem_euclid(period) / period);
                phase_n += 1;
                if d < 0.08 { phase_ok += 1; }
                let signed = ((a.offset - o) / period + 0.5).rem_euclid(1.0) - 0.5;
                phase = format!("phase {:.2} signed_ms {:.0}", d, signed * period * 1000.0);
            }
        }
        println!("{class:5} {:6.1} vs {:5.0} conf {:.2} doubt {} drops {:2} {phase}  {name}", a.bpm, want, a.confidence, a.doubt as u8, a.drops.len());
    }
    println!("\n{} songs, {:.0} s of audio in {:.1} s ({:.0}x real time)", results.len(), total_secs, elapsed.as_secs_f64(), total_secs / elapsed.as_secs_f64());
    println!("tempo: {same} same, {octave} octave/3:2, {wrong} wrong; phase within 8% of a beat: {phase_ok}/{phase_n}");
}
