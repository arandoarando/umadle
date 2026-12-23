"""Turn a Donkey Kong 64 map (from noclip's ROM_arc.crg1 extract) into one .glb the stage placer can load.

    python tools/dk64_to_glb.py <ROM_arc.crg1> <map id hex> <out.glb>
    python tools/dk64_to_glb.py --library

A port of noclip.website's DK64 loader (src/DonkeyKong64/scenes.ts, f3dex2.ts, Common/N64): the map
model's chunked F3DEX2 display lists run through a small RSP/RDP interpreter (vertices, TRI1/TRI2,
SETTIMG/SETTILE/LOADBLOCK/LOADTLUT/SETTILESIZE, G_TEXTURE), textures decoded from the ROM's texture table
(CI4/CI8/IA/I/RGBA16/32), vertex colours kept. Objects and actors aren't included. Y up; 1 m = 40 units.
"""
import os, struct, sys, zlib
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals
from jsr_to_glb import crg1

UNIT = 1 / 40
MAPS = {"DK's House": 0xAB}


def gunzip(b):
    assert b[:4] == b"\x1f\x8b\x08\x00"
    return zlib.decompressobj(-15).decompress(b[10:])


def e3(n): return ((n << 5) | (n << 2) | (n >> 1)) & 0xFF
def e4(n): return ((n << 4) | n) & 0xFF
def e5(n): return ((n << 3) | (n >> 2)) & 0xFF


def rgba5551(p):
    p = p.astype(np.uint32)
    return np.stack([e5((p >> 11) & 31), e5((p >> 6) & 31), e5((p >> 1) & 31), np.where(p & 1, 255, 0)], -1).astype(np.uint8)


