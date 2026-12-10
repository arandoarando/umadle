"""Converts the home screen's mini jukebox prop for the uma3d site.

    tools/.venv/Scripts/python tools/props.py
        -> site/props/jukebox.glb, jukebox_in.umac (its pop-in), jukebox_lamp_N.png, jukebox_mask.png,
           jukebox_glass.png

The cabinet's glow texture is baked into its colour texture. The lamp tube's shader (scrolling a
lamp colour texture through a mask) is redone at runtime by prepareJukebox() in site/umac.js;
lamp 0 is the unlit tube, 1-5 are orange, blue, lime, cyan and pink.
"""
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops

import convert
import umadb
import unity
from mini import Model, texture

OUT = Path(__file__).resolve().parent.parent / "site" / "props"
JUKEBOX = "3d/env/home/jukebox/"
MATERIALS = "sourceresources/3d/env/home/home10001/addition/materials/"


def bundle_texture(bundle, name):
    """A Texture2D by name from a bundle that holds several."""
    return next(o.read().image for o in unity.UnityPy.load(umadb.bundle(bundle)).objects
                if o.type.name == "Texture2D" and o.read().m_Name == name)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    cabinet = bundle_texture(MATERIALS + "mtl_env_home10001_add003_000_shadow00", "tex_env_home10001_add003_000_jukebox00")
    glow = bundle_texture(MATERIALS + "mtl_env_home10001_add003_000_jukebox00", "tex_env_home10001_add003_000_jukebox00_emi00")
    cabinet = ImageChops.add(cabinet.convert("RGB"), glow.convert("RGB")).convert("RGBA")
    tube = MATERIALS + "mtl_env_home10001_add002_000_jukebox03"
    textures = {
        "mtl_env_home10001_add003_000_jukebox00": ("jukebox_cabinet", cabinet),
        "mtl_env_home10001_add003_000_shadow00": ("jukebox_shadow", shadow()),
        "mtl_env_home10001_add003_000_jukebox01": ("jukebox_jacket", texture(JUKEBOX + "jacket/home_jacket_icon_l_0000")),
        "mtl_env_home10001_add003_000_jukebox03": ("jukebox_tube", bundle_texture(tube, "tex_env_home10001_add002_000_jukebox03")),
    }
    bundle_texture(tube, "tex_env_home10001_add002_000_mask00").save(OUT / "jukebox_mask.png")
    bundle_texture(tube, "tex_env_home10001_add002_000_emi00").save(OUT / "jukebox_glass.png")
    for i in range(6):
        texture(f"{JUKEBOX}lamp/home_musiclamp_{i:04}").save(OUT / f"jukebox_lamp_{i}.png")

    # Floating music notes (pfb_eff_jukebox_01_02): 2x2 atlases of three notes, a fill and a fatter
    # outline drawn behind it. The game's shader reads coverage from the grey level; store it as alpha.
    for kind, n in (("fill", "01"), ("outline", "02")):
        grey = texture(f"sourceresources/3d/effect/jukebox/pfb_eff_jukebox_01/materials/mtl_eff_jukebox_01_{n}").convert("L")
        white = Image.new("L", grey.size, 255)
        Image.merge("RGBA", (white, white, white, grey)).save(OUT / f"jukebox_notes_{kind}.png")

    model = Model()
    model.add(JUKEBOX + "mini/pfb_mini_jukebox", textures)
    model.write(OUT / "jukebox.glb", {"source": JUKEBOX + "mini/pfb_mini_jukebox"}, {
        "mtl_env_home10001_add003_000_shadow00": {"blend": "multiply"},
        "mtl_env_home10001_add003_000_jukebox03": {"jukeboxLamp": True},
    })

    # The pop-in clip animates the prefab root itself (path hash 0): the whole prop.
    clip = unity.objects(umadb.bundle(JUKEBOX + "mini/motion/anm_mini_jukebox_in"), "AnimationClip")[0]
    times, curves = unity.sample_clip(clip)
    tracks, data = [], []
    for _, attr, values in curves:
        if attr == 4:  # Euler degrees (Unity applies Z, then X, then Y)
            values = np.array([euler_to_quat(v) for v in values])
            attr = 2
        values = convert.unity_to_gltf(attr, values)
        tracks.append({"bone": "", "path": convert.PATHS[attr], "size": values.shape[1],
                       "offset": sum(len(d) for d in data), "count": len(values)})
        data.append(values.astype(np.float32).ravel())
    header = json.dumps({"name": "jukebox_in", "fps": 30, "duration": float(times[-1]), "tracks": tracks}).encode()
    header += b" " * (-len(header) % 4)
    (OUT / "jukebox_in.umac").write_bytes(b"UMAC" + struct.pack("<I", len(header)) + header + np.concatenate(data).tobytes())
    print(f"jukebox.glb: {(OUT / 'jukebox.glb').stat().st_size / 1e3:.0f} KB, pop-in {times[-1]:.2f}s, "
          f"{[(t['path'], d[:t['size']].round(2).tolist()) for t, d in zip(tracks, data)]}")


def shadow():
    """A soft ellipse, multiplied onto the floor, laid where the shadow quad's UVs point.
    (The game's shadow shader reads that patch of the cabinet atlas in a way glTF can't.)"""
    size = 256
    # Shadow quad UVs: u 0.86-0.99, v 0.33-0.42 bottom-up, i.e. rows 0.58-0.67 from the top.
    x0, x1, y0, y1 = 0.86 * size, 0.99 * size, 0.58 * size, 0.67 * size
    y, x = np.mgrid[0:size, 0:size] + 0.5
    r = np.hypot((x - (x0 + x1) / 2) / ((x1 - x0) / 2), (y - (y0 + y1) / 2) / ((y1 - y0) / 2))
    shade = 1 - 0.45 * np.clip(1 - r, 0, 1) ** 0.8
    return Image.fromarray((shade * 255).astype(np.uint8)).convert("RGBA")


def euler_to_quat(e):
    hx, hy, hz = np.radians(e) / 2
    qx = np.array([np.sin(hx), 0, 0, np.cos(hx)])
    qy = np.array([0, np.sin(hy), 0, np.cos(hy)])
    qz = np.array([0, 0, np.sin(hz), np.cos(hz)])
    return qmul(qmul(qy, qx), qz)


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
                     aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz])


if __name__ == "__main__":
    main()
