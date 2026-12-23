"""Turn a Spyro the Dragon (PS1) level file (sfNN.bin) into one .glb the stage placer can load.

    python tools/spyro_to_glb.py <sfNN.bin> <out.glb>
    python tools/spyro_to_glb.py --library

A port of noclip.website's Spyro loader (src/Spyro/bin.ts, credit Kly_Men_COmpany's Spyro World Viewer):
the level's ground parts at full detail, each polygon textured with its tile (decoded from the VRAM image
in the file: 64x64 corner set, else the 32x32 mid tile) and coloured by its vertex colours. LOD polys,
the skybox and mobys aren't included. Spyro's Z up becomes Y up; 80 units = 1 m (Spyro is about 1 m long).
"""
import os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals, C as Z_UP_TO_Y_UP

UNIT = 1 / 80
VRAM_SIZE = 524288


class Tile:
    def __init__(self, d, o):
        self.baseX, self.baseY, p0, p1, self.xx, self.yy, f1, f2 = d[o:o + 8]
        self.size = 32 if f2 & 128 else 16
        self.depth = 15 if f2 & 1 else 8 if f1 & 128 else 4
        shift = (f1 & 7) * {4: 256, 8: 128, 15: 64}[self.depth]
        self.x3 = self.baseX + shift
        self.y3 = self.baseY + (256 if f1 & 16 else 0)
        self.pageX = (p0 & 31) * 16
        self.pageY = (p0 >> 6) | (p1 << 2)
        self.rotation = ((f2 & 127) >> 4) & 7


def bgr555(w):
    w = w.astype(np.uint32)
    return np.stack([(w & 31) * 255 // 31, ((w >> 5) & 31) * 255 // 31, ((w >> 10) & 31) * 255 // 31,
                     np.where((w >> 15) & 1, 0, 255)], -1).astype(np.uint8)


