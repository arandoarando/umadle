"""BPMs for songs whose detected tempo is unsure (bpmDoubt), from the loop itself: tools/score-overrides.json.

    tools/.venv/Scripts/python tools/loop_bpm.py [--dry] [song file ...]
        (no songs: every song in site/music that score-table.json marks bpmDoubt)
    tools/.venv/Scripts/python tools/loop_bpm.py --recheck [--dry]
        (the songs the detector was sure of, minus hand-set ones: fixes only clear misses, below)

Then bump VERSION in score.py, run score.py, then beats.py (the songs get beat-synced stage effects
and beat sync once they're no longer bpmDoubt).

Every song on the site is a seamless loop cut on the beat (songtool/looper.py), so a whole number of
beats n fills its length L exactly, and its onsets repeat at exactly n / L Hz. For every n from 50 to
220 BPM this takes the onset envelope's spectrum at the exact loop harmonics h * n / L (h = 1..4, the
low band counted too) as that grid's salience: a beat grid that's even one beat out over the loop
scores far lower, which librosa's beat tracker (score_data.py) can't see. Its usual misses on these
songs are 2:3 and 3:4 (it lands at 120-ish on 180-ish songs, and on the triplet of swung ones).

The pick is the most salient n, weighted by a tempo prior (centred on 120 BPM, as the detector's is),
a bonus for a whole number of bars (n % 4 == 0, as most loops are), and smaller bonuses where it agrees
with Deezer's published BPM for the track (searched by the Last.fm match, cached in deezer-bpm.json)
or the detector's own tempo. It's written with decimals (60 n / L), so beats.py gets the same n.

--recheck: a song the detector was sure of keeps its tempo unless its beat grid (n from beats.json)
gets under half the loop's best salience and the pick, at a tempo neither the same nor an octave off,
gets at least twice its salience ("tempo"; on the hand-checked songs that rule fixed 38 and broke 8);
or, at the same tempo, a neighbouring n within 3.5% gets 1.5x its salience ("grid": a beat count
the rounded BPM got wrong, so the pulses drift across the loop). Run beats.py --force on those.

Checked against 900 songs the detector was sure of and the 119 hand-checked BPMs: same tempo or an
octave apart on 81% of the hand-checked ones (the hard cases); most of the rest are 3:2 calls.
"""
import ctypes
import hashlib
import json
import re
import sys
import threading
import time
import urllib.parse
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
TOOLS = ROOT / "tools"
OVERRIDES = TOOLS / "score-overrides.json"
CACHE = TOOLS / ".loop-bpm-cache"      # per song: loop length and harmonic spectra (npz)
DEEZER = TOOLS / "deezer-bpm.json"     # per song: the Deezer track it matched, and its BPM
SR, HOP = 22050, 256
LO_BPM, HI_BPM = 50, 220
HARMONICS = (1, .7, .5, .4)
LOW_WEIGHT = .5
PRIOR, PRIOR_SD = 120, .6              # log2 octaves
BAR_BONUS = .3
DEEZER_BONUS, DEEZER_OCTAVE = 2.0, .67
DETECTOR_BONUS, DETECTOR_OCTAVE = .3, .1
ALT_BONUS = .1


def cache_file(f):
    return CACHE / (hashlib.md5(f.encode()).hexdigest() + ".npz")


def spectra(f):
    """The onset envelope (all bands, and under ~200 Hz) at exact loop harmonics k / L, k = 1..K."""
    dst = cache_file(f)
    if dst.exists():
        return f
    import librosa
    y, sr = librosa.load(SITE / "music" / f, sr=SR, mono=True)
    L = len(y) / sr
    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=HOP)
    mel = librosa.feature.melspectrogram(y=y, sr=sr, hop_length=HOP, n_mels=64, fmax=8000)
    low = librosa.onset.onset_strength(S=librosa.power_to_db(mel[:6]), sr=sr, hop_length=HOP)
    K = int(np.ceil(L * 230 / 60 * 4)) + 2
    t = np.arange(len(env)) / (sr / HOP)
    k = np.arange(1, K + 1)
    out = {}
    for name, e in (("env", env), ("low", low)):
        e = e - e.mean()
        mags = np.empty(K)
        for a in range(0, K, 200):
            mags[a:a + 200] = np.abs(np.exp(-2j * np.pi * np.outer(k[a:a + 200] / L, t)) @ e)
        out[name] = (mags / (np.abs(e).sum() or 1)).astype(np.float32)
    np.savez_compressed(dst, L=L, **out)
    return f


