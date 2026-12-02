# The AI road network (02.12)

What traffic and the cops drive on: `levels/hp2/roadai/rn_hp2pc32` (the 32-bit game, the one the
maintainer plays) and `rn_hp2pc64` (64-bit), RawFileData res in the global bundle
`win32/levels/hp2/hp2`. Copies: `data/ai/`. Reader: `tools/airoad.py`. A road mesh copy
(`RoadBlueprint`: mesh + physics, nothing else) adds no AI road - the AI reads only this file.

Also in the game, not looked into: `levels_hp2_*_builtracepathfindingdata_N` (358 res, races' path
finding), `levels/hp2/hp2_terrain/*` (the terrain: `.streamingtree_win32` 3.9 MB - the ground's
heights, wanted for placing anything far from known samples).

## Layout of rn_hp2pc32 (version 9, 1 442 872 B)

Arrays one after another; pointers are 0 in the file (set at load from the counts).

| offset | what | size |
|---|---|---|
| 0x00 | `AiRdVersion:` u32 9, u16 counts: groups 199, roads 1103, nodes 4048, profiles 3412, segments 4444; u32 0 | 0x20 |
| 0x20 | groups: 16 B {ptr, ptr, u32 count, 0}; counts add to 984 | 199 x 16 |
| 0xc90 | roads: 80 B {char name[64]; u16 flag, u16 first segment, u16 0, u16 last segment; 8 B 0}; names like `Lagoon Trail`, `__NoCollision__` (772 - off-road AI routes), empty | 1103 x 80 |
| 0x16540 | nodes: 16 B {ptr, u32 count of segment ends, 0, 0}; counts add to 8888 = 2 x segments | 4048 x 16 |
| 0x26240 | cross-section profiles: 32 B {4 x 0, u32 count, 3 x 0}; counts add to 22193 | 3412 x 32 |
| 0x40cc0 | segments: 112 B, below | 4444 x 112 |
| 0xba500 | profile points: 16 B {f32 lateral offset, f32 height, 0, 0} - e.g. -7.5, -6.29, -5, 0, 5, 6.15, 7.5: a 15 m road; 25605 of them (more than the profiles' 22193 - open) | |
| 0x11e550 | u16 lists 0,1,2,3,.. (point maps between profiles?), then unknown - 270 056 B to the end: node end lists (8888), group lists (984), probably a spatial grid | |

Segment (112 B):

| at | what |
|---|---|
| 0x00 | 4 x vec4 (x, y, z, 0): a cubic Bezier from node a to node b, world coordinates |
| 0x40 | f32 length (>= the chord, always) |
| 0x44 | 4 x f32, 1.0 in 93% (speed or width factors?) |
| 0x54 | u16 flags (0x0220 ordinary, 0x0228, 0x0230, 0x2000 on `__NoCollision__`) |
| 0x56 | u16 1, 2 or 4 (lanes? direction?) |
| 0x58 | u16 group (0..198) |
| 0x5a | u16 road (0..1102) |
| 0x5c | u16 node a, u16 node b (0..4047) |
| 0x60 | u16 profile at a, u16 profile at b (0..3411) |
| 0x64 | 3 x u32 0 (pointers) |

## The lake road by the village (R18)

Road 259 (no name), group 0, segments 2121..2127, profile 1512, flags 0x0220. Its nodes in the
village grid (u along the road from (-3876, 2789), heading 36; v into the bend), all at y 281.64:

2293 u -26.5 · 2292 u -3.3 · 2291 u 26.6 · 2290 u 72.2 · 2289 u 112.7 · 2288 u 152.3 · 2287 u 231.8

Village v0.2 puts its cross streets on 2293, 2290 and 2288, so new AI segments can start at
existing nodes (no segment cut in two). Road 272 (`__NoCollision__`, flags 0x2000) runs parallel on
the other side of the road (v about -22): an off-road route.

## To add the village's streets to it (next)

1. Decode the rest after 0x11e550 (compare with rn_hp2pc64: its pointer fields are 8 B, which
   shows which fields are pointers), find each node's list of segment ends and any spatial grid.
2. Append: a road record ("Dust Lake"), new nodes (street corners), segments (Beziers along the
   streets, straight: control points at 1/3 and 2/3), profiles (copy 1512's), node end lists;
   raise the counts; the existing nodes 2293/2290/2288 get one more end each.
3. Write both files back as res (ModifyRes, same name), test: traffic turning into the village.

## The tail, 0x11e550 to the end (02.12, the loop's second pass)

- Profile points: each profile has count + 1 points (the lane boundaries): 22193 + 3412 = 25605,
  so the points end exactly at 0x11e550.
- 0x11e550: u16 runs (0,1,2..), not one 0..k-1 run per profile in order - per segment lane maps?
- 0x1205xx-0x1235xx and 0x12e790-0x1394d0: high-entropy blocks (no zeros, no small values) -
  hashes or packed u32 records (lane connections at junctions?).
- 0x123550-0x12e000: byte pairs 0x03/0x02 with u16 0x21/0x22 - per-lane flags (type, direction).
- 0x1394d0: 0xFF fill, then 22193 f32 = 1.0 from 0x1394e6/0x1394e8 to 0x14efac: one float a lane
  (a speed or width factor), all 1.0.
- 0x14efac: u16 triplets/pairs with rising segment-like numbers (0x0ea5 = 3749, ...): (kind, count,
  index) - likely a spatial grid's cell lists or the nodes' lists of segment ends.

Adding roads means extending every per-segment, per-lane and per-node array in step; the tail is
not mapped well enough for that yet. A cheaper first check: do the cops follow a pursuit into the
village's streets off the network (they chase across open ground)? If they do, the network matters
for traffic and race AI, not for pursuits.

# The terrain (02.12, for the maintainer's "Dust Lake City" road concept)

- `levels/hp2/hp2_terrain/hp2_terrain` (VisualTerrain, 9.9 KB): settings and the scatter meshes the
  terrain shaders sow - `sct_desertrocks_01/02`, `sct_atlas_desertgrass_01`... These are the grass
  tufts and stones that show through a copied road: nothing placed to remove, they come from the
  terrain's layer masks. The game's own roads keep them off with terrain decals
  (`hp2_terrain.decals`, TerrainDecals, 2.8 MB) - to decode.
- `hp2_terrain.streamingtree_win32` (TerrainStreamingTree, 3.9 MB): a packed tree; the county is
  -8192..8192 in x and z, heights up to ~1568 m. Its tail (from 0x3b347d) is a table of 23-byte
  records naming 3311 chunks (43 MB): 16-byte chunk id + 7 bytes.
- Those chunks: 33800 B ones are BC1 blocks (65 x 65 blocks, 260 x 260 px - colour or normal tiles,
  not heights); a 102051 B one starts ff 07 ff 07... (u16 0x07ff runs) - likely the heights, format
  to work out. `RoadTool chunkscan`, `chunkget` show and extract them.
- No height comes from the game's live positions (POSX/POSZ/POSR only, presence.py), and the
  Enlighten terrain database holds only ~2 km boxes.

## Terrain, second pass (02.12, the loop)

- The streaming tree's chunk table is not a fixed 23-byte stride after its first dozen records (most
  "ids" at that stride are no chunks); chunks are best found by scanning for known ids
  (`RoadTool chunkscan`: 3311 named, 43 MB). `terraintable` dumps the stride guess.
- Chunk kinds by size: 33800 B (96 of them; BC1 blocks, 65 x 65 = 260 x 260 px: colour or mask
  tiles) and variable sizes (37-151 KB) that look like several sections: the 102051 B one starts with
  8844 u16 of 0x07ff (2047 - flat, a "sea level"?), a 0x0174, more 0x07ff, then from ~24 KB smooth-ish
  u16 (mean 3000-4400, steps 120-500: a heightfield?), then BC-like blocks (0xaaaa index patterns).
  Next: find the heightfield section's size (129x129? 65x65?) and the height scale (the tree header
  has -8192..8192 and 1568.2), map one tile to a known road height.
- Not usable for heights: the Enlighten databases (hp2_r18_slN_sun_valley_run) hold xyz samples on
  object surfaces (2.4 m apart in clusters, -1..+6 m off the road), not a terrain grid.
