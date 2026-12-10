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

function suggest_validate_track($url): array {
    $track = suggest_track(is_string($url) ? $url : '');
    if (isset($track['code'])) {
        $errors = [
            'playlist' => 'Use a link to an individual song or video.',
            'shortlink' => 'Open the short link and copy the full Spotify track URL.',
            'invalid_url' => 'Enter a valid YouTube video or Spotify track URL.',
        ];
        suggest_error(400, $track['code'], $errors[$track['code']]);
    }
    return $track;
}

function suggest_cached_metadata(PDO $pdo, string $key): ?array {
    return suggest_query($pdo, 'SELECT track_key AS vote_key, title, provider_author FROM song_suggestions WHERE track_key=?
        UNION ALL SELECT target_track_key, title, provider_author FROM song_aliases WHERE track_key=?',
        [$key, $key])->fetch() ?: null;
}

function suggest_public_metadata(?array $metadata): array {
    return ['title' => $metadata['title'] ?? null, 'provider_author' => $metadata['provider_author'] ?? null];
}

function suggest_track_response(array $track): array {
    return ['provider' => $track['provider'], 'canonical_url' => $track['canonical_url']];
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
    if ($method === 'GET' && $action === 'peek') {
        $track = suggest_validate_track($_GET['url'] ?? null);
        $pdo = suggest_db();
        $cached = suggest_cached_metadata($pdo, $track['track_key']);
        if ($cached !== null) {
            // A song that's been added (or declined) says so as soon as its link is pasted.
            $curStatus = suggest_query($pdo, 'SELECT status FROM song_suggestions WHERE track_key=?',
                [$cached['vote_key']])->fetchColumn();
            if ($curStatus === 'added') suggest_error(400, 'added', 'Good news: this song is already on Umadle! Find it in Free mode.');
            if ($curStatus === 'declined') suggest_error(400, 'declined', 'This song was already reviewed and declined.');
            $meta = suggest_public_metadata($cached);
        } else {
            $ipHash = hash_hmac('sha256', 'ip:' . suggest_client_ip(), suggest_secret());
            $meta = suggest_oembed_cached($pdo, $track, $ipHash, time());
        }
        if (suggest_moderation($meta['title'], $meta['provider_author']) === 'block') {
            suggest_error(400, 'declined', "This song can't be suggested.");
        }
        suggest_reply(200, suggest_track_response($track) + ['track_key' => $track['track_key']] + $meta);
    }
    if ($method === 'GET' && $action === 'quota') {
        $identity = suggest_identity();
        $now = time();
        $remaining = suggest_remaining(suggest_db(), gmdate('Y-m-d', $now), $identity, 'feature');
        suggest_reply(200, suggest_feature_quota($remaining, 86400 - $now % 86400));
    }
    if ($method === 'GET' && $action === 'songs') {
        $identity = suggest_identity();
        $pdo = suggest_db();
        $songs = suggest_query($pdo, "SELECT s.track_key, s.provider, s.canonical_url, s.title, s.artist, s.provider_author,
            s.status, s.vote_count, EXISTS(SELECT 1 FROM song_votes v WHERE v.track_key=s.track_key AND v.voter_key=?) AS voted
            FROM song_suggestions s
            WHERE s.status IN ('pending', 'planned') AND s.title IS NOT NULL AND s.title != ''
            ORDER BY s.vote_count DESC, s.last_requested_at DESC, s.track_key
            LIMIT 100", [$identity['voter']])->fetchAll();
        $songs = array_values(array_filter($songs,
            static fn(array $row): bool => suggest_moderation($row['title'], $row['provider_author']) === 'ok'));
        foreach ($songs as &$row) {
            $row['vote_count'] = (int)$row['vote_count'];
            $row['voted'] = (bool)$row['voted'];
        }
        unset($row);
        // Added songs aren't listed publicly: they're in the game (and in the song changelog).
        suggest_reply(200, ['songs' => $songs, 'added' => []]);
    }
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
    if ($method !== 'POST' || !in_array($action, ['song', 'vote', 'feature'], true)) {
        suggest_error(405, 'invalid_request', 'Unsupported action or method.');
    }
    // Song requests (and votes on them) are closed for now (song-requests.html); suggest.js hides them too.
    if (!SONG_REQUESTS_OPEN && $action !== 'feature') {
        suggest_error(410, 'songs_closed', 'Song requests are closed for now.');
    }
    if (($_SERVER['HTTP_X_UMADLE'] ?? '') !== '1' || !suggest_same_origin()) {
        suggest_error(403, 'forbidden', 'Submit from the Umadle page.');
    }
    $raw = file_get_contents('php://input', false, null, 0, 8193);
    if ($raw === false || strlen($raw) > 8192) {
        suggest_error(413, 'invalid_request', 'The submission is too large.');
    }
    $body = json_decode($raw);
    if (!$body instanceof stdClass) suggest_error(400, 'invalid_request', 'Expected a JSON object.');
    $body = (array)$body;
    if (isset($body['website']) && $body['website'] !== '') {
        suggest_reply(200, $action === 'song' ? ['already_voted' => false, 'title' => null] :
            suggest_feature_quota(4, 86400 - time() % 86400));
    }
    $track = $voteKey = $wantVoted = $category = $title = $description = $requestId = $platform = $browser = null;
    if ($action === 'song') {
        $track = suggest_validate_track($body['url'] ?? null);
    } elseif ($action === 'vote') {
        $voteKey = is_string($body['track_key'] ?? null) ? trim($body['track_key']) : '';
        if (!preg_match('/^(?:yt:[A-Za-z0-9_-]{11}|sp:[A-Za-z0-9]{22})$/D', $voteKey)) {
            suggest_error(400, 'invalid_request', 'Choose a valid song to upvote.');
        }
        $wantVoted = is_bool($body['voted'] ?? null) ? $body['voted'] : null;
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
    }

    $identity = suggest_identity();
    $pdo = suggest_db();
    [$status, $response, $fetch] = suggest_write($pdo, static function () use (
        $pdo, $identity, $action, $track, $voteKey, $wantVoted, $category, $title, $description, $requestId, $platform, $browser
    ): array {
        $now = time();
        $day = gmdate('Y-m-d', $now);
        $stamp = gmdate('Y-m-d\TH:i:s\Z', $now);
        $resets = 86400 - $now % 86400;
        if (!suggest_burst($pdo, $identity, $now)) {
            return [429, ['code' => 'rate_limit', 'error' => 'Too many requests. Try again shortly.',
                'resets_in_sec' => 60 - $now % 60], false];
        }
        $quotaKind = $action === 'feature' ? 'feature' : 'song';
        $remaining = suggest_remaining($pdo, $day, $identity, $quotaKind);
        if ($action === 'vote') {
            $voter = $identity['voter'];
            $alias = suggest_query($pdo, 'SELECT target_track_key FROM song_aliases WHERE track_key=?', [$voteKey])->fetchColumn();
            $key = is_string($alias) ? $alias : $voteKey;
            $song = suggest_query($pdo, "SELECT track_key, status, vote_count, title, provider_author FROM song_suggestions WHERE track_key=? AND status IN ('pending', 'planned')",
                [$key])->fetch();
            if (!$song) return [404, ['code' => 'not_found', 'error' => 'Song not found.'], false];
            if (suggest_moderation($song['title'], $song['provider_author']) === 'block') {
                return [400, ['code' => 'declined', 'error' => "This song can't be suggested."], false];
            }
            $has = suggest_query($pdo, 'SELECT 1 FROM song_votes WHERE track_key=? AND voter_key=?', [$key, $voter])->fetchColumn() !== false;
            $target = $wantVoted ?? !$has;
            if ($target === $has) {
                return [200, ['track_key' => $key, 'voted' => $has, 'vote_count' => (int)$song['vote_count']], false];
            }
            if (!$target) {
                suggest_query($pdo, 'DELETE FROM song_votes WHERE track_key=? AND voter_key=?', [$key, $voter]);
                suggest_query($pdo, 'UPDATE song_suggestions SET vote_count=max(0, (SELECT count(*) FROM song_votes WHERE track_key=?)) WHERE track_key=?', [$key, $key]);
                $count = (int)suggest_query($pdo, 'SELECT vote_count FROM song_suggestions WHERE track_key=?', [$key])->fetchColumn();
                return [200, ['track_key' => $key, 'voted' => false, 'vote_count' => $count], false];
            }
            if ($remaining === 0) {
                return [429, ['code' => 'quota_exceeded', 'error' => 'Daily song vote limit reached.',
                    'resets_in_sec' => $resets], false];
            }
            suggest_query($pdo, 'INSERT INTO song_votes VALUES (?, ?, ?)', [$key, $voter, $stamp]);
            suggest_query($pdo, 'UPDATE song_suggestions SET vote_count=(SELECT count(*) FROM song_votes WHERE track_key=?), last_requested_at=? WHERE track_key=?',
                [$key, $stamp, $key]);
            suggest_charge($pdo, $day, $identity, 'song');
            $count = (int)suggest_query($pdo, 'SELECT vote_count FROM song_suggestions WHERE track_key=?', [$key])->fetchColumn();
            return [200, ['track_key' => $key, 'voted' => true, 'vote_count' => $count], false];
        }
        if ($action === 'feature') {
            $key = $identity['user'];
            if (suggest_query($pdo, 'SELECT id FROM feature_suggestions WHERE submitter_key=? AND request_id=?',
                [$key, $requestId])->fetchColumn() !== false) {
                return [200, suggest_feature_quota($remaining, $resets), false];
            }
            if ($remaining === 0) {
                return [429, ['code' => 'quota_exceeded', 'error' => 'Daily bug report limit reached.'] +
                    suggest_feature_quota(0, $resets), false];
            }
            suggest_query($pdo, 'INSERT INTO feature_suggestions
                (submitter_key, request_id, category, title, body, platform, browser, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [$key, $requestId, $category, $title, $description, $platform, $browser, $stamp]);
            suggest_charge($pdo, $day, $identity, 'feature');
            return [200, suggest_feature_quota($remaining - 1, $resets), false];
        }

        $key = $track['track_key'];
        $voter = $identity['voter'];
        $metadata = suggest_cached_metadata($pdo, $key);
        $key = $metadata['vote_key'] ?? $key;
        if ($metadata !== null) {
            $curStatus = suggest_query($pdo, 'SELECT status FROM song_suggestions WHERE track_key=?', [$key])->fetchColumn();
            if ($curStatus === 'declined') {
                return [400, ['code' => 'declined', 'error' => 'This song was already reviewed and declined.'], false];
            }
            if (suggest_moderation($metadata['title'], $metadata['provider_author']) === 'block') {
                return [400, ['code' => 'declined', 'error' => "This song can't be suggested."], false];
            }
            if ($curStatus === 'added') {
                return [400, ['code' => 'added', 'error' => 'Good news: this song is already on Umadle! Find it in Free mode.'], false];
            }
        }
        $response = suggest_track_response($track) + ['track_key' => $key] + suggest_public_metadata($metadata);
        if (suggest_query($pdo, 'SELECT 1 FROM song_votes WHERE track_key=? AND voter_key=?',
            [$key, $voter])->fetchColumn() !== false) {
            $count = (int)suggest_query($pdo, 'SELECT vote_count FROM song_suggestions WHERE track_key=?', [$key])->fetchColumn();
            return [200, $response + ['already_voted' => true, 'vote_count' => $count], false];
        }
        if ($remaining === 0) {
            return [429, ['code' => 'quota_exceeded', 'error' => 'Daily song vote limit reached.',
                'resets_in_sec' => $resets], false];
        }
        if ($metadata === null) {
            suggest_query($pdo, 'INSERT INTO song_suggestions
                (track_key, provider, track_id, canonical_url, created_at, last_requested_at) VALUES (?, ?, ?, ?, ?, ?)',
                [$key, $track['provider'], $track['track_id'], $track['canonical_url'], $stamp, $stamp]);
        }
        suggest_query($pdo, 'INSERT INTO song_votes VALUES (?, ?, ?)', [$key, $voter, $stamp]);
        suggest_query($pdo, 'UPDATE song_suggestions SET vote_count=vote_count+1, last_requested_at=? WHERE track_key=?',
            [$stamp, $key]);
        suggest_charge($pdo, $day, $identity, 'song');
        $count = (int)suggest_query($pdo, 'SELECT vote_count FROM song_suggestions WHERE track_key=?', [$key])->fetchColumn();
        return [200, $response + ['already_voted' => false, 'vote_count' => $count], $metadata === null];
    });

    // Only the first insert claims the metadata fetch. Release the SQLite write lock before network I/O.
    if ($fetch) {
        $metadata = suggest_metadata($track);
        $blocked = suggest_moderation($metadata['title'], $metadata['provider_author']) === 'block';
        try {
            $updated = suggest_query($pdo, "UPDATE song_suggestions SET title=?, provider_author=?, metadata_state=?
                WHERE track_key=? AND metadata_state='pending'",
                [$metadata['title'], $metadata['provider_author'],
                    ($metadata['title'] ?? $metadata['provider_author']) !== null ? 'ready' : 'unavailable',
                    $track['track_key']]);
            if (!$updated->rowCount()) {
                suggest_query($pdo, 'UPDATE song_aliases SET title=?, provider_author=? WHERE track_key=?',
                    [$metadata['title'], $metadata['provider_author'], $track['track_key']]);
            }
        } catch (PDOException $e) {
            error_log('Suggestions metadata update failed: ' . $e->getMessage());
        }
        $response = array_replace($response, $metadata);
        if ($blocked) {
            suggest_query($pdo, "UPDATE song_suggestions SET status='declined' WHERE track_key=?", [$response['track_key']]);
            suggest_error(400, 'declined', "This song can't be suggested.");
        }
    }
    suggest_reply($status, $response);
} catch (Throwable $e) {
    error_log('Suggestions API: ' . $e->getMessage());
    suggest_error(503, 'unavailable', 'Suggestions are temporarily unavailable. Try again shortly.');
}
