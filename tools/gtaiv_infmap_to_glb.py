"""Extract iconic regions of GTA IV - Liberty City [INFMAP] directly from the 3 GMod Workshop GMAs
into site/placer-models/gm-gtaiv-*.glb and register them in site/placer-models/index.json.
"""
import json
import os
import struct
import sys
import time
from collections import defaultdict
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import source_to_glb as s2g

GMAS = [
    r"F:\SteamLibrary\steamapps\workshop\content\4000\3795027139\gmpublisher.gma",
    r"F:\SteamLibrary\steamapps\workshop\content\4000\3795049095\gmpublisher.gma",
    r"F:\SteamLibrary\steamapps\workshop\content\4000\3795051564\gmpublisher.gma",
]

CHUNK_M = 4286.0 / 39.3701  # 108.86434 metres per chunk
RZ_M90 = s2g.angle_matrix(0, -90, 0)  # Angle(0, -90, 0) from cl_rendermap.lua
C = s2g.C  # Source (x, y, z) -> glTF (x, z, -y)

REGIONS = [
    ("gm-gtaiv-hove-beach.glb",    "GTA IV - Hove Beach (Spawn)",    7, -9, (29139 / 39.3701, -37843 / 39.3701, 620 / 39.3701)),
    ("gm-gtaiv-star-junction.glb", "GTA IV - Star Junction",        -1,  1, None),
    ("gm-gtaiv-middle-park.glb",   "GTA IV - Middle Park",           0,  4, None),
    ("gm-gtaiv-broker-bridge.glb", "GTA IV - Broker Bridge",         4, -5, None),
]


def _read_cstr(f):
    buf = bytearray()
    while True:
        b = f.read(1)
        if not b or b == b"\x00":
            break
        buf.extend(b)
    return buf.decode("utf-8", errors="replace")


class GmaAssets:
    def __init__(self, gma_paths):
        self.fhs = []
        self.index = {}
        for p in gma_paths:
            if not os.path.exists(p):
                continue
            fh = open(p, "rb")
            self.fhs.append(fh)
            assert fh.read(4) == b"GMAD"
            ver = struct.unpack("<B", fh.read(1))[0]
            fh.read(16)
            if ver > 1:
                while _read_cstr(fh):
                    pass
            for _ in range(3):
                _read_cstr(fh)
            fh.read(4)
            entries = []
            while True:
                idx = struct.unpack("<I", fh.read(4))[0]
                if idx == 0:
                    break
                fn = _read_cstr(fh).lower().replace("\\", "/").lstrip("/")
                sz = struct.unpack("<q", fh.read(8))[0]
                fh.read(4)
                entries.append((fn, sz))
            ofs = fh.tell()
            for fn, sz in entries:
                self.index.setdefault(fn, (fh, ofs, sz))
                ofs += sz

    def get(self, path):
        k = path.lower().replace("\\", "/").lstrip("/")
        e = self.index.get(k)
        if not e:
            return None
        fh, ofs, sz = e
        fh.seek(ofs)
        return fh.read(sz)


