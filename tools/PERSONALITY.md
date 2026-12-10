# Personality in the daily score (proposal, not switched on)

Suggestion: score a roll higher when the dance suits the uma's personality (Gold Ship doing something
goofy, Narita Brian doing something swaggering).

## Sources

`personality-sources.json` is the game's own profile text for every uma on the site, read from
master.mdb `text_data` with `tools/umadb.py`. The categories are 144 (tagline), 163 (self-introduction)
and 166/167 (trivia). These are the official Cygames profiles shown in the game's character menu.

`personality.json` turns that text into one or two tags from the dance-style vocabulary in
`score-overrides.json` (`dance_styles`), strongest first. Using the same vocabulary means no new
matching table is needed: a dance and an uma either share a style, or they don't. For example:

| Uma | Tagline | Tags |
|---|---|---|
| Gold Ship | 粗暴、奔放！謎テンションな黄金電波娘 | goofy, rave |
| Narita Brian | 背中で語れ！硬派で頑固な一匹狼 | swagger, headbang |
| Curren Chan | カワイイの閃光走る！たくさん愛してね♪ | cute, idol |
| Silence Suzuka | 静かなる疾走者。音速の先をめざして | calm |
| Daitaku Helios | 盛ってウケて神アゲ☆エヴリデイ・パリピ！ | rave, sassy |

## The easy version

A fifth term, `persona`, 0-1, worked out per **character × dance**:

- 1.0 when the dance's tags include her first tag
- 0.75 when they include her second tag
- 0.4 otherwise (most rolls)

It needs no new data fetching. The table gains `personas: {chara: [points per dance]}`, about 140 ×
460 small integers (~130 KB). The page and `sync.php` `score_roll` add `personas[chara][d]` to the
existing sum.

Weights: take the new term's ~80 points evenly from the other four terms, so the maximum stays 1000.

## Why it isn't on yet

- **Every published score changes.** That needs a `VERSION` bump, and old saved rolls are then
  explained by `score-history/`. Choose a quiet day for it, and announce it in the changelog.
- **Three places compute the score:** `score.py`, the page's roll scoring in `index.html` and
  `sync.php` `score_roll`. They must change together, and umadle.me needs a PHP deploy.
- **The song batch from 9 Dec is still waiting on the Last.fm key.** Scoring those songs and bumping
  the version in the same run keeps it to one rescore.

To switch it on, add the term in `score_all` and `roll_mass`. Because persona depends on the outfit's
character, `roll_mass` adds `persona_pts[chara_of_outfit][:, None]` to `pair_pts` inside the existing
per-outfit loop. Then bump `VERSION` and mirror the lookup in the page and in `sync.php`.
