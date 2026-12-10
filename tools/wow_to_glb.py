"""Turn World of Warcraft's Ironforge (from noclip's streamed "sheep" archive capture) into one .glb.

    python tools/wow_to_glb.py <sheep0 folder> <out.glb> [wdt file id] [tile x] [tile y]
    python tools/wow_to_glb.py --library

The sheep index (index.shp: u32 count, then per file u32 fileDataID, u64 name hash, u16 data file,
u32 offset, u32 size) points into dataN.baa archives whose downloaded byte ranges are in dataN.baa.ranges/.
From the continent WDT (775971, Azeroth) this takes ADT tile (33, 40): its terrain (MCNK heights, the base
texture layer only) and every WMO the obj0 ADT places (Ironforge and other buildings: groups' MOVT/MOVI/MOTV
with MOMT materials' first texture, BLP1-3 decoded). M2 doodads, liquids and the sky aren't included.
Output is noclip's placement space (Y up); units are yards (~0.91 m), so the library entry scales by 0.9144.
"""
import bisect, math, os, re, struct, sys, urllib.request
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals

MAP_SIZE = 17066.0
TILE = 533.3333333
CHUNK = TILE / 16
UNITSZ = CHUNK / 8


class Sheep:
    def __init__(self, folder):
        self.folder = folder
        d = open(os.path.join(folder, "index.shp"), "rb").read()
        n = struct.unpack_from("<I", d, 0)[0]
        a = np.frombuffer(d, np.dtype([("id", "<u4"), ("hash", "<u8"), ("file", "<u2"), ("start", "<u4"), ("size", "<u4")]), count=n, offset=4)
        self.entries = {int(r["id"]): (int(r["file"]), int(r["start"]), int(r["size"])) for r in a}
        self.ranges = {}

    def get(self, fid):
        e = self.entries.get(fid)
        if e is None: return None
        f, start, size = e
        folder = os.path.join(self.folder, f"data{f}.baa.ranges")
        if folder not in self.ranges:
            rs = []
            if os.path.isdir(folder):
                for fn in os.listdir(folder):
                    m = re.match(r"(\d+)-(\d+)\.bin$", fn)
                    if m: rs.append((int(m[1]), int(m[2]), os.path.join(folder, fn)))
            self.ranges[folder] = sorted(rs)
        for s, e2, fn in self.ranges[folder]:
            if s <= start and start + size - 1 <= e2:
                with open(fn, "rb") as fh:
                    fh.seek(start - s); return fh.read(size)
        # Fetch missing range from noclip.website and cache it locally
        end = start + size - 1
        os.makedirs(folder, exist_ok=True)
        url = f"https://z.noclip.website/WorldOfWarcraft/sheep0/data{f}.baa"
        try:
            req = urllib.request.Request(url, headers={"Range": f"bytes={start}-{end}", "User-Agent": "uma3d"})
            data = urllib.request.urlopen(req, timeout=30).read()
            fn = os.path.join(folder, f"{start}-{end}.bin")
            with open(fn, "wb") as fh:
                fh.write(data)
            self.ranges[folder].append((start, end, fn))
            return data
        except Exception:
            return None


def chunks(d):
    """IFF-ish chunks (reversed fourcc) -> list of (tag, data)."""
    out, o = [], 0
    while o + 8 <= len(d):
        tag = d[o:o + 4][::-1].decode("latin-1"); size = struct.unpack_from("<I", d, o + 4)[0]
        out.append((tag, d[o + 8:o + 8 + size])); o += 8 + size
    return out


def blp(d):
    if not d or d[:4] != b"BLP2": return None
    comp, adepth, atype, mips = d[8:12]
    w, h = struct.unpack_from("<II", d, 12)
    off, size = struct.unpack_from("<I", d, 20)[0], struct.unpack_from("<I", d, 84)[0]
    raw = d[off:off + size]
    try:
        if comp == 2:
            mode = 1 if atype == 0 else 2 if atype == 1 else 3
            aw, ah = max(4, w), max(4, h)
            return Image.frombytes("RGBA", (aw, ah), raw, "bcn", mode).crop((0, 0, w, h))
        if comp == 3:
            return Image.frombytes("RGBA", (w, h), raw[:w * h * 4], "raw", "BGRA")
        if comp == 1:
            pal = np.frombuffer(d, np.uint8, count=1024, offset=148).reshape(256, 4)[:, [2, 1, 0, 3]].copy()
            idx = np.frombuffer(raw, np.uint8, count=w * h)
            rgba = pal[idx].reshape(h, w, 4).copy()
            if adepth == 8: rgba[..., 3] = np.frombuffer(raw, np.uint8, count=w * h, offset=w * h).reshape(h, w)
            elif adepth == 1:
                bits = np.unpackbits(np.frombuffer(raw, np.uint8, offset=w * h), bitorder="little")[:w * h]
                rgba[..., 3] = (bits.reshape(h, w) * 255)
            else: rgba[..., 3] = 255
            return Image.fromarray(rgba, "RGBA")
    except Exception:
        return None
    return None


