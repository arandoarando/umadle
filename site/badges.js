// Badges: milestones earned from the daily history (account.js), shown in the account panel's
// Collection tab. Nothing is stored for them: they're worked out from the history each time, the
// same way the streaks are, so a synced or imported history earns them too. Luck badges go by
// the current score table, as the history's points do.
//
// Each badge has a group (its colour), a name, what earns it, and `need`: how many of `count`
// it takes. count(day state) is replayed day by day so a badge knows the day it was earned.
import { CUSHION_AFTER, FREE_DAYS, dayNum } from "./account.js?v=922f5ea1";
import { TIERS } from "./fx.js?v=b56ab40a";
import { signatureOf } from "./signature.js?v=8e9ec389";

// One luck badge per roll tier (fx.js's, the ones with a banner and a show). A roll counts for its
// own tier and every milder one on its side, as a Top 1% roll is also a Top 5% one. The tiers
// that already had a badge keep its id, so nobody is told they've earned it again.
const TIER_IDS = { good: "top-5", epic: "top-1", mythic: "top-01", catastrophe: "womp" };
const TIER_NOTES = { catastrophe: ". It happens", doomed: ". Impressive, in a way" };
const tierBadges = top => TIERS.filter(t => t.top === top).reverse().map(t => ({
  id: TIER_IDS[t.name] ?? `${top ? "top" : "bottom"}-${t.name}`, group: top ? "luck" : "unluck", name: t.title.replace(/!$/, ""),
  what: `A ${top ? "Top" : "Bottom"} ${+(t.at * 100).toFixed(2)}% roll${TIER_NOTES[t.name] ?? ""}`, need: 1, count: s => s.tiers[t.name],
}));

// A badge for a share of one collection (umas, songs or dances): need is that share of what's on
// the site now, rounded up, so it moves if the site grows.
const PCT_NAMES = {
  umas: { 25: "Scouting report", 50: "Half the stable", 75: "Packed paddock" },
  songs: { 25: "Mixtape", 50: "Record shelf", 75: "Music library" },
  dances: { 25: "Warming up", 50: "Half the routine", 75: "Dance captain" },
};
const pctBadges = kind => [25, 50, 75].map(p => ({
  id: `${kind}-${p}pct`, group: "collect", name: PCT_NAMES[kind][p], what: `Collect ${p}% of the ${kind}`,
  need: s => Math.ceil(s.all[kind] * p / 100), count: s => s[kind],
}));

// Rolls on a day of the year (by the history's day, "YYYY-MM-DD").
const onDay = (id, name, what, mmdd) => ({ id, group: "quirk", name, what, need: 1, count: s => s.dates[mmdd] ?? 0 });
// Landing on one exact daily score at least once.
const exactScore = (pts, name, group = "quirk", what = `Roll an exact score of ${pts.toLocaleString()}`) =>
  ({ id: `score-${pts}`, group, name, what, need: 1, count: s => s.exact[pts] ?? 0 });
// Cumulative daily score milestones.
const totalPoints = (pts, name) =>
  ({ id: `pts-${pts}`, group: "score", name, what: `Earn ${pts.toLocaleString()} cumulative points`, need: pts, count: s => s.points });

