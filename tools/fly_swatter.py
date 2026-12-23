"""Builds the fly swatter, a free-mode prop made here instead of ripped from the game.

    tools/.venv/Scripts/python tools/fly_swatter.py
        -> site/props/lib/fly-swatter.glb, and its row in site/props/lib/index.json

It's written like the game's props (props_lib.py): one static, unlit mesh with its shading painted
into the texture, centred on X/Z, standing on its grip at y = 0 with the paddle facing +Z.
tools/props-lib.json marks it "custom", so props_lib.py keeps this GLB. The thumbnail comes from
site/prop-thumbs.html?id=fly-swatter&force afterwards.

The mesh is one closed surface: the paddle's front and back are cut around the nine holes, and its
bottom edge opens into the 16-sided neck and handle.
"""
import numpy as np
from PIL import Image

import props_lib
import webp_models
from mini import Model

ID, NAME = "fly-swatter", "Fly Swatter"

# Metres, at the size of the game's full-size props (the site shows them at 0.6).
LENGTH = 0.78
WIDTH, HEIGHT = 0.27, 0.30           # the paddle
FRAME, BAR = 0.034, 0.022            # its frame, and the bars between the holes
FRAME_Z, BAR_Z = 0.016, 0.0115       # half their thickness (the frame stands a little proud)
LIP = 0.006                          # the slope between the two
CORNER, HOLE_CORNER = 0.040, 0.010
BEVEL, HOLE_BEVEL = 0.0055, 0.0035
MID_Y = LENGTH - HEIGHT / 2
BOTTOM = LENGTH - HEIGHT             # the paddle's bottom edge
HOLE = np.array([WIDTH - 2 * FRAME - 2 * BAR, HEIGHT - 2 * FRAME - 2 * BAR]) / 3
CELL = HOLE + BAR                    # a hole and half the bar on each side
# The handle's half width and half depth by height: thin at the neck, a rounded grip at the end.
HANDLE = np.array([[0.470, 0.0300, 0.0150], [0.459, 0.0225, 0.0138], [0.444, 0.0170, 0.0128], [0.420, 0.0140, 0.0122],
                   [0.370, 0.0145, 0.0125], [0.300, 0.0175, 0.0148], [0.220, 0.0212, 0.0175], [0.130, 0.0240, 0.0196],
                   [0.060, 0.0245, 0.0200], [0.030, 0.0238, 0.0194], [0.014, 0.0210, 0.0170], [0.004, 0.0145, 0.0118],
                   [0.0, 0.0065, 0.0052]])
NECK_RINGS = 4                       # over these the flat paddle edge turns into the oval handle

TEX, SS = 512, 3                     # texture size, and samples per pixel each way when painting
SHADE, DARK, MID, LIGHT, SHINE = (np.array(c, float) for c in
                                  [(24, 128, 62), (38, 160, 70), (66, 201, 84), (120, 228, 112), (206, 250, 178)])
SUN = np.array([-0.42, 0.55, 0.72]) / np.linalg.norm([-0.42, 0.55, 0.72])


class Mesh:
    """Triangles with a UV per corner. Corners at the same place become one vertex when they share a UV."""

    def __init__(self):
        self.tris, self.uvs, self.charts = [], [], []

    def tri(self, p, uv, chart):
        self.tris.append(np.array(p, float))
        self.uvs.append(np.array(uv, float))
        self.charts.append(chart)

    def quad(self, p, uv, chart):
        # Split along the shorter diagonal.
        a, b, c, d = range(4)
        cut = [(a, b, c), (a, c, d)] if np.linalg.norm(np.subtract(p[0], p[2])) <= np.linalg.norm(np.subtract(p[1], p[3])) + 1e-9 \
            else [(a, b, d), (b, c, d)]
        for t in cut:
            self.tri([p[i] for i in t], [uv[i] for i in t], chart)


def rounded(half, radius, segments, inset=0.0):
    """One corner (the +x +y one) of a rounded rectangle, going counter-clockwise."""
    a = np.linspace(0, np.pi / 2, segments + 1)
    r = radius - inset
    return np.stack([half[0] - radius + r * np.cos(a), half[1] - radius + r * np.sin(a)], 1)


def turned(corner):
    """That corner for all four, counter-clockwise from the lower right: a closed outline."""
    flip = [([1, -1], True), ([1, 1], False), ([-1, 1], True), ([-1, -1], False)]
    return np.concatenate([(corner * s)[::-1] if rev else corner * s for s, rev in flip])


