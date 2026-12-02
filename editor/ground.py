"""The ground under a project's roads (02.12, experimental): no grass, no stones.

The terrain's grass tufts and stones are sown by its layers' masks: every 256 m terrain tile has, in its
second chunk, one 66 x 66 byte plane a layer it uses (4 m a texel, a border of one: texel (r, c) at
x0 + 4(c - 1), z0 + 4(r - 1); checked 02.12 by the planes running on across the tiles' seams). Under the
game's own roads those masks hold the road's own mix of layers - no grass grows there. So under each of
the project's road parts this paints the mix the game has under its road in the same tile (each layer's
median under the R18 roads' asphalt there). Tiles with no game road in them are left as they are.

    python -I editor/ground.py projects/x.json        # what it would change, and a picture of it
"""
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import terrain as T  # noqa: E402  # pyright: ignore[reportMissingImports]

DATA = os.path.join(ROOT, "data")
TILE, TEX, N = 256.0, 4.0, 66


def _basis(o):
    if o.get("rot"):
        r = o["rot"]
        return (r[0], r[2]), (r[6], r[8])               # right (x, z), forward (x, z)
    a = np.radians(o.get("yaw", 0.0))
    return (np.cos(a), -np.sin(a)), (np.sin(a), np.cos(a))


def project_triangles(project):
    """The project's road parts as world (x, z) triangles: an array (n, 3, 2)."""
    with open(os.path.join(DATA, "editor", "road_parts.json"), encoding="utf-8") as f:
        shapes = json.load(f)
    out = []
    for o in project.get("objects", []):
        t = shapes.get(o["bp"])
        if o.get("layer") != "roads" or not t:
            continue
        (rx, rz), (fx, fz) = _basis(o)
        L = np.asarray(t, dtype=float).reshape(-1, 2)
        W = np.stack([o["x"] + L[:, 0] * rx + L[:, 1] * fx, o["z"] + L[:, 0] * rz + L[:, 1] * fz], 1)
        out.append(W.reshape(-1, 3, 2))
    return np.concatenate(out) if out else np.zeros((0, 3, 2))


def game_triangles():
    tris = []
    with open(os.path.join(DATA, "game", "r18_roads.csv")) as f:
        for line in f:
            v = list(map(float, line.split(",")[1:]))
            tris.append(((v[0], v[2]), (v[3], v[5]), (v[6], v[8])))
    return np.asarray(tris, dtype=float)


def raster(tris, x0, z0):
    """Which of a tile's 66 x 66 mask texels lie under the triangles."""
    xs = x0 + (np.arange(N) - 1) * TEX
    zs = z0 + (np.arange(N) - 1) * TEX
    out = np.zeros((N, N), bool)
    lo, hi = tris.min(axis=1), tris.max(axis=1)
    near = (hi[:, 0] >= xs[0] - 1) & (lo[:, 0] <= xs[-1] + 1) & (hi[:, 1] >= zs[0] - 1) & (lo[:, 1] <= zs[-1] + 1)
    for (ax, az), (bx, bz), (cx, cz) in tris[near]:
        c0, c1 = np.searchsorted(xs, min(ax, bx, cx)), np.searchsorted(xs, max(ax, bx, cx), "right")
        r0, r1 = np.searchsorted(zs, min(az, bz, cz)), np.searchsorted(zs, max(az, bz, cz), "right")
        if c0 >= c1 or r0 >= r1:
            continue
        X, Z = np.meshgrid(xs[c0:c1], zs[r0:r1])
        d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
        if abs(d) < 1e-9:
            continue
        l1 = ((bz - cz) * (X - cx) + (cx - bx) * (Z - cz)) / d
        l2 = ((cz - az) * (X - cx) + (ax - cx) * (Z - cz)) / d
        out[r0:r1, c0:c1] |= (l1 >= -1e-6) & (l2 >= -1e-6) & (1 - l1 - l2 >= -1e-6)
    return out


def grow(m, r):
    out = m.copy()
    for dz in range(-r, r + 1):
        for dx in range(-r, r + 1):
            if dx * dx + dz * dz <= r * r:
                out |= np.roll(np.roll(m, dz, 0), dx, 1)
    return out


def clear(project, outdir, log=print, margin=1):
    """Paints the ground under the project's roads; returns the plan lines (chunkfile|id|path)."""
    terrain = os.path.join(DATA, "game", "terrain")
    if not os.path.exists(os.path.join(terrain, "tree.bin")):
        log("ground: no terrain data (scripts/extract.ps1) - the grass stays")
        return []
    ours = project_triangles(project)
    if not len(ours):
        return []
    tree = open(os.path.join(terrain, "tree.bin"), "rb").read()
    records = T.table(tree)
    where = {p: i for i, p in enumerate(T.nodes(records))}
    game = game_triangles()
    lo, hi = ours.reshape(-1, 2).min(0), ours.reshape(-1, 2).max(0)
    os.makedirs(outdir, exist_ok=True)
    lines, skipped = [], []
    for tz in np.arange(np.floor((lo[1] - TEX) / TILE) * TILE, hi[1] + TEX, TILE):
        for tx in np.arange(np.floor((lo[0] - TEX) / TILE) * TILE, hi[0] + TEX, TILE):
            i = where.get((float(tx), float(tz), TILE))
            if i is None or not records[i][2]:
                continue
            mine = raster(ours, tx, tz)
            if not mine.any():
                continue
            mine = grow(mine, margin)
            path = os.path.join(terrain, "chunks", f"{records[i][2][0]}.bin")
            data = bytearray(open(path, "rb").read())
            if len(data) % (N * N):
                skipped.append((tx, tz, "odd chunk"))
                continue
            P = np.frombuffer(bytes(data), np.uint8).reshape(-1, N, N).copy()
            road = raster(game, tx, tz) & ~mine
            core = road & ~grow(~road, 1)
            take = core if core.sum() >= 8 else road
            if take.sum() < 8:
                skipped.append((tx, tz, "no game road in this tile to copy its ground"))
                continue
            mix = np.median(P[:, take], axis=1).astype(np.uint8)
            P[:, mine] = mix[:, None]
            out = os.path.join(outdir, f"{records[i][2][0]}.bin")
            with open(out, "wb") as f:
                f.write(P.tobytes())
            lines.append(f"chunkfile|{records[i][2][0]}|{out}")
            log(f"ground: tile ({tx:.0f}, {tz:.0f}): {int(mine.sum())} texels repainted with the road's mix of {P.shape[0]} layers")
    for tx, tz, why in skipped:
        log(f"ground: tile ({tx:.0f}, {tz:.0f}) left: {why}")
    return lines


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    with open(sys.argv[1], encoding="utf-8") as f:
        proj = json.load(f)
    print("\n".join(clear(proj, os.path.join(ROOT, "mods", "ground_preview"))))
