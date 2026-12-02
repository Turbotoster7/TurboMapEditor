"""Dust Lake City (02.12, the maintainer: "a proper big town with streets, lively"): a grid town on the
flat dry lake by the R18 lake road, where the village stood (the village mod is off with this one).

The cross streets meet the lake road at the AI network's nodes on it (as the village's); four long
streets run along the road. The buildings come from the tested catalog (notes/showroom-results.md),
a few types repeated many times: one sublevel takes ~50 MB of new data and a type costs its data
once however often it stands. The invisible walls S23-S29 by the town (layer10_r18_sl4_collisionwalls)
go. Writes plans/city_r18_vX.txt and .png; stops on any overlap.

    python city_r18.py 1.0
"""
import math
import os
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
VERSION = sys.argv[1] if len(sys.argv) > 1 else "1.0"
GROUND = 281.70
ROADS = "levels/hp2/r18_sl4/layer13_r18_sl4_streamedroadmesh"
STATIC = "levels/hp2/r18_sl4/layer2_r18_sl4_dz1_static"
WALLS = "levels/hp2/r18_sl4/layer10_r18_sl4_collisionwalls"
PART5 = "Levels/HP2/Roads/R18_SL4-Road-0beabc9e-d3a3-4895-a3ed-878acf0a9b1e-Part5"
PART5_AT = np.array([-3763.4, 281.7, 2944.4])
W = "Levels/HP2/WorldAssets/"
REMOVE = {  # the invisible walls by the town (the maintainer: S23, S24 and the ones in the town)
    "S23": "ced4b941-be07-497c-af21-950b7933407c", "S24": "0b362388-e5f6-4301-bb12-02e15813e29a",
    "S25": "93201291-462d-4768-9c2a-e2fb6304d592", "S26": "4517a1b8-743b-42ae-98bc-0fc71a0e7207",
    "S27": "002ddcc6-1d15-4664-a32b-ef3ef3eff1c9", "S29": "cc285cf8-e5f2-4822-bf7d-09e646e90b73"}

O = np.array([-3876.0, 2789.0])
H = math.radians(36.0)
d = np.array([math.sin(H), math.cos(H)])
n = np.array([math.cos(H), -math.sin(H)])
def world(u, v): return O + u * d + v * n
def heading(vec): return math.degrees(math.atan2(vec[0], vec[1]))
def yaw_rot(deg):
    a = math.radians(deg)
    return np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])

# --- Part5, from its triangles ------------------------------------------------------------------
tris = {}
for line in open(os.path.join(DATA, "r18_roads.csv")):
    f = line.rstrip().split(",")
    tris.setdefault(f[0], []).append(list(map(float, f[1:])))
V5 = np.array(tris[PART5.split("/")[-1]]).reshape(-1, 3) - PART5_AT
xz = V5[:, [0, 2]]
_, vec = np.linalg.eigh(np.cov((xz - xz.mean(axis=0)).T))
ax = vec[:, 1] if vec[1, 1] > 0 else -vec[:, 1]
perp = np.array([ax[1], -ax[0]])
a_, b_ = xz @ ax, xz @ perp
L, WID = a_.max() - a_.min(), b_.max() - b_.min()
MID = ax * (a_.max() + a_.min()) / 2 + perp * (b_.max() + b_.min()) / 2
P5_HEADING, HALF = heading(ax), WID / 2

# --- the grid: cross streets on the AI nodes of road 259 -----------------------------------------
sys.path.insert(0, os.path.join(HERE, "..", "tools"))
import airoad
NET = airoad.Net(os.path.join(DATA, "ai", "rn_hp2pc32.bin"))
NODE_AT = {}
for s in NET.segs:
    if s["road"] == 259:
        NODE_AT[s["na"]] = s["P"][0]; NODE_AT[s["nb"]] = s["P"][3]
