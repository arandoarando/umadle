"""Gathers the ingredients of the daily-roll score (see score.py) into site/score-data.json.

    tools/.venv/Scripts/python tools/score_data.py [danbooru] [lastfm] [dances] [bpm]
        (no arguments: all four) -> site/score-data.json

Each step caches what it fetched or measured in tools/score-cache/, so a rerun only does new
work; delete a cache file to redo that step. Hand corrections (Danbooru tags that don't follow
the usual name, BPMs or genres checked by ear, dance style tags) live in score-overrides.json
beside this script and always win over what was measured.

- danbooru: fan art post count of each character's tag, "<name>_(umamusume)" or an override,
  following tag aliases. Public API, no key.
- lastfm: listeners and top tags of each song (track.getInfo, falling back to track.search
  for the canonical artist/title). Needs LASTFM_API_KEY in the environment.
- dances: each _loop clip's tempo, from the period of the Hip bone's up-and-down motion over
  the loop (circular autocorrelation, so the loop's own seam doesn't count), plus a few motion
  measures (bounce height, arm swing, head bob) that back up the hand-written style tags.
- bpm: each song's tempo from the audio (librosa beat tracker on the onset envelope), with a
  confidence from how strongly the onset autocorrelation peaks at that period.

Content that leaves the site keeps its entry here, as it was: score.py still scores retired
outfits, dances and songs (see its docstring), so their ingredients must not disappear.
"""
import json
import os
import re
import struct
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
CACHE = Path(__file__).with_name("score-cache")
OVERRIDES = json.loads(Path(__file__).with_name("score-overrides.json").read_text(encoding="utf-8"))
OUT = SITE / "score-data.json"
AUDIO_EXT = {".mp3", ".ogg", ".wav", ".m4a", ".flac", ".opus", ".aac"}
UA = "uma3d-score/0.1 (umadle.me; offline scoring prototype)"
# Keep the published filename for saved rolls and links, and query the credited track.
LASTFM_EXACT_NAMES = {"NOMA - Brain Power NOMA.mp3": ("NOMA", "Brain Power"),
                      "Skybax - Marmalade Dream.mp3": ("Skybax", "Marmalade Dream")}


def cached(name):
    path = CACHE / f"{name}.json"
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    def save():
        CACHE.mkdir(exist_ok=True)
        path.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    return data, save


def get_json(url, tries=4):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30) as r:
                return json.load(r)
        except Exception as e:
            if k == tries - 1:
                raise
            print(f"  retry {url[:80]}: {e}")
            time.sleep(2 ** k)


def models():
    return json.loads((SITE / "models" / "index.json").read_text(encoding="utf-8"))


def charas():
    """chara id -> name, from the model list (the names the site shows)."""
    out = {}
    for m in models():
        cid, rest = m.split(" ", 1)
        out[cid] = rest.split(" - ")[0]
    return out


def songs():
    """Every song in site/music, as build.mjs lists them for the manifest."""
    return sorted(p.name for p in (SITE / "music").iterdir() if p.suffix.lower() in AUDIO_EXT)


def dances():
    return [a for a in json.loads((SITE / "anims" / "index.json").read_text(encoding="utf-8")) if a.endswith("_loop")]


# --- danbooru ---------------------------------------------------------------

def danbooru_tag(name):
    tag = re.sub(r"[^a-z0-9.'\-]+", "_", name.lower()).strip("_")
    return f"{tag}_(umamusume)"


def danbooru():
    cache, save = cached("danbooru")
    tags = OVERRIDES["danbooru_tags"]
    for cid, name in charas().items():
        tag = tags.get(cid) or danbooru_tag(name)
        if cache.get(cid, {}).get("tried") == tag:
            continue
        q = urllib.parse.quote
        found = get_json(f"https://danbooru.donmai.us/tags.json?search[name]={q(tag)}&only=name,post_count,category")
        if not found or found[0]["post_count"] == 0:  # an alias points elsewhere
            alias = get_json(f"https://danbooru.donmai.us/tag_aliases.json?search[antecedent_name]={q(tag)}&search[status]=active")
            if alias:
                found = get_json(f"https://danbooru.donmai.us/tags.json?search[name]={q(alias[0]['consequent_name'])}"
                                 "&only=name,post_count,category")
        hit = found[0] if found and found[0]["post_count"] > 0 else None
        cache[cid] = {"name": name, "tried": tag, "tag": hit and hit["name"], "posts": hit and hit["post_count"]}
        print(f"{cid} {name}: {cache[cid]['tag']} {cache[cid]['posts']}")
        save()
        time.sleep(0.25)
    return cache


