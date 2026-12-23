"""Retargets the site's Fortnite dances (baked onto the mini skeleton) to the full-size skeleton.

    tools/.venv/Scripts/python tools/tall_anims.py [name pattern ...]
        site/anims/fn_*.umac -> site/anims/tall/fn_*.umac
        site/anims/anm_min_stage_*_loop.umac -> site/anims/tall/ (the long game stage dance)

World-space rotation retargeting, as fortnite/xiv/retarget.py does: each driven bone turns the way
its mini counterpart turns away from the mini rest pose, after a fixed rotation that lines the two
rests' bones up. Bones the mini lacks keep their rest pose, except the middle and little fingers
(they follow the ring finger) and the forearm twist bone (half the wrist's twist). The hips move
as the mini's do, scaled by leg length. Face and ear weight tracks pass through unchanged, since
tall models map the same atlas cells to facial bone poses (tools/tall.py).

Dances with FFXIV or Mixamo sources (fortnite/xiv/convert.py) use those rigs directly for
every finger, the toes and the whole spine. Their face and ear tracks come from the mini clip.
The other dances use the Unity-baked mini clips.

Every tall model shares one skeleton layout; the rest pose comes from site/tall/'s first model.

The game has some mini dances in full size too; tools/tall_calib.py measures this retarget
against them (within a few degrees for legs and spine; the arms differ by the animators' choices
per dance, not by any rule a fixed correction could follow).
"""
import fnmatch
import json
import struct
import sys
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation as R

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "fortnite" / "xiv"))
import importlib.util  # noqa: E402
import mixamo  # noqa: E402
import retarget as xiv_retarget  # noqa: E402
from retarget import from_to  # noqa: E402
from skel import Skeleton, mini_skeleton  # noqa: E402

SRC, DST = ROOT / "site" / "anims", ROOT / "site" / "anims" / "tall"


# Driven bone -> (child bone used to line the rests up, or None to keep the rests as they are).
MAP = {"Hip": None, "Waist": None, "Chest": None, "Neck": None, "Head": None}
for s in "LR":
    MAP |= {f"Shoulder_{s}": f"Arm_{s}", f"Arm_{s}": f"Elbow_{s}", f"Elbow_{s}": f"Wrist_{s}",
            f"Wrist_{s}": f"Index_01_{s}", f"Thigh_{s}": f"Knee_{s}", f"Knee_{s}": f"Ankle_{s}", f"Ankle_{s}": None}
# Fixed turns (rotation vectors), in the chest's frame for the left side and mirrored for the right,
# toward the game's own full-size versions of the paired dances; tools/tall_calib.py fits them.
# Minis carry the clavicle ~10 degrees lower than full-size umas do, which squares the shoulders
# off; that holds for every dance left out of the fit. "Arm" (turning the whole arm) is supported
# but unused: the arms' differences change from dance to dance.
CORRECT = {"Shoulder": [0.008, 0.0077, 0.1695]}
ARM_CHAIN = ("Arm", "Elbow", "Wrist")
FOLLOW = {f"{f}_{j}_{s}": f"Ring_{j}_{s}" for s in "LR" for f in ("Middle", "Pinky") for j in ("01", "02", "03")}
# Fingers (tall_fingers): the mini's two joints rest exactly as the full size's first two do, and
# the full size's third (tip) joint rests straight. So each finger copies the mini's turns from rest
# onto its first two joints, and the tip bends this share of the middle joint's turn (Fortnite's
# three-joint fingers: 0.81 median, 0.90 least squares; its thumb 0.66, loosely).
TIP_SHARE, THUMB_TIP_SHARE = 0.8, 0.5
FINGER_BONES = {f"{f}_{j}_{s}" for s in "LR" for f in ("Thumb", "Index", "Middle", "Ring", "Pinky") for j in ("01", "02", "03")}


# The FFXIV-sourced dances (fortnite/xiv/convert.py) go straight from FFXIV to full size instead,
# so they keep what the mini lacks: middle and little fingers, all three finger joints (the third
# curls like the second; FFXIV has two), three spine bones and the toes.
# full-size bone: (FFXIV bone, (FFXIV child, full-size child) to line the rests up, or None)
XIV_MAP = {"Hip": ("j_kosi", None), "Waist": ("j_sebo_a", None), "Spine": ("j_sebo_b", None),
           "Chest": ("j_sebo_c", None), "Neck": ("j_kubi", None), "Head": ("j_kao", None)}
