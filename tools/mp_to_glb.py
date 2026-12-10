"""Turn a Metroid Prime 1 or 2 world (a GameCube MetroidN.pak) into one .glb the stage placer can load.

    python tools/mp_to_glb.py <world.pak> <out.glb>
    python tools/mp_to_glb.py --library

Every area (MREA) in the pak is placed by the transform in its own header: its world geometry, with each
surface's material taking its diffuse texture (TXTR from the same pak; the lightmap layer is skipped),
alpha test / blend from the material flags, and vertex colours as COLOR_0. Prime's Z up becomes glTF's
Y up; units are metres. Actors (doors, enemies, scripted platforms) and the skybox aren't included.
"""
import os, struct, sys, zlib
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import gx
from source_to_glb import GLB, smooth_normals, C as SRC_TO_GLTF

TXTR_TO_GX = {0: 0, 1: 1, 2: 2, 3: 3, 4: 8, 5: 9, 6: 10, 7: 4, 8: 5, 9: 6, 10: 14}


# ---------------------------------------------------------------- LZO1X (Metroid Prime 2 compression)
def lzo1x(src, out_len):
    s, ip, op = src, 0, bytearray()
    n = len(s)

    def lit(cnt):
        nonlocal ip
        op.extend(s[ip:ip + cnt]); ip += cnt

    def copy_match(pos, cnt):
        if op and len(op) - pos >= cnt:
            op.extend(op[pos:pos + cnt])
        else:
            for i in range(cnt): op.append(op[pos + i])

    state = "loop"
    t = 0
    if s[0] > 17:
        t = s[0] - 17; ip = 1
        if t < 4: state = "match_next"
        else: lit(t); state = "first_literal_run"
    while ip < n and len(op) < out_len:
        if state == "loop":
            t = s[ip]; ip += 1
            if t >= 16: state = "match"; continue
            if t == 0:
                while s[ip] == 0: t += 255; ip += 1
                t += 15 + s[ip]; ip += 1
            lit(t + 3)
            state = "first_literal_run"
        elif state == "first_literal_run":
            t = s[ip]; ip += 1
            if t >= 16: state = "match"; continue
            pos = len(op) - (1 + 0x0800) - (t >> 2) - (s[ip] << 2); ip += 1
            copy_match(pos, 3)
            state = "match_done"
        elif state == "match":
            if t >= 64:
                pos = len(op) - 1 - ((t >> 2) & 7) - (s[ip] << 3); ip += 1
                copy_match(pos, (t >> 5) - 1 + 2)
            elif t >= 32:
                t &= 31
                if t == 0:
                    while s[ip] == 0: t += 255; ip += 1
                    t += 31 + s[ip]; ip += 1
                pos = len(op) - 1 - ((s[ip] >> 2) + (s[ip + 1] << 6)); ip += 2
                copy_match(pos, t + 2)
            elif t >= 16:
                pos = len(op) - ((t & 8) << 11)
                t &= 7
                if t == 0:
                    while s[ip] == 0: t += 255; ip += 1
                    t += 7 + s[ip]; ip += 1
                pos -= (s[ip] >> 2) + (s[ip + 1] << 6); ip += 2
                if pos == len(op): break  # end of stream
                pos -= 0x4000
                copy_match(pos, t + 2)
            else:
                pos = len(op) - 1 - (t >> 2) - (s[ip] << 2); ip += 1
                copy_match(pos, 2)
            state = "match_done"
        elif state == "match_done":
            t = s[ip - 2] & 3
            state = "loop" if t == 0 else "match_next"
        elif state == "match_next":
            lit(t)
            t = s[ip]; ip += 1
            state = "match"
    return bytes(op)


def lzo_segments(data, out_len):
    """MP2's segmented LZO: s16 sizes, negative = stored."""
    out, o = bytearray(), 0
    while len(out) < out_len and o + 2 <= len(data):
        size = struct.unpack_from(">h", data, o)[0]; o += 2
        if size < 0:
            out += data[o:o - size]; o -= size
        else:
            out += lzo1x(data[o:o + size], min(0x4000, out_len - len(out))); o += size
    return bytes(out[:out_len])


