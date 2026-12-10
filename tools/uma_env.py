"""Converts one of the game's 3D environments (3d/env/<kind>/<id>: set, home, mini...) into a placer model,
site/placer-models/<out>.glb, read through UmaViewer's index (tools/umadb.py).

    tools/.venv/Scripts/python tools/uma_env.py set/set10001 [--set 112] [--out uma-classroom] [--skip pattern]
    tools/.venv/Scripts/python tools/uma_env.py --list          # every 3d/env group and how much is on disk

Like tools/mini_env.py, but without the mini env params: the stage's materials either carry their own _MainTex
or are swapped at runtime to tex_env_<id>_<part>_<SET>_<kind> (SET = season 1-5, then weather/time digits:
x11/x12 day, x13/x14 evening/night). The set is picked per stage: the one given with --set if it's on disk,
else the day set with the most textures downloaded. Drawn unlit, vertex colours doubled (128 = the texture as
is, the darker ones are the baked shadows), cut-out materials (alpha*, *leaf*, *tree*...) alphaMode MASK.
Lightmaps (_LightTex on uv2) are left out; the vertex colours carry most of the shading.
Only the prefabs' _000 variants (and anything without a variant suffix) are used, so the season props aren't
stacked on top of each other. Prints a starting spot (glTF/three axes, as placer-models/index.json takes it) over the floor centre.
"""
import argparse, collections, re, sys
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
# Effects the game draws additively or as multiply decals (glows, light shafts, blinking lights, the floor
# reflections' mirrored copies, invisible walls, contact shadows): opaque in a glTF they'd be black or white slabs.
EFFECTS = re.compile(r"glow|light_?(cylinder|circle|beam|shaft|cone)|blinklight|(^|/)ray|mirror|hidden|shadow|effect|particle", re.I)
CUTOUT = re.compile(r"alpha|leaf|tree|plant|grass\d|fence|cloth|flag|_ivy|hair", re.I)
# The fountain basin uses vertex alpha and a tint. Its falling water and ripples add light.
FOUNTAIN_BLEND = {"mtl_env_set20055_main000_000_watersurface00": 2,
                  "mtl_env_set20055_main000_000_waterfall00": 4}


def on_disk(name):
    m = umadb.meta()
    return name in m and (umadb.GAME / "dat" / m[name][0][:2] / m[name][0]).exists()


def load(name):
    """The bundle with its (downloaded) dependencies, so materials and textures resolve."""
    seen, todo = set(), list(umadb.deps(name))
    while todo:  # materials depend on their textures in turn
        d = todo.pop()
        if d in seen or not on_disk(d): continue
        seen.add(d)
        todo += umadb.deps(d)
    return UnityPy.load(umadb.bundle(name), *[umadb.bundle(d) for d in sorted(seen)])


