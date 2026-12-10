# Badge rarity

Status: built 2026-11-21. Each badge tile in the account panel's Collection > Badges shows **"Unlocked by X% of players"**. The numbers come from `site/sync.php`, so they only exist on umadle.me; the test site (arando.uk, and `serve.py` on localhost) reads umadle.me's, and if it can't, shows made-up numbers marked "(sample)".

## Who counts

Only players with **at least 7 daily rolls** (`BADGE_MIN_ROLLS`, in both sync.php and panel.js). A share is the number of those players with the badge over the number of those players.

The numbers are worked out **once a UTC day**: the first `GET sync.php?a=badge-stats` of the day rebuilds `~/accounts/badge-stats.json`, and everyone gets that copy until the next day (browsers and proxies may cache it for 30 minutes). Reports that arrive during the day show up the next day. Nothing is shown while fewer than 10 players count (`RARITY_MIN_PLAYERS` in panel.js), so the first day after launch shows nothing.

## Reports

The page (panel.js `reportBadges`, run by `checkBadges` whenever the history changes) sends `POST sync.php?a=badges { id, played, badges: [id] }` once the history has 7+ days, and again whenever the roll count or the earned set changes (`uma-badges-sent` in localStorage remembers the last one sent). badges.js works out the badges in the browser; the server takes the list as sent.

- Kept in `~/accounts/badges/<key>.json` `{ played, badges, at }`: `u-<user>` for a signed-in player (one per Discord account, whichever device sends it), else `a-<hash of the history's random ID>`. Signing in deletes that history's anonymous report the next time it reports.
- Only accepted from a player `sync.php?a=roll` handed a roll to today or yesterday (409 otherwise), so the per-address cap on anonymous rolls also caps made-up reports. A 409 isn't remembered, so the page tries again after its next roll.
- `cleanup.php` deletes a report that hasn't been sent again for 90 days (`BADGE_KEEP_DAYS`); Delete synced copy deletes a signed-in player's.

## Endpoints

| Call | Who | Returns |
|---|---|---|
| `POST ?a=badges { id, played, badges }` | anyone (`X-Umadle: 1`) | `{ ok }`; 400 if malformed, 409 without a recent server roll |
| `GET ?a=badge-stats` | anyone, any origin (`Access-Control-Allow-Origin: *`) | `{ day, players, pct: { <badge id>: share 0-1 } }`, ids nobody has left out |
