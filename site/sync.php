<?php
// Discord sign-in and history sync for the account panel (the browser side
// is sync.js). Sign-in is Discord's OAuth2 code flow with the "identify" scope only: the browser
// is sent to Discord, comes back here with a code, and the code is swapped (with the client
// secret) for a token that's used once to read the player's Discord user ID, then revoked.
// From then on a session cookie stands in for it.
//
// Kept outside the web root, in ~/accounts (deploys replace ~/public, so this survives them):
//   discord.json         { client_id, client_secret }, put there by hand. No file: sync is off.
//   users/<key>.json     one per Discord account (key = HMAC of its Discord ID): { id, createdAt, name, days, updatedAt }
//   sessions/<hash>.json one per signed-in browser (the cookie's sha256): { user, created, display }
//   salt
// "display" is the Discord name shown in the panel, kept only as long as that browser's session.
//
//   GET  sync.php?a=me                -> { configured, signedIn, user }
//   GET  sync.php?a=login&back=/path  -> off to Discord, which comes back to sync.php?code=…&state=…
//   POST sync.php?a=sync    { id, createdAt, name, nameSet, days, presetEdits? } -> { account, presetLimit }
//   POST sync.php?a=signout                                          -> { signedIn: false }
//   POST sync.php?a=delete  (removes the synced copy, every session for it, its friendships, board entry and badge report)
//
// The daily board: today's rarest roll, from everyone who's rolled.
// Signed-in players' rolls go on it as they sync; anyone else's browser sends its roll once scored.
//   daily.db             Daily board entries, issued rolls and quotas, kept BOARD_KEEP_DAYS
//                        (cleanup.php deletes older days: run it daily from the host's cron, see there)
//                        key "u:<user>" (signed in: the name is read from their history) or "a:<hash of history id>"
//                        (anonymous: its name is kept here, and v is a salted hash of the address, to cap them)
//   GET  sync.php?a=top                                        -> { day, count, top: { roll, points, label, name } | null }
//   GET  sync.php?a=top100                                     -> { day, count, top: [{ roll, points, label, name }, …] }
//   GET  sync.php?a=bottom100                                  -> { day, count, top: [{ roll, points, label, name }, …] } (lowest first)
//
// Daily rolls are picked here, not in the browser, so the board can trust them (signed in or not):
// Legacy board/<day>.json and rolls/<day>.json are imported on first access to each day's data.
//   POST sync.php?a=roll  { rerolls, id }  -> { roll: { day, outfit, dance, song, lamp, note, rerolls } }
// A day only goes on the board if it's a roll this handed out for it (the page rolls for itself
// when this can't be reached, and that roll is played and kept, but stays off the board).
//   POST sync.php?a=submit  { id, name, roll: { day, … } }      -> { ok }, or 409 if it wasn't handed out
//
// Badge rarity: each browser sends the badges its history has earned (badges.js
// works them out; nothing here does), and once a UTC day the share of players who have each one is
// worked out from everyone with at least BADGE_MIN_ROLLS rolls.
//   badges/<key>.json    { played, badges: [id], at } for "u-<user>" (signed in) or "a-<hash of history id>",
//                        deleted once not sent for BADGE_KEEP_DAYS (cleanup.php)
//   badge-stats.json     { day, players, pct: { <id>: share 0-1 } }, rebuilt by the first ask of each UTC day
//   POST sync.php?a=badges  { id, played, badges: [id] }           -> { ok }, or 409 without a roll from here today
//   GET  sync.php?a=badge-stats                                    -> { day, players, pct }
//
// JSON files under ~/accounts are changed through update_json / delete_json (each holding the file's
// lock) and written whole to a temporary file that's renamed over the old one.
//
// Friends (signed in only): each history gets a friend code, and entering someone's code makes the
// two of you friends both ways. Friends see each other's name, today's roll and streaks.
//   codes/<CODE>         the user key that code belongs to (users/<key>.json has { code, friends: [keys] })
//   POST sync.php?a=friends                       -> { code, me, friends: [{ id, name, streak, best, played, last, today, recent }] }
//   POST sync.php?a=friend-add     { code }        -> the same
//   POST sync.php?a=friend-remove  { id }          -> the same
//   POST sync.php?a=friend-code    (a new code; the old one stops working) -> the same
// Reactions: one emoji (REACTIONS) from each friend on each other's roll today. A friend's row
// carries the counts and your own pick; yours carries who reacted with what (they're your friends).
// Only reactions from people who are still friends count.
//   reactions/<day>.json { <user key of the roll>: { <user key of who reacted>: emoji } }, kept BOARD_KEEP_DAYS
//   POST sync.php?a=react  { id, emoji }  (emoji null or "" takes yours back) -> the same as friends
//
// Best roll vote: yesterday's top VOTE_CANDIDATES board rolls, voted on all of today. Anyone can
// vote, VOTE_LIMIT votes a day (one per roll), counted both per account (signed in) and per address,
// so neither a household nor one account can stuff it. The days' winners make the hall of fame.
//   votes/<day>.json     { candidates: [{ roll, points, label, name }], votes: { <voter>: [index] } }, kept BOARD_KEEP_DAYS
//   GET  sync.php?a=vote-board                -> { day, from, candidates: [{ …, votes }], mine: [index], left, fame: [{ day, … }] }
//   POST sync.php?a=vote  { pick: index }     -> the same
ini_set('display_errors', '0'); // a stray notice would break the JSON
require __DIR__ . '/share.php'; // clean_name(), score_roll()
require __DIR__ . '/cleanup.php'; // prune_expired(), BOARD_KEEP_DAYS

const COOKIE = 'uma_session';
const STATE_COOKIE = 'uma_oauth';
const SESSION_DAYS = 400; // the most a browser will keep a cookie
const MAX_BODY = 2 << 20;
const MAX_DAYS = 20000;
const DISCORD = 'https://discord.com';
const ANON_PER_ADDRESS = 3; // anonymous board entries a day from one address (a household, not a script)
const ANON_ROLLS_PER_ADDRESS = 10; // anonymous histories one address gets server rolls for in a day
const MAX_FRIENDS = 100;
const REACTIONS = ['🔥', '👑', '😂', '😭', '💀', '❤️']; // as panel.js
const BADGE_MIN_ROLLS = 7; // a player counts toward badge rarity from this many daily rolls
const MAX_BADGES = 400;    // more ids than the site has badges, in case it grows
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const TOKEN_EVERY = 7, TOKEN_MAX = 3, CUSHION_AFTER = 7; // streak rewards, as account.js
const FREE_DAYS = ['2026-11-13', '2026-11-14']; // forgiven for everyone (outages), as account.js
// Days missed strictly between day numbers $a and $b, not counting FREE_DAYS.
function missed_between(int $a, int $b): int {
  $free = 0;
  foreach (FREE_DAYS as $d) { $n = intdiv(strtotime("$d UTC"), 86400); if ($n > $a && $n < $b) $free++; }
  return max(0, $b - $a - 1) - $free;
}
const UUID = '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/';

header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');

function out(int $code, array $body) {
  header('Content-Type: application/json');
  http_response_code($code);
  echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}
function go(string $to) {
  header('Location: ' . $to, true, 302);
  exit;
}

$dir = dirname(__DIR__) . '/accounts';
foreach (['users', 'sessions', 'board', 'codes', 'rolls', 'badges', 'reactions', 'votes', 'locks'] as $d) if (!is_dir("$dir/$d")) mkdir("$dir/$d", 0700, true);
if (!is_file("$dir/salt")) {
  $sf = @fopen("$dir/salt", 'x');
  if ($sf) { fwrite($sf, bin2hex(random_bytes(32))); fclose($sf); }
}
$salt = trim((string)file_get_contents("$dir/salt"));
$discord = json_decode(@file_get_contents("$dir/discord.json") ?: 'null', true);
$configured = is_array($discord) && is_string($discord['client_id'] ?? null) && $discord['client_id'] !== ''
  && is_string($discord['client_secret'] ?? null) && $discord['client_secret'] !== '';
// Discord has to be told exactly this address (no query string) as the app's redirect.
$host = $_SERVER['HTTP_HOST'] ?? 'umadle.me';
$safeHost = preg_match('/^[a-z0-9.-]+(?::\d+)?$/i', $host) ? $host : 'umadle.me';
$redirectUri = 'https://' . $safeHost . '/sync.php';

$action = $_GET['a'] ?? '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

// --- Sessions ---
function session_file(string $token): string {
  global $dir;
  return "$dir/sessions/" . hash('sha256', $token) . '.json';
}
function set_cookie(string $name, string $value, int $expires): void {
  setcookie($name, $value, ['expires' => $expires, 'path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax']);
}
function cookie_token(): string {
  $t = $_COOKIE[COOKIE] ?? '';
  return is_string($t) && preg_match('/^[0-9a-f]{64}$/', $t) ? $t : '';
}
// This browser's session ({ user, created, display }), or null.
function current_session(): ?array {
  $token = cookie_token();
  if ($token === '') return null;
  $s = json_decode(@file_get_contents(session_file($token)) ?: 'null', true);
  if (!is_array($s) || !is_string($s['user'] ?? null) || ($s['created'] ?? 0) < time() - SESSION_DAYS * 86400) return null;
  return $s;
}
function drop_session(): void {
  if ($token = cookie_token()) @unlink(session_file($token));
}
function end_session(): void { drop_session(); set_cookie(COOKIE, '', 1); }
// Now and then, clear out sessions past their age.
function prune_sessions(): void {
  global $dir;
  if (random_int(0, 99)) return;
  foreach (glob("$dir/sessions/*.json") ?: [] as $f)
    if (filemtime($f) < time() - SESSION_DAYS * 86400) @unlink($f);
}

