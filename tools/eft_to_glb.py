"""Extract Escape from Tarkov (Unity 6) multi-scene locations (including Unity Terrain heightmaps +
splat-composited textures) into site/placer-models/*.glb and register them in site/placer-models/index.json.

Usage:
    python tools/eft_to_glb.py factory
    python tools/eft_to_glb.py --all --workers 3
"""
import argparse
import gc
import io
import json
import math
import os
import struct
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
import numpy as np
from PIL import Image
import UnityPy
from UnityPy.export.MeshExporter import MeshHandler

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DATA_DIR = r"F:\EFT\EscapeFromTarkov_Data"
OUT_DIR = os.path.join(REPO_ROOT, "site", "placer-models")

# Map key -> (out_slug, display_name, preset_bundle_filename)
MAP_PRESETS = {
    "factory":     ("eft-factory",     "Factory",           "factory_day_preset.bundle"),
    "labs":        ("eft-labs",        "The Lab",           "laboratory_preset.bundle"),
    "labyrinth":   ("eft-labyrinth",   "The Labyrinth",     "labyrinth_preset.bundle"),
    "ground-zero": ("eft-ground-zero", "Ground Zero",       "sandbox_preset.bundle"),
    "icebreaker":  ("eft-icebreaker",  "Icebreaker",        "icebreaker.bundle"),
    "reserve":     ("eft-reserve",     "Reserve",           "rezerv_base_preset.bundle"),
    "customs":     ("eft-customs",     "Customs",           "customs_preset.bundle"),
    "interchange": ("eft-interchange", "Interchange",       "shopping_mall.bundle"),
    "woods":       ("eft-woods",       "Woods",             "woods_preset.bundle"),
    "shoreline":   ("eft-shoreline",   "Shoreline",         "shoreline_preset.bundle"),
    "lighthouse":  ("eft-lighthouse",  "Lighthouse",        "lighthouse_preset.bundle"),
    "terminal":    ("eft-terminal",    "Terminal",          "terminal_preset.bundle"),
    "streets":     ("eft-streets",     "Streets of Tarkov", "city_preset.bundle"),
}

SKIP_SCENE_SUBS = (
    "_ai", "_sound", "_scripts", "_light", "_culling", "_quests", "_audio",
    "_collision", "_navmesh", "_baked", "_lighting", "_fx", "_vfx",
    "portals", "stencil", "levelborders", "cutscene",
)

SKIP_GO_TOKENS = (
    "trigger", "collider", "collision", "navmesh", "reverb",
    "lightprobe", "reflectionprobe", "occlud", "gizmo", "killbox",
    "shadowproxy", "shadowcaster", "shadow_lod", "shadowonly",
    "portal", "blocker", "outofbounds", "volumetric", "godray",
    "billboard", "impostor", "_lod1", "_lod2", "_lod3", "_lod4",
)

SKIP_MAT_TOKENS = (
    "shadow_true", "shadowonly", "shadow_0", "shadows", "shadowcaster",
    "invisible", "trigger", "collider", "occlud", "portal", "cull",
    "skybox", "gizmo", "textmesh", "volumetric", "lightbeam", "godray",
    "flare", "puddle",
)

SKIP_SHADER_TOKENS = (
    "decal/", "deferred decal", "shadow", "hidden/", "particles/",
    "skybox", "occlusion", "portal", "volumetric", "lensflare",
)


def quat_to_mat3(qx, qy, qz, qw):
    n = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    if n < 1e-8:
        return np.eye(3, dtype=np.float64)
    x, y, z, w = qx / n, qy / n, qz / n, qw / n
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w),     2 * (x * z + y * w)],
        [2 * (x * y + z * w),     1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w),     2 * (y * z + x * w),     1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)


def trs_mat4(pos, rot_xyzw, scale):
    R = quat_to_mat3(*rot_xyzw)
    M = np.eye(4, dtype=np.float64)
    M[:3, :3] = R * np.array(scale, dtype=np.float64)[None, :]
    M[:3, 3] = np.array(pos, dtype=np.float64)
    return M


def unity_to_gltf_mat4(M_unity):
    S = np.diag([-1.0, 1.0, 1.0, 1.0])
    return S @ M_unity @ S


def decode_unity_mesh(mesh_obj):
    mh = MeshHandler(mesh_obj)
    mh.process()
    if not mh.m_Vertices:
        return None
    nverts = mh.m_VertexCount
    if nverts <= 0:
        return None
    pos = np.asarray(mh.m_Vertices, dtype=np.float32).reshape(nverts, -1)[:, :3].copy()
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

    tris_per_sub = mh.get_triangles()
    submeshes = []
    for sub_i, tris in enumerate(tris_per_sub):
        if not tris:
            continue
        idx = np.array(tris, dtype=np.uint32).reshape(-1, 3)
        idx = idx[:, [0, 2, 1]].reshape(-1)
        if idx.max() >= nverts:
            continue
        submeshes.append((sub_i, idx))

    if not submeshes:
        return None
    return pos, nrm, uv, submeshes


