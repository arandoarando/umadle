"""Turn a Mario Kart Wii course (.szs) into one .glb the stage placer can load.

    python tools/mkw_to_glb.py <course.szs> <out.glb>

Takes course_model.brres (the track; not the skybox, objects or item boxes) from the archive: every
polygon of its MDL0 drawn by DrawOpa/DrawXlu with its material's first texture (TEX0/PLT0 from the same
.brres), vertex colours as COLOR_0 (the course's baked shading), bone transforms applied. Units: 1 unit =
1 cm (a kart is ~1.8 m), Y up as in the game.
"""
import os, struct, sys
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import gx
from source_to_glb import GLB, smooth_normals

UNIT = 0.01


def cstr(b, o):
    return b[o:b.index(b"\0", o)].decode("latin-1")


def group(b, g):
    """BRRES index group at g -> {name: absolute data offset}."""
    n = struct.unpack_from(">I", b, g + 4)[0]
    out = {}
    for i in range(1, n + 1):
        _, _, _, _, nameo, datao = struct.unpack_from(">HHHHii", b, g + 8 + i * 16)
        out[cstr(b, g + nameo)] = g + datao
    return out


def brres(b):
    """{folder: {name: offset}}"""
    root = struct.unpack_from(">H", b, 12)[0]
    return {k: group(b, v) for k, v in group(b, root + 8).items()}


def read_array(b, o, kind):
    """A vertex array (positions/normals/colours/uvs) -> (id, float array)."""
    size, mdl, dofs, nameo, aid = struct.unpack_from(">IiiiI", b, o)
    if kind == "clr":
        comp, fmt, stride, _, count = struct.unpack_from(">IIBBH", b, o + 0x14)
        d = o + dofs
        if fmt == 5 or fmt == 2:  # RGBA8 / RGBX8
            a = np.frombuffer(b, np.uint8, count=count * 4, offset=d).reshape(-1, 4).astype(np.float32) / 255
            if fmt == 2: a[:, 3] = 1
        elif fmt == 1:
            a = np.frombuffer(b, np.uint8, count=count * 3, offset=d).reshape(-1, 3).astype(np.float32) / 255
            a = np.concatenate([a, np.ones((count, 1), np.float32)], 1)
        elif fmt == 0:
            a = gx._rgb565(np.frombuffer(b, ">u2", count=count, offset=d)).astype(np.float32) / 255
        elif fmt == 3:
            v = np.frombuffer(b, ">u2", count=count, offset=d).astype(np.uint32)
            a = np.stack([(v >> 12) & 15, (v >> 8) & 15, (v >> 4) & 15, v & 15], 1).astype(np.float32) / 15
        elif fmt == 4:
            r = np.frombuffer(b, np.uint8, count=count * 3, offset=d).reshape(-1, 3).astype(np.uint32)
            v = r[:, 0] << 16 | r[:, 1] << 8 | r[:, 2]
            a = np.stack([(v >> 18) & 63, (v >> 12) & 63, (v >> 6) & 63, v & 63], 1).astype(np.float32) / 63
        else:
            return aid, None
        return aid, a
    comp, fmt, frac, stride, count = struct.unpack_from(">IIBBH", b, o + 0x14)
    ncomp = {"pos": (2, 3), "nrm": (3, 9, 3), "uv": (1, 2)}[kind][comp] if kind != "nrm" else (3 if comp == 0 else 9 if comp == 1 else 3)
    dt = {0: "u1", 1: "i1", 2: ">u2", 3: ">i2", 4: ">f4"}[fmt]
    d = o + dofs
    a = np.frombuffer(b, dt, count=count * ncomp, offset=d).reshape(count, ncomp).astype(np.float32)
    if fmt != 4: a /= (1 << frac)
    if kind == "nrm": a = a[:, :3]
    return aid, a


