"""Dust Lake City XL (03.12): the 2.0 town on the R18 dry lake grown into a city to race and be chased through.

    python -I scripts/city_xl.py                       # projects/dust_lake_city_xl.json + mods/_work/city/preview.png
    python -I scripts/city_xl.py --only villas,trees   # some districts (crash bisection), to mods/_work/city/
    python -I scripts/city_xl.py --part 1/2            # half the brought blueprints (roads and free ones always)
    python -I scripts/city_xl.py --strict-bounds       # fail on anything new outside the r18_sl4 bounds polygon

Everything is laid out in the city's own frame: u along the R18 lake road (heading 36, north-east), v away from
it (heading 126, south-east); the origin is Dust Lake City 1.x/2.0's (the lake road's Part7). The plan:

    R18 lake road (v ~0)  --E1..E4 entries-->  Lakeshore Avenue (v ~116)  --J1 "Airfield Leap"--> the desert
                          X1..X4 cross streets --> the Boulevard: twin carriageways, a planted median (v ~230-256)
    the Boulevard's west end --J2 "Trailer Leap"--> the lake bed by the lake road
    districts: Lakeside villas (2.0's town, rich) between the lake road and the avenue and north of the avenue;
               Downtown on both sides of the Boulevard (the tallest DZ1 buildings); Lighthouse Square at the end
               of X2; the trailer park in the west wedge; the airfield's edge at the east end; the Midtown lane

Road parts: only Part5 of R18_SL4's lake road (100 m, proven in 2.0). Its edges bow 0.3 m along it and its two
end cuts are 1.1 degrees apart and off its centre line by 0.25 m: laid end to start, two parts leave a wedge and
a step. So every street is a chain of whole parts, each turned 180 degrees from the last (end cut to end cut,
start to start: the same line), 18 mm apart (the cuts are wavy by up to 8 mm: turned, they would overlap).
Streets never overlap: a side street stops 3 cm short of the through street's edge, turned to lie parallel to
it; side streets on both sides make a crossroads. The through streets a cross street joins run in step (their
parts turned alike over the same u), so the cross streets' far ends all meet the Boulevard alike.

Data: data/editor/*.json, data/game/terrain_2m.u16, data/game/r18_roads.csv, data/r18_all.csv,
data/road_refs.txt, data/game/r18_sl4_group_physics.bin and Dust Lake City 2.0 from git (BASE_REV).
"""
import argparse
import csv
import json
import math
import os
import random
import struct
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
WORK = os.path.join(ROOT, "mods", "_work", "city")
OUT = os.path.join(ROOT, "projects", "dust_lake_city_xl.json")
BASE_REV = "209c0f4"                    # the commit that holds Dust Lake City 2.0 (projects/dust_lake_city.json)
BASE_FILE = "projects/dust_lake_city.json"

NAME, VERSION = "TurboRivals Dust Lake City XL", "0.1"
AREA = "r18_sl4"
LAYERS = {"roads": "levels/hp2/r18_sl4/layer13_r18_sl4_streamedroadmesh",
          "static": "levels/hp2/r18_sl4/layer2_r18_sl4_dz1_static"}
PART5 = "Levels/HP2/Roads/R18_SL4-Road-0beabc9e-d3a3-4895-a3ed-878acf0a9b1e-Part5"
PHYS_RES = "levels/hp2/r18_sl4/staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32"

# --- the frame (Dust Lake City 1.x's: the lake road's Part7, its heading) ---------------------------------
ORIGIN = np.array([-3876.0, 2789.0])
HEAD = 36.0
DU = np.array([math.sin(math.radians(HEAD)), math.cos(math.radians(HEAD))])     # +u in world (x, z)
DV = np.array([math.cos(math.radians(HEAD)), -math.sin(math.radians(HEAD))])    # +v in world (x, z)
H_U, H_V = HEAD, HEAD + 90.0                                                    # their headings

# --- the numbers the layout keeps (03.12) -------------------------------------------------------------------
LIFT = 0.10             # a road's surface over the ground (the editor's default)
ROAD_TOL = 0.30         # the ground under a street part within this of (its surface - LIFT), at every vertex
BUTT_GAP = 0.03         # a side street stops this short of the through street's edge
BUTT_STEP = 0.025       # its crown this much over the through street's edge (its own edges as much under it)
JOINT_GAP = 0.018       # chained parts this far apart: the cuts are wavy by 5.4 mm (start) and 8.3 mm (end)
BUILD_FLAT = 0.50       # the ground's range under a building's footprint
SINK = 0.20             # a building sits this far under the lowest ground of its footprint
ROAD_MARGIN = 2.0       # buildings this far from any asphalt (ours or the game's)
BLD_MARGIN = 0.5        # buildings this far from each other
TREE_TRUNK = 1.0        # a tree's trunk: this half width kept off corridors, buildings and other trunks
TREE_ROAD = 2.5         # and this far from asphalt (its whole crown off it too)
POST_ON_ROAD = 0.5      # no group member's mesh within this of our asphalt (2.0 moved collision, not drawing)
POST_PHYS = 3.0         # collision instances this close to anything new go 1 km down (physmove, as 2.0 did)
MEDIAN = 9.0            # the Boulevard's planted median: a Joshua tree (3.9 x 5.1 m) with room to spare
LIP_J1, LIP_J2 = 2.6, 2.6   # the jumps' lips over their start (m): 1.5 degrees over a 100 m part
OBJ_RADIUS_MAX = 15.0   # game objects bigger than this (lots, cables) are not obstacles on the ground

# Group members whose collision 2.0 moved away (1.9: "you took the airport's flags and barriers" - their drawing
# stays): the bounds fence at v ~94-107 and the fence along the lake road (u 77-165). Their meshes still stand.
MOVED_2_0 = {9, 11, 45, 46, 228, 232, 233, 237, 240, 246, 247, 253, 380, 390, 427, 428} | set(range(258, 281))

# --- where the streets go -------------------------------------------------------------------------------------
# Mouths (u of a side street's middle) sit where the through streets' edges are straight (Part5's edges bow
# 0.3 m and climb steeply over the 20 m by an end cut; by a start-to-start joint they are flat), and entries
# off the lake road where nothing of the game's is drawn on their way (the fences above, post 232 at u 237).
AVE_U0, AVE_N = -48.0, 3      # Lakeshore Avenue: from 2.0's west end, three parts (to u 252)
BLVD_U0, BLVD_N = -148.0, 4   # the Boulevard: from the bounds' west tip, four parts (to u 252)
ENTRIES = {"E1": -5.0, "E2": 52.0, "E3": 177.0, "E4": 224.0}
CROSS = {"X1": -5.0, "X2": 52.0, "X3": 127.0, "X4": 224.0}
J2_U = -138.0                 # the Trailer Leap: off the Boulevard's south side, by its west end
TRAILER_U = -73.0             # Trailer Row
MIDTOWN_LANE = (158.0, 170.0)  # v: the Midtown lane, dirt, through the blocks between the cross streets

DISTRICTS = ["roads", "villas", "downtown", "square", "trailers", "airfield", "trees"]


# ============================================================================== data
def uv(x, z):
    q = np.stack([np.asarray(x, float) - ORIGIN[0], np.asarray(z, float) - ORIGIN[1]], -1)
    return q @ DU, q @ DV


def world(u, v):
    u, v = np.asarray(u, float), np.asarray(v, float)
    return ORIGIN[0] + u * DU[0] + v * DV[0], ORIGIN[1] + u * DU[1] + v * DV[1]


def xyz(u, v, y):
    x, z = world(u, v)
    return np.array([float(x), float(y), float(z)])


def hdg(dx, dz):
    return math.degrees(math.atan2(dx, dz))


def norm180(a):
    return (a + 180.0) % 360.0 - 180.0


def basis(yaw):
    """Columns right, up, forward (the editor's and RoadTool's convention)."""
    a = math.radians(yaw)
    return np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])


def matrix(o):
    if o.get("rot"):
        return np.array(o["rot"], float).reshape(3, 3).T
    return basis(o.get("yaw", 0.0))


def short(bp_):
    return bp_.rsplit("/", 1)[-1]


class Data:
    def __init__(self):
        with open(os.path.join(DATA, "editor", "catalog.json"), encoding="utf-8") as f:
            self.cat = {c["name"]: c for c in json.load(f)}
        self.by_short = {}
        for c in self.cat.values():
            self.by_short.setdefault(short(c["name"]), c["name"])
        self.terrain = np.memmap(os.path.join(DATA, "game", "terrain_2m.u16"), dtype="<u2", mode="r", shape=(8192, 8192))
        with open(os.path.join(DATA, "editor", "areas.json"), encoding="utf-8") as f:
            self.areas = json.load(f)
        tris, names = [], []
        with open(os.path.join(DATA, "game", "r18_roads.csv")) as f:
            for line in f:
                p = line.rstrip().split(",")
                tris.append(list(map(float, p[1:])))
                names.append(p[0])
        self.road_tris = np.array(tris).reshape(-1, 3, 3)
        self.road_names = np.array(names)
        self.refs = {}
        with open(os.path.join(DATA, "road_refs.txt"), encoding="utf-8-sig") as f:
            for line in f:
                p = line.strip().split("|")
                if len(p) >= 3:
                    self.refs[p[1]] = np.array(list(map(float, p[2].split(","))))
        with open(os.path.join(DATA, "r18_all.csv"), encoding="utf-8") as f:
            self.objs = list(csv.DictReader(f))
        # what the static layer already holds (in its bundle): free to place again, nothing brought
        self.local = {r["name"] for r in self.objs if r["layer"] == short(LAYERS["static"])}
        b = open(os.path.join(DATA, "game", "r18_sl4_group_physics.bin"), "rb").read()
        self.group = [struct.unpack_from("<3f", b, 0x590 + 64 * i) for i in range(435)]
        self.parts = {}

    def height(self, x, z):
        """The ground, bilinear on the 2 m grid (row r: z = -8192 + 2r, column c: x = -8192 + 2c)."""
        c = (np.asarray(x, float) + 8192) / 2
        r = (np.asarray(z, float) + 8192) / 2
        c0, r0 = np.floor(c).astype(int), np.floor(r).astype(int)
        fc, fr = c - c0, r - r0
        T = self.terrain
        h = (T[r0, c0] * (1 - fc) + T[r0, c0 + 1] * fc) * (1 - fr) + (T[r0 + 1, c0] * (1 - fc) + T[r0 + 1, c0 + 1] * fc) * fr
        return h / 32.0

    def ground_uv(self, u, v):
        x, z = world(u, v)
        return self.height(x, z)

    def part(self, bp_):
        if bp_ not in self.parts:
            self.parts[bp_] = Part(self, bp_)
        return self.parts[bp_]

    def bounds_polygon(self):
        """r18_sl4's bounds: the outline round the dry lake (the one holding 2.0's town)."""
        a = next(a for a in self.areas if a["area"] == AREA)
        for s in a["oobShapes"]:
            p = np.array(s["p"]).reshape(-1, 2)
            if inside_poly(np.array([[-3770.0, 2580.0]]), p)[0]:
                return p
        raise RuntimeError("no bounds polygon round the lake bed")


