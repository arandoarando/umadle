#!/usr/bin/env bash
# Publish the 3D site to https://arando.uk/uma/ (run from Git Bash: bash deploy.sh). The 2D Umadle site lives at /uma2d.
# Rebuilds the manifest, uploads ./site to a staging folder on the server, swaps it in, and checks the
# live site; the release before stays beside it until then, and goes back if anything fails
# (tools/release.sh, copied to the server as ~/.uma-release.sh).
set -euo pipefail
cd "$(dirname "$0")"
node build.mjs | tail -2
SERVER=(ssh $TEST_SSH)
P=/mnt/webssd/sites/arando/public
URL=https://arando.uk/uma/
"${SERVER[@]}" 'cat > ~/.uma-release.sh' < tools/release.sh
# The page, its modules and the asset folders: deploy-files.txt, which build.mjs writes. Add other files here.
mapfile -t FILES < deploy-files.txt
# And the pages that are only here for now (never in deploy-ionos.sh).
if [ -s deploy-files-test.txt ]; then mapfile -t -O "${#FILES[@]}" FILES < deploy-files-test.txt; fi #
# Only what changed goes up (size or mtime differs from the live copy); the server starts the new release
# from hard links to the live one. bash deploy.sh --full sends everything.
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
if [ "${1:-}" = --full ]; then MODE=full; printf '%s\n' "${FILES[@]}" > "$TMP/send"; : > "$TMP/.release-delete"
else
  MODE=delta
  "${SERVER[@]}" "bash ~/.uma-release.sh list $P uma" > "$TMP/remote"
  (cd site && bash ../tools/release.sh plan "$TMP" "${FILES[@]}")
fi
tar -C site -cf - --verbatim-files-from -T "$TMP/send" -C "$TMP" .release-delete |
  "${SERVER[@]}" "bash ~/.uma-release.sh stage $P uma arando $MODE"
"${SERVER[@]}" "bash ~/.uma-release.sh promote $P uma arando"
if ! bash tools/release.sh live-check "$URL" arando; then
  echo "The new release didn't pass its checks: putting the previous one back." >&2
  "${SERVER[@]}" "bash ~/.uma-release.sh rollback $P uma"
  exit 1
fi
"${SERVER[@]}" "bash ~/.uma-release.sh finish $P uma"
echo "Live at $URL"
