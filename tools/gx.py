"""GameCube / Wii building blocks shared by the Nintendo map converters (mkw_to_glb.py, ww_to_glb.py,
mp_to_glb.py): Yaz0, U8 and RARC archives, GX texture decoding and GX display lists."""
import struct
import numpy as np
from PIL import Image


# ---------------------------------------------------------------- compression / archives
def yaz0(data):
    if data[:4] != b"Yaz0": return data
    size = struct.unpack_from(">I", data, 4)[0]
    out = bytearray(size)
    src, dst, n = 16, 0, len(data)
    while dst < size and src < n:
        code = data[src]; src += 1
        for bit in range(8):
            if dst >= size: break
            if code & (0x80 >> bit):
                out[dst] = data[src]; dst += 1; src += 1
            else:
                b1, b2 = data[src], data[src + 1]; src += 2
                dist = ((b1 & 0xF) << 8 | b2) + 1
                ln = b1 >> 4
                if ln == 0: ln = data[src] + 0x12; src += 1
                else: ln += 2
                s = dst - dist
                if dist >= ln:
                    out[dst:dst + ln] = out[s:s + ln]
                else:
                    for i in range(ln): out[dst + i] = out[s + i]
                dst += ln
    return bytes(out)


def u8_archive(data):
    """Wii U8 archive -> {path: bytes}."""
    data = yaz0(data)
    assert data[:4] == b"\x55\xAA\x38\x2D", "not U8"
    root = struct.unpack_from(">I", data, 4)[0]
    count = struct.unpack_from(">I", data, root + 8)[0]
    strings = root + count * 12
    def name(o): return data[strings + o:data.index(b"\0", strings + o)].decode("latin-1")
    files, stack = {}, [(count, "")]
    i = 1
    while i < count:
        typ_name, a, b = struct.unpack_from(">III", data, root + i * 12)
        while stack and i >= stack[-1][0]: stack.pop()
        prefix = stack[-1][1] if stack else ""
        nm = name(typ_name & 0xFFFFFF)
        if typ_name >> 24:
            stack.append((b, prefix + nm + "/"))
        else:
            files[prefix + nm] = data[a:a + b]
        i += 1
    return files


def rarc_archive(data):
    """GameCube RARC archive -> {path: bytes} (Yaz0 inside is undone on read)."""
    data = yaz0(data)
    assert data[:4] == b"RARC", "not RARC"
    data_ofs = struct.unpack_from(">I", data, 0x0C)[0] + 0x20
    info = 0x20
    nnodes, node_ofs, nentries, entry_ofs, strsize, str_ofs = struct.unpack_from(">IIIIII", data, info)
    node_ofs += 0x20; entry_ofs += 0x20; str_ofs += 0x20
    def name(o): return data[str_ofs + o:data.index(b"\0", str_ofs + o)].decode("latin-1")
    files = {}
    def walk(ni, prefix):
        _, nameoff, _, nfiles, first = struct.unpack_from(">IIHHI", data, node_ofs + ni * 16)
        for e in range(first, first + nfiles):
            idx, _, flags_name, ofs, size = struct.unpack_from(">HHIII", data, entry_ofs + e * 20)
            flags, noff = flags_name >> 24, flags_name & 0xFFFFFF
            nm = name(noff)
            if nm in (".", ".."): continue
            if flags & 0x02:
                walk(ofs, prefix + nm + "/")
            else:
                f = data[data_ofs + ofs:data_ofs + ofs + size]
                files[prefix + nm] = yaz0(f)
    walk(0, "")
    return files


