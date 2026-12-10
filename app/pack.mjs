// Builds the Umadle app from site/ (see docs/pc-app-spec.md).
//
//   node app/pack.mjs core        dist-core/: the page, code and small data, embedded in the binary
//   node app/pack.mjs desktop     core, release exe, release/Umadle/ (exe + content/) and Umadle-<ver>-windows.zip
//
// The desktop zip is portable: extract it anywhere and run Umadle.exe. content/ holds every uma
// (mini and tall), dance, prop and Umamusume stage, so nothing needs the internet but YouTube
// downloads.
// Nothing server-side ships: a leak check fails the build on PHP, databases, keys or secrets.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(APP, "..", "site");
const CORE = path.join(APP, "dist-core");
const RELEASE = path.join(APP, "release", "Umadle");
const VERSION = JSON.parse(fs.readFileSync(path.join(APP, "src-tauri", "tauri.conf.json"), "utf8")).version;
const mode = process.argv[2] ?? "desktop";

// --- What ships ---------------------------------------------------------------------------------
// Root files left out: the server side, other pages, and everything about the site's own songs.
const ROOT_SKIP = new Set(["sw.js", "beats.json", "song-changelog.json", "song-facets.json", "uma-songs.json", "score-data.json",
  "og-image.jpg", "robots.txt", "sitemap.xml", "app.webmanifest", "manifest.webmanifest"]);
const ROOT_EXT = new Set([".js", ".mjs", ".css", ".json", ".png", ".webp", ".svg", ".woff2"]);
const CORE_DIRS = ["vendor", "fonts", "icons", "signature"];
// The big assets, in content/ beside the exe. [dir, keep(file name)]
const CONTENT = [
  ["models", () => true],
  ["tall", () => true],
  ["anims", () => true],
  ["props", (rel) => !rel.startsWith("jukebox")],
  ["umas", () => true],
  ["crowd", () => true],
  ["stages", (rel) => rel === "stages.json" || rel.startsWith("sky/") || (rel.startsWith("uma-") && rel.endsWith(".glb"))],
  ["thumbs", (rel) => !rel.startsWith("songs/") && (!rel.startsWith("stages/") || rel.startsWith("stages/uma-"))],
];

const rm = p => fs.rmSync(p, { recursive: true, force: true });
const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join("/")];
});
const copy = (src, dst) => { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); };
// Hard links where possible (same drive): the release folder costs no extra space or time.
const link = (src, dst) => {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try { fs.linkSync(src, dst); } catch { fs.copyFileSync(src, dst); }
};

function buildCore() {
  rm(CORE);
  let n = 0;
  for (const f of fs.readdirSync(SITE)) {
    const p = path.join(SITE, f);
    if (!fs.statSync(p).isFile()) continue;
    const ext = path.extname(f).toLowerCase();
    if (f === "index.html" || (ROOT_EXT.has(ext) && !ROOT_SKIP.has(f) && !f.startsWith("i18n-test"))) {
      copy(p, path.join(CORE, f));
      n++;
    }
  }
  for (const d of CORE_DIRS) for (const f of walk(path.join(SITE, d))) { copy(path.join(SITE, d, f), path.join(CORE, d, f)); n++; }
  // The jukebox loads at start-up, so it's embedded; the rest of props/ (Golden Freddy, the library) is content.
  for (const f of fs.readdirSync(path.join(SITE, "props"))) {
    if (f.startsWith("jukebox")) { copy(path.join(SITE, "props", f), path.join(CORE, "props", f)); n++; }
  }
  for (const f of walk(path.join(APP, "web"))) { copy(path.join(APP, "web", f), path.join(CORE, "app", f)); n++; }
  // The score table without the per-song scores (25 MB of them): the app only needs the dances' tempos.
  const table = JSON.parse(fs.readFileSync(path.join(SITE, "score-table.json"), "utf8"));
  table.songs = {};
  fs.writeFileSync(path.join(CORE, "score-table.json"), JSON.stringify(table));
  // No site music in the manifest (the protocol strips it too, for dev runs off site/).
  const manifest = JSON.parse(fs.readFileSync(path.join(SITE, "manifest.json"), "utf8"));
  Object.assign(manifest, { music: [], art: [], umaSongs: [], renamed: {}, duplicates: {} });
  fs.writeFileSync(path.join(CORE, "manifest.json"), JSON.stringify(manifest));
  leakCheck(CORE);
  console.log(`dist-core: ${n} files, ${mb(dirSize(CORE))}`);
}

