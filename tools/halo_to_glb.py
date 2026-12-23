"""Turn a Halo: Combat Evolved map (PC/MCC cache file, version 13) into one .glb the stage placer can load.

    python tools/halo_to_glb.py <level.map> <out.glb> [bitmaps.map]
    python tools/halo_to_glb.py --library

Takes every structure BSP the scenario lists: each lightmap material's rendered vertices (from the BSP's
vertex block) and its surfaces, textured with the shader's base map (bitmap tags, pixels from the map or
bitmaps.map; DXT via Pillow). Scenery, vehicles, the skybox and decals aren't included.
Halo's Z up becomes Y up; 1 world unit = 10 feet = 3.048 m.
"""
import io, os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, C as Z_UP_TO_Y_UP

UNIT = 3.048


class Map:
    def __init__(self, path, bitmaps_path):
        self.d = d = open(path, "rb").read()
        self.bm = open(bitmaps_path, "rb").read() if bitmaps_path and os.path.exists(bitmaps_path) else b""
        self.tdo = struct.unpack_from("<I", d, 0x10)[0]
        h = struct.unpack_from("<9I", d, self.tdo)
        self.base = h[0] - 0x28
        self.tags = {}
        arr = self.ptr(h[0])
        for i in range(h[3]):
            c0, _, _, tid, pathp, datap, flags, _ = struct.unpack_from("<4s4s4sIIIII", d, arr + i * 32)
            path = d[self.ptr(pathp):d.index(b"\0", self.ptr(pathp))].decode("latin-1") if pathp else ""
            self.tags[tid] = (c0[::-1].decode("latin-1"), path, datap, flags)

    def ptr(self, a):
        return a - self.base + self.tdo

    def of_class(self, cls):
        return [(tid, t) for tid, t in self.tags.items() if t[0] == cls]


def decode_bitmap(m, tid):
    """First bitmap of a bitm tag as RGBA, or None."""
    t = m.tags.get(tid)
    if not t or t[0] != "bitm": return None
    d = m.d
    o = m.ptr(t[2])
    cnt, p = struct.unpack_from("<II", d, o + 0x60)
    if not cnt: return None
    e = m.ptr(p)
    _, w, h, depth, typ, fmt, flags = struct.unpack_from("<4sHHHHHH", d, e)
    off, size = struct.unpack_from("<II", d, e + 0x18)
    src = m.bm if (flags & 0x100) and m.bm else d
    raw = src[off:off + size]
    try:
        if typ == 2:  # cubemap: first face
            pass
        if fmt == 14: return Image.frombytes("RGBA", (w, h), raw, "bcn", 1)
        if fmt == 15: return Image.frombytes("RGBA", (w, h), raw, "bcn", 2)
        if fmt == 16: return Image.frombytes("RGBA", (w, h), raw, "bcn", 3)
        if fmt in (10, 11): return Image.frombytes("RGBA", (w, h), raw[:w * h * 4], "raw", "BGRA" if fmt == 11 else "BGRX")
        if fmt == 6: return Image.frombytes("RGB", (w, h), raw[:w * h * 2], "raw", "BGR;16").convert("RGBA")
        if fmt == 8: return Image.frombytes("RGB", (w, h), raw[:w * h * 2], "raw", "BGR;15").convert("RGBA")
        if fmt == 9:
            v = np.frombuffer(raw[:w * h * 2], "<u2").reshape(h, w).astype(np.uint32)
            a = np.stack([(v >> 8) & 15, (v >> 4) & 15, v & 15, v >> 12], -1) * 17
            return Image.fromarray(a.astype(np.uint8), "RGBA")
        if fmt in (0, 1, 2):
            v = np.frombuffer(raw[:w * h], np.uint8).reshape(h, w)
            if fmt == 0: return Image.fromarray(np.dstack([np.full_like(v, 255)] * 3 + [v]), "RGBA")
            return Image.fromarray(np.dstack([v, v, v, np.full_like(v, 255) if fmt == 1 else v]), "RGBA")
        if fmt == 3:
            v = np.frombuffer(raw[:w * h * 2], np.uint8).reshape(h, w, 2)
            return Image.fromarray(np.dstack([v[..., 0]] * 3 + [v[..., 1]]), "RGBA")
    except Exception as ex:
        print(f"  bitmap {t[1]}: {ex}")
    return None


def shader_base_map(m, sid):
    """The shader's base/diffuse bitmap tag id and whether it's alpha tested / transparent."""
    t = m.tags.get(sid)
    if not t: return None, False, False
    cls, d = t[0], m.d
    o = m.ptr(t[2])
    if cls == "senv":
        flags = struct.unpack_from("<H", d, o + 0x28)[0]
        tid = struct.unpack_from("<I", d, o + 0x88 + 12)[0]
        return tid, bool(flags & 1), False
    # Others: the first bitmap reference in the shader or in the first block it points to.
    def scan(start, length):
        for k in range(start, start + length, 4):
            if d[k:k + 4] == b"mtib":
                tid = struct.unpack_from("<I", d, k + 12)[0]
                if tid in m.tags: return tid
        return None
    tid = scan(o + 0x28, 0x200)
    if tid is None:
        for k in range(o + 0x28, o + 0x100, 4):
            c, p = struct.unpack_from("<II", d, k)
            if 0 < c < 16 and m.base <= p < m.base + 0x10000000:
                tid = scan(m.ptr(p), 0x100)
                if tid: break
    transparent = cls in ("schi", "scex", "sotr", "sgla", "swat")
    return tid, cls in ("schi", "scex", "sotr"), transparent


