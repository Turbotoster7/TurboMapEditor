"""The county's road parts as a library (03.12): every road part of every region, measured from its mesh.

    python -I scripts/road_library.py          # data/editor/road_library.json + mods/_work/roads/road_library.txt
    python -I scripts/road_library.py scale    # the scale scan (placements, kept group transforms, baked Havok)

Inputs (data/game/roadlib/, from tool/RoadLib.exe - built by tool/build_roadlib.ps1; its commands are in
docs/file-formats.md, "Road parts"):
    parts.tsv, meshes.bin   RoadLib parts: each part's meta and its lod0 sections in its own frame
    refs.tsv                RoadLib refs: every ReferenceObjectData of the game with its full transform
    roadtex.tsv, textures.tsv   RoadLib roadtex: the textures the parts' variation entries name, their sizes
    groups.tsv, smg/        RoadLib groups / resdump: static model groups (for the scale scan only)

A road part (RoadBlueprint, Levels/HP2/Roads/<sublevel>-Road-<guid>-PartN) is one piece of a road the
level editor's spline tool cut, about 100 m, its curve, slope and bank baked into its mesh; every one is
placed once, unrotated (its mesh is in world axes, offset by the placement's translation). Its mesh is a
ribbon: rows of vertices across the road, u across, v along (v wraps, so it does not order the rows).
A row is the vertices of one v that lie together; rows narrower than the road (the line markings' own
1.25 m strips) are dropped; the rows are put in order along the longest path of their spanning tree. The
centreline is the rows' middles, the heading at a row is square to the row (so a runoff that widens one
side does not bend it), the ends are the end rows themselves - so the measures hold for hairpins too. Frames are (right, up, forward), x east, y up, z north;
heading = atan2(forward.x, forward.z) in degrees (0 north, 90 east) as RoadTool's yaw.
"""
import csv
import json
import math
import os
import re
import struct
import sys
from collections import Counter, defaultdict

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIB = os.path.join(ROOT, "data", "game", "roadlib")
OUT = os.path.join(ROOT, "data", "editor", "road_library.json")
WORK = os.path.join(ROOT, "mods", "_work", "roads")

# what an R18_SL4 mod has loaded already (RoadTool's IsGlobal chain): a texture in one of these costs nothing
LOADED_R18 = {"win32/levels/hp2/hp2", "win32/levels/hp2/roads", "win32/levels/hp2/desert",
              "win32/levels/hp2/r18_master", "win32/levels/hp2/r18_sl4"}


def tsv(name):
    with open(os.path.join(LIB, name), encoding="utf-8") as f:
        return list(csv.DictReader(f, delimiter="\t"))


def read_meshes(path):
    """meshes.bin -> {part index: [(section name, vertices n x 7 (x y z u0 v0 u1 v1), triangles n x 3)]}"""
    with open(path, "rb") as f:
        b = f.read()
    o, out = 0, {}
    while o < len(b):
        idx, ns = struct.unpack_from("<ii", b, o)
        o += 8
        secs = []
        for _ in range(ns):
            (n,) = struct.unpack_from("<H", b, o)
            name = b[o + 2:o + 2 + n].decode()
            o += 2 + n
            nv, nt = struct.unpack_from("<ii", b, o)
            o += 8
            V = np.frombuffer(b, dtype="<f4", count=nv * 7, offset=o).reshape(nv, 7).astype(np.float64)
            o += nv * 28
            I = np.frombuffer(b, dtype="<i4", count=nt * 3, offset=o).reshape(nt, 3)
            o += nt * 12
            secs.append((name, V, I))
        out[idx] = secs
    return out


# --- geometry helpers -----------------------------------------------------------------------------
def heading(fx, fz):
    return math.degrees(math.atan2(fx, fz))


def wrap(a):
    return (a + 180.0) % 360.0 - 180.0


