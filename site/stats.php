<?php
// How many people visit and what they do (stats-lib.php says where the numbers come from). Opens with the key in ../stats/key (?k=), or with
// the PIN whose password_hash is in ../stats/pin, which leaves a 30-day cookie. Wrong PINs are capped.
require_once __DIR__ . '/stats-lib.php';
$dir = dirname(__DIR__) . '/stats';
// Both screens' <head>: the site's own look, with the light or dark the visitor picked there.
$page_head = static function (string $title): void { ?><!doctype html>
<html lang="en" class="songs-page"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title><?= $title ?></title>
<link rel="icon" href="icons/favicon-64.png" type="image/png" sizes="64x64">
<link rel="stylesheet" href="./style.css?v=<?= @filemtime(__DIR__ . '/style.css') ?>">
<script>try { document.documentElement.dataset.theme = localStorage.getItem("uma-theme") ?? "light"; } catch {}</script>
<?php };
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
    // REMOTE_ADDR is a Cloudflare edge on umadle.me, shared by many visitors: client_ip() is the visitor.
    require_once __DIR__ . '/client-ip.php';
    $ip = client_ip();
    $hour = gmdate('Y-m-d-H');
    $lf = @fopen("$dir/pin-fails.json", 'c+');
    if (!$lf || !flock($lf, LOCK_EX)) { http_response_code(503); exit; }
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
  $page_head('Umadle stats');
?><style>
  main { max-width: 320px !important; text-align: center; }
  form { display: grid; gap: 10px; justify-items: center; }
  .songs-page form input { width: 160px; text-align: center; font-size: 22px; letter-spacing: 6px; }
  form button { min-height: 40px; padding: 0 22px; border: 0; border-radius: 999px; background: var(--accent-pill); color: #fff; font: 700 15px var(--display); cursor: pointer; }
</style></head><body>
<main><h1>Umadle stats</h1>
<section><form method="post"><input name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12" autofocus aria-label="PIN"><button>Open</button>
<?php if ($err): ?><p role="alert"><?= htmlspecialchars($err) ?></p><?php endif ?>
</form></section></main>
</body></html>
<?php
  exit;
}

