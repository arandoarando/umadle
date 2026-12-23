"""Builds the free-mode prop library (placeable props) from the game's asset bundles.

    tools/.venv/Scripts/python tools/props_lib.py --survey OUT_DIR [prefix ...]
        -> OUT_DIR/<prefab>.glb for every candidate prefab (to look through and pick from)
    tools/.venv/Scripts/python tools/props_lib.py [prop id ...]
        -> site/props/lib/<id>.glb for every prop in tools/props-lib.json, and
           site/props/lib/index.json (the catalogue the site's prop menu reads)

tools/props-lib.json lists the chosen props: {"categories": [...], "props": [{"id", "name",
"category", "prefab", "scale"?}]}. A prop made here instead of ripped has "custom" (the script that
writes its GLB) in place of "prefab": its GLB is kept as it is and only listed. Thumbnails come from site/thumbs.html?props afterwards.
Each GLB is a static mesh (skinning baked into rest pose), centred on X/Z with its lowest point
at y = 0, so the site can drop it on the floor and spin it about its own middle.
"""
import json
import struct
import sys
import traceback
from pathlib import Path

import numpy as np

import umadb
from mini import Model

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "props" / "lib"
LIST = Path(__file__).with_name("props-lib.json")
SURVEY_PREFIXES = ["3d/chara/prop/", "3d/chara/toonprop/", "3d/chara/richprop/", "3d/env/mini/", "3d/env/home/"]


def build(prefab, out_path, name=None):
    model = Model()
    model.add(prefab, {})
    # The env pieces' floor shadows are multiply-blended quads in-game; glTF would draw them black.
    model.meshes = [m for m in model.meshes if "shadow" not in m[7].lower()]
    if not model.meshes:
        raise ValueError("no meshes")
    # Static prop: the meshes are already baked to rest-pose world positions (Unity space). Collapse
    # the skeleton to a single root bone so the GLB is cheap, then sit it on the floor, centred.
    pos = np.concatenate([m[1] for m in model.meshes])
    lo, hi = pos.min(0), pos.max(0)
    shift = np.array([-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2])
    model.bones = {"root": (None, np.eye(4))}
    model._world = {}
    meshes = []
    for go, p, n, uv, joints, w, tris, mat, tex in model.meshes:
        joints = np.full(joints.shape, "root", object)
        w = np.tile([1.0, 0, 0, 0], (len(p), 1))
        meshes.append((go, p + shift, n, uv, joints, w, tris, mat, tex))
    model.meshes = meshes
    size = hi - lo
    model.write(out_path, {"prop": name or out_path.stem, "source": prefab,
                           "size": [round(float(v), 4) for v in size]})
    return size


def built_size(path):
    """The size a GLB already built says it is (its extras)."""
    with open(path, "rb") as f:
        length = struct.unpack("<I", f.read(20)[12:16])[0]
        return np.array(json.loads(f.read(length))["extras"]["size"])


def survey(out_dir, prefixes):
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    names = sorted(n for n in umadb.meta() if any(n.startswith(p) for p in prefixes)
                   and "/pfb_" in n and "/materials/" not in n and "/textures/" not in n and "/motion/" not in n
                   and "/sky/" not in n and "_sky" not in n)
    sizes = {}
    for i, prefab in enumerate(names):
        stem = prefab.rsplit("/", 1)[-1]
        path = out_dir / f"{stem}.glb"
        if path.exists():
            continue
        try:
            sizes[stem] = build(prefab, path).round(3).tolist()
            print(f"[{i + 1}/{len(names)}] {stem} {sizes[stem]}", flush=True)
        except Exception as e:  # many prefabs are effects, empties or skinned oddities; skip them
            print(f"[{i + 1}/{len(names)}] {stem} FAILED {type(e).__name__}: {e}", flush=True)
    (out_dir / "sizes.json").write_text(json.dumps(sizes, indent=0))


def main(only=()):
    """only: prop ids to rebuild (the rest keep their GLBs and index entries)."""
    spec = json.loads(LIST.read_text(encoding="utf-8"))
    OUT.mkdir(parents=True, exist_ok=True)
    old = {e["id"]: e for e in json.loads((OUT / "index.json").read_text(encoding="utf-8"))["props"]} if only else {}
    index = {"categories": spec["categories"], "props": []}
    for p in spec["props"]:
        path = OUT / f"{p['id']}.glb"
        if only and p["id"] not in only and p["id"] in old:
            index["props"].append(old[p["id"]])
            continue
        try:
            size = built_size(path) if p.get("custom") else build(p["prefab"], path, p["name"])
        except Exception:
            traceback.print_exc()
            print("FAILED", p["id"])
            continue
        # Default size on stage: chara props are made for full-size umas, so they start at mini
        # scale (0.6); env/mini pieces are mini-sized already. Tiny things grow until they're
        # visible (0.22 across) and huge ones shrink to 3.2 across; the player resizes freely.
        big = float(max(size))
        scale = p.get("scale") or min(max(1.0 if p.get("kind") == "env" else 0.6, 0.22 / big), 3.2 / big)
        entry = {"id": p["id"], "name": p["name"], "category": p["category"],
                 "size": [round(float(v), 3) for v in size], "scale": round(scale, 3)}
        index["props"].append(entry)
        print(f"{p['id']}: {path.stat().st_size / 1e3:.0f} KB {entry['size']}")
    (OUT / "index.json").write_text(json.dumps(index, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"{len(index['props'])} props -> {OUT / 'index.json'}")


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--survey":
        survey(sys.argv[2], sys.argv[3:] or SURVEY_PREFIXES)
    else:
        main(sys.argv[1:])
