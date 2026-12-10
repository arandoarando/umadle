"""Merge Overwatch 3D skyboxes extracted by `DataTool extract-map-envs` into existing `site/placer-models/ow-*.glb` files."""
import io, json, os, shutil, struct, sys
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import ow_to_glb as o

OW_ENVS = os.path.join(os.environ["TEMP"], "ow-envs", "Environments")
SKY_COLOR_KEYS = (3884391062, 4242193545, 891129758, 2903569922, 4055969034)
SKY_MASK_KEYS = (820478291, 1482859648, 1140682086)


def read_sky_look(look_path):
    """Return dict[mat_key -> (color_tex_path, mask_tex_path)]."""
    out = {}
    if not look_path or not os.path.isfile(look_path):
        return out
    r = o.BinReader(open(look_path, "rb").read(), look_path)
    maj, mn, mt = r.unpack("<HHI")
    if maj < 3 or mt != 1:
        return out
    c, = r.unpack("<Q")
    for _ in range(c):
        mk = r.unpack("<Q")[0]
        raw_mf = r.read_str(abs_path=False)
        if not raw_mf:
            continue
        rel_mf = raw_mf.replace("\\", os.sep)
        mf = os.path.normpath(os.path.join(look_path, rel_mf))
        if not os.path.isfile(mf):
            mf = os.path.normpath(os.path.join(os.path.dirname(look_path), rel_mf))
        if not os.path.isfile(mf):
            continue
        r2 = o.BinReader(open(mf, "rb").read(), mf)
        maj2, mn2, mt2 = r2.unpack("<HHI")
        if maj2 < 3 or mt2 != 0:
            continue
        tc, sc, sh = r2.unpack("<QQI")
        texs = {}
        for _ in range(tc):
            tp = r2.read_str(abs_path=True)
            tk, = r2.unpack("<I")
            if tp and os.path.isfile(tp):
                texs[tk] = tp
        col = next((texs[k] for k in SKY_COLOR_KEYS if k in texs), None)
        msk = next((texs[k] for k in SKY_MASK_KEYS if k in texs), None)
        out[mk] = (col, msk)
    return out


