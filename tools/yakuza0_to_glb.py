"""Convert Yakuza 0 stage PAR archives (arcmn + texcmn) into placer .glbs using yk_gmd_io + source_to_glb.GLB.

Run with Blender's Python (which has mathutils built in) or any Python with mathutils + PIL + numpy:
    "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe" -b --python tools/yakuza0_to_glb.py
"""
import io, os, struct, sys, zlib
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
sys.path.insert(0, os.path.join(ROOT, "tools", "yk_gmd_io"))

from source_to_glb import GLB, index_add, smooth_normals
from yk_gmd_blender.gmdlib.io import read_gmd_structures, read_abstract_scene_from_filedata_object
from yk_gmd_blender.gmdlib.converters.common.to_abstract import FileImportMode, VertexImportMode
from yk_gmd_blender.gmdlib.errors.error_reporter import LenientErrorReporter

Y0_STAGE = r"F:\SteamLibrary\steamapps\common\Yakuza 0\media\data\stage\w64"


def decompress_sllz(data):
    if data[:4] != b"SLLZ":
        return data
    endian = ">" if data[4] == 1 else "<"
    ver = data[5]
    hdr_sz = struct.unpack_from(endian + "H", data, 6)[0]
    uncomp_sz, comp_sz = struct.unpack_from(endian + "II", data, 8)
    if ver == 2:
        out = bytearray()
        o = hdr_sz
        while len(out) < uncomp_sz and o < comp_sz:
            chunk_hdr = struct.unpack_from(">I", data, o)[0]
            chunk_sz = chunk_hdr & 0x00FFFFFF
            is_uncomp = bool(chunk_hdr & 0x80000000)
            o += 4
            if is_uncomp:
                out.extend(data[o:o + chunk_sz])
            else:
                out.extend(zlib.decompress(data[o:o + chunk_sz]))
            o += chunk_sz
        return bytes(out[:uncomp_sz])
    out = bytearray(uncomp_sz)
    src = hdr_sz
    dst = 0
    flag = data[src]; src += 1
    flag_count = 8
    while dst < uncomp_sz:
        is_copy = (flag & 0x80) == 0x80
        flag = (flag << 1) & 0xFF
        flag_count -= 1
        if flag_count == 0:
            flag = data[src]; src += 1
            flag_count = 8
        if is_copy:
            copy_flags = data[src] | (data[src + 1] << 8)
            src += 2
            copy_dist = 1 + (copy_flags >> 4)
            copy_count = 3 + (copy_flags & 0xF)
            for _ in range(copy_count):
                out[dst] = out[dst - copy_dist]
                dst += 1
        else:
            out[dst] = data[src]
            src += 1
            dst += 1
    return bytes(out)


def read_parc(path):
    if not os.path.isfile(path):
        return {}
    d = open(path, "rb").read()
    if d[:4] != b"PARC":
        return {}
    fc, foff, filc, filoff = struct.unpack_from(">IIII", d, 16)
    names = [d[32 + i * 64:32 + (i + 1) * 64].split(b"\0")[0].decode("latin-1", "replace") for i in range(fc + filc)]
    out = {}
    for i in range(filc):
        comp_flag, u, c, off = struct.unpack_from(">IIII", d, filoff + i * 32)
        nm = names[fc + i].lower()
        out[nm] = (d, off, c)
    return out


def get_parc_bytes(entry):
    d, off, c = entry
    return decompress_sllz(d[off:off + c])


