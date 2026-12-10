"""Turn an Ocarina of Time map (from noclip's .zelview0 format) into one .glb the stage placer can load.

    python tools/oot_to_glb.py <scene.zelview0> <out.glb>
"""
import os, struct, sys
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(__file__))
from source_to_glb import GLB, smooth_normals
from dk64_to_glb import decode, rgba5551, shift_scale

UNIT = 1 / 40  # Link is ~60 OoT units tall -> ~1.5 m


class OoTRSP:
    def __init__(self, segs, out):
        self.segs = segs
        self.out = out
        self.vc = [None] * 64
        self.texon, self.textile, self.ts, self.tt = False, 0, 1.0, 1.0
        self.timg = (0, 0, 0, 0)
        self.tiles = [dict(fmt=0, siz=2, line=0, tmem=0, pal=0, cmt=0, maskt=0, shiftt=0,
                           cms=0, masks=0, shifts=0, uls=0, ult=0, lrs=0, lrt=0) for _ in range(8)]
        self.tmem = {}
        self.cur = None
        self.dirty = True

    def vertex(self, addr, n, v0):
        seg = self.segs.get((addr >> 24) & 0xFF)
        if seg is None:
            return
        o = addr & 0xFFFFFF
        for i in range(n):
            if o + 16 > len(seg):
                break
            x, y, z, _, s, t = struct.unpack_from(">hhhHhh", seg, o)
            r, g, b, a = seg[o + 12:o + 16]
            self.vc[(v0 + i) & 63] = (x, y, z, s / 32, t / 32, r / 255, g / 255, b / 255, a / 255)
            o += 16

    def texture_key(self):
        if not self.texon:
            return None
        t = self.tiles[self.textile]
        c = self.tmem.get(t["tmem"])
        if c is None:
            return None
        addr, dxt = c
        if ((addr >> 24) & 0xFF) not in self.segs:
            return None
        pal = None
        if t["fmt"] == 2:
            pc = self.tmem.get(0x100 + (t["pal"] << 4))
            if pc is None:
                pc = self.tmem.get(0x100)
            pal = pc[0] if pc else None
        w = ((t["lrs"] - t["uls"]) >> 2) + 1
        h = ((t["lrt"] - t["ult"]) >> 2) + 1
        if t["masks"]:
            w = min(1 << t["masks"], w)
        if t["maskt"]:
            h = min(1 << t["maskt"], h)
        if w <= 0 or h <= 0 or w > 512 or h > 512:
            return None
        return (addr, pal, t["fmt"], t["siz"], w, h, t["line"], dxt == 0,
                t["cms"], t["cmt"], t["shifts"], t["shiftt"], t["uls"], t["ult"])

    def tri(self, *idx):
        if self.dirty:
            self.cur = self.texture_key()
            self.dirty = False
        vs = [self.vc[i & 63] for i in idx]
        if any(v is None for v in vs):
            return
        self.out.setdefault((self.cur, self.ts, self.tt), []).append(vs)

    def run(self, addr, depth=0):
        seg = self.segs.get((addr >> 24) & 0xFF)
        if seg is None:
            return
        i = addr & 0xFFFFFF
        while i + 8 <= len(seg):
            w0, w1 = struct.unpack_from(">II", seg, i)
            i += 8
            cmd = w0 >> 24
            if cmd == 0xDF:
                return
            if cmd == 0x01:
                n = (w0 >> 12) & 0xFF
                self.vertex(w1, n, ((w0 >> 1) & 0xFF) - n)
            elif cmd == 0x05:
                self.tri(((w0 >> 16) & 0xFF) // 2, ((w0 >> 8) & 0xFF) // 2, (w0 & 0xFF) // 2)
            elif cmd == 0x06 or cmd == 0x07:
                self.tri(((w0 >> 16) & 0xFF) // 2, ((w0 >> 8) & 0xFF) // 2, (w0 & 0xFF) // 2)
                self.tri(((w1 >> 16) & 0xFF) // 2, ((w1 >> 8) & 0xFF) // 2, (w1 & 0xFF) // 2)
            elif cmd == 0xDE:
                if depth < 16 and ((w1 >> 24) & 0xFF) in self.segs:
                    self.run(w1, depth + 1)
                if (w0 >> 16) & 0xFF:
                    return
            elif cmd == 0xFD:
                self.timg = ((w0 >> 21) & 7, (w0 >> 19) & 3, (w0 & 0xFFF) + 1, w1)
            elif cmd == 0xF5:
                t = self.tiles[(w1 >> 24) & 7]
                t.update(fmt=(w0 >> 21) & 7, siz=(w0 >> 19) & 3, line=(w0 >> 9) & 0x1FF,
                         tmem=w0 & 0x1FF, pal=(w1 >> 20) & 15, cmt=(w1 >> 18) & 3,
                         maskt=(w1 >> 14) & 15, shiftt=(w1 >> 10) & 15, cms=(w1 >> 8) & 3,
                         masks=(w1 >> 4) & 15, shifts=w1 & 15)
                self.dirty = True
            elif cmd == 0xF0:
                self.tmem[self.tiles[(w1 >> 24) & 7]["tmem"]] = (self.timg[3], -1)
                self.dirty = True
            elif cmd == 0xF3:
                self.tmem[self.tiles[(w1 >> 24) & 7]["tmem"]] = (self.timg[3], w1 & 0xFFF)
                self.dirty = True
            elif cmd == 0xF4:
                self.tmem[self.tiles[(w1 >> 24) & 7]["tmem"]] = (self.timg[3], 0)
                self.dirty = True
            elif cmd == 0xF2:
                self.tiles[(w1 >> 24) & 7].update(
                    uls=(w0 >> 12) & 0xFFF, ult=w0 & 0xFFF,
                    lrs=(w1 >> 12) & 0xFFF, lrt=w1 & 0xFFF)
                self.dirty = True
            elif cmd == 0xD7:
                self.texon = bool(w0 & 0x7F)
                self.textile = (w0 >> 8) & 7
                self.ts = ((w1 >> 16) & 0xFFFF) / 0x10000
                self.tt = (w1 & 0xFFFF) / 0x10000
                self.dirty = True


def read_zelview0(path):
    raw = open(path, "rb").read()
    assert raw[:8] == b"ZELVIEW0", f"{path}: not a ZELVIEW0 file"
    count = raw[8]
    main_file = raw[12]
    entries = []
    offs = 0x10
    for _ in range(count):
        name = raw[offs:offs + 0x30].split(b"\0")[0].decode("latin-1")
        v_start, v_end, p_start, p_end = struct.unpack_from("<IIII", raw, offs + 0x30)
        entries.append((name, raw[p_start:p_end], v_start, v_end))
        offs += 0x40
    return entries, entries[main_file]


def convert(zelview_path, dst):
    entries, scene_entry = read_zelview0(zelview_path)
    by_vstart = {e[2]: e for e in entries}
    scene_buf = scene_entry[1]

    def read_u32(segs, addr):
        seg = segs.get((addr >> 24) & 0xFF)
        if seg is None:
            return 0
        o = addr & 0xFFFFFF
        return struct.unpack_from(">I", seg, o)[0] if o + 4 <= len(seg) else 0

    # Find rooms from scene header
    room_entries = []
    offs = 0
    while offs + 8 <= len(scene_buf):
        cmd1, cmd2 = struct.unpack_from(">II", scene_buf, offs)
        offs += 8
        ctype = cmd1 >> 24
        if ctype == 0x14:
            break
        if ctype == 0x04:
            n_rooms = (cmd1 >> 16) & 0xFF
            table = cmd2
            for _ in range(n_rooms):
                vstart = read_u32({0x02: scene_buf}, table)
                if vstart in by_vstart:
                    room_entries.append(by_vstart[vstart])
                table += 8

    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    total = 0
    allp = []
    wrapmode = lambda cm: 33071 if cm & 2 else (33648 if cm & 1 else 10497)

    for r_idx, (r_name, room_buf, _, _) in enumerate(room_entries):
        segs = {0x02: scene_buf, 0x03: room_buf}
        out = {}
        dls = []
        offs = 0
        while offs + 8 <= len(room_buf):
            cmd1, cmd2 = struct.unpack_from(">II", room_buf, offs)
            offs += 8
            ctype = cmd1 >> 24
            if ctype == 0x14:
                break
            if ctype == 0x0A:
                hdr = read_u32(segs, cmd2)
                mtype = hdr >> 24
                n_ent = (hdr >> 16) & 0xFF
                ent_addr = read_u32(segs, cmd2 + 4)
                if mtype == 0:
                    for _ in range(n_ent):
                        for off_dl in (0, 4):
                            dl = read_u32(segs, ent_addr + off_dl)
                            if dl:
                                dls.append(dl)
                        ent_addr += 8
                elif mtype == 2:
                    for _ in range(n_ent):
                        for off_dl in (8, 12):
                            dl = read_u32(segs, ent_addr + off_dl)
                            if dl:
                                dls.append(dl)
                        ent_addr += 16
        for dl in dls:
            rsp = OoTRSP(segs, out)
            try:
                rsp.run(dl)
            except Exception as e:
                print(f"  room {r_idx} dl {dl:#x}: {e}")

        def get_slice(addr):
            seg = segs.get((addr >> 24) & 0xFF)
            if seg is None:
                return None
            o = addr & 0xFFFFFF
            return seg[o:] if o < len(seg) else None

        mats = {}
        for (key, ts, tt), tris in out.items():
            a = np.array(tris, np.float64).reshape(-1, 9)
            P = a[:, :3] * UNIT
            Cc = np.concatenate([a[:, 5:8], a[:, 8:9]], 1).astype(np.float32)
            UV = np.zeros((len(a), 2), np.float32)
            mi = mats.get(key)
            if mi is None:
                mname = f"r{r_idx}_untextured" if key is None else f"r{r_idx}_tex{key[0]:x}"
                mat = {"name": mname, "doubleSided": True,
                       "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
                if key is not None:
                    addr, pal, fmt, siz, w, h, line, deint, cms, cmt, shs, sht, uls, ult = key
                    data = get_slice(addr)
                    tl = None
                    if fmt == 2 and pal is not None:
                        pd = get_slice(pal)
                        if pd:
                            n = 16 if siz == 0 else 256
                            tl = rgba5551(np.frombuffer(pd[:n * 2].ljust(n * 2, b"\0"), ">u2"))
                    if data and (fmt != 2 or tl is not None) and w > 0 and h > 0:
                        try:
                            rgba = decode(data, fmt, siz, w, h, line, deint,
                                          tl if tl is not None else np.zeros((256, 4), np.uint8))
                            has_a = bool((rgba[..., 3] < 250).any())
                            mat["pbrMetallicRoughness"]["baseColorTexture"] = {
                                "index": g.image(Image.fromarray(rgba, "RGBA"), mname, has_a, (wrapmode(cms), wrapmode(cmt)))
                            }
                            if has_a:
                                mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
                        except Exception as e:
                            print("  texture", hex(addr), e)
                g.j["materials"].append(mat)
                mi = mats[key] = len(g.j["materials"]) - 1
            if key is not None:
                w, h, shs, sht, uls, ult = key[4], key[5], key[10], key[11], key[12], key[13]
                UV[:, 0] = (a[:, 3] * ts * shift_scale(shs) - uls / 4) / w
                UV[:, 1] = (a[:, 4] * tt * shift_scale(sht) - ult / 4) / h
            T = np.arange(len(P)).reshape(-1, 3)
            g.add_node({"name": g.j["materials"][mi]["name"],
                        "mesh": g.add_mesh(g.j["materials"][mi]["name"], [g.primitive(P, smooth_normals(P, T), UV, T, mi, Cc)])})
            total += len(T)
            allp.append(P)

    g.write(dst)
    print(f"{dst}: {len(room_entries)} rooms, {total:,} triangles, {len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if not allp:
        return [0.0, 0.0, 0.0]
    P = np.concatenate(allp)
    return [round(float(v), 2) for v in P[np.argmin(np.linalg.norm(P - np.median(P, 0), axis=1))]]


if __name__ == "__main__":
    convert(sys.argv[1], sys.argv[2])