for xs, ms in (("l", "L"), ("r", "R")):
    XIV_MAP |= {f"Shoulder_{ms}": (f"j_sako_{xs}", None),
                f"Arm_{ms}": (f"j_ude_a_{xs}", (f"j_ude_b_{xs}", f"Elbow_{ms}")),
                f"Elbow_{ms}": (f"j_ude_b_{xs}", (f"j_te_{xs}", f"Wrist_{ms}")),
                f"Wrist_{ms}": (f"j_te_{xs}", (f"j_hito_a_{xs}", f"Index_01_{ms}")),
                f"Thigh_{ms}": (f"j_asi_a_{xs}", (f"j_asi_b_{xs}", f"Knee_{ms}")),
                f"Knee_{ms}": (f"j_asi_c_{xs}", (f"j_asi_d_{xs}", f"Ankle_{ms}")),
                f"Ankle_{ms}": (f"j_asi_d_{xs}", (f"j_asi_e_{xs}", f"Toe_{ms}")),
                f"Toe_{ms}": (f"j_asi_e_{xs}", None)}
    for xf, mf in (("oya", "Thumb"), ("hito", "Index"), ("naka", "Middle"), ("kusu", "Ring"), ("ko", "Pinky")):
        XIV_MAP[f"{mf}_01_{ms}"] = (f"j_{xf}_a_{xs}", (f"j_{xf}_b_{xs}", f"{mf}_02_{ms}"))
        XIV_MAP[f"{mf}_02_{ms}"] = (f"j_{xf}_b_{xs}", "same", f"{mf}_01_{ms}")
_spec = importlib.util.spec_from_file_location("xiv_convert", ROOT / "fortnite" / "xiv" / "convert.py")
xiv_convert = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(xiv_convert)


def glb_skeleton(path):
    b = path.read_bytes()
    n = struct.unpack_from("<I", b, 12)[0]
    nodes = json.loads(b[20:20 + n])["nodes"]
    parent = {c: i for i, nd in enumerate(nodes) for c in nd.get("children", [])}
    joints = [i for i, nd in enumerate(nodes) if "mesh" not in nd]

    def depth(i):
        d = 0
        while i in parent:
            i, d = parent[i], d + 1
        return d

    order = sorted(joints, key=depth)
    pos = {j: k for k, j in enumerate(order)}
    return Skeleton([nodes[i]["name"] for i in order], [pos[parent[i]] if i in parent else -1 for i in order],
                    [nodes[i].get("translation", [0, 0, 0]) for i in order],
                    [nodes[i].get("rotation", [0, 0, 0, 1]) for i in order])


def read(path):
    b = path.read_bytes()
    n = struct.unpack_from("<I", b, 4)[0]
    header = json.loads(b[8:8 + n])
    data = np.frombuffer(b[8 + n:], "<f4")
    return header, [(t, data[t["offset"]:t["offset"] + t["count"] * t["size"]].reshape(t["count"], t["size"]))
                    for t in header["tracks"]]


def write(path, header, tracks):
    out, data = [], []
    for t, v in tracks:
        if np.abs(v - v[0]).max() < 1e-5:
            v = v[:1]
        out.append({k: t[k] for k in t if k not in ("offset", "count")} | {"offset": sum(len(d) for d in data), "count": len(v)})
        data.append(v.astype(np.float32).ravel())
    head = json.dumps(header | {"tracks": out}, separators=(",", ":")).encode()
    head += b" " * (-(8 + len(head)) % 4)
    path.write_bytes(b"UMAC" + struct.pack("<I", len(head)) + head + np.concatenate(data).astype("<f4").tobytes())


def unflip(q):
    flip = np.cumsum(np.r_[0, (np.sum(q[1:] * q[:-1], axis=1) < 0)]) % 2 == 1
    q[flip] *= -1
    return q


