"""Convert CS:GO (Source 1 VBSP v21) maps into site/placer-models/csgo-*.glb.
Extends tools/source_to_glb.py to:
- Transform the 3D skybox (sky_camera brushes & props) into world space instead of dropping or leaking it.
- Add the 2D skybox cube (KHR_materials_unlit) when skyname has real textures (>8x8).
- Mark sky/skydome/UnlitGeneric skybox materials with KHR_materials_unlit.
- Register entries via source_to_glb.index_add().
"""
import math, os, struct, sys
from collections import Counter, defaultdict
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import source_to_glb as s


def add_2d_skybox(g, assets, skyname, center, radius):
    if not skyname:
        return False
    # Source skybox faces: rt (+X), lf (-X), bk (+Y), ft (-Y), up (+Z), dn (-Z)
    # In Source -> glTF: (x, y, z) -> (x, z, -y)
    # Verify textures exist and are > 8x8 (skip blank stubs like nukeblank)
    ims = {}
    for suf in ("up", "dn", "lf", "rt", "ft", "bk"):
        raw = assets.get(f"materials/skybox/{skyname}{suf}.vtf")
        if not raw:
            # Try via VMT $hdrbasetexture / $basetexture
            vmt = assets.get(f"materials/skybox/{skyname}{suf}.vmt")
            if vmt:
                _, m = s.kv_parse(vmt.decode("latin-1", "replace"))
                tex = m.get("$basetexture") or m.get("$hdrbasetexture") or m.get("$hdrcompressedtexture")
                if tex:
                    raw = assets.get(f"materials/{tex.lstrip('/')}.vtf")
        if not raw:
            return False
        im = s.decode_vtf(raw)
        if im is None or im.width <= 8 or im.height <= 8:
            return False
        ims[suf] = im

    r = radius
    cx, cy, cz = center
    # 6 inward-facing quads in Source coords, then transformed by to_gltf (which uses UNIT, so pass pre-scaled)
    # Build directly in glTF Y-up coords:
    # Source +X = glTF +X (rt), Source -X = glTF -X (lf)
    # Source +Y = glTF -Z (bk), Source -Y = glTF +Z (ft)
    # Source +Z = glTF +Y (up), Source -Z = glTF -Y (dn)
    faces = {
        "rt": ([(+r, +r, +r), (+r, +r, -r), (+r, -r, -r), (+r, -r, +r)], [(0, 0), (1, 0), (1, 1), (0, 1)]),
        "lf": ([(-r, +r, -r), (-r, +r, +r), (-r, -r, +r), (-r, -r, -r)], [(0, 0), (1, 0), (1, 1), (0, 1)]),
        "bk": ([(+r, +r, -r), (-r, +r, -r), (-r, -r, -r), (+r, -r, -r)], [(0, 0), (1, 0), (1, 1), (0, 1)]),
        "ft": ([(-r, +r, +r), (+r, +r, +r), (+r, -r, +r), (-r, -r, +r)], [(0, 0), (1, 0), (1, 1), (0, 1)]),
        "up": ([(-r, +r, -r), (+r, +r, -r), (+r, +r, +r), (-r, +r, +r)], [(0, 0), (1, 0), (1, 1), (0, 1)]),
        "dn": ([(-r, -r, +r), (+r, -r, +r), (+r, -r, -r), (-r, -r, -r)], [(0, 0), (1, 0), (1, 1), (0, 1)]),
    }
    if "extensionsUsed" not in g.j:
        g.j["extensionsUsed"] = []
    if "KHR_materials_unlit" not in g.j["extensionsUsed"]:
        g.j["extensionsUsed"].append("KHR_materials_unlit")

    prims = []
    for suf, (pts, uvs) in faces.items():
        pos = np.array([[p[0] + cx, p[1] + cy, p[2] + cz] for p in pts], np.float32)
        uv = np.array(uvs, np.float32)
        tris = np.array([[0, 1, 2], [0, 2, 3]], np.uint16)
        # Inward normals
        v0, v1, v2 = pos[0], pos[1], pos[2]
        n = np.cross(v1 - v0, v2 - v0)
        n = n / max(np.linalg.norm(n), 1e-9)
        nrm = np.tile(n.astype(np.float32), (4, 1))
        ti = g.image(ims[suf], f"sky_{skyname}_{suf}", False)
        # Use clamp-to-edge sampler for skybox faces
        clamp_samp = None
        for si, sp in enumerate(g.j["samplers"]):
            if sp.get("wrapS") == 33071 and sp.get("wrapT") == 33071:
                clamp_samp = si
                break
        if clamp_samp is None:
            g.j["samplers"].append({"wrapS": 33071, "wrapT": 33071})
            clamp_samp = len(g.j["samplers"]) - 1
        g.j["textures"][ti]["sampler"] = clamp_samp
        mat = {
            "name": f"sky_{skyname}_{suf}",
            "pbrMetallicRoughness": {"baseColorTexture": {"index": ti}, "metallicFactor": 0, "roughnessFactor": 1},
            "extensions": {"KHR_materials_unlit": {}},
        }
        g.j["materials"].append(mat)
        prims.append(g.primitive(pos, nrm, uv, tris, len(g.j["materials"]) - 1))
    g.add_node({"name": f"skybox_2d_{skyname}", "mesh": g.add_mesh(f"skybox_2d_{skyname}", prims)})
    return True


