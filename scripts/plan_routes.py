"""The world plan's locations: each new road routed over the real ground and measured, each site described.

    python -I scripts/plan_routes.py      -> data/editor/world_plan.json (and mods/_work/plan/routes_cache.json)

Every road below is drawn by its designer as a few waypoints; `plan_common.route` then finds the line over
the 8 m grid that keeps under the road's grade limit (steep ground forces switchbacks) and prefers gentle
ground, and the line is simplified and rounded (Douglas-Peucker 8 m, two Chaikin passes). Measured on the
2 m heights: length, climb, grades (max, 95th percentile) of the lightly smoothed road line, the tightest
bend, the turning per km, how deep the ground would be cut or filled, which bounds class and how much of
it lies in a streaming zone today, and where it meets the network.

Object counts (today's straight 100 m parts): one part per 100 m plus one per 10 degrees of turning (a
joint takes about 10 degrees before it shows); a dirt road needs none - its bed is carved into the
heightfield (always loaded) and painted with a terrain decal.
Sites (S/D/J/L): centre, size, flatness, the same bounds/zone/road facts.
The locations' texts (what players do, risks) are the designer's, kept here so the JSON carries them.
"""
import json
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))     # python -I leaves the script's folder out
import plan_bounds as pb  # noqa: E402
import plan_common as pc  # noqa: E402

CACHE = os.path.join(pc.WORK, "routes_cache.json")
OUT = os.path.join(pc.EDITOR, "world_plan.json")
DLC = (-3770.0, 2580.0)          # Dust Lake City (another designer's: connected to, not planned here)