def node_u(k): p = NODE_AT[k]; return float((np.array([p[0], p[2]]) - O) @ d)
CROSS_U = [node_u(k) for k in (2293, 2290, 2288, 2287)]
# (v1.2, the maintainer: "dust from the tyres, grass on the asphalt, a step at the way in") the
# streets lie 0.3 m over the lake road, over the lake bed's ground and the grass and stones it grows,
# and each cross street starts with a ramp: its first part pitched up from the lake road's asphalt
MAIN_Y = GROUND + 0.02              # the ramps' foot, on the lake road
RAMP_TOP = GROUND + 0.28
LONG_Y = GROUND + 0.32              # the long streets
CROSS_Y = GROUND + 0.35             # the cross streets' flat parts, over the long streets where they cross
LONG_V = [100.0, 175.0, 250.0]      # the first one where the ramps end
TOP_V = 300.0
CROSS_FROM = 7.2

pieces = []                         # (name, (u, v) middle, along, y at its start, y at its end)
def street(name, along, fixed, start, count, y):
    for i in range(count):
        c = start + L / 2 + i * L
        pieces.append((name, (c, fixed) if along == "u" else (fixed, c), along, y, y))
for i, u in enumerate(CROSS_U):
    pieces.append((f"Cross {i + 1} ramp", (u, CROSS_FROM + L / 2), "v", MAIN_Y, RAMP_TOP))
    street(f"Cross {i + 1}", "v", u, CROSS_FROM + L, 2, CROSS_Y)
span = CROSS_U[-1] - CROSS_U[0] + WID
long_from = CROSS_U[0] - HALF - (3 * L - span) / 2
for i, v in enumerate(LONG_V + [TOP_V]):
    street(f"Street {i + 1}", "u", v, long_from, 3, LONG_Y)
def street_rect(p):
    name, (cu, cv), along = p[0], p[1], p[2]
    return (cu - L / 2, cv - HALF, cu + L / 2, cv + HALF) if along == "u" else (cu - HALF, cv - L / 2, cu + HALF, cv + L / 2)

# --- the buildings' boxes (RoadTool buildings / sizes) -------------------------------------------
BOX = {}
for line in open(os.path.join(DATA, "buildings.csv")).read().splitlines()[1:]:
    f = line.split("|")
    BOX[f[0]] = tuple(map(float, f[2:8]))
for line in open(os.path.join(DATA, "boxes.txt"), encoding="utf-8-sig"):
    f = line.strip().split("|")
    if len(f) == 9: BOX[f[0]] = tuple(map(float, f[3:]))
