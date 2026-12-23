"""Turn a SpongeBob SquarePants: Battle for Bikini Bottom (Xbox) level (hbNN.HIP + hbNN.HOP, plus boot.HIP for
shared textures) into one .glb the stage placer can load.

    python tools/bfbb_to_glb.py <level.HIP> <out.glb> [boot.HIP]
    python tools/bfbb_to_glb.py --library

A port of noclip.website's HeavyIron loader (src/HeavyIron/HIP.ts, JSP.ts, rw/rpworld.ts, rw/xbox.ts): the
level's JSP assets (RenderWare clumps of world atomics) with prelit vertex colours, textured from the RWTX
texture dictionaries (Xbox native: palettised, DXT or swizzled 32-bit). Entities (NPCs, pickups, props
placed by ENT assets) and the sky dome aren't included. Y up; 1 unit = 1 m.
"""
import os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals

JSP, RWTX = 0x4A535020, 0x52575458


def read_hip(path):
    """-> list of layers, each a list of (type, bytes)."""
    d = open(path, "rb").read()
    assets, layers = {}, []

    def blocks(start, end):
        o = start
        while o + 8 <= end:
            bid, ln = struct.unpack_from(">II", d, o)
            yield bid, o + 8, min(o + 8 + ln, end)
            o += 8 + ln

    for bid, s, e in blocks(0, len(d)):
        if bid != 0x44494354: continue  # DICT
        for bid2, s2, e2 in blocks(s, e):
            if bid2 == 0x41544F43:  # ATOC
                for bid3, s3, e3 in blocks(s2, e2):
                    if bid3 == 0x41484452:  # AHDR
                        aid, typ, off, size = struct.unpack_from(">IIII", d, s3)
                        assets[aid] = (typ, d[off:off + size], aid)
            elif bid2 == 0x4C544F43:  # LTOC
                for bid3, s3, e3 in blocks(s2, e2):
                    if bid3 == 0x4C484452:  # LHDR
                        typ, n = struct.unpack_from(">II", d, s3)
                        refs = struct.unpack_from(f">{n}I", d, s3 + 8)
                        layers.append([assets[r] for r in refs if r in assets])
    return layers


class RW:
    def __init__(self, d, pos=0):
        self.d, self.pos = d, pos

    def header(self):
        t, ln, lib = struct.unpack_from("<III", self.d, self.pos)
        self.pos += 12
        return t, ln, self.pos + ln

    def find(self, typ, limit=None):
        limit = limit or len(self.d)
        while self.pos + 12 <= limit:
            t, ln, end = self.header()
            if t == typ: return end
            self.pos = end
        return None

    def u32(self):
        v = struct.unpack_from("<I", self.d, self.pos)[0]; self.pos += 4; return v

    def i32(self):
        v = struct.unpack_from("<i", self.d, self.pos)[0]; self.pos += 4; return v

    def arr(self, dt, n):
        a = np.frombuffer(self.d, dt, count=n, offset=self.pos); self.pos += a.nbytes; return a

    def string(self):
        end = self.find(0x02)
        if end is None: return ""
        s = self.d[self.pos:end].split(b"\0")[0].decode("latin-1")
        self.pos = end
        return s


def unswizzle(src, w, h):
    """Xbox swizzled (Morton) -> linear, for (h*w, 4) pixels."""
    mu = mv = 0
    i = j = 1
    while True:
        k = 0
        if i < w: mu |= j; j <<= 1; k = j
        if i < h: mv |= j; j <<= 1; k = j
        i <<= 1
        if not k: break
    def pdep(vals, mask):
        out = np.zeros_like(vals)
        bit = 0
        for b in range(32):
            if mask & (1 << b):
                out |= ((vals >> bit) & 1) << b
                bit += 1
        return out
    xs, ys = np.arange(w), np.arange(h)
    idx = pdep(ys, mv)[:, None] | pdep(xs, mu)[None, :]
    idx = np.minimum(idx, len(src) - 1)
    return src[idx]


def str_hash(s):
    h = 0
    for ch in s:
        c = ord(ch)
        c -= (c & (c >> 1)) & 0x20
        h = (h * 131 + c) & 0xFFFFFFFF
    return h


