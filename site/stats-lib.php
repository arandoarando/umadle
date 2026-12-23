<?php
// The visitor numbers: hit.php writes them, stats.php shows them, cleanup.php keeps the roll totals.
// ~/stats/stats.db (outside the web root):
//   daily_hits    one scrambled code per visitor per day
//   visitors      every code there's been and the last day it came, for how many different people there were
//   daily_counts  totals only: visitors, new ones, what they did, where they came from ("src:"), their kind of device
//                 and language, and past days' rolls
//   day_acts      which of STATS_ACTS a code already did today, so each counts once. Emptied when the day's over.

const STATS_SCHEMA = 2;
// What the page can report (window.track in index.html) => the name stats.php gives it.
const STATS_ACTS = [
  'free' => 'Opened Free mode',
  'studio' => 'Opened Studio',
  'shared' => 'Opened a shared link',
  'link' => 'Copied a share link',
  'video' => 'Saved a video or GIF',
  'photo' => 'Took a photo',
  'stay' => 'Stayed 5 minutes or longer',
  'app' => 'Used the installed app',
];

function stats_db(string $dir): PDO {
  $db = new PDO("sqlite:$dir/stats.db", null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
  // Rollback journal, not WAL: see suggest_db() in suggest-lib.php.
  $db->exec('PRAGMA busy_timeout=5000');
  try { $db->exec('PRAGMA journal_mode=DELETE'); } catch (Throwable) {}
  if ((int)$db->query('PRAGMA user_version')->fetchColumn() < STATS_SCHEMA) stats_write($db, static fn() => stats_upgrade($db, $dir));
  return $db;
}

function stats_write(PDO $db, callable $work): void {
  $db->exec('BEGIN IMMEDIATE');
  try {
    $work();
    $db->exec('COMMIT');
  } catch (Throwable $e) {
    $db->exec('ROLLBACK');
    throw $e;
  }
}

// Makes the tables, or brings in what an older version kept: the visitor lists from before stats.db
// (~/stats/days/<day>.txt), and where each visitor came from, which is only kept as daily totals now.
function stats_upgrade(PDO $db, string $dir): void {
  if ((int)$db->query('PRAGMA user_version')->fetchColumn() >= STATS_SCHEMA) return; // somebody else just did
  $db->exec('CREATE TABLE IF NOT EXISTS daily_hits (day TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (day, id));
    CREATE TABLE IF NOT EXISTS visitors (id TEXT PRIMARY KEY, last TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS daily_counts (day TEXT NOT NULL, what TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, what)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS day_acts (day TEXT NOT NULL, id TEXT NOT NULL, act TEXT NOT NULL, PRIMARY KEY (day, id, act)) WITHOUT ROWID;');
  $has = static fn(string $table): bool => (bool)$db->query("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='$table'")->fetchColumn();
  $done = $has('imported_hits') ? $db->query('SELECT day FROM imported_hits')->fetchAll(PDO::FETCH_COLUMN) : [];
  $put = $db->prepare('INSERT OR IGNORE INTO daily_hits VALUES (?, ?)');
  foreach (glob("$dir/days/*.txt") ?: [] as $file) {
    $day = basename($file, '.txt');
    if (!in_array($day, $done, true)) foreach (@file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $id) $put->execute([$day, $id]);
  }
  $db->exec("INSERT OR REPLACE INTO visitors SELECT id, MAX(day) FROM daily_hits GROUP BY id;
    INSERT OR REPLACE INTO daily_counts SELECT day, 'visitors', COUNT(*) FROM daily_hits GROUP BY day;
    INSERT OR REPLACE INTO daily_counts SELECT day, 'new', SUM(was IS NULL OR was < date(day, '-30 days'))
      FROM (SELECT day, LAG(day) OVER (PARTITION BY id ORDER BY day) AS was FROM daily_hits) WHERE day >= date('now', '-8 days') GROUP BY day;
    CREATE INDEX IF NOT EXISTS visitors_last ON visitors (last);");
  if ($has('daily_refs')) $db->exec("INSERT OR REPLACE INTO daily_counts SELECT day, 'src:' || src, COUNT(*) FROM daily_refs GROUP BY day, src; DROP TABLE daily_refs;");
  $db->exec('DROP TABLE IF EXISTS imported_hits; PRAGMA user_version=' . STATS_SCHEMA);
}

// A visitor's first request of the day. False if it isn't their first.
function stats_visit(PDO $db, string $day, string $id): bool {
  $insert = $db->prepare('INSERT OR IGNORE INTO daily_hits VALUES (?, ?)');
  $insert->execute([$day, $id]);
  if (!$insert->rowCount()) return false;
  $was = $db->prepare('SELECT last FROM visitors WHERE id = ?');
  $was->execute([$id]);
  $last = $was->fetchColumn();
  $was->closeCursor();
  $db->prepare('INSERT INTO visitors VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET last = excluded.last')->execute([$id, $day]);
  stats_count($db, $day, 'visitors');
  if ($last === false || $last < gmdate('Y-m-d', strtotime("$day UTC") - 30 * 86400)) stats_count($db, $day, 'new'); // not here in the 30 days before
  return true;
}

// Adds one to a day's total.
function stats_count(PDO $db, string $day, string $what): void {
  $db->prepare('INSERT INTO daily_counts VALUES (?, ?, 1) ON CONFLICT(day, what) DO UPDATE SET n = n + 1')->execute([$day, $what]);
}

// Players who rolled and players who rerolled, by day, from sync.php's daily.db: [day => [rolls, rerolls]].
function stats_rolls(PDO $daily, string $before = '9999'): array {
  $rows = $daily->prepare('SELECT day, COUNT(DISTINCT player), COUNT(DISTINCT CASE WHEN reroll > 0 THEN player END) FROM daily_rolls WHERE day < ? GROUP BY day');
  $rows->execute([$before]);
  $days = [];
  foreach ($rows->fetchAll(PDO::FETCH_NUM) as [$day, $rolls, $rerolls]) $days[$day] = [(int)$rolls, (int)$rerolls];
  return $days;
}

// Writes down the totals of the rolls cleanup.php is about to delete. Never gets in the way of deleting them.
function stats_keep_rolls(PDO $daily, string $dir, string $before): void {
  if (!is_file("$dir/stats.db")) return;
  try {
    if (!$days = stats_rolls($daily, $before)) return;
    $db = stats_db($dir);
    stats_write($db, static function () use ($db, $days) {
      $put = $db->prepare('INSERT OR REPLACE INTO daily_counts VALUES (?, ?, ?)');
      foreach ($days as $day => [$rolls, $rerolls]) {
        $put->execute([$day, 'rolls', $rolls]);
        $put->execute([$day, 'rerolls', $rerolls]);
      }
    });
  } catch (Throwable $e) {
    error_log('stats_keep_rolls: ' . $e->getMessage());
  }
}
