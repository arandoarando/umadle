# usage (from the repo root): tools/.venv/Scripts/python.exe tools/dance_bpm_estimate.py <dance ids...>
# prints the top 3 bar-aligned BPMs per dance; put the pick in score-overrides.json dance_bpm, then score_data.py dances.
# Bar-aligned BPM estimate for looping dances: beats per loop a multiple of 4, ranked by
# drift-removed hip + whole-body motion spectrum at k, k/2, 2k.
import json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, 'tools')
from score_data import read_umac
SITE = Path('site')
names = sys.argv[1:]
BONES = ["Hip", "Waist", "Chest", "Neck", "Head", "Shoulder_L", "Shoulder_R", "Arm_L", "Arm_R", "Elbow_L", "Elbow_R", "Thigh_L", "Thigh_R", "Knee_L", "Knee_R"]
def spec(sig):
    sig = sig[:-1]
    n = len(sig)
    sig = sig - sig.mean(0)
    # remove the drift a loop can't repeat: linear ramp end-to-end
    F = np.abs(np.fft.rfft(sig, axis=0)) ** 2
    return F.sum(1) if F.ndim > 1 else F
for name in names:
    h, tr = read_umac(SITE / 'anims' / f'{name}.umac')
    fps, dur = h['fps'], h['duration']
    hip = tr[("Hip", "position")][:, 1]
    hs = spec(np.gradient(hip))
    body = []
    for b in BONES:
        q = tr.get((b, "quaternion"))
        if q is None or len(q) < 4: continue
        q = q * np.sign(np.sum(q * q[0], 1))[:, None]
        v = np.gradient(q, axis=0)
        body.append(np.linalg.norm(v, axis=1))
    bs = spec(np.stack(body, 1))
    hs /= hs[1:].sum(); bs /= bs[1:].sum()
    tot = hs + bs
    at = lambda k: tot[int(k)] if k == int(k) and 0 < k < len(tot) else 0
    cands = []
    for B in range(4, 400, 4):
        bpm = 60 * B / dur
        if not 70 <= bpm <= 190: continue
        s = at(B) + 0.6 * at(B / 2) + 0.3 * at(2 * B) + 0.3 * at(B / 4)
        cands.append((s, B, bpm))
    cands.sort(reverse=True)
    top = ", ".join(f"{bpm:.1f}({B}b {s:.3f})" for s, B, bpm in cands[:3])
    print(f"{name:36s} {dur:6.2f}s  {top}")