# --- one part ----------------------------------------------------------------------------------------
def rows_of(V):
    """The ribbon's cross-section rows. A road part's mesh is generated row by row across the road; every
    vertex of a row, in every section (surface, shoulders, lines), carries the row's texture v. v wraps
    (it restarts every so many metres to stay precise in half floats), so a row is the vertices of one v
    value that lie together (single linkage, 12 m). Per row: its outermost pair (the paved edges)."""
    P = np.unique(np.round(V[:, [0, 1, 2, 4]], 3), axis=0)              # duplicated vertices (strip seams) once
    out = []
    for v in np.unique(P[:, 3]):
        Q = P[P[:, 3] == v, :3]
        if len(Q) < 2:
            continue
        # split into spatial clusters: sort along the cluster's main spread, cut at gaps > 12 m
        order = np.argsort(Q[:, 0] * 0.6 + Q[:, 2] * 0.8)
        lab = np.zeros(len(Q), int)
        groups = [[order[0]]]
        for i in order[1:]:
            for g in groups:
                if np.min(np.hypot(Q[g, 0] - Q[i, 0], Q[g, 2] - Q[i, 2])) <= 12.0:
                    g.append(i)
                    break
            else:
                groups.append([i])
        for g in groups:
            if len(g) < 2:
                continue
            R = Q[g]
            D = np.hypot(R[:, None, 0] - R[None, :, 0], R[:, None, 2] - R[None, :, 2])
            a, b = np.unravel_index(D.argmax(), D.shape)
            out.append((R[a], R[b], len(g)))
    return out