# ---------------------------------------------------------------- PAK
class Pak:
    def __init__(self, path):
        d = self.d = open(path, "rb").read()
        o = 8
        n = struct.unpack_from(">I", d, o)[0]; o += 4
        for _ in range(n):
            o += 8; ln = struct.unpack_from(">I", d, o)[0]; o += 4 + ln
        n = struct.unpack_from(">I", d, o)[0]; o += 4
        self.res = {}
        self.order = []
        for i in range(n):
            comp, typ, rid, size, ofs = struct.unpack_from(">I4sIII", d, o + i * 20)
            self.res[rid] = (comp, typ.decode(), size, ofs)
            self.order.append(rid)

    def get(self, rid):
        if rid not in self.res: return None
        comp, typ, size, ofs = self.res[rid]
        raw = self.d[ofs:ofs + size]
        if not comp: return raw
        out_len = struct.unpack_from(">I", raw, 0)[0]
        body = raw[4:]
        if body[:1] == b"\x78":
            try: return zlib.decompress(body)
            except zlib.error: pass
        return lzo_segments(body, out_len)

    def of_type(self, typ):
        return [r for r in self.order if self.res[r][1] == typ]


def txtr(data):
    fmt, w, h, mips = struct.unpack_from(">IHHI", data, 0)
    o, pal = 12, None
    g = TXTR_TO_GX[fmt]
    if g in (8, 9, 10):
        pfmt, pw, ph = struct.unpack_from(">IHH", data, o); o += 8
        pal = gx.palette(data[o:], pfmt, pw * ph); o += pw * ph * 2
    return gx.decode_texture(data[o:], g, w, h, pal)


# ---------------------------------------------------------------- MREA
def mrea_sections(d):
    ver = struct.unpack_from(">I", d, 4)[0]
    xf = np.array(struct.unpack_from(">12f", d, 8)).reshape(3, 4)
    al = lambda x: (x + 31) & ~31
    if ver <= 0x0F:  # MP1
        nmodels, nsec, geo = struct.unpack_from(">III", d, 0x38)
        sizes = struct.unpack_from(f">{nsec}I", d, 0x60)
        o = al(0x60 + nsec * 4)
        secs = []
        for sz in sizes: secs.append(d[o:o + sz]); o += sz
        return ver, xf, nmodels, secs, geo
    # MP2: the same section list, stored in compressed blocks.
    nmodels, _, nsec, geo = struct.unpack_from(">IIII", d, 0x38)
    nblocks = struct.unpack_from(">I", d, 0x70)[0]
    o = 0x80
    sizes = struct.unpack_from(f">{nsec}I", d, o); o = al(o + nsec * 4)
    blocks = [struct.unpack_from(">IIII", d, o + i * 16) for i in range(nblocks)]; o = al(o + nblocks * 16)
    data = bytearray()
    for buf, usize, csize, count in blocks:
        if csize == 0:
            data += d[o:o + usize]; o += al(usize)
        else:
            pad = (32 - csize % 32) % 32
            data += lzo_segments(d[o + pad:o + pad + csize], usize); o += pad + csize
    secs, p = [], 0
    for sz in sizes: secs.append(bytes(data[p:p + sz])); p += sz
    return ver, xf, nmodels, secs, geo


def materials(sec, mp2):
    o = 0
    ntex = struct.unpack_from(">I", sec, o)[0]; o += 4
    tex_ids = struct.unpack_from(f">{ntex}I", sec, o); o += 4 * ntex
    nmat = struct.unpack_from(">I", sec, o)[0]; o += 4
    ends = struct.unpack_from(f">{nmat}I", sec, o); o += 4 * nmat
    base, out = o, []
    for i in range(nmat):
        m = base + (ends[i - 1] if i else 0)
        flags, nt = struct.unpack_from(">II", sec, m)
        tidx = struct.unpack_from(f">{nt}I", sec, m + 8)
        vtx = struct.unpack_from(">I", sec, m + 8 + 4 * nt)[0]
        # Diffuse: skip the lightmap (flag 0x800 puts it first).
        diffuse = None
        if nt:
            k = 1 if (flags & 0x800 and nt > 1) else 0
            diffuse = tex_ids[tidx[k]] if tidx[k] < len(tex_ids) else None
        out.append({"flags": flags, "tex": diffuse, "vtx": vtx, "lightmap_first": bool(flags & 0x800)})
    return out


