"""Readers for the Dark Souls (PTDE) files inside a .crg1 map archive: the CRG1 container, DCX (DFLT),
BHF3/BDF3 texture packs, TPF, FLVER2 and MSB1. Just enough to turn map pieces into glTF."""
import struct, zlib
import numpy as np

NUL = b"\x00"


# --- CRG1: a tagged container. c2 = string table, c1 = dict of (key string index, type, value), cb = blob ---
def read_crg1(path):
    data = open(path, "rb").read()
    assert data[:4] == b"CRG1"

    def strtab(off):
        tag, n = data[off], int.from_bytes(data[off + 1:off + 4], "big")
        assert tag == 0xC2
        offs = struct.unpack_from(f">{n}I", data, off + 4)
        return [data[off + o:data.index(NUL, off + o)].decode("utf-8", "replace") for o in offs]

    keys = strtab(0x10)
    vals = strtab(struct.unpack_from(">I", data, 8)[0])

    def read_dict(off):
        assert data[off] == 0xC1
        n = int.from_bytes(data[off + 1:off + 4], "big")
        out = {}
        for i in range(n):
            k, v = struct.unpack_from(">II", data, off + 4 + i * 8)
            key, typ = keys[k >> 8], k & 0xFF
            if typ == 0xC1:
                out[key] = read_dict(v)
            elif typ == 0xCB:
                assert data[v] == 0xCB
                size, start = int.from_bytes(data[v + 1:v + 4], "big"), v + 4
                if size == 0xFFFFFF:
                    size, start = 0xFFFFFF + struct.unpack_from(">I", data, v + 4)[0], v + 8
                out[key] = data[start:start + size]
            elif typ == 0xA0:
                out[key] = vals[v]
            else:
                out[key] = (typ, v)
        return out

    return read_dict(struct.unpack_from(">I", data, 12)[0])


# --- DCX (DFLT / zlib) ---
def undcx(b):
    if b[:4] != b"DCX" + NUL:
        return b
    i = b.index(b"DCA" + NUL)
    return zlib.decompress(b[i + 8:])


# --- BHF3 header + BDF3 data: a texture pack of named .tpf(.dcx) files ---
def read_bxf3(bhd, bdt):
    assert bhd[:4] == b"BHF3"
    raw = bhd[0x0C]
    fmt = int(f"{raw:08b}"[::-1], 2) if not bhd[0x0E] else raw  # stored bit-reversed
    e = ">" if fmt & 0x01 else "<"
    n = struct.unpack_from(e + "i", bhd, 0x10)[0]
    fields = ["size", "offset"] if not fmt & 0x10 else ["size", "offset", "offset_hi"]
    if fmt & 0x02: fields.append("id")
    if fmt & 0x0C: fields.append("name")
    if fmt & 0x20: fields.append("usize")
    stride = 4 + 4 * len(fields)
    files = {}
    for i in range(n):
        d = dict(zip(fields, struct.unpack_from(e + "i" * len(fields), bhd, 0x20 + i * stride + 4)))
        name = bhd[d["name"]:bhd.index(NUL, d["name"])].decode("shift_jis", "replace") if "name" in d else str(i)
        files[name] = bdt[d["offset"]:d["offset"] + d["size"]]
    return files


# --- TPF: DDS files with names ---
def read_tpf(b):
    b = undcx(b)
    assert b[:4] == b"TPF" + NUL, b[:4]
    n = struct.unpack_from("<i", b, 8)[0]
    out = {}
    for i in range(n):
        off, size, fmt, typ, mips, flags, name_off, unk = struct.unpack_from("<iiBBBBii", b, 0x10 + i * 0x14)
        name = b[name_off:b.index(NUL, name_off)].decode("shift_jis", "replace")
        out[name] = b[off:off + size]
    return out


# --- FLVER2 (DS1: version 0x2000C) ---
SIZES = {0x01: 8, 0x02: 12, 0x03: 16, 0x10: 4, 0x11: 4, 0x12: 4, 0x13: 4, 0x15: 4, 0x16: 8, 0x18: 8,
         0x1A: 8, 0x2E: 8, 0x2F: 4}


