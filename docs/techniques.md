# Map techniques: what changes what in NFS Rivals' world

Found 02.12 by comparing Ryve_Ethan's **Open Areas v2.0** (nfsmods.xyz/mod/7049) with the game, asset by
asset (`RoadTool moddiff <fbmod>`), and by building Dust Lake City (1.0-1.9) in R18. Each technique below
is a plan line RoadTool's `town` understands; the editor writes them from its checkboxes.

## The map's areas

The county is split into areas, one sublevel each (`levels/hp2/r18_sl4`, `int_c_zones`, ...): 159 with
layers of walls or bounds, 115 of them with an out-of-bounds rule (`data/editor/areas.json`, from
`RoadTool areas`). An area is opened as a whole, as the Open Areas author says ("if Kingfisher is split
in 5 areas you can disable them in each of those").

### Invisible walls

| layer | holds | what it does |
|---|---|---|
| `*_collisionwalls` | `VolumeVectorShapeData`: the wall outlines | nothing in game: the source the walls were baked from |
| `*_collisionwalls_schematic` | `VectorShapePhysicsEntityData` -> `VectorShapePhysics_*` assets | **the collision**, baked from the outlines |

Out: every `VectorShapePhysicsEntityData` of the schematic layer taken out of the layer's list, and the
outline layer switched off.

    removeall|levels/hp2/r18_sl4/layer11_r18_sl4_collisionwalls_schematic|VectorShapePhysicsEntityData
    layeroff|levels/hp2/r18_sl4/layer10_r18_sl4_collisionwalls

`Enabled=false` on the physics entity is not enough: the level builds it anyway (Dust Lake City 1.1-1.6).

### Out of bounds (the reset)

`OutOfBoundsEntityData` (TimeBeforeReset 0.5 s, HeightForReset 1) with its trigger volumes, in the area's
`*_collisionwalls_schematic` layer, or a `*_outofbounds_schematic` one (R12, R17, R21, R22, R26, R27,
int_e, int_g). The outline of the bounds is drawn in `*_outofbounds` (VolumeVectorShapeData). Out:

    removeall|levels/hp2/r18_sl4/layer11_r18_sl4_collisionwalls_schematic|OutOfBoundsEntityData

### The out-of-bounds softlock (Open Areas' "World Streaming Disabler")

Past an area's bounds the world unloads around the car (the roads' streaming zones decide what is
loaded) and the car falls or is stuck. The bypass:

    removeall|levels/hp2/roads/layer0_roads_streaming_schematics|RaceStreamZoneEntityData     (117)
    removeall|levels/hp2/roads/layer0_roads_streaming_schematics|RaceStreamControlEntityData  (1)
    setprop|levels/hp2/hp2/materialgrid_win32|RaceMaterialPropertyPhysicsData|SurfaceType|VstNonDrivable|VstMedium

The second part: 31 physics materials are `VstNonDrivable` (a car on them is reset); made `VstMedium`
(Open Areas' main mod uses `VstSlow`). With no streaming zones more of the map stays loaded: memory is
the price - test in a long session. Open Areas recommends Grabuss' No Reset mod with it.

The maintainer's test (03.12) showed the price is higher: with the zones and the control gone **no**
sublevel loads (every road and building vanished) - the ROADS subworld's 10 region subworlds are all
`AutoLoad = False`, the control is the only thing that loads them. Do not remove the zones: draw the
zone that loads your sublevel over the new ground (`zoneshape`, next section).

## Streaming zones (03.12)

What the roads' streaming loads, decoded from the data (`RoadTool zones`, `RoadTool conns`; the layout in
file-formats.md, the export in `data/editor/stream_zones.json`):

