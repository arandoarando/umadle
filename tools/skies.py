"""Skyboxes for the 3D stages: one simple, game-flavoured sky per preset, as equirectangular panoramas in
site/stages/sky/<preset>.webp (top row = straight up; backdrop.js samples u = 0.5 + atan2(z, x) / 2pi).

Each preset is a few layers: a gradient by elevation, then optional nebula, sun / moon / planet, clouds
(soft, puffy cartoon, blocky or streaky, on a plane above the camera), mountain silhouettes, light rays,
and stars or floating motes. RULES picks a preset for every stage in stages.json by game and name; the
stage gets "skybox": {"file", "fog"} where fog is the sky's horizon colour (the stage's fog then matches it,
so far terrain melts into the sky). Stages with their own skydome (Dark Souls builds) are left alone.

    tools/.venv/Scripts/python.exe tools/skies.py            # build every preset in use + write stages.json
    tools/.venv/Scripts/python.exe tools/skies.py minecraft  # just these presets (no stages.json write)
    tools/.venv/Scripts/python.exe tools/skies.py --sheet    # also a contact sheet (SKY_SHEET=path) of all presets
    tools/.venv/Scripts/python.exe tools/skies.py --list     # only re-assign presets in stages.json (after editing RULES)
"""
import json
import math
import os
import re
import sys
import numpy as np
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SKY_DIR = os.path.join(ROOT, "site", "stages", "sky")
LISTING = os.path.join(ROOT, "site", "stages", "stages.json")
W, H, SS = 2048, 1024, 2
PLACER_FOG = [[0.788, 0.722, 0.847], [0.79, 0.72, 0.85]]  # placer.html's default lavender: no fog of its own
OWN_SKY = {"firelink-shrine", "painted-world"}  # these builds carry the game's own skydome


def rgb(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], np.float32) / 255


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# ---------- noise ----------
class Noise2:
    """Value-noise fbm on a plane, tiling every `period` units of the base octave."""
    def __init__(self, seed, octaves=4, period=256):
        rng = np.random.default_rng(seed)
        self.grids = [rng.random((period, period), np.float32) for _ in range(octaves)]
        self.period = period

    @staticmethod
    def sample(g, x, z, px=None):
        P = g.shape[0]
        qx = px or P
        x0 = np.floor(x); z0 = np.floor(z)
        fx = x - x0; fz = z - z0
        fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz)
        ix = x0.astype(np.int64) % qx; iz = z0.astype(np.int64) % P
        jx = (ix + 1) % qx; jz = (iz + 1) % P
        a = g[iz, ix] * (1 - fx) + g[iz, jx] * fx
        b = g[jz, ix] * (1 - fx) + g[jz, jx] * fx
        return a * (1 - fz) + b * fz

    def __call__(self, x, z, px=None):
        acc = 0; amp = 1; tot = 0
        for o, g in enumerate(self.grids):
            acc = acc + amp * self.sample(g, x * 2 ** o, z * 2 ** o, px and px * 2 ** o)
            tot += amp; amp *= 0.5
        return acc / tot


def noise1(seed, freq, octaves=5):
    """A periodic fbm over azimuth (0..1)."""
    rng = np.random.default_rng(seed)
    arrs = [rng.random(freq * 2 ** o) for o in range(octaves)]

    def f(t):
        acc = 0; amp = 1; tot = 0
        for a in arrs:
            n = len(a); x = t * n; i = np.floor(x).astype(np.int64); fr = x - i
            fr = fr * fr * (3 - 2 * fr)
            acc = acc + amp * (a[i % n] * (1 - fr) + a[(i + 1) % n] * fr)
            tot += amp; amp *= 0.5
        return acc / tot
    return f


# ---------- one sky ----------
def tangent(dirv):
    up = np.array([0.0, 1.0, 0.0]) if abs(dirv[1]) < 0.99 else np.array([1.0, 0, 0])
    r = np.cross(up, dirv); r /= np.linalg.norm(r)
    return r, np.cross(dirv, r)


def unit(az, el):
    a, e = math.radians(az), math.radians(el)
    return np.array([math.cos(e) * math.cos(a), math.sin(e), math.cos(e) * math.sin(a)])


