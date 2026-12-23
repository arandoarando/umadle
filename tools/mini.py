"""Builds mini character models straight from the game's asset bundles.

    tools/.venv/Scripts/python tools/mini.py [chara id | outfit id | fnmatch pattern ...]
        -> site/models/<chara id> <Name> - <Outfit>.glb  (no arguments: every outfit)
    tools/.venv/Scripts/python tools/mini.py --cloth [fnmatch pattern ...]
        -> rewrites only the spring bones (hair, ears, skirt, tail) of the models already built

A model is assembled the way the game does it: the outfit's body prefab (its skeleton is
what the animation clips drive), the character's hair, the shared mini face in the
character's skin tone, the tail and any accessory, all merged by bone name. Outfits come
from the master database: each mini dress of the character's own, plus selected shared
outfits. The output follows convert.py's GLB conventions (bone rest
orientations from the game, face atlas extras, multiply-blended cheek, ear targets).
"""
import fnmatch
import json
import os
import re
import struct
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler

import convert
import umadb
from convert import FACE_ATLAS, FLIP, Gltf, mat_to_quat, pieces, trs

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "models"
NAMES = json.loads(Path(__file__).with_name("names.json").read_text(encoding="utf-8"))
UNIFORMS = [2, 5]  # Tracen Academy uniform: summer (short sleeves), winter (long sleeves)
# Winter tracksuit, swimsuit, backup dancer yukata/jinbei, school aprons, 3.5th/4.5th/5.5th anniversary,
# Tracen-ken, Starting Future, Glorious Azure, New Stars Rose, Snowy Integrity, Road of Radiance,
# Gate of Infinity and Trailblazer Bash!. (63 and 64 are marked have_mini but ship no mini prefabs.)
SHARED = [6, 25, 31, 32, 48, 49, 50, 51, 52, 56, 57, 58, 101, 102, 103, 104, 105, 106, 107,
          108, 109, 110, 111, 112, 113]
# These styles are separate prefabs within the same dress_data entry.
ALT_BODY_VARIANT = 2
ALT_OUTFIT_NAMES = {
    1: "Gym Uniform (Bloomers)",
    3: "Tracksuit (Summer, Bloomers)",
    6: "Tracksuit (Winter, Cuffed)",
}
# Signature racewear that ships with mini assets despite have_mini = 0 (Forever Young, Marche Lorraine).
MINI_DRESS_OVERRIDES = {113801, 114001}
MINI = "3d/chara/mini/"


@lru_cache(maxsize=48)
def env(name):
    return UnityPy.load(umadb.bundle(name))


def texture(name):
    return next(o.read() for o in env(name).objects if o.type.name == "Texture2D").image


def materials(prefab):
    """path id -> (Material typetree, its bundle's env) for every material bundle the prefab uses."""
    out = {}
    for dep in umadb.deps(prefab):
        if "/materials/" in dep:
            for o in env(dep).objects:
                if o.type.name == "Material":
                    out[o.path_id] = (o.read_typetree(), env(dep))
    return out


# --- spring bones ------------------------------------------------------------

def unity_vec(v):
    return [-v["x"], v["y"], v["z"]]  # Unity -> glTF (x mirrored)


