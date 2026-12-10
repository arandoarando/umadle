# Beat sync: spec

Status: built 2026-11-09 (`beatMatch`/`beatRate` in site/index.html, `bpmDoubt` in tools/score.py). On arando.uk for testing, not on umadle.me yet.

**Changed after the draft (2026-11-09):** the limit is now up to 20% slower or 50% faster (`BEAT_MAX_SLOWER`, `BEAT_MAX_FASTER`, not the 12% limit below). That range is under an octave wide, so at most one of the beat multiples falls inside it, and that one is used even when another multiple is closer. Scores still don't change. The score's tempo match already fades out about 11% apart, so a roll stretched 12-25% looks in time but still scores as a poor tempo match. arando.uk and localhost show a readout along the top with the dance's speed, both BPMs, the beat ratio, and why a roll didn't sync (umadle.me never shows it).

## Goal

When a roll's song and dance are already close in tempo, play the dance slightly faster or slower so the uma's bounce lands on the song's beat. A roll the score calls a good tempo match should look in time. A roll that's far off should look just as off as it does today.

Beat sync only changes how fast the dance plays on the page and in saved videos. **No score changes.** `tools/score.py` keeps its weights and `VERSION` stays at 6.

## Not in this version

- **Lining up the beats themselves.** Done 2026-11-13 as the *beat lock* (site/beatsync.js: `bounceOf`, `beatLock`, `keepTime`): beats.json's first beat (`o`) and bar "1" (`d`) say where the song's beats fall, and the low point of the Hip's bounce in the clip says where hers do. A synced dance is steered there by up to ±25% speed (no jumps) to the nearest bounce, at the grid's exact rate; videos film it in step. `beatSync.land("high")` on the test site puts the top of the bounce on the beat instead, to compare.
- Easing between speeds. A new rate takes effect at once (see "When the rate changes").
- Any setting to turn it off. Add one later if people ask.
- Changing `score.py`'s tempo scoring, weights or `VERSION`.

## How it works today

- The page reads `site/score-table.json`. `dances[d].bpm` is the dance's hip-bounce tempo (bounces per minute over the loop). `songs[file].bpm` is the song's tempo, rounded: the hand-set value from `tools/score-overrides.json` → `bpm` if there is one, else the detector's. Those are the same numbers the score breakdown shows ("Song 168, dance 83 BPM").
- The table is only fetched in daily mode and for shared rolls: `const scoreTable = DAILY || SHARED ? fetch(...) : null` in `site/index.html`. Free mode never loads it.
- `newUma()` makes a fresh `THREE.AnimationMixer` for each dance and calls `mixer.clipAction(clip).play()`. The render loop advances it with `mixer.update(dt)`.
- `newSong()` sets `curSong` straight away, then decodes the file and starts `source` (a looping `AudioBufferSourceNode`) once it's loaded. On a daily roll it waits for the reveal (`startAfter`) first. The dance and the song are started separately, and neither is lined up with the other.
- Videos (`saveVideo` / `encodeVideo` → `danceFrames`) render one cycle of `loops = Math.ceil(MIN_CYCLE / clip.duration)` dance loops at 30 fps, posing each frame with `mixer.setTime(i / fps)`, and repeat that cycle for the length of the song. `film()` puts the live pose back afterwards with `mixer.setTime(live.time)`. `cardCamera()` also calls `mixer.setTime(t)`. The Discord embed video comes from this same path (`embed: true`).
- `score.py` doesn't trust some detected BPMs: `song_info()` fills `bpm_doubts` from `LOW_CONFIDENCE` unless the song has a hand-set BPM. The report marks those songs with ⚠. The table doesn't currently say which songs are doubtful.

## The rule

Constants, near the top of the beat-sync code in `site/index.html`:

```js
const BEAT_MAX_STRETCH = 1.12;            // at most 12% faster or slower
const BEAT_MULTIPLES = [1, 0.5, 2, 0.25, 4]; // song beats per dance bounce we line up to
```

For the dance `d` and the song `s` currently **playing** (see below):

