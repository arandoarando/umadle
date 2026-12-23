#!/usr/bin/env bash
# Swaps a new release of the site in on the server, keeping the one before it until the new one is
# live and has passed its checks, so a deploy that goes wrong can be put back (deploy.sh and
# deploy-ionos.sh copy this to the server and run it there; live-check runs here).
#
#   release.sh stage    <base> <name> <profile>   the tar on stdin, unpacked to <base>/.<name>.new with its
#                                                  permissions (and links) set, then checked
#   release.sh promote  <base> <name> <profile>   <name> -> .<name>.prev, .<name>.new -> <name>, checked again;
#                                                  if any of that fails the previous release goes back
#   release.sh rollback <base> <name>             .<name>.prev back as <name> (the failed one kept as .<name>.failed)
#   release.sh finish   <base> <name>             drops .<name>.prev and .<name>.failed
#   release.sh live-check <url> <profile>         the live site answers as it should (from this PC: curl, node)
#
# profile: arando (group webread, 2750/0640), ionos (755/644, and the share-videos and placer-maps links to ~/)
# or plain (as unpacked: for trying this out on temporary folders).
set -euo pipefail

die() { echo "release: $*" >&2; exit 1; }

# A JSON file that parses (php or python3, whichever the server has; just non-empty if neither).
json_ok() {
  if command -v php >/dev/null 2>&1; then php -r 'exit(json_decode(file_get_contents($argv[1])) === null ? 1 : 0);' "$1"
  elif python3 -c '' >/dev/null 2>&1; then python3 -c 'import json, sys; json.load(open(sys.argv[1], encoding="utf-8"))' "$1"
  else [ -s "$1" ]
  fi
}
# Is the release in folder $1 whole? (What the page can't start without, and the server's own files.)
check() {
  local d=$1 profile=$2 f
  for f in index.html privacy.html manifest.json models/index.json anims/index.json score-table.json; do
    [ -s "$d/$f" ] || { echo "release: $d/$f is missing or empty" >&2; return 1; }
  done
  grep -q '</html>' "$d/index.html" || { echo "release: $d/index.html is cut short" >&2; return 1; }
  for f in manifest.json models/index.json anims/index.json; do
    json_ok "$d/$f" || { echo "release: $d/$f isn't valid JSON" >&2; return 1; }
  done
  if [ "$profile" = ionos ]; then
    for f in index.php sync.php share.php cleanup.php client-ip.php .htaccess; do
      [ -s "$d/$f" ] || { echo "release: $d/$f is missing" >&2; return 1; }
    done
    [ -d "$d/share-videos/" ] || { echo "release: $d/share-videos doesn't lead to ~/share-videos" >&2; return 1; }
  fi
}

cmd=${1:-}
# Delta deploys: `plan` runs here (in ./site) against the server's `list`, and writes to <dir>
# send (the files that are new or whose size/mtime changed, one per line) and .release-delete (files the
# server has that aren't in the release any more). tar keeps mtimes, so an unchanged file matches.
if [ "$cmd" = plan ]; then
  dir=${2:?plan dir}; shift 2
  find "$@" -type f -printf '%p\t%s\t%T@\n' |
    awk -F'\t' -v send="$dir/send" -v del="$dir/.release-delete" -v remote="$dir/remote" '
      BEGIN { while ((getline l < remote) > 0) { split(l, a, "\t"); r[a[1]] = a[2] "\t" int(a[3]) } }
      { k = $2 "\t" int($3); if (r[$1] != k) { print $1 > send; n++; } seen[$1] = 1 }
      END { printf "" > send; printf "" > del
            for (p in r) if (!(p in seen)) { print p > del; d++ }
            printf "release: %d changed, %d to delete\n", n, d > "/dev/stderr" }'
  exit 0
fi
if [ "$cmd" = list ]; then
  # The live release's files (not following the share-videos/placer-maps links), for `plan`.
  [ -d "$2/$3" ] && find "$2/$3" -type f -printf '%P\t%s\t%T@\n'
  exit 0
fi
if [ "$cmd" = live-check ]; then
  url=${2:?url} profile=${3:-plain} bust="release=$(date +%s)"
  get() { curl -fsS --max-time 30 -H 'Cache-Control: no-cache' "$1"; }
  get "$url?$bust" | grep -q '</html>' || die "$url didn't come back with the page"
  # Saved to a file first: piped straight into node, a large manifest could come up short on Windows.
  mf=$(mktemp)
  get "${url}manifest.json?$bust" > "$mf" && node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (!m.music?.length) process.exit(1)' "$(cygpath -w "$mf" 2>/dev/null || echo "$mf")" \
    || { echo "manifest: $(wc -c < "$mf") bytes, starts: $(head -c 120 "$mf")" >&2; rm -f "$mf"; die "${url}manifest.json isn't right"; }
  get "${url}models/index.json?$bust" > "$mf" && node -e 'if (!JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).length) process.exit(1)' "$(cygpath -w "$mf" 2>/dev/null || echo "$mf")" \
    || { rm -f "$mf"; die "${url}models/index.json isn't right"; }
  rm -f "$mf"
  if [ "$profile" = ionos ]; then
    get "${url}sync.php?a=me" | node -e 'if (typeof JSON.parse(require("fs").readFileSync(0, "utf8")).configured !== "boolean") process.exit(1)' \
      || die "${url}sync.php isn't answering"
    get "${url}suggest.php?a=quota" | node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); if (!d.ok || typeof d.feature_remaining !== "number") process.exit(1)' \
      || die "${url}suggest.php quota isn't answering"
    get "${url}suggest.php?a=songs" | node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); if (!d.ok || !Array.isArray(d.songs)) process.exit(1)' \
      || die "${url}suggest.php songs isn't answering"
    # The host can keep serving the old PHP for a little while after the swap (opcode cache), so give it time.
    tries=0
    until get "${url}suggest.php?a=features" 2>/dev/null | node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); if (!d.ok || !Array.isArray(d.added) || !Array.isArray(d.planned)) process.exit(1)' 2>/dev/null; do
      tries=$((tries + 1)); [ "$tries" -ge 10 ] && die "${url}suggest.php features isn't answering"
      sleep 10
    done
    if [ "$tries" -gt 0 ]; then echo "release: suggest.php features answered after ${tries} retries"; fi
  fi
  echo "release: $url is up"
  exit 0
