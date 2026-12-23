// Run after build.mjs so the manifest reflects the tracks ready for this update.
import { readFileSync, writeFileSync } from "node:fs";
import { resolveSong } from "../site/song-filename.mjs";

const [date, ...extra] = process.argv.slice(2);
const day = new Date(`${date}T00:00:00Z`);
if (extra.length || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ||
    Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
  console.error("Usage: node tools/record-song-update.mjs YYYY-MM-DD");
  process.exit(1);
}

const json = url => JSON.parse(readFileSync(url, "utf8"));
const { music, renamed } = json(new URL("../site/manifest.json", import.meta.url));
const baseline = json(new URL("./song-changelog-baseline.json", import.meta.url));
const file = new URL("../site/song-changelog.json", import.meta.url);
const updates = json(file);
const library = new Set(music);
const recorded = new Set([...baseline, ...Object.values(updates).flat()]
  .map(name => resolveSong(name, library, renamed)));
const additions = music.filter(name => !recorded.has(name));
if (!additions.length) {
  console.log("No unrecorded songs in the manifest.");
  process.exit(0);
}

updates[date] = [...(updates[date] ?? []), ...additions];
writeFileSync(file, JSON.stringify(updates, null, 2) + "\n");
const count = updates[date].length;
console.log(`Recorded ${additions.length} songs for ${date}. Add or update this line under the dated heading in site/index.html:`);
console.log(`<li><a data-changelog-link href="songs.html?d=${date}">Added ${count} ${count === 1 ? "song" : "songs"}</a></li>`);
