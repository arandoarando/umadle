// Writes site/anims/rigs.json: the mini's and the full-size (tall) uma's body bones at rest (local
// translation and rotation, parents first), read from the first GLB of each folder, as
// tools/tall_anims.py's glb_skeleton reads them. The page's animation import (site/anim-import.js)
// retargets a dropped .vmd / .bvh / .fbx / .glb onto these, the way fortnite/xiv/retarget.py does.
//   node tools/rig_rest.mjs
import fs from "fs";
import path from "path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..");
export const BODY = /^(Position|Hip|UpBody_Ctrl|Waist|Spine|Chest|Neck|Head|(Shoulder|Arm|Elbow|Wrist|Thigh|Knee|Ankle|Toe|Ankle_offset|Toe_offset|Hand_Attach)_[LR]|(Thumb|Index|Middle|Ring|Pinky)_0[123]_[LR])$/;

function rig(file) {
  const b = fs.readFileSync(file);
  const n = b.readUInt32LE(12);
  const nodes = JSON.parse(b.subarray(20, 20 + n).toString()).nodes;
  const parent = {};
  nodes.forEach((nd, i) => (nd.children ?? []).forEach(c => { parent[c] = i; }));
  const keep = new Set();
  nodes.forEach((nd, i) => {
    if (!BODY.test(nd.name ?? "")) return;
    for (let k = i; k !== undefined; k = parent[k]) keep.add(k);
  });
  const depth = i => { let d = 0; while (parent[i] !== undefined) { i = parent[i]; d++; } return d; };
  const order = [...keep].sort((a, b) => depth(a) - depth(b) || a - b);
  const at = new Map(order.map((i, k) => [i, k]));
  const r = v => Math.round(v * 1e6) / 1e6;
  return order.map(i => {
    const nd = nodes[i];
    return [nd.name, at.get(parent[i]) ?? -1, (nd.translation ?? [0, 0, 0]).map(r), (nd.rotation ?? [0, 0, 0, 1]).map(r),
            (nd.scale ?? [1, 1, 1]).map(r)];
  });
}

// The full-size dances hold the fingers in one relaxed pose (constant finger tracks, tools/tall_anims.py):
// an imported animation with no fingers of its own gets the same, rather than the rest pose's flat hands.
function relaxedHands(file) {
  const b = fs.readFileSync(file), n = b.readUInt32LE(4), h = JSON.parse(b.subarray(8, 8 + n).toString());
  const data = new Float32Array(b.buffer.slice(b.byteOffset + 8 + n, b.byteOffset + b.length));
  return Object.fromEntries(h.tracks.filter(t => t.path === "quaternion" && /^(Thumb|Index|Middle|Ring|Pinky)_/.test(t.bone))
    .map(t => [t.bone, [...data.subarray(t.offset, t.offset + 4)].map(v => Math.round(v * 1e6) / 1e6)]));
}

const first = dir => path.join(dir, fs.readdirSync(dir).filter(f => f.endsWith(".glb")).sort()[0]);
const out = { mini: rig(first(path.join(root, "site", "models"))), tall: rig(first(path.join(root, "site", "tall"))),
              hands: { tall: relaxedHands(path.join(root, "site", "anims", "tall", "fn_hakken_loop.umac")) } };
fs.writeFileSync(path.join(root, "site", "anims", "rigs.json"), JSON.stringify(out) + "\n");
console.log(`rigs.json: mini ${out.mini.length} bones, tall ${out.tall.length} bones`);