def render(spec):
    w, h = W * SS, H * SS
    out = np.zeros((h, w, 3), np.float32)
    openm = np.zeros((h, w), np.float32)  # how much plain sky shows (for stars)
    stops = sorted(spec["stops"])
    sel = np.array([s[0] for s in stops], np.float32)
    scol = np.array([rgb(s[1]) for s in stops])
    clouds = [(c, Noise2(c.get("seed", 11 + i), 5)) for i, c in enumerate(spec.get("clouds", []))]
    mountains = [(m, noise1(m.get("seed", 3 + i), m.get("freq", 6)), noise1(m.get("seed", 3 + i) + 50, 3)) for i, m in enumerate(spec.get("mountains", []))]
    neb = Noise2(spec.get("seed", 5) + 99, 5) if spec.get("nebula") else None
    rays = noise1(77, 48, 3) if spec.get("rays") else None
    v = (np.arange(h) + 0.5) / h
    elev = (0.5 - v) * math.pi
    u = (np.arange(w) + 0.5) / w
    az = (u - 0.5) * 2 * math.pi
    horizon = rgb(spec["horizon"]) if spec.get("horizon") else None
    for r0 in range(0, h, 128):
        e = elev[r0:r0 + 128][:, None] * np.ones((1, w), np.float32)
        a = az[None, :] * np.ones_like(e)
        ed = np.degrees(e)
        x = np.cos(e) * np.cos(a); y = np.sin(e); z = np.cos(e) * np.sin(a)
        col = np.stack([np.interp(ed, sel, scol[:, k]) for k in range(3)], -1)
        open_ = np.ones_like(e)
        if neb is not None:
            uu = (a / (2 * math.pi) + 0.5)
            for c, s, f in spec["nebula"]:
                n = neb(uu * 6 * f, (ed + 90) / 180 * 3 * f, px=int(6 * f))
                col += rgb(c) * s * smooth(0.5, 0.78, n)[..., None]
        for body in spec.get("bodies", []):
            d = unit(body["az"], body["el"])
            dot = x * d[0] + y * d[1] + z * d[2]
            ang = np.degrees(np.arccos(np.clip(dot, -1, 1)))
            kind = body.get("kind", "sun")
            if body.get("glow"):
                g = body["glow"] * np.exp(-ang / body.get("glowSize", 10))
                col += rgb(body.get("glowColor", body["color"])) * g[..., None]
            size = body["size"]
            if kind == "square":
                r, s = tangent(d)
                dd = np.maximum(dot, 1e-6)
                px = (x * r[0] + y * r[1] + z * r[2]) / dd; py = (x * s[0] + y * s[1] + z * s[2]) / dd
                box = np.degrees(np.arctan(np.maximum(np.abs(px), np.abs(py))))
                m = (dot > 0) & (box < size * 1.6)
                col = np.where(m[..., None], col * 0.2 + rgb(body.get("glowColor", "#fff4c0")) * 0.8, col)
                m = (dot > 0) & (box < size)
                col = np.where(m[..., None], rgb(body["color"]), col)
                open_ *= ~m
            elif kind == "eclipse":
                ring = smooth(size * 1.25, size * 1.0, ang) * smooth(size * 0.9, size * 1.0, ang)
                col = col * (1 - ring[..., None]) + rgb(body["color"]) * ring[..., None]
                m = ang < size * 0.95
                col = np.where(m[..., None], rgb(body.get("dark", "#0b0a0a")), col)
                open_ *= ~m
            else:
                cover = smooth(size * 1.03, size * 0.97, ang)
                bc = np.broadcast_to(rgb(body["color"]), col.shape).copy()
                if kind in ("moon", "planet"):
                    r, s = tangent(d)
                    dd = np.maximum(dot, 1e-6)
                    px = (x * r[0] + y * r[1] + z * r[2]) / dd / math.tan(math.radians(size))
                    py = (x * s[0] + y * s[1] + z * s[2]) / dd / math.tan(math.radians(size))
                    rr = np.clip(px * px + py * py, 0, 1)
                    if kind == "moon":
                        sp = Noise2(body.get("seed", 4), 3)(px * 3 + 9, py * 3 + 9)
                        bc *= (1 - 0.25 * smooth(0.5, 0.65, sp))[..., None]
                    else:
                        nz = np.sqrt(1 - rr)
                        L = np.array(body.get("light", [-0.6, 0.5, 0.6])); L /= np.linalg.norm(L)
                        lam = np.clip(px * L[0] + py * L[1] + nz * L[2], 0, 1)
                        if body.get("bands"):
                            band = Noise2(body.get("seed", 8), 2)(py * 1.5 + 3, py * 14 + px * 0.6)
                            bc = bc * (0.75 + 0.5 * band[..., None])
                        bc = rgb(body.get("shade", "#101018")) * (1 - lam[..., None]) + bc * lam[..., None]
                    if body.get("ring"):
                        t = math.radians(body.get("tilt", 20))
                        qx = px * math.cos(t) + py * math.sin(t); qy = (-px * math.sin(t) + py * math.cos(t)) * 4.5
                        q = np.sqrt(qx * qx + qy * qy)
                        rm = (q > 1.35) & (q < 2.1) & (dot > 0) & ~((rr < 0.999) & (qy > 0) & (cover > 0.5))
                        rc = rgb(body["ring"]) * (0.8 + 0.2 * np.sin(q * 40))[..., None]
                        col = np.where(rm[..., None], col * 0.3 + rc * 0.7, col)
                col = col * (1 - cover[..., None]) + bc * cover[..., None]
                open_ *= 1 - cover
        if rays is not None:
            rc, rs = spec["rays"]
            st = rays(a / (2 * math.pi) + 0.5) ** 4
            col += rgb(rc) * (rs * st * smooth(-10, 80, ed))[..., None]
        for c, nz in clouds:
            up = y > 0.005
            dist = c.get("height", 1.0) / np.maximum(y, 0.005)
            freq = c.get("freq", 0.6)
            cx = x * dist * freq * c.get("stretch", 1); cz = z * dist * freq
            t = 0.5 + (0.5 - c.get("cover", 0.4)) * 0.45
            style = c.get("style", "soft")
            if style == "blocky":
                n = nz(np.floor(cx * 8) / 8 + 0.0625, np.floor(cz * 8) / 8 + 0.0625)
                al = (n > t).astype(np.float32)
                shade = np.zeros_like(n)
            else:
                n = nz(cx + 17.3, cz + 5.1)
                if style == "puffy":
                    al = smooth(t - 0.004, t + 0.004, n)
                    shade = 1 - smooth(t + 0.03, t + 0.045, n)
                else:
                    al = smooth(t - 0.05, t + 0.14, n)
                    shade = 1 - smooth(t, t + 0.22, n)
            hd = dist * np.cos(e)
            fade = np.clip(1 - hd / c.get("fade", 14), 0, 1) ** 1.4
            al = al * fade * up * c.get("alpha", 0.95)
            cc = rgb(c.get("color", "#ffffff")) * (1 - shade[..., None]) + rgb(c.get("shade", "#c9d3e3")) * shade[..., None]
            col = col * (1 - al[..., None]) + cc * al[..., None]
            open_ *= 1 - al
        if horizon is not None and spec.get("haze", 0):
            hz = smooth(spec["haze"], -1, np.abs(ed))
            col = col * (1 - hz[..., None]) + horizon * hz[..., None]
        for m, f, f2 in mountains:
            t = a / (2 * math.pi) + 0.5
            n = f(t)
            if m.get("style") == "mesa":
                hgt = m["base"] + m["amp"] * smooth(0.5, 0.53, n) * (0.75 + 0.5 * f2(t))
            elif m.get("style") == "hills":
                hgt = m["base"] + m["amp"] * smooth(0.3, 0.7, n)
            else:
                hgt = m["base"] + m["amp"] * smooth(0.32, 0.68, n) ** 1.3
            mm = smooth(hgt + 0.08, hgt - 0.08, ed)
            mc = rgb(m["color"])
            if m.get("top"):
                k = np.clip((ed - (hgt - m.get("topDepth", 2))) / m.get("topDepth", 2), 0, 1)[..., None]
                mc = mc * (1 - k) + rgb(m["top"]) * k
            col = col * (1 - mm[..., None]) + mc * mm[..., None]
            open_ *= 1 - mm
        if horizon is not None:  # the last degree or so is the fog colour exactly
            hz = smooth(1.5, 0, np.abs(ed)) * spec.get("horizonPull", 0.6)
            col = col * (1 - hz[..., None]) + horizon * hz[..., None]
        out[r0:r0 + 128] = col
        openm[r0:r0 + 128] = open_ * (ed > spec.get("starMin", 4))
    img = out.reshape(H, SS, W, SS, 3).mean((1, 3))
    opn = openm.reshape(H, SS, W, SS).mean((1, 3))
    for st in spec.get("stars", []):
        rng = np.random.default_rng(st.get("seed", 1))
        n = st["count"]
        d = rng.normal(size=(n, 3)); d /= np.linalg.norm(d, axis=1)[:, None]
        el = np.degrees(np.arcsin(d[:, 1]))
        keep = el > st.get("minEl", 3); d = d[keep]; el = el[keep]
        aa = np.arctan2(d[:, 2], d[:, 0])
        px = ((aa / (2 * math.pi) + 0.5) * W).astype(int) % W
        py = np.clip(((0.5 - np.radians(el) / math.pi) * H).astype(int), 0, H - 1)
        b = rng.random(len(px)) ** st.get("pow", 2.5) * st.get("bright", 1)
        c = rgb(st.get("color", "#ffffff"))
        size = st.get("size", 1)
        for dy in range(-size + 1, size):
            for dx in range(-size + 1, size):
                fall = 1 / (1 + dx * dx + dy * dy)
                yy = np.clip(py + dy, 0, H - 1); xx = (px + dx) % W
                k = (b * fall * opn[yy, xx])[:, None]
                img[yy, xx] = img[yy, xx] * (1 - k) + c * k
    return np.clip(img, 0, 1)


# ---------- presets ----------
SUN = dict(kind="sun", az=-35, el=32, size=1.4, color="#fffbea", glow=0.35, glowSize=9, glowColor="#fff2c8")
WHITE_CLOUDS = dict(style="soft", cover=0.42, color="#ffffff", shade="#c4d0e2")


def sun(**k): return {**SUN, **k}
def soft(**k): return {**WHITE_CLOUDS, **k}


P = {}
P["minecraft"] = dict(stops=[(-90, "#a8c2ee"), (-6, "#a8c2ee"), (0, "#c0d8ff"), (24, "#78a7ff"), (90, "#78a7ff")], horizon="#c0d8ff",
                      bodies=[dict(kind="square", az=-35, el=28, size=4.2, color="#fffde0", glowColor="#fff6b8")],
                      clouds=[dict(style="blocky", cover=0.36, color="#ffffff", height=1, freq=0.55, fade=22, alpha=0.92)])
# bright daytime skies
P["clear_day"] = dict(stops=[(-90, "#9fb4cc"), (0, "#d6e6f5"), (10, "#a9ccee"), (45, "#619fe0"), (90, "#3d7fd6")], horizon="#d6e6f5",
                      bodies=[sun()], clouds=[soft(cover=0.38)])
P["anime_day"] = dict(stops=[(-90, "#a9c6e6"), (0, "#e3f1ff"), (10, "#a6d4ff"), (40, "#4ea2f5"), (90, "#2d7ae8")], horizon="#e3f1ff",
                      bodies=[sun(el=40, glow=0.5)], clouds=[dict(style="puffy", cover=0.34, color="#ffffff", shade="#d8e6f6", freq=1.26, fade=12)])
