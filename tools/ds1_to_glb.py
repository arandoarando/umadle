"""Turn a Dark Souls (PTDE) map archive (.crg1) into one .glb the stage placer can load.

    python tools/ds1_to_glb.py "Maps/DS1/Firelink Shrine/DS/m10_02_00_00_arc.crg1" site/placer-models/firelink-shrine.glb

Takes every map piece the map's MSB places, with its diffuse texture (alpha-tested where the
material is), and writes each piece's mesh once with a node per placement. DS1 is left-handed, so
X is negated in the vertices and placements
(which also turns its clockwise winding into glTF's) rather than mirrored by a node, so raycasts still see front faces. Units stay metres. Objects, enemies and collision aren't included.
"""
import io, json, math, os, struct, sys
from collections import Counter
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from ds1_formats import read_crg1, read_bxf3, read_tpf, read_flver, read_msb

MAX_TEX = 1024


def tex_key(path):
    return path.replace("\\", "/").split("/")[-1].rsplit(".", 1)[0].lower()


def euler_quat(rx, ry, rz):
    """MSB rotation (degrees, X then Z then Y) as an [x, y, z, w] quaternion."""
    def axis(a, i):
        h = math.radians(a) / 2
        q = [0.0, 0.0, 0.0, math.cos(h)]
        q[i] = math.sin(h)
        return q
    def mul(a, b):
        ax, ay, az, aw = a; bx, by, bz, bw = b
        return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
                aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]
    return mul(axis(ry, 1), mul(axis(rz, 2), axis(rx, 0)))


class GLB:
    def __init__(self):
        self.bin = bytearray()
        self.j = {"asset": {"version": "2.0", "generator": "uma3d ds1_to_glb"}, "scene": 0, "scenes": [{"nodes": [0]}],
                  "nodes": [], "meshes": [], "materials": [], "textures": [], "images": [], "samplers": [{}],
                  "accessors": [], "bufferViews": [], "buffers": [{}]}

    def view(self, data, target=None):
        while len(self.bin) % 4: self.bin.append(0)
        v = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target: v["target"] = target
        self.bin += data
        self.j["bufferViews"].append(v)
        return len(self.j["bufferViews"]) - 1

    def accessor(self, arr, kind, target, minmax=False):
        ct = {np.float32: 5126, np.uint16: 5123, np.uint32: 5125}[arr.dtype.type]
        a = {"bufferView": self.view(arr.tobytes(), target), "componentType": ct, "count": len(arr), "type": kind}
        if minmax:
            a["min"], a["max"] = arr.min(0).tolist(), arr.max(0).tolist()
        self.j["accessors"].append(a)
        return len(self.j["accessors"]) - 1

    def write(self, path):
        while len(self.bin) % 4: self.bin.append(0)
        self.j["buffers"][0]["byteLength"] = len(self.bin)
        for k in ("textures", "images", "materials"):
            if not self.j[k]: del self.j[k]
        js = json.dumps(self.j, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(self.bin)))
            f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
            f.write(struct.pack("<II", len(self.bin), 0x004E4942) + self.bin)