def front_uv(p):
    """The paddle's front and back share one picture of it, seen from the front."""
    return [(14 + (p[0] + WIDTH / 2) * 1000) / TEX, (14 + (LENGTH - p[1]) * 1000) / TEX]


def build_mesh():
    m = Mesh()

    def flat(points):  # a face of the paddle, front and back; points counter-clockwise from the front
        add = m.quad if len(points) == 4 else m.tri
        uv = [front_uv(p) for p in points]
        add(points, uv, "front")
        add([(x, y, -z) for x, y, z in points][::-1], uv[::-1], "back")

    def at(xy, z, centre=(0.0, MID_Y)):
        return [(x + centre[0], y + centre[1], z) for x, y in xy]

    # --- The holes: a rounded square inside each cell, bevelled, with straight walls through it.
    hole = turned(rounded(HOLE / 2, HOLE_CORNER, 2))
    rim = turned(rounded(HOLE / 2 + HOLE_BEVEL, HOLE_CORNER + HOLE_BEVEL, 2))
    edge = hole.copy()                                  # each point pushed straight out to the cell's edge
    corner = np.tile([False, True, False], 4)
    straight_x = np.isclose(np.abs(hole[:, 0]), HOLE[0] / 2) & ~corner
    edge[corner | straight_x, 0] = np.sign(hole[corner | straight_x, 0]) * CELL[0] / 2
    edge[corner | ~straight_x, 1] = np.sign(hole[corner | ~straight_x, 1]) * CELL[1] / 2
    around = np.r_[0, np.cumsum(np.linalg.norm(np.roll(hole, -1, 0) - hole, axis=1))]
    wall_z = BAR_Z - HOLE_BEVEL
    for cx in (-1, 0, 1):
        for cy in (-1, 0, 1):
            c = (cx * CELL[0], MID_Y + cy * CELL[1])
            E, R, H, B = at(edge, BAR_Z, c), at(rim, BAR_Z, c), at(hole, wall_z, c), at(hole, -wall_z, c)
            for i in range(12):
                j = (i + 1) % 12
                flat([E[i], E[j], R[j], R[i]])
                flat([R[i], R[j], H[j], H[i]])
                u0, u1 = (14 + around[i] * 1000) / TEX, (14 + around[i + 1] * 1000) / TEX
                m.quad([H[i], H[j], B[j], B[i]], [(u0, 340 / TEX), (u1, 340 / TEX), (u1, 360 / TEX), (u0, 360 / TEX)],
                       "hole" if cx == cy == 0 else "hole copy")

    # --- The frame: from the outer cells' edges up the lip, across and over the bevel.
    # Each outline is a list of (position along it in quarters, x, y); the lower-right corner is 0.
    half = CELL * 1.5
    inner, lip = [], []
    cuts = [np.array([-CELL[k] - HOLE[k] / 2 + HOLE_CORNER, -CELL[k] + HOLE[k] / 2 - HOLE_CORNER, -CELL[k] / 2,
                      -HOLE[k] / 2 + HOLE_CORNER]) for k in (0, 1)]
    cuts = [np.r_[c, -c[::-1]] for c in cuts]
    side = [lambda s, h: (h[0], s), lambda s, h: (-s, h[1]), lambda s, h: (-h[0], -s), lambda s, h: (s, -h[1])]
    outer_half = np.array([WIDTH, HEIGHT]) / 2
    levels = [(BEVEL, FRAME_Z), (BEVEL * 0.3, FRAME_Z - BEVEL * 0.3), (0.0, FRAME_Z - BEVEL)]
    outer = [[] for _ in levels]
    for q in range(4):
        k = 1 - q % 2                                   # this side runs along y, x, y, x
        inner.append((q, *side[q](-half[k], half)))
        lip.append((q, *side[q](-half[k] - LIP, half + LIP)))
        for s in cuts[k]:
            t = q + (s + half[k]) / (2 * half[k])
            inner.append((t, *side[q](s, half)))
            lip.append((t, *side[q](s, half + LIP)))
            for ring, (inset, _) in zip(outer, levels):
                ring.append((t, *side[q](s, outer_half - inset)))
        for ring, (inset, _) in zip(outer, levels):
            arc = turned(rounded(outer_half, CORNER, 4, inset)).reshape(4, 5, 2)[q]
            ring += [(q + (i - 2) * 0.02, *p) for i, p in enumerate(arc)]
    outer = [sorted(r) for r in outer]

    def ring3(ring, z):
        return [t for t, _, _ in ring], at([(x, y) for _, x, y in ring], z)

    (ti, I), (tl, L) = ring3(inner, BAR_Z), ring3(lip, FRAME_Z)
    O = [ring3(r, z) for r, (_, z) in zip(outer, levels)]
    n, N = len(I), len(O[0][1])
    for i in range(n):
        flat([I[i - 1], L[i - 1], L[i], I[i]])
    # Lip to outer edge: the outer edge has more points at its corners, so step whichever is behind.
    to, first = O[0]
    a, b = 0, 0
    b = int(np.argmin(np.abs(to)))                      # both start at the lower-right corner
    done_a = done_b = 0
    while done_a < n or done_b < N:
        next_a = tl[(a + 1) % n] + (4 if a + 1 >= n else 0) if done_a < n else 99
        next_b = to[(b + 1) % N] + (4 if b + 1 >= N else 0) if done_b < N else 99
        if next_b <= next_a + 1e-9:
            flat([L[a % n], first[b % N], first[(b + 1) % N]])
            b, done_b = b + 1, done_b + 1
        else:
            flat([L[a % n], first[b % N], L[(a + 1) % n]])
            a, done_a = a + 1, done_a + 1

    # The bevel and the outside wall, all the way round but for where the neck joins: the four
    # points in the middle of the bottom edge.
    xy = np.array(O[0][1])
    neck = [i for i in range(N) if xy[i, 1] < BOTTOM + BEVEL + 1e-6 and abs(xy[i, 0]) < CELL[0] / 2 + 1e-6]
    neck.sort(key=lambda i: xy[i, 0])
    assert len(neck) == 4 and neck == list(range(neck[0], neck[0] + 4)), neck
    wall = np.array(O[2][1])
    order = [(neck[-1] + i) % N for i in range(N - 2)]  # from the neck's right side round to its left
    run = np.r_[0, np.cumsum(np.linalg.norm(np.diff(wall[order], axis=0), axis=1))]
    run = (6 + run / run[-1] * (TEX - 12)) / TEX
    for s, (i, j) in enumerate(zip(order, order[1:])):
        for (_, up), (_, down) in zip(O, O[1:]):
            flat([up[i], down[i], down[j], up[j]])
        p, q = O[2][1][i], O[2][1][j]
        m.quad([p, (p[0], p[1], -p[2]), (q[0], q[1], -q[2]), q],
               [(run[s], 484 / TEX), (run[s], 504 / TEX), (run[s + 1], 504 / TEX), (run[s + 1], 484 / TEX)], "rim")

    # --- The neck and handle: 16 points round, starting from that gap in the paddle's edge.
    back = lambda p: (p[0], p[1], -p[2])
    left, right = neck[0], neck[-1]
    gap = [O[2][1][right], O[1][1][right]] + [O[0][1][i] for i in neck[::-1]] + [O[1][1][left], O[2][1][left]]
    gap = np.array(gap + [back(p) for p in gap[::-1]])  # counter-clockwise from +x, seen from above with +z up
    angle = np.radians(11.25 + 22.5 * np.arange(16))
    box = gap[:, [0, 2]] / [np.abs(gap[:, 0]).max(), FRAME_Z]
    oval = np.stack([np.cos(angle), np.sin(angle)], 1)
    rings = [gap]
    for r, (y, w, d) in enumerate(HANDLE):
        t = min((r + 1) / (NECK_RINGS + 1), 1)
        shape = box + (oval - box) * t
        rings.append(np.stack([shape[:, 0] * w, np.full(16, y), shape[:, 1] * d], 1))
    # Unrolled: round the handle across the texture (the seam on the right side), its length down it.
    lengths = np.r_[0, np.cumsum([np.linalg.norm(b - a, axis=1).mean() for a, b in zip(rings, rings[1:])])]
    down = (14 + lengths * 900) / TEX
    across = lambda i: (330 + 8.5 * i) / TEX
    for (A, va), (B, vb) in zip(zip(rings, down), zip(rings[1:], down[1:])):
        for i in range(16):
            j = (i + 1) % 16
            m.quad([A[i], A[j], B[j], B[i]], [(across(i), va), (across(i + 1), va), (across(i + 1), vb), (across(i), vb)], "handle")
    tip = np.array([0.0, 0.0, 0.0])
    for i in range(16):
        m.tri([rings[-1][i], rings[-1][(i + 1) % 16], tip],
              [(across(i), down[-1]), (across(i + 1), down[-1]), (across(i + 0.5), down[-1] + 5 / TEX)], "handle")
    return m


