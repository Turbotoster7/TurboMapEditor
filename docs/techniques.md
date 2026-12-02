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
