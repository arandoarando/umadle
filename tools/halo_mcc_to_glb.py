"""Convert Halo 3 / Halo: Reach MCC .map files into placer .glbs using tools/halo_mcc_export + source_to_glb.GLB.

    python tools/halo_mcc_to_glb.py <map.map> <out.glb> [bsp_index]
"""
import json, os, shutil, struct, subprocess, sys, tempfile
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals

EXE = os.path.join(os.path.dirname(__file__), "halo_mcc_export", "bin", "Release", "net10.0-windows", "HaloMccExport.exe")


def convert(map_path, dst, bsp_index=None):
    tmp = tempfile.mkdtemp(prefix="halo_mcc_")
    try:
        cmd = [EXE, map_path, tmp]
        if bsp_index is not None:
            cmd.append(str(bsp_index))
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.stdout:
            print(r.stdout.strip())
        if r.returncode != 0:
            raise RuntimeError(f"HaloMccExport failed ({r.returncode}): {r.stderr}")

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
                        has_a = info.get("alpha") in ("clip", "blend", "additive", "pre_multiplied") and bool((np.asarray(im)[..., 3] < 250).any())
                        tex_cache[tf] = (g.image(im, tf[:-4], has_a), has_a)
                    except Exception:
                        tex_cache[tf] = (None, False)
                t_i, has_a = tex_cache[tf]
                if t_i is not None:
                    mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": t_i}
                    if has_a:
                        if info.get("alpha") == "clip":
                            mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
                        else:
                            mat["alphaMode"] = "BLEND"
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
            # Apply material tiling
            tx, ty = mats_info[mi].get("tiling", [1.0, 1.0])
            if tx != 1.0: U[:, 0] *= tx
            if ty != 1.0: U[:, 1] *= ty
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
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    convert(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else None)