P["anime_sunset"] = dict(stops=[(-90, "#4b3a5a"), (0, "#ffcf9a"), (6, "#ffb07a"), (20, "#e7869a"), (45, "#8a6fb5"), (90, "#3b3f86")], horizon="#ffcf9a",
                         bodies=[sun(el=5, az=10, size=2.2, color="#fff2c0", glow=0.9, glowSize=14, glowColor="#ffb060")],
                         clouds=[dict(style="soft", cover=0.35, color="#ffc7a8", shade="#a8637f", stretch=0.35, freq=0.5)])
P["night_stars"] = dict(stops=[(-90, "#070a18"), (0, "#1d2850"), (15, "#121a3c"), (90, "#05081a")], horizon="#1d2850",
                        bodies=[dict(kind="moon", az=40, el=35, size=2.0, color="#f2f0dd", glow=0.25, glowSize=8, glowColor="#a8b8e8")],
                        stars=[dict(count=6000, bright=1.0)])
P["traverse_town"] = dict(stops=[(-90, "#050414"), (0, "#24245a"), (20, "#121244"), (90, "#04041c")], horizon="#24245a",
                          stars=[dict(count=9000, bright=1.0), dict(count=400, size=2, color="#fff6c0", bright=1, seed=9)])
P["tropical"] = dict(stops=[(-90, "#1d6aa3"), (-2, "#3f9ccf"), (0, "#e6f6ff"), (8, "#8fd3ff"), (45, "#2c9cf0"), (90, "#1279e0")], horizon="#e6f6ff",
                     bodies=[sun(el=45, glow=0.5)], clouds=[dict(style="puffy", cover=0.27, color="#ffffff", shade="#cfe2f3", freq=0.98, fade=11)])
P["desert"] = dict(stops=[(-90, "#c9a777"), (0, "#efe0c4"), (8, "#cfe1ee"), (50, "#7aaedc"), (90, "#5b97d4")], horizon="#efe0c4",
                   bodies=[sun(el=55, size=1.8, glow=0.6, glowSize=14)], clouds=[soft(cover=0.18, stretch=0.25, alpha=0.6)], haze=6)
P["mediterranean"] = dict(stops=[(-90, "#2b6f9e"), (-2, "#4c97c4"), (0, "#e7f3fb"), (10, "#9fd1f2"), (50, "#3b95de"), (90, "#2479cf")], horizon="#e7f3fb",
                          bodies=[sun(el=48, glow=0.5)], clouds=[soft(cover=0.22, alpha=0.8)])
P["overcast"] = dict(stops=[(-90, "#8b8f94"), (0, "#c9ccd0"), (30, "#a9adb3"), (90, "#8f949b")], horizon="#c9ccd0",
                     clouds=[soft(cover=0.75, color="#c7cbd1", shade="#8d939b", freq=0.5, alpha=0.9)])
P["city17"] = dict(stops=[(-90, "#8a9599"), (0, "#c7d0d2"), (25, "#a4b3b9"), (90, "#7d929c")], horizon="#c7d0d2",
                   clouds=[soft(cover=0.6, color="#c3cbcd", shade="#8f9ca2", stretch=0.6, alpha=0.85)])
P["source_day"] = dict(stops=[(-90, "#8ea4b8"), (0, "#d0dde8"), (12, "#a2c1dc"), (60, "#5f8fc0"), (90, "#4d7fb3")], horizon="#d0dde8",
                       bodies=[sun(el=40)], clouds=[soft(cover=0.45, shade="#aab5c4", freq=0.5)])
P["snow_night"] = dict(stops=[(-90, "#1b2230"), (0, "#4c5668"), (25, "#2b3344"), (90, "#161b26")], horizon="#4c5668",
                       clouds=[soft(cover=0.7, color="#3e4757", shade="#262c38", alpha=0.85)],
                       stars=[dict(count=1500, color="#ffffff", size=2, bright=0.6, pow=1.5, minEl=-20, seed=4)], starMin=-30)
P["storm_night"] = dict(stops=[(-90, "#0c1118"), (0, "#2f3a46"), (30, "#1a222c"), (90, "#0d1218")], horizon="#2f3a46",
                        clouds=[soft(cover=0.8, color="#38434f", shade="#141a21", stretch=0.7, alpha=0.95)])
P["sea_overcast"] = dict(stops=[(-90, "#3b5566"), (0, "#b9c7cf"), (25, "#93a6b2"), (90, "#6d8291")], horizon="#b9c7cf",
                         clouds=[soft(cover=0.6, color="#b4c0c8", shade="#73828d", stretch=0.5)])
P["nyc_dusk"] = dict(stops=[(-90, "#2a2030"), (0, "#ffb27a"), (5, "#f08a6a"), (18, "#a35d86"), (45, "#4a3f7a"), (90, "#1e2050")], horizon="#ffb27a",
                     clouds=[soft(cover=0.3, color="#f4a08a", shade="#6c4370", stretch=0.3)], stars=[dict(count=800, bright=0.6)], starMin=40)
P["neon_night"] = dict(stops=[(-90, "#120818"), (0, "#6a2f5c"), (8, "#3a1f4a"), (30, "#160f2c"), (90, "#07061a")], horizon="#6a2f5c",
                       clouds=[soft(cover=0.4, color="#4a2a50", shade="#1a1028", stretch=0.5, alpha=0.7)], stars=[dict(count=500, bright=0.5)], starMin=35)
P["city_haze"] = dict(stops=[(-90, "#7c8790"), (0, "#d9d6c8"), (12, "#b8c7d0"), (60, "#7f9fbd"), (90, "#6b8eb3")], horizon="#d9d6c8",
                      bodies=[sun(el=38, glow=0.5, glowSize=16)], clouds=[soft(cover=0.3, stretch=0.4, alpha=0.7)], haze=8)
P["rockport"] = dict(stops=[(-90, "#8b8458"), (0, "#e9e1a4"), (10, "#c9d3a0"), (50, "#8fb0b5"), (90, "#7a9fae")], horizon="#e9e1a4",
                     bodies=[sun(el=30, color="#fff7c8", glow=0.8, glowSize=18, glowColor="#ffe68a")], clouds=[soft(cover=0.25, color="#f4efce", shade="#b7b693", stretch=0.4)], haze=10)
P["golden_hour"] = dict(stops=[(-90, "#4e3b2c"), (0, "#ffd9a0"), (8, "#f6c07e"), (30, "#c9a6a0"), (90, "#6d84b0")], horizon="#ffd9a0",
                        bodies=[sun(el=8, az=0, size=1.8, color="#fff1c2", glow=1.0, glowSize=16, glowColor="#ffb35a")],
                        clouds=[soft(cover=0.35, color="#ffd2a0", shade="#a86d5a", stretch=0.45)])
P["eichenwalde"] = dict(P["golden_hour"], mountains=[dict(base=1, amp=6, freq=5, color="#8c6c66", seed=21), dict(base=0, amp=3, freq=9, color="#4f4744", seed=22)])
P["alpine"] = dict(stops=[(-90, "#6f8a9c"), (0, "#dde9f0"), (10, "#b2d2ea"), (50, "#6aa4d6"), (90, "#4b8bc9")], horizon="#dde9f0",
                   bodies=[sun(el=42)], clouds=[soft(cover=0.4, shade="#b2bfcf")],
                   mountains=[dict(base=1, amp=11, freq=5, color="#9fb2c2", top="#f4f7fa", topDepth=3, seed=31), dict(base=0, amp=4, freq=9, color="#4d6650", seed=32)])
P["tf2_desert"] = dict(stops=[(-90, "#b48a5c"), (0, "#f4dcae"), (8, "#d9dcc6"), (45, "#8ab4d2"), (90, "#6c9cc6")], horizon="#f4dcae",
                       bodies=[sun(el=40, size=1.8, glow=0.6, glowSize=14)], clouds=[soft(cover=0.3, stretch=0.3, color="#fff6e6", shade="#cbb9a2")],
                       mountains=[dict(base=0.5, amp=7, freq=5, style="mesa", color="#c48e62", top="#d9a878", seed=41), dict(base=0, amp=3, freq=8, style="mesa", color="#9a6a48", seed=42)])
