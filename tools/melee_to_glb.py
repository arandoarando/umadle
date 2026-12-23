"""Turn a Super Smash Bros. Melee stage (.dat HSD archive from noclip.website) into one .glb.

    python tools/melee_to_glb.py <GrNBa.dat> <out.glb>
"""
import bisect, math, os, struct, sys
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import gx
from source_to_glb import GLB, smooth_normals

UNIT = 0.05  # Melee stage units -> metres (Battlefield main platform ~140 units -> ~7 m wide)

GX_ATTR_NAMES = {
    0: "pnmtx",
    1: "t0mtx", 2: "t1mtx", 3: "t2mtx", 4: "t3mtx",
    5: "t4mtx", 6: "t5mtx", 7: "t6mtx", 8: "t7mtx",
    9: "pos", 10: "nrm", 11: "clr0", 12: "clr1",
    13: "tex0", 14: "tex1", 15: "tex2", 16: "tex3",
    17: "tex4", 18: "tex5", 19: "tex6", 20: "tex7",
    25: "nrm",  # _NBT
}


def euler_xyz(rx, ry, rz):
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]], np.float64)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], np.float64)
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]], np.float64)
    return Rz @ Ry @ Rx


def mat4_trs(t, r, s):
    M = np.eye(4, dtype=np.float64)
    M[:3, :3] = euler_xyz(*r) @ np.diag(s)
    M[:3, 3] = t
    return M


def parse_archive(raw):
    file_size, data_size, nb_reloc, nb_public, nb_extern, version = struct.unpack_from(">6I", raw, 0)
    data = raw[0x20:0x20 + data_size]
    o = 0x20 + data_size
    valid = set()
    for _ in range(nb_reloc):
        rel_off = struct.unpack_from(">I", raw, o)[0]
        o += 4
        if rel_off + 4 <= len(data):
            valid.add(struct.unpack_from(">I", data, rel_off)[0])
    str_offs = o + (nb_public + nb_extern) * 8
    publics = {}
    for _ in range(nb_public):
        off, name_off = struct.unpack_from(">II", raw, o)
        o += 8
        valid.add(off)
        end = raw.index(b"\0", str_offs + name_off)
        name = raw[str_offs + name_off:end].decode("latin-1")
        publics[name] = off
    sorted_valid = sorted(valid)
    return data, sorted_valid, publics


def struct_size(data, sorted_valid, off):
    idx = bisect.bisect_left(sorted_valid, off)
    if idx + 1 < len(sorted_valid):
        return sorted_valid[idx + 1] - off
    return len(data) - off


