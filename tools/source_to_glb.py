"""Turn a Source (VBSP v19-21) or GoldSrc (v30) map into one .glb the stage placer can load.

    python tools/source_to_glb.py <map.bsp> <out.glb> [asset roots...]
    python tools/source_to_glb.py --library      # every Source/GoldSrc map under Maps/, into site/placer-models/

Source maps take the world brushes, displacements, visible brush entities and static/dynamic props
(.mdl/.vvd/.dx90.vtx), with each material's $basetexture (.vtf) looked up in the BSP's own pak and
then in the asset roots (the noclip "*.files" folders under Maps/Shaders/<game>/Shared). Faces in the
3D skybox (the area holding sky_camera), sky, nodraw and tool faces are left out. GoldSrc maps take the
world and visible brush entities, with textures from the BSP or the game's .wad files.

Units become metres at 16 units = 1 foot (0.01905 m/unit, Valve's scale for architecture), with
Source's Z up turned into glTF's Y up. No lightmaps: the placer lights the model itself.
"""
import io, json, lzma, math, os, re, struct, sys, urllib.request, zipfile
from collections import Counter, defaultdict
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UNIT = 0.01905
MAX_TEX = 512
# Source (x, y, z), Z up -> glTF (x, z, -y), Y up: a proper rotation, so windings keep their sense.
C = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], np.float64)

BRUSH_CLASSES = {"func_brush", "func_wall", "func_door", "func_door_rotating", "func_breakable", "func_breakable_surf",
                 "func_illusionary", "func_lod", "func_movelinear", "func_rotating", "func_tracktrain", "func_physbox",
                 "func_button", "func_rot_button", "func_wall_toggle", "func_monitor", "func_pushable", "func_train",
                 "func_water", "func_conveyor", "func_plat", "func_platrot", "func_reflective_glass"}
PROP_CLASSES = {"prop_dynamic", "prop_dynamic_override", "prop_physics", "prop_physics_multiplayer",
                "prop_physics_override", "prop_door_rotating", "prop_static", "prop_dynamic_ornament"}
GOLDSRC_SKIP = ("sky", "aaatrigger", "clip", "origin", "null", "bevel", "hint", "skip", "black_hidden")


def to_gltf(p):
    p = np.asarray(p, np.float64)
    return (p @ C.T) * UNIT


def lzma_maybe(data):
    """Source's LZMA lump wrapper ('LZMA', size, packed size, 5 props) -> raw bytes; anything else as is."""
    if data[:4] != b"LZMA": return data
    size, packed = struct.unpack_from("<II", data, 4)
    alone = data[12:17] + struct.pack("<Q", size) + data[17:17 + packed]
    return lzma.decompress(alone, format=lzma.FORMAT_ALONE)[:size]


def parse_entities(text):
    ents = []
    for block in re.findall(r"\{(.*?)\}", text, re.S):
        e = {}
        for k, v in re.findall(r'"([^"]*)"\s*"([^"]*)"', block):
            e.setdefault(k.lower(), v)
        ents.append(e)
    return ents


def vec(s, n=3):
    try:
        v = [float(x) for x in s.split()[:n]]
        return v if len(v) == n else [0.0] * n
    except Exception:
        return [0.0] * n


def angle_matrix(pitch, yaw, roll):
    sp, cp = math.sin(math.radians(pitch)), math.cos(math.radians(pitch))
    sy, cy = math.sin(math.radians(yaw)), math.cos(math.radians(yaw))
    sr, cr = math.sin(math.radians(roll)), math.cos(math.radians(roll))
    return np.array([[cp * cy, sr * sp * cy - cr * sy, cr * sp * cy + sr * sy],
                     [cp * sy, sr * sp * sy + cr * cy, cr * sp * sy - sr * cy],
                     [-sp, sr * cp, cr * cp]])


def node_matrix(origin, angles, scale=1.0):
    """A glTF node matrix (column-major) for a Source placement, applied to vertices already in glTF axes."""
    m = np.eye(4)
    m[:3, :3] = C @ angle_matrix(*angles) @ C.T * scale
    m[:3, 3] = to_gltf(origin)
    return [float(x) for x in m.T.ravel()]


