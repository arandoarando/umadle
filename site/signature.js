// Signature rolls: some umas have a signature tune of their own (a short loop in ./signature) and
// a dance to go with it. When the daily roll lands on one of them, 1 time in 5 she dances it, at
// its own speed, while her tune plays once over a camera orbit; then she takes up the roll's dance,
// its song starts and its score is tallied (playRoll in index.html).
//
// Whether a roll gets it is worked out from the roll itself (its day, uma, dance, song and
// rerolls), not stored, so every device, a synced or imported history and the badge
// (badges.js) all agree on it, the same way the streaks are worked out from the history.

// The uma's name (as nameOf gives it) -> her tune (in ./signature) and dance (in ./anims; the
// picker's "Dance N" is the Nth _loop in anims/index.json).
export const SIGNATURES = {
  "Sakura Bakushin O": { tune: "Sakura Bakushin O.mp3", dance: "anm_min_eve_type00_music09_loop" },   // Dance 16
  "Gold Ship": { tune: "Gold Ship.mp3", dance: "anm_min_eve_type00_music09_loop" },                   // Dance 16
  "Haru Urara": { tune: "Haru Urara.mp3", dance: "anm_min_eve_type00_music08_loop" },                 // Dance 15
  "Sakura Chiyono O": { tune: "Sakura Chiyono O.mp3", dance: "anm_min_eve_type00_music05_loop" },     // Dance 12
  "Matikanetannhauser": { tune: "Matikanetannhauser.mp3", dance: "anm_min_eve_type00_dance14_loop" }, // Dance 6
  "Tokai Teio": { tune: "Tokai Teio.mp3", dance: "anm_min_eve_type00_music05_loop" },                 // Dance 12
};

// Rolls before this day never had one (the feature didn't exist yet).
export const SIGNATURE_SINCE = "2026-11-15";
export const SIGNATURE_ODDS = 5; // 1 in 5

const charaOf = outfit => outfit?.match(/^\d+ (.+?) - /)?.[1];

// FNV-1a, so the pick is the same in every browser.
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

// Her { tune, dance } if `roll` ({ day, outfit, dance, song, rerolls }) is a signature roll, else null.
export function signatureOf(roll, day = roll?.day) {
  const sig = SIGNATURES[charaOf(roll?.outfit)];
  if (!sig || !day || day < SIGNATURE_SINCE) return null;
  const key = [day, roll.outfit, roll.dance, roll.song, roll.rerolls ?? 0].join("|");
  return hash(key) % SIGNATURE_ODDS === 0 ? sig : null;
}

// Any uma's { tune, dance }, for the test host's preview button (hers if she has one).
export const signatureFor = outfit => SIGNATURES[charaOf(outfit)] ?? Object.values(SIGNATURES)[0] ?? null;
