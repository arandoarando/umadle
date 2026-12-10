// The monthly recap (docs/local-account-spec.md): a month of daily rolls summed up, and drawn as a
// 1080×1350 image to share. The page shows it on the 1st of each month (UTC) for the month before,
// and the history calendar opens it for any past month. index.html hands in what only it knows:
// scores by the current table, names, and the best roll's outfit picture.

export const RECAP_W = 1080, RECAP_H = 1350;

/**
 * The month's numbers, or null if it has no rolls.
 * deps: { score(entry) -> { points, label }, level(points) -> 1..6 (calendar colours),
 *         chara(outfit) -> character name or null, artist(song) -> artist or null }
 */
import { FREE_DAYS, dayNum } from "./account.js?v=73e2a106";
import { scoreInk } from "./score-colours.js?v=ea5ce725";
const FREE_NUMS = FREE_DAYS.map(dayNum);
const missedBetween = (a, b) => Math.max(0, b - a - 1) - FREE_NUMS.filter(n => n > a && n < b).length;
export function monthStats(acct, month, deps) {
  const days = Object.keys(acct.days).filter(d => d.startsWith(month)).sort();
  if (!days.length) return null;
  const [y, m] = month.split("-").map(Number);
  const rolls = days.map(day => {
    const e = acct.days[day], s = deps.score(e);
    return { day, e, points: s.points, label: s.label, level: deps.level(s.points) };
  });
  const total = rolls.reduce((sum, r) => sum + r.points, 0);
  const best = rolls.reduce((a, r) => r.points > a.points ? r : a);
  const worst = rolls.reduce((a, r) => r.points < a.points ? r : a);
  let longest = 0, run = 0, prev = null;
  for (const d of days) {
    const n = dayNum(d);
    run = prev !== null && missedBetween(prev, n) === 0 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = n;
  }
  // The most common value of key(roll): [value, count], ties to whichever came first.
  const most = key => {
    const counts = new Map();
    for (const r of rolls) { const k = key(r); if (k) counts.set(k, (counts.get(k) ?? 0) + 1); }
    return [...counts].reduce((a, c) => !a || c[1] > a[1] ? c : a, null);
  };
  return {
    month, year: y, length: new Date(Date.UTC(y, m, 0)).getUTCDate(), firstWeekday: (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7,
    rolled: days.length, total, avg: Math.round(total / days.length), best, worst, longest,
    umas: new Set(rolls.map(r => deps.chara(r.e.outfit)).filter(Boolean)).size,
    topUma: most(r => deps.chara(r.e.outfit)), topArtist: most(r => deps.artist(r.e.song)),
    rare: rolls.filter(r => r.level >= 5).length,
    levels: Object.fromEntries(rolls.map(r => [+r.day.slice(8), r.level])),
  };
}

const PINK = "#e0559a", DEEP = "#b8336f", INK = "#33262f", SOFT = "#7d6875", FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";

/**
 * The recap as a canvas.
 * info: { title ("October 2026"), name, image (the best roll's outfit, or null),
 *         best: { chara, outfit, song }, worst (her name), weekdays: ["Mon", …] }
 */
export function drawRecap(stats, info) {
  const c = Object.assign(document.createElement("canvas"), { width: RECAP_W, height: RECAP_H }), g = c.getContext("2d");
  const font = (weight, size) => g.font = `${weight} ${size}px ${FONT}`;
  const spaced = px => { if ("letterSpacing" in g) g.letterSpacing = `${px}px`; };
  // Text shrunk to fit maxW (down to min px), then cut with an ellipsis.
  const fit = (text, x, y, maxW, weight, size, min = size * 0.6) => {
    text = String(text);
    for (font(weight, size); g.measureText(text).width > maxW && size > min;) font(weight, --size);
    if (g.measureText(text).width > maxW) {
      while (text.length > 1 && g.measureText(text + "…").width > maxW) text = text.slice(0, -1);
      text += "…";
    }
    g.fillText(text, x, y);
  };
  const card = (x, y, w, h, r = 36, alpha = 0.9) => {
    g.save();
    g.shadowColor = "rgba(184,51,111,.18)"; g.shadowBlur = 30; g.shadowOffsetY = 8;
    g.fillStyle = `rgba(255,255,255,${alpha})`;
    g.beginPath(); g.roundRect(x, y, w, h, r); g.fill();
    g.restore();
  };
  const label = (text, x, y, align = "left") => {
    font(700, 22); spaced(3); g.fillStyle = PINK; g.textAlign = align;
    g.fillText(text.toUpperCase(), x, y);
    spaced(0); g.textAlign = "left";
  };
  // The calendar's six colours.
  const swatch = (level, x, y, w, h) => {
    const grad = (stops, angle = true) => {
      const l = g.createLinearGradient(x, y, angle ? x + w : x, y + h);
      stops.forEach((s, i) => l.addColorStop(i / (stops.length - 1), s));
      return l;
    };
    return [null, "#b9b3c0", "rgba(255,126,179,.28)", "rgba(255,126,179,.6)", grad(["#ff7eb3", "#e0559a"]),
            grad(["#f6c445", "#ffe9a3", "#f0a92b"]), grad(["#ff4d6d", "#ffa53b", "#ffe14d", "#4dd77a", "#4dc3ff", "#9d6bff"])][level];
  };

  // Backdrop: soft pink, a few big blurred circles.
  const bg = g.createLinearGradient(0, 0, RECAP_W, RECAP_H);
  bg.addColorStop(0, "#fff3f8"); bg.addColorStop(1, "#ffcfe3");
  g.fillStyle = bg; g.fillRect(0, 0, RECAP_W, RECAP_H);
  for (const [x, y, r, a] of [[980, 120, 260, .22], [80, 1250, 300, .18], [900, 1180, 160, .14], [140, 210, 120, .12]]) {
    g.fillStyle = `rgba(255,126,179,${a})`;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }

  // Header.
  label("Umadle · Monthly recap", 60, 92);
  g.fillStyle = DEEP; fit(info.title, 60, 190, 960, 800, 96);
  g.fillStyle = SOFT; fit(info.name ? `${info.name}'s month in umas` : "A month in umas", 60, 245, 960, 500, 36);

  // The best roll: her outfit, the score and its rank, the song.
  const bx = 60, by = 285, bw = 520, bh = 735;
  card(bx, by, bw, bh);
  label("Best roll", bx + 40, by + 58);
  const iw = 312, ih = 416, ix = bx + (bw - iw) / 2, iy = by + 80;
  g.save();
  g.beginPath(); g.roundRect(ix, iy, iw, ih, 28); g.clip();
  g.fillStyle = "#fbe6f0"; g.fillRect(ix, iy, iw, ih);
  if (info.image) {
    const s = Math.max(iw / info.image.width, ih / info.image.height);
    g.drawImage(info.image, ix + (iw - info.image.width * s) / 2, iy, info.image.width * s, info.image.height * s);
  }
  g.restore();
  g.fillStyle = INK; fit(info.best.chara, bx + 40, iy + ih + 54, bw - 80, 800, 40);
  g.fillStyle = SOFT; fit(info.best.outfit, bx + 40, iy + ih + 90, bw - 80, 500, 26);
  font(800, 76);
  const pts = String(stats.best.points), pw = g.measureText(pts).width;
  g.fillStyle = scoreInk(g, stats.best.level, bx + 40, pw); // its rarity's colours, as on the page
  g.fillText(pts, bx + 40, iy + ih + 170);
  if (stats.best.label) {
    font(700, 24);
    const tw = g.measureText(stats.best.label).width + 28, tx = bx + 40 + pw + 18, ty = iy + ih + 122;
    g.fillStyle = swatch(Math.max(stats.best.level, 4), tx, ty, tw, 40);
    g.beginPath(); g.roundRect(tx, ty, tw, 40, 20); g.fill();
    g.fillStyle = stats.best.level === 5 ? "#6b4a00" : "#fff";
    g.fillText(stats.best.label, tx + 14, ty + 29);
  }
  g.fillStyle = INK; fit(`♪ ${info.best.song}`, bx + 40, iy + ih + 216, bw - 80, 500, 26);

  // The month as a calendar, in the history calendar's colours.
  const cx = 610, cy = 285, cw = 410, ch = 430;
  card(cx, cy, cw, ch);
  label(`${stats.rolled} of ${stats.length} days`, cx + 32, cy + 58);
  const cell = 44, gap = 9, gx = cx + (cw - (7 * cell + 6 * gap)) / 2, gy = cy + 112;
  font(700, 18); g.textAlign = "center"; g.fillStyle = SOFT;
  info.weekdays.forEach((w, i) => g.fillText(w, gx + i * (cell + gap) + cell / 2, gy - 16));
  for (let d = 1; d <= stats.length; d++) {
    const i = stats.firstWeekday + d - 1, x = gx + (i % 7) * (cell + gap), y = gy + Math.floor(i / 7) * (cell + gap);
    const level = stats.levels[d];
    g.fillStyle = level ? swatch(level, x, y, cell, cell) : "rgba(184,51,111,.06)";
    g.beginPath(); g.roundRect(x, y, cell, cell, 11); g.fill();
    g.fillStyle = !level ? "#c4b3bd" : level === 5 ? "#6b4a00" : level === 4 || level === 6 ? "#fff" : INK;
    font(700, 17); g.fillText(d, x + cell / 2, y + cell / 2 + 6);
  }
  g.textAlign = "left";

  // Numbers: a tile each. `unit` follows the value, smaller; `sub` goes on a line under it.
  const tile = (x, y, w, h, title, value, { unit, sub } = {}) => {
    card(x, y, w, h, 30, .85);
    label(title, x + 28, y + 46);
    g.fillStyle = INK; fit(value, x + 28, y + 106, w - 56, 800, 54, 30);
    if (unit) { const vw = g.measureText(value).width; g.fillStyle = SOFT; fit(unit, x + 28 + vw + 10, y + 106, w - 66 - vw, 600, 22, 16); }
    if (sub) { g.fillStyle = SOFT; fit(sub, x + 28, y + 144, w - 56, 500, 24); }
  };
  const n = v => v.toLocaleString("en-GB");
  tile(610, 740, 195, 135, "Average", n(stats.avg), { unit: "pts" });
  tile(825, 740, 195, 135, "Streak", `${stats.longest}`, { unit: stats.longest === 1 ? "day" : "days" });
  tile(610, 885, 195, 135, "Total", n(stats.total));
  tile(825, 885, 195, 135, "Top 5%", `${stats.rare}`, { unit: stats.rare === 1 ? "roll" : "rolls" });

  const [uma, umaN] = stats.topUma ?? ["–", 0];
  tile(60, 1045, 470, 175, "Most rolled uma", umaN > 1 ? uma : "No repeats", { sub: umaN > 1 ? `${umaN} times · ${stats.umas} different umas` : `${stats.umas} different umas` });
  const [artist, artistN] = stats.topArtist ?? ["–", 0];
  if (artistN > 1) tile(550, 1045, 470, 175, "Most heard artist", artist, { sub: `${artistN} songs` });
  else tile(550, 1045, 470, 175, "Lowest roll", `${stats.worst.points}`, { unit: stats.worst.label ?? "", sub: info.worst });

  // Footer.
  font(800, 30); spaced(2); g.fillStyle = PINK; g.textAlign = "center";
  g.fillText("umadle.me", RECAP_W / 2, 1300);
  return c;
}

/**
 * A full year's numbers (YYYY), or null if that year has no rolls.
 * Same deps as monthStats.
 */
export function yearStats(acct, year, deps) {
  const prefix = `${year}-`, days = Object.keys(acct.days).filter(d => d.startsWith(prefix)).sort();
  if (!days.length) return null;
  const y = Number(year), leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0), yearDays = leap ? 366 : 365;
  const rolls = days.map(day => {
    const e = acct.days[day], s = deps.score(e);
    return { day, month: +day.slice(5, 7) - 1, e, points: s.points, label: s.label, level: deps.level(s.points) };
  });
  const total = rolls.reduce((sum, r) => sum + r.points, 0);
  const best = rolls.reduce((a, r) => r.points > a.points ? r : a);
  const worst = rolls.reduce((a, r) => r.points < a.points ? r : a);
  let longest = 0, run = 0, prev = null;
  for (const d of days) {
    const n = dayNum(d);
    run = prev !== null && missedBetween(prev, n) === 0 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = n;
  }
  const most = key => {
    const counts = new Map();
    for (const r of rolls) { const k = key(r); if (k) counts.set(k, (counts.get(k) ?? 0) + 1); }
    return [...counts].reduce((a, c) => !a || c[1] > a[1] ? c : a, null);
  };
  const months = Array.from({ length: 12 }, (_, m) => {
    const list = rolls.filter(r => r.month === m);
    const len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const avg = list.length ? Math.round(list.reduce((s, r) => s + r.points, 0) / list.length) : 0;
    const peak = list.length ? Math.max(...list.map(r => r.level)) : 0;
    return { rolled: list.length, length: len, avg, peak };
  });
  const tiers = [0, 0, 0, 0, 0, 0, 0];
  for (const r of rolls) tiers[r.level]++;
  return {
    year: y, length: yearDays, rolled: days.length, total, avg: Math.round(total / days.length), best, worst, longest,
    umas: new Set(rolls.map(r => deps.chara(r.e.outfit)).filter(Boolean)).size,
    songs: new Set(rolls.map(r => r.e.song).filter(Boolean)).size,
    topUma: most(r => deps.chara(r.e.outfit)), topArtist: most(r => deps.artist(r.e.song)),
    rare: rolls.filter(r => r.level >= 5).length,
    months, tiers,
  };
}