# kind: road (asphalt parts), dirt (terrain-only road), town, village, hamlet, jump, drag, lookout, arena,
# landmark. version: the roadmap step (docs/world_plan.md). snap: the end is moved onto the nearest road.
L = [
    # --- v2.1 Dust Lake Frontier: around the city, flat ground, today's straight parts -------------------
    dict(id="causeway", name="Salt Flat Causeway", kind="road", version="2.1",
         way=[(-4000, 2440), (-4400, 2850), (-4800, 3150), (-5000, 3420)], snap=(True, False), grade=0.05,
         play="The city's way west: 2.2 km over the dry lake and up the plain's low terrace steps to the "
              "foot of the mesa, long easy bends at speed. The start of every western route, the first "
              "thing a new player drives out to.",
         risks="Flat and featureless at night: needs lights or markers (lamp posts, fences) to read speed; "
               "a straight is easy for cops too - it is a link, not an escape."),
    dict(id="dust-lake-leap", name="Dust Lake Leap", kind="jump", version="2.1", at=(-4832, 2080), heading=45,
         size=(160, 60),
         play="A natural 24 m terrace edge over the lake bed, 600 m from the road: a run-up of 120 m, "
              "a pitched part as a kicker, the landing on the flat lake. Visible from the city: a show-off "
              "spot and a photo place.",
         risks="Landing on the lake bed is flat: put the landing zone's terrain into a gentle down-ramp "
               "(heightfield edit) so cars do not stop dead. The Dust Lake Boulevard line starts right under "
               "it: leap off the terrace onto the drag line - or keep them apart if the city takes the line."),
    dict(id="mesa", name="Lone Mesa (ramp and drop)", kind="jump", version="2.1", at=(-5250, 3460), heading=245,
         size=(300, 110),
         ramp=[(-4150, 3990), (-5150, 3510)],          # onto the top (436 m): 1.1 km at ~11%
         play="The landmark of the west: a 440 m flat-topped mesa 130 m over the plain. An earth ramp "
              "(heightfield) paved with pitched parts climbs its east end; a 250 m run along the top ends "
              "in a launch off the steep west face. The meetup and screenshot spot of the frontier.",
         risks="The fall is ~100 m: test the landing (Rivals has no fall damage, but the car may bounce "
               "or reset); the ramp is 1.1 km at ~11%, its deck up to ~100 m over the ground at the mesa foot (an earth fill there, or a floating deck); one way up = a dead end for pursuits (good: an arena "
               "for cops vs racers, bad: a trap) - the drop is the exit."),
    dict(id="rimrock-strip", name="Rimrock Drag Strip", kind="drag", version="2.1", line=[(-5604, 3581), (-4581, 4324)],
         play="1.26 km of ground within 3 m: the frontier's drag strip, between the mesa and Rimrock. "
              "Two-car drags, roll races, top-speed runs off the causeway.",
         risks="Out of bounds today (zone 88 must be drawn over it); a strip with nothing around is boring "
               "between runs - a start line, grandstand props and the village close by fix it."),
    dict(id="dust-lake-strip", name="Dust Lake Boulevard (drag line)", kind="drag", version="2.1",
         line=[(-4752, 2002), (-3760, 3368)],
         play="The lake bed's longest flat line (1.69 km, 281 m): a drag strip or the city's west "
              "boulevard. Offered to the city's designer, not built by this plan.",
         risks="Runs 450 m west of the city centre: coordinate with the city plan before building."),
    dict(id="lake-backroad", name="Old Lake Road", kind="road", version="2.1",
         way=[(-3990, 2390), (-4350, 1750), (-4250, 1100), (-4250, 400), (-4300, -150)], snap=(True, True), grade=0.06,
         play="A back road from the city south to the Interstate, 1 km west of the main road: a second "
              "way in and out, so a pursuit to or from the city has a choice. Passes Junction Flats.",
         risks="Parallel to the main road: keep it far enough (>500 m) that the two never read as one; "
               "both ends need clear junctions (an intersection part or a widened apron)."),
    dict(id="junction-flats", name="Junction Flats", kind="village", version="2.1", at=(-4250, 1100), size=(700, 500),
         play="A roadside village where the back road meets the plain: diner, gas station, motel lot - "
              "the free-roam meetup between the Interstate and the city.",
         risks="Out of bounds today; flat open ground: give it a main street and a car park so a group "
               "has an obvious place to stop."),
    # --- v2.2 Highlands: the inside of the north-west loop -------------------------------------------
    dict(id="crater-road", name="Crater Road", kind="dirt", version="2.2",
         way=[(-3450, 2420), (-1700, 1790)], snap=(False, False), grade=0.09,
         play="A climbing dirt road from the city's east edge up the escarpment (the router's own line: three waypoints on the face tied it in knots) into the highlands to the "
              "crater: 270 m of climb, the first real hill climb next to the city.",
         risks="Switchbacks on the escarpment: keep the hairpins wide (>25 m radius) and banked by the "
               "terrain; dirt = no parts, so it rides on the carved heightfield (always loaded)."),
    dict(id="crater-bowl", name="Crater Bowl", kind="arena", version="2.2", at=(-1540, 1660), size=(360, 360),
         play="A breached volcanic crater (floor ~550 m, rim to 589 m on the south-east, open to the "
              "north-west): a natural arena for free-roam meetups, drift circles, 'last car standing' "
              "pursuits; its rim is a stage for the whole group.",
         risks="One entrance = a trap in a pursuit: cut a second exit (a carved ramp over the low south-west "
               "rim) so it is never a dead end."),
    dict(id="highlands-lookout", name="Highlands Lookout", kind="lookout", version="2.2", at=(-2240, 2536),
         spur=[(-2100, 1950), (-2240, 2536)], spur_on_new=True, grade=0.12,
         play="641 m summit 314 m over the ground round it, over Dust Lake and the loop's roads: the photo "
              "spot of the north-west.",
         risks="A short spur, a dead end by design: a lookout, not a route."),
    dict(id="badlands-rally", name="Badlands Rally Loop", kind="dirt", version="2.2",
         way=[(-2100, 1950), (-2700, 2650), (-2350, 3350), (-1550, 3350), (-1150, 2650), (-1700, 1790), (-2100, 1950)],
         snap=(False, False), grade=0.14, loop=True,
         play="A 5-7 km dirt loop over the badlands plateau: gullies, crests, blind drops - a rally stage "
              "for off-road cars, a free-roam playground, a hard place to follow in a pursuit.",
         risks="Crests and drops must have sight lines (no blind landing onto the road); mark the line "
               "with props (posts, cones) - in the dark a dirt loop is easy to lose."),
    dict(id="highlands-hamlet", name="Highlands Hamlet", kind="hamlet", version="2.2", at=(-1096, 2976), size=(500, 400),
         spur=[(-754, 3023), (-1096, 2976)], grade=0.08,
         play="A handful of houses and a gas station off the loop's east road, where the rally loop "
              "comes closest: the stage's service park.",
         risks="Small (0.23 km2 flat): keep it to 10-15 buildings."),
    # --- v2.3 Canyon Rim ----------------------------------------------------------------------------------
    dict(id="rim-road", name="Canyon Rim Road", kind="road", version="2.3",
         way=[(-3700, 3700), (-4150, 4300), (-4450, 4850), (-4950, 5400), (-5450, 5850), (-6300, 5900)],
         snap=(True, False), grade=0.08, floor=230,
         play="Along the south rim of the river canyon, 250 m over the water: the county's most scenic "
              "drive, sweeping bends at canyon speed, 4-5 km from the north-west loop to the far west.",
         risks="A drop on one side: no barrier = cars over the edge (the out-of-bounds reset would catch "
               "them only if kept below the rim); place guard rails or rocks on the outside of bends."),
    dict(id="rim-return", name="Rimrock Cut-Off", kind="road", version="2.3",
         way=[(-6300, 5900), (-5900, 5000), (-5300, 4150), (-5000, 3420)], snap=(False, False), grade=0.07,
         play="Closes the frontier loop: from the rim's west end down the plain past Rimrock to the mesa "
              "and the causeway. City - causeway - mesa - rim - city becomes a 14 km circuit.",
         risks="Long straights on the plain: break them with the village and a crest or two."),
    dict(id="rimrock", name="Rimrock", kind="village", version="2.3", at=(-5288, 4008), size=(800, 600),
         play="A village on the plain between the mesa, the triangle mesa and the canyon: the frontier's "
              "second meetup, the drag strip's paddock.",
         risks="Out of bounds today; 1.9 km from the nearest road - only the new roads reach it."),
    dict(id="triangle-mesa", name="Triangle Mesa", kind="landmark", version="2.3", at=(-5150, 4720), size=(1000, 350),
         play="A 1 km tabletop (471 m) over the plain: the skyline over Rimrock and the drag strip; later "
              "a second ramp-and-drop like the Lone Mesa.",
         risks="A landmark first: no road onto it until the first mesa proves the ramp technique."),
    # --- v2.4 Escape routes inside the county (terrain-only, bands removed) -----------------------------
    dict(id="south-cut", name="Grapevine Cut", kind="dirt", version="2.4",
         way=[(-866, -4346), (286, -5438)], snap=(True, True), grade=0.10,
         play="A dirt cut through the south hills where the road goes the long way round: the escape "
              "from a pursuit on Grapevine Drive (the cops' AI does not know it).",
         risks="An escape route only works if it is not obvious: leave the entrance narrow, between rocks."),
    dict(id="ne-cut", name="Highland Gap", kind="dirt", version="2.4",
         way=[(202, 3022), (-722, 2830)], snap=(True, True), grade=0.10,
         play="Links the north-east loop's switchbacks to the north-west loop's east road over a saddle: "
              "a gap through the hills, a pursuit breaker.",
         risks="Crosses bands: remove the out-of-bounds of the areas it passes, nothing else."),
    dict(id="gullwing-pass", name="Gullwing Pass", kind="dirt", version="2.4",
         way=[(-5000, -1276), (-4700, -2000), (-4800, -2900), (-5125, -3566)], snap=(True, True), grade=0.12,
         play="A mountain pass through the middle of the Gullwing loop (enclosed today), a dirt road at up to "
              "12%: climb, summit near the loop's 658 m top, descent - a rally-style pass and a slow escape "
              "route (it saves no distance: it loses the cops by leaving their network).",
         risks="The area is behind bands today: removing them opens the whole interior - check that the "
               "steep sides cannot strand a car."),
    dict(id="kingfisher-point", name="Kingfisher Point", kind="lookout", version="2.4", at=(1712, -808),
         spur=[(1900, -779), (1712, -808)], grade=0.12,
         play="823 m, 200 m from the road, 36 km of the network in sight - the county's best view for "
              "the least effort.",
         risks="A dead-end spur: fine for a lookout."),
    dict(id="interstate-peak", name="Interstate Peak", kind="lookout", version="2.4", at=(-128, -288),
         spur=[(300, -737), (-128, -288)], grade=0.12,
         play="The middle of the county (672 m, 31 km of roads in sight): a central meetup on top of the map.",
         risks="Steep: the spur needs switchbacks."),
    dict(id="lagoon-lookout", name="Lagoon Lookout", kind="lookout", version="2.4", at=(-2224, -4008),
         spur=[(-1888, -3685), (-2224, -4008)], grade=0.12,
         play="388 m over the south valley and Lagoon Trail (35 km of roads in sight).",
         risks="Below it the valley may hold water: keep the spur on the ridge."),
    # --- v3 Escarpment and High Plains (west) --------------------------------------------------------------
    dict(id="escarpment-grade", name="Escarpment Grade", kind="road", version="3",
         way=[(-5700, 2700), (-6300, 2750), (-7300, 2300)], snap=(False, False), grade=0.09,
         play="The plain-to-plateau climb up the great western escarpment (300 m to 560 m): a switchback "
              "mountain road with the whole frontier below. Hill-climb time trials, downhill sprints, "
              "the crown of the western routes.",
         risks="Needs curved parts (or a dirt version first); hairpins on a climb are where pursuits pile "
               "up - keep a run-off on the outside."),
    dict(id="high-plains", name="High Plains", kind="village", version="3", at=(-7720, 2128), size=(900, 700),
         play="A plateau village at the top of the grade: the western end of the map, finish line of the "
              "long sprints, a quiet meetup away from the cops.",
         risks="3.5 km from the old roads: only worth building once the grade exists."),
    dict(id="plateau-strip", name="Plateau Mile", kind="drag", version="3", line=[(-6606, -929), (-7896, 233)],
         play="1.74 km within 3 m on the south-west plateau (564 m): the county's longest flat line, a "
              "top-speed mile.",
         risks="Far from everything: link it to High Plains with a plateau road (v3.1)."),
    # --- v4 Snowline (east) ------------------------------------------------------------------------------
    dict(id="snowmelt", name="Snowmelt", kind="town", version="4", at=(4000, -2600), size=(900, 600),
         play="A town on the alluvial fan under the snow peaks, 600 m off the east road: the base of the "
              "alpine roads, an east-side meetup and race start.",
         risks="The fan slopes 3-5%: terrace the streets (heightfield) instead of fighting it."),
    dict(id="snowline-pass", name="Snowline Pass", kind="road", version="4",
         way=[(3285, -2884), (4000, -2650), (5000, -2750), (6100, -2900), (6900, -3400)], snap=(True, False),
         grade=0.09,
         play="From Snowmelt up the valley between the snow ridge and the Horseshoe to a 700 m saddle and "
              "down into the high basin: the alpine pass the county lacks - switchbacks, snow views.",
         risks="Far from the old network: zones, parts, and the curved library first; a pass that ends in "
               "the basin is a dead end until the basin loop exists."),
    dict(id="horseshoe-basin", name="Horseshoe Basin", kind="arena", version="4", at=(6900, -3400), size=(900, 700),
         play="An amphitheatre under the Horseshoe peak (1300 m): an alpine bowl for free-roam meetups and "
              "a drift area with snow walls all round.",
         risks="A bowl is a trap in pursuits: give it two ways out (the pass and a loop)."),
    dict(id="skyline-ridge", name="Skyline Ridge", kind="road", version="4",
         way=[(2628, 1156), (3000, 600), (3050, 0), (2750, -450), (2350, -933)], snap=(True, True), grade=0.10,
         play="Along the county's highest ridge (~1000-1100 m) from the north-east loop's east road to its "
              "south end: the roof of the map, every road below in sight (Skyline Summit 1078 m).",
         risks="On a ridge both sides drop: rails or rocks on the outside; wind-swept and exposed - the "
               "place for a time trial, not for traffic."),
    # --- v5 North --------------------------------------------------------------------------------------
    dict(id="canyon-river-road", name="River Canyon Road", kind="road", version="5",
         way=[(-2144, 4240), (-2000, 4880), (-3400, 5000), (-4000, 5600), (-4600, 6250), (-6000, 6500)],
         snap=(True, False), grade=0.08, floor=0,
         play="Down into the river canyon and along its floor between 300 m walls: the most dramatic road "
              "possible here.",
         risks="WATER: the floor (25-95 m) is probably the river. Check in game first; if wet, the road "
               "becomes a ledge cut into the wall at ~150 m (heightfield) instead."),
    dict(id="canyon-skybridge", name="Canyon Skybridge", kind="road", version="5", line="computed",
         play="A straight span of road parts over the canyon at its narrowest rim-to-rim point, joining the "
              "rim road to the northern tablelands: a jaw-dropping crossing.",
         risks="Parts float with nothing under them: build pillars from props or accept the look; the "
               "crossing must be straight (no curves in mid-air)."),
    dict(id="north-tablelands", name="Northern Tablelands", kind="town", version="5", at=(-1912, 7400), size=(800, 800),
         play="A town on the plateau north of the canyon, by an old straight scar in the ground (an "
              "airstrip at z 7380): the far north's hub.",
         risks="The farthest place from the network: only with the skybridge and AI traffic research done."),
]

