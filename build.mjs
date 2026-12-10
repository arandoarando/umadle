// Builds the site: converts every video/gif in ./umas to animated webp in ./site/umas,
// and writes ./site/manifest.json listing those plus the songs in ./site/music and their album
// covers in ./site/art (from tools/album_art.py).
// Re-run any time you add files. Existing webps are skipped unless --force is passed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSong } from "./site/song-filename.mjs";

const root = path.dirname(fileURLToPath(import.meta.url)); // (a URL's pathname keeps spaces as %20)
const srcUmas = path.join(root, "umas");
const outUmas = path.join(root, "site", "umas");
const outMusic = path.join(root, "site", "music");
const force = process.argv.includes("--force");

const VIDEO_EXT = new Set([".mp4", ".webm", ".mov", ".mkv", ".gif", ".avi", ".m4v"]);
const AUDIO_EXT = new Set([".mp3", ".ogg", ".wav", ".m4a", ".flac", ".opus", ".aac"]);

fs.mkdirSync(outUmas, { recursive: true });
fs.mkdirSync(outMusic, { recursive: true });

const umas = [];
for (const name of (fs.existsSync(srcUmas) ? fs.readdirSync(srcUmas) : []).sort()) {
  const ext = path.extname(name).toLowerCase();
  const src = path.join(srcUmas, name);
  const outName = path.basename(name, path.extname(name)) + ".webp";
  const out = path.join(outUmas, outName);

  if (ext === ".webp") {
    fs.copyFileSync(src, out);
  } else if (VIDEO_EXT.has(ext)) {
    if (force || !fs.existsSync(out)) {
      process.stdout.write(`converting ${name} ... `);
      execFileSync("ffmpeg", [
        "-v", "error", "-y", "-i", src,
        "-an",
        "-vcodec", "libwebp_anim",
        "-lossless", "0", "-q:v", "80", "-compression_level", "6",
        "-loop", "0",
        "-pix_fmt", "yuva420p",
        out,
      ]);
      console.log(`${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
    }
  } else {
    continue;
  }
  umas.push(outName);
}

const music = [];
for (const name of fs.readdirSync(outMusic).sort()) {
  if (AUDIO_EXT.has(path.extname(name).toLowerCase())) music.push(name);
}

const artDir = path.join(root, "site", "art");
const art = fs.existsSync(artDir) ? fs.readdirSync(artDir).filter(n => n.endsWith(".jpg")).sort() : [];

// Drop webps whose source was removed.
for (const name of fs.readdirSync(outUmas)) if (!umas.includes(name)) fs.rmSync(path.join(outUmas, name));

// Songs renamed since they were first published (old file -> new), from tools/song-renames.json, so
// saved histories, share links and export codes naming the old file still find the song.
const renamesFile = path.join(root, "tools", "song-renames.json");
const renamed = fs.existsSync(renamesFile) ? JSON.parse(fs.readFileSync(renamesFile, "utf8")) : {};
const musicFiles = new Set(music);
for (const [from, to] of Object.entries(renamed)) {
  if (!musicFiles.has(resolveSong(to, musicFiles, renamed))) console.warn(`song-renames.json: ${from} -> ${to}, which isn't in site/music`);
}
const songUpdates = JSON.parse(fs.readFileSync(path.join(root, "site", "song-changelog.json"), "utf8"));
for (const [date, songs] of Object.entries(songUpdates)) {
  for (const name of songs) {
    if (!musicFiles.has(resolveSong(name, musicFiles, renamed))) {
      console.warn(`song-changelog.json (${date}): ${name} isn't in site/music`);
    }
  }
}

// The song picker's "Uma Musume" category (tools/uma_songs.py writes the list).
const umaFile = path.join(root, "site", "uma-songs.json");
const umaSongs = fs.existsSync(umaFile) ? JSON.parse(fs.readFileSync(umaFile, "utf8")).filter(n => musicFiles.has(n)) : [];
// Keep the original filenames playable for scored rolls and old shares. The song pickers display
// one entry per verified duplicate, searchable under either filename.
const duplicates = {};
const duplicateFile = path.join(root, "tools", "song-duplicates.json");
for (const [alias, song] of Object.entries(JSON.parse(fs.readFileSync(duplicateFile, "utf8")))) {
  if (!musicFiles.has(alias) || !musicFiles.has(song)) continue;
  if (fs.readFileSync(path.join(outMusic, alias)).equals(fs.readFileSync(path.join(outMusic, song)))) duplicates[alias] = song;
  else console.warn(`song-duplicates.json: ${alias} and ${song} no longer have identical audio files`);
}
fs.writeFileSync(path.join(root, "site", "manifest.json"), JSON.stringify({ umas, music, art, renamed, umaSongs, duplicates }, null, 2));
console.log(`\n${umas.length} umas, ${music.length} tracks, ${art.length} covers -> site/manifest.json`);

// --- Split score-table.json into site/scores/{meta.json, bpm.json, b00.json..b63.json} ---
// Lets browsers and PHP load only the ~25 KB meta + one ~80 KB bucket instead of the full 22.5 MB matrix.
{
  const scoreSrc = path.join(root, "site", "score-table.json");
  const scoreOut = path.join(root, "site", "scores");
  const metaOut = path.join(scoreOut, "meta.json");
  const needsSplit = force || !fs.existsSync(metaOut)
    || (fs.existsSync(scoreSrc) && fs.statSync(scoreSrc).mtimeMs > fs.statSync(metaOut).mtimeMs);
  if (needsSplit && fs.existsSync(scoreSrc)) {
    const raw = JSON.parse(fs.readFileSync(scoreSrc, "utf8"));
    const BUCKETS = 64;
    const buckets = Array.from({ length: BUCKETS }, () => ({}));
    const bpm = {};
    const songs = raw.songs || {};
    for (const [name, entry] of Object.entries(songs)) {
      const bytes = Buffer.from(name, "utf8");
      let h = 5381;
      for (let i = 0; i < bytes.length; i++) h = (((h << 5) + h) + bytes[i]) & 0x7fffffff;
      buckets[h & 63][name] = entry;
      if (typeof entry?.bpm === "number") bpm[name] = entry.bpm;
    }
    fs.mkdirSync(scoreOut, { recursive: true });
    const meta = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k !== "songs" && k !== "_about") meta[k] = v;
    }
    meta.buckets = BUCKETS;
    fs.writeFileSync(metaOut, JSON.stringify(meta));
    fs.writeFileSync(path.join(scoreOut, "bpm.json"), JSON.stringify(bpm));
    for (let i = 0; i < BUCKETS; i++) {
      fs.writeFileSync(path.join(scoreOut, `b${String(i).padStart(2, "0")}.json`), JSON.stringify(buckets[i]));
    }
    console.log(`split score-table.json (${Object.keys(songs).length} songs) -> site/scores/ (${BUCKETS} buckets)`);
  }
}

// --- Models: any texture still a PNG (a model convert.py or mini.py has just written) becomes
// lossless WebP, the same pixels in about half the bytes (tools/webp_models.py; quick when none are). ---
{
  const venvWin = path.join(root, "tools", ".venv", "Scripts", "python.exe");
  const venvPosix = path.join(root, "tools", ".venv", "bin", "python");
  const py = fs.existsSync(venvWin) ? venvWin : fs.existsSync(venvPosix) ? venvPosix : "python";
  console.log(execFileSync(py, [path.join(root, "tools", "webp_models.py")], { encoding: "utf8" }).trim().split("\n").at(-1));
  // The overlay fonts (tools/overlay_fonts.py): the Japanese and emoji in the manifest's names,
  // so a video's subtitles don't come out as boxes where Chrome has no such font (the renderer).
  // Their hash goes into video.js's OVERLAY_FONTS_V, so a new cut gets a new URL.
  const fontLine = execFileSync(py, [path.join(root, "tools", "overlay_fonts.py")], { encoding: "utf8" }).trim();
  console.log(fontLine);
  const videoJs = path.join(root, "site", "video.js"), fontsV = fontLine.split(" ").at(-1);
  const videoText = fs.readFileSync(videoJs, "utf8");
  const videoNext = videoText.replace(/const OVERLAY_FONTS_V = "[^"]*";/, `const OVERLAY_FONTS_V = "${fontsV}";`);
  if (videoNext === videoText && !videoText.includes(`"${fontsV}"`)) throw new Error("video.js has no OVERLAY_FONTS_V to stamp");
  if (videoNext !== videoText) fs.writeFileSync(videoJs, videoNext);
}

// --- Cache-busting and the deploy list ---
// Every local module the page loads (`from "./x.js"` and `import("./x.js")` in index.html, then
// those modules' own imports), its web workers (`new Worker("./x.js")`, e.g. bpm-worker.js, and
// their imports), and its stylesheet (style.css, linked from index.html), gets
// ?v=<first 8 hex of its sha256> on each import of it, written
// back into the file that imports it. So a changed module gets a new URL, and so does every
// module that imports it (its import line changed), and no browser, nor arando's hour-long
// cache, can pair a new page with an old script. Nothing to bump by hand.
// deploy-files.txt (beside this file) is what both deploy scripts send from ./site: the page,
// those modules, and SITE_FILES below. Each is checked to exist, so a typo stops the deploy.
const SITE_FILES = ["index.html", "privacy.html", "song-requests.html", "songs.html", "song-changelog.json", "dances.html", "dance-changelog.json", "bugs.html", "manifest.json", "score-table.json", "scores", "beats.json", "dance-sync.json",
                    "app.webmanifest", "sw.js", "offline.html", "emotes.json", "song-facets.json",
                    "vendor", "icons", "music", "art", "models", "tall", "anims", "props", "thumbs", "signature", "stages", "fonts", "crowd"];
const siteDir = path.join(root, "site");
const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bnew\s+(?:Shared)?Worker\s*\(\s*|<link rel="(?:stylesheet|modulepreload)" href=)(["'])\.\/([\w.\-\/]+\.(?:m?js|css))(?:\?v=[^"']*)?\2/g;
const crypto = await import("node:crypto");
const stamps = new Map(); // module path -> its hash (null while it's being stamped: an import cycle)
let restamped = 0;
function stamp(rel) {
  if (stamps.has(rel)) {
    if (stamps.get(rel) === null) throw new Error(`Import cycle through ${rel}`);
    return stamps.get(rel);
  }
  stamps.set(rel, null);
  const file = path.join(siteDir, rel);
  if (!fs.existsSync(file)) throw new Error(`${rel} is imported but isn't in site/`);
  const text = fs.readFileSync(file, "utf8");
  // vendor/ (three.js and the like) is left as it comes: it never changes between deploys.
  const next = text.replace(IMPORT, (all, how, q, dep) => {
    const target = path.posix.join(path.posix.dirname(rel), dep);
    return target.startsWith("vendor/") ? all : `${how}${q}./${dep}?v=${stamp(target)}${q}`;
  });
  if (next !== text) { fs.writeFileSync(file, next); restamped++; }
  const hash = crypto.createHash("sha256").update(next).digest("hex").slice(0, 8);
  stamps.set(rel, hash);
  return hash;
}
stamp("index.html");
stamp("songs.html");
stamp("dances.html");
stamp("bugs.html");
stamp("song-requests.html");
// The service worker (sw.js, for installing the site as an app) keeps offline.html and its icon:
// their hash goes into its VERSION, so a changed offline page makes browsers install it afresh.
{
  const sw = path.join(siteDir, "sw.js"), text = fs.readFileSync(sw, "utf8");
  const hash = crypto.createHash("sha256");
  for (const f of ["offline.html", "icons/app-192.png"]) hash.update(fs.readFileSync(path.join(siteDir, f)));
  const next = text.replace(/const VERSION = "[^"]*";/, `const VERSION = "${hash.digest("hex").slice(0, 8)}";`);
  if (next === text && !/const VERSION = "[0-9a-f]{8}";/.test(text)) throw new Error("sw.js has no VERSION to stamp");
  if (next !== text) { fs.writeFileSync(sw, next); restamped++; }
}
const modules = [...stamps.keys()].filter(f => !SITE_FILES.includes(f)).sort();
for (const f of SITE_FILES) if (!fs.existsSync(path.join(siteDir, f))) throw new Error(`site/${f} is in SITE_FILES but missing`);
fs.writeFileSync(path.join(root, "deploy-files.txt"), [...SITE_FILES, ...modules].join("\n") + "\n");
console.log(`${modules.length} modules (${restamped} files re-stamped) -> deploy-files.txt`);
