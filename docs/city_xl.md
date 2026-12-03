# Dust Lake City XL (0.1, 03.12)

The 2.0 town on the R18 dry lake grown into a city to race and be chased through. Generated, not drawn:

    python -I scripts/city_xl.py                      # projects/dust_lake_city_xl.json, mods/_work/city/preview.png + report.txt
    python -I scripts/city_xl.py --only villas,trees  # districts for crash bisection (roads always in) -> mods/_work/city/
    python -I scripts/city_xl.py --part 1/2           # half the brought blueprints (roads and free ones always in)
    python -I scripts/city_xl.py --strict-bounds      # fail on anything new outside r18_sl4's bounds polygon

The script reads Dust Lake City 2.0 from git (`209c0f4:projects/dust_lake_city.json`), lays the streets out
from the road part's own mesh, places the districts, checks everything and refuses to write the project if a
check fails (`--no-fail` writes it anyway). The same seed gives the same city every run.

## The plan

Frame: u along the R18 lake road (heading 36), v away from it (heading 126), the origin 1.x/2.0's.

    v 313  .......................................................................  (2.0's proven ground ends)
           DOWNTOWN north row  | LIGHTHOUSE SQUARE |  DOWNTOWN north row
    v 264  ====================== Boulevard north =======================  ->  open end, the airfield
           ~ ~ ~ ~ ~ ~ ~ median: Joshua trees, open at every cross street ~ ~ ~
    v 223  ====================== Boulevard south =======================
           trailer |  DOWNTOWN south: towers face the Boulevard            | air-
           park    |  ------------ Midtown lane (dirt) ------------------  | field
           J2  TR  |  villas    X1      X2         X3           X4         |
    v 124          === Lakeshore Avenue ==================================== J1 ==> the desert
                    lakeside   E1      E2          (fence)       E3   E4
                    villas
    v   8  ---------------------- R18 lake road ------------------------------------
          u -148       -48    -5      52          127          177  224   252   352

- **Lakeshore Avenue** (u -48..252, 3 parts): the fast through street. At its east end it rises 2.6 m over
  one part and becomes **J1, the Airfield Leap**: the lip is 3.6 m over the ground and the dry lake falls
  away beyond it (3.4 m over 120 m, smooth). The landing and the way back are kept clear.
- **The Boulevard** (u -148..252, 4 parts each way): twin carriageways with a 9 m planted median, 400 m
  long - the long sightline. Both ends open onto clear ground.
- **Entries E1-E4** from the R18 lake road to the avenue, **cross streets X1-X4** from the avenue to the
  Boulevard. E1/X1, E2/X2 and E4/X4 are crossroads; X3 and E3 are T junctions.
- **J2, the Trailer Leap**: off the Boulevard's south side at the west end, through the trailer park,
  2.6 m up over one part. It launches south over flat lake bed (0.2 m of fall over 120 m), towards the
  lake road. Its face looks at open ground, not at a street.
- **Lanes and shortcuts** (dirt, kept free): the Midtown lane (v 158-170), which runs from Trailer Row to
  the airfield; the trailer park's lane; the median openings; and the open street ends. Gaps between houses
  lead from the avenue to the lane.
- **Districts**:
  - **Lakeside villas, the rich district** (2.0's town, as the maintainer asked): grand villas (LT House
    05, LT House 02, LT House 01 INT, Beach House 01) along the avenue and the entries, garden Joshua trees,
    and a row of Joshua trees along the lake front. The villas run on north of the avenue up to the lane.
  - **Downtown**: the tallest DZ1 buildings face the Boulevard from both sides. Shk Mid-Rise B (39 m) and
    the Yacht Club (32.6 m) stand south of it, the Step Building (24 m) and the Maritime Museum on both sides.
  - **Lighthouse Square**: open ground at the end of X2 with the Gullwing lighthouse (52.6 m). It is seen
    straight up E2 and X2 from the lake road, and from the whole Boulevard.
  - **The trailer park, the poor outskirt**: mobile homes and R18 shacks along Trailer Row, J2, the
    Boulevard and the park's lane, with a water tower, windmills and cacti.
  - **The airfield's edge**: R18's control tower, comms masts, porta cabins, silos and a windmill on the
    strip east of the city, beside J1. R18's hangar is not used: the sibling sublevel R18_SL5 holds it as
    well, and RoadTool warns that it would be loaded twice.

## How the streets are built (and why)

Only Part5 of R18_SL4's lake road: it is the part 2.0 proved in game. Measured from its mesh
(`r18_roads.csv` minus `road_refs.txt`):

- Its edges bow 0.3 m along the part and climb steeply over the 20 m next to the end cut. Its start and end
  cuts are 1.1 degrees apart, each 0.25 m off the centre line. Laid end to start, two parts leave a wedge
  and a 0.5 m step.
- So every street is a chain of whole parts, each turned 180 degrees from the last. End cut meets end cut
  and start meets start: the same line. Parts are chained by the middles of their cuts.
- The cuts are wavy by up to 8.3 mm (end) and 5.4 mm (start). Turned, two cuts would overlap by twice
  that, so chained parts sit **18 mm** apart. The game's own lake road joints have no overlap either
  (measured).
- There is no X or T part (the "intersections" in the catalog are straights with a dirt AI branch, or
  sloped forks). So a junction is a **butt**: the side street stops 3 cm short of the through street's edge,
  turned to lie parallel to it, its crown 2.5 cm over that edge. Mouths sit where the through street's edge
  is straight.
- A cross street meets two streets, but one part's cuts are 1.1 degrees apart. The difference is split
  between its two ends: 0.54 degrees each, so its seams are wedges of 3-18 cm.
- The avenue and the Boulevard run in step (their parts turned alike over the same u). That way every cross
  street's far end meets the Boulevard alike.
- **Crowns**: each through street's crown is the middle of the ground's range under it plus 0.1 m. The
  avenue crosses the dry lake's shallow hollow (281.37-281.81 m), so its crown is 281.73 and the Boulevard's
  281.91. The cross streets fall 0.18 m between them, about 0.1 degrees.
- **Tilt**: the lake road's edge runs about 0.3 degrees off the frame's u. The whole grid is turned
  -0.28 degrees to follow it, which leaves the entries the narrowest gaps at the lake road.
- **Posts**: 2.0 moved the collision of the bounds fence and the lake road fence 1 km down, but their meshes
  are still drawn. No new asphalt covers one (post 246 is the nearest, 2.3 m off). The entries sit where
  nothing of the game's stands in their way: u 77-165 is the fence, and post 232 is at u 237.

## The numbers (the script's report, 03.12)

| check | result |
|---|---|
| objects | 287: 22 road parts, 62 villas, 15 downtown, 9 square, 47 trailer park, 10 airfield, 122 trees |
| joins (9) | cut middles 18 mm apart (limit 50), corners within 18 mm, heading change 0.000 deg |
| junctions (14) | butt seams 3.0-17.7 cm (cross streets; the others 3-5 cm), no overlap, crowns +2.5 cm over the edge |
| entries at the lake road | gaps E1 74-94, E2 3-39, E3 57-94, E4 56-63 cm (free ends: the bury raises the ground to the road) |
| asphalt over asphalt | 0 (every pair of our parts, and each part against the game's roads, 0.1 m raster) |
| ground under the 20 street parts | every vertex within 0.27 m of (surface - 0.1 m), range -0.24..+0.27 (limit 0.3) |
| J1 Airfield Leap | 1.49 deg, lip 3.59 m over the ground, ground beyond falls 3.4 m / 120 m, at most 0.20 m per 5 m |
| J2 Trailer Leap | 1.49 deg, lip 2.68 m over the ground, ground beyond falls 0.2 m / 120 m, at most 0.11 m per 5 m |
| buildings and trees (265) | 0 problems. Checks: 2 m off all asphalt, 0.5 m apart, crowns off walls, ground range under 0.5 m, off the game's objects, group members and walls, out of the kept lanes |
| bounds | 147 objects inside r18_sl4's bounds polygon, 140 reach onto 2.0's proven ground, 0 outside both |
| budget | 17 brought types, ~34 MB estimated; the measured build is in the Budget section |

**Bounds.** The bounds polygon (r18_sl4's oob shape b968c328) leaves out most of 2.0's town: its lower edge
is at v 100-130, and 2.0 stood at v 8-313. 2.0 was driven in game, so the allowed ground is the polygon plus
2.0's proven rectangle (u -48..253, v 7..313). `--strict-bounds` fails anything new outside the polygon
alone. The lake front and the north row of Downtown would go.

## 2.0: what stays

Of 2.0's 165 objects, 20 stay: 5 buildings and 15 trees. The new plan conflicts with the rest:

- its 24 road parts: the crossings overlap (coplanar asphalt) and its spacing does not fit whole parts with
  butt junctions, so they are replaced;
- 41 stood on or within 2 m of the new streets. The avenue is at v 108-124 because the entries are one
  part long, while 2.0's Street 1 was at v 100;
- 27 stood where Downtown is now (the Boulevard's two sides);
- 20 stood on a street, a lane or a kept end;
- 20 trees would have their crowns in a new building's wall;
- the rest are lanes, the square, uneven ground, or a group member.

2.0's 47 plan lines are kept as they are. No other group instance with collision lies near anything new,
so no new physmove lines were needed. Every dropped object and the reason is in
`mods/_work/city/report.txt`.

## Budget

Every blueprint not placed in `layer2_r18_sl4_dz1_static` is brought into the sublevel. The showroom tests
showed that 55 MB in one sublevel works and 82 MB crashed.

- First build (03.12, 26 types): 44.8 MB.
- Downtown and the square alone: 29.1 MB, eight types at about 3.6 MB each. So MarketBuilding_01 (5
  blueprints, 18 textures), TownGenericA and HaciendaMarinaA, each placed only once or twice, went.
- Some types brought nothing: the Joshua tree, the cactus, the R18 shack, the control tower and the water
  tower. The game holds them always. The windmill is placed in the static layer already.
- The estimate in the script is fitted to these builds.

**The 0.1 build** (03.12, `TME_NO_COPY=1 python editor/project.py build projects/dust_lake_city_xl.json`):

- 309 objects: the project's 287 plus the 22 backing copies.
- The ground under the 22 road parts is buried in 7 terrain tiles, with 26 free ends ramped up.
- 17 brought types; the mod is **31.2 MB**, with no RoadTool warnings.
- The script's estimate, 34 MB, errs high.

The bisection subsets were generated and validated but not built (each is a share of the 17 types).

## Test first in game

1. **The streets alone** (`--only trees`, the cheapest set): drive every junction. The butt seams are 3-18
   cm of ground 2 cm under the asphalt; does a car feel them at speed? Is the 2.5 cm crown step at a mouth
   smooth?
2. **The entries at the lake road**: the gaps are up to 0.94 m, with the ground raised to the road there.
   Is that smooth, and does the raised ground show through the lake road's edge?
3. **J1 and J2**: speed at the lip, length of flight, the landing. The ramps stand on the bury's earth
   edges; check the pit does not show from the side, and look at the 3 m earth shelf beyond each lip.
4. **The avenue in the hollow**: its surface sits 0.08 m under the dry lake at its west and east ends (crown
   281.73 m). The bury cuts the ground down to the road. Look for a lip or grass at the edges.
5. **Downtown**: draw distance and frame rate along the Boulevard (the towers, the lighthouse). Look for
   pop-in at the north row, and the ambient sounds some buildings bring (a hotel loop, a house TV).
6. **The bounds**: the north row and the lake front stand outside r18_sl4's bounds polygon, as 2.0 did. Do
   they stay drawn from everywhere?
7. A crash on loading: bisect with `--only` (districts) or `--part 1/2` (blueprint shares), as with the
   showroom.

## Not verified

- Nothing was driven: the game was not run.
- The butt seams and the crown steps are measured, not felt.
- The jump flights are worked out from the lips, not tried.
- How the bury looks here (the earth lips, the raised free ends at the lake road, the shelf beyond each
  jump lip) is ground.py's work; it was not seen under these streets.
- The fbmod's size is measured; whether the game loads it is not.
- `python -I editor/project.py build ...` skips the ground step. In isolated mode `editor/` is not on
  `sys.path`, so `import ground` fails, and the log only says "ground: not cleared (No module named
  'ground': numpy is needed)". Build without `-I` so clearGrass and the backing copies are in the mod.
