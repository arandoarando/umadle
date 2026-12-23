"""Render the score cues with VSCO 2 Community Edition (CC0 1.0).
Requires numpy, curl and ffmpeg. Run from the project root.
Recordings by Sam Gossner and Simon Dalzell, editing by Elan Hickler.
https://github.com/sgossner/VSCO-2-CE
"""
import hashlib
import json
import subprocess
import tempfile
from functools import cache
from pathlib import Path
from urllib.parse import quote

import numpy as np

BASE = "https://raw.githubusercontent.com/sgossner/VSCO-2-CE/440300901dfe9275fd84e0b7763af1f8443ae62e/"
S = 32000
CACHE = Path(tempfile.gettempdir()) / "uma-vsco"
CACHE.mkdir(exist_ok=True)
SITE = Path(__file__).resolve().parents[1] / "site"

wins = {
    "up": [[0,1,48,55],[1,3,48,60,64]],
    "decent": [[0,1,43,55],[1,4,48,55,60]],
    "nice": [[0,1,48,55],[1,1,52,60],[2,4,48,55,64]],
    "good": [[0,2,43,55],[3,1,47,59],[4,5,48,55,64]],
    "great": [[0,1,48,60],[1,1,48,60],[2,2,43,59],[5,5,48,55,64]],
    "epic": [[0,1,43,55],[1,1,43,55],[2,1,43,55],[3,3,48,55,64],[7,1,43,59,62],[8,7,48,55,60,64]],
    "legendary": [[0,2,48,55,60],[3,1,48,64],[4,3,41,57,65],[8,1,43,59],[9,1,43,62],[10,7,48,55,60,64]],
    "mythic": [[0,1,45,57],[1,1,48,60],[2,3,45,60,64],[6,2,41,57,65],[9,1,41,60],[10,2,43,59,62],[13,1,43,55],[14,1,47,59],[15,8,48,55,60,64]],
    "godlike": [[0,1,43,55],[1,1,43,55],[2,2,48,60,64],[5,1,43,62],[6,4,48,55,60],[11,1,45,57],[12,1,48,60],[13,3,41,57,65],[17,2,43,59,62],[20,1,43,55],[21,1,47,59],[22,1,50,62],[24,9,48,55,60,64]],
}

# Solo falls, played at their recorded speed. Each entry gives the onset,
# the original take and the player's relative emphasis within the phrase.
losses = {
    "down": [(0,"F2_1",.88), (.49,"D2_1",1)],
    "bad": [(0,"A1_1",1)],
    "awful": [(0,"G2_1",.94), (.59,"E2_1",1)],
    "cursed": [(0,"A2_1",.91), (.56,"G2_1",.81), (1.19,"F2_1",1)],
    "dreadful": [(0,"A#2_1",.94), (.47,"G#2_1",.83), (1.08,"F2_1",.85), (1.73,"D2_1",1)],
    "disaster": [(0,"B2_1",.96), (.56,"A2_1",.86), (1.16,"G2_1",.88), (1.85,"E2_1",.8),
                 (2.57,"A1_1",1)],
    "catastrophe": [(0,"B2_1",.96), (.55,"A#2_1",.85), (1.03,"A2_1",.89), (1.65,"F2_1",.82),
                    (2.26,"D#2_1",.79), (3.09,"A1_1",1)],
    "doomed": [(0,"B2_1",.92), (.58,"A#2_2",.84), (1.15,"A2_1",.88), (1.8,"G#2_1",.84),
               (2.48,"F2_1",.87), (3.05,"E2_1",.82), (3.72,"D2_1",.76), (4.43,"A#1_1",.71),
               (5.32,"G#1_1",1)],
}

@cache
def sample(path):
    file = CACHE / Path(path).name
    if not file.exists():
        subprocess.run(["curl", "-fsSL", "--retry", "3", BASE + quote(path), "-o", file], check=True)
    pcm = subprocess.check_output(["ffmpeg", "-loglevel", "error", "-i", file, "-ac", "1",
                                   "-ar", str(S), "-f", "f32le", "-"])
    x = np.frombuffer(pcm, dtype="<f4")
    start = np.argmax(abs(x) > .04 * abs(x).max())
    x = x[max(0, start - 360):]
    return x / rms(x[:int(S * .21)])


def rms(x):
    return np.sqrt(np.mean(x*x))


def add(track, path, at, length, level, shift=0, pan=0, tail=.09):
    x = sample(path)
    t = np.arange(round(length*S)) / S
    rate = np.full_like(t, 2**(shift/12))
    y = np.interp(np.cumsum(rate)-rate[0], np.arange(len(x)), x, right=0)
    y *= np.minimum(1, t/.004) * np.clip((length-t)/tail, 0, 1)**1.5
    i = round(at*S)
    track[i:i+len(y)] += level * y[:, None] * np.sqrt([1-pan, 1+pan])


