<?php
// Counts unique visitors per day, without cookies: the page pings this once per load, and each
// visitor is kept only as a salted hash of IP + browser in the database outside the web root.
http_response_code(204);
$ua = $_SERVER['HTTP_USER_AGENT'] ?? '';
if ($ua === '' || preg_match('/bot|crawl|spider|slurp|preview|headless|lighthouse/i', $ua)) exit;

$dir = dirname(__DIR__) . '/stats';
if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) exit;
if (!is_file("$dir/salt")) {
  $tmp = @tempnam($dir, '.salt-');
  if ($tmp !== false) {
    if (@file_put_contents($tmp, bin2hex(random_bytes(16))) === 32) @link($tmp, "$dir/salt");
    @unlink($tmp);
  }
}
$salt = @file_get_contents("$dir/salt");
if ($salt === false || $salt === '') exit;
require_once __DIR__ . '/client-ip.php';
$ip = client_ip();
$id = substr(hash('sha256', $salt . $ip . $ua), 0, 16);
$day = gmdate('Y-m-d');

try {
  $db = new PDO("sqlite:$dir/stats.db", null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
  $db->exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
  if (!(int)$db->query('PRAGMA user_version')->fetchColumn()) {
    $db->exec('BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS daily_hits (day TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (day, id));
      CREATE TABLE IF NOT EXISTS daily_refs (day TEXT NOT NULL, id TEXT NOT NULL, src TEXT NOT NULL, PRIMARY KEY (day, id));
      CREATE TABLE IF NOT EXISTS imported_hits (day TEXT PRIMARY KEY);
      PRAGMA user_version=1; COMMIT;');
  }
  $db->exec('BEGIN IMMEDIATE');
  $insert = $db->prepare('INSERT OR IGNORE INTO daily_hits VALUES (?, ?)');
  $import = $db->prepare('INSERT OR IGNORE INTO imported_hits VALUES (?)');
  $import->execute([$day]);
  // Index the pre-deploy visitors once, so a returning visitor keeps their original .refs attribution.
  $legacy = "$dir/days/$day.txt";
  if ($import->rowCount() && is_file($legacy)) {
    $ids = @file($legacy, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    if ($ids === false) throw new RuntimeException('Could not read legacy visitor IDs');
    foreach ($ids as $legacyId) $insert->execute([$day, $legacyId]);
  }
  $insert->execute([$day, $id]);
  if ($insert->rowCount()) {
    // Keep just the referring host or the campaign tag, without the rest of the URL.
    $r = is_string($_GET['r'] ?? null) ? trim($_GET['r']) : '';
    $host = parse_url($r, PHP_URL_HOST);
    $src = $host ? preg_replace('/^(www\.|m\.)/', '', strtolower($host)) : strtolower($r);
    $src = substr(preg_replace('/[^a-z0-9.\-_]/', '', $src), 0, 60);
    if ($src === '' || $src === 'umadle.me') $src = 'direct';
    $db->prepare('INSERT INTO daily_refs VALUES (?, ?, ?)')->execute([$day, $id, $src]);
  }
  $db->exec('COMMIT');
} catch (Throwable $e) {
  error_log('hit.php: ' . $e->getMessage());
}
