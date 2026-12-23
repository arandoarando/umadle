// Moved out of index.html's main module (createDuets): the "Duets" sections and those after
// it up to "Beat sync". The page's own state comes in through `app`, whose getters (and
// setters, for its lets) read and write the page's variables, so app.uma is always the uma on stage now.
// Uses from the page: DAILY, SHARED, STAGE_CENTER, STAGE_SIZE, VIEW_DIR, controls, curUma, freeCamera, jukebox, notes, props, resize, stageFx, stored, tall, uma, umaShadow, umaX, umaZ
import * as THREE from "three";

export const MAX_UMAS = 100;
export const SAFE_UMAS = 10;

const PLACEMENT_LIMIT = 200;
const JUKE_REACH = 3; // how far (at mini scale) a dragged jukebox may go from the nearest uma
const boundCoordinate = value => Number.isFinite(value) ? THREE.MathUtils.clamp(value, -PLACEMENT_LIMIT, PLACEMENT_LIMIT) : 0;
const clampPlacement = (x, z) => ({ x: boundCoordinate(x), z: boundCoordinate(z) });

function formationRows(count, capacity, stagger = false) {
  const spots = [];
  for (let row = 0; spots.length < count; row++) {
    const columns = Math.min(count - spots.length, capacity(row));
    for (let col = 0; col < columns; col++) {
      spots.push({ x: col - (columns - 1) / 2 + (stagger && row % 2 ? 0.5 : 0), z: -row * 1.7 });
    }
  }
  return spots;
}

// Sample by distance so curves with slow parameter changes don't bunch dancers together.
function sampleCurve(count, pointAt, closed = false) {
  const divisions = 1024;
  const points = [pointAt(0)], distances = [0];
  for (let i = 1; i <= divisions; i++) {
    const point = pointAt(i / divisions), prev = points[i - 1];
    points.push(point);
    distances.push(distances[i - 1] + Math.hypot(point.x - prev.x, point.z - prev.z));
  }
  let j = 1;
  return Array.from({ length: count }, (_, i) => {
    const distance = distances[divisions] * i / (closed ? count : count - 1);
    while (distances[j] < distance && j < divisions) j++;
    const t = (distance - distances[j - 1]) / (distances[j] - distances[j - 1]);
    return { x: THREE.MathUtils.lerp(points[j - 1].x, points[j].x, t),
             z: THREE.MathUtils.lerp(points[j - 1].z, points[j].z, t) };
  });
}

function formationSpots(preset, count) {
  const columns = Math.ceil(Math.sqrt(count));
  const slots = pointAt => Array.from({ length: count }, (_, i) => pointAt(i));
  if (count === 1) return [{ x: 0, z: 0 }];
  switch (preset) {
    case "circle":
      return slots(i => {
        const angle = i * 2 * Math.PI / count;
        return { x: Math.cos(angle), z: Math.sin(angle) };
      });
    case "grid":
      return formationRows(count, () => columns);
    case "wedge":
      return slots(i => {
        const rank = Math.ceil(i / 2);
        return { x: rank * (i % 2 ? -0.75 : 0.75), z: -rank };
      });
    case "triangle":
      return formationRows(count, row => row + 1);
    case "rows":
      return formationRows(count, row => Math.ceil(Math.sqrt(count * 1.6)) - row % 2, true);
    case "arc":
      return slots(i => {
        const angle = Math.PI * i / (count - 1);
        return { x: Math.cos(angle), z: -Math.sin(angle) };
      });
    case "heart":
      return sampleCurve(count, t => {
        const a = t * Math.PI * 2;
        return { x: 16 * Math.sin(a) ** 3 + 4 * Math.sin(a),
                 z: -13 * Math.cos(a) + 5 * Math.cos(2 * a) + 2 * Math.cos(3 * a) + Math.cos(4 * a) };
      }, true);
    case "spiral":
      return sampleCurve(count, t => {
        const a = t * Math.PI * Math.min(6, Math.sqrt(count) * 0.85);
        return { x: t * Math.cos(a), z: t * Math.sin(a) };
      });
    case "scatter": {
      const spots = [];
      for (let i = 0; i < count; i++) {
        let best, bestGap = -1;
        for (let j = 0; j < 16; j++) {
          const x = Math.random() * 1.2, z = Math.random();
          let gap = Infinity;
          for (const p of spots) gap = Math.min(gap, (x - p.x) ** 2 + (z - p.z) ** 2);
          if (gap > bestGap) {
            best = { x, z };
            bestGap = gap;
          }
        }
        spots.push(best);
      }
      return spots;
    }
    default:
      return slots(i => ({ x: i, z: 0 }));
  }
}