# ---------------------------------------------------------------- glTF writer
class GLB:
    def __init__(self, name):
        self.bin = bytearray()
        self.j = {"asset": {"version": "2.0", "generator": "uma3d source_to_glb"}, "scene": 0, "scenes": [{"nodes": [0]}],
                  "nodes": [{"name": name, "children": []}], "meshes": [], "materials": [], "textures": [], "images": [],
                  "samplers": [{"wrapS": 10497, "wrapT": 10497}], "accessors": [], "bufferViews": [], "buffers": [{}]}

    def view(self, data, target=None):
        while len(self.bin) % 4: self.bin.append(0)
        v = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target: v["target"] = target
        self.bin += data
        self.j["bufferViews"].append(v)
        return len(self.j["bufferViews"]) - 1

    def accessor(self, arr, kind, target, minmax=False):
        ct = {np.float32: 5126, np.uint16: 5123, np.uint32: 5125}[arr.dtype.type]
        a = {"bufferView": self.view(arr.tobytes(), target), "componentType": ct, "count": len(arr), "type": kind}
        if minmax: a["min"], a["max"] = arr.min(0).tolist(), arr.max(0).tolist()
        self.j["accessors"].append(a)
        return len(self.j["accessors"]) - 1

    def primitive(self, pos, nrm, uv, tris, material, color=None):
        """pos/nrm in glTF axes (metres), tris counter-clockwise; color: optional RGBA 0..1 (baked shading)."""
        it = np.uint16 if len(pos) < 65536 else np.uint32
        attrs = {"POSITION": self.accessor(np.ascontiguousarray(pos, np.float32), "VEC3", 34962, True),
                 "TEXCOORD_0": self.accessor(np.ascontiguousarray(uv, np.float32), "VEC2", 34962)}
        if nrm is not None: attrs["NORMAL"] = self.accessor(np.ascontiguousarray(nrm, np.float32), "VEC3", 34962)
        if color is not None: attrs["COLOR_0"] = self.accessor(np.ascontiguousarray(color, np.float32), "VEC4", 34962)
        return {"attributes": attrs, "indices": self.accessor(np.ascontiguousarray(tris, it).ravel(), "SCALAR", 34963),
                "material": material}

    def add_mesh(self, name, prims):
        self.j["meshes"].append({"name": name, "primitives": prims})
        return len(self.j["meshes"]) - 1

    def add_node(self, node):
        self.j["nodes"].append(node)
        self.j["nodes"][0]["children"].append(len(self.j["nodes"]) - 1)

    def image(self, im, name, alpha, wrap=None):
        """wrap: (s, t) as GL wrap modes (33071 clamp, 10497 repeat, 33648 mirrored); default repeat."""
        sampler = 0
        if wrap and tuple(wrap) != (10497, 10497):
            want = {"wrapS": wrap[0], "wrapT": wrap[1]}
            if want not in self.j["samplers"]: self.j["samplers"].append(want)
            sampler = self.j["samplers"].index(want)
        if max(im.size) > MAX_TEX:
            s = MAX_TEX / max(im.size)
            im = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)
        buf = io.BytesIO()
        if alpha: im.convert("RGBA").save(buf, "PNG", optimize=True); mime = "image/png"
        else: im.convert("RGB").save(buf, "JPEG", quality=82); mime = "image/jpeg"
        self.j["images"].append({"bufferView": self.view(buf.getvalue()), "mimeType": mime, "name": name})
        self.j["textures"].append({"source": len(self.j["images"]) - 1, "sampler": sampler})
        return len(self.j["textures"]) - 1

    def write(self, path):
        while len(self.bin) % 4: self.bin.append(0)
        self.j["buffers"][0]["byteLength"] = len(self.bin)
        for k in ("textures", "images", "materials", "meshes"):
            if not self.j[k]: del self.j[k]
        js = json.dumps(self.j, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(self.bin)))
            f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
            f.write(struct.pack("<II", len(self.bin), 0x004E4942))
            f.write(self.bin)  # not concatenated: that copied the whole (GB-sized) binary chunk


# ---------------------------------------------------------------- geometry helpers
def orient(pos_src, tris, normal_src):
    """Flip triangles whose winding disagrees with the given per-triangle normals (Source axes)."""
    a, b, c = pos_src[tris[:, 0]], pos_src[tris[:, 1]], pos_src[tris[:, 2]]
    flip = (np.cross(b - a, c - a) * normal_src).sum(1) < 0
    tris = tris.copy()
    tris[flip] = tris[flip][:, ::-1]
    return tris


def smooth_normals(pos, tris):
    n = np.zeros_like(pos)
    a, b, c = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
    fn = np.cross(b - a, c - a)
    for k in range(3): np.add.at(n, tris[:, k], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)


class Batch:
    """Triangles gathered per material, in Source axes."""
    def __init__(self):
        self.pos, self.nrm, self.uv, self.tris, self.n = [], [], [], [], 0

    def add(self, pos, nrm, uv, tris):
        self.pos.append(pos); self.nrm.append(nrm); self.uv.append(uv); self.tris.append(tris + self.n)
        self.n += len(pos)

    def arrays(self):
        return (np.concatenate(self.pos), np.concatenate(self.nrm), np.concatenate(self.uv), np.concatenate(self.tris))


# ---------------------------------------------------------------- Source assets
class Assets:
    """Looks files up by their game path: the BSP's pak first, then each root's files (first root wins)."""
    def __init__(self, pak_bytes, roots):
        self.pak = {}
        if pak_bytes:
            try:
                z = zipfile.ZipFile(io.BytesIO(pak_bytes))
                self.zip = z
                for n in z.namelist(): self.pak[n.lower().replace("\\", "/")] = n
            except Exception as e:
                print("  pak unreadable:", e)
        self.files = {}
        self.vpk = {}  # path -> (preload bytes, ranges folder, offset, length)
        for r in roots:
            if r.lower().endswith("_dir.vpk"):
                self.read_vpk(r)
                continue
            for dp, _, fs in os.walk(r):
                rel = os.path.relpath(dp, r).replace("\\", "/").lower()
                for f in fs:
                    key = (f.lower() if rel == "." else rel + "/" + f.lower())
                    self.files.setdefault(key, os.path.join(dp, f))

    def read_vpk(self, dir_path):
        """A VPK directory whose archive bytes were saved as <archive>_NNN.vpk.ranges/<start>-<end>.bin pieces."""
        d = open(dir_path, "rb").read()
        sig, ver, tree = struct.unpack_from("<III", d, 0)
        if sig != 0x55AA1234: return
        o = 12 if ver == 1 else 28
        data_start = o + tree
        stem = dir_path[:-len("_dir.vpk")]
        def cstr():
            nonlocal o
            e = d.index(b"\0", o); s = d[o:e].decode("latin-1"); o = e + 1
            return s
        while True:
            ext = cstr()
            if not ext: break
            while True:
                folder = cstr()
                if not folder: break
                while True:
                    name = cstr()
                    if not name: break
                    crc, pre, arch, off, ln, term = struct.unpack_from("<IHHIIH", d, o)
                    o += 18
                    preload = d[o:o + pre]; o += pre
                    key = ((folder.strip() + "/") if folder.strip() else "") + name + "." + ext
                    if arch == 0x7FFF: src = (dir_path, data_start + off)
                    elif os.path.isfile(f"{stem}_{arch:03d}.vpk"): src = (f"{stem}_{arch:03d}.vpk", off)
                    else: src = (f"{stem}_{arch:03d}.vpk.ranges", off)
                    self.vpk.setdefault(key.lower(), (preload, src[0], src[1], ln))
        self.ranges = getattr(self, "ranges", {})

    def range_read(self, folder, off, ln):
        if folder.endswith(".vpk"):
            with open(folder, "rb") as f: f.seek(off); return f.read(ln)
        if folder not in self.ranges:
            rs = []
            if os.path.isdir(folder):
                for fn in os.listdir(folder):
                    m = re.match(r"(\d+)-(\d+)\.bin$", fn)
                    if m: rs.append((int(m[1]), int(m[2]), os.path.join(folder, fn)))
            self.ranges[folder] = sorted(rs)
        for s, e, fn in self.ranges[folder]:
            if s <= off and off + ln - 1 <= e:
                with open(fn, "rb") as f: f.seek(off - s); return f.read(ln)
        # Fetch missing VPK byte range from noclip.website if this is a cached Shared/<Game>/... path
        norm = folder.replace("\\", "/")
        m_shared = re.search(r"/Shared/(.+)\.ranges$", norm)
        if m_shared:
            end = off + ln - 1
            url = "https://z.noclip.website/" + m_shared.group(1)
            try:
                req = urllib.request.Request(url, headers={"Range": f"bytes={off}-{end}", "User-Agent": "uma3d"})
                data = urllib.request.urlopen(req, timeout=30).read()
                os.makedirs(folder, exist_ok=True)
                fn = os.path.join(folder, f"{off}-{end}.bin")
                with open(fn, "wb") as f:
                    f.write(data)
                self.ranges[folder].append((off, end, fn))
                return data
            except Exception:
                pass
        return None

    def get(self, path):
        path = path.lower().replace("\\", "/").lstrip("/")
        path = re.sub(r"/+", "/", path)
        if path in self.pak:
            try: return self.zip.read(self.pak[path])
            except Exception: pass
        if path in self.files:
            with open(self.files[path], "rb") as f: return f.read()
        if path in self.vpk:
            pre, folder, off, ln = self.vpk[path]
            if not ln: return pre
            body = self.range_read(folder, off, ln)
            if body is not None: return pre + body
        return None


