"""Extract Super Smash Bros. (N64) stages from Super Smash Bros. (USA).z64 into site/placer-models/ssb64-*.glb.
Uses HAL file table (0x1AC870, data base 0x1B2C6C), vpk0 decompression, internal relocation,
and the repo's existing N64 F3DEX2 + texture decoder (tools/oot_to_glb.py & tools/dk64_to_glb.py).
"""
import os, struct, sys
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import source_to_glb as s1
import qa_glb
from oot_to_glb import OoTRSP
from dk64_to_glb import decode as n64_decode, rgba5551, shift_scale

ROM_PATH = r"C:\Users\you\Desktop\Stage Games\Super Smash Bros. (USA).z64"
TABLE = 0x1AC870
DATA = 0x1B2C6C
UNIT = 1.0 / 100.0  # Smash 64 Mario ~160 units -> 1.6 m


def vpk0_decompress(src):
    assert src[:4] == b"vpk0", f"Not vpk0: {src[:4]}"
    out_size = struct.unpack_from(">I", src, 4)[0]
    pos = [8]
    bitbuf = [0]
    bitcnt = [0]

    def get_bit():
        if bitcnt[0] == 0:
            bitbuf[0] = src[pos[0]]
            pos[0] += 1
            bitcnt[0] = 8
        bitcnt[0] -= 1
        return (bitbuf[0] >> bitcnt[0]) & 1

    def get_bits(n):
        v = 0
        for _ in range(n):
            v = (v << 1) | get_bit()
        return v

    def read_tree():
        stack = []
        while True:
            if get_bit():
                if len(stack) < 2:
                    break
                r = stack.pop()
                l = stack.pop()
                stack.append((l, r))
            else:
                stack.append(get_bits(8))
        return stack[0] if stack else None

    def read_huff(tree):
        node = tree
        while isinstance(node, tuple):
            node = node[get_bit()]
        return get_bits(node)

    method = get_bits(8)
    off_tree = read_tree()
    len_tree = read_tree()
    out = bytearray()
    while len(out) < out_size:
        if get_bit() == 0:
            out.append(get_bits(8))
        else:
            if method == 0:
                back = read_huff(off_tree)
            else:
                u = read_huff(off_tree)
                if u < 3:
                    l = u + 1
                    u2 = read_huff(off_tree)
                    back = (l + (u2 << 2)) - 8
                else:
                    back = (u << 2) - 8
            length = read_huff(len_tree)
            for _ in range(length):
                out.append(out[-back])
    return bytes(out)


def load_file(rom, fid):
    w0, w1, w2 = struct.unpack_from(">III", rom, TABLE + fid * 12)
    comp = bool(w0 & 0x80000000)
    off = DATA + (w0 & 0x7FFFFFFF)
    rel_int = (w1 >> 16) & 0xFFFF
    csz = (w1 & 0xFFFF) * 4
    rel_ext = (w2 >> 16) & 0xFFFF
    dsz = (w2 & 0xFFFF) * 4
    raw = rom[off:off + csz]
    data = bytearray(vpk0_decompress(raw) if comp else raw[:dsz])
    # Resolve internal relocation chain (each word has next_word_idx in upper 16 bits, target_word_idx in lower 16 bits)
    cur = rel_int
    seen = set()
    while cur != 0xFFFF and cur * 4 + 4 <= len(data) and cur not in seen:
        seen.add(cur)
        val = struct.unpack_from(">I", data, cur * 4)[0]
        nxt = (val >> 16) & 0xFFFF
        tgt = (val & 0xFFFF) * 4
        struct.pack_into(">I", data, cur * 4, tgt)  # segment 0x00 + byte offset
        cur = nxt
    # Resolve external relocation chain into segment 0x01
    cur = rel_ext
    seen = set()
    while cur != 0xFFFF and cur * 4 + 4 <= len(data) and cur not in seen:
        seen.add(cur)
        val = struct.unpack_from(">I", data, cur * 4)[0]
        nxt = (val >> 16) & 0xFFFF
        tgt = (val & 0xFFFF) * 4
        struct.pack_into(">I", data, cur * 4, 0x01000000 | tgt)
        cur = nxt
    return bytes(data), rel_int, rel_ext


