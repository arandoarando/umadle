<?php
declare(strict_types=1);

ini_set('display_errors', '0');
header('Content-Type: text/html; charset=utf-8');
header('X-Robots-Tag: noindex');
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
header('X-Frame-Options: DENY');
require __DIR__ . '/suggest-lib.php';

function admin_escape($value): string {
    return htmlspecialchars((string)$value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function admin_cookie(string $name, string $value, int $expires): void {
    setcookie($name, $value, ['expires' => $expires, 'path' => '/suggestions-admin.php',
        'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
}

function admin_redirect(string $query = ''): void {
    header('Location: suggestions-admin.php' . $query, true, 303);
    exit;
}

function admin_secret(): string {
    $file = suggest_dir() . '/admin-key';
    $handle = @fopen($file, 'c+b');
    if (!$handle) throw new RuntimeException('Could not open suggestions admin key');
    try {
        if (!flock($handle, LOCK_EX)) throw new RuntimeException('Could not lock suggestions admin key');
        $key = trim((string)stream_get_contents($handle));
        if ($key === '') {
            $key = bin2hex(random_bytes(32));
            @chmod($file, 0600);
            if (fwrite($handle, $key) !== strlen($key) || !fflush($handle)) {
                throw new RuntimeException('Could not save suggestions admin key');
            }
        }
        return $key;
    } finally {
        fclose($handle);
    }
}

function admin_login(string $key): void {
    $payload = (time() + 30 * 86400) . '.' . bin2hex(random_bytes(32));
    admin_cookie('uma_suggest_admin', $payload . '.' . hash_hmac('sha256', 'admin:' . $payload, $key),
        time() + 30 * 86400);
    admin_cookie('uma_suggest_login', '', time() - 3600);
    admin_redirect();
}

function admin_pin(string $pin): string {
    $suggDir = suggest_dir();
    $pinFile = is_file($suggDir . '/pin') ? $suggDir . '/pin' : dirname(__DIR__) . '/stats/pin';
    $hash = trim(@file_get_contents($pinFile) ?: '');
    if ($hash === '') return 'PIN sign-in is unavailable.';
    $handle = @fopen($suggDir . '/pin-fails.json', 'c+');
    if (!$handle) return 'PIN sign-in is temporarily unavailable.';
    try {
        if (!flock($handle, LOCK_EX)) return 'PIN sign-in is temporarily unavailable.';
        $hour = gmdate('Y-m-d-H');
        $ip = suggest_client_ip();
        $fails = json_decode(stream_get_contents($handle), true);
        if (($fails['hour'] ?? '') !== $hour) $fails = ['hour' => $hour, 'all' => 0, 'ip' => []];
        if ($fails['all'] >= 20 || ($fails['ip'][$ip] ?? 0) >= 3) return 'Too many tries. Wait until the next hour.';
        if (strlen($pin) <= 72 && password_verify($pin, $hash)) return '';
        $fails['all']++;
        $fails['ip'][$ip] = ($fails['ip'][$ip] ?? 0) + 1;
        $data = json_encode($fails, JSON_THROW_ON_ERROR);
        if (!rewind($handle) || fwrite($handle, $data) !== strlen($data) ||
            !ftruncate($handle, strlen($data)) || !fflush($handle)) {
            return 'PIN sign-in is temporarily unavailable.';
        }
        return 'Wrong PIN.';
    } finally {
        fclose($handle);
    }
}

function admin_filter($value): string {
    return in_array($value, array_merge(['all'], SUGGEST_STATUSES), true) ? $value : 'pending';
}

function admin_filters(string $field, string $selected, array $query, string $anchor, string $label): void {
    echo '<nav class="filters" aria-label="' . admin_escape($label) . '">';
    foreach (array_merge(SUGGEST_STATUSES, ['all']) as $status) {
        $query[$field] = $status;
        echo '<a href="?' . admin_escape(http_build_query($query)) . '#' . $anchor . '"' .
            ($status === $selected ? ' aria-current="page"' : '') . '>' . ucfirst($status) . '</a>';
    }
    echo '</nav>';
}

function admin_status_form(string $kind, string $id, string $status, string $csrf, string $itemTitle = ''): void {
    $label = $itemTitle !== '' ? 'Change status for ' . $itemTitle : 'Change status';
    ?>
    <form method="post" class="status-btns" role="group" aria-label="<?= admin_escape($label) ?>">
      <input type="hidden" name="csrf" value="<?= admin_escape($csrf) ?>">
      <input type="hidden" name="action" value="<?= $kind ?>">
      <input type="hidden" name="id" value="<?= admin_escape($id) ?>">
      <?php foreach (SUGGEST_STATUSES as $option): ?>
        <button type="submit" name="status" value="<?= $option ?>" class="st-btn st-<?= $option ?>"<?= $option === $status ? ' aria-pressed="true"' : ' aria-pressed="false"' ?>><?= ucfirst($option) ?></button>
      <?php endforeach ?>
    </form>
    <?php
}

function admin_feature_status(PDO $pdo, string $id, string $status, bool $edit): string {
    $text = '';
    $note = null;
    if (in_array($status, ['added', 'planned'], true)) {
        $submitted = $_POST['public_text'] ?? null;
        if (!is_string($submitted) || preg_match('/\R/u', $submitted) !== 0) {
            return 'Enter public text on a single line.';
        }
        $text = preg_replace('/\p{Cc}/u', '', $submitted);
        $text = preg_replace('/^\h+|\h+$/u', '', $text);
        if (preg_match_all('/./us', $text) > 200) return 'Public text is limited to 200 characters.';
        if ($text === '' && $status === 'added') return 'Enter public text to publish.';
    }
    if ($status === 'planned' && $text !== '') {
        $submitted = $_POST['public_note'] ?? '';
        if (!is_string($submitted) || preg_match('//u', $submitted) !== 1) return 'Enter a valid comment.';
        $submitted = str_replace(["\r\n", "\u{2028}", "\u{2029}"], "\n", $submitted);
        $submitted = preg_replace('/(?!\n)\p{Cc}/u', '', $submitted);
        $submitted = preg_replace('/^\h+|\h+$/mu', '', $submitted);
        $submitted = trim(preg_replace('/\n{3,}/', "\n\n", $submitted), "\n");
        if (preg_match_all('/./us', $submitted) > 300) return 'Comment is limited to 300 characters.';
        if (substr_count($submitted, "\n") > 2) return 'Comment is limited to 3 lines.';
        $note = $submitted === '' ? null : $submitted;
    }
    $updated = suggest_write($pdo, static function () use ($pdo, $id, $status, $text, $note, $edit): bool {
        if ($edit) {
            return suggest_query($pdo, "UPDATE feature_suggestions SET public_text=NULLIF(?, ''), public_note=?,
                public_at=CASE WHEN ? = '' THEN NULL ELSE public_at END
                WHERE id=? AND status=? AND public_text <> ''",
                [$text, $note, $text, $id, $status])->rowCount() > 0;
        }
        if ($text === '') {
            return suggest_query($pdo, 'UPDATE feature_suggestions SET status=?, public_text=NULL, public_at=NULL, public_note=NULL WHERE id=?',
                [$status, $id])->rowCount() > 0;
        }
        $now = gmdate('Y-m-d\TH:i:s\Z');
        return suggest_query($pdo, "UPDATE feature_suggestions SET
            public_at=CASE WHEN status=? AND public_text <> '' THEN COALESCE(public_at, ?) ELSE ? END,
            status=?, public_text=?, public_note=? WHERE id=?", [
                $status, $now, $now, $status, $text, $note, $id,
            ])->rowCount() > 0;
    });
    if (!$updated) return 'This suggestion has changed or no longer exists. Reload the page and try again.';
    if ($text !== '') return 'published';
    return $edit ? 'removed' : 'saved';
}

function admin_feature_controls(array $feature, string $csrf, string $cancelUrl): void {
    $id = (int)$feature['id'];
    $status = $feature['status'];
    $public = in_array($status, ['added', 'planned'], true) && ($feature['public_text'] ?? '') !== '';
    ?>
    <p><strong>Status:</strong> <?= ucfirst($status) ?> &middot;
      <?php if ($public): ?>
        <strong>Public:</strong> <?= admin_escape($feature['public_text']) ?> &middot;
        <time datetime="<?= admin_escape($feature['public_at']) ?>"><?= admin_escape(str_replace(['T', 'Z'], [' ', ' UTC'], $feature['public_at'] ?? '')) ?></time>
      <?php else: ?>
        Private
      <?php endif ?>
    </p>
    <?php if ($public && $status === 'planned' && ($feature['public_note'] ?? '') !== ''): ?>
      <p class="feature-note"><strong>Comment:</strong> <?= admin_escape($feature['public_note']) ?></p>
    <?php endif ?>
    <div class="feature-actions">
    <form method="post" class="inline-form">
      <input type="hidden" name="csrf" value="<?= admin_escape($csrf) ?>">
      <input type="hidden" name="id" value="<?= $id ?>">
      <input type="hidden" name="action" value="feature">
      <?php foreach (['pending', 'declined'] as $option): ?>
        <button type="submit" name="status" value="<?= $option ?>" class="st-btn st-<?= $option ?>" aria-pressed="<?= $option === $status ? 'true' : 'false' ?>"><?= ucfirst($option) ?></button>
      <?php endforeach ?>
    </form>
    <?php foreach (['added' => 'Added', 'planned' => 'Planned'] + ($public ? ['edit' => 'Edit public text'] : []) as $option => $label): ?>
      <?php
      $edit = $option === 'edit';
      $target = $edit ? $status : $option;
      $field = "public-text-$id-$option";
      ?>
      <details class="feature-public<?= $edit ? ' edit' : '' ?>" name="pub-<?= $id ?>">
        <summary class="st-btn st-<?= $target ?>"<?= !$edit && $target === $status ? ' aria-current="true"' : '' ?>><?= $label ?></summary>
        <form method="post">
          <input type="hidden" name="csrf" value="<?= admin_escape($csrf) ?>">
          <input type="hidden" name="action" value="<?= $edit ? 'feature_edit' : 'feature' ?>">
          <input type="hidden" name="id" value="<?= $id ?>">
          <input type="hidden" name="status" value="<?= $target ?>">
          <p><label for="<?= $field ?>"><?= $edit ? 'Public text' : 'Public text for ' . ucfirst($target) ?></label>
            <input id="<?= $field ?>" name="public_text" type="text" maxlength="200" value="<?= admin_escape($feature['public_text'] ?? $feature['title']) ?>"<?= $target === 'added' ? ' required' : '' ?>>
          </p>
          <?php if ($target === 'planned'): ?>
            <p><label for="<?= $field ?>-note">Comment (optional)</label>
              <textarea id="<?= $field ?>-note" name="public_note" rows="3" maxlength="300"><?= admin_escape($feature['public_note'] ?? '') ?></textarea>
            </p>
          <?php endif ?>
          <p class="hint"><?= $target === 'planned' ? 'Shown publicly with the time. Leave blank to keep it private.' : 'Shown publicly with the time.' ?></p>
          <button type="submit">Publish</button>
          <a href="<?= admin_escape($cancelUrl . '#feature-' . $id) ?>">Cancel</a>
        </form>
      </details>
    <?php endforeach ?>
    <?php if ($public): ?>
      <form method="post" class="inline-form">
        <input type="hidden" name="csrf" value="<?= admin_escape($csrf) ?>">
        <input type="hidden" name="id" value="<?= $id ?>">
        <button type="submit" name="action" value="feature_remove" class="st-btn st-remove">Remove from public</button>
      </form>
    <?php endif ?>
    </div>
    <?php
}

$key = admin_secret();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$cookie = $_COOKIE['uma_suggest_admin'] ?? '';
$authorized = $key !== '' && is_string($cookie) &&
    preg_match('/^(\d{1,12}\.[a-f0-9]{64})\.([a-f0-9]{64})$/D', $cookie, $match) &&
    (int)$match[1] > time() && hash_equals(hash_hmac('sha256', 'admin:' . $match[1], $key), $match[2]);

$error = '';
$csrf = '';
// While song requests are closed (SONG_REQUESTS_OPEN in suggest-lib.php) it opens on Features; Songs still
// lists the backlog to work through.
$tab = in_array($_GET['tab'] ?? '', ['songs', 'features'], true) ? $_GET['tab'] : (SONG_REQUESTS_OPEN ? 'songs' : 'features');
$songFilter = admin_filter($_GET['songs'] ?? null);
$featureFilter = admin_filter($_GET['features'] ?? null);
$filters = ['tab' => $tab, 'songs' => $songFilter, 'features' => $featureFilter];
$notice = ['saved' => 'Status saved.', 'merged' => 'Duplicate votes merged.',
    'published' => 'Published.', 'removed' => 'Removed from public.'];
$cancelUrl = '?' . http_build_query($filters + ['cancel' => ($_GET['cancel'] ?? '') === '1' ? '0' : '1']);
$message = $_GET['result'] ?? '';
$message = is_string($message) ? ($notice[$message] ?? '') : '';

try {
    if ($authorized) {
        $csrf = hash_hmac('sha256', 'csrf:' . $cookie, $key);
    } elseif ($key !== '') {
        $nonce = $_COOKIE['uma_suggest_login'] ?? '';
        if (!is_string($nonce) || !preg_match('/^[a-f0-9]{64}$/D', $nonce)) {
            $nonce = bin2hex(random_bytes(32));
            admin_cookie('uma_suggest_login', $nonce, time() + 3600);
        }
        $csrf = hash_hmac('sha256', 'login-csrf:' . $nonce, $key);
    }
    if ($method === 'POST') {
        $submitted = $_POST['csrf'] ?? '';
        if ($csrf === '' || !is_string($submitted) || !hash_equals($csrf, $submitted) || !suggest_same_origin()) {
            http_response_code(403);
            $error = 'The form expired or came from another site. Reload the page and try again.';
        } elseif (!$authorized) {
            $pin = $_POST['pin'] ?? '';
            $error = admin_pin(is_string($pin) ? $pin : '');
            if ($error === '') admin_login($key);
        } else {
            $pdo = suggest_db();
            $action = $_POST['action'] ?? '';
            $id = $_POST['id'] ?? '';
            $status = $_POST['status'] ?? '';
            if ($action === 'merge') {
                $target = $_POST['target_track_key'] ?? '';
                $source = $_POST['source_track_key'] ?? '';
                if (is_string($source) && is_string($target) && suggest_merge($pdo, $source, $target)) {
                    admin_redirect('?' . http_build_query($filters + ['result' => 'merged']) . '#songs');
                }
                $error = 'Choose two different existing tracks.';
            } elseif (in_array($action, ['feature', 'feature_edit', 'feature_remove'], true) &&
                is_string($id) && ctype_digit($id)) {
                $redir = ['tab' => 'features'] + $filters;
                if ($action === 'feature_remove') {
                    $removed = suggest_write($pdo, static function () use ($pdo, $id): bool {
                        return suggest_query($pdo, 'UPDATE feature_suggestions SET public_text=NULL, public_at=NULL, public_note=NULL WHERE id=?',
                            [$id])->rowCount() > 0;
                    });
                    $result = $removed ? 'removed' : 'This suggestion no longer exists.';
                } elseif (in_array($status, $action === 'feature_edit' ? ['added', 'planned'] : SUGGEST_STATUSES, true)) {
                    $result = admin_feature_status($pdo, $id, $status, $action === 'feature_edit');
                } else {
                    $result = 'Choose a valid status.';
                }
                if (isset($notice[$result])) {
                    admin_redirect('?' . http_build_query($redir + ['result' => $result]) . '#features');
                }
                $error = $result;
            } elseif ($action === 'song' && is_string($id) && $id !== '' &&
                in_array($status, SUGGEST_STATUSES, true)) {
                if (suggest_query($pdo, 'UPDATE song_suggestions SET status=? WHERE track_key=?', [$status, $id])->rowCount()) {
                    admin_redirect('?' . http_build_query(['tab' => 'songs'] + $filters + ['result' => 'saved']) . '#songs');
                }
                $error = 'This suggestion no longer exists.';
            } else {
                $error = 'Choose a valid action and status.';
            }
            http_response_code(400);
        }
    }

    if ($authorized) {
        $pdo = $pdo ?? suggest_db();
        $export = $_GET['export'] ?? '';
        if ($method === 'GET' && in_array($export, ['json', 'md'], true)) {
            $data = $export === 'json' ? suggest_export_json($pdo) : suggest_export_markdown($pdo);
            header('Content-Type: ' . ($export === 'json' ? 'application/json' : 'text/markdown') . '; charset=utf-8');
            header('Content-Disposition: attachment; filename="suggestions.' . $export . '"');
            echo $data;
            exit;
        }
        // The project a Studio report came with, to open in Studio.
        $wanted = $_GET['project'] ?? '';
        if ($method === 'GET' && is_string($wanted) && ctype_digit($wanted)) {
            $data = suggest_query($pdo, 'SELECT data FROM report_projects WHERE report_id=?', [$wanted])->fetchColumn();
            if (is_string($data)) {
                header('Content-Type: application/octet-stream');
                header('X-Content-Type-Options: nosniff');
                header('Content-Disposition: attachment; filename="report-' . $wanted . '.umastudio"');
                header('Content-Length: ' . strlen($data));
                echo $data;
                exit;
            }
            $error = 'That report has no project with it.';
        }
        $songs = suggest_rows($pdo, 'song', $songFilter === 'all' ? null : $songFilter);
        $features = suggest_rows($pdo, 'feature', $featureFilter === 'all' ? null : $featureFilter);
        $summary = $pdo->query("SELECT COUNT(*) AS songs, COALESCE(SUM(vote_count),0) AS votes,
            COUNT(CASE WHEN status='pending' THEN 1 END) AS pending_songs,
            (SELECT COUNT(*) FROM feature_suggestions WHERE status='pending') AS pending_features
            FROM song_suggestions")->fetch();
        $mergeTracks = $pdo->query('SELECT track_key, title, provider, vote_count, status FROM song_suggestions
            ORDER BY vote_count DESC, title COLLATE NOCASE, track_key')->fetchAll();
        $markdown = suggest_export_markdown($pdo);
    }
} catch (Throwable $e) {
    error_log('Suggestions admin: ' . $e->getMessage());
    http_response_code(503);
    $error = 'Suggestions are temporarily unavailable.';
    unset($summary);
}
?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Suggestions Box admin</title>
<style>
.closed-note { padding: 10px 12px; border-radius: 10px; background: #fdecf3; border: 1px solid #f3b6cf; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f5f5f9; color: #202035; font: 1rem/1.5 system-ui, sans-serif; }
  main { width: min(100% - 2rem, 66rem); margin: 2rem auto 4rem; }
  h1, h2, h3 { line-height: 1.2; }
  a { color: #45258e; }
  :focus-visible { outline: 3px solid #5a31b0; outline-offset: 3px; }
  .summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: .75rem; }
  .summary > div, .panel, li.card { background: white; border: 1px solid #c9c4d7; border-radius: .6rem; padding: 1rem; }
  .summary dd { margin: 0; font-size: 1.6rem; font-weight: 700; }
  .controls, .filters { display: flex; flex-wrap: wrap; align-items: center; gap: .65rem; }
  .filters a { padding: .35rem .65rem; text-decoration: none; border-radius: .35rem; }
  .filters a:hover { background: #ede7fc; }
  .filters a[aria-current] { background: #45258e; color: white; }
  .tabs { display: flex; gap: .5rem; margin: 1.25rem 0 1rem; border-bottom: 2px solid #d9d4e4; }
  .tabs a { padding: .6rem 1.1rem; font-weight: 700; text-decoration: none; color: #524b63; border-bottom: 3px solid transparent; margin-bottom: -2px; border-radius: .4rem .4rem 0 0; }
  .tabs a:hover { background: #f3effc; color: #2b1759; }
  .tabs a[aria-current] { color: #45258e; border-bottom-color: #45258e; background: white; }
  .tabs .pill { display: inline-block; margin-left: .4rem; padding: .05rem .45rem; border-radius: 999px; font-size: .8rem; background: #ede7fc; color: #45258e; }
  .status-btns { display: flex; flex-wrap: wrap; gap: .4rem; margin-top: .65rem; }
  .st-btn { padding: .3rem .75rem; font-size: .88rem; font-weight: 600; border-radius: 999px; background: #f5f3f9; color: #3c364b; border: 1px solid #c9c4d7; transition: background .12s, color .12s, border-color .12s; }
  .st-btn:hover { border-color: #5a31b0; background: #ede7fc; color: #2b1759; }
  .st-btn[aria-pressed="true"] { color: white; border-color: transparent; }
  .st-pending[aria-pressed="true"] { background: #5a31b0; }
  .st-planned[aria-pressed="true"] { background: #1d5fb8; }
  .st-added[aria-pressed="true"] { background: #1c7c46; }
  .st-declined[aria-pressed="true"] { background: #9c2b3c; }
  section, details { margin-block: 1.25rem; }
  details.diag { margin-block: .5rem; } details.diag pre { max-height: 24rem; overflow: auto; font-size: .75rem; background: #f6f4fa; padding: .5rem; border-radius: .4rem; white-space: pre-wrap; word-break: break-all; }
  button, input, select, textarea { font: inherit; border-radius: .35rem; padding: .4rem .6rem; }
  input, select, textarea { max-width: 100%; border: 1px solid #767184; background: white; color: inherit; }
  button { background: #45258e; color: white; border: 1px solid transparent; cursor: pointer; }
  summary { cursor: pointer; }
  .cards { display: grid; gap: .6rem; padding: 0; list-style: none; }
  .card { overflow-wrap: anywhere; }
  .card h3 { margin: 0; }
  .badge { display: inline-block; background: #ede7fc; padding: .1rem .5rem; border-radius: .3rem; }
  .badge.studio { background: #fbdcea; color: #851a4c; font-weight: 600; }
  .body { white-space: pre-wrap; }
  .device { color: #5b5b78; font-size: .9rem; }
  .feature-actions { display: flex; flex-wrap: wrap; align-items: flex-start; gap: .4rem; margin-top: .65rem; }
  .feature-actions .inline-form { display: contents; }
  .feature-public { margin: 0; }
  .feature-public summary { list-style: none; }
  .feature-public summary::-webkit-details-marker { display: none; }
  .feature-public.edit summary { border-style: dashed; }
  .feature-public[open] { order: 1; flex-basis: 100%; }
  .feature-public[open] summary { border-color: #5a31b0; background: #ede7fc; color: #2b1759; }
  .feature-public form { margin-top: .5rem; padding: .75rem; border: 1px solid #d9d4e4; border-radius: .5rem; background: #faf9fc; }
  .feature-public form p { margin: 0 0 .5rem; }
  .feature-public label { display: block; font-weight: 600; margin-bottom: .25rem; }
  .feature-public input[type="text"] { width: 100%; }
  .feature-public .hint { color: #5f5970; font-size: .9rem; }
  .feature-note { white-space: pre-line; overflow-wrap: anywhere; }
  .st-added[aria-current="true"] { background: #1c7c46; color: white; border-color: transparent; }
  .st-planned[aria-current="true"] { background: #1d5fb8; color: white; border-color: transparent; }
  .st-remove { color: #9c2b3c; }
  .st-remove:hover { border-color: #9c2b3c; background: #fbeef0; color: #7a1f2e; }
  textarea { width: 100%; }
  .error { color: #8a1531; }
  @media (max-width: 32rem) { main { margin-top: 1rem; } }
</style>
</head>
<body>
<main>
<h1>Suggestions Box admin</h1>
<?php if ($error !== ''): ?><p class="error" role="alert"><?= admin_escape($error) ?></p><?php endif ?>
<?php if (!$authorized): ?>
  <?php if ($key === ''): ?>
    <p>Sign-in is unavailable until the visitor stats key is configured.</p>
  <?php else: ?>
    <form method="post" class="controls">
      <input type="hidden" name="csrf" value="<?= admin_escape($csrf) ?>">
      <label for="pin">Admin PIN</label>
      <input id="pin" name="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="72" required>
      <button type="submit">Sign in</button>
    </form>
  <?php endif ?>
<?php elseif (isset($summary)): ?>
  <?php if ($message !== ''): ?><p role="status"><?= admin_escape($message) ?></p><?php endif ?>
  <dl class="summary" aria-label="Suggestion totals">
    <div><dt>Unique songs</dt><dd><?= (int)$summary['songs'] ?></dd></div>
    <div><dt>Total song votes</dt><dd><?= (int)$summary['votes'] ?></dd></div>
    <div><dt>Pending songs</dt><dd><?= (int)$summary['pending_songs'] ?></dd></div>
    <div><dt>Pending bug reports &amp; features</dt><dd><?= (int)$summary['pending_features'] ?></dd></div>
  </dl>

  <section class="panel" aria-labelledby="export-heading">
    <h2 id="export-heading">Export suggestions</h2>
    <div class="controls">
      <a href="?export=json" download>Download JSON</a>
      <a href="?export=md" download>Download Markdown</a>
      <button type="button" id="copy" hidden>Copy Markdown</button>
      <span id="copy-status" role="status"></span>
    </div>
    <details id="markdown-preview">
      <summary>Markdown preview</summary>
      <label for="markdown">Markdown export</label>
      <textarea id="markdown" rows="8" readonly><?= "\n" . admin_escape($markdown) ?></textarea>
    </details>
    <details>
      <summary>Open the database over SSH</summary>
      <code>sqlite3 ~/suggestions/suggestions.db</code>
    </details>
  </section>

  <nav class="tabs" aria-label="Suggestion sections">
    <a href="?<?= admin_escape(http_build_query(['tab' => 'songs'] + $filters)) ?>"<?= $tab === 'songs' ? ' aria-current="page"' : '' ?>>Songs<?= SONG_REQUESTS_OPEN ? '' : ' (closed)' ?> <span class="pill"><?= (int)$summary['pending_songs'] ?></span></a>
    <a href="?<?= admin_escape(http_build_query(['tab' => 'features'] + $filters)) ?>"<?= $tab === 'features' ? ' aria-current="page"' : '' ?>>Bugs &amp; features <span class="pill"><?= (int)$summary['pending_features'] ?></span></a>
  </nav>

  <?php if ($tab === 'songs'): ?>
  <section id="songs" aria-labelledby="songs-heading">
    <h2 id="songs-heading">Song suggestions</h2>
    <?php if (!SONG_REQUESTS_OPEN): ?><p class="closed-note"><strong>Song requests are closed.</strong></p><?php endif ?>
    <?php admin_filters('songs', $songFilter, $filters, 'songs', 'Song status filters'); ?>
    <?php if (!$songs): ?><p>No songs with this filter.</p><?php endif ?>
    <ol class="cards" role="list">
    <?php foreach ($songs as $rank => $song): ?>
      <li class="card">
        <h3><?= $rank + 1 ?>. <a href="<?= admin_escape($song['canonical_url']) ?>" target="_blank" rel="noopener noreferrer"><?= admin_escape($song['title'] ?: $song['track_key']) ?></a></h3>
        <p><?= admin_escape($song['artist'] ?: $song['provider_author'] ?: '') ?>
          <?php if ($song['loop_seconds'] !== null): ?>&middot; Loop from <?= sprintf('%d:%02d', intdiv((int)$song['loop_seconds'], 60), $song['loop_seconds'] % 60) ?><?php endif ?></p>
        <?php admin_status_form('song', $song['track_key'], $song['status'], $csrf, $song['title'] ?: $song['track_key']); ?>
      </li>
    <?php endforeach ?>
    </ol>
    <?php if (count($mergeTracks) > 1): ?>
    <details class="panel">
      <summary>Merge duplicate</summary>
      <p>Move votes into the song you want to keep. Votes from the same voter count once.</p>
      <form method="post">
        <input type="hidden" name="csrf" value="<?= admin_escape($csrf) ?>">
        <input type="hidden" name="action" value="merge">
        <?php foreach (['source_track_key' => 'Duplicate song', 'target_track_key' => 'Song to keep'] as $field => $label): ?>
          <p><label for="<?= $field ?>"><?= $label ?></label>
          <select id="<?= $field ?>" name="<?= $field ?>" required>
            <option value="">Choose a song</option>
            <?php foreach ($mergeTracks as $track): ?>
              <option value="<?= admin_escape($track['track_key']) ?>"><?= admin_escape(($track['title'] ?: $track['track_key']) . ' — ' . ($track['provider'] === 'youtube' ? 'YouTube' : 'Spotify') . ' — ' . (int)$track['vote_count'] . ' votes') ?></option>
            <?php endforeach ?>
          </select></p>
        <?php endforeach ?>
        <button type="submit">Merge duplicate</button>
      </form>
    </details>
    <?php endif ?>
  </section>
  <?php else: ?>
  <section id="features" aria-labelledby="features-heading">
    <h2 id="features-heading">Bug reports &amp; feature requests</h2>
    <?php admin_filters('features', $featureFilter, $filters, 'features', 'Feature status filters'); ?>
    <?php if (!$features): ?><p>No feature requests with this filter.</p><?php endif ?>
    <ul class="cards" role="list">
    <?php foreach ($features as $feature): ?>
      <li class="card" id="feature-<?= (int)$feature['id'] ?>">
        <h3><?= admin_escape($feature['title']) ?></h3>
        <p><span class="badge<?= $feature['category'] === 'studio' ? ' studio' : '' ?>"><?= admin_escape(SUGGEST_CATEGORY_LABELS[$feature['category']] ?? ucfirst($feature['category'])) ?></span>
          <time datetime="<?= admin_escape($feature['created_at']) ?>"><?= admin_escape(str_replace(['T', 'Z'], [' ', ' UTC'], $feature['created_at'])) ?></time>
        </p>
        <?php $device = implode(' · ', array_filter([$feature['platform'] ?? '', $feature['browser'] ?? ''], 'strlen')); ?>
        <?php if ($device !== ''): ?><p class="device"><?= admin_escape($device) ?></p><?php endif ?>
        <?php if ($feature['body'] !== ''): ?><p class="body"><?= admin_escape($feature['body']) ?></p><?php endif ?>
        <?php if (($feature['project_size'] ?? null) !== null): ?><p><a href="?project=<?= (int)$feature['id'] ?>">Download their project</a> (<?= max(1, (int)round($feature['project_size'] / 1024)) ?> KB, opens in Studio)</p><?php endif ?>
        <?php $diag = ($feature['diag'] ?? null) !== null ? json_decode($feature['diag'], true) : null; ?>
        <?php if (is_array($diag)): $diagErrors = is_array($diag['errors'] ?? null) ? count($diag['errors']) : 0; $sceneLink = suggest_diag_scene_link($diag); ?>
        <details class="diag"><summary>Diagnostics<?= $diagErrors ? " · $diagErrors error" . ($diagErrors === 1 ? '' : 's') : '' ?></summary>
          <?php if ($sceneLink !== ''): ?><p><a href="<?= admin_escape($sceneLink) ?>" target="_blank" rel="noopener noreferrer">Open their scene</a></p><?php endif ?>
          <pre><?= admin_escape(json_encode(json_decode($feature['diag']), JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) ?></pre>
        </details>
        <?php endif ?>
        <?php admin_feature_controls($feature, $csrf, $cancelUrl); ?>
      </li>
    <?php endforeach ?>
    </ul>
  </section>
  <?php endif ?>

  <script>
    const copy = document.getElementById('copy');
    const markdown = document.getElementById('markdown');
    const copyStatus = document.getElementById('copy-status');
    for (const d of document.querySelectorAll('details.feature-public')) {
      d.addEventListener('toggle', () => {
        if (!d.open) return;
        const input = d.querySelector('input[name="public_text"]');
        input.focus();
        input.select();
      });
      d.querySelector('form a').addEventListener('click', e => {
        e.preventDefault();
        d.open = false;
        d.querySelector('summary').focus();
      });
    }
    copy.hidden = false;
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(markdown.value);
        copyStatus.textContent = 'Markdown copied.';
      } catch {
        document.getElementById('markdown-preview').open = true;
        markdown.focus();
        markdown.select();
        copyStatus.textContent = 'Markdown selected. Use your copy shortcut.';
      }
    });
  </script>
<?php endif ?>
</main>
</body>
</html>
