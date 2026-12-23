// "Dance from a video" and "Pose from a picture" for Free mode: the tracker's window (capture-ui.js) with just enough of
// Studio behind it to show one uma. Free mode opens this page in a frame over its stage and is told what came of it:
//   in the address: ?kind=move|pose & uma=mini:<outfit> or tall:<outfit> & name=<uma>
//   told: { umadleCapture: "ready" } | { umadleCapture: "done", move: { id, name } | pose: { tall, bones } | null } | { umadleCapture: "failed" }
import { t } from "../i18n.js?v=6fc0c3b1"; // first: it puts whatever's shown into the visitor's language
import * as THREE from "three";
import { createAudio } from "./audio.js?v=673caf60";
import { createCapture } from "./capture-ui.js?v=20513345";
import { createDoc } from "./doc.js?v=a2feeced";
import { createEngine } from "./engine.js?v=c25143db";
import { newObject, newProject, readModel } from "./model.js?v=28ee42dd";
import { createPosing } from "./posing.js?v=9344b71a";

const tell = msg => parent.postMessage(msg, location.origin), asked = new URLSearchParams(location.search);
async function start() {
  const canvas = document.getElementById("screen"), doc = createDoc(), notice = text => console.warn(text);
  const small = matchMedia("(max-width: 760px), (pointer: coarse) and (max-height: 520px)"), dress = () => document.documentElement.classList.toggle("phone", small.matches);
  dress(); small.addEventListener("change", dress);
  const model = asked.get("uma"), still = asked.get("kind") === "pose";
  if (!readModel(model)) throw new Error("No uma");
  const project = newProject({ name: "Capture" }), uma = newObject("uma", (asked.get("name") || "Uma").slice(0, 60), { model });
  project.objects.push(uma);
  const audio = createAudio({ doc, notice, onLoaded() {} }), engine = await createEngine({ canvas, doc, audio, notice, onLoading() {} });
  doc.open(project);
  doc.select({ ids: [uma.id] });
  const posing = createPosing({ doc, engine });
  // Her, on the window's own canvas (as viewport.js does).
  function alone(target, id, camera, dt, paper) {
    const k = Math.min(1, 1400 / target.width, 1400 / target.height), w = Math.max(2, Math.floor(target.width * k)), hgt = Math.max(2, Math.floor(target.height * k));
    if (canvas.width < w || canvas.height < hgt) engine.renderer.setSize(Math.max(canvas.width, w), Math.max(canvas.height, hgt), false);
    engine.update(doc.time, { dt });
    engine.juke.group.visible = engine.notes.group.visible = false;
    engine.draw({ key: "alone", camera, w, h: hgt, bare: paper });
    engine.copyTo(target, w, hgt);
  }
  let said = false;
  const S = { doc, engine, posing, audio, player: { pause() {} }, actions: {}, viewport: { hold() {}, alone },
    give(result) { if (said) return; said = true; tell({ umadleCapture: "done", ...result }); } };
  const window1 = createCapture(S);
  window1.open(null, { still });
  tell({ umadleCapture: "ready" });
}
start().catch(e => { console.error(e); tell({ umadleCapture: "failed" }); });