def cloth_data(prefabs, skirt=None):
    """The game's spring bones (CySpring: hair, ears, skirt, tail, ribbons...) for umac.js to simulate.

    {colliders: {name: [bone, type (0 sphere, 2 capsule), radius, offset, offset2, inner]},
     springs: [[bone, stiffness, drag, gravity, radius, [collider names], [children...], limit]],
     skirt: {knee: [L bone, R bone], radius, long, bones: {root bone: [check left leg, check right leg]}}}
    Values are the game's own; offsets are in the target bone's space. An inner collider keeps its
    springs inside it (big spheres that hold braids near the head) instead of out of it. A limit is
    how far (degrees) the bone may turn from its pose about its own x and y (the game's min and max
    for each, the larger taken both ways), or null for no limit. Each
    prefab's colliders are its own (the head's and the body's can share a name), so their names
    are prefixed with the prefab's place in the list."""
    meta = umadb.meta()
    out = {"colliders": {}, "springs": []}
    for i, prefab in enumerate(prefabs):
        if not prefab or prefab not in meta:
            continue
        data = next((t for o in env(prefab).objects if o.type.name == "MonoBehaviour"
                     for t in [o.read_typetree()] if "springParam" in t), None)
        if not data:
            continue
        name = lambda n: f"{i}:{n}"

        def spring(e):
            lo, hi = e["_limitAngleMin"], e["_limitAngleMax"]
            limit = [max(lo["x"], hi["x"]), max(lo["y"], hi["y"])] if e["_isLimit"] else None
            return [e["_boneName"], e["_stiffnessForce"], e["_dragForce"], e["_gravity"], e["_collisionRadius"],
                    [name(n) for n in e["_collisionNameList"]], [spring(k) for k in e.get("_childElements", [])], limit]

        for col in data["collisionParam"]:
            if col["_type"] in (0, 2):  # planes (1) only keep hair off the face; skipped
                out["colliders"][name(col["_collisionName"])] = [
                    col["_targetObjectName"], col["_type"], col["_radius"],
                    unity_vec(col["_offset"]), unity_vec(col["_offset2"]), bool(col["_isInner"])]
        out["springs"] += [spring(e) for e in data["springParam"]]
    if skirt and skirt in meta:
        t = next(t for o in env(skirt).objects if o.type.name == "MonoBehaviour" for t in [o.read_typetree()])
        out["skirt"] = {"knee": [t["_kneeLBoneName"], t["_kneeRBoneName"]], "radius": t["_kneeColliderRadius"],
                        "long": bool(t["_isLongSkirt"]),
                        "bones": {b["_rootBoneName"]: [bool(b["_isCheckLeftLeg"]), bool(b["_isCheckRightLeg"])]
                                  for b in t["_skirtBone"]}}
    return out


def cloth(parts):
    """A mini's spring bones: its hair's (with the ears), its outfit's and its tail's."""
    body = parts["body"].split("/")[4]
    tail = parts["tail"].split("/")[4] if "tail" in parts else None
    return cloth_data([f"{MINI}head/{parts['head']}/clothes/pfb_{parts['head']}_cloth00",
                       f"{MINI}body/{body}/clothes/pfb_{body}_cloth00",
                       f"{MINI}tail/{tail}/clothes/pfb_{tail}_cloth00" if tail else None],
                      f"{MINI}body/{body}/clothes/ast_{body}_skirt00") | {"ears": True}  # the base of each ear swings; expressions turn the rest


def patch_cloth(path):
    """Writes cloth(parts) into an already-built GLB (its parts are in its extras), leaving the rest as is."""
    data = path.read_bytes()
    js_len, = struct.unpack_from("<I", data, 12)
    gltf = json.loads(data[20:20 + js_len])
    gltf["scenes"][0].setdefault("extras", {})["cloth"] = cloth(gltf["extras"]["parts"])
    js = json.dumps(gltf, separators=(",", ":"), ensure_ascii=False).encode()
    js += b" " * (-len(js) % 4)
    rest = data[20 + js_len:]
    tmp = path.with_name(path.name + ".tmp")  # whole, then swapped in: a failed write leaves the model as it was
    tmp.write_bytes(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + len(rest))
                    + struct.pack("<II", len(js), 0x4E4F534A) + js + rest)
    os.replace(tmp, path)


# --- outfits ----------------------------------------------------------------

