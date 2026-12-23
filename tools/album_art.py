"""Fetches each song's album cover for the jukebox's jacket panel.

    tools/.venv/Scripts/python tools/album_art.py [--redo SONG ...]
    tools/.venv/Scripts/python tools/album_art.py --thumbs     # only (re)make the picker thumbnails
        -> site/art/<song file without extension>.jpg   (256x256, what the page loads)
           site/thumbs/songs/<same>.webp                 (112x112, free mode's song picker)
           tools/album-art.json                          (where each cover came from, for review)

Searches Deezer (public API, no key) for the song's artist and title, as Last.fm knows them
(tools/score-cache/lastfm.json) or else split from the file name, and takes the best match's
album cover; iTunes Search is the fallback. A song already in site/art is skipped, so a rerun
only fetches new songs; --redo fetches the named ones again (or delete their jpg).

Hand corrections live in album-art-overrides.json beside this script, song file -> either an
image URL to use instead, or null for no cover (the jukebox keeps its own crest). Songs with no
confident match are left without a cover and listed at the end, to check and override.
"""
import io
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from difflib import SequenceMatcher
from pathlib import Path

from PIL import Image

from score_data import AUDIO_EXT, CACHE, SITE, clean_title, split_song

OUT = SITE / "art"
LOG = Path(__file__).with_name("album-art.json")
OVERRIDES_PATH = Path(__file__).with_name("album-art-overrides.json")
SIZE = 256  # the game's jacket texture is 256 square
UA = "uma3d-art/0.1 (umadle.me)"


def get(url, tries=4):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30) as r:
                return r.read()
        except Exception as e:
            if k == tries - 1:
                raise
            print(f"  retry {url[:80]}: {e}")
            time.sleep(2 ** k)


def norm(s):
    """Lowercase letters and digits only, for comparing names across services."""
    s = s.lower().replace("$", "s").replace("&", "and")
    return re.sub(r"[^\w]+", "", s)


def similar(a, b, loose=False):
    """0-1; `loose` counts one name inside the other as a match (an artist with features added)."""
    a, b = norm(a), norm(b)
    if not a or not b:
        return 0.0
    if loose and (a in b or b in a):
        return 1.0
    return SequenceMatcher(None, a, b).ratio()


# Album titles of compilations and the like, whose cover isn't the song's own. (Not soundtracks:
# for game music that's the real album.)
COMPILATION = re.compile(r"\b(hits|best of|greatest|now that|compilation|collection|anthems|classics|essential|"
                         r"playlist|workout|fit with|radio|karaoke|tribute|various|mix(?:ed)? by|\d0s)\b", re.I)
# Other takes on a song (in its title or its album's), which come with their own cover.
VARIANT = re.compile(r"\b(remix(es)?|mixes|club mix|live|instrumental|acoustic|sped up|slowed|cover|karaoke|"
                     r"rework|re-?recorded|symphonies|shanty|20\d\d)\b", re.I)


def is_compilation(album, title):
    return bool(COMPILATION.search(album)) and not COMPILATION.search(title)


def best(candidates, artist, title):
    """The candidate (artist, title, album, cover url) that best matches, as (score, candidate),
    or None. The title counts double, and a compilation or a variant (a remix, a live take) loses
    to the song's own album."""
    scored = []
    for i, (a, t, album, url) in enumerate(candidates):
        sa = similar(artist, a, loose=True) if artist else 0.7
        st = similar(clean_title(title), clean_title(t))
        if sa >= 0.6 and st >= 0.75:
            score = sa + 2 * st - i * 0.005  # ties go to the more popular
            score -= 0.4 * is_compilation(album, title)
            score -= 0.6 * (bool(VARIANT.search(f"{t} {album}")) and not VARIANT.search(title))
            score += 0.1 * (norm(clean_title(album)) == norm(clean_title(t)))  # the single
            scored.append((score, (a, t, album, url)))
    return max(scored) if scored else None


def deezer(artist, title):
    q = urllib.parse.quote(f"{artist} {clean_title(title)}".strip())
    data = json.loads(get(f"https://api.deezer.com/search?q={q}&limit=25"))
    return best([(d["artist"]["name"], d["title"], d["album"]["title"], d["album"]["cover_big"])
                 for d in data.get("data", []) if d["album"].get("cover_big")], artist, title)


