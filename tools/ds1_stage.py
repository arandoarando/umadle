"""Build a Dark Souls (PTDE) map into a page backdrop: site/stages/<id>.glb plus its entry in
site/stages/stages.json.

    python tools/ds1_stage.py firelink-shrine [painted-world ...]

Each of stage.json's positions (up to 3) is its own stage: <id>, <id>-2, <id>-3.

Reads Maps/<id>/stage.json (saved by site/placer.html) for where she stands, and the map's sources
from site/placer-models/index.json (its "ds1" block: the .crg1 archive and the DrawParam folder),
plus Maps/Shaders/Shared (Mtd.mtdbnd, paramdef.paramdefbnd).

Lighting follows the game's own forward shader (as reimplemented by noclip.website, MIT; see
Maps/Shaders/Shared/noclip-source): per part, the DrawParam LightBank row gives a hemisphere
ambient plus three directional lights (lighting type 1) or a diffuse environment cubemap (type 3).
That's baked here into a per-vertex colour (_RAD), since normal maps aren't used. The page adds
the lightmaps (g_Lightmap), blends g_Diffuse/g_Diffuse_2 by vertex alpha, multiplies by vertex
colour, and applies the area's fog, light scattering and tone correction (site/backdrop.js).

Geometry: moved into the page's stage frame (her spot at the origin, her front +Z), then cut to
what the page can show. The game's own LOD face sets stand in for decimation by distance, and
single-sided faces that point away from every place the camera can be are dropped. The sky dome
goes in its own node ("sky"), which the page keeps centred on the camera.
"""
import io, json, math, os, struct, sys
from collections import Counter
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from ds1_formats import (read_crg1, read_bxf3, read_bnd3, read_tpf, read_flver, read_msb, read_mtd,
                         read_drawparams, read_cube_dds)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "site", "stages")
SHARED = os.path.join(ROOT, "Maps", "Shaders", "Shared")

LOD_NEAR, LOD_FAR = 25, 70   # metres: full detail inside LOD_NEAR, the game's LOD1 to LOD_FAR, LOD2 beyond
MAX_RANGE = 450              # nothing past this, bar the sky
CAMERA_REACH = 27            # the page's camera stays within this of her (9 m zoom x the widest duet)
CAMERA_CENTER = np.array([-0.22, 0.7, -0.15])
SKY_RADIUS = 380             # the sky dome is scaled to this (inside the camera's far plane)
TEX_MAX, TEX_FAR_MAX = 1024, 512
RAD_SCALE = 4.0              # _RAD is stored as normalised bytes over 0..RAD_SCALE
EXPOSURE_KEY = 0.16          # the light level the exposure brings her surroundings to; stage.json "exposure" overrides


def rot_matrix(rx, ry, rz):
    """MSB rotation in degrees, as the game applies it (noclip: translate * rotX * rotY * rotZ)."""
    def R(axis, a):
        c, s = math.cos(math.radians(a)), math.sin(math.radians(a))
        return {0: np.array([[1, 0, 0], [0, c, -s], [0, s, c]]),
                1: np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]]),
                2: np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])}[axis]
    return R(0, rx) @ R(1, ry) @ R(2, rz)


def dir_from_rot(rx, ry):
    """DrawParam light direction (noclip's calcDirFromRotXY), degrees."""
    sx, cx = math.sin(math.radians(rx)), math.cos(math.radians(rx))
    sy, cy = math.sin(math.radians(ry)), math.cos(math.radians(ry))
    return np.array([sy * cx, -sx, cy * cx])


def color(row, r, g, b, a):
    return np.array([row[r], row[g], row[b]], np.float64) / 255 * (row[a] / 100)


def sample_cube(cube, n):
    """Nearest-texel lookup of a (6, h, w, 3) cubemap by direction (D3D face layout)."""
    ax, ay, az = np.abs(n[:, 0]), np.abs(n[:, 1]), np.abs(n[:, 2])
    x, y, z = n[:, 0], n[:, 1], n[:, 2]
    face = np.where((ax >= ay) & (ax >= az), np.where(x > 0, 0, 1), np.where(ay >= az, np.where(y > 0, 2, 3), np.where(z > 0, 4, 5)))
    ma = np.maximum(np.maximum(ax, ay), az) + 1e-9
    sc = np.select([face == 0, face == 1, face == 2, face == 3, face == 4], [-z, z, x, x, x], -x)
    tc = np.select([face == 2, face == 3], [z, -z], -y)
    h, w = cube.shape[1:3]
    u = np.clip(((sc / ma + 1) / 2 * w).astype(int), 0, w - 1)
    v = np.clip(((tc / ma + 1) / 2 * h).astype(int), 0, h - 1)
    return cube[face, v, u]


