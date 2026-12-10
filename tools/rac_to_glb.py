"""Turn a Ratchet & Clank (PS2) level (level_N_core.wad, _index.bin, _gs.bin, _gameplay.wad) into one .glb.

    python tools/rac_to_glb.py <folder with level_0_*> <out.glb>
    python tools/rac_to_glb.py --library

A port of noclip.website's loader (src/RatchetAndClank: decompress.ts, bin-index.ts, bin-core.ts readTfrag,
vif.ts, textures.ts, render-tfrag.ts): the level's tfrags (terrain/architecture) at full detail (LOD 0),
textured with their 8-bit textures (palettes from the GS RAM dump) and vertex colours. Ties, shrubs and
mobys (instanced props, foliage, characters) aren't included. Z up becomes Y up; 1024 units = 1 m.
"""
import math, os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals, C as Z_UP_TO_Y_UP


def unwad(src):
    assert src[:3] == b"WAD"
    out = bytearray()
    p, n = 0x10, len(src)
    while p < n:
        flag = src[p]; p += 1
        if flag < 0x10:
            size = flag + 3 if flag else src[p] + 18
            if not flag: p += 1
            out += src[p:p + size]; p += size
            continue
        if flag < 0x20:
            size = flag & 7
            if not size: size = src[p] + 7; p += 1
            b0, b1 = src[p], src[p + 1]; p += 2
            look = len(out) - ((flag & 8) * 0x800) - b1 * 0x40 - (b0 >> 2)
            if look != len(out):
                size += 2; look -= 0x4000
            elif size != 1:
                while (p - 0x10) % 0x1000: p += 1
                continue
        elif flag < 0x40:
            size = flag & 0x1F
            if not size: size = src[p] + 0x1F; p += 1
            size += 2
            b1, b2 = src[p], src[p + 1]; p += 2
            look = len(out) - b2 * 0x40 - (b1 >> 2) - 1
        else:
            b1 = src[p]; p += 1
            look = len(out) - b1 * 8 - ((flag >> 2) & 7) - 1
            size = (flag >> 5) + 1
        if size != 1:
            if look + size <= len(out): out += out[look:look + size]
            else:
                for i in range(size): out.append(out[look + i])
        lit = src[p - 2] & 3
        out += src[p:p + lit]; p += lit
    return bytes(out)


def vif_commands(b):
    """-> list of (cmd, num, immediate, payload bytes)."""
    out, o, wl, cl = [], 0, 1, 1
    while o + 4 <= len(b):
        v = struct.unpack_from("<I", b, o)[0]
        imm, num, cmd = v & 0xFFFF, ((v >> 16) & 0xFF) or 256, (v >> 24) & 0x7F
        if cmd in (0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x10, 0x11, 0x13, 0x14, 0x15, 0x17): words = 1
        elif cmd == 0x20: words = 2
        elif cmd in (0x30, 0x31): words = 5
        elif cmd == 0x4A: words = 1 + num * 2
        elif cmd in (0x50, 0x51): words = 1 + (imm or 65536) * 4
        elif (cmd & 0x60) == 0x60:
            vn, vl = (cmd >> 2) & 3, cmd & 3
            words = 1 + math.ceil(((32 >> vl) * (vn + 1) * num) / 32)
        else:
            break
        if cmd == 0x01: cl, wl = imm & 0xFF, (imm >> 8) & 0xFF
        out.append((cmd, num, imm, b[o + 4:o + words * 4]))
        o += words * 4
    return out


class Unpacks:
    def __init__(self, cmds):
        self.u = [(c & 0xF, imm & 0x3FF, data) for c, n, imm, data in cmds if (c & 0x60) == 0x60]
        self.i = 0

    def has(self): return self.i < len(self.u)
    def peek(self): return self.u[self.i][0]
    def peek_addr(self): return self.u[self.i][1]
    def next(self):
        d = self.u[self.i][2]; self.i += 1; return d


