// Photo mode: the buttons give way to a small bar (freeze, crop, the umadle.me tag, the shutter, close),
// the camera turns free (drag to turn, scroll or pinch to zoom, right-drag to pan), and the shutter
// saves the stage as a PNG, rendered again at up to 4K rather than grabbed at screen size. With a
// Crop shape picked, a frame shows what's kept and only that is saved. With Transparent on, the stage
// gives way to a checkerboard and the PNG has no background.
// Opened from Photo in free mode's buttons and beside a daily roll's share buttons; Esc or the
// close button leaves, putting the camera back the way it was.
//
// Uses from the page: camera, controls, freeCamera, setFreeCamera, setClean, isClean, renderer,
// renderStage, backdropsUpdate, curUma, downloadBlob, frozen (the render loop's photoState),
// store, stored, plural, t (strings, for the Japanese option), background (what stands in for the stage).
import { CanvasTexture, Color, NearestFilter, SRGBColorSpace, Vector2 } from "three";
import { keyOf } from "./keys.js?v=887c564c";

const MAX_EDGE = 3840; // the photo's long side, at most
const TAG_KEY = "uma-photo-tag", CROP_KEY = "uma-photo-crop", CLEAR_KEY = "uma-photo-clear";
const CROPS = ["1:1", "9:16", "16:9", "4:5", "5:4", "3:4", "4:3"];
// The biggest middle part of w × h in that shape: exactly it when `whole` (pixels), else to the fraction.
function cropOf(shape, w, h, whole = false) {
  if (!shape) return { x: 0, y: 0, w, h };
  const [a, b] = shape.split(":").map(Number);
  let k = Math.min(w / a, h / b);
  if (whole) k = Math.max(1, Math.floor(k));
  const at = n => whole ? Math.floor(n) : n;
  return { x: at((w - k * a) / 2), y: at((h - k * b) / 2), w: k * a, h: k * b };
}

// The same picture drawn over black and over white, as one with the see-through parts worked out: a
// pixel that's equally itself on both is solid, one that takes the background's colour is clear. (The
// page's canvas has no transparency of its own, and glows come out right this way too.)
function cutOut(black, white) {
  const b = black.data, w = white.data;
  for (let i = 0; i < b.length; i += 4) {
    let a = 255 - Math.min(w[i] - b[i], w[i + 1] - b[i + 1], w[i + 2] - b[i + 2]);
    a = a < 4 ? 0 : a > 251 ? 255 : a; // (some privacy browsers nudge pixels they hand over)
    if (a > 0 && a < 255) for (let c = i; c < i + 3; c++) b[c] = Math.min(255, Math.round(b[c] * 255 / a));
    b[i + 3] = a;
  }
  return black;
}
function checkerboard(w, h, dark) {
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
  const g = canvas.getContext("2d"), size = 14;
  g.fillStyle = dark ? "#2b2830" : "#ffffff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = dark ? "#3a3641" : "#e4e1e8";
  for (let y = 0; y * size < canvas.height; y++) for (let x = y % 2; x * size < canvas.width; x += 2) g.fillRect(x * size, y * size, size, size);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = texture.magFilter = NearestFilter;
  texture.generateMipmaps = false;
  return texture;
}