def measure(V, sections):
    rows = rows_of(V)
    if len(rows) < 3:
        raise ValueError(f"{len(rows)} rows")
    W = np.array([np.hypot(*(r[1][[0, 2]] - r[0][[0, 2]])) for r in rows])
    # a row much narrower than the road is not a cross-section: a line marking with v of its own (its rows,
    # 1.25 m wide, can outnumber the road's), a fork's or a taper's piece
    wref = float(np.percentile(W, 90))
    rows = [r for r, w in zip(rows, W) if w >= 0.6 * wref]
    if len(rows) < 3:
        raise ValueError(f"{len(rows)} full rows")
    C = np.array([(r[0] + r[1]) / 2 for r in rows])
    order = mst_order(C[:, [0, 2]])
    rows = [rows[i] for i in order]
    C = C[order]
    # each row's left and right: the edge to the right of travel is "right" (right = (fz, -fx))
    Ls, Rs = [], []
    for i, (a, b, _) in enumerate(rows):
        j0, j1 = max(0, i - 1), min(len(rows) - 1, i + 1)
        f = C[j1, [0, 2]] - C[j0, [0, 2]]
        right = np.array([f[1], -f[0]])
        if (b[[0, 2]] - a[[0, 2]]) @ right < 0:
            a, b = b, a
        Ls.append(a)
        Rs.append(b)
    Ls, Rs = np.array(Ls), np.array(Rs)
    widths = np.linalg.norm(Rs - Ls, axis=1)
    banks = np.degrees(np.arcsin(np.clip((Rs[:, 1] - Ls[:, 1]) / np.maximum(widths, 1e-6), -1, 1)))
    start, end = C[0], C[-1]
    hseg = np.hypot(*np.diff(C[:, [0, 2]], axis=0).T)
    hcum = np.concatenate([[0], np.cumsum(hseg)])
    def pitch(at_start):
        sel = hcum <= 10.0 if at_start else hcum >= hcum[-1] - 10.0
        if sel.sum() < 2:
            sel = np.zeros(len(C), bool)
            sel[[0, 1] if at_start else [-2, -1]] = True
        return math.atan(np.polyfit(hcum[sel], C[sel, 1], 1)[0])
    def frame(i, along):
        """right (the row, banked), forward (perpendicular to the row in plan, the slope's pitch), up."""
        r = Rs[i] - Ls[i]
        rh = np.array([r[0], 0.0, r[2]]) / max(np.hypot(r[0], r[2]), 1e-9)
        fh = np.array([-rh[2], 0.0, rh[0]])
        if fh[[0, 2]] @ along < 0:
            fh = -fh
        p = pitch(i == 0)
        fwd = fh * math.cos(p) + np.array([0.0, math.sin(p), 0.0])
        rr = r / np.linalg.norm(r)
        rr = rr - fwd * (rr @ fwd)
        rr /= np.linalg.norm(rr)
        return rr, np.cross(fwd, rr), fwd
    rs, us, fs = frame(0, C[1, [0, 2]] - C[0, [0, 2]])
    re_, ue, fe = frame(len(C) - 1, C[-1, [0, 2]] - C[-2, [0, 2]])
    # the heading at every row: perpendicular to the row itself (a runoff widening on one side moves the
    # rows' middle sideways, not the rows' direction), unwrapped along the road
    hrow = []
    for k in range(len(C)):
        r = Rs[k] - Ls[k]
        hrow.append(heading(-r[2], r[0]))                          # right (1,0,0) -> forward (0,0,1)
    hrow = np.degrees(np.unwrap(np.radians(hrow)))
    h0, h1 = heading(fs[0], fs[2]), heading(fe[0], fe[2])
    turn = float(hrow[-1] - hrow[0])
    length = float(np.linalg.norm(np.diff(C, axis=0), axis=1).sum())
    hlength = float(hcum[-1])
    # curvature: the rows' heading change per metre over 12 m or more
    curv = []
    for k in range(len(C)):
        m = int(np.searchsorted(hcum, hcum[k] + 12.0))
        if m >= len(C):
            break
        curv.append((hrow[m] - hrow[k]) / max(hcum[m] - hcum[k], 1e-6))
    curv = np.array(curv) if curv else np.array([turn / max(hlength, 1e-6)])
    xz = C[:, [0, 2]]
    A = np.stack([xz[:, 0], xz[:, 1], np.ones(len(xz))], 1)
    (cx2, cz2, cc), *_ = np.linalg.lstsq(A, (xz ** 2).sum(1), rcond=None)
    cx, cz = cx2 / 2, cz2 / 2
    rfit = math.sqrt(max(cc + cx * cx + cz * cz, 0.0))
    arc_dev = float(np.abs(np.hypot(xz[:, 0] - cx, xz[:, 1] - cz) - rfit).max())
    chord = xz[-1] - xz[0]
    cn = chord / max(np.linalg.norm(chord), 1e-9)
    lat = np.abs((xz - xz[0]) @ np.array([cn[1], -cn[0]]))
    strong = np.abs(curv) > 0.15                                   # 0.15 deg/m: a radius under 380 m
    both = (curv[strong] > 0).any() and (curv[strong] < 0).any()
    if abs(turn) < 2.0 and np.ptp(hrow) < 3.0:
        kind = "straight"
    elif both and abs(turn) < 60:
        kind = "s-curve"
    else:
        kind = "curve"
    grade = (end[1] - start[1]) / max(hlength, 1e-6) * 100.0
    gsteps = []
    for i in range(len(C)):
        j = int(np.searchsorted(hcum, hcum[i] + 10.0))
        if j >= len(C):
            break
        gsteps.append((C[j, 1] - C[i, 1]) / max(hcum[j] - hcum[i], 1e-6) * 100.0)
    asin = lambda v: math.degrees(math.asin(float(np.clip(v, -1, 1))))
    out = {
        "kind": kind, "rows": len(C), "length": round(length, 2), "hlength": round(hlength, 2),
        "width": round(float(np.median(widths)), 2), "widthEnds": [round(float(widths[0]), 2), round(float(widths[-1]), 2)],
        "turn": round(float(turn), 2),
        "radius": round(hlength / math.radians(abs(turn)), 1) if abs(turn) >= 2.0 else None,
        "rmin": round(float(57.29578 / np.abs(curv).max()), 1) if np.abs(curv).max() > 0.02 else None,
        "arcDev": round(arc_dev, 2) if abs(turn) >= 2.0 else None,
        "grade": round(float(grade), 2), "gradeMax": round(float(np.abs(gsteps).max()), 2) if gsteps else round(abs(float(grade)), 2),
        "bank": [round(float(banks[0]), 2), round(float(banks[-1]), 2)], "bankMax": round(float(np.abs(banks).max()), 2),
        "rise": round(float(end[1] - start[1]), 2),
        "start": [round(float(v), 3) for v in start], "end": [round(float(v), 3) for v in end],
        "headings": [round(h0, 3), round(h1, 3)], "pitch": [round(asin(fs[1]), 3), round(asin(fe[1]), 3)],
        # the end frames in the part's own frame, 9 numbers each: right, up, forward (forward runs start -> end)
        "frameStart": [round(float(v), 6) for v in (*rs, *us, *fs)],
        "frameEnd": [round(float(v), 6) for v in (*re_, *ue, *fe)],
        # the rows' centres (x, y, z) and their paved edges (xl, zl, xr, zr), own frame
        "c": [round(float(v), 2) for q in C for v in q],
        "edges": [round(float(v), 2) for a, b in zip(Ls, Rs) for v in (a[0], a[2], b[0], b[2])],
    }
    out["_curv"] = curv
    return out