def tall_fingers(src, dst, header, tracks):
    """Full-size finger tracks (all five fingers, three joints) from a mini clip's two-joint ones.

    Mapping a mini joint to the full size's matching one by world turns (as the body is) gave the
    mini's second joint to the full size's tip and left the middle joint straight: kinked fingertips
    (bug #737). The rests match, so turns from rest carry over as they are."""
    frames = round(header["duration"] * header["fps"]) + 1
    q = {tr["bone"]: R.from_quat(v if len(v) == frames else np.repeat(v[:1], frames, 0))
         for tr, v in tracks if tr["path"] == "quaternion" and tr["bone"] in src.index}

    def turn(b):  # the mini bone's turn away from its rest, per frame
        rest = R.from_quat(src.q[src.index[b]])
        return rest.inv() * q[b] if b in q else R.from_quat(np.tile([0, 0, 0, 1.0], (frames, 1)))

    out = {}
    for s in "LR":
        for f in ("Thumb", "Index", "Ring"):
            mid = turn(f"{f}_03_{s}")
            share = THUMB_TIP_SHARE if f == "Thumb" else TIP_SHARE
            for j, d in (("01", turn(f"{f}_01_{s}")), ("02", mid), ("03", R.from_rotvec(mid.as_rotvec() * share))):
                b = f"{f}_{j}_{s}"
                if b in dst.index:
                    out[b] = R.from_quat(dst.q[dst.index[b]]) * d
    for name, ring in FOLLOW.items():
        if name in dst.index and ring in out:
            out[name] = R.from_quat(dst.q[dst.index[name]]) * (R.from_quat(dst.q[dst.index[ring]]).inv() * out[ring])
    return {b: unflip(r.as_quat()) for b, r in out.items()}


def retarget(src, dst, header, tracks, correct=None, align_shoulder=True):
    frames = round(header["duration"] * header["fps"]) + 1
    st0, sr0 = src.world()
    dt0, dr0 = dst.world()
    align = {m: R.identity() if c is None or (not align_shoulder and m.startswith("Shoulder_")) else
             from_to(st0[src.index[c]] - st0[src.index[m]], dt0[dst.index[c]] - dt0[dst.index[m]]).inv()
             for m, c in MAP.items()}
    correct = CORRECT if correct is None else correct
    turn = {}  # driven bone -> its correction in the chest's frame
    for s in "LR":
        for part, v in correct.items():
            v = np.asarray(v, float) * ([1, 1, 1] if s == "L" else [1, -1, -1])
            for b in ((part,) if part == "Shoulder" else ARM_CHAIN):
                turn[f"{b}_{s}"] = R.from_rotvec(v)
    chest = dst.index["Chest"]
    scale = ((dt0[dst.index["Hip"]][1] - dt0[dst.index["Ankle_L"]][1])
             / (st0[src.index["Hip"]][1] - st0[src.index["Ankle_L"]][1]))

    # Source local poses per frame (rest where a bone has no track).
    t = np.repeat(src.t[None], frames, 0)
    q = np.repeat(src.q[None], frames, 0)
    passthrough = []
    for tr, v in tracks:
        i = src.index.get(tr["bone"])
        if tr["path"] == "quaternion" and i is not None:
            q[:, i] = v if len(v) == frames else v[0]
        elif tr["path"] == "position" and tr["bone"] == "Hip":
            t[:, i] = v if len(v) == frames else v[0]
        else:
            passthrough.append((tr, v))

    driven = [n for n in dst.names if n in MAP or n.startswith("ArmRoll_")]
    out = {n: np.zeros((frames, 4)) for n in driven}
    hip = np.zeros((frames, 3))
    rest_local = [R.from_quat(x) for x in dst.q]
    for f in range(frames):
        wt, wr = src.world(t[f], q[f])
        world, local = {}, {}
        for i, name in enumerate(dst.names):
            p = dst.parents[i]
            pw = world[p] if p >= 0 else R.identity()
            if name in MAP:
                s = src.index[name]
                world[i] = wr[s] * sr0[s].inv() * align[name] * dr0[i]
                if name in turn:
                    world[i] = world[chest] * turn[name] * world[chest].inv() * world[i]
                local[name] = pw.inv() * world[i]
            else:
                world[i] = pw * rest_local[i]
        for s in "LR":
            # Forearm twist bone: half of the wrist's twist about the forearm.
            roll, wrist = dst.index.get(f"ArmRoll_{s}"), dst.index[f"Wrist_{s}"]
            if roll is None:
                continue
            d = local[f"Wrist_{s}"] * rest_local[wrist].inv()
            axis = dst.t[wrist] / np.linalg.norm(dst.t[wrist])
            rv = d.as_rotvec()
            twist = R.from_rotvec(axis * np.dot(rv, axis) * 0.5)
            local[f"ArmRoll_{s}"] = rest_local[roll] * twist
        for n in driven:
            out[n][f] = local[n].as_quat() if n in local else dst.q[dst.index[n]]
        hip[f] = dt0[dst.index["Hip"]] + (wt[src.index["Hip"]] - st0[src.index["Hip"]]) * scale
    new = [({"bone": "Hip", "path": "position", "size": 3}, hip)]
    new += [({"bone": n, "path": "quaternion", "size": 4}, unflip(v)) for n, v in out.items()]
    new += [({"bone": n, "path": "quaternion", "size": 4}, v) for n, v in tall_fingers(src, dst, header, tracks).items()]
    return new + passthrough


