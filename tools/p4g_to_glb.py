"""Turn Persona 4 Golden PC field archives (data.cpk -> field/pack/fXXX_YYY.arc -> AMD/GMO) into placer .glbs.

    python tools/p4g_to_glb.py <data.cpk> <arc_name> <out.glb>
"""
import math, os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals

UNIT = 0.01  # P4G world units are centimetres -> metres


# ---------------------------------------------------------------- CRI CPK / UTF / CRILAYLA
def _utf_val(buf, pos, ctype, strings_off, data_off):
    if ctype == 0: return buf[pos], pos + 1
    if ctype == 1: return struct.unpack_from(">b", buf, pos)[0], pos + 1
    if ctype == 2: return struct.unpack_from(">H", buf, pos)[0], pos + 2
    if ctype == 3: return struct.unpack_from(">h", buf, pos)[0], pos + 2
    if ctype == 4: return struct.unpack_from(">I", buf, pos)[0], pos + 4
    if ctype == 5: return struct.unpack_from(">i", buf, pos)[0], pos + 4
    if ctype == 6: return struct.unpack_from(">Q", buf, pos)[0], pos + 8
    if ctype == 7: return struct.unpack_from(">q", buf, pos)[0], pos + 8
    if ctype == 8: return struct.unpack_from(">f", buf, pos)[0], pos + 4
    if ctype == 10:
        o = struct.unpack_from(">I", buf, pos)[0]
        return buf[strings_off + o:buf.index(b"\0", strings_off + o)].decode("utf-8", "replace"), pos + 4
    if ctype == 11:
        o, sz = struct.unpack_from(">II", buf, pos)
        return buf[data_off + o:data_off + o + sz], pos + 8
    raise ValueError(f"Unknown UTF ctype {ctype}")


def read_utf(buf):
    if buf[:4] != b"@UTF":
        b = bytearray(buf)
        m = 0x655F
        for i in range(len(b)):
            b[i] ^= (m & 0xFF)
            m = (m * 0x4115) & 0xFFFF
        buf = bytes(b)
    assert buf[:4] == b"@UTF"
    rows_off, strings_off, data_off, name_off, ncols, row_sz, nrows = struct.unpack_from(">IIIIHHI", buf, 8)
    rows_off += 8
    strings_off += 8
    data_off += 8
    def cstr(o): return buf[strings_off + o:buf.index(b"\0", strings_off + o)].decode("utf-8", "replace")
    cols, pos = [], 32
    for _ in range(ncols):
        flags = buf[pos]; pos += 1
        cname = cstr(struct.unpack_from(">I", buf, pos)[0]); pos += 4
        st, ct = flags & 0xF0, flags & 0x0F
        cv, pos = (_utf_val(buf, pos, ct, strings_off, data_off) if st == 0x30 else (None, pos))
        cols.append((cname, st, ct, cv))
    rows = []
    for r in range(nrows):
        rp, row = rows_off + r * row_sz, {}
        for cname, st, ct, cv in cols:
            if st == 0x30: row[cname] = cv
            elif st == 0x50: row[cname], rp = _utf_val(buf, rp, ct, strings_off, data_off)
            else: row[cname] = None
        rows.append(row)
    return rows


def crilayla_decompress(data):
    if data[:8] != b"CRILAYLA":
        return data
    uncomp_sz, hdr_off = struct.unpack_from("<II", data, 8)
    out = bytearray(uncomp_sz + 0x100)
    out[:0x100] = data[16 + hdr_off:16 + hdr_off + 0x100]
    bit_pos = (16 + hdr_off) * 8

    def get_bits(n):
        nonlocal bit_pos
        val = 0
        for _ in range(n):
            bit_pos -= 1
            val = (val << 1) | ((data[bit_pos >> 3] >> (bit_pos & 7)) & 1)
        return val

    dst = uncomp_sz + 0x100
    while dst > 0x100:
        if get_bits(1):
            back_off = get_bits(13) + 3
            length = 3
            for bits in (2, 3, 5, 8):
                v = get_bits(bits)
                length += v
                if v != (1 << bits) - 1:
                    break
            else:
                while True:
                    v = get_bits(8)
                    length += v
                    if v != 255:
                        break
            for _ in range(length):
                dst -= 1
                out[dst] = out[dst + back_off]
        else:
            dst -= 1
            out[dst] = get_bits(8)
    return bytes(out)