def mst_order(P):
    """Points along a line (the rows' centres), in their order: the longest path of their spanning tree."""
    if len(P) <= 2:
        return list(range(len(P)))
    n = len(P)
    D = np.hypot(P[:, None, 0] - P[None, :, 0], P[:, None, 1] - P[None, :, 1])
    inside = np.zeros(n, bool)
    inside[0] = True
    best = D[0].copy()
    parent = np.zeros(n, int)
    adj = defaultdict(list)
    for _ in range(n - 1):
        j = int(np.where(inside, np.inf, best).argmin())
        inside[j] = True
        adj[j].append(parent[j])
        adj[parent[j]].append(j)
        upd = (D[j] < best) & ~inside
        best[upd] = D[j][upd]
        parent[upd] = j
    def far(a):
        dist, prev, stack = {a: 0.0}, {a: -1}, [a]
        while stack:
            u = stack.pop()
            for v in adj[u]:
                if v not in dist:
                    dist[v] = dist[u] + D[u, v]
                    prev[v] = u
                    stack.append(v)
        return max(dist, key=dist.get), prev
    a, _ = far(0)
    b, prev = far(a)
    path = [b]
    while prev[path[-1]] != -1:
        path.append(prev[path[-1]])
    return path


def family(sections):
    """The part's road style: its main surface section's material, without Mat<n>_ and _Wet/_Dry."""
    best = max(sections, key=lambda s: len(s[2]))[0]
    best = re.sub(r"^Mat\d+_", "", best)
    return re.sub(r"_(Wet|Dry|WET|DRY)$", "", best)


def region_of(name):
    short = name.split("/")[-1]
    m = re.match(r"((?:R\d\d|Int_[A-Z])[A-Za-z0-9_]*?)-(?:Road|Intersection)", short)
    sub = m.group(1) if m else short.split("-")[0]
    reg = re.match(r"(R\d\d|Int_[A-Z])", sub)
    return sub, reg.group(1) if reg else sub


def hull(P):
    P = sorted(set(map(tuple, np.round(P, 1))))
    if len(P) < 3:
        return P
    def half(seq):
        h = []
        for p in seq:
            while len(h) >= 2 and (h[-1][0] - h[-2][0]) * (p[1] - h[-2][1]) - (h[-1][1] - h[-2][1]) * (p[0] - h[-2][0]) <= 0:
                h.pop()
            h.append(p)
        return h
    lo, hi = half(P), half(list(reversed(P)))
    return lo[:-1] + hi[:-1]


