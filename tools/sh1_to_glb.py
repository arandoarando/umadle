"""Extract Silent Hill (PS1) stages from unpacked BG/*.IPD + *_GLB.PLM + *.TIM into site/placer-models/sh1-*.glb."""
import os
import sys
import struct
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import source_to_glb as s1
import qa_glb

BG_DIR = os.path.join(os.environ["TEMP"], "sh1_assets", "BG")
OUT_DIR = os.path.join(ROOT, "site", "placer-models")
UNIT = 1.0 / 256.0  # SH1 Q7.8: 256 units = 1.0 metre
CHUNK_M = 40.0      # Each IPD chunk is 40x40 metres


def parse_tim(path):
    """Parse a PS1 .TIM file. Returns (bpp, pixels_2d, clut_rows_rgba, clut_y0, px_w, ih)."""
    raw = open(path, "rb").read()
    magic, flags = struct.unpack_from("<II", raw, 0)
    if magic != 0x10:
        return None
    bpp = flags & 3
    has_clut = (flags >> 3) & 1
    pos = 8
    clut_rows = None
    clut_y0 = 0
    if has_clut:
        csz, cx, cy, cw, ch = struct.unpack_from("<IHHHH", raw, pos)
        clut_y0 = cy
        cwords = np.frombuffer(raw[pos + 12:pos + csz], "<u2").reshape(ch, cw)
        r = ((cwords & 31) * 255 // 31).astype(np.uint8)
        g = (((cwords >> 5) & 31) * 255 // 31).astype(np.uint8)
        b = (((cwords >> 10) & 31) * 255 // 31).astype(np.uint8)
        a = np.where(cwords == 0, 0, 255).astype(np.uint8)
        clut_rows = np.stack([r, g, b, a], axis=-1)
        pos += csz
    isz, ix, iy, iw, ih = struct.unpack_from("<IHHHH", raw, pos)
    idata = raw[pos + 12:pos + isz]
    if bpp == 0:  # 4bpp
        px_w = iw * 4
        b_arr = np.frombuffer(idata[:ih * iw * 2], np.uint8)
        idx = np.empty(ih * px_w, np.uint8)
        idx[0::2] = b_arr & 0x0F
        idx[1::2] = b_arr >> 4
        pixels = idx.reshape(ih, px_w)
    elif bpp == 1:  # 8bpp
        px_w = iw * 2
        pixels = np.frombuffer(idata[:ih * px_w], np.uint8).reshape(ih, px_w)
    elif bpp == 2:  # 16bpp
        px_w = iw
        cwords = np.frombuffer(idata[:ih * iw * 2], "<u2").reshape(ih, iw)
        r = ((cwords & 31) * 255 // 31).astype(np.uint8)
        g = (((cwords >> 5) & 31) * 255 // 31).astype(np.uint8)
        b = (((cwords >> 10) & 31) * 255 // 31).astype(np.uint8)
        a = np.where(cwords == 0, 0, 255).astype(np.uint8)
        pixels = np.stack([r, g, b, a], axis=-1)
    else:
        return None
    return (bpp, pixels, clut_rows, clut_y0, px_w, ih)


def parse_lm(raw, lm_off):
    """Parse an LM_HEADER block (either standalone .PLM at lm_off=0 or embedded in .IPD).
    Returns (mat_names, models_by_name) where each model is list of (mat_idx, clut_y, is_trans, P, UV, T).
    """
    if lm_off + 20 > len(raw):
        return [], {}
    lid, lver, lload, nmat, omat, nlm, _, _, _, olm, oord = struct.unpack_from("<BBBBIBBBBII", raw, lm_off)
    if lid != 0x30 or lver != 6:
        return [], {}
    mat_names = []
    for i in range(nmat):
        mo = lm_off + omat + i * 24
        if mo + 24 > len(raw):
            break
        mname = raw[mo:mo + 8].split(b"\0")[0].decode("latin1").strip()
        mat_names.append(mname)

    models = {}
    for mi in range(nlm):
        mo = lm_off + olm + mi * 16
        if mo + 16 > len(raw):
            break
        mname = raw[mo:mo + 8].split(b"\0")[0].decode("latin1").strip()
        nmesh = raw[mo + 8]
        omh = struct.unpack_from("<I", raw, mo + 12)[0]
        by_key = {}  # (mat_name, clut_y, is_trans) -> list of (p0,p1,p2, uv0,uv1,uv2)
        for j in range(nmesh):
            mho = lm_off + omh + j * 24
            if mho + 24 > len(raw):
                break
            np_, nv_, nn_, ns_, op_, oxz_, oy_, on_, os_ = struct.unpack_from("<BBBBIIIII", raw, mho)
            if np_ == 0 or nv_ == 0:
                continue
            verts = []
            for vi in range(nv_):
                # LM_MESH_HEADER stores (vx, vy_ps1) in the 4-byte array and vz in the 2-byte array!
                x, y_ps1 = struct.unpack_from("<hh", raw, lm_off + oxz_ + vi * 4)
                z = struct.unpack_from("<h", raw, lm_off + oy_ + vi * 2)[0]
                verts.append((x * UNIT, -y_ps1 * UNIT, z * UNIT))  # PS1 -Y is up
            for pi in range(np_):
                po = lm_off + op_ + pi * 20
                if po + 20 > len(raw):
                    break
                u1, v1, clut, u2, v2, f6, mb, u3, v3, u4, v4, i0, i1, i2, i3, n0, n1, n2, n3 = struct.unpack_from(
                    "<BBHBBBBBBBBBBBBBBBB", raw, po
                )
                mat_idx = mb & 0x7F
                is_trans = bool(mb >> 7)
                clut_y = (clut >> 6) & 511
                m_str = mat_names[mat_idx] if mat_idx < len(mat_names) else None
                if m_str is None or max(i0, i1, i2) >= nv_:
                    continue
                is_tri = (i3 == i2 or i3 == i0 or i3 >= nv_)
                uv_pts = [(u1, v1), (u2, v2), (u3, v3), (u4, v4)]
                key = (m_str, clut_y, is_trans)
                lst = by_key.setdefault(key, [])
                lst.append((verts[i0], verts[i1], verts[i2], uv_pts[0], uv_pts[1], uv_pts[2]))
                if not is_tri:
                    lst.append((verts[i1], verts[i3], verts[i2], uv_pts[1], uv_pts[3], uv_pts[2]))
        if by_key:
            models[mname] = by_key
    return mat_names, models


def convert_area(prefixes, glb_plms, display_name, chunk_filter=None):
    tim_cache = {}
    img_cache = {}
    mat_cache = {}

    # Load global PLM models
    glb_models = {}
    for plm_name in glb_plms:
        p = os.path.join(BG_DIR, plm_name)
        if os.path.exists(p):
            _, mods = parse_lm(open(p, "rb").read(), 0)
            glb_models.update(mods)

    # Collect matching IPD files
    ipd_files = sorted(
        f for f in os.listdir(BG_DIR)
        if f.endswith(".IPD") and any(f.startswith(pref) for pref in prefixes)
    )

    g = s1.GLB(f"sh1_{s1.slug(display_name)}")
    g.j["asset"]["generator"] = "uma3d sh1_to_glb"

    def get_material(m_str, clut_y, is_trans):
        if m_str is None:
            mkey = (None, 0, False)
            if mkey not in mat_cache:
                g.j["materials"].append({
                    "name": "sh1_untextured",
                    "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
                    "doubleSided": True,
                })
                mat_cache[mkey] = (len(g.j["materials"]) - 1, 256, 256)
            return mat_cache[mkey]

        if m_str not in tim_cache:
            tp = os.path.join(BG_DIR, m_str + ".TIM")
            tim_cache[m_str] = parse_tim(tp) if os.path.exists(tp) else None
        tdata = tim_cache[m_str]
        if tdata is None:
            return get_material(None, 0, False)
        bpp, pixels, clut_rows, clut_y0, px_w, ih = tdata
        row_idx = (clut_y - clut_y0) % len(clut_rows) if clut_rows is not None else 0
        mkey = (m_str, row_idx, is_trans)
        if mkey not in mat_cache:
            ikey = (m_str, row_idx)
            if ikey not in img_cache:
                if bpp in (0, 1) and clut_rows is not None:
                    pal = clut_rows[row_idx]
                    rgba = pal[np.minimum(pixels, len(pal) - 1)]
                else:
                    rgba = pixels
                has_a = bool((rgba[..., 3] < 245).any())
                im = Image.fromarray(rgba, "RGBA")
                img_cache[ikey] = (g.image(im, f"{m_str}_c{row_idx}", has_a), has_a)
            ti, has_a = img_cache[ikey]
            mat = {
                "name": f"{m_str}_c{row_idx}",
                "pbrMetallicRoughness": {"baseColorTexture": {"index": ti}, "metallicFactor": 0, "roughnessFactor": 1},
                "doubleSided": True,
            }
            if has_a:
                mat["alphaMode"] = "MASK"
                mat["alphaCutoff"] = 0.5
            g.j["materials"].append(mat)
            mat_cache[mkey] = (len(g.j["materials"]) - 1, px_w, ih)
        return mat_cache[mkey]

    # Build glTF mesh for a model dict on demand (cached for global PLM models!)
    glb_mesh_idx = {}

    def build_model_mesh(mname, by_key):
        prims = []
        for (m_str, clut_y, is_trans), tris in by_key.items():
            if not tris:
                continue
            mi, tw, th = get_material(m_str, clut_y, is_trans)
            P = np.array([p for t in tris for p in t[:3]], np.float32)
            UV = np.array([(u / max(tw, 1), v / max(th, 1)) for t in tris for (u, v) in t[3:]], np.float32)
            T = np.arange(len(P), dtype=np.int32).reshape(-1, 3)
            N = s1.smooth_normals(P, T)
            prims.append(g.primitive(P, N, UV, T, mi))
        if not prims:
            return None
        return g.add_mesh(mname, prims)

    # First pass: collect all placed instances to compute median center
    placed = []  # (mesh_idx, M4x4_col_major, wx, wy, wz)
    chunks_used = 0
    for fn in ipd_files:
        raw = open(os.path.join(BG_DIR, fn), "rb").read()
        if len(raw) < 84 or raw[0] != 0x14:
            continue
        id_, loaded, cx, cz, lm_off, n_mod, n_sg, n_ord = struct.unpack_from("<BBbbIBBB", raw, 0)
        if chunk_filter and not chunk_filter(cx, cz):
            continue
        off_minfo, off_sg = struct.unpack_from("<II", raw, 20)
        _, local_models = parse_lm(raw, lm_off)
        n_mi = max(0, (off_sg - off_minfo) // 16)
        minfo = []
        for i in range(n_mi):
            mo = off_minfo + i * 16
            is_glb = raw[mo]
            name = raw[mo + 4:mo + 12].split(b"\0")[0].decode("latin1").strip()
            minfo.append((is_glb, name))

        local_mesh_idx = {}
        chunks_used += 1
        base_x = cx * CHUNK_M
        base_z = cz * CHUNK_M

        for s in range(n_sg):
            sgo = off_sg + s * 24
            if sgo + 24 > len(raw):
                break
            sg_cnt, _, _, _, _, _, _, _, inst_off = struct.unpack_from("<BBBbhhhhI", raw, sgo)
            for k in range(sg_cnt):
                io = inst_off + k * 36
                if io + 36 > len(raw):
                    break
                midx = struct.unpack_from("<I", raw, io)[0]
                if midx >= len(minfo):
                    continue
                is_glb, mname = minfo[midx]
                if is_glb:
                    if mname not in glb_mesh_idx:
                        md = glb_models.get(mname)
                        glb_mesh_idx[mname] = build_model_mesh(mname, md) if md else None
                    mesh_i = glb_mesh_idx[mname]
                else:
                    if mname not in local_mesh_idx:
                        md = local_models.get(mname)
                        local_mesh_idx[mname] = build_model_mesh(f"{fn[:-4]}_{mname}", md) if md else None
                    mesh_i = local_mesh_idx[mname]
                if mesh_i is None:
                    continue

                m9 = struct.unpack_from("<9h", raw, io + 4)
                t3 = struct.unpack_from("<3i", raw, io + 24)
                # PS1 MATRIX: row-major 3x3 (Q12 fixed point), Y-down -> flip Y row & col for Y-up!
                R = np.array(m9, np.float64).reshape(3, 3) / 4096.0
                # S = diag(1, -1, 1); R_yup = S @ R @ S
                S = np.diag([1.0, -1.0, 1.0])
                R_yup = S @ R @ S
                wx = base_x + t3[0] * UNIT
                wy = -t3[1] * UNIT
                wz = base_z + t3[2] * UNIT
                placed.append((mesh_i, R_yup, wx, wy, wz))

    if not placed:
        print(f"  ERROR: {display_name} produced 0 instances!")
        return False

    cx_med = float(np.median([p[2] for p in placed]))
    cz_med = float(np.median([p[4] for p in placed]))
    for idx, (mesh_i, R_yup, wx, wy, wz) in enumerate(placed):
        M = np.eye(4, dtype=np.float64)
        M[:3, :3] = R_yup
        M[0, 3] = wx - cx_med
        M[1, 3] = wy
        M[2, 3] = wz - cz_med
        # glTF matrix is column-major
        g.add_node({"name": f"inst_{idx}", "mesh": mesh_i, "matrix": [round(float(x), 6) for x in M.T.ravel()]})

    fname = f"sh1-{s1.slug(display_name)}.glb"
    dst = os.path.join(OUT_DIR, fname)
    g.write(dst)
    print(f"  {display_name}: {chunks_used} chunks, {len(placed)} instances")
    ok = qa_glb.check_glb(dst)
    s1.index_add(fname, display_name, "Silent Hill", f"Silent Hill (USA).bin ({','.join(prefixes)})", [0.0, 1.5, 0.0])
    print(f"  indexed {fname} ok={ok}")
    return ok


AREAS = [
    (["THR"], ["THR_GLB.PLM"], "Old Silent Hill (Town Center)", lambda cx, cz: -4 <= cx <= 1 and -3 <= cz <= 3),
    (["SC0"], [], "Midwich Elementary School", None),
    (["SU0"], [], "Midwich Elementary (Otherworld)", None),
    (["HP0"], [], "Alchemilla Hospital", None),
    (["HU0"], [], "Alchemilla Hospital (Otherworld)", None),
    (["APU"], ["APU_GLB.PLM"], "Lakeside Amusement Park", None),
]

if __name__ == "__main__":
    all_ok = True
    for prefs, plms, name, filt in AREAS:
        print(f"== Silent Hill (PS1) / {name}")
        ok = convert_area(prefs, plms, name, filt)
        all_ok = all_ok and ok
    sys.exit(0 if all_ok else 1)
