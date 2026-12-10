"""Release years (Deezer) and artist countries (MusicBrainz) for the song picker filters.

Cached in tools/score-cache/facets.json and only fetched once per song / artist. song_facets.py reads it.
    tools/.venv/Scripts/python tools/song_years.py
"""
import json, re, time, urllib.parse, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "tools/score-cache/facets.json"
cache = json.loads(CACHE.read_text(encoding="utf8")) if CACHE.exists() else {"years": {}, "countries": {}}
table = json.loads((ROOT / "site/score-table.json").read_text(encoding="utf8"))
UA = {"User-Agent": "umadle-song-facets/1.0 (song picker filters)"}

def get(url):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as r:
                return json.loads(r.read().decode("utf8"))
        except Exception as e:
            time.sleep(2 + attempt * 3)
    return None

def save():
    CACHE.write_text(json.dumps(cache, ensure_ascii=False, indent=0), encoding="utf8")

songs = [s for s in table["songs"] if (ROOT / "site/music" / s).exists()]
todo = [s for s in songs if s not in cache["years"]]
print(len(todo), "songs need a year", flush=True)
for n, song in enumerate(todo):
    fm = table["songs"][song].get("fm") or song[:-4].split(" - ", 1)
    artist, title = (fm + [""])[:2] if len(fm) >= 2 else ("", song[:-4])
    title = re.sub(r"\s*[\(\[].*?[\)\]]", "", title)
    q = f'artist:"{artist}" track:"{title}"' if artist else title
    res = get("https://api.deezer.com/search?" + urllib.parse.urlencode({"q": q, "limit": 5}))
    year = None
    if res and res.get("data"):
        years = []
        for hit in res["data"][:5]:
            alb = get(f"https://api.deezer.com/album/{hit['album']['id']}")
            if alb and alb.get("release_date", "")[:4].isdigit():
                years.append(int(alb["release_date"][:4]))
            time.sleep(0.12)
            if len(years) >= 2:
                break
        year = min(years) if years else None
    cache["years"][song] = year
    time.sleep(0.12)
    if n % 50 == 0:
        save(); print(n, song, year, flush=True)
save()

artists = sorted({(table["songs"][s].get("fm") or [s.split(" - ")[0]])[0] for s in songs})
todo = [a for a in artists if a not in cache["countries"]]
print(len(todo), "artists need a country", flush=True)
for n, a in enumerate(todo):
    res = get("https://musicbrainz.org/ws/2/artist/?" + urllib.parse.urlencode({"query": f'artist:"{a}"', "fmt": "json", "limit": 1}))
    c = None
    if res and res.get("artists"):
        hit = res["artists"][0]
        if hit.get("score", 0) >= 90:
            c = hit.get("country") or (hit.get("area") or {}).get("iso-3166-1-codes", [None])[0]
    cache["countries"][a] = c
    time.sleep(1.1)
    if n % 50 == 0:
        save(); print(n, a, c, flush=True)
save()
print("done", flush=True)