fi

base=${2:?base folder} name=${3:?release name} profile=${4:-plain}
case $name in */* | .* | '') die "bad name $name" ;; esac
cd "$base"
new=.$name.new prev=.$name.prev failed=.$name.failed

# Swaps folders $1 and $2 in one step (renameat2's RENAME_EXCHANGE, through python3), so the site is
# never missing between the old release going and the new one coming; false where the server can't.
swap() {
  command -v python3 >/dev/null 2>&1 || return 1
  python3 - "$1" "$2" 2>/dev/null <<'PY'
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
sys.exit(0 if libc.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2) == 0 else 1)
PY
}

rollback() {
  [ -d "$prev" ] || die "no previous release to put back"
  rm -rf "$failed"
  if [ -d "$name" ] && [ ! -L "$name" ] && swap "$prev" "$name"; then mv "$prev" "$failed"
  else
    if [ -e "$name" ] || [ -L "$name" ]; then mv "$name" "$failed"; fi
    mv "$prev" "$name"
  fi
  echo "release: put the previous $name back" >&2
}

case $cmd in
  stage)
    rm -rf "$new"
    if [ "${5:-}" = delta ] && [ -d "$name" ]; then
      # Start from the live release as hard links (no copying, no extra space); tar -U replaces a changed
      # file with a new inode, so the live release never changes under it.
      cp -al "$name" "$new"
      tar -C "$new" -U -xf -
      if [ -f "$new/.release-delete" ]; then
        while IFS= read -r f; do [ -n "$f" ] && rm -f -- "$new/$f"; done < "$new/.release-delete"
        rm -f "$new/.release-delete"
      fi
    else
      mkdir "$new" && tar -C "$new" -xf -
    fi
    case $profile in
      arando)
        chgrp -R webread "$new"
        find "$new" -type d -exec chmod 2750 {} + && find "$new" -type f -exec chmod 0640 {} + ;;
      ionos)
        # Batches: the host limits argument length.
        find "$new" -type d -print0 | xargs -0 -n 200 chmod 755 && find "$new" -type f -print0 | xargs -0 -n 200 chmod 644
        # The embed videos, served as plain files (see share.php), so they keep their Content-Length.
        mkdir -p share-videos && chmod 711 share-videos && ln -sfn ../share-videos "$new/share-videos"
        # The online stage placer's maps (placer.html#k=…; too big to send with every release).
        mkdir -p placer-maps && ln -sfn ../placer-maps "$new/placer-maps" ;;
      plain) ;;
      *) die "unknown profile $profile" ;;
    esac
    check "$new" "$profile" || die "the staged release isn't whole: the live one is untouched"
    echo "release: staged $base/$new" ;;
  promote)
    [ -d "$new" ] || die "nothing staged"
    check "$new" "$profile" || die "the staged release isn't whole: the live one is untouched"
    # A promote that stopped half way (the live release moved aside, the new one not in): the old one back first.
    if [ ! -e "$name" ] && [ -d "$prev" ]; then mv "$prev" "$name"; fi
    rm -rf "$prev" "$failed"
    if [ -d "$name" ] && [ ! -L "$name" ] && swap "$new" "$name"; then
      mv "$new" "$prev" # (the old release, after the swap)
    else
      if [ -e "$name" ]; then mv "$name" "$prev"; fi
      mv "$new" "$name" || { if [ -d "$prev" ]; then rollback; fi; die "promote failed"; }
    fi
    if ! check "$name" "$profile"; then
      if [ -d "$prev" ]; then rollback; fi
      die "promote failed"
    fi
    echo "release: $base/$name is live (the previous one kept as $prev until finish)" ;;
  rollback) rollback ;;
  finish)
    # Renamed out of the way at once, then deleted in the background: deleting ~27k files takes many
    # minutes on IONOS's storage and nothing waits on it. A delete the host cuts short is retried next finish.
    for d in "$prev" "$failed"; do if [ -e "$d" ]; then mv "$d" ".$name.trash.$$.${d##*.}"; fi; done
    if compgen -G ".$name.trash.*" >/dev/null; then
      (command -v setsid >/dev/null 2>&1 && exec setsid nohup rm -rf .$name.trash.* || exec nohup rm -rf .$name.trash.*) >/dev/null 2>&1 </dev/null &
    fi
    echo "release: done" ;;
  *) die "usage: release.sh stage <base> <name> [profile] [delta]|promote|rollback|finish <base> <name>, list <base> <name>, plan <dir> <files…>, or live-check <url> [profile]" ;;
esac
