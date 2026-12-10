"""Extract Final Fantasy X HD Remaster (PC) maps directly from FFX_Data.vbf to .glb.

Reads .dae.phyre and .dds.phyre directly from the VBF archive (no full extraction),
resolves exact PhyreEngine PMeshInstance -> PMesh -> PMeshSegment -> PMaterial ->
PParameterBuffer -> PAssetReferenceImport (.dds) links, applies PWorldMatrix
transforms, decodes D3D11 DDS textures via PIL, and exports clean glTF 2.0 .glb.
"""
import io
import os
import sys
import json
import zlib
import struct
import argparse
import numpy as np
from PIL import Image

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, 'tools'))
sys.path.insert(0, os.path.join(REPO_ROOT, 'tools', 'ffx_phyre', 'phyre_tza'))

from phyre_links import blocks_meta_from_file, parse_links
from phyre_materials import Materials
import decode_dds_phyre as dds_phyre
import source_to_glb as s2g
import qa_glb

DEFAULT_VBF = r'E:\Games\Final Fantasy X X-2 HD Remaster\data\FFX_Data.vbf'
OUT_DIR = os.path.join(REPO_ROOT, 'site', 'placer-models')

# Curated iconic FFX HD Remaster locations
STAGES = [
    ('bsvr00', 'ffx-besaid-village',       'Besaid Village',       1.0),
    ('bsil05', 'ffx-besaid-island',        'Besaid Island',        1.0),
    ('znkd06', 'ffx-zanarkand-ruins',      'Zanarkand Ruins',      1.0),
    ('lchb13', 'ffx-luca-harbor',          'Luca Harbor',          1.0),
    ('mcfr12', 'ffx-macalania-woods',      'Macalania Woods',      1.0),
    ('nagi00', 'ffx-calm-lands',           'Calm Lands',           1.0),
    ('hiku16', 'ffx-airship-fahrenheit',   'Airship Fahrenheit',   1.0),
    ('guad06', 'ffx-guadosalam',           'Guadosalam',           1.0),
]


class VbfArchive:
    def __init__(self, path):
        self.path = path
        self.f = open(path, 'rb')
        magic, hlen, nfiles = struct.unpack('<4sIQ', self.f.read(16))
        if magic != b'SRYK':
            raise ValueError(f'Not a VBF archive: {magic!r}')
        self.f.seek(16 + nfiles * 16)
        self.infos = [struct.unpack('<IIQQQ', self.f.read(32)) for _ in range(nfiles)]
        st_len = struct.unpack('<I', self.f.read(4))[0]
        st = self.f.read(st_len - 4)
        self.blks_off = self.f.tell()
        self.by_path = {}
        self.by_basename = {}
        for idx, inf in enumerate(self.infos):
            no = inf[4]
            end = st.find(b'\x00', no)
            name = st[no:end].decode('ascii', 'replace').replace('\\', '/')
            low = name.lower()
            self.by_path[low] = idx
            base = low.rsplit('/', 1)[-1]
            self.by_basename.setdefault(base, []).append((low, idx))

    def read_index(self, idx):
        blki, _pad, orig_sz, data_off, _no = self.infos[idx]
        nblks = (orig_sz + 65535) // 65536
        self.f.seek(self.blks_off + blki * 2)
        blks = struct.unpack(f'<{nblks}H', self.f.read(nblks * 2))
        self.f.seek(data_off)
        out = bytearray()
        rem = orig_sz
        for bsz in blks:
            want = min(65536, rem)
            if bsz == 0 or bsz == want:
                out.extend(self.f.read(want))
            else:
                out.extend(zlib.decompress(self.f.read(bsz)))
            rem -= want
        return bytes(out)

    def find_map_dae(self, map_code):
        code = map_code.lower()
        target = f'/{code}.dae.phyre'
        candidates = [p for p in self.by_path if p.endswith(target) and '/d3d11/' in p and '/map/' in p]
        if not candidates:
            candidates = [p for p in self.by_path if p.endswith(target) and '/d3d11/' in p]
        if not candidates:
            raise FileNotFoundError(f'No .dae.phyre found for {map_code}')
        # Prefer new_uspc if multiple
        candidates.sort(key=lambda p: (0 if 'new_uspc' in p else 1, len(p)))
        return candidates[0]

    def find_texture(self, map_dir, dds_import_path):
        """Locate the .dds.phyre in VBF for a Phyre import path like PS3Data/map/bsvr/bsvr00/tex/xxx.dds."""
        base = dds_import_path.replace('\\', '/').rsplit('/', 1)[-1].lower() + '.phyre'
        # 1. Same map's tex/d3d11 folder
        direct = f'{map_dir}/tex/d3d11/{base}'.lower()
        if direct in self.by_path:
            return self.by_path[direct]
        # 2. Same map prefix's tex folder or any d3d11 match
        hits = self.by_basename.get(base, [])
        if not hits:
            return None
        prefix = map_dir.rsplit('/', 1)[0].lower()
        for p, idx in hits:
            if '/d3d11/' in p and prefix in p:
                return idx
        for p, idx in hits:
            if '/d3d11/' in p:
                return idx
        return hits[0][1]

    def close(self):
        self.f.close()


