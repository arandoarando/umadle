"""Scores every possible daily roll (outfit x dance x song) from site/score-data.json.

    tools/.venv/Scripts/python tools/score.py
        -> site/score-table.json  (what the page needs: points per outfit, per song and per
                                   dance x song, and the percentile lookup for "Top X%")
           score-report.md         (top/bottom rolls, distribution, dances, doubtful data)

The page scores a roll as outfits[outfit] + songs[song].song + .style[dance] + .tempo[dance] + the
persona points (personas/personaPts, below), whole points, then looks the score up in `above`.

A roll's score, 0-1000, is a weighted sum of five terms, each 0-1 (WEIGHTS below):
- uma:   fan art post count on Danbooru, log-scaled over UMA_POSTS, plus a bonus for an outfit
         other than the school uniform.
- song:  how much the song is loved, more than how widely it's heard: 60% replay rate (Last.fm
         plays per listener, log-scaled over REPLAY_RANGE) and
         40% popularity (listeners, log-scaled from POPULAR_FLOOR up to POPULAR_CAP, where it
         stops counting). Below the floor, a song's replay rate rests on too few listeners to
         trust, so the term fades toward OBSCURE_SONG by 1k listeners.
- combo: how well the dance's style tags suit the song's genre (COMBO table); a dance with several
         tags counts the one that suits the song best most (STYLE_BEST).
- bpm:   how close the song's tempo is to the dance's hip bounce, counting half and double
         (and, a little less, 3:2, triple, quarter and quadruple) tempo as matches.
- persona: whether the dance suits the uma's personality: her first personality tag among the
         dance's style tags, else her second, else a style close to one of hers (PERSONA_NEAR),
         else none (PERSONA_FIT).

Each term then goes through an S-curve (TERM_CURVE) centred on its typical value (TERM_CENTRE),
which pushes good and bad matches apart. Four added terms otherwise cancel out and every roll
lands near 500. The curve is per term, so a roll's four parts still add up to its score.

The daily roll picks a character uniformly, then one of her own outfits (none of SHARED_OUTFIT), then a dance (each original one
ORIGINAL_WEIGHT× as likely as each Fortnite one, fn_*; none of NOT_DAILY) and a song uniformly,
so a roll's probability is 1/charas * 1/her own outfits * p(dance) * 1/songs. The percentile table is
weighted by that, not by counting rolls.

Scores stay put. Every scale is fixed here, never taken from the current set of songs or
characters, so adding a song leaves every other roll's score as it was; and a rerun refuses
to change a score already published under the same VERSION (score-table.json is checked
against the last one). Changing weights, scales or an item's data means bumping VERSION; the
old table is kept in tools/score-history/. Only "Top X%" moves as the pool grows.

Retired content stays in the table. An outfit, dance or song that was in the published table but
has left the site is scored like everything else (so a rebalance rescores it too), listed under
"retired", and given no chance of being rolled, so it's left out of the "Top X%" table. Saved
rolls that used it can still be scored (the page's history). Its
ingredients come from score-data.json, which score_data.py keeps for content that has left.
"""
import json
import math
import re
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
HISTORY = Path(__file__).with_name("score-history")
OVERRIDES = json.loads(Path(__file__).with_name("score-overrides.json").read_text(encoding="utf-8"))

