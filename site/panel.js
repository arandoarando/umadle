// Moved out of index.html's main module (createPanel): the "History as a month calendar" sections and those after
// it up to "Backup buttons". The page's own state comes in through `app`, whose getters (and
// setters, for its lets) read and write the page's variables, so app.uma is always the uma on stage now.
// Uses from the page: $a, CHARAS, DAILY, DANCES, DANCE_NAMES, FRIEND_PENDING, MODELS, TEST_HOST, account, accountButton, accountPanel, accountTable, beatTable, danceName, downloadBlob, encodeShare, fmtDay, fmtNum, known, manifest, nameOf, outfits, panelMore, panelRows, panelShown, plural, rankOf, scoreRoll, scoreTable, store, stored, sync, thumb, today, todaysRoll, unstore
import { BADGES, badgeProgress } from "./badges.js?v=464673fd";
import { ALL_FAKEOUTS as FAKEOUTS, FAKEOUT_NAMES } from "./fakeouts.js?v=61ad6a26";
import { drawRecap, drawYearRecap, monthStats, yearStats } from "./recap.js?v=7fe8e73a";
import { levelOf, paintScore } from "./score-colours.js?v=ea5ce725";
import { SIGNATURES, signatureOf } from "./signature.js?v=8e9ec389";
import { songAudioUrl } from "./song-filename.mjs?v=97dedcec";

