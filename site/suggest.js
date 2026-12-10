// Bug report box (#suggest-panel): a private way to send the dev a bug report (category, platform,
// browser, what's wrong). Song requests (a YouTube or Spotify link) live here too but are closed for
// now. Nothing here is ever shown to other players: suggest.php files both away for the admin panel.
// Feature requests are closed: bug reports reuse suggest.php's 'feature' action and quota.
//  - Songs: the link is checked as it's typed (same rules as suggest.php), then peeked for a
//    title, and matched against the songs already on the site ("Already in Umadle!" + Play it).
//  - Bug reports: up to 5 a UTC day; the quota comes from suggest.php.
// On a host without suggest.php (serve.py, a static preview) the first failed call marks it
// unavailable: the box still opens, just says so, and makes no more requests.
// Uses from the page via `app`: manifest, beatTable, canPlay (Free mode, not shared), playSong(file).
import { lang, LOCALE, t } from "./i18n.js?v=9b5b15c1";

const API = "suggest.php";
const FEATURE_LIMIT = 5;
const TITLE_MAX = 120, BODY_MAX = 1000, FIELD_MAX = 80;
const PEEK_DELAY = 400;

// --- Link rules (mirrors suggest.php) ---
// { kind: "ok", provider, canonical } | { kind: "hint", code } | { kind: "empty" }
export function checkLink(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { kind: "empty" };
  if (/[\x00-\x20\x7f\\]/.test(s)) return { kind: "hint", code: "invalid_url" };
  let u;
  try { u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(s) ? s : `https://${s}`); }
  catch { return { kind: "hint", code: "invalid_url" }; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".") || u.username || u.password || u.port) return { kind: "hint", code: "invalid_url" };
  const rawHost = u.hostname.toLowerCase();
  const host = rawHost.replace(/^(www|m)\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  const ytId = id => /^[A-Za-z0-9_-]{11}$/.test(id ?? "");
  if (rawHost === "youtu.be") {
    const m = path.match(/^\/([^/]+)$/);
    return m && ytId(m[1]) ? { kind: "ok", provider: "youtube", canonical: `https://www.youtube.com/watch?v=${m[1]}` } : { kind: "hint", code: "invalid_url" };
  }
  if (rawHost === "youtube.com" || rawHost === "www.youtube.com" || rawHost === "m.youtube.com" || rawHost === "music.youtube.com") {
    if (path === "/watch") {
      const vs = u.searchParams.getAll("v");
      if (vs.length === 1 && ytId(vs[0])) return { kind: "ok", provider: "youtube", canonical: `https://www.youtube.com/watch?v=${vs[0]}` };
      if (!vs.length && u.searchParams.get("list")) return { kind: "hint", code: "playlist" };
      return { kind: "hint", code: "invalid_url" };
    }
    const shorts = rawHost !== "music.youtube.com" ? path.match(/^\/shorts\/([^/]+)$/) : null;
    if (shorts && ytId(shorts[1])) return { kind: "ok", provider: "youtube", canonical: `https://www.youtube.com/watch?v=${shorts[1]}` };
    if (path === "/playlist" || u.searchParams.has("list")) return { kind: "hint", code: "playlist" };
    if (/^\/(@|channel\/|c\/|user\/|browse\/)/.test(path)) return { kind: "hint", code: "channel" };
    return { kind: "hint", code: "invalid_url" };
  }
  if (rawHost === "spotify.link" || rawHost === "spotify.app.link" || rawHost === "spoti.fi") return { kind: "hint", code: "shortlink" };
  if (rawHost === "open.spotify.com") {
    const m = path.match(/^(?:\/intl-[a-z]{2}(?:-[a-z]{2})?)?\/(track|album|playlist|artist|show|episode)\/([A-Za-z0-9]+)$/i);
    if (m && m[1].toLowerCase() === "track" && /^[A-Za-z0-9]{22}$/.test(m[2])) {
      return { kind: "ok", provider: "spotify", canonical: `https://open.spotify.com/track/${m[2]}` };
    }
    if (m && /^(album|playlist)$/i.test(m[1])) return { kind: "hint", code: "playlist" };
    if (m && /^artist$/i.test(m[1])) return { kind: "hint", code: "channel" };
    return { kind: "hint", code: "invalid_url" };
  }
  return { kind: "hint", code: "other_site" };
}
const HINTS = {
  invalid_url: "Paste a link to one song on YouTube or Spotify.",
  other_site: "Only YouTube and Spotify links for now.",
  playlist: "That's a playlist or album. Paste a link to one song.",
  channel: "That's a channel or artist page. Paste a link to one song.",
  shortlink: "Short spotify.link links can't be read. Open it and copy the full track link.",
  added: "Good news: this song is already on Umadle! Find it in Free mode.",
  declined: "This song was already reviewed and declined.",
};
const PROVIDER = { youtube: "YouTube", spotify: "Spotify" };

