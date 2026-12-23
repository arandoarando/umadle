"""Removes the baked-in clavicle shrug from retargeted non-native .umac clips.

    tools/.venv/Scripts/python -B tools/fix_shoulders.py [--dry-run] [--measure] [pattern ...]

Cause (bug #727):
  1. fortnite/xiv/retarget.py, fortnite/fp/fnport.py, fortnite/xiv/mixamo.py,
     fortnite/xiv/wotagei.py and tall_anims.XIV_MAP rest-aligned Uma's sloped clavicle
     (Mini -29.9 deg, Tall -21.9 deg) to the source rig's clavicle vector (FFXIV +17.8 deg,
     Wotagei 0.0 deg, Mixamo -2.8 deg, Fortnite -3.8 deg, PUBG -17.5 deg), baking a
     permanent shrug into every imported clip.
  2. tools/tall_anims.py applied CORRECT["Shoulder"] (+9.7 deg, calibrated only for native
     Uma mini->tall pairs) on top of already-shrugged Mini clips for Fortnite and PUBG.

For each affected clip, this tool applies the exact inverse of the old clavicle rest
alignment (and undoes tall_anims.CORRECT["Shoulder"] for Mini->Tall clips) to Shoulder_L/R,
and counter-rotates Arm_L/R so the upper arm, forearm, hand and held props keep their exact
world orientation. This matches re-baking from source with the fixed retargeters to <0.0001 deg
while preserving custom loop cuts, face/ear tracks, leg separation, and clips whose source
files are unavailable (e.g. GMod VPK).

Idempotent: marks each modified clip with `"shoulderFixed": 1` in its JSON header and refuses
to modify any clip that already carries the marker. Native Uma clips (anm_*), Unity Humanoid
bakes, VMD clips and hand-made clips are never touched.
"""
import argparse
import ctypes
import fnmatch
import importlib.util
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation as R

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "fortnite" / "xiv"))
sys.path.insert(0, str(ROOT / "fortnite" / "fp"))

import fnport  # noqa: E402
import mixamo  # noqa: E402
import tall_anims as ta  # noqa: E402
import wotagei  # noqa: E402
from retarget import from_to  # noqa: E402
from skel import Skeleton, mini_skeleton, xiv_skeleton  # noqa: E402

_xiv_spec = importlib.util.spec_from_file_location("xiv_convert", ROOT / "fortnite" / "xiv" / "convert.py")
xiv_convert = importlib.util.module_from_spec(_xiv_spec)
_xiv_spec.loader.exec_module(xiv_convert)

_gmod_spec = importlib.util.spec_from_file_location("gmod_dances", ROOT / "gmod" / "gmod_dances.py")
gmod_dances = importlib.util.module_from_spec(_gmod_spec)
_gmod_spec.loader.exec_module(gmod_dances)

MINI_DIR = ROOT / "site" / "anims"
TALL_DIR = MINI_DIR / "tall"
SOURCES_PATH = MINI_DIR / "sources.json"
MARKER = "shoulderFixed"
MIXAMO_TPOSE_LIFT_DEG = 12.5

# Fallback unit clavicle rest directions (world glTF space) if raw source folders are ever pruned.
FALLBACK_CLAVICLE_L = {
    "fnport": np.array([0.9977, -0.0671, 0.0]),
    "pubgport": np.array([0.9538, -0.3005, 0.0]),
    "mixamo": np.array([0.9988, -0.0483, 0.0]),
    "wotagei": np.array([1.0, 0.0, 0.0]),
}


def set_idle_priority():
    if sys.platform == "win32":
        try:
            ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x40)
        except Exception:
            pass


def strip_id(stem):
    s = stem.removeprefix("fn_")
    if s.endswith("_loop"):
        return s[:-5]
    if s.endswith("_start"):
        return s[:-6]
    return s


def clavicle_vec(skel, sh, arm):
    wt, _ = skel.world()
    return wt[skel.index[arm]] - wt[skel.index[sh]]


def mirror_x(v):
    return np.array([-v[0], v[1], v[2]], float)


