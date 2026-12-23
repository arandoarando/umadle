"""Where each song's beats fall, for the stage effects (site/stage.js): site/beats.json.

    tools/.venv/Scripts/python tools/beats.py [--force] [song file ...]
        (no songs: every song in site/music that isn't done yet, or whose BPM has changed)

Run it after score.py (it reads the BPMs from site/score-table.json, hand-set ones included) and
deploy beats.json with the songs. Songs whose BPM is unsure (bpmDoubt) are left out, as beat sync
leaves them: the stage keeps to its slow, unpulsed look for them.

Every song is a loop cut on the beat (songtool/looper.py), so a whole number of beats `n` fills
it. The page takes the beat as its decoded length / n, which can't drift however long it plays,
and this only has to find:

- o: when the first beat falls (s), from a comb over the onset envelope at that period (the
  phase where onsets line up best, checked against the half-beat-off phase).
- d: which of the first four beats is a bar's "1": the one with the most kick (low-band onsets)
  and harmony change (chroma novelty) across the loop.
- e: each beat's loudness, 0-9 as a string, scaled between the loop's quiet and loud parts.
- x: the beats a drop lands on: a bar where the next four bars are clearly louder than the four
  before (the loop wraps round), at most six, four bars apart.
- bpm: the tempo used, so a later BPM fix redoes the song.

The beat count n comes from the hand-set BPM in tools/score-overrides.json when there is one
(it keeps its decimals there: score-table.json rounds it, which can be a beat out on a long loop).
"""
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
OUT = SITE / "beats.json"
TABLE = SITE / "score-table.json"
OVERRIDES = ROOT / "tools" / "score-overrides.json"
AUDIO_EXT = {".mp3", ".ogg", ".wav", ".m4a", ".flac", ".opus", ".aac"}
SR, HOP = 22050, 256
VERSION = 1


def analyse(job):
    file, bpm, exact = job
    import librosa
    y, sr = librosa.load(SITE / "music" / file, sr=SR, mono=True)
    length = len(y) / sr
    n = max(1, round(length * exact / 60))
    period = length / n
    fps = sr / HOP

    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=HOP)
    env = env / (env.max() or 1)
    mel = librosa.feature.melspectrogram(y=y, sr=sr, hop_length=HOP, n_mels=64, fmax=8000)
    low = librosa.onset.onset_strength(S=librosa.power_to_db(mel[:6]), sr=sr, hop_length=HOP)  # under ~200 Hz
    low = low / (low.max() or 1)
    frames = len(env)

    def at(curve, times):
        i = np.clip(np.round(np.asarray(times) * fps).astype(int), 0, len(curve) - 1)
        return curve[i]

    # Phase: the offset (in onset frames) whose beat grid catches the most onset strength,
    # smoothed over +-1 frame so a beat a hair off still counts.
    smooth = np.convolve(env, [0.5, 1, 0.5], mode="same")
    steps = max(1, int(period * fps))
    beats = np.arange(n) * period
    scores = np.array([at(smooth, beats + s / fps).mean() for s in range(steps)])
    best = int(scores.argmax())
    offset = best / fps
    # Off-beat hats can out-score the beat itself; the kick sits on the beat, so if it lines up
    # much better half a beat over, that's the beat.
    half = (offset + period / 2) % period
    if at(low, beats + half).mean() > 1.3 * at(low, beats + offset).mean():
        offset = half
    times = beats + offset

    # Downbeat: kick and harmony change, per beat-in-bar position.
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=HOP)
    beat_frames = np.clip(np.round(times * fps).astype(int), 0, frames - 1)
    bounds = np.append(beat_frames, frames)
    beat_chroma = np.array([chroma[:, a:max(a + 1, b)].mean(axis=1) for a, b in zip(bounds[:-1], bounds[1:])])
    novelty = np.r_[0, np.linalg.norm(np.diff(beat_chroma, axis=0), axis=1)]
    kick = at(low, times)
    z = lambda v: (v - v.mean()) / (v.std() or 1)
    per_pos = [z(kick)[m::4].mean() + z(novelty)[m::4].mean() for m in range(min(4, n))]
    downbeat = int(np.argmax(per_pos))

    # Loudness per beat, 0-1 between the loop's 5th and 95th percentile.
    rms = librosa.feature.rms(y=y, hop_length=HOP)[0]
    db = librosa.amplitude_to_db(rms + 1e-9)
    beat_db = np.array([db[a:max(a + 1, b)].mean() for a, b in zip(bounds[:-1], bounds[1:])])
    lo, hi = np.percentile(beat_db, 5), np.percentile(beat_db, 95)
    level = np.clip((beat_db - lo) / ((hi - lo) or 1), 0, 1)
    digits = "".join(str(min(9, int(v * 10))) for v in level)

    # Drops: per bar from the downbeat, the next four bars against the four before.
    bar_starts = list(range(downbeat, n, 4))
    bars = np.array([level[(s + np.arange(4)) % n].mean() for s in bar_starts])
    drops = []
    if len(bars) >= 8:
        nb = len(bars)
        cands = []
        for b in range(nb):
            after = bars[[(b + i) % nb for i in range(4)]].mean()
            before = bars[[(b - i) % nb for i in range(1, 5)]].mean()
            if after - before > 0.1 and after > 0.45:
                cands.append((after - before, b))
        for _, b in sorted(cands, reverse=True):
            if len(drops) == 6:
                break
            if all(min(abs(b - c), nb - abs(b - c)) >= 4 for c in drops):
                drops.append(b)
    drops = sorted(bar_starts[b] for b in drops)

    return file, {"n": n, "o": round(float(offset), 4), "d": downbeat, "e": digits, "x": drops, "bpm": bpm}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    force = "--force" in sys.argv
    table = json.loads(TABLE.read_text(encoding="utf-8"))["songs"]
    hand_set = json.loads(OVERRIDES.read_text(encoding="utf-8"))["bpm"]
    have = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    songs = have.get("songs", {}) if have.get("version") == VERSION else {}
    files = args or sorted(p.name for p in (SITE / "music").iterdir() if p.suffix.lower() in AUDIO_EXT)
    jobs = []
    for f in files:
        s = table.get(f)
        if not s or not s.get("bpm") or s.get("bpmDoubt"):
            songs.pop(f, None)
            print(f"skip (no sure BPM): {f}")
            continue
        if not force and songs.get(f, {}).get("bpm") == s["bpm"]:
            continue
        exact = hand_set.get(f)
        jobs.append((f, s["bpm"], exact if isinstance(exact, (int, float)) and abs(exact - s["bpm"]) < 1 else s["bpm"]))
    on_disk = {p.name for p in (SITE / "music").iterdir()}
    for f in [f for f in songs if f not in on_disk]:
        del songs[f]  # gone from the site

    def save():
        OUT.write_text(json.dumps({
            "version": VERSION,
            "_about": "Where each song's beats fall, for the stage effects: tools/beats.py's docstring.",
            "songs": dict(sorted(songs.items())),
        }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    print(f"{len(jobs)} to analyse")
    with ProcessPoolExecutor(max_workers=int(os.environ.get("BEATS_WORKERS", 6))) as pool:
        for i, (f, entry) in enumerate(pool.map(analyse, jobs), 1):
            songs[f] = entry
            print(f"[{i}/{len(jobs)}] {f}: n={entry['n']} o={entry['o']} d={entry['d']} drops={entry['x']}", flush=True)
            if i % 20 == 0:
                save()
    save()


if __name__ == "__main__":
    main()