export const BADGES = [
  // Rolling
  { id: "debut", group: "roll", name: "Debut", what: "Roll your first daily uma", need: 1, count: s => s.played },
  { id: "played-30", group: "roll", name: "Regular", what: "30 daily rolls", need: 30, count: s => s.played },
  { id: "played-50", group: "roll", name: "Familiar face", what: "50 daily rolls", need: 50, count: s => s.played },
  { id: "played-100", group: "roll", name: "Veteran", what: "100 daily rolls", need: 100, count: s => s.played },
  { id: "played-200", group: "roll", name: "Old hand", what: "200 daily rolls", need: 200, count: s => s.played },
  { id: "played-365", group: "roll", name: "A whole year", what: "365 daily rolls", need: 365, count: s => s.played },
  { id: "played-500", group: "roll", name: "Devotee", what: "500 daily rolls", need: 500, count: s => s.played },
  { id: "played-730", group: "roll", name: "Two whole years", what: "730 daily rolls", need: 730, count: s => s.played },
  { id: "played-1000", group: "roll", name: "Thousand club", what: "1,000 daily rolls", need: 1000, count: s => s.played },
  { id: "played-1500", group: "roll", name: "Living legend", what: "1,500 daily rolls", need: 1500, count: s => s.played },
  { id: "played-2000", group: "roll", name: "Hall of fame", what: "2,000 daily rolls", need: 2000, count: s => s.played },
  // Cumulative score milestones
  totalPoints(1000, "First grand"),
  totalPoints(5000, "High scorer"),
  totalPoints(10000, "Ten grand"),
  totalPoints(25000, "Point collector"),
  totalPoints(50000, "Fifty grand"),
  totalPoints(100000, "Six figures"),
  totalPoints(250000, "Quarter million"),
  totalPoints(500000, "Half a million"),
  totalPoints(750000, "Three quarters"),
  totalPoints(1000000, "Millionaire"),
  // Streaks (the best one, cushion and all, as the panel counts it)
  { id: "streak-7", group: "streak", name: "Hot streak", what: "A 7-day streak", need: 7, count: s => s.best },
  { id: "streak-14", group: "streak", name: "Fortnight", what: "A 14-day streak", need: 14, count: s => s.best },
  { id: "streak-30", group: "streak", name: "Iron will", what: "A 30-day streak", need: 30, count: s => s.best },
  { id: "streak-50", group: "streak", name: "Committed", what: "A 50-day streak", need: 50, count: s => s.best },
  { id: "streak-100", group: "streak", name: "Unstoppable", what: "A 100-day streak", need: 100, count: s => s.best },
  { id: "streak-150", group: "streak", name: "Long distance", what: "A 150-day streak", need: 150, count: s => s.best },
  { id: "streak-200", group: "streak", name: "Relentless", what: "A 200-day streak", need: 200, count: s => s.best },
  { id: "streak-250", group: "streak", name: "Ironclad", what: "A 250-day streak", need: 250, count: s => s.best },
  { id: "streak-300", group: "streak", name: "Triple crown", what: "A 300-day streak", need: 300, count: s => s.best },
  // Collection (only what's on the site now counts, as in the Collection tab)
  { id: "umas-25", group: "collect", name: "Talent scout", what: "Collect 25 umas", need: 25, count: s => s.umas },
  ...pctBadges("umas"),
  { id: "umas-all", group: "collect", name: "Full stable", what: "Collect every uma", need: s => s.all.umas, count: s => s.umas },
  { id: "wardrobe", group: "collect", name: "Full wardrobe", what: "Every outfit of one uma (with two or more)", need: 1, count: s => s.wardrobes },
  { id: "wardrobe-5", group: "collect", name: "Fashionista", what: "Every outfit of five umas (with two or more)", need: 5, count: s => s.wardrobes },
  { id: "outfits-all", group: "collect", name: "Costume department", what: "Collect every outfit", need: s => s.all.outfits, count: s => s.outfits },
  ...pctBadges("songs"),
  { id: "songs-100", group: "collect", name: "Crate digger", what: "Collect 100 songs", need: 100, count: s => s.songs },
  { id: "songs-all", group: "collect", name: "Complete discography", what: "Collect every song", need: s => s.all.songs, count: s => s.songs },
  ...pctBadges("dances"),
  { id: "dances-all", group: "collect", name: "Every move", what: "Collect every dance", need: s => s.all.dances, count: s => s.dances },
  // Luck, good and bad
  ...tierBadges(true),
  { id: "on-beat", group: "luck", name: "On the beat", what: "Full marks for tempo match", need: 1, count: s => s.onBeat },
  { id: "on-beat-10", group: "luck", name: "Metronome", what: "Full marks for tempo match 10 times", need: 10, count: s => s.onBeat },
  { id: "in-style", group: "luck", name: "Perfect style", what: "Full marks for style match", need: 1, count: s => s.inStyle },
  { id: "in-style-10", group: "luck", name: "Style icon", what: "Full marks for style match 10 times", need: 10, count: s => s.inStyle },
  { id: "perfect-pair", group: "luck", name: "Perfect pair", what: "Full marks for tempo and style in one roll", need: 1, count: s => s.perfectPairs },
  { id: "signature", group: "luck", name: "Encore", what: "A signature roll: her own tune and a lap of honour", need: 1, count: s => s.signatures },
  { id: "signature-3", group: "luck", name: "Curtain call", what: "3 signature rolls", need: 3, count: s => s.signatures },
  ...tierBadges(false),
  // Quirks: coincidences and odd days (rolls on days next to each other, for the "in a row" ones)
  { id: "same-dance", group: "quirk", name: "Déjà vu", what: "The same dance two days in a row", need: 1, count: s => s.repeat.dance },
  { id: "same-dance-3", group: "quirk", name: "Hat trick", what: "The same dance three days in a row", need: 1, count: s => s.triple.dance },
  { id: "same-song", group: "quirk", name: "On repeat", what: "The same song two days in a row", need: 1, count: s => s.repeat.song },
  { id: "same-uma", group: "quirk", name: "Back again", what: "The same uma two days in a row", need: 1, count: s => s.repeat.uma },
  { id: "reroll", group: "quirk", name: "Second thoughts", what: "Spend a reroll token", need: 1, count: s => s.rerolls },
  { id: "reroll-10", group: "quirk", name: "Picky", what: "Spend 10 reroll tokens", need: 10, count: s => s.rerolls },
  { id: "comeback", group: "quirk", name: "Comeback", what: "Roll again after a month or more away", need: 1, count: s => s.comebacks },
  onDay("new-year", "Fresh start", "Roll on New Year's Day", "01-01"),
  onDay("halloween", "Spooky season", "Roll on Halloween", "10-31"),
  onDay("christmas", "Holiday spirit", "Roll on Christmas Day", "12-25"),
  onDay("leap-day", "Leap of faith", "Roll on 29 February", "02-29"),
  // Exact-score badges
  exactScore(42, "Meaning of life"),
  exactScore(67, "Six seven"),
  exactScore(69, "Nice"),
  exactScore(404, "Not found"),
  exactScore(420, "Blaze it"),
  exactScore(666, "Number of the beast"),
  exactScore(777, "Jackpot", "luck"),
  exactScore(808, "Bass drop"),
  exactScore(999, "So close", "luck"),
  exactScore(1000, "Perfection", "luck", "Roll a perfect score of 1,000"),
];