# --- last.fm ----------------------------------------------------------------

def split_song(file):
    """"Artist - Title.mp3" -> (artist, title), dropping decorations the uploads carry."""
    stem = file.rsplit(".", 1)[0]
    artist, _, title = stem.partition(" - ")
    if not title:
        artist, title = "", stem
    title = re.sub(r"\s*[\U0001F300-\U0001FAFF☀-➿]+", "", title).strip()
    return artist.strip(), title


def clean_title(title):
    """The title without " - Radio Edit", "(feat. X)", "(Original Version)" and the like, for search."""
    title = re.sub(r"\s+-\s+.*$", "", title)
    title = re.sub(r"\s*[\(\[](feat|ft|with|from|original|remaster|radio|official|extended|prod|dirty|clean|explicit)[^\)\]]*[\)\]]", "", title, flags=re.I)
    return title.strip()


def lastfm():
    key = os.environ.get("LASTFM_API_KEY")
    if not key:
        sys.exit("lastfm: set LASTFM_API_KEY (the API needs the key owner to have Last.fm Pro since late 2026)")
    cache, save = cached("lastfm")
    exact_misses = {}
    api = "https://ws.audioscrobbler.com/2.0/?format=json&autocorrect=1&api_key=" + key
    q = urllib.parse.quote
    for file in songs():
        exact_name = LASTFM_EXACT_NAMES.get(file)
        if file in cache and (not exact_name or cache[file].get("searched") == list(exact_name)):
            continue
        artist, title = exact_name or OVERRIDES["lastfm_names"].get(file) or split_song(file)
        # Uploads name the edit they are ("- Radio Edit", "(Original Version)") or swap artist
        # and title ("Beat It - Michael Jackson"); each guess is looked up and the best-known
        # track wins (a wrong guess finds nothing, or a rarely played namesake).
        guesses = [(artist, title), (artist, clean_title(title))]
        if not exact_name and file not in OVERRIDES["lastfm_names"]:
            guesses += [(title, artist), (clean_title(title), artist)]
        info = None
        # A lastfm_names override is the exact page wanted, but autocorrect can redirect it to a
        # smaller namesake ("Jason Derulo" -> "Jason Derülo"), so it is looked up both ways.
        bases = [api, api.replace("autocorrect=1", "autocorrect=0")] if file in OVERRIDES["lastfm_names"] else [api]
        for base, (a, t) in ((b, g) for g in dict.fromkeys(g for g in guesses if g[0] and g[1]) for b in bases):
            r = get_json(f"{base}&method=track.getInfo&artist={q(a)}&track={q(t)}")
            track = r.get("track")
            if exact_name and track:
                match = track["artist"]["name"].casefold(), track["name"].casefold()
                if match != (artist.casefold(), title.casefold()):
                    continue
            if track and int(track.get("listeners", 0)) > int((info or {}).get("listeners", 0)):
                info = track
        if not exact_name and (info is None or int(info["listeners"]) < 1000):
            r = get_json(f"{api}&method=track.search&limit=5&track={q(clean_title(title) + ' ' + artist)}")
            hits = r.get("results", {}).get("trackmatches", {}).get("track", [])
            # Only a hit whose title is the one in the file name (or holds it) counts.
            norm = lambda s: re.sub(r"[^a-z0-9]+", "", s.lower())
            want = {norm(clean_title(title)), norm(clean_title(artist))} - {""}
            hits = [h for h in hits if any(w in norm(h["name"]) for w in want)]
            if hits:
                best = max(hits, key=lambda h: int(h.get("listeners", 0)))
                if int(best.get("listeners", 0)) > int((info or {}).get("listeners", 0)):
                    r = get_json(f"{api}&method=track.getInfo&artist={q(best['artist'])}&track={q(best['name'])}")
                    info = r.get("track") or info
        tags = []
        if info:
            tags = [t["name"].lower() for t in info.get("toptags", {}).get("tag", [])]
            if not tags and not exact_name:  # an exact correction may share its artist name with another act
                r = get_json(f"{api}&method=artist.getTopTags&artist={q(info['artist']['name'])}")
                tags = [t["name"].lower() for t in r.get("toptags", {}).get("tag", [])[:8]]
        if exact_name and info is None:
            # Leave the cache untouched so a failed exact lookup can be retried on the next run.
            exact_misses[file] = {"artist": artist, "title": title, "listeners": None, "playcount": None,
                           "tags": [], "searched": list(exact_name)}
            print(f"{file}: no exact Last.fm match")
            continue
        cache[file] = {"artist": info and info["artist"]["name"], "title": info and info["name"],
                       "listeners": info and int(info["listeners"]), "playcount": info and int(info["playcount"]),
                       "tags": tags, "searched": [artist, title]}
        print(f"{file}: {cache[file]['listeners']} {tags[:4]}")
        save()
        time.sleep(0.2)
    return {**cache, **exact_misses}