def bp(name):
    full = DATA_.by_short.get(name)
    if not full:
        raise KeyError(name)
    return full


def inside_poly(pts, poly):
    pts = np.atleast_2d(pts)
    x, z = pts[:, 0], pts[:, 1]
    c = np.zeros(len(pts), bool)
    for i in range(len(poly)):
        x1, z1 = poly[i]
        x2, z2 = poly[(i + 1) % len(poly)]
        if z1 == z2:
            continue
        c ^= ((z1 > z) != (z2 > z)) & (x < x1 + (z - z1) * (x2 - x1) / (z2 - z1))
    return c


# ============================================================================== road parts
class Part:
    """A road part's mesh in its own frame and the middles of its end cuts (S*, E*), the points parts are
    chained by. From the game's own placement of it (r18_roads.csv minus road_refs.txt)."""

    def __init__(self, data, bp_):
        tris = data.road_tris[data.road_names == short(bp_)]
        if not len(tris):
            raise RuntimeError(f"no mesh for {bp_}")
        self.bp = bp_
        self.tris = tris - data.refs[bp_]
        V = self.tris.reshape(-1, 3)
        e = np.array(data.cat[bp_]["ends"], float)
        a = np.array([e[3] - e[0], e[5] - e[2]])
        a /= np.linalg.norm(a)
        p = np.array([a[1], -a[0]])
        s = (V[:, 0] - e[0]) * a[0] + (V[:, 2] - e[2]) * a[1]
        l = (V[:, 0] - e[0]) * p[0] + (V[:, 2] - e[2]) * p[1]
        self.crown = float(V[:, 1].max())
        self.edge_drop = self.crown - float(V[np.argmax(np.abs(l)), 1])      # the camber: crown to edge
        self.cuts = {}
        for key, sel in (("S", s <= s.min() + 0.6), ("E", s >= s.max() - 0.6)):
            idx = np.flatnonzero(sel)
            i, j = idx[np.argmin(l[sel])], idx[np.argmax(l[sel])]
            self.cuts[key] = np.array([[V[i, 0], V[i, 2]], [V[j, 0], V[j, 2]]])
        self.mid = {k: c.mean(0) for k, c in self.cuts.items()}
        self.length = float(np.linalg.norm(self.mid["E"] - self.mid["S"]))


def place(part, P, heading, reverse=False, pitch=0.0):
    """A part with the middle of its incoming cut at P (x, crown y, z), its chord along heading, pitched up by
    pitch degrees. Returns the object, the outgoing cut's middle and (in, out) cut names."""
    a, b = ("E", "S") if reverse else ("S", "E")
    I, Q = part.mid[a], part.mid[b]
    c = Q - I
    yaw = norm180(heading - hdg(c[0], c[1]))
    M = basis(yaw)
    if pitch:
        th, ph = math.radians(heading), math.radians(pitch)
        k = np.array([-math.cos(th), 0.0, math.sin(th)])               # cross(forward, up): forward tips up
        K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
        M = (np.eye(3) + math.sin(ph) * K + (1 - math.cos(ph)) * K @ K) @ M
    pos = np.asarray(P, float) - M @ np.array([I[0], part.crown, I[1]])
    o = {"bp": part.bp, "x": round(float(pos[0]), 4), "y": round(float(pos[1]), 4), "z": round(float(pos[2]), 4),
         "yaw": round(float(yaw), 4), "layer": "roads"}
    if pitch:
        o["rot"] = [round(float(v), 7) for v in np.concatenate([M[:, 0], M[:, 1], M[:, 2]])]
    out = pos + M @ np.array([Q[0], part.crown, Q[1]])
    return o, out, (a, b)


def road_geom(data, o):
    """A placed part's world triangles and its two cuts' corners (world x, y, z)."""
    part = data.part(o["bp"])
    M = matrix(o)
    pos = np.array([o["x"], o["y"], o["z"]])
    T = part.tris @ M.T + pos
    cuts = {k: np.array([pos + M @ np.array([q[0], part.crown, q[1]]) for q in c]) for k, c in part.cuts.items()}
    return T, cuts


def cut_uv(data, o, key):
    """A placed part's cut corners in (u, v)."""
    part = data.part(o["bp"])
    M = matrix(o)
    pos = np.array([o["x"], o["y"], o["z"]])
    w = np.array([pos + M @ np.array([q[0], part.crown, q[1]]) for q in part.cuts[key]])
    u, v = uv(w[:, 0], w[:, 2])
    return np.stack([u, v], 1)


# ============================================================================== geometry
def rect_uv(data, bp_, x, z, yaw, grow=0.0):
    """A blueprint's rotated catalog box as 4 (u, v) corners, grown by grow on every side."""
    b = data.cat[bp_]["box"]
    a = math.radians(yaw)
    r, f = np.array([math.cos(a), -math.sin(a)]), np.array([math.sin(a), math.cos(a)])
    pts = []
    for lx, lz in ((b[0] - grow, b[2] - grow), (b[3] + grow, b[2] - grow), (b[3] + grow, b[5] + grow), (b[0] - grow, b[5] + grow)):
        pts.append(uv(x + r[0] * lx + f[0] * lz, z + r[1] * lx + f[1] * lz))
    return np.array(pts, float)


def sat(A, B):
    """Two convex polygons (k, 2) overlap?"""
    for P in (A, B):
        for i in range(len(P)):
            e = P[(i + 1) % len(P)] - P[i]
            ax = np.array([-e[1], e[0]])
            if not ax.any():
                continue
            pa, pb = A @ ax, B @ ax
            tol = 1e-3 * math.hypot(*ax)          # touching within 1 mm is apart: stored positions are rounded
            if pa.max() <= pb.min() + tol or pb.max() <= pa.min() + tol:
                return False
    return True


def box(u0, u1, v0, v1):
    return np.array([[u0, v0], [u1, v0], [u1, v1], [u0, v1]], float)


def seg_dist(p, a, b):
    e = b - a
    t = np.clip(np.dot(p - a, e) / max(np.dot(e, e), 1e-12), 0, 1)
    return float(np.linalg.norm(p - (a + t * e)))


def point_poly_dist(p, P):
    """Distance from a point to a convex polygon (0 inside)."""
    n = len(P)
    s = [(P[(i + 1) % n][0] - P[i][0]) * (p[1] - P[i][1]) - (P[(i + 1) % n][1] - P[i][1]) * (p[0] - P[i][0]) for i in range(n)]
    if all(x >= 0 for x in s) or all(x <= 0 for x in s):
        return 0.0
    return min(seg_dist(p, P[i], P[(i + 1) % n]) for i in range(n))


def tri_cover(tris, U, V):
    """Which of the points (U, V) lie strictly inside any of the (n, 3, 2) triangles."""
    out = np.zeros(U.shape, bool)
    for (ax, az), (bx, bz), (cx, cz) in tris:
        d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
        if abs(d) < 1e-12:
            continue
        l1 = ((bz - cz) * (U - cx) + (cx - bx) * (V - cz)) / d
        l2 = ((cz - az) * (U - cx) + (ax - cx) * (V - cz)) / d
        out |= (l1 > 1e-9) & (l2 > 1e-9) & (1 - l1 - l2 > 1e-9)
    return out


def tris_uv(T):
    u, v = uv(T[..., 0], T[..., 2])
    return np.stack([u, v], -1)


def edge_v(tris2, us, side):
    """The asphalt's outermost v over each u (side +1: the greatest v, -1: the least) - from the triangles."""
    best = np.full(len(us), -1e18 if side > 0 else 1e18)
    for t in tris2:
        for i in range(3):
            (u1, v1), (u2, v2) = t[i], t[(i + 1) % 3]
            lo, hi = min(u1, u2), max(u1, u2)
            if hi - lo < 1e-9:
                continue
            m = (us >= lo) & (us <= hi)
            if not m.any():
                continue
            vv = v1 + (us[m] - u1) * (v2 - v1) / (u2 - u1)
            best[m] = np.maximum(best[m], vv) if side > 0 else np.minimum(best[m], vv)
    return best


def edge_gap(pts, ev, sign):
    """A cut's distance from a through street's edge at each sample, leaving out samples where the edge jumps off
    its line (in a joint's 18 mm gap the nearest asphalt is the next part's cut, across the street)."""
    ok = np.abs(ev - np.median(ev)) < 0.5
    return ((pts[:, 1] - ev) * sign)[ok]


def near_tris(t, u0, u1, v0, v1):
    return t[(t[..., 0].max(1) >= u0) & (t[..., 0].min(1) <= u1) & (t[..., 1].max(1) >= v0) & (t[..., 1].min(1) <= v1)]


