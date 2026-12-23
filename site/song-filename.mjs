// Prefer a name still in the library, then follow aliases to the current filename.
export function resolveSong(name, music, renamed = {}) {
  const seen = new Set();
  while (!music.has(name) && Object.hasOwn(renamed, name) && !seen.has(name)) {
    seen.add(name);
    name = renamed[name];
  }
  return name;
}

// Revised loops keep their published filenames and use a fresh browser cache entry.
const revisedAudio = new Map([
  ["Tame Impala - Dracula.mp3", "?v=3b5c80bd"],
  ["SMTOWN - EXO 엑소 '으르렁'.mp3", "?v=f2e51ded"],
  ["Homer Simpson - Let the Farts Out.mp3", "?v=9c83d745"],
  ["Duran Duran - INVISIBLE.mp3", "?v=db2b9164"],
]);

export function songAudioUrl(name) {
  return "music/" + encodeURIComponent(name) + (revisedAudio.get(name) ?? "");
}

export function catalogSongs({ music, duplicates = {} }) {
  return music.filter(song => !Object.hasOwn(duplicates, song));
}

export function catalogNames({ duplicates = {} }, title) {
  const aliases = new Map();
  for (const [alias, canonical] of Object.entries(duplicates)) {
    if (!aliases.has(canonical)) aliases.set(canonical, []);
    aliases.get(canonical).push(title(alias));
  }
  return song => [title(song), ...(aliases.get(song) ?? [])].join("\n");
}
