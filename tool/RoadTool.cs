// A headless look into NFS Rivals' data through FrostySdk (the Frosty Editor's library), and later the
// road mod. Run with the current directory set to a COPY of the Frosty Editor folder.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using FrostySdk;
using FrostySdk.Interfaces;
using FrostySdk.IO;
using FrostySdk.Managers;

class ConsoleLog : ILogger
{
    public void Log(string text, params object[] vars) { Console.WriteLine("  [log] " + Fmt(text, vars)); }
    public void LogWarning(string text, params object[] vars) { Console.WriteLine("  [warn] " + Fmt(text, vars)); }
    public void LogError(string text, params object[] vars) { Console.WriteLine("  [error] " + Fmt(text, vars)); }
    static string Fmt(string t, object[] v) { try { return v != null && v.Length > 0 ? string.Format(t, v) : t; } catch { return t; } }
}

static class Program
{
    const string DefaultGameDirectory = @"C:\Program Files (x86)\Steam\steamapps\common\Need for Speed(TM) Rivals\";
    public static FileSystem Fs;
    public static ResourceManager Rm;
    public static AssetManager Am;

    static int Main(string[] args)
    {
        AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
        {
            string name = new AssemblyName(e.Name).Name + ".dll";
            if (name == "EbxClasses.dll")                 // the game's types: Profiles/<SDKFilename>.dll
                return Assembly.LoadFrom(Path.Combine(Directory.GetCurrentDirectory(), "Profiles", ProfilesLibrary.SDKFilename + ".dll"));
            foreach (string dir in new[] { ".", "ThirdParty", "Plugins", "Profiles" })
            {
                string p = Path.Combine(Directory.GetCurrentDirectory(), dir, name);
                if (File.Exists(p)) return Assembly.LoadFrom(p);
            }
            return null;
        };
        try { return Run(args); }
        catch (Exception ex) { Console.WriteLine("FAILED: " + ex); return 1; }
    }

