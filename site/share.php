<?php
// Share links' embeds (umadle.me only, as arando.uk has no PHP). Chat apps read a link's meta tags
// without running the page, so for ?s=<token> index.php serves index.html with tags for that roll:
// a small card of her outfit (summary, not the large image, so the embed stays compact), the
// outfit, song and score. The token is decoded as index.html's decodeShare/resolveShare do, and
// the score is scoreRoll's. Opened as share.php?card=<outfit id>, this draws that card: the
// backdrop from tools/share_card.py with her outfit thumbnail on it, kept in ../share-cards.
//
// A link can also have an embed video (Discord plays it inline): the sharer's browser films her
// dancing (index.html's embedVideo) and uploads it here before copying the link, as only the
// browser has her. Each link has its own (its &e=, which only the sharer's browser can upload to:
// see embed_id), kept in ../share-videos/v<VIDEO_VERSION>-<token>-<e>.mp4, and then its embed carries og:video tags pointing at it, plus a Discord component
// embed so the uma, song and score still show over the video (Discord hides a video's description).
// Usually it's there before Share's pressed: daily rolls are queued as they're rolled, and the renderer
// on the home server (tools/render-worker) takes them, films them in headless Chrome and uploads
// them (see the renderer's part below). The sharer's browser films it itself if it isn't.
//   GET  share.php?video=<token>&have  -> { have, queued, rendering, worker: bool, progress, elapsed }
//   POST share.php?video=<token>&queue -> the same, after queueing it for the renderer
//   POST share.php?video=<token>&k=<key> (the mp4 as the body) -> { have: true }; the link's &e= is
//                                         made from the key (embed_id_of), so only its sharer can upload it
//   GET  share.php?video=<token>       -> the mp4 (with Range support, for seeking)
//   GET  share.php/video/<token>.mp4   -> the same, at the URL embeds gave before they pointed at
//                                         the file itself (/share-videos/, see share_page)
// The server can't see what's in a video, so uploads are held to what the browser makes (an mp4
// of at most MAX_VIDEO_SECONDS, VIDEO_SIZE square, under MAX_VIDEO_BYTES) for a link to a roll
// that's on the site, a few per hour and per day per visitor and a cap per day overall; the oldest videos go once
// they add up to VIDEO_STORE_BYTES, leaving those links with the still card.

require_once __DIR__ . '/client-ip.php';

const SHARE_KEY = 0x2f6b8d1c;
const CARD_VERSION = 1; // bump when share-card-bg.png or the layout changes, so new cards are drawn
const CARD_SIZE = 400, UMA_HEIGHT = 372, UMA_BOTTOM = 396; // as in tools/share_card.py

// Math.imul, on unsigned 32-bit values (PHP's ints would overflow into floats).
function imul32(int $a, int $b): int {
  return ((($a & 0xffff) * $b) + (((($a >> 16) * $b) & 0xffff) << 16)) & 0xffffffff;
}
function mix32(int $h): int {
  $h = imul32($h ^ ($h >> 16), 0x7feb352d);
  $h = imul32($h ^ ($h >> 15), 0x846ca68b);
  return ($h ^ ($h >> 16)) & 0xffffffff;
}
// FNV-1a over the name's UTF-16 code units, as JavaScript's charCodeAt sees it.
function share_id(string $name, int $bits): int {
  $h = 0x811c9dc5;
  foreach (unpack('v*', mb_convert_encoding($name, 'UTF-16LE', 'UTF-8')) as $unit) $h = imul32($h ^ $unit, 0x01000193);
  return mix32($h ^ SHARE_KEY) >> (32 - $bits);
}
function share_check(array $bytes): array {
  $h = SHARE_KEY;
  foreach ($bytes as $b) $h = mix32(($h + $b) & 0xffffffff);
  return [$h >> 16 & 255, $h >> 8 & 255, $h & 255];
}
function share_scramble(array $check, array $bytes): array {
  $h = mix32(SHARE_KEY ^ ($check[0] << 16 | $check[1] << 8 | $check[2]));
  return array_map(function ($b) use (&$h) { $h = mix32(($h + 0x9e3779b9) & 0xffffffff); return $b ^ ($h & 255); }, $bytes);
}
function decode_share(string $token): ?array {
  if (!preg_match('/^[\w-]{16}$/', $token)) return null;
  $raw = array_values(unpack('C*', base64_decode(strtr($token, '-_', '+/'))));
  $check = array_slice($raw, 0, 3);
  $b = share_scramble($check, array_slice($raw, 3));
  if (share_check($b) !== $check) return null;
  if (($b[8] & 7) > 5 || ($b[8] >> 3 & 7) > 5) return null;
  return ['outfit' => $b[0] << 16 | $b[1] << 8 | $b[2], 'dance' => $b[3] << 8 | $b[4], 'song' => $b[5] << 16 | $b[6] << 8 | $b[7],
          'free' => (bool)($b[8] & 128)];
}

function site_json(string $file) {
  static $cache = [];
  if (!array_key_exists($file, $cache)) $cache[$file] = json_decode((string)file_get_contents(__DIR__ . "/$file"), true);
  return $cache[$file];
}
function site_origin(): string {
  $host = $_SERVER['HTTP_HOST'] ?? 'umadle.me';
  return 'https://' . (preg_match('/^[a-z0-9.-]+(?::\d+)?$/i', $host) ? $host : 'umadle.me');
}
// A song's current file name: saved rolls and old links can name one renamed since (manifest.json's
// `renamed`, from tools/song-renames.json). index.html's songNow() matches.
function song_now($song) {
  $renamed = site_json('manifest.json')['renamed'] ?? [];
  return is_string($song) && is_string($renamed[$song] ?? null) ? $renamed[$song] : $song;
}
function find_by_id(array $names, int $bits, int $id): ?string {
  foreach ($names as $name) if (share_id($name, $bits) === $id) return $name;
  return null;
}
function dances(): array { return array_values(array_filter(site_json('anims/index.json'), fn($a) => str_ends_with($a, '_loop'))); }
function resolve_share(array $r): ?array {
  $outfit = find_by_id(site_json('models/index.json'), 24, $r['outfit']);
  if ($outfit === null && !empty($r['free'])) {
    $tall = site_json('tall/index.json');
    if (is_array($tall)) $outfit = find_by_id($tall, 24, $r['outfit']);
  }
  $roll = ['outfit' => $outfit,
           'dance' => find_by_id(dances(), 16, $r['dance']),
           'song' => find_by_id(site_json('manifest.json')['music'], 24, $r['song'])
                     ?? song_now(find_by_id(array_keys(site_json('manifest.json')['renamed'] ?? []), 24, $r['song']))];
  return in_array(null, $roll, true) ? null : $roll;
}