def decode(buf, fmt, siz, w, h, line, deint, tlut):
    """N64 texture -> (h, w, 4). Rows can be padded (line) and odd rows dword-swapped (deint)."""
    bpp = [4, 8, 16, 32][siz]
    row_bytes = (line * 8) if line else (w * bpp + 7) // 8
    out = np.zeros((h, w, 4), np.uint8)
    b = np.frombuffer(buf, np.uint8)
    for y in range(h):
        base = y * row_bytes
        idx = base + np.arange((w * bpp + 7) // 8)
        if deint and y & 1: idx = idx ^ 4
        idx = np.minimum(idx, len(b) - 1)
        row = b[idx]
        if bpp == 4:
            nib = np.stack([row >> 4, row & 15], -1).ravel()[:w]
            if fmt == 2: out[y] = tlut[nib]
            elif fmt == 3:
                i = np.array([e3(v >> 1) for v in nib]); a = np.where(nib & 1, 255, 0)
                out[y] = np.stack([i, i, i, a], -1)
            else:
                i = (nib << 4) | nib; out[y] = np.stack([i, i, i, i], -1)
        elif bpp == 8:
            v = row[:w]
            if fmt == 2: out[y] = tlut[v]
            elif fmt == 3:
                i, a = e4(v >> 4), e4(v & 15); out[y] = np.stack([i, i, i, a], -1)
            else: out[y] = np.stack([v, v, v, v], -1)
        elif bpp == 16:
            v = row[:w * 2].reshape(-1, 2)
            if fmt == 0: out[y] = rgba5551((v[:, 0].astype(np.uint32) << 8) | v[:, 1])
            else: out[y] = np.stack([v[:, 0], v[:, 0], v[:, 0], v[:, 1]], -1)
        else:
            out[y] = row[:w * 4].reshape(-1, 4)
    return out


class RSP:
    def __init__(self, textures, segs, out):
        self.tex, self.segs, self.out = textures, segs, out
        self.vc = [None] * 64
        self.geo = 0
        self.texon, self.textile, self.ts, self.tt = False, 0, 1.0, 1.0
        self.timg = (0, 0, 0, 0)
        self.tiles = [dict(fmt=0, siz=2, line=0, tmem=0, pal=0, cmt=0, maskt=0, shiftt=0, cms=0, masks=0, shifts=0, uls=0, ult=0, lrs=0, lrt=0) for _ in range(8)]
        self.tmem = {}
        self.cur = None
        self.dirty = True

    def vertex(self, addr, n, v0):
        seg = self.segs[addr >> 24]
        o = addr & 0xFFFFFF
        for i in range(n):
            if o + 16 > len(seg): break
            x, y, z, _, s, t = struct.unpack_from(">hhhHhh", seg, o)
            r, g, b, a = seg[o + 12:o + 16]
            self.vc[v0 + i] = (x, y, z, s / 32, t / 32, r / 255, g / 255, b / 255, a / 255)
            o += 16

    def texture_key(self):
        if not self.texon: return None
        t = self.tiles[self.textile]
        c = self.tmem.get(t["tmem"])
        if c is None: return None
        addr, dxt = c
        if addr >> 24: return None
        pal = None
        if t["fmt"] == 2:
            pc = self.tmem.get(0x100 + (t["pal"] << 4))
            pal = pc[0] if pc else None
        w = ((t["lrs"] - t["uls"]) >> 2) + 1
        h = ((t["lrt"] - t["ult"]) >> 2) + 1
        if t["masks"]: w = min(1 << t["masks"], w)
        if t["maskt"]: h = min(1 << t["maskt"], h)
        return (addr, pal, t["fmt"], t["siz"], w, h, t["line"], dxt == 0, t["cms"], t["cmt"], t["shifts"], t["shiftt"])

    def tri(self, *idx):
        if self.dirty:
            self.cur = self.texture_key()
            self.dirty = False
        vs = [self.vc[i] for i in idx]
        if any(v is None for v in vs): return
        self.out.setdefault((self.cur, self.ts, self.tt), []).append(vs)

    def run(self, addr, depth=0):
        seg = self.segs[(addr >> 24) & 0xFF]
        i = addr & 0xFFFFFF
        while i + 8 <= len(seg):
            w0, w1 = struct.unpack_from(">II", seg, i)
            i += 8
            cmd = w0 >> 24
            if cmd == 0xDF: return
            if cmd == 0x01:
                n = (w0 >> 12) & 0xFF
                self.vertex(w1, n, ((w0 >> 1) & 0xFF) - n)
            elif cmd == 0x05: self.tri(((w0 >> 16) & 0xFF) // 2, ((w0 >> 8) & 0xFF) // 2, (w0 & 0xFF) // 2)
            elif cmd == 0x06:
                self.tri(((w0 >> 16) & 0xFF) // 2, ((w0 >> 8) & 0xFF) // 2, (w0 & 0xFF) // 2)
                self.tri(((w1 >> 16) & 0xFF) // 2, ((w1 >> 8) & 0xFF) // 2, (w1 & 0xFF) // 2)
            elif cmd == 0xDE:
                if depth < 16 and (w1 >> 24) in self.segs: self.run(w1, depth + 1)
                if (w0 >> 16) & 0xFF: return
            elif cmd == 0xFD: self.timg = ((w0 >> 21) & 7, (w0 >> 19) & 3, (w0 & 0xFFF) + 1, w1)
            elif cmd == 0xF5:
                t = self.tiles[(w1 >> 24) & 7]
                t.update(fmt=(w0 >> 21) & 7, siz=(w0 >> 19) & 3, line=(w0 >> 9) & 0x1FF, tmem=w0 & 0x1FF, pal=(w1 >> 20) & 15,
                         cmt=(w1 >> 18) & 3, maskt=(w1 >> 14) & 15, shiftt=(w1 >> 10) & 15, cms=(w1 >> 8) & 3, masks=(w1 >> 4) & 15, shifts=w1 & 15)
                self.dirty = True
            elif cmd == 0xF0: self.tmem[self.tiles[(w1 >> 24) & 7]["tmem"]] = (self.timg[3], -1)
            elif cmd == 0xF3:
                self.tmem[self.tiles[(w1 >> 24) & 7]["tmem"]] = (self.timg[3], w1 & 0xFFF); self.dirty = True
            elif cmd == 0xF2:
                self.tiles[(w1 >> 24) & 7].update(uls=(w0 >> 12) & 0xFFF, ult=w0 & 0xFFF, lrs=(w1 >> 12) & 0xFFF, lrt=w1 & 0xFFF)
                self.dirty = True
            elif cmd == 0xD7:
                self.texon = bool(w0 & 0x7F); self.textile = (w0 >> 8) & 7
                self.ts, self.tt = ((w1 >> 16) & 0xFFFF) / 0x10000, (w1 & 0xFFFF) / 0x10000
                self.dirty = True


def shift_scale(s):
    return 1 / (1 << s) if s <= 10 else float(1 << (16 - s))


def convert(rom_path, map_id, dst):
    rom = crg1(open(rom_path, "rb").read())
    textures = rom["TexData"]
    tex_cache = {}

    def tex(i):
        if i not in tex_cache:
            tex_cache[i] = gunzip(textures[i]) if 0 <= i < len(textures) and isinstance(textures[i], (bytes, bytearray)) else None
        return tex_cache[i]

    md = rom["MapData"][map_id]
    if isinstance(md, int): md = rom["MapData"][md]
    b = gunzip(md)
    U = lambda o: struct.unpack_from(">I", b, o)[0]
    dl_start, v_start, v_end = U(0x34), U(0x38), U(0x40)
    sec_s, sec_e, cc_off, ch_s = U(0x58), U(0x5C), U(0x64), U(0x68)
    f3d, vert = b[dl_start:v_start], b[v_start:v_end]
    nch = U(cc_off)
    sections = []
    for i in range((sec_e - sec_s) // 0x1C):
        o = sec_s + i * 0x1C + 4
        sections.append((struct.unpack_from(">H", b, o + 2)[0], struct.unpack_from(">8H", b, o + 8)))
    dls = []
    for c in range(nch):
        co = ch_s + 0x34 * c
        offs = [struct.unpack_from(">iI", b, co + 0x0C + k * 8) for k in range(4)]
        voff = struct.unpack_from(">i", b, co + 0x2C)[0]
        for k, (doff, dsz) in enumerate(offs):
            if doff == -1 or dsz == 0: continue
            snoop = False
            p, n = dl_start + doff, dsz
            while n > 0:
                if b[p] == 0x00:
                    snoop = True
                    sid = U(p + 4)
                    s = next((s for s in sections if s[0] == sid), None)
                    if s: dls.append((p - dl_start, voff // 0x10 + s[1][k]))
                p += 8; n -= 8
            if not snoop: dls.append((doff, voff // 0x10))
    if nch == 0: dls.append((0, 0))
    out = {}
    for start, vstart in dls:
        r = RSP(tex, {0x06: vert[vstart * 0x10:], 0x07: f3d}, out)
        r.tiles[0].update(fmt=0, siz=2, tmem=0x100)
        try: r.run(0x07000000 | start)
        except Exception as e: print("  dl:", e)

    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    mats = {}
    total, allp = 0, []
    wrapmode = lambda cm: 33071 if cm & 2 else (33648 if cm & 1 else 10497)
    for (key, ts, tt), tris in out.items():
        a = np.array(tris, np.float64).reshape(-1, 9)
        P = a[:, :3] * UNIT
        Cc = np.concatenate([a[:, 5:8], a[:, 8:9]], 1).astype(np.float32)
        UV = np.zeros((len(a), 2), np.float32)
        mi = mats.get(key)
        if mi is None:
            mat = {"name": "untextured" if key is None else f"tex{key[0]}", "doubleSided": True,
                   "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
            if key is not None:
                addr, pal, fmt, siz, w, h, line, deint, cms, cmt, shs, sht = key
                data = tex(addr)
                tl = None
                if fmt == 2 and pal is not None and tex(pal):
                    pd = tex(pal)
                    n = 16 if siz == 0 else 256
                    tl = rgba5551(np.frombuffer(pd[:n * 2].ljust(n * 2, b"\0"), ">u2"))
                if data and (fmt != 2 or tl is not None) and w > 0 and h > 0:
                    try:
                        rgba = decode(data, fmt, siz, w, h, line, deint, tl if tl is not None else np.zeros((256, 4), np.uint8))
                        has_a = bool((rgba[..., 3] < 250).any())
                        mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": g.image(Image.fromarray(rgba, "RGBA"), mat["name"], has_a, (wrapmode(cms), wrapmode(cmt)))}
                        if has_a: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
                    except Exception as e:
                        print("  texture", addr, e)
            g.j["materials"].append(mat)
            mi = mats[key] = len(g.j["materials"]) - 1
        if key is not None:
            w, h, shs, sht = key[4], key[5], key[10], key[11]
            UV[:, 0] = a[:, 3] * ts * shift_scale(shs) / w
            UV[:, 1] = a[:, 4] * tt * shift_scale(sht) / h
        T = np.arange(len(P)).reshape(-1, 3)
        g.add_node({"name": g.j["materials"][mi]["name"], "mesh": g.add_mesh(g.j["materials"][mi]["name"], [g.primitive(P, smooth_normals(P, T), UV, T, mi, Cc)])})
        total += len(T); allp.append(P)
    g.write(dst)
    print(f"{dst}: {len(dls)} display lists, {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def library():
    from source_to_glb import ROOT, index_add, slug
    game = "Donkey Kong 64"
    gdir = os.path.join(ROOT, "Maps", game)
    for mp in sorted(os.listdir(gdir)):
        src = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.endswith(".crg1")]
        if not src or mp not in MAPS: continue
        file = slug("dk64 " + mp) + ".glb"
        print(f"== {game} / {mp}")
        spot = convert(src[0], MAPS[mp], os.path.join(ROOT, "site", "placer-models", file))
        index_add(file, mp, game, os.path.relpath(src[0], ROOT).replace("\\", "/") + f", map {MAPS[mp]:#x}", spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], int(sys.argv[2], 16), sys.argv[3])
