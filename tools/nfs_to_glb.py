"""Turn a neighbourhood of Need for Speed: Most Wanted (2005, PC)'s Rockport into one .glb the stage placer can load.

    python tools/nfs_to_glb.py <TRACKS folder> <GLOBAL folder> <out.glb> [region count] [x z]
    python tools/nfs_to_glb.py --library

A port of noclip.website's loader (src/NeedForSpeedMostWanted: datanode.ts, map.ts, region.ts): the whole
city is ~0.5 GB of streamed regions, so this takes the N regular regions nearest a point (default: the 12
nearest the middle of the city) from STREAML2RA.BUN, with their instance lists placing models from those
regions, the shared dependency/global regions and InGameA/B.bun; textures are the models' diffuse maps
(DXT1/3/5, A8R8G8B8). Shadows, hidden/animation objects, barriers and the sky are left out.
NFS's Z up is turned to Y up (noclip's viewer axes); units are metres.
"""
import os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals


class Node:
    def __init__(self, d, typ=0xFFFFFFFF):
        self.d, self.type, self.children = d, typ, []

    def parse(self):
        o, d = 0, self.d
        while o + 8 <= len(d):
            t, ln = struct.unpack_from("<II", d, o); o += 8
            if t:
                pad = 0
                while pad < ln and d[o + pad:o + pad + 4] == b"\x11\x11\x11\x11": pad += 4
                c = Node(d[o + pad:o + ln], t)
                self.children.append(c)
                if t & 0x80000000: c.parse()
            o += ln
        return self

    def kids(self, t):
        return [c for c in self.children if c.type == t]


def viewer(v):
    """NFS (x, y, z) -> noclip viewer (-x, z, y)."""
    return np.stack([-v[..., 0], v[..., 2], v[..., 1]], -1)