# --- the library -------------------------------------------------------------------------------------
def build():
    parts = tsv("parts.tsv")
    meshes = read_meshes(os.path.join(LIB, "meshes.bin"))
    refs = [r for r in tsv("refs.tsv") if r["blueprint"].startswith("Levels/HP2/Roads/")]
    tex = {r["name"]: r for r in tsv("textures.tsv")}
    mtex = defaultdict(set)
    for r in tsv("roadtex.tsv"):
        mtex[r["mesh"].lower()].update(t for t in r["textures"].split(",") if t)
    uses = defaultdict(list)
    for r in refs:
        M = np.array([[float(r[k]) for k in ("rx", "ry", "rz")], [float(r[k]) for k in ("ux", "uy", "uz")],
                      [float(r[k]) for k in ("fx", "fy", "fz")]])
        uses[r["blueprint"]].append({"layer": r["holder"], "t": [float(r[k]) for k in ("tx", "ty", "tz")],
                                     "identity": bool(np.abs(M - np.eye(3)).max() < 1e-5)})
    lib, curvs = [], {}
    for p in parts:
        if not p["object"]:
            continue
        i = int(p["index"])
        secs = meshes.get(i, [])
        if not secs:
            continue
        V = np.concatenate([s[1] for s in secs])
        sub, reg = region_of(p["name"])
        tset = mtex.get(p["mesh"].lower(), set())
        tbytes = sum(int(tex[t]["res"]) + int(tex[t]["chunk"]) for t in tset if t in tex)
        tnew = sum(int(tex[t]["res"]) + int(tex[t]["chunk"]) for t in tset
                   if t in tex and not (set(tex[t]["bundles"].split(",")) & LOADED_R18))
        e = {"id": p["name"].split("/")[-1], "bp": p["name"], "type": p["type"].replace("Blueprint", "").lower(),
             "sub": sub, "region": reg, "family": family(secs),
             "sections": len(secs), "triangles": int(p["triangles"]),
             # what the part costs where it is brought: mesh (res + lod chunk), physics (Havok res), textures
             "bytes": {"mesh": int(p["mesh_res"]) + int(p["lod_chunks"]), "physics": int(p["physics_res"]),
                       "textures": tbytes, "texturesNewInR18": tnew},
             "physics": int(p["rigid_bodies"]) > 0, "visible": p["visible"] == "True",
             "placed": len(uses[p["name"]]),
             "at": [[round(v, 2) for v in u["t"]] for u in uses[p["name"]]],
             "layers": sorted({u["layer"] for u in uses[p["name"]]}),
             "unrotated": all(u["identity"] for u in uses[p["name"]]),
             "box": [round(float(v), 2) for v in (*V[:, :3].min(0), *V[:, :3].max(0))]}
        if p["type"] == "RoadBlueprint":
            try:
                m = measure(V, secs)
                curvs[e["id"]] = m.pop("_curv")
                e.update(m)
            except Exception as ex:                                 # a part too small or odd to read as a ribbon
                e["kind"] = "unreadable"
                e["error"] = str(ex)[:80]
        else:
            e["kind"] = "intersection"
            e["outline"] = [v for q in hull(V[:, [0, 2]]) for v in q]
        lib.append(e)
    joins = check_joins(lib)
    meta = {"made": "03.12", "source": "tool/RoadLib.exe parts/refs/roadtex, scripts/road_library.py",
            "frame": "x east, y up, z north; each part in its own frame (its mesh as the placement's translation offsets it; every game placement is unrotated)",
            "fields": {"length": "centreline 3D length, m", "hlength": "horizontal length, m",
                       "width": "paved width, edge to edge (shoulders included), median, m",
                       "turn": "heading change start -> end, degrees (+ = right, clockwise seen from above)",
                       "radius": "hlength / turn (mean radius), m", "rmin": "tightest radius over 12 m, m",
                       "arcDev": "largest distance of the centreline from its best circle, m (0 = a clean arc)",
                       "grade": "rise / hlength, %", "gradeMax": "steepest 10 m, %",
                       "bank": "roll at start and end, degrees (+ = right edge higher)",
                       "frameStart/frameEnd": "right, up, forward at the end rows, own frame; forward runs start -> end",
                       "c": "centreline every ~6 m, own frame", "edges": "paved edges at those places: xl, zl, xr, zr",
                       "bytes": "mesh = res + lod chunk; physics = Havok res; textures = the variation entries' textures (texturesNewInR18: those an R18_SL4 mod does not have loaded)"},
            "joins": joins}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"meta": meta, "parts": lib}, f, separators=(",", ":"))
    print(f"{OUT}: {len(lib)} parts, {os.path.getsize(OUT) / 1024:.0f} KB")
    os.makedirs(WORK, exist_ok=True)
    summary(lib, joins, os.path.join(WORK, "road_library.txt"))
    return lib


def world(e, local, use=0):
    return np.array(local) + np.array(e["at"][use])


