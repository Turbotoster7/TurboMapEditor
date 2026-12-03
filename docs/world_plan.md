# World plan: a bigger Redview County (03.12)

What to build so that the county plays better online: new places to drive out to, mountain roads,
villages, set pieces and escape routes, inside today's play area and on the land around it. Every
number here comes from the game's own terrain (the 2 m heightfield), road network, out-of-bounds
outlines and streaming zones; the scripts make them again:

    python -I scripts/plan_bounds.py     # where a car may go today (bounds.npy, bounds.png)
    python -I scripts/plan_survey.py     # automatic searches: town sites, drag strips, lookouts, jumps, shortcuts
    python -I scripts/plan_routes.py     # the plan's locations routed and measured -> data/editor/world_plan.json
    python -I scripts/plan_render.py     # mods/_work/plan/plan_overview.png, plan_top1..5_*.png
    python -I scripts/plan_doc.py        # the tables below, from world_plan.json

Dust Lake City (-3770, 2580) is another designer's; this plan only connects to it.

## 1. What the county is today

- **Terrain** 192 km2, -8192..8192 in x and z, heights 0-1568 m. Only 952 of the 256 m tiles carry
  2 m detail (the road corridors); most of the rest is 4 m (512 m nodes), the far corners 16-32 m.
  4 m ground is smooth enough for roads; detail is not a blocker anywhere a road is planned here.
- **Where a car may go** (`plan_bounds.py`; the areas' out-of-bounds outlines are reset bands *beside*
  the corridors, 2.6% of the road samples lie in one): open 28 km2, bands 22 km2, enclosed by bands
  17 km2 (the inside of the Gullwing loop, the central basin), steep 6 km2, **outside 119 km2**. Two
  thirds of the county's ground is never driven.
