"""Bake raytraced Sun Shadows + Hemisphere Ambient Occlusion directly into the _RAD vertex lighting
attribute of built stages (site/stages/<vid>.glb) using Blender 5.2's native C++ BVHTree.

Uses Maps/<vid>/full.glb as the shadow-caster occluder mesh when available so walls, roofs, and
window frames behind the camera cast real shadows and sunlight shafts into the visible scene.

Run via Blender 5.2 headless:
    "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe" -b -P tools/bake_stage_light.py -- eft-factory eft-factory-2 ...
"""
import json
import math
import os
import struct
import sys
import time
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STAGES_DIR = os.path.join(ROOT, "site", "stages")
MAPS_DIR = os.path.join(ROOT, "Maps")
LISTING = os.path.join(STAGES_DIR, "stages.json")
RAD_SCALE = 4.0

# Lighting profiles: (sky_rgb, ground_rgb, sun_rgb, sun_dir, ao_floor, ao_dist, shadow_strength)
def lighting_profile(vid, game):
    v = (vid or "").lower()
    g = (game or "").lower()
    if "escape from tarkov" in g or v.startswith(("eft-", "gm-wyk-boreas")):
        if "factory" in v:
            # Matches Factory's moody industrial interior: deep cool shadows + warm golden sunbeams through upper windows
            sd = np.array([0.48, 0.58, 0.66], np.float64)
            sd /= np.linalg.norm(sd)
            return (
                np.array([0.36, 0.40, 0.46]),  # sky bounce (cool dusty blue-grey)
                np.array([0.16, 0.14, 0.12]),  # ground bounce (dark warm industrial)
                np.array([1.25, 0.90, 0.52]),  # warm golden afternoon sun shafts
                sd,
                0.24,  # deep moody AO floor in occluded corners
                6.5,   # AO ray distance (m)
                0.92,  # strong shadow contrast
            )
        if "labs" in v or "labyrinth" in v:
            sd = np.array([0.30, 0.90, 0.32], np.float64)
            sd /= np.linalg.norm(sd)
            return (
                np.array([0.56, 0.60, 0.64]),
                np.array([0.22, 0.23, 0.25]),
                np.array([0.55, 0.60, 0.66]),
                sd,
                0.28,
                6.0,
                0.78,
            )
        if "icebreaker" in v or "boreas" in v:
            sd = np.array([0.45, 0.62, 0.64], np.float64)
            sd /= np.linalg.norm(sd)
            return (
                np.array([0.60, 0.68, 0.78]),
                np.array([0.28, 0.32, 0.38]),
                np.array([0.62, 0.58, 0.50]),
                sd,
                0.32,
                7.0,
                0.80,
            )
        # Outdoor Tarkov (Customs, Reserve, Woods, Shoreline, Lighthouse, Interchange, Ground Zero, Streets, Terminal)
        sd = np.array([0.50, 0.56, 0.66], np.float64)
        sd /= np.linalg.norm(sd)
        return (
            np.array([0.56, 0.60, 0.66]),
            np.array([0.24, 0.23, 0.21]),
            np.array([0.92, 0.74, 0.52]),
            sd,
            0.30,
            7.0,
            0.85,
        )

    if "call of duty" in g or v.startswith(("gm-pentagon", "gm-nz-pentagon")):
        sd = np.array([0.35, 0.85, 0.40], np.float64)
        sd /= np.linalg.norm(sd)
        return (
            np.array([0.48, 0.52, 0.54]),
            np.array([0.20, 0.20, 0.18]),
            np.array([0.58, 0.54, 0.44]),
            sd,
            0.28,
            6.0,
            0.80,
        )

    if "grand theft auto iv" in g or v.startswith("gm-gtaiv-"):
        sd = np.array([0.52, 0.58, 0.63], np.float64)
        sd /= np.linalg.norm(sd)
        return (
            np.array([0.60, 0.63, 0.68]),
            np.array([0.26, 0.25, 0.23]),
            np.array([0.74, 0.62, 0.46]),
            sd,
            0.34,
            7.0,
            0.80,
        )

    if "persona 3 reload" in g or v.startswith("gm-p3r-"):
        sd = np.array([0.35, 0.85, 0.40], np.float64)
        sd /= np.linalg.norm(sd)
        return (
            np.array([0.68, 0.60, 0.56]),
            np.array([0.30, 0.24, 0.26]),
            np.array([0.56, 0.44, 0.36]),
            sd,
            0.36,
            5.5,
            0.70,
        )

    # Default realistic AO + soft sun shadows for other new maps (JSRF, Minecraft, etc.)
    sd = np.array([0.35, 0.85, 0.40], np.float64)
    sd /= np.linalg.norm(sd)
    return (
        np.array([0.80, 0.80, 0.80]),
        np.array([0.46, 0.46, 0.46]),
        np.array([0.42, 0.42, 0.40]),
        sd,
        0.48,
        5.0,
        0.65,
    )


