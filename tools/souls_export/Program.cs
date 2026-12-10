using System.Numerics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using BCnEncoder.Decoder;
using BCnEncoder.ImageSharp;
using Org.BouncyCastle.Crypto;
using Org.BouncyCastle.Crypto.Engines;
using Org.BouncyCastle.OpenSsl;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Formats.Jpeg;
using SixLabors.ImageSharp.Formats.Png;
using SixLabors.ImageSharp.PixelFormats;
using SixLabors.ImageSharp.Processing;
using SoulsFormats;

namespace SoulsExport;

class Program
{
    const int MAX_TEX = 1024;

    static int Main(string[] args)
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        if (args.Length < 4)
        {
            Console.WriteLine("Usage: SoulsExport <ds2|ds3> <gameDir> <outDir> <mapId1> [mapId2 ...]");
            return 1;
        }
        string mode = args[0].ToLowerInvariant();
        string gameDir = args[1];
        string outDir = args[2];
        var mapIds = args.Skip(3).ToArray();
        Directory.CreateDirectory(outDir);

        var vfs = new SoulsVfs(mode, gameDir);
        foreach (string mapId in mapIds)
        {
            string dst = Path.Combine(outDir, $"{mode}-{mapId}.glb");
            try
            {
                if (mode == "ds2") ExportDs2(vfs, mapId, dst);
                else if (mode == "ds3") ExportDs3(vfs, mapId, dst);
                else throw new Exception($"Unknown mode: {mode}");
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"ERROR exporting {mode} {mapId}: {ex}");
            }
        }
        return 0;
    }

    static string TexKey(string path)
    {
        if (string.IsNullOrEmpty(path)) return "";
        string s = path.Replace('\\', '/');
        int sl = s.LastIndexOf('/');
        if (sl >= 0) s = s[(sl + 1)..];
        int dot = s.LastIndexOf('.');
        if (dot >= 0) s = s[..dot];
        return s.ToLowerInvariant();
    }

    static float[] EulerQuat(Vector3 rotDeg)
    {
        // FromSoft MSB rotation (degrees, X then Z then Y) as [x, y, z, w], then mirror X -> [qx, -qy, -qz, qw]
        static Quaternion Axis(float deg, int axis)
        {
            float h = deg * (MathF.PI / 180f) * 0.5f;
            float s = MathF.Sin(h), c = MathF.Cos(h);
            return axis switch { 0 => new Quaternion(s, 0, 0, c), 1 => new Quaternion(0, s, 0, c), _ => new Quaternion(0, 0, s, c) };
        }
        var q = Axis(rotDeg.Y, 1) * (Axis(rotDeg.Z, 2) * Axis(rotDeg.X, 0));
        return new[] { q.X, -q.Y, -q.Z, q.W };
    }

    static void LoadTpfDict(byte[] tpfBytes, Dictionary<string, byte[]> dds)
    {
        if (tpfBytes == null) return;
        try
        {
            var tpf = TPF.Read(tpfBytes);
            foreach (var tex in tpf.Textures)
            {
                string key = TexKey(tex.Name);
                if (!string.IsNullOrEmpty(key) && tex.Bytes != null && tex.Bytes.Length > 0)
                    dds[key] = tex.Bytes;
            }
        }
        catch { }
    }

    static void LoadBxfTpfs(SoulsVfs vfs, string bhdPath, string bdtPath, Dictionary<string, byte[]> dds)
    {
        var bhd = vfs.ReadFile(bhdPath);
        var bdt = vfs.ReadFile(bdtPath);
        if (bhd == null || bdt == null) return;
        try
        {
            var bxf = BXF4.Read(bhd, bdt);
            foreach (var f in bxf.Files)
            {
                if (f.Name.Contains(".tpf", StringComparison.OrdinalIgnoreCase))
                    LoadTpfDict(f.Bytes, dds);
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"  warn: BXF4 {bhdPath}: {ex.Message}");
        }
    }

    static void ExportDs2(SoulsVfs vfs, string mapId, string dst)
    {
        Console.WriteLine($"== DS2 {mapId}");
        var msbBytes = vfs.ReadFile($"/map/{mapId}/{mapId}.msb");
        if (msbBytes == null) throw new Exception($"MSB not found for {mapId}");
        var msb = MSB2.Read(msbBytes);

        var dds = new Dictionary<string, byte[]>();
        string numPart = mapId.StartsWith("m") ? mapId[1..] : mapId;
        // Load low first, then high so high overwrites low
        LoadBxfTpfs(vfs, $"/model/map/t{numPart}_low.tpfbhd", $"/model/map/t{numPart}_low.tpfbdt", dds);
        LoadBxfTpfs(vfs, $"/model/map/t{numPart}.tpfbhd", $"/model/map/t{numPart}.tpfbdt", dds);

        // Load map piece FLVERs from /model/map/{mapId}.mapbhd/.mapbdt
        var mapFlvers = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        var mbhd = vfs.ReadFile($"/model/map/{mapId}.mapbhd");
        var mbdt = vfs.ReadFile($"/model/map/{mapId}.mapbdt");
        if (mbhd != null && mbdt != null)
        {
            var bxf = BXF4.Read(mbhd, mbdt);
            foreach (var f in bxf.Files)
            {
                string fn = Path.GetFileName(f.Name.Replace('\\', '/'));
                string stem = fn.Split('.')[0];
                if (fn.Contains(".flv", StringComparison.OrdinalIgnoreCase))
                    mapFlvers[stem] = f.Bytes;
            }
        }
        Console.WriteLine($"  loaded {mapFlvers.Count} map FLVERs, {dds.Count} map textures, {msb.Parts.MapPieces.Count} map pieces, {msb.Parts.Objects.Count} objects");

        var glb = new GlbBuilder($"ds2-{mapId}");
        var ctx = new ExportContext(glb, dds, preferLod1: false);

        // Map pieces
        int placedPieces = 0;
        var posSamples = new List<Vector3>();
        foreach (var p in msb.Parts.MapPieces)
        {
            if (string.IsNullOrEmpty(p.ModelName)) continue;
            // ModelName in DS2 MSB2 is e.g. m0000_0000 -> in mapbhd it might be m0000_0000 or m10_04_00_00_...
            if (!TryFindMapFlver(mapFlvers, p.ModelName, out var flvBytes))
                continue;
            bool isSky = p.ModelName.Contains("sky", StringComparison.OrdinalIgnoreCase) || p.Name.Contains("sky", StringComparison.OrdinalIgnoreCase);
            int meshIdx = ctx.GetOrAddMesh("mp_" + p.ModelName, flvBytes, null, isSky);
            if (meshIdx < 0) continue;
            glb.AddInstance(p.Name, meshIdx, p.Position, EulerQuat(p.Rotation), p.Scale);
            placedPieces++;
            if (!isSky && p.Position.Length() < 5000) posSamples.Add(p.Position);
        }

        // Objects
        var objCache = new Dictionary<string, (byte[] flver, Dictionary<string, byte[]> tex)>(StringComparer.OrdinalIgnoreCase);
        int placedObjs = 0;
        foreach (var o in msb.Parts.Objects)
        {
            if (string.IsNullOrEmpty(o.ModelName)) continue;
            string mname = o.ModelName.ToLowerInvariant();
            if (!objCache.TryGetValue(mname, out var entry))
            {
                byte[] flv = null;
                var otex = new Dictionary<string, byte[]>();
                var bndBytes = vfs.ReadFile($"/model/obj/{mname}.bnd");
                if (bndBytes != null)
                {
                    try
                    {
                        var bnd = BND4.Read(bndBytes);
                        foreach (var f in bnd.Files)
                        {
                            if (f.Name.Contains(".flv", StringComparison.OrdinalIgnoreCase) && flv == null) flv = f.Bytes;
                            else if (f.Name.Contains(".tpf", StringComparison.OrdinalIgnoreCase)) LoadTpfDict(f.Bytes, otex);
                        }
                    }
                    catch { }
                }
                entry = (flv, otex);
                objCache[mname] = entry;
            }
            if (entry.flver == null) continue;
            bool isSky = mname.Contains("sky", StringComparison.OrdinalIgnoreCase);
            int meshIdx = ctx.GetOrAddMesh("obj_" + mname, entry.flver, entry.tex, isSky);
            if (meshIdx < 0) continue;
            glb.AddInstance(o.Name, meshIdx, o.Position, EulerQuat(o.Rotation), o.Scale);
            placedObjs++;
        }

        glb.Write(dst);
        // Compute a sensible spot (median of map piece positions or bonfire)
        var spot = ComputeSpot(posSamples, null);
        Console.WriteLine($"  wrote {dst} ({new FileInfo(dst).Length / 1e6:F1} MB): {placedPieces} map pieces, {placedObjs} objects, {glb.MeshCount} meshes, {glb.ImageCount} imgs, decoded={ctx.TexDecoded}, failed={ctx.TexFailed}, missing={ctx.TexMissing.Count}, spot=[{spot[0]:F2}, {spot[1]:F2}, {spot[2]:F2}]");
        if (ctx.TexMissing.Count > 0)
            Console.WriteLine($"  missing tex sample: {string.Join(", ", ctx.TexMissing.Take(8))}");
    }

    static bool TryFindMapFlver(Dictionary<string, byte[]> mapFlvers, string modelName, out byte[] bytes)
    {
        if (mapFlvers.TryGetValue(modelName, out bytes)) return true;
        foreach (var kv in mapFlvers)
        {
            if (kv.Key.EndsWith(modelName, StringComparison.OrdinalIgnoreCase) || kv.Key.Contains(modelName, StringComparison.OrdinalIgnoreCase))
            {
                bytes = kv.Value;
                return true;
            }
        }
        bytes = null;
        return false;
    }

    static void ExportDs3(SoulsVfs vfs, string mapId, string dst)
    {
        Console.WriteLine($"== DS3 {mapId}");
        var msbBytes = vfs.ReadFile($"/map/mapstudio/{mapId}.msb.dcx");
        if (msbBytes == null) throw new Exception($"MSB3 not found for {mapId}");
        var msb = MSB3.Read(msbBytes);

        var dds = new Dictionary<string, byte[]>();
        string area = mapId[..3]; // e.g. m40
        var areasToLoad = new List<string> { area };
        if (area == "m34") areasToLoad.Add("m30"); // Grand Archives shares Lothric Castle m30 textures
        foreach (var a in areasToLoad)
        {
            foreach (var path in vfs.ListPaths($"/map/{a}/"))
            {
                if (path.EndsWith(".tpfbhd", StringComparison.OrdinalIgnoreCase))
                {
                    LoadBxfTpfs(vfs, path, path[..^3] + "bdt", dds);
                }
            }
        }
        Console.WriteLine($"  loaded {dds.Count} area textures for {area}, {msb.Parts.MapPieces.Count} map pieces, {msb.Parts.Objects.Count} objects");

        var glb = new GlbBuilder($"ds3-{mapId}");
        var ctx = new ExportContext(glb, dds, preferLod1: true);

        int placedPieces = 0;
        var posSamples = new List<Vector3>();
        foreach (var p in msb.Parts.MapPieces)
        {
            if (string.IsNullOrEmpty(p.ModelName)) continue;
            // ModelName in DS3 MSB3 is e.g. m000010 -> /map/{mapId}/{mapId}_000010.mapbnd.dcx
            string suffix = p.ModelName.StartsWith("m") ? p.ModelName[1..] : p.ModelName;
            string bndPath = $"/map/{mapId}/{mapId}_{suffix}.mapbnd.dcx";
            bool isSky = suffix.StartsWith("99") || p.Name.Contains("sky", StringComparison.OrdinalIgnoreCase);
            int meshIdx = ctx.GetOrAddDs3MapPiece("mp_" + p.ModelName, vfs, bndPath, isSky);
            if (meshIdx < 0) continue;
            glb.AddInstance(p.Name, meshIdx, p.Position, EulerQuat(p.Rotation), p.Scale);
            placedPieces++;
            if (!isSky && p.Position.Length() < 5000) posSamples.Add(p.Position);
        }

        int placedObjs = 0;
        foreach (var o in msb.Parts.Objects)
        {
            if (string.IsNullOrEmpty(o.ModelName)) continue;
            string mname = o.ModelName.ToLowerInvariant();
            string bndPath = $"/obj/{mname}.objbnd.dcx";
            bool isSky = mname.Contains("sky", StringComparison.OrdinalIgnoreCase);
            int meshIdx = ctx.GetOrAddDs3Obj("obj_" + mname, vfs, bndPath, isSky);
            if (meshIdx < 0) continue;
            glb.AddInstance(o.Name, meshIdx, o.Position, EulerQuat(o.Rotation), o.Scale);
            placedObjs++;
        }

        glb.Write(dst);
        Vector3? playerPos = msb.Parts.Players.Count > 0 ? msb.Parts.Players[0].Position : null;
        var spot = ComputeSpot(posSamples, playerPos);
        Console.WriteLine($"  wrote {dst} ({new FileInfo(dst).Length / 1e6:F1} MB): {placedPieces} map pieces, {placedObjs} objects, {glb.MeshCount} meshes, {glb.ImageCount} imgs, decoded={ctx.TexDecoded}, failed={ctx.TexFailed}, missing={ctx.TexMissing.Count}, spot=[{spot[0]:F2}, {spot[1]:F2}, {spot[2]:F2}]");
        if (ctx.TexMissing.Count > 0)
            Console.WriteLine($"  missing tex sample: {string.Join(", ", ctx.TexMissing.Take(8))}");
    }

    static float[] ComputeSpot(List<Vector3> samples, Vector3? playerPos)
    {
        if (playerPos.HasValue)
            return new[] { -playerPos.Value.X, playerPos.Value.Y, playerPos.Value.Z };
        if (samples.Count == 0) return new[] { 0f, 0f, 0f };
        var xs = samples.Select(v => -v.X).OrderBy(v => v).ToArray();
        var ys = samples.Select(v => v.Y).OrderBy(v => v).ToArray();
        var zs = samples.Select(v => v.Z).OrderBy(v => v).ToArray();
        int mid = xs.Length / 2;
        return new[] { xs[mid], ys[mid], zs[mid] };
    }

    class ExportContext
    {
        readonly GlbBuilder _glb;
        readonly Dictionary<string, byte[]> _globalDds;
        readonly Dictionary<string, int> _meshCache = new(StringComparer.OrdinalIgnoreCase);
        readonly Dictionary<(string key, bool alpha), int> _texCache = new();
        readonly Dictionary<(string key, bool alpha, bool doubleSided, bool unlit), int> _matCache = new();
        readonly BcDecoder _bc = new();

        public int TexDecoded, TexFailed;
        public HashSet<string> TexMissing = new();

        readonly bool _preferLod1;

        public ExportContext(GlbBuilder glb, Dictionary<string, byte[]> globalDds, bool preferLod1 = false)
        {
            _glb = glb;
            _globalDds = globalDds;
            _preferLod1 = preferLod1;
        }

        public int GetOrAddDs3MapPiece(string key, SoulsVfs vfs, string bndPath, bool isSky)
        {
            if (_meshCache.TryGetValue(key, out int cached)) return cached;
            var bndBytes = vfs.ReadFile(bndPath);
            byte[] flv = null;
            if (bndBytes != null)
            {
                try
                {
                    var bnd = BND4.Read(bndBytes);
                    foreach (var f in bnd.Files)
                        if (f.Name.Contains(".flver", StringComparison.OrdinalIgnoreCase)) { flv = f.Bytes; break; }
                }
                catch { }
            }
            return GetOrAddMesh(key, flv, null, isSky);
        }

        public int GetOrAddDs3Obj(string key, SoulsVfs vfs, string bndPath, bool isSky)
        {
            if (_meshCache.TryGetValue(key, out int cached)) return cached;
            var bndBytes = vfs.ReadFile(bndPath);
            byte[] flv = null;
            var otex = new Dictionary<string, byte[]>();
            if (bndBytes != null)
            {
                try
                {
                    var bnd = BND4.Read(bndBytes);
                    foreach (var f in bnd.Files)
                    {
                        if (f.Name.Contains(".flver", StringComparison.OrdinalIgnoreCase) && flv == null) flv = f.Bytes;
                        else if (f.Name.Contains(".tpf", StringComparison.OrdinalIgnoreCase)) LoadTpfDict(f.Bytes, otex);
                    }
                }
                catch { }
            }
            return GetOrAddMesh(key, flv, otex, isSky);
        }

        public int GetOrAddMesh(string key, byte[] flverBytes, Dictionary<string, byte[]> localDds, bool isSky)
        {
            if (_meshCache.TryGetValue(key, out int cached)) return cached;
            if (flverBytes == null) { _meshCache[key] = -1; return -1; }
            FLVER2 flv;
            try { flv = FLVER2.Read(flverBytes); }
            catch { _meshCache[key] = -1; return -1; }

            var prims = new List<JsonObject>();
            foreach (var mesh in flv.Meshes)
            {
                if (mesh.Vertices == null || mesh.Vertices.Count == 0) continue;
                var mat = mesh.MaterialIndex >= 0 && mesh.MaterialIndex < flv.Materials.Count ? flv.Materials[mesh.MaterialIndex] : null;
                if (mat != null && ShouldSkipMaterial(mat)) continue;

                // Pick faceset: for DS3 huge map pieces (_preferLod1), prefer LodLevel1 (or LodLevel2 if huge) to keep GLBs browser-friendly
                FLVER2.FaceSet bestFs = null;
                if (_preferLod1)
                {
                    bestFs = mesh.FaceSets.FirstOrDefault(fs => (fs.Flags & FLVER2.FaceSet.FSFlags.LodLevel2) != 0 && fs.Indices.Count >= 3)
                          ?? mesh.FaceSets.FirstOrDefault(fs => (fs.Flags & FLVER2.FaceSet.FSFlags.LodLevel1) != 0 && fs.Indices.Count >= 3);
                }
                if (bestFs == null)
                {
                    foreach (var fs in mesh.FaceSets)
                    {
                        if ((fs.Flags & FLVER2.FaceSet.FSFlags.LodLevel1) != 0 || (fs.Flags & FLVER2.FaceSet.FSFlags.LodLevel2) != 0)
                            continue;
                        if (fs.Indices.Count >= 3) { bestFs = fs; break; }
                    }
                }
                if (bestFs == null)
                    bestFs = mesh.FaceSets.FirstOrDefault(fs => fs.Indices.Count >= 3);
                if (bestFs == null) continue;

                var triList = bestFs.Triangulate(flv.Header.Version >= 0x20005);
                if (triList.Count < 3) continue;

                // Collect used vertices
                var usedMap = new Dictionary<int, int>();
                var posList = new List<float>();
                var nrmList = new List<float>();
                var uvList = new List<float>();
                var idxList = new List<int>();
                bool hasNrm = mesh.Vertices[0].Normal != Vector3.Zero;

                for (int t = 0; t + 2 < triList.Count; t += 3)
                {
                    int i0 = triList[t], i1 = triList[t + 1], i2 = triList[t + 2];
                    if (i0 == i1 || i1 == i2 || i0 == i2) continue;
                    if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= mesh.Vertices.Count || i1 >= mesh.Vertices.Count || i2 >= mesh.Vertices.Count) continue;
                    foreach (int vi in new[] { i0, i1, i2 })
                    {
                        if (!usedMap.TryGetValue(vi, out int nvi))
                        {
                            nvi = usedMap.Count;
                            usedMap[vi] = nvi;
                            var v = mesh.Vertices[vi];
                            // Mirror X for left-handed -> right-handed glTF
                            posList.Add(-v.Position.X); posList.Add(v.Position.Y); posList.Add(v.Position.Z);
                            var n = v.Normal;
                            float nl = n.Length();
                            if (nl > 1e-6f) n /= nl; else n = Vector3.UnitY;
                            nrmList.Add(-n.X); nrmList.Add(n.Y); nrmList.Add(n.Z);
                            if (v.UVs != null && v.UVs.Count > 0)
                            {
                                uvList.Add(v.UVs[0].X); uvList.Add(v.UVs[0].Y);
                            }
                            else { uvList.Add(0); uvList.Add(0); }
                        }
                        idxList.Add(nvi);
                    }
                }
                if (idxList.Count < 3) continue;

                int matIdx = GetOrAddMaterial(mat, localDds, !bestFs.CullBackfaces, isSky);
                prims.Add(_glb.AddPrimitive(posList.ToArray(), nrmList.ToArray(), uvList.ToArray(), idxList.ToArray(), matIdx));
            }
            int res = prims.Count > 0 ? _glb.AddMesh(key, prims) : -1;
            _meshCache[key] = res;
            return res;
        }

        static bool ShouldSkipMaterial(FLVER2.Material m)
        {
            string mtd = (m.MTD ?? "").ToLowerInvariant();
            string name = (m.Name ?? "").ToLowerInvariant();
            if (mtd.Contains("dummy") || mtd.Contains("debug") || mtd.Contains("collision") || mtd.Contains("occluder") || mtd.Contains("shadowonly"))
                return true;
            if (name.Contains("collision") || name.Contains("hit_") || name.Contains("occluder"))
                return true;
            return false;
        }

        static string PickDiffuseTexture(FLVER2.Material m)
        {
            if (m == null || m.Textures == null) return "";
            // Strict diffuse/albedo lookup ONLY — never fall back to normal/bump/specular/lightmap
            string[] exact = { "g_DiffuseTexture", "g_Diffuse", "g_DiffuseTexture2", "Diffuse", "g_Albedo", "Albedo" };
            foreach (var want in exact)
            {
                var t = m.Textures.FirstOrDefault(x => string.Equals(x.ParamName, want, StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty(x.Path));
                if (t != null) return TexKey(t.Path);
            }
            // Substring match for diffuse/albedo (e.g. g_DiffuseTexture_0)
            foreach (var t in m.Textures)
            {
                if (string.IsNullOrEmpty(t.Path)) continue;
                string ty = (t.ParamName ?? "").ToLowerInvariant();
                if ((ty.Contains("diffuse") || ty.Contains("albedo")) && !ty.Contains("lightmap") && !ty.Contains("normal") && !ty.Contains("spec"))
                    return TexKey(t.Path);
            }
            // DS2 sometimes uses empty ParamName on textures where filename ends with _a or _d or has no _n/_s/_r/_m suffix
            foreach (var t in m.Textures)
            {
                if (string.IsNullOrEmpty(t.Path)) continue;
                if (!string.IsNullOrEmpty(t.ParamName)) continue;
                string k = TexKey(t.Path);
                if (!k.EndsWith("_n") && !k.EndsWith("_s") && !k.EndsWith("_r") && !k.EndsWith("_m") && !k.EndsWith("_h") && !k.Contains("_lm"))
                    return k;
            }
            return "";
        }

        int GetOrAddMaterial(FLVER2.Material m, Dictionary<string, byte[]> localDds, bool doubleSided, bool isSky)
        {
            string mtd = (m?.MTD ?? "").ToLowerInvariant();
            string mname = (m?.Name ?? "").ToLowerInvariant();
            string diffKey = PickDiffuseTexture(m);
            bool unlit = isSky || mtd.Contains("sky") || mname.Contains("sky") || diffKey.Contains("sky");
            bool alpha = mtd.Contains("_alp") || mtd.Contains("_edge") || mtd.Contains("alpha") || mtd.Contains("foliage")
                         || mtd.Contains("leaf") || mtd.Contains("grass") || mtd.Contains("ivy") || mtd.Contains("bush") || mtd.Contains("tree");
            var cacheKey = (diffKey, alpha, doubleSided || alpha, unlit);
            if (_matCache.TryGetValue(cacheKey, out int mi)) return mi;

            int texIdx = !string.IsNullOrEmpty(diffKey) ? GetOrAddTexture(diffKey, alpha, localDds) : -1;
            mi = _glb.AddMaterial(string.IsNullOrEmpty(diffKey) ? (m?.Name ?? "mat") : diffKey, texIdx, alpha, doubleSided || alpha, unlit);
            _matCache[cacheKey] = mi;
            return mi;
        }

        int GetOrAddTexture(string key, bool alpha, Dictionary<string, byte[]> localDds)
        {
            var ck = (key, alpha);
            if (_texCache.TryGetValue(ck, out int ti)) return ti;

            byte[] raw = null;
            if (localDds != null && localDds.TryGetValue(key, out var lr)) raw = lr;
            else if (_globalDds.TryGetValue(key, out var gr)) raw = gr;

            if (raw == null)
            {
                TexMissing.Add(key);
                _texCache[ck] = -1;
                return -1;
            }

            try
            {
                Image<Rgba32> img = null;
                try
                {
                    using var ms = new MemoryStream(raw);
                    img = _bc.DecodeToImageRgba32(ms);
                }
                catch
                {
                    // Fallback: decode top mip only via DdsFile
                    using var ms2 = new MemoryStream(raw);
                    var ddsFile = BCnEncoder.Shared.ImageFiles.DdsFile.Load(ms2);
                    var pixels = _bc.Decode(ddsFile);
                    int w = (int)ddsFile.header.dwWidth, h = (int)ddsFile.header.dwHeight;
                    img = new Image<Rgba32>(w, h);
                    img.ProcessPixelRows(acc =>
                    {
                        for (int y = 0; y < h; y++)
                        {
                            var row = acc.GetRowSpan(y);
                            for (int x = 0; x < w; x++)
                            {
                                var c = pixels[y * w + x];
                                row[x] = new Rgba32(c.r, c.g, c.b, c.a);
                            }
                        }
                    });
                }
                using (img)
                {
                    if (img.Width > MAX_TEX || img.Height > MAX_TEX)
                    {
                        double scale = (double)MAX_TEX / Math.Max(img.Width, img.Height);
                        int nw = Math.Max(1, (int)Math.Round(img.Width * scale));
                        int nh = Math.Max(1, (int)Math.Round(img.Height * scale));
                        img.Mutate(x => x.Resize(nw, nh));
                    }
                    using var outMs = new MemoryStream();
                    string mime;
                    if (alpha)
                    {
                        img.Save(outMs, new PngEncoder());
                        mime = "image/png";
                    }
                    else
                    {
                        img.Save(outMs, new JpegEncoder { Quality = 85 });
                        mime = "image/jpeg";
                    }
                    ti = _glb.AddImage(outMs.ToArray(), mime, key);
                    TexDecoded++;
                }
            }
            catch
            {
                TexFailed++;
                ti = -1;
            }
            _texCache[ck] = ti;
            return ti;
        }
    }
}

