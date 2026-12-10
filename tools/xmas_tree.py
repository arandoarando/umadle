"""Custom tall outfit: Symboli Rudolf in a Christmas-tree costume (a fan joke, not in the game).

    tools/.venv/Scripts/python tools/xmas_tree.py
        -> site/tall/1017 Symboli Rudolf - Christmas Tree.glb (then tall.write_indexes)

Base: her tall Swimsuit model (bare arms, head, tail, skeleton, extras). Its legs below the hem are
swapped for the Emperor's Path legs (black thigh-highs and shoes). The tree is generated here: a top
cone whose axis leans back behind her head (her whole head, hair and ears sit in front of it, as in
the art; it's open at the front from under her chin up), two tiers with jagged leaf hems, a fur trim,
a bead garland, baubles, candy canes, a bow under her chin, a gingerbread man and a star. It's
skinned by height (top to Head, tiers to Chest/Spine/Hip, hem partly to the thighs; baubles move
whole) and drawn unlit like the game's materials, with shading painted into its textures. Geometry
is built in Blender axes (z up, -y front) and converted to glTF.

Changes to the base: no arms (the costume hides them in the art; here they only clipped through the
tree); ears stretched a little; long back hair dropped (it swung out through the tree); her clothes
removed (her shoulders poked out of the tree); tail springs limited so it hangs below the hem.
"""
import io
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
TALL = ROOT / "site" / "tall"
BASE = TALL / "1017 Symboli Rudolf - Swimsuit.glb"
LEGS = TALL / "1017 Symboli Rudolf - Emperor's Path.glb"
OUT = TALL / "1017 Symboli Rudolf - Christmas Tree.glb"
LEG_CUT = 0.80  # legs below this height come from LEGS (hidden under the tree's hem)
YC = 0.04       # the tree's axis (body centre, Blender y)
RNG = np.random.default_rng(1225)
EAR_SCALE = 1.15          # her ears, stretched from their base so they poke through the hood
ARM_BONES = ("Arm_", "ShoulderRoll_", "Elbow_", "ArmRoll_", "Wrist_", "Hand_", "Index_", "Middle_", "Ring_",
             "Pinky_", "Thumb_")
TAIL_LIMIT = 25  # degrees each tail spring may swing
RIM_Y = 0.05  # the hood is cut away in front of this plane (Blender y), just over the back of her ears...
RIM_TILT = 0.35  # ...which leans forward below her ears, so the edge wraps down behind her jaw to the collar


def rim_y(z):
    return RIM_Y - RIM_TILT * np.maximum(1.52 - np.asarray(z, float), 0)


def open_z(x):
    """Bottom edge of the opening: the collar, just under her chin."""
    return 1.335 + 0.02 * np.clip(np.abs(np.asarray(x, float)) / 0.18, 0, 1) ** 2


# ---------------------------------------------------------------- GLB I/O
def read_glb(path):
    b = path.read_bytes()
    jl = struct.unpack("<I", b[12:16])[0]
    j = json.loads(b[20:20 + jl])
    bl = struct.unpack("<I", b[20 + jl:24 + jl])[0]
    return j, bytes(b[28 + jl:28 + jl + bl])