VERSION = 16              # v16: persona gives part credit for a close style (PERSONA_NEAR), 12 calm umas gain a second tag (bug #713).
# v15: dance_bpm for 39 fn_ dances read as one bounce a loop (2-49 BPM, bug #679).
# v14: loop_bpm.py --recheck fixed 726 tempos (mostly 2:3) and 448 beat counts.
# v13: BPMs for the 727 songs the detector was unsure of (tools/loop_bpm.py).
# v12: persona term (the dance suits her personality, tools/personality.json).
WEIGHTS = {"uma": 128, "song": 198, "combo": 307, "bpm": 287, "persona": 80}  # sums to the 1000 maximum (v12: persona from the other four)
# S-curve steepness per term (1 = off), in logit space around TERM_CENTRE. The song term gets a softer
# one: a low song term is mostly a hit with a low Last.fm replay rate, not a bad roll.
TERM_CURVE = {"uma": 3.0, "song": 1.5, "combo": 3.0, "bpm": 3.0}
TERM_CENTRE = {"uma": .51, "song": .53, "combo": .62, "bpm": .43}  # each term's v5 mean, which maps to 0.5
UMA_POSTS = (150, 15_000)  # Danbooru posts at the uma term's 0 and 1 (log scale; clipped)
REPLAY_RANGE = (4.0, 15.0) # Last.fm plays per listener at the replay part's 0 and 1 (log; clipped)
OUTFIT_BONUS = 0.15        # of the uma term, for a non-uniform outfit
SONG_MIX = {"replay": 0.6, "popularity": 0.4}
POPULAR_FLOOR = 20_000     # listeners: below this the song term fades out...
OBSCURE_FLOOR = 1_000      # ...down to OBSCURE_SONG at this many
POPULAR_CAP = 1_000_000    # listeners: more than this counts no further
OBSCURE_SONG = 0.15        # song term for a song almost nobody has played
UNKNOWN_SONG = 0.25        # song term when Last.fm doesn't know it
BPM_SIGMA = 0.15           # log2 tempo distance at which the match falls to 1/e (~11%)
# Dances whose tempo match is more forgiving: BPM_SIGMA times this. Headbanging works at almost any tempo.
DANCE_BPM_LENIENCY = {"anm_min_eve_type00_music03_loop": 1.3}
# Song tempo multiples a dance can bounce to, and how good each is. 3:2 and triple time count a
# little too: several dances bounce slowly (54-66 BPM), and an exact or doubled match is rare.
TEMPO_MULTIPLES = {1: 1.0, 0.5: 0.9, 2: 0.9, 1.5: 0.75, 2 / 3: 0.75, 0.25: 0.7, 4: 0.7, 3: 0.65, 1 / 3: 0.65}
ORIGINAL_WEIGHT = 1.5     # each original dance is 1.5× as likely as each Fortnite dance (index.html's ORIGINAL_WEIGHT)
NOT_DAILY = {"fn_breakin_loop", "fn_breakneck_loop", "fn_the_worm_loop"}  # never the daily roll's dance (index.html's NOT_DAILY): no chance, like retired
# Shared outfits are never the daily roll's (index.html's outfitKind/dailyOutfits, sync.php's SHARED_OUTFIT):
# no chance, like retired. An uma with none of her own keeps all hers.
SHARED_OUTFIT = re.compile(r"^(Tracen Academy Uniform|Gym Uniform|Winter Coat|Tracksuit|Swimsuit$|School Swimsuit$|Hot Springs Yukata$|Formal Attire|Starting Future|"
                           r"\d\.5th Anniversary Outfit|Snowy Integrity|Yukata Backup Dancer|Jinbei Backup Dancer|Tracen-ken|"
                           r"Glorious Azure|New Stars Rose|Road of Radiance|Gate of Infinity|Trailblazer Bash!)")
LOW_CONFIDENCE = {"peak": 0.25, "steady": 0.5, "evenness": 0.9}  # below any: flag for checking

# Song genre families, from Last.fm tags (first matching pattern wins per tag).
GENRES = [
    ("metal", r"metal|metalcore|djent|nu metal|thrash|deathcore|grindcore"),
    ("punk", r"punk|hardcore|emo|screamo|post-hardcore"),
    ("rock", r"rock|grunge|garage|alternative|indie rock|britpop|guitar"),
    ("idol", r"j-pop|jpop|k-pop|kpop|idol|anime|vocaloid|japanese|city pop|j-rock|game|soundtrack|ost"),
    ("hiphop", r"hip.?hop|rap|trap|drill|grime|phonk|g-funk|crunk|gangsta|hyphy"),
    ("edm", r"electro|edm|house|techno|trance|dance|eurodance|dubstep|drum and bass|dnb|club|eurobeat|hardstyle|electronic|synth|italo|bass"),
    ("funk", r"funk|disco|soul|r&b|rnb|motown|groove|boogie|new jack"),
    ("pop", r"pop|dance-pop|teen|boy band|girl group|80s|90s|00s"),
    ("chill", r"chill|ambient|lo-?fi|acoustic|ballad|folk|singer-songwriter|jazz|classical|piano|slow|downtempo|sad|mellow|dream pop|shoegaze"),
]
FAMILIES = [g for g, _ in GENRES]
# Dance style x genre family, 0-1 (0.5 neutral). Rows: the style tags of score-overrides.json.
COMBO = {  #       metal punk rock idol hiphop edm funk pop chill
    "headbang": [1.00, .90, .85, .35, .40, .55, .25, .30, .05],
    "hype":     [.55, .70, .65, .80, .75, .95, .65, .75, .10],
    "groove":   [.15, .25, .45, .55, .90, .75, 1.00, .65, .40],
    "idol":     [.15, .30, .40, 1.00, .40, .65, .60, .85, .30],
    "cute":     [.05, .20, .30, .95, .30, .55, .50, .80, .55],
    "calm":     [.05, .10, .35, .45, .50, .30, .55, .50, .95],
    "swagger":  [.20, .30, .40, .40, 1.00, .65, .85, .55, .35],
    "retro":    [.15, .30, .60, .55, .45, .70, 1.00, .80, .40],
    "rave":     [.45, .55, .40, .65, .60, 1.00, .55, .70, .05],
    "goofy":    [.60, .65, .55, .70, .65, .70, .65, .70, .30],
    "sassy":    [.10, .25, .35, .75, .80, .70, .90, .95, .30],
    "bouncy":   [.55, .85, .55, .80, .60, .90, .55, .80, .10],
}
STYLE_BEST = 0.6  # a dance's fit to a song: this much its best-fitting tag, the rest the mean of its tags
# Persona: each uma's personality as 1-2 dance style tags (tools/personality.json, from the game's own
# profile text). The term is PERSONA_FIT[0] when the dance has her first tag,
# [1] when it has her second, [2] when it has a style close to either of hers (PERSONA_NEAR), else [3].
# No S-curve: whole points straight from these, so the page and share.php apply the same rule from the
# table's personas + personaPts + personaNear.
PERSONA = {k: v for k, v in json.loads(Path(__file__).with_name("personality.json").read_text(encoding="utf-8")).items()
           if not k.startswith("_")}