def build_region(assets, out_file, display_name, cx, cy, exact_spawn_src=None, radius=1):
    t0 = time.time()
    dst = os.path.join(ROOT, "site", "placer-models", out_file)
    g = s2g.GLB(os.path.splitext(out_file)[0])
    mats = s2g.SourceMaterials(g, assets)

    origin_src = np.array([cx * CHUNK_M, cy * CHUNK_M, 0.0], np.float64)
    half_box = (radius + 0.5) * CHUNK_M  # footprint of high-detail chunks around origin_src
    lod_max_dist = 1400.0

    batches = defaultdict(s2g.Batch)
    center_z_samples = []
    n_mdls = 0

    for dx in range(-radius, radius + 1):
        for dy in range(-radius, radius + 1):
            tx, ty = cx + dx, cy + dy
            chunk_off = np.array([dx * CHUNK_M, dy * CHUNK_M, 0.0], np.float64)
            for i in range(1, 8):
                fn = f"models/gtaivchunks/{tx}_{ty}_0_{i:03d}.mdl"
                if fn not in assets.index:
                    continue
                parts = s2g.read_model(assets, fn)
                if not parts:
                    continue
                n_mdls += 1
                for mname, pos, nrm, uv, tris in parts:
                    mi = mats.get(mname)
                    if mi is None:
                        continue
                    wpos = (pos @ RZ_M90.T) + chunk_off
                    wnrm = nrm @ RZ_M90.T
                    batches[mi].add(wpos, wnrm, uv, tris)
                    if dx == 0 and dy == 0:
                        # collect near-center upward-facing vertices for a sensible default spot height
                        near = (np.abs(wpos[:, 0]) < 25) & (np.abs(wpos[:, 1]) < 25) & (wnrm[:, 2] > 0.7)
                        if np.any(near):
                            center_z_samples.append(wpos[near, 2])

    # Add distant city LOD skyline outside the high-detail box, within lod_max_dist
    for i in range(1, 9):
        fn = f"models/gtaivchunkslod/ivlod{i}.mdl"
        if fn not in assets.index:
            continue
        parts = s2g.read_model(assets, fn)
        if not parts:
            continue
        for mname, pos, nrm, uv, tris in parts:
            mi = mats.get(mname)
            if mi is None:
                continue
            wpos = (pos @ RZ_M90.T) - origin_src
            wnrm = nrm @ RZ_M90.T
            c = wpos[tris].mean(1)
            in_hd = (np.abs(c[:, 0]) < half_box - 2.0) & (np.abs(c[:, 1]) < half_box - 2.0)
            in_range = (c[:, 0] ** 2 + c[:, 1] ** 2) < (lod_max_dist ** 2)
            keep = (~in_hd) & in_range
            if not np.any(keep):
                continue
            ktris = tris[keep]
            used, inv = np.unique(ktris.ravel(), return_inverse=True)
            batches[mi].add(wpos[used], wnrm[used], uv[used], inv.reshape(-1, 3))

    # Add water plane (cropped to lod_max_dist)
    for wfn in ("models/gtaivwater/water.mdl", "models/gtaivwater/water2.mdl"):
        if wfn in assets.index:
            parts = s2g.read_model(assets, wfn)
            if parts:
                for mname, pos, nrm, uv, tris in parts:
                    mi = mats.get(mname)
                    if mi is None:
                        continue
                    wpos = (pos @ RZ_M90.T) - origin_src
                    wnrm = nrm @ RZ_M90.T
                    c = wpos[tris].mean(1)
                    keep = (c[:, 0] ** 2 + c[:, 1] ** 2) < (lod_max_dist ** 2)
                    if not np.any(keep):
                        continue
                    ktris = tris[keep]
                    used, inv = np.unique(ktris.ravel(), return_inverse=True)
                    batches[mi].add(wpos[used], wnrm[used], uv[used], inv.reshape(-1, 3))
            break

    # Emit one node per material (already in metres, just rotate Source -> glTF via C)
    total_tris = 0
    for mi, b in batches.items():
        pos, nrm, uv, tris = b.arrays()
        total_tris += len(tris)
        prim = g.primitive(pos @ C.T, nrm @ C.T, uv, tris, mi)
        name = g.j["materials"][mi]["name"]
        g.add_node({"name": name, "mesh": g.add_mesh(name, [prim])})

    g.write(dst)

    if exact_spawn_src is not None:
        sp = (np.array(exact_spawn_src, np.float64) - origin_src) @ C.T
        spot = [round(float(x), 2) for x in sp]
    elif center_z_samples:
        zs = np.concatenate(center_z_samples)
        z = float(np.percentile(zs, 25))
        spot = [0.0, round(z, 2), 0.0]
    else:
        spot = [0.0, 10.0, 0.0]

    sz_mb = os.path.getsize(dst) / 1e6
    print(f"OK {out_file}: {n_mdls} chunk mdls, {total_tris:,} tris, {len(g.j.get('images', []))} textures, "
          f"{sz_mb:.1f} MB in {time.time() - t0:.1f}s spot={spot}", flush=True)
    return {
        "file": out_file,
        "name": display_name,
        "game": "Garry's Mod",
        "scale": 1,
        "source": f"GMod Workshop 3795027139/3795049095/3795051564 (GTA IV InfMap chunk {cx},{cy} 3x3 + LOD)",
        "spot": spot,
    }


def main():
    assets = GmaAssets(GMAS)
    print(f"Indexed {len(assets.index)} files across {len(assets.fhs)} GMAs", flush=True)
    entries = []
    for out_file, display_name, cx, cy, exact_spawn in REGIONS:
        entries.append(build_region(assets, out_file, display_name, cx, cy, exact_spawn))

    index_path = os.path.join(ROOT, "site", "placer-models", "index.json")
    index = json.load(open(index_path, encoding="utf-8"))
    by_file = {e["file"]: e for e in index}
    order = [e["file"] for e in index]
    for e in entries:
        if e["file"] not in by_file:
            order.append(e["file"])
        by_file[e["file"]] = e
    new_index = [by_file[f] for f in order]
    with open(index_path, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join("  " + json.dumps(e, ensure_ascii=False) for e in new_index) + "\n]\n")
    print(f"Updated {index_path} with {len(entries)} GTA IV Liberty City regions.", flush=True)


if __name__ == "__main__":
    main()
