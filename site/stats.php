<?php
// Unique visitors from hit.php and the historical daily files. Opens with the key in ../stats/key (?k=), or with
// the PIN whose password_hash is in ../stats/pin, which leaves a 30-day cookie. Wrong PINs are capped.
$dir = dirname(__DIR__) . '/stats';
if (!file_exists("$dir/key")) {
  @mkdir($dir, 0700, true);
  // Publish the complete key in one step. link() leaves another request's key in place.
  $newKey = bin2hex(random_bytes(8));
  $tmp = @tempnam($dir, '.key-');
  if ($tmp !== false) {
    if (@file_put_contents($tmp, $newKey) === strlen($newKey)) @link($tmp, "$dir/key");
    @unlink($tmp);
  }
}
header('X-Robots-Tag: noindex');
header('Cache-Control: no-store');
$key = is_file("$dir/key") ? @file_get_contents("$dir/key") : false;
if ($key === false || ($key = trim($key)) === '') {
  http_response_code(503);
  exit;
}
$pass = hash_hmac('sha256', 'stats-pin', $key);
$queryKey = $_GET['k'] ?? '';
$cookieKey = $_COOKIE['uma_stats'] ?? '';
$ok = (is_string($queryKey) && hash_equals($key, $queryKey)) || (is_string($cookieKey) && hash_equals($pass, $cookieKey));

