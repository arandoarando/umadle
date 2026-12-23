// Camera keyframes (Camera → Camera motion → Keyframes): saved views the camera glides between, round
// and round. Each view keeps its zoom and FOV, and how long the move to the next one takes. pathSampler()
// is a pure function of the time, so the page and video.js put the camera in the same place.
import * as THREE from "three";

export const PATH_MAX = 24, PATH_SECONDS = 3;
const MIN_SECONDS = 0.1, MAX_SECONDS = 120, MAX_REACH = 1000;
const NUMBERS = 8; // position (3), target (3), fov, zoom
const { clamp } = THREE.MathUtils;
const r3 = n => Math.round(n * 1000) / 1000;
const readSeconds = (n, fallback) => Number.isFinite(n) ? clamp(Math.round(n * 100) / 100, MIN_SECONDS, MAX_SECONDS) : fallback;

// As it's saved and shared: [default seconds, [px, py, pz, tx, ty, tz, fov, zoom, seconds?], ...], a row's own
// seconds left out when they're the default. Anything else is dropped. (22 December's first version had no
// default, and rows that began with a time in the song.)
export function readCameraPath(saved) {
  if (!Array.isArray(saved)) return { seconds: PATH_SECONDS, keys: [] };
  const seconds = readSeconds(saved[0], PATH_SECONDS), first = !Number.isFinite(saved[0]);
  const keys = saved.filter(Array.isArray).map(row => first ? row.slice(1, NUMBERS + 1) : row)
    .filter(row => row.length >= NUMBERS && row.slice(0, NUMBERS).every(Number.isFinite) && row.slice(0, 6).every(n => Math.abs(n) <= MAX_REACH))
    .slice(0, PATH_MAX)
    .map(row => ({ position: row.slice(0, 3), target: row.slice(3, 6), fov: clamp(row[6], 10, 100), zoom: clamp(row[7], 0.5, 3), seconds: readSeconds(row[NUMBERS], seconds) }));
  return { seconds, keys };
}
export const packCameraPath = (keys, seconds) => keys.length || seconds !== PATH_SECONDS
  ? [seconds, ...keys.map(k => [...k.position, ...k.target, k.fov, k.zoom, ...(k.seconds === seconds ? [] : [k.seconds])].map(r3))] : [];

const sph = new THREE.Spherical(), offset = new THREE.Vector3(), centre = new THREE.Vector3();
const TURN = 5;

// (moves, out) => out: where the camera is that many moves in (1.5: halfway from the second view to the
// third), the last view leading back to the first. out = { position, target (Vector3s), fov, zoom }.
// sampler.after(moves, seconds) is how many moves in it is that much later. null with fewer than two views.
export function pathSampler(keys) {
  const n = keys.length;
  if (n < 2) return null;
  // The camera is a turn, tilt and distance around its target, so going from front to back swings
  // round her instead of through her.
  const turns = [];
  const rows = keys.map(k => {
    sph.setFromVector3(offset.fromArray(k.position).sub(centre.fromArray(k.target)));
    turns.push(Math.sin(sph.phi) < 1e-3 ? null : sph.theta); // straight above: no turn of its own
    return [...k.target, Math.log(Math.max(1e-3, sph.radius)), sph.phi, 0, k.fov, Math.log(k.zoom)];
  });
  let turn = turns.find(a => a !== null) ?? 0;
  rows.forEach((row, i) => { row[TURN] = turn = turns[i] ?? turn; });
  const steps = rows.map((row, i) => rows[(i + 1) % n].map((to, c) => {
    const d = to - row[c];
    return c === TURN ? Math.atan2(Math.sin(d), Math.cos(d)) : d; // the short way round
  }));
  if (n === 2) steps[1][TURN] = -steps[0][TURN]; // there and back, also from front to back
  // The slope at each view, for a smooth curve that never overshoots one (monotone cubic): it runs
  // straight on through a view on the way, and eases in and out where it turns back.
  const times = keys.map(k => k.seconds), total = times.reduce((a, b) => a + b);
  const slopes = rows.map((_, i) => steps[i].map((step, c) => {
    const before = (i + n - 1) % n, h0 = times[before], h1 = times[i], a = steps[before][c] / h0, b = step / h1;
    return a * b > 0 ? 3 * (h0 + h1) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b) : 0; // per second
  }));
  const v = new Array(NUMBERS);
  const sample = (moves, out) => {
    const at = ((moves % n) + n) % n, i = Math.min(n - 1, Math.floor(at)), next = (i + 1) % n;
    const s = at - i, s2 = s * s, s3 = s2 * s;
    for (let c = 0; c < NUMBERS; c++)
      v[c] = rows[i][c] + (3 * s2 - 2 * s3) * steps[i][c] + ((s3 - 2 * s2 + s) * slopes[i][c] + (s3 - s2) * slopes[next][c]) * times[i];
    out.target.set(v[0], v[1], v[2]);
    sph.set(Math.exp(v[3]), v[4], v[5]).makeSafe();
    out.position.setFromSpherical(sph).add(out.target);
    out.fov = v[6];
    out.zoom = Math.exp(v[7]);
    return out;
  };
  sample.after = (moves, seconds) => {
    const at = ((moves % n) + n) % n;
    let i = Math.min(n - 1, Math.floor(at)), into = (at - i) * times[i] + seconds % total;
    while (into >= times[i]) { into -= times[i]; i = (i + 1) % n; }
    return i + into / times[i];
  };
  return sample;
}
export const pathView = () => ({ position: new THREE.Vector3(), target: new THREE.Vector3(), fov: 30, zoom: 1 });

