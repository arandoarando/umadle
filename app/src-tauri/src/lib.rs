//! Umadle app shell: the site's free mode in the system WebView, with the user's own music
//! library, YouTube downloads, device-audio beat tracking and imported models. See docs/pc-app-spec.md.

mod content;
mod imports;
mod library;
mod live;
mod youtube;

use std::path::PathBuf;
use std::sync::Arc;

use base64::Engine;
use serde::Deserialize;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

use imports::{Import, Imports};
use library::{Library, Playlist, Store};

/// The page's address. On Windows a custom scheme `x` is served at `https://x.localhost/`.
pub const START_URL: &str = "https://umadle.localhost/index.html";

struct Dirs {
    data: PathBuf,
}

// --- Library ---------------------------------------------------------------------------------------

#[tauri::command]
fn library_state(lib: State<Arc<Library>>) -> Store {
    lib.store.lock().unwrap().clone()
}

#[tauri::command]
fn library_add_folder(app: AppHandle, lib: State<Arc<Library>>, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.is_dir() {
        return Err("That folder doesn't exist".into());
    }
    {
        let mut store = lib.store.lock().unwrap();
        if !store.folders.iter().any(|f| f.eq_ignore_ascii_case(&path)) {
            store.folders.push(path);
        }
    }
    lib.save();
    lib.scan(app);
    Ok(())
}

#[tauri::command]
fn library_remove_folder(app: AppHandle, lib: State<Arc<Library>>, path: String) {
    lib.store.lock().unwrap().folders.retain(|f| f != &path);
    lib.save();
    lib.scan(app);
}