    static int Run(string[] args)
    {
        string configuredDirectory = Environment.GetEnvironmentVariable("TME_GAME_DIRECTORY");
        string gameDirectory = Path.GetFullPath(string.IsNullOrWhiteSpace(configuredDirectory)
            ? DefaultGameDirectory : configuredDirectory);
        if (!File.Exists(Path.Combine(gameDirectory, "NFS14.exe")))
            throw new DirectoryNotFoundException("Rivals was not found at " + gameDirectory
                + ". Set TME_GAME_DIRECTORY to the folder containing NFS14.exe.");
        var log = new ConsoleLog();
        var t0 = DateTime.Now;
        ProfilesLibrary.Initialize(new List<Profile>());   // the built-in profiles (Profiles.bin)
        if (!ProfilesLibrary.Initialize("NFS14")) { Console.WriteLine("no NFS14 profile"); return 1; }
        Console.WriteLine("profile " + ProfilesLibrary.ProfileName + " cache " + ProfilesLibrary.CacheName + " data v" + ProfilesLibrary.DataVersion);
        Fs = new FileSystem(gameDirectory);
        foreach (FileSystemSource src in ProfilesLibrary.Sources) Fs.AddSource(src.Path, src.SubDirs);
        Fs.Initialize(null);
        Rm = new ResourceManager(Fs);
        Rm.SetLogger(log);
        Rm.Initialize();
        TypeLibrary.Initialize(true);                      // Profiles/NFS14SDK.dll
        Am = new AssetManager(Fs, Rm);
        Am.SetLogger(log);
        Am.Initialize(true, new AssetManagerImportResult());
        Console.WriteLine("loaded in " + (DateTime.Now - t0).TotalSeconds.ToString("0.0") + " s, ebx " + Am.GetEbxCount());
        string mode = args.Length > 0 ? args[0] : "explore";
        if (mode == "explore") return Explore();
        if (mode == "layer") return Layer(args[1]);
        if (mode == "ids") return Ids(args[1]);
        if (mode == "check") return Check(args[1]);
        if (mode == "moddiff") return ModDiff(args[1], args.Length > 2 ? args[2] : "");   // (02.12) what another mod changes, against the game
        if (mode == "scan")                                  // (02.12) the layers holding objects of a type: count, and the first one
        {
            var tre = new System.Text.RegularExpressions.Regex(args[1], System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var lre = new System.Text.RegularExpressions.Regex(args.Length > 2 ? args[2] : ".", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            int layers = 0, total = 0;
            foreach (string type in new[] { "WorldPartData", "SubWorldData", "LevelData", "ObjectBlueprint", "PrefabBlueprint" })
                foreach (EbxAssetEntry layer in Am.EnumerateEbx(type, false, false, true, ""))
                {
                    if (!lre.IsMatch(layer.Name)) continue;
                    EbxAsset la; try { la = Am.GetEbx(layer, false); } catch { continue; }
                    var hits = la.Objects.Where(o => tre.IsMatch(o.GetType().Name)).ToList();
                    if (hits.Count == 0) continue;
                    layers++; total += hits.Count;
                    Console.WriteLine(string.Format("{0,5}  {1}  ({2})", hits.Count, layer.Name, string.Join(",", hits.Select(h => h.GetType().Name).Distinct())));
                    if (layers <= 3) foreach (PropertyInfo p in hits[0].GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
                    {
                        if (p.GetIndexParameters().Length > 0) continue;
                        object v; try { v = p.GetValue(hits[0]); } catch { continue; }
                        string f = Flat(v); Console.WriteLine("         ." + p.Name + " = " + (f.Length > 300 ? f.Substring(0, 300) + "..." : f));
                    }
                }
            Console.WriteLine(total + " objects in " + layers + " assets");
            return 0;
        }
        if (mode == "meshbox")                               // (02.12) mesh assets' bounding boxes, by a name pattern
        {
            var mre = new System.Text.RegularExpressions.Regex(args[1], System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            foreach (EbxAssetEntry me in Am.EnumerateEbx("", false, false, true, "").Where(e => e.Type.EndsWith("MeshAsset") && mre.IsMatch(e.Name)))
            {
                dynamic mesh = Am.GetEbx(me, false).RootObject;
                using (Stream st = Am.GetRes(Am.GetResEntry((ulong)mesh.MeshSetResource)))
                using (var br = new BinaryReader(st))
                {
                    var f = new float[8]; for (int k = 0; k < 8; k++) f[k] = br.ReadSingle();
                    Console.WriteLine(string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0}: min ({1:0.00} {2:0.00} {3:0.00}) max ({4:0.00} {5:0.00} {6:0.00})", me.Name, f[0], f[1], f[2], f[4], f[5], f[6]));
                }
            }
            return 0;
        }
        if (mode == "types")                                 // (02.12) the game's type names matching a word, with their fields
        {
            foreach (Assembly asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type[] ts; try { ts = asm.GetTypes(); } catch { continue; }
                foreach (Type t in ts.Where(t => t.Namespace == "FrostySdk.Ebx" && System.Text.RegularExpressions.Regex.IsMatch(t.Name, args[1], System.Text.RegularExpressions.RegexOptions.IgnoreCase)).OrderBy(t => t.Name))
                    Console.WriteLine(t.Name + " : " + (t.BaseType == null ? "" : t.BaseType.Name) + "  {" + string.Join(", ", t.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly).Select(p => p.Name)) + "}");
            }
            return 0;
        }
        if (mode == "dump")                                  // (02.12) every object of an ebx, its properties in one line each
        {
            EbxAsset da = Am.GetEbx(Am.GetEbxEntry(args[1]), false);
            foreach (object o in da.Objects)
            {
                if (args.Length > 2 && o.GetType().Name.IndexOf(args[2], StringComparison.OrdinalIgnoreCase) < 0) continue;
                Console.WriteLine(Describe(o) + Named(o));
                foreach (PropertyInfo p in o.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
                {
                    if (p.GetIndexParameters().Length > 0) continue;
                    object v; try { v = p.GetValue(o); } catch { continue; }
                    string f = Flat(v);
                    Console.WriteLine("    ." + p.Name + " = " + (f.Length > 400 ? f.Substring(0, 400) + "..." : f));
                }
            }
            return 0;
        }
        if (mode == "conns") return Conns(args[1], args.Length > 2 ? args[2] : "");   // (03.12) an ebx's event/property/link connections, whole
        if (mode == "zones") return Zones(args[1]);                                     // (03.12) the roads' streaming zones -> JSON
        if (mode == "find") return Find(args[1]);
        if (mode == "objs") return Objs(args[1], args.Length > 2 ? int.Parse(args[2]) : 40);
        if (mode == "meshtris") return MeshTris(args[1], args[2]);
        if (mode == "parents")                               // (02.12) the subworlds that load a bundle: its chain up to the level
        {
            string want = args[1];
            for (int depth = 0; depth < 8 && want != null; depth++)
            {
                string found = null;
                foreach (string type in new[] { "SubWorldData", "LevelData", "WorldPartData" })
                    foreach (EbxAssetEntry e in Am.EnumerateEbx(type, false, false, true, ""))
                    {
                        foreach (object o in Am.GetEbx(e, false).Objects)
                        {
                            if (o.GetType().Name != "SubWorldReferenceObjectData") continue;
                            string bn = (string)((dynamic)o).BundleName;
                            if (string.Equals(bn, want, StringComparison.OrdinalIgnoreCase)) { found = e.Name; break; }
                        }
                        if (found != null) break;
                    }
                Console.WriteLine("  " + want + " <- " + (found ?? "(none)"));
                want = found;
            }
            return 0;
        }
        if (mode == "kinds")                                 // (02.12, the R18 freeze) what each blueprint in a plan is made of
        {
            foreach (string bpName in File.ReadAllLines(args[1]).Where(l => l.Length > 0 && !l.StartsWith("#")).Select(l => l.Split('|')[1]).Distinct())
            {
                EbxAsset a = Am.GetEbx(Am.GetEbxEntry(bpName), false);
                var t = a.Objects.GroupBy(o => o.GetType().Name).OrderBy(g => g.Key).Select(g => g.Key + (g.Count() > 1 ? "x" + g.Count() : ""));
                var flags = new List<string>();
                foreach (object o in a.Objects)
                {
                    string tn = o.GetType().Name;
                    try { if (tn == "PartComponentData" && (bool)((dynamic)o).IsNetworkable) flags.Add("networked"); } catch { }
                    try { if (tn == "PhysicsEntityData" && (bool)((dynamic)o).MovableParts) flags.Add("movable"); } catch { }
                    try { if (tn == "HealthStateData" && !(bool)((dynamic)o).Indestructable) flags.Add("destructible"); } catch { }
                }
                Console.WriteLine(bpName.Substring(bpName.LastIndexOf('/') + 1) + ": " + string.Join(" ", t) + (flags.Count > 0 ? "  [" + string.Join(",", flags.Distinct()) + "]" : ""));
            }
            return 0;
        }
        if (mode == "buildings")                             // (02.12, "all the houses in the game, to test") candidates with boxes
        {
            var re = new System.Text.RegularExpressions.Regex(args[1], System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var skip = new System.Text.RegularExpressions.Regex(args.Length > 3 ? args[3] : "_DC$|_destroyed|_damaged|interior|_lod|proxy|_part|_piece", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var bps = Am.EnumerateEbx("ObjectBlueprint", false, false, true, "").Where(e => re.IsMatch(e.Name) && !skip.IsMatch(e.Name)).ToList();
            var uses = new Dictionary<Guid, int>();
            var want = new HashSet<Guid>(bps.Select(b => b.Guid));
            foreach (string type in new[] { "WorldPartData", "SubWorldData" })
                foreach (EbxAssetEntry layer in Am.EnumerateEbx(type, false, false, true, ""))
                    foreach (Guid g in layer.EnumerateDependencies())
                        if (want.Contains(g)) { int c; uses.TryGetValue(g, out c); uses[g] = c + 1; }
            var cache = new Dictionary<Guid, float[]>();
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            using (var w = new StreamWriter(args[2]))
            {
                w.WriteLine("name|layers|minx|miny|minz|maxx|maxy|maxz");
                foreach (var e in bps.OrderBy(e => e.Name))
                {
                    float[] b = null;
                    try { b = MeshBoxCached(e, cache); } catch { }
                    int u; uses.TryGetValue(e.Guid, out u);
                    w.WriteLine(e.Name + "|" + u + "|" + (b == null ? "|||||" : string.Join("|", b.Select(v => v.ToString("0.0", inv)))));
                }
            }
            Console.WriteLine(bps.Count + " blueprints -> " + args[2]);
            return 0;
        }
        if (mode == "placements")                            // (02.12, "remove a guardrail") how blueprints are placed: one by one or in groups
        {
            var re = new System.Text.RegularExpressions.Regex(args[1], System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var bps = Am.EnumerateEbx("ObjectBlueprint", false, false, true, "").Where(e => re.IsMatch(e.Name)).ToDictionary(e => e.Guid, e => e);
            var refs = new Dictionary<Guid, int>(); var grouped = new Dictionary<Guid, int>(); var groupTypes = new HashSet<string>();
            foreach (string type in new[] { "WorldPartData", "SubWorldData" })
                foreach (EbxAssetEntry layer in Am.EnumerateEbx(type, false, false, true, ""))
                {
                    if (!layer.EnumerateDependencies().Any(bps.ContainsKey)) continue;
                    foreach (object o in Am.GetEbx(layer, false).Objects)
                    {
                        string tn = o.GetType().Name;
                        if (tn.Contains("StaticModelGroup"))
                        {
                            try
                            {
                                foreach (dynamic m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                                {
                                    var mt = (FrostySdk.Ebx.PointerRef)m.MemberType;
                                    if (mt.Type != FrostySdk.IO.PointerRefType.External || !bps.ContainsKey(mt.External.FileGuid)) continue;
                                    int c; grouped.TryGetValue(mt.External.FileGuid, out c);
                                    int k = 1; try { k = ((System.Collections.IList)m.InstanceTransforms).Count; } catch { }
                                    grouped[mt.External.FileGuid] = c + k; groupTypes.Add(tn);
                                }
                            }
                            catch { }
                        }
                        else if (tn.EndsWith("ReferenceObjectData"))
                        {
                            var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                            if (pr.Type == FrostySdk.IO.PointerRefType.External && bps.ContainsKey(pr.External.FileGuid)) { int c; refs.TryGetValue(pr.External.FileGuid, out c); refs[pr.External.FileGuid] = c + 1; }
                        }
                    }
                }
            foreach (var kv in bps.OrderBy(k => k.Value.Name))
            {
                int r, g; refs.TryGetValue(kv.Key, out r); grouped.TryGetValue(kv.Key, out g);
                if (r + g > 0) Console.WriteLine(string.Format("{0,6} one by one {1,6} in groups  {2}", r, g, kv.Value.Name));
            }
            Console.WriteLine("group types: " + string.Join(", ", groupTypes));
            return 0;
        }
        if (mode == "soundchunks")                           // (02.12, test B2b1) a sound wave's data chunks: where the game keeps them
        {
            foreach (string name in args.Skip(1))
            {
                EbxAssetEntry e = Am.GetEbxEntry(name);
                dynamic root = Am.GetEbx(e, false).RootObject;
                Console.WriteLine(name + " (" + e.Type + ")");
                foreach (dynamic ch in (System.Collections.IEnumerable)root.Chunks)
                {
                    Guid id = (Guid)ch.ChunkId;
                    ChunkAssetEntry c = Am.GetChunkEntry(id);
                    Console.WriteLine("  chunk " + id + (c == null ? " NOT FOUND" : " toc " + c.IsTocChunk + " size " + c.Size + " bundles " + string.Join(", ", c.Bundles.Select(b => Am.GetBundleEntry(b).Name).Take(5)) + (c.Bundles.Count > 5 ? ", ..." : "")));
                }
            }
            return 0;
        }
        if (mode == "totals")                                // (02.12, crash 0x579582 in tests 02 and 12) per plan: sums over placed objects, nested parts included
        {
            var memo = new Dictionary<Guid, Dictionary<string, int>>();
            Func<EbxAssetEntry, int, Dictionary<string, int>> count = null;
            count = (e, depth) =>
            {
                Dictionary<string, int> r;
                if (memo.TryGetValue(e.Guid, out r)) return r;
                r = new Dictionary<string, int>();
                foreach (object o in Am.GetEbx(e, false).Objects)
                {
                    string tn = o.GetType().Name;
                    int c; r.TryGetValue(tn, out c); r[tn] = c + 1;
                    if (tn == "ReferenceObjectData" && depth < 4)
                    {
                        var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                        EbxAssetEntry child = pr.Type == FrostySdk.IO.PointerRefType.External ? Am.GetEbxEntry(pr.External.FileGuid) : null;
                        if (child != null) foreach (var kv in count(child, depth + 1)) { r.TryGetValue(kv.Key, out c); r[kv.Key] = c + kv.Value; }
                    }
                }
                memo[e.Guid] = r;
                return r;
            };
            var keys = new[] { "ObjectBlueprint", "StaticModelEntityData", "PartComponentData", "HealthStateData", "RigidBodyData", "PhysicsEntityData", "MeshProxyEntityData", "SoundEntityData", "ReferenceObjectData" };
            Console.WriteLine("plan|objects|" + string.Join("|", keys));
            foreach (string plan in args.Skip(1))
            {
                var tot = new Dictionary<string, int>(); int objs = 0;
                foreach (string l in File.ReadAllLines(plan))
                {
                    if (l.Length == 0 || l.StartsWith("#") || l.StartsWith("remove")) continue;
                    EbxAssetEntry e = Am.GetEbxEntry(l.Split('|')[1]); if (e == null) continue;
                    objs++;
                    foreach (var kv in count(e, 0)) { int c; tot.TryGetValue(kv.Key, out c); tot[kv.Key] = c + kv.Value; }
                }
                Console.WriteLine(Path.GetFileNameWithoutExtension(plan) + "|" + objs + "|" + string.Join("|", keys.Select(k => { int c; tot.TryGetValue(k, out c); return c.ToString(); })));
            }
            return 0;
        }
        if (mode == "shapesin")                              // (02.12) the vector shapes inside an asset (a wall's baked physics): index|height|centre
        {
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            foreach (string name in args.Skip(1))
            {
                int i = 0;
                foreach (object o in Am.GetEbx(Am.GetEbxEntry(name), false).Objects)
                {
                    if (!o.GetType().Name.EndsWith("VectorShapeData")) continue;
                    dynamic s = o; double sx = 0, sz = 0; int k = 0;
                    foreach (dynamic p in (System.Collections.IEnumerable)s.Points) { sx += (float)p.x; sz += (float)p.z; k++; }
                    Console.WriteLine(string.Format(inv, "{0}|{1}|{2}|{3:0}|{4:0}|{5}", name.Substring(name.LastIndexOf('/') + 1), i++, (float)s.Height, sx / k, sz / k, k));
                }
            }
            return 0;
        }
        if (mode == "groupprops")                            // a static model group's own properties, and one member's
        {
            foreach (object o in Am.GetEbx(Am.GetEbxEntry(args[1]), false).Objects)
            {
                if (!o.GetType().Name.StartsWith("StaticModelGroup")) continue;
                var sb = new System.Text.StringBuilder(o.GetType().Name);
                foreach (PropertyInfo p in o.GetType().GetProperties())
                {
                    object v; try { v = p.GetValue(o); } catch { continue; }
                    if (v == null) continue;
                    if (v is System.Collections.IList) sb.Append(" " + p.Name + "[" + ((System.Collections.IList)v).Count + "]");
                    else if (v is ValueType || v is string) sb.Append(" " + p.Name + "=" + v);
                    else sb.Append(" " + p.Name + "(" + v.GetType().Name + ")");
                }
                Console.WriteLine(sb.ToString());
                if (o.GetType().Name == "StaticModelGroupEntityData")
                {
                    int shown = 0;
                    foreach (object m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                    {
                        var mb = new System.Text.StringBuilder("  member");
                        foreach (PropertyInfo p in m.GetType().GetProperties())
                        {
                            object v; try { v = p.GetValue(m); } catch { continue; }
                            if (v == null) continue;
                            if (v is System.Collections.IList) mb.Append(" " + p.Name + "[" + ((System.Collections.IList)v).Count + "]");
                            else if (v is ValueType || v is string) mb.Append(" " + p.Name + "=" + v);
                            else mb.Append(" " + p.Name + "(" + v.GetType().Name + ")");
                        }
                        Console.WriteLine(mb.ToString());
                        if (++shown >= 3) break;
                    }
                }
            }
            return 0;
        }
        if (mode == "groupmembers")                          // (02.12, the barbed-wire fence) a sublevel's static model groups: member, count, positions
        {
            var re = new System.Text.RegularExpressions.Regex(args.Length > 2 ? args[2] : ".", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            foreach (object o in Am.GetEbx(Am.GetEbxEntry(args[1]), false).Objects)
            {
                if (o.GetType().Name != "StaticModelGroupEntityData") continue;
                string phys = "";
                try
                {
                    var pd = (FrostySdk.Ebx.PointerRef)((dynamic)o).PhysicsData;
                    if (pd.Type == FrostySdk.IO.PointerRefType.Internal)
                    {
                        var ap = (FrostySdk.Ebx.PointerRef)((dynamic)pd.Internal).Asset;
                        EbxAssetEntry ae = ap.Type == FrostySdk.IO.PointerRefType.External ? Am.GetEbxEntry(ap.External.FileGuid) : null;
                        phys = " physics " + pd.Internal.GetType().Name + " -> " + (ae == null ? "?" : ae.Name);
                    }
                    else if (pd.Type == FrostySdk.IO.PointerRefType.External) { var e2 = Am.GetEbxEntry(pd.External.FileGuid); phys = " physics -> " + (e2 == null ? "?" : e2.Name); }
                }
                catch (Exception ex) { phys = " (physics: " + ex.Message + ")"; }
                Console.WriteLine("group " + ((dynamic)o).GetInstanceGuid() + phys);
                int mi = 0;
                foreach (dynamic m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                {
                    var mt = (FrostySdk.Ebx.PointerRef)m.MemberType;
                    string name = "?";
                    if (mt.Type == FrostySdk.IO.PointerRefType.External) { var e = Am.GetEbxEntry(mt.External.FileGuid); if (e != null) name = e.Name; }
                    else if (mt.Type == FrostySdk.IO.PointerRefType.Internal) name = "(internal " + mt.Internal.GetType().Name + ")";
                    var ts = new List<string>();
                    foreach (dynamic t in (System.Collections.IEnumerable)m.InstanceTransforms) ts.Add(string.Format(inv, "({0:0},{1:0.0},{2:0})", (float)t.trans.x, (float)t.trans.y, (float)t.trans.z));
                    int cnt = 0; try { cnt = (int)m.InstanceCount; } catch { }
                    string range = ""; try { dynamic pr = m.PhysicsPartRange; range = " parts " + pr.First + ".." + pr.Last + " x" + m.PhysicsPartCountPerInstance; } catch { }
                    name += range;
                    if (re.IsMatch(name)) Console.WriteLine(string.Format("  member {0}: {1} instances {2} (transforms in the ebx {3}) {4}", mi, name, cnt, ts.Count, string.Join(" ", ts.Take(12))));
                    mi++;
                }
            }
            return 0;
        }
        if (mode == "placedframes")                          // (02.12, "houses with their walls to the street") where and how the game turns them
        {
            var re = new System.Text.RegularExpressions.Regex(args[1], System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var bps = Am.EnumerateEbx("ObjectBlueprint", false, false, true, "").Where(e => re.IsMatch(e.Name)).ToDictionary(e => e.Guid, e => e.Name);
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            using (var w = new StreamWriter(args[2]))
                foreach (string type in new[] { "WorldPartData", "SubWorldData" })
                    foreach (EbxAssetEntry layer in Am.EnumerateEbx(type, false, false, true, ""))
                    {
                        if (!layer.EnumerateDependencies().Any(bps.ContainsKey)) continue;
                        foreach (object o in Am.GetEbx(layer, false).Objects)
                        {
                            if (o.GetType().Name.Contains("StaticModelGroup"))       // most buildings stand in groups
                            {
                                try
                                {
                                    foreach (dynamic m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                                    {
                                        var mt = (FrostySdk.Ebx.PointerRef)m.MemberType;
                                        if (mt.Type != FrostySdk.IO.PointerRefType.External || !bps.ContainsKey(mt.External.FileGuid)) continue;
                                        foreach (dynamic t in (System.Collections.IEnumerable)m.InstanceTransforms)
                                            w.WriteLine(string.Format(inv, "{0}|{1}|{2}|{3}|{4}|{5}|{6}", bps[mt.External.FileGuid], (float)t.trans.x, (float)t.trans.z,
                                                (float)t.forward.x, (float)t.forward.z, (float)t.right.x, (float)t.right.z));
                                    }
                                }
                                catch (Exception ex) { Console.WriteLine("  (group: " + ex.Message + ")"); }
                                continue;
                            }
                            if (!o.GetType().Name.EndsWith("ReferenceObjectData")) continue;
                            var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                            if (pr.Type != FrostySdk.IO.PointerRefType.External || !bps.ContainsKey(pr.External.FileGuid)) continue;
                            dynamic tt = ((dynamic)o).BlueprintTransform;
                            w.WriteLine(string.Format(inv, "{0}|{1}|{2}|{3}|{4}|{5}|{6}", bps[pr.External.FileGuid], (float)tt.trans.x, (float)tt.trans.z,
                                (float)tt.forward.x, (float)tt.forward.z, (float)tt.right.x, (float)tt.right.z));
                        }
                    }
            Console.WriteLine("-> " + args[2]);
            return 0;
        }
        if (mode == "refsin")                                // (02.12) the objects of one ebx that point at assets matching a pattern
        {
            var re = new System.Text.RegularExpressions.Regex(args[2], System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            EbxAsset asset = Am.GetEbx(Am.GetEbxEntry(args[1]), false);
            foreach (object o in asset.Objects)
                foreach (PropertyInfo p in o.GetType().GetProperties())
                {
                    object v; try { v = p.GetValue(o); } catch { continue; }
                    var refs = new List<FrostySdk.Ebx.PointerRef>();
                    if (v is FrostySdk.Ebx.PointerRef) refs.Add((FrostySdk.Ebx.PointerRef)v);
                    else if (v is System.Collections.IList) foreach (object x in (System.Collections.IList)v) if (x is FrostySdk.Ebx.PointerRef) refs.Add((FrostySdk.Ebx.PointerRef)x);
                    foreach (var pr in refs)
                    {
                        if (pr.Type != FrostySdk.IO.PointerRefType.External) continue;
                        EbxAssetEntry te = Am.GetEbxEntry(pr.External.FileGuid);
                        if (te == null || !re.IsMatch(te.Name)) continue;
                        string pos = "";
                        try { dynamic t = ((dynamic)o).BlueprintTransform; pos = " at " + V(t.trans) + " fwd " + V(t.forward); } catch { }
                        try { dynamic t = ((dynamic)o).Transform; pos += " transform " + V(t.trans); } catch { }
                        Console.WriteLine(string.Format("  {0} {1} .{2} -> {3}{4} enabled {5}", o.GetType().Name, ((dynamic)o).GetInstanceGuid(), p.Name, te.Name.Substring(te.Name.LastIndexOf('/') + 1), pos,
                            o.GetType().GetProperty("Enabled") != null ? o.GetType().GetProperty("Enabled").GetValue(o) : "-"));
                    }
                }
            return 0;
        }
        if (mode == "usedby")                                // (02.12, the walls' baked physics) which ebx name an asset
        {
            var re = new System.Text.RegularExpressions.Regex(args[1], System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var targets = Am.EnumerateEbx("", false, false, true, "").Where(e => re.IsMatch(e.Name)).ToDictionary(e => e.Guid, e => e.Name);
            foreach (EbxAssetEntry e in Am.EnumerateEbx("", false, false, true, ""))
            {
                var hits = e.EnumerateDependencies().Where(targets.ContainsKey).Select(g => targets[g].Substring(targets[g].LastIndexOf('/') + 1)).ToList();
                if (hits.Count > 0) Console.WriteLine("  " + e.Type + " " + e.Name + " -> " + string.Join(", ", hits));
            }
            foreach (var t in targets)
            {
                Console.WriteLine("=== " + t.Value);
                foreach (object o in Am.GetEbx(Am.GetEbxEntry(t.Key), false).Objects)
                {
                    var sb = new System.Text.StringBuilder("  " + o.GetType().Name);
                    foreach (PropertyInfo p in o.GetType().GetProperties())
                    {
                        object v; try { v = p.GetValue(o); } catch { continue; }
                        if (v == null) continue;
                        if (v is System.Collections.IList) sb.Append(" " + p.Name + "[" + ((System.Collections.IList)v).Count + "]");
                        else if (v is float || v is int || v is uint || v is ulong || v is bool || v is string) sb.Append(" " + p.Name + "=" + v);
                    }
                    Console.WriteLine(sb.ToString());
                }
            }
            return 0;
        }
        if (mode == "chunkinfo")                             // (02.12) everything the catalog knows of a chunk
        {
            for (int a = 1; a < args.Length; a++)
            {
                ChunkAssetEntry c = Am.GetChunkEntry(new Guid(args[a]));
                if (c == null) { Console.WriteLine(args[a] + ": not in the catalog"); continue; }
                Console.WriteLine(args[a] + ":");
                foreach (PropertyInfo p in c.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
                {
                    object v; try { v = p.GetValue(c); } catch { continue; }
                    var list = v as System.Collections.IEnumerable;
                    string txt = v is string || list == null ? Convert.ToString(v) : "[" + string.Join(",", list.Cast<object>().Take(12)) + "]";
                    Console.WriteLine("    " + p.Name + " = " + txt);
                }
                foreach (FieldInfo fi in c.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance))
                {
                    object v = fi.GetValue(c); var list = v as System.Collections.IEnumerable;
                    Console.WriteLine("    ." + fi.Name + " = " + (v is string || list == null ? Convert.ToString(v) : "[" + string.Join(",", list.Cast<object>().Take(12)) + "]"));
                }
                foreach (int b in c.Bundles.Take(6)) Console.WriteLine("    bundle " + Am.GetBundleEntry(b).Name);
            }
            return 0;
        }
        if (mode == "chunksave")                             // (02.12, the terrain) many chunks: a file of ids, one a line -> outdir/<id>.bin
        {
            int n = 0, missing = 0; long bytes = 0;
            Directory.CreateDirectory(args[2]);
            foreach (string line in File.ReadAllLines(args[1]))
            {
                string id = line.Trim();
                if (id.Length == 0) continue;
                ChunkAssetEntry c = Am.GetChunkEntry(new Guid(id));
                if (c == null) { missing++; continue; }
                string path = Path.Combine(args[2], id + ".bin");
                if (File.Exists(path)) { n++; continue; }
                try { using (Stream s = Am.GetChunk(c)) using (var o = File.Create(path)) { s.CopyTo(o); bytes += o.Length; } n++; }
                catch (Exception ex) { Console.WriteLine("  ! " + id + ": " + ex.Message); }
            }
            Console.WriteLine(n + " chunks saved (" + bytes / 1048576 + " MB), " + missing + " not in the game's catalog");
            return 0;
        }
        if (mode == "chunkget")                              // a chunk's bytes to a file
        {
            ChunkAssetEntry c = Am.GetChunkEntry(new Guid(args[1]));
            using (Stream s = Am.GetChunk(c)) using (var o = File.Create(args[2])) s.CopyTo(o);
            Console.WriteLine(args[1] + " -> " + args[2] + " (" + new FileInfo(args[2]).Length + " B)");
            return 0;
        }
        if (mode == "terraintable")                          // (02.12) the streaming tree's chunk table: 16-byte id + 7 bytes, each chunk's size
        {
            byte[] data = File.ReadAllBytes(args[1]);
            int start = Convert.ToInt32(args[2], 16);
            var buf = new byte[16];
            using (var w = new StreamWriter(args[3]))
                for (int o = start; o + 23 <= data.Length; o += 23)
                {
                    Buffer.BlockCopy(data, o, buf, 0, 16);
                    var g = new Guid(buf);
                    ChunkAssetEntry c = Am.GetChunkEntry(g);
                    long size = -1;
                    if (c != null) { try { using (var s = Am.GetChunk(c)) size = s.Length; } catch { } }
                    w.WriteLine(string.Format("{0:x}|{1}|{2}|{3}", o, g, BitConverter.ToString(data, o + 16, 7), size));
                }
            Console.WriteLine("-> " + args[3]);
            return 0;
        }
        if (mode == "chunkscan")                             // (02.12, the terrain) chunk ids a binary file names, at any byte
        {
            byte[] data = File.ReadAllBytes(args[1]);
            int hits = 0; long bytes = 0;
            var seen = new HashSet<Guid>();
            var buf = new byte[16];
            for (int o = 0; o + 16 <= data.Length; o++)
            {
                Buffer.BlockCopy(data, o, buf, 0, 16);       // (a Skip/Take here was quadratic: minutes per MB)
                var g = new Guid(buf);
                if (g == Guid.Empty || seen.Contains(g)) continue;
                ChunkAssetEntry c = Am.GetChunkEntry(g);
                if (c == null) continue;
                seen.Add(g); hits++; bytes += c.Size;
                if (hits <= 12) Console.WriteLine(string.Format("  @{0:x}: chunk {1} size {2} logical {3} bundles {4}", o, g, c.Size, c.LogicalSize, c.Bundles.Count));
            }
            Console.WriteLine(hits + " chunks named, " + bytes + " B");
            return 0;
        }
        if (mode == "bundlesof")                             // (02.12, the R18 freeze) the bundles an ebx is in, from the game
        {
            foreach (string name in args.Skip(1))
            {
                EbxAssetEntry e = Am.GetEbxEntry(name);
                if (e == null) { Console.WriteLine(name + ": none"); continue; }
                var names = e.Bundles.Select(b => Am.GetBundleEntry(b).Name).ToList();
                Console.WriteLine(string.Format("{0} ({1}): {2} bundles: {3}{4}", name, e.Type, names.Count, string.Join(", ", names.Take(8)), names.Count > 8 ? ", ..." : ""));
            }
            return 0;
        }
        if (mode == "resget")                                // a res's bytes to a file, and its meta
        {
            ResAssetEntry re = Am.GetResEntry(args[1]);
            using (Stream s = Am.GetRes(re)) using (var o = File.Create(args[2])) s.CopyTo(o);
            Console.WriteLine(re.Name + " -> " + args[2] + " (" + new FileInfo(args[2]).Length + " B) meta " + BitConverter.ToString(re.ResMeta ?? new byte[0]) + " bundles " + string.Join(",", re.Bundles.Select(b => Am.GetBundleEntry(b).Name)));
            return 0;
        }
        if (mode == "restypes")                              // res types: count, size, examples (a name pattern narrows it)
        {
            var re = new System.Text.RegularExpressions.Regex(args.Length > 1 ? args[1] : ".", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            foreach (var g in Am.EnumerateRes().Where(r => re.IsMatch(r.Name)).GroupBy(r => r.Type + " " + ((uint)r.ResType).ToString("X8")).OrderByDescending(g => g.Count()))
                Console.WriteLine(string.Format("{0,6}  {1,-28} {2,10} B  e.g. {3}", g.Count(), g.Key, g.Sum(r => r.Size), string.Join(", ", g.Take(3).Select(r => r.Name))));
            return 0;
        }
        if (mode == "sizes")                                 // blueprints (a file, one a line): type, mesh box, in the layer's bundle or not
        {
            var target = new HashSet<int>(Am.GetEbxEntry(args[2]).Bundles);
            var cache = new Dictionary<Guid, float[]>();
            foreach (string line in File.ReadAllLines(args[1]))
            {
                string n = line.Trim();
                if (n.Length == 0 || n.StartsWith("#")) continue;
                EbxAssetEntry e = Am.GetEbxEntry(n);
                if (e == null) { Console.WriteLine("MISSING " + n); continue; }
                float[] b = MeshBoxCached(e, cache);
                Console.WriteLine(string.Format(System.Globalization.CultureInfo.InvariantCulture,
                    "{0}|{1}|{2}|{3}", n, e.Type, e.Bundles.Any(target.Contains) ? "local" : "bring",
                    b == null ? "?" : string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:0.0}|{1:0.0}|{2:0.0}|{3:0.0}|{4:0.0}|{5:0.0}", b[0], b[1], b[2], b[3], b[4], b[5])));
            }
            return 0;
        }
        if (mode == "roadrefs")                              // (02.12) where the road parts stand: layer|part|trans|right|up|forward
        {
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            var re = new System.Text.RegularExpressions.Regex(args[1], System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (var w = new StreamWriter(args[2]))
                foreach (EbxAssetEntry layer in Am.EnumerateEbx("WorldPartData", false, false, true, ""))
                {
                    if (!re.IsMatch(layer.Name) || !seen.Add(layer.Name)) continue;
                    foreach (object o in Am.GetEbx(layer, false).Objects)
                    {
                        if (o.GetType().Name != "ReferenceObjectData") continue;
                        var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                        if (pr.Type != FrostySdk.IO.PointerRefType.External) continue;
                        EbxAssetEntry bp = Am.GetEbxEntry(pr.External.FileGuid);
                        if (bp == null || !bp.Name.StartsWith("Levels/HP2/Roads/", StringComparison.OrdinalIgnoreCase)) continue;
                        dynamic t = ((dynamic)o).BlueprintTransform;
                        Func<dynamic, string> v = q => string.Format(inv, "{0:0.######},{1:0.######},{2:0.######}", (float)q.x, (float)q.y, (float)q.z);
                        w.WriteLine(layer.Name + "|" + bp.Name + "|" + v(t.trans) + "|" + v(t.right) + "|" + v(t.up) + "|" + v(t.forward));
                    }
                }
            Console.WriteLine("-> " + args[2]);
            return 0;
        }
        if (mode == "areas")                                 // (02.12) every area's walls, out-of-bounds rule, streaming zones -> JSON
        {
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            var re = new System.Text.RegularExpressions.Regex("collisionwalls|outofbounds|streaming_schematic", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (var w = new StreamWriter(args[1]))
            {
                w.WriteLine("[");
                bool first = true;
                foreach (EbxAssetEntry layer in Am.EnumerateEbx("WorldPartData", false, false, true, "").OrderBy(e => e.Name))
                {
                    if (!re.IsMatch(layer.Name) || !seen.Add(layer.Name)) continue;
                    EbxAsset la = Am.GetEbx(layer, false);
                    var items = new List<string>();
                    foreach (object o in la.Objects)
                    {
                        string tn = o.GetType().Name;
                        string guid = ((dynamic)o).GetInstanceGuid().ToString();
                        if (tn.EndsWith("VectorShapeData"))
                        {
                            dynamic sh = o;
                            var pts = new List<string>();
                            foreach (dynamic pt in (System.Collections.IEnumerable)sh.Points) pts.Add(string.Format(inv, "[{0:0.0},{1:0.0},{2:0.0}]", (float)pt.x, (float)pt.y, (float)pt.z));
                            items.Add(string.Format(inv, "{{\"type\":\"{0}\",\"guid\":\"{1}\",\"height\":{2:0.0},\"points\":[{3}]}}", tn, guid, (float)sh.Height, string.Join(",", pts)));
                        }
                        else if (tn == "VectorShapePhysicsEntityData")
                        {
                            var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Asset;
                            EbxAssetEntry ae = pr.Type == FrostySdk.IO.PointerRefType.External ? Am.GetEbxEntry(pr.External.FileGuid) : null;
                            items.Add(string.Format("{{\"type\":\"{0}\",\"guid\":\"{1}\",\"asset\":\"{2}\"}}", tn, guid, ae == null ? "" : ae.Name));
                        }
                        else if (tn == "OutOfBoundsEntityData" || tn.StartsWith("RaceStream") || tn.EndsWith("TriggerEntityData"))
                            items.Add(string.Format("{{\"type\":\"{0}\",\"guid\":\"{1}\"}}", tn, guid));
                    }
                    PropertyInfo en = la.RootObject.GetType().GetProperty("Enabled");
                    w.WriteLine((first ? "" : ",") + string.Format("{{\"layer\":\"{0}\",\"enabled\":{1},\"items\":[{2}]}}", layer.Name.ToLowerInvariant(),
                        en == null ? "true" : en.GetValue(la.RootObject).ToString().ToLowerInvariant(), string.Join(",", items)));
                    first = false;
                }
                w.WriteLine("]");
            }
            Console.WriteLine("-> " + args[1]);
            return 0;
        }
        if (mode == "shapes")                                // a layer's vector shapes (the collision walls): index|height|x,y,z;x,y,z...
        {
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            int i = 0;
            foreach (object o in Am.GetEbx(Am.GetEbxEntry(args[1]), false).Objects)
            {
                if (!o.GetType().Name.EndsWith("VectorShapeData")) continue;
                dynamic s = o;
                var pts = new List<string>();
                foreach (dynamic p in (System.Collections.IEnumerable)s.Points) pts.Add(string.Format(inv, "{0:0.0},{1:0.0},{2:0.0}", (float)p.x, (float)p.y, (float)p.z));
                Console.WriteLine(string.Format(inv, "{0}|{1}|{2}|{3}", i++, (float)s.Height, s.GetInstanceGuid(), string.Join(";", pts)));
            }
            return 0;
        }
        if (mode == "terrain") return Terrain(args[1], args[2]);
        if (mode == "rescmp")                                // a res in a mod against the game's own
        {
            using (var fs = new FileStream(args[1], FileMode.Open, FileAccess.Read))
            {
                var reader = new Frosty.Core.IO.FrostyModReader(fs);
                reader.ReadModDetails();
                foreach (var res in reader.ReadResources())
                {
                    if (res.Type.ToString() != "Res" || !res.Name.EndsWith(args[2], StringComparison.OrdinalIgnoreCase)) continue;
                    byte[] mod; using (var s = Rm.GetResourceData(reader.GetResourceData(res))) { var mm = new MemoryStream(); s.CopyTo(mm); mod = mm.ToArray(); }
                    byte[] orig; using (var s = Am.GetRes(Am.GetResEntry(res.Name))) { var mm = new MemoryStream(); s.CopyTo(mm); orig = mm.ToArray(); }
                    Console.WriteLine(res.Name + ": mod " + mod.Length + " B, game " + orig.Length + " B");
                    Console.WriteLine("  game: " + BitConverter.ToString(orig, 0, Math.Min(orig.Length, 128)));
                    Console.WriteLine("  mod:  " + BitConverter.ToString(mod, 0, Math.Min(mod.Length, 128)));
                    var diff = Enumerable.Range(0, Math.Min(mod.Length, orig.Length)).Where(i => mod[i] != orig[i]).Take(20).ToList();
                    Console.WriteLine("  differing bytes at: " + string.Join(",", diff));
                }
            }
            return 0;
        }
        if (mode == "texinfo")
        {
            Frosty.Core.App.AssetManager = Am;
            dynamic tex = Am.GetEbx(Am.GetEbxEntry(args[1]), false).RootObject;
            ResAssetEntry re = Am.GetResEntry((ulong)tex.Resource);
            var tx = Am.GetResAs<FrostySdk.Resources.Texture>(re);
            ChunkAssetEntry ce = Am.GetChunkEntry(tx.ChunkId);
            long len; using (var s = Am.GetChunk(ce)) len = s.Length;
            Console.WriteLine(string.Format("{0}: {1}x{2} format {3} mips {4} firstMip {5} chunkSize {6} (chunk data {7} B) firstMipOffset {8} secondMipOffset {9} mipSizes [{10}] resMeta {11}",
                args[1], tx.Width, tx.Height, ((dynamic)tx).PixelFormat, tx.MipCount, tx.FirstMip, tx.ChunkSize, len, tx.FirstMipOffset, tx.SecondMipOffset,
                string.Join(",", tx.MipSizes.Take(tx.MipCount)), BitConverter.ToString((byte[])((dynamic)re).ResMeta)));
            foreach (var p in PlacedIn(args[2]).Where(p => p.Bp.EndsWith(args[3], StringComparison.OrdinalIgnoreCase)).Take(3))
                Console.WriteLine("  placed in " + p.Layer + ": radiosity " + ((dynamic)p.Obj).RadiosityTypeOverride + " castRVM " + ((dynamic)p.Obj).CastRVMEnable);
            dynamic mesh = Am.GetEbx(Am.GetEbxEntry(args[4]), false).RootObject;
            Console.WriteLine("  mesh enlighten " + mesh.EnlightenType);
            return 0;
        }
        if (mode == "chunkinfo")
        {
            ChunkAssetEntry c = Am.GetChunkEntry(new Guid(args[1]));
            if (c == null) { Console.WriteLine("not found"); return 1; }
            Console.WriteLine(string.Format("chunk {0}: size {1} logical {2}+{3} range {4}..{5} toc {6} special {7} inline {8} sha1 {9} location {10} bundles {11}",
                c.Id, c.Size, c.LogicalOffset, c.LogicalSize, c.RangeStart, c.RangeEnd, c.IsTocChunk, c.TocChunkSpecialHack, c.IsInline, c.Sha1, c.Location, c.Bundles.Count));
            try { using (var s = Am.GetChunk(c)) Console.WriteLine("  readable: " + (s == null ? "null" : s.Length + " B")); } catch (Exception ex) { Console.WriteLine("  read: " + ex.GetType().Name + " " + ex.Message); }
            foreach (var mf in Fs.ProcessManifestChunks().Where(x => x.Id == c.Id).Take(2)) Console.WriteLine("  in the manifest (toc-wide): " + mf.Id + " size " + mf.Size);
            return 0;
        }
        if (mode == "chunks")                                // a blueprint's meshes' and textures' chunks: toc or bundle, which bundles
        {
            Frosty.Core.App.AssetManager = Am;
            var seen = new HashSet<Guid>(); var stack = new Stack<EbxAssetEntry>(); stack.Push(Am.GetEbxEntry(args[1]));
            var meshes = new List<EbxAssetEntry>();
            while (stack.Count > 0) { var e = stack.Pop(); if (e == null || !seen.Add(e.Guid) || e.Bundles.Any(IsGlobal)) continue; if (e.Type.EndsWith("MeshAsset")) meshes.Add(e); foreach (Guid d in e.EnumerateDependencies()) stack.Push(Am.GetEbxEntry(d)); }
            Func<Guid, string> show = id =>
            {
                ChunkAssetEntry c = Am.GetChunkEntry(id);
                return c == null ? id + " NOT FOUND" : string.Format("{0} toc {1} size {2} firstMip {3} h32 {4:X} bundles [{5}]", id, c.IsTocChunk, c.Size, c.FirstMip, c.H32,
                    string.Join(", ", c.Bundles.Select(b => Am.GetBundleEntry(b).Name)));
            };
            foreach (var me in meshes)
            {
                dynamic mesh = Am.GetEbx(me, false).RootObject;
                var ms = Am.GetResAs<MeshSetPlugin.Resources.MeshSet>(Am.GetResEntry((ulong)mesh.MeshSetResource));
                for (int l = 0; l < ms.Lods.Count; l++)
                    Console.WriteLine("  mesh " + me.Name.Substring(me.Name.LastIndexOf('/') + 1) + " lod" + l + ": " + (ms.Lods[l].ChunkId == Guid.Empty ? "inline" : show(ms.Lods[l].ChunkId)));
            }
            foreach (var te in Am.EnumerateEbx("TextureAsset", false, false, true, "").Where(e => e.Name.StartsWith(args[2], StringComparison.OrdinalIgnoreCase)))
            {
                dynamic tex = Am.GetEbx(te, false).RootObject;
                var tx = Am.GetResAs<FrostySdk.Resources.Texture>(Am.GetResEntry((ulong)tex.Resource));
                Console.WriteLine("  texture " + te.Name.Substring(te.Name.LastIndexOf('/') + 1) + ": " + show(tx.ChunkId));
            }
            return 0;
        }
        if (mode == "roadmesh") return RoadMesh(args[1], args[2]);
        if (mode == "deps") return Deps(args[1], args[2]);
        if (mode == "groups") return Groups(args[1], args[2]);
        if (mode == "place") return Place(args[1], args[2], args[3]);
        if (mode == "town") return Town(args[1], args[2], args[3]);
        if (mode == "dump")                                  // a layer's references: name, position, yaw
        {
            foreach (var p in PlacedIn(args[1]).Where(p => p.Layer.Equals(args[1], StringComparison.OrdinalIgnoreCase)))
            {
                dynamic t = ((dynamic)p.Obj).BlueprintTransform;
                double yaw = Math.Atan2((float)t.forward.x, (float)t.forward.z) * 180 / Math.PI;
                Console.WriteLine(string.Format("  ({0:0.0} {1:0.0} {2:0.0}) yaw {3:0} up ({4:0.00} {5:0.00} {6:0.00})  {7}", p.X, p.Y, p.Z, yaw,
                    (float)t.up.x, (float)t.up.y, (float)t.up.z, p.Bp.Substring(p.Bp.LastIndexOf('/') + 1)));
            }
            return 0;
        }
        if (mode == "around")
        {
            var all = PlacedIn(args[1]);
            float x = float.Parse(args[2], System.Globalization.CultureInfo.InvariantCulture), z = float.Parse(args[3], System.Globalization.CultureInfo.InvariantCulture);
            foreach (var p in all.OrderBy(p => (p.X - x) * (p.X - x) + (p.Z - z) * (p.Z - z)).Take(25))
                Console.WriteLine(string.Format("  {0,5:0} m  y {1:0.0}  {2}  [{3}]", Math.Sqrt((p.X - x) * (p.X - x) + (p.Z - z) * (p.Z - z)), p.Y,
                    p.Bp.Substring(p.Bp.LastIndexOf('/') + 1), p.Layer.Substring(p.Layer.LastIndexOf('/') + 1)));
            return 0;
        }
        if (mode == "survey") return Survey(args[1], args.Length > 2 ? args[2] : "");
        if (mode == "where") return Where(args[1], args.Length > 2 ? args[2] : "");
        if (mode == "build") return Build(args[1], args[2], args[3]);
        Console.WriteLine("modes: explore | layer <name> | ids <layer> | build <layer> <part blueprint> <out.fbmod>");
        return 1;
    }

    // the layer's objects: type, instance guid, Flags (its index in the blueprint, low bits)
    static int Ids(string name)
    {
        EbxAsset asset = Am.GetEbx(Am.GetEbxEntry(name), false);
        dynamic root = asset.RootObject;
        Console.WriteLine("root " + root.GetType().Name + " guid " + ((dynamic)root).GetInstanceGuid() + " objects in its list " + ((System.Collections.IList)root.Objects).Count);
        int n = 0;
        foreach (object o in asset.Objects)
        {
            dynamic dc = o;
            string flags = "";
            try { flags = "flags 0x" + ((uint)((dynamic)o).Flags).ToString("X8"); } catch { }
            if (n++ < 25 || o.GetType().Name != "ReferenceObjectData")
                Console.WriteLine(string.Format("  {0,-28} {1}  {2}", o.GetType().Name, dc.GetInstanceGuid(), flags));
        }
        Console.WriteLine(n + " objects");
        return 0;
    }

    // (02.12, the maintainer: "make me a simple road A") a copy of one road part, turned 90 degrees
    // about its own centre and lifted 15 cm: a new road across the old one, with the part's own
    // collision. Written as a Frosty mod.
    static int Build(string layerName, string partName, string outPath)
    {
        EbxAssetEntry layerEntry = Am.GetEbxEntry(layerName);
        EbxAssetEntry part = Am.GetEbxEntry(partName);
        if (layerEntry == null || part == null) { Console.WriteLine("no layer or part"); return 1; }
        EbxAsset asset = Am.GetEbx(layerEntry, false);
        dynamic root = asset.RootObject;
        object original = null;
        uint maxIndex = 0;
        foreach (object o in asset.Objects)
        {
            try { maxIndex = Math.Max(maxIndex, (uint)((dynamic)o).GetInstanceGuid().InternalId); } catch { }
            if (o.GetType().Name != "ReferenceObjectData") continue;
            var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
            if (pr.Type == FrostySdk.IO.PointerRefType.External && pr.External.FileGuid == part.Guid) original = o;
        }
        if (original == null) { Console.WriteLine("the part is not in that layer"); return 1; }
        dynamic src = original;
        dynamic copy = TypeLibrary.CreateObject("ReferenceObjectData");
        foreach (PropertyInfo p in original.GetType().GetProperties())
            if (p.CanWrite && p.Name != "BlueprintTransform") p.SetValue(copy, p.GetValue(original));
        dynamic t = TypeLibrary.CreateObject("LinearTransform");
        t.right = Vec(0f, 0f, -1f);
        t.up = Vec(0f, 1f, 0f);
        t.forward = Vec(1f, 0f, 0f);
        t.trans = Vec((float)src.BlueprintTransform.trans.x, (float)src.BlueprintTransform.trans.y + 0.15f,
                      (float)src.BlueprintTransform.trans.z);
        copy.BlueprintTransform = t;
        uint flags = (uint)src.Flags;
        copy.Flags = flags;                                  // as Frosty's own duplicate: unchanged
        copy.SetInstanceGuid(new FrostySdk.Ebx.AssetClassGuid((int)maxIndex + 1));   // the next internal id
        asset.AddObject(copy, false);
        root.Objects.Add(new FrostySdk.Ebx.PointerRef(copy));
        Am.ModifyEbx(layerName, asset);
        Console.WriteLine(string.Format("added: {0} at {1} turned 90 deg, flags 0x{2:X8} (original 0x{3:X8}), modified ebx {4}",
            part.Name, V(t.trans), (uint)copy.Flags, flags, Am.GetModifiedCount()));

        Frosty.Core.App.AssetManager = Am;
        Frosty.Core.App.FileSystem = Fs;
        Frosty.Core.App.ResourceManager = Rm;
        Frosty.Core.App.Logger = new ConsoleLog();
        Frosty.Core.Config.Load(Path.Combine(Path.GetDirectoryName(Directory.GetCurrentDirectory()), "editor_config.json"));   // a copy
        Frosty.Core.App.SelectedProfile = "NFS14";
        Frosty.Core.App.PluginManager = new Frosty.Core.PluginManager(new ConsoleLog(), Frosty.Core.PluginManagerType.Editor);   // no plugins: a plain ebx needs no custom handler
        var project = new Frosty.Core.FrostyProject();
        project.ModSettings.Title = "TurboRivals test road";
        project.ModSettings.Author = "TurboRivals";
        project.ModSettings.Category = "Map";
        project.ModSettings.Version = "0.1";
        project.ModSettings.Description = "A test: one desert road part copied across the road it belongs to.";
        project.WriteToMod(outPath, project.ModSettings, false, System.Threading.CancellationToken.None);
        Console.WriteLine("mod written: " + outPath + " (" + new FileInfo(outPath).Length + " B)");
        try { project.Save(Path.ChangeExtension(outPath, ".fbproject"), true); Console.WriteLine("project saved too"); }
        catch (Exception ex) { Console.WriteLine("(project not saved: " + ex.GetType().Name + " " + ex.Message + ")"); }
        return 0;
    }

    // (02.12) objects from a plan, one a line: layer|blueprint|x|y|z|yaw in degrees. Each a copy of a
    // reference to that blueprint already in that layer (so its assets are in the layer's bundle),
    // turned about the vertical only; written as one Frosty mod
    static int Place(string planPath, string outPath, string title)
    {
        var assets = new Dictionary<string, EbxAsset>(StringComparer.OrdinalIgnoreCase);
        var nextId = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        int added = 0;
        foreach (string raw in File.ReadAllLines(planPath))
        {
            string line = raw.Trim();
            if (line.Length == 0 || line.StartsWith("#")) continue;
            string[] f = line.Split('|');
            string layerName = f[0], bpName = f[1];
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            float x = float.Parse(f[2], inv), y = float.Parse(f[3], inv), z = float.Parse(f[4], inv), yaw = float.Parse(f[5], inv);
            EbxAsset asset;
            if (!assets.TryGetValue(layerName, out asset))
            {
                asset = Am.GetEbx(Am.GetEbxEntry(layerName), false);
                assets[layerName] = asset;
                int max = 0;
                foreach (object o in asset.Objects) { try { max = Math.Max(max, (int)((dynamic)o).GetInstanceGuid().InternalId); } catch { } }
                nextId[layerName] = max + 1;
            }
            EbxAssetEntry bp = Am.GetEbxEntry(bpName);
            object template = null;
            foreach (object o in asset.Objects)
            {
                if (o.GetType().Name != "ReferenceObjectData") continue;
                var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                if (bp != null && pr.Type == FrostySdk.IO.PointerRefType.External && pr.External.FileGuid == bp.Guid) { template = o; break; }
            }
            if (template == null) { Console.WriteLine("SKIP (not in that layer): " + line); continue; }
            dynamic copy = TypeLibrary.CreateObject("ReferenceObjectData");
            foreach (PropertyInfo p in template.GetType().GetProperties())
                if (p.CanWrite && p.Name != "BlueprintTransform") p.SetValue(copy, p.GetValue(template));
            double a = yaw * Math.PI / 180;
            dynamic t = TypeLibrary.CreateObject("LinearTransform");
            t.right = Vec((float)Math.Cos(a), 0f, (float)-Math.Sin(a));
            t.up = Vec(0f, 1f, 0f);
            t.forward = Vec((float)Math.Sin(a), 0f, (float)Math.Cos(a));
            t.trans = Vec(x, y, z);
            copy.BlueprintTransform = t;
            copy.SetInstanceGuid(new FrostySdk.Ebx.AssetClassGuid(nextId[layerName]++));
            asset.AddObject(copy, false);
            ((dynamic)asset.RootObject).Objects.Add(new FrostySdk.Ebx.PointerRef(copy));
            added++;
            Console.WriteLine(string.Format("  + {0} at ({1:0.0} {2:0.0} {3:0.0}) yaw {4:0} in {5}", bp.Name.Substring(bp.Name.LastIndexOf('/') + 1),
                x, y, z, yaw, layerName.Substring(layerName.LastIndexOf('/') + 1)));
        }
        foreach (var kv in assets) Am.ModifyEbx(kv.Key, kv.Value);
        Console.WriteLine(added + " objects in " + assets.Count + " layers, modified ebx " + Am.GetModifiedCount());
        Frosty.Core.App.AssetManager = Am;
        Frosty.Core.App.FileSystem = Fs;
        Frosty.Core.App.ResourceManager = Rm;
        Frosty.Core.App.Logger = new ConsoleLog();
        Frosty.Core.Config.Load(Path.Combine(Path.GetDirectoryName(Directory.GetCurrentDirectory()), "editor_config.json"));
        Frosty.Core.App.SelectedProfile = "NFS14";
        Frosty.Core.App.PluginManager = new Frosty.Core.PluginManager(new ConsoleLog(), Frosty.Core.PluginManagerType.Editor);
        var project = new Frosty.Core.FrostyProject();
        project.ModSettings.Title = title;
        project.ModSettings.Author = "TurboRivals";
        project.ModSettings.Category = "Map";
        project.ModSettings.Version = "0.1";
        project.ModSettings.Description = "A test: houses and trailers copied from the area, along the road.";
        project.WriteToMod(outPath, project.ModSettings, false, System.Threading.CancellationToken.None);
        Console.WriteLine("mod written: " + outPath + " (" + new FileInfo(outPath).Length + " B)");
        try { project.Save(Path.ChangeExtension(outPath, ".fbproject"), true); } catch (Exception ex) { Console.WriteLine("(no project: " + ex.Message + ")"); }
        return 0;
    }

    // (02.12) everything placed under a prefix - the static model groups' instances (rocks, bushes,
    // fences... merged by the game) and the references - as CSV: kind,layer,name,x,y,z,yaw,minY,maxY,
    // sizeX,sizeZ. The groups' instances stand on the ground: a map of the terrain's height.
    static int Groups(string prefix, string outCsv)
    {
        var boxes = new Dictionary<Guid, float[]>();
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        int groups = 0, rows = 0;
        using (var w = new StreamWriter(outCsv))
        {
            w.WriteLine("kind,layer,name,x,y,z,yaw,minY,maxY,sizeX,sizeZ");
            foreach (string type in new[] { "WorldPartData", "SubWorldData" })
                foreach (EbxAssetEntry layer in Am.EnumerateEbx(type, false, false, true, ""))
                {
                    if (!layer.Name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                    string ln = layer.Name.Substring(layer.Name.LastIndexOf('/') + 1);
                    foreach (object o in Am.GetEbx(layer, false).Objects)
                    {
                        string tn = o.GetType().Name;
                        if (tn == "StaticModelGroupEntityData")
                        {
                            groups++;
                            foreach (dynamic m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                            {
                                var mr = (FrostySdk.Ebx.PointerRef)m.MeshAsset;
                                var tr = (FrostySdk.Ebx.PointerRef)m.MemberType;
                                EbxAssetEntry mesh = mr.Type == FrostySdk.IO.PointerRefType.External ? Am.GetEbxEntry(mr.External.FileGuid) : null;
                                EbxAssetEntry mt = tr.Type == FrostySdk.IO.PointerRefType.External ? Am.GetEbxEntry(tr.External.FileGuid) : null;
                                string name = mt != null ? mt.Name : mesh != null ? mesh.Name : "?";
                                float[] box = mesh == null ? null : BoxOfMesh(mesh, boxes);
                                foreach (dynamic t in (System.Collections.IEnumerable)m.InstanceTransforms)
                                    w.WriteLine(Row("group", ln, name, t, box, inv));
                                rows += ((System.Collections.ICollection)m.InstanceTransforms).Count;
                            }
                        }
                        else if (tn.EndsWith("ReferenceObjectData"))
                        {
                            var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                            if (pr.Type != FrostySdk.IO.PointerRefType.External) continue;
                            EbxAssetEntry bp = Am.GetEbxEntry(pr.External.FileGuid);
                            if (bp == null) continue;
                            w.WriteLine(Row("ref", ln, bp.Name, ((dynamic)o).BlueprintTransform, MeshBoxCached(bp, boxes), inv));
                            rows++;
                        }
                    }
                }
        }
        Console.WriteLine(groups + " groups, " + rows + " rows -> " + outCsv);
        return 0;
    }

    static string Row(string kind, string layer, string name, dynamic t, float[] box, IFormatProvider inv)
    {
        double yaw = Math.Atan2((float)t.forward.x, (float)t.forward.z) * 180 / Math.PI;
        return string.Format(inv, "{0},{1},{2},{3:0.0},{4:0.00},{5:0.0},{6:0},{7},{8},{9},{10}", kind, layer, name.Replace(",", ";"),
            (float)t.trans.x, (float)t.trans.y, (float)t.trans.z, yaw,
            box == null ? "" : box[1].ToString("0.0", inv), box == null ? "" : box[4].ToString("0.0", inv),
            box == null ? "" : (box[3] - box[0]).ToString("0.0", inv), box == null ? "" : (box[5] - box[2]).ToString("0.0", inv));
    }

    static float[] BoxOfMesh(EbxAssetEntry meshEntry, Dictionary<Guid, float[]> cache)
    {
        float[] box;
        if (cache.TryGetValue(meshEntry.Guid, out box)) return box;
        try
        {
            dynamic mesh = Am.GetEbx(meshEntry, false).RootObject;
            ResAssetEntry res = Am.GetResEntry((ulong)mesh.MeshSetResource);
            using (Stream s = Am.GetRes(res))
            using (var br = new BinaryReader(s))
            {
                var f = new float[8];
                for (int k = 0; k < 8; k++) f[k] = br.ReadSingle();
                box = new[] { f[0], f[1], f[2], f[4], f[5], f[6] };
            }
        }
        catch { box = null; }
        cache[meshEntry.Guid] = box;
        return box;
    }

    static float[] MeshBoxCached(EbxAssetEntry blueprint, Dictionary<Guid, float[]> cache)
    {
        float[] box;
        if (cache.TryGetValue(blueprint.Guid, out box)) return box;
        try
        {
            dynamic bp = Am.GetEbx(blueprint, false).RootObject;
            dynamic smed = ((FrostySdk.Ebx.PointerRef)bp.Object).Internal;
            var meshRef = (FrostySdk.Ebx.PointerRef)smed.Mesh;
            box = BoxOfMesh(Am.GetEbxEntry(meshRef.External.FileGuid), cache);
        }
        catch { box = null; }
        cache[blueprint.Guid] = box;
        return box;
    }

    // (02.12) what a blueprint needs from its bundle: its ebx and theirs (recursively), the resources
    // their ResourceRefs name - each marked whether the target layer's bundles hold it already
    static int Deps(string bpName, string layerName)
    {
        Console.WriteLine("profile MustAddChunks " + ProfilesLibrary.MustAddChunks + ", layer bundles: " +
            string.Join(", ", Am.GetEbxEntry(layerName).Bundles.Select(b => Am.GetBundleEntry(b).Name)));
        var target = new HashSet<int>(Am.GetEbxEntry(layerName).Bundles);
        var seen = new HashSet<Guid>();
        var stack = new Stack<EbxAssetEntry>();
        stack.Push(Am.GetEbxEntry(bpName));
        int ebx = 0, ebxMissing = 0, res = 0, resMissing = 0;
        while (stack.Count > 0)
        {
            EbxAssetEntry e = stack.Pop();
            if (e == null || !seen.Add(e.Guid)) continue;
            bool have = e.Bundles.Any(target.Contains);
            ebx++; if (!have) ebxMissing++;
            Console.WriteLine(string.Format("  ebx {0} {1,-22} {2}\n        bundles: {3}", have ? "in " : "ADD", e.Type, e.Name,
                string.Join(", ", e.Bundles.Take(6).Select(b => Am.GetBundleEntry(b).Name)) + (e.Bundles.Count > 6 ? " +" + (e.Bundles.Count - 6) : "")));
            foreach (Guid d in e.EnumerateDependencies()) stack.Push(Am.GetEbxEntry(d));
            foreach (object o in Am.GetEbx(e, false).Objects)
                foreach (PropertyInfo p in o.GetType().GetProperties())
                {
                    if (p.PropertyType.Name != "ResourceRef") continue;
                    ulong rid = (ulong)(dynamic)p.GetValue(o);
                    if (rid == 0) continue;
                    ResAssetEntry r = Am.GetResEntry(rid);
                    if (r == null) continue;
                    bool rhave = r.Bundles.Any(target.Contains);
                    res++; if (!rhave) resMissing++;
                    Console.WriteLine(string.Format("    res {0} {1} ({2} B)", rhave ? "in " : "ADD", r.Name, r.Size));
                }
        }
        Console.WriteLine(string.Format("ebx {0} ({1} to add), res {2} ({3} to add)", ebx, ebxMissing, res, resMissing));
        return 0;
    }

    // (02.12) the terrain itself: the lighting proxies of the terrain (levels/hp2/lighting/terrainproxy/
    // *_terrain_enlightengeo_Mesh) read with the Frosty Editor's mesh parser - their triangles, as
    // float32 x 9 a triangle, into one file, for a map of the ground's height
    static int Terrain(string pattern, string outPath)
    {
        Frosty.Core.App.AssetManager = Am;
        Frosty.Core.App.FileSystem = Fs;
        Frosty.Core.App.ResourceManager = Rm;
        var re = new System.Text.RegularExpressions.Regex(pattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        long tris = 0;
        bool told = false;
        using (var w = new BinaryWriter(File.Create(outPath)))
        {
            foreach (EbxAssetEntry e in Am.EnumerateEbx("RigidMeshAsset", false, false, true, "").Where(e => re.IsMatch(e.Name)).ToList())
            {
                dynamic mesh = Am.GetEbx(e, false).RootObject;
                ResAssetEntry res = Am.GetResEntry((ulong)mesh.MeshSetResource);
                var ms = Am.GetResAs<MeshSetPlugin.Resources.MeshSet>(res);
                var lod = ms.Lods[0];
                byte[] buf;
                if (lod.ChunkId != Guid.Empty)
                    using (var cs = Am.GetChunk(Am.GetChunkEntry(lod.ChunkId))) { var m = new MemoryStream(); cs.CopyTo(m); buf = m.ToArray(); }
                else buf = lod.InlineData;
                int n = 0;
                foreach (var sec in lod.Sections)
                {
                    if (sec.PrimitiveCount == 0) continue;
                    var decl = sec.GeometryDeclDesc[0];
                    FrostySdk.GeometryDeclarationDesc.Element pos = decl.Elements.First(el => el.Usage.ToString().StartsWith("Pos"));
                    int stride = decl.Streams[pos.StreamIndex].VertexStride;
                    if (!told) { Console.WriteLine("  position " + pos.Format + " at +" + pos.Offset + ", stride " + stride + ", index " + lod.IndexUnitSize + " bit"); told = true; }
                    Func<int, float[]> vert = i =>
                    {
                        int o = (int)sec.VertexOffset + i * stride + pos.Offset;
                        string fmt = pos.Format.ToString();
                        if (fmt.StartsWith("Float"))
                            return new[] { BitConverter.ToSingle(buf, o), BitConverter.ToSingle(buf, o + 4), BitConverter.ToSingle(buf, o + 8) };
                        return new[] { Half(buf, o), Half(buf, o + 2), Half(buf, o + 4) };
                    };
                    long ib = lod.VertexBufferSize;
                    int iu = lod.IndexUnitSize / 8;
                    for (int t = 0; t < sec.PrimitiveCount; t++)
                    {
                        for (int k = 0; k < 3; k++)
                        {
                            long at = ib + ((long)sec.StartIndex + t * 3 + k) * iu;
                            int idx = iu == 2 ? BitConverter.ToUInt16(buf, (int)at) : (int)BitConverter.ToUInt32(buf, (int)at);
                            float[] v = vert(idx);
                            w.Write(v[0]); w.Write(v[1]); w.Write(v[2]);
                        }
                        n++;
                    }
                }
                tris += n;
                Console.WriteLine(string.Format("  {0}: {1} triangles, box ({2:0} {3:0} {4:0})..({5:0} {6:0} {7:0})", e.Name.Substring(e.Name.LastIndexOf('/') + 1), n,
                    ms.BoundingBox.min.x, ms.BoundingBox.min.y, ms.BoundingBox.min.z, ms.BoundingBox.max.x, ms.BoundingBox.max.y, ms.BoundingBox.max.z));
            }
        }
        Console.WriteLine(tris + " triangles -> " + outPath);
        return 0;
    }

    // (02.12) the road parts of the layers under a prefix, their meshes' triangles in the world (the
    // part's transform applied): the road and its verges, which the game fitted to the ground. CSV of
    // triangles: part,x1,y1,z1,x2,y2,z2,x3,y3,z3
    static int RoadMesh(string prefix, string outCsv)
    {
        Frosty.Core.App.AssetManager = Am;
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        int parts = 0; long tris = 0;
        using (var w = new StreamWriter(outCsv))
        {
            foreach (var p in PlacedIn(prefix).Where(p => p.Bp.StartsWith("Levels/HP2/Roads/", StringComparison.OrdinalIgnoreCase)))
            {
                dynamic t = ((dynamic)p.Obj).BlueprintTransform;
                float[] R = { (float)t.right.x, (float)t.right.y, (float)t.right.z, (float)t.up.x, (float)t.up.y, (float)t.up.z,
                              (float)t.forward.x, (float)t.forward.y, (float)t.forward.z };
                dynamic bp = Am.GetEbx(Am.GetEbxEntry(p.Bp), false).RootObject;
                dynamic smed = ((FrostySdk.Ebx.PointerRef)bp.Object).Internal;
                EbxAssetEntry meshEntry = Am.GetEbxEntry(((FrostySdk.Ebx.PointerRef)smed.Mesh).External.FileGuid);
                dynamic mesh = Am.GetEbx(meshEntry, false).RootObject;
                var ms = Am.GetResAs<MeshSetPlugin.Resources.MeshSet>(Am.GetResEntry((ulong)mesh.MeshSetResource));
                var lod = ms.Lods[0];
                byte[] buf;
                if (lod.ChunkId != Guid.Empty)
                    using (var cs = Am.GetChunk(Am.GetChunkEntry(lod.ChunkId))) { var m = new MemoryStream(); cs.CopyTo(m); buf = m.ToArray(); }
                else buf = lod.InlineData;
                string name = p.Bp.Substring(p.Bp.LastIndexOf('/') + 1);
                foreach (var sec in lod.Sections)
                {
                    if (sec.PrimitiveCount == 0) continue;
                    var decl = sec.GeometryDeclDesc[0];
                    var pos = decl.Elements.First(el => el.Usage.ToString().StartsWith("Pos"));
                    int stride = decl.Streams[pos.StreamIndex].VertexStride;
                    int iu = lod.IndexUnitSize / 8;
                    for (int tri = 0; tri < sec.PrimitiveCount; tri++)
                    {
                        var sb = new System.Text.StringBuilder(name);
                        for (int k = 0; k < 3; k++)
                        {
                            long at = lod.VertexBufferSize + ((long)sec.StartIndex + tri * 3 + k) * iu;
                            int idx = iu == 2 ? BitConverter.ToUInt16(buf, (int)at) : (int)BitConverter.ToUInt32(buf, (int)at);
                            int o = (int)sec.VertexOffset + idx * stride + pos.Offset;
                            float lx, ly, lz;
                            if (pos.Format.ToString().StartsWith("Float")) { lx = BitConverter.ToSingle(buf, o); ly = BitConverter.ToSingle(buf, o + 4); lz = BitConverter.ToSingle(buf, o + 8); }
                            else { lx = Half(buf, o); ly = Half(buf, o + 2); lz = Half(buf, o + 4); }
                            float wx = p.X + lx * R[0] + ly * R[3] + lz * R[6], wy = p.Y + lx * R[1] + ly * R[4] + lz * R[7], wz = p.Z + lx * R[2] + ly * R[5] + lz * R[8];
                            sb.Append(string.Format(inv, ",{0:0.00},{1:0.00},{2:0.00}", wx, wy, wz));
                        }
                        w.WriteLine(sb.ToString());
                        tris++;
                    }
                }
                parts++;
            }
        }
        Console.WriteLine(parts + " road parts, " + tris + " triangles -> " + outCsv);
        return 0;
    }

    // (02.12) a blueprint's meshes in its own space (lod0), every mesh it depends on: the shape of a
    // jump (where its high end is, how high) before it is placed. CSV: mesh,x1,y1,z1,x2,y2,z2,x3,y3,z3
    static int MeshTris(string bpName, string outCsv)
    {
        Frosty.Core.App.AssetManager = Am;
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        long tris = 0;
        EbxAssetEntry bpe = Am.GetEbxEntry(bpName);
        using (var w = new StreamWriter(outCsv))
            foreach (Guid g in bpe.EnumerateDependencies())
            {
                EbxAssetEntry me = Am.GetEbxEntry(g);
                if (me == null || !me.Type.EndsWith("MeshAsset")) continue;
                dynamic mesh = Am.GetEbx(me, false).RootObject;
                var ms = Am.GetResAs<MeshSetPlugin.Resources.MeshSet>(Am.GetResEntry((ulong)mesh.MeshSetResource));
                var lod = ms.Lods[0];
                byte[] buf;
                if (lod.ChunkId != Guid.Empty)
                    using (var cs = Am.GetChunk(Am.GetChunkEntry(lod.ChunkId))) { var m = new MemoryStream(); cs.CopyTo(m); buf = m.ToArray(); }
                else buf = lod.InlineData;
                string name = me.Name.Substring(me.Name.LastIndexOf('/') + 1);
                foreach (var sec in lod.Sections)
                {
                    if (sec.PrimitiveCount == 0) continue;
                    var decl = sec.GeometryDeclDesc[0];
                    var pos = decl.Elements.First(el => el.Usage.ToString().StartsWith("Pos"));
                    int stride = decl.Streams[pos.StreamIndex].VertexStride;
                    int iu = lod.IndexUnitSize / 8;
                    for (int tri = 0; tri < sec.PrimitiveCount; tri++)
                    {
                        var sb = new System.Text.StringBuilder(name);
                        for (int k = 0; k < 3; k++)
                        {
                            long at = lod.VertexBufferSize + ((long)sec.StartIndex + tri * 3 + k) * iu;
                            int idx = iu == 2 ? BitConverter.ToUInt16(buf, (int)at) : (int)BitConverter.ToUInt32(buf, (int)at);
                            int o = (int)sec.VertexOffset + idx * stride + pos.Offset;
                            float lx, ly, lz;
                            if (pos.Format.ToString().StartsWith("Float")) { lx = BitConverter.ToSingle(buf, o); ly = BitConverter.ToSingle(buf, o + 4); lz = BitConverter.ToSingle(buf, o + 8); }
                            else { lx = Half(buf, o); ly = Half(buf, o + 2); lz = Half(buf, o + 4); }
                            sb.Append(string.Format(inv, ",{0:0.000},{1:0.000},{2:0.000}", lx, ly, lz));
                        }
                        w.WriteLine(sb.ToString());
                        tris++;
                    }
                }
            }
        Console.WriteLine(tris + " triangles -> " + outCsv);
        return 0;
    }

    static float Half(byte[] b, int o)
    {
        int h = BitConverter.ToUInt16(b, o);
        int s = (h >> 15) & 1, ex = (h >> 10) & 0x1F, m = h & 0x3FF;
        float v = ex == 0 ? m / 1024f * (float)Math.Pow(2, -14) : ex == 31 ? float.NaN : (1 + m / 1024f) * (float)Math.Pow(2, ex - 15);
        return s == 1 ? -v : v;
    }

    // (02.12) the maintainer: "normal houses, a small town with a road - in the desert". A building
    // from another region needs its data in this region's bundle: Town places a plan's objects (as
    // Place) and, for a blueprint the layer does not hold, brings it - its ebx and theirs, recursively,
    // and the resources they name, added to the layer's bundles - and its meshes' entries of a
    // MeshVariationDatabase (the textures: Frostbite 2013 keeps them there, per region) copied into
    // the MeshVariationDatabase of the layer's bundle, their textures brought too.
    static HashSet<Guid> brought = new HashSet<Guid>();
    static int skipped = 0;
    static HashSet<int> globals;
    // (02.12, the R18 freeze) what is loaded whenever the target is: the configurations, the vehicles'
    // shared bundles, and every subworld above the target (R18_SL4 <- R18_Master <- Desert <- ROADS <-
    // HP2). An asset already in one of them must not come again in the target's bundle: a second copy
    // of a loaded asset (the desert's destructibles sound patch, its lod groups) froze the game when
    // the village streamed in, as the global audio system did at load in the first test (town v1).
    static string targetSubworld;
    static HashSet<string> blocked;
    static HashSet<string> Blocked()
    {
        if (blocked != null) return blocked;
        blocked = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string path = Environment.GetEnvironmentVariable("BLOCKLIST") ?? "blocklist.txt";
        if (File.Exists(path))
            foreach (string l in File.ReadAllLines(path)) { string t = l.Trim(); if (t.Length > 0 && !t.StartsWith("#")) blocked.Add(t); }
        return blocked;
    }
    static HashSet<Guid> hasDefault = new HashSet<Guid>();   // meshes whose brought variations include the default (hash 0)
    static HashSet<Guid> noDefault = new HashSet<Guid>();    // blueprints with a mesh that has only coloured variations
    static Dictionary<Guid, List<EbxAssetEntry>> placedVariations = new Dictionary<Guid, List<EbxAssetEntry>>();
    static Dictionary<Guid, int> variationTurn = new Dictionary<Guid, int>();
    static Dictionary<Guid, int> placedCount = new Dictionary<Guid, int>();

    // (02.12, the R18 freeze found: test B1x2) the object variations the game places a blueprint with
    static List<EbxAssetEntry> PlacedVariations(EbxAssetEntry bp)
    {
        List<EbxAssetEntry> list;
        if (placedVariations.TryGetValue(bp.Guid, out list)) return list;
        var found = new Dictionary<Guid, EbxAssetEntry>();
        int count = 0;
        foreach (string type in new[] { "WorldPartData", "SubWorldData", "LevelData" })
            foreach (EbxAssetEntry layer in Am.EnumerateEbx(type, false, false, true, ""))
            {
                if (!layer.EnumerateDependencies().Contains(bp.Guid)) continue;
                foreach (object o in Am.GetEbx(layer, false).Objects)
                {
                    // a static model group places its members without a ReferenceObjectData each (the old
                    // shacks, the barns): they count as placed too
                    if (o.GetType().Name.Contains("StaticModelGroup"))
                    {
                        try
                        {
                            foreach (dynamic m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                            {
                                var mt = (FrostySdk.Ebx.PointerRef)m.MemberType;
                                if (mt.Type == FrostySdk.IO.PointerRefType.External && mt.External.FileGuid == bp.Guid) count++;
                            }
                        }
                        catch { }
                        continue;
                    }
                    if (!o.GetType().Name.EndsWith("ReferenceObjectData")) continue;
                    var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                    if (pr.Type != FrostySdk.IO.PointerRefType.External || pr.External.FileGuid != bp.Guid) continue;
                    count++;
                    var ov = (FrostySdk.Ebx.PointerRef)((dynamic)o).ObjectVariation;
                    if (ov.Type == FrostySdk.IO.PointerRefType.External && !found.ContainsKey(ov.External.FileGuid))
                    {
                        EbxAssetEntry ve = Am.GetEbxEntry(ov.External.FileGuid);
                        if (ve != null) found[ve.Guid] = ve;
                    }
                }
            }
        list = found.Values.OrderBy(e => e.Name).ToList();
        placedVariations[bp.Guid] = list;
        placedCount[bp.Guid] = count;
        return list;
    }
    static List<uint> variationHashes = new List<uint>();
    static Dictionary<string, HashSet<uint>> usedFlags = new Dictionary<string, HashSet<uint>>(StringComparer.OrdinalIgnoreCase);
    static Random flagRandom = new Random(20261202);           // the same plan gives the same numbers
    static bool IsGlobal(int bid)
    {
        if (globals == null)
        {
            var chain = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "win32/levels/hp2/hp2", "win32/levels/hp2/roads",
                "win32/vehicles/vehiclesharedbundle", "win32/vehicles/vehiclesharedinitialexperiencebundle" };
            if (targetSubworld != null)
                foreach (string sw in Chain(targetSubworld).Skip(1)) chain.Add("win32/" + sw);
            Console.WriteLine("  always loaded with it: " + string.Join(", ", chain.OrderBy(s => s)));
            globals = new HashSet<int>(Am.EnumerateBundles(FrostySdk.Managers.BundleType.None, false).Concat(Am.EnumerateBundles(FrostySdk.Managers.BundleType.SubLevel, false)).Concat(Am.EnumerateBundles(FrostySdk.Managers.BundleType.SharedBundle, false))
                .Where(b => b.Name.StartsWith("win32/configurations/", StringComparison.OrdinalIgnoreCase) || chain.Contains(b.Name))
                .Select(b => Am.GetBundleId(b)));
        }
        return globals.Contains(bid);
    }

    // a subworld and the ones that load it, up to the level: R18_SL4, R18_Master, Desert, ROADS, HP2
    static List<string> Chain(string subworld)
    {
        var parentOf = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string type in new[] { "SubWorldData", "LevelData" })
            foreach (EbxAssetEntry e in Am.EnumerateEbx(type, false, false, true, ""))
                foreach (object o in Am.GetEbx(e, false).Objects)
                    if (o.GetType().Name == "SubWorldReferenceObjectData")
                    {
                        string bn = (string)((dynamic)o).BundleName;
                        if (bn != null && !parentOf.ContainsKey(bn)) parentOf[bn] = e.Name;
                    }
        var list = new List<string>();
        for (string s = subworld; s != null && list.Count < 10; s = parentOf.ContainsKey(s) ? parentOf[s] : null) list.Add(s);
        return list;
    }
    static int bundleAdds = 0;

    static void Bring(EbxAssetEntry root, List<int> bundles)
    {
        var stack = new Stack<EbxAssetEntry>();
        stack.Push(root);
        while (stack.Count > 0)
        {
            EbxAssetEntry e = stack.Pop();
            if (e == null || !brought.Add(e.Guid)) continue;
            // (02.12, the hang at load) what the game holds always - its configuration (the audio
            // system, the mixers) and the level's own bundles - is never brought, nor what it needs:
            // a second audio system in a region's bundle hung the loading
            if (e.Bundles.Any(IsGlobal)) { skipped++; continue; }
            Console.WriteLine("    bring " + e.Type + " " + e.Name);
            // (02.12, the hang dump: the renderer waiting for bldg_housea_Mesh_lod1) a mesh's LODs and a
            // texture's pixels are chunks in the bundles of the region the asset comes from - not in
            // the toc - so they come along too
            try
            {
                if (e.Type.EndsWith("MeshAsset"))
                {
                    dynamic mesh = Am.GetEbx(e, false).RootObject;
                    var ms = Am.GetResAs<MeshSetPlugin.Resources.MeshSet>(Am.GetResEntry((ulong)mesh.MeshSetResource));
                    for (int l = 0; l < ms.Lods.Count; l++) BringChunk(ms.Lods[l].ChunkId, bundles, e.Name + " lod" + l);
                }
                else if (e.Type == "SoundWaveAsset")
                {
                    // (02.12, test B2b1: the market stalls froze R18_SL4's streaming) a sound wave's data is
                    // chunks too: the stalls' crash sound, prop_marketstall_wave, keeps its 123 KB in the
                    // bundles of int_b, r01_sl4... - the wave came without it and the game waited for it.
                    // (The ambient waves' chunks are in no bundle - the game's common store - and worked.)
                    dynamic wave = Am.GetEbx(e, false).RootObject;
                    foreach (dynamic ch in (System.Collections.IEnumerable)wave.Chunks)
                    {
                        ChunkAssetEntry sc = Am.GetChunkEntry((Guid)ch.ChunkId);
                        if (sc != null && sc.Bundles.Count > 0) BringChunk(sc.Id, bundles, e.Name + " sound");
                    }
                }
                else if (e.Type == "TextureAsset")
                {
                    // (02.12, "CreateTexture2D" in the game) a texture's chunk goes with its texture: the
                    // first mip it is loaded from (FirstMip 2 on the houses') and its ranges - the way the
                    // Frosty Editor imports one - and its resource rewritten from it, not as raw bytes
                    dynamic tex = Am.GetEbx(e, false).RootObject;
                    ResAssetEntry tre = Am.GetResEntry((ulong)tex.Resource);
                    var texture = Am.GetResAs<FrostySdk.Resources.Texture>(tre);
                    ChunkAssetEntry tce = Am.GetChunkEntry(texture.ChunkId);
                    if (tce != null && !tce.IsTocChunk && !tce.Bundles.Any(bundles.Contains) && !tce.AddedBundles.Any(bundles.Contains))
                    {
                        byte[] tdata;
                        using (var s = Am.GetChunk(tce)) { var mm = new MemoryStream(); s.CopyTo(mm); tdata = mm.ToArray(); }
                        // as the game's own bundles hold it (HP2.sb, 02.12): the whole chunk (logical offset
                        // 0, its full size), no firstMip - Rivals has none -, and h32 the texture's name
                        // hash, by which the streamer ties the chunk to its texture (0 made it build a 1x1
                        // BC1 placeholder: CreateTexture2D, E_INVALIDARG)
                        Am.ModifyChunk(texture.ChunkId, tdata, null);
                        var me = tce.ModifiedEntry;
                        me.H32 = (int)texture.AssetNameHash; me.FirstMip = -1; me.LogicalOffset = 0; me.LogicalSize = (uint)tdata.Length;
                        me.RangeStart = 0; me.RangeEnd = 0;
                        tce.H32 = (int)texture.AssetNameHash;
                        byte[] traw; using (var s = Am.GetRes(tre)) { var mm = new MemoryStream(); s.CopyTo(mm); traw = mm.ToArray(); }
                        Am.ModifyRes(tre.Name, traw, ((dynamic)tre).ResMeta);
                        foreach (int b in bundles) { tce.AddToBundle(b); bundleAdds++; }
                        foreach (int b in bundles) if (!tre.Bundles.Contains(b) && !tre.AddedBundles.Contains(b)) { tre.AddToBundle(b); bundleAdds++; }
                        chunkAdds++;
                        Console.WriteLine("    texture " + e.Name.Substring(e.Name.LastIndexOf('/') + 1) + ": h32 " + texture.AssetNameHash.ToString("x8") + ", " + tdata.Length + " B");
                    }
                }
            }
            catch (Exception ex) { Console.WriteLine("    (chunks of " + e.Name + ": " + ex.GetType().Name + " " + ex.Message + ")"); }
            if (!e.Bundles.Any(bundles.Contains) && !e.AddedBundles.Any(bundles.Contains))
                foreach (int b in bundles) { e.AddToBundle(b); bundleAdds++; }
            foreach (Guid d in e.EnumerateDependencies()) stack.Push(Am.GetEbxEntry(d));
            foreach (object o in Am.GetEbx(e, false).Objects)
                foreach (PropertyInfo p in o.GetType().GetProperties())
                {
                    if (p.PropertyType.Name != "ResourceRef" || e.Type == "TextureAsset") continue;   // a texture's: above, with its chunk
                    ulong rid = (ulong)(dynamic)p.GetValue(o);
                    ResAssetEntry r = rid == 0 ? null : Am.GetResEntry(rid);
                    if (r != null && !r.Bundles.Any(IsGlobal) && !r.Bundles.Any(bundles.Contains) && !r.AddedBundles.Any(bundles.Contains))
                    {
                        // the mod writer skips a res added to a bundle without data of its own: its own
                        // data again, the same bytes, so it goes into the mod with its added bundle
                        byte[] data;
                        using (var s = Am.GetRes(r)) { var m = new MemoryStream(); s.CopyTo(m); data = m.ToArray(); }
                        Am.ModifyRes(r.Name, data, ((dynamic)r).ResMeta);
                        foreach (int b in bundles) { r.AddToBundle(b); bundleAdds++; }
                    }
                }
        }
    }

    static int chunkAdds = 0;
    static void BringChunk(Guid id, List<int> bundles, string what)
    {
        if (id == Guid.Empty) return;
        ChunkAssetEntry c = Am.GetChunkEntry(id);
        if (c == null) { Console.WriteLine("    chunk " + id + " NOT FOUND (" + what + ")"); return; }
        if (c.IsTocChunk || c.Bundles.Any(bundles.Contains) || c.AddedBundles.Any(bundles.Contains) || c.Bundles.Any(IsGlobal)) return;
        // (02.12, v4) a chunk Frosty knows in no bundle (the meshes' lod0) comes along too: the game may
        // look for it in the region's bundle all the same - a missing lod0 is an empty vertex buffer
        byte[] data;
        using (var s = Am.GetChunk(c)) { var m = new MemoryStream(); s.CopyTo(m); data = m.ToArray(); }
        Am.ModifyChunk(id, data, null);              // its own bytes: the writer skips a chunk without data
        foreach (int b in bundles) { c.AddToBundle(b); bundleAdds++; }
        chunkAdds++;
        Console.WriteLine("    chunk " + what.Substring(what.LastIndexOf('/') + 1) + ": " + data.Length + " B");
    }

    static object DeepCopy(object o)
    {
        if (o == null) return null;
        Type t = o.GetType();
        if (t.IsPrimitive || t.IsEnum || o is string || t.IsValueType) return o;     // PointerRef, CString... are values
        if (o is System.Collections.IList)
        {
            var list = (System.Collections.IList)Activator.CreateInstance(t);
            foreach (object x in (System.Collections.IList)o) list.Add(DeepCopy(x));
            return list;
        }
        object c = Activator.CreateInstance(t);
        foreach (PropertyInfo p in t.GetProperties())
            if (p.CanRead && p.CanWrite && p.GetIndexParameters().Length == 0) p.SetValue(c, DeepCopy(p.GetValue(o)));
        return c;
    }

    static readonly Dictionary<string, EbxAsset> townAssets = new Dictionary<string, EbxAsset>(StringComparer.OrdinalIgnoreCase);

    static EbxAsset Asset(string name)
    {
        EbxAsset a;
        if (!townAssets.TryGetValue(name, out a)) { a = Am.GetEbx(Am.GetEbxEntry(name), false); townAssets[name] = a; }
        return a;
    }

    // the meshes a blueprint brings: their variation entries into the bundle's own database
    static void BringVariations(EbxAssetEntry bp, List<int> bundles)
    {
        EbxAssetEntry target = Am.EnumerateEbx("MeshVariationDatabase", false, false, true, "").FirstOrDefault(m => m.Bundles.Any(bundles.Contains));
        if (target == null) { Console.WriteLine("  (no MeshVariationDatabase in the target bundle)"); return; }
        EbxAsset tAsset = Asset(target.Name);
        dynamic tRoot = tAsset.RootObject;
        var meshes = new List<EbxAssetEntry>();
        var seen = new HashSet<Guid>(); var stack = new Stack<EbxAssetEntry>(); stack.Push(bp);
        while (stack.Count > 0)
        {
            var e = stack.Pop();
            if (e == null || !seen.Add(e.Guid)) continue;
            if (e.Type.EndsWith("MeshAsset")) meshes.Add(e);
            foreach (Guid d in e.EnumerateDependencies()) stack.Push(Am.GetEbxEntry(d));
        }
        var sources = Am.EnumerateEbx("MeshVariationDatabase", false, false, true, "").ToList();
        foreach (var mesh in meshes)
        {
            bool already = false;
            foreach (dynamic en in (System.Collections.IEnumerable)tRoot.Entries)
            {
                var mr = (FrostySdk.Ebx.PointerRef)en.Mesh;
                if (mr.Type == FrostySdk.IO.PointerRefType.External && mr.External.FileGuid == mesh.Guid) { already = true; break; }
            }
            if (already) { Console.WriteLine("  variations of " + mesh.Name + ": in the target already"); continue; }
            // (02.12, the R18 freeze hunt) a mesh whose variations a database loaded always with the target
            // holds already (the old shack's, in the desert's) gets no second set: two loaded databases
            // with one mesh's entries froze and crashed the game (tests B1, B1x)
            var held = sources.FirstOrDefault(m => m.Guid != target.Guid && m.Bundles.Any(IsGlobal) && m.ContainsDependency(mesh.Guid));
            if (held != null) { Console.WriteLine("  variations of " + mesh.Name.Substring(mesh.Name.LastIndexOf('/') + 1) + ": held by " + held.Name + " (always loaded)"); continue; }
            var src = sources.FirstOrDefault(m => m.Guid != target.Guid && m.ContainsDependency(mesh.Guid));
            if (src == null) { Console.WriteLine("  variations of " + mesh.Name + ": NONE found"); continue; }
            int copied = 0;
            foreach (dynamic en in (System.Collections.IEnumerable)((dynamic)Am.GetEbx(src, false).RootObject).Entries)
            {
                var mr = (FrostySdk.Ebx.PointerRef)en.Mesh;
                if (mr.Type != FrostySdk.IO.PointerRefType.External || mr.External.FileGuid != mesh.Guid) continue;
                dynamic copy = DeepCopy(en);
                uint vh = 0; try { vh = (uint)en.VariationAssetNameHash; } catch { }
                if (vh == 0) hasDefault.Add(mesh.Guid);
                variationHashes.Add(vh);
                tRoot.Entries.Add(copy);
                tAsset.AddDependency(mesh.Guid);
                foreach (dynamic mat in (System.Collections.IEnumerable)copy.Materials)
                {
                    foreach (var pr in new[] { (FrostySdk.Ebx.PointerRef)mat.Material, (FrostySdk.Ebx.PointerRef)mat.MaterialVariation })
                        if (pr.Type == FrostySdk.IO.PointerRefType.External) { tAsset.AddDependency(pr.External.FileGuid); Bring(Am.GetEbxEntry(pr.External.FileGuid), bundles); }
                    foreach (dynamic tp in (System.Collections.IEnumerable)mat.TextureParameters)
                    {
                        var vr = (FrostySdk.Ebx.PointerRef)tp.Value;
                        if (vr.Type == FrostySdk.IO.PointerRefType.External) { tAsset.AddDependency(vr.External.FileGuid); Bring(Am.GetEbxEntry(vr.External.FileGuid), bundles); }
                    }
                }
                copied++;
            }
            Console.WriteLine("  variations of " + mesh.Name.Substring(mesh.Name.LastIndexOf('/') + 1) + ": " + copied + " entr(y/ies) from " + src.Name
                + (hasDefault.Contains(mesh.Guid) ? "" : "  - NO DEFAULT (variation hashes " + string.Join(", ", variationHashes.Select(h => h.ToString("x8"))) + ")"));
            if (copied > 0 && !hasDefault.Contains(mesh.Guid)) noDefault.Add(bp.Guid);
            variationHashes.Clear();
        }
    }

    static int Town(string planPath, string outPath, string title)
    {
        var nextId = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        var touched = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int added = 0;
        foreach (string raw in File.ReadAllLines(planPath))
        {
            string line = raw.Trim();
            if (line.Length == 0 || line.StartsWith("#")) continue;
            string[] f = line.Split('|');
            if (f[0] == "physmove") continue;                // done after the placements, on the resource (below)
            if (f[0] == "groupcount")                        // groupcount|subworld|member name end|count: how many of a kind a static model group has
            {
                // (02.12, the fence with the concrete wall under it, along the R18 desert road) the static
                // model groups keep their instances' places outside the ebx; a member's InstanceCount set
                // to 0 should leave that kind out - an experiment (InstanceCastRVM, one entry an instance, cut to match)
                EbxAsset sa = Asset(f[1]);
                int want = int.Parse(f[3]), hit = 0;
                foreach (object o in sa.Objects)
                {
                    if (o.GetType().Name != "StaticModelGroupEntityData") continue;
                    foreach (dynamic m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                    {
                        var mt = (FrostySdk.Ebx.PointerRef)m.MemberType;
                        if (mt.Type != FrostySdk.IO.PointerRefType.External) continue;
                        EbxAssetEntry te = Am.GetEbxEntry(mt.External.FileGuid);
                        if (te == null || !te.Name.EndsWith(f[2], StringComparison.OrdinalIgnoreCase)) continue;
                        int was = (int)m.InstanceCount;
                        m.InstanceCount = (uint)want;
                        var rvm = (System.Collections.IList)m.InstanceCastRVM;
                        while (rvm.Count > want) rvm.RemoveAt(rvm.Count - 1);
                        hit++;
                        Console.WriteLine("  # " + te.Name.Substring(te.Name.LastIndexOf('/') + 1) + ": " + was + " -> " + want + " in " + f[1]);
                    }
                }
                if (hit == 0) Console.WriteLine("SKIP (no such member): " + line);
                else touched.Add(f[1]);
                continue;
            }
            if (f[0] == "hide")                              // hide|blueprint: not drawn and no collision, wherever it stands
            {
                // (02.12, the barbed-wire fence that stopped the car) the R18_SL4 fence clusters stand in the
                // sublevel's static model group, their instances kept outside the ebx: no one of them can be
                // cut out, but the blueprint itself - used by R18_SL4 alone - can be made empty
                EbxAsset ba = Asset(f[1]);
                int changed = 0;
                foreach (object o in ba.Objects)
                {
                    string tn = o.GetType().Name;
                    PropertyInfo pv = o.GetType().GetProperty("Visible");
                    if (tn == "StaticModelEntityData" && pv != null) { pv.SetValue(o, false); changed++; }
                    PropertyInfo px = o.GetType().GetProperty("Excluded");
                    if (tn == "StaticModelPhysicsComponentData" && px != null) { px.SetValue(o, true); changed++; }
                }
                Console.WriteLine("  ~ " + f[1] + ": " + changed + " switched off (not drawn, no collision)");
                touched.Add(f[1]);
                continue;
            }
            if (f[0] == "disable")                           // disable|layer|asset name end: Enabled=false on the objects that use it
            {
                // (02.12, test of Dust Lake City 1.1: the wall still blocked) an invisible wall's collision is
                // a VectorShapePhysicsEntityData in the *_collisionwalls_schematic layer, baked from copies of
                // the shapes; removing the shapes from *_collisionwalls changes nothing. Switched off here
                EbxAsset la = Asset(f[1]);
                int off = 0;
                foreach (object o in la.Objects)
                    foreach (PropertyInfo p in o.GetType().GetProperties())
                    {
                        if (p.PropertyType.Name != "PointerRef") continue;
                        var pr = (FrostySdk.Ebx.PointerRef)p.GetValue(o);
                        if (pr.Type != FrostySdk.IO.PointerRefType.External) continue;
                        EbxAssetEntry te = Am.GetEbxEntry(pr.External.FileGuid);
                        if (te == null || !te.Name.EndsWith(f[2], StringComparison.OrdinalIgnoreCase)) continue;
                        PropertyInfo en = o.GetType().GetProperty("Enabled");
                        if (en != null) { en.SetValue(o, false); off++; Console.WriteLine("  x " + o.GetType().Name + " -> " + te.Name + " disabled in " + f[1]); }
                    }
                if (off == 0) Console.WriteLine("SKIP (nothing uses it): " + line);
                else touched.Add(f[1]);
                continue;
            }
            if (f[0] == "removeall")                         // removeall|layer|type name: every object of a type out of a layer
            {
                // (02.12, from Ryve_Ethan's Open Areas) an area's invisible walls are the VectorShapePhysicsEntityData
                // of its *_collisionwalls_schematic layer, its out-of-bounds rule the OutOfBoundsEntityData there
                // (or in *_outofbounds_schematic); the streaming zones of the roads the RaceStream* objects
                EbxAsset la = Asset(f[1]);
                var gone = la.Objects.Where(o => o.GetType().Name == f[2]).ToList();
                if (gone.Count == 0) { Console.WriteLine("SKIP (no " + f[2] + "): " + line); continue; }
                var list = (System.Collections.IList)((dynamic)la.RootObject).Objects;
                for (int i = list.Count - 1; i >= 0; i--)
                {
                    var pr = (FrostySdk.Ebx.PointerRef)list[i];
                    if (pr.Type == FrostySdk.IO.PointerRefType.Internal && gone.Contains(pr.Internal)) list.RemoveAt(i);
                }
                foreach (object o in gone) la.RemoveObject(o);
                touched.Add(f[1]);
                Console.WriteLine("  - " + gone.Count + " x " + f[2] + " out of " + f[1]);
                continue;
            }
            if (f[0] == "layeroff")                          // layeroff|layer: the layer's own Enabled = false
            {
                EbxAsset la = Asset(f[1]);
                PropertyInfo en = la.RootObject.GetType().GetProperty("Enabled");
                if (en == null) { Console.WriteLine("SKIP (no Enabled): " + line); continue; }
                en.SetValue(la.RootObject, false);
                touched.Add(f[1]);
                Console.WriteLine("  x layer " + f[1] + " switched off");
                continue;
            }
            if (f[0] == "setprop")                           // setprop|asset|type|property|from value (* any)|to value
            {
                // (02.12, Open Areas' World Streaming Disabler) the material grid's RaceMaterialPropertyPhysicsData
                // SurfaceType VstNonDrivable -> VstMedium: no surface resets the car any more
                EbxAsset la = Asset(f[1]);
                int n = 0;
                foreach (object o in la.Objects)
                {
                    if (o.GetType().Name != f[2]) continue;
                    PropertyInfo pp = o.GetType().GetProperty(f[3]);
                    if (pp == null) continue;
                    object cur = pp.GetValue(o);
                    if (f[4] != "*" && Convert.ToString(cur, inv) != f[4]) continue;
                    Type pt = pp.PropertyType;
                    object val = pt.IsEnum ? Enum.Parse(pt, f[5]) : Convert.ChangeType(f[5], pt, inv);
                    pp.SetValue(o, val);
                    n++;
                }
                if (n == 0) { Console.WriteLine("SKIP (nothing matched): " + line); continue; }
                touched.Add(f[1]);
                Console.WriteLine("  ~ " + n + " x " + f[2] + "." + f[3] + " " + f[4] + " -> " + f[5] + " in " + f[1]);
                continue;
            }
            if (f[0] == "memberparts")                       // memberparts|subworld|member name end|count: a group member's collision
            {
                // (02.12, Open Areas) a static model group member's PartComponentCount 1 -> 0: its instances stay
                // where they are and drawn (InstanceCount untouched - setting that shifted the rest of the
                // group: R18_SL4's airport flags vanished in Dust Lake City 1.5), but have no collision
                EbxAsset sa = Asset(f[1]);
                int want = int.Parse(f[3]), hit = 0;
                foreach (object o in sa.Objects)
                {
                    if (o.GetType().Name != "StaticModelGroupEntityData") continue;
                    foreach (dynamic m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                    {
                        var mt = (FrostySdk.Ebx.PointerRef)m.MemberType;
                        if (mt.Type != FrostySdk.IO.PointerRefType.External) continue;
                        EbxAssetEntry te = Am.GetEbxEntry(mt.External.FileGuid);
                        if (te == null || !te.Name.EndsWith(f[2], StringComparison.OrdinalIgnoreCase)) continue;
                        Console.WriteLine("  # " + te.Name.Substring(te.Name.LastIndexOf('/') + 1) + ": part components " + m.PartComponentCount + " -> " + want + " in " + f[1]);
                        m.PartComponentCount = (uint)want;
                        hit++;
                    }
                }
                if (hit == 0) Console.WriteLine("SKIP (no such member): " + line);
                else touched.Add(f[1]);
                continue;
            }
            if (f[0] == "bend")                              // bend|mesh asset: the mesh is not seen anywhere it is drawn
            {
                // (02.12, Open Areas) a ProceduralAnimationTypeBending (angle 90, displacement 10) on a rigid
                // mesh moves its vertices out of sight - every instance, a static model group's too; the
                // collision stays (memberparts / physmove take that)
                EbxAsset ma = Asset(f[1]);
                dynamic mesh = ma.RootObject;
                if (mesh.GetType().GetProperty("ProceduralAnimation") == null) { Console.WriteLine("SKIP (not a rigid mesh): " + line); continue; }
                dynamic bend = TypeLibrary.CreateObject("ProceduralAnimationTypeBending");
                bend.BendAngle = 90f; bend.Displacement = 10f; bend.NoiseSpeed = 0f; bend.Stiffness = 0f;
                byte[] h = System.Security.Cryptography.MD5.Create().ComputeHash(System.Text.Encoding.UTF8.GetBytes("bend:" + f[1].ToLowerInvariant()));
                int maxId = 0;
                foreach (object o in ma.Objects) { try { maxId = Math.Max(maxId, (int)((dynamic)o).GetInstanceGuid().InternalId); } catch { } }
                bend.SetInstanceGuid(new FrostySdk.Ebx.AssetClassGuid(new Guid(h), maxId + 1));
                ma.AddObject(bend, false);
                mesh.ProceduralAnimation = new FrostySdk.Ebx.PointerRef(bend);
                touched.Add(f[1]);
                Console.WriteLine("  ~ " + f[1] + " bent out of sight");
                continue;
            }
            if (f[0] == "chunkfile")                         // chunkfile|chunk id|file: a chunk replaced by a file's bytes
            {
                // (02.12, the ground under the roads) a terrain chunk with its layer masks repainted by the editor
                byte[] data = File.ReadAllBytes(f[2]);
                Guid id = new Guid(f[1]);
                if (Am.GetChunkEntry(id) == null) { Console.WriteLine("SKIP (no such chunk): " + line); continue; }
                Am.ModifyChunk(id, data);
                // (03.12) a chunk Frosty knows in no bundle and in no table - the terrain's layer masks - is in the
                // game's global Data/Win32/Chunks0.toc all the same (found by its id there): marked a toc chunk, the
                // mod manager writes it into the patched chunks0.toc where the game looks for it. (Grass tests
                // 0.1-0.3 put it in nothing, then in R18_SL4's bundle: the grass stayed.) "toc" in the 4th field
                ChunkAssetEntry ce = Am.GetChunkEntry(id);
                string into = "";
                if (f.Length > 3 && f[3] == "toc" && ce.Bundles.Count == 0 && !ce.IsTocChunk)
                {
                    ce.IsTocChunk = true;
                    into = ", marked a toc chunk";
                }
                Console.WriteLine("  ~ chunk " + f[1] + " <- " + Path.GetFileName(f[2]) + " (" + data.Length + " B" + into + ")");
                continue;
            }
            if (f[0] == "resfile")                           // resfile|res name|file: a res replaced by a file's bytes
            {
                byte[] data = File.ReadAllBytes(f[2]);
                Am.ModifyRes(f[1], data, Am.GetResEntry(f[1]).ResMeta);
                Console.WriteLine("  ~ res " + f[1] + " <- " + f[2] + " (" + data.Length + " B)");
                continue;
            }
            if (f[0] == "zoneshape")                         // zoneshape|zone guid or sublevel|x,z;x,z;...[|force]: a streaming zone's new outline
            {
                // (03.12, the out-of-bounds softlock) what the roads' streaming loads is decided by 117 zones, each
                // one polygon (a VolumeVectorShapeData in layer1_roads_streaming, linked from the zone in
                // Levels/HP2/ROADS) and the sublevels it names; they tile the roads' corridors and leave the rest
                // of the county in no zone. A zone's outline drawn larger keeps its sublevels loaded over the new
                // ground: one ebx changed, no new object, the zone graph (NeighborZones/AdjacentZones) as it was.
                if (ZoneShape(f, touched)) continue;
                Console.WriteLine("SKIP: " + line);
                continue;
            }
            if (f[0] == "remove")                            // remove|layer|instance guid: an object out of a layer (an invisible wall)
            {
                EbxAsset la = Asset(f[1]);
                object gone = la.Objects.FirstOrDefault(o => ((dynamic)o).GetInstanceGuid().ToString() == f[2]);
                if (gone == null) { Console.WriteLine("SKIP (no such object): " + line); continue; }
                var list = (System.Collections.IList)((dynamic)la.RootObject).Objects;
                for (int i = list.Count - 1; i >= 0; i--)
                    if (((FrostySdk.Ebx.PointerRef)list[i]).Type == FrostySdk.IO.PointerRefType.Internal && ((FrostySdk.Ebx.PointerRef)list[i]).Internal == gone) list.RemoveAt(i);
                la.RemoveObject(gone);
                touched.Add(f[1]);
                Console.WriteLine("  - " + gone.GetType().Name + " " + f[2] + " out of " + f[1]);
                continue;
            }
            string layerName = f[0];
            EbxAssetEntry bp = Am.GetEbxEntry(f[1]);
            if (bp == null) { Console.WriteLine("SKIP (no such blueprint): " + line); continue; }
            // (02.12) a blueprint that crashed the game in a test is never brought (data/blocklist.txt,
            // or the file BLOCKLIST names): the waterfall building of R08, found by halving test 12
            if (Blocked().Contains(bp.Name)) { Console.WriteLine("SKIP (on the blocklist): " + line); continue; }
            float x = float.Parse(f[2], inv), y = float.Parse(f[3], inv), z = float.Parse(f[4], inv);
            // (02.12) the rotation: a yaw (degrees about the vertical), or R:right;up;forward - nine numbers
            // the plan worked out (a jump keeps its own tilt, a ramp of road is pitched)
            float yaw = 0; float[] rot = null;
            if (f[5].StartsWith("R:")) rot = f[5].Substring(2).Split(',').Select(s => float.Parse(s, inv)).ToArray();
            else yaw = float.Parse(f[5], inv);
            EbxAsset asset = Asset(layerName);
            List<int> bundles = Am.GetEbxEntry(layerName).Bundles.ToList();
            if (targetSubworld == null)                      // win32/Levels/HP2/R18_SL4 -> Levels/HP2/R18_SL4
            {
                string bn = Am.GetBundleEntry(bundles[0]).Name;
                targetSubworld = bn.StartsWith("win32/", StringComparison.OrdinalIgnoreCase) ? bn.Substring(6) : bn;
            }
            if (!nextId.ContainsKey(layerName))
            {
                int max = 0;
                foreach (object o in asset.Objects) { try { max = Math.Max(max, (int)((dynamic)o).GetInstanceGuid().InternalId); } catch { } }
                nextId[layerName] = max + 1;
            }
            object template = null, any = null;
            foreach (object o in asset.Objects)
            {
                if (o.GetType().Name != "ReferenceObjectData") continue;
                if (any == null) any = o;
                var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                if (pr.Type == FrostySdk.IO.PointerRefType.External && pr.External.FileGuid == bp.Guid) { template = o; break; }
            }
            dynamic copy = TypeLibrary.CreateObject("ReferenceObjectData");
            object from = template ?? any;
            foreach (PropertyInfo p in from.GetType().GetProperties())
                if (p.CanWrite && p.Name != "BlueprintTransform") p.SetValue(copy, p.GetValue(from));
            if (template == null)
            {
                // (02.12) a blueprint a sibling sublevel holds (R18_SL2's trailer for R18_SL4) would be loaded
                // twice where both are: named here so the plan can do without it
                string region = targetSubworld == null ? null : "win32/" + targetSubworld.Substring(0, targetSubworld.LastIndexOf('_') + 1);
                var siblings = region == null ? new List<string>() : bp.Bundles.Select(b => Am.GetBundleEntry(b).Name)
                    .Where(n => n.StartsWith(region, StringComparison.OrdinalIgnoreCase) && !bundles.Contains(Am.GetBundleId(n)) && !IsGlobal(Am.GetBundleId(n))).ToList();
                if (siblings.Count > 0) Console.WriteLine("  WARNING " + bp.Name + " is in a sibling: " + string.Join(", ", siblings));
                // (02.12, test B2b1) the market stalls, which the game never places anywhere, froze it: an
                // unused asset may be unfinished. Named, so a plan uses it knowingly (the semi trailer works)
                PlacedVariations(bp);
                if (placedCount[bp.Guid] == 0) Console.WriteLine("  WARNING " + bp.Name + " is placed nowhere in the game (unused, maybe unfinished)");
                Console.WriteLine("  bringing " + bp.Name);
                Bring(bp, bundles);
                BringVariations(bp, bundles);
                EbxAsset bpAsset = Am.GetEbx(bp, false);
                copy.Blueprint = new FrostySdk.Ebx.PointerRef(new EbxImportReference { FileGuid = bp.Guid, ClassGuid = bpAsset.RootInstanceGuid });
                copy.ObjectVariation = new FrostySdk.Ebx.PointerRef();
                // (02.12, black houses) its region baked its light (Enlighten, EnlightenType_Static); here nothing
                // is baked for it: lit by the light probes, as the game lights what has no baked light
                copy.RadiosityTypeOverride = (dynamic)Enum.ToObject(((object)copy.RadiosityTypeOverride).GetType(), 2);
                asset.AddDependency(bp.Guid);
            }
            // (02.12, the R18 freeze found: test B1x2) a mesh with no default variation (the mobile homes:
            // only "Blue", "YG"...) placed with none froze the GPU and crashed the game: such a blueprint
            // takes a variation the game places it with, in turn when there are several (colours)
            if (noDefault.Contains(bp.Guid))
            {
                var vars = PlacedVariations(bp);
                if (vars.Count == 0) { Console.WriteLine("SKIP (no default variation and none placed in the game): " + line); continue; }
                int turn; variationTurn.TryGetValue(bp.Guid, out turn); variationTurn[bp.Guid] = turn + 1;
                EbxAssetEntry ve = vars[turn % vars.Count];
                Bring(ve, bundles);
                copy.ObjectVariation = new FrostySdk.Ebx.PointerRef(new EbxImportReference { FileGuid = ve.Guid, ClassGuid = Am.GetEbx(ve, false).RootInstanceGuid });
                asset.AddDependency(ve.Guid);
                Console.WriteLine("    variation " + ve.Name.Substring(ve.Name.LastIndexOf('/') + 1));
            }
            double a = yaw * Math.PI / 180;
            dynamic t = TypeLibrary.CreateObject("LinearTransform");
            if (rot != null)
            {
                t.right = Vec(rot[0], rot[1], rot[2]);
                t.up = Vec(rot[3], rot[4], rot[5]);
                t.forward = Vec(rot[6], rot[7], rot[8]);
                yaw = (float)(Math.Atan2(rot[6], rot[8]) * 180 / Math.PI);
            }
            else
            {
                t.right = Vec((float)Math.Cos(a), 0f, (float)-Math.Sin(a));
                t.up = Vec(0f, 1f, 0f);
                t.forward = Vec((float)Math.Sin(a), 0f, (float)Math.Cos(a));
            }
            t.trans = Vec(x, y, z);
            copy.BlueprintTransform = t;
            // (02.12, the R18 freeze hunt) each object's Flags is its own 25-bit number (unique in the
            // layer, like a hash); a copy took its template's. Many copies of one mesh with one number
            // froze or crashed the GPU (test B1), three different houses did not (v6): a fresh number each
            if (Environment.GetEnvironmentVariable("SAME_FLAGS") == null)
            {
                if (!usedFlags.ContainsKey(layerName))
                {
                    usedFlags[layerName] = new HashSet<uint>();
                    foreach (object o in asset.Objects) { try { usedFlags[layerName].Add((uint)((dynamic)o).Flags); } catch { } }
                }
                uint fresh;
                do fresh = (uint)flagRandom.Next(1, 1 << 25); while (!usedFlags[layerName].Add(fresh));
                copy.Flags = fresh;
            }
            copy.SetInstanceGuid(new FrostySdk.Ebx.AssetClassGuid(nextId[layerName]++));
            asset.AddObject(copy, false);
            ((dynamic)asset.RootObject).Objects.Add(new FrostySdk.Ebx.PointerRef(copy));
            touched.Add(layerName);
            added++;
            Console.WriteLine(string.Format("  + {0} at ({1:0.0} {2:0.0} {3:0.0}) yaw {4:0}{5}{6}", bp.Name.Substring(bp.Name.LastIndexOf('/') + 1), x, y, z, yaw,
                rot != null ? " tilted" : "", template == null ? " (brought)" : ""));
        }
        foreach (var kv in townAssets)
            if (touched.Contains(kv.Key) || kv.Value.RootObject.GetType().Name == "MeshVariationDatabase") Am.ModifyEbx(kv.Key, kv.Value);
        // (02.12, "no fence, an invisible barrier") a static model group's collision is a baked Havok
        // hkpStaticCompoundShape: its instances (64 B: translation, rotation, scale, extra) in the order of
        // the members' PhysicsPartRange. physmove|res|base hex|stride|first|last|dy moves instances down
        // (1 km): nothing cut, one float changed each; the tree that finds them still points where they were
        var physRes = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        foreach (string raw in File.ReadAllLines(planPath))
        {
            string[] g = raw.Trim().Split('|');
            if (g[0] != "physmove") continue;
            byte[] data;
            if (!physRes.TryGetValue(g[1], out data))
            {
                using (Stream s = Am.GetRes(Am.GetResEntry(g[1]))) { var mm = new MemoryStream(); s.CopyTo(mm); data = mm.ToArray(); }
                physRes[g[1]] = data;
            }
            int baseOff = Convert.ToInt32(g[2], 16), stride = int.Parse(g[3]), first = int.Parse(g[4]), last = int.Parse(g[5]);
            float dy = float.Parse(g[6], System.Globalization.CultureInfo.InvariantCulture);
            for (int i = first; i <= last; i++)
            {
                int at = baseOff + stride * i + 4;              // translation.y
                float yv = BitConverter.ToSingle(data, at);
                Buffer.BlockCopy(BitConverter.GetBytes(yv + dy), 0, data, at, 4);
            }
            Console.WriteLine("  v physics parts " + first + ".." + last + " of " + g[1] + " moved by " + dy + " m");
        }
        foreach (var kv in physRes) Am.ModifyRes(kv.Key, kv.Value, Am.GetResEntry(kv.Key).ResMeta);
        Console.WriteLine(string.Format("{0} objects; {1} bundle additions (" + chunkAdds + " chunks); {2} assets the game holds always left alone; modified ebx {3}; global bundles {4}", added, bundleAdds, skipped, Am.GetModifiedCount(), globals == null ? 0 : globals.Count));
        var modRes = Am.EnumerateRes(0, true, "").ToList();
        Console.WriteLine("res modified: " + modRes.Count + "; e.g. " + string.Join("; ", modRes.Take(3).Select(r => r.Name + " added " + r.AddedBundles.Count + " modified " + r.IsModified)));
        foreach (var r in Am.EnumerateRes(0, false, "").Where(r => r.AddedBundles.Count > 0).Take(3)) Console.WriteLine("  res with added bundles: " + r.Name + " IsModified " + r.IsModified + " IsDirectlyModified " + r.IsDirectlyModified + " HasModifiedData " + r.HasModifiedData);
        Frosty.Core.App.AssetManager = Am;
        Frosty.Core.App.FileSystem = Fs;
        Frosty.Core.App.ResourceManager = Rm;
        Frosty.Core.App.Logger = new ConsoleLog();
        Frosty.Core.Config.Load(Path.Combine(Path.GetDirectoryName(Directory.GetCurrentDirectory()), "editor_config.json"));
        Frosty.Core.App.SelectedProfile = "NFS14";
        Frosty.Core.App.PluginManager = new Frosty.Core.PluginManager(new ConsoleLog(), Frosty.Core.PluginManagerType.Editor);
        var project = new Frosty.Core.FrostyProject();
        project.ModSettings.Title = title;
        project.ModSettings.Author = "TurboRivals";
        project.ModSettings.Category = "Map";
        project.ModSettings.Description = Environment.GetEnvironmentVariable("MOD_DESCRIPTION")
            ?? "A test town: houses from other regions, brought to the desert with their data and textures.";
        project.ModSettings.Version = Environment.GetEnvironmentVariable("MOD_VERSION") ?? "0.1";   // a new version: Frosty re-applies only what changed by name and version
        project.WriteToMod(outPath, project.ModSettings, false, System.Threading.CancellationToken.None);
        Console.WriteLine("mod written: " + outPath + " (" + new FileInfo(outPath).Length + " B)");
        return 0;
    }

    // (03.12) the zone a plan line names - its instance guid, or a sublevel only one zone loads
    // (levels/hp2/r18_sl4 or r18_sl4) - and the guid of its outline, the shape its Volumes link points at
    static object FindZone(string key, out Guid shape)
    {
        shape = Guid.Empty;
        EbxAsset zl = Asset(StreamSchematics);
        var zones = zl.Objects.Where(o => o.GetType().Name == "RaceStreamZoneEntityData").ToList();
        object zone = zones.FirstOrDefault(o => ((dynamic)o).GetInstanceGuid().ExportedGuid.ToString().Equals(key, StringComparison.OrdinalIgnoreCase));
        if (zone == null)
        {
            string want = key.ToLowerInvariant();
            if (!want.StartsWith("levels/")) want = "levels/hp2/" + want;
            dynamic control = zl.Objects.FirstOrDefault(o => o.GetType().Name == "RaceStreamControlEntityData");
            if (control == null) { Console.WriteLine("  (no RaceStreamControlEntityData: the streaming was taken out)"); return null; }
            uint hash = 0;
            foreach (dynamic i in (System.Collections.IEnumerable)control.SubWorldInfos)
                if (((string)i.BundleName).Equals(want, StringComparison.OrdinalIgnoreCase)) hash = (uint)i.BundleHash;
            if (hash == 0) { Console.WriteLine("  (no zone guid or streamed sublevel " + key + ")"); return null; }
            var with = zones.Where(o => ((System.Collections.IEnumerable)((dynamic)o).SubWorldBundleHashes).Cast<object>().Any(h => Convert.ToUInt32(h) == hash)).ToList();
            if (with.Count != 1)
            {
                Console.WriteLine("  (" + with.Count + " zones load " + want + ": name one by its guid - " + string.Join(", ", with.Select(o => ((dynamic)o).GetInstanceGuid().ExportedGuid)) + ")");
                return null;
            }
            zone = with[0];
        }
        Guid zFile = Am.GetEbxEntry(StreamSchematics).Guid, zGuid = ((dynamic)zone).GetInstanceGuid().ExportedGuid;
        foreach (dynamic c in (System.Collections.IEnumerable)((dynamic)Asset(StreamSubWorld).RootObject).LinkConnections)
        {
            var s = (FrostySdk.Ebx.PointerRef)c.Source; var t = (FrostySdk.Ebx.PointerRef)c.Target;
            if (s.Type == FrostySdk.IO.PointerRefType.External && s.External.FileGuid == zFile && s.External.ClassGuid == zGuid
                && (uint)(int)c.SourceFieldId == FieldVolumes && t.Type == FrostySdk.IO.PointerRefType.External) shape = t.External.ClassGuid;
        }
        if (shape == Guid.Empty) { Console.WriteLine("  (zone " + zGuid + " has no Volumes link)"); return null; }
        return zone;
    }

    static bool InPolygon(double x, double z, List<double[]> p)
    {
        bool c = false;
        for (int i = 0, j = p.Count - 1; i < p.Count; j = i++)
            if ((p[i][1] > z) != (p[j][1] > z) && x < (p[j][0] - p[i][0]) * (z - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
        return c;
    }

    static List<double[]> Outline(object shape)
    {
        var l = new List<double[]>();
        foreach (dynamic v in (System.Collections.IEnumerable)((dynamic)shape).Points) l.Add(new double[] { (float)v.x, (float)v.z });
        return l;
    }

    static double Area(List<double[]> p)
    {
        double a = 0;
        for (int i = 0, j = p.Count - 1; i < p.Count; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
        return Math.Abs(a) / 2;
    }

    static bool ZoneShape(string[] f, HashSet<string> touched)
    {
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        if (f.Length < 3) return false;
        Guid shapeGuid;
        object zone = FindZone(f[1], out shapeGuid);
        if (zone == null) return false;
        EbxAsset sl = Asset(StreamShapes);
        var shapes = sl.Objects.Where(o => o.GetType().Name == "VolumeVectorShapeData").ToList();
        dynamic shape = shapes.FirstOrDefault(o => ((dynamic)o).GetInstanceGuid().ExportedGuid == shapeGuid);
        if (shape == null) { Console.WriteLine("  (no shape " + shapeGuid + " in " + StreamShapes + ")"); return false; }
        var pts = new List<double[]>();
        foreach (string p in f[2].Split(';'))
        {
            string[] xz = p.Split(',');
            if (xz.Length != 2) { Console.WriteLine("  (a point is x,z: " + p + ")"); return false; }
            pts.Add(new[] { double.Parse(xz[0], inv), double.Parse(xz[1], inv) });
        }
        if (pts.Count < 3) { Console.WriteLine("  (an outline needs 3 points or more)"); return false; }
        bool force = f.Length > 3 && f[3] == "force";
        var old = Outline((object)shape);
        var others = shapes.Where(o => !ReferenceEquals(o, (object)shape)).Select(o => Outline(o)).ToList();
        // checked on a 10 m grid: the new outline keeps all of the old one (the roads it covered stay
        // streamed) and enters no other zone (in the game no two zones overlap: one zone a place)
        double x0 = pts.Concat(old).Min(p => p[0]), x1 = pts.Concat(old).Max(p => p[0]), z0 = pts.Concat(old).Min(p => p[1]), z1 = pts.Concat(old).Max(p => p[1]);
        int lost = 0, overlap = 0, cells = 0;
        for (double x = x0; x <= x1; x += 10)
            for (double z = z0; z <= z1; z += 10)
            {
                bool inNew = InPolygon(x, z, pts);
                if (inNew) cells++;
                if (!inNew && InPolygon(x, z, old)) lost++;
                if (inNew && !InPolygon(x, z, old) && others.Any(o => InPolygon(x, z, o))) overlap++;
            }
        Console.WriteLine(string.Format(inv, "  zone {0}: outline {1} -> {2} points, about {3:0.00} km2 (was {4:0.00}); of the old area left out {5} x 100 m2, in other zones {6} x 100 m2",
            ((dynamic)zone).GetInstanceGuid().ExportedGuid, old.Count, pts.Count, cells / 10000.0, Area(old) / 1e6, lost, overlap));
        if ((lost > 0 || overlap > 0) && !force) { Console.WriteLine("  (refused: the new outline must hold the old one and stay out of the other zones; |force does it anyway)"); return false; }
        float y = 0; foreach (dynamic v in (System.Collections.IEnumerable)shape.Points) { y = (float)v.y; break; }
        var list = (System.Collections.IList)shape.Points;
        list.Clear();
        foreach (var p in pts) list.Add(Vec((float)p[0], y, (float)p[1]));
        touched.Add(StreamShapes);
        Console.WriteLine("  ~ streaming zone " + f[1] + " drawn anew: " + pts.Count + " points at y " + y.ToString(inv) + ", height " + ((float)shape.Height).ToString(inv));
        return true;
    }

    // every object placed in the layers of one sublevel: (blueprint, layer, x, y, z)
    public class Placed { public string Bp; public string Layer; public float X, Y, Z; public object Obj; }

    public static List<Placed> PlacedIn(string prefix)
    {
        var list = new List<Placed>();
        foreach (string type in new[] { "WorldPartData", "SubWorldData" })
            foreach (EbxAssetEntry layer in Am.EnumerateEbx(type, false, false, true, ""))
            {
                if (!layer.Name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                foreach (object o in Am.GetEbx(layer, false).Objects)
                {
                    if (!o.GetType().Name.EndsWith("ReferenceObjectData")) continue;
                    var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                    if (pr.Type != FrostySdk.IO.PointerRefType.External) continue;
                    EbxAssetEntry bp = Am.GetEbxEntry(pr.External.FileGuid);
                    if (bp == null) continue;
                    dynamic t = ((dynamic)o).BlueprintTransform.trans;
                    list.Add(new Placed { Bp = bp.Name, Layer = layer.Name, X = (float)t.x, Y = (float)t.y, Z = (float)t.z, Obj = o });
                }
            }
        return list;
    }

    // a sublevel's layers, the blueprints placed most (buildings first), and empty, flat spots
    static int Survey(string prefix, string filter)
    {
        var all = PlacedIn(prefix);
        Console.WriteLine(all.Count + " objects placed in " + all.Select(p => p.Layer).Distinct().Count() + " layers under " + prefix);
        foreach (var g in all.GroupBy(p => p.Layer).OrderByDescending(g => g.Count()).Take(30))
            Console.WriteLine(string.Format("  {0,5}  {1}", g.Count(), g.Key));
        var re = new System.Text.RegularExpressions.Regex(filter == "" ? "house|home|build|barn|shed|shack|cabin|motel|diner|gas|store|shop|church|garage|ranch|farm|trailer|warehouse|hut|cottage|silo|tower|station|hangar|container|mobile" : filter,
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        Console.WriteLine("buildings and the like:");
        foreach (var g in all.Where(p => re.IsMatch(p.Bp)).GroupBy(p => p.Bp).OrderByDescending(g => g.Count()).Take(60))
        {
            var p0 = g.First();
            float[] box = MeshBox(Am.GetEbxEntry(g.Key));
            Console.WriteLine(string.Format("  {0,4}x  {1}  e.g. ({2:0} {3:0} {4:0}) in {5}  size {6}", g.Count(), g.Key, p0.X, p0.Y, p0.Z,
                p0.Layer.Substring(p0.Layer.LastIndexOf('/') + 1),
                box == null ? "?" : string.Format("{0:0}x{1:0}x{2:0} m, y {3:0.0}..{4:0.0}", box[3] - box[0], box[4] - box[1], box[5] - box[2], box[1], box[4])));
        }
        // empty, flat spots: 40 m cells with nothing within 70 m, ground heights around within 3 m
        if (all.Count > 6000) { foreach (var g in all.Where(p => re.IsMatch(p.Bp)).GroupBy(p => string.Join("/", p.Layer.Split('/').Take(3))).OrderByDescending(g => g.Count()).Take(25)) Console.WriteLine(string.Format("  sublevel {0,-28} {1,4} buildings, {2} kinds", g.Key, g.Count(), g.Select(p => p.Bp).Distinct().Count())); return 0; }
        float minX = all.Min(p => p.X), maxX = all.Max(p => p.X), minZ = all.Min(p => p.Z), maxZ = all.Max(p => p.Z);
        Console.WriteLine(string.Format("extent x {0:0}..{1:0} z {2:0}..{3:0}", minX, maxX, minZ, maxZ));
        var spots = new List<Tuple<float, string>>();
        for (float x = minX; x <= maxX; x += 40)
            for (float z = minZ; z <= maxZ; z += 40)
            {
                var near = all.Select(p => new { p, d = (float)Math.Sqrt((p.X - x) * (p.X - x) + (p.Z - z) * (p.Z - z)) })
                              .Where(q => q.d < 220).OrderBy(q => q.d).ToList();
                if (near.Count < 12 || near[0].d < 70) continue;
                var hs = near.Take(12).Select(q => q.p.Y).OrderBy(h => h).ToList();
                float med = hs[hs.Count / 2], spread = hs[hs.Count - 3] - hs[2];
                if (spread > 4) continue;
                spots.Add(Tuple.Create(spread + near[0].d / 100f, string.Format("  ({0:0} {1:0.0} {2:0})  nearest object {3:0} m, ground spread {4:0.0} m, {5} around",
                    x, med, z, near[0].d, spread, near.Count)));
            }
        Console.WriteLine("empty flat spots: " + spots.Count);
        foreach (var s in spots.OrderBy(s => s.Item1).Take(15)) Console.WriteLine(s.Item2);
        return 0;
    }

    // (02.12) any layer's objects: type, position (Transform or BlueprintTransform), what they point
    // at, and the simple values they hold - to see what a layer is made of (the collision walls)
    static int Objs(string name, int max)
    {
        EbxAsset asset = Am.GetEbx(Am.GetEbxEntry(name), false);
        var types = new Dictionary<string, int>();
        int shown = 0;
        foreach (object o in asset.Objects)
        {
            string tn = o.GetType().Name;
            types[tn] = types.ContainsKey(tn) ? types[tn] + 1 : 1;
            if (shown++ >= max) continue;
            var sb = new System.Text.StringBuilder("  " + tn);
            foreach (PropertyInfo p in o.GetType().GetProperties())
            {
                object v; try { v = p.GetValue(o); } catch { continue; }
                if (v == null) continue;
                string vt = v.GetType().Name;
                if (vt == "LinearTransform") { dynamic t = v; sb.Append(" " + p.Name + "=" + V(t.trans) + " fwd " + V(t.forward)); }
                else if (vt == "PointerRef")
                {
                    var pr = (FrostySdk.Ebx.PointerRef)v;
                    if (pr.Type == FrostySdk.IO.PointerRefType.External) { var e = Am.GetEbxEntry(pr.External.FileGuid); sb.Append(" " + p.Name + "->" + (e == null ? "?" : e.Name.Substring(e.Name.LastIndexOf('/') + 1))); }
                    else if (pr.Type == FrostySdk.IO.PointerRefType.Internal) sb.Append(" " + p.Name + "->(" + pr.Internal.GetType().Name + ")");
                }
                else if (v is System.Collections.IList && ((System.Collections.IList)v).Count > 0) sb.Append(" " + p.Name + "[" + ((System.Collections.IList)v).Count + "]");
                else if (vt == "Vec3") sb.Append(" " + p.Name + "=" + V(v));
                else if ((v is float || v is int || v is uint || v is bool || v is string) && p.Name != "Flags") sb.Append(" " + p.Name + "=" + v);
            }
            Console.WriteLine(sb.ToString().Length > 400 ? sb.ToString().Substring(0, 400) : sb.ToString());
        }
        Console.WriteLine(string.Join(", ", types.Select(kv => kv.Key + " " + kv.Value)));
        return 0;
    }

    // ebx names matching a pattern, with their types
    static int Find(string pattern)
    {
        var re = new System.Text.RegularExpressions.Regex(pattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        int n = 0;
        foreach (EbxAssetEntry e in Am.EnumerateEbx("", false, false, true, ""))
            if (re.IsMatch(e.Name) && n++ < 80) Console.WriteLine("  " + e.Type + "  " + e.Name);
        Console.WriteLine(n + " match");
        return 0;
    }

    // where the blueprints matching a pattern are placed: every layer that references one, with
    // the reference's position (and the distance to x,z when given as "x,z")
    static int Where(string pattern, string near)
    {
        var re = new System.Text.RegularExpressions.Regex(pattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        var bps = Am.EnumerateEbx("", false, false, true, "").Where(e => re.IsMatch(e.Name)).ToDictionary(e => e.Guid, e => e);
        float nx = 0, nz = 0;
        bool hasNear = near.Contains(",");
        if (hasNear) { var p = near.Split(','); nx = float.Parse(p[0], System.Globalization.CultureInfo.InvariantCulture); nz = float.Parse(p[1], System.Globalization.CultureInfo.InvariantCulture); }
        var rows = new List<Tuple<float, string>>();
        foreach (string type in new[] { "WorldPartData", "SubWorldData", "LevelData" })
            foreach (EbxAssetEntry layer in Am.EnumerateEbx(type, false, false, true, ""))
            {
                if (!layer.EnumerateDependencies().Any(g => bps.ContainsKey(g))) continue;
                foreach (object o in Am.GetEbx(layer, false).Objects)
                {
                    if (!(o.GetType().Name.EndsWith("ReferenceObjectData"))) continue;
                    var pr = (FrostySdk.Ebx.PointerRef)((dynamic)o).Blueprint;
                    if (pr.Type != FrostySdk.IO.PointerRefType.External || !bps.ContainsKey(pr.External.FileGuid)) continue;
                    dynamic bt = ((dynamic)o).BlueprintTransform;
                    dynamic t = bt.trans;
                    float d = hasNear ? (float)Math.Sqrt(Math.Pow((float)t.x - nx, 2) + Math.Pow((float)t.z - nz, 2)) : 0f;
                    // (02.12) the whole rotation too: a jump is a tilted copy, its up and forward say how
                    // and its object variation (a tinted mesh takes its colour from one)
                    var ov = (FrostySdk.Ebx.PointerRef)((dynamic)o).ObjectVariation;
                    EbxAssetEntry ove = ov.Type == FrostySdk.IO.PointerRefType.External ? Am.GetEbxEntry(ov.External.FileGuid) : null;
                    string ovs = ov.Type == FrostySdk.IO.PointerRefType.External ? " variation " + (ove == null ? "?" : ove.Name) : "";
                    rows.Add(Tuple.Create(d, string.Format("{0,7:0} m  ({1:0.0} {2:0.0} {3:0.0}) up {6} fwd {7}  {4}  in {5}{8}", d, (float)t.x, (float)t.y, (float)t.z,
                        bps[pr.External.FileGuid].Name, layer.Name, V(bt.up), V(bt.forward), ovs)));
                }
            }
        foreach (var r in rows.OrderBy(r => r.Item1).Take(40)) Console.WriteLine(r.Item2);
        Console.WriteLine(rows.Count + " placed");
        return 0;
    }

    // a written mod read back: its details, its resources, and each ebx's road references
    static int Check(string modPath)
    {
        using (var fs = new FileStream(modPath, FileMode.Open, FileAccess.Read))
        {
            var reader = new Frosty.Core.IO.FrostyModReader(fs);
            if (!reader.IsValid) { Console.WriteLine("NOT a valid Frosty mod"); return 1; }
            var details = reader.ReadModDetails();
            Console.WriteLine(string.Format("mod v{0} game v{1}: {2} by {3} ({4}, {5})", reader.Version, reader.GameVersion,
                details.Title, details.Author, details.Category, details.Version));
            foreach (var res in reader.ReadResources())
            {
                Console.WriteLine(string.Format("  {0} {1} size {2} handler {3} added bundles {4}", res.Type, res.Name, res.Size,
                    res.HasHandler, string.Join(",", res.AddedBundles)));
                if (res.Type.ToString() == "Chunk")
                {
                    var props = res.GetType().GetFields(BindingFlags.NonPublic | BindingFlags.Instance).Where(fi => !fi.Name.Contains("Bundles")).Select(fi => fi.Name.TrimStart('_') + "=" + fi.GetValue(res));
                    Console.WriteLine("    chunk meta: " + string.Join(" ", props));
                    byte[] cdata = reader.GetResourceData(res);
                    Console.WriteLine("    chunk data in the mod: " + (cdata == null ? "none" : cdata.Length + " B stored"));
                }
                if (res.Type.ToString() != "Ebx" || res.Size == 0) continue;
                byte[] raw = reader.GetResourceData(res);
                using (Stream ebx = Rm.GetResourceData(raw))
                {
                    EbxAsset asset = EbxReader.CreateProjectReader(ebx).ReadAsset<EbxAsset>();
                    if (asset.RootObject.GetType().Name == "MeshVariationDatabase") Console.WriteLine("    variation entries: " + ((System.Collections.IList)((dynamic)asset.RootObject).Entries).Count);
                    int refs = 0;
                    foreach (object o in asset.Objects)
                    {
                        if (o.GetType().Name != "ReferenceObjectData") continue;
                        refs++;
                        dynamic r = o;
                        int id = (int)r.GetInstanceGuid().InternalId;
                        if (Math.Abs((float)r.BlueprintTransform.right.x - 1f) < 0.001f && !((FrostySdk.Ebx.PointerRef)r.Blueprint).External.FileGuid.Equals(Am.GetEbxEntry("Levels/HP2/Roads/R21_SL2-Road-90b2cf9d-d621-4352-96e7-9e422f530242-Part1").Guid)) continue;
                        var pr = (FrostySdk.Ebx.PointerRef)r.Blueprint;
                        EbxAssetEntry bp = pr.Type == FrostySdk.IO.PointerRefType.External ? Am.GetEbxEntry(pr.External.FileGuid) : null;
                        dynamic t = r.BlueprintTransform;
                        Console.WriteLine(string.Format("    id {0} {1}\n      trans {2} right {3} up {4} fwd {5} flags 0x{6:X8}", id,
                            bp == null ? "?" : bp.Name, V(t.trans), V(t.right), V(t.up), V(t.forward), (uint)r.Flags));
                    }
                    // (03.12) the streaming zones' outlines: each one the mod draws anew, against the game's
                    if (res.Name.Equals(StreamShapes, StringComparison.OrdinalIgnoreCase))
                    {
                        var game = Am.GetEbx(Am.GetEbxEntry(StreamShapes), false).Objects.Where(o => o.GetType().Name == "VolumeVectorShapeData")
                            .ToDictionary(o => (Guid)((dynamic)o).GetInstanceGuid().ExportedGuid, o => Outline(o));
                        int same = 0;
                        foreach (object o in asset.Objects.Where(o => o.GetType().Name == "VolumeVectorShapeData"))
                        {
                            Guid g = ((dynamic)o).GetInstanceGuid().ExportedGuid;
                            var now = Outline(o);
                            List<double[]> was;
                            if (game.TryGetValue(g, out was) && was.Count == now.Count && was.Zip(now, (a, b) => Math.Abs(a[0] - b[0]) + Math.Abs(a[1] - b[1])).All(d => d < 0.01)) { same++; continue; }
                            Console.WriteLine(string.Format(System.Globalization.CultureInfo.InvariantCulture, "    zone shape {0}: {1} points, {2:0.00} km2 (game: {3})", g, now.Count, Area(now) / 1e6,
                                was == null ? "none" : was.Count + " points, " + (Area(was) / 1e6).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture) + " km2"));
                            Console.WriteLine("      " + string.Join(" ", now.Select(p => string.Format(System.Globalization.CultureInfo.InvariantCulture, "({0:0},{1:0})", p[0], p[1]))));
                        }
                        Console.WriteLine("    zone shapes as in the game: " + same);
                    }
                    // (02.12) a changed blueprint (the fence clusters) or subworld has no Objects list like a layer
                    if (asset.RootObject.GetType().Name != "MeshVariationDatabase")
                    {
                        PropertyInfo op = asset.RootObject.GetType().GetProperty("Objects");
                        Console.WriteLine("    road/other references: " + refs + (op == null ? ", a " + asset.RootObject.GetType().Name : ", in the root's list " + ((System.Collections.IList)op.GetValue(asset.RootObject)).Count));
                    }
                }
            }
        }
        return 0;
    }

    // (02.12) another author's mod against the game: each ebx it carries, object by object (by instance
    // guid) - removed, added, and every property whose value differs, down through structs and lists
    static int ModDiff(string modPath, string filter)
    {
        using (var fs = new FileStream(modPath, FileMode.Open, FileAccess.Read))
        {
            var reader = new Frosty.Core.IO.FrostyModReader(fs);
            if (!reader.IsValid) { Console.WriteLine("NOT a valid Frosty mod"); return 1; }
            var details = reader.ReadModDetails();
            Console.WriteLine("mod: " + details.Title + " by " + details.Author + " " + details.Version);
            foreach (var res in reader.ReadResources())
            {
                string type = res.Type.ToString();
                if (type == "Embedded" || type == "Bundle") continue;
                if (filter != "" && res.Name.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0) continue;
                if (type != "Ebx") { Console.WriteLine("== " + type + " " + res.Name + " size " + res.Size); continue; }
                EbxAssetEntry entry = Am.GetEbxEntry(res.Name);
                byte[] raw = reader.GetResourceData(res);
                EbxAsset mod;
                using (Stream ebx = Rm.GetResourceData(raw)) mod = EbxReader.CreateProjectReader(ebx).ReadAsset<EbxAsset>();
                if (entry == null)
                {
                    Console.WriteLine("== NEW ebx " + res.Name + " (" + mod.RootObject.GetType().Name + ", " + mod.Objects.Count() + " objects)");
                    foreach (object o in mod.Objects) Console.WriteLine("    + " + Describe(o));
                    continue;
                }
                EbxAsset orig = Am.GetEbx(entry, false);
                Console.WriteLine("== " + res.Name + " (" + orig.RootObject.GetType().Name + ")");
                var a = new Dictionary<string, object>();
                foreach (object o in orig.Objects) a[((dynamic)o).GetInstanceGuid().ToString()] = o;
                var b = new Dictionary<string, object>();
                foreach (object o in mod.Objects) b[((dynamic)o).GetInstanceGuid().ToString()] = o;
                foreach (var kv in a) if (!b.ContainsKey(kv.Key)) Console.WriteLine("    - " + Describe(kv.Value) + Named(kv.Value));
                foreach (var kv in b) if (!a.ContainsKey(kv.Key))
                {
                    Console.WriteLine("    + " + Describe(kv.Value) + Named(kv.Value));
                    if (kv.Key.StartsWith("00000000-")) continue;      // a renumbered internal object, not a new one
                    var lines = new List<string>();
                    DiffValue(null, kv.Value, "", 0, lines, true);
                    foreach (string l in lines.Take(25)) Console.WriteLine("        " + l);
                }
                // (02.12) static model groups: their members matched by blueprint, not by the renumbered ids
                var ga = orig.Objects.Where(o => o.GetType().Name == "StaticModelGroupEntityData").ToList();
                var gb = mod.Objects.Where(o => o.GetType().Name == "StaticModelGroupEntityData").ToList();
                Func<object, Dictionary<string, object>> members = g =>
                {
                    var d = new Dictionary<string, object>();
                    foreach (object m in (System.Collections.IEnumerable)((dynamic)g).MemberDatas) d[Describe(((dynamic)m).MemberType)] = m;
                    return d;
                };
                for (int gi = 0; gi < ga.Count; gi++)
                {
                    var ma = members(ga[gi]);
                    if (gb.Count == 0) break;
                    var mb = gb.Select(members).OrderByDescending(d => d.Keys.Count(ma.ContainsKey)).First();
                    Console.WriteLine("    group " + gi + ": " + ma.Count + " members, in the mod " + mb.Count);
                    foreach (var kv in ma)
                    {
                        object m;
                        if (!mb.TryGetValue(kv.Key, out m)) { Console.WriteLine("    group " + gi + " member gone: " + kv.Key); continue; }
                        var lines = new List<string>();
                        DiffValue(kv.Value, m, "", 0, lines, false);
                        if (lines.Count > 0) Console.WriteLine("    group " + gi + " member " + kv.Key + ": " + string.Join("; ", lines.Take(12)));
                    }
                    foreach (var kv in mb) if (!ma.ContainsKey(kv.Key)) Console.WriteLine("    group " + gi + " member new: " + kv.Key);
                }
                foreach (var kv in a)
                {
                    object m;
                    if (!b.TryGetValue(kv.Key, out m)) continue;
                    var lines = new List<string>();
                    DiffValue(kv.Value, m, "", 0, lines, true);
                    if (lines.Count == 0) continue;
                    Console.WriteLine("    ~ " + Describe(kv.Value) + Named(kv.Value));
                    foreach (string l in lines.Take(60)) Console.WriteLine("        " + l);
                    if (lines.Count > 60) Console.WriteLine("        ... " + (lines.Count - 60) + " more");
                }
            }
        }
        return 0;
    }

    // (03.12, the streaming zones) a connection's end: the object it names, by type and instance guid, and
    // the file it lives in when that is another ebx
    static readonly Dictionary<Guid, EbxAsset> refAssets = new Dictionary<Guid, EbxAsset>();
    static string RefName(object end, string here)
    {
        var pr = (FrostySdk.Ebx.PointerRef)end;
        if (pr.Type == FrostySdk.IO.PointerRefType.Null) return "null";
        if (pr.Type == FrostySdk.IO.PointerRefType.Internal) return here + ":" + Describe(pr.Internal);
        EbxAssetEntry e = Am.GetEbxEntry(pr.External.FileGuid);
        if (e == null) return pr.External.FileGuid + ":" + pr.External.ClassGuid;
        EbxAsset a;
        if (!refAssets.TryGetValue(e.Guid, out a)) { a = Am.GetEbx(e, false); refAssets[e.Guid] = a; }
        object o = a.Objects.FirstOrDefault(x => ((dynamic)x).GetInstanceGuid().ExportedGuid == pr.External.ClassGuid);
        return e.Name.ToLowerInvariant() + ":" + (o == null ? "? " + pr.External.ClassGuid : Describe(o));
    }

    static int Conns(string name, string filter)
    {
        EbxAsset asset = Am.GetEbx(Am.GetEbxEntry(name), false);
        foreach (object o in asset.Objects)
            foreach (string list in new[] { "EventConnections", "PropertyConnections", "LinkConnections" })
            {
                PropertyInfo lp = o.GetType().GetProperty(list);
                if (lp == null) continue;
                foreach (dynamic c in (System.Collections.IEnumerable)lp.GetValue(o))
                {
                    string line;
                    if (list == "EventConnections")
                        line = string.Format("event {0} -> {1} | {2:x8} -> {3:x8} {4}", RefName(c.Source, "here"), RefName(c.Target, "here"),
                            (uint)(int)c.SourceEvent.Id, (uint)(int)c.TargetEvent.Id, c.TargetType);
                    else
                        line = string.Format("{0} {1} -> {2} | {3:x8} -> {4:x8}", list == "LinkConnections" ? "link" : "prop", RefName(c.Source, "here"), RefName(c.Target, "here"),
                            (uint)(int)c.SourceFieldId, (uint)(int)c.TargetFieldId);
                    if (filter == "" || line.IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0) Console.WriteLine(line);
                }
            }
        return 0;
    }

    // (03.12, the out-of-bounds softlock) the roads' streaming, as the game has it:
    //   layer0_roads_streaming_schematics  117 RaceStreamZoneEntityData {SubWorldBundleHashes, NeighborZones}
    //                                      1 RaceStreamControlEntityData {SubWorldInfos: 197 bundles, their parents}
    //   layer1_roads_streaming             117 VolumeVectorShapeData (the zones' outlines, in no Objects list)
    //   Levels/HP2/ROADS (SubWorldData)    the links: zone.Volumes -> its shape (field hash 0x43a9589e),
    //                                      zone.AdjacentZones -> a zone (0x438fe3da)
    // Field names from their Frostbite hashes (h = h * 33 ^ c from 5381).
    public const string StreamSchematics = "levels/hp2/roads/layer0_roads_streaming_schematics";
    public const string StreamShapes = "levels/hp2/roads/layer1_roads_streaming";
    public const string StreamSubWorld = "Levels/HP2/ROADS";
    public const uint FieldVolumes = 0x43a9589e, FieldAdjacentZones = 0x438fe3da;

    static int Zones(string outPath)
    {
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        EbxAsset zl = Am.GetEbx(Am.GetEbxEntry(StreamSchematics), false);
        EbxAsset sl = Am.GetEbx(Am.GetEbxEntry(StreamShapes), false);
        EbxAsset rw = Am.GetEbx(Am.GetEbxEntry(StreamSubWorld), false);
        Guid zFile = Am.GetEbxEntry(StreamSchematics).Guid, sFile = Am.GetEbxEntry(StreamShapes).Guid;
        dynamic control = zl.Objects.First(o => o.GetType().Name == "RaceStreamControlEntityData");
        var names = new Dictionary<uint, string>();
        var parents = new Dictionary<uint, uint>();
        var sw = new List<string>();
        foreach (dynamic i in (System.Collections.IEnumerable)control.SubWorldInfos)
        {
            names[(uint)i.BundleHash] = (string)i.BundleName;
            parents[(uint)i.BundleHash] = (uint)i.ParentBundleHash;
        }
        foreach (dynamic i in (System.Collections.IEnumerable)control.SubWorldInfos)
        {
            uint ph = (uint)i.ParentBundleHash;
            sw.Add(string.Format(inv, "{{\"name\":\"{0}\",\"hash\":{1},\"parent\":\"{2}\",\"parentHash\":{3},\"installStage\":{4},\"heap\":\"{5}\",\"heapSize\":{6}}}",
                ((string)i.BundleName).ToLowerInvariant(), (uint)i.BundleHash, names.ContainsKey(ph) ? names[ph].ToLowerInvariant() : "", ph, (int)i.InstallStage,
                i.BundleHeapInfo.HeapType.ToString(), (uint)i.BundleHeapInfo.InitialSize));
        }
        var shapes = sl.Objects.Where(o => o.GetType().Name == "VolumeVectorShapeData").ToDictionary(o => (Guid)((dynamic)o).GetInstanceGuid().ExportedGuid, o => (dynamic)o);
        var volumes = new Dictionary<Guid, List<Guid>>();
        var adjacent = new Dictionary<Guid, List<Guid>>();
        foreach (dynamic c in (System.Collections.IEnumerable)((dynamic)rw.RootObject).LinkConnections)
        {
            var s = (FrostySdk.Ebx.PointerRef)c.Source; var t = (FrostySdk.Ebx.PointerRef)c.Target;
            if (s.Type != FrostySdk.IO.PointerRefType.External || s.External.FileGuid != zFile || t.Type != FrostySdk.IO.PointerRefType.External) continue;
            uint field = (uint)(int)c.SourceFieldId;
            var into = field == FieldVolumes ? volumes : field == FieldAdjacentZones ? adjacent : null;
            if (into == null) continue;
            if (!into.ContainsKey(s.External.ClassGuid)) into[s.External.ClassGuid] = new List<Guid>();
            into[s.External.ClassGuid].Add(t.External.ClassGuid);
        }
        Func<Guid, string> pts = g =>
        {
            dynamic sh = shapes[g];
            var p = new List<string>();
            foreach (dynamic v in (System.Collections.IEnumerable)sh.Points) p.Add(string.Format(inv, "[{0:0.###},{1:0.###}]", (float)v.x, (float)v.z));
            float y = 0; foreach (dynamic v in (System.Collections.IEnumerable)sh.Points) { y = (float)v.y; break; }
            return string.Format(inv, "{{\"guid\":\"{0}\",\"y\":{1:0.###},\"height\":{2:0.###},\"closed\":{3},\"points\":[{4}]}}", g, y, (float)sh.Height,
                ((bool)sh.IsClosed).ToString().ToLowerInvariant(), string.Join(",", p));
        };
        var zones = new List<string>();
        foreach (object o in zl.Objects)
        {
            if (o.GetType().Name != "RaceStreamZoneEntityData") continue;
            dynamic z = o;
            Guid g = z.GetInstanceGuid().ExportedGuid;
            var hashes = new List<uint>();
            foreach (object h in (System.Collections.IEnumerable)z.SubWorldBundleHashes) hashes.Add(Convert.ToUInt32(h));
            var nb = new List<string>();
            foreach (object r in (System.Collections.IEnumerable)z.NeighborZones)
            {
                var pr = (FrostySdk.Ebx.PointerRef)r;
                nb.Add("\"" + (pr.Type == FrostySdk.IO.PointerRefType.Internal ? ((dynamic)pr.Internal).GetInstanceGuid().ExportedGuid.ToString() : pr.External.ClassGuid.ToString()) + "\"");
            }
            List<Guid> vs, ad;
            volumes.TryGetValue(g, out vs); adjacent.TryGetValue(g, out ad);
            zones.Add(string.Format(inv, "{{\"guid\":\"{0}\",\"id\":{1},\"sublevels\":[{2}],\"hashes\":[{3}],\"neighbors\":[{4}],\"adjacent\":[{5}],\"volumes\":[{6}]}}",
                g, (int)z.GetInstanceGuid().InternalId,
                string.Join(",", hashes.Select(h => "\"" + (names.ContainsKey(h) ? names[h].ToLowerInvariant() : "?" + h) + "\"")),
                string.Join(",", hashes), string.Join(",", nb),
                string.Join(",", (ad ?? new List<Guid>()).Select(a => "\"" + a + "\"")),
                string.Join(",", (vs ?? new List<Guid>()).Where(shapes.ContainsKey).Select(pts))));
        }
        using (var w = new StreamWriter(outPath))
        {
            w.WriteLine("{\"control\":{\"guid\":\"" + control.GetInstanceGuid().ExportedGuid + "\",\"enableOnStartup\":" + ((bool)control.EnableOnStartup).ToString().ToLowerInvariant() + ",");
            w.WriteLine("\"subworlds\":[\n" + string.Join(",\n", sw) + "]},");
            w.WriteLine("\"zones\":[\n" + string.Join(",\n", zones) + "]}");
        }
        Console.WriteLine(zones.Count + " zones, " + sw.Count + " subworlds, " + volumes.Values.Sum(v => v.Count) + " volume links, " + adjacent.Values.Sum(v => v.Count) + " adjacency links -> " + outPath);
        return 0;
    }

    static string Named(object o)
    {
        foreach (string pn in new[] { "Name", "DebugName" })
        {
            PropertyInfo p = o.GetType().GetProperty(pn);
            if (p == null) continue;
            object v = p.GetValue(o);
            if (v != null && v.ToString() != "") return " \"" + v + "\"";
        }
        return "";
    }

    static bool IsContainer(object o) { return o != null && o.GetType().GetMethod("GetInstanceGuid") != null; }

    static string Describe(object o)
    {
        if (o == null) return "null";
        if (o is FrostySdk.Ebx.PointerRef)
        {
            var pr = (FrostySdk.Ebx.PointerRef)o;
            if (pr.Type == FrostySdk.IO.PointerRefType.Null) return "null";
            if (pr.Type == FrostySdk.IO.PointerRefType.Internal) return "->" + Describe(pr.Internal);
            EbxAssetEntry e = Am.GetEbxEntry(pr.External.FileGuid);
            return "->[" + (e == null ? pr.External.FileGuid.ToString() : e.Name) + " " + pr.External.ClassGuid + "]";
        }
        if (IsContainer(o)) return o.GetType().Name + " " + ((dynamic)o).GetInstanceGuid();
        return Convert.ToString(o, System.Globalization.CultureInfo.InvariantCulture);
    }

    // a value in one line: leaves as they are, structs as {name=value ...}, lists by count and their first items
    static string Flat(object o)
    {
        if (o == null) return "null";
        if (IsLeaf(o) || IsContainer(o)) return Describe(o);
        var l = o as System.Collections.IList;
        if (l != null) return "[" + l.Count + ": " + string.Join(", ", l.Cast<object>().Take(6).Select(Flat)) + (l.Count > 6 ? ", ..." : "") + "]";
        return "{" + string.Join(" ", o.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance).Where(p => p.GetIndexParameters().Length == 0).Select(p => { object v; try { v = p.GetValue(o); } catch { v = "?"; } return p.Name + "=" + Flat(v); })) + "}";
    }

    static bool IsLeaf(object o)
    {
        Type t = o.GetType();
        return t.IsPrimitive || t.IsEnum || o is string || o is Guid || t.Name == "CString" || t.Name == "FileRef"
            || t.Name == "TypeRef" || t.Name == "ResourceRef" || o is FrostySdk.Ebx.PointerRef || o is decimal;
    }

    static void DiffValue(object a, object b, string path, int depth, List<string> outp, bool top)
    {
        if (a == null && b == null) return;
        if (a == null && top) { foreach (PropertyInfo p in b.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance)) { if (p.GetIndexParameters().Length > 0) continue; object v; try { v = p.GetValue(b); } catch { continue; } outp.Add("." + p.Name + " = " + Flat(v)); } return; }
        if (a == null || b == null || a.GetType() != b.GetType()) { outp.Add(path + ": " + Describe(a) + " => " + Describe(b)); return; }
        if (IsLeaf(a)) { string sa = Describe(a), sb = Describe(b); if (sa != sb) outp.Add(path + ": " + sa + " => " + sb); return; }
        if (!top && IsContainer(a))
        {
            string ga = ((dynamic)a).GetInstanceGuid().ToString(), gb = ((dynamic)b).GetInstanceGuid().ToString();
            if (ga != gb) outp.Add(path + ": " + Describe(a) + " => " + Describe(b));
            return;
        }
        if (depth > 8) return;
        var la = a as System.Collections.IList;
        if (la != null)
        {
            var lb = (System.Collections.IList)b;
            int n = Math.Min(la.Count, lb.Count);
            for (int i = 0; i < n; i++) DiffValue(la[i], lb[i], path + "[" + i + "]", depth + 1, outp, false);
            for (int i = n; i < la.Count; i++) outp.Add(path + "[" + i + "] removed: " + Describe(la[i]));
            for (int i = n; i < lb.Count; i++) outp.Add(path + "[" + i + "] added: " + Describe(lb[i]));
            if (la.Count != lb.Count) outp.Add(path + ": count " + la.Count + " => " + lb.Count);
            return;
        }
        foreach (PropertyInfo p in a.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            if (p.GetIndexParameters().Length > 0 || !p.CanRead) continue;
            object va, vb;
            try { va = p.GetValue(a); vb = p.GetValue(b); } catch { continue; }
            DiffValue(va, vb, path + "." + p.Name, depth + 1, outp, false);
        }
    }

    static dynamic Vec(float x, float y, float z)
    {
        dynamic v = TypeLibrary.CreateObject("Vec3");
        v.x = x; v.y = y; v.z = z;
        return v;
    }

    static int Explore()
    {
        var roads = Am.EnumerateEbx("ObjectBlueprint", false, false, true, "")
            .Where(e => e.Name.StartsWith("Levels/HP2/Roads/", StringComparison.OrdinalIgnoreCase)).ToList();
        Console.WriteLine("road blueprints: " + roads.Count);
        var byGuid = roads.ToDictionary(e => e.Guid, e => e);
        var layers = new List<Tuple<EbxAssetEntry, int>>();
        foreach (string type in new[] { "WorldPartData", "SubWorldData" })
        {
            foreach (EbxAssetEntry e in Am.EnumerateEbx(type, false, false, true, ""))
            {
                int n = e.EnumerateDependencies().Count(g => byGuid.ContainsKey(g));
                if (n > 0) layers.Add(Tuple.Create(e, n));
            }
        }
        Console.WriteLine("layers with road parts: " + layers.Count);
        foreach (var l in layers.OrderByDescending(x => x.Item2).Take(40))
            Console.WriteLine(string.Format("  {0,4}  {1}  ({2})", l.Item2, l.Item1.Name, l.Item1.Type));
        return 0;
    }

    // one layer: its road part references, each with its transform and its mesh's bounding box
    static int Layer(string name)
    {
        EbxAssetEntry entry = Am.GetEbxEntry(name);
        if (entry == null) { Console.WriteLine("no ebx " + name); return 1; }
        EbxAsset asset = Am.GetEbx(entry, false);
        dynamic root = asset.RootObject;
        int i = 0;
        foreach (object o in asset.Objects)
        {
            if (o.GetType().Name != "ReferenceObjectData") continue;
            dynamic r = o;
            var pr = (FrostySdk.Ebx.PointerRef)r.Blueprint;
            if (pr.Type != FrostySdk.IO.PointerRefType.External) continue;
            EbxAssetEntry bp = Am.GetEbxEntry(pr.External.FileGuid);
            if (bp == null || !bp.Name.StartsWith("Levels/HP2/Roads/", StringComparison.OrdinalIgnoreCase)) continue;
            dynamic t = r.BlueprintTransform;
            float[] box = MeshBox(bp);
            Console.WriteLine(string.Format("{0,3} {1}\n     trans {2} right {3} up {4} fwd {5}\n     mesh box {6}",
                i++, bp.Name, V(t.trans), V(t.right), V(t.up), V(t.forward),
                box == null ? "?" : string.Format("min ({0:0.0} {1:0.0} {2:0.0}) max ({3:0.0} {4:0.0} {5:0.0})", box[0], box[1], box[2], box[3], box[4], box[5])));
        }
        Console.WriteLine("road references: " + i + " of " + asset.Objects.Count() + " objects; root " + root.GetType().Name);
        return 0;
    }

    static string V(dynamic v) { return string.Format("({0:0.00} {1:0.00} {2:0.00})", (float)v.x, (float)v.y, (float)v.z); }

    // the bounding box at the head of the mesh's MeshSet resource (min xyz w, max xyz w)
    static float[] MeshBox(EbxAssetEntry blueprint)
    {
        try
        {
            EbxAsset bpAsset = Am.GetEbx(blueprint, false);
            dynamic bp = bpAsset.RootObject;
            var objRef = (FrostySdk.Ebx.PointerRef)bp.Object;
            dynamic smed = objRef.Internal;
            var meshRef = (FrostySdk.Ebx.PointerRef)smed.Mesh;
            EbxAssetEntry meshEntry = Am.GetEbxEntry(meshRef.External.FileGuid);
            dynamic mesh = Am.GetEbx(meshEntry, false).RootObject;
            ulong rid = (ulong)mesh.MeshSetResource;
            ResAssetEntry res = Am.GetResEntry(rid);
            using (Stream s = Am.GetRes(res))
            using (var br = new BinaryReader(s))
            {
                var f = new float[8];
                for (int k = 0; k < 8; k++) f[k] = br.ReadSingle();
                return new[] { f[0], f[1], f[2], f[4], f[5], f[6] };
            }
        }
        catch (Exception ex) { Console.WriteLine("     (box: " + ex.GetType().Name + " " + ex.Message + ")"); return null; }
    }
}