def arm_roll(dst, wrist_local, s):
    """The forearm twist bone: half of the wrist's twist about the forearm."""
    roll, wrist = dst.index[f"ArmRoll_{s}"], dst.index[f"Wrist_{s}"]
    axis = dst.t[wrist] / np.linalg.norm(dst.t[wrist])
    rv = (wrist_local * R.from_quat(dst.q[wrist]).inv()).as_rotvec()
    return R.from_quat(dst.q[roll]) * R.from_rotvec(axis * np.dot(rv, axis) * 0.5)


def retarget_xiv(dst, id_, header, tracks):
    """One FFXIV-sourced dance straight to full size; the mini clip's face and ear tracks carry over."""
    src, t, q, fps = xiv_convert.load(id_)
    body = xiv_retarget.retarget(src, t, q, fps, dst=dst, mapping=XIV_MAP)
    out = {k: v for k, v in body.items()}
    for s in "LR":
        wrist = [R.from_quat(x) for x in body[(f"Wrist_{s}", "quaternion")]]
        out[(f"ArmRoll_{s}", "quaternion")] = np.array([arm_roll(dst, w, s).as_quat() for w in wrist])
        for f in ("Thumb", "Index", "Middle", "Ring", "Pinky"):
            # The third joint curls as the second does (both turn the same way from their rests).
            two, three = dst.index[f"{f}_02_{s}"], dst.index[f"{f}_03_{s}"]
            bend = R.from_quat(dst.q[two]).inv() * R.from_quat(body[(f"{f}_02_{s}", "quaternion")])
            out[(f"{f}_03_{s}", "quaternion")] = (R.from_quat(dst.q[three]) * bend).as_quat()
    return with_face_tracks(out, tracks)


def retarget_mixamo(dst, id_, tracks):
    src, t, q, fps = xiv_convert.load_mixamo(id_)
    out = mixamo.convert(src, t, q, fps, dst)
    for side in "LR":
        wrist = R.from_quat(out[(f"Wrist_{side}", "quaternion")])
        out[(f"ArmRoll_{side}", "quaternion")] = np.array([arm_roll(dst, w, side).as_quat() for w in wrist])
    return with_face_tracks(out, tracks)


# Garry's Mod act dances (gmod/gmod_dances.py): straight from the Source skeleton, like Mixamo.
_gspec = importlib.util.spec_from_file_location("gmod_dances", ROOT / "gmod" / "gmod_dances.py")
gmod_dances = importlib.util.module_from_spec(_gspec)
_gspec.loader.exec_module(gmod_dances)


def retarget_gmod(dst, id_, tracks):
    src, t, q, fps = gmod_dances.load(id_)
    out = mixamo.convert(src, t, q, fps, dst)
    for side in "LR":
        wrist = R.from_quat(out[(f"Wrist_{side}", "quaternion")])
        out[(f"ArmRoll_{side}", "quaternion")] = np.array([arm_roll(dst, w, side).as_quat() for w in wrist])
    return with_face_tracks(out, tracks)


def retarget_wotagei(dst, id_, tracks):
    src, t, q, fps = xiv_convert.load_wotagei(id_)
    out = xiv_convert.wotagei.convert(src, t, q, fps, dst, mini=False)
    for side in "LR":
        wrist = R.from_quat(out[(f"Wrist_{side}", "quaternion")])
        out[(f"ArmRoll_{side}", "quaternion")] = np.array([arm_roll(dst, w, side).as_quat() for w in wrist])
    return with_face_tracks(out, tracks)


def with_face_tracks(out, tracks):
    mini = mini_skeleton()
    new = [({"bone": b, "path": path, "size": v.shape[1]}, unflip(v) if path == "quaternion" else v)
           for (b, path), v in out.items()]
    body_track = lambda tr: (tr["path"] == "quaternion" and tr["bone"] in mini.index
                             or tr["path"] == "position" and tr["bone"] == "Hip")
    return new + [(tr, v) for tr, v in tracks if not body_track(tr)]