// --- Discord ---
// [status, decoded JSON body or null]
function http(string $method, string $url, array $headers = [], ?string $body = null): array {
  if (function_exists('curl_init')) {
    $c = curl_init($url);
    curl_setopt_array($c, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10, CURLOPT_CUSTOMREQUEST => $method,
                           CURLOPT_HTTPHEADER => $headers] + ($body === null ? [] : [CURLOPT_POSTFIELDS => $body]));
    $res = curl_exec($c);
    return [$res === false ? 0 : curl_getinfo($c, CURLINFO_RESPONSE_CODE), $res === false ? null : json_decode($res, true)];
  }
  $res = @file_get_contents($url, false, stream_context_create(['http' => ['method' => $method, 'timeout' => 10,
    'header' => implode("\r\n", $headers), 'content' => $body ?? '', 'ignore_errors' => true]]));
  $head = function_exists('http_get_last_response_headers') ? (http_get_last_response_headers() ?? []) : ($http_response_header ?? []);
  $status = preg_match('/\s(\d{3})\s/', $head[0] ?? '', $m) ? (int)$m[1] : 0;
  return [$status, $res === false ? null : json_decode($res, true)];
}
function form_headers(): array {
  return ['Content-Type: application/x-www-form-urlencoded', 'Accept: application/json', 'User-Agent: Umadle (https://umadle.me)'];
}

// Where to send the browser back to: a path on this site, or the front page.
function clean_back($back): string {
  return is_string($back) && preg_match('#^/(?![/\\\\])[^\s]*$#', $back) && strlen($back) < 500 ? $back : '/';
}
function back_with(string $back, string $result): string {
  $back = preg_replace('/([?&])signin=[^&#]*&?/', '$1', $back);
  $back = rtrim($back, '?&');
  return $back . (str_contains($back, '?') ? '&' : '?') . 'signin=' . $result;
}

// --- Stored histories ---
function user_file(string $user): string {
  global $dir;
  return "$dir/users/$user.json";
}
function valid_day($d): bool {
  return is_string($d) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) && gmdate('Y-m-d', strtotime("$d UTC")) === $d;
}
// One day's entry, cleaned to exactly the fields account.js keeps, or null if it isn't one.
function clean_entry($day, $e): ?array {
  if (!valid_day($day) || $day < '2024-01-01' || $day > gmdate('Y-m-d', time() + 86400) || !is_array($e)) return null;
  foreach (['outfit', 'dance', 'song'] as $k) if (!is_string($e[$k] ?? null) || $e[$k] === '' || strlen($e[$k]) > 300) return null;
  foreach (['lamp', 'note'] as $k) if (!is_int($e[$k] ?? null) || $e[$k] < 0 || $e[$k] > 5) return null;
  $points = $e['scored']['points'] ?? null;
  $version = $e['scored']['version'] ?? null;
  if (!is_int($points) || $points < 0 || $points > 1000 || !($version === null || is_int($version) && $version >= 0)) return null;
  $rerolls = $e['rerolls'] ?? 0; // reroll tokens spent on the day (account.js's streak rewards)
  if (!is_int($rerolls) || $rerolls < 0 || $rerolls > TOKEN_MAX) return null;
  return ['outfit' => $e['outfit'], 'dance' => $e['dance'], 'song' => song_now($e['song']), 'lamp' => $e['lamp'], 'note' => $e['note'],
          'scored' => ['points' => $points, 'version' => $version]] + ($rerolls ? ['rerolls' => $rerolls] : []);
}
function public_account(array $a): array {
  $days = array_map(fn($e) => is_array($e) && isset($e['song']) ? ['song' => song_now($e['song'])] + $e : $e, $a['days']);
  return ['id' => $a['id'], 'createdAt' => $a['createdAt'], 'name' => $a['name'], 'days' => (object)$days, 'updatedAt' => $a['updatedAt'],
          'presets' => ($a['presets'] ?? []) + ['groups' => [], 'scenes' => []]];
}

