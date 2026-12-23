"""Convert extracted Overwatch DataTool maps (.owmap + .owmdl + .owmat + .png) into placer .glbs.

Uses glTF node instancing (one glTF mesh per unique (model, materialLook) pair, one node per placement)
so full Overwatch maps stay compact and fast to load.
"""
import io, os, struct, sys
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from source_to_glb import GLB, index_add, smooth_normals

OW_MAPS_ROOT = r"C:\Users\you\AppData\Local\Temp\ow-maps\Maps"

# Priority order of Overwatch texture slot hashes that carry diffuse/albedo color
ALBEDO_KEYS = (
    2903569922,  # Albedo
    3093211343,  # Grass/Leaf Color + SSS
    67369114,    # Glass Albedo + Alpha
    1716930793,  # Decal Albedo
    3989656707,  # Decal Albedo + Alpha + Emission
    1239794147,  # Hair Albedo + Alpha
    2959599704,  # Blend Albedo
    682378068,   # Blend Albedo 2
    2955762069,  # Dirt Albedo + Alpha
    3120512190,  # Blend Overlay
    1007310079,  # Complex Color (Shader 50)
    996643046,   # Complex Albedo
    1281400944,  # Flag Albedo
)
ALPHA_MASK_KEYS = (1482859648, 1140682086)  # Separate grayscale alpha-cutout masks (foliage/decals)
ALPHA_ALBEDO_KEYS = {67369114, 3989656707, 1239794147, 2955762069}

# Overwatch dev collision / clip / Player-Only material GUIDs (from io_scene_owm/shader_metadata.py)
COLLISION_MATERIALS = {
    "0000000034A0", "000000002DD4", "000000002D77", "0000000034A2",
    "000000000796", "000000000005", "000000000794", "0000000048EF",
    "0000000034A3", "000000000797", "0000000007A2", "0000000007A0",
    "0000000007C0", "0000000007A1",
}
SKIP_SHADERS = {35}  # Dev collision / clip / trigger volumes


class BinReader:
    __slots__ = ("buf", "pos", "root")

    def __init__(self, data, filepath):
        self.buf = data
        self.pos = 0
        self.root = os.path.dirname(os.path.abspath(filepath))

    def unpack(self, fmt):
        sz = struct.calcsize(fmt)
        res = struct.unpack_from(fmt, self.buf, self.pos)
        self.pos += sz
        return res

    def read_str(self, abs_path=False):
        b1 = self.buf[self.pos]
        self.pos += 1
        if b1 > 128:
            b2 = self.buf[self.pos]
            self.pos += 1
            ln = (b1 % 128) + (b2 * 128)
        else:
            ln = b1 % 128
        if ln == 0:
            return ""
        s = self.buf[self.pos:self.pos + ln].decode("utf-8", "replace")
        self.pos += ln
        if s == "null":
            return None
        if abs_path and ("\\" in s or "/" in s):
            return os.path.normpath(os.path.join(self.root, s.replace("\\", os.sep)))
        return s


def read_owmap(path):
    r = BinReader(open(path, "rb").read(), path)
    major, minor = r.unpack("<HH")
    if major != 2:
        raise ValueError(f"Unsupported owmap version {major}.{minor}")
    name = r.read_str()
    obj_count, detail_count, light_count = r.unpack("<III")

    # model_path -> mat_path -> list of (pos, scale, rot)
    placements = {}
    for _ in range(obj_count):
        mpath = r.read_str(abs_path=True)
        ecount, = r.unpack("<I")
        for _ in range(ecount):
            matpath = r.read_str(abs_path=True)
            rcount, = r.unpack("<I")
            recs = []
            for _ in range(rcount):
                px, py, pz, sx, sy, sz, qx, qy, qz, qw = r.unpack("<fff fff ffff")
                recs.append(((px, py, pz), (sx, sy, sz), (qx, qy, qz, qw)))
            if mpath:
                placements.setdefault(mpath, {}).setdefault(matpath, []).extend(recs)

    for _ in range(detail_count):
        mpath = r.read_str(abs_path=True)
        matpath = r.read_str(abs_path=True)
        px, py, pz, sx, sy, sz, qx, qy, qz, qw = r.unpack("<fff fff ffff")
        if mpath:
            placements.setdefault(mpath, {}).setdefault(matpath, []).append(
                ((px, py, pz), (sx, sy, sz), (qx, qy, qz, qw))
            )
    return name, placements


