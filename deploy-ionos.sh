#!/usr/bin/env bash
# Publish the 3D site to https://umadle.me/ on IONOS webspace (run from Git Bash: bash deploy-ionos.sh).
# Rebuilds the manifest, uploads ./site to a staging folder, swaps it in as ~/public (the folder umadle.me
# is bound to), and checks the live site; the release before stays beside it until then, and goes back
# if anything fails (tools/release.sh, copied to the server as ~/.release.sh).
# Share links get their own embeds there (index.php + share.php); the cards they draw are kept in ~/share-cards,
# and the embed videos sharers upload in ~/share-videos (linked into the release while it's staged, for Apache to serve).
# cleanup.php deletes old daily boards and rolls: run it daily from the host's cron (see the top of it).
set -euo pipefail
cd "$(dirname "$0")"
node build.mjs | tail -2
SERVER=(ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=10 $PROD_SSH)
URL=https://umadle.me/
"${SERVER[@]}" 'cat > ~/.release.sh' < tools/release.sh
# The page, its modules and the asset folders: deploy-files.txt, which build.mjs writes. Add other files here.
mapfile -t FILES < deploy-files.txt
FILES+=(sync.php cleanup.php og-image.jpg robots.txt sitemap.xml hit.php stats.php stats-lib.php .htaccess index.php share.php share-card-bg.png .well-known/discord placer.html placer-save.php suggest.php suggest-lib.php suggestions-admin.php client-ip.php)
# Only what changed goes up (size or mtime differs from the live copy); the server starts the new release
# from hard links to the live one. bash deploy-ionos.sh --full sends everything.
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
if [ "${1:-}" = --full ]; then MODE=full; printf '%s\n' "${FILES[@]}" > "$TMP/send"; : > "$TMP/.release-delete"
else
  MODE=delta
  "${SERVER[@]}" 'bash ~/.release.sh list ~ public' > "$TMP/remote"
  (cd site && bash ../tools/release.sh plan "$TMP" "${FILES[@]}")
fi
tar -C site -cf - --verbatim-files-from -T "$TMP/send" -C "$TMP" .release-delete |
  "${SERVER[@]}" 'cat > ~/.release-payload.tar'
"${SERVER[@]}" "trap 'rm -f ~/.release-payload.tar' EXIT; bash ~/.release.sh stage ~ public ionos $MODE < ~/.release-payload.tar"
"${SERVER[@]}" 'bash ~/.release.sh promote ~ public ionos'
if ! bash tools/release.sh live-check "$URL" ionos; then
  echo "The new release didn't pass its checks: putting the previous one back." >&2
  "${SERVER[@]}" 'bash ~/.release.sh rollback ~ public'
  exit 1
fi
"${SERVER[@]}" 'bash ~/.release.sh finish ~ public'
echo "Live at $URL"