1. If the table hasn't loaded, either has no BPM, the dance or song isn't in the table, or the song is marked `bpmDoubt`: rate = 1.
2. Otherwise, for each `k` in `BEAT_MULTIPLES`, `r = s.bpm * k / d.bpm`. Take the `r` with the smallest `|log2 r|`.
3. If `1 / BEAT_MAX_STRETCH <= r <= BEAT_MAX_STRETCH`, play the dance at `r`. Otherwise rate = 1. Don't partly stretch a far-off roll: it would still be off the beat, just differently.

Why these values:
- 12% sits just past `BPM_SIGMA = 0.15` in `score.py` (a log2 distance of 0.15 is about 11%, where the score's match falls to 1/e). So the rolls that sync are roughly the ones the score already rates well, and syncing shows that score rather than replacing it.
- Only 1, ½, 2, ¼ and 4 are used. `score.py` also gives partial credit for 3:2 and triple time (`TEMPO_MULTIPLES`), but a bounce every 1½ beats doesn't look "on the beat", so stretching to it adds nothing visible. Those rolls keep their points and play at normal speed.
- Doubtful BPMs are skipped because syncing hard to a wrong tempo looks worse than not syncing. Setting a song's BPM by hand in `score-overrides.json` clears the doubt, so that song syncs from then on.

Put this in one pure function, `beatRate(table, dance, song) -> number`, so it can be checked from the console.

## Changes

### 1. `tools/score.py`: mark doubtful BPMs in the table

In `score_all()`'s `lookup`, add `"bpmDoubt": True` to a song's entry when `info[j]["bpm_doubts"]` is non-empty. Leave the key out otherwise, which keeps the table small. Don't touch anything that feeds the points.

- Before relying on this, read `changed_points()` and confirm it compares only points (`outfits`, `song`, `style`, `tempo`), so a new key doesn't trip the "published scores would change" check. If it compares whole song entries, make it ignore `bpmDoubt` rather than bumping `VERSION`.
- **Before running `score.py`**, make sure `site/score-table.json` matches the live table: `curl -s https://umadle.me/score-table.json` and diff it, ignoring the new key. If they differ (songs scored locally but not deployed), restore the live table first. Running `score.py` against an unpublished local table freezes those scores. Then run `tools/.venv/Scripts/python tools/score.py`. It must finish without the "would change" error, and the new **New since the last table** section of `score-report.md` should be empty.
- Add one sentence about `bpmDoubt` to the table's `_about` string.

### 2. `site/index.html`: load the table in every mode

Fetch `score-table.json` in free mode too, so free rolls sync. Keep the fetch non-blocking: free mode plays at rate 1 until the table arrives, then applies the rate. The score box, score pill and anything else that uses `scoreTable` must stay daily/shared only. Check every use of `scoreTable` (`showScore`, `saveVideo`, `panelTable`) and give them a separate `DAILY || SHARED` condition rather than relying on the table being null.

### 3. `site/index.html`: apply the rate

- Keep the current dance's action: `danceAction = mixer.clipAction(clip)` in `newUma()`.
- Keep the song that is actually playing, `playingSong`, set right after `source.start()` in `newSong()`. Use it rather than `curSong`, which changes before the new song is loaded. Otherwise a reroll's new dance could speed up to a song you can't hear yet.
- `applyBeatSync()` sets `danceAction.setEffectiveTimeScale(beatRate(table, curDance, playingSong))`. Call it:
  - at the end of `newUma()` (a new dance, maybe with the same song)
  - right after `source.start()` in `newSong()` (a new song, maybe with the same dance)
  - when the table finishes loading
- Set the rate on the action, not with `mixer.timeScale`. That leaves the mixer for other uses and keeps `setTime` simple (below).

### 4. When the rate changes

Set it instantly. A rate only changes when the dance or song changes, and the speed change hides in the cut.

### 5. Saved videos and the Discord embed

`danceFrames` must film a whole number of the *stretched* loops, or the repeated cycle jumps:

```js
const rate = danceAction.getEffectiveTimeScale(), loopSecs = clip.duration / rate;
const loops = Math.ceil(MIN_CYCLE / loopSecs);
const count = Math.max(1, Math.round(loops * loopSecs * fps));
```

`mixer.setTime(t)` already applies the action's time scale (it resets each action's time to 0 and calls `update(t)`), so `mixer.setTime(i / fps)` poses frame `i` at clip time `i / fps * rate`, which is what we want. **But restoring the live pose with `mixer.setTime(live.time)` breaks** once the rate has changed during play: `mixer.time` counts real seconds, the action's time has moved at different rates, and the dancer would jump. In `film()` and around `cardCamera()`, save `danceAction.time` and put it back directly (`danceAction.time = saved; mixer.update(0)`) instead of using `mixer.setTime(live.time)`.