PERSONA_FIT = (1.0, 0.85, 0.7, 0.4)
# Styles close enough to a personality for part credit (both ways). Mostly the pairs whose COMBO rows
# correlate >= .8 (they suit the same music), plus hype-headbang and calm-groove (laid-back). v16, bug #713:
# with only exact tags, 61% of rolls got the floor (35% of umas are calm first, 13% of dances calm).
PERSONA_NEAR = ["hype-goofy", "hype-rave", "hype-bouncy", "hype-headbang", "goofy-bouncy", "goofy-rave", "rave-bouncy",
                "idol-cute", "idol-sassy", "groove-swagger", "groove-sassy", "groove-retro", "swagger-sassy", "retro-sassy",
                "calm-groove"]
NEAR = {}
for _pair in PERSONA_NEAR:
    _a, _b = _pair.split("-")
    NEAR.setdefault(_a, set()).add(_b)
    NEAR.setdefault(_b, set()).add(_a)


def load():
    data = json.loads((SITE / "score-data.json").read_text(encoding="utf-8"))
    models = json.loads((SITE / "models" / "index.json").read_text(encoding="utf-8"))
    songs = sorted(p.name for p in (SITE / "music").iterdir() if p.suffix.lower() in AUDIO_EXT)  # as build.mjs
    dances = [a for a in json.loads((SITE / "anims" / "index.json").read_text(encoding="utf-8")) if a.endswith("_loop")]
    return data, models, dances, songs


AUDIO_EXT = {".mp3", ".ogg", ".wav", ".m4a", ".flac", ".opus", ".aac"}


def uniform(model):
    return "Tracen Academy Uniform" in model


# --- terms ------------------------------------------------------------------

def uma_terms(data, models):
    posts = {cid: c["posts"] for cid, c in data["charas"].items() if c["posts"]}
    lo, hi = map(math.log10, UMA_POSTS)
    mid = (lo + hi) / 2  # a character without data scores as an average one
    out = []
    for m in models:
        p = posts.get(m.split(" ")[0])
        x = min(1, max(0, ((math.log10(p) if p else mid) - lo) / (hi - lo)))
        out.append((1 - OUTFIT_BONUS) * x + (0 if uniform(m) else OUTFIT_BONUS))
    return np.array(out)


def song_info(data, songs):
    """Per song: listeners, genre family weights, tempo, alternative tempo, confidence notes."""
    out = []
    for f in songs:
        s = data.get("songs", {}).get(f, {})
        fm = s.get("lastfm") or {}
        audio = s.get("audio") or {}
        tags = OVERRIDES["genres"].get(f) or fm.get("tags") or []
        fam = np.zeros(len(FAMILIES))
        w = 1.0
        for t in tags[:6]:
            for i, (_, pat) in enumerate(GENRES):
                if re.search(pat, t):
                    fam[i] += w
                    w *= 0.7
                    break
        bpm = OVERRIDES["bpm"].get(f) or audio.get("bpm")
        doubts = [k for k, lim in LOW_CONFIDENCE.items() if audio and audio.get(k, 1) < lim]
        out.append({"file": f, "listeners": fm.get("listeners"), "playcount": fm.get("playcount"), "tags": tags[:5],
                    "families": fam / fam.sum() if fam.sum() else None,
                    "bpm": bpm, "alt_bpm": None if f in OVERRIDES["bpm"] else audio.get("alt_bpm"),
                    "bpm_doubts": [] if f in OVERRIDES["bpm"] else doubts, "matched": fm.get("artist") and f"{fm['artist']} - {fm['title']}",
                    # lastfm_wrong: a namesake by another artist; its page isn't linked.
                    "fm": [fm["artist"], fm["title"]] if fm.get("artist") and fm.get("title")
                          and f not in OVERRIDES.get("lastfm_wrong", []) else None})
    return out


def song_terms(info):
    """The song term per song, and its parts (replay, popularity, how far above the floor)."""
    ls = np.array([s["listeners"] or 0 for s in info], dtype=float)
    plays = np.array([s["playcount"] or 0 for s in info], dtype=float)
    ratio = np.log10(np.maximum(plays, 1) / np.maximum(ls, 1))
    lo, hi = map(math.log10, REPLAY_RANGE)
    replay = np.clip((ratio - lo) / (hi - lo), 0, 1)
    span = lambda x, a, b: np.clip((np.log10(np.maximum(x, 1)) - math.log10(a)) / (math.log10(b) - math.log10(a)), 0, 1)
    popularity = span(ls, POPULAR_FLOOR, POPULAR_CAP)
    trust = span(ls, OBSCURE_FLOOR, POPULAR_FLOOR)
    loved = SONG_MIX["replay"] * replay + SONG_MIX["popularity"] * popularity
    term = np.where(ls > 0, trust * loved + (1 - trust) * OBSCURE_SONG, UNKNOWN_SONG)
    return term, {"replay": replay, "popularity": popularity, "trust": trust}