def rot_zyx(rx, ry, rz):
    cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Rz @ Ry @ Rx


def adt_to_placement(p):
    return np.stack([MAP_SIZE - p[..., 1], p[..., 2], MAP_SIZE - p[..., 0]], -1)


def convert(folder, dst, wdt_id=775971, tx=33, ty=40):
    sheep = Sheep(folder)
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    tex_cache, geo = {}, {}

    def material(fid, blend=0):
        key = (fid, blend > 0)
        if key in tex_cache: return tex_cache[key]
        mat = {"name": f"{fid}", "doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        im = blp(sheep.get(fid)) if fid else None
        if im is not None:
            has_a = blend > 0 and bool((np.asarray(im)[..., 3] < 250).any())
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": g.image(im, str(fid), has_a)}
            if has_a: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        else:
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.55, 0.55, 0.55, 1]
        g.j["materials"].append(mat)
        tex_cache[key] = len(g.j["materials"]) - 1
        return tex_cache[key]

    wdt = dict(chunks(sheep.get(wdt_id)))
    maid = np.frombuffer(wdt["MAID"], "<u4").reshape(64, 64, 8)
    root_id, obj0_id, obj1_id, tex0_id = (int(v) for v in maid[ty, tx][:4])
    # Terrain: root ADT MCNKs (heights) + tex0 MCNK layers (base texture).
    root = sheep.get(root_id)
    tex0 = sheep.get(tex0_id)
    tex_ids, layers = [], []
    if tex0:
        for tag, data in chunks(tex0):
            if tag == "MDID": tex_ids = list(np.frombuffer(data, "<u4"))
            elif tag == "MCNK":
                first = None
                for t2, d2 in chunks(data):
                    if t2 == "MCLY" and len(d2) >= 4: first = struct.unpack_from("<I", d2, 0)[0]
                layers.append(first)
    terrain_tris = 0
    if root:
        ci = 0
        for tag, data in chunks(root):
            if tag != "MCNK": continue
            pos = np.array(struct.unpack_from("<3f", data, 0x68))
            sub = dict(chunks(data[0x80:]))
            if "MCVT" not in sub: ci += 1; continue
            hts = np.frombuffer(sub["MCVT"], "<f4", count=145)
            P, UV = [], []
            k = 0
            for row in range(17):
                n = 8 if row % 2 else 9
                for col in range(n):
                    x = pos[0] - row * UNITSZ * 0.5
                    y = pos[1] - col * UNITSZ - (UNITSZ * 0.5 if row % 2 else 0)
                    P.append((x, y, pos[2] + hts[k])); UV.append((col + (0.5 if row % 2 else 0), row * 0.5)); k += 1
            P = adt_to_placement(np.array(P))
            T = []
            for r in range(8):
                for c in range(8):
                    tl = r * 17 + c; tr = tl + 1; bl = tl + 17; br = bl + 1; m = tl + 9
                    T += [(m, tl, tr), (m, tr, br), (m, br, bl), (m, bl, tl)]
            T = np.array(T)
            lay = layers[ci] if ci < len(layers) else None
            fid = int(tex_ids[lay]) if lay is not None and lay < len(tex_ids) else 0
            mi = material(fid)
            geo.setdefault(mi, []).append((P, np.array(UV, np.float32) / 2, T))
            terrain_tris += len(T)
            ci += 1
    # WMOs placed by obj0.
    obj0 = sheep.get(obj0_id)
    wmo_cache, placed = {}, 0
    for tag, data in chunks(obj0 or b""):
        if tag != "MODF": continue
        for o in range(0, len(data) - 63, 64):
            name_id, uid = struct.unpack_from("<II", data, o)
            px, py, pz, rx, ry, rz = struct.unpack_from("<6f", data, o + 8)
            flags, doodad_set, name_set, scale = struct.unpack_from("<HHHH", data, o + 56)
            if not flags & 0x8: continue  # name ids are file data ids from 8.1 on
            s = scale / 1024 if flags & 0x4 else 1.0
            if name_id not in wmo_cache: wmo_cache[name_id] = read_wmo(sheep, name_id)
            groups, mats = wmo_cache[name_id]
            R = rot_zyx(math.radians(rx), math.radians(ry), math.radians(rz))
            for P, UV, T, MI in groups:
                Pp = np.stack([P[:, 1], P[:, 2], P[:, 0]], 1) * s  # model -> placement axes
                Pw = Pp @ R.T + np.array([px, py, pz])
                for m in np.unique(MI):
                    sel = T[MI == m]
                    if m >= len(mats): continue
                    tfid, blend = mats[m]
                    used = np.unique(sel)
                    remap = np.zeros(len(Pw), np.int64); remap[used] = np.arange(len(used))
                    geo.setdefault(material(tfid, blend), []).append((Pw[used], UV[used], remap[sel]))
            placed += 1
    total, allp = 0, []
    for mi, parts in geo.items():
        P = np.concatenate([p[0] for p in parts]); U = np.concatenate([p[1] for p in parts])
        offs = np.cumsum([0] + [len(p[0]) for p in parts[:-1]])
        T = np.concatenate([p[2] + o for p, o in zip(parts, offs)])
        name = g.j["materials"][mi]["name"]
        g.add_node({"name": name, "mesh": g.add_mesh(name, [g.primitive(P, smooth_normals(P, T), U, T, mi)])})
        total += len(T); allp.append(P)
    g.write(dst)
    print(f"{dst}: tile ({tx}, {ty}), {terrain_tris:,} terrain + WMO triangles = {total:,}, {placed} WMOs, "
          f"{len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def read_wmo(sheep, fid):
    """-> (groups [(pos (model space, Z up), uv, tris, per-tri material)], materials [(texture fid, blend mode)])."""
    d = sheep.get(fid)
    if not d: return [], []
    root = chunks(d)
    mats, gfids = [], []
    for tag, data in root:
        if tag == "MOMT":
            for o in range(0, len(data) - 63, 64):
                flags, shader, blend, tex1 = struct.unpack_from("<IIII", data, o)
                mats.append((tex1, blend))
        elif tag == "GFID":
            gfids = list(np.frombuffer(data, "<u4"))
    groups = []
    for gid in gfids:
        gd = sheep.get(int(gid))
        if not gd: continue
        mogp = next((data for tag, data in chunks(gd) if tag == "MOGP"), None)
        if mogp is None: continue
        sub = {}
        for tag, data in chunks(mogp[0x44:]):
            sub.setdefault(tag, data)
        if "MOVT" not in sub or "MOVI" not in sub: continue
        P = np.frombuffer(sub["MOVT"], "<f4").reshape(-1, 3).astype(np.float64)
        I = np.frombuffer(sub["MOVI"], "<u2").astype(np.int64).reshape(-1, 3)
        UV = np.frombuffer(sub["MOTV"], "<f4").reshape(-1, 2)[:len(P)] if "MOTV" in sub else np.zeros((len(P), 2), np.float32)
        if len(UV) < len(P): UV = np.concatenate([UV, np.zeros((len(P) - len(UV), 2), np.float32)])
        mopy = np.frombuffer(sub.get("MOPY", b""), np.uint8).reshape(-1, 2) if "MOPY" in sub else None
        if mopy is not None and len(mopy) >= len(I):
            MI = mopy[:len(I), 1].astype(np.int64)
            keep = MI != 0xFF
        else:
            MI = np.zeros(len(I), np.int64); keep = np.ones(len(I), bool)
            if "MOBA" in sub:
                for o in range(0, len(sub["MOBA"]) - 23, 24):
                    start, count = struct.unpack_from("<IH", sub["MOBA"], o + 0x0C)
                    MI[start // 3:(start + count) // 3] = sub["MOBA"][o + 0x17]
        I, MI = I[keep], MI[keep]
        I = I[(I < len(P)).all(1)] if len(I) else I
        groups.append((P, UV.copy(), I, MI[:len(I)]))
    return groups, mats


def library():
    from source_to_glb import ROOT, index_add
    folder = os.path.join(ROOT, "Maps", "World of Warcraft", "Ironforge", "WorldOfWarcraft", "sheep0")
    spot = convert(folder, os.path.join(ROOT, "site", "placer-models", "ironforge.glb"))
    index_add("ironforge.glb", "Ironforge", "World of Warcraft", os.path.relpath(folder, ROOT).replace("\\", "/") + ", WDT 775971 tile 33_40", spot, scale=0.9144)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else:
        a = sys.argv[1:]
        convert(a[0], a[1], *(int(x) for x in a[2:5]))