def strips(d):
    out = []
    for k in range(0, len(d) - 3, 4):
        b0, end, ad = d[k], d[k + 1], struct.unpack_from("<b", d, k + 2)[0]
        out.append((b0 & 0x7F, b0 >> 7, end, ad))
    return out


def vinfo(d):
    return [struct.unpack_from("<hhhh", d, k) for k in range(0, len(d) - 7, 8)]


def pos16(d):
    return [struct.unpack_from("<hhh", d, k) for k in range(0, len(d) - 5, 6)]


def read_tfrag(view, hdr):
    (lod2o, sharedo, lod1o, lod0o, texo, rgbao, common, lod2s, lod1s, lod0s) = hdr["ofs"]
    ptrs = [lod2o, sharedo, sharedo + common * 0x10, lod0o, sharedo + lod1s * 0x10, lod0o + lod0s * 0x10]
    bufs = [view[ptrs[i]:ptrs[i + 1]] for i in range(5)]
    c2 = vif_commands(bufs[1])
    base = struct.unpack_from("<3i", c2[5][3], 0) if len(c2) > 5 else (0, 0, 0)
    u = Unpacks(c2)
    vu = u.next()
    n_common, n_lod01, n_lod0 = struct.unpack_from("<H", vu, 0)[0], struct.unpack_from("<H", vu, 4)[0], struct.unpack_from("<H", vu, 8)[0]
    texs = u.next()
    adgifs = [(struct.unpack_from("<i", texs, k)[0], struct.unpack_from("<i", texs, k + 0x20)[0]) for k in range(0, len(texs) - 0x4F, 0x50)]
    info = vinfo(u.next())
    verts = pos16(u.next())[:n_common]
    u = Unpacks(vif_commands(bufs[3]))
    if n_lod01 > 0 and u.has() and u.peek() == 0xE: u.next()
    if u.has() and u.peek() == 0xE and u.peek_addr() != 0: u.next()
    if u.has() and u.peek() == 0xD: info += vinfo(u.next())
    if u.has() and u.peek() == 0x9: verts += pos16(u.next())[:n_lod01]
    u = Unpacks(vif_commands(bufs[4]))
    v3 = []
    if n_lod0 > 0 and u.peek() == 0x9: v3 = pos16(u.next())[:n_lod0]
    st = strips(u.next())
    ind = u.next()
    if n_lod0 > 0 and u.has() and u.peek() == 0xE: u.next()
    if u.has() and u.peek() == 0xE: u.next()
    if n_lod0 > 0 and u.has() and u.peek() == 0xD: info += vinfo(u.next())
    verts += v3
    return base, adgifs, info, verts, st, ind


