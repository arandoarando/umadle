// Moving bits of a stage about. A stage's model is one mesh for each material, whatever it's the material of, so
// "that chair" isn't in it anywhere: it's found from the triangle that was clicked. Triangles that share corners
// make a part (a chair's seat), and parts that sit on, in or right against one another make a thing (the chair, and
// what's on it). A piece is taken out by leaving its triangles out of the stage's own meshes and drawing them again
// in meshes of its own, made of the same points and materials, so it looks just as it did.
//
// Where a piece came from is kept as text, "mesh:triangle:x,y,z" (`from`): the mesh's place in the model, the triangle that
// was clicked and its middle, in case the stage's model has been made again since. `reach` is how much goes with it.
import * as THREE from "three";

export const REACH = 6; // 0: only the part that was clicked, 1: the thing it's part of, and on up to everything around it
const box = (B, i) => B.subarray(i * 6, i * 6 + 6);

// The parts of a stage: { meshes, part (triangle -> part, for each mesh), of (part -> its mesh), boxes (part -> min, max) }
export function partsOf(root) {
  root.updateMatrixWorld(true);
  const meshes = [], part = [], of = [], boxes = [];
  root.traverse(m => { if (m.isMesh && m.material.uniforms?.skyDistance?.value === 0 && m.material.visible) meshes.push(m); });
  const v = new THREE.Vector3();
  let count = 0;
  meshes.forEach((m, at) => {
    const g = m.geometry, P = g.attributes.position, index = g.index?.array ?? null, tris = Math.floor((index?.length ?? P.count) / 3), n = P.count;
    // Corners in the same spot are the same corner, however many times it's listed.
    const same = new Int32Array(n), size = 2 ** Math.ceil(Math.log2(n * 2 + 2)), table = new Int32Array(size).fill(-1), step = P.isInterleavedBufferAttribute ? P.data.stride : P.itemSize, from = P.isInterleavedBufferAttribute ? P.offset : 0, A = P.isInterleavedBufferAttribute ? P.data.array : P.array;
    const whole = A instanceof Float32Array, raw = whole ? new Int32Array(A.buffer, A.byteOffset, A.length) : A;
    for (let i = 0; i < n; i++) {
      const o = from + i * step, x = raw[o], y = raw[o + 1], z = raw[o + 2];
      let k = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
      k = (k ^ k >>> 15) & size - 1;
      for (;; k = k + 1 & size - 1) { const j = table[k]; if (j < 0) { table[k] = same[i] = i; break; } const q = from + j * step; if (raw[q] === x && raw[q + 1] === y && raw[q + 2] === z) { same[i] = j; break; } }
    }
    const up = new Int32Array(n).map((_, i) => i), top = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (let t = 0; t < tris * 3; t += 3) {
      const a = top(same[index ? index[t] : t]), b = top(same[index ? index[t + 1] : t + 1]), c = top(same[index ? index[t + 2] : t + 2]), low = Math.min(a, b, c);
      up[a] = up[b] = up[c] = low;
    }
    const own = new Int32Array(tris), id = new Int32Array(n).fill(-1);
    for (let t = 0; t < tris; t++) {
      const r = top(same[index ? index[t * 3] : t * 3]);
      if (id[r] < 0) { id[r] = count++; of.push(at); boxes.push(Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity); }
      const p = own[t] = id[r], b = p * 6;
      for (let c = 0; c < 3; c++) {
        v.fromBufferAttribute(P, index ? index[t * 3 + c] : t * 3 + c).applyMatrix4(m.matrixWorld);
        if (v.x < boxes[b]) boxes[b] = v.x; if (v.y < boxes[b + 1]) boxes[b + 1] = v.y; if (v.z < boxes[b + 2]) boxes[b + 2] = v.z;
        if (v.x > boxes[b + 3]) boxes[b + 3] = v.x; if (v.y > boxes[b + 4]) boxes[b + 4] = v.y; if (v.z > boxes[b + 5]) boxes[b + 5] = v.z;
      }
    }
    part.push(own);
  });
  return { meshes, part, of: Int32Array.from(of), boxes: Float32Array.from(boxes), count };
}

const long = b => Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
const grow = (a, b) => { for (let i = 0; i < 3; i++) { if (b[i] < a[i]) a[i] = b[i]; if (b[i + 3] > a[i + 3]) a[i + 3] = b[i + 3]; } };
const lap = (a, b, i, pad) => Math.min(a[i + 3], b[i + 3]) - Math.max(a[i], b[i]) + pad; // how far they overlap one way