// The Keyframes box under Camera motion: Add position, Play, the time new views start with, and a row for each view.
//   view() the camera as { position, target, fov, zoom } (arrays); go(key) puts it there;
//   onPlaying(on) the path takes the camera over, or lets it go
export function createCameraPath(root, { view, go, onPlaying, t }) {
  const add = root.querySelector("[data-add]"), play = root.querySelector("[data-play]");
  const time = root.querySelector(".path-time"), slider = time.querySelector("input"), timeOut = time.querySelector("output");
  const list = root.querySelector("ol"), template = root.querySelector("template");
  let keys = [], seconds = PATH_SECONDS, playing = false, sampler = null;

  function setPlaying(on) {
    on = !!on && !!sampler;
    if (on === playing) return;
    playing = on;
    paintPlay();
    onPlaying(on);
  }
  function paintPlay() {
    play.disabled = !sampler;
    play.setAttribute("aria-pressed", String(playing));
    play.querySelector("span").textContent = t(playing ? "Stop" : "Play");
    play.title = t(playing ? "Let go of the camera" : "Move the camera through the keyframes");
  }
  function paintTime() {
    slider.value = seconds;
    timeOut.value = `${seconds}s`;
  }
  function changed() {
    sampler = pathSampler(keys);
    if (!sampler) setPlaying(false);
    paint();
  }
  function paint() {
    list.replaceChildren(...keys.map((key, i) => {
      const row = template.content.firstElementChild.cloneNode(true), open = row.querySelector("[data-go]");
      row.querySelector("b").textContent = i + 1;
      open.querySelector("span").textContent = `${Math.round(key.fov)}° · ${key.zoom.toFixed(1)}×`;
      open.onclick = () => { setPlaying(false); go(key); };
      const own = row.querySelector("input");
      own.value = key.seconds;
      own.onchange = () => { // (no repaint: Tab goes on to the next box)
        key.seconds = own.value.trim() ? readSeconds(own.valueAsNumber, key.seconds) : seconds; // emptied: the default
        own.value = key.seconds;
        sampler = pathSampler(keys);
      };
      row.querySelector("[data-replace]").onclick = () => { Object.assign(key, view()); changed(); list.children[i].querySelector("[data-replace]").focus(); };
      row.querySelector("[data-remove]").onclick = () => {
        keys.splice(i, 1);
        changed();
        (list.children[Math.min(i, keys.length - 1)]?.querySelector("[data-remove]") ?? add).focus();
      };
      return row;
    }));
    list.hidden = !keys.length;
    add.disabled = keys.length >= PATH_MAX;
    paintPlay();
    paintTime();
  }
  add.onclick = () => {
    if (keys.length >= PATH_MAX) return;
    keys.push({ ...view(), seconds });
    changed();
    list.lastElementChild.scrollIntoView({ block: "nearest" });
  };
  play.onclick = () => setPlaying(!playing);
  slider.oninput = () => { seconds = slider.valueAsNumber; paintTime(); };
  paint();

  return {
    get keys() { return keys; },
    get rows() { return packCameraPath(keys, seconds); },
    get playing() { return playing; },
    get sampler() { return sampler; },
    setPlaying,
    set(saved) {
      ({ keys, seconds } = readCameraPath(saved));
      changed();
    },
  };
}