def read_flver(b):
    b = undcx(b)
    assert b[:6] == b"FLVER" + NUL and b[6:8] == b"L" + NUL, b[:8]
    (version, data_off, data_size, n_dummy, n_mat, n_bone, n_mesh, n_vb) = struct.unpack_from("<8i", b, 8)
    idx_size, unicode = b[0x48], b[0x49]
    n_faceset, n_layout, n_tex = struct.unpack_from("<3i", b, 0x50)

    def string(o):
        if unicode:
            end = o
            while b[end:end + 2] != NUL * 2: end += 2
            return b[o:end].decode("utf-16-le")
        return b[o:b.index(NUL, o)].decode("shift_jis", "replace")

    off = 0x80 + n_dummy * 0x40
    mats = []
    for i in range(n_mat):
        name, mtd, tcount, tindex = struct.unpack_from("<4i", b, off + i * 0x20)
        mats.append(dict(name=string(name), mtd=string(mtd), tex=(tindex, tcount)))
    off += n_mat * 0x20 + n_bone * 0x80
    meshes = []
    for i in range(n_mesh):
        f = struct.unpack_from("<12i", b, off + i * 0x30)
        nfs, fs_off, nvb, vb_off = f[8], f[9], f[10], f[11]
        meshes.append(dict(mat=f[1], facesets=struct.unpack_from(f"<{nfs}i", b, fs_off),
                           vbs=struct.unpack_from(f"<{nvb}i", b, vb_off)))
    off += n_mesh * 0x30
    facesets = []
    for i in range(n_faceset):
        flags, strip, cull, _, count, ioff = struct.unpack_from("<IBBhii", b, off + i * 0x20)
        isz = struct.unpack_from("<i", b, off + i * 0x20 + 0x18)[0] or idx_size
        idx = np.frombuffer(b, "<u2" if isz == 16 else "<u4", count, data_off + ioff).astype(np.int64)
        facesets.append(dict(flags=flags, strip=bool(strip), cull=bool(cull), idx=idx, restart=(1 << isz) - 1))
    off += n_faceset * 0x20
    vbs = []
    for i in range(n_vb):
        bi, li, vsize, vcount, _, _, blen, boff = struct.unpack_from("<8i", b, off + i * 0x20)
        vbs.append(dict(layout=li, vsize=vsize, count=vcount, off=data_off + boff))
    off += n_vb * 0x20
    layouts = []
    for i in range(n_layout):
        cnt, _, _, moff = struct.unpack_from("<4i", b, off + i * 0x10)
        layouts.append([struct.unpack_from("<5i", b, moff + j * 0x14) for j in range(cnt)])
    off += n_layout * 0x10
    texs = []
    for i in range(n_tex):
        path, typ = struct.unpack_from("<2i", b, off + i * 0x20)
        texs.append((string(typ), string(path)))

    out = []
    for m in meshes:
        attrs = {}
        for vbi in m["vbs"]:
            vb = vbs[vbi]
            raw = np.frombuffer(b, np.uint8, vb["vsize"] * vb["count"], vb["off"]).reshape(vb["count"], vb["vsize"])
            for (_, soff, typ, sem, sidx) in layouts[vb["layout"]]:
                col = np.ascontiguousarray(raw[:, soff:soff + SIZES.get(typ, 0)])
                if sem == 0 and typ == 0x02:
                    attrs["pos"] = col.view("<f4").reshape(-1, 3)
                elif sem == 3 and "nrm" not in attrs:
                    if typ in (0x10, 0x11, 0x13, 0x2F):
                        attrs["nrm"] = (col[:, :3].astype(np.float32) - 127) / 127
                    elif typ == 0x02:
                        attrs["nrm"] = col.view("<f4").reshape(-1, 3)
                elif sem == 10 and "col" not in attrs:
                    if typ in (0x10, 0x11, 0x13, 0x2F):
                        attrs["col"] = col[:, :4].astype(np.float32) / 255
                    elif typ == 0x03:
                        attrs["col"] = col.view("<f4").reshape(-1, 4)
                elif sem == 5:
                    # Every UV set in order (a UV pair is two); MTD textures pick one by number.
                    uvs = attrs.setdefault("uvs", [])
                    if typ in (0x15, 0x16):
                        s = col.view("<i2").reshape(len(col), -1).astype(np.float32) / 1024
                        uvs.extend(s[:, i:i + 2] for i in range(0, s.shape[1], 2))
                    elif typ == 0x01:
                        uvs.append(col.view("<f4").reshape(-1, 2))
        if "uvs" in attrs:
            attrs["uv"] = attrs["uvs"][0]
        tris, cull, lods = [], True, {}
        for fsi in m["facesets"]:
            fs = facesets[fsi]
            if fs["flags"] & 0x80000000:
                continue  # motion-blur copies
            lod = 1 if fs["flags"] & 0x01000000 else 2 if fs["flags"] & 0x02000000 else 0
            if lod:  # the game's own lower-detail versions
                lods.setdefault(lod, []).append(triangles(fs))
                continue
            tris.append(triangles(fs))
            cull = fs["cull"]
        mat = mats[m["mat"]]
        ti, tc = mat["tex"]
        out.append(dict(material=dict(name=mat["name"], mtd=mat["mtd"], textures=texs[ti:ti + tc]),
                        tris=np.concatenate(tris) if tris else np.zeros((0, 3), np.int64), cull=cull,
                        lods={k: np.concatenate(v) for k, v in lods.items()}, **attrs))
    return out