def decode_comp_array(data, off, stride, indices, comp_cnt, comp_type, comp_shift, is_pos=False, is_uv=False, is_clr=False):
    if len(indices) == 0:
        return np.zeros((0, 4 if is_clr else (2 if is_uv else 3)), np.float32)
    if is_clr:
        # comp_type: 0=RGB565, 1=RGB8, 2=RGBX8, 3=RGBA4, 4=RGBA6, 5=RGBA8
        out = np.ones((len(indices), 4), np.float32)
        for i, idx in enumerate(indices):
            p = off + int(idx) * stride
            if p + 4 > len(data):
                continue
            if comp_type == 5 or comp_type == 2:
                r, g, b, a = data[p:p + 4]
                out[i] = [r / 255, g / 255, b / 255, (a / 255) if comp_type == 5 else 1.0]
            elif comp_type == 1:
                r, g, b = data[p:p + 3]
                out[i] = [r / 255, g / 255, b / 255, 1.0]
            elif comp_type == 3:
                v = struct.unpack_from(">H", data, p)[0]
                out[i] = [((v >> 12) & 15) / 15, ((v >> 8) & 15) / 15, ((v >> 4) & 15) / 15, (v & 15) / 15]
        return out
    n_comp = (2 if comp_cnt == 0 else 3) if is_pos else ((1 if comp_cnt == 0 else 2) if is_uv else 3)
    dt_map = {0: ">u1", 1: ">i1", 2: ">u2", 3: ">i2", 4: ">f4"}
    dt = np.dtype(dt_map.get(comp_type, ">f4"))
    scale = 1.0 if comp_type == 4 else (1.0 / (1 << comp_shift))
    elem_sz = dt.itemsize * n_comp
    eff_stride = stride if stride >= elem_sz else elem_sz
    max_idx = int(indices.max())
    need = off + (max_idx + 1) * eff_stride
    if need > len(data):
        indices = np.minimum(indices, max(0, (len(data) - off) // eff_stride - 1))
    # Build strided view of the whole source array
    count = (len(data) - off) // eff_stride
    raw = np.frombuffer(data, np.uint8, count=count * eff_stride, offset=off).reshape(count, eff_stride)
    vals = np.ascontiguousarray(raw[indices, :elem_sz]).view(dt).reshape(-1, n_comp).astype(np.float64) * scale
    if is_pos and n_comp == 2:
        vals = np.concatenate([vals, np.zeros((len(vals), 1))], 1)
    elif is_uv and n_comp == 1:
        vals = np.concatenate([vals, np.zeros((len(vals), 1))], 1)
    return vals


def read_direct_clr(dl, raw_offset, comp_type):
    return 4 if comp_type in (2, 5) else (3 if comp_type == 1 else 2)


def convert(dat_path, dst):
    raw = open(dat_path, "rb").read()
    data, sorted_valid, publics = parse_archive(raw)
    valid_set = set(sorted_valid)

    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    mat_cache = {}
    tex_cache = {}
    wrap_map = {0: 33071, 1: 10497, 2: 33648}

    def get_material(mobj_off):
        if mobj_off in mat_cache:
            return mat_cache[mobj_off]
        mat = {"name": f"mat_{mobj_off:x}", "doubleSided": True,
               "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        if mobj_off and mobj_off + 0x18 <= len(data):
            render_mode, tex_off, mat_off = struct.unpack_from(">3I", data, mobj_off + 4)
            if mat_off and mat_off + 0x10 <= len(data):
                diff_rgba = struct.unpack_from(">I", data, mat_off + 4)[0]
                alpha = struct.unpack_from(">f", data, mat_off + 12)[0]
                r = ((diff_rgba >> 24) & 255) / 255
                gg = ((diff_rgba >> 16) & 255) / 255
                b = ((diff_rgba >> 8) & 255) / 255
                a = max(0.0, min(1.0, alpha))
                mat["pbrMetallicRoughness"]["baseColorFactor"] = [r, gg, b, a]
                if (render_mode & (1 << 30)) or a < 0.99:
                    mat["alphaMode"] = "BLEND"
            if tex_off and tex_off + 0x58 <= len(data):
                wrap_s, wrap_t = struct.unpack_from(">II", data, tex_off + 0x34)
                img_off, tlut_off = struct.unpack_from(">II", data, tex_off + 0x4C)
                if img_off and img_off + 0x10 <= len(data):
                    key = (img_off, tlut_off, wrap_s, wrap_t)
                    if key not in tex_cache:
                        img_data_off, w, h, fmt = struct.unpack_from(">IHHI", data, img_off)
                        pal = None
                        if tlut_off and tlut_off + 0x0E <= len(data):
                            pal_off, pal_fmt, _, pal_n = struct.unpack_from(">IIIH", data, tlut_off)
                            if pal_off and pal_off < len(data) and pal_n > 0:
                                pal = gx.palette(data[pal_off:], pal_fmt, pal_n)
                        try:
                            im = gx.decode_texture(data[img_data_off:], fmt, w, h, pal)
                            has_a = bool((np.asarray(im)[..., 3] < 250).any())
                            tex_cache[key] = (g.image(im, f"tex_{img_off:x}", has_a,
                                                      (wrap_map.get(wrap_s, 10497), wrap_map.get(wrap_t, 10497))), has_a)
                        except Exception as e:
                            tex_cache[key] = (None, False)
                    tidx, has_a = tex_cache[key]
                    if tidx is not None:
                        mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": tidx}
                        if has_a and "alphaMode" not in mat:
                            mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        g.j["materials"].append(mat)
        mat_cache[mobj_off] = len(g.j["materials"]) - 1
        return mat_cache[mobj_off]

    total = 0
    allp = []

    def process_pobj(pobj_off, mobj_off, world_M):
        nonlocal total
        visited = set()
        while pobj_off and pobj_off not in visited and pobj_off + 0x18 <= len(data):
            visited.add(pobj_off)
            next_pobj, vtx_desc_off, flags, n_disp, disp_off, contents_off = struct.unpack_from(">IIHHII", data, pobj_off + 4)
            if vtx_desc_off and disp_off and n_disp:
                types = {}
                descs = {}
                direct_sizes = {}
                o = vtx_desc_off
                while o + 0x18 <= len(data):
                    attr, atype, ccnt, ctype, cshift, _, stride, arr_off = struct.unpack_from(">IIIIBBHI", data, o)
                    o += 0x18
                    if attr == 0xFF:
                        break
                    aname = GX_ATTR_NAMES.get(attr)
                    if not aname:
                        continue
                    types[aname] = atype
                    descs[aname] = (ccnt, ctype, cshift, stride, arr_off)
                    if atype == 1:  # direct
                        if aname.endswith("mtx"):
                            direct_sizes[aname] = 1
                        elif aname.startswith("clr"):
                            direct_sizes[aname] = read_direct_clr(None, 0, ctype)
                        else:
                            n_c = (2 if ccnt == 0 else 3) if aname == "pos" else ((1 if ccnt == 0 else 2) if aname.startswith("tex") else 3)
                            sz = {0: 1, 1: 1, 2: 2, 3: 2, 4: 4}.get(ctype, 4)
                            direct_sizes[aname] = n_c * sz
                dl = data[disp_off:disp_off + n_disp * 32]
                if "pos" in types and types["pos"] in (2, 3):
                    try:
                        cols, tris = gx.read_dl(dl, types, direct_sizes)
                        if len(tris):
                            ccnt, ctype, cshift, stride, arr_off = descs["pos"]
                            P = decode_comp_array(data, arr_off, stride, cols["pos"], ccnt, ctype, cshift, is_pos=True)
                            # Transform by world_M and scale
                            if not np.isfinite(P).all() or np.abs(P).max() > 1e6:
                                pobj_off = next_pobj
                                continue
                            Ph = np.concatenate([P, np.ones((len(P), 1))], 1)
                            Pw = (Ph @ world_M.T)[:, :3] * UNIT
                            if not np.isfinite(Pw).all() or np.abs(Pw).max() > 1e5:
                                pobj_off = next_pobj
                                continue
                            if "tex0" in types and types["tex0"] in (2, 3):
                                ucnt, utype, ushift, ustride, uarr = descs["tex0"]
                                UV = decode_comp_array(data, uarr, ustride, cols["tex0"], ucnt, utype, ushift, is_uv=True).astype(np.float32)
                            else:
                                UV = np.zeros((len(Pw), 2), np.float32)
                            Cc = None
                            if "clr0" in types and types["clr0"] in (2, 3):
                                lcnt, ltype, lshift, lstride, larr = descs["clr0"]
                                Cc = decode_comp_array(data, larr, lstride, cols["clr0"], lcnt, ltype, lshift, is_clr=True)
                            # Flip GX CW -> glTF CCW
                            tris_ccw = tris[:, [0, 2, 1]]
                            mi = get_material(mobj_off)
                            nm = f"pobj_{pobj_off:x}"
                            g.add_node({"name": nm, "mesh": g.add_mesh(nm, [g.primitive(Pw, smooth_normals(Pw, tris_ccw), UV, tris_ccw, mi, Cc)])})
                            total += len(tris_ccw)
                            allp.append(Pw)
                    except Exception as e:
                        pass
            pobj_off = next_pobj

    def walk_jobj(jobj_off, parent_M, visited_j):
        while jobj_off and jobj_off not in visited_j and jobj_off + 0x3C <= len(data):
            visited_j.add(jobj_off)
            flags, child_off, next_off, content_off = struct.unpack_from(">4I", data, jobj_off + 4)
            rx, ry, rz, sx, sy, sz, tx, ty, tz = struct.unpack_from(">9f", data, jobj_off + 0x14)
            local_M = mat4_trs((tx, ty, tz), (rx, ry, rz), (sx, sy, sz))
            world_M = parent_M @ local_M
            hidden = bool(flags & (1 << 4))
            if not hidden and content_off and not (flags & ((1 << 14) | (1 << 5))):
                dobj_off = content_off
                visited_d = set()
                while dobj_off and dobj_off not in visited_d and dobj_off + 0x10 <= len(data):
                    visited_d.add(dobj_off)
                    d_next, mobj_off, pobj_off = struct.unpack_from(">3I", data, dobj_off + 4)
                    if pobj_off:
                        process_pobj(pobj_off, mobj_off, world_M)
                    dobj_off = d_next
            if child_off:
                walk_jobj(child_off, world_M, visited_j)
            jobj_off = next_off

    if "map_head" in publics:
        mh = publics["map_head"]
        arr_off, arr_len = struct.unpack_from(">II", data, mh + 8)
        visited_j = set()
        for i in range(arr_len):
            go_off = arr_off + i * 0x34
            if go_off + 4 > len(data):
                break
            jobj_off = struct.unpack_from(">I", data, go_off)[0]
            if jobj_off:
                walk_jobj(jobj_off, np.eye(4), visited_j)
    else:
        for name, off in publics.items():
            if name.endswith("_joint") or "map" in name.lower():
                walk_jobj(off, np.eye(4), set())

    g.write(dst)
    print(f"{dst}: {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if not allp:
        return [0.0, 0.0, 0.0]
    P = np.concatenate(allp)
    # Stage center is near (0, y, 0) in Melee!
    near0 = P[np.hypot(P[:, 0], P[:, 2]) < 5.0]
    if len(near0):
        return [0.0, round(float(np.median(near0[:, 1])), 2), 0.0]
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


if __name__ == "__main__":
    convert(sys.argv[1], sys.argv[2])
