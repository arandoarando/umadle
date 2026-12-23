using System.Drawing.Imaging;
using System.Numerics;
using System.Text.Json;
using Reclaimer.Blam.Common;
using Reclaimer.Geometry;

if (args.Length < 2)
{
    Console.Error.WriteLine("Usage: HaloMccExport <map.map> <outDir> [bspIndex]");
    return 1;
}

string mapPath = args[0];
string outDir = args[1];
int wantBsp = args.Length >= 3 ? int.Parse(args[2]) : -1;

Directory.CreateDirectory(outDir);
string texDir = Path.Combine(outDir, "textures");
Directory.CreateDirectory(texDir);

var cache = CacheFactory.ReadCacheFile(mapPath);
var bspItems = cache.TagIndex
    .Where(i => i != null && i.ClassCode == "sbsp")
    .ToList();

Console.WriteLine($"Loaded {Path.GetFileName(mapPath)} ({cache.CacheType}): {bspItems.Count} sbsp tags");
if (bspItems.Count == 0)
{
    Console.Error.WriteLine("No sbsp tags found");
    return 2;
}

// Pick BSPs:
// - If wantBsp >= 0, just that one.
// - If MP (<= 3 BSPs, e.g., Blackout, Valhalla, Reflection, Sword Base, Forge World): include ALL BSPs so both playable arena + background shell load.
// - If Campaign (> 3 BSPs): pick the first playable BSP (skipping _000/_shared sky-shell in Reach, or taking index 1 if _000 looks like a backdrop).
var selected = new List<IIndexItem>();
if (wantBsp >= 0 && wantBsp < bspItems.Count)
    selected.Add(bspItems[wantBsp]);
else if (bspItems.Count <= 3)
    selected.AddRange(bspItems);
else
{
    var playable = bspItems.FirstOrDefault(b =>
        !b.TagName.EndsWith("_000", StringComparison.OrdinalIgnoreCase)
        && !b.TagName.EndsWith("_shared", StringComparison.OrdinalIgnoreCase));
    selected.Add(playable ?? bspItems[0]);
}

var matMap = new Dictionary<int, int>(); // Reclaimer Material.Id -> outMatIndex
var matList = new List<object>();
var texWritten = new HashSet<string>();

int GetMaterial(Material mat)
{
    int key = mat?.Id ?? -1;
    if (matMap.TryGetValue(key, out int idx)) return idx;
    idx = matList.Count;
    matMap[key] = idx;

    string texFile = null;
    Vector2 tiling = Vector2.One;
    string alphaMode = mat?.AlphaMode ?? "opaque";
    if (mat != null)
    {
        // Only pick actual color/diffuse/albedo/emissive maps — never fall back to normal/bump/height/specular/reflection!
        var diff = mat.TextureMappings.FirstOrDefault(m => m.Usage == TextureUsage.Diffuse && m.Texture != null)
                   ?? mat.TextureMappings.FirstOrDefault(m => m.Usage == TextureUsage.DiffuseDetail && m.Texture != null)
                   ?? mat.TextureMappings.FirstOrDefault(m => m.Usage == TextureUsage.ColorChange && m.Texture != null)
                   ?? mat.TextureMappings.FirstOrDefault(m => m.Usage == TextureUsage.SelfIllumination && m.Texture != null)
                   ?? mat.TextureMappings.FirstOrDefault(m => m.Usage == TextureUsage.Other && m.Texture != null);
        if (diff?.Texture != null)
        {
            tiling = diff.Tiling;
            if (float.IsNaN(tiling.X) || tiling.X == 0) tiling.X = 1;
            if (float.IsNaN(tiling.Y) || tiling.Y == 0) tiling.Y = 1;
            string safePng = $"t_{diff.Texture.Id}.png";
            string dstPng = Path.Combine(texDir, safePng);
            if (texWritten.Add(safePng))
            {
                try
                {
                    var dds = diff.Texture.GetDds();
                    if (dds != null)
                        dds.WriteToDisk(dstPng, ImageFormat.Png);
                }
                catch
                {
                    // Fallback to raw DDS if Reclaimer PNG decode doesn't support this surface
                    try
                    {
                        var dds = diff.Texture.GetDds();
                        if (dds != null)
                        {
                            string safeDds = $"t_{diff.Texture.Id}.dds";
                            dds.WriteToDisk(Path.Combine(texDir, safeDds));
                            safePng = safeDds;
                            dstPng = Path.Combine(texDir, safeDds);
                        }
                    }
                    catch { }
                }
            }
            if (File.Exists(dstPng))
                texFile = safePng;
            else if (File.Exists(Path.Combine(texDir, $"t_{diff.Texture.Id}.dds")))
                texFile = $"t_{diff.Texture.Id}.dds";
        }
    }
    matList.Add(new
    {
        name = mat?.Name ?? $"mat_{idx}",
        tex = texFile,
        tiling = new[] { tiling.X, tiling.Y },
        alpha = alphaMode
    });
    return idx;
}