def weld(m):
    """(positions, normals, uvs, triangles, triangles by position). Normals are smooth over the whole surface."""
    P, U = np.array(m.tris), np.array(m.uvs)
    spots, where = np.unique(np.round(P.reshape(-1, 3), 6), axis=0, return_inverse=True)
    where = where.reshape(-1)
    solid = where.reshape(-1, 3)
    corners = spots[solid]
    face_n = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])   # weighted by area...
    unit = face_n / np.linalg.norm(face_n, axis=1, keepdims=True)
    normals = np.zeros_like(spots)
    for k in range(3):                                                              # ...and by angle
        e1, e2 = corners[:, (k + 1) % 3] - corners[:, k], corners[:, (k + 2) % 3] - corners[:, k]
        cos = (e1 * e2).sum(1) / (np.linalg.norm(e1, axis=1) * np.linalg.norm(e2, axis=1))
        np.add.at(normals, solid[:, k], unit * np.arccos(np.clip(cos, -1, 1))[:, None])
    normals /= np.linalg.norm(normals, axis=1, keepdims=True)
    key = np.column_stack([where, np.round(U.reshape(-1, 2) * TEX * 16).astype(int)])
    _, keep, tris = np.unique(key, axis=0, return_index=True, return_inverse=True)
    return spots[where[keep]], normals[where[keep]], U.reshape(-1, 2)[keep], tris.reshape(-1, 3), solid