def check_joins(lib):
    """The library's own check: the game's consecutive parts of one road (PartN, PartN+1) must meet - one's
    end row on the other's start row, the same heading. Measured in the world, every pair placed."""
    by = {}
    for e in lib:
        m = re.match(r"(.*-Road-[0-9a-f-]{36})-Part(\d+)$", e["id"])
        if m and "start" in e and e["placed"]:
            by[(m.group(1), int(m.group(2)))] = e
    gaps, heads, pitches, banks, how = [], [], [], [], Counter()
    for (road, k), a in by.items():
        b = by.get((road, k + 1))
        if not b:
            continue
        best = None
        for ea, fa in (("end", "frameEnd"), ("start", "frameStart")):
            for eb, fb in (("start", "frameStart"), ("end", "frameEnd")):
                g = float(np.linalg.norm(world(a, a[ea]) - world(b, b[eb])))
                if best is None or g < best[0]:
                    best = (g, ea, eb, fa, fb)
        g, ea, eb, fa, fb = best
        how[f"{ea}->{eb}"] += 1
        Fa, Fb = np.array(a[fa]).reshape(3, 3), np.array(b[fb]).reshape(3, 3)
        sgn = 1.0 if (ea, eb) in (("end", "start"), ("start", "end")) else -1.0
        heads.append(abs(wrap(heading(Fa[2][0], Fa[2][2]) - heading(sgn * Fb[2][0], sgn * Fb[2][2]))))
        pitches.append(abs(math.degrees(math.asin(np.clip(Fa[2][1], -1, 1))) - sgn * math.degrees(math.asin(np.clip(Fb[2][1], -1, 1)))))
        banks.append(abs(math.degrees(math.asin(np.clip(Fa[0][1], -1, 1))) - sgn * math.degrees(math.asin(np.clip(Fb[0][1], -1, 1)))))
        gaps.append(g)
    g, h, pt, bk = map(np.array, (gaps, heads, pitches, banks))
    pc = lambda a: [round(float(v), 3) for v in np.percentile(a, [50, 90, 99])] if len(a) else []
    return {"pairs": len(g), "order": dict(how), "gap_m_p50_p90_p99": pc(g), "heading_deg_p50_p90_p99": pc(h),
            "pitch_deg_p50_p90_p99": pc(pt), "bank_deg_p50_p90_p99": pc(bk),
            "within_5cm": int((g < 0.05).sum()), "within_0.5deg": int((h < 0.5).sum())}


