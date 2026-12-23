<?php
// Deletes the daily board, the rolls sync.php handed out and friends' reactions once they're past BOARD_KEEP_DAYS
// (privacy.html promises 14 days), badge reports not sent again for BADGE_KEEP_DAYS, and any
// temporary file a failed write left behind (sync.php's write_atomic). Saved histories (users/<key>.json), sessions, friend codes and locks are never
// touched.
//
// sync.php calls prune_expired() now and then too, but only while people are using it, so to keep
// that promise on quiet days run this once a day from the host's cron:
//   IONOS: Hosting > Cron Jobs > Create: a PHP script, public/cleanup.php in the webspace (deploys
//          replace public/ but keep this file in it), with the newest PHP version on offer, daily (say 00:30).
//   No cron on the plan: the home server's crontab can run it over SSH instead:
//            30 0 * * * ssh -i ~/.ssh/deploy_key <user>@<ionos-host> 'php ~/public/cleanup.php'
// It prints what it deleted. `php cleanup.php <accounts folder> [today]` runs it somewhere else (tests).
// Over the web it's a 404.

require_once __DIR__ . '/stats-lib.php'; // stats_keep_rolls()

const BOARD_KEEP_DAYS = 14;
const BADGE_KEEP_DAYS = 90; // a player's badge report (badges/<key>.json), from when it was last sent

function daily_db(string $dir): PDO {
  static $connections = [];
  if (isset($connections[$dir])) return $connections[$dir];
  $db = new PDO("sqlite:$dir/daily.db", null, null, [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
  ]);
  $db->exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  if ((int)$db->query('PRAGMA user_version')->fetchColumn() < 1) {
    daily_write($db, static function () use ($db) {
      if ((int)$db->query('PRAGMA user_version')->fetchColumn() >= 1) return;
      $db->exec(<<<'SQL'
        CREATE TABLE daily_days (
          day TEXT PRIMARY KEY, board_imported INTEGER NOT NULL DEFAULT 0, rolls_imported INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE daily_rolls (
          day TEXT NOT NULL REFERENCES daily_days(day) ON DELETE CASCADE,
          player TEXT NOT NULL, reroll INTEGER NOT NULL, roll TEXT NOT NULL, PRIMARY KEY (day, player, reroll)
        );
        CREATE INDEX daily_rolls_player ON daily_rolls(player);
        CREATE TABLE daily_roll_quota (
          day TEXT NOT NULL REFERENCES daily_days(day) ON DELETE CASCADE,
          address TEXT NOT NULL, player TEXT NOT NULL, PRIMARY KEY (day, address, player)
        );
        CREATE TABLE daily_board (
          day TEXT NOT NULL REFERENCES daily_days(day) ON DELETE CASCADE,
          player TEXT NOT NULL, entry TEXT NOT NULL, address TEXT, PRIMARY KEY (day, player)
        );
        CREATE INDEX daily_board_address ON daily_board(day, address);
        CREATE INDEX daily_board_player ON daily_board(player);
        PRAGMA user_version=1;
        SQL);
    });
  }
  return $connections[$dir] = $db;
}

function daily_query(PDO $db, string $sql, array $params = []): PDOStatement {
  $stmt = $db->prepare($sql);
  $stmt->execute($params);
  return $stmt;
}

function daily_write(PDO $db, callable $work) {
  $db->exec('BEGIN IMMEDIATE');
  try {
    $result = $work();
    $db->exec('COMMIT');
    return $result;
  } catch (Throwable $e) {
    $db->exec('ROLLBACK');
    throw $e;
  }
}

// Deletes database days, legacy board/<day>.json, rolls/<day>.json and reactions/<day>.json older than $keep days before $today (YYYY-MM-DD,
// UTC), badge reports last sent over BADGE_KEEP_DAYS ago, and temporary files over an hour old.
// Returns the paths it deleted.
function prune_expired(string $dir, int $keep = BOARD_KEEP_DAYS, ?string $today = null): array {
  $now = $today === null ? time() : strtotime("$today UTC");
  $cut = gmdate('Y-m-d', $now - $keep * 86400);
  $gone = [];
  foreach (['board', 'rolls', 'reactions', 'votes'] as $sub) {
    foreach (glob("$dir/$sub/*.json") ?: [] as $f) {
      $day = basename($f, '.json');
      if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $day) && $day < $cut && @unlink($f)) $gone[] = $f;
    }
  }
  if (is_file("$dir/daily.db")) {
    stats_keep_rolls(daily_db($dir), dirname($dir) . '/stats', $cut); // stats.php still shows how many rolled
    daily_query(daily_db($dir), 'DELETE FROM daily_days WHERE day < ?', [$cut]);
  }
  $badgeCut = gmdate('Y-m-d', $now - BADGE_KEEP_DAYS * 86400);
  foreach (glob("$dir/badges/*.json") ?: [] as $f) {
    $at = json_decode(@file_get_contents($f) ?: 'null', true)['at'] ?? null;
    if (is_string($at) && $at < $badgeCut && @unlink($f)) $gone[] = $f;
  }
  foreach (['board', 'rolls', 'reactions', 'votes', 'users', 'sessions', 'codes', 'badges', '.'] as $sub) {
    foreach (glob("$dir/$sub/.*.tmp") ?: [] as $f) {
      if (preg_match('/^\..+\.[0-9a-f]{12}\.tmp$/', basename($f)) && @filemtime($f) < $now - 3600 && @unlink($f)) $gone[] = $f;
    }
  }
  return $gone;
}

if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
  if (PHP_SAPI !== 'cli' && isset($_SERVER['REQUEST_METHOD'])) { http_response_code(404); exit; } // a cron may use php-cgi
  $argv ??= [];
  $dir = $argv[1] ?? dirname(__DIR__) . '/accounts';
  if (!is_dir($dir)) { fwrite(STDERR, "No folder $dir\n"); exit(1); }
  $today = $argv[2] ?? null;
  if ($today !== null && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $today)) { fwrite(STDERR, "today must be YYYY-MM-DD\n"); exit(1); }
  $gone = prune_expired($dir, BOARD_KEEP_DAYS, $today);
  foreach ($gone as $f) echo "deleted $f\n";
  echo count($gone) . " file(s) deleted\n";
}
