"""Convert Borderlands 2 (Unreal Engine 3) maps into site/placer-models/bl2-*.glb.
Pipeline per map:
1. Find streaming geometry .upk files (<prefix>_P, _Land, _Outer, _Side, _Dynamic, _Skybox, _Terrain, etc.).
2. Run tools/umodel/umodel_64.exe -export -gltf -png -game=border -lzo to export StaticMeshes, .mat, and TFC-decoded PNGs.
3. Run tools/umodel/decompress.exe + tools/bl2_actors/Bl2Actors.exe dump to extract all StaticMeshActor/StaticMeshCollectionActor placements.
4. Assemble a single instanced GLB with exact UE3 -> glTF coordinate conversion (swap Y/Z, scale 0.01, matching UEViewer ExportGLTF.cpp).
5. Clean up %TEMP% intermediates.
"""
import io, json, math, os, re, shutil, struct, subprocess, sys, tempfile
from collections import Counter
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import source_to_glb as s1
import qa_glb

BL2_COOKED = r"F:\SteamLibrary\steamapps\common\Borderlands 2\WillowGame\CookedPCConsole"
UMODEL = os.path.join(ROOT, "tools", "umodel", "umodel_64.exe")
DECOMPRESS = os.path.join(ROOT, "tools", "umodel", "decompress.exe")
BL2_ACTORS = os.path.join(ROOT, "tools", "bl2_actors", "bin", "Release", "net10.0", "Bl2Actors.exe")

SKIP_MESH_TOKENS = ("collision", "blocking", "trigger", "volume", "clip", "portal", "occluder", "navmesh", "lightshaft", "godray")
SKIP_UPK_SUFFIXES = ("_audio.upk", "_combat.upk", "_fx.upk", "_light.upk", "_px.upk", "_music.upk", "_mission.upk", "_coop.upk")

# Permutation matrix swapping Y and Z (matches UEViewer ExportGLTF.cpp: Exchange(pos[1], pos[2]); pos.Scale(0.01f))
P3 = np.array([[1, 0, 0], [0, 0, 1], [0, 1, 0]], np.float64)


def ue_rotator_matrix(pitch_u, yaw_u, roll_u):
    """UE3 FRotator (65536 = 360 deg) -> 3x3 row-vector rotation matrix (v_world = v_local @ R)."""
    k = 2.0 * math.pi / 65536.0
    p, y, r = pitch_u * k, yaw_u * k, roll_u * k
    sp, cp = math.sin(p), math.cos(p)
    sy, cy = math.sin(y), math.cos(y)
    sr, cr = math.sin(r), math.cos(r)
    # Standard UE3 FRotationMatrix (row-vector)
    return np.array([
        [cp * cy, cp * sy, sp],
        [sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, -sr * cp],
        [-(cr * sp * cy + sr * sy), cy * sr - cr * sp * sy, cr * cp],
    ], np.float64)


def ue_to_gltf_matrix(actor):
    """Convert a Bl2Actors placement record into a glTF column-major 16-float node matrix."""
    if actor.get("matrix"):
        # Row-vector 4x4 UE matrix -> column-vector M_col = M_row.T
        M_row = np.array(actor["matrix"], np.float64).reshape(4, 4)
        R_col = M_row[:3, :3].T
        t_ue = M_row[3, :3]
    else:
        loc = actor.get("loc") or [0.0, 0.0, 0.0]
        rot = actor.get("rot") or [0.0, 0.0, 0.0]
        scl = actor.get("scale") or [1.0, 1.0, 1.0]
        R_row = np.diag(scl) @ ue_rotator_matrix(rot[0], rot[1], rot[2])
        # Apply component local offset if present
        cloc = actor.get("cloc")
        crot = actor.get("crot")
        cscl = actor.get("cscale")
        if cloc or crot or cscl:
            cR = np.diag(cscl or [1, 1, 1]) @ ue_rotator_matrix(*(crot or [0, 0, 0]))
            R_row = cR @ R_row
            if cloc:
                loc = (np.array(cloc, np.float64) @ R_row + np.array(loc, np.float64)).tolist()
        R_col = R_row.T
        t_ue = np.array(loc, np.float64)

    # Transform to glTF axes: R_gltf = P3 @ R_col @ P3, t_gltf = (P3 @ t_ue) * 0.01
    M_gltf = np.eye(4, dtype=np.float64)
    M_gltf[:3, :3] = P3 @ R_col @ P3
    M_gltf[:3, 3] = (P3 @ t_ue) * 0.01
    # glTF expects column-major flat list
    return [float(x) for x in M_gltf.T.ravel()]


