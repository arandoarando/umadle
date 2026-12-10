"""Hand-made "Why's This Dealer" dance (fn_whys_this_dealer_loop, Misc): the uma snaps tall and thin,
then short and wide, once a beat, like the car in the meme (suggestion #551). Built on the Standing Idle
emote (slowed to fit the loop), plus a scale and lean on the root bone (Position, on the floor), so the
feet stay put.

The shape follows the meme frame by frame (the number plate's height, tracked at 60 fps): one tall+wide
cycle a beat at 135 BPM; tall holds ~52% of it. Each snap is quick but eased in and out, and each hold
keeps drifting a little further, then eases back before the next snap. Tall is ~1.33x the wide pose's
height and wide is ~1.5x as wide. Every tall snap leans slightly, alternating left and right.

    tools/.venv/Scripts/python.exe -B tools/dealer_dance.py
Then the usual new-dance steps (score_data.py dances, score.py, dance_sync.mjs).
"""
from pathlib import Path

import numpy as np

import convert
import tall_anims

SITE = Path(__file__).resolve().parent.parent / "site"
NAME = "fn_whys_this_dealer_loop"
BPM = 135
BEATS = 8                 # even, so the alternating lean loops seamlessly
FPS = 90                  # 8 beats at 135 BPM = 320 frames exactly
TALL = 1.15               # height at the peak of a tall hold; wide is 1/TALL
WIDTH_POW = 1.4           # width = height^-1.4 (side to side), depth = height^-0.7
TALL_SHARE = 0.52         # of each beat
SNAP_UP, SNAP_DOWN = 0.08, 0.12  # snap lengths, in beats (wide->tall is the quicker one)
DRIFT = 0.2               # how much further each hold drifts mid-way
LEAN = np.radians(2.5)
BEAT_AT = 0.114           # dance_sync.mjs's beat phase ("low", from the idle's hip) for this clip: snap tall on it
NEUTRAL = [0, 0, 1, 0]    # umac.js EXPRESSIONS["Neutral"]: eyes, eyes, brows, mouth


def smoother(x):
    x = np.clip(x, 0, 1)
    return x * x * x * (x * (6 * x - 15) + 10)


def envelope(u):
    """Per beat phase u in [0, 1): -1 (wide) .. +1 (tall), with eased snaps and drifting holds."""
    hold = lambda v: (1 - DRIFT) + DRIFT * np.sin(np.pi * np.clip(v, 0, 1))
    tall = hold(u / TALL_SHARE)
    wide = hold((u - TALL_SHARE) / (1 - TALL_SHARE))
    # 1 while tall: up-snap centred on u=0 (and 1), down-snap centred on TALL_SHARE.
    up = smoother((u + SNAP_UP / 2) / SNAP_UP)          # this beat's up-snap, early in u
    next_up = smoother((u - 1 + SNAP_UP / 2) / SNAP_UP)  # the next beat's, starting just before u=1
    down = smoother((u - TALL_SHARE + SNAP_DOWN / 2) / SNAP_DOWN)
    mix = np.where(u < (TALL_SHARE + 1) / 2, up * (1 - down), next_up)
    return mix * tall - (1 - mix) * wide, mix


def resample(values, src_frames, n):
    """Plays a looping track slowed to n frames (linear; quaternions renormalised)."""
    if len(values) == 1:
        return values
    x = np.linspace(0, len(values) - 1, n)
    i = np.minimum(x.astype(int), len(values) - 2)
    f = (x - i)[:, None]
    out = values[i] * (1 - f) + values[i + 1] * f
    if values.shape[1] == 4:
        out /= np.linalg.norm(out, axis=1, keepdims=True)
    return out.astype(np.float32)


def build(src, dst):
    header, tracks = tall_anims.read(Path(src))
    duration = BEATS * 60 / BPM
    n = round(duration * FPS) + 1
    t = np.arange(n) / FPS
    beat = (t - BEAT_AT) * BPM / 60 % BEATS
    k, u = np.floor(beat).astype(int), beat % 1
    g, mix = envelope(u)
    s = TALL ** g
    scale = np.stack([s ** -WIDTH_POW, s, s ** -(WIDTH_POW / 2)], axis=1).astype(np.float32)
    # Lean with each tall snap, alternating sides; upright again while wide.
    side = k + (u >= (TALL_SHARE + 1) / 2)  # the late part of a beat already belongs to the next snap
    angle = LEAN * np.where(side % 2, -1, 1) * mix
    lean = np.stack([np.zeros(n), np.zeros(n), np.sin(angle / 2), np.cos(angle / 2)], axis=1).astype(np.float32)

    face = {loc for part in ("eye_l", "eye_r", "brows", "mouth") for loc in convert.EXPRESSION_LOCATORS[part]}
    rows = []
    for track, values in tracks:
        if track["bone"] == "Position" or (track["path"] == "weight" and track["bone"] in face):
            continue
        track = {k_: v for k_, v in track.items() if k_ not in ("offset", "count")}
        rows.append((track, resample(values, len(values), n)))
    rows.append(({"bone": "Position", "path": "scale", "size": 3}, scale))
    rows.append(({"bone": "Position", "path": "quaternion", "size": 4}, lean))
    # A deadpan face, baked in like the game emotes' expressions.
    for part, cell in zip(("eye_l", "eye_r", "brows", "mouth"), NEUTRAL, strict=True):
        for locator in convert.EXPRESSION_LOCATORS[part]:
            rows.append(({"bone": locator, "path": "weight", "size": 1, "step": True}, np.array([[cell]], np.float32)))
    dst.parent.mkdir(parents=True, exist_ok=True)
    tall_anims.write(dst, {"name": NAME, "duration": duration, "fps": FPS}, rows)
    return duration


def main():
    import json
    catalog = json.loads((SITE / "emotes.json").read_text(encoding="utf-8"))
    idle = next(e for e in catalog if e["id"] == "standing-idle")
    d = build(SITE / idle["file"], SITE / "anims" / f"{NAME}.umac")
    build(SITE / idle["tallFile"], SITE / "anims" / "tall" / f"{NAME}.umac")
    print(f"{NAME}: {d:.3f}s, {BEATS} beats at {BPM} BPM")


if __name__ == "__main__":
    main()