export function createPhoto(app) {
  const root = document.getElementById("photo");
  const bar = root.querySelector(".photo-bar"), flash = root.querySelector(".photo-flash"), tip = root.querySelector(".photo-tip");
  const freezeBtn = bar.querySelector('[data-photo="freeze"]'), tagBtn = bar.querySelector('[data-photo="tag"]');
  const shutter = bar.querySelector('[data-photo="snap"]'), closeBtn = bar.querySelector('[data-photo="close"]');
  const frame = root.querySelector(".photo-frame"), crops = root.querySelector(".photo-crops"), cropBtn = bar.querySelector('[data-photo="crop"]');
  let crop = CROPS.includes(app.stored(CROP_KEY)) ? app.stored(CROP_KEY) : "";
  let on = false, hadFreeCamera = false, saving = false, opener = null;
  let tag = app.stored(TAG_KEY) !== "0";
  const clearBtn = bar.querySelector('[data-photo="clear"]');
  let clear = app.stored(CLEAR_KEY) === "1", checker = null;
  // While Transparent's on, the page draws the checkerboard behind them instead of the stage.
  function showClear() {
    clearBtn.setAttribute("aria-pressed", String(clear));
    checker?.dispose();
    checker = null;
    if (on && clear) {
      const { clientWidth, clientHeight } = app.renderer.domElement;
      checker = checkerboard(clientWidth, clientHeight, document.documentElement.dataset.theme === "dark");
    }
    app.background = checker;
  }

  function paint() {
    freezeBtn.setAttribute("aria-pressed", app.frozen.frozen);
    freezeBtn.querySelector("span").textContent = app.t(app.frozen.frozen ? "Play" : "Freeze");
    freezeBtn.title = app.t(app.frozen.frozen ? "Let the dance carry on" : "Hold the dance on this moment");
    tagBtn.setAttribute("aria-checked", tag);
    cropBtn.querySelector("span").textContent = crop || app.t("Crop");
    cropBtn.classList.toggle("on", !!crop);
    for (const b of crops.children) b.setAttribute("aria-pressed", String(b.dataset.crop === crop));
    placeFrame();
  }
  // The frame over the stage: just what the photo keeps.
  function placeFrame() {
    frame.hidden = !crop;
    if (!crop) return;
    const r = app.renderer.domElement.getBoundingClientRect(), c = cropOf(crop, r.width, r.height);
    Object.assign(frame.style, { left: `${r.left + c.x}px`, top: `${r.top + c.y}px`, width: `${c.w}px`, height: `${c.h}px` });
  }
  new ResizeObserver(() => { if (on) { placeFrame(); showClear(); } }).observe(app.renderer.domElement);
  for (const shape of ["", ...CROPS]) {
    const b = Object.assign(document.createElement("button"), { type: "button" });
    b.dataset.crop = shape;
    const [w, h] = (shape || "4:3").split(":").map(Number), k = 18 / Math.max(w, h);
    const box = document.createElement("i"), label = document.createElement("span");
    Object.assign(box.style, { width: `${w * k}px`, height: `${h * k}px` });
    label.textContent = shape || app.t("Off");
    b.append(box, label);
    b.onclick = () => {
      crop = shape;
      app.store(CROP_KEY, crop);
      openCrops(false);
      paint();
    };
    crops.append(b);
  }
  function openCrops(open) {
    if (!open && crops.contains(document.activeElement)) cropBtn.focus({ preventScroll: true });
    crops.hidden = !open;
    cropBtn.setAttribute("aria-expanded", String(open));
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
    showClear();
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
    openCrops(false);
    setFrozen(false);
    showClear();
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
    // (A crop keeps only part of it, so it's drawn as big as goes.)
    const scale = Math.max(ratio, Math.min(limit / Math.max(size.x, size.y), crop ? Infinity : Math.max(2, ratio * 2)));
    renderer.setPixelRatio(scale);
    renderer.setSize(size.x, size.y, false);
    let blob;
    try {
      app.backdropsUpdate();
      app.refreshCustomBackdrop?.();
      if (clear) app.background = new Color("#000000");
      app.renderStage();
      // The drawing is still there until this task ends, so it's copied out straight away.
      const { x, y, w, h } = cropOf(crop, renderer.domElement.width, renderer.domElement.height, true);
      const out = Object.assign(document.createElement("canvas"), { width: w, height: h });
      const g = out.getContext("2d", { willReadFrequently: clear });
      g.drawImage(renderer.domElement, x, y, w, h, 0, 0, w, h);
      if (clear) {
        const black = g.getImageData(0, 0, w, h);
        app.background = new Color("#ffffff");
        app.renderStage();
        g.drawImage(renderer.domElement, x, y, w, h, 0, 0, w, h);
        g.putImageData(cutOut(black, g.getImageData(0, 0, w, h)), 0, 0);
      }
      if (tag) drawTag(g, w, h);
      blob = await new Promise(r => out.toBlob(r, "image/png"));
    } finally {
      app.background = checker;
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
      window.track?.("photo");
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
  clearBtn.onclick = () => {
    clear = !clear;
    app.store(CLEAR_KEY, clear ? "1" : "0");
    showClear();
  };
  cropBtn.onclick = () => openCrops(crops.hidden);
  addEventListener("pointerdown", e => { if (!crops.hidden && !crops.contains(e.target) && !cropBtn.contains(e.target)) openCrops(false); }, true);
  shutter.onclick = snap;
  closeBtn.onclick = exit;
  for (const b of document.querySelectorAll("[data-open-photo]")) b.onclick = enter;
  addEventListener("keydown", e => {
    if (!on || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") { e.stopImmediatePropagation(); crops.hidden ? exit() : openCrops(false); }
    else if ((e.key === " " || e.key === "Enter") && !e.target.closest?.("button")) { e.preventDefault(); snap(); }
    else if (keyOf(e) === "f") setFrozen(!app.frozen.frozen);
  }, true);

  return { enter, exit, get on() { return on; } };
}