def find_dls(data):
    """Find top-level F3DEX2 display list entry offsets in a Smash 64 geometry file."""
    # Scan for G_ENDDL (0xDF000000 0x00000000) and walk backward while commands look like valid F3DEX2
    VALID_CMDS = {
        0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
        0xD3, 0xD6, 0xD7, 0xD8, 0xD9, 0xDA, 0xDB, 0xDC, 0xDD, 0xDE,
        0xE2, 0xE3, 0xE4, 0xE6, 0xE7, 0xE8, 0xE9, 0xEF,
        0xF0, 0xF2, 0xF3, 0xF4, 0xF5, 0xF6, 0xF7, 0xF8, 0xF9, 0xFA, 0xFB, 0xFC, 0xFD, 0xFE, 0xFF,
    }
    ends = []
    for i in range(0, len(data) - 7, 8):
        if data[i:i + 8] == b"\xdf\x00\x00\x00\x00\x00\x00\x00":
            ends.append(i)
    starts = []
    prev_end = -8
    for e in ends:
        s = e
        has_tri = False
        while s - 8 > prev_end:
            w0, w1 = struct.unpack_from(">II", data, s - 8)
            cmd = w0 >> 24
            if cmd not in VALID_CMDS:
                break
            if cmd in (0x05, 0x06):
                has_tri = True
            s -= 8
        if has_tri and e - s >= 24:
            starts.append(s)
        prev_end = e
    return starts


def convert_stage(rom, fids, dst, root_name, ext_fid=None):
    g = s1.GLB(root_name)
    g.j["asset"]["generator"] = "uma3d smash64_to_glb"
    tex_cache = {}
    mat_cache = {}
    all_pts = []
    ext_data = load_file(rom, ext_fid)[0] if ext_fid is not None else None

    def get_slice(segs, addr):
        seg = segs.get((addr >> 24) & 0xFF)
        if seg is None:
            return None
        o = addr & 0xFFFFFF
        return seg[o:] if o < len(seg) else None

    for fi, fid in enumerate(fids):
        data, _, _ = load_file(rom, fid)
        segs = {0: data}
        if ext_data is not None:
            segs[1] = ext_data
        out = {}
        rsp = OoTRSP(segs, out)
        rsp.texon = True  # Smash 64 enables G_TEXTURE at frame start before stage DLs
        rsp.tiles[5]["tmem"] = 0x100  # N64 standard TLUT tile 5 at TMEM 0x100
        for dl in find_dls(data):
            rsp.vc = [None] * 64
            rsp.texon = True
            rsp.run(dl)
        prims = []
        for (tkey, ts, tt), tris in out.items():
            if not tris:
                continue
            ti = None
            alpha = False
            if tkey is not None:
                if tkey not in tex_cache:
                    addr, pal, fmt, siz, w, h, line, dxt0, cms, cmt, shifts, shiftt, uls, ult = tkey
                    tbuf = get_slice(segs, addr)
                    tl = None
                    if fmt == 2 and pal is not None:
                        pd = get_slice(segs, pal)
                        if pd:
                            n = 16 if siz == 0 else 256
                            tl = rgba5551(np.frombuffer(pd[:n * 2].ljust(n * 2, b"\0"), ">u2"))
                    if tbuf and (fmt != 2 or tl is not None) and w > 0 and h > 0:
                        rgba = n64_decode(tbuf, fmt, siz, w, h, line, dxt0,
                                          tl if tl is not None else np.zeros((256, 4), np.uint8))
                        has_a = bool((rgba[..., 3] < 250).any())
                        im = Image.fromarray(rgba, "RGBA")
                        tex_cache[tkey] = (g.image(im, f"n64_{addr:08x}", has_a), has_a, w, h, shifts, shiftt, uls, ult)
                    else:
                        tex_cache[tkey] = (None, False, 1, 1, 0, 0, 0, 0)
                ti, alpha, tw, th, shifts, shiftt, uls, ult = tex_cache[tkey]
            else:
                tw, th, shifts, shiftt, uls, ult = 1, 1, 0, 0, 0, 0

            mkey = (ti, alpha)
            if mkey not in mat_cache:
                mat = {
                    "name": f"ssb_mat_{len(mat_cache)}",
                    "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
                    "doubleSided": True,
                }
                if ti is not None:
                    mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": ti}
                if alpha:
                    mat["alphaMode"] = "MASK"
                    mat["alphaCutoff"] = 0.5
                g.j["materials"].append(mat)
                mat_cache[mkey] = len(g.j["materials"]) - 1
            mi = mat_cache[mkey]

            ss = shift_scale(shifts) * ts
            st = shift_scale(shiftt) * tt
            pos_l, uv_l, col_l = [], [], []
            for tri in tris:
                for v in tri:
                    x, y, z, s, t, r, gr, b, a = v
                    pos_l.append((x * UNIT, y * UNIT, z * UNIT))
                    u_val = ((s * ss) - uls / 4.0) / max(tw, 1)
                    v_val = ((t * st) - ult / 4.0) / max(th, 1)
                    uv_l.append((u_val, v_val))
                    col_l.append((r, gr, b, 1.0))
            P = np.array(pos_l, np.float32)
            U = np.array(uv_l, np.float32)
            C = np.array(col_l, np.float32)
            T = np.arange(len(P), dtype=np.int32).reshape(-1, 3)
            N = s1.smooth_normals(P, T)
            prims.append(g.primitive(P, N, U, T, mi, C))
            all_pts.append(P)
        if prims:
            g.add_node({"name": f"file_{fid:04x}", "mesh": g.add_mesh(f"file_{fid:04x}", prims)})

    g.write(dst)
    spot = None
    if all_pts:
        pts = np.concatenate(all_pts)
        med = np.median(pts, axis=0)
        spot = [round(float(med[0]), 2), round(float(med[1]), 2), round(float(med[2]), 2)]
    return spot


