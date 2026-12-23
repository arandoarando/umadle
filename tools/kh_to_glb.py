"""Turn Kingdom Hearts (PS2: <map>.bin + <map>.img) and Kingdom Hearts II Final Mix (<map>.map) rooms into
.glb files the stage placer can load.

    python tools/kh_to_glb.py <map.bin | map.map> <out.glb>
    python tools/kh_to_glb.py --library

Ports of noclip.website's loaders (src/KingdomHearts/bin.ts + bin_tex.ts, src/KingdomHearts2FinalMix/map.ts):
the map's VIF triangle strips with vertex colours (x2, PS2 style) and UVs, textured from the swizzled
indexed texture data (KH1: the .img banks; KH2: GS uploads replayed through ps2_gs.py), each texture cropped
to its clip rectangle and set to repeat or clamp like the GS region modes. Skyboxes aren't included.
The game's -Y up is turned to Y up (a half turn about Z); units: 100 = 1 m.
"""
import os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals
from ps2_gs import GS

UNIT = 0.01
CLAMP, REPEAT = 33071, 10497


def to_gltf(p):
    return np.stack([-p[:, 0], -p[:, 1], p[:, 2]], 1) * UNIT


class Out:
    """Collects (texture key -> image + per-axis crop) and per-material geometry, then writes the GLB."""
    def __init__(self, name):
        self.g = GLB(name)
        self.mats = {}
        self.geo = {}

    def material(self, key, make, translucent):
        k = (key, translucent)
        if k in self.mats: return self.mats[k]
        res = make()
        if res is None:
            self.mats[k] = None
            return None
        rgba, wrap = res
        has_a = bool((rgba[..., 3] < 250).any())
        tex = self.g.image(Image.fromarray(np.ascontiguousarray(rgba), "RGBA"), str(key), has_a, wrap)
        mat = {"name": str(key), "doubleSided": True,
               "pbrMetallicRoughness": {"baseColorTexture": {"index": tex}, "metallicFactor": 0, "roughnessFactor": 1}}
        if translucent: mat["alphaMode"] = "BLEND"
        elif has_a: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        self.g.j["materials"].append(mat)
        self.mats[k] = len(self.g.j["materials"]) - 1
        return self.mats[k]

    def add(self, mi, pos, col, uv, tris):
        self.geo.setdefault(mi, []).append((pos, col, uv, tris))

    def write(self, dst):
        nodes, total, allp = 0, 0, []
        untex = None
        for mi, parts in self.geo.items():
            if mi is None:
                if untex is None:
                    self.g.j["materials"].append({"name": "untextured", "doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}})
                    untex = len(self.g.j["materials"]) - 1
                m = untex
            else:
                m = mi
            P = np.concatenate([p[0] for p in parts]); Cc = np.concatenate([p[1] for p in parts]); U = np.concatenate([p[2] for p in parts])
            offs = np.cumsum([0] + [len(p[0]) for p in parts[:-1]])
            T = np.concatenate([p[3] + o for p, o in zip(parts, offs)])
            if not len(T): continue
            if self.g.j["materials"][m].get("alphaMode") != "BLEND": Cc[:, 3] = 1
            Pg = to_gltf(P)
            name = self.g.j["materials"][m]["name"]
            self.g.add_node({"name": name, "mesh": self.g.add_mesh(name, [self.g.primitive(Pg, smooth_normals(Pg, T), U, T, m, Cc)])})
            total += len(T); nodes += 1; allp.append(Pg)
        self.g.write(dst)
        print(f"{dst}: {nodes} materials, {total:,} triangles, {len(self.g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
        P = np.concatenate(allp)
        c = np.median(P, 0)
        return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - c, axis=1))]]


def crop(rgba, W, H, x0, x1, y0, y1, tiled_u, tiled_v, u, v):
    """Crop a texture to its clip rectangle and remap UVs (in block space, 0..1 over W x H)."""
    x0, x1, y0, y1 = max(0, x0), min(W - 1, x1), max(0, y0), min(H - 1, y1)
    if x1 < x0: x1 = x0
    if y1 < y0: y1 = y0
    img = rgba[y0:y1 + 1, x0:x1 + 1]
    w, h = x1 - x0 + 1, y1 - y0 + 1
    uu = (u * W - (0 if tiled_u else x0)) / w
    vv = (v * H - (0 if tiled_v else y0)) / h
    return img, (REPEAT if tiled_u else CLAMP, REPEAT if tiled_v else CLAMP), np.stack([uu, vv], 1).astype(np.float32)