def convert_stage(stage_id, dst):
    sdir = os.path.join(Y0_STAGE, stage_id)
    if not os.path.isdir(sdir):
        raise RuntimeError(f"Stage folder not found: {sdir}")

    # Collect .par files under this stage folder; if time-of-day variants exist (day/eve/ngt/spe), pick night (ngt) + all
    # If multiple area branches exist (e.g. ar001 + ar002 in st_k_clubsega), keep only arcmn + ar001 to avoid overlapping rooms.
    import re
    all_pars = []
    for dp, _, fs in os.walk(sdir):
        rel = os.path.relpath(dp, sdir).lower()
        if re.search(r'(^|[\\/])ar00[2-9]', rel):
            continue
        for fn in sorted(fs):
            if fn.lower().endswith(".par"):
                all_pars.append((dp, fn))
    has_ngt = any("_ngt" in fn.lower() for _, fn in all_pars)
    raw_gmds = {}
    textures = {}
    for dp, fn in all_pars:
        fl = fn.lower()
        if has_ngt and any(t in fl for t in ("_day", "_eve", "_spe")):
            continue
        entries = read_parc(os.path.join(dp, fn))
        for k, v in entries.items():
            if k.endswith(".gmd"):
                # Skip low-LOD / shadow / reflection / mirror / far-LOD / scenario-override / off-state duplicates
                if any(tag in k for tag in ("[s]", "[m]", "[r]", "_shd", "_col", "_hit", "_far", "_lod", "_lsoff", "_ploff", "_anm")):
                    continue
                # _scn### are alternate scenario/cutscene/skin states (e.g. cabaret black/orange/pink skins, broken floors)
                # that overlap with the default (_scx### / base) meshes and cause z-fighting/flickering.
                if re.search(r"_scn\d+", k):
                    continue
                raw_gmds.setdefault(k, v)
            elif k.endswith(".dds"):
                stem = os.path.splitext(k)[0]
                textures.setdefault(stem, v)

    # Deduplicate _btl / _aut / _adv_btl variants when a base or _adv sibling exists
    gmds = {}
    for k, v in sorted(raw_gmds.items()):
        base = re.sub(r"(_adv_btl|_adv_aut|_btl|_aut)\.gmd$", ".gmd", k)
        adv = re.sub(r"(_adv_btl|_adv_aut|_btl|_aut)\.gmd$", "_adv.gmd", k)
        if k != base and (base in raw_gmds or adv in raw_gmds):
            continue
        if k.endswith("_btl.gmd") and k.replace("_btl.gmd", "_adv_aut.gmd") in raw_gmds:
            continue
        gmds[k] = v

    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    tex_cache = {}
    mat_cache = {}
    batches = {}
    class _QuietER(LenientErrorReporter):
        def debug(self, category, msg): pass
        def info(self, msg): pass
    er = _QuietER()

    def get_mat(tex_name):
        key = (tex_name or "").lower()
        if key in mat_cache:
            return mat_cache[key]
        mat = {"name": key or "untextured", "doubleSided": True,
               "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        if key and key in textures:
            if key not in tex_cache:
                try:
                    raw_dds = get_parc_bytes(textures[key])
                    im = Image.open(io.BytesIO(raw_dds)).convert("RGBA")
                    has_a = key.endswith(("_da", "_a")) and bool((np.asarray(im)[..., 3] < 250).any())
                    tex_cache[key] = (g.image(im, key, has_a), has_a)
                except Exception:
                    tex_cache[key] = (None, False)
            t_i, has_a = tex_cache[key]
            if t_i is not None:
                mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": t_i}
                if has_a:
                    mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        if "baseColorTexture" not in mat["pbrMetallicRoughness"]:
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.6, 0.6, 0.6, 1.0]
        g.j["materials"].append(mat)
        mat_cache[key] = len(g.j["materials"]) - 1
        return mat_cache[key]

    for gname, entry in sorted(gmds.items()):
        try:
            raw = get_parc_bytes(entry)
            ver_props, header, file_data = read_gmd_structures(raw, er)
            scene = read_abstract_scene_from_filedata_object(
                ver_props, FileImportMode.UNSKINNED, VertexImportMode.IMPORT_VERTICES, file_data, er
            )
        except Exception as e:
            print(f"    skip {gname}: {e}")
            continue

        world_mats = {}
        for nid, node in scene.overall_hierarchy.depth_first_iterate():
            M_loc = np.array(node.matrix, dtype=np.float64)
            par = getattr(node, "parent", None)
            if par is not None and id(par) in world_mats:
                M = world_mats[id(par)] @ M_loc
            else:
                M = M_loc
            world_mats[id(node)] = M
            if not hasattr(node, "mesh_list") or not node.mesh_list:
                continue
            for mesh in node.mesh_list:
                vdata = mesh.vertices_data
                if vdata.pos is None or len(vdata.pos) == 0 or not len(mesh.triangles.triangle_list):
                    continue
                P = np.asarray(vdata.pos, dtype=np.float64)[:, :3]
                Pw = (np.c_[P, np.ones(len(P))] @ M.T)[:, :3]
                if vdata.uvs and len(vdata.uvs) > 0 and len(vdata.uvs[0]) == len(P):
                    U = np.asarray(vdata.uvs[0], dtype=np.float32)[:, :2]
                else:
                    U = np.zeros((len(P), 2), dtype=np.float32)
                T = np.asarray(mesh.triangles.triangle_list, dtype=np.int64).reshape(-1, 3)
                if not len(T):
                    continue
                tname = mesh.attribute_set.texture_diffuse
                gmi = get_mat(tname)
                batches.setdefault(gmi, []).append((Pw, U, T))

    total = 0
    allp = []
    for gmi, items in batches.items():
        P = np.concatenate([x[0] for x in items])
        U = np.concatenate([x[1] for x in items])
        offs = np.cumsum([0] + [len(x[0]) for x in items[:-1]])
        T = np.concatenate([x[2] + o for x, o in zip(items, offs)])
        nm = g.j["materials"][gmi]["name"]
        g.add_node({"name": nm, "mesh": g.add_mesh(nm, [g.primitive(P, smooth_normals(P, T), U, T, gmi)])})
        total += len(T)
        allp.append(P)

    g.write(dst)
    print(f"{dst}: {len(gmds)} GMDs, {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if not allp:
        return [0.0, 0.0, 0.0]
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


if __name__ == "__main__":
    targets = [
        ("st_k_maharaja", "y0-maharaja-kamurocho.glb", "Maharaja Disco (Kamurocho)"),
        ("st_o_maharaja", "y0-maharaja-sotenbori.glb", "Maharaja Disco (Sotenbori)"),
        ("st_o_grand", "y0-cabaret-grand.glb", "Cabaret Grand"),
        ("st_o_caba", "y0-club-sunshine.glb", "Club Sunshine"),
        ("st_k_serena", "y0-serena.glb", "Serena"),
        ("st_k_batting", "y0-batting-center.glb", "Yoshida Batting Center"),
        ("st_tojo_niwa", "y0-tojo-hq-courtyard.glb", "Tojo Clan HQ Courtyard"),
        ("st_cruise", "y0-cruise-ship.glb", "Nikkai Cruise Ship"),
        ("st_k_karaoke", "y0-karaoke-box.glb", "Karaoke Box"),
        ("st_k_clubsega", "y0-club-sega.glb", "Club SEGA Arcade"),
    ]
    for sid, fname, name in targets:
        dst = os.path.join(ROOT, "site", "placer-models", fname)
        print(f"=== Yakuza 0 — {name} ({sid}) ===")
        try:
            spot = convert_stage(sid, dst)
            index_add(fname, name, "Yakuza 0", f"Yakuza 0/media/data/stage/w64/{sid}", spot=spot, scale=1)
        except Exception as e:
            print(f"  ERROR {name}: {e}")