K = {
    "gas": W + "Rural/R25/DZ1/BLDN_P25_GasStation01/BLDN_P25_GasStation01",
    "gasbase": W + "Rural/R25/DZ1/BLDN_P25_GasStation01/BLDN_P25_GasStation01_Base01",
    "gasshed": W + "Rural/R25/DZ1/BLDN_P25_GasStation01/BLDN_P25_GasStation01_Shed",
    "gaspump": W + "Rural/R25/DZ1/BLDN_P25_GasStation01/BLDN_P25_GasStation01_Pump",
    "motel2": W + "Rural/R01/DZ2/BLDN_R01_Motel01/BLDN_R01_Motel01_02",
    "motel3": W + "Rural/R01/DZ2/BLDN_R01_Motel01/BLDN_R01_Motel01_03",
    "storey3": W + "Rural/R02/DZ1/BLDN_02_DH_3StoreyBldg_03/BLDN_02_DH_3StoreyBldg_03",
    "storey4": W + "Rural/R02/DZ1/BLDN_02_DH_3StoreyBldg_04/BLDN_02_DH_3StoreyBldg_04",
    "hill": W + "Rural/R02/DZ2/BLDN_02_DH_HillBldg_01/BLDN_02_DH_HillBldg_01",
    "tower": W + "Rural/R05/DZ2/BLDN_ER05_Eastwood_House_Building_01/BLDN_ER05_Eastwood_House_Building_01",
    "lt5": W + "Rural/R09/DZ1/BLDN_09_LT_House_05/BLDN_09_LT_House_05",
    "lt1": W + "Rural/R09/DZ1/BLDN_09_LT_House_01/BLDN_09_LT_House_01_INT",
    "lt2": W + "Rural/R09/DZ1/BLDN_09_LT_House_02/BLDN_09_LT_House_02_V2",
    "store": W + "Rural/R09/DZ1/BLDN_09_LT_GeneralStore_01/BLDN_09_LT_GeneralStore_01",
    "townC": W + "Jawbreaker/Buildings/BLDN_HouseTownC",
    "townC2": W + "Jawbreaker/Buildings/BLDN_HouseTownC2",
    "houseA": W + "Jawbreaker/Buildings/Bldg_HouseA",
    "resC": W + "Jawbreaker/Buildings/Bldg_ResidentialHouseC",
    "supermarket": W + "Rural/R02/DZ1/BLDN_02_DH_SprMkt_01/BLDN_02_DH_SprMkt_01_Exterior",
    "stall1": W + "Rural/R02/DZ1/MISC_02_DH_MaketTrailer_01/MISC_02_DH_MaketTrailer_01",
    "stall2": W + "Rural/R02/DZ1/MISC_02_DH_MaketTrailer_02/MISC_02_DH_MaketTrailer_02",
}
K.update({   # (v1.3) the modern R09 garages, the beach houses, and the desert's own trees (always loaded: free)
    "garA": W + "Rural/R09/DZ1/BLDN_09_Plot01/BLDN_09_Plot_01_Garage_01_Stucco",
    "garB": W + "Rural/R09/DZ1/BLDN_09_Plot01/BLDN_09_Plot_01_Garage_02_Stucco",
    "beach1": W + "Rural/R02/DZ1/BLDN_DH_BeachHouse_01/BLDN_DH_BeachHouse_01",
    "beach2": W + "Rural/R02/DZ1/BLDN_DH_BeachHouse_02/BLDN_DH_BeachHouse_02",
    "joshua": W + "Common/vegetation/Trees/DZ1/TREE_WO_JoshuaA_DZ1/TREE_WO_JoshuaA_DZ1",
    "cactus": W + "Desert/R17/DZ1/MISC_R17_Cactus_01/MISC_R17_Cactus_01",
})
for k, bp in K.items():
    assert bp in BOX, "no box for " + bp
# (v1.3, the maintainer: "the houses show the street a wall") the side a model shows its road, where
# the game says (data/fronts.txt: the nearest road to each of its placements), degrees from local +z
FRONT = {"gas": 180, "gasshed": 180, "gasbase": 180, "gaspump": 180, "resC": 270}
def dims(kind):
    b = BOX[K[kind]]; w, dz = b[3] - b[0], b[5] - b[2]
    return (dz, w) if FRONT.get(kind, 0) % 180 == 90 else (w, dz)

objects = []
def place(kind, u, v, yaw, y=None, note=""):
    M = yaw_rot(yaw)
    p = world(u, v)
    b = BOX[K[kind]]
    corners = []
    for lx in (b[0], b[3]):
        for lz in (b[2], b[5]):
            w = M @ np.array([lx, 0, lz])
            q = p + np.array([w[0], w[2]]) - O
            corners.append((q @ d, q @ n))
    objects.append((kind, M, (p[0], GROUND - 0.10 if y is None else y, p[1]), corners, note))

def footprint(kind, yaw):
    b = BOX[K[kind]]; M = yaw_rot(yaw); us, vs = [], []
    for lx in (b[0], b[3]):
        for lz in (b[2], b[5]):
            w = M @ np.array([lx, 0, lz]); q = np.array([w[0], w[2]])
            us.append(q @ d); vs.append(q @ n)
    return min(us), max(us), min(vs), max(vs)

def facing(kind, u_mid, v_front, toward, jitter=0.0, note=""):
    """Its front toward a long street: toward +1 = the street at larger v, -1 = at smaller v."""
    yaw = (heading(n) if toward > 0 else heading(-n)) + jitter - FRONT.get(kind, 0)
    u_lo, u_hi, v_lo, v_hi = footprint(kind, yaw)
    place(kind, u_mid - (u_lo + u_hi) / 2, v_front - v_hi if toward > 0 else v_front - v_lo, yaw, note=note)