def _seg_dist_batch(a0, a1, b0, b1):
    """Vectorized 3D segment-to-segment distance for (N, 3) arrays."""
    u, v, w = a1 - a0, b1 - b0, a0 - b0
    a = np.sum(u * u, axis=1)
    b = np.sum(u * v, axis=1)
    c = np.sum(v * v, axis=1)
    d = np.sum(u * w, axis=1)
    e = np.sum(v * w, axis=1)
    det = a * c - b * b
    sc = np.where(det < 1e-10, 0.0, np.clip((b * e - c * d) / np.where(det < 1e-10, 1.0, det), 0.0, 1.0))
    tc = np.clip((e + b * sc) / np.where(c < 1e-10, 1.0, c), 0.0, 1.0)
    sc = np.clip((-d + b * tc) / np.where(a < 1e-10, 1.0, a), 0.0, 1.0)
    return np.linalg.norm(w + sc[:, None] * u - tc[:, None] * v, axis=1)


def separate_legs(src, dst, header, mini_tracks, tall_tracks, is_loop=False):
    """Push apart tall legs that collide/cross due to mini->tall hip-width vs leg-length ratio.

    Mini umas have hip_width/leg_len ~= 0.59 while tall umas have ~= 0.18, so modest inward thigh
    angles that stay well separated on minis cause knees and shins to cross and intertwine on tall
    models. Applies minimal, temporally smoothed hip-Z thigh abduction weighted toward whichever
    thigh is angled inward, preserving intentional front-to-back crossovers.
    """
    frames = round(header["duration"] * header["fps"]) + 1
    if frames < 2:
        return tall_tracks

    tm = np.repeat(src.t[:, None, :], frames, 1)
    qm = np.repeat(src.q[:, None, :], frames, 1)
    for tr, v in mini_tracks:
        i = src.index.get(tr["bone"])
        if i is None:
            continue
        if tr["path"] == "quaternion":
            qm[i] = v if len(v) == frames else v[0]
        elif tr["path"] == "position" and tr["bone"] == "Hip":
            tm[i] = v if len(v) == frames else v[0]
    wtm, wrm = src.world(tm, qm)
    m_hip = src.index["Hip"]
    m_inv = wrm[m_hip].inv()
    m_knL = m_inv.apply(wtm[src.index["Knee_L"]] - wtm[m_hip])
    m_knR = m_inv.apply(wtm[src.index["Knee_R"]] - wtm[m_hip])
    m_anL = m_inv.apply(wtm[src.index["Ankle_L"]] - wtm[m_hip])
    m_anR = m_inv.apply(wtm[src.index["Ankle_R"]] - wtm[m_hip])
    mini_kn_ok = (m_knL[:, 0] - m_knR[:, 0]) > 0.0
    mini_an_ok = (m_anL[:, 0] - m_anR[:, 0]) > 0.0

    q_thL = dst.q[dst.index["Thigh_L"]][None].repeat(frames, 0)
    q_knL = dst.q[dst.index["Knee_L"]][None].repeat(frames, 0)
    q_thR = dst.q[dst.index["Thigh_R"]][None].repeat(frames, 0)
    q_knR = dst.q[dst.index["Knee_R"]][None].repeat(frames, 0)
    idx_thL = idx_thR = None
    for idx, (tr, v) in enumerate(tall_tracks):
        if tr["path"] != "quaternion":
            continue
        arr = v if len(v) == frames else np.repeat(v[:1], frames, 0)
        if tr["bone"] == "Thigh_L":
            q_thL, idx_thL = arr.copy(), idx
        elif tr["bone"] == "Knee_L":
            q_knL = arr.copy()
        elif tr["bone"] == "Thigh_R":
            q_thR, idx_thR = arr.copy(), idx
        elif tr["bone"] == "Knee_R":
            q_knR = arr.copy()
    if idx_thL is None or idx_thR is None:
        return tall_tracks

    p_thL, p_thR = dst.t[dst.index["Thigh_L"]], dst.t[dst.index["Thigh_R"]]
    v_knL, v_knR = dst.t[dst.index["Knee_L"]], dst.t[dst.index["Knee_R"]]
    v_anL, v_anR = dst.t[dst.index["Ankle_L"]], dst.t[dst.index["Ankle_R"]]
    r_thL0, r_thR0 = R.from_quat(q_thL), R.from_quat(q_thR)
    r_knL0, r_knR0 = R.from_quat(q_knL), R.from_quat(q_knR)
    zeros = np.zeros(frames)

    def eval_legs(aL, aR):
        rL = R.from_rotvec(np.column_stack([zeros, zeros, aL])) * r_thL0
        rR = R.from_rotvec(np.column_stack([zeros, zeros, -aR])) * r_thR0
        knL = p_thL + rL.apply(v_knL)
        knR = p_thR + rR.apply(v_knR)
        anL = knL + (rL * r_knL0).apply(v_anL)
        anR = knR + (rR * r_knR0).apply(v_anR)
        return rL, rR, knL, knR, anL, anR

    _, _, knL0, knR0, anL0, anR0 = eval_legs(zeros, zeros)
    inwL = np.maximum(0.0, -(knL0[:, 0] - p_thL[0])) + np.maximum(0.0, -(anL0[:, 0] - p_thL[0])) * 0.5
    inwR = np.maximum(0.0, (knR0[:, 0] - p_thR[0])) + np.maximum(0.0, (anR0[:, 0] - p_thR[0])) * 0.5
    wL = (inwL + 0.04) / (inwL + inwR + 0.08)
    wR = 1.0 - wL

    aL, aR = np.zeros(frames), np.zeros(frames)
    max_rad = np.radians(24.0)
    p_thL_b = np.broadcast_to(p_thL, knL0.shape)
    p_thR_b = np.broadcast_to(p_thR, knR0.shape)
    for _ in range(6):
        _, _, knL, knR, anL, anR = eval_legs(aL, aR)
        z_kn = np.clip(1.0 - np.abs(knL[:, 2] - knR[:, 2]) / 0.22, 0.0, 1.0)
        z_an = np.clip(1.0 - np.abs(anL[:, 2] - anR[:, 2]) / 0.22, 0.0, 1.0)
        need_kn = np.where(mini_kn_ok, np.maximum(0.0, 0.115 * z_kn - (knL[:, 0] - knR[:, 0])), 0.0)
        need_an = np.where(mini_an_ok, np.maximum(0.0, 0.105 * z_an - (anL[:, 0] - anR[:, 0])), 0.0)
        d_shin = _seg_dist_batch(knL, anL, knR, anR)
        d_thigh = _seg_dist_batch(p_thL_b, knL, p_thR_b, knR)
        need_3d = np.maximum(np.maximum(0.0, 0.095 - d_shin), np.maximum(0.0, 0.11 - d_thigh))
        d_ang = np.maximum(need_kn / 0.35, np.maximum(need_an / 0.72, need_3d / 0.50))
        aL = np.clip(aL + d_ang * wL, 0.0, max_rad)
        aR = np.clip(aR + d_ang * wR, 0.0, max_rad)

    if float(max(aL.max(), aR.max())) < 1e-4:
        return tall_tracks

    kernel = np.array([0.1, 0.2, 0.4, 0.2, 0.1])
    if frames > 5:
        for arr in (aL, aR):
            if is_loop:
                core = arr[:-1]
                sm = np.convolve(np.concatenate([core[-2:], core, core[:2]]), kernel, mode="valid")
                arr[:-1] = sm
                arr[-1] = sm[0]
            else:
                arr[:] = np.convolve(np.pad(arr, 2, mode="edge"), kernel, mode="valid")

    rL, rR, *_ = eval_legs(aL, aR)
    result = list(tall_tracks)
    result[idx_thL] = (tall_tracks[idx_thL][0], unflip(rL.as_quat()))
    result[idx_thR] = (tall_tracks[idx_thR][0], unflip(rR.as_quat()))
    return result


