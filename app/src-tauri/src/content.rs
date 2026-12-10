//! The `umadle://` protocol (https://umadle.localhost/): every file the WebView asks for.
//!
//! Where a file comes from, in order:
//! 1. `UMADLE_SITE` (dev: the repo's site/, so a page edit shows on reload) and app/web for app/...
//! 2. The core embedded in the binary (code, i18n, vendor, small data: app/pack.mjs's dist-core).
//! 3. `content/` beside the exe (the zip: models, tall, dances, uma stages, thumbs).
//! Nothing is fetched from the internet.
//!
//! On the way out some files change: index.html gets the app flag, app.css and app.js; the manifest
//! loses the site's music; the props and stage catalogs gain the user's imports (and lose the
//! non-Umamusume stages); /library/<id> streams a library track with Range support.

use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use percent_encoding::percent_decode_str;
use serde_json::Value;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Runtime};

use crate::imports::Imports;
use crate::library::Library;

const SW_UNREGISTER: &str = "self.addEventListener('install', () => self.skipWaiting());\n\
self.addEventListener('activate', e => e.waitUntil(self.registration.unregister()\n\
  .then(() => self.clients.matchAll()).then(cs => cs.forEach(c => c.navigate(c.url)))));\n";
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const PLATFORM: &str = "windows";

#[derive(Clone)]
pub struct Content(Arc<Inner>);

struct Inner {
    dev_site: Option<PathBuf>,
    dev_web: Option<PathBuf>,
    beside_exe: Option<PathBuf>,
    cache: PathBuf,
    library: Arc<Library>,
    imports: Arc<Imports>,
}

pub type Reply = Response<Vec<u8>>;