def meshes(prefab, skip=None):
    """(object name, [(material name, material typetree, material object)], glTF-space vertices, uvs, colours,
    triangles per submesh) for each drawn mesh of the prefab."""
    env = load(prefab)
    objs = {o.path_id: o for o in env.objects}
    kinds = ("Transform", "GameObject", "MeshFilter", "MeshRenderer")
    tr = {pid: o.read_typetree() for pid, o in objs.items() if o.type.name in kinds}
    transform_of = {t["m_GameObject"]["m_PathID"]: pid for pid, t in tr.items() if objs[pid].type.name == "Transform"}
    parent = {pid: t["m_Father"]["m_PathID"] for pid, t in tr.items() if objs[pid].type.name == "Transform"}
    go_name = {pid: t["m_Name"] for pid, t in tr.items() if objs[pid].type.name == "GameObject"}
    active = {pid: t.get("m_IsActive", 1) for pid, t in tr.items() if objs[pid].type.name == "GameObject"}

    def local(pid):
        t = tr[pid]
        p, q, s = t["m_LocalPosition"], t["m_LocalRotation"], t["m_LocalScale"]
        M = np.eye(4)
        M[:3, :3] = Rotation.from_quat([q["x"], q["y"], q["z"], q["w"]]).as_matrix() * [s["x"], s["y"], s["z"]]
        M[:3, 3] = [p["x"], p["y"], p["z"]]
        return M

    def world(pid):
        go = tr[pid]["m_GameObject"]["m_PathID"]
        M, on, path = local(pid), active.get(go, 1), [go_name.get(go, "")]
        while parent.get(pid) in tr:
            pid = parent[pid]
            go = tr[pid]["m_GameObject"]["m_PathID"]
            M = local(pid) @ M
            on = on and active.get(go, 1)
            path.append(go_name.get(go, ""))
        return M, on, "/".join(reversed(path))

    mesh_of = {t["m_GameObject"]["m_PathID"]: t["m_Mesh"]["m_PathID"] for pid, t in tr.items() if objs[pid].type.name == "MeshFilter"}
    for pid, r in tr.items():
        if objs[pid].type.name != "MeshRenderer" or not r.get("m_Enabled", 1): continue
        go = r["m_GameObject"]["m_PathID"]
        if objs.get(mesh_of.get(go)) is None: continue
        W, on, path = world(transform_of[go])
        if not on or EFFECTS.search(path) or (skip and re.search(skip, path, re.I)): continue
        mats = []
        for mm in objs[pid].read().m_Materials:
            try:
                tt = mm.read_typetree()
                mats.append((tt["m_Name"], tt, mm))
            except Exception:
                mats.append(None)
        verts, uvs, subs = [], [], []
        try:
            mesh = objs[mesh_of[go]].read()
            handler = MeshHandler(mesh)
            handler.process()
            text = mesh.export()
        except Exception as e:
            print(f"  ! {path}: {e}")
            continue
        for line in text.splitlines():
            p = line.split()
            if not p: continue
            if p[0] == "v": verts.append([float(x) for x in p[1:4]])
            elif p[0] == "vt": uvs.append([float(x) for x in p[1:3]])
            elif p[0] == "g":
                if not subs or subs[-1]: subs.append([])
            elif p[0] == "f":
                if not subs: subs.append([])
                subs[-1].append([int(x.split("/")[0]) - 1 for x in p[1:4]])
        if not verts: continue
        V = np.array(verts) * [-1, 1, 1]  # back to Unity's space
        V = (np.c_[V, np.ones(len(V))] @ W.T)[:, :3] * [-1, 1, 1]  # placed, then glTF's (x mirrored)
        UV = np.array(uvs) if len(uvs) == len(V) else np.zeros((len(V), 2))
        C = np.array(handler.m_Colors, np.float64).reshape(-1, 4) if handler.m_Colors else np.full((len(V), 4), 128.0)
        if len(C) != len(V): C = np.full((len(V), 4), 128.0)
        if C.max() > 1: C /= 255
        C = np.clip(C * [2, 2, 2, 1], 0, 1)
        yield tr[go]["m_Name"], mats, V, UV * [1, -1] + [0, 1], C, [np.array(s, np.int64) for s in subs if s]


def variant(prefab):
    """pfb_env_set10001_main000_112 -> '112'; '000' is the base, None for names without one."""
    mm = re.search(r"_(\d{3})$", prefab)
    return mm.group(1) if mm else None


def pick_set(group, want=None):
    """The texture set (112, 211...) to swap in: --set if downloaded, else the day set with most textures on disk."""
    codes = collections.Counter()
    for n in umadb.find(f"3d/env/{group}/"):
        mm = re.search(r"/tex_env_\w+?_[a-z]+\d{3}_(\d{3})_[a-z]", n)
        if mm and on_disk(n): codes[mm.group(1)] += 1
    if not codes: return None
    if want and codes.get(want): return want
    pref = lambda c: (codes[c], c[1:] in ("12", "11"), c[0] == "1", c[1:] == "12")
    return max(codes, key=pref)