def face_knees(sk, header, tracks):
    """Turns each leg about its hip-ankle line so the kneecap points the way the hips face.

    For clips whose leg roll is junk: the game drives some scene legs by foot IK, and the baked
    thigh roll left their knees bending backward (Point and Pose's lead part, reported 2026-12-12
    as a "broken femur" on tall umas). The ankle (foot) keeps its world position and rotation;
    only the thigh's and so the knee's roll change. tracks: read()'s list on skeleton sk.
    """
    frames = round(header["duration"] * header["fps"]) + 1
    t = np.repeat(sk.t[None], frames, 0)
    q = np.repeat(sk.q[None], frames, 0)
    where = {}
    for k, (tr, v) in enumerate(tracks):
        i = sk.index.get(tr["bone"])
        if i is None:
            continue
        full = v if len(v) == frames else np.repeat(v[:1], frames, 0)
        if tr["path"] == "quaternion":
            q[:, i] = full
            where[tr["bone"]] = k
        elif tr["path"] == "position" and tr["bone"] == "Hip":
            t[:, i] = full
    hip = sk.index["Hip"]
    # The kneecap is the knee's local -Z in this rig (its +Z points back at rest).
    out = {f"{b}_{s}": np.zeros((frames, 4)) for s in "LR" for b in ("Thigh", "Ankle")}
    for f in range(frames):
        wt, wr = sk.world(t[f], q[f])
        fwd = wr[hip].apply([0, 0, 1])
        for s in "LR":
            th, kn, an = (sk.index[f"{b}_{s}"] for b in ("Thigh", "Knee", "Ankle"))
            ax = wt[an] - wt[th]
            ax /= np.linalg.norm(ax)
            cap = -wr[kn].apply([0, 0, 1])
            a, b = cap - ax * (cap @ ax), fwd - ax * (fwd @ ax)
            turn = R.from_rotvec(ax * np.arctan2(np.cross(a, b) @ ax, a @ b))
            out[f"Thigh_{s}"][f] = (wr[hip].inv() * turn * wr[th]).as_quat()
            out[f"Ankle_{s}"][f] = ((turn * wr[kn]).inv() * wr[an]).as_quat()
    result = list(tracks)
    for bone, v in out.items():
        tr = tracks[where[bone]][0] if bone in where else {"bone": bone, "path": "quaternion", "size": 4}
        if bone in where:
            result[where[bone]] = (tr, unflip(v))
        else:
            result.append((tr, unflip(v)))
    return result


