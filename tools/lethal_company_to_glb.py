"""Extract Lethal Company (Unity HDRP) moon exteriors and assembled dungeon interiors to .glb.

Reads Unity level scenes (level4, level6, level7, level13) and DunGen interior tile prefabs
from sharedassets3.assets using UnityPy, snaps dungeon corridors mathematically doorway-to-doorway,
preserves glTF mesh instancing, encodes diffuse textures as WEBP, and indexes in placer-models/index.json.
"""
import io
import os
import sys
import json
import math
import struct
import argparse
import numpy as np
from PIL import Image
import UnityPy

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, 'tools'))
import source_to_glb as s2g
import qa_glb

DEFAULT_DATA_DIR = r'F:\SteamLibrary\steamapps\common\Lethal Company\Lethal Company_Data'
OUT_DIR = os.path.join(REPO_ROOT, 'site', 'placer-models')

EXTERIOR_SCENES = [
    ('level4',  'lethal-company-experimentation',   '41-Experimentation'),
    ('level6',  'lethal-company-vow',               '56-Vow'),
    ('level7',  'lethal-company-company-building',  '71-Gordion (Company Building)'),
    ('level13', 'lethal-company-titan',             '8-Titan'),
]

# Skip non-visual helper/trigger/volume/collider/LOD objects
SKIP_NAME_TOKENS = (
    'trigger', 'collider', 'collision', 'navmesh', 'reverb', 'audio', 'sound',
    'volume', 'fog', 'sky', 'cloud', 'rain', 'snow', 'particle', 'vfx', 'dust',
    'lightprobe', 'reflection', 'occlud', 'gizmo', 'debug', 'bounds', 'killbox',
    'quicksand', 'scan', 'aispawn', 'enemyspawn', 'itemspawn', 'scrap',
    'shadowproxy', 'shadowcaster', 'decal', 'teleporter', 'entrancecollider',
    'lod1', 'lod2', 'lod3', 'lowdetail', 'billboard', 'radar', 'suntexture',
    'outofbounds',
)
SKIP_MAT_TOKENS = (
    'invisible', 'trigger', 'collider', 'sky', 'fog', 'water_volume', 'decal',
    'shadow', 'mask', 'occlusion', 'gizmo', 'ui', 'font', 'textmesh', 'mapradar',
)


def quat_to_mat3(qx, qy, qz, qw):
    """Unity quaternion (x, y, z, w) -> 3x3 rotation matrix (column-vector convention: v' = R @ v)."""
    n = math.sqrt(qx*qx + qy*qy + qz*qz + qw*qw)
    if n < 1e-8:
        return np.eye(3, dtype=np.float64)
    x, y, z, w = qx/n, qy/n, qz/n, qw/n
    return np.array([
        [1 - 2*(y*y + z*z), 2*(x*y - z*w),     2*(x*z + y*w)],
        [2*(x*y + z*w),     1 - 2*(x*x + z*z), 2*(y*z - x*w)],
        [2*(x*z - y*w),     2*(y*z + x*w),     1 - 2*(x*x + y*y)],
    ], dtype=np.float64)


def trs_mat4(pos, rot_xyzw, scale):
    R = quat_to_mat3(*rot_xyzw)
    M = np.eye(4, dtype=np.float64)
    M[:3, :3] = R * np.array(scale, dtype=np.float64)[None, :]
    M[:3, 3] = np.array(pos, dtype=np.float64)
    return M


def unity_to_gltf_mat4(M_unity):
    """Convert Unity left-handed 4x4 matrix to glTF right-handed 4x4 via S * M * S, S=diag(-1,1,1,1)."""
    S = np.diag([-1.0, 1.0, 1.0, 1.0])
    return S @ M_unity @ S


def rot_y_180():
    return np.diag([-1.0, 1.0, -1.0, 1.0])


def load_env_with_externals(data_dir, main_file):
    """Load main_file plus all existing external .assets files it references."""
    p0 = os.path.join(data_dir, main_file)
    env0 = UnityPy.load(p0)
    sf = list(env0.files.values())[0]
    files = [p0]
    seen = {os.path.basename(p0).lower()}
    queue = [e.path for e in sf.externals]
    # Also include common sharedassets if needed
    for extra in ('sharedassets0.assets', 'sharedassets1.assets', 'sharedassets3.assets', 'resources.assets', 'globalgamemanagers.assets'):
        queue.append(extra)
    while queue:
        ep = queue.pop(0)
        bn = os.path.basename(ep)
        if bn.lower() in seen:
            continue
        full = os.path.join(data_dir, bn)
        if os.path.exists(full):
            seen.add(bn.lower())
            files.append(full)
    env = UnityPy.load(*files)
    main_sf = None
    for k, f in env.files.items():
        if os.path.basename(k).lower() == os.path.basename(main_file).lower():
            main_sf = f
            break
    return env, main_sf


