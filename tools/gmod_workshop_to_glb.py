"""Batch-convert extracted Garry's Mod Workshop BSP maps into site/placer-models/*.glb
and register them in site/placer-models/index.json.
"""
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import source_to_glb

GMOD_VPKS = [
    r"F:\SteamLibrary\steamapps\common\GarrysMod\garrysmod\garrysmod_dir.vpk",
    r"F:\SteamLibrary\steamapps\common\GarrysMod\sourceengine\content_cstrike_dir.vpk",
    r"F:\SteamLibrary\steamapps\common\GarrysMod\sourceengine\content_hl2_dir.vpk",
    r"F:\SteamLibrary\steamapps\common\GarrysMod\sourceengine\hl2_misc_dir.vpk",
    r"F:\SteamLibrary\steamapps\common\GarrysMod\sourceengine\hl2_textures_dir.vpk",
    r"F:\SteamLibrary\steamapps\common\GarrysMod\garrysmod\fallbacks_dir.vpk",
]

TF2_VPKS = [
    os.path.join(ROOT, "Maps", "Shaders", "Team Fortress 2", "Shared", "TeamFortress2", "tf", "tf2_misc_dir.vpk"),
    os.path.join(ROOT, "Maps", "Shaders", "Team Fortress 2", "Shared", "TeamFortress2", "tf", "tf2_textures_dir.vpk"),
]

# (workshop_id, bsp_rel, out_file, display_name, use_tf2)
MAPS = [
    ("165805199",  "maps/trade_minecraft_realms.bsp",        "gm-trade-minecraft-realms.glb",        "Minecraft Realms (trade_minecraft_realms)", True),
    ("1915819061", "maps/pd_sunset.bsp",                     "gm-pd-sunset.glb",                     "SunSet (pd_sunset)",                        True),
    ("3094710017", "maps/gm_cyberpunk_apartments.bsp",       "gm-cyberpunk-apartments.glb",          "Cyberpunk Apartments",                      False),
    ("3094710017", "maps/gm_cyberpunk_apartments_remaster.bsp", "gm-cyberpunk-apartments-remaster.glb", "Cyberpunk Apartments (Remaster)",        False),
    ("3126591575", "maps/trade_jsrf_garage_v5.bsp",          "gm-jsrf-garage-v5.glb",                "JSRF Garage v5",                            True),
    ("3126591575", "maps/trade_jsrf_garage_v3b.bsp",         "gm-jsrf-garage-v3b.glb",               "JSRF Garage v3b",                           True),
    ("3126591575", "maps/trade_jsrf_shibuya_v1.bsp",         "gm-jsrf-shibuya-v1.glb",               "JSRF Shibuya",                              True),
    ("3399916214", "maps/gm_p3r_champsdefleurs.bsp",         "gm-p3r-champsdefleurs.glb",            "Champs de Fleurs (P3R Love Hotel)",         False),
    ("3806891688", "maps/gm_7eleven_v1c.bsp",                "gm-7eleven.glb",                       "7-Eleven (gm_7eleven)",                     False),
    ("3838249583", "maps/gm_pentagon.bsp",                   "gm-pentagon.glb",                      "FIVE - Pentagon",                           False),
    ("3838249583", "maps/nz_pentagon.bsp",                   "gm-nz-pentagon.glb",                   "FIVE - Pentagon (Zombies)",                 False),
    ("3839299735", "maps/gm_backrooms_alex.bsp",             "gm-backrooms-alex.glb",                "Backrooms (gm_backrooms_alex)",             False),
    ("3844664744", "maps/gm_wyk_boreas.bsp",                 "gm-wyk-boreas.glb",                    "EFT: Boreas Icebreaker",                    False),
]


def _worker(job):
    wid, bsp_rel, out_file, display_name, use_tf2 = job
    addon_dir = os.path.join(ROOT, "Maps", "GModWorkshop", wid)
    bsp_path = os.path.join(addon_dir, bsp_rel)
    dst_path = os.path.join(ROOT, "site", "placer-models", out_file)
    roots = [addon_dir] + [p for p in GMOD_VPKS if os.path.exists(p)]
    if use_tf2:
        roots += [p for p in TF2_VPKS if os.path.exists(p)]
    t0 = time.time()
    spot = source_to_glb.convert(bsp_path, dst_path, roots)
    dt = time.time() - t0
    sz_mb = os.path.getsize(dst_path) / 1e6
    src = f"Maps/GModWorkshop/{wid}/{bsp_rel}, spot = a player start"
    return {
        "file": out_file,
        "name": display_name,
        "game": "Garry's Mod",
        "scale": 1,
        "source": src,
        "spot": spot,
        "dt": dt,
        "sz_mb": sz_mb,
    }


def main():
    only = set(sys.argv[1:]) if len(sys.argv) > 1 else None
    jobs = []
    for m in MAPS:
        if only and m[2] not in only and m[0] not in only:
            continue
        bsp_path = os.path.join(ROOT, "Maps", "GModWorkshop", m[0], m[1])
        if not os.path.exists(bsp_path):
            print(f"MISSING: {bsp_path}")
            continue
        jobs.append((os.path.getsize(bsp_path), m))

    # Largest first so the 708 MB Boreas map starts immediately
    jobs.sort(key=lambda x: -x[0])
    results = []
    errs = []
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=4) as ex:
        futs = {ex.submit(_worker, m): m for _, m in jobs}
        for fut in as_completed(futs):
            m = futs[fut]
            try:
                res = fut.result()
                results.append(res)
                print(f"OK {res['file']} ({res['sz_mb']:.1f} MB) in {res['dt']:.1f}s spot={res['spot']}", flush=True)
            except Exception as e:
                errs.append((m[2], str(e)))
                print(f"ERR {m[2]}: {e}", flush=True)

    # Update site/placer-models/index.json once in main process
    index_path = os.path.join(ROOT, "site", "placer-models", "index.json")
    index = json.load(open(index_path, encoding="utf-8"))
    by_file = {e["file"]: e for e in index}
    order = [e["file"] for e in index]
    for r in sorted(results, key=lambda x: x["file"]):
        entry = {
            "file": r["file"],
            "name": r["name"],
            "game": r["game"],
            "scale": r["scale"],
            "source": r["source"],
        }
        if r["spot"]:
            entry["spot"] = r["spot"]
        if r["file"] not in by_file:
            order.append(r["file"])
        by_file[r["file"]] = entry

    new_index = [by_file[f] for f in order]
    with open(index_path, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join("  " + json.dumps(e, ensure_ascii=False) for e in new_index) + "\n]\n")

    print(f"\nDONE: {len(results)}/{len(jobs)} converted, {len(errs)} errs in {time.time() - t0:.1f}s", flush=True)
    for e in errs:
        print("  ERR:", e)


if __name__ == "__main__":
    main()