def resolve_pptr(sf, pptr_dict, env_files_by_name):
    """Resolve a raw typetree PPtr dict {'m_FileID': ..., 'm_PathID': ...} from a SerializedFile."""
    if not pptr_dict:
        return None
    pid = pptr_dict.get("m_PathID", 0)
    if not pid:
        return None
    fid = pptr_dict.get("m_FileID", 0)
    if fid == 0:
        return sf.objects.get(pid)
    if 1 <= fid <= len(sf.externals):
        ext_bn = os.path.basename(sf.externals[fid - 1].path).lower()
        target_sf = env_files_by_name.get(ext_bn)
        if target_sf is not None:
            return target_sf.objects.get(pid)
    return None


class GlbBuilder:
    def __init__(self, name, max_tex=512):
        self.name = name
        self.max_tex = max_tex
        self.bin_buf = bytearray()
        self.buffer_views = []
        self.accessors = []
        self.images = []
        self.textures = []
        self.materials = []
        self.meshes = []
        self.nodes = []

        self._mat_cache = {}
        self._tex_cache = {}
        self._mesh_cache = {}
        self._mesh_data_cache = {}
        self._static_slices = set()
        self.total_tris = 0
        self.spot_samples = []

    def add_bv(self, raw_bytes, target=None):
        while len(self.bin_buf) % 4:
            self.bin_buf.append(0)
        off = len(self.bin_buf)
        self.bin_buf.extend(raw_bytes)
        bv = {"buffer": 0, "byteOffset": off, "byteLength": len(raw_bytes)}
        if target is not None:
            bv["target"] = target
        idx = len(self.buffer_views)
        self.buffer_views.append(bv)
        return idx

    def add_acc(self, bv_idx, comp_type, count, acc_type, mins=None, maxs=None):
        acc = {"bufferView": bv_idx, "componentType": comp_type, "count": count, "type": acc_type}
        if mins is not None:
            acc["min"] = mins
            acc["max"] = maxs
        idx = len(self.accessors)
        self.accessors.append(acc)
        return idx

    def add_pil_image(self, img, name, quality=82):
        ibuf = io.BytesIO()
        img.save(ibuf, format="WEBP", quality=quality)
        img_bv = self.add_bv(ibuf.getvalue())
        img_idx = len(self.images)
        self.images.append({"bufferView": img_bv, "mimeType": "image/webp", "name": name})
        tex_idx = len(self.textures)
        self.textures.append({"sampler": 0, "extensions": {"EXT_texture_webp": {"source": img_idx}}})
        return tex_idx

    def _get_texture(self, tex_pptr, want_alpha):
        if tex_pptr is None or tex_pptr.path_id == 0:
            return None
        try:
            obj = tex_pptr.deref()
            key = (obj.assets_file.name, obj.path_id, bool(want_alpha))
        except Exception:
            return None
        if key in self._tex_cache:
            return self._tex_cache[key]
        try:
            if obj.type.name != "Texture2D":
                self._tex_cache[key] = None
                return None
            t2d = obj.read()
            img = t2d.image
            if img is None or img.width <= 1 or img.height <= 1:
                self._tex_cache[key] = None
                return None
        except Exception:
            self._tex_cache[key] = None
            return None

        img = img.convert("RGBA" if want_alpha else "RGB")
        if max(img.width, img.height) > self.max_tex:
            img.thumbnail((self.max_tex, self.max_tex), Image.LANCZOS)

        tex_idx = self.add_pil_image(img, t2d.m_Name or f"tex_{len(self.images)}")
        self._tex_cache[key] = tex_idx
        return tex_idx

    def get_material(self, mat_pptr):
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

        mname = (m.m_Name or "").strip()
        mlow = mname.lower()
        if mlow == "shadow" or any(tok in mlow for tok in SKIP_MAT_TOKENS):
            self._mat_cache[key] = None
            return None

        # Check Unity shader name to reliably filter out Deferred Decals, Shadow proxies, etc.
        sname = ""
        try:
            if m.m_Shader and m.m_Shader.path_id:
                sh = m.m_Shader.read()
                sname = (sh.m_ParsedForm.m_Name if hasattr(sh, "m_ParsedForm") and sh.m_ParsedForm else getattr(sh, "m_Name", "")) or ""
        except Exception:
            sname = ""
        slow = sname.lower()
        if any(tok in slow for tok in SKIP_SHADER_TOKENS):
            self._mat_cache[key] = None
            return None

        tex_envs = dict(m.m_SavedProperties.m_TexEnvs) if m.m_SavedProperties else {}
        colors = dict(m.m_SavedProperties.m_Colors) if m.m_SavedProperties else {}
        floats = dict(m.m_SavedProperties.m_Floats) if m.m_SavedProperties else {}

        q = getattr(m, "m_CustomRenderQueue", -1)
        mode = floats.get("_Mode", None)
        kw_list = list(getattr(m, "m_ValidKeywords", None) or []) + list(getattr(m, "m_InvalidKeywords", None) or [])
        kw_str = " ".join(str(x) for x in kw_list)

        alpha_mode = None
        if "cutout" in slow or "_ALPHATEST_ON" in kw_str or mode == 1.0 or (2450 <= q < 2900):
            alpha_mode = "MASK"
        elif "transparent" in slow or "_ALPHABLEND_ON" in kw_str or "_ALPHAPREMULTIPLY_ON" in kw_str or mode in (2.0, 3.0) or q >= 2900 or ("glass" in mlow and "opaque" not in mlow):
            alpha_mode = "BLEND"

        tex_idx = None
        uv_scale = (1.0, 1.0)
        uv_off = (0.0, 0.0)
        for k in ("_MainTex", "_MainTex0", "_BaseMap", "_BaseColorMap", "_Albedo", "_Aldebo", "_BaseAlbedoASmoothness", "_Diffuse", "_Tex0", "_Tex1", "_Splat0", "_DetailAlbedo", "_DetailAlbedoMap"):
            if k in tex_envs and tex_envs[k].m_Texture.path_id != 0:
                tidx = self._get_texture(tex_envs[k].m_Texture, want_alpha=(alpha_mode is not None))
                if tidx is not None:
                    tex_idx = tidx
                    sc = tex_envs[k].m_Scale
                    of = tex_envs[k].m_Offset
                    uv_scale = (float(sc.x), float(sc.y))
                    uv_off = (float(of.x), float(of.y))
                    break

        base_col = [1.0, 1.0, 1.0, 1.0]
        for ck in ("_Color", "_Color0", "_BaseColor", "_TintColor"):
            if ck in colors:
                c = colors[ck]
                base_col = [
                    float(max(0.0, min(1.0, c.r))),
                    float(max(0.0, min(1.0, c.g))),
                    float(max(0.0, min(1.0, c.b))),
                    float(max(0.0, min(1.0, c.a))),
                ]
                break

        if base_col[3] < 0.05 and tex_idx is None:
            self._mat_cache[key] = None
            return None

        pbr = {"metallicFactor": 0.0, "roughnessFactor": 0.85}
        if tex_idx is not None:
            pbr["baseColorTexture"] = {"index": tex_idx}
            if max(base_col[:3]) > 0.05:
                if alpha_mode is None:
                    base_col[3] = 1.0
                pbr["baseColorFactor"] = base_col
        else:
            if alpha_mode is None:
                base_col[3] = 1.0
            pbr["baseColorFactor"] = base_col

        mat_def = {
            "name": mname or f"mat_{len(self.materials)}",
            "pbrMetallicRoughness": pbr,
            "doubleSided": True,
        }
        if alpha_mode == "MASK":
            mat_def["alphaMode"] = "MASK"
            mat_def["alphaCutoff"] = float(floats.get("_Cutoff", 0.5))
        elif alpha_mode == "BLEND":
            mat_def["alphaMode"] = "BLEND"

        mat_idx = len(self.materials)
        self.materials.append(mat_def)
        res = (mat_idx, uv_scale, uv_off)
        self._mat_cache[key] = res
        return res

    def add_terrain(self, td_obj, world_mat_unity, env_files_by_name, name="terrain", grid_n=193):
        """Convert a Unity TerrainData heightmap into crisp tiled-texture glTF primitives grouped by dominant splat layer."""
        try:
            td = td_obj.read_typetree()
            td_sf = td_obj.assets_file
        except Exception:
            return
        hm = td.get("m_Heightmap")
        if not hm:
            return
        res = int(hm.get("m_Resolution", 0))
        heights_raw = hm.get("m_Heights", [])
        if res < 2 or len(heights_raw) < res * res:
            return
        sc = hm.get("m_Scale", {"x": 1.0, "y": 1.0, "z": 1.0})
        sx, sy, sz = float(sc["x"]), float(sc["y"]), float(sc["z"])
        size_x = (res - 1) * sx
        size_z = (res - 1) * sz

        h2d = np.asarray(heights_raw[: res * res], dtype=np.float32).reshape(res, res)
        h2d = (h2d / 32766.0) * sy

        gn = min(grid_n, res)
        idx_r = np.linspace(0, res - 1, gn).round().astype(np.int32)
        h_sub = h2d[np.ix_(idx_r, idx_r)]  # (gn, gn), row=z, col=x

        xs = np.linspace(0.0, size_x, gn, dtype=np.float32)
        zs = np.linspace(0.0, size_z, gn, dtype=np.float32)
        gx, gz = np.meshgrid(xs, zs)
        pos_u = np.stack([gx, h_sub, gz], axis=-1).reshape(-1, 3)

        dh_dz, dh_dx = np.gradient(h_sub, size_z / (gn - 1), size_x / (gn - 1))
        nrm_u = np.stack([-dh_dx, np.ones_like(h_sub), -dh_dz], axis=-1).reshape(-1, 3)
        nrm_u /= np.maximum(np.linalg.norm(nrm_u, axis=1, keepdims=True), 1e-6)

        pos_g = pos_u.copy()
        pos_g[:, 0] = -pos_g[:, 0]
        nrm_g = nrm_u.copy()
        nrm_g[:, 0] = -nrm_g[:, 0]

        # Load TerrainLayers (actual full-res tiled diffuse textures + tile sizes)
        sd = td.get("m_SplatDatabase", {})
        alpha_pptrs = sd.get("m_AlphaTextures", [])
        layer_pptrs = sd.get("m_TerrainLayers", [])
        layer_info = []  # list of (mat_idx, tile_x, tile_z) or None
        for li, lp in enumerate(layer_pptrs):
            lobj = resolve_pptr(td_sf, lp, env_files_by_name)
            if lobj is None:
                layer_info.append(None)
                continue
            try:
                ltree = lobj.read_typetree()
                tsize = ltree.get("m_TileSize", {"x": 10.0, "y": 10.0})
                tx = max(0.5, float(tsize.get("x", 10.0)))
                tz = max(0.5, float(tsize.get("y", 10.0)))
                diff_obj = resolve_pptr(lobj.assets_file, ltree.get("m_DiffuseTexture"), env_files_by_name)
                if diff_obj is not None and diff_obj.type.name == "Texture2D":
                    tkey = (diff_obj.assets_file.name, diff_obj.path_id, False)
                    if tkey in self._tex_cache:
                        tex_idx = self._tex_cache[tkey]
                    else:
                        t2d = diff_obj.read()
                        im = t2d.image
                        if im is not None and im.width > 1 and im.height > 1:
                            im = im.convert("RGB")
                            if max(im.size) > self.max_tex:
                                im.thumbnail((self.max_tex, self.max_tex), Image.LANCZOS)
                            tex_idx = self.add_pil_image(im, t2d.m_Name or f"terrain_layer_{li}", quality=82)
                        else:
                            tex_idx = None
                        self._tex_cache[tkey] = tex_idx
                    if tex_idx is not None:
                        mkey = ("terrain_layer_mat", tkey)
                        if mkey in self._mat_cache:
                            mat_idx = self._mat_cache[mkey]
                        else:
                            mat_idx = len(self.materials)
                            self.materials.append({
                                "name": f"terrain_{ltree.get('m_Name', li)}",
                                "pbrMetallicRoughness": {
                                    "baseColorTexture": {"index": tex_idx},
                                    "metallicFactor": 0.0,
                                    "roughnessFactor": 0.95,
                                },
                                "doubleSided": True,
                            })
                            self._mat_cache[mkey] = mat_idx
                        layer_info.append((mat_idx, tx, tz))
                        continue
            except Exception:
                pass
            layer_info.append(None)

        # Sample dominant layer per quad (gn-1 x gn-1) from m_AlphaTextures
        qn = gn - 1
        dom_layer = np.zeros((qn, qn), dtype=np.int32)
        if alpha_pptrs and any(x is not None for x in layer_info):
            best_w = np.full((qn, qn), -1.0, dtype=np.float32)
            for ai, ap in enumerate(alpha_pptrs):
                aobj = resolve_pptr(td_sf, ap, env_files_by_name)
                if aobj is None or aobj.type.name != "Texture2D":
                    continue
                try:
                    aim = aobj.read().image
                    if aim is None:
                        continue
                    # UnityPy Texture2D.image is vertically flipped (row 0 = top = max Z), so flip back to match row 0 = Z=0
                    aim = aim.convert("RGBA").transpose(Image.FLIP_TOP_BOTTOM).resize((qn, qn), Image.BILINEAR)
                    a_arr = np.asarray(aim, dtype=np.float32) / 255.0
                    for ch in range(4):
                        li = ai * 4 + ch
                        if li >= len(layer_info) or layer_info[li] is None:
                            continue
                        w = a_arr[:, :, ch]
                        better = w > best_w
                        best_w = np.where(better, w, best_w)
                        dom_layer = np.where(better, li, dom_layer)
                except Exception:
                    pass

        # Fallback material if no layers resolved
        fallback_mat = None
        if not any(x is not None for x in layer_info):
            fallback_mat = len(self.materials)
            self.materials.append({
                "name": f"{name}_mat",
                "pbrMetallicRoughness": {"baseColorFactor": [0.35, 0.38, 0.28, 1.0], "metallicFactor": 0.0, "roughnessFactor": 0.95},
                "doubleSided": True,
            })

        p_bv = self.add_bv(pos_g.astype(np.float32).tobytes(), 34962)
        n_bv = self.add_bv(nrm_g.astype(np.float32).tobytes(), 34962)
        p_acc = self.add_acc(p_bv, 5126, len(pos_g), "VEC3", pos_g.min(0).tolist(), pos_g.max(0).tolist())
        n_acc = self.add_acc(n_bv, 5126, len(nrm_g), "VEC3")

        r = np.arange(qn, dtype=np.uint32)
        c = np.arange(qn, dtype=np.uint32)
        rr, cc = np.meshgrid(r, c, indexing="ij")
        v00 = rr * gn + cc
        v10 = v00 + 1
        v01 = v00 + gn
        v11 = v01 + 1

        prims = []
        unique_layers = np.unique(dom_layer) if fallback_mat is None else [-1]
        for li in unique_layers:
            if li == -1:
                mask = np.ones((qn, qn), dtype=bool)
                mat_idx, tx, tz = fallback_mat, 10.0, 10.0
            else:
                info = layer_info[li] if li < len(layer_info) else None
                if info is None:
                    continue
                mat_idx, tx, tz = info
                mask = dom_layer == li
            if not np.any(mask):
                continue
            a00, a10, a01, a11 = v00[mask], v10[mask], v01[mask], v11[mask]
            tris = np.concatenate([
                np.stack([a00, a10, a01], axis=1),
                np.stack([a10, a11, a01], axis=1),
            ], axis=0).astype(np.uint32).ravel()

            uv_l = np.stack([(gx / tx).ravel(), (gz / tz).ravel()], axis=-1).astype(np.float32)
            u_bv = self.add_bv(uv_l.tobytes(), 34962)
            u_acc = self.add_acc(u_bv, 5126, len(uv_l), "VEC2")
            if len(pos_g) <= 65535:
                i_bv = self.add_bv(tris.astype(np.uint16).tobytes(), 34963)
                i_comp = 5123
            else:
                i_bv = self.add_bv(tris.astype(np.uint32).tobytes(), 34963)
                i_comp = 5125
            i_acc = self.add_acc(i_bv, i_comp, len(tris), "SCALAR")
            prims.append({
                "attributes": {"POSITION": p_acc, "NORMAL": n_acc, "TEXCOORD_0": u_acc},
                "indices": i_acc,
                "material": mat_idx,
            })
            self.total_tris += len(tris) // 3

        if not prims:
            return
        gmesh_idx = len(self.meshes)
        self.meshes.append({"name": name, "primitives": prims})
        M_gltf = unity_to_gltf_mat4(world_mat_unity)
        self.nodes.append({"mesh": gmesh_idx, "matrix": M_gltf.T.reshape(-1).tolist(), "name": name})

    def add_instance(self, mesh_pptr, mat_pptrs, world_mat_unity, node_name="", static_batch_info=None, record_bounds=False):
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

        if static_batch_info is not None and static_batch_info[1] > 0:
            first_sub, sub_cnt = static_batch_info
            sub_map = {si: idx_arr for si, idx_arr in submeshes}
            selected_subs = [(k, first_sub + k, sub_map[first_sub + k]) for k in range(sub_cnt) if (first_sub + k) in sub_map]
            if not selected_subs:
                return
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
                p_acc = self.add_acc(p_bv, 5126, len(p_sub), "VEC3", p_sub.min(0).tolist(), p_sub.max(0).tolist())
                n_acc = self.add_acc(n_bv, 5126, len(n_sub), "VEC3")
                u_acc = self.add_acc(u_bv, 5126, len(u_sub), "VEC2")
                i_acc = self.add_acc(i_bv, i_comp, len(inv), "SCALAR")
                prims.append({
                    "attributes": {"POSITION": p_acc, "NORMAL": n_acc, "TEXCOORD_0": u_acc},
                    "indices": i_acc,
                    "material": mat_idx,
                })
                self.total_tris += len(inv) // 3
                if record_bounds and len(self.spot_samples) < 5000:
                    self.spot_samples.append(p_sub.mean(0))
            if not prims:
                return
            gmesh_idx = len(self.meshes)
            self.meshes.append({"name": node_name or f"static_{gmesh_idx}", "primitives": prims})
            self.nodes.append({"mesh": gmesh_idx, "name": node_name or f"node_{len(self.nodes)}"})
            return

        resolved_mats = []
        for sub_i, _ in submeshes:
            mp = mat_pptrs[sub_i] if sub_i < len(mat_pptrs) else (mat_pptrs[-1] if mat_pptrs else None)
            resolved_mats.append(self.get_material(mp))
        if not any(rm is not None for rm in resolved_mats):
            return

        cache_key = (mesh_key, tuple(resolved_mats))
        if cache_key not in self._mesh_cache:
            p_bv = self.add_bv(pos.tobytes(), 34962)
            n_bv = self.add_bv(nrm.tobytes(), 34962)
            p_acc = self.add_acc(p_bv, 5126, len(pos), "VEC3", pos.min(0).tolist(), pos.max(0).tolist())
            n_acc = self.add_acc(n_bv, 5126, len(nrm), "VEC3")
            uv_accs = {}
            prims = []
            for (sub_i, idx_arr), rm in zip(submeshes, resolved_mats):
                if rm is None:
                    continue
                mat_idx, (sx, sy), (ox, oy) = rm
                uv_key = (round(sx, 5), round(sy, 5), round(ox, 5), round(oy, 5))
                if uv_key not in uv_accs:
                    u_arr = np.empty_like(uv)
                    u_arr[:, 0] = uv[:, 0] * sx + ox
                    u_arr[:, 1] = 1.0 - (uv[:, 1] * sy + oy)
                    u_bv = self.add_bv(u_arr.tobytes(), 34962)
                    uv_accs[uv_key] = self.add_acc(u_bv, 5126, len(u_arr), "VEC2")
                if len(pos) <= 65535:
                    i_bv = self.add_bv(idx_arr.astype(np.uint16).tobytes(), 34963)
                    i_comp = 5123
                else:
                    i_bv = self.add_bv(idx_arr.astype(np.uint32).tobytes(), 34963)
                    i_comp = 5125
                i_acc = self.add_acc(i_bv, i_comp, len(idx_arr), "SCALAR")
                prims.append({
                    "attributes": {"POSITION": p_acc, "NORMAL": n_acc, "TEXCOORD_0": uv_accs[uv_key]},
                    "indices": i_acc,
                    "material": mat_idx,
                })
                self.total_tris += len(idx_arr) // 3
            if not prims:
                return
            gmesh_idx = len(self.meshes)
            self.meshes.append({"name": node_name or f"mesh_{gmesh_idx}", "primitives": prims})
            self._mesh_cache[cache_key] = gmesh_idx
        else:
            gmesh_idx = self._mesh_cache[cache_key]

        M_gltf = unity_to_gltf_mat4(world_mat_unity)
        mat_col = M_gltf.T.reshape(-1).tolist()
        self.nodes.append({"mesh": gmesh_idx, "matrix": mat_col, "name": node_name or f"node_{len(self.nodes)}"})
        if record_bounds and len(self.spot_samples) < 5000:
            self.spot_samples.append(M_gltf[:3, 3])

    def write(self, out_path):
        while len(self.bin_buf) % 4:
            self.bin_buf.append(0)
        gltf = {
            "asset": {"version": "2.0", "generator": "uma3d eft_to_glb"},
            "extensionsUsed": ["EXT_texture_webp"],
            "extensionsRequired": ["EXT_texture_webp"],
            "scene": 0,
            "scenes": [{"nodes": list(range(len(self.nodes)))}],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "textures": self.textures,
            "images": self.images,
            "samplers": [{"wrapS": 10497, "wrapT": 10497}],
            "accessors": self.accessors,
            "bufferViews": self.buffer_views,
            "buffers": [{"byteLength": len(self.bin_buf)}],
        }
        js = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        js += b" " * (-len(js) % 4)
        os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
        tmp_path = out_path + ".tmp"
        with open(tmp_path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(self.bin_buf)))
            f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
            f.write(struct.pack("<II", len(self.bin_buf), 0x004E4942))
            f.write(self.bin_buf)
        os.replace(tmp_path, out_path)