# ============================================================================== the city
class City:
    def __init__(self, data, base):
        self.data = data
        self.base = base
        self.objects = []        # project objects, each with a "tag" (its district)
        self.meta = []           # per object: kind road/building/tree and its shapes
        self.joins = []          # (a, b): object a's out cut on object b's in cut
        self.butts = []          # (side street object, its cut key, the through street, the side's name)
        self.streets = {}        # name -> [object indices]
        self.corridors = []      # (name, polygon in uv): kept free of buildings and trees
        self.zones = {}          # district -> [boxes in uv]
        self.dropped = []        # (2.0 object, why)
        self.notes = []
        self.turns = {}          # far -> (angle left, turn): a side street's turn off square to its edge
        self.tilt = 0.0          # the through streets' heading off the lake road's (H_U), degrees
        u, v = uv(*data.bounds_polygon().T)
        self.poly = np.stack([u, v], 1)
        self.game_uv = tris_uv(data.road_tris)
        gu = self.game_uv.mean(1)
        self.game_near = self.game_uv[(gu[:, 0] > -320) & (gu[:, 0] < 620) & (gu[:, 1] > -80) & (gu[:, 1] < 400)]
        self.proven = self._proven_zone()
        self._obstacles()

    # --- zones --------------------------------------------------------------------------------------------
    def _proven_zone(self):
        """The ground Dust Lake City 2.0 stood on (its streets' and buildings' extent): driven in game, so the
        city may use it though the bounds polygon leaves most of it out (03.12)."""
        q = []
        for o in self.base["objects"]:
            if o["layer"] == "roads":
                q.append(tris_uv(road_geom(self.data, o)[0]).reshape(-1, 2))
            else:
                q.append(rect_uv(self.data, o["bp"], o["x"], o["z"], o.get("yaw", 0.0)))
        q = np.concatenate(q)
        return (q[:, 0].min(), q[:, 0].max(), q[:, 1].min(), q[:, 1].max())

    def in_zone(self, pts):
        """Each (u, v) point: 2 inside the bounds polygon, 1 only on 2.0's proven ground, 0 outside both."""
        pts = np.atleast_2d(pts)
        a = inside_poly(pts, self.poly)
        u0, u1, v0, v1 = self.proven
        b = (pts[:, 0] >= u0) & (pts[:, 0] <= u1) & (pts[:, 1] >= v0) & (pts[:, 1] <= v1)
        return np.where(a, 2, np.where(b, 1, 0))

    def _obstacles(self):
        """What of the game's stands on the ground near the city: objects (u, v, r, name) and the r18_sl4
        group's baked collision instances (index, u, v, already moved by 2.0)."""
        self.obst = []
        skip_layers = ("_vfx", "lightning", "streamedroadmesh", "lightprobes", "livingworld")
        for r in self.data.objs:
            n = r["name"].lower()
            if any(s in r["layer"].lower() for s in skip_layers) or r["kind"] == "ref" and n.startswith("levels/hp2/r18"):
                continue
            if any(s in n for s in ("/cables/", "decal", "dirtway", "terrainproxy", "wtr_water", "lot_r18")):
                continue
            u, v = uv(float(r["x"]), float(r["z"]))
            if not (-320 < u < 620 and -80 < v < 400):
                continue
            try:
                rad = 0.5 * max(float(r["sizeX"] or 0), float(r["sizeZ"] or 0))
            except ValueError:
                rad = 2.0
            if rad <= OBJ_RADIUS_MAX:
                self.obst.append((float(u), float(v), max(rad, 1.0), short(r["name"])))
        self.posts = []
        for i, (x, y, z) in enumerate(self.data.group):
            u, v = uv(x, z)
            if -320 < u < 620 and -80 < v < 400:
                self.posts.append((i, float(u), float(v), i in MOVED_2_0))
        removed = {l.split("|")[2] for l in self.base.get("extra", []) if l.startswith("remove|")}
        self.walls = []
        for a in self.data.areas:
            for w_ in a["walls"]:
                if w_["guid"] in removed:
                    continue
                p = np.array(w_["p"]).reshape(-1, 2)
                u, v = uv(p[:, 0], p[:, 1])
                if u.max() > -320 and u.min() < 620 and v.max() > -80 and v.min() < 400:
                    self.walls.append((a["area"], w_["guid"], np.stack([u, v], 1)))

    # --- roads --------------------------------------------------------------------------------------------
    def add_road(self, o, street, tag="roads", jump=None, ends=("S", "E"), pitch=0.0):
        o = dict(o, tag=tag)
        self.objects.append(o)
        T, cuts = road_geom(self.data, o)
        t2 = tris_uv(T)
        q = t2.reshape(-1, 2)
        self.meta.append({"kind": "road", "street": street, "tris": t2, "T": T, "cuts": cuts, "in": ends[0], "out": ends[1],
                          "pitch": pitch, "jump": jump,
                          "aabb": (q[:, 0].min(), q[:, 0].max(), q[:, 1].min(), q[:, 1].max())})
        self.streets.setdefault(street, []).append(len(self.objects) - 1)
        return len(self.objects) - 1

    def chain(self, name, P, heading, n, first_reverse=False):
        """n Part5 from P (the first in cut's middle, crown height) toward heading, each turned from the last."""
        part = self.data.part(PART5)
        rev, idx, cur = first_reverse, [], np.asarray(P, float)
        step = np.array([math.sin(math.radians(heading)), 0.0, math.cos(math.radians(heading))]) * JOINT_GAP
        for k in range(n):
            o, cur, ends = place(part, cur, heading, rev)
            i = self.add_road(o, name, ends=ends)
            if idx:
                self.joins.append((idx[-1], i))
            idx.append(i)
            cur = cur + step
            rev = not rev
        return idx

    def drop_street(self, name):
        for i in sorted(self.streets.pop(name), reverse=True):
            del self.objects[i]
            del self.meta[i]
            self.joins = [(a - (a > i), b - (b > i)) for a, b in self.joins if a != i and b != i]
            self.butts = [(x[0] - (x[0] > i),) + tuple(x[1:]) for x in self.butts if x[0] != i]
            for k, v in self.streets.items():
                self.streets[k] = [j - (j > i) for j in v]

    def street_tris(self, name):
        return np.concatenate([self.meta[i]["tris"] for i in self.streets[name]])

    def street_box(self, name, grow=0.0):
        q = self.street_tris(name).reshape(-1, 2)
        return q[:, 0].min() - grow, q[:, 0].max() + grow, q[:, 1].min() - grow, q[:, 1].max() + grow

    def street_crown(self, name):
        return max(float(self.meta[i]["T"][..., 1].max()) for i in self.streets[name])

    def edge_line(self, name, u_c, side, half=7.6):
        """The through street's edge facing a mouth at u_c (side +1: its +v edge): v = a + k (u - u_c)."""
        us = np.linspace(u_c - half, u_c + half, 31)
        ev = edge_v(near_tris(self.street_tris(name), u_c - half - 1, u_c + half + 1, -1e9, 1e9), us, side)
        k, a = np.polyfit(us - u_c, ev, 1)
        return float(a), float(k)

    def side(self, name, through, u_c, sign, y_in, y_out=None, far=False, jump=None):
        """One Part5 off a through street's edge at u_c, toward +v (sign +1) or -v: its start cut parallel to the
        edge and BUTT_GAP off it. far: its other end butts a street too - Part5's cuts are 1.1 degrees apart,
        so the difference is split between the two ends. y_in, y_out: its crown at each end (pitched between)."""
        d = self.data
        part = d.part(PART5)
        a, k = self.edge_line(through, u_c, sign)
        edge_dir = np.array([1.0, k]) / math.hypot(1.0, k)                         # the edge, in uv
        nrm = np.array([-edge_dir[1], edge_dir[0]]) * sign                         # away from the through street
        w = DU * nrm[0] + DV * nrm[1]
        base = hdg(w[0], w[1])
        pitch = math.degrees(math.asin(((y_out if y_out is not None else y_in) - y_in) / part.length))
        best = self.turns.get(far)
        for dlt in ([] if best else np.arange(-1.6, 1.6001, 0.01)):
            o, _, ends = place(part, xyz(u_c, a, y_in), base + dlt, False, pitch)
            angs = []
            for key in ((ends[0], ends[1]) if far else (ends[0],)):
                e = cut_uv(d, o, key)
                e = e[1] - e[0]
                ang = abs(math.degrees(math.atan2(e[0] * edge_dir[1] - e[1] * edge_dir[0], e @ edge_dir))) % 180
                angs.append(min(ang, 180 - ang))
            if best is None or max(angs) < best[0] - 1e-9:
                best = (max(angs), dlt)
        self.turns[far] = best
        heading = base + best[1]
        hd = np.array([math.sin(math.radians(heading)), 0.0, math.cos(math.radians(heading))])
        along_v = abs(float(hd[[0, 2]] @ DV))            # how much v one metre along the heading moves the cut
        P = xyz(u_c, a, y_in)
        for _ in range(4):                    # slide it along its heading until its nearest corner is BUTT_GAP off
            o, out, ends = place(part, P, heading, False, pitch)
            pts = np.linspace(*cut_uv(d, o, ends[0]), 21)
            ev = edge_v(near_tris(self.street_tris(through), pts[:, 0].min() - 1, pts[:, 0].max() + 1, -1e9, 1e9), pts[:, 0], sign)
            gap = float(edge_gap(pts, ev, sign).min())
            P = P + hd * (BUTT_GAP - gap) / along_v
        o, out, ends = place(part, P, heading, False, pitch)
        i = self.add_road(o, name, jump=jump, ends=ends, pitch=pitch)
        self.butts.append((i, "in", through, name))
        self.notes.append(f"turn {name}: {best[1]:+.2f} deg off square to its edge, cuts within {best[0]:.2f} deg of the edge")
        return i

    def corridor(self, name, poly):
        self.corridors.append((name, np.asarray(poly, float)))

    def zone_of(self, pt):
        for k, boxes in self.zones.items():
            for b in boxes:
                if b[0][0] <= pt[0] <= b[1][0] and b[0][1] <= pt[1] <= b[2][1]:
                    return k
        return None

    # --- the checks a building or tree must pass ------------------------------------------------------------
    def ground(self, rect):
        u0, u1, v0, v1 = rect[:, 0].min(), rect[:, 0].max(), rect[:, 1].min(), rect[:, 1].max()
        uu, vv = np.meshgrid(np.linspace(u0, u1, max(2, int((u1 - u0) / 2) + 2)), np.linspace(v0, v1, max(2, int((v1 - v0) / 2) + 2)))
        h = self.data.ground_uv(uu.ravel(), vv.ravel())
        return float(h.min()), float(h.max())

    def problems(self, bp_, x, z, yaw, tree=False, skip=None, first=True, source="xl"):
        """Why a blueprint cannot stand here (an empty list: it can). first: stop at the first cheap reason.
        Buildings keep BLD_MARGIN from each other, a tree's crown stays off walls, trunks off trunks; 2.0's own
        objects are not checked against each other (its plots stand a garage against its house)."""
        why = []
        rect = rect_uv(self.data, bp_, x, z, yaw)
        c = np.array(uv(x, z), float)
        if (self.in_zone(rect) == 0).any():
            why.append("outside the bounds and 2.0's ground")
        lo, hi = self.ground(rect)
        if hi - lo > BUILD_FLAT:
            why.append(f"ground not flat ({hi - lo:.2f} m)")
        trunk = box(c[0] - TREE_TRUNK, c[0] + TREE_TRUNK, c[1] - TREE_TRUNK, c[1] + TREE_TRUNK)
        shapes = [rect, box(c[0] - TREE_ROAD, c[0] + TREE_ROAD, c[1] - TREE_ROAD, c[1] + TREE_ROAD)] if tree \
            else [rect_uv(self.data, bp_, x, z, yaw, ROAD_MARGIN)]
        if any(self._hits_roads(s) for s in shapes):
            why.append("on or within the margin of a road")
        if why and first:
            return why, lo
        grown = rect_uv(self.data, bp_, x, z, yaw, BLD_MARGIN)
        for k, m in enumerate(self.meta):
            if k == skip or m["kind"] == "road" or abs(m["c"][0] - c[0]) > 90 or abs(m["c"][1] - c[1]) > 90:
                continue
            if source == "2.0" and m["source"] == "2.0":
                continue
            if tree and m["kind"] == "tree":
                hit = sat(trunk, m["trunk"])
            elif tree or m["kind"] == "tree":
                hit = sat(rect, m["rect"])
            else:                             # both ways: a box grown on its own axes is not the other's grown
                hit = sat(grown, m["rect"]) or sat(rect, m["grown"])
            if hit:
                why.append(f"touches {short(self.objects[k]['bp'])}")
                break
        for name, poly in self.corridors:
            if sat(trunk if tree else rect, poly):
                why.append(f"in {name}")
                break
        for (ou, ov, r, what) in self.obst:
            if abs(ou - c[0]) < 90 and abs(ov - c[1]) < 90 and point_poly_dist(np.array([ou, ov]), rect) < r:
                why.append(f"on the game's {what}")
                break
        for (i, pu, pv, moved) in self.posts:
            if abs(pu - c[0]) < 90 and abs(pv - c[1]) < 90 and point_poly_dist(np.array([pu, pv]), rect) < 2.0:
                why.append(f"on group instance {i}")
                break
        for area, guid, wp in self.walls:
            if any(sat(rect, np.array([a_, b_, b_ + 1e-3])) for a_, b_ in zip(wp, np.roll(wp, -1, 0))):
                why.append(f"on a wall of {area}")
                break
        return why, lo

    def _hits_roads(self, shape):
        u0, u1, v0, v1 = shape[:, 0].min(), shape[:, 0].max(), shape[:, 1].min(), shape[:, 1].max()
        for m in self.meta:
            if m["kind"] != "road":
                continue
            a = m["aabb"]
            if a[1] < u0 or a[0] > u1 or a[3] < v0 or a[2] > v1:
                continue
            if any(sat(shape, t) for t in near_tris(m["tris"], u0, u1, v0, v1)):
                return True
        return any(sat(shape, t) for t in near_tris(self.game_near, u0, u1, v0, v1))

    def add_static(self, bp_, x, z, yaw, tag, tree=False, check=True, source="xl"):
        """Places a building or a tree if it can stand there; returns its index or None."""
        if check:
            why, lo = self.problems(bp_, x, z, yaw, tree)
            if why:
                return None
        else:
            lo = self.ground(rect_uv(self.data, bp_, x, z, yaw))[0]
        o = {"bp": bp_, "x": round(float(x), 3), "y": round(float(lo - SINK), 3), "z": round(float(z), 3),
             "yaw": round(float(norm180(yaw)), 3), "layer": "static", "tag": tag}
        self.objects.append(o)
        c = np.array(uv(x, z), float)
        self.meta.append({"kind": "tree" if tree else "building", "rect": rect_uv(self.data, bp_, x, z, yaw), "source": source,
                          "grown": rect_uv(self.data, bp_, x, z, yaw, BLD_MARGIN),
                          "c": c, "trunk": box(c[0] - TREE_TRUNK, c[0] + TREE_TRUNK, c[1] - TREE_TRUNK, c[1] + TREE_TRUNK)})
        return len(self.objects) - 1

    # --- placing along a street --------------------------------------------------------------------------
    def frontage(self, tag, pool, along, kerb, side, a0, a1, rng, depth=40.0, setback=(2.5, 4.0), gap=(3.0, 8.0),
                 jitter=3.0, max_each=4, tall_first=False):
        """Buildings in a row along a street (along "u": a street running along u with its kerb at v = kerb;
        side +1: the row on its +v side), each facing it, never the same kind twice running. Blueprints with no
        known front are tried in all four quarter turns (the one with its long side to the street first)."""
        if along == "u":
            toward = H_V + 180 if side > 0 else H_V
        else:
            toward = H_U + 180 if side > 0 else H_U
        a, last, used, placed = a0, None, {}, []
        while a < a1:
            kinds = [k for k in pool if used.get(k, 0) < max_each]
            rng.shuffle(kinds)
            if tall_first:
                kinds.sort(key=lambda k: (k == last, used.get(k, 0), -self.data.cat[k]["box"][4]))
            else:
                kinds.sort(key=lambda k: k == last)
            done = False
            for k in kinds:
                front = self.data.cat[k].get("front")
                turns = [0.0] if front is not None else [0.0, 90.0, 180.0, 270.0]
                opts = []
                for t in turns:
                    yaw = norm180(toward - (front or 0.0) + t + rng.uniform(-jitter, jitter))
                    r = rect_uv(self.data, k, ORIGIN[0], ORIGIN[1], yaw)
                    eu0, eu1, ev0, ev1 = r[:, 0].min(), r[:, 0].max(), r[:, 1].min(), r[:, 1].max()
                    w, d0, d1, c0 = (eu1 - eu0, ev0, ev1, eu0) if along == "u" else (ev1 - ev0, eu0, eu1, ev0)
                    if d1 - d0 <= depth and a + w <= a1:
                        opts.append(((d1 - d0) - w if front is None else 0.0, yaw, w, d0, d1, c0))
                opts.sort(key=lambda o_: o_[0])
                for _, yaw, w, d0, d1, c0 in opts:
                    sb = rng.uniform(*setback)
                    along_c = a - c0
                    depth_c = kerb + sb - d0 if side > 0 else kerb - sb - d1
                    u_, v_ = (along_c, depth_c) if along == "u" else (depth_c, along_c)
                    x, z = world(u_, v_)
                    if self.add_static(k, float(x), float(z), yaw, tag) is not None:
                        placed.append(len(self.objects) - 1)
                        used[k] = used.get(k, 0) + 1
                        last = k
                        a += w + rng.uniform(*gap)
                        done = True
                        break
                if done:
                    break
            if not done:
                a += 2.0
        return placed

    def plant(self, tag, pool, pts, rng):
        n = 0
        for (u_, v_) in pts:
            x, z = world(u_, v_)
            if self.add_static(pool[rng.randrange(len(pool))], float(x), float(z), rng.uniform(0, 360), tag, tree=True) is not None:
                n += 1
        return n