// DJB2 over UTF-8 bytes, as used by build.mjs.
function score_bucket(string $song): string {
  $h = 5381;
  $len = strlen($song);
  for ($i = 0; $i < $len; $i++) $h = ((($h << 5) + $h) + ord($song[$i])) & 0x7fffffff;
  return sprintf('%02d', $h & 63);
}

// scoreRoll's total, its parts (name => [points, out of], named as the page's breakdown names
// them) and rankOf's label, or null if the table doesn't know the roll.
function score_roll(array $roll): ?array {
  static $table = null, $danceIndex = [], $split = false, $buckets = [];
  if ($table === null) {
    $meta = is_file(__DIR__ . '/scores/meta.json') ? site_json('scores/meta.json') : null;
    $split = ($meta['buckets'] ?? null) === 64;
    $table = ($split ? $meta : site_json('score-table.json')) ?? [];
    foreach ($table['dances'] ?? [] as $i => $dance) $danceIndex[$dance['name']] ??= $i;
  }
  $t = $table;
  $d = $danceIndex[$roll['dance']] ?? null;
  $uma = $t['outfits'][$roll['outfit']] ?? null;
  if ($d === null || $uma === null) return null;
  $song = song_now($roll['song']);
  if ($split) {
    $bucket = score_bucket($song);
    if (!array_key_exists($bucket, $buckets)) {
      // Decoded PHP arrays are much larger than their JSON. Keep the request cache bounded.
      if (count($buckets) >= 4) unset($buckets[array_key_first($buckets)]);
      $buckets[$bucket] = json_decode((string)@file_get_contents(__DIR__ . "/scores/b$bucket.json"), true);
    }
    $s = $buckets[$bucket][$song] ?? null;
  } else {
    $s = $t['songs'][$song] ?? null;
  }
  if (!$s) return null;
  $w = $t['weights'];
  $parts = ['Uma' => [$uma, $w['uma']], 'Song' => [$s['song'], $w['song']],
            'Style match' => [$s['style'][$d], $w['combo']], 'Tempo match' => [$s['tempo'][$d], $w['bpm']]];
  // v12+: does the dance suit her personality (tools/score.py persona_points, index.html personaPart)?
  if (isset($w['persona'])) {
    $tags = $t['personas'][explode(' ', $roll['outfit'])[0]] ?? [];
    $styles = $t['dances'][$d]['styles'] ?? [];
    $pts = $t['personaPts'];
    $k = count($pts) - 1; // v16+: a style close to one of hers (personaNear) is part credit
    if (isset($tags[0]) && in_array($tags[0], $styles, true)) $k = 0;
    elseif (isset($tags[1]) && in_array($tags[1], $styles, true)) $k = 1;
    elseif (count($pts) > 3) foreach ($tags as $tag) if (array_intersect($t['personaNear'][$tag] ?? [], $styles)) { $k = 2; break; }
    $parts['Personality'] = [$pts[$k], $w['persona']];
  }
  $total = array_sum(array_column($parts, 0));
  $above = $t['above'];
  $top = $above[$total] / 1e6;
  $bottom = 1 - ($total < 1000 ? $above[$total + 1] / 1e6 : 0);
  $fmt = fn($p) => $p < 0.001 ? sprintf('%.2f%%', max($p * 100, 0.01))
                 : ($p < 0.01 ? sprintf('%.1f%%', $p * 100) : max(1, round($p * 100)) . '%');
  return ['total' => $total, 'parts' => $parts, 'label' => $top <= $bottom ? 'Top ' . $fmt($top) : 'Bottom ' . $fmt($bottom)];
}

// Who shared it (?by=, from their account's name), cleaned as account.js's cleanName: no control
// characters or text-direction overrides, spaces collapsed, at most 24 characters. "" if none.
function clean_name($name): string {
  if (!is_string($name) || !mb_check_encoding($name, 'UTF-8')) return '';
  if (class_exists('Normalizer')) $name = Normalizer::normalize($name, Normalizer::FORM_C) ?: $name;
  $name = preg_replace('/[\p{Cc}\x{202A}-\x{202E}\x{2066}-\x{2069}]/u', '', $name);
  $name = trim(preg_replace('/\s+/u', ' ', $name));
  return trim(mb_substr($name, 0, 24));
}

// A friend invite (?friend=<code>, from the Friends tab's Copy invite link): the embed says who
// wants to add you, by the name saved with that code's history (sync.php keeps them in
// ../accounts). Tags for it, or null if the code isn't anyone's.
function invite_tags($code): ?array {
  if (!is_string($code)) return null;
  $code = strtoupper(preg_replace('/[\s-]+/', '', $code));
  if (!preg_match('/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/', $code)) return null;
  $dir = dirname(__DIR__) . '/accounts';
  $user = trim((string)@file_get_contents("$dir/codes/$code"));
  if (!preg_match('/^[0-9a-f]{64}$/', $user)) return null;
  $history = json_decode(@file_get_contents("$dir/users/$user.json") ?: 'null', true);
  if (!is_array($history)) return null;
  $name = clean_name($history['name'] ?? '');
  $origin = site_origin();
  $tags = [
    'og:url' => "$origin/?friend=$code",
    'og:title' => ($name === '' ? 'Someone' : $name) . ' wants to add you on Umadle!',
    'og:description' => "Open the link to become friends, then see each other's daily uma rolls and streaks.",
  ];
  return $tags + ['twitter:title' => $tags['og:title'], 'twitter:description' => $tags['og:description']];
}

