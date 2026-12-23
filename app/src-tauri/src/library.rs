//! The user's music library: folders to scan, every audio file in them (tags, length and the
//! beat analysis, cached in library.json so a file is only analysed once), and their playlists.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use umadle_audio::Analysis;

pub const AUDIO_EXT: &[&str] = &["mp3", "m4a", "aac", "mp4", "flac", "ogg", "oga", "opus", "wav", "webm", "mka", "alac", "aif", "aiff"];

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub path: String,
    pub size: u64,
    pub mtime: u64,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub has_cover: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub analysis: Option<Analysis>,
    /// Analysis failed (an unsupported codec): the page works the tempo out itself.
    #[serde(default)]
    pub failed: bool,
    /// The user's own tempo fix (½×, ×2, Tap, nudges), kept over the analysis.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_tempo: Option<serde_json::Value>,
    #[serde(default)]
    pub added: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub tracks: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Store {
    #[serde(default)]
    pub folders: Vec<String>,
    #[serde(default)]
    pub tracks: BTreeMap<String, Track>,
    #[serde(default)]
    pub playlists: Vec<Playlist>,
}

#[derive(Serialize, Clone)]
pub struct Progress {
    pub phase: &'static str,
    pub done: usize,
    pub total: usize,
}

pub struct Library {
    pub store: Mutex<Store>,
    file: PathBuf,
    scanning: AtomicBool,
    rescan: AtomicBool,
}

/// FNV-1a: a stable id for a path (playlists keep pointing at the same file across runs).
pub fn track_id(path: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in path.to_lowercase().bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

impl Library {
    pub fn load(data_dir: &Path) -> Arc<Self> {
        let file = data_dir.join("library.json");
        let store = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Arc::new(Library { store: Mutex::new(store), file, scanning: AtomicBool::new(false), rescan: AtomicBool::new(false) })
    }

    pub fn save(&self) {
        let json = {
            let store = self.store.lock().unwrap();
            serde_json::to_vec(&*store).unwrap()
        };
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let tmp = self.file.with_extension("json.tmp");
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, &self.file);
        }
    }

    pub fn path_of(&self, id: &str) -> Option<PathBuf> {
        self.store.lock().unwrap().tracks.get(id).map(|t| PathBuf::from(&t.path))
    }

    /// Scan the folders and analyse anything new, on a background thread. A request while a scan
    /// runs makes that scan go round once more when it's done.
    pub fn scan(self: &Arc<Self>, app: AppHandle) {
        if self.scanning.swap(true, Ordering::SeqCst) {
            self.rescan.store(true, Ordering::SeqCst);
            return;
        }
        let lib = self.clone();
        std::thread::spawn(move || {
            loop {
                lib.rescan.store(false, Ordering::SeqCst);
                lib.scan_once(&app);
                if !lib.rescan.load(Ordering::SeqCst) {
                    break;
                }
            }
            lib.scanning.store(false, Ordering::SeqCst);
            let _ = app.emit("library-progress", Progress { phase: "done", done: 0, total: 0 });
        });
    }

    fn scan_once(&self, app: &AppHandle) {
        let folders = self.store.lock().unwrap().folders.clone();
        let _ = app.emit("library-progress", Progress { phase: "scan", done: 0, total: 0 });
        // Every audio file under the folders, with its size and mtime.
        let mut found: BTreeMap<String, (String, u64, u64)> = BTreeMap::new();
        for folder in &folders {
            for entry in walkdir::WalkDir::new(folder).follow_links(true).into_iter().filter_map(Result::ok) {
                if !entry.file_type().is_file() {
                    continue;
                }
                let p = entry.path();
                let ext = p.extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase()).unwrap_or_default();
                // Hidden files, and downloads still in progress (<title>.part.m4a).
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or_default();
                if !AUDIO_EXT.contains(&ext.as_str()) || name.starts_with('.') || p.file_stem().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(".part")) {
                    continue;
                }
                let Ok(meta) = entry.metadata() else { continue };
                let mtime = meta.modified().ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
                let path = p.to_string_lossy().to_string();
                found.insert(track_id(&path), (path, meta.len(), mtime));
            }
        }
        // New or changed files need tags (and analysis); files that are gone drop out.
        let todo: Vec<(String, String, u64, u64)> = {
            let mut store = self.store.lock().unwrap();
            store.tracks.retain(|id, _| found.contains_key(id));
            found
                .iter()
                .filter(|(id, (_, size, mtime))| store.tracks.get(*id).map_or(true, |t| t.size != *size || t.mtime != *mtime))
                .map(|(id, (p, s, m))| (id.clone(), p.clone(), *s, *m))
                .collect()
        };
        let tagged: Vec<Track> = todo.par_iter().map(|(id, path, size, mtime)| read_tags(id, path, *size, *mtime)).collect();
        {
            let mut store = self.store.lock().unwrap();
            for t in tagged {
                store.tracks.insert(t.id.clone(), t);
            }
        }
        self.save();
        let _ = app.emit("library-changed", ());

        // Analysis, on half the cores so the PC stays usable.
        let pending: Vec<(String, String)> = {
            let store = self.store.lock().unwrap();
            store.tracks.values()
                .filter(|t| !t.failed && t.analysis.as_ref().map_or(true, |a| a.version != umadle_audio::VERSION))
                .map(|t| (t.id.clone(), t.path.clone()))
                .collect()
        };
        if pending.is_empty() {
            return;
        }
        let total = pending.len();
        let done = std::sync::atomic::AtomicUsize::new(0);
        let threads = (std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2) / 2).max(1);
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        pool.install(|| {
            pending.par_iter().for_each(|(id, path)| {
                let result = umadle_audio::analyse_file(Path::new(path));
                {
                    let mut store = self.store.lock().unwrap();
                    if let Some(t) = store.tracks.get_mut(id) {
                        match result {
                            Ok(a) => {
                                if t.duration == 0.0 {
                                    t.duration = a.duration;
                                }
                                t.analysis = Some(a);
                            }
                            Err(_) => t.failed = true,
                        }
                    }
                }
                let n = done.fetch_add(1, Ordering::SeqCst) + 1;
                if n % 8 == 0 || n == total {
                    let _ = app.emit("library-progress", Progress { phase: "analyse", done: n, total });
                }
                if n % 100 == 0 {
                    self.save();
                }
            });
        });
        self.save();
        let _ = app.emit("library-changed", ());
    }
}