def itunes(artist, title):
    q = urllib.parse.quote(f"{artist} {clean_title(title)}".strip())
    data = json.loads(get(f"https://itunes.apple.com/search?term={q}&entity=song&limit=10"))
    time.sleep(3)  # iTunes allows about 20 searches a minute
    # A compilation's album artist is "Various Artists"; say so in the album for is_compilation.
    return best([(d["artistName"], d["trackName"],
                  d["collectionName"] + (" (various)" if d.get("collectionArtistName") == "Various Artists" else ""),
                  d["artworkUrl100"].replace("100x100bb", "600x600bb"))
                 for d in data.get("results", []) if d.get("artworkUrl100")], artist, title)


THUMBS = SITE / "thumbs" / "songs"
THUMB = 112  # the song picker's tiles: a few KB each, where the covers are ~20


def save_cover(url, path):
    im = Image.open(io.BytesIO(get(url))).convert("RGB")
    im.resize((SIZE, SIZE), Image.LANCZOS).save(path, quality=88)
    save_thumb(path)


def save_thumb(cover):
    THUMBS.mkdir(parents=True, exist_ok=True)
    Image.open(cover).convert("RGB").resize((THUMB, THUMB), Image.LANCZOS).save(THUMBS / (cover.stem + ".webp"), quality=80)


def thumbs():
    """Every cover's picker thumbnail, made if missing (or older than its cover); stray ones go."""
    covers = {p.stem: p for p in OUT.glob("*.jpg")}
    for stem, p in covers.items():
        t = THUMBS / (stem + ".webp")
        if not t.exists() or t.stat().st_mtime < p.stat().st_mtime: save_thumb(p)
    for t in THUMBS.glob("*.webp") if THUMBS.exists() else []:
        if t.stem not in covers: t.unlink()


def main():
    redo = set(sys.argv[sys.argv.index("--redo") + 1:]) if "--redo" in sys.argv else set()
    overrides = json.loads(OVERRIDES_PATH.read_text(encoding="utf-8")) if OVERRIDES_PATH.exists() else {}
    lastfm = json.loads((CACHE / "lastfm.json").read_text(encoding="utf-8")) if (CACHE / "lastfm.json").exists() else {}
    log = json.loads(LOG.read_text(encoding="utf-8")) if LOG.exists() else {}
    OUT.mkdir(exist_ok=True)

    songs = sorted(p.name for p in (SITE / "music").iterdir() if p.suffix.lower() in AUDIO_EXT)
    missed = []
    for song in songs:
        path = OUT / (song.rsplit(".", 1)[0] + ".jpg")
        if song in overrides:
            if overrides[song] is None:
                path.unlink(missing_ok=True)
                log[song] = {"source": "override: none"}
            elif song in redo or not path.exists() or log.get(song, {}).get("url") != overrides[song]:
                save_cover(overrides[song], path)
                log[song] = {"source": "override", "url": overrides[song]}
            continue
        if path.exists() and song not in redo:
            continue
        info = lastfm.get(song, {})
        names = [(info["artist"], info["title"])] if info.get("title") else []
        names += [n for n in [split_song(song)] if n not in names]
        # Deezer first; iTunes (slower) too when it has nothing, or only a compilation's cover.
        found = None
        for source, search in (("deezer", deezer), ("itunes", itunes)):
            if found and not is_compilation(found[1][2], names[0][1]):
                break
            for artist, title in names:
                try:
                    match = search(artist, title)
                except Exception as e:
                    print(f"  {source} failed for {song}: {e}")
                    continue
                if match and (not found or match[0] > found[0]):
                    found = (match[0], match[1], source)
        if not found:
            if path.exists():  # a --redo that found nothing this time keeps the cover it had
                print(f"no match  {song} (kept its cover)")
                continue
            missed.append(song)
            log[song] = {"source": None, "searched": names}
            print(f"no match  {song}")
            continue
        _, (a, t, album, url), source = found
        save_cover(url, path)
        log[song] = {"source": source, "artist": a, "title": t, "album": album, "url": url}
        print(f"{source:7}   {song}  ->  {a} - {album}")
        LOG.write_text(json.dumps(log, indent=1, ensure_ascii=False), encoding="utf-8")

    # Covers of songs that were removed.
    keep = {s.rsplit(".", 1)[0] + ".jpg" for s in songs}
    for p in OUT.glob("*.jpg"):
        if p.name not in keep:
            p.unlink()
    log = {s: log[s] for s in songs if s in log}
    LOG.write_text(json.dumps(log, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"\n{len(list(OUT.glob('*.jpg')))}/{len(songs)} songs have a cover -> site/art/")
    if missed:
        print(f"{len(missed)} without a match (add them to {OVERRIDES_PATH.name}):")
        for s in missed:
            print("  " + s)


if __name__ == "__main__":
    if sys.argv[1:] == ["--thumbs"]: thumbs()
    else:
        main()
        thumbs()
