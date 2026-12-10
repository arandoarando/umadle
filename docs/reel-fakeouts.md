# Daily roll slot-reel fakeouts

Status: built 2026-11-21, live on test site (`arando.uk/uma/`). Module: `site/fakeouts.js` (imported by `site/index.html`, styled in `site/style.css`, automatically hashed & deployed by `build.mjs`).

## How it works

Every daily roll (and reroll token spend) has an **80% chance** (`FAKEOUT_CHANCE`) of picking **one fakeout at random** from the 70 variations in `FAKEOUTS` (`site/fakeouts.js`), never repeating the previous fakeout twice in a row.

- **Reduced motion:** Fakeouts play under `prefers-reduced-motion: reduce` too (judged mild enough); only the lamp colour flashes and the reel kick bounce are skipped.
- **Rare-roll tease:** Before spinning, `playRoll()` checks the roll's score tier (`scoreTable`):
  - **Top 1%+ (Epic / Legendary):** adds `#reel.tease-gold` + golden chord + gold reveal ring/bloom.
  - **Mythic / Godlike / Signature:** adds `#reel.tease-rainbow` + prismatic chord + rainbow reveal ring/bloom.
  - Rare rolls have a 45% bias toward the extra-dramatic pool (`RARE_FAVS`), and the rest pick uniformly from all 70.
- **Zero extra assets:** Every fakeout uses the Web Animations API, existing `thumbs/faces/<id>.webp` portraits (preloaded at spin start), and synthesised Web Audio SFX routed through the page's master `gain` (so they follow volume & mute).
- **Testing:** Open `https://arando.uk/uma/?fx` (or `http://localhost:8000/?fx`) to preview any of the 70 fakeouts individually via the teal buttons (red for the Christmas ones) at the top without affecting today's daily roll.

## All 70 fakeouts

### Mechanical & timing
1. **`creep`** — Stops on a decoy, pauses as if finished, then creaks slowly one extra notch onto the winner.
2. **`snapback`** — Rolls past the winner more than halfway onto the next decoy, wobbles on the edge, then rubber-band snaps back onto the winner.
3. **`stall`** — Winner peeks nearly halfway in, stalls and trembles on the peg, then drops cleanly into place.
4. **`marathon`** — 50% longer drawn-out spin with a painfully slow prize-wheel finish.
5. **`yoyo`** — Spins forward, reverses upward, surges forward again, reverses back one last time, then lands on the winner.
6. **`showdown`** — Narrows to a 1-on-1 coin-flip standoff alternating between just the winner and one rival decoy slower and slower.
7. **`tug`** — Decoy and winner fight back and forth in a tug-of-war over center before the winner slams home.
8. **`pendulum`** — Swings from a top pivot like a clock pendulum, clicking a new uma on each tick-tock swing apex until resting on the winner.

### High-energy & physics
9. **`turbo`** — Overclocks to 2000 mph (~50 umas/sec) with reel vibration, motion blur, and a rising turbine whirr before slamming on the emergency brakes.
10. **`bounce`** — Winner drops in like a rubber ball, bouncing three times off the bottom edge with playful boings.
11. **`magnet`** — Overshoots two full slots past the winner, tilts with a sci-fi hum, and magnetically yanks her back into center.
12. **`gravity`** — Reel tilts crooked like a trapdoor, the decoy falls out the bottom with a cartoon whistle, and the winner drops in.
13. **`slingshot`** — Pulls the reel downward like a taut rubber band, then launches upward past three umas onto the winner.
14. **`pinball`** — Fighting-game tag-in: the winner slides in horizontally from the right and smacks the decoy off the left edge.
15. **`sneeze`** — Stops calmly on a decoy, inhales dramatically, then sneezes the decoy sideways out of frame.
16. **`drunk`** — Sways tipsily left and right with pitch-warped notes before sobering up onto the winner.
17. **`earthquake`** — Rising seismic rumble shakes the decoy loose until it drops away and the winner falls into center.
18. **`zoom`** — Hyperspace tunnel zooming rapidly through four portraits straight past the camera before locking onto the winner.
19. **`shrink`** — Shrinks the decoy to a microscopic dot with a descending slide whistle, then inflates the winner with a pop.