def convert(folder, dst):
    core = unwad(open(os.path.join(folder, "level_0_core.wad"), "rb").read())
    index = open(os.path.join(folder, "level_0_index.bin"), "rb").read()
    gs = open(os.path.join(folder, "level_0_gs.bin"), "rb").read()
    I = lambda o: struct.unpack_from("<i", index, o)[0]
    tfrags_off = I(0x8)
    tex_count, tex_off, tex_base = I(0x30), I(0x34), I(0x60)
    tex_entries = [struct.unpack_from("<ihhhhhh", index, tex_off + i * 0x10) for i in range(tex_count)]
    table, count = struct.unpack_from("<ii", core, tfrags_off)
    table += tfrags_off if False else 0
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    mats, geo = {}, {}

    def palette(pi):
        raw = np.frombuffer(gs, np.uint8, count=1024, offset=pi * 0x100).reshape(256, 4)
        i = np.arange(256)
        swap = ((i & 0x10) >> 1) != (i & 0x08)
        src = np.where(swap, i ^ 0x18, i)
        p = raw[src].copy()
        p[:, 3] = np.minimum(p[:, 3].astype(np.int32) * 2, 255)
        return p

    def material(ti):
        if ti in mats: return mats[ti]
        mat = {"name": f"tfrag{ti}", "doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        if 0 <= ti < len(tex_entries):
            off, w, h, typ, pal, mip, _ = tex_entries[ti]
            px = np.frombuffer(core, np.uint8, count=w * h, offset=tex_base + off).reshape(h, w)
            rgba = palette(pal)[px]
            has_a = bool((rgba[..., 3] < 250).any())
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": g.image(Image.fromarray(np.ascontiguousarray(rgba), "RGBA"), mat["name"], has_a)}
            if has_a: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        g.j["materials"].append(mat)
        mats[ti] = len(g.j["materials"]) - 1
        return mats[ti]

    bad = 0
    for k in range(count):
        h = table + tfrags_off + k * 0x40 if False else tfrags_off + table + k * 0x40
        data = struct.unpack_from("<i", core, h + 0x10)[0]
        ofs = struct.unpack_from("<HHHHHH", core, h + 0x14)  # lod2, shared, lod1, lod0, tex, rgba
        sizes = core[h + 0x20:h + 0x24]  # common, lod2, lod1, lod0
        rgba_size, vert_count = core[h + 0x29], core[h + 0x3C]
        light_ofs = struct.unpack_from("<H", core, h + 0x30)[0]
        view = core[tfrags_off + table + data:]
        hdr = {"ofs": (ofs[0], ofs[1], ofs[2], ofs[3], ofs[4], ofs[5], sizes[0], sizes[1], sizes[2], sizes[3])}
        try:
            base, adgifs, info, verts, st, ind = read_tfrag(view, hdr)
        except Exception:
            bad += 1; continue
        rgbas = np.frombuffer(view, np.uint8, count=rgba_size * 4 * 4, offset=ofs[5]).reshape(-1, 4) if rgba_size else np.full((1, 4), 128, np.uint8)
        active, ip = 0, 0
        for vc, has_ad, end, ad in st:
            if end == 0xFF: break
            if has_ad and ad >= 0 and ad // 5 < len(adgifs): active = adgifs[ad // 5][0]
            for i in range(vc - 2):
                tri = []
                for j in range(3):
                    if ip + j >= len(ind): break
                    vi = info[ind[ip + j]] if ind[ip + j] < len(info) else None
                    if vi is None or vi[3] // 2 >= len(verts): break
                    s, t, parent, vtx = vi
                    p = verts[vtx // 2]
                    c = rgbas[min(vtx // 2, len(rgbas) - 1)]
                    tri.append(((base[0] + p[0]) / 1024, (base[1] + p[1]) / 1024, (base[2] + p[2]) / 1024,
                                (s / 2 if s < 0 else s) / 4096, (t / 2 if t < 0 else t) / 4096, *(np.minimum(c / 128, 1))))
                if len(tri) == 3: geo.setdefault(active, []).append(tri)
                ip += 1
            ip += 2
    total, allp = 0, []
    for ti, tris in geo.items():
        a = np.array(tris, np.float64).reshape(-1, 9)
        P = a[:, :3] @ Z_UP_TO_Y_UP.T
        T = np.arange(len(P)).reshape(-1, 3)
        Cc = a[:, 5:9].astype(np.float32); Cc[:, 3] = 1
        mi = material(ti)
        g.add_node({"name": f"tfrag{ti}", "mesh": g.add_mesh(f"tfrag{ti}", [g.primitive(P, smooth_normals(P, T), a[:, 3:5].astype(np.float32), T, mi, Cc)])})
        total += len(T); allp.append(P)
    g.write(dst)
    print(f"{dst}: {count} tfrags ({bad} unreadable), {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def library():
    from source_to_glb import ROOT, index_add, slug
    game = "Ratchet and Clank"
    gdir = os.path.join(ROOT, "Maps", game)
    for mp in sorted(os.listdir(gdir)):
        cores = [dp for dp, _, fs in os.walk(os.path.join(gdir, mp)) if "level_0_core.wad" in fs]
        if not cores: continue
        file = slug("rac " + mp) + ".glb"
        print(f"== {game} / {mp}")
        spot = convert(cores[0], os.path.join(ROOT, "site", "placer-models", file))
        index_add(file, mp, game, os.path.relpath(cores[0], ROOT).replace("\\", "/") + "/level_0", spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2])