`saveVideo` reads `curDance`/`curSong` at the start. Make sure the rate it films with belongs to that dance and song, and that `danceAction` is the one `danceFrames` films (it already checks `mixer !== dance` against swaps).

### 6. Score breakdown text (daily and shared only)

In `scoreRoll()`, when the beat-synced dance tempo rounds to a different whole BPM, the Tempo match line's `why` shows it: `Song 130, dance 60 → 65 BPM`. No change to `pts`. (As built: a longer note like "dance 8% faster to the beat" didn't fit the line and got cut off.)

### 7. Changelog

Add a line to `#changelog` in `site/index.html` under the deploy date, e.g. "Dances keep in time with the song when their tempos are close." Leave the date to whoever deploys.

## Checking it

Serve the site (`python serve.py`) and, in the browser console:

1. **The rule:** call `beatRate` on a few table entries by hand: a song exactly double a dance's BPM gives exactly 1. One 8% off gives 1.08 or 1/1.08. One 20% off gives 1. A `bpmDoubt` song gives 1. A dance missing from the table gives 1.
2. **Live:** in free mode, use the picker to choose a dance and keep pressing Music until a song within the cap plays. `danceAction.getEffectiveTimeScale()` should equal `beatRate(...)`. Press Music again: it updates when the new song starts, not when the button is pressed.
3. **Daily reveal:** clear `uma-daily` for today (or use a fresh profile) and roll. The rate applies when the song starts after the reveal, and the Tempo match line shows the percentage.
4. **Video:** save an mp4 of a synced roll. It loops without a jump at the cycle seam, and the live dancer doesn't jump when saving finishes. Do the same for an unsynced roll (rate 1). The output should match today's.
5. **Scores unchanged:** `score.py` runs clean (step 1), and a known saved daily roll in the account panel shows the same points and label as before.
6. No console errors in free, daily or shared mode, including in free mode before the table has loaded.

Don't deploy as part of this work. Deploying is the user's call, and it means uploading the regenerated `site/score-table.json` along with `index.html`.

## Phrase & Drop Sync (2026-11-21)

Updated `site/beatsync.js` and added `tools/dance_sync.mjs` -> `site/dance-sync.json`:

- **Dance big-move detection:** `tools/dance_sync.mjs` scans every `.umac` loop in `site/anims/` (full-body kinetic energy, vertical hip impact, and beat-to-beat / bar-to-bar pose novelty) to pick each dance's primary "Beat 1 / big move" bounce (`hit`), snapped to its hip-bounce low (`low`).
- **Song drop / peak-bar alignment:** `site/beatsync.js` aligns `hitTime` directly to the song's strongest drop in `site/beats.json` (or loudest bar "1" when a song has no drop), and locks `action.time` across the full clip duration rather than collapsing to a single beat.
- **Instant sync on start:** `applyBeatSync({ snap: true })` starts the dance on the exact synced phrase frame when a roll reveals, a song starts, or a dance swaps (also used automatically by `site/video.js` via `lock.start`).
- **Re-running:** run `node tools/dance_sync.mjs` whenever new dances are added or dance BPMs change.

### Future Option 3 (Manual Per-Dance Overrides)

If a specific dance's auto-detected `hit` bounce feels 1–2 beats off by eye, `tools/dance_sync.mjs` already supports an optional override file:

1. Create `tools/dance-sync-overrides.json` mapping dance names to their desired bounce index (`0` to `n - 1`), e.g.:
   ```json
   { "fn_gangnam_style_loop": 0 }
   ```
2. Run `node tools/dance_sync.mjs` to regenerate `site/dance-sync.json`.
3. Optionally, a live nudge control can later be added to the `arando.uk` debug bar to test beat offsets by eye before saving them into `tools/dance-sync-overrides.json`.