- **117 zones**, each one polygon (a `VolumeVectorShapeData`, closed, height 1500 m from y 0) and a list
  of 1-5 sublevels (`SubWorldBundleHashes`, named by the control's 197 `SubWorldInfos`). A sublevel's
  parents (`r18_master`, `desert`) are never named by a zone: they come with it (`ParentBundleHash`).
- **The zones never overlap** (a 100 m grid: every point in one zone or none) and they are corridors
  200-500 m wide along the roads: most of the county between the roads is in **no zone**.
- 48 of the 117 polygons are concave and the windings are mixed (38 one way, 79 the other): the game
  takes any simple polygon.
- Each zone lists its neighbours (`NeighborZones`, 150 pairs, both ways; the same pairs as the
  `AdjacentZones` links). Nothing is timed or speed-based: the zone, the control (`SubWorldInfos`,
  `DefaultStartTransform` identity, `EnableOnStartup` false) and their links are all there is; no res.
- The control is handed to Freedrive's `GameplayEntityData` (link `RaceStreamControlEntity`): the game
  mode drives it with the player's car. It reports to the install stages (`InstallStageProgress`).
- **The terrain and its collision are always loaded** (`TerrainEntityData` + `TerrainPhysicsComponentData`
  in `Levels/HP2/HP2` layer0_default). The sublevels hold the roads (mesh and physics), the static model
  groups (rocks, buildings, their baked collision), the invisible walls and the out-of-bounds rules -
  and the road parts a mod puts there.

R18 (Dust Lake City): `r18_sl4` is loaded by **one zone, 88** (`9e9db1c8-...`, with `r18_sl6_cliffwall`
and `r18`), a 840 x 500 m quad along the lake road; its neighbours are 71 (`r18_sl3`) and 42
(`r18_sl5`). The road runs 200-240 m from its north-west side: past that there is no zone. Dust Lake
City (-3770, 2580) is in zone 88 (74 m from zone 71); (-4300, 2750), (-4700, 2900), (-5000, 3000) and the
mesa (-5350, 3450) are in no zone (`mods/_work/streaming/zones.png`, `zones_r18.png`).

Not in the data - what the game does with the car in no zone (keeps the last zone's sublevels, or drops
them), and whether the neighbours' sublevels are loaded ahead. The Open Areas author's "the world
unloads past the bounds" says it drops them; the terrain stays, so a car "falls" only where it stood on
sublevel ground (a road part, a bridge, a rock). `TurboRivals streaming test B` measures it (below).

### Keeping a sublevel loaded over new ground: `zoneshape`

    zoneshape|<zone guid, or a sublevel one zone loads>|x,z;x,z;...[|force]

The zone's outline (the shape its `Volumes` link points at, in `layer1_roads_streaming`) gets the new
points, at its old y and height. One ebx changes; no object is added and the zone graph stays as it
was, so the zone keeps loading what it loaded, now over more ground. RoadTool refuses (SKIP) an outline
that leaves out part of the old one (its roads would lose their streaming) or enters another zone (the
game has one zone a place) - `|force` overrides; it checks on a 10 m grid and prints the areas. Keep the
old corners and run the new side along a neighbour's edge (its exact points from stream_zones.json),
never through a zone that is not the zone's neighbour. A project carries the line in its `extra`.

The test (`mods/_work/streaming/stream_test_A.plan`): zone 88 drawn from its 4 corners to 11 points,
0.42 -> 2.41 km2 (the largest zone of the game is 0.97 km2), its south side along zone 71's edge,
over the lake bed and the mesa:

    zoneshape|levels/hp2/r18_sl4|-3747.688,2445.012;-4093.869,2831.020;-4213.196,2739.385;-4581.035,2387.281;-4950,2400;-5650,3000;-5700,3700;-5150,3800;-4300,3700;-3613.895,3517.913;-3265.450,3187.117

In-game test (the maintainer's): `TurboRivals streaming test A/B v0.1` - four road parts (r18_sl4's
Part5) square to the R18 road from (-3875, 2789): 300 m (-4118, 2965), 700 m (-4442, 3200), 1200 m
(-4846, 3494), and on the mesa (-5320, 3400, y 437.6); R18_SL4's walls and the out-of-bounds rules of
R18_SL3/4/5 out, no surface resets. B keeps the game's zones, A has zone 88 drawn. Each alone.

### Growing the zone in the editor (14.12)

The project keeps `zone: {zone: <guid>, outline: [[x, z], ...]}`. `editor/project.py` writes it as
`zoneshape|<guid>|...` after the walls and bounds.

- The Area tool (`A`) edits the outline. Its check is RoadTool's: on the same 10 m grid, the old area
  must be kept and no other zone entered.
- It also lists the areas whose out-of-bounds outlines or wall points lie on the new ground.
- Test A's outline above: 2.41 km2 (the game's 0.42), nothing lost, no overlap. It needs R18_SL4's walls
  and R18_SL3/4/5's bounds open.