def load_source_clavicles():
    """World-space rest clavicle vectors (L and R) for every retargeted source rig."""
    vecs = {}
    for race in ("c0101", "c0201", "c0801", "ivcs_c0101"):
        sk = xiv_skeleton(race)
        vecs[f"xiv({race})"] = {
            "L": clavicle_vec(sk, "j_sako_l", "j_ude_a_l"),
            "R": clavicle_vec(sk, "j_sako_r", "j_ude_a_r"),
        }

    mixamo_fbx = sorted((ROOT / "fortnite" / "xiv" / "src" / "mixamo").glob("*.fbx"))
    if mixamo_fbx:
        msk, *_ = mixamo.load(mixamo_fbx[0])
        vecs["mixamo"] = {
            "L": clavicle_vec(msk, "LeftShoulder", "LeftArm"),
            "R": clavicle_vec(msk, "RightShoulder", "RightArm"),
        }
    else:
        vecs["mixamo"] = {"L": FALLBACK_CLAVICLE_L["mixamo"], "R": mirror_x(FALLBACK_CLAVICLE_L["mixamo"])}
    vecs["gmod"] = vecs["mixamo"]

    wotagei_fbx = sorted((ROOT / "fortnite" / "xiv" / "src" / "wotagei").glob("*.fbx"))
    if wotagei_fbx:
        wsk, *_ = wotagei.load(wotagei_fbx[0], sample_fps=30)
        vecs["wotagei"] = {
            "L": clavicle_vec(wsk, "shoulder_L", "Arm_L"),
            "R": clavicle_vec(wsk, "shoulder_R", "Arm_R"),
        }
    else:
        vecs["wotagei"] = {"L": FALLBACK_CLAVICLE_L["wotagei"], "R": mirror_x(FALLBACK_CLAVICLE_L["wotagei"])}

    fn_raw = sorted((ROOT / "fortnite" / "fp" / "raw").glob("*.json"))
    if fn_raw:
        d = json.loads(fn_raw[0].read_text(encoding="utf-8"))
        fsk = fnport.Seq(d["sequences"][0]).skel
        vecs["fnport"] = {
            "L": clavicle_vec(fsk, "clavicle_l", "upperarm_l"),
            "R": clavicle_vec(fsk, "clavicle_r", "upperarm_r"),
        }
    else:
        vecs["fnport"] = {"L": FALLBACK_CLAVICLE_L["fnport"], "R": mirror_x(FALLBACK_CLAVICLE_L["fnport"])}

    pubg_raw = sorted((ROOT / "pubg" / "raw").glob("*.json"))
    if pubg_raw:
        d = json.loads(pubg_raw[0].read_text(encoding="utf-8"))
        bones = d["sequences"][0]["bones"]
        psk = Skeleton([b["name"] for b in bones], [b["parent"] for b in bones],
                       fnport.to_gltf_t([b["t"] for b in bones]), fnport.to_gltf_q([b["r"] for b in bones]))
        vecs["pubgport"] = {
            "L": clavicle_vec(psk, "clavicle_l", "upperarm_l"),
            "R": clavicle_vec(psk, "clavicle_r", "upperarm_r"),
        }
    else:
        vecs["pubgport"] = {"L": FALLBACK_CLAVICLE_L["pubgport"], "R": mirror_x(FALLBACK_CLAVICLE_L["pubgport"])}

    return vecs


def gallery_family(stem, sources):
    if stem.startswith("anm_"):
        return "native"
    if stem in sources:
        return sources[stem]
    if stem.endswith("_start") and (stem[:-6] + "_loop") in sources:
        return sources[stem[:-6] + "_loop"]
    return "fortnite" if stem.startswith("fn_") else "other"


def classify_origin(stem, sources, mini_q_cache):
    if stem.startswith("anm_"):
        return "native"
    if stem in ("fn_whys_this_dealer_loop", "fn_let_the_farts_out_loop"):
        return "handmade"
    id_ = strip_id(stem)
    if id_ in xiv_convert.DANCES:
        return f"xiv({xiv_convert.DANCES[id_][1]})"
    if id_ in xiv_convert.MIXAMO_DANCES:
        return "mixamo"
    if id_ in xiv_convert.VMD_DANCES:
        return "vmd"
    if id_ in xiv_convert.WOTAGEI_DANCES:
        return "wotagei"
    if id_.startswith("gmod_") and id_.removeprefix("gmod_") in gmod_dances.DANCES:
        return "gmod"
    # Distinguish Unity Humanoid bakes (which write Thigh_L before Shoulder_L and already target Uma rest).
    if stem not in mini_q_cache:
        _, mtrs = ta.read(MINI_DIR / f"{stem}.umac")
        mini_q_cache[stem] = [tr["bone"] for tr, _ in mtrs if tr["path"] == "quaternion"]
    mq = mini_q_cache[stem]
    if len(mq) > 5 and mq[5] == "Thigh_L":
        return "unity_bake"
    if gallery_family(stem, sources) == "pubg":
        return "pubgport"
    return "fnport"


