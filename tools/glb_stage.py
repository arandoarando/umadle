"""Build any placer model (site/placer-models/<file>.glb) into a page backdrop: site/stages/<id>.glb plus its
entry in site/stages/stages.json, the same format tools/ds1_stage.py writes for Dark Souls maps, so
site/backdrop.js draws both the same way.

    python tools/glb_stage.py cs-office [de-dust2 ...]
    python tools/glb_stage.py --all          # every Maps/<id>/stage.json whose model isn't a DS1 map

Materials with KHR_materials_unlit (tools/mini_env.py's Umamusume stages) keep their texture as it is: no light baked in.
Reads Maps/<id>/stage.json (saved by site/placer.html): spot, facing, scale, fog, and up to 3
positions; "hide" (added by hand) lists material names to leave out, for every position. Position 1 becomes stage <id>; positions 2 and 3 become their own stages, <id>-2 and
<id>-3 ("Name 2", "Name 3"), each cut and sized for where she stands there.

Most of these models carry no game lighting, so a soft sky light (brighter from above, a little sun) is
baked into the build's per-vertex light (_RAD) along with any vertex colours the converter kept. Models
from tools/s2_to_glb.py carry the game's own baked light instead (materials' extras.s2): lightmapped
surfaces keep the lightmap (the charts that show, repacked into one atlas, uv2) with their tint in
COLOR_0, the rest their per-vertex light (_LIGHT), and the map's exposure goes into the stage's. No tone
correction or light scattering; fog is the placer's.

Geometry is moved into the stage frame (her spot at the origin, her front +Z), anything that can never
show past the fog is dropped, and site/stage-cut.html's visibility cut applies as it does for DS1
(Maps/<id>/full.glb -> Maps/<id>/visible.json, then build again).
"""
import io, json, math, mmap, os, struct, sys
# One BLAS thread: the maths here is 3x3 matrices, and each thread's buffer costs memory on a many-core PC.
for _v in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"): os.environ.setdefault(_v, "1")
import numpy as np
from PIL import Image
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
sys.path.insert(0, os.path.dirname(__file__))
from ds1_stage import GLB, ROOT, OUT, CAMERA_CENTER, CAMERA_REACH, RAD_SCALE

TEX_MAX, TEX_FAR_MAX = 1024, 512
FAR_TEX = 70          # metres: textures only seen past this get the smaller cap
NO_FOG_RANGE = 450    # without fog, nothing past this
SUN = np.array([0.35, 0.85, 0.4]) / np.linalg.norm([0.35, 0.85, 0.4])  # in the stage frame
SKY, GROUND, SUN_LIGHT = 0.82, 0.5, 0.35  # default gamma-space light: hemisphere top/bottom, plus sun