def convert_csgo(bsp_path, dst, roots):
    data = open(bsp_path, "rb").read()
    assert data[:4] == b"VBSP", f"Not VBSP: {bsp_path}"
    ver = struct.unpack_from("<i", data, 4)[0]
    L = [struct.unpack_from("<iiii", data, 8 + i * 16) for i in range(64)]
    lump = lambda i: s.lzma_maybe(data[L[i][0]:L[i][0] + L[i][1]])

    ents = s.parse_entities(lump(0).decode("latin-1", "replace"))
    planes = np.frombuffer(lump(1), np.dtype([("n", "<f4", 3), ("d", "<f4"), ("t", "<i4")]))
    texdata = np.frombuffer(lump(2), np.dtype([("refl", "<f4", 3), ("name", "<i4"), ("w", "<i4"), ("h", "<i4"), ("vw", "<i4"), ("vh", "<i4")]))
    verts = np.frombuffer(lump(3), "<f4").reshape(-1, 3).astype(np.float64)
    texinfo = np.frombuffer(lump(6), np.dtype([("s", "<f4", 4), ("t", "<f4", 4), ("l", "<f4", 8), ("flags", "<i4"), ("td", "<i4")]))
    faces = np.frombuffer(lump(7), np.dtype([("plane", "<u2"), ("side", "u1"), ("node", "u1"), ("fe", "<i4"), ("ne", "<i2"), ("ti", "<i2"), ("disp", "<i2"), ("fog", "<i2"), ("st", "u1", 4), ("light", "<i4"), ("area", "<f4"), ("lm", "<i4", 4), ("orig", "<i4"), ("np", "<u2"), ("fp", "<u2"), ("sg", "<u4")]))
    edges = np.frombuffer(lump(12), "<u2").reshape(-1, 2)
    surfedges = np.frombuffer(lump(13), "<i4")
    models = np.frombuffer(lump(14), np.dtype([("mins", "<f4", 3), ("maxs", "<f4", 3), ("origin", "<f4", 3), ("head", "<i4"), ("ff", "<i4"), ("nf", "<i4")]))
    nodes = np.frombuffer(lump(5), np.dtype([("plane", "<i4"), ("ch", "<i4", 2), ("mins", "<i2", 3), ("maxs", "<i2", 3), ("ff", "<u2"), ("nf", "<u2"), ("area", "<i2"), ("pad", "<i2")]))
    leaf_raw = lump(10)
    leaf_size = 32 if ver >= 20 or len(leaf_raw) % 56 else 56
    leaf_area = np.frombuffer(leaf_raw, "<i2").reshape(-1, leaf_size // 2)[:, 3] & 0x1FF
    dispinfo = lump(26)
    dispverts = np.frombuffer(lump(33), "<f4").reshape(-1, 5)
    strdata, strtab = lump(43), np.frombuffer(lump(44), "<i4")
    texname = lambda td: strdata[strtab[td]:strdata.index(b"\0", strtab[td])].decode("latin-1")

    def leaf_at(p):
        n = models[0]["head"]
        while n >= 0:
            pl = planes[nodes[n]["plane"]]
            n = nodes[n]["ch"][0 if np.dot(pl["n"], p) - pl["d"] >= 0 else 1]
        return -1 - n

    sky = next((e for e in ents if e.get("classname") == "sky_camera"), None)
    sky_origin = np.array(s.vec(sky.get("origin", "")), np.float64) if sky else None
    sky_scale = float(sky.get("scale", 16) or 16) if sky else 16.0
    sky_area = int(leaf_area[leaf_at(sky_origin)]) if sky is not None else None

    # Playable spawn in Source coords to distinguish separated skybox rooms
    spawn_src = None
    for cls in ("info_player_counterterrorist", "info_player_terrorist", "info_player_start"):
        e = next((e for e in ents if e.get("classname") == cls and "origin" in e), None)
        if e:
            spawn_src = np.array(s.vec(e["origin"]), np.float64)
            break

    sky_far_z = (sky_origin is not None and spawn_src is not None and abs(sky_origin[2] - spawn_src[2]) > 3500)

    def is_sky_pos(p):
        if sky_area is not None and int(leaf_area[leaf_at(p)]) == sky_area:
            return True
        if sky_far_z and abs(p[2] - sky_origin[2]) < 2200:
            return True
        return False

    g = s.GLB(os.path.splitext(os.path.basename(dst))[0])
    assets = s.Assets(lump(40), roots)
    mats = s.SourceMaterials(g, assets)
    counts = Counter()

    def displacement(di, poly):
        if len(poly) != 4:
            return None, None
        start = np.array(struct.unpack_from("<3f", dispinfo, di * 176))
        vstart, _, power = struct.unpack_from("<iii", dispinfo, di * 176 + 12)
        k = int(np.argmin(np.linalg.norm(poly - start, axis=1)))
        p = np.roll(poly, -k, axis=0)
        n = (1 << power) + 1
        out = np.zeros((n * n, 6))
        for y in range(n):
            ty = y / (n - 1)
            left, right = p[0] + (p[1] - p[0]) * ty, p[3] + (p[2] - p[3]) * ty
            for x in range(n):
                b = left + (right - left) * (x / (n - 1))
                dv = dispverts[vstart + y * n + x]
                out[y * n + x, :3] = b + dv[:3] * dv[3]
                out[y * n + x, 3:] = b
        tris = []
        for y in range(n - 1):
            for x in range(n - 1):
                a, b, c, d = y * n + x, y * n + x + 1, (y + 1) * n + x, (y + 1) * n + x + 1
                tris += [[a, c, b], [b, c, d]] if (x + y) % 2 == 0 else [[a, c, d], [a, d, b]]
        return out, np.array(tris)

    world = defaultdict(s.Batch)
    sky_world = defaultdict(s.Batch)

    def brush_faces(model_i, batches, sky_batches=None):
        m = models[model_i]
        for fi in range(m["ff"], m["ff"] + m["nf"]):
            f = faces[fi]
            if f["ti"] < 0:
                continue
            ti = texinfo[f["ti"]]
            if ti["flags"] & (0x2 | 0x4 | 0x40 | 0x80 | 0x100 | 0x200):
                continue
            td = texdata[ti["td"]]
            name = texname(ti["td"])
            mi = mats.get(name, tuple(td["refl"]))
            if mi is None:
                continue
            se = surfedges[f["fe"]:f["fe"] + f["ne"]]
            idx = np.where(se >= 0, edges[np.abs(se), 0], edges[np.abs(se), 1])
            poly = verts[idx]
            pl = planes[f["plane"]]
            normal = pl["n"].astype(np.float64) * (-1 if f["side"] else 1)
            in_s = (model_i == 0 and is_sky_pos(poly.mean(0) + normal * 2))
            if f["disp"] >= 0:
                pos, tris = displacement(int(f["disp"]), poly)
                if pos is None:
                    continue
                if model_i == 0 and is_sky_pos(pos[:, :3].mean(0) + normal * 2):
                    in_s = True
                base = pos[:, 3:]
                pos = pos[:, :3]
                tris = s.orient(pos, tris, np.tile(normal, (len(tris), 1)))
                nrm = s.smooth_normals(pos, tris)
                uvsrc = base
            else:
                if len(poly) < 3:
                    continue
                tris = np.array([[0, i, i + 1] for i in range(1, len(poly) - 1)])
                tris = s.orient(poly, tris, np.tile(normal, (len(tris), 1)))
                pos, nrm, uvsrc = poly, np.tile(normal, (len(poly), 1)), poly
            s_v, t_v = ti["s"].astype(np.float64), ti["t"].astype(np.float64)
            uv = np.stack([(uvsrc @ s_v[:3] + s_v[3]) / max(td["w"], 1), (uvsrc @ t_v[:3] + t_v[3]) / max(td["h"], 1)], 1)
            if in_s and sky_batches is not None and sky_origin is not None:
                pos = (pos - sky_origin) * sky_scale
                sky_batches[mi].add(pos, nrm, uv, tris)
                counts["sky_face"] += 1
            elif not in_s:
                batches[mi].add(pos, nrm, uv, tris)

    def emit(batches, name, node_extra=None):
        prims = []
        for mi, b in batches.items():
            pos, nrm, uv, tris = b.arrays()
            prims.append(g.primitive(s.to_gltf(pos), nrm @ s.C.T, uv, tris, mi))
        if not prims:
            return
        node = {"name": name, "mesh": g.add_mesh(name, prims)}
        if node_extra:
            node.update(node_extra)
        g.add_node(node)

    brush_faces(0, world, sky_world)
    world_pts = []
    for mi, b in world.items():
        pos, _, _, _ = b.arrays()
        world_pts.append(s.to_gltf(pos))
        emit({mi: b}, g.j["materials"][mi]["name"].split("/")[-1])
    for mi, b in sky_world.items():
        emit({mi: b}, "sky3d_" + g.j["materials"][mi]["name"].split("/")[-1])

    # Brush entities
    nbrush = 0
    for e in ents:
        if e.get("classname") not in s.BRUSH_CLASSES or not e.get("model", "").startswith("*"):
            continue
        if e.get("rendermode") in ("10",) or (e.get("rendermode") not in (None, "0") and e.get("renderamt") == "0"):
            continue
        mi = int(e["model"][1:])
        if mi >= len(models):
            continue
        orig = np.array(s.vec(e.get("origin", "")), np.float64)
        b = defaultdict(s.Batch)
        brush_faces(mi, b)
        if is_sky_pos(orig) and sky_origin is not None:
            emit(b, "sky3d_" + e["classname"],
                 {"matrix": s.node_matrix((orig - sky_origin) * sky_scale, s.vec(e.get("angles", "")), sky_scale)})
        else:
            emit(b, f'{e["classname"]} {e.get("targetname", "")}'.strip(),
                 {"matrix": s.node_matrix(orig, s.vec(e.get("angles", "")))})
        nbrush += 1

    # Static & entity props
    placements = []
    gl = lump(35)
    ngl = struct.unpack_from("<i", gl, 0)[0] if gl else 0
    for i in range(ngl):
        gid, gflags, gver, gofs, glen = struct.unpack_from("<iHHii", gl, 4 + i * 16)
        if gid != 0x73707270:
            continue
        sp = s.lzma_maybe(data[gofs:gofs + glen])
        o = 0
        nnames = struct.unpack_from("<i", sp, o)[0]; o += 4
        names = [sp[o + j * 128:o + j * 128 + 128].split(b"\0")[0].decode("latin-1") for j in range(nnames)]; o += 128 * nnames
        nleaf = struct.unpack_from("<i", sp, o)[0]; o += 4 + 2 * nleaf
        nprops = struct.unpack_from("<i", sp, o)[0]; o += 4
        if not nprops:
            continue
        stride = (len(sp) - o) // nprops
        for j in range(nprops):
            p = o + j * stride
            origin = struct.unpack_from("<3f", sp, p)
            angles = struct.unpack_from("<3f", sp, p + 12)
            ptype = struct.unpack_from("<H", sp, p + 24)[0]
            skin = struct.unpack_from("<i", sp, p + 32)[0]
            scale = struct.unpack_from("<f", sp, p + 76)[0] if gver >= 11 and stride >= 80 else 1.0
            if not (0.01 < scale < 100):
                scale = 1.0
            if ptype < len(names):
                placements.append((names[ptype], origin, angles, scale, skin))
    for e in ents:
        if e.get("classname") in s.PROP_CLASSES and e.get("model", "").lower().endswith(".mdl"):
            if e.get("rendermode") == "10" or e.get("disableshadows") == "x":
                continue
            placements.append((e["model"], tuple(s.vec(e.get("origin", ""))), tuple(s.vec(e.get("angles", ""))),
                               float(e.get("modelscale", 1) or 1), int(e.get("skin", 0) or 0)))

    prop_meshes, missing_models, placed = {}, Counter(), 0
    for path, origin, angles, scale, skin in placements:
        orig_arr = np.array(origin, np.float64)
        in_s = is_sky_pos(orig_arr + [0, 0, 4])
        if in_s and sky_origin is not None:
            origin = tuple((orig_arr - sky_origin) * sky_scale)
            scale = scale * sky_scale
            counts["sky_prop"] += 1
        key = path.lower()
        if key not in prop_meshes:
            parts = s.read_model(assets, path)
            prims = []
            for mname, p, n, uv, t in parts or []:
                mi = mats.get(mname)
                if mi is None:
                    continue
                if "sky" in mname.lower() or "skydome" in mname.lower():
                    m_obj = g.j["materials"][mi]
                    m_obj.setdefault("extensions", {})["KHR_materials_unlit"] = {}
                    g.j.setdefault("extensionsUsed", [])
                    if "KHR_materials_unlit" not in g.j["extensionsUsed"]:
                        g.j["extensionsUsed"].append("KHR_materials_unlit")
                prims.append(g.primitive(s.to_gltf(p), n @ s.C.T, uv, t, mi))
            prop_meshes[key] = g.add_mesh(path.split("/")[-1], prims) if prims else None
            if parts is None:
                missing_models[path] += 1
        if prop_meshes[key] is None:
            continue
        prefix = "sky3d_" if in_s else ""
        g.add_node({"name": prefix + path.split("/")[-1].removesuffix(".mdl"), "mesh": prop_meshes[key],
                    "matrix": s.node_matrix(origin, angles, scale)})
        placed += 1

    # Add 2D skybox if available
    ws = next((e for e in ents if e.get("classname") == "worldspawn"), {})
    if world_pts:
        all_p = np.concatenate(world_pts)
        center = (all_p.min(0) + all_p.max(0)) / 2
        radius = float(np.linalg.norm(all_p.max(0) - all_p.min(0))) * 2.5
        if add_2d_skybox(g, assets, ws.get("skyname", ""), center, max(radius, 300.0)):
            counts["sky2d"] += 1

    g.write(dst)
    tris = sum(g.j["accessors"][p["indices"]]["count"] // 3 for m in g.j.get("meshes", []) for p in m["primitives"])
    print(f"{dst}: VBSP v{ver}, {len(world)} world mats, {nbrush} brush ents, {placed} props "
          f"({len(prop_meshes)} models), {tris:,} unique tris, {len(g.j.get('images', []))} imgs, "
          f"{os.path.getsize(dst) / 1e6:.1f} MB, sky={dict(counts)}")
    if missing_models:
        print(f"  {len(missing_models)} models not found, e.g. {list(missing_models)[:5]}")
    if mats.missing:
        print(f"  {len(mats.missing)} textures not found, e.g. {list(mats.missing)[:5]}")
    return s.spawn_point(ents)


MAPS = [
    ("de_dust2", "Dust 2"),
    ("de_cbble", "Cobblestone"),
    ("de_overpass", "Overpass"),
    ("de_mirage", "Mirage"),
    ("de_nuke", "Nuke"),
    ("de_inferno", "Inferno"),
]

if __name__ == "__main__":
    csgo_dir = r"F:\SteamLibrary\steamapps\common\csgo legacy\csgo"
    roots = [os.path.join(csgo_dir, "pak01_dir.vpk")]
    targets = sys.argv[1:] or [m[0] for m in MAPS]
    for bsp_name, display in MAPS:
        if bsp_name not in targets:
            continue
        bsp = os.path.join(csgo_dir, "maps", f"{bsp_name}.bsp")
        fname = f"csgo-{s.slug(display)}.glb"
        dst = os.path.join(s.ROOT, "site", "placer-models", fname)
        spot = convert_csgo(bsp, dst, roots)
        s.index_add(fname, display, "Counter-Strike: Global Offensive",
                    bsp.replace("\\", "/") + ", spot = a player start", spot)
        print(f"  indexed {fname} spot={spot}")
