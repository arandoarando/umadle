# Daily board and friends

Status: built 2026-11-09. Both run on `site/sync.php`, so they only work on umadle.me (arando.uk and `serve.py` have no PHP; the Friends tab says so there).

The Friends tab of the account panel opens with two cards: **Today's rarest roll: everyone** (the server's board, from every player) and, once you're signed in with friends, **Today's rarest roll: friends** (the highest score today among you and your friends, worked out in the page from the friends list). Your friends list comes after them.

## Today's rarest roll

The roll with the highest score today (UTC), so the rarest by its "Top x%" label, and the name of whoever rolled it, if they've saved one. Ties go to whoever got it first. It links to the roll's share page with `&by=<name>`.

Who's on it:

- **Signed-in players.** Their roll goes on the board when their history syncs (`board_from_history` in the sync action). The name is read from their synced history each time the board is fetched, so a renamed or deleted account updates straight away.
- **Everyone else.** Once the daily roll is scored, the page sends it with `POST sync.php?a=submit` (`boardSubmit` in index.html). It's sent again only if the name changes; `uma-board-sent` in localStorage remembers what was sent. The entry is keyed by a hash of the local history's random ID, and the name travels with it. One address can put at most `ANON_PER_ADDRESS` (3) anonymous rolls a day on the board, keyed by a salted hash of the address.

When an anonymous player signs in, their anonymous entry is swapped for their signed-in one.

The server scores every roll itself with `score_roll()` (share.php), so a browser can't send a made-up score, and rolls the score table doesn't know are turned away. **Signed-in players' rolls are picked by the server** (added 2026-11-13): the Roll button asks `POST sync.php?a=roll { rerolls: 0 }`, which picks the roll the way the page does (`new_roll()`, from models/index.json, anims/index.json and manifest.json), keeps it in `~/accounts/rolls/<day>.json` and hands back the same one however often it's asked, on any device. A reroll token asks for `rerolls: n`, made only after roll n−1. `board_from_history` only puts a signed-in player's day on the board if it's the roll handed out for it, so a signed-in roll can't be made up. If the server can't be reached in 3 seconds (or names something this copy of the page can't play), the page rolls it itself as before, and that day stays off the board.

**Anonymous players' rolls are picked by the server too** (added 2026-11-17): the Roll button asks `POST sync.php?a=roll { rerolls, id }` with the local history's random ID, and the roll is kept under that ID's hash. `a=submit` only takes a roll that was handed out to that ID (409 otherwise, which the page takes as final), so a made-up roll can't go on the board. One address gets rolls for at most `ANON_ROLLS_PER_ADDRESS` (10) anonymous histories a day, so the board can't be farmed with made-up IDs; past that (429), or offline, or on a static copy of the site, the page rolls for itself: that roll is played and kept in the history, just not ranked. A roll handed out anonymously still counts if the player signs in later the same day (`board_from_history` checks the history's IDs too).

Files: `~/accounts/board/<day>.json` and `~/accounts/rolls/<day>.json`, one per UTC day, deleted after 14 days by `site/cleanup.php`, which the host's cron runs daily (how to set it up is at the top of the file); sync.php also prunes now and then in case the cron isn't running. Every change to a file under `~/accounts` goes through `update_json` / `delete_json`, holding one of 256 lock files in `~/accounts/locks`, and is written to a temporary file that's renamed over the old one, so a failed write leaves the saved copy as it was.

## Friends

Signed-in players only. Each synced history gets a friend code: 8 characters, no 0/O or 1/I/L, shown as `ABCD-2345`. Entering a friend's code makes the two of you friends both ways. There's no request to accept, because having the code means its owner gave it to you. **Copy invite link** copies `https://umadle.me/?friend=<code>`. Opening that link stores the code (`uma-friend-pending`, so it survives a Discord sign-in) and opens the Friends tab with the code filled in, ready to press Add.

What a friend sees of you (`friend_view`): your saved name, today's roll and its score, your current and best streak, days played, and the date you last rolled. Never the rest of your history, and never your Discord name.

- **Edit** shows a remove button on each friend (press it twice to remove). Removing works both ways.
- **New code** replaces your code: the old code and its links stop working, and the friends you already have stay.
- **Delete synced copy** also removes you from every friend's list, frees your code and takes you off today's board.
- Lists are capped at 100 friends.

The list is sorted with today's rollers first, highest score first, then by streak. You're in it too, outlined in pink, so you can see where you stand. The Friends tab shows a count of friends who've rolled today.

Files: `users/<key>.json` gains `code` and `friends` (a list of user keys), and `codes/<CODE>` holds the user key that code belongs to.

## Endpoints

All are in `sync.php`. The POSTs need the `X-Umadle: 1` header, as sync does.

| Call | Who | Returns |
|---|---|---|
| `GET ?a=top` | anyone | `{ day, count, top: { outfit, dance, song, lamp, note, points, label, name } \| null }` |
| `POST ?a=roll { rerolls, id }` | anyone | `{ roll: { day, outfit, dance, song, lamp, note, rerolls } }`, the same each time; 409 for a reroll of a roll never handed out, 429 over the per-address cap |
| `POST ?a=submit { id, name, roll }` | not signed in | `{ ok }`; 400 if it isn't today's roll or isn't on the table, 409 if it wasn't handed out to `id`, 429 over the per-address cap |
| `POST ?a=friends` | signed in | `{ code, me, friends: [{ id, name, streak, best, played, last, today }] }`; 409 before the first sync |
| `POST ?a=friend-add { code }` | signed in | the same list, or 400 / 404 / 409 with a readable `error` |
| `POST ?a=friend-remove { id }` | signed in | the same list |
| `POST ?a=friend-code` | signed in | the same list, with a new code |

## Reactions

Added 2026-11-24. Under each friend's roll today, the Friends tab shows six emoji chips (🔥 👑 😂 😭 💀 ❤️, `REACTIONS` in sync.php and panel.js). Pressing one gives your reaction (one per friend per day; pressing another swaps it, pressing yours again takes it back) with `POST sync.php?a=react { id, emoji }`, which hands back the friends list like the other friend actions. A friend's row carries `reactions: { counts, mine }`; your own row carries `reactions: { by: [{ name, emoji }] }`, shown as chips under your roll. Only reactions from people who are still friends with the roll's owner count, so removing a friend or deleting an account drops theirs without touching the file.

Stored in `~/accounts/reactions/<day>.json` (`{ <roll owner's key>: { <reactor's key>: emoji } }`) and pruned with the board after `BOARD_KEEP_DAYS` by cleanup.php.
