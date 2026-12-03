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


def project_triangles(project, only=None):
    """The project's road parts as world (x, z) triangles: an array (n, 3, 2); only: object indices to take."""
    with open(os.path.join(DATA, "editor", "road_parts.json"), encoding="utf-8") as f:
        shapes = json.load(f)
    out = []
    for k, o in enumerate(project.get("objects", [])):
        t = shapes.get(o["bp"])
        if o.get("layer") != "roads" or not t or (only is not None and k not in only):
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


def raster(tris, x0, z0, tex=TEX):
    """Which of a node's 66 x 66 mask texels lie under the triangles (tex: the node's size / 64); on a coarse
    node, where a road is narrower than a texel, also the texels its triangles' middles fall in."""
    xs = x0 + (np.arange(N) - 1) * tex
    zs = z0 + (np.arange(N) - 1) * tex
    out = np.zeros((N, N), bool)
    if tex > TEX and len(tris):
        mid = tris.mean(axis=1)
        c = np.round((mid[:, 0] - x0) / tex + 1).astype(int)
        r = np.round((mid[:, 1] - z0) / tex + 1).astype(int)
        ok = (c >= 0) & (c < N) & (r >= 0) & (r < N)
        out[r[ok], c[ok]] = True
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
    ours = project_triangles(project, set(project["maskParts"]) if "maskParts" in project else None)
    if not len(project_triangles(project)):
        return []
    tree = open(os.path.join(terrain, "tree.bin"), "rb").read()
    records = T.table(tree)
    pos = T.nodes(records)
    where = {p: i for i, p in enumerate(pos)}
    game = game_triangles()
    os.makedirs(outdir, exist_ok=True)
    edits, skipped = {}, []
    # (03.12, grass tests 0.1-0.3 and 0.6: the leaf tiles' masks repainted - and, 0.6, found written into the
    # game's patched chunks0.toc - left the grass where it was) the masks are painted only when a project asks
    # (paintMasks), on every level of the terrain's tree (test 0.7: does the grass come from a coarser one?)
    todo = []
    if project.get("paintMasks") and len(ours):
        lo, hi = ours.reshape(-1, 2).min(0), ours.reshape(-1, 2).max(0)
        todo = [i for i, (nx, nz, size) in enumerate(pos)
                if records[i][2] and nx - size / 64 <= hi[0] and nx + size * 65 / 64 >= lo[0] and nz - size / 64 <= hi[1] and nz + size * 65 / 64 >= lo[1]]
    for i in todo:
        tx, tz, size = pos[i]
        tex = size / 64
        if True:
            mine = raster(ours, tx, tz, tex)
            if not mine.any():
                continue
            mine = grow(mine, margin)
            road = raster(game, tx, tz, tex) & ~mine
            core = road & ~grow(~road, 1)
            take = core if core.sum() >= 8 else road
            if take.sum() < 8:
                skipped.append((tx, tz, "no game road in this tile to copy its ground"))
                continue
            # (02.12, test 0.1: the grass stayed with the second chunk alone) everything the tile keeps about its
            # ground is copied: the second chunk's layer planes, and in the main chunk (after the heightfield,
            # 133 x 133 u16) a 2381-byte header - 17 x 17 (min, max) u16, then a 35 x 35 byte map, 8 m a cell,
            # each naming one of the planes that follow - and its own 66 x 66 planes
            extra = edits.setdefault(records[i][2][0], _load(terrain, records[i][2][0]))
            main = edits.setdefault(records[i][1], _load(terrain, records[i][1]))
            P = _planes(extra, 0)
            if P is not None:
                P[:, mine] = np.median(P[:, take], axis=1).astype(np.uint8)[:, None]
            Q = _planes(main, MAIN_PLANES)
            if Q is not None and Q.shape[0]:
                Q[:, mine] = np.median(Q[:, take], axis=1).astype(np.uint8)[:, None]
                M = np.frombuffer(main, np.uint8, 35 * 35, HF_BYTES + 1156).reshape(35, 35)
                cells = _cells(mine)
                road_cells = _cells(take)
                if road_cells.any():
                    vals, counts = np.unique(M[road_cells], return_counts=True)
                    M[cells] = vals[np.argmax(counts)]
            log(f"ground: {size:.0f} m node ({tx:.0f}, {tz:.0f}): {int(mine.sum())} texels repainted with the ground under the game's road "
                f"({0 if P is None else P.shape[0]} + {0 if Q is None else Q.shape[0]} planes)")
    for x, z, r, h in project.get("testMound", []):
        _mound(edits, terrain, records, where, x, z, r, h, log)
    if project.get("bury", True):
        _bury(project, edits, terrain, records, where, log)
    lines = []
    # (03.12) the layer-mask chunks are in no bundle Frosty knows; the game finds them in its global
    # Data/Win32/Chunks0.toc - RoadTool marks such a chunk a toc chunk ("toc"), so the mod manager writes it
    # there (a main chunk is in its sublevel's bundle and left as it is)
    for gid, data in edits.items():
        out = os.path.join(outdir, f"{gid}.bin")
        with open(out, "wb") as f:
            f.write(data)
        lines.append(f"chunkfile|{gid}|{out}|toc")
    for tx, tz, why in skipped:
        log(f"ground: tile ({tx:.0f}, {tz:.0f}) left: {why}")
    return lines


