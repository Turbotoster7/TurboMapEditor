## Lessons (02.12, Dust Lake City 1.1-1.8)

- **Use DZ1 buildings only.** A region's `DZ2`/`DZ3` folders hold far-view stand-ins: drawn from afar,
  gone up close, their collision still there - the "ghost house" (R05 Eastwood building), the
  "church" (R02 hill building) and the motel (R01) were DZ2.
- **Invisible walls** (`*_collisionwalls`): the shapes there are not the collision. It is a
  `VectorShapePhysicsEntityData` in the `*_collisionwalls_schematic` layer, baked from copies of the
  shapes. `Enabled=false` does not stop the level building it; take it out of the layer's list
  (`remove|layer|guid`).
- **Fences in a sublevel's static model group** (R18_SL4's barbed wire, chain link, fence clusters,
  retaining walls): their places are not in the ebx (`InstanceTransforms` empty, `InstanceCount` set).
  `groupcount|subworld|member|0` stops them being drawn; their collision is the group's baked Havok
  `hkpStaticCompoundShape` (`staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32`): 64-byte
  instances from 0x590 in the order of the members' `PhysicsPartRange` - `physmove` moves them 1 km down.
  Changing the member blueprints (`hide`) does nothing for grouped instances.
- **Streets over the lake bed**: 0.3 m up (terrain under them, no dust, low grass under), each cross
  street starting with a ramp (a Part5 pitched about its side axis, R: rotation) from the lake road.