P["tf2_harvest"] = dict(stops=[(-90, "#5b4c34"), (0, "#ffe2a8"), (8, "#f2c98a"), (35, "#a7b3b4"), (90, "#6a8aaa")], horizon="#ffe2a8",
                        bodies=[sun(el=10, az=-20, size=1.8, glow=0.9, glowSize=16, glowColor="#ffbf5a")], clouds=[soft(cover=0.35, color="#ffe0b0", shade="#a68062", stretch=0.4)],
                        mountains=[dict(base=0.5, amp=4, freq=6, style="hills", color="#7d7247", seed=51)])
P["doom"] = dict(stops=[(-90, "#2a221c"), (0, "#6b5d52"), (20, "#4a4441"), (90, "#2b2a2c")], horizon="#6b5d52",
                 clouds=[soft(cover=0.6, color="#8a6a52", shade="#3a2a22", stretch=0.6, alpha=0.8)],
                 mountains=[dict(base=1, amp=14, freq=7, color="#6f6f6f", top="#9a9a9a", topDepth=4, seed=61), dict(base=0, amp=5, freq=11, color="#3f3a37", seed=62)])
P["silent_hill"] = dict(stops=[(-90, "#9a9a96"), (0, "#cfcfca"), (90, "#b9bab6")], horizon="#cfcfca",
                        clouds=[soft(cover=0.55, color="#d6d6d1", shade="#a7a7a2", alpha=0.6)], haze=40)
P["otherworld"] = dict(stops=[(-90, "#0d0504"), (0, "#4a1a10"), (20, "#24100c"), (90, "#0a0505")], horizon="#4a1a10",
                       clouds=[soft(cover=0.6, color="#5a2416", shade="#140806", alpha=0.8, stretch=0.6)])
P["gloomy"] = dict(stops=[(-90, "#3d3a30"), (0, "#a9a48e"), (25, "#7c7a6e"), (90, "#565651")], horizon="#a9a48e",
                   clouds=[soft(cover=0.7, color="#9c998a", shade="#55534a", alpha=0.9)],
                   mountains=[dict(base=0.5, amp=4, freq=7, style="hills", color="#4a4b3a", seed=71)])
P["castle_night"] = dict(stops=[(-90, "#080a10"), (0, "#3a4258"), (20, "#1b2133"), (90, "#090c16")], horizon="#3a4258",
                         bodies=[dict(kind="moon", az=60, el=25, size=2.6, color="#e8e6d4", glow=0.4, glowSize=10, glowColor="#8b98c0")],
                         clouds=[soft(cover=0.45, color="#3b4458", shade="#141927", stretch=0.6, alpha=0.8)], stars=[dict(count=2500, bright=0.7)])
P["blighttown"] = dict(stops=[(-90, "#0b0c06"), (0, "#4b4a2c"), (25, "#23231a"), (90, "#0b0c0a")], horizon="#4b4a2c",
                       clouds=[soft(cover=0.6, color="#4a4628", shade="#14130c", alpha=0.85)])
P["majula"] = dict(stops=[(-90, "#3b4a58"), (0, "#ffd8a8"), (6, "#f5b98a"), (25, "#b9a0ae"), (90, "#53618e")], horizon="#ffd8a8",
                   bodies=[sun(el=4, az=20, size=2.4, color="#fff1cf", glow=1.0, glowSize=18, glowColor="#ffa860")],
                   clouds=[soft(cover=0.3, color="#ffd6b0", shade="#9a6d7a", stretch=0.3)])
P["heide"] = dict(stops=[(-90, "#5b7b94"), (0, "#e4eef4"), (12, "#bcd7ea"), (60, "#7fb0d8"), (90, "#6ea2d0")], horizon="#e4eef4",
                  bodies=[sun(el=35, glow=0.6, glowSize=18)], clouds=[soft(cover=0.5, shade="#b6c6d6", freq=0.45)], haze=10)
P["ds_dusk"] = dict(stops=[(-90, "#151417"), (0, "#7d6a62"), (15, "#4b4550"), (90, "#1a1b24")], horizon="#7d6a62",
                    clouds=[soft(cover=0.6, color="#6d5e5c", shade="#24202a", stretch=0.6)])
P["ironkeep"] = dict(stops=[(-90, "#1a0702"), (0, "#a8441a"), (15, "#5a2414"), (90, "#1d0d0a")], horizon="#a8441a",
                     clouds=[soft(cover=0.6, color="#6a2c18", shade="#200a06", stretch=0.6, alpha=0.85)])
P["ashen"] = dict(stops=[(-90, "#3e3a33"), (0, "#cbbfa6"), (20, "#988e80"), (90, "#4f4b48")], horizon="#cbbfa6",
                  bodies=[dict(kind="eclipse", az=-20, el=24, size=3.2, color="#ffe0a0", dark="#1a1210", glow=0.4, glowSize=10, glowColor="#ffb860")],
                  clouds=[soft(cover=0.5, color="#b4a891", shade="#5f574e", stretch=0.5, alpha=0.85)])
P["kiln"] = dict(stops=[(-90, "#1b1714"), (0, "#8d8478"), (20, "#4f4944"), (90, "#1d1b1b")], horizon="#8d8478",
                 bodies=[dict(kind="eclipse", az=0, el=20, size=5, color="#ffcf8a", dark="#0a0807", glow=0.55, glowSize=12, glowColor="#ff9a40")],
                 clouds=[soft(cover=0.6, color="#5f5850", shade="#1f1c1a", alpha=0.8, stretch=0.5)])
P["irithyll"] = dict(stops=[(-90, "#0b1220"), (0, "#5a6c8c"), (20, "#27344f"), (90, "#0c1224")], horizon="#5a6c8c",
                     bodies=[dict(kind="moon", az=0, el=22, size=7, color="#e9eef6", glow=0.5, glowSize=14, glowColor="#9eb6e0")],
                     clouds=[soft(cover=0.3, color="#4a5c7c", shade="#1d2840", stretch=0.4, alpha=0.7)], stars=[dict(count=3000, bright=0.8)])
P["space"] = dict(stops=[(-90, "#020208"), (90, "#03030c")], nebula=[("#3b2a7a", 0.5, 1), ("#1a5a7a", 0.35, 1.7)],
                  stars=[dict(count=12000, bright=1.0, minEl=-89), dict(count=300, size=2, bright=0.9, seed=7, minEl=-89)], starMin=-90)
P["space_halo"] = dict(P["space"], bodies=[dict(kind="planet", az=-30, el=10, size=16, color="#6d8fb8", shade="#060a14", bands=True, ring="#c9c4b4", tilt=12, seed=3)])
P["rainbow_road"] = dict(stops=[(-90, "#05030f"), (90, "#070418")], nebula=[("#6a2a9a", 0.6, 1), ("#2a5aa8", 0.45, 1.8), ("#a8306a", 0.3, 2.6)],
                         stars=[dict(count=14000, bright=1, minEl=-89), dict(count=500, size=2, bright=1, color="#fff2c8", seed=3, minEl=-89)], starMin=-90)
P["zebes"] = dict(stops=[(-90, "#06060a"), (0, "#3a5a3a"), (15, "#1d2a28"), (90, "#09090f")], horizon="#3a5a3a",
                  nebula=[("#3a1a5a", 0.5, 1.2)], bodies=[dict(kind="planet", az=50, el=30, size=6, color="#b46a4a", shade="#120808", bands=True, seed=5)],
                  stars=[dict(count=3000, bright=0.8)])
P["lava_cave"] = dict(stops=[(-90, "#ff6a1a"), (-10, "#a8300e"), (0, "#6a1e0c"), (25, "#2a0c06"), (90, "#120504")], horizon="#6a1e0c",
                      clouds=[soft(cover=0.55, color="#5a1a0a", shade="#1a0604", alpha=0.85, stretch=0.6)])