def make_K_direct(src_vecs, dst_skel, extra_lift_deg=0.0):
    dt0, dr0 = dst_skel.world()
    K = {}
    for s in "LR":
        sh, arm = dst_skel.index[f"Shoulder_{s}"], dst_skel.index[f"Arm_{s}"]
        v_dst = dt0[arm] - dt0[sh]
        A_old = from_to(src_vecs[s], v_dst).inv()
        if extra_lift_deg != 0.0:
            sign = 1.0 if s == "L" else -1.0
            A_new = R.from_rotvec([0.0, 0.0, sign * np.radians(extra_lift_deg)])
            K[s] = dr0[sh].inv() * A_old.inv() * A_new * dr0[sh]
        else:
            K[s] = dr0[sh].inv() * A_old.inv() * dr0[sh]
    return K


def make_K_via_mini(src_vecs, mini_skel, tall_skel):
    mt0, _ = mini_skel.world()
    tt0, tr0 = tall_skel.world()
    K = {}
    for s in "LR":
        sh_m, arm_m = mini_skel.index[f"Shoulder_{s}"], mini_skel.index[f"Arm_{s}"]
        sh_t, arm_t = tall_skel.index[f"Shoulder_{s}"], tall_skel.index[f"Arm_{s}"]
        v_m = mt0[arm_m] - mt0[sh_m]
        v_t = tt0[arm_t] - tt0[sh_t]
        A_tot = from_to(src_vecs[s], v_m).inv() * from_to(v_m, v_t).inv()
        K[s] = tr0[sh_t].inv() * A_tot.inv() * tr0[sh_t]
    return K


def apply_shoulder_fix(tracks, K_by_side, undo_tall_correct=False):
    tdict = {tr["bone"]: (idx, tr, v) for idx, (tr, v) in enumerate(tracks) if tr["path"] == "quaternion"}
    repl = {}
    for s in "LR":
        sh_name, arm_name = f"Shoulder_{s}", f"Arm_{s}"
        if sh_name not in tdict or arm_name not in tdict:
            continue
        i_sh, tr_sh, v_sh = tdict[sh_name]
        i_arm, tr_arm, v_arm = tdict[arm_name]
        n = max(len(v_sh), len(v_arm))
        qs = v_sh if len(v_sh) == n else np.repeat(v_sh[:1], n, 0)
        qa = v_arm if len(v_arm) == n else np.repeat(v_arm[:1], n, 0)
        r_sh_old = R.from_quat(qs)
        r_arm_old = R.from_quat(qa)
        if undo_tall_correct:
            v_corr = np.asarray(ta.CORRECT["Shoulder"], float) * ([1, 1, 1] if s == "L" else [1, -1, -1])
            turn = R.from_rotvec(v_corr)
            r_sh_new = turn.inv() * r_sh_old * K_by_side[s]
        else:
            r_sh_new = r_sh_old * K_by_side[s]
        # Exact counter-rotation so world[Arm] = world[Shoulder] * local[Arm] is unchanged.
        r_arm_new = (r_sh_new.inv() * r_sh_old) * r_arm_old
        repl[i_sh] = (tr_sh, ta.unflip(r_sh_new.as_quat().copy()))
        repl[i_arm] = (tr_arm, ta.unflip(r_arm_new.as_quat().copy()))
    return [repl.get(idx, item) for idx, item in enumerate(tracks)]


def measure_clip_tracks(skel, header, tracks):
    frames = max(1, round(header["duration"] * header["fps"]) + 1)
    t = np.repeat(skel.t[:, None, :], frames, 1)
    q = np.repeat(skel.q[:, None, :], frames, 1)
    for tr, v in tracks:
        i = skel.index.get(tr["bone"])
        if i is None:
            continue
        if tr["path"] == "quaternion":
            q[i] = v if len(v) == frames else v[0]
        elif tr["path"] == "position" and tr["bone"] == "Hip":
            t[i] = v if len(v) == frames else v[0]
    wt, wr = skel.world(t, q)
    c_inv = wr[skel.index["Chest"]].inv()
    el = [
        np.degrees(np.arctan2(v[:, 1], np.hypot(v[:, 0], v[:, 2])))
        for s in "LR"
        for v in [c_inv.apply(wt[skel.index[f"Arm_{s}"]] - wt[skel.index[f"Shoulder_{s}"]])]
    ]
    both = np.concatenate(el)
    return float(np.mean(both)), float(np.min(both)), float(np.max(both))