def tone_correct_matrix(row):
    """ToneCorrectBank row -> 4x4 colour matrix (noclip's ToneCorrectParams.fill), applied as M @ [r g b 1]."""
    b = np.array([row["brightnessR"], row["brightnessG"], row["brightnessB"]])
    c = np.array([row["contrastR"], row["contrastG"], row["contrastB"]])
    adjust = np.eye(4)
    adjust[:3, :3] = np.diag(b * c)
    adjust[:3, 3] = 0.5 - 0.5 * c
    s = row["saturation"]
    lr, lg, lb = 0.3086 * (1 - s), 0.6094 * (1 - s), 0.0820 * (1 - s)
    sat = np.array([[lr + s, lg, lb, 0], [lr, lg + s, lb, 0], [lr, lg, lb + s, 0], [0, 0, 0, 1]])
    a = math.radians(row["hue"])
    k = np.ones(3) / math.sqrt(3)
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    hue = np.eye(4)
    hue[:3, :3] = np.eye(3) + math.sin(a) * K + (1 - math.cos(a)) * K @ K
    return hue @ sat @ adjust


class GLB:
    def __init__(self):
        self.bin = bytearray()
        self.j = {"asset": {"version": "2.0", "generator": "uma3d ds1_stage"}, "scene": 0, "scenes": [{"nodes": []}],
                  "nodes": [], "meshes": [], "materials": [], "textures": [], "images": [],
                  "samplers": [{"magFilter": 9729, "minFilter": 9987}], "accessors": [], "bufferViews": [], "buffers": [{}],
                  "extensionsUsed": ["KHR_mesh_quantization", "EXT_texture_webp"],
                  "extensionsRequired": ["KHR_mesh_quantization", "EXT_texture_webp"]}

    def view(self, data, target=None, stride=None):
        while len(self.bin) % 4: self.bin.append(0)
        v = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target: v["target"] = target
        if stride: v["byteStride"] = stride
        self.bin += data
        self.j["bufferViews"].append(v)
        return len(self.j["bufferViews"]) - 1

    def accessor(self, arr, kind, target=34962, normalized=False, minmax=None):
        ct = {np.float32: 5126, np.uint16: 5123, np.uint32: 5125, np.int16: 5122, np.uint8: 5121, np.int8: 5120}[arr.dtype.type]
        comps = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[kind]
        data = np.ascontiguousarray(arr).reshape(len(arr), -1)
        stride = None
        if target == 34962 and data.itemsize * comps % 4:  # vertex attributes: rows padded to 4 bytes
            row = data.itemsize * comps
            padded = np.zeros((len(arr), (row + 3) // 4 * 4), np.uint8)
            padded[:, :row] = data.view(np.uint8).reshape(len(arr), row)
            raw, stride = padded.tobytes(), padded.shape[1]
        else:
            raw = data.tobytes()
        a = {"bufferView": self.view(raw, target, stride), "componentType": ct, "count": len(arr), "type": kind}
        if normalized: a["normalized"] = True
        if minmax is not None: a["min"], a["max"] = minmax
        self.j["accessors"].append(a)
        return len(self.j["accessors"]) - 1

    def image(self, im, name):
        buf = io.BytesIO()
        im.save(buf, "WEBP", quality=82, method=5)
        self.j["images"].append({"bufferView": self.view(buf.getvalue()), "mimeType": "image/webp", "name": name})
        self.j["textures"].append({"sampler": 0, "extensions": {"EXT_texture_webp": {"source": len(self.j["images"]) - 1}}})
        return len(self.j["textures"]) - 1

    def write(self, path):
        while len(self.bin) % 4: self.bin.append(0)
        self.j["buffers"][0]["byteLength"] = len(self.bin)
        js = json.dumps(self.j, separators=(",", ":"), default=lambda o: o.item()).encode()
        js += b" " * (-len(js) % 4)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(self.bin)))
            f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
            f.write(struct.pack("<II", len(self.bin), 0x004E4942))
            f.write(self.bin)  # on its own: joined to the header it would be copied whole first


def write_full(groups, path):
    """The uncut geometry, one mesh per group in build order, for site/stage-cut.html."""
    glb = GLB()
    glb.j["extensionsUsed"] = glb.j["extensionsRequired"] = []
    glb.j["nodes"].append({"name": "full", "children": []})
    glb.j["scenes"][0]["nodes"].append(0)
    for key, g in groups.items():
        blend, cull, sky = key[3], key[6], key[7]
        glb.j["materials"].append({"extras": {"ds": {"blend": blend, "sky": sky}}, "doubleSided": not cull})
        pos = g["pos"].astype(np.float32)
        it = np.uint16 if len(pos) < 65536 else np.uint32
        glb.j["meshes"].append({"primitives": [{"attributes": {"POSITION": glb.accessor(pos, "VEC3", minmax=(pos.min(0).tolist(), pos.max(0).tolist()))},
                                                "indices": glb.accessor(g["tris"].astype(it).ravel(), "SCALAR", 34963),
                                                "material": len(glb.j["materials"]) - 1}]})
        glb.j["nodes"].append({"mesh": len(glb.j["meshes"]) - 1})
        glb.j["nodes"][0]["children"].append(len(glb.j["nodes"]) - 1)
    for k in ("textures", "images"): glb.j.pop(k)
    glb.write(path)


