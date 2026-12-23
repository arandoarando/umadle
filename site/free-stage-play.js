import { keyOf } from "./keys.js?v=887c564c";

const PAINT = ["#ff5376", "#ffbc42", "#49d9ca", "#b382ff"];
const KONAMI = ["arrowup", "arrowup", "arrowdown", "arrowdown", "arrowleft", "arrowright", "arrowleft", "arrowright", "b", "a"];

export function createFreeStagePlay({ button, stored, store, reducedMotion, blocked, hitJukebox, bounceJukebox, playHop, say }) {
  const layer = document.createElement("div");
  layer.id = "free-stage-play";
  layer.setAttribute("aria-hidden", "true");
  document.body.append(layer);
  const reactions = new Map();
  let throwOn = stored("uma-throw-stuff") === "1";
  let nextThrow = 0;
  let jukeTaps = 0, lastTap = 0, lastKey = 0;
  const keys = [];

  const sync = () => button.setAttribute("aria-checked", String(throwOn));
  button.onclick = () => {
    throwOn = !throwOn;
    store("uma-throw-stuff", throwOn ? "1" : "0");
    if (!throwOn) {
      layer.replaceChildren();
      reactions.clear();
    }
    sync();
  };
  sync();

  function effect(kind, x, y, color, frames, duration, done) {
    if (layer.childElementCount >= 48) return;
    const node = document.createElement("i");
    node.className = kind;
    node.style.cssText = `left:${x}px;top:${y}px;--paint:${color}`;
    layer.append(node);
    const animation = node.animate(frames, { duration, easing: "ease-out", fill: "both" });
    animation.onfinish = () => {
      if (!node.isConnected) return;
      node.remove();
      done?.();
    };
  }

  function burst(x, y, kind, palette = PAINT) {
    const quiet = reducedMotion.matches;
    const splat = kind === "paint";
    if (splat || quiet) {
      effect("paint-splat", x, y, palette[0], [
        { transform: `scale(${quiet ? 0.9 : 0.4}) rotate(-10deg)`, opacity: 0.95 },
        { transform: "scale(1) rotate(-10deg)", opacity: 0.92, offset: 0.22 },
        { opacity: 0.8, offset: 0.55 },
        { transform: "scale(1) rotate(-10deg)", opacity: 0 },
      ], 720);
    }
    if (quiet) return;
    const count = splat ? 8 : 16;
    for (let i = 0; i < count; i++) {
      const angle = (i + Math.random() * 0.6) * (2 * Math.PI / count);
      const radius = (splat ? 18 : 36) + Math.random() * (splat ? 24 : 85);
      const dx = Math.round(Math.cos(angle) * radius), dy = Math.round(Math.sin(angle) * radius);
      effect(splat ? "paint-drop" : kind, x, y, palette[i % palette.length], [
        { transform: "translate(0, 0) scale(0.55)", opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) rotate(${i * 29}deg)`, opacity: 1, offset: 0.58 },
        { transform: `translate(${dx * 1.12}px, ${dy + 30}px) rotate(${i * 36}deg) scale(0.65)`, opacity: 0 },
      ], splat ? 650 : 900);
    }
  }

  function throwPaint(e, model) {
    const now = performance.now();
    if (now < nextThrow) return;
    nextThrow = now + 230;
    const x = e.clientX, y = e.clientY;
    const color = PAINT[Math.floor(Math.random() * PAINT.length)];
    const impact = () => {
      if (!throwOn || blocked() || !model.parent || !model.visible) return;
      burst(x, y, "paint", [color, "#fff1be"]);
      if (!reducedMotion.matches) reactions.set(model, performance.now());
    };
    if (reducedMotion.matches) { impact(); return; }
    const dx = (x < innerWidth / 2 ? 1 : -1) * Math.min(90, innerWidth * 0.16);
    const dy = Math.min(145, innerHeight - y + 22);
    const height = Math.min(78, y * 0.25);
    const frames = Array.from({ length: 7 }, (_, i) => {
      const t = i / 6;
      return { transform: `translate(${dx * (1 - t)}px, ${dy * (1 - t) - 4 * height * t * (1 - t)}px) scale(${1.35 - t * 0.58})` };
    });
    effect("paint-ball", x, y, color, frames, 370, impact);
  }

  function onTap(e, best) {
    if (blocked()) return false;
    if (throwOn && best) { throwPaint(e, best.model); return true; }
    if (best || !hitJukebox(e)) return false;
    if (!reducedMotion.matches) bounceJukebox();
    playHop?.();
    const now = performance.now();
    if (now - lastTap > 1400) jukeTaps = 0;
    lastTap = now;
    if (++jukeTaps === 5) {
      jukeTaps = 0;
      burst(e.clientX, e.clientY, "stage-star", ["#ffc94b", "#ffefac", "#ffffff"]);
    }
    return false;
  }

  addEventListener("keydown", e => {
    if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey || blocked()
        || e.target.closest?.("input, select, textarea, [contenteditable]")) return;
    const now = performance.now();
    if (now - lastKey > 2400) keys.length = 0;
    lastKey = now;
    keys.push(keyOf(e));
    if (keys.length > KONAMI.length) keys.shift();
    if (KONAMI.every((key, i) => keys[i] === key)) {
      burst(innerWidth * 0.5, innerHeight * 0.42, "stage-confetti");
    } else if (keys.slice(-8).join("") === "goldship") {
      say("Gold Ship was here!");
      burst(innerWidth * 0.5, innerHeight * 0.42, "stage-star", ["#ffc94b", "#ffefac", "#ffffff"]);
    } else return;
    keys.length = 0;
  });

  function render(draw) {
    if (!reactions.size) return draw();
    const now = performance.now(), posed = [];
    for (const [model, at] of reactions) {
      const t = (now - at) / 460;
      if (t >= 1 || !model.parent || blocked() || reducedMotion.matches) {
        reactions.delete(model);
        continue;
      }
      posed.push([model, model.rotation.z]);
      model.rotation.z += Math.sin(t * 2 * Math.PI) * (1 - t) * 0.19;
    }
    try { draw(); }
    finally { for (const [model, z] of posed) model.rotation.z = z; }
  }

  return { onTap, render };
}