// index.html, with the embed tags for ?s=<token> when it names a roll that's still on the site,
// or for ?friend=<code> when it's someone's friend code.
function share_page(): string {
  $html = file_get_contents(__DIR__ . '/index.html');
  $r = isset($_GET['s']) && is_string($_GET['s']) ? decode_share($_GET['s']) : null;
  $roll = $r ? resolve_share($r) : null;
  if (!$roll) return ($invite = invite_tags($_GET['friend'] ?? null)) ? with_tags($html, $invite) : $html;

  if (preg_match('/^\d+ (.+?) - (.+)$/u', $roll['outfit'], $m)) [, $name, $outfit] = $m;
  else [$name, $outfit] = [$roll['outfit'], ''];
  if ($roll['outfit'] === '1002 Silence Suzuka - Silent Innocence') $outfit = 'Innocent Silence';
  $isFree = !empty($r['free']) || ($_GET['mode'] ?? '') === 'free';
  $stageName = '';
  if ($isFree && is_string($_GET['stage'] ?? null) && $_GET['stage'] !== '') {
    foreach (site_json('stages/stages.json') ?: [] as $st) {
      if (($st['id'] ?? null) === $_GET['stage']) { $stageName = (string)($st['name'] ?? ''); break; }
    }
  }
  // One fact a line, labelled, then the score's breakdown as the page shows it (daily rolls only).
  $lines = ["Uma: $name" . ($outfit !== '' ? " · $outfit" : ''), 'Song: ' . preg_replace('/\.[^.]+$/', '', $roll['song'])];
  if ($isFree) {
    if ($stageName !== '') $lines[] = "Stage: $stageName";
    $lines[] = 'Mode: Free mode (open to import these settings)';
    $score = null;
  } else {
    $score = score_roll($roll);
    if ($score) {
      $lines[] = "Score: {$score['total']} / 1000 ({$score['label']})";
      foreach ($score['parts'] as $part => [$points, $max]) $lines[] = "• $part: $points / $max";
    }
  }
  $origin = site_origin();
  $by = clean_name($_GET['by'] ?? null);
  $isTall = $isFree && ($_GET['tall'] ?? '') === '1';
  $e = embed_id($_GET['e'] ?? null);
  $url = "$origin/?s=" . $_GET['s'] . ($e === '' ? '' : "&e=$e") . ($isFree ? '&mode=free' : '') . ($isTall ? '&tall=1' : '') . ($by === '' ? '' : '&by=' . rawurlencode($by));
  $who = $by === '' ? 'Someone' : $by;
  $tags = [
    'og:url' => $url,
    'og:title' => $isFree ? "$who shared a Free mode stage on Umadle!" : "$who shared an uma with you!",
    'og:description' => implode("\n", $lines),
    'og:image' => "$origin/share.php?card=" . dechex(share_id($roll['outfit'], 24)) . '&v=' . CARD_VERSION,
    'og:image:width' => CARD_SIZE, 'og:image:height' => CARD_SIZE,
    'og:image:alt' => "$name in $outfit",
  ];
  $tags += ['twitter:card' => 'summary', 'twitter:title' => $tags['og:title'],
            'twitter:description' => $tags['og:description'], 'twitter:image' => $tags['og:image']];
  $component = '';
  if ($file = stored_video($_GET['s'], $e)) {
    // The file itself, served by Apache (public/share-videos links to ../share-videos: see
    // deploy-ionos.sh), with when it was last written (a mended one, see sound_video) so a new one
    // isn't mistaken for the old in anyone's cache, Discord's included. Not share.php/video/: this
    // host's proxy re-chunks whatever PHP sends, dropping its Content-Length, and iPhones' players
    // (Discord's included) won't play a video whose range replies have no length.
    $video = "$origin/share-videos/" . basename($file) . '?v=' . base_convert((string)filemtime($file), 10, 36);
    $tags['og:type'] = 'video.other';
    $tags += ['og:video' => $video, 'og:video:secure_url' => $video, 'og:video:type' => 'video/mp4',
              'og:video:width' => VIDEO_SIZE, 'og:video:height' => VIDEO_SIZE];
    $tags['twitter:card'] = 'player'; // Discord plays the video for this, as for X's own video links
    $tags += ['twitter:player' => $video, 'twitter:player:width' => VIDEO_SIZE, 'twitter:player:height' => VIDEO_SIZE,
              'twitter:player:stream' => $video, 'twitter:player:stream:content_type' => 'video/mp4'];
    // Discord shows a video embed's title but never its description, so it also gets a component
    // embed (docs.discord.com/developers/link-previews/component-embeds): the same lines as
    // markdown over the video. The tags above stay as the fallback (the video with its title).
    $md = fn($s) => preg_replace('/([\\\\*_~`|<>\[\]])/u', '\\\\$1', $s); // what could start formatting mid-line
    $text = '### ' . $md($tags['og:title']) . "\n**Uma:** " . $md("$name · $outfit")
          . "\n**Song:** " . $md(preg_replace('/\.[^.]+$/', '', $roll['song']));
    if ($isFree) {
      if ($stageName !== '') $text .= "\n**Stage:** " . $md($stageName);
      $text .= "\n**Mode:** Free mode";
    } elseif ($score) {
      $text .= "\n**Score:** {$score['total']} / 1000 ({$score['label']})";
    }
    $payload = ['component' => ['type' => 17, 'accent_color' => 0xe0559a, 'components' => [
      ['type' => 10, 'content' => $text],
      ['type' => 12, 'items' => [['media' => ['url' => $video], 'description' => "$name in $outfit dancing"]]],
    ]]];
    $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP);
    if (strlen($json) <= 3000) $component = "<script id=\"discord:component-embed\" type=\"application/json\">$json</script>\n";
  }
  return with_tags($html, $tags, $component);
}
// The page with these meta tags set (replacing index.html's own where it has them) and `$extra` added to its head.
function with_tags(string $html, array $tags, string $extra = ''): string {
  $added = '';
  foreach ($tags as $key => $value) {
    $value = htmlspecialchars((string)$value);
    $html = preg_replace('/(<meta (?:property|name)="' . preg_quote($key, '/') . '" content=")[^"]*(")/',
                         '${1}' . str_replace(['\\', '$'], ['\\\\', '\$'], $value) . '${2}', $html, 1, $found);
    if (!$found) $added .= '<meta ' . (str_starts_with($key, 'og:') ? 'property' : 'name') . "=\"$key\" content=\"$value\">\n";
  }
  $added .= $extra;
  return $added === '' ? $html : preg_replace('~</head>~', str_replace(['\\', '$'], ['\\\\', '\$'], $added) . '</head>', $html, 1);
}

// --- Embed videos (see the top). ---
const VIDEO_SIZE = 480;              // index.html's EMBED_SIZE
const MAX_VIDEO_BYTES = 15000000;    // video.js aims under EMBED_MAX_BYTES (13.5 MB)
const MAX_VIDEO_SECONDS = 30.1;      // index.html cuts songs at 30 s
const VIDEO_STORE_BYTES = 20e9;     // all of them together, before the oldest go
const UPLOADS_PER_HOUR = 10;         // per visitor
const UPLOADS_PER_DAY = 30;          // per visitor
const UPLOADS_PER_DAY_ALL = 1000000; // everyone's together: no real cap, VIDEO_STORE_BYTES is the limit

// Bump when embedVideo's look changes: a link whose video is older gets a new one the next time
// it's shared (the old one is still served until then).
const VIDEO_VERSION = 5;

