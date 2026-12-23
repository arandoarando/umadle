<?php
// The visitor's address, for rate limits and stats (sync.php, share.php, hit.php, suggest-lib.php, stats.php).
// Trusts CF-Connecting-IP only when REMOTE_ADDR belongs to Cloudflare's published IP ranges
// (https://www.cloudflare.com/ips-v4, ips-v6), and X-Forwarded-For only from a private/loopback
// proxy, so direct callers cannot spoof their address.
// IPv6 addresses come back as their /64, so rotating privacy addresses can't dodge a limit.

if (PHP_SAPI !== 'cli' && realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
  http_response_code(404);
  exit;
}

function ip_in_cidrs(string $ip, array $cidrs): bool {
  $bin = @inet_pton($ip);
  if ($bin === false) return false;
  $len = strlen($bin);
  foreach ($cidrs as $cidr) {
    [$net, $bits] = explode('/', $cidr, 2);
    $netBin = @inet_pton($net);
    if ($netBin === false || strlen($netBin) !== $len) continue;
    $bits = (int)$bits;
    $bytes = intdiv($bits, 8);
    if ($bytes > 0 && substr($bin, 0, $bytes) !== substr($netBin, 0, $bytes)) continue;
    $rem = $bits % 8;
    if ($rem === 0) return true;
    $mask = (0xff << (8 - $rem)) & 0xff;
    if ((ord($bin[$bytes]) & $mask) === (ord($netBin[$bytes]) & $mask)) return true;
  }
  return false;
}

function client_ip(): string {
  static $cfCidrs = [
    // Cloudflare IPv4
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
    '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
    '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
    '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    // Cloudflare IPv6
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
    '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
  ];
  $ip = $_SERVER['REMOTE_ADDR'] ?? '';
  $cf = $_SERVER['HTTP_CF_CONNECTING_IP'] ?? '';
  if (is_string($cf) && $cf !== '' && filter_var($cf, FILTER_VALIDATE_IP) && ip_in_cidrs($ip, $cfCidrs)) {
    $ip = $cf;
  } else {
    $isProxy = $ip !== '' && filter_var($ip, FILTER_VALIDATE_IP) !== false &&
      filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false;
    $xff = $isProxy ? ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '') : '';
    if (is_string($xff) && $xff !== '') {
      foreach (array_reverse(explode(',', $xff)) as $part) {
        $cand = trim($part);
        if (filter_var($cand, FILTER_VALIDATE_IP)) { $ip = $cand; break; }
      }
    }
  }
  $bin = @inet_pton($ip);
  if ($bin !== false && strlen($bin) === 16) return inet_ntop(substr($bin, 0, 8) . str_repeat("\0", 8)) . '/64';
  return $ip;
}
