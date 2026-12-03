# File formats worked out (02.12)

## Terrain decals: `levels/hp2/hp2_terrain/hp2_terrain.decals` (res type TerrainDecals 0x15E1F32E)

4 345 901 B unpacked. Little-endian.

    f32 120.0, u32 0, u32 1, u8 0                       header (13 B)
    section 0: the 2D decals (painted into the terrain texture)
    section 1: the 3D decals (the same decals as meshes on the terrain, near the camera)

Each section:

    u32 count (189)
    count x record:
        char shader[] (0-terminated)    Shaders/Advanced/Roads/Road_Dirt_01_2d | ROAD_DirtRoad_01_2D |
                                        Systems/Terrain/Decal/WhiteDecal2d (3d in section 1)
        u16 0
        u32 first index                 into the section's index buffer
        u32 triangles
        f32 box[6]                      min xyz, max xyz of the piece; 2D: y = +1e20 / -1e20
        f32 tile[6]                     the 256 m terrain tile it is cut to (x, z multiples of 256)
        f32 0.0099                      (1/101)
        u32 vertex offset, u32 vertex bytes
        u8 flag                         1 on 2 records (40/44-byte vertices)
    u32 vertex bytes, u32 index bytes
    vertices: 2D 24 B {f32 x, z, u, v; f16 rgba}   (40 B with the flag)
              3D 28 B {f32 x, y, z, u, v; f16 rgba} (44 B with the flag) - y is the terrain's height
    indices: u32, local to each record (0..vertices-1)

Records are cut at 256 m tile borders; u runs 0..1 across a road, v along it (-distance/4), alpha fades
at the edges. Reader: `scripts/decals.py`. The 3D meshes are tessellated at 0.5 m and lie on the terrain:
a source of terrain heights where there are dirt roads (the R18 lake bed: 281.66).

## The roads' streaming (decoded 03.12)

