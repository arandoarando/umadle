"""Turn a Source 2 map (Deadlock, CS2, ...) into one .glb the stage placer can load.

    python tools/s2_to_glb.py <map.vpk> <game folder> [name] [game]
    python tools/s2_to_glb.py Maps/dl_hideout.vpk "E:/1. Games/steamapps/common/Deadlock/game/citadel" dl_hideout Deadlock

Source 2 maps are decoded by Source 2 Viewer's CLI (ValveResourceFormat, tools/source2viewer-cli/, release
21.1 from github.com/ValveResourceFormat/ValveResourceFormat), which exports the map's world nodes, props
and materials to glTF, loading materials and textures from the game's own pak01_dir.vpk through
<game folder>/gameinfo.gi. That export (Maps/<game>/<name>/export/, hundreds of MB of full-size PNGs) is
then cut down here to what the placer and tools/glb_stage.py use: positions, normals, UV0, vertex
colours and one base-colour texture per material (capped at MAX_TEX), in a single self-contained GLB.
Parallax windows (environment_parallax_layered) get their facade, blinds and room flattened into that
texture, from the game's pak (cached in Maps/<game>/<name>/layers/): the export's facade alone is black glass.

Units: the export is in metres at 1 unit = 1 inch; this rescales to Valve's architecture scale
(0.01905 m/unit) so Source 2 maps match the Source 1 ones from tools/source_to_glb.py. The spot is the
first info_team_spawn / info_player_start in the map's entities.
"""
import io, json, mmap, os, re, struct, subprocess, sys
import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt
from scipy.spatial import cKDTree
sys.path.insert(0, os.path.dirname(__file__))
import source_to_glb
from source_to_glb import GLB, ROOT, index_add, slug
from exr import read_exr

CLI = os.path.join(ROOT, "tools", "source2viewer-cli", "Source2Viewer-CLI.exe")
MAX_TEX = source_to_glb.MAX_TEX = 1024  # GLB.image's cap
# Baked light: the lightmap's irradiance (linear), which the game multiplies by the albedo, exposes and tone maps.
# Its exposure isn't in the map's files in a form that reproduces the game (fixed at 1, the hideout would be
# near black), so each map is exposed to put the light on the surfaces around the spawn at EXPOSURE_KEY.
# The placer GLB keeps the raw light, as linear floats per vertex (_LIGHT) and as a lightmap gamma-encoded
# over 0..LM_RANGE, with the exposure in each lit material's extras.s2.
EXPOSURE_KEY = 0.3
LM_RANGE = 1.0
CELL = 64  # metres: the squares the placer GLB's geometry is merged by
RESCALE = 0.01905 / 0.0254   # the export's 1 inch = 0.0254 m -> Valve's 16 units per foot
SKIP_SHADERS = {"cosmic_veil.vfx"}  # animated effect shells, not scenery
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path):
    """A .glb or .gltf: its JSON and its buffers (a list, by index)."""
    if path.endswith(".gltf"):
        j = json.load(open(path, encoding="utf-8"))
        d = os.path.dirname(path)
        bufs = []
        for bf in j["buffers"]:  # mapped, not read: dl_midtown's is 2.3 GB
            with open(os.path.join(d, bf["uri"]), "rb") as f:
                bufs.append(memoryview(mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)))
        return j, bufs
    with open(path, "rb") as f:  # mapped, not read: dl_midtown's is 2.3 GB
        data = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
    jl = struct.unpack_from("<I", data, 12)[0]
    j = json.loads(data[20:20 + jl])
    off = 20 + jl
    bl = struct.unpack_from("<I", data, off)[0]
    return j, [memoryview(data)[off + 8:off + 8 + bl]]


def accessor(j, b, i):
    a = j["accessors"][i]
    v = j["bufferViews"][a["bufferView"]]
    dt, n = np.dtype(CT[a["componentType"]]), NC[a["type"]]
    start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = v.get("byteStride") or dt.itemsize * n
    raw = np.frombuffer(b[v.get("buffer", 0)], np.uint8, count=stride * (a["count"] - 1) + dt.itemsize * n, offset=start)
    out = np.lib.stride_tricks.as_strided(raw, (a["count"], dt.itemsize * n), (stride, 1)).copy().view(dt).reshape(a["count"], n)
    out = out.astype(np.float32)  # float32 throughout: 31M triangles of float64 didn't fit in 10 GB
    if a.get("normalized"):
        out /= {np.int8: 127, np.uint8: 255, np.int16: 32767, np.uint16: 65535}[dt.type]
        out = np.maximum(out, -1)
    return out if n > 1 else out[:, 0]


