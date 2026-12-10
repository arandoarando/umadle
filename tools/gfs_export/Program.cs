using System.Numerics;
using System.Text.Json;
using GFDLibrary;
using GFDLibrary.Materials;
using GFDLibrary.Models;

if (args.Length < 2)
{
    Console.Error.WriteLine("Usage: GfsExport <outDir> <file1.gfs> [file2.gfs ...]");
    return 1;
}

string outDir = args[0];
Directory.CreateDirectory(outDir);
string texDir = Path.Combine(outDir, "textures");
Directory.CreateDirectory(texDir);

var matMap = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
var matList = new List<object>();
var texWritten = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
var externalTex = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);

// Load any .BIN Atlus PAK texture archives passed in args (or next to the GFS files)
void LoadTexPak(string binPath)
{
    if (!File.Exists(binPath)) return;
    byte[] d = File.ReadAllBytes(binPath);
    int o = 0;
    while (o + 256 <= d.Length)
    {
        int nul = Array.IndexOf(d, (byte)0, o, 252);
        int nameLen = nul >= 0 ? nul - o : 252;
        if (nameLen <= 0) break;
        string nm = System.Text.Encoding.Latin1.GetString(d, o, nameLen);
        uint sz = BitConverter.ToUInt32(d, o + 252);
        if ((long)o + 256 + sz > d.Length) break;
        if (nm.EndsWith(".dds", StringComparison.OrdinalIgnoreCase) && sz > 128)
        {
            byte[] slice = new byte[sz];
            Buffer.BlockCopy(d, o + 256, slice, 0, (int)sz);
            externalTex[nm] = slice;
            externalTex[Path.GetFileNameWithoutExtension(nm)] = slice;
        }
        o = (int)(((long)o + 256 + sz + 63) / 64 * 64);
    }
}

var gfsPaths = new List<string>();
for (int i = 1; i < args.Length; i++)
{
    if (args[i].EndsWith(".bin", StringComparison.OrdinalIgnoreCase))
        LoadTexPak(args[i]);
    else
        gfsPaths.Add(args[i]);
}

var batchesPos = new Dictionary<int, List<float>>();
var batchesUv = new Dictionary<int, List<float>>();
var batchesTri = new Dictionary<int, List<uint>>();

const float UNIT = 0.01f; // P5R world units are centimetres -> metres

int GetMaterial(ModelPack pack, string matName, int packIdx)
{
    string key = $"{packIdx}:{matName ?? ""}";
    if (matMap.TryGetValue(key, out int idx)) return idx;
    idx = matList.Count;
    matMap[key] = idx;

    string texFile = null;
    string alphaMode = "opaque";
    if (pack.Materials != null && matName != null && pack.Materials.TryGetMaterial(matName, out Material mat))
    {
        if (mat.DrawMethod != MaterialDrawMethod.Opaque)
            alphaMode = "blend";

        string tname = mat.DiffuseMap?.Name;
        if (!string.IsNullOrEmpty(tname))
        {
            byte[] data = null;
            if (!externalTex.TryGetValue(tname, out data))
                externalTex.TryGetValue(Path.GetFileNameWithoutExtension(tname), out data);
            if (data == null && pack.Textures != null && pack.Textures.TryGetTexture(tname, out var tex) && tex.Data != null && tex.Data.Length > 0)
                data = tex.Data;
            if (data != null && data.Length > 0)
            {
                string safe = $"t_{packIdx}_{idx}.dds";
                string dst = Path.Combine(texDir, safe);
                if (texWritten.Add(safe))
                    File.WriteAllBytes(dst, data);
                texFile = safe;
            }
        }
    }

    matList.Add(new { name = matName ?? $"mat_{idx}", tex = texFile, tiling = new[] { 1f, 1f }, alpha = alphaMode });
    return idx;
}

