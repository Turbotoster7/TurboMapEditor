"""The world plan's survey: the county's terrain read for places to build (towns, drag strips, lookouts,
jumps, shortcuts), inside and outside today's play area.

    python -I scripts/plan_survey.py            -> mods/_work/plan/survey.json and survey_*.png

What each search looks for (a designer's rules of thumb, written as numbers):

- town sites: a 400 m square where >= 85% of the ground is under 5 degrees and the heights span <= 25 m,
  then the flat patch around it grown (under 5 degrees, within 15 m of the centre's height, 1 km at
  most): its area and width are what a town of 300-800 m needs
- drag strips: straight lines over ground that stays within +-3 m of the start for >= 1 km
- lookouts: summits standing >= 80 m over the ground 500 m around, scored by how much of the road
  network (km) is in sight from 2 m over the top (line of sight over the 8 m grid)
- jumps: edges where the ground falls >= 12 m within 40 m after a run-up of >= 120 m under 6 degrees,
  with a landing slope under 20 degrees: a natural kicker, or a place for a pitched road part
- shortcuts: pairs of road points 250 m-2.2 km apart whose way round by road is >= 2.5 times the
  straight line (and >= 900 m longer), where a line under 10% grade exists over the ground: the
  network's missing links, i.e. escape routes from a pursuit (the cops' AI does not know them)
Water: the heightfield holds no water. The sea floor is a flat 11.6 m (south-west); the river valleys
run 20-60 m (north, south); the central basin is flat at ~100 m under an 85 m high bridge (probably a
lake). Sites under 120 m are flagged `water?` and kept out of the searches.
"""
import heapq
import json
import math
import os
import sys
import time

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))     # python -I leaves the script's folder out
import plan_bounds as pb  # noqa: E402
import plan_common as pc  # noqa: E402

N, S = 2048, 8.0
WATER_Y = 120.0


def cell(x, z):
    return int(np.clip((z + pc.HALF) / S, 0, N - 1)), int(np.clip((x + pc.HALF) / S, 0, N - 1))


def world(r, c):
    return -pc.HALF + S * c, -pc.HALF + S * r


def layers():
    """Slope, local relief and the distance to the roads, cached in the work folder."""
    path = os.path.join(pc.WORK, "layers.npz")
    if os.path.exists(path):
        z = np.load(path)
        return {k: z[k] for k in z.files}
    H = pc.h8()
    sl = pc.slope_deg(H, S)
    t = time.time()
    dist = pc.distance(pc.road_mask(), S)
    print(f"distance transform {time.time() - t:.1f} s")
    rel500 = pc.box_max(H, 31) - pc.box_min(H, 31)      # heights spanned 500 m around
    out = {"slope": sl.astype(np.float32), "dist": dist.astype(np.float32), "rel500": rel500.astype(np.float32)}
    np.savez_compressed(path, **out)
    return out


def describe(x, z, L):
    r, c = cell(x, z)
    near = pc.nearest_road(x, z)
    return {
        "y": round(float(pc.height(x, z)), 1),
        "road_dist": round(near[0], 0), "road_at": [round(near[1], 1), round(near[2], 1)],
        "road_y": near[3], "road_name": near[4] or "(unnamed)",
        "bounds": pb.status_at(x, z), "areas": pc.area_of(x, z)[:4],
        "terrain_node_m": pc.detail_at(x, z),
    }