P["agon"] = dict(stops=[(-90, "#6b4a22"), (0, "#f0c070"), (15, "#d89a50"), (60, "#9a7a6a"), (90, "#6a5a66")], horizon="#f0c070",
                 bodies=[sun(el=35, size=2.5, color="#fff0c0", glow=0.8, glowSize=16, glowColor="#ffcf70")], clouds=[soft(cover=0.3, color="#f8d8a0", shade="#a8784a", stretch=0.3)],
                 mountains=[dict(base=0.5, amp=6, freq=6, style="mesa", color="#9a6a3a", seed=81)])
P["temple_grounds"] = dict(stops=[(-90, "#2a3028"), (0, "#a8b0a0"), (20, "#6c7a74"), (90, "#3a4448")], horizon="#a8b0a0",
                           clouds=[soft(cover=0.7, color="#8a9890", shade="#38443f", alpha=0.9, stretch=0.6)])
P["metaverse"] = dict(stops=[(-90, "#100204"), (0, "#a01220"), (20, "#4a0612"), (90, "#120006")], horizon="#a01220",
                      clouds=[soft(cover=0.45, color="#ff3040", shade="#300008", alpha=0.6, stretch=0.4, freq=0.4)], stars=[dict(count=800, color="#ff9090", bright=0.6)])
P["dark_hour"] = dict(stops=[(-90, "#041008"), (0, "#4c8a52"), (20, "#1e4a2a"), (90, "#071810")], horizon="#4c8a52",
                      bodies=[dict(kind="moon", az=10, el=28, size=9, color="#fff6b0", glow=0.7, glowSize=16, glowColor="#d8f080")],
                      clouds=[soft(cover=0.3, color="#2c5a38", shade="#0c2414", alpha=0.6, stretch=0.4)])
P["tv_world"] = dict(stops=[(-90, "#1a0f18"), (0, "#e0a060"), (20, "#a06070"), (90, "#40304a")], horizon="#e0a060", haze=30,
                     clouds=[soft(cover=0.5, color="#ffc890", shade="#7a5060", alpha=0.6)])
P["tv_neon"] = dict(stops=[(-90, "#12041a"), (0, "#ff4fa8"), (15, "#7a1f8a"), (90, "#120626")], horizon="#ff4fa8",
                    nebula=[("#ff3fa0", 0.4, 1.5), ("#4040ff", 0.3, 2.3)], stars=[dict(count=1200, color="#ffd0f0", size=2, bright=0.7)])
P["tv_lab"] = dict(stops=[(-90, "#060a06"), (0, "#4aff7a"), (6, "#1a5a2a"), (90, "#020604")], horizon="#4aff7a",
                   stars=[dict(count=2500, color="#7aff9a", size=2, bright=0.6, minEl=-80)], starMin=-90)
P["heaven"] = dict(stops=[(-90, "#e8e0c8"), (0, "#fffaf0"), (40, "#fff3cf"), (90, "#ffe8a8")], horizon="#fffaf0",
                   bodies=[sun(el=60, size=3, color="#ffffff", glow=0.8, glowSize=30, glowColor="#fff2b0")], clouds=[soft(cover=0.5, color="#ffffff", shade="#f0e4c4")])
P["steam"] = dict(stops=[(-90, "#e0b0c0"), (0, "#ffe0ea"), (40, "#f0b8cc"), (90, "#d890b0")], horizon="#ffe0ea", haze=30,
                  clouds=[soft(cover=0.6, color="#fff0f4", shade="#e0a8c0", alpha=0.7)])
P["velvet_p4"] = dict(stops=[(-90, "#000418"), (0, "#1a3ca0"), (25, "#0a1a5a"), (90, "#00041a")], horizon="#1a3ca0",
                      stars=[dict(count=4000, color="#c0d8ff", bright=0.8)])
P["velvet_p5"] = dict(stops=[(-90, "#000818"), (0, "#1a4a7a"), (25, "#0a2040"), (90, "#000614")], horizon="#1a4a7a",
                      stars=[dict(count=1500, color="#a0e0ff", size=2, bright=0.5)])
P["inaba_dusk"] = dict(stops=[(-90, "#3a2a2a"), (0, "#ffcc90"), (8, "#f0a070"), (30, "#a88aa0"), (90, "#5a6a9a")], horizon="#ffcc90",
                       bodies=[sun(el=6, az=-10, size=2, color="#fff0c8", glow=0.9, glowSize=14, glowColor="#ff9a50")],
                       clouds=[soft(cover=0.4, color="#ffd0a0", shade="#9a6070", stretch=0.4)], mountains=[dict(base=0.5, amp=4, freq=5, style="hills", color="#5a5048", seed=91)])
P["shibuya_dusk"] = dict(stops=[(-90, "#2a1a24"), (0, "#ff9a6a"), (6, "#e66a5a"), (25, "#8a4a7a"), (90, "#2a2a5a")], horizon="#ff9a6a",
                         clouds=[soft(cover=0.35, color="#ffa88a", shade="#6a3a5a", stretch=0.35)], stars=[dict(count=600, bright=0.6)], starMin=45)
P["lethal"] = dict(stops=[(-90, "#20241f"), (0, "#a39a7c"), (20, "#6a6c62"), (90, "#30343a")], horizon="#a39a7c",
                   clouds=[soft(cover=0.65, color="#8a8674", shade="#383a36", alpha=0.9, stretch=0.6)])
P["interior_dark"] = dict(stops=[(-90, "#0a0a0c"), (0, "#2a2a2e"), (90, "#0c0c10")], horizon="#2a2a2e")
P["backrooms"] = dict(stops=[(-90, "#8a7a3a"), (0, "#d8c878"), (90, "#c4b468")], horizon="#d8c878", haze=40)
P["aperture"] = dict(stops=[(-90, "#9aa0a4"), (0, "#e8eef0"), (90, "#d0d8dc")], horizon="#e8eef0", haze=30)
P["aperture_old"] = dict(stops=[(-90, "#120e0a"), (0, "#4a3e30"), (30, "#241e18"), (90, "#0c0a08")], horizon="#4a3e30",
                         stars=[dict(count=600, color="#ffd890", size=2, bright=0.4)])
P["aperture_ruin"] = dict(stops=[(-90, "#2a3028"), (0, "#b8c4b0"), (40, "#8a9a88"), (90, "#5a6a5c")], horizon="#b8c4b0", haze=30)
P["kamurocho"] = dict(stops=[(-90, "#1a0c10"), (0, "#a8506a"), (8, "#5a2a4a"), (30, "#1e1430"), (90, "#08061a")], horizon="#a8506a",
                      clouds=[soft(cover=0.4, color="#5a3048", shade="#160c18", alpha=0.7, stretch=0.5)])
P["sea_night"] = dict(stops=[(-90, "#040810"), (-1, "#0c1828"), (0, "#2a3a5a"), (15, "#142040"), (90, "#040818")], horizon="#2a3a5a",
                      bodies=[dict(kind="moon", az=-40, el=20, size=2.4, color="#f4f0dc", glow=0.4, glowSize=12, glowColor="#7a90c0")],
                      stars=[dict(count=5000, bright=0.9)])
P["dalaran"] = dict(stops=[(-90, "#1a1036"), (0, "#c8a0e8"), (12, "#8a70c8"), (45, "#4a4aa0"), (90, "#1e2260")], horizon="#c8a0e8",
                    clouds=[soft(cover=0.4, color="#e0c8ff", shade="#6a50a0", stretch=0.5)], stars=[dict(count=1500, color="#e8d8ff", bright=0.6)], starMin=35,
                    mountains=[dict(base=0, amp=7, freq=5, color="#8a8ab0", top="#e8ecf8", topDepth=2.5, seed=101)])
P["ironforge"] = dict(stops=[(-90, "#4a5058"), (0, "#d8dee4"), (25, "#a2acb8"), (90, "#788494")], horizon="#d8dee4",
                      clouds=[soft(cover=0.6, color="#d0d6de", shade="#8a94a2")], mountains=[dict(base=1, amp=12, freq=5, color="#7a8592", top="#f2f5f8", topDepth=4, seed=111)],
                      stars=[dict(count=2500, color="#ffffff", size=2, bright=0.6, pow=1.5, minEl=-20, seed=4)], starMin=-30)
