// The local account: a history of this browser's daily rolls,
// kept in localStorage["uma-account"], with stats worked out from it and the current score table.
// Nothing here talks to a server. The page hands in what it already has (the share-link hashing,
// the scorer, the storage helpers), so this file holds no copy of them.
//
// Each day's roll is the permanent record; `scored` is what it got when it was played and is
// never changed. Every score shown is re-worked from the current table, so a rebalance updates
// everyone's history by itself.

const KEY = "uma-account";
const DAY_MS = 864e5;
const EPOCH = Date.UTC(2024, 0, 1) / DAY_MS; // the export code counts days from here
const CODE_PREFIX = "UMA1.";

export const dayNum = day => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / DAY_MS;
export const dayStr = n => new Date(n * DAY_MS).toISOString().slice(0, 10);
// A player's display name: no control characters or text-direction overrides (which can disguise
// a name), spaces collapsed, at most NAME_MAX characters. share.php's clean_name() matches it.
export const NAME_MAX = 24;
export const PRESET_LIMIT = 10;
export const PRESET_KINDS = ["groups", "scenes"];
const PRESET_BYTES = 160000;
export const presetName = value => [...String(value ?? "").normalize("NFC").replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "").trim()]
  .slice(0, 48).join("");
const presetId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const presetSize = data => new TextEncoder().encode(JSON.stringify(data)).length;
// sync.php's clean_preset_edit() refuses an entry outside these, and one refused entry fails the
// whole sync (days too), so such an entry is never queued, and one that is stays on this device.
const PRESET_DATA_MAX = 40000, PRESET_IMAGE_MAX = 120000, PRESET_IMAGE_PREFIX = "data:image/jpeg;base64,";
function presetValueOk(value, depth = 0) { // sync.php's preset_value()
  if (depth > 6) return false;
  if (typeof value === "string") return new TextEncoder().encode(value).length <= 400 && !/\p{Cc}/u.test(value);
  if (typeof value === "number") return Math.abs(value) <= 1e6;
  if (value === null || typeof value === "boolean") return true;
  const entries = Object.entries(value);
  return entries.length <= 100 && entries.every(([key, child]) => (Array.isArray(value) || /^(0|-?[1-9]\d*|[a-z][a-zA-Z0-9]{0,30})$/.test(key))
    && presetValueOk(child, depth + 1));
}
export function presetEditOk(kind, edit) {
  if (edit?.deleted === true) return true;
  if (!edit?.data || typeof edit.data !== "object" || Array.isArray(edit.data)) return false;
  const { image, ...rest } = edit.data;
  if (image !== undefined && (kind !== "scenes" || typeof image !== "string" || image.length > PRESET_IMAGE_MAX
    || !image.startsWith(PRESET_IMAGE_PREFIX))) return false;
  const json = JSON.stringify(rest); // json_encode writes "/" as "\/" and each UTF-16 unit past ASCII as "\uXXXX"
  return json.length + (json.match(/\//g)?.length ?? 0) + 5 * (json.match(/[^\x00-\x7f]/g)?.length ?? 0) <= PRESET_DATA_MAX
    && presetValueOk(JSON.parse(json));
}

function presetState(account, key) {
  return Object.fromEntries(PRESET_KINDS.map(kind => {
    const entries = account[key]?.[kind];
    return [kind, Array.isArray(entries) ? entries.filter(row => presetId.test(row?.id) &&
      (key === "presetEdits" && row.deleted === true || presetName(row.name) && row.data && typeof row.data === "object")) : []];
  }));
}

export function mergePresetSync(sent, current, cloud) {
  if (!cloud.presets) return {};
  const presets = presetState(cloud, "presets"), presetEdits = presetState(current, "presetEdits");
  for (const kind of PRESET_KINDS) {
    const sentChanges = sent.presetEdits?.[kind] ?? [];
    presetEdits[kind] = presetEdits[kind].filter(edit => !sentChanges.includes(edit));
    const unsent = new Map(presetEdits[kind].map(edit => [edit.id, edit]));
    presets[kind] = [...presetEdits[kind].filter(edit => !edit.deleted), ...presets[kind].filter(row => !unsent.has(row.id))]
      .slice(0, PRESET_LIMIT);
  }
  return { presets, presetEdits };
}
export const cleanName = s => [...String(s ?? "").normalize("NFC").replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "").replace(/\s+/g, " ").trim()]
  .slice(0, NAME_MAX).join("").trim();
// Streak rewards: every TOKEN_EVERY days of a streak earns a reroll
// token (held up to TOKEN_MAX), and TOKEN_EVERY days in a row earn a cushion that lets the streak
// survive one missed day. Both are worked out from the days alone, so they cover a whole history.
export const TOKEN_EVERY = 7, TOKEN_MAX = 3, CUSHION_AFTER = 7;
// Rolling on Christmas Day gives a reroll token too, from 2026's on (rewards(); sync.php matches).
export const isGiftDay = d => d.endsWith("-12-25") && d >= "2026-12-25";
// A free reroll token for everyone who rolled on or before this day (a thank-you, 4 Dec 2026): it lands on
// their last roll up to then, so it can be spent from that day on (rewards(); sync.php matches).
export const FREE_REROLL_BY = "2026-12-04";
// Days everyone is forgiven (outages): missing one never breaks a streak or spends a cushion, and
// rolling one still counts. sync.php's FREE_DAYS matches.
export const FREE_DAYS = ["2026-11-13", "2026-11-14"];
const FREE_NUMS = FREE_DAYS.map(dayNum);
// Days missed strictly between day numbers a and b, not counting free days.
const missedBetween = (a, b) => Math.max(0, b - a - 1) - FREE_NUMS.filter(n => n > a && n < b).length;
const validDay = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && dayStr(dayNum(d)) === d;

const newId = () => crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))]
  .map((b, i) => (i === 6 ? b & 15 | 64 : i === 8 ? b & 63 | 128 : b).toString(16).padStart(2, "0"))
  .join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Base64url without padding, in chunks so a long history doesn't overflow fromCharCode's arguments.
