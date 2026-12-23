using CriFsV2Lib;
using CriFsV2Lib.Encryption.Game;

if (args.Length < 3)
{
    Console.Error.WriteLine("Usage: P5rCpk <cpkPath> <outDir> <prefix1> [prefix2 ...]");
    return 1;
}

string cpkPath = args[0];
string outDir = args[1];
var prefixes = args.Skip(2).ToArray();
Directory.CreateDirectory(outDir);

using var fs = File.OpenRead(cpkPath);
using var reader = CriFsLib.Instance.CreateCpkReader(fs, true, P5RCrypto.DecryptionFunction);
var files = reader.GetFiles();

foreach (var pref in prefixes)
{
    string subDir = Path.Combine(outDir, pref);
    Directory.CreateDirectory(subDir);
    var matches = files.Where(x =>
    {
        string full = (string.IsNullOrEmpty(x.Directory) ? x.FileName : x.Directory + "/" + x.FileName);
        return full.StartsWith($"MODEL/FIELD_TEX/{pref}_", StringComparison.OrdinalIgnoreCase)
            && full.EndsWith(".GFS", StringComparison.OrdinalIgnoreCase);
    }).ToList();

    // Also extract ALL matching texture packs: MODEL/FIELD_TEX/TEXTURES/TEX<num>_*.BIN (one per _k.GFS part)
    string num = pref.StartsWith("f", StringComparison.OrdinalIgnoreCase) ? pref.Substring(1) : pref;
    var texMatches = files.Where(x =>
    {
        string full = (string.IsNullOrEmpty(x.Directory) ? x.FileName : x.Directory + "/" + x.FileName);
        return full.StartsWith($"MODEL/FIELD_TEX/TEXTURES/TEX{num}_", StringComparison.OrdinalIgnoreCase)
            && full.EndsWith(".BIN", StringComparison.OrdinalIgnoreCase);
    }).OrderBy(x => x.FileName, StringComparer.OrdinalIgnoreCase).ToList();

    Console.WriteLine($"{pref}: {matches.Count} GFS files, {texMatches.Count} TEX BINs");
    foreach (var f in matches)
    {
        using var extracted = reader.ExtractFile(f);
        File.WriteAllBytes(Path.Combine(subDir, f.FileName), extracted.Span.ToArray());
    }
    foreach (var tf in texMatches)
    {
        using var extracted = reader.ExtractFile(tf);
        File.WriteAllBytes(Path.Combine(subDir, tf.FileName), extracted.Span.ToArray());
    }
}
return 0;
