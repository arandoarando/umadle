using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Numerics;
using System.Text;
using System.Text.Json.Nodes;
using ArchiveLib;
using PSO.PRS;
using SAModel;
using SplitTools;
using TextureLib;

namespace Sa1Export;

class Program
{
    const float SCALE = 0.1f; // SA1 units -> metres (Sonic ~10 units = 1.0 m)

    static int Main(string[] args)
    {
        if (args.Length < 4)
        {
            Console.WriteLine("Usage: Sa1Export <track3.bin> <iniDir> <outDir> <iniName:actIdx:outSlug> [...]");
            return 1;
        }
        string binPath = args[0];
        string iniDir = args[1];
        string outDir = args[2];
        Directory.CreateDirectory(outDir);

        var disc = new DreamcastIso(binPath);
        foreach (string spec in args.Skip(3))
        {
            var parts = spec.Split(':');
            string iniName = parts[0];
            int actIdx = int.Parse(parts[1]);
            string pvmName = parts[2];
            string slug = parts[3];
            try
            {
                ExportStage(disc, iniDir, iniName, actIdx, pvmName, Path.Combine(outDir, $"{slug}.glb"), slug);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"ERROR exporting {spec}: {ex}");
            }
        }
        return 0;
    }

    static void ExportStage(DreamcastIso disc, string iniDir, string iniName, int actIdx, string pvmName, string dst, string slug)
    {
        // Try 1004 subdir first (US v1.004) or base DC_SA1
        string iniPath = Path.Combine(iniDir, iniName);
        if (!File.Exists(iniPath)) throw new FileNotFoundException(iniPath);

        string dataFile = null;
        uint key = 0xC900000;
        bool compressed = true;
        var landtables = new List<(int addr, string fname)>();

        string curType = null, curFname = null;
        int curAddr = -1;
        void Flush()
        {
            if (curType == "landtable" && curAddr >= 0)
                landtables.Add((curAddr, curFname ?? ""));
            curType = null; curFname = null; curAddr = -1;
        }
        foreach (string rawLine in File.ReadLines(iniPath))
        {
            string line = rawLine.Trim();
            if (line.StartsWith("[")) { Flush(); continue; }
            int eq = line.IndexOf('=');
            if (eq < 0) continue;
            string k = line[..eq].Trim().ToLowerInvariant();
            string v = line[(eq + 1)..].Trim();
            if (k == "datafile") dataFile = v;
            else if (k == "key") key = uint.Parse(v, NumberStyles.HexNumber);
            else if (k == "compressed") compressed = bool.Parse(v);
            else if (k == "type") curType = v.ToLowerInvariant();
            else if (k == "address") int.TryParse(v, NumberStyles.HexNumber, null, out curAddr);
            else if (k == "filename") curFname = v;
        }
        Flush();

        if (actIdx >= landtables.Count) throw new Exception($"actIdx {actIdx} >= {landtables.Count} landtables in {iniName}");
        Console.WriteLine($"== SA1 {slug} ({dataFile} @ 0x{landtables[actIdx].addr:X}, key=0x{key:X})");

        byte[] raw = disc.ReadFile(dataFile) ?? disc.ReadFile(Path.ChangeExtension(dataFile, ".PRS"));
        if (raw == null) throw new Exception($"File not found on disc: {dataFile}");
        byte[] data = compressed ? PRS.Decompress(raw) : raw;

        var lt = new LandTable(data, landtables[actIdx].addr, key, LandTableFormat.SA1);
        Console.WriteLine($"  LandTable: {lt.COL.Count} COLs, texFile='{lt.TextureFileName}'");

        // Load PVM textures
        var bitmaps = new List<Bitmap>();
        string texSrc = !string.IsNullOrEmpty(pvmName) ? pvmName : lt.TextureFileName;
        if (!string.IsNullOrEmpty(texSrc))
        {
            byte[] pvmRaw = disc.ReadFile(texSrc)
                         ?? disc.ReadFile(texSrc + ".PRS")
                         ?? disc.ReadFile(texSrc + ".PVM");
            if (pvmRaw != null)
            {
                byte[] pvmBytes = (pvmRaw.Length >= 4 && Encoding.ASCII.GetString(pvmRaw, 0, 4) == "PVMH")
                    ? pvmRaw
                    : PRS.Decompress(pvmRaw);
                var puyo = new PuyoFile(pvmBytes);
                foreach (var ent in puyo.Entries)
                {
                    try
                    {
                        var bmp = ent.GetBitmap();
                        bitmaps.Add(bmp);
                    }
                    catch { bitmaps.Add(null); }
                }
            }
        }
        Console.WriteLine($"  decoded {bitmaps.Count(b => b != null)}/{bitmaps.Count} PVM textures");

        var glb = new GlbBuilder(slug);
        var texCache = new Dictionary<(int tid, bool alpha), int>();
        var matCache = new Dictionary<(int tid, bool alpha, bool unlit, uint color), int>();

        int GetTex(int tid, bool alpha)
        {
            if (tid < 0 || tid >= bitmaps.Count || bitmaps[tid] == null) return -1;
            var ck = (tid, alpha);
            if (texCache.TryGetValue(ck, out int ti)) return ti;
            var bmp = bitmaps[tid];
            using var ms = new MemoryStream();
            string mime;
            if (alpha)
            {
                bmp.Save(ms, ImageFormat.Png);
                mime = "image/png";
            }
            else
            {
                bmp.Save(ms, ImageFormat.Jpeg);
                mime = "image/jpeg";
            }
            ti = glb.AddImage(ms.ToArray(), mime, $"sa1_tex_{tid}");
            texCache[ck] = ti;
            return ti;
        }

        int GetMat(NJS_MATERIAL m)
        {
            int tid = m.UseTexture ? m.TextureID : -1;
            bool alpha = m.UseAlpha;
            bool unlit = m.IgnoreLighting;
            uint col = (uint)m.DiffuseColor.ToArgb();
            var ck = (tid, alpha, unlit, col);
            if (matCache.TryGetValue(ck, out int mi)) return mi;
            int ti = tid >= 0 ? GetTex(tid, alpha) : -1;
            float[] factor = { m.DiffuseColor.R / 255f, m.DiffuseColor.G / 255f, m.DiffuseColor.B / 255f, 1f };
            mi = glb.AddMaterial($"mat_{tid}", ti, alpha, true, unlit, ti >= 0 ? null : factor);
            matCache[ck] = mi;
            return mi;
        }

        int emittedCols = 0;
        var pts = new List<Vector3>();

        void EmitObject(NJS_OBJECT obj, Matrix4x4 parentMat, string prefix)
        {
            if (obj == null) return;
            var local = BuildSaMatrix(obj.Position, obj.Rotation, obj.Scale);
            var world = local * parentMat;

            if (obj.Attach is BasicAttach ba && ba.Vertex != null && ba.Mesh != null)
            {
                var prims = new List<JsonObject>();
                foreach (var mesh in ba.Mesh)
                {
                    if (mesh.Poly == null || mesh.Poly.Count == 0) continue;
                    var mat = (mesh.MaterialID >= 0 && mesh.MaterialID < ba.Material.Count) ? ba.Material[mesh.MaterialID] : null;
                    int matIdx = mat != null ? GetMat(mat) : glb.AddMaterial("default", -1, false, true, false, null);

                    var posList = new List<float>();
                    var nrmList = new List<float>();
                    var uvList = new List<float>();
                    var idxList = new List<int>();

                    int uvCursor = 0;
                    void AddVert(int vi, int uvIdx)
                    {
                        var v = ba.Vertex[vi];
                        var wp = Vector3.Transform(new Vector3(v.X, v.Y, v.Z), world) * SCALE;
                        posList.Add(wp.X); posList.Add(wp.Y); posList.Add(wp.Z);
                        pts.Add(wp);

                        Vector3 n = Vector3.UnitY;
                        if (ba.Normal != null && vi < ba.Normal.Length)
                        {
                            var bn = ba.Normal[vi];
                            n = Vector3.TransformNormal(new Vector3(bn.X, bn.Y, bn.Z), world);
                            float nl = n.Length();
                            if (nl > 1e-6f) n /= nl; else n = Vector3.UnitY;
                        }
                        nrmList.Add(n.X); nrmList.Add(n.Y); nrmList.Add(n.Z);

                        if (mesh.UV != null && uvIdx < mesh.UV.Length)
                        {
                            uvList.Add((float)mesh.UV[uvIdx].U); uvList.Add((float)mesh.UV[uvIdx].V);
                        }
                        else { uvList.Add(0); uvList.Add(0); }
                    }

                    foreach (var poly in mesh.Poly)
                    {
                        var inds = poly.Indexes;
                        if (inds == null || inds.Length < 3) { uvCursor += inds?.Length ?? 0; continue; }
                        int baseV = posList.Count / 3;
                        for (int k = 0; k < inds.Length; k++)
                            AddVert(inds[k], uvCursor + k);
                        uvCursor += inds.Length;

                        if (poly is Triangle)
                        {
                            idxList.Add(baseV); idxList.Add(baseV + 1); idxList.Add(baseV + 2);
                        }
                        else if (poly is Quad)
                        {
                            idxList.Add(baseV); idxList.Add(baseV + 1); idxList.Add(baseV + 2);
                            idxList.Add(baseV + 1); idxList.Add(baseV + 3); idxList.Add(baseV + 2);
                        }
                        else if (poly is Strip st)
                        {
                            bool rev = st.Reversed;
                            for (int k = 0; k + 2 < inds.Length; k++)
                            {
                                if (rev)
                                {
                                    idxList.Add(baseV + k); idxList.Add(baseV + k + 2); idxList.Add(baseV + k + 1);
                                }
                                else
                                {
                                    idxList.Add(baseV + k); idxList.Add(baseV + k + 1); idxList.Add(baseV + k + 2);
                                }
                                rev = !rev;
                            }
                        }
                    }

                    if (idxList.Count >= 3)
                        prims.Add(glb.AddPrimitive(posList.ToArray(), nrmList.ToArray(), uvList.ToArray(), idxList.ToArray(), matIdx));
                }
                if (prims.Count > 0)
                    glb.AddNode(prefix, glb.AddMesh(prefix, prims));
            }

            if (obj.Children != null)
            {
                for (int c = 0; c < obj.Children.Count; c++)
                    EmitObject(obj.Children[c], world, $"{prefix}_c{c}");
            }
        }

        for (int i = 0; i < lt.COL.Count; i++)
        {
            var col = lt.COL[i];
            // Only visible geometry (skip collision-only invisible volumes! 0x80000000 = SurfaceFlags.Visible)
            if ((col.Flags & 0x80000000) == 0) continue;
            if (col.Model == null) continue;
            EmitObject(col.Model, Matrix4x4.Identity, $"col_{i}");
            emittedCols++;
        }

        glb.Write(dst);
        float[] spot = { 0, 0, 0 };
        if (pts.Count > 0)
        {
            var xs = pts.Select(p => p.X).OrderBy(v => v).ToArray();
            var ys = pts.Select(p => p.Y).OrderBy(v => v).ToArray();
            var zs = pts.Select(p => p.Z).OrderBy(v => v).ToArray();
            int m = xs.Length / 2;
            spot = new[] { xs[m], ys[m], zs[m] };
        }
        Console.WriteLine($"  wrote {dst} ({new System.IO.FileInfo(dst).Length / 1e6:F1} MB): {emittedCols} visible COLs, {glb.MeshCount} meshes, {glb.ImageCount} imgs, spot=[{spot[0]:F2}, {spot[1]:F2}, {spot[2]:F2}]");
    }

    static Matrix4x4 BuildSaMatrix(Vertex pos, Rotation rot, Vertex scl)
    {
        // SA1 BAMS angles: 65536 = 2*PI, Ninja rotation order: Z then Y then X (row-vector: S * Rz * Ry * Rx * T)
        float k = (MathF.PI * 2f) / 65536f;
        var m = Matrix4x4.CreateScale(scl.X, scl.Y, scl.Z)
              * Matrix4x4.CreateRotationZ(rot.Z * k)
              * Matrix4x4.CreateRotationY(rot.Y * k)
              * Matrix4x4.CreateRotationX(rot.X * k)
              * Matrix4x4.CreateTranslation(pos.X, pos.Y, pos.Z);
        return m;
    }
}