def decode_unity_mesh(mesh_obj):
    """Extract (positions Nx3, normals Nx3, uvs Nx2, submeshes=[(idx_arr, sub_i)]) in glTF right-handed space."""
    # UnityPy Mesh helper via export_mesh / m_VertexData
    # Use UnityPy's built-in MeshHandler (accessed via mesh_obj.read() / export)
    # Wait: UnityPy 1.25 exposes MeshHandler via UnityPy.export.MeshExporter.MeshHandler
    from UnityPy.export.MeshExporter import MeshHandler
    mh = MeshHandler(mesh_obj)
    mh.process()
    if not mh.m_Vertices:
        return None
    nverts = mh.m_VertexCount
    if nverts <= 0:
        return None
    pos = np.asarray(mh.m_Vertices, dtype=np.float32).reshape(nverts, -1)[:, :3].copy()
    # Unity left-handed -> glTF right-handed: negate X
    pos[:, 0] = -pos[:, 0]

    if mh.m_Normals:
        nrm = np.asarray(mh.m_Normals, dtype=np.float32).reshape(nverts, -1)[:, :3].copy()
        nrm[:, 0] = -nrm[:, 0]
        nlen = np.linalg.norm(nrm, axis=1, keepdims=True)
        nrm = np.where(nlen > 1e-6, nrm / np.maximum(nlen, 1e-6), np.array([0.0, 1.0, 0.0], dtype=np.float32))
    else:
        nrm = np.tile(np.array([0.0, 1.0, 0.0], dtype=np.float32), (nverts, 1))

    if mh.m_UV0:
        uv = np.asarray(mh.m_UV0, dtype=np.float32).reshape(nverts, -1)[:, :2].copy()
    else:
        uv = np.zeros((nverts, 2), dtype=np.float32)

    # Extract triangles per submesh
    tris_per_sub = mh.get_triangles()
    submeshes = []
    for sub_i, tris in enumerate(tris_per_sub):
        if not tris:
            continue
        idx = np.array(tris, dtype=np.uint32).reshape(-1, 3)
        # Flip winding because we negated X
        idx = idx[:, [0, 2, 1]].reshape(-1)
        if idx.max() >= nverts:
            continue
        submeshes.append((sub_i, idx))

    if not submeshes:
        return None
    return pos, nrm, uv, submeshes