### Tech & UI mischief
20. **`glitch`** — Slows onto a decoy, glitches out with RGB chromatic jitter, static buzz, and rapid portrait flashes, then snaps clean to the winner.
21. **`bsod`** — Freezes on a decoy, crashes to a blue `:( UMA_ROLL_ERR` screen with a freeze buzz, then reboots with a startup chime onto the winner.
22. **`rewind`** — Slaps a `◀◀ REW` VHS tag in the corner, rapidly rewinds seven portraits backwards with a tape whirr, VCR-clunks, and plays forward onto the winner.
23. **`buffering`** — Pops a fake `Loading 99%…` spinner over a frozen decoy before revealing the real winner.
24. **`typewriter`** — Lands on a blurred `???` silhouette, then types out the winner's name letter by letter as her portrait comes into focus.
25. **`shutter`** — Snaps shut like a camera shutter/blink with a click and white flash, reopening on the winner.
26. **`matrix`** — Turns into dark green terminal text, scrambling katakana/hex glyphs and decoding left-to-right into the winner.
27. **`radar`** — Dark sonar scanner sweeps and pings three times (`SCANNING…` → `LOCKING…` → locked reticle) onto the winner.
28. **`dialup`** — Retro 56k modem chirp + chunky progressive top-to-bottom scanline reveal.
29. **`captcha`** — Shows a `[ ] Swap uma?` checkbox overlay that ticks itself `[✓]` and swaps straight to the winner.

### Casino, comedy & drama
30. **`doubletake`** — Lands normally on a decoy with a duller chime, pauses, shakes, reveals any rare gold/rainbow glow, zips three rapid slots, and slams onto the winner.
31. **`slot3`** — Transforms into a 3-reel Vegas slot machine (three portraits side by side) locking onto the winning uma one by one.
32. **`scratch`** — DJ turntable record scratch whipping backward and forward twice before dropping on the winner.
33. **`flip3d`** — Performs a crisp 3D Y-axis card flip to reveal the winner on the back.
34. **`heartbeat`** — Three heavy *lub-DUB* heartbeat pulses scaling the reel before snapping onto the winner.
35. **`claw`** — Arcade claw lowers from the top, snatches the decoy up out of frame, and drops the real winner in.
36. **`stamp`** — Slams a tilted red `REJECTED` stamp over the decoy, slides to the winner, and stamps `APPROVED`.
37. **`spotlight`** — Breaker-switch blackout followed by a circular theatre spotlight sweeping across the dark reel and locking onto the winner.
38. **`dice`** — Tumbling `🎲` rolls across the reel with clacks, lands on `⚅`, and pops open into the winner.
39. **`wrongparty`** — Lands on a decoy with a tiny sad party-horn toot, flashes *"Wait, wrong uma!"*, and zips to the real winner.
40. **`curtain`** — Crimson theatre curtains sweep closed, a quick drumroll plays behind them, and they sweep open onto the winner.

