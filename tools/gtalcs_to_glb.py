"""Extract complete GTA: Liberty City Stories (PSP) districts + full island overworlds
from INDUST/COMMER/SUBURB .LVZ/.IMG (both shared LVZ resources AND sector-local IMG building models & textures)
into site/placer-models/gtalcs-*.glb using direct glTF instancing.

Run via Blender 5.2 (only for bleeds module import):
  blender --background --python tools/gtalcs_to_glb.py
"""
import hashlib
import os
import struct
import sys
import zlib
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

import source_to_glb as s1
import qa_glb
# Stub bpy & mathutils so bleeds.leedsLib can be imported directly from system Python 3.12
import types
if "bpy" not in sys.modules:
    _bpy = types.ModuleType("bpy")
    _bpy_types = types.ModuleType("bpy.types")
    _bpy_types.Image = _bpy_types.Material = _bpy_types.Object = _bpy_types.Operator = object
    _bpy.types = _bpy_types
    sys.modules["bpy"] = _bpy
    sys.modules["bpy.types"] = _bpy_types
    _bp = types.ModuleType("bpy.props")
    _bp.StringProperty = _bp.BoolProperty = _bp.IntProperty = _bp.FloatProperty = _bp.EnumProperty = lambda *a, **k: None
    sys.modules["bpy.props"] = _bp
    _be = types.ModuleType("bpy_extras")
    _beu = types.ModuleType("bpy_extras.io_utils")
    _beu.ImportHelper = _beu.ExportHelper = object
    sys.modules["bpy_extras"] = _be
    sys.modules["bpy_extras.io_utils"] = _beu
if "mathutils" not in sys.modules:
    _mu = types.ModuleType("mathutils")
    _mu.Matrix = object
    _mu.Vector = object
    sys.modules["mathutils"] = _mu
_pkg = types.ModuleType("bleeds")
_pkg.__path__ = [os.path.join(ROOT, "tools", "bleeds")]
_pkg.set_mesh_auto_smooth = lambda *a, **k: None
sys.modules["bleeds"] = _pkg
from bleeds.leedsLib import lvz_img as LVZ
from bleeds.leedsLib import tex as leeds_tex

EXT_DIR = os.path.join(os.environ["TEMP"], "gtalcs_ext")
OUT_DIR = os.path.join(ROOT, "site", "placer-models")

# GTA LCS Z-up -> glTF Y-up: (x, y, z) -> (x, z, -y)
ZUP_TO_YUP = np.array([
    [1.0,  0.0,  0.0, 0.0],
    [0.0,  0.0,  1.0, 0.0],
    [0.0, -1.0,  0.0, 0.0],
    [0.0,  0.0,  0.0, 1.0],
], dtype=np.float64)


