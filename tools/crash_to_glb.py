"""Turn a Crash Bandicoot: Warped (PS1) level (S00000NN.NSF + .NSD) into one .glb the stage placer can load.

    python tools/crash_to_glb.py <level.NSF> <out.glb>
    python tools/crash_to_glb.py --library

A port of noclip.website's Crash Warped world loader (src/CrashWarped/bin.ts): every WGEO (level section
mesh) except the skybox, at its origin, each triangle/quad textured from its texture chunk (a 256x128 PS1
VRAM page, decoded per colour mode and CLUT), with vertex colours (x2, as the game does). Objects (crates,
enemies, Crash) and animated water aren't included. Units: 1 m = 100 units after the /16; Y up.
"""
import os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals

UNIT = 1 / 400
B64 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_!"


def chunk_name(h):
    h >>= 1
    out = ""
    for _ in range(5):
        out = B64[h & 0x3F] + out; h >>= 6
    return out


def ps1_color(raw):
    raw = raw.astype(np.uint32)
    e = lambda n: ((n << 3) | (n >> 2)).astype(np.uint8)
    a = np.where(raw == 0, 0, np.where(raw & 0x8000, 0x80, 0xFF)).astype(np.uint8)
    return np.stack([e(raw & 31), e((raw >> 5) & 31), e((raw >> 10) & 31), a], -1)


def decode_page(chunk, tex_page, clut):
    """The whole 256x128 page for this colour mode / x base / CLUT, as RGBA."""
    depth = 4 << ((tex_page & 0x180) >> 7)
    tex_x = (tex_page & 0x0F) << 6
    words = np.frombuffer(chunk, "<u2", count=0x8000)
    bytes_ = np.frombuffer(chunk, np.uint8, count=0x10000)
    ys, xs = np.mgrid[0:128, 0:256]
    if depth == 16:
        idx = np.clip(tex_x + xs + 0x100 * ys, 0, len(words) - 1)
        return ps1_color(words[idx])
    clut_x, clut_y = (clut & 0xF) << 4, (clut & 0x1FC0) >> 6
    pal = words[np.clip(clut_x + np.arange(1 << depth) + 0x100 * clut_y, 0, len(words) - 1)]
    if depth == 8:
        index = bytes_[np.clip(xs + 2 * tex_x + 0x200 * ys, 0, len(bytes_) - 1)]
    else:
        two = bytes_[np.clip((xs >> 1) + 2 * tex_x + 0x200 * ys, 0, len(bytes_) - 1)]
        index = np.where(xs & 1, two >> 4, two & 0xF)
    return ps1_color(pal[index])


def parse_uv(d, o):
    clut, page = struct.unpack_from("<H", d, o + 2)[0], struct.unpack_from("<H", d, o + 6)[0]
    us, vs = [], []
    for i in range(0, 0xC, 2):
        if i in (2, 6): continue
        us.append(d[o + i]); vs.append(d[o + i + 1])
    return clut, page, us, vs


