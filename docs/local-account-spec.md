# Local account: spec

Status: built 2026-11-06 (site/account.js + the account panel in site/index.html). Drafted 2026-11-02.

## Goal

Each browser keeps a history of its daily rolls and shows stats from it: current streak, best streak, total score, days played and account age. Players can move that history to another browser with export and import. Nothing leaves the browser.

Saved rolls are the permanent record. Their scores are worked out from the current score table, so if scores are ever rebalanced, everyone's history updates with no migration.

The data shape and code are laid out so that optional sign-in can later sync the same history to the cloud without changing what's stored.

## Not in this version

- Any server, login or network request
- Leaderboards
- Recording free-mode or shared rolls (only daily rolls count)
- Anti-cheat. Cheating isn't a concern, so nothing tries to verify rolls or scores.

## How it works today (from `site/index.html` and `tools/score.py`)

- The daily roll happens in the browser. It is saved to `localStorage["uma-daily"]` as `{ day, outfit, dance, song, lamp, note }`.
- After scoring, `showScore` adds `score: { points, label, version }` to that same entry.
- `today()` is the UTC date (`YYYY-MM-DD`), and rolls reset at 00:00 UTC.
- Only today's roll is kept. Tomorrow's roll overwrites it, so no history exists yet.
- `scoreRoll(table, roll)` scores any roll from `score-table.json` with a few lookups. Points are 0–1000.
- The rank label ("Top X%") comes from the table's `above` list. `score.py` rebuilds that list from the current pool of outfits, songs and dances every run, so labels can move when content is added, even when points don't.
- `score.py` archives every replaced table in `tools/score-history/vN.json`.
- `encodeShare` already packs a roll (outfit, dance, song, lamp, note) into 9 bytes, with a checksum.
- The `stored`/`store` helpers wrap `localStorage` in try/catch.

## Storage

### New key: `uma-account`

```json
{
  "v": 1,
  "id": "3f6c1a9e-…",
  "createdAt": "2026-09-14",
  "seenVersion": 3,
  "days": {
    "2026-11-01": {
      "outfit": "…", "dance": "…", "song": "…",
      "lamp": 3, "note": 1,
      "scored": { "points": 412, "version": 3 },
      "src": "local"
    }
  },
  "sync": null
}
```

| Field | Meaning |
|---|---|
| `v` | Schema version. Bump it and migrate if the shape changes. |
| `id` | `crypto.randomUUID()`, made on first save. It names this history and is never sent anywhere in v1. Sync will use it later to recognise a history it has already uploaded. |
| `createdAt` | The earliest day in `days`, or the creation date if `days` is empty. Account age is calculated from it. |
| `seenVersion` | The score table version this player last saw stats with. It's used to show a note after a rebalance (see **Score rebalances**). |
| `days` | One entry per UTC day, keyed by `YYYY-MM-DD`. The roll fields use the same names as `uma-daily`. The roll is the permanent record. |
| `scored` | The original record: the points it got and the table version it was scored with when it was played. It's never updated afterwards. Stats don't use it unless the roll can no longer be scored (see **Scoring**). |
| `src` | Where the entry came from: `"local"` (rolled here) or `"import"`. Sync will add `"cloud"`. |
| `sync` | `null` unless signed in with Discord. Then it's `{ provider, user, name, lastSyncedAt }` (see `discord-sync.md`). |

Rank labels aren't stored. They're always worked out from the current table.

`uma-daily` stays as it is and keeps controlling the today's-roll and refresh behaviour. `uma-account` is a separate record of past days, so the existing roll code barely changes. (Today's roll keeps storing its label in `uma-daily`. The account doesn't rely on it.)

### Writing to it

- **When a daily roll is scored:** add `days[roll.day]` with `scored: { points, version }` and `src: "local"`. This goes in `showScore`, where `uma-daily` gets its `score` (the `if (DAILY && !roll.score)` line). Never record anything when `DAILY` is false. Never overwrite an existing entry's `scored`.
- **Migration on first load:** if `uma-account` doesn't exist and `uma-daily` holds a scored roll, start the account with that one day. Its `scored` comes from `uma-daily.score`. That's all the history existing players have.
- **If the saved data is corrupt:** if `uma-account` fails to parse, copy the raw text to `uma-account-corrupt` before starting fresh. That way one bug can't wipe a history for good.
- **If `localStorage` is unavailable** (private windows, blocked storage): the game runs as now. The account panel says the history can't be saved in this browser.

## Scoring