EVENTS = [
    dict(id="ev-frontier-circuit", name="Frontier Circuit", type="circuit", version="2.3",
         path=["Dust Lake City", "causeway", "mesa (foot)", "rim-return (Rimrock)", "rim-road", "NW loop road (existing)", "Dust Lake City"],
         note="The frontier loop: flat-out causeway, Rimrock, canyon rim sweepers, back down the old lake road. "
              "2-3 laps for 4-8 players."),
    dict(id="ev-dust-devil", name="Dust Devil Sprint", type="sprint", version="2.1",
         path=["Interstate (existing)", "lake-backroad", "Junction Flats", "Dust Lake City", "causeway", "mesa"],
         note="Interstate to the mesa by the new back road and the causeway: speed, two junctions, finish under the mesa."),
    dict(id="ev-crater-climb", name="Crater Climb", type="sprint (hill climb)", version="2.2",
         path=["Dust Lake City (lake road)", "crater-road", "crater-bowl"],
         note="270 m of climb on dirt, finish inside the crater - the group gathers on the rim."),
    dict(id="ev-badlands-rally", name="Badlands Rally", type="circuit (dirt)", version="2.2",
         path=["crater-bowl", "badlands-rally", "crater-bowl"],
         note="Off-road cars, 2 laps; the hamlet is the service park."),
    dict(id="ev-grade-hillclimb", name="Escarpment Hill Climb", type="time trial", version="3",
         path=["escarpment-grade (bottom)", "escarpment-grade (top)", "High Plains"],
         note="One car at a time, the rest watch from the rim; and downhill the other way."),
    dict(id="ev-county-crossing", name="County Crossing", type="sprint (long)", version="3",
         path=["Interstate (existing)", "lake-backroad", "Dust Lake City", "causeway", "rim-return",
               "escarpment-grade", "High Plains"],
         note="East-to-west across the new frontier, ~15 km: old highway, back road, city, salt flat, plateau climb."),
    dict(id="ev-snowline", name="Snowline Run", type="sprint", version="4",
         path=["skyline-ridge (north)", "skyline-ridge (south)", "east road (existing)", "Snowmelt", "snowline-pass", "horseshoe-basin"],
         note="Roof of the county down to the town and up the pass: the alpine signature race."),
    dict(id="ev-escape-chain", name="Escape routes", type="pursuit play", version="2.4",
         path=["south-cut", "ne-cut", "gullwing-pass", "lake-backroad", "crater-road"],
         note="Every new road is unknown to the cops' AI: racers who know them lose pursuits there. Spread them "
              "so each region has one (south, north-east, west loop, Dust Lake)."),
]