class DreamcastIso
{
    readonly string _binPath;
    readonly Dictionary<string, (uint lba, uint size)> _files = new(StringComparer.OrdinalIgnoreCase);

    public DreamcastIso(string binPath)
    {
        _binPath = binPath;
        using var fs = File.OpenRead(binPath);
        byte[] pvd = ReadSector(fs, 16);
        uint rlba = BitConverter.ToUInt32(pvd, 158);
        uint rsize = BitConverter.ToUInt32(pvd, 166);
        ScanDir(fs, rlba, rsize);
        Console.WriteLine($"DreamcastIso: indexed {_files.Count} files");
    }

    static byte[] ReadSector(FileStream fs, long relSector)
    {
        byte[] sec = new byte[2352];
        fs.Seek(relSector * 2352, SeekOrigin.Begin);
        fs.ReadExactly(sec, 0, 2352);
        byte[] data = new byte[2048];
        Buffer.BlockCopy(sec, 16, data, 0, 2048);
        return data;
    }

    byte[] ReadExtent(FileStream fs, uint lba, uint size)
    {
        int nsec = (int)((size + 2047) / 2048);
        byte[] buf = new byte[nsec * 2048];
        for (int i = 0; i < nsec; i++)
        {
            byte[] s = ReadSector(fs, (long)lba - 45000 + i);
            Buffer.BlockCopy(s, 0, buf, i * 2048, 2048);
        }
        byte[] outb = new byte[size];
        Buffer.BlockCopy(buf, 0, outb, 0, (int)size);
        return outb;
    }