if (!$ok) {
  $err = '';
  if ($_SERVER['REQUEST_METHOD'] === 'POST' && is_file("$dir/pin")) {
    // At most 5 wrong tries per IP and 20 in all per hour, so 4 digits can't be walked through.
    $ip = $_SERVER['REMOTE_ADDR'] ?? '';
    $hour = gmdate('Y-m-d-H');
    $lf = fopen("$dir/pin-fails.json", 'c+');
    flock($lf, LOCK_EX);
    $fails = json_decode(stream_get_contents($lf), true);
    if (($fails['hour'] ?? '') !== $hour) $fails = ['hour' => $hour, 'all' => 0, 'ip' => []];
    if ($fails['all'] >= 20 || ($fails['ip'][$ip] ?? 0) >= 5) {
      $err = 'Too many tries. Wait an hour.';
    } elseif (password_verify((string)($_POST['pin'] ?? ''), trim(file_get_contents("$dir/pin")))) {
      setcookie('uma_stats', $pass, ['expires' => time() + 30 * 86400, 'path' => '/stats.php', 'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
      flock($lf, LOCK_UN); fclose($lf);
      header('Location: stats.php', true, 303);
      exit;
    } else {
      $fails['all']++;
      $fails['ip'][$ip] = ($fails['ip'][$ip] ?? 0) + 1;
      $err = 'Wrong PIN.';
    }
    ftruncate($lf, 0); rewind($lf); fwrite($lf, json_encode($fails));
    flock($lf, LOCK_UN); fclose($lf);
  }
?><!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Umadle visitors</title>
<style>
  body { margin: 0 auto; max-width: 320px; padding: 64px 16px; font-family: system-ui, sans-serif; color: #333; background: #fff; text-align: center; }
  h1 { font-size: 20px; color: #e0559a; margin: 0 0 16px; }
  input { font-size: 24px; width: 140px; text-align: center; letter-spacing: 6px; padding: 8px; border: 2px solid #ffd0e3; border-radius: 12px; }
  button { margin-top: 12px; font-size: 16px; padding: 8px 24px; border: 0; border-radius: 12px; background: #ff7eb3; color: #fff; cursor: pointer; }
  p { color: #b8336f; font-size: 14px; }
</style></head><body>
<h1>Umadle visitors</h1>
<form method="post"><input name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12" autofocus aria-label="PIN"><br><button>Open</button></form>
<?php if ($err): ?><p><?= htmlspecialchars($err) ?></p><?php endif ?>
</body></html>
<?php
  exit;
}

$days = [];
foreach (glob("$dir/days/*.txt") ?: [] as $file) {
  $ids = @file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
  if ($ids !== false) $days[basename($file, '.txt')] = array_fill_keys($ids, true);
}
$now = time();
$todayDay = gmdate('Y-m-d', $now);
$weekStart = gmdate('Y-m-d', $now - 6 * 86400);
$refsByDay = [];
foreach (glob("$dir/days/*.refs") ?: [] as $file) {
  $day = basename($file, '.refs');
  if ($day >= $weekStart)
    $refsByDay[$day] = array_count_values(@file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: []);
}
if (is_file("$dir/stats.db")) {
  try {
    $db = new PDO("sqlite:$dir/stats.db", null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout=5000');
    if ((int)$db->query('PRAGMA user_version')->fetchColumn()) {
      $rows = $db->prepare('SELECT h.day, h.id, r.src FROM daily_hits h
        LEFT JOIN daily_refs r ON h.day >= ? AND r.day = h.day AND r.id = h.id');
      $rows->execute([$weekStart]);
      while (($row = $rows->fetch(PDO::FETCH_NUM)) !== false) {
        [$day, $id, $src] = $row;
        if (isset($days[$day][$id])) continue; // Already attributed by the legacy .refs file.
        $days[$day][$id] = true;
        if ($src !== null) $refsByDay[$day][$src] = ($refsByDay[$day][$src] ?? 0) + 1;
      }
    }
  } catch (PDOException $e) {
    error_log('stats.php: ' . $e->getMessage());
  }
}
krsort($days);
// Visitors across a span: the same person on several days counts once.
$span = function ($n) use ($days, $now) {
  $from = gmdate('Y-m-d', $now - ($n - 1) * 86400);
  $ids = [];
  foreach ($days as $d => $list) if ($n === 0 || $d >= $from) $ids += $list;
  return count($ids);
};
$today = count($days[$todayDay] ?? []);
$max = max([1, ...array_values(array_map('count', $days))]);
$refToday = $refsByDay[$todayDay] ?? [];
$refWeek = [];
foreach ($refsByDay as $sources)
  foreach ($sources as $src => $count) $refWeek[$src] = ($refWeek[$src] ?? 0) + $count;
arsort($refWeek);
?><!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Umadle visitors</title>
<style>
  body { margin: 0 auto; max-width: 640px; padding: 24px 16px; font-family: system-ui, sans-serif; color: #333; background: #fff; }
  h1 { font-size: 20px; color: #e0559a; margin: 0 0 16px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; margin-bottom: 24px; }
  .tile { padding: 12px 14px; border-radius: 12px; background: #fff0f6; }
  .tile b { display: block; font-size: 28px; color: #b8336f; }
  .tile span { font-size: 13px; color: #666; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  td { padding: 4px 0; } td:first-child { width: 96px; color: #666; } td:last-child { width: 48px; text-align: right; }
  .bar { height: 12px; border-radius: 6px; background: #ff7eb3; }
  h2 { font-size: 15px; color: #b8336f; margin: 24px 0 8px; }
  .refs th { text-align: left; font-weight: 500; color: #666; font-size: 13px; }
  .refs td:first-child { width: auto; color: #333; } .refs td, .refs th:not(:first-child) { text-align: right; width: 64px; } .refs td:first-child, .refs th:first-child { text-align: left; }
  p { font-size: 12px; color: #888; }
</style></head><body>
<h1>Umadle unique visitors</h1>
<div class="tiles">
  <div class="tile"><b><?= $today ?></b><span>Today (UTC)</span></div>
  <div class="tile"><b><?= $span(7) ?></b><span>Last 7 days</span></div>
  <div class="tile"><b><?= $span(30) ?></b><span>Last 30 days</span></div>
  <div class="tile"><b><?= $span(0) ?></b><span>All time</span></div>
</div>
<h2>Where they came from</h2>
<table class="refs">
  <tr><th>Source</th><th>Today</th><th>7 days</th></tr>
<?php foreach (array_slice($refWeek, 0, 20, true) as $s => $n): ?>
  <tr><td><?= htmlspecialchars($s) ?></td><td><?= $refToday[$s] ?? 0 ?></td><td><?= $n ?></td></tr>
<?php endforeach ?>
<?php if (!$refWeek): ?><tr><td colspan="3">No sources logged yet.</td></tr><?php endif ?>
</table>
<h2>By day</h2>
<table>
<?php foreach (array_slice($days, 0, 60, true) as $d => $list): ?>
  <tr><td><?= htmlspecialchars($d) ?></td><td><div class="bar" style="width: <?= round(count($list) / $max * 100) ?>%"></div></td><td><?= count($list) ?></td></tr>
<?php endforeach ?>
</table>
<p>One visitor = one IP + browser combination. Counted when the page loads with JavaScript, so most bots are left out.
  Sources count each visitor once a day by referring site; Discord and many apps send none, so they show as direct (add ?v=name to a link you post to tag it; the page hides it from the address bar).</p>
</body></html>
