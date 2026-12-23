"""Turn a Jet Set Radio (Dreamcast) stage into one .glb the stage placer can load.

    python tools/jsr_to_glb.py <StageN.crg1> <JETRADIO folder> <out.glb>
    python tools/jsr_to_glb.py --library

A port of noclip.website's loader (src/JetSetRadio: Scenes.ts, Ninja.ts, PVRT.ts, AFS.ts): the stage's
object list (noclip's CRG1 stage data) placing Ninja chunk models from the stage AFS archives, each mesh
textured from its texlist (PVRT textures in the TXP AFS archives: twiddled, VQ or plain 1555/565/4444) and
coloured by its strip/vertex diffuse colours. The skybox isn't included. The game's Y down is flipped
(a half turn about X); about 10 units = 1 m (the library entry scales it by 0.1).
"""
import math, os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals


# ---------------------------------------------------------------- CRG1 (noclip's binary BYML)
def crg1(data):
    assert data[:4] == b"CRG1"
    def strtab(off):
        n = int.from_bytes(data[off + 1:off + 4], "big")
        offs = struct.unpack_from(f">{n}I", data, off + 4)
        return [data[off + o:data.index(b"\0", off + o)].decode("utf-8", "replace") for o in offs]
    keys = strtab(0x10)
    so = struct.unpack_from(">I", data, 8)[0]
    vals = strtab(so) if so else []

    def node(typ, v):
        if typ == 0xA0: return vals[v]
        if typ == 0xC0: return arr(v)
        if typ == 0xC1: return dct(v)
        if typ == 0xD0: return bool(v)
        if typ == 0xD1: return struct.unpack(">i", struct.pack(">I", v))[0]
        if typ == 0xD2: return struct.unpack(">f", struct.pack(">I", v))[0]
        if typ == 0xD3: return v
        if typ == 0xFF: return None
        if typ == 0xCB:
            size, start = int.from_bytes(data[v + 1:v + 4], "big"), v + 4
            return data[start:start + size]
        return (typ, v)

    def arr(off):
        n = int.from_bytes(data[off + 1:off + 4], "big")
        types = data[off + 4:off + 4 + n]
        vo = off + 4 + ((n + 3) & ~3)
        return [node(types[i], struct.unpack_from(">I", data, vo + i * 4)[0]) for i in range(n)]

    def dct(off):
        n = int.from_bytes(data[off + 1:off + 4], "big")
        out = {}
        for i in range(n):
            k, v = struct.unpack_from(">II", data, off + 4 + i * 8)
            out[keys[k >> 8]] = node(k & 0xFF, v)
        return out

    return node(data[struct.unpack_from(">I", data, 12)[0]], struct.unpack_from(">I", data, 12)[0])


def afs(data):
    n = struct.unpack_from("<I", data, 4)[0]
    return [data[o:o + s] for o, s in (struct.unpack_from("<II", data, 8 + i * 8) for i in range(n))]


# ---------------------------------------------------------------- PVR textures
def untwiddle(v):
    out = np.zeros_like(v)
    for i in range(10):
        out |= ((v >> i) & 1) << (2 * i)
    return out


def texel(t, fmt):
    t = t.astype(np.uint32)
    if fmt == 1:
        return np.stack([(t & 0xF800) >> 8, (t & 0x07E0) >> 3, (t & 0x1F) << 3, np.full_like(t, 255)], -1)
    if fmt == 0:
        return np.stack([(t & 0x7C00) >> 7, (t & 0x03E0) >> 2, (t & 0x1F) << 3, np.where(t & 0x8000, 255, 0)], -1)
    return np.stack([(t & 0x0F00) >> 4, t & 0xF0, (t & 0xF) << 4, (t & 0xF000) >> 8], -1)