# --- town sites ------------------------------------------------------------------------------------
def towns(L, k=25):
    H = pc.h8()
    flat = (L["slope"] < 5) & ~np.isnan(H)
    frac = pc.box_mean(flat.astype(np.float32), k)
    span = pc.box_max(H, k) - pc.box_min(H, k)
    ok = (frac >= 0.85) & (span <= 25) & (np.nan_to_num(H) > WATER_Y)
    score = np.where(ok, frac, 0)
    picks = []
    taken = np.zeros((N, N), dtype=bool)
    order = np.argsort(-score, axis=None)
    for idx in order[:200000]:
        if score.flat[idx] <= 0:
            break
        r, c = divmod(int(idx), N)
        if taken[r, c]:
            continue
        # grow the flat patch from the centre
        y0 = H[r, c]
        R = 125                                                    # 1 km
        r0, r1, c0, c1 = max(0, r - R), min(N, r + R + 1), max(0, c - R), min(N, c + R + 1)
        sub = flat[r0:r1, c0:c1] & (np.abs(H[r0:r1, c0:c1] - y0) <= 15)
        seed = np.zeros_like(sub)
        seed[r - r0, c - c0] = True
        patch = pb.flood(seed, sub)
        area = patch.sum() * S * S
        rr, cc = np.nonzero(patch)
        # the patch's width: the smaller side of its oriented extent (PCA)
        xy = np.stack([cc, rr], 1).astype(float) * S
        ev = np.linalg.eigvalsh(np.cov(xy.T)) if len(xy) > 3 else np.array([0, 0])
        width = 4 * math.sqrt(max(ev[0], 0))
        length = 4 * math.sqrt(max(ev[1], 0))
        x, z = world(r, c)
        picks.append({"x": round(x, 0), "z": round(z, 0), "flat_frac_400m": round(float(frac[r, c]), 2),
                      "span_400m": round(float(span[r, c]), 1), "patch_km2": round(area / 1e6, 2),
                      "patch_len_m": round(length, 0), "patch_width_m": round(width, 0)})
        taken[max(0, r - 150):r + 150, max(0, c - 150):c + 150] = True     # 1.2 km apart
        if len(picks) >= 60:
            break
    return picks


# --- drag strips -------------------------------------------------------------------------------------
def drag_strips(L):
    """Vectorised over start points (every 64 m on flat ground): per heading, walk both ways while the
    ground stays flat and within 3 m of the start."""
    H = pc.h8()
    Hn = np.nan_to_num(H, nan=-1e6)
    flat = (L["slope"] < 3) & (Hn > WATER_Y)
    rr, cc = np.nonzero(flat[::8, ::8])
    rr, cc = rr * 8, cc * 8
    y0 = Hn[rr, cc]
    best_len = np.zeros(len(rr))
    best = [None] * len(rr)
    for a in range(0, 180, 6):
        dx, dz = math.cos(math.radians(a)), math.sin(math.radians(a))
        runs = []
        for sgn in (1, -1):
            alive = np.ones(len(rr), dtype=bool)
            run = np.zeros(len(rr), dtype=int)
            for k in range(1, 400):
                r2 = np.round(rr + sgn * dz * k).astype(int)
                c2 = np.round(cc + sgn * dx * k).astype(int)
                inside = (r2 >= 0) & (r2 < N) & (c2 >= 0) & (c2 < N)
                r2c, c2c = np.clip(r2, 0, N - 1), np.clip(c2, 0, N - 1)
                ok = inside & flat[r2c, c2c] & (np.abs(Hn[r2c, c2c] - y0) <= 3)
                alive &= ok
                run += alive
                if not alive.any():
                    break
            runs.append(run)
        Lm = (runs[0] + runs[1]) * S
        better = Lm > best_len
        for i in np.flatnonzero(better):
            best[i] = (dx, dz, int(runs[0][i]), int(runs[1][i]))
        best_len = np.maximum(best_len, Lm)
    cand = []
    for i in np.flatnonzero(best_len >= 1000):
        dx, dz, f, bk = best[i]
        xa, za = world(rr[i] - dz * bk, cc[i] - dx * bk)
        xb, zb = world(rr[i] + dz * f, cc[i] + dx * f)
        cand.append({"len": float(best_len[i]), "a": [round(xa), round(za)], "b": [round(xb), round(zb)], "y": round(float(y0[i]), 1)})
    cand.sort(key=lambda b: -b["len"])
    out = []
    for b in cand:
        mx, mz = (b["a"][0] + b["b"][0]) / 2, (b["a"][1] + b["b"][1]) / 2
        if all(math.hypot(mx - (o["a"][0] + o["b"][0]) / 2, mz - (o["a"][1] + o["b"][1]) / 2) > 1500 for o in out):
            b["bounds"] = pb.status_along([*b["a"], *b["b"]])
            out.append(b)
        if len(out) >= 15:
            break
    return out