def convert(path, dst, bitmaps=None):
    m = Map(path, bitmaps)
    d = m.d
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    scn = m.of_class("scnr")[0][1]
    so = m.ptr(scn[2])
    nb, bp = struct.unpack_from("<II", d, so + 0x5A4)
    mats, tri_total, allp = {}, 0, []

    def material(sid):
        if sid in mats: return mats[sid]
        tid, alpha_test, transparent = shader_base_map(m, sid)
        name = m.tags[sid][1].split("\\")[-1] if sid in m.tags else "?"
        mat = {"name": name, "doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        im = decode_bitmap(m, tid) if tid else None
        if im is not None:
            has_a = bool((np.asarray(im)[..., 3] < 250).any()) and (alpha_test or transparent)
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": g.image(im, m.tags[tid][1].split("\\")[-1], has_a)}
            if has_a: mat["alphaMode"], mat["alphaCutoff"] = ("MASK", 0.5) if alpha_test else ("BLEND", None)
            if mat.get("alphaCutoff", 0) is None: mat.pop("alphaCutoff")
        else:
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.55, 0.55, 0.55, 1]
        if m.tags.get(sid, ("",))[0] == "swat":
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.2, 0.35, 0.45, 0.6]; mat["alphaMode"] = "BLEND"
        g.j["materials"].append(mat)
        mats[sid] = len(g.j["materials"]) - 1
        return mats[sid]

    for k in range(nb):
        e = m.ptr(bp) + k * 32
        fo, sz, addr = struct.unpack_from("<III", d, e)
        B = lambda a: a - addr + fo
        sbsp, vsize, voff = struct.unpack_from("<III", d, fo)
        s = B(sbsp)
        ns, sp = struct.unpack_from("<II", d, s + 0xF8)
        surfaces = np.frombuffer(d, "<u2", count=ns * 3, offset=B(sp)).reshape(ns, 3).astype(np.int64)
        nl, lp = struct.unpack_from("<II", d, s + 0x104)
        by_mat = {}
        for i in range(nl):
            le = B(lp) + i * 32
            mc, mp = struct.unpack_from("<II", d, le + 0x14)
            for j in range(mc):
                mo = B(mp) + j * 256
                sid = struct.unpack_from("<I", d, mo + 0xC)[0]
                first, count = struct.unpack_from("<ii", d, mo + 0x14)
                vcount, vofs = struct.unpack_from("<II", d, mo + 0xB4)
                if not count or not vcount: continue
                if m.tags.get(sid, ("",))[0] in ("ssky",): continue
                v = np.frombuffer(d, "<f4", count=vcount * 14, offset=voff + vofs).reshape(vcount, 14)
                tris = surfaces[first:first + count]
                tris = tris[(tris < vcount).all(1)][:, ::-1]
                pos = (v[:, 0:3].astype(np.float64) @ Z_UP_TO_Y_UP.T) * UNIT
                nrm = v[:, 3:6].astype(np.float64) @ Z_UP_TO_Y_UP.T
                by_mat.setdefault(material(sid), []).append((pos, nrm, v[:, 12:14].copy(), tris))
        prims = []
        for gm, parts in by_mat.items():
            P = np.concatenate([p[0] for p in parts]); N = np.concatenate([p[1] for p in parts]); U = np.concatenate([p[2] for p in parts])
            offs = np.cumsum([0] + [len(p[0]) for p in parts[:-1]])
            T = np.concatenate([p[3] + o for p, o in zip(parts, offs)])
            prims.append(g.primitive(P, N, U, T, gm))
            tri_total += len(T); allp.append(P)
        if prims:
            name = m.tags.get(struct.unpack_from("<I", d, e + 16 + 12)[0], ("", f"bsp{k}"))[1].split("\\")[-1]
            g.add_node({"name": name, "mesh": g.add_mesh(name, prims)})
    g.write(dst)
    print(f"{dst}: {nb} BSPs, {tri_total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    # Start: the first player starting location (scenario +0x354), else the middle.
    try:
        c, p = struct.unpack_from("<II", d, so + 0x354)
        if c:
            x, y, z = struct.unpack_from("<3f", d, m.ptr(p))
            return [round(float(v), 2) for v in (np.array([x, y, z]) @ Z_UP_TO_Y_UP.T) * UNIT]
    except Exception:
        pass
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def library():
    from source_to_glb import ROOT, index_add, slug
    game = "Halo"
    gdir = os.path.join(ROOT, "Maps", game)
    bitmaps = os.path.join(ROOT, "Maps", "Shaders", "Halo", "Shared", "Halo1", "maps", "bitmaps.map")
    for mp in sorted(os.listdir(gdir)):
        maps = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.endswith(".map")]
        if not maps: continue
        file = slug("halo " + mp) + ".glb"
        print(f"== {game} / {mp}")
        spot = convert(maps[0], os.path.join(ROOT, "site", "placer-models", file), bitmaps)
        index_add(file, mp, game, os.path.relpath(maps[0], ROOT).replace("\\", "/") + ", spot = the first player start", spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