def combo_terms(data, dances, info):
    """Style fit per dance x song, and which of the dance's tags fits the song best (for the page)."""
    out, best = np.zeros((len(dances), len(info))), np.zeros((len(dances), len(info)), dtype=int)
    for i, d in enumerate(dances):
        rows = np.array([COMBO[s] for s in data["dances"][d]["styles"]])  # tag x family
        for j, s in enumerate(info):
            if s["families"] is None:
                out[i, j] = 0.5
                continue
            fit = rows @ s["families"]  # each tag's fit to this song
            out[i, j] = float(STYLE_BEST * fit.max() + (1 - STYLE_BEST) * fit.mean())
            best[i, j] = int(fit.argmax())
    return out, best


def tempo_match(song_bpm, dance_bpm, sigma=BPM_SIGMA):
    best = 0.0
    for k, w in TEMPO_MULTIPLES.items():
        d = math.log2(song_bpm * k / dance_bpm)
        best = max(best, w * math.exp(-(d / sigma) ** 2))
    return best


def bpm_terms(data, dances, info):
    out = np.zeros((len(dances), len(info)))
    for i, d in enumerate(dances):
        db, sigma = data["dances"][d]["hip_bpm"], BPM_SIGMA * DANCE_BPM_LENIENCY.get(d, 1)
        for j, s in enumerate(info):
            if not s["bpm"]:
                out[i, j] = 0.3
                continue
            m = tempo_match(s["bpm"], db, sigma)
            if s["bpm_doubts"] and s["alt_bpm"]:  # the detector may have the wrong one
                m = max(m, 0.8 * tempo_match(s["alt_bpm"], db, sigma))
            out[i, j] = m
    return out


def curve(t, centre, steep):
    """S-curve a 0-1 term: centre maps to 0.5, and the rest is pushed toward 0 or 1 by steep."""
    t = np.clip(t, 1e-6, 1 - 1e-6)
    logit = np.log(t / (1 - t)) - math.log(centre / (1 - centre))
    return 1 / (1 + np.exp(-steep * logit))


# --- all rolls --------------------------------------------------------------

def score_all(data, models, dances, songs, live=None):
    """Scores every outfit x dance x song. `live` = how many of each list (from the front) are on
    the site; the rest are retired, scored the same but never rolled (no probability)."""
    nm, nd, ns = live or (len(models), len(dances), len(songs))
    info = song_info(data, songs)
    uma, (song, song_parts) = uma_terms(data, models), song_terms(info)
    (combo, best_tag), bpm = combo_terms(data, dances, info), bpm_terms(data, dances, info)
    uma, song, combo, bpm = (curve(t, TERM_CENTRE[k], TERM_CURVE[k]) for k, t in zip(("uma", "song", "combo", "bpm"), (uma, song, combo, bpm)))
    W = WEIGHTS
    # Whole points, as the page shows them, so a roll's four parts add up to exactly its score.
    pts = lambda x: np.floor(x + 0.5).astype(int)
    outfit_pts, song_pts = pts(W["uma"] * uma), pts(W["song"] * song)
    style_pts, tempo_pts = pts(W["combo"] * combo), pts(W["bpm"] * bpm)        # dance x song
    pair_pts = song_pts[None, :] + style_pts + tempo_pts
    persona_pts, persona_fit = persona_points(data, models, dances)               # outfit x dance
    # What the page shows beside the points: the dance's style and tempo, the song's genre and tempo.
    lookup = {"personas": {c: PERSONA[c] for c in sorted({m.split(" ")[0] for m in models}) if c in PERSONA},
              "personaPts": persona_fit,
              "personaNear": {k: sorted(v) for k, v in sorted(NEAR.items())},
              "dances": [{"name": d, "styles": data["dances"][d]["styles"], "bpm": data["dances"][d]["hip_bpm"]} for d in dances],
              "outfits": dict(zip(models, outfit_pts.tolist())),
              "songs": {f: {"song": int(song_pts[j]), "style": style_pts[:, j].tolist(), "tag": best_tag[:, j].tolist(), "tempo": tempo_pts[:, j].tolist(),
                            "bpm": info[j]["bpm"] and round(info[j]["bpm"]),
                            # The detector wasn't sure of that tempo (beat sync on the page skips these).
                            **({"bpmDoubt": True} if info[j]["bpm_doubts"] else {}),
                            # The Last.fm track it matched, for the page's song link (none: no known link).
                            **({"fm": info[j]["fm"]} if info[j]["fm"] else {}),
                            "genre": None if info[j]["families"] is None else FAMILIES[int(np.argmax(info[j]["families"]))]}
                        for j, f in enumerate(songs)}}
    by_chara = {}
    for m in models[:nm]:
        by_chara.setdefault(m.split(" ")[0], []).append(m)
    rollable = set()
    for ms in by_chara.values():
        rollable.update([m for m in ms if not SHARED_OUTFIT.match(m.split(" - ", 1)[1])] or ms)
    per_chara = {c: sum(m in rollable for m in ms) for c, ms in by_chara.items()}
    p_outfit = np.array([1 / len(per_chara) / per_chara[m.split(" ")[0]] if m in rollable else 0.0 for m in models[:nm]])
    fortnite = np.array([d.startswith("fn_") for d in dances[:nd]])
    daily = np.array([d not in NOT_DAILY for d in dances[:nd]])
    n_fn, n_orig = (fortnite & daily).sum(), (~fortnite & daily).sum()
    share = n_fn / (n_fn + n_orig * ORIGINAL_WEIGHT) if (n_fn or n_orig) else 0.0
    p_dance = np.where(fortnite, share / max(n_fn, 1), (1 - share) / max(n_orig, 1)) * daily
    p_song = np.full(ns, 1 / ns)
    terms = {"uma": uma, "song": song, "combo": combo, "bpm": bpm}
    for s, *parts in zip(info, *song_parts.values()):
        s.update(zip(song_parts, map(float, parts)))
    return outfit_pts[:nm], pair_pts[:nd, :ns], (p_outfit, p_dance, p_song), terms, info, lookup, persona_pts[:nm, :nd]