def resolve_owentity(path):
    """Return (model_path, look_path) for an .owentity file, or (None, None)."""
    if not path or not os.path.isfile(path):
        return None, None
    try:
        r = BinReader(open(path, "rb").read(), path)
        _magic = r.read_str()
        major, minor = r.unpack("<HH")
        if major != 2:
            return None, None
        _guid = r.read_str()
        model_guid = r.read_str()
        _effect_guid = r.read_str()
        _idx, _midx, _eidx, child_count = r.unpack("<IIIi")
        for _ in range(max(0, child_count)):
            _cfile = r.read_str(abs_path=True)
            r.pos += 24  # <QQII
            _cname = r.read_str()
        look_guid = None
        rel = os.path.join("..", "..")
        if major >= 2 and minor >= 1 and r.pos < len(r.buf):
            look_guid = r.read_str()
            rel_s = r.read_str()
            if rel_s:
                rel = rel_s.replace("\\", os.sep)
        base_dir = os.path.normpath(os.path.join(os.path.dirname(path), rel))
        mpath = None
        if model_guid and model_guid != "null":
            cand = os.path.join(base_dir, "Models", model_guid, f"{model_guid}.owmdl")
            if os.path.isfile(cand):
                mpath = cand
        look_path = None
        if mpath and look_guid and look_guid != "null":
            cand = os.path.join(os.path.dirname(mpath), "ModelLooks", f"{look_guid}.owmat")
            if not os.path.isfile(cand):
                cand = os.path.join(base_dir, "ModelLooks", look_guid, f"{look_guid}.owmat")
            if os.path.isfile(cand):
                look_path = cand
        return mpath, look_path
    except Exception:
        return None, None


def read_owmat_file(path, cache):
    """Returns either dict[mat_key -> (tex_path, is_alpha)] for ModelLook, or (tex_path, is_alpha) for Material."""
    if not path or not os.path.isfile(path):
        return {}
    key = os.path.normcase(os.path.abspath(path))
    if key in cache:
        return cache[key]
    r = BinReader(open(path, "rb").read(), path)
    major, minor, mtype = r.unpack("<HHI")
    if major < 3:
        cache[key] = {}
        return {}
    if mtype == 1:  # ModelLook
        count, = r.unpack("<Q")
        out = {}
        for _ in range(count):
            mkey = r.unpack("<Q")[0]
            raw_mf = r.read_str(abs_path=False)
            if raw_mf:
                rel_mf = raw_mf.replace("\\", os.sep)
                mfile = os.path.normpath(os.path.join(path, rel_mf))
                if not os.path.isfile(mfile):
                    mfile = os.path.normpath(os.path.join(os.path.dirname(path), rel_mf))
                res = read_owmat_file(mfile, cache)
                if isinstance(res, tuple):
                    out[mkey] = res
        cache[key] = out
        return out
    else:  # Material
        guid = os.path.splitext(os.path.basename(path))[0].upper()
        if guid in COLLISION_MATERIALS:
            cache[key] = ("SKIP", None, False)
            return cache[key]
        tex_count, static_count, shader = r.unpack("<QQI")
        if shader in SKIP_SHADERS:
            cache[key] = ("SKIP", None, False)
            return cache[key]
        texs = {}
        for _ in range(tex_count):
            tpath = r.read_str(abs_path=True)
            tkey, = r.unpack("<I")
            if tpath and tkey not in texs:
                texs[tkey] = tpath
        albedo = None
        is_alpha = False
        for ak in ALBEDO_KEYS:
            if ak in texs:
                albedo = texs[ak]
                is_alpha = (ak in ALPHA_ALBEDO_KEYS) or (shader in (34, 38, 39, 51, 53, 56))
                break
        # Skip untextured decal/effect/glass volumes that would draw solid grey planes
        if albedo is None and shader in (34, 38, 54, 56):
            cache[key] = ("SKIP", None, False)
            return cache[key]
        alpha_mask = None
        for mk in ALPHA_MASK_KEYS:
            if mk in texs:
                alpha_mask = texs[mk]
                is_alpha = True
                break
        chosen = (albedo, alpha_mask, is_alpha)
        cache[key] = chosen
        return chosen


