// Photo mode: the buttons give way to a small bar (freeze, the umadle.me tag, the shutter, close),
// the camera turns free (drag to turn, scroll or pinch to zoom, right-drag to pan), and the shutter
// saves the stage as a PNG, rendered again at up to 4K rather than grabbed at screen size.
// Opened from Photo in free mode's buttons and beside a daily roll's share buttons; Esc or the
// close button leaves, putting the camera back the way it was.
//
// Uses from the page: camera, controls, freeCamera, setFreeCamera, setClean, isClean, renderer,
// renderStage, backdropsUpdate, curUma, downloadBlob, frozen (the render loop's photoState),
// store, stored, plural, t (strings, for the Japanese option).
import { Vector2 } from "three";

const MAX_EDGE = 3840; // the photo's long side, at most
const TAG_KEY = "uma-photo-tag";

export function createPhoto(app) {
  const root = document.getElementById("photo");
  const bar = root.querySelector(".photo-bar"), flash = root.querySelector(".photo-flash"), tip = root.querySelector(".photo-tip");
  const freezeBtn = bar.querySelector('[data-photo="freeze"]'), tagBtn = bar.querySelector('[data-photo="tag"]');
  const shutter = bar.querySelector('[data-photo="snap"]'), closeBtn = bar.querySelector('[data-photo="close"]');
  let on = false, hadFreeCamera = false, saving = false, opener = null;
  let tag = app.stored(TAG_KEY) !== "0";

  function paint() {
    freezeBtn.setAttribute("aria-pressed", app.frozen.frozen);
    freezeBtn.querySelector("span").textContent = app.t(app.frozen.frozen ? "Play" : "Freeze");
    freezeBtn.title = app.t(app.frozen.frozen ? "Let the dance carry on" : "Hold the dance on this moment");
    tagBtn.setAttribute("aria-checked", tag);
  }
  function setFrozen(v) {
    app.frozen.frozen = v;
    paint();
  }

  function enter() {
    if (on) return;
    on = true;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    hadFreeCamera = app.freeCamera;
    app.setFreeCamera(true);
    app.setClean(true, true);
    document.body.classList.add("photo");
    root.hidden = false;
    paint();
    tip.textContent = app.t(matchMedia("(pointer: coarse)").matches
      ? "Drag to turn, pinch to zoom, two fingers to move"
      : "Drag to turn, scroll to zoom, right-drag to move · Esc to leave");
    tip.getAnimations().forEach(a => a.cancel());
    tip.animate([{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], { duration: 4500, fill: "forwards" });
    shutter.focus({ preventScroll: true });
  }
  function exit() {
    if (!on) return;
    on = false;
    setFrozen(false);
    document.body.classList.remove("photo");
    root.hidden = true;
    app.setFreeCamera(hadFreeCamera);
    if (app.isClean()) app.setClean(false);
    const back = opener;
    opener = null;
    if (back?.isConnected && back.getClientRects().length) back.focus({ preventScroll: true });
  }

  // The stage drawn again at a higher resolution, then put back as it was.
  async function capture() {
    const { renderer } = app;
    const size = renderer.getSize(new Vector2()), ratio = renderer.getPixelRatio();
    const gl = renderer.getContext();
    const limit = Math.min(MAX_EDGE, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), renderer.capabilities.maxTextureSize);
    const scale = Math.max(ratio, Math.min(limit / Math.max(size.x, size.y), Math.max(2, ratio * 2)));
    renderer.setPixelRatio(scale);
    renderer.setSize(size.x, size.y, false);
    let blob;
    try {
      app.backdropsUpdate();
      app.refreshCustomBackdrop?.();
      app.renderStage();
      // The drawing is still there until this task ends, so it's copied out straight away.
      const w = renderer.domElement.width, h = renderer.domElement.height;
      const out = Object.assign(document.createElement("canvas"), { width: w, height: h });
      const g = out.getContext("2d");
      g.drawImage(renderer.domElement, 0, 0);
      if (tag) drawTag(g, w, h);
      blob = await new Promise(r => out.toBlob(r, "image/png"));
    } finally {
      renderer.setPixelRatio(ratio);
      renderer.setSize(size.x, size.y, false);
      app.refreshCustomBackdrop?.();
      app.renderStage();
    }
    return blob;
  }
  // A small "umadle.me" in the bottom-right corner.
  function drawTag(g, w, h) {
    const px = Math.round(Math.min(w, h) * 0.034), pad = Math.round(px * 0.9);
    g.save();
    g.font = `800 ${px}px UmadleDisplay, system-ui, sans-serif`;
    g.textAlign = "right";
    g.textBaseline = "alphabetic";
    g.shadowColor = "rgba(120, 20, 70, .45)";
    g.shadowBlur = px * 0.35;
    g.shadowOffsetY = px * 0.06;
    g.fillStyle = "rgba(255, 255, 255, .92)";
    g.fillText("umadle.me", w - pad, h - pad);
    g.restore();
  }

  async function snap() {
    if (saving) return;
    saving = true;
    shutter.disabled = true;
    flash.getAnimations().forEach(a => a.cancel());
    if (!document.documentElement.classList.contains("reduce-motion"))
      flash.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 420, easing: "ease-out" });
    try {
      const blob = await capture();
      if (!blob) throw new Error("No picture came out");
      const who = String([app.curUma].flat().filter(Boolean)[0] ?? "").replace(/^\d+\s+/, ""); // outfit names lead with their id
      const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-");
      const name = `Umadle photo${who ? ` - ${who}` : ""} ${stamp}.png`.replace(/[\\/:*?"<>|]/g, "");
      // Phones get the share sheet (so it can go to Photos); elsewhere it's a download.
      const file = new File([blob], name, { type: "image/png" });
      if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); }
        catch (err) { if (err.name !== "AbortError") app.downloadBlob(blob, name); }
      } else app.downloadBlob(blob, name);
    } catch (err) {
      console.error(err);
      tip.textContent = app.t("Couldn't take the photo. Try a smaller window.");
      tip.animate([{ opacity: 1 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], { duration: 3500, fill: "forwards" });
    } finally {
      saving = false;
      shutter.disabled = false;
    }
  }

  freezeBtn.onclick = () => setFrozen(!app.frozen.frozen);
  tagBtn.onclick = () => {
    tag = !tag;
    app.store(TAG_KEY, tag ? "1" : "0");
    paint();
  };
  shutter.onclick = snap;
  closeBtn.onclick = exit;
  for (const b of document.querySelectorAll("[data-open-photo]")) b.onclick = enter;
  addEventListener("keydown", e => {
    if (!on || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") { e.stopImmediatePropagation(); exit(); }
    else if ((e.key === " " || e.key === "Enter") && !e.target.closest?.("button")) { e.preventDefault(); snap(); }
    else if (e.key === "f" || e.key === "F") setFrozen(!app.frozen.frozen);
  }, true);

  return { enter, exit, get on() { return on; } };
}