def triangles(fs):
    idx = fs["idx"]
    if not fs["strip"]:
        return idx.reshape(-1, 3)
    tris, flip, run = [], False, []
    for v in idx.tolist():
        if v == fs["restart"]:
            run, flip = [], False
            continue
        run.append(v)
        if len(run) >= 3:
            a, b_, c = run[-3:]
            if a != b_ and b_ != c and a != c:
                tris.append((a, c, b_) if flip else (a, b_, c))
            flip = not flip
    return np.array(tris, np.int64).reshape(-1, 3)


# --- MSB1: models and parts ---
def read_msb(m):
    lists, off = {}, 0
    while True:
        _, name_off, cnt = struct.unpack_from("<iii", m, off)
        offs = struct.unpack_from(f"<{cnt}i", m, off + 12)
        lists[m[name_off:m.index(NUL, name_off)].decode()] = offs[:-1]
        if offs[-1] == 0:
            break
        off = offs[-1]
    cstr = lambda o: m[o:m.index(NUL, o)].decode("shift_jis", "replace")
    models = []
    for o in lists["MODEL_PARAM_ST"]:
        name_off, typ = struct.unpack_from("<ii", m, o)
        models.append((cstr(o + name_off), typ))
    parts = []
    for o in lists["PARTS_PARAM_ST"]:
        name_off, typ, _, model = struct.unpack_from("<iiii", m, o)
        ent = o + struct.unpack_from("<i", m, o + 0x58)[0]
        # Entity data: EntityID, then the DrawParam bank rows this part is drawn with.
        ids = struct.unpack_from("<10b", m, ent + 4)
        parts.append(dict(name=cstr(o + name_off), type=typ, model=models[model][0],
                          pos=struct.unpack_from("<3f", m, o + 0x14), rot=struct.unpack_from("<3f", m, o + 0x20),
                          scale=struct.unpack_from("<3f", m, o + 0x2C),
                          draw=dict(zip(["light", "fog", "scatter", "lensflare", "shadow", "dof", "tonemap",
                                         "tonecorrect", "lantern", "lod"], ids))))
    return models, parts


def read_bnd3(b):
    """BND3 archives (mtdbnd, parambnd, paramdefbnd): same entry table as BHF3, data in the same file."""
    b = undcx(b)
    assert b[:4] == b"BND3"
    files = read_bxf3(b"BHF3" + b[4:], b)
    return {k.replace("\\", "/").split("/")[-1]: v for k, v in files.items()}