### Added 2026-11-21 (41-58)
41. **`splitflap`** — The whole spin is a departures board, split-flap panels clacking over and slowing onto the winner.
42. **`conveyor`** — Umas ride a conveyor belt sideways; it clunks to a stop on a decoy, then lurches on to the winner.
43. **`freeze`** — Frost creeps over the decoy, cracks, and shatters into shards on the winner.
44. **`balloon`** — The decoy is tied to a balloon and floats off the top; the winner drifts down in her place.
45. **`photobomb`** — The winner peeks in at one edge, then the other, then shoves the decoy out.
46. **`jigsaw`** — The winner assembles from four puzzle pieces that click into place over the decoy.
47. **`liftoff`** — A 3-2-1 countdown, then the decoy blasts off on a rocket flame and the winner rises up.
48. **`magic`** — A top hat drops over the decoy, sparkles twinkle, and the hat lifts on the winner.
49. **`shellgame`** — Three cups shuffle; the first lift is a decoy, the second is the winner.
50. **`channel`** — Channel surfing with static between channels until channel 07 has the winner.
51. **`snooze`** — The reel nods off on a decoy (z z Z), an alarm clock rings, and it jolts awake onto the winner.
52. **`lightning`** — The reel darkens, lightning strikes the decoy, and she crumbles away to reveal the winner.
53. **`pixel`** — The decoy pixelates down to big blocks, which sharpen back up as the winner.
54. **`hiccup`** — Lands on the winner, hics back to a decoy, hics back, and gulps.
55. **`jackbox`** — The decoy is boxed up, the crank plays a tune, and the winner springs out.
56. **`xray`** — A scanner line sweeps the decoy and shows the winner underneath in x-ray.
57. **`taffy`** — The decoy stretches until she snaps in two, and the winner boings into shape.
58. **`poll`** — A live poll between the decoy and the winner; the decoy leads, the winner edges it 51-49.

### Christmas (59-70, `site/xmas.js`)
In the normal pool all year. The season goes by the roll's UTC day:
- **1-13 December (the run-up):** half of all fakeouts (`XMAS_ODDS`) are Christmas ones.
- **14-25 December (the 12 days of Christmas):** every roll gets that day's fakeout, the same one for everyone (`fakeoutOfDay`), in the order below, counting down to the presents on Christmas Day.
- **1-31 December:** the Festive stage too (the snowflake button beside the mode one, top left, on by default): beat-synced snow, fairy lights and a Santa hat on the jukebox, snowflake and bell notes, a snowy wash, and sleigh bells in the reel ticks and landing. Christmas Day's roll also gives a reroll token, unwrapped as a present. Share link videos get the festive stage and a frosty frame in the 12 days only (`share.php` keeps them as `v<N>x-<token>.mp4`).
- **Testing:** on a test host, `?xmas` pretends it's Christmas Day, `?xmas=<1-12>` that day of the 12 (1 = 14 December), `?xmas=dec` the run-up (add `&fx` for the buttons).

59. **`advent`** (14 Dec) — One advent door opens on the wrong uma, another on the winner.
60. **`snowball`** (15 Dec) — A snowball splats the decoy and knocks her off; the winner slides in brushing it off.
61. **`gingerbread`** (16 Dec) — The decoy comes out of the oven as gingerbread, gets two bites taken out, and crumbles away.
62. **`snowglobe`** (17 Dec) — A snow globe over the decoy gets a shake; when the snow settles it's the winner.
63. **`ornament`** (18 Dec) — The decoy hangs as a bauble, the thread snaps and she shatters; the winner's bauble lowers in.
64. **`snowpile`** (19 Dec) — Snow piles up until the decoy's buried, then the drift slides off onto the winner.
65. **`treestar`** (20 Dec) — A tree grows over the decoy with decoys as baubles; the star on top is the winner.
66. **`jingle`** (21 Dec) — Each note of Jingle Bells' first line swaps her; the last note lands on the winner.
67. **`cracker`** (22 Dec) — A cracker over the decoy: tug, tug, bang, and the winner's in the middle in a paper crown.
68. **`stocking`** (23 Dec) — A stocking on the decoy: a rummage pulls out a lump of coal, the next one the winner.
69. **`sleigh`** (Christmas Eve) — Night falls, a chimney rises, and Santa's sleigh drops the winner down it.
70. **`presents`** (Christmas Day) — Two presents drop in; the first holds a decoy (sad trombone), the second the winner.

## Adding or editing a fakeout

1. Add its id to `FAKEOUTS` (and optionally `RARE_FAVS`) in `site/fakeouts.js`.
2. Add its `case "<id>":` branch inside `runReelSpin()` in `site/fakeouts.js` (make sure any custom classes/overlays added to `#reel` are cleaned up in `resetReelFx()`).
3. Add any supporting styles under `#reel` in `site/style.css`.
4. Test on `arando.uk/uma/?fx` (the teal buttons are generated automatically from `FAKEOUTS`).