$now = time();
$ago = static fn(int $n): string => gmdate('Y-m-d', $now - $n * 86400);
$today = $ago(0);
$counts = $sources = [];   // [what => [day => n]], [name => [today, last 7 days]]
$week = $month = $ever = 0; // different people over 7 days, 30 days and all time
try {
  $db = stats_db($dir);
  $all = static function (string $sql, array $params = []) use ($db): array {
    $q = $db->prepare($sql);
    $q->execute($params);
    return $q->fetchAll(PDO::FETCH_NUM);
  };
  $from = [];
  foreach ($all('SELECT what, day, n FROM daily_counts') as [$what, $day, $n])
    if (str_starts_with($what, 'src:')) { if ($day >= $ago(6)) $from[substr($what, 4)][$day] = (int)$n; } else $counts[$what][$day] = (int)$n;
  [[$week]] = $all('SELECT COUNT(*) FROM visitors WHERE last >= ?', [$ago(6)]);
  [[$month]] = $all('SELECT COUNT(*) FROM visitors WHERE last >= ?', [$ago(29)]);
  [[$ever]] = $all('SELECT COUNT(*) FROM visitors');
  // Sites with several addresses (google.co.jp, l.facebook.com, an app's own name) are one row.
  $names = ['/^direct$/' => 'Direct or unknown', '/(^|\.)google\.|googlequicksearchbox/' => 'Google', '/^t\.co$|(^|\.)(twitter|x)\.com$|twitter/' => 'X (Twitter)',
    '/facebook|^fb/' => 'Facebook', '/instagram/' => 'Instagram', '/discord/' => 'Discord', '/(^|\.)bing\.|^bing/' => 'Bing', '/duckduckgo/' => 'DuckDuckGo',
    '/reddit/' => 'Reddit', '/youtube|^youtu\.be$/' => 'YouTube', '/tiktok/' => 'TikTok', '/yahoo/' => 'Yahoo', '/yandex/' => 'Yandex', '/bsky|bluesky/' => 'Bluesky'];
  foreach ($from as $src => $days) {
    $src = (string)$src;
    [$d, $w] = [$days[$today] ?? 0, array_sum($days)];
    $name = $src;
    foreach ($names as $match => $as) if (preg_match($match, $src)) { $name = $as; break; }
    $sources[$name] = [($sources[$name][0] ?? 0) + $d, ($sources[$name][1] ?? 0) + $w];
  }
  uasort($sources, static fn($a, $b) => $b[1] <=> $a[1]);
} catch (Throwable $e) {
  error_log('stats.php: ' . $e->getMessage());
}
// The last two weeks of rolls are still in sync.php's own database.
$accounts = dirname(__DIR__) . '/accounts';
if (is_file("$accounts/daily.db")) {
  try {
    $daily = new PDO("sqlite:$accounts/daily.db", null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $daily->exec('PRAGMA busy_timeout=5000');
    foreach (stats_rolls($daily) as $day => [$rolls, $rerolls]) [$counts['rolls'][$day], $counts['rerolls'][$day]] = [$rolls, $rerolls];
  } catch (Throwable $e) {
    error_log('stats.php: ' . $e->getMessage());
  }
}
$members = count(glob("$accounts/users/*.json") ?: []);

// What's counted from the day it was added: that first day isn't a whole one, so averages leave it out, and
// before it there's nothing to show (null) rather than a 0.
$firsts = array_map('array_key_first', array_filter($counts, static fn($k) => str_starts_with($k, 'act:'), ARRAY_FILTER_USE_KEY));
$actsSince = $firsts ? min($firsts) : '9999';
$on = static function (string $what, string $day) use ($counts, $actsSince, $today): ?int {
  if (isset($counts[$what][$day])) return $counts[$what][$day];
  if (str_starts_with($what, 'act:')) return $day >= $actsSince && $day <= $today ? 0 : null;
  return null;
};
// A usual day: the mean of the seven whole days before today.
$usual = static function (string $what) use ($on, $ago, $actsSince): ?float {
  $n = [];
  for ($i = 1; $i <= 7; $i++) if (!(str_starts_with($what, 'act:') && $ago($i) === $actsSince) && ($v = $on($what, $ago($i))) !== null) $n[] = $v;
  return $n ? array_sum($n) / count($n) : null;
};
$num = static fn($n): string => $n === null ? '–' : number_format($n);
$pct = static fn($n, $of): string => $n === null || !$of ? '–' : (($p = $n / $of * 100) > 0 && $p < 1 ? '<1%' : round($p) . '%');
// The last seven days' totals of one kind ("device:", "lang:"), biggest first.
$split = static function (string $kind) use ($counts, $ago): array {
  $out = [];
  foreach ($counts as $what => $days)
    if (str_starts_with($what, $kind))
      foreach ($days as $day => $n) if ($day >= $ago(6)) $out[substr($what, strlen($kind))] = ($out[substr($what, strlen($kind))] ?? 0) + $n;
  arsort($out);
  return $out;
};
$cards = ['visitors' => 'Visitors', 'rolls' => 'Daily rolls', 'act:free' => 'Free mode', 'act:studio' => 'Studio'];
$doing = ['rolls' => 'Rolled their daily uma', 'rerolls' => 'Rerolled'];
foreach (STATS_ACTS as $act => $name) $doing["act:$act"] = $name;
$series = [];
for ($i = 89; $i >= 0; $i--) $series[] = [$ago($i), ...array_map(static fn($what) => $on($what, $ago($i)), array_keys($cards))];
// How many of the visitors did it, over the same days as its average.
$share = static function (string $what) use ($on, $ago, $actsSince): ?float {
  $n = $of = 0;
  for ($i = 1; $i <= 7; $i++) {
    if (str_starts_with($what, 'act:') && $ago($i) === $actsSince || ($v = $on($what, $ago($i))) === null || !($all = $on('visitors', $ago($i)))) continue;
    $n += $v;
    $of += $all;
  }
  return $of ? $n / $of : null;
};
$newToday = $on('new', $today);
$page_head('Umadle stats');
?><style>
  .songs-page main { max-width: 860px; }
  .songs-page main > section, .pair > section { margin-top: 14px; }
  .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 0 14px; align-items: start; }
  .pair > section { padding: 15px 17px 18px; border-radius: 23px; background: color-mix(in srgb, var(--bg) 95%, #af8cce); box-shadow: 0 14px 42px #50224e2b, 0 2px 6px #50224e12, inset 0 0 0 1px var(--page-edge); }
  [data-theme=dark] .pair > section { background: #211e29; box-shadow: 0 14px 42px #0806108a, 0 2px 6px #08061033, inset 0 0 0 1px var(--page-edge); }
  .pair h2 { margin: 0; font-size: 19px; color: var(--strong); }
  .cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
  .cards button { display: grid; justify-items: start; padding: 10px 13px 11px; border: 0; border-radius: 15px; background: none; color: var(--soft); font: 500 13px/1.4 system-ui, sans-serif; text-align: left; cursor: pointer; box-shadow: inset 0 0 0 1px var(--page-edge); }
  .cards button:hover { background: var(--page-tint); }
  .cards button[aria-pressed=true] { background: var(--page-tint); box-shadow: inset 0 0 0 2px var(--accent); }
  .cards b { color: var(--text); font: 700 29px/1.15 var(--display); }
  .cards strong { color: var(--strong); font: 700 14px/1.4 var(--display); }
  .chart-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 18px 0 10px; }
  .songs-page .chart-top h2 { margin: 0; font-size: 16px; color: var(--strong); }
  .range { display: flex; padding: 3px; border-radius: 999px; background: var(--page-tint); }
  .range button { min-height: 28px; padding: 0 12px; border: 0; border-radius: 999px; background: none; color: var(--soft); font: 600 13px system-ui, sans-serif; cursor: pointer; }
  .range button[aria-pressed=true] { background: var(--accent-pill); color: #fff; }
  .plot { position: relative; height: 210px; margin: 8px 0 34px 46px; border-radius: 4px; outline-offset: 6px; }
  .plot .line { position: absolute; left: 0; right: 0; height: 1px; background: var(--border); }
  .plot .line span { position: absolute; right: calc(100% + 8px); transform: translateY(-50%); color: var(--soft); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .bars { position: absolute; inset: 0; display: flex; }
  .bars > i { position: relative; flex: 1; min-width: 0; }
  .bars > i::before { content: ""; position: absolute; bottom: 0; left: 50%; width: min(26px, calc(100% - 2px)); height: var(--h); transform: translateX(-50%); border-radius: 4px 4px 0 0; background: var(--accent); }
  .bars > i.now::before { opacity: .5; }
  .bars > i.at { background: var(--page-tint); }
  .bars > i > small { position: absolute; top: calc(100% + 5px); left: 50%; transform: translateX(-50%); color: var(--soft); font: 12px system-ui, sans-serif; white-space: nowrap; }
  .peek { position: absolute; bottom: calc(100% + 4px); z-index: 1; padding: 5px 10px; border-radius: 10px; background: var(--text); color: var(--bg); font-size: 13px; white-space: nowrap; pointer-events: none; transform: translateX(-50%); }
  .none { position: absolute; inset: 0; display: grid; place-items: center; color: var(--soft); }
  table { width: 100%; margin-top: 8px; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
  th, td { padding: 6px 0 6px 12px; text-align: right; white-space: nowrap; }
  th:first-child, td:first-child { padding-left: 0; text-align: left; white-space: normal; font-weight: 400; }
  thead th { color: var(--soft); font-size: 13px; font-weight: 500; }
  tbody tr { border-top: 1px solid var(--border); }
  summary { color: var(--strong); font: 700 16px var(--display); cursor: pointer; }
  .days { max-height: 420px; overflow: auto; }
  .days thead th { position: sticky; top: 0; background: color-mix(in srgb, var(--bg) 95%, #af8cce); }
  [data-theme=dark] .days thead th { background: #211e29; }
  @media (max-width: 620px) {
    .cards { grid-template-columns: 1fr 1fr; }
    .cards b { font-size: 25px; }
    .wide { display: none; }
  }
</style></head><body>
<header class="page-top"><a href="./"><img src="icons/favicon-64.png" alt="">Back to Umadle</a></header>
<main>
<h1>Umadle stats</h1>
<section aria-label="Every day">
  <div class="cards">
<?php $i = 0; foreach ($cards as $what => $name): $n = $on($what, $today); ?>
    <button type="button" aria-pressed="<?= $i ? 'false' : 'true' ?>" data-series="<?= ++$i ?>"><strong><?= $name ?></strong><b><?= $num($n) ?></b><span>Yesterday <?= $num($on($what, $ago(1))) ?></span><span>Average <?= $num(($u = $usual($what)) === null ? null : round($u)) ?></span></button>
<?php endforeach ?>
  </div>
  <div class="chart-top"><h2></h2><div class="range"><button type="button" aria-pressed="false" data-days="14">14 days</button><button type="button" aria-pressed="true" data-days="30">30 days</button><button type="button" aria-pressed="false" data-days="90">90 days</button></div></div>
  <div class="plot" tabindex="0" role="img"></div>
  <details><summary>Every day as a table</summary><div class="days"><table>
    <thead><tr><th scope="col">Day</th><?php foreach ($cards as $name): ?><th scope="col"><?= $name ?></th><?php endforeach ?></tr></thead><tbody>
<?php foreach (array_reverse($series) as $row): if ($row[1] === null) continue; ?>
    <tr><td><?= $row[0] ?></td><?php foreach (array_slice($row, 1) as $n): ?><td><?= $num($n) ?></td><?php endforeach ?></tr>
<?php endforeach ?>
  </tbody></table></div></details>
</section>
<section>
  <h2>What visitors do</h2>
  <table>
    <thead><tr><th scope="col"></th><th scope="col">Today</th><th scope="col" class="wide">Yesterday</th><th scope="col">Average</th><th scope="col">Of visitors</th></tr></thead><tbody>
<?php foreach ($doing as $what => $name): $u = $usual($what); ?>
    <tr><th scope="row"><?= $name ?></th><td><?= $num($on($what, $today)) ?></td><td class="wide"><?= $num($on($what, $ago(1))) ?></td><td><?= $num($u === null ? null : round($u)) ?></td><td><?= ($k = $share($what)) === null ? $pct($on($what, $today), $on('visitors', $today)) : $pct($k, 1) ?></td></tr>
<?php endforeach ?>
  </tbody></table>
</section>
<div class="pair">
<section>
  <h2>Where they come from</h2>
  <table>
    <thead><tr><th scope="col"></th><th scope="col">Today</th><th scope="col">7 days</th></tr></thead><tbody>
<?php foreach (array_slice($sources, 0, 10, true) as $name => [$d, $w]): ?>
    <tr><th scope="row"><?= htmlspecialchars($name) ?></th><td><?= $num($d) ?></td><td><?= $num($w) ?></td></tr>
<?php endforeach; if (count($sources) > 10): $rest = array_slice($sources, 10); ?>
    <tr><th scope="row">Other sites</th><td><?= $num(array_sum(array_column($rest, 0))) ?></td><td><?= $num(array_sum(array_column($rest, 1))) ?></td></tr>
<?php endif ?>
  </tbody></table>
</section>
<section>
  <h2>Who they are</h2>
  <table><tbody>
    <tr><th scope="row">New today</th><td><?= $num($newToday) ?></td><td><?= $pct($newToday, $on('visitors', $today)) ?></td></tr>
    <tr><th scope="row">Different visitors, 7 days</th><td><?= $num($week) ?></td><td></td></tr>
    <tr><th scope="row">Different visitors, 30 days</th><td><?= $num($month) ?></td><td></td></tr>
    <tr><th scope="row">Different visitors, all time</th><td><?= $num($ever) ?></td><td></td></tr>
    <tr><th scope="row">Synced with Discord, all time</th><td><?= $num($members) ?></td><td></td></tr>
  </tbody></table>
  <table>
    <thead><tr><th scope="col"></th><th scope="col">7 days</th><th scope="col"></th></tr></thead><tbody>
<?php foreach (['device:' => ['phone' => 'On a phone', 'computer' => 'On a computer', 'tablet' => 'On a tablet'], 'lang:' => null] as $kind => $labels):
  $parts = $split($kind); $sum = array_sum($parts);
  foreach (array_slice($parts, 0, 6, true) as $key => $n): ?>
    <tr><th scope="row"<?= $labels ? '' : ' data-lang="' . htmlspecialchars($key) . '"' ?>><?= htmlspecialchars($labels[$key] ?? $key) ?></th><td><?= $num($n) ?></td><td><?= $pct($n, $sum) ?></td></tr>
<?php endforeach; endforeach ?>
  </tbody></table>
</section>
</div>
</main>
<script>
const DAYS = <?= json_encode($series) ?>, NAMES = <?= json_encode(['', ...array_values($cards)]) ?>, TODAY = "<?= $today ?>";
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const plot = $(".plot"), number = n => n.toLocaleString("en");
const date = (d, how = { day: "numeric", month: "short" }) => new Date(d + "T00:00Z").toLocaleDateString("en-GB", { ...how, timeZone: "UTC" });
let series = 1, range = 30, at = -1, shown = [];

function draw() {
  shown = DAYS.slice(-range);
  // Days from before anyone was counted don't take up room.
  while (shown.length > 14 && shown[0][series] === null) shown.shift();
  const values = shown.map(d => d[series]), top = Math.max(0, ...values), known = values.some(v => v !== null);
  // Round steps: 1, 2 or 5 times a power of ten, three to five of them.
  const rough = Math.max(1, top / 4), power = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 5, 10].find(k => k * power >= rough) * power;
  const max = Math.max(step, Math.ceil(top / step) * step), every = Math.ceil(shown.length / (plot.clientWidth / 64));
  $(".chart-top h2").textContent = `${NAMES[series]} a day`;
  plot.setAttribute("aria-label", known ? `${NAMES[series]} a day. The table below has every day.` : "Nothing counted yet");
  const lines = [];
  for (let v = 0; v <= max; v += step) lines.push(`<div class="line" style="bottom:${v / max * 100}%"><span>${number(v)}</span></div>`);
  plot.innerHTML = known ? lines.join("") + `<div class="bars">${shown.map((d, i) =>
    `<i${d[0] === TODAY ? ' class="now"' : ""} style="--h:${(d[series] ?? 0) / max * 100}%">${(shown.length - 1 - i) % every ? "" : `<small>${date(d[0])}</small>`}</i>`).join("")}</div><div class="peek" hidden></div>`
    : `<p class="none">Nothing counted yet</p>`;
  at = -1;
}
function point(i) {
  const bars = [...plot.querySelectorAll(".bars > i")], tip = plot.querySelector(".peek");
  if (!tip) return;
  bars[at]?.classList.remove("at");
  at = i;
  tip.hidden = !bars[i];
  if (!bars[i]) return;
  bars[i].classList.add("at");
  const [d] = shown[i], n = shown[i][series];
  tip.textContent = `${date(d, { weekday: "short", day: "numeric", month: "short" })}: ${n === null ? "not counted" : number(n)}${d === TODAY ? " so far" : ""}`;
  const half = tip.offsetWidth / 2, x = bars[i].offsetLeft + bars[i].offsetWidth / 2;
  tip.style.left = `${Math.min(plot.clientWidth - half, Math.max(half, x))}px`;
}
plot.onpointermove = plot.onpointerdown = e => { const box = plot.getBoundingClientRect(); point(Math.max(0, Math.min(shown.length - 1, Math.floor((e.clientX - box.left) / box.width * shown.length)))); };
plot.onpointerleave = plot.onblur = () => point(-1);
plot.onkeydown = e => {
  const to = { ArrowLeft: at < 0 ? shown.length - 1 : at - 1, ArrowRight: at + 1, Home: 0, End: shown.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  point(Math.max(0, Math.min(shown.length - 1, to)));
};
const pick = (buttons, set) => buttons.forEach(b => b.onclick = () => { buttons.forEach(o => o.setAttribute("aria-pressed", o === b)); set(b); draw(); });
pick($$(".cards button"), b => series = +b.dataset.series);
pick($$(".range button"), b => range = +b.dataset.days);
const languages = new Intl.DisplayNames(["en"], { type: "language" });
$$("[data-lang]").forEach(th => { try { th.textContent = languages.of(th.dataset.lang); } catch {} if (th.dataset.lang === "unknown") th.textContent = "Unknown language"; });
addEventListener("resize", draw);
draw();
</script>
</body></html>