// Batches per material: list of (pos floats, uv floats, tri uints)
var batchesPos = new Dictionary<int, List<float>>();
var batchesUv = new Dictionary<int, List<float>>();
var batchesTri = new Dictionary<int, List<uint>>();

var bspMin = new Vector3(float.PositiveInfinity);
var bspMax = new Vector3(float.NegativeInfinity);
bool trackBspBounds = false;

void AddMesh(Mesh mesh, Matrix4x4 world, float unitScale)
{
    if (mesh?.VertexBuffer == null || mesh.IndexBuffer == null || mesh.VertexCount == 0) return;
    var posEnum = mesh.GetPositions();
    if (posEnum == null) return;
    var pos = posEnum.ToArray();
    var uv = mesh.GetTexCoords()?.ToArray();

    // Uncompress using Reclaimer's exact expansion matrices
    var posTransform = mesh.PositionBounds.IsEmpty ? Matrix4x4.Identity : mesh.PositionBounds.CreateExpansionMatrix();
    var texTransform = mesh.TextureBounds.IsEmpty ? Matrix4x4.Identity : mesh.TextureBounds.CreateExpansionMatrix();

    foreach (var seg in mesh.Segments)
    {
        // Skip Halo invisible / portal / collision / seamsealer / +sky cutout shaders
        string mname = seg.Material?.Name ?? "";
        if (mname.Contains("+sky", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("+portal", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("+exactportal", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("seamsealer", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("collision", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("invisible", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("playerclip", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("barrier", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("soft_ceiling", StringComparison.OrdinalIgnoreCase)
            || mname.Contains("kill_volume", StringComparison.OrdinalIgnoreCase))
            continue;

        var tris = mesh.GetTriangleIndicies(seg).ToArray();
        if (tris.Length < 3) continue;
        int matIdx = GetMaterial(seg.Material);
        if (!batchesPos.TryGetValue(matIdx, out var bPos))
        {
            bPos = batchesPos[matIdx] = new List<float>();
            batchesUv[matIdx] = new List<float>();
            batchesTri[matIdx] = new List<uint>();
        }
        var bUv = batchesUv[matIdx];
        var bTri = batchesTri[matIdx];

        var localRemap = new Dictionary<int, uint>();
        uint baseVert = (uint)(bPos.Count / 3);
        int triCount = tris.Length / 3;
        for (int t = 0; t < triCount; t++)
        {
            int i0 = tris[t * 3], i1 = tris[t * 3 + 1], i2 = tris[t * 3 + 2];
            if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= pos.Length || i1 >= pos.Length || i2 >= pos.Length) continue;
            foreach (int vi in new[] { i0, i1, i2 })
            {
                if (!localRemap.TryGetValue(vi, out uint newVi))
                {
                    newVi = baseVert + (uint)localRemap.Count;
                    localRemap[vi] = newVi;
                    Vector3 v = Vector3.Transform(pos[vi], posTransform);
                    v = Vector3.Transform(v, world) * unitScale;
                    // Halo Z-up -> glTF Y-up: (x, y, z) -> (x, z, -y)
                    var gp = new Vector3(v.X, v.Z, -v.Y);
                    if (trackBspBounds)
                    {
                        bspMin = Vector3.Min(bspMin, gp);
                        bspMax = Vector3.Max(bspMax, gp);
                    }
                    bPos.Add(gp.X); bPos.Add(gp.Y); bPos.Add(gp.Z);
                    if (uv != null && vi < uv.Length)
                    {
                        Vector2 u = Vector2.Transform(uv[vi], texTransform);
                        bUv.Add(u.X); bUv.Add(u.Y);
                    }
                    else
                    {
                        bUv.Add(0f); bUv.Add(0f);
                    }
                }
                bTri.Add(newVi);
            }
        }
    }
}

void WalkGroup(SceneGroup grp, Matrix4x4 parent, float unitScale, bool allPermutations, bool clipToBsp)
{
    foreach (var placement in grp.ChildObjects)
    {
        var world = placement.Transform * parent;
        if (placement.Object is Model model)
        {
            string modName = (model.OriginalPath ?? model.Name ?? "").ToLowerInvariant();
            if (clipToBsp)
            {
                // Skip floating characters / holograms / effects / invisible markers
                if (modName.Contains("biped") || modName.Contains("character") || modName.Contains("hologram")
                    || modName.Contains("fx\\") || modName.Contains("effect") || modName.Contains("collision")
                    || modName.Contains("clip") || modName.Contains("invisible") || modName.Contains("camera"))
                    continue;
                var wp = Vector3.Transform(Vector3.Zero, world) * unitScale;
                var gp = new Vector3(wp.X, wp.Z, -wp.Y);
                if (gp.X < bspMin.X - 30f || gp.X > bspMax.X + 30f
                    || gp.Y < bspMin.Y - 30f || gp.Y > bspMax.Y + 30f
                    || gp.Z < bspMin.Z - 30f || gp.Z > bspMax.Z + 30f)
                    continue;
            }
            foreach (var region in model.Regions)
            {
                IEnumerable<ModelPermutation> perms = allPermutations
                    ? region.Permutations
                    : region.Permutations.Take(1);
                foreach (var perm in perms)
                {
                    var permWorld = perm.GetFinalTransform() * world;
                    foreach (int mi in perm.MeshIndices)
                    {
                        if (mi >= 0 && mi < model.Meshes.Count)
                            AddMesh(model.Meshes[mi], permWorld, unitScale);
                    }
                }
            }
        }
    }
    foreach (var cg in grp.ChildGroups)
        WalkGroup(cg, parent, unitScale, allPermutations, clipToBsp);
}

// Halo world units: 1 world unit = 10 feet = 3.048 metres
float unitScale = 3.048f;

trackBspBounds = true;
foreach (var item in selected)
{
    Console.WriteLine($"  Extracting sbsp: {item.TagName}");
    if (!ContentFactory.TryGetGeometryContent(item, out var provider))
    {
        Console.Error.WriteLine($"  No geometry content for {item.TagName}");
        continue;
    }
    try
    {
        var scene = provider.GetContent();
        WalkGroup(scene.RootNode, Matrix4x4.Identity, unitScale, allPermutations: true, clipToBsp: false);
    }
    catch (Exception ex)
    {
        Console.Error.WriteLine($"  Skip sbsp {item.TagName}: {ex.Message}");
    }
}
trackBspBounds = false;
bool isCampaignSubset = bspItems.Count > 3 && !float.IsInfinity(bspMin.X);

// Also pull Skies + Scenery + Machines + Controls + Crates from the scenario (scnr) tag
var scnrItem = cache.TagIndex.FirstOrDefault(i => i != null && i.ClassCode == "scnr");
if (scnrItem != null && ContentFactory.TryGetGeometryContent(scnrItem, out var scnrProv))
{
    try
    {
        var scnrScene = scnrProv.GetContent();
        void WalkScnr(SceneGroup grp)
        {
            string gn = grp.Name ?? "";
            if (gn.Contains("bsp", StringComparison.OrdinalIgnoreCase))
                return; // already extracted selected sbsp(s) above
            bool isSky = gn.Contains("sky", StringComparison.OrdinalIgnoreCase)
                         || gn.Contains("skie", StringComparison.OrdinalIgnoreCase);
            if (isSky
                || gn.Contains("scenery", StringComparison.OrdinalIgnoreCase)
                || gn.Contains("machine", StringComparison.OrdinalIgnoreCase)
                || gn.Contains("control", StringComparison.OrdinalIgnoreCase)
                || gn.Contains("crate", StringComparison.OrdinalIgnoreCase))
            {
                Console.WriteLine($"  Extracting scnr group: {gn} (objs={grp.ChildObjects.Count}, sub={grp.ChildGroups.Count})");
                WalkGroup(grp, Matrix4x4.Identity, unitScale, allPermutations: false, clipToBsp: !isSky && isCampaignSubset);
                return;
            }
            foreach (var cg in grp.ChildGroups)
                WalkScnr(cg);
        }
        WalkScnr(scnrScene.RootNode);
    }
    catch (Exception ex)
    {
        Console.Error.WriteLine($"  scnr extras skipped: {ex.Message}");
    }
}

// Write binary mesh data + metadata JSON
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
