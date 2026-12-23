// Private song requests and bug reports. The API enforces duplicate checks and quotas.
import { t } from "./i18n.js?v=1bdc538e";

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
  return { kind: "hint", code: "invalid_url" };
}
const messages = {
  duplicate: "This song has already been submitted.",
  added: "This song is already on Umadle.",
  songs_closed: "Song submissions are closed.",
  quota_exceeded: "All 10 submissions have been used.",
  rate_limit: "Too many requests. Try again shortly.",
  metadata: "Could not read this video. Try another public YouTube link.",
  timestamp: "Use minutes and seconds, like 1:23.",
};
const newRequestId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
function resetsIn(sec) {
  const m = Math.max(1, Math.ceil((sec ?? 0) / 60));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

export function createSuggestions(songsOpen) {
  const panel = document.getElementById("suggest-panel");
  if (!panel) return { open() {}, close() {} };
  const $ = sel => panel.querySelector(sel);
  const tabs = [...panel.querySelectorAll('[role="tab"]')];
  const songForm = $("#suggest-song"), featForm = $("#suggest-feature");
  const urlInput = $("#suggest-url"), songHint = $("#suggest-url-hint"), preview = $("#suggest-preview");
  const songSend = $("#suggest-song-send"), songStatus = $("#suggest-song-status");
  const timestamp = $("#song-time"), left = $("#song-left");
  const quotaPill = $("#suggest-quota"), featSend = $("#suggest-feature-send"), featStatus = $("#suggest-feature-status");
  const platformInput = $("#suggest-platform"), browserInput = $("#suggest-browser");
  const bodyInput = $("#suggest-body"), counter = $("#suggest-count");
  const cats = [...panel.querySelectorAll('#suggest-cats input[name="category"]')];

  let tab = "feature", opener = null;
  let available = true, ready = "", peekTimer, peekAbort, remaining = null, closed = !songsOpen();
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
    syncSongSend(); syncFeatSend();
  }
  function say(el, text, tone = "") {
    el.textContent = text ? t(text) : "";
    el.dataset.tone = tone;
  }

  function syncSongSend() {
    const valid = !timestamp.value.trim() || /^\d{1,4}:[0-5]\d$/.test(timestamp.value.trim());
    timestamp.setAttribute("aria-invalid", String(!valid));
    songSend.disabled = !valid || songBusy || closed || !songsOpen() || !available || !ready || remaining === 0;
    say($("#song-time-error"), valid ? "" : messages.timestamp, "warn");
    if (remaining === 0 && !songStatus.textContent) say(songStatus, messages.quota_exceeded, "warn");
    if (closed) say(songStatus, messages.songs_closed, "warn");
  }
  function expire() {
    closed = true;
    ready = "";
    urlInput.disabled = timestamp.disabled = true;
    syncSongSend();
  }
  function songQuota(d) {
    if (d?.songs_open === false || d?.code === "songs_closed") expire();
    if (typeof d?.song_remaining === "number") {
      remaining = d.song_remaining;
      left.textContent = t("Remaining") + " · " + remaining + " / 10";
    }
    syncSongSend();
  }
  function checkUrl() {
    clearTimeout(peekTimer);
    peekAbort?.abort();
    ready = "";
    preview.hidden = true;
    say(songStatus, "");
    const link = checkLink(urlInput.value);
    say(songHint, link.kind === "hint" ? "Paste a link to one YouTube video." : "");
    syncSongSend();
    if (link.kind !== "ok" || closed) return;
    const ctl = peekAbort = new AbortController();
    peekTimer = setTimeout(async () => {
      say(songStatus, "Checking YouTube…");
      const r = await call("peek", { query: "&url=" + encodeURIComponent(link.canonical), signal: ctl.signal }).catch(() => null);
      if (ctl.signal.aborted || closed) return;
      const d = r?.data;
      if (d?.title && d.artist) {
        preview.replaceChildren(Object.assign(document.createElement("b"), { textContent: d.title }),
          Object.assign(document.createElement("span"), { textContent: d.artist }));
        preview.hidden = false;
      }
      if (d?.ok) ready = link.canonical;
      say(songStatus, ready ? "" : messages[d?.code] ?? d?.error ?? "Could not check this link. Try again.", "warn");
      songQuota(d);
    }, PEEK_DELAY);
  }
  urlInput.addEventListener("input", checkUrl);
  timestamp.addEventListener("input", syncSongSend);
  songForm.addEventListener("submit", async e => {
    e.preventDefault();
    syncSongSend();
    if (songSend.disabled) return;
    if (ready !== checkLink(urlInput.value).canonical) return checkUrl();
    songBusy = urlInput.disabled = timestamp.disabled = true;
    syncSongSend();
    say(songStatus, "Sending…");
    const r = await call("song", { body: { url: ready, timestamp: timestamp.value.trim(), website: songForm.elements.website.value } });
    const d = r?.data;
    songBusy = false;
    urlInput.disabled = timestamp.disabled = closed;
    if (d?.ok) {
      songForm.reset();
      ready = "";
      preview.hidden = true;
      say(songStatus, "Song submitted. Thank you!", "ok");
    } else {
      if (["duplicate", "added"].includes(d?.code)) ready = "";
      say(songStatus, messages[d?.code] ?? d?.error ?? "Couldn't send that. Try again later.", "warn");
    }
    quotaSeq++;
    songQuota(d);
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
    // The page's state, recent errors and device details go along (see umaDiag in index.html's head).
    let diag;
    try { diag = globalThis.umaDiag?.collect(); } catch {}
    const report = { ...payload, request_id: requestId, website: featForm.elements.website.value };
    // The server takes 48 KB: the report itself always goes, the diagnostics only if they fit.
    if (diag && new TextEncoder().encode(JSON.stringify({ ...report, diag })).length <= 48000) report.diag = diag;
    const r = await call("feature", { body: report }).catch(() => null);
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

  function open(which = "feature", from = document.activeElement) {
    opener = from instanceof HTMLElement ? from : null;
    tab = which;
    for (const b of tabs) panel.querySelector("#" + b.getAttribute("aria-controls")).hidden = b.dataset.tab !== tab;
    $("#suggest-title-h").textContent = t(tab === "song" ? "Suggest a song" : "Report a bug");
    if (!panel.open) panel.showModal();
    if (tab === "song") {
      if (!songsOpen()) expire();
      if (!songBusy && !closed) {
        if (urlInput.value) checkUrl();
        else say(songStatus, "");
        const seq = ++quotaSeq;
        call("quota").then(r => { if (seq === quotaSeq) songQuota(r?.data); });
        if (matchMedia("(pointer: fine)").matches) urlInput.focus({ preventScroll: true });
      }
    } else {
      if (featStatus.dataset.tone === "ok") say(featStatus, "");
      loadQuota();
    }
  }

  urlInput.maxLength = 500;
  bodyInput.maxLength = BODY_MAX;
  platformInput.maxLength = browserInput.maxLength = FIELD_MAX;
  syncCounter(); syncSongSend(); syncFeatSend();
  return { open, expire, close: () => panel.close(), get tab() { return tab; } };
}