P["orgrimmar"] = dict(stops=[(-90, "#5a2a18"), (0, "#f0a868"), (15, "#d88a5a"), (60, "#a87a6a"), (90, "#7a6a7a")], horizon="#f0a868",
                      bodies=[sun(el=40, size=2, color="#fff0d0", glow=0.7, glowSize=16, glowColor="#ffb070")], clouds=[soft(cover=0.25, color="#ffd0a0", shade="#a8644a", stretch=0.3)], haze=10,
                      mountains=[dict(base=0.5, amp=6, freq=6, style="mesa", color="#a85a38", seed=121)])
P["stormwind"] = dict(P["clear_day"], mountains=[dict(base=0.5, amp=5, freq=6, style="hills", color="#4f6e48", seed=131)])
P["ishgard"] = dict(stops=[(-90, "#6a7480"), (0, "#e4e8ee"), (30, "#b8c2ce"), (90, "#8a96a6")], horizon="#e4e8ee",
                    clouds=[soft(cover=0.6, color="#e0e6ec", shade="#98a4b2")], stars=[dict(count=3000, color="#ffffff", size=2, bright=0.7, pow=1.3, minEl=-20, seed=6)], starMin=-30)
P["kugane"] = dict(stops=[(-90, "#2a2440"), (0, "#ffc0a0"), (8, "#f0909a"), (30, "#9a6ab0"), (90, "#2e3070")], horizon="#ffc0a0",
                   bodies=[sun(el=5, az=-15, size=2.2, color="#fff0d0", glow=0.9, glowSize=14, glowColor="#ff9a7a")],
                   clouds=[soft(cover=0.3, color="#ffc4b4", shade="#8a5a8a", stretch=0.3)])
P["gridania"] = dict(stops=[(-90, "#3a5a3a"), (0, "#e0f0d8"), (15, "#b0d8d0"), (60, "#78b0c8"), (90, "#5a98b8")], horizon="#e0f0d8",
                     bodies=[sun(el=45, glow=0.6, glowSize=18, glowColor="#f8ffd0")], clouds=[soft(cover=0.35, shade="#b8ccc4")],
                     mountains=[dict(base=0, amp=8, freq=8, style="hills", color="#3e6a3a", seed=141)])
P["crystarium"] = dict(stops=[(-90, "#c8c8d0"), (0, "#ffffff"), (40, "#f4f4fa"), (90, "#e8e8f4")], horizon="#ffffff",
                       clouds=[soft(cover=0.5, color="#ffffff", shade="#dcdce8", alpha=0.7)], haze=20)
P["uldah"] = dict(P["desert"], mountains=[dict(base=0.5, amp=5, freq=6, style="mesa", color="#b89068", seed=151)])
P["macalania"] = dict(stops=[(-90, "#0a1a2a"), (0, "#7ab0d8"), (20, "#2a5a8a"), (90, "#081830")], horizon="#7ab0d8",
                      stars=[dict(count=2500, color="#c0f0ff", size=2, bright=0.8, minEl=-30)], starMin=-40)
P["zanarkand"] = dict(stops=[(-90, "#2a1a2a"), (0, "#ffb890"), (8, "#f08a8a"), (30, "#8a5a9a"), (90, "#2a2a5a")], horizon="#ffb890",
                      bodies=[sun(el=3, az=0, size=2.6, color="#fff0d0", glow=1.0, glowSize=16, glowColor="#ff9060")],
                      stars=[dict(count=1500, color="#d8f8ff", size=2, bright=0.7, minEl=-5, seed=8)], starMin=-10)
P["guado"] = dict(stops=[(-90, "#060818"), (0, "#3a3a7a"), (30, "#161a40"), (90, "#04060f")], horizon="#3a3a7a",
                  stars=[dict(count=2500, color="#a8e8ff", size=2, bright=0.8, minEl=-30)], starMin=-40)
P["great_sea"] = dict(stops=[(-90, "#0a3a8a"), (-1, "#1a5ab8"), (0, "#e8f6ff"), (8, "#9ad8ff"), (40, "#3aa0f8"), (90, "#1a78f0")], horizon="#e8f6ff",
                      bodies=[sun(el=50, glow=0.5)], clouds=[dict(style="puffy", cover=0.32, color="#ffffff", shade="#c8dcf0", freq=0.84, fade=10, stretch=0.7)])
P["spyro"] = dict(stops=[(-90, "#3a6a2a"), (0, "#f8d070"), (6, "#c8e0a0"), (30, "#7ab8e8"), (90, "#4a7ad8")], horizon="#f8d070",
                  clouds=[soft(cover=0.3, color="#ffd8e8", shade="#c890b8", stretch=0.4)])
P["bikini_bottom"] = dict(stops=[(-90, "#0a4a6a"), (0, "#5ab8d8"), (40, "#3aa0e0"), (90, "#8ae0ff")], horizon="#5ab8d8", rays=("#e8ffff", 0.35),
                          clouds=[dict(style="puffy", cover=0.17, color="#ffd8f0", shade="#a8e8b0", freq=2.24, fade=10, alpha=0.75)])
P["congo"] = dict(stops=[(-90, "#3a2a1a"), (0, "#ffc070"), (10, "#f09060"), (40, "#a06a8a"), (90, "#4a4a8a")], horizon="#ffc070",
                  bodies=[sun(el=6, size=3, color="#fff0b0", glow=0.9, glowSize=16, glowColor="#ff9a40")],
                  mountains=[dict(base=0, amp=5, freq=10, style="hills", color="#2a3a1a", seed=161)])
P["dream_land"] = dict(stops=[(-90, "#7ab0e8"), (0, "#e8f4ff"), (10, "#a8d8ff"), (90, "#4a9af0")], horizon="#e8f4ff",
                       clouds=[dict(style="puffy", cover=0.37, color="#ffffff", shade="#d0e4f8", freq=1.12, fade=12)])
P["battlefield"] = dict(stops=[(-90, "#1a1030"), (0, "#e0a0c0"), (10, "#a070b0"), (40, "#4a3a8a"), (90, "#14143a")], horizon="#e0a0c0",
                        stars=[dict(count=3000, bright=0.8)], starMin=20, clouds=[soft(cover=0.3, color="#f0b8d8", shade="#5a3a7a", stretch=0.4, alpha=0.7)])
P["fountain"] = dict(stops=[(-90, "#0a0820"), (0, "#6a4aa8"), (20, "#2a1a6a"), (90, "#080420")], horizon="#6a4aa8",
                     nebula=[("#a050c0", 0.35, 1.3)], stars=[dict(count=6000, bright=1), dict(count=300, size=2, color="#fff0a0", bright=1, seed=2)])
P["crash_hub"] = dict(stops=[(-90, "#08041a"), (0, "#3a2a7a"), (90, "#0a0626")], horizon="#3a2a7a",
                      nebula=[("#c040ff", 0.4, 1), ("#40a0ff", 0.3, 2)], stars=[dict(count=5000, bright=0.9, minEl=-80)], starMin=-90)
P["great_wall"] = dict(stops=[(-90, "#3a2a20"), (0, "#ffd090"), (8, "#f0a060"), (30, "#b07a70"), (90, "#4a4a70")], horizon="#ffd090",
                       bodies=[sun(el=8, size=2.4, color="#fff0c0", glow=0.9, glowSize=14, glowColor="#ff9a50")],
                       mountains=[dict(base=0.5, amp=6, freq=6, color="#7a5a5a", seed=171), dict(base=0, amp=3, freq=10, color="#4a3a3a", seed=172)])
P["red_mountain"] = dict(stops=[(-90, "#2a0a04"), (0, "#ff9a50"), (10, "#e06030"), (35, "#8a3a3a"), (90, "#3a1a2a")], horizon="#ff9a50",
                         clouds=[soft(cover=0.5, color="#a04a3a", shade="#3a1410", alpha=0.85, stretch=0.5)],
                         mountains=[dict(base=0, amp=8, freq=6, color="#5a2010", seed=181)])
