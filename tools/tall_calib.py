"""Measures tall_anims.py's retarget against the game's own mini/full-size dance pairs.

    tools/.venv/Scripts/python tools/tall_calib.py
        -> how far the retargeted mini dances land from the game's full-size ones, per bone

The game has each mini event dance (3d/motion/mini/event/.../anm_min_eve_type00_danceNN_loop) as
a full-size clip too (3d/motion/event/.../anm_eve_type00_danceNN_loop). Retargeting the mini
clip with tall_anims.py and comparing it with the full-size one, frame by frame, shows what the
animators change between sizes. On 2026-11-28: legs, spine and hips within ~10 degrees (hips
under 1 cm); arms ~14, from per-dance choices (fitting a correction to them didn't carry over
to the dance left out of the fit). The clavicle was ~10 lower in every dance, so tall_anims.CORRECT
turns it up; that brought the shoulders from 10 to under 6 degrees. main() also prints the turn
that fits these dances best, measured without the correction.
"""
import tempfile
from pathlib import Path

import numpy as np

import convert
import tall_anims as ta
from retarget import from_to  # tall_anims puts it on the path

# Paired dances whose full-size choreography matches the mini's (dance15's differs).
DANCES = ["dance01", "dance05", "dance09", "dance11", "dance13", "dance14"]
CHECK = [("Arm", "Elbow"), ("Elbow", "Wrist"), ("Wrist", "Index_01"), ("Shoulder", "Arm"), ("Thigh", "Knee"), ("Knee", "Ankle")]


def full_size_clips(tmp):
    names = convert.bone_hashes("3d/chara/body/bdy1001_00/pfb_bdy1001_00")
    locators = convert.bone_hashes(convert.FACE_LOCATORS)
    out = {}
    for d in DANCES:
        path = tmp / f"{d}.umac"
        convert.convert_anim(f"3d/motion/event/body/type00/anm_eve_type00_{d}_loop", path, names, locators)
        out[d] = ta.read(path)
    return out


def pose(skel, tracks, f, frames):
    t, q = skel.t.copy(), skel.q.copy()
    for tr, v in tracks:
        i = skel.index.get(tr["bone"])
        if i is None:
            continue
        row = v[min(f * len(v) // frames, len(v) - 1)]
        if tr["path"] == "quaternion":
            q[i] = row
        elif tr["path"] == "position" and tr["bone"] == "Hip":
            t[i] = row
    return skel.world(t, q)


def frames_of(dst, real, ours):
    """Per frame of the full-size clip: (real, ours) world positions and rotations."""
    h, tracks = real
    n = round(h["duration"] * h["fps"]) + 1  # the two clips' lengths can differ: same phase
    return [(pose(dst, tracks, f, n), pose(dst, ours, f, n)) for f in range(n)]


def direction(dst, w, bone, child, side):
    wt, wr = w
    d = wr[dst.index["Chest"]].inv().apply(wt[dst.index[f"{child}_{side}"]] - wt[dst.index[f"{bone}_{side}"]])
    return d / np.linalg.norm(d) * (np.array([-1, 1, 1]) if side == "R" else 1)


def errors(dst, pairs):
    out = {}
    for bone, child in CHECK:
        e = [np.degrees(np.arccos(np.clip(direction(dst, a, bone, child, s) @ direction(dst, b, bone, child, s), -1, 1)))
             for a, b in pairs for s in "LR"]
        out[bone] = float(np.mean(e))
    return out


def main():
    src = ta.mini_skeleton()
    dst = ta.glb_skeleton(sorted((ta.ROOT / "site" / "tall").glob("*.glb"))[0])
    with tempfile.TemporaryDirectory() as tmp:
        real = full_size_clips(Path(tmp))
    pairs = [p for d in DANCES
             for p in frames_of(dst, real[d], ta.retarget(src, dst, *ta.read(ta.SRC / f"anm_min_eve_type00_{d}_loop.umac")))]
    print("mean angle from the game's full-size pose (degrees):")
    for bone, e in errors(dst, pairs).items():
        print(f"  {bone:9s} {e:5.1f}")
    raw = [p for d in DANCES for p in frames_of(dst, real[d], ta.retarget(
        src, dst, *ta.read(ta.SRC / f"anm_min_eve_type00_{d}_loop.umac"), correct={}))]
    print("best fixed turns for tall_anims.CORRECT (rotation vectors, left side):")
    for part, child in (("Shoulder", "Arm"), ("Arm", "Elbow")):
        game, ours = ([direction(dst, p[k], part, child, s) for p in raw for s in "LR"] for k in (0, 1))
        print(f"  {part}: {np.round(from_to(np.mean(ours, 0), np.mean(game, 0)).as_rotvec(), 4).tolist()}")


if __name__ == "__main__":
    main()
