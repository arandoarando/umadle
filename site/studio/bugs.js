// Studio's bug fixes page (bugs.html): every day that had any, out of changes.js.
import { CHANGES, dateOf, dayOf } from "./changes.js?v=296111ca";

const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };
if (CHANGES.length) document.getElementById("days").replaceChildren(...CHANGES.filter(c => c.fixes?.length).map(c => {
  const time = make("time", { dateTime: dayOf(c) }, dateOf(c)), day = make("section", { className: "home-card" }, make("h2", { id: dayOf(c) }, time), make("ul", {}, ...c.fixes.map(f => make("li", {}, f))));
  day.setAttribute("aria-labelledby", dayOf(c));
  return day;
}));
// The days weren't there yet when the browser went looking for the one in the address.
const go = () => document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
addEventListener("hashchange", go);
go();