def outfits():
    """[(chara id, dress id, parts)] for every model to build."""
    db = umadb.master()
    charas = {r[0]: r[1:] for r in db.execute(
        "select id, skin, shape, tail_model_id from chara_data where id between 1001 and 2999 or id = 9001")}
    dresses = db.execute(
        "select id, chara_id, body_type, body_type_sub, head_sub_id, tail_model_id, tail_model_sub_id "
        "from dress_data where have_mini = 1 and (chara_id between 1001 and 2999 or chara_id = 9001 "
        f"or id in ({', '.join(map(str, UNIFORMS + SHARED))})) "
        f"or id in ({', '.join(map(str, sorted(MINI_DRESS_OVERRIDES)))}) order by id").fetchall()
    meta = umadb.meta()
    out = []
    for c, (skin, shape, tail_id) in sorted(charas.items()):
        if f"{MINI}head/mchr{c}_00/pfb_mchr{c}_00_hair" not in meta:
            continue  # no mini model in the game (yet)
        for d, owner, body_type, sub, head_sub, tail_model, tail_sub in dresses:
            if owner not in (0, c) or (owner == 0 and tail_id <= 0):
                continue
            parts = {"skin": skin, "head": f"mchr{c}_{head_sub:02}"}
            if owner:
                parts["body"] = f"{MINI}body/mbdy{c}_{sub:02}/pfb_mbdy{c}_{sub:02}"
                if d in MINI_DRESS_OVERRIDES and (parts["body"] not in meta or
                        f"{MINI}head/{parts['head']}/pfb_{parts['head']}_hair" not in meta):
                    continue
            else:
                kind = f"{body_type:04}_{sub:02}"
                # Winter tracksuit uses prefab variant 01. Swimsuit and the 3.5th anniversary shirt have colourways.
                variant = 1 if d == 6 else 0
                color = "_00" if d in (25, 50) else ""
                parts["body"] = f"{MINI}body/mbdy{kind}/pfb_mbdy{kind}_{variant:02}_{shape}"
                parts["bodyTexture"] = f"{MINI}body/mbdy{kind}/textures/tex_mbdy{kind}_00_{skin}_{shape}{color}_diff"
                attach = f"{MINI}attach/mattach{c}_00/pfb_mattach{c}_00_{kind}"
                if attach in meta:
                    parts["attach"] = attach
            if tail_model > 0:
                parts["tail"] = f"{MINI}tail/mtail{tail_model}_{tail_sub:02}/pfb_mtail{tail_model}_{tail_sub:02}"
            elif tail_id > 0:
                tail = f"mtail{tail_id:04}_00"
                parts["tail"] = f"{MINI}tail/{tail}/pfb_{tail}"
                parts["tailTexture"] = f"{MINI}tail/{tail}/textures/tex_{tail}_{c}_diff"
            out.append((c, d, parts))
            if d == 6:
                cuffed = f"{MINI}body/mbdy{kind}/pfb_mbdy{kind}_{ALT_BODY_VARIANT:02}_{shape}"
                if cuffed in meta:
                    out.append((c, d, {**parts, "body": cuffed, "bodyVariant": ALT_BODY_VARIANT}))
    return out


def model_name(c, d, parts=None):
    chara = NAMES["chara"].get(str(c), str(c))
    if parts and parts.get("bodyVariant") == ALT_BODY_VARIANT:
        outfit = ALT_OUTFIT_NAMES[d]
    else:
        outfit = NAMES["dress"].get(str(d))
    if not outfit:
        jp = umadb.master().execute("select text from text_data where category = 14 and [index] = ?", (d,)).fetchone()
        outfit = jp[0] if jp else str(d)
    return re.sub(r'[\\/:*?"<>|]', "", f"{c} {chara} - {outfit}").strip()


# --- assembly ---------------------------------------------------------------