- **Streaming zones** (117, `data/editor/stream_zones.json`) are 200-500 m corridors along the roads.
  The terrain and its collision are always loaded, so:
  - a **dirt road** (a bed carved into the heightfield, painted with a terrain decal, grass cleared by the
    mask) works anywhere, zone or not: the cheapest way to open new ground;
  - **asphalt parts, buildings, props** live in a sublevel and need a zone drawn over them (`zoneshape`,
    extending the nearest zone along its neighbours' edges);
  - the reset bands of an area go with `removeall ... OutOfBoundsEntityData` for that area.
- **Water is not in the heightfield.** The sea floor is a flat 11.6 m (south-west), the river canyon in
  the north runs 25-95 m, the south valley 20-60 m, and the central basin is a flat floor at ~100 m under
  an 85 m high bridge (Kingfisher): probably a lake. The router keeps every road above 110 m (the canyon
  road, v5, is the one exception and is marked).
- **Land around the play area**, by region:
  - *West frontier* (x -7000..-4000, z 0..5000): the dry lake (281 m) runs on as a plain at 290-330 m with
    buttes - the Lone Mesa (-5250, 3460, top 440 m), the Triangle Mesa (-5150, 4720, 471 m), a pointed
    butte (-5180, 770, 435 m) - up to a 250 m escarpment; behind it a plateau at 540-590 m.
  - *North*: the river canyon, 250-300 m deep, winding from (-1200, 4900) to the west edge at z 6200;
    north of it a tableland at 400-650 m with an old straight scar at z 7380 (an airstrip-like line).
  - *East* (x 3500..8000, z -6500..0): an alluvial fan at 330-400 m by the east road, then the county's
    alpine block: a snow ridge to 1430 m, the Horseshoe peak (5900, -3500, ~1300 m) with an amphitheatre
    east of it, peaks to 1100 m south.
  - *Inside*: the north-west loop holds a gullied badlands plateau (450-590 m) with a breached volcanic
    crater (-1540, 1660; floor ~550, rim to 589 m on the south-east, open to the north-west); the
    Gullwing loop holds a 658 m mountain.

## 2. Design principles for an online county

- **Spacing of highlights**: something to see or do every 60-90 s of driving (1.5-2.5 km at 100 km/h):
  a jump, a village, a lookout, a bend sequence. The plan's frontier loop has one every ~1.5 km.
- **Meetups need a place to stop**: villages and arenas with an open, readable centre (a car park, a
  crater floor, a mesa top) where 6-12 cars fit and see each other.
- **Landmarks to navigate by**: the mesas, the crater, the snow peaks, the canyon - every new route runs
  towards one. In the dark, lights and props mark the lines.
- **Pursuits**: the cops' AI and traffic use only the AI road network (`rn_hp2pc32`); new roads are
  unknown to them, so every new road is an escape route. Fair play needs: no dead end without a way
  out (the crater gets a second exit, the mesa its drop, the basin a loop), escape routes spread so each
  region has one, entrances that are findable but not obvious.
- **Session sizes**: Rivals sessions hold up to 6 players today; routes are 3-8 km sprints and 5-15 km
  circuits, the length of one or two pursuits.
- **Sublevel budget** (Dust Lake City XL 0.1, 31 MB in r18_sl4, crashed as soon as the car moved, at
  the same address as the earlier 82 MB crash): keep each version's new data **under 15 MB per
  sublevel** and spread big places over several sublevels (the frontier over r18_sl4, r18_sl3, r18_sl5,
  the north-west interior over r19_*). Road parts and props are copies of blueprints already loaded
  (small); the data cost is brought buildings (per unique mesh: reuse a few types per village) and
  modified terrain tiles (~0.1 MB per 256 m tile a road crosses; listed per road below).

## 3. The locations

Numbers are the plan's (`world_plan.json` `n`; the overview picture's badges). Bounds: the share of a
road's length that is open / band / enclosed / outside today; zone: the share inside a streaming zone
today. Every road is routed by `plan_common.route2`: a search over a 16 m grid with 32 headings and a
cost for turning (so it lays long legs and switchbacks, not zigzags), each move within the road's grade
limit on the ground smoothed over 72 m and with the real ground under it within 3 m of the move's line;
waypoints in between are moved to the gentlest ground within 100 m; only the two ends (the junctions)
may be steeper. The road's heights are that smoothed ground at the vertices, straight between them; the
grades below are the built road's, and cut/fill is how far the real ground is from it (the heightfield
edit; the badlands and the escarpments are gullied at under 50 m). "grade max" includes the 40 m
junction aprons. Tightest bends are the router's 16 m grid: hairpins are laid out by hand at R >= 20 m.

<!-- tables:start -->
### Roads