def parse_mat_file(path):
    """Parse umodel .mat text file -> dict of lowercase keys to texture names."""
    res = {}
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if "=" in line:
                    k, v = line.strip().split("=", 1)
                    res[k.strip().lower()] = v.strip()
    except Exception:
        pass
    return res


def read_umodel_gltf(gltf_path):
    """Read a umodel-exported StaticMesh .gltf/.bin -> list of (mat_name, pos, nrm, uv, tris)."""
    j = json.load(open(gltf_path, "r", encoding="utf-8"))
    bin_path = os.path.join(os.path.dirname(gltf_path), j["buffers"][0]["uri"])
    raw = open(bin_path, "rb").read()
    CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
    NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}

    def get_acc(idx):
        a = j["accessors"][idx]
        bv = j["bufferViews"][a["bufferView"]]
        dt, nc = np.dtype(CT[a["componentType"]]), NC[a["type"]]
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        arr = np.frombuffer(raw, dt, count=a["count"] * nc, offset=off).reshape(a["count"], nc)
        return arr.copy() if nc > 1 else arr[:, 0].copy()

    mats = j.get("materials", [])
    out = []
    for mesh in j.get("meshes", []):
        for p in mesh.get("primitives", []):
            at = p["attributes"]
            if "POSITION" not in at or "indices" not in p:
                continue
            pos = get_acc(at["POSITION"]).astype(np.float32)
            nrm = get_acc(at["NORMAL"]).astype(np.float32) if "NORMAL" in at else None
            uv = get_acc(at["TEXCOORD_0"]).astype(np.float32) if "TEXCOORD_0" in at else np.zeros((len(pos), 2), np.float32)
            tris = get_acc(p["indices"]).astype(np.int32).reshape(-1, 3)
            mname = mats[p["material"]].get("name", "") if "material" in p and p["material"] < len(mats) else ""
            out.append((mname, pos, nrm, uv, tris))
    return out


def find_map_upks(prefix):
    """Find all geometry streaming .upk files for a BL2 map prefix (e.g. 'Sanctuary')."""
    upks = []
    pl = prefix.lower() + "_"
    for fn in sorted(os.listdir(BL2_COOKED)):
        fl = fn.lower()
        if not fl.endswith(".upk") or not fl.startswith(pl):
            continue
        # Avoid matching Sanctuary_Hole_* when prefix is Sanctuary
        rest = fl[len(pl):]
        if rest.startswith("hole_") or rest.startswith("air_"):
            continue
        if any(fl.endswith(s) for s in SKIP_UPK_SUFFIXES):
            continue
        upks.append(fn)
    return upks


