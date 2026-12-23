// Builds the site: converts every video/gif in ./umas to animated webp in ./site/umas,
// and writes ./site/manifest.json listing those plus the songs in ./site/music and their album
// covers in ./site/art (from tools/album_art.py).
// Re-run any time you add files. Existing webps are skipped unless --force is passed.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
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
  // Avoid loading the scoring matrix for each song lookup.
  const raw = fs.existsSync(scoreSrc) ? JSON.parse(fs.readFileSync(scoreSrc, "utf8")) : {};
  const metadata = raw.songs || {};
  const catalog = [];
  for (const file of music) {
    const name = file.replace(/\.mp3$/i, "");
    const pair = name.match(/^(.+?) - (.+)$/);
    catalog.push(pair ? pair.slice(1) : ["", name]);
    const fm = metadata[file]?.fm;
    if (fm?.[0] && fm[1]) catalog.push(fm.slice(0, 2));
  }
  fs.writeFileSync(path.join(root, "site", "song-catalog.json"), JSON.stringify(catalog));
  const scoreOut = path.join(root, "site", "scores");
  const metaOut = path.join(scoreOut, "meta.json");
  const needsSplit = force || !fs.existsSync(metaOut)
    || (fs.existsSync(scoreSrc) && fs.statSync(scoreSrc).mtimeMs > fs.statSync(metaOut).mtimeMs);
  if (needsSplit && fs.existsSync(scoreSrc)) {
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

// --- Replaced models and animations: site/asset-v.js ---
// .glb/.umac files are cached a week at plain URLs (.htaccess; Cloudflare on umadle.me), so a file
// rebuilt under the same name kept serving its old copy (Point and Pose's knee fix, 2026-12-12).
// tools/asset-sigs.json remembers every file's size and mtime. A file whose signature changed since
// the last build was replaced: it gets a ?v= of its content hash for ASSET_KEEP_DAYS (well past the
// week any cached copy of the plain URL can live), via assetUrl() in asset-v.js. A folder with more
// than ASSET_DIR_AT replaced at once (a mass rebuild) gets one folder-wide stamp instead.
// New files need nothing (no stale copy exists). `--replaced <path>...` (site-relative) stamps files
// whose mtime was kept by the copy.
{
  const siteRoot = path.join(root, "site"), ASSET_KEEP_DAYS = 30, ASSET_DIR_AT = 40;
  const stateFile = path.join(root, "tools", "asset-sigs.json");
  const sigs = {};
  const walk = dir => {
    for (const e of fs.readdirSync(path.join(siteRoot, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(glb|umac)$/i.test(e.name)) {
        const st = fs.statSync(path.join(siteRoot, rel));
        sigs[rel] = `${st.size}-${Math.round(st.mtimeMs)}`;
      }
    }
  };
  for (const dir of ["anims", "models", "tall", "props", "stages"]) if (fs.existsSync(path.join(siteRoot, dir))) walk(dir);
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : null;
  const stamped = state?.stamped ?? {};
  const today = new Date().toISOString().slice(0, 10);
  const flagAt = process.argv.indexOf("--replaced");
  const forced = flagAt < 0 ? [] : process.argv.slice(flagAt + 1).filter(a => !a.startsWith("--")).map(a => a.replace(/\\/g, "/").replace(/^(\.\/)?(site\/)?/, ""));
  for (const f of forced) if (!sigs[f]) throw new Error(`--replaced ${f}: no such .glb/.umac under site/`);
  const replaced = [...new Set([...forced, ...(state ? Object.keys(sigs).filter(f => state.sigs[f] && state.sigs[f] !== sigs[f]) : [])])];
  const byDir = new Map();
  for (const f of replaced) {
    const dir = f.slice(0, f.lastIndexOf("/") + 1);
    byDir.set(dir, [...(byDir.get(dir) ?? []), f]);
  }
  const sha8 = data => crypto.createHash("sha256").update(data).digest("hex").slice(0, 8);
  for (const [dir, files] of byDir) {
    if (files.length > ASSET_DIR_AT) {
      for (const key of Object.keys(stamped)) if (key.startsWith(dir) && !key.slice(dir.length).includes("/")) delete stamped[key];
      stamped[dir] = { v: sha8(files.map(f => `${f}:${sigs[f]}`).join("\n")), day: today };
    } else {
      for (const f of files) stamped[f] = { v: sha8(fs.readFileSync(path.join(siteRoot, f))), day: today };
    }
  }
  for (const [key, { day }] of Object.entries(stamped)) {
    if (Date.parse(today) - Date.parse(day) > ASSET_KEEP_DAYS * 864e5 || (!key.endsWith("/") && !sigs[key])) delete stamped[key];
  }
  fs.writeFileSync(stateFile, JSON.stringify({ stamped, sigs }) + "\n");
  const versions = Object.fromEntries(Object.entries(stamped).sort().map(([k, { v }]) => [k, v]));
  const js = `// Written by build.mjs (don't edit): ?v= stamps for models and animations rebuilt under the same
// name, so browsers and Cloudflare fetch the new file instead of a week-old cached copy.
// Keys are site paths; one ending in "/" stamps that whole folder.
const V = ${JSON.stringify(versions, null, 1)};

export function assetUrl(url) {
  const [file, query] = url.replace(/^\\.\\//, "").split("?");
  let key;
  try { key = decodeURIComponent(file); } catch { return url; }
  let v = V[key];
  for (let i = key.lastIndexOf("/"); !v && i > 0; i = key.lastIndexOf("/", i - 1)) v = V[key.slice(0, i + 1)];
  return v ? \`\${url}\${query === undefined ? "?" : "&"}v=\${v}\` : url;
}
`;
  const jsFile = path.join(siteRoot, "asset-v.js");
  if (!fs.existsSync(jsFile) || fs.readFileSync(jsFile, "utf8") !== js) fs.writeFileSync(jsFile, js);
  console.log(state
    ? `${replaced.length} replaced models/animations this build, ${Object.keys(versions).length} stamped -> site/asset-v.js`
    : `tools/asset-sigs.json started (${Object.keys(sigs).length} models/animations); later builds stamp replaced ones`);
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
const SITE_FILES = ["song-catalog.json", "index.html", "score-brass.mp3", "privacy.html", "song-requests.html", "songs.html", "song-changelog.json", "dances.html", "dance-changelog.json", "bugs.html", "manifest.json", "score-table.json", "scores", "beats.json", "dance-sync.json",
                    "app.webmanifest", "sw.js", "offline.html", "emotes.json", "song-facets.json",
                    "vendor", "icons", "music", "art", "models", "tall", "anims", "props", "thumbs", "signature", "stages", "fonts", "crowd"];
const siteDir = path.join(root, "site");
const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bnew\s+(?:Shared)?Worker\s*\(\s*|\bnew\s+URL\s*\(\s*|<link rel="(?:stylesheet|modulepreload)" href=)(["'])(\.{1,2}\/)([\w.\-\/]+\.(?:m?js|css))(?:\?v=[^"']*)?\2/g;
const stamps = new Map(); // module path -> its hash (null while it's being stamped: an import cycle)
const loads = new Map(); // module path -> what it loads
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
  // A page in a folder of its own may set <base href="../">, and then its addresses are from the folder above.
  const from = path.posix.join(path.posix.dirname(rel), /<base href="\.\.\/">/.test(text) ? ".." : ".");
  const next = text.replace(IMPORT, (all, how, q, up, dep) => {
    const target = path.posix.join(from, up, dep);
    loads.set(rel, [...loads.get(rel) ?? [], target]);
    return /^(vendor|capture)\//.test(target) ? all : `${how}${q}${up}${dep}?v=${stamp(target)}${q}`;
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
// sitemap.xml's <lastmod>s, so search engines recrawl the changelogs when they gain a day: the
// newest day in each changelog, and the build day for the front page (its roll changes daily).
{
  const file = path.join(siteDir, "sitemap.xml"), text = fs.readFileSync(file, "utf8");
  const newest = keys => keys.filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort().at(-1);
  const json = f => JSON.parse(fs.readFileSync(path.join(siteDir, f), "utf8"));
  const days = {
    "": new Date().toISOString().slice(0, 10),
    "songs.html": newest(Object.keys(json("song-changelog.json"))),
    "dances.html": newest(Object.keys(json("dance-changelog.json"))),
    "bugs.html": newest([...fs.readFileSync(path.join(siteDir, "bugs.html"), "utf8").matchAll(/<time datetime="([\d-]+)"/g)].map(m => m[1])),
  };
  let next = text;
  for (const [page, day] of Object.entries(days)) {
    if (!day) continue;
    const loc = `<loc>https://umadle.me/${page}</loc>`;
    if (!next.includes(loc)) throw new Error(`sitemap.xml has no ${loc}`);
    next = next.replace(new RegExp(`(${loc.replace(/[.]/g, "\\.")})(<lastmod>[^<]*</lastmod>)?`), `$1<lastmod>${day}</lastmod>`);
  }
  if (next !== text) fs.writeFileSync(file, next);
}
// The page asks for Studio's own files on the test site only, so what's only reached through those isn't on the main list.
const reached = new Set(), reach = f => { if (reached.has(f) || f.startsWith("studio/")) return; reached.add(f); (loads.get(f) ?? []).forEach(reach); };
["index.html", "songs.html", "dances.html", "bugs.html", "song-requests.html"].forEach(reach);
const modules = [...stamps.keys()].filter(f => reached.has(f) && !SITE_FILES.includes(f)).sort();
for (const f of SITE_FILES) if (!fs.existsSync(path.join(siteDir, f))) throw new Error(`site/${f} is in SITE_FILES but missing`);
fs.writeFileSync(path.join(root, "deploy-files.txt"), [...SITE_FILES, ...modules].join("\n") + "\n");
// Pages that only go to the test site for now: stamped after the list above is written, and listed apart in
// deploy-files-test.txt, which only deploy.sh reads.
const TEST_PAGES = ["studio/index.html", "studio/bugs.html", "studio/tutorials.html", "studio/capture.html"].filter(f => fs.existsSync(path.join(siteDir, f)));
{
  const listed = new Set([...SITE_FILES, ...modules]);
  for (const f of TEST_PAGES) stamp(f);
  const extra = [...[...stamps.keys()].filter(f => !listed.has(f)).sort(), "capture", "studio/art", ...fs.existsSync(path.join(siteDir, "studio/tutorials")) ? ["studio/tutorials"] : []]; // (capture/: what Studio tracks people in videos with; studio/art/: its icon and link picture)
  // Every script a page loads has to be on one of the lists: an import written without its ?v= isn't stamped, or uploaded.
  const going = [...listed, ...extra], has = f => going.some(x => x === f || f.startsWith(`${x}/`));
  for (const f of going) if (/\.m?js$/.test(f) && fs.existsSync(path.join(siteDir, f))) for (const [, to] of fs.readFileSync(path.join(siteDir, f), "utf8").matchAll(/^\s*import\s*(?:[^"';]*?from\s*)?["'](\.[^"'?]+)/gm)) { const at = path.posix.join(path.posix.dirname(f), to); if (!has(at)) throw new Error(`site/${f} imports ${at}, which isn't uploaded (give the import a ?v=)`); }
  fs.writeFileSync(path.join(root, "deploy-files-test.txt"), extra.map(f => f + "\n").join(""));
}
console.log(`${modules.length} modules (${restamped} files re-stamped) -> deploy-files.txt`);
