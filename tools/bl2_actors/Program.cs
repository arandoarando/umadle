using System.Reflection;
using System.Text.Json;
using UELib;
using UELib.Core;
using UELib.Engine;

namespace Bl2Actors;

class Program
{
    static int Main(string[] args)
    {
        if (args.Length < 1)
        {
            Console.WriteLine("Usage: Bl2Actors <inspect|dump> <upkPath> [outJson]");
            return 1;
        }
        string cmd = args[0].ToLowerInvariant();
        string upkPath = args[1];

        using var pkg = UnrealLoader.LoadPackage(upkPath, FileAccess.Read);
        pkg.InitializePackage();

        if (cmd == "inspect")
        {
            var counts = new Dictionary<string, int>();
            foreach (var exp in pkg.Exports)
            {
                string cls = exp.Class?.ObjectName.Name ?? "None";
                counts[cls] = counts.GetValueOrDefault(cls) + 1;
            }
            Console.WriteLine($"Package {Path.GetFileName(upkPath)}: {pkg.Exports.Count} exports, {pkg.Imports.Count} imports");
            foreach (var kv in counts.OrderByDescending(k => k.Value).Take(25))
                Console.WriteLine($"  {kv.Key}: {kv.Value}");

            // Inspect one StaticMeshActor and one StaticMeshCollectionActor
            foreach (var clsName in new[] { "StaticMeshActor", "StaticMeshComponent", "StaticMeshCollectionActor", "PlayerStart" })
            {
                var sample = pkg.Exports.FirstOrDefault(e => e.Class?.ObjectName.Name == clsName);
                if (sample?.Object == null) continue;
                try
                {
                    sample.Object.Load();
                    Console.WriteLine($"--- Sample {clsName}: {sample.ObjectName} (outer={sample.Outer?.ObjectName}) ---");
                    if (sample.Object.Properties != null)
                    {
                        foreach (var p in sample.Object.Properties)
                            Console.WriteLine($"    {p.Name} ({p.Type}) = {p.Value}");
                    }
                    Console.WriteLine($"    SerialSize={sample.SerialSize}");
                }
                catch (Exception ex) { Console.WriteLine($"    load err: {ex.Message}"); }
            }
            return 0;
        }

        if (cmd == "dump")
        {
            string outJson = args[2];
            var actors = new List<object>();
            var starts = new List<float[]>();

            // Build map of export index -> UObject for quick StaticMeshComponent lookup
            var smcByIndex = new Dictionary<int, UObject>();
            foreach (var exp in pkg.Exports)
            {
                string cls = exp.Class?.ObjectName.Name ?? "";
                if (cls == "StaticMeshComponent" || cls == "WillowStaticMeshComponent")
                {
                    try { exp.Object?.Load(); smcByIndex[(int)exp] = exp.Object; } catch { }
                }
            }

            foreach (var exp in pkg.Exports)
            {
                string cls = exp.Class?.ObjectName.Name ?? "";
                if (cls == "PlayerStart")
                {
                    try
                    {
                        exp.Object.Load();
                        var loc = GetVec(exp.Object, "Location");
                        if (loc != null) starts.Add(loc);
                    }
                    catch { }
                    continue;
                }
                if (cls == "StaticMeshActor" || cls == "InterpActor" || cls == "KActor" || cls == "WillowInteractiveObject")
                {
                    try
                    {
                        exp.Object.Load();
                        if (GetBool(exp.Object, "bHidden")) continue;
                        var loc = GetVec(exp.Object, "Location") ?? new float[] { 0, 0, 0 };
                        var rot = GetRot(exp.Object, "Rotation") ?? new float[] { 0, 0, 0 };
                        float ds = GetFloat(exp.Object, "DrawScale", 1f);
                        var ds3 = GetVec(exp.Object, "DrawScale3D") ?? new float[] { 1, 1, 1 };
                        float[] scale = { ds * ds3[0], ds * ds3[1], ds * ds3[2] };

                        // Find its StaticMeshComponent (either via property or child export)
                        var smcObj = GetObjProp(pkg, exp.Object, "StaticMeshComponent");
                        if (smcObj == null)
                        {
                            var child = pkg.Exports.FirstOrDefault(e => e.Outer == exp && (e.Class?.ObjectName.Name ?? "").Contains("StaticMeshComponent"));
                            if (child != null) { child.Object?.Load(); smcObj = child.Object; }
                        }
                        if (smcObj == null) continue;
                        EmitSmc(pkg, actors, exp.ObjectName.Name, smcObj, loc, rot, scale, null);
                    }
                    catch { }
                }
                else if (cls == "StaticMeshCollectionActor")
                {
                    try
                    {
                        exp.Object.Load();
                        // StaticMeshCollectionActor stores StaticMeshComponents (ArrayProperty of ObjectProperty)
                        // followed after 'None' by N * FMatrix (64 bytes each) at the end of the export!
                        // Read the raw ArrayProperty bytes from SerialOffset to get the exact ordered list of component export indices.
                        var smcProp = exp.Object.Properties?.FirstOrDefault(p => p.Name == "StaticMeshComponents");
                        var comps = new List<UObject>();
                        if (smcProp != null && smcProp.Size >= 4)
                        {
                            long pos = GetPropValPos(smcProp);
                            pkg.Stream.Seek(pos, SeekOrigin.Begin);
                            int count = pkg.Stream.ReadInt32();
                            if (count > 0 && count * 4 + 4 <= smcProp.Size)
                            {
                                for (int i = 0; i < count; i++)
                                {
                                    int objRef = pkg.Stream.ReadInt32();
                                    if (objRef > 0 && objRef <= pkg.Exports.Count)
                                    {
                                        var cexp = pkg.Exports[objRef - 1];
                                        try { cexp.Object?.Load(); comps.Add(cexp.Object); } catch { comps.Add(null); }
                                    }
                                    else comps.Add(null);
                                }
                            }
                        }
                        if (comps.Count == 0)
                        {
                            foreach (var child in pkg.Exports)
                            {
                                if (child.Outer == exp && (child.Class?.ObjectName.Name ?? "").Contains("StaticMeshComponent"))
                                {
                                    try { child.Object?.Load(); comps.Add(child.Object); } catch { comps.Add(null); }
                                }
                            }
                        }
                        // In Borderlands 2 UE3, StaticMeshCollectionActor appends N * 84 bytes (64-byte FMatrix + 20-byte extra) at the end!
                        int stride = 84;
                        int matBytes = comps.Count * stride;
                        if (comps.Count > 0 && exp.SerialSize >= matBytes)
                        {
                            var buf = new byte[matBytes];
                            pkg.Stream.Seek(exp.SerialOffset + exp.SerialSize - matBytes, SeekOrigin.Begin);
                            pkg.Stream.ReadExactly(buf, 0, matBytes);
                            for (int i = 0; i < comps.Count; i++)
                            {
                                if (comps[i] == null) continue;
                                float[] m = new float[16];
                                Buffer.BlockCopy(buf, i * stride, m, 0, 64);
                                // Sanity check: m[15] should be ~1.0
                                if (MathF.Abs(m[15] - 1f) > 0.05f) continue;
                                EmitSmc(pkg, actors, $"{exp.ObjectName.Name}_{i}", comps[i], null, null, null, m);
                            }
                        }
                    }
                    catch { }
                }
            }

            var output = new { package = Path.GetFileNameWithoutExtension(upkPath), actors, starts };
            File.WriteAllText(outJson, JsonSerializer.Serialize(output));
            Console.WriteLine($"Dumped {actors.Count} mesh placements, {starts.Count} player starts -> {outJson}");
            return 0;
        }
        return 1;
    }

