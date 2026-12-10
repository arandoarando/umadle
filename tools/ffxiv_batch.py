"""Batch-export 8 iconic Final Fantasy XIV Online locations via ZoneFbx CLI + headless Blender 5.2 -> GLB."""
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import qa_glb
import source_to_glb as s1

SQPACK = r"C:\Program Files (x86)\Steam\steamapps\common\FINAL FANTASY XIV Online\game\sqpack"
ZONEFBX = os.path.join(ROOT, "tools", "zonefbx", "ZoneFbxCLI", "ZoneFbx.exe")
BLENDER = r"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe"
FBX_TO_GLB = os.path.join(ROOT, "tools", "ffxiv_fbx_to_glb.py")
TMP_ROOT = os.path.join(os.environ["TEMP"], "ffxiv_out")
OUT_DIR = os.path.join(ROOT, "site", "placer-models")

ZONES = [
    ("ffxiv/sea_s1/twn/s1t2/level/s1t2", "Limsa Lominsa Lower Decks", [-84.0, 18.0, 0.0]),
    ("ffxiv/wil_w1/twn/w1t1/level/w1t1", "Ul'dah - Steps of Nald", [0.0, 4.0, 0.0]),
    ("ffxiv/fst_f1/twn/f1t1/level/f1t1", "New Gridania", [0.0, 4.0, 0.0]),
    ("ffxiv/sea_s1/hou/s1h1/level/s1h1", "Mist", [0.0, 4.0, 0.0]),
    ("ex1/01_roc_r2/twn/r2t1/level/r2t1", "Foundation (Ishgard)", [0.0, 10.0, 0.0]),
    ("ex2/02_est_e3/twn/e3t1/level/e3t1", "Kugane", [0.0, 5.0, 0.0]),
    ("ex3/01_nvt_n4/twn/n4t1/level/n4t1", "The Crystarium", [0.0, 10.0, 0.0]),
    ("ex1/02_dra_d2/twn/d2t1/level/d2t1", "Idyllshire", [0.0, 10.0, 0.0]),
]

if __name__ == "__main__":
    skip_existing = "--skip-existing" in sys.argv
    all_ok = True
    for zpath, display, spot in ZONES:
        slug = s1.slug(display)
        fname = f"ffxiv-{slug}.glb"
        dst = os.path.join(OUT_DIR, fname)
        if skip_existing and os.path.exists(dst) and os.path.getsize(dst) > 100_000:
            print(f"SKIP existing {fname}")
            continue
        code = zpath.rsplit("/", 1)[-1]
        zdir = os.path.join(TMP_ROOT, code)
        os.makedirs(zdir, exist_ok=True)
        fbx = os.path.join(zdir, code, f"{code}.fbx")
        if not os.path.exists(fbx):
            print(f"== ZoneFbx: {display} ({zpath})")
            r = subprocess.run([ZONEFBX, SQPACK, zpath, zdir + os.sep], capture_output=True, text=True)
            if r.returncode != 0 or not os.path.exists(fbx):
                print(f"  ERROR ZoneFbx failed for {zpath}: {r.stderr[-300:] or r.stdout[-300:]}")
                all_ok = False
                continue
        print(f"== Blender FBX->GLB: {display}")
        r2 = subprocess.run([BLENDER, "--background", "--python", FBX_TO_GLB, "--", fbx, dst], capture_output=True, text=True)
        if r2.returncode != 0 or not os.path.exists(dst):
            print(f"  ERROR Blender failed for {display}: {r2.stderr[-300:]}")
            all_ok = False
            continue
        ok = qa_glb.check_glb(dst)
        all_ok = all_ok and ok
        s1.index_add(fname, display, "Final Fantasy XIV Online", f"FFXIV sqpack {zpath}", spot)
        print(f"  indexed {fname} ok={ok}")
        shutil.rmtree(zdir, ignore_errors=True)
    sys.exit(0 if all_ok else 1)