def vcd_from_flags(f):
    """Retro's vertex attribute flags (2 bits per attribute from POS) -> gx types (all index16 when present)."""
    names = ["pos", "nrm", "clr0", "clr1"] + [f"tex{i}" for i in range(7)]
    return {n: (3 if (f >> (2 * i)) & 3 else 0) for i, n in enumerate(names)}


def arr(b, dt, n):
    k = len(b) // (np.dtype(dt).itemsize * n)
    return np.frombuffer(b, dt, count=k * n).reshape(k, n)


def world_models(secs, geo, nmodels, mp2):
    mats = materials(secs[geo], mp2)
    s = geo + 1
    models = []
    for _ in range(nmodels):
        hdr = secs[s]; s += 1
        pos = arr(secs[s], ">f4", 3).astype(np.float64); s += 1
        nrm = arr(secs[s], ">i2", 3).astype(np.float64) / 0x8000; s += 1
        clr = arr(secs[s], np.uint8, 4).astype(np.float32) / 255; s += 1
        uv = arr(secs[s], ">f4", 2).astype(np.float32); s += 1
        # Optional short (lightmap) UVs, then the surface offset table.
        def is_offsets(b):
            if len(b) < 4: return False
            n = struct.unpack_from(">I", b, 0)[0]
            return 0 < n < 10000 and len(b) >= 4 + 4 * n and (len(b) - (4 + 4 * n)) < 32
        suv = None
        if not is_offsets(secs[s]):
            suv = arr(secs[s], ">i2", 2).astype(np.float32) / 0x8000; s += 1
        nsurf = struct.unpack_from(">I", secs[s], 0)[0]; s += 1
        surfaces = []
        for _ in range(nsurf):
            b = secs[s]; s += 1
            mi = struct.unpack_from(">I", b, 0x0C)[0]
            dl_size = struct.unpack_from(">H", b, 0x12)[0] & 0x7FFF
            extra = struct.unpack_from(">I", b, 0x1C)[0]
            start = None
            for hlen in ((0x2C, 0x30, 0x34) if mp2 else (0x2C, 0x30)):
                c = (hlen + extra + 31) & ~31
                if c < len(b) and b[c] & 0xF8 in (0x80, 0x90, 0x98, 0xA0): start = c; break
            if start is None: continue
            surfaces.append((mi, b[start:start + dl_size] if dl_size else b[start:]))
        models.append((pos, nrm, clr, uv, suv, surfaces))
    return mats, models


