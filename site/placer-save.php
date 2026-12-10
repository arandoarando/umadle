<?php
// Placements from the online stage placer (placer.html#k=<key> on umadle.me): someone places her on the
// maps in ~/placer-maps, and each save is kept in ~/placer-submissions/<map>/ (outside the web root, so
// deploys leave it alone) for tools/fetch_placements.sh to pull into Maps/<map>/stage.json.
//
//   ~/placer-submissions/key            the link's key, one line, put there by hand. No file: saving is off.
//   ~/placer-submissions/<map>/latest.json            the last save for that map
//   ~/placer-submissions/<map>/<YYYYmmdd-His>.json    every save, kept (at most KEEP a map)
//
//   GET  placer-save.php?a=load&map=<id>  -> the last save for that map, or 404
//   POST placer-save.php?a=save&map=<id>  body: the stage.json  -> { ok, path }
// Both with the key in an X-Placer-Key header.
// A map is any <id>.glb in ~/placer-maps.
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');

const MAX_BODY = 64 << 10;
const KEEP = 200;
$home = dirname(__DIR__);
$dir = "$home/placer-submissions";

function out(int $code, array $body): void {
  http_response_code($code);
  echo json_encode($body, JSON_UNESCAPED_SLASHES);
  exit;
}

$key = is_file("$dir/key") ? trim((string) file_get_contents("$dir/key")) : '';
if ($key === '') out(503, ['error' => 'saving is off']);
$given = (string) ($_SERVER['HTTP_X_PLACER_KEY'] ?? ''); // a header only, so it stays out of access logs
if (!hash_equals($key, $given)) out(403, ['error' => 'wrong key']);

$map = (string) ($_GET['map'] ?? '');
if (!preg_match('/^[a-z0-9][a-z0-9-]{0,63}$/', $map) || !is_file("$home/placer-maps/$map.glb")) out(404, ['error' => 'no such map']);
$mapDir = "$dir/$map";
$a = $_GET['a'] ?? '';

if ($a === 'load' && $_SERVER['REQUEST_METHOD'] === 'GET') {
  if (!is_file("$mapDir/latest.json")) out(404, ['error' => 'nothing saved yet']);
  readfile("$mapDir/latest.json");
  exit;
}

if ($a === 'save' && $_SERVER['REQUEST_METHOD'] === 'POST') {
  $raw = file_get_contents('php://input', false, null, 0, MAX_BODY + 1);
  if ($raw === false || strlen($raw) > MAX_BODY) out(413, ['error' => 'too big']);
  $j = json_decode($raw, true);
  if (!is_array($j) || !is_array($j['spot'] ?? null) || count($j['spot']) !== 3) out(400, ['error' => 'not a stage.json']);
  $j['savedAt'] = gmdate('c');
  $text = json_encode($j, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
  if (!is_dir($mapDir) && !@mkdir($mapDir, 0700, true)) out(500, ['error' => "can't store it"]);
  $stamp = gmdate('Ymd-His');
  foreach (["$stamp.json", 'latest.json'] as $name) {
    $tmp = "$mapDir/.$name." . bin2hex(random_bytes(4));
    if (file_put_contents($tmp, $text) === false || !rename($tmp, "$mapDir/$name")) { @unlink($tmp); out(500, ['error' => "can't store it"]); }
  }
  $old = glob("$mapDir/2*.json") ?: [];
  sort($old);
  foreach (array_slice($old, 0, max(0, count($old) - KEEP)) as $f) @unlink($f);
  out(200, ['ok' => true, 'path' => "$map/$stamp.json"]);
}

out(400, ['error' => 'unknown request']);