# --- dances -----------------------------------------------------------------

def read_umac(path):
    b = path.read_bytes()
    n = struct.unpack("<I", b[4:8])[0]
    header = json.loads(b[8:8 + n])
    data = np.frombuffer(b[8 + n:], dtype="<f4")
    tracks = {}
    for t in header["tracks"]:
        tracks[(t["bone"], t["path"])] = data[t["offset"]:t["offset"] + t["count"] * t["size"]].reshape(t["count"], t["size"])
    return header, tracks


def loop_period(y, fps):
    """Strongest repeat period (frames) of a looping signal, from its circular autocorrelation:
    the first lag whose correlation is a clear peak. Returns (period, strength 0-1)."""
    y = y[:-1] if len(y) > 2 and abs(y[0] - y[-1]) < 1e-4 else y  # the last frame repeats the first
    y = y - y.mean()
    n = len(y)
    if n < 4 or not y.any():
        return n, 0.0
    f = np.fft.rfft(y)
    ac = np.fft.irfft(f * np.conj(f), n)
    ac /= ac[0]
    # A loop holds a whole number k of bounces, so the candidates are n/k frames. A real period
    # shows as a peak the correlation climbs back to after dipping below zero in between (a
    # smooth curve correlates well with itself at any short lag, which is not a bounce).
    # Take the most bounces whose peak is nearly as strong as the best one.
    at = lambda lag: np.interp(lag, np.arange(n + 1), np.append(ac, ac[0]))
    cands = []
    for k in range(2, n // 4 + 1):
        lag = n / k
        if at(lag) > 0.3 and ac[1:int(lag)].min() < 0:
            cands.append((k, float(at(lag))))
    if not cands:
        return n, 1.0  # one bounce per loop
    best = max(c for _, c in cands)
    k, c = max((k, c) for k, c in cands if c >= best - 0.1)
    return n / k, c


def dances_data():
    out = {}
    for i, name in enumerate(dances()):
        header, tr = read_umac(SITE / "anims" / f"{name}.umac")
        fps, frames = header["fps"], round(header["duration"] * header["fps"]) + 1
        hip = tr.get(("Hip", "position"))
        y = hip[:, 1] if hip is not None and len(hip) > 1 else np.zeros(frames)
        period, strength = loop_period(y, fps)
        loop_s = header["duration"]
        bounces = round((frames - 1) / period)
        def swing(bone):
            q = tr.get((bone, "quaternion"))
            if q is None or len(q) < 2:
                return 0.0
            d = np.abs(np.einsum("ij,j->i", q, q[0]))  # angle from the first pose
            return float(np.degrees(2 * np.arccos(np.clip(d, 0, 1))).max())
        out[name] = {
            "label": f"Dance {i + 1}", "loop_s": round(loop_s, 3), "bounces": bounces,
            "hip_period_s": round(loop_s / bounces, 3), "hip_bpm": round(60 * bounces / loop_s, 1),
            "periodicity": round(strength, 2), "bounce_cm": round(float(np.ptp(y)) * 100, 2),
            "arm_swing": round(max(swing("Shoulder_L"), swing("Arm_L"), swing("Elbow_L"), swing("Shoulder_R"), swing("Arm_R")), 1),
            "head_swing": round(max(swing("Head"), swing("Neck")), 1),
            "body_swing": round(max(swing("Hip"), swing("Waist"), swing("Chest")), 1),
        }
        print(name, out[name])
    return out


# --- bpm --------------------------------------------------------------------

def bpm():
    import librosa
    cache, save = cached("bpm")
    for file in songs():
        if file in cache:
            continue
        y, sr = librosa.load(SITE / "music" / file, sr=22050, mono=True)
        hop = 512
        env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
        tempo, beats = librosa.beat.beat_track(onset_envelope=env, sr=sr, hop_length=hop, units="time")
        tempo = float(np.atleast_1d(tempo)[0])
        # The tracker's tempo comes in steps of one onset frame of lag (~2 BPM at 120); a line
        # through the beat times is finer, when it agrees.
        if len(beats) > 8:
            fit = 60 / np.polyfit(np.arange(len(beats)), beats, 1)[0]
            if abs(np.log2(fit / tempo)) < 0.05:
                tempo = float(fit)
        # Tempo curve over 4 s windows: a song that keeps one tempo agrees with itself.
        local = librosa.feature.tempo(onset_envelope=env, sr=sr, hop_length=hop, aggregate=None)
        # Confidence: autocorrelation of the onset envelope at the beat period against its
        # spread, and how evenly the tracked beats fall.
        ac = librosa.autocorrelate(env - env.mean())
        ac /= ac[0]
        lag = 60 / tempo * sr / hop
        peak = float(max(ac[int(lag)], ac[min(int(lag) + 1, len(ac) - 1)]))
        ibi = np.diff(beats)
        evenness = float(1 - np.std(ibi) / np.mean(ibi)) if len(ibi) > 4 else 0.0
        steady = float(np.mean(np.abs(np.log2(local / tempo)) < 0.05))
        # The tempo curve's runner-up, a half/double/3:2 confusion candidate.
        second = None
        tg = librosa.feature.tempogram(onset_envelope=env, sr=sr, hop_length=hop).mean(axis=1)
        freqs = librosa.tempo_frequencies(len(tg), sr=sr, hop_length=hop)
        ok = (freqs > 50) & (freqs < 220)
        order = np.argsort(tg[ok])[::-1]
        for k in order:
            f = freqs[ok][k]
            if abs(np.log2(f / tempo)) > 0.08:
                second = round(float(f), 1)
                break
        cache[file] = {"bpm": round(tempo, 1), "peak": round(peak, 3), "evenness": round(evenness, 3),
                       "steady": round(steady, 3), "alt_bpm": second, "seconds": round(len(y) / sr, 1)}
        print(f"{file}: {cache[file]}")
        save()
    return cache


def main():
    sys.stdout.reconfigure(encoding="utf-8")  # song names carry emoji
    steps = sys.argv[1:] or ["danbooru", "lastfm", "dances", "bpm"]
    data = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    # Entries for content no longer on the site are kept as they are (retired content is still scored).
    keep = lambda key, current: {k: v for k, v in data.get(key, {}).items() if k not in current}
    if "danbooru" in steps:
        db = danbooru()
        data["charas"] = {**keep("charas", charas()),
                          **{cid: {"name": v["name"], "tag": v["tag"], "posts": v["posts"],
                                   "outfits": [m.split(" - ", 1)[1] for m in models() if m.split(" ")[0] == cid]}
                             for cid, v in db.items() if cid in charas()}}
    if "lastfm" in steps:
        fm = lastfm()
        data["songs"] = {**keep("songs", set(songs())),
                         **{f: {**data.get("songs", {}).get(f, {}), "lastfm": fm.get(f)} for f in songs()}}
    if "dances" in steps:
        d = dances_data()
        for name in d:
            d[name]["styles"] = OVERRIDES["dance_styles"].get(name, [])
            d[name]["looks"] = OVERRIDES["dance_looks"].get(name)
            if name in OVERRIDES.get("dance_bpm", {}):
                d[name]["hip_bpm"] = OVERRIDES["dance_bpm"][name]
        data["dances"] = {**keep("dances", d), **d}
    if "bpm" in steps:
        b = bpm()
        data["songs"] = {**keep("songs", set(songs())),
                         **{f: {**data.get("songs", {}).get(f, {}), "audio": b.get(f)} for f in songs()}}
    data["_about"] = "Ingredients of the daily-roll score, made by tools/score_data.py; scored by tools/score.py."
    OUT.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    print("->", OUT)


if __name__ == "__main__":
    main()