# ============================================================================== the plan: roads
def probe_crown(c, u0, v, n, first_reverse, heading):
    """A through street's crown: the middle of the ground's range under it, plus LIFT - every vertex then within
    half that range of (crown - LIFT) (the dry lake's shallow hollow under the avenue spans 0.44 m)."""
    c.chain("_probe", xyz(u0, v, 282.0), heading, n, first_reverse)
    V = np.concatenate([c.meta[i]["T"].reshape(-1, 3) for i in c.streets["_probe"]])
    c.drop_street("_probe")
    h = c.data.height(V[:, 0], V[:, 2]) - (V[:, 1] - 282.0)
    return round(float(h.min() + h.max()) / 2 + LIFT, 3), float(h.max() - h.min())


def lake_edge(c, us):
    """The R18 lake road's south-east edge (v) over us, and its height there."""
    near = near_tris(c.game_near, us.min() - 2, us.max() + 2, -40, 40)
    e = edge_v(near, us, +1)
    T = c.data.road_tris
    uu, vv = uv(T[..., 0], T[..., 2])
    m = (uu > us.min()) & (uu < us.max()) & (np.abs(vv - e.mean()) < 1.5)
    return e, float(np.median(T[..., 1][m])) if m.any() else 281.64


def avenue(c, heading, lake):
    """Lakeshore Avenue and its entries: the avenue placed so the entries (one part each off its south edge) end
    BUTT_GAP short of the lake road where it reaches furthest; its crown from the ground under it (the hollow)."""
    d = c.data
    drop = d.part(PART5).edge_drop
    v_ave = 116.0
    for it in range(5):
        crown_a, rng_a = probe_crown(c, AVE_U0, v_ave, AVE_N, True, heading)
        c.chain("Lakeshore Avenue", xyz(AVE_U0, v_ave, crown_a), heading, AVE_N, first_reverse=True)
        gaps = {}
        for k, u_ in ENTRIES.items():
            i = c.side(k, "Lakeshore Avenue", u_, -1, crown_a - drop + BUTT_STEP, lake[k][1] + BUTT_STEP)
            pts = np.linspace(*cut_uv(d, c.objects[i], c.meta[i]["out"]), 21)
            gaps[k] = pts[:, 1] - lake_edge(c, pts[:, 0])[0]
        shift = min(g.min() for g in gaps.values()) - BUTT_GAP
        if abs(shift) < 0.002 or it == 4:
            return v_ave, crown_a, rng_a, gaps
        for k in list(ENTRIES) + ["Lakeshore Avenue"]:
            c.drop_street(k)
        c.notes = [n for n in c.notes if not n.startswith("turn E")]
        v_ave -= shift


def build_roads(c):
    d = c.data
    part = d.part(PART5)
    drop = part.edge_drop
    # the lake road's edge runs 0.2 degrees off the frame's u: the street grid is turned to follow it (the
    # tilt that leaves the entries the narrowest gaps at the lake road) - X streets need the avenue and the
    # Boulevard parallel, so all through streets share it
    lake = {k: lake_edge(c, np.linspace(u_ - 8, u_ + 8, 33)) for k, u_ in ENTRIES.items()}
    tried = {}

    def worst(t):
        if t not in tried:
            _, _, _, g = avenue(c, H_U + t, lake)
            tried[t] = max(x.max() for x in g.values())
            for k in list(ENTRIES) + ["Lakeshore Avenue"]:
                c.drop_street(k)
            c.notes = [n for n in c.notes if not n.startswith("turn E")]
        return tried[t]
    t0 = min((round(t, 2) for t in np.arange(-0.6, 0.31, 0.1)), key=worst)
    c.tilt = min((round(t0 + t, 3) for t in np.arange(-0.08, 0.081, 0.02)), key=worst)
    heading = H_U + c.tilt
    v_ave, crown_a, rng_a, gaps = avenue(c, heading, lake)
    c.v_ave, c.crowns = v_ave, {"Lakeshore Avenue": crown_a}
    c.lake_gaps = {k: (float(g.min()), float(g.max())) for k, g in gaps.items()}
    c.ground_range = {"Lakeshore Avenue": rng_a}
    # the Boulevard's crown, then the cross streets off the avenue's north edge, rising or falling to it
    crown_b, rng_b = probe_crown(c, BLVD_U0, 240.0, BLVD_N, False, heading)
    c.crowns["the Boulevard"] = crown_b
    c.ground_range["the Boulevard"] = rng_b
    for k, u_ in CROSS.items():
        c.side(k, "Lakeshore Avenue", u_, +1, crown_a - drop + BUTT_STEP, crown_b - drop + BUTT_STEP, far=True)
    # the Boulevard's south carriageway: in step with the avenue (its part 2 over the avenue's part 1, turned
    # alike), its south edge BUTT_GAP past the furthest cross street's end
    v_bs = 240.0
    for it in range(4):
        c.chain("Boulevard south", xyz(BLVD_U0, v_bs, crown_b), heading, BLVD_N, first_reverse=False)
        need = []
        for k in CROSS:
            i = c.streets[k][0]
            pts = np.linspace(*cut_uv(d, c.objects[i], c.meta[i]["out"]), 21)
            ev = edge_v(near_tris(c.street_tris("Boulevard south"), pts[:, 0].min() - 1, pts[:, 0].max() + 1, -1e9, 1e9), pts[:, 0], -1)
            need.append(ev - pts[:, 1])
        shift = min(g.min() for g in need) - BUTT_GAP
        if abs(shift) < 0.002 or it == 3:
            break
        c.drop_street("Boulevard south")
        v_bs -= shift
    for k in CROSS:
        c.butts.append((c.streets[k][0], "out", "Boulevard south", k))
    # the north carriageway: in step with the south one, MEDIAN m of planted ground between them
    us = np.arange(BLVD_U0 + 1, BLVD_U0 + 100 * BLVD_N - 1, 1.0)
    top = edge_v(c.street_tris("Boulevard south"), us, +1)
    c.chain("_probe", xyz(BLVD_U0, v_bs + 40, crown_b), heading, BLVD_N, False)
    low = edge_v(c.street_tris("_probe"), us, -1)
    c.drop_street("_probe")
    v_bn = v_bs + 40 + MEDIAN - float((low - top).min())
    c.chain("Boulevard north", xyz(BLVD_U0, v_bn, crown_b), heading, BLVD_N, first_reverse=False)
    c.v_bs, c.v_bn = v_bs, v_bn
    # J1, the Airfield Leap: the avenue goes on east and leaves the ground where the dry lake falls away
    last = c.streets["Lakeshore Avenue"][-1]
    rev = c.meta[last]["out"] == "E"              # turned from the avenue's last part: start cut to start cut
    hd = np.array([math.sin(math.radians(heading)), 0, math.cos(math.radians(heading))])
    ph = math.degrees(math.asin(LIP_J1 / part.length))
    o, _, ends = place(part, c.meta[last]["cuts"][c.meta[last]["out"]].mean(0) + hd * JOINT_GAP, heading, rev, ph)
    i = c.add_road(o, "J1", jump="J1 Airfield Leap", ends=ends, pitch=ph)
    c.joins.append((last, i))
    # J2, the Trailer Leap, and Trailer Row: off the Boulevard's south edge into the west wedge
    y_b = crown_b - drop + BUTT_STEP
    c.side("J2", "Boulevard south", J2_U, -1, y_b, y_b + LIP_J2, jump="J2 Trailer Leap")
    c.side("Trailer Row", "Boulevard south", TRAILER_U, -1, y_b)