// The parts that go with part `p`. -> { parts: Set, box }
export function groupOf(S, p, reach) {
  const got = new Set([p]), G = Float32Array.from(box(S.boxes, p)), N = S.count, U = new Float32Array(6);
  const first = long(G), flat = Math.min(G[3] - G[0], G[4] - G[1], G[5] - G[2]) < 0.05;
  if (reach <= 0 || reach === 1 && first > (flat ? 3 : 6)) return { parts: got, box: G }; // a floor or a wall goes by itself
  // Ground, walls and the like: flat, and wider than the thing that's against them.
  const ground = b => { const d = [b[3] - b[0], b[4] - b[1], b[5] - b[2]], g = [G[3] - G[0], G[4] - G[1], G[5] - G[2]]; for (let i = 0; i < 3; i++) { const j = (i + 1) % 3, k = (i + 2) % 3; if (d[i] < 0.08 + 0.02 * Math.max(d[j], d[k]) && d[j] > g[j] * 0.9 && d[k] > g[k] * 0.9 && Math.max(d[j], d[k]) > 0.5) return true; } return false; };
  const fits = (b, room) => { U.set(G); grow(U, b); return long(U) <= room; };
  // Everything that's on it, under it or in it, until there's nothing more or it's as big as it may get.
  const settle = room => {
    for (let round = 0; round < 14; round++) {
      const pad = Math.min(0.06, 0.02 + long(G) * 0.012), size = long(G), gx = G[3] - G[0] + pad, gz = G[5] - G[2] + pad;
      let more = false;
      for (let q = 0; q < N; q++) {
        const b = box(S.boxes, q), x = lap(G, b, 0, pad), z = x > 0 ? lap(G, b, 2, pad) : 0;
        if (z <= 0 || lap(G, b, 1, pad) <= 0 || got.has(q) || long(b) > Math.max(size * 2.6, 0.5)) continue;
        if (x * z < 0.55 * Math.min(gx * gz, (b[3] - b[0] + pad) * (b[5] - b[2] + pad)) || ground(b) || !fits(b, room)) continue;
        got.add(q); grow(G, b); more = true;
      }
      if (!more) break;
    }
  };
  settle(Math.max(first * 3, 2.6));
  for (let r = 2; r <= reach; r++) { // then what's next to it, further off each time
    const size = Math.max(long(G), 0.3), pad = [0.05, 0.25, 0.6, 1.4, 3][r - 2], room = Math.max(size * 1.9 + pad, 1), near = Float32Array.from(G);
    for (let q = 0; q < N; q++) {
      const b = box(S.boxes, q);
      if (lap(near, b, 0, pad) <= 0 || lap(near, b, 1, Math.min(pad, 0.4)) <= 0 || lap(near, b, 2, pad) <= 0 || got.has(q) || r < 5 && ground(b) || !fits(b, room)) continue;
      got.add(q); grow(G, b);
    }
    settle(room);
  }
  return { parts: got, box: G };
}