def read_owmdl(path):
    """Returns (default_mat_path, list of (mat_key, P, N, U, T))."""
    if not path or not os.path.isfile(path):
        return None, []
    buf = open(path, "rb").read()
    r = BinReader(buf, path)
    major, minor = r.unpack("<HH")
    if major != 2:
        return None, []
    mat_path = r.read_str(abs_path=True)
    _name = r.read_str()
    _guid, bone_count, mesh_count, empty_count = r.unpack("<IHII")

    for _ in range(bone_count):
        _bn = r.read_str()
        r.pos += 2 + 36  # <h + 3*<fff

    meshes = []
    for _ in range(mesh_count):
        _mname = r.read_str()
        mat_key, uv_count, vcount, icount, bdata_count = r.unpack("<QBIIb")

        rawP = np.frombuffer(buf, dtype="<f4", count=vcount * 3, offset=r.pos).reshape(vcount, 3).astype(np.float64)
        # TankLib OverwatchModel.cs writes Blender Z-up (X, -Z, Y); convert back to Overwatch/glTF Y-up (X, Z, -Y)
        P = np.column_stack([rawP[:, 0], rawP[:, 2], -rawP[:, 1]])
        r.pos += vcount * 12
        rawN = np.frombuffer(buf, dtype="<f4", count=vcount * 3, offset=r.pos).reshape(vcount, 3).astype(np.float64)
        N = np.column_stack([rawN[:, 0], rawN[:, 2], -rawN[:, 1]])
        r.pos += vcount * 12
        r.pos += vcount * 16  # tangents <ffff

        U = None
        for ui in range(uv_count):
            if ui == 0:
                U = np.frombuffer(buf, dtype="<f4", count=vcount * 2, offset=r.pos).reshape(vcount, 2).copy()
                U[:, 1] = 1.0 - U[:, 1]
            r.pos += vcount * 8
        if U is None:
            U = np.zeros((vcount, 2), dtype=np.float32)

        if bdata_count > 0:
            r.pos += vcount * bdata_count * 2  # bone indices <h
            r.pos += vcount * bdata_count * 4  # bone weights <f

        r.pos += vcount * 16 * 2  # color1 + color2 <ffff

        T = np.frombuffer(buf, dtype="<u4", count=icount * 3, offset=r.pos).reshape(icount, 3).astype(np.int64)
        r.pos += icount * 12

        if vcount > 0 and icount > 0:
            meshes.append((mat_key, P, N, U, T))

    return mat_path, meshes


def convert_owmap(owmap_path, dst):
    _, placements = read_owmap(owmap_path)
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    mat_file_cache = {}
    tex_cache = {}
    gltf_mat_cache = {}
    mdl_cache = {}
    gltf_mesh_cache = {}

    def get_gltf_mat(tex_path, mask_path, is_alpha):
        tguid = os.path.basename(tex_path).lower() if tex_path else ""
        mguid = os.path.basename(mask_path).lower() if mask_path else ""
        key = (tguid, mguid, bool(is_alpha))
        if key in gltf_mat_cache:
            return gltf_mat_cache[key]
        stem = os.path.splitext(tguid)[0] if tguid else "untextured"
        mat = {"name": stem, "doubleSided": True,
               "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        if tex_path and os.path.isfile(tex_path):
            tcache_key = (tguid, mguid)
            if tcache_key not in tex_cache:
                try:
                    im = Image.open(tex_path).convert("RGBA")
                    if mask_path and os.path.isfile(mask_path):
                        mim = Image.open(mask_path).convert("L")
                        if mim.size != im.size:
                            # Resize albedo up if it's a tiny 4x4 constant color, or resize mask to match
                            if im.size[0] < mim.size[0] or im.size[1] < mim.size[1]:
                                im = im.resize(mim.size, Image.BILINEAR)
                            else:
                                mim = mim.resize(im.size, Image.BILINEAR)
                        im.putalpha(mim)
                    has_a = (is_alpha or bool(mask_path)) and bool((np.asarray(im)[..., 3] < 250).any())
                    tex_cache[tcache_key] = (g.image(im, stem, has_a), has_a)
                except Exception:
                    tex_cache[tcache_key] = (None, False)
            t_i, has_a = tex_cache[tcache_key]
            if t_i is not None:
                mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": t_i}
                if has_a:
                    mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        if "baseColorTexture" not in mat["pbrMetallicRoughness"]:
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.65, 0.65, 0.65, 1.0]
        g.j["materials"].append(mat)
        gltf_mat_cache[key] = len(g.j["materials"]) - 1
        return gltf_mat_cache[key]

    total_tris = 0
    total_inst = 0
    spot_pts = []

    for raw_mpath, mat_map in placements.items():
        mpath = raw_mpath
        ent_look = None
        if mpath.lower().endswith(".owentity"):
            mpath, ent_look = resolve_owentity(mpath)
        if not mpath or not mpath.lower().endswith(".owmdl"):
            continue
        if mpath not in mdl_cache:
            try:
                mdl_cache[mpath] = read_owmdl(mpath)
            except Exception:
                mdl_cache[mpath] = (None, [])
        def_mat, submeshes = mdl_cache[mpath]
        if not submeshes:
            continue

        for raw_matpath, recs in mat_map.items():
            look_path = raw_matpath or ent_look or def_mat
            mesh_key = (mpath, look_path or "")
            if mesh_key not in gltf_mesh_cache:
                look = read_owmat_file(look_path, mat_file_cache) if look_path else {}
                if not isinstance(look, dict):
                    look = {}
                prims = []
                mt = 0
                for mk, P, N, U, T in submeshes:
                    tpath, mpath_a, is_a = look.get(mk, (None, None, False))
                    if tpath == "SKIP":
                        continue
                    gmi = get_gltf_mat(tpath, mpath_a, is_a)
                    nlen = np.linalg.norm(N, axis=1, keepdims=True)
                    N_ok = np.where(nlen > 1e-6, N / np.maximum(nlen, 1e-6), np.array([0.0, 1.0, 0.0]))
                    prims.append(g.primitive(P, N_ok, U, T, gmi))
                    mt += len(T)
                if prims:
                    mname = os.path.splitext(os.path.basename(mpath))[0]
                    gltf_mesh_cache[mesh_key] = (g.add_mesh(mname, prims), mt)
                else:
                    gltf_mesh_cache[mesh_key] = (None, 0)

            mi, mt = gltf_mesh_cache[mesh_key]
            if mi is None:
                continue
            for pos, scl, rot in recs:
                q = np.array(rot, dtype=np.float64)
                ql = float(np.linalg.norm(q))
                if ql < 1e-6:
                    q = [0.0, 0.0, 0.0, 1.0]
                else:
                    q = [round(float(x / ql), 6) for x in q]
                g.add_node({
                    "mesh": mi,
                    "translation": [round(float(x), 4) for x in pos],
                    "rotation": q,
                    "scale": [round(float(x), 4) for x in scl],
                })
                total_tris += mt
                total_inst += 1
                if max(abs(pos[0]), abs(pos[1]), abs(pos[2])) < 300.0:
                    spot_pts.append(pos)

    g.write(dst)
    print(f"{dst}: {len(gltf_mesh_cache)} unique meshes, {total_inst:,} instances, {total_tris:,} tris, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if not spot_pts:
        return [0.0, 0.0, 0.0]
    P = np.array(spot_pts, dtype=np.float64)
    med = np.median(P, 0)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - med, axis=1))]]