def node_matrix(n):
    if "matrix" in n: return np.array(n["matrix"], np.float64).reshape(4, 4).T
    M = np.eye(4)
    if "scale" in n: M = np.diag(list(n["scale"]) + [1]) @ M
    if "rotation" in n:
        x, y, z, w = n["rotation"]
        R = np.eye(4)
        R[:3, :3] = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]
        M = R @ M
    if "translation" in n:
        T = np.eye(4); T[:3, 3] = n["translation"]
        M = T @ M
    return M


def export(vpk, game, out_dir):
    """Run the CLI once; reuse its export after that. A .glb, or for maps past glTF's 2 GiB binary chunk
    (dl_midtown) a .gltf with separate .bin buffers."""
    name = os.path.splitext(os.path.basename(vpk))[0]
    for fmt in ("glb", "gltf"):
        path = os.path.join(out_dir, "maps", f"{name}.{fmt}")
        if os.path.exists(path): return path
    os.makedirs(out_dir, exist_ok=True)  # also the CLI's working folder, for its exceptions.txt
    for fmt in ("glb", "gltf"):
        path = os.path.join(out_dir, "maps", f"{name}.{fmt}")
        r = subprocess.run([CLI, "-i", vpk, "--game", game, "-f", f"maps/{name}.vmap_c", "-o", out_dir,
                            "--gltf_export_format", fmt, "--gltf_textures_adapt", "--threads", "8", "-q"], cwd=out_dir)
        if os.path.exists(path): return path
    raise RuntimeError(f"Source 2 Viewer exported nothing for {vpk} (exit {r.returncode})")


def spawn(vpk, game, tmp):
    """The first player spawn's origin, in Source 2 units (Z up)."""
    subprocess.run([CLI, "-i", vpk, "--game", game, "-e", "vents_c", "-d", "-o", tmp, "-q"], check=True,
                   stdout=subprocess.DEVNULL)
    for dp, _, fs in os.walk(tmp):
        for f in fs:
            if not f.endswith(".vents"): continue
            text = open(os.path.join(dp, f), encoding="utf-8", errors="replace").read()
            for block in re.split(r"====\d+====", text):
                if re.search(r'classname\s+"(info_team_spawn|info_player_start|info_player_terrorist)"', block):
                    m = re.search(r"origin\s+\[\s*([-\d.e]+),\s*([-\d.e]+),\s*([-\d.e]+)\s*\]", block)
                    if m: return [float(m[1]), float(m[2]), float(m[3])]
    return None


