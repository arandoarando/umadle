"""Extract Metal Gear Solid 3: Snake Eater (PS2) stages unpacked by Shagohod into site/placer-models/mgs3-*.glb.
Parses MGS3 MDB (.mdl) stage meshes + PS2 GS .tri texture atlases using tools/ps2_gs.py.
"""
import os
import sys
import struct
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import source_to_glb as s1
import ps2_gs
import qa_glb

STAGE_ROOT = os.path.join(os.environ["TEMP"], "mgs3_ext", "out", "stage")
OUT_DIR = os.path.join(ROOT, "site", "placer-models")
UNIT = 1.0 / 1000.0  # MGS3 world units are millimetres (same as MGS2)


def load_stage_tris(stage_dir):
    """Decode all textures from all .tri files in stage_dir. Returns dict: strcode -> PIL.Image (RGBA)."""
    tex_map = {}
    for fn in sorted(os.listdir(stage_dir)):
        if not fn.lower().endswith(".tri"):
            continue
        raw = open(os.path.join(stage_dir, fn), "rb").read()
        if len(raw) < 0x20:
            continue
        pad, width, height, clut_h, num_tex, pad1, img_off, clut_off = struct.unpack_from("<IiiIiIii", raw, 0)
        if num_tex <= 0 or img_off <= 0 or clut_off <= 0 or img_off >= len(raw) or clut_off >= len(raw):
            continue

        gs_img = ps2_gs.GS()
        gs_clut = ps2_gs.GS()
        gs_img.upload32(0, 1, 0, 0, 64, height, raw[img_off:])
        gs_clut.upload32(0, 1, 0, 0, 64, clut_h, raw[clut_off:])

        for i in range(num_tex):
            off = 0x20 + i * 0xA0
            if off + 0xA0 > len(raw):
                break
            u_off, v_off, u_scale, v_scale, strcode = struct.unpack_from("<ffffI", raw, off)
            if strcode == 0 or strcode in tex_map:
                continue
            reg2 = struct.unpack_from("<Q", raw, off + 0x50)[0]
            tbp0 = reg2 & 0x3FFF
            tbw = (reg2 >> 14) & 0x3F
            psm = (reg2 >> 20) & 0x3F
            tw = (reg2 >> 26) & 0xF
            th = (reg2 >> 30) & 0xF
            cbp = (reg2 >> 37) & 0x3FFF
            cpsm = (reg2 >> 51) & 0xF
            csm = (reg2 >> 55) & 1
            csa = (reg2 >> 56) & 0x1F

            if psm not in (0x13, 0x14) or tw > 10 or th > 10:
                continue
            img_w = 1 << tw
            img_h = 1 << th
            tx = max(0, min(img_w - 1, int(u_off * img_w)))
            ty = max(0, min(img_h - 1, int(v_off * img_h)))
            w = max(1, min(img_w - tx, int(u_scale * img_w) + 1))
            h = max(1, min(img_h - ty, int(v_scale * img_h) + 1))

            ys, xs = np.mgrid[ty:ty + h, tx:tx + w]
            if psm == 0x13:
                idx = gs_img.mem[ps2_gs.addr8(tbp0, max(tbw, 1), xs, ys)]
                pal = gs_clut.clut32(cbp, 256, 0)
            else:
                nib = ps2_gs.addr4(tbp0, max(tbw, 1), xs, ys)
                idx = (gs_img.mem[nib >> 1] >> ((nib & 1) * 4)) & 15
                # Match Jayveer tri.cpp: readTexPSMCT32(cbp, 1, csa * 8, 0, 8, 2)
                ci = np.arange(16)
                cx = csa * 8 + (ci & 7)
                cy = ci >> 3
                w32 = gs_clut.mem.view("<u4")[ps2_gs.addr32(cbp, 1, cx, cy)]
                pal = np.stack([w32 & 255, (w32 >> 8) & 255, (w32 >> 16) & 255, w32 >> 24], -1).astype(np.uint8)

            rgba = pal[idx].copy()
            # PS2 GS alpha: 0x80 = 1.0 (255)
            rgba[..., 3] = np.minimum(255, (rgba[..., 3].astype(np.uint16) * 255) // 128).astype(np.uint8)
            tex_map[strcode] = Image.fromarray(rgba, "RGBA")
    return tex_map


def parse_mdb(path):
    """Parse an MGS3 MDB (.mdl) static stage geometry file.
    Returns list of (tex_strcode, P(N,3), N(N,3), UV(N,2), T(M,3)).
    """
    raw = open(path, "rb").read()
    if len(raw) < 64 or raw[:4] != b"MDB ":
        return []
    magic, num_bones, num_groups, num_mesh, file_sc, bone_off, group_off, mesh_off = struct.unpack_from("<8I", raw, 0)
    # mdlBHeadertoC: meshOffset = groupOffset
    mesh_off = group_off
    out = []
    for mi in range(num_mesh):
        mo = mesh_off + mi * 64
        if mo + 64 > len(raw):
            break
        m_sc, m_flag, num_vd, vd_off, num_skin, pad = struct.unpack_from("<6I", raw, mo)
        # skinningTable[8] at +24, max(4f) at +32, min(4f) at +48
        ox, oy, oz, _ = struct.unpack_from("<4f", raw, mo + 48)
        for vi in range(num_vd):
            vo = vd_off + vi * 32
            if vo + 32 > len(raw):
                break
            vflag, num_v, stride, t_sc1, t_sc2, t_sc3, v_off, col_off = struct.unpack_from("<8I", raw, vo)
            if num_v < 3 or stride == 0 or v_off == 0 or v_off + num_v * stride * 8 > len(raw):
                continue
            step = stride * 8
            pos = np.empty((num_v, 3), np.float32)
            nrm = np.empty((num_v, 3), np.float32)
            uv = np.zeros((num_v, 2), np.float32)
            faces = []
            flip = False
            has_uv = bool(vflag & 0x40) and step >= 20
            for j in range(num_v):
                jo = v_off + j * step
                vx, vy, vz, fflag, nx, ny, nz = struct.unpack_from("<hhhHhhh", raw, jo)
                pos[j] = ((vx + ox) * UNIT, (vy + oy) * UNIT, (vz + oz) * UNIT)
                nrm[j] = (nx / 4096.0, ny / 4096.0, nz / 4096.0)
                if has_uv:
                    u, v = struct.unpack_from("<hh", raw, jo + 16)
                    uv[j] = (u / 4096.0, v / 4096.0)
                if fflag & 0x8000:
                    flip = False
                elif j >= 2:
                    if not flip:
                        faces.append((j - 2, j - 1, j))
                    else:
                        faces.append((j - 2, j, j - 1))
                    flip = not flip
            if not faces:
                continue
            # Normalize normals safely
            nl = np.linalg.norm(nrm, axis=1, keepdims=True)
            nrm = np.where(nl > 1e-4, nrm / np.maximum(nl, 1e-4), np.array([[0, 1, 0]], np.float32))
            T = np.array(faces, np.int32)
            out.append((t_sc1, pos, nrm.astype(np.float32), uv, T))
    return out


def convert_stage(stage_id, display_name, mdb_whitelist=None):
    stage_dir = os.path.join(STAGE_ROOT, stage_id)
    tex_map = load_stage_tris(stage_dir)
    # Parse only curated static world MDB files (excluding 30m sky domes and unplaced origin props)
    mdb_files = []
    for fn in sorted(os.listdir(stage_dir)):
        if fn.lower().endswith(".mdl"):
            if mdb_whitelist is not None and fn not in mdb_whitelist:
                continue
            p = os.path.join(stage_dir, fn)
            if open(p, "rb").read(4) == b"MDB ":
                mdb_files.append((fn, p))

    # Group primitives by texture strcode across all MDBs
    by_tex = {}
    for fn, p in mdb_files:
        for t_sc, P, N, UV, T in parse_mdb(p):
            by_tex.setdefault(t_sc, []).append((P, N, UV, T))

    if not by_tex:
        print(f"  ERROR: no geometry in {stage_id}")
        return False

    # Compute median center to shift stage near XZ origin while preserving ground Y
    all_pts = np.concatenate([P for chunks in by_tex.values() for (P, _, _, _) in chunks])
    cx = float(np.median(all_pts[:, 0]))
    cz = float(np.median(all_pts[:, 2]))
    min_y = float(np.percentile(all_pts[:, 1], 5))
    shift = np.array([cx, min_y, cz], np.float32)

    g = s1.GLB(f"mgs3_{stage_id}")
    g.j["asset"]["generator"] = "uma3d mgs3_to_glb"
    prims = []
    tex_hits = 0
    tex_misses = 0

    for t_sc, chunks in by_tex.items():
        Ps, Ns, UVs, Ts = [], [], [], []
        vbase = 0
        for P, N, UV, T in chunks:
            Ps.append(P - shift)
            Ns.append(N)
            UVs.append(UV)
            Ts.append(T + vbase)
            vbase += len(P)
        P_all = np.concatenate(Ps)
        N_all = np.concatenate(Ns)
        UV_all = np.concatenate(UVs)
        T_all = np.concatenate(Ts)

        im = tex_map.get(t_sc)
        mat = {
            "name": f"mgs3_tex_{t_sc:06x}",
            "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
            "doubleSided": True,
        }
        if im is not None:
            has_a = bool((np.array(im.getchannel("A")) < 245).any())
            ti = g.image(im, f"mgs3_{t_sc:06x}", has_a)
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": ti}
            if has_a:
                mat["alphaMode"] = "MASK"
                mat["alphaCutoff"] = 0.5
            tex_hits += 1
        else:
            tex_misses += 1
        g.j["materials"].append(mat)
        mi = len(g.j["materials"]) - 1
        prims.append(g.primitive(P_all, N_all, UV_all, T_all, mi))

    g.add_node({"name": f"mgs3_{stage_id}", "mesh": g.add_mesh(f"mgs3_{stage_id}", prims)})
    fname = f"mgs3-{s1.slug(display_name)}.glb"
    dst = os.path.join(OUT_DIR, fname)
    g.write(dst)
    print(f"  {stage_id}: {len(mdb_files)} MDBs, {len(tex_map)} TRI textures, {tex_hits}/{tex_hits+tex_misses} mats textured")
    ok = qa_glb.check_glb(dst)
    s1.index_add(fname, display_name, "Metal Gear Solid 3: Snake Eater", f"MGS3 PS2 STAGE.DAT/{stage_id}", [0.0, 1.5, 0.0])
    print(f"  indexed {fname} ok={ok}")
    return ok


STAGES = [
    ("s001a", "Dremuchij South", ["4b7c28.mdl", "18d139.mdl", "7f397d.mdl"]),
    ("s004a", "Dolinovodno (Rope Bridge)", ["18dd39.mdl", "8c72e6.mdl", "82397d.mdl", "a5dee6.mdl"]),
    ("s005a", "Rassvet", ["18e139.mdl"]),
    ("s032a", "Bolshaya Past Base", ["d7a02e.mdl", "d7a030.mdl", "d7a02f.mdl", "80cf9f.mdl", "3cc56b.mdl", "85f269.mdl"]),
    ("s043a", "Ponizovje Warehouse Exterior", ["48d6c8.mdl", "be4fe9.mdl", "fae504.mdl"]),
    ("s063a", "Sokrovenno South (The End)", ["1bd939.mdl", "41397e.mdl", "0d7c29.mdl"]),
    ("s121a", "Groznyj Grad", ["494e88.mdl", "b79904.mdl", "1fd816.mdl"]),
    ("s201a", "Rokovoj Bereg (Flower Field)", ["38d139.mdl", "38d13a.mdl", "179318.mdl"]),
]

if __name__ == "__main__":
    all_ok = True
    for sid, name, mdbs in STAGES:
        print(f"== Metal Gear Solid 3 / {name} ({sid})")
        ok = convert_stage(sid, name, mdbs)
        all_ok = all_ok and ok
    sys.exit(0 if all_ok else 1)
