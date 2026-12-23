"""Fixes twisted, backward-bent and kinked fingers on the site's .umac clips (bug #737).

    tools/.venv/Scripts/python -B tools/fix_hands.py [--dry-run] [pattern ...]

Causes:
  1. fortnite/fp/fnport.py (and pubg/pubgport.py through it) lined the mini's wrist up with the
     Fortnite hand by one direction only, leaving the palm rolled 41 deg off the emote's, and lined
     each finger joint up on its own, which twisted the knuckles 27-35 deg. The last finger joint
     reused its parent's alignment, so Fortnite's relaxed rest curl (~35 deg) was lost and every open
     hand bent backwards by that much. fnport now aligns the hand as a whole frame and chains the
     fingers off it (fortnite/xiv/retarget.py rest_align).
  2. tools/tall_anims.py gave the mini's second finger joint to the full size's tip and left the
     middle joint straight. It now copies the mini's turns onto the first two joints and bends the
     tip with the middle one (tall_anims.tall_fingers).

Mini clips from fnport/pubgport: retarget sets each bone's world to F(t) F0^-1 A M0, so changing
only the rest alignment A turns each world by a constant on the right; the new local tracks are
C_parent^-1 q C, exactly what a re-bake from source gives, but keeping loop cuts, splices and
retimes. Full-size clips made from mini clips (Fortnite, PUBG, native, Unity bakes, VMD) get their
fingers rebuilt from the patched mini clip, and Fortnite/PUBG ones their wrists and forearm twist
turned by the matching constant. Clips retargeted straight from their source rigs (FFXIV, Mixamo,
Wotagei, GMod, hand-made) are left alone.

Idempotent: marks each changed clip with "handsFixed": 1 and skips clips that carry it (new
fnport/pubgport pulls are written with it). Run it after copying clips in from fortnite/umac or
pubg/umac, after tools/fix_shoulders.py.
"""
import argparse
import ctypes
import fnmatch
import json
import sys
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation as R

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "fortnite" / "xiv"))
sys.path.insert(0, str(ROOT / "fortnite" / "fp"))

import fix_shoulders as fs  # noqa: E402
import fnport  # noqa: E402
import tall_anims as ta  # noqa: E402
from retarget import from_to, rest_align  # noqa: E402
from skel import Skeleton, mini_skeleton  # noqa: E402

MINI_DIR = ROOT / "site" / "anims"
TALL_DIR = MINI_DIR / "tall"
MARKER = "handsFixed"
HAND = [f"{b}_{S}" for S in "LR" for b in ("Wrist", "Thumb_01", "Thumb_03", "Index_01", "Index_03", "Ring_01", "Ring_03")]
FROM_MINI = {"fnport", "pubgport", "native", "unity_bake", "vmd"}  # tall_anims.retarget's mini-clip path
RAW = {"fnport": ROOT / "fortnite" / "fp" / "raw", "pubgport": ROOT / "pubg" / "raw"}


def set_idle_priority():
    if sys.platform == "win32":
        try:
            ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x40)
        except Exception:
            pass


def old_mapping(dst):
    """fnport's hand mapping before the fix (mini skeleton: two finger joints)."""
    m = fnport.mapping(dst)
    for s, S in (("l", "L"), ("r", "R")):
        m[f"Wrist_{S}"] = (f"hand_{s}", (f"index_01_{s}", f"Index_01_{S}"))
        for f in ("thumb", "index", "ring"):
            F = f.capitalize()
            m[f"{F}_01_{S}"] = (f"{f}_01_{s}", (f"{f}_02_{s}", f"{F}_03_{S}"))
            m[f"{F}_03_{S}"] = (f"{f}_02_{s}", "same", f"{F}_01_{S}")
    return m


def source_skeleton(origin):
    raw = sorted(RAW[origin].glob("*.json"))
    if not raw:
        sys.exit(f"no raw {origin} emotes in {RAW[origin]} to read the rest skeleton from")
    seq = json.loads(raw[0].read_text(encoding="utf-8"))["sequences"][0]
    bones = seq["bones"]
    return Skeleton([b["name"] for b in bones], [b["parent"] for b in bones],
                    fnport.to_gltf_t([b["t"] for b in bones]), fnport.to_gltf_q([b["r"] for b in bones]))


def constants(src, mini):
    """mini hand bone -> C with new world = old world * C."""
    a_old, a_new = rest_align(src, mini, old_mapping(mini)), rest_align(src, mini, fnport.mapping(mini))
    _, dr0 = mini.world()
    return {b: dr0[mini.index[b]].inv() * a_old[b].inv() * a_new[b] * dr0[mini.index[b]] for b in HAND}


