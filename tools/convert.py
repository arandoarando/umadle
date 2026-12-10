"""Converts UmaViewer mini models and in-game mini animations for the uma3d site.

    tools/.venv/Scripts/python tools/convert.py models
        every models/<Name>/*.pmx -> site/models/<Name>.glb  (superseded by mini.py, which
        builds every outfit straight from the game; kept for one-off UmaViewer exports)
    tools/.venv/Scripts/python tools/convert.py anim anm_min_cir_type00_03_501 [...]
        game body motion(s) -> site/anims/<name>.umac  (fnmatch patterns allowed)
    tools/.venv/Scripts/python tools/convert.py anim anm_min_stage_cir_type00_03_501_loop
        a long game dance cut into a seamless loop (see LOOPS)

Models: mesh, weights and textures come from the PMX that UmaViewer exported; the bone
rest orientations come from the game's own body prefab, because the clips store absolute
local rotations that only make sense against those (PMX bones have no orientation).

Animations (.umac): "UMAC", u32 header length, JSON header, padding to 4 bytes, then
float32 samples. Header: {name, fps, duration, tracks: [{bone, path, size, offset, count}]},
where path is a three.js property (position/quaternion/scale) and count is the number of
frames (1 for a constant track). All values are already in glTF/three.js coordinates.
"""
import fnmatch
import io
import json
import struct
import sys
import zlib
from pathlib import Path

import numpy as np
from PIL import Image

import pmx
import umadb
import unity

ROOT = Path(__file__).resolve().parent.parent
FLIP = np.diag([-1.0, 1, 1, 1])  # Unity (left-handed) <-> glTF (right-handed): mirror X
PATHS = {1: "position", 2: "quaternion", 3: "scale"}


# --- math -------------------------------------------------------------------

def quat_to_mat(q):
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def mat_to_quat(m):
    t = np.trace(m)
    if t > 0:
        s = 2 * np.sqrt(t + 1)
        q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, s / 4]
    else:
        i = int(np.argmax(np.diag(m)))
        j, k = (i + 1) % 3, (i + 2) % 3
        s = 2 * np.sqrt(1 + m[i, i] - m[j, j] - m[k, k])
        q = [0.0] * 4
        q[i], q[j], q[k], q[3] = s / 4, (m[j, i] + m[i, j]) / s, (m[k, i] + m[i, k]) / s, (m[k, j] - m[j, k]) / s
    q = np.array(q)
    return q / np.linalg.norm(q)


def trs(pos, rot, scale):
    m = np.eye(4)
    m[:3, :3] = quat_to_mat(rot) * scale
    m[:3, 3] = pos
    return m


def unity_to_gltf(attr, v):
    """Converts Unity local position/rotation/scale samples (frames x dims) to glTF."""
    v = v.copy()
    if attr == 1:
        v[:, 0] *= -1
    elif attr == 2:
        v[:, 1:3] *= -1
        v /= np.linalg.norm(v, axis=1, keepdims=True)
        # Keep neighbouring quaternions in the same hemisphere so interpolation never spins.
        flip = np.cumsum(np.r_[0, (np.sum(v[1:] * v[:-1], axis=1) < 0)]) % 2 == 1
        v[flip] *= -1
    return v


# --- models -----------------------------------------------------------------

def body_prefab(model):
    """Picks the game body prefab whose skeleton UmaViewer used for this PMX."""
    tex = next(Path(m["texture"]).stem for m in model["materials"]
               if m["texture"] and Path(m["texture"]).stem.startswith("tex_mbdy"))
    stem = "pfb_" + tex[len("tex_"):].removesuffix("_diff")
    folder = "3d/chara/mini/body/" + stem[4:15] + "/"
    options = [n for n in umadb.find(folder + "pfb_") if stem.startswith(n[len(folder):])]
    if not options:
        raise SystemExit(f"no body prefab found for {tex}")
    return max(options, key=len)


def hair_name(model):
    """'mchr1003_00' from the hair texture, naming the head this PMX was built from."""
    tex = next(Path(m["texture"]).stem for m in model["materials"]
               if m["texture"] and Path(m["texture"]).stem.endswith("_hair_diff"))
    return tex[len("tex_"):].removesuffix("_hair_diff")


