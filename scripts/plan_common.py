"""Shared helpers for the world plan (scripts/plan_*.py): heights, roads, areas, routing, drawing.

World: x east, z north, y up, metres. The county's grids (scripts/terrain.py): row r is z = -8192 + s*r,
column c is x = -8192 + s*c, value / 32 = metres, 0 = no terrain (outside the county).
Everything here is numpy + Pillow (no scipy, no matplotlib), so the distance transforms, the routing and
the contour lines are written out by hand.
"""
import heapq
import json
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GAME = os.path.join(ROOT, "data", "game")
EDITOR = os.path.join(ROOT, "data", "editor")
WORK = os.path.join(ROOT, "mods", "_work", "plan")
HALF = 8192.0
os.makedirs(WORK, exist_ok=True)

_cache = {}


# --- heights ---------------------------------------------------------------------------------------
def h8():
    """2048 x 2048 heights at 8 m (float32 metres, NaN = no terrain); row 0 is the south edge."""
    if "h8" not in _cache:
        a = np.fromfile(os.path.join(GAME, "terrain_8m.u16"), dtype="<u2").reshape(2048, 2048).astype(np.float32)
        a[a == 0] = np.nan
        _cache["h8"] = a / 32.0
    return _cache["h8"]


def h2():
    """8192 x 8192 heights at 2 m as a u16 memmap (value / 32 = metres, 0 = none)."""
    if "h2" not in _cache:
        _cache["h2"] = np.memmap(os.path.join(GAME, "terrain_2m.u16"), dtype="<u2", mode="r", shape=(8192, 8192))
    return _cache["h2"]


def height(x, z):
    """Bilinear height from the 2 m grid at world points (arrays or scalars); NaN off the terrain."""
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    g = h2()
    c = (x + HALF) / 2.0
    r = (z + HALF) / 2.0
    c0 = np.clip(np.floor(c).astype(int), 0, 8190)
    r0 = np.clip(np.floor(r).astype(int), 0, 8190)
    fc, fr = c - c0, r - r0
    v00 = g[r0, c0].astype(np.float64)
    v01 = g[r0, c0 + 1].astype(np.float64)
    v10 = g[r0 + 1, c0].astype(np.float64)
    v11 = g[r0 + 1, c0 + 1].astype(np.float64)
    bad = (v00 == 0) | (v01 == 0) | (v10 == 0) | (v11 == 0)
    v = (v00 * (1 - fc) * (1 - fr) + v01 * fc * (1 - fr) + v10 * (1 - fc) * fr + v11 * fc * fr) / 32.0
    return np.where(bad, np.nan, v)


def grid_xy(n=2048):
    """World x (columns) and z (rows) of an n x n county grid's samples."""
    s = 2 * HALF / n
    v = -HALF + s * np.arange(n)
    return v, v


def slope_deg(h, cell):
    gz, gx = np.gradient(h, cell)
    return np.degrees(np.arctan(np.hypot(gx, gz)))


def box_mean(a, k):
    """Mean over a (2k+1)^2 window (NaN-aware), by summed-area tables."""
    ok = ~np.isnan(a)
    v = np.where(ok, a, 0.0).astype(np.float64)

    def sat(m):
        s = np.zeros((m.shape[0] + 1, m.shape[1] + 1))
        s[1:, 1:] = m.cumsum(0).cumsum(1)
        return s

    S, N = sat(v), sat(ok.astype(np.float64))
    H, W = a.shape
    r0 = np.clip(np.arange(H) - k, 0, H)
    r1 = np.clip(np.arange(H) + k + 1, 0, H)
    c0 = np.clip(np.arange(W) - k, 0, W)
    c1 = np.clip(np.arange(W) + k + 1, 0, W)

    def win(s):
        return s[r1][:, c1] - s[r0][:, c1] - s[r1][:, c0] + s[r0][:, c0]

    n = win(N)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(n > 0, win(S) / n, np.nan)


def box_max(a, k):
    """Max over a (2k+1)^2 window (separable, NaN treated as -inf)."""
    v = np.where(np.isnan(a), -np.inf, a)
    out = v.copy()
    for d in range(1, k + 1):
        out[d:] = np.maximum(out[d:], v[:-d]); out[:-d] = np.maximum(out[:-d], v[d:])
    v2 = out.copy()
    for d in range(1, k + 1):
        out[:, d:] = np.maximum(out[:, d:], v2[:, :-d]); out[:, :-d] = np.maximum(out[:, :-d], v2[:, d:])
    return out


def box_min(a, k):
    return -box_max(-a, k)