def build(group, tex_set=None, out=None, skip=None, variants=("000",)):
    gid = group.split("/")[-1]
    out = OUT / f"{out or gid}.glb"
    code = pick_set(group, tex_set)
    textures = {}
    for n in umadb.find(f"3d/env/{group}/"):
        if "/textures/" in n and on_disk(n): textures[n.rsplit("/", 1)[-1]] = n
    glb = GLB()
    glb.j["asset"]["generator"] = "uma3d uma_env"
    glb.j["extensionsUsed"] = ["EXT_texture_webp", "KHR_materials_unlit"]
    glb.j["extensionsRequired"] = ["EXT_texture_webp"]
    glb.j["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
    root = {"name": gid, "children": []}
    glb.j["nodes"].append(root)
    glb.j["scenes"][0]["nodes"].append(0)
    mat_index, tex_index, missing = {}, {}, set()

    def tex_for(name, tt, mat):
        # 1. the material's own texture
        try:
            for k, v in mat.read().m_SavedProperties.m_TexEnvs:
                if k == "_MainTex" and v.m_Texture.m_PathID:
                    return ("own", f"{name}_main"), v.m_Texture.read().image
        except Exception as e:
            print(f"  ! {name} _MainTex: {e}")
        # 2. the runtime swap: mtl_env_<id>_<part>_<var>_<kind> -> tex_env_<id>_<part>_<code>_<kind>
        mm = re.match(r"mtl_env_(\w+?)_([a-z]+\d{3})_\d{3}_(.+)$", name)
        if mm:
            sid, part, kind = mm.groups()
            kind = re.sub(r"_lm\d+$", "", kind)
            cands = [f"tex_env_{sid}_{part}_{code}_{kind}"] + sorted(
                (t for t in textures if t.startswith(f"tex_env_{sid}_{part}_") and t.endswith(f"_{kind}")),
                key=lambda t: (t.split("_")[-2][1:] not in ("12", "11"), t))
            for c in cands:
                if c in textures:
                    try:
                        env = UnityPy.load(umadb.bundle(textures[c]))
                        return ("swap", c), next(o.read().image for o in env.objects if o.type.name == "Texture2D")
                    except Exception:
                        pass
        return None, None

    def material(entry):
        name, tt, mat = entry
        if name in mat_index: return mat_index[name]
        cut = bool(CUTOUT.search(name))
        m = {"name": name, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
             "extensions": {"KHR_materials_unlit": {}}, "doubleSided": cut}
        key, im = tex_for(name, tt, mat)
        if im is not None:
            if key not in tex_index:
                if im.width * im.height > 2048 * 2048: im = im.resize((im.width // 2, im.height // 2))
                has_alpha = im.mode in ("RGBA", "LA") and np.asarray(im.convert("RGBA"))[..., 3].min() < 250
                tex_index[key] = (glb.image(im.convert("RGBA" if has_alpha else "RGB"), key[1]), has_alpha)
            t, has_alpha = tex_index[key]
            m["pbrMetallicRoughness"]["baseColorTexture"] = {"index": t}
            if name in FOUNTAIN_BLEND:
                color = dict(tt["m_SavedProperties"]["m_Colors"])["_MulColor0"]
                tint = [color[c] for c in "rgb"]
                # glTF factors are linear. The stage shader applies the original tint in gamma space.
                m["pbrMetallicRoughness"]["baseColorFactor"] = [
                    c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in tint
                ] + [color["a"]]
                m["alphaMode"] = "BLEND"
                m["extras"] = {"ds": {"blend": FOUNTAIN_BLEND[name], "dmc": tint}}
            elif has_alpha and (cut or "glass" not in name):
                m["alphaMode"], m["alphaCutoff"] = "MASK", 0.5
                m["doubleSided"] = True
            elif has_alpha:
                m["alphaMode"] = "BLEND"
        else:
            # Water, glass and effects are shader-only in the game (no texture): water gets a see-through
            # tint, a monitor goes dark, the rest of the texture-less effects and cut-outs are left out.
            missing.add(name)
            kind = name.rsplit("_", 1)[-1]
            if "water" in kind:
                m["pbrMetallicRoughness"]["baseColorFactor"] = [0.42, 0.66, 0.8, 0.55]
                m["alphaMode"] = "BLEND"
            elif "monitor" in kind:
                m["pbrMetallicRoughness"]["baseColorFactor"] = [0.08, 0.08, 0.1, 1]
            elif re.search(r"glass|shadow|light|effect|alpha|sky|ray|mirror", name):
                return None
            else:
                m["pbrMetallicRoughness"]["baseColorFactor"] = [0.8, 0.8, 0.8, 1]
        glb.j["materials"].append(m)
        mat_index[name] = len(glb.j["materials"]) - 1
        return mat_index[name]

    prefabs = [n for n in umadb.find(f"3d/env/{group}/") if "/pfb_" in n and on_disk(n) and variant(n) in (*variants, None)]
    lo, hi, tris_total, floor = np.full(3, np.inf), np.full(3, -np.inf), 0, []
    for prefab in prefabs:
        node = {"name": prefab.rsplit("/", 1)[-1], "children": []}
        glb.j["nodes"].append(node)
        root["children"].append(len(glb.j["nodes"]) - 1)
        try:
            items = list(meshes(prefab, skip))
        except Exception as e:
            print(f"  ! {prefab}: {e}")
            continue
        for obj, mats, V, UV, C, subs in items:
            prims = []
            for i, tris in enumerate(subs):
                if i >= len(mats) or not mats[i]: continue
                if re.search(r"shadow|effect|glow|blinklight|_ray\d*$", mats[i][0], re.I): continue
                mi = material(mats[i])
                if mi is None: continue
                prims.append({"attributes": {"POSITION": glb.accessor(V.astype(np.float32), "VEC3", minmax=(V.min(0).tolist(), V.max(0).tolist())),
                                             "TEXCOORD_0": glb.accessor(UV.astype(np.float32), "VEC2"),
                                             "COLOR_0": glb.accessor(C.astype(np.float32), "VEC4")},
                              "indices": glb.accessor(tris.astype(np.uint32).ravel(), "SCALAR", 34963), "material": mi})
                tris_total += len(tris)
            if not prims: continue
            glb.j["meshes"].append({"name": obj, "primitives": prims})
            glb.j["nodes"].append({"name": obj, "mesh": len(glb.j["meshes"]) - 1})
            node["children"].append(len(glb.j["nodes"]) - 1)
            if np.abs(V).max() < 5000:  # skydomes would swamp the bounds
                lo, hi = np.minimum(lo, V.min(0)), np.maximum(hi, V.max(0))
            if re.search(r"floor|ground|yuka|base", obj, re.I): floor.append(V)
    if not glb.j["meshes"]:
        print(f"{group}: nothing drawable")
        return None
    out.parent.mkdir(parents=True, exist_ok=True)
    glb.write(out)
    F = np.concatenate(floor) if floor else None
    c = ((F.min(0) + F.max(0)) / 2) if F is not None else (lo + hi) / 2
    fy = F[:, 1].max() if F is not None else lo[1]
    # glTF (x, y, z) -> Blender (x, -z, y)
    spot = [round(float(c[0]), 2), round(float(fy) + 1, 2), round(float(c[2]), 2)]  # glTF/three axes, 1 m up: the placer snaps it to the ground
    info = {"file": out.name, "bytes": out.stat().st_size, "triangles": tris_total, "textures": len(glb.j["images"]),
            "materials": len(glb.j["materials"]), "untextured": sorted(missing), "set": code,
            "bounds": [lo.round(1).tolist(), hi.round(1).tolist()], "spot": spot, "prefabs": len(prefabs)}
    print(f"{out}: {out.stat().st_size / 1e6:.1f} MB, {tris_total} tris, {len(glb.j['images'])} textures, set {code}, spot {spot}")
    return info


def listing():
    groups = collections.defaultdict(lambda: [0, 0, 0, 0])
    for n in umadb.meta():
        p = n.split("/")
        if n.startswith("3d/env/") and len(p) > 4 and p[2] != "cutin":
            g = groups[f"{p[2]}/{p[3]}"]
            ok = on_disk(n)
            g[0] += 1; g[1] += ok
            if "/pfb_" in n: g[2] += 1; g[3] += ok
    for k, (a, b, c, d) in sorted(groups.items()):
        print(f"{k:32} files {b}/{a}  prefabs {d}/{c}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("group", nargs="?", help="e.g. set/set10001, home/home10001, mini/mini20002")
    ap.add_argument("--set", help="texture set code, e.g. 112")
    ap.add_argument("--out", help="output name (no .glb)")
    ap.add_argument("--skip", help="regex of object paths to leave out")
    ap.add_argument("--variants", default="000", help="prefab variant suffixes to include, comma separated")
    ap.add_argument("--list", action="store_true")
    a = ap.parse_args()
    if a.list or not a.group: listing()
    else: build(a.group, a.set, a.out, a.skip, tuple(a.variants.split(",")))