for (int pi = 0; pi < gfsPaths.Count; pi++)
{
    string path = gfsPaths[pi];
    ModelPack pack;
    try { pack = Resource.Load<ModelPack>(path); }
    catch (Exception ex) { Console.Error.WriteLine($"Skip {Path.GetFileName(path)}: {ex.Message}"); continue; }
    if (pack?.Model == null) continue;

    foreach (var node in pack.Model.Nodes)
    {
        if (node.Attachments == null) continue;
        // Skip collision / camera-hit / dummy nodes
        bool skipNode = false;
        for (var cur = node; cur != null; cur = cur.Parent)
        {
            string nn = cur.Name ?? "";
            if (nn.Contains("atari", StringComparison.OrdinalIgnoreCase)
                || nn.Contains("cam_hit", StringComparison.OrdinalIgnoreCase)
                || nn.Contains("collis", StringComparison.OrdinalIgnoreCase)
                || nn.StartsWith("dm_", StringComparison.OrdinalIgnoreCase))
            { skipNode = true; break; }
            if (cur.Properties != null && (cur.Properties.ContainsKey("fldCollisObj")
                || cur.Properties.ContainsKey("fldCameraCollisObj")
                || cur.Properties.ContainsKey("fldFixCmrHitObject")))
            { skipNode = true; break; }
        }
        if (skipNode) continue;
        var world = node.WorldTransform;
        foreach (var att in node.Attachments)
        {
            if (att is not NodeMeshAttachment ma || ma.Mesh == null) continue;
            var mesh = ma.Mesh;
            if (mesh.Vertices == null || mesh.Triangles == null || mesh.Triangles.Length == 0) continue;
            if (mesh.MaterialName != null && (mesh.MaterialName.StartsWith("replace_", StringComparison.OrdinalIgnoreCase)
                || mesh.MaterialName.Contains("_hit", StringComparison.OrdinalIgnoreCase)
                || mesh.MaterialName.Contains("_col", StringComparison.OrdinalIgnoreCase))) continue;

            int matIdx = GetMaterial(pack, mesh.MaterialName, pi);
            if (!batchesPos.TryGetValue(matIdx, out var bPos))
            {
                bPos = batchesPos[matIdx] = new List<float>();
                batchesUv[matIdx] = new List<float>();
                batchesTri[matIdx] = new List<uint>();
            }
            var bUv = batchesUv[matIdx];
            var bTri = batchesTri[matIdx];

            uint baseV = (uint)(bPos.Count / 3);
            var uvs = mesh.TexCoordsChannel0;
            for (int vi = 0; vi < mesh.Vertices.Length; vi++)
            {
                var v = Vector3.Transform(mesh.Vertices[vi], world) * UNIT;
                bPos.Add(v.X); bPos.Add(v.Y); bPos.Add(v.Z);
                if (uvs != null && vi < uvs.Length)
                {
                    bUv.Add(uvs[vi].X); bUv.Add(uvs[vi].Y);
                }
                else
                {
                    bUv.Add(0f); bUv.Add(0f);
                }
            }
            foreach (var tri in mesh.Triangles)
            {
                bTri.Add(baseV + tri.A);
                bTri.Add(baseV + tri.B);
                bTri.Add(baseV + tri.C);
            }
        }
    }
}

using (var bw = new BinaryWriter(File.Create(Path.Combine(outDir, "meshes.bin"))))
{
    bw.Write(batchesPos.Count);
    long totalTris = 0;
    foreach (var kv in batchesPos)
    {
        int matIdx = kv.Key;
        var p = kv.Value;
        var u = batchesUv[matIdx];
        var t = batchesTri[matIdx];
        bw.Write(matIdx);
        bw.Write(p.Count / 3);
        bw.Write(t.Count);
        foreach (float f in p) bw.Write(f);
        foreach (float f in u) bw.Write(f);
        foreach (uint idx in t) bw.Write(idx);
        totalTris += t.Count / 3;
    }
    Console.WriteLine($"Exported {batchesPos.Count} material batches, {totalTris:N0} triangles, {texWritten.Count} textures");
}

File.WriteAllText(Path.Combine(outDir, "materials.json"),
    JsonSerializer.Serialize(matList, new JsonSerializerOptions { WriteIndented = true }));
return 0;