export function createDuets(app) {
  // --- Duets (free mode, Customise's Duet switch, remembered per browser): more umas, each doing
  // her own dance unless Same dance is on. Each visit starts with two umas.
  const duet = { on: !app.DAILY && app.SHARED === null && app.stored("uma-duet") === "1", count: 2,
                 unison: !app.DAILY && app.SHARED === null && app.stored("uma-unison") === "1",
                 extras: [] }; // the umas besides the first: { uma, mixer, action, clip, outfit, chara, dance, loads, popAt, shadow, spinner }
  // Floor positions and transforms are independent. Slot 0 is the lead, then the extras in order.
  const placed = [], transforms = [];
  // Each uma's turn (yaw, then tilt and roll: Euler YXZ, as a prop's), size and stretch along her
  // own axes, Forward/back (depth) and height. `float`: dragging her keeps her height instead of
  // putting her down on what's under her (and lets her go higher or lower).
  const HEIGHT_MIN = -0.3, HEIGHT_MAX = 1.9, FLOAT_MIN = -3, FLOAT_MAX = 8;
  const STRETCH_MIN = 0.2, STRETCH_MAX = 5;
  const defaultTransform = { yaw: 0, size: 1, depth: 0, height: 0, tilt: 0, roll: 0, sx: 1, sy: 1, sz: 1, float: false };
  const transformFor = i => transforms[i] ?? defaultTransform;
  // Rows: [slot, yaw, size, depth, height, tilt, roll, sx, sy, sz, float (0/1)], trailing defaults left off.
  const ROW_KEYS = ["yaw", "size", "depth", "height", "tilt", "roll", "sx", "sy", "sz", "float"];
  function readTransforms(rows, count = MAX_UMAS) {
    transforms.length = 0;
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const [i, yaw, size] = row;
      if (!Number.isInteger(i) || i < 0 || i >= count) continue;
      if (!Number.isFinite(yaw) || !Number.isFinite(size)) continue;
      const t = { ...defaultTransform };
      ROW_KEYS.forEach((key, k) => {
        const v = row[k + 1];
        if (key === "float") t.float = v === 1 || v === true;
        else if (Number.isFinite(v)) t[key] = v;
      });
      setTransform(i, t);
    }
  }
  const wrap180 = d => THREE.MathUtils.euclideanModulo(d + 180, 360) - 180;
  function setTransform(i, next) {
    const t = { ...defaultTransform, ...next };
    const clamp = THREE.MathUtils.clamp;
    t.float = !!t.float;
    t.yaw = clamp(t.yaw, -180, 180);
    t.tilt = wrap180(t.tilt) || 0;
    t.roll = wrap180(t.roll) || 0;
    t.size = Math.round(clamp(t.size, 0.25, 3) * 1000) / 1000;
    for (const k of ["sx", "sy", "sz"]) t[k] = Math.round(clamp(t[k], STRETCH_MIN, STRETCH_MAX) * 1000) / 1000;
    t.depth = clamp(t.depth, -1, 1);
    t.height = Math.round(clamp(t.height, t.float ? FLOAT_MIN : HEIGHT_MIN, t.float ? FLOAT_MAX : HEIGHT_MAX) * 100) / 100 || 0;
    if (ROW_KEYS.every(k => t[k] === defaultTransform[k])) delete transforms[i];
    else transforms[i] = t;
  }
  const round2 = n => Math.round(n * 100) / 100;
  const transformRows = (count = MAX_UMAS) => transforms.slice(0, count)
    .map((t, i) => {
      const row = [i, ...ROW_KEYS.map(k => k === "float" ? (t.float ? 1 : 0) : ["yaw", "tilt", "roll"].includes(k) ? round2(t[k]) : t[k])];
      while (row.length > 3 && row[row.length - 1] === (ROW_KEYS[row.length - 2] === "float" ? 0 : defaultTransform[ROW_KEYS[row.length - 2]])) row.pop();
      return row;
    })
    .filter(Boolean);
  const readPlaces = (rows, count = MAX_UMAS) => {
    placed.length = 0;
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const [i, x, z] = row;
      if (Number.isInteger(i) && i >= 0 && i < count && Number.isFinite(x) && Number.isFinite(z)) {
        placed[i] = clampPlacement(x, z);
      }
    }
  };
  const placementRows = (count = MAX_UMAS) => placed.slice(0, count).flatMap(({ x, z }, i) => [[i, x, z]]);
  const savePlaces = () => app.store("uma-places", JSON.stringify(placementRows()));
  const saveTransforms = () => app.store("uma-transforms", JSON.stringify(transformRows()));
  // An uma taken off the stage: everyone after her moves up a slot, keeping her own place and transform.
  function removeSlot(i) {
    if (i < placed.length) { placed.splice(i, 1); savePlaces(); }
    if (i < transforms.length) { transforms.splice(i, 1); saveTransforms(); }
  }
  if (!app.DAILY && app.SHARED === null) {
    try { readTransforms(JSON.parse(app.stored("uma-transforms"))); } catch {}
    try { readPlaces(JSON.parse(app.stored("uma-places"))); } catch {}
  }

  const heightScale = () => app.tall ? TALL.height : 1;
  const heightFor = i => transformFor(i).height * heightScale();
  const sizeFor = (i, stage = i === 0 ? app.uma : duet.extras[i - 1]?.uma) =>
    transformFor(i).size * (stage?.userData.canonicalScale ?? 1);
  function applyTransform(stage, i) {
    const { yaw, tilt, roll, sx, sy, sz } = transformFor(i), s = sizeFor(i, stage), d = THREE.MathUtils.degToRad;
    stage.children[0].rotation.set(d(tilt), d(yaw), d(roll), "YXZ");
    stage.children[0].scale.set(s * sx, s * sy, s * sz);
  }
  function wrapUma(model, i) {
    const stage = new THREE.Group(), transform = new THREE.Group();
    // Stage owns placement and pop/hop effects. The inner transform wraps the animation root at floor height.
    stage.userData = model.userData;
    stage.add(transform);
    transform.add(model);
    stage.position.y = heightFor(i);
    applyTransform(stage, i);
    return stage;
  }
  const shadowSizeFor = (i, y = heightFor(i)) => {
    const { sx, sz } = transformFor(i);
    const base = (app.slotTall(i) ? 1.25 : 1) * sizeFor(i) * Math.max(sx, sz);
    const lift = Math.max(0, y) / (app.tall ? TALL.height : 1);
    return base / (1 + lift * 1.5);
  };
  // Her shadow lies on the floor, or at her feet when she's been lowered into a dip below it
  // (a plane left at the floor would cut across her shins).
  const shadowYFor = i => Math.min(0, heightFor(i)) + 0.002;
  const extraUmas = () => duet.extras.filter(e => e.uma); // the ones on stage
  // Every uma on stage's model name, the first first.
  function stageUmas() { return [app.curUma, ...(duet.on ? extraUmas().map(e => e.outfit) : [])].filter(Boolean); }
  const duetShown = () => duet.on && extraUmas().length > 0; // the stage changes over once one's in
  // Where each uma stands: the first right of the jukebox, the next across from her, then outward
  // along the front row, then a row behind, standing in the gaps.
  const FRONT = [0.62, -0.62, 1.24, -1.24], BACK = [0.31, -0.31, 0.93, -0.93, 1.55, -1.55], BACK_Z = -0.8;
  const SPOTS_FOR = i => i < FRONT.length ? { x: FRONT[i], z: 0 } : { x: BACK[i - FRONT.length], z: BACK_Z };
  const SOLO = { center: new THREE.Vector3(-0.22, 0.6, 0), size: { width: 1.3, height: 1.25 },
                 jukebox: new THREE.Vector3(-0.6, 0, -0.35), turn: 28 };
  // Tall mode (free mode's Tall switch: full-size umas) spreads the places out by T.place, frames
  // T.height times as high, and grows the jukebox and its notes by T.props (their group, app.props,
  // scales, so the jukebox's own place below stays in mini units). She towers over it a little more
  // than a mini does, and the camera looks down on her a touch more. T.zoom frames that much closer.
  // Solo, her jukebox stands T.juke (mini units, before T.props) left of her, closer than a mini's.
  const TALL = { place: 1.45, height: 1.6, props: 1.1, rise: 0.03, zoom: 1.4, juke: -0.42, cx: -0.2 };
  const CROWD_ROWS = [8, 9, 8, 9, 8, 9, 10, 11, 10, 11, 7];
  const CROWD_SPOTS = CROWD_ROWS.flatMap((cap, row) =>
    Array.from({ length: cap }, (_, j) => ({ x: 1.10 * (j - (cap - 1) / 2), z: -1.50 * row }))
      .sort((a, b) => Math.abs(a.x) - Math.abs(b.x) || b.x - a.x));
  const spotFor = (i, n, scale) => {
    const spot = n > SAFE_UMAS ? CROWD_SPOTS[i] : SPOTS_FOR(i);
    return { x: spot.x * scale, z: spot.z * scale };
  };
  function depthPlacement(spot, i) {
    const { depth } = transformFor(i);
    return depth ? clampPlacement(spot.x, spot.z + depth) : spot;
  }
  function resetPlaces() {
    placed.length = 0;
    savePlaces();
    transforms.forEach((transform, i) => setTransform(i, { ...transform, depth: 0, height: 0 }));
    saveTransforms();
  }
  function applyFormation(preset) {
    const count = duet.on ? duet.count : 1;
    const spots = formationSpots(preset, count);
    const baseSpacing = app.tall ? 1.18 : 0.88;
    let scale = 0;
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < i; j++) {
        const clearance = baseSpacing * (sizeFor(i) + sizeFor(j)) / 2;
        scale = Math.max(scale, clearance / Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z));
      }
    }
    const xs = spots.map(p => p.x), zs = spots.map(p => p.z);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    placed.length = 0;
    for (let i = 0; i < count; i++) {
      placed[i] = clampPlacement((spots[i].x - cx) * scale, (spots[i].z - cz) * scale);
      setTransform(i, { ...transformFor(i), yaw: 0, depth: 0, height: 0 });
    }
    savePlaces();
    saveTransforms();
  }

  function crowdLayout(n, T) {
    const umas = Array.from({ length: n }, (_, i) => spotFor(i, n, T.place));
    const occupied = umas.map((spot, i) => depthPlacement(placed[i] ?? spot, i));
    const jukeZ = 1.65 * T.place;
    const place = app.hideJukebox ? null : app.jukeboxPlace;
    const prop = place ? { x: place.x * T.props, z: place.z * T.props } : { x: 0, z: jukeZ };
    const left = Math.min(-0.4, prop.x, ...occupied.map(p => p.x)) - 0.55 * T.place;
    const right = Math.max(0.4, prop.x, ...occupied.map(p => p.x)) + 0.55 * T.place;
    const back = Math.min(prop.z, ...occupied.map(p => p.z)) - 0.55 * T.place;
    const front = Math.max(prop.z, ...occupied.map(p => p.z)) + 0.55 * T.place;
    const width = right - left, depth = front - back, height = 1.35 * T.height;
    const rows = 1 - CROWD_SPOTS[n - 1].z / 1.50;
    const elevation = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(20 + (rows - 2) * 15 / 4, 20, 35));
    const center = new THREE.Vector3((left + right) / 2, height / 2, (back + front) / 2);
    return { umas, center, size: { width, height: height * Math.cos(elevation) + depth * Math.sin(elevation) },
             crowd: { width, depth, x: center.x, z: center.z,
                      near: (depth * Math.cos(elevation) + height * Math.sin(elevation)) / 2 },
             jukebox: new THREE.Vector3(0, 0, jukeZ / T.props), turn: 0, notes: 0, rise: Math.tan(elevation),
             spread: width / SOLO.size.width, props: T.props };
  }
  function layout() {
    const n = duet.on && (duet.count > SAFE_UMAS || duetShown()) ? duet.count : 1;
    const T = app.tall ? TALL : { place: 1, height: 1, props: 1, rise: 0, zoom: 1 };
    if (n === 1) {
      const k = app.jukeCenterT ?? (app.hideJukebox ? 1 : 0);
      const cx = app.tall ? TALL.cx : -0.22;
      return { ...SOLO, jukebox: app.tall ? SOLO.jukebox.clone().setX(TALL.juke) : SOLO.jukebox, center: new THREE.Vector3(cx * (1 - k), 0.6 * T.height, 0),
               size: { width: (1.3 - 0.25 * k) * T.place / T.zoom, height: 1.25 * T.height / T.zoom },
               umas: [{ x: 0, z: 0 }], notes: 0, rise: 0.04 + T.rise, spread: T.place, props: T.props };
    }
    if (n > SAFE_UMAS) return crowdLayout(n, T);
    const umas = Array.from({ length: n }, (_, i) => spotFor(i, n, T.place));
    const occupied = umas.map((spot, i) => depthPlacement(placed[i] ?? spot, i));
    const xs = occupied.map(u => u.x), back = occupied.some(u => u.z < -0.3);
    const left = Math.min(-0.3 * T.place, ...xs), right = Math.max(0.3 * T.place, ...xs), width = right - left + 0.72 * T.place;
    const closer = 1 - 0.025 * (n - 1); // a little tighter with each one, into the view's margin
    return { umas, center: new THREE.Vector3((left + right) / 2, (back ? 0.72 : 0.6) * T.height, back ? -0.3 * T.place : 0),
             size: { width: width * closer / T.zoom, height: (back ? 1.5 : 1.25) * T.height * closer / T.zoom }, jukebox: new THREE.Vector3(0, 0, -0.4), turn: 0, notes: 0.2,
             rise: 0.04 + 0.035 * (n - 2) + T.rise, // looking down a little more with each, over the front row's heads
             spread: width / SOLO.size.width, props: T.props };
  }
  function frameLayout(L) {
    if (L.umas.some((_, i) => placed[i]) || (app.jukeboxPlace && !app.hideJukebox)) {
      framePlacements(L);
      return;
    }
    // Her size with any stretch: wider (sideways / front to back) and taller (up) apart.
    const wide = Math.max(1, ...L.umas.map((_, i) => { const { sx, sz } = transformFor(i); return sizeFor(i) * Math.max(sx, sz); }));
    const size = Math.max(1, ...L.umas.map((_, i) => sizeFor(i) * transformFor(i).sy));
    const maxLift = Math.max(0, ...L.umas.map((_, i) => heightFor(i)));
    app.STAGE_CENTER.copy(L.center);
    app.STAGE_CENTER.y = app.STAGE_CENTER.y * size + maxLift / 2;
    Object.assign(app.STAGE_SIZE, {
      width: L.size.width + (wide - 1) * (app.tall ? 1.05 : 0.72),
      height: L.size.height + (size - 1) * (app.tall ? 1.8 : 1.25) + maxLift,
      near: L.crowd?.near ?? 0,
      radius: L.crowd ? Math.hypot(L.crowd.width, L.crowd.depth, L.size.height) / 2 : 0,
    });
  }
  function framePlacements(L) {
    const bounds = new THREE.Box3(), corner = new THREE.Vector3();
    const padding = app.tall ? 0.68 : 0.48;
    const modelHeight = app.tall ? 1.95 : 1.3;
    const include = (x, z, y, radius, height) => {
      bounds.expandByPoint(corner.set(x - radius, y, z - radius));
      bounds.expandByPoint(corner.set(x + radius, y + height, z + radius));
    };
    let jukeBlocked = false, minZ = Infinity, maxZ = -Infinity;
    const jukeX = L.jukebox.x * L.props, jukeZ = L.jukebox.z * L.props;
    const jukeRadius = 0.36 * L.props;
    L.umas.forEach((spot, i) => {
      const { x, z } = depthPlacement(placed[i] ?? spot, i);
      const size = sizeFor(i), { sx, sy, sz } = transformFor(i);
      const radius = padding * size * Math.max(1, sx, sz);
      include(x, z, Math.min(0, heightFor(i)), radius, modelHeight * size * sy + Math.abs(heightFor(i)));
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      if (Math.hypot(x - jukeX, z - jukeZ) < radius + jukeRadius + 0.12) jukeBlocked = true;
    });
    if (!app.hideJukebox) {
      // Keep the default jukebox clear of a custom group. A manually placed jukebox keeps its spot.
      if (jukeBlocked && L.umas.length > 1 && !app.jukeboxPlace) {
        L.jukeboxAside = { x: (bounds.min.x - jukeRadius - 0.24) / L.props, z: L.jukebox.z };
      }
      const { x, z } = app.jukeboxPlace ?? L.jukeboxAside ?? L.jukebox;
      // A jukebox dragged far off (a phone swipe toward the horizon sent it 200 m away) doesn't
      // pull the camera out after it: only one within reach of the umas joins the framing.
      if (bounds.isEmpty() || bounds.distanceToPoint(corner.set(x * L.props, 0, z * L.props)) <= JUKE_REACH * L.props + 0.5) {
        include(x * L.props, z * L.props, 0, 0.36 * L.props, 0.7 * L.props);
      }
    }
    const { x: width, y: height, z: depth } = bounds.getSize(new THREE.Vector3());
    const baseElevation = Math.atan(0.04 + (app.tall ? TALL.rise : 0));
    const umaDepth = L.umas.length > 1 ? Math.max(0, maxZ - minZ) : 0;
    const depthRatio = umaDepth / modelHeight;
    const elevation = baseElevation + THREE.MathUtils.degToRad(30) * (depthRatio / (depthRatio + 4.5));
    L.rise = Math.tan(elevation);
    bounds.getCenter(app.STAGE_CENTER);
    Object.assign(app.STAGE_SIZE, {
      width,
      height: height * Math.cos(elevation) + depth * Math.sin(elevation),
      near: (depth * Math.cos(elevation) + height * Math.sin(elevation)) / 2,
      radius: Math.hypot(width, height, depth) / 2,
    });
  }
  let jukeboxLayout;
  // A dragged jukebox's place (props-local x, z), kept within JUKE_REACH (scaled) of the nearest uma.
  function reachJukebox(x, z) {
    const L = jukeboxLayout;
    if (!L) return { x, z };
    let best = null, bestD = Infinity;
    L.umas.forEach((spot, i) => {
      const at = depthPlacement(placed[i] ?? spot, i), d = Math.hypot(x * L.props - at.x, z * L.props - at.z);
      if (d < bestD) { bestD = d; best = at; }
    });
    const reach = JUKE_REACH * L.props;
    if (!best || bestD <= reach) return { x, z };
    const k = reach / bestD;
    return { x: (best.x + (x * L.props - best.x) * k) / L.props, z: (best.z + (z * L.props - best.z) * k) / L.props };
  }
  function placeJukebox() {
    const L = jukeboxLayout;
    const { x, z, yaw } = app.jukeboxPlace ?? { ...(L.jukeboxAside ?? L.jukebox), yaw: THREE.MathUtils.degToRad(L.turn) };
    app.jukebox.position.x = x;
    app.jukebox.position.z = z;
    app.jukebox.userData.restRotY = yaw;
    app.jukebox.rotation.y = yaw;
    app.notes.group.position.set(L.notes + x - L.jukebox.x, 0, z - L.jukebox.z);
  }
  // Puts the jukebox, the umas, their shadows, the notes and the camera where the layout has them.
  function applyLayout() {
    const L = layout();
    frameLayout(L);
    app.VIEW_DIR.set(0, L.rise, 1).normalize();
    app.stageFx.settings.spread = L.spread;
    app.stageFx.settings.crowd = L.crowd;
    jukeboxLayout = L;
    placeJukebox();
    app.props.scale.setScalar(L.props);
    app.umaShadow.scale.setScalar(shadowSizeFor(0));
    duet.extras.forEach((e, i) => e.shadow.scale.setScalar(shadowSizeFor(i + 1)));
    ({ x: app.umaX, z: app.umaZ } = depthPlacement(placed[0] ?? L.umas[0], 0));
    app.umaShadow.position.set(app.umaX, shadowYFor(0), app.umaZ);
    if (app.uma) {
      app.uma.position.x = app.umaX;
      if (!app.uma.userData.hop) app.uma.position.y = heightFor(0);
      app.uma.position.z = app.umaZ;
      applyTransform(app.uma, 0);
    }
    duet.extras.forEach((e, i) => {
      const spot = placed[i + 1] ?? L.umas[i + 1];
      e.shadow.visible = !!(spot && e.uma);
      if (!spot) return;
      const at = depthPlacement(spot, i + 1);
      e.shadow.position.set(at.x, shadowYFor(i + 1), at.z);
      if (e.uma) {
        e.uma.position.x = at.x;
        if (!e.uma.userData.hop) e.uma.position.y = heightFor(i + 1);
        e.uma.position.z = at.z;
        applyTransform(e.uma, i + 1);
      }
    });
    // Rerolling or changing the formation can shrink the zoom range below a saved distance.
    app.controls.maxDistance = Math.max(9 * L.spread, 14 * (app.STAGE_SIZE.radius ?? 0),
                                        app.freeCamera ? app.controls.getDistance() : 0);
    if (!app.freeCamera) app.controls.target.copy(app.STAGE_CENTER);
    app.resize();
  }
  // Adding or taking away umas never moves the others: first everyone on stage keeps the spot she
  // stands on now (her default one becomes her own place), then each new one takes the first default
  // spot nobody stands near: the duet's spots up to SAFE_UMAS, then the crowd's (crowd's first when
  // the stage is growing past SAFE_UMAS). Formations and Reset places still arrange everyone afresh.
  function pinPlaces(n) {
    const scale = app.tall ? TALL.place : 1, L = layout();
    for (let i = 0; i < n; i++) {
      if (placed[i]) continue;
      const spot = i < L.umas.length ? L.umas[i] : spotFor(i, duet.count, scale);
      if (spot) placed[i] = clampPlacement(spot.x, spot.z);
    }
  }
  function placeNew(from, to) {
    const scale = app.tall ? TALL.place : 1;
    const duetSpots = Array.from({ length: FRONT.length + BACK.length }, (_, k) => SPOTS_FOR(k));
    const spots = (to > SAFE_UMAS ? [...CROWD_SPOTS, ...duetSpots] : [...duetSpots, ...CROWD_SPOTS])
      .map(s => ({ x: s.x * scale, z: s.z * scale }));
    for (let i = from; i < to; i++) {
      const taken = [];
      for (let j = 0; j < i; j++) if (placed[j]) taken.push({ at: depthPlacement(placed[j], j), size: sizeFor(j) });
      const free = spots.find(s => taken.every(t => Math.hypot(s.x - t.at.x, s.z - t.at.z) >= 0.5 * scale * Math.max(1, t.size)));
      const spot = free ?? { x: spots[i % spots.length].x, z: spots[i % spots.length].z - 1.5 * scale * Math.floor(i / spots.length + 1) };
      placed[i] = clampPlacement(spot.x, spot.z);
    }
  }
  // The stage going from `from` umas to `to`: keeps everyone where she is and places the newcomers.
  function keepPlaces(from, to) {
    pinPlaces(from);
    if (to > from) placeNew(from, to);
    else placed.length = Math.min(placed.length, to);
    savePlaces();
  }
  // Where extra uma i stands (or will, while she loads: the duet's place even before it's set up).
  const extraSpot = i => {
    return depthPlacement(placed[i + 1] ?? spotFor(i + 1, duet.count, app.tall ? TALL.place : 1), i + 1);
  };
  // Updates just the solo camera framing as the jukebox hide/show animation eases (respecting Tall).
  function syncJukeCam() {
    if (duetShown() || (duet.on && duet.count > SAFE_UMAS)) return;
    const L = layout();
    frameLayout(L);
    if (!app.freeCamera) {
      app.VIEW_DIR.set(0, L.rise, 1).normalize();
      app.controls.target.copy(app.STAGE_CENTER);
    }
  }


  return { MAX_UMAS, SAFE_UMAS, HEIGHT_MAX, FLOAT_MAX, applyFormation, applyLayout, applyTransform, clampPlacement, depthPlacement, duet, duetShown, extraSpot, extraUmas,
           heightFor, heightScale, placed, placementRows, placeJukebox, reachJukebox, readPlaces, readTransforms, removeSlot, keepPlaces, pinPlaces, resetPlaces, savePlaces, saveTransforms, setTransform, shadowSizeFor, shadowYFor, stageUmas, syncJukeCam,
           sizeFor, transformFor, transformRows, wrapUma };
}