HF_BYTES = 133 * 133 * 2
MAIN_PLANES = HF_BYTES + 2381


def _load(terrain, gid):
    with open(os.path.join(terrain, "chunks", f"{gid}.bin"), "rb") as f:
        return bytearray(f.read())


def _planes(data, start):
    """A writable view of the 66 x 66 planes from start to the chunk's end (None when they do not fit)."""
    n = len(data) - start
    if n < 0 or n % (N * N):
        return None
    return np.frombuffer(data, np.uint8, n, start).reshape(-1, N, N)


def _cells(mask66):
    """The 35 x 35 map's cells (8 m, a border of one: cell (r, c) at x0 + 8(c - 1)) over a 66 x 66 mask."""
    out = np.zeros((35, 35), bool)
    for r in range(35):
        for c in range(35):
            j, k = 2 * (r - 1) + 1, 2 * (c - 1) + 1          # the 4 m texel at the same place
            if 0 <= j < N and 0 <= k < N:
                out[r, c] = mask66[j, k]
    return out


# (03.12, grass test 0.4: the grass and stones went, but a bush grew through the road and the pit showed
# under its edges) 8 m: the desert's tallest scattered bushes (a 3 m mesh at up to 2.5 x) stay below the
# asphalt; and along every edge and end a lip seals the pit: the ground 2 cm under the road's surface
# (03.12, grass test 0.7: a tree still through the road at 8 m, the bushes gone) three of the terrain's 42
# scatter types are grown 4-15 x (ids 34, 37, 41: trees): 20 m keeps them under too - the pit is out of sight
BURY = 20.0
STEP = 8.0          # in two steps: down to 8 m over the first WALL, then to BURY over the next (one 20 m step
                    # left 0.35 m slits under the edges, the heightfield's cells straddling them reach that deep)
LIP = 0.02          # the lip: this far under the road's surface
# the lip runs from 0.6 m outside a road's edge to 2.4 m inside it: 3 m, more than a heightfield cell's
# diagonal (2.8 m) - the grid lies at any angle to a road, and a narrower lip let the ground between the
# samples dip up to 0.55 m under the edge (checked 03.12)
LIP_IN = 1.4
LIP_OUT = 1.6
WALL = 2.0          # then the ground goes down to BURY over this much
END_LIP = 2.0       # at a free end the lip is only under the road's first 2 m (1 m left a 0.35 m slit): the ground before it is
                    # raised to the road instead (test 0.5: a 3 m lip across the road grew bushes there)
# (test 0.5: bushes on the shoulders and at the joints, where the lip held the ground at the road) the lip is
# now 1.6 m outside the edge and 1.4 m in (1 m in left 0.37 m gaps) - and a joint has none: it is all under the asphalt
END_OUT = 3.0       # before a free end the ground rises to the road over 3 m


def _road_pieces(project, only=None):
    """Each road part's start and end in the world (x, y, z), its half width, and the world point of any local point."""
    with open(os.path.join(DATA, "editor", "catalog.json"), encoding="utf-8") as f:
        cat = {i["name"]: i for i in json.load(f)}
    out = []
    for k, o in enumerate(project.get("objects", [])):
        it = cat.get(o["bp"])
        if o.get("layer") != "roads" or not it or not it.get("ends") or (only is not None and k not in only):
            continue
        if o.get("rot"):
            R = np.array(o["rot"], float).reshape(3, 3).T                    # columns: right, up, forward
        else:
            a = np.radians(o.get("yaw", 0.0))
            R = np.array([[np.cos(a), 0, -np.sin(a)], [0, 1, 0], [np.sin(a), 0, np.cos(a)]]).T
        at = np.array([o["x"], o.get("y", 0.0), o["z"]])
        S, E = np.array(it["ends"][:3]), np.array(it["ends"][3:])
        c = E - S
        right = np.array([c[2], 0.0, -c[0]]) / max(1e-6, np.hypot(c[0], c[2]))
        out.append({"S": at + R @ S, "E": at + R @ E, "half": (it.get("width") or 15.0) / 2,
                    "surface": (lambda t, l, R=R, at=at, S=S, c=c, right=right: at + R @ (S + t * c + l * right))})
    return out