    static void EmitSmc(UnrealPackage pkg, List<object> actors, string name, UObject smc, float[] loc, float[] rot, float[] scale, float[] matrix)
    {
        if (GetBool(smc, "HiddenGame")) return;
        string meshName = GetObjName(pkg, smc, "StaticMesh");
        if (string.IsNullOrEmpty(meshName)) return;
        var mats = GetMaterials(pkg, smc);
        var cloc = GetVec(smc, "Translation");
        var crot = GetRot(smc, "Rotation");
        float cs = GetFloat(smc, "Scale", 1f);
        var cs3 = GetVec(smc, "Scale3D");
        actors.Add(new
        {
            name,
            mesh = meshName,
            loc,
            rot,
            scale,
            matrix,
            cloc,
            crot,
            cscale = (cs != 1f || cs3 != null) ? new float[] { cs * (cs3?[0] ?? 1f), cs * (cs3?[1] ?? 1f), cs * (cs3?[2] ?? 1f) } : null,
            mats
        });
    }

    static bool GetBool(UObject obj, string name)
    {
        var p = obj.Properties?.FirstOrDefault(x => x.Name == name);
        return p != null && string.Equals(p.Value, "true", StringComparison.OrdinalIgnoreCase);
    }

    static float GetFloat(UObject obj, string name, float def)
    {
        var p = obj.Properties?.FirstOrDefault(x => x.Name == name);
        if (p == null) return def;
        return float.TryParse(p.Value, System.Globalization.CultureInfo.InvariantCulture, out float v) ? v : def;
    }

