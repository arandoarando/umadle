# Action emote loops

With **Loop emote** enabled, the clip plays from frame zero through the loop end on its first pass. It then wraps to the loop start and repeats between the two markers. For clips with separate intro, hold and outro phases, the intro plays once and the return to standing stays outside the loop. With the switch off, the full clip plays with its outro. Standing Idle and Sitting Idle use their existing idle playback.

The extractor derives most windows from the source clip's authored middle phase. Nod and Wave use explicit frame ranges because their source clips have a single phase. `site/emotes.json` stores `loop` for mini and `tallLoop` for tall in seconds. The table lists the exact markers as zero-based 30 fps frames.

| Action emote | Mini start–end | Tall start–end |
| --- | ---: | ---: |
| Clap | 23–71 | 54–102 |
| Nod | 0–30 | 0–30 |
| Wave | 24–39 | 24–39 |
| Cheer | 24–54 | 48–108 |
| Bow | 20–56 | 34–70 |
| Fist Pump | 20–70 | 20–70 |
| Happy | 26–106 | 26–106 |
| Laugh | 46–110 | 46–110 |
| Surprised | 10–50 | 22–62 |
| Lightbulb Moment | 24–74 | 30–80 |
| Peace Sign | 20–70 | 30–80 |
| Cross Arms | 45–95 | 45–95 |
| Bashful | 12–52 | 40–80 |
| Hands on Hips | 22–72 | 42–92 |
| Exasperated | 15–65 | 21–71 |
| Tired | 25–75 | 35–80 |

## Hold poses

- **Bow** stays at the bottom of the bow. Mini has small knee, ankle and hip adjustments. Tall also has slight arm and waist movement.
- **Lightbulb Moment** keeps the finger raised. Mini gets its movement mainly from a small shift through the legs and hips. Tall also moves the arms and head slightly and has a small wrist difference at the wrap.
- **Cross Arms** keeps both arms folded while the head and body shift slightly on both rigs.
- **Hands on Hips** keeps the hands in place through a small weight shift and elbow movement. The mini arm and chest tracks have tiny endpoint differences.

All four use their authored hold samples on both rigs. The final marker is shared with the start of the outro. The samples after that marker contain the release and remain outside the repeat.

## Boundary crossfade

The player compares the two poses across all animation tracks and treats opposite quaternion signs as the same orientation. Matching endpoints wrap directly. When the poses differ, the outgoing end pose stays fixed as the incoming clip advances from the loop start. A smoothstep blend takes the outgoing weight from one to zero over 150 ms, capped at half the loop length. Tall Lightbulb Moment and mini Hands on Hips use that blend. The other six hold variants wrap directly.

`node tools/check-emotes.mjs` checks both rigs for all 16 action emotes, including frame alignment, wrap timing, continuity across the sampled tracks and subtle joint motion in each hold. These checks measure the exported poses. On-screen playback was not reviewed.