def game_atmosphere(game, vid):
    """Per-game atmospheric RGB hemisphere/sun lighting and optional default fog for realistic games.
    Returns (sky_rgb, ground_rgb, sun_rgb, sun_dir, default_fog_or_None).
    Explicitly leaves Backrooms, unlit stages, and stylized/retro games on the neutral default.
    """
    g = (game or "").lower()
    v = (vid or "").lower()
    default = (
        np.array([SKY, SKY, SKY], np.float64),
        np.array([GROUND, GROUND, GROUND], np.float64),
        np.array([SUN_LIGHT, SUN_LIGHT, SUN_LIGHT], np.float64),
        SUN,
        None,
    )
    if "backrooms" in g or "backrooms" in v:
        return default

    if "dark souls iii" in g or v.startswith("ds3-"):
        if "irithyll" in v:
            return (np.array([0.58, 0.68, 0.86]), np.array([0.22, 0.28, 0.42]), np.array([0.42, 0.48, 0.62]),
                    np.array([0.4, 0.75, -0.52]) / np.linalg.norm([0.4, 0.75, -0.52]),
                    {"color": "#4e5d78", "near": 22, "far": 150})
        return (np.array([0.66, 0.62, 0.56]), np.array([0.26, 0.25, 0.27]), np.array([0.44, 0.36, 0.26]),
                np.array([0.45, 0.72, 0.52]) / np.linalg.norm([0.45, 0.72, 0.52]),
                {"color": "#6e6a64", "near": 25, "far": 170})

    if "dark souls ii" in g or v.startswith("ds2-"):
        if any(k in v for k in ("majula", "heide", "dragon-aerie")):
            return (np.array([0.82, 0.66, 0.50]), np.array([0.32, 0.27, 0.28]), np.array([0.58, 0.42, 0.24]),
                    np.array([0.65, 0.48, 0.58]) / np.linalg.norm([0.65, 0.48, 0.58]),
                    {"color": "#b58c68", "near": 35, "far": 220})
        if "iron-keep" in v:
            return (np.array([0.68, 0.44, 0.32]), np.array([0.45, 0.20, 0.14]), np.array([0.50, 0.30, 0.18]),
                    SUN, {"color": "#5a3324", "near": 22, "far": 140})
        return (np.array([0.58, 0.62, 0.70]), np.array([0.24, 0.25, 0.30]), np.array([0.38, 0.36, 0.34]),
                SUN, {"color": "#555c68", "near": 24, "far": 150})

    if "yakuza 0" in g or v.startswith("y0-"):
        return (np.array([0.82, 0.72, 0.56]), np.array([0.34, 0.27, 0.22]), np.array([0.42, 0.33, 0.22]),
                SUN, None)

    if "halo" in g or v.startswith(("reach-", "halo3-", "halo-")):
        return (np.array([0.68, 0.76, 0.88]), np.array([0.34, 0.36, 0.40]), np.array([0.56, 0.52, 0.44]),
                np.array([0.48, 0.78, 0.40]) / np.linalg.norm([0.48, 0.78, 0.40]),
                {"color": "#8fa4bc", "near": 60, "far": 380})

    if "resident evil 4" in g or v.startswith("re4-"):
        return (np.array([0.64, 0.63, 0.56]), np.array([0.28, 0.27, 0.24]), np.array([0.36, 0.33, 0.26]),
                SUN, {"color": "#6d6b5e", "near": 20, "far": 120})

    if "silent hill" in g or v.startswith("sh1-"):
        return (np.array([0.66, 0.70, 0.74]), np.array([0.30, 0.32, 0.35]), np.array([0.24, 0.25, 0.26]),
                SUN, {"color": "#9aa2aa", "near": 10, "far": 52})

    if "metal gear solid 3" in g or v.startswith("mgs3-"):
        return (np.array([0.76, 0.76, 0.60]), np.array([0.34, 0.36, 0.26]), np.array([0.48, 0.44, 0.30]),
                SUN, {"color": "#8c916e", "near": 30, "far": 170})

    if "lethal company" in g or v.startswith("lethal-company-"):
        is_interior = "interior" in v
        return (np.array([0.56, 0.58, 0.62]), np.array([0.24, 0.24, 0.26]), np.array([0.34, 0.33, 0.30]),
                SUN, None if is_interior else {"color": "#4e545c", "near": 18, "far": 115})

    if "final fantasy xiv" in g or v.startswith("ffxiv-"):
        return (np.array([0.76, 0.83, 0.94]), np.array([0.44, 0.42, 0.40]), np.array([0.50, 0.47, 0.40]),
                SUN, {"color": "#a9c2dc", "near": 80, "far": 420})

    if "final fantasy x" in g or v.startswith("ffx-"):
        return (np.array([0.78, 0.86, 0.94]), np.array([0.44, 0.43, 0.38]), np.array([0.48, 0.46, 0.38]),
                SUN, None)

    if "escape from tarkov" in g or v.startswith(("eft-", "gm-wyk-boreas")):
        if "factory" in v:
            return (np.array([0.34, 0.38, 0.44]), np.array([0.18, 0.16, 0.14]), np.array([1.05, 0.78, 0.48]),
                    np.array([0.55, 0.62, 0.56]) / np.linalg.norm([0.55, 0.62, 0.56]),
                    {"color": "#3e3b36", "near": 16, "far": 85})
        if "labs" in v or "labyrinth" in v:
            return (np.array([0.52, 0.56, 0.60]), np.array([0.24, 0.25, 0.27]), np.array([0.44, 0.48, 0.52]),
                    SUN, None)
        if "icebreaker" in v or "boreas" in v:
            return (np.array([0.62, 0.70, 0.80]), np.array([0.32, 0.36, 0.42]), np.array([0.50, 0.48, 0.44]),
                    SUN, {"color": "#9aa8b8", "near": 30, "far": 180})
        return (np.array([0.58, 0.62, 0.68]), np.array([0.26, 0.25, 0.23]), np.array([0.76, 0.62, 0.46]),
                np.array([0.52, 0.58, 0.63]) / np.linalg.norm([0.52, 0.58, 0.63]),
                {"color": "#8b9096", "near": 35, "far": 220})

    if "grand theft auto iv" in g or v.startswith("gm-gtaiv-"):
        return (np.array([0.64, 0.66, 0.70]), np.array([0.28, 0.27, 0.25]), np.array([0.56, 0.48, 0.38]),
                SUN, {"color": "#8c8f92", "near": 40, "far": 260})

    if "call of duty" in g or v.startswith(("gm-pentagon", "gm-nz-pentagon")):
        return (np.array([0.50, 0.54, 0.56]), np.array([0.22, 0.22, 0.20]), np.array([0.44, 0.42, 0.36]),
                SUN, None)

    if "persona 3 reload" in g or v.startswith("gm-p3r-"):
        return (np.array([0.70, 0.62, 0.58]), np.array([0.32, 0.25, 0.26]), np.array([0.48, 0.38, 0.32]),
                SUN, None)

    if "cyberpunk" in g or v.startswith("gm-cyberpunk-"):
        return (np.array([0.48, 0.46, 0.64]), np.array([0.24, 0.22, 0.32]), np.array([0.58, 0.40, 0.48]),
                SUN, None)

    return default
