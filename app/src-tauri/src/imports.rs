//! The user's own models: props (any .glb/.gltf/.vrm) and stages (.glb). They're copied into app
//! data and merged into the site's own catalogs as those are served (props/lib/index.json and
//! stages/stages.json), so props.js and backdrop.js list them like built-in ones.
//!
//! A stage's floor and size are fixed by giving the GLB a new root node (scale, then a shift that
//! puts the floor at y = 0 and the middle at the origin), so backdrop.js needs no changes.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Import {
    pub id: String,
    pub kind: String, // "prop" or "stage"
    pub name: String,
    /// The model file in the imports folder.
    pub file: String,
    /// Width, height and depth as imported (m), from the page's bounding box.
    #[serde(default)]
    pub size: Option<[f64; 3]>,
    #[serde(default = "one")]
    pub scale: f64,
    #[serde(default)]
    pub has_thumb: bool,
}

fn one() -> f64 {
    1.0
}

pub struct Imports {
    pub dir: PathBuf,
    pub list: Mutex<Vec<Import>>,
}

impl Imports {
    pub fn load(data_dir: &Path) -> Self {
        let dir = data_dir.join("imports");
        let list = std::fs::read(dir.join("imports.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Imports { dir, list: Mutex::new(list) }
    }

    pub fn save(&self) {
        let _ = std::fs::create_dir_all(&self.dir);
        let json = serde_json::to_vec_pretty(&*self.list.lock().unwrap()).unwrap();
        let _ = std::fs::write(self.dir.join("imports.json"), json);
    }

    /// Copy a model in; it shows up once `finish` has given it a size.
    pub fn add(&self, kind: &str, src: &Path) -> Result<Import, String> {
        let ext = src.extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase()).unwrap_or_default();
        if !["glb", "gltf", "vrm"].contains(&ext.as_str()) {
            return Err("Pick a .glb, .gltf or .vrm model".into());
        }
        if kind == "stage" && ext == "gltf" {
            return Err("Stages need a single .glb file".into());
        }
        let bytes = std::fs::read(src).map_err(|e| e.to_string())?;
        if ext == "gltf" && String::from_utf8_lossy(&bytes).contains("\"uri\"") && !String::from_utf8_lossy(&bytes).contains("data:") {
            return Err("This .gltf uses separate files: export it as a single .glb".into());
        }
        let id = format!("user-{}", &crate::library::track_id(&format!("{}{}", src.display(), bytes.len()))[..10]);
        let file = format!("{id}.{}", if ext == "gltf" { "gltf" } else { "glb" });
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        std::fs::write(self.dir.join(&file), &bytes).map_err(|e| e.to_string())?;
        let name = src.file_stem().and_then(|s| s.to_str()).unwrap_or("Model").replace(['_', '-'], " ");
        let item = Import { id: id.clone(), kind: kind.to_string(), name, file, size: None, scale: 1.0, has_thumb: false };
        let mut list = self.list.lock().unwrap();
        list.retain(|i| i.id != id);
        list.push(item.clone());
        drop(list);
        self.save();
        Ok(item)
    }

    /// The page measured the model (and maybe drew a thumbnail): it's ready to use.
    pub fn finish(&self, id: &str, name: Option<String>, size: [f64; 3], min_y: f64, center: [f64; 2], scale: f64, thumb: Option<Vec<u8>>) -> Result<(), String> {
        let mut list = self.list.lock().unwrap();
        let item = list.iter_mut().find(|i| i.id == id).ok_or("No such import")?;
        if let Some(n) = name.filter(|n| !n.trim().is_empty()) {
            item.name = n.trim().to_string();
        }
        item.size = Some(size);
        item.scale = if scale > 0.0 { scale } else { 1.0 };
        if let Some(t) = thumb {
            std::fs::write(self.dir.join(format!("{id}.webp")), t).map_err(|e| e.to_string())?;
            item.has_thumb = true;
        }
        if item.kind == "stage" {
            let path = self.dir.join(&item.file);
            let glb = std::fs::read(&path).map_err(|e| e.to_string())?;
            let fixed = place_stage(&glb, item.scale, min_y, center).ok_or("Couldn't read that GLB")?;
            std::fs::write(self.dir.join(format!("{id}.placed.glb")), fixed).map_err(|e| e.to_string())?;
        }
        drop(list);
        self.save();
        Ok(())
    }

    pub fn remove(&self, id: &str) {
        let mut list = self.list.lock().unwrap();
        if let Some(i) = list.iter().find(|i| i.id == id) {
            for f in [i.file.clone(), format!("{id}.webp"), format!("{id}.placed.glb")] {
                let _ = std::fs::remove_file(self.dir.join(f));
            }
        }
        list.retain(|i| i.id != id);
        drop(list);
        self.save();
    }

    /// The file behind a served path, if it's an import: props/lib/<id>.glb, thumbs/props/<id>.webp,
    /// stages/<id>.glb, thumbs/stages/<id>.webp.
    pub fn resolve(&self, rel: &str) -> Option<PathBuf> {
        let name = rel.rsplit('/').next()?;
        let (id, ext) = name.rsplit_once('.')?;
        if !id.starts_with("user-") {
            return None;
        }
        let list = self.list.lock().unwrap();
        let item = list.iter().find(|i| i.id == id)?;
        match (rel.split('/').next()?, ext) {
            ("props", _) => Some(self.dir.join(&item.file)),
            ("stages", "glb") => Some(self.dir.join(format!("{id}.placed.glb"))),
            ("thumbs", "webp") if item.has_thumb => Some(self.dir.join(format!("{id}.webp"))),
            _ => None,
        }
    }

    /// props/lib/index.json with the imported props added (as "Your models").
    pub fn merge_props(&self, body: &[u8]) -> Vec<u8> {
        let Ok(mut v) = serde_json::from_slice::<Value>(body) else { return body.to_vec() };
        let list = self.list.lock().unwrap();
        let props: Vec<&Import> = list.iter().filter(|i| i.kind == "prop" && i.size.is_some()).collect();
        if props.is_empty() {
            return body.to_vec();
        }
        if let Some(cats) = v["categories"].as_array_mut() {
            cats.insert(0, json!({ "id": "imported", "name": "Your models" }));
        }
        if let Some(arr) = v["props"].as_array_mut() {
            for p in props {
                arr.push(json!({ "id": p.id, "name": p.name, "category": "imported", "size": p.size, "scale": p.scale }));
            }
        }
        serde_json::to_vec(&v).unwrap_or_else(|_| body.to_vec())
    }

    /// stages/stages.json with the imported stages added, after `keep` has filtered the built-in ones.
    pub fn merge_stages(&self, body: &[u8], keep: impl Fn(&Value) -> bool) -> Vec<u8> {
        let Ok(Value::Array(stages)) = serde_json::from_slice::<Value>(body) else { return body.to_vec() };
        let mut out: Vec<Value> = stages.into_iter().filter(|s| keep(s)).collect();
        // Imported stages take their light, fog and sky from an outdoor Umamusume stage.
        let base = out.iter().find(|s| s["id"] == "uma-athletics-stadium").or_else(|| out.iter().find(|s| s["look"].is_object())).cloned();
        for s in self.list.lock().unwrap().iter().filter(|i| i.kind == "stage" && i.size.is_some()) {
            let size = s.size.unwrap_or([20.0, 5.0, 20.0]);
            let reach = (size[0].max(size[2]) * s.scale / 2.0).clamp(4.0, 200.0);
            let mut entry = json!({
                "id": s.id, "name": s.name, "game": "Your stages", "credit": "", "file": format!("stages/{}.glb", s.id),
                "maxDistance": reach.min(12.0), "night": false, "exposure": 1, "skyRadius": 0,
                "look": { "fog": { "near": 25, "far": 85, "color": [0.79, 0.72, 0.85], "max": 1 } },
                "umaLight": [0.75, 0.75, 0.75],
            });
            if let Some(b) = &base {
                for key in ["look", "umaLight", "skybox", "exposure"] {
                    if !b[key].is_null() {
                        entry[key] = b[key].clone();
                    }
                }
            }
            out.insert(0, entry);
        }
        serde_json::to_vec(&out).unwrap_or_else(|_| body.to_vec())
    }
}

/// The GLB with a new root node: scale, then floor (min_y) to 0 and the middle to the origin.
fn place_stage(glb: &[u8], scale: f64, min_y: f64, center: [f64; 2]) -> Option<Vec<u8>> {
    if glb.len() < 20 || &glb[0..4] != b"glTF" {
        return None;
    }
    let json_len = u32::from_le_bytes(glb[12..16].try_into().ok()?) as usize;
    if &glb[16..20] != b"JSON" || 20 + json_len > glb.len() {
        return None;
    }
    let mut doc: Value = serde_json::from_slice(&glb[20..20 + json_len]).ok()?;
    let scene_idx = doc["scene"].as_u64().unwrap_or(0) as usize;
    let roots = doc["scenes"][scene_idx]["nodes"].clone();
    let nodes = doc["nodes"].as_array_mut()?;
    let root = nodes.len();
    nodes.push(json!({
        "name": "umadle-placement",
        "scale": [scale, scale, scale],
        "translation": [-center[0] * scale, -min_y * scale, -center[1] * scale],
        "children": roots,
    }));
    doc["scenes"][scene_idx]["nodes"] = json!([root]);
    let mut json = serde_json::to_vec(&doc).ok()?;
    while json.len() % 4 != 0 {
        json.push(b' ');
    }
    let rest = &glb[20 + json_len..];
    let total = 12 + 8 + json.len() + rest.len();
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&json);
    out.extend_from_slice(rest);
    Some(out)
}