    void ScanDir(FileStream fs, uint lba, uint size)
    {
        byte[] raw = ReadExtent(fs, lba, size);
        int pos = 0;
        while (pos < raw.Length)
        {
            int rl = raw[pos];
            if (rl == 0) { pos = ((pos / 2048) + 1) * 2048; continue; }
            int nlen = raw[pos + 32];
            string nm = Encoding.Latin1.GetString(raw, pos + 33, nlen).Split(';')[0];
            if (nm != "\0" && nm != "\x01")
            {
                uint elba = BitConverter.ToUInt32(raw, pos + 2);
                uint esize = BitConverter.ToUInt32(raw, pos + 10);
                bool isDir = (raw[pos + 25] & 2) != 0;
                if (isDir) ScanDir(fs, elba, esize);
                else _files[nm] = (elba, esize);
            }
            pos += rl;
        }
    }

    public byte[] ReadFile(string name)
    {
        if (!_files.TryGetValue(name, out var e)) return null;
        using var fs = File.OpenRead(_binPath);
        return ReadExtent(fs, e.lba, e.size);
    }
}

class GlbBuilder
{
    readonly MemoryStream _bin = new();
    readonly JsonArray _nodes = new();
    readonly JsonArray _rootChildren = new();
    readonly JsonArray _meshes = new();
    readonly JsonArray _materials = new();
    readonly JsonArray _textures = new();
    readonly JsonArray _images = new();
    readonly JsonArray _accessors = new();
    readonly JsonArray _bufferViews = new();
    bool _usedUnlit;