class CPK:
    def __init__(self, path):
        self.path = path
        self.f = open(path, "rb")
        sz = struct.unpack_from("<Q", self.f.read(16), 8)[0]
        info = read_utf(self.f.read(sz))[0]
        self.toc_off = info["TocOffset"]
        self.content_off = info["ContentOffset"]
        self.base = self.toc_off if self.toc_off < self.content_off else self.content_off
        self.f.seek(self.toc_off)
        tsz = struct.unpack_from("<Q", self.f.read(16), 8)[0]
        self.entries = {}
        for r in read_utf(self.f.read(tsz)):
            d = r.get("DirName") or ""
            key = (f"{d}/{r['FileName']}" if d else r["FileName"]).lower()
            self.entries[key] = (self.base + r["FileOffset"], r["FileSize"], r["ExtractSize"])

    def read(self, key):
        off, sz, esz = self.entries[key.lower()]
        self.f.seek(off)
        raw = self.f.read(sz)
        return crilayla_decompress(raw) if raw[:8] == b"CRILAYLA" else raw


# ---------------------------------------------------------------- TIM2 texture decoder
def decode_tim2(data):
    if data[:4] != b"TIM2":
        return None
    ver, fmt, nimg = struct.unpack_from("<BBH", data, 4)
    o = 16 if fmt == 0 else 128
    if o + 48 > len(data):
        return None
    tot, clut_sz, img_sz, hdr_sz, clut_c, img_f, mips, clut_t, img_t, w, h = struct.unpack_from("<IIIHHBBBBHH", data, o)
    img_data = data[o + hdr_sz:o + hdr_sz + img_sz]
    clut_data = data[o + hdr_sz + img_sz:o + hdr_sz + img_sz + clut_sz]

    def decode_clut():
        ct = clut_t & 0x7F
        linear = bool(clut_t & 0x80)
        if ct == 3:  # RGBA8888
            pal = np.frombuffer(clut_data[:clut_c * 4], np.uint8).reshape(-1, 4).copy()
            pal[:, 3] = np.minimum(255, pal[:, 3].astype(np.uint16) * 2).astype(np.uint8)
        elif ct == 2:  # RGB888
            rgb = np.frombuffer(clut_data[:clut_c * 3], np.uint8).reshape(-1, 3)
            pal = np.concatenate([rgb, np.full((len(rgb), 1), 255, np.uint8)], 1)
        elif ct == 1:  # A1B5G5R5
            v = np.frombuffer(clut_data[:clut_c * 2], "<u2").astype(np.uint32)
            r = ((v & 31) << 3) | ((v & 31) >> 2)
            g = (((v >> 5) & 31) << 3) | (((v >> 5) & 31) >> 2)
            b = (((v >> 10) & 31) << 3) | (((v >> 10) & 31) >> 2)
            a = np.where(v & 0x8000, 255, 0)
            pal = np.stack([r, g, b, a], -1).astype(np.uint8)
        else:
            return None
        # PS2 CSM1 CLUT swizzle for 256-color palettes (unless linear bit 0x80 is set)
        if not linear and len(pal) == 256 and img_t == 5:
            unswiz = np.zeros_like(pal)
            for i in range(256):
                grp = i & 0x18
                if grp == 0x08: j = i + 8
                elif grp == 0x10: j = i - 8
                else: j = i
                unswiz[i] = pal[j]
            pal = unswiz
        return pal

    if img_t == 5:  # 8-bit paletted
        pal = decode_clut()
        if pal is None: return None
        idx = np.frombuffer(img_data[:w * h], np.uint8).reshape(h, w)
        rgba = pal[np.minimum(idx, len(pal) - 1)]
    elif img_t == 4:  # 4-bit paletted
        pal = decode_clut()
        if pal is None: return None
        b = np.frombuffer(img_data[:(w * h + 1) // 2], np.uint8)
        idx = np.stack([b & 15, b >> 4], -1).ravel()[:w * h].reshape(h, w)
        rgba = pal[np.minimum(idx, len(pal) - 1)]
    elif img_t == 3:  # RGBA8888
        rgba = np.frombuffer(img_data[:w * h * 4], np.uint8).reshape(h, w, 4).copy()
        rgba[..., 3] = np.minimum(255, rgba[..., 3].astype(np.uint16) * 2).astype(np.uint8)
    elif img_t == 2:  # RGB888
        rgb = np.frombuffer(img_data[:w * h * 3], np.uint8).reshape(h, w, 3)
        rgba = np.concatenate([rgb, np.full((h, w, 1), 255, np.uint8)], -1)
    elif img_t == 1:  # A1B5G5R5
        v = np.frombuffer(img_data[:w * h * 2], "<u2").reshape(h, w).astype(np.uint32)
        rgba = np.stack([((v & 31) << 3), (((v >> 5) & 31) << 3), (((v >> 10) & 31) << 3), np.where(v & 0x8000, 255, 0)], -1).astype(np.uint8)
    else:
        return None
    return Image.fromarray(np.ascontiguousarray(rgba, np.uint8), "RGBA")


# ---------------------------------------------------------------- GMO parser
def euler_zyx(rx, ry, rz):
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Rz @ Ry @ Rx


def quat_mat(x, y, z, w):
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def iter_chunks(buf, start, end):
    o = start
    while o + 8 <= end:
        ctype, args_off, next_off = struct.unpack_from("<HHI", buf, o)
        if next_off == 0 or o + next_off > end:
            break
        yield ctype, args_off, o, o + next_off
        o += next_off


def parse_arrays(buf, o, args_off, end, pos_bias, uv_bias):
    p = o + args_off
    fmt, nverts, nmorphs, fmt2 = struct.unpack_from("<IIII", buf, p)
    p += 16
    if nverts == 0:
        return None
    tex_t = fmt & 3
    clr_t = (fmt >> 2) & 7
    nrm_t = (fmt >> 5) & 3
    pos_t = (fmt >> 7) & 3
    wgt_t = (fmt >> 9) & 3
    nwgt = ((fmt >> 14) & 7) + 1 if wgt_t else 0
    # Compute byte sizes & alignment (PSP GU rules)
    def align(off, a): return (off + a - 1) & ~(a - 1) if a > 1 else off
    fields = []
    cur = 0
    if wgt_t:
        sz = (0, 1, 2, 4)[wgt_t]
        cur = align(cur, sz)
        fields.append(("wgt", cur, wgt_t, nwgt))
        cur += sz * nwgt
    if tex_t:
        sz = (0, 1, 2, 4)[tex_t]
        cur = align(cur, sz)
        fields.append(("uv", cur, tex_t, 2))
        cur += sz * 2 * (1 + (fmt2 & 0xF))
    if clr_t:
        sz = 2 if clr_t in (4, 5, 6) else (4 if clr_t == 7 else 0)
        if sz:
            cur = align(cur, sz)
            fields.append(("clr", cur, clr_t, 1))
            cur += sz
    if nrm_t:
        sz = (0, 1, 2, 4)[nrm_t]
        cur = align(cur, sz)
        fields.append(("nrm", cur, nrm_t, 3))
        cur += sz * 3
    if pos_t:
        sz = (0, 1, 2, 4)[pos_t]
        cur = align(cur, sz)
        fields.append(("pos", cur, pos_t, 3))
        cur += sz * 3
    max_a = max((1, 1, 2, 4)[t] for k, _, t, _ in fields if k != "clr") if fields else 1
    if clr_t == 7: max_a = max(max_a, 4)
    elif clr_t in (4, 5, 6): max_a = max(max_a, 2)
    stride = align(cur, max_a)
    if stride == 0 or p + nverts * stride > end:
        return None
    raw = np.frombuffer(buf, np.uint8, count=nverts * stride, offset=p).reshape(nverts, stride)
    out = {"n": nverts}
    for kind, foff, ft, cnt in fields:
        if kind == "pos":
            if ft == 3:
                P = np.ascontiguousarray(raw[:, foff:foff + 12]).view("<f4").reshape(nverts, 3).astype(np.float64)
            elif ft == 2:
                P = np.ascontiguousarray(raw[:, foff:foff + 6]).view("<i2").reshape(nverts, 3).astype(np.float64) / 32768.0
                if pos_bias is not None:
                    P = P * pos_bias[3:6] + pos_bias[0:3]
            elif ft == 1:
                P = np.ascontiguousarray(raw[:, foff:foff + 3]).view("<i1").reshape(nverts, 3).astype(np.float64) / 128.0
                if pos_bias is not None:
                    P = P * pos_bias[3:6] + pos_bias[0:3]
            out["pos"] = P
        elif kind == "uv":
            if ft == 3:
                U = np.ascontiguousarray(raw[:, foff:foff + 8]).view("<f4").reshape(nverts, 2).astype(np.float64)
            elif ft == 2:
                U = np.ascontiguousarray(raw[:, foff:foff + 4]).view("<u2").reshape(nverts, 2).astype(np.float64) / 32768.0
                if uv_bias is not None:
                    U = U * uv_bias[2:4] + uv_bias[0:2]
            elif ft == 1:
                U = np.ascontiguousarray(raw[:, foff:foff + 2]).view("<u1").reshape(nverts, 2).astype(np.float64) / 128.0
                if uv_bias is not None:
                    U = U * uv_bias[2:4] + uv_bias[0:2]
            out["uv"] = U.astype(np.float32)
        elif kind == "clr":
            if ft == 7:
                C = np.ascontiguousarray(raw[:, foff:foff + 4]).astype(np.float32) / 255.0
            elif ft == 6:  # PF4444
                v = np.ascontiguousarray(raw[:, foff:foff + 2]).view("<u2").ravel()
                C = np.stack([(v & 15) / 15.0, ((v >> 4) & 15) / 15.0, ((v >> 8) & 15) / 15.0, ((v >> 12) & 15) / 15.0], -1).astype(np.float32)
            elif ft == 5:  # PF5551
                v = np.ascontiguousarray(raw[:, foff:foff + 2]).view("<u2").ravel()
                C = np.stack([(v & 31) / 31.0, ((v >> 5) & 31) / 31.0, ((v >> 10) & 31) / 31.0, (v >> 15).astype(np.float32)], -1).astype(np.float32)
            else:
                v = np.ascontiguousarray(raw[:, foff:foff + 2]).view("<u2").ravel()
                C = np.stack([(v & 31) / 31.0, ((v >> 5) & 63) / 63.0, ((v >> 11) & 31) / 31.0, np.ones(nverts)], -1).astype(np.float32)
            out["clr"] = C
    return out


def parse_gmo(gmo, g, mat_prefix="m"):
    if gmo[:11] != b"OMG.00.1PSP":
        return 0, []
    # Find MODEL chunk (0x0003) inside FILE (0x0002)
    model_span = None
    for ct, _, o, end in iter_chunks(gmo, 16, len(gmo)):
        if ct == 0x0002:
            child_off, _ = struct.unpack_from("<II", gmo, o + 8)
            for ct2, _, o2, end2 in iter_chunks(gmo, o + child_off, end):
                if ct2 == 0x0003:
                    model_span = (o2, end2)
                    break
    if not model_span:
        return 0, []
    mo, mend = model_span
    child_off, _ = struct.unpack_from("<II", gmo, mo + 8)

    pos_bias = None
    uv_bias = None
    bones = []
    parts = []
    materials = []
    textures = []

    for ct, ao, o, end in iter_chunks(gmo, mo + child_off, mend):
        if ct == 0x8015:  # VERTEX_OFFSET
            vfmt = struct.unpack_from("<I", gmo, o + 8)[0]
            nf = (end - o - 12) // 4
            flts = np.array(struct.unpack_from(f"<{nf}f", gmo, o + 12), np.float64)
            if (vfmt & 0x180) and nf >= 6:
                pos_bias = flts[:6]
            elif (vfmt & 0x03) and nf >= 4:
                uv_bias = flts[:4]
        elif ct == 0x0004:  # BONE
            co, _ = struct.unpack_from("<II", gmo, o + 8)
            b = {"parent": -1, "t": np.zeros(3), "R": np.eye(3), "s": np.ones(3), "parts": []}
            for bct, _, bo, bend in iter_chunks(gmo, o + co, end):
                if bct == 0x8041:
                    b["parent"] = struct.unpack_from("<I", gmo, bo + 8)[0] & 0xFFF
                elif bct == 0x8048:
                    b["t"] = np.array(struct.unpack_from("<3f", gmo, bo + 8), np.float64)
                elif bct == 0x8049:
                    b["R"] = euler_zyx(*struct.unpack_from("<3f", gmo, bo + 8))
                elif bct == 0x804A:
                    rx, ry, rz = struct.unpack_from("<3f", gmo, bo + 8)
                    b["R"] = euler_zyx(rx, ry, rz)
                elif bct == 0x804B:
                    b["R"] = quat_mat(*struct.unpack_from("<4f", gmo, bo + 8))
                elif bct == 0x804C:
                    b["s"] = np.array(struct.unpack_from("<3f", gmo, bo + 8), np.float64)
                elif bct == 0x804E:
                    b["parts"].append(struct.unpack_from("<I", gmo, bo + 8)[0] & 0xFFF)
            bones.append(b)
        elif ct == 0x0005:  # PART
            co, _ = struct.unpack_from("<II", gmo, o + 8)
            p_meshes, p_arrays = [], []
            for pct, pao, po, pend in iter_chunks(gmo, o + co, end):
                if pct == 0x0006:  # MESH
                    mco, _ = struct.unpack_from("<II", gmo, po + 8)
                    mat_i = 0
                    draws = []
                    for mct, _, mpo, mpend in iter_chunks(gmo, po + mco, pend):
                        if mct == 0x8061:
                            mat_i = struct.unpack_from("<I", gmo, mpo + 8)[0] & 0xFFF
                        elif mct == 0x8066:
                            arr_ref, mode, nv, nprim = struct.unpack_from("<IIII", gmo, mpo + 8)
                            arr_i = arr_ref & 0xFFF
                            if mode & 0x100:  # SEQUENTIAL
                                start_v = struct.unpack_from("<I", gmo, mpo + 24)[0] if mpend >= mpo + 28 else 0
                                draws.append((arr_i, mode & 0xF, nv, nprim, True, start_v))
                            else:
                                cnt = nv * nprim
                                idxs = np.frombuffer(gmo, "<u2", count=cnt, offset=mpo + 24)
                                draws.append((arr_i, mode & 0xF, nv, nprim, False, idxs))
                    p_meshes.append((mat_i, draws))
                elif pct == 0x0007:  # ARRAYS
                    p_arrays.append(parse_arrays(gmo, po, pao, pend, pos_bias, uv_bias))
            parts.append((p_meshes, p_arrays))
        elif ct == 0x0008:  # MATERIAL
            co, _ = struct.unpack_from("<II", gmo, o + 8)
            mat_info = {"diffuse": [1.0, 1.0, 1.0, 1.0], "tex": None, "alpha": False}
            for mct, _, mpo, mpend in iter_chunks(gmo, o + co, end):
                if mct == 0x8082:
                    mat_info["diffuse"] = list(struct.unpack_from("<4f", gmo, mpo + 8))
                elif mct == 0x8081:
                    mat_info["alpha"] = True
                elif mct == 0x0009:  # LAYER
                    lco, _ = struct.unpack_from("<II", gmo, mpo + 8)
                    for lct, _, lo, lend in iter_chunks(gmo, mpo + lco, mpend):
                        if lct == 0x8091 and mat_info["tex"] is None:
                            mat_info["tex"] = struct.unpack_from("<I", gmo, lo + 8)[0] & 0xFFF
            materials.append(mat_info)
        elif ct == 0x000A:  # TEXTURE
            co, _ = struct.unpack_from("<II", gmo, o + 8)
            im = None
            for tct, _, to, tend in iter_chunks(gmo, o + co, end):
                if tct == 0x8013:
                    img_sz = struct.unpack_from("<I", gmo, to + 8)[0]
                    im = decode_tim2(gmo[to + 12:to + 12 + img_sz])
            textures.append(im)

    # Compute world matrices for bones
    world_M = []
    for i, b in enumerate(bones):
        M = np.eye(4)
        M[:3, :3] = b["R"] @ np.diag(b["s"])
        M[:3, 3] = b["t"]
        if 0 <= b["parent"] < i:
            M = world_M[b["parent"]] @ M
        world_M.append(M)

    # Upload textures & build glTF materials
    tex_idx = []
    for ti, im in enumerate(textures):
        if im is not None:
            has_a = bool((np.asarray(im)[..., 3] < 250).any())
            tex_idx.append((g.image(im, f"{mat_prefix}_t{ti}", has_a), has_a))
        else:
            tex_idx.append((None, False))

    mat_idx = []
    for mi, m in enumerate(materials):
        gm = {"name": f"{mat_prefix}_m{mi}", "doubleSided": True,
              "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        if m["tex"] is not None and m["tex"] < len(tex_idx) and tex_idx[m["tex"]][0] is not None:
            t_i, has_a = tex_idx[m["tex"]]
            gm["pbrMetallicRoughness"]["baseColorTexture"] = {"index": t_i}
            if has_a:
                gm["alphaMode"], gm["alphaCutoff"] = "MASK", 0.5
        else:
            gm["pbrMetallicRoughness"]["baseColorFactor"] = m["diffuse"]
        g.j["materials"].append(gm)
        mat_idx.append(len(g.j["materials"]) - 1)

    total = 0
    allp = []
    # Batch by material
    batches = {}
    for bi, b in enumerate(bones):
        W = world_M[bi]
        for pi in b["parts"]:
            if pi >= len(parts):
                continue
            p_meshes, p_arrays = parts[pi]
            for m_i, draws in p_meshes:
                gmi = mat_idx[m_i] if m_i < len(mat_idx) else (mat_idx[0] if mat_idx else 0)
                for arr_i, prim_mode, nv, nprim, is_seq, idx_data in draws:
                    if arr_i >= len(p_arrays) or p_arrays[arr_i] is None:
                        continue
                    arr = p_arrays[arr_i]
                    if "pos" not in arr:
                        continue
                    P = arr["pos"]
                    UV = arr.get("uv", np.zeros((len(P), 2), np.float32))
                    C = arr.get("clr")
                    tris_list = []
                    for pr in range(nprim):
                        if is_seq:
                            base = idx_data + pr * nv
                            v = np.arange(base, base + nv)
                        else:
                            v = idx_data[pr * nv:(pr + 1) * nv]
                        if len(v) < 3 or v.max() >= len(P):
                            continue
                        if prim_mode == 3:  # TRIANGLES
                            tris_list.append(v[:(len(v) // 3) * 3].reshape(-1, 3))
                        elif prim_mode == 4:  # TRIANGLE_STRIP
                            k = np.arange(len(v) - 2)
                            t = np.stack([v[k], v[k + 1], v[k + 2]], 1)
                            odd = (k % 2) == 1
                            t[odd] = t[odd][:, [0, 2, 1]]
                            tris_list.append(t)
                        elif prim_mode == 5:  # TRIANGLE_FAN
                            k = np.arange(1, len(v) - 1)
                            tris_list.append(np.stack([np.full_like(k, v[0]), v[k], v[k + 1]], 1))
                    if not tris_list:
                        continue
                    T = np.concatenate(tris_list)
                    used = np.unique(T)
                    remap = np.zeros(len(P), np.int64)
                    remap[used] = np.arange(len(used))
                    Pw = (np.c_[P[used], np.ones(len(used))] @ W.T)[:, :3] * UNIT
                    U2 = UV[used]
                    C2 = C[used] if C is not None else np.ones((len(used), 4), np.float32)
                    batches.setdefault(gmi, []).append((Pw, U2, C2, remap[T]))

    for gmi, items in batches.items():
        P = np.concatenate([x[0] for x in items])
        U = np.concatenate([x[1] for x in items])
        C = np.concatenate([x[2] for x in items])
        offs = np.cumsum([0] + [len(x[0]) for x in items[:-1]])
        T = np.concatenate([x[3] + o for x, o in zip(items, offs)])
        nm = g.j["materials"][gmi]["name"]
        g.add_node({"name": nm, "mesh": g.add_mesh(nm, [g.primitive(P, smooth_normals(P, T), U, T, gmi, C)])})
        total += len(T)
        allp.append(P)
    return total, allp


def extract_pac_gmos(pac_bytes):
    cnt = struct.unpack_from("<I", pac_bytes, 0)[0]
    o = 4
    gmos = []
    for _ in range(cnt):
        if o + 36 > len(pac_bytes):
            break
        name = pac_bytes[o:o + 32].split(b"\0")[0].decode("latin-1", "replace")
        fsz = struct.unpack_from("<I", pac_bytes, o + 32)[0]
        body = pac_bytes[o + 36:o + 36 + fsz]
        o += 36 + fsz
        # Skip collision (hXXX) and spline models
        if name.lower().startswith("h") or "spline" in name.lower():
            continue
        if body[:4] == b"CHNK":
            nc = struct.unpack_from("<I", body, 4)[0]
            co = 8
            for _ in range(nc):
                tag = body[co:co + 16].split(b"\0")[0].decode("latin-1", "replace")
                flg, csz = struct.unpack_from("<II", body, co + 16)
                cbody = body[co + 24:co + 24 + csz]
                co += 24 + csz
                if tag == "MODEL_DATA" and cbody[:11] == b"OMG.00.1PSP":
                    gmos.append((name, cbody))
        elif body[:11] == b"OMG.00.1PSP":
            gmos.append((name, body))
    return gmos


def convert_field(cpk, arc_name, dst):
    pac = cpk.read(f"field/pack/{arc_name}")
    gmos = extract_pac_gmos(pac)
    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    total = 0
    allp = []
    for gi, (nm, gmo) in enumerate(gmos):
        t, ps = parse_gmo(gmo, g, f"g{gi}")
        total += t
        allp.extend(ps)
    g.write(dst)
    print(f"{dst}: {len(gmos)} GMOs, {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if not allp:
        return [0.0, 0.0, 0.0]
    P = np.concatenate(allp)
    # Pick median point near floor
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


if __name__ == "__main__":
    cpk = CPK(sys.argv[1])
    convert_field(cpk, sys.argv[2], sys.argv[3])
