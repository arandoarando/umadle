<?php
declare(strict_types=1);

ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');
require __DIR__ . '/suggest-lib.php';

function suggest_reply(int $status, array $data): void {
    http_response_code($status);
    echo json_encode(['ok' => $status < 400] + $data,
        JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function suggest_error(int $status, string $code, string $error, array $extra = []): void {
    suggest_reply($status, ['code' => $code, 'error' => $error] + $extra);
}

function song_norm(string $text): string {
    $text = mb_strtolower(str_replace('$', 's', $text), 'UTF-8');
    $text = preg_replace('/(?:\s+[-–—]\s+topic|vevo|\s+[\[(]?(?:ft|feat)\.?\s+.+)$/iu', '', $text);
    return preg_replace('/[^\pL\pN]/u', '', $text);
}

function song_duplicate(PDO $pdo, string $track, string $key): bool {
    return (bool)suggest_query($pdo, 'SELECT 1 FROM song_suggestions WHERE track_key=? OR song_key=?
        UNION ALL SELECT 1 FROM song_aliases WHERE track_key=?', [$track, $key, $track])->fetchColumn();
}

function song_lookup(PDO $pdo, array $identity, $url): array {
    $track = suggest_track(is_string($url) ? $url : '');
    if (isset($track['code'])) suggest_error(400, 'invalid_url', 'Paste a link to one YouTube video.');
    $raw = suggest_oembed_cached($pdo, $track, $identity['ip'], time());
    if (!empty($raw['rate_limited'])) suggest_error(429, 'rate_limit', 'Too many requests. Try again shortly.');
    if (!$raw['title'] || !$raw['provider_author']) suggest_error(422, 'metadata', 'Could not read this video. Try another public YouTube link.');
    if (suggest_moderation($raw['title'], $raw['provider_author']) === 'block') suggest_error(400, 'declined', "This song can't be suggested.");
    $channel = preg_replace('/(?:\s+-\s+Topic|VEVO)$/iu', '', $raw['provider_author']);
    $video = preg_replace('/^' . preg_quote($channel, '/') . ':\s+/iu', '', trim($raw['title']));
    // Remove upload labels before splitting, including "Song | Official Video" on artist channels.
    $video = trim(preg_replace('/\s+[-–—|]\s+(?:official\s+)?(?:music video|video|lyrics?|audio|mv|visuali[sz]er)(?:\s+HD)?$/iu', '', $video)) ?: $video;
    $parts = preg_split('/\s+[-–—|]\s+/u', $video, 2);
    [$artist, $title] = count($parts) === 2 ? $parts : [$channel, $parts[0]];
    $clean = static fn(string $value): string => trim(preg_replace('/\s*[\[(【](?:official|music video|lyrics?|audio|mv|visuali[sz]er|4k|hd|公式)[^\])】]*[\])】]/iu', '', $value)) ?: $value;
    $title = $clean($title);
    if (count($parts) === 2 && song_norm($title) === song_norm($channel)) [$artist, $title] = [$title, $clean($artist)];
    // Match a collaboration filed under the lead artist, retaining full credits for review.
    $lead = static fn(string $name): string => song_norm(preg_split('/\s+(?:&|x|×|with)\s+|,\s+/iu', $name, 2)[0]);
    $a = $lead($artist);
    $t = song_norm($title);
    $key = $a !== '' && $t !== '' ? $a . '/' . $t : $track['track_key'];
    $meta = compact('artist', 'title');
    $catalog = json_decode(file_get_contents(__DIR__ . '/song-catalog.json'), true, 512, JSON_THROW_ON_ERROR);
    $fullTitle = song_norm($video);
    foreach ($catalog as [$performer, $song]) {
        $match = $performer === ''
            ? $fullTitle !== '' && song_norm($song) === $fullTitle
            : ($t !== '' && $a !== '' ? song_norm($song) === $t && $lead($performer) === $a
                : $song === $title && $performer === $artist);
        if ($match) {
            suggest_error(409, 'added', 'This song is already on Umadle.', $meta);
        }
    }
    if (song_duplicate($pdo, $track['track_key'], $key)) suggest_error(409, 'duplicate', 'This song has already been submitted.', $meta);
    return $track + $meta + ['song_key' => $key, 'provider_author' => $raw['provider_author']];
}

function suggest_feature_quota(int $remaining, int $resets): array {
    return ['feature_remaining' => $remaining, 'feature_limit' => 5, 'resets_in_sec' => $resets];
}

function suggest_text(array $body, string $key, int $limit, bool $optional = false, bool $singleLine = false): string {
    $value = is_string($body[$key] ?? null) ? trim($body[$key]) : '';
    if ($optional && $value === '') return '';
    if ($value === '' || preg_match('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/', $value) ||
        ($singleLine && preg_match('/\R/u', $value)) ||
        preg_match_all('/./us', $value) > $limit) {
        suggest_error(400, 'invalid_request', "Enter a valid $key of up to $limit characters.");
    }
    return $value;
}

try {
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $action = $_GET['a'] ?? '';
    if (in_array($action, ['song', 'peek'], true) && !SONG_REQUESTS_OPEN) {
        suggest_error(410, 'songs_closed', 'Song submissions are closed.');
    }
    if ($method === 'GET' && $action === 'peek') {
        $song = song_lookup(suggest_db(), suggest_identity(), $_GET['url'] ?? null);
        suggest_reply(200, ['title' => $song['title'], 'artist' => $song['artist']]);
    }
    if ($method === 'GET' && $action === 'quota') {
        $identity = suggest_identity();
        $pdo = suggest_db();
        $remaining = suggest_remaining($pdo, gmdate('Y-m-d'), $identity, 'feature');
        suggest_reply(200, suggest_feature_quota($remaining, 86400 - time() % 86400) +
            ['song_remaining' => suggest_remaining($pdo, SONG_PERIOD, $identity, 'song'), 'songs_open' => SONG_REQUESTS_OPEN]);
    }
    if ($method === 'GET' && $action === 'songs') suggest_reply(200, ['songs' => [], 'added' => []]);
    if ($method === 'GET' && $action === 'features') {
        $pdo = suggest_db();
        $features = [];
        foreach (['added' => 50, 'planned' => 30] as $status => $limit) {
            $noteColumn = $status === 'planned' ? ', public_note AS note' : '';
            $features[$status] = suggest_query($pdo, "SELECT id, public_text AS text, public_at AS at, category$noteColumn
                FROM feature_suggestions WHERE status=? AND public_text <> ''
                ORDER BY public_at DESC, id DESC LIMIT $limit", [$status])->fetchAll();
            foreach ($features[$status] as $index => $feature) {
                $features[$status][$index]['id'] = (int)$feature['id'];
            }
        }
        header('Cache-Control: public, max-age=30');
        suggest_reply(200, $features);
    }
    if ($method !== 'POST' || !in_array($action, ['song', 'feature'], true)) {
        suggest_error(405, 'invalid_request', 'Unsupported action or method.');
    }
    if (($_SERVER['HTTP_X_UMADLE'] ?? '') !== '1' || !suggest_same_origin()) {
        suggest_error(403, 'forbidden', 'Submit from the Umadle page.');
    }
    // Bug reports carry the page's diagnostics (up to 32 KB of JSON), so they may be bigger, and an Umadle
    // Studio one may have its project with it.
    $limit = $action === 'feature' ? 49152 : 8192;
    $most = $action === 'feature' ? $limit + intdiv(4 * SUGGEST_PROJECT_MAX, 3) + 64 : $limit;
    $raw = file_get_contents('php://input', false, null, 0, $most + 1);
    if ($raw === false || strlen($raw) > $most) {
        suggest_error(413, 'invalid_request', 'The submission is too large.');
    }
    $body = json_decode($raw);
    if (!$body instanceof stdClass) suggest_error(400, 'invalid_request', 'Expected a JSON object.');
    $project = ($body->category ?? '') === 'studio' && is_string($body->project ?? null) ? $body->project : '';
    if (strlen($raw) - strlen($project) > $limit) suggest_error(413, 'invalid_request', 'The submission is too large.');
    $body = (array)$body;
    if (isset($body['website']) && $body['website'] !== '') {
        suggest_reply(200, $action === 'song' ? ['already_voted' => false, 'title' => null] :
            suggest_feature_quota(4, 86400 - time() % 86400));
    }
    $identity = suggest_identity();
    $pdo = suggest_db();
    $song = $seconds = $category = $title = $description = $requestId = $platform = $browser = $diag = null;
    if ($action === 'song') {
        $loop = $body['timestamp'] ?? '';
        if ($loop !== '') {
            if (!is_string($loop) || !preg_match('/^(\d{1,4}):([0-5]\d)$/D', $loop, $m)) {
                suggest_error(400, 'timestamp', 'Use minutes and seconds, like 1:23.');
            }
            $seconds = 60 * (int)$m[1] + (int)$m[2];
        }
        $song = song_lookup($pdo, $identity, $body['url'] ?? null);
    } else {
        $category = $body['category'] ?? '';
        if (!in_array($category, SUGGEST_BUG_CATEGORIES, true)) {
            suggest_error(400, 'invalid_request', 'Choose a valid bug category.');
        }
        $title = suggest_text($body, 'title', 120, false, true);
        $description = suggest_text($body, 'body', 1000, false, false);
        $platform = suggest_text($body, 'platform', 80, true, true);
        $browser = suggest_text($body, 'browser', 80, true, true);
        $requestId = suggest_text($body, 'request_id', 200, false, true);
        $diag = suggest_diag($body['diag'] ?? null);
        $project = suggest_project($project);
    }

    [$status, $response] = suggest_write($pdo, static function () use (
        $pdo, $identity, $song, $seconds, $category, $title, $description, $requestId, $platform, $browser, $diag, $project
    ): array {
        $now = time();
        $day = gmdate('Y-m-d', $now);
        $stamp = gmdate('Y-m-d\TH:i:s\Z', $now);
        $resets = 86400 - $now % 86400;
        if ($song) {
            if ($now >= strtotime(SONG_PERIOD . ' 00:00 UTC')) return [410, ['code'=>'songs_closed']];
            if (song_duplicate($pdo, $song['track_key'], $song['song_key'])) return [409, ['code'=>'duplicate']];
            $remaining = suggest_remaining($pdo, SONG_PERIOD, $identity, 'song');
            if (!$remaining) return [429, ['code'=>'quota_exceeded', 'song_remaining'=>0]];
            suggest_query($pdo, "INSERT INTO song_suggestions
                (track_key,provider,track_id,canonical_url,title,artist,provider_author,metadata_state,created_at,last_requested_at,song_key,loop_seconds)
                VALUES (?,?,?,?,?,?,?,'ready',?,?,?,?)",
                [$song['track_key'], 'youtube', $song['track_id'], $song['canonical_url'], $song['title'], $song['artist'],
                 $song['provider_author'], $stamp, $stamp, $song['song_key'], $seconds]);
            suggest_charge($pdo, SONG_PERIOD, $identity, 'song');
            return [200, ['song_remaining'=>$remaining-1]];
        }
        if (!suggest_burst($pdo, $identity, $now)) {
            return [429, ['code' => 'rate_limit', 'error' => 'Too many requests. Try again shortly.',
                'resets_in_sec' => 60 - $now % 60]];
        }
        $remaining = suggest_remaining($pdo, $day, $identity, 'feature');
        $key = $identity['user'];
        if (suggest_query($pdo, 'SELECT id FROM feature_suggestions WHERE submitter_key=? AND request_id=?',
            [$key, $requestId])->fetchColumn() !== false) {
            return [200, suggest_feature_quota($remaining, $resets)];
        }
        if ($remaining === 0) {
            return [429, ['code' => 'quota_exceeded', 'error' => 'Daily bug report limit reached.'] +
                suggest_feature_quota(0, $resets)];
        }
        suggest_query($pdo, 'INSERT INTO feature_suggestions
            (submitter_key, request_id, category, title, body, platform, browser, diag, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [$key, $requestId, $category, $title, $description, $platform, $browser, $diag, $stamp]);
        suggest_add_project($pdo, (int)$pdo->lastInsertId(), $project);
        suggest_charge($pdo, $day, $identity, 'feature');
        return [200, suggest_feature_quota($remaining - 1, $resets)];
    });
    suggest_reply($status, $response);
} catch (Throwable $e) {
    error_log('Suggestions API: ' . $e->getMessage());
    suggest_error(503, 'unavailable', 'Suggestions are temporarily unavailable. Try again shortly.');
}
