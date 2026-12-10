"""Minimal PMX 2.0/2.1 reader: vertices, faces, textures, materials and bones."""
import struct

import numpy as np


class Reader:
    def __init__(self, data):
        self.d, self.p = data, 0

    def r(self, fmt):
        v = struct.unpack_from("<" + fmt, self.d, self.p)
        self.p += struct.calcsize("<" + fmt)
        return v

    def one(self, fmt):
        return self.r(fmt)[0]


def read(path):
    rd = Reader(open(path, "rb").read())
    assert rd.d[:4] == b"PMX "
    rd.p = 4
    rd.one("f")
    g = rd.r(f"{rd.one('B')}B")
    enc, add_uv, vi, ti, mi, bi, mo, ri = g[:8]
    codec = "utf-16-le" if enc == 0 else "utf-8"
    sidx = {1: "b", 2: "h", 4: "i"}
    vidx = {1: "B", 2: "H", 4: "i"}

    def text():
        n = rd.one("i")
        s = rd.d[rd.p:rd.p + n].decode(codec)
        rd.p += n
        return s

    def idx(size):
        return rd.one(sidx[size])

    name = text(); text(); text(); text()

    nv = rd.one("i")
    pos = np.zeros((nv, 3), np.float32)
    nrm = np.zeros((nv, 3), np.float32)
    uv = np.zeros((nv, 2), np.float32)
    joints = np.zeros((nv, 4), np.int32)
    weights = np.zeros((nv, 4), np.float32)
    for v in range(nv):
        f = rd.r("8f")
        pos[v], nrm[v], uv[v] = f[0:3], f[3:6], f[6:8]
        rd.r(f"{4 * add_uv}f")
        w = rd.one("B")
        if w == 0:
            joints[v, 0], weights[v, 0] = idx(bi), 1
        elif w in (1, 3):
            joints[v, :2] = idx(bi), idx(bi)
            a = rd.one("f")
            weights[v, :2] = a, 1 - a
            if w == 3:
                rd.r("9f")
        else:
            joints[v] = [idx(bi) for _ in range(4)]
            weights[v] = rd.r("4f")
        rd.one("f")

    nf = rd.one("i")
    faces = np.array(rd.r(f"{nf}{vidx[vi]}"), np.uint32).reshape(-1, 3)

    textures = [text() for _ in range(rd.one("i"))]

    materials, start = [], 0
    for _ in range(rd.one("i")):
        mname = text(); text()
        diffuse = rd.r("4f"); rd.r("3f"); rd.one("f"); rd.r("3f")
        flags = rd.one("B")
        rd.r("4f"); rd.one("f")
        tex = idx(ti); idx(ti)
        rd.one("B")
        toon_shared = rd.one("B")
        idx(ti) if toon_shared == 0 else rd.one("B")
        text()
        count = rd.one("i") // 3
        materials.append({"name": mname, "diffuse": diffuse, "double_sided": bool(flags & 1),
                          "texture": textures[tex] if tex >= 0 else None,
                          "faces": faces[start:start + count]})
        start += count

    bones = []
    for _ in range(rd.one("i")):
        bname = text(); text()
        bpos = rd.r("3f")
        parent = idx(bi)
        rd.one("i")
        fl = rd.one("H")
        idx(bi) if fl & 1 else rd.r("3f")
        if fl & 0x300:
            idx(bi); rd.one("f")
        if fl & 0x400:
            rd.r("3f")
        if fl & 0x800:
            rd.r("6f")
        if fl & 0x2000:
            rd.one("i")
        if fl & 0x20:
            idx(bi); rd.one("i"); rd.one("f")
            for _ in range(rd.one("i")):
                idx(bi)
                if rd.one("B"):
                    rd.r("6f")
        bones.append({"name": bname, "parent": parent, "pos": np.array(bpos)})

    return {"name": name, "pos": pos, "normal": nrm, "uv": uv, "joints": joints,
            "weights": weights, "materials": materials, "bones": bones}