function video_dir(): string { return dirname(__DIR__) . '/share-videos'; }
// The Christmas season (5-25 Dec, UTC, as xmas.js): embedVideo dresses the video up for
// them, so they're kept apart (v<VIDEO_VERSION>x-<token>.mp4) and links go back to the plain one after.
function christmas(): bool { $md = gmdate('m-d'); return $md >= '12-05' && $md <= '12-25'; }
// Where a link's current video is kept (whether or not it's there), or "" for a malformed token.
// $e: the link's own video (its &e=, see embed_id), else the roll's one video from before links had
// their own (only the renderer still makes those).
function video_file($token, ?bool $festive = null, string $e = ''): string {
  $tag = VIDEO_VERSION . (($festive ?? christmas()) ? 'x' : '');
  return is_string($token) && preg_match('/^[\w-]{16}$/', $token) ? video_dir() . "/v$tag-$token" . ($e === '' ? '' : "-$e") . '.mp4' : '';
}
// A link's &e=: the first 12 characters of the base64url SHA-256 of a secret only the sharer's
// browser has (index.html's embedKey), so only that browser can upload the video the link shows,
// even to someone who's seen the link before the video's up. "" if it isn't one.
function embed_id($e): string { return is_string($e) && preg_match('/^[\w-]{12}$/', $e) ? $e : ''; }
// The &e= that upload secret $k (22 base64url characters, 16 random bytes) makes, or "".
function embed_id_of($k): string {
  if (!is_string($k) || !preg_match('/^[\w-]{22}$/', $k)) return '';
  return substr(rtrim(strtr(base64_encode(hash('sha256', $k, true)), '+/', '-_'), '='), 0, 12);
}
// The link's video for the current season. Outside Christmas, older plain videos can still
// be served. If the right version is missing, the link shows its still card.
function stored_video($token, string $e = ''): string {
  $festive = christmas();
  $file = video_file($token, $festive, $e);
  if ($file === '') return '';
  if (!is_file($file) && $e !== '') {
    $shared = video_file($token, $festive, '');
    if (is_file($shared)) $file = $shared;
  }
  if (!is_file($file) && !$festive && $e === '') $file = video_dir() . "/$token.mp4";
  return is_file($file) ? sound_video($file) : '';
}

// $file, mended first if its H.264 setup is broken (see avc_ok): rebuilt from the copies its first
// keyframe carries. One that can't be mended goes, leaving its link with the still card until
// it's next shared. Only the movie header's read for the check, so a sound one costs little.
function sound_video(string $file): string {
  $moov = movie_header($file);
  if ($moov !== null && avc_ok($moov)) return $file;
  $data = file_get_contents($file);
  $mended = $data === false ? null : mend_avc($data);
  if ($mended === null || !video_ok($mended)) { @unlink($file); return ''; }
  $tmp = "$file." . bin2hex(random_bytes(4)) . '.tmp';
  file_put_contents($tmp, $mended);
  rename($tmp, $file);
  clearstatcache(true, $file); // its new time, for the embed's URL
  return $file;
}
// The contents of $file's top-level moov box, read without the rest of the file, or null.
function movie_header(string $file): ?string {
  $f = @fopen($file, 'rb');
  if (!$f) return null;
  $size = filesize($file);
  for ($at = 0; $at + 8 <= $size; $at += $length) {
    fseek($f, $at);
    $head = fread($f, 16);
    if (strlen($head) < 8) break;
    $length = unpack('N', $head)[1];
    $body = 8;
    if ($length === 1 && strlen($head) === 16) { $length = unpack('J', $head, 8)[1]; $body = 16; }
    if ($length < $body) break;
    if (substr($head, 4, 4) === 'moov') {
      fseek($f, $at + $body);
      $moov = fread($f, $length - $body);
      fclose($f);
      return $moov;
    }
  }
  fclose($f);
  return null;
}
// $data with its H.264 track's avcC rebuilt from the SPS and PPS in its first sample, the boxes
// around it resized and every track's chunk offsets moved to match; or null if it can't be.
function mend_avc(string $data): ?string {
  $top = mp4_boxes($data, 0, strlen($data)) ?? [];
  $moov = $mdat = null;
  foreach ($top as $box) {
    if ($box[0] === 'moov') $moov = $box;
    if ($box[0] === 'mdat') $mdat ??= $box;
  }
  if (!$moov || !$mdat || $mdat[1] < $moov[2]) return null; // the samples have to come after the header
  foreach (mp4_boxes($data, $moov[1], $moov[2]) ?? [] as $trak) {
    if ($trak[0] !== 'trak') continue;
    $mdia = mp4_child($data, $trak, 'mdia');
    $minf = $mdia ? mp4_child($data, $mdia, 'minf') : null;
    $stbl = $minf ? mp4_child($data, $minf, 'stbl') : null;
    $stsd = $stbl ? mp4_child($data, $stbl, 'stsd') : null;
    $avc1 = null;
    foreach ($stsd ? mp4_boxes($data, $stsd[1] + 8, $stsd[2]) ?? [] : [] as $entry) if ($entry[0] === 'avc1') $avc1 = $entry;
    if (!$avc1) continue;
    $avcC = mp4_child($data, ['avc1', $avc1[1] + 78, $avc1[2]], 'avcC'); // after the visual sample entry's fields
    $stsz = mp4_child($data, $stbl, 'stsz');
    $stco = mp4_child($data, $stbl, 'stco') ?? mp4_child($data, $stbl, 'co64');
    if (!$avcC || !$stsz || !$stco || $avcC[2] - $avcC[1] < 5) return null;
    if ($stsz[2] - $stsz[1] < 12 || $stco[2] - $stco[1] < ($stco[0] === 'co64' ? 16 : 12)) return null;
    $nalLength = (ord($data[$avcC[1] + 4]) & 3) + 1;
    $sampleSize = unpack('N', $data, $stsz[1] + 4)[1];
    if ($sampleSize === 0) {
      if ($stsz[2] - $stsz[1] < 16) return null;
      $sampleSize = unpack('N', $data, $stsz[1] + 12)[1];
    }
    $sampleAt = $stco[0] === 'co64' ? unpack('J', $data, $stco[1] + 8)[1] : unpack('N', $data, $stco[1] + 8)[1];
    if ($sampleSize <= 0 || $sampleAt < 0 || $sampleAt + $sampleSize > strlen($data)) return null;
    $sample = substr($data, $sampleAt, $sampleSize);
    $nals = [];
    for ($at = 0; $at + $nalLength <= strlen($sample);) {
      $length = 0;
      for ($k = 0; $k < $nalLength; $k++) $length = $length << 8 | ord($sample[$at + $k]);
      if ($length === 0 || $at + $nalLength + $length > strlen($sample)) return null;
      $nal = substr($sample, $at + $nalLength, $length);
      $nals[ord($nal[0]) & 31] ??= $nal;
      $at += $nalLength + $length;
    }
    [$sps, $pps] = [$nals[7] ?? null, $nals[8] ?? null];
    if (!$sps || !$pps || strlen($sps) < 4) return null;
    $high = !in_array(ord($sps[1]), [66, 77, 88], true); // High and up: 4:2:0, 8-bit, no SPS extensions
    $record = "\x01" . substr($sps, 1, 3) . chr(0xfc | ($nalLength - 1)) . "\xe1" . pack('n', strlen($sps)) . $sps
            . "\x01" . pack('n', strlen($pps)) . $pps . ($high ? "\xfd\xf8\xf8\x00" : '');
    $start = $avcC[1] - 8;
    $delta = 8 + strlen($record) - ($avcC[2] - $start);
    $out = substr($data, 0, $start) . pack('N', 8 + strlen($record)) . 'avcC' . $record . substr($data, $avcC[2]);
    foreach ([$moov, $trak, $mdia, $minf, $stbl, $stsd, $avc1] as $box) { // each holds the avcC: one size each
      $at = $box[1] - 8;
      if (unpack('N', $data, $at)[1] !== $box[2] - $at) return null; // a 64-bit size: not one this site makes
      $out = substr_replace($out, pack('N', $box[2] - $at + $delta), $at, 4);
    }
    // The samples (after the header) all moved along by $delta.
    $top = mp4_boxes($out, 0, strlen($out)) ?? [];
    foreach ($top as $box) {
      if ($box[0] !== 'moov') continue;
      foreach (mp4_boxes($out, $box[1], $box[2]) ?? [] as $t) {
        if ($t[0] !== 'trak') continue;
        $b = mp4_child($out, $t, 'mdia');
        $b = $b ? mp4_child($out, $b, 'minf') : null;
        $b = $b ? mp4_child($out, $b, 'stbl') : null;
        foreach (['stco' => 4, 'co64' => 8] as $type => $width) {
          $offsets = $b ? mp4_child($out, $b, $type) : null;
          if (!$offsets) continue;
          $count = unpack('N', $out, $offsets[1] + 4)[1];
          if ($offsets[1] + 8 + $count * $width > $offsets[2]) return null;
          if ($count === 0) continue;
          $format = $width === 4 ? 'N' : 'J';
          $moved = array_map(fn($o) => $o + $delta, array_values(unpack("$format$count", $out, $offsets[1] + 8)));
          $out = substr_replace($out, pack("$format*", ...$moved), $offsets[1] + 8, $count * $width);
        }
      }
    }
    return $out;
  }
  return null;
}

