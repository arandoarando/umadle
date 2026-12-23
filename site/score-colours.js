// A score's colour, by how rare it is, in the history calendar's six steps: 1 bottom 5%, 2 bottom
// half, 3 top half, 4 top 25%, 5 top 5%, 6 top 1%. So a score's number reads like its calendar day:
// grey, dusky mauve, light pink, pink, gold, rainbow. Each is a gradient's stops for canvas cards
// and matches style.css's dark-mode/pastel --sc1..--sc6 stops (light-mode DOM uses darker stops
// for contrast; keep dark-mode --sc1..--sc6 in step with these).
export const SCORE_INKS = [null,
  ["#9ba1ad", "#7a8291"],
  ["#c99ab8", "#a9789a"],
  ["#ffa0c6", "#f283b4"],
  ["#ff7eb3", "#e0559a"],
  ["#e39b12", "#f2bf3a", "#d4870f"],
  ["#ff4d6d", "#ff9a2e", "#e6b800", "#2fbf5f", "#2fa4e6", "#9d6bff"]];

// The step for a rank ({ top, share }, as index.html's rankOf gives).
export const levelOf = r => !r.top ? (r.share <= .05 ? 1 : 2) : r.share <= .01 ? 6 : r.share <= .05 ? 5 : r.share <= .25 ? 4 : 3;

// Colours a score's number on the page (style.css's .sc and .sc1-.sc6); level 0 or none puts it back.
export function paintScore(el, level) {
  el.classList.remove("sc", "sc1", "sc2", "sc3", "sc4", "sc5", "sc6");
  if (level) el.classList.add("sc", `sc${level}`);
}

// The same for a canvas: a fill for text from x across w.
export function scoreInk(g, level, x, w) {
  const stops = SCORE_INKS[level] ?? SCORE_INKS[4], grad = g.createLinearGradient(x, 0, x + w, 0);
  stops.forEach((s, i) => grad.addColorStop(i / (stops.length - 1), s));
  return grad;
}