export function createPanel(app) {
  // --- History as a month calendar: each rolled day coloured by how rare its score is (as now
  // scored), and picking one shows its roll under the month. The list is the other view. ---
  let calMonth = null, calPick = null, historyView = app.stored("uma-history-view") === "list" ? "list" : "calendar";
  const addMonths = (month, n) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 7);
  // How rare a score is, in the calendar's six steps: 1 bottom 5%, 2 bottom half, 3 top half, 4 top 25%,
  // 5 top 5%, 6 top 1%. Without the table, by the cut-offs the scores had when this was written.
  function rarity(points, table) {
    const r = table?.above && app.rankOf(table.above, points);
    if (r) return levelOf(r);
    return points >= 925 ? 6 : points >= 857 ? 5 : points >= 707 ? 4 : points >= 558 ? 3 : points > 235 ? 2 : 1;
  }

  function showHistoryView() {
    app.$a(".calendar").hidden = historyView !== "calendar";
    app.$a(".history ol").hidden = historyView !== "list";
    for (const b of app.$a(".view-toggle").children) b.setAttribute("aria-pressed", b.dataset.view === historyView);
  }
  app.$a(".view-toggle").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    historyView = b.dataset.view;
    app.store("uma-history-view", historyView);
    showHistoryView();
  };

  function renderCalendar(table) {
    const acct = app.account.load(), days = Object.keys(acct.days).sort(), t = app.today();
    const first = (days[0] ?? t).slice(0, 7), last = t.slice(0, 7);
    if (!calMonth || calMonth < first || calMonth > last) calMonth = last;
    const [y, m] = calMonth.split("-").map(Number);
    app.$a(".cal-title b").textContent = app.fmtDay(`${calMonth}-01`, { month: "long", year: "numeric" });
    const shown = days.filter(d => d.startsWith(calMonth)), pts = shown.map(d => app.account.current(acct.days[d], table).points);
    app.$a(".cal-title small").textContent = shown.length
      ? `${app.plural(shown.length, "day")} rolled · best ${Math.max(...pts)} · average ${Math.round(pts.reduce((a, b) => a + b, 0) / pts.length)}`
      : "No rolls this month";
    app.$a(".cal-recap").hidden = shown.length < 3 || calMonth >= last; // finished months with at least 3 rolls only
    app.$a(".cal-recap").textContent = `See ${app.fmtDay(`${calMonth}-01`, { month: "long" })}'s recap`;
    app.$a('.cal-step[data-step="-1"]').disabled = calMonth <= first;
    app.$a('.cal-step[data-step="1"]').disabled = calMonth >= last;

    const grid = app.$a(".cal-grid");
    grid.replaceChildren();
    for (let i = 0; i < 7; i++) // Monday first (1 Jan 2024 was a Monday)
      grid.append(Object.assign(document.createElement("span"), { className: "wd", textContent: app.fmtDay(`2024-01-0${i + 1}`, { weekday: "short" }) }));
    for (let i = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; i > 0; i--) grid.append(document.createElement("span"));
    const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let n = 1; n <= count; n++) {
      const day = `${calMonth}-${String(n).padStart(2, "0")}`, e = acct.days[day];
      const cell = document.createElement(e ? "button" : "span");
      cell.className = "cal-day" + (day === t ? " today" : "");
      cell.textContent = n;
      if (e) {
        const cur = app.account.current(e, table);
        cell.classList.add(`r${rarity(cur.points, table)}`);
        cell.dataset.day = day;
        cell.setAttribute("aria-pressed", day === calPick);
        cell.title = `${cur.points} points${cur.label ? ` · ${cur.label}` : ""}`;
        cell.setAttribute("aria-label", `${app.fmtDay(day, { weekday: "long", day: "numeric", month: "long" })}: ${cell.title}`);
      }
      grid.append(cell);
    }
    renderCalDetail(table);
  }

  function renderCalDetail(table) {
    const box = app.$a(".cal-detail"), acct = app.account.load(), e = calPick && acct.days[calPick];
    box.replaceChildren();
    if (!e) {
      calPick = null;
      const hint = Object.assign(document.createElement("p"), { className: "hint" });
      hint.textContent = Object.keys(acct.days).length ? "Pick a coloured day to see its roll."
        : app.DAILY ? "Your daily rolls will colour in the days here, starting with today's." : "Your daily rolls will colour in the days here. Free mode rolls don't count.";
      return box.append(hint);
    }
    const cur = app.account.current(e, table), w = rollWords(e), level = rarity(cur.points, table);
    const [artist, title] = app.known(e.song) && e.song.includes(" - ") ? e.song.replace(/\.[^.]+$/, "").split(/ - (.*)/) : ["", w.song];
    const card = document.createElement("div");
    card.className = "cal-card";
    card.innerHTML = `<div class="face"></div><div class="info"><span class="when"></span><b class="who"></b><span class="outfit"></span>
      <div class="score"><b></b><span class="of">/ 1000</span></div><span class="song"></span><span class="dance"></span><div class="buttons"></div></div>`;
    fillFace(card.querySelector(".face"), e.outfit);
    card.querySelector(".when").textContent = app.fmtDay(calPick, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    card.querySelector(".who").textContent = w.chara;
    card.querySelector(".outfit").textContent = w.outfit;
    const score = card.querySelector(".score");
    score.querySelector("b").textContent = cur.points;
    paintScore(score.querySelector("b"), level);
    if (cur.label) score.append(Object.assign(document.createElement("span"), { className: `tag r${level}`, textContent: cur.label }));
    if (cur.changed) score.append(Object.assign(document.createElement("span"), { className: "was", textContent: `was ${e.scored.points}` }));
    card.querySelector(".song").textContent = `♪ ${title}${artist ? ` · ${artist}` : ""}`;
    card.querySelector(".dance").textContent = `Dance: ${w.dance}`;
    const watch = document.createElement(watchable(e) ? "a" : "button");
    watch.className = "btn pink";
    if (watchable(e)) {
      watch.href = watchLink(e, "", calPick);
      watch.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"><path d="M8 5v14l11-7z"/></svg>Watch in full`;
    } else { watch.disabled = true; watch.textContent = "No longer on the site"; }
    const btns = card.querySelector(".buttons");
    btns.append(watch);
    if (watchable(e) && app.formatScoreText) {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "btn";
      copy.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg><span>Copy text</span>`;
      copy.onclick = async () => {
        const sc = table && app.scoreRoll(table, e);
        const text = app.formatScoreText(e, sc, calPick);
        try {
          await navigator.clipboard.writeText(text);
          copy.querySelector("span").textContent = "Copied";
          setTimeout(() => { if (copy.isConnected) copy.querySelector("span").textContent = "Copy text"; }, 1600);
        } catch { prompt("Copy your result:", text); }
      };
      btns.append(copy);
    }
    box.append(card);
  }

  app.$a(".cal-grid").onclick = async e => {
    const cell = e.target.closest("button.cal-day");
    if (!cell) return;
    calPick = calPick === cell.dataset.day ? null : cell.dataset.day;
    for (const b of app.$a(".cal-grid").querySelectorAll("button.cal-day")) b.setAttribute("aria-pressed", b.dataset.day === calPick);
    renderCalDetail(await app.accountTable());
    if (calPick) app.$a(".cal-detail").scrollIntoView({ block: "nearest", behavior: document.documentElement.classList.contains("reduce-motion") ? "auto" : "smooth" });
  };
  for (const b of app.accountPanel.querySelectorAll(".cal-step")) b.onclick = async () => {
    calMonth = addMonths(calMonth, +b.dataset.step);
    if (calPick && !calPick.startsWith(calMonth)) calPick = null;
    renderCalendar(await app.accountTable());
  };

  // --- The monthly recap (recap.js draws it): on the 1st (UTC), a pill offers last month's, once it's
  // been rolled in; the calendar's "See …'s recap" opens any finished month's. Test hosts: ?recap
  // shows the pill on any day. ---
  const recapPanel = document.getElementById("recap-panel"), recapHint = document.getElementById("recap-hint");
  const RECAP_MONTH = addMonths(app.today().slice(0, 7), -1);
  let recapFile = null;
  const charaOf = outfit => app.known(outfit) && /^\d+ .+? - ./.test(outfit) ? app.nameOf(outfit)[0] : null;

  async function openRecap(month) {
    const table = await app.accountTable(), acct = app.account.load();
    const stats = monthStats(acct, month, {
      score: e => app.account.current(e, table), level: p => rarity(p, table), chara: charaOf,
      artist: song => app.known(song) && song.includes(" - ") ? song.split(" - ")[0] : null,
    });
    if (!stats) return;
    const title = app.fmtDay(`${month}-01`, { month: "long", year: "numeric" }), best = rollWords(stats.best.e);
    let image = null;
    if (app.known(stats.best.e.outfit)) {
      const img = new Image();
      img.src = app.thumb("outfits", stats.best.e.outfit);
      try { await img.decode(); image = img; } catch {} // drawn without her if her picture won't load
    }
    const canvas = drawRecap(stats, {
      title, name: acct.name, image, best: { chara: best.chara, outfit: best.outfit, song: best.song },
      worst: rollWords(stats.worst.e).chara,
      weekdays: [...Array(7)].map((_, i) => app.fmtDay(`2024-01-0${i + 1}`, { weekday: "short" })), // 1 Jan 2024 was a Monday
    });
    const blob = await new Promise(done => canvas.toBlob(done, "image/png"));
    recapFile = new File([blob], `Umadle ${title} recap.png`, { type: "image/png" });
    recapShareText = "My month on Umadle";

    const img = recapPanel.querySelector("img");
    if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(blob);
    img.alt = `${title} recap: ${stats.rolled} of ${stats.length} days rolled. Best roll ${stats.best.points} points` +
      (stats.best.label ? ` (${stats.best.label})` : "") + ` with ${best.chara}. Average ${stats.avg}, total ${app.fmtNum(stats.total)}, ` +
      `longest streak ${app.plural(stats.longest, "day")}, ${app.plural(stats.rare, "top 5% roll")}.` +
      (stats.topUma?.[1] > 1 ? ` Most rolled uma: ${stats.topUma[0]}, ${stats.topUma[1]} times.` : "");
    document.getElementById("recap-title").textContent = `${app.fmtDay(`${month}-01`, { month: "long" })} recap`;
    recapPanel.querySelector('[data-recap="share"]').hidden = !navigator.canShare?.({ files: [recapFile] });
    recapPanel.querySelector('[data-recap="copy"]').hidden = !(window.ClipboardItem && navigator.clipboard?.write);
    recapPanel.querySelector(".msg").textContent = "";
    recapPanel.showModal();
    if (month === RECAP_MONTH) { app.store("uma-recap-seen", month); recapHint.hidden = true; }
  }

  let recapShareText = "My month on Umadle"; // or "My <year> on Umadle" for a year in review
  recapPanel.querySelector(".close").onclick = () => recapPanel.close();
  recapPanel.addEventListener("click", e => { if (e.target === recapPanel) recapPanel.close(); }); // the backdrop
  recapPanel.querySelector(".buttons").onclick = async e => {
    const b = e.target.closest("[data-recap]"), msg = recapPanel.querySelector(".msg");
    if (!b || !recapFile) return;
    msg.textContent = "";
    if (b.dataset.recap === "share") {
      try { await navigator.share({ files: [recapFile], title: recapFile.name.replace(/\.png$/, ""), text: `${recapShareText}: https://umadle.me` }); }
      catch (err) { if (err.name !== "AbortError") msg.textContent = "Sharing didn't work here. Try Download instead."; }
    } else if (b.dataset.recap === "download") {
      app.downloadBlob(recapFile, recapFile.name);
    } else if (b.dataset.recap === "copy") {
      const label = b.querySelector("span");
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": recapFile })]);
        label.textContent = "Copied";
        setTimeout(() => label.textContent = "Copy image", 1600);
      } catch { msg.textContent = "This browser wouldn't copy the image. Try Download instead."; }
    }
  };
  app.$a(".cal-recap").onclick = () => openRecap(calMonth);

  async function openYearRecap(year) {
    const table = await app.accountTable(), acct = app.account.load();
    const stats = yearStats(acct, year, {
      score: e => app.account.current(e, table), level: p => rarity(p, table), chara: charaOf,
      artist: song => app.known(song) && song.includes(" - ") ? song.split(" - ")[0] : null,
    });
    if (!stats) return;
    const best = rollWords(stats.best.e);
    let image = null;
    if (app.known(stats.best.e.outfit)) {
      const img = new Image();
      img.src = app.thumb("outfits", stats.best.e.outfit);
      try { await img.decode(); image = img; } catch {}
    }
    const monthNames = [...Array(12)].map((_, i) => app.fmtDay(`2024-${String(i + 1).padStart(2, "0")}-01`, { month: "short" }));
    // Badges earned in the year: those the history had by its end that it hadn't before it began
    // (null until badges.js can tell, as luck badges need the score table).
    let badges = null;
    if (app.manifest && app.beatTable) {
      const upTo = end => Object.fromEntries(Object.entries(acct.days).filter(([d]) => d < end));
      const earned = days => new Set(badgeProgress(days, { table: app.beatTable, rewards: app.account.rewards, score: app.scoreRoll,
        site: { outfits: app.outfits, dances: app.DANCES, songs: app.manifest?.music ?? [] } }).filter(b => b.earned).map(b => b.id));
      const before = earned(upTo(`${year}-`));
      badges = [...earned(upTo(`${+year + 1}-`))].filter(id => !before.has(id)).length;
    }
    const canvas = drawYearRecap(stats, {
      title: String(year), name: acct.name, image, best: { chara: best.chara, outfit: best.outfit, song: best.song },
      worst: rollWords(stats.worst.e).chara, monthNames, badges,
    });
    const blob = await new Promise(done => canvas.toBlob(done, "image/png"));
    recapFile = new File([blob], `Umadle ${year} recap.png`, { type: "image/png" });
    recapShareText = `My ${year} on Umadle`;
    const img = recapPanel.querySelector("img");
    if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(blob);
    img.alt = `${year} recap: ${stats.rolled} of ${stats.length} days rolled. Best roll ${stats.best.points} points` +
      (stats.best.label ? ` (${stats.best.label})` : "") + ` with ${best.chara}. Average ${stats.avg}, total ${app.fmtNum(stats.total)}, ` +
      `longest streak ${app.plural(stats.longest, "day")}, ${app.plural(stats.rare, "top 5% roll")}.` +
      (badges ? ` ${app.plural(badges, "badge")} earned.` : "");
    document.getElementById("recap-title").textContent = `${year} recap`;
    recapPanel.querySelector('[data-recap="share"]').hidden = !navigator.canShare?.({ files: [recapFile] });
    recapPanel.querySelector('[data-recap="copy"]').hidden = !(window.ClipboardItem && navigator.clipboard?.write);
    recapPanel.querySelector(".msg").textContent = "";
    recapPanel.showModal();
    // The pill's year (last year's on 1 Jan, this year's on 31 Dec) is seen once it's opened, from
    // the pill or the You tab; then 1 Jan's pill can offer December's recap.
    if (String(year) === recapHintYear()) { app.store("uma-year-recap-seen", String(year)); checkRecapHint(); }
  }

  // --- All-time breakdown (You tab): 6-tier score distribution, favourites/most-rolled, lowest
  // roll ever, and Yearly recap buttons for every year in the history. ---
  const TIER_META = [
    [6, "Top 1%", "r6"], [5, "Top 5%", "r5"], [4, "Top 25%", "r4"],
    [3, "Top half", "r3"], [2, "Bottom half", "r2"], [1, "Bottom 5%", "r1"],
  ];
  function renderAllTime(table) {
    const sec = app.$a(".alltime");
    if (!sec) return;
    const acct = app.account.load(), days = Object.keys(acct.days).sort();
    sec.hidden = !days.length;
    if (!days.length) return;
    const curMonth = app.today().slice(0, 7), todayStr = app.today();
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    const umaN = new Map(), artistN = new Map(), danceN = new Map(), monthN = new Map();
    let worst = null;
    const years = new Set();
    for (const day of days) {
      years.add(day.slice(0, 4));
      const m = day.slice(0, 7);
      monthN.set(m, (monthN.get(m) ?? 0) + 1);
      const e = acct.days[day], cur = app.account.current(e, table), lvl = rarity(cur.points, table);
      counts[lvl]++;
      if (!worst || cur.points < worst.points) worst = { day, e, ...cur, lvl };
      const ch = charaOf(e.outfit);
      if (ch) umaN.set(ch, (umaN.get(ch) ?? 0) + 1);
      const art = app.known(e.song) && e.song.includes(" - ") ? e.song.split(" - ")[0] : null;
      if (art) artistN.set(art, (artistN.get(art) ?? 0) + 1);
      if (app.known(e.dance)) danceN.set(e.dance, (danceN.get(e.dance) ?? 0) + 1);
    }
    const maxBin = Math.max(1, ...Object.values(counts));
    const dist = sec.querySelector(".dist");
    dist.replaceChildren(...TIER_META.map(([lvl, label, cls]) => {
      const n = counts[lvl], pct = Math.round(n / days.length * 100);
      const row = document.createElement("div");
      row.className = "dist-row";
      row.innerHTML = `<span class="lbl"></span><i class="track"><s class="${cls}"></s></i><b class="val"></b>`;
      row.querySelector(".lbl").textContent = label;
      row.querySelector("s").style.width = `${n ? Math.max(4, n / maxBin * 100) : 0}%`;
      row.querySelector(".val").textContent = `${n} (${pct}%)`;
      return row;
    }));
    const topOf = map => [...map].reduce((a, c) => !a || c[1] > a[1] ? c : a, null);
    const topUma = topOf(umaN), topArtist = topOf(artistN), topDance = topOf(danceN);
    const hl = sec.querySelector(".highlights");
    hl.replaceChildren();
    const addHl = (label, value, sub, href) => {
      const el = document.createElement(href ? "a" : "div");
      el.className = "hl-tile" + (href ? " link-tile" : "");
      if (href) { el.href = href; el.title = "Watch this roll"; }
      el.innerHTML = `<span></span><b></b><small></small>`;
      el.querySelector("span").textContent = label;
      el.querySelector("b").textContent = value;
      el.querySelector("small").textContent = sub;
      hl.append(el);
    };
    if (topUma) addHl("Most rolled uma", topUma[0], `${app.plural(topUma[1], "time")} · ${umaN.size} unique`);
    if (topArtist) addHl("Most heard artist", topArtist[0], app.plural(topArtist[1], "roll"));
    if (topDance) addHl("Most rolled dance", app.DANCES.includes(topDance[0]) ? app.danceName(topDance[0]) : (app.DANCE_NAMES[topDance[0]] ?? topDance[0]), app.plural(topDance[1], "time"));
    if (worst) {
      const w = rollWords(worst.e);
      addHl("Lowest roll ever", `${worst.points} / 1000`, `${w.chara} · ${app.fmtDay(worst.day, { day: "numeric", month: "short", year: "numeric" })}`, watchable(worst.e) ? watchLink(worst.e, "", worst.day) : null);
    }
    // Earned monthly recaps: completed past months with at least 3 rolls.
    // Yearly recaps unlock on December 31st of that year.
    const earnedMonths = [...monthN.entries()].filter(([m, n]) => m < curMonth && n >= 3).map(([m]) => m).sort().reverse();
    const unlockedYears = [...years].filter(yr => todayStr >= `${yr}-12-31`).sort().reverse();
    const recapBox = sec.querySelector(".year-recaps");
    recapBox.replaceChildren();
    recapBox.hidden = !earnedMonths.length && !unlockedYears.length;
    if (earnedMonths.length || unlockedYears.length) {
      const row = document.createElement("div");
      row.className = "recap-row";
      let prevTray = null;
      if (earnedMonths.length) {
        const latest = earnedMonths[0];
        const mainBtn = document.createElement("button");
        mainBtn.type = "button";
        mainBtn.className = "btn pink";
        mainBtn.textContent = `See ${app.fmtDay(`${latest}-01`, { month: "long", year: "numeric" })} recap`;
        mainBtn.onclick = () => openRecap(latest);
        row.append(mainBtn);
        if (earnedMonths.length > 1) {
          const prevBtn = document.createElement("button");
          prevBtn.type = "button";
          prevBtn.className = "btn prev-months-btn";
          prevBtn.setAttribute("aria-expanded", "false");
          prevBtn.innerHTML = `<span>Previous months</span><svg viewBox="0 0 24 24" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`;
          prevTray = document.createElement("div");
          prevTray.className = "prev-months";
          prevTray.hidden = true;
          for (const m of earnedMonths.slice(1)) {
            const mb = document.createElement("button");
            mb.type = "button";
            mb.className = "month-chip";
            mb.textContent = app.fmtDay(`${m}-01`, { month: "short", year: "numeric" });
            mb.onclick = () => openRecap(m);
            prevTray.append(mb);
          }
          prevBtn.onclick = () => {
            const open = prevTray.hidden;
            prevTray.hidden = !open;
            prevBtn.setAttribute("aria-expanded", open);
          };
          row.append(prevBtn);
        }
      }
      for (const yr of unlockedYears) {
        const yb = document.createElement("button");
        yb.type = "button";
        yb.className = "btn";
        yb.textContent = `See ${yr} recap`;
        yb.onclick = () => openYearRecap(yr);
        row.append(yb);
      }
      recapBox.append(row);
      if (prevTray) recapBox.append(prevTray);
    }
  }

  // The pill: Dec 31 / Jan 1 offers the yearly recap; the 1st of any month offers last month's recap
  // once the user has at least 3 rolls in that finished month.
  const recapTest = app.TEST_HOST && new URLSearchParams(location.search).has("recap");
  const yearRecapTest = app.TEST_HOST && new URLSearchParams(location.search).has("yearrecap");
  // The year the pill offers today: this one on 31 Dec (once that day's rolled, so it's all in),
  // last year's on 1 Jan; null on other days.
  let hintKind = "month", hintYear = null;
  function recapHintYear() {
    const t = app.today(), y = t.slice(0, 4);
    return t.endsWith("-12-31") || yearRecapTest ? y : t.endsWith("-01-01") ? String(+y - 1) : null;
  }
  // Run when the history's in and again once today's roll is (index.html), and when a recap's seen.
  function checkRecapHint() {
    if (!app.DAILY || !app.account.available) return;
    const days = Object.keys(app.account.load().days), t = app.today(), year = recapHintYear();
    recapHint.hidden = true;
    if (year && (yearRecapTest || app.stored("uma-year-recap-seen") !== year) && days.some(d => d.startsWith(`${year}-`))
        && (!t.endsWith("-12-31") || yearRecapTest || days.includes(t))) {
      hintKind = "year";
      hintYear = year;
      recapHint.querySelector("span").textContent = `Your ${year} year in review is ready`;
      recapHint.hidden = false;
      return;
    }
    if (!(t.endsWith("-01") || recapTest)) return;
    if (!recapTest && app.stored("uma-recap-seen") === RECAP_MONTH) return;
    if (days.filter(d => d.startsWith(RECAP_MONTH)).length < 3) return;
    hintKind = "month";
    recapHint.querySelector("span").textContent = `Your ${app.fmtDay(`${RECAP_MONTH}-01`, { month: "long" })} recap is ready`;
    recapHint.hidden = false;
  }
  app.sync.loaded.then(() => app.guideOver).then(checkRecapHint);
  recapHint.querySelector(".open").onclick = () => hintKind === "year" ? openYearRecap(hintYear) : openRecap(RECAP_MONTH);
  recapHint.querySelector(".dismiss").onclick = () => {
    recapHint.hidden = true;
    app.store(hintKind === "year" ? "uma-year-recap-seen" : "uma-recap-seen", hintKind === "year" ? hintYear : RECAP_MONTH);
    if (hintKind === "year") checkRecapHint(); // 1 Jan: December's recap next
  };

  // --- Collection: every uma (with her outfits), song, dance, badge and special (signature rolls
  // and reel fakeouts) on the site, collected by rolling daily. Clicking unlocked items reveals the
  // days you rolled them (with replay links), song previews, and a direct jump to Free mode. ---
  let collKind = "umas", collShow = "all", collQuery = "", collPick = null;
  const COLL_PLACEHOLDERS = { umas: "Search umas…", songs: "Search unlocked songs…", dances: "Search dances…", badges: "Search badges…", specials: "Search unlocked specials…" };
  const plainText = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const collCards = [...app.accountPanel.querySelectorAll(".coll-kinds button")], collFilter = [...app.accountPanel.querySelectorAll(".coll-filter button")];
  const collSearch = app.$a(".coll-search");
  // Song preview audio inside Collection: ducks stage music while playing, stops on close/switch.
  let previewAudio = null, previewSong = null;
  function stopPreview() {
    if (previewAudio) { previewAudio.pause(); previewAudio.src = ""; previewAudio = null; }
    previewSong = null;
    app.setStageDuck?.(false);
    for (const b of app.accountPanel.querySelectorAll(".preview-btn.playing")) {
      b.classList.remove("playing");
      b.querySelector("span").textContent = "Preview";
    }
  }
  function togglePreview(song, btn) {
    if (previewSong === song && previewAudio) { stopPreview(); return; }
    stopPreview();
    previewSong = song;
    previewAudio = new Audio(songAudioUrl(song));
    previewAudio.loop = true;
    previewAudio.volume = Math.min(1, Math.max(0.15, app.previewVolume?.() ?? 0.5));
    app.setStageDuck?.(true);
    btn.classList.add("playing");
    btn.querySelector("span").textContent = "Stop";
    previewAudio.play().catch(() => stopPreview());
  }
  app.accountPanel.addEventListener("close", stopPreview);

  for (const b of collCards) b.onclick = () => {
    stopPreview();
    collKind = b.dataset.kind;
    collQuery = "";
    collPick = null;
    if (collSearch) { collSearch.value = ""; collSearch.placeholder = COLL_PLACEHOLDERS[collKind] ?? "Search…"; }
    renderCollection();
    app.accountPanel.querySelector(".body").scrollTop = 0;
  };
  for (const b of collFilter) b.onclick = () => { stopPreview(); collShow = b.dataset.show; collPick = null; renderCollection(); };
  if (collSearch) collSearch.oninput = () => { collQuery = plainText(collSearch.value.trim()); renderCollection(); };

  // --- Badges (badges.js): milestones from the history, in the Collection tab. A new one shows a
  // pill along the bottom; which ones have been shown is kept per browser (uma-badges-seen), and the
  // first time the page sees any, it takes them as seen, so nobody gets a pile of them at once. ---
  const BADGE_COLORS = { roll: "#e0559a", score: "#9b5de5", streak: "#ff8a3d", collect: "#3a7bff", luck: "#e8a800", unluck: "#6b7488", quirk: "#14a394" };
  const BADGE_ICON = `<svg viewBox="0 0 40 40" aria-hidden="true"><path class="ribbon" d="M12 24 7 37l6-2 3 5 5-13zM28 24l5 13-6-2-3 5-5-13z"/>`
    + `<circle class="disc" cx="20" cy="17" r="14"/><circle class="ring" cx="20" cy="17" r="10.5"/>`
    + `<path class="star" d="m20 10.5 2 4.3 4.6.5-3.4 3.1 1 4.6-4.2-2.4-4.2 2.4 1-4.6-3.4-3.1 4.6-.5z"/></svg>`;
  const badgesNow = () => badgeProgress(app.account.load().days, { table: app.beatTable, rewards: app.account.rewards, score: app.scoreRoll,
                                                              site: { outfits: app.outfits, dances: app.DANCES, songs: app.manifest?.music ?? [] } });
  const badgeToast = Object.assign(document.createElement("button"), { id: "badge-toast", hidden: true, inert: true });
  badgeToast.setAttribute("aria-live", "polite");
  const toasts = document.getElementById("toasts") ?? document.body; // the pop-ups' shared slot: they stack, never overlap
  toasts.prepend(badgeToast);
  badgeToast.onclick = () => {
    badgeToast.hidden = true;
    badgeToast.inert = true;
    collKind = "badges";
    panelTab = "collection"; // the account panel opens on its Collection tab
    if (!app.accountPanel.open) app.accountButton.click(); else showTab("collection");
  };
  let badgeTimer = null, badgeRun = 0;
  async function checkBadges() {
    if (!app.manifest || !app.beatTable || !app.account.available) return; // luck badges need the table: wait for it
    // ...and every day's song in it (the page loads the scores in slices): a day it can't score
    // would count for nothing, and the report would lose badges. The latest check wins.
    const run = ++badgeRun, table = await app.accountTable().catch(() => null);
    if (run !== badgeRun || !table) return;
    const earned = badgesNow().filter(b => b.earned);
    reportBadges(earned);
    let seen = null;
    try { seen = JSON.parse(app.stored("uma-badges-seen") ?? "null"); } catch {}
    // Seen is never shrunk: a badge can drop out after an update (a % badge when the site grows, a
    // luck badge with a new score table), and earning it back isn't news.
    app.store("uma-badges-seen", JSON.stringify([...new Set([...(Array.isArray(seen) ? seen : []), ...earned.map(b => b.id)])]));
    if (!Array.isArray(seen)) return; // the first time: everything so far counts as seen
    const fresh = earned.filter(b => !seen.includes(b.id));
    if (!fresh.length) return;
    await app.guideOver;
    if (run !== badgeRun) return;
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => { // after the score and any roll banner
      const b = fresh[fresh.length - 1];
      badgeToast.style.setProperty("--c", BADGE_COLORS[b.group]);
      badgeToast.innerHTML = `${BADGE_ICON}<span><b></b><small></small></span>`;
      badgeToast.querySelector("b").textContent = fresh.length > 1 ? `${fresh.length} new badges!` : `New badge: ${b.name}`;
      badgeToast.querySelector("small").textContent = fresh.length > 1 ? fresh.map(x => x.name).join(", ") : b.what;
      badgeToast.hidden = false;
      badgeToast.inert = false;
      badgeTimer = setTimeout(() => { badgeToast.hidden = true; badgeToast.inert = true; }, 6000);
    }, 2600);
  }
  app.account.onChange(() => checkBadges());
  app.scoreTable.then(() => checkBadges());

  // --- Badge rarity: "Unlocked by X% of players" on each badge. The browser
  // sends what it's earned whenever that or its roll count changes (from BADGE_MIN_ROLLS rolls: fewer
  // aren't counted), and sync.php works out the shares once a UTC day. The test site has no PHP, so it
  // reads umadle.me's, and makes up sample numbers (marked as such) if there are none. ---
  const BADGE_MIN_ROLLS = 7, RARITY_MIN_PLAYERS = 10; // too few players and the shares say nothing
  let reportRun = null;
  function reportBadges(earned) {
    const a = app.account.load(), played = Object.keys(a.days).length;
    if (!app.DAILY || played < BADGE_MIN_ROLLS || reportRun) return;
    const ids = earned.map(b => b.id).sort(), sent = `${played} ${ids.join(",")}`;
    if (app.stored("uma-badges-sent") === sent) return;
    reportRun = (async () => {
      await app.sync.check();
      if (app.sync.state.available !== true) return;
      try {
        await app.sync.reportBadges(a, played, ids);
        app.store("uma-badges-sent", sent);
      } catch (err) {
        if (err.status === 400) app.store("uma-badges-sent", sent); // it won't take it: don't keep trying
        // 409: no roll from the server lately (rolled offline); tried again with the next change
      }
    })().finally(() => reportRun = null);
  }
  let badgeRarity = null, rarityLoad = null;
  function loadRarity() {
    return rarityLoad ??= (async () => {
      const here = !app.TEST_HOST;
      try {
        badgeRarity = await app.sync.badgeStats(here ? undefined : "https://umadle.me/sync.php");
      } catch {
        if (here) return;
        badgeRarity = sampleRarity();
      }
      if (collKind === "badges" && app.accountPanel.open) renderCollection();
    })();
  }
  // Test site only: made-up shares, the same each day, so the line can be seen before umadle.me has any.
  function sampleRarity() {
    const pct = {};
    for (const b of BADGES) {
      let h = 2166136261;
      for (const ch of b.id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
      const u = (h >>> 0) / 2 ** 32;
      if (u > 0.08) pct[b.id] = +(u ** 3 * 0.9).toFixed(4);
    }
    return { day: app.today(), players: 1234, pct, sample: true };
  }
  // "Unlocked by 12% of players", or nothing while there aren't enough players to say.
  function rarityText(b) {
    if (!badgeRarity || badgeRarity.players < RARITY_MIN_PLAYERS) return "";
    const p = badgeRarity.pct?.[b.id] ?? 0;
    if (!p) return b.earned ? "" : "Not unlocked by anyone yet"; // earned since the day's numbers
    const pc = p * 100, shown = pc < 0.1 ? "under 0.1%" : pc < 1 ? `${pc.toFixed(1)}%` : `${Math.round(pc)}%`;
    return `Unlocked by ${shown} of players${badgeRarity.sample ? " (sample)" : ""}`;
  }

  // --- Added to collection: what a daily roll collected for the first time (an uma, an outfit, a
  // song), a card each down the left side that fades after a few seconds; a click opens that part of
  // the Collection. index.html takes collectionNow() before recording the roll and passes it here after. ---
  const collectedBox = Object.assign(document.createElement("div"), { id: "collected" });
  collectedBox.setAttribute("aria-live", "polite");
  toasts.prepend(collectedBox);
  function collectionNow() {
    const h = { umas: new Set(), outfits: new Set(), songs: new Set() };
    for (const e of Object.values(app.account.load().days)) {
      if (typeof e.outfit === "string") { h.outfits.add(e.outfit); h.umas.add(e.outfit.split(" ")[0]); }
      if (typeof e.song === "string") h.songs.add(e.song);
    }
    return h;
  }
  function announceCollected(before) {
    if (!before) return;
    const now = collectionNow(), cards = [];
    for (const id of now.umas) if (!before.umas.has(id)) {
      const o = [...now.outfits].find(x => x.startsWith(id + " "));
      cards.push({ kind: "umas", tag: "Uma", name: app.nameOf(o)[0], img: app.thumb("faces", id) });
    }
    for (const o of now.outfits) if (!before.outfits.has(o))
      cards.push({ kind: "umas", tag: "Outfit", name: app.nameOf(o)[1], img: app.thumb("outfits", o) });
    for (const s of now.songs) if (!before.songs.has(s)) {
      const base = s.replace(/\.[^.]+$/, ""), title = base.includes(" - ") ? base.split(/ - (.*)/)[1] : base;
      cards.push({ kind: "songs", tag: "Song", name: title, img: app.manifest?.art?.includes(base + ".jpg") ? `art/${encodeURIComponent(base)}.jpg` : null });
    }
    // The very first roll: everything's new, so one card for the lot rather than three in a row.
    if (cards.length > 1 && !before.umas.size && !before.songs.size) {
      const tags = cards.map(c => c.tag).join(",");
      cards.splice(0, cards.length, { ...cards[0], head: "Collection started", tag: tags === "Uma,Outfit,Song" ? "Uma, outfit and song" : cards.map(c => c.tag).join(" · ") });
    }
    cards.forEach((c, i) => setTimeout(() => {
      const card = document.createElement("button");
      card.className = "collected-card";
      card.innerHTML = `<span class="pic"></span><span class="txt"><small>Added to collection</small><b></b><i></i></span>`;
      if (c.head) card.querySelector("small").textContent = c.head;
      if (c.img) card.querySelector(".pic").append(lazyImg(c.img));
      else card.querySelector(".pic").textContent = "♪";
      card.querySelector("b").textContent = c.name;
      card.querySelector("i").textContent = c.tag;
      card.title = `Open your ${c.kind === "songs" ? "songs" : "umas"} in the Collection`;
      const leave = () => { card.classList.add("out"); setTimeout(() => card.remove(), 500); };
      card.onclick = () => {
        leave();
        collKind = c.kind;
        panelTab = "collection";
        if (!app.accountPanel.open) app.accountButton.click(); else showTab("collection");
      };
      collectedBox.append(card);
      requestAnimationFrame(() => requestAnimationFrame(() => card.classList.add("in")));
      setTimeout(leave, 5500);
    }, 1200 + i * 350)); // after the reveal, one after another
  }

  // How many daily rolls (and which days, newest first) had each outfit, dance, song and signature.
  function collData() {
    const c = { outfit: new Map(), dance: new Map(), song: new Map(), sig: new Map() };
    const acct = app.account.load();
    for (const day of Object.keys(acct.days).sort().reverse()) {
      const e = acct.days[day];
      for (const k of ["outfit", "dance", "song"]) {
        if (typeof e[k] === "string") (c[k].get(e[k]) ?? c[k].set(e[k], []).get(e[k])).push([day, e]);
      }
      if (signatureOf(e, day)) {
        const ch = charaOf(e.outfit);
        if (ch) (c.sig.get(ch) ?? c.sig.set(ch, []).get(ch)).push([day, e]);
      }
    }
    return c;
  }
  const timesTitle = n => n ? `rolled ${n === 1 ? "once" : `${n} times`}` : "not rolled yet";
  const lazyImg = (src, cls = "") => Object.assign(document.createElement("img"), { src, alt: "", loading: "lazy", decoding: "async", className: cls });
  const countPill = n => Object.assign(document.createElement("span"), { className: "count", textContent: `×${n}`, title: timesTitle(n) });
  const freeHref = params => {
    const u = new URLSearchParams(params);
    return `./?free&${u.toString()}`;
  };
  function makeDrawer({ title, days, freeParams, song }) {
    const box = document.createElement("div");
    box.className = "coll-drawer";
    const head = document.createElement("div");
    head.className = "drawer-head";
    const b = document.createElement("b");
    b.textContent = title;
    const actions = document.createElement("div");
    actions.className = "drawer-actions";
    if (song) {
      const pv = document.createElement("button");
      pv.type = "button";
      pv.className = "btn preview-btn" + (previewSong === song ? " playing" : "");
      pv.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linejoin="round"><path d="M8 5v14l11-7z"/></svg><span>${previewSong === song ? "Stop" : "Preview"}</span>`;
      pv.onclick = e => { e.stopPropagation(); togglePreview(song, pv); };
      actions.append(pv);
    }
    if (freeParams) {
      const a = document.createElement("a");
      a.className = "btn pink";
      a.href = freeHref(freeParams);
      a.textContent = song ? "Play in Free mode" : "Try in Free mode";
      actions.append(a);
    }
    head.append(b, actions);
    box.append(head);
    if (days?.length) {
      const row = document.createElement("div");
      row.className = "drawer-days";
      row.append(Object.assign(document.createElement("small"), { textContent: "Rolled on:" }));
      for (const [day, e] of days.slice(0, 12)) {
        const chip = document.createElement(watchable(e) ? "a" : "span");
        chip.className = "day-chip";
        chip.textContent = app.fmtDay(day, { day: "numeric", month: "short", year: "2-digit" });
        if (watchable(e)) { chip.href = watchLink(e, "", day); chip.title = `Watch ${day}'s roll`; }
        row.append(chip);
      }
      if (days.length > 12) row.append(Object.assign(document.createElement("small"), { textContent: `+${days.length - 12} more` }));
      box.append(row);
    }
    return box;
  }

  function renderCollection() {
    if (!app.manifest) return;
    const c = collData();
    const charas = app.CHARAS.map(([id, name]) => {
      const list = app.outfits[id], got = list.filter(o => c.outfit.has(o)).length;
      return { id, name, list, got, times: list.reduce((n, o) => n + (c.outfit.get(o)?.length ?? 0), 0) };
    });
    const seenFakeouts = app.seenFakeouts?.() ?? {};
    const sigNames = Object.keys(SIGNATURES);
    const sigGot = sigNames.filter(n => c.sig.has(n)).length;
    const fakeoutGot = FAKEOUTS.filter(id => seenFakeouts[id]).length;
    const songs = app.manifest.music, total = {
      umas: [charas.filter(x => x.got).length, charas.length],
      songs: [songs.filter(x => c.song.has(x)).length, songs.length],
      dances: [app.DANCES.filter(x => c.dance.has(x)).length, app.DANCES.length],
      specials: [sigGot + fakeoutGot, sigNames.length + FAKEOUTS.length],
    };
    const outfitsGot = app.MODELS.filter(o => c.outfit.has(o)).length;
    const badges = badgesNow();
    total.badges = [badges.filter(b => b.earned).length, badges.length];
    // The badge closest to being earned (the most of the way there), for the card.
    const next = badges.filter(b => !b.earned && b.need > 1).sort((a, b) => b.have / b.need - a.have / a.need)[0];
    for (const b of collCards) {
      const [got, all] = total[b.dataset.kind] ?? [0, 0], pct = all ? got / all * 100 : 0;
      b.setAttribute("aria-pressed", b.dataset.kind === collKind);
      b.querySelector("b").innerHTML = `${got}<small> / ${all}</small>`;
      b.querySelector("i s").style.setProperty("--p", `${pct}%`);
      b.querySelector(".sub").textContent = b.dataset.kind === "umas" ? `${outfitsGot} of ${app.MODELS.length} outfits`
        : b.dataset.kind === "badges" ? (next ? `Next: ${next.name} ${next.have.toLocaleString()}/${next.need.toLocaleString()}` : `${Math.floor(pct)}% earned`)
        : b.dataset.kind === "specials" ? `${sigGot}/${sigNames.length} sigs · ${fakeoutGot}/${FAKEOUTS.length} reels`
        : `${Math.floor(pct)}% collected`;
    }
    for (const b of collFilter) b.setAttribute("aria-pressed", b.dataset.show === collShow);

    const list = app.$a(".coll-list");
    list.replaceChildren();
    const keep = (got, complete = got) => collShow === "all" || (collShow === "got" ? got : !complete);
    const q = collQuery;
    let shown = 0;
    if (collKind === "umas") {
      // Missing: anyone with an outfit still to get; Collected: anyone rolled at least once.
      for (const x of charas) {
        if (!keep(x.got > 0, x.got === x.list.length)) continue;
        if (q && !plainText(x.name).includes(q) && !x.list.some(o => plainText(app.nameOf(o)[1]).includes(q))) continue;
        shown++;
        const li = document.createElement("div");
        li.className = "coll-chara" + (x.got ? "" : " none");
        li.innerHTML = `<div class="chara-main"><div class="top"><div><b></b><small></small></div></div><div class="outfits"></div></div>`;
        li.querySelector(".top").prepend(lazyImg(app.thumb("faces", x.id), x.got ? "" : "locked"));
        li.querySelector("b").textContent = x.name;
        li.querySelector("small").textContent = `${x.got} of ${app.plural(x.list.length, "outfit")}`;
        if (x.times) li.querySelector(".top").append(countPill(x.times));
        let pickedOutfit = null;
        for (const o of x.list) {
          const days = c.outfit.get(o), n = days?.length ?? 0;
          const btn = document.createElement(n ? "button" : "span");
          btn.className = "outfit-slot" + (n ? " unlocked" : "") + (collPick === `o:${o}` ? " active" : "");
          if (n) {
            btn.type = "button";
            btn.setAttribute("aria-expanded", collPick === `o:${o}`);
            btn.onclick = () => { collPick = collPick === `o:${o}` ? null : `o:${o}`; renderCollection(); };
          }
          const img = lazyImg(app.thumb("outfits", o), n ? "" : "locked");
          btn.title = `${app.nameOf(o)[1]} · ${timesTitle(n)}${n ? " (click for details)" : ""}`;
          btn.append(img);
          li.querySelector(".outfits").append(btn);
          if (n && collPick === `o:${o}`) pickedOutfit = o;
        }
        if (pickedOutfit) {
          li.append(makeDrawer({
            title: `${x.name} · ${app.nameOf(pickedOutfit)[1]}`,
            days: c.outfit.get(pickedOutfit),
            freeParams: { outfit: pickedOutfit },
          }));
        }
        list.append(li);
      }
    } else if (collKind === "songs") {
      // Rolled ones first, by title; the rest stay hidden as ??? (never leaked by search).
      const parts = s => { const [artist, title] = s.replace(/\.[^.]+$/, "").split(/ - (.*)/); return title ? [artist, title] : ["", artist]; };
      const sorted = [...songs].sort((a, b) => !!c.song.get(b) - !!c.song.get(a) || parts(a)[1].localeCompare(parts(b)[1]));
      for (const song of sorted) {
        const days = c.song.get(song), n = days?.length ?? 0;
        if (!keep(n > 0)) continue;
        if (q && (!n || !plainText(song.replace(/\.[^.]+$/, "")).includes(q))) continue;
        shown++;
        const wrap = document.createElement("div");
        wrap.className = "coll-song-wrap";
        const row = document.createElement(n ? "button" : "div");
        row.className = "coll-song" + (n ? " unlocked" : " locked") + (collPick === `s:${song}` ? " active" : "");
        row.innerHTML = `<div class="cover"></div><div><b></b><span></span></div>`;
        if (n) {
          row.type = "button";
          row.setAttribute("aria-expanded", collPick === `s:${song}`);
          const [artist, title] = parts(song);
          if (app.manifest.art?.includes(song.replace(/\.[^.]+$/, "") + ".jpg")) row.querySelector(".cover").append(lazyImg(`art/${encodeURIComponent(song.replace(/\.[^.]+$/, ""))}.jpg`));
          else row.querySelector(".cover").textContent = "♪";
          row.querySelector("b").textContent = title;
          row.querySelector("span").textContent = artist;
          row.append(countPill(n));
          row.onclick = () => {
            if (collPick === `s:${song}`) { stopPreview(); collPick = null; }
            else collPick = `s:${song}`;
            renderCollection();
          };
          wrap.append(row);
          if (collPick === `s:${song}`) {
            wrap.append(makeDrawer({ title: `${title}${artist ? ` · ${artist}` : ""}`, days, freeParams: { song }, song }));
          }
        } else {
          row.querySelector(".cover").textContent = "?";
          row.querySelector("b").textContent = "???";
          row.querySelector("span").textContent = "Roll it to unlock";
          wrap.append(row);
        }
        list.append(wrap);
      }
    } else if (collKind === "badges") {
      // Earned ones first (newest first), then the rest, closest first.
      const grid = document.createElement("div");
      grid.className = "coll-badges";
      loadRarity();
      const sorted = [...badges].sort((a, b) => !!b.earned - !!a.earned || (a.earned ? b.earned.localeCompare(a.earned) : b.have / b.need - a.have / a.need));
      for (const x of sorted) {
        if (!keep(!!x.earned)) continue;
        if (q && !plainText(`${x.name} ${x.what}`).includes(q)) continue;
        shown++;
        const tile = document.createElement("div");
        tile.className = "coll-badge" + (x.earned ? "" : " locked");
        tile.style.setProperty("--c", BADGE_COLORS[x.group]);
        tile.innerHTML = `${BADGE_ICON}<div><b></b><span></span><small></small></div>`;
        tile.querySelector("b").textContent = x.name;
        tile.querySelector("span").textContent = x.what;
        tile.querySelector("small").textContent = x.earned ? `Earned ${app.fmtDay(x.earned, { day: "numeric", month: "short", year: "numeric" })}`
          : x.need > 1 ? `${x.have.toLocaleString()} / ${x.need.toLocaleString()}` : "Not yet";
        if (!x.earned && x.need > 1) {
          const bar = tile.querySelector("div").appendChild(document.createElement("i")).appendChild(document.createElement("s"));
          bar.style.setProperty("--p", `${x.have / x.need * 100}%`);
        }
        const rare = rarityText(x);
        if (rare) tile.querySelector("div").append(Object.assign(document.createElement("em"), { className: "rarity", textContent: rare }));
        grid.append(tile);
      }
      list.append(grid);
    } else if (collKind === "specials") {
      // Signature rolls (from history) + Reel fakeouts (from local log).
      const charaByName = new Map(app.CHARAS.map(([id, name]) => [name, id]));
      const sigBox = document.createElement("div");
      sigBox.className = "coll-special-sec";
      const sigGrid = document.createElement("div");
      sigGrid.className = "coll-specials";
      let sigShown = 0;
      for (const name of sigNames) {
        const days = c.sig.get(name), n = days?.length ?? 0;
        if (!keep(n > 0)) continue;
        if (q && !plainText(name).includes(q)) continue;
        sigShown++; shown++;
        const tile = document.createElement(n && watchable(days[0][1]) ? "a" : "div");
        tile.className = "coll-spec" + (n ? " unlocked" : " locked");
        if (n && watchable(days[0][1])) { tile.href = watchLink(days[0][1], "", days[0][0]); tile.title = `Watch ${days[0][0]}'s signature roll`; }
        const cid = charaByName.get(name);
        if (cid) tile.append(lazyImg(app.thumb("faces", cid), n ? "" : "locked"));
        const info = document.createElement("div");
        info.innerHTML = "<b></b><small></small>";
        info.querySelector("b").textContent = name;
        info.querySelector("small").textContent = n ? `${app.plural(n, "time")} · ${app.fmtDay(days[0][0], { day: "numeric", month: "short", year: "2-digit" })}` : "1 in 5 when rolled";
        tile.append(info);
        sigGrid.append(tile);
      }
      if (sigShown) {
        sigBox.append(Object.assign(document.createElement("h4"), { textContent: `Signature rolls (${sigGot} / ${sigNames.length})` }), sigGrid);
        list.append(sigBox);
      }
      const fkBox = document.createElement("div");
      fkBox.className = "coll-special-sec";
      const fkGrid = document.createElement("div");
      fkGrid.className = "coll-fakeouts";
      let fkShown = 0;
      const sortedFk = [...FAKEOUTS].sort((a, b) => !!seenFakeouts[b] - !!seenFakeouts[a] || (FAKEOUT_NAMES[a] ?? a).localeCompare(FAKEOUT_NAMES[b] ?? b));
      for (const id of sortedFk) {
        const rec = seenFakeouts[id], label = FAKEOUT_NAMES[id] ?? id;
        if (!keep(!!rec)) continue;
        if (q && (!rec || !plainText(`${label} ${id}`).includes(q))) continue;
        fkShown++; shown++;
        const tile = document.createElement("div");
        tile.className = "coll-fk" + (rec ? " unlocked" : " locked");
        tile.innerHTML = "<b></b><small></small>";
        tile.querySelector("b").textContent = rec ? label : "???";
        tile.querySelector("small").textContent = rec
          ? `${app.plural(rec.count ?? 1, "time")}${rec.first ? ` · ${app.fmtDay(rec.first, { day: "numeric", month: "short" })}` : ""}`
          : "Roll daily to discover";
        fkGrid.append(tile);
      }
      if (fkShown) {
        fkBox.append(Object.assign(document.createElement("h4"), { textContent: `Reel fakeouts (${fakeoutGot} / ${FAKEOUTS.length})` }), fkGrid);
        list.append(fkBox);
      }
    } else {
      if (collPick?.startsWith("d:")) {
        const d = collPick.slice(2), days = c.dance.get(d);
        if (days?.length) list.append(makeDrawer({ title: app.danceName(d), days, freeParams: { dance: d } }));
      }
      const grid = document.createElement("div");
      grid.className = "coll-dances";
      for (const d of app.DANCES) {
        const days = c.dance.get(d), n = days?.length ?? 0;
        if (!keep(n > 0)) continue;
        if (q && !plainText(app.danceName(d)).includes(q)) continue;
        shown++;
        const card = document.createElement(n ? "button" : "div");
        card.className = "coll-dance" + (n ? " unlocked" : " none") + (collPick === `d:${d}` ? " active" : "");
        card.title = `${app.danceName(d)} · ${timesTitle(n)}${n ? " (click for details)" : ""}`;
        if (n) {
          card.type = "button";
          card.setAttribute("aria-expanded", collPick === `d:${d}`);
          card.onclick = () => { collPick = collPick === `d:${d}` ? null : `d:${d}`; renderCollection(); };
        }
        card.append(lazyImg(app.thumb("dances", d), n ? "" : "locked"), Object.assign(document.createElement("b"), { textContent: app.danceName(d) }));
        if (n) card.append(countPill(n));
        grid.append(card);
      }
      list.append(grid);
    }
    if (!shown) {
      const what = { umas: "umas", songs: "songs", dances: "dances", badges: "badges", specials: "specials" }[collKind];
      const box = Object.assign(document.createElement("div"), { className: "empty" });
      const p = document.createElement("p");
      if (q) {
        p.textContent = `No ${what} matching "${collSearch.value.trim()}". `;
        const clear = Object.assign(document.createElement("button"), { type: "button", className: "link", textContent: "Clear search" });
        clear.onclick = () => { collSearch.value = ""; collQuery = ""; renderCollection(); collSearch.focus(); };
        p.append(clear);
      } else {
        p.textContent = collShow === "missing" ? `You've collected every one of the ${what}. Amazing!`
          : app.DAILY ? `No ${what} yet. Roll today's uma to start your collection.` : `No ${what} yet. Daily rolls fill your collection; free mode doesn't count.`;
      }
      box.append(p);
      list.replaceChildren(box);
    }
  }

  // A roll's outfit thumbnail and its words, as the history, the board and the friends list show them.
  function fillFace(face, outfit, portrait = false) {
    const id = portrait ? /^\d+(?= )/.exec(outfit)?.[0] : outfit;
    if (id && app.known(id)) {
      const img = lazyImg(app.thumb(portrait ? "faces" : "outfits", id));
      img.onerror = () => { img.remove(); face.classList.add("none"); face.textContent = "?"; };
      face.append(img);
    } else { face.classList.add("none"); face.textContent = "?"; }
  }
  function rollWords(e) {
    const [chara, outfit] = app.known(e.outfit) && /^\d+ .+? - ./.test(e.outfit) ? app.nameOf(e.outfit) : ["Unknown uma", ""];
    const song = app.known(e.song) ? e.song.replace(/\.[^.]+$/, "").replace(/^.*? - /, "") : "Unknown song";
    const dance = app.known(e.dance) && app.DANCES.includes(e.dance) ? app.danceName(e.dance) : app.known(e.dance) ? (app.DANCE_NAMES[e.dance] ?? "A retired dance") : "Unknown dance";
    return { chara, outfit, song, dance };
  }
  const watchable = e => app.known(e.outfit) && app.known(e.dance) && app.known(e.song);
  // A link to watch someone's roll, under a banner with their name (if they've saved one).
  const watchLink = (e, name, day = e.day ?? app.today()) => {
    const params = new URLSearchParams({ s: app.encodeShare(e), day });
    if (name) params.set("by", name);
    return "./?" + params;
  };

  function moreRows(table) {
    const list = app.$a(".history ol"), chunk = app.panelRows.slice(app.panelShown, app.panelShown += 60);
    for (const [day, e] of chunk) {
      const cur = app.account.current(e, table), { chara, outfit, song, dance } = rollWords(e);
      const li = document.createElement("li");
      const link = watchable(e);
      const row = document.createElement(link ? "a" : "div");
      row.className = "row";
      if (link) {
        row.href = watchLink(e, "", day);
        row.title = "Watch this roll again";
      }
      row.innerHTML = `<div class="date"><b></b><span></span></div><div class="face"></div><div class="what"><b></b><span></span><i></i></div><div class="pts"><b></b></div>`;
      fillFace(row.querySelector(".face"), e.outfit);
      row.querySelector(".date b").textContent = app.fmtDay(day, { day: "numeric" });
      row.querySelector(".date span").textContent = app.fmtDay(day, { month: "short" }) + (day.slice(0, 4) !== app.today().slice(0, 4) ? ` ${day.slice(2, 4)}` : "");
      row.querySelector(".date").title = app.fmtDay(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      row.querySelector(".what b").textContent = chara;
      row.querySelector(".what span").textContent = outfit;
      row.querySelector(".what i").textContent = `♪ ${song} · ${dance}`;
      row.querySelector(".pts b").textContent = cur.points;
      paintScore(row.querySelector(".pts b"), rarity(cur.points, table));
      const pts = row.querySelector(".pts");
      if (cur.label) pts.append(Object.assign(document.createElement("small"), { textContent: cur.label }));
      if (cur.changed) pts.append(Object.assign(document.createElement("small"), { className: "was", textContent: `was ${e.scored.points}` }));
      li.append(row);
      list.append(li);
    }
    if (app.panelShown >= app.panelRows.length) return;
    const sentinel = list.appendChild(document.createElement("li"));
    app.panelMore = new IntersectionObserver(([en]) => {
      if (!en.isIntersecting) return;
      app.panelMore.disconnect();
      sentinel.remove();
      moreRows(table);
    }, { root: app.accountPanel.querySelector(".body"), rootMargin: "200px" });
    app.panelMore.observe(sentinel);
  }

  // --- Tabs ---
  const tabs = [...app.accountPanel.querySelectorAll('[role="tab"]')];
  let panelTab = "you";
  function showTab(name, focus) {
    if (name !== "collection") stopPreview();
    panelTab = name;
    app.accountPanel.classList.toggle("show-top100", name === "top100");
    for (const t of tabs) {
      const on = t.id === `tab-${name}`;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      if (on && focus) t.focus();
    }
    app.accountPanel.querySelector(".body").scrollTop = 0;
    if (name === "friends") loadSocial();
    if (name === "top100") loadTop100();
    if (name === "collection") renderCollection();
  }
  for (const t of tabs) {
    t.onclick = () => showTab(t.id.slice(4));
    t.onkeydown = e => { // arrow keys between tabs, as tab lists do
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      showTab(tabs[(tabs.indexOf(t) + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length].id.slice(4), true);
    };
  }

  let top100Order = app.stored("uma-top100-order") === "bottom" ? "bottom" : "top";
  let top100Run = 0;
  const top100Toggle = app.$a(".top100-order");
  function syncTop100Toggle() {
    if (!top100Toggle) return;
    for (const b of top100Toggle.querySelectorAll("button[data-order]"))
      b.setAttribute("aria-pressed", String(b.dataset.order === top100Order));
  }
  syncTop100Toggle();
  if (top100Toggle) top100Toggle.onclick = e => {
    const b = e.target.closest("button[data-order]");
    if (!b || b.dataset.order === top100Order) return;
    top100Order = b.dataset.order;
    app.store("uma-top100-order", top100Order);
    syncTop100Toggle();
    loadTop100();
  };
  async function loadTop100() {
    const run = ++top100Run, low = top100Order === "bottom";
    syncTop100Toggle();
    const status = app.$a(".top100-status"), podium = app.$a(".top100-podium"), list = app.$a(".top100-list");
    const countNote = app.$a(".top100-count");
    podium.classList.toggle("bottom", low);
    countNote.hidden = app.$a(".board-worst").hidden = app.$a(".board-history").hidden = true;
    status.hidden = false;
    status.textContent = low ? "Loading today's Bottom 100…" : "Loading today's Top 100…";
    podium.replaceChildren();
    list.replaceChildren();
    list.hidden = true;
    const highlights = app.sync.top().catch(() => null);
    try {
      const { day, count, top } = await (low ? app.sync.bottom100() : app.sync.top100());
      if (run !== top100Run) return;
      if (!Array.isArray(top)) throw new Error("Invalid leaderboard");
      const mine = app.todaysRoll();
      const sameAsMine = roll => mine?.day === day && ["outfit", "dance", "song", "lamp", "note"].every(k => mine[k] === roll[k]);
      const by = (roll, name) => sameAsMine(roll) ? "You!" : name || "Anonymous";
      if (top.length) {
        const winners = top.slice(0, 3).map(({ roll, points, label, name }) => ({
          roll: { ...roll, day, points, label }, name, by: by(roll, name), translateBy: sameAsMine(roll) || !name,
        }));
        podium.append(podiumGrid(winners, null, true));
        const rows = top.slice(3, 100).map(({ roll, points, name }, i) => {
          const li = document.createElement("li");
          const row = document.createElement(watchable(roll) ? "a" : "div");
          row.className = "row" + (sameAsMine(roll) ? " mine" : "");
          if (sameAsMine(roll)) li.className = "mine";
          if (row.tagName === "A") row.href = watchLink(roll, name, day);
          row.innerHTML = `<span class="date"></span><div class="face"></div><div class="what"><b></b><span></span><i></i><span class="by"></span></div><div class="pts"><b></b></div>`;
          const { chara, outfit, dance, song } = rollWords(roll);
          row.querySelector(".date").textContent = `#${i + 4}`;
          fillFace(row.querySelector(".face"), roll.outfit, true);
          row.querySelector(".what b").textContent = chara;
          row.querySelector(".what span").textContent = outfit;
          row.querySelector(".what i").textContent = [dance, song].join(" · ");
          const author = row.querySelector(".by");
          author.textContent = by(roll, name);
          author.translate = sameAsMine(roll) || !name;
          const pts = row.querySelector(".pts b");
          pts.textContent = points;
          paintScore(pts, rarity(points));
          li.append(row);
          return li;
        });
        list.append(...rows);
        list.hidden = !rows.length;
        status.hidden = true;
        countNote.textContent = `Today: ${app.plural(count, "roll")}. Resets at 00:00 UTC.`;
        countNote.hidden = false;
      } else {
        status.textContent = "No one's rolled yet today. Roll yours: it could be #1.";
      }
      loadVote().catch(() => {});
      // The lowest roll and recent days are extras: if they fail, the board above still stands.
      const summary = await highlights;
      if (run !== top100Run) return;
      if (summary?.day === day) await app.accountTable([summary.worst, ...(summary.history ?? []).flatMap(d => [d.top, d.worst])].map(r => r?.song))
        .then(table => { if (run === top100Run) renderBoardHighlights(summary, table, sameAsMine, !low); }).catch(() => {});
    } catch {
      if (run !== top100Run) return;
      status.textContent = low ? "Couldn't load today's Bottom 100. Try again in a moment." : "Couldn't load today's Top 100. Try again in a moment.";
    }
  }

  // --- Best roll vote (sync.php vote_out): yesterday's top rolls with a vote button each, and the
  // recent winners. Hidden where there's no sync.php (the test site) or no ballot today. ---
  async function loadVote(data) {
    const sec = app.$a(".board-vote"), list = sec.querySelector(".vote-list"), left = sec.querySelector(".vote-left");
    const fame = sec.querySelector(".vote-fame");
    data ??= await app.sync.voteBoard().catch(() => null);
    if (!data?.candidates?.length) { sec.hidden = true; return; }
    const table = await app.accountTable().catch(() => null);
    list.replaceChildren(...data.candidates.map((c, i) => {
      const li = document.createElement("li"), roll = { ...c.roll, day: data.from };
      const row = document.createElement(watchable(roll) ? "a" : "div");
      row.className = "row";
      if (row.tagName === "A") row.href = watchLink(roll, c.name, data.from);
      row.innerHTML = `<div class="face"></div><div class="what"><b></b><span></span><i></i></div><div class="pts"><b></b></div>`;
      const w = rollWords(roll);
      fillFace(row.querySelector(".face"), roll.outfit, true);
      row.querySelector(".what b").textContent = c.name || "Anonymous";
      row.querySelector(".what b").translate = !c.name;
      row.querySelector(".what span").textContent = w.outfit ? `${w.chara} · ${w.outfit}` : w.chara;
      row.querySelector(".what i").textContent = `♪ ${w.song} · ${w.dance}`;
      const pts = row.querySelector(".pts b");
      pts.textContent = c.points;
      if (table) paintScore(pts, rarity(c.points, table));
      const mine = data.mine.includes(i);
      const btn = Object.assign(document.createElement("button"), { type: "button", className: "vote-btn" + (mine ? " on" : "") });
      btn.innerHTML = `<span aria-hidden="true">♥</span> <b></b>`;
      btn.querySelector("b").textContent = c.votes;
      btn.disabled = mine || data.left <= 0;
      btn.title = mine ? "You voted for this roll" : data.left > 0 ? "Vote for this roll" : "No votes left today";
      btn.setAttribute("aria-label", btn.title);
      btn.onclick = async () => {
        btn.disabled = true;
        try { await loadVote(await app.sync.vote(i)); }
        catch (err) { left.textContent = err.message; btn.disabled = false; }
      };
      li.append(row, btn);
      return li;
    }));
    left.textContent = data.left > 0 ? `${app.plural(data.left, "vote")} left today. Voting closes at 00:00 UTC.` : "You've used today's votes. Voting closes at 00:00 UTC.";
    const ul = fame.querySelector("ul");
    ul.replaceChildren(...data.fame.map(f => {
      const li = document.createElement("li"), roll = { ...f.roll, day: f.day };
      const a = document.createElement(watchable(roll) ? "a" : "span");
      if (a.tagName === "A") a.href = watchLink(roll, f.name, f.day);
      const w = rollWords(roll);
      a.textContent = `${app.fmtDay(f.day, { day: "numeric", month: "short" })} · ${f.name || "Anonymous"} · ${w.chara} · ${f.points} (♥ ${f.votes})`;
      li.append(a);
      return li;
    }));
    fame.hidden = !data.fame.length;
    sec.hidden = false;
  }

  // --- The daily board: today's rarest roll (the highest score) from everyone, and who rolled it.
  // A browser that isn't signed in sends its roll once it's scored (and again if its name changes);
  // a signed-in one's goes on the board as it syncs. ---
  async function boardSubmit() {
    const roll = app.DAILY && app.todaysRoll(), a = app.account.load();
    if (!roll?.score || a.sync || !app.account.available) return;
    const sent = `${roll.day} ${roll.rerolls ?? 0} ${a.name ?? ""}`;
    if (app.stored("uma-board-sent") === sent) return;
    await app.sync.check();
    if (app.sync.state.available !== true || app.account.load().sync) return;
    try {
      await app.sync.submit({ day: roll.day, outfit: roll.outfit, dance: roll.dance, song: roll.song, lamp: roll.lamp, note: roll.note, rerolls: roll.rerolls ?? 0 }, a);
      app.store("uma-board-sent", sent);
    } catch (err) {
      // It won't take it (400, 429, or 409: a roll this browser made for itself, offline), so don't keep trying.
      if ([400, 409, 429].includes(err.status)) app.store("uma-board-sent", sent);
    }
  }

  // --- Friends: signed-in players add each other by code (or invite link) and see each other's name,
  // today's roll, streaks, and weekly/monthly/all-time leaderboards. `social` holds the last fetched, for up to 30 s. ---
  let social = { at: 0, friends: undefined, signedIn: null, error: "" }, socialRun = 0, socialLoading = false;
  let friendPeriod = "today"; // today | week | month | all
  const friendsSec = app.$a(".friends"), friendList = app.$a(".friend-list"), codeInput = app.$a("#friend-code");
  const friendTabs = app.$a(".friend-period");
  if (friendTabs) friendTabs.onclick = e => {
    const b = e.target.closest("button[data-period]");
    if (!b || b.dataset.period === friendPeriod) return;
    friendPeriod = b.dataset.period;
    renderSocial();
  };
  const FLAME = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c1 4 5 6 5 11a5 5 0 0 1-10 0c0-2.5 1.2-4 2.4-5.4.3 1.6 1 2.6 2.1 3.2C11 8.6 10.6 5.6 12 2Z"/></svg>`;
  const fmtCode = c => c ? `${c.slice(0, 4)}-${c.slice(4)}` : "";
  const addMsg = (text, cls = "") => { const m = app.$a(".add-msg"); m.className = `msg add-msg ${cls}`; m.textContent = text; };

  async function loadSocial(force) {
    const signedIn = !!app.account.load().sync;
    if (!force && social.signedIn === signedIn && Date.now() - social.at < 30e3) return renderSocial();
    if (socialLoading) return;
    socialLoading = true;
    if (social.signedIn !== signedIn) social.friends = undefined; // signed in or out since
    renderSocial();
    try {
      await app.sync.check();
      if (app.sync.state.available !== true) return;
      let error = "";
      const friends = signedIn ? await friendsList().catch(err => { error = err.message; return null; }) : undefined;
      // A failed friends load keeps the list it had (null if there wasn't one), with the error under it.
      social = { at: Date.now(), friends: friends ?? (signedIn ? social.friends ?? null : undefined), signedIn, error };
    } finally {
      socialLoading = false;
      renderSocial();
    }
  }
  // The friends list, once this browser's history has synced at least once (the server needs it first).
  async function friendsList() {
    await app.sync.loaded;
    try { return await app.sync.friends.list(); }
    catch (err) {
      if (err.status !== 409) throw err;
      await app.sync.sync();
      return app.sync.friends.list();
    }
  }

  async function renderSocial() {
    const friendsNow = social.friends, run = ++socialRun;
    const table = await app.accountTable(friendsNow ? [friendsNow.me, ...friendsNow.friends].map(x => x?.today?.song) : []);
    if (run !== socialRun) return;
    const live = app.sync.state.available === true, me = app.account.load().sync;

    // Friends: signed out, signed in (loading or loaded), or not on this copy.
    app.$a(".friends-out").hidden = !live || !!me;
    app.$a(".friends-out p").textContent = app.stored(app.FRIEND_PENDING)
      ? "Someone sent you their friend code. Sign in with Discord to add them, and see each other's rolls and streaks."
      : "Sign in with Discord to add friends, and see each other's rolls and streaks.";
    app.$a(".friends-out .discord").href = app.sync.loginUrl();
    const data = me && social.signedIn ? social.friends : undefined;
    // The tab counts friends who've rolled today.
    const rolled = data?.friends.filter(f => f.today).length;
    // Keep the tab icon and translated label intact when the social data refreshes.
    tabs[1].querySelector(".count")?.remove();
    if (rolled) {
      const count = document.createElement("span");
      count.className = "count";
      count.title = `${app.plural(rolled, "friend")} rolled today`;
      count.textContent = rolled;
      tabs[1].append(count);
    }
    app.$a(".friend-add").hidden = !me || !data;
    app.$a('[data-act="edit-friends"]').hidden = !data?.friends.length;
    if (!data?.friends.length) setFriendsEditing(false);
    app.$a(".friends-msg").textContent = me ? social.error : "";
    friendList.replaceChildren();
    const note = text => {
      const li = Object.assign(document.createElement("li"), { className: "empty", innerHTML: "<p></p>" });
      li.firstChild.textContent = text;
      friendList.append(li);
    };
    if (app.sync.state.available === false) note("Friends are on umadle.me.");
    else if (me && !data) note(socialLoading || data === undefined ? "Loading your friends…" : "Couldn't load your friends.");
    renderFriendsBest(me ? data : null, table);
    if (friendTabs) {
      friendTabs.hidden = !(me && data);
      for (const b of friendTabs.querySelectorAll("button")) b.setAttribute("aria-pressed", b.dataset.period === friendPeriod);
    }
    if (!me || !data) return;

    const pts = f => f.today ? app.account.current({ ...f.today, scored: { points: f.today.points, version: null } }, table) : null;
    const everyone = [{ ...data.me, isMe: true }, ...data.friends].map(f => ({ ...f, score: pts(f) }));
    if (friendPeriod === "today") {
      everyone.sort((a, b) => !!b.today - !!a.today || (b.score?.points ?? 0) - (a.score?.points ?? 0) || b.streak - a.streak || !!b.isMe - !!a.isMe);
      for (const f of everyone) friendList.append(friendRow(f, table));
    } else if (friendPeriod === "week" || friendPeriod === "month") {
      const k = friendPeriod;
      everyone.sort((a, b) => ((b[k]?.total ?? 0) - (a[k]?.total ?? 0)) || ((b[k]?.avg ?? 0) - (a[k]?.avg ?? 0)) || b.streak - a.streak || !!b.isMe - !!a.isMe);
      everyone.forEach((f, idx) => friendList.append(friendRankRow(f, idx + 1, k, table)));
    } else {
      everyone.sort((a, b) => ((b.avg ?? 0) - (a.avg ?? 0)) || ((b.total ?? 0) - (a.total ?? 0)) || b.best - a.best || !!b.isMe - !!a.isMe);
      everyone.forEach((f, idx) => friendList.append(friendRankRow(f, idx + 1, "all", table)));
    }
    if (!data.friends.length) note("No friends yet. Send them your invite link, or add their code below.");
    app.$a(".my-code b").textContent = fmtCode(data.code);
    const pending = app.stored(app.FRIEND_PENDING);
    if (pending && !codeInput.value) {
      codeInput.value = pending;
      addMsg("Someone sent you their friend code. Press Add to become friends.");
    }
  }

  // Renders a neat 1st / 2nd / 3rd podium (visual order: 2nd | 1st | 3rd when 3 entries exist).
  function podiumGrid(entries, table, leaderboard = false) {
    const grid = document.createElement("div");
    grid.className = `podium count-${entries.length}`;
    const order = entries.length === 3 ? [1, 0, 2] : entries.map((_, i) => i);
    const ordinal = leaderboard ? ["#1", "#2", "#3"] : ["1st", "2nd", "3rd"];
    for (const idx of order) {
      const item = entries[idx], e = item.roll, place = idx + 1;
      const { chara, outfit, song } = rollWords(e);
      const score = table && app.scoreRoll(table, e), pts = score?.total ?? e.points, label = score?.label ?? e.label;
      const slot = document.createElement(watchable(e) ? "a" : "div");
      slot.className = `podium-slot p${place}`;
      if (watchable(e)) {
        slot.href = watchLink(e, item.name);
        slot.title = leaderboard ? "Watch this roll" : `Watch ${ordinal[idx]} place: ${chara}${outfit ? ` (${outfit})` : ""} — ${song}`;
      }
      slot.innerHTML = `<div class="podium-card"><span class="medal">${ordinal[idx]}</span><div class="face"></div><b class="pts"></b>${label ? `<small class="tag"></small>` : ""}<strong class="uma"></strong><span class="by"></span></div><div class="pedestal"><span>${place}</span></div>`;
      fillFace(slot.querySelector(".face"), e.outfit, leaderboard);
      const ptsEl = slot.querySelector(".pts");
      ptsEl.textContent = pts;
      paintScore(ptsEl, rarity(pts, table));
      if (label) slot.querySelector(".tag").textContent = label;
      slot.querySelector(".uma").textContent = chara;
      slot.querySelector(".by").textContent = item.by;
      if (leaderboard) {
        const clothing = Object.assign(document.createElement("span"), { className: "top100-outfit", textContent: outfit, title: outfit });
        const by = slot.querySelector(".by");
        by.translate = item.translateBy;
        by.before(clothing);
      }
      grid.append(slot);
    }
    return grid;
  }

  // The lowest roll today and the recent daily winners belong beside the Top 100.
  function renderBoardHighlights(b, table, sameAsMine, showWorst = true) {
    const worstSec = app.$a(".board-worst"), worstCard = worstSec.querySelector(".board-card");
    const histSec = app.$a(".board-history"), histList = histSec.querySelector(".board-archive");
    if (showWorst && b.worst) {
      worstSec.hidden = false;
      worstCard.replaceChildren(
        boardRow({ ...b.worst, day: b.day }, table, sameAsMine(b.worst) ? "Rolled by you (oof)" : b.worst.name ? `Rolled by ${b.worst.name}` : "Rolled by someone with no name set", b.worst.name, true),
        Object.assign(document.createElement("p"), { className: "board-foot", textContent: `The lowest score of ${app.plural(b.count, "roll")} today. Condolences.` }),
      );
    }
    if (b.history?.length) {
      histSec.hidden = false;
      histList.replaceChildren(...b.history.map(dayEntry => {
        const li = document.createElement("li");
        li.className = "archive-day";
        const head = document.createElement("div");
        head.className = "archive-head";
        head.innerHTML = `<b></b><small></small>`;
        head.querySelector("b").textContent = app.fmtDay(dayEntry.day, { weekday: "short", day: "numeric", month: "short" });
        head.querySelector("small").textContent = app.plural(dayEntry.count, "roll");
        li.append(head);
        const rows = document.createElement("div");
        rows.className = "archive-picks";
        const mini = (roll, tag, cursed = false) => {
          const w = rollWords(roll), sc = table && app.scoreRoll(table, roll), pts = sc?.total ?? roll.points;
          const a = document.createElement(watchable(roll) ? "a" : "div");
          a.className = "archive-pick" + (cursed ? " cursed" : "");
          if (watchable(roll)) { a.href = watchLink(roll, roll.name, dayEntry.day); a.title = `Watch ${dayEntry.day}'s ${tag.toLowerCase()} roll`; }
          a.innerHTML = `<span class="tag"></span><div class="face"></div><div class="info"><b></b><small></small></div><strong class="pts"></strong>`;
          a.querySelector(".tag").textContent = tag;
          fillFace(a.querySelector(".face"), roll.outfit);
          a.querySelector(".info b").textContent = w.chara;
          a.querySelector(".info small").textContent = roll.name || "Anonymous";
          const pEl = a.querySelector(".pts");
          pEl.textContent = pts;
          paintScore(pEl, rarity(pts, table));
          return a;
        };
        if (dayEntry.top) rows.append(mini(dayEntry.top, "Rarest"));
        if (dayEntry.worst) rows.append(mini(dayEntry.worst, "Most cursed", true));
        li.append(rows);
        return li;
      }));
    }
  }
  // The friends' cards: today's rarest podium and most cursed roll among you and your friends.
  function renderFriendsBest(data, table) {
    const sec = app.$a(".friends-best"), card = sec.querySelector(".board-card");
    const wSec = app.$a(".friends-worst"), wCard = wSec?.querySelector(".board-card");
    sec.hidden = !data?.friends.length;
    if (wSec) wSec.hidden = true;
    if (sec.hidden) return;
    card.replaceChildren();
    const rolled = [{ ...data.me, isMe: true }, ...data.friends].filter(f => f.today)
      .map(f => ({ f, points: app.account.current({ ...f.today, scored: { points: f.today.points, version: null } }, table).points }))
      .sort((a, b) => b.points - a.points || !!b.f.isMe - !!a.f.isMe);
    if (!rolled.length) return card.append(Object.assign(document.createElement("p"), { className: "empty", textContent: "None of you have rolled yet today." }));
    const best = rolled[0];
    if (rolled.length >= 2) {
      card.append(podiumGrid(rolled.slice(0, 3).map(({ f }) => ({
        roll: f.today,
        name: f.isMe ? app.account.load().name : f.name,
        by: f.isMe ? "You!" : (f.name || "No name"),
      })), table));
    } else {
      const { f } = best;
      card.append(boardRow(f.today, table, f.isMe ? "Rolled by you!" : `Rolled by ${f.name || "a friend with no name set"}`, f.isMe ? app.account.load().name : f.name));
    }
    card.append(Object.assign(document.createElement("p"), { className: "board-foot",
      textContent: `Top ${Math.min(3, rolled.length) > 1 ? Math.min(3, rolled.length) : "score"} of ${app.plural(rolled.length, "roll")} from you and your friends today.` }));
    if (wSec && wCard && rolled.length >= 2) {
      const worst = rolled[rolled.length - 1];
      if (worst.f !== best.f) {
        wSec.hidden = false;
        const wf = worst.f;
        wCard.replaceChildren(
          boardRow(wf.today, table, wf.isMe ? "Rolled by you (oof)" : `Rolled by ${wf.name || "a friend with no name set"}`, wf.isMe ? app.account.load().name : wf.name, true),
          Object.assign(document.createElement("p"), { className: "board-foot", textContent: `The lowest score among you and your friends today.` }),
        );
      }
    }
  }
  // One rarest/cursed-roll row: her outfit, the roll, who rolled it, the score; a link to watch it.
  function boardRow(e, table, by, name, cursed = false) {
    const { chara, outfit, song, dance } = rollWords(e);
    const row = document.createElement(watchable(e) ? "a" : "div");
    row.className = "row" + (cursed ? " cursed" : "");
    if (watchable(e)) { row.href = watchLink(e, name); row.title = "Watch this roll"; }
    row.innerHTML = `<div class="face"></div><div class="what"><b></b><span></span><i></i><span class="by"></span></div><div class="pts"><b></b><small></small></div>`;
    fillFace(row.querySelector(".face"), e.outfit);
    row.querySelector(".what b").textContent = chara;
    row.querySelector(".what span").textContent = outfit;
    row.querySelector(".what i").textContent = `♪ ${song} · ${dance}`;
    row.querySelector(".by").textContent = by;
    const score = table && app.scoreRoll(table, e);
    row.querySelector(".pts b").textContent = score?.total ?? e.points;
    paintScore(row.querySelector(".pts b"), rarity(score?.total ?? e.points, table));
    const label = score?.label ?? e.label;
    if (label) row.querySelector(".pts small").textContent = label; else row.querySelector(".pts small").remove();
    return row;
  }

  function friendRankRow(f, place, period, table) {
    const li = document.createElement("li"), name = f.isMe ? (app.account.load().name ? `You (${app.account.load().name})` : "You") : (f.name || "No name set");
    if (f.isMe) li.className = "me";
    const row = document.createElement("div");
    row.className = "row rank-row";
    row.innerHTML = `<div class="date rank-num"><b></b><span></span></div><div class="what"><b></b><span></span><i></i></div><div class="pts"><b></b><small></small></div>`;
    row.querySelector(".rank-num b").textContent = `#${place}`;
    row.querySelector(".rank-num span").textContent = f.streak ? `${f.streak}d 🔥` : "0d";
    row.querySelector(".what b").textContent = name;
    const span = row.querySelector(".what span"), i = row.querySelector(".what i"), pts = row.querySelector(".pts");
    if (period === "week" || period === "month") {
      const p = f[period] ?? { played: 0, total: 0, avg: 0 };
      span.textContent = p.played ? `${app.plural(p.played, "roll")} · average ${p.avg}` : "No rolls in this period";
      if (!p.played) span.className = "none";
      const extras = [];
      if (f.badges != null) extras.push(`${f.badges} badges`);
      if (f.collection) extras.push(`${f.collection.umas} umas · ${f.collection.songs} songs`);
      i.textContent = extras.join(" · ") || `${app.plural(f.played, "day")} played overall`;
      pts.querySelector("b").textContent = p.played ? app.fmtNum(p.total) : "–";
      if (p.played) paintScore(pts.querySelector("b"), rarity(p.avg, table));
      pts.querySelector("small").textContent = p.played ? `avg ${p.avg}` : "";
    } else {
      const col = f.collection, umaTotal = app.CHARAS.length || 1;
      const colPct = col ? Math.round(col.umas / umaTotal * 100) : null;
      span.textContent = `${app.plural(f.played, "day")} · best streak ${f.best}${f.bestScore ? ` · best roll ${f.bestScore}` : ""}`;
      const bits = [];
      if (col) bits.push(`${col.umas} umas (${colPct}%) · ${col.songs} songs · ${col.dances} dances`);
      if (f.badges != null) bits.push(`${f.badges} badges`);
      i.textContent = bits.join(" · ") || `Total ${app.fmtNum(f.total ?? 0)} pts`;
      pts.querySelector("b").textContent = f.played ? (f.avg ?? 0) : "–";
      if (f.played) paintScore(pts.querySelector("b"), rarity(f.avg ?? 0, table));
      pts.querySelector("small").textContent = f.played ? `avg · ${app.fmtNum(f.total ?? 0)}` : "";
    }
    li.append(row);
    if (!f.isMe) {
      const rm = Object.assign(document.createElement("button"), { className: "remove", title: `Remove ${name}` });
      rm.dataset.act = "remove-friend";
      rm.dataset.id = f.id;
      rm.setAttribute("aria-label", `Remove ${name}`);
      rm.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
      li.append(rm);
    }
    return li;
  }

  function friendRow(f, table) {
    const li = document.createElement("li"), e = f.today, name = f.isMe ? "You" : f.name || "No name set";
    if (f.isMe) li.className = "me";
    const row = document.createElement(e && watchable(e) ? "a" : "div");
    row.className = "row";
    if (e && watchable(e)) { row.href = watchLink(e, f.name); row.title = f.isMe ? "Watch your roll" : `Watch ${f.name || "their"}${f.name ? "'s" : ""} roll`; }
    row.innerHTML = `<div class="date streak${f.streak ? "" : " cold"}"><b></b>${FLAME}</div><div class="face"></div><div class="what"><b></b><span></span><i></i></div><div class="pts"><b></b></div>`;
    row.querySelector(".streak b").textContent = f.streak;
    row.querySelector(".streak").title = `${app.plural(f.streak, "day")} streak · best ${app.fmtNum(f.best)} · ${app.plural(f.played, "day")} played`;
    row.querySelector(".what b").textContent = f.isMe && app.account.load().name ? `You (${app.account.load().name})` : name;
    if (!f.isMe) row.querySelector(".what b").setAttribute("translate", "no"); // a name, never a word to translate
    const span = row.querySelector(".what span"), i = row.querySelector(".what i"), pts = row.querySelector(".pts");
    if (e) {
      const w = rollWords(e);
      fillFace(row.querySelector(".face"), e.outfit);
      span.textContent = w.outfit ? `${w.chara} · ${w.outfit}` : w.chara;
      i.textContent = `♪ ${w.song} · ${w.dance}`;
      pts.querySelector("b").textContent = f.score.points;
      paintScore(pts.querySelector("b"), rarity(f.score.points, table));
      if (f.score.label) pts.append(Object.assign(document.createElement("small"), { textContent: f.score.label }));
    } else {
      fillFace(row.querySelector(".face"), null);
      span.textContent = f.isMe ? "You haven't rolled today" : "Hasn't rolled today";
      span.className = "none";
      i.textContent = f.last ? `Last rolled ${app.fmtDay(f.last, { day: "numeric", month: "short" })}` : "No rolls yet";
      pts.querySelector("b").textContent = "–";
    }
    li.append(row);
    if (!f.isMe) {
      const rm = Object.assign(document.createElement("button"), { className: "remove", title: `Remove ${name}` });
      rm.dataset.act = "remove-friend";
      rm.dataset.id = f.id;
      rm.setAttribute("aria-label", `Remove ${name}`);
      rm.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
      li.append(rm);
    }
    const reacts = reactBar(f);
    if (reacts) li.append(reacts);
    if (f.recent?.length) li.append(pastRolls(f, table));
    return li;
  }
  // A friend's (or your) last week of rolls, folded under their row (sync.php recent_rolls).
  function pastRolls(f, table) {
    const box = document.createElement("details");
    box.className = "past-rolls";
    box.innerHTML = `<summary>Past rolls</summary><ol></ol>`;
    const ol = box.querySelector("ol");
    box.addEventListener("toggle", () => {
      if (!box.open || ol.childElementCount) return;
      for (const e of f.recent) {
        const li = document.createElement("li"), w = rollWords(e), link = watchable(e);
        const row = document.createElement(link ? "a" : "div");
        row.className = "row";
        if (link) row.href = watchLink(e, f.name, e.day);
        row.innerHTML = `<div class="date"></div><div class="face"></div><div class="what"><span></span><i></i></div><div class="pts"><b></b></div>`;
        row.querySelector(".date").textContent = app.fmtDay(e.day, { day: "numeric", month: "short" });
        fillFace(row.querySelector(".face"), e.outfit);
        row.querySelector(".what span").textContent = w.outfit ? `${w.chara} · ${w.outfit}` : w.chara;
        row.querySelector(".what i").textContent = `♪ ${w.song} · ${w.dance}`;
        const b = row.querySelector(".pts b");
        b.textContent = e.points ?? "–";
        if (e.points != null) paintScore(b, rarity(e.points, table));
        li.append(row);
        ol.append(li);
      }
    });
    return box;
  }

  // Reactions on today's rolls (sync.php ?a=react): a chip for each emoji under a friend's roll,
  // with its count and yours lit up; under your own, who reacted with what.
  const REACTIONS = ["🔥", "👑", "😂", "😭", "💀", "❤️"]; // as sync.php
  const REACT_WORDS = { "🔥": "Fire", "👑": "Crown", "😂": "Laughing", "😭": "Crying", "💀": "Skull", "❤️": "Heart" };
  function reactBar(f) {
    const r = f.reactions;
    if (!f.today || !r) return null;
    const bar = Object.assign(document.createElement("div"), { className: "reacts" });
    if (f.isMe) {
      if (!r.by?.length) return null;
      const groups = new Map();
      for (const { name, emoji } of r.by) groups.set(emoji, [...(groups.get(emoji) ?? []), name || "A friend with no name set"]);
      bar.classList.add("got");
      for (const emoji of REACTIONS) {
        const names = groups.get(emoji);
        if (!names) continue;
        const chip = Object.assign(document.createElement("span"), { className: "react on", title: names.join(", ") });
        chip.innerHTML = `<i></i><b></b>`;
        chip.querySelector("i").textContent = emoji;
        chip.querySelector("b").textContent = names.length === 1 ? names[0] : names.length;
        chip.querySelector("b").setAttribute("translate", "no");
        bar.append(chip);
      }
      return bar;
    }
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", `React to ${f.name || "their"}${f.name ? "'s" : ""} roll`);
    for (const emoji of REACTIONS) {
      const n = r.counts?.[emoji] ?? 0, mine = r.mine === emoji;
      const b = Object.assign(document.createElement("button"), { type: "button", className: "react" + (mine ? " on" : "") + (n ? " some" : "") });
      b.dataset.act = "react";
      b.dataset.id = f.id;
      b.dataset.emoji = emoji;
      b.setAttribute("aria-pressed", mine);
      b.title = mine ? "Take your reaction back" : REACT_WORDS[emoji];
      b.setAttribute("aria-label", `${REACT_WORDS[emoji]}${n ? `, ${n}` : ""}`);
      b.innerHTML = `<i></i>${n ? "<b></b>" : ""}`;
      b.querySelector("i").textContent = emoji;
      if (n) b.querySelector("b").textContent = n;
      bar.append(b);
    }
    return bar;
  }

  function setFriendsEditing(on) {
    friendsSec.classList.toggle("editing", on);
    const b = app.$a('[data-act="edit-friends"]');
    b.textContent = on ? "Done" : "Edit";
    b.setAttribute("aria-pressed", on);
    for (const rm of friendList.querySelectorAll(".remove.sure")) resetRemove(rm);
  }
  function resetRemove(rm) {
    rm.classList.remove("sure");
    rm.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
  }
  // A friends call that hands back the new list: shown straight away.
  async function friendsDo(job, button) {
    if (button) button.disabled = true;
    try {
      social.friends = await job();
      social.error = "";
      return true;
    } catch (err) {
      addMsg(err.status === 401 ? "You were signed out. Sign in again to see your friends." : err.message, "bad");
      return false;
    } finally {
      if (button) button.disabled = false;
      renderSocial();
    }
  }

  app.$a(".add-row").onsubmit = async e => {
    e.preventDefault();
    const code = codeInput.value.trim();
    if (!code) return addMsg("Type in a friend's code first.", "bad");
    const before = new Set(social.friends?.friends.map(f => f.id));
    if (!await friendsDo(() => app.sync.friends.add(code), app.$a(".add-row button"))) return;
    const added = social.friends.friends.find(f => !before.has(f.id));
    codeInput.value = "";
    app.unstore(app.FRIEND_PENDING);
    addMsg(added ? `You're now friends with ${added.name || "them (they haven't set a name yet)"}.` : "You're already friends.", "good");
  };

  async function socialAct(act, button) {
    if (act === "edit-friends") setFriendsEditing(!friendsSec.classList.contains("editing"));
    else if (act === "remove-friend") {
      if (!button.classList.contains("sure")) { // a second press to be sure
        for (const rm of friendList.querySelectorAll(".remove.sure")) resetRemove(rm);
        button.classList.add("sure");
        button.textContent = "Remove";
        return;
      }
      addMsg("");
      await friendsDo(() => app.sync.friends.remove(button.dataset.id), button);
    } else if (act === "copy-invite") {
      const code = social.friends?.code;
      if (!code) return;
      const link = `${location.origin}${location.pathname}?friend=${code}`, label = button.querySelector("span");
      try {
        await navigator.clipboard.writeText(link);
        label.textContent = "Copied";
        setTimeout(() => label.textContent = "Copy invite link", 1600);
      } catch { addMsg(`Your invite link: ${link}`); }
    } else if (act === "react") {
      const emoji = button.getAttribute("aria-pressed") === "true" ? null : button.dataset.emoji;
      for (const b of button.parentNode.querySelectorAll("button")) b.disabled = true;
      await friendsDo(() => app.sync.friends.react(button.dataset.id, emoji));
    } else if (act === "new-code") {
      if (await friendsDo(() => app.sync.friends.newCode(), button)) addMsg("New code made. Your old code and invite link don't work any more; your friends stay.", "good");
    }
  }
  app.accountPanel.addEventListener("click", e => {
    const b = e.target.closest("[data-act]");
    if (b && !b.disabled && friendsSec.contains(b)) socialAct(b.dataset.act, b);
  });
  // Signing in or out (or a sync bringing a new name) while the Friends tab is open.
  app.sync.onChange(() => { if (app.accountPanel.open && panelTab === "friends" && !app.sync.state.busy) loadSocial(social.signedIn !== !!app.account.load().sync); });


  return { addMsg, announceCollected, boardSubmit, checkRecapHint, collectionNow, get calMonth() { return calMonth; }, set calMonth(v) { calMonth = v; }, get calPick() { return calPick; }, set calPick(v) { calPick = v; }, checkBadges, moreRows, get panelTab() { return panelTab; }, set panelTab(v) { panelTab = v; }, renderAllTime, renderCalendar, renderCollection, setFriendsEditing, showHistoryView, showTab, stopPreview };
}