function video_json(int $code, array $body): void {
  http_response_code($code);
  header('Content-Type: application/json');
  header('Cache-Control: no-store');
  echo json_encode($body);
}

// The boxes in $data[$from, $to): [type, start of its contents, end], or null if they don't
// exactly fill it, as in an mp4 they must.
function mp4_boxes(string $data, int $from, int $to): ?array {
  $boxes = [];
  for ($at = $from; $at < $to; $at = $end) {
    if ($to - $at < 8) return null;
    $size = unpack('N', $data, $at)[1];
    $type = substr($data, $at + 4, 4);
    $body = $at + 8;
    if ($size === 1) {
      if ($to - $at < 16) return null;
      $size = unpack('J', $data, $at + 8)[1];
      $body = $at + 16;
    } elseif ($size === 0) {
      $size = $to - $at;
    }
    $end = $at + $size;
    if ($end < $body || $end > $to) return null;
    $boxes[] = [$type, $body, $end];
  }
  return $boxes;
}
function mp4_child(string $data, array $box, string $type): ?array {
  foreach (mp4_boxes($data, $box[1], $box[2]) ?? [] as $child) if ($child[0] === $type) return $child;
  return null;
}

// Whether $data is an mp4 such as embedVideo makes: an ftyp first, then a movie no longer than
// MAX_VIDEO_SECONDS whose tracks are no bigger than VIDEO_SIZE square.
function video_ok(string $data): bool {
  $top = mp4_boxes($data, 0, strlen($data));
  if (!$top || $top[0][0] !== 'ftyp') return false;
  $moov = array_values(array_filter($top, fn($b) => $b[0] === 'moov'));
  if (count($moov) !== 1 || !($mvhd = mp4_child($data, $moov[0], 'mvhd')) || $mvhd[2] - $mvhd[1] < 32) return false;
  $v1 = ord($data[$mvhd[1]]) === 1;
  $scale = unpack('N', $data, $mvhd[1] + ($v1 ? 20 : 12))[1];
  $length = $v1 ? unpack('J', $data, $mvhd[1] + 24)[1] : unpack('N', $data, $mvhd[1] + 16)[1];
  if ($scale === 0 || $length / $scale > MAX_VIDEO_SECONDS) return false;
  $tracks = 0;
  foreach (mp4_boxes($data, $moov[0][1], $moov[0][2]) ?? [] as $box) {
    if ($box[0] !== 'trak') continue;
    $tracks++;
    $tkhd = mp4_child($data, $box, 'tkhd');
    $v1 = $tkhd && ord($data[$tkhd[1]]) === 1;
    $dims = $tkhd ? $tkhd[1] + ($v1 ? 88 : 76) : 0;
    if (!$tkhd || $tkhd[2] < $dims + 8) return false;
    [, $w, $h] = unpack('N2', $data, $dims); // 16.16 fixed point
    if ($w > VIDEO_SIZE << 16 || $h > VIDEO_SIZE << 16) return false;
  }
  return $tracks > 0 && avc_ok(substr($data, $moov[0][1], $moov[0][2] - $moov[0][1]));
}

// Whether an H.264 track's decoder setup (its avcC) holds together: its first SPS really is one,
// for the profile the avcC says. Firefox on Windows used to make one whose SPS and PPS each start
// with their header twice, and players that trust it (Discord's) won't play the video at all.
// index.html now rebuilds it; this keeps any other broken one out. Other codecs pass.
function avc_ok(string $moov): bool {
  $at = strpos($moov, 'avcC');
  if ($at === false) return true;
  $c = substr($moov, $at + 4, 9);
  if (strlen($c) < 9 || ord($c[0]) !== 1 || (ord($c[5]) & 31) < 1) return false;
  $spsLength = unpack('n', $c, 6)[1];
  return $spsLength >= 4 && (ord($c[8]) & 31) === 7 && ord($moov[$at + 4 + 9] ?? "\0") === ord($c[1]);
}

// Counts an upload against the visitor's and everyone's allowance, or false if either is spent.
function upload_allowed(): bool { return allowed('log', UPLOADS_PER_HOUR, UPLOADS_PER_DAY, UPLOADS_PER_DAY_ALL); }