def find_owmap(folder_name, preferred_substrs):
    base = os.path.join(OW_MAPS_ROOT, folder_name)
    cands = []
    for dp, _, fs in os.walk(base):
        for fn in fs:
            if fn.lower().endswith(".owmap"):
                cands.append(os.path.join(dp, fn))
    for sub in preferred_substrs:
        for c in cands:
            if os.path.basename(c).lower() == sub.lower():
                return c
    for sub in preferred_substrs:
        for c in cands:
            if sub.lower() in os.path.basename(c).lower():
                return c
    return cands[0] if cands else None


if __name__ == "__main__":
    targets = [
        ("King's Row", ["Night - Hybrid.owmap", "Evening - Hybrid.owmap", "Overcast - Hybrid.owmap", "Hybrid.owmap"], "ow-kings-row.glb", "King's Row"),
        ("Hanamura", ["Evening - Assault.owmap", "Assault.owmap"], "ow-hanamura.glb", "Hanamura"),
        ("Ilios", ["Morning - Control.owmap", "Evening - Control.owmap", "Control.owmap"], "ow-ilios.glb", "Ilios"),
        ("Eichenwalde", ["Morning - Hybrid.owmap", "Evening - Hybrid.owmap", "Hybrid.owmap"], "ow-eichenwalde.glb", "Eichenwalde"),
        ("Lijiang Tower", ["Night - Control.owmap", "Dawn - Control.owmap", "Control.owmap"], "ow-lijiang-tower.glb", "Lijiang Tower"),
        ("Route 66", ["Morning - Escort.owmap", "Overcast - Escort.owmap", "Escort.owmap"], "ow-route-66.glb", "Route 66"),
        ("Dorado", ["Night - Escort.owmap", "Evening - Escort.owmap", "Escort.owmap"], "ow-dorado.glb", "Dorado"),
        ("Hollywood", ["Morning - Hybrid.owmap", "Sunset - Hybrid.owmap", "Hybrid.owmap"], "ow-hollywood.glb", "Hollywood"),
        ("Watchpoint_ Gibraltar", ["Morning - Escort.owmap", "Evening - Escort.owmap", "Escort.owmap"], "ow-gibraltar.glb", "Watchpoint: Gibraltar"),
        ("Temple of Anubis", ["A03A - Assault.owmap", "Assault.owmap"], "ow-temple-of-anubis.glb", "Temple of Anubis"),
    ]
    for folder, prefs, fname, name in targets:
        owmap = find_owmap(folder, prefs)
        if not owmap:
            print(f"MISSING owmap for {name}")
            continue
        dst = os.path.join(ROOT, "site", "placer-models", fname)
        print(f"=== Overwatch — {name} ({os.path.basename(owmap)}) ===")
        try:
            spot = convert_owmap(owmap, dst)
            index_add(fname, name, "Overwatch", f"Overwatch/{folder}", spot=spot, scale=1)
        except Exception as e:
            import traceback
            traceback.print_exc()
            print(f"  ERROR {name}: {e}")