def ear_targets(head=None, name=None):
    """Ear pose per EarType: {type: {bone: Maya euler degrees}}. Minis share their full-size head's."""
    name = name or f"sourceresources/3d/chara/head/{head[1:]}/facial/ast_{head[1:]}_ear_target"
    if name not in umadb.meta():
        print(f"  no ear targets for {head or name}")
        return {}
    env = unity.UnityPy.load(umadb.bundle(name))
    data = next(o for o in env.objects if o.type.name == "MonoBehaviour").read_typetree()
    out = {}
    for i, face in enumerate(data["_targetFaces"][1:], 1):
        pose = {t["_path"]: [t["_rotation"][k] for k in "xyz"]
                for side in face["_faceGroupInfo"] for t in side["_trsArray"]}
        if any(any(v) for v in pose.values()):
            out[EAR_TYPES[i]] = pose
    return out


EAR_TYPES = ["Base", "Base_N", "Kanasi", "Dere_N", "Dere", "Yure", "Biku_N", "Biku", "Ikari", "Tanosi",
             "Up_N", "Up", "Down", "Front", "Side", "Back", "Roll"]  # Gallop.EarType

# Mini faces pick expressions by sliding texture offsets over an atlas: locator -> (cell size, cells per row).
FACE_ATLAS = {"Eye": ([0.25, 0.125], 4), "Mayu": ([0.25, 0.25], 4), "Mouth": ([0.25, 0.125], 4)}


def pieces(faces):
    """Splits triangles into connected pieces."""
    parent = {}

    def root(a):
        while parent.setdefault(a, a) != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for a, b, c in faces:
        parent[root(a)] = root(b)
        parent[root(b)] = root(c)
    groups = {}
    for f in faces:
        groups.setdefault(root(f[0]), []).append(f)
    return [np.array(g) for g in groups.values()]


def face_parts(m, model):
    """[(faces, face locator or None)] for one PMX material."""
    name = m["name"]
    if name.endswith(("_mayu_l", "_mayu_r")):
        return [(m["faces"], "Mayu_" + name[-1].upper())]
    if name.endswith("_eye"):
        # PMX +x is the character's left.
        return [(f, "Eye_L" if model["pos"][f.ravel(), 0].mean() > 0 else "Eye_R") for f in pieces(m["faces"])]
    if name.endswith("_mouth"):
        # The mouth quad sits in the atlas's first cell; another piece is a fixed patch of skin.
        return [(f, "Mouth" if model["uv"][f.ravel(), 0].max() < 0.25 else None) for f in pieces(m["faces"])]
    return [(m["faces"], None)]