def convert(vpk, game, dst, out_dir, spot=None):
    src = export(vpk, game, out_dir)
    img_dir = os.path.dirname(src)
    j, b = read_glb(src)
    out = GLB(os.path.splitext(os.path.basename(vpk))[0])
    out.j["asset"]["generator"] = "uma3d s2_to_glb (via Source 2 Viewer)"

    # Materials: base colour + tint only (parallax windows: their layers flattened into one base colour).
    tex_cache, mat_map = {}, {}
    def texture(ti, alpha):
        key = (ti, alpha)
        if key not in tex_cache:
            img = j["images"][j["textures"][ti]["source"]]
            im = Image.open(os.path.join(img_dir, img["uri"]))
            im.load()
            if alpha and (im.mode not in ("RGBA", "LA") or im.getchannel("A").getextrema()[0] == 255): alpha = False
            tex_cache[key] = out.image(im, img.get("name", img["uri"]), alpha)
        return tex_cache[key]
    layer_dir = os.path.join(os.path.dirname(out_dir), "layers")  # the window layers the export leaves out
    flat_cache = {}
    def parallax(vm, factor):  # a parallax window's layers flattened into one texture (see parallax_albedo)
        """(texture, the factor that's left for the material), or None to fall back on the export's."""
        fetch = lambda path: game_texture(game, path, layer_dir)
        name = vm.get("Name")
        if name not in flat_cache: flat_cache[name] = parallax_albedo(vm, fetch)
        if flat_cache[name] is None: return None
        im, tinted = flat_cache[name]
        tint = tuple(round(float(x), 3) for x in factor[:3])
        if not tinted or tint == (1, 1, 1): tint = None  # one texture for every instance
        key = ("parallax", name, tint)
        if key not in tex_cache:
            if tint is not None: im = parallax_albedo(vm, fetch, tint)[0]
            tex_cache[key] = out.image(im, os.path.basename(name or "window") + ("" if tint is None else f" {tint}"), False)
        return tex_cache[key], [1, 1, 1, factor[3]]
    def material(mi):
        if mi in mat_map: return mat_map[mi]
        m = j["materials"][mi]
        vm = m.get("extras", {}).get("vmat", {})
        if vm.get("ShaderName") in SKIP_SHADERS:
            mat_map[mi] = None; return None
        pbr = m.get("pbrMetallicRoughness", {})
        mode = m.get("alphaMode", "OPAQUE")
        nm = {"name": vm.get("Name", m.get("name", "")).rsplit("/", 1)[-1].replace(".vmat", ""),
              "pbrMetallicRoughness": {"baseColorFactor": pbr.get("baseColorFactor", [1, 1, 1, 1]),
                                       "metallicFactor": 0, "roughnessFactor": 1}}
        flat = parallax(vm, nm["pbrMetallicRoughness"]["baseColorFactor"]) if vm.get("ShaderName") == PARALLAX else None
        if flat is not None:
            nm["pbrMetallicRoughness"]["baseColorTexture"] = {"index": flat[0]}
            nm["pbrMetallicRoughness"]["baseColorFactor"] = flat[1]
        elif "baseColorTexture" in pbr:
            nm["pbrMetallicRoughness"]["baseColorTexture"] = {"index": texture(pbr["baseColorTexture"]["index"], mode != "OPAQUE")}
        if mode != "OPAQUE": nm["alphaMode"] = mode
        if mode == "MASK": nm["alphaCutoff"] = m.get("alphaCutoff", 0.5)
        if m.get("doubleSided") or vm.get("IntParams", {}).get("F_RENDER_BACKFACES"): nm["doubleSided"] = True
        out.j["materials"].append(nm)
        mat_map[mi] = len(out.j["materials"]) - 1
        return mat_map[mi]

    def vertex_tint(mi):
        vm = j["materials"][mi].get("extras", {}).get("vmat", {})
        if not vm.get("IntParams", {}).get("F_VERTEX_COLOR"): return 0
        return float(np.clip(vm.get("FloatParams", {}).get("g_fVertexColorStrength1", 1), 0, 1))

    # World transforms; skinned meshes sit where their first joint's bind pose puts them.
    world = {}
    def walk(i, M):
        n = j["nodes"][i]
        W = M @ node_matrix(n)
        world[i] = W
        for c in n.get("children", []): walk(c, W)
    for r in j["scenes"][j.get("scene", 0)]["nodes"]: walk(r, np.eye(4))
    S = np.diag([RESCALE, RESCALE, RESCALE, 1.0])
    lm = load_lightmap(vpk, game, out_dir)

    # Pass 1: every primitive, with its lightmap UVs where the world compiler gave it some.
    records = []
    for ni, W in world.items():
        n = j["nodes"][ni]
        if "mesh" not in n: continue
        if "skin" in n:
            sk = j["skins"][n["skin"]]
            ibm = accessor(j, b, sk["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)[0] if "inverseBindMatrices" in sk else np.eye(4)
            W = world.get(sk["joints"][0], np.eye(4)) @ ibm
        M = S @ W
        mesh = j["meshes"][n["mesh"]]
        world_node = bool(re.match(r"n\d+_lr\d+_", mesh.get("name", "") or n.get("name", "")))
        prims = []
        for p in mesh["primitives"]:
            if p.get("mode", 4) != 4 or "material" not in p: continue
            if material(p["material"]) is None: continue
            at = p["attributes"]
            pos = accessor(j, b, at["POSITION"])
            tris = accessor(j, b, p["indices"]).astype(np.int64).reshape(-1, 3) if "indices" in p else np.arange(len(pos)).reshape(-1, 3)
            # Primitives of one mesh share a vertex buffer: keep only the vertices this one uses.
            used, tris = np.unique(tris, return_inverse=True)
            tris = tris.reshape(-1, 3).astype(np.int32)
            pos = pos[used]
            uv = accessor(j, b, at["TEXCOORD_0"])[used] if "TEXCOORD_0" in at else np.zeros((len(pos), 2), np.float32)
            nrm = accessor(j, b, at["NORMAL"])[used] if "NORMAL" in at else None
            # Vertex colour is a tint only where the material says so (F_VERTEX_COLOR, scaled by
            # g_fVertexColorStrength1); layered/blended environment shaders keep their blend weights in it,
            # which as a tint turns whole floors black.
            col = None
            tint = vertex_tint(p["material"])
            if "COLOR_0" in at and tint:
                col = accessor(j, b, at["COLOR_0"])[used].astype(np.float32)
                if col.shape[1] == 3: col = np.hstack([col, np.ones((len(col), 1), np.float32)])
                col[:, :3] = 1 + (col[:, :3] - 1) * tint
                if np.allclose(col, 1, atol=2e-3): col = None
            # World meshes: the lightmap UV is the "texcoord" stream (semantic index 3), which the exporter
            # numbers after the material's own UV sets, so it's the last plain TEXCOORD_n past 0.
            luv = None
            if world_node and lm is not None:
                sets = sorted(int(k[9:]) for k in at if re.fullmatch(r"TEXCOORD_\d+", k) and k != "TEXCOORD_0")
                if sets:
                    luv = accessor(j, b, at[f"TEXCOORD_{sets[-1]}"])[used]
                    if np.ptp(luv, 0).max() < 1e-6: luv = None
            Mw = M[:3, :3]
            wpos = (pos @ Mw.T + M[:3, 3]).astype(np.float32)
            wn = None
            if nrm is not None:
                wn = (nrm @ np.linalg.inv(Mw)).astype(np.float32)
                wn /= np.maximum(np.linalg.norm(wn, axis=1, keepdims=True), 1e-9)
            del pos, nrm
            prims.append({"mi": p["material"], "uv": uv, "tris": tris, "col": col,
                          "luv": luv, "wpos": wpos, "wn": wn})
        if prims: records.append((n.get("name", ""), mesh.get("name", ""), M, prims))

    # Pass 2: the light. Lightmapped surfaces sample the game's irradiance; everything else (props, decals)
    # takes the light of the lightmapped surfaces nearest it, facing the same way.
    if lm is not None:
        dpos, dn, dl = [], [], []
        for _, _, _, prims in records:
            for p in prims:
                if p["luv"] is None: continue
                p["lmv"] = sample(lm["hdr"], p["luv"])
                if p["lmv"].max() <= 0: p["luv"] = None; continue
                dpos.append(p["wpos"]); dl.append(p["lmv"])
                dn.append(p["wn"] if p["wn"] is not None else np.tile(np.float32([0, 1, 0]), (len(p["wpos"]), 1)))
        dpos, dn, dl = np.concatenate(dpos), np.concatenate(dn), np.concatenate(dl)
        tree = cKDTree(dpos)
        for _, _, _, prims in records:
            for p in prims:
                if p["luv"] is not None: continue
                d, ix = tree.query(p["wpos"], k=12, workers=-1)
                facing = 0.25 + np.clip((dn[ix] * (p["wn"][:, None, :] if p["wn"] is not None else 0)).sum(-1), 0, 1) \
                    if p["wn"] is not None else np.ones_like(d)
                w = facing / (d * d + 0.05)
                p["light"] = ((dl[ix] * w[..., None]).sum(1) / w.sum(1)[:, None]).astype(np.float32)
        # Exposure: the median light on what's within 10 m of the spawn (by vertex: dense where the detail is).
        exposure = 1.0
        if spot is not None:
            near = np.linalg.norm(dpos - spot, axis=1) < 10
            if near.sum() > 100:
                exposure = float(np.clip(EXPOSURE_KEY / max(float(np.median(dl[near] @ [0.2126, 0.7152, 0.0722])), 1e-4), 0.25, 32))
        print(f"  light: {len(dpos):,} lightmapped vertices, lightmap {lm['hdr'].shape[1]}x{lm['hdr'].shape[0]}, exposure {exposure:.2f}")

    # Pass 3: write.
    lm_tex = None
    if lm is not None:
        buf = io.BytesIO()
        Image.fromarray(lm["enc"]).save(buf, "JPEG", quality=92, subsampling=0)
        out.j["images"].append({"bufferView": out.view(buf.getvalue()), "mimeType": "image/jpeg", "name": "lightmap"})
        out.j["samplers"].append({"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071})
        out.j["textures"].append({"source": len(out.j["images"]) - 1, "sampler": len(out.j["samplers"]) - 1})
        lm_tex = len(out.j["textures"]) - 1
    lit_mats, tris_out = {}, 0
    def lit_material(mi, kind):
        if (mi, kind) not in lit_mats:
            base = dict(out.j["materials"][material(mi)])
            if kind == "lightmap": base["extras"] = {"s2": {"lightmap": lm_tex, "range": LM_RANGE, "exposure": round(exposure, 3)}}
            elif kind == "vertex": base["extras"] = {"s2": {"vertexLight": True, "exposure": round(exposure, 3)}}
            out.j["materials"].append(base)
            lit_mats[(mi, kind)] = len(out.j["materials"]) - 1
        return lit_mats[(mi, kind)]
    # Everything is baked into world space and merged by material within CELL-metre squares (a few thousand
    # draws, not one per prop, and still cullable), in pieces of at most 65535 vertices for 16-bit indices.
    # Positions are 16-bit per piece (KHR_mesh_quantization, the node's translation/scale undoes it), and
    # surfaces carrying the bake have no normals: the placer draws them unlit and glb_stage takes their
    # light from the file. dl_midtown is 31M triangles; as floats with normals, one node per mesh, it was a
    # 2.3 GB file no browser would fetch.
    def acc(arr, kind, target=34962, normalized=False, minmax=None):
        ct = {np.float32: 5126, np.uint16: 5123, np.uint32: 5125, np.int16: 5122, np.uint8: 5121, np.int8: 5120}[arr.dtype.type]
        comps = NC[kind]
        data = np.ascontiguousarray(arr).reshape(len(arr), -1)
        row = data.itemsize * comps
        if target == 34962 and row % 4:  # vertex attributes: rows padded to 4 bytes
            padded = np.zeros((len(arr), (row + 3) // 4 * 4), np.uint8)
            padded[:, :row] = data.view(np.uint8).reshape(len(arr), row)
            v = out.view(padded.tobytes(), target)
            out.j["bufferViews"][v]["byteStride"] = padded.shape[1]
        else:
            v = out.view(data.tobytes(), target)
        a = {"bufferView": v, "componentType": ct, "count": len(arr), "type": kind}
        if normalized: a["normalized"] = True
        if minmax is not None: a["min"], a["max"] = minmax
        out.j["accessors"].append(a)
        return len(out.j["accessors"]) - 1

    bins = {}
    for name, mesh_name, M, prims in records:
        flip = np.linalg.det(M[:3, :3]) < 0
        for p in prims:
            kind = None if lm is None else "lightmap" if p["luv"] is not None else "vertex"
            mat = lit_material(p["mi"], kind) if kind else material(p["mi"])
            cx, cz = np.floor(p["wpos"].mean(0)[[0, 2]] / CELL).astype(int)
            tris = p["tris"][:, ::-1] if flip else p["tris"]
            for a in range(0, len(tris), 21845):  # at most 65535 vertices a piece
                t = tris[a:a + 21845]
                if len(tris) > 21845:
                    used, t = np.unique(t, return_inverse=True)
                    t = t.reshape(-1, 3)
                else:
                    used = slice(None)
                bins.setdefault((mat, kind, int(cx), int(cz)), []).append((p, used, t))

    def flush(mat, kind, parts, label):
        nonlocal tris_out
        P = np.concatenate([p["wpos"][u] for p, u, _ in parts])
        off = np.cumsum([0] + [len(p["wpos"][u]) for p, u, _ in parts[:-1]])
        T = np.concatenate([t + o for (_, _, t), o in zip(parts, off)])
        lo, hi = P.min(0), P.max(0)
        center, half = (lo + hi) / 2, np.maximum((hi - lo) / 2, 1e-4)
        q = np.round((P - center) / half * 32767).astype(np.int16)
        attrs = {"POSITION": acc(q, "VEC3", normalized=True, minmax=(q.min(0).tolist(), q.max(0).tolist())),
                 "TEXCOORD_0": acc(np.concatenate([p["uv"][u] for p, u, _ in parts]).astype(np.float32), "VEC2")}
        if any(p["col"] is not None for p, _, _ in parts):
            C = np.concatenate([p["col"][u] if p["col"] is not None else np.ones((len(p["wpos"][u]), 4)) for p, u, _ in parts])
            attrs["COLOR_0"] = acc(np.round(np.clip(C, 0, 1) * 255).astype(np.uint8), "VEC4", normalized=True)
        if kind == "lightmap":
            L = np.concatenate([p["luv"][u] for p, u, _ in parts])
            attrs["TEXCOORD_1"] = acc(np.round(np.clip(L, 0, 1) * 65535).astype(np.uint16), "VEC2", normalized=True)
        elif kind == "vertex":
            attrs["_LIGHT"] = acc(np.concatenate([p["light"][u] for p, u, _ in parts]).astype(np.float32), "VEC3")
        elif all(p["wn"] is not None for p, _, _ in parts):
            N = np.concatenate([p["wn"][u] for p, u, _ in parts])
            attrs["NORMAL"] = acc(np.round(np.clip(N, -1, 1) * 127).astype(np.int8), "VEC3", normalized=True)
        prim = {"attributes": attrs, "indices": acc(T.astype(np.uint16).ravel(), "SCALAR", 34963), "material": mat}
        out.add_node({"name": label, "mesh": out.add_mesh(label, [prim]),
                      "translation": center.tolist(), "scale": half.tolist()})
        tris_out += len(T)

    for (mat, kind, cx, cz), items in bins.items():
        label = f"{out.j['materials'][mat]['name']}_{cx}_{cz}"
        parts, nv = [], 0
        for it in items:
            n = len(it[0]["wpos"][it[1]])
            if parts and nv + n > 65535:
                flush(mat, kind, parts, label); parts, nv = [], 0
            parts.append(it); nv += n
        if parts: flush(mat, kind, parts, label)
    out.j["extensionsUsed"] = out.j["extensionsRequired"] = ["KHR_mesh_quantization"]
    # The plain materials only served as templates for the lit ones when there's a lightmap.
    out.write(dst)
    print(f"  {len(out.j['nodes']) - 1} nodes, {tris_out:,} triangles, {len(out.j['materials'])} materials, "
          f"{len(out.j['images'])} textures -> {os.path.getsize(dst) / 1e6:.1f} MB")


def load_lightmap(vpk, game, out_dir):
    """The map's baked irradiance (directional_irradiance_sh2_dc: the SH's constant term, linear HDR), with
    each chart's edge texels smeared outward so filtering never pulls in the black between charts.
    Returns {"hdr": float16 (H, W, 3), "enc": uint8 (H, W, 3) = light^(1/2.2) / LM_RANGE}."""
    name = os.path.splitext(os.path.basename(vpk))[0]
    d = os.path.join(os.path.dirname(out_dir), "lightmaps")
    path = os.path.join(d, "maps", name, "lightmaps", "directional_irradiance_sh2_dc.exr")
    if not os.path.exists(path):
        subprocess.run([CLI, "-i", vpk, "--game", game, "-f", f"maps/{name}/lightmaps/directional_irradiance_sh2_dc.vtex_c",
                        "-d", "-o", d, "-q"], check=True, stdout=subprocess.DEVNULL)
    if not os.path.exists(path): return None
    a = read_exr(path)
    hdr = a[..., :3].astype(np.float16)
    del a
    empty = ~(hdr.max(-1) > 0)
    if empty.any():
        iy, ix = distance_transform_edt(empty, return_distances=False, return_indices=True)
        hdr = hdr[iy, ix]
        del iy, ix
    enc = np.empty(hdr.shape, np.uint8)
    for y in range(0, hdr.shape[0], 512):
        g = np.power(np.maximum(hdr[y:y + 512].astype(np.float32), 0), 1 / 2.2) / LM_RANGE
        enc[y:y + 512] = np.round(np.clip(g, 0, 1) * 255)
    return {"hdr": hdr, "enc": enc}


PARALLAX = "environment_parallax_layered.vfx"
GLOW = 0.35  # how much of a parallax window's self-illumination goes into its albedo (lit rooms read as lit)


def game_texture(game, path, cache):
    """A texture from the game's own pak (its .vtex path, as in a vmat's TextureParams), as a PIL image, decoded
    once by Source 2 Viewer into cache/. None if the pak doesn't have it."""
    png = os.path.join(cache, os.path.splitext(path)[0] + ".png")
    if not os.path.exists(png):
        subprocess.run([CLI, "-i", os.path.join(game, "pak01_dir.vpk"), "-f", path + "_c", "-d", "-o", cache, "-q"],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not os.path.exists(png): return None
    im = Image.open(png); im.load()
    return im


def parallax_albedo(vm, fetch, tint=None):
    """environment_parallax_layered (Deadlock's windows) draws three layers: the facade (g_tColor, opaque where
    g_tMask is white), then a frame / blind / shade (g_tColor2, opaque where g_tMask2 is), then the room behind
    (g_tColor3), each layer pushed back by parallax and lit rooms glowing (the colour's alpha, or a constant
    self-illum mask, times g_flEmissiveLevel2/3 and g_vEmissiveTint2/3). The export keeps only the facade, black
    or see-through where the glass is, so the windows came out black. This flattens the three into one albedo
    on the facade's UVs; a layer mapped on the secondary UVs (which the stage doesn't carry) fills with its mean.
    tint: the instance's colour (linear RGB, the export's baseColorFactor), which the game applies per layer as
    vertex colour (g_fVertexColorStrength1/2/3: mostly the facade, seldom the room), so it's baked in here
    rather than left to multiply the whole window.
    fetch(texture param name) -> PIL image or None. Returns (RGB image, whether a tint changes it), or None if
    the facade is missing."""
    T, V = vm.get("TextureParams", {}), vm.get("VectorParams", {})
    I, F = vm.get("IntParams", {}), vm.get("FloatParams", {})
    def get(k):
        im = fetch(T[k]) if k in T else None
        return None if im is None else np.asarray(im.convert("RGBA"), np.float32) / 255
    c1 = get("g_tColor")
    if c1 is None: return None
    H, W = c1.shape[:2]
    if max(H, W) > MAX_TEX:
        s = MAX_TEX / max(H, W); H, W = max(1, round(H * s)), max(1, round(W * s))
    def fit(a):  # onto the facade's grid (all three share its UVs unless on the secondary set)
        if a.shape[:2] == (H, W): return a
        return np.asarray(Image.fromarray(np.uint8(np.clip(a, 0, 1) * 255 + 0.5)).resize((W, H), Image.BILINEAR), np.float32) / 255
    def look(c, n):  # g_vAlbedoContrastSaturationBrightness<n>
        con, sat, bri = (V.get(f"g_vAlbedoContrastSaturationBrightness{n}") or [1, 1, 1])[:3]
        lum = c @ np.float32([0.299, 0.587, 0.114])
        c = lum[..., None] + (c - lum[..., None]) * sat
        return np.clip((c - 0.5) * con + 0.5, 0, 1) * bri
    def glow(c, n, illum_key):  # self-illumination folded in: its albedo plus GLOW of its emission
        level = F.get(f"g_flEmissiveLevel{n}", 0) or 0
        rgb = look(c[..., :3], n)
        if level <= 0: return rgb
        k = V.get(illum_key)
        mask = c[..., 3:4] if k is None else np.float32(k[0])
        return np.clip(rgb + GLOW * level * c[..., :3] * mask * np.float32((V.get(f"g_vEmissiveTint{n}") or [1, 1, 1])[:3]), 0, 1)
    def layer(n, ck, mk, illum_key):  # (rgb, opacity), each full-size or a mean
        c, m = get(ck), get(mk) if mk else None
        if c is None: return np.zeros(3, np.float32), np.float32(0 if mk else 1)
        rgb = glow(c, n, illum_key)
        o = m[..., 0] if m is not None else np.ones(c.shape[:2], np.float32)
        if I.get(f"g_bLayer{n}UseSecondaryUV"):
            if o.shape != rgb.shape[:2]: o = np.full(rgb.shape[:2], o.mean(), np.float32)
            w = o.sum()
            return (rgb.reshape(-1, 3).mean(0) if w < 1e-6 else (rgb * o[..., None]).reshape(-1, 3).sum(0) / w), np.float32(o.mean() if mk else 1)
        return fit(rgb), fit(np.repeat(o[..., None], 3, -1))[..., :1]
    m1 = get("g_tMask")
    rgb1 = fit(look(c1[..., :3], 1))
    o1 = fit(np.repeat(m1[..., :1], 3, -1))[..., :1] if m1 is not None else fit(np.repeat(c1[..., 3:4], 3, -1))[..., :1]
    rgb2, o2 = layer(2, "g_tColor2", "g_tMask2", "TextureSelfIllumMask2")
    rgb3, _ = layer(3, "g_tColor3", None, "TextureLayer3SelfIllumMask")
    # How much each layer shows, and how much of the instance's tint it takes (unset: the facade all, the rest none).
    show = [np.max(o1), np.max((1 - o1) * o2), np.max((1 - o1) * (1 - o2))]
    vcs = [float(np.clip(F.get(f"g_fVertexColorStrength{n}", n == 1), 0, 1)) for n in (1, 2, 3)]
    tinted = any(sh > 0.01 and v > 0 for sh, v in zip(show, vcs))
    if tint is not None:
        t = np.float32(np.clip(tint[:3], 0, None)) ** (1 / 2.2)  # linear tint on sRGB texels
        rgb1, rgb2, rgb3 = (c * (1 + (t - 1) * v) for c, v in zip((rgb1, rgb2, rgb3), vcs))
    back = rgb2 * o2 + rgb3 * (1 - o2)
    out = rgb1 * o1 + back * (1 - o1)
    out = np.broadcast_to(out, (H, W, 3))
    return Image.fromarray(np.uint8(np.clip(out, 0, 1) * 255 + 0.5), "RGB"), tinted


def sample(img, uv):
    """Bilinear lookup of an (H, W, C) image at glTF UVs (0,0 = the image's top left)."""
    h, w = img.shape[:2]
    x = np.clip(uv[:, 0] * w - 0.5, 0, w - 1)
    y = np.clip(uv[:, 1] * h - 0.5, 0, h - 1)
    x0, y0 = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    x1, y1 = np.minimum(x0 + 1, w - 1), np.minimum(y0 + 1, h - 1)
    fx, fy = (x - x0)[:, None], (y - y0)[:, None]
    f = lambda yy, xx: img[yy, xx].astype(np.float32)
    return (f(y0, x0) * (1 - fx) + f(y0, x1) * fx) * (1 - fy) + (f(y1, x0) * (1 - fx) + f(y1, x1) * fx) * fy


if __name__ == "__main__":
    vpk, game = sys.argv[1], sys.argv[2]
    name = sys.argv[3] if len(sys.argv) > 3 else os.path.splitext(os.path.basename(vpk))[0]
    game_name = sys.argv[4] if len(sys.argv) > 4 else "Deadlock"
    out_dir = os.path.join(ROOT, "Maps", game_name, name, "export")
    file = slug(name) + ".glb"
    dst = os.path.join(ROOT, "site", "placer-models", file)
    print(f"== {game_name} / {name}")
    o = spawn(vpk, game, os.path.join(out_dir, "entities"))
    # Source (x, y, z), Z up -> glTF axes in metres. Source 2 Viewer exports Source (x, y, z) as glTF (y, z, x)
    # (not source_to_glb's (x, z, -y)), so the spot follows the export.
    spot = [round(c * 0.01905, 2) for c in (o[1], o[2], o[0])] if o else None
    convert(vpk, game, dst, out_dir, np.array(spot) if spot else None)
    try: source = os.path.relpath(vpk, ROOT)
    except ValueError: source = os.path.abspath(vpk)  # another drive (e.g. the game's own install)
    index_add(file, name, game_name, source.replace("\\", "/") + ", spot = a player start", spot)
    print("  spot", spot)