STAGES = [
    ([0x0068], 0x0067, "Dream Land"),
    ([0x006A], None, "Peach's Castle"),
    ([0x0071], None, "Hyrule Castle"),
    ([0x006C], None, "Congo Jungle"),
    ([0x006D], None, "Sector Z"),
    ([0x006F], 0x006E, "Yoshi's Island"),
    ([0x0070], None, "Saffron City"),
    ([0x0069], None, "Planet Zebes"),
]

if __name__ == "__main__":
    rom = open(ROM_PATH, "rb").read()
    if "--inspect" in sys.argv:
        for fid in range(0x0060, 0x0110):
            try:
                d, ri, re_ = load_file(rom, fid)
                dls = find_dls(d)
                if len(dls) >= 3:
                    print(f"fid 0x{fid:04x}: len={len(d):6d} dls={len(dls)}")
            except Exception:
                pass
        sys.exit(0)
    targets = set(sys.argv[1:]) if len(sys.argv) > 1 else None
    all_ok = True
    for fids, ext_fid, display in STAGES:
        if targets and display not in targets and f"0x{fids[0]:04x}" not in targets:
            continue
        print(f"== Super Smash Bros. (N64) / {display} ({[hex(x) for x in fids]})")
        fname = f"ssb64-{s1.slug(display)}.glb"
        dst = os.path.join(ROOT, "site", "placer-models", fname)
        spot = convert_stage(rom, fids, dst, s1.slug(display), ext_fid=ext_fid)
        ok = qa_glb.check_glb(dst)
        all_ok = all_ok and ok
        s1.index_add(fname, display, "Super Smash Bros.", f"Super Smash Bros. (USA).z64 file 0x{fids[0]:04x}", spot)
        print(f"  indexed {fname} spot={spot}")
    sys.exit(0 if all_ok else 1)