def resolve_preset_levels(data_dir, preset_bundle):
    env_bs = UnityPy.load(os.path.join(data_dir, "globalgamemanagers"))
    scenes = [s for obj in env_bs.objects if obj.type.name == "BuildSettings" for s in obj.read().scenes]
    scene_to_lvl = {s.lower(): f"level{i}" for i, s in enumerate(scenes)}

    p = os.path.join(data_dir, "StreamingAssets", "Windows", "maps", preset_bundle)
    env = UnityPy.load(p)
    found = []
    for obj in env.objects:
        if obj.type.name != "MonoBehaviour":
            continue
        try:
            for rk in obj.read_typetree().get("_scenesResourceKeys", []):
                sp = rk.get("path", "")
                if sp and sp not in found:
                    found.append(sp)
        except Exception:
            pass
    out = []
    seen_lvls = set()
    for sp in found:
        lvl = scene_to_lvl.get(sp.lower())
        if not lvl or lvl in seen_lvls:
            continue
        bn = os.path.basename(sp).lower()
        if any(tok in bn for tok in SKIP_SCENE_SUBS):
            continue
        if os.path.exists(os.path.join(data_dir, lvl)):
            seen_lvls.add(lvl)
            out.append((lvl, sp))
    return out


def process_scene(data_dir, level_name, scene_path, builder, record_bounds=False):
    t0 = time.time()
    p0 = os.path.join(data_dir, level_name)
    env0 = UnityPy.load(p0)
    sf0 = list(env0.files.values())[0]
    files = [p0]
    seen = {level_name.lower()}
    queue = [os.path.basename(e.path) for e in sf0.externals]
    # Also load 1 level of externals of terrain sharedassets so TerrainLayers resolve
    is_terrain_scene = "terrain" in os.path.basename(scene_path).lower()
    while queue:
        bn = queue.pop(0)
        if bn.lower() in seen:
            continue
        full = os.path.join(data_dir, bn)
        if os.path.exists(full):
            seen.add(bn.lower())
            files.append(full)
            if is_terrain_scene and bn.lower().startswith("sharedassets"):
                try:
                    te = UnityPy.load(full)
                    tsf = list(te.files.values())[0]
                    for ee in tsf.externals:
                        ebn = os.path.basename(ee.path)
                        if ebn.lower() not in seen:
                            queue.append(ebn)
                except Exception:
                    pass

    env = UnityPy.load(*files)
    env_files_by_name = {os.path.basename(k).lower(): f for k, f in env.files.items()}
    sf = env_files_by_name[level_name.lower()]

    lod0_mrs = set()
    lod_other_mrs = set()
    for obj in sf.objects.values():
        if obj.type.name != "LODGroup":
            continue
        try:
            lg = obj.read()
            for li, lod in enumerate(getattr(lg, "m_LODs", None) or []):
                for r in getattr(lod, "renderers", None) or []:
                    rp = getattr(r, "renderer", r)
                    pid = getattr(rp, "path_id", 0)
                    if not pid:
                        continue
                    if li == 0:
                        lod0_mrs.add(pid)
                    else:
                        lod_other_mrs.add(pid)
        except Exception:
            pass
    skip_lod_mrs = lod_other_mrs - lod0_mrs

    transforms = {}
    gos = {}
    go_to_tr = {}
    go_to_mf = {}
    for pid, obj in sf.objects.items():
        tn = obj.type.name
        if tn == "Transform":
            tr = obj.read()
            transforms[pid] = tr
            if tr.m_GameObject.path_id:
                go_to_tr[tr.m_GameObject.path_id] = pid
        elif tn == "GameObject":
            gos[pid] = obj.read()
        elif tn == "MeshFilter":
            mf = obj.read()
            if mf.m_GameObject.path_id:
                go_to_mf[mf.m_GameObject.path_id] = mf

    world_cache = {}
    active_cache = {}

    def is_active_and_ok(tr_pid):
        if tr_pid in active_cache:
            return active_cache[tr_pid]
        tr = transforms.get(tr_pid)
        if tr is None:
            active_cache[tr_pid] = False
            return False
        go = gos.get(tr.m_GameObject.path_id)
        if go is None or not go.m_IsActive:
            active_cache[tr_pid] = False
            return False
        gn = (go.m_Name or "").lower()
        if any(tok in gn for tok in SKIP_GO_TOKENS):
            active_cache[tr_pid] = False
            return False
        parent_pid = tr.m_Father.path_id if tr.m_Father else 0
        ok = True if not parent_pid else is_active_and_ok(parent_pid)
        active_cache[tr_pid] = ok
        return ok

    def get_world_mat(tr_pid):
        if tr_pid in world_cache:
            return world_cache[tr_pid]
        tr = transforms[tr_pid]
        p = tr.m_LocalPosition
        r = tr.m_LocalRotation
        s = tr.m_LocalScale
        M = trs_mat4((p.x, p.y, p.z), (r.x, r.y, r.z, r.w), (s.x, s.y, s.z))
        parent_pid = tr.m_Father.path_id if tr.m_Father else 0
        if parent_pid and parent_pid in transforms:
            M = get_world_mat(parent_pid) @ M
        world_cache[tr_pid] = M
        return M

    added = 0
    terrains = 0
    for pid, obj in sf.objects.items():
        tn = obj.type.name
        if tn == "Terrain":
            try:
                t_tree = obj.read_typetree()
                if not t_tree.get("m_Enabled", 1):
                    continue
                go_pid = t_tree["m_GameObject"]["m_PathID"]
                tr_pid = go_to_tr.get(go_pid)
                if not tr_pid:
                    continue
                td_obj = resolve_pptr(sf, t_tree.get("m_TerrainData"), env_files_by_name)
                if td_obj is not None:
                    W = get_world_mat(tr_pid)
                    go_name = gos[go_pid].m_Name if go_pid in gos else f"terrain_{terrains}"
                    builder.add_terrain(td_obj, W, env_files_by_name, name=go_name)
                    terrains += 1
            except Exception:
                pass
            continue

        if tn != "MeshRenderer" or pid in skip_lod_mrs:
            continue
        mr = obj.read()
        if not mr.m_Enabled or getattr(mr, "m_CastShadows", 1) == 3:
            continue
        go_pid = mr.m_GameObject.path_id
        tr_pid = go_to_tr.get(go_pid)
        if not tr_pid or not is_active_and_ok(tr_pid):
            continue
        mf = go_to_mf.get(go_pid)
        if mf is None or not mf.m_Mesh.path_id:
            continue

        sbi = None
        sb = getattr(mr, "m_StaticBatchInfo", None)
        if sb is not None and getattr(sb, "subMeshCount", 0) > 0:
            sbi = (int(sb.firstSubMesh), int(sb.subMeshCount))

        W = get_world_mat(tr_pid)
        go_name = gos[go_pid].m_Name or ""
        builder.add_instance(mf.m_Mesh, mr.m_Materials, W, node_name=go_name, static_batch_info=sbi, record_bounds=record_bounds)
        added += 1

    print(f"  [{builder.name}] {level_name} ({os.path.basename(scene_path)}): {added} renderers, {terrains} terrains in {time.time() - t0:.1f}s", flush=True)
    del env, sf, env_files_by_name
    gc.collect()