def facing_u(kind, v_mid, u_front, toward, jitter=0.0, note=""):
    """Its front toward a cross street: toward +1 = the street at larger u, -1 = at smaller u."""
    yaw = (heading(d) if toward > 0 else heading(-d)) + jitter - FRONT.get(kind, 0)
    u_lo, u_hi, v_lo, v_hi = footprint(kind, yaw)
    place(kind, u_front - u_hi if toward > 0 else u_front - u_lo, v_mid - (v_lo + v_hi) / 2, yaw, note=note)

def _pack(a0, a1, front, toward, pool, seed, max_depth, put, gap, setback):
    """Along one side of a block: never the same kind twice running, set back by a few metres
    each (yards), gaps between - not a wall of one house."""
    rnd = random.Random(seed); a = a0; last = None; used = {}
    while True:
        ok = [k for k in pool if dims(k)[1] + setback[0] <= max_depth and used.get(k, 0) < (3 if VERSION >= "1.5" else 2)]
        cands = [k for k in ok if k != last] or ok
        rnd.shuffle(cands)
        fit = [k for k in cands if a + dims(k)[0] <= a1]
        if not fit: break
        kind = fit[0]; w, dep = dims(kind)
        sb = rnd.uniform(setback[0], max(setback[0], min(setback[1], max_depth - dep)))
        put(kind, a + w / 2, front - toward * sb, toward, rnd.uniform(-3.0, 3.0))
        last = kind; used[kind] = used.get(kind, 0) + 1
        a += w + rnd.uniform(*gap)

DENSE = VERSION >= "1.5"                 # (v1.5, the maintainer: "squeeze the buildings, there should be a lot")
def row(u0, u1, v_front, toward, pool, seed, max_depth, gap=(2.5, 6.0) if DENSE else (5.0, 11.0), setback=(0.5, 3.5) if DENSE else (1.0, 6.0)):
    _pack(u0, u1, v_front, toward, pool, seed, max_depth, facing, gap, setback)

def column(v0, v1, u_front, toward, pool, seed, max_depth, gap=(2.5, 6.0) if DENSE else (5.0, 11.0), setback=(0.5, 3.0) if DENSE else (1.0, 5.0)):
    _pack(v0, v1, u_front, toward, pool, seed, max_depth, facing_u, gap, setback)

# the blocks: between the cross streets (u) and the long streets (v), 2.5 m off the kerbs
EDGE = HALF + 2.5
UB = [(CROSS_U[i] + EDGE, CROSS_U[i + 1] - EDGE) for i in range(3)]          # west, middle, east
VB = {"A": (10.5, LONG_V[0] - EDGE), "B": (LONG_V[0] + EDGE, LONG_V[1] - EDGE),
      "C": (LONG_V[1] + EDGE, LONG_V[2] - EDGE), "D": (LONG_V[2] + EDGE, TOP_V - EDGE)}
VILLAS = ["lt1", "lt2", "garA", "garB", "beach1", "beach2", "townC2"]
HOMES = ["townC", "townC2", "beach1", "beach2", "resC", "lt1", "garA"]
MIX = ["townC", "townC2", "beach1", "lt1", "storey4", "hill", "garB", "resC"]
(wu0, wu1), (mu0, mu1), (eu0, eu1) = UB

def round_block(u0, u1, v0, v1, pool, seed, depth=20.0):
    row(u0, u1, v0, -1, pool, seed, depth)
    row(u0, u1, v1, +1, pool, seed + 1, depth)
    half = (u1 - u0) / 2 - 2.0
    column(v0 + depth + 3, v1 - depth - 3, u0, -1, pool, seed + 2, min(half, depth))
    column(v0 + depth + 3, v1 - depth - 3, u1, +1, pool, seed + 3, min(half, depth))