def merge_sky(glb_path, sky_dir):
    # Find sky .owmdl
    mdl_path = None
    for dp, _, fs in os.walk(sky_dir):
        for f in fs:
            if f.endswith(".owmdl"):
                mdl_path = os.path.join(dp, f)
                break
        if mdl_path:
            break
    if not mdl_path:
        print(f"  No sky .owmdl in {sky_dir}")
        return

    def_mat, subs = o.read_owmdl(mdl_path)
    if not subs:
        print(f"  Empty sky model {mdl_path}")
        return
    look = read_sky_look(def_mat)

    # Load existing GLB
    raw = open(glb_path, "rb").read()
    jl = struct.unpack_from("<I", raw, 12)[0]
    j = json.loads(raw[20:20 + jl])
    bl = struct.unpack_from("<I", raw, 20 + jl)[0]
    buf = bytearray(raw[20 + jl + 8:20 + jl + 8 + bl])

    # Remove any previously merged skybox node/mesh? (Clean on fresh GLB)
    # Compute map center from existing node translations
    pts = [n["translation"] for n in j.get("nodes", []) if "translation" in n and max(abs(x) for x in n["translation"]) < 400]
    center = np.median(pts, 0) if pts else np.zeros(3)

    # Compute skybox extent and scale miniature sky domes (< 300m radius) up to ~700m radius
    all_v = np.concatenate([s[1] for s in subs])
    sky_ext = float(np.max(all_v.max(0) - all_v.min(0)))
    sky_scale = 1.0 if sky_ext >= 400.0 else (1200.0 / max(sky_ext, 1.0))

    def pad4():
        while len(buf) % 4:
            buf.append(0)

    def add_bv(data, target=None):
        pad4()
        off = len(buf)
        buf.extend(data)
        bv = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target is not None:
            bv["target"] = target
        j["bufferViews"].append(bv)
        return len(j["bufferViews"]) - 1

    def add_acc(arr, comp_type, atype, target=None, minmax=False):
        bvi = add_bv(arr.tobytes(), target)
        a = {"bufferView": bvi, "componentType": comp_type, "count": len(arr), "type": atype}
        if minmax:
            a["min"] = [float(x) for x in arr.min(0)]
            a["max"] = [float(x) for x in arr.max(0)]
        j["accessors"].append(a)
        return len(j["accessors"]) - 1

    ext_used = j.setdefault("extensionsUsed", [])
    if "KHR_materials_unlit" not in ext_used:
        ext_used.append("KHR_materials_unlit")

    prims = []
    added_tex = 0
    for mk, P, N, U, T in subs:
        col_path, msk_path = look.get(mk, (None, None))
        if not col_path:
            continue
        im = Image.open(col_path).convert("RGBA")
        has_a = False
        if msk_path:
            mim = Image.open(msk_path).convert("L")
            if mim.size != im.size:
                mim = mim.resize(im.size, Image.BILINEAR)
            im.putalpha(mim)
            has_a = bool((np.asarray(im)[..., 3] < 250).any())
        else:
            has_a = bool((np.asarray(im)[..., 3] < 250).any())
        # Cap skybox texture to 1024px
        if max(im.size) > 1024:
            im.thumbnail((1024, 1024), Image.LANCZOS)
        bio = io.BytesIO()
        if has_a:
            im.save(bio, "WEBP", quality=82, method=4)
            mime = "image/webp"
        else:
            im.convert("RGB").save(bio, "JPEG", quality=85)
            mime = "image/jpeg"
        bvi = add_bv(bio.getvalue())
        j.setdefault("images", []).append({"bufferView": bvi, "mimeType": mime, "name": "sky_" + os.path.splitext(os.path.basename(col_path))[0]})
        img_i = len(j["images"]) - 1
        j.setdefault("textures", []).append({"source": img_i, "sampler": 0})
        tex_i = len(j["textures"]) - 1
        added_tex += 1

        mat = {
            "name": f"sky_{added_tex}",
            "doubleSided": True,
            "extensions": {"KHR_materials_unlit": {}},
            "pbrMetallicRoughness": {"baseColorTexture": {"index": tex_i}, "metallicFactor": 0, "roughnessFactor": 1},
        }
        if has_a:
            mat["alphaMode"] = "BLEND"
        j["materials"].append(mat)
        mat_i = len(j["materials"]) - 1

        # Scale & center skybox around map center
        Pw = (P * sky_scale + np.array([center[0], center[1] - 20.0, center[2]])).astype("<f4")
        Nf = N.astype("<f4")
        Uf = U.astype("<f4")
        Tf = T.reshape(-1).astype("<u4")
        prims.append({
            "attributes": {
                "POSITION": add_acc(Pw, 5126, "VEC3", 34962, minmax=True),
                "NORMAL": add_acc(Nf, 5126, "VEC3", 34962),
                "TEXCOORD_0": add_acc(Uf, 5126, "VEC2", 34962),
            },
            "indices": add_acc(Tf, 5125, "SCALAR", 34963),
            "material": mat_i,
        })

    if not prims:
        print(f"  No textured sky primitives for {glb_path}")
        return

    j["meshes"].append({"name": "ow_skybox", "primitives": prims})
    mi = len(j["meshes"]) - 1
    j["nodes"].append({"name": "ow_skybox", "mesh": mi})
    ni = len(j["nodes"]) - 1
    root_node = j["nodes"][0]
    if "children" in root_node:
        root_node["children"].append(ni)
    else:
        j["scenes"][0]["nodes"].append(ni)

    pad4()
    j["buffers"][0]["byteLength"] = len(buf)
    jb = json.dumps(j, separators=(",", ":")).encode("utf-8")
    while len(jb) % 4:
        jb += b" "
    new_len = 20 + len(jb) + 8 + len(buf)
    tmp = glb_path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(struct.pack("<4sIIII", b"glTF", 2, new_len, len(jb), 0x4E4F534A))
        f.write(jb)
        f.write(struct.pack("<II", len(buf), 0x004E4942))
        f.write(buf)
    os.replace(tmp, glb_path)
    print(f"  Merged skybox into {os.path.basename(glb_path)}: {len(prims)} prims, {added_tex} sky tex, scale={sky_scale:.1f}, total={new_len/1e6:.1f} MB")


if __name__ == "__main__":
    targets = [
        ("King's Row", "Night - Hybrid", "ow-kings-row.glb"),
        ("Hanamura", "Evening - Assault", "ow-hanamura.glb"),
        ("Ilios", "Morning - Control", "ow-ilios.glb"),
        ("Eichenwalde", "Morning - Hybrid", "ow-eichenwalde.glb"),
        ("Lijiang Tower", "Night - Control", "ow-lijiang-tower.glb"),
        ("Route 66", "Morning - Escort", "ow-route-66.glb"),
        ("Dorado", "Night - Escort", "ow-dorado.glb"),
        ("Hollywood", "Morning - Hybrid", "ow-hollywood.glb"),
        ("Watchpoint_ Gibraltar", "Morning - Escort", "ow-gibraltar.glb"),
        ("Temple of Anubis", "A03A - Assault", "ow-temple-of-anubis.glb"),
    ]
    for m, var, fname in targets:
        sdir = os.path.join(OW_ENVS, m, var, "Sky")
        if not os.path.isdir(sdir):
            # Fallback to first variant with a Sky folder
            mdir = os.path.join(OW_ENVS, m)
            if os.path.isdir(mdir):
                for sub in sorted(os.listdir(mdir)):
                    cand = os.path.join(mdir, sub, "Sky")
                    if os.path.isdir(cand):
                        sdir = cand
                        break
        glb = os.path.join(ROOT, "site", "placer-models", fname)
        if os.path.isdir(sdir) and os.path.isfile(glb):
            merge_sky(glb, sdir)
        else:
            print(f"  SKIP {fname}: sky_dir={sdir}")
    shutil.rmtree(os.path.dirname(OW_ENVS), ignore_errors=True)
    print("Cleaned ow-envs temp folder.")
