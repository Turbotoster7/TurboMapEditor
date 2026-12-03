// RoadLib: the county's road parts as a library, and every placement transform of the game (03.12).
// A separate console tool next to RoadTool (same FrostySdk setup, read-only: it writes no mod). Build:
//   powershell -NoProfile -File tool\build_roadlib.ps1   (build.ps1's csc line with this source and RoadLib.exe)
// Run with that folder as the current directory:
//   RoadLib parts <outdir>        every blueprint under Levels/HP2/Roads/: meta (parts.tsv), lod0 geometry (meshes.bin)
//   RoadLib refs <out.tsv>        every ReferenceObjectData of the game with its full transform (the scale scan)
//   RoadLib groups <out.tsv>      static model group members: transforms kept in the ebx, counts, physics ranges
//   RoadLib resdump <regex> <dir> res whose name matches, raw (the baked Havok of the groups, the parts' physics)
//   RoadLib roadtex <outdir>      the textures the parts' MeshVariationDatabase entries name (roadtex.tsv, textures.tsv)
//   RoadLib probe <mesh asset>    the mesh parser's objects, property by property (to read a new layout)
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using FrostySdk;
using FrostySdk.Interfaces;
using FrostySdk.IO;
using FrostySdk.Managers;

class LibLog : ILogger
{
    public void Log(string text, params object[] vars) { }
    public void LogWarning(string text, params object[] vars) { Console.WriteLine("  [warn] " + text); }
    public void LogError(string text, params object[] vars) { Console.WriteLine("  [error] " + text); }
}

