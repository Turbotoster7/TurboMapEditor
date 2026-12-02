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

## The AI road network: `levels/hp2/roadai/rn_hp2pc32`

See ai-road-network.md: header, groups, roads (names), nodes, profiles, 112-byte Bezier segments; the
tail past the profile points is mapped only in part. Reader: `scripts/airoad.py`.

## Static model group collision: `levels/hp2/<area>/staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32`

Havok 2012 `hkpStaticCompoundShape`; R18_SL4: 435 instances x 64 B from 0x590 {translation (x, y, z,
w), rotation (quaternion), scale, extra}, in the order of the group members' `PhysicsPartRange`.

## The terrain streaming tree: `levels/hp2/hp2_terrain/hp2_terrain.streamingtree_win32`

3.9 MB, the county -8192..8192 in x and z. Names 3311 chunks (43 MB): 33800 B ones are BC1 tiles
(260 x 260 px), variable-size ones hold several sections (a u16 heightfield, BC-like mask blocks). Not
decoded yet - needed to paint the terrain masks (grass under roads) and for heights away from roads.