| n | road | kind | v | length km | climb m | grade p95 / max % | tightest bend m | hairpins | cut/fill max m | bounds o/b/e/out % | zone % | ends on | parts | terrain tiles |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Salt Flat Causeway | road | 2.1 | 2.15 | 46 | 7.2 / 14.2 | 18 | 4 | 4.9 | 9 / 8 / 1 / 82 | 15 | (unnamed) 0 m; (unnamed) 1285 m | 130 | 12 |
| 4 | Rimrock Drag Strip | drag | 2.1 | 1.26 | 5.7 (range) | 4.0 max | straight | 0 | - | 0 / 0 / 0 / 100 | 0 | - | 13 | - |
| 5 | Dust Lake Boulevard (drag line) | drag | 2.1 | 1.69 | 3.3 (range) | 4.1 max | straight | 0 | - | 0 / 88 / 0 / 11 | 36 | - | 17 | - |
| 6 | Old Lake Road | road | 2.1 | 3.14 | 38 | 3.6 / 3.9 | 23 | 1 | 3.1 | 12 / 18 / 5 / 66 | 39 | (unnamed) 0 m; (unnamed) 0 m | 118 | 15 |
| 8 | Crater Road | dirt | 2.2 | 5.65 | 256 | 8.7 / 41.8 | 3 | 17 | 12.4 | 92 / 0 / 0 / 0 | 0 | (unnamed) 518 m; (unnamed) 835 m | dirt | 18 |
| 11 | Badlands Rally Loop | dirt | 2.2 | 8.62 | 282 | 13.0 / 72.0 | 6 | 14 | 12.6 | 80 / 0 / 10 / 0 | 14 | (unnamed) 1215 m; (unnamed) 1215 m | dirt | 35 |
| 13 | Canyon Rim Road | road | 2.3 | 4.89 | 108 | 6.1 / 19.2 | 19 | 0 | 3.7 | 2 / 4 / 2 / 92 | 5 | (unnamed) 0 m; (unnamed) 3827 m | 179 | 24 |
| 14 | Rimrock Cut-Off | road | 2.3 | 3.42 | 48 | 4.8 / 19.1 | 22 | 1 | 10.3 | 0 / 0 / 0 / 100 | 0 | (unnamed) 3827 m; (unnamed) 1285 m | 136 | 18 |
| 17 | Grapevine Cut | dirt | 2.4 | 1.80 | 57 | 6.2 / 30.1 | 23 | 0 | 7.7 | 87 / 7 / 5 / 0 | 75 | Sunset Tunnel 0 m; (unnamed) 0 m | dirt | 12 |
| 18 | Highland Gap | dirt | 2.4 | 1.46 | 3 | 7.6 / 9.9 | 24 | 0 | 10.6 | 6 / 92 / 1 / 0 | 100 | (unnamed) 0 m; (unnamed) 0 m | dirt | 7 |
| 19 | Gullwing Pass | dirt | 2.4 | 8.66 | 194 | 11.3 / 56.2 | 6 | 24 | 10.5 | 2 / 8 / 88 / 0 | 20 | (unnamed) 0 m; (unnamed) 0 m | dirt | 29 |
| 23 | Escarpment Grade | road | 3 | 5.17 | 281 | 10.7 / 43.8 | 6 | 12 | 10.4 | 0 / 0 / 0 / 100 | 0 | (unnamed) 1580 m; (unnamed) 3076 m | 448 | 16 |
| 25 | Plateau Mile | drag | 3 | 1.74 | 5.3 (range) | 3.6 max | straight | 0 | - | 0 / 0 / 0 / 100 | 0 | - | 18 | - |
| 27 | Snowline Pass | road | 4 | 8.86 | 335 | 7.5 / 35.2 | 8 | 9 | 17.9 | 2 / 8 / 1 / 89 | 10 | (unnamed) 0 m; (unnamed) 3259 m | 419 | 37 |
| 29 | Skyline Ridge | road | 4 | 7.58 | 156 | 9.6 / 67.2 | 6 | 18 | 11.0 | 8 / 43 / 8 / 40 | 79 | (unnamed) 0 m; (unnamed) 0 m | 572 | 25 |
| 30 | River Canyon Road | road | 5 | ~5.0 | - | not routed: no line under 14% (designer's legs) | - | - | - | 0 / 8 / 0 / 92 | 9 | - | - | - |
| 31 | Canyon Skybridge | road | 5 | 0.47 | 180.1 (range) | 229.6 max | straight | 0 | - | 0 / 0 / 0 / 100 | 0 | - | 7 | - |

### Places

| n | place | kind | v | centre (x, z) | y m | size m | span m | flat % | road m | bounds | zone | node m |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 | Dust Lake Leap | jump | 2.1 | (-4832, 2080) | 305.2 | 156 x 156 | 24.2 | 70 | 603 | outside | none (242 m to 71) | 512 |
| 3 | Lone Mesa (ramp and drop) | jump | 2.1 | (-5250, 3460) | 439.8 | 226 x 318 | 107.5 | 23 | 1520 | outside | none (1238 m to 71) | 512 |
| | ramp | | | [-4150, 3990] -> [-5150, 3510] | +120.7 | 1109 long | fill max 99.2 | 10.9% | | | | |
| 7 | Junction Flats | village | 2.1 | (-4250, 1100) | 294.2 | 700 x 500 | 38.5 | 84 | 640 | outside | none (392 m to 49) | 512 |
| 9 | Crater Bowl | arena | 2.2 | (-1540, 1660) | 565.7 | 360 x 360 | 80.5 | 4 | 707 | open | none (414 m to 109) | 512 |
| 10 | Highlands Lookout | lookout | 2.2 | (-2240, 2536) | 641.1 | 300 x 300 | 132.3 | 0 | 1428 | open | none (868 m to 22) | 512 |
| | access spur | dirt | | | | 1033 long | climb 101 | p95 57.0% | | | | |
| 12 | Highlands Hamlet | hamlet | 2.2 | (-1096, 2976) | 452.7 | 500 x 400 | 16.4 | 86 | 345 | open | none (10 m to 37) | 512 |
| | access spur | dirt | | | | 487 long | climb 3 | p95 5.6% | | | | |
| 15 | Rimrock | village | 2.3 | (-5288, 4008) | 306.9 | 800 x 600 | 24.5 | 95 | 1859 | outside | none (1653 m to 88) | 512 |
| 16 | Triangle Mesa | landmark | 2.3 | (-5150, 4720) | 470.7 | 1000 x 350 | 165.3 | 30 | 2189 | outside | none (1950 m to 42) | 512 |
| 20 | Kingfisher Point | lookout | 2.4 | (1712, -808) | 822.5 | 300 x 300 | 178.7 | 0 | 191 | enclosed | none (115 m to 114) | 256 |
| | access spur | dirt | | | | 1652 long | climb 186 | p95 60.1% | | | | |
| 21 | Interstate Peak | lookout | 2.4 | (-128, -288) | 672.4 | 300 x 300 | 89.9 | 1 | 620 | open | none (494 m to 3) | 512 |
| | access spur | dirt | | | | 2829 long | climb 233 | p95 12.8% | | | | |
| 22 | Lagoon Lookout | lookout | 2.4 | (-2224, -4008) | 387.5 | 300 x 300 | 146.4 | 0 | 466 | outside | none (142 m to 20) | 512 |
| | access spur | dirt | | | | 2058 long | climb 212 | p95 24.4% | | | | |
| 24 | High Plains | village | 3 | (-7720, 2128) | 562.4 | 900 x 700 | 52.1 | 92 | 3490 | outside | none (3131 m to 71) | 512 |
| 26 | Snowmelt | town | 4 | (4000, -2600) | 323.6 | 900 x 600 | 34.4 | 69 | 763 | outside | none (636 m to 84) | 512 |
| 28 | Horseshoe Basin | arena | 4 | (6900, -3400) | 646.5 | 900 x 700 | 237.6 | 28 | 3259 | outside | none (2991 m to 5) | 512 |
| 32 | Northern Tablelands | town | 5 | (-1912, 7400) | 589.6 | 800 x 800 | 136.1 | 63 | 3035 | outside | none (2754 m to 6) | 512 |
<!-- tables:end -->

### What players do there (and what can go wrong)

<!-- play:start -->
- **1. Salt Flat Causeway** (road, v2.1). The city's way west: 2.2 km over the dry lake and up the plain's low terrace steps to the foot of the mesa, long easy bends at speed. The start of every western route, the first thing a new player drives out to. *Risks:* Flat and featureless at night: needs lights or markers (lamp posts, fences) to read speed; a straight is easy for cops too - it is a link, not an escape.
- **2. Dust Lake Leap** (jump, v2.1). A natural 24 m terrace edge over the lake bed, 600 m from the road: a run-up of 120 m, a pitched part as a kicker, the landing on the flat lake. Visible from the city: a show-off spot and a photo place. *Risks:* Landing on the lake bed is flat: put the landing zone's terrain into a gentle down-ramp (heightfield edit) so cars do not stop dead. The Dust Lake Boulevard line starts right under it: leap off the terrace onto the drag line - or keep them apart if the city takes the line.
- **3. Lone Mesa (ramp and drop)** (jump, v2.1). The landmark of the west: a 440 m flat-topped mesa 130 m over the plain. An earth ramp (heightfield) paved with pitched parts climbs its east end; a 250 m run along the top ends in a launch off the steep west face. The meetup and screenshot spot of the frontier. *Risks:* The fall is ~100 m: test the landing (Rivals has no fall damage, but the car may bounce or reset); the ramp is 1.1 km at ~11%, its deck up to ~100 m over the ground at the mesa foot (an earth fill there, or a floating deck); one way up = a dead end for pursuits (good: an arena for cops vs racers, bad: a trap) - the drop is the exit.
- **4. Rimrock Drag Strip** (drag, v2.1). 1.26 km of ground within 3 m: the frontier's drag strip, between the mesa and Rimrock. Two-car drags, roll races, top-speed runs off the causeway. *Risks:* Out of bounds today (zone 88 must be drawn over it); a strip with nothing around is boring between runs - a start line, grandstand props and the village close by fix it.
- **5. Dust Lake Boulevard (drag line)** (drag, v2.1). The lake bed's longest flat line (1.69 km, 281 m): a drag strip or the city's west boulevard. Offered to the city's designer, not built by this plan. *Risks:* Runs 450 m west of the city centre: coordinate with the city plan before building.
- **6. Old Lake Road** (road, v2.1). A back road from the city south to the Interstate, 1 km west of the main road: a second way in and out, so a pursuit to or from the city has a choice. Passes Junction Flats. *Risks:* Parallel to the main road: keep it far enough (>500 m) that the two never read as one; both ends need clear junctions (an intersection part or a widened apron).
- **7. Junction Flats** (village, v2.1). A roadside village where the back road meets the plain: diner, gas station, motel lot - the free-roam meetup between the Interstate and the city. *Risks:* Out of bounds today; flat open ground: give it a main street and a car park so a group has an obvious place to stop.
- **8. Crater Road** (dirt, v2.2). A climbing dirt road from the city's east edge up the escarpment (the router's own line: three waypoints on the face tied it in knots) into the highlands to the crater: 270 m of climb, the first real hill climb next to the city. *Risks:* Switchbacks on the escarpment: keep the hairpins wide (>25 m radius) and banked by the terrain; dirt = no parts, so it rides on the carved heightfield (always loaded).
- **9. Crater Bowl** (arena, v2.2). A breached volcanic crater (floor ~550 m, rim to 589 m on the south-east, open to the north-west): a natural arena for free-roam meetups, drift circles, 'last car standing' pursuits; its rim is a stage for the whole group. *Risks:* One entrance = a trap in a pursuit: cut a second exit (a carved ramp over the low south-west rim) so it is never a dead end.
- **10. Highlands Lookout** (lookout, v2.2). 641 m summit 314 m over the ground round it, over Dust Lake and the loop's roads: the photo spot of the north-west. *Risks:* A short spur, a dead end by design: a lookout, not a route.
- **11. Badlands Rally Loop** (dirt, v2.2). A 5-7 km dirt loop over the badlands plateau: gullies, crests, blind drops - a rally stage for off-road cars, a free-roam playground, a hard place to follow in a pursuit. *Risks:* Crests and drops must have sight lines (no blind landing onto the road); mark the line with props (posts, cones) - in the dark a dirt loop is easy to lose.
- **12. Highlands Hamlet** (hamlet, v2.2). A handful of houses and a gas station off the loop's east road, where the rally loop comes closest: the stage's service park. *Risks:* Small (0.23 km2 flat): keep it to 10-15 buildings.
- **13. Canyon Rim Road** (road, v2.3). Along the south rim of the river canyon, 250 m over the water: the county's most scenic drive, sweeping bends at canyon speed, 4-5 km from the north-west loop to the far west. *Risks:* A drop on one side: no barrier = cars over the edge (the out-of-bounds reset would catch them only if kept below the rim); place guard rails or rocks on the outside of bends.
- **14. Rimrock Cut-Off** (road, v2.3). Closes the frontier loop: from the rim's west end down the plain past Rimrock to the mesa and the causeway. City - causeway - mesa - rim - city becomes a 14 km circuit. *Risks:* Long straights on the plain: break them with the village and a crest or two.
- **15. Rimrock** (village, v2.3). A village on the plain between the mesa, the triangle mesa and the canyon: the frontier's second meetup, the drag strip's paddock. *Risks:* Out of bounds today; 1.9 km from the nearest road - only the new roads reach it.
- **16. Triangle Mesa** (landmark, v2.3). A 1 km tabletop (471 m) over the plain: the skyline over Rimrock and the drag strip; later a second ramp-and-drop like the Lone Mesa. *Risks:* A landmark first: no road onto it until the first mesa proves the ramp technique.
- **17. Grapevine Cut** (dirt, v2.4). A dirt cut through the south hills where the road goes the long way round: the escape from a pursuit on Grapevine Drive (the cops' AI does not know it). *Risks:* An escape route only works if it is not obvious: leave the entrance narrow, between rocks.
- **18. Highland Gap** (dirt, v2.4). Links the north-east loop's switchbacks to the north-west loop's east road over a saddle: a gap through the hills, a pursuit breaker. *Risks:* Crosses bands: remove the out-of-bounds of the areas it passes, nothing else.
- **19. Gullwing Pass** (dirt, v2.4). A mountain pass through the middle of the Gullwing loop (enclosed today), a dirt road at up to 12%: climb, summit near the loop's 658 m top, descent - a rally-style pass and a slow escape route (it saves no distance: it loses the cops by leaving their network). *Risks:* The area is behind bands today: removing them opens the whole interior - check that the steep sides cannot strand a car.
- **20. Kingfisher Point** (lookout, v2.4). 823 m, 200 m from the road, 36 km of the network in sight - the county's best view for the least effort. *Risks:* A dead-end spur: fine for a lookout.
- **21. Interstate Peak** (lookout, v2.4). The middle of the county (672 m, 31 km of roads in sight): a central meetup on top of the map. *Risks:* Steep: the spur needs switchbacks.
- **22. Lagoon Lookout** (lookout, v2.4). 388 m over the south valley and Lagoon Trail (35 km of roads in sight). *Risks:* Below it the valley may hold water: keep the spur on the ridge.
- **23. Escarpment Grade** (road, v3). The plain-to-plateau climb up the great western escarpment (300 m to 560 m): a switchback mountain road with the whole frontier below. Hill-climb time trials, downhill sprints, the crown of the western routes. *Risks:* Needs curved parts (or a dirt version first); hairpins on a climb are where pursuits pile up - keep a run-off on the outside.
- **24. High Plains** (village, v3). A plateau village at the top of the grade: the western end of the map, finish line of the long sprints, a quiet meetup away from the cops. *Risks:* 3.5 km from the old roads: only worth building once the grade exists.
- **25. Plateau Mile** (drag, v3). 1.74 km within 3 m on the south-west plateau (564 m): the county's longest flat line, a top-speed mile. *Risks:* Far from everything: link it to High Plains with a plateau road (v3.1).
- **26. Snowmelt** (town, v4). A town on the alluvial fan under the snow peaks, 600 m off the east road: the base of the alpine roads, an east-side meetup and race start. *Risks:* The fan slopes 3-5%: terrace the streets (heightfield) instead of fighting it.
- **27. Snowline Pass** (road, v4). From Snowmelt up the valley between the snow ridge and the Horseshoe to a 700 m saddle and down into the high basin: the alpine pass the county lacks - switchbacks, snow views. *Risks:* Far from the old network: zones, parts, and the curved library first; a pass that ends in the basin is a dead end until the basin loop exists.
- **28. Horseshoe Basin** (arena, v4). An amphitheatre under the Horseshoe peak (1300 m): an alpine bowl for free-roam meetups and a drift area with snow walls all round. *Risks:* A bowl is a trap in pursuits: give it two ways out (the pass and a loop).
- **29. Skyline Ridge** (road, v4). Along the county's highest ridge (~1000-1100 m) from the north-east loop's east road to its south end: the roof of the map, every road below in sight (Skyline Summit 1078 m). *Risks:* On a ridge both sides drop: rails or rocks on the outside; wind-swept and exposed - the place for a time trial, not for traffic.
- **30. River Canyon Road** (road, v5). Down into the river canyon and along its floor between 300 m walls: the most dramatic road possible here. *Risks:* WATER: the floor (25-95 m) is probably the river. Check in game first; if wet, the road becomes a ledge cut into the wall at ~150 m (heightfield) instead.
- **31. Canyon Skybridge** (road, v5). A straight span of road parts over the canyon at its narrowest rim-to-rim point, joining the rim road to the northern tablelands: a jaw-dropping crossing. *Risks:* Parts float with nothing under them: build pillars from props or accept the look; the crossing must be straight (no curves in mid-air).
- **32. Northern Tablelands** (town, v5). A town on the plateau north of the canyon, by an old straight scar in the ground (an airstrip at z 7380): the far north's hub. *Risks:* The farthest place from the network: only with the skybridge and AI traffic research done.
<!-- play:end -->

## 4. Event routes

<!-- events:start -->
| event | type | v | route | why |
|---|---|---|---|---|
| Frontier Circuit | circuit | 2.3 | Dust Lake City > causeway > mesa (foot) > rim-return (Rimrock) > rim-road > NW loop road (existing) > Dust Lake City | The frontier loop: flat-out causeway, Rimrock, canyon rim sweepers, back down the old lake road. 2-3 laps for 4-8 players. |
| Dust Devil Sprint | sprint | 2.1 | Interstate (existing) > lake-backroad > Junction Flats > Dust Lake City > causeway > mesa | Interstate to the mesa by the new back road and the causeway: speed, two junctions, finish under the mesa. |
| Crater Climb | sprint (hill climb) | 2.2 | Dust Lake City (lake road) > crater-road > crater-bowl | 270 m of climb on dirt, finish inside the crater - the group gathers on the rim. |
| Badlands Rally | circuit (dirt) | 2.2 | crater-bowl > badlands-rally > crater-bowl | Off-road cars, 2 laps; the hamlet is the service park. |
| Escarpment Hill Climb | time trial | 3 | escarpment-grade (bottom) > escarpment-grade (top) > High Plains | One car at a time, the rest watch from the rim; and downhill the other way. |
| County Crossing | sprint (long) | 3 | Interstate (existing) > lake-backroad > Dust Lake City > causeway > rim-return > escarpment-grade > High Plains | East-to-west across the new frontier, ~15 km: old highway, back road, city, salt flat, plateau climb. |
| Snowline Run | sprint | 4 | skyline-ridge (north) > skyline-ridge (south) > east road (existing) > Snowmelt > snowline-pass > horseshoe-basin | Roof of the county down to the town and up the pass: the alpine signature race. |
| Escape routes | pursuit play | 2.4 | south-cut > ne-cut > gullwing-pass > lake-backroad > crater-road | Every new road is unknown to the cops' AI: racers who know them lose pursuits there. Spread them so each region has one (south, north-east, west loop, Dust Lake). |
<!-- events:end -->

Custom events cannot be authored yet: until they can, these are community runs (start and finish at
landmarks, announced in the session) and the launcher's/server's future event list.

## 5. Roadmap

Each version is one mod (one build, one in-game test), small enough for the sublevel budget, and
playable on its own.

| version | what | technique (today / research) | objects (estimate) |
|---|---|---|---|
| **2.1 Dust Lake Frontier** | Salt Flat Causeway, Old Lake Road, Junction Flats, Dust Lake Leap, Lone Mesa ramp and drop, Rimrock Drag Strip (Dust Lake Boulevard offered to the city) | today: straight 100 m parts on flat ground, pitched parts for ramps, heightfield fill for the mesa ramp, zone 88 (r18_sl4) extended west/north with `zoneshape`, r18_sl4/sl3 bands removed | <!-- v21 -->~290 road parts, 25-40 buildings, ~100 props, 27 terrain tiles (~2.7 MB) |
| **2.2 Highlands** | Crater Road, Crater Bowl (+ second exit), Highlands Lookout, Badlands Rally Loop, Highlands Hamlet | today: dirt roads = carved beds + decal + grass mask (no zone needed); hamlet buildings need a zone over (-1100, 2980) | <!-- v22 -->~0 road parts, 10-22 buildings, ~41 props, 60 terrain tiles (~6.0 MB) |
| **2.3 Canyon Rim** | Canyon Rim Road, Rimrock Cut-Off (closes the 14 km Frontier Circuit), Rimrock village, Triangle Mesa landmark | parts on gentle bends (R >= 600 m today); sharper bends wait for the curved-parts library; zone outlines over the north plain (neighbours of 88/71/42) | <!-- v23 -->~315 road parts, 25-40 buildings, ~40 props, 42 terrain tiles (~4.2 MB) |
| **2.4 Escape routes and lookouts** | Grapevine Cut, Highland Gap, Gullwing Pass, Kingfisher Point, Interstate Peak, Lagoon Lookout | today: dirt only, inside the county; bands of the crossed areas removed | <!-- v24 -->~0 road parts, 0-6 buildings, ~18 props, 70 terrain tiles (~7.0 MB) |
| **3 Escarpment and High Plains** | Escarpment Grade, High Plains village, Plateau Mile | research: curved/sloped parts library for the switchbacks (or a dirt grade first); zones far from today's | <!-- v3 -->~466 road parts, 25-40 buildings, ~60 props, 16 terrain tiles (~1.6 MB) |
| **4 Snowline** | Snowmelt town, Snowline Pass, Horseshoe Basin, Skyline Ridge | research: curved parts; zones over the east; buildings over two sublevels (r12_*, r05_*) | <!-- v4 -->~991 road parts, 60-105 buildings, ~100 props, 62 terrain tiles (~6.2 MB) |
| **5 The North** | River Canyon Road (water check first), Canyon Skybridge, Northern Tablelands | research: water in game, AI roads (traffic and cops on new roads), long-distance zones | <!-- v5 -->~75 road parts, 60-100 buildings, ~80 props, 26 terrain tiles (~2.6 MB) |

Fun per effort: 2.1 first (one area, flat ground, every technique already proven in Dust Lake City,
and it turns the city from an end into a hub), then 2.2 and 2.4 (dirt roads need no zones or parts:
pure heightfield and paint, big gameplay value: hill climbs, a rally stage, escape routes), then 2.3
(the frontier becomes a circuit). 3-5 wait for the curved parts and the AI-road research.

## 6. Open questions to check in game

1. Is there water in the north canyon, the south valley and the central basin (photo mode from the
   NW loop's top road and from Kingfisher bridge)?
2. Does the car get reset or fall where no zone is loaded but the terrain is (a dirt road outside every
   zone, v2.2): the streaming test B answers it.
3. The Lone Mesa drop: does a ~100 m fall onto the plain keep the car going (no fall damage in Rivals,
   but a bounce or a reset would spoil it)?
4. How a junction between a new part and an old road looks (the 2.1 ends): an intersection part, or a
   widened apron of plain parts?