    public int MeshCount => _meshes.Count;
    public int ImageCount => _images.Count;

    public GlbBuilder(string rootName)
    {
        _nodes.Add(new JsonObject { ["name"] = rootName, ["children"] = _rootChildren });
    }

    int AddView(byte[] data, int? target = null)
    {
        while (_bin.Length % 4 != 0) _bin.WriteByte(0);
        int off = (int)_bin.Length;
        _bin.Write(data, 0, data.Length);
        var bv = new JsonObject { ["buffer"] = 0, ["byteOffset"] = off, ["byteLength"] = data.Length };
        if (target.HasValue) bv["target"] = target.Value;
        _bufferViews.Add(bv);
        return _bufferViews.Count - 1;
    }

    int AddFloatAccessor(float[] arr, string type, int comps, int target, bool minMax = false)
    {
        byte[] bytes = new byte[arr.Length * 4];
        Buffer.BlockCopy(arr, 0, bytes, 0, bytes.Length);
        int bv = AddView(bytes, target);
        int count = arr.Length / comps;
        var acc = new JsonObject { ["bufferView"] = bv, ["componentType"] = 5126, ["count"] = count, ["type"] = type };
        if (minMax && count > 0)
        {
            float[] mn = new float[comps], mx = new float[comps];
            Array.Fill(mn, float.PositiveInfinity); Array.Fill(mx, float.NegativeInfinity);
            for (int i = 0; i < count; i++)
                for (int c = 0; c < comps; c++)
                {
                    float v = arr[i * comps + c];
                    if (v < mn[c]) mn[c] = v;
                    if (v > mx[c]) mx[c] = v;
                }
            var jmn = new JsonArray(); var jmx = new JsonArray();
            for (int c = 0; c < comps; c++) { jmn.Add(mn[c]); jmx.Add(mx[c]); }
            acc["min"] = jmn; acc["max"] = jmx;
        }
        _accessors.Add(acc);
        return _accessors.Count - 1;
    }

    int AddIndexAccessor(int[] indices)
    {
        int maxV = 0;
        for (int i = 0; i < indices.Length; i++) if (indices[i] > maxV) maxV = indices[i];
        int bv, ct;
        if (maxV < 65536)
        {
            ushort[] u16 = new ushort[indices.Length];
            for (int i = 0; i < indices.Length; i++) u16[i] = (ushort)indices[i];
            byte[] bytes = new byte[u16.Length * 2];
            Buffer.BlockCopy(u16, 0, bytes, 0, bytes.Length);
            bv = AddView(bytes, 34963); ct = 5123;
        }
        else
        {
            byte[] bytes = new byte[indices.Length * 4];
            Buffer.BlockCopy(indices, 0, bytes, 0, bytes.Length);
            bv = AddView(bytes, 34963); ct = 5125;
        }
        _accessors.Add(new JsonObject { ["bufferView"] = bv, ["componentType"] = ct, ["count"] = indices.Length, ["type"] = "SCALAR" });
        return _accessors.Count - 1;
    }

