# Daily roll scores

Every roll (outfit × dance × song) has a score from 0 to 1000 and a "Top X%" / "Bottom X%" label.

- [score_data.py](score_data.py) gathers the ingredients into `site/score-data.json`. It saves everything it fetched or measured in `score-cache/`, so it only ever does new work.
- [score-overrides.json](score-overrides.json) holds hand corrections, which always win.
- [score.py](score.py) turns the ingredients into `site/score-table.json` (what the page reads) and `../score-report.md`. Its docstring explains how a score is put together.

## Adding songs

These steps work for anyone. Run them from the repository root in Git Bash.

1. Put the new songs in `site/music/`, named `Artist - Title.mp3` (the site's existing naming).
2. Gather their data. Only the new songs get fetched or analysed. **Always ask the user for `LASTFM_API_KEY` first** (via `request_secret` if available) before running `score_data.py` or `score.py` — never skip the `lastfm` step or silently fall back to the 30-point default without asking. A Last.fm API key is needed (its owner must have Last.fm Pro: the API refuses every call otherwise, since late 2026) and should only ever be passed via environment variable, never saved to a file:
   ```bash
   LASTFM_API_KEY=<key> tools/.venv/Scripts/python tools/score_data.py
   ```
3. Score:
   ```bash
   tools/.venv/Scripts/python tools/score.py
   ```
4. Open `score-report.md` and read **New since the last table**. For each new song, check:
   - **Listeners/Tags**: if it shows "—", or the tags look wrong for the song (Last.fm matched the wrong track or a remaster), add `"file name": ["Artist", "Title"]` under `lastfm_names`, or `"file name": ["genre", ...]` under `genres`. Then delete the song's entry from `score-cache/lastfm.json` and redo steps 2–3.
   - **BPM ⚠**: the detector wasn't sure. Look up the published tempo (DJ databases such as the uwaterloo/ubc radio logs, audiokeychain, mixgraph) or count it. Put it under `bpm` as `"file name": 120`, then redo step 3. The detector's usual mistake is landing at 4:3 of the real tempo on swung songs (e.g. 112 for 85), so check those carefully.
5. Fetch the new songs' album covers for the jukebox. This needs no key. It uses the Last.fm names from step 2, so run it after that step:
   ```bash
   tools/.venv/Scripts/python tools/album_art.py
   ```
   Check the new lines it prints (song → artist - album). If it picked a remix, a compilation or the wrong song, or found nothing, put `"file name": "<image url>"` (or `null` for no cover) in `album-art-overrides.json` and run it again. iTunes album covers make good URLs: search `https://itunes.apple.com/search?entity=album&term=...` and swap `100x100bb` for `600x600bb` in `artworkUrl100`. Then run `node build.mjs` so `site/manifest.json` lists the covers.
6. Fix any new song before its scores are published, meaning before the site deploys with that table. After that, its scores are frozen (see below).
7. Find where the new songs' beats fall, for the stage effects (`site/stage.js`). It reads the BPMs from the table, so run it after any BPM fixes. It only analyses new songs and songs whose BPM has changed:
   ```bash
   tools/.venv/Scripts/python tools/beats.py
   ```
8. Run `node build.mjs` with the songs for this release in place, then run `node tools/record-song-update.mjs YYYY-MM-DD` using the release date. The tool records songs absent from the initial library snapshot and all previously recorded updates, accounting for renames. Review the dated entry in `site/song-changelog.json` and put the printed link under that date in `#changelog` in `site/index.html`. Run the build again to validate the list and stamp the pages.
9. Deploy as usual. `deploy.sh` and `deploy-ionos.sh` upload `site/score-table.json` and `site/beats.json`. The rest (`score-data.json`, caches, report) stays local.

New outfits work the same way: `site/models/index.json` gains the model, then you run steps 2–4. A brand-new character gets its Danbooru count fetched on the way. New dances need style tags under `dance_styles` (and a description under `dance_looks`) before step 3. Watch them on stage to pick from: headbang, hype, groove, idol, cute, calm, swagger, retro, rave, goofy, sassy, bouncy (any number; the best fit for each song counts most). A new tag needs a row in `COMBO` in score.py.

## Removing songs, outfits or dances

Take them off the site as usual: delete the song from `site/music/`, the model from `site/models/index.json`, or the dance from `site/anims/index.json`. Then run step 3 (`score.py`). Don't delete anything from `score-data.json` or `score-cache/`.

`score.py` notices anything that was in the published table but has left the site, and keeps it in `site/score-table.json`, listed under `"retired"`. Retired content:

- keeps its points, and is rescored like everything else if `VERSION` is bumped
- can't be rolled (the page rolls from the site's own lists, never the table)
- is left out of the "Top X%" percentiles, so labels only compare against what can be rolled today

This is so players' saved history (`docs/local-account-spec.md`) can still score days that used it. `score_data.py` keeps the ingredients of anything no longer on the site for the same reason. If a retired item's data is missing from `score-data.json`, `score.py` stops and names it instead of guessing. Putting a retired item back on the site makes it a normal one again.

## Scores never change once published

A player's saved score must stay true when songs are added, so:

- **Every scale is fixed.** The fan-art and replay ranges, the listener floor and cap, and the weights are constants in `score.py`. They are never worked out from the current set of songs or characters, so a new song can't shift anyone else's points.
- **Data is frozen.** Caches are never refreshed, so a song's Last.fm numbers and BPM stay as they were when it was first scored. Never delete cache entries for songs that are already published.
- **`score.py` checks it.** Before writing, it compares every outfit, song and dance-and-song pair with the published `site/score-table.json`. If any would change under the same `VERSION`, it stops and lists them.
- **Deliberate changes** (new weights, a corrected BPM on a published song) mean bumping `VERSION` in `score.py`. The previous table is kept in `score-history/v<N>.json`, so old saved scores can still be explained.

Only the **label** moves: "Top X%" is relative to every roll possible today, and the pool grows. An account system should store each roll's score, label and version at the time it was rolled, and show those.