def kv_parse(text):
    """Valve KeyValues -> nested dicts (lower-case keys; later duplicates ignored)."""
    toks = re.findall(r'"([^"]*)"|(\{)|(\})|([^\s{}"]+)', re.sub(r"//[^\n]*", "", text))
    pos = 0

    def block():
        nonlocal pos
        d = {}
        while pos < len(toks):
            q, op, cl, bare = toks[pos]
            if cl: pos += 1; return d
            key = (q if q or not (op or bare) else bare).lower() if not op else ""
            pos += 1
            if pos >= len(toks): break
            q2, op2, cl2, bare2 = toks[pos]
            if op2:
                pos += 1
                d.setdefault(key, block())
            elif cl2:
                continue
            else:
                pos += 1
                d.setdefault(key, q2 if q2 or not bare2 else bare2)
        return d

    top = block()
    if not top: return "", {}
    shader = next(iter(top))
    return shader.lower(), top[shader] if isinstance(top[shader], dict) else {}


def decode_vtf(data):
    """The largest mip of a .vtf's first frame/face as a PIL image, or None."""
    if not data or data[:4] != b"VTF\0": return None
    major, minor, hsize = struct.unpack_from("<III", data, 4)
    w, h, flags, frames, first = struct.unpack_from("<HHIHH", data, 16)
    fmt, mips, lfmt, lw, lh = struct.unpack_from("<iBiBB", data, 52)
    depth = struct.unpack_from("<H", data, 63)[0] if minor >= 2 else 1
    depth = max(depth, 1)
    faces = 6 if flags & 0x4000 else 1
    if faces == 6 and minor < 5 and first == 0xFFFF: faces = 7
    bpp = {0: 4, 1: 4, 2: 3, 3: 3, 4: 2, 5: 1, 6: 2, 8: 1, 11: 4, 12: 4, 16: 4, 17: 2, 18: 2, 19: 2, 24: 8, 25: 8}
    def size(fm, mw, mh):
        if fm in (13, 20): return max(1, (mw + 3) // 4) * max(1, (mh + 3) // 4) * 8
        if fm in (14, 15): return max(1, (mw + 3) // 4) * max(1, (mh + 3) // 4) * 16
        return mw * mh * bpp.get(fm, 4)
    if minor >= 3:
        count = struct.unpack_from("<I", data, 68)[0]
        start = None
        for i in range(count):
            tag, fl, off = struct.unpack_from("<3sBI", data, 80 + i * 8)
            if tag == b"\x30\0\0": start = off
        if start is None: return None
    else:
        start = hsize + (size(lfmt, lw, lh) if lfmt != -1 and lw else 0)
    skip = sum(size(fmt, max(1, w >> m), max(1, h >> m)) * frames * faces * max(1, depth >> m) for m in range(1, mips))
    raw = data[start + skip:start + skip + size(fmt, w, h)]
    try:
        if fmt in (13, 20): return Image.frombytes("RGBA", (w, h), raw, "bcn", 1)
        if fmt == 14: return Image.frombytes("RGBA", (w, h), raw, "bcn", 2)
        if fmt == 15: return Image.frombytes("RGBA", (w, h), raw, "bcn", 3)
        if fmt == 0: return Image.frombytes("RGBA", (w, h), raw)
        if fmt == 1: return Image.frombytes("RGBA", (w, h), raw, "raw", "ABGR")
        if fmt == 2: return Image.frombytes("RGB", (w, h), raw)
        if fmt == 3: return Image.frombytes("RGB", (w, h), raw, "raw", "BGR")
        if fmt == 12: return Image.frombytes("RGBA", (w, h), raw, "raw", "BGRA")
        if fmt in (11, 16): return Image.frombytes("RGB", (w, h), raw, "raw", "BGRX")
        if fmt == 4: return Image.frombytes("RGB", (w, h), raw, "raw", "BGR;16")
        if fmt == 5: return Image.frombytes("L", (w, h), raw)
        if fmt == 6: return Image.frombytes("LA", (w, h), raw)
        if fmt == 24:
            a = np.frombuffer(raw, np.float16).reshape(h, w, 4).astype(np.float32)
            return Image.fromarray((np.clip(a[..., :3], 0, 1) ** (1 / 2.2) * 255).astype(np.uint8))
    except Exception as e:
        print("  vtf decode:", e)
    return None


class SourceMaterials:
    def __init__(self, glb, assets):
        self.g, self.a = glb, assets
        self.cache, self.vmts = {}, {}
        self.missing = Counter()

    def vmt(self, name):
        name = name.lower().replace("\\", "/")
        if name.endswith(".vmt"): name = name[:-4]
        if name in self.vmts: return self.vmts[name]
        data = self.a.get("materials/" + name + ".vmt")
        res = None
        if data is not None:
            shader, kv = kv_parse(data.decode("latin-1"))
            if shader == "patch" and "include" in kv:
                inc = kv["include"].lower().replace("\\", "/")
                if inc.startswith("materials/"): inc = inc[10:]
                base = self.vmt(inc)
                if base:
                    shader, merged = base[0], dict(base[1])
                    for blk in ("insert", "replace"):
                        if isinstance(kv.get(blk), dict): merged.update(kv[blk])
                    kv = merged
            res = (shader, kv)
        self.vmts[name] = res
        return res

    def skip(self, name):
        n = name.lower().replace("\\", "/")
        if n.startswith("tools/") and "toolsblack" not in n: return True
        v = self.vmt(n)
        return bool(v and v[0] in ("sky",))

    def get(self, name, fallback=(0.5, 0.5, 0.5)):
        """A glTF material index for a Source material name, or None to leave its faces out."""
        name = name.lower().replace("\\", "/")
        if name in self.cache: return self.cache[name]
        if self.skip(name):
            self.cache[name] = None
            return None
        v = self.vmt(name)
        shader, kv = v if v else ("", {})
        mat = {"name": name, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        if shader == "water":
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.12, 0.25, 0.3, 0.75]
            mat["alphaMode"] = "BLEND"
            mat["doubleSided"] = True
        else:
            alpha = "MASK" if kv.get("$alphatest") == "1" else "BLEND" if kv.get("$translucent") == "1" else None
            base = kv.get("$basetexture")
            tex = None
            if base:
                im = decode_vtf(self.a.get("materials/" + base.lower().replace("\\", "/").removesuffix(".vtf") + ".vtf"))
                if im is not None:
                    has_alpha = bool(alpha) and im.mode in ("RGBA", "LA")
                    tex = self.g.image(im, base, has_alpha)
                    if not has_alpha: alpha = None
                else:
                    self.missing[base] += 1
            else:
                self.missing[name] += 1
            if tex is not None: mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": tex}
            else:
                alpha = None
                mat["pbrMetallicRoughness"]["baseColorFactor"] = [*[float(min(1, float(c) ** (1 / 2.2))) for c in fallback], 1]
            if alpha == "MASK": mat["alphaMode"], mat["alphaCutoff"] = "MASK", 0.5
            elif alpha == "BLEND": mat["alphaMode"] = "BLEND"
            if kv.get("$nocull") == "1" or alpha: mat["doubleSided"] = True
        self.g.j["materials"].append(mat)
        self.cache[name] = len(self.g.j["materials"]) - 1
        return self.cache[name]


# ---------------------------------------------------------------- models (.mdl/.vvd/.vtx)
def read_model(assets, path):
    """[(material name, pos, nrm, uv, tris)] for LOD 0, body 0, Source axes; or None."""
    base = path.lower().replace("\\", "/").removesuffix(".mdl")
    mdl, vvd = assets.get(base + ".mdl"), assets.get(base + ".vvd")
    vtx = assets.get(base + ".dx90.vtx") or assets.get(base + ".vtx") or assets.get(base + ".dx80.vtx")
    if not (mdl and vvd and vtx) or mdl[:4] != b"IDST": return None
    I = lambda b, o: struct.unpack_from("<i", b, o)[0]
    cstr = lambda b, o: b[o:b.index(b"\0", o)].decode("latin-1")
    ntex, texi, ncd, cdi = I(mdl, 204), I(mdl, 208), I(mdl, 212), I(mdl, 216)
    nskinref = I(mdl, 220)
    skini, nbody, bodyi = I(mdl, 228), I(mdl, 232), I(mdl, 236)
    texnames = [cstr(mdl, texi + i * 64 + I(mdl, texi + i * 64)) for i in range(ntex)]
    cddirs = [cstr(mdl, I(mdl, cdi + i * 4)).replace("\\", "/") for i in range(ncd)]
    skin = [struct.unpack_from("<h", mdl, skini + i * 2)[0] for i in range(nskinref)]

    def mat_name(ref):
        t = skin[ref] if ref < len(skin) else ref
        tn = texnames[t] if t < len(texnames) else ""
        for d in cddirs:
            full = (d.strip("/") + "/" + tn).lower().replace("\\", "/").lstrip("/")
            if assets.get("materials/" + full + ".vmt") is not None: return full
        return ((cddirs[0].strip("/") + "/") if cddirs else "") + tn

    # .vvd: LOD 0 vertices, with fixups.
    nlods, = struct.unpack_from("<i", vvd, 12)
    nlodv = struct.unpack_from("<8i", vvd, 16)
    nfix, fixi, vdata = struct.unpack_from("<iii", vvd, 48)
    allv = np.frombuffer(vvd, np.float32, count=(len(vvd) - vdata) // 4 // 12 * 12, offset=vdata).reshape(-1, 12)
    if nfix:
        idx = []
        for i in range(nfix):
            lod, src, n = struct.unpack_from("<iii", vvd, fixi + i * 12)
            if lod >= 0: idx.extend(range(src, src + n))
        verts = allv[idx]
    else:
        verts = allv[:nlodv[0]]
    vpos, vnrm, vuv = verts[:, 4:7].astype(np.float64), verts[:, 7:10].astype(np.float64), verts[:, 10:12]

    # .vtx: body parts > models > LOD 0 > meshes > strip groups.
    nbp, bpo = I(vtx, 28), I(vtx, 32)
    out = []
    for sg_size in (25, 33):
        out, ok = [], True
        try:
            for b in range(min(nbody, nbp)):
                mb = bodyi + b * 16
                nmodels, modeli = I(mdl, mb + 4), I(mdl, mb + 12)
                xb = bpo + b * 8
                xm = xb + I(vtx, xb + 4)
                if nmodels == 0: continue
                mm = mb + modeli  # model 0
                nmesh, meshi, vstart = I(mdl, mm + 72), I(mdl, mm + 76), I(mdl, mm + 84) // 48
                xl = xm + I(vtx, xm + 4)  # LOD 0
                xmesh = xl + I(vtx, xl + 4)
                for k in range(min(nmesh, I(vtx, xl))):
                    me = mm + meshi + k * 116
                    material, voff = I(mdl, me), I(mdl, me + 12)
                    xh = xmesh + k * 9
                    nsg, sgo = I(vtx, xh), I(vtx, xh + 4)
                    for s in range(nsg):
                        sg = xh + sgo + s * sg_size
                        nv, vo, ni, io_ = struct.unpack_from("<iiii", vtx, sg)
                        if nv <= 0 or ni <= 0: continue
                        sv = np.frombuffer(vtx, np.dtype([("w", "u1", 3), ("nb", "u1"), ("orig", "<u2"), ("b", "i1", 3)]),
                                           count=nv, offset=sg + vo)
                        ind = np.frombuffer(vtx, np.uint16, count=ni, offset=sg + io_).astype(np.int64)
                        if ind.max() >= nv or len(ind) % 3: raise ValueError
                        gi = vstart + voff + sv["orig"].astype(np.int64)
                        if gi.max() >= len(vpos): raise ValueError
                        out.append((mat_name(material), vpos[gi], vnrm[gi], vuv[gi], ind.reshape(-1, 3)))
        except (ValueError, struct.error, IndexError):
            ok = False
        if ok: break
    if not out: return None
    # Windings: whatever agrees with the vertex normals.
    fixed = []
    for name, p, n, uv, t in out:
        fn = n[t].sum(1)
        fixed.append((name, p, n, uv, orient(p, t, fn)))
    return fixed


# ---------------------------------------------------------------- Source BSP
def convert_vbsp(data, dst, roots):
    ver = struct.unpack_from("<i", data, 4)[0]
    def lump(i):
        ofs, ln, lv, cc = struct.unpack_from("<iiii", data, 8 + i * 16)
        return lzma_maybe(data[ofs:ofs + ln])

    ents = parse_entities(lump(0).decode("latin-1", "replace"))
    planes = np.frombuffer(lump(1), np.dtype([("n", "<f4", 3), ("d", "<f4"), ("t", "<i4")]))
    texdata = np.frombuffer(lump(2), np.dtype([("refl", "<f4", 3), ("name", "<i4"), ("w", "<i4"), ("h", "<i4"), ("vw", "<i4"), ("vh", "<i4")]))
    verts = np.frombuffer(lump(3), "<f4").reshape(-1, 3).astype(np.float64)
    texinfo = np.frombuffer(lump(6), np.dtype([("s", "<f4", 4), ("t", "<f4", 4), ("l", "<f4", 8), ("flags", "<i4"), ("td", "<i4")]))
    faces = np.frombuffer(lump(7), np.dtype([("plane", "<u2"), ("side", "u1"), ("onnode", "u1"), ("fe", "<i4"), ("ne", "<i2"),
                                             ("ti", "<i2"), ("disp", "<i2"), ("fog", "<i2"), ("styles", "u1", 4), ("light", "<i4"),
                                             ("area", "<f4"), ("lm", "<i4", 4), ("orig", "<i4"), ("np", "<u2"), ("fp", "<u2"), ("sg", "<u4")]))
    edges = np.frombuffer(lump(12), "<u2").reshape(-1, 2)
    surfedges = np.frombuffer(lump(13), "<i4")
    models = np.frombuffer(lump(14), np.dtype([("mins", "<f4", 3), ("maxs", "<f4", 3), ("origin", "<f4", 3), ("head", "<i4"), ("ff", "<i4"), ("nf", "<i4")]))
    nodes = np.frombuffer(lump(5), np.dtype([("plane", "<i4"), ("ch", "<i4", 2), ("mins", "<i2", 3), ("maxs", "<i2", 3), ("ff", "<u2"), ("nf", "<u2"), ("area", "<i2"), ("pad", "<i2")]))
    leaf_raw = lump(10)
    leaf_size = 32 if ver >= 20 or len(leaf_raw) % 56 else 56
    leaf_area = np.frombuffer(leaf_raw, "<i2").reshape(-1, leaf_size // 2)[:, 3] & 0x1FF
    dispinfo = lump(26)
    dispverts = np.frombuffer(lump(33), "<f4").reshape(-1, 5)
    strdata, strtab = lump(43), np.frombuffer(lump(44), "<i4")
    texname = lambda td: strdata[strtab[td]:strdata.index(b"\0", strtab[td])].decode("latin-1")

    def leaf_at(p):
        n = models[0]["head"]
        while n >= 0:
            pl = planes[nodes[n]["plane"]]
            n = nodes[n]["ch"][0 if np.dot(pl["n"], p) - pl["d"] >= 0 else 1]
        return -1 - n

    sky = next((e for e in ents if e.get("classname") == "sky_camera"), None)
    sky_area = int(leaf_area[leaf_at(np.array(vec(sky.get("origin", ""))))]) if sky else None
    in_sky = (lambda p: int(leaf_area[leaf_at(p)]) == sky_area) if sky_area else (lambda p: False)

    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    assets = Assets(lump(40), roots)
    mats = SourceMaterials(g, assets)
    skipped = Counter()

    def brush_faces(model_i, batches):
        m = models[model_i]
        for fi in range(m["ff"], m["ff"] + m["nf"]):
            f = faces[fi]
            if f["ti"] < 0: continue
            ti = texinfo[f["ti"]]
            if ti["flags"] & (0x2 | 0x4 | 0x40 | 0x80 | 0x100 | 0x200): continue  # sky, sky2d, trigger, nodraw, hint, skip
            td = texdata[ti["td"]]
            name = texname(ti["td"])
            mi = mats.get(name, tuple(td["refl"]))
            if mi is None: continue
            se = surfedges[f["fe"]:f["fe"] + f["ne"]]
            idx = np.where(se >= 0, edges[np.abs(se), 0], edges[np.abs(se), 1])
            poly = verts[idx]
            pl = planes[f["plane"]]
            normal = pl["n"].astype(np.float64) * (-1 if f["side"] else 1)
            if model_i == 0 and in_sky(poly.mean(0) + normal * 2):
                skipped["skybox"] += 1
                continue
            if f["disp"] >= 0:
                pos, tris = displacement(int(f["disp"]), poly)
                if pos is None: continue
                if model_i == 0 and in_sky(pos[:, :3].mean(0) + normal * 2):
                    skipped["skybox"] += 1
                    continue
                base = pos[:, 3:]; pos = pos[:, :3]
                tris = orient(pos, tris, np.tile(normal, (len(tris), 1)))
                nrm = smooth_normals(pos, tris)
                uvsrc = base
            else:
                if len(poly) < 3: continue
                tris = np.array([[0, i, i + 1] for i in range(1, len(poly) - 1)])
                tris = orient(poly, tris, np.tile(normal, (len(tris), 1)))
                pos, nrm, uvsrc = poly, np.tile(normal, (len(poly), 1)), poly
            s, t = ti["s"].astype(np.float64), ti["t"].astype(np.float64)
            uv = np.stack([(uvsrc @ s[:3] + s[3]) / max(td["w"], 1), (uvsrc @ t[:3] + t[3]) / max(td["h"], 1)], 1)
            batches[mi].add(pos, nrm, uv, tris)

    def displacement(di, poly):
        if len(poly) != 4: return None, None
        start = np.array(struct.unpack_from("<3f", dispinfo, di * 176))
        vstart, _, power = struct.unpack_from("<iii", dispinfo, di * 176 + 12)
        k = int(np.argmin(np.linalg.norm(poly - start, axis=1)))
        p = np.roll(poly, -k, axis=0)
        n = (1 << power) + 1
        out = np.zeros((n * n, 6))
        for y in range(n):
            ty = y / (n - 1)
            left, right = p[0] + (p[1] - p[0]) * ty, p[3] + (p[2] - p[3]) * ty
            for x in range(n):
                b = left + (right - left) * (x / (n - 1))
                dv = dispverts[vstart + y * n + x]
                out[y * n + x, :3] = b + dv[:3] * dv[3]
                out[y * n + x, 3:] = b
        tris = []
        for y in range(n - 1):
            for x in range(n - 1):
                a, b, c, d = y * n + x, y * n + x + 1, (y + 1) * n + x, (y + 1) * n + x + 1
                tris += [[a, c, b], [b, c, d]] if (x + y) % 2 == 0 else [[a, c, d], [a, d, b]]
        return out, np.array(tris)

    def emit(batches, name, node_extra=None):
        prims = []
        for mi, b in batches.items():
            pos, nrm, uv, tris = b.arrays()
            # big batches split so no primitive needs more than 65k vertices for older viewers? uint32 is fine.
            prims.append(g.primitive(to_gltf(pos), nrm @ C.T, uv, tris, mi))
        if not prims: return
        node = {"name": name, "mesh": g.add_mesh(name, prims)}
        if node_extra: node.update(node_extra)
        g.add_node(node)

    # World, one mesh per material so the placer's clear-zone list names them.
    world = defaultdict(Batch)
    brush_faces(0, world)
    for mi, b in world.items():
        emit({mi: b}, g.j["materials"][mi]["name"].split("/")[-1])
    # Brush entities.
    nbrush = 0
    for e in ents:
        if e.get("classname") not in BRUSH_CLASSES or not e.get("model", "").startswith("*"): continue
        if e.get("rendermode") in ("10",) or (e.get("rendermode") not in (None, "0") and e.get("renderamt") == "0"): continue
        mi = int(e["model"][1:])
        if mi >= len(models): continue
        b = defaultdict(Batch)
        brush_faces(mi, b)
        emit(b, f'{e["classname"]} {e.get("targetname", "")}'.strip(),
             {"matrix": node_matrix(vec(e.get("origin", "")), vec(e.get("angles", "")))})
        nbrush += 1

    # Props: static (game lump) and entity props.
    placements = []  # (model path, origin, angles, scale, skin)
    gl = lump(35)
    ngl = struct.unpack_from("<i", gl, 0)[0] if gl else 0
    for i in range(ngl):
        gid, gflags, gver, gofs, glen = struct.unpack_from("<iHHii", gl, 4 + i * 16)
        if gid != 0x73707270: continue  # 'sprp'
        sp = lzma_maybe(data[gofs:gofs + glen])
        o = 0
        nnames = struct.unpack_from("<i", sp, o)[0]; o += 4
        names = [sp[o + j * 128:o + j * 128 + 128].split(b"\0")[0].decode("latin-1") for j in range(nnames)]; o += 128 * nnames
        nleaf = struct.unpack_from("<i", sp, o)[0]; o += 4 + 2 * nleaf
        nprops = struct.unpack_from("<i", sp, o)[0]; o += 4
        if not nprops: continue
        stride = (len(sp) - o) // nprops
        for j in range(nprops):
            p = o + j * stride
            origin = struct.unpack_from("<3f", sp, p)
            angles = struct.unpack_from("<3f", sp, p + 12)
            ptype = struct.unpack_from("<H", sp, p + 24)[0]
            skin = struct.unpack_from("<i", sp, p + 32)[0]
            scale = struct.unpack_from("<f", sp, p + 76)[0] if gver >= 11 and stride >= 80 else 1.0
            if not (0.01 < scale < 100): scale = 1.0
            if ptype < len(names): placements.append((names[ptype], origin, angles, scale, skin))
    for e in ents:
        if e.get("classname") in PROP_CLASSES and e.get("model", "").lower().endswith(".mdl"):
            if e.get("rendermode") == "10" or e.get("disableshadows") == "x": continue
            placements.append((e["model"], tuple(vec(e.get("origin", ""))), tuple(vec(e.get("angles", ""))),
                               float(e.get("modelscale", 1) or 1), int(e.get("skin", 0) or 0)))

    prop_meshes, missing_models, placed = {}, Counter(), 0
    for path, origin, angles, scale, skin in placements:
        if in_sky(np.array(origin) + [0, 0, 4]):
            skipped["skybox prop"] += 1
            continue
        key = path.lower()
        if key not in prop_meshes:
            parts = read_model(assets, path)
            prims = []
            for mname, p, n, uv, t in parts or []:
                mi = mats.get(mname)
                if mi is None: continue
                prims.append(g.primitive(to_gltf(p), n @ C.T, uv, t, mi))
            prop_meshes[key] = g.add_mesh(path.split("/")[-1], prims) if prims else None
            if parts is None: missing_models[path] += 1
        if prop_meshes[key] is None: continue
        g.add_node({"name": path.split("/")[-1].removesuffix(".mdl"), "mesh": prop_meshes[key],
                    "matrix": node_matrix(origin, angles, scale)})
        placed += 1

    g.write(dst)
    tris = sum(g.j["accessors"][p["indices"]]["count"] // 3 for m in g.j.get("meshes", []) for p in m["primitives"])
    print(f"{dst}: VBSP v{ver}, {len(world)} world materials, {nbrush} brush entities, {placed} props "
          f"({len(prop_meshes)} models), {tris:,} triangles (unique), {len(g.j.get('images', []))} textures, "
          f"{os.path.getsize(dst) / 1e6:.1f} MB")
    if skipped: print("  left out:", dict(skipped))
    if missing_models: print(f"  {len(missing_models)} models not found, e.g.", list(missing_models)[:5])
    if mats.missing: print(f"  {len(mats.missing)} textures not found, e.g.", list(mats.missing)[:5])
    return spawn_point(ents)


def spawn_point(ents):
    """A player start, in placer (three.js / glTF) axes, for the library's first-visit spot."""
    for cls in ("info_player_start", "info_player_teamspawn", "info_player_counterterrorist", "info_player_terrorist",
                "info_player_deathmatch"):
        e = next((e for e in ents if e.get("classname") == cls and "origin" in e), None)
        if e: return [round(float(x), 2) for x in to_gltf(vec(e["origin"]))]
    return None


# ---------------------------------------------------------------- GoldSrc BSP v30
def read_miptex(b, o, wads_pal=None):
    name = b[o:o + 16].split(b"\0")[0].decode("latin-1")
    w, h = struct.unpack_from("<II", b, o + 16)
    offs = struct.unpack_from("<4I", b, o + 24)
    if offs[0] == 0: return name, w, h, None
    px = np.frombuffer(b, np.uint8, count=w * h, offset=o + offs[0])
    pal_o = o + offs[3] + (w // 8) * (h // 8) + 2
    pal = np.frombuffer(b, np.uint8, count=768, offset=pal_o).reshape(256, 3)
    rgb = pal[px].reshape(h, w, 3)
    if name.startswith("{"):
        a = np.where(px.reshape(h, w) == 255, 0, 255).astype(np.uint8)
        return name, w, h, Image.fromarray(np.dstack([rgb, a]), "RGBA")
    return name, w, h, Image.fromarray(rgb, "RGB")


def convert_goldsrc(data, dst, roots):
    L = [struct.unpack_from("<ii", data, 4 + i * 8) for i in range(15)]
    lump = lambda i: data[L[i][0]:L[i][0] + L[i][1]]
    ents = parse_entities(lump(0).decode("latin-1", "replace"))
    planes = np.frombuffer(lump(1), np.dtype([("n", "<f4", 3), ("d", "<f4"), ("t", "<i4")]))
    texl = lump(2)
    verts = np.frombuffer(lump(3), "<f4").reshape(-1, 3).astype(np.float64)
    texinfo = np.frombuffer(lump(6), np.dtype([("s", "<f4", 4), ("t", "<f4", 4), ("mip", "<i4"), ("flags", "<i4")]))
    faces = np.frombuffer(lump(7), np.dtype([("plane", "<u2"), ("side", "<u2"), ("fe", "<i4"), ("ne", "<u2"), ("ti", "<u2"), ("st", "u1", 4), ("light", "<i4")]))
    edges = np.frombuffer(lump(12), "<u2").reshape(-1, 2)
    surfedges = np.frombuffer(lump(13), "<i4")
    models = np.frombuffer(lump(14), np.dtype([("mins", "<f4", 3), ("maxs", "<f4", 3), ("origin", "<f4", 3), ("head", "<i4", 4), ("vl", "<i4"), ("ff", "<i4"), ("nf", "<i4")]))

    # Textures: in the BSP, else in any .wad under the roots.
    wad = {}
    for r in roots:
        for dp, _, fs in os.walk(r):
            for fn in fs:
                if not fn.lower().endswith(".wad"): continue
                w = open(os.path.join(dp, fn), "rb").read()
                if w[:4] not in (b"WAD3", b"WAD2"): continue
                n, ofs = struct.unpack_from("<ii", w, 4)
                for i in range(n):
                    fpos, dsize, size, typ, comp = struct.unpack_from("<iiiBB", w, ofs + i * 32)
                    nm = w[ofs + i * 32 + 16:ofs + i * 32 + 32].split(b"\0")[0].decode("latin-1").lower()
                    if typ == 0x43 and not comp: wad.setdefault(nm, (w, fpos))
    nmip = struct.unpack_from("<i", texl, 0)[0]
    mips = []
    for i in range(nmip):
        o = struct.unpack_from("<i", texl, 4 + i * 4)[0]
        if o < 0: mips.append(("", 1, 1, None)); continue
        name, w, h, im = read_miptex(texl, o)
        if im is None and name.lower() in wad:
            wb, wo = wad[name.lower()]
            _, _, _, im = read_miptex(wb, wo)
        mips.append((name, w, h, im))

    g = GLB(os.path.splitext(os.path.basename(dst))[0])
    matidx, missing = {}, Counter()

    def material(i):
        if i in matidx: return matidx[i]
        name, w, h, im = mips[i]
        ln = name.lower()
        if not name or any(ln.startswith(s) for s in GOLDSRC_SKIP):
            matidx[i] = None
            return None
        mat = {"name": name, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
        if im is not None:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": g.image(im, name, im.mode == "RGBA")}
            if im.mode == "RGBA": mat["alphaMode"], mat["alphaCutoff"], mat["doubleSided"] = "MASK", 0.5, True
        else:
            missing[name] += 1
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [0.6, 0.6, 0.6, 1]
        if ln.startswith(("!", "*")) or "water" in ln:
            mat["alphaMode"] = "BLEND"; mat["doubleSided"] = True
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [1, 1, 1, 0.7]
        g.j["materials"].append(mat)
        matidx[i] = len(g.j["materials"]) - 1
        return matidx[i]

    def brush(mi_model, batches, offset=np.zeros(3)):
        m = models[mi_model]
        for fi in range(m["ff"], m["ff"] + m["nf"]):
            f = faces[fi]
            ti = texinfo[f["ti"]]
            mi = material(ti["mip"])
            if mi is None: continue
            se = surfedges[f["fe"]:f["fe"] + f["ne"]]
            poly = verts[np.where(se >= 0, edges[np.abs(se), 0], edges[np.abs(se), 1])]
            if len(poly) < 3: continue
            normal = planes[f["plane"]]["n"].astype(np.float64) * (-1 if f["side"] else 1)
            tris = orient(poly, np.array([[0, i, i + 1] for i in range(1, len(poly) - 1)]), normal[None])
            _, w, h, _ = mips[ti["mip"]]
            s, t = ti["s"].astype(np.float64), ti["t"].astype(np.float64)
            uv = np.stack([(poly @ s[:3] + s[3]) / max(w, 1), (poly @ t[:3] + t[3]) / max(h, 1)], 1)
            batches[mi].add(poly - offset, np.tile(normal, (len(poly), 1)), uv, tris)

    def emit(batches, name, extra=None):
        prims = []
        for mi, b in batches.items():
            pos, nrm, uv, tris = b.arrays()
            prims.append(g.primitive(to_gltf(pos), nrm @ C.T, uv, tris, mi))
        if prims:
            node = {"name": name, "mesh": g.add_mesh(name, prims)}
            if extra: node.update(extra)
            g.add_node(node)

    world = defaultdict(Batch)
    brush(0, world)
    for mi, b in world.items(): emit({mi: b}, g.j["materials"][mi]["name"])
    nbrush = 0
    for e in ents:
        if e.get("classname") not in BRUSH_CLASSES or not e.get("model", "").startswith("*"): continue
        if e.get("rendermode") not in (None, "0", "4") and e.get("renderamt", "255") == "0": continue
        b = defaultdict(Batch)
        brush(int(e["model"][1:]), b)  # GoldSrc brush models are already in world space
        emit(b, f'{e["classname"]} {e.get("targetname", "")}'.strip())
        nbrush += 1
    g.write(dst)
    tris = sum(g.j["accessors"][p["indices"]]["count"] // 3 for m in g.j.get("meshes", []) for p in m["primitives"])
    print(f"{dst}: GoldSrc v30, {len(world)} world textures, {nbrush} brush entities, {tris:,} triangles, "
          f"{len(g.j.get('images', []))} textures, {os.path.getsize(dst) / 1e6:.1f} MB")
    if missing: print(f"  {len(missing)} textures not found, e.g.", list(missing)[:8])
    return spawn_point(ents)


def convert(bsp, dst, roots):
    data = open(bsp, "rb").read()
    if data[:4] == b"VBSP": return convert_vbsp(data, dst, roots)
    if struct.unpack_from("<i", data, 0)[0] in (29, 30): return convert_goldsrc(data, dst, roots)
    raise SystemExit(f"{bsp}: not a Source or GoldSrc map")


# ---------------------------------------------------------------- the placer library
def library():
    """Every .bsp under Maps/<game>/<map>/ into site/placer-models/<slug>.glb, listed in its index.json."""
    maps_dir = os.path.join(ROOT, "Maps")
    out_dir = os.path.join(ROOT, "site", "placer-models")
    index_path = os.path.join(out_dir, "index.json")
    index = json.load(open(index_path, encoding="utf-8"))
    for game in sorted(os.listdir(maps_dir)):
        gdir = os.path.join(maps_dir, game)
        if not os.path.isdir(gdir) or game == "Shaders": continue
        for mp in sorted(os.listdir(gdir)):
            bsps = [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(gdir, mp)) for f in fs if f.lower().endswith(".bsp")]
            if not bsps: continue
            shared = os.path.join(maps_dir, "Shaders", game, "Shared")
            roots = []
            for dp, ds, fs in os.walk(shared):
                roots += [os.path.join(dp, d) for d in ds if d.endswith(".files")]
                roots += [os.path.join(dp, f) for f in fs if f.endswith("_dir.vpk")]
            # The game's own files before the base game's (tf before hl2).
            roots.sort(key=lambda r: ("/hl2/" in r.replace("\\", "/") or "\\hl2\\" in r, r))
            if not roots: roots = [shared]
            slug = re.sub(r"[^a-z0-9]+", "-", mp.lower()).strip("-")
            file = slug + ".glb"
            print(f"== {game} / {mp}")
            spot = convert(bsps[0], os.path.join(out_dir, file), roots)
            entry = {"file": file, "name": mp, "game": game, "scale": 1,
                     "source": os.path.relpath(bsps[0], ROOT).replace("\\", "/") + ", spot = a player start"}
            if spot: entry["spot"] = spot
            index = [e for e in index if e["file"] != file] + [entry]
    with open(index_path, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join("  " + json.dumps(e, ensure_ascii=False) for e in index) + "\n]\n")


if __name__ == "__main__":
    if sys.argv[1:] == ["--library"]: library()
    else: convert(sys.argv[1], sys.argv[2], sys.argv[3:])


def index_add(file, name, game, source, spot=None, scale=1):
    """Add or replace one entry in site/placer-models/index.json."""
    path = os.path.join(ROOT, "site", "placer-models", "index.json")
    index = json.load(open(path, encoding="utf-8"))
    entry = {"file": file, "name": name, "game": game, "scale": scale, "source": source}
    if spot: entry["spot"] = spot
    index = [e for e in index if e["file"] != file] + [entry]
    with open(path, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join("  " + json.dumps(e, ensure_ascii=False) for e in index) + "\n]\n")


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")