def summary(lib, joins, path):
    roads = [e for e in lib if e.get("type") == "road" and "start" in e]
    L = []
    w = L.append
    w(f"Road library (03.12): {len(lib)} blueprints under Levels/HP2/Roads/ - "
      + ", ".join(f"{k} {v}" for k, v in Counter(e['kind'] for e in lib).most_common()))
    w(f"regions {len({e['region'] for e in lib})}, sublevels {len({e['sub'] for e in lib})}; placed: "
      + ", ".join(f"{k}x {v}" for k, v in sorted(Counter(e['placed'] for e in lib).items()))
      + f"; every placement unrotated: {all(e['unrotated'] for e in lib)}; with physics: {sum(e['physics'] for e in lib)}")
    w(f"joins of the game's consecutive parts (the extraction's check): {joins}")
    def row(e):
        return (f"  {e['id'][:58]:58s} {e['kind']:9s} L {e['hlength']:6.1f} W {e['width']:5.1f} turn {e['turn']:7.1f}"
                f" R {str(e['radius']):>7s} rmin {str(e['rmin']):>6s} grade {e['grade']:6.1f}% max {e['gradeMax']:5.1f}"
                f" bank {e['bank'][0]:5.1f}/{e['bank'][1]:5.1f} {e['family'][:34]}")
    st = sorted([e for e in roads if e["kind"] == "straight"], key=lambda e: e["hlength"])
    w(f"\nstraights: {len(st)}; lengths p10/p50/p90 " + "/".join(f"{np.percentile([e['hlength'] for e in st], q):.1f}" for q in (10, 50, 90)) + " m; the 25 shortest:")
    for e in st[:25]:
        w(row(e))
    cv = [e for e in roads if e["kind"] in ("curve", "s-curve")]
    w(f"\ncurves: {len(cv)} (s-curves {sum(e['kind'] == 's-curve' for e in cv)}); by mean radius:")
    bins = [(0, 30), (30, 50), (50, 80), (80, 120), (120, 200), (200, 400), (400, 1000), (1000, 1e9)]
    for a, b in bins:
        sel = [e for e in cv if e["radius"] and a <= e["radius"] < b]
        if sel:
            w(f"  R {a:>4}-{b if b < 1e9 else 'inf':>4} m: {len(sel):4d} parts, turns {min(abs(e['turn']) for e in sel):.0f}-{max(abs(e['turn']) for e in sel):.0f} deg, "
              f"clean arcs (arcDev < 0.5 m) {sum((e['arcDev'] or 9) < 0.5 for e in sel)}")
    w("\nthe 30 tightest curves (by rmin):")
    for e in sorted([e for e in cv if e["rmin"]], key=lambda e: e["rmin"])[:30]:
        w(row(e) + f"  at {e['at'][0] if e['at'] else '-'}")
    w("\nthe 25 steepest parts (by grade over the part):")
    for e in sorted(roads, key=lambda e: -abs(e["grade"]))[:25]:
        w(row(e))
    w("\nthe 15 most banked:")
    for e in sorted(roads, key=lambda e: -e["bankMax"])[:15]:
        w(row(e))
    w("\nregions by twistiness (sum of |turn| per km of road, tightest rmin, mean |grade|):")
    by = defaultdict(list)
    for e in roads:
        by[e["region"]].append(e)
    rank = sorted(by.items(), key=lambda kv: -sum(abs(e["turn"]) for e in kv[1]) / max(sum(e["hlength"] for e in kv[1]), 1))
    for reg, es in rank:
        km = sum(e["hlength"] for e in es) / 1000
        ys = [e["at"][0][1] for e in es if e["at"]]
        w(f"  {reg:6s} {len(es):4d} parts {km:5.1f} km  {sum(abs(e['turn']) for e in es) / max(km, 1e-6):6.0f} deg/km  rmin {min([e['rmin'] for e in es if e['rmin']] or [0]):6.1f}"
          f"  |grade| {np.mean([abs(e['grade']) for e in es]):4.1f}%  y {min(ys) if ys else 0:5.0f}..{max(ys) if ys else 0:5.0f}")
    w("\nfamilies (road styles) with the most parts:")
    fam = Counter(e["family"] for e in roads)
    for f_, n in fam.most_common(25):
        es = [e for e in roads if e["family"] == f_]
        w(f"  {n:4d}  {f_[:60]:60s} width {np.median([e['width'] for e in es]):5.1f}  regions {','.join(sorted({e['region'] for e in es}))}")
    cost = np.array([[e["bytes"]["mesh"], e["bytes"]["physics"], e["bytes"]["textures"]] for e in roads])
    w(f"\ncost of a part, KB p50/p90/max: mesh {'/'.join(f'{np.percentile(cost[:, 0], q) / 1024:.0f}' for q in (50, 90, 100))}, physics "
      f"{'/'.join(f'{np.percentile(cost[:, 1], q) / 1024:.0f}' for q in (50, 90, 100))}, textures (once per style) {'/'.join(f'{np.percentile(cost[:, 2], q) / 1048576:.1f}' for q in (50, 90, 100))} MB")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(L) + "\n")
    print("\n".join(L[:3]))
    print("->", path)