// Counts one more against the visitor's allowance in .uploads/$log (per hour and per day) and
// everyone's (per day), or false if any is spent. The visitor is a salted hash of their address:
// see client-ip.php.
function allowed(string $log, int $perHour, int $perDay, int $perDayAll, ?string $clientIp = null): bool {
  $dir = video_dir() . '/.uploads';
  if (!is_dir($dir)) mkdir($dir, 0700, true);
  if (!is_file("$dir/salt")) {
    $sf = @fopen("$dir/salt", 'x');
    if ($sf) { fwrite($sf, bin2hex(random_bytes(16))); fclose($sf); }
  }
  $who = substr(hash('sha256', file_get_contents("$dir/salt") . ($clientIp ?? client_ip())), 0, 16);
  $f = fopen("$dir/$log", 'c+');
  flock($f, LOCK_EX);
  $now = time();
  $log = array_filter(explode("\n", stream_get_contents($f)), fn($line) => (int)$line > $now - 86400);
  $mine = array_filter($log, fn($line) => str_ends_with($line, " $who")); // in the last day
  $mineHour = array_filter($mine, fn($line) => (int)$line > $now - 3600);
  $ok = count($log) < $perDayAll && count($mine) < $perDay && count($mineHour) < $perHour;
  if ($ok) $log[] = "$now $who";
  ftruncate($f, 0);
  rewind($f);
  fwrite($f, implode("\n", $log));
  fclose($f);
  return $ok;
}

// --- The renderer (tools/render-worker, on the home server). Since 2026-12-03 index.html no longer
// queues rolls (each sharer's browser films its own when Share's pressed; the renderer's uploads got
// the home IP blocked by IONOS on a busy day), so this sits idle. When a roll is queued, the renderer long-polls share.php?work for the newest, films it and
// uploads it like a browser would, but with its key (X-Render-Key, matching ../share-render.key)
// in place of a visitor's allowance. A sharer whose roll is queued or being filmed waits for it a
// little before filming it themself. Without the key file there's no renderer: nothing's queued. ---
const QUEUE_SECONDS = 120;     // a roll not taken by then is dropped (its visitor's moved on)
const RENDER_SECONDS = 90;     // one taken and not uploaded by then is given up on
const WORKER_SECONDS = 40;     // the renderer's there if it's asked for work this recently
const WORK_POLL_SECONDS = 4;   // how long a request for work waits for one
const QUEUES_PER_HOUR = 150, QUEUES_PER_DAY = 600, QUEUES_PER_DAY_ALL = 30000;

function render_key(): string {
  $file = dirname(__DIR__) . '/share-render.key';
  return is_file($file) ? trim(file_get_contents($file)) : '';
}
function from_renderer(): bool {
  $key = render_key();
  return strlen($key) >= 32 && hash_equals($key, (string)($_SERVER['HTTP_X_RENDER_KEY'] ?? ''));
}
function queue_dir(): string { return video_dir() . '/.queue'; }
function renderer_online(): bool {
  $seen = queue_dir() . '/.seen';
  return render_key() !== '' && is_file($seen) && filemtime($seen) > time() - WORKER_SECONDS;
}
// The roll's place in the queue, ['queued' => time, 'taken' => time or 0], or null if it isn't
// queued (or has been too long, when it goes).
function queue_entry(string $token): ?array {
  $file = queue_dir() . "/$token.json";
  $entry = is_file($file) ? json_decode((string)@file_get_contents($file), true) : null;
  if (!is_array($entry)) return null;
  $now = time();
  if ($entry['taken'] ? $entry['taken'] < $now - RENDER_SECONDS : $entry['queued'] < $now - QUEUE_SECONDS) {
    @unlink($file);
    return null;
  }
  return $entry;
}
function unqueue(string $token): void {
  $lock = queue_lock();
  @unlink(queue_dir() . "/$token.json");
  $lock = null;
}
// Held while a roll's queued or handed out, so two renderers asking at once (RENDER_SLOTS) never
// both get the same roll, and a roll's not re-queued as it's taken. Let go when the handle goes.
function queue_lock() {
  if (!is_dir(queue_dir())) mkdir(queue_dir(), 0700, true);
  $lock = fopen(queue_dir() . '/.lock', 'c');
  flock($lock, LOCK_EX);
  return $lock;
}

// With, while it's being filmed, how far through it is (0 to 1, as the renderer last said) and
// for how many seconds it's been on it, so a sharer can tell whether it's worth waiting for.
function video_state(string $token, string $file, string $fallback = ''): array {
  $entry = queue_entry($token);
  $taken = $entry['taken'] ?? 0;
  $have = is_file($file) || ($fallback !== '' && is_file($fallback));
  return ['have' => $have, 'queued' => $entry !== null && !$taken, 'rendering' => $taken > 0,
          'worker' => renderer_online(), 'progress' => $entry['progress'] ?? 0, 'elapsed' => $taken ? time() - $taken : 0];
}

// The renderer saying how far through filming it is.
function render_progress(string $token): void {
  $lock = queue_lock();
  $entry = from_renderer() ? queue_entry($token) : null;
  if ($entry && $entry['taken']) {
    $entry['progress'] = round(max(0, min(1, (float)($_GET['progress'] ?? 0))), 3);
    file_put_contents(queue_dir() . "/$token.json", json_encode($entry), LOCK_EX);
  }
  $lock = null;
  video_json(200, ['ok' => $entry !== null]);
}

// Queues it (again, if it's waiting: so it's next, as the newest is taken first).
function queue_video(string $token, string $file): void {
  $lock = queue_lock();
  if (!is_file($file) && renderer_online() && !(queue_entry($token)['taken'] ?? 0)
      && allowed('queue-log', QUEUES_PER_HOUR, QUEUES_PER_DAY, QUEUES_PER_DAY_ALL)) {
    file_put_contents(queue_dir() . "/$token.json", json_encode(['queued' => time(), 'taken' => 0]), LOCK_EX);
  }
  $lock = null;
  video_json(200, video_state($token, $file));
}

// The renderer asking for work: the newest roll no one's taken, marked taken, as { token }, or
// { token: null } if none comes in WORK_POLL_SECONDS. Each ask keeps it counted as there.
function render_work(): void {
  if (!from_renderer()) { video_json(403, ['error' => 'not the renderer']); return; }
  if (!is_dir(queue_dir())) mkdir(queue_dir(), 0700, true);
  $until = microtime(true) + WORK_POLL_SECONDS;
  do {
    touch(queue_dir() . '/.seen');
    $lock = queue_lock();
    $next = null;
    foreach (glob(queue_dir() . '/*.json') ?: [] as $file) {
      $token = basename($file, '.json');
      $entry = queue_entry($token); // drops stale ones
      if ($entry && !$entry['taken'] && (!$next || $entry['queued'] >= $next[1])) $next = [$token, $entry['queued']];
    }
    if ($next) {
      file_put_contents(queue_dir() . "/$next[0].json", json_encode(['queued' => $next[1], 'taken' => time()]), LOCK_EX);
      $lock = null;
      video_json(200, ['token' => $next[0]]);
      return;
    }
    $lock = null;
    clearstatcache();
    usleep(400000);
  } while (microtime(true) < $until);
  video_json(200, ['token' => null]);
}

