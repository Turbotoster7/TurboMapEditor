"""Turns the data taken from the game (data/, data/game/) into what the editor draws (data/editor/).

    python -I scripts/make_editor_data.py

data/editor/areas_raw.json comes from `RoadTool areas` (scripts/extract.ps1); the rest of the inputs
are in data/ and data/game/.
"""
import csv
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.path.join(ROOT, "data")
OUT = os.path.join(DATA, "editor")
sys.path.insert(0, HERE)
import airoad  # noqa: E402  # pyright: ignore[reportMissingImports]

import numpy as np  # noqa: E402


def r1(v):
    return round(float(v), 1) if v not in ("", None) else 0.0


def write(name, obj):
    path = os.path.join(OUT, name)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"))
    print(f"{name}: {os.path.getsize(path) / 1024:.0f} KB")


# --- the AI road network: every road of the county, as polylines ---------------------------------
def ai_roads():
    net = airoad.Net(os.path.join(DATA, "game", "rn_hp2pc32.bin"))
    t = np.linspace(0, 1, 9)
    B = np.stack([(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3], axis=1)
    lines = []
    for s in net.segs:
        P = B @ s["P"]
        name = net.roads[s["road"]][0]
        lines.append({"p": [v for xyz in P for v in (r1(xyz[0]), r1(xyz[2]))],
                      "y": r1(P[:, 1].mean()), "off": bool(s["flags"] & 0x2000), "road": name})
    write("ai_roads.json", lines)


# --- R18's road meshes: triangles, with heights for placing things -------------------------------
def r18_roads():
    xz, ys = [], []
    with open(os.path.join(DATA, "game", "r18_roads.csv")) as f:
        for line in f:
            v = line.rstrip().split(",")
            p = list(map(float, v[1:]))
            xz += [r1(p[0]), r1(p[2]), r1(p[3]), r1(p[5]), r1(p[6]), r1(p[8])]
            ys.append(r1((p[1] + p[4] + p[7]) / 3))
    write("r18_roads.json", {"xz": xz, "y": ys})


# --- R18's placed objects ------------------------------------------------------------------------
def r18_objects():
    out = []
    with open(os.path.join(DATA, "r18_all.csv")) as f:
        for row in csv.DictReader(f):
            name = row["name"]
            out.append({"n": name.split("/")[-1], "full": name, "layer": row["layer"],
                        "x": r1(row["x"]), "y": r1(row["y"]), "z": r1(row["z"]), "yaw": r1(row["yaw"]),
                        "sx": r1(row["sizeX"]), "sz": r1(row["sizeZ"])})
    write("r18_objects.json", out)


# --- the areas: invisible walls, out-of-bounds outlines and rules, streaming zones ---------------
def areas():
    raw = json.load(open(os.path.join(OUT, "areas_raw.json"), encoding="utf-8"))
    by = {}
    for layer in raw:
        name = layer["layer"]
        m = re.match(r"levels/hp2/([^/]+)/", name)
        area = m.group(1) if m else name
        a = by.setdefault(area, {"area": area, "walls": [], "oobShapes": [], "layers": {}})
        kind = ("streaming" if "streaming" in name else
                "schematic" if "schematic" in name else
                "oob" if "outofbounds" in name else "walls")
        a["layers"][kind] = a["layers"].get(kind, []) + [name]
        for it in layer["items"]:
            t = it["type"]
            if t.endswith("VectorShapeData"):
                shape = {"guid": it["guid"], "h": it["height"], "p": [v for q in it["points"] for v in (q[0], q[2])],
                         "y": r1(sum(q[1] for q in it["points"]) / max(1, len(it["points"])))}
                (a["oobShapes"] if kind == "oob" else a["walls"]).append(shape)
            elif t == "VectorShapePhysicsEntityData":
                a.setdefault("wallPhysics", []).append({"layer": name, "guid": it["guid"], "asset": it["asset"]})
            elif t == "OutOfBoundsEntityData":
                a.setdefault("oobRules", []).append({"layer": name, "guid": it["guid"]})
            elif t.startswith("RaceStream"):
                a.setdefault("stream", []).append({"layer": name, "guid": it["guid"], "type": t})
    out = []
    for a in sorted(by.values(), key=lambda a: a["area"]):
        pts = [v for s in a["walls"] + a["oobShapes"] for v in s["p"]]
        if pts:
            xs, zs = pts[0::2], pts[1::2]
            a["box"] = [min(xs), min(zs), max(xs), max(zs)]
        out.append(a)
    write("areas.json", out)


# --- the building catalog --------------------------------------------------------------------------
def catalog():
    blocked = {l.strip() for l in open(os.path.join(DATA, "blocklist.txt"), encoding="utf-8")
               if l.strip() and not l.startswith("#")}
    fronts = {}
    for l in open(os.path.join(DATA, "fronts.txt"), encoding="utf-8-sig"):
        if "|" in l:
            k, v = l.strip().split("|")
            fronts[k] = float(v)
    items = []
    for line in open(os.path.join(DATA, "buildings.csv"), encoding="utf-8").read().splitlines()[1:]:
        f = line.split("|")
        name = f[0]
        box = [float(v) for v in f[2:8]]
        parts = name.split("/")
        zone = next((p for p in parts if re.fullmatch(r"DZ\d", p, re.I)), "")
        region = next((p for p in parts if re.fullmatch(r"R\d\d\w*", p, re.I)), parts[3] if len(parts) > 3 else "")
        status = ("blocked" if name in blocked else
                  "farview" if zone.upper() in ("DZ2", "DZ3") else "ok")
        short = parts[-1]
        items.append({"id": short, "name": name, "group": "building", "region": region, "zone": zone.upper(),
                      "status": status, "box": [r1(v) for v in box], "front": fronts.get(short, None),
                      "uses": int(f[1])})
    # trees and other props measured for the city (data/boxes.txt)
    for line in open(os.path.join(DATA, "boxes.txt"), encoding="utf-8-sig"):
        f = line.strip().split("|")
        if len(f) < 9 or not f[0].startswith("Levels/"):
            continue
        short = f[0].split("/")[-1]
        if any(i["name"] == f[0] for i in items):
            continue
        group = "tree" if re.search(r"tree|cactus|joshua|palm|bush", f[0], re.I) else "prop"
        items.append({"id": short, "name": f[0], "group": group, "region": "", "zone": "",
                      "status": "blocked" if f[0] in blocked else "ok",
                      "box": [r1(v) for v in f[3:9]], "front": None, "uses": 0})
    items += road_pieces()
    items.sort(key=lambda i: (i["group"], i["status"] != "ok", i["id"].lower()))
    write("catalog.json", items)


# --- road pieces: every R18 road part, its mesh in its own frame (data/road_refs.txt: RoadTool roadrefs) ---
def road_pieces():
    tris = {}
    with open(os.path.join(DATA, "game", "r18_roads.csv")) as f:
        for line in f:
            v = line.rstrip().split(",")
            tris.setdefault(v[0], []).append(list(map(float, v[1:])))
    shapes, out = {}, []
    for line in open(os.path.join(DATA, "road_refs.txt"), encoding="utf-8"):
        layer, bp, t, r, u, fw = line.strip().split("|")
        key = bp.split("/")[-1]
        if key not in tris or bp in shapes:
            continue
        T = np.array([float(x) for x in t.split(",")])
        M = np.array([[float(x) for x in q.split(",")] for q in (r, u, fw)]).T   # columns: right, up, forward
        V = (np.array(tris[key]).reshape(-1, 3) - T) @ M                          # world -> the part's frame
        xz = V[:, [0, 2]]
        _, vec = np.linalg.eigh(np.cov((xz - xz.mean(axis=0)).T))
        ax = vec[:, 1] if vec[1, 1] > 0 else -vec[:, 1]
        perp = np.array([ax[1], -ax[0]])
        a_, b_ = xz @ ax, xz @ perp
        length, spread = a_.max() - a_.min(), b_.max() - b_.min()
        P = V.reshape(-1, 3, 3)
        e1, e2 = P[:, 1, [0, 2]] - P[:, 0, [0, 2]], P[:, 2, [0, 2]] - P[:, 0, [0, 2]]
        area = 0.5 * np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]).sum()
        width = area / max(length, 1)                                             # the road's own width
        kind = ("intersection" if "intersection" in bp.lower() or "_int_" in bp.lower() else
                "curve" if spread > width * 1.35 + 4 else "straight")
        sub = re.search(r"R18_SL\d", bp).group(0) if re.search(r"R18_SL\d", bp) else "R18"
        hull = convex_hull(xz)
        # the part's own slope along its axis and bank across it (a plane through its vertices): fitting it
        # to the terrain takes them off, or a sloped part would be tilted twice
        A = np.stack([a_, b_, np.ones_like(a_)], 1)
        (ka, kb, _), *_ = np.linalg.lstsq(A, V[:, 1], rcond=None)
        # (02.12, the road tool) the part's two ends: the middle of its cross-section at each end (the vertices
        # within 1.5 m of its extremes along the axis). Parts join end to start; the chord between them, not
        # the outline, gives the part's direction, length and slope (the game's parts are slightly bent)
        S0 = V[a_ <= a_.min() + 1.5].mean(axis=0)
        E0 = V[a_ >= a_.max() - 1.5].mean(axis=0)
        chord = E0 - S0
        clen = float(np.hypot(chord[0], chord[2]))
        shapes[bp] = [r1(v) for v in xz.flatten()]
        m = re.search(r"-(?:Road|Intersection)-([0-9a-f]{4})", key)
        part = re.search(r"-(Part\d+)$", key)
        label = " ".join(x for x in (kind.capitalize(), sub[4:], m.group(1) if m else "", part.group(1) if part else "") if x)
        out.append({"id": label, "name": bp, "group": "road",
                    "kind": kind, "region": sub, "zone": "",
                    # a part copied within its own sublevel needs nothing brought: Dust Lake City's Part5;
                    # one from a sibling sublevel is brought and stands twice in memory where both load
                    "status": "ok" if sub == "R18_SL4" else "untested",
                    "box": [r1(V[:, 0].min()), r1(V[:, 1].min()), r1(V[:, 2].min()), r1(V[:, 0].max()), r1(V[:, 1].max()), r1(V[:, 2].max())],
                    "front": None, "uses": 0, "axis": round(float(np.degrees(np.arctan2(chord[0], chord[2]))), 3),
                    "length": round(clen, 2), "width": r1(min(width, spread)), "rise": r1(V[:, 1].max() - V[:, 1].min()),
                    "ends": [round(float(v), 3) for v in (*S0, *E0)],
                    "midY": r1(V[:, 1].mean()), "slope": round(float(np.degrees(np.arctan2(chord[1], clen))), 3),
                    "bank": round(float(np.degrees(np.arctan(kb))), 2), "poly": [r1(v) for q in hull for v in q]})
    write("road_parts.json", shapes)
    return out


def convex_hull(pts):
    """Andrew's monotone chain on the part's xz points."""
    P = sorted(set(map(tuple, np.round(pts, 2))))
    if len(P) < 3:
        return P
    def half(seq):
        h = []
        for p in seq:
            while len(h) >= 2 and (h[-1][0] - h[-2][0]) * (p[1] - h[-2][1]) - (h[-1][1] - h[-2][1]) * (p[0] - h[-2][0]) <= 0:
                h.pop()
            h.append(p)
        return h
    lo, hi = half(P), half(reversed(P))
    return lo[:-1] + hi[:-1]


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    ai_roads()
    r18_roads()
    r18_objects()
    areas()
    catalog()
