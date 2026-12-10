#!/usr/bin/env bash
# Pulls the placements saved from the online placer (umadle.me/placer.html#k=..., placer-save.php) into
# Maps/<map>/stage.json, where tools/glb_stage.py reads them (run from Git Bash: bash tools/fetch_placements.sh).
# A stage.json that's already there and differs is kept beside it as stage.json.bak.
#
#   bash tools/fetch_placements.sh            every map's last save
#   bash tools/fetch_placements.sh --list     what's been saved, without fetching
set -euo pipefail
cd "$(dirname "$0")/.."
SERVER=(ssh $PROD_SSH)
if [ "${1:-}" = --list ]; then
  "${SERVER[@]}" 'cd ~/placer-submissions 2>/dev/null && for d in */; do [ -d "$d" ] && echo "${d%/}: $(ls "$d" | grep -c "^2") saves, last $(ls "$d" | grep "^2" | tail -1)"; done || echo "nothing saved yet"'
  exit 0
fi
maps=$("${SERVER[@]}" 'cd ~/placer-submissions 2>/dev/null && for d in */; do [ -f "$d/latest.json" ] && echo "${d%/}"; done || true')
[ -n "$maps" ] || { echo "Nothing saved yet."; exit 0; }
tmp=""
trap 'rm -f "${tmp:-}"' EXIT
for m in $maps; do
  case $m in *[!a-z0-9-]*) echo "skipping odd name $m" >&2; continue ;; esac
  mkdir -p "Maps/$m"
  tmp=$(mktemp)
  "${SERVER[@]}" "cat ~/placer-submissions/$m/latest.json" > "$tmp"
  python -P -c 'import json, sys; json.load(open(sys.argv[1], encoding="utf-8"))' "$tmp" || { echo "$m: not valid JSON, skipped" >&2; rm -f "$tmp"; continue; }
  dst="Maps/$m/stage.json"
  # Keep what was added by hand ("hide": materials left out of the build), which the placer doesn't know.
  [ -f "$dst" ] && python -P -c 'import json, sys
new, old = (json.load(open(p, encoding="utf-8")) for p in sys.argv[1:3])
if "hide" in old and "hide" not in new:
    new["hide"] = old["hide"]
    json.dump(new, open(sys.argv[1], "w", encoding="utf-8"), indent=4, ensure_ascii=False)' "$tmp" "$dst"
  if [ -f "$dst" ] && ! cmp -s "$tmp" "$dst"; then cp "$dst" "$dst.bak"; fi
  mv "$tmp" "$dst"
  echo "$dst  (saved $(python -P -c 'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8")).get("savedAt", "?"))' "$dst"))"
done
echo "Build them with: python -P tools/glb_stage.py <map>"