class SoulsVfs
{
    readonly string _gameDir;
    readonly BHD5.Game _bhdGame;
    readonly Dictionary<string, (string bdtPath, BHD5.FileHeader header)> _files = new(StringComparer.OrdinalIgnoreCase);

    public SoulsVfs(string mode, string gameDir)
    {
        _gameDir = gameDir;
        string uxmRes = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "uxm", "UXM", "res"));
        if (!Directory.Exists(uxmRes))
            uxmRes = @"..\uxm\UXM\res";

        string dictFile;
        Dictionary<string, string> keys;
        if (mode == "ds2")
        {
            _bhdGame = BHD5.Game.DarkSouls2;
            dictFile = Path.Combine(uxmRes, "ScholarDictionary.txt");
            keys = new Dictionary<string, string>();
            foreach (var arch in new[] { "GameDataEbl", "LqMapEbl", "LqObjEbl" })
            {
                string pem = Path.Combine(gameDir, arch.Replace("Ebl", "KeyCode") + ".pem");
                if (File.Exists(pem)) keys[arch] = File.ReadAllText(pem);
            }
        }
        else
        {
            _bhdGame = BHD5.Game.DarkSouls3;
            dictFile = Path.Combine(uxmRes, "DarkSouls3Dictionary.txt");
            keys = Ds3Keys;
        }

        // Build hash -> path table
        var hashToPath = new Dictionary<ulong, string>();
        foreach (var line in File.ReadLines(dictFile))
        {
            if (line.StartsWith('#')) continue;
            string t = line.Trim();
            if (t.Length == 0) continue;
            string h = t.Replace('\\', '/').ToLowerInvariant();
            if (!h.StartsWith('/')) h = '/' + h;
            uint hash = 0;
            foreach (char c in h) hash = hash * 37u + c;
            hashToPath[hash] = h;
        }

        foreach (var kv in keys)
        {
            string bhdPath = Path.Combine(gameDir, kv.Key + ".bhd");
            string bdtPath = Path.Combine(gameDir, kv.Key + ".bdt");
            if (!File.Exists(bhdPath) || !File.Exists(bdtPath)) continue;
            using var dec = DecryptRsa(bhdPath, kv.Value);
            var bhd = BHD5.Read(dec, _bhdGame);
            foreach (var bucket in bhd.Buckets)
            {
                foreach (var fh in bucket)
                {
                    if (hashToPath.TryGetValue(fh.FileNameHash, out string path))
                        _files[path] = (bdtPath, fh);
                }
            }
        }
        Console.WriteLine($"SoulsVfs ({mode}): indexed {_files.Count} files from {keys.Count} archives");
    }

    public IEnumerable<string> ListPaths(string prefix)
    {
        return _files.Keys.Where(k => k.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
    }

    public byte[] ReadFile(string path)
    {
        string norm = path.Replace('\\', '/').ToLowerInvariant();
        if (!norm.StartsWith('/')) norm = '/' + norm;
        if (!_files.TryGetValue(norm, out var entry)) return null;
        using var fs = File.OpenRead(entry.bdtPath);
        return entry.header.ReadFile(fs);
    }

    static MemoryStream DecryptRsa(string filePath, string pemKey)
    {
        var pem = new PemReader(new StringReader(pemKey));
        var keyParam = (AsymmetricKeyParameter)pem.ReadObject();
        var engine = new RsaEngine();
        engine.Init(false, keyParam);
        var output = new MemoryStream();
        using var input = File.OpenRead(filePath);
        int inSize = engine.GetInputBlockSize();
        int outSize = engine.GetOutputBlockSize();
        byte[] buf = new byte[inSize];
        int read;
        while ((read = input.Read(buf, 0, buf.Length)) > 0)
        {
            byte[] block = engine.ProcessBlock(buf, 0, read);
            int pad = outSize - block.Length;
            if (pad > 0)
            {
                byte[] padded = new byte[outSize];
                Buffer.BlockCopy(block, 0, padded, pad, block.Length);
                block = padded;
            }
            output.Write(block, 0, block.Length);
        }
        output.Position = 0;
        return output;
    }

    static readonly Dictionary<string, string> Ds3Keys = new()
    {
        ["Data1"] = @"-----BEGIN RSA PUBLIC KEY-----
MIIBCwKCAQEA05hqyboW/qZaJ3GBIABFVt1X1aa0/sKINklvpkTRC+5Ytbxvp18L
M1gN6gjTgSJiPUgdlaMbptVa66MzvilEk60aHyVVEhtFWy+HzUZ3xRQm6r/2qsK3
8wXndgEU5JIT2jrBXZcZfYDCkUkjsGVkYqjBNKfp+c5jlnNwbieUihWTSEO+DA8n
aaCCzZD3e7rKhDQyLCkpdsGmuqBvl02Ou7QeehbPPno78mOYs2XkP6NGqbFFGQwa
swyyyXlQ23N15ZaFGRRR0xYjrX4LSe6OJ8Mx/Zkec0o7L28CgwCTmcD2wO8TEATE
AUbbV+1Su9uq2+wQxgnsAp+xzhn9og9hmwIEC35bSQ==
-----END RSA PUBLIC KEY-----",
        ["Data2"] = @"-----BEGIN RSA PUBLIC KEY-----
MIIBCwKCAQEAvCZAK9UfPdk5JaTlG7n1r0LSVzIan3h0BSLaMXQHOwO7tTGpvtdX
m2ZLY9y8SVmOxWTQqRq14aVGLTKDyH87hPuKd47Y0E5K5erTqBbXW6AD4El1eir2
VJz/pwHt73FVziOlAnao1A5MsAylZ9B5QJyzHJQG+LxzMzmWScyeXlQLOKudfiIG
0qFw/xhRMLNAI+iypkzO5NKblYIySUV5Dx7649XdsZ5UIwJUhxONsKuGS+MbeTFB
mTMehtNj5EwPxGdT4CBPAWdeyPhpoHJHCbgrtnN9akwQmpwdBBxT/sTD16Adn9B+
TxuGDQQALed4S4KvM+fadx27pQz8pP9VLwIEL67iCQ==
-----END RSA PUBLIC KEY-----",
        ["Data3"] = @"-----BEGIN RSA PUBLIC KEY-----
MIIBCwKCAQEAqLytWD20TSXPeAA1RGDwPW18nJwe2rBX+0HPtdzFmQc/KmQlWrP+
94k6KClK5f7m0xUHwT8+yFGLxPdRvUPyOhBEnRA6tkObVDSxij5y0Jh4h4ilAO73
I8VMcmscS71UKkck4444+eR4vVd+SPlzIu8VgqLefvEn/sX/pAevDp7w+gD0NgvO
e9U6iWEXKwTOPB97X+Y2uB03gSSognmV8h2dtUFJ4Ryn5jrpWmsuUbdvGp0CWBKH
CFruNXnfsG0hlf9LqbVmEzbFl/MhjBmbVjjtelorZsoLPK+OiPTHW5EcwwnPh1vH
FFGM7qRMc0yvHqJnniEWDsSz8Bvg+GxpgQIEC8XNVw==
-----END RSA PUBLIC KEY-----",
        ["Data4"] = @"-----BEGIN RSA PUBLIC KEY-----
MIIBCwKCAQEArfUaZWjYAUaZ0q+5znpX55GeyepawCZ5NnsMjIW9CA3vrOgUGRkh
6aAU9frlafQ81LQMRgAznOnQGE7K3ChfySDpq6b47SKm4bWPqd7Ulh2DTxIgi6QP
qm4UUJL2dkLaCnuoya/pGMOOvhT1LD/0CKo/iKwfBcYf/OAnwSnxMRC3SNRugyvF
ylCet9DEdL5L8uBEa4sV4U288ZxZSZLg2tB10xy5SHAsm1VNP4Eqw5iJbqHEDKZW
n2LJP5t5wpEJvV2ACiA4U5fyjQLDzRwtCKzeK7yFkKiZI95JJhU/3DnVvssjIxku
gYZkS9D3k9m+tkNe0VVrd4mBEmqVxg+V9wIEL6Y6tw==
-----END RSA PUBLIC KEY-----",
        ["Data5"] = @"-----BEGIN RSA PUBLIC KEY-----
MIIBCwKCAQEAvKTlU3nka4nQesRnYg1NWovCCTLhEBAnjmXwI69lFYfc4lvZsTrQ
E0Y25PtoP0ZddA3nzflJNz1rBwAkqfBRGTeeTCAyoNp/iel3EAkid/pKOt3JEkHx
rojRuWYSQ0EQawcBbzCfdLEjizmREepRKHIUSDWgu0HTmwSFHHeCFbpBA1h99L2X
izH5XFTOu0UIcUmBLsK6DYsIj5QGrWaxwwXcTJN/X+/syJ/TbQK9W/TCGaGiirGM
1u2wvZXSZ7uVM3CHwgNhAMiqLvqORygcDeNqxgq+dXDTxka43j7iPJWdHs8b25fy
aH3kbUxKlDGaEENNNyZQcQrgz8Q76jIE0QIEFUsz9w==
-----END RSA PUBLIC KEY-----",
        ["DLC1"] = @"-----BEGIN RSA PUBLIC KEY-----
MIIBCwKCAQEAsCGM9dFwzaIOUIin3DXy7xrmI2otKGLZJQyKi5X3znKhSTywpcFc
KoW6hgjeh4fJW24jhzwBosG6eAzDINm+K02pHCG8qZ/D/hIbu+ui0ENDKqrVyFhn
QtX5/QJkVQtj8M4a0FIfdtE3wkxaKtP6IXWIy4DesSdGWONVWLfi2eq62A5ts5MF
qMoSV3XjTYuCgXqZQ6eOE+NIBQRqpZxLNFSzbJwWXpAg2kBMkpy5+ywOByjmWzUw
jnIFl1T17R8DpTU/93ojx+/q1p+b1o5is5KcoP7QwjOqzjHJH8bTytzRbgmRcDMW
3ahxgI070d45TMXK2YwRzI6/JbM1P29anQIEFezyYw==
-----END RSA PUBLIC KEY-----",
        ["DLC2"] = @"-----BEGIN RSA PUBLIC KEY-----
MIIBCwKCAQEAtCXU9a/GBMVoqtpQox9p0/5sWPaIvDp8avLFnIBhN7vkgTwulZHi
u64vZAiUAdVeFX4F+Qtk+5ivK488Mu2CzAMJcz5RvyMQJtOQXuDDqzIv21Tr5zuu
sswoErHxxP8TZNxkHm7Ram7Oqtn7LQnMTYxsBgZZ34yJkRtAmZnGoCu5YaUR5euk
8lF75idi97ssczUNV212tLzIMa1YOV7sxOb7+gc0VTIqs3pa+OXLPI/bMfwUc/KN
jur5aLDDntQHGx5zuNtc78gMGwlmPqDhgTusKPO4VyKvoL0kITYvukoXJATaa1HI
WVUjhLm+/uj8r8PNgolerDeS+8FM5Bpe9QIEHwCZLw==
-----END RSA PUBLIC KEY-----",
    };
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
    bool _usedQuant;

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
            Array.Fill(mn, float.PositiveInfinity);
            Array.Fill(mx, float.NegativeInfinity);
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
            bv = AddView(bytes, 34963);
            ct = 5123;
        }
        else
        {
            byte[] bytes = new byte[indices.Length * 4];
            Buffer.BlockCopy(indices, 0, bytes, 0, bytes.Length);
            bv = AddView(bytes, 34963);
            ct = 5125;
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

    public int AddMaterial(string name, int texIdx, bool alphaMask, bool doubleSided, bool unlit)
    {
        var pbr = new JsonObject { ["metallicFactor"] = 0, ["roughnessFactor"] = 1 };
        if (texIdx >= 0) pbr["baseColorTexture"] = new JsonObject { ["index"] = texIdx };
        var mat = new JsonObject { ["name"] = name, ["pbrMetallicRoughness"] = pbr };
        if (alphaMask) { mat["alphaMode"] = "MASK"; mat["alphaCutoff"] = 0.5; }
        if (doubleSided) mat["doubleSided"] = true;
        if (unlit)
        {
            mat["extensions"] = new JsonObject { ["KHR_materials_unlit"] = new JsonObject() };
            _usedUnlit = true;
        }
        _materials.Add(mat);
        return _materials.Count - 1;
    }

    int AddQuantNormalAccessor(float[] arr)
    {
        _usedQuant = true;
        int count = arr.Length / 3;
        byte[] bytes = new byte[count * 4]; // VEC3 int8 padded to 4-byte stride
        for (int i = 0; i < count; i++)
        {
            bytes[i * 4 + 0] = (byte)(sbyte)Math.Clamp((int)MathF.Round(arr[i * 3 + 0] * 127f), -127, 127);
            bytes[i * 4 + 1] = (byte)(sbyte)Math.Clamp((int)MathF.Round(arr[i * 3 + 1] * 127f), -127, 127);
            bytes[i * 4 + 2] = (byte)(sbyte)Math.Clamp((int)MathF.Round(arr[i * 3 + 2] * 127f), -127, 127);
            bytes[i * 4 + 3] = 0;
        }
        int bv = AddView(bytes, 34962);
        _bufferViews[bv]["byteStride"] = 4;
        _accessors.Add(new JsonObject { ["bufferView"] = bv, ["componentType"] = 5120, ["normalized"] = true, ["count"] = count, ["type"] = "VEC3" });
        return _accessors.Count - 1;
    }

    public JsonObject AddPrimitive(float[] pos, float[] nrm, float[] uv, int[] indices, int matIdx)
    {
        var attrs = new JsonObject
        {
            ["POSITION"] = AddFloatAccessor(pos, "VEC3", 3, 34962, true),
            ["NORMAL"] = AddQuantNormalAccessor(nrm),
            ["TEXCOORD_0"] = AddFloatAccessor(uv, "VEC2", 2, 34962, false),
        };
        return new JsonObject
        {
            ["attributes"] = attrs,
            ["indices"] = AddIndexAccessor(indices),
            ["material"] = matIdx
        };
    }

    public int AddMesh(string name, List<JsonObject> prims)
    {
        var pa = new JsonArray();
        foreach (var p in prims) pa.Add(p);
        _meshes.Add(new JsonObject { ["name"] = name, ["primitives"] = pa });
        return _meshes.Count - 1;
    }

    public void AddInstance(string name, int meshIdx, Vector3 pos, float[] quat, Vector3 scale)
    {
        var node = new JsonObject
        {
            ["name"] = name,
            ["mesh"] = meshIdx,
            ["translation"] = new JsonArray(-pos.X, pos.Y, pos.Z),
            ["rotation"] = new JsonArray(quat[0], quat[1], quat[2], quat[3])
        };
        if (MathF.Abs(scale.X - 1) > 1e-4f || MathF.Abs(scale.Y - 1) > 1e-4f || MathF.Abs(scale.Z - 1) > 1e-4f)
            node["scale"] = new JsonArray(scale.X, scale.Y, scale.Z);
        _nodes.Add(node);
        _rootChildren.Add(_nodes.Count - 1);
    }

    public void Write(string path)
    {
        while (_bin.Length % 4 != 0) _bin.WriteByte(0);
        var root = new JsonObject
        {
            ["asset"] = new JsonObject { ["version"] = "2.0", ["generator"] = "uma3d SoulsExport" },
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
        var extUsed = new JsonArray();
        var extReq = new JsonArray();
        if (_usedUnlit) extUsed.Add("KHR_materials_unlit");
        if (_usedQuant) { extUsed.Add("KHR_mesh_quantization"); extReq.Add("KHR_mesh_quantization"); }
        if (extUsed.Count > 0) root["extensionsUsed"] = extUsed;
        if (extReq.Count > 0) root["extensionsRequired"] = extReq;

        byte[] jsonBytes = Encoding.UTF8.GetBytes(root.ToJsonString());
        int jsonPad = (4 - (jsonBytes.Length % 4)) % 4;
        int jsonLen = jsonBytes.Length + jsonPad;
        int binLen = (int)_bin.Length;
        int totalLen = 12 + 8 + jsonLen + 8 + binLen;

        using var fs = File.Create(path);
        using var bw = new BinaryWriter(fs);
        bw.Write(0x46546C67u);
        bw.Write(2u);
        bw.Write((uint)totalLen);
        bw.Write((uint)jsonLen);
        bw.Write(0x4E4F534Au);
        bw.Write(jsonBytes);
        for (int i = 0; i < jsonPad; i++) bw.Write((byte)0x20);
        bw.Write((uint)binLen);
        bw.Write(0x004E4942u);
        _bin.Position = 0;
        _bin.CopyTo(fs);
    }
}