// Removes the oldest videos until they all fit in VIDEO_STORE_BYTES.
function prune_videos(): void {
  $sizes = [];
  $times = [];
  foreach (glob(video_dir() . '/*.mp4') ?: [] as $file) {
    $sz = @filesize($file);
    $mt = @filemtime($file);
    if ($sz !== false && $mt !== false) { $sizes[$file] = $sz; $times[$file] = $mt; }
  }
  $total = array_sum($sizes);
  if ($total <= VIDEO_STORE_BYTES) return;
  asort($times);
  foreach ($times as $file => $_) {
    if ($total <= VIDEO_STORE_BYTES) break;
    if (@unlink($file)) $total -= $sizes[$file];
  }
}

// $public: the roll's one shared video, whose render job this upload finishes (a link's own video doesn't).
function upload_video(string $token, string $file, bool $public, string $fallback = ''): void {
  if (is_file($file) || ($fallback !== '' && is_file($fallback))) { if ($public) unqueue($token); video_json(200, ['have' => true]); return; }
  $length = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
  if (strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0])) !== 'video/mp4') { video_json(415, ['error' => 'not an mp4']); return; }
  if ($length <= 0 || $length > MAX_VIDEO_BYTES) { video_json(413, ['error' => 'too big']); return; }
  $data = file_get_contents('php://input', false, null, 0, MAX_VIDEO_BYTES + 1);
  if ($data === false || strlen($data) > MAX_VIDEO_BYTES || !video_ok($data)) { video_json(422, ['error' => 'not a video this site makes']); return; }
  if (!from_renderer() && !upload_allowed()) { video_json(429, ['error' => 'too many uploads, try again later']); return; }
  if (!is_dir(video_dir())) mkdir(video_dir(), 0711, true); // Apache serves the videos, but lists nothing
  $tmp = "$file." . bin2hex(random_bytes(4)) . '.tmp';
  file_put_contents($tmp, $data);
  if (is_file($file)) unlink($tmp); // someone else's got there first
  else rename($tmp, $file);
  if ($public) unqueue($token);
  prune_videos();
  video_json(201, ['have' => true]);
}

// The file, or the part of it a Range header asks for (players fetch videos in pieces).
function send_video(string $file): void {
  $size = @filesize($file);
  if ($size === false || $size <= 0) { http_response_code(404); return; }
  [$start, $end] = [0, $size - 1];
  header('Accept-Ranges: bytes');
  header('Content-Type: video/mp4');
  header('Cache-Control: public, max-age=86400');
  if (preg_match('/^bytes=(\d*)-(\d*)$/', trim($_SERVER['HTTP_RANGE'] ?? ''), $m) && "$m[1]$m[2]" !== '') {
    if ($m[1] === '') $start = max(0, $size - (int)$m[2]); // the last n bytes
    else [$start, $end] = [(int)$m[1], $m[2] === '' ? $end : min((int)$m[2], $end)];
    if ($start > $end) {
      http_response_code(416);
      header("Content-Range: bytes */$size");
      return;
    }
    http_response_code(206);
    header("Content-Range: bytes $start-$end/$size");
  }
  header('Content-Length: ' . ($end - $start + 1));
  if ($_SERVER['REQUEST_METHOD'] === 'HEAD') return;
  $f = @fopen($file, 'rb');
  if (!$f) { http_response_code(500); return; }
  fseek($f, $start);
  for ($left = $end - $start + 1; $left > 0; $left -= strlen($chunk)) {
    $chunk = fread($f, min(1 << 16, $left));
    if ($chunk === false || $chunk === '') break;
    echo $chunk;
  }
  fclose($f);
}

function same_site_post(): bool {
  if (from_renderer()) return true;
  if (($_SERVER['HTTP_X_UMADLE'] ?? '') !== '1') return false;
  $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
  if ($origin === '') return true;
  $scheme = strtolower((string)parse_url($origin, PHP_URL_SCHEME));
  $host = (parse_url($origin, PHP_URL_HOST) ?? '') . (($p = parse_url($origin, PHP_URL_PORT)) ? ":$p" : '');
  return in_array($scheme, ['http', 'https'], true) && strcasecmp($host, $_SERVER['HTTP_HOST'] ?? '') === 0;
}

function video_request($token): void {
  header('X-Robots-Tag: noindex');
  $post = $_SERVER['REQUEST_METHOD'] === 'POST';
  // Which link's video: an upload names it by its secret (&k=), everything else by its &e=.
  $e = isset($_GET['k']) ? embed_id_of($_GET['k']) : embed_id($_GET['e'] ?? null);
  if (isset($_GET['k']) && $e === '') { video_json(400, ['error' => 'bad key']); return; }
  $file = video_file($token, null, $e);
  $publicFile = $e === '' ? '' : video_file($token, null, '');
  $roll = $file ? decode_share($token) : null;
  if (!$roll || !resolve_share($roll)) { video_json(404, ['error' => 'no such roll']); return; }
  if ($post && !same_site_post()) { video_json(403, ['error' => 'forbidden']); return; }
  // A browser upload proves it made the link with its secret (&k=); the public &e= is in every shared URL.
  if ($post && !isset($_GET['k']) && !from_renderer() && !isset($_GET['queue']) && !isset($_GET['progress']) && !isset($_GET['failed'])) {
    video_json(403, ['error' => "upload with the link's key"]); return;
  }
  if ($post && isset($_GET['queue'])) queue_video($token, $file);
  elseif ($post && isset($_GET['progress'])) render_progress($token);
  elseif ($post && isset($_GET['failed'])) { if (from_renderer()) unqueue($token); video_json(200, video_state($token, $file, $publicFile)); }
  elseif ($post) upload_video($token, $file, $e === '', $publicFile);
  elseif (isset($_GET['have'])) video_json(200, video_state($token, $file, $publicFile)); // the current version
  elseif ($stored = stored_video($token, $e)) send_video($stored);
  else video_json(404, ['error' => 'no video']);
}