def convert_model(pmx_path, out_path):
    model = pmx.read(pmx_path)
    prefab = body_prefab(model)
    skel = unity.skeleton(umadb.bundle(prefab))
    # Head bones (ears, hair) come from the hair prefab, which hangs off the body's Head.
    head = hair_name(model)
    hair = unity.skeleton(umadb.bundle(f"3d/chara/mini/head/{head}/pfb_{head}_hair"))
    skel.update({n: v for n, v in hair.items() if n not in skel and hair.get(v[0], (None,))[0] is not None})

    def unity_world(name):
        parent, pos, rot, scale = skel[name]
        m = trs(pos, rot, scale)
        return unity_world(parent) @ m if parent else m

    bones = model["bones"]
    # PMX = k * rotY180 * (unity - hip); fit k and the offset from bones both rigs share.
    # (UmaViewer moves the Position root to the hip, and the tail comes from another prefab.)
    shared = [b for b in bones if b["name"] in skel and not b["name"].startswith(("Sp_", "Tail", "Position"))]
    A, y = [], []
    for b in shared:
        g = (FLIP @ unity_world(b["name"]))[:3, 3]
        p = b["pos"] * [1, 1, -1]
        for axis in range(3):
            A.append([p[axis]] + [1.0 if i == axis else 0.0 for i in range(3)])
            y.append(g[axis])
    sol, *_ = np.linalg.lstsq(np.array(A), np.array(y), rcond=None)
    scale, offset = sol[0], sol[1:]
    residual = np.abs(np.array(A) @ sol - y).max()
    to_gltf = lambda p: p * [1, 1, -1] * scale + offset

    # Rest pose world matrices: the game's for bones it has, otherwise PMX position, no rotation.
    world = []
    for b in bones:
        if b["name"] in skel:
            world.append(FLIP @ unity_world(b["name"]) @ FLIP)
        else:
            m = np.eye(4)
            m[:3, 3] = to_gltf(b["pos"])
            world.append(m)

    pos = to_gltf(model["pos"].astype(np.float64)).astype(np.float32)
    nrm = model["normal"] * np.array([1, 1, -1], np.float32)
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-8)
    w = model["weights"].copy()
    w /= np.maximum(w.sum(1, keepdims=True), 1e-8)
    joints = np.where(w > 0, model["joints"], 0).astype(np.uint16)

    g = Gltf()
    images, materials, primitives, seen = {}, [], [], []
    attrs = {"POSITION": g.accessor(pos, "VEC3", minmax=True), "NORMAL": g.accessor(nrm, "VEC3"),
             "TEXCOORD_0": g.accessor(model["uv"], "VEC2"),
             "JOINTS_0": g.accessor(joints, "VEC4"), "WEIGHTS_0": g.accessor(w.astype(np.float32), "VEC4")}
    for m in model["materials"]:
        if any(np.array_equal(m["faces"], f) for f in seen):
            continue  # UmaViewer writes some materials twice
        seen.append(m["faces"])
        for faces, part in face_parts(m, model):
            mat = {"name": m["name"] + (f"_{part}" if part else ""), "doubleSided": m["double_sided"],
                   "extensions": {"KHR_materials_unlit": {}},
                   "pbrMetallicRoughness": {"baseColorFactor": list(m["diffuse"]), "metallicFactor": 0, "roughnessFactor": 1}}
            if m["texture"]:
                tex_path = Path(pmx_path).parent / m["texture"]
                if tex_path not in images:
                    images[tex_path] = g.texture(tex_path)
                mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": images[tex_path][0]}
                mat["alphaMode"] = images[tex_path][1]
                if mat["alphaMode"] == "MASK":
                    mat["alphaCutoff"] = 0.5
            if "cheek" in m["name"]:
                mat["extras"] = {"blend": "multiply"}  # an opaque white blush texture, multiplied in-game
            if part:
                cell, per_row = FACE_ATLAS[part.split("_")[0]]
                mat["extras"] = {"faceLocator": part + "_Ctrl", "cell": cell, "perRow": per_row}
            materials.append(mat)
            primitives.append({"attributes": attrs, "material": len(materials) - 1,
                               # Mirroring Z flips the winding, so swap two corners back.
                               "indices": g.accessor(faces[:, [0, 2, 1]].astype(np.uint32).ravel(), "SCALAR", target=34963)})

    nodes = []
    for i, b in enumerate(bones):
        parent = world[b["parent"]] if b["parent"] >= 0 else np.eye(4)
        local = np.linalg.inv(parent) @ world[i]
        nodes.append({"name": b["name"], "translation": list(local[:3, 3]),
                      "rotation": list(mat_to_quat(local[:3, :3]))})
    for i, b in enumerate(bones):
        if b["parent"] >= 0:
            nodes[b["parent"]].setdefault("children", []).append(i)
    roots = [i for i, b in enumerate(bones) if b["parent"] < 0]
    ibm = np.array([np.linalg.inv(m).T.ravel() for m in world], np.float32)
    nodes.append({"name": model["name"], "mesh": 0, "skin": 0})
    g.json.update({
        "scene": 0, "nodes": nodes,
        # Scene extras become gltf.scene.userData in three.js.
        "scenes": [{"nodes": roots + [len(nodes) - 1], "extras": {"earTargets": ear_targets(head)}}],
        "meshes": [{"name": model["name"], "primitives": primitives}], "materials": materials,
        "skins": [{"joints": list(range(len(bones))), "skeleton": roots[0],
                   "inverseBindMatrices": g.accessor(ibm, "MAT4")}],
        "extensionsUsed": ["KHR_materials_unlit"],
        "extras": {"source": Path(pmx_path).name, "bodyPrefab": prefab},
    })
    g.write(out_path)
    print(f"{out_path.name}: {len(pos)} verts, {len(bones)} bones, {len(materials)} materials, "
          f"body {prefab.rsplit('/', 1)[1]}, fit error {residual * 1000:.2f} mm")