const PRESET_LIMIT = 10;
function preset_value($value, int $depth = 0): bool {
  if ($depth > 6) return false;
  if (is_string($value)) return strlen($value) <= 400 && preg_match('/^[^\p{Cc}]*$/uD', $value);
  if (is_int($value) || is_float($value)) return is_finite((float)$value) && abs($value) <= 1000000;
  if (!is_array($value)) return $value === null || is_bool($value);
  if (count($value) > 100) return false;
  foreach ($value as $key => $child) {
    if ((!is_int($key) && !preg_match('/^[a-z][a-zA-Z0-9]{0,30}$/D', $key)) || !preset_value($child, $depth + 1)) return false;
  }
  return true;
}
function clean_preset_edit($row, string $kind): ?array {
  if (!is_array($row) || !is_string($row['id'] ?? null) ||
      !preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/D', $row['id'])) return null;
  $id = $row['id'];
  if (($row['deleted'] ?? null) === true) return ['id' => $id, 'deleted' => true];
  $name = $row['name'] ?? null;
  if (!is_string($name) || strlen($name) > 192) return null;
  $name = trim((string)preg_replace('/[\p{Cc}\x{202A}-\x{202E}\x{2066}-\x{2069}]/u', '', $name));
  if ($name === '' || !preg_match('/^.{1,48}$/usD', $name)) return null;
  $data = $row['data'] ?? null;
  if (!is_array($data)) return null;
  $image = null;
  if (array_key_exists('image', $data)) {
    $src = $data['image'];
    unset($data['image']);
    $prefix = 'data:image/jpeg;base64,';
    if ($kind !== 'scenes' || !is_string($src) || strlen($src) > 120000 || !str_starts_with($src, $prefix)) return null;
    $bytes = base64_decode(substr($src, strlen($prefix)), true);
    $info = $bytes === false ? false : @getimagesizefromstring($bytes);
    if (!$info || $info[2] !== IMAGETYPE_JPEG || max($info[0], $info[1]) > 1600) return null;
    $image = $prefix . base64_encode($bytes);
  }
  $group = $kind === 'groups' ? $data : ($data['group'] ?? null);
  if (!is_array($group) || ($group['v'] ?? null) !== 1 || !is_array($group['slots'] ?? null) ||
      array_values($group['slots']) !== $group['slots'] || count($group['slots']) < 1 || count($group['slots']) > 100 ||
      ($kind === 'scenes' && ($data['v'] ?? null) !== 1) ||
      !preset_value($data) || strlen((string)json_encode($data)) > 40000) return null;
  foreach ($group['slots'] as $slot) {
    if (!is_array($slot) || !is_string($slot['outfit'] ?? null) || trim($slot['outfit']) === '' ||
        isset($slot['tall']) && !is_bool($slot['tall'])) return null;
  }
  if ($image !== null) $data['image'] = $image;
  return ['id' => $id, 'name' => $name, 'data' => $data];
}

// --- Locked JSON files ---
// Every change to a file under ~/accounts (an update, or deleting it) holds that file's lock: one of
// 256 lock files in accounts/locks, picked by the file's path. They're never deleted or replaced, so
// a lock can't vanish from under someone waiting on it, and a deleted history leaves nothing named
// after it. A change is written to a temporary file beside the saved one, checked, then renamed over
// it, so a failed write leaves the saved copy as it was, and a reader (which needn't lock) sees the
// old copy or the new, never half of one.
class StoreError extends RuntimeException {} // its message is what the player is told
const STORE_FAILED = "Couldn't save that just now. Try again in a moment.";
const STORE_CORRUPT = "Your saved data on the server couldn't be read, so it was left as it is. Get in touch if this keeps happening.";
set_exception_handler(function (Throwable $e) {
  error_log('sync.php: ' . $e->getMessage() . ' at ' . $e->getFile() . ':' . $e->getLine());
  out(500, ['error' => $e instanceof StoreError ? $e->getMessage() : 'Something went wrong.']);
});
// Runs $fn holding $file's lock (re-entrant: a nested call for a file sharing the lock just runs).
function with_lock(string $file, callable $fn) {
  global $dir;
  static $held = [];
  $n = substr(hash('sha256', $file), 0, 2);
  if (isset($held[$n])) return $fn();
  $lock = @fopen("$dir/locks/$n.lock", 'c');
  if (!$lock || !flock($lock, LOCK_EX)) { error_log("sync.php: can't lock $file"); throw new StoreError(STORE_FAILED); }
  $held[$n] = true;
  try { return $fn(); }
  finally { unset($held[$n]); flock($lock, LOCK_UN); fclose($lock); }
}
// A file's JSON, or null if it's missing (or empty). Throws if it's there but can't be read, so a
// damaged file is never mistaken for an empty one and written over.
function load_json(string $file): ?array {
  $text = @file_get_contents($file);
  if ($text === false) {
    if (!is_file($file)) return null;
    error_log("sync.php: can't read $file");
    throw new StoreError(STORE_FAILED);
  }
  if (trim($text) === '') return null;
  $data = json_decode($text, true);
  if (!is_array($data)) { error_log("sync.php: $file isn't JSON"); throw new StoreError(STORE_CORRUPT); }
  return $data;
}
// A file's JSON for reading only: null if it's missing or unreadable.
function read_json(string $file) {
  try { return load_json($file); } catch (StoreError $e) { return null; }
}
// Replaces $file with $text: written in full to a temporary file in the same folder, then renamed
// over it (atomic). Throws, leaving $file as it was, if any step fails.
function write_atomic(string $file, string $text): void {
  $tmp = dirname($file) . '/.' . basename($file) . '.' . bin2hex(random_bytes(6)) . '.tmp';
  $f = @fopen($tmp, 'x');
  $ok = $f && fwrite($f, $text) === strlen($text) && fflush($f) && (!function_exists('fsync') || fsync($f));
  if ($f) fclose($f);
  clearstatcache(true, $tmp);
  if (!$ok || @filesize($tmp) !== strlen($text) || !@rename($tmp, $file)) {
    @unlink($tmp);
    error_log("sync.php: can't write $file");
    throw new StoreError(STORE_FAILED);
  }
}
function write_json(string $file, $data): void {
  $text = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  if ($text === false) { error_log("sync.php: can't encode $file: " . json_last_error_msg()); throw new StoreError(STORE_FAILED); }
  write_atomic($file, $text);
}
// Runs $fn on a file's JSON holding its lock and saves what it returns (null: leave it as it is).
// With $create false, a missing file is left missing ($fn sees null either way). A file that's
// there but damaged throws before $fn runs.
function update_json(string $file, callable $fn, bool $create = true): void {
  with_lock($file, function () use ($file, $fn, $create) {
    if (!$create && !is_file($file)) { $fn(null); return; }
    $next = $fn(load_json($file));
    if ($next !== null) write_json($file, $next);
  });
}
// Deletes a file holding its lock.
function delete_json(string $file): void {
  with_lock($file, function () use ($file) {
    if (is_file($file) && !@unlink($file)) { error_log("sync.php: can't delete $file"); throw new StoreError(STORE_FAILED); }
  });
}

// Import each day and data kind once, in the same transaction as its migration flag.
function daily_access(string $day, string $kind): PDO {
  global $dir;
  $db = daily_db($dir);
  $flag = $kind === 'board' ? 'board_imported' : 'rolls_imported';
  $imported = fn() => (bool)daily_query($db, "SELECT $flag FROM daily_days WHERE day = ?", [$day])->fetchColumn();
  if (!$imported()) {
    daily_write($db, function () use ($db, $dir, $day, $kind, $flag, $imported) {
      if ($imported()) return;
      daily_query($db, 'INSERT OR IGNORE INTO daily_days(day) VALUES (?)', [$day]);
      // Legacy writers publish complete files via atomic rename, so reads need no file lock.
      $legacy = load_json("$dir/$kind/$day.json");
      if ($kind === 'board') {
        $insert = $db->prepare('INSERT INTO daily_board(day, player, entry, address) VALUES (?, ?, ?, ?)');
        foreach ($legacy ?? [] as $key => $entry)
          $insert->execute([$day, $key, json_encode($entry, JSON_THROW_ON_ERROR), $entry['v'] ?? null]);
      } else {
        $insert = $db->prepare('INSERT INTO daily_rolls VALUES (?, ?, ?, ?)');
        $quota = $db->prepare('INSERT OR IGNORE INTO daily_roll_quota VALUES (?, ?, ?)');
        foreach ($legacy ?? [] as $key => $rolls) {
          if (str_starts_with($key, 'v:')) {
            foreach ($rolls as $player) $quota->execute([$day, substr($key, 2), $player]);
          } else {
            foreach ($rolls as $n => $roll) $insert->execute([$day, $key, $n, json_encode($roll, JSON_THROW_ON_ERROR)]);
          }
        }
      }
      daily_query($db, "UPDATE daily_days SET $flag = 1 WHERE day = ?", [$day]);
    });
  }
  return $db;
}

function saved_roll(PDO $db, string $day, string $player, int $n): ?array {
  $row = daily_query($db, 'SELECT roll FROM daily_rolls WHERE day = ? AND player = ? AND reroll = ?',
    [$day, $player, $n])->fetchColumn();
  return $row === false ? null : json_decode($row, true, flags: JSON_THROW_ON_ERROR);
}

// --- The daily board ---
function board_entries(string $day): array {
  try { $db = daily_access($day, 'board'); }
  catch (StoreError $e) { return []; } // Legacy read behavior for a damaged file.
  $entries = [];
  // Preserve the original insertion order for ties in both score and timestamp.
  foreach (daily_query($db, 'SELECT player, entry FROM daily_board WHERE day = ? ORDER BY rowid', [$day]) as $row)
    $entries[$row['player']] = json_decode($row['entry'], true, flags: JSON_THROW_ON_ERROR);
  return $entries;
}
// A roll sent in, trimmed to its fields and scored by the current table, or null if the table doesn't know it.
function board_roll($r): ?array {
  if (!is_array($r)) return null;
  foreach (['outfit', 'dance', 'song'] as $k) if (!is_string($r[$k] ?? null) || $r[$k] === '' || strlen($r[$k]) > 300) return null;
  foreach (['lamp', 'note'] as $k) if (!is_int($r[$k] ?? null) || $r[$k] < 0 || $r[$k] > 5) return null;
  $roll = ['outfit' => $r['outfit'], 'dance' => $r['dance'], 'song' => song_now($r['song']), 'lamp' => $r['lamp'], 'note' => $r['note']];
  $rerolls = $r['rerolls'] ?? 0;
  if (!is_int($rerolls) || $rerolls < 0 || $rerolls > TOKEN_MAX) return null;
  $score = score_roll($roll);
  return $score ? $roll + ['points' => $score['total'], 'rerolls' => $rerolls] : null;
}
const ROLL_KEYS = ['outfit', 'dance', 'song', 'lamp', 'note'];
function same_roll(array $a, array $b): bool {
  foreach (ROLL_KEYS as $k) {
    $x = $a[$k] ?? null; $y = $b[$k] ?? null;
    if ($k === 'song') { $x = song_now($x); $y = song_now($y); } // either may predate a rename
    if ($x !== $y) return false;
  }
  return true;
}
// The board key for an anonymous history (its random ID, hashed, so the board doesn't hold it).
function anon_key(string $id): string {
  global $salt;
  return 'a:' . substr(hash_hmac('sha256', "history:$id", $salt), 0, 20);
}
// The visitor's address, as a salted hash (client-ip.php, via share.php).
function visitor(): string {
  global $salt;
  return substr(hash_hmac('sha256', 'address:' . client_ip(), $salt), 0, 16);
}
// Puts a roll on today's board. The first roll a player sends for the day stands, unless it's a
// reroll of it (a token spent: more `rerolls`); sending the same roll again only updates an anonymous
// player's name. $drop: anonymous keys this player had before signing in.
// Returns false if the address has already sent its share of anonymous rolls today.
function board_add(string $key, array $roll, ?string $name = null, array $drop = []): bool {
  global $dir;
  $day = gmdate('Y-m-d');
  try {
    $db = daily_access($day, 'board');
    $ok = daily_write($db, function () use ($db, $day, $key, $roll, $name, $drop) {
      foreach ($drop as $k) daily_query($db, 'DELETE FROM daily_board WHERE day = ? AND player = ?', [$day, $k]);
      $row = daily_query($db, 'SELECT entry FROM daily_board WHERE day = ? AND player = ?', [$day, $key])->fetchColumn();
      if ($row !== false) {
        $entry = json_decode($row, true, flags: JSON_THROW_ON_ERROR);
        $same = same_roll($entry, $roll);
        if (!$same && $roll['rerolls'] > ($entry['rerolls'] ?? 0)) {
          $entry = $roll + array_intersect_key($entry, ['name' => 1, 'v' => 1]) + ['at' => time()];
        } elseif (!$same || $name === null || ($entry['name'] ?? '') === $name) {
          return true;
        }
      } else {
        $entry = $roll + ['at' => time()];
        if ($name !== null) {
          $v = visitor();
          $count = daily_query($db, 'SELECT count(*) FROM daily_board WHERE day = ? AND address = ?', [$day, $v])->fetchColumn();
          if ($count >= ANON_PER_ADDRESS) return false;
          $entry['v'] = $v;
        }
      }
      if ($name !== null) $entry['name'] = $name;
      daily_query($db, 'INSERT INTO daily_board(day, player, entry, address) VALUES (?, ?, ?, ?)
        ON CONFLICT(day, player) DO UPDATE SET entry = excluded.entry',
        [$day, $key, json_encode($entry, JSON_THROW_ON_ERROR), $entry['v'] ?? null]);
      return true;
    });
    if (!random_int(0, 49)) prune_expired($dir); // as well as cleanup.php's daily run, in case that isn't set up
    return $ok;
  } catch (PDOException | JsonException $e) {
    error_log('sync.php: ' . $e->getMessage());
    throw new StoreError(STORE_FAILED, 0, $e);
  }
}
// Whether sync.php?a=roll handed out $roll (its `rerolls`th roll of the day) to any of $keys.
function issued_roll(array $keys, array $roll): bool {
  $day = gmdate('Y-m-d');
  try { $db = daily_access($day, 'rolls'); }
  catch (StoreError $e) { return false; }
  foreach ($keys as $k)
    if (($i = saved_roll($db, $day, $k, $roll['rerolls'])) !== null && same_roll($i, $roll)) return true;
  return false;
}
// A signed-in player's roll for today, from their history, onto the board: only if it's one
// sync.php?a=roll handed out, to them or to this history before it signed in (a roll made in the
// browser, offline, stays off). The history's already saved, so a board that can't be written
// leaves the roll off it rather than failing the sync.
function board_from_history(string $user, array $a, array $ids): void {
  $e = $a['days'][gmdate('Y-m-d')] ?? null;
  $roll = $e ? board_roll($e) : null;
  if (!$roll) return;
  $anon = array_map('anon_key', array_unique(array_filter($ids, fn($id) => is_string($id) && preg_match(UUID, $id))));
  try {
    if (issued_roll([$user, ...$anon], $roll)) board_add("u:$user", $roll, null, $anon);
  } catch (StoreError | PDOException | JsonException $e) {
    error_log('sync.php: board not updated: ' . $e->getMessage());
  }
}
// Resolves up to $n highest-scoring (or lowest-scoring, with $lowest) live entries on a day's board.
function board_pick_n(array $b, int $n = 1, bool $lowest = false, ?string $excludeKey = null, bool $rankCurrent = false): array {
  if ($rankCurrent) {
    // Score each bucket together, leaving the board's insertion order intact for ties.
    $groups = [];
    foreach ($b as $key => $e) $groups[score_bucket(song_now($e['song']))][] = $key;
    foreach ($groups as $keys) {
      foreach ($keys as $key) {
        $score = score_roll($b[$key]);
        $b[$key]['points'] = $score['total'] ?? $b[$key]['points'];
        $b[$key]['label'] = $score['label'] ?? null;
      }
    }
  }
  $list = [];
  foreach ($b as $key => $e) {
    if ($key === $excludeKey) continue;
    $list[] = [$key, $e];
  }
  usort($list, fn($x, $y) => $lowest
    ? [$x[1]['points'], $x[1]['at']] <=> [$y[1]['points'], $y[1]['at']]
    : [$y[1]['points'], $x[1]['at']] <=> [$x[1]['points'], $y[1]['at']]);
  $out = [];
  foreach ($list as [$key, $e]) {
    if (str_starts_with($key, 'u:')) {
      $a = read_json(user_file(substr($key, 2)));
      if (!is_array($a)) continue; // deleted since
      $name = $a['name'] ?? '';
    } else $name = $e['name'] ?? '';
    $roll = array_intersect_key($e, array_flip(ROLL_KEYS));
    $score = $rankCurrent ? null : score_roll($roll);
    $out[] = [$key, $roll + ['points' => $score['total'] ?? $e['points'], 'label' => $score['label'] ?? ($rankCurrent ? $e['label'] : null), 'name' => $name]];
    if (count($out) >= $n) break;
  }
  return $out;
}
function board_day_summary(string $day): array {
  $b = board_entries($day);
  if (!$b) return ['day' => $day, 'count' => 0, 'top' => null, 'podium' => [], 'worst' => null];
  $topEntries = board_pick_n($b, 3, false);
  $podium = array_map(fn($x) => $x[1], $topEntries);
  $topKey = $topEntries[0][0] ?? null;
  $worst = count($b) >= 2 && $topKey ? (board_pick_n($b, 1, true, $topKey)[0] ?? null) : null;
  return ['day' => $day, 'count' => count($b), 'top' => $podium[0] ?? null, 'podium' => $podium, 'worst' => $worst[1] ?? null];
}
// Recent past days' rarest and most cursed rolls (cached once per UTC day).
function board_history(string $today): array {
  global $dir;
  $file = "$dir/board-archive.json";
  $cached = read_json($file);
  if (is_array($cached) && ($cached['day'] ?? null) === $today && is_array($cached['history'] ?? null)) return $cached['history'];
  $history = [];
  $base = strtotime("$today UTC");
  for ($i = 1; $i <= 7; $i++) {
    $d = gmdate('Y-m-d', $base - $i * 86400);
    $s = board_day_summary($d);
    if ($s['count'] > 0 && $s['top']) $history[] = $s;
  }
  try { update_json($file, fn() => ['day' => $today, 'history' => $history]); }
  catch (StoreError $e) { error_log('sync.php: board archive not saved: ' . $e->getMessage()); }
  return $history;
}
// Today's rarest and most cursed rolls, plus recent past days' winners.
function board_top(): array {
  global $dir;
  $now = time();
  $day = gmdate('Y-m-d', $now);
  $file = "$dir/board-top.json";
  $fresh = fn($c) => ($c['day'] ?? null) === $day && ($c['at'] ?? 0) > $now - 20 && is_array($c['result'] ?? null);
  $cached = read_json($file);
  if ($fresh($cached)) return $cached['result'];
  $build = fn() => board_day_summary($day) + ['history' => board_history($day)];
  $result = null;
  try {
    update_json($file, function ($old) use ($fresh, $build, $day, $now, &$result) {
      if ($fresh($old)) { $result = $old['result']; return null; }
      $result = $build();
      return ['day' => $day, 'at' => $now, 'result' => $result];
    });
  } catch (StoreError $e) {
    error_log('sync.php: board highlights not cached: ' . $e->getMessage());
  }
  return $result ?? $build();
}


// --- Best roll vote (see the top) ---
const VOTE_CANDIDATES = 5;
const VOTE_LIMIT = 3;
function vote_file(string $day): string {
  global $dir;
  return "$dir/votes/$day.json";
}
// The day's ballot: the previous day's top rolls, frozen the first time anyone looks.
function vote_ballot(string $day): array {
  $file = vote_file($day);
  $v = read_json($file);
  if (is_array($v) && is_array($v['candidates'] ?? null)) return $v;
  $from = gmdate('Y-m-d', strtotime("$day UTC") - 86400);
  $rollKeys = array_flip(ROLL_KEYS);
  $candidates = [];
  foreach (board_pick_n(board_entries($from), VOTE_CANDIDATES, rankCurrent: true) as [, $entry]) {
    $roll = array_intersect_key($entry, $rollKeys);
    $roll['song'] = song_now($roll['song']);
    $candidates[] = ['roll' => $roll, 'points' => $entry['points'], 'label' => $entry['label'], 'name' => $entry['name']];
  }
  if (!$candidates) return ['candidates' => [], 'votes' => []];
  $made = null;
  try {
    update_json($file, function ($old) use ($candidates, &$made) {
      if (is_array($old) && is_array($old['candidates'] ?? null)) { $made = $old; return null; }
      return $made = ['candidates' => $candidates, 'votes' => (object)[]];
    });
  } catch (StoreError $e) { error_log('sync.php: vote ballot not saved: ' . $e->getMessage()); }
  return $made ?? ['candidates' => $candidates, 'votes' => []];
}
function vote_voters(): array {
  global $configured;
  $user = $configured ? (current_session()['user'] ?? null) : null;
  return array_values(array_filter([$user ? "u:$user" : null, 'ip:' . visitor()]));
}
function vote_out(?array $ballot = null): void {
  $day = gmdate('Y-m-d');
  $ballot ??= vote_ballot($day);
  $votes = (array)($ballot['votes'] ?? []);
  $counts = array_fill(0, count($ballot['candidates']), 0);
  foreach ($votes as $voter => $picks) if (str_starts_with($voter, 'ip:')) foreach ((array)$picks as $i) if (isset($counts[$i])) $counts[$i]++;
  $mine = []; $used = 0;
  foreach (vote_voters() as $v) {
    $picks = (array)($votes[$v] ?? []);
    $mine = array_values(array_unique([...$mine, ...$picks]));
    $used = max($used, count($picks));
  }
  $candidates = [];
  foreach ($ballot['candidates'] as $i => $c) $candidates[] = $c + ['votes' => $counts[$i]];
  // The hall of fame: each recent day's most voted roll (ties: the higher score).
  $fame = [];
  for ($i = 1; $i <= 7; $i++) {
    $d = gmdate('Y-m-d', strtotime("$day UTC") - $i * 86400);
    $b = read_json(vote_file($d));
    if (!is_array($b) || empty($b['candidates'])) continue;
    $n = array_fill(0, count($b['candidates']), 0);
    foreach ((array)($b['votes'] ?? []) as $voter => $picks) if (str_starts_with($voter, 'ip:')) foreach ((array)$picks as $k) if (isset($n[$k])) $n[$k]++;
    if (!array_sum($n)) continue;
    $best = 0;
    foreach ($n as $k => $c) if ($c > $n[$best] || ($c === $n[$best] && $b['candidates'][$k]['points'] > $b['candidates'][$best]['points'])) $best = $k;
    $fame[] = ['day' => $d] + $b['candidates'][$best] + ['votes' => $n[$best]];
  }
  out(200, ['day' => $day, 'from' => gmdate('Y-m-d', strtotime("$day UTC") - 86400), 'candidates' => $candidates,
            'mine' => $mine, 'left' => max(0, VOTE_LIMIT - $used), 'fame' => $fame]);
}

// --- Badge rarity: how many players have each badge ---
// A player's badge report: by Discord account when signed in, else by the history's random ID (hashed).
function badge_file(string $key): string {
  global $dir;
  return "$dir/badges/" . str_replace(':', '-', $key) . '.json';
}
function badge_stats_file(): string {
  global $dir;
  return "$dir/badge-stats.json";
}
// Did sync.php?a=roll hand out a roll to any of $keys today or yesterday (a report can arrive just
// after 00:00 UTC)? Reports only count from players the server rolls for, so the per-address cap on
// anonymous rolls also caps made-up reports.
function rolled_lately(array $keys): bool {
  foreach ([gmdate('Y-m-d'), gmdate('Y-m-d', time() - 86400)] as $day) {
    try { $db = daily_access($day, 'rolls'); }
    catch (StoreError $e) { continue; }
    foreach ($keys as $k)
      if (daily_query($db, 'SELECT 1 FROM daily_rolls WHERE day = ? AND player = ? LIMIT 1', [$day, $k])->fetchColumn()) return true;
  }
  return false;
}
// The share of players (BADGE_MIN_ROLLS rolls or more) who have each badge, worked out again on the
// first ask of each UTC day. Ids nobody has are left out.
function badge_stats(): array {
  $day = gmdate('Y-m-d');
  $s = read_json(badge_stats_file());
  if (is_array($s) && ($s['day'] ?? null) === $day) return $s;
  update_json(badge_stats_file(), function ($old) use ($day, &$s) {
    if (is_array($old) && ($old['day'] ?? null) === $day) { $s = $old; return null; } // someone else just did it
    global $dir;
    $players = 0;
    $count = [];
    foreach (glob("$dir/badges/*.json") ?: [] as $f) {
      $r = read_json($f);
      if (!is_array($r) || !is_int($r['played'] ?? null) || $r['played'] < BADGE_MIN_ROLLS || !is_array($r['badges'] ?? null)) continue;
      $players++;
      foreach ($r['badges'] as $id) if (is_string($id)) $count[$id] = ($count[$id] ?? 0) + 1;
    }
    ksort($count);
    $s = ['day' => $day, 'players' => $players,
          'pct' => (object)array_map(fn($n) => round($n / $players, 5), $count)];
    return $s;
  });
  return $s;
}

// --- Daily rolls, picked here so the board can trust them ---
// What the page rolls from (index.html's newDailyRoll): a character, then one of her own outfits; a
// dance, each original one ORIGINAL_WEIGHT× as likely as each Fortnite one (index.html's rollDance,
// tools/score.py's p_dance); any song; a lamp 1-5 and a note colour.
const ORIGINAL_WEIGHT = 1.5, NOTE_COLOURS = 6;
// Matches NOT_DAILY in index.html and tools/score.py. Older saved rolls can still use these.
const NOT_DAILY = ['fn_breakin_loop', 'fn_breakneck_loop', 'fn_the_worm_loop'];
// Shared outfits (uniforms, tracksuits, swimsuits, anniversary/event wear) are never the daily roll's:
// index.html's outfitKind/dailyOutfits and tools/score.py's SHARED_OUTFIT. An uma with none of her own keeps all.
const SHARED_OUTFIT = '/^(Tracen Academy Uniform|Gym Uniform|Winter Coat|Tracksuit|Swimsuit$|School Swimsuit$|Hot Springs Yukata$|Formal Attire|Starting Future|\d\.5th Anniversary Outfit|Snowy Integrity|Yukata Backup Dancer|Jinbei Backup Dancer|Tracen-ken|Glorious Azure|New Stars Rose|Road of Radiance|Gate of Infinity|Trailblazer Bash!)/';
function roll_pool(): ?array {
  static $pool = false;
  if ($pool !== false) return $pool;
  $models = json_decode(@file_get_contents(__DIR__ . '/models/index.json') ?: 'null', true);
  $anims = json_decode(@file_get_contents(__DIR__ . '/anims/index.json') ?: 'null', true);
  $music = json_decode(@file_get_contents(__DIR__ . '/manifest.json') ?: 'null', true)['music'] ?? null;
  if (!is_array($models) || !is_array($anims) || !is_array($music) || !$models || !$music) return $pool = null;
  $charas = [];
  foreach ($models as $m) $charas[explode(' ', $m)[0]][] = $m;
  foreach ($charas as $id => $list) {
    $own = array_values(array_filter($list, fn($m) => !preg_match(SHARED_OUTFIT, explode(' - ', $m, 2)[1] ?? '')));
    if ($own) $charas[$id] = $own;
  }
  $dances = array_values(array_filter($anims, fn($a) => str_ends_with($a, '_loop')));
  $fortnite = array_values(array_filter($dances, fn($d) => str_starts_with($d, 'fn_') && !in_array($d, NOT_DAILY, true)));
  $original = array_values(array_filter($dances, fn($d) => !str_starts_with($d, 'fn_')));
  return $pool = $original ? ['charas' => array_values($charas), 'outfits' => array_sum(array_map('count', $charas)), 'fortnite' => $fortnite, 'original' => $original, 'music' => $music] : null;
}
function pick_one(array $list) { return $list[random_int(0, count($list) - 1)]; }
// A fresh roll ($not: the roll it replaces, whose outfit it mustn't repeat).
function new_roll(array $pool, ?array $not): array {
  do $outfit = pick_one(pick_one($pool['charas'])); while ($outfit === ($not['outfit'] ?? null) && $pool['outfits'] > 1);
  $fortnite = count($pool['fortnite']); // the pool always has originals, so never 0 / 0
  $share = $fortnite / ($fortnite + count($pool['original']) * ORIGINAL_WEIGHT);
  $dances = $fortnite && random_int(0, 999999) < $share * 1000000 ? $pool['fortnite'] : $pool['original'];
  return ['outfit' => $outfit, 'dance' => pick_one($dances), 'song' => pick_one($pool['music']),
          'lamp' => random_int(1, 5), 'note' => random_int(0, NOTE_COLOURS - 1)];
}

// --- Friends ---
function reactions_file(string $day): string {
  global $dir;
  return "$dir/reactions/$day.json";
}
function code_file(string $code): string {
  global $dir;
  return "$dir/codes/$code";
}
function clean_code($code): ?string {
  if (!is_string($code)) return null;
  $code = strtoupper(preg_replace('/[\s-]+/', '', $code));
  return preg_match('/^[' . CODE_CHARS . ']{8}$/', $code) ? $code : null;
}
// A history's friend code (made the first time it's asked for), or a new one in place of the old.
function friend_code(string $user, bool $renew = false): ?string {
  $code = null;
  update_json(user_file($user), function ($a) use ($user, $renew, &$code) {
    if (!is_array($a)) return null;
    if (!$renew && is_string($a['code'] ?? null)) { $code = $a['code']; return null; }
    $oldCode = is_string($a['code'] ?? null) ? $a['code'] : null;
    do {
      $code = '';
      for ($i = 0; $i < 8; $i++) $code .= CODE_CHARS[random_int(0, strlen(CODE_CHARS) - 1)];
    } while (is_file(code_file($code)));
    write_atomic(code_file($code), $user);
    if ($oldCode !== null) @unlink(code_file($oldCode));
    $a['code'] = $code;
    return $a;
  }, false);
  return $code;
}
// Adds (or with $remove, takes away) $other in $user's friends list. False if the list is full.
function set_friend(string $user, string $other, bool $remove = false): bool {
  $ok = true;
  update_json(user_file($user), function ($a) use ($other, $remove, &$ok) {
    if (!is_array($a)) return null;
    $list = array_values(array_filter($a['friends'] ?? [], fn($k) => $k !== $other));
    if (!$remove && count($list) >= MAX_FRIENDS) { $ok = false; return null; }
    if (!$remove) $list[] = $other;
    if ($list === ($a['friends'] ?? [])) return null;
    $a['friends'] = $list;
    return $a;
  }, false);
  return $ok;
}
// Streaks as account.js's rewards() works them out: a streak of CUSHION_AFTER days in a row earns a
// cushion that covers one missed day; the current streak is alive until 00:00 UTC after the last
// roll (a day longer with the cushion).
function day_stats(array $days): array {
  $t = intdiv(time(), 86400);
  $nums = array_filter(array_map(fn($d) => intdiv(strtotime("$d UTC"), 86400), array_keys($days)), fn($n) => $n <= $t);
  sort($nums);
  $streak = 0; $best = 0; $run = 0; $cushion = false; $prev = null;
  foreach ($nums as $n) {
    $gap = $prev === null ? null : missed_between($prev, $n);
    if ($gap === 0) { $streak++; $run++; }
    elseif ($gap === 1 && $cushion) { $streak++; $run = 1; $cushion = false; }
    else { $streak = 1; $run = 1; $cushion = false; }
    if ($run >= CUSHION_AFTER) $cushion = true;
    $best = max($best, $streak);
    $prev = $n;
  }
  $miss = $prev === null ? null : missed_between($prev, $t);
  $alive = $prev !== null && ($miss === 0 || $miss === 1 && $cushion);
  return ['streak' => $alive ? $streak : 0, 'best' => $best, 'played' => count($days)];
}
// The first day that spends more reroll tokens than the history had earned by then, as account.js's
// rewards() counts them (a token each time a streak reaches a multiple of TOKEN_EVERY, up to
// TOKEN_MAX, and one for rolling on Christmas Day, even past it), with the tokens it did have:
// [day, held], or null if every spend was paid for.
function overspent(array $days): ?array {
  ksort($days);
  $streak = 0; $run = 0; $cushion = false; $tokens = 0; $prev = null;
  // The free reroll for everyone who'd rolled by 4 Dec 2026, on their last roll up to then (as account.js FREE_REROLL_BY).
  $freeOn = null;
  foreach ($days as $day => $e) if ($day <= '2026-12-04') $freeOn = $day;
  foreach ($days as $day => $e) {
    $n = intdiv(strtotime("$day UTC"), 86400);
    $gap = $prev === null ? null : missed_between($prev, $n);
    if ($gap === 0) { $streak++; $run++; }
    elseif ($gap === 1 && $cushion) { $streak++; $run = 1; $cushion = false; }
    else { $streak = 1; $run = 1; $cushion = false; }
    if ($run >= CUSHION_AFTER) $cushion = true;
    if ($streak % TOKEN_EVERY === 0 && $tokens < TOKEN_MAX) $tokens++;
    if (substr($day, 4) === '-12-25' && $day >= '2026-12-25') $tokens++; // Christmas morning's present, as account.js
    if ($day === $freeOn) $tokens++;
    $spent = $e['rerolls'] ?? 0;
    if ($spent > $tokens) return [$day, $tokens];
    $tokens -= $spent;
    $prev = $n;
  }
  return null;
}

// What a friend sees of a history: its name, streaks, today's roll, and aggregate comparison stats
// (weekly/monthly/all-time averages, badge count and collection counts). Never the rest of it.
function friend_view(array $a, string $userKey = ''): array {
  $days = is_array($a['days'] ?? null) ? $a['days'] : [];
  $today = gmdate('Y-m-d');
  $weekFrom = gmdate('Y-m-d', strtotime("$today UTC") - 6 * 86400);
  $monthPrefix = substr($today, 0, 7);
  $e = $days[$today] ?? null;
  $total = 0; $bestScore = 0; $todayPts = null;
  $wTotal = 0; $wPlayed = 0;
  $mTotal = 0; $mPlayed = 0;
  $umas = []; $outfits = []; $songs = []; $dances = [];
  foreach ($days as $d => $row) {
    if (!is_array($row)) continue;
    $roll = array_intersect_key($row, array_flip(ROLL_KEYS));
    $sc = count($roll) === 5 ? score_roll($roll) : null;
    $pts = $sc['total'] ?? ($row['scored']['points'] ?? 0);
    if ($d === $today) $todayPts = $pts;
    $total += $pts;
    if ($pts > $bestScore) $bestScore = $pts;
    if ($d >= $weekFrom && $d <= $today) { $wTotal += $pts; $wPlayed++; }
    if (str_starts_with($d, $monthPrefix)) { $mTotal += $pts; $mPlayed++; }
    if (is_string($row['outfit'] ?? null) && $row['outfit'] !== '') {
      $outfits[$row['outfit']] = true;
      $umas[explode(' ', $row['outfit'])[0]] = true;
    }
    if (is_string($row['song'] ?? null) && $row['song'] !== '') $songs[song_now($row['song'])] = true;
    if (is_string($row['dance'] ?? null) && $row['dance'] !== '') $dances[$row['dance']] = true;
  }
  $played = count($days);
  $badgeData = $userKey !== '' ? read_json(badge_file("u:$userKey")) : null;
  $badges = is_array($badgeData['badges'] ?? null) ? count($badgeData['badges']) : null;
  return ['id' => $a['id'], 'name' => $a['name'] ?? ''] + day_stats($days) + [
    'last' => $days ? max(array_keys($days)) : null,
    'today' => $e ? ['song' => song_now($e['song'] ?? null)] + array_intersect_key($e, array_flip(ROLL_KEYS)) + ['points' => $todayPts ?? $e['scored']['points']] : null,
    'total' => $total,
    'avg' => $played ? (int)round($total / $played) : 0,
    'bestScore' => $bestScore,
    'week' => ['played' => $wPlayed, 'total' => $wTotal, 'avg' => $wPlayed ? (int)round($wTotal / $wPlayed) : 0],
    'month' => ['played' => $mPlayed, 'total' => $mTotal, 'avg' => $mPlayed ? (int)round($mTotal / $mPlayed) : 0],
    'collection' => ['umas' => count($umas), 'outfits' => count($outfits), 'songs' => count($songs), 'dances' => count($dances)],
    'badges' => $badges,
    'recent' => recent_rolls($days, $today),
  ];
}
// A friend's last FRIEND_RECENT_DAYS daily rolls before today, newest first: what "Past rolls" lists.
const FRIEND_RECENT_DAYS = 7;
function recent_rolls(array $days, string $today): array {
  $out = [];
  for ($i = 1; $i <= FRIEND_RECENT_DAYS; $i++) {
    $d = gmdate('Y-m-d', strtotime("$today UTC") - $i * 86400);
    $row = $days[$d] ?? null;
    if (!is_array($row)) continue;
    $roll = array_intersect_key($row, array_flip(ROLL_KEYS));
    $sc = count($roll) === 5 ? score_roll($roll) : null;
    $out[] = ['day' => $d, 'song' => song_now($row['song'] ?? null)] + $roll
      + ['points' => $sc['total'] ?? ($row['scored']['points'] ?? null)];
  }
  return $out;
}
function friends_out(string $user) {
  $a = read_json(user_file($user));
  if (!is_array($a)) out(409, ['error' => 'Sync first.']);
  $mine = $a['friends'] ?? [];
  $reacts = read_json(reactions_file(gmdate('Y-m-d')));
  $reacts = is_array($reacts) ? $reacts : [];
  $friends = []; $names = [];
  foreach ($mine as $k) if (is_array($f = read_json(user_file($k)))) {
    $view = friend_view($f, $k);
    $names[$k] = $view['name'];
    if ($view['today']) {
      // Counts from those who are still their friends, and which one (if any) is yours.
      $theirs = $f['friends'] ?? [];
      $counts = [];
      foreach ($reacts[$k] ?? [] as $who => $emoji)
        if (in_array($emoji, REACTIONS, true) && in_array($who, $theirs, true)) $counts[$emoji] = ($counts[$emoji] ?? 0) + 1;
      $view['reactions'] = ['counts' => (object)$counts, 'mine' => $reacts[$k][$user] ?? null];
    }
    $friends[] = $view;
  }
  $me = friend_view($a, $user);
  if ($me['today']) {
    $by = [];
    foreach ($reacts[$user] ?? [] as $who => $emoji)
      if (in_array($emoji, REACTIONS, true) && isset($names[$who])) $by[] = ['name' => $names[$who], 'emoji' => $emoji];
    $me['reactions'] = ['by' => $by];
  }
  out(200, ['code' => friend_code($user), 'me' => $me, 'friends' => $friends]);
}

// --- Sign-in (plain page loads: the browser is sent to Discord and back) ---
if ($method === 'GET' && $action === 'me') {
  $s = $configured ? current_session() : null;
  out(200, ['configured' => $configured, 'signedIn' => (bool)$s, 'user' => $s['display'] ?? null]);
}

if ($method === 'GET' && $action === 'vote-board') vote_out();
if ($method === 'GET' && $action === 'top') out(200, board_top());
if ($method === 'GET' && ($action === 'top100' || $action === 'bottom100')) {
  $lowest = $action === 'bottom100';
  $now = time();
  $day = gmdate('Y-m-d', $now);
  $board = board_entries($day);
  $top = [];
  $rollKeys = array_flip(ROLL_KEYS);
  foreach (board_pick_n($board, 100, lowest: $lowest, rankCurrent: true) as [, $entry]) {
    $roll = array_intersect_key($entry, $rollKeys);
    $roll['song'] = song_now($roll['song']);
    $top[] = ['roll' => $roll, 'points' => $entry['points'], 'label' => $entry['label'], 'name' => $entry['name']];
  }
  $ttl = min(30, 86400 - $now % 86400);
  header("Cache-Control: public, max-age=$ttl");
  out(200, ['day' => $day, 'count' => count($board), 'top' => $top]);
}

// The same for everyone, all day, so caches can keep it a while; and readable by the test site
// (arando.uk), which has no PHP of its own.
if ($method === 'GET' && $action === 'badge-stats') {
  $stats = badge_stats();
  header('Cache-Control: public, max-age=1800');
  header('Access-Control-Allow-Origin: *');
  out(200, $stats);
}

if ($method === 'GET' && $action === 'login') {
  $back = clean_back($_GET['back'] ?? '/');
  if (!$configured) go(back_with($back, 'failed'));
  $state = bin2hex(random_bytes(16));
  // The state, and where to go back to, wait in a short-lived cookie until Discord sends the browser back.
  set_cookie(STATE_COOKIE, $state . '.' . rtrim(strtr(base64_encode($back), '+/', '-_'), '='), time() + 600);
  go(DISCORD . '/oauth2/authorize?' . http_build_query(['response_type' => 'code', 'client_id' => $discord['client_id'],
    'scope' => 'identify', 'state' => $state, 'redirect_uri' => $redirectUri, 'prompt' => 'none']));
}

if ($method === 'GET' && $action === '' && (isset($_GET['code']) || isset($_GET['error']))) {
  header('Content-Type: text/plain'); // in case anything goes wrong before the redirect
  $cookie = is_string($_COOKIE[STATE_COOKIE] ?? null) ? $_COOKIE[STATE_COOKIE] : '';
  set_cookie(STATE_COOKIE, '', 1);
  [$state, $b64] = array_pad(explode('.', $cookie, 2), 2, '');
  $back = clean_back(base64_decode(strtr($b64, '-_', '+/'), true));
  if ($state === '' || !is_string($_GET['state'] ?? null) || !hash_equals($state, $_GET['state'])) go(back_with($back, 'failed'));
  if (isset($_GET['error'])) go(back_with($back, 'cancelled')); // they said no on Discord's screen
  if (!$configured || !is_string($_GET['code'])) go(back_with($back, 'failed'));

  $creds = ['client_id' => $discord['client_id'], 'client_secret' => $discord['client_secret']];
  [$st, $tok] = http('POST', DISCORD . '/api/oauth2/token', form_headers(), http_build_query($creds + [
    'grant_type' => 'authorization_code', 'code' => $_GET['code'], 'redirect_uri' => $redirectUri]));
  $access = $st === 200 && is_string($tok['access_token'] ?? null) ? $tok['access_token'] : null;
  if (!$access) go(back_with($back, 'failed'));
  [$st, $me] = http('GET', DISCORD . '/api/users/@me', ['Authorization: Bearer ' . $access, 'User-Agent: Umadle (https://umadle.me)']);
  // Done with the token: it's revoked straight away, so nothing can be done with it later.
  http('POST', DISCORD . '/api/oauth2/token/revoke', form_headers(), http_build_query($creds + ['token' => $access, 'token_type_hint' => 'access_token']));
  if ($st !== 200 || !is_string($me['id'] ?? null) || !preg_match('/^\d{5,25}$/', $me['id'])) go(back_with($back, 'failed'));

  drop_session(); // a different account may have been signed in here
  $token = bin2hex(random_bytes(32));
  $display = clean_name(is_string($me['global_name'] ?? null) && $me['global_name'] !== '' ? $me['global_name'] : ($me['username'] ?? ''));
  write_json(session_file($token), ['user' => hash_hmac('sha256', 'discord:' . $me['id'], $salt), 'created' => time(), 'display' => $display]);
  set_cookie(COOKIE, $token, time() + SESSION_DAYS * 86400);
  prune_sessions();
  go(back_with($back, 'ok'));
}

// --- Sync (from the page's own scripts) ---
if ($method !== 'POST') out(405, ['error' => 'Method not allowed']);
// Only this site's own page: a custom header can't be sent cross-site without a CORS preflight,
// which this never answers, and the Origin (when the browser sends one) has to be this host.
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$originHost = $origin === '' ? '' : (parse_url($origin, PHP_URL_HOST) ?? '') . (($p = parse_url($origin, PHP_URL_PORT)) ? ":$p" : '');
$originScheme = $origin === '' ? '' : strtolower((string)parse_url($origin, PHP_URL_SCHEME));
if (($_SERVER['HTTP_X_UMADLE'] ?? '') !== '1'
    || ($origin !== '' && (!in_array($originScheme, ['http', 'https'], true) || strcasecmp($originHost, $host) !== 0)))
  out(403, ['error' => 'Forbidden']);
$raw = file_get_contents('php://input', false, null, 0, MAX_BODY + 1);
if (strlen($raw) > MAX_BODY) out(413, ['error' => 'Too much history in one go.']);
$body = $raw === '' ? [] : json_decode($raw, true);
if (!is_array($body)) out(400, ['error' => 'Bad request']);

if ($action === 'signout') { end_session(); out(200, ['signedIn' => false]); }

// Today's roll from a browser that isn't signed in, for the board (signed-in players' come with their
// sync). Only a roll sync.php?a=roll handed out to this history goes on (one rolled in the browser,
// offline, is still played and kept there, just not ranked).
if ($action === 'submit') {
  $r = $body['roll'] ?? null;
  $roll = is_array($r) && ($r['day'] ?? null) === gmdate('Y-m-d') ? board_roll($r) : null;
  if (!$roll) out(400, ['error' => "That isn't one of today's rolls."]);
  if (!is_string($body['id'] ?? null) || !preg_match(UUID, $body['id'])) out(400, ['error' => 'Bad request']);
  if ($configured && current_session()) out(200, ['ok' => true]);
  if (!issued_roll([anon_key($body['id'])], $roll)) out(409, ['error' => "That roll wasn't handed out here, so it can't go on the board."]);
  if (!board_add(anon_key($body['id']), $roll, clean_name($body['name'] ?? ''))) out(429, ['error' => 'Too many rolls from here today.']);
  out(200, ['ok' => true]);
}

// Today's roll (`rerolls`: which one, 0 for the first, n for the nth reroll), for a signed-in player
// or, otherwise, for the history `id` this browser keeps. The same one comes back however often it's
// asked for (on any device, signed in); a reroll is only made after the roll before it, and the
// tokens a signed-in player spends are checked when the history syncs (overspent). An address gets
// rolls for at most ANON_ROLLS_PER_ADDRESS anonymous histories a day, so the board can't be farmed
// with made-up IDs; past that the page rolls for itself, and that roll stays off the board.
if ($action === 'roll') {
  $n = $body['rerolls'] ?? 0;
  if (!is_int($n) || $n < 0 || $n > TOKEN_MAX) out(400, ['error' => 'Bad request']);
  $signedIn = $configured ? (current_session()['user'] ?? null) : null;
  if (!$signedIn && (!is_string($body['id'] ?? null) || !preg_match(UUID, $body['id']))) out(400, ['error' => 'Bad request']);
  $key = $signedIn ?? anon_key($body['id']);
  $pool = roll_pool();
  if (!$pool) out(503, ['error' => "Can't roll right now."]);
  $day = gmdate('Y-m-d');
  try {
    $db = daily_access($day, 'rolls');
    $roll = saved_roll($db, $day, $key, $n);
    $full = false;
    if ($roll === null) {
      $roll = daily_write($db, function () use ($db, $day, $key, $signedIn, $n, $pool, &$full) {
        $existing = saved_roll($db, $day, $key, $n);
        if ($existing !== null) return $existing;
        $count = (int)daily_query($db, 'SELECT count(*) FROM daily_rolls WHERE day = ? AND player = ?', [$day, $key])->fetchColumn();
        if ($n !== $count) return null; // a reroll of a roll that was never handed out
        if (!$signedIn && $count === 0) {
          $v = visitor();
          $fromAddress = daily_query($db, 'SELECT count(*) FROM daily_roll_quota WHERE day = ? AND address = ?', [$day, $v])->fetchColumn();
          if ($fromAddress >= ANON_ROLLS_PER_ADDRESS) { $full = true; return null; }
          daily_query($db, 'INSERT INTO daily_roll_quota VALUES (?, ?, ?)', [$day, $v, $key]);
        }
        $roll = new_roll($pool, $n ? saved_roll($db, $day, $key, $n - 1) : null);
        daily_query($db, 'INSERT INTO daily_rolls VALUES (?, ?, ?, ?)', [$day, $key, $n, json_encode($roll, JSON_THROW_ON_ERROR)]);
        return $roll;
      });
    }
  } catch (PDOException | JsonException $e) {
    error_log('sync.php: ' . $e->getMessage());
    throw new StoreError(STORE_FAILED, 0, $e);
  }
  if (!random_int(0, 49)) prune_expired($dir);
  if ($full) out(429, ['error' => 'Too many rolls from here today.']);
  if (!$roll) out(409, ['error' => 'Roll the one before it first.']);
  out(200, ['roll' => ['day' => $day, 'song' => song_now($roll['song'])] + $roll + ['rerolls' => $n]]);
}

// The badges this browser's history has earned, for badge rarity (badges.js works them out). Kept
// for a signed-in player by account (and the anonymous report this history sent before signing in
// goes), else by the history's ID. Only from a player sync.php?a=roll rolled for today or yesterday.
// A vote for one of today's ballot (see vote_out): one per roll, VOTE_LIMIT a day per account and per address.
if ($action === 'vote') {
  $pick = $body['pick'] ?? null;
  $day = gmdate('Y-m-d');
  $ballot = vote_ballot($day);
  if (!is_int($pick) || $pick < 0 || $pick >= count($ballot['candidates'])) out(400, ['error' => "That roll isn't on today's ballot."]);
  $voters = vote_voters();
  $error = null; $saved = null;
  update_json(vote_file($day), function ($b) use ($voters, $pick, $ballot, &$error, &$saved) {
    $b = is_array($b) ? $b : $ballot;
    $votes = (array)($b['votes'] ?? []);
    foreach ($voters as $v) {
      $picks = (array)($votes[$v] ?? []);
      if (in_array($pick, $picks, true)) { $error = "You've already voted for that roll."; return null; }
      if (count($picks) >= VOTE_LIMIT) { $error = "That's all " . VOTE_LIMIT . " of today's votes."; return null; }
    }
    foreach ($voters as $v) $votes[$v] = [...(array)($votes[$v] ?? []), $pick];
    $b['votes'] = $votes;
    return $saved = $b;
  });
  if ($error) out(409, ['error' => $error]);
  vote_out($saved);
}

if ($action === 'badges') {
  $played = $body['played'] ?? null;
  $ids = $body['badges'] ?? null;
  if (!is_int($played) || $played < 0 || $played > MAX_DAYS || !is_array($ids) || !array_is_list($ids) || count($ids) > MAX_BADGES
      || !is_string($body['id'] ?? null) || !preg_match(UUID, $body['id'])) out(400, ['error' => 'Bad request']);
  foreach ($ids as $id) if (!is_string($id) || !preg_match('/^[a-z0-9-]{1,40}$/', $id)) out(400, ['error' => 'Bad request']);
  $signedIn = $configured ? (current_session()['user'] ?? null) : null;
  $anon = anon_key($body['id']);
  $key = $signedIn ? "u:$signedIn" : $anon;
  if (!rolled_lately($signedIn ? [$signedIn, $anon] : [$anon])) out(409, ['error' => 'Roll first.']);
  if ($played < BADGE_MIN_ROLLS) out(200, ['ok' => true]); // not counted yet
  update_json(badge_file($key), fn() => ['played' => $played, 'badges' => array_values(array_unique($ids)), 'at' => gmdate('Y-m-d')]);
  if ($signedIn) delete_json(badge_file($anon));
  out(200, ['ok' => true]);
}

if (!$configured) out(503, ['error' => "Sign-in isn't set up yet."]);
$user = current_session()['user'] ?? null;
if (!$user) out(401, ['error' => 'Signed out', 'signedIn' => false]);

if ($action === 'delete') {
  // Out of every friend's list, the code freed, and off the board, rolls and reactions, before the history goes.
  $a = read_json(user_file($user));
  if (is_array($a)) {
    foreach ($a['friends'] ?? [] as $k) set_friend($k, $user, true);
    if (is_string($a['code'] ?? null)) @unlink(code_file($a['code']));
  }
  foreach (glob("$dir/board/*.json") ?: [] as $f) {
    update_json($f, function ($b) use ($user) {
      if (!is_array($b) || !isset($b["u:$user"])) return null;
      unset($b["u:$user"]);
      return $b;
    }, false);
  }
  foreach (glob("$dir/rolls/*.json") ?: [] as $f) {
    update_json($f, function ($r) use ($user) {
      if (!is_array($r) || !isset($r[$user])) return null;
      unset($r[$user]);
      return $r;
    }, false);
  }
  $db = daily_db($dir);
  daily_write($db, function () use ($db, $user) {
    daily_query($db, 'DELETE FROM daily_board WHERE player = ?', ["u:$user"]);
    daily_query($db, 'DELETE FROM daily_rolls WHERE player = ?', [$user]);
  });
  with_lock("$dir/board-top.json", function () use ($dir) {
    delete_json("$dir/board-archive.json");
    delete_json("$dir/board-top.json");
  });
  foreach (glob("$dir/reactions/*.json") ?: [] as $f) {
    update_json($f, function ($r) use ($user) {
      if (!is_array($r)) return null;
      $changed = false;
      if (isset($r[$user])) { unset($r[$user]); $changed = true; }
      foreach ($r as $k => $by) {
        if (is_array($by) && isset($by[$user])) {
          unset($r[$k][$user]);
          if (empty($r[$k])) unset($r[$k]);
          $changed = true;
        }
      }
      return $changed ? $r : null;
    }, false);
  }
  // Their ballot picks too (only ip: votes are counted, so no tally changes). An unreadable ballot
  // is left as it is (it's gone in BOARD_KEEP_DAYS) rather than stopping the deletion.
  foreach (glob("$dir/votes/*.json") ?: [] as $f) {
    try {
      update_json($f, function ($v) use ($user) {
        if (!is_array($v) || !is_array($v['votes'] ?? null) || !isset($v['votes']["u:$user"])) return null;
        unset($v['votes']["u:$user"]);
        $v['votes'] = (object)$v['votes'];
        return $v;
      }, false);
    } catch (StoreError $e) { error_log('sync.php: votes not cleared on delete: ' . $e->getMessage()); }
  }
  delete_json(user_file($user));
  delete_json(badge_file("u:$user"));
  foreach (glob("$dir/sessions/*.json") ?: [] as $f) {
    $s = json_decode(@file_get_contents($f) ?: 'null', true);
    if (($s['user'] ?? null) === $user) @unlink($f);
  }
  set_cookie(COOKIE, '', 1);
  out(200, ['deleted' => true, 'signedIn' => false]);
}

if ($action === 'sync') {
  // The same merge as account.js's mergeDays: days missing here are added, days already here are
  // kept as they are. Locked, so two devices syncing at once can't lose each other's days. A saved
  // history that can't be read is left alone (load_json throws) rather than replaced by this one.
  $incoming = is_array($body['days'] ?? null) ? $body['days'] : [];
  if (count($incoming) > MAX_DAYS) out(413, ['error' => 'Too much history in one go.']);
  $edits = [];
  foreach (['groups', 'scenes'] as $kind) {
    $rows = $body['presetEdits'][$kind] ?? [];
    if (!is_array($rows) || count($rows) > PRESET_LIMIT) out(400, ['error' => 'Invalid saved entries.']);
    foreach ($rows as $row) {
      $edit = clean_preset_edit($row, $kind);
      if (!$edit) out(400, ['error' => 'Invalid saved entries.']);
      $edits[$kind][] = $edit;
    }
  }
  $a = null;
  $presetLimit = false;
  update_json(user_file($user), function ($saved) use ($body, $incoming, $edits, &$a, &$presetLimit) {
    if ($saved !== null && !is_array($saved['days'] ?? null)) { error_log('sync.php: a saved history has no days'); throw new StoreError(STORE_CORRUPT); }
    $a = $saved ?? ['id' => null, 'createdAt' => null, 'name' => '', 'days' => [], 'updatedAt' => null];
    foreach ($edits as $kind => $rows) {
      $kept = array_column($a['presets'][$kind] ?? [], null, 'id');
      foreach ($rows as $row) if (!empty($row['deleted'])) unset($kept[$row['id']]);
      foreach ($rows as $row) {
        if (!empty($row['deleted'])) continue;
        if (isset($kept[$row['id']]) || count($kept) < PRESET_LIMIT) $kept[$row['id']] = $row;
        else $presetLimit = true;
      }
      $a['presets'][$kind] = array_values($kept);
    }
    // A reroll (a token spent: more `rerolls` than the kept day) replaces its day, but only today's or
    // yesterday's (the day can still be on someone's screen when 00:00 UTC passes).
    $recent = gmdate('Y-m-d', time() - 86400);
    $before = $a['days'];
    foreach ($incoming as $day => $e) {
      $kept = $a['days'][$day] ?? null;
      if ($kept && !($day >= $recent && ($e['rerolls'] ?? 0) > ($kept['rerolls'] ?? 0))) continue;
      if (!$kept && count($a['days']) >= MAX_DAYS) continue;
      if ($entry = clean_entry($day, $e)) $a['days'][$day] = $entry;
    }
    ksort($a['days']);
    // Tokens have to have been earned: a reroll the history can't pay for leaves its day as it was
    // (or, for a day that's new here, keeps the roll but only the tokens there were to spend).
    for ($i = 0, $max = count($a['days']) + 1; $i < $max && ($over = overspent($a['days'])); $i++) {
      [$day, $held] = $over;
      if (isset($before[$day]) && $before[$day] !== $a['days'][$day]) $a['days'][$day] = $before[$day];
      elseif ($held) $a['days'][$day]['rerolls'] = $held;
      else unset($a['days'][$day]['rerolls']);
    }
    $uuid = '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/';
    if (!$a['id'] && is_string($body['id'] ?? null) && preg_match($uuid, $body['id'])) $a['id'] = $body['id'];
    $a['id'] ??= preg_replace('/^(.{8})(.{4})(.{4})(.{4})/', '$1-$2-$3-$4-', bin2hex(random_bytes(16)));
    $bodyCreated = $body['createdAt'] ?? null;
    $validCreated = valid_day($bodyCreated) && $bodyCreated >= '2024-01-01' && $bodyCreated <= gmdate('Y-m-d', time() + 86400) ? $bodyCreated : null;
    $earliest = array_filter([$a['createdAt'], $validCreated, array_key_first($a['days'])]);
    $a['createdAt'] = $earliest ? min($earliest) : gmdate('Y-m-d');
    // A name the player just changed wins; otherwise the stored name stands, unless there isn't one.
    $name = clean_name($body['name'] ?? '');
    if (!empty($body['nameSet']) || $a['name'] === '') $a['name'] = $name;
    $a['updatedAt'] = gmdate('c');
    return $a;
  });
  board_from_history($user, $a, [$body['id'] ?? null, $a['id']]);
  out(200, ['account' => public_account($a), 'presetLimit' => $presetLimit]);
}

if ($action === 'friends') friends_out($user);

if ($action === 'friend-add') {
  $code = clean_code($body['code'] ?? null);
  if (!$code) out(400, ['error' => "That isn't a friend code. They're 8 letters and numbers, like ABCD-2345."]);
  $other = trim((string)@file_get_contents(code_file($code)));
  if (!preg_match('/^[0-9a-f]{64}$/', $other) || !is_file(user_file($other)))
    out(404, ['error' => 'No one has that code. Check it with your friend (they may have made a new one).']);
  if ($other === $user) out(400, ["error" => "That's your own code. Send it to a friend for them to add."]);
  if (!is_file(user_file($user))) out(409, ['error' => 'Sync first.']);
  $theirs = read_json(user_file($other))['friends'] ?? [];
  if (count($theirs) >= MAX_FRIENDS && !in_array($user, $theirs, true)) out(409, ['error' => 'Their friends list is full.']);
  if (!set_friend($user, $other)) out(409, ['error' => 'Your friends list is full (' . MAX_FRIENDS . '). Remove someone first.']);
  if (!set_friend($other, $user)) {
    set_friend($user, $other, true);
    out(409, ['error' => 'Their friends list is full.']);
  }
  friends_out($user);
}

if ($action === 'friend-remove') {
  $id = $body['id'] ?? null;
  foreach (read_json(user_file($user))['friends'] ?? [] as $k) {
    $f = read_json(user_file($k));
    if (!is_array($f) || $f['id'] === $id) { // removed, or already gone
      set_friend($user, $k, true);
      set_friend($k, $user, true);
    }
  }
  friends_out($user);
}

if ($action === 'react') {
  $emoji = $body['emoji'] ?? null;
  if ($emoji === '') $emoji = null;
  if ($emoji !== null && !in_array($emoji, REACTIONS, true)) out(400, ['error' => "That reaction isn't one of the choices."]);
  $target = null;
  foreach (read_json(user_file($user))['friends'] ?? [] as $k) {
    $f = read_json(user_file($k));
    if (is_array($f) && ($f['id'] ?? null) === ($body['id'] ?? false)) { $target = [$k, $f]; break; }
  }
  if (!$target) out(404, ['error' => "They're not on your friends list any more."]);
  [$k, $f] = $target;
  $today = gmdate('Y-m-d');
  if (!isset($f['days'][$today])) out(409, ['error' => "They haven't rolled today."]);
  update_json(reactions_file($today), function ($r) use ($k, $user, $emoji) {
    $r = is_array($r) ? $r : [];
    if (($r[$k][$user] ?? null) === $emoji) return null;
    if ($emoji === null) {
      unset($r[$k][$user]);
      if (empty($r[$k])) unset($r[$k]);
    } else $r[$k][$user] = $emoji;
    return $r;
  });
  friends_out($user);
}

if ($action === 'friend-code') {
  friend_code($user, true);
  friends_out($user);
}

out(404, ['error' => 'Unknown action']);