class GlbBuilder:
    def __init__(self, name):
        self.name = name
        self.bin_buf = bytearray()
        self.buffer_views = []
        self.accessors = []
        self.images = []
        self.textures = []
        self.materials = []
        self.meshes = []
        self.nodes = []

        self._mat_cache = {}   # (file_name, path_id) -> (gltf_mat_idx, uv_scale, uv_offset)
        self._tex_cache = {}   # (file_name, path_id) -> (gltf_tex_idx, alpha_mode)
        self._mesh_cache = {}  # (mesh_key, mats_tuple) -> gltf_mesh_idx
        self._mesh_data_cache = {}  # mesh_key -> decoded unity mesh or None

    def add_bv(self, raw_bytes, target=None):
        while len(self.bin_buf) % 4:
            self.bin_buf.append(0)
        off = len(self.bin_buf)
        self.bin_buf.extend(raw_bytes)
        bv = {'buffer': 0, 'byteOffset': off, 'byteLength': len(raw_bytes)}
        if target is not None:
            bv['target'] = target
        idx = len(self.buffer_views)
        self.buffer_views.append(bv)
        return idx

    def add_acc(self, bv_idx, comp_type, count, acc_type, mins=None, maxs=None):
        acc = {'bufferView': bv_idx, 'componentType': comp_type, 'count': count, 'type': acc_type}
        if mins is not None:
            acc['min'] = mins
            acc['max'] = maxs
        idx = len(self.accessors)
        self.accessors.append(acc)
        return idx

    def _get_texture(self, tex_pptr):
        if tex_pptr is None or tex_pptr.path_id == 0:
            return None, None
        try:
            obj = tex_pptr.deref()
            key = (obj.assets_file.name, obj.path_id)
        except Exception:
            return None, None
        if key in self._tex_cache:
            return self._tex_cache[key]
        try:
            if obj.type.name != 'Texture2D':
                self._tex_cache[key] = (None, None)
                return None, None
            t2d = obj.read()
            img = t2d.image
            if img is None or img.width <= 1 or img.height <= 1:
                self._tex_cache[key] = (None, None)
                return None, None
        except Exception:
            self._tex_cache[key] = (None, None)
            return None, None

        # Detect alpha
        alpha_mode = None
        if img.mode in ('RGBA', 'LA'):
            a = np.array(img.getchannel('A'))
            if int(a.min()) < 240:
                mid_frac = float(np.mean((a > 20) & (a < 235)))
                alpha_mode = 'BLEND' if mid_frac > 0.15 else 'MASK'
        img = img.convert('RGBA' if alpha_mode else 'RGB')
        # Cap giant 4K textures at 1024 to keep GLB compact and fast
        if max(img.width, img.height) > 1024:
            img.thumbnail((1024, 1024), Image.LANCZOS)

        ibuf = io.BytesIO()
        img.save(ibuf, format='WEBP', quality=85)
        img_bv = self.add_bv(ibuf.getvalue())
        img_idx = len(self.images)
        self.images.append({'bufferView': img_bv, 'mimeType': 'image/webp', 'name': t2d.m_Name or f'tex_{img_idx}'})
        tex_idx = len(self.textures)
        self.textures.append({'sampler': 0, 'extensions': {'EXT_texture_webp': {'source': img_idx}}})
        self._tex_cache[key] = (tex_idx, alpha_mode)
        return tex_idx, alpha_mode

    def get_material(self, mat_pptr):
        """Return (gltf_mat_idx, (sx, sy), (ox, oy)) or None if material should be skipped."""
        if mat_pptr is None or mat_pptr.path_id == 0:
            return None
        try:
            obj = mat_pptr.deref()
            key = (obj.assets_file.name, obj.path_id)
        except Exception:
            return None
        if key in self._mat_cache:
            return self._mat_cache[key]

        try:
            m = obj.read()
        except Exception:
            self._mat_cache[key] = None
            return None

        mname = (m.m_Name or '').strip()
        mlow = mname.lower()
        if any(tok in mlow for tok in SKIP_MAT_TOKENS):
            self._mat_cache[key] = None
            return None

        tex_envs = dict(m.m_SavedProperties.m_TexEnvs)
        colors = dict(m.m_SavedProperties.m_Colors)
        floats = dict(m.m_SavedProperties.m_Floats)

        # Pick diffuse texture (HDRP uses _BaseColorMap, _UnlitColorMap, or legacy _MainTex)
        tex_idx = None
        alpha_mode = None
        uv_scale = (1.0, 1.0)
        uv_off = (0.0, 0.0)
        for k in ('_BaseColorMap', '_UnlitColorMap', '_MainTex', '_BaseMap', '_Diffuse'):
            if k in tex_envs and tex_envs[k].m_Texture.path_id != 0:
                tidx, am = self._get_texture(tex_envs[k].m_Texture)
                if tidx is not None:
                    tex_idx = tidx
                    alpha_mode = am
                    sc = tex_envs[k].m_Scale
                    of = tex_envs[k].m_Offset
                    uv_scale = (float(sc.x), float(sc.y))
                    uv_off = (float(of.x), float(of.y))
                    break

        # Base color tint
        base_col = [1.0, 1.0, 1.0, 1.0]
        for ck in ('_BaseColor', '_UnlitColor', '_Color'):
            if ck in colors:
                c = colors[ck]
                base_col = [float(max(0.0, min(1.0, c.r))),
                            float(max(0.0, min(1.0, c.g))),
                            float(max(0.0, min(1.0, c.b))),
                            float(max(0.0, min(1.0, c.a)))]
                break

        # Skip fully transparent invisible helper materials
        if base_col[3] < 0.05 and tex_idx is None:
            self._mat_cache[key] = None
            return None

        # HDRP _AlphaCutoffEnable / _SurfaceType
        surf_type = float(floats.get('_SurfaceType', 0.0))
        alpha_clip = float(floats.get('_AlphaCutoffEnable', 0.0))

        pbr = {'metallicFactor': 0.0, 'roughnessFactor': 0.85}
        if tex_idx is not None:
            pbr['baseColorTexture'] = {'index': tex_idx}
            # Only apply tint if not pitch black (HDRP sometimes leaves _Color black when unused)
            if max(base_col[:3]) > 0.05:
                pbr['baseColorFactor'] = base_col
        else:
            pbr['baseColorFactor'] = base_col

        mat_def = {
            'name': mname or f'mat_{len(self.materials)}',
            'pbrMetallicRoughness': pbr,
            'doubleSided': True,
        }
        if alpha_clip > 0.5 or alpha_mode == 'MASK':
            mat_def['alphaMode'] = 'MASK'
            mat_def['alphaCutoff'] = float(floats.get('_AlphaCutoff', 0.5))
        elif surf_type > 0.5 or alpha_mode == 'BLEND' or base_col[3] < 0.95:
            mat_def['alphaMode'] = 'BLEND'

        mat_idx = len(self.materials)
        self.materials.append(mat_def)
        res = (mat_idx, uv_scale, uv_off)
        self._mat_cache[key] = res
        return res

    def add_instance(self, mesh_pptr, mat_pptrs, world_mat_unity, node_name='', static_batch_info=None):
        if mesh_pptr is None or mesh_pptr.path_id == 0:
            return
        try:
            mobj = mesh_pptr.deref()
            mesh_key = (mobj.assets_file.name, mobj.path_id)
        except Exception:
            return

        if mesh_key not in self._mesh_data_cache:
            try:
                self._mesh_data_cache[mesh_key] = decode_unity_mesh(mobj.read())
            except Exception:
                self._mesh_data_cache[mesh_key] = None
        decoded = self._mesh_data_cache[mesh_key]
        if decoded is None:
            return

        pos, nrm, uv, submeshes = decoded

        # Handle Unity Static Batching: Combined Mesh is already in world space,
        # and each MeshRenderer owns only submeshes [firstSubMesh .. firstSubMesh + subMeshCount).
        if static_batch_info is not None and static_batch_info[1] > 0:
            first_sub, sub_cnt = static_batch_info
            sub_map = {si: idx_arr for si, idx_arr in submeshes}
            selected_subs = []
            for k in range(sub_cnt):
                si = first_sub + k
                if si in sub_map:
                    selected_subs.append((k, si, sub_map[si]))
            if not selected_subs:
                return
            # Deduplicate exact static-batched slices and slice out only referenced vertices
            if not hasattr(self, '_static_slices'):
                self._static_slices = set()
            prims = []
            for k, si, idx_arr in selected_subs:
                skey = (mesh_key, si)
                if skey in self._static_slices:
                    continue
                self._static_slices.add(skey)
                mp = mat_pptrs[k] if k < len(mat_pptrs) else (mat_pptrs[-1] if mat_pptrs else None)
                rm = self.get_material(mp)
                if rm is None:
                    continue
                mat_idx, (sx, sy), (ox, oy) = rm
                # Compact only referenced vertices so we don't duplicate the 64k combined VB
                uniq, inv = np.unique(idx_arr, return_inverse=True)
                p_sub = pos[uniq]
                n_sub = nrm[uniq]
                u_sub = np.empty((len(uniq), 2), dtype=np.float32)
                u_sub[:, 0] = uv[uniq, 0] * sx + ox
                u_sub[:, 1] = 1.0 - (uv[uniq, 1] * sy + oy)
                p_bv = self.add_bv(p_sub.tobytes(), 34962)
                n_bv = self.add_bv(n_sub.tobytes(), 34962)
                u_bv = self.add_bv(u_sub.tobytes(), 34962)
                if len(uniq) <= 65535:
                    i_bv = self.add_bv(inv.astype(np.uint16).tobytes(), 34963)
                    i_comp = 5123
                else:
                    i_bv = self.add_bv(inv.astype(np.uint32).tobytes(), 34963)
                    i_comp = 5125
                p_acc = self.add_acc(p_bv, 5126, len(p_sub), 'VEC3', p_sub.min(0).tolist(), p_sub.max(0).tolist())
                n_acc = self.add_acc(n_bv, 5126, len(n_sub), 'VEC3')
                u_acc = self.add_acc(u_bv, 5126, len(u_sub), 'VEC2')
                i_acc = self.add_acc(i_bv, i_comp, len(inv), 'SCALAR')
                prims.append({
                    'attributes': {'POSITION': p_acc, 'NORMAL': n_acc, 'TEXCOORD_0': u_acc},
                    'indices': i_acc,
                    'material': mat_idx,
                })
            if not prims:
                return
            gmesh_idx = len(self.meshes)
            self.meshes.append({'name': node_name or f'static_{gmesh_idx}', 'primitives': prims})
            # Static-batched Combined Mesh vertices are already in world space -> Identity matrix!
            mat_col = np.eye(4, dtype=np.float64).T.reshape(-1).tolist()
            self.nodes.append({'mesh': gmesh_idx, 'matrix': mat_col, 'name': node_name or f'node_{len(self.nodes)}'})
            return

        # Resolve materials for each submesh
        resolved_mats = []
        for sub_i, _ in submeshes:
            mp = mat_pptrs[sub_i] if sub_i < len(mat_pptrs) else (mat_pptrs[-1] if mat_pptrs else None)
            resolved_mats.append(self.get_material(mp))

        if all(rm is None for rm in resolved_mats):
            return

        cache_key = (mesh_key, tuple(rm for rm in resolved_mats))
        if cache_key not in self._mesh_cache:
            # Check if all submeshes share the same UV scale/offset
            p_bv = self.add_bv(pos.tobytes(), 34962)
            n_bv = self.add_bv(nrm.tobytes(), 34962)
            p_acc = self.add_acc(p_bv, 5126, len(pos), 'VEC3', pos.min(0).tolist(), pos.max(0).tolist())
            n_acc = self.add_acc(n_bv, 5126, len(nrm), 'VEC3')

            uv_acc_cache = {}
            prims = []
            for (sub_i, idx_arr), rm in zip(submeshes, resolved_mats):
                if rm is None:
                    continue
                mat_idx, (sx, sy), (ox, oy) = rm
                uv_key = (round(sx, 4), round(sy, 4), round(ox, 4), round(oy, 4))
                if uv_key not in uv_acc_cache:
                    uv2 = np.empty_like(uv)
                    uv2[:, 0] = uv[:, 0] * sx + ox
                    uv2[:, 1] = 1.0 - (uv[:, 1] * sy + oy)
                    u_bv = self.add_bv(uv2.tobytes(), 34962)
                    uv_acc_cache[uv_key] = self.add_acc(u_bv, 5126, len(uv2), 'VEC2')

                if len(pos) <= 65535:
                    i_bv = self.add_bv(idx_arr.astype(np.uint16).tobytes(), 34963)
                    i_comp = 5123
                else:
                    i_bv = self.add_bv(idx_arr.astype(np.uint32).tobytes(), 34963)
                    i_comp = 5125
                i_acc = self.add_acc(i_bv, i_comp, len(idx_arr), 'SCALAR')
                prims.append({
                    'attributes': {'POSITION': p_acc, 'NORMAL': n_acc, 'TEXCOORD_0': uv_acc_cache[uv_key]},
                    'indices': i_acc,
                    'material': mat_idx,
                })
            if not prims:
                return
            gmesh_idx = len(self.meshes)
            self.meshes.append({'name': node_name or f'mesh_{gmesh_idx}', 'primitives': prims})
            self._mesh_cache[cache_key] = gmesh_idx
        else:
            gmesh_idx = self._mesh_cache[cache_key]

        M_gltf = unity_to_gltf_mat4(world_mat_unity)
        # glTF node matrix is column-major (16 floats)
        mat_col = M_gltf.T.reshape(-1).astype(np.float64).tolist()
        self.nodes.append({'mesh': gmesh_idx, 'matrix': mat_col, 'name': node_name or f'node_{len(self.nodes)}'})

    def write(self, out_path, center_xz=True, ground_y=True):
        if not self.nodes:
            raise RuntimeError(f'{self.name}: no geometry collected!')

        # Compute approximate world bounds from node translations + mesh bounding boxes
        pts = []
        for nd in self.nodes:
            M = np.array(nd['matrix'], dtype=np.float64).reshape(4, 4).T
            gmesh = self.meshes[nd['mesh']]
            acc = self.accessors[gmesh['primitives'][0]['attributes']['POSITION']]
            mn, mx = np.array(acc['min']), np.array(acc['max'])
            for x in (mn[0], mx[0]):
                for y in (mn[1], mx[1]):
                    for z in (mn[2], mx[2]):
                        p = M @ np.array([x, y, z, 1.0])
                        pts.append(p[:3])
        pts = np.array(pts, dtype=np.float64)
        shift = np.zeros(3, dtype=np.float64)
        if center_xz:
            shift[0] = -float(np.median(pts[:, 0]))
            shift[2] = -float(np.median(pts[:, 2]))
        if ground_y:
            shift[1] = -float(np.percentile(pts[:, 1], 5))

        root_node = {
            'name': self.name,
            'children': list(range(len(self.nodes))),
            'translation': shift.tolist(),
        }
        root_idx = len(self.nodes)
        all_nodes = self.nodes + [root_node]

        while len(self.bin_buf) % 4:
            self.bin_buf.append(0)

        gltf = {
            'asset': {'version': '2.0', 'generator': 'uma3d lethal_company_to_glb.py'},
            'scene': 0,
            'scenes': [{'nodes': [root_idx]}],
            'nodes': all_nodes,
            'meshes': self.meshes,
            'materials': self.materials,
            'textures': self.textures,
            'images': self.images,
            'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
            'accessors': self.accessors,
            'bufferViews': self.buffer_views,
            'buffers': [{'byteLength': len(self.bin_buf)}],
        }
        if self.textures:
            gltf['extensionsUsed'] = ['EXT_texture_webp']

        json_bytes = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
        while len(json_bytes) % 4:
            json_bytes += b' '
        total_len = 12 + 8 + len(json_bytes) + 8 + len(self.bin_buf)
        with open(out_path, 'wb') as f:
            f.write(struct.pack('<III', 0x46546C67, 2, total_len))
            f.write(struct.pack('<II', len(json_bytes), 0x4E4F534A))
            f.write(json_bytes)
            f.write(struct.pack('<II', len(self.bin_buf), 0x004E4942))
            f.write(self.bin_buf)
        print(f'Wrote {out_path} ({os.path.getsize(out_path)/1e6:.2f} MB) '
              f'meshes={len(self.meshes)} nodes={len(self.nodes)} mats={len(self.materials)} imgs={len(self.images)}')