def main():
    set_idle_priority()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("patterns", nargs="*", default=["*"], help="Optional stem glob patterns to filter clips.")
    ap.add_argument("--dry-run", action="store_true", help="Report changes without writing any .umac files.")
    ap.add_argument("--measure", action="store_true", help="Only measure current clavicle elevation across all clips.")
    args = ap.parse_args()

    mini = mini_skeleton()
    tall = ta.glb_skeleton(sorted((ROOT / "site" / "tall").glob("*.glb"))[0])
    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    src_vecs = load_source_clavicles()
    mini_q_cache = {}

    if args.measure:
        for label, skel, directory in [("MINI", mini, MINI_DIR), ("TALL", tall, TALL_DIR)]:
            by_fam = defaultdict(list)
            by_orig = defaultdict(list)
            fixed_n = 0
            for p in sorted(directory.glob("*.umac")):
                if not any(fnmatch.fnmatch(p.stem, pat) for pat in args.patterns):
                    continue
                h, trs = ta.read(p)
                if h.get(MARKER):
                    fixed_n += 1
                fam = gallery_family(p.stem, sources)
                orig = classify_origin(p.stem, sources, mini_q_cache)
                m, mn, mx = measure_clip_tracks(skel, h, trs)
                by_fam[fam].append((m, mx))
                by_orig[orig].append((m, mx))
            print(f"\n=== {label} (marked fixed: {fixed_n}) ===")
            for fam in ["native", "fortnite", "pubg", "ffxiv", "mixamo", "misc", "other"]:
                rows = by_fam.get(fam, [])
                if not rows:
                    continue
                ms = [r[0] for r in rows]
                mxs = [r[1] for r in rows]
                print(f"  {fam:10s} n={len(rows):3d}  mean={np.mean(ms):+6.2f}  med={np.median(ms):+6.2f}  p10={np.percentile(ms,10):+6.2f}  p90={np.percentile(ms,90):+6.2f}  max_peak={np.max(mxs):+6.2f}")
            print("  By origin:")
            for orig in sorted(by_orig):
                ms = [r[0] for r in by_orig[orig]]
                print(f"    {orig:16s} n={len(ms):3d}  mean={np.mean(ms):+6.2f}  min={np.min(ms):+6.2f}  max={np.max(ms):+6.2f}")
        return

    # Precompute K matrices per origin
    K_mini = {}
    K_tall = {}
    for orig, vecs in src_vecs.items():
        extra = MIXAMO_TPOSE_LIFT_DEG if orig in ("mixamo", "gmod") else 0.0
        K_mini[orig] = make_K_direct(vecs, mini, extra_lift_deg=extra)
        if orig in ("fnport", "pubgport"):
            K_tall[orig] = make_K_via_mini(vecs, mini, tall)
        else:
            K_tall[orig] = make_K_direct(vecs, tall, extra_lift_deg=extra)

    skip_origins = {"native", "unity_bake", "vmd", "handmade"}

    for label, directory, is_tall in [("MINI", MINI_DIR, False), ("TALL", TALL_DIR, True)]:
        changed_fam = defaultdict(int)
        skipped_already = 0
        skipped_exempt = defaultdict(int)
        for p in sorted(directory.glob("*.umac")):
            if not any(fnmatch.fnmatch(p.stem, pat) for pat in args.patterns):
                continue
            header, tracks = ta.read(p)
            fam = gallery_family(p.stem, sources)
            orig = classify_origin(p.stem, sources, mini_q_cache)
            if orig in skip_origins:
                skipped_exempt[orig] += 1
                continue
            if header.get(MARKER):
                skipped_already += 1
                continue
            K = K_tall[orig] if is_tall else K_mini[orig]
            undo_correct = is_tall and orig in ("fnport", "pubgport")
            new_tracks = apply_shoulder_fix(tracks, K, undo_tall_correct=undo_correct)
            new_header = {k: v for k, v in header.items() if k != "tracks"} | {MARKER: 1}
            if not args.dry_run:
                ta.write(p, new_header, new_tracks)
            changed_fam[fam] += 1

        total = sum(changed_fam.values())
        tag = "[DRY RUN] " if args.dry_run else ""
        print(f"{tag}{label}: updated {total} files (already_fixed={skipped_already}, exempt={dict(skipped_exempt)})")
        for fam in ["fortnite", "pubg", "ffxiv", "mixamo", "misc", "other"]:
            if changed_fam[fam]:
                print(f"  {fam:10s}: {changed_fam[fam]}")


if __name__ == "__main__":
    main()