def export_one(key):
    slug, display_name, preset = MAP_PRESETS[key]
    out_file = f"{slug}.glb"
    out_path = os.path.join(OUT_DIR, out_file)
    levels = resolve_preset_levels(DEFAULT_DATA_DIR, preset)
    print(f"=== Exporting EFT {display_name} ({len(levels)} scenes) -> {out_file} ===", flush=True)
    t0 = time.time()
    max_tex = 384 if key == "streets" else 512
    builder = GlbBuilder(slug, max_tex=max_tex)
    for idx_i, (lvl, spath) in enumerate(levels):
        is_bg = "background" in os.path.basename(spath).lower() or "terrain" in os.path.basename(spath).lower()
        process_scene(DEFAULT_DATA_DIR, lvl, spath, builder, record_bounds=(not is_bg))
    builder.write(out_path)
    sz_mb = os.path.getsize(out_path) / 1e6

    if builder.spot_samples:
        pts = np.array(builder.spot_samples, dtype=np.float64)
        cx = float(np.median(pts[:, 0]))
        cy = float(np.percentile(pts[:, 1], 25))
        cz = float(np.median(pts[:, 2]))
        spot = [round(cx, 2), round(cy, 2), round(cz, 2)]
    else:
        spot = [0.0, 2.0, 0.0]

    print(f"DONE {out_file}: {len(builder.nodes)} nodes, {len(builder.meshes)} unique meshes, "
          f"{builder.total_tris:,} unique tris, {len(builder.images)} textures, {sz_mb:.1f} MB "
          f"in {time.time() - t0:.1f}s spot={spot}", flush=True)

    return {
        "file": out_file,
        "name": display_name,
        "game": "Escape from Tarkov",
        "scale": 1,
        "source": f"F:/EFT/EscapeFromTarkov_Data ({preset}, {len(levels)} scenes)",
        "spot": spot,
    }


