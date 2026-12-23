"""Extract Persona 3 FES (PS2 ISO -> DATA.CVM -> FIELD/RMD/*.RMD) stages directly into site/placer-models/p3fes-*.glb.
Uses Parik27/DragonFF (tools/dragonff) for RenderWare 3.7 Clump + PS2 TXD decoding.
"""
import io, os, struct, sys
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
sys.path.insert(0, os.path.join(ROOT, "tools", "dragonff"))
import source_to_glb as s1
import qa_glb
from gtaLib import dff, txd

ISO_PATH = r"C:\Users\you\Desktop\Stage Games\Shin Megami Tensei - Persona 3 FES (USA).iso"
SCALE = 0.01  # Atlus cm -> metres


def read_iso_dir(f, iso_base, lba, size):
    f.seek(iso_base + lba * 2048)
    data = f.read(size)
    pos = 0
    out = []
    while pos < len(data):
        rl = data[pos]
        if rl == 0:
            pos = ((pos // 2048) + 1) * 2048
            continue
        rec = data[pos:pos + rl]
        name = rec[33:33 + rec[32]].decode("latin-1", "replace").split(";")[0]
        if name not in ("\x00", "\x01"):
            out.append((name, struct.unpack_from("<I", rec, 2)[0], struct.unpack_from("<I", rec, 10)[0], bool(rec[25] & 2)))
        pos += rl
    return out


def open_iso(f, iso_base):
    f.seek(iso_base + 16 * 2048)
    pvd = f.read(2048)
    return read_iso_dir(f, iso_base, struct.unpack_from("<I", pvd, 158)[0], struct.unpack_from("<I", pvd, 166)[0])


def frame_world_matrix(frames, idx):
    """Compute 4x4 world matrix (column-vector) for a RenderWare frame index."""
    chain = []
    cur = idx
    seen = set()
    while 0 <= cur < len(frames) and cur not in seen:
        seen.add(cur)
        chain.append(frames[cur])
        cur = frames[cur].parent
    M = np.eye(4, dtype=np.float64)
    for fr in reversed(chain):
        L = np.eye(4, dtype=np.float64)
        rm = fr.rotation_matrix
        # RW Frame rotation_matrix is 3x3 row-major (right, up, at) -> columns in col-vector
        L[:3, 0] = [rm.right.x, rm.right.y, rm.right.z]
        L[:3, 1] = [rm.up.x, rm.up.y, rm.up.z]
        L[:3, 2] = [rm.at.x, rm.at.y, rm.at.z]
        L[:3, 3] = [fr.position.x, fr.position.y, fr.position.z]
        M = M @ L
    return M


def convert_rmds(raw_list, dst, root_name):
    g = s1.GLB(root_name)
    g.j["asset"]["generator"] = "uma3d p3fes_to_glb (via DragonFF)"

    # 1. Collect all TXD textures and Clumps from all RMD parts
    textures = {}  # lower name -> PIL RGBA Image
    clumps = []
    for raw_bytes in raw_list:
        pos = 0
        while pos + 12 <= len(raw_bytes):
            cid, csz, cver = struct.unpack_from("<III", raw_bytes, pos)
            chunk = raw_bytes[pos:pos + 12 + csz]
            if cid == 0x16:
                try:
                    t = txd.txd()
                    t.load_memory(chunk)
                    for nt in t.native_textures:
                        if nt.width <= 0 or nt.height <= 0:
                            continue
                        rgba = nt.to_rgba()
                        if not rgba or len(rgba) < nt.width * nt.height * 4:
                            continue
                        arr = np.frombuffer(rgba[:nt.width * nt.height * 4], np.uint8).reshape(nt.height, nt.width, 4).copy()
                        # PS2 GS alpha is 0..128 (0x80 = opaque) -> scale x2 if max alpha <= 128
                        if arr[..., 3].max() <= 128:
                            arr[..., 3] = np.clip(arr[..., 3].astype(np.uint16) * 2, 0, 255).astype(np.uint8)
                        textures[nt.name.lower()] = Image.fromarray(arr, "RGBA")
                except Exception as e:
                    print(f"  txd warn: {e}")
            elif cid == 0x10:
                try:
                    d = dff.dff()
                    d.load_memory(chunk)
                    clumps.extend(d.clumps)
                except Exception as e:
                    print(f"  dff warn: {e}")
            pos += 12 + csz

    tex_cache = {}
    mat_cache = {}
    all_pts = []

    def get_mat(rw_mat):
        tname = rw_mat.textures[0].name if rw_mat.textures else ""
        tl = tname.lower()
        is_sky = any(k in tl for k in ("sky", "moon", "cloud", "aurora", "bg0", "far"))
        im = textures.get(tl)
        has_alpha = False
        if im is not None:
            amin, _ = im.getchannel("A").getextrema()
            has_alpha = (amin < 245)
        key = (tl, has_alpha, is_sky)
        if key in mat_cache:
            return mat_cache[key]
        ti = None
        if im is not None:
            if (tl, has_alpha) not in tex_cache:
                tex_cache[(tl, has_alpha)] = g.image(im, tname, has_alpha)
            ti = tex_cache[(tl, has_alpha)]
        mat = {
            "name": tname or "p3_mat",
            "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
            "doubleSided": True,
        }
        if ti is not None:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": ti}
        else:
            c = rw_mat.color
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [c.r / 255.0, c.g / 255.0, c.b / 255.0, 1.0]
        if has_alpha:
            mat["alphaMode"] = "MASK"
            mat["alphaCutoff"] = 0.5
        if is_sky:
            mat["extensions"] = {"KHR_materials_unlit": {}}
            g.j.setdefault("extensionsUsed", [])
            if "KHR_materials_unlit" not in g.j["extensionsUsed"]:
                g.j["extensionsUsed"].append("KHR_materials_unlit")
        g.j["materials"].append(mat)
        mat_cache[key] = len(g.j["materials"]) - 1
        return mat_cache[key]

    for ci, clump in enumerate(clumps):
        frames = clump.frame_list
        geoms = clump.geometry_list
        # Map each atomic -> (frame_idx, geom_idx)
        atomics = clump.atomic_list or [type("A", (), {"frame": i, "geometry": i})() for i in range(len(geoms))]
        for ai, at in enumerate(atomics):
            gi = at.geometry
            if gi < 0 or gi >= len(geoms):
                continue
            geom = geoms[gi]
            if not geom.vertices or not geom.triangles:
                continue
            M = frame_world_matrix(frames, at.frame) if 0 <= at.frame < len(frames) else np.eye(4)
            vpos = np.array([[v.x, v.y, v.z] for v in geom.vertices], np.float64)
            # Apply frame transform + cm->m scale
            wpos = ((vpos @ M[:3, :3].T) + M[:3, 3]) * SCALE
            wpos = wpos.astype(np.float32)

            if geom.normals and len(geom.normals) == len(geom.vertices):
                vnrm = np.array([[n.x, n.y, n.z] for n in geom.normals], np.float64)
                wnrm = vnrm @ M[:3, :3].T
                ln = np.linalg.norm(wnrm, axis=1, keepdims=True)
                wnrm = (wnrm / np.maximum(ln, 1e-6)).astype(np.float32)
            else:
                wnrm = None

            if geom.uv_layers and len(geom.uv_layers[0]) == len(geom.vertices):
                uv = np.array([[u.u, u.v] for u in geom.uv_layers[0]], np.float32)
            else:
                uv = np.zeros((len(wpos), 2), np.float32)

            # Group triangles by material index
            by_mat = {}
            for tri in geom.triangles:
                mi_local = tri.material
                by_mat.setdefault(mi_local, []).append((tri.a, tri.b, tri.c))

            prims = []
            for mi_local, tlist in by_mat.items():
                rw_mat = geom.materials[mi_local] if 0 <= mi_local < len(geom.materials) else None
                if rw_mat is None or not rw_mat.textures:
                    continue
                tarr = np.array(tlist, np.int32)
                used, inv = np.unique(tarr, return_inverse=True)
                t_remap = inv.reshape(-1, 3)
                p_sub = wpos[used]
                n_sub = wnrm[used] if wnrm is not None else s1.smooth_normals(p_sub, t_remap)
                u_sub = uv[used]
                mat_i = get_mat(rw_mat)
                prims.append(g.primitive(p_sub, n_sub, u_sub, t_remap, mat_i))
                all_pts.append(p_sub)
            if prims:
                g.add_node({"name": f"c{ci}_a{ai}", "mesh": g.add_mesh(f"c{ci}_a{ai}", prims)})

    g.write(dst)
    spot = None
    if all_pts:
        pts = np.concatenate(all_pts)
        # Use median of non-sky points (within 200m of origin)
        near = pts[np.linalg.norm(pts, axis=1) < 200]
        use = near if len(near) > 20 else pts
        med = np.median(use, axis=0)
        spot = [round(float(med[0]), 2), round(float(med[1]), 2), round(float(med[2]), 2)]
    print(f"  wrote {dst} ({os.path.getsize(dst)/1e6:.1f} MB): {len(g.j.get('meshes', []))} meshes, "
          f"{len(g.j.get('materials', []))} mats, {len(g.j.get('images', []))} imgs, spot={spot}")
    return spot


def unpack_fpc(buf):
    out = {}
    p = 0
    while p + 256 <= len(buf):
        name = buf[p:p + 252].split(b"\0")[0].decode("latin1", "ignore")
        sz = struct.unpack_from("<I", buf, p + 252)[0]
        if not name or sz == 0 or p + 256 + sz > len(buf):
            break
        out[name.lower()] = buf[p + 256:p + 256 + sz]
        p += 256 + ((sz + 63) & ~63)
    return out


STAGES = [
    (("RMD", ["M024_511.RMD"]), "Tartarus - Top Floor (Promised Day)"),
    (("RMD", ["M023_511.RMD"]), "Tartarus - Entrance & Lobby"),
    (("RMD", ["M223_011.RMD"]), "Tartarus - Thebel Block"),
    (("FPC", "F008_003.FPC", "f008_003.rws"), "Velvet Room"),
    (("FPC", "F006_001.FPC", "f006_001.rws"), "Gekkoukan High School"),
    (("FPC", "F006_005.FPC", "f006_005.rws"), "Gekkoukan High School Rooftop"),
    (("FPC", "F007_002.FPC", "f007_002.rws"), "Iwatodai Dorm"),
    (("FPC", "F008_001.FPC", "f008_001.rws"), "Paulownia Mall"),
    (("FPC", "F009_001.FPC", "f009_001.rws"), "Iwatodai Strip Mall"),
    (("FPC", "F010_001.FPC", "f010_001.rws"), "Port Island Station"),
]

if __name__ == "__main__":
    targets = set(sys.argv[1:]) if len(sys.argv) > 1 else None
    with open(ISO_PATH, "rb") as f:
        cvm_base = next(x for x in open_iso(f, 0) if x[0] == "DATA.CVM")[1] * 2048 + 0x1800
        croot = open_iso(f, cvm_base)
        fld = read_iso_dir(f, cvm_base, *next((x[1], x[2]) for x in croot if x[0] == "FIELD"))
        rmds = {x[0]: (x[1], x[2]) for x in read_iso_dir(f, cvm_base, *next((x[1], x[2]) for x in fld if x[0] == "RMD"))}
        packs = {x[0]: (x[1], x[2]) for x in read_iso_dir(f, cvm_base, *next((x[1], x[2]) for x in fld if x[0] == "PACK"))}

        all_ok = True
        for spec, display in STAGES:
            if targets and display not in targets and spec[1] not in targets:
                continue
            print(f"== Persona 3 FES / {display} ({spec})")
            raws = []
            if spec[0] == "RMD":
                for rmd_name in spec[1]:
                    if rmd_name in rmds:
                        lba, sz = rmds[rmd_name]
                        f.seek(cvm_base + lba * 2048)
                        raws.append(f.read(sz))
                src_label = f"DATA.CVM/FIELD/RMD/{spec[1][0]}"
            else:
                _, fpc_name, rws_name = spec
                lba, sz = packs[fpc_name]
                f.seek(cvm_base + lba * 2048)
                entries = unpack_fpc(f.read(sz))
                raws.append(entries[rws_name.lower()])
                src_label = f"DATA.CVM/FIELD/PACK/{fpc_name}/{rws_name}"
            fname = f"p3fes-{s1.slug(display)}.glb"
            dst = os.path.join(ROOT, "site", "placer-models", fname)
            spot = convert_rmds(raws, dst, s1.slug(display))
            ok = qa_glb.check_glb(dst)
            all_ok = all_ok and ok
            s1.index_add(fname, display, "Persona 3 FES", src_label, spot)
            print(f"  indexed {fname} spot={spot}")
    sys.exit(0 if all_ok else 1)