def build_scene_hierarchy(sf):
    """Build Transform -> (GameObject, local_mat, children, MeshFilter, MeshRenderer) maps for one assets file."""
    transforms = {}
    gos = {}
    mfs = {}
    mrs = {}
    for pid, obj in sf.objects.items():
        tn = obj.type.name
        if tn == 'Transform':
            transforms[pid] = obj.read()
        elif tn == 'GameObject':
            gos[pid] = obj.read()
        elif tn == 'MeshFilter':
            mfs[pid] = obj.read()
        elif tn == 'MeshRenderer':
            mrs[pid] = obj.read()

    # Map GameObject pid -> (MeshFilter, MeshRenderer)
    go_mf = {}
    go_mr = {}
    for go_pid, go in gos.items():
        for comp in go.m_Component:
            cpid = comp.component.path_id
            if cpid in mfs:
                go_mf[go_pid] = mfs[cpid]
            elif cpid in mrs:
                go_mr[go_pid] = mrs[cpid]
    return transforms, gos, go_mf, go_mr


def walk_transform(t_pid, parent_mat, transforms, gos, go_mf, go_mr, builder, allow_inactive_root=False, is_root=False):
    t = transforms.get(t_pid)
    if t is None:
        return
    go = gos.get(t.m_GameObject.path_id)
    if go is None:
        return
    if not go.m_IsActive and not (is_root and allow_inactive_root):
        return
    nm = go.m_Name or ''
    nlow = nm.lower()
    if not is_root and any(tok in nlow for tok in SKIP_NAME_TOKENS):
        return

    p = t.m_LocalPosition
    r = t.m_LocalRotation
    s = t.m_LocalScale
    local_mat = trs_mat4((p.x, p.y, p.z), (r.x, r.y, r.z, r.w), (s.x, s.y, s.z))
    world_mat = parent_mat @ local_mat

    go_pid = t.m_GameObject.path_id
    mf = go_mf.get(go_pid)
    mr = go_mr.get(go_pid)
    if mf is not None and mr is not None and getattr(mr, 'm_Enabled', True):
        # Skip giant out-of-bounds/skybox helper cubes (>600m scale or >1500m away)
        if np.max(np.abs(world_mat[:3, :3])) <= 600.0 and np.linalg.norm(world_mat[:3, 3]) <= 1500.0:
            sbi = None
            info = getattr(mr, 'm_StaticBatchInfo', None)
            if info is not None and getattr(info, 'subMeshCount', 0) > 0:
                sbi = (int(info.firstSubMesh), int(info.subMeshCount))
            builder.add_instance(mf.m_Mesh, mr.m_Materials, world_mat, node_name=nm, static_batch_info=sbi)

    for ch in t.m_Children:
        walk_transform(ch.path_id, world_mat, transforms, gos, go_mf, go_mr, builder, allow_inactive_root=False, is_root=False)