Every score shown in the panel comes from the current `score-table.json`:

```
current(entry) = scoreRoll(table, entry)?.total ?? entry.scored.points
```

- A roll that still resolves gets its current points and label.
- If it can't be scored (something it used is gone from the table), fall back to `scored.points` and show no label. This shouldn't happen if the table keeps retired content (below).
- If `score-table.json` fails to load, use `scored.points` for everything and say scores may be out of date.
- A year of history is a few hundred lookups, so re-scoring every time the panel opens is fine. The panel doesn't open until the table has loaded. Free mode doesn't load the table yet, so the panel fetches it when it opens.

## Score rebalances

If scores are recalculated in the future:

1. **History updates by itself.** The next time a player opens the panel, every past day is scored with the new table. Imported history updates too.
2. **The original score stays visible.** Where a day's current points differ from `scored.points`, its history row shows "412 · was 398".
3. **Players get a one-time note.** If the table's `version` is newer than `seenVersion`, the panel shows "Scores were rebalanced: your total went from 12,400 to 12,850". The old total uses each day's `scored.points`, and the new total uses current points. Then `seenVersion` is set to the new version.
4. **Some stats never change.** Streaks, days played and account age only depend on which days were played.

### What this asks of the score tools

- **Retired content stays in the table.** When an outfit, song or dance is removed from the site, `score-table.json` keeps its entries, marked `retired`. Retired entries can't be rolled and are left out of the `above` percentile list, but old rolls that used them can still be scored. Without it, those days fall back to their original points. **Done 2026-11-06:** `score.py` lists them under `"retired"`, still scores them (with zero roll chance, so they're out of `above`), and `score_data.py` keeps their ingredients. The roll code needed no change, because it rolls from the site's own lists, never the table. See "Removing songs, outfits or dances" in `tools/SCORING.md`.
- **Preview a rebalance before releasing it.** Re-score sample histories with the old table (`tools/score-history/vN.json`) and the new one, and check how totals move.
- **Update `tools/SCORING.md`.** Its "Scores never change once published" section becomes "Rebalances are allowed. Bump the version, keep the old table in `score-history/`, keep retired content in the table." That change belongs with the first rebalance, not this feature.

## Stats

All stats are calculated from `days` and the current table each time the panel opens. None are stored.

| Stat | Definition |
|---|---|
| Days played | The number of entries |
| Current streak | Consecutive days ending today. If today hasn't been rolled yet, count back from yesterday, so the streak stays alive until 00:00 UTC. Otherwise 0. |
| Best streak | The longest run of consecutive days ever |
| Total score | The sum of current points |
| Average score | Total ÷ days played, rounded |
| Best roll | The highest current points, with its date |
| Account age | Days from `createdAt` to today, plus "since <date>" |

Days are UTC, matching the reset.

## UI