    public int AddImage(byte[] imgBytes, string mimeType, string name)
    {
        int bv = AddView(imgBytes);
        _images.Add(new JsonObject { ["bufferView"] = bv, ["mimeType"] = mimeType, ["name"] = name });
        _textures.Add(new JsonObject { ["source"] = _images.Count - 1, ["sampler"] = 0 });
        return _textures.Count - 1;
    }

    public int AddMaterial(string name, int texIdx, bool alphaMask, bool doubleSided, bool unlit, float[] factor)
    {
        var pbr = new JsonObject { ["metallicFactor"] = 0, ["roughnessFactor"] = 1 };
        if (texIdx >= 0) pbr["baseColorTexture"] = new JsonObject { ["index"] = texIdx };
        if (factor != null) pbr["baseColorFactor"] = new JsonArray(factor[0], factor[1], factor[2], factor[3]);
        var mat = new JsonObject { ["name"] = name, ["pbrMetallicRoughness"] = pbr };
        if (alphaMask) { mat["alphaMode"] = "MASK"; mat["alphaCutoff"] = 0.5; }
        if (doubleSided) mat["doubleSided"] = true;
        if (unlit) { mat["extensions"] = new JsonObject { ["KHR_materials_unlit"] = new JsonObject() }; _usedUnlit = true; }
        _materials.Add(mat);
        return _materials.Count - 1;
    }

    public JsonObject AddPrimitive(float[] pos, float[] nrm, float[] uv, int[] indices, int matIdx)
    {
        var attrs = new JsonObject
        {
            ["POSITION"] = AddFloatAccessor(pos, "VEC3", 3, 34962, true),
            ["NORMAL"] = AddFloatAccessor(nrm, "VEC3", 3, 34962, false),
            ["TEXCOORD_0"] = AddFloatAccessor(uv, "VEC2", 2, 34962, false),
        };
        return new JsonObject { ["attributes"] = attrs, ["indices"] = AddIndexAccessor(indices), ["material"] = matIdx };
    }

    public int AddMesh(string name, List<JsonObject> prims)
    {
        var pa = new JsonArray();
        foreach (var p in prims) pa.Add(p);
        _meshes.Add(new JsonObject { ["name"] = name, ["primitives"] = pa });
        return _meshes.Count - 1;
    }

    public void AddNode(string name, int meshIdx)
    {
        _nodes.Add(new JsonObject { ["name"] = name, ["mesh"] = meshIdx });
        _rootChildren.Add(_nodes.Count - 1);
    }

    public void Write(string path)
    {
        while (_bin.Length % 4 != 0) _bin.WriteByte(0);
        var root = new JsonObject
        {
            ["asset"] = new JsonObject { ["version"] = "2.0", ["generator"] = "uma3d Sa1Export" },
            ["scene"] = 0,
            ["scenes"] = new JsonArray(new JsonObject { ["nodes"] = new JsonArray(0) }),
            ["nodes"] = _nodes,
            ["meshes"] = _meshes,
            ["materials"] = _materials,
            ["textures"] = _textures,
            ["images"] = _images,
            ["samplers"] = new JsonArray(new JsonObject { ["wrapS"] = 10497, ["wrapT"] = 10497 }),
            ["accessors"] = _accessors,
            ["bufferViews"] = _bufferViews,
            ["buffers"] = new JsonArray(new JsonObject { ["byteLength"] = (int)_bin.Length })
        };
        if (_usedUnlit) root["extensionsUsed"] = new JsonArray("KHR_materials_unlit");
        byte[] jsonBytes = Encoding.UTF8.GetBytes(root.ToJsonString());
        int jsonPad = (4 - (jsonBytes.Length % 4)) % 4;
        int jsonLen = jsonBytes.Length + jsonPad;
        int binLen = (int)_bin.Length;
        using var fs = File.Create(path);
        using var bw = new BinaryWriter(fs);
        bw.Write(0x46546C67u); bw.Write(2u); bw.Write((uint)(12 + 8 + jsonLen + 8 + binLen));
        bw.Write((uint)jsonLen); bw.Write(0x4E4F534Au); bw.Write(jsonBytes);
        for (int i = 0; i < jsonPad; i++) bw.Write((byte)0x20);
        bw.Write((uint)binLen); bw.Write(0x004E4942u);
        _bin.Position = 0; _bin.CopyTo(fs);
    }
}