impl Content {
    pub fn new(cache: PathBuf, library: Arc<Library>, imports: Arc<Imports>) -> Self {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let dev = cfg!(debug_assertions);
        let dev_site = std::env::var_os("UMADLE_SITE").map(PathBuf::from)
            .or_else(|| dev.then(|| manifest.join("../../site")))
            .filter(|p| p.join("index.html").is_file());
        let dev_web = dev_site.as_ref().map(|_| manifest.join("../web"));
        let beside_exe = std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.join("content"))).filter(|p| p.is_dir());
        Content(Arc::new(Inner { dev_site, dev_web, beside_exe, cache, library, imports }))
    }

    pub async fn serve<R: Runtime>(&self, app: &AppHandle<R>, req: &Request<Vec<u8>>) -> Reply {
        match self.try_serve(app, req).await {
            Ok(r) => r,
            Err(status) => {
                #[cfg(debug_assertions)]
                if status == StatusCode::NOT_FOUND {
                    eprintln!("404 {}", req.uri().path());
                }
                Response::builder().status(status).body(Vec::new()).unwrap()
            }
        }
    }

    async fn try_serve<R: Runtime>(&self, app: &AppHandle<R>, req: &Request<Vec<u8>>) -> Result<Reply, StatusCode> {
        if req.method() != "GET" && req.method() != "HEAD" {
            return Err(StatusCode::METHOD_NOT_ALLOWED);
        }
        let rel = clean_path(req.uri().path()).ok_or(StatusCode::BAD_REQUEST)?;
        if rel.ends_with(".php") {
            return Err(StatusCode::NOT_FOUND); // the site's server side doesn't exist here
        }
        let rel = if rel.is_empty() { "index.html".to_string() } else { rel };
        if rel == "sw.js" {
            // A worker left from an older build (or a stray register) takes itself away.
            return Ok(ranged(req, SW_UNREGISTER.as_bytes().to_vec(), "text/javascript"));
        }

        // The user's music and covers.
        if let Some(id) = rel.strip_prefix("library/") {
            let path = self.0.library.path_of(id).ok_or(StatusCode::NOT_FOUND)?;
            let mime = mime_guess::from_path(&path).first_or_octet_stream().essence_str().to_string();
            return serve_file(req, &path, &mime).await;
        }
        if let Some(id) = rel.strip_prefix("library-cover/") {
            let path = self.0.library.path_of(id).ok_or(StatusCode::NOT_FOUND)?;
            let (bytes, mime) = tokio::task::spawn_blocking(move || crate::library::cover(&path))
                .await.ok().flatten().ok_or(StatusCode::NOT_FOUND)?;
            return Ok(ranged(req, bytes, &mime));
        }
        // Device audio recorded for a video export (lib.rs live_clip).
        if let Some(name) = rel.strip_prefix("live-clip/") {
            if name.contains('/') || name.contains("..") {
                return Err(StatusCode::NOT_FOUND);
            }
            return serve_file(req, &self.0.cache.join("live-clips").join(name), "audio/wav").await;
        }
        // Imported models.
        if let Some(path) = self.0.imports.resolve(&rel) {
            let mime = mime_guess::from_path(&path).first_or_octet_stream().essence_str().to_string();
            return serve_file(req, &path, &mime).await;
        }

        let mime = mime_guess::from_path(&rel).first_or_octet_stream().essence_str().to_string();
        let mut body = self.read(app, &rel).await?;
        match rel.as_str() {
            "index.html" => body = inject(body),
            "manifest.json" => body = strip_music(&body),
            "props/lib/index.json" => body = self.0.imports.merge_props(&body),
            "stages/stages.json" => {
                body = self.0.imports.merge_stages(&body, |s| s["id"].as_str().is_some_and(|id| id.starts_with("uma-")))
            }
            _ => {}
        }
        Ok(ranged(req, body, &mime))
    }

    async fn read<R: Runtime>(&self, app: &AppHandle<R>, rel: &str) -> Result<Vec<u8>, StatusCode> {
        let inner = &self.0;
        if let Some(app_rel) = rel.strip_prefix("app/") {
            if let Some(web) = &inner.dev_web {
                if let Ok(b) = tokio::fs::read(web.join(app_rel)).await {
                    return Ok(b);
                }
            }
        }
        if let Some(site) = &inner.dev_site {
            if let Ok(b) = tokio::fs::read(site.join(rel)).await {
                return Ok(b);
            }
        }
        // Tauri's resolver answers an unknown path with index.html (for single-page apps): that's a miss here.
        let resolver = app.asset_resolver();
        if let Some(asset) = resolver.get(rel.to_string()) {
            let fallback = rel != "index.html" && resolver.get("index.html".into()).is_some_and(|i| i.bytes == asset.bytes);
            if !fallback {
                return Ok(asset.bytes);
            }
        }
        if let Some(dir) = &inner.beside_exe {
            if let Ok(b) = tokio::fs::read(dir.join(rel)).await {
                return Ok(b);
            }
        }
        Err(StatusCode::NOT_FOUND)
    }
}

/// A file from disk, reading only the requested range (library tracks can be large).
async fn serve_file(req: &Request<Vec<u8>>, path: &Path, mime: &str) -> Result<Reply, StatusCode> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let mut f = tokio::fs::File::open(path).await.map_err(|_| StatusCode::NOT_FOUND)?;
    let len = f.metadata().await.map_err(|_| StatusCode::NOT_FOUND)?.len() as usize;
    let builder = Response::builder().header(header::CONTENT_TYPE, mime).header(header::ACCEPT_RANGES, "bytes");
    match parse_range(req, len) {
        Some((s, e)) => {
            f.seek(std::io::SeekFrom::Start(s as u64)).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            let mut buf = vec![0u8; e - s + 1];
            f.read_exact(&mut buf).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            Ok(builder.status(StatusCode::PARTIAL_CONTENT).header(header::CONTENT_RANGE, format!("bytes {s}-{e}/{len}")).body(buf).unwrap())
        }
        None => {
            let mut buf = Vec::with_capacity(len);
            f.read_to_end(&mut buf).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            Ok(builder.status(StatusCode::OK).body(buf).unwrap())
        }
    }
}