def snap_end(x, z):
    d = pc.nearest_road(x, z)
    return (d[1], d[2]), d


def measure_route(loc, line, ys=None):
    """A road's numbers. With `ys` (the road's own heights, route2/road3d) the grades are the built road's
    and cut/fill is the real ground against it; without (a spur or a line) the alignment is the ground
    along the line averaged over +-64 m."""
    if ys is not None:
        P = pc.densify3(np.c_[np.array(line).reshape(-1, 2), ys], 8.0)
        p, yd = P[:, :2], P[:, 2]
        yg = pc.height(p[:, 0], p[:, 1])
        seg = np.maximum(np.hypot(*np.diff(p, axis=0).T), 1e-6)
        g = np.abs(np.diff(yd)) / seg * 100
        prof = {"length": round(float(seg.sum()), 0), "y_min": round(float(yd.min()), 1), "y_max": round(float(yd.max()), 1),
                "climb": round(float(np.clip(np.diff(yd), 0, None).sum()), 0), "descent": round(float(np.clip(-np.diff(yd), 0, None).sum()), 0),
                "grade_max": round(float(g.max()), 1), "grade_p95": round(float(np.percentile(g, 95)), 1), "grade_mean": round(float(g.mean()), 1)}
        dy = np.nan_to_num(yg - yd)
    else:
        pr = pc.profile(line, step=8.0, smooth=8)
        p, prof = pr["_xy"], pr
        dy = pr["_y"] - pr["_ys"]
    v = np.diff(p, axis=0)
    ang = np.arctan2(v[:, 1], v[:, 0])
    da = np.degrees(np.abs((np.diff(ang) + np.pi) % (2 * np.pi) - np.pi))
    # hairpins: turning >= 120 degrees within 160 m
    k = 20
    csum = np.concatenate([[0], np.cumsum(da)])
    hp, i = 0, 0
    while i + k < len(csum):
        if csum[i + k] - csum[i] >= 120:
            hp += 1
            i += k
        else:
            i += 1
    turn = float(da.sum())
    L = prof["length"]
    a = (line[0], line[1])
    b = (line[-2], line[-1])
    ends = []
    for x, z in (a, b):
        d = pc.nearest_road(x, z)
        ends.append({"at": [round(x), round(z)], "road_dist": round(d[0]), "road_at": [round(d[1]), round(d[2])],
                     "road_y": d[3], "road_name": d[4] or "(unnamed)", "y": round(float(pc.height(x, z)), 1)})
    nodes = sorted({pc.detail_at(x, z) for x, z in p[::12]})
    tiles = {(int((x + pc.HALF) // 256), int((z + pc.HALF) // 256)) for x, z in p}
    return {
        "length_m": L, "y_min": prof["y_min"], "y_max": prof["y_max"], "climb_m": prof["climb"],
        "descent_m": prof["descent"], "grade_max_pct": prof["grade_max"], "grade_p95_pct": prof["grade_p95"],
        "grade_mean_pct": prof["grade_mean"], "min_radius_m": pc.min_radius(line), "hairpins": hp,
        "turn_deg_per_km": round(turn / max(L, 1) * 1000),
        "cut_fill_max_m": round(float(np.abs(dy).max()), 1), "cut_fill_share_over_1_5m": round(float((np.abs(dy) > 1.5).mean()), 2),
        "bounds": pb.status_along(line), "zone_share_today": pc.zone_share(line),
        "terrain_node_m": nodes, "ends": ends, "terrain_tiles_256m": len(tiles),
        # a modified tile chunk is 37-151 KB (docs/file-formats.md): ~0.1 MB each goes into the mod
        "terrain_edit_mb": round(len(tiles) * 0.1, 1),
        "parts_today": int(math.ceil(L / 100 + turn / 10)) if loc["kind"] == "road" else 0,
        "water_risk": bool(np.nanmin(pc.height(p[:, 0], p[:, 1])) < 120),
    }


def site_polygon(cx, cz, w, h, heading=0.0):
    t = math.radians(heading)
    ux, uz = math.sin(t), math.cos(t)          # along the heading (from north, clockwise)
    vx, vz = uz, -ux
    pts = []
    for sa, sb in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        pts += [round(cx + ux * sa * h / 2 + vx * sb * w / 2, 1), round(cz + uz * sa * h / 2 + vz * sb * w / 2, 1)]
    return pts


def measure_site(loc):
    cx, cz = loc["at"]
    w, h = loc.get("size", (300, 300))
    poly = site_polygon(cx, cz, w, h, loc.get("heading", 0))
    xs = np.linspace(cx - w / 2, cx + w / 2, 25)
    zs = np.linspace(cz - h / 2, cz + h / 2, 25)
    X, Z = np.meshgrid(xs, zs)
    Y = pc.height(X, Z)
    sl = pc.slope_deg(np.nan_to_num(Y, nan=np.nanmean(Y)), max(w, h) / 24)
    d = pc.nearest_road(cx, cz)
    zn = pc.nearest_zone(cx, cz)
    return {"polygon": poly, "y": round(float(pc.height(cx, cz)), 1), "y_span_m": round(float(np.nanmax(Y) - np.nanmin(Y)), 1),
            "flat_share_under_5deg": round(float((sl < 5).mean()), 2),
            "road_dist": round(d[0]), "road_at": [round(d[1]), round(d[2])], "road_name": d[4] or "(unnamed)",
            "bounds": pb.status_at(cx, cz), "zone_today": pc.zone_at(cx, cz),
            "nearest_zone": {"id": zn[1], "dist_m": round(zn[0])}, "areas": pc.area_of(cx, cz)[:4],
            "terrain_node_m": pc.detail_at(cx, cz)}


def measure_line(a, b):
    prof = pc.profile([*a, *b], step=8.0, smooth=0)
    return {"length_m": prof["length"], "y_min": prof["y_min"], "y_max": prof["y_max"],
            "y_range_m": round(prof["y_max"] - prof["y_min"], 1), "grade_max_pct": prof["grade_max"],
            "bounds": pb.status_along([*a, *b]), "zone_share_today": pc.zone_share([*a, *b])}


def skybridge():
    """The narrowest rim-to-rim crossing of the river canyon: both ends on the rim (260-340 m), the ground
    between under 120 m (the canyon), the span straight. Searched over rim cells every 32 m."""
    H = pc.h8()
    x0, x1, z0, z1 = -6500, -1500, 4500, 6800
    r0, r1 = int((z0 + pc.HALF) / 8), int((z1 + pc.HALF) / 8)
    c0, c1 = int((x0 + pc.HALF) / 8), int((x1 + pc.HALF) / 8)
    sub = H[r0:r1, c0:c1]
    low = np.nan_to_num(sub, nan=1e6) < 120
    near_low = pc.box_max(low.astype(np.float32), 50) > 0          # within 400 m of the canyon
    rim = (sub >= 260) & (sub <= 340) & near_low
    rr, cc = np.nonzero(rim[::6, ::6])
    rr, cc = rr * 6, cc * 6
    P = np.stack([x0 + cc * 8.0, z0 + rr * 8.0], 1)
    best = None
    for i in range(len(P)):
        d = np.hypot(P[:, 0] - P[i, 0], P[:, 1] - P[i, 1])
        js = np.flatnonzero((d > 150) & (d < (best[0] if best else 700)))
        for j in js[np.argsort(d[js])]:
            t = np.linspace(0.1, 0.9, 17)
            ys = pc.height(P[i, 0] + (P[j, 0] - P[i, 0]) * t, P[i, 1] + (P[j, 1] - P[i, 1]) * t)
            if np.nanmin(ys) < 100 and abs(float(pc.height(*P[i])) - float(pc.height(*P[j]))) < 25:
                best = (float(d[j]), P[i].tolist(), P[j].tolist())
                break
    return best


def main():
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    out = []
    for loc in L:
        rec = {k: loc[k] for k in ("id", "name", "kind", "version")}
        rec["play"], rec["risks"] = loc["play"], loc["risks"]
        if "way" in loc:
            way = list(loc["way"])
            sa, sb = loc.get("snap", (False, False))
            if sa:
                way[0] = snap_end(*way[0])[0]
            if sb:
                way[-1] = snap_end(*way[-1])[0]
            key = json.dumps([way, loc["grade"], loc.get("floor")])
            if cache.get(loc["id"], {}).get("key") == key:
                line = cache[loc["id"]]["line"]
            else:
                avoid = pc.road_mask()
                g, raw = loc["grade"], None
                for _ in range(4):                 # where the ground allows none, say how much it took
                    try:
                        raw = pc.route2(way, max_grade=g, box_pad=600, avoid=avoid, avoid_cost=3.0, floor=loc.get("floor", 110))
                        break
                    except RuntimeError as e:
                        print("  ", e)
                        g += 0.02
                if raw is None:                    # kept as the designer's straight legs, marked
                    print(f"   {loc['id']}: no route even at {g - 0.02:.0%} - kept as straight legs")
                    raw = [v for q in way for v in q]
                    g = -1
                P = pc.road3d(raw, 1)
                line = [round(float(v), 1) for v in P[:, :2].reshape(-1)]
                cache[loc["id"]] = {"key": key, "line": line, "y": [round(float(v), 2) for v in P[:, 2]], "grade_used": round(g, 2)}
                json.dump(cache, open(CACHE, "w"))
            rec["route"] = line
            rec["route_y"] = cache[loc["id"]]["y"]
            rec["centre"] = [round(float(np.mean(line[0::2]))), round(float(np.mean(line[1::2])))]
            rec["stats"] = measure_route(loc, line, np.array(rec["route_y"]))
            gu = cache[loc["id"]].get("grade_used", loc["grade"])
            rec["stats"]["router_grade_limit_pct"] = round(gu * 100)
            rec["stats"]["routed"] = gu >= 0              # False: no line under 14% - the designer's legs, to study
        elif loc.get("line") == "computed":
            best = cache.get("skybridge") or skybridge()
            cache["skybridge"] = best
            json.dump(cache, open(CACHE, "w"))
            a, b = best[1], best[2]
            rec["route"] = [round(a[0], 1), round(a[1], 1), round(b[0], 1), round(b[1], 1)]
            rec["centre"] = [round((a[0] + b[0]) / 2), round((a[1] + b[1]) / 2)]
            st = measure_line(a, b)
            st["deck_y"] = round(max(float(pc.height(*a)), float(pc.height(*b))), 1)
            st["parts_today"] = int(math.ceil(st["length_m"] / 100)) + 2
            rec["stats"] = st
        elif "line" in loc:
            a, b = loc["line"]
            rec["route"] = [a[0], a[1], b[0], b[1]]
            rec["centre"] = [round((a[0] + b[0]) / 2), round((a[1] + b[1]) / 2)]
            st = measure_line(a, b)
            st["parts_today"] = int(math.ceil(st["length_m"] / 100))
            rec["stats"] = st
        if "at" in loc:
            rec["centre"] = [loc["at"][0], loc["at"][1]]
            rec["site"] = measure_site(loc)
            if loc["kind"] == "jump":
                rec["site"]["heading_deg"] = loc["heading"]
            if "ramp" in loc:
                a, b = loc["ramp"]
                st = measure_line(a, b)
                ya, yb = float(pc.height(*a)), float(pc.height(*b))
                st["rise_m"] = round(yb - ya, 1)
                st["grade_pct"] = round((yb - ya) / max(st["length_m"], 1) * 100, 1)
                p = pc.densify([*a, *b], 8.0)
                g = pc.height(p[:, 0], p[:, 1])
                deck = ya + (yb - ya) * np.linspace(0, 1, len(p))
                st["fill_max_m"] = round(float(np.nanmax(deck - g)), 1)
                st["parts_today"] = int(math.ceil(st["length_m"] / 100))
                rec["ramp"] = {"line": [*a, *b], "stats": st}
            if "spur" in loc:
                # a spur leaves the nearest road, unless it leaves a new road (snap False)
                start = tuple(loc["spur"][0]) if loc.get("spur_on_new") else snap_end(*loc["spur"][0])[0]
                way = [start, tuple(loc["spur"][1])]
                key = json.dumps([way, loc["grade"]])
                ck = loc["id"] + ":spur"
                if cache.get(ck, {}).get("key") == key:
                    line = cache[ck]["line"]
                else:
                    raw = pc.route2(way, max_grade=loc["grade"], box_pad=500, floor=110)
                    P = pc.road3d(raw, 1)
                    line = [round(float(v), 1) for v in P[:, :2].reshape(-1)]
                    cache[ck] = {"key": key, "line": line, "y": [round(float(v), 2) for v in P[:, 2]]}
                    json.dump(cache, open(CACHE, "w"))
                rec["spur"] = {"route": line, "route_y": cache[ck]["y"],
                               "stats": measure_route({"kind": "dirt"}, line, np.array(cache[ck]["y"]))}
        out.append(rec)
        s = rec.get("stats") or rec.get("site")
        print(f"{rec['id']:20s} {rec['kind']:8s} v{rec['version']:4s} " + (
            f"L {s.get('length_m')} grade p95 {s.get('grade_p95_pct')} max {s.get('grade_max_pct')} "
            f"climb {s.get('climb_m')} R {s.get('min_radius_m')} hp {s.get('hairpins')} {s.get('bounds')}"
            if "stats" in rec else f"y {s['y']} span {s['y_span_m']} flat {s['flat_share_under_5deg']} road {s['road_dist']} {s['bounds']}"))
    for i, rec in enumerate(out, 1):
        rec["n"] = i
    doc = {
        "format": 1,
        "about": "TurboRivals world plan (docs/world_plan.md): new locations for Redview County, made by "
                 "scripts/plan_routes.py. Coordinates are world metres (x east, z north); route/polygon are "
                 "flat lists [x, z, x, z, ...]; versions are the roadmap's steps; stats are measured on the "
                 "game's 2 m terrain.",
        "dust_lake_city": {"centre": list(DLC), "note": "planned by another designer; connected to here"},
        "locations": out,
        "events": EVENTS,
    }
    json.dump(doc, open(OUT, "w", encoding="utf-8"), indent=1)
    print("->", OUT)


if __name__ == "__main__":
    main()