class Gltf:
    def __init__(self):
        self.bin = bytearray()
        self.json = {"asset": {"version": "2.0", "generator": "uma3d convert.py"},
                     "buffers": [], "bufferViews": [], "accessors": [],
                     "images": [], "textures": [], "samplers": [{"magFilter": 9729, "minFilter": 9987}]}

    def view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        v = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target:
            v["target"] = target
        self.bin += data
        self.json["bufferViews"].append(v)
        return len(self.json["bufferViews"]) - 1

    def accessor(self, arr, kind, minmax=False, target=None):
        arr = np.ascontiguousarray(arr)
        ctype = {np.dtype(np.float32): 5126, np.dtype(np.uint16): 5123, np.dtype(np.uint32): 5125}[arr.dtype]
        a = {"bufferView": self.view(arr.tobytes(), target), "componentType": ctype,
             "count": len(arr), "type": kind}
        if minmax:
            a["min"], a["max"] = arr.min(0).tolist(), arr.max(0).tolist()
        self.json["accessors"].append(a)
        return len(self.json["accessors"]) - 1

    def texture(self, path, img=None):
        """Embeds an image file (or an already loaded PIL image named by path). Returns (texture, alphaMode)."""
        img = img or Image.open(path)
        alpha = "OPAQUE"
        if img.mode in ("RGBA", "LA", "P"):
            a = np.asarray(img.convert("RGBA"))[..., 3]
            if (a < 250).any():
                soft = ((a > 5) & (a < 250)).sum() / max((a < 250).sum(), 1)
                alpha = "BLEND" if soft > 0.25 else "MASK"
        buf = io.BytesIO()
        img.save(buf, "PNG", optimize=True)
        self.json["images"].append({"bufferView": self.view(buf.getvalue()), "mimeType": "image/png", "name": Path(path).stem})
        self.json["textures"].append({"source": len(self.json["images"]) - 1, "sampler": 0})
        return len(self.json["textures"]) - 1, alpha

    def write(self, path):
        while len(self.bin) % 4:
            self.bin.append(0)
        self.json["buffers"] = [{"byteLength": len(self.bin)}]
        js = json.dumps(self.json, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(self.bin))
        out += struct.pack("<II", len(js), 0x4E4F534A) + js
        out += struct.pack("<II", len(self.bin), 0x004E4942) + bytes(self.bin)
        Path(path).write_bytes(out)


# --- animations -------------------------------------------------------------

REFERENCE_BODY = "3d/chara/mini/body/mbdy0002_00/pfb_mbdy0002_00_00_1"


def locator_paths(prefab):
    """Each transform's path below the prefab root, which is how clips address them."""
    skel = unity.skeleton(umadb.bundle(prefab))

    def path(name):
        parent = skel[name][0]
        return name if parent is None or skel[parent][0] is None else path(parent) + "/" + name

    return [path(n) for n in skel]


def bone_hashes(prefab):
    """CRC32 of each bone's path (how clips address bones) -> bone name."""
    return {zlib.crc32(p.encode()): p.rsplit("/", 1)[-1] for p in locator_paths(prefab)}


FACE_LOCATORS = "3d/animator/pfb_mini_facial_locator"  # Eye_L_Ctrl, Mouth_Ctrl, ...
EAR_LOCATORS = "3d/animator/drivenkeylocator"  # Ear_L_Ctrl/Ear_L__Ikari, ...

# Static expressions (atlas cell indices) per clip, for clips the game plays with a fixed face.
EXPRESSIONS = Path(__file__).with_name("expressions.json")
EXPRESSION_LOCATORS = {"eyes": ["Eye_L_Ctrl", "Eye_R_Ctrl"], "brows": ["Mayu_L_Ctrl", "Mayu_R_Ctrl"],
                       "mouth": ["Mouth_Ctrl"], "eye_l": ["Eye_L_Ctrl"], "eye_r": ["Eye_R_Ctrl"]}


# Long game dances with a standing intro and outro, cut into seamless loops for the site:
# site name -> (game body clip, first frame, frames kept, frames blending back to the first).
# The circle (club) stage show: a 120 s routine danced in five positions, 501 the centre. It stands
# still for 5 s, dances to ~114.5 s and holds its final pose; the cut keeps the dancing from the
# standing pose and blends the end back to it, 3305 frames = 156 bounces at its 85 BPM.
LOOPS = {"anm_min_stage_cir_type00_03_501_loop": ("3d/motion/mini/circle/body/type00/anm_min_cir_type00_03_501", 150, 3285, 20)}


def loop_cut(v, path, step, cut):
    """Samples [frames, dims] cut to `cut` = (first, kept, blend); the last frame equals the first."""
    first, kept, blend = cut
    a, b = v[first + kept - 1], v[first].copy()
    w = (np.arange(1, blend + 1) / blend)[:, None]
    if path == "quaternion":
        if np.dot(a, b) < 0:
            b = -b
        tail = a * (1 - w) + b * w
        tail /= np.linalg.norm(tail, axis=1, keepdims=True)
    elif step:
        tail = np.where(w < 1, a, b)
    else:
        tail = a * (1 - w) + b * w
    return np.concatenate([v[first:first + kept], tail])