def main():
    fix_legs_only = "--fix-legs" in sys.argv[1:]
    patterns = [a for a in sys.argv[1:] if a != "--fix-legs"] or ["*"]
    src = mini_skeleton()
    dst = glb_skeleton(sorted((ROOT / "site" / "tall").glob("*.glb"))[0])
    DST.mkdir(parents=True, exist_ok=True)
    # The Fortnite dances, and the long game dances cut into loops (tools/convert.py's LOOPS).
    changed = 0
    for p in sorted([*SRC.glob("fn_*.umac"), *SRC.glob("anm_min_stage_*_loop.umac")]):
        if not any(fnmatch.fnmatch(p.stem, pat) for pat in patterns):
            continue
        header, tracks = read(p)
        if fix_legs_only:
            out_path = DST / p.name
            if not out_path.exists():
                continue
            th, ttracks = read(out_path)
            fixed = separate_legs(src, dst, th, tracks, ttracks, is_loop=p.stem.endswith("_loop"))
            if fixed is not ttracks:
                write(out_path, th, fixed)
                changed += 1
            continue
        id_ = p.stem.removeprefix("fn_").removesuffix("_loop")
        if id_ in xiv_convert.DANCES:
            new = retarget_xiv(dst, id_, header, tracks)
        elif id_ in xiv_convert.MIXAMO_DANCES:
            new = retarget_mixamo(dst, id_, tracks)
        elif id_ in xiv_convert.VMD_DANCES:
            source, t, q, fps = xiv_convert.load_vmd(id_)
            new = with_face_tracks(xiv_convert.vmd.convert(source, t, q, fps, dst), tracks)
        elif id_.startswith("gmod_") and id_.removeprefix("gmod_") in gmod_dances.DANCES:
            new = retarget_gmod(dst, id_.removeprefix("gmod_"), tracks)
        elif id_ in xiv_convert.WOTAGEI_DANCES:
            new = retarget_wotagei(dst, id_, tracks)
        else:
            native = p.stem.startswith("anm_")
            new = retarget(src, dst, header, tracks, correct=CORRECT if native else {}, align_shoulder=native)
        new = separate_legs(src, dst, header, tracks, new, is_loop=p.stem.endswith("_loop"))
        write(DST / p.name, header, new)
        print(p.stem, flush=True)
    if fix_legs_only:
        print(f"Updated leg separation on {changed} tall clips", flush=True)
        return
    names = sorted(x.stem for x in DST.glob("*.umac"))
    (DST / "index.json").write_text(json.dumps(names, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