# (v1.8, the maintainer: "fix the ghost house, the church and that odd shed at the start - it is to be
# a rich district") the ghost house was the Eastwood building, the church the hill building, both - and
# the motel - from the regions' DZ2: far-view stand-ins, gone when near, their collision not. Only DZ1
# buildings and Jawbreaker's now; no gas station (the shed), no stalls, no 3-storey blocks: villas
RICH = ["lt1", "lt2", "beach1", "beach2", "garA", "garB", "townC2", "lt1", "beach1"]
GRAND = ["lt5", "lt2", "lt1", "lt2", "beach1"]
# A - by the lake road, the deepest strip: grand villas toward Street 1, smaller ones toward the road
a0, a1 = VB["A"]
for i, (u0, u1) in enumerate(UB):
    row(u0, u1, a1, +1, GRAND, 110 + i, 40.0)
    row(u0, u1, a0, -1, RICH, 120 + i, a1 - a0 - 44.0)
# B - villas built round
b0, b1 = VB["B"]
for i, (u0, u1) in enumerate(UB):
    round_block(u0, u1, b0, b1, RICH, 130 + 10 * i, 23.0)
# C - villas built round, the supermarket in the east block toward Street 2
c0, c1 = VB["C"]
round_block(wu0, wu1, c0, c1, RICH, 160, 23.0)
round_block(mu0, mu1, c0, c1, RICH, 170, 23.0)
facing("supermarket", (eu0 + eu1) / 2, c0, -1)
# D - homes, two rows back to back
e0, e1 = VB["D"]
HOMES = ["townC", "townC2", "beach1", "beach2", "resC", "houseA", "garA"]
for i, (u0, u1) in enumerate(UB):
    mid = (e0 + e1) / 2
    row(u0, u1, e0, -1, HOMES, 50 + i, mid - e0 - 0.8)
    row(u0, u1, e1, +1, HOMES, 60 + i, e1 - mid - 0.8)

# Joshua trees along the streets, on the verge between the kerb and the plots, now and then
def free(r, m=0.3):
    return all(not (r[2] + m <= rect_of(c)[0] or rect_of(c)[2] + m <= r[0] or r[3] + m <= rect_of(c)[1] or rect_of(c)[3] + m <= r[1])
               is False for k, M, pos, c, note in objects)
def rect_of(c): us, vs = [p[0] for p in c], [p[1] for p in c]; return (min(us), min(vs), max(us), max(vs))
trnd = random.Random(7)
def tree_at(u, v):
    kind = "cactus" if trnd.random() < 0.15 else "joshua"
    yaw = trnd.uniform(0, 360)
    u_lo, u_hi, v_lo, v_hi = footprint(kind, yaw)
    r = (u + u_lo, v + v_lo, u + u_hi, v + v_hi)
    for k, M, pos, c, note in objects:
        q = rect_of(c)
        if not (r[2] + 0.3 <= q[0] or q[2] + 0.3 <= r[0] or r[3] + 0.3 <= q[1] or q[3] + 0.3 <= r[1]): return
    place(kind, u, v, yaw, note="tree")
VERGE = HALF + 1.4
for v in LONG_V + [TOP_V]:
    for side in (-1, 1):
        u = CROSS_U[0] + 14
        while u < CROSS_U[-1] - 10:
            if all(abs(u - cu) > 12 for cu in CROSS_U) and trnd.random() < 0.75: tree_at(u, v + side * VERGE)
            u += trnd.uniform(14, 22)
for cu in CROSS_U:
    for side in (-1, 1):
        v = 20.0
        while v < TOP_V - 10:
            if all(abs(v - lv) > 12 for lv in LONG_V + [TOP_V]) and trnd.random() < 0.6: tree_at(cu + side * VERGE, v)
            v += trnd.uniform(16, 26)