def decode_psp_textures_from_table(buf, rows_list):
    """Decode all PSP 4bpp swizzled textures (0xAAAAxxxx) referenced by (rid, roff) pairs in buf.
    Returns dict: rid -> (PIL.Image RGBA, has_alpha, tex_hash)
    """
    rid_to_tex = {}
    off_to_tag = {}
    n = len(buf)
    for rid, p0 in rows_list:
        if 0 < p0 < n - 8:
            sig, off = struct.unpack_from("<II", buf, p0)
            if (sig >> 16) == 0xAAAA and 0 < off < n:
                tag = sig & 0xFFFF
                rid_to_tex[rid] = (tag, off)
                off_to_tag[off] = tag
                k = 1
                while p0 + k * 8 + 8 <= n:
                    s2, o2 = struct.unpack_from("<II", buf, p0 + k * 8)
                    if (s2 >> 16) != 0xAAAA or not (0 < o2 < n):
                        break
                    off_to_tag[o2] = s2 & 0xFFFF
                    k += 1

    offs = sorted(off_to_tag.keys())
    tag_default_sz = {}
    off_to_sz = {}
    for j in range(len(offs) - 1):
        o = offs[j]
        sz = offs[j + 1] - o
        off_to_sz[o] = sz
        tag = off_to_tag[o]
        if tag not in tag_default_sz or sz < tag_default_sz[tag]:
            tag_default_sz[tag] = sz
    if offs:
        last_o = offs[-1]
        off_to_sz[last_o] = tag_default_sz.get(off_to_tag[last_o], n - last_o)

    decoded = {}
    off_cache = {}
    for rid, (tag, off) in rid_to_tex.items():
        if off in off_cache:
            decoded[rid] = off_cache[off]
            continue
        w = 1 << ((tag >> 12) & 0xF)
        h = 1 << ((tag >> 8) & 0xF)
        sz = off_to_sz.get(off, 0)
        if w <= 0 or h <= 0 or w > 1024 or h > 1024 or sz < 64 or off + sz > n:
            continue
        padded_h = ((h + 7) // 8) * 8
        byte_count = (max(w, 32) // 2) * padded_h
        if off + byte_count > n:
            continue
        raw = buf[off:off + byte_count]
        raw_unswiz = leeds_tex.unswizzle_psp_4bit(raw, w, h)
        packed = np.frombuffer(raw_unswiz, dtype=np.uint8)
        indices = np.empty(w * h, dtype=np.uint8)
        indices[0::2] = packed & 0x0F
        indices[1::2] = packed >> 4
        pal = np.frombuffer(buf[off + sz - 64:off + sz], dtype=np.uint8).reshape(16, 4)
        rgba = pal[indices.reshape(h, w)]
        has_alpha = bool((rgba[..., 3] < 245).any())
        im = Image.fromarray(rgba, "RGBA")
        thash = hashlib.md5(rgba.tobytes()).hexdigest()[:12]
        val = (im, has_alpha, thash)
        off_cache[off] = val
        decoded[rid] = val
    return decoded


def strips_to_prim_data(groups):
    """Convert BLeeds MDLStripGroups into list of (tex_id, P(N,3), UV(N,2), C(N,4), T(M,3))."""
    by_tex = {}
    for grp in groups:
        for st in grp.strips:
            nv = len(st.verts)
            if nv < 3:
                continue
            tid = int(getattr(st, "material_res_index", -1))
            pts = np.array(st.verts, dtype=np.float32)
            uvs = np.array(st.uvs, dtype=np.float32) if st.uvs and len(st.uvs) == nv else np.zeros((nv, 2), np.float32)
            # Vectorized TriStrip -> triangle list (skip degenerate triangles)
            idx0 = np.arange(nv - 2, dtype=np.int32)
            idx1 = idx0 + 1
            idx2 = idx0 + 2
            odd = (idx0 & 1) == 1
            ta = idx0
            tb = np.where(odd, idx2, idx1)
            tc = np.where(odd, idx1, idx2)
            p0, p1, p2 = pts[ta], pts[tb], pts[tc]
            valid = (
                (np.sum(np.abs(p0 - p1), axis=1) > 1e-6)
                & (np.sum(np.abs(p1 - p2), axis=1) > 1e-6)
                & (np.sum(np.abs(p0 - p2), axis=1) > 1e-6)
            )
            if not np.any(valid):
                continue
            T = np.stack([ta[valid], tb[valid], tc[valid]], axis=-1)
            by_tex.setdefault(tid, []).append((pts, uvs, T))

    out = []
    for tid, chunks in by_tex.items():
        Ps, UVs, Ts = [], [], []
        vbase = 0
        for P, UV, T in chunks:
            Ps.append(P)
            UVs.append(UV)
            Ts.append(T + vbase)
            vbase += len(P)
        out.append((tid, np.concatenate(Ps), np.concatenate(UVs), np.concatenate(Ts)))
    return out


def parse_models_from_table(buf, rows_list, name_prefix):
    """Parse all PSP WRLD building/prop models from (rid, roff) pairs in buf.
    Returns dict: rid -> list of (tex_id, P, UV, T)
    """
    n = len(buf)
    valid = [(rid, roff) for (rid, roff) in rows_list if 0 < roff < n - 8]
    offs_sorted = sorted(set(r[1] for r in valid))
    next_off = {offs_sorted[i]: (offs_sorted[i + 1] if i + 1 < len(offs_sorted) else n) for i in range(len(offs_sorted))}
    reader = LVZ.read_lvz(buf, name_prefix, use_swizzle=False, debug_print=False)
    models = {}
    for rid, roff in valid:
        sig = struct.unpack_from("<I", buf, roff)[0]
        if (sig >> 16) == 0xAAAA:
            continue
        try:
            ml = reader.parse_mdl_material_list(roff, max_end=next_off[roff])
        except Exception:
            ml = None
        if ml is None:
            continue
        try:
            grps, _ = reader.parse_mdl_geometry_after_list(ml, max_end=next_off[roff])
        except Exception:
            continue
        pdata = strips_to_prim_data(grps)
        if pdata:
            models[rid] = pdata
    return models


def load_island(lvz_name, img_name):
    lvz_path = os.path.join(EXT_DIR, lvz_name)
    img_path = os.path.join(EXT_DIR, img_name)
    dec = zlib.decompress(open(lvz_path, "rb").read())
    img_b = open(img_path, "rb").read()

    # 1. Master LVZ table (shared models & textures)
    tbl = struct.unpack_from("<I", dec, 0x20)[0]
    max_rows = min(8192, (len(dec) - tbl) // 8)
    master_rows = []
    for i in range(max_rows):
        p0, p1 = struct.unpack_from("<II", dec, tbl + i * 8)
        if 0 < p0 < len(dec) - 8:
            master_rows.append((i, p0))

    master_tex = decode_psp_textures_from_table(dec, master_rows)
    master_mdls = parse_models_from_table(dec, master_rows, lvz_name[:-4])
    print(f"  {lvz_name} master: {len(master_mdls)} models, {len(master_tex)} textures")

    # 2. All concrete IMG sectors (local building models, local textures, and world placements)
    img_obj = LVZ.read_img(img_bytes=img_b, lvz_bytes=dec)
    secs = img_obj.find_sector_container_records_from_lvz()

    # Deduplicated placements: (rid, round(wx,1), round(wy,1), round(wz,1))
    # Each placement carries its resolved (model_key, prim_list, tex_lookup_dict, M4x4, wx, wy, wz)
    seen_place = set()
    placements = []
    local_mdl_cnt = 0
    local_tex_cnt = 0

    for si, s in enumerate(secs):
        cont = int(s.get("cont", -1))
        sz = int(s.get("file_size", 0))
        if cont < 0 or sz <= 0x20 or cont + sz > len(img_b):
            continue
        ox, oy, oz = s.get("origin", (0.0, 0.0, 0.0))
        buf = b"\x00" * 0x20 + img_b[cont:cont + sz]

        # Parse local sector resource table
        rtbl, rcnt_u = struct.unpack_from("<II", buf, 0x20)
        rcnt = rcnt_u & 0xFFFF
        sec_rows = []
        if 0x28 <= rtbl < len(buf) - 8 and rcnt < 4096:
            for i in range(rcnt):
                o = rtbl + i * 8
                if o + 8 > len(buf):
                    break
                rid, roff = struct.unpack_from("<II", buf, o)
                if 0 < roff < len(buf) - 8:
                    sec_rows.append((rid, roff))

        # Parse placement passes (2=ROADS, 3=NORMAL, 4=NOZWRITE, 6=TRANSPARENT)
        ptrs = list(struct.unpack_from("<8I", buf, 0x28))
        if any(p < 0x20 or p > len(buf) for p in ptrs) or any(ptrs[i + 1] < ptrs[i] for i in range(7)):
            continue

        sec_placements = []
        for pi in (2, 3, 4, 6):
            a, b = ptrs[pi], ptrs[pi + 1]
            if b <= a or (b - a) % 0x44 != 0:
                continue
            for o in range(a, b, 0x44):
                ipl, rid = struct.unpack_from("<HH", buf, o)
                ws = struct.unpack_from("<13I", buf, o + 12)
                if (ws[0] >> 24) != 0x3A:
                    continue
                fs = [struct.unpack("<f", struct.pack("<I", (w & 0xFFFFFF) << 8))[0] for w in ws[1:]]
                wx, wy, wz = ox + fs[9], oy + fs[10], oz + fs[11]
                pkey = (rid, round(wx, 1), round(wy, 1), round(wz, 1))
                if pkey in seen_place:
                    continue
                seen_place.add(pkey)
                mat = np.array([
                    [fs[0], fs[3], fs[6], wx],
                    [fs[1], fs[4], fs[7], wy],
                    [fs[2], fs[5], fs[8], wz],
                    [0.0,   0.0,   0.0,   1.0],
                ], dtype=np.float64)
                sec_placements.append((rid, mat, wx, wy, wz))

        if not sec_placements:
            continue

        sec_tex = decode_psp_textures_from_table(buf, sec_rows) if sec_rows else {}
        sec_mdls = parse_models_from_table(buf, sec_rows, f"s{si}") if sec_rows else {}
        local_mdl_cnt += len(sec_mdls)
        local_tex_cnt += len(sec_tex)

        for rid, mat, wx, wy, wz in sec_placements:
            if rid in sec_mdls:
                placements.append((("sec", si, rid), sec_mdls[rid], sec_tex, mat, wx, wy, wz))
            elif rid in master_mdls:
                placements.append((("mst", 0, rid), master_mdls[rid], sec_tex, mat, wx, wy, wz))

    print(f"  {img_name}: {len(secs)} sectors, {local_mdl_cnt} local models, {local_tex_cnt} local tex -> {len(placements)} total placed buildings/props")
    return placements, master_tex


def export_region(placements, master_tex, slug_suffix, display_name, box=None, center_xy=None):
    if box is not None:
        xmin, xmax, ymin, ymax = box
        sel = [p for p in placements if xmin <= p[4] <= xmax and ymin <= p[5] <= ymax]
    else:
        sel = placements

    if not sel:
        print(f"  WARNING: {display_name} matched 0 placements!")
        return False

    if center_xy is not None:
        sx, sy = center_xy
    else:
        sx = float(np.median([p[4] for p in sel]))
        sy = float(np.median([p[5] for p in sel]))

    g = s1.GLB(f"gtalcs_{slug_suffix}")
    g.j["asset"]["generator"] = "uma3d gtalcs_to_glb (full LVZ+IMG)"

    img_cache = {}   # thash -> (tex_idx, has_alpha)
    mat_cache = {}   # thash or None -> mat_idx
    mesh_cache = {}  # (mkey_or_hash) -> gltf_mesh_idx

    def get_mat(tid, sec_tex):
        tinfo = sec_tex.get(tid) or master_tex.get(tid)
        if tinfo is None:
            if None not in mat_cache:
                g.j["materials"].append({
                    "name": "lcs_untex",
                    "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
                    "doubleSided": True,
                })
                mat_cache[None] = len(g.j["materials"]) - 1
            return mat_cache[None]
        im, has_a, thash = tinfo
        if thash not in mat_cache:
            if thash not in img_cache:
                img_cache[thash] = (g.image(im, f"lcs_{thash}", has_a), has_a)
            ti, ha = img_cache[thash]
            mat = {
                "name": f"lcs_{thash}",
                "pbrMetallicRoughness": {"baseColorTexture": {"index": ti}, "metallicFactor": 0, "roughnessFactor": 1},
                "doubleSided": True,
            }
            if ha:
                mat["alphaMode"] = "MASK"
                mat["alphaCutoff"] = 0.5
            g.j["materials"].append(mat)
            mat_cache[thash] = len(g.j["materials"]) - 1
        return mat_cache[thash]

    shift_mat = np.eye(4, dtype=np.float64)
    shift_mat[0, 3] = -sx
    shift_mat[1, 3] = -sy

    for idx, (mkey, pdata, sec_tex, mat, wx, wy, wz) in enumerate(sel):
        # Deduplicate identical meshes across overlapping sectors by geometry+texture fingerprint
        if mkey[0] == "mst":
            ckey = mkey
        else:
            # Local sector models can appear in multiple sectors; reuse if exact same (rid, n_prims, first_tid, n_verts)
            ckey = (mkey[2], len(pdata), pdata[0][0], len(pdata[0][1]))
        if ckey not in mesh_cache:
            prims = []
            for tid, P, UV, T in pdata:
                mi = get_mat(tid, sec_tex)
                N = s1.smooth_normals(P, T)
                prims.append(g.primitive(P, N, UV, T, mi))
            mesh_cache[ckey] = g.add_mesh(f"m_{mkey[2]}", prims) if prims else None
        mesh_i = mesh_cache[ckey]
        if mesh_i is None:
            continue
        M_yup = ZUP_TO_YUP @ shift_mat @ mat
        g.add_node({"name": f"inst_{idx}", "mesh": mesh_i, "matrix": [round(float(x), 6) for x in M_yup.T.ravel()]})

    fname = f"gtalcs-{slug_suffix}.glb"
    dst = os.path.join(OUT_DIR, fname)
    g.write(dst)
    ok = qa_glb.check_glb(dst)
    s1.index_add(fname, display_name, "GTA: Liberty City Stories", "Grand Theft Auto - Liberty City Stories (PSP)", [0.0, 2.0, 0.0])
    print(f"  indexed {fname} ({len(sel)} instances, {len(mesh_cache)} unique meshes) ok={ok}")
    return ok


# Export each iconic district with generous +/-250m surrounding blocks PLUS the 3 full island overworlds!
ISLANDS = [
    ("INDUST.LVZ", "INDUST.IMG", [
        ("portland-island-overworld", "Portland Island (Full Overworld)", None, (950.0, -680.0)),
        ("chinatown", "Chinatown, Liberty City", (550, 1280, -1100, -250), (905.0, -680.0)),
        ("saint-marks", "Saint Mark's", (850, 1700, -700, 120), (1220.0, -300.0)),
        ("red-light-district", "Red Light District", (550, 1280, -680, -80), (905.0, -370.0)),
        ("portland-harbor", "Portland Harbor", (850, 1850, -1350, -400), (1350.0, -900.0)),
    ]),
    ("COMMER.LVZ", "COMMER.IMG", [
        ("staunton-island-overworld", "Staunton Island (Full Overworld)", None, (100.0, -850.0)),
        ("belleville-park", "Belleville Park", (-320, 420, -1120, -200), (40.0, -660.0)),
        ("bedford-point", "Bedford Point (Times Square)", (-420, 420, -1720, -700), (0.0, -1250.0)),
    ]),
    ("SUBURB.LVZ", "SUBURB.IMG", [
        ("shoreside-vale-overworld", "Shoreside Vale (Full Overworld)", None, (-1000.0, -400.0)),
        ("cochrane-dam", "Cochrane Dam", (-1600, -650, -100, 850), (-1130.0, 350.0)),
        ("francis-international-airport", "Francis International Airport", (-1750, -350, -1450, -150), (-1050.0, -800.0)),
    ]),
]

if __name__ == "__main__":
    all_ok = True
    for lvz_name, img_name, regions in ISLANDS:
        print(f"=== Loading {lvz_name} + {img_name} ===")
        placements, master_tex = load_island(lvz_name, img_name)
        for slug_suffix, display_name, box, center_xy in regions:
            print(f"== GTA: LCS / {display_name}")
            ok = export_region(placements, master_tex, slug_suffix, display_name, box=box, center_xy=center_xy)
            all_ok = all_ok and ok
    sys.exit(0 if all_ok else 1)