def pvrt(data, offs):
    """GBIX + PVRT at offs -> RGBA array (largest mip)."""
    assert data[offs:offs + 4] == b"GBIX"
    offs += 8 + struct.unpack_from("<I", data, offs + 4)[0]
    assert data[offs:offs + 4] == b"PVRT"
    fmt, mask, _, _, w, h = struct.unpack_from("<BBBBHH", data, offs + 8)
    src = data[offs + 0x10:]
    twiddled = mask in (1, 2, 0x0D)
    mips = mask in (2, 4, 0x11)
    vq = mask in (3, 4, 0x10, 0x11)
    cb = 0
    if vq:
        cb = 256
        if mask == 0x10: cb = 16 if w <= 16 else 32 if w <= 32 else 128 if w <= 64 else 256
        if mask == 0x11: cb = 16 if w <= 16 else 64 if w <= 32 else 256
    off = cb * 4 * 2 if vq else 0
    if mips:
        n = w.bit_length()
        for k in range(n, 1, -1):
            mw, mh = w >> (k - 1), h >> (k - 1)
            off += max(1, mw * mh // 4) if vq else 2 * mw * mh
    if fmt not in (0, 1, 2): return None
    if vq:
        hw, hh = w // 2, h // 2
        ys, xs = np.mgrid[0:hh, 0:hw]
        code = np.frombuffer(src, np.uint8, count=len(src) - off, offset=off)
        idx = code[np.minimum(untwiddle(ys) | (untwiddle(xs) << 1), len(code) - 1)].astype(np.int64) * 4
        book = np.frombuffer(src, "<u2", count=cb * 4)
        out = np.zeros((h, w, 4), np.uint8)
        for yy in range(2):
            for xx in range(2):
                out[yy::2, xx::2] = texel(book[np.minimum(idx + xx * 2 + yy, len(book) - 1)], fmt)
        return out
    ys, xs = np.mgrid[0:h, 0:w]
    pos = (untwiddle(ys) | (untwiddle(xs) << 1)) if twiddled else (ys * w + xs)
    px = np.frombuffer(src, "<u2", count=(len(src) - off) // 2, offset=off)
    return texel(px[np.minimum(pos, len(px) - 1)], fmt).astype(np.uint8)


# ---------------------------------------------------------------- Ninja chunk models
def chunks(d, offs):
    while 0 <= offs < len(d) - 1:
        header, flags = d[offs], d[offs + 1]; offs += 2
        extra, data = None, None
        if header == 0xFF: yield "end", header, flags, None, None; return
        if header < 8: typ = "bits"
        elif header < 16:
            extra = struct.unpack_from("<H", d, offs)[0]; offs += 2; typ = "tiny"
        else:
            size = struct.unpack_from("<H", d, offs)[0]; offs += 2
            typ = "mat" if header < 32 else "vert" if header < 56 else "vol" if header < 64 else "strip"
            n = size << 2 if typ == "vert" else size << 1
            data = d[offs:offs + n]; offs += n
        if header == 0: typ = "null"
        yield typ, header, flags, extra, data


def argb8(v):
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, ((v >> 24) & 255) / 255]


def vlist(d, offs):
    pos, nrm, col = {}, {}, {}
    for typ, header, flags, extra, data in chunks(d, offs):
        if typ != "vert": continue
        ioff, cnt = struct.unpack_from("<HH", data, 0)
        o = 4
        vf = header - 32
        for i in range(cnt):
            k = ioff + i
            pos[k] = struct.unpack_from("<3f", data, o)
            if vf < 2:
                o += 16
                if vf == 1: nrm[k] = struct.unpack_from("<3f", data, o); o += 16
                continue
            o += 12
            f = vf
            if f < 9: f -= 2
            elif f < 16:
                f -= 9; nrm[k] = struct.unpack_from("<3f", data, o); o += 12
            else:
                f -= 15; o += 4
            if f == 1: col[k] = argb8(struct.unpack_from("<I", data, o)[0]); o += 4
            elif f in (2, 3, 4, 5, 6):
                if f == 4:
                    v = struct.unpack_from("<H", data, o)[0]
                    col[k] = [((v >> 11) & 31) / 31, ((v >> 5) & 63) / 63, (v & 31) / 31, 1]
                elif f == 5:
                    v = struct.unpack_from("<H", data, o)[0]
                    col[k] = [((v >> 8) & 15) / 15, ((v >> 4) & 15) / 15, (v & 15) / 15, ((v >> 12) & 15) / 15]
                elif f == 6:
                    v = struct.unpack_from("<H", data, o)[0] / 0xFFFF; col[k] = [v, v, v, 1]
                o += 4
    return pos, nrm, col


def plist(d, offs, verts):
    """-> list of (material dict, positions(n,3), normals, uvs, colours) with triangles as consecutive triples."""
    pos, nrm, col = verts
    tex = {"texture": -1, "clampU": 0, "clampV": 0}
    mat = {"diffuse": [1, 1, 1, 1], "src": 0, "dst": 0}
    out = []
    for typ, header, flags, extra, data in chunks(d, offs):
        if typ == "bits": mat["dst"], mat["src"] = flags & 7, (flags >> 3) & 7
        elif typ == "tiny":
            tex = {"texture": extra & 0x1FFF, "clampU": (flags >> 5) & 1, "clampV": (flags >> 4) & 1}
        elif typ == "mat":
            mat["dst"], mat["src"] = flags & 7, (flags >> 3) & 7
            if header & 1: mat["diffuse"] = argb8(struct.unpack_from("<I", data, 0)[0])
        elif typ == "strip":
            st = header - 64
            sfmt, uvf = st // 3, st % 3
            info = struct.unpack_from("<H", data, 0)[0]
            count, user = info & 0x3FFF, (info >> 14) << 4
            o = 2
            P, N, U, C = [], [], [], []
            for _ in range(count):
                sh = struct.unpack_from("<h", data, o)[0]; o += 2
                flip, n = sh < 0, abs(sh)
                idx, uvs, dif, nrms = [], [], [], []
                for j in range(n):
                    idx.append(struct.unpack_from("<H", data, o)[0]); o += 2
                    if uvf in (1, 2):
                        div = 256.0 if uvf == 1 else 1024.0
                        u, v = struct.unpack_from("<hh", data, o); o += 4
                        uvs.append((u / div, v / div))
                    if sfmt == 1: dif.append(argb8(struct.unpack_from("<I", data, o)[0])); o += 4
                    elif sfmt == 2: nrms.append(struct.unpack_from("<hhh", data, o)); o += 6
                    if j >= 2: o += user
                f = flip
                for i in range(2, n):
                    s = (i - 2, i, i - 1) if f else (i - 2, i - 1, i)
                    for k in s:
                        vi = idx[k]
                        P.append(pos.get(vi, (0, 0, 0)))
                        N.append(nrms[k] if nrms else nrm.get(vi, (0, 1, 0)))
                        U.append(uvs[k] if uvs else (0, 0))
                        C.append(dif[k] if dif else col.get(vi, [1, 1, 1, 1]))
                    f = not f
            if P:
                out.append(({"tex": dict(tex), "diffuse": list(mat["diffuse"]), "flags": flags, "src": mat["src"]},
                            np.array(P, np.float64), np.array(N, np.float64), np.array(U, np.float32), np.array(C, np.float32)))
    return out


def rot(order_zyx, r, M):
    def R(axis, a):
        c, s = math.cos(a), math.sin(a)
        m = np.eye(4)
        i, j = {"x": (1, 2), "y": (2, 0), "z": (0, 1)}[axis]
        m[i, i], m[i, j], m[j, i], m[j, j] = c, -s, s, c
        return m
    if order_zyx: return M @ R("x", r[0]) @ R("y", r[1]) @ R("z", r[2])
    return M @ R("z", r[2]) @ R("y", r[1]) @ R("x", r[0])


def objects(d, base, offset):
    """Ninja object tree -> list of (world matrix, model offset)."""
    out = []
    def walk(off, parent):
        while off >= 0:
            flags = struct.unpack_from("<I", d, off)[0]
            model = struct.unpack_from("<I", d, off + 4)[0] - base
            p = struct.unpack_from("<3f", d, off + 8)
            r = [v * math.pi / 32768 for v in struct.unpack_from("<hxxhxxhxx", d, off + 0x14)]
            s = struct.unpack_from("<3f", d, off + 0x20)
            child = struct.unpack_from("<I", d, off + 0x2C)[0] - base
            sib = struct.unpack_from("<I", d, off + 0x30)[0] - base
            M = parent.copy()
            M = M @ np.array([[1, 0, 0, p[0]], [0, 1, 0, p[1]], [0, 0, 1, p[2]], [0, 0, 0, 1]])
            M = rot(bool(flags & 32), r, M)
            M = M @ np.diag([s[0], s[1], s[2], 1])
            if model > 0: out.append((M, model))
            if child >= 0: walk(child, M)
            off = sib if sib >= 0 else -1
    walk(offset, np.eye(4))
    return out


def convert(stage_path, jetradio, dst):
    st = crg1(open(stage_path, "rb").read())
    base = st["BaseAddress"]
    archives = {}
    def ref(r):
        name = r["AFSFileName"]
        if name not in archives:
            archives[name] = afs(open(os.path.join(jetradio, name), "rb").read())
        return archives[name][r["AFSFileIndex"]]
    texd = st["TexlistData"]
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    tex_cache, mat_cache, geo = {}, {}, {}

    def texture(ti):
        if ti in tex_cache: return tex_cache[ti]
        res = None
        try:
            t = texd["Textures"][ti]
            rgba = pvrt(ref(t), t["Offset"])
            if rgba is not None: res = (rgba, bool((rgba[..., 3] < 250).any()))
        except Exception as e:
            print("  texture", ti, e)
        tex_cache[ti] = res
        return res

    def material(m, texlist):
        tid = m["tex"]["texture"]
        ti = texlist[tid] if texlist and 0 <= tid < len(texlist) else None
        use_alpha = bool(m["flags"] & 8)
        key = (ti, m["tex"]["clampU"], m["tex"]["clampV"], use_alpha, tuple(round(c, 3) for c in m["diffuse"]))
        if key in mat_cache: return mat_cache[key]
        mat = {"name": f"tex{ti}", "doubleSided": True,
               "pbrMetallicRoughness": {"baseColorFactor": [m["diffuse"][0], m["diffuse"][1], m["diffuse"][2], 1], "metallicFactor": 0, "roughnessFactor": 1}}
        t = texture(ti) if ti is not None else None
        if t:
            rgba, has_a = t
            wrap = (33071 if m["tex"]["clampU"] else 33648, 33071 if m["tex"]["clampV"] else 33648)
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": g.image(Image.fromarray(np.ascontiguousarray(rgba), "RGBA"), f"tex{ti}", has_a, wrap)}
            if has_a: mat["alphaMode"], mat["alphaCutoff"] = ("BLEND", None) if use_alpha else ("MASK", 0.5)
            if mat.get("alphaCutoff", 0) is None: mat.pop("alphaCutoff")
        g.j["materials"].append(mat)
        mat_cache[key] = len(g.j["materials"]) - 1
        return mat_cache[key]

    flipx = np.diag([1, -1, -1, 1]).astype(np.float64)  # the game's Y down -> Y up
    model_cache = {}
    for ob in st["Objects"]:
        mid = ob["ModelID"]
        md = st["Models"][mid]
        if mid not in model_cache:
            data = ref(md)
            parts = []
            for M, moff in objects(data, base, md["Offset"]):
                vl, pl = struct.unpack_from("<II", data, moff)
                verts = vlist(data, vl - base) if vl >= base else ({}, {}, {})
                for m, P, N, U, Cc in plist(data, pl - base, verts) if pl >= base else []:
                    parts.append((M, m, P, N, U, Cc))
            texlist = texd["Texlists"][md["TexlistIndex"]] if md["TexlistIndex"] >= 0 else None
            model_cache[mid] = (parts, texlist)
        parts, texlist = model_cache[mid]
        t, r, s = ob["Translation"], ob["Rotation"], ob["Scale"]
        W = np.array([[1, 0, 0, t[0]], [0, 1, 0, t[1]], [0, 0, 1, t[2]], [0, 0, 0, 1]], np.float64)
        W = rot(False, r, W) @ np.diag([s[0], s[1], s[2], 1])
        for M, m, P, N, U, Cc in parts:
            X = flipx @ W @ M
            p = P @ X[:3, :3].T + X[:3, 3]
            n = N @ X[:3, :3].T
            n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
            geo.setdefault(material(m, texlist), []).append((p, n, U, Cc))
    total, allp = 0, []
    for mi, parts in geo.items():
        P = np.concatenate([x[0] for x in parts]); N = np.concatenate([x[1] for x in parts])
        U = np.concatenate([x[2] for x in parts]); Cc = np.concatenate([x[3] for x in parts]).copy()
        if g.j["materials"][mi].get("alphaMode") != "BLEND": Cc[:, 3] = 1
        T = np.arange(len(P)).reshape(-1, 3)
        name = g.j["materials"][mi]["name"]
        g.add_node({"name": name, "mesh": g.add_mesh(name, [g.primitive(P, N, U, T, mi, Cc)])})
        total += len(T); allp.append(P)
    g.write(dst)
    print(f"{dst}: {len(st['Objects'])} objects, {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def library():
    from source_to_glb import ROOT, index_add, slug
    game = "Jet Set Radio"
    jetradio = os.path.join(ROOT, "Maps", "Shaders", game, "Shared", "JetSetRadio", "JETRADIO")
    gdir = os.path.join(ROOT, "Maps", game)
    for mp in sorted(os.listdir(gdir)):
        src = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.endswith(".crg1")]
        if not src: continue
        file = slug("jsr " + mp) + ".glb"
        print(f"== {game} / {mp}")
        spot = convert(src[0], jetradio, os.path.join(ROOT, "site", "placer-models", file))
        index_add(file, mp, game, os.path.relpath(src[0], ROOT).replace("\\", "/"), spot, scale=0.1)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2], sys.argv[3])