fn read_tags(id: &str, path: &str, size: u64, mtime: u64) -> Track {
    use lofty::file::{AudioFile, TaggedFileExt};
    use lofty::tag::Accessor;
    let stem = Path::new(path).file_stem().and_then(|s| s.to_str()).unwrap_or("Untitled").to_string();
    let mut track = Track {
        id: id.to_string(), path: path.to_string(), size, mtime, title: stem, artist: None, album: None,
        duration: 0.0, has_cover: false, analysis: None, failed: false, user_tempo: None, added: now(),
    };
    if let Ok(file) = lofty::read_from_path(path) {
        track.duration = file.properties().duration().as_secs_f64();
        if let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) {
            if let Some(t) = tag.title().filter(|t| !t.trim().is_empty()) {
                track.title = t.trim().to_string();
            }
            track.artist = tag.artist().map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
            track.album = tag.album().map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
            track.has_cover = !tag.pictures().is_empty();
        }
    }
    track
}

/// The cover picture embedded in a file, with its MIME type.
pub fn cover(path: &Path) -> Option<(Vec<u8>, String)> {
    use lofty::file::TaggedFileExt;
    let file = lofty::read_from_path(path).ok()?;
    let tag = file.primary_tag().or_else(|| file.first_tag())?;
    let pic = tag.pictures().first()?;
    let mime = pic.mime_type().map(|m| m.as_str().to_string()).unwrap_or_else(|| "image/jpeg".into());
    Some((pic.data().to_vec(), mime))
}
