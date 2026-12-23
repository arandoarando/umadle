//! YouTube downloads (desktop): yt-dlp saves the audio of a video or playlist into the music
//! folder's YouTube/ subfolder, then the library picks it up and analyses it.
//!
//! yt-dlp.exe isn't shipped: it's fetched from its GitHub releases the first time it's needed (you
//! need the internet to download from YouTube anyway) and updated at most once a day, because
//! YouTube changes break old versions. Audio is taken as m4a, which needs no ffmpeg, plays in the
//! WebView and decodes for analysis.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::library::Library;

const YT_DLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
static NEXT_JOB: AtomicU32 = AtomicU32::new(1);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub job: u32,
    pub state: &'static str, // "setup", "downloading", "item", "done", "error"
    pub percent: f64,
    pub title: String,
    pub index: u32,
    pub count: u32,
    pub message: String,
}

#[cfg(windows)]
fn no_window(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000) // CREATE_NO_WINDOW
}
#[cfg(not(windows))]
fn no_window(cmd: &mut Command) -> &mut Command {
    cmd
}

fn ensure_yt_dlp(bin_dir: &Path) -> Result<PathBuf, String> {
    let exe = bin_dir.join("yt-dlp.exe");
    let stamp = bin_dir.join("yt-dlp.checked");
    let today = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() / 86400).to_string();
    if !exe.is_file() {
        std::fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;
        let bytes = reqwest::blocking_get(YT_DLP_URL)?;
        let tmp = exe.with_extension("part");
        std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &exe).map_err(|e| e.to_string())?;
        let _ = std::fs::write(&stamp, &today);
    } else if std::fs::read_to_string(&stamp).ok().as_deref() != Some(today.as_str()) {
        let _ = no_window(Command::new(&exe).arg("-U")).stdout(Stdio::null()).stderr(Stdio::null()).status();
        let _ = std::fs::write(&stamp, &today);
    }
    Ok(exe)
}

mod reqwest {
    /// A blocking GET on a throwaway runtime (this runs on the download's own thread).
    pub fn blocking_get(url: &str) -> Result<Vec<u8>, String> {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|e| e.to_string())?;
        rt.block_on(async {
            let client = ::reqwest::Client::builder().user_agent("Umadle-App").build().map_err(|e| e.to_string())?;
            let res = client.get(url).send().await.map_err(|e| e.to_string())?;
            if !res.status().is_success() {
                return Err(format!("{} {}", res.status(), url));
            }
            Ok(res.bytes().await.map_err(|e| e.to_string())?.to_vec())
        })
    }
}

/// Start downloading `url` (a video or playlist) into `<music folder>/YouTube`. Returns the job id;
/// progress comes as "yt-progress" events.
pub fn download(app: AppHandle, lib: Arc<Library>, bin_dir: PathBuf, url: String) -> Result<u32, String> {
    let url = url.trim().to_string();
    if !(url.starts_with("https://") || url.starts_with("http://")) || !(url.contains("youtube.com") || url.contains("youtu.be")) {
        return Err("Paste a YouTube video or playlist link".into());
    }
    let folder = lib.store.lock().unwrap().folders.first().cloned().ok_or("Pick a music folder first")?;
    let out = Path::new(&folder).join("YouTube");
    let job = NEXT_JOB.fetch_add(1, Ordering::SeqCst);
    std::thread::spawn(move || {
        let emit = |p: Progress| { let _ = app.emit("yt-progress", p); };
        let base = Progress { job, state: "setup", percent: 0.0, title: String::new(), index: 0, count: 0, message: String::new() };
        emit(base.clone());
        let exe = match ensure_yt_dlp(&bin_dir) {
            Ok(e) => e,
            Err(e) => return emit(Progress { state: "error", message: format!("Couldn't get yt-dlp: {e}"), ..base }),
        };
        let _ = std::fs::create_dir_all(&out);
        let mut cmd = Command::new(&exe);
        let child = no_window(&mut cmd)
            .args(["-f", "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio", "--no-overwrites", "--no-mtime", "--ignore-errors",
                   "--windows-filenames", "--newline", "--no-colors",
                   "--progress-template", "download:PROGRESS|%(progress._percent_str)s|%(info.title)s|%(info.playlist_index)s|%(info.n_entries)s",
                   "-o", "%(playlist_title|Singles)s/%(title).150B.%(ext)s", "-P"])
            .arg(&out)
            .arg(&url)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        let mut child = match child {
            Ok(c) => c,
            Err(e) => return emit(Progress { state: "error", message: e.to_string(), ..base }),
        };
        let stderr = child.stderr.take();
        let errors = std::thread::spawn(move || {
            stderr.map(|s| BufReader::new(s).lines().map_while(Result::ok).filter(|l| l.starts_with("ERROR")).collect::<Vec<_>>()).unwrap_or_default()
        });
        let mut last_index = 0;
        for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
            let Some(rest) = line.strip_prefix("PROGRESS|") else { continue };
            let parts: Vec<&str> = rest.split('|').collect();
            if parts.len() < 4 { continue; }
            let percent = parts[0].trim().trim_end_matches('%').trim().parse().unwrap_or(0.0);
            let index = parts[2].parse().unwrap_or(1);
            let count = parts[3].parse().unwrap_or(1);
            if index != last_index && last_index != 0 {
                // An item finished: let the library pick it up straight away.
                lib.scan(app.clone());
            }
            last_index = index;
            emit(Progress { state: "downloading", percent, title: parts[1].to_string(), index, count, ..base.clone() });
        }
        let ok = child.wait().map(|s| s.success()).unwrap_or(false);
        let errors = errors.join().unwrap_or_default();
        lib.scan(app.clone());
        if ok || last_index > 0 {
            emit(Progress { state: "done", percent: 100.0, message: errors.join("\n"), ..base });
        } else {
            emit(Progress { state: "error", message: errors.last().cloned().unwrap_or_else(|| "yt-dlp failed".into()), ..base });
        }
    });
    Ok(job)
}
