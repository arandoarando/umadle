"""Turn Wind Waker's Great Sea (Stage/sea: Stage.arc + Room1-49.arc) into one .glb the stage placer can load.

    python tools/ww_to_glb.py <stage folder> <out.glb>
    python tools/ww_to_glb.py --library

Each room's J3D models (bdl/model.bdl, model1, model3: the island, its shallows, extras) are placed by the
stage's MULT table (room grid 100 000 units apart), with a flat sea plane at height 0 across the grid.
Materials take their first texture, cull mode, alpha test and blend; vertex colours become COLOR_0.
Units: 1 unit = 1 cm, Y up. Actors (trees, NPCs, the animated ocean) aren't included.
"""
import math, os, struct, sys
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import gx
from source_to_glb import GLB, smooth_normals

UNIT = 0.01
WRAP = {0: 33071, 1: 10497, 2: 33648}


def chunks(b):
    out, o = {}, 0x20
    while o + 8 <= len(b):
        tag, size = struct.unpack_from(">4sI", b, o)
        if size == 0: break
        out[tag.decode("latin-1")] = (o, size)
        o += size
    return out


def read_values(b, o, n_bytes, comp_type, ncomp, frac):
    dt = {0: "u1", 1: "i1", 2: ">u2", 3: ">i2", 4: ">f4"}[comp_type]
    size = np.dtype(dt).itemsize * ncomp
    count = n_bytes // size
    a = np.frombuffer(b, dt, count=count * ncomp, offset=o).reshape(count, ncomp).astype(np.float32)
    if comp_type != 4: a /= (1 << frac)
    return a