class City:
    def __init__(self):
        self.textures, self.models = {}, {}

    def add_textures(self, root):
        for tc in root.kids(0xB3300000):
            info, hdr = tc.children[0].children[2].d, tc.children[0].children[3].d
            data = tc.children[1].children[1].d
            for i in range(len(hdr) // 0x20):
                o = i * 0x7C
                tid = struct.unpack_from("<I", info, o + 0x24)[0]
                if tid in self.textures: continue
                fmt = struct.unpack_from(">I", hdr, i * 0x20 + 0x14)[0]
                off = struct.unpack_from("<I", info, o + 0x30)[0]
                w, h = struct.unpack_from("<HH", info, o + 0x44)
                wrap = info[o + 0x4F]
                tr = struct.unpack_from("<H", info, o + 0x55)[0]
                alpha_test = (tr & 0xFF) == 1 or ((tr & 0xFF) == 2 and tr != 2)
                self.textures[tid] = (data, off, fmt, w, h, wrap, alpha_test, tr >> 8)

    def add_models(self, root):
        for mc in root.kids(0x80134000):
            for mn in mc.children[1:]:
                if mn.type != 0x80134010: continue
                mid = struct.unpack_from("<I", mn.children[0].d, 0x10)[0]
                if mid not in self.models: self.models[mid] = mn

    def texture_image(self, tid):
        t = self.textures.get(tid)
        if t is None: return None
        data, off, fmt, w, h, wrap, at, ttype = t
        try:
            if fmt in (0x44585431, 0x44585433, 0x44585435):
                mode = {0x44585431: 1, 0x44585433: 2, 0x44585435: 3}[fmt]
                size = max(1, w // 4) * max(1, h // 4) * (8 if mode == 1 else 16)
                im = Image.frombytes("RGBA", (w, h), data[off:off + size], "bcn", mode)
            elif fmt == 0x15000000:
                im = Image.frombytes("RGBA", (w, h), data[off:off + w * h * 4], "raw", "BGRA")
            elif fmt == 0x29000000:
                v = np.frombuffer(data, np.uint8, count=w * h, offset=off).reshape(h, w)
                im = Image.fromarray(np.dstack([v, v, v, np.full_like(v, 255)]), "RGBA")
            else:
                return None
        except Exception:
            return None
        return im, ((10497 if wrap & 1 else 33071), (10497 if wrap & 2 else 33071)), at, ttype

    def model_parts(self, mid):
        """-> [(texture id, pos, nrm, uv, colour, tris)] in model space (NFS axes)."""
        mn = self.models.get(mid)
        if mn is None: return []
        if not hasattr(mn, "_parts"):
            parts = []
            try:
                name = mn.children[0].d[0xA0:0xA6].decode("latin-1").upper()
                mesh = mn.kids(0x80134100)[0]
                hdr = mesh.children[0].d
                nsub, icount = struct.unpack_from("<i", hdr, 0x10)[0], struct.unpack_from("<i", hdr, 0x2C)[0]
                ind = np.frombuffer(mesh.children[2].d, "<u2", count=icount).astype(np.int64)
                tl = mn.children[1].d
                texlist = [struct.unpack_from("<I", tl, i * 8)[0] for i in range(len(tl) // 8)]
                sd = mesh.children[1].d
                voff, vli, base = 0, 0, 0x18
                if name == "SHADOW" or name.startswith("ANM"): raise StopIteration
                for _ in range(nsub):
                    shader = struct.unpack_from("<i", sd, base + 0x18)[0]
                    vcount, tcount, ioff = struct.unpack_from("<iii", sd, base + 0x24)
                    stride = 0x24 if shader in (0, 5, 6) else 0x2C if shader == 19 else 0x3C
                    tex = texlist[sd[base]] if sd[base] < len(texlist) else None
                    base += 0x68
                    vlist_i = vli
                    vl = mesh.children[3 + vli].d
                    if (voff + vcount) * stride == len(vl): voff, vli = 0, vli + 1
                    else: voff += vcount
                    n = len(vl) // stride
                    raw = np.frombuffer(vl, np.uint8, count=n * stride).reshape(n, stride)
                    f = raw.view(np.float32) if stride % 4 == 0 else None
                    pos = f[:, 0:3].astype(np.float64); nrm = f[:, 3:6].astype(np.float64); uv = f[:, 7:9].copy()
                    col = raw[:, 0x18:0x1C][:, [2, 1, 0, 3]].astype(np.float32) / 255
                    tri = ind[ioff:ioff + tcount * 3].reshape(-1, 3)
                    tri = tri[(tri < n).all(1)]
                    if tex is None or not len(tri): continue
                    used = np.unique(tri)
                    remap = np.zeros(n, np.int64); remap[used] = np.arange(len(used))
                    parts.append((tex, pos[used], nrm[used], uv[used], col[used], remap[tri]))
            except (StopIteration, IndexError, struct.error, ValueError):
                pass
            mn._parts = parts
        return mn._parts


def convert(tracks, glob, dst, count=12, center=None):
    base = Node(open(os.path.join(tracks, "L2RA.BUN"), "rb").read()).parse()
    stream_path = os.path.join(tracks, "STREAML2RA.BUN")
    city = City()
    for f in ("InGameA.bun", "InGameB.bun", "GLOBALB.bun"):
        p = os.path.join(glob, f)
        if os.path.exists(p):
            n = Node(open(p, "rb").read()).parse(); city.add_textures(n); city.add_models(n)
    city.add_textures(base); city.add_models(base)
    # Regions: data sections and bounds.
    rdef = base.kids(0x80034150)[0]
    dsec = base.kids(0x00034110)[0].d
    sections = {}
    for o in range(0, len(dsec) - 0x5B, 0x5C):
        rid = struct.unpack_from("<i", dsec, o + 8)[0]
        sections[rid] = struct.unpack_from("<ii", dsec, o + 0x14)
    bounds, rb = {}, rdef.children[1].d
    o = 0
    while o + 0x24 <= len(rb):
        rid = struct.unpack_from("<h", rb, o + 8)[0]
        x0, y0, x1, y1 = struct.unpack_from("<4f", rb, o + 0xC)
        nv = rb[o + 0xA]
        bounds[rid] = ((x0 + x1) / 2, (y0 + y1) / 2)
        o += 0x24 + nv * 8
    # Regular regions: id r (r % 100 < 40) plus its upper part r + 40; 80-99 are panoramas.
    regular = [r for r in bounds if r < 2200 and r % 100 < 40 and (r in sections or r + 40 in sections)]
    if not center:
        pts = np.array([bounds[r] for r in regular])
        center = np.median(pts, 0)
    chosen = sorted(regular, key=lambda r: (bounds[r][0] - center[0]) ** 2 + (bounds[r][1] - center[1]) ** 2)[:count]
    stream = open(stream_path, "rb")

    def load(rid):
        if rid not in sections: return None
        off, ln = sections[rid]
        stream.seek(off)
        return Node(stream.read(ln)).parse()

    # Shared regions first (dependencies + globals, except the sky region), then the chosen ones.
    shared = [r for r in sections if r >= 2200 and r != 2600]
    for r in shared:
        n = load(r)
        if n: city.add_textures(n); city.add_models(n)
    region_nodes = {}
    for r in chosen:
        for part in (r, r + 40):
            n = load(part)
            if n: city.add_textures(n); city.add_models(n); region_nodes[part] = n
    stream.close()

    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    mats, geo = {}, {}

    def material(tid):
        if tid in mats: return mats[tid]
        mat = {"name": f"{tid:08X}", "doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        r = city.texture_image(tid)
        if r is None:
            mats[tid] = None
            return None
        im, wrap, at, ttype = r
        has_a = bool((np.asarray(im)[..., 3] < 250).any())
        mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": g.image(im, mat["name"], has_a and (at or ttype == 1), wrap)}
        if ttype in (2, 3): mats[tid] = None; return None  # additive / subtractive decals and glows
        if ttype == 1 and has_a: mat["alphaMode"] = "BLEND"
        elif at and has_a: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        g.j["materials"].append(mat)
        mats[tid] = len(g.j["materials"]) - 1
        return mats[tid]

    placed = 0
    for rid, n in region_nodes.items():
        for il in n.kids(0x80034100):
            ml = il.children[2].d
            model_ids = [struct.unpack_from("<I", ml, i * 0x48 + 0x18)[0] for i in range(len(ml) // 0x48)]
            loc = il.children[1].d
            for i in range(len(loc) // 0x40):
                o = i * 0x40
                flags = struct.unpack_from("<I", loc, o + 0x18)[0]
                if ((flags >> 16) & 0xFF) == 4: continue           # shadows / hidden
                if (flags & 0xFF0FFFFF) == 0x2008070: continue      # track barriers
                if (flags & 0xF) == 0x2: continue                   # hidden
                t = np.array(struct.unpack_from("<3f", loc, o + 0x20))
                rv = np.array(struct.unpack_from("<9h", loc, o + 0x2C), np.float64) / 8192
                R = rv.reshape(3, 3).T  # stored column by column
                mi = struct.unpack_from("<H", loc, o + 0x2C + 18)[0]
                if mi >= len(model_ids): continue
                for tid, P, N, UV, Cc, T in city.model_parts(model_ids[mi]):
                    m = material(tid)
                    if m is None: continue
                    p = viewer(P @ R.T + t)
                    nn = viewer(N @ R.T)
                    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-9)
                    geo.setdefault(m, []).append((p, nn, UV, Cc, T))
                placed += 1
    total, allp = 0, []
    for mi, parts in geo.items():
        P = np.concatenate([x[0] for x in parts]); N = np.concatenate([x[1] for x in parts]); U = np.concatenate([x[2] for x in parts])
        Cc = np.concatenate([x[3] for x in parts]).copy()
        offs = np.cumsum([0] + [len(x[0]) for x in parts[:-1]])
        T = np.concatenate([x[4] + o for x, o in zip(parts, offs)])
        Cc[:, :3] = np.maximum(Cc[:, :3] * 2, 0.25).clip(0, 1)
        if g.j["materials"][mi].get("alphaMode") != "BLEND": Cc[:, 3] = 1
        name = g.j["materials"][mi]["name"]
        g.add_node({"name": name, "mesh": g.add_mesh(name, [g.primitive(P, N, U, T, mi, Cc)])})
        total += len(T); allp.append(P)
    g.write(dst)
    print(f"{dst}: regions {chosen}, {placed} instances, {total:,} triangles, {len(g.j.get('images', []))} textures, "
          f"{os.path.getsize(dst) / 1e6:.1f} MB")
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def library():
    from source_to_glb import ROOT, index_add
    d = os.path.join(ROOT, "Maps", "Need for Speed Most Wanted", "Rockport City", "NeedForSpeedMostWanted")
    spot = convert(os.path.join(d, "TRACKS"), os.path.join(d, "GLOBAL"), os.path.join(ROOT, "site", "placer-models", "rockport-city.glb"))
    index_add("rockport-city.glb", "Rockport City", "Need for Speed Most Wanted",
              os.path.relpath(d, ROOT).replace("\\", "/") + "/TRACKS, the 12 regions nearest the city's middle", spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else:
        a = sys.argv[1:]
        convert(a[0], a[1], a[2], int(a[3]) if len(a) > 3 else 12, (float(a[4]), float(a[5])) if len(a) > 5 else None)