def tall_wrist_constants(mini, tall, C):
    """Full-size Wrist_L/R -> D with new world = old world * D (tall_anims.retarget's wrist alignment)."""
    st0, sr0 = mini.world()
    dt0, dr0 = tall.world()
    out = {}
    for s in "LR":
        w, c = f"Wrist_{s}", f"Index_01_{s}"
        a = from_to(st0[mini.index[c]] - st0[mini.index[w]], dt0[tall.index[c]] - dt0[tall.index[w]]).inv()
        m0, t0 = sr0[mini.index[w]], dr0[tall.index[w]]
        out[w] = t0.inv() * a.inv() * m0 * C[w] * m0.inv() * a * t0
    return out


def patch_mini(mini, C, tracks):
    out = []
    for tr, v in tracks:
        b = tr["bone"]
        if tr["path"] == "quaternion" and b in C:
            parent = mini.names[mini.parents[mini.index[b]]]
            v = (C.get(parent, R.identity()).inv() * R.from_quat(v) * C[b]).as_quat()
            v = ta.unflip(v)
        out.append((tr, v))
    return out


def full(v, frames):
    return v if len(v) == frames else np.repeat(v[:1], frames, 0)


def main():
    set_idle_priority()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("patterns", nargs="*", default=["*"], help="Optional stem glob patterns.")
    ap.add_argument("--dry-run", action="store_true", help="Report changes without writing.")
    args = ap.parse_args()

    mini = mini_skeleton()
    tall = ta.glb_skeleton(sorted((ROOT / "site" / "tall").glob("*.glb"))[0])
    sources = json.loads((MINI_DIR / "sources.json").read_text(encoding="utf-8"))
    cache = {}
    C = {o: constants(source_skeleton(o), mini) for o in RAW}
    D = {o: tall_wrist_constants(mini, tall, C[o]) for o in RAW}
    picked = lambda p: any(fnmatch.fnmatch(p.stem, pat) for pat in args.patterns)  # noqa: E731

    # 1. Mini clips from fnport / pubgport.
    patched_mini = {}
    counts = {"mini": 0, "mini_marked": 0, "tall": 0, "tall_wrist": 0, "tall_marked": 0, "tall_direct": 0,
              "tall_no_mini": 0, "tall_frames": 0}
    for p in sorted(MINI_DIR.glob("*.umac")):
        if not picked(p):
            continue
        origin = fs.classify_origin(p.stem, sources, cache)
        if origin not in RAW:
            continue
        h, tracks = ta.read(p)
        if h.get(MARKER):
            counts["mini_marked"] += 1
            continue
        new = patch_mini(mini, C[origin], tracks)
        patched_mini[p.stem] = ({k: v for k, v in h.items() if k != "tracks"} | {MARKER: 1}, new)
        if not args.dry_run:
            ta.write(p, *patched_mini[p.stem])
        counts["mini"] += 1

    # 2. Full-size clips made from mini clips.
    for p in sorted(TALL_DIR.glob("*.umac")):
        if not picked(p):
            continue
        h, tracks = ta.read(p)
        if h.get(MARKER):
            counts["tall_marked"] += 1
            continue
        mp = MINI_DIR / p.name
        if not mp.exists():
            counts["tall_no_mini"] += 1
            continue
        origin = fs.classify_origin(p.stem, sources, cache)
        if origin not in FROM_MINI or any(tr["bone"] == "Index_02_L" for tr, _ in tracks):
            counts["tall_direct"] += 1  # straight from a three-joint source rig
            continue
        mh, mtracks = patched_mini.get(p.stem) or ta.read(mp)
        frames = round(h["duration"] * h["fps"]) + 1
        if round(mh["duration"] * mh["fps"]) + 1 != frames or mh["fps"] != h["fps"]:
            counts["tall_frames"] += 1
            print(f"  frame count differs from the mini clip, skipped: {p.name}")
            continue
        fingers = ta.tall_fingers(mini, tall, mh, mtracks)
        new = []
        wrists = {}
        for tr, v in tracks:
            b = tr["bone"]
            if tr["path"] == "quaternion" and b in ta.FINGER_BONES:
                continue
            if tr["path"] == "quaternion" and origin in RAW and b in D[origin]:
                v = ta.unflip((R.from_quat(full(v, frames)) * D[origin][b]).as_quat())
                wrists[b[-1]] = R.from_quat(v)
            new.append((tr, v))
        if wrists:
            counts["tall_wrist"] += 1
            for k, (tr, v) in enumerate(new):
                s = tr["bone"][-1]
                if tr["path"] == "quaternion" and tr["bone"].startswith("ArmRoll_") and s in wrists:
                    new[k] = (tr, ta.unflip(np.array([ta.arm_roll(tall, w, s).as_quat() for w in wrists[s]])))
        new += [({"bone": b, "path": "quaternion", "size": 4}, v) for b, v in fingers.items()]
        if not args.dry_run:
            ta.write(p, {k: v for k, v in h.items() if k != "tracks"} | {MARKER: 1}, new)
        counts["tall"] += 1

    tag = "[DRY RUN] " if args.dry_run else ""
    print(f"{tag}HANDS: " + " ".join(f"{k}={v}" for k, v in counts.items()))


if __name__ == "__main__":
    main()
