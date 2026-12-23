"""Song picker filters: site/song-facets.json, {"song file": [genre, decade, region]} ("" when unknown).

genre is score-table's genre (the scoring's own bucket); decade and region come from the song's
Last.fm tags (tools/score-cache/lastfm.json), so they are only as good as those tags. Re-run after
adding songs (after score_data.py):  tools/.venv/Scripts/python tools/song_facets.py
"""
import json, re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
table = json.loads((ROOT / "site/score-table.json").read_text(encoding="utf8"))
lastfm = json.loads((ROOT / "tools/score-cache/lastfm.json").read_text(encoding="utf8"))
music = {p.name for p in (ROOT / "site/music").glob("*.mp3")}

DECADES = {"50s": "50s", "1950s": "50s", "60s": "60s", "1960s": "60s", "70s": "70s", "1970s": "70s", "80s": "80s", "1980s": "80s",
           "90s": "90s", "1990s": "90s", "00s": "2000s", "2000s": "2000s", "10s": "2010s", "2010s": "2010s", "20s": "2020s", "2020s": "2020s"}
REGIONS = [  # first match wins, so the more specific scenes come first
    ("Japan", {"japanese", "j-pop", "jpop", "j-rock", "jrock", "japan", "anime", "vocaloid", "city pop", "visual kei", "enka", "j-rap", "anisong"}),
    ("Korea", {"korean", "k-pop", "kpop", "k-rap", "korea", "k-hip-hop", "k-indie"}),
    ("China", {"chinese", "c-pop", "cpop", "mandopop", "cantopop", "china", "taiwanese", "taiwan", "hong kong"}),
    ("Philippines", {"opm", "filipino", "philippines", "pinoy", "tagalog"}),
    ("Indonesia", {"indonesian", "indonesia"}),
    ("Latin", {"latin", "spanish", "reggaeton", "latin pop", "mexico", "mexican", "argentina", "argentinian", "puerto rico", "colombia",
               "colombian", "brazil", "brazilian", "rock en espanol", "cumbia", "salsa", "bachata", "chile", "chilean", "funk carioca", "spain"}),
    ("Russia", {"russian", "russia", "russian rock", "ukrainian", "soviet"}),
    ("France", {"french", "france", "chanson"}),
    ("Germany", {"german", "germany", "deutsch", "deutschrap", "austrian"}),
    ("Italy", {"italian", "italy"}),
    ("Nordic", {"swedish", "sweden", "norwegian", "norway", "finnish", "finland", "danish", "denmark", "icelandic"}),
    ("UK", {"british", "uk", "english", "scottish", "irish", "britpop", "uk garage", "grime", "england"}),
    ("Canada", {"canadian", "canada"}),
    ("Australia", {"australian", "australia", "new zealand"}),
    ("US", {"american", "usa", "united states", "us", "west coast", "east coast", "dirty south", "southern rap"}),
]

def decade_of(tags):
    return next((DECADES[t] for t in tags if t in DECADES), "")

def region_of(tags):
    s = set(tags)
    for name, keys in REGIONS:
        if s & keys:
            return name
    return ""

facets = ROOT / "tools/score-cache/facets.json"
facets = json.loads(facets.read_text(encoding="utf8")) if facets.exists() else {"years": {}, "countries": {}}
COUNTRY = {"JP": "Japan", "KR": "Korea", "CN": "China", "TW": "China", "HK": "China", "PH": "Philippines", "ID": "Indonesia",
           "MX": "Latin", "AR": "Latin", "CO": "Latin", "PR": "Latin", "CL": "Latin", "BR": "Latin", "ES": "Latin", "PE": "Latin",
           "VE": "Latin", "DO": "Latin", "CU": "Latin", "RU": "Russia", "UA": "Russia", "BY": "Russia", "FR": "France", "BE": "France",
           "DE": "Germany", "AT": "Germany", "IT": "Italy", "SE": "Nordic", "NO": "Nordic", "FI": "Nordic", "DK": "Nordic", "IS": "Nordic",
           "GB": "UK", "IE": "UK", "CA": "Canada", "AU": "Australia", "NZ": "Australia", "US": "US"}

def year_decade(y):
    if not y or y < 1950 or y > 2030:
        return ""
    d = y // 10 * 10
    return f"{d % 100:02d}s" if d < 2000 else f"{d}s"

out = {}
for song, row in table["songs"].items():
    if song not in music:
        continue
    tags = [(t if isinstance(t, str) else t[0]).lower() for t in (lastfm.get(song, {}).get("tags") or [])]
    artist = (row.get("fm") or [song.split(" - ")[0]])[0]
    decade = year_decade(facets["years"].get(song)) or decade_of(tags)
    region = region_of(tags) or COUNTRY.get(facets["countries"].get(artist) or "", "")
    out[song] = [row.get("genre") or "", decade, region]
(ROOT / "site/song-facets.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
from collections import Counter
print(len(out), "songs;", Counter(v[1] for v in out.values()).most_common(), Counter(v[2] for v in out.values()).most_common())