def same_tempo(a, b, tol=0.035):
    """0: the same tempo, 1: an octave apart, None: otherwise."""
    r = np.log2(a / b)
    if abs(r) < tol:
        return 0
    if min(abs(r - 1), abs(r + 1)) < tol:
        return 1
    return None


def pick(f, audio, deezer_bpm):
    """(n, bpm, salience) for one song."""
    z = np.load(cache_file(f))
    L, A = float(z["L"]), z["env"] + LOW_WEIGHT * z["low"]
    ns = np.arange(int(np.ceil(L * LO_BPM / 60)), int(L * HI_BPM / 60) + 1)
    S = np.zeros(len(ns))
    for h, w in enumerate(HARMONICS, 1):
        idx = ns * h - 1
        ok = idx < len(A)
        S[ok] += w * A[idx[ok]]
    S /= S.max()
    bpm = 60 * ns / L
    score = S * np.exp(-0.5 * (np.log2(bpm / PRIOR) / PRIOR_SD) ** 2) * (1 + BAR_BONUS * (ns % 4 == 0))
    for ref, same, octave in ((deezer_bpm, DEEZER_BONUS, DEEZER_OCTAVE), (audio.get("bpm"), DETECTOR_BONUS, DETECTOR_OCTAVE),
                              (audio.get("alt_bpm"), ALT_BONUS, ALT_BONUS / 2)):
        if ref:
            for i, b in enumerate(bpm):
                k = same_tempo(b, ref)
                score[i] *= 1 + (same if k == 0 else octave if k == 1 else 0)
    i = int(np.argmax(score))
    i = max(range(max(0, i - 1), min(len(ns), i + 2)), key=lambda j: S[j])  # the comb's own peak
    return int(ns[i]), float(bpm[i]), float(S[i])


def recheck(f, cur_bpm, n_cur, audio):
    """(kind, n, bpm) for a song the detector was sure of: kind None keeps it (see the docstring)."""
    z = np.load(cache_file(f))
    L, A = float(z["L"]), z["env"] + LOW_WEIGHT * z["low"]
    ns = np.arange(int(np.ceil(L * LO_BPM / 60)), int(L * HI_BPM / 60) + 1)
    S = np.zeros(len(ns))
    for h, w in enumerate(HARMONICS, 1):
        idx = ns * h - 1
        ok = idx < len(A)
        S[ok] += w * A[idx[ok]]
    S /= S.max()
    n_cur = n_cur or round(L * cur_bpm / 60)
    at = lambda n: float(S[n - ns[0]]) if ns[0] <= n <= ns[-1] else 0.0
    s_cur = max(at(n_cur), 1e-3)
    n_pick, bpm_pick, s_pick = pick(f, audio, None)
    if same_tempo(bpm_pick, 60 * n_cur / L) is None and s_cur < 0.5 and s_pick >= 2 * s_cur:
        return "tempo", n_pick, round(bpm_pick, 2)
    n_near = max((n for n in range(n_cur - 4, n_cur + 5) if abs(np.log2(n / n_cur)) < 0.035), key=at)
    if n_near != n_cur and at(n_near) >= 1.5 * s_cur:
        return "grid", n_near, round(60 * n_near / L, 2)
    return None, n_cur, None