def export_exterior(data_dir, level_name, slug, label, do_index=True):
    print(f'=== Exterior: {label} ({level_name}) ===')
    env, sf = load_env_with_externals(data_dir, level_name)
    transforms, gos, go_mf, go_mr = build_scene_hierarchy(sf)
    builder = GlbBuilder(label)
    for pid, t in transforms.items():
        if t.m_Father.path_id == 0:
            walk_transform(pid, np.eye(4), transforms, gos, go_mf, go_mr, builder, is_root=True)
    out_path = os.path.join(OUT_DIR, f'{slug}.glb')
    builder.write(out_path, center_xz=True, ground_y=True)
    ok = qa_glb.check_glb(out_path)
    if do_index:
        s2g.index_add(f'{slug}.glb', label, 'Lethal Company', f'Lethal Company {level_name}')
        print(f'  indexed {slug}.glb ok={ok}')


def find_root_by_name(transforms, gos, name):
    for pid, t in transforms.items():
        if t.m_Father.path_id == 0:
            go = gos.get(t.m_GameObject.path_id)
            if go and go.m_Name == name:
                return pid
    raise KeyError(f'Root prefab not found: {name}')


def find_child_world_mat(root_pid, target_name, transforms, gos):
    """Find a child Transform by exact name under root_pid and return its matrix relative to root_pid."""
    def dfs(pid, acc):
        t = transforms.get(pid)
        if t is None:
            return None
        go = gos.get(t.m_GameObject.path_id)
        p, r, s = t.m_LocalPosition, t.m_LocalRotation, t.m_LocalScale
        M = acc @ trs_mat4((p.x, p.y, p.z), (r.x, r.y, r.z, r.w), (s.x, s.y, s.z))
        if pid != root_pid and go and go.m_Name == target_name:
            return M
        for ch in t.m_Children:
            res = dfs(ch.path_id, M)
            if res is not None:
                return res
        return None
    # Start with identity at root (ignore root's own saved offset so root is at origin)
    t0 = transforms[root_pid]
    for ch in t0.m_Children:
        res = dfs(ch.path_id, np.eye(4))
        if res is not None:
            return res
    raise KeyError(f'Child doorway {target_name!r} not found under {gos[t0.m_GameObject.path_id].m_Name}')