def persona_points(data, models, dances):
    """Whole persona points per outfit x dance, and the four values (PERSONA_FIT) the table lists."""
    fit = [int(math.floor(WEIGHTS["persona"] * f + 0.5)) for f in PERSONA_FIT]
    styles = [set(data["dances"][d]["styles"]) for d in dances]
    out = np.full((len(models), len(dances)), fit[-1], dtype=int)
    missing = set()
    for i, m in enumerate(models):
        tags = PERSONA.get(m.split(" ")[0])
        if not tags:
            missing.add(m.split(" - ")[0])
            continue
        for j, st in enumerate(styles):
            out[i, j] = (fit[0] if tags[0] in st else fit[1] if len(tags) > 1 and tags[1] in st else
                         fit[2] if any(NEAR.get(t, set()) & st for t in tags) else fit[3])
    if missing:
        print("no personality tags (tools/personality.json) for: " + ", ".join(sorted(missing)))
    return out, fit


def roll_mass(outfit_pts, pair_pts, probabilities, persona_pts):
    """Accumulate the score distribution one outfit at a time, in roll order."""
    p_outfit, p_dance, p_song = probabilities
    mass = np.zeros(1001)
    for points, persona, chance in zip(outfit_pts, persona_pts, p_outfit):
        # Keep the float64 multiplication and accumulation order of the full roll table.
        prob = (chance * p_dance[:, None]) * p_song[None, :]
        np.add.at(mass, pair_pts + points + persona[:, None], prob)
    return mass


def percentile_table(mass):
    """above[s] = probability (in units of 1e-6) that a roll scores >= s, for s = 0..1000."""
    above = np.cumsum(mass[::-1])[::-1]
    return [int(round(x * 1e6)) for x in above]


def label(score, above):
    """"Top X%" or "Bottom X%" for a score, as the page would show it."""
    s = int(math.floor(score))
    top = above[s] / 1e6                                     # P(score >= mine)
    bottom = 1 - (above[s + 1] / 1e6 if s < 1000 else 0)     # P(score <= mine)
    fmt = lambda p: (f"{max(p * 100, 0.01):.2f}%" if p < 0.001 else f"{p * 100:.1f}%" if p < 0.01
                     else f"{max(1, round(p * 100))}%")
    return f"Top {fmt(top)}" if top <= bottom else f"Bottom {fmt(bottom)}"


# --- report -----------------------------------------------------------------

def cell(text):
    return str(text).replace("|", r"\|")


def weighted_stats(x, p):
    m = float(x @ p)
    return m, math.sqrt(float(((x - m) ** 2) @ p))