# --- roads and areas -------------------------------------------------------------------------------
def roads():
    """The game's AI road network: [{p: [x, z, ...], y, off, road}] (4444 Bezier segments, sampled)."""
    if "roads" not in _cache:
        _cache["roads"] = json.load(open(os.path.join(EDITOR, "ai_roads.json"), encoding="utf-8"))
    return _cache["roads"]


def road_points(include_off=False, step=None):
    """All sampled points of the drivable roads as an (n, 2) array, with the segment index of each."""
    pts, seg = [], []
    for i, s in enumerate(roads()):
        # `off` marks 875 of the 1241 `__NoCollision__` segments (the AI's off-road routes); the name is the
        # sure sign - a new road must not end on one
        if (s["off"] or s["road"] == "__NoCollision__") and not include_off:
            continue
        p = np.array(s["p"], dtype=np.float64).reshape(-1, 2)
        pts.append(p)
        seg.append(np.full(len(p), i))
    return np.concatenate(pts), np.concatenate(seg)


def areas():
    if "areas" not in _cache:
        _cache["areas"] = json.load(open(os.path.join(EDITOR, "areas.json"), encoding="utf-8"))
    return _cache["areas"]


def in_poly(x, z, p):
    """Even-odd point-in-polygon for arrays of points; p is [x0, z0, x1, z1, ...]."""
    x = np.asarray(x, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    px, pz = np.array(p[0::2]), np.array(p[1::2])
    inside = np.zeros(x.shape, dtype=bool)
    j = len(px) - 1
    for i in range(len(px)):
        xi, zi, xj, zj = px[i], pz[i], px[j], pz[j]
        cond = ((zi > z) != (zj > z))
        with np.errstate(divide="ignore", invalid="ignore"):
            xint = (xj - xi) * (z - zi) / (zj - zi) + xi
        inside ^= cond & (x < xint)
        j = i
    return inside


def oob_hits(x, z):
    """Names of the areas whose out-of-bounds outlines contain the point."""
    out = []
    for a in areas():
        b = a.get("box")
        if not a["oobShapes"] or not b or not (b[0] - 1 <= x <= b[2] + 1 and b[1] - 1 <= z <= b[3] + 1):
            continue
        for s in a["oobShapes"]:
            if in_poly(np.array([x]), np.array([z]), s["p"])[0]:
                out.append(a["area"])
                break
    return out


def area_of(x, z):
    """The areas (sublevels with walls or bounds) whose outline box holds the point - a hint of which
    sublevel a new object would live in."""
    out = []
    for a in areas():
        b = a.get("box")
        if b and b[0] <= x <= b[2] and b[1] <= z <= b[3]:
            out.append(a["area"])
    return out


# --- distance to the roads (a chamfer transform, no scipy) ----------------------------------------
def road_mask(n=2048, include_off=False):
    pts, _ = road_points(include_off)
    s = 2 * HALF / n
    c = np.clip(((pts[:, 0] + HALF) / s).round().astype(int), 0, n - 1)
    r = np.clip(((pts[:, 1] + HALF) / s).round().astype(int), 0, n - 1)
    m = np.zeros((n, n), dtype=bool)
    m[r, c] = True
    return m


def distance(mask, cell):
    """Approximate Euclidean distance (metres) to the nearest True cell: a two-pass 3-4 chamfer."""
    INF = 1e9
    d = np.where(mask, 0.0, INF)
    a, b = 1.0, math.sqrt(2)
    H, W = d.shape
    for r in range(H):
        row = d[r]
        if r > 0:
            up = d[r - 1]
            row = np.minimum(row, up + a)
            row[1:] = np.minimum(row[1:], up[:-1] + b)
            row[:-1] = np.minimum(row[:-1], up[1:] + b)
        # left-to-right running min: row[i] = min(row[i], row[i-1] + a)
        idx = np.arange(W)
        row = np.minimum.accumulate(row - idx * a) + idx * a
        d[r] = row
    for r in range(H - 1, -1, -1):
        row = d[r]
        if r < H - 1:
            dn = d[r + 1]
            row = np.minimum(row, dn + a)
            row[1:] = np.minimum(row[1:], dn[:-1] + b)
            row[:-1] = np.minimum(row[:-1], dn[1:] + b)
        idx = np.arange(W)
        rev = row[::-1]
        rev = np.minimum.accumulate(rev - idx * a) + idx * a
        d[r] = rev[::-1]
    return d * cell


def nearest_road(x, z, include_off=False, named=None):
    """(distance, x, z, y, road name, segment index) of the nearest sampled road point."""
    pts, seg = road_points(include_off)
    d = np.hypot(pts[:, 0] - x, pts[:, 1] - z)
    i = int(np.argmin(d))
    s = roads()[int(seg[i])]
    return float(d[i]), float(pts[i, 0]), float(pts[i, 1]), float(s["y"]), s["road"], int(seg[i])


# --- routes --------------------------------------------------------------------------------------
def densify(poly, step=8.0):
    """A polyline [x, z, ...] resampled every `step` metres (start and end kept)."""
    p = np.array(poly, dtype=np.float64).reshape(-1, 2)
    out = [p[0]]
    for a, b in zip(p[:-1], p[1:]):
        L = float(np.hypot(*(b - a)))
        n = max(1, int(math.ceil(L / step)))
        for k in range(1, n + 1):
            out.append(a + (b - a) * k / n)
    return np.array(out)


def smooth_profile(y, k=3):
    """A road does not follow every 2 m bump: a running mean over 2k+1 samples (the ends held)."""
    if len(y) < 2 * k + 2:
        return y
    c = np.convolve(np.pad(y, k, mode="edge"), np.ones(2 * k + 1) / (2 * k + 1), mode="valid")
    return c


def profile(poly, step=8.0, smooth=3):
    """Stats of a route over the ground: length, heights, grades (of a lightly smoothed road line, as a
    road built on cuts and fills would be), curvature."""
    p = densify(poly, step)
    y = height(p[:, 0], p[:, 1])
    ok = ~np.isnan(y)
    if ok.sum() < 2:
        return {"length": 0.0, "valid": False}
    yi = np.interp(np.arange(len(y)), np.flatnonzero(ok), y[ok])
    ys = smooth_profile(yi, smooth)
    seg = np.hypot(*np.diff(p, axis=0).T)
    seg[seg == 0] = 1e-6
    g = np.abs(np.diff(ys)) / seg * 100
    # turn angle per sample -> radius
    v = np.diff(p, axis=0)
    ang = np.arctan2(v[:, 1], v[:, 0])
    da = np.abs((np.diff(ang) + np.pi) % (2 * np.pi) - np.pi)
    turn_total = float(np.degrees(da.sum()))
    L = float(seg.sum())
    return {
        "valid": True,
        "length": round(L, 0),
        "y_min": round(float(np.nanmin(yi)), 1), "y_max": round(float(np.nanmax(yi)), 1),
        "y_start": round(float(yi[0]), 1), "y_end": round(float(yi[-1]), 1),
        "climb": round(float(np.clip(np.diff(ys), 0, None).sum()), 0),
        "descent": round(float(np.clip(-np.diff(ys), 0, None).sum()), 0),
        "grade_max": round(float(g.max()), 1), "grade_p95": round(float(np.percentile(g, 95)), 1),
        "grade_mean": round(float(g.mean()), 1),
        "turn_deg_per_km": round(turn_total / max(L, 1) * 1000, 0),
        "no_terrain_frac": round(float((~ok).mean()), 3),
        "_xy": p, "_y": yi, "_ys": ys, "_g": g,
    }


def route(waypoints, max_grade=0.10, n=2048, box_pad=600, avoid=None, avoid_cost=0.0, floor=None):
    """A least-cost line over the 8 m grid through the waypoints: 16 directions, edges steeper than
    max_grade forbidden (so steep ground forces switchbacks), cost = length * (1 + 4 * grade/max_grade
    squared) so it prefers gentle lines, plus an optional penalty on cells of `avoid` (e.g. the existing
    roads, so a new road is a new road). Cells under `floor` (m) are closed: the heightfield holds no
    water, so the river valleys and the central basin are kept out by height. Returns the polyline
    [x, z, ...] in world metres.
    Searching per leg inside the legs' padded box keeps it fast."""
    # A road is built on cuts and fills: the grade is judged on the ground smoothed over 40 m (the 8 m
    # grid's bumps alone forced 5% roads over the flat lake bed into zigzags). Within 30 m of a waypoint
    # any grade goes: the junction's apron is graded by hand.
    if "h8s" not in _cache:
        _cache["h8s"] = box_mean(h8(), 2).astype(np.float32)
    H = _cache["h8s"]
    s = 2 * HALF / n
    moves = [(1, 0), (0, 1), (-1, 0), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1),
             (2, 1), (1, 2), (-1, 2), (-2, 1), (-2, -1), (-1, -2), (1, -2), (2, -1)]
    out = []
    for (ax, az), (bx, bz) in zip(waypoints[:-1], waypoints[1:]):
        x0, x1 = min(ax, bx) - box_pad, max(ax, bx) + box_pad
        z0, z1 = min(az, bz) - box_pad, max(az, bz) + box_pad
        c0, c1 = int(max(0, (x0 + HALF) / s)), int(min(n - 1, (x1 + HALF) / s))
        r0, r1 = int(max(0, (z0 + HALF) / s)), int(min(n - 1, (z1 + HALF) / s))
        sub = H[r0:r1 + 1, c0:c1 + 1]
        sav = None if avoid is None else avoid[r0:r1 + 1, c0:c1 + 1]
        hh, ww = sub.shape
        sc = (int(round((ax + HALF) / s)) - c0, int(round((az + HALF) / s)) - r0)
        gc = (int(round((bx + HALF) / s)) - c0, int(round((bz + HALF) / s)) - r0)
        dist = np.full((hh, ww), np.inf)
        prev = -np.ones((hh, ww), dtype=np.int64)
        dist[sc[1], sc[0]] = 0
        hx, hz = gc
        # A*: the straight distance to the goal is a lower bound of the cost (every edge costs >= its length)
        pq = [(s * math.hypot(hx - sc[0], hz - sc[1]), sc[0], sc[1])]
        while pq:
            f, c, r = heapq.heappop(pq)
            if (c, r) == gc:
                break
            d = dist[r, c]
            if f > d + s * math.hypot(hx - c, hz - r) + 1e-6:
                continue
            y0 = sub[r, c]
            for dc, dr in moves:
                cc, rr = c + dc, r + dr
                if not (0 <= cc < ww and 0 <= rr < hh):
                    continue
                y1 = sub[rr, cc]
                if np.isnan(y1) or (floor is not None and y1 < floor):
                    continue
                L = s * math.hypot(dc, dr)
                g = abs(y1 - y0) / L
                apron = math.hypot(cc - sc[0], rr - sc[1]) * s < 30 or math.hypot(cc - hx, rr - hz) * s < 30
                if g > max_grade and not apron:
                    continue
                w = L * (1 + 4 * (g / max_grade) ** 2)
                if sav is not None and sav[rr, cc]:
                    w += avoid_cost * L
                nd = d + w
                if nd < dist[rr, cc]:
                    dist[rr, cc] = nd
                    prev[rr, cc] = r * ww + c
                    heapq.heappush(pq, (nd + s * math.hypot(hx - cc, hz - rr), cc, rr))
        if not np.isfinite(dist[gc[1], gc[0]]):
            raise RuntimeError(f"no route under {max_grade:.0%} from {(ax, az)} to {(bx, bz)}")
        path = []
        cur = gc[1] * ww + gc[0]
        while cur >= 0:
            r, c = divmod(cur, ww)
            path.append((-HALF + s * (c + c0), -HALF + s * (r + r0)))
            if (c, r) == sc:
                break
            cur = prev[r, c]
        path.reverse()
        if out:
            path = path[1:]
        out.extend(path)
    return [v for q in out for v in q]