def snap_tile(parent_world_mat, parent_door_local, child_door_local):
    """Compute world matrix for child tile so child_door meets parent_door face-to-face."""
    # parent_world @ parent_door @ RotY(180) == child_world @ child_door
    return parent_world_mat @ parent_door_local @ rot_y_180() @ np.linalg.inv(child_door_local)


def place_tile(builder, transforms, gos, go_mf, go_mr, root_pid, world_mat):
    """Walk a prefab root placed at world_mat (ignoring the prefab root's own local position)."""
    t0 = transforms[root_pid]
    go0 = gos[t0.m_GameObject.path_id]
    mf = go_mf.get(t0.m_GameObject.path_id)
    mr = go_mr.get(t0.m_GameObject.path_id)
    if mf is not None and mr is not None and getattr(mr, 'm_Enabled', True):
        builder.add_instance(mf.m_Mesh, mr.m_Materials, world_mat, node_name=go0.m_Name)
    for ch in t0.m_Children:
        walk_transform(ch.path_id, world_mat, transforms, gos, go_mf, go_mr, builder, allow_inactive_root=True, is_root=False)


def export_interiors(data_dir, only=None, do_index=True):
    print('Loading sharedassets3.assets for DunGen interiors...')
    env, sf = load_env_with_externals(data_dir, 'sharedassets3.assets')
    transforms, gos, go_mf, go_mr = build_scene_hierarchy(sf)

    # 1. Mansion Interior: ManorStartRoomSmall + snapped corridors & rooms on ground + upper floors
    if not only or 'mansion' in only:
        print('=== Interior: Mansion Interior ===')
        b = GlbBuilder('Mansion Interior')
        manor = find_root_by_name(transforms, gos, 'ManorStartRoomSmall')
        hall_a = find_root_by_name(transforms, gos, 'HallwayTileTypeA')
        hall_b = find_root_by_name(transforms, gos, 'HallwayTileTypeB')
        living = find_root_by_name(transforms, gos, 'LivingRoomTile')
        bedroom = find_root_by_name(transforms, gos, 'BedroomTile')

        M_root = np.eye(4)
        place_tile(b, transforms, gos, go_mf, go_mr, manor, M_root)

        # Snap ground-floor corridors & rooms onto ManorStartRoomSmall doorways
        attachments = [
            ('FrontBottom1', hall_a,  'WideDoor'),
            ('FrontBottom2', hall_b,  'WideDoor (1)'),
            ('RightTop1',    living,  'WideDoor (3)'),
            ('LeftBottom1',  bedroom, 'Door1 (7)'),
            # Upper balcony corridors
            ('FrontTop1',    hall_b,  'WideDoor (1)'),
            ('FrontTop2',    hall_a,  'WideDoor'),
        ]
        for p_door_name, tile_pid, c_door_name in attachments:
            try:
                p_door = find_child_world_mat(manor, p_door_name, transforms, gos)
                c_door = find_child_world_mat(tile_pid, c_door_name, transforms, gos)
                M_child = snap_tile(M_root, p_door, c_door)
                place_tile(b, transforms, gos, go_mf, go_mr, tile_pid, M_child)
                print(f'  snapped {gos[transforms[tile_pid].m_GameObject.path_id].m_Name} -> {p_door_name}')
            except KeyError as e:
                print(f'  skip attachment ({e})')

        out_path = os.path.join(OUT_DIR, 'lethal-company-mansion-interior.glb')
        b.write(out_path, center_xz=True, ground_y=True)
        ok = qa_glb.check_glb(out_path)
        if do_index:
            s2g.index_add('lethal-company-mansion-interior.glb', 'Mansion Interior', 'Lethal Company', 'Lethal Company ManorStartRoomSmall + corridors')
            print(f'  indexed lethal-company-mansion-interior.glb ok={ok}')

    # 2. Underground Facility Interior: StartRoom + snapped industrial corridors & apparatus room
    if not only or 'facility' in only:
        print('=== Interior: Underground Facility ===')
        b = GlbBuilder('Underground Facility')
        start = find_root_by_name(transforms, gos, 'StartRoom')
        med_hall = find_root_by_name(transforms, gos, 'MediumRoomHallway1B')
        t_inter = find_root_by_name(transforms, gos, 'THallwayIntersectionB')
        big_stair = find_root_by_name(transforms, gos, '4x4BigStairTile')
        narrow = find_root_by_name(transforms, gos, 'NarrowHallwayTile')

        M_root = np.eye(4)
        place_tile(b, transforms, gos, go_mf, go_mr, start, M_root)

        # StartRoom has 4 doors: Door1 (6) at x=-1.25 is the main entrance door;
        # Door1 (3) at x=+8.25, Door1 (4) at z=-6.75, Door1 (5) at z=+2.75 go into the facility!
        p3 = find_child_world_mat(start, 'Door1 (3)', transforms, gos)
        c_med = find_child_world_mat(med_hall, 'Door1 (13)', transforms, gos)
        M_med = snap_tile(M_root, p3, c_med)
        place_tile(b, transforms, gos, go_mf, go_mr, med_hall, M_med)
        print('  snapped MediumRoomHallway1B -> Door1 (3)')

        p4 = find_child_world_mat(start, 'Door1 (4)', transforms, gos)
        c_t = find_child_world_mat(t_inter, 'NorthConnector', transforms, gos)
        M_t = snap_tile(M_root, p4, c_t)
        place_tile(b, transforms, gos, go_mf, go_mr, t_inter, M_t)
        print('  snapped THallwayIntersectionB -> Door1 (4)')

        # Extend T-intersection with BigStairTile on SouthConnector
        p_ts = find_child_world_mat(t_inter, 'SouthConnector', transforms, gos)
        c_st = find_child_world_mat(big_stair, 'DoorSouth (4)', transforms, gos)
        M_st = snap_tile(M_t, p_ts, c_st)
        place_tile(b, transforms, gos, go_mf, go_mr, big_stair, M_st)
        print('  snapped 4x4BigStairTile -> THallwayIntersectionB/SouthConnector')

        # Snap another THallwayIntersectionB onto StartRoom Door1 (5)
        p5 = find_child_world_mat(start, 'Door1 (5)', transforms, gos)
        M_t2 = snap_tile(M_root, p5, c_t)
        place_tile(b, transforms, gos, go_mf, go_mr, t_inter, M_t2)
        print('  snapped THallwayIntersectionB -> Door1 (5)')

        out_path = os.path.join(OUT_DIR, 'lethal-company-facility-interior.glb')
        b.write(out_path, center_xz=True, ground_y=True)
        ok = qa_glb.check_glb(out_path)
        if do_index:
            s2g.index_add('lethal-company-facility-interior.glb', 'Underground Facility', 'Lethal Company', 'Lethal Company StartRoom + corridors')
            print(f'  indexed lethal-company-facility-interior.glb ok={ok}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dir', default=DEFAULT_DATA_DIR)
    ap.add_argument('--only', nargs='*', help='filter keys (level4, level6, level7, level13, mansion, facility)')
    ap.add_argument('--no-index', action='store_true')
    args = ap.parse_args()

    do_index = not args.no_index
    for lvl, slug, label in EXTERIOR_SCENES:
        if not args.only or lvl in args.only:
            export_exterior(args.data_dir, lvl, slug, label, do_index=do_index)

    if not args.only or 'mansion' in args.only or 'facility' in args.only:
        export_interiors(args.data_dir, only=args.only, do_index=do_index)


if __name__ == '__main__':
    main()