def convert(pak_path, dst):
    pak = Pak(pak_path)
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    tex_cache, mat_cache = {}, {}
    tri_total, areas, first_area_center = 0, 0, None

    def texture(tid):
        if tid in tex_cache: return tex_cache[tid]
        res = None
        data = pak.get(tid)
        if data:
            try:
                im = txtr(data)
                res = (g.image(im, f"{tid:08X}", bool((np.asarray(im)[..., 3] < 250).any())), bool((np.asarray(im)[..., 3] < 250).any()))
            except Exception as e:
                print(f"  TXTR {tid:08X}: {e}")
        tex_cache[tid] = res
        return res

    def material(m):
        key = (m["tex"], m["flags"] & 0x30)
        if key in mat_cache: return mat_cache[key]
        mat = {"name": f"{m['tex'] or 0:08X}", "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}, "doubleSided": True}
        t = texture(m["tex"]) if m["tex"] else None
        if t:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": t[0]}
            if m["flags"] & 0x10: mat["alphaMode"] = "BLEND"
            elif m["flags"] & 0x20 and t[1]: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        elif m["flags"] & 0x10:
            mat["alphaMode"] = "BLEND"
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [1, 1, 1, 0.3]
        g.j["materials"].append(mat)
        mat_cache[key] = len(g.j["materials"]) - 1
        return mat_cache[key]

    for rid in pak.of_type("MREA"):
        d = pak.get(rid)
        try:
            ver, xf, nmodels, secs, geo = mrea_sections(d)
            mats, models = world_models(secs, geo, nmodels, ver > 0x0F)
        except Exception as e:
            print(f"  MREA {rid:08X}: {e}")
            continue
        by_mat = {}
        for pos, nrm, clr, uv, suv, surfaces in models:
            for mi, dl in surfaces:
                if mi >= len(mats): continue
                m = mats[mi]
                types = vcd_from_flags(m["vtx"])
                try:
                    cols, tris = gx.read_dl(dl, types)
                except Exception:
                    continue
                if not len(tris) or "pos" not in cols: continue
                p = pos[np.minimum(cols["pos"], len(pos) - 1)]
                p = p @ xf[:, :3].T + xf[:, 3]
                n = None
                if "nrm" in cols and len(nrm):
                    n = nrm[np.minimum(cols["nrm"], len(nrm) - 1)] @ xf[:, :3].T
                # Diffuse UVs: the material's diffuse layer (tex1 when a lightmap takes tex0).
                k = 1 if m["lightmap_first"] and "tex1" in cols else 0
                u = np.zeros((len(p), 2), np.float32)
                if f"tex{k}" in cols and len(uv): u = uv[np.minimum(cols[f"tex{k}"], len(uv) - 1)]
                c = clr[np.minimum(cols["clr0"], len(clr) - 1)] if "clr0" in cols and len(clr) else None
                by_mat.setdefault(material(m), []).append((p, n, u, c, tris[:, ::-1]))
        if not by_mat: continue
        prims = []
        for gm, parts in by_mat.items():
            P = np.concatenate([x[0] for x in parts])
            offs = np.cumsum([0] + [len(x[0]) for x in parts[:-1]])
            T = np.concatenate([x[4] + o for x, o in zip(parts, offs)])
            N = np.concatenate([x[1] for x in parts]) if all(x[1] is not None for x in parts) else None
            U = np.concatenate([x[2] for x in parts])
            Cc = None
            if all(x[3] is not None for x in parts):
                Cc = np.concatenate([x[3] for x in parts]).copy()
                Cc[:, :3] = np.maximum(Cc[:, :3], 0.35)  # vertex colours are often dark ambient; keep the texture visible
                if g.j["materials"][gm].get("alphaMode") != "BLEND": Cc[:, 3] = 1
            Pg = P @ SRC_TO_GLTF.T
            Ng = N @ SRC_TO_GLTF.T if N is not None else smooth_normals(Pg, T)
            if N is not None: Ng /= np.maximum(np.linalg.norm(Ng, axis=1, keepdims=True), 1e-9)
            prims.append(g.primitive(Pg, Ng, U, T, gm, Cc))
            tri_total += len(T)
            if first_area_center is None: first_area_center = Pg.mean(0)
        g.add_node({"name": f"area {rid:08X}", "mesh": g.add_mesh(f"area {rid:08X}", prims)})
        areas += 1
    g.write(dst)
    print(f"{dst}: {areas} areas, {tri_total:,} triangles, {len(g.j.get('images', []))} textures, "
          f"{os.path.getsize(dst) / 1e6:.1f} MB")
    return [round(float(x), 2) for x in first_area_center] if first_area_center is not None else None


def library():
    from source_to_glb import ROOT, index_add, slug
    for game in ("Metroid Prime", "Metroid Prime 2"):
        gdir = os.path.join(ROOT, "Maps", game)
        for mp in sorted(os.listdir(gdir)):
            paks = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.lower().endswith(".pak")]
            if not paks: continue
            file = slug(("mp2 " if game.endswith("2") else "") + mp) + ".glb"
            print(f"== {game} / {mp}")
            spot = convert(paks[0], os.path.join(ROOT, "site", "placer-models", file))
            index_add(file, mp, game, os.path.relpath(paks[0], ROOT).replace("\\", "/") + ", spot = the first area's middle", spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2])