def check(positions, solid):
    """The surface must be closed (every edge used once each way), face outwards, and have no slivers."""
    spots = np.unique(np.round(positions, 6), axis=0)
    edges = np.concatenate([solid[:, [0, 1]], solid[:, [1, 2]], solid[:, [2, 0]]])
    one_way = {tuple(e) for e in edges}
    assert len(one_way) == len(edges), "an edge is used twice the same way"
    assert all((b, a) in one_way for a, b in one_way), "the surface has a gap"
    a, b, c = spots[solid].transpose(1, 0, 2)
    assert np.einsum("ij,ij->i", a, np.cross(b, c)).sum() > 0, "inside out"
    assert np.linalg.norm(np.cross(b - a, c - a), axis=1).min() > 1e-8, "a triangle with no area"
    # One body with nine holes through it.
    assert len(spots) - len(edges) // 2 + len(solid) == 2 - 2 * 9, "not one piece with nine holes"


def smooth(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def stroke(p, a, b, width):
    """A painted highlight from a to b, pointed at both ends: 1 on it, 0 off it."""
    a, b = np.array(a, float), np.array(b, float)
    t = np.clip(((p - a) @ (b - a)) / ((b - a) @ (b - a)), 0, 1)
    off = np.linalg.norm(p - a - t[:, None] * (b - a), axis=1)
    w = width * np.sqrt(np.clip(1 - (2 * t - 1) ** 4, 0, 1))
    return smooth(1.15, 0.75, off / np.maximum(w, 1e-6))


def paint(p, n, chart):
    """The colour at points p with normals n: soft cel shading from the upper left, as the game paints props."""
    lit = (n * [1, 1, np.where(chart in ("rim", "hole"), 1, 0)] @ SUN) + (0 if chart in ("rim", "hole") else np.abs(n[:, 2]) * SUN[2])
    mix = lambda a, b, t: a + (b - a) * np.asarray(t)[:, None]
    c = mix(np.tile(SHADE, (len(p), 1)), DARK, smooth(-0.55, -0.05, lit))
    c = mix(c, MID, smooth(0.12, 0.52, lit))
    c = mix(c, LIGHT, 0.75 * smooth(0.78, 0.98, lit))
    if chart == "hole":
        return mix(c, SHADE, np.full(len(p), 0.35))
    if chart == "rim":
        return c
    # Lighter towards the top of the paddle and the end of the grip, deeper round the neck.
    c = mix(c, LIGHT, 0.30 * smooth(BOTTOM, LENGTH, p[:, 1]) + 0.12 * smooth(0.40, 0.10, p[:, 1]))
    c = mix(c, DARK, 0.45 * np.exp(-((p[:, 1] - 0.455) / 0.028) ** 2))
    if chart == "front":
        c = mix(c, DARK, 0.30 * smooth(FRAME_Z - 0.001, BAR_Z, p[:, 2]) * (n[:, 2] > 0.9))  # the bars sit lower
        xy, x, top = p[:, :2], WIDTH / 2 - FRAME / 2 + 0.003, LENGTH - FRAME / 2 + 0.003
        for a, b, w in [((-x, top - 0.045), (-x, top - 0.150), 0.0042), ((-x, top - 0.166), (-x, top - 0.186), 0.0036),
                        ((-x + 0.040, top), (-x + 0.125, top), 0.0042), ((-x + 0.141, top), (-x + 0.157, top), 0.0036)]:
            c = mix(c, SHINE, 0.85 * stroke(xy, a, b, w))
    else:
        # The streak down the handle, a little left of the middle, on the front and the back.
        wide = np.interp(p[:, 1], HANDLE[::-1, 0], HANDLE[::-1, 1])
        xy = np.stack([(p[:, 0] / wide + 0.30) * 0.02, p[:, 1]], 1)
        c = mix(c, LIGHT, 0.8 * stroke(xy, (0, 0.030), (0, 0.425), 0.0088))
        c = mix(c, SHINE, 0.85 * np.maximum(stroke(xy, (0, 0.105), (0, 0.385), 0.0044), stroke(xy, (0, 0.062), (0, 0.086), 0.0040)))
    return c


def paint_texture(m, positions, normals, uvs, tris):
    size = TEX * SS
    img, done = np.zeros((size, size, 3)), np.zeros((size, size), bool)
    for t, chart in zip(tris, m.charts):
        if chart in ("back", "hole copy"):
            continue
        uv = uvs[t] * size
        lo, hi = np.floor(uv.min(0)).astype(int), np.ceil(uv.max(0)).astype(int) + 1
        x, y = np.meshgrid(np.arange(lo[0], hi[0]), np.arange(lo[1], hi[1]))
        q = np.stack([x.ravel(), y.ravel()], 1)
        e1, e2, d = uv[1] - uv[0], uv[2] - uv[0], q + 0.5 - uv[0]
        area = e1[0] * e2[1] - e1[1] * e2[0]
        b1, b2 = (d[:, 0] * e2[1] - d[:, 1] * e2[0]) / area, (e1[0] * d[:, 1] - e1[1] * d[:, 0]) / area
        w = np.stack([1 - b1 - b2, b1, b2], 1)
        inside = (w > -1e-6).all(1)
        if not inside.any():
            continue
        w, q = w[inside], q[inside]
        n = w @ normals[t]
        img[q[:, 1], q[:, 0]] = paint(w @ positions[t], n / np.linalg.norm(n, axis=1, keepdims=True), chart)
        done[q[:, 1], q[:, 0]] = True
    # Down to size, averaging only painted samples; then spread the colour outwards over the gaps.
    block = lambda a: a.reshape(TEX, SS, TEX, SS, -1).sum((1, 3))
    count = block(done.astype(float))
    small = block(img * done[..., None]) / np.maximum(count, 1)
    have = count[..., 0] > 0
    for _ in range(12):
        near, total = np.zeros_like(small), np.zeros((TEX, TEX, 1))
        for dy, dx in [(0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)]:
            near += np.roll(small * have[..., None], (dy, dx), (0, 1))
            total += np.roll(have, (dy, dx), (0, 1))[..., None]
        grow = ~have & (total[..., 0] > 0)
        small[grow] = (near / np.maximum(total, 1))[grow]
        have |= grow
    small[~have] = MID
    return Image.fromarray(np.clip(np.round(small), 0, 255).astype(np.uint8), "RGB")


def main():
    m = build_mesh()
    positions, normals, uvs, tris, solid = weld(m)
    check(np.array(m.tris).reshape(-1, 3), solid)
    texture = paint_texture(m, positions, normals, uvs, tris)
    # Model.write takes Unity's axes (x mirrored, v from the bottom) and turns them into glTF's.
    model = Model()
    model.bones, model._world = {"root": (None, np.eye(4))}, {}
    count = len(positions)
    model.meshes = [("M_Prop", positions * [-1, 1, 1], normals * [-1, 1, 1], uvs * [1, -1] + [0, 1],
                     np.full((count, 4), "root", object), np.tile([1.0, 0, 0, 0], (count, 1)), tris[:, [0, 2, 1]],
                     "mtl_fly_swatter", ("tex_fly_swatter_diff", texture))]
    size = positions.max(0) - positions.min(0)
    path = props_lib.OUT / f"{ID}.glb"
    model.write(path, {"prop": NAME, "source": "tools/fly_swatter.py", "size": [round(float(v), 4) for v in size]})
    webp_models.convert(path)
    print(f"{len(tris)} triangles, {count} vertices")
    props_lib.main([ID])


if __name__ == "__main__":
    main()