# --- checks ------------------------------------------------------------------------------------
def rect_of(c): us, vs = [p[0] for p in c], [p[1] for p in c]; return (min(us), min(vs), max(us), max(vs))
def hit(a, b, m): return not (a[2] + m <= b[0] or b[2] + m <= a[0] or a[3] + m <= b[1] or b[3] + m <= a[1])
problems = []
srects = [street_rect(p) for p in pieces]
for i, (k, M, pos, c, note) in enumerate(objects):
    r = rect_of(c)
    for s in srects:
        if note == "tree": break
        if hit(r, s, 0.5): problems.append(f"{k} at u {r[0]:.0f}..{r[2]:.0f} v {r[1]:.0f}..{r[3]:.0f} on a street")
    if r[1] < 9.0: problems.append(f"{k} at u {r[0]:.0f} v {r[1]:.1f} by the lake road")
    for j in range(i + 1, len(objects)):
        k2, _, _, c2, _ = objects[j]
        if k.startswith("gas") and k2.startswith("gas"): continue
        if "tree" in (note, objects[j][4]): continue
        if hit(r, rect_of(c2), 0.8): problems.append(f"{k} at u {r[0]:.0f}..{r[2]:.0f} v {r[1]:.0f}..{r[3]:.0f} touches {k2}")
if problems:
    print("\n".join(problems[:40])); sys.exit(f"{len(problems)} overlaps - fix the layout")

# --- the plan ----------------------------------------------------------------------------------
lines = [f"# Dust Lake City v{VERSION}: {len(pieces)} street parts, {len(objects)} buildings, {len(REMOVE)} walls out"]
for name, guid in REMOVE.items():
    lines.append(f"remove|{WALLS}|{guid}")
# (v1.2: the wall still blocked in 1.1) their collision is baked: two physics entities in the
# schematic layer hold exactly S23+S24 and S25+S26+S27+S29 - switched off
SCHEMATIC = "levels/hp2/r18_sl4/layer11_r18_sl4_collisionwalls_schematic"
if VERSION >= "1.7":
    # (v1.7: "I crash into the wall again" - along S24, 9 m off the lake road south-east of the town)
    # Enabled=false is a runtime switch: the level still builds the entity. Out of the layer's list,
    # it is never built - the two physics entities that are S23+S24 and S25+S26+S27+S29
    for guid in ("44950233-0c95-4920-85f1-f17f8f55c94d", "2c1d0a53-3bac-4d19-a966-bdf5803cc411"):
        lines.append(f"remove|{SCHEMATIC}|{guid}")
else:
    for asset in ("VectorShapePhysics_f0ae2bb3_Win32", "VectorShapePhysics_e68ba15f_Win32"):
        lines.append(f"disable|{SCHEMATIC}|{asset}")
if VERSION >= "1.9":
    # (v1.9: "you took the airport's flags and barriers" - the counts set to 0 in 1.5 shifted the rest of
    # the group; and the index ranges of 1.6 were not the instances' order: the fence along the lake road
    # stayed, 28 parts from u 77 to 165, and old posts stood on Street 1) the group's drawing is left as
    # it was; its baked collision instances (data/r18_sl4_group_physics.bin, 435 x 64 B from 0x590) that
    # stand where the town is, or by the lake road along it, go 1 km down - by where they are
    import struct
    RES = "levels/hp2/r18_sl4/staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32"
    gp = open(os.path.join(DATA, "r18_sl4_group_physics.bin"), "rb").read()
    moved = []
    for i in range(435):
        t = struct.unpack_from("<3f", gp, 0x590 + 64 * i)
        q = np.array([t[0], t[2]]) - O
        u, v = float(q @ d), float(q @ n)
        if CROSS_U[0] - 20 < u < CROSS_U[-1] + 30 and 5.0 < v < TOP_V + 15: moved.append(i)
    for i in moved:
        lines.append(f"physmove|{RES}|590|64|{i}|{i}|-1000")
    print(f"  the group's collision moved away in the town: {len(moved)} instances {moved}")