/// The request path as a safe relative path ("" for the root), or None if it tries to leave the root.
fn clean_path(raw: &str) -> Option<String> {
    let decoded = percent_decode_str(raw).decode_utf8().ok()?;
    let mut out = Vec::new();
    for c in Path::new(decoded.trim_start_matches('/')).components() {
        match c {
            Component::Normal(s) => out.push(s.to_str()?.to_string()),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(out.join("/"))
}

/// The app flag first thing in <head>, app.css last in <head>, app.js last in <body>.
fn inject(body: Vec<u8>) -> Vec<u8> {
    let mut html = String::from_utf8_lossy(&body).into_owned();
    let flag = format!(
        "<script>window.UMADLE_APP={{version:\"{APP_VERSION}\",platform:\"{PLATFORM}\"}};document.documentElement.classList.add(\"umadle-app\",\"umadle-{PLATFORM}\");</script>"
    );
    if let Some(at) = html.find("<head").and_then(|i| html[i..].find('>').map(|j| i + j + 1)) {
        html.insert_str(at, &flag);
    } else {
        html.insert_str(0, &flag);
    }
    if let Some(at) = html.find("</head>") {
        html.insert_str(at, "<link rel=\"stylesheet\" href=\"./app/app.css\">");
    }
    if let Some(at) = html.rfind("</body>") {
        html.insert_str(at, "<script type=\"module\" src=\"./app/app.js\"></script>");
    } else {
        html.push_str("<script type=\"module\" src=\"./app/app.js\"></script>");
    }
    html.into_bytes()
}

/// The site's song catalogue isn't in the app: the user's library takes its place.
fn strip_music(body: &[u8]) -> Vec<u8> {
    let Ok(mut v) = serde_json::from_slice::<Value>(body) else { return body.to_vec() };
    for key in ["music", "art", "umaSongs"] {
        v[key] = Value::Array(vec![]);
    }
    for key in ["renamed", "duplicates"] {
        v[key] = Value::Object(Default::default());
    }
    serde_json::to_vec(&v).unwrap_or_else(|_| body.to_vec())
}

fn parse_range(req: &Request<Vec<u8>>, len: usize) -> Option<(usize, usize)> {
    if len == 0 {
        return None;
    }
    let v = req.headers().get(header::RANGE)?.to_str().ok()?.strip_prefix("bytes=")?;
    let (a, b) = v.split(',').next()?.split_once('-')?;
    let (start, end) = match (a.trim().parse::<usize>().ok(), b.trim().parse::<usize>().ok()) {
        (Some(s), Some(e)) => (s, e.min(len - 1)),
        (Some(s), None) => (s, len - 1),
        (None, Some(n)) => (len.saturating_sub(n), len - 1),
        _ => return None,
    };
    (start <= end && end < len).then_some((start, end))
}

/// 200 with the whole body, or 206 for a `Range: bytes=a-b` request.
fn ranged(req: &Request<Vec<u8>>, body: Vec<u8>, mime: &str) -> Reply {
    let len = body.len();
    let builder = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-cache");
    match parse_range(req, len) {
        Some((s, e)) => builder
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {s}-{e}/{len}"))
            .body(body[s..=e].to_vec())
            .unwrap(),
        None => builder.status(StatusCode::OK).body(body).unwrap(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths() {
        assert_eq!(clean_path("/").as_deref(), Some(""));
        assert_eq!(clean_path("/models/1001%20Special%20Week.glb").as_deref(), Some("models/1001 Special Week.glb"));
        assert_eq!(clean_path("/../secret"), None);
        assert_eq!(clean_path("/a/%2e%2e/b"), None);
    }

    #[test]
    fn injection() {
        let out = String::from_utf8(inject(b"<html><head lang=x><script>1</script></head><body></body>".to_vec())).unwrap();
        assert!(out.starts_with("<html><head lang=x><script>window.UMADLE_APP="));
        assert!(out.contains("app.css\"></head>"));
        assert!(out.ends_with("app.js\"></script></body>"));
    }

    #[test]
    fn no_site_music() {
        let v: Value = serde_json::from_slice(&strip_music(br#"{"umas":[1],"music":["a.mp3"],"renamed":{"x":"y"}}"#)).unwrap();
        assert_eq!(v["music"].as_array().unwrap().len(), 0);
        assert_eq!(v["umas"].as_array().unwrap().len(), 1);
    }
}