const FREE_NUMS = FREE_DAYS.map(dayNum);
const missedBetween = (a, b) => Math.max(0, b - a - 1) - FREE_NUMS.filter(n => n > a && n < b).length;

// Every badge with its progress: [{ ...badge, need, have, earned: day | null }], in BADGES order.
//   days      the history's days ({ day: entry })
//   table     score-table.json, or null (luck badges then count nothing)
//   site      { outfits: { chara: [model] }, dances: [name], songs: [file] }: what's on the site now
//   rewards   (kept in signature for compatibility; best streak is tracked incrementally here)
//   score     scoreRoll(table, roll) -> { total, top, share, parts } | null
export function badgeProgress(days, { table, site, score }) {
  const keys = Object.keys(days).sort();
  const charaOf = new Map(), outfitsOf = new Map();
  for (const [chara, list] of Object.entries(site.outfits)) {
    for (const o of list) charaOf.set(o, chara);
    outfitsOf.set(chara, list.length);
  }
  const dances = new Set(site.dances), songs = new Set(site.songs);
  const seen = { outfit: new Set(), chara: new Map(), dance: new Set(), song: new Set() };
  const s = { played: 0, best: 0, points: 0, umas: 0, outfits: 0, wardrobes: 0, songs: 0, dances: 0, onBeat: 0, inStyle: 0, perfectPairs: 0,
              signatures: 0, rerolls: 0, comebacks: 0, dates: {}, exact: {},
              repeat: { dance: 0, song: 0, uma: 0 }, triple: { dance: 0, song: 0, uma: 0 },
              tiers: Object.fromEntries(TIERS.map(t => [t.name, 0])),
              all: { umas: outfitsOf.size, outfits: charaOf.size, songs: songs.size, dances: dances.size } };
  const out = BADGES.map(b => ({ ...b, need: typeof b.need === "function" ? b.need(s) : b.need, have: 0, earned: null }));
  const di = table ? new Map(table.dances.map((d, i) => [d.name, i])) : null;
  let prev = null; // the last day rolled, and how many days in a row it kept each of dance, song and uma
  let streak = 0, run = 0, cushion = false, prevNum = null;
  for (const day of keys) {
    const e = days[day], n = dayNum(day);
    s.played++;
    const missed = prevNum === null ? null : missedBetween(prevNum, n);
    if (missed === 0) { streak++; run++; }
    else if (missed === 1 && cushion) { streak++; run = 1; cushion = false; }
    else { streak = 1; run = 1; cushion = false; }
    if (run >= CUSHION_AFTER) cushion = true;
    s.best = Math.max(s.best, streak);
    prevNum = n;
    s.rerolls += e.rerolls ?? 0;
    s.dates[day.slice(5)] = (s.dates[day.slice(5)] ?? 0) + 1;
    const chara = charaOf.get(e.outfit);
    const now = { day, n, dance: e.dance, song: e.song, uma: chara ?? (typeof e.outfit === "string" ? e.outfit.split(" ")[0] : null), run: {} };
    const gap = prev ? n - prev.n : 0;
    if (gap > 30) s.comebacks++;
    for (const k of ["dance", "song", "uma"]) {
      now.run[k] = gap === 1 && now[k] != null && now[k] === prev[k] ? prev.run[k] + 1 : 1;
      if (now.run[k] === 2) s.repeat[k]++;
      if (now.run[k] === 3) s.triple[k]++;
    }
    prev = now;
    if (chara && !seen.outfit.has(e.outfit)) {
      seen.outfit.add(e.outfit);
      s.outfits++;
      const got = (seen.chara.get(chara) ?? 0) + 1;
      seen.chara.set(chara, got);
      if (got === 1) s.umas++;
      if (got === outfitsOf.get(chara) && got >= 2) s.wardrobes++;
    }
    if (dances.has(e.dance) && !seen.dance.has(e.dance)) { seen.dance.add(e.dance); s.dances++; }
    if (songs.has(e.song) && !seen.song.has(e.song)) { seen.song.add(e.song); s.songs++; }
    if (signatureOf(e, day)) s.signatures++;
    const r = table && score(table, e);
    if (r) {
      s.points += r.total;
      s.exact[r.total] = (s.exact[r.total] ?? 0) + 1;
      for (const t of TIERS) if (t.top === r.top && r.share <= t.at) s.tiers[t.name]++;
      const t = table.songs[e.song], d = di.get(e.dance);
      if (t && d !== undefined) {
        const beat = t.tempo[d] >= table.weights.bpm, style = t.style[d] >= table.weights.combo;
        if (beat) s.onBeat++;
        if (style) s.inStyle++;
        if (beat && style) s.perfectPairs++;
      }
    }
    for (const b of out) {
      b.have = Math.min(b.need, b.count(s));
      if (!b.earned && b.need > 0 && b.have >= b.need) b.earned = day;
    }
  }
  return out;
}