def decode_dds_phyre_bytes(raw_bytes):
    """Decode a .dds.phyre in-memory buffer into a PIL Image."""
    hdr = dds_phyre.parse_ryhp_header(raw_bytes)
    classes = dds_phyre.parse_namespace(raw_bytes, hdr)
    info = dds_phyre.parse_texture_info(raw_bytes, hdr, classes)
    pix = raw_bytes[info['data_offset']:]
    dds = dds_phyre.build_dds_header(info) + pix
    img = Image.open(io.BytesIO(dds))
    img.load()
    return img


def decode_world_matrix(data, offset):
    """Decode PhyreEngine PWorldMatrix (48 bytes = 12 floats) into 4x4 row-vector matrix."""
    m = struct.unpack_from('<12f', data, offset)
    # Stored as [m10, m11, m12, m00,  m20, m21, m22, m01,  tx, ty, tz, m02]
    mat = np.array([
        [m[3], m[7], m[11], 0.0],
        [m[0], m[1], m[2],  0.0],
        [m[4], m[5], m[6],  0.0],
        [m[8], m[9], m[10], 1.0],
    ], dtype=np.float32)
    return mat


def extract_map_to_glb(vbf, map_code, slug, label, scale=1.0, flip_v=False):
    dae_path = vbf.find_map_dae(map_code)
    map_dir = dae_path.rsplit('/d3d11/', 1)[0]
    data = vbf.read_index(vbf.by_path[dae_path])

    hdr = struct.unpack_from('<21I', data, 0)
    ib_sz, vb_sz = hdr[18], hdr[19]
    vb_off = len(data) - vb_sz
    ib_off = vb_off - ib_sz

    # Parse materials using Materials class on in-memory data via temp write?
    # Materials.__init__ takes a Path, so write to a tiny temp or subclass — even cleaner, use a temp file in scratch
    import tempfile
    with tempfile.NamedTemporaryFile(suffix='.dae.phyre', delete=False) as tf:
        tf.write(data)
        tmp_path = tf.name
    try:
        mats = Materials(tmp_path)
    finally:
        os.unlink(tmp_path)

    blocks = mats.blocks
    obj_links = mats.obj_links
    bi = mats.bi

    db_blk = blocks[bi['PDataBlock']]
    ms_blk = blocks[bi['PMeshSegment']]
    wm_blk = blocks[bi['PWorldMatrix']] if 'PWorldMatrix' in bi else None

    # Map PMeshSegment -> PDataBlock (start, count)
    ms_to_db = {}
    for l in obj_links[bi['PMeshSegment']]:
        if blocks[l.obj_block_ID]['name'] == 'PDataBlock':
            ms_to_db[l.parent_obj_ID] = (l.obj_ID, l.obj_array_count)

    # Map PMesh -> list of (seg_start, seg_count)
    mesh_to_segs = {}
    for l in obj_links[bi['PMesh']]:
        if blocks[l.obj_block_ID]['name'] == 'PMeshSegment':
            mesh_to_segs[l.parent_obj_ID] = (l.obj_ID, l.obj_array_count)

    # Walk PMeshInstance -> (mesh_id, wm_id)
    instances = []
    if 'PMeshInstance' in bi:
        mi_links = {}
        for l in obj_links[bi['PMeshInstance']]:
            mi_links.setdefault(l.parent_obj_ID, []).append(l)
        for mi_id in range(blocks[bi['PMeshInstance']]['elem_count']):
            mesh_id = None
            wm_id = None
            for l in mi_links.get(mi_id, []):
                bn = blocks[l.obj_block_ID]['name']
                if bn == 'PMesh' and mesh_id is None:
                    mesh_id = l.obj_ID
                elif bn == 'PWorldMatrix' and wm_id is None:
                    wm_id = l.obj_ID
            if mesh_id is not None:
                instances.append((mesh_id, wm_id))
    else:
        for m_id in range(blocks[bi['PMesh']]['elem_count']):
            instances.append((m_id, None))

    # Group geometry by diffuse texture import path
    # tex_key -> list of (pos, norm, uv, idx)
    by_tex = {}
    skipped_untex = 0
    skipped_nouv = 0
    total_segs = 0

    for mesh_id, wm_id in instances:
        seg_info = mesh_to_segs.get(mesh_id)
        if not seg_info:
            continue
        seg0, seg_cnt = seg_info
        if wm_id is not None and wm_blk is not None:
            mat4 = decode_world_matrix(data, wm_blk['data_offset'] + wm_id * wm_blk['elem_size'])
        else:
            mat4 = np.eye(4, dtype=np.float32)

        rot3 = mat4[:3, :3]
        trans = mat4[3, :3]
        det = float(np.linalg.det(rot3))
        if abs(det) < 1e-6:
            rot3 = np.eye(3, dtype=np.float32)
            det = 1.0

        for seg_id in range(seg0, seg0 + seg_cnt):
            total_segs += 1
            db_info = ms_to_db.get(seg_id)
            if not db_info:
                continue
            db0, db_cnt = db_info
            # Parse PDataBlock streams
            pos_blk = norm_blk = uv_blk = None
            for k in range(db_cnt):
                u = struct.unpack_from('<16I', data, db_blk['data_offset'] + (db0 + k) * db_blk['elem_size'])
                stride, vcnt, vbo = u[0], u[1], u[12]
                if k == 0 and stride == 12:
                    pos_blk = (vcnt, vbo)
                elif k == 1 and stride == 12:
                    norm_blk = (vcnt, vbo)
                elif stride == 8 and uv_blk is None:
                    uv_blk = (vcnt, vbo)

            if pos_blk is None or uv_blk is None:
                skipped_nouv += 1
                continue

            mat_id = mats.material_of_segment.get(seg_id)
            tex_list = mats.textures.get(mat_id, []) if mat_id is not None else []
            # Pick first diffuse texture (skip normal/spec/reflection/env if multiple)
            tex_path = None
            for tp in tex_list:
                low = tp.lower()
                if any(k in low for k in ('_n.dds', '_spec.dds', 'reflection', 'envmap', 'cubemap')):
                    continue
                tex_path = tp
                break
            if tex_path is None and tex_list:
                tex_path = tex_list[0]
            if tex_path is None:
                skipped_untex += 1
                continue

            # Parse PMeshSegment index info
            ms_u = struct.unpack_from('<27I', data, ms_blk['data_offset'] + seg_id * ms_blk['elem_size'])
            idx_cnt = ms_u[14]
            idx_off = ms_u[23]
            if idx_cnt < 3 or idx_cnt % 3 != 0:
                continue
            if ib_off + idx_off + idx_cnt * 2 > len(data):
                continue

            vcnt, p_off = pos_blk
            if vb_off + p_off + vcnt * 12 > len(data):
                continue
            pos = np.frombuffer(data, dtype='<f4', count=vcnt * 3, offset=vb_off + p_off).reshape(-1, 3).copy()
            # Apply PWorldMatrix
            pos = pos @ rot3 + trans
            if scale != 1.0:
                pos *= scale

            if norm_blk is not None and norm_blk[0] == vcnt:
                nrm = np.frombuffer(data, dtype='<f4', count=vcnt * 3, offset=vb_off + norm_blk[1]).reshape(-1, 3).copy()
                nrm = nrm @ rot3
                nlen = np.linalg.norm(nrm, axis=1, keepdims=True)
                nrm = np.where(nlen > 1e-6, nrm / np.maximum(nlen, 1e-6), np.array([0.0, 1.0, 0.0], dtype=np.float32))
            else:
                nrm = np.tile(np.array([0.0, 1.0, 0.0], dtype=np.float32), (vcnt, 1))

            uv = np.frombuffer(data, dtype='<f4', count=vcnt * 2, offset=vb_off + uv_blk[1]).reshape(-1, 2).copy()
            if flip_v:
                uv[:, 1] = 1.0 - uv[:, 1]

            idx = np.frombuffer(data, dtype='<u2', count=idx_cnt, offset=ib_off + idx_off).astype(np.uint32)
            if idx.max() >= vcnt:
                continue
            if det < 0:
                idx = idx.reshape(-1, 3)[:, [0, 2, 1]].reshape(-1)

            by_tex.setdefault(tex_path, []).append((pos, nrm, uv, idx))

    if not by_tex:
        raise RuntimeError(f'{map_code}: no textured geometry extracted')

    # Compute overall bounds to center XZ and ground Y=0 nicely (use 2nd percentile Y to ignore deep pits/skybox)
    all_pts = np.concatenate([p for segs in by_tex.values() for (p, _, _, _) in segs], axis=0)
    cx = float(np.median(all_pts[:, 0]))
    cz = float(np.median(all_pts[:, 2]))
    y0 = float(np.percentile(all_pts[:, 1], 2))

    # Build glTF binary buffers
    bin_buf = bytearray()
    buffer_views = []
    accessors = []
    images = []
    textures = []
    materials = []
    primitives = []

    def add_bv(raw_bytes, target=None):
        while len(bin_buf) % 4:
            bin_buf.append(0)
        off = len(bin_buf)
        bin_buf.extend(raw_bytes)
        bv = {'buffer': 0, 'byteOffset': off, 'byteLength': len(raw_bytes)}
        if target is not None:
            bv['target'] = target
        idx = len(buffer_views)
        buffer_views.append(bv)
        return idx

    def add_acc(bv_idx, comp_type, count, acc_type, mins=None, maxs=None):
        acc = {
            'bufferView': bv_idx,
            'componentType': comp_type,
            'count': count,
            'type': acc_type,
        }
        if mins is not None:
            acc['min'] = mins
            acc['max'] = maxs
        idx = len(accessors)
        accessors.append(acc)
        return idx

    decoded_ok = 0
    decoded_miss = 0
    for tex_path, segs in sorted(by_tex.items()):
        # Decode texture from VBF
        vbf_idx = vbf.find_texture(map_dir, tex_path)
        tex_name = tex_path.rsplit('/', 1)[-1].rsplit('.', 1)[0]
        img = None
        if vbf_idx is not None:
            try:
                img = decode_dds_phyre_bytes(vbf.read_index(vbf_idx))
                decoded_ok += 1
            except Exception as e:
                print(f'  WARN decode {tex_path}: {e}')
                decoded_miss += 1
        else:
            decoded_miss += 1

        if img is None:
            continue

        # Check alpha: distinguish hard cutout (foliage -> MASK) vs soft gradient (glow/water -> BLEND)
        alpha_mode = None
        if img.mode in ('RGBA', 'LA'):
            a = np.array(img.getchannel('A'))
            if int(a.min()) < 245:
                mid_frac = float(np.mean((a > 20) & (a < 235)))
                alpha_mode = 'BLEND' if mid_frac > 0.12 else 'MASK'
        if alpha_mode:
            img = img.convert('RGBA')
        else:
            img = img.convert('RGB')

        # Encode as WEBP (compact, lossless-like quality 88, supports alpha)
        ibuf = io.BytesIO()
        img.save(ibuf, format='WEBP', quality=88)
        img_bytes = ibuf.getvalue()
        img_bv = add_bv(img_bytes)
        img_idx = len(images)
        images.append({'bufferView': img_bv, 'mimeType': 'image/webp', 'name': tex_name})
        tex_idx = len(textures)
        textures.append({'source': img_idx, 'sampler': 0})

        mat_def = {
            'name': tex_name,
            'pbrMetallicRoughness': {
                'baseColorTexture': {'index': tex_idx},
                'metallicFactor': 0.0,
                'roughnessFactor': 0.9,
            },
            'doubleSided': True,
        }
        if alpha_mode == 'MASK':
            mat_def['alphaMode'] = 'MASK'
            mat_def['alphaCutoff'] = 0.5
        elif alpha_mode == 'BLEND':
            mat_def['alphaMode'] = 'BLEND'
        mat_idx = len(materials)
        materials.append(mat_def)

        # Merge all segments sharing this texture
        pos_list, nrm_list, uv_list, idx_list = [], [], [], []
        v_offset = 0
        for p, n, u, ix in segs:
            p2 = p.copy()
            p2[:, 0] -= cx
            p2[:, 1] -= y0
            p2[:, 2] -= cz
            pos_list.append(p2.astype(np.float32))
            nrm_list.append(n.astype(np.float32))
            uv_list.append(u.astype(np.float32))
            idx_list.append(ix + v_offset)
            v_offset += len(p2)

        pos_arr = np.concatenate(pos_list, axis=0)
        nrm_arr = np.concatenate(nrm_list, axis=0)
        uv_arr = np.concatenate(uv_list, axis=0)
        idx_arr = np.concatenate(idx_list, axis=0)

        p_bv = add_bv(pos_arr.tobytes(), 34962)
        n_bv = add_bv(nrm_arr.tobytes(), 34962)
        u_bv = add_bv(uv_arr.tobytes(), 34962)
        if v_offset <= 65535:
            i_bv = add_bv(idx_arr.astype(np.uint16).tobytes(), 34963)
            i_comp = 5123
        else:
            i_bv = add_bv(idx_arr.astype(np.uint32).tobytes(), 34963)
            i_comp = 5125

        p_acc = add_acc(p_bv, 5126, len(pos_arr), 'VEC3',
                        pos_arr.min(0).tolist(), pos_arr.max(0).tolist())
        n_acc = add_acc(n_bv, 5126, len(nrm_arr), 'VEC3')
        u_acc = add_acc(u_bv, 5126, len(uv_arr), 'VEC2')
        i_acc = add_acc(i_bv, i_comp, len(idx_arr), 'SCALAR')

        primitives.append({
            'attributes': {'POSITION': p_acc, 'NORMAL': n_acc, 'TEXCOORD_0': u_acc},
            'indices': i_acc,
            'material': mat_idx,
        })

    while len(bin_buf) % 4:
        bin_buf.append(0)

    gltf = {
        'asset': {'version': '2.0', 'generator': 'uma3d ffx_to_glb.py'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': [{'mesh': 0, 'name': label}],
        'meshes': [{'name': label, 'primitives': primitives}],
        'materials': materials,
        'textures': textures,
        'images': images,
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
        'accessors': accessors,
        'bufferViews': buffer_views,
        'buffers': [{'byteLength': len(bin_buf)}],
        'extensionsUsed': ['EXT_texture_webp'],
    }
    # Fix texture extension for WEBP
    for t in gltf['textures']:
        src = t.pop('source')
        t['extensions'] = {'EXT_texture_webp': {'source': src}}

    out_path = os.path.join(OUT_DIR, f'{slug}.glb')
    json_bytes = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    while len(json_bytes) % 4:
        json_bytes += b' '
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_buf)
    with open(out_path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total_len))
        f.write(struct.pack('<II', len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack('<II', len(bin_buf), 0x004E4942))
        f.write(bin_buf)

    print(f'Wrote {out_path} ({os.path.getsize(out_path)/1e6:.2f} MB) '
          f'segs={total_segs} tex_ok={decoded_ok} tex_miss={decoded_miss} '
          f'skip_untex={skipped_untex} skip_nouv={skipped_nouv}')
    return out_path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--vbf', default=DEFAULT_VBF)
    ap.add_argument('--only', nargs='*', help='map codes to export (e.g. bsvr00)')
    ap.add_argument('--flip-v', action='store_true', help='flip UV V coordinate (1 - v)')
    ap.add_argument('--no-index', action='store_true')
    args = ap.parse_args()

    print(f'Opening {args.vbf}...')
    vbf = VbfArchive(args.vbf)
    try:
        targets = [s for s in STAGES if not args.only or s[0] in args.only]
        for map_code, slug, label, scale in targets:
            print(f'=== {label} ({map_code}) ===')
            out_path = extract_map_to_glb(vbf, map_code, slug, label, scale=scale, flip_v=args.flip_v)
            ok = qa_glb.check_glb(out_path)
            if not args.no_index:
                s2g.index_add(f'{slug}.glb', label, 'Final Fantasy X HD Remaster', f'FFX_Data.vbf {map_code}')
                print(f'  indexed {slug}.glb ok={ok}')
    finally:
        vbf.close()


if __name__ == '__main__':
    main()