def horn(track, at, length, pitch, lead, take, level):
    short = length < .32
    art = "stac" if short else "sus"
    if lead and pitch >= 53:
        roots = {53:"F2", 57:"A2", 60:"C3", 63:"D#3"}
        suffix = "v2_rr2" if short and take % 2 else "v3_rr1"
        prefix = f"Brass/Trumpet/{art}/Sum_SHTrumpet_{art}"
    else:
        roots = {41:"F1", 46:"A#1", 53:"F2", 58:"A#2"} if short else {41:"F1",46:"A#1",50:"D2",53:"F2",60:"C3"}
        suffix = f"v3_rr{1+take%2}" if short else "v2_1"
        prefix = f"Brass/Tenor Trombone/{art}/tenortbn_{art}"
    root = min(roots, key=lambda n: abs(n-pitch))
    add(track, f"{prefix}_{roots[root]}_{suffix}.wav", at, length + (.10 if short else .14),
        level, pitch-root, pan=.18 if lead else -.21, tail=.11 if short else .17)


def drum(track, at, snare, take, level):
    name = f"snare/drum3_marching/snare3_f_{1+take%2}" if snare else "bass/bdrum_f_1"
    add(track, f"VSCO 1 Percussion/drums/{name}.wav", at, .4 if snare else .65, level, tail=.21)


def render(name):
    track = np.zeros((7*S, 2))
    if name in wins:
        for i, (at, beats, *notes) in enumerate(wins[name]):
            t, length = at*.1375, beats*.1375
            for j, note in enumerate(notes):
                lead = j == len(notes)-1
                horn(track, t + .008*j, length, note, lead, i, (1 if lead else .76)/np.sqrt(len(notes)))
            drum(track, t, beats == 1 and i > 0, i, .20 if beats == 1 else .34)
            if beats >= 5:
                for k in range(3):
                    drum(track, t-.135+k*.045, True, k, .11+.04*k)
    elif name in losses:
        # Keep the player's breath, slide and room decay together. The short
        # overlap between takes is the room tail of the preceding syllable.
        for t, take, level in losses[name]:
            x = sample(f"Brass/OldTrombone/Fall/Trombone_Fall_{take}.wav").copy()
            x[:96] *= np.linspace(0, 1, 96)
            x[-640:] *= np.linspace(1, 0, 640)
            start = round(t*S)
            end = start + len(x)
            track[start:end] += level * x[:, None]
        track = track[:end]
        # Retain the natural dynamics, with a gentle high shelf for the brass.
        freq = np.fft.rfftfreq(end, 1/S)
        eq = 1 - .5*np.clip((freq-1400)/2100,0,1)
        track = np.fft.irfft(np.fft.rfft(track, axis=0)*eq[:,None], n=end, axis=0)
        # Ride the brief attack peaks with 8 ms of lookahead. No clipping
        # or waveshaping on the solo instrument.
        track *= .195/rms(track)
        peaks = np.maximum.reduceat(abs(track[:,0]), np.arange(0,end,128))
        gain = np.minimum(1, .83/np.maximum(peaks, 1e-6))
        for i in range(1,len(gain)):
            gain[i] = min(gain[i], gain[i-1]+.045)
        gain = np.minimum(gain, np.r_[gain[1:],1])
        gain = np.minimum(gain, np.r_[gain[1:],1])
        track *= np.interp(np.arange(end), np.arange(len(gain))*128, gain)[:,None]
        return track.astype("<f4")
    else:
        t, length = 0, .16
        horn(track, 0, length, int(name), True, 1, 1)
    # Short stereo room reflections, then soften the brightest brass harmonics.
    for delay, level in [(.023,.13),(.037,.10),(.061,.075),(.092,.05)]:
        n = round(delay*S)
        track[n:] += track[:-n,::-1]*level
    track = track[:round((t+length+.42)*S)]
    track[-3200:] *= np.linspace(1,0,3200)[:,None]
    freq = np.fft.rfftfreq(len(track), 1/S)
    eq = (1-.56*np.clip((freq-1250)/1750,0,1)) / np.sqrt(1+(freq/6000)**6)
    track = np.fft.irfft(np.fft.rfft(track, axis=0)*eq[:,None], n=len(track), axis=0)
    # Match the preceding set's active RMS with room for the song and transients.
    body = track[:round((t+length)*S)]
    target = .215 if not name.isnumeric() else .118
    track = .87*np.tanh(track*target/(.87*rms(body)))
    return track.astype("<f4")


clips = {}
audio = []
offset = 0
for name in [*wins, *losses, "48", "55", "60", "64"]:
    clip = render(name)
    clips[name] = [round(offset/S, 5), round(len(clip)/S, 5)]
    audio.extend([clip, np.zeros((3200,2), dtype="<f4")])
    offset += len(clip)+3200
mp3 = SITE / "score-brass.mp3"
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "f32le", "-ar", str(S), "-ac", "2",
                "-i", "-", "-b:a", "128k", mp3], input=np.concatenate(audio).tobytes(), check=True)
digest = hashlib.sha256(mp3.read_bytes()).hexdigest()[:12]
module = SITE / "score-sounds.js"
source = module.read_text(encoding="utf8")
start = source.index("// BEGIN generated")
end = source.index("// END generated")
lines = ["// BEGIN generated", f'const bankFile = "./score-brass.mp3?sha={digest}";', "const clips = {"]
lines.extend(f'  "{name}": {json.dumps(bounds)},' for name, bounds in clips.items())
lines.append("};")
module.write_text(source[:start] + "\n".join(lines) + "\n" + source[end:], encoding="utf8", newline="\n")