// --- "Already in Umadle!" ---
// Lower case, no accents or punctuation, and none of the extras a video title piles on.
function norm(s) {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/\$/g, "s")
    .replace(/[([【「][^)\]】」]*[)\]】」]/g, " ") // (Official Video), [MV], 【公式】
    .replace(/\b(official|music|lyric|lyrics|video|audio|mv|hd|4k|visualizer|remastered|topic|vevo)\b/g, " ")
    .replace(/\b(feat|ft)\b.*$/, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}
const has = (hay, needle) => !!needle && ` ${hay} `.includes(` ${needle} `);

function songIndex(app) {
  const out = [];
  const table = app.beatTable?.songs ?? {};
  for (const file of app.manifest?.music ?? []) {
    const fm = table[file]?.fm;
    const m = file.replace(/\.[^.]+$/, "").match(/^(.+?) - (.+)$/);
    const pairs = [];
    if (fm) pairs.push([fm[0], fm[1]]);
    if (m) pairs.push([m[1], m[2]]);
    for (const [artist, title] of pairs) {
      const a = norm(artist), ti = norm(title);
      if (ti) out.push({ file, artist: a, title: ti });
    }
  }
  return out;
}
// The site's song a peeked link is, or null. Needs the title in the link's title, and the artist
// there or as its channel; with no artist to go on, the whole title must match and be distinctive.
export function findExisting(app, title, author) {
  const tt = norm(title), aa = norm(author);
  if (!tt) return null;
  let best = null;
  for (const s of songIndex(app)) {
    if (!has(tt, s.title)) continue;
    const artistSeen = s.artist && (has(tt, s.artist) || has(aa, s.artist) || (aa && has(s.artist, aa)));
    const exact = tt === s.title && (s.title.length >= 8 || s.title.includes(" "));
    if (!artistSeen && !exact) continue;
    const score = s.title.length + (artistSeen ? 100 : 0);
    if (!best || score > best.score) best = { file: s.file, score };
  }
  return best?.file ?? null;
}