P["egg_carrier"] = dict(stops=[(-90, "#1a5a9a"), (-1, "#3a7ab8"), (0, "#e8f4ff"), (8, "#a8d8ff"), (50, "#3a8ae8"), (90, "#1a6ad8")], horizon="#e8f4ff",
                        bodies=[sun(el=40, glow=0.5)], clouds=[soft(cover=0.4, freq=0.35)])
P["halo_canyon"] = dict(stops=[(-90, "#6a7a8a"), (0, "#dde8f0"), (12, "#a8c8e4"), (60, "#5a90c8"), (90, "#4a7ab8")], horizon="#dde8f0",
                        bodies=[sun(el=40)], clouds=[soft(cover=0.4)],
                        mountains=[dict(base=1, amp=9, freq=5, color="#8a9a8a", seed=191), dict(base=0, amp=4, freq=9, color="#4a5a3e", seed=192)])
P["reach"] = dict(stops=[(-90, "#3a4048"), (0, "#cdd4d8"), (15, "#9aaab8"), (60, "#5a7090"), (90, "#3a4a68")], horizon="#cdd4d8",
                  bodies=[sun(el=30, size=1.2, glow=0.4)], clouds=[soft(cover=0.5, shade="#8a96a4", stretch=0.6)],
                  mountains=[dict(base=1, amp=10, freq=5, color="#6a7480", top="#c8d0d8", topDepth=3, seed=201)])
P["guardian"] = dict(stops=[(-90, "#2a3a30"), (0, "#c8dcd0"), (20, "#8ab0a8"), (90, "#4a7080")], horizon="#c8dcd0", haze=15,
                     bodies=[sun(el=35, glow=0.6, glowSize=20)], clouds=[soft(cover=0.4, color="#e8f0ec", shade="#90a8a0")])
P["deadlock"] = dict(stops=[(-90, "#1a1420"), (0, "#d0a080"), (8, "#a07a7a"), (30, "#4a4a6a"), (90, "#1a1c34")], horizon="#d0a080",
                     clouds=[soft(cover=0.45, color="#9a7a7a", shade="#2a2234", stretch=0.5)], stars=[dict(count=500, bright=0.5)], starMin=50)
P["kings_row"] = dict(stops=[(-90, "#0c1018"), (0, "#6a6a7a"), (10, "#3a4258"), (40, "#1a2238"), (90, "#0a0e1a")], horizon="#6a6a7a",
                      clouds=[soft(cover=0.6, color="#3a4258", shade="#121624", alpha=0.85, stretch=0.6)])
P["lijiang"] = dict(stops=[(-90, "#0a0618"), (0, "#a05a6a"), (10, "#4a2a5a"), (40, "#1a1438"), (90, "#06061a")], horizon="#a05a6a",
                    stars=[dict(count=2500, bright=0.7), dict(count=150, size=2, color="#ffb060", bright=1, seed=5, minEl=8)])
P["dorado"] = dict(stops=[(-90, "#2a1a30"), (0, "#ffb080"), (6, "#f08090"), (25, "#9a5aa0"), (90, "#2a2a6a")], horizon="#ffb080",
                   clouds=[soft(cover=0.3, color="#ffb0a0", shade="#7a4a8a", stretch=0.35)], stars=[dict(count=800, bright=0.6)], starMin=40,
                   mountains=[dict(base=0, amp=4, freq=6, style="hills", color="#4a3048", seed=211)])
P["hanamura"] = dict(stops=[(-90, "#8aa0b8"), (0, "#fbeef0"), (10, "#d8e4f4"), (50, "#90b8e8"), (90, "#6a9ee0")], horizon="#fbeef0",
                     bodies=[sun(el=40)], clouds=[soft(cover=0.35, color="#ffffff", shade="#e0c8d8")],
                     stars=[dict(count=1500, color="#ffc0d8", size=2, bright=0.6, pow=1.2, minEl=-20, seed=12)], starMin=-30,
                     mountains=[dict(base=0, amp=5, freq=5, color="#8a9ab8", seed=221)])
P["route66"] = dict(P["tf2_desert"], stops=[(-90, "#a87850"), (0, "#ffe4b8"), (8, "#e8d8c0"), (45, "#80b0d8"), (90, "#5a98d0")], horizon="#ffe4b8")
P["anubis"] = dict(P["desert"], mountains=[dict(base=0, amp=3, freq=8, style="hills", color="#c8a070", seed=231)])
P["gibraltar"] = dict(P["mediterranean"], mountains=[dict(base=0, amp=7, freq=4, color="#8a9088", seed=241)])
P["kokiri"] = dict(stops=[(-90, "#2a4a2a"), (0, "#f0f0c8"), (12, "#b8e0b8"), (60, "#78b8d8"), (90, "#5aa0d0")], horizon="#f0f0c8",
                   bodies=[sun(el=45, glow=0.6, glowSize=18, glowColor="#ffffd0")], clouds=[dict(style="puffy", cover=0.27, color="#ffffff", shade="#d8e8d0", freq=1.12)],
                   stars=[dict(count=800, color="#fffff0", size=2, bright=0.5, minEl=-10, seed=13)], starMin=-20)
P["hyrule_day"] = dict(P["dream_land"], mountains=[dict(base=0, amp=6, freq=5, color="#6a7a5a", seed=251)])
P["luigi_circuit"] = dict(P["dream_land"], mountains=[dict(base=0, amp=4, freq=6, style="hills", color="#5aa04a", seed=261)])
P["factory"] = dict(stops=[(-90, "#2a2420"), (0, "#a8a090"), (25, "#787068"), (90, "#4a4440")], horizon="#a8a090",
                    clouds=[soft(cover=0.6, color="#8a8478", shade="#3a3430", stretch=0.6)])