def convert_bl2_map(prefix, display_name, dst):
    upks = find_map_upks(prefix)
    print(f"== Borderlands 2 / {display_name} ({len(upks)} upks: {', '.join(upks)})")
    tmp_root = os.path.join(tempfile.gettempdir(), f"bl2_work_{s1.slug(display_name)}")
    umodel_dir = os.path.join(tmp_root, "umodel")
    dec_dir = os.path.join(tmp_root, "dec")
    os.makedirs(umodel_dir, exist_ok=True)
    os.makedirs(dec_dir, exist_ok=True)

    all_actors = []
    all_starts = []
    for upk in upks:
        upk_path = os.path.join(BL2_COOKED, upk)
        # 1. Export StaticMeshes, Materials, and PNG Textures via umodel_64
        subprocess.run(
            [UMODEL, f"-path={BL2_COOKED}", "-game=border", "-lzo", "-export", "-gltf", "-png",
             "-noanim", "-novert", "-out=" + umodel_dir, upk],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
        # 2. Decompress and dump actors
        subprocess.run(
            [DECOMPRESS, "-lzo", "-out=" + dec_dir, upk_path],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
        dec_upk = os.path.join(dec_dir, upk)
        if os.path.isfile(dec_upk):
            act_json = os.path.join(dec_dir, upk + ".json")
            subprocess.run([BL2_ACTORS, "dump", dec_upk, act_json], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if os.path.isfile(act_json):
                d = json.load(open(act_json, "r", encoding="utf-8"))
                all_actors.extend(d.get("actors", []))
                all_starts.extend(d.get("starts", []))

    # Index all exported StaticMesh .gltf, .mat, and .png files
    gltf_idx = {}
    mat_idx = {}
    png_idx = {}
    for dp, _, fs in os.walk(umodel_dir):
        folder = os.path.basename(dp).lower()
        for fn in fs:
            fl = fn.lower()
            stem = os.path.splitext(fl)[0]
            fp = os.path.join(dp, fn)
            if fl.endswith(".gltf") and ("staticmesh" in folder or stem not in gltf_idx):
                gltf_idx[stem] = fp
            elif fl.endswith(".mat"):
                mat_idx[stem] = fp
            elif fl.endswith(".png"):
                png_idx[stem] = fp

    print(f"  indexed {len(gltf_idx)} gltfs, {len(mat_idx)} mats, {len(png_idx)} pngs, {len(all_actors)} actor placements")

    g = s1.GLB(f"bl2-{s1.slug(display_name)}")
    g.j["asset"]["generator"] = "uma3d bl2_to_glb (via umodel + UELib)"

    tex_cache = {}
    mat_cache = {}
    mesh_cache = {}
    missing_mesh = Counter()
    missing_tex = Counter()

    def get_material(mname, is_sky):
        ml = (mname or "").lower()
        key = (ml, is_sky)
        if key in mat_cache:
            return mat_cache[key]
        mprops = parse_mat_file(mat_idx[ml]) if ml in mat_idx else {}
        diff_name = mprops.get("diffuse", "").lower()
        opac_name = (mprops.get("opacity", "") or mprops.get("mask", "")).lower()

        # Skip invisible/dev materials
        if any(tok in ml for tok in ("collision", "blocking", "trigger", "invisible", "nodraw", "portal", "clip")):
            mat_cache[key] = None
            return None

        alpha_mode = None
        ti = None
        if diff_name and diff_name in png_idx:
            tkey = (diff_name, opac_name)
            if tkey in tex_cache:
                ti, alpha_mode = tex_cache[tkey]
            else:
                try:
                    im = Image.open(png_idx[diff_name])
                    im.load()
                    if opac_name and opac_name in png_idx:
                        om = Image.open(png_idx[opac_name]).convert("L")
                        if om.size != im.size:
                            om = om.resize(im.size, Image.BILINEAR)
                        im = im.convert("RGBA")
                        im.putalpha(om)
                        alpha_mode = "MASK"
                    elif im.mode in ("RGBA", "LA") and im.getchannel("A").getextrema()[0] < 245:
                        if any(k in ml or k in diff_name for k in ("foliage", "leaf", "leaves", "grass", "bush", "tree", "vine", "fence", "grate", "chain", "wire", "sign", "decal", "alpha", "mask", "cloth", "banner", "flag")):
                            alpha_mode = "MASK"
                    ti = g.image(im, diff_name, alpha_mode is not None)
                except Exception:
                    ti = None
                tex_cache[tkey] = (ti, alpha_mode)
        elif diff_name:
            missing_tex[diff_name] += 1

        mat = {
            "name": mname or "default",
            "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
        }
        if ti is not None:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": ti}
        if alpha_mode:
            mat["alphaMode"] = alpha_mode
            mat["alphaCutoff"] = 0.5
            mat["doubleSided"] = True
        if is_sky or "sky" in ml or "skydome" in ml:
            mat["extensions"] = {"KHR_materials_unlit": {}}
            mat["doubleSided"] = True
            g.j.setdefault("extensionsUsed", [])
            if "KHR_materials_unlit" not in g.j["extensionsUsed"]:
                g.j["extensionsUsed"].append("KHR_materials_unlit")
        g.j["materials"].append(mat)
        mat_cache[key] = len(g.j["materials"]) - 1
        return mat_cache[key]

    placed = 0
    world_pts = []
    for a in all_actors:
        mname = a.get("mesh") or ""
        ml = mname.lower()
        if not ml or any(tok in ml for tok in SKIP_MESH_TOKENS):
            continue
        if ml not in gltf_idx:
            missing_mesh[mname] += 1
            continue
        overrides = tuple(x.lower() for x in (a.get("mats") or []))
        is_sky = "sky" in ml or "skydome" in ml or "backdrop" in ml
        mkey = (ml, overrides, is_sky)
        if mkey not in mesh_cache:
            parts = read_umodel_gltf(gltf_idx[ml])
            prims = []
            for pi, (orig_mat, pos, nrm, uv, tris) in enumerate(parts):
                if len(pos) == 0 or len(tris) == 0:
                    continue
                use_mat = overrides[pi] if pi < len(overrides) and overrides[pi] else orig_mat
                mi = get_material(use_mat, is_sky)
                if mi is None:
                    continue
                prims.append(g.primitive(pos, nrm, uv, tris, mi))
            mesh_cache[mkey] = g.add_mesh(mname, prims) if prims else None
        mi_mesh = mesh_cache[mkey]
        if mi_mesh is None:
            continue
        mat16 = ue_to_gltf_matrix(a)
        g.add_node({"name": a.get("name", mname), "mesh": mi_mesh, "matrix": mat16})
        placed += 1
        if not is_sky:
            tx, ty, tz = mat16[12], mat16[13], mat16[14]
            if abs(tx) < 5000 and abs(ty) < 5000 and abs(tz) < 5000:
                world_pts.append((tx, ty, tz))

    g.write(dst)
    spot = None
    if all_starts:
        sx, sy, sz = all_starts[0]
        spot = [round(sx * 0.01, 2), round(sz * 0.01, 2), round(sy * 0.01, 2)]
    elif world_pts:
        arr = np.array(world_pts)
        med = np.median(arr, axis=0)
        spot = [round(float(med[0]), 2), round(float(med[1]), 2), round(float(med[2]), 2)]

    print(f"  wrote {dst} ({os.path.getsize(dst)/1e6:.1f} MB): {placed} instances, {len(g.j.get('meshes', []))} meshes, "
          f"{len(g.j.get('materials', []))} mats, {len(g.j.get('images', []))} imgs, missing_meshes={len(missing_mesh)}, missing_tex={len(missing_tex)}, spot={spot}")
    if missing_mesh:
        print(f"  missing meshes sample: {list(missing_mesh.keys())[:8]}")
    if missing_tex:
        print(f"  missing tex sample: {list(missing_tex.keys())[:8]}")

    shutil.rmtree(tmp_root, ignore_errors=True)
    return spot


MAPS = [
    ("Sanctuary", "Sanctuary"),
    ("SouthernShelf", "Southern Shelf"),
    ("HyperionCity", "Opportunity"),
    ("Fyrestone", "Arid Nexus - Badlands"),
    ("Boss_Volcano", "Vault of the Warrior"),
    ("TundraExpress", "Tundra Express"),
]

if __name__ == "__main__":
    targets = sys.argv[1:] or [m[0] for m in MAPS]
    all_ok = True
    for prefix, display in MAPS:
        if prefix not in targets:
            continue
        fname = f"bl2-{s1.slug(display)}.glb"
        dst = os.path.join(ROOT, "site", "placer-models", fname)
        spot = convert_bl2_map(prefix, display, dst)
        ok = qa_glb.check_glb(dst)
        all_ok = all_ok and ok
        s1.index_add(fname, display, "Borderlands 2",
                     f"{BL2_COOKED.replace(chr(92), '/')}/{prefix}_P.upk", spot)
        print(f"  indexed {fname} spot={spot}")
    sys.exit(0 if all_ok else 1)