static class RoadLib
{
    const string Game = @"C:\Program Files (x86)\Steam\steamapps\common\Need for Speed(TM) Rivals\";
    static FileSystem Fs;
    static ResourceManager Rm;
    static AssetManager Am;
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    static int Main(string[] args)
    {
        AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
        {
            string name = new AssemblyName(e.Name).Name + ".dll";
            if (name == "EbxClasses.dll")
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
        var log = new LibLog();
        ProfilesLibrary.Initialize(new List<Profile>());
        if (!ProfilesLibrary.Initialize("NFS14")) { Console.WriteLine("no NFS14 profile"); return 1; }
        Fs = new FileSystem(Game);
        foreach (FileSystemSource src in ProfilesLibrary.Sources) Fs.AddSource(src.Path, src.SubDirs);
        Fs.Initialize(null);
        Rm = new ResourceManager(Fs);
        Rm.SetLogger(log);
        Rm.Initialize();
        TypeLibrary.Initialize(true);
        Am = new AssetManager(Fs, Rm);
        Am.SetLogger(log);
        Am.Initialize(true, new AssetManagerImportResult());
        Frosty.Core.App.AssetManager = Am;
        Frosty.Core.App.FileSystem = Fs;
        Frosty.Core.App.ResourceManager = Rm;
        string mode = args.Length > 0 ? args[0] : "";
        if (mode == "probe") return Probe(args[1]);
        if (mode == "parts") return Parts(args[1]);
        if (mode == "refs") return Refs(args[1]);
        if (mode == "groups") return Groups(args[1]);
        if (mode == "resdump") return ResDump(args[1], args[2]);
        if (mode == "roadtex") return RoadTex(args[1]);
        Console.WriteLine("modes: parts, refs, groups, resdump, roadtex, probe");
        return 1;
    }

    static string Short(string name) { return name.Substring(name.LastIndexOf('/') + 1); }

    static EbxAssetEntry Ext(object pointerRef)
    {
        var pr = (FrostySdk.Ebx.PointerRef)pointerRef;
        return pr.Type == PointerRefType.External ? Am.GetEbxEntry(pr.External.FileGuid) : null;
    }

    static long ChunkSize(Guid id)
    {
        if (id == Guid.Empty) return 0;
        ChunkAssetEntry c = Am.GetChunkEntry(id);
        if (c == null) return -1;
        try { using (Stream s = Am.GetChunk(c)) return s.Length; } catch { return c.Size; }
    }

    static string Bundles(AssetEntry e) { return string.Join(",", e.Bundles.Select(b => Am.GetBundleEntry(b).Name)); }

    static string T(dynamic t)
    {
        return string.Format(Inv, "{0:R},{1:R},{2:R},{3:R},{4:R},{5:R},{6:R},{7:R},{8:R},{9:R},{10:R},{11:R}",
            (float)t.right.x, (float)t.right.y, (float)t.right.z, (float)t.up.x, (float)t.up.y, (float)t.up.z,
            (float)t.forward.x, (float)t.forward.y, (float)t.forward.z, (float)t.trans.x, (float)t.trans.y, (float)t.trans.z);
    }

    // (03.12, the road library) every road part of the county: what it is made of and what it costs to
    // bring (its mesh's resource and chunks, its Havok resource, the textures its materials name), and its
    // lod0 geometry section by section in its own frame, with the texture coordinates (the road's ribbon
    // runs u across, v along - the centreline and the length come from them, not from guesses).
    //   parts.tsv    one line a blueprint (columns in the header)
    //   textures.tsv one line a texture the parts' meshes name: size, bundles
    //   meshes.bin   per part: u32 index, u32 sections; per section: u16 n + name, u32 vertices, u32 triangles,
    //                vertices x 7 f32 (x y z u0 v0 u1 v1), triangles x 3 u32 (local to the section)
    static int Parts(string outDir)
    {
        Directory.CreateDirectory(outDir);
        var entries = Am.EnumerateEbx("", false, false, true, "")
            .Where(e => e.Name.StartsWith("Levels/HP2/Roads/", StringComparison.OrdinalIgnoreCase) && e.Type.EndsWith("Blueprint"))
            .OrderBy(e => e.Name, StringComparer.OrdinalIgnoreCase).ToList();
        Console.WriteLine(entries.Count + " blueprints under Levels/HP2/Roads/: " + string.Join(", ", entries.GroupBy(e => e.Type).Select(g => g.Key + " " + g.Count())));
        var textures = new Dictionary<Guid, string>();
        int index = 0, failed = 0;
        using (var tsv = new StreamWriter(Path.Combine(outDir, "parts.tsv")))
        using (var bin = new BinaryWriter(File.Create(Path.Combine(outDir, "meshes.bin"))))
        {
            tsv.WriteLine("index\tname\ttype\tbundles\tobject\tvisible\tmesh\tmesh_res\tlods\tlod_chunks\tvertices\ttriangles\tsections\tphysics\tphysics_res\trigid_bodies\tbody_types\ttextures\troad_data\tstreamed\tlocators");
            foreach (EbxAssetEntry e in entries)
            {
                string objType = "", visible = "", meshName = "", physName = "", bodyTypes = "", texList = "", roadData = "", streamed = "", locators = "";
                long meshRes = 0, physRes = 0, chunkBytes = 0; int lods = 0, verts = 0, tris = 0, bodies = 0;
                var secNames = new List<string>();
                try
                {
                    dynamic bp = Am.GetEbx(e, false).RootObject;
                    try { roadData = Convert.ToString(Ext(bp.RoadData) == null ? (((FrostySdk.Ebx.PointerRef)bp.RoadData).Type == PointerRefType.Internal ? "internal" : "") : Ext(bp.RoadData).Name); } catch { }
                    try { streamed = Convert.ToString(bp.IsStreamed); } catch { }
                    try { locators = Convert.ToString(((System.Collections.IList)bp.Locators).Count); } catch { }
                    var objRef = (FrostySdk.Ebx.PointerRef)bp.Object;
                    if (objRef.Type == PointerRefType.Internal)
                    {
                        dynamic smed = objRef.Internal;
                        objType = objRef.Internal.GetType().Name;
                        try { visible = Convert.ToString(smed.Visible); } catch { }
                        EbxAssetEntry meshEntry = null;
                        try { meshEntry = Ext(smed.Mesh); } catch { }
                        try
                        {
                            var pd = (FrostySdk.Ebx.PointerRef)smed.PhysicsData;
                            if (pd.Type == PointerRefType.Internal)
                            {
                                dynamic ped = pd.Internal;
                                EbxAssetEntry ha = Ext(ped.Asset);
                                if (ha != null)
                                {
                                    physName = ha.Name;
                                    dynamic hav = Am.GetEbx(ha, false).RootObject;
                                    ResAssetEntry hr = Am.GetResEntry((ulong)hav.Resource);
                                    if (hr != null) physRes = hr.Size;
                                }
                                foreach (object rb in (System.Collections.IEnumerable)ped.RigidBodies)
                                {
                                    var rr = (FrostySdk.Ebx.PointerRef)rb;
                                    bodies++;
                                    if (rr.Type == PointerRefType.Internal) bodyTypes += (bodyTypes == "" ? "" : ",") + ((dynamic)rr.Internal).RigidBodyType;
                                }
                            }
                        }
                        catch { }
                        if (meshEntry != null)
                        {
                            meshName = meshEntry.Name;
                            foreach (Guid d in meshEntry.EnumerateDependencies())
                            {
                                EbxAssetEntry te = Am.GetEbxEntry(d);
                                if (te == null || te.Type != "TextureAsset") continue;
                                texList += (texList == "" ? "" : ",") + te.Name;
                                if (!textures.ContainsKey(te.Guid)) textures[te.Guid] = te.Name;
                            }
                            dynamic mesh = Am.GetEbx(meshEntry, false).RootObject;
                            ResAssetEntry mr = Am.GetResEntry((ulong)mesh.MeshSetResource);
                            meshRes = mr.Size;
                            var ms = Am.GetResAs<MeshSetPlugin.Resources.MeshSet>(mr);
                            lods = ms.Lods.Count;
                            foreach (var lod in ms.Lods) { long c = ChunkSize(lod.ChunkId); if (c > 0) chunkBytes += c; }
                            var lod0 = ms.Lods[0];
                            byte[] buf;
                            if (lod0.ChunkId != Guid.Empty)
                                using (var cs = Am.GetChunk(Am.GetChunkEntry(lod0.ChunkId))) { var m = new MemoryStream(); cs.CopyTo(m); buf = m.ToArray(); }
                            else buf = lod0.InlineData;
                            var secs = lod0.Sections.Where(s => s.PrimitiveCount > 0).ToList();
                            bin.Write(index); bin.Write(secs.Count);
                            int iu = lod0.IndexUnitSize / 8;
                            foreach (var sec in secs)
                            {
                                secNames.Add(sec.Name + ":" + sec.PrimitiveCount);
                                byte[] nb = System.Text.Encoding.UTF8.GetBytes(sec.Name ?? "");
                                bin.Write((ushort)nb.Length); bin.Write(nb);
                                var decl = sec.GeometryDeclDesc[0];
                                int stride = decl.Streams[0].VertexStride;
                                Func<string, FrostySdk.GeometryDeclarationDesc.Element?> el = u =>
                                {
                                    foreach (var x in decl.Elements) if (x.Usage.ToString() == u) return x;
                                    return null;
                                };
                                var pos = el("Pos"); var uv0 = el("TexCoord0"); var uv1 = el("TexCoord1");
                                bin.Write((int)sec.VertexCount); bin.Write((int)sec.PrimitiveCount);
                                for (int v = 0; v < sec.VertexCount; v++)
                                {
                                    int o = (int)sec.VertexOffset + v * stride;
                                    float[] p = Read3(buf, o + pos.Value.Offset, pos.Value.Format.ToString());
                                    bin.Write(p[0]); bin.Write(p[1]); bin.Write(p[2]);
                                    float[] a = uv0 == null ? new[] { float.NaN, float.NaN } : Read2(buf, o + uv0.Value.Offset, uv0.Value.Format.ToString());
                                    float[] b = uv1 == null ? new[] { float.NaN, float.NaN } : Read2(buf, o + uv1.Value.Offset, uv1.Value.Format.ToString());
                                    bin.Write(a[0]); bin.Write(a[1]); bin.Write(b[0]); bin.Write(b[1]);
                                }
                                for (int t = 0; t < sec.PrimitiveCount * 3; t++)
                                {
                                    long at = lod0.VertexBufferSize + ((long)sec.StartIndex + t) * iu;
                                    bin.Write(iu == 2 ? (int)BitConverter.ToUInt16(buf, (int)at) : (int)BitConverter.ToUInt32(buf, (int)at));
                                }
                                verts += (int)sec.VertexCount; tris += (int)sec.PrimitiveCount;
                            }
                        }
                        else { bin.Write(index); bin.Write(0); }
                    }
                    else { objType = objRef.Type.ToString(); bin.Write(index); bin.Write(0); }
                }
                catch (Exception ex) { failed++; Console.WriteLine("  ! " + e.Name + ": " + ex.GetType().Name + " " + ex.Message); bin.Write(index); bin.Write(0); }
                tsv.WriteLine(string.Join("\t", new object[] { index, e.Name, e.Type, Bundles(e), objType, visible, meshName, meshRes, lods, chunkBytes, verts, tris,
                    string.Join(";", secNames), physName, physRes, bodies, bodyTypes, texList, roadData, streamed, locators }));
                index++;
                if (index % 200 == 0) Console.WriteLine("  " + index + " parts");
            }
        }
        using (var w = new StreamWriter(Path.Combine(outDir, "textures.tsv")))
        {
            w.WriteLine("name\tres\tchunk\tbundles");
            foreach (var kv in textures)
            {
                EbxAssetEntry te = Am.GetEbxEntry(kv.Key);
                long res = 0, chunk = 0;
                try
                {
                    dynamic tex = Am.GetEbx(te, false).RootObject;
                    ResAssetEntry tre = Am.GetResEntry((ulong)tex.Resource);
                    res = tre.Size;
                    var texture = Am.GetResAs<FrostySdk.Resources.Texture>(tre);
                    chunk = ChunkSize(texture.ChunkId);
                }
                catch { }
                w.WriteLine(kv.Value + "\t" + res + "\t" + chunk + "\t" + Bundles(te));
            }
        }
        Console.WriteLine(index + " parts (" + failed + " failed), " + textures.Count + " textures -> " + outDir);
        return 0;
    }

    static float[] Read3(byte[] b, int o, string fmt)
    {
        if (fmt.StartsWith("Float")) return new[] { BitConverter.ToSingle(b, o), BitConverter.ToSingle(b, o + 4), BitConverter.ToSingle(b, o + 8) };
        return new[] { Half(b, o), Half(b, o + 2), Half(b, o + 4) };
    }

    static float[] Read2(byte[] b, int o, string fmt)
    {
        if (fmt.StartsWith("Float")) return new[] { BitConverter.ToSingle(b, o), BitConverter.ToSingle(b, o + 4) };
        if (fmt.StartsWith("Half")) return new[] { Half(b, o), Half(b, o + 2) };
        return new[] { float.NaN, float.NaN };
    }

    static float Half(byte[] b, int o)
    {
        int h = BitConverter.ToUInt16(b, o);
        int s = (h >> 15) & 1, ex = (h >> 10) & 0x1F, m = h & 0x3FF;
        float v = ex == 0 ? m / 1024f * (float)Math.Pow(2, -14) : ex == 31 ? float.NaN : (1 + m / 1024f) * (float)Math.Pow(2, ex - 15);
        return s == 1 ? -v : v;
    }

    // (03.12, "does the engine honour scale?") every ReferenceObjectData (and its kinds: world parts,
    // subworlds, prefabs...) in every layer, subworld, level and blueprint of the game, with the full
    // transform, and what the blueprint it places is: its object's type, whether that has physics. A
    // matrix whose columns are not unit length is a scaled placement; with physics it shows what the
    // game itself asks of the physics.
    static readonly Dictionary<Guid, string> bpInfo = new Dictionary<Guid, string>();
    static string BlueprintInfo(EbxAssetEntry bp)
    {
        string s;
        if (bpInfo.TryGetValue(bp.Guid, out s)) return s;
        string objType = "", phys = "", mesh = "";
        try
        {
            dynamic root = Am.GetEbx(bp, false).RootObject;
            var objRef = (FrostySdk.Ebx.PointerRef)root.Object;
            if (objRef.Type == PointerRefType.Internal)
            {
                dynamic o = objRef.Internal;
                objType = objRef.Internal.GetType().Name;
                try { var pd = (FrostySdk.Ebx.PointerRef)o.PhysicsData; phys = pd.Type == PointerRefType.Null ? "" : "physics"; } catch { }
                try { EbxAssetEntry me = Ext(o.Mesh); if (me != null) mesh = me.Name; } catch { }
            }
            else if (objRef.Type == PointerRefType.External) objType = "external";
        }
        catch { }
        s = objType + "\t" + phys + "\t" + mesh;
        bpInfo[bp.Guid] = s;
        return s;
    }

    static int Refs(string outPath)
    {
        var holders = Am.EnumerateEbx("", false, false, true, "")
            .Where(e => e.Type.EndsWith("Blueprint") || e.Type == "WorldPartData" || e.Type == "SubWorldData" || e.Type == "LevelData").ToList();
        Console.WriteLine(holders.Count + " assets to read: " + string.Join(", ", holders.GroupBy(e => e.Type).OrderByDescending(g => g.Count()).Take(12).Select(g => g.Key + " " + g.Count())));
        int n = 0, read = 0;
        using (var w = new StreamWriter(outPath))
        {
            w.WriteLine("holder\tholder_type\tref_type\tblueprint\tblueprint_type\tobject\tphysics\tmesh\trx\try\trz\tux\tuy\tuz\tfx\tfy\tfz\ttx\tty\ttz");
            foreach (EbxAssetEntry h in holders)
            {
                EbxAsset a;
                try { a = Am.GetEbx(h, false); } catch { continue; }
                if (++read % 5000 == 0) Console.WriteLine("  " + read + " read, " + n + " references");
                foreach (object o in a.Objects)
                {
                    string tn = o.GetType().Name;
                    if (!tn.EndsWith("ReferenceObjectData")) continue;
                    dynamic r = o;
                    string bpName = "", bpType = "", info = "\t\t";
                    try
                    {
                        EbxAssetEntry bp = Ext(r.Blueprint);
                        if (bp != null) { bpName = bp.Name; bpType = bp.Type; info = BlueprintInfo(bp); }
                    }
                    catch { }
                    string tr;
                    try { tr = T(r.BlueprintTransform).Replace(',', '\t'); } catch { continue; }
                    w.WriteLine(h.Name + "\t" + h.Type + "\t" + tn + "\t" + bpName + "\t" + bpType + "\t" + info + "\t" + tr);
                    n++;
                }
            }
        }
        Console.WriteLine(n + " references in " + read + " assets -> " + outPath);
        return 0;
    }

    // (03.12) the static model groups: per member its blueprint, instance count, the transforms the ebx
    // keeps (most keep none: baked), and its physics parts - each kept transform on its own line
    static int Groups(string outPath)
    {
        int groups = 0, members = 0, kept = 0;
        using (var w = new StreamWriter(outPath))
        {
            w.WriteLine("holder\tgroup\tmember\tblueprint\tinstances\tkept\tparts_first\tparts_last\tparts_per\tpart_components\ti\trx\try\trz\tux\tuy\tuz\tfx\tfy\tfz\ttx\tty\ttz");
            foreach (EbxAssetEntry h in Am.EnumerateEbx("", false, false, true, "").Where(e => e.Type == "WorldPartData" || e.Type == "SubWorldData" || e.Type == "LevelData" || e.Type.EndsWith("Blueprint")))
            {
                EbxAsset a;
                try { a = Am.GetEbx(h, false); } catch { continue; }
                int gi = 0;
                foreach (object o in a.Objects)
                {
                    if (o.GetType().Name != "StaticModelGroupEntityData") continue;
                    groups++;
                    int mi = 0;
                    foreach (dynamic m in (System.Collections.IEnumerable)((dynamic)o).MemberDatas)
                    {
                        members++;
                        EbxAssetEntry bp = null; try { bp = Ext(m.MemberType); } catch { }
                        int cnt = 0; try { cnt = (int)m.InstanceCount; } catch { }
                        string pf = "", pl = "", pp = "", pc = "";
                        try { dynamic pr = m.PhysicsPartRange; pf = Convert.ToString(pr.First); pl = Convert.ToString(pr.Last); } catch { }
                        try { pp = Convert.ToString(m.PhysicsPartCountPerInstance); } catch { }
                        try { pc = Convert.ToString(m.PartComponentCount); } catch { }
                        var ts = (System.Collections.IList)m.InstanceTransforms;
                        string head = h.Name + "\t" + gi + "\t" + mi + "\t" + (bp == null ? "" : bp.Name) + "\t" + cnt + "\t" + ts.Count + "\t" + pf + "\t" + pl + "\t" + pp + "\t" + pc;
                        if (ts.Count == 0) w.WriteLine(head + "\t-1" + string.Concat(Enumerable.Repeat("\t", 12)));
                        for (int i = 0; i < ts.Count; i++) { w.WriteLine(head + "\t" + i + "\t" + T(ts[i]).Replace(',', '\t')); kept++; }
                        mi++;
                    }
                    gi++;
                }
            }
        }
        Console.WriteLine(groups + " groups, " + members + " members, " + kept + " transforms kept in the ebx -> " + outPath);
        return 0;
    }

    // (03.12) a road mesh names no texture itself: its textures are in the MeshVariationDatabase entries of
    // the bundles it is in (RoadTool town brings them that way). Per road mesh: the databases holding it and
    // the textures its entries name; per texture its sizes and bundles - what bringing a part costs
    static int RoadTex(string outDir)
    {
        Directory.CreateDirectory(outDir);
        var meshes = new Dictionary<Guid, string>();
        foreach (EbxAssetEntry e in Am.EnumerateEbx("", false, false, true, "").Where(e => e.Name.StartsWith("levels/hp2/roads/", StringComparison.OrdinalIgnoreCase) && e.Type.EndsWith("MeshAsset")))
            meshes[e.Guid] = e.Name;
        var textures = new Dictionary<Guid, string>();
        int dbs = 0, entries = 0;
        using (var w = new StreamWriter(Path.Combine(outDir, "roadtex.tsv")))
        {
            w.WriteLine("mesh\tdatabase\tvariation\ttextures");
            foreach (EbxAssetEntry db in Am.EnumerateEbx("MeshVariationDatabase", false, false, true, ""))
            {
                if (!db.EnumerateDependencies().Any(meshes.ContainsKey)) continue;
                dbs++;
                foreach (dynamic en in (System.Collections.IEnumerable)((dynamic)Am.GetEbx(db, false).RootObject).Entries)
                {
                    var mr = (FrostySdk.Ebx.PointerRef)en.Mesh;
                    if (mr.Type != PointerRefType.External || !meshes.ContainsKey(mr.External.FileGuid)) continue;
                    var names = new List<string>();
                    foreach (dynamic mat in (System.Collections.IEnumerable)en.Materials)
                        foreach (dynamic tp in (System.Collections.IEnumerable)mat.TextureParameters)
                        {
                            EbxAssetEntry te = Ext(tp.Value);
                            if (te == null) continue;
                            names.Add(te.Name);
                            textures[te.Guid] = te.Name;
                        }
                    uint vh = 0; try { vh = (uint)en.VariationAssetNameHash; } catch { }
                    w.WriteLine(meshes[mr.External.FileGuid] + "\t" + db.Name + "\t" + vh.ToString("x8") + "\t" + string.Join(",", names.Distinct()));
                    entries++;
                }
            }
        }
        using (var w = new StreamWriter(Path.Combine(outDir, "textures.tsv")))
        {
            w.WriteLine("name\tres\tchunk\tbundles");
            foreach (var kv in textures)
            {
                EbxAssetEntry te = Am.GetEbxEntry(kv.Key);
                long res = 0, chunk = 0;
                try
                {
                    dynamic tex = Am.GetEbx(te, false).RootObject;
                    ResAssetEntry tre = Am.GetResEntry((ulong)tex.Resource);
                    res = tre.Size;
                    var texture = Am.GetResAs<FrostySdk.Resources.Texture>(tre);
                    chunk = ChunkSize(texture.ChunkId);
                }
                catch { }
                w.WriteLine(kv.Value + "\t" + res + "\t" + chunk + "\t" + Bundles(te));
            }
        }
        Console.WriteLine(dbs + " databases, " + entries + " road mesh entries, " + textures.Count + " textures -> " + outDir);
        return 0;
    }

    static int ResDump(string pattern, string outDir)
    {
        var re = new Regex(pattern, RegexOptions.IgnoreCase);
        Directory.CreateDirectory(outDir);
        int n = 0; long bytes = 0;
        using (var idx = new StreamWriter(Path.Combine(outDir, "index.tsv")))
            foreach (ResAssetEntry r in Am.EnumerateRes().Where(r => re.IsMatch(r.Name)))
            {
                string file = Regex.Replace(r.Name, @"[^A-Za-z0-9_.-]+", "_") + ".bin";
                using (Stream s = Am.GetRes(r)) using (var o = File.Create(Path.Combine(outDir, file))) { s.CopyTo(o); bytes += o.Length; }
                idx.WriteLine(r.Name + "\t" + file + "\t" + ((uint)r.ResType).ToString("X8") + "\t" + r.Type + "\t" + Bundles(r));
                n++;
            }
        Console.WriteLine(n + " res (" + bytes / 1024 + " KB) -> " + outDir);
        return 0;
    }

    // the mesh parser's objects for one mesh, so the geometry reader below reads what is there
    static int Probe(string meshName)
    {
        dynamic mesh = Am.GetEbx(Am.GetEbxEntry(meshName), false).RootObject;
        var ms = Am.GetResAs<MeshSetPlugin.Resources.MeshSet>(Am.GetResEntry((ulong)mesh.MeshSetResource));
        Show("MeshSet", ms);
        for (int l = 0; l < ms.Lods.Count; l++)
        {
            Show("lod" + l, ms.Lods[l]);
            foreach (var sec in ms.Lods[l].Sections)
            {
                Show("  section", sec);
                var decl = sec.GeometryDeclDesc[0];
                foreach (var el in decl.Elements) Console.WriteLine("      element " + el.Usage + " " + el.Format + " +" + el.Offset + " stream " + el.StreamIndex);
                for (int k = 0; k < decl.Streams.Length; k++) Console.WriteLine("      stream " + k + " stride " + decl.Streams[k].VertexStride);
            }
        }
        return 0;
    }

    static void Show(string what, object o)
    {
        var sb = new System.Text.StringBuilder(what + " " + o.GetType().Name + ":");
        foreach (PropertyInfo p in o.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            if (p.GetIndexParameters().Length > 0) continue;
            object v; try { v = p.GetValue(o); } catch { continue; }
            string s = v == null ? "null" : v is System.Collections.ICollection ? "[" + ((System.Collections.ICollection)v).Count + "]" : Convert.ToString(v, Inv);
            if (s.Length > 80) s = s.Substring(0, 80);
            sb.Append(" " + p.Name + "=" + s);
        }
        foreach (FieldInfo f in o.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance))
        {
            object v = f.GetValue(o);
            string s = v == null ? "null" : v is System.Collections.ICollection ? "[" + ((System.Collections.ICollection)v).Count + "]" : Convert.ToString(v, Inv);
            if (s.Length > 80) s = s.Substring(0, 80);
            sb.Append(" ." + f.Name + "=" + s);
        }
        Console.WriteLine(sb.ToString());
    }
}
