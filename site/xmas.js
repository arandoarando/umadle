// Christmas on Umadle. The season, by the roll's day (UTC, as everything else):
//   December 5-25      the festive stage (below) and festive share videos
//   December 5-13      the run-up: a roll's fakeout, when it gets one, is a Christmas one half the
//                      time (any of the 12, at random) and a usual one the other half (isRunUp)
//   December 14-25     the 12 days of Christmas, counting down to Christmas Day: every roll gets
//                      that day's Christmas fakeout, the same one for everyone (twelfthOf), and
//                      share videos dress up for it
//                      and the festive stage: snow, fairy lights and a hat on the jukebox, snowflake and
//                      bell notes, a snowy wash and sleigh bells (the snowflake button, top left)
// Nothing Christmassy happens on any other day: before the 5th or after Christmas Day. Outside the
// run-up the 12 fakeouts are NEVER in the random pool (fakeouts.js); in the 12 days a roll only gets
// its day's fakeoutOfDay. Test hosts can preview it with ?xmas (Christmas Day), ?xmas=<1-12> (that
// day of the 12) or ?xmas=runup (5 December), as seasonDay() works out.

// In the 12 days' order: 14 December's first, Christmas Day's (the presents) last.
export const XMAS_FAKEOUTS = ["advent", "snowball", "gingerbread", "snowglobe", "ornament", "snowpile",
                              "treestar", "jingle", "cracker", "stocking", "sleigh", "presents"];
export const XMAS_NAMES = {
  presents: "Present Swap", stocking: "Lump of Coal", cracker: "Christmas Cracker", snowball: "Snowball Fight",
  treestar: "Tree Topper", gingerbread: "Gingerbread", jingle: "Jingle Bells", snowglobe: "Snow Globe",
  ornament: "Bauble Drop", snowpile: "Snowed In", advent: "Advent Calendar", sleigh: "Santa's Sleigh",
};

// Which of the 12 days `day` (YYYY-MM-DD) is, 0 (14 Dec) to 11 (Christmas Day), or -1.
export function twelfthOf(day) {
  const d = +day.slice(8, 10);
  return day.slice(5, 7) === "12" && d >= 14 && d <= 25 ? d - 14 : -1;
}
// Which day of the whole season `day` is, 0 (5 Dec) to 20 (Christmas Day), or -1.
export function festiveDayOf(day) {
  const d = +day.slice(8, 10);
  return day.slice(5, 7) === "12" && d >= 5 && d <= 25 ? d - 5 : -1;
}
export const isFestive = day => festiveDayOf(day) >= 0;
// 5-13 December: fakeouts are Christmas ones half the time (RUNUP_XMAS_ODDS), at random.
export const isRunUp = day => isFestive(day) && twelfthOf(day) < 0;
export const RUNUP_XMAS_ODDS = 0.5;
// The Christmas fakeout everyone gets on `day`, or null outside the 12 days.
export const fakeoutOfDay = day => XMAS_FAKEOUTS[twelfthOf(day)] ?? null;

// The day the season is worked out from: today, unless a test host asks for a pretend one.
export function seasonDay(today, testHost, params) {
  if (!testHost || !params.has("xmas")) return today;
  const v = params.get("xmas"), y = today.slice(0, 4);
  if (v === "runup") return `${y}-12-05`;
  const n = Math.min(12, Math.max(1, Math.round(+v) || 12));
  return `${y}-12-${13 + n}`;
}
