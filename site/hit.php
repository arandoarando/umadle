<?php
// Counts unique visitors per day and what they did, without cookies: the page pings this once a day, and once
// for each thing in STATS_ACTS (?a=). A visitor is kept only as a salted hash of IP + browser in the database
// outside the web root (see stats-lib.php).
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
require_once __DIR__ . '/stats-lib.php';
$ip = client_ip();
$id = substr(hash('sha256', $salt . $ip . $ua), 0, 16);
$day = gmdate('Y-m-d');

// Phone, tablet or computer, and the browser's first language, as totals only.
$device = preg_match('/iPad|Tablet|Android(?!.*Mobile)/i', $ua) ? 'tablet' : (preg_match('/Mobi|iPhone|iPod/i', $ua) ? 'phone' : 'computer');
$lang = preg_match('/^\s*([a-z]{2,3})\b/i', $_SERVER['HTTP_ACCEPT_LANGUAGE'] ?? '', $m) ? strtolower($m[1]) : 'unknown';
$acts = array_intersect(array_keys(STATS_ACTS), explode(',', is_string($_GET['a'] ?? null) ? $_GET['a'] : ''));

try {
  $db = stats_db($dir);
  stats_write($db, static function () use ($db, $day, $id, $device, $lang, $acts) {
    if (stats_visit($db, $day, $id)) {
      // Keep just the referring host or the campaign tag, without the rest of the URL.
      $r = is_string($_GET['r'] ?? null) ? trim($_GET['r']) : '';
      $host = parse_url($r, PHP_URL_HOST);
      $src = $host ? preg_replace('/^(www\.|m\.)/', '', strtolower($host)) : strtolower($r);
      $src = substr(preg_replace('/[^a-z0-9.\-_]/', '', $src), 0, 60);
      if ($src === '' || $src === 'umadle.me') $src = 'direct';
      stats_count($db, $day, "src:$src");
      stats_count($db, $day, "device:$device");
      stats_count($db, $day, "lang:$lang");
    }
    if ($acts) {
      $did = $db->prepare('INSERT OR IGNORE INTO day_acts VALUES (?, ?, ?)');
      foreach ($acts as $act) {
        $did->execute([$day, $id, $act]);
        if ($did->rowCount()) stats_count($db, $day, "act:$act");
      }
      if (!random_int(0, 199)) $db->prepare('DELETE FROM day_acts WHERE day < ?')->execute([$day]);
    }
  });
} catch (Throwable $e) {
  error_log('hit.php: ' . $e->getMessage());
}
