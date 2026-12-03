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