const newRequestId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
function resetsIn(sec) {
  const m = Math.max(1, Math.ceil((sec ?? 0) / 60));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

// Song requests are closed for now (song-requests.html says why), so the panel is bug reports only.
// suggest-lib.php has the same switch. The song code stays for reopening.
export const SONG_REQUESTS_OPEN = false;

export function createSuggestions(app) {
  const panel = document.getElementById("suggest-panel");
  if (!panel) return { open() {}, close() {} };
  const $ = sel => panel.querySelector(sel);
  const tabs = [...panel.querySelectorAll('[role="tab"]')];
  const songForm = $("#suggest-song"), featForm = $("#suggest-feature");
  const urlInput = $("#suggest-url"), songHint = $("#suggest-url-hint"), preview = $("#suggest-preview");
  const owned = $("#suggest-owned"), ownedPlay = $("#suggest-play"), ownedAnyway = $("#suggest-anyway"), songSend = $("#suggest-song-send"), songStatus = $("#suggest-song-status");
  const board = $("#suggest-board"), boardList = $("#suggest-board-list"), addedStrip = $("#suggest-added");
  const quotaPill = $("#suggest-quota"), featSend = $("#suggest-feature-send"), featStatus = $("#suggest-feature-status");
  const platformInput = $("#suggest-platform"), browserInput = $("#suggest-browser");
  const bodyInput = $("#suggest-body"), counter = $("#suggest-count");
  const cats = [...panel.querySelectorAll('#suggest-cats input[name="category"]')];

  let tab = SONG_REQUESTS_OPEN ? "song" : "feature", opener = null;
  if (SONG_REQUESTS_OPEN) $(".suggest-tabs").hidden = false;
  let available = true; // false once suggest.php turns out not to be there
  let linkOk = false, linkCanonical = "", ownedFile = null, sendAnyway = false, peekTimer = 0, peekAbort = null, peekFor = "";
  let quota = null, quotaSeq = 0; // { remaining, resets_in_sec, at }
  let songBusy = false, featBusy = false, requestId = newRequestId(), requestFor = "";

  // A JSON call to suggest.php: { status, data } or null if it isn't there (or the network's down).
  async function call(action, { body, query = "", signal } = {}) {
    if (!available) return null;
    try {
      const res = await fetch(`${API}?a=${action}${query}`, body ? {
        method: "POST", signal, credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Umadle": "1" }, body: JSON.stringify(body),
      } : { signal, credentials: "same-origin" });
      const type = res.headers.get("content-type") || "";
      if (!type.includes("json")) { if (res.status === 404 || res.status === 405) markUnavailable(); return null; }
      return { status: res.status, data: await res.json() };
    } catch (e) {
      if (e?.name === "AbortError") throw e;
      return null;
    }
  }
  function markUnavailable() {
    available = false;
    panel.classList.add("offline");
    say(songStatus, "Suggestions can't be sent from this version of the site.", "warn");
    say(featStatus, "Bug reports can't be sent from this version of the site.", "warn");
    quotaPill.hidden = true;
    boardSeq++;
    board.hidden = true;
    syncSongSend(); syncFeatSend();
  }
  function say(el, text, tone = "") {
    el.textContent = text ? t(text) : "";
    el.dataset.tone = tone;
  }

  // --- Public song leaderboard ---
  let boardSeq = 0;
  const votingKeys = new Set();
  function renderBoard(songs, added) {
    const prevScroll = boardList.scrollTop;
    const listTop = boardList.getBoundingClientRect().top;
    let anchorKey = null, anchorDelta = 0;
    for (const row of boardList.children) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > listTop + 1) {
        anchorKey = row.dataset.trackKey || null;
        anchorDelta = rect.top - listTop;
        break;
      }
    }
    const active = document.activeElement;
    const activeRow = active && boardList.contains(active) ? active.closest(".suggest-board-row") : null;
    const focusKey = activeRow?.dataset.trackKey || null;
    const focusSel = active?.classList?.contains("sb-title") ? ".sb-title" : ".sb-vote";

    boardList.replaceChildren();
    if (songs?.length) {
      songs.forEach((s, idx) => {
        const li = document.createElement("li");
        li.className = "suggest-board-row";
        li.dataset.trackKey = s.track_key;
        const rank = Object.assign(document.createElement("span"), { className: "sb-rank", textContent: String(idx + 1) });
        const info = document.createElement("div");
        info.className = "sb-info";
        const link = Object.assign(document.createElement("a"), {
          className: "sb-title",
          href: s.canonical_url,
          target: "_blank",
          rel: "noopener noreferrer",
          textContent: s.title || s.track_key,
        });
        link.setAttribute("translate", "no");
        const meta = document.createElement("span");
        meta.className = "sb-meta";
        const prov = PROVIDER[s.provider] ?? s.provider;
        const by = s.artist || s.provider_author;
        meta.textContent = by ? `${prov} · ${by}` : prov;
        meta.setAttribute("translate", "no");
        if (s.status === "planned") {
          li.classList.add("is-planned");
          const row = Object.assign(document.createElement("span"), { className: "sb-meta-row" });
          const tag = Object.assign(document.createElement("span"), { className: "sb-tag", textContent: t("Planned") });
          row.append(tag, meta);
          info.append(link, row);
        } else {
          info.append(link, meta);
        }

        const voteBtn = document.createElement("button");
        voteBtn.type = "button";
        voteBtn.className = "sb-vote";
        voteBtn.dataset.provider = s.provider;
        const syncBtn = () => {
          voteBtn.setAttribute("aria-pressed", String(!!s.voted));
          voteBtn.setAttribute("aria-disabled", String(votingKeys.has(s.track_key)));
          voteBtn.title = t(s.voted ? "Remove vote" : "Upvote");
          voteBtn.setAttribute("aria-label", `${t(s.voted ? "Remove vote" : "Upvote")}: ${s.title || s.track_key}`);
          voteBtn.replaceChildren(
            Object.assign(document.createElement("span"), { className: "sb-count", textContent: String(s.vote_count) }),
            Object.assign(document.createElement("span"), { className: "sb-mark", textContent: s.voted ? "✓" : "+1" })
          );
        };
        syncBtn();
        voteBtn.addEventListener("click", async () => {
          if (votingKeys.has(s.track_key) || !available) return;
          votingKeys.add(s.track_key);
          const prevVoted = s.voted, prevCount = s.vote_count;
          const targetVoted = !s.voted;
          s.voted = targetVoted;
          s.vote_count = Math.max(0, s.vote_count + (targetVoted ? 1 : -1));
          syncBtn();
          const r = await call("vote", { body: { track_key: s.track_key, voted: targetVoted } }).catch(() => null);
          votingKeys.delete(s.track_key);
          if (r?.data?.ok) {
            s.voted = !!r.data.voted;
            s.vote_count = r.data.vote_count;
            syncBtn();
            loadBoard();
          } else {
            s.voted = prevVoted;
            s.vote_count = prevCount;
            syncBtn();
            if (r?.status === 404) {
              say(songStatus, "That song list updated — refreshing.", "info");
              loadBoard();
            } else if (r?.status === 429 && r.data) {
              say(songStatus, r.data.resets_in_sec ? `Too many requests. Try again in ${resetsIn(r.data.resets_in_sec)}.` : "Too many requests. Try again later.", "warn");
            } else if (available) {
              say(songStatus, "Couldn't update your vote. Try again.", "warn");
            }
          }
        });
        li.append(rank, info, voteBtn);
        boardList.append(li);
      });
    }
    if (added?.length) {
      addedStrip.replaceChildren(
        Object.assign(document.createElement("b"), { textContent: `${t("Added to Umadle")} ✓ ` }),
        Object.assign(document.createElement("span"), { textContent: added.map(a => a.title || a.track_key).join(", ") })
      );
      addedStrip.lastChild.setAttribute("translate", "no");
      addedStrip.hidden = false;
    } else {
      addedStrip.hidden = true;
    }
    board.hidden = !(songs?.length || added?.length);
    if (!board.hidden) {
      const anchorRow = anchorKey ? [...boardList.children].find(el => el.dataset.trackKey === anchorKey) : null;
      if (anchorRow) {
        const curTop = boardList.getBoundingClientRect().top;
        boardList.scrollTop += (anchorRow.getBoundingClientRect().top - curTop) - anchorDelta;
      } else if (prevScroll > 0) {
        boardList.scrollTop = prevScroll;
      }
      if (focusKey) {
        const targetRow = [...boardList.children].find(el => el.dataset.trackKey === focusKey);
        (targetRow?.querySelector(focusSel) ?? boardList).focus({ preventScroll: true });
      }
    }
  }
  async function loadBoard() {
    if (!available) return;
    const seq = ++boardSeq;
    const r = await call("songs");
    if (available && seq === boardSeq && r?.data?.ok) renderBoard(r.data.songs, r.data.added);
  }

  // --- Tabs ---
  function showTab(name, focus = false) {
    tab = name;
    for (const b of tabs) {
      const on = b.dataset.tab === name;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      panel.querySelector(`#${b.getAttribute("aria-controls")}`).hidden = !on;
      if (on && focus) b.focus();
    }
    if (name === "song") loadBoard();
    if (name === "feature") loadQuota();
  }
  for (const b of tabs) {
    b.addEventListener("click", () => showTab(b.dataset.tab));
    b.addEventListener("keydown", e => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault();
      const i = tabs.indexOf(b), n = tabs.length;
      const j = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + n) % n;
      showTab(tabs[j].dataset.tab, true);
    });
  }

  // --- Songs ---
  function clearPreview() {
    preview.hidden = true;
    preview.replaceChildren();
    owned.hidden = true;
    ownedFile = null;
    sendAnyway = false;
    syncSongSend();
  }
  function showPreview(provider, title, author) {
    const name = Object.assign(document.createElement("b"), { textContent: PROVIDER[provider] ?? provider });
    const label = Object.assign(document.createElement("span"), { textContent: title || author || t("Song link") });
    label.setAttribute("translate", "no");
    preview.dataset.provider = provider;
    preview.replaceChildren(name, Object.assign(document.createElement("i"), { textContent: "·", ariaHidden: "true" }), label);
    preview.title = [title, author].filter(Boolean).join(" — ");
    preview.hidden = false;
    ownedFile = findExisting(app, title, author);
    sendAnyway = false;
    owned.hidden = !ownedFile;
    ownedAnyway.hidden = false;
    syncSongSend();
    if (ownedFile) {
      const song = owned.querySelector(".owned-song");
      song.textContent = ownedFile.replace(/\.[^.]+$/, "");
      ownedPlay.hidden = !app.playSong;
    }
  }
  function syncSongSend() {
    songSend.disabled = songBusy || !linkOk || !available || linkCanonical !== peekFor || (!!ownedFile && !sendAnyway);
  }
  function checkUrl() {
    const raw = urlInput.value;
    const r = checkLink(raw);
    linkOk = r.kind === "ok";
    linkCanonical = r.kind === "ok" ? r.canonical : "";
    clearTimeout(peekTimer);
    if (!linkOk || linkCanonical !== peekFor) {
      peekAbort?.abort(); peekAbort = null;
      peekFor = "";
      clearPreview();
    }
    say(songHint, r.kind === "hint" ? HINTS[r.code] : "", r.kind === "hint" ? "warn" : "");
    urlInput.setAttribute("aria-invalid", String(r.kind === "hint"));
    if (r.kind !== "empty" && available) say(songStatus, "");
    syncSongSend();
    if (linkOk && linkCanonical !== peekFor) {
      const canonical = linkCanonical;
      peekTimer = setTimeout(() => peek(canonical), PEEK_DELAY);
    }
  }
  async function peek(canonical) {
    if (!available) return;
    peekAbort?.abort();
    const ctl = peekAbort = new AbortController();
    preview.hidden = false;
    preview.dataset.provider = checkLink(canonical).provider ?? "";
    preview.replaceChildren(Object.assign(document.createElement("span"), { className: "loading", textContent: t("Checking the link…") }));
    let r;
    try { r = await call("peek", { query: `&url=${encodeURIComponent(canonical)}`, signal: ctl.signal }); }
    catch { return; } // aborted: a newer link took over
    if (ctl !== peekAbort || linkCanonical !== canonical) return;
    peekAbort = null;
    peekFor = canonical;
    if (!r) return clearPreview();
    if (r.data?.ok) return showPreview(r.data.provider, r.data.title, r.data.provider_author);
    clearPreview();
    if (r.status === 400 && r.data?.code) {
      linkOk = false; linkCanonical = ""; peekFor = "";
      say(songHint, HINTS[r.data.code] ?? r.data.error ?? HINTS.invalid_url, "warn");
      urlInput.setAttribute("aria-invalid", "true");
      syncSongSend();
    }
  }
  urlInput.addEventListener("input", checkUrl);
  urlInput.addEventListener("paste", () => setTimeout(() => {
    if (linkOk && linkCanonical !== peekFor) { clearTimeout(peekTimer); peek(linkCanonical); }
  }));
  // The library match can be wrong (same title, different artist), so the block can be waved through.
  ownedAnyway.addEventListener("click", () => {
    sendAnyway = true;
    ownedAnyway.hidden = true;
    syncSongSend();
    songSend.focus({ preventScroll: true });
  });
  ownedPlay.addEventListener("click", () => {
    const file = ownedFile;
    if (!file) return;
    if (app.canPlay) { panel.close(); app.playSong(file); }
    else location.href = `./?free&song=${encodeURIComponent(file)}`;
  });
  songForm.addEventListener("submit", async e => {
    e.preventDefault();
    if (songSend.disabled) return;
    if (checkLink(urlInput.value).canonical !== linkCanonical) { checkUrl(); return; }
    const sentRaw = urlInput.value, sentCanonical = linkCanonical;
    songBusy = true;
    songSend.classList.add("busy");
    syncSongSend();
    say(songStatus, "Sending…");
    const r = await call("song", { body: { url: sentCanonical, website: songForm.elements.website.value } }).catch(() => null);
    songBusy = false;
    songSend.classList.remove("busy");
    if (r?.data?.ok) {
      say(songStatus, r.data.already_voted ? "You've already requested this song." : "Song request sent!", r.data.already_voted ? "info" : "ok");
      loadBoard();
      if (urlInput.value === sentRaw) {
        urlInput.value = "";
        linkOk = false; linkCanonical = ""; peekFor = "";
        clearPreview();
        say(songHint, "");
        urlInput.setAttribute("aria-invalid", "false");
        if (panel.open && tab === "song") urlInput.focus({ preventScroll: true });
      }
    } else if (r?.data) {
      const d = r.data;
      if (r.status === 429) say(songStatus, d.resets_in_sec ? `Too many requests. Try again in ${resetsIn(d.resets_in_sec)}.` : "Too many requests. Try again later.", "warn");
      else say(songStatus, HINTS[d.code] ?? d.error ?? "Couldn't send that. Try again later.", "warn");
    } else if (available) say(songStatus, "Couldn't send that. Check your connection and try again.", "warn");
    syncSongSend();
  });

  // --- Bug reports ---
  // A best guess at the device and browser, filled in once; the reporter can change either.
  function guessPlatform() {
    const ua = navigator.userAgent, p = navigator.userAgentData?.platform || navigator.platform || "";
    const touchMac = /Mac/.test(p) && navigator.maxTouchPoints > 1;
    if (/iPad/.test(ua) || touchMac) return "iPad";
    if (/iPhone/.test(ua)) return "iPhone";
    if (/Android/.test(ua)) {
      const model = ua.match(/Android [\d.]+; (?:[a-z]{2}-[a-z]{2}; )?([^;)]+?)(?: Build|\))/i)?.[1];
      return model && model !== "K" ? `Android (${model})` : /Mobile/.test(ua) ? "Android phone" : "Android tablet";
    }
    if (/CrOS/.test(ua)) return "Chromebook";
    if (/Win/.test(p) || /Windows/.test(ua)) return "Windows PC";
    if (/Mac/.test(p)) return "Mac";
    if (/Linux/.test(p)) return "Linux PC";
    return "";
  }
  function guessBrowser() {
    const ua = navigator.userAgent;
    const v = re => ua.match(re)?.[1]?.split(".")[0];
    let r;
    if ((r = v(/Edg(?:A|iOS)?\/([\d.]+)/))) return `Edge ${r}`;
    if ((r = v(/OPR\/([\d.]+)/))) return `Opera ${r}`;
    if ((r = v(/SamsungBrowser\/([\d.]+)/))) return `Samsung Internet ${r}`;
    if ((r = v(/(?:Firefox|FxiOS)\/([\d.]+)/))) return `Firefox ${r}`;
    if ((r = v(/CriOS\/([\d.]+)/))) return `Chrome ${r}`;
    if (navigator.userAgentData?.brands?.some(b => b.brand === "Brave")) return `Brave ${v(/Chrome\/([\d.]+)/) ?? ""}`.trim();
    if ((r = v(/Chrome\/([\d.]+)/))) return `Chrome ${r}`;
    if ((r = v(/Version\/([\d.]+).*Safari/))) return `Safari ${r}`;
    return "";
  }
  platformInput.value = guessPlatform();
  browserInput.value = guessBrowser();

  function category() { return cats.find(c => c.checked)?.value ?? ""; }
  // The title is the problem's first line, cut short, for the admin list.
  function currentReport() {
    const body = bodyInput.value.trim().slice(0, BODY_MAX);
    const first = body.split(/\r?\n/).find(l => l.trim())?.trim() ?? "";
    const title = first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
    return {
      category: category(),
      title: title.slice(0, TITLE_MAX),
      body,
      platform: platformInput.value.trim().slice(0, FIELD_MAX),
      browser: browserInput.value.trim().slice(0, FIELD_MAX),
    };
  }
  function syncCounter() {
    counter.textContent = `${bodyInput.value.length}/${BODY_MAX}`;
    counter.dataset.tone = bodyInput.value.length >= BODY_MAX ? "warn" : "";
  }
  function showQuota() {
    // Only shown once the day's limit is used up.
    if (!quota || !available || quota.remaining > 0) { quotaPill.hidden = true; return; }
    quotaPill.hidden = false;
    quotaPill.dataset.tone = "warn";
    quotaPill.textContent = t("Report limit reached");
  }
  function setQuota(d) {
    if (typeof d?.feature_remaining !== "number") return;
    quota = { remaining: d.feature_remaining, limit: d.feature_limit ?? FEATURE_LIMIT, resets_in_sec: d.resets_in_sec ?? 0, at: Date.now() };
    showQuota();
    syncFeatSend();
  }
  function syncFeatSend() {
    const ready = !!category() && bodyInput.value.trim().length > 0;
    featSend.disabled = featBusy || !available || !ready || (quota && quota.remaining <= 0);
  }
  async function loadQuota() {
    if (!available) return;
    if (quota) showQuota();
    const seq = ++quotaSeq;
    const r = await call("quota");
    if (seq === quotaSeq && r?.data?.ok) setQuota(r.data);
  }
  for (const c of cats) c.addEventListener("change", syncFeatSend);
  bodyInput.addEventListener("input", () => { syncCounter(); syncFeatSend(); if (featStatus.dataset.tone === "ok") say(featStatus, ""); });
  featForm.addEventListener("submit", async e => {
    e.preventDefault();
    if (featSend.disabled) return;
    const payload = currentReport();
    const key = JSON.stringify(payload);
    if (key !== requestFor) { requestId = newRequestId(); requestFor = key; }
    featBusy = true;
    featSend.classList.add("busy");
    syncFeatSend();
    say(featStatus, "Sending…");
    const r = await call("feature", { body: {
      ...payload, request_id: requestId, website: featForm.elements.website.value,
    } }).catch(() => null);
    featBusy = false;
    featSend.classList.remove("busy");
    if (r?.data) { quotaSeq++; setQuota(r.data); }
    if (r?.data?.ok) {
      requestId = newRequestId(); requestFor = "";
      say(featStatus, "Bug report sent. Thanks!", "ok");
      if (JSON.stringify(currentReport()) === key) {
        const keep = { platform: platformInput.value, browser: browserInput.value };
        featForm.reset();
        platformInput.value = keep.platform;
        browserInput.value = keep.browser;
        syncCounter();
      }
    } else if (r?.data) {
      const d = r.data;
      if (r.status === 429) {
        if (d.code === "quota_exceeded") {
          say(featStatus, d.resets_in_sec ? `That's 5 reports for today. More in ${resetsIn(d.resets_in_sec)}.` : "That's 5 reports for today. Try again tomorrow.", "warn");
        } else {
          say(featStatus, d.resets_in_sec ? `Too many requests. Try again in ${resetsIn(d.resets_in_sec)}.` : "Too many requests. Try again later.", "warn");
        }
      } else say(featStatus, d.error ?? "Couldn't send that. Try again later.", "warn");
      requestId = newRequestId(); requestFor = "";
    } else if (available) say(featStatus, "Couldn't send that. Check your connection and try again.", "warn");
    syncFeatSend();
  });

  // --- The dialog ---
  panel.querySelector(".close").addEventListener("click", () => panel.close());
  panel.addEventListener("click", e => { if (e.target === panel) panel.close(); });
  panel.addEventListener("close", () => {
    clearTimeout(peekTimer);
    peekAbort?.abort(); peekAbort = null;
    const back = opener;
    opener = null;
    if (back?.isConnected && back.getClientRects().length) back.focus({ preventScroll: true });
  });

  // "Last update: <date>" for songs, the newest date in song-changelog.json, linking to that update's list.
  let lastUpdateLoaded = false;
  function showLastUpdate() {
    const el = $("#suggest-last-update");
    if (!el || lastUpdateLoaded) return;
    lastUpdateLoaded = true;
    fetch("song-changelog.json", { cache: "no-cache" }).then(r => r.ok ? r.json() : {}).then(updates => {
      const date = Object.keys(updates).sort().at(-1);
      if (!date) return;
      const link = Object.assign(document.createElement("a"), { href: `songs.html?d=${date}` });
      link.textContent = new Intl.DateTimeFormat(LOCALE[lang], { dateStyle: "long", timeZone: "UTC" })
        .format(new Date(`${date}T00:00:00Z`));
      el.replaceChildren(`${t("Last update:")} `, link);
      el.hidden = false;
    }).catch(() => { lastUpdateLoaded = false; });
  }

  function open(which = tab, from = document.activeElement) {
    opener = from instanceof HTMLElement ? from : null;
    if (SONG_REQUESTS_OPEN) showLastUpdate();
    if (!panel.open) panel.showModal();
    showTab(which === "feature" || !SONG_REQUESTS_OPEN ? "feature" : "song");
    if (linkOk && linkCanonical !== peekFor) checkUrl();
    if (tab === "song" && matchMedia("(pointer: fine)").matches) urlInput.focus({ preventScroll: true });
    else if (SONG_REQUESTS_OPEN) tabs.find(b => b.dataset.tab === tab)?.focus({ preventScroll: true });
    if (songStatus.dataset.tone === "ok" || songStatus.dataset.tone === "info") say(songStatus, "");
    if (featStatus.dataset.tone === "ok") say(featStatus, "");
  }

  urlInput.maxLength = 500;
  bodyInput.maxLength = BODY_MAX;
  platformInput.maxLength = browserInput.maxLength = FIELD_MAX;
  syncCounter(); syncSongSend(); syncFeatSend();
  return { open, close: () => panel.close(), get tab() { return tab; } };
}