// One stage's pieces.
export function createScenery(root) {
  let S = null, made = null, sig = "";
  const groups = new Map(), whole = new Map(); // "from|reach" -> what's in it; mesh -> its triangles as they were
  const parts = () => S ??= partsOf(root);
  const v = new THREE.Vector3(), a = new THREE.Vector3();
  const corners = m => whole.get(m) ?? m.geometry.index?.array ?? null;
  function middle(k, t, out) { const m = parts().meshes[k], I = corners(m), P = m.geometry.attributes.position; out.set(0, 0, 0); for (let c = 0; c < 3; c++) out.add(a.fromBufferAttribute(P, I ? I[t * 3 + c] : t * 3 + c)); return out.multiplyScalar(1 / 3).applyMatrix4(m.matrixWorld); }
  const nameOf = (k, t) => { const p = middle(k, t, v); return `${k}:${t}:${[p.x, p.y, p.z].map(n => Math.round(n * 1000) / 1000).join()}`; };
  function find(from) { // -> the part it's of
    const [k, t, at] = from.split(":"), to = new THREE.Vector3(...(at ?? "").split(",").map(Number)), { part } = parts();
    if (part[+k]?.[+t] !== undefined && !(middle(+k, +t, v).distanceTo(to) > 0.05)) return part[+k][+t];
    if (![to.x, to.y, to.z].every(Number.isFinite)) return null;
    let best = null; // the model's been made again since: whichever triangle's there now
    part.forEach((own, i) => { for (let j = 0; j < own.length; j++) { const d = middle(i, j, v).distanceToSquared(to); if (d < 0.25 && (!best || d < best.d)) best = { d, p: own[j] }; } });
    return best?.p ?? null;
  }
  function group(from, reach) {
    const key = `${from}|${reach}`;
    if (groups.has(key)) return groups.get(key);
    const p = find(from), g = p === null ? null : groupOf(parts(), p, reach);
    if (g) { g.tris = new Map(); for (const k of new Set([...g.parts].map(q => S.of[q]))) g.tris.set(k, S.part[k].reduce((list, q, t) => { if (g.parts.has(q)) list.push(t); return list; }, [])); g.count = [...g.tris.values()].reduce((n, l) => n + l.length, 0); }
    if (groups.size > 200) groups.clear();
    groups.set(key, g);
    return g;
  }
  // Meshes of some of a mesh's triangles: the same points and material.
  function cut(k, tris) {
    const m = parts().meshes[k], I = corners(m), P = m.geometry.attributes.position, geo = new THREE.BufferGeometry(), out = new (P.count > 65535 ? Uint32Array : Uint16Array)(tris.length * 3), B = new THREE.Box3();
    tris.forEach((t, i) => { for (let c = 0; c < 3; c++) { out[i * 3 + c] = I ? I[t * 3 + c] : t * 3 + c; B.expandByPoint(a.fromBufferAttribute(P, out[i * 3 + c])); } });
    for (const [name, x] of Object.entries(m.geometry.attributes)) geo.setAttribute(name, x);
    geo.setIndex(new THREE.BufferAttribute(out, 1));
    geo.boundingBox = B; geo.boundingSphere = B.getBoundingSphere(new THREE.Sphere());
    return { mesh: m, geo };
  }
  // The points belong to the stage, so only the list of triangles goes.
  const drop = list => { for (const { geo } of list) { for (const name of Object.keys(geo.attributes)) geo.deleteAttribute(name); geo.dispose(); } };
  function draw(list, material = null) {
    return list.map(({ mesh, geo }) => { const m = new THREE.Mesh(geo, material ?? mesh.material); m.matrixAutoUpdate = false; m.matrix.copy(mesh.matrixWorld); if (!material) { m.renderOrder = mesh.renderOrder; m.onBeforeRender = mesh.onBeforeRender; } return m; });
  }
  // Takes these pieces out of the stage: [{ id, from, reach, copy }] -> Map(id -> { list, box }), and puts back any that aren't here.
  function apply(pieces) {
    const now = JSON.stringify(pieces);
    if (now === sig) return made;
    const taken = new Map(), next = new Map(), cuts = new Map(), first = !S;
    sig = now;
    if (first && !pieces.length) return made = next;
    for (const p of [...pieces].sort((x, y) => x.copy - y.copy)) {
      const g = group(p.from, p.reach);
      if (!g) continue;
      const key = `${p.from}|${p.reach}`;
      if (!p.copy && taken.has(key)) p.copy = true;
      // What another piece has already is left out of this one (of a copy's, only what a smaller one took).
      const gone = [...taken.values()].filter(x => x.key !== key && (!p.copy || x.g.count < g.count)), id = `${key}|${gone.map(x => x.key).join()}`;
      if (!cuts.has(id)) cuts.set(id, [...g.tris].map(([k, tris]) => { const out = new Set(gone.flatMap(x => x.g.tris.get(k) ?? [])); return [k, out.size ? tris.filter(t => !out.has(t)) : tris]; }).filter(([, tris]) => tris.length).map(([k, tris]) => cut(k, tris)));
      if (!p.copy) taken.set(key, { key, g });
      next.set(p.id, { list: cuts.get(id), box: g.box });
    }
    // The holes they leave.
    const holes = new Map();
    for (const { g } of taken.values()) for (const [k, tris] of g.tris) (holes.get(S.meshes[k]) ?? holes.set(S.meshes[k], []).get(S.meshes[k])).push(tris);
    for (const m of new Set([...holes.keys(), ...whole.keys()])) {
      const lists = holes.get(m);
      if (!whole.has(m)) { if (!m.geometry.index) { const n = m.geometry.attributes.position.count; m.geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: n }, (_, i) => i), 1)); } whole.set(m, m.geometry.index.array.slice()); }
      const to = m.geometry.index.array, was = whole.get(m);
      to.set(was);
      for (const tris of lists ?? []) for (const t of tris) to[t * 3 + 1] = to[t * 3 + 2] = to[t * 3];
      m.geometry.index.needsUpdate = true;
      if (!lists) whole.delete(m);
    }
    for (const x of new Set([...(made?.values() ?? [])].map(x => x.list))) drop(x);
    return made = next;
  }
  // What a ray meets first: { d, from, part }.
  function hit(ray) {
    let best = null;
    parts().meshes.forEach((m, k) => { const h = ray.intersectObject(m, false)[0]; if (h && (!best || h.distance < best.d)) best = { d: h.distance, k, t: h.faceIndex, point: h.point }; });
    return best && { d: best.d, point: best.point, part: S.part[best.k][best.t], from: () => nameOf(best.k, best.t) };
  }
  // What'd be picked up there, as meshes in one colour to lay over it.
  function show(from, reach, material) { const g = group(from, reach); if (!g) return null; const list = [...g.tris].map(([k, tris]) => cut(k, tris)); return { box: g.box, meshes: draw(list, material), drop: () => drop(list) }; }
  const foot = b => [(b[0] + b[3]) / 2, b[1], (b[2] + b[5]) / 2]; // what it's moved and turned by: the middle of its underside
  return { foot, apply, draw, hit, show, group, get ready() { return !!S; }, free() { for (const x of new Set([...(made?.values() ?? [])].map(x => x.list))) drop(x); made = null; S = null; whole.clear(); groups.clear(); } };
}