# ============================================================================== the plan: districts
VILLAS = ["BLDN_DH_BeachHouse_01", "BLDN_DH_BeachHouse_02", "BLDN_09_LT_House_01_INT", "BLDN_09_LT_House_02_V2",
          "BLDN_09_Plot_01_Garage_01_Stucco", "BLDN_09_Plot_01_Garage_02_Stucco", "BLDN_HouseTownC2", "Bldg_ResidentialHouseC"]
GRAND = ["BLDN_09_LT_House_05", "BLDN_09_LT_House_02_V2", "BLDN_09_LT_House_01_INT", "BLDN_DH_BeachHouse_01"]
# (03.12 build: Downtown and the square alone made a 29.1 MB mod - 8 types, ~3.6 MB each - so the heavy ones placed
# once or twice went: MarketBuilding_01 (5 blueprints, 18 textures), TownGenericA, HaciendaMarinaA)
TOWERS = ["Bldg_ShkMidRiseB", "BLDN_09_LT_YachtClub_01", "BLDN_02_DH_StepBldg_01", "BLDN_Maritime_Museum",
          "BLDN_02_DH_SprMkt_01_Exterior"]
NORTH_ROW = ["BLDN_09_LT_YachtClub_01", "BLDN_02_DH_StepBldg_01", "BLDN_Maritime_Museum", "BLDN_02_DH_SprMkt_01_Exterior"]
TRAILERS = ["Bldg_MobileHomeA", "Bldg_MobileHomeB_Tint", "BLDG_R18_OldShack"]
TREE, CACTUS = "TREE_WO_JoshuaA_DZ1", "MISC_R17_Cactus_01"
LANDMARK = "BLDN_Gullwing_Lighthouse"
WATERTOWER = "BLDN_R04_LS_WaterTower"
WINDMILL = "MISC_Windmill_RuralA"          # R18_SL4 places it already: free


def plan_zones(c):
    """The districts as boxes in uv (2.0's buildings stay only in the villa districts), and the ground kept free:
    the lanes, the jumps' flights, the open street ends, the square."""
    au0, au1, av0, av1 = c.street_box("Lakeshore Avenue")
    bu0, bu1, bv0, bv1 = c.street_box("Boulevard south")
    nu0, nu1, nv0, nv1 = c.street_box("Boulevard north")
    lane0, lane1 = MIDTOWN_LANE
    c.sq = (CROSS["X2"] - 22.0, CROSS["X2"] + 48.0)                  # Lighthouse Square: X2's line and east of it
    c.zones = {
        "villas": [box(au0, 253, -10, av0), box(au0, 253, av1, lane0)],
        "downtown": [box(au0, 253, lane1, bv0), box(bu0 - 30, 253, nv1, 340)],
        "trailers": [box(-210, au0, 100, bv0)],
        "airfield": [box(253, 320, av1, bv0)],
    }
    tu0, tu1, tv0, tv1 = c.street_box("Trailer Row")
    c.corridor("the Midtown lane", box(tu1, au1, lane0, lane1))          # from Trailer Row to the airfield: no dead end
    c.corridor("Lighthouse Square", box(c.sq[0], c.sq[1], nv1 + 2, 340))
    for k in CROSS:
        xu0, xu1, _, _ = c.street_box(k)
        c.corridor(f"the median opening at {k}", box(xu0 - 4, xu1 + 4, bv1, nv0))
    c.corridor("the Boulevard's west end", box(bu0 - 30, bu0, bv0 - 2, nv1 + 2))
    c.corridor("the Boulevard's east end", box(bu1, bu1 + 30, bv0 - 2, nv1 + 2))
    c.corridor("the avenue's west end", box(au0 - 32, au0, av0 - 4, av1 + 4))
    ju0, ju1, jv0, jv1 = c.street_box("J1")
    c.corridor("J1's flight", box(ju1, ju1 + 220, jv0 - 6, jv1 + 6))
    c.corridor("the way back from J1", box(au1 - 20, au1 + 50, av1 + 1, av1 + 18))
    ku0, ku1, kv0, kv1 = c.street_box("J2")
    c.corridor("J2's flight", box(ku0 - 6, ku1 + 6, kv0 - 70, kv0))
    c.corridor("Trailer Row's end", box(tu0 - 6, tu1 + 6, tv0 - 22, tv0))
    c.lane_u = (ku1 + tu0) / 2
    c.corridor("the trailer park's lane", box(c.lane_u - 5, c.lane_u + 5, tv0 - 6, bv0))


def blocks(c, street, sides, margin=ROAD_MARGIN + 0.4):
    """The stretches of a street between the side streets' mouths (u ranges, the margin kept)."""
    su0, su1, _, _ = c.street_box(street)
    cuts = sorted(c.street_box(k)[:2] for k in sides)
    out, a = [], su0
    for x0, x1 in cuts:
        if x0 - margin > a:
            out.append((a, x0 - margin))
        a = max(a, x1 + margin)
    if su1 > a:
        out.append((a, su1))
    return [(x0, x1) for x0, x1 in out if x1 - x0 > 8]


def district_downtown(c, rng):
    """Downtown: the tallest DZ1 buildings face the Boulevard from both sides - its south side (the middle band's
    north half, up to the Midtown lane) and its north side, Lighthouse Square open at the end of X2."""
    au0 = c.street_box("Lakeshore Avenue")[0]
    bu0, bu1, bv0, bv1 = c.street_box("Boulevard south")
    nu0, nu1, nv0, nv1 = c.street_box("Boulevard north")
    towers = [bp(k) for k in TOWERS]
    for a0, a1 in blocks(c, "Boulevard south", CROSS):
        a0 = max(a0, au0)                     # west of the avenue's end the wedge is the trailer park's
        if a1 - a0 > 8:
            c.frontage("downtown", towers, "u", bv0, -1, a0, a1, rng, depth=bv0 - ROAD_MARGIN - MIDTOWN_LANE[1] - 0.5,
                       setback=(2.4, 3.0), gap=(0.8, 1.4), jitter=0, max_each=3, tall_first=True)
    north = [bp(k) for k in NORTH_ROW]
    for a0, a1 in ((nu0 + 2, c.sq[0]), (c.sq[1], 253.0)):
        c.frontage("downtown", north, "u", nv1, +1, a0, a1, rng, depth=46, setback=(2.4, 3.0), gap=(0.8, 1.4),
                   jitter=0, max_each=4, tall_first=True)


def district_square(c, rng):
    """Lighthouse Square: the Gullwing lighthouse (52.6 m) east of X2's line - seen straight up E2 and X2 from the
    lake road and along the whole Boulevard - Joshua trees round the square's sides."""
    nu0, nu1, nv0, nv1 = c.street_box("Boulevard north")
    keep = list(c.corridors)
    c.corridors = [x for x in c.corridors if x[0] != "Lighthouse Square"]
    x, z = world(c.street_box("X2")[1] + 26.0, nv1 + 30.0)
    if c.add_static(bp(LANDMARK), float(x), float(z), H_V + 180, "square") is None:
        c.notes.append(f"square: the lighthouse did not fit: {c.problems(bp(LANDMARK), float(x), float(z), H_V + 180, first=False)[0]}")
    ring = [(c.sq[0] + 3, nv1 + 9 + 9 * k) for k in range(5)] + [(c.sq[1] - 3, nv1 + 9 + 9 * k) for k in range(5)]
    c.plant("square", [bp(TREE)], ring, rng)
    c.corridors = keep


def district_villas(c, rng):
    """The rich district: Dust Lake City 2.0's villas between the lake road and the avenue and north of it (the
    maintainer: "a rich villa district") where the new streets leave them, then villas along the new streets."""
    keep = 0
    for o in c.base["objects"]:
        if o["layer"] == "roads":
            c.dropped.append((o, "2.0's street grid (its crossings overlap) - replaced by the new streets"))
            continue
        if c.data.cat[o["bp"]]["group"] == "tree":
            continue                          # the trees district takes 2.0's trees
        rect = rect_uv(c.data, o["bp"], o["x"], o["z"], o.get("yaw", 0.0))
        z = c.zone_of(rect.mean(0))
        if z != "villas":
            c.dropped.append((o, f"stood where the plan has {z or 'a street or a lane'} now"))
            continue
        why, _ = c.problems(o["bp"], o["x"], o["z"], o.get("yaw", 0.0), first=False, source="2.0")
        if why:
            c.dropped.append((o, why[0]))
            continue
        c.add_static(o["bp"], o["x"], o["z"], o.get("yaw", 0.0), "villas", check=False, source="2.0")
        keep += 1
    c.notes.append(f"villas: {keep} of 2.0's buildings kept")
    au0, au1, av0, av1 = c.street_box("Lakeshore Avenue")
    pool = [bp(k) for k in VILLAS]
    grand = [bp(k) for k in GRAND]
    for a0, a1 in blocks(c, "Lakeshore Avenue", CROSS):
        c.frontage("villas", grand + pool, "u", av1, +1, a0, a1, rng, depth=MIDTOWN_LANE[0] - av1 - ROAD_MARGIN - 1)
    for a0, a1 in blocks(c, "Lakeshore Avenue", ENTRIES):
        c.frontage("villas", grand + pool, "u", av0, -1, a0, a1, rng, depth=44, setback=(4.0, 9.0), gap=(5, 11), tall_first=True)
    for k in ENTRIES:
        su0, su1, sv0, sv1 = c.street_box(k)
        for side_, kerb in ((+1, su1), (-1, su0)):
            c.frontage("villas", pool, "v", kerb, side_, sv0 + 6, sv1 - 4, rng, depth=26, setback=(2.5, 4.0), gap=(4, 9))
    for k in CROSS:
        su0, su1, sv0, sv1 = c.street_box(k)
        for side_, kerb in ((+1, su1), (-1, su0)):
            c.frontage("villas", pool, "v", kerb, side_, sv0 + 4, MIDTOWN_LANE[0] - 1, rng, depth=22, setback=(2.5, 4.0), gap=(4, 9))