def convert(szs, dst):
    files = gx.u8_archive(open(szs, "rb").read())
    key = next(k for k in files if k.endswith("course_model.brres"))
    b = files[key]
    folders = brres(b)
    models = folders.get("3DModels(NW4R)", {})
    tex0 = folders.get("Textures(NW4R)", {})
    plt0 = folders.get("Palettes(NW4R)", {})
    mdl_name, m = next(iter(models.items()))
    ver = struct.unpack_from(">I", b, m + 8)[0]
    nsec = {8: 11, 9: 11, 10: 14, 11: 14}[ver]
    secs = struct.unpack_from(f">{nsec}i", b, m + 16)
    S = (lambda i: group(b, m + secs[i]) if secs[i] else {})
    if nsec == 14: defs, bones, vtx, nrm, clr, uv, mats, objs = S(0), S(1), S(2), S(3), S(4), S(5), S(8), S(10)
    else: defs, bones, vtx, nrm, clr, uv, mats, objs = S(0), S(1), S(2), S(3), S(4), S(5), S(6), S(8)

    arrays = {k: dict(read_array(b, o, k) for o in grp.values()) for k, grp in
              (("pos", vtx), ("nrm", nrm), ("clr", clr), ("uv", uv))}
    bone_list = sorted(bones.values())
    bone_mtx = {}
    for o in bones.values():
        idx = struct.unpack_from(">I", b, o + 0x0C)[0]
        mtx = np.array(struct.unpack_from(">12f", b, o + 0x70)).reshape(3, 4)
        bone_mtx[idx] = mtx

    # Draw calls: (material, object) from DrawOpa / DrawXlu.
    draws = []
    for nm in ("DrawOpa", "DrawXlu"):
        if nm not in defs: continue
        o = defs[nm]
        while b[o] == 0x04:
            mat, obj, bone = struct.unpack_from(">HHH", b, o + 1)
            draws.append((mat, obj, nm == "DrawXlu"))
            o += 8
    mat_by_index = {struct.unpack_from(">I", b, o + 0x0C)[0]: (n, o) for n, o in mats.items()}
    obj_by_index = {}
    for n, o in objs.items():
        obj_by_index[struct.unpack_from(">I", b, o + 0x3C)[0]] = (n, o)

    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    images, gmats = {}, {}

    def texture(name, palname):
        if (name, palname) in images: return images[(name, palname)]
        res = None
        if name in tex0:
            t = tex0[name]
            dofs = struct.unpack_from(">i", b, t + 0x10)[0]
            w, h, fmt = struct.unpack_from(">HHI", b, t + 0x1C)
            pal = None
            pn = palname or name
            if fmt in (8, 9, 10) and pn in plt0:
                p = plt0[pn]
                pfmt, pcount = struct.unpack_from(">IH", b, p + 0x18)
                pal = gx.palette(b[p + struct.unpack_from(">i", b, p + 0x10)[0]:], pfmt, pcount)
            try:
                im = gx.decode_texture(b[t + dofs:], fmt, w, h, pal)
                alpha = bool((np.asarray(im)[..., 3] < 250).any())
                res = (g.image(im, name, alpha), alpha)
            except Exception as e:
                print("  texture", name, e)
        images[(name, palname)] = res
        return res

    def material(mi, xlu):
        if (mi, xlu) in gmats: return gmats[(mi, xlu)]
        name, o = mat_by_index[mi]
        cull = struct.unpack_from(">I", b, o + 0x18)[0]
        ntex, layer = struct.unpack_from(">Ii", b, o + 0x2C)
        tex = None
        if ntex and layer:
            lo = o + layer
            tn = cstr(b, lo + struct.unpack_from(">i", b, lo)[0])
            po = struct.unpack_from(">i", b, lo + 4)[0]
            tex = texture(tn, cstr(b, lo + po) if po else None)
        mat = {"name": name, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        if tex:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": tex[0]}
            if tex[1]: mat["alphaMode"], mat["alphaCutoff"] = ("BLEND", None) if xlu else ("MASK", 0.5)
            if mat.get("alphaCutoff") is None: mat.pop("alphaCutoff", None)
        if cull != 2: mat["doubleSided"] = True
        g.j["materials"].append(mat)
        gmats[(mi, xlu)] = len(g.j["materials"]) - 1
        return gmats[(mi, xlu)]

    tri_total, prims_by_mat = 0, {}
    for mi, oi, xlu in draws:
        if oi not in obj_by_index: continue
        oname, o = obj_by_index[oi]
        bone = struct.unpack_from(">i", b, o + 0x08)[0]
        vcd_lo, vcd_hi = struct.unpack_from(">II", b, o + 0x0C)
        _, dl_size, dl_ofs = struct.unpack_from(">IIi", b, o + 0x24)
        dl = b[o + 0x24 + dl_ofs:o + 0x24 + dl_ofs + dl_size]
        ids = struct.unpack_from(">12h", b, o + 0x48)
        pos_id, nrm_id, c0_id, c1_id = ids[:4]
        uv_id = ids[4]
        types = gx.vcd_types(vcd_lo, vcd_hi)
        cols, tris = gx.read_dl(dl, types)
        if not len(tris) or "pos" not in cols: continue
        P = arrays["pos"].get(pos_id)
        if P is None: continue
        pos = P[np.minimum(cols["pos"], len(P) - 1)]
        if pos.shape[1] == 2: pos = np.concatenate([pos, np.zeros((len(pos), 1), np.float32)], 1)
        if bone >= 0 and bone in bone_mtx:
            M = bone_mtx[bone]
            pos = pos @ M[:, :3].T + M[:, 3]
        nrmv = None
        if "nrm" in cols and nrm_id >= 0 and arrays["nrm"].get(nrm_id) is not None:
            N = arrays["nrm"][nrm_id]
            nrmv = N[np.minimum(cols["nrm"], len(N) - 1)]
            if bone >= 0 and bone in bone_mtx: nrmv = nrmv @ bone_mtx[bone][:, :3].T
            nrmv = nrmv / np.maximum(np.linalg.norm(nrmv, axis=1, keepdims=True), 1e-6)
        uvv = np.zeros((len(pos), 2), np.float32)
        if "tex0" in cols and uv_id >= 0 and arrays["uv"].get(uv_id) is not None:
            U = arrays["uv"][uv_id]
            uvv = U[np.minimum(cols["tex0"], len(U) - 1)][:, :2]
        colv = None
        if "clr0" in cols and c0_id >= 0 and arrays["clr"].get(c0_id) is not None:
            Cc = arrays["clr"][c0_id]
            colv = Cc[np.minimum(cols["clr0"], len(Cc) - 1)]
        tris = tris[:, ::-1]  # GX front faces are clockwise
        if nrmv is None: nrmv = smooth_normals(pos.astype(np.float64), tris)
        gm = material(mi, xlu)
        prims_by_mat.setdefault(gm, []).append((pos * UNIT, nrmv, uvv, tris, colv))
        tri_total += len(tris)

    for gm, parts in prims_by_mat.items():
        pos = np.concatenate([p[0] for p in parts]); nrmv = np.concatenate([p[1] for p in parts])
        uvv = np.concatenate([p[2] for p in parts])
        offs = np.cumsum([0] + [len(p[0]) for p in parts[:-1]])
        tris = np.concatenate([p[3] + off for p, off in zip(parts, offs)])
        colv = None
        if any(p[4] is not None for p in parts):
            colv = np.concatenate([p[4] if p[4] is not None else np.ones((len(p[0]), 4), np.float32) for p in parts])
            # Opaque materials: vertex alpha would make them see-through in some viewers.
            if g.j["materials"][gm].get("alphaMode") != "BLEND": colv[:, 3] = 1
        name = g.j["materials"][gm]["name"]
        g.add_node({"name": name, "mesh": g.add_mesh(name, [g.primitive(pos, nrmv, uvv, tris, gm, colv)])})
    g.write(dst)
    print(f"{dst}: MDL0 v{ver} '{mdl_name}', {len(draws)} draws, {tri_total:,} triangles, "
          f"{len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    return start_spot(files)


def start_spot(files):
    """The first kart start position (KTPT in course.kmp), placer axes."""
    k = next((v for n, v in files.items() if n.endswith("course.kmp")), None)
    if not k or k[:4] != b"RKMD": return None
    nsec, hlen = struct.unpack_from(">HH", k, 8)
    offs = struct.unpack_from(f">{nsec}I", k, 0x10)
    for so in offs:
        s = hlen + so
        if k[s:s + 4] == b"KTPT":
            x, y, z = struct.unpack_from(">3f", k, s + 8)
            return [round(x * UNIT, 2), round(y * UNIT, 2), round(z * UNIT, 2)]
    return None




def library():
    from source_to_glb import ROOT, index_add, slug
    game = "Mario Kart Wii"
    gdir = os.path.join(ROOT, "Maps", game)
    for mp in sorted(os.listdir(gdir)):
        szs = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.endswith(".szs")]
        if not szs: continue
        file = slug(mp) + ".glb"
        print(f"== {game} / {mp}")
        spot = convert(szs[0], os.path.join(ROOT, "site", "placer-models", file))
        index_add(file, mp, game, os.path.relpath(szs[0], ROOT).replace("\\", "/") + ", spot = the first kart start", spot, scale=0.4)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2])