- `projects/dust_lake_frontier.json` (TurboRivals Dust Lake Frontier 0.1) has:
  - that outline, those walls and bounds open, and surfaces drivable;
  - 14 parts (1.1 km) from the R18 road at (-3875, 2789) over the lake bed, laid by the editor's solver.
- **In-game test:** build it and drive west from Dust Lake City onto the new road. Check that its parts
  load, and that the car is not reset or dropped out there.

### Objects in a static model group (fences, clusters, barriers)

Most small things a sublevel shows are members of its `StaticModelGroupEntityData`: the ebx holds per
member an `InstanceCount` and no positions; the positions and the collision are baked (the collision in
`staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32`, an `hkpStaticCompoundShape`).

- **Never change `InstanceCount`**: it shifts the data of the members after it (Dust Lake City 1.5:
  R18_SL4's airport flags and barriers vanished).
- **Collision off for every instance of a member** (Open Areas): `PartComponentCount 1 -> 0`.

      memberparts|levels/hp2/r18_sl4|BARR_WO_WoodBarbWireA_4m|0

- **Collision off where you want it**: move the baked instances 1 km down, by position (the instances
  are 64 B from 0x590, translation first, in member order) - Dust Lake City 1.9 does this for 39
  instances in the town.

      physmove|levels/hp2/r18_sl4/staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32|590|64|265|265|-1000

- **Not drawn** (Open Areas): a `ProceduralAnimationTypeBending` (BendAngle 90, Displacement 10) on the
  member's `RigidMeshAsset` moves its vertices out of sight - every instance of that mesh in the county,
  so for meshes only one area uses (an area's `*_cluster_*_mesh`, its fences).

      bend|levels/hp2/worldassets/rural/r04_sl4/r04_sl4_sw_cluster_46_mesh

### Objects placed one by one

A `ReferenceObjectData` in a layer: out with `remove|layer|instance guid`. A blueprint can be made
invisible everywhere (`StaticModelEntityData.Visible = false`; Open Areas also sets
`ClientSideDestruction`), which does not reach group members.

## Buildings brought from other regions

- Only **DZ1** buildings (and Jawbreaker's). A region's `DZ2`/`DZ3` folders hold far-view stand-ins: drawn
  from afar, gone up close, their collision still there - the "ghost house" and the "church" of Dust Lake
  City 1.7. The editor marks them "widmo" and hides them unless asked. (Open Areas raises the
  `LodGroups/Building_DZ3` distances to 1020+ m for its own reasons - not a fix for brought ones.)
- Never bring what the always-loaded bundles hold (the parent chain and the vehicles' shared bundles).
- Meshes without a default variation need an `ObjectVariation` from a game placement (else a GPU TDR).
- A `SoundWaveAsset`'s chunks that live in bundles must be brought (else a streaming freeze).
- Keep one sublevel's new data well under ~80 MB (55 MB works, 82 MB crashed).
- `BLDN_08_GD_FallWaterBldg_01_V2` crashes the game: `data/blocklist.txt`.
- A bridge alone is not drivable (the car sinks into its rough hull): lay a road piece on its deck.

## Roads

Copies of a road part (`Levels/HP2/Roads/R18_SL4-...-Part5`, 100.2 x 15.4 m) in the sublevel's
`*_streamedroadmesh` layer are drivable asphalt (mesh and physics). A ramp is a part pitched along its
long axis (`R:` rotation, the editor's "nachylenie"). AI traffic and the cops do not use them: the AI
reads only `levels/hp2/roadai/rn_hp2pc32` (see ai-road-network.md).

## Road library (03.12)

Every road part in the county is measured in `data/editor/road_library.json`. The fields are listed in
file-formats.md under "Road parts". `python -I scripts/road_library.py` builds the file from what
`tool/RoadLib.exe` reads out of the game (built by `tool/build_roadlib.ps1`), and writes a readable
summary to `mods/_work/roads/road_library.txt`.

- **1819 parts** under `Levels/HP2/Roads/`, in 162 sublevels of 34 regions:
  - 1582 `RoadBlueprint`: curve 1213, straight 284, s-curve 83, 2 unreadable.
  - 237 `IntersectionBlueprint`, measured as an outline only.
  - Each part is a `StaticModelEntityData` with one rigid mesh (one LOD) and its own physics
    (`HavokAsset ..._Physics_Win32`, with a raycast body and a collision body).
  - Each part is **placed exactly once, unrotated**. Its mesh is in world axes, offset by the
    placement's translation.
- **What a part is:** a ribbon cut from the level editor's road spline, with its curve, slope and bank
  baked in. Most are about 100 m (straights p10/p50/p90: 43.5/90.8/98.7 m). The shortest straights are
  6.6, 7.2, 7.3, 11.3, 13.6 and 18.6 m. Texture u runs across the road and v along it. v wraps, so it
  does not give the order of the rows.
- **Families:** one per drivable-section material, so one road style and one width each. Parts of the
  same width join cleanly. The largest:

  | Family | Parts | Width |
  |---|---|---|
  | R21 Interstate01 | 107 | 23.2 m |
  | R15 Grand Peak Drive | 80 | 15 m |
  | R05 Eastwood Rise | 71 | 10 m |
  | R01 Gullwing | 68 | 20 m |
  | R14 Base Point Drive | 60 | 15 m |
  | R18 Sun Valley Run | 55 | 15 m |

- **Curves by mean radius:**

  | Radius | Parts |
  |---|---|
  | under 30 m | 17 |
  | 30-50 m | 16 |
  | 50-80 m | 66 |
  | 80-120 m | 100 |
  | 120-200 m | 181 |
  | 200-400 m | 334 |
  | 400-1000 m | 331 |
  | over 1000 m | 217 |

  The tightest curves are R09 Lagoon Trail's old dusty hairpins (R 12-30 m, 12 m wide), R01 Gullwing,
  Int_A, R26 (R 26-33 m) and R29 Sunset Tunnel (R 34 m, 163 deg).
- **Twistiest regions**, in degrees of turn per km: R09 806, Int_A 542, R25 361, R29 330, R01 318,
  R26 294, R23 289, R14 283.
  - The mountains (y 430-990) are R14, R15, R16 and R17.
  - R18, the lake, has 80 deg/km and no radius below 94 m.
- **Steepest:** R15 Grand Peak Drive at 25 %, R17 Shortcut_Desert at 21.5 %.
- **Most banked:** R25 at 13.5 deg, R16 Coyote Pass at 10.5 deg.
- **Cost of bringing a part into another sublevel** (p50/p90/max):
  - Mesh: 29/54/130 KB. Physics: 4/10/54 KB.
  - Textures: 11-16 MB, up to 34 MB. They are paid once per road style.
  - `bytes.texturesNewInR18` is what an R18_SL4 mod would add. It is 0 for R18's own style and for the
    R16, R17 and R19 styles.
  - Keep a sublevel's new data well under ~80 MB (see above).
- **The extraction's check:** put back at their placements, the game's own consecutive parts meet within
  0.007 m (p50; p90 0.024 m) and 0.001 deg of heading (p90 0.006 deg). Their pitch at a joint differs
  by 0.14 deg (p90 0.65 deg). 1192 of 1266 pairs meet within 5 cm; the rest are forks and junctions,
  not consecutive parts.

### Scaling a placed part (03.12)

**Verdict:** a scaled part is drawn correctly, but its collision is unproven, so do not rely on scaling.

`python -I scripts/road_library.py scale` scans every placement transform in the game:

- **ReferenceObjectData placements (37 961):**
  - 3445 are scaled: 3206 uniformly, 239 non-uniformly. None is mirrored (determinant < 0).
  - All 207 scaled placements with physics (a `StaticModelEntityData` with a `PhysicsEntityData`) are
    **uniform**. Examples: rocks at 0.3-2.6, `BLDN_ER05_LogCabin_01` x 1.5, `RAMP_Planks` x 0.5,
    `SGN_P25_GasStation01` x 2, `BLDG_R18_BrokenBridge` x 1.5.
  - None of the 239 non-uniform ones has collision: `_NoCol` mesh proxies (111, e.g.
    `MISC_RoadSupport_01` at 0.67/0.63/0.63), decals (90), static models without physics (21) and
    prefabs (17).
  - **No road part is ever scaled.**
- **Static model groups** keep 9839 member transforms in the ebx: 4336 scaled, 1569 non-uniform, none
  mirrored. None of them belongs to a member with physics.
- **The baked Havok** (`staticmodelgroup_..._physics_win32`, 277 files, 368 334
  `hkpStaticCompoundShape` instances):
  - 42 612 instances are scaled, 20 of them non-uniformly: 10 members, each twice (a raycast and a
    collision body). Examples: `ROCK_R17_Rock_04` at 0.49/0.21/0.49, `VRG_Desert_Hills_Wall_Part01` at
    1.5/1.75/1.5, `MISC_12_I04_Concrete_Cylinder` at 1.3/0.8/1.3.
  - No instance has the flip flag.

What this means:

- The renderer draws non-uniform scale: the game uses it in 239 placements.
- Havok's static compound accepts non-uniform scale when it is **baked** into a group's compound.
- A part placed by reference is different: its body is built at run time from its own `HavokAsset`. The
  game only ever does that at uniform scale. Its rigid body transform (`hkTransform`) has no scale, so
  the scale would have to be applied to the shape when the body is made. Whether the engine does that
  for a non-uniform matrix is not proven.
- So a 100 m straight scaled to 25 m would be drawn 25 m long, with its lane dashes squeezed four times
  (v stretches with it). Its collision may stay 100 m long.
- Mirroring is never used, because it turns the triangles' winding inside out. **Reverse a part
  instead:** turn it 180 deg. A left curve driven the other way is a right curve, and a climb becomes a
  descent.

**The smallest in-game test:**

1. In R18_SL4's `*_streamedroadmesh` layer, place two copies of `R18_SL4-...-Part5` on the lake bed,
   raised 3 m with nothing under them.
2. Scale one along its length only: multiply `rot`'s forward vector by 0.25, so it is 25 m long.
3. Scale the other uniformly by 0.5.
4. Drive along each one and off its visible end. If the car drops at the end, collision follows the
   scale. If it drives on through the air (for up to 100 m), it does not.
5. Also check whether the wheels sit on the visible surface.

Until this test is done, use whole parts at scale 1, with the short straights above as fillers.

### The road solver (prototype, 03.12)

Run `python -I scripts/road_solver.py demo`, or give it a `path.json` with
`{"path": [[x, z], ...], "families": [...]}`. It chains library parts along a drawn line:

- Each next part's start is put on the last part's end point with the same heading and bank, so a joint
  has no gap and no kink in plan by construction.
- Its pitch stays within 1 deg of the last part's end pitch (the game's own joints: p90 0.65 deg). Within
  that, the pitch is chosen to follow a smoothed design line of the ground under the path.
- Parts are used either way round, never mirrored.
- A beam search keeps the chains closest to the path and the design line.
- The output objects are `bp, x, y, z, yaw, pitch, roll, rot, layer: "roads"`; `rot` is authoritative.
  The joints are checked again from the written numbers alone.

| Demo (`mods/_work/roads/demo_*`) | Parts | Joints: gap / heading / pitch kink | Off the path max / rms | Off the design line | Cut/fill |
|---|---|---|---|---|---|
| lake: 1 km west of (-3900, 2600), R18 Sun Valley Run only | 11 | 0.09 cm / 0.000 deg / 1.0 deg | 2.4 / 0.9 m | 1.1 m | -1.3..+1.5 m |
| climb: 1 km at 8 % with two hairpins, (1920, -3480), R14/R15/R17/R27 | 12 | 0.12 cm / 0.000 deg / 1.0 deg | 4.3 / 1.5 m | 8.2 m | -10.7..+5.6 m |

- The climb's hairpins are chained game curves (R 55-73 m, 78-105 deg each).
- The cut/fill column shows where the design line leaves the ground. Fix it by raising or lowering the
  heightfield there (terrain edits load in game), or by drawing the line round the spur.
- Families of one width mix cleanly in plan, but each brings its own textures (see the costs above).
- Next steps: the editor's "lay a road along a line" built on `solve()`, and the scale test.

### Curves in the editor (14.12)

The editor's Curve and Freeform tools (`editor/web/roadsolve.js`) port the search above to the page.

- In plan the search uses the picked part's family from the catalog: 55 R18 Sun Valley Run parts, 110
  both ways round. Parts brought from another sublevel cost a little more, as do kinds the project does
  not use yet. A 1.5 km line takes 24-35 ms, so the preview is solved live.
  - Joints in plan are exact (1e-12 m).
  - Off the line: about 1-2 m on gentle lines, 5.7 m on an R 120 m half circle.
  - The tightest radius the family gives is R 117 m (SL1 b83f Part6, 46 deg). An R 80 m line has no
    chain within 25 m.
- **The catalog's `ends` are not the parts' end rows.** They differ by up to 6 m (Curve SL1 b83f
  Part3). The library's `start`/`end` are the rows the game's own parts meet at, within 7 mm. The
  editor's snapping, joins and straights now use the library's ends, ordered like the catalog's, so
  `slope` and the pitch keep their sign.
- **Fitting curved parts to the terrain one by one opens the joints**, by up to 1.08 m in a 19-part test
  road. A curve's own grade and bank are taken out about the catalog's axis, which is not its chord.
- So the chain is laid in 3D instead (`lay3d`). Each part's start frame goes on the last end frame:
  - the same point, heading and bank, so there is no gap, no kink and no step across a joint;
  - only the pitch is chosen, within 2 deg of the last end's: the end lands on the ground smoothed over
    ~60 m, and the centreline stays near the ground. Under the ground costs 4x over it.
  - The search keeps the bank near 0 (6 deg at most). The parts' own bank changes add up along a chain.
  - Joints in the test road: 1 mm at most, which is the rounding of `rot` and the positions.
- Rigid 100 m parts do not follow bumps. West of the lake bed (x -4400..-4700, z 2700-3100) the 2 m
  ground has ±15 m humps, and a road there runs up to 19 m into the ground. The label by the cursor
  shows that depth. The flat lake bed (279-282 m) is at z 2400-2800 for x -4850..-3700.

## Grass and stones under a new road (testing)

- The tufts and stones are the terrain's **mesh scattering**: 42 `TerrainMeshScatteringType`s on the
  37 `SingleTerrainLayerData` of `Levels/HP2/HP2_Terrain/HP2_Terrain`, sown by each layer's **mask**
  (the masks are in the terrain streaming data). There are no procedural (altitude/slope) masks.
- Desert grass (`sct_atlas_desertgrass_01`, a 3 m mesh at scale 0.2-0.5: 0.6-1.5 m tall) stands above
  any raised road; stones (`sct_desertrocks_0x`, 0.2 m at 1.3-1.8: up to 0.4 m) mostly do not.
- The game's own roads keep them off by their painted terrain layers, not by decals: the terrain decals
  (`levels/hp2/hp2_terrain/hp2_terrain.decals`, decoded in file-formats.md) are dirt-road paint only, 189
  of them, with no scatter-mask pass.
- So removing grass under a new road means **painting the terrain mask** there.
- The masks (02.12): a 256 m tile's second chunk (k = 1 in the streaming tree's table) is n planes of
  66 x 66 bytes, one a layer the tile uses (n = 1..34; which layers is not known yet). Texel (r, c) lies at
  x0 + 4(c - 1), z0 + 4(r - 1): proved by the seams - a plane's columns 64-65 are its east neighbour's 0-1
  for 2247 of the columns that have a match at all (no other orientation or border matches). The game's
  roads are in them as their own mix of layers: under the asphalt some layers drop to 0 and others rise
  to 255 (`mods/under_road.py`-style comparisons, R18 lake tiles).
- `editor/ground.py` (the project's "Clear the ground under my roads"): under each road part (one texel
  more around it) it writes the mix the game has under its own road in the same tile (each layer's
  median there); tiles with no game road are left. The modified chunk goes into the mod
  (`chunkfile|id|file`, `AssetManager.ModifyChunk`). In-game test: `TurboRivals grass test v0.1`
  (projects/grass_test.json, three parts on the R18 lake bed) - does the grass go?
- Open: the main chunk holds more mask-like planes after the heightfield and its min/max blocks (layout
  unknown) - if the grass stays, the scatter density may come from those.