def convert(src, dst):
    files = read_crg1(src)["Files"]
    msb = next(v for k, v in files.items() if k.lower().endswith(".msb"))
    models, parts = read_msb(msb)

    # Every texture the map can see: the BHD/BDT packs and any loose .tpf(.dcx).
    dds = {}
    for k, v in files.items():
        kl = k.lower()
        if kl.endswith(".tpfbhd"):
            for tpf in read_bxf3(v, files[k[:-3] + "bdt"]).values():
                dds.update({n.lower(): d for n, d in read_tpf(tpf).items()})
        elif ".tpf" in kl and not kl.endswith(("bhd", "bdt")):
            dds.update({n.lower(): d for n, d in read_tpf(v).items()})
    flvers = {k.split("/")[-1].split(".")[0][:7]: k for k in files if k.lower().endswith(".flver.dcx")}

    g = GLB()
    root = {"name": os.path.splitext(os.path.basename(dst))[0], "children": []}
    g.j["nodes"].append(root)
    images, mats, meshes = {}, {}, {}
    missing_tex, missing_model, tri_total = Counter(), Counter(), 0

    def image(key, alpha):
        if (key, alpha) in images: return images[(key, alpha)]
        idx = None
        if key in dds:
            try:
                im = Image.open(io.BytesIO(dds[key]))
                im.load()
                if max(im.size) > MAX_TEX:
                    s = MAX_TEX / max(im.size)
                    im = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)
                buf = io.BytesIO()
                if alpha:
                    im.convert("RGBA").save(buf, "PNG", optimize=True); mime = "image/png"
                else:
                    im.convert("RGB").save(buf, "JPEG", quality=85); mime = "image/jpeg"
                g.j["images"].append({"bufferView": g.view(buf.getvalue()), "mimeType": mime, "name": key})
                g.j["textures"].append({"source": len(g.j["images"]) - 1, "sampler": 0})
                idx = len(g.j["textures"]) - 1
            except Exception as e:
                print(f"  texture {key}: {e}")
        else:
            missing_tex[key] += 1
        images[(key, alpha)] = idx
        return idx

    def material(m, cull):
        diffuse = next((p for t, p in m["textures"] if t == "g_Diffuse" and p), "")
        mtd = m["mtd"].lower()
        alpha = "_alp" in mtd or "_edge" in mtd
        key = (tex_key(diffuse), alpha, cull)
        if key in mats: return mats[key]
        mat = {"name": key[0] or m["name"], "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        tex = image(key[0], alpha) if key[0] else None
        if tex is not None: mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": tex}
        if alpha: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        if not cull or alpha: mat["doubleSided"] = True
        g.j["materials"].append(mat)
        mats[key] = len(g.j["materials"]) - 1
        return mats[key]

    def mesh(model):
        if model in meshes: return meshes[model]
        nonlocal tri_total
        prims = []
        for sm in read_flver(files[flvers[model]]):
            if not len(sm["tris"]) or "pos" not in sm: continue
            used = np.unique(sm["tris"])
            remap = np.zeros(len(sm["pos"]), np.int64); remap[used] = np.arange(len(used))
            tris = remap[sm["tris"]]  # DS1 winds clockwise; mirroring X makes it glTF's counter-clockwise
            flipx = np.array([-1, 1, 1], np.float32)
            attrs = {"POSITION": g.accessor(sm["pos"][used].astype(np.float32) * flipx, "VEC3", 34962, True)}
            if "nrm" in sm:
                n = sm["nrm"][used].astype(np.float32)
                n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-6) * flipx
                attrs["NORMAL"] = g.accessor(n, "VEC3", 34962)
            if "uv" in sm: attrs["TEXCOORD_0"] = g.accessor(sm["uv"][used].astype(np.float32), "VEC2", 34962)
            it = np.uint16 if len(used) < 65536 else np.uint32
            prims.append({"attributes": attrs, "indices": g.accessor(tris.astype(it).ravel(), "SCALAR", 34963),
                          "material": material(sm["material"], sm["cull"])})
            tri_total += len(tris)
        if prims:
            g.j["meshes"].append({"name": model, "primitives": prims})
            meshes[model] = len(g.j["meshes"]) - 1
        else:
            meshes[model] = None
        return meshes[model]

    placed = 0
    for p in parts:
        if p["type"] != 0: continue  # map pieces only
        if p["model"] not in flvers:
            missing_model[p["model"]] += 1
            continue
        mi = mesh(p["model"])
        if mi is None: continue
        qx, qy, qz, qw = euler_quat(*p["rot"])
        x, y, z = p["pos"]
        node = {"name": p["name"], "mesh": mi, "translation": [-x, y, z], "rotation": [qx, -qy, -qz, qw]}
        if tuple(p["scale"]) != (1, 1, 1): node["scale"] = list(p["scale"])
        g.j["nodes"].append(node)
        root["children"].append(len(g.j["nodes"]) - 1)
        placed += 1

    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    g.write(dst)
    print(f"{dst}: {placed} pieces, {len(g.j['meshes'])} meshes, {tri_total:,} triangles (unique), "
          f"{len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if missing_model: print("  models not in the archive:", dict(missing_model))
    if missing_tex: print("  textures not found:", sorted(missing_tex))


if __name__ == "__main__":
    convert(sys.argv[1], sys.argv[2])