def simplify(poly, tol=6.0):
    """Douglas-Peucker on [x, z, ...]: the grid's stair steps out, the bends kept."""
    p = np.array(poly, dtype=np.float64).reshape(-1, 2)
    keep = np.zeros(len(p), dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(p) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        a, b = p[i], p[j]
        ab = b - a
        L = np.hypot(*ab) or 1e-9
        w = p[i + 1:j] - a
        d = np.abs(ab[0] * w[:, 1] - ab[1] * w[:, 0]) / L
        k = int(np.argmax(d))
        if d[k] > tol:
            keep[i + 1 + k] = True
            stack += [(i, i + 1 + k), (i + 1 + k, j)]
    q = p[keep]
    return [round(float(v), 1) for v in q.reshape(-1)]


def chaikin(poly, n=2):
    """Corner cutting: a drivable line from a simplified one (ends kept)."""
    p = np.array(poly, dtype=np.float64).reshape(-1, 2)
    for _ in range(n):
        q = [p[0]]
        for a, b in zip(p[:-1], p[1:]):
            q += [0.75 * a + 0.25 * b, 0.25 * a + 0.75 * b]
        q.append(p[-1])
        p = np.array(q)
    return [round(float(v), 1) for v in p.reshape(-1)]


def min_radius(poly):
    """The tightest bend's radius (m) from the circumcircles of consecutive points of a resampled line."""
    p = densify(poly, 10.0)
    best = float("inf")
    for i in range(2, len(p) - 2):
        a, b, c = p[i - 2], p[i], p[i + 2]
        ab, bc, ca = np.hypot(*(b - a)), np.hypot(*(c - b)), np.hypot(*(a - c))
        u, w = b - a, c - a
        area2 = abs(u[0] * w[1] - u[1] * w[0])
        if area2 < 1e-6:
            continue
        R = ab * bc * ca / (2 * area2)
        best = min(best, R)
    return round(best, 0)


# --- drawing -------------------------------------------------------------------------------------
def font(size, bold=False):
    for f in (("arialbd.ttf" if bold else "arial.ttf"), "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            pass
    return ImageFont.load_default()


class View:
    """A north-up picture of a world box [x0, x1] x [z0, z1] at `px` pixels per metre."""

    def __init__(self, x0, z0, x1, z1, width):
        self.x0, self.z0, self.x1, self.z1 = x0, z0, x1, z1
        self.W = int(width)
        self.k = self.W / (x1 - x0)
        self.H = int(round((z1 - z0) * self.k))

    def px(self, x, z):
        return (x - self.x0) * self.k, (self.z1 - z) * self.k

    def pts(self, poly):
        p = np.array(poly, dtype=np.float64).reshape(-1, 2)
        return [self.px(x, z) for x, z in p]

    def sample(self, step_m=None):
        """Heights under each pixel (from the 2 m grid when zoomed in, else the 8 m one)."""
        xs = self.x0 + (np.arange(self.W) + 0.5) / self.k
        zs = self.z1 - (np.arange(self.H) + 0.5) / self.k
        X, Z = np.meshgrid(xs, zs)
        if 1 / self.k < 6:
            return height(X, Z)
        A = h8()
        c = np.clip(((X + HALF) / 8).astype(int), 0, 2047)
        r = np.clip(((Z + HALF) / 8).astype(int), 0, 2047)
        return A[r, c]


def hillshade(h, cell, az=315, alt=45):
    z = np.nan_to_num(h, nan=np.nanmin(h) if np.isfinite(np.nanmin(h)) else 0)
    gz, gx = np.gradient(z, cell)
    # image rows go south: flip the z gradient
    gz = -gz
    slope = np.arctan(np.hypot(gx, gz))
    aspect = np.arctan2(-gx, gz)
    a, e = math.radians(az), math.radians(alt)
    sh = np.sin(e) * np.cos(slope) + np.cos(e) * np.sin(slope) * np.cos(a - aspect)
    return np.clip(sh, 0, 1)


def terrain_rgb(h, cell, lo=None, hi=None):
    """Hypsometric tint (desert palette) times a hillshade: readable heights at a glance."""
    ok = ~np.isnan(h)
    lo = np.nanmin(h) if lo is None else lo
    hi = np.nanmax(h) if hi is None else hi
    t = np.clip((np.nan_to_num(h, nan=lo) - lo) / max(hi - lo, 1), 0, 1)
    stops = np.array([[0.00, 70, 110, 95], [0.15, 150, 160, 110], [0.35, 205, 185, 135],
                      [0.55, 185, 140, 95], [0.75, 150, 110, 90], [0.90, 200, 195, 190], [1.0, 250, 250, 250]])
    rgb = np.stack([np.interp(t, stops[:, 0], stops[:, i]) for i in (1, 2, 3)], -1)
    sh = hillshade(h, cell)
    rgb = rgb * (0.35 + 0.85 * sh[..., None])
    rgb[~ok] = (18, 24, 38)
    return np.clip(rgb, 0, 255).astype(np.uint8)


def contour_mask(h, interval):
    """Pixels where the height crosses a multiple of `interval` (raster contour lines)."""
    b = np.floor(np.nan_to_num(h, nan=-1e6) / interval)
    m = np.zeros(h.shape, dtype=bool)
    m[:, 1:] |= b[:, 1:] != b[:, :-1]
    m[1:, :] |= b[1:, :] != b[:-1, :]
    m &= ~np.isnan(h)
    return m, b


def save(img, name):
    path = os.path.join(WORK, name)
    img.save(path, optimize=True)
    return path


# --- how detailed the ground is --------------------------------------------------------------------
def detail():
    """64 x 64 (256 m tiles, row 0 south): the size of the finest terrain node with a heightfield over each
    tile - 256 m nodes carry 2 m samples (the play area's detail), 512 m 4 m, ... 8192 m 64 m (backdrop).
    Where only coarse nodes exist the ground is the far view: building there means bringing the detail
    with it, so the plan scores sites by this. Cached in mods/_work/plan/detail.npy."""
    path = os.path.join(WORK, "detail.npy")
    if os.path.exists(path):
        return np.load(path)
    import sys
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import terrain
    tree = open(os.path.join(terrain.TERRAIN, "tree.bin"), "rb").read()
    records = terrain.table(tree)
    pos = terrain.nodes(records)
    best = np.full((64, 64), 99999.0)
    for (size, g, extra, flags), (x0, z0, sz) in zip(records, pos):
        p = os.path.join(terrain.TERRAIN, "chunks", f"{g}.bin")
        if not os.path.exists(p) or os.path.getsize(p) == 33800:
            continue
        c0, r0 = int((x0 + HALF) / 256), int((z0 + HALF) / 256)
        n = max(1, int(sz / 256))
        blk = best[r0:r0 + n, c0:c0 + n]
        np.minimum(blk, sz, out=blk)
    np.save(path, best)
    return best


def detail_at(x, z):
    d = detail()
    return float(d[int(np.clip((z + HALF) // 256, 0, 63)), int(np.clip((x + HALF) // 256, 0, 63))])


# --- streaming zones (03.12: data/editor/stream_zones.json) ---------------------------------------
def zones():
    if "zones" not in _cache:
        _cache["zones"] = json.load(open(os.path.join(EDITOR, "stream_zones.json"), encoding="utf-8"))["zones"]
    return _cache["zones"]


def zone_at(x, z):
    """The streaming zone (id) over a point, or None: a place in no zone has its sublevels' objects (and a
    mod's road parts) unloaded, so new ground there needs a zone outline drawn over it (`zoneshape`)."""
    for zn in zones():
        p = [v for q in zn["outline"] for v in q]
        if in_poly(np.array([x]), np.array([z]), p)[0]:
            return zn["id"]
    return None


def nearest_zone(x, z):
    """(distance m, zone id, its sublevels) of the nearest zone outline vertex/edge."""
    best = (1e18, None, None)
    for zn in zones():
        q = np.array(zn["outline"], dtype=np.float64)
        a, b = q, np.roll(q, -1, axis=0)
        ab = b - a
        t = np.clip(((x - a[:, 0]) * ab[:, 0] + (z - a[:, 1]) * ab[:, 1]) / np.maximum((ab ** 2).sum(1), 1e-9), 0, 1)
        d = np.hypot(a[:, 0] + t * ab[:, 0] - x, a[:, 1] + t * ab[:, 1] - z).min()
        if zone_at(x, z) == zn["id"]:
            d = 0.0
        if d < best[0]:
            best = (float(d), zn["id"], zn["sublevels"])
    return best


def zone_share(poly):
    """The share of a polyline's length that lies in some streaming zone."""
    p = densify(poly, 25.0)
    inside = np.zeros(len(p), dtype=bool)
    for zn in zones():
        inside |= in_poly(p[:, 0], p[:, 1], [v for q in zn["outline"] for v in q])
    return round(float(inside.mean()), 2)


def route2(waypoints, max_grade=0.10, cell=16.0, box_pad=900, avoid=None, avoid_cost=0.0, floor=None,
           hairpin_cost=250.0, apron=40.0):
    """Like `route`, but steered: the search state is (cell, heading), so turning costs - a bend of 22.5
    degrees 4 m, 45 degrees 16 m, a hairpin (over 90 degrees) `hairpin_cost` m - and the line comes out
    as a road a car can follow: long legs, switchbacks only where the grade leaves no other way (the 8 m
    router's lines climbed terraces in 10 m zigzags). A 16 m grid over the ground smoothed over 40 m,
    32 headings."""
    k = int(round(cell / 8.0))
    # 32 headings (moves up to (3, 2)): a road across a steep face must run within a few degrees of its
    # contours, and 16 headings leave up to 13 degrees off them (no 10% line on a 45% face)
    base = {(1, 0), (3, 1), (2, 1), (3, 2), (1, 1), (2, 3), (1, 2), (1, 3)}
    mv = set()
    for dc, dr in base:
        for sx in (1, -1):
            for sz in (1, -1):
                mv.add((dc * sx, dr * sz))
                mv.add((dr * sx, dc * sz))
    moves = sorted(mv, key=lambda m: math.atan2(m[1], m[0]))
    ang = [math.atan2(dr, dc) for dc, dr in moves]
    nd_ = len(moves)
    tcost = []
    for i in range(nd_):
        row = []
        for j in range(nd_):
            a = abs((ang[j] - ang[i] + math.pi) % (2 * math.pi) - math.pi)
            deg = math.degrees(a)
            row.append(0.0 if deg < 1 else hairpin_cost if deg > 95 else 16.0 * (deg / 45.0) ** 2)
        tcost.append(row)
    # Only the road's two ends get an apron (a junction is graded by hand); a waypoint in between is
    # moved to the gentlest ground within 100 m, so no leg starts or ends on a steep face (an apron at
    # every waypoint let 58 m moves at 68% through on the escarpment)
    if "h8s9" not in _cache:
        _cache["h8s9"] = box_mean(h8(), 4).astype(np.float32)
    if "slope9" not in _cache:
        _cache["slope9"] = slope_deg(_cache["h8s9"], 8.0)
    SL = _cache["slope9"]
    wps = [tuple(waypoints[0])]
    for x, z in waypoints[1:-1]:
        r, c = int((z + HALF) / 8), int((x + HALF) / 8)
        win = SL[r - 12:r + 13, c - 12:c + 13]
        dr_, dc_ = np.unravel_index(int(np.nanargmin(np.where(np.isnan(win), 99, win))), win.shape)
        wps.append((-HALF + 8 * (c - 12 + dc_), -HALF + 8 * (r - 12 + dr_)))
    wps.append(tuple(waypoints[-1]))
    out = []
    nlegs = len(wps) - 1
    for leg, ((ax, az), (bx, bz)) in enumerate(zip(wps[:-1], wps[1:])):
        x0, x1 = min(ax, bx) - box_pad, max(ax, bx) + box_pad
        z0, z1 = min(az, bz) - box_pad, max(az, bz) + box_pad
        c0, c1 = int(max(0, (x0 + HALF) / 8)), int(min(2047, (x1 + HALF) / 8))
        r0, r1 = int(max(0, (z0 + HALF) / 8)), int(min(2047, (z1 + HALF) / 8))
        if "h8s9" not in _cache:
            _cache["h8s9"] = box_mean(h8(), 4).astype(np.float32)
        sub = _cache["h8s9"][r0:r1 + 1:k, c0:c1 + 1:k]       # the same ground as the moves' check below
        sav = None if avoid is None else avoid[r0:r1 + 1:k, c0:c1 + 1:k]
        hh, ww = sub.shape
        # Which moves may be taken from each cell: the ground under a move (they reach 58 m) must stay
        # within 3 m of the move's straight line - the cut or fill a road bed takes. Checking only the
        # ends let lines hop over the badlands' gullies (30% p95 measured on such a line); checking each
        # 8 m step's grade fails on the cells' rounding (+-4 m across a 30% face is 15% of noise).
        # The ground: smoothed over 72 m, the road's alignment.
        if "h8s9" not in _cache:
            _cache["h8s9"] = box_mean(h8(), 4).astype(np.float32)
        fine = _cache["h8s9"][r0:r1 + 1, c0:c1 + 1]
        FH, FW = fine.shape
        R = (np.arange(hh) * k)[:, None]
        C = (np.arange(ww) * k)[None, :]
        okm = []
        for dc, dr in moves:
            m = max(abs(dc), abs(dr)) * k
            ys_ = []
            inside = np.ones((hh, ww), dtype=bool)
            for i in range(0, m + 1):
                rr_ = R + int(round(i / m * dr * k))
                cc_ = C + int(round(i / m * dc * k))
                inside &= (rr_ >= 0) & (rr_ < FH) & (cc_ >= 0) & (cc_ < FW)
                ys_.append(fine[np.clip(rr_, 0, FH - 1), np.clip(cc_, 0, FW - 1)])
            dev = np.zeros((hh, ww), dtype=np.float32)
            for i in range(1, m):
                dev = np.maximum(dev, np.abs(ys_[i] - (ys_[0] + (ys_[m] - ys_[0]) * i / m)))
            ok = inside & (np.nan_to_num(dev, nan=99.0) <= 3.0)
            okm.append(ok)

        def to_cell(x, z):
            return (int(round(((x + HALF) / 8 - c0) / k)), int(round(((z + HALF) / 8 - r0) / k)))

        sc, gc = to_cell(ax, az), to_cell(bx, bz)
        INF = float("inf")
        dist = {}
        prev = {}
        pq = []
        for d0 in range(nd_):
            st = (sc[0], sc[1], d0)
            dist[st] = 0.0
            heapq.heappush(pq, (cell * math.hypot(gc[0] - sc[0], gc[1] - sc[1]), 0.0, st))
        goal = None
        while pq:
            f, dcur, st = heapq.heappop(pq)
            if dcur > dist.get(st, INF) + 1e-9:
                continue
            c, r, di = st
            if (c, r) == gc:
                goal = st
                break
            y0 = sub[r, c]
            for dj, (dc, dr) in enumerate(moves):
                cc, rr = c + dc, r + dr
                if not (0 <= cc < ww and 0 <= rr < hh):
                    continue
                y1 = sub[rr, cc]
                if np.isnan(y1) or (floor is not None and y1 < floor):
                    continue
                Lm = cell * math.hypot(dc, dr)
                g = abs(float(y1) - float(y0)) / Lm
                near = ((leg == 0 and math.hypot(cc - sc[0], rr - sc[1]) * cell < apron)
                        or (leg == nlegs - 1 and math.hypot(cc - gc[0], rr - gc[1]) * cell < apron))
                if (g > max_grade or not okm[dj][r, c]) and not near:
                    continue
                w = Lm * (1 + 3 * (min(g, max_grade) / max_grade) ** 2) + tcost[di][dj]
                if sav is not None and sav[rr, cc]:
                    w += avoid_cost * Lm
                ns = (cc, rr, dj)
                nd = dcur + w
                if nd < dist.get(ns, INF):
                    dist[ns] = nd
                    prev[ns] = st
                    heapq.heappush(pq, (nd + cell * math.hypot(gc[0] - cc, gc[1] - rr), nd, ns))
        if goal is None:
            raise RuntimeError(f"no route under {max_grade:.0%} from {(ax, az)} to {(bx, bz)}")
        path = []
        st = goal
        while st is not None:
            c, r, _ = st
            path.append((-HALF + 8 * (c0 + c * k), -HALF + 8 * (r0 + r * k)))
            st = prev.get(st)
        path.reverse()
        path[0], path[-1] = (ax, az), (bx, bz)
        if out:
            path = path[1:]
        out.extend(path)
    return [v for q in out for v in q]


def design_profile(poly, step=8.0):
    """The built road's heights along a line: the ground smoothed over 72 m (the field `route2` lays its
    grades on), bilinear. The difference to the real ground is the heightfield's cut (+) or fill (-)."""
    if "h8s9" not in _cache:
        _cache["h8s9"] = box_mean(h8(), 4).astype(np.float32)
    F = _cache["h8s9"]
    q = densify(poly, step)
    c = (q[:, 0] + HALF) / 8
    r = (q[:, 1] + HALF) / 8
    c0 = np.clip(np.floor(c).astype(int), 0, 2046)
    r0 = np.clip(np.floor(r).astype(int), 0, 2046)
    fc, fr = c - c0, r - r0
    y = (F[r0, c0] * (1 - fc) * (1 - fr) + F[r0, c0 + 1] * fc * (1 - fr) + F[r0 + 1, c0] * (1 - fc) * fr
         + F[r0 + 1, c0 + 1] * fc * fr)
    return q, y.astype(np.float64)


def field_at(x, z):
    """The 72 m smoothed ground (route2's field) at points, bilinear."""
    if "h8s9" not in _cache:
        _cache["h8s9"] = box_mean(h8(), 4).astype(np.float32)
    F = _cache["h8s9"]
    c = (np.asarray(x, dtype=np.float64) + HALF) / 8
    r = (np.asarray(z, dtype=np.float64) + HALF) / 8
    c0 = np.clip(np.floor(c).astype(int), 0, 2046)
    r0 = np.clip(np.floor(r).astype(int), 0, 2046)
    fc, fr = c - c0, r - r0
    return (F[r0, c0] * (1 - fc) * (1 - fr) + F[r0, c0 + 1] * fc * (1 - fr) + F[r0 + 1, c0] * (1 - fc) * fr
            + F[r0 + 1, c0 + 1] * fc * fr).astype(np.float64)


def road3d(raw, passes=1):
    """A router line made a road: heights from the field at its vertices (the road runs straight in height
    between them - each move's grade is under the limit, the ground under it within 3 m: the cut/fill),
    corners cut by Chaikin in x, z and y together. Returns (n, 3)."""
    p = np.array(raw, dtype=np.float64).reshape(-1, 2)
    keep = [0] + [i for i in range(1, len(p) - 1)
                  if abs((p[i, 0] - p[i - 1, 0]) * (p[i + 1, 1] - p[i, 1]) - (p[i, 1] - p[i - 1, 1]) * (p[i + 1, 0] - p[i, 0])) > 1e-6] + [len(p) - 1]
    p = p[keep]
    P = np.c_[p, field_at(p[:, 0], p[:, 1])]
    for _ in range(passes):
        q = [P[0]]
        for a, b in zip(P[:-1], P[1:]):
            q += [0.75 * a + 0.25 * b, 0.25 * a + 0.75 * b]
        q.append(P[-1])
        P = np.array(q)
    return P


def densify3(P, step=8.0):
    out = [P[0]]
    for a, b in zip(P[:-1], P[1:]):
        L = float(np.hypot(*(b[:2] - a[:2])))
        n = max(1, int(math.ceil(L / step)))
        for k in range(1, n + 1):
            out.append(a + (b - a) * k / n)
    return np.array(out)