def tex_key(path):
    return path.replace("\\", "/").split("/")[-1].rsplit(".", 1)[0].lower()


def build(sid, k=0):
    """Position k of Maps/<sid>/stage.json: 0 is stage <sid>, 1 and 2 are <sid>-2 and <sid>-3."""
    stage = json.load(open(os.path.join(ROOT, "Maps", sid, "stage.json"), encoding="utf-8"))
    if k:
        stage = {**stage, **stage["positions"][k], "name": f"{stage.get('name') or sid} {k + 1}"}
        sid = f"{sid}-{k + 1}"
    os.makedirs(os.path.join(ROOT, "Maps", sid), exist_ok=True)
    entry = next(m for m in json.load(open(os.path.join(ROOT, "site", "placer-models", "index.json"), encoding="utf-8"))
                 if m["file"] == os.path.basename(stage["model"]))
    src = entry["ds1"]
    files = read_crg1(os.path.join(ROOT, src["archive"]))["Files"]
    mid = files_mid = next(k for k in files if k.endswith(".msb")).split("/")[-1][:3]  # "m10"
    models, parts = read_msb(next(v for k, v in files.items() if k.endswith(".msb")))
    flvers = {k.split("/")[-1][:7]: k for k in files if k.endswith(".flver.dcx")}
    mtds = {k.lower(): read_mtd(v) for k, v in read_bnd3(open(os.path.join(SHARED, "Mtd.mtdbnd"), "rb").read()).items()}
    dp_path = os.path.join(ROOT, src["drawparam"])
    banks = read_drawparams(open(dp_path, "rb").read(), open(os.path.join(SHARED, "paramdef.paramdefbnd"), "rb").read(), mid)
    dds = {}
    for k, v in files.items():
        if k.endswith(".tpfbhd"):
            for tpf in read_bxf3(v, files[k[:-3] + "bdt"]).values():
                dds.update({n.lower(): d for n, d in read_tpf(tpf).items()})
        elif k.endswith(".tpf.dcx"):
            dds.update({n.lower(): d for n, d in read_tpf(v).items()})
    cubes = {}

    def cube(no):
        name = f"envdif_{mid}_{no:03d}"
        if name not in cubes:
            cubes[name] = read_cube_dds(dds[name]) if name in dds else None
        return cubes[name]

    # Stage frame: three.js axes of the placer model (DS with X negated), her spot at the origin,
    # turned so her front is +Z. stage.json's spot is in Blender axes: [x, -z, y] of the three.js point.
    s = stage["spot"]
    spot = np.array([s[0], s[2], -s[1]]) * stage.get("scale", 1)
    f = math.radians(stage["facing"])
    turn = np.array([[math.cos(-f), 0, math.sin(-f)], [0, 1, 0], [-math.sin(-f), 0, math.cos(-f)]])
    mirror = np.diag([-1.0, 1, 1])
    to_stage = lambda p_ds: (p_ds @ mirror.T - spot) @ turn.T
    dir_to_stage = lambda d_ds: d_ds @ mirror.T @ turn.T

    # Area-wide settings (fog, scattering, tone correction) from the pieces around her.
    near_ids = Counter()
    for p in parts:
        if p["type"] in (0, 5) and np.linalg.norm(to_stage(np.array(p["pos"]))) < 400:
            near_ids[(p["draw"]["fog"], p["draw"]["scatter"], p["draw"]["tonecorrect"])] += 1
    fog_id, scatter_id, tc_id = near_ids.most_common(1)[0][0] if near_ids else (0, 0, 0)
    row = lambda bank, i: banks[bank].get(max(i, 0)) or banks[bank][min(banks[bank])]
    fog, ls, tc = row("FogBank", fog_id), row("LightScatteringBank", scatter_id), row("ToneCorrectBank", tc_id)

    # Collect geometry per material key, already in the stage frame.
    groups = {}  # key -> dict(lists)
    stats = Counter()
    flver_cache = {}
    for p in parts:
        if p["type"] != 0 or p["model"] not in flvers:
            continue
        if p["model"] not in flver_cache:
            flver_cache[p["model"]] = read_flver(files[flvers[p["model"]]])
        R = rot_matrix(*p["rot"])
        scl = np.array(p["scale"])
        light = row("LightBank", p["draw"]["light"])
        hemi_u, hemi_d = color(light, "colR_u", "colG_u", "colB_u", "colA_u"), color(light, "colR_d", "colG_d", "colB_d", "colA_d")
        dirs = [(dir_from_rot(light[f"degRotX_{c}"], light[f"degRotY_{c}"]), color(light, f"colR_{c}", f"colG_{c}", f"colB_{c}", f"colA_{c}"))
                for c in "012"]
        env_col = color(light, "envDif_colR", "envDif_colG", "envDif_colB", "envDif_colA")
        for sm in flver_cache[p["model"]]:
            if not len(sm["tris"]) or "pos" not in sm:
                continue
            mtd_name = sm["material"]["mtd"].replace("\\", "/").split("/")[-1].lower()
            mtd = mtds.get(mtd_name, {"params": {}, "textures": {"g_Diffuse": 1}})
            prm = mtd["params"]
            if "water" in mtd_name and "g_Diffuse" not in mtd["textures"]:
                continue  # the game's water needs reflections and refraction; left out
            sky = "_sky" in mtd_name
            blend = (prm.get("g_BlendMode") or [0])[0]
            if blend >= 32: blend -= 32   # light-scattered variants
            if blend == 3: blend = 0      # "water" blend on snow
            lighting = (prm.get("g_LightingType") or [-1])[0]
            dmc = np.array(prm.get("g_DiffuseMapColor", [1, 1, 1])[:3]) * (prm.get("g_DiffuseMapColorPower") or [1])[0]
            texs = {t: tex_key(pth) for t, pth in sm["material"]["textures"] if pth}

            P = (sm["pos"] * scl) @ R.T + np.array(p["pos"])
            Ps = to_stage(P)
            n_local = sm.get("nrm", np.tile([0, 1, 0], (len(P), 1))).astype(np.float64)
            N = n_local @ R.T
            N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)

            # Pick triangles: LOD by distance, nothing too far, nothing facing away from every camera.
            d_vert = np.linalg.norm(Ps - CAMERA_CENTER, axis=1)
            if sky:
                tris = sm["tris"]
            else:
                # Each distance band from its own detail level (falling back to the next finer one).
                lod1 = sm["lods"].get(1, sm["tris"])
                bands = [(sm["tris"], -1, LOD_NEAR), (lod1, LOD_NEAR, LOD_FAR), (sm["lods"].get(2, lod1), LOD_FAR, MAX_RANGE)]
                chosen = []
                for t, lo, hi in bands:
                    dt = d_vert[t].min(1)
                    chosen.append(t[(dt >= lo) & (dt < hi)])
                tris = np.concatenate(chosen)
            if sm["cull"] and blend in (0,) and not sky and len(tris):
                a, b, c = Ps[tris[:, 0]], Ps[tris[:, 1]], Ps[tris[:, 2]]
                fn = np.cross(b - a, c - a)  # DS winds clockwise; after the X mirror the front is CCW
                ln = np.linalg.norm(fn, axis=1) + 1e-12
                # Visible from somewhere in the camera's ball only if the ball reaches its front side.
                facing = ((CAMERA_CENTER - a) * fn).sum(1) / ln > -CAMERA_REACH
                stats["backfaced"] += int((~facing).sum())
                tris = tris[facing]
            if not len(tris):
                continue
            stats["tris"] += len(tris)

            # Lighting bake (game space normals), as the game's forward shader does it per pixel.
            if lighting == 0:
                rad = np.ones((len(P), 3))
            elif lighting == 1:
                rad = sum(np.clip((N * -d).sum(1, keepdims=True), 0, None) * col for d, col in dirs)
            elif lighting == 3:
                cb = cube(light["envDif"])
                rad = (sample_cube(cb, N) if cb is not None else np.full((len(P), 3), 0.35)) * env_col
            else:
                rad = None  # unlit (noclip's "probably water"): diffuse only
            if rad is not None and lighting != 0:
                rad = rad + hemi_d + (hemi_u - hemi_d) * (N[:, 1:2] * 0.5 + 0.5)

            uvs = sm.get("uvs", [])
            def uv(tname):
                # MTD UV numbers are slots (1 diffuse, 2 second diffuse, 3 lightmap); a vertex buffer only
                # carries the sets it needs, so a lightmap's "3" is the last set when there are only two.
                n = mtd["textures"].get(tname)
                return uvs[min(n, len(uvs)) - 1] if n and uvs and tname in texs else None
            key = (texs.get("g_Diffuse"), texs.get("g_Diffuse_2") if uv("g_Diffuse_2") is not None else None,
                   texs.get("g_Lightmap") if uv("g_Lightmap") is not None and rad is not None else None,
                   blend, rad is None, tuple(np.round(dmc, 3)), bool(sm["cull"]), sky)
            g = groups.setdefault(key, {"pos": [], "tris": [], "uv0": [], "uv1": [], "uv2": [], "col": [], "rad": [], "n": 0})
            used = np.unique(tris)
            remap = np.zeros(len(P), np.int64)
            remap[used] = np.arange(len(used)) + g["n"]
            g["tris"].append(remap[tris])
            g["pos"].append(Ps[used])
            g["uv0"].append(uv("g_Diffuse")[used] if uv("g_Diffuse") is not None else np.zeros((len(used), 2)))
            if key[1]: g["uv1"].append(uv("g_Diffuse_2")[used])
            if key[2]: g["uv2"].append(uv("g_Lightmap")[used])
            g["col"].append(sm["col"][used] if "col" in sm else np.ones((len(used), 4)))
            g["rad"].append(rad[used] if rad is not None else np.ones((len(used), 3)))
            g["n"] += len(used)

    for g in groups.values():  # each group as flat arrays from here on
        for k in ("pos", "uv0", "uv1", "uv2", "col", "rad"):
            g[k] = np.concatenate(g[k]) if g[k] else None
        g["tris"] = np.concatenate(g["tris"])

    # Visibility cut: site/stage-cut.html renders Maps/<id>/full.glb (written here, uncut) from every
    # place the page's camera can be, and saves which triangles showed (Maps/<id>/visible.json). Only
    # those, plus their neighbours, are kept. A stale or missing file leaves the stage uncut.
    keys = list(groups)
    write_full(groups, os.path.join(ROOT, "Maps", sid, "full.glb"))
    signature = [len(g["tris"]) for g in groups.values()]
    vis_path = os.path.join(ROOT, "Maps", sid, "visible.json")
    cut_note = "uncut: open stage-cut.html?id=" + sid + " on localhost, then build again"
    if os.path.exists(vis_path):
        vis = json.load(open(vis_path))
        if vis.get("signature") == signature:
            before = sum(signature)
            for i, key in enumerate(keys):
                if key[7]: continue  # the sky stays whole
                g = groups[key]
                keep = np.zeros(len(g["tris"]), bool)
                keep[np.asarray(vis["visible"][i], np.int64)] = True
                ring = np.zeros(len(g["pos"]), bool)  # plus a ring of neighbours, so no crack can open
                ring[g["tris"][keep].ravel()] = True
                keep |= ring[g["tris"]].any(1)
                if not keep.any():
                    del groups[key]
                    continue
                tris = g["tris"][keep]
                used = np.unique(tris)
                remap = np.zeros(len(g["pos"]), np.int64)
                remap[used] = np.arange(len(used))
                g["tris"] = remap[tris]
                for k in ("pos", "uv0", "uv1", "uv2", "col", "rad"):
                    if g[k] is not None: g[k] = g[k][used]
            stats["tris"] = sum(len(g["tris"]) for g in groups.values())
            cut_note = f"visibility cut kept {stats['tris']:,} of {before:,} triangles"
        else:
            cut_note = "visible.json is from an older build: " + cut_note

    # Textures: each once, smaller if only far away.
    glb = GLB()
    tex_index, tex_near = {}, Counter()
    for key, g in groups.items():
        near = min(float(np.linalg.norm(g["pos"] - CAMERA_CENTER, axis=1).min()), 9999)
        for t in key[:3]:
            if t: tex_near[t] = max(tex_near[t], 1 if near < LOD_FAR else 0)
    missing = set()

    # Exposure: the game brightens each frame by its average light (ToneMapBank's adaptation); here,
    # once per location, from the light falling on what's around her (baked light plus lightmaps).
    lum, area, tri_light, tri_cen = [], [], [], []
    for key, g in groups.items():
        d1, d2, lm, blend, unlit, dmc, cull, sky = key
        if sky or unlit: continue
        pos, tris = g["pos"], g["tris"]
        cen = pos[tris].mean(1)
        near = np.linalg.norm(cen - CAMERA_CENTER, axis=1) < 10  # what the camera mostly sees
        if not near.any(): continue
        tris = tris[near]
        light = g["rad"].copy()
        if lm and lm in dds:
            im = np.asarray(Image.open(io.BytesIO(dds[lm])).convert("RGB"), np.float32) / 255
            px = (np.mod(g["uv2"], 1) * [im.shape[1] - 1, im.shape[0] - 1]).astype(int)
            light += im[px[:, 1], px[:, 0]]
        light *= g["col"][:, :3]  # the vertex colours' baked shading
        albedo = 0.5
        if d1 and d1 in dds:
            albedo = float(np.asarray(Image.open(io.BytesIO(dds[d1])).convert("L").reduce(8), np.float32).mean() / 255)
        v = (light @ [0.299, 0.587, 0.114]) * np.mean(dmc) * albedo
        lum.append(v[tris].mean(1))
        tri_light.append(light[tris].mean(1) * np.asarray(dmc, np.float32))
        tri_cen.append(cen[near])
        a, b, c = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
        area.append(np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2)  # big surfaces fill more of the frame
    uma_light = [0.5, 0.5, 0.5]
    if lum:
        lum, area = np.concatenate(lum), np.concatenate(area)
        order = np.argsort(lum)
        level = float(lum[order][np.searchsorted(np.cumsum(area[order]), area.sum() / 2)])  # area-weighted median
        # The light she stands in, for the page's "Scene lighting" on the umas: what falls on the surfaces
        # around her (no albedo), the middle half by brightness so a lamp or a shadowed corner can't swing it.
        tl, tc_ = np.concatenate(tri_light), np.concatenate(tri_cen)
        around = (np.hypot(tc_[:, 0], tc_[:, 2]) < 3) & (tc_[:, 1] > -1) & (tc_[:, 1] < 3)
        if around.sum() < 20: around = np.ones(len(tl), bool)
        tl, ar = tl[around], area[around]
        y = tl @ [0.299, 0.587, 0.114]
        o = np.argsort(y)
        cum = np.cumsum(ar[o]) / ar.sum()
        mid = o[(cum > 0.25) & (cum < 0.75)]
        if len(mid): uma_light = (tl[mid] * ar[mid, None]).sum(0) / ar[mid].sum()
        uma_light = [round(float(x), 4) for x in uma_light]
    else:
        level = 0.3
    # Only partly adapted, like the game (ToneMapBank caps adaptation): dark places stay darker.
    exposure = float(np.clip((EXPOSURE_KEY / max(level, 1e-3)) ** 0.75, 1, 8))

    # Lightmap atlas: every piece has its own small lightmap, so each was its own draw call. Pieces whose
    # lightmap UVs stay inside 0..1 share packed atlases instead (padded so mipmaps don't bleed), and
    # pieces that then share everything else draw together.
    atlases, placed = [], {}  # placed: lightmap name -> (atlas index, x, y, w, h)
    candidates = sorted({k[2] for k, g in groups.items() if k[2] and k[2] in dds and g["uv2"] is not None
                         and g["uv2"].min() >= -0.01 and g["uv2"].max() <= 1.01})
    if candidates:
        PAD, SIDE = 8, 2048
        ims = {n: Image.open(io.BytesIO(dds[n])).convert("RGB") for n in candidates}
        shelf = None
        for n in sorted(candidates, key=lambda n: -ims[n].height):
            im = ims[n]
            w, h = im.width + 2 * PAD, im.height + 2 * PAD
            if shelf is None or shelf["x"] + w > SIDE:
                y = shelf["y"] + shelf["h"] if shelf else 0
                if shelf is None or y + h > SIDE:
                    atlases.append(Image.new("RGB", (SIDE, SIDE)))
                    y = 0
                shelf = {"x": 0, "y": y, "h": h}
            # the tile, with its edges smeared outward into the padding
            tile = im.resize((im.width + 2 * PAD, im.height + 2 * PAD), Image.NEAREST)
            tile.paste(im, (PAD, PAD))
            for side in range(PAD):
                tile.paste(im.crop((0, 0, im.width, 1)), (PAD, side))
                tile.paste(im.crop((0, im.height - 1, im.width, im.height)), (PAD, PAD + im.height + side))
            for side in range(PAD):
                tile.paste(tile.crop((PAD, 0, PAD + 1, tile.height)), (side, 0))
                tile.paste(tile.crop((PAD + im.width - 1, 0, PAD + im.width, tile.height)), (PAD + im.width + side, 0))
            atlases[-1].paste(tile, (shelf["x"], shelf["y"]))
            placed[n] = (len(atlases) - 1, shelf["x"] + PAD, shelf["y"] + PAD, im.width, im.height)
            shelf["x"] += w
            shelf["h"] = max(shelf["h"], h)
        used_h = [SIDE] * len(atlases)
        if atlases:  # the last atlas only as tall as it's filled (a power of two)
            last = shelf["y"] + shelf["h"]
            used_h[-1] = 1 << max(6, (last - 1).bit_length())
            atlases[-1] = atlases[-1].crop((0, 0, SIDE, used_h[-1]))
        merged = {}
        for key, g in groups.items():
            if key[2] in placed:
                a, x, y, w, h = placed[key[2]]
                uv = np.clip(g["uv2"], 0, 1)
                g["uv2"] = np.stack([(x + uv[:, 0] * w) / SIDE, (y + uv[:, 1] * h) / used_h[a]], 1)
                key = key[:2] + (f"atlas:{a}",) + key[3:]
            if key in merged:  # same everything else: one draw
                m = merged[key]
                g["tris"] = g["tris"] + len(m["pos"])
                for k in ("pos", "uv0", "uv1", "uv2", "col", "rad", "tris"):
                    if m[k] is not None: m[k] = np.concatenate([m[k], g[k]])
            else:
                merged[key] = g
        groups = merged

    # Each texture at the largest size it can ever show: its texels per metre on each triangle against
    # the screen's pixels per metre at the closest the camera gets (a 1440 px tall view, 30° fov), so
    # it's never shown blurrier than the screen can draw it.
    def dds_size(name):
        h, w = struct.unpack_from("<II", dds[name], 0x0C)
        return w, h
    need = {}  # texture -> fraction of its full size
    for key, g in groups.items():
        if key[7]: continue
        a, b_, c_ = (g["pos"][g["tris"][:, k]] for k in range(3))
        area = np.linalg.norm(np.cross(b_ - a, c_ - a), axis=1) / 2
        dist = np.linalg.norm((a + b_ + c_) / 3 - CAMERA_CENTER, axis=1)
        ppm = 1440 / (2 * np.maximum(dist - 9, 0.6) * math.tan(math.radians(15)))  # screen pixels per metre
        for name, uvk in ((key[0], "uv0"), (key[1], "uv1")):
            if not name or name not in dds or g[uvk] is None: continue
            w, h = dds_size(name)
            uv = g[uvk] * [w, h]
            ua, ub, uc = (uv[g["tris"][:, k]] for k in range(3))
            e1, e2 = ub - ua, uc - ua
            uv_area = np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]) / 2
            ok = (area > 1e-6) & (uv_area > 1e-6)
            if not ok.any(): continue
            tpm = np.sqrt(uv_area[ok] / area[ok])  # texels per metre
            need[name] = max(need.get(name, 0), float(np.percentile(np.minimum(1, ppm[ok] / tpm), 99)))

    def texture(name, alpha):
        if name in tex_index: return tex_index[name]
        if name.startswith("atlas:"):
            tex_index[name] = glb.image(atlases[int(name[6:])], name.replace(":", "_"))
            return tex_index[name]
        if name not in dds:
            missing.add(name)
            tex_index[name] = None
            return None
        im = Image.open(io.BytesIO(dds[name]))
        im.load()
        cap = TEX_MAX if tex_near[name] else TEX_FAR_MAX
        if name in need:  # never below what the screen can show of it
            fit = 1 << max(6, math.ceil(math.log2(max(1, max(im.size) * need[name]))))
            cap = min(cap, fit)
        if max(im.size) > cap:
            k = cap / max(im.size)
            im = im.resize((max(4, round(im.width * k)), max(4, round(im.height * k))), Image.LANCZOS)
        im = im.convert("RGBA" if alpha else "RGB")
        tex_index[name] = glb.image(im, name)
        return tex_index[name]

    root = len(glb.j["nodes"])
    glb.j["nodes"].append({"name": sid, "children": []})
    glb.j["scenes"][0]["nodes"].append(root)
    sky_root = None
    draw_calls = 0
    for key, g in groups.items():
        d1, d2, lm, blend, unlit, dmc, cull, sky = key
        alpha = blend in (1, 2, 4)
        pos = g["pos"].astype(np.float64)
        if sky:  # directions from her, at SKY_RADIUS
            pos = pos / np.maximum(np.linalg.norm(pos, axis=1, keepdims=True), 1e-6) * SKY_RADIUS
        tris = g["tris"]
        lo, hi = pos.min(0), pos.max(0)
        center, half = (lo + hi) / 2, np.maximum((hi - lo) / 2, 1e-4)
        q = np.round((pos - center) / half * 32767).astype(np.int16)
        mat = {"name": d1 or "untextured", "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
               "extras": {"ds": {"blend": blend, "unlit": unlit, "dmc": list(dmc), "sky": sky}}}
        t1 = texture(d1, alpha) if d1 else None
        if t1 is not None: mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": t1}
        if d2:
            t2 = texture(d2, alpha)
            if t2 is not None: mat["extras"]["ds"]["diffuse2"] = t2
        if lm:
            t3 = texture(lm, False)
            if t3 is not None: mat["extras"]["ds"]["lightmap"] = t3
        if alpha and blend == 1: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        elif alpha: mat["alphaMode"] = "BLEND"
        if not cull: mat["doubleSided"] = True
        glb.j["materials"].append(mat)
        # min/max in raw units (glTF): three.js builds its culling bounds from them
        attrs = {"POSITION": glb.accessor(q, "VEC3", normalized=True, minmax=(q.min(0).tolist(), q.max(0).tolist()))}
        for slot, name in ((0, "uv0"), (1, "uv1"), (2, "uv2")):
            if name == "uv2" and lm and lm.startswith("atlas:"):  # atlas coordinates: 16-bit, 0..1
                attrs["TEXCOORD_2"] = glb.accessor(np.round(np.clip(g[name], 0, 1) * 65535).astype(np.uint16), "VEC2", normalized=True)
                mat["extras"]["ds"]["lmAtlas"] = True
                continue
            if g[name] is not None:
                uvq = np.round(g[name] * 1024)
                if np.abs(uvq).max() < 32767:  # raw game units: the page divides by 1024
                    attrs[f"TEXCOORD_{slot}"] = glb.accessor(uvq.astype(np.int16), "VEC2")
                else:
                    attrs[f"TEXCOORD_{slot}"] = glb.accessor((g[name] * 1024).astype(np.float32), "VEC2")
        # _RAD: the baked light, square-root encoded (more steps in the darks, which exposure lifts). Without a
        # lightmap the vertex colour folds into it (the shader multiplies both in the same place), with its
        # alpha (the diffuse blend) in .a, and COLOR_0 isn't needed.
        col = np.clip(g["col"], 0, 1)
        light = g["rad"] if lm else g["rad"] * col[:, :3]
        enc = np.concatenate([np.sqrt(np.clip(light / RAD_SCALE, 0, 1)), col[:, 3:] if not lm else np.ones((len(col), 1))], 1)
        attrs["_RAD"] = glb.accessor(np.round(enc * 255).astype(np.uint8), "VEC4", normalized=True)
        if lm:
            attrs["COLOR_0"] = glb.accessor(np.round(col * 255).astype(np.uint8), "VEC4", normalized=True)
        else:
            mat["extras"]["ds"]["packed"] = True
        it = np.uint16 if len(pos) < 65536 else np.uint32
        prim = {"attributes": attrs, "indices": glb.accessor(tris.astype(it).ravel(), "SCALAR", 34963),
                "material": len(glb.j["materials"]) - 1}
        glb.j["meshes"].append({"name": d1 or "mesh", "primitives": [prim]})
        node = {"name": "sky" if sky else (d1 or "mesh"), "mesh": len(glb.j["meshes"]) - 1,
                "translation": center.tolist(), "scale": half.tolist()}
        glb.j["nodes"].append(node)
        me = len(glb.j["nodes"]) - 1
        if sky:
            if sky_root is None:
                sky_root = len(glb.j["nodes"])
                glb.j["nodes"].append({"name": "skydome", "children": []})
                glb.j["nodes"][root]["children"].append(sky_root)
            glb.j["nodes"][sky_root]["children"].append(me)
        else:
            glb.j["nodes"][root]["children"].append(me)
        draw_calls += 1

    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, f"{sid}.glb")
    glb.write(out)

    sun = dir_to_stage(dir_from_rot(ls["sunRotX"], ls["sunRotY"]))
    fog_col = color(fog, "colR", "colG", "colB", "colA")
    look = {
        "fog": {"near": fog["fogBeginZ"], "far": fog["fogEndZ"], "color": fog_col.round(4).tolist(),
                "max": min(1, max(0, fog["degRotW"] / 100))},
        "scatter": {"betaRay": ls["lsBetaRay"], "betaMie": ls["lsBetaMie"], "hgg": ls["lsHGg"],
                    "distanceMul": ls["distanceMul"] / 100, "blend": ls["blendCoef"] / 100,
                    "sunDir": sun.round(4).tolist(), "sunColor": color(ls, "sunR", "sunG", "sunB", "sunA").round(4).tolist(),
                    "reflectance": color(ls, "reflectanceR", "reflectanceG", "reflectanceB", "reflectanceA").round(4).tolist()},
        "toneCorrect": tone_correct_matrix(tc).round(5).tolist(),
        "radScale": RAD_SCALE,
    }
    size = os.path.getsize(out)
    info = {"id": sid, "name": stage.get("name") or entry["name"], "game": "Dark Souls", "credit": stage.get("credit", ""),
            "file": f"stages/{sid}.glb", "bytes": size, "triangles": int(stats["tris"]), "drawCalls": draw_calls,
            "maxDistance": stage.get("maxDistance", 9), "night": bool(stage.get("night")),
            "exposure": round(stage.get("exposure", exposure), 2), "umaLight": stage.get("umaLight", uma_light),
            "skyRadius": SKY_RADIUS, "look": look}
    if stage.get("skybox"):  # tools/skies.py: backdrop.js draws it behind the map
        info["skybox"] = stage["skybox"]
    listing = os.path.join(OUT, "stages.json")
    lst = json.load(open(listing, encoding="utf-8")) if os.path.exists(listing) else []
    lst = [e for e in lst if e["id"] != sid] + [info]
    lst.sort(key=lambda e: e["name"].lower())
    with open(listing, "w", encoding="utf-8") as fh:
        json.dump(lst, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(f"{out}: {size / 1e6:.1f} MB, {stats['tris']:,} triangles ({stats['backfaced']:,} back faces dropped), "
          f"{draw_calls} draw calls, {len([t for t in tex_index.values() if t is not None])} textures, "
          f"{cut_note}, fog/scatter/tone rows {fog_id}/{scatter_id}/{tc_id}, light level {level:.3f} -> exposure {exposure:.2f}, light on her {uma_light}")
    if missing: print("  textures not found:", sorted(missing))


if __name__ == "__main__":
    for sid in sys.argv[1:]:
        stage = json.load(open(os.path.join(ROOT, "Maps", sid, "stage.json"), encoding="utf-8"))
        for k in range(min(3, len(stage.get("positions") or [0]))):
            build(sid, k)