#[tauri::command]
async fn library_pick_folder(app: AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title("Your music folder").pick_folder(move |f| { let _ = tx.send(f); });
    rx.await.ok().flatten().and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn library_rescan(app: AppHandle, lib: State<Arc<Library>>) {
    lib.scan(app);
}

#[tauri::command]
fn playlists_set(lib: State<Arc<Library>>, playlists: Vec<Playlist>) {
    lib.store.lock().unwrap().playlists = playlists;
    lib.save();
}

#[tauri::command]
fn track_tempo(lib: State<Arc<Library>>, id: String, tempo: Option<serde_json::Value>) {
    if let Some(t) = lib.store.lock().unwrap().tracks.get_mut(&id) {
        t.user_tempo = tempo;
    }
    lib.save();
}

// --- YouTube ---------------------------------------------------------------------------------------

#[tauri::command]
async fn yt_download(app: AppHandle, lib: State<'_, Arc<Library>>, dirs: State<'_, Dirs>, url: String) -> Result<u32, String> {
    youtube::download(app.clone(), lib.inner().clone(), dirs.data.join("bin"), url)
}

// --- Device audio ----------------------------------------------------------------------------------

#[tauri::command]
async fn live_start(app: AppHandle, live: State<'_, Arc<live::Live>>) -> Result<String, String> {
    live::start(app.clone(), &live)
}

/// Device audio for a video: the last `seconds` heard, saved as a WAV the page loads from
/// live-clip/<n>.wav, with its beat found like a library song's.
#[derive(serde::Serialize)]
struct LiveClip {
    url: String,
    size: u64,
    duration: f64,
    analysis: umadle_audio::Analysis,
}

#[tauri::command]
async fn live_clip(app: AppHandle, live: State<'_, Arc<live::Live>>, seconds: f64) -> Result<LiveClip, String> {
    let live = live.inner().clone();
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("cache").join("live-clips");
    tauri::async_runtime::spawn_blocking(move || {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let clip = live.clip(seconds.clamp(1.0, live::RECORD_SECONDS))?;
        if clip.samples.len() < clip.rate as usize * 2 {
            return Err("Nothing heard yet".into());
        }
        // Only the newest clip is kept.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let name = format!("clip-{}.wav", NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst));
        let path = dir.join(&name);
        live::write_wav(&path, &clip).map_err(|e| e.to_string())?;
        let analysis = umadle_audio::analyse_file(&path).map_err(|e| e.to_string())?;
        let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
        Ok(LiveClip { url: format!("live-clip/{name}"), size, duration: clip.samples.len() as f64 / 2.0 / clip.rate as f64, analysis })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn live_stop(live: State<'_, Arc<live::Live>>) {
    live.stop();
}

// --- Imports ---------------------------------------------------------------------------------------

#[tauri::command]
fn import_list(imports: State<Arc<Imports>>) -> Vec<Import> {
    imports.list.lock().unwrap().clone()
}

#[tauri::command]
async fn import_pick(app: AppHandle, imports: State<'_, Arc<Imports>>, kind: String) -> Result<Option<Import>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let exts: &[&str] = if kind == "stage" { &["glb"] } else { &["glb", "gltf", "vrm"] };
    app.dialog().file().add_filter("3D model", exts).pick_file(move |f| { let _ = tx.send(f); });
    let Some(file) = rx.await.ok().flatten() else { return Ok(None) };
    let path = file.into_path().map_err(|e| e.to_string())?;
    imports.add(&kind, &path).map(Some)
}

/// A model dropped on the window.
#[tauri::command]
fn import_path(imports: State<Arc<Imports>>, kind: String, path: String) -> Result<Import, String> {
    imports.add(&kind, std::path::Path::new(&path))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Measured {
    id: String,
    name: Option<String>,
    size: [f64; 3],
    min_y: f64,
    center: [f64; 2],
    scale: f64,
    /// A data: URL (image/webp or image/png).
    thumb: Option<String>,
}

#[tauri::command]
fn import_finish(imports: State<Arc<Imports>>, m: Measured) -> Result<(), String> {
    let thumb = m.thumb.as_deref().and_then(|d| d.split_once(',')).and_then(|(_, b)| base64::engine::general_purpose::STANDARD.decode(b).ok());
    imports.finish(&m.id, m.name, m.size, m.min_y, m.center, m.scale, thumb)
}

#[tauri::command]
fn import_remove(imports: State<Arc<Imports>>, id: String) {
    imports.remove(&id);
}

// --- Saving exports --------------------------------------------------------------------------------

/// Photo, GIF and video exports: a save dialog, then the bytes straight to disk.
#[tauri::command]
async fn save_export(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Option<String>, String> {
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).map(|s| percent_encoding::percent_decode_str(s).decode_utf8_lossy().to_string()).unwrap_or_else(|| "umadle".into());
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("expected raw bytes".into()) };
    let bytes = bytes.clone();
    {
        use tauri_plugin_dialog::DialogExt;
        // Tests: straight into this folder, no dialog.
        if let Some(dir) = std::env::var_os("UMADLE_TEST_SAVE_DIR") {
            let path = std::path::Path::new(&dir).join(&name);
            tokio::fs::write(&path, bytes).await.map_err(|e| e.to_string())?;
            return Ok(Some(path.to_string_lossy().to_string()));
        }
        let ext = name.rsplit_once('.').map(|(_, e)| e.to_string()).unwrap_or_default();
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.dialog().file().set_file_name(&name).add_filter(ext.to_uppercase(), &[ext.as_str()]).save_file(move |f| { let _ = tx.send(f); });
        let Some(file) = rx.await.ok().flatten() else { return Ok(None) };
        let path = file.into_path().map_err(|e| e.to_string())?;
        tokio::fs::write(&path, bytes).await.map_err(|e| e.to_string())?;
        Ok(Some(path.to_string_lossy().to_string()))
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("umadle", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let content = app.state::<content::Content>().inner().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(content.serve(&app, &request).await);
            });
        })
        .invoke_handler(tauri::generate_handler![
            library_state, library_add_folder, library_remove_folder, library_pick_folder, library_rescan,
            playlists_set, track_tempo, yt_download, live_start, live_stop, live_clip,
            import_list, import_pick, import_path, import_finish, import_remove, save_export,
        ])
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            let library = Library::load(&data);
            let imports = Arc::new(Imports::load(&data));
            app.manage(content::Content::new(data.join("cache"), library.clone(), imports.clone()));
            app.manage(library.clone());
            app.manage(imports);
            app.manage(Arc::new(live::Live::default()));
            app.manage(Dirs { data });
            // Pick up files added since last time.
            if !library.store.lock().unwrap().folders.is_empty() {
                let (app, library) = (app.handle().clone(), library.clone());
                std::thread::spawn(move || library.scan(app));
            }
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(START_URL.parse().unwrap()))
                .use_https_scheme(true)
                .title("Umadle").inner_size(1280.0, 800.0).min_inner_size(480.0, 400.0).maximized(true)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Umadle");
}
