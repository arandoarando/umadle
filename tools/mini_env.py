"""Converts one of the game's mini stages (3d/env/mini/<id>, read through UmaViewer's index) into a placer
model, site/placer-models/<id>.glb, for tools/glb_stage.py to build into a backdrop.

    tools/.venv/Scripts/python tools/mini_env.py mini10003 [--set 112]

The game draws these stages unlit (Gallop/3D/Bg/LightmapColor(Alpha)Fog with no lightmap: the texture
as it is, times a white _MulColor0), the trees, fences and buildings as cut-out cards, under the shared
mini sky (mini00000). Each stage has a texture set per season and time of day (the env param's
SwapTextures): 1-5 the season, x12 day, x14 evening (the base's stage-lit colours). The club lobby is drawn
with the x14 base (its navy front edge, cream floor and muted teal arch match the game), so 114 is the
default. The vertex colours (doubled by the shader) carry the soft shadows on the ground.
Materials keep the game's names with the set's texture; the cut-out ones are alphaMode MASK. The sky is
the node "skydome". Prints the stage's floor centre in placer (Blender) axes for Maps/<id>/stage.json.
"""
import argparse, io, json, sys
from pathlib import Path

import numpy as np
import UnityPy
from scipy.spatial.transform import Rotation
from UnityPy.helpers.MeshHelper import MeshHandler

sys.path.insert(0, str(Path(__file__).parent))
import umadb
from ds1_stage import GLB

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "placer-models"


def env_param(gid, tex_set):
    env = UnityPy.load(umadb.bundle(f"3d/envparam/mini/ast_prm_mini_{gid[4:]}_00000_{tex_set}"))
    return next(o.read_typetree() for o in env.objects if o.type.name == "MonoBehaviour")


def texture(name):
    env = UnityPy.load(umadb.bundle(name))
    return next(o.read().image for o in env.objects if o.type.name == "Texture2D")


def meshes(prefab, materials):
    """(object name, material names, glTF-space vertices, uvs, triangles per submesh) for each drawn mesh."""
    m = umadb.meta()
    env = UnityPy.load(umadb.bundle(prefab), *[umadb.bundle(x) for x in materials if x in m])
    objs = {o.path_id: o for o in env.objects}
    kinds = ("Transform", "GameObject", "MeshFilter", "MeshRenderer")
    tr = {pid: o.read_typetree() for pid, o in objs.items() if o.type.name in kinds}
    transform_of = {t["m_GameObject"]["m_PathID"]: pid for pid, t in tr.items() if objs[pid].type.name == "Transform"}
    parent = {pid: t["m_Father"]["m_PathID"] for pid, t in tr.items() if objs[pid].type.name == "Transform"}
    active = {pid: t.get("m_IsActive", 1) for pid, t in tr.items() if objs[pid].type.name == "GameObject"}

    def local(pid):
        t = tr[pid]
        p, q, s = t["m_LocalPosition"], t["m_LocalRotation"], t["m_LocalScale"]
        M = np.eye(4)
        M[:3, :3] = Rotation.from_quat([q["x"], q["y"], q["z"], q["w"]]).as_matrix() * [s["x"], s["y"], s["z"]]
        M[:3, 3] = [p["x"], p["y"], p["z"]]
        return M

    def world(pid):
        M, on = local(pid), active.get(tr[pid]["m_GameObject"]["m_PathID"], 1)
        while parent.get(pid) in tr:
            pid = parent[pid]
            M = local(pid) @ M
            on = on and active.get(tr[pid]["m_GameObject"]["m_PathID"], 1)
        return M, on

    mesh_of = {t["m_GameObject"]["m_PathID"]: t["m_Mesh"]["m_PathID"] for pid, t in tr.items() if objs[pid].type.name == "MeshFilter"}
    for pid, r in tr.items():
        if objs[pid].type.name != "MeshRenderer" or not r.get("m_Enabled", 1): continue
        go = r["m_GameObject"]["m_PathID"]
        if objs.get(mesh_of.get(go)) is None: continue
        W, on = world(transform_of[go])
        if not on: continue
        mats = []
        for mm in objs[pid].read().m_Materials:
            try: mats.append(mm.read().m_Name)
            except Exception: mats.append(None)
        # UnityPy's OBJ export: x negated (and the winding turned to match), v up.
        verts, uvs, subs = [], [], []
        mesh = objs[mesh_of[go]].read()
        handler = MeshHandler(mesh)
        handler.process()
        for line in mesh.export().splitlines():
            p = line.split()
            if not p: continue
            if p[0] == "v": verts.append([float(x) for x in p[1:4]])
            elif p[0] == "vt": uvs.append([float(x) for x in p[1:3]])
            elif p[0] == "g":
                if not subs or subs[-1]: subs.append([])
            elif p[0] == "f":
                if not subs: subs.append([])
                subs[-1].append([int(x.split("/")[0]) - 1 for x in p[1:4]])
        V = np.array(verts) * [-1, 1, 1]  # back to Unity's space
        V = (np.c_[V, np.ones(len(V))] @ W.T)[:, :3] * [-1, 1, 1]  # placed, then glTF's (x mirrored)
        UV = np.array(uvs) if uvs else np.zeros((len(V), 2))
        # Vertex colours: the shader doubles them (128 is as the texture is; the ground's darker ones are
        # the soft shadows under things).
        C = np.array(handler.m_Colors, np.float64).reshape(-1, 4) if handler.m_Colors else np.full((len(V), 4), 128.0)
        if C.max() > 1: C /= 255
        C = np.clip(C * [2, 2, 2, 1], 0, 1)
        yield tr[go]["m_Name"], mats, V, UV * [1, -1] + [0, 1], C, [np.array(s, np.int64) for s in subs if s]


