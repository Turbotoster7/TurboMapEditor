"""The 3D preview's map (data/game/preview.redview) from what the extraction already wrote - no Redview
export needed (14.12).

    python -I scripts/make_preview.py [--out data/game/preview.redview]

What goes in:

- the terrain: data/game/terrain_2m.u16 as a quadtree of 129 x 129 height tiles - 1024 m and larger
  in the first load, 512 m tiles (4 m) over the whole county, 256 m tiles (2 m) over the west of the
  county (Dust Lake and the frontier), streamed by 1 km sectors as the camera comes near;
- every road part of the county (data/game/roadlib/meshes.bin, placed where the game has it): the
  asphalt in grey, the line markings lighter;
- a box for every building, tree and prop of the catalog, the size of its own box, so the project's
  objects show; R18's own buildings at their places.

The package is the viewer's (editor/web/redview/tools/pack-map-file.mjs): "RVWMAP01", the index
length, the index of [path, bytes] rows, then the files in that order. Paths are content hashes.
"""
import argparse
import gzip
import hashlib
import json
import math
import os
import struct
import sys
import time

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GAME = os.path.join(ROOT, "data", "game")
EDITOR = os.path.join(ROOT, "data", "editor")
TERRAIN = os.path.join(GAME, "terrain_2m.u16")
MESHES = os.path.join(GAME, "roadlib", "meshes.bin")
PARTS = os.path.join(GAME, "roadlib", "parts.tsv")

SAMPLES = 129
HALF = 8192
SECTOR = 1024
DETAIL = (-7168, -512, -1536, 5632)          # x0, z0, x1, z1 of the 256 m (2 m) tiles: Dust Lake, the frontier
START_VIEW = [-3770, 2580, 900, 0.6, 0.72]   # Dust Lake City: x, z, extent, yaw, pitch


class Package:
    """The files of the package, by content hash."""
    def __init__(self):
        self.files = {}

    def add(self, folder, ext, data):
        path = f"{folder}/{hashlib.sha256(data).hexdigest()[:32]}.{ext}"
        self.files.setdefault(path, data)
        return path

    def write(self, out, catalogue, heights):
        core = [("catalogue.json.gz", gzip.compress(json.dumps(catalogue, separators=(",", ":")).encode(), 6)),
                ("heights.bin.gz", gzip.compress(heights, 6))]
        rows = core + sorted(self.files.items())
        if len(rows) > 65535:
            raise RuntimeError("too many files for one package")
        index = json.dumps([[p, len(d)] for p, d in rows], separators=(",", ":")).encode()
        tmp = out + ".part"
        with open(tmp, "wb") as f:
            f.write(b"RVWMAP01" + struct.pack("<I", len(index)) + index)
            for _, d in rows:
                f.write(d)
        os.replace(tmp, out)
        return sum(len(d) for _, d in rows) + 12 + len(index)


# --- the terrain -----------------------------------------------------------------------------------------
def tiles():
    """The quadtree's tiles, [x, z, size]: every level from the whole county down to 512 m, and 256 m in
    DETAIL. The viewer takes at most 2400."""
    out = []
    size = 2 * HALF
    while size >= 512:
        for z in range(-HALF, HALF, size):
            for x in range(-HALF, HALF, size):
                out.append([x, z, size])
        size //= 2
    x0, z0, x1, z1 = DETAIL
    for z in range(z0, z1, 256):
        for x in range(x0, x1, 256):
            out.append([x, z, 256])
    if len(out) > 2400:
        raise RuntimeError(f"{len(out)} terrain tiles: the viewer takes 2400")
    return out


def grid(T, x, z, size):
    """A tile's 129 x 129 heights (row = z, as the viewer reads them) from the 2 m grid, metres x 32."""
    step = size / 128 / 2
    cols = np.clip(np.round((x + HALF) / 2 + np.arange(SAMPLES) * step).astype(int), 0, 8191)
    rows = np.clip(np.round((z + HALF) / 2 + np.arange(SAMPLES) * step).astype(int), 0, 8191)
    return np.ascontiguousarray(T[np.ix_(rows, cols)], dtype="<u2").tobytes()