# --- lookouts ---------------------------------------------------------------------------------------
def visible_road_km(x, z, eye=2.0, radius=5000.0):
    """How much of the road network can be seen from 2 m over (x, z): line of sight over the 8 m grid
    to each road sample (one every ~25 m)."""
    H = pc.h8()
    pts, _ = pc.road_points()
    pts = pts[::40]
    d = np.hypot(pts[:, 0] - x, pts[:, 1] - z)
    pts = pts[(d < radius) & (d > 50)]
    y0 = float(pc.height(x, z)) + eye
    seen = 0
    for px, pz in pts:
        D = math.hypot(px - x, pz - z)
        n = int(D / 16)
        t = np.linspace(0, 1, n + 2)[1:-1]
        xs, zs = x + (px - x) * t, z + (pz - z) * t
        g = H[np.clip(((zs + pc.HALF) / S).astype(int), 0, N - 1), np.clip(((xs + pc.HALF) / S).astype(int), 0, N - 1)]
        yt = float(pc.height(px, pz)) + 1.0
        sight = y0 + (yt - y0) * t
        if not np.any(np.nan_to_num(g, nan=-1e9) > sight + 0.5):
            seen += 1
    # each kept sample stands for ~25 m of road (40 samples of ~0.6 m spacing... measured below)
    return seen


def lookouts(L):
    H = pc.h8()
    top = pc.box_max(H, 40)                       # 320 m around
    low = pc.box_min(H, 62)                       # 500 m around
    peak = (H >= top - 1e-3) & ((H - low) >= 80) & ~np.isnan(H)
    rr, cc = np.nonzero(peak)
    cand = []
    for r, c in zip(rr, cc):
        x, z = world(r, c)
        if L["dist"][r, c] > 3000:
            continue
        cand.append((float(H[r, c] - low[r, c]), x, z))
    cand.sort(reverse=True)
    # one sample stands for this much road
    pts, _ = pc.road_points()
    seg_len = float(np.median(np.hypot(*np.diff(pts, axis=0).T))) * 40
    out = []
    for prom, x, z in cand[:120]:
        if any(math.hypot(x - o["x"], z - o["z"]) < 700 for o in out):
            continue
        v = visible_road_km(x, z) * seg_len / 1000
        out.append({"x": round(x), "z": round(z), "y": round(float(pc.height(x, z)), 0), "prominence": round(prom, 0),
                    "road_km_in_sight": round(v, 1), "road_dist": round(float(L["dist"][cell(x, z)]), 0)})
    out.sort(key=lambda o: -o["road_km_in_sight"])
    return out