def convert(nsf, dst):
    d = open(nsf, "rb").read()
    chunks = {}
    for co in range(0, len(d), 0x10000):
        if struct.unpack_from("<H", d, co)[0] != 0x1234: continue
        if struct.unpack_from("<H", d, co + 2)[0] == 1:
            chunks[chunk_name(struct.unpack_from("<I", d, co + 4)[0])] = d[co:co + 0x10000]
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    pages = {}  # (chunk, mode, clut) -> material index

    def material(cname, page, clut):
        key = (cname, page & ~0x1C00, clut)
        if key in pages: return pages[key]
        if cname not in chunks:
            pages[key] = None
            return None
        rgba = decode_page(chunks[cname], page, clut)
        has_a = bool((rgba[..., 3] == 0).any())
        tex = g.image(Image.fromarray(rgba, "RGBA"), f"{cname}_{page:x}_{clut:x}", has_a)
        mat = {"name": f"{cname}_{page:x}_{clut:x}", "doubleSided": True,
               "pbrMetallicRoughness": {"baseColorTexture": {"index": tex}, "metallicFactor": 0, "roughnessFactor": 1}}
        if has_a: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        g.j["materials"].append(mat)
        pages[key] = len(g.j["materials"]) - 1
        return pages[key]

    parts, tri_total, all_pos = 0, 0, []
    untextured = None
    for co in range(0, len(d), 0x10000):
        if struct.unpack_from("<H", d, co)[0] != 0x1234 or struct.unpack_from("<H", d, co + 2)[0] not in (0, 5): continue
        nfiles = struct.unpack_from("<I", d, co + 8)[0]
        for i in range(nfiles):
            fs = co + struct.unpack_from("<I", d, co + 0x10 + 4 * i)[0]
            if struct.unpack_from("<I", d, fs)[0] != 0x100FFFF: continue
            if struct.unpack_from("<I", d, fs + 8)[0] != 3: continue  # WGEO
            sub = struct.unpack_from("<I", d, fs + 0xC)[0]
            offs = [fs + struct.unpack_from("<I", d, fs + 0x10 + k * 4)[0] for k in range(sub + 1)]
            h = offs[0]
            ox, oy, oz, sky, nv, nt, nq, nuv, ncol, nanim, ntex = struct.unpack_from("<iiiIIIIIIII", d, h)
            if sky: continue
            names = [chunk_name(struct.unpack_from("<I", d, h + 0x2C + 4 * k)[0]) for k in range(ntex)]
            k = np.arange(nv)
            xy = np.frombuffer(d, "<u2", count=nv * 2, offset=offs[1]).reshape(nv, 2)[::-1]  # stored back to front
            zz = np.frombuffer(d, "<u2", count=nv, offset=offs[1] + nv * 4)
            x, y, z = xy[:, 0].astype(np.int64), xy[:, 1].astype(np.int64), zz.astype(np.int64)
            cind = ((y & 3) << 8) | ((x & 0xF) << 4) | (z & 0xF)
            pos = np.stack([x >> 4, y >> 4, z >> 4], 1).astype(np.float64) + np.array([ox, oy, oz]) / 16
            cols = np.frombuffer(d, np.uint8, count=(ncol + 1) * 4, offset=offs[5]).reshape(-1, 4)[:, :3].astype(np.float32) / 255
            vcol = np.minimum(cols[np.minimum(cind, len(cols) - 1)] * 2, 1)
            uvs = [parse_uv(d, offs[4] + 0xC * k) for k in range(nuv)]
            anims = [struct.unpack_from("<I", d, offs[6] + 4 * k)[0] for k in range(nanim)]
            faces = {}  # material -> list of (vertex index, u, v)

            def resolve(uvi):
                if uvi & 0x800:
                    a = anims[uvi & 0x7FF] if (uvi & 0x7FF) < len(anims) else 0
                    start = a & 0x7FF
                    uvi = start if start else 0
                if uvi <= 0 or uvi - 1 >= len(uvs): return None, None
                clut, page, us, vs = uvs[uvi - 1]
                ti = (page & 0x1C00) >> 10
                return material(names[ti], page, clut) if ti < len(names) else None, (us, vs)

            for t in range(nt):
                up = struct.unpack_from("<I", d, offs[2] + 4 * (nt - t - 1))[0]
                lo = struct.unpack_from("<H", d, offs[2] + 4 * nt + 2 * t)[0]
                src = [up >> 20, (up >> 8) & 0xFFF, lo >> 4]
                m, uv = resolve(((up & 0xFF) << 4) | (lo & 0xF))
                faces.setdefault(m, []).append([(src[j], uv[0][j], uv[1][j]) if uv else (src[j], 0, 0) for j in range(3)])
            for q in range(nq):
                up, lo = struct.unpack_from("<II", d, offs[3] + 8 * q)
                src = [up >> 20, (up >> 8) & 0xFFF, lo >> 20, (lo >> 8) & 0xFFF]
                m, uv = resolve(((up & 0xFF) << 4) | (lo & 0xF))
                vv = [(src[j], uv[0][j], uv[1][j]) if uv else (src[j], 0, 0) for j in range(4)]
                faces.setdefault(m, []).append([vv[0], vv[1], vv[2]])
                faces[m].append([vv[2], vv[1], vv[3]])
            prims = []
            for m, fl in faces.items():
                if m is None:
                    if untextured is None:
                        g.j["materials"].append({"name": "untextured", "doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}})
                        untextured = len(g.j["materials"]) - 1
                    m = untextured
                a = np.array(fl, np.float64).reshape(-1, 3)
                vi = np.minimum(a[:, 0].astype(np.int64), nv - 1)
                p = pos[vi] * UNIT
                uv = np.stack([(a[:, 1] + 0.5) / 256, (a[:, 2] + 0.5) / 128], 1).astype(np.float32)
                c = np.concatenate([vcol[vi], np.ones((len(vi), 1), np.float32)], 1)
                tris = np.arange(len(p)).reshape(-1, 3)
                prims.append(g.primitive(p, smooth_normals(p, tris), uv, tris, m, c))
                tri_total += len(tris)
                all_pos.append(p)
            if prims:
                g.add_node({"name": f"section{parts}", "mesh": g.add_mesh(f"section{parts}", prims)})
                parts += 1
    g.write(dst)
    print(f"{dst}: {parts} sections, {tri_total:,} triangles, {len(g.j.get('images', []))} texture pages, "
          f"{os.path.getsize(dst) / 1e6:.1f} MB")
    P = np.concatenate(all_pos)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def library():
    from source_to_glb import ROOT, index_add, slug
    game = "Crash Bandicoot Warped"
    gdir = os.path.join(ROOT, "Maps", game)
    for mp in sorted(os.listdir(gdir)):
        nsf = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.upper().endswith(".NSF")]
        if not nsf: continue
        file = slug("crash " + mp) + ".glb"
        print(f"== {game} / {mp}")
        spot = convert(nsf[0], os.path.join(ROOT, "site", "placer-models", file))
        index_add(file, mp, game, os.path.relpath(nsf[0], ROOT).replace("\\", "/"), spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2])