- **Account button:** a small person icon in `#top-right` beside the countdown, styled like the existing icons and following the theme. It shows in daily and free mode, but not on a shared roll's page.
- **Account panel** (a modal on desktop, full-screen sheet on mobile):
  1. **Rebalance note**, only when there's one to show (see **Score rebalances**).
  2. **Stat tiles:** current streak (the most prominent), best streak, total score, days played, average, account age.
  3. **History list:** newest first. Each row shows the date, uma name and outfit, song title, dance, current points and current rank label, plus "was N" where the original differs. Tapping a row opens that roll as a share link (`?s=` + `encodeShare(roll)`), reusing the shared-roll page. The list loads in chunks after about 60 rows.
     **Calendar** (the default view; Calendar / List toggle, remembered in `uma-history-view`): one month at a time, Monday first, from the month of the earliest day to this one. Each rolled day is coloured by how rare its current score is (`rarity()`, from the table's `above`): bottom 5% grey, bottom half and top half light and mid pink, top 25% pink gradient, top 5% gold, top 1% rainbow. A key sits under the grid, and the month's days rolled, best and average under its name. Picking a day shows a card under the month with the outfit thumbnail, uma and outfit, score and rank label ("was N" if rebalanced), song and artist, dance, and **Watch in full** (the same share link as the list). Built 2026-11-09.
     **Monthly recap** (`site/recap.js`): `monthStats()` sums a month up (days rolled of the month, total, average, best and lowest roll, longest run of days in a row, most rolled uma and how many different ones, most heard artist, how many top 5% rolls, each day's colour) and `drawRecap()` draws it as a 1080×1350 PNG: the best roll with her outfit picture, the month as a calendar in the history colours, and tiles for the rest. It opens in its own dialog with Share (Web Share with the file, where the browser can), Download and Copy image. On the 1st (UTC), a pink "Your October recap is ready" pill under the top-right buttons offers last month's if it has rolls; opening or dismissing it sets `uma-recap-seen` to that month. A finished month in the calendar has "See October's recap" under its name. Test hosts: `?recap` shows the pill on any day. Built 2026-11-09; not in the changelog (the user's call).
- **Collection tab** (the panel's third tab, after History and Friends): every uma, song and dance on the site, collected by rolling it on a daily roll (free mode doesn't count; anything retired from the site drops out). Three cards pick Umas / Songs / Dances and show progress (umas also show outfits out of 546). An All / Missing / Collected filter sits under them. **Umas:** one row per character with her face, "N of M outfits", times rolled, and every outfit's thumbnail, greyed out until rolled (Missing = still has an outfit to get; Collected = rolled at least once). **Songs:** rolled ones first with cover, title, artist and times rolled; the rest are `???` with "Roll it to unlock". **Dances:** a grid of every dance picture and name, greyed out until rolled. Counts come from the history (`collCounts()`), so synced and imported days count too. Built 2026-11-09.
  4. **Backup:** the buttons **Download file**, **Copy code** and **Import**.
  5. **Danger zone:** **Delete history on this device**, which asks for confirmation and suggests exporting first.
- **Sync:** above History. A Sign in with Discord link, or who's signed in with Sync now, Sign out and Delete synced copy. It shows "Coming soon" until `~/accounts/discord.json` is on the server. Built 2026-11-06 (first for Google, swapped to Discord the same day): see `discord-sync.md`.
- **First-run hint:** after the first scored daily roll, briefly point to the Account button ("Your history and streak are saved here").

## Export and import

### Two formats

1. **File:** `umadle-history-YYYY-MM-DD.json`. It's the `uma-account` object exactly as stored, without `sync` and `seenVersion`. Best for keeping backups.
2. **Code:** a text string to paste on another device. It's compact, roughly 6 KB for a year:

   ```
   UMA1.<base64url payload>
   ```

   The payload is:
   - the 16-byte `id`
   - `createdAt` as days since 2024-01-01 (uint16)
   - for each entry:
     - its day as days since `createdAt` (uint16)
     - the 9 roll bytes from `encodeShare`'s layout
     - `scored.points` (uint16)
   - `scored.version` (uint8), only where it differs from the previous entry
   - a 3-byte checksum, as in `shareCheck`

   Reuse the share helpers (`shareId`, `shareCheck`, `shareScramble`), so the code takes little new work.

The code format stores hashes, not names. On import, names are looked up the way `resolveShare` does, including retired content. An entry whose outfit, dance or song can't be found is still imported, with names shown as "Unknown", and counts with its original points.

### Import rules

The merge is a single function, `mergeDays(account, incoming, src)`. Sync will call the same function later.

1. Check the input: the version prefix or `v`, the checksum, valid dates, and `scored.points` between 0 and 1000. Reject anything malformed with a short message, and change nothing.
2. **Keep imported originals as they are.** `scored` is copied unchanged. Imported days are shown with current points like any other day, so history exported under an older table comes in already up to date.
3. **Merge by day:** days missing here are added with `src: "import"`. When a day is already here, **keep the existing entry**.
4. `createdAt` becomes the earlier of the two dates.
5. `id`: if this browser had no days before importing, take the imported `id` (it's the same history moving device). Otherwise keep the local one.
6. **Imported today:** if the import contains today and `uma-daily` has no roll for today, write that roll to `uma-daily` and reload the stage. Today's roll stays the one the player actually got.
7. Before applying, show a preview such as "Adds 42 days · 3 days already here, kept as they are · streak becomes 17". Apply on confirm.

## Code layout (prepares for sync)

Put the account in its own small module (inline in `index.html` or a new `account.js`, matching how `umac.js` is loaded) with this interface:

```js
account.load()                     // -> account object (creates/migrates as needed)
account.record(roll, score)        // called from showScore in daily mode; sets `scored` once
account.current(entry, table)      // -> { points, label, changed } from the current table, falling back to `scored`
account.stats(acct, table, today)  // -> { played, streak, best, total, avg, top, ageDays }
account.rebalance(acct, table)     // -> { from, to } totals if table.version > seenVersion, else null
account.mergeDays(acct, days, src) // -> { acct, added, kept }  (pure; used by import and future sync)
account.exportFile(acct) / account.exportCode(acct)
account.parseImport(text)          // -> { id, createdAt, days } or throws a readable error
account.onChange(fn)               // panel and future sync subscribe here
```

Later, sync only needs to add: sign-in, pushing new `days` when `onChange` fires, and calling `mergeDays(acct, cloudDays, "cloud")` on load. Sync stores the same entries (roll + `scored`). The cloud never needs re-scoring after a rebalance, because the browser scores everything from the current table.

## Privacy

v1 stores data only in the player's own browser, alongside the existing settings (`uma-theme`, `uma-volume` and so on), and sends nothing. The policy is `site/privacy.html` (linked from the changelog and the account panel's sync section). Its "Discord sign-in" section describes what sync stores. Keep it in step with `sync.php`.

## Done when

- [ ] Scoring a daily roll adds that day to `uma-account` with its `scored` record. Free-mode and shared rolls never do.
- [ ] On first load after the update, an existing scored `uma-daily` becomes the first history entry.
- [ ] Streak counts are right across a UTC midnight, both for a day that was played and one that was missed (check by faking the clock).
- [ ] An exported file and code both import into a fresh browser and reproduce the same stats and `id`.
- [ ] Importing into a browser that already has history adds only the missing days and keeps the local entries on clashing days.
- [ ] Importing today's roll stops a new roll for today.
- [ ] **Rebalance test:** serve a `score-table.json` with a higher version and changed points. History and totals show the new points, rows show "was N", and the rebalance note appears exactly once.
- [ ] A day whose roll can't be scored by the current table counts with its original points.
- [ ] If `score-table.json` fails to load, the panel still opens using original points.
- [ ] Corrupt `uma-account` data is kept in `uma-account-corrupt`, and the game still works.
- [ ] In a private window with storage blocked, the game works and the panel explains that history can't be saved.
- [ ] The panel works at phone width in light and dark themes.
- [ ] Delete clears `uma-account` only, and today's roll stays.

## Streak rewards (built 2026-11-09)

Worked out from the history alone by `rewards()` in account.js, so they apply to every history back to its first day (retroactive) and every device agrees. The only new field is `rerolls` on a day: the reroll tokens spent on it.

- **Streak cushion.** Once a streak has `CUSHION_AFTER` (7) days in a row, one missed day doesn't break it: the next roll carries the streak on (the missed day doesn't add to the count). Using it resets the run, so it takes 7 more days in a row to earn it back. Missing two days, or one without the cushion, ends the streak. The current streak is alive until 00:00 UTC after the last roll, or a day longer with the cushion (`atRisk`: yesterday was missed and today's roll will be covered).
- **Reroll tokens.** Every time a streak reaches a multiple of `TOKEN_EVERY` (7, 14, 21, … counting cushioned streaks), the player earns a token, holding up to `TOKEN_MAX` (3). Spending one rerolls today: the ↻ button beside Share (shown when they hold a token and today's roll is scored) asks on the first press and rolls on the second. The new roll gets `rerolls: n` and replaces the day in the history (`record()` and `mergeDays()` let a day with more `rerolls` replace the one kept).
- **Account panel.** The streak tile has an "i" that opens a three-line explainer. Under it, two tiles show tokens (n / 3, days to the next) and the cushion (Ready, or days to go). A pink note says when the cushion is covering yesterday, or has been used (and how long until it's back).
- **Sync and the board.** sync.php keeps `rerolls` (0–3), and a day with more `rerolls` replaces the stored one, but only for today or yesterday (UTC). sync.js lets a local reroll win over the server's older copy, and `adoptSyncedToday` never undoes one. The daily board swaps a player's entry for their reroll (signed in via sync, anonymous via submit, which now sends `rerolls`). Friends' streaks (`day_stats` in sync.php) use the same cushion rules.
- **Paying for rerolls.** On every sync, sync.php replays the merged history (`overspent()`, the same counting as `rewards()`). A day that spends tokens the history hadn't earned by then stays as it was; a day new to the server keeps its roll but only the tokens there were to spend. sync.js then takes the server's copy of any day it differs on (unless that day changed locally while the sync was under way), and `adoptSyncedToday` puts the server's roll back on stage. Players who aren't signed in have no history on the server, so their board rerolls can't be checked, like the rest of their board entry.
- **History code.** Bit 6 of a day's colour byte says a rerolls byte follows (after the version byte, if there is one). A history with no rerolls gives exactly the old code, so codes from before this still import.