# --- the scale scan --------------------------------------------------------------------------------------
def scale_scan():
    """(03.12) What the game itself scales: every ReferenceObjectData's transform, the static model groups'
    transforms kept in their ebx, and every instance of the baked Havok static compounds (64 B: translation
    with the flags in w, rotation quaternion, scale, shape and filter)."""
    rows = tsv("refs.tsv")
    M = np.array([[float(r[k]) for k in ("rx", "ry", "rz", "ux", "uy", "uz", "fx", "fy", "fz")] for r in rows]).reshape(-1, 3, 3)
    n = np.linalg.norm(M, axis=2)
    det = np.linalg.det(M)
    scaled = np.abs(n - 1).max(1) > 1e-3
    uni = np.ptp(n, axis=1) < 1e-3
    phys = np.array([r["physics"] == "physics" for r in rows])
    print(f"references {len(rows)}: scaled {scaled.sum()} (uniform {(scaled & uni).sum()}, non-uniform {(scaled & ~uni).sum()}), mirrored (det < 0) {(det < 0).sum()}")
    print(f"  with physics: scaled {(scaled & phys).sum()}, of them non-uniform {(scaled & ~uni & phys).sum()}; road parts scaled: "
          f"{sum(1 for r, s in zip(rows, scaled) if s and r['blueprint'].startswith('Levels/HP2/Roads/'))}")
    c = Counter((r["object"], r["physics"]) for r, s, u in zip(rows, scaled, uni) if s and not u)
    print("  non-uniform by kind:", dict(c))
    g = [r for r in tsv("groups.tsv") if r["i"] != "-1"]
    G = np.array([[float(r[k]) for k in ("rx", "ry", "rz", "ux", "uy", "uz", "fx", "fy", "fz")] for r in g]).reshape(-1, 3, 3)
    gn = np.linalg.norm(G, axis=2)
    gs, gu = np.abs(gn - 1).max(1) > 1e-3, np.ptp(gn, axis=1) < 1e-3
    gp = np.array([r["parts_first"] not in ("", "4294967295") for r in g])
    print(f"group transforms kept in ebx {len(g)}: scaled {gs.sum()} (non-uniform {(gs & ~gu).sum()}), mirrored {(np.linalg.det(G) < 0).sum()}, with physics parts {gp.sum()}")
    inst, flags = [], Counter()
    for fn in sorted(os.listdir(os.path.join(LIB, "smg"))):
        if not fn.endswith(".bin"):
            continue
        with open(os.path.join(LIB, "smg", fn), "rb") as f:
            b = f.read()
        u = np.frombuffer(b[:len(b) // 16 * 16], dtype="<u4").reshape(-1, 4)
        fl = u.view("<f4")
        # an instance: translation.w and scale.w carry Havok's int24 (0x3f000000 | value), the quaternion is
        # unit length, the shape pointer (+48, +52) is 0 in the file; flags (translation.w) never 0
        k = np.arange(len(u) - 3)
        ok = ((u[k, 3] & 0xFF000000) == 0x3F000000) & ((u[k + 2, 3] & 0xFF000000) == 0x3F000000) & ((u[k, 3] & 0xFFFFFF) != 0)
        ok &= (u[k + 3, 0] == 0) & (u[k + 3, 1] == 0)
        ok &= np.abs((fl[k + 1] ** 2).sum(1) - 1) < 1e-3
        for j in k[ok]:
            inst.append((fn, *fl[j + 2, :3], *fl[j, :3], int(u[j, 3] & 0xFFFFFF)))
            flags[int(u[j, 3] & 0xFFFFFF)] += 1
    S = np.array([i[1:4] for i in inst])
    sc = np.abs(S - 1).max(1) > 1e-4
    su = np.ptp(S, axis=1) < 1e-4
    print(f"baked Havok compound instances {len(inst)} in {len({i[0] for i in inst})} files: flags {dict(flags)}")
    print(f"  scaled {sc.sum()} (uniform {(sc & su).sum()}, non-uniform {(sc & ~su).sum()}), negative scale {(S < 0).any(1).sum()}, "
          f"scale range {S[sc].min():.3f}..{S[sc].max():.3f}")
    seen = set()
    for i, s_, u_ in zip(inst, sc, su):
        if s_ and not u_ and (i[0], round(i[4], 1)) not in seen:
            seen.add((i[0], round(i[4], 1)))
            print(f"    {i[0][11:].split('_staticmodelgroup')[0]:14s} at ({i[4]:.1f} {i[5]:.1f} {i[6]:.1f}) scale ({i[1]:.3f} {i[2]:.3f} {i[3]:.3f}) flags {i[7]}")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "scale":
        scale_scan()
    else:
        build()
