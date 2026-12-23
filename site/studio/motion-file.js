// A captured move as a small file: kept with Studio's other media, and carried by project files. Projects come from anyone,
// so what's in one is checked before it's kept, listed or played.
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// The joints a motion keeps: [name, which joint of the person's rig].
const side = (s, [clav, arm, fore, hand, thigh, knee, foot, toe], fingers) => [[`clav${s}`, clav], [`arm${s}`, arm], [`fore${s}`, fore], [`hand${s}`, hand], [`thigh${s}`, thigh], [`knee${s}`, knee], [`foot${s}`, foot], [`toe${s}`, toe],
  ...["Thumb", "Index", "Middle", "Ring", "Pinky"].flatMap((f, i) => [0, 1, 2].map(k => [`${f}${k + 1}${s}`, fingers[i] + k]))];
export const JOINTS = [["hip", 1], ["low", 34], ["mid", 35], ["high", 36], ["chest", 37], ["neck", 110], ["head", 113],
  ...side("L", [74, 75, 76, 78, 2, 3, 7, 8], [97, 92, 88, 84, 80]), ...side("R", [38, 39, 40, 42, 18, 19, 23, 24], [61, 56, 52, 48, 44])];

const J = JOINTS.length, MAGIC = "UMAMOVE1", ROW = J * 8 + 13; // each frame: every joint's turn as four 16-bit numbers, the hips, the feet
export function encode(m, info = {}) {
  const head = new TextEncoder().encode(JSON.stringify({ ...info, fps: m.fps, n: m.n, joints: JOINTS.map(j => j[0]), leg: m.leg, stand: m.stand })), size = 12 + head.length, out = new DataView(new ArrayBuffer(size + m.n * ROW));
  [...MAGIC].forEach((c, i) => out.setUint8(i, c.charCodeAt(0)));
  out.setUint32(8, head.length, true);
  new Uint8Array(out.buffer).set(head, 12);
  for (let f = 0, at = size; f < m.n; f++) {
    for (let i = 0; i < J * 4; i++, at += 2) out.setInt16(at, Math.round(clamp(m.q[f * J * 4 + i], -1, 1) * 32767), true);
    for (let c = 0; c < 3; c++, at += 4) out.setFloat32(at, m.root[f * 3 + c], true);
    out.setUint8(at++, m.plant[f]);
  }
  return new Blob([out], { type: "application/x-umadle-motion" });
}
const bad = () => new Error("That captured move couldn't be read.");
// What a move's file says about itself, once it's been checked. start: its first bytes; size: how many there are in all.
export function headOf(start, size) {
  const v = new DataView(start), num = (x, a, b) => typeof x === "number" && x >= a && x <= b;
  if (start.byteLength < 20 || [...MAGIC].some((c, i) => v.getUint8(i) !== c.charCodeAt(0))) throw bad();
  const len = v.getUint32(8, true);
  if (len > 8000 || start.byteLength < 12 + len) throw bad();
  let head;
  try { head = JSON.parse(new TextDecoder().decode(new Uint8Array(start, 12, len))); } catch { throw bad(); }
  const { n, fps, leg, stand } = head ?? {};
  if (!Number.isInteger(n) || !num(n, 2, 40000) || !num(fps, 5, 240) || !num(leg, 0.05, 5) || !num(stand, 0.05, 6) || !Array.isArray(head.joints) || head.joints.join() !== JOINTS.map(j => j[0]).join() || size !== 12 + len + n * ROW) throw bad();
  return { n, fps, leg, stand, name: String(head.name ?? "").slice(0, 120), hands: head.hands !== false, at: 12 + len, seconds: (n - 1) / fps };
}
export const checkMotion = async file => headOf(await file.slice(0, 8192).arrayBuffer(), file.size);
export function decode(buffer) {
  const { n, fps, leg, stand, name, hands, at: from } = headOf(buffer, buffer.byteLength), v = new DataView(buffer);
  const m = { fps, n, leg, stand, name, hands, q: new Float32Array(n * J * 4), root: new Float32Array(n * 3), plant: new Uint8Array(n) };
  for (let f = 0, at = from; f < n; f++) {
    for (let i = 0; i < J * 4; i++, at += 2) m.q[f * J * 4 + i] = v.getInt16(at, true) / 32767;
    for (let c = 0; c < 3; c++, at += 4) { const x = v.getFloat32(at, true); m.root[f * 3 + c] = Number.isFinite(x) ? clamp(x, -500, 500) : 0; }
    m.plant[f] = v.getUint8(at++);
  }
  return m;
}