def read_texdict(d):
    out = {}
    s = RW(d)
    if s.find(0x16) is None: return out
    if s.find(0x01) is None: return out
    n = struct.unpack_from("<H", d, s.pos)[0]; s.pos += 4
    for _ in range(n):
        end = s.find(0x15)
        if end is None: break
        tex_end = end
        if s.find(0x01) is None: break
        plat = s.u32()
        if plat != 5: s.pos = tex_end; continue
        faddr = s.u32()
        name = d[s.pos:s.pos + 32].split(b"\0")[0].decode("latin-1").lower(); s.pos += 64
        fmt, alpha, cube, w, h = struct.unpack_from("<IHHHH", d, s.pos); s.pos += 12
        depth, nmip, typ, dxt = d[s.pos:s.pos + 4]; s.pos += 4
        s.pos += 4
        try:
            pal = None
            if fmt & (0x4000 | 0x2000):
                pal = np.frombuffer(d, np.uint8, count=4 * (32 if fmt & 0x4000 else 256), offset=s.pos).reshape(-1, 4); s.pos += pal.nbytes
            if pal is not None:
                ind = np.frombuffer(d, np.uint8, count=w * h, offset=s.pos)
                px = pal[np.minimum(ind, len(pal) - 1)][:, [2, 1, 0, 3]]
                rgba = unswizzle(px, w, h)
            elif dxt:
                mode = {12: 1, 14: 2, 15: 3}.get(dxt)
                aw, ah = -(-w // 4) * 4, -(-h // 4) * 4
                size = aw * ah // (2 if dxt == 12 else 1)
                im = Image.frombytes("RGBA", (aw, ah), d[s.pos:s.pos + size], "bcn", mode)
                rgba = np.asarray(im)[:h, :w]
            else:
                px = np.frombuffer(d, np.uint8, count=w * h * 4, offset=s.pos).reshape(-1, 4)[:, [2, 1, 0, 3]]
                rgba = unswizzle(px, w, h)
            wrap = {1: 10497, 2: 33648, 3: 33071, 4: 33071}
            out[name or f"#{len(out)}"] = (np.ascontiguousarray(rgba, np.uint8), (wrap.get((faddr >> 8) & 0xF, 10497), wrap.get((faddr >> 12) & 0xF, 10497)), bool(alpha))
        except Exception as e:
            print("  texture", name, e)
        s.pos = tex_end
    return out


def read_clump(d):
    """-> list of (world-space pos, nrm or None, uv, prelit rgba or None, [(material dict, tris)])."""
    s = RW(d)
    if s.find(0x10) is None: return []
    if s.find(0x01) is None: return []
    natom = s.i32(); s.pos += 8
    s.find(0x0E); s.find(0x01)
    nframes = s.i32()
    frames = []
    for _ in range(nframes):
        r = s.arr("<f4", 12).reshape(4, 3).astype(np.float64)
        parent = s.i32(); s.u32()
        m = np.eye(4); m[:3, :3] = r[:3].T; m[:3, 3] = r[3]
        if parent >= 0: m = frames[parent] @ m
        frames.append(m)
    s.find(0x1A); s.find(0x01)
    ngeo = s.i32()
    geos = []
    for _ in range(ngeo):
        s.find(0x0F); s.find(0x01)
        fmt, ntri, nvert, nmorph = s.i32(), s.i32(), s.i32(), s.i32()
        ntc = (fmt & 0xFF0000) >> 16 or (2 if fmt & 0x80 else 1 if fmt & 4 else 0)
        pre = uv = None
        if fmt & 8: pre = s.arr(np.uint8, nvert * 4).reshape(nvert, 4).astype(np.float32) / 255
        if ntc:
            uv = s.arr("<f4", ntc * nvert * 2).reshape(ntc, nvert, 2)[0].copy()
        if ntri: s.pos += ntri * 8
        pos = nrm = None
        for _ in range(nmorph):
            s.pos += 16
            has_p, has_n = s.u32(), s.u32()
            if has_p: pos = s.arr("<f4", nvert * 3).reshape(nvert, 3).astype(np.float64)
            if has_n: nrm = s.arr("<f4", nvert * 3).reshape(nvert, 3).astype(np.float64)
        s.find(0x08); s.find(0x01)
        nmat = s.i32()
        idx = s.arr("<i4", nmat)
        mats = []
        for i in range(nmat):
            if idx[i] >= 0: mats.append(mats[idx[i]]); continue
            mend = s.find(0x07)
            s.find(0x01)
            flags = s.i32(); col = list(d[s.pos:s.pos + 4]); s.pos += 4; s.i32(); textured = s.i32()
            s.pos += 12
            tex = None
            if textured and s.find(0x06, mend) is not None:
                s.find(0x01); s.u32()
                tex = s.string().lower()
                s.string()
            s.pos = mend
            mats.append({"color": [c / 255 for c in col], "tex": tex})
        ext = s.find(0x03)
        meshes = []
        while ext is not None and s.pos < ext:
            t, ln, end = s.header()
            if t == 0x50E:
                mflags, nm, _ = s.u32(), s.u32(), s.u32()
                for _ in range(nm):
                    ni, mi = s.u32(), s.i32()
                    ind = s.arr("<u4", ni).astype(np.int64)
                    if mflags & 1:
                        k = np.arange(len(ind) - 2)
                        tr = np.stack([ind[k], ind[k + 1], ind[k + 2]], 1)
                        odd = k % 2 == 1
                        tr[odd] = tr[odd][:, [1, 0, 2]]
                        tr = tr[(tr[:, 0] != tr[:, 1]) & (tr[:, 1] != tr[:, 2]) & (tr[:, 0] != tr[:, 2])]
                    else:
                        tr = ind[:len(ind) // 3 * 3].reshape(-1, 3)
                    meshes.append((mi, tr))
            s.pos = end
        if ext is not None: s.pos = ext
        geos.append((pos, nrm, uv, pre, mats, meshes, nvert))
    out = []
    for _ in range(natom):
        if s.find(0x14) is None: break
        s.find(0x01)
        fi, gi, flags, _ = s.i32(), s.i32(), s.i32(), s.i32()
        if not flags & 4 or gi >= len(geos): continue
        pos, nrm, uv, pre, mats, meshes, nv = geos[gi]
        if pos is None: continue
        M = frames[fi] if fi < len(frames) else np.eye(4)
        P = pos @ M[:3, :3].T + M[:3, 3]
        N = nrm @ M[:3, :3].T if nrm is not None else None
        out.append((P, N, uv if uv is not None else np.zeros((nv, 2), np.float32), pre, [(mats[mi] if 0 <= mi < len(mats) else {"color": [1] * 4, "tex": None}, tr) for mi, tr in meshes]))
    return out


def convert(hip, dst, boot=None):
    textures = {}
    level = []
    for p in [boot, hip, hip[:-4] + (".HOP" if hip.endswith(".HIP") else ".hop")]:
        if not p or not os.path.exists(p): continue
        for layer in read_hip(p):
            for typ, data, aid in layer:
                if typ == RWTX:
                    t = read_texdict(data)
                    if t: textures[aid] = next(iter(t.values()))
                elif typ == JSP and p != boot: level.append(data)
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    mats, geo, missing = {}, {}, set()

    def material(m):
        key = (m["tex"], tuple(m["color"]))
        if key in mats: return mats[key]
        mat = {"name": m["tex"] or "untextured", "doubleSided": True,
               "pbrMetallicRoughness": {"baseColorFactor": m["color"], "metallicFactor": 0, "roughnessFactor": 1}}
        t = textures.get(str_hash(m["tex"] + ".RW3")) if m["tex"] else None
        if t:
            rgba, wrap, alpha = t
            has_a = bool((rgba[..., 3] < 250).any())
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": g.image(Image.fromarray(rgba, "RGBA"), m["tex"], has_a, wrap)}
            if has_a: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        elif m["tex"]: missing.add(m["tex"])
        if m["color"][3] < 1: mat["alphaMode"] = "BLEND"; mat.pop("alphaCutoff", None)
        g.j["materials"].append(mat)
        mats[key] = len(g.j["materials"]) - 1
        return mats[key]

    for data in level:
        try:
            atoms = read_clump(data)
        except Exception as e:
            print("  clump:", e); continue
        for P, N, UV, PRE, parts in atoms:
            for m, tr in parts:
                tr = tr[(tr < len(P)).all(1)]
                if not len(tr): continue
                used = np.unique(tr)
                remap = np.zeros(len(P), np.int64); remap[used] = np.arange(len(used))
                col = PRE[used] if PRE is not None else np.ones((len(used), 4), np.float32)
                geo.setdefault(material(m), []).append((P[used], N[used] if N is not None else None, UV[used], col, remap[tr]))
    total, allp = 0, []
    for mi, parts in geo.items():
        P = np.concatenate([p[0] for p in parts]); U = np.concatenate([p[2] for p in parts]); Cc = np.concatenate([p[3] for p in parts]).copy()
        offs = np.cumsum([0] + [len(p[0]) for p in parts[:-1]])
        T = np.concatenate([p[4] + o for p, o in zip(parts, offs)])
        N = np.concatenate([p[1] for p in parts]) if all(p[1] is not None for p in parts) else smooth_normals(P, T)
        if g.j["materials"][mi].get("alphaMode") != "BLEND": Cc[:, 3] = 1
        name = g.j["materials"][mi]["name"]
        g.add_node({"name": name, "mesh": g.add_mesh(name, [g.primitive(P, N, U, T, mi, Cc)])})
        total += len(T); allp.append(P)
    g.write(dst)
    print(f"{dst}: {len(level)} JSP assets, {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if missing: print(f"  {len(missing)} textures not found, e.g.", sorted(missing)[:5])
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def library():
    from source_to_glb import ROOT, index_add, slug
    game = "SpongeBob Battle for Bikini Bottom"
    gdir = os.path.join(ROOT, "Maps", game)
    boot = os.path.join(ROOT, "Maps", "Shaders", game, "Shared", "SpongeBobBattleForBikiniBottom", "v2", "boot.HIP")
    for mp in sorted(os.listdir(gdir)):
        hips = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.upper().endswith(".HIP")]
        if not hips: continue
        file = slug("bfbb " + mp) + ".glb"
        print(f"== {game} / {mp}")
        spot = convert(hips[0], os.path.join(ROOT, "site", "placer-models", file), boot)
        index_add(file, mp, game, os.path.relpath(hips[0], ROOT).replace("\\", "/"), spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
