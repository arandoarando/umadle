"""Hand-made "Let the Farts Out" dance (fn_let_the_farts_out_loop, Misc): Homer's wide sumo squat bounce
from the "Homer let the farts out" meme video. Feet planted wide with the toes and knees turned out,
arms bent with the fists by the belt, one bounce a beat: a slow rise to the top, then a quick drop
back into the squat on the beat, the hips swinging to her right as she drops while the chest and head
tip the other way.

The shape follows the video (the shirt's top edge and centre, tracked at 60 fps over 12 s): one bounce
every 0.667 s (90 a minute); low on the beat, ~40% of the way up a third of the way through, the top at
~62%, then a fast fall in the last eighth. The side swing peaks just before the landing.

Built straight on the mini skeleton (fortnite/xiv/skel.py, glTF space: +Y up, +Z her front, +X her
left): each bone gets a world-space turn from its rest pose, the legs solved by two-bone IK so the
feet stay put, then turned into local rotations. tall_anims.py makes the full-size copy.

    tools/.venv/Scripts/python.exe -B tools/homer_dance.py
Then the usual new-dance steps (score_data.py dances, score.py, dance_sync.mjs, thumbnails).
"""
import json
import sys
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation as R

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
sys.path.insert(0, str(ROOT / "fortnite" / "xiv"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import convert  # noqa: E402
import tall_anims  # noqa: E402
from skel import mini_skeleton  # noqa: E402

NAME = "fn_let_the_farts_out_loop"
BPM = 90            # the video's bounce
BEATS = 4
FPS = 60            # 4 beats at 90 BPM = 160 frames
SHOCKED = [1, 1, 7, 5]  # umac.js EXPRESSIONS["Shocked"]: Homer's blank stare

# Height through a beat (0 = bottom of the squat, 1 = top), from the video, low on the beat.
RISE_U = [0, .125, .25, .375, .5, .625, .75, .875, .93, 1]
RISE_H = [0, .12, .26, .42, .82, 1, .9, .72, .3, 0]
# Side swing (+ = her left), from the shirt's centre: drifts left on the way up, swings right as she drops.
SWAY_U = [0, .125, .25, .375, .5, .625, .75, .875, 1]
SWAY_X = [-.35, .1, .35, .55, .4, .3, -.45, -1, -.35]

HIP_LOW, HIP_HIGH = 0.168, 0.226   # the Hip bone's height (rest 0.261)
STANCE = 0.142                     # ankle x (rest 0.058): a wide sumo stance
TOE_OUT = np.radians(34)
KNEE_OUT = np.radians(62)          # knees over the toes, a bit further out
SWAY = 0.016                       # hip swing, metres
LEAN = np.radians(9)               # chest tips away from the hips' swing
HEAD_TILT = np.radians(11)
SIT_BACK = np.radians(10)          # pelvis tips forward a little in the squat, chest back up


def periodic(us, vs, u):
    """Smooth periodic interpolation (Catmull-Rom) of samples over [0, 1)."""
    us, vs = np.asarray(us[:-1]), np.asarray(vs[:-1])
    n = len(us)
    out = np.empty_like(u)
    for k, x in enumerate(u % 1):
        i = np.searchsorted(us, x, side="right") - 1
        u0, u1 = us[i], (us[(i + 1) % n] if i + 1 < n else 1.0)
        t = (x - u0) / (u1 - u0)
        p0, p1, p2, p3 = (vs[(i + j) % n] for j in (-1, 0, 1, 2))
        out[k] = 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3)
    return out


def frame_to(a0, b0, a1, b1):
    """The rotation taking direction a0 to a1 with b0 (any vector not along a0) turned toward b1."""
    def basis(a, b):
        a = a / np.linalg.norm(a)
        b = b - a * (a @ b)
        b /= np.linalg.norm(b)
        return np.stack([a, b, np.cross(a, b)], axis=1)
    return R.from_matrix(basis(a1, b1) @ basis(a0, b0).T)


def build():
    sk = mini_skeleton()
    I = sk.index
    rest_t, rest_r = sk.world()
    duration = BEATS * 60 / BPM
    n = round(duration * FPS) + 1
    u = (np.arange(n) / FPS * BPM / 60) % 1
    height = np.clip(periodic(RISE_U, RISE_H, u), -0.05, 1.05)
    sway = periodic(SWAY_U, SWAY_X, u)
    thigh_len = np.linalg.norm(rest_t[I["Knee_L"]] - rest_t[I["Thigh_L"]])
    shin_len = np.linalg.norm(rest_t[I["Ankle_L"]] - rest_t[I["Knee_L"]])

    q = np.repeat(sk.q[None], n, 0)
    hip_pos = np.zeros((n, 3))
    for f in range(n):
        h, s = height[f], sway[f]
        world = {}  # bone -> world rotation (scipy)

        def put(bone, turn, parent):
            world[bone] = turn * rest_r[I[bone]]
            q[f, I[bone]] = (world[parent].inv() * world[bone]).as_quat()

        # Pelvis: down and up, swinging side to side, tipped forward at the bottom.
        hip_pos[f] = [SWAY * s, HIP_LOW + (HIP_HIGH - HIP_LOW) * h, sk.t[I["Hip"]][2] - 0.012 * (1 - h)]
        pelvis = R.from_rotvec([SIT_BACK * (1 - h), 0, 0]) * R.from_rotvec([0, 0, np.radians(4) * s])
        world["Position"] = R.identity()
        world["Hip"] = pelvis * rest_r[I["Hip"]]
        q[f, I["Hip"]] = world["Hip"].as_quat()

        # Spine: straighten back up, lean away from the swing (top toward her left as the hips go right).
        lean = -LEAN * (-s)  # s < 0 (hips right) -> lean the top to her left (+X): a turn of -angle about +Z
        waist = pelvis * R.from_rotvec([-SIT_BACK * (1 - h) * 0.6, 0, lean * 0.4])
        put("Waist", waist, "Hip")
        chest = waist * R.from_rotvec([-SIT_BACK * (1 - h) * 0.5 + np.radians(3), 0, lean * 0.6])
        put("Chest", chest, "Waist")
        neck = chest * R.from_rotvec([0, 0, -HEAD_TILT * (-s) * 0.4])
        put("Neck", neck, "Chest")
        # The head bobs down a touch on the landing and tilts with the lean.
        head = neck * R.from_rotvec([np.radians(6) * (1 - h) - np.radians(4), 0, -HEAD_TILT * (-s) * 0.6])
        put("Head", head, "Neck")

        # Legs: two-bone IK from the hip joints to planted ankles, knees out over the toes.
        hip_world_t = hip_pos[f]
        for side, sign in (("L", 1), ("R", -1)):
            H = hip_world_t + world["Hip"].apply(sk.t[I[f"Thigh_{side}"]])
            A = np.array([sign * STANCE, rest_t[I[f"Ankle_{side}"]][1], rest_t[I[f"Ankle_{side}"]][2] + 0.01])
            d_vec = A - H
            d = min(np.linalg.norm(d_vec), thigh_len + shin_len - 1e-4)
            axis = d_vec / np.linalg.norm(d_vec)
            pole = np.array([sign * np.sin(KNEE_OUT), 0, np.cos(KNEE_OUT)])
            pole = pole - axis * (axis @ pole)
            pole /= np.linalg.norm(pole)
            cos_a = (thigh_len ** 2 + d ** 2 - shin_len ** 2) / (2 * thigh_len * d)
            a = np.arccos(np.clip(cos_a, -1, 1))
            K = H + thigh_len * (np.cos(a) * axis + np.sin(a) * pole)
            rest_thigh = rest_t[I[f"Knee_{side}"]] - rest_t[I[f"Thigh_{side}"]]
            rest_shin = rest_t[I[f"Ankle_{side}"]] - rest_t[I[f"Knee_{side}"]]
            fwd = np.array([0, 0, 1.0])
            put(f"Thigh_{side}", frame_to(rest_thigh, fwd, K - H, pole), "Hip")
            put(f"Knee_{side}", frame_to(rest_shin, fwd, A - K, pole), f"Thigh_{side}")
            # Feet flat on the floor, turned out.
            put(f"Ankle_{side}", R.from_rotvec([0, sign * TOE_OUT, 0]), f"Knee_{side}")

        # Arms: upper arms out and down, elbows bent, fists in by the belt; they flare out on the landing.
        for side, sign in (("L", 1), ("R", -1)):
            put(f"Shoulder_{side}", chest, "Chest")
            flare = np.radians(52 + 10 * (1 - h))
            d1 = np.array([sign * np.sin(flare), -np.cos(flare), -0.04])
            d1 /= np.linalg.norm(d1)
            d2 = np.array([-sign * 0.42, -0.75, 0.5 + 0.1 * (1 - h)])
            d2 /= np.linalg.norm(d2)
            a0 = rest_t[I[f"Elbow_{side}"]] - rest_t[I[f"Arm_{side}"]]
            a0 /= np.linalg.norm(a0)
            hinge0 = np.cross(a0, [0, 0, 1.0])
            hinge = np.cross(d1, d2)
            hinge /= np.linalg.norm(hinge)
            arm = frame_to(a0, hinge0, d1, hinge)
            world[f"Arm_{side}"] = arm * rest_r[I[f"Arm_{side}"]]
            q[f, I[f"Arm_{side}"]] = (world[f"Shoulder_{side}"].inv() * world[f"Arm_{side}"]).as_quat()
            bend = np.arccos(np.clip(d1 @ d2, -1, 1))
            put(f"Elbow_{side}", R.from_rotvec(hinge * bend) * arm, f"Arm_{side}")
            put(f"Wrist_{side}", R.from_rotvec(hinge * bend) * arm, f"Elbow_{side}")

    q = np.stack([tall_anims.unflip(q[:, i].copy()) for i in range(q.shape[1])], 1)
    # Fingers curled as the standing idle holds them (relaxed fists).
    catalog = json.loads((SITE / "emotes.json").read_text(encoding="utf-8"))
    idle = next(e for e in catalog if e["id"] == "standing-idle")
    _, idle_tracks = tall_anims.read(SITE / idle["file"])
    fingers = {t["bone"]: v[0] for t, v in idle_tracks if t["path"] == "quaternion" and any(k in t["bone"] for k in ("Thumb", "Index", "Ring"))}
    rows = [({"bone": "Hip", "path": "position", "size": 3}, hip_pos.astype(np.float32))]
    animated = ["Hip", "Waist", "Chest", "Neck", "Head"] + [f"{b}_{s}" for s in "LR" for b in ("Thigh", "Knee", "Ankle", "Shoulder", "Arm", "Elbow", "Wrist")]
    for b in animated:
        rows.append(({"bone": b, "path": "quaternion", "size": 4}, q[:, I[b]].astype(np.float32)))
    for b, v in fingers.items():
        rows.append(({"bone": b, "path": "quaternion", "size": 4}, v[None].astype(np.float32)))
    for part, cell in zip(("eye_l", "eye_r", "brows", "mouth"), SHOCKED, strict=True):
        for locator in convert.EXPRESSION_LOCATORS[part]:
            rows.append(({"bone": locator, "path": "weight", "size": 1, "step": True}, np.array([[cell]], np.float32)))
    dst = SITE / "anims" / f"{NAME}.umac"
    tall_anims.write(dst, {"name": NAME, "duration": duration, "fps": FPS}, rows)
    return duration


if __name__ == "__main__":
    d = build()
    print(f"{NAME}: {d:.3f}s, {BEATS} beats at {BPM} BPM")