# (03.12, grass test 0.7: "very fine holes through the holey asphalt") the game's road texture has see-through
# cracks: over the buried ground they show the pit. Under each part goes a second copy of it, turned 180 degrees
# about its middle and BACKING_DROP lower: its cracks are elsewhere, so a crack in the top shows asphalt. Only
# for flat straights - turned, a curve or a sloping part does not lie under itself (SL4 Part5 covers 97.6 % of
# itself turned: the rest is its slanted ends, under the next part at a joint and under the raised ground at a
# free end, whose ramp starts 0.02 m under the road)
BACKING_DROP = 0.15     # the copy's crown is 0.1 m ("rise"): any less and the turned copy could show through
BACKING_RISE = 0.3      # a part whose surface rises more than this has no backing


def backing(project, log=print):
    """Plan lines for the backing copies under the project's flat straight road parts."""
    with open(os.path.join(DATA, "editor", "catalog.json"), encoding="utf-8") as f:
        cat = {i["name"]: i for i in json.load(f)}
    layer = project.get("layers", {}).get("roads", "roads")
    lines, skipped = [], 0
    for o in project.get("objects", []):
        it = cat.get(o["bp"])
        if o.get("layer") != "roads" or not it or not it.get("ends"):
            continue
        if it.get("kind") != "straight" or (it.get("rise") or 0) > BACKING_RISE:
            skipped += 1
            continue
        if o.get("rot"):
            right, up, fwd = (np.array(o["rot"][k:k + 3], float) for k in (0, 3, 6))
        else:
            a = np.radians(o.get("yaw", 0.0))
            right, up, fwd = np.array([np.cos(a), 0, -np.sin(a)]), np.array([0.0, 1, 0]), np.array([np.sin(a), 0, np.cos(a)])
        e = np.array(it["ends"], float)
        mx, mz = (e[0] + e[3]) / 2, (e[2] + e[5]) / 2
        at = np.array([o["x"], o.get("y", 0.0), o["z"]]) + 2 * (right * mx + fwd * mz) - up * BACKING_DROP
        rot = "R:" + ",".join(f"{v:.6f}" for v in np.concatenate([-right, up, -fwd]))
        lines.append(f"{layer}|{o['bp']}|{at[0]:.3f}|{at[1]:.3f}|{at[2]:.3f}|{rot}")
    log(f"ground: {len(lines)} road parts backed with a turned copy {BACKING_DROP} m under them"
        + (f"; {skipped} curves, crossings or sloping parts not (their cracks may show the pit)" if skipped else ""))
    return lines