def save_index_entry(entry):
    index_path = os.path.join(OUT_DIR, "index.json")
    index = json.load(open(index_path, encoding="utf-8"))
    by_file = {e["file"]: e for e in index}
    order = [e["file"] for e in index]
    if entry["file"] not in by_file:
        order.append(entry["file"])
    by_file[entry["file"]] = entry
    new_index = [by_file[f] for f in order]
    with open(index_path, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join("  " + json.dumps(e, ensure_ascii=False) for e in new_index) + "\n]\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("maps", nargs="*")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--skip-existing", action="store_true")
    ap.add_argument("--workers", type=int, default=1)
    args = ap.parse_args()

    keys = list(MAP_PRESETS.keys()) if args.all else (args.maps or ["factory"])
    todo = []
    for k in keys:
        if k not in MAP_PRESETS:
            print(f"Unknown map: {k} (available: {list(MAP_PRESETS.keys())})")
            continue
        out_p = os.path.join(OUT_DIR, f"{MAP_PRESETS[k][0]}.glb")
        if args.skip_existing and os.path.exists(out_p):
            print(f"SKIP existing {out_p}")
            continue
        todo.append(k)

    if not todo:
        return

    t0 = time.time()
    ok = 0
    errs = []
    if args.workers <= 1 or len(todo) == 1:
        for k in todo:
            try:
                entry = export_one(k)
                save_index_entry(entry)
                ok += 1
            except Exception as e:
                errs.append((k, str(e)))
                print(f"ERROR {k}: {e}", flush=True)
    else:
        with ProcessPoolExecutor(max_workers=args.workers) as ex:
            futs = {ex.submit(export_one, k): k for k in todo}
            for fut in as_completed(futs):
                k = futs[fut]
                try:
                    entry = fut.result()
                    save_index_entry(entry)
                    ok += 1
                except Exception as e:
                    errs.append((k, str(e)))
                    print(f"ERROR {k}: {e}", flush=True)

    print(f"\nALL DONE: {ok}/{len(todo)} maps exported, {len(errs)} errs in {time.time() - t0:.1f}s", flush=True)
    for e in errs:
        print("  ERR:", e)


if __name__ == "__main__":
    main()
