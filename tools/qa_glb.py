"""Reusable QA validator for extracted stage GLBs.
Checks:
- GLB header & chunk lengths
- All accessor, bufferView, material, texture, image, node indices in bounds
- Source 2 `extras.s2.lightmap < len(textures)`
- Bounding box (min, max, size in metres)
- Texture count, resolutions, and any <= 8x8 placeholder textures
- Untextured material count
- Triangle count and file size
"""
import io, json, math, os, struct, sys
import numpy as np
from PIL import Image


def node_matrix(n):
    if "matrix" in n:
        return np.array(n["matrix"], np.float64).reshape(4, 4).T
    M = np.eye(4)
    if "scale" in n:
        M = np.diag(list(n["scale"]) + [1.0]) @ M
    if "rotation" in n:
        x, y, z, w = n["rotation"]
        R = np.eye(4)
        R[:3, :3] = [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
        M = R @ M
    if "translation" in n:
        T = np.eye(4)
        T[:3, 3] = n["translation"]
        M = T @ M
    return M


def check_glb(path):
    errors = []
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        magic, ver, length = struct.unpack("<III", f.read(12))
        if magic != 0x46546C67 or ver != 2:
            errors.append(f"Bad GLB header: magic={hex(magic)} ver={ver}")
        if length != size:
            errors.append(f"Header length {length} != file size {size}")
        jl, jt = struct.unpack("<II", f.read(8))
        if jt != 0x4E4F534A:
            errors.append(f"Bad JSON chunk type: {hex(jt)}")
        j = json.loads(f.read(jl))
        bl, bt = struct.unpack("<II", f.read(8))
        if bt != 0x004E4942:
            errors.append(f"Bad BIN chunk type: {hex(bt)}")
        b = f.read(bl)
        if len(b) != bl:
            errors.append(f"BIN chunk truncated: {len(b)} != {bl}")

    bvs = j.get("bufferViews", [])
    accs = j.get("accessors", [])
    mats = j.get("materials", [])
    texs = j.get("textures", [])
    imgs = j.get("images", [])
    meshes = j.get("meshes", [])
    nodes = j.get("nodes", [])

    for i, bv in enumerate(bvs):
        end = bv.get("byteOffset", 0) + bv["byteLength"]
        if end > len(b):
            errors.append(f"bufferView {i} out of bounds ({end} > {len(b)})")
    for i, a in enumerate(accs):
        if "bufferView" in a and a["bufferView"] >= len(bvs):
            errors.append(f"accessor {i} bad bufferView {a['bufferView']}")
    for i, t in enumerate(texs):
        if t.get("source", 0) >= len(imgs):
            errors.append(f"texture {i} bad source {t.get('source')}")
    for i, m in enumerate(mats):
        pbr = m.get("pbrMetallicRoughness", {})
        if "baseColorTexture" in pbr and pbr["baseColorTexture"]["index"] >= len(texs):
            errors.append(f"material {i} bad baseColorTexture {pbr['baseColorTexture']['index']}")
        s2 = m.get("extras", {}).get("s2")
        if isinstance(s2, dict) and "lightmap" in s2:
            if s2["lightmap"] is None or s2["lightmap"] >= len(texs):
                errors.append(f"material {i} bad extras.s2.lightmap {s2['lightmap']} >= {len(texs)}")

    # Compute world-space bounding box from mesh accessor min/max + node transforms
    world = {}
    def walk(ni, M):
        n = nodes[ni]
        W = M @ node_matrix(n)
        world[ni] = W
        for c in n.get("children", []):
            if c >= len(nodes):
                errors.append(f"node {ni} bad child {c}")
            else:
                walk(c, W)
    if j.get("scenes"):
        for r in j["scenes"][j.get("scene", 0)].get("nodes", []):
            walk(r, np.eye(4))

    gmin = np.array([math.inf, math.inf, math.inf])
    gmax = np.array([-math.inf, -math.inf, -math.inf])
    tris = 0
    for ni, W in world.items():
        n = nodes[ni]
        if "mesh" not in n:
            continue
        if n["mesh"] >= len(meshes):
            errors.append(f"node {ni} bad mesh {n['mesh']}")
            continue
        m = meshes[n["mesh"]]
        for pr in m.get("primitives", []):
            if "material" in pr and pr["material"] >= len(mats):
                errors.append(f"mesh {n['mesh']} bad material {pr['material']}")
            idx_a = pr.get("indices")
            if idx_a is not None:
                tris += accs[idx_a]["count"] // 3
            pos_a = accs[pr["attributes"]["POSITION"]]
            if "min" in pos_a and "max" in pos_a:
                lo = np.array(pos_a["min"], np.float64)
                hi = np.array(pos_a["max"], np.float64)
                if pos_a.get("normalized"):
                    denom = {5120: 127.0, 5121: 255.0, 5122: 32767.0, 5123: 65535.0}[pos_a["componentType"]]
                    lo = np.maximum(lo / denom, -1.0)
                    hi = np.maximum(hi / denom, -1.0)
                corners = np.array([[x, y, z, 1.0] for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])])
                wc = (corners @ W.T)[:, :3]
                gmin = np.minimum(gmin, wc.min(0))
                gmax = np.maximum(gmax, wc.max(0))

    # Check images
    tiny = []
    bad_imgs = 0
    sizes = []
    for i, im in enumerate(imgs):
        bv = bvs[im["bufferView"]]
        raw = b[bv["byteOffset"]:bv["byteOffset"] + bv["byteLength"]]
        try:
            pil = Image.open(io.BytesIO(raw))
            pil.load()
            sizes.append(pil.size)
            if pil.width <= 8 or pil.height <= 8:
                tiny.append((im.get("name", f"img_{i}"), pil.size))
        except Exception as e:
            bad_imgs += 1
            errors.append(f"image {i} decode error: {e}")

    untex = [m.get("name", f"mat_{i}") for i, m in enumerate(mats)
             if "baseColorTexture" not in m.get("pbrMetallicRoughness", {})]

    extent = gmax - gmin if np.all(np.isfinite(gmin)) else np.zeros(3)
    print(f"QA {os.path.basename(path)} ({size / 1e6:.1f} MB): "
          f"{len(meshes)} meshes, {len(nodes)} nodes, {tris:,} instanced tris, "
          f"{len(mats)} mats ({len(untex)} untex), {len(imgs)} imgs ({len(tiny)} <=8x8, {bad_imgs} bad)")
    print(f"   bbox min={[round(x, 1) for x in gmin]} max={[round(x, 1) for x in gmax]} size={[round(x, 1) for x in extent]} m")
    if untex:
        print(f"   untextured sample: {untex[:8]}")
    if tiny:
        print(f"   tiny <=8x8 sample: {tiny[:8]}")
    if errors:
        print(f"   ERRORS ({len(errors)}): {errors[:10]}")
        return False
    return True


if __name__ == "__main__":
    ok = True
    for p in sys.argv[1:]:
        ok = check_glb(p) and ok
    sys.exit(0 if ok else 1)