LM_SIDE, LM_PAD = 4096, 3  # Source 2 lightmap atlas: at most this square; texels of apron around each chart
GAMMA = 1 / 2.2
# Source 2 maps: the converter keys the exposure to the player spawn's surroundings, which can be far darker
# than where she stands (dl_hideout's spawn is a dim corner: 3x, and everything by the windows went white).
# The stage's exposure is capped so the light on her comes out at UMA_KEY (gamma-space luminance), and
# SHOULDER rolls off what's past it on the page, where the game's tone mapper would.
UMA_KEY = 0.65
SHOULDER = 0.7

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path):
    # Mapped, not read: a big map's GLB is over a gigabyte, and only the parts in use need to be in memory.
    with open(path, "rb") as fh:
        data = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
    jl = struct.unpack_from("<I", data, 12)[0]
    j = json.loads(data[20:20 + jl])
    off = 20 + jl
    bl = struct.unpack_from("<I", data, off)[0]
    return j, memoryview(data)[off + 8:off + 8 + bl]


def accessor(j, b, i):
    a = j["accessors"][i]
    v = j["bufferViews"][a["bufferView"]]
    dt, n = np.dtype(CT[a["componentType"]]), NC[a["type"]]
    start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = v.get("byteStride") or dt.itemsize * n
    raw = np.frombuffer(b, np.uint8, count=stride * (a["count"] - 1) + dt.itemsize * n, offset=start)
    out = np.lib.stride_tricks.as_strided(raw, (a["count"], dt.itemsize * n), (stride, 1)).copy().view(dt).reshape(a["count"], n)
    out = out.astype(np.float64)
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
        R = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                      [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                      [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
        RM = np.eye(4); RM[:3, :3] = R
        M = RM @ M
    if "translation" in n:
        T = np.eye(4); T[:3, 3] = n["translation"]
        M = T @ M
    return M


def hex_rgb(h):
    h = h.lstrip("#")
    return [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]


def game_of(model):
    """The game its placer library entry names (site/placer-models/index.json), for the page's picker."""
    try: idx = json.load(open(os.path.join(ROOT, "site", "placer-models", "index.json"), encoding="utf-8"))
    except OSError: return ""
    return next((e.get("game", "") for e in idx if e["file"] == os.path.basename(model)), "")


def positions_of(stage):
    lst = stage.get("positions") or [{"spot": stage["spot"], "facing": stage.get("facing", 0)}]
    return lst[:3]


def build(sid, k=0, write_listing=True):
    stage = json.load(open(os.path.join(ROOT, "Maps", sid, "stage.json"), encoding="utf-8"))
    pos_list = positions_of(stage)
    vid = sid if k == 0 else f"{sid}-{k + 1}"
    place = pos_list[k]
    model = stage.get("model") or f"site/placer-models/{sid}.glb"
    j, b = read_glb(os.path.join(ROOT, model))
    scale = float(stage.get("scale", 1))
    s = place["spot"]
    spot = np.array([s[0], s[2], -s[1]]) * scale  # Blender axes -> three.js, in metres
    f = math.radians(place.get("facing", 0))
    turn = np.array([[math.cos(-f), 0, math.sin(-f)], [0, 1, 0], [-math.sin(-f), 0, math.cos(-f)]])
    hide = set(stage.get("hide", []))
    game_name = game_of(model)
    sky_rgb, ground_rgb, sun_rgb, sun_dir, default_fog = game_atmosphere(game_name, vid)
    fog = stage.get("fog") or default_fog
    reach = (fog["far"] if fog else NO_FOG_RANGE) + CAMERA_REACH

    # Every primitive in world space (node hierarchy applied), into the stage frame.
    world = {}
    def walk(i, M):
        n = j["nodes"][i]
        W = M @ node_matrix(n)
        if "mesh" in n: world.setdefault(i, (n["mesh"], W))
        for c in n.get("children", []): walk(c, W)
    for r in j["scenes"][j.get("scene", 0)]["nodes"]: walk(r, np.eye(4))

    mats = j.get("materials", [])
    groups = {}
    total_in = 0
    around = []  # the light falling on the vertices around her, for umaLight
    # Source 2 baked light (tools/s2_to_glb.py): the lightmap as the placer has it (gamma, over 0..range).
    s2 = [m.get("extras", {}).get("s2") for m in mats]
    s2_exposure = next((x["exposure"] for x in s2 if x), None)
    lm_img, lm_tex = None, next((x["lightmap"] for x in s2 if x and "lightmap" in x), None)
    if lm_tex is not None:
        im_j = j["images"][j["textures"][lm_tex]["source"]]
        v = j["bufferViews"][im_j["bufferView"]]
        lm_img = np.asarray(Image.open(io.BytesIO(bytes(b[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]))).convert("RGB"))
    for mesh_i, W in world.values():
        for p in j["meshes"][mesh_i]["primitives"]:
            if p.get("mode", 4) != 4: continue
            at = p["attributes"]
            P = accessor(j, b, at["POSITION"])
            idx = accessor(j, b, p["indices"]).astype(np.int64) if "indices" in p else np.arange(len(P))
            tris = idx.reshape(-1, 3)
            total_in += len(tris)
            Pw = (P @ W[:3, :3].T + W[:3, 3]) * scale
            Ps = (Pw - spot) @ turn.T
            # Range: drop triangles that can't reach inside the fog from anywhere the camera goes.
            a, b2, c = Ps[tris[:, 0]], Ps[tris[:, 1]], Ps[tris[:, 2]]
            cen = (a + b2 + c) / 3
            rad = np.maximum.reduce([np.linalg.norm(a - cen, axis=1), np.linalg.norm(b2 - cen, axis=1), np.linalg.norm(c - cen, axis=1)])
            tris = tris[np.linalg.norm(cen, axis=1) - rad < reach]
            if not len(tris): continue
            m = mats[p["material"]] if "material" in p and p["material"] < len(mats) else {}
            if m.get("name") in hide: continue  # stage.json "hide": materials left out (a T-posed NPC, say)
            pbr = m.get("pbrMetallicRoughness", {})
            tex = pbr.get("baseColorTexture", {}).get("index")
            factor = np.array(pbr.get("baseColorFactor", [1, 1, 1, 1]), np.float64)
            mode = m.get("alphaMode", "OPAQUE")
            source_ds = m.get("extras", {}).get("ds", {})
            blend = source_ds.get("blend", {"OPAQUE": 0, "MASK": 1, "BLEND": 2}[mode])
            # stage.json "doubleSided": draw every face from both sides (maps like Source's, whose walls
            # only have the face the player was meant to see, viewed here from behind).
            two = m.get("doubleSided", False) or stage.get("doubleSided", False)
            ms2 = m.get("extras", {}).get("s2")
            lmapped = bool(ms2 and "lightmap" in ms2 and "TEXCOORD_1" in at)
            if ms2: factor[:3] = factor[:3] ** GAMMA  # the game's tint is linear; the page works in gamma
            dmc = source_ds.get("dmc", factor[:3])
            key = (tex, blend, not two, tuple(np.round(dmc, 3)), lmapped)
            # Normals: the model's own, else smooth ones from the faces.
            if "NORMAL" in at:
                W3 = W[:3, :3]
                W3_inv = np.linalg.inv(W3) if abs(np.linalg.det(W3)) > 1e-12 else np.linalg.pinv(W3)
                N = accessor(j, b, at["NORMAL"]) @ W3_inv @ turn.T
            elif ms2:  # lit by the game's bake: no normals needed
                N = np.tile([0.0, 1.0, 0.0], (len(Ps), 1))
            else:
                N = np.zeros_like(Ps)
                fn = np.cross(Ps[idx.reshape(-1, 3)[:, 1]] - Ps[idx.reshape(-1, 3)[:, 0]], Ps[idx.reshape(-1, 3)[:, 2]] - Ps[idx.reshape(-1, 3)[:, 0]])
                for kk in range(3): np.add.at(N, idx.reshape(-1, 3)[:, kk], fn)
            N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
            if np.linalg.det(W[:3, :3]) < 0: tris = tris[:, ::-1]
            col = np.ones((len(P), 4))
            if "COLOR_0" in at:
                cc = accessor(j, b, at["COLOR_0"])
                col[:, :cc.shape[1]] = cc
                if ms2: col[:, :3] = np.maximum(col[:, :3], 0) ** GAMMA
            col[:, 3] *= factor[3]
            uv2 = np.zeros((len(P), 2))
            if lmapped:  # the lightmap gives the light; the vertex colour (tint) goes to COLOR_0
                uv2 = accessor(j, b, at["TEXCOORD_1"])
                lit = sample(lm_img, uv2) / 255 * ms2.get("range", 1) * col[:, :3]
                rad = col[:, :3]
            elif ms2 and "_LIGHT" in at:  # the game's light, carried to the vertex from the lightmap around it
                lit = rad = np.maximum(accessor(j, b, at["_LIGHT"]), 0) ** GAMMA * col[:, :3]
            elif "KHR_materials_unlit" in m.get("extensions", {}):  # drawn as its texture (tools/mini_env.py's game stages)
                lit = rad = col[:, :3]
            else:
                hemi = ground_rgb + (sky_rgb - ground_rgb) * (N[:, 1:2] * 0.5 + 0.5)
                light = hemi + sun_rgb * np.clip(N @ sun_dir, 0, 1)[:, None]
                if not key[2]:  # double-sided: lit from whichever side faces up more
                    hemi2 = ground_rgb + (sky_rgb - ground_rgb) * (-N[:, 1:2] * 0.5 + 0.5)
                    light = np.maximum(light, hemi2 + sun_rgb * np.clip(-N @ sun_dir, 0, 1)[:, None])
                lit = rad = light * col[:, :3]
            uv = accessor(j, b, at["TEXCOORD_0"]) if "TEXCOORD_0" in at else np.zeros((len(P), 2))
            used = np.unique(tris)
            g = groups.setdefault(key, {"pos": [], "tris": [], "uv0": [], "uv2": [], "rad": [], "a": [], "n": 0})
            remap = np.zeros(len(P), np.int64)
            remap[used] = np.arange(len(used)) + g["n"]
            # Kept as float32 / int32: a big map keeps tens of millions of vertices until it's written.
            g["tris"].append(remap[tris].astype(np.int32))
            g["pos"].append(Ps[used].astype(np.float32))
            g["uv0"].append(uv[used].astype(np.float32))
            g["uv2"].append(uv2[used].astype(np.float32))
            g["rad"].append(rad[used].astype(np.float32))  # lightmapped: the tint; otherwise the light times the tint
            g["a"].append(col[used, 3].astype(np.float32))
            g["n"] += len(used)
            pu = Ps[used]
            near = (np.hypot(pu[:, 0], pu[:, 2]) < 3) & (pu[:, 1] > -1) & (pu[:, 1] < 3)
            if near.any(): around.append(lit[used][near])
    for g in groups.values():
        for kk in VERT_KEYS + ("tris",): g[kk] = np.concatenate(g[kk])

    # Visibility cut, as for DS1 (stage-cut.html renders full.glb from everywhere the camera can be).
    keys = list(groups)
    vdir = os.path.join(ROOT, "Maps", vid)
    os.makedirs(vdir, exist_ok=True)
    write_full(groups, os.path.join(vdir, "full.glb"))
    signature = [len(g["tris"]) for g in groups.values()]
    before = sum(signature)
    vis_path = os.path.join(vdir, "visible.json")
    cut_note = f"uncut: open stage-cut.html?id={vid} on localhost, then build again"
    if os.path.exists(vis_path):
        vis = json.load(open(vis_path))
        if vis.get("signature") == signature:
            for i, key in enumerate(keys):
                g = groups[key]
                keep = np.zeros(len(g["tris"]), bool)
                keep[np.asarray(vis["visible"][i], np.int64)] = True
                ring = np.zeros(len(g["pos"]), bool)
                ring[g["tris"][keep].ravel()] = True
                keep |= ring[g["tris"]].any(1)
                if not keep.any():
                    del groups[key]
                    continue
                tris = g["tris"][keep]
                used = np.unique(tris)
                remap = np.zeros(len(g["pos"]), np.int32)
                remap[used] = np.arange(len(used))
                g["tris"] = remap[tris]
                for kk in VERT_KEYS: g[kk] = g[kk][used]
            cut_note = f"visibility cut kept {sum(len(g['tris']) for g in groups.values()):,} of {before:,} triangles"
        else:
            cut_note = "visible.json is from an older build: " + cut_note

    # Each texture at the largest size it can show: texels per metre against the screen's pixels per
    # metre at the closest the camera gets (1440 px tall view, 30° fov), as in ds1_stage.py.
    def source_image(t):  # opened fresh each time (only the header is read until it's used): decoded
        src = j["textures"][t]  # textures aren't kept, as a big map has hundreds
        ii = src.get("source")
        if ii is None: ii = next(iter(src.get("extensions", {}).values()), {}).get("source")
        im_j = j["images"][ii]
        v = j["bufferViews"][im_j["bufferView"]]
        return Image.open(io.BytesIO(bytes(b[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]])))
    need, near = {}, {}
    for key, g in groups.items():
        t = key[0]
        if t is None: continue
        tr = g["tris"]
        a, b_, c_ = (g["pos"][tr[:, kk]] for kk in range(3))
        area = np.linalg.norm(np.cross(b_ - a, c_ - a), axis=1) / 2
        dist = np.linalg.norm((a + b_ + c_) / 3 - CAMERA_CENTER, axis=1)
        near[t] = min(near.get(t, 1e9), float(dist.min()) if len(dist) else 1e9)
        w, h = source_image(t).size
        uv = g["uv0"] * [w, h]
        ua, ub, uc = (uv[tr[:, kk]] for kk in range(3))
        e1, e2 = ub - ua, uc - ua
        uv_area = np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]) / 2
        ok = (area > 1e-6) & (uv_area > 1e-6)
        if not ok.any(): continue
        ppm = 1440 / (2 * np.maximum(dist[ok] - 9, 0.6) * math.tan(math.radians(15)))
        tpm = np.sqrt(uv_area[ok] / area[ok])
        need[t] = max(need.get(t, 0), float(np.percentile(np.minimum(1, ppm / tpm), 99)))

    glb = GLB()
    glb.j["asset"]["generator"] = "uma3d glb_stage"
    lm_note, lm_atlas = "", None
    if lm_img is not None and any(key[4] for key in groups):
        atlas, scale_lm = pack_lightmap(lm_img, [g for key, g in groups.items() if key[4]])
        lm_atlas = glb.image(Image.fromarray(atlas), "lightmap")
        glb.j["samplers"].append({"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071})
        glb.j["textures"][lm_atlas]["sampler"] = len(glb.j["samplers"]) - 1
        lm_note = f", lightmap atlas {atlas.shape[1]}x{atlas.shape[0]}" + (f" at {scale_lm:.2f}x" if scale_lm < 1 else "")
    samplers = {}
    tex_index = {}
    def texture(t, alpha):
        if (t, alpha) in tex_index: return tex_index[(t, alpha)]
        im = source_image(t)
        cap = TEX_MAX if near.get(t, 0) < FAR_TEX else TEX_FAR_MAX
        if t in need: cap = min(cap, 1 << max(6, math.ceil(math.log2(max(1, max(im.size) * need[t])))))
        if max(im.size) > cap:
            q = cap / max(im.size)
            im = im.resize((max(4, round(im.width * q)), max(4, round(im.height * q))), Image.LANCZOS)
        im = im.convert("RGBA" if alpha else "RGB")
        src_s = j.get("samplers", [{}])[j["textures"][t]["sampler"]] if "sampler" in j["textures"][t] else {}
        wrap = (src_s.get("wrapS", 10497), src_s.get("wrapT", 10497))
        if wrap not in samplers:
            glb.j["samplers"].append({"magFilter": 9729, "minFilter": 9987, "wrapS": wrap[0], "wrapT": wrap[1]})
            samplers[wrap] = len(glb.j["samplers"]) - 1
        ti = glb.image(im, f"t{t}")
        glb.j["textures"][ti]["sampler"] = samplers[wrap]
        tex_index[(t, alpha)] = ti
        return ti

    root = len(glb.j["nodes"])
    glb.j["nodes"].append({"name": vid, "children": []})
    glb.j["scenes"][0]["nodes"].append(root)
    draw_calls = tris_out = 0
    for key, g in groups.items():
        t, blend, cull, dmc, lmapped = key
        pos = g["pos"]
        lo, hi = pos.min(0), pos.max(0)
        center, half = (lo + hi) / 2, np.maximum((hi - lo) / 2, 1e-4)
        q = np.round((pos - center) / half * 32767).astype(np.int16)
        mat = {"name": f"m{draw_calls}", "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
               "extras": {"ds": {"blend": blend, "unlit": False, "dmc": list(dmc), "sky": False, "packed": not lmapped}}}
        if t is not None:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": texture(t, blend > 0)}
        if blend == 1: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        elif blend >= 2: mat["alphaMode"] = "BLEND"
        if not cull: mat["doubleSided"] = True
        glb.j["materials"].append(mat)
        attrs = {"POSITION": glb.accessor(q, "VEC3", normalized=True, minmax=(q.min(0).tolist(), q.max(0).tolist()))}
        uvq = np.round(g["uv0"] * 1024)
        attrs["TEXCOORD_0"] = glb.accessor(uvq.astype(np.int16), "VEC2") if np.abs(uvq).max(initial=0) < 32767 \
            else glb.accessor((g["uv0"] * 1024).astype(np.float32), "VEC2")
        if lmapped:  # the lightmap's light, tinted by COLOR_0 (the shader's vCol); no vertex light
            mat["extras"]["ds"].update({"lightmap": lm_atlas, "lmAtlas": True})
            attrs["TEXCOORD_2"] = glb.accessor(np.round(np.clip(g["uv2"], 0, 1) * 65535).astype(np.uint16), "VEC2", normalized=True)
            col = np.concatenate([g["rad"], g["a"][:, None]], 1)
            attrs["COLOR_0"] = glb.accessor(np.round(np.clip(col, 0, 1) * 255).astype(np.uint8), "VEC4", normalized=True) \
                if col.max(initial=0) <= 1 else glb.accessor(col.astype(np.float32), "VEC4")
            enc = np.zeros((len(pos), 4)); enc[:, 3] = 1
        else:
            enc = np.concatenate([np.sqrt(np.clip(g["rad"] / RAD_SCALE, 0, 1)), np.clip(g["a"], 0, 1)[:, None]], 1)
        attrs["_RAD"] = glb.accessor(np.round(enc * 255).astype(np.uint8), "VEC4", normalized=True)
        it = np.uint16 if len(pos) < 65536 else np.uint32
        prim = {"attributes": attrs, "indices": glb.accessor(g["tris"].astype(it).ravel(), "SCALAR", 34963),
                "material": len(glb.j["materials"]) - 1}
        glb.j["meshes"].append({"name": mat["name"], "primitives": [prim]})
        glb.j["nodes"].append({"name": mat["name"], "mesh": len(glb.j["meshes"]) - 1,
                               "translation": center.tolist(), "scale": half.tolist()})
        glb.j["nodes"][root]["children"].append(len(glb.j["nodes"]) - 1)
        draw_calls += 1
        tris_out += len(g["tris"])
    glb.j["extensionsUsed"] = glb.j["extensionsRequired"] = ["KHR_mesh_quantization", "EXT_texture_webp"] if glb.j["images"] else ["KHR_mesh_quantization"]
    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, f"{vid}.glb")
    glb.write(out)

    # The light she stands in, for the page's Scene lighting: the middle half of what falls around her.
    uma_light = [0.75, 0.75, 0.75]
    L = np.concatenate(around) if around else np.zeros((0, 3))
    if len(L) >= 20:
        y = L @ [0.299, 0.587, 0.114]
        o = np.argsort(y)
        mid = o[len(o) // 4: max(len(o) // 4 + 1, 3 * len(o) // 4)]
        uma_light = [round(float(x), 4) for x in L[mid].mean(0)]
    fog_col = hex_rgb(fog["color"]) if fog else [0.79, 0.72, 0.85]
    look = {
        "fog": {"near": fog["near"], "far": fog["far"], "color": fog_col, "max": 1} if fog
               else {"near": 1e5, "far": 1e5 + 1, "color": fog_col, "max": 0},
        "scatter": {"betaRay": 1, "betaMie": 1, "hgg": 0, "distanceMul": 0, "blend": 0,  # non-zero betas: the shader divides by them
                    "sunDir": SUN.round(4).tolist(), "sunColor": [0, 0, 0], "reflectance": [1, 1, 1]},
        "toneCorrect": np.eye(4).tolist(),
        "radScale": RAD_SCALE,
    }
    exposure = stage.get("exposure", 1)
    if s2_exposure:
        e = s2_exposure ** GAMMA
        lum = float(np.dot(stage.get("umaLight", uma_light), [0.299, 0.587, 0.114]))
        if lum > 0: e = min(e, UMA_KEY / lum)
        exposure *= e
        look["shoulder"] = SHOULDER
    name = stage.get("name") or sid
    if k: name = f"{name} {k + 1}"
    size = os.path.getsize(out)
    info = {"id": vid, "name": name, "game": game_of(model), "credit": stage.get("credit", ""), "file": f"stages/{vid}.glb", "bytes": size,
            "triangles": int(tris_out), "drawCalls": draw_calls, "maxDistance": stage.get("maxDistance", 9),
            "night": bool(stage.get("night")),
            # The map's own exposure (linear, from s2_to_glb) in the page's gamma space, at most UMA_KEY
            # on her, times the placer's.
            "exposure": round(exposure, 3),
            "umaLight": stage.get("umaLight", uma_light), "skyRadius": 0, "look": look}
    if stage.get("skybox"):  # {"file": "stages/sky/<name>.webp", "fog": horizon colour}: backdrop.js draws it
        info["skybox"] = stage["skybox"]
    if write_listing:
        listing = os.path.join(OUT, "stages.json")
        lst = json.load(open(listing, encoding="utf-8")) if os.path.exists(listing) else []
        lst = [e for e in lst if e["id"] != vid] + [info]
        lst.sort(key=lambda e: e["name"].lower())
        with open(listing, "w", encoding="utf-8") as fh:
            json.dump(lst, fh, indent=1, ensure_ascii=False)
            fh.write("\n")
    print(f"{out}: {size / 1e6:.1f} MB, {tris_out:,} of {total_in:,} triangles, {draw_calls} draw calls, "
          f"{len(tex_index)} textures{lm_note}, {cut_note}, light on her {uma_light}")
    return info


VERT_KEYS = ("pos", "uv0", "uv2", "rad", "a")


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


def pack_lightmap(img, groups):
    """Repack the lightmap charts the stage's lightmapped groups use into one atlas: each connected piece
    of their triangles by its texel rectangle plus an apron from the source (which s2_to_glb already
    smeared past the chart edges), rectangles that overlap merged into one (so no texel is packed twice),
    all shrunk evenly if they won't fit in LM_SIDE square. Rewrites each group's uv2 to the atlas;
    returns (atlas, scale)."""
    H, W = img.shape[:2]
    members, rects = [], []  # (group, vertex indices); [x0, y0, x1, y1] in source texels
    for g in groups:
        tr, n = g["tris"], len(g["pos"])
        e = np.concatenate([tr[:, [0, 1]], tr[:, [1, 2]]])
        _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
        order = np.argsort(lab, kind="stable")
        px = g["uv2"] * [W, H]
        for vi in np.split(order, np.flatnonzero(np.diff(lab[order])) + 1):
            lo, hi = px[vi].min(0), px[vi].max(0)
            members.append((g, vi))
            rects.append([max(0, math.floor(lo[0]) - LM_PAD), max(0, math.floor(lo[1]) - LM_PAD),
                          min(W, math.ceil(hi[0]) + LM_PAD), min(H, math.ceil(hi[1]) + LM_PAD)])
    # Merge rectangles that share a texel (repeatedly: a merged one can reach new ones). Each is painted
    # into a texel grid of rectangle ids, joined to whatever ids it covers: memory is the grid, however
    # many charts crowd one spot (a pairwise test per area went quadratic on a city's lightmap).
    R = np.array(rects, np.int64)
    owner = np.arange(len(R))
    grid = np.empty((H, W), np.int32)
    while True:
        parent = np.arange(len(R))
        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x
        grid.fill(-1)
        joined = False
        for i, (x0, y0, x1, y1) in enumerate(R.tolist()):
            sl = grid[y0:y1, x0:x1]
            if not sl.size: continue
            for o in np.unique(sl).tolist():
                if o < 0: continue
                ra, rb = find(o), find(i)
                if ra != rb: parent[ra] = rb; joined = True
            sl[...] = i
        if not joined: break
        _, lab = np.unique([find(i) for i in range(len(R))], return_inverse=True)
        merged = np.zeros((lab.max() + 1, 4), np.int64)
        merged[:, :2] = np.iinfo(np.int64).max
        np.minimum.at(merged[:, 0], lab, R[:, 0]); np.minimum.at(merged[:, 1], lab, R[:, 1])
        np.maximum.at(merged[:, 2], lab, R[:, 2]); np.maximum.at(merged[:, 3], lab, R[:, 3])
        owner = lab[owner]
        R = merged
    del grid
    order = np.argsort(owner, kind="stable")
    pieces = []
    for ms in np.split(order, np.flatnonzero(np.diff(owner[order])) + 1):
        x0, y0, x1, y1 = R[owner[ms[0]]]
        pieces.append((int(x0), int(y0), int(x1), int(y1), [members[m] for m in ms]))
    pieces.sort(key=lambda p: -(p[3] - p[1]))  # tallest first, for the shelves
    area = sum((p[2] - p[0]) * (p[3] - p[1]) for p in pieces)
    scale = min(1.0, math.sqrt(LM_SIDE * LM_SIDE * 0.85 / max(1, area)))
    while True:
        place, sx_, sy_, sh_, ok = [], 0, 0, 0, True
        for (x0, y0, x1, y1, ms) in pieces:
            w, h = max(2, round((x1 - x0) * scale)), max(2, round((y1 - y0) * scale))
            if sx_ + w > LM_SIDE: sx_, sy_, sh_ = 0, sy_ + sh_, 0
            if sy_ + h > LM_SIDE: ok = False; break
            place.append((x0, y0, x1, y1, ms, sx_, sy_, w, h))
            sx_ += w; sh_ = max(sh_, h)
        if ok: break
        scale *= 0.95
    side_h = 1 << max(4, math.ceil(math.log2(max(1, sy_ + sh_))))
    side_w = LM_SIDE if sy_ else 1 << max(4, math.ceil(math.log2(max(1, max(p[5] + p[7] for p in place)))))
    atlas = np.zeros((side_h, side_w, 3), np.uint8)
    new_uv = {id(g): g["uv2"].copy() for g in groups}
    for (x0, y0, x1, y1, ms, ax, ay, w, h) in place:
        tile = img[y0:y1, x0:x1]
        if tile.shape[1] != w or tile.shape[0] != h:
            tile = np.asarray(Image.fromarray(np.ascontiguousarray(tile)).resize((w, h), Image.BILINEAR))
        atlas[ay:ay + h, ax:ax + w] = tile
        fx, fy = w / (x1 - x0), h / (y1 - y0)
        for g, vi in ms:
            px = g["uv2"][vi] * [W, H]
            new_uv[id(g)][vi] = np.stack([(ax + (px[:, 0] - x0) * fx) / side_w, (ay + (px[:, 1] - y0) * fy) / side_h], 1)
    for g in groups: g["uv2"] = new_uv[id(g)]
    return atlas, scale


def write_full(groups, path):
    """The uncut geometry, one mesh per group in build order, for site/stage-cut.html."""
    glb = GLB()
    glb.j["extensionsUsed"] = glb.j["extensionsRequired"] = []
    glb.j["nodes"].append({"name": "full", "children": []})
    glb.j["scenes"][0]["nodes"].append(0)
    for key, g in groups.items():
        glb.j["materials"].append({"extras": {"ds": {"blend": key[1], "sky": False}}, "doubleSided": not key[2]})
        pos = g["pos"].astype(np.float32)
        it = np.uint16 if len(pos) < 65536 else np.uint32
        glb.j["meshes"].append({"primitives": [{"attributes": {"POSITION": glb.accessor(pos, "VEC3", minmax=(pos.min(0).tolist(), pos.max(0).tolist()))},
                                                "indices": glb.accessor(g["tris"].astype(it).ravel(), "SCALAR", 34963),
                                                "material": len(glb.j["materials"]) - 1}]})
        glb.j["nodes"].append({"mesh": len(glb.j["meshes"]) - 1})
        glb.j["nodes"][0]["children"].append(len(glb.j["nodes"]) - 1)
    for kk in ("textures", "images"): glb.j.pop(kk)
    glb.write(path)


def all_ids():
    idx = json.load(open(os.path.join(ROOT, "site", "placer-models", "index.json"), encoding="utf-8"))
    ds1 = {e["file"][:-4] for e in idx if "ds1" in e}
    out = []
    for e in idx:
        sid = e["file"][:-4]
        if sid not in ds1 and os.path.exists(os.path.join(ROOT, "Maps", sid, "stage.json")): out.append(sid)
    return out


if __name__ == "__main__":
    ids = all_ids() if sys.argv[1:] == ["--all"] else sys.argv[1:]
    for sid in ids:
        stage = json.load(open(os.path.join(ROOT, "Maps", sid, "stage.json"), encoding="utf-8"))
        for k in range(len(positions_of(stage))):
            build(sid, k)