# ---------------------------------------------------------------- textures
def _untile(vals, w, h, bw, bh):
    """vals in block order (rows of blocks, each bw x bh) -> (h, w) array."""
    W, H = -(-w // bw) * bw, -(-h // bh) * bh
    a = vals[:W * H].reshape(H // bh, W // bw, bh, bw, *vals.shape[1:])
    a = a.swapaxes(1, 2).reshape(H, W, *vals.shape[1:])
    return a[:h, :w]


def _rgb565(v):
    v = v.astype(np.uint32)
    r, g, b = (v >> 11) & 31, (v >> 5) & 63, v & 31
    return np.stack([(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2), np.full_like(v, 255)], -1).astype(np.uint8)


def _rgb5a3(v):
    v = v.astype(np.uint32)
    opaque = (v & 0x8000) != 0
    r5, g5, b5 = (v >> 10) & 31, (v >> 5) & 31, v & 31
    a3, r4, g4, b4 = (v >> 12) & 7, (v >> 8) & 15, (v >> 4) & 15, v & 15
    r = np.where(opaque, (r5 << 3) | (r5 >> 2), r4 * 17)
    g = np.where(opaque, (g5 << 3) | (g5 >> 2), g4 * 17)
    b = np.where(opaque, (b5 << 3) | (b5 >> 2), b4 * 17)
    a = np.where(opaque, 255, (a3 << 5) | (a3 << 2) | (a3 >> 1))
    return np.stack([r, g, b, a], -1).astype(np.uint8)


def _ia8(v):
    v = v.astype(np.uint32)
    i, a = v & 0xFF, v >> 8
    return np.stack([i, i, i, a], -1).astype(np.uint8)


def palette(data, fmt, count):
    v = np.frombuffer(data, ">u2", count=count)
    return {0: _ia8, 1: _rgb565, 2: _rgb5a3}[fmt](v)


def texture_size(fmt, w, h):
    bw, bh, bpp = {0: (8, 8, 4), 1: (8, 4, 8), 2: (8, 4, 8), 3: (4, 4, 16), 4: (4, 4, 16), 5: (4, 4, 16), 6: (4, 4, 32),
                   8: (8, 8, 4), 9: (8, 4, 8), 10: (4, 4, 16), 14: (8, 8, 4)}[fmt]
    return (-(-w // bw) * bw) * (-(-h // bh) * bh) * bpp // 8


def decode_texture(data, fmt, w, h, pal=None):
    """GX texture -> RGBA PIL image. pal: (N, 4) uint8 for C4/C8/C14X2."""
    def nibbles(n):
        b = np.frombuffer(data, np.uint8, count=n // 2)
        return np.stack([b >> 4, b & 15], -1).ravel()
    W8, H8, H4, W4 = -(-w // 8) * 8, -(-h // 8) * 8, -(-h // 4) * 4, -(-w // 4) * 4
    if fmt == 0:  # I4
        i = _untile(nibbles(W8 * H8) * 17, w, h, 8, 8).astype(np.uint8)
        rgba = np.stack([i, i, i, np.full_like(i, 255)], -1)
    elif fmt == 1:  # I8
        i = _untile(np.frombuffer(data, np.uint8, count=W8 * H4), w, h, 8, 4)
        rgba = np.stack([i, i, i, np.full_like(i, 255)], -1)
    elif fmt == 2:  # IA4
        b = np.frombuffer(data, np.uint8, count=W8 * H4)
        b = _untile(b, w, h, 8, 4)
        i, a = (b & 15) * 17, (b >> 4) * 17
        rgba = np.stack([i, i, i, a], -1).astype(np.uint8)
    elif fmt == 3:
        rgba = _ia8(_untile(np.frombuffer(data, ">u2", count=W4 * H4), w, h, 4, 4))
    elif fmt == 4:
        rgba = _rgb565(_untile(np.frombuffer(data, ">u2", count=W4 * H4), w, h, 4, 4))
    elif fmt == 5:
        rgba = _rgb5a3(_untile(np.frombuffer(data, ">u2", count=W4 * H4), w, h, 4, 4))
    elif fmt == 6:  # RGBA8: per 4x4 block, 16 AR pairs then 16 GB pairs
        b = np.frombuffer(data, np.uint8, count=W4 * H4 * 4).reshape(-1, 2, 16, 2)
        px = np.stack([b[:, 0, :, 1], b[:, 1, :, 0], b[:, 1, :, 1], b[:, 0, :, 0]], -1).reshape(-1, 4)
        rgba = _untile(px, w, h, 4, 4)
    elif fmt in (8, 9, 10):
        if fmt == 8: idx = _untile(nibbles(W8 * H8), w, h, 8, 8)
        elif fmt == 9: idx = _untile(np.frombuffer(data, np.uint8, count=W8 * H4), w, h, 8, 4)
        else: idx = _untile(np.frombuffer(data, ">u2", count=W4 * H4) & 0x3FFF, w, h, 4, 4)
        if pal is None: pal = np.stack([np.arange(256)] * 3 + [np.full(256, 255)], -1).astype(np.uint8)
        rgba = pal[np.minimum(idx, len(pal) - 1)]
    elif fmt == 14:  # CMPR: 8x8 blocks of 2x2 DXT1 sub-blocks, big endian
        nb = (W8 // 8) * (H8 // 8) * 4
        blk = np.frombuffer(data, np.uint8, count=nb * 8).reshape(-1, 8)
        c0 = blk[:, 0].astype(np.uint32) << 8 | blk[:, 1]
        c1 = blk[:, 2].astype(np.uint32) << 8 | blk[:, 3]
        p0, p1 = _rgb565(c0).astype(np.int32), _rgb565(c1).astype(np.int32)
        gt = (c0 > c1)[:, None]
        p2 = np.where(gt, (2 * p0 + p1) // 3, (p0 + p1) // 2)
        p3 = np.where(gt, (p0 + 2 * p1) // 3, 0)
        p2[:, 3] = 255
        p3[:, 3] = np.where(gt[:, 0], 255, 0)
        pals = np.stack([p0, p1, p2, p3], 1).astype(np.uint8)  # (nb, 4, 4)
        bits = blk[:, 4:8]
        idx = np.stack([(bits >> s) & 3 for s in (6, 4, 2, 0)], -1)  # (nb, 4 rows, 4 cols)
        px = pals[np.arange(len(idx))[:, None, None], idx]  # (nb, 4 rows, 4 cols, rgba)
        # sub-blocks: per 8x8 block, order TL, TR, BL, BR
        px = px.reshape(H8 // 8, W8 // 8, 2, 2, 4, 4, 4)  # by, bx, sy, sx, y, x, c
        px = px.transpose(0, 2, 4, 1, 3, 5, 6).reshape(H8, W8, 4)
        rgba = px[:h, :w]
    else:
        raise ValueError(f"GX texture format {fmt}")
    return Image.fromarray(np.ascontiguousarray(rgba, np.uint8), "RGBA")


# ---------------------------------------------------------------- display lists
# Attribute order in a GX vertex: PNMTXIDX, TEX0..7MTXIDX, POS, NRM, CLR0, CLR1, TEX0..7.
ATTRS = ["pnmtx"] + [f"t{i}mtx" for i in range(8)] + ["pos", "nrm", "clr0", "clr1"] + [f"tex{i}" for i in range(8)]


def vcd_types(lo, hi):
    """CP VCD lo/hi -> {attr: 0 none / 1 direct / 2 index8 / 3 index16}."""
    t = {"pnmtx": lo & 1}
    for i in range(8): t[f"t{i}mtx"] = (lo >> (1 + i)) & 1
    t["pos"], t["nrm"], t["clr0"], t["clr1"] = (lo >> 9) & 3, (lo >> 11) & 3, (lo >> 13) & 3, (lo >> 15) & 3
    for i in range(8): t[f"tex{i}"] = (hi >> (2 * i)) & 3
    return t


def read_dl(dl, types, direct_sizes=None, big=True):
    """Parse draw commands. types: {attr: kind}; direct_sizes: {attr: bytes} for direct attributes other than
    matrix indices. Returns ({attr: int array of per-vertex values (indices, or the raw direct bytes' first value)},
    triangles (n, 3) as indices into those arrays, GX winding)."""
    direct_sizes = direct_sizes or {}
    order = [a for a in ATTRS if types.get(a)]
    sizes = []
    for a in order:
        k = types[a]
        sizes.append(1 if k == 1 and a.endswith("mtx") else direct_sizes.get(a, 1) if k == 1 else 1 if k == 2 else 2)
    vsize = sum(sizes)
    cols = {a: [] for a in order}
    tris = []
    o, n, base = 0, len(dl), 0
    while o < n:
        op = dl[o]; o += 1
        if op == 0: continue
        if op == 0x08: o += 5; continue
        if op == 0x10:
            cnt = struct.unpack_from(">H", dl, o)[0]; o += 4 + (cnt + 1) * 4; continue
        if op in (0x20, 0x28, 0x30, 0x38): o += 4; continue
        if op == 0x40: o += 8; continue
        if op == 0x48: continue
        if op == 0x61: o += 4; continue
        prim = op & 0xF8
        if prim not in (0x80, 0x88, 0x90, 0x98, 0xA0, 0xA8, 0xB0, 0xB8): break
        cnt = struct.unpack_from(">H", dl, o)[0]; o += 2
        raw = np.frombuffer(dl, np.uint8, count=cnt * vsize, offset=o).reshape(cnt, vsize)
        o += cnt * vsize
        c = 0
        for a, s in zip(order, sizes):
            if s == 1: cols[a].append(raw[:, c].astype(np.int64))
            elif s == 2: cols[a].append(raw[:, c].astype(np.int64) << 8 | raw[:, c + 1])
            else: cols[a].append(raw[:, c].astype(np.int64))
            c += s
        i = np.arange(cnt) + base
        if prim in (0x80, 0x88):  # quads
            q = i[:cnt // 4 * 4].reshape(-1, 4)
            tris += [q[:, [0, 1, 2]], q[:, [0, 2, 3]]]
        elif prim == 0x90:
            tris.append(i[:cnt // 3 * 3].reshape(-1, 3))
        elif prim == 0x98 and cnt >= 3:
            k = np.arange(cnt - 2)
            t = np.stack([i[k], i[k + 1], i[k + 2]], 1)
            odd = k % 2 == 1
            t[odd] = t[odd][:, [1, 0, 2]]
            tris.append(t)
        elif prim == 0xA0 and cnt >= 3:
            k = np.arange(1, cnt - 1)
            tris.append(np.stack([np.full_like(k, i[0]), i[k], i[k + 1]], 1))
        base += cnt
    out = {a: (np.concatenate(v) if v else np.zeros(0, np.int64)) for a, v in cols.items()}
    return out, (np.concatenate(tris) if tris else np.zeros((0, 3), np.int64))