def district_trailers(c, rng):
    """The trailer park (the poor outskirt): mobile homes and old shacks in the west wedge along Trailer Row, J2,
    the Boulevard and a dirt lane through the middle; a water tower, windmills and cacti."""
    tu0, tu1, tv0, tv1 = c.street_box("Trailer Row")
    ku0, ku1, kv0, kv1 = c.street_box("J2")
    bu0, bu1, bv0, bv1 = c.street_box("Boulevard south")
    au0 = c.street_box("Lakeshore Avenue")[0]
    pool = [bp(k) for k in TRAILERS]
    lane = c.lane_u
    # the water tower and the windmills first: the rows fill round them
    spots = {WATERTOWER: [(lane + du, tv0 + dv) for dv in (4, 12, 20, 28) for du in (9, -9, 12, -12)],
             WINDMILL: [(au0 - 9, tv0 + 26), (au0 - 9, tv0 + 72), (ku1 + 12, tv0 + 16), (lane + 12, tv0 + 16),
                        (ku1 + 12, tv0 + 84), (lane + 12, tv0 + 88), (au0 - 9, tv0 + 50)]}
    for k, n in ((WATERTOWER, 1), (WINDMILL, 3)):
        got = 0
        for u_, v_ in spots[k]:
            x, z = world(u_, v_)
            if got < n and c.add_static(bp(k), float(x), float(z), rng.uniform(0, 360), "trailers") is not None:
                got += 1
        if got < n:
            c.notes.append(f"trailers: {n - got} of {n} {k} did not fit")
    rows = [("v", tu1, +1, tv0 + 2, tv1 - 3), ("v", tu0, -1, tv0 + 2, tv1 - 3), ("v", ku1, +1, kv0 + 2, kv1 - 3),
            ("v", lane - 5, -1, kv0 + 2, kv1 - 3), ("v", lane + 5, +1, kv0 + 2, kv1 - 3),
            ("u", bv0, -1, ku1 + 2, tu0 - 2), ("u", bv0, -1, tu1 + 2, au0)]
    for along, kerb, side_, a0, a1 in rows:
        c.frontage("trailers", pool, along, kerb, side_, a0, a1, rng, depth=14, setback=(2.5, 5.0), gap=(3, 7),
                   max_each=20, jitter=12)
    pts = [(rng.uniform(ku1 + 3, au0 - 3), rng.uniform(tv0 - 10, bv0 - 3)) for _ in range(120)]
    c.plant("trailers", [bp(CACTUS)], pts, rng)


def district_airfield(c, rng):
    """The airfield's edge (R18 is the airfield's region): its control tower, masts, cabins and silos on
    the strip east of the city (the ground falls 0.4 m across it), between the way back from J1 and the
    Boulevard's open east end. (03.12 build: R18's hangar, Hanger_02, is held by the sibling sublevel R18_SL5 as
    well - RoadTool warns it would be loaded twice where both are - so cabins stand in its place.)"""
    spots = [("BLDG_R18_Control_tower", 290, 162, 0), ("BLDN_R04_LS_PortaCabin01", 264, 190, 90),
             ("BLDN_R04_LS_PortaCabin01", 278, 190, 90), ("BLDG_R18_Comms_01", 293, 184, 0),
             ("BLDG_R18_Comms_01", 293, 206, 0), ("BLDN_R04_LS_PortaCabin01", 262, 152, 0), ("BLDN_R04_LS_PortaCabin01", 277, 152, 0),
             ("BLDN_04_LS_Silo01", 262, 211, 0), ("BLDN_04_LS_Silo01", 271, 211, 0), (WINDMILL, 297, 146, 0)]
    for k, u_, v_, turn in spots:
        x, z = world(u_, v_)
        if c.add_static(bp(k), float(x), float(z), H_U + 180 + turn, "airfield") is None:
            c.notes.append(f"airfield: {k} did not fit at u {u_} v {v_}: "
                           f"{c.problems(bp(k), float(x), float(z), H_U + 180 + turn, first=False)[0][:2]}")


def district_trees(c, rng):
    """Joshua trees and cacti: the Boulevard's median, the verges, and 2.0's own trees where they still fit."""
    keep = 0
    for o in c.base["objects"]:
        if o["layer"] != "roads" and c.data.cat[o["bp"]]["group"] == "tree":
            why, _ = c.problems(o["bp"], o["x"], o["z"], o.get("yaw", 0.0), tree=True, first=False, source="2.0")
            if why:
                c.dropped.append((o, why[0]))
                continue
            c.add_static(o["bp"], o["x"], o["z"], o.get("yaw", 0.0), "trees", tree=True, check=False, source="2.0")
            keep += 1
    c.notes.append(f"trees: {keep} of 2.0's trees kept")
    pool = [bp(TREE)] * 3 + [bp(CACTUS)]
    bu0, bu1, bv0, bv1 = c.street_box("Boulevard south")
    nu0, nu1, nv0, nv1 = c.street_box("Boulevard north")
    c.plant("trees", [bp(TREE)], [(u_, (bv1 + nv0) / 2) for u_ in np.arange(bu0 + 6, bu1 - 2, 12.5)], rng)
    au0, au1, av0, av1 = c.street_box("Lakeshore Avenue")
    off = 4.6
    pts = [(u_, av1 + off) for u_ in np.arange(au0 + 4, au1, 17.0)] + [(u_, av0 - off) for u_ in np.arange(au0 + 4, au1, 21.0)]
    pts += [(u_, nv1 + off) for u_ in np.arange(nu0 + 4, nu1, 23.0)]
    for k in list(ENTRIES) + list(CROSS) + ["Trailer Row"]:
        su0, su1, sv0, sv1 = c.street_box(k)
        pts += [(su0 - off, v_) for v_ in np.arange(sv0 + 8, sv1 - 4, 19.0)] + [(su1 + off, v_) for v_ in np.arange(sv0 + 12, sv1 - 4, 23.0)]
    # the lake front: a row along the lake road's verge (the fence 2.0 left drawn stands at v 9-10)
    pts += [(u_, 16.0) for u_ in np.arange(au0 + 3, 252, 11.0)]
    c.plant("trees", pool, pts, rng)
    # the villas' gardens: wherever a tree still fits between the houses
    gardens = [(rng.uniform(au0 + 2, 251), rng.uniform(18, av0 - 3)) for _ in range(160)] +               [(rng.uniform(au0 + 2, 251), rng.uniform(av1 + 3, MIDTOWN_LANE[0] - 2)) for _ in range(70)]
    c.plant("trees", pool, gardens, rng)


BUILDERS = [("square", district_square), ("downtown", district_downtown), ("villas", district_villas),
            ("trailers", district_trailers), ("airfield", district_airfield), ("trees", district_trees)]