class Model:
    def __init__(self):
        self.bones = {}  # name -> (parent name or None, local 4x4), parents before children
        self.paths = {}  # bone name -> its path below the prefab root
        self.meshes = []  # (name, positions, normals, uvs, joint names per vertex x4, weights, triangles, material)
        self.outline = {}  # id(positions) -> per-vertex outline mask (vertex colour green; see write)
        self._world = {}

    def world(self, name):
        if name not in self._world:
            parent, local = self.bones[name]
            self._world[name] = (self.world(parent) if parent else np.eye(4)) @ local
        return self._world[name]

    def add(self, prefab, textures, unique=False):
        """Merges a prefab: new bones join the skeleton by name, renderers become meshes. unique: a
        bone whose name is taken gets a numbered one instead (nested prefabs, like a prop with its own
        Root inside another). Each bone's path below the prefab root (how clips address it) goes in
        self.paths."""
        e = env(prefab)
        objs = {o.path_id: o for o in e.objects}
        trees = {pid: o.read_typetree() for pid, o in objs.items()
                 if o.type.name in ("Transform", "GameObject", "SkinnedMeshRenderer", "MeshRenderer", "MeshFilter")}
        go_name = {pid: t["m_Name"] for pid, t in trees.items() if objs[pid].type.name == "GameObject"}
        transforms = {pid: t for pid, t in trees.items() if objs[pid].type.name == "Transform"}
        renderers = {pid: t for pid, t in trees.items() if objs[pid].type.name.endswith("Renderer")}
        go_transform = {t["m_GameObject"]["m_PathID"]: pid for pid, t in transforms.items()}
        renderer_gos = {t["m_GameObject"]["m_PathID"] for t in renderers.values()}
        skinned_gos = {t["m_GameObject"]["m_PathID"] for t in renderers.values() if "m_Bones" in t}

        # Skeleton: walk parents first. The prefab root and skinned-mesh holders aren't bones.
        names = {}

        def visit(pid, parent, path=None):
            t = transforms[pid]
            go = t["m_GameObject"]["m_PathID"]
            name = go_name[go]
            path = None if t["m_Father"]["m_PathID"] == 0 else f"{path}/{name}" if path else name
            if t["m_Father"]["m_PathID"] == 0 or go in skinned_gos:
                names[pid] = parent
            else:
                if unique and name in self.bones:
                    name = next(f"{name}_{i}" for i in range(1, 999) if f"{name}_{i}" not in self.bones)
                self.paths.setdefault(name, path)
                if name not in self.bones:
                    p, r, s = (np.array([t["m_LocalPosition"][k] for k in "xyz"]),
                               np.array([t["m_LocalRotation"][k] for k in "xyzw"]),
                               np.array([t["m_LocalScale"][k] for k in "xyz"]))
                    self.bones[name] = (parent, trs(p, r, s))
                names[pid] = name
            for child in t["m_Children"]:
                visit(child["m_PathID"], names[pid], path)

        for pid, t in transforms.items():
            if t["m_Father"]["m_PathID"] == 0:
                visit(pid, None)
        self._world = {}

        mats = materials(prefab)
        tex_deps = [d for d in umadb.deps(prefab) if "/textures/" in d]
        filters = {t["m_GameObject"]["m_PathID"]: t["m_Mesh"]["m_PathID"]
                   for pid, t in trees.items() if objs[pid].type.name == "MeshFilter"}
        for r in renderers.values():
            go = r["m_GameObject"]["m_PathID"]
            skinned = "m_Bones" in r
            mesh = objs[r["m_Mesh"]["m_PathID"] if skinned else filters[go]].read()
            h = MeshHandler(mesh)
            h.process()
            # Some meshes store 4-component vertices/normals; keep xyz.
            n = h.m_VertexCount
            pos = np.array(h.m_Vertices, np.float64).reshape(n, -1)[:, :3]
            nrm = np.array(h.m_Normals, np.float64).reshape(n, -1)[:, :3]
            uv = np.array(h.m_UV0, np.float64).reshape(n, -1)[:, :2]
            if go_name[go] == "M_Body" and h.m_Colors:
                # The game outlines a body vertex by its colour's green: none on inner layers (a hem's lining).
                green = np.array(h.m_Colors, np.float64).reshape(n, -1)[:, 1]
                outline = green / max(green.max(), 1) if (green == 0).any() else None
            else:
                outline = None
            if skinned:
                bone_names = [names[b["m_PathID"]] for b in r["m_Bones"]]
                bind = [np.array([[getattr(m, f"e{i}{j}") for j in range(4)] for i in range(4)]) for m in mesh.m_BindPose]
                skin = np.array([self.world(n) @ b for n, b in zip(bone_names, bind)])
                idx = np.array(h.m_BoneIndices, int).reshape(-1, 4)
                w = np.array(h.m_BoneWeights, np.float64).reshape(-1, 4)
            else:
                bone_names = [names[go_transform[go]]]
                skin = np.array([self.world(bone_names[0])])
                idx = np.zeros((len(pos), 4), int)
                w = np.tile([1.0, 0, 0, 0], (len(pos), 1))
            w /= np.maximum(w.sum(1, keepdims=True), 1e-8)
            # Bake the bind pose into rest-pose world positions (Unity space).
            m = np.einsum("nk,nkij->nij", w, skin[idx])
            pos = np.einsum("nij,nj->ni", m[:, :3, :3], pos) + m[:, :3, 3]
            nrm = np.einsum("nij,nj->ni", m[:, :3, :3], nrm)
            joints = np.array(bone_names, object)[idx]
            if outline is not None:
                self.outline[id(pos)] = outline
            tris = h.get_triangles()
            for k, mat_ptr in enumerate(r["m_Materials"][:len(tris)]):
                mat, mat_env = mats.get(mat_ptr["m_PathID"]) or (objs[mat_ptr["m_PathID"]].read_typetree(), e)
                tex = textures.get(mat["m_Name"])
                if tex is None:
                    ptr = dict(mat["m_SavedProperties"]["m_TexEnvs"]).get("_MainTex", {}).get("m_Texture", {})
                    # Usually in the material's own bundle; some full-size outfits keep it in a sibling
                    # material's bundle (m_FileID 1) or a separate /textures/ bundle in the prefab's deps.
                    envs = (en for group in ([mat_env], (me for _, me in mats.values()), (env(d) for d in tex_deps)) for en in group)
                    found = next((f for en in envs
                                  for f in [[o for o in en.objects
                                             if o.path_id == ptr.get("m_PathID") and o.type.name == "Texture2D"]] if f), [])
                    tex = (found[0].read().m_Name, found[0].read().image) if found else None
                elif isinstance(tex, str):
                    tex = (tex.rsplit("/", 1)[-1], texture(tex))
                self.meshes.append((go_name[go], pos, nrm, uv, joints, w, np.array(tris[k]).reshape(-1, 3), mat["m_Name"], tex))

    def write(self, out_path, extras, material_extras=None):
        """material_extras: material name -> extras for runtime-only effects (see site/umac.js)."""
        bones = list(self.bones)
        index = {n: i for i, n in enumerate(bones)}
        world = [FLIP @ self.world(n) @ FLIP for n in bones]

        g = Gltf()
        images, materials, primitives = {}, [], []
        for go, pos, nrm, uv, joints, w, tris, mat_name, tex in self.meshes:
            outline = self.outline.get(id(pos))
            pos = pos * [-1, 1, 1]
            nrm = nrm * [-1, 1, 1]
            nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-8)
            uv = uv * [1, -1] + [0, 1]  # Unity UVs start bottom-left, glTF's top-left
            j = np.vectorize(index.get)(joints).astype(np.uint16)
            j[w == 0] = 0
            attrs = {"POSITION": g.accessor(pos.astype(np.float32), "VEC3", minmax=True),
                     "NORMAL": g.accessor(nrm.astype(np.float32), "VEC3"),
                     "TEXCOORD_0": g.accessor(uv.astype(np.float32), "VEC2"),
                     "JOINTS_0": g.accessor(j, "VEC4"), "WEIGHTS_0": g.accessor(w.astype(np.float32), "VEC4")}
            if outline is not None:
                attrs["_OUTLINE"] = g.accessor(outline.astype(np.float32), "SCALAR")  # site/umac.js outlinedGeometry
            for faces, part in face_parts(go, tris, pos, uv):
                mat = {"name": mat_name + (f"_{part}" if part else ""), "extensions": {"KHR_materials_unlit": {}},
                       "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0, "roughnessFactor": 1}}
                if tex:
                    if tex[0] not in images:
                        images[tex[0]] = g.texture(tex[0], tex[1])
                    mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": images[tex[0]][0]}
                    mat["alphaMode"] = images[tex[0]][1]
                    if mat["alphaMode"] == "MASK":
                        mat["alphaCutoff"] = 0.5
                if go == "M_Cheek":
                    mat["extras"] = {"blend": "multiply"}  # an opaque white blush texture, multiplied in-game
                if part:
                    cell, per_row = FACE_ATLAS[part.split("_")[0]]
                    mat["extras"] = {"faceLocator": part + "_Ctrl", "cell": cell, "perRow": per_row}
                if material_extras and mat_name in material_extras:
                    mat["extras"] = material_extras[mat_name]
                materials.append(mat)
                primitives.append({"attributes": attrs, "material": len(materials) - 1,
                                   # Mirroring X flips the winding, so swap two corners back.
                                   "indices": g.accessor(faces[:, [0, 2, 1]].astype(np.uint32).ravel(), "SCALAR", target=34963)})

        nodes = []
        for i, n in enumerate(bones):
            parent = self.bones[n][0]
            local = np.linalg.inv(world[index[parent]]) @ world[i] if parent else world[i]
            scale = np.linalg.norm(local[:3, :3], axis=0)
            node = {"name": n, "translation": list(local[:3, 3]), "rotation": list(mat_to_quat(local[:3, :3] / scale))}
            if np.abs(scale - 1).max() > 1e-4:
                node["scale"] = list(scale)
            nodes.append(node)
            if parent:
                nodes[index[parent]].setdefault("children", []).append(i)
        roots = [i for i, n in enumerate(bones) if not self.bones[n][0]]
        ibm = np.array([np.linalg.inv(m).T.ravel() for m in world], np.float32)
        nodes.append({"name": out_path.stem, "mesh": 0, "skin": 0})
        g.json.update({
            "scene": 0, "nodes": nodes,
            "scenes": [{"nodes": roots + [len(nodes) - 1], "extras": {"earTargets": extras.pop("earTargets", {})}
                        | {k: extras.pop(k) for k in ("facialTargets", "cloth") if k in extras}}],
            "meshes": [{"name": out_path.stem, "primitives": primitives}], "materials": materials,
            "skins": [{"joints": list(range(len(bones))), "skeleton": roots[0],
                       "inverseBindMatrices": g.accessor(ibm, "MAT4")}],
            "extensionsUsed": ["KHR_materials_unlit"], "extras": extras,
        })
        g.write(out_path)


def face_parts(go, tris, pos, uv):
    """[(triangles, face locator or None)] for one mesh, as convert.face_parts does for PMX."""
    if go in ("M_Mayu_L", "M_Mayu_R"):
        return [(tris, go[2:])]
    if go == "M_Eye":
        # glTF +x is the character's left.
        return [(f, "Eye_L" if pos[f.ravel(), 0].mean() > 0 else "Eye_R") for f in pieces(tris)]
    if go == "M_Mouth":
        # The mouth quad sits in the atlas's first cell; another piece is a fixed patch of skin.
        return [(f, "Mouth" if uv[f.ravel(), 0].max() < 0.25 else None) for f in pieces(tris)]
    return [(tris, None)]


def build(c, d, parts, out_path):
    head, skin = parts["head"], parts["skin"]
    face = f"{MINI}head/mchr0001_00/textures/tex_mchr0001_00_face0_{skin}"
    head_tex = f"{MINI}head/{head}/textures/tex_{head}"
    textures = {
        "mtl_mchr0001_00_face0": face + "_diff", "mtl_mchr0001_00_cheek": face + "_cheek0",
        "mtl_mchr0001_00_eye": head_tex + "_eye_diff", "mtl_mchr0001_00_mouth": head_tex + "_mouth_diff",
        "mtl_mchr0001_00_mayu_l": head_tex + "_mayu_diff", "mtl_mchr0001_00_mayu_r": head_tex + "_mayu_diff",
    }
    if "bodyTexture" in parts:
        textures["mtl_" + parts["body"].split("/")[4]] = parts["bodyTexture"]
    if "tailTexture" in parts:
        textures["mtl_" + parts["tail"].split("/")[4]] = parts["tailTexture"]

    hair = f"{MINI}head/{head}/pfb_{head}_hair"
    model = Model()
    for prefab in [parts["body"], hair, f"{MINI}head/mchr0001_00/pfb_mchr0001_00_face0", parts.get("tail"), parts.get("attach")]:
        if prefab:
            model.add(prefab, textures)
    ears = next((n for n in umadb.deps(hair) if n.endswith("_ear_target")), None)
    model.write(out_path, {"earTargets": convert.ear_targets(name=ears) if ears else {},
                           "cloth": cloth(parts), "chara": c, "dress": d, "parts": parts})
    return model


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    if sys.argv[1:2] == ["--cloth"]:  # only (re)write the spring bones of models already built
        for i, path in enumerate(p for p in sorted(OUT.glob("*.glb"))
                                 if not sys.argv[2:] or any(fnmatch.fnmatch(p.stem, a) for a in sys.argv[2:])):
            patch_cloth(path)
            print(f"[{i + 1}] {path.name}", flush=True)
        return
    todo = outfits()
    if sys.argv[1:]:
        todo = [(c, d, parts) for c, d, parts in todo
                if any(a in (str(c), str(d)) or fnmatch.fnmatch(model_name(c, d, parts), a) for a in sys.argv[1:])]
    for i, (c, d, parts) in enumerate(todo, 1):
        out = OUT / (model_name(c, d, parts) + ".glb")
        model = build(c, d, parts, out)
        print(f"[{i}/{len(todo)}] {out.name}: {len(model.bones)} bones, {out.stat().st_size / 1e6:.1f} MB", flush=True)
    files = sorted(p.stem for p in OUT.glob("*.glb"))
    (OUT / "index.json").write_text(json.dumps(files, indent=1, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
