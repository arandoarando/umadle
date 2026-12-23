// What's new in Studio and the bugs fixed in it, by day, newest first: feedback.js shows `lines` in What's new, with the
// day's fixes counted and linked, and bugs.html lists them. New content and real features only in `lines`, a short phrase
// each; one short clause a fix, with no cause or effect, and only what was wrong in Studio itself.
// `id` is the day, with a letter to tell one update from the next: the first one's is what "new" means for the dot.
// Empty until Studio's on umadle.me: nothing from before that is listed, and What's new stays hidden while there's nothing.
//   { id: "2027-01-01", lines: ["A new thing."], fixes: ["Something works."] },
export const CHANGES = [];
export const dayOf = change => change.id.slice(0, 10);
export const dateOf = change => new Date(`${dayOf(change)}T12:00`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
