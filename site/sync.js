// Discord sign-in and sync for the account (the server side is sync.php).
// The account itself (account.js) doesn't change: sync only calls its mergeDays and replace, and
// keeps { provider, user, name, lastSyncedAt } in the account's reserved `sync` field.
//
// Signing in leaves the page for Discord, which sends the browser back with ?signin=ok (or
// failed / cancelled). Nothing is loaded from Discord by the page itself. A browser that has
// signed in syncs on load and after every change (a new day, a new name, an import).

import { mergePresetSync, presetEditOk, PRESET_LIMIT } from "./account.js?v=922f5ea1";

const ENDPOINT = "sync.php";

export function createSync(account) {
  const listeners = new Set();
  // state.available: null (not checked), false (no sync.php here: a static copy of the site),
  // "soon" (sync.php is here but Discord isn't set up yet) or true.
  const state = { available: null, busy: false, error: "", justSignedIn: false };
  let pushTimer = null, applying = false, checking = null, inFlight = null, resync = false;
  let signingOut = null, sessionVersion = 0;

  const emit = () => { for (const fn of listeners) try { fn(state); } catch (e) { console.error(e); } };
  const signedIn = () => !!account.load().sync;

  async function call(action, body) {
    const r = await fetch(`${ENDPOINT}?a=${action}`, body === undefined ? { credentials: "same-origin" } : {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Umadle": "1" }, body: JSON.stringify(body),
    });
    let data = null;
    try { data = await r.json(); } catch {}
    if (!data) throw Object.assign(new Error("Sync isn't available here."), { status: r.status, missing: true });
    if (!r.ok) throw Object.assign(new Error(data.error || "Something went wrong."), { status: r.status });
    return data;
  }

  function setSync(sync) {
    applying = true;
    try { account.replace({ ...account.load(), sync }); } finally { applying = false; }
  }
  const forget = () => setSync(null);

  // Is sync here, and is this browser signed in? (Once per page, unless it couldn't be reached.)
  function check() {
    const version = sessionVersion;
    return checking ??= call("me").then(me => {
      if (version !== sessionVersion || signingOut) return;
      state.available = me.configured ? true : "soon";
      const local = account.load().sync;
      if (me.signedIn && account.available) {
        // Just back from Discord (name: null means nothing synced yet, so the first sync keeps the
        // name already stored for this Discord account, and only sends this one if there isn't one).
        if (!local) setSync({ provider: "discord", user: me.user ?? null, name: null, lastSyncedAt: null });
        else if (me.user && local.user !== me.user) setSync({ ...local, user: me.user });
      } else if (local) forget(); // the session ran out, or was signed out elsewhere
      emit();
    }, err => {
      checking = null; // asked again next time (it may have been a dropped connection)
      if (err.missing || state.available === null) state.available = false;
      emit();
    });
  }

  // Send everything here, take back the merged copy. The server only ever adds days, so sending
  // the whole history each time is safe (and a year of it is a few tens of KB).
  // Concurrent calls coalesce so two POSTs never race on local state.
  function sync() {
    if (!signedIn() || signingOut) return Promise.resolve();
    const version = sessionVersion;
    clearTimeout(pushTimer);
    if (inFlight) { resync = true; return inFlight; }
    return inFlight = (async () => {
      state.busy = true; state.error = ""; emit();
      try {
        do {
          resync = false;
          if (!signedIn()) break;
          const a = account.load();
          const sentEdits = Object.fromEntries(Object.entries(a.presetEdits ?? {}).map(([kind, rows]) =>
            // Not toSorted (iOS 15 and older browsers lack it). An entry sync.php would refuse stays here.
            [kind, rows.filter(row => presetEditOk(kind, row)).sort((a, b) => Number(!!b.deleted) - Number(!!a.deleted)).slice(0, PRESET_LIMIT)]));
          const sent = { ...a, presetEdits: sentEdits };
          const { account: cloud, presetLimit } = await call("sync", {
            id: a.id, createdAt: a.createdAt, name: a.name ?? "", nameSet: a.sync.name !== null && a.name !== a.sync.name, days: a.days,
            presetEdits: sentEdits,
          });
          const now = account.load(); // it may have changed while waiting
          if (version !== sessionVersion || !now.sync || now.sync.user !== a.sync.user) break;
          const merged = account.mergeDays(now, cloud, "cloud").acct;
          // Where the server's copy of a day differs from what was just sent, the server has decided
          // (another device's roll was synced first, or a reroll wasn't paid for), so its copy wins
          // everywhere. A day changed here while waiting (a reroll just now) stays, and goes next time.
          for (const [day, e] of Object.entries(cloud.days)) {
            const mine = merged.days[day], sent = a.days[day];
            if (mine && !sameRoll(mine, e) && (!sent || sameRoll(mine, sent))) merged.days[day] = { ...e, scored: { ...e.scored }, src: "cloud" };
          }
          merged.name = now.name !== a.name ? now.name : cloud.name; // the stored name, unless it was changed just now
          applying = true;
          const savedPresets = mergePresetSync(sent, now, cloud);
          try { account.replace({ ...merged, ...savedPresets, sync: { ...now.sync, name: cloud.name, lastSyncedAt: new Date().toISOString() } }); }
          finally { applying = false; }
          if (presetLimit) state.error = "The account has 10 saved entries. Some recent saves did not fit.";
          if (merged.name !== cloud.name || Object.entries(savedPresets.presetEdits ?? {})
            .some(([kind, rows]) => rows.some(row => presetEditOk(kind, row)))) resync = true;
        } while (resync);
      } catch (err) {
        resync = false;
        if (version !== sessionVersion) return;
        if (err.status === 401) { forget(); state.error = "You were signed out. Sign in again to keep syncing."; }
        else state.error = navigator.onLine === false ? "You're offline. It'll sync when you're back." : err.message;
      } finally {
        inFlight = null;
        state.busy = !!signingOut; emit();
      }
    })();
  }
  const schedule = () => { clearTimeout(pushTimer); pushTimer = setTimeout(sync, 1500); };
  const sameRoll = (a, b) => ["outfit", "dance", "song", "lamp", "note"].every(k => a[k] === b[k]) && a.scored?.points === b.scored?.points
                           && (a.rerolls ?? 0) === (b.rerolls ?? 0);

  account.onChange(() => { if (!applying && signedIn()) schedule(); });
  addEventListener("online", () => { if (signedIn() && state.error) sync(); });

  // The sign-in link: off to Discord, then back to this same page.
  function loginUrl() {
    const url = new URL(location.href);
    url.searchParams.delete("signin");
    return `${ENDPOINT}?a=login&back=${encodeURIComponent(url.pathname + url.search)}`;
  }

  async function signOut() {
    if (signingOut) return signingOut;
    clearTimeout(pushTimer);
    sessionVersion++;
    signingOut = (async () => {
      try { await call("signout", {}); }
      catch (err) {
        if (err.status !== 401) {
          state.error = "Couldn’t sign out. Try again.";
          return false;
        }
      }
      forget();
      state.error = "";
      return true;
    })();
    state.busy = true; emit();
    try { return await signingOut; }
    finally { signingOut = null; state.busy = !!inFlight; emit(); }
  }

  // Removes the synced copy from the server (this browser's history stays) and signs out.
  async function deleteCloud() {
    clearTimeout(pushTimer);
    state.busy = true; emit();
    try { await call("delete", {}); forget(); state.error = ""; return true; }
    catch (err) { state.error = err.message; if (err.status === 401) forget(); return false; }
    finally { state.busy = false; emit(); }
  }

  // --- The daily board and friends (sync.php again) ---
  // Top 100 / Bottom 100 rank today's rolls. The daily summary also includes the lowest roll and recent winners.
  const top = () => call("top");
  const top100 = () => call("top100");
  const bottom100 = () => call("bottom100");
  // Best roll vote (sync.php vote_out): yesterday's top rolls, 3 votes a day per account and address.
  const voteBoard = () => call("vote-board");
  const vote = pick => call("vote", { pick });
  // Today's roll from a browser that isn't signed in (a signed-in one's goes on the board as it syncs).
  const submit = (roll, a) => call("submit", { id: a.id, name: a.name ?? "", roll });
  // Friends: each returns { code, me, friends }. Signing out elsewhere shows up here as a 401.
  async function friendCall(action, body = {}) {
    try { return await call(action, body); }
    catch (err) { if (err.status === 401) { forget(); emit(); } throw err; }
  }
  // Today's roll, picked by the server so the board can trust it (`rerolls`: 0 for the first, n for
  // the nth reroll): { day, outfit, dance, song, lamp, note, rerolls }. Signed in, it's the player's;
  // otherwise it's this history's (`a.id`). Asking again gives the same roll.
  const issue = (rerolls, a) => call("roll", { rerolls, id: a.id }).then(d => d.roll);
  // Badge rarity: the badges this history has earned, and back, the share of
  // players (with 7+ rolls) who have each, { day, players, pct: { id: 0-1 } }, worked out daily.
  // The test site has no PHP, so it reads umadle.me's.
  const reportBadges = (a, played, badges) => call("badges", { id: a.id, played, badges });
  async function badgeStats(from = ENDPOINT) {
    const r = await fetch(`${from}?a=badge-stats`);
    if (!r.ok) throw Object.assign(new Error("No badge stats here."), { status: r.status });
    return r.json();
  }
  const friends = {
    list: () => friendCall("friends"),
    add: code => friendCall("friend-add", { code }),
    remove: id => friendCall("friend-remove", { id }),
    newCode: () => friendCall("friend-code"),
    // One emoji on a friend's roll today (`emoji` null takes it back).
    react: (id, emoji) => friendCall("react", { id, emoji }),
  };

  // On load: back from Discord, or a browser that signed in before, catches up straight away.
  const params = new URLSearchParams(location.search), result = params.get("signin");
  if (result !== null) {
    params.delete("signin");
    const q = params.toString().replace(/=(?=&|$)/g, ""); // ?free stays ?free, not ?free=
    history.replaceState(history.state, "", location.pathname + (q ? `?${q}` : "") + location.hash);
    state.justSignedIn = result === "ok";
    if (result === "failed") state.error = "Discord sign-in didn't work. Try again.";
    if (result === "ok" && !account.available) state.error = "This browser isn't letting Umadle save anything, so it can't sync.";
  }
  // `loaded` settles once that first sync is done (or straight away if there's nothing to do), so
  // the page can wait for it before deciding whether today has been rolled already.
  const loaded = result === "ok" || signedIn() ? check().then(() => signedIn() && sync()) : Promise.resolve();

  return { state, loaded, check, sync, signedIn, loginUrl, signOut, deleteCloud, top, top100, bottom100, voteBoard, vote, submit, issue, friends, reportBadges, badgeStats,
           onChange: fn => (listeners.add(fn), () => listeners.delete(fn)) };
}