Three ebx, all under the always-loaded `Levels/HP2/ROADS` subworld (identity transforms):

    levels/hp2/roads/layer0_roads_streaming_schematics   WorldPartData "Levels/HP2/ROADS_Streaming_Schematics"
        117 RaceStreamZoneEntityData
            SubWorldBundleHashes   u32[1..5]  the sublevels the zone loads (BundleHash of SubWorldInfos)
            NeighborZones          ptr[2..5]  zones of this file; symmetric, 150 pairs
        1 RaceStreamControlEntityData a3cbb586-b1a1-461c-876d-c92088f0ed67
            SubWorldInfos          197 x {BundleName, BundleHash, ParentBundleHash, InstallStage,
                                          BundleHeapInfo {HeapType, InitialSize, AllowGrow}}
            DefaultStartTransform  identity;  EnableOnStartup false
    levels/hp2/roads/layer1_roads_streaming              WorldPartData "Levels/HP2/ROADS_Streaming"
        117 VolumeVectorShapeData  {Height 1500 (1490-1547), Points x,y,z (y 0 on 111, one y a shape),
                                    IsClosed true, Tension 0} - in no Objects list: reached by the links
    Levels/HP2/ROADS (SubWorldData)  LinkConnections (269):
        zone.Volumes       0x43a9589e -> its shape (117, one each)
        zone.AdjacentZones 0x438fe3da -> a zone (150, one a neighbour pair - NeighborZones are them, both ways)
        interface.RaceStreamControl 0x30bf85eb -> the control; control.InstallStageProgress 0x2739adfd ->
        the interface (on to HP2's InstallStageProgressEntityData); two client events of the control
        (0x852c2d9d, 0xcfaf7bc7) go to the interface and no further

Field names from their hashes (Frostbite's `h = (h * 33) ^ c` from 5381). Up the chain: `Levels/HP2/HP2`
links Freedrive's `RaceStreamControlEntity` (0x9dd60fb0, from its `GameplayEntityData`) to ROADS'
`RaceStreamControl`. ROADS' 10 region subworlds (Desert, Mountain, Forest, Rural, ...) are
`AutoLoad = False`; HP2 loads ROADS itself (`AutoLoad = True`). No res belongs to the streaming.

`RoadTool zones <out.json>` writes all of it (`RoadTool conns <ebx> [filter]` prints any ebx's
connections); `data/editor/stream_zones.json` is its tidy form:

    {"control": guid, "subworlds": [{name, hash, parent, installStage, heap, heapSize}, ... 197],
     "zones": [{guid, id (InternalId), shape (the outline's guid), outline [[x, z], ...],
                y [bottom, bottom + height], sublevels [...], parents [the sublevels' parents],
                neighbors [zone guids], withNeighbors [its sublevels and its neighbours']}, ... 117]}

## The AI road network: `levels/hp2/roadai/rn_hp2pc32`

See ai-road-network.md: header, groups, roads (names), nodes, profiles, 112-byte Bezier segments; the
tail past the profile points is mapped only in part. Reader: `scripts/airoad.py`.

## Static model group collision: `levels/hp2/<area>/staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32`

Havok 2012 `hkpStaticCompoundShape`; R18_SL4: 435 instances x 64 B from 0x590 {translation (x, y, z,
w), rotation (quaternion), scale, extra}, in the order of the group members' `PhysicsPartRange`.

The instance, all 277 files (03.12, `scripts/road_library.py scale`), as f32 unless noted:

| Bytes | What |
|---|---|
| 0-15 | translation x, y, z; w holds the instance flags as an int24: 1 leaf, 2 has transform, 4 has scale, 8 flip |
| 16-31 | rotation, a quaternion (x, y, z, w) |
| 32-47 | scale x, y, z; w holds another int24 |
| 48-63 | the shape reference, the collision filter and the user data (0x1000000 + the member's part) |

Counts over the 368 334 instances:

- Flags: 7 on 165 840 instances, 3 on 119 434, 6 on 52 440, 2 on 20 128, 1 on 10 492.
- 42 612 instances are scaled, 20 of them non-uniformly. The scale runs from 0.036 to 11.2.
- None is negative, and none has the flip flag.

## Road parts: `tool/RoadLib.exe` output and `data/editor/road_library.json` (03.12)

**The game's data.** A road part is a `RoadBlueprint` (or `IntersectionBlueprint`) named
`Levels/HP2/Roads/<sublevel>-Road-<guid>-PartN`, holding one `StaticModelEntityData`:

- **The mesh:** a `RigidMeshAsset` with `ProceduralAnimationTypeRoad` and the `RoadDefault` LodGroup.
  - It has one LOD, with sections named like `Mat1_R18_SunValleyRun_Asphalt_DriveableSurface_Dry`.
  - Vertex layout: position Float3 at +0, TexCoord0 Half2 at +40, stride 64. Indices are 16-bit, local
    to their section.
  - The geometry is a ribbon. u runs across the road. v runs along it but wraps (it is not monotone).
    The line markings are their own 1.25 m wide strips, each with its own v rows.
- **Textures:** only through the sublevels' `MeshVariationDatabase` entries (117 databases, 125
  textures, 143 MB). The shaders and the LodGroup are global.
- **Physics:** `PhysicsEntityData` points to a `HavokAsset` whose res `..._Physics_Win32` is a Havok
  2012.2.0-r1 packfile. It holds a `HavokPhysicsContainer` with two rigid bodies, `RBTypeRaycast` and
  `RBTypeCollision`, over an `hkpBvCompressedMeshShape`.

**RoadLib** (`tool/build_roadlib.ps1`; run it with the Frosty work folder as the current directory). Its
outputs go to `data/game/roadlib/`, which is not in git:

- **`parts <dir>`** writes two files:
  - `parts.tsv`, one row per part: index, name, type, bundles, object, visible, mesh, mesh_res, lods,
    lod_chunks, vertices, triangles, sections (`name:count;...`), physics, physics_res, rigid_bodies,
    body_types, textures, road_data, streamed, locators.
  - `meshes.bin`, little-endian, repeated per part:
    - `i32 index, i32 sections`, then per section:
    - `u16 n, n bytes name`
    - `i32 vertices, i32 triangles`
    - vertices x 7 f32 (x y z u0 v0 u1 v1, in the part's own frame)
    - triangles x 3 i32 (indices into the section's vertices)
- **`refs <out.tsv>`**: every `*ReferenceObjectData` in every Blueprint, WorldPartData, SubWorldData and
  LevelData (13 024 assets; about 2 min 20 s). Columns: holder, holder_type, ref_type, blueprint,
  blueprint_type, object, physics, mesh, then the transform as rx ry rz ux uy uz fx fy fz tx ty tz
  (right, up, forward, translation).
- **`groups <out.tsv>`**: the members of every `StaticModelGroupEntityData`. Columns: holder, group,
  member, blueprint, instances, kept (transforms kept in the ebx), parts_first, parts_last, parts_per,
  part_components, i, then the same 12 transform numbers (empty when none is kept).
- **`roadtex <dir>`** writes two files:
  - `roadtex.tsv`: mesh, database, variation, textures (comma-separated).
  - `textures.tsv`: name, res, chunk (bytes), bundles.
- **`resdump <regex> <dir>`**: raw res plus `index.tsv`. The scale scan reads
  `resdump "staticmodelgroup.*physics" data/game/roadlib/smg`.

**`road_library.json`** = `{"meta": {made, source, frame, fields, joins}, "parts": [...]}`.

- Frames are (right, up, forward), with x east, y up and z north.
- Heading = atan2(forward.x, forward.z) in degrees, as RoadTool's yaw.
- All positions are in the part's own frame. To put a part in the world: world = R · local + T, with R's
  columns right, up, forward.

Fields of every part:

| Field | What |
|---|---|
| id, bp | the part's short and full name |
| type | `road` or `intersection` |
| sub, region | sublevel, region |
| family | the drivable section's material (one road style, one width) |
| sections, triangles | the mesh's sections and triangle count |
| bytes | `{mesh, physics, textures, texturesNewInR18}` (the last: not in R18_SL4's loaded bundles) |
| physics, visible | from the blueprint |
| placed, at, layers, unrotated | the game's placements of it (always 1, unrotated) |
| box | the mesh's bounding box |
| outline | intersections only: the convex hull in plan, (x, z) pairs |

Fields of road parts only:

| Field | What |
|---|---|
| kind | `straight`, `curve`, `s-curve` or `unreadable` |
| rows | how many full-width vertex rows the centreline was taken from |
| length, hlength | 3-D and horizontal length, m |
| width, widthEnds | median width; the width at each end |
| turn | heading change from start to end, deg (+ = to the right) |
| radius, rmin | mean radius (hlength / turn); the tightest radius over 12 m |
| arcDev | how far the centreline strays from one circle |
| grade, gradeMax | overall slope, %; the steepest 10 m |
| bank, bankMax | the bank at the two ends, deg (+ = right edge higher); the most anywhere |
| rise | height change, m |
| start, end | the end rows' centres |
| headings, pitch | the heading and pitch at each end |
| frameStart, frameEnd | 9 numbers each: right, up, forward at the end rows; forward runs start to end |
| c | the centreline (row centres) as flat x y z triples |
| edges | per row: left x, z and right x, z |

## The terrain streaming tree: `levels/hp2/hp2_terrain/hp2_terrain.streamingtree_win32` (decoded 02.12)

3 953 262 B. Reader: `scripts/terrain.py`.

    0x00..0x83   header: ... f32 bounds at 0x6c: min (-8192, 0.156, -8192), max (8192, 1568.2, 8192)
    0x84..       node data (not needed so far)
    the table, to the file's end, one record a node:
        u32 size, guid chunk          the node's main chunk
        u8 k, k x (u32 size, guid)    more chunks (k is 0 or 1)
        u16 flags                     256: the node has four children; 0: a leaf

2315 nodes, 3313 chunks (271 MB). The table starts where a parse runs exactly to the file's end (the
earliest such place). The nodes are 7 quadtrees one after another, each in pre-order, the children in
the order (x0,z0) (x1,z0) (x1,z1) (x0,z1):

| tree | square |
|---|---|
| 0 | 4096 m from (-8192, -8192) |
| 1 | 4096 m from (-4096, -8192) |
| 2 | 4096 m from (-4096, -4096) |
| 3 | 4096 m from (-8192, -4096) |
| 4 | 8192 m from (0, -8192) |
| 5 | 8192 m from (0, 0) |
| 6 | 8192 m from (-8192, 0) |

Found by matching 36 nodes' heightfields with the terrain decals' 3D vertices (heights to the millimetre):
36 of 36 agree; the county assembled from all of them has no seams.

A node's main chunk (1919 of them; the others are 33800-byte BC1 colour tiles):

    u16 heightfield[133][133]   129 x 129 samples and a border of 2; row = z, column = x, both rising;
                                spacing = node size / 128 (a 256 m leaf: 2 m); metres = value / 32;
                                0x07FF: no terrain (outside the county)
    then u16 (min, max) pairs   per block, for culling
    then more sections          BC-like blocks: the layer masks (grass, stones) - next to decode

Checked: the lake bed at (-3957.55, 2746.0) 281.656 m against the decal's 281.661; R18's 22 342 road
triangles lie 0.06 m over the terrain (median), 90% within 0.06 m of that.