// The card for one outfit, drawn once and then served from ../share-cards.
function share_card(string $id): void {
  if (!preg_match('/^[0-9a-f]{1,6}$/', $id)) { http_response_code(404); return; }
  $dir = dirname(__DIR__) . '/share-cards';
  $file = "$dir/v" . CARD_VERSION . "-$id.jpg";
  if (!is_file($file)) {
    $outfit = find_by_id(site_json('models/index.json'), 24, hexdec($id));
    if ($outfit === null && is_array($tall = site_json('tall/index.json'))) $outfit = find_by_id($tall, 24, hexdec($id));
    $thumb = $outfit ? __DIR__ . "/thumbs/outfits/$outfit.webp" : null;
    if (!$thumb || !is_file($thumb)) { http_response_code(404); return; }
    $card = @imagecreatefrompng(__DIR__ . '/share-card-bg.png');
    $uma = @imagecreatefromwebp($thumb);
    if (!$card || !$uma) { http_response_code(500); return; }
    $w = (int)round(imagesx($uma) * UMA_HEIGHT / imagesy($uma));
    imagealphablending($card, true);
    imagecopyresampled($card, $uma, intdiv(CARD_SIZE - $w, 2), UMA_BOTTOM - UMA_HEIGHT, 0, 0, $w, UMA_HEIGHT, imagesx($uma), imagesy($uma));
    if (!is_dir($dir)) mkdir($dir, 0755, true);
    $tmp = "$file." . bin2hex(random_bytes(4)) . '.tmp';
    if (imagejpeg($card, $tmp, 88)) {
      if (!@rename($tmp, $file)) @unlink($tmp);
    } else {
      @unlink($tmp);
      http_response_code(500);
      return;
    }
  }
  header('Content-Type: image/jpeg');
  header('Cache-Control: public, max-age=31536000, immutable');
  readfile($file);
}

// --- Short links for daily rolls: umadle.me/<code> in place of ?s=…&day=…&e=…&by=… (the long
// ones still work). The code is the first 8 base-62 digits of the SHA-256 of the long link's query,
// exactly as sent: the page works it out too, so it can copy the short link the moment Share or
// Copy score is pressed, and sends the query here as it does. This checks it's a real roll's link,
// keeps it (rebuilt from its checked parts) as ../share-links/<first 2 of the code>/<code> and
// answers { code }. Opening umadle.me/<code> (.htaccess sends it to index.php?r=<code>) redirects
// to the long link, so embeds and the page work as they always have.
//   POST share.php?link (the query as a form body) -> { code }
const LINKS_PER_HOUR = 120, LINKS_PER_DAY = 600, LINKS_PER_DAY_ALL = 50000;
function link_dir(): string { return dirname(__DIR__) . '/share-links'; }
function link_file(string $code): string { return link_dir() . '/' . substr($code, 0, 2) . "/$code"; }
// The link's query, rebuilt from only what a daily link carries (each checked), or null.
function canonical_link(array $q): ?string {
  $s = $q['s'] ?? null;
  $r = is_string($s) ? decode_share($s) : null;
  if (!$r || $r['free'] || !resolve_share($r)) return null;
  $out = ['s' => $s];
  $day = $q['day'] ?? null;
  if ($day !== null) {
    if (!is_string($day) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $day, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) return null;
    $out['day'] = $day;
  }
  if (array_key_exists('double', $q)) $out['double'] = '';
  if (isset($q['e'])) {
    $e = embed_id($q['e']);
    if ($e === '') return null;
    $out['e'] = $e;
  }
  if (isset($q['by'])) {
    $by = clean_name($q['by']);
    if ($by !== '') $out['by'] = $by;
  }
  if (array_diff(array_keys($q), ['s', 'day', 'double', 'e', 'by'])) return null; // nothing else
  $parts = [];
  foreach ($out as $k => $v) $parts[] = $k === 'double' ? 'double' : "$k=" . rawurlencode($v);
  return implode('&', $parts);
}
function link_code(string $query): string {
  $digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  $h = hash('sha256', $query, true);
  $code = '';
  for ($i = 0; $i < 8; $i++) $code .= $digits[ord($h[$i]) % 62];
  return $code;
}
function save_link(): void {
  header('X-Robots-Tag: noindex');
  if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !same_site_post()) { video_json(403, ['error' => 'forbidden']); return; }
  $body = file_get_contents('php://input', false, null, 0, 2049);
  if ($body === false || strlen($body) > 2048) { video_json(413, ['error' => 'too long']); return; }
  parse_str($body, $q);
  $query = canonical_link($q);
  if ($query === null) { video_json(422, ['error' => 'not a daily roll link']); return; }
  $code = link_code($body);
  $file = link_file($code);
  if (is_file($file)) {
    if (file_get_contents($file) === $query) { video_json(200, ['code' => $code]); return; }
    video_json(409, ['error' => 'taken']); return; // another link with the same code (one in ~10^14)
  }
  if (!allowed('link-log', LINKS_PER_HOUR, LINKS_PER_DAY, LINKS_PER_DAY_ALL)) { video_json(429, ['error' => 'too many links, try again later']); return; }
  if (!is_dir(dirname($file))) @mkdir(dirname($file), 0700, true);
  $tmp = "$file." . bin2hex(random_bytes(4)) . '.tmp';
  if (@file_put_contents($tmp, $query) !== strlen($query) || !@rename($tmp, $file)) {
    @unlink($tmp);
    // Not kept (unless the same link was, just now, from another tab): the page tries again later.
    if (!is_file($file) || file_get_contents($file) !== $query) { video_json(500, ['error' => 'not saved']); return; }
  }
  video_json(200, ['code' => $code]);
}
// umadle.me/<code>: on to the long link (or to the page's "this link doesn't work" if there's none).
function short_redirect($code): void {
  $file = is_string($code) && preg_match('/^[0-9A-Za-z]{8}$/', $code) ? link_file($code) : '';
  $query = $file !== '' && is_file($file) ? file_get_contents($file) : false;
  header('X-Robots-Tag: noindex');
  if ($query === false || $query === '') {
    header('Cache-Control: no-store');
    header('Location: ' . site_origin() . '/?s=0', true, 302);
    return;
  }
  header('Cache-Control: public, max-age=86400');
  header('Location: ' . site_origin() . '/?' . $query, true, 302);
}

if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
  if (isset($_GET['card']) && is_string($_GET['card'])) share_card($_GET['card']);
  elseif (isset($_GET['link'])) save_link();
  elseif (isset($_GET['video'])) video_request($_GET['video']);
  elseif (isset($_GET['work'])) render_work();
  elseif (preg_match('~^/video/([\w-]{16})\.mp4$~', $_SERVER['PATH_INFO'] ?? '', $m)) video_request($m[1]); // the embed's URL
  else http_response_code(404);
}