def report(outfit_pts, pair_pts, probabilities, mass, terms, info, data, models, dances, songs, above, old=None, persona_pts=None):
    W = WEIGHTS
    pair_order = np.argsort(pair_pts.ravel(), kind="stable")

    def roll(points, o, pair):
        d, s = divmod(pair, len(songs))
        parts = (f"uma {W['uma'] * terms['uma'][o]:.0f} · song {W['song'] * terms['song'][s]:.0f} · "
                 f"combo {W['combo'] * terms['combo'][d, s]:.0f} · bpm {W['bpm'] * terms['bpm'][d, s]:.0f} · "
                 f"persona {persona_pts[o, d]}")
        dd = data["dances"][dances[d]]
        return (f"| {points} | {label(points, above)} | {cell(models[o].split(' ', 1)[1])} | "
                f"{dd['label']} ({'/'.join(dd['styles'])}, {dd['hip_bpm']:.0f}) | "
                f"{cell(songs[s].rsplit('.', 1)[0])} ({info[s]['bpm'] or '?'} bpm) | {parts} |")
    head = "| Score | Label | Outfit | Dance | Song | Terms |\n|---|---|---|---|---|---|"
    L = [f"# Daily roll score — v{VERSION} report", "",
         f"Weights: {', '.join(f'{k} {v}' for k, v in W.items())}; outfit bonus {OUTFIT_BONUS:.0%} of uma; "
         f"song = {SONG_MIX['replay']:.0%} replay rate + {SONG_MIX['popularity']:.0%} popularity "
         f"({POPULAR_FLOOR:,}–{POPULAR_CAP:,} listeners), fading to {OBSCURE_SONG} by {OBSCURE_FLOOR:,}; "
         f"unknown song {UNKNOWN_SONG}; BPM sigma {BPM_SIGMA} (log2); term S-curve {TERM_CURVE} around {TERM_CENTRE}.", "",
         f"{len(models)} outfits × {len(dances)} dances × {len(songs)} songs = **{len(outfit_pts) * pair_pts.size:,} rolls**, "
         "weighted by daily-roll probability.", ""]

    # distribution
    cum = np.cumsum(mass)
    q = lambda x: np.searchsorted(cum, x)
    mean = float(np.arange(len(mass)) @ mass)
    lo, hi = int(np.nonzero(mass)[0].min()), int(np.nonzero(mass)[0].max())
    L += ["## Score distribution", "",
          f"Weighted mean {mean:.0f}, min {lo}, max {hi}.", "",
          "| Percentile | 1 | 5 | 10 | 25 | 50 | 75 | 90 | 95 | 99 | 99.9 |", "|---|" + "---|" * 10,
          "| Score | " + " | ".join(f"{q(x):.0f}" for x in [.01, .05, .1, .25, .5, .75, .9, .95, .99, .999]) + " |", "",
          "Histogram (share of roll probability per 50 points):", "", "```"]
    hist = mass[:-1].reshape(-1, 50).sum(axis=1)
    hist[-1] += mass[-1]
    for i, h in enumerate(hist):
        if h > 0 or 0 < i < len(hist) - 1 and hist[:i].sum() > 0 and hist[i:].sum() > 0:
            L.append(f"{i * 50:4d}-{i * 50 + 49:<4d} {'█' * round(h * 200):<60} {h * 100:5.1f}%")
    p_outfit, p_dance, p_song = probabilities
    p_pair = p_dance[:, None] * p_song[None, :]
    term_prob = {"uma": p_outfit, "song": p_song, "combo": p_pair, "bpm": p_pair}
    L += ["```", "", "Each term (points), weighted mean ± spread: " + ", ".join(
        f"{k} {W[k] * m:.0f} ± {W[k] * sd:.0f}" for k, t in terms.items()
        for m, sd in [weighted_stats(t.ravel(), term_prob[k].ravel())]), ""]

    def distinct(highest, n=20):
        """Outfit and persona add at most W["persona"] between pairs, so a wider pair shortlist is enough."""
        pairs = pair_order[-n * 40:] if highest else pair_order[:n * 40]
        candidates = sorted((int(points + pair_pts.flat[pair] + persona_pts[o, pair // len(songs)]), o, int(pair))
                            for o, points in enumerate(outfit_pts) for pair in pairs)
        seen, out = set(), []
        for points, o, pair in reversed(candidates) if highest else candidates:
            key = (models[o].split(" ")[0], pair)
            if key not in seen:
                seen.add(key)
                out.append(roll(points, o, pair))
                if len(out) == n:
                    break
        return out
    note = "One row per character × dance × song (her other outfits score within the outfit bonus)."
    if old and "outfits" in old:
        new_songs = [j for j, f in enumerate(songs) if f not in old["songs"]]
        new_outfits = [m for m in models if m not in old["outfits"]]
        new_dances = [d for d in dances if d not in old["dances"]]
        L += [f"## New since the last table (v{old['version']})", ""]
        if not (new_songs or new_outfits or new_dances):
            L += ["Nothing new.", ""]
        if new_songs:
            pair = W["combo"] * terms["combo"] + W["bpm"] * terms["bpm"]
            L += ["| Song | Song points | Listeners | Tags | BPM | Best dance | Worst dance |", "|---|---|---|---|---|---|---|"]
            for j in new_songs:
                s, lo, hi = info[j], int(np.argmin(pair[:, j])), int(np.argmax(pair[:, j]))
                doubt = " ⚠" if s["bpm_doubts"] else ""
                L.append(f"| {cell(songs[j].rsplit('.', 1)[0])} | {W['song'] * terms['song'][j]:.0f} | {s['listeners'] or '—'} | "
                         f"{', '.join(s['tags'][:3]) or '—'} | {s['bpm'] or '?'}{doubt} | "
                         f"{data['dances'][dances[hi]]['label']} ({pair[hi, j]:.0f}) | {data['dances'][dances[lo]]['label']} ({pair[lo, j]:.0f}) |")
            L.append("")
        if new_outfits or new_dances:
            L += ["New outfits: " + (", ".join(new_outfits) or "none") + ". New dances: " + (", ".join(new_dances) or "none") + ".", ""]

    L += ["## 20 highest-scoring rolls", "", note, "", head] + distinct(highest=True) + [""]
    L += ["## 20 lowest-scoring rolls", "", note, "", head] + distinct(highest=False) + [""]

    L += ["## Dances", "", "Tempo = hip bounces per minute over the loop (Hip position y, circular autocorrelation). "
          "⚠ = less certain: periodicity < 0.6 (an irregular bounce) or hips that barely move (< 0.3 cm).", "",
          "| Dance | Looks like | Styles | Loop | Bounces | Tempo | Periodicity | Bounce | Best-fitting songs |",
          "|---|---|---|---|---|---|---|---|---|"]
    pairs = W["combo"] * terms["combo"] + W["bpm"] * terms["bpm"]
    for i, d in enumerate(dances):
        dd = data["dances"][d]
        best = ", ".join(songs[j].rsplit(".", 1)[0] for j in np.argsort(pairs[i])[::-1][:3])
        flag = " ⚠" if dd["periodicity"] < 0.6 or dd["bounce_cm"] < 0.3 else ""
        L.append(f"| {dd['label']} `{d.replace('anm_min_eve_type00_', '')}` | {dd.get('looks') or ''} | {', '.join(dd['styles'])} | "
                 f"{dd['loop_s']:.2f}s | {dd['bounces']} | {dd['hip_bpm']:.0f} bpm{flag} | {dd['periodicity']:.2f} | "
                 f"{dd['bounce_cm']:.1f} cm | {best} |")
    L.append("")

    by_song = sorted(range(len(info)), key=lambda j: -terms["song"][j])
    def song_row(j):
        s = info[j]
        rate = s["playcount"] / s["listeners"] if s["listeners"] else 0
        return (f"| {W['song'] * terms['song'][j]:.0f} | {cell(s['file'].rsplit('.', 1)[0])} | {s['listeners'] or 0:,} | "
                f"{rate:.1f} | {W['song'] * SONG_MIX['replay'] * s['replay'] * s['trust']:.0f} | "
                f"{W['song'] * SONG_MIX['popularity'] * s['popularity'] * s['trust']:.0f} |")
    song_head = "| Points | Song | Listeners | Plays/listener | From replay | From popularity |\n|---|---|---|---|---|---|"
    L += ["## Song term", "", f"Top 15 and bottom 10 of {len(info)} songs (points out of {W['song']}; "
          "songs under the listener floor also lose part of both to the fade).", "", song_head]
    L += [song_row(j) for j in by_song[:15]] + ["| … |"] + [song_row(j) for j in by_song[-10:]] + [""]

    bpm_doubt = [s for s in info if s["bpm_doubts"] or not s["bpm"]]
    L += [f"## Songs whose BPM looks doubtful ({len(bpm_doubt)})", "",
          "Flagged when the onset autocorrelation peak < 0.25, the 4 s tempo curve agrees with the overall tempo "
          "< 50% of the time, or the beats are uneven. Correct by ear in score-overrides.json → \"bpm\".", "",
          "| Song | Detected | Runner-up | Why |", "|---|---|---|---|"]
    for s in sorted(bpm_doubt, key=lambda s: s["file"].lower()):
        a = data.get("songs", {}).get(s["file"], {}).get("audio") or {}
        why = ", ".join(f"{k} {a.get(k)}" for k in s["bpm_doubts"]) or "no audio data"
        L.append(f"| {cell(s['file'].rsplit('.', 1)[0])} | {s['bpm']} | {s['alt_bpm'] or ''} | {why} |")
    L.append("")

    genre_doubt = [s for s in info if s["families"] is None or not s["listeners"]]
    L += [f"## Songs whose genre or popularity looks doubtful ({len(genre_doubt)})", "",
          "No Last.fm match, no tags that map to a genre family, or matched to a different track than the file name. "
          "Fix with score-overrides.json → \"lastfm_names\" (artist, title) or \"genres\" (tags).", "",
          "| Song | Last.fm match | Listeners | Tags |", "|---|---|---|---|"]
    for s in sorted(genre_doubt, key=lambda s: s["file"].lower()):
        L.append(f"| {cell(s['file'].rsplit('.', 1)[0])} | {cell(s['matched'] or '—')} | {s['listeners'] or '—'} | {', '.join(s['tags']) or '—'} |")
    L.append("")
    fams = {}
    for s in info:
        if s["families"] is not None:
            fams[FAMILIES[int(np.argmax(s["families"]))]] = fams.get(FAMILIES[int(np.argmax(s["families"]))], 0) + 1
    L += ["Songs by main genre family: " + ", ".join(f"{k} {v}" for k, v in sorted(fams.items(), key=lambda kv: -kv[1])), ""]

    missing = [c for c in data["charas"].values() if not c["posts"]]
    posts = sorted(((c["posts"], c["name"]) for c in data["charas"].values() if c["posts"]), reverse=True)
    L += ["## Characters missing popularity data", "",
          ", ".join(f"{c['name']} (tried `{c['tag']}`)" for c in missing) if missing else
          f"None: all {len(data['charas'])} characters matched a Danbooru tag.", "",
          "Most drawn: " + ", ".join(f"{n} {p:,}" for p, n in posts[:5]) + ". Least drawn: " +
          ", ".join(f"{n} {p:,}" for p, n in posts[-5:]) + ".", ""]
    return "\n".join(L)


def retired_items(old, data, models, dances, songs):
    """What was in the published table but has left the site: {"outfits", "dances", "songs"}.
    Each must still have its ingredients in score-data.json, or it couldn't be scored the same."""
    out = {"outfits": [], "dances": [], "songs": []}
    if not old or "outfits" not in old:
        return out
    out["outfits"] = [o for o in old["outfits"] if o not in set(models)]
    out["dances"] = [d["name"] for d in old["dances"] if d["name"] not in set(dances)]
    out["songs"] = [f for f in old["songs"] if f not in set(songs)]
    missing = ([o for o in out["outfits"] if o.split(" ")[0] not in data.get("charas", {})] +
               [d for d in out["dances"] if d not in data.get("dances", {})] +
               [f for f in out["songs"] if f not in data.get("songs", {})])
    if missing:
        sys.exit(f"{len(missing)} retired item(s) have no scoring data in site/score-data.json, so they can't stay "
                 "in the table with the same scores, e.g.\n  " + "\n  ".join(missing[:10]) +
                 "\nRestore their entries in score-data.json (score_data.py keeps them once they're there).")
    return out


def changed_points(old, new):
    """Outfits, songs and dance x song pairs in both tables whose points differ."""
    out = [o for o in old["outfits"] if o in new["outfits"] and old["outfits"][o] != new["outfits"][o]]
    new_dances = [d["name"] for d in new["dances"]]
    for f, row in old["songs"].items():
        if f not in new["songs"]:
            continue
        if row["song"] != new["songs"][f]["song"]:
            out.append(f)
        for i, d in enumerate(d["name"] for d in old["dances"]):
            if d in new_dances:
                k = new_dances.index(d)
                if (row["style"][i], row["tempo"][i]) != (new["songs"][f]["style"][k], new["songs"][f]["tempo"][k]):
                    out.append(f"{f} x {d}")
    return out


def main(loaded=None, site=SITE, root=ROOT):
    data, models, dances, songs = loaded or load()
    path = site / "score-table.json"
    old = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    # Retired content goes after what's on the site, scored but never rolled.
    retired = retired_items(old, data, models, dances, songs)
    live = len(models), len(dances), len(songs)
    outfit_pts, pair_pts, probabilities, terms, info, lookup, persona_pts = score_all(
        data, models + retired["outfits"], dances + retired["dances"], songs + retired["songs"], live)
    if any(retired.values()):
        print("retired (kept in the table, never rolled): " + ", ".join(f"{len(v)} {k}" for k, v in retired.items()))
    # The report covers what's on the site.
    nm, nd, ns = live
    info = info[:ns]
    terms = {"uma": terms["uma"][:nm], "song": terms["song"][:ns], "combo": terms["combo"][:nd, :ns], "bpm": terms["bpm"][:nd, :ns]}
    if old and "outfits" in old:
        if old["version"] == VERSION:
            changed = changed_points(old, lookup)
            if changed:
                sys.exit(f"{len(changed)} published scores would change under v{VERSION}, e.g.\n  " +
                         "\n  ".join(changed[:10]) + "\nUndo the change, or bump VERSION in tools/score.py.")
        else:
            HISTORY.mkdir(exist_ok=True)
            (HISTORY / f"v{old['version']}.json").write_text(json.dumps(old, separators=(",", ":")), encoding="utf-8")
            print(f"v{old['version']} -> v{VERSION}: the old table is kept in tools/score-history/")
    mass = roll_mass(outfit_pts, pair_pts, probabilities, persona_pts)
    above = percentile_table(mass)
    table = {"version": VERSION, "weights": WEIGHTS,
             "_about": "With d the dance's index in dances: score = outfits[outfit] + songs[song].song + "
                       "songs[song].style[d] + songs[song].tempo[d] + persona (whole points), where persona = "
                       "personaPts[0] if personas[chara][0] is in dances[d].styles, else personaPts[1] if "
                       "personas[chara][1] is, else personaPts[2] if personaNear[t] shares a style with dances[d].styles for "
                       "either of her tags t, else personaPts[3] (chara = the outfit's id; no tags: personaPts[3]); "
                       "above[score] = millionths of "
                       "daily rolls scoring that or more. Top X% when above[s] <= 1e6 - above[s+1], else Bottom X%. "
                       "songs[song].tag[d] = index into dances[d].styles of the tag that suits the song best. "
                       "songs[song].bpmDoubt = true when the song's detected BPM is unsure (no beat sync). "
                       "songs[song].fm = [artist, title] of its Last.fm match, if any. "
                       "retired = content no longer on the site: still scored, never rolled, not in above. "
                       "Made by tools/score.py.",
             **lookup, "retired": retired, "above": above}
    path.write_text(json.dumps(table, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    md = report(outfit_pts, pair_pts, probabilities, mass, terms, info, data, models, dances, songs, above, old, persona_pts)
    (root / "score-report.md").write_text(md, encoding="utf-8")
    print(f"{len(outfit_pts) * pair_pts.size:,} rolls -> site/score-table.json, score-report.md")


if __name__ == "__main__":
    main()
