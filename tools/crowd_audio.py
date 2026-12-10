"""The crowd ambience (site/crowd-audio.js) from the game's own crowd recordings.

    tools/.venv/Scripts/python tools/crowd_audio.py VGMSTREAM_CLI

Beds: two of snd_sfx_kansei's stadium crowds (stream 1, a steady murmur; stream 2, a roar), cut at the
game's loop points. Each MP3 carries PAD seconds of the loop's end before it and of its start after
it, so whatever an MP3 decoder adds or trims at the ends, looping from PAD to PAD + length joins up.
Cheers: the story scenes' stand cheers, whistles and claps, trimmed of silence. Everything is gained to
a level (beds by RMS, cheers by their loudest second) and written to site/crowd/ with crowd.json, which
crowd-audio.js reads.
"""
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile

import umadb

SITE = Path(__file__).resolve().parent.parent / "site" / "crowd"
PAD = 0.1
BEDS = {"calm": ("snd_sfx_kansei_m", 1, -24.0), "hype": ("snd_sfx_kansei_m", 2, -22.0)}
# name: (cue, kind). big: a full cheer; small: a short "woo"/"yeah"; whistle; clap.
CHEERS = {
    "stand": ("snd_sfx_story_cheer_stand", "big"),
    "stand2": ("snd_sfx_story_cheer_stand_02", "big"),
    "excite": ("snd_sfx_story_cheer_stand_excite", "big"),
    "wall": ("snd_sfx_story_cheer_wall", "big"),
    "wallover": ("snd_sfx_story_audience_cheer_wallover_02", "big"),
    "short": ("snd_sfx_story_cheer_stand_short", "small"),
    "yeah": ("snd_sfx_story_cheer_stand_yeah", "small"),
    "fuu": ("snd_sfx_story_cheer_stand_fuu", "small"),
    "whistles": ("snd_sfx_story_audience_cheer_whistles", "whistle"),
    "whistles2": ("snd_sfx_story_audience_cheer_whistles_2", "whistle"),
    "clap": ("snd_sfx_story_clapping_hands", "clap"),
}
CHEER_PEAK_DB = -14.0  # their loudest second's RMS


def decode(cli, cue, stream, tmp):
    for ext in ("acb", "awb"):
        name = f"sound/s/{cue}.{ext}"
        if name in umadb.meta():
            (tmp / f"{cue}.{ext}").write_bytes(umadb.bundle(name))
    src = tmp / f"{cue}.awb" if (tmp / f"{cue}.awb").exists() else tmp / f"{cue}.acb"
    info = subprocess.run([cli, "-m", "-s", str(stream), str(src)], capture_output=True, text=True, check=True).stdout
    wav = tmp / f"{cue}_{stream}.wav"
    subprocess.run([cli, "-i", "-s", str(stream), "-o", str(wav), str(src)], capture_output=True, check=True)
    audio, rate = soundfile.read(wav, dtype="float32")
    loop = re.search(r"loop start: (\d+).*?loop end: (\d+)", info, re.S)
    return audio, rate, (int(loop.group(1)), int(loop.group(2))) if loop else None


def db(x):
    return 20 * np.log10(max(float(np.sqrt(np.mean(x ** 2))), 1e-9))


def encode(audio, rate, name, kbps):
    tmp = SITE / f"{name}.wav"
    soundfile.write(tmp, np.clip(audio, -0.99, 0.99), rate)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(tmp), "-codec:a", "libmp3lame", "-b:a", f"{kbps}k",
                    str(SITE / f"{name}.mp3")], check=True)
    tmp.unlink()


def main():
    cli = sys.argv[1]
    SITE.mkdir(exist_ok=True)
    manifest = {"pad": PAD, "beds": {}, "cheers": []}
    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)
        for name, (cue, stream, level) in BEDS.items():
            audio, rate, loop = decode(cli, cue, stream, tmp)
            body = audio[loop[0]:loop[1]]
            pad = int(PAD * rate)
            body = body * 10 ** ((level - db(body)) / 20)
            encode(np.concatenate([body[-pad:], body, body[:pad]]), rate, f"bed-{name}", 128)
            manifest["beds"][name] = {"file": f"bed-{name}.mp3", "length": len(body) / rate}
            print(name, f"{len(body) / rate:.1f}s loop")
        for name, (cue, kind) in CHEERS.items():
            audio, rate, _ = decode(cli, cue, 1, tmp)
            mono = np.abs(audio).mean(1) if audio.ndim > 1 else np.abs(audio)
            loud = np.nonzero(mono > 10 ** (-60 / 20))[0]
            audio = audio[max(0, loud[0] - int(0.01 * rate)):loud[-1] + 1]
            sec = rate
            peak = max(db(audio[i:i + sec]) for i in range(0, max(1, len(audio) - sec + 1), sec // 10)) if len(audio) > sec else db(audio)
            audio = audio * 10 ** ((CHEER_PEAK_DB - peak) / 20)
            fade = int(0.05 * rate)
            audio[-fade:] *= np.linspace(1, 0, fade)[:, None] if audio.ndim > 1 else np.linspace(1, 0, fade)
            env = np.convolve(np.abs(audio).mean(1) if audio.ndim > 1 else np.abs(audio), np.ones(sec // 10) / (sec // 10), "same")
            encode(audio, rate, f"cheer-{name}", 96)
            manifest["cheers"].append({"file": f"cheer-{name}.mp3", "kind": kind, "length": round(len(audio) / rate, 3),
                                       "peak": round(int(np.argmax(env)) / rate, 3)})
            print(name, kind, f"{len(audio) / rate:.1f}s, peak at {np.argmax(env) / rate:.2f}s")
    (SITE / "crowd.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