def read_colors(b, o, n_bytes, comp_type):
    if comp_type in (2, 5):
        n = n_bytes // 4
        a = np.frombuffer(b, np.uint8, count=n * 4, offset=o).reshape(n, 4).astype(np.float32) / 255
        if comp_type == 2: a[:, 3] = 1
        return a
    if comp_type == 1:
        n = n_bytes // 3
        a = np.frombuffer(b, np.uint8, count=n * 3, offset=o).reshape(n, 3).astype(np.float32) / 255
        return np.concatenate([a, np.ones((n, 1), np.float32)], 1)
    if comp_type == 0:
        return gx._rgb565(np.frombuffer(b, ">u2", count=n_bytes // 2, offset=o)).astype(np.float32) / 255
    if comp_type == 3:
        v = np.frombuffer(b, ">u2", count=n_bytes // 2, offset=o).astype(np.uint32)
        return np.stack([(v >> 12) & 15, (v >> 8) & 15, (v >> 4) & 15, v & 15], 1).astype(np.float32) / 15
    return None


def srt(s, r, t):
    """J3D joint local matrix (4x4): T * Rz * Ry * Rx * S."""
    rx, ry, rz = r
    cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    m = np.eye(4)
    m[:3, :3] = Rz @ Ry @ Rx @ np.diag(s)
    m[:3, 3] = t
    return m


def read_bdl(b):
    """-> (shapes [(material index, pos, nrm or None, uv, colors or None, tris)], materials [dict], textures [dict])."""
    C = chunks(b)

    # VTX1: vertex arrays.
    vo, vs = C["VTX1"]
    fmt_ofs = struct.unpack_from(">I", b, vo + 8)[0]
    data_ofs = list(struct.unpack_from(">13I", b, vo + 0x0C))
    fmts, o = {}, vo + fmt_ofs
    while True:
        attr, cnt, typ, frac = struct.unpack_from(">IIIB", b, o)
        if attr == 0xFF: break
        fmts[attr] = (cnt, typ, frac); o += 16
    slot = {9: 0, 10: 1, 11: 3, 12: 4, **{13 + i: 5 + i for i in range(8)}}
    nz = sorted(x for x in data_ofs if x)
    arrays = {}
    for attr, (cnt, typ, frac) in fmts.items():
        if attr not in slot or not data_ofs[slot[attr]]: continue
        start = data_ofs[slot[attr]]
        end = next((x for x in nz if x > start), vs)
        n = end - start
        if attr == 9: arrays["pos"] = read_values(b, vo + start, n, typ, 3 if cnt else 2, frac)
        elif attr == 10: arrays["nrm"] = read_values(b, vo + start, n, typ, 3, frac)
        elif attr in (11, 12): arrays["clr0" if attr == 11 else "clr1"] = read_colors(b, vo + start, n, typ)
        else: arrays[f"tex{attr - 13}"] = read_values(b, vo + start, n, typ, 2 if cnt else 1, frac)

    # JNT1 + INF1 hierarchy -> joint world matrices; INF1 also gives each shape's material.
    jo, _ = C["JNT1"]
    njoint, = struct.unpack_from(">H", b, jo + 8)
    entry_ofs, remap_ofs = struct.unpack_from(">II", b, jo + 0x0C)
    local = []
    for i in range(njoint):
        e = jo + entry_ofs + struct.unpack_from(">H", b, jo + remap_ofs + i * 2)[0] * 0x40
        sc = struct.unpack_from(">3f", b, e + 4)
        rot = [v * math.pi / 32768 for v in struct.unpack_from(">3h", b, e + 0x10)]
        tr = struct.unpack_from(">3f", b, e + 0x18)
        local.append(srt(sc, rot, tr))
    io_, _ = C["INF1"]
    hier = struct.unpack_from(">I", b, io_ + 0x14)[0]
    o = io_ + hier
    world = [np.eye(4)] * njoint
    stack, last_joint, last_mat, shape_mat = [], None, 0, {}
    parent = None
    while True:
        typ, idx = struct.unpack_from(">HH", b, o); o += 4
        if typ == 0: break
        if typ == 1:
            stack.append(parent); parent = last_joint if last_joint is not None else parent
        elif typ == 2:
            parent = stack.pop() if stack else None
        elif typ == 0x10:
            world[idx] = (world[parent] if parent is not None else np.eye(4)) @ local[idx]
            last_joint = idx
        elif typ == 0x11:
            last_mat = idx
        elif typ == 0x12:
            shape_mat[idx] = last_mat
    # The parent of a joint is the joint before the "open" (1) that precedes it; the loop above keeps that.

    # DRW1 / EVP1: matrix slots -> joint (rigid) or envelope (weighted).
    do, _ = C["DRW1"]
    ndrw, = struct.unpack_from(">H", b, do + 8)
    w_ofs, d_ofs = struct.unpack_from(">II", b, do + 0x0C)
    drw = [(b[do + w_ofs + i], struct.unpack_from(">H", b, do + d_ofs + i * 2)[0]) for i in range(ndrw)]
    env = []
    if "EVP1" in C:
        eo, _ = C["EVP1"]
        nenv, = struct.unpack_from(">H", b, eo + 8)
        cnt_o, idx_o, wt_o, inv_o = struct.unpack_from(">IIII", b, eo + 0x0C)
        ji, wi = 0, 0
        inv = {}
        for e in range(nenv):
            n = b[eo + cnt_o + e]
            parts = []
            for k in range(n):
                j = struct.unpack_from(">H", b, eo + idx_o + (ji + k) * 2)[0]
                w = struct.unpack_from(">f", b, eo + wt_o + (wi + k) * 4)[0]
                if j not in inv:
                    m = np.eye(4); m[:3] = np.array(struct.unpack_from(">12f", b, eo + inv_o + j * 48)).reshape(3, 4)
                    inv[j] = m
                parts.append((j, w))
            ji += n; wi += n
            env.append(sum(w * (world[j] @ inv[j]) for j, w in parts) if parts else np.eye(4))

    def drw_matrix(i):
        if i >= len(drw): return np.eye(4)
        weighted, d = drw[i]
        if weighted: return env[d] if d < len(env) else np.eye(4)
        return world[d] if d < len(world) else np.eye(4)

    # SHP1: shapes -> packets of display lists, with their matrix tables.
    so, _ = C["SHP1"]
    nshape, = struct.unpack_from(">H", b, so + 8)
    (sh_ofs, sh_remap, _, attr_ofs, mtx_tab, prim_ofs, mtxdata_ofs, pkt_ofs) = struct.unpack_from(">8I", b, so + 0x0C)
    shapes = []
    for si in range(nshape):
        e = so + sh_ofs + struct.unpack_from(">H", b, so + sh_remap + si * 2)[0] * 0x28
        mtype, npkt, aofs, first_md, first_pkt = struct.unpack_from(">BxHHHH", b, e)
        types, o = {}, so + attr_ofs + aofs
        while True:
            attr, typ = struct.unpack_from(">II", b, o); o += 8
            if attr == 0xFF: break
            name = gx.ATTRS[attr] if attr < len(gx.ATTRS) else None
            if name: types[name] = typ
        current = []
        P, N, U, Cl, T = [], [], [], [], []
        base = 0
        for p in range(npkt):
            psize, poff = struct.unpack_from(">II", b, so + pkt_ofs + (first_pkt + p) * 8)
            _, mcount, mfirst = struct.unpack_from(">HHI", b, so + mtxdata_ofs + (first_md + p) * 8)
            slots = list(struct.unpack_from(f">{mcount}H", b, so + mtx_tab + mfirst * 2))
            if len(current) < len(slots): current += [0] * (len(slots) - len(current))
            for k, s in enumerate(slots):
                if s != 0xFFFF: current[k] = s
            dl = b[so + prim_ofs + poff:so + prim_ofs + poff + psize]
            cols, tris = gx.read_dl(dl, types)
            if not len(tris) or "pos" not in cols or "pos" not in arrays: continue
            pos = arrays["pos"][np.minimum(cols["pos"], len(arrays["pos"]) - 1)].astype(np.float64)
            if pos.shape[1] == 2: pos = np.concatenate([pos, np.zeros((len(pos), 1))], 1)
            nrm = None
            if "nrm" in cols and "nrm" in arrays:
                nrm = arrays["nrm"][np.minimum(cols["nrm"], len(arrays["nrm"]) - 1)].astype(np.float64)
            # Matrices: per vertex (PNMTXIDX / 3 picks the packet's slot), else the packet's first.
            if mtype in (1, 2):  # billboards: leave in model space at their joint
                mats_idx = np.zeros(len(pos), np.int64)
            elif "pnmtx" in cols:
                mats_idx = cols["pnmtx"] // 3
            else:
                mats_idx = np.zeros(len(pos), np.int64)
            out_p, out_n = np.empty_like(pos), (np.empty_like(nrm) if nrm is not None else None)
            for k in np.unique(mats_idx):
                sel = mats_idx == k
                M = drw_matrix(current[k] if k < len(current) else 0)
                out_p[sel] = pos[sel] @ M[:3, :3].T + M[:3, 3]
                if nrm is not None: out_n[sel] = nrm[sel] @ M[:3, :3].T
            uv = np.zeros((len(pos), 2), np.float32)
            if "tex0" in cols and "tex0" in arrays:
                a = arrays["tex0"]; uv = a[np.minimum(cols["tex0"], len(a) - 1)]
                if uv.shape[1] == 1: uv = np.concatenate([uv, np.zeros_like(uv)], 1)
            cl = None
            if "clr0" in cols and arrays.get("clr0") is not None:
                a = arrays["clr0"]; cl = a[np.minimum(cols["clr0"], len(a) - 1)]
            P.append(out_p); N.append(out_n); U.append(uv); Cl.append(cl); T.append(tris + base)
            base += len(pos)
        if not P: continue
        pos = np.concatenate(P)
        nrm = np.concatenate(N) if all(n is not None for n in N) else None
        if nrm is not None: nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
        cl = np.concatenate(Cl) if all(c is not None for c in Cl) else None
        shapes.append((shape_mat.get(si, 0), pos, nrm, np.concatenate(U), cl, np.concatenate(T)[:, ::-1]))

    # MAT3: per material its first texture, cull mode, alpha compare, blend.
    mo, _ = C["MAT3"]
    nmat, = struct.unpack_from(">H", b, mo + 8)
    t = struct.unpack_from(">30I", b, mo + 0x0C)
    names = {}
    if t[2]:
        no = mo + t[2]
        nn = struct.unpack_from(">H", b, no)[0]
        for i in range(nn):
            so_ = struct.unpack_from(">H", b, no + 4 + i * 4 + 2)[0]
            names[i] = b[no + so_:b.index(b"\0", no + so_)].decode("latin-1")
    materials = []
    for i in range(nmat):
        e = mo + t[0] + struct.unpack_from(">H", b, mo + t[1] + i * 2)[0] * 0x14C
        flag, cull_i = b[e], b[e + 1]
        tex_i = struct.unpack_from(">H", b, e + 0x84)[0]
        alpha_i, blend_i = struct.unpack_from(">HH", b, e + 0x146)
        cull = struct.unpack_from(">I", b, mo + t[4] + cull_i * 4)[0] if t[4] else 2
        tex = struct.unpack_from(">H", b, mo + t[15] + tex_i * 2)[0] if tex_i != 0xFFFF and t[15] else None
        alpha_test = blend = False
        if t[24] and alpha_i != 0xFFFF:
            comp0, ref0, op, comp1, ref1 = b[mo + t[24] + alpha_i * 8:mo + t[24] + alpha_i * 8 + 5]
            alpha_test = not (comp0 == 7 and (op == 0 or comp1 == 7)) if op in (0, 1) else True
        if t[25] and blend_i != 0xFFFF:
            blend = b[mo + t[25] + blend_i * 4] == 1
        color = [1.0, 1.0, 1.0, 1.0]
        mc_i = struct.unpack_from(">H", b, e + 0x08)[0]
        if t[5] and mc_i != 0xFFFF:
            color = [c / 255 for c in b[mo + t[5] + mc_i * 4:mo + t[5] + mc_i * 4 + 4]]
        materials.append({"name": names.get(i, f"mat{i}"), "cull": cull, "tex": tex, "alpha_test": alpha_test,
                          "blend": blend, "color": color})

    # TEX1: BTI headers.
    textures = []
    if "TEX1" in C:
        to, _ = C["TEX1"]
        ntex, = struct.unpack_from(">H", b, to + 8)
        hdr, name_ofs = struct.unpack_from(">II", b, to + 0x0C)
        tnames = {}
        if name_ofs:
            no = to + name_ofs
            for i in range(struct.unpack_from(">H", b, no)[0]):
                so_ = struct.unpack_from(">H", b, no + 4 + i * 4 + 2)[0]
                tnames[i] = b[no + so_:b.index(b"\0", no + so_)].decode("latin-1")
        for i in range(ntex):
            h = to + hdr + i * 0x20
            textures.append({"name": tnames.get(i, f"tex{i}"), **bti(b, h)})
    return shapes, materials, textures


def bti(b, h):
    fmt, alpha, w, hh, ws, wt, pal_on, pal_fmt, pal_n, pal_ofs = struct.unpack_from(">BBHHBBBBHI", b, h)
    data_ofs = struct.unpack_from(">I", b, h + 0x1C)[0]
    return {"fmt": fmt, "w": w, "h": hh, "wrap": (WRAP.get(ws, 10497), WRAP.get(wt, 10497)),
            "data": b[h + data_ofs:h + data_ofs + gx.texture_size(fmt, w, hh)] if fmt in (0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 14) else b"",
            "pal": gx.palette(b[h + pal_ofs:], pal_fmt, pal_n) if pal_n and fmt in (8, 9, 10) else None}


def convert(stage_dir, dst):
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    stage = gx.rarc_archive(open(os.path.join(stage_dir, "Stage.arc"), "rb").read())
    dzs = stage["dzs/stage.dzs"]
    mult = []
    for i in range(struct.unpack_from(">I", dzs, 0)[0]):
        tag, cnt, off = struct.unpack_from(">4sII", dzs, 4 + i * 12)
        if tag == b"MULT":
            mult = [struct.unpack_from(">ffhBB", dzs, off + j * 12) for j in range(cnt)]
    place = {room: (x, z, rot) for x, z, rot, room, _ in mult}
    tri_total, rooms, room_box = 0, 0, {}
    tex_cache = {}
    for fn in sorted(os.listdir(stage_dir), key=lambda f: (len(f), f)):
        if not fn.startswith("Room") or not fn.endswith(".arc"): continue
        room = int(fn[4:-4])
        x, z, rot = place.get(room, (0, 0, 0))
        arc = gx.rarc_archive(open(os.path.join(stage_dir, fn), "rb").read())
        a = rot * 2 * math.pi / 65536
        R = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
        prims = []
        for mname in ("bdl/model.bdl", "bdl/model1.bdl", "bdl/model3.bdl"):
            if mname not in arc: continue
            try:
                shapes, materials, textures = read_bdl(arc[mname])
            except Exception as e:
                print(f"  {fn} {mname}: {e}")
                continue
            gm = {}
            def material(mi):
                if mi in gm: return gm[mi]
                m = materials[mi] if mi < len(materials) else {"name": "?", "cull": 2, "tex": None, "alpha_test": False, "blend": False}
                mat = {"name": m["name"], "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
                if m["tex"] is not None and m["tex"] < len(textures):
                    t = textures[m["tex"]]
                    key = (fn, mname, m["tex"])
                    water = m["blend"] and t["fmt"] in (0, 1, 2, 3)  # greyscale wave/foam layers: intensity is coverage
                    key = key + (water,)
                    if water: mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.3, 0.6, 0.8, 0.5]
                    if key not in tex_cache:
                        try:
                            im = gx.decode_texture(t["data"], t["fmt"], t["w"], t["h"], t["pal"])
                            if water:
                                a = np.asarray(im).copy(); a[..., 3] = np.minimum(a[..., 3], a[..., 0]); a[..., :3] = 255
                                im = gx.Image.fromarray(a, "RGBA")
                            has_a = bool((np.asarray(im)[..., 3] < 250).any())
                            tex_cache[key] = (g.image(im, t["name"], has_a and (m["alpha_test"] or m["blend"]), t["wrap"]), has_a)
                        except Exception as e:
                            print(f"  texture {t['name']}: {e}")
                            tex_cache[key] = None
                    if tex_cache[key]:
                        mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": tex_cache[key][0]}
                        if tex_cache[key][1]:
                            if m["blend"]: mat["alphaMode"] = "BLEND"
                            elif m["alpha_test"]: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
                else:
                    mat["pbrMetallicRoughness"]["baseColorFactor"] = m.get("color", [1, 1, 1, 1])
                    if m["blend"] or m.get("color", [1])[-1] < 1: mat["alphaMode"] = "BLEND"
                if m["cull"] != 2: mat["doubleSided"] = True
                g.j["materials"].append(mat)
                gm[mi] = len(g.j["materials"]) - 1
                return gm[mi]
            for mi, pos, nrm, uv, cl, tris in shapes:
                p = (pos @ R.T + [x, 0, z]) * UNIT
                n = nrm @ R.T if nrm is not None else smooth_normals(p, tris)
                if cl is not None and g.j["materials"][material(mi)].get("alphaMode") != "BLEND": cl = cl.copy(); cl[:, 3] = 1
                prims.append(g.primitive(p, n, uv, tris, material(mi), cl))
                if mname == "bdl/model.bdl":
                    lo, hi = room_box.get(room, (p.min(0), p.max(0)))
                    room_box[room] = (np.minimum(lo, p.min(0)), np.maximum(hi, p.max(0)))
                tri_total += len(tris)
        if prims:
            g.add_node({"name": f"Room{room}", "mesh": g.add_mesh(f"Room{room}", prims)})
            rooms += 1
    # The sea: one plane over the room grid, at height 0.
    xs = [m[0] for m in mult] or [0]; zs = [m[1] for m in mult] or [0]
    x0, x1, z0, z1 = (min(xs) - 50000) * UNIT, (max(xs) + 50000) * UNIT, (min(zs) - 50000) * UNIT, (max(zs) + 50000) * UNIT
    g.j["materials"].append({"name": "sea", "pbrMetallicRoughness": {"baseColorFactor": [0.05, 0.25, 0.5, 1], "metallicFactor": 0, "roughnessFactor": 1}})
    sea = g.primitive(np.array([[x0, -0.3, z0], [x1, -0.3, z0], [x1, -0.3, z1], [x0, -0.3, z1]]), np.tile([0, 1, 0], (4, 1)),
                      np.array([[0, 0], [1, 0], [1, 1], [0, 1]]), np.array([[0, 2, 1], [0, 3, 2]]), len(g.j["materials"]) - 1)
    g.add_node({"name": "sea", "mesh": g.add_mesh("sea", [sea])})
    g.write(dst)
    print(f"{dst}: {rooms} rooms, {tri_total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if 44 not in room_box: return None  # Outset Island: the middle of its land, from above
    lo, hi = room_box[44]
    return [round(float(lo[0] + hi[0]) / 2, 2), round(float(hi[1]), 2), round(float(lo[2] + hi[2]) / 2, 2)]


def library():
    from source_to_glb import ROOT, index_add
    d = os.path.join(ROOT, "Maps", "Wind Waker", "The Great Sea", "ZeldaWindWaker", "Stage", "sea")
    spot = convert(d, os.path.join(ROOT, "site", "placer-models", "the-great-sea.glb"))
    index_add("the-great-sea.glb", "The Great Sea", "Wind Waker", os.path.relpath(d, ROOT).replace("\\", "/") + ", spot = Outset Island", spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2])