def convert_anim(asset, out_path, names, locators, fps=30, cut=None):
    """Body clip plus its _face and _ear clips. Locator tracks become one weight per frame
    (face: atlas cell index, ear: EarType blend weight), as the game reads them: x * -100."""
    tracks, data, skipped, duration = [], [], 0, None
    facial = asset.replace("/body/", "/facial/")
    for part in (asset, facial + "_face", facial + "_ear"):
        if part not in umadb.meta():
            continue
        clip = unity.objects(umadb.bundle(part), "AnimationClip")[0]
        times, samples = unity.sample_clip(clip, fps)
        duration = duration or (float(times[-1]) if cut is None else (cut[1] + cut[2] - 1) / fps)
        for h, attr, v in samples:
            if h in locators and attr == 1:
                name, path, step = locators[h], "weight", locators[h].endswith("_Ctrl")
                v = v[:, :1] * -100
                if step:
                    v = np.round(v)
            elif h in names and attr in PATHS:
                name, path, step = names[h], PATHS[attr], False
                v = unity_to_gltf(attr, v)
            else:
                skipped += 1
                continue
            if cut:
                v = loop_cut(v, path, step, cut)
            if np.abs(v - v[0]).max() < 1e-5:
                if path == "scale" and np.abs(v[0] - 1).max() < 1e-5:
                    continue  # constant scale of 1 does nothing
                v = v[:1]
            tracks.append({"bone": name, "path": path, "size": v.shape[1],
                           "offset": sum(len(d) for d in data), "count": len(v)} | ({"step": True} if step else {}))
            data.append(v.astype(np.float32).ravel())

    # Clips without a _face clip get the static expression the game shows them with.
    face = json.loads(EXPRESSIONS.read_text(encoding="utf-8")).get(out_path.stem, {})
    for key, value in face.items():
        if key.startswith("_"):
            continue
        for loc in EXPRESSION_LOCATORS[key]:
            tracks = [t for t in tracks if t["bone"] != loc]
            tracks.append({"bone": loc, "path": "weight", "size": 1, "offset": sum(len(d) for d in data),
                           "count": 1, "step": True})
            data.append(np.array([value], np.float32))
    header = json.dumps({"name": out_path.stem, "fps": fps, "duration": duration,
                         "tracks": tracks}, separators=(",", ":")).encode()
    header += b" " * (-(8 + len(header)) % 4)
    body = np.concatenate(data).astype("<f4").tobytes()
    out_path.write_bytes(b"UMAC" + struct.pack("<I", len(header)) + header + body)
    print(f"{out_path.name}: {duration:.1f}s, {len(tracks)} tracks, "
          f"{len(body) / 1e6:.2f} MB" + (f", {skipped} unmapped" if skipped else ""))


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in ("models", "anim"):
        raise SystemExit(__doc__)
    if sys.argv[1] == "models":
        out = ROOT / "site" / "models"
        out.mkdir(parents=True, exist_ok=True)
        for p in sorted((ROOT / "models").glob("*/*.pmx")):
            convert_model(p, out / (p.parent.name + ".glb"))
    else:
        out = ROOT / "site" / "anims"
        out.mkdir(parents=True, exist_ok=True)
        bodies = [n for n in umadb.meta() if n.startswith("3d/motion/mini/") and "/body/" in n]
        names = bone_hashes(REFERENCE_BODY)
        locators = bone_hashes(FACE_LOCATORS)
        # Ear locators are addressed as "Ear_L_Ctrl/Ear_L__Ikari"; keep just the leaf name.
        locators |= {zlib.crc32(p.encode()): p.rsplit("/", 1)[-1] for p in locator_paths(EAR_LOCATORS)}
        for pattern in sys.argv[2:]:
            hits = [n for n in bodies if fnmatch.fnmatch(n.rsplit("/", 1)[1], pattern) or fnmatch.fnmatch(n, pattern)]
            for name, (asset, *cut) in LOOPS.items():
                if fnmatch.fnmatch(name, pattern):
                    hits.append(name)
                    convert_anim(asset, out / (name + ".umac"), names, locators, cut=cut)
            if not hits:
                print(f"no mini body motion matches {pattern}")
            for n in hits:
                if n in LOOPS:
                    continue
                convert_anim(n, out / (n.rsplit("/", 1)[1] + ".umac"), names, locators)
    # The pages list whatever has been converted so far.
    files = sorted(p.stem for p in out.glob("*.glb" if sys.argv[1] == "models" else "*.umac"))
    (out / "index.json").write_text(json.dumps(files, indent=1))


if __name__ == "__main__":
    main()