# ---------------------------------------------------------------- Kingdom Hearts (1)
def deswizzle8(buf, offs, w, h):
    n = w * h
    src = np.frombuffer(bytes(buf[offs:offs + n]), np.uint8)
    if len(src) < n: return
    i = np.arange(n)
    a = (i % 4) * 4 + ((i // 8) % 2) * 2
    b = ((i // 0x10) * 0x20) % (w * 4) + (i // (w * 4)) * (w * 4)
    c = (((i // 4) + ((i + w * 2) // (w * 4))) % 2) * 0x10
    d = (i // (w * 2)) % 2
    buf[offs:offs + n] = src[np.minimum(a + b + c + d, n - 1)].tobytes()


def deswizzle4(buf, offs, w, h):
    if w < 0x20 or h < 0x16: return
    n = w * h // 2
    src = np.frombuffer(bytes(buf[offs:offs + n]), np.uint8)
    if len(src) < n: return
    rows = min(h, 0x80) // 0x10
    cols = min(4, w // 0x20)
    tiles = rows * w // 0x80
    index = np.arange(n * 2)
    a = (index // 0x20) % cols * tiles * 0x200
    b = (index // 0x80) % (w // 0x80) * (min(h, 0x80) // 0x10) * 0x40
    c = ((index // (tiles * 0x10)) % 2) * tiles * 0x40
    d = ((index // (tiles * 0x40)) % 4) * tiles * 0x80
    e = (index // (tiles * 0x20)) % 2
    f = (index % 4) * 8
    g = ((index % 0x20) // 8) * 2
    hh = ((index + (((index // (tiles * 0x10) + 2) // 4) % 2) * 4) % 8 // 4) * 0x20
    m = (index // (tiles * 0x800)) * tiles * 0x800
    nn = ((index // (tiles * 0x100)) % rows) * 0x40
    r = np.minimum(a + b + c + d + e + f + g + hh + m + nn, n * 2 - 1)
    x = src[r // 2]
    x = np.where(r % 2 == 1, x >> 4, x) & 0xF
    v = x.reshape(-1, 2)
    buf[offs:offs + n] = (v[:, 0] | (v[:, 1] << 4)).astype(np.uint8).tobytes()


class KH1Block:
    def __init__(self, width, height, depth, bank, data_offs, deswizzle):
        self.w, self.h, self.depth, self.bank, self.offs, self.deswizzle = width, height, depth, bank, data_offs, deswizzle
        self.textures = []  # dicts: clut, clip, tiled
        self.indices = None

    def is_ovf(self):
        return self.bank == 0 and self.offs >= 0x100000


def kh1_bounds(d, o, tex):
    tex["tiledU"] = (d[o] & 0xF0) == 0xF0
    tex["tiledV"] = (d[o + 3] & 0xF) == 0xF
    if tex["tiledU"]:
        tex["l"], tex["r"] = 0, ((d[o + 1] & 0xF) + 1) * 0x10 - 1
    else:
        tex["l"], tex["r"] = (d[o + 1] & 0x3F) * 0x10, (d[o + 2] + 1) * 4 - 1
    if tex["tiledV"]:
        tex["t"], tex["b"] = 0, (((d[o + 3] & 0xF0) >> 4) + 1) * 0x10 - 1
    else:
        tex["t"], tex["b"] = ((d[o + 3] >> 4) & 0xF) * 0x10, ((struct.unpack_from("<H", d, o + 4)[0] >> 4) + 1) * 4 - 1


def kh1_texture_tag(d, o, translucent, sub, blocks):
    if d[o] == 0x5:
        return kh1_texture_unpack(d, o, translucent, sub, blocks)
    props, bounds = o + 0x14, o + 0x24
    if d[o + 0x1C] > d[o + 0x2C]: props, bounds = o + 0x24, o + 0x14
    bank = 1 if d[props + 2] & 0x80 else 0
    base = struct.unpack_from("<H", d, props)[0] * 0x100
    doffs = base - 0x260000 if bank == 0 else base // 4
    clut = ((struct.unpack_from("<H", d, props + 4)[0] & 0x3FF0) >> 4) * 0x80
    blk = next((b for b in blocks if b.bank == bank and b.offs == doffs), None)
    if blk is None:
        depth = 4 if d[props + 2] & 0x40 else 8
        blk = KH1Block(256 if depth == 8 else 512, 256, depth, bank, doffs, bank == 0 and doffs >= 0x100000)
        blocks.append(blk)
    ti = next((i for i, t in enumerate(blk.textures) if t["clut"] == clut), None)
    if ti is None:
        t = {"clut": clut}
        kh1_bounds(d, bounds, t)
        blk.textures.append(t); ti = len(blk.textures) - 1
    sub["tex"] = (blk, ti)
    return o + 0x34


def kh1_texture_unpack(d, o, translucent, sub, blocks):
    data_offs = clut_offs = width = size = depth = 0
    deswizzle = True
    for _ in range(3):
        bid = d[o]
        if bid == 0x5:
            btype = d[o + 0x15]
            if btype == 0x36:
                data_offs = o + 0x68
                width = d[o + 0x34] * 2
                size = width * d[o + 0x38] * 2
                if d[o + 0x17] & 0x10:
                    deswizzle = False
                    width //= 2
                    size //= (8 if d[o + 0x17] & 0x4 else 4)
            elif btype == 0x3A:
                clut_offs = o + 0x68
            o += (struct.unpack_from("<H", d, o + 0x54)[0] & 0xFFFE) * 0x10 + 0x68
        elif bid == 0x4:
            props, bounds = o + 0x24, o + 0x34
            if d[o + 0x2C] > d[o + 0x3C]: props, bounds = o + 0x34, o + 0x24
            depth = 4 if d[props + 2] & 0x40 else 8
            height = (size // max(width, 1)) * (2 if depth == 4 else 1)
            blk = KH1Block(width, height, depth, -1, data_offs, deswizzle)
            blocks.append(blk)
            t = {"clut": clut_offs}
            kh1_bounds(d, bounds, t)
            blk.textures.append(t)
            sub["tex"] = (blk, 0)
            o += 0x44
    return o


def kh1_vif(d, offs, end, first, translucent, blocks, subs):
    sub, last = None, None
    while offs < end:
        cmd = struct.unpack_from("<H", d, offs)[0]; offs += 2
        if cmd == 0x0101: offs += 2
        elif cmd == 0x8000:
            sub = {"vtx": [], "ind": [], "col": [], "uv": [], "tex": None, "translucent": translucent}
            subs.append(sub)
            offs += 0x12 if first else 0x16
        elif cmd == 0x8001:
            q = d[offs]; offs += 2
            v = np.frombuffer(d, "<f4", count=q * 4, offset=offs).reshape(q, 4)
            base = len(sub["vtx"])
            sub["vtx"].append(v[:, :3].astype(np.float64))
            for i in range(1, q):
                w = v[i, 3]
                if abs(w) > 1e-6:
                    ds = d[offs + i * 16 + 0xC] == 0x2
                    if w < 0 or ds: sub["ind"].append((base + i, base + i - 1, base + i - 2))
                    if w > 0 or ds: sub["ind"].append((base + i - 2, base + i - 1, base + i))
            offs += q * 16
        elif cmd == 0xC002:
            q = d[offs]; offs += 2
            c = np.frombuffer(d, np.uint8, count=q * 4, offset=offs).reshape(q, 4).astype(np.float32)
            sub["col"].append(np.concatenate([np.minimum(c[:, :3] / 128, 1), np.minimum(c[:, 3:] / 128, 1)], 1))
            offs += q * 4
        elif cmd == 0x8003:
            q, c = d[offs], d[offs + 1]
            width = 8 if c & 0x8 else 4
            offs += 2
            raw = np.frombuffer(d, "<i2", count=q * width // 2, offset=offs).reshape(q, width // 2)
            sub["uv"].append(raw[:, :2].astype(np.float32) / 4096)
            offs += q * width
        elif cmd == 0x1100:
            offs = kh1_texture_tag(d, offs, translucent, sub, blocks)
            last = sub["tex"]
        elif cmd == 0x0:
            pass
        elif cmd == 0x1700:
            if sub is not None and sub["tex"] is None: sub["tex"] = last
        else:
            return


def convert_kh1(binp, dst):
    d = open(binp, "rb").read()
    img = open(binp[:-4] + ".img", "rb").read()
    U = lambda b, o: struct.unpack_from("<I", b, o)[0]
    geom = U(d, 0x18)
    count = struct.unpack_from("<H", d, geom)[0] * 2 + 2
    vif_tab = geom + U(d, geom + 4)
    cols = count // 2
    blocks, subs = [], []
    for i in range(count):
        index = (i - cols) * 2 + 1 if i >= cols else i * 2
        size = (U(d, vif_tab + index * 8) & 0xFFFFFFF) * 0x10
        if not size: continue
        off = geom + U(d, vif_tab + index * 8 + 4)
        kh1_vif(d, off, off + size, index == 0, index % 2 == 1, blocks, subs)
    # Texture data
    tdo, tds, tco, tcs = U(img, 0x18), U(img, 0x1C), U(img, 0x10), U(img, 0x14)
    ovf = max(0, tds - (len(img) - tdo))
    map_size = U(d, 0x1C)
    texdata = bytearray(img[tdo:tdo + tds - ovf])
    ovfdata = bytearray(d[geom + map_size - ovf:geom + map_size])
    clutdata = img[tco:tco + tcs]
    bindata = bytearray(d)
    for b in blocks:
        if b.bank == -1: view = bindata
        elif b.is_ovf(): view = ovfdata
        else: view = texdata
        if b.deswizzle:
            o = b.offs - (0x100000 if b.bank == 0 else 0)
            (deswizzle8 if b.depth == 8 else deswizzle4)(view, o, b.w, b.h)
        o = b.offs + (0x100000 * (-1 if b.is_ovf() else b.bank) if b.bank >= 0 else 0)
        ys, xs = np.mgrid[0:b.h, 0:b.w]
        lin = ys * b.w + xs
        if b.depth == 4:
            bi = np.minimum(o + lin // 2, len(view) - 1)
            raw = np.frombuffer(bytes(view), np.uint8)[np.maximum(bi, 0)]
            b.indices = np.where(xs % 2 == 0, raw, raw >> 4) & 0xF
        else:
            bi = np.minimum(o + lin, len(view) - 1)
            p = np.frombuffer(bytes(view), np.uint8)[np.maximum(bi, 0)].astype(np.int64)
            b.indices = (p & 0xE7) | ((p & 0x8) << 1) | ((p & 0x10) >> 1)
        b.clutview = bindata if b.bank == -1 else clutdata
    out = Out(os.path.splitext(os.path.basename(dst))[0])
    for s in subs:
        if not s["vtx"] or not s["ind"]: continue
        P = np.concatenate(s["vtx"])
        n = len(P)
        C = np.concatenate(s["col"])[:n] if s["col"] else np.ones((n, 4), np.float32)
        UV = np.concatenate(s["uv"])[:n] if s["uv"] else np.zeros((n, 2), np.float32)
        if len(C) < n: C = np.concatenate([C, np.ones((n - len(C), 4), np.float32)])
        if len(UV) < n: UV = np.concatenate([UV, np.zeros((n - len(UV), 2), np.float32)])
        T = np.array(s["ind"])
        T = T[(T >= 0).all(1) & (T < n).all(1)]
        mi, uv = None, UV
        if s["tex"]:
            b, ti = s["tex"]
            t = b.textures[ti]
            def make(b=b, t=t):
                if t["clut"] + (16 if b.depth == 4 else 256) * 4 > len(b.clutview): return None
                pal = np.frombuffer(b.clutview, np.uint8, count=(16 if b.depth == 4 else 256) * 4, offset=t["clut"]).reshape(-1, 4).copy()
                pal[:, 3] = np.minimum(pal[:, 3].astype(np.int32) * 2, 255)
                rgba = pal[b.indices]
                img_, wrap, _ = crop(rgba, b.w, b.h, t["l"], t["r"], t["t"], t["b"], t["tiledU"], t["tiledV"], np.zeros(1), np.zeros(1))
                return img_, wrap
            mi = out.material((b.bank, b.offs, ti), make, s["translucent"])
            _, _, uv = crop(np.zeros((b.h, b.w, 4), np.uint8), b.w, b.h, t["l"], t["r"], t["t"], t["b"], t["tiledU"], t["tiledV"], UV[:, 0], UV[:, 1])
        out.add(mi, P, C, uv, T)
    return out.write(dst)


# ---------------------------------------------------------------- Kingdom Hearts II
def gs_regs(b, o, n):
    out = {}
    for i in range(n):
        lo, hi = struct.unpack_from("<II", b, o + 0x20 + 0x10 * i)
        out[b[o + 0x28 + 0x10 * i]] = (lo, hi)
    return out


def convert_kh2(path, dst):
    d = open(path, "rb").read()
    n = struct.unpack_from("<I", d, 4)[0]
    files = [struct.unpack_from("<IIII", d, 0x10 + i * 0x10) for i in range(n)]
    geo = next(f for f in files if f[0] == 4 and f[1] == 0x50414D)
    tf = next(f for f in files if f[0] == 7 and f[1] == 0x50414D)
    tb = tf[2]
    nblocks, ntex, t2b, wtab, rtab = struct.unpack_from("<IIIII", d, tb + 8)
    gs = GS()
    by_block = {i: [] for i in range(nblocks + 1)}
    for t in range(ntex): by_block[d[tb + t2b + t] + 1].append(t)
    textures = {}
    for bi, tlist in by_block.items():
        o = tb + wtab + bi * 0x90
        r = gs_regs(d, o, 4)
        _, hi = r[0x50]; dbp, dbw = hi & 0x3FFF, (hi >> 16) & 0x3F
        _, hi = r[0x51]; dsax, dsay = hi & 0x7FF, (hi >> 16) & 0x7FF
        lo, hi = r[0x52]; rrw, rrh = lo & 0xFFF, hi & 0xFFF
        io = tb + struct.unpack_from("<I", d, o + 0x74)[0]
        isz = (struct.unpack_from("<I", d, o + 0x70)[0] & 0xFFFFFFF) * 0x10
        gs.upload32(dbp, dbw, dsax, dsay, rrw, rrh, d[io:io + isz])
        for t in tlist:
            ro = tb + rtab + t * 0xA0
            rr = gs_regs(d, ro, 7)
            lo, hi = rr[0x06]
            tbp, tbw, psm, tw = lo & 0x3FFF, (lo >> 14) & 0x3F, (lo >> 20) & 0x3F, (lo >> 26) & 0xF
            th = ((lo >> 30) & 3) | ((hi & 3) << 2)
            tcc, cbp, csa = (hi >> 2) & 1, (hi >> 5) & 0x3FFF, (hi >> 24) & 0x1F
            lo, hi = rr[0x08]
            wms, wmt = lo & 3, (lo >> 2) & 3
            minu, maxu = (lo >> 4) & 0x3FF, (lo >> 14) & 0x3FF
            minv, maxv = ((lo >> 24) | (hi << 8)) & 0x3FF, (hi >> 2) & 0x3FF
            W, H = 1 << tw, 1 << th
            textures[t] = {"W": W, "H": H, "psm": psm, "tbp": tbp, "tbw": tbw, "cbp": cbp, "csa": csa, "tcc": tcc,
                           "u": (maxu, maxu + minu, True) if wms == 3 else (minu, maxu, False),
                           "v": (maxv, maxv + minv, True) if wmt == 3 else (minv, maxv, False)}
            textures[t]["rgba"] = gs.read(psm, tbp, tbw, W, H, cbp, csa, bool(tcc))
    out = Out(os.path.splitext(os.path.basename(dst))[0])
    base = geo[2] + 0x90
    nmesh = struct.unpack_from("<I", d, base + 0x10)[0]
    for i in range(nmesh):
        moff, tex_i, use_n = struct.unpack_from("<IHH", d, base + 0x20 + i * 0x10)
        translucent = struct.unpack_from("<H", d, base + 0x2A + i * 0x10)[0] == 1
        mesh = kh2_mesh(d, base, moff)
        if mesh is None: continue
        P, C, UV, T = mesh
        mi, uv = None, UV
        t = textures.get(tex_i)
        if t is not None:
            (ul, ur, tu), (vt, vb, tv) = t["u"], t["v"]
            def make(t=t, ul=ul, ur=ur, tu=tu, vt=vt, vb=vb, tv=tv):
                img_, wrap, _ = crop(t["rgba"], t["W"], t["H"], ul, ur, vt, vb, tu, tv, np.zeros(1), np.zeros(1))
                return img_, wrap
            mi = out.material(("kh2", tex_i), make, translucent)
            _, _, uv = crop(t["rgba"], t["W"], t["H"], ul, ur, vt, vb, tu, tv, UV[:, 0], UV[:, 1])
            if tu: uv[:, 0] = (UV[:, 0] * t["W"] - ul) / (ur - ul + 1)
            if tv: uv[:, 1] = (UV[:, 1] * t["H"] - vt) / (vb - vt + 1)
        out.add(mi, P, C, uv, T)
    return out.write(dst)


def kh2_mesh(d, base, start):
    """Parse one mesh's VIF stream (absolute offset base + start) -> (pos, colours, uvs, tris)."""
    offs = base + start
    end = len(d)
    header = [0] * 20
    mask = 0
    ind = flg = None
    vtx, col, uvs, tris = [], [], [], []
    while offs < end:
        imm, qwd, cmd = struct.unpack_from("<HBB", d, offs)
        cmd &= 0x7F
        offs += 4
        if cmd >> 5 == 0b11:
            if cmd == 0x60: break
            m = bool(cmd & 0x10); addr = imm & 0x1FF; vnvl = cmd & 0xF
            if vnvl == 0b1100:
                if addr == 0 and not m:
                    header = list(struct.unpack_from(f"<{qwd * 4}I", d, offs))[:20] + [0] * max(0, 20 - qwd * 4)
                offs += qwd * 16
            elif vnvl == 0b1000:
                if m and addr == header[0xD] and ind is not None and flg is not None:
                    cnt = header[0x4]
                    base_i = sum(len(v) for v in vtx)
                    raw = np.frombuffer(d, "<f4", count=qwd * 3, offset=offs).reshape(qwd, 3)
                    vtx.append(raw[np.minimum(ind[:cnt], qwd - 1)].astype(np.float64))
                    for k in range(cnt):
                        f = flg[k] & 0x30
                        if f != 0x10:
                            if f in (0x20, 0x0): tris.append((base_i + k - 2, base_i + k - 1, base_i + k))
                            if f in (0x30, 0x0): tris.append((base_i + k, base_i + k - 1, base_i + k - 2))
                offs += qwd * 12
            elif vnvl == 0b0010:
                if m and addr == header[0x5]:
                    arr = np.frombuffer(d, np.uint8, count=qwd, offset=offs)
                    if mask == 0xCFCFCFCF: ind = arr.astype(np.int64)
                    elif mask == 0x3F3F3F3F: flg = arr
                offs += -(-qwd // 4) * 4
            elif vnvl == 0b0101:
                if not m and addr == header[0x5]:
                    cnt = header[0x4]
                    uvs.append(np.frombuffer(d, "<i2", count=cnt * 2, offset=offs).reshape(cnt, 2).astype(np.float32) / 4096)
                offs += qwd * 4
            elif vnvl == 0b1110:
                if addr == header[0x9]:
                    cnt = header[0x8]
                    c = np.frombuffer(d, np.uint8, count=cnt * 4, offset=offs).reshape(cnt, 4).astype(np.float32)
                    col.append(np.minimum(c / 128, 1))
                offs += qwd * 4
            else:
                offs += qwd * 16
            continue
        if cmd == 0b00100000: mask = struct.unpack_from("<I", d, offs)[0]; offs += 4
        elif cmd == 0b00010111: header = [0] * 20; mask = 0; ind = flg = None
        elif cmd == 0b00110001: offs += 16
        elif cmd in (0, 1, 0x10, 0x11, 0x13): pass
        else: break
    if not vtx or not tris: return None
    P = np.concatenate(vtx); n = len(P)
    C = np.concatenate(col) if col else np.ones((n, 4), np.float32)
    UV = np.concatenate(uvs) if uvs else np.zeros((n, 2), np.float32)
    C = np.concatenate([C, np.ones((max(0, n - len(C)), 4), np.float32)])[:n]
    UV = np.concatenate([UV, np.zeros((max(0, n - len(UV)), 2), np.float32)])[:n]
    T = np.array(tris)
    T = T[(T >= 0).all(1) & (T < n).all(1)]
    return P, C, UV, T


def convert(path, dst):
    return convert_kh2(path, dst) if path.lower().endswith(".map") else convert_kh1(path, dst)


def library():
    from source_to_glb import ROOT, index_add, slug
    for game, ext in (("Kingdom Hearts", ".bin"), ("Kingdom Hearts 2", ".map")):
        gdir = os.path.join(ROOT, "Maps", game)
        for mp in sorted(os.listdir(gdir)):
            src = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.lower().endswith(ext)]
            if not src: continue
            file = slug(("kh2 " if game.endswith("2") else "kh ") + mp) + ".glb"
            print(f"== {game} / {mp}")
            spot = convert(src[0], os.path.join(ROOT, "site", "placer-models", file))
            index_add(file, mp, game, os.path.relpath(src[0], ROOT).replace("\\", "/"), spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2])
