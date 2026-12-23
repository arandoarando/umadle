"""Convert Metal Gear Solid 2 (Master Collection) .kms stages + .ctxr textures into site/placer-models/mgs2-*.glb.
Uses community parser tools/mgs2_sealouse/kms/kms.py and tools/mgs2_sealouse/ctxr/ctxr.py.
KMS is Y-up in millimetres (* 0.001 -> metres).
"""
import io, os, struct, sys
from collections import Counter
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
sys.path.insert(0, os.path.join(ROOT, "tools", "mgs2_sealouse", "kms"))
sys.path.insert(0, os.path.join(ROOT, "tools", "mgs2_sealouse", "ctxr"))

import source_to_glb as s1
from kms import KMS
from ctxr import CTXR

MGS2_DIR = r"F:\SteamLibrary\steamapps\common\MGS2"
KMS_DIR = os.path.join(MGS2_DIR, "assets", "kms", "us")
TEX_DIRS = [
    os.path.join(MGS2_DIR, "textures", "flatlist", "_win"),
    os.path.join(MGS2_DIR, "textures", "flatlist", "ovr_stm", "_win"),
    os.path.join(MGS2_DIR, "textures", "flatlist", "ovr_PS3", "_win"),
]
SCALE = 0.001  # mm -> metres


def build_tex_index():
    """Map integer texture ID -> full .ctxr path using SeaLouse ctxrmapping.txt + recursive scan of textures/."""
    # Scan all .ctxr files under MGS2/textures (case-insensitive basename -> path)
    by_name = {}
    tex_root = os.path.join(MGS2_DIR, "textures")
    for dp, _, fs in os.walk(tex_root):
        for fn in fs:
            if fn.lower().endswith(".ctxr"):
                by_name.setdefault(fn.lower(), os.path.join(dp, fn))
    # Load ctxrmapping.txt: col0=<hex>.tga col1=<dec>.tga col2=<ctxr_stem>.png
    idx = {}
    map_path = os.path.join(ROOT, "tools", "mgs2_sealouse", "ctxr", "ctxrmapping.txt")
    with open(map_path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            parts = line.split()
            if len(parts) < 3:
                continue
            try:
                tid = int(os.path.splitext(parts[1])[0])
            except ValueError:
                continue
            cname = os.path.splitext(parts[2])[0].lower() + ".ctxr"
            if cname in by_name:
                idx[tid] = by_name[cname]
    # Also fallback: direct 8-hex-digit stem lookup
    for fn, fp in by_name.items():
        stem = fn[:-5].split("_")[0]
        try:
            idx.setdefault(int(stem, 16), fp)
        except ValueError:
            pass
    return idx


def decode_ctxr(path):
    """Decode MGS2 Master Collection .ctxr to PIL RGBA Image (scaling PS2 0..128 alpha -> 0..255)."""
    with open(path, "rb") as f:
        c = CTXR().fromFile(f)
    w, h = c.header.width, c.header.height
    if not c.chunks or w <= 0 or h <= 0:
        return None
    raw = c.chunks[0].data
    if len(raw) >= w * h * 4:
        im = Image.frombytes("RGBA", (w, h), raw[:w * h * 4], "raw", "BGRA")
        arr = np.array(im)
        arr[..., 3] = np.clip(arr[..., 3].astype(np.uint16) * 2, 0, 255).astype(np.uint8)
        return Image.fromarray(arr, "RGBA")
    return None


def convert_stage(kms_files, dst, tex_idx, root_name):
    g = s1.GLB(root_name)
    g.j["asset"]["generator"] = "uma3d mgs2_to_glb (via SeaLouse)"

    tex_cache = {}   # (tid, alpha) -> tex_idx
    mat_cache = {}   # (tid, alpha, unlit) -> mat_idx
    missing_tex = Counter()
    decoded_tex = 0
    all_pts = []

    def get_tex(tid, alpha):
        nonlocal decoded_tex
        if not tid:
            return None, False
        key = (tid, alpha)
        if key in tex_cache:
            return tex_cache[key]
        path = tex_idx.get(tid)
        if not path:
            missing_tex[f"{tid:08x}"] += 1
            tex_cache[key] = (None, False)
            return None, False
        im = decode_ctxr(path)
        if im is None:
            missing_tex[f"{tid:08x}"] += 1
            tex_cache[key] = (None, False)
            return None, False
        # Check if texture actually has non-opaque alpha
        has_alpha = False
        if im.mode == "RGBA":
            amin, amax = im.getchannel("A").getextrema()
            has_alpha = (amin < 250)
        ti = g.image(im, f"tex_{tid:08x}", has_alpha)
        decoded_tex += 1
        tex_cache[key] = (ti, has_alpha)
        return ti, has_alpha

    def get_mat(tid, is_sky, flag):
        ti, has_alpha = get_tex(tid, True)
        # MGS2 flag & 0x04 or non-opaque alpha -> MASK (or BLEND for semi-transparent)
        alpha_mode = "MASK" if has_alpha else "OPAQUE"
        key = (tid, alpha_mode, is_sky)
        if key in mat_cache:
            return mat_cache[key]
        mat = {
            "name": f"mgs2_{tid:08x}" + ("_sky" if is_sky else ""),
            "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
            "doubleSided": True,
        }
        if ti is not None:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": ti}
        if alpha_mode == "MASK":
            mat["alphaMode"] = "MASK"
            mat["alphaCutoff"] = 0.5
        if is_sky:
            mat["extensions"] = {"KHR_materials_unlit": {}}
            g.j.setdefault("extensionsUsed", [])
            if "KHR_materials_unlit" not in g.j["extensionsUsed"]:
                g.j["extensionsUsed"].append("KHR_materials_unlit")
        g.j["materials"].append(mat)
        mat_cache[key] = len(g.j["materials"]) - 1
        return mat_cache[key]

    loaded_files = 0
    for fn in kms_files:
        fp = os.path.join(KMS_DIR, fn)
        if not os.path.isfile(fp):
            continue
        is_sky = "sky" in fn.lower()
        with open(fp, "rb") as f:
            kms = KMS().fromFile(f)
        loaded_files += 1

        # Group primitives by material across this KMS file
        batches = {}  # mat_idx -> (pos_list, nrm_list, uv_list, tri_list)
        for mi_idx, mesh in enumerate(kms.meshes):
            # Compute accumulated bone/mesh offset
            ox, oy, oz = kms.header.pos.x, kms.header.pos.y, kms.header.pos.z
            if mi_idx < kms.header.numBones:
                ox += mesh.pos.x; oy += mesh.pos.y; oz += mesh.pos.z
            cur = mesh
            while cur.parent:
                cur = cur.parent
                ox += cur.pos.x; oy += cur.pos.y; oz += cur.pos.z

            for vg in mesh.vertexGroups:
                if not vg.vertices:
                    continue
                n = len(vg.vertices)
                pos = np.empty((n, 3), np.float32)
                for k, v in enumerate(vg.vertices):
                    vx = min(max(v.x, mesh.minPos.x), mesh.maxPos.x) + ox
                    vy = min(max(v.y, mesh.minPos.y), mesh.maxPos.y) + oy
                    vz = min(max(v.z, mesh.minPos.z), mesh.maxPos.z) + oz
                    pos[k] = (vx * SCALE, vy * SCALE, vz * SCALE)
                nrm = np.empty((n, 3), np.float32)
                for k, nr in enumerate(vg.normals):
                    nx, ny, nz = -nr.x / 4096.0, -nr.y / 4096.0, -nr.z / 4096.0
                    ln = (nx * nx + ny * ny + nz * nz) ** 0.5
                    nrm[k] = (nx / ln, ny / ln, nz / ln) if ln > 1e-6 else (0.0, 1.0, 0.0)
                uv = np.zeros((n, 2), np.float32)
                if vg.uvs:
                    for k, u in enumerate(vg.uvs):
                        uv[k] = (u.u / 4096.0, u.v / 4096.0)

                tris = []
                flip = False
                for j in range(vg.numVertex):
                    if vg.normals[j].isFace:
                        if j >= 2:
                            if flip:
                                tris.append((j - 2, j - 1, j))
                            else:
                                tris.append((j - 2, j, j - 1))
                        flip = not flip
                    else:
                        flip = False
                if not tris:
                    continue

                mat_i = get_mat(vg.colorMap, is_sky, vg.flag)
                if mat_i not in batches:
                    batches[mat_i] = ([], [], [], [], 0)
                bp, bn, bu, bt, voff = batches[mat_i]
                bp.append(pos); bn.append(nrm); bu.append(uv)
                bt.append(np.array(tris, np.int32) + voff)
                batches[mat_i] = (bp, bn, bu, bt, voff + n)
                if not is_sky:
                    all_pts.append(pos)

        prims = []
        for mat_i, (bp, bn, bu, bt, _) in batches.items():
            P = np.concatenate(bp)
            N = np.concatenate(bn)
            U = np.concatenate(bu)
            T = np.concatenate(bt)
            prims.append(g.primitive(P, N, U, T, mat_i))
        if prims:
            stem = os.path.splitext(fn)[0]
            g.add_node({"name": stem, "mesh": g.add_mesh(stem, prims)})

    g.write(dst)
    spot = None
    if all_pts:
        pts = np.concatenate(all_pts)
        med = np.median(pts, axis=0)
        spot = [round(float(med[0]), 2), round(float(med[1]), 2), round(float(med[2]), 2)]
    print(f"{dst}: {loaded_files} KMS files, {len(g.j.get('meshes', []))} meshes, {len(g.j.get('materials', []))} mats, "
          f"{len(g.j.get('images', []))} imgs (decoded={decoded_tex}, missing={len(missing_tex)}), {os.path.getsize(dst)/1e6:.1f} MB, spot={spot}")
    if missing_tex:
        print(f"  missing tex sample: {list(missing_tex.keys())[:8]}")
    return spot


STAGES = [
    ("Tanker - Aft Deck", ["w00a.kms", "w00ak1.kms", "w00a_p1.kms", "w00a_p2.kms", "w00a_winch.kms", "w00_sky.kms"]),
    ("Tanker - Navigational Deck", ["w00c.kms", "w00c_other.kms", "w00_sky.kms"]),
    ("Tanker - Hold No. 3 (RAY)", ["w04c1.kms", "w04c2.kms", "w04c1_background.kms"]),
    ("Big Shell - Strut A Deep Sea Dock", ["w11a0.kms", "w11a1.kms", "w11a2.kms", "w11a0_sbmr.kms"]),
    ("Big Shell - Strut A Roof", ["w12a.kms", "w10a_sky_wall1.kms", "w10a_sky_wall2.kms", "w10a_sky_wall3.kms", "w10a_sky_wall4.kms"]),
    ("Big Shell - Strut E Heliport", ["w21b.kms", "w21b_sky_wall1.kms", "w21b_sky_wall2.kms", "w21b_sky_wall3.kms", "w21b_sky_wall4.kms"]),
    ("Big Shell - Shell 1-2 Connecting Bridge", ["w25d0.kms", "w25d1.kms", "w25d_sky_wall1.kms", "w25d_sky_wall2.kms", "w25d_sky_wall3.kms"]),
    ("Federal Hall Roof", ["w61a.kms", "w60a_sky_wall1.kms", "w60a_sky_wall2.kms"]),
]

if __name__ == "__main__":
    tex_idx = build_tex_index()
    print(f"MGS2 texture index: {len(tex_idx)} CTXR files")
    if len(sys.argv) > 1 and sys.argv[1] == "--test":
        name, files = STAGES[0]
        dst = sys.argv[2]
        convert_stage(files, dst, tex_idx, "mgs2-test")
    else:
        for display, files in STAGES:
            fname = f"mgs2-{s1.slug(display)}.glb"
            dst = os.path.join(ROOT, "site", "placer-models", fname)
            spot = convert_stage(files, dst, tex_idx, s1.slug(display))
            s1.index_add(fname, display, "Metal Gear Solid 2: Sons of Liberty",
                         f"{KMS_DIR.replace(chr(92), '/')}/{files[0]}", spot)
            print(f"  indexed {fname} spot={spot}")