# ============================================================================== validation
def validate(c, strict_bounds=False):
    d = c.data
    rep, fails = [], []
    roads = [i for i, m in enumerate(c.meta) if m["kind"] == "road"]
    # 1. joins: the out cut of one part on the in cut of the next
    worst = [0.0, 0.0, 0.0, 0.0]
    for a, b in c.joins:
        ca, cb = c.meta[a]["cuts"][c.meta[a]["out"]], c.meta[b]["cuts"][c.meta[b]["in"]]
        gap = float(np.linalg.norm(ca.mean(0) - cb.mean(0)))
        corner = min(max(np.linalg.norm(ca[0] - cb[0]), np.linalg.norm(ca[1] - cb[1])),
                     max(np.linalg.norm(ca[0] - cb[1]), np.linalg.norm(ca[1] - cb[0])))
        ha, hb = _chord(c, a), _chord(c, b)
        dh, kink = abs(norm180(ha[0] - hb[0])), abs(ha[1] - hb[1])
        worst = [max(worst[0], gap), max(worst[1], corner), max(worst[2], dh), max(worst[3], kink)]
        if gap >= 0.05 or dh >= 0.5:
            fails.append(f"join in {c.meta[a]['street']}: gap {gap:.3f} m, heading {dh:.2f} deg")
    rep.append(f"joins: {len(c.joins)}; cut middles {worst[0] * 1000:.0f} mm apart (limit 50), corners within "
               f"{worst[1] * 1000:.0f} mm, heading change {worst[2]:.3f} deg (limit 0.5), pitch change {worst[3]:.2f} deg (J1's take-off)")
    # 2. junctions: each side street's cut against the through street's edge; the entries at the lake road
    gaps = []
    for i, key, street, name in c.butts:
        cut = c.meta[i]["cuts"][c.meta[i][key]]
        pts = np.linspace(cut[0], cut[1], 31)
        pu, pv = uv(pts[:, 0], pts[:, 2])
        through = c.street_tris(street)
        side = 1 if pv.mean() > through[..., 1].mean() else -1
        ev = edge_v(near_tris(through, pu.min() - 1, pu.max() + 1, -1e9, 1e9), pu, side)
        g = edge_gap(np.stack([pu, pv], 1), ev, side)
        step = float(cut.mean(0)[1] - (c.street_crown(street) - d.part(PART5).edge_drop))
        gaps.append((name, street, float(g.min()), float(g.max()), step))
        if g.min() < -0.005:
            fails.append(f"junction {name} / {street}: asphalt over asphalt by {-g.min():.3f} m")
    wid = max(gaps, key=lambda x: x[3])
    rep.append(f"junctions: {len(gaps)} side-street ends on a through street, gaps {min(x[2] for x in gaps) * 100:.1f}-"
               f"{wid[3] * 100:.1f} cm (widest {wid[0]} at {wid[1]}); their crowns {min(x[4] for x in gaps) * 100:+.1f}.."
               f"{max(x[4] for x in gaps) * 100:+.1f} cm over the edge they meet")
    c.junctions = gaps
    rep.append("entries at the lake road: gaps " + ", ".join(f"{k} {a * 100:.0f}-{b * 100:.0f} cm" for k, (a, b) in c.lake_gaps.items())
               + " (their free ends: the ground is raised to the road there)")
    # 3. no asphalt over asphalt: every pair of our parts, and each against the game's roads (0.1 m raster)
    over = []
    for ii, a in enumerate(roads):
        A = c.meta[a]
        for b in roads[ii + 1:]:
            area = _overlap(A["tris"], c.meta[b]["tris"], A["aabb"], c.meta[b]["aabb"])
            if area > 0.005:
                over.append((A["street"], c.meta[b]["street"], area))
        g = near_tris(c.game_near, *A["aabb"])
        if len(g):
            q = g.reshape(-1, 2)
            area = _overlap(A["tris"], g, A["aabb"], (q[:, 0].min(), q[:, 0].max(), q[:, 1].min(), q[:, 1].max()))
            if area > 0.005:
                over.append((A["street"], "the R18 lake road", area))
    for a_, b_, area in over:
        fails.append(f"asphalt over asphalt: {a_} / {b_}: {area:.2f} m2")
    rep.append(f"asphalt over asphalt: {len(over)} (every pair of our {len(roads)} parts and each against the game's roads, 0.1 m raster)")
    # 4. the ground under each street part
    devs = []
    for i in roads:
        m = c.meta[i]
        if m["jump"]:
            continue
        V = m["T"].reshape(-1, 3)
        dev = d.height(V[:, 0], V[:, 2]) - (V[:, 1] - LIFT)
        devs.append((float(np.abs(dev).max()), float(dev.min()), float(dev.max()), m["street"]))
        if np.abs(dev).max() > ROAD_TOL:
            fails.append(f"ground under {m['street']}: {np.abs(dev).max():.2f} m off (surface - {LIFT})")
    w = max(devs)
    rep.append(f"ground under the {len(devs)} street parts: every vertex within {w[0]:.2f} m of its surface - {LIFT} m "
               f"(range {min(x[1] for x in devs):+.2f}..{max(x[2] for x in devs):+.2f}; worst {w[3]}); crowns "
               + ", ".join(f"{k} {v:.2f}" for k, v in c.crowns.items()))
    # 5. the jumps: the lip over the ground, the ground beyond, nothing in the flight
    for i in roads:
        m = c.meta[i]
        if not m["jump"]:
            continue
        lip = m["cuts"][m["out"]].mean(0)
        fw = lip - m["cuts"][m["in"]].mean(0)
        f2 = fw[[0, 2]] / np.linalg.norm(fw[[0, 2]])
        prof = np.array([float(d.height(lip[0] + f2[0] * s, lip[2] + f2[1] * s)) for s in range(0, 121, 5)])
        steps = float(np.abs(np.diff(prof)).max())
        rep.append(f"{m['jump']}: {m['pitch']:.2f} deg, lip {lip[1] - prof[0]:.2f} m over the ground; beyond it the ground "
                   f"{'falls' if prof[0] > prof[-1] else 'rises'} {abs(prof[0] - prof[-1]):.1f} m over 120 m, at most {steps:.2f} m per 5 m")
        if steps > 0.6:
            fails.append(f"{m['jump']}: rough landing ({steps:.2f} m per 5 m)")
    for name, poly in c.corridors:
        if "flight" not in name:
            continue
        for (ou, ov, r, what) in c.obst:
            if point_poly_dist(np.array([ou, ov]), poly) < r:
                fails.append(f"{name}: the game's {what} at u {ou:.0f} v {ov:.0f}")
        for (k, pu, pv, moved) in c.posts:
            if point_poly_dist(np.array([pu, pv]), poly) < 2.0:
                fails.append(f"{name}: group instance {k}")
        for area, guid, wp in c.walls:
            if any(sat(poly, np.array([a_, b_, b_ + 1e-3])) for a_, b_ in zip(wp, np.roll(wp, -1, 0))):
                fails.append(f"{name} crosses a wall of {area} ({guid})")
    # 6. buildings and trees, each against everything else
    stat = [i for i, m in enumerate(c.meta) if m["kind"] != "road"]
    bad = 0
    for i in stat:
        o, m = c.objects[i], c.meta[i]
        why, _ = c.problems(o["bp"], o["x"], o["z"], o["yaw"], tree=m["kind"] == "tree", skip=i, first=False, source=m["source"])
        if m["source"] == "2.0":
            why = [w_ for w_ in why if w_ != "outside the bounds and 2.0's ground"]
        if o["tag"] == "square":
            why = [w_ for w_ in why if w_ != "in Lighthouse Square"]
        if why:
            bad += 1
            fails.append(f"{short(o['bp'])} at u {m['c'][0]:.0f} v {m['c'][1]:.0f}: {why[0]}")
    rep.append(f"buildings and trees: {len(stat)} checked against asphalt ({ROAD_MARGIN} m; trees' crowns off it, trunks "
               f"{TREE_ROAD} m), each other ({BLD_MARGIN} m), flat ground ({BUILD_FLAT} m), the game's objects, group members "
               f"(2 m) and walls, the kept lanes: {bad} problems")
    # 7. roads against the game's objects, group members and walls
    phys, near_posts = [], []
    for i in roads:
        m = c.meta[i]
        a = m["aabb"]
        for (ou, ov, r, what) in c.obst:
            if _aabb_near(a, ou, ov, r) and _tris_point_dist(m["tris"], ou, ov) < r:
                fails.append(f"{m['street']} runs over the game's {what}")
        for (k, pu, pv, moved) in c.posts:
            if not _aabb_near(a, pu, pv, POST_PHYS):
                continue
            dd = _tris_point_dist(m["tris"], pu, pv)
            if dd < POST_ON_ROAD:
                fails.append(f"{m['street']} covers group member {k} (its mesh is drawn{', collision moved' if moved else ''})")
            elif dd < POST_PHYS:
                (near_posts if moved else phys).append((k, round(dd, 1)))
        for area, guid, wp in c.walls:
            if any(any(sat(np.array([a_, b_, b_ + 1e-3]), t) for t in m["tris"]) for a_, b_ in zip(wp, np.roll(wp, -1, 0))):
                fails.append(f"{m['street']} crosses a wall of {area} ({guid})")
    if near_posts:
        rep.append("bounds-fence members 2.0 left drawn (collision moved) within 3 m of our asphalt, none on it: "
                   + ", ".join(f"{k} at {dd} m" for k, dd in sorted(set(near_posts))))
    c.phys_extra = sorted({k for k, _ in phys})
    # 8. bounds
    zone_n = {0: 0, 1: 0, 2: 0}
    for i, m in enumerate(c.meta):
        pts = m["tris"].reshape(-1, 2) if m["kind"] == "road" else m["rect"]
        z = int(c.in_zone(pts).min())
        zone_n[z] += 1
        what = f"{short(c.objects[i]['bp'])} ({m.get('street', c.objects[i]['tag'])})"
        if z == 0 and m.get("source") != "2.0":
            fails.append(f"{what} outside the bounds and 2.0's ground")
        if strict_bounds and z < 2 and m.get("source") != "2.0":
            fails.append(f"{what} leaves the bounds polygon")
    rep.append(f"bounds: {zone_n[2]} objects wholly inside r18_sl4's bounds polygon, {zone_n[1]} reach onto 2.0's proven ground "
               f"(u {c.proven[0]:.0f}..{c.proven[1]:.0f}, v {c.proven[2]:.0f}..{c.proven[3]:.0f}), {zone_n[0]} outside both")
    return rep, fails


def _aabb_near(a, u_, v_, r):
    return a[0] - r < u_ < a[1] + r and a[2] - r < v_ < a[3] + r


def _chord(c, i):
    m = c.meta[i]
    v = m["cuts"][m["out"]].mean(0) - m["cuts"][m["in"]].mean(0)
    return hdg(v[0], v[2]), math.degrees(math.atan2(v[1], math.hypot(v[0], v[2])))


def _overlap(ta, tb, aa, ab, res=0.1):
    u0, u1 = max(aa[0], ab[0]), min(aa[1], ab[1])
    v0, v1 = max(aa[2], ab[2]), min(aa[3], ab[3])
    if u1 <= u0 or v1 <= v0:
        return 0.0
    na, nb = near_tris(ta, u0, u1, v0, v1), near_tris(tb, u0, u1, v0, v1)
    if not len(na) or not len(nb):
        return 0.0
    U, V = np.meshgrid(np.arange(u0 + res / 2, u1, res), np.arange(v0 + res / 2, v1, res))
    return float((tri_cover(na, U, V) & tri_cover(nb, U, V)).sum() * res * res)


def _tris_point_dist(tris, u_, v_):
    p = np.array([u_, v_])
    cen = tris.mean(1)
    k = np.argsort(np.hypot(cen[:, 0] - u_, cen[:, 1] - v_))[:40]
    return min(point_poly_dist(p, t) for t in tris[k])


# ============================================================================== budget, extra lines, output
# RoadTool brought nothing for these (03.12 build: "assets the game holds always left alone")
GAME_HOLDS = {"TREE_WO_JoshuaA_DZ1", "MISC_R17_Cactus_01", "BLDG_R18_OldShack", "BLDG_R18_Control_tower", "BLDN_R04_LS_WaterTower"}


def est_mb(data, bpn):
    """A brought blueprint's share of the mod, roughly - by its footprint and height, fitted to the 03.12 builds
    (26 types: 44.8 MB; Downtown and the square's 8: 29.1 MB). The showroom: 55 MB in one sublevel works, 82 MB
    crashed."""
    if short(bpn) in GAME_HOLDS:
        return 0.0
    b = data.cat[bpn]["box"]
    area, h = (b[3] - b[0]) * (b[5] - b[2]), b[4] - b[1]
    return (0.7 if area < 60 else 1.3 if area < 400 else 3.0 if area < 1500 else 4.5) + (1.0 if h > 20 else 0.0)


def budget(objs, data):
    rows = {}
    for o in objs:
        b = o["bp"]
        if data.cat[b]["group"] == "road" or b in data.local or short(b) in GAME_HOLDS:
            continue
        rows.setdefault(b, [est_mb(data, b), 0])[1] += 1
    return [(b, mb, n) for b, (mb, n) in rows.items()]


def extra_lines(c):
    """2.0's plan lines, and physmove for the group's collision instances by anything new (as 2.0 did)."""
    lines = list(c.base.get("extra", []))
    have = {int(l.split("|")[4]) for l in lines if l.startswith("physmove|")}
    add = set(k for k in c.phys_extra if k not in have)
    for (k, pu, pv, moved) in c.posts:
        if moved or k in have:
            continue
        for m in c.meta:
            if m["kind"] != "road" and abs(m["c"][0] - pu) < 60 and abs(m["c"][1] - pv) < 60 \
                    and point_poly_dist(np.array([pu, pv]), m["rect"]) < POST_PHYS:
                add.add(k)
    for k in sorted(add):
        lines.append(f"physmove|{PHYS_RES}|590|64|{k}|{k}|-1000")
    return lines, sorted(add)