    static float[] GetVec(UObject obj, string name)
    {
        var p = obj.Properties?.FirstOrDefault(x => x.Name == name);
        if (p == null) return null;
        string s = p.Value ?? "";
        // Format like (X=1.0,Y=2.0,Z=3.0)
        float x = ExtractNamedFloat(s, "X"), y = ExtractNamedFloat(s, "Y"), z = ExtractNamedFloat(s, "Z");
        return new[] { x, y, z };
    }

    static float[] GetRot(UObject obj, string name)
    {
        var p = obj.Properties?.FirstOrDefault(x => x.Name == name);
        if (p == null) return null;
        string s = p.Value ?? "";
        float pitch = ExtractNamedFloat(s, "Pitch"), yaw = ExtractNamedFloat(s, "Yaw"), roll = ExtractNamedFloat(s, "Roll");
        return new[] { pitch, yaw, roll };
    }

    static float ExtractNamedFloat(string s, string key)
    {
        int idx = s.IndexOf(key + "=", StringComparison.OrdinalIgnoreCase);
        if (idx < 0) return 0f;
        idx += key.Length + 1;
        int end = idx;
        while (end < s.Length && (char.IsDigit(s[end]) || s[end] == '-' || s[end] == '+' || s[end] == '.' || s[end] == 'E' || s[end] == 'e'))
            end++;
        return float.TryParse(s[idx..end], System.Globalization.CultureInfo.InvariantCulture, out float v) ? v : 0f;
    }

    static UObject GetObjProp(UnrealPackage pkg, UObject obj, string name)
    {
        var p = obj.Properties?.FirstOrDefault(x => x.Name == name);
        if (p == null) return null;
        string s = p.Value ?? "";
        // Format: StaticMeshComponent'StaticMeshComponent_0'
        int q1 = s.IndexOf('\'');
        int q2 = s.LastIndexOf('\'');
        if (q1 >= 0 && q2 > q1)
        {
            string target = s[(q1 + 1)..q2];
            string shortName = target.Split('.').Last();
            var exp = pkg.Exports.FirstOrDefault(e => e.ObjectName.Name == shortName && e.Outer == obj.ExportTable);
            if (exp != null) { exp.Object?.Load(); return exp.Object; }
        }
        return null;
    }

    static string GetObjName(UnrealPackage pkg, UObject obj, string name)
    {
        var p = obj.Properties?.FirstOrDefault(x => x.Name == name);
        if (p == null) return null;
        string s = p.Value ?? "";
        int q1 = s.IndexOf('\'');
        int q2 = s.LastIndexOf('\'');
        if (q1 >= 0 && q2 > q1)
        {
            string target = s[(q1 + 1)..q2];
            return target.Split('.').Last();
        }
        return null;
    }

    static readonly PropertyInfo PropValPosPi = typeof(UDefaultProperty).GetProperty("_PropertyValuePosition", BindingFlags.Instance | BindingFlags.NonPublic);
    static long GetPropValPos(UDefaultProperty p) => (long)PropValPosPi.GetValue(p);

    static List<string> GetMaterials(UnrealPackage pkg, UObject obj)
    {
        var p = obj.Properties?.FirstOrDefault(x => x.Name == "Materials");
        if (p == null || p.Size < 4) return null;
        var res = new List<string>();
        try
        {
            long pos = GetPropValPos(p);
            pkg.Stream.Seek(pos, SeekOrigin.Begin);
            int count = pkg.Stream.ReadInt32();
            if (count > 0 && count * 4 + 4 <= p.Size)
            {
                for (int i = 0; i < count; i++)
                {
                    int objRef = pkg.Stream.ReadInt32();
                    if (objRef > 0 && objRef <= pkg.Exports.Count)
                        res.Add(pkg.Exports[objRef - 1].ObjectName.Name);
                    else if (objRef < 0 && -objRef <= pkg.Imports.Count)
                        res.Add(pkg.Imports[-objRef - 1].ObjectName.Name);
                    else
                        res.Add("");
                }
            }
        }
        catch { }
        return res.Count > 0 ? res : null;
    }
}
