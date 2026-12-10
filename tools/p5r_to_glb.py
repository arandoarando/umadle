"""Extract Persona 5 Royal field .gfs models from BASE.CPK and convert them to placer .glbs via GfsExport.exe."""
import json, os, shutil, struct, subprocess, sys, tempfile
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from p4g_to_glb import CPK
from source_to_glb import GLB, index_add, smooth_normals

EXE = os.path.join(os.path.dirname(__file__), "gfs_export", "bin", "Release", "net10.0-windows", "GfsExport.exe")
CPK_PATH = r"F:\SteamLibrary\steamapps\common\P5R\CPK\BASE.CPK"


def pack_meshes_bin(tmp, dst):
    mats_info = json.load(open(os.path.join(tmp, "materials.json"), encoding="utf-8"))
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    tex_dir = os.path.join(tmp, "textures")
    tex_cache = {}
    mat_idx_map = {}

    def get_mat(mi):
        if mi in mat_idx_map:
            return mat_idx_map[mi]
        info = mats_info[mi]
        mat = {"name": info["name"] or f"mat_{mi}", "doubleSided": True,
               "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        tf = info.get("tex")
        if tf:
            if tf not in tex_cache:
                try:
                    im = Image.open(os.path.join(tex_dir, tf)).convert("RGBA")
                    has_a = info.get("alpha") != "opaque" and bool((np.asarray(im)[..., 3] < 250).any())
                    tex_cache[tf] = (g.image(im, tf[:-4], has_a), has_a)
                except Exception:
                    tex_cache[tf] = (None, False)
            t_i, has_a = tex_cache[tf]
            if t_i is not None:
                mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": t_i}
                if has_a:
                    mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        if "baseColorTexture" not in mat["pbrMetallicRoughness"]:
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.6, 0.6, 0.6, 1.0]
        g.j["materials"].append(mat)
        mat_idx_map[mi] = len(g.j["materials"]) - 1
        return mat_idx_map[mi]

    raw = open(os.path.join(tmp, "meshes.bin"), "rb").read()
    o = 0
    nbatches = struct.unpack_from("<i", raw, o)[0]; o += 4
    total = 0
    allp = []
    for _ in range(nbatches):
        mi, nv, ni = struct.unpack_from("<iii", raw, o); o += 12
        P = np.frombuffer(raw, "<f4", count=nv * 3, offset=o).reshape(nv, 3).astype(np.float64); o += nv * 12
        U = np.frombuffer(raw, "<f4", count=nv * 2, offset=o).reshape(nv, 2).copy(); o += nv * 8
        T = np.frombuffer(raw, "<u4", count=ni, offset=o).reshape(-1, 3).astype(np.int64); o += ni * 4
        if not len(T):
            continue
        gmi = get_mat(mi)
        nm = g.j["materials"][gmi]["name"]
        g.add_node({"name": nm, "mesh": g.add_mesh(nm, [g.primitive(P, smooth_normals(P, T), U, T, gmi)])})
        total += len(T)
        allp.append(P)

    g.write(dst)
    print(f"{dst}: {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if not allp:
        return [0.0, 0.0, 0.0]
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


def convert_field(cpk, prefix, dst):
    keys = sorted(k for k in cpk.entries if k.startswith(f"model/field_tex/{prefix}_") and k.endswith(".gfs"))
    if not keys:
        raise RuntimeError(f"No GFS files found for {prefix}")
    tmp = tempfile.mkdtemp(prefix="p5r_")
    try:
        gfs_paths = []
        for k in keys:
            p = os.path.join(tmp, os.path.basename(k))
            open(p, "wb").write(cpk.read(k))
            gfs_paths.append(p)
        out_dir = os.path.join(tmp, "out")
        r = subprocess.run([EXE, out_dir] + gfs_paths, capture_output=True, text=True)
        if r.stdout:
            print(r.stdout.strip())
        if r.returncode != 0:
            raise RuntimeError(f"GfsExport failed ({r.returncode}): {r.stderr}")
        return pack_meshes_bin(out_dir, dst)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    cpk = CPK(CPK_PATH)
    targets = [
        ("f003_002", "p5r-cafe-leblanc.glb", "Cafe Leblanc"),
        ("f009_002", "p5r-yongen-jaya.glb", "Yongen-Jaya"),
        ("f001_001", "p5r-shibuya-station.glb", "Shibuya Station Square"),
        ("f001_003", "p5r-shibuya-central.glb", "Shibuya Central Street"),
        ("f002_001", "p5r-shujin-academy.glb", "Shujin Academy"),
        ("f010_003", "p5r-velvet-room.glb", "Velvet Room"),
        ("f051_010", "p5r-kamoshida-castle.glb", "Kamoshida's Castle"),
        ("f054_010", "p5r-futaba-pyramid.glb", "Futaba's Pyramid"),
        ("f056_010", "p5r-sae-casino.glb", "Sae's Casino"),
        ("f062_010", "p5r-maruki-palace.glb", "Maruki's Palace"),
    ]
    for pref, fname, name in targets:
        dst = os.path.join("site", "placer-models", fname)
        print(f"=== Persona 5 Royal — {name} ({pref}) ===")
        try:
            spot = convert_field(cpk, pref, dst)
            index_add(fname, name, "Persona 5 Royal", f"{CPK_PATH.replace(chr(92), '/')} -> model/field_tex/{pref}_*.gfs", spot=spot, scale=1)
        except Exception as e:
            print(f"  ERROR {name}: {e}")