def _bury(project, edits, terrain, records, where, log):
    """The ground under the project's roads lowered BURY m under their surface, so the grass and stones the
    terrain sows there stay under the asphalt (03.12: the game reads edited heightfields - grass test 0.2's
    mound - and grass tests 0.1-0.3 showed that repainting the masks does not clear the grass). At a road's
    free ends the ground comes up to its surface instead: no step on the way on or off."""
    pieces = _road_pieces(project, set(project["buryParts"]) if "buryParts" in project else None)
    if not pieces:
        return
    ends = [p["S"] for p in pieces] + [p["E"] for p in pieces]

    def free(pt):
        return sum(1 for e in ends if np.hypot(e[0] - pt[0], e[2] - pt[2]) < 1.5) <= 1
    for p in pieces:
        p["freeS"], p["freeE"] = free(p["S"]), free(p["E"])
    pts = np.array([q for p in pieces for q in (p["S"], p["E"])])
    lo, hi = pts[:, [0, 2]].min(0) - 40, pts[:, [0, 2]].max(0) + 40
    tiles = 0
    for tz in np.arange(np.floor(lo[1] / TILE) * TILE, hi[1], TILE):
        for tx in np.arange(np.floor(lo[0] / TILE) * TILE, hi[0], TILE):
            i = where.get((float(tx), float(tz), TILE))
            if i is None:
                continue
            main = edits.get(records[i][1]) or _load(terrain, records[i][1])
            H = np.frombuffer(main, "<u2", 133 * 133, 0).reshape(133, 133)
            h = H.astype(float) / 32
            X, Z = np.meshgrid(tx + 2.0 * (np.arange(133) - 2), tz + 2.0 * (np.arange(133) - 2))
            # every road part says what the ground under it must be; where parts overlap the shallowest wins
            # (a lip of one is never dug away by another)
            want = np.full(h.shape, -np.inf)
            ramp = np.full(h.shape, -np.inf)
            for p in pieces:
                S, E = p["S"], p["E"]
                d = np.array([E[0] - S[0], E[2] - S[2]])
                L = np.hypot(*d)
                d /= L
                rt = np.array([d[1], -d[0]])
                t = ((X - S[0]) * d[0] + (Z - S[2]) * d[1]) / L          # 0..1 along the part
                lat = (X - S[0]) * rt[0] + (Z - S[2]) * rt[1]             # metres right of its axis
                near = (t > -(END_OUT + 1) / L) & (t < 1 + (END_OUT + 1) / L) & (np.abs(lat) < p["half"] + LIP_OUT + 1)
                if not near.any():
                    continue
                tn, ll = t[near], lat[near]
                surf = np.array([p["surface"](a, b)[1] for a, b in zip(np.clip(tn, 0, 1), np.clip(ll, -p["half"], p["half"]))])
                s = tn * L
                # how far in from the nearest edge or end: lips at the edges, at free ends and (narrower) at joints
                edge_in = p["half"] - np.abs(ll)
                end_in = np.minimum(s + LIP_IN - END_LIP if p["freeS"] else np.full_like(s, 1e9),
                                    (L - s) + LIP_IN - END_LIP if p["freeE"] else np.full_like(s, 1e9))
                inward = np.minimum(edge_in, end_in)
                depth = np.where(inward < LIP_IN, LIP,
                                 LIP + (STEP - LIP) * (0.5 - 0.5 * np.cos(np.pi * np.clip((inward - LIP_IN) / WALL, 0, 1)))
                                 + (BURY - STEP) * (0.5 - 0.5 * np.cos(np.pi * np.clip((inward - LIP_IN - WALL) / WALL, 0, 1))))
                under = (edge_in >= -LIP_OUT) & (tn >= 0) & (tn <= 1)
                cur = want[near]
                want[near] = np.where(under, np.maximum(cur, surf - depth), cur)
                # a free end's way on: the ground rises to the road over END_OUT m before it
                for free_end, outside in ((p["freeS"], tn < 0), (p["freeE"], tn > 1)):
                    if not free_end:
                        continue
                    dist = np.where(tn < 0, -tn * L, (tn - 1) * L)
                    on = outside & (np.abs(ll) <= p["half"] + LIP_OUT) & (dist <= END_OUT)
                    r = ramp[near]
                    ramp[near] = np.where(on, np.maximum(r, surf - LIP - 0.04 * dist), r)
            new = np.where(np.isfinite(want), want, np.maximum(h, ramp))
            if np.any(np.abs(new - h) > 0.01):                     # only a tile that changes goes into the mod
                H[...] = np.clip(np.round(new * 32), 1, 65535).astype("<u2")
                edits[records[i][1]] = main
                tiles += 1
    log(f"ground: the ground under {len(pieces)} road parts buried {BURY} m in {tiles} terrain tiles; "
        f"{sum(p['freeS'] for p in pieces) + sum(p['freeE'] for p in pieces)} free ends ramped up to the road")


def _mound(edits, terrain, records, where, x, z, radius, height, log):
    """(test) A smooth mound in the heightfield: proof that the game reads the edited terrain chunks."""
    tx, tz = np.floor(x / TILE) * TILE, np.floor(z / TILE) * TILE
    i = where.get((float(tx), float(tz), TILE))
    if i is None:
        return
    main = edits.setdefault(records[i][1], _load(terrain, records[i][1]))
    H = np.frombuffer(main, "<u2", 133 * 133, 0).reshape(133, 133)
    xs = tx + 2.0 * (np.arange(133) - 2)
    zs = tz + 2.0 * (np.arange(133) - 2)
    X, Z = np.meshgrid(xs, zs)
    d = np.hypot(X - x, Z - z)
    bump = np.where(d < radius, (np.cos(np.pi * d / radius) + 1) / 2 * height, 0.0)
    H[...] = np.clip(H + np.round(bump * 32), 0, 65535).astype("<u2")
    log(f"ground: test mound of {height} m at ({x:.0f}, {z:.0f}), radius {radius} m")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    with open(sys.argv[1], encoding="utf-8") as f:
        proj = json.load(f)
    print("\n".join(clear(proj, os.path.join(ROOT, "mods", "ground_preview"))))