def build(gid, tex_set="114"):
    m = umadb.meta()
    prm = env_param(gid, tex_set)
    swaps = {s["textureName"].rsplit("_", 1)[-1]: s["textureName"] for s in prm["SwapTextures"]}  # base00 / alpha00 / sky00 -> this set's
    glb = GLB()
    glb.j["asset"]["generator"] = "uma3d mini_env"
    glb.j["extensionsUsed"] = ["EXT_texture_webp"]
    glb.j["extensionsRequired"] = ["EXT_texture_webp"]
    glb.j["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}]
    root = {"name": gid, "children": []}
    glb.j["nodes"].append(root)
    glb.j["scenes"][0]["nodes"].append(0)
    mat_index, tex_index = {}, {}

    def material(name, folder):
        if name in mat_index: return mat_index[name]
        kind = name.rsplit("_", 1)[-1]  # base00, alpha00, sky00
        tex_name = swaps.get(kind)
        tex_path = next((n for n in m if n.startswith(f"3d/env/mini/{folder}/") and n.endswith(tex_name)), None) if tex_name else None
        mat = {"name": name, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
               "extensions": {"KHR_materials_unlit": {}}}
        if tex_path:
            if tex_path not in tex_index:
                im = texture(tex_path)
                tex_index[tex_path] = glb.image(im.convert("RGBA" if kind.startswith("alpha") else "RGB"), tex_name)
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": tex_index[tex_path]}
        if kind.startswith("alpha"):
            mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        glb.j["materials"].append(mat)
        mat_index[name] = len(glb.j["materials"]) - 1
        return mat_index[name]

    def add(prefab, folder, parent):
        mats = [n for n in m if n.startswith(f"sourceresources/3d/env/mini/{folder}/")]
        for obj, names, V, UV, C, subs in meshes(prefab, mats):
            prims = []
            for i, tris in enumerate(subs):
                if i >= len(names) or not names[i]: continue
                prims.append({"attributes": {"POSITION": glb.accessor(V.astype(np.float32), "VEC3", minmax=(V.min(0).tolist(), V.max(0).tolist())),
                                             "TEXCOORD_0": glb.accessor(UV.astype(np.float32), "VEC2"),
                                             "COLOR_0": glb.accessor(C.astype(np.float32), "VEC4")},
                              "indices": glb.accessor(tris.astype(np.uint32).ravel(), "SCALAR", 34963),
                              "material": material(names[i], folder)})
            if not prims: continue
            glb.j["meshes"].append({"name": obj, "primitives": prims})
            glb.j["nodes"].append({"name": obj, "mesh": len(glb.j["meshes"]) - 1})
            parent["children"].append(len(glb.j["nodes"]) - 1)
            yield obj, V

    floor = None
    for prefab in sorted(n for n in m if n.startswith(f"3d/env/mini/{gid}/") and "/pfb_" in n):
        for obj, V in add(prefab, gid, root):
            print(f"  {obj}: {len(V)} vertices, x {V[:, 0].min():.1f}..{V[:, 0].max():.1f}, y {V[:, 1].min():.1f}..{V[:, 1].max():.1f}, z {V[:, 2].min():.1f}..{V[:, 2].max():.1f}")
    if prm.get("UseSky"):
        sky = {"name": "skydome", "children": []}
        glb.j["nodes"].append(sky)
        root["children"].append(len(glb.j["nodes"]) - 1)
        for obj, V in add("3d/env/mini/mini00000/sky/pfb_env_mini00000_sky000_000", "mini00000", sky):
            print(f"  sky {obj}: radius {np.abs(V).max():.0f}")
    OUT.mkdir(parents=True, exist_ok=True)
    out = OUT / f"{gid}.glb"
    glb.j["extensionsUsed"].append("KHR_materials_unlit")
    glb.write(out)
    print(f"{out.relative_to(ROOT)}: {out.stat().st_size / 1e6:.1f} MB, texture set {tex_set}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("id")
    ap.add_argument("--set", default="114")
    a = ap.parse_args()
    build(a.id, a.set)