# --- MTD: material definitions (params like g_BlendMode, and which UV set each texture reads) ---
def read_mtd(b):
    params, textures = {}, {}
    align = lambda p: (p + 3) & ~3
    s = b.find(b"g_")
    while s != -1:
        n = struct.unpack_from("<i", b, s - 4)[0] if s >= 4 else 0
        e = s + n
        ok = 2 < n < 64 and e < len(b) and b[s:e].isascii() and b[e] in (0x35, 0xA3)
        name = b[s:e].decode() if ok else ""
        s = b.find(b"g_", s + 2)
        if not ok:
            continue
        if b[e] == 0x35:  # texture: name, marker, uvNumber (1-based)
            textures[name] = struct.unpack_from("<i", b, align(e + 1))[0]
        elif b[e] == 0xA3:  # param: name, marker, type string, then a marked value list
            p = align(e + 1)
            tlen = struct.unpack_from("<i", b, p)[0]
            typ = b[p + 4:p + 4 + tlen].decode()
            p = align(p + 4 + tlen + 1)
            for q in range(p, min(p + 0x40, len(b) - 8), 4):
                if b[q] in (0xC0, 0xC5, 0xCA) and b[q + 1:q + 4] == NUL * 3:
                    n = struct.unpack_from("<i", b, q + 4)[0]
                    if b[q] == 0xC0:
                        params[name] = list(b[q + 8:q + 8 + n])
                    else:
                        params[name] = list(struct.unpack_from(("<%di" if b[q] == 0xC5 else "<%df") % n, b, q + 8))
                    break
    return dict(params=params, textures=textures, typ=None)


# --- PARAMDEF + PARAM (DS1): DrawParam banks ---
def read_paramdef(b):
    count, fsize = struct.unpack_from("<hh", b, 0x08)
    fields = []
    for i in range(count):
        o = 0x30 + i * fsize
        typ = b[o + 0x6C:o + 0x8C].split(NUL)[0].decode("shift_jis", "replace").strip()
        name = b[o + 0x8C:o + 0xAC].split(NUL)[0].decode("shift_jis", "replace").strip()
        nbytes = struct.unpack_from("<i", b, o + 0x64)[0]
        fields.append((typ, name, nbytes))
    return fields


def read_param(b, fields):
    data_start, _, _, rows = struct.unpack_from("<HhhH", b, 4)
    fmt = {"s8": "b", "u8": "B", "s16": "h", "u16": "H", "s32": "i", "u32": "I", "f32": "f"}
    out = {}
    for r in range(rows):
        rid, off, name_off = struct.unpack_from("<3i", b, 0x30 + r * 12)
        row, p, bit = {}, off, 0
        for typ, name, nbytes in fields:
            if ":" in name:  # bitfield packed into a unit of the field's type
                fname, bits = name.split(":")
                bits = int(bits)
                size = struct.calcsize(fmt.get(typ, "B"))
                unit = int.from_bytes(b[p:p + size], "little")
                row[fname.strip()] = (unit >> bit) & ((1 << bits) - 1)
                bit += bits
                if bit >= size * 8:
                    p, bit = p + size, 0
                continue
            if bit:
                p, bit = p + struct.calcsize(fmt.get(typ, "B")), 0
            if typ in fmt:
                row[name] = struct.unpack_from("<" + fmt[typ], b, p)[0]
            p += nbytes
        out[rid] = row
    return out


def read_drawparams(parambnd, paramdefbnd, mid):
    """{bank name: {row id: {field: value}}} for map mid (e.g. "m10") from aXX_DrawParam.parambnd."""
    defs = read_bnd3(paramdefbnd)
    banks = {}
    for k, v in read_bnd3(parambnd).items():
        if not k.startswith(mid + "_"): continue
        bank = k[len(mid) + 1:].split(".")[0]
        banks[bank] = read_param(v, read_paramdef(defs[bank + ".paramdef"]))
    return banks


def read_cube_dds(b):
    """An uncompressed 24/32-bit DDS cubemap -> float array (6, h, w, 3), faces +X -X +Y -Y +Z -Z, BGR->RGB."""
    h, w = struct.unpack_from("<II", b, 0x0C)
    bpp = struct.unpack_from("<I", b, 0x58)[0] // 8
    px = np.frombuffer(b, np.uint8, 6 * h * w * bpp, 0x80).reshape(6, h, w, bpp)
    return px[..., [2, 1, 0]].astype(np.float32) / 255
