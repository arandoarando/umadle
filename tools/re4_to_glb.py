"""Extract Resident Evil 4 (PS2 ISO -> DATA/BIO4DAT.AFS -> rXXX.dat -> SMD + TPL) into site/placer-models/re4-*.glb.
Uses JADERLINK's RE4_PS2_SCENARIO_SMD_TOOL.exe and RE4_PS2_TPL_EXTRACT.exe (tools/re4_ps2/).
"""
import os, shutil, struct, subprocess, sys, tempfile
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import source_to_glb as s1
import qa_glb

ISO_PATH = r"C:\Users\you\Desktop\Stage Games\Resident Evil 4 (USA).iso"
SMD_EXE = os.path.join(ROOT, "tools", "re4_ps2", "smd", "RE4_PS2_SCENARIO_SMD_TOOL.exe")
TPL_EXE = os.path.join(ROOT, "tools", "re4_ps2", "tpl", "RE4_PS2_TPL_EXTRACT.exe")
SCALE = 0.01  # JaderLink OBJ is 100 units = 1 metre (cm -> m); verified via bbox


def open_re4_afs(f):
    f.seek(16 * 2048)
    pvd = f.read(2048)
    def rd(lba, sz):
        f.seek(lba * 2048); raw = f.read(sz); pos = 0; out = []
        while pos < sz:
            rl = raw[pos]
            if rl == 0: pos = ((pos // 2048) + 1) * 2048; continue
            rec = raw[pos:pos + rl]
            nm = rec[33:33 + rec[32]].decode("latin-1", "replace").split(";")[0]
            if nm not in ("\x00", "\x01"):
                out.append((nm, struct.unpack_from("<I", rec, 2)[0], struct.unpack_from("<I", rec, 10)[0]))
            pos += rl
        return out
    rt = rd(struct.unpack_from("<I", pvd, 158)[0], struct.unpack_from("<I", pvd, 166)[0])
    dd = next(x for x in rt if x[0] == "DATA")
    afs = next(x for x in rd(dd[1], dd[2]) if x[0] == "BIO4DAT.AFS")
    afs_off = afs[1] * 2048
    f.seek(afs_off)
    _, cnt = struct.unpack("<4sI", f.read(8))
    toc = [struct.unpack("<II", f.read(8)) for _ in range(cnt)]
    fn_off, _ = struct.unpack("<II", f.read(8))
    f.seek(afs_off + fn_off)
    fnt = f.read(48 * cnt)
    files = {fnt[i * 48:i * 48 + 32].split(b"\0")[0].decode("latin-1", "replace").lower(): toc[i] for i in range(cnt)}
    return afs_off, files


def parse_mtl(mtl_path):
    mats = {}
    cur = None
    with open(mtl_path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            s = line.strip()
            if s.startswith("newmtl "):
                cur = s[7:].strip()
                mats[cur] = {"kd": None, "alpha": False}
            elif cur and s.startswith("map_Kd "):
                mats[cur]["kd"] = s[7:].strip()
            elif cur and s.startswith("map_d "):
                mats[cur]["alpha"] = True
    return mats


def obj_to_glb(obj_path, mtl_path, work_dir, dst, root_name):
    mtl = parse_mtl(mtl_path)
    vs, vts, vns = [], [], []
    groups = {}  # mat_name -> list of (vi, ti, ni) triples
    cur_mat = "default"
    with open(obj_path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            if line.startswith("v "):
                p = line.split()
                vs.append((float(p[1]), float(p[2]), float(p[3])))
            elif line.startswith("vt "):
                p = line.split()
                vts.append((float(p[1]), 1.0 - float(p[2])))  # OBJ V=bottom-up -> glTF V=top-down
            elif line.startswith("vn "):
                p = line.split()
                vns.append((float(p[1]), float(p[2]), float(p[3])))
            elif line.startswith("usemtl "):
                cur_mat = line[7:].strip()
            elif line.startswith("f "):
                parts = line.split()[1:]
                face = []
                for tok in parts:
                    sp = tok.split("/")
                    vi = int(sp[0]) - 1
                    ti = int(sp[1]) - 1 if len(sp) > 1 and sp[1] else -1
                    ni = int(sp[2]) - 1 if len(sp) > 2 and sp[2] else -1
                    face.append((vi, ti, ni))
                glist = groups.setdefault(cur_mat, [])
                for k in range(1, len(face) - 1):
                    glist.append((face[0], face[k], face[k + 1]))

    # JaderLink RE4 OBJ is always in decimetres (10 units = 1 metre -> scale = 0.1)
    scale = 0.1

    g = s1.GLB(root_name)
    g.j["asset"]["generator"] = "uma3d re4_to_glb (via JADERLINK)"
    tex_cache = {}
    prims = []
    all_pts = []

    for mname, tris_raw in groups.items():
        if not tris_raw:
            continue
        info = mtl.get(mname, {"kd": None, "alpha": False})
        kd = info["kd"]
        alpha = info["alpha"]
        ti = None
        if kd:
            tpath = os.path.join(work_dir, os.path.splitext(kd.replace("/", os.sep))[0] + ".png")
            if not os.path.isfile(tpath):
                tpath = os.path.join(work_dir, kd.replace("/", os.sep))
            if os.path.isfile(tpath):
                ck = (kd.lower(), alpha)
                if ck not in tex_cache:
                    im = Image.open(tpath)
                    im.load()
                    if alpha and im.mode == "RGBA" and im.getchannel("A").getextrema()[0] >= 250:
                        alpha = False
                    tex_cache[ck] = (g.image(im, os.path.basename(kd), alpha), alpha)
                ti, alpha = tex_cache[ck]

        mat = {
            "name": mname,
            "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
            "doubleSided": True,
        }
        if ti is not None:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": ti}
        if alpha:
            mat["alphaMode"] = "MASK"
            mat["alphaCutoff"] = 0.5
        g.j["materials"].append(mat)
        mi = len(g.j["materials"]) - 1

        vmap = {}
        pos_l, nrm_l, uv_l, idx_l = [], [], [], []
        for tri in tris_raw:
            for vi, tti, ni in tri:
                k = (vi, tti, ni)
                idx = vmap.get(k)
                if idx is None:
                    idx = len(pos_l)
                    vmap[k] = idx
                    x, y, z = vs[vi]
                    pos_l.append((x * scale, y * scale, z * scale))
                    uv_l.append(vts[tti] if 0 <= tti < len(vts) else (0.0, 0.0))
                    nrm_l.append(vns[ni] if 0 <= ni < len(vns) else (0.0, 1.0, 0.0))
                idx_l.append(idx)
        P = np.array(pos_l, np.float32)
        N = np.array(nrm_l, np.float32)
        U = np.array(uv_l, np.float32)
        T = np.array(idx_l, np.int32).reshape(-1, 3)
        prims.append(g.primitive(P, N, U, T, mi))
        all_pts.append(P)

    if prims:
        g.add_node({"name": root_name, "mesh": g.add_mesh(root_name, prims)})
    g.write(dst)
    spot = None
    if all_pts:
        pts = np.concatenate(all_pts)
        med = np.median(pts, axis=0)
        spot = [round(float(med[0]), 2), round(float(med[1]), 2), round(float(med[2]), 2)]
    return spot


STAGES = [
    ("r101.dat", "The Village (Pueblo)"),
    ("r102.dat", "Village Farm"),
    ("r107.dat", "Village Church"),
    ("r10d.dat", "The Lake (Del Lago)"),
    ("r200.dat", "Castle Entrance"),
    ("r201.dat", "Castle Main Hall"),
    ("r204.dat", "Castle Water Hall"),
    ("r207.dat", "Castle Hedge Maze"),
]

if __name__ == "__main__":
    targets = set(sys.argv[1:]) if len(sys.argv) > 1 else None
    all_ok = True
    with open(ISO_PATH, "rb") as f:
        afs_off, files = open_re4_afs(f)
        for dat_name, display in STAGES:
            if targets and dat_name not in targets:
                continue
            if dat_name not in files:
                print(f"MISSING {dat_name}")
                continue
            print(f"== Resident Evil 4 / {display} ({dat_name})")
            tmp = os.path.join(tempfile.gettempdir(), f"re4_work_{dat_name[:-4]}")
            shutil.rmtree(tmp, ignore_errors=True)
            os.makedirs(tmp, exist_ok=True)
            off, sz = files[dat_name]
            f.seek(afs_off + off)
            raw = f.read(sz)
            n = struct.unpack_from("<I", raw, 0)[0]
            offs = list(struct.unpack_from(f"<{n}I", raw, 16)) + [sz]
            types = [raw[16 + n * 4 + i * 4:16 + n * 4 + i * 4 + 4].split(b"\0")[0].decode("latin-1") for i in range(n)]
            stem = dat_name[:-4]
            smd_path = os.path.join(tmp, f"{stem}.smd")
            for i, t in enumerate(types):
                if t == "SMD":
                    open(smd_path, "wb").write(raw[offs[i]:offs[i + 1]])
                    break
            subprocess.run([SMD_EXE, smd_path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            tpl_path = os.path.join(tmp, f"{stem}.tpl")
            if os.path.isfile(tpl_path):
                subprocess.run([TPL_EXE, tpl_path, "PNG", "true", "false"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            obj_path = os.path.join(tmp, f"{stem}.scenario.obj")
            mtl_path = os.path.join(tmp, f"{stem}.scenario.mtl")
            fname = f"re4-{s1.slug(display)}.glb"
            dst = os.path.join(ROOT, "site", "placer-models", fname)
            spot = obj_to_glb(obj_path, mtl_path, tmp, dst, s1.slug(display))
            ok = qa_glb.check_glb(dst)
            all_ok = all_ok and ok
            s1.index_add(fname, display, "Resident Evil 4", f"BIO4DAT.AFS/{dat_name}", spot)
            print(f"  indexed {fname} spot={spot}")
            shutil.rmtree(tmp, ignore_errors=True)
    sys.exit(0 if all_ok else 1)
