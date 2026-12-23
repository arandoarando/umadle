"""Minimal scanline OpenEXR reader (uncompressed or ZIP/ZIPS, half/float channels), for the Source 2 lightmaps
Source 2 Viewer writes. OpenCV in this environment has no EXR codec."""
import struct, zlib, numpy as np
def read_exr(path):
    """Scanline OpenEXR, float32/half channels, NONE or ZIP/ZIPS compression -> (H, W, C) float32 in R,G,B,A order."""
    d = open(path, "rb").read()
    o = 8; hdr = {}
    while d[o] != 0:
        e = d.index(b"\0", o); name = d[o:e].decode(); o = e + 1
        e = d.index(b"\0", o); typ = d[o:e].decode(); o = e + 1
        sz = struct.unpack_from("<i", d, o)[0]; o += 4
        hdr[name] = d[o:o + sz]; o += sz
    o += 1
    chans, p, cl = [], 0, hdr["channels"]
    while cl[p] != 0:
        e = cl.index(b"\0", p); n = cl[p:e].decode(); p = e + 1
        pt = struct.unpack_from("<i", cl, p)[0]; p += 16
        chans.append((n, pt))
    x0, y0, x1, y1 = struct.unpack("<iiii", hdr["dataWindow"])
    W, H = x1 - x0 + 1, y1 - y0 + 1
    comp = hdr["compression"][0]
    lines = {0: 1, 2: 1, 3: 16}[comp]
    nblocks = (H + lines - 1) // lines
    offs = np.frombuffer(d, np.uint64, nblocks, o)
    sizes = [4 if pt == 2 else 2 for _, pt in chans]
    out = np.zeros((H, W, len(chans)), np.float32)
    for bi, off in enumerate(offs):
        off = int(off)
        y, n = struct.unpack_from("<ii", d, off)
        raw = d[off + 8:off + 8 + n]
        nl = min(lines, y1 + 1 - y)
        expect = nl * W * sum(sizes)
        if comp and n < expect:
            t = np.frombuffer(zlib.decompress(raw), np.uint8).astype(np.int32)
            t[1:] -= 128
            t = (np.cumsum(t) & 0xFF).astype(np.uint8)
            h = (len(t) + 1) // 2
            buf = np.empty(len(t), np.uint8); buf[0::2] = t[:h]; buf[1::2] = t[h:]
        else:
            buf = np.frombuffer(raw, np.uint8)
        q = 0
        for li in range(nl):
            for ci, (_, pt) in enumerate(chans):
                dt = np.float32 if pt == 2 else np.float16
                out[y - y0 + li, :, ci] = np.frombuffer(buf[q:q + W * sizes[ci]].tobytes(), dt)
                q += W * sizes[ci]
    names = [c for c, _ in chans]
    order = [names.index(c) for c in "RGBA" if c in names]
    return out[..., order]