def terrain(pkg):
    T = np.memmap(TERRAIN, dtype="<u2", mode="r", shape=(8192, 8192))
    tl = tiles()
    base, base_grids, sectors = [], [], {}
    for i, (x, z, size) in enumerate(tl):
        g = grid(T, x, z, size)
        if size >= SECTOR:
            base.append(i)
            base_grids.append(g)
        else:
            key = (x // SECTOR * SECTOR, z // SECTOR * SECTOR)
            sectors.setdefault(key, ([], []))
            sectors[key][0].append(i)
            sectors[key][1].append(g)
    files = []
    for (sx, sz), (ids, grids) in sorted(sectors.items()):
        files.append({"x": sx, "z": sz, "tiles": ids, "file": pkg.add("height", "gz", gzip.compress(b"".join(grids), 6))})
    return tl, {"baseTiles": base, "sectorFiles": files}, b"".join(base_grids)


# --- the models ----------------------------------------------------------------------------------------------
def mesh_part(pkg, verts, tris, tint=None):
    """One part of a model: f32 x y z u v a vertex, then u16 or u32 indices."""
    verts = np.asarray(verts, dtype="<f4").reshape(-1, 5)
    tris = np.asarray(tris).reshape(-1)
    wide = len(verts) > 65535
    data = verts.tobytes() + tris.astype("<u4" if wide else "<u2").tobytes()
    part = {"vertices": len(verts), "indices": len(tris), "indexBytes": 4 if wide else 2, "meshFile": pkg.add("mesh", "bin", data)}
    if tint:
        part["tint"] = tint
    return part


def model(name, group, parts, verts):
    radius = float(np.sqrt((np.asarray(verts)[:, :3] ** 2).sum(1)).max()) if len(verts) else 1.0
    return {"name": name, "group": group, "radius": round(radius + 0.5, 2),
            "lods": [{"triangles": sum(p["indices"] for p in parts) // 3, "parts": parts}]}


MARKING = ("ln", "line", "gutter", "marking", "stripe", "dash")


def road_models(pkg):
    """Every road part of the county: its name (the blueprint) and its model, asphalt and markings."""
    names = {}
    with open(PARTS, encoding="utf-8") as f:
        next(f)
        for line in f:
            c = line.rstrip("\n").split("\t")
            names[int(c[0])] = c[1]
    out = {}
    with open(MESHES, "rb") as f:
        data = f.read()
    at = 0
    while at < len(data):
        index, nsec = struct.unpack_from("<ii", data, at)
        at += 8
        groups = {False: ([], []), True: ([], [])}
        for _ in range(nsec):
            n, = struct.unpack_from("<H", data, at)
            sec = data[at + 2:at + 2 + n].decode("utf-8", "replace")
            at += 2 + n
            nv, nt = struct.unpack_from("<ii", data, at)
            at += 8
            v = np.frombuffer(data, "<f4", nv * 7, at).reshape(nv, 7)
            at += nv * 28
            t = np.frombuffer(data, "<i4", nt * 3, at)
            at += nt * 12
            mark = any(k in sec.lower() for k in MARKING) and "drive" not in sec.lower()
            vs, ts = groups[mark]
            base = sum(len(x) for x in vs)
            vv = np.zeros((nv, 5), np.float32)
            vv[:, :3] = v[:, :3]
            vv[:, 3:] = v[:, 3:5]
            if mark:
                vv[:, 1] += 0.02                                  # over the asphalt, not in it
            vs.append(vv)
            ts.append(t + base)
        name = names.get(index)
        if not name:
            continue
        parts, allv = [], []
        for mark in (False, True):
            vs, ts = groups[mark]
            if not vs:
                continue
            V, Tt = np.concatenate(vs), np.concatenate(ts)
            if not len(Tt):
                continue
            parts.append(mesh_part(pkg, V, Tt, [3.2, 3.1, 2.8] if mark else None))
            allv.append(V)
        if parts:
            out[name] = model(name, "Roads", parts, np.concatenate(allv))
    return out


def box(pkg, name, group, b):
    x0, y0, z0, x1, y1, z1 = b
    if y1 - y0 < 0.5:
        y1 = y0 + 0.5
    c = [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1), (x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)]
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    verts, tris = [], []
    for f in faces:                                               # own vertices a face: flat shading
        k = len(verts)
        verts += [(*c[i], 0.0, 0.0) for i in f]
        tris += [k, k + 1, k + 2, k, k + 2, k + 3]
    return model(name, group, [mesh_part(pkg, verts, tris)], verts)


GROUPS = {"building": "Buildings", "tree": "Foliage", "prop": "Structures"}


def basis(yaw):
    a = math.radians(yaw)
    c, s = math.cos(a), math.sin(a)
    return [c, 0, -s, 0, 1, 0, s, 0, c]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.getenv("TME_PREVIEW_MAP") or os.path.join(GAME, "preview.redview"))
    a = ap.parse_args()
    for need in (TERRAIN, MESHES, PARTS):
        if not os.path.exists(need):
            sys.exit(f"missing {need}: run scripts/extract.ps1 first")
    t0 = time.time()
    pkg = Package()
    tl, index, heights = terrain(pkg)
    print(f"terrain: {len(tl)} tiles, {len(index['sectorFiles'])} sectors ({time.time() - t0:.0f} s)")

    roads = road_models(pkg)
    models, rows = [], {}

    def put(x, z, row):
        rows.setdefault((math.floor(x / 512) * 512, math.floor(z / 512) * 512), []).append(row)

    with open(os.path.join(EDITOR, "road_library.json"), encoding="utf-8") as f:
        library = json.load(f)["parts"]
    for p in library:
        m = roads.get(p["bp"])
        if not m:
            continue
        models.append(m)
        k = len(models) - 1
        for tx, ty, tz in p.get("at", []):
            put(tx, tz, [k, 1, 0, 0, 0, 1, 0, 0, 0, 1, tx, ty, tz])
    nroads = len(models)
    print(f"roads: {nroads} parts ({time.time() - t0:.0f} s)")

    with open(os.path.join(EDITOR, "catalog.json"), encoding="utf-8") as f:
        catalog = json.load(f)
    named = {m["name"].lower() for m in models}
    boxes = {}
    for it in catalog:
        if it["group"] in GROUPS and it["name"].lower() not in named and it.get("box"):
            models.append(box(pkg, it["name"], GROUPS[it["group"]], it["box"]))
            boxes[it["name"].lower()] = len(models) - 1
    placed = 0
    with open(os.path.join(EDITOR, "r18_objects.json"), encoding="utf-8") as f:
        for o in json.load(f):
            k = boxes.get(o.get("full", "").lower())
            if k is None or o.get("y") is None:
                continue
            put(o["x"], o["z"], [k, *basis(o.get("yaw", 0)), o["x"], o["y"], o["z"]])
            placed += 1
    print(f"objects: {len(boxes)} box models, {placed} of R18's placed")

    catalogue = {
        "format": "redview-world-1",
        "bounds": [-HALF, -HALF, HALF, HALF],
        "unitMetres": 1 / 32,
        "tiles": tl,
        "heightIndex": index,
        "startView": START_VIEW,
        "scenery": {"models": models, "textures": {}, "tiles": [[x, z, r] for (x, z), r in sorted(rows.items())]},
    }
    size = pkg.write(a.out, catalogue, heights)
    print(f"{a.out}: {len(pkg.files) + 2} files, {size / 1024 ** 2:.0f} MB ({time.time() - t0:.0f} s)")


if __name__ == "__main__":
    main()
