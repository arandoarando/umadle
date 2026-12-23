// The figure to pick a joint from and the little hands, drawn the same in Free mode's pose menu (pose.js) and
// Umadle Studio's (studio/pose-panel.js). Their colours are each page's own CSS (.part, .on, .keyed).
const NS = "http://www.w3.org/2000/svg", mk = (tag, attrs) => { const x = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, v); return x; };
// A limb: a rounded bar from one point to another.
function bar(x1, y1, x2, y2, r1, r2 = r1) {
  const a = Math.atan2(y2 - y1, x2 - x1), s = Math.sin(a), c = Math.cos(a), f = n => n.toFixed(1);
  return `M${f(x1 + s * r1)} ${f(y1 - c * r1)}L${f(x2 + s * r2)} ${f(y2 - c * r2)}A${r2} ${r2} 0 0 1 ${f(x2 - s * r2)} ${f(y2 + c * r2)}L${f(x1 - s * r1)} ${f(y1 + c * r1)}A${r1} ${r1} 0 0 1 ${f(x1 + s * r1)} ${f(y1 - c * r1)}Z`;
}
// She faces you, so her right is on the left. Drawn for the right side and mirrored.
const MIDDLE = [["Neck", "M54.500 42h11v8h-11z"], ["Chest", "M45 51q15-5 30 0l-1.500 15h-27z"], ["Spine", "M46.800 68h26.400l-1 9.500H47.800z"], ["Waist", "M47.800 79.500h24.400l1.300 9H46.500z"], ["Hip", "M46 90.500h28l3.500 12q-8.500 5.500-17.500 5.500t-17.500-5.500z"], ["Head", "M60 5.500c12 0 18.500 8 18.500 18S71 41 60 41s-18.500-7.500-18.500-17.500S48 5.500 60 5.500z"]];
// Minis have no spine joint: their chest and waist meet where it would be.
const NO_SPINE = { Chest: "M45 51q15-5 30 0l-2.100 19.500h-25.800z", Waist: "M47.400 72.500h25.200l.900 16H46.500z" };
const SIDE = [["Shoulder", bar(41, 54.500, 39, 56, 4.800)], ["Arm", bar(34.500, 62, 28.500, 77, 4.600, 4.200)], ["Elbow", bar(26, 85, 20.500, 100, 4.200, 3.600)], ["Wrist", bar(17.500, 108, 15.500, 113, 5, 4.600)], ["Thigh", bar(50.500, 113, 48.500, 131, 6.600, 5.600)], ["Knee", bar(47.500, 142, 46, 160, 5.400, 4.400)], ["Ankle", bar(45, 169, 41.500, 172, 4.800, 4.400)], ["Toe", bar(34.500, 175.500, 30.500, 176.500, 3.600, 3.200)]];

// Hands as little drawings: how far each finger's out (thumb first), and where they point.
const HANDS = { relaxed: [0.6, 0.72, 0.8, 0.74, 0.6], open: [1, 1, 1, 1, 1], fist: [0, 0.22, 0.26, 0.24, 0.2], point: [0, 1, 0.26, 0.24, 0.2], peace: [0, 1, 1, 0.24, 0.2], "thumbs-up": [1.5, 0.22, 0.26, 0.24, 0.2] };
export function handIcon(id) {
  const [thumb, ...fingers] = HANDS[id] ?? HANDS.open, svg = mk("svg", { viewBox: "0 0 24 24", width: 23, height: 23, fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }), spread = id === "peace" ? [-1.5, 1.6, 0, 0] : id === "open" ? [-1.300, -0.400, 0.500, 1.500] : [0, 0, 0, 0];
  svg.append(mk("path", { d: "M8 13.500V16a5 5 0 0 0 5 5h1a4.500 4.500 0 0 0 4.500-4.500v-3z" }));
  fingers.forEach((n, i) => { const x = 8 + i * 3.500; svg.append(mk("path", { d: `M${x} 13.500L${(x + spread[i]).toFixed(1)} ${(13.500 - n * 9.500).toFixed(1)}` })); });
  svg.append(mk("path", { d: thumb > 1 ? "M8 15 4.500 12.500 4.500 6" : thumb > 0 ? `M8 16.500 ${(8 - thumb * 5).toFixed(1)} ${(16.500 - thumb * 4).toFixed(1)}` : "M8 16.500h5" }));
  return svg;
}


export const FINGERS = ["Thumb", "Index", "Middle", "Ring", "Pinky"], FINGER = /^(Thumb|Index|Middle|Ring|Pinky)_0([1-3])_([LR])$/;

// bones: the names she has; label(name); pick(name) runs on a press; words: { joints, right, left }.
// Returns { el, paint(picked, changed) }: the joint picked, and changed(name) for the ones to tint.
export function createFigure({ bones, label, pick, words = {} }) {
  const has = new Set(bones), svg = mk("svg", { viewBox: "2 0 116 184", role: "group", "aria-label": words.joints ?? "Joints" }), parts = [];
  // Ears, only so she's an uma.
  svg.append(mk("path", { d: "M47.500 11C44 5 44.500 1 46.500 .8 50 1 53 4 54.500 7.500M72.500 11C76 5 75.500 1 73.500 .8 70 1 67 4 65.500 7.500", fill: "none", stroke: "var(--edge-on)", "stroke-width": 1.8, "stroke-linecap": "round" }));
  const add = (name, d, flip) => {
    if (!has.has(name)) return;
    const p = mk("path", { d, class: "part", tabindex: 0, role: "button", "aria-label": label(name), ...(flip ? { transform: "matrix(-1 0 0 1 120 0)" } : {}) }), t = mk("title", {});
    t.textContent = label(name);
    p.append(t);
    p.addEventListener("click", () => pick(name));
    p.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); pick(name); } });
    parts.push([name, p]);
    svg.append(p);
  };
  for (const [n, d] of MIDDLE) add(n, has.has("Spine") ? d : NO_SPINE[n] ?? d);
  for (const [n, d] of SIDE) { add(`${n}_R`, d); add(`${n}_L`, d, true); }
  for (const [x, t] of [[10, words.right ?? "R"], [110, words.left ?? "L"]]) { const el = mk("text", { x, y: 60 }); el.textContent = t; svg.append(el); }
  return {
    el: svg,
    paint(picked, changed) {
      const m = FINGER.exec(picked ?? ""), now = m ? `Wrist_${m[3]}` : picked;
      for (const [n, p] of parts) p.setAttribute("class", `part ${n === now ? "on" : changed(n) ? "keyed" : ""}`);
    },
  };
}