DT = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def acc(j, binary, i):
    a = j["accessors"][i]
    bv = j["bufferViews"][a["bufferView"]]
    assert "byteStride" not in bv
    dt, n = DT[a["componentType"]], NC[a["type"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    arr = np.frombuffer(binary, dt, a["count"] * n, off)
    return arr.reshape(-1, n) if n > 1 else arr


class Writer:
    def __init__(self, j, binary):
        self.j, self.bin = j, bytearray(binary)

    def view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        bv = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target:
            bv["target"] = target
        self.bin += data
        self.j["bufferViews"].append(bv)
        return len(self.j["bufferViews"]) - 1

    def accessor(self, arr, kind, target=34962):
        arr = np.ascontiguousarray(arr)
        ct = {np.dtype(np.float32): 5126, np.dtype(np.uint32): 5125, np.dtype(np.uint16): 5123}[arr.dtype]
        a = {"bufferView": self.view(arr.tobytes(), target), "componentType": ct,
             "count": len(arr), "type": kind}
        if kind == "VEC3" and arr.dtype == np.float32:
            a["min"], a["max"] = arr.min(0).tolist(), arr.max(0).tolist()
        self.j["accessors"].append(a)
        return len(self.j["accessors"]) - 1

    def texture(self, image, name):
        buf = io.BytesIO()
        image.save(buf, "WEBP", lossless=True, exact=True)
        self.j["images"].append({"bufferView": self.view(buf.getvalue()), "mimeType": "image/webp", "name": name})
        self.j["textures"].append({"sampler": 0, "extensions": {"EXT_texture_webp": {"source": len(self.j["images"]) - 1}}})
        return len(self.j["textures"]) - 1

    def material(self, name, tex, double=False):
        m = {"name": name, "extensions": {"KHR_materials_unlit": {}},
             "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0, "roughnessFactor": 1,
                                      "baseColorTexture": {"index": tex}}, "alphaMode": "OPAQUE"}
        if double:
            m["doubleSided"] = True
        self.j["materials"].append(m)
        return len(self.j["materials"]) - 1

    def primitive(self, mesh, pos, nrm, uv, joints, weights, tris, material):
        self.j["meshes"][0]["primitives"].append({
            "attributes": {"POSITION": self.accessor(pos.astype(np.float32), "VEC3"),
                           "NORMAL": self.accessor(nrm.astype(np.float32), "VEC3"),
                           "TEXCOORD_0": self.accessor(uv.astype(np.float32), "VEC2"),
                           "JOINTS_0": self.accessor(joints.astype(np.uint16), "VEC4"),
                           "WEIGHTS_0": self.accessor(weights.astype(np.float32), "VEC4")},
            "indices": self.accessor(tris.astype(np.uint32).ravel(), "SCALAR", 34963), "material": material})

    def save(self, path):
        while len(self.bin) % 4:
            self.bin.append(0)
        self.j["buffers"] = [{"byteLength": len(self.bin)}]
        js = json.dumps(self.j, ensure_ascii=False, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        out = (struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(self.bin))
               + struct.pack("<II", len(js), 0x4E4F534A) + js
               + struct.pack("<II", len(self.bin), 0x004E4942) + bytes(self.bin))
        path.write_bytes(out)


# ---------------------------------------------------------------- mesh building (Blender axes)
class Mesh:
    def __init__(self):
        self.pos, self.uv, self.tris, self.pivot, self.rigid = [], [], [], [], []

    def add(self, pos, uv, tris, rigid=False):
        """rigid: the piece is skinned as a whole at its centre (baubles), not per vertex."""
        pos_ = np.asarray(pos, float)
        self.pivot.append(np.broadcast_to(pos_.mean(0), pos_.shape) if rigid else pos_)
        self.rigid.append(rigid)
        self.pos.append(np.asarray(pos, float))
        self.uv.append(np.asarray(uv, float))
        self.tris.append(np.asarray(tris, int))  # local; offset in arrays()

    def deform(self, field):
        """Moves every vertex by field(points) -> points; a rigid piece moves as a whole with its centre."""
        for i, rigid in enumerate(self.rigid):
            if rigid:
                c = self.pivot[i][:1]
                d = field(c) - c
                self.pos[i] = self.pos[i] + d
                self.pivot[i] = np.broadcast_to(c + d, self.pos[i].shape)
            else:
                self.pos[i] = field(self.pos[i])
                self.pivot[i] = self.pos[i]

    def arrays(self):
        base = np.cumsum([0] + [len(p) for p in self.pos[:-1]])
        tris = np.concatenate([t.reshape(-1, 3) + b for t, b in zip(self.tris, base)])
        return np.concatenate(self.pos), np.concatenate(self.uv), tris, np.concatenate(self.pivot)


def grid_tris(rows, cols, wrap=True):
    """Quads over a (rows+1) x (cols+1) vertex grid (the last column duplicates the first for UV wrap)."""
    t = []
    for r in range(rows):
        for c in range(cols):
            a, b = r * (cols + 1) + c, r * (cols + 1) + c + 1
            d, e = a + cols + 1, b + cols + 1
            t += [(a, d, b), (b, d, e)]
    return t


def smooth(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


HOOD_BACK = 0.11  # the top cone's axis sits this far behind her body's, so her head is in front of it


def axis_y(z):
    """The tree's axis (Blender y) at height z: the body's centre, moving back behind the head above the shoulders."""
    return YC + HOOD_BACK * smooth((np.asarray(z, float) - 1.28) / 0.18)


def revolve(profile, cols, jag=None, ellip=(1.0, 0.88), uv_rows=None, cut=None):
    """Surface of revolution around (0, YC). profile: [(z, r)] top to bottom. jag(theta, t) -> (dz, dr)
    for the hem row. theta=0 faces front (-y). Returns pos, uv, tris."""
    rows = len(profile) - 1
    th = np.linspace(0, 2 * np.pi, cols + 1)
    pos, uv = [], []
    for i, (z, r) in enumerate(profile):
        t = i / rows
        dz, dr = jag(th, t) if jag else (0, 0)
        rr = r + dr
        x = np.sin(th) * rr * ellip[0]
        zz = np.full_like(th, z) + dz
        y = axis_y(zz) - np.cos(th) * rr * ellip[1]
        pos.append(np.stack([x, y, zz], 1))
        uv.append(np.stack([th / (2 * np.pi) * (cols // 27), np.full_like(th, uv_rows[i] if uv_rows else t)], 1))
    pos, uv = np.concatenate(pos), np.concatenate(uv)
    tris = np.array(grid_tris(rows, cols))
    if cut is not None:
        cen = pos[tris].mean(1)
        tris = tris[~cut(cen)]
    return pos, uv, tris


def leaf_jag(n, depth, flare, seed):
    rng = np.random.default_rng(seed)
    phase = rng.uniform(0, 2 * np.pi)
    wob = rng.uniform(0.75, 1.25, n)

    def jag(th, t):
        k = (th * n / (2 * np.pi) + phase / (2 * np.pi)) % n
        idx = np.floor(k).astype(int) % n
        f = k - np.floor(k)
        tip = (1 - np.abs(2 * f - 1)) ** 1.6 * wob[idx]  # 1 at a leaf tip, 0 between
        w = smooth((t - 0.55) / 0.45)  # only near the hem
        return -depth * tip * w, flare * tip * w
    return jag


def tier(z_top, r_top, z_bot, r_bot, rows, cols, n_leaf, depth, flare, seed, bulge=0.85, cut=None):
    prof = []
    for i in range(rows + 1):
        t = i / rows
        prof.append((z_top + (z_bot - z_top) * t, r_top + (r_bot - r_top) * t ** bulge))
    return revolve(prof, cols, leaf_jag(n_leaf, depth, flare, seed), cut=cut)


def surface_point(profile_fn, th, t, lift=0.0):
    """Point on a tier surface at angle th, parameter t, pushed out along the horizontal normal."""
    z, r = profile_fn(t)
    r += lift
    return np.array([np.sin(th) * r, float(axis_y(z)) - np.cos(th) * r * 0.88, z])


def uv_sphere(center, radius, scale=(1, 1, 1), seg=12, rings=8, uv_box=(0, 0, 1, 1), rot=None):
    pos, uv = [], []
    u0, v0, u1, v1 = uv_box
    for i in range(rings + 1):
        ph = np.pi * i / rings
        for k in range(seg + 1):
            th = 2 * np.pi * k / seg
            p = np.array([np.sin(ph) * np.cos(th), np.sin(ph) * np.sin(th), np.cos(ph)]) * radius * np.array(scale)
            if rot is not None:
                p = rot @ p
            pos.append(center + p)
            uv.append((u0 + (u1 - u0) * k / seg, v0 + (v1 - v0) * i / rings))
    return np.array(pos), np.array(uv), np.array(grid_tris(rings, seg))


def tube(path, radius_fn, seg=8, uv_box=(0, 0, 1, 1), uv_len=1.0):
    """Tube along path (N,3); radius_fn(s in 0..1) -> radius. Ends left open (they sit in the tree)."""
    path = np.asarray(path, float)
    n = len(path)
    tang = np.gradient(path, axis=0)
    tang /= np.linalg.norm(tang, axis=1, keepdims=True)
    ref = np.array([0, 0, 1.0])
    pos, uv = [], []
    seglen = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
    u0, v0, u1, v1 = uv_box
    for i in range(n):
        tg = tang[i]
        a = np.cross(tg, ref)
        if np.linalg.norm(a) < 1e-4:
            a = np.cross(tg, [1, 0, 0])
        a /= np.linalg.norm(a)
        b = np.cross(tg, a)
        r = radius_fn(i / (n - 1))
        for k in range(seg + 1):
            th = 2 * np.pi * k / seg
            pos.append(path[i] + (a * np.cos(th) + b * np.sin(th)) * r)
            uv.append((u0 + (u1 - u0) * k / seg, v0 + (v1 - v0) * (seglen[i] / seglen[-1]) * uv_len))
    return np.array(pos), np.array(uv), np.array(grid_tris(n - 1, seg))[:, ::-1]  # outward-facing


def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def rot_y(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


# ---------------------------------------------------------------- textures
def needles(size=512):
    """Tileable (horizontally) fir texture: v=0 under the tier above (shadowed), v=1 at the hem."""
    w = h = size
    dark, mid, light = np.array([24, 84, 34]), np.array([46, 132, 46]), np.array([92, 178, 70])

    def shade(vv, k):  # tier gradient: shadowed under the tier above, lighter toward the hem
        c = dark + (mid - dark) * smooth(vv / 0.3) if vv < 0.3 else mid + (light - mid) * smooth((vv - 0.3) / 0.6)
        return tuple(int(x) for x in np.clip(c * k, 0, 255))

    img = Image.new("RGB", (w, h), shade(0, 0.8))
    d = ImageDraw.Draw(img)
    rng = np.random.default_rng(7)
    rows, per_row = 6, 4
    for row in range(-1, rows + 1):  # top rows first, so each row of tufts overlaps the one above
        cy = (row + 0.5) * h / rows
        for k in range(per_row):
            cx = (k + 0.5 * (row % 2) + rng.uniform(-0.12, 0.12)) * w / per_row
            tw, th = w / per_row * rng.uniform(0.62, 0.75), h / rows * rng.uniform(1.25, 1.5)
            vv = min(max(cy / h, 0), 1)
            tips = []
            n = 11
            for i in range(n + 1):
                a = math.radians(-70 + 140 * i / n)
                r = 1.0 if i % 2 == 0 else 0.72
                tips.append((math.sin(a) * tw * r, math.cos(a) * th * r))
            for ox in (-w, 0, w):
                top = (cx + ox, cy - th * 0.45)
                poly = [top] + [(top[0] + x, top[1] + y) for x, y in tips]
                d.polygon(poly, fill=shade(vv, 0.9))
                inner = [top] + [(top[0] + x * 0.78 + tw * 0.06, top[1] + y * 0.86 + th * 0.04) for x, y in tips]
                d.polygon(inner, fill=shade(vv, 1.08))
                for x, y in tips[1:-1:2]:  # needle lines from the stem to the notches
                    d.line([(top[0], top[1] + th * 0.1), (top[0] + x * 0.9, top[1] + y * 0.9)], fill=shade(vv, 0.72), width=2)
    return img.filter(ImageFilter.SMOOTH)


ATLAS = 512
# atlas cells (u0, v0, u1, v1), each a 128px cell in a 4x4 grid
CELLS = {name: ((i % 4) / 4, (i // 4) / 4, (i % 4 + 1) / 4, (i // 4 + 1) / 4) for i, name in enumerate(
    ["gold", "blue", "teal", "pink", "red", "fur", "cane", "ginger", "star", "bead", "pinkbow"])}


def inset(box, m=0.012):
    u0, v0, u1, v1 = box
    return (u0 + m, v0 + m, u1 - m, v1 - m)


def atlas():
    img = Image.new("RGB", (ATLAS, ATLAS), (255, 255, 255))
    c = ATLAS // 4

    def ball(name, top, midc, low):
        u0, v0 = int(CELLS[name][0] * ATLAS), int(CELLS[name][1] * ATLAS)
        for y in range(c):
            t = y / (c - 1)
            col = np.array(top) + (np.array(midc) - np.array(top)) * smooth(t / 0.45) if t < 0.45 else \
                np.array(midc) + (np.array(low) - np.array(midc)) * smooth((t - 0.45) / 0.55)
            ImageDraw.Draw(img).line([(u0, v0 + y), (u0 + c - 1, v0 + y)], fill=tuple(int(x) for x in col))
        # a highlight streak in the upper part (sphere uv: v=0 top)
        ImageDraw.Draw(img).ellipse([u0 + c * 0.55, v0 + c * 0.18, u0 + c * 0.75, v0 + c * 0.32], fill=(255, 255, 240))
    ball("gold", (255, 244, 170), (240, 190, 40), (150, 100, 10))
    ball("bead", (255, 240, 160), (245, 200, 60), (200, 150, 30))
    ball("blue", (180, 220, 255), (50, 120, 220), (20, 50, 130))
    ball("teal", (190, 250, 250), (60, 190, 210), (20, 100, 120))
    ball("pink", (255, 210, 240), (230, 90, 180), (140, 40, 100))
    ball("red", (255, 120, 110), (220, 30, 40), (130, 10, 20))
    ball("star", (255, 240, 150), (245, 195, 50), (190, 130, 20))
    # fur: white with soft lavender shadow and noise
    u0, v0 = int(CELLS["fur"][0] * ATLAS), int(CELLS["fur"][1] * ATLAS)
    rng = np.random.default_rng(3)
    for y in range(c):
        for x in range(c):
            t = abs(math.sin(math.pi * x / c * 2))
            g = 255 - int(14 * (1 - t)) - rng.integers(0, 8)
            img.putpixel((u0 + x, v0 + y), (g - 2, g - 1, min(255, g + 3)))
    # candy cane stripes along v
    u0, v0 = int(CELLS["cane"][0] * ATLAS), int(CELLS["cane"][1] * ATLAS)
    for y in range(c):
        for x in range(c):
            s = ((x / c) + (y / c) * 6) % 1
            img.putpixel((u0 + x, v0 + y), (215, 30, 40) if s < 0.45 else (250, 245, 240))
    # gingerbread: brown, white icing face and buttons, front-projected (u right, v down)
    u0, v0 = int(CELLS["ginger"][0] * ATLAS), int(CELLS["ginger"][1] * ATLAS)
    d = ImageDraw.Draw(img)
    d.rectangle([u0, v0, u0 + c - 1, v0 + c - 1], fill=(160, 95, 50))
    f = lambda x, y: (u0 + x * c, v0 + y * c)
    for ex in (0.42, 0.58):
        d.ellipse([*f(ex - 0.03, 0.17), *f(ex + 0.03, 0.23)], fill=(40, 20, 10))
    d.arc([*f(0.40, 0.18), *f(0.60, 0.32)], 20, 160, fill=(250, 245, 235), width=3)
    for by in (0.5, 0.62, 0.74):
        d.ellipse([*f(0.47, by - 0.03), *f(0.53, by + 0.03)], fill=(235, 80, 150) if by == 0.5 else (250, 245, 235))
    d.polygon([f(0.42, 0.40), f(0.5, 0.44), f(0.58, 0.40), f(0.58, 0.48), f(0.5, 0.44), f(0.42, 0.48)], fill=(220, 30, 50))
    return img


# ---------------------------------------------------------------- the tree
HOOD = [(1.80, 0.0), (1.76, 0.04), (1.70, 0.08), (1.64, 0.115), (1.57, 0.15), (1.50, 0.175),
        (1.43, 0.19), (1.36, 0.205), (1.30, 0.245), (1.25, 0.29)]


def hood_profile(t):
    z = np.interp(t, np.linspace(0, 1, len(HOOD)), [p[0] for p in HOOD])
    r = np.interp(t, np.linspace(0, 1, len(HOOD)), [p[1] for p in HOOD])
    return z, r


T1 = dict(z_top=1.36, r_top=0.17, z_bot=1.02, r_bot=0.39)
T2 = dict(z_top=1.13, r_top=0.25, z_bot=0.60, r_bot=0.47)


FACE_FLATTEN = 0.4  # how far the collar's front pulls back toward her neck


def face_field(p):
    """Pulls the collar under her chin back toward her neck, so the bow sits just under her chin
    as in the art instead of on a collar standing well out in front of it."""
    p = np.array(p, float)
    x, y, z = p[:, 0], p[:, 1], p[:, 2]
    ay = axis_y(z)
    h = np.hypot(x, (y - ay) / 0.88) + 1e-9
    front = smooth((-(y - ay) / 0.88 / h - 0.2) / 0.6) * (y < ay)
    band = smooth((z - 1.22) / 0.08) * smooth((1.40 - z) / 0.05)  # the collar under her chin
    p[:, 1] = ay + (y - ay) * (1 - FACE_FLATTEN * front * band)
    return p


RIM_R = 0.008      # the rolled rim's thickness
WRAP_OFF = 0.006  # the hood's edge sits this far off her hair/face
WRAP_FALL = 0.11   # ...and eases back to the plain cone over this distance from the opening
WRAP_CHIN = 1.38   # no wrap below her chin (the collar and bow keep their shape)
WRAP_TOP = 1.73    # ...nor toward the tree tip above her head


def head_wrap(pts):
    """Field that pulls the hood near its opening onto her head (pts: hair, face and neck in Blender
    axes, ears left out so they poke through), so the edge sits flush on her hair instead of standing
    off it. Rays from the skull's centre: the head's outer surface is the max radius in each direction."""
    sk = pts[pts[:, 2] > 1.42]
    C = np.array([0.0, (sk[:, 1].min() + sk[:, 1].max()) / 2, 1.50])
    NA, NE = 96, 48

    def bins(d):
        r = np.linalg.norm(d, axis=1) + 1e-9
        az = np.arctan2(d[:, 0], -d[:, 1])
        el = np.arcsin(np.clip(d[:, 2] / r, -1, 1))
        return r, (az + np.pi) / (2 * np.pi) * NA, (el + np.pi / 2) / np.pi * NE
    r, a, e = bins(pts - C)
    R = np.full((NE, NA), -1.0)
    np.maximum.at(R, (np.clip(e.astype(int), 0, NE - 1), a.astype(int) % NA), r)
    for _ in range(2):  # dilate: a bin takes its neighbours' max, so the hood clears strands between samples
        Rp = np.pad(R, ((1, 1), (0, 0)), constant_values=-1)
        R = np.max([np.roll(Rp, (dy, dx), (0, 1))[1:-1] for dy in (-1, 0, 1) for dx in (-1, 0, 1)], 0)
    for _ in range(3):  # then soften the steps between bins, which creased the hood above her head
        Rp = np.pad(R, ((1, 1), (0, 0)), constant_values=-1)
        nb = np.array([np.roll(Rp, (dy, dx), (0, 1))[1:-1] for dy in (-1, 0, 1) for dx in (-1, 0, 1)])
        ok = nb > 0
        R = np.where(R > 0, np.maximum((nb * ok).sum(0) / np.maximum(ok.sum(0), 1), R * 0.97), R)

    def lookup(a, e):  # bilinear over the valid bins
        a0, e0 = np.floor(a - 0.5).astype(int), np.clip(np.floor(e - 0.5).astype(int), 0, NE - 2)
        fa, fe = a - 0.5 - a0, np.clip(e - 0.5 - e0, 0, 1)
        v, wsum = 0, 0
        for de, we in ((0, 1 - fe), (1, fe)):
            for da, wa in ((0, 1 - fa), (1, fa)):
                s = R[e0 + de, (a0 + da) % NA]
                ok = s > 0
                v = v + np.where(ok, s, 0) * we * wa
                wsum = wsum + ok * we * wa
        return np.where(wsum > 0.5, v / np.maximum(wsum, 1e-9), np.nan)

    def field(p, weights=False):
        p = np.array(p, float)
        x, y, z = p[:, 0], p[:, 1], p[:, 2]
        behind = np.maximum(y - rim_y(z), 0)
        below = np.maximum(open_z(x) - z, 0)
        w = smooth(1 - np.hypot(behind, below) / WRAP_FALL)
        d = p - C
        r, a, e = bins(d)
        tgt = lookup(a, e) + WRAP_OFF
        w = np.where(np.isnan(tgt), 0, w * smooth((z - WRAP_CHIN) / 0.05) * smooth((WRAP_TOP - z) / 0.07))  # collar and tree tip keep their shape
        nr = r + (np.nan_to_num(tgt) - r) * w
        out = C + d / r[:, None] * nr[:, None]
        return (out, w) if weights else out
    return field


def wrap_grid(pos, rows, cols, wrap, iters=6):
    """wrap() on a revolve grid, with the move smoothed over the grid where the wrap is partial, so the
    hood eases from her head into the cone instead of folding into a ledge. Returns new pos and the move."""
    new, w = wrap(pos, weights=True)
    D = (new - pos).reshape(rows + 1, cols + 1, 3)
    B = D.copy()
    for _ in range(iters):
        P = np.concatenate([B[:1], B, B[-1:]])
        B = (P[:-2] + P[2:] + np.roll(B, 1, 1) + np.roll(B, -1, 1) + 2 * B) / 6
    W = w.reshape(rows + 1, cols + 1, 1) ** 2
    D = D * W + B * (1 - W)  # full move right at the edge (flush), smoothed further out
    return pos + D.reshape(-1, 3), D.reshape(-1, 3)


def relay_uv(pos, uv, rest, rows, cols):
    """u by arc length around each row from the back (its texel density taken from the unwrapped row),
    v by arc length down each column; both match the original where nothing moved."""
    P, R0, UV = (a.reshape(rows + 1, cols + 1, -1) for a in (pos, rest, uv))
    K = (open_side(rest) >= 0).reshape(rows + 1, cols + 1)  # the cut-away part counts at its rest length
    UV = UV.copy()
    back = cols // 2
    for P_, R_, K_, ax in ((P, R0, K, 0), (P.transpose(1, 0, 2), R0.transpose(1, 0, 2), K.T, 1)):
        U = UV if ax == 0 else UV.transpose(1, 0, 2)
        for i in range(len(P_)):
            seg0 = np.linalg.norm(np.diff(R_[i], axis=0), axis=1)
            seg = np.where(K_[i][1:] & K_[i][:-1], np.linalg.norm(np.diff(P_[i], axis=0), axis=1), seg0)
            if seg0.sum() < 1e-6:
                continue
            k = (U[i, -1, ax] - U[i, 0, ax]) / seg0.sum()  # uv per metre on the rest surface
            s = np.r_[0, np.cumsum(seg)]
            o = back if ax == 0 else 0
            U[i, :, ax] = U[i, o, ax] + (s - s[o]) * k
    return pos, UV.reshape(-1, 2)


def open_side(p):
    """>= 0 where the hood stays (behind RIM_Y, or below the collar line), on the rest surface."""
    return np.maximum(p[:, 1] - rim_y(p[:, 2]), open_z(p[:, 0]) - p[:, 2])


def clip_opening(pos, uv, tris, rest):
    """Cuts the triangles along open_side() == 0 (evaluated on the rest surface, placed on the wrapped one),
    so the opening has a smooth edge instead of a triangle sawtooth."""
    f = open_side(rest)
    pos, uv = list(pos), list(uv)
    cache, out = {}, []

    def cross(a, b):
        key = (min(a, b), max(a, b))
        if key not in cache:
            t = f[a] / (f[a] - f[b])
            pos.append(pos[a] + (pos[b] - pos[a]) * t)
            uv.append(uv[a] + (uv[b] - uv[a]) * t)
            cache[key] = len(pos) - 1
        return cache[key]
    for tri in tris.reshape(-1, 3):
        keep = f[tri] >= 0
        n = keep.sum()
        if n == 3:
            out.append(tri)
        elif n == 0:
            continue
        else:
            k = int(np.argmax(keep if n == 1 else ~keep))  # the odd vertex out
            a, b, c = tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]
            ab, ac = cross(a, b), cross(a, c)
            if n == 1:
                out.append((a, ab, ac))
            else:
                out += [(ab, b, c), (ab, c, ac)]
    return np.array(pos), np.array(uv), np.array(out)


def tier_profile(spec, bulge=0.85):
    return lambda t: (spec["z_top"] + (spec["z_bot"] - spec["z_top"]) * t,
                      spec["r_top"] + (spec["r_bot"] - spec["r_top"]) * t ** bulge)


def build_tree(head_pts):
    green, orn = Mesh(), Mesh()
    wrap = head_wrap(head_pts)

    # hood: revolve with jagged hem and a face opening
    def face_cut(c):
        """The hood is open in front of RIM_Y above the collar: its edge then runs just behind her ears and
        arches over her head where the narrowing top meets that plane, leaving the little tree tip whole."""
        return (c[:, 1] < rim_y(c[:, 2])) & (c[:, 2] > open_z(c[:, 0]))

    prof = []
    rows = 22
    for i in range(rows + 1):
        prof.append(tuple(float(x) for x in hood_profile(i / rows)))
    jag = leaf_jag(16, 0.05, 0.03, 11)
    p, uv, t = revolve(prof, 128, lambda th, tt: jag(th, smooth((tt - 0.6) / 0.4) * 0.45 + 0.55 if tt > 0.6 else 0))
    green.add(p, uv, t)  # whole for now: wrapped, re-UVed and clipped to the opening below
    hood_rest = p.copy()
    for spec, n, depth, flare, seed in ((T1, 20, 0.07, 0.05, 21), (T2, 24, 0.09, 0.06, 31)):
        green.add(*tier(**spec, rows=14, cols=160, n_leaf=n, depth=depth, flare=flare, seed=seed, cut=face_cut))

    # rolled rim along the opening's edge: over her head behind the ears, down both sides, under the chin
    hz, hr = [p[0] for p in HOOD][::-1], [p[1] for p in HOOD][::-1]
    rim_r = lambda z: float(np.interp(z, hz, hr))

    def side_x(z):  # where the hood's surface crosses the RIM_Y plane at height z
        d = (float(rim_y(z)) - float(axis_y(z))) / 0.88
        return math.sqrt(max(rim_r(z) ** 2 - d * d, 0.0))
    zs = np.arange(1.25, HOOD[0][0], 0.001)
    z_top = next(z for z in zs[::-1] if side_x(z) > 0.004)            # the arch over her head
    z_low = next(z for z in zs if z >= open_z(side_x(z)))              # where the side meets the collar
    sides = np.linspace(z_low, z_top, 40)
    arch = [[side_x(z), float(rim_y(z)), z] for z in sides] + [[0, RIM_Y, z_top + 0.004]]
    arch += [[-side_x(z), float(rim_y(z)), z] for z in sides[::-1]]
    x_low = side_x(z_low)
    collar = []
    for x in np.linspace(-x_low, x_low, 31)[1:-1]:
        z = float(open_z(x))
        collar.append([x, float(axis_y(z)) - 0.88 * math.sqrt(max(rim_r(z) ** 2 - x * x, 0)), z])
    ring = np.array(arch + collar + [arch[0]])
    # the rim is added after the hood is wrapped onto her head (below), along the wrapped edge
    print(f"hood opening: arch top {z_top:.3f} m, sides meet the collar at {z_low:.3f} m (x {x_low:.3f})")


    # fur trim at the bottom of tier 1
    pf = tier_profile(T1)
    path = []
    for k in range(161):
        th = 2 * np.pi * k / 160
        z0, r0 = pf(0.86)
        path.append(surface_point(lambda t: (z0 + 0.025 * math.sin(th * 2 + 0.6), r0), th, 0, 0.03))
    path.append(path[0])
    orn.add(*tube(np.array(path), lambda s: 0.042 + 0.012 * math.sin(s * 2 * np.pi * 26) + 0.004 * math.sin(s * 97),
                  seg=10, uv_box=inset(CELLS["fur"])))

    # gold bead garland in swags on tier 2
    pf2 = tier_profile(T2)
    path = []
    for k in range(321):
        th = 2 * np.pi * k / 320 + 0.3
        t = 0.50 + 0.12 * abs(math.sin(th * 2.5))
        z, r = pf2(t)
        path.append(surface_point(lambda _: (z, r), th, 0, 0.008))
    beads = lambda s: 0.010 + 0.005 * abs(math.sin(s * np.pi * 150))
    orn.add(*tube(np.array(path), beads, seg=6, uv_box=inset(CELLS["bead"])))

    # baubles: (profile, theta deg, t, radius, colour); theta 0 = front, + = her left
    big = [(hood_profile, 84, 0.62, 0.042), (hood_profile, -80, 0.50, 0.038), (hood_profile, 150, 0.62, 0.04),
           (pf, 40, 0.30, 0.045), (pf, -70, 0.45, 0.045), (pf, 170, 0.5, 0.045), (pf, -150, 0.35, 0.04),
           (pf2, -30, 0.40, 0.050), (pf2, 55, 0.70, 0.052), (pf2, -110, 0.75, 0.05), (pf2, 120, 0.35, 0.05),
           (pf2, 200, 0.65, 0.05), (pf2, 15, 0.82, 0.045)]
    for prof_fn, deg, t, r in big:
        c = surface_point(prof_fn, math.radians(deg), t, r * 0.55)
        orn.add(*uv_sphere(c, r, uv_box=inset(CELLS["gold"])), rigid=True)
    small_cols = ["blue", "teal", "pink", "blue", "teal", "pink", "red"]
    k = 0
    for prof_fn, n, t_rng in ((hood_profile, 6, (0.5, 0.8)), (pf, 12, (0.2, 0.75)), (pf2, 16, (0.2, 0.85))):
        for _ in range(n):
            th = RNG.uniform(-np.pi, np.pi)
            if prof_fn is hood_profile and abs(th) < math.radians(80):
                th = math.copysign(math.radians(RNG.uniform(85, 175)), th)
            t = RNG.uniform(*t_rng)
            r = RNG.uniform(0.013, 0.018)
            orn.add(*uv_sphere(surface_point(prof_fn, th, t, r * 0.6), r, seg=8, rings=6,
                               uv_box=inset(CELLS[small_cols[k % len(small_cols)]])), rigid=True)
            k += 1

    # candy canes: J paths hung on tier 1 (her left front) and tier 2 (her right)
    for prof_fn, deg, t in ((pf, 32, 0.55), (pf2, -48, 0.45)):
        th = math.radians(deg)
        base = surface_point(prof_fn, th, t, 0.02)
        out = np.array([math.sin(th), -math.cos(th) * 0.88, 0])
        side = np.array([math.cos(th), math.sin(th) * 0.88, 0])
        pts = [base + np.array([0, 0, 0.14 * s]) - out * 0.03 * s for s in np.linspace(-0.5, 0.5, 10)]
        top = pts[-1]
        for a in np.linspace(0, np.pi, 10)[1:]:
            pts.append(top + side * (0.035 - 0.035 * math.cos(a)) + np.array([0, 0, 0.035 * math.sin(a)]))
        orn.add(*tube(np.array(pts), lambda s: 0.011, seg=8, uv_box=inset(CELLS["cane"]), uv_len=1), rigid=True)

    # red bow under the chin
    bc = surface_point(hood_profile, 0, 0.86, 0.02) + np.array([0, -0.01, 0.0])
    for sgn in (-1, 1):
        orn.add(*uv_sphere(bc + np.array([sgn * 0.052, 0, 0.010]), 1, scale=(0.052, 0.02, 0.032),
                           rot=rot_y(sgn * -0.35), uv_box=inset(CELLS["red"])), rigid=True)
        tail_pts = [bc + np.array([sgn * (0.01 + 0.025 * s), -0.004, -0.05 * s]) for s in np.linspace(0, 1, 6)]
        orn.add(*tube(np.array(tail_pts), lambda s: 0.016 * (1 - 0.3 * s), seg=6, uv_box=inset(CELLS["red"])), rigid=True)
    orn.add(*uv_sphere(bc + np.array([0, -0.012, 0.005]), 0.022, scale=(1, 0.8, 1), uv_box=inset(CELLS["red"])), rigid=True)

    # gingerbread man on tier 2, her right front: flattened parts, front-projected UVs
    th = math.radians(-22)
    gc = surface_point(pf2, th, 0.70, 0.012)
    R = rot_z(-th)  # face outward
    parts = [((0, 0.045), (0.024, 0.024)), ((0, 0.0), (0.022, 0.034)), ((-0.03, 0.012), (0.022, 0.010)),
             ((0.03, 0.012), (0.022, 0.010)), ((-0.014, -0.042), (0.011, 0.024)), ((0.014, -0.042), (0.011, 0.024))]
    for (px, pz), (sx, sz) in parts:
        p, _, t = uv_sphere(np.zeros(3), 1, scale=(sx, 0.008, sz), seg=10, rings=6)
        p = p + np.array([px, 0, pz])
        u0, v0, u1, v1 = inset(CELLS["ginger"])
        uv = np.stack([u0 + (p[:, 0] / 0.13 + 0.5) * (u1 - u0), v0 + (0.5 - p[:, 2] / 0.13) * (v1 - v0)], 1)
        tilt = rot_x(-0.25)
        orn.add((R @ tilt @ p.T).T + gc, uv, t, rigid=True)

    # star on top: two-sided pyramid star, facing front
    sc = np.array([0, float(axis_y(HOOD[0][0])), HOOD[0][0] + 0.06])
    outer, inner, thick = 0.085, 0.036, 0.03
    ring = []
    for k in range(10):
        a = math.pi / 2 + k * math.pi / 5
        r = outer if k % 2 == 0 else inner
        ring.append(sc + np.array([math.cos(a) * r, 0, math.sin(a) * r]))
    pos = ring + [sc + np.array([0, -thick, 0]), sc + np.array([0, thick, 0])]
    u0, v0, u1, v1 = inset(CELLS["star"])
    uv = [((u0 + u1) / 2, v0 + (v1 - v0) * (0.2 + 0.6 * k / 9)) for k in range(10)] + [((u0 + u1) / 2, v0 + 0.02), ((u0 + u1) / 2, v0 + 0.02)]
    tris = [(10, k, (k + 1) % 10) for k in range(10)] + [(11, (k + 1) % 10, k) for k in range(10)]
    orn.add(pos, uv, tris)
    green.deform(face_field)
    orn.deform(face_field)
    # the hood and tiers (revolve grids) wrap onto her head; ornaments move with the nearest hood vertex
    grids = [(0, rows, 128), (1, 14, 160), (2, 14, 160)]
    src, mv = [], []
    for i, rr, cc in grids:
        src.append(green.pos[i])
        green.pos[i], d = wrap_grid(green.pos[i], rr, cc, wrap)
        green.pivot[i] = green.pos[i]
        mv.append(d)
    src, mv = np.concatenate(src), np.concatenate(mv)

    def follow(p):
        k = np.argmin(((p[:, None, :] - src[None, ::3]) ** 2).sum(2), 1)
        return p + mv[::3][k]
    orn.deform(follow)
    # the hood's texture: re-laid by arc length over the wrapped surface, so the needles keep their size
    # instead of bunching into streaks where it was pulled in; then the opening is clipped along a smooth line
    hp, huv = relay_uv(green.pos[0], green.uv[0], hood_rest, rows, 128)
    hp, huv, ht = clip_opening(hp, huv, green.tris[0], hood_rest)
    green.pos[0], green.uv[0], green.tris[0], green.pivot[0] = hp, huv, ht, hp
    # thin rim along the wrapped edge, resting on her hair rather than standing off it
    ring = follow(face_field(ring))
    green.add(*tube(ring, lambda s: RIM_R + 0.002 * math.sin(s * 2 * np.pi * 22), seg=8, uv_box=(0, 0.6, 4, 0.9)))
    return green, orn


# ---------------------------------------------------------------- skinning
# Low anchors stay on the hips so the tiers don't shear apart when she twists or leans.
ANCHORS = [(1.05, "Hip"), (1.15, "Spine"), (1.22, "Chest"), (1.27, "Chest"), (1.33, "Head")]  # hood + collar follow her head


def skin(pos, joint_index):
    """Four joints/weights per vertex by height (Blender coords)."""
    n = len(pos)
    J = np.zeros((n, 4), int)
    W = np.zeros((n, 4))
    zs = np.array([a[0] for a in ANCHORS])
    for i, (x, y, z) in enumerate(pos):
        w = {}
        if z <= zs[0]:
            w[ANCHORS[0][1]] = 1.0
        elif z >= zs[-1]:
            w[ANCHORS[-1][1]] = 1.0
        else:
            k = np.searchsorted(zs, z) - 1
            f = smooth((z - zs[k]) / (zs[k + 1] - zs[k]))
            w[ANCHORS[k][1]] = w.get(ANCHORS[k][1], 0) + 1 - f
            w[ANCHORS[k + 1][1]] = w.get(ANCHORS[k + 1][1], 0) + f
        # the hem follows the thighs a little
        leg = 0.4 * smooth((0.84 - z) / 0.22)
        if leg > 0:
            side = smooth((x / 0.12 + 1) / 2)  # 0 = her right (-x), 1 = her left (+x)
            w = {k: v * (1 - leg) for k, v in w.items()}
            w["Thigh_L"] = w.get("Thigh_L", 0) + leg * side
            w["Thigh_R"] = w.get("Thigh_R", 0) + leg * (1 - side)
        items = sorted(w.items(), key=lambda kv: -kv[1])[:4]
        tot = sum(v for _, v in items)
        for s, (b, v) in enumerate(items):
            J[i, s], W[i, s] = joint_index[b], v / tot
    return J, W


def to_gltf(p):
    return np.stack([p[:, 0], p[:, 2], -p[:, 1]], 1)


def normals(pos, tris):
    n = np.zeros_like(pos)
    fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    for k in range(3):
        np.add.at(n, tris[:, k], fn)
    l = np.linalg.norm(n, axis=1, keepdims=True)
    return n / np.where(l == 0, 1, l)


# ---------------------------------------------------------------- legs
LEG_BONE = ("Thigh_", "Knee_", "Ankle_", "Toe_")


def is_leg(j, nodes, joints, weights):
    dom = joints[np.arange(len(joints)), weights.argmax(1)]
    names = np.array([nodes[j]["name"] for j in j["skins"][0]["joints"]])
    return np.array([n.startswith(LEG_BONE) for n in names[dom]])


def main():
    j, binary = read_glb(BASE)
    lj, lbin = read_glb(LEGS)
    w = Writer(j, binary)
    nodes = j["nodes"]
    joint_names = [nodes[n]["name"] for n in j["skins"][0]["joints"]]
    joint_index = {n: i for i, n in enumerate(joint_names)}

    # 1. drop the base's legs below LEG_CUT (glTF y is height)
    for prim in j["meshes"][0]["primitives"]:
        if not j["materials"][prim["material"]]["name"].startswith("mtl_bdy"):
            continue
        pos = acc(j, binary, prim["attributes"]["POSITION"])
        leg = is_leg(j, nodes, acc(j, binary, prim["attributes"]["JOINTS_0"]), acc(j, binary, prim["attributes"]["WEIGHTS_0"]))
        tris = acc(j, binary, prim["indices"]).reshape(-1, 3)
        drop = (pos[tris][:, :, 1].mean(1) < LEG_CUT) & leg[tris].any(1)
        print(f"{j['materials'][prim['material']]['name']}: dropped {drop.sum()} of {len(tris)} leg triangles")
        prim["indices"] = w.accessor(tris[~drop].astype(np.uint32).ravel(), "SCALAR", 34963)

    # 1b. stretch the ears (hair material) from their base bones so they stick out of the hood
    ibm = acc(j, binary, j["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4)
    head_pts = []
    for prim in j["meshes"][0]["primitives"]:
        if not j["materials"][prim["material"]]["name"].endswith("_hair"):
            continue
        pos = acc(j, binary, prim["attributes"]["POSITION"]).copy()
        jo, we = acc(j, binary, prim["attributes"]["JOINTS_0"]), acc(j, binary, prim["attributes"]["WEIGHTS_0"])
        dom = np.array(joint_names)[jo[np.arange(len(jo)), we.argmax(1)]]
        ears = np.zeros(len(pos), bool)
        for side in "LR":
            m = np.array([d.startswith(("Ear_0", "Sp_He_Ear")) and d.endswith(side) or f"Ear0_{side}_" in d for d in dom])
            ears |= m
            base = np.linalg.inv(ibm[joint_index[f"Ear_01_{side}"]].T)[:3, 3]  # bone head in mesh space
            pos[m] = base + (pos[m] - base) * EAR_SCALE
            print(f"ear {side}: {m.sum()} verts stretched")
        prim["attributes"]["POSITION"] = w.accessor(pos.astype(np.float32), "VEC3")
        # her long hair behind the neck would swing out through the tree: drop it (glTF: y up, +z front)
        tris = acc(j, binary, prim["indices"]).reshape(-1, 3)
        c = pos[tris].mean(1)
        z, back = c[:, 1], -c[:, 2]
        drop = ((z < 1.42) & (back > 0.02)) | ((z < 1.50) & (back > 0.12))
        print(f"hair: dropped {drop.sum()} of {len(tris)} triangles behind the neck")
        prim["indices"] = w.accessor(tris[~drop].astype(np.uint32).ravel(), "SCALAR", 34963)
        kept = np.unique(tris[~drop])
        kept = kept[~ears[kept]]
        head_pts.append(pos[kept])

    # her head's outer surface for the hood to wrap onto: kept hair (no ears), face, neck (glTF -> Blender)
    for prim in j["meshes"][0]["primitives"]:
        n = j["materials"][prim["material"]]["name"]
        p = acc(j, bytes(w.bin), prim["attributes"]["POSITION"])
        if n == "mtl_chr1017_00_face":
            head_pts.append(p)
        elif n == "mtl_bdy0009_00":
            head_pts.append(p[(p[:, 1] > 1.25) & (np.abs(p[:, 0]) < 0.07) & (p[:, 2] > -0.06)])
    hp = np.concatenate(head_pts)
    hp = np.stack([hp[:, 0], -hp[:, 2], hp[:, 1]], 1)
    sk = hp[hp[:, 2] > 1.42]
    c = np.array([0, (sk[:, 1].min() + sk[:, 1].max()) / 2, 1.50])
    hp = hp[np.linalg.norm(hp - c, axis=1) < 0.20]  # loose strands hanging well away from her skull don't count

    # 2. add the other outfit's legs below LEG_CUT, remapped to this skeleton
    lprim = next(p for p in lj["meshes"][0]["primitives"] if lj["materials"][p["material"]]["name"].startswith("mtl_bdy"))
    lpos = acc(lj, lbin, lprim["attributes"]["POSITION"])
    ljoints = acc(lj, lbin, lprim["attributes"]["JOINTS_0"]).astype(int)
    lweights = acc(lj, lbin, lprim["attributes"]["WEIGHTS_0"])
    ltris = acc(lj, lbin, lprim["indices"]).reshape(-1, 3)
    lleg = is_leg(lj, lj["nodes"], ljoints, lweights)
    keep = (lpos[ltris][:, :, 1].mean(1) < LEG_CUT) & lleg[ltris].all(1)
    ltris = ltris[keep]
    used = np.unique(ltris)
    remap = np.full(len(lpos), -1)
    remap[used] = np.arange(len(used))
    lnames = [lj["nodes"][n]["name"] for n in lj["skins"][0]["joints"]]
    jm = np.array([joint_index.get(n, -1) for n in lnames])
    newj = jm[ljoints[used]]
    lw = lweights[used].copy()
    lw[newj < 0] = 0
    missing = {lnames[k] for k in np.unique(ljoints[used][newj < 0]) if lweights[used][newj < 0].max() > 0}
    if lw.sum(1).min() < 0.99:
        print("legs: joints missing from base:", sorted(missing))
    lw /= lw.sum(1, keepdims=True)
    newj[newj < 0] = 0
    # check both skeletons agree on the leg bones' bind poses
    ibm_b = acc(j, binary, j["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4)
    ibm_l = acc(lj, lbin, lj["skins"][0]["inverseBindMatrices"]).reshape(-1, 4, 4)
    for name in ("Thigh_L", "Knee_L", "Ankle_L", "Toe_L"):
        assert np.allclose(ibm_b[joint_index[name]], ibm_l[lnames.index(name)], atol=1e-4), name
    limg = lj["images"][lj["textures"][lj["materials"][lprim["material"]]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]
                        ["extensions"]["EXT_texture_webp"]["source"]]
    lbv = lj["bufferViews"][limg["bufferView"]]
    leg_img = Image.open(io.BytesIO(bytes(lbin[lbv.get("byteOffset", 0):lbv.get("byteOffset", 0) + lbv["byteLength"]])))
    leg_mat = w.material(lj["materials"][lprim["material"]]["name"], w.texture(leg_img, limg["name"]))
    w.primitive(0, lpos[used], acc(lj, lbin, lprim["attributes"]["NORMAL"])[used],
                acc(lj, lbin, lprim["attributes"]["TEXCOORD_0"])[used], newj, lw, remap[ltris], leg_mat)
    print(f"legs: {len(ltris)} triangles from {LEGS.stem}")

    # 3. the tree
    green, orn = build_tree(hp)
    tree_mat = w.material("mtl_xmas_tree", w.texture(needles(), "tex_xmas_tree"), double=True)
    orn_mat = w.material("mtl_xmas_ornaments", w.texture(atlas(), "tex_xmas_ornaments"))
    for mesh, mat in ((green, tree_mat), (orn, orn_mat)):
        p, uv, t, pivot = mesh.arrays()
        J, W = skin(pivot, joint_index)
        g = to_gltf(p)
        w.primitive(0, g, normals(g, t), uv, J, W, t, mat)
        print(f"{j['materials'][mat]['name']}: {len(p)} verts, {len(t)} tris")

    # 3b. the tail swings up through the tree's back: stiffer cone limits and more gravity on its springs
    def calm(spring):
        if spring[0].startswith("Sp_Hi_Tail"):
            spring[3] = spring[3] * 3
            spring[7] = [TAIL_LIMIT, TAIL_LIMIT]
        for kid in spring[6]:
            calm(kid)
    for spring in j["scenes"][0]["extras"]["cloth"]["springs"]:
        calm(spring)

    # 3c. no arms: the costume hides them in the art, and here they only clipped in and out of the
    # tree. Her T-shirt and swimsuit go too (its shoulders poked out of the tree when she shrugged).
    body = next(pr for pr in j["meshes"][0]["primitives"] if j["materials"][pr["material"]]["name"] == "mtl_bdy0009_00")
    tex = j["materials"][body["material"]]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    img = j["images"][j["textures"][tex]["extensions"]["EXT_texture_webp"]["source"]]
    bv = j["bufferViews"][img["bufferView"]]
    body_img = np.asarray(Image.open(io.BytesIO(bytes(binary[bv.get("byteOffset", 0):bv.get("byteOffset", 0) + bv["byteLength"]]))).convert("RGB"))
    jo, we = acc(j, binary, body["attributes"]["JOINTS_0"]), acc(j, binary, body["attributes"]["WEIGHTS_0"])
    dom = np.array(joint_names)[jo[np.arange(len(jo)), we.argmax(1)]]
    uvs = acc(j, binary, body["attributes"]["TEXCOORD_0"])
    tris = np.frombuffer(bytes(w.bin), np.uint32, w.j["accessors"][body["indices"]]["count"],
                         w.j["bufferViews"][w.j["accessors"][body["indices"]]["bufferView"]]["byteOffset"]).reshape(-1, 3)
    h, wd = body_img.shape[:2]
    tc = uvs[tris].mean(1)
    col = body_img[np.clip((tc[:, 1] % 1) * h, 0, h - 1).astype(int), np.clip((tc[:, 0] % 1) * wd, 0, wd - 1).astype(int)].astype(int)
    skin_col = (col[:, 0] > 200) & (col[:, 0] - col[:, 2] > 25) & (col[:, 0] >= col[:, 1])
    white = (col.min(1) > 200) & (col.max(1) - col.min(1) < 30)
    upper = np.array([any(d.startswith(("Arm_", "ShoulderRoll_", "Shoulder_")) for d in dom[t]) for t in tris])
    lower = np.array([any(d.startswith(ARM_BONES) for d in dom[t]) for t in tris])
    arm = upper | lower
    shirt = ~skin_col & ~arm  # T-shirt, its blue shading, swimsuit straps: anything not skin
    print(f"arms: {arm.sum()} triangles dropped; clothes: {shirt.sum()} triangles dropped")
    body["indices"] = w.accessor(tris[~arm & ~shirt].astype(np.uint32).ravel(), "SCALAR", 34963)
    # the other body primitive (her scrunchie and other alpha bits) loses its arm parts too
    for pr in j["meshes"][0]["primitives"]:
        if j["materials"][pr["material"]]["name"] != "mtl_bdy0009_00_Alpha0":
            continue
        jo2, we2 = acc(j, binary, pr["attributes"]["JOINTS_0"]), acc(j, binary, pr["attributes"]["WEIGHTS_0"])
        dom2 = np.array(joint_names)[jo2[np.arange(len(jo2)), we2.argmax(1)]]
        t2 = acc(j, bytes(w.bin), pr["indices"]).reshape(-1, 3)  # rewritten in step 1
        keep = np.array([not any(d.startswith(ARM_BONES) for d in dom2[t]) for t in t2])
        print(f"alpha: {(~keep).sum()} arm triangles dropped")
        pr["indices"] = w.accessor(t2[keep].astype(np.uint32).ravel(), "SCALAR", 34963)

    # 4. name and extras
    name = OUT.stem
    mesh_node = next(n for n in nodes if "mesh" in n)
    mesh_node["name"] = j["meshes"][0]["name"] = name
    j["extras"]["custom"] = "xmas_tree.py"
    j["extras"]["parts"] = {**j["extras"]["parts"], "legs": str(LEGS.name)}
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else OUT
    w.save(out)
    print(f"{out}: {out.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