function toB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.slice(i, i + 8192));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const fromB64 = s => [...atob(s.replace(/-/g, "+").replace(/_/g, "/"))].map(c => c.charCodeAt(0));

/**
 * deps: { today, stored, store, scoreRoll, shareId, shareCheck, shareScramble }
 *   today()            UTC date, YYYY-MM-DD
 *   stored / store     the page's try/catch localStorage helpers
 *   scoreRoll(t, r)    -> { total, label, version } or null
 *   share*             the share-link helpers, reused for the export code
 *   songNow(name)      a song's current file name, for one renamed since (manifest.json's `renamed`)
 */
export function createAccount(deps) {
  const { today, stored, store, scoreRoll, shareId, shareCheck, shareScramble, songNow = s => s } = deps;
  // Days with renamed songs under their new names (the same object if none needed it).
  function renameDays(days) {
    let out = days;
    for (const [day, e] of Object.entries(days)) {
      const song = typeof e?.song === "string" ? songNow(e.song) : e?.song;
      if (song !== e?.song) (out === days ? out = { ...days } : out)[day] = { ...e, song };
    }
    return out;
  }
  const listeners = new Set();
  let acct = null, stale = false;
  // Another tab (or the installed app's window) saved the account: read theirs on the next load().
  // A tab left open used to save its old copy over days recorded elsewhere (a player lost 9 Dec 2026).
  addEventListener("storage", e => { if (e.key === KEY || e.key === null) stale = true; });

  // Can this browser keep anything? (Private windows and blocked storage can't.)
  const available = (() => {
    try { localStorage.setItem("uma-account-test", "1"); localStorage.removeItem("uma-account-test"); return true; }
    catch { return false; }
  })();

  // name: what the player called themselves ("" if nothing), shown on rolls they share; sync will carry it.
  const fresh = () => ({ v: 1, id: newId(), createdAt: today(), name: "", seenVersion: null, days: {}, sync: null });
  const looksRight = a => a && typeof a === "object" && a.v === 1 && typeof a.id === "string" &&
    validDay(a.createdAt) && a.days && typeof a.days === "object" && !Array.isArray(a.days);

  function save() {
    store(KEY, JSON.stringify(acct));
    for (const fn of listeners) try { fn(acct); } catch (e) { console.error(e); }
  }

  // The account, made (or carried over from today's scored roll) the first time.
  function load() {
    if (acct && !stale) return acct;
    stale = false;
    const raw = stored(KEY);
    if (raw !== null) {
      let parsed;
      try { parsed = JSON.parse(raw); } catch {}
      if (looksRight(parsed)) {
        acct = parsed;
        renameSongs();
        return acct;
      }
      store(KEY + "-corrupt", raw); // so one bug can't wipe a history for good
      console.warn("uma-account was unreadable; kept it in uma-account-corrupt and started again");
      acct = fresh();
      save();
      return acct;
    }
    acct = fresh();
    // Existing players: the one scored roll they have becomes the first day.
    let daily;
    try { daily = JSON.parse(stored("uma-daily")); } catch {}
    if (daily?.score && validDay(daily.day) && Number.isInteger(daily.score.points)) {
      acct.days[daily.day] = entryOf(daily, { points: daily.score.points, version: daily.score.version ?? null }, "local");
      acct.createdAt = daily.day;
      acct.seenVersion = daily.score.version ?? null;
    }
    if (available) save();
    return acct;
  }

  const entryOf = (roll, scored, src) => ({ outfit: roll.outfit, dance: roll.dance, song: songNow(roll.song),
                                           lamp: roll.lamp, note: roll.note, scored, src, ...(roll.rerolls ? { rerolls: roll.rerolls } : {}) });

  // A daily roll was scored: keep it, once, unless it's a reroll of that day (a reroll token spent:
  // its `rerolls` is more than the kept one's). Returns true if this added or replaced a day.
  function record(roll, score) {
    load();
    if (!validDay(roll.day) || acct.days[roll.day] && (roll.rerolls ?? 0) <= (acct.days[roll.day].rerolls ?? 0)) return false;
    acct.days[roll.day] = entryOf(roll, { points: score.points, version: score.version ?? null }, "local");
    if (roll.day < acct.createdAt) acct.createdAt = roll.day;
    acct.seenVersion ??= score.version ?? null;
    save();
    return true;
  }

  // An entry's points by the current table, falling back to what it got when it was played.
  function current(entry, table) {
    const s = table && scoreRoll(table, entry);
    if (!s) return { points: entry.scored.points, label: null, changed: false };
    // "changed" (the history's "was N") only once the scores have been recalculated since that
    // day was played: a newer table version than the one it was scored with.
    const v = entry.scored.version;
    return { points: s.total, label: s.label, changed: s.total !== entry.scored.points && v != null && table.version > v };
  }

  // The streak and its rewards, replaying the history day by day:
  //   streak    rolled days in the current streak (a cushioned miss doesn't add one), 0 if it's broken
  //   best      the longest streak ever, by the same rules
  //   tokens    reroll tokens held: +1 each time a streak reaches a multiple of TOKEN_EVERY (up to
  //             TOKEN_MAX), +1 for rolling on Christmas Day (a present, even past TOKEN_MAX), +1 once
  //             for having rolled by FREE_REROLL_BY (on the last roll up to then), minus
  //             those spent (each day's `rerolls`)
  //   cushion   true if the next single missed day will be forgiven
  //   run       days in a row since the streak began or its cushion was last used (CUSHION_AFTER earns it)
  //   forgiven  the day the cushion last covered, while that streak is still going (else null)
  //   atRisk    yesterday was missed but the cushion covers it, if today is rolled
  function rewards(a, day = today()) {
    const t = dayNum(day), nums = Object.keys(a.days).sort().map(dayNum).filter(n => n <= t);
    let streak = 0, best = 0, run = 0, cushion = false, tokens = 0, forgiven = null, prev = null;
    const freeOn = nums.filter(n => dayStr(n) <= FREE_REROLL_BY).at(-1); // the free reroll's day, if any
    for (const n of nums) {
      const gap = prev === null ? null : missedBetween(prev, n);
      if (gap === 0) { streak++; run++; }
      else if (gap === 1 && cushion) {
        streak++; run = 1; cushion = false;
        forgiven = prev + 1; while (FREE_NUMS.includes(forgiven)) forgiven++;
      }
      else { streak = 1; run = 1; cushion = false; forgiven = null; }
      if (run >= CUSHION_AFTER) cushion = true;
      if (streak % TOKEN_EVERY === 0 && tokens < TOKEN_MAX) tokens++;
      if (isGiftDay(dayStr(n))) tokens++; // Christmas morning's present (index.html unwraps it)
      if (n === freeOn) tokens++; // the free reroll for everyone who'd rolled by FREE_REROLL_BY
      tokens = Math.max(0, tokens - (a.days[dayStr(n)].rerolls ?? 0));
      best = Math.max(best, streak);
      prev = n;
    }
    // Alive until 00:00 UTC after the last roll, or a day longer with the cushion (free days don't count).
    const miss = prev === null ? null : missedBetween(prev, t);
    const alive = prev !== null && (miss === 0 || miss === 1 && cushion);
    return { streak: alive ? streak : 0, best, tokens, cushion: alive && cushion, run: alive ? run : 0,
             forgiven: alive && forgiven !== null ? dayStr(forgiven) : null, atRisk: alive && miss === 1,
             nextToken: alive ? TOKEN_EVERY - streak % TOKEN_EVERY : TOKEN_EVERY };
  }

  function stats(a, table, day = today()) {
    const keys = Object.keys(a.days).sort(), { streak, best } = rewards(a, day), t = dayNum(day);
    let total = 0, top = null;
    for (const k of keys) {
      const p = current(a.days[k], table).points;
      total += p;
      if (!top || p > top.points) top = { points: p, day: k };
    }
    return { played: keys.length, streak, best, total, avg: keys.length ? Math.round(total / keys.length) : 0, top,
             ageDays: Math.max(0, t - dayNum(a.createdAt)), since: a.createdAt };
  }

  // { from, to } if the table is newer than the one the player last saw stats with, else null.
  // Marks it seen either way, so the note shows once.
  function rebalance(a, table) {
    if (!table?.version) return null;
    if (a.seenVersion == null) { a.seenVersion = table.version; save(); return null; }
    if (table.version <= a.seenVersion) return null;
    let from = 0, to = 0;
    for (const e of Object.values(a.days)) { from += e.scored.points; to += current(e, table).points; }
    a.seenVersion = table.version;
    save();
    return from === to ? null : { from, to };
  }

  // Pure: adds the days missing here, keeps every day already here as it is (unless the incoming
  // one is a reroll of it: more `rerolls`).
  function mergeDays(a, incoming, src) {
    const out = { ...a, days: { ...a.days } };
    const added = [], kept = [];
    for (const [day, e] of Object.entries(renameDays(incoming.days ?? incoming))) {
      if (out.days[day] && (e.rerolls ?? 0) <= (out.days[day].rerolls ?? 0)) { kept.push(day); continue; }
      out.days[day] = { ...e, scored: { ...e.scored }, src };
      added.push(day);
    }
    const earliest = [a.createdAt, incoming.createdAt, ...added].filter(validDay).sort()[0];
    if (earliest) out.createdAt = earliest;
    if (!Object.keys(a.days).length && incoming.id) out.id = incoming.id; // the same history moving device
    if (!a.name && incoming.name) out.name = incoming.name; // a name set here wins
    return { acct: out, added, kept };
  }

  function replace(next) { acct = { ...next, days: renameDays(next.days) }; save(); }
  function replaceFromImport(incoming) {
    const result = mergeDays(fresh(), incoming, "import");
    replace(result.acct);
    return result;
  }
  const listPresets = kind => presetState(load(), "presets")[kind].slice(0, PRESET_LIMIT);
  function editPreset(kind, { id, name, data, deleted = false }) {
    if (!PRESET_KINDS.includes(kind) || !presetId.test(id)) return false;
    const a = load(), presets = presetState(a, "presets"), presetEdits = presetState(a, "presetEdits");
    const rows = presets[kind], index = rows.findIndex(row => row.id === id);
    name = presetName(name);
    if (deleted ? index < 0 : (!name || !data || presetSize(data) > PRESET_BYTES || index < 0 && rows.length >= PRESET_LIMIT)) return false;
    const edit = deleted ? { id, deleted: true } : { id, name, data };
    if (!presetEditOk(kind, edit)) return false;
    if (deleted) rows.splice(index, 1);
    else if (index < 0) rows.push(edit);
    else rows[index] = edit;
    presetEdits[kind] = presetEdits[kind].filter(row => row.id !== id);
    // A locally created row may already be in a request, so even its removal needs an edit.
    presetEdits[kind].push(edit);
    replace({ ...a, presets, presetEdits });
    return true;
  }
  // Renamed songs in the stored history under their new names (once the page knows them).
  function renameSongs() {
    if (!acct) return load();
    const days = renameDays(acct.days);
    if (days !== acct.days) { acct.days = days; if (available) save(); }
    return acct;
  }
  function setName(name) { load().name = cleanName(name); save(); return acct.name; }
  function clear() { acct = fresh(); save(); } // a fresh (empty) account, so today's roll isn't migrated back

  // --- Export ---
  const exportObject = a => { const { sync, seenVersion, presets, presetEdits, ...rest } = a; return rest; };
  const exportFile = a => ({ name: `umadle-history-${today()}.json`, text: JSON.stringify(exportObject(a), null, 1) });

  // "?<hex>" names are hashes of content this site couldn't find on import; they go back out as they came.
  const hashOf = (name, bits) => name.startsWith("?") ? parseInt(name.slice(1), 16) : shareId(name, bits);

  function exportCode(a) {
    const bytes = [];
    const u16 = n => bytes.push(n >>> 8 & 255, n & 255);
    bytes.push(...a.id.replace(/-/g, "").match(/../g).map(h => parseInt(h, 16)));
    const created = dayNum(a.createdAt);
    u16(created - EPOCH);
    let version;
    for (const day of Object.keys(a.days).sort()) {
      const e = a.days[day], o = hashOf(e.outfit, 24), d = hashOf(e.dance, 16), s = hashOf(e.song, 24);
      const v = e.scored.version ?? 0, flag = v !== version, rerolls = e.rerolls ?? 0;
      u16(dayNum(day) - created);
      bytes.push(o >>> 16, o >>> 8 & 255, o & 255, d >>> 8, d & 255, s >>> 16, s >>> 8 & 255, s & 255,
                 (e.lamp & 7) | (e.note & 7) << 3 | (rerolls ? 64 : 0) | (flag ? 128 : 0)); // bit 7: a version byte follows; bit 6: a rerolls byte
      u16(e.scored.points);
      if (flag) bytes.push(version = v);
      if (rerolls) bytes.push(rerolls); // reroll tokens spent that day (codes from before these never set bit 6)
    }
    const check = shareCheck(bytes);
    return CODE_PREFIX + toB64([...shareScramble(check, bytes), ...check]);
  }

  // --- Import --- -> { id, createdAt, days } or throws an Error with a short, readable message.
  // `resolve({ outfit, dance, song })` turns the code's hashes back into names (see resolveHashes).
  function parseImport(text, resolve) {
    text = String(text).trim();
    if (!text) throw new Error("Paste a code or choose a file first.");
    const result = text.startsWith("{") ? parseFile(text) : text.startsWith("UMA") ? parseCode(text, resolve) : null;
    if (!result) throw new Error("That isn't an Umadle history code or file.");
    const t = dayNum(today());
    for (const [day, e] of Object.entries(result.days)) {
      if (!validDay(day) || dayNum(day) < EPOCH || dayNum(day) > t) throw new Error(`It has a day that can't be right (${day}).`);
      const p = e.scored?.points;
      if (!Number.isInteger(p) || p < 0 || p > 1000) throw new Error(`The score for ${day} isn't between 0 and 1000.`);
      if (![e.outfit, e.dance, e.song].every(x => typeof x === "string" && x)) throw new Error(`The roll for ${day} is incomplete.`);
      if (!Number.isInteger(e.lamp) || !Number.isInteger(e.note) || e.lamp < 0 || e.lamp > 5 || e.note < 0 || e.note > 5)
        throw new Error(`The colours for ${day} aren't valid.`);
      if (e.rerolls !== undefined && !(Number.isInteger(e.rerolls) && e.rerolls >= 0 && e.rerolls <= TOKEN_MAX))
        throw new Error(`The rerolls for ${day} aren't valid.`);
    }
    return result;
  }

  function parseFile(text) {
    let a;
    try { a = JSON.parse(text); } catch { throw new Error("That file isn't valid JSON."); }
    if (a?.v !== 1) throw new Error(a?.v ? "That history is from a newer version of Umadle." : "That file isn't an Umadle history.");
    if (!looksRight(a) || !UUID.test(a.id)) throw new Error("That file isn't an Umadle history.");
    const days = {};
    for (const [day, e] of Object.entries(a.days)) {
      if (!e || typeof e !== "object") throw new Error(`The entry for ${day} is broken.`);
      days[day] = { outfit: e.outfit, dance: e.dance, song: e.song, lamp: e.lamp, note: e.note,
                    scored: { points: e.scored?.points, version: e.scored?.version ?? null }, ...(e.rerolls ? { rerolls: e.rerolls } : {}) };
    }
    return { id: a.id, createdAt: a.createdAt, name: cleanName(a.name), days };
  }

  function parseCode(text, resolve) {
    if (!text.startsWith(CODE_PREFIX)) throw new Error("That code is from a newer version of Umadle.");
    const body = text.slice(CODE_PREFIX.length).replace(/\s+/g, "");
    if (!/^[\w-]+$/.test(body)) throw new Error("That code has been cut short or changed.");
    let raw;
    try { raw = fromB64(body); } catch { throw new Error("That code has been cut short or changed."); }
    if (raw.length < 21) throw new Error("That code has been cut short or changed.");
    const check = raw.slice(-3), b = shareScramble(check, raw.slice(0, -3));
    if (shareCheck(b).some((x, i) => x !== check[i])) throw new Error("That code has been cut short or changed.");
    const hex = b.slice(0, 16).map(x => x.toString(16).padStart(2, "0")).join("");
    const id = hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
    const u16 = i => b[i] << 8 | b[i + 1];
    const created = EPOCH + u16(16), days = {};
    let i = 18, version = null;
    while (i < b.length) {
      if (i + 13 > b.length) throw new Error("That code has been cut short or changed.");
      const day = dayStr(created + u16(i)), r = b.slice(i + 2, i + 11), points = u16(i + 11);
      i += 13;
      if (r[8] & 128) { if (i >= b.length) throw new Error("That code has been cut short or changed."); version = b[i++] || null; }
      let rerolls = 0;
      if (r[8] & 64) { if (i >= b.length) throw new Error("That code has been cut short or changed."); rerolls = b[i++]; }
      const names = resolve({ outfit: r[0] << 16 | r[1] << 8 | r[2], dance: r[3] << 8 | r[4], song: r[5] << 16 | r[6] << 8 | r[7] });
      days[day] = { ...names, lamp: r[8] & 7, note: r[8] >> 3 & 7, scored: { points, version }, ...(rerolls ? { rerolls } : {}) };
    }
    return { id, createdAt: dayStr(created), days };
  }

  return {
    listPresets, editPreset, newPresetId: newId,
    available, load, record, setName, current, stats, rewards, rebalance, mergeDays, replace, replaceFromImport, clear, renameSongs,
    exportFile, exportCode, parseImport,
    onChange: fn => (listeners.add(fn), () => listeners.delete(fn)),
  };
}

// Names for an export code's hashes, from the given lists (the site's, plus the score table's,
// which can hold retired content). Anything not found stays as "?<hex>" and shows as Unknown.
export function resolveHashes(shareId, lists) {
  const find = (names, bits, id) => names.find(n => shareId(n, bits) === id) ?? "?" + id.toString(16);
  return h => ({ outfit: find(lists.outfits, 24, h.outfit), dance: find(lists.dances, 16, h.dance), song: find(lists.songs, 24, h.song) });
}