# --- jumps ------------------------------------------------------------------------------------------
def jumps(L):
    """Vectorised over lips (every 24 m, gentle ground, within 2.5 km of a road): per heading, a run-up
    of 120 m behind, a fall of >= 12 m within 40 m ahead, a landing under 20 degrees at 72 m."""
    H = pc.h8()
    Hn = np.nan_to_num(H, nan=1e6)
    sl = L["slope"]
    gentle = (sl < 6) & ~np.isnan(H)
    rr, cc = np.nonzero((gentle & (L["dist"] < 2500) & (Hn > WATER_Y))[::3, ::3])
    rr, cc = rr * 3, cc * 3
    y0 = Hn[rr, cc]

    def at(r, c):
        r, c = np.clip(np.round(r).astype(int), 0, N - 1), np.clip(np.round(c).astype(int), 0, N - 1)
        return r, c

    out = []
    for a in range(0, 360, 15):
        dx, dz = math.sin(math.radians(a)), math.cos(math.radians(a))     # heading from north, clockwise
        ok = np.ones(len(rr), dtype=bool)
        for k in range(1, 16):
            r2, c2 = at(rr - dz * k, cc - dx * k)
            ok &= gentle[r2, c2] & (Hn[r2, c2] - y0 <= 6)
        r5, c5 = at(rr + dz * 5, cc + dx * 5)
        drop = y0 - Hn[r5, c5]
        r9, c9 = at(rr + dz * 9, cc + dx * 9)
        r14, c14 = at(rr + dz * 14, cc + dx * 14)
        ok &= (drop >= 12) & (drop <= 45) & (sl[r9, c9] <= 20) & (Hn[r9, c9] > WATER_Y) & (sl[r14, c14] < 10)
        for i in np.flatnonzero(ok):
            x, z = world(rr[i], cc[i])
            out.append({"x": round(x), "z": round(z), "y": round(float(y0[i]), 0), "drop_40m": round(float(drop[i]), 0),
                        "heading_deg": a, "road_dist": round(float(L["dist"][rr[i], cc[i]]))})
    out.sort(key=lambda o: -o["drop_40m"])
    picked = []
    for o in out:
        if all(math.hypot(o["x"] - p["x"], o["z"] - p["z"]) > 800 for p in picked):
            o["bounds"] = pb.status_at(o["x"], o["z"])
            picked.append(o)
        if len(picked) >= 25:
            break
    return picked


# --- shortcuts --------------------------------------------------------------------------------------
G = 12.0                                  # the road graph's cell (m)