RULES = [  # (game regex, name regex, preset): the first that matches
    ("Minecraft", "", "minecraft"),
    ("Counter-Strike", "dust|mirage", "desert"),
    ("Counter-Strike", "inferno", "golden_hour"),
    ("Counter-Strike", "nuke", "overcast"),
    ("Counter-Strike", "cobble", "sea_overcast"),
    ("Counter-Strike", "office", "snow_night"),
    ("Counter-Strike", "", "source_day"),
    ("Crash", "hub", "crash_hub"), ("Crash", "orient", "great_wall"), ("Crash", "tiny", "golden_hour"), ("Crash", "", "anime_day"),
    ("DOOM", "", "doom"),
    ("^Dark Souls$", "blight", "blighttown"),
    ("Dark Souls II$", "majula", "majula"), ("Dark Souls II$", "heide|aerie", "heide"), ("Dark Souls II$", "iron keep", "ironkeep"),
    ("Dark Souls II$", "forest", "golden_hour"), ("Dark Souls II$", "", "ds_dusk"),
    ("Dark Souls III", "kiln", "kiln"), ("Dark Souls III", "irithyll|anor", "irithyll"), ("Dark Souls III", "", "ashen"),
    ("Deadlock", "", "deadlock"),
    ("Donkey Kong", "", "tropical"),
    ("Final Fantasy X", "guado", "guado"), ("Final Fantasy X", "macalania", "macalania"), ("Final Fantasy X", "zanarkand", "zanarkand"),
    ("Final Fantasy X", "", "tropical"),
    ("XIV", "ishgard|foundation", "ishgard"), ("XIV", "kugane", "kugane"), ("XIV", "gridania", "gridania"), ("XIV", "crystarium", "crystarium"),
    ("XIV", "ul'dah", "uldah"), ("XIV", "limsa", "mediterranean"), ("XIV", "", "clear_day"),
    ("GTA", "", "city_haze"),
    ("Garry", "", "source_day"),
    ("^Half-Life$", "", "source_day"), ("Half-Life 2", "", "city17"),
    ("^Halo$", "pillar", "space_halo"), ("^Halo$", "", "halo_canyon"),
    ("Halo 3", "guardian", "guardian"), ("Halo 3", "", "tropical"),
    ("Halo: Reach", "", "reach"),
    ("Kingdom Hearts$", "traverse", "traverse_town"), ("Kingdom Hearts$", "seashore", "anime_sunset"), ("Kingdom Hearts$", "pooh", "dream_land"),
    ("Kingdom Hearts 2", "", "castle_night"),
    ("Lethal", "titan", "snow_night"), ("Lethal", "interior|facility", "interior_dark"), ("Lethal", "", "lethal"),
    ("Mario Kart", "rainbow", "rainbow_road"), ("Mario Kart", "factory", "factory"), ("Mario Kart", "luigi", "luigi_circuit"), ("Mario Kart", "", "anime_day"),
    ("Metal Gear", "tanker", "storm_night"), ("Metal Gear", "federal", "nyc_dusk"), ("Metal Gear", "", "sea_overcast"),
    ("^Metroid Prime$", "magmoor", "lava_cave"), ("^Metroid Prime$", "", "space"),
    ("Metroid Prime 2", "agon", "agon"), ("Metroid Prime 2", "", "temple_grounds"),
    ("Need for Speed", "", "rockport"),
    ("Ocarina", "kokiri", "kokiri"), ("Ocarina", "", "hyrule_day"),
    ("Overwatch", "dorado", "dorado"), ("Overwatch", "eichenwalde", "eichenwalde"), ("Overwatch", "hanamura", "hanamura"),
    ("Overwatch", "hollywood", "clear_day"), ("Overwatch", "ilios", "mediterranean"), ("Overwatch", "king", "kings_row"),
    ("Overwatch", "lijiang", "lijiang"), ("Overwatch", "route", "route66"), ("Overwatch", "anubis", "anubis"), ("Overwatch", "gibraltar", "gibraltar"),
    ("Persona 3", "rooftop", "dark_hour"), ("Persona 3", "", "anime_day"),
    ("Persona 4", "heaven", "heaven"), ("Persona 4", "marukyu", "tv_neon"), ("Persona 4", "laboratory", "tv_lab"), ("Persona 4", "bathhouse", "steam"),
    ("Persona 4", "velvet", "velvet_p4"), ("Persona 4", "dojima", "inaba_dusk"), ("Persona 4", "", "anime_day"),
    ("Persona 5", "kamoshida", "metaverse"), ("Persona 5", "velvet", "velvet_p5"), ("Persona 5", "shibuya|leblanc", "shibuya_dusk"), ("Persona 5", "", "anime_day"),
    ("^Portal$", "", "aperture"),
    ("Portal 2", "old aperture", "aperture_old"), ("Portal 2", "destroyed|wakeup", "aperture_ruin"), ("Portal 2", "", "aperture"),
    ("Resident Evil", "castle", "castle_night"), ("Resident Evil", "", "gloomy"),
    ("Silent Hill", "otherworld", "otherworld"), ("Silent Hill", "", "silent_hill"),
    ("Sonic", "red mountain", "red_mountain"), ("Sonic", "speed highway", "nyc_dusk"), ("Sonic", "egg carrier", "egg_carrier"), ("Sonic", "", "anime_day"),
    ("SpongeBob", "", "bikini_bottom"),
    ("Spyro", "", "spyro"),
    ("Super Smash Bros\\.$", "congo", "congo"), ("Super Smash Bros\\.$", "zebes", "zebes"), ("Super Smash Bros\\.$", "", "dream_land"),
    ("Melee", "battlefield", "battlefield"), ("Melee", "fountain", "fountain"), ("Melee", "", "anime_day"),
    ("Team Fortress", "harvest", "tf2_harvest"), ("Team Fortress", "lumberyard|sawmill|upward|hightower", "alpine"), ("Team Fortress", "", "tf2_desert"),
    ("Backrooms", "metro", "interior_dark"), ("Backrooms", "", "backrooms"),
    ("Umamusume", "night|starlight", "night_stars"), ("Umamusume", "new year|summer festival|riverbank", "anime_sunset"),
    ("Umamusume", "beach", "tropical"), ("Umamusume", "", "anime_day"),
    ("Wind Waker", "", "great_sea"),
    ("Warcraft", "dalaran", "dalaran"), ("Warcraft", "ironforge", "ironforge"), ("Warcraft", "orgrimmar", "orgrimmar"), ("Warcraft", "", "stormwind"),
    ("Yakuza", "cruise", "sea_night"), ("Yakuza", "", "kamurocho"),
    ("Escape from Tarkov", "factory|lab|labyrinth", "city17"),
    ("Escape from Tarkov", "icebreaker|boreas", "sea_overcast"),
    ("Escape from Tarkov", "", "city17"),
    ("Grand Theft Auto IV", "", "nyc_dusk"),
    ("Call of Duty", "", "interior_dark"),
    ("Jet Set Radio Future", "", "anime_day"),
    ("Cyberpunk", "", "nyc_dusk"),
    ("Minecraft", "", "clear_day"),
]


def preset_for(stage):
    for g, n, p in RULES:
        if re.search(g, stage["game"], re.I) and re.search(n, stage["name"], re.I):
            return p
    return "clear_day"


def build(name):
    spec = P[name]
    img = render(spec)
    os.makedirs(SKY_DIR, exist_ok=True)
    out = os.path.join(SKY_DIR, name + ".webp")
    Image.fromarray((img * 255 + 0.5).clip(0, 255).astype(np.uint8)).save(out, "WEBP", quality=86, method=6)
    print(f"{name}: {os.path.getsize(out) // 1024} KB", flush=True)
    return out


def horizon_of(name):
    spec = P[name]
    h = spec.get("horizon")
    if not h:
        stops = sorted(spec["stops"]); sel = [s[0] for s in stops]
        c = [float(np.interp(0, sel, [rgb(s[1])[k] for s in stops])) for k in range(3)]
        return [round(x, 4) for x in c]
    return [round(float(x), 4) for x in rgb(h)]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    stages = json.load(open(LISTING, encoding="utf-8"))
    used = sorted({preset_for(s) for s in stages if s["id"] not in OWN_SKY})
    for name in ([] if "--list" in sys.argv else args or used):
        build(name)
    if not args:
        for s in stages:
            if s["id"] in OWN_SKY:
                s.pop("skybox", None); continue
            p = preset_for(s)
            s["skybox"] = {"file": f"stages/sky/{p}.webp", "fog": horizon_of(p)}
            if [round(c, 3) for c in s["look"]["fog"]["color"]] not in PLACER_FOG:
                del s["skybox"]["fog"]  # the game's own fog (Dark Souls builds): keep it, the horizon blends to it
            base = re.sub(r"-[23]$", "", s["id"])
            sj = os.path.join(ROOT, "Maps", base, "stage.json")
            if os.path.exists(sj):  # so a rebuild keeps it
                st = json.load(open(sj, encoding="utf-8"))
                if st.get("skybox") != s["skybox"]:
                    st["skybox"] = s["skybox"]
                    with open(sj, "w", encoding="utf-8") as fh:
                        json.dump(st, fh, indent=2, ensure_ascii=False); fh.write("\n")
        with open(LISTING, "w", encoding="utf-8") as fh:
            json.dump(stages, fh, indent=1, ensure_ascii=False); fh.write("\n")
        for f in os.listdir(SKY_DIR):  # presets no stage uses any more
            if f.endswith(".webp") and f[:-5] not in used:
                os.remove(os.path.join(SKY_DIR, f))
        print(f"{len(used)} skies for {len(stages)} stages")
    if "--sheet" in sys.argv:
        names = args or used
        tiles = [Image.open(os.path.join(SKY_DIR, n + ".webp")).resize((512, 256)) for n in names]
        cols = 4; rows = (len(tiles) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * 512, rows * 276), "white")
        from PIL import ImageDraw
        d = ImageDraw.Draw(sheet)
        for i, (n, t) in enumerate(zip(names, tiles)):
            x, y = i % cols * 512, i // cols * 276
            sheet.paste(t, (x, y + 20)); d.text((x + 4, y + 4), n, fill="black")
        sheet.save(os.environ.get("SKY_SHEET", "sky-sheet.png"))


if __name__ == "__main__":
    main()
