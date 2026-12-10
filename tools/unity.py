"""Reads Transforms and AnimationClips out of decrypted Unity asset bundles."""
import struct

import numpy as np
import UnityPy

# genericBinding.attribute for Transform bindings -> curve count
DIMS = {1: 3, 2: 4, 3: 3, 4: 3}  # position, rotation (quaternion), scale, euler
TRANSFORM = 4


def objects(data, kind):
    env = UnityPy.load(data)
    return [o.read() for o in env.objects if o.type.name == kind]


def skeleton(data):
    """Bone name -> (parent name, local position, local rotation xyzw, local scale)."""
    env = UnityPy.load(data)
    transforms, names = {}, {}
    for o in env.objects:
        if o.type.name == "Transform":
            transforms[o.path_id] = o.read()
        elif o.type.name == "GameObject":
            g = o.read()
            for c in g.m_Component:
                names[c.component.path_id] = g.m_Name
    vec = lambda a, keys: np.array([getattr(a, k) for k in keys], np.float64)
    return {names[pid]: (names.get(t.m_Father.path_id), vec(t.m_LocalPosition, "xyz"),
                         vec(t.m_LocalRotation, "xyzw"), vec(t.m_LocalScale, "xyz"))
            for pid, t in transforms.items()}


def _streamed(words):
    raw = struct.pack(f"<{len(words)}I", *words)
    curves, p = {}, 0
    while p < len(raw):
        t, n = struct.unpack_from("<fI", raw, p)
        p += 8
        for _ in range(n):
            i, a, b, c, d = struct.unpack_from("<i4f", raw, p)
            p += 20
            curves.setdefault(i, []).append((t, a, b, c, d))
    return curves


def sample_clip(clip, fps=30):
    """Samples every curve at fps. Returns (times, [(path hash, attribute, values[frames, dims])])."""
    mc = clip.m_MuscleClip
    cl = mc.m_Clip.data
    start, stop = mc.m_StartTime, mc.m_StopTime
    times = start + np.arange(int(round((stop - start) * fps)) + 1) / fps
    n_streamed = cl.m_StreamedClip.curveCount
    dense = cl.m_DenseClip
    const = list(cl.m_ConstantClip.data)
    out = np.zeros((n_streamed + dense.m_CurveCount + len(const), len(times)))

    # Streamed keys carry cubic coefficients for the segment that starts at their frame time.
    for i, keys in _streamed(cl.m_StreamedClip.data).items():
        kt = np.array([k[0] for k in keys])
        co = np.array([k[1:] for k in keys])
        j = np.clip(np.searchsorted(kt, times, side="right") - 1, 0, len(keys) - 1)
        dt = times - kt[j]
        a, b, c, d = co[j].T
        out[i] = ((a * dt + b) * dt + c) * dt + d

    if dense.m_CurveCount:
        arr = np.array(dense.m_SampleArray, np.float64).reshape(dense.m_FrameCount, dense.m_CurveCount)
        f = np.clip((times - dense.m_BeginTime) * dense.m_SampleRate, 0, dense.m_FrameCount - 1)
        lo = np.floor(f).astype(int)
        hi = np.minimum(lo + 1, dense.m_FrameCount - 1)
        w = (f - lo)[:, None]
        out[n_streamed:n_streamed + dense.m_CurveCount] = (arr[lo] * (1 - w) + arr[hi] * w).T
    for k, v in enumerate(const):
        out[n_streamed + dense.m_CurveCount + k] = v

    tracks, ci = [], 0
    for b in clip.m_ClipBindingConstant.genericBindings:
        dim = DIMS.get(b.attribute, 1) if b.typeID == TRANSFORM else 1
        tracks.append((b.path, b.attribute if b.typeID == TRANSFORM else None, out[ci:ci + dim].T))
        ci += dim
    assert ci == len(out), (ci, len(out))
    return times - start, tracks