function buildContent(dest) {
  rm(dest);
  let n = 0, bytes = 0;
  for (const [dir, keep] of CONTENT) {
    const root = path.join(SITE, dir);
    for (const rel of walk(root)) {
      if (!keep(rel)) continue;
      link(path.join(root, rel), path.join(dest, dir, rel));
      bytes += fs.statSync(path.join(root, rel)).size;
      n++;
    }
  }
  leakCheck(dest);
  console.log(`content: ${n} files, ${mb(bytes)}`);
}

// --- Leak check ------------------------------------------------------------------------------------
const BAD_EXT = /\.(php|db|sqlite|sqlite3|env|pem|key|p12|pfx|bak|log)$/i;
const BAD_DIR = /(^|\/)(accounts|suggestions|stats|share-links|share-videos|\.git)(\/|$)/i;
const BAD_TEXT = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /LASTFM_[A-Z_]*\s*=/, /client_secret["']?\s*[:=]\s*["'][A-Za-z0-9_-]{16,}/i,
  /ionos|perfora\.net|kundenserver/i, /\b192\.168\.\d+\.\d+/];
function leakCheck(dir) {
  const problems = [];
  for (const rel of walk(dir)) {
    if (BAD_EXT.test(rel) || BAD_DIR.test(rel)) problems.push(rel);
    if (/\.(js|mjs|html|json|css)$/.test(rel)) {
      const text = fs.readFileSync(path.join(dir, rel), "utf8");
      for (const re of BAD_TEXT) if (re.test(text)) problems.push(`${rel}: ${re}`);
    }
  }
  if (problems.length) {
    console.error("Leak check failed:\n  " + problems.join("\n  "));
    process.exit(1);
  }
}

const dirSize = d => walk(d).reduce((s, f) => s + fs.statSync(path.join(d, f)).size, 0);
const mb = b => `${(b / 1048576).toFixed(1)} MB`;
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });

buildCore();
if (mode === "desktop") {
  run("cargo", ["build", "--release", "--features", "custom-protocol", "-p", "umadle"], { cwd: APP });
  rm(RELEASE);
  fs.mkdirSync(RELEASE, { recursive: true });
  fs.copyFileSync(path.join(APP, "target", "release", "umadle.exe"), path.join(RELEASE, "Umadle.exe"));
  fs.writeFileSync(path.join(RELEASE, "README.txt"), [
    `Umadle ${VERSION} for Windows`,
    "",
    "Run Umadle.exe. No install needed: keep this folder together (Umadle.exe needs content\\ beside it).",
    "On first start it asks for your music folder. It finds the beat of every song once and remembers it.",
    "",
    "Needs Windows 10 or 11 (with Microsoft Edge WebView2, which Windows already has).",
    "Works offline. Only YouTube downloads use the internet.",
    "Your library, playlists and imported models are kept in %LOCALAPPDATA%\\me.umadle.app.",
    "",
  ].join("\r\n"));
  buildContent(path.join(RELEASE, "content"));
  if (process.argv.includes("--no-zip")) process.exit(0); // test runs
  const zip = path.join(APP, "release", `Umadle-${VERSION}-windows.zip`);
  rm(zip);
  // Stored, not deflated: the models and images are compressed already, and it's far faster.
  run("C:/Program Files/7-Zip/7z.exe", ["a", "-tzip", "-mx=0", "-mmt=on", zip, "Umadle"], { cwd: path.join(APP, "release"), stdio: ["ignore", "ignore", "inherit"] });
  console.log(`${zip}: ${mb(fs.statSync(zip).size)}`);
}
