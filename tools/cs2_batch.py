"""Batch-convert Counter-Strike 2 (Source 2) maps via tools/s2_to_glb.py into site/placer-models/cs2-*.glb.
Uses %TEMP%/cs2_export/ for intermediate Source2Viewer exports and cleans up each map's temp folder after conversion.
"""
import os, shutil, sys, tempfile
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import s2_to_glb as s2
import source_to_glb as s1

CS2_GAME = r"E:\1. Games\steamapps\common\Counter-Strike Global Offensive\game\csgo"
MAPS = [
    ("de_dust2", "Dust 2"),
    ("de_cbble", "Cobblestone"),
    ("de_overpass", "Overpass"),
    ("de_mirage", "Mirage"),
    ("de_nuke", "Nuke"),
    ("de_inferno", "Inferno"),
]

if __name__ == "__main__":
    targets = sys.argv[1:] or [m[0] for m in MAPS]
    tmp_root = os.path.join(tempfile.gettempdir(), "cs2_export")
    for vpk_name, display in MAPS:
        if vpk_name not in targets:
            continue
        vpk = os.path.join(CS2_GAME, "maps", f"{vpk_name}.vpk")
        if not os.path.exists(vpk):
            print(f"MISSING: {vpk}")
            continue
        fname = f"cs2-{s1.slug(display)}.glb"
        dst = os.path.join(s1.ROOT, "site", "placer-models", fname)
        out_dir = os.path.join(tmp_root, vpk_name, "export")
        print(f"== Counter-Strike 2 / {display} ({vpk_name})")
        o = s2.spawn(vpk, CS2_GAME, os.path.join(out_dir, "entities"))
        spot = [round(c * 0.01905, 2) for c in (o[1], o[2], o[0])] if o else None
        s2.convert(vpk, CS2_GAME, dst, out_dir, np.array(spot) if spot else None)
        s1.index_add(fname, display, "Counter-Strike 2",
                     vpk.replace("\\", "/") + ", spot = a player start", spot)
        print(f"  indexed {fname} spot={spot}")
        # Clean up large temp export for this map
        shutil.rmtree(os.path.join(tmp_root, vpk_name), ignore_errors=True)