/**
 * Draws the yearly recap as a 1080×1350 PNG canvas matching drawRecap's aesthetic.
 * info: { title ("2026"), name, image, best: { chara, outfit, song }, worst (name), monthNames: ["Jan", …] }
 */
export function drawYearRecap(stats, info) {
  const c = Object.assign(document.createElement("canvas"), { width: RECAP_W, height: RECAP_H }), g = c.getContext("2d");
  const font = (weight, size) => g.font = `${weight} ${size}px ${FONT}`;
  const spaced = px => { if ("letterSpacing" in g) g.letterSpacing = `${px}px`; };
  const fit = (text, x, y, maxW, weight, size, min = size * 0.6) => {
    text = String(text);
    for (font(weight, size); g.measureText(text).width > maxW && size > min;) font(weight, --size);
    if (g.measureText(text).width > maxW) {
      while (text.length > 1 && g.measureText(text + "…").width > maxW) text = text.slice(0, -1);
      text += "…";
    }
    g.fillText(text, x, y);
  };
  const card = (x, y, w, h, r = 36, alpha = 0.9) => {
    g.save();
    g.shadowColor = "rgba(184,51,111,.18)"; g.shadowBlur = 30; g.shadowOffsetY = 8;
    g.fillStyle = `rgba(255,255,255,${alpha})`;
    g.beginPath(); g.roundRect(x, y, w, h, r); g.fill();
    g.restore();
  };
  const label = (text, x, y, align = "left") => {
    font(700, 22); spaced(3); g.fillStyle = PINK; g.textAlign = align;
    g.fillText(text.toUpperCase(), x, y);
    spaced(0); g.textAlign = "left";
  };
  const swatch = (level, x, y, w, h) => {
    const grad = stops => {
      const l = g.createLinearGradient(x, y, x + w, y + h);
      stops.forEach((s, i) => l.addColorStop(i / (stops.length - 1), s));
      return l;
    };
    return [null, "#b9b3c0", "rgba(255,126,179,.28)", "rgba(255,126,179,.6)", grad(["#ff7eb3", "#e0559a"]),
            grad(["#f6c445", "#ffe9a3", "#f0a92b"]), grad(["#ff4d6d", "#ffa53b", "#ffe14d", "#4dd77a", "#4dc3ff", "#9d6bff"])][level];
  };

  // Warm gold-kissed pink backdrop for the year-end edition.
  const bg = g.createLinearGradient(0, 0, RECAP_W, RECAP_H);
  bg.addColorStop(0, "#fff4f8"); bg.addColorStop(0.55, "#ffd8ea"); bg.addColorStop(1, "#ffe5c8");
  g.fillStyle = bg; g.fillRect(0, 0, RECAP_W, RECAP_H);
  for (const [x, y, r, a] of [[960, 130, 280, .2], [90, 1230, 310, .18], [920, 1140, 180, .14], [150, 220, 130, .12]]) {
    g.fillStyle = `rgba(255,126,179,${a})`;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }

  label("Umadle · Year in review", 60, 92);
  g.fillStyle = DEEP; fit(`${info.title} in umas`, 60, 190, 960, 800, 92);
  g.fillStyle = SOFT; fit(info.name ? `${info.name} · ${stats.rolled} of ${stats.length} days rolled` : `${stats.rolled} of ${stats.length} days rolled`, 60, 245, 960, 500, 34);

  // Best roll of the year.
  const bx = 60, by = 285, bw = 520, bh = 735;
  card(bx, by, bw, bh);
  label("Best roll of the year", bx + 40, by + 58);
  const iw = 312, ih = 416, ix = bx + (bw - iw) / 2, iy = by + 80;
  g.save();
  g.beginPath(); g.roundRect(ix, iy, iw, ih, 28); g.clip();
  g.fillStyle = "#fbe6f0"; g.fillRect(ix, iy, iw, ih);
  if (info.image) {
    const s = Math.max(iw / info.image.width, ih / info.image.height);
    g.drawImage(info.image, ix + (iw - info.image.width * s) / 2, iy, info.image.width * s, info.image.height * s);
  }
  g.restore();
  g.fillStyle = INK; fit(info.best.chara, bx + 40, iy + ih + 54, bw - 80, 800, 40);
  g.fillStyle = SOFT; fit(info.best.outfit, bx + 40, iy + ih + 90, bw - 80, 500, 26);
  font(800, 76);
  const pts = String(stats.best.points), pw = g.measureText(pts).width;
  g.fillStyle = scoreInk(g, stats.best.level, bx + 40, pw);
  g.fillText(pts, bx + 40, iy + ih + 170);
  if (stats.best.label) {
    font(700, 24);
    const tw = g.measureText(stats.best.label).width + 28, tx = bx + 40 + pw + 18, ty = iy + ih + 122;
    g.fillStyle = swatch(Math.max(stats.best.level, 4), tx, ty, tw, 40);
    g.beginPath(); g.roundRect(tx, ty, tw, 40, 20); g.fill();
    g.fillStyle = stats.best.level === 5 ? "#6b4a00" : "#fff";
    g.fillText(stats.best.label, tx + 14, ty + 29);
  }
  g.fillStyle = INK; fit(`♪ ${info.best.song}`, bx + 40, iy + ih + 216, bw - 80, 500, 26);

  // 12-month activity & peak-tier grid.
  const cx = 610, cy = 285, cw = 410, ch = 430;
  card(cx, cy, cw, ch);
  label("Month by month", cx + 32, cy + 58);
  const cols = 3, colW = 108, rowH = 74, gx = cx + 32, gy = cy + 88, gapX = 11, gapY = 12;
  const mNames = info.monthNames ?? ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  stats.months.forEach((m, i) => {
    const x = gx + (i % cols) * (colW + gapX), y = gy + Math.floor(i / cols) * (rowH + gapY);
    g.fillStyle = m.rolled ? swatch(Math.max(m.peak, 2), x, y, colW, rowH) : "rgba(184,51,111,.06)";
    g.beginPath(); g.roundRect(x, y, colW, rowH, 16); g.fill();
    const lightInk = m.peak === 4 || m.peak === 6;
    g.fillStyle = !m.rolled ? "#b9a7b2" : m.peak === 5 ? "#6b4a00" : lightInk ? "#fff" : INK;
    font(800, 19); g.fillText(mNames[i], x + 12, y + 29);
    font(600, 15);
    g.fillStyle = !m.rolled ? "#c5b5bf" : m.peak === 5 ? "rgba(107,74,0,.8)" : lightInk ? "rgba(255,255,255,.9)" : SOFT;
    g.fillText(m.rolled ? `${m.rolled}d · ${m.avg}` : "—", x + 12, y + 55);
  });

  // Key yearly tiles.
  const tile = (x, y, w, h, title, value, { unit, sub } = {}) => {
    card(x, y, w, h, 30, .85);
    label(title, x + 28, y + 46);
    g.fillStyle = INK; fit(value, x + 28, y + 106, w - 56, 800, 52, 28);
    if (unit) { const vw = g.measureText(value).width; g.fillStyle = SOFT; fit(unit, x + 28 + vw + 10, y + 106, w - 66 - vw, 600, 22, 16); }
    if (sub) { g.fillStyle = SOFT; fit(sub, x + 28, y + 144, w - 56, 500, 24); }
  };
  const n = v => v.toLocaleString("en-GB");
  tile(610, 740, 195, 135, "Average", n(stats.avg), { unit: "pts" });
  tile(825, 740, 195, 135, "Streak", `${stats.longest}`, { unit: stats.longest === 1 ? "day" : "days" });
  tile(610, 885, 195, 135, "Total", n(stats.total));
  tile(825, 885, 195, 135, "Top 5%", `${stats.rare}`, { unit: stats.rare === 1 ? "roll" : "rolls" });

  // Badges earned in the year (info.badges) go under the artist, else (no artist tile) under the uma.
  const [uma, umaN] = stats.topUma ?? ["–", 0], [artist, artistN] = stats.topArtist ?? ["–", 0];
  const earned = info.badges ? ` · ${info.badges} ${info.badges === 1 ? "badge" : "badges"}` : "";
  tile(60, 1045, 470, 175, "Most rolled uma", umaN > 1 ? uma : "No repeats",
       { sub: `${umaN > 1 ? `${umaN} times · ` : ""}${stats.umas} umas · ${stats.songs} songs${artistN > 1 ? "" : earned}` });
  if (artistN > 1) tile(550, 1045, 470, 175, "Most heard artist", artist, { sub: `${artistN} songs${earned || ` · lowest roll ${stats.worst.points}`}` });
  else tile(550, 1045, 470, 175, "Lowest roll", `${stats.worst.points}`, { unit: stats.worst.label ?? "", sub: info.worst });

  font(800, 30); spaced(2); g.fillStyle = PINK; g.textAlign = "center";
  g.fillText("umadle.me", RECAP_W / 2, 1300);
  return c;
}