def project(c, objs, name, extra):
    return {"format": 1, "name": name, "version": VERSION,
            "description": "TurboRivals Dust Lake City XL: the dry lake town grown into a city - Lakeshore Avenue, the "
                           "Boulevard, Downtown, Lighthouse Square, the lakeside villas, the trailer park, the airfield's edge "
                           "and two jumps. Generated by scripts/city_xl.py.",
            "area": AREA, "layers": LAYERS, "ground": round(c.lake_level, 2),
            "open": {"walls": [], "oob": [], "streaming": False, "drivable": False},
            "hide": {"meshes": [], "collision": []}, "extra": extra, "clearGrass": True,
            "objects": [{k: v for k, v in o.items() if k != "tag"} for o in objs]}


COLORS = {"villas": (232, 184, 96), "downtown": (80, 140, 225), "square": (235, 70, 150),
          "trailers": (185, 110, 70), "airfield": (140, 140, 160)}


def preview(c, keep, path):
    U0, U1, V0, V1, S = -235.0, 590.0, -35.0, 340.0, 2.0
    W_, H_ = int((U1 - U0) * S), int((V1 - V0) * S)
    uu, vv = np.meshgrid(np.arange(U0, U1, 1 / S), np.arange(V1, V0, -1 / S))
    h = c.data.ground_uv(uu, vv)
    gy, gx = np.gradient(h)
    shade = np.clip(205 + (gx - gy) * 140 + (h - 281.81) * 5, 80, 240)
    im = Image.fromarray(np.stack([shade, shade * 0.96, shade * 0.88], -1).astype(np.uint8))
    dr = ImageDraw.Draw(im, "RGBA")

    def P(u_, v_):
        return ((u_ - U0) * S, (V1 - v_) * S)
    try:
        font = ImageFont.truetype("C:/Windows/Fonts/arialbd.ttf", 14)
        small = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 11)
    except OSError:
        font = small = ImageFont.load_default()
    pu0, pu1, pv0, pv1 = c.proven
    dr.rectangle([P(pu0, pv1), P(pu1, pv0)], outline=(255, 255, 255, 200), width=1)
    for t in c.game_near:
        dr.polygon([P(*q) for q in t], fill=(118, 118, 132))
    for name, poly in c.corridors:
        dr.polygon([P(*q) for q in poly], fill=(255, 255, 255, 30), outline=(255, 255, 255, 110))
    keep = set(keep)
    for i, m in enumerate(c.meta):
        if m["kind"] == "road" and i in keep:
            col = (205, 70, 40) if m["jump"] else (38, 40, 48)
            for t in m["tris"]:
                dr.polygon([P(*q) for q in t], fill=col)
    for i, m in enumerate(c.meta):
        if i not in keep:
            continue
        if m["kind"] == "building":
            col = (196, 140, 62) if m["source"] == "2.0" else COLORS.get(c.objects[i]["tag"], (200, 200, 200))
            dr.polygon([P(*q) for q in m["rect"]], fill=col + (240,), outline=(25, 25, 25))
        elif m["kind"] == "tree":
            cu, cv = m["c"]
            big = short(c.objects[i]["bp"]) == TREE
            r = 2.2 if big else 1.2
            dr.ellipse([P(cu - r, cv + r), P(cu + r, cv - r)], fill=(54, 150, 72) if big else (120, 170, 60), outline=(20, 70, 30))
    dr.line([P(*q) for q in np.vstack([c.poly, c.poly[:1]])], fill=(225, 35, 35), width=2)
    for (k, pu, pv, moved) in c.posts:
        dr.rectangle([P(pu - 0.9, pv + 0.9), P(pu + 0.9, pv - 0.9)], fill=(255, 205, 0) if moved else (255, 70, 0))
    for name, idx in c.streets.items():
        q = np.concatenate([c.meta[i]["tris"].reshape(-1, 2) for i in idx])
        dr.text(P(q[:, 0].mean(), q[:, 1].mean()), name, fill=(255, 255, 255), font=small, anchor="mm", stroke_width=2, stroke_fill=(0, 0, 0))
    labels = [("LAKESIDE VILLAS", 120, 55), ("VILLAS", 180, 141), ("DOWNTOWN", 160, 196), ("DOWNTOWN", 175, 292),
              ("LIGHTHOUSE SQ.", sum(c.sq) / 2, 322), ("TRAILER PARK", -100, 150), ("AIRFIELD", 275, 205),
              ("J1 Airfield Leap ->", 420, 140), ("J2 Trailer Leap", -138, 98), ("R18 lake road", 380, 12), ("Midtown lane", 100, 164)]
    for t, u_, v_ in labels:
        dr.text(P(u_, v_), t, fill=(15, 15, 15), font=font, anchor="mm", stroke_width=3, stroke_fill=(255, 255, 255))
    y = 6
    legend = [("bounds polygon (r18_sl4)", (225, 35, 35)), ("2.0's proven ground", (255, 255, 255)),
              ("kept free: lanes, flights, ends", (238, 238, 238)), ("streets / jumps", (38, 40, 48)),
              ("2.0 villas kept", (196, 140, 62))] + list(COLORS.items()) + \
             [("Joshua tree / cactus", (54, 150, 72)), ("group member, collision moved by 2.0 (drawn)", (255, 205, 0)),
              ("group member with collision", (255, 70, 0))]
    for t, col in legend:
        dr.rectangle([6, y, 20, y + 12], fill=col, outline=(0, 0, 0))
        dr.text((26, y), t, fill=(0, 0, 0), font=small)
        y += 16
    dr.text((W_ - 8, H_ - 8), "u along the lake road (heading 36) ->, v up = away from it (heading 126); 2 px per m",
            fill=(0, 0, 0), font=small, anchor="rd")
    im.save(path)


# ============================================================================== main
DATA_ = None


def main():
    global DATA_
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", help="districts to keep (roads always): " + ",".join(DISTRICTS[1:]))
    ap.add_argument("--part", help="k/n: only the k-th of n shares of the brought blueprints (roads and free ones always)")
    ap.add_argument("--out", help="the project file (default: projects/dust_lake_city_xl.json; a subset goes to mods/_work/city/)")
    ap.add_argument("--strict-bounds", action="store_true", help="fail on anything new outside the bounds polygon")
    ap.add_argument("--no-fail", action="store_true", help="write the project even when a check fails")
    args = ap.parse_args()
    os.makedirs(WORK, exist_ok=True)
    DATA_ = data = Data()
    base = json.loads(subprocess.run(["git", "show", f"{BASE_REV}:{BASE_FILE}"], cwd=ROOT, capture_output=True,
                                     check=True, encoding="utf-8").stdout)
    c = City(data, base)
    uu, vv = np.meshgrid(np.arange(-150, 250, 4.0), np.arange(20, 300, 4.0))
    c.lake_level = float(np.median(data.ground_uv(uu, vv)))
    build_roads(c)
    plan_zones(c)
    seed = random.Random(318)            # deterministic: the same city every run
    for name, fn in BUILDERS:
        fn(c, random.Random(f"{name}-{seed.random()}"))
    rep, fails = validate(c, args.strict_bounds)
    extra, moved = extra_lines(c)
    # subsets for crash bisection: districts, or a share of the brought blueprints
    only = (set(args.only.split(",")) | {"roads"}) if args.only else set(DISTRICTS)
    keep = [i for i, o in enumerate(c.objects) if o["tag"] in only]
    tag = ("-" + "-".join(sorted(only - {"roads"}))) if args.only else ""
    if args.part:
        k, n = (int(t) for t in args.part.split("/"))
        rows = sorted(budget([c.objects[i] for i in keep], data), key=lambda r: short(r[0]))
        total, acc, mine = sum(r[1] for r in rows) or 1.0, 0.0, set()
        for b, mb, cnt in rows:
            if min(n - 1, int((acc + mb / 2) / total * n)) == k - 1:
                mine.add(b)
            acc += mb
        keep = [i for i in keep if c.meta[i]["kind"] == "road" or c.objects[i]["bp"] in data.local or c.objects[i]["bp"] in mine]
        tag += f"-part{k}of{n}"
    objs = [c.objects[i] for i in keep]
    rows = budget(objs, data)
    mb = sum(r[1] for r in rows)
    count = {k: sum(1 for o in objs if o["tag"] == k) for k in DISTRICTS}
    out = [f"Dust Lake City XL v{VERSION}{tag}: {len(objs)} objects - " + ", ".join(f"{k} {v}" for k, v in count.items()),
           f"  Lakeshore Avenue v {c.v_ave:.2f}, Boulevard v {c.v_bs:.2f} / {c.v_bn:.2f} (their first cut's middle)"]
    out += ["  " + r for r in rep]
    free = sorted({short(o["bp"]) for o in objs if o["bp"] in data.local or short(o["bp"]) in GAME_HOLDS})
    out.append(f"  brought blueprints: {len(rows)}, ~{mb:.0f} MB estimated (keep well under 55 MB); free: Part5" + (", " + ", ".join(free) if free else ""))
    for b, m_, cnt in sorted(rows, key=lambda r: (-r[1], short(r[0]))):
        out.append(f"    {m_:3.1f} MB x{cnt:<3d} {short(b)}")
    kept20 = sum(1 for i in keep if c.meta[i].get("source") == "2.0")
    out.append(f"  2.0: {kept20} of its {len(base['objects'])} objects kept, {len(c.dropped)} dropped; extra lines {len(extra)} "
               f"(2.0's {len(base.get('extra', []))}" + (f" + physmove {moved}" if moved else "") + ")")
    why = {}
    for o, w_ in c.dropped:
        key = w_.split(" (")[0]
        key = "touches another kept building" if key.startswith("touches") else key
        why[key] = why.get(key, 0) + 1
    for w_, n_ in sorted(why.items(), key=lambda kv: -kv[1]):
        out.append(f"    dropped {n_:3d}: {w_}")
    out += ["  " + n_ for n_ in c.notes if not n_.startswith("turn ")]
    if fails:
        out.append(f"FAILED: {len(fails)} problems")
        out += ["  " + f for f in fails[:80]]
    print("\n".join(out))
    detail = [f"  {n_}" for n_ in c.notes if n_.startswith("turn ")] + \
             [f"  junction {a} / {b}: gap {g0 * 100:.1f}-{g1 * 100:.1f} cm, crown {s * 100:+.1f} cm over its edge" for a, b, g0, g1, s in c.junctions] + \
             [f"  dropped 2.0 {short(o['bp'])} at u {uv(o['x'], o['z'])[0]:.0f} v {uv(o['x'], o['z'])[1]:.0f}: {w_}" for o, w_ in c.dropped]
    with open(os.path.join(WORK, f"report{tag}.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(out + ["", "details:"] + detail) + "\n")
    preview(c, keep, os.path.join(WORK, f"preview{tag}.png"))
    if fails and not args.no_fail:
        sys.exit(f"{len(fails)} problems - the project is not written")
    path = args.out or (OUT if not tag else os.path.join(WORK, f"dust_lake_city_xl{tag}.json"))
    proj = project(c, objs, NAME + (f" {tag[1:]}" if tag else ""), extra)
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(proj, f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(path + ".tmp", path)
    print(f"wrote {os.path.relpath(path, ROOT)}")


if __name__ == "__main__":
    main()