def deezer_lookup(files, table):
    """Deezer's BPM for each song's track (0 or missing when it has none), cached."""
    sys.path.insert(0, str(TOOLS))
    import album_art as A
    A.UA = "song-bpm-check/0.1"
    cache = json.loads(DEEZER.read_text(encoding="utf-8")) if DEEZER.exists() else {}
    lock, last = threading.Lock(), [0.0]

    def get(url):
        with lock:
            wait = last[0] + 0.13 - time.time()  # Deezer allows 50 requests per 5 s
            if wait > 0:
                time.sleep(wait)
            last[0] = time.time()
        return json.loads(A.get(url))

    def one(f):
        fm = (table.get(f) or {}).get("fm")
        stem = re.sub(r"\.[^.]+$", "", f)
        artist, title = fm or (stem.split(" - ", 1) if " - " in stem else ["", stem])
        q = urllib.parse.quote(f"{artist} {A.clean_title(title)}".strip())
        data = get(f"https://api.deezer.com/search?q={q}&limit=25").get("data", [])
        scored = sorted(((b[0] - i * 0.005, c) for i, c in enumerate((d["artist"]["name"], d["title"], d["album"]["title"], d["id"]) for d in data)
                         if (b := A.best([c], artist, title))), reverse=True)
        res = {"q": [artist, title], "hits": []}
        for s, (a, t, album, tid) in scored[:3]:
            bpm = get(f"https://api.deezer.com/track/{tid}").get("bpm") or 0
            res["hits"].append([a, t, album, tid, round(s, 3), bpm])
            if bpm:
                break
        return f, res

    from concurrent.futures import ThreadPoolExecutor
    todo = [f for f in files if f not in cache]
    with ThreadPoolExecutor(4) as ex:
        for k, (f, res) in enumerate(ex.map(one, todo), 1):
            cache[f] = res
            if k % 50 == 0 or k == len(todo):
                DEEZER.write_text(json.dumps(cache, ensure_ascii=False, indent=0), encoding="utf-8")
                print(f"deezer {k}/{len(todo)}", flush=True)
    return {f: ((cache.get(f) or {}).get("hits") or [[0] * 6])[-1][5] or None for f in files}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    if sys.platform == "win32":  # a long job: keep the PC usable (children inherit it)
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x40)
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    table = json.loads((SITE / "score-table.json").read_text(encoding="utf-8"))["songs"]
    audio = {k: v.get("audio") or {} for k, v in json.loads((SITE / "score-data.json").read_text(encoding="utf-8"))["songs"].items()}
    on_disk = {p.name for p in (SITE / "music").iterdir()}
    raw = OVERRIDES.read_text(encoding="utf-8")
    over = json.loads(raw)
    recheck_mode = "--recheck" in sys.argv
    if recheck_mode:
        files = args or sorted(f for f, s in table.items() if f in on_disk and s.get("bpm") and not s.get("bpmDoubt") and f not in over["bpm"])
    else:
        files = args or sorted(f for f, s in table.items() if s.get("bpmDoubt") and f in on_disk)
    CACHE.mkdir(exist_ok=True)
    with ProcessPoolExecutor(6) as ex:
        for k, _ in enumerate(ex.map(spectra, files, chunksize=4), 1):
            if k % 100 == 0:
                print(f"analysed {k}/{len(files)}", flush=True)
    picks = {}
    if recheck_mode:
        beats = json.loads((SITE / "beats.json").read_text(encoding="utf-8"))["songs"]
        kinds = {}
        for f in files:
            kind, n, bpm = recheck(f, table[f]["bpm"], (beats.get(f) or {}).get("n"), audio.get(f, {}))
            if kind:
                picks[f] = bpm
                kinds[kind] = kinds.get(kind, 0) + 1
                print(f"{kind}: {f}: {table[f]['bpm']} (n={(beats.get(f) or {}).get('n')}) -> {bpm} (n={n})")
        print(f"rechecked {len(files)}: {kinds}")
    dz = {} if recheck_mode else deezer_lookup(files, table)
    for f in [] if recheck_mode else files:
        n, bpm, s = pick(f, audio.get(f, {}), dz.get(f))
        picks[f] = round(bpm, 2)
        print(f"{f}: {bpm:.2f} (n={n}, salience {s:.2f}; was {audio.get(f, {}).get('bpm')}, deezer {dz.get(f)})")
    if "--dry" in sys.argv:
        return
    # Spliced into the "bpm" block as text, so the rest of the hand-kept file keeps its layout.
    new = {f: b for f, b in picks.items() if f not in over["bpm"]}
    for f in picks.keys() - new.keys():
        raw = re.sub(rf'(\n    {re.escape(json.dumps(f, ensure_ascii=False))}: )[0-9.]+', rf"\g<1>{picks[f]}", raw)
    start = raw.index('\n  "bpm": {')
    end = raw.index("\n  }", start)
    lines = "".join(f",\n    {json.dumps(f, ensure_ascii=False)}: {b}" for f, b in new.items())
    raw = raw[:end] + lines + raw[end:]
    json.loads(raw)  # still valid
    OVERRIDES.write_text(raw, encoding="utf-8")
    print(f"{len(picks)} BPMs written to {OVERRIDES.name}: bump VERSION in score.py, run it, then beats.py"
          + (" --force with these songs" if recheck_mode else ""))


if __name__ == "__main__":
    main()
