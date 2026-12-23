// The panel while an uma's being posed: a figure to pick a joint from, that joint's turn, the pose's own tools, hand
// shapes, and pictures of poses to start from. It stands in for the usual properties until Done.
import { emoteThumb } from "../emote-picker.js?v=ea27c39e";
import { FINGER as finger, FINGERS, createFigure, handIcon } from "../pose-figure.js?v=f75db5b3";
import { HAND_SHAPES, boneLabel } from "./posing.js?v=9344b71a";
import { lineOf } from "./model.js?v=28ee42dd";
import { setSetting, settings } from "./store.js?v=e3dfaa0a";
import { flagField, h, icon, iconButton, numField, promptBox, timecode, toast, toolButton } from "./util.js?v=aacc31de";

export function createPosePanel({ doc, posing, commands, lists, faceOf }) {
  let side = null, from = "emotes", used = null, at = 30; // which hand; which pictures; the emote last used, and how far into it

  function figure() {
    const fig = createFigure({ bones: posing.bones(), label: boneLabel, pick: name => { posing.bone = posing.bone === name ? null : name; } });
    return { el: h("div.figure", fig.el), paint: () => { const keyed = posing.keyNow()?.bones ?? {}; fig.paint(posing.bone, n => !!keyed[n]); } };
  }

  return function panel(o, syncs) {
    const bone = posing.bone, clip = posing.clipNow(), key = posing.keyNow(), fps = doc.project.settings.fps, fig = figure();
    syncs.push(fig.paint);
    const jump = by => { const t = posing.keyBy(by); if (t !== null) doc.setTime(t); };
    const prev = iconButton("prev", "Previous pose keyframe", () => jump(-1)), next = iconButton("next", "Next pose keyframe", () => jump(1));
    syncs.push(() => { prev.disabled = posing.keyBy(-1) === null; next.disabled = posing.keyBy(1) === null; });

    // The joint: a handle to drag in the picture, or numbers.
    const detail = [];
    if (bone) {
      const m = finger.exec(bone), hand = m?.[3] ?? /^Wrist_([LR])$/.exec(bone)?.[1];
      const fields = posing.turns(bone, o).map(({ axis, label }, i) => { const f = numField({ value: posing.euler(bone, o)[i], min: -360, max: 360, step: 1, unit: "°", label, onInput: (v, final) => { const e = posing.euler(bone); e[i] = v; posing.setEuler(bone, e, final); } }); f.row = h("div.turn", { data: { axis } }, h("span", label), f.el); return f; }), end = /^(Shoulder|Arm|Elbow|Thigh|Knee)_([LR])$/.exec(bone);
      syncs.push(() => { if (posing.bone !== bone || !posing.rigNow()) return; const e = posing.euler(bone); fields.forEach((f, i) => { if (!f.busy) f.value = e[i]; }); });
      detail.push(h("h3", boneLabel(bone)));
      if (posing.canMove(bone)) detail.push(h("div.seg", [["translate", "move", "Move"], ["rotate", "rotate", "Rotate"]].map(([id, ic, label]) => { const b = h("button", { type: "button", onclick: () => commands.run(`tool-${id}`) }, icon(ic, 14), label); syncs.push(() => b.setAttribute("aria-pressed", String((id === "translate") === !!commands.C["tool-translate"].checked()))); return b; })));
      if (end) { const leg = /^(Thigh|Knee)$/.test(end[1]), to = `${leg ? "Ankle" : "Wrist"}_${end[2]}`; detail.push(h("button.btn.small.wide", { type: "button", onclick: () => { posing.bone = to; } }, icon(leg ? "foot" : "hand", 14), leg ? "Drag foot" : "Drag hand")); }
      detail.push(...fields.map(f => f.row));
      if (hand && posing.bones().includes(`Index_01_${hand}`)) detail.push(h("div.fingers", FINGERS.map((f, i) => h("button", { type: "button", title: boneLabel(`${f}_01_${hand}`).replace(/, joint 1$/, ""), "aria-pressed": String(m?.[1] === f), onclick: () => { posing.bone = m?.[1] === f ? `${f}_0${+m[2] % 3 + 1}_${hand}` : `${f}_01_${hand}`; } }, m?.[1] === f ? `${m[2]}/3` : ["Th", "In", "Mi", "Ri", "Li"][i]))));
      detail.push(h("button.btn.small.wide", { type: "button", onclick: () => posing.reset(bone) }, icon("reset", 14), "Reset joint"));
    } else detail.push(h("h3", "Pick a joint"), h("button.btn.small.wide", { type: "button", onclick: () => { posing.bone = "Hip"; commands.run("tool-translate"); } }, icon("move", 14), "Move body"));

    const tools = h("div.tools", { style: { gridTemplateColumns: "repeat(4, 1fr)" } },
      toolButton("mirror", "Mirror", () => posing.flip()), toolButton("toRight", "To right", () => posing.copySide("L"), { title: "Copy left side to right" }), toolButton("toLeft", "To left", () => posing.copySide("R"), { title: "Copy right side to left" }), toolButton("reset", "Reset", () => posing.reset(), { title: "Clear pose and return to animation" }),
      toolButton("copy", "Copy", () => { if (posing.copy()) { commands.say("Pose copied.", { ms: 1400 }); doc.emit("pose"); } }), toolButton("paste", "Paste", () => posing.paste(), { disabled: !posing.canPaste }), toolButton("bookmark", "Save", () => save(o)), toolButton("folder", "All poses", () => commands.run("add-pose"), { title: "Saved poses in the library" }));
    const picture = h("button.btn.small.wide.from-picture", { type: "button", data: { tip: "command.pose-picture" }, onclick: () => commands.run("pose-picture") }, icon("image", 15), "Pose from a picture");

    const tall = posing.rigNow()?.tall, sides = h("div.seg", [["R", "Right"], [null, "Both"], ["L", "Left"]].map(([id, label]) => h("button", { type: "button", "aria-pressed": String(side === id), onclick: () => { side = id; doc.emit("pose"); } }, label)));
    const shapes = HAND_SHAPES.filter(s => !s.tall || tall), hands = h("div.tools.snug", { style: { gridTemplateColumns: `repeat(${shapes.length}, minmax(0, 1fr))` } }, shapes.map(s => h("button.tool", { type: "button", title: s.label, onclick: () => posing.hand(s, side ?? undefined) }, h("span.ico", handIcon(s.id)), h("span", { relaxed: "Relaxed", open: "Open", fist: "Fist", point: "Point", peace: "Peace", "thumbs-up": "Thumb" }[s.id] ?? s.label))));

    // Poses to start from: any emote, part-way through, or one that was saved.
    const saved = posing.saved(), strip = h("div.filmstrip"), slider = numField({ value: at, min: 0, max: 100, step: 1, unit: "%", slider: true, label: "Emote progress", onInput: (v, final) => { at = v; if (used) posing.fromEmote(used, at / 100, final).then(() => { if (final) doc.commit("Use an emote's pose"); }); } });
    const cell = (img, name, run, on) => h("button", { type: "button", title: name, "aria-pressed": String(!!on), onclick: run }, img ? h("img", { src: img, alt: "", loading: "lazy", onerror: e => e.target.replaceWith(h("span.none", icon("pose", 18))) }) : h("span.none", icon("pose", 18)), h("span", name));
    strip.append(...from === "saved" ? saved.map(p => cell(p.thumb, p.name || "Pose", () => posing.usePose(p))) : (lists.emote?.list ?? []).map(e => cell(emoteThumb(e.id), e.name, () => { used = e; for (const b of strip.children) b.setAttribute("aria-pressed", String(b.title === e.name)); far.hidden = false; posing.fromEmote(e, at / 100); }, used === e)));
    if (from === "saved" && !saved.length) strip.replaceChildren(h("p.note", { style: { width: "14rem" } }, "Saved poses appear here and in Free mode."));
    strip.addEventListener("wheel", e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { strip.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    const far = h("div.row", { hidden: !used || from !== "emotes", style: { gridTemplateColumns: "auto 1fr" } }, h("span.row-label", "Progress"), h("div.row-ctl", slider.el));
    const kinds = h("div.seg", [["emotes", "Emotes"], ["saved", "Saved"]].map(([id, label]) => h("button", { type: "button", "aria-pressed": String(from === id), onclick: () => { from = id; doc.emit("pose"); } }, label)));

    const opt = (k, label, ic) => flagField({ value: settings[k], label, ic, onInput: v => { setSetting(k, v); doc.emit("pose"); } }).el;
    setTimeout(() => strip.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "center" }));
    return h("div.pose-panel", { style: { "--plate": lineOf(o.plate) } },
      h("div.pose-top", h("span.plate", faceOf(o)), h("div", h("b", o.name), h("small", key ? `Keyframe at ${timecode(doc.time, fps)}` : clip ? "Between keyframes" : "No pose here yet")), h("button.btn.small.primary", { type: "button", onclick: () => { posing.on = false; } }, "Done")),
      h("div.card", h("div.pose-body", fig.el, h("div.pose-bone", detail)), h("div.pose-keys", prev, h("button.btn.small", { type: "button", class: key ? "set" : "", onclick: () => key ? posing.dropKey() : posing.addKey() }, icon(key ? "keyOn" : "key", 14), key ? "Remove keyframe" : "Add keyframe"), next)),
      h("div.card", h("div.sub", { style: { marginTop: 0 } }, "Pose"), tools, picture),
      h("div.card", h("div.sub", { style: { marginTop: 0 } }, "Hands", sides), hands),
      h("div.card", h("div.sub", { style: { marginTop: 0 } }, "Start from", kinds), strip, far),
      h("div.flags", opt("ghosts", "Show nearby poses", "ghost"), opt("poseWhole", "Keyframe whole body", "body"), opt("poseLimits", "Joint limits", "limit"), opt("fingers", "Always show fingers", "hand")));
  };
  async function save(o) {
    const name = await promptBox({ title: "Save this pose", label: "Name", value: `Pose ${posing.saved().length + 1}`, ok: "Save" });
    if (!name) return;
    if (posing.savePose(name, commands.portrait(o.id))) { from = "saved"; toast(`Saved ${name}.`); doc.emit("pose"); } else toast("This browser is out of space for poses.", { tone: "bad" });
  }
}