def road_graph(include_off=False):
    """The network as a graph of 12 m cells: the AI segments' ends do not meet exactly (side roads join
    mid-segment), so the sampled roads are rasterised and neighbouring cells joined - unless their road
    heights differ by more than 15 m (a bridge over a road is no junction; the segments carry one
    height each, so a slope needs that much slack: 6 m left 201 pieces, 15 m 28)."""
    cells = {}
    for s in pc.roads():
        if s["off"] and not include_off:
            continue
        q = pc.densify(s["p"], 4.0)
        # a segment carries one height (its mean): on a slope the ground is the better guess, on a
        # bridge or in a cutting the segment's own
        g = pc.height(q[:, 0], q[:, 1])
        yy = np.where(np.abs(np.nan_to_num(g, nan=-1e6) - s["y"]) < 8, g, s["y"])
        for (x, z), y in zip(q, yy):
            k = (int((x + pc.HALF) // G), int((z + pc.HALF) // G))
            cells.setdefault(k, []).append(float(y))
    keys = list(cells)
    idx = {k: i for i, k in enumerate(keys)}
    ys = np.array([float(np.mean(cells[k])) for k in keys])
    pos = np.array([(-pc.HALF + G * (k[0] + 0.5), -pc.HALF + G * (k[1] + 0.5)) for k in keys])
    adj = [[] for _ in keys]
    for k, i in idx.items():
        for dc in (-1, 0, 1):
            for dr in (-1, 0, 1):
                j = idx.get((k[0] + dc, k[1] + dr))
                if j is not None and j != i and abs(ys[i] - ys[j]) < 15:
                    adj[i].append((j, G * math.hypot(dc, dr)))
    return pos, ys, adj, idx


def dijkstra(adj, src, cutoff):
    dist = {src: 0.0}
    pq = [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, 1e18) or d > cutoff:
            continue
        for v, w in adj[u]:
            nd = d + w
            if nd < dist.get(v, 1e18):
                dist[v] = nd
                heapq.heappush(pq, (nd, v))
    return dist


def shortcuts(L):
    pos, ys, adj, _ = road_graph()
    pos_o, _, adj_o, idx_o = road_graph(include_off=True)
    ground = pc.height(pos[:, 0], pos[:, 1])
    on_ground = np.abs(ys - ground) < 4                 # not a bridge or a tunnel
    good = np.flatnonzero(on_ground & (ys > WATER_Y))
    rng = np.random.default_rng(1)
    src = rng.choice(good, size=min(700, len(good)), replace=False)
    tgt = good[::3]
    cands = []
    for a in src:
        d = np.hypot(pos[tgt, 0] - pos[a, 0], pos[tgt, 1] - pos[a, 1])
        near = (d >= 250) & (d <= 2200)
        if not near.any():
            continue
        da = dijkstra(adj, int(a), 2.5 * 2200 + 3000)
        ka = (int((pos[a, 0] + pc.HALF) // G), int((pos[a, 1] + pc.HALF) // G))
        do = dijkstra(adj_o, idx_o[ka], 8000) if ka in idx_o else {}
        for b, D in zip(tgt[near], d[near]):
            R = da.get(int(b), 1e9)
            if R > 1e8:
                R = 2.5 * 2200 + 3000                    # not reached within the cutoff: very far round
            if R < 2.5 * D or R - D < 900:
                continue
            kb = (int((pos[b, 0] + pc.HALF) // G), int((pos[b, 1] + pc.HALF) // G))
            Ro = do.get(idx_o.get(kb, -1), 1e9)
            if Ro < 1.6 * D:                             # an off-road AI route already links them
                continue
            cands.append((min(R, 12000) - D, int(a), int(b), float(D), R, Ro))
    cands.sort(reverse=True)
    print(f"  {len(cands)} pairs")
    out = []
    tried = 0
    for save, a, b, D, R, Ro in cands:
        ax, az = pos[a]
        bx, bz = pos[b]
        mx, mz = (ax + bx) / 2, (az + bz) / 2
        if any(math.hypot(mx - o["mid"][0], mz - o["mid"][1]) < 1000 for o in out):
            continue
        tried += 1
        if len(out) >= 25 or tried > 90:
            break
        prof = pc.profile([ax, az, bx, bz])
        if not prof["valid"] or prof["y_min"] < WATER_Y:
            continue
        try:
            line = pc.route([(ax, az), (bx, bz)], max_grade=0.10, box_pad=500)
        except RuntimeError:
            continue
        line = pc.simplify(line, 8)
        p2 = pc.profile(line)
        if p2["length"] > 1.6 * D + 300 or p2["y_min"] < WATER_Y:
            continue
        out.append({"a": [round(ax), round(az)], "b": [round(bx), round(bz)], "mid": [round(mx), round(mz)],
                    "straight_m": round(D), "by_road_m": round(R) if R < 1e8 else None,
                    "by_offroad_route_m": round(Ro) if Ro < 1e8 else None,
                    "route_m": p2["length"], "saving_m": round(min(R, 12000) - p2["length"]),
                    "grade_max_straight": prof["grade_max"], "route_grade_p95": p2["grade_p95"],
                    "route_grade_max": p2["grade_max"], "y_a": round(float(ys[a])), "y_b": round(float(ys[b])),
                    "bounds": pb.status_along(line), "zone_share": pc.zone_share(line), "line": line})
    return out


def main():
    t = time.time()
    L = layers()
    print(f"layers {time.time() - t:.1f} s")
    res = {}
    only = sys.argv[1:]
    old = json.load(open(os.path.join(pc.WORK, "survey.json"))) if only and os.path.exists(os.path.join(pc.WORK, "survey.json")) else {}
    res.update(old)
    for name, fn in (("towns", towns), ("drag", drag_strips), ("lookouts", lookouts), ("jumps", jumps),
                     ("shortcuts", shortcuts)):
        if only and name not in only:
            continue
        t = time.time()
        res[name] = fn(L)
        print(f"{name}: {len(res[name])} in {time.time() - t:.1f} s")
    if not only or "towns" in only:
        for t_ in res["towns"]:
            t_.update(describe(t_["x"], t_["z"], L))
    json.dump(res, open(os.path.join(pc.WORK, "survey.json"), "w"), indent=1)
    return res


if __name__ == "__main__":
    main()