for name, (cu, cv), along, y0, y1 in pieces:
    dirv = d if along == "u" else n
    yaw = heading(dirv) - P5_HEADING
    M = yaw_rot(yaw)
    if y1 != y0:                                     # a ramp: pitched about its sideways axis
        th = math.atan2(y1 - y0, L)
        k = np.cross(np.array([dirv[0], 0.0, dirv[1]]), np.array([0.0, 1.0, 0.0])); k /= np.linalg.norm(k)
        Kx = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
        M = (np.eye(3) + math.sin(th) * Kx + (1 - math.cos(th)) * Kx @ Kx) @ M
    c = world(cu, cv); m = M @ np.array([MID[0], 0, MID[1]])
    y = (y0 + y1) / 2
    rot = f"{yaw:.3f}" if y1 == y0 else "R:" + ",".join(f"{x:.6f}" for x in np.concatenate([M[:, 0], M[:, 1], M[:, 2]]))
    lines.append(f"{ROADS}|{PART5}|{c[0] - m[0]:.3f}|{y - m[1]:.3f}|{c[1] - m[2]:.3f}|{rot}")
for k, M, pos, c, note in objects:
    lines.append(f"{STATIC}|{K[k]}|{pos[0]:.3f}|{pos[1]:.3f}|{pos[2]:.3f}|{math.degrees(math.atan2(M[0, 2], M[2, 2])):.3f}")
out = os.path.join(HERE, f"city_r18_v{VERSION}.txt")
open(out, "w").write("\n".join(lines) + "\n")
kinds = {}
for k, *_ in objects: kinds[k] = kinds.get(k, 0) + 1
print(f"{len(pieces)} street parts, {len(objects)} buildings of {len(kinds)} types -> {out}")
print("  " + ", ".join(f"{k} {c}" for k, c in sorted(kinds.items())))

# --- the top view ------------------------------------------------------------------------------
u0, u1, v0, v1, S = -70, 270, -25, 320, 2.6
img = Image.new("RGB", (int((u1 - u0) * S), int((v1 - v0) * S)), (232, 220, 192))
dr = ImageDraw.Draw(img)
try: font = ImageFont.truetype("C:/Windows/Fonts/arialbd.ttf", 12)
except Exception: font = ImageFont.load_default()
def px(u, v): return ((u - u0) * S, (v1 - v) * S)
def uv_of(x, z): q = np.array([x, z]) - O; return q @ d, q @ n
for t in [np.array(tl).reshape(-1, 3, 3) for tl in tris.values()]:
    for tr in t:
        pts = [uv_of(p[0], p[2]) for p in tr]
        if all(u0 - 20 < a < u1 + 20 and v0 - 20 < b < v1 + 20 for a, b in pts):
            dr.polygon([px(a, b) for a, b in pts], fill=(125, 125, 135))
for p in pieces:
    r = street_rect(p)
    dr.polygon([px(r[0], r[1]), px(r[2], r[1]), px(r[2], r[3]), px(r[0], r[3])], fill=(80, 80, 90), outline=(240, 210, 0))
COL = {"tower": (120, 60, 160), "storey3": (180, 80, 60), "storey4": (200, 110, 80), "hill": (190, 100, 120), "lt5": (90, 120, 170),
       "motel2": (60, 150, 150), "motel3": (60, 150, 150), "gas": (220, 60, 60), "gasbase": (150, 150, 150), "gasshed": (220, 60, 60), "gaspump": (220, 60, 60)}
for k, M, pos, c, note in objects:
    order = [c[0], c[1], c[3], c[2]]
    dr.polygon([px(a, b) for a, b in order], fill=COL.get(k, (205, 160, 95)), outline=(0, 0, 0))
    cu, cv = sum(p[0] for p in c) / 4, sum(p[1] for p in c) / 4
    dr.text(px(cu - 6, cv + 3), k, fill=(0, 0, 0), font=font)
dr.text(px(u0 + 3, -10), "lake road  ->  south-east", fill=(255, 255, 255), font=font)
img.save(os.path.join(HERE, f"city_r18_v{VERSION}.png"))