def decode_tile(vram, t):
    s = t.size
    get = lambda x0, y0, w, h: vram[np.clip(np.arange(y0, y0 + h), 0, 511)][:, np.clip(np.arange(x0, x0 + w), 0, 511)]
    flat = vram.ravel()
    clut_at = t.pageY * 512 + t.pageX
    if t.depth == 4:
        words = get(t.x3 >> 2, t.y3, s // 4, s)
        idx = np.stack([(words >> (4 * n)) & 15 for n in range(4)], -1).reshape(s, s)
        clut = bgr555(flat[clut_at:clut_at + 16])
        return clut[idx]
    if t.depth == 8:
        words = get(t.x3 >> 1, t.y3, s // 2, s)
        idx = np.stack([words & 255, (words >> 8) & 255], -1).reshape(s, s)
        clut = bgr555(flat[clut_at:clut_at + 256])
        return clut[np.minimum(idx, len(clut) - 1)]
    return bgr555(get(t.x3, t.y3, s, s))


def rotate(a, rot):
    turn = lambda x: np.rot90(x, -1)  # (y, x) -> (x, size-1-y)
    mirror = lambda x: x[:, ::-1]
    flip = lambda x: x[::-1]
    return {1: lambda x: mirror(flip(turn(x))), 2: lambda x: turn(turn(x)), 3: lambda x: mirror(flip(x)),
            4: lambda x: mirror(turn(x)), 5: mirror, 6: lambda x: flip(turn(x)), 7: flip}.get(rot, lambda x: x)(a)


def load(path):
    data = open(path, "rb").read()
    U = lambda o: struct.unpack_from("<I", data, o)[0]
    vram_ofs = U(0)
    vram = np.frombuffer(data, "<u2", count=VRAM_SIZE // 2, offset=vram_ofs).reshape(512, 512)
    sub2 = U(8)
    tl_size = U(sub2)
    texlist = data[sub2:sub2 + tl_size + 16]
    gp = sub2 + tl_size
    ground_size = U(gp) - 4
    ground = data[gp + 4:gp + 4 + ground_size]
    # Texture headers (Spyro 1: lod/mid pairs, then 'spr' corner groups).
    count = struct.unpack_from("<I", texlist, 4)[0]
    tiles, o = [], 8
    for i in range(count):
        o += 8; tiles.append([Tile(texlist, o), None]); o += 8
    o = 8 + 16 * count
    for i in range(count):
        o += 8
        tiles[i][1] = [Tile(texlist, o + 8 * j) for j in range(4)]
        o += 32 + 8 * 16
    images = []
    for mid, cor in tiles:
        m = rotate(decode_tile(vram, mid), mid.rotation)
        if cor and all(c.size == 32 for c in cor):
            c = [rotate(decode_tile(vram, t), t.rotation) for t in cor]
            images.append((np.concatenate([np.concatenate([c[0], c[1]], 1), np.concatenate([c[2], c[3]], 1)], 0), m))
        else:
            images.append((None, m))
    return ground, images


def convert(path, dst):
    ground, images = load(path)
    tile_count = len(images)
    invalid = [not images[i][1][..., :3].any() for i in range(tile_count)]
    UVS = {"TL": (0, 1), "TR": (1, 1), "BR": (1, 0), "BL": (0, 0)}
    per_tile = {i: [] for i in range(tile_count)}  # (verts(3,3), colors(3,3), uvs(3,2))
    verts, cols = [], []
    part_count = struct.unpack_from("<I", ground, 0)[0]
    off = 4
    for _ in range(part_count):
        p = struct.unpack_from("<I", ground, off)[0] + 8; off += 4
        hy, hx, _, hz = struct.unpack_from("<hhhh", ground, p)
        lodv, lodc, lodp, _, mdlv, mdlc, mdlp, water = ground[p + 8:p + 16]
        p += 20
        p += lodv * 4 + lodc * 4 + lodp * 8  # LOD data: skipped
        b = np.frombuffer(ground, np.uint8, count=mdlv * 4, offset=p).reshape(-1, 4).astype(np.int64); p += mdlv * 4
        z = (b[:, 0] | ((b[:, 1] & 3) << 8)) + hz
        y = ((b[:, 1] >> 2) | ((b[:, 2] & 31) << 6)) + hy
        x = ((b[:, 2] >> 5) | (b[:, 3] << 3)) + hx
        v0 = sum(len(v) for v in verts)
        verts.append(np.stack([x, y, z], 1).astype(np.float64))
        c0 = sum(len(c) for c in cols)
        cols.append(np.frombuffer(ground, np.uint8, count=mdlc * 4, offset=p).reshape(-1, 4)[:, :3].astype(np.float32) / 255)
        p += mdlc * 4 * 2
        for _ in range(mdlp):
            vi = ground[p:p + 4]; ci = ground[p + 4:p + 8]; tile = ground[p + 8] & 127; perm = ground[p + 9]
            p += 16
            if tile >= tile_count or invalid[tile]: continue
            A, B, Cc, D = UVS["TL"], UVS["TR"], UVS["BR"], UVS["BL"]
            if vi[0] == vi[1]:
                base = [A, B, Cc, D]
                pm = [[0, 1, 2, 3], [3, 0, 1, 2], [2, 3, 0, 1], [1, 2, 3, 0]][perm & 3]
                A, B, Cc, D = (base[k] for k in pm)
                per_tile[tile].append(((v0 + vi[1], v0 + vi[2], v0 + vi[3]), (c0 + ci[1], c0 + ci[2], c0 + ci[3]), (A, Cc, D)))
            else:
                per_tile[tile].append(((v0 + vi[0], v0 + vi[1], v0 + vi[2]), (c0 + ci[0], c0 + ci[1], c0 + ci[2]), (A, B, Cc)))
                per_tile[tile].append(((v0 + vi[0], v0 + vi[2], v0 + vi[3]), (c0 + ci[0], c0 + ci[2], c0 + ci[3]), (A, Cc, D)))
    V = np.concatenate(verts); Cl = np.concatenate(cols)
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    prims, tris_total = [], 0
    for t, faces in per_tile.items():
        if not faces: continue
        vi = np.array([f[0] for f in faces]).ravel()
        ci = np.array([f[1] for f in faces]).ravel()
        uv = np.array([f[2] for f in faces], np.float32).reshape(-1, 2)
        pos = (V[np.minimum(vi, len(V) - 1)] @ Z_UP_TO_Y_UP.T) * UNIT
        col = np.concatenate([np.minimum(Cl[np.minimum(ci, len(Cl) - 1)] * 2, 1), np.ones((len(ci), 1), np.float32)], 1)
        tris = np.arange(len(pos)).reshape(-1, 3)
        big, mid = images[t]
        im = big if big is not None else mid
        has_a = bool((im[..., 3] < 255).any())
        tex = g.image(Image.fromarray(np.ascontiguousarray(im), "RGBA"), f"tile{t}", has_a, (33071, 33071))
        mat = {"name": f"tile{t}", "doubleSided": True, "pbrMetallicRoughness": {"baseColorTexture": {"index": tex}, "metallicFactor": 0, "roughnessFactor": 1}}
        if has_a: mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
        g.j["materials"].append(mat)
        prims.append(g.primitive(pos, smooth_normals(pos, tris), uv, tris, len(g.j["materials"]) - 1, col))
        tris_total += len(tris)
    g.add_node({"name": "level", "mesh": g.add_mesh("level", prims)})
    g.write(dst)
    print(f"{dst}: {tris_total:,} triangles, {len(prims)} tiles, {os.path.getsize(dst) / 1e6:.1f} MB")
    c = (V.min(0) + V.max(0)) / 2
    top = (np.array([c[0], c[1], V.max(0)[2]]) @ Z_UP_TO_Y_UP.T) * UNIT
    return [round(float(x), 2) for x in top]


def library():
    from source_to_glb import ROOT, index_add, slug
    game = "Spyro the Dragon"
    gdir = os.path.join(ROOT, "Maps", game)
    for mp in sorted(os.listdir(gdir)):
        bins = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.startswith("sf") and f.endswith(".bin")]
        if not bins: continue
        file = slug(mp) + ".glb"
        print(f"== {game} / {mp}")
        spot = convert(bins[0], os.path.join(ROOT, "site", "placer-models", file))
        index_add(file, mp, game, os.path.relpath(bins[0], ROOT).replace("\\", "/"), spot)


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2])
