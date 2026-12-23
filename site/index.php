<?php
// umadle.me's front page: index.html, with a share link's own embed tags (see share.php), or a
// short link (umadle.me/<code>, sent here by .htaccess as ?r=<code>) on to its long one.
require __DIR__ . '/share.php';
if (isset($_GET['r'])) { short_redirect($_GET['r']); exit; }
header('Content-Type: text/html; charset=utf-8');
echo share_page();
