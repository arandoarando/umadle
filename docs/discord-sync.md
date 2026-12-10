# Discord sign-in and sync

Status: built 2026-11-06. It's switched off until `~/accounts/discord.json` is on the IONOS server. Until then the account panel shows a greyed-out "Sign in with Discord" button marked "Coming soon".

Friends and today's rarest roll are built on top of this; see `friends-and-board.md`.

Sign-in is optional. It syncs the local account (see `local-account-spec.md`) across devices. Only umadle.me runs it (IONOS, PHP). The arando.uk copy and `serve.py` have no PHP, so the panel says "Not on this copy" there.

## Pieces

| File | Job |
|---|---|
| `site/sync.php` | Sends players to Discord and handles the way back. It also runs the session cookie and stores each history. |
| `site/sync.js` | The browser side: the sign-in link, picking up `?signin=` on return, and syncing on load and after every change. |
| `site/index.html` | The sync section of the account panel. |
| `~/accounts/` (on IONOS, outside `~/public`) | `discord.json` (set up by hand), `users/<hmac>.json` for each Discord account, `sessions/<sha256>.json` for each signed-in browser, and `salt`. Deploys don't touch it. |

`~/accounts/discord.json`:

```json
{ "client_id": "123456789012345678", "client_secret": "…" }
```

The secret never goes in `site/`. Everything in there is public.

## Flow

1. The panel calls `GET sync.php?a=me`, which returns `{ configured, signedIn, user }`.
2. **Sign in with Discord** is a plain link to `sync.php?a=login&back=<this page>`. The server saves a random `state` and the way back in a 10-minute `uma_oauth` cookie, then sends the browser to `discord.com/oauth2/authorize` with `scope=identify` and `prompt=none`. With `prompt=none`, Discord skips its approval screen for anyone who has approved Umadle before.
3. Discord sends the browser to `https://<host>/sync.php?code=…&state=…`. The server then:
   1. checks the state against the cookie
   2. swaps the code for a token, using the client secret
   3. reads `/users/@me`
   4. revokes the token
   5. sets `uma_session` (random, HttpOnly, Secure, SameSite=Lax, 400 days; only its sha256 is kept)
   6. redirects back to the page with `?signin=ok`, `failed` or `cancelled`

   The user key is `HMAC("discord:" + id, salt)`. Only the display name (`global_name`, or else `username`) goes in the session file, so the panel can show it. It's deleted on sign-out.
4. Back on the page, `sync.js` removes `?signin=`, sets `acct.sync = { provider: "discord", user, name: null, lastSyncedAt }`, syncs and opens the panel.
5. `sync.php?a=sync` receives the whole local history and merges it the same way `mergeDays` does: days missing on one side are added, and days already there are kept. It returns the merged copy, and the browser merges that in with `src: "cloud"`. The server never re-scores anything.

   `acct.sync.name` is the last name synced. A name changed locally is sent with `nameSet: true` and wins. On first sign-in, `name` is `null`, so the name already stored for that Discord account stands, and this browser's name is used only if there isn't one.
6. **Sign out** deletes the session. Local history stays. **Delete synced copy** removes the user file and every session for that user. **Delete history on this device**, when signed in, signs out first. Otherwise the next sync would bring the deleted days straight back.

The POST endpoints require an `X-Umadle: 1` header and a same-host `Origin`. Requests are capped at 2 MB and 20,000 days. Each day is validated and trimmed to the fields `account.js` keeps.

## Setup (once)

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create a new application called **Umadle**. Its name and icon are what players see on Discord's approval screen.
2. Under **OAuth2**:
   - Copy the **Client ID**.
   - Click **Reset Secret** and copy the **Client Secret**.
   - Add the redirect `https://umadle.me/sync.php`, exactly like that (also add `https://www.umadle.me/sync.php` if www is served).
3. Optionally, fill in the Privacy Policy URL (`https://umadle.me/privacy.html`) under **General Information**.
4. Deploy with `bash deploy-ionos.sh`. Then, from Git Bash in the repository root, put the two values on the server. The secret is typed at a prompt, so it stays out of shell history:

   ```bash
   read -p "Client ID: " ID; read -s -p "Client secret: " SECRET; echo
   printf '{"client_id":"%s","client_secret":"%s"}\n' "$ID" "$SECRET" | ssh $PROD_SSH 'mkdir -p ~/accounts && umask 077 && cat > ~/accounts/discord.json'
   ```

## Checking it on the live site

- The panel should show a blurple **Sign in with Discord** button.
- Sign in. You should come back to the page with the panel open, showing your Discord name and "Synced just now". `~/accounts/users/` should have one file.
- Sign in on a second device. The days from both should end up on both.
- Change your name on one device. Opening the panel on the other should show it.
- Click **Delete synced copy**. The user file should be gone.