def read_glb(path):
    with open(path, "rb") as f:
        magic, ver, length = struct.unpack("<III", f.read(12))
        assert magic == 0x46546C67
        jlen, jtype = struct.unpack("<II", f.read(8))
        j = json.loads(f.read(jlen))
        blen, btype = struct.unpack("<II", f.read(8))
        b = bytearray(f.read(blen))
    return j, b


def write_glb(path, j, b):
    js = json.dumps(j, separators=(",", ":")).encode("utf-8")
    js += b" " * (-len(js) % 4)
    while len(b) % 4:
        b.append(0)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(b)))
        f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        f.write(struct.pack("<II", len(b), 0x004E4942))
        f.write(b)
    os.replace(tmp, path)


def read_acc(j, b, idx):
    a = j["accessors"][idx]
    bv = j["bufferViews"][a["bufferView"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    dt = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
    arr = np.frombuffer(b, dt, count=a["count"] * ncomp, offset=off)
    if ncomp > 1:
        arr = arr.reshape(a["count"], ncomp)
    return arr, off


def extract_occluder_bvh(glb_path):
    """Build a C++ BVHTree from all opaque/cutout triangles of glb_path."""
    j, b = read_glb(glb_path)
    mats = j.get("materials", [])
    all_verts = []
    all_polys = []
    v_off = 0
    for mesh in j.get("meshes", []):
        for p in mesh.get("primitives", []):
            if p.get("mode", 4) != 4:
                continue
            mi = p.get("material", -1)
            if 0 <= mi < len(mats):
                # Skip transparent glass so sunlight passes through windows!
                if mats[mi].get("alphaMode") == "BLEND":
                    continue
                if "glass" in (mats[mi].get("name") or "").lower():
                    continue
            pos, _ = read_acc(j, b, p["attributes"]["POSITION"])
            if "indices" in p:
                tris, _ = read_acc(j, b, p["indices"])
                tris = tris.astype(np.int32).reshape(-1, 3)
            else:
                tris = np.arange(len(pos), dtype=np.int32).reshape(-1, 3)
            all_verts.append(pos.astype(np.float32))
            all_polys.append(tris + v_off)
            v_off += len(pos)
    if not all_verts:
        return None
    V = np.concatenate(all_verts, axis=0)
    F = np.concatenate(all_polys, axis=0)
    # BVHTree.FromPolygons expects sequences of 3-tuples
    return BVHTree.FromPolygons(V.tolist(), F.tolist())


def hemisphere_dirs(n=10):
    """Cosine-weighted Fibonacci hemisphere directions around +Y."""
    dirs = []
    phi = (1.0 + math.sqrt(5.0)) / 2.0
    for i in range(n):
        u = (i + 0.5) / n
        r = math.sqrt(u)
        theta = 2.0 * math.pi * i / phi
        x = r * math.cos(theta)
        z = r * math.sin(theta)
        y = math.sqrt(max(0.0, 1.0 - u))
        dirs.append(np.array([x, y, z], np.float64))
    return dirs


HEMI_LOCAL = hemisphere_dirs(10)


def bake_stage(vid, game_name):
    t0 = time.time()
    stage_glb = os.path.join(STAGES_DIR, f"{vid}.glb")
    if not os.path.exists(stage_glb):
        print(f"SKIP {vid}: {stage_glb} not found", flush=True)
        return None

    full_glb = os.path.join(MAPS_DIR, vid, "full.glb")
    occ_glb = full_glb if os.path.exists(full_glb) else stage_glb
    bvh = extract_occluder_bvh(occ_glb)
    if bvh is None:
        return None

    sky_rgb, ground_rgb, sun_rgb, sun_dir, ao_floor, ao_dist, shadow_str = lighting_profile(vid, game_name)
    # 3 jittered sun directions for soft shadow penumbras
    up = np.array([0.0, 1.0, 0.0]) if abs(sun_dir[1]) < 0.95 else np.array([1.0, 0.0, 0.0])
    su = np.cross(up, sun_dir); su /= np.linalg.norm(su)
    sv = np.cross(sun_dir, su)
    sun_rays = [
        Vector(sun_dir.tolist()),
        Vector(((sun_dir + 0.035 * su + 0.02 * sv) / np.linalg.norm(sun_dir + 0.035 * su + 0.02 * sv)).tolist()),
        Vector(((sun_dir - 0.035 * su + 0.02 * sv) / np.linalg.norm(sun_dir - 0.035 * su + 0.02 * sv)).tolist()),
    ]

    j, b = read_glb(stage_glb)
    ray_cast = bvh.ray_cast
    total_v = 0
    near_lits = []

    for mesh in j.get("meshes", []):
        for p in mesh.get("primitives", []):
            at = p.get("attributes", {})
            if "_RAD" not in at or "POSITION" not in at:
                continue
            pos, _ = read_acc(j, b, at["POSITION"])
            rad_u8, rad_off = read_acc(j, b, at["_RAD"])
            if "indices" in p:
                tris, _ = read_acc(j, b, p["indices"])
                tris = tris.astype(np.int32).reshape(-1, 3)
            else:
                tris = np.arange(len(pos), dtype=np.int32).reshape(-1, 3)

            # Compute smooth vertex normals from faces
            nrm = np.zeros_like(pos, dtype=np.float64)
            p64 = pos.astype(np.float64)
            fn = np.cross(p64[tris[:, 1]] - p64[tris[:, 0]], p64[tris[:, 2]] - p64[tris[:, 0]])
            for k in range(3):
                np.add.at(nrm, tris[:, k], fn)
            nlen = np.linalg.norm(nrm, axis=1, keepdims=True)
            nrm = np.where(nlen > 1e-8, nrm / np.maximum(nlen, 1e-8), np.array([0.0, 1.0, 0.0]))

            nv = len(pos)
            total_v += nv
            sun_vis = np.empty(nv, dtype=np.float32)
            ao = np.empty(nv, dtype=np.float32)

            # Precompute local tangent frames for AO hemisphere rays
            for i in range(nv):
                px, py, pz = float(p64[i, 0]), float(p64[i, 1]), float(p64[i, 2])
                nx, ny, nz = float(nrm[i, 0]), float(nrm[i, 1]), float(nrm[i, 2])
                orig = Vector((px + nx * 0.07, py + ny * 0.07, pz + nz * 0.07))

                # Sun shadow (only raycast if facing sun)
                ndotl = nx * sun_dir[0] + ny * sun_dir[1] + nz * sun_dir[2]
                if ndotl > 0.02:
                    hits = 0
                    for sr in sun_rays:
                        loc, _, _, _ = ray_cast(orig, sr, 140.0)
                        if loc is not None:
                            hits += 1
                    sun_vis[i] = 1.0 - (hits / 3.0) * shadow_str
                else:
                    sun_vis[i] = 0.0

                # Hemisphere AO (10 rays around vertex normal)
                if abs(ny) < 0.92:
                    tx, ty, tz = -nz, 0.0, nx
                else:
                    tx, ty, tz = 1.0, 0.0, 0.0
                tl = math.sqrt(tx * tx + ty * ty + tz * tz)
                tx /= tl; ty /= tl; tz /= tl
                bx = ny * tz - nz * ty
                by = nz * tx - nx * tz
                bz = nx * ty - ny * tx

                occ = 0.0
                for d in HEMI_LOCAL:
                    dx = d[0] * tx + d[1] * nx + d[2] * bx
                    dy = d[0] * ty + d[1] * ny + d[2] * by
                    dz = d[0] * tz + d[1] * nz + d[2] * bz
                    loc, _, _, dist = ray_cast(orig, Vector((dx, dy, dz)), ao_dist)
                    if loc is not None:
                        # Closer occluders darken more strongly
                        occ += 1.0 - 0.5 * (dist / ao_dist)
                ao[i] = max(0.0, 1.0 - occ / len(HEMI_LOCAL))

            hemi = ground_rgb[None, :] + (sky_rgb - ground_rgb)[None, :] * (nrm[:, 1:2] * 0.5 + 0.5)
            ndotl_arr = np.clip(nrm @ sun_dir, 0.0, 1.0)[:, None]
            ao_fac = (ao_floor + (1.0 - ao_floor) * ao)[:, None]
            lit = hemi * ao_fac + sun_rgb[None, :] * ndotl_arr * sun_vis[:, None]

            # Preserve alpha channel from original _RAD
            out_u8 = np.empty((nv, 4), dtype=np.uint8)
            out_u8[:, :3] = np.round(np.sqrt(np.clip(lit / RAD_SCALE, 0.0, 1.0)) * 255.0).astype(np.uint8)
            out_u8[:, 3] = rad_u8[:, 3]
            raw_bytes = out_u8.tobytes()
            b[rad_off : rad_off + len(raw_bytes)] = raw_bytes

            near = (np.hypot(p64[:, 0], p64[:, 2]) < 3.5) & (p64[:, 1] > -1.0) & (p64[:, 1] < 3.0)
            if np.any(near):
                near_lits.append(lit[near])

    write_glb(stage_glb, j, b)
    uma_light = None
    if near_lits:
        ul = np.concatenate(near_lits, axis=0).mean(0)
        # Keep Uma comfortably readable even in moody Factory shadows
        uma_light = [round(float(max(0.32, min(1.0, c))), 4) for c in ul]
    print(f"BAKED {vid}: {total_v:,} verts in {time.time() - t0:.1f}s umaLight={uma_light}", flush=True)
    return uma_light


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    no_listing = "--no-listing" in argv
    vids = [a for a in argv if a != "--no-listing"]
    if not vids:
        print("Usage: blender -b -P tools/bake_stage_light.py -- [--no-listing] <vid1> [vid2 ...]")
        return
    lst = json.load(open(LISTING, encoding="utf-8"))
    by_id = {e["id"]: e for e in lst}
    updated = 0
    for vid in vids:
        e = by_id.get(vid)
        game = e.get("game", "") if e else ""
        ul = bake_stage(vid, game)
        if ul is not None:
            print(f"UMALIGHT {vid} {json.dumps(ul)}", flush=True)
            if e and not no_listing:
                e["umaLight"] = ul
                updated += 1
    if updated and not no_listing:
        tmp = LISTING + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(lst, f, indent=1, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp, LISTING)


if __name__ == "__main__":
    main()
