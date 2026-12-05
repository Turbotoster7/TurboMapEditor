"""The terrain's heights, from the game's terrain streaming data (docs/file-formats.md, worked out 02.12).

    python -I scripts/terrain.py ids      # the chunk ids the tree names -> data/game/terrain/ids.txt (for chunksave)
    python -I scripts/terrain.py          # the grids and the relief

Reads data/game/terrain/tree.bin (RoadTool resget levels/hp2/hp2_terrain/hp2_terrain.streamingtree_win32) and
data/game/terrain/chunks/<id>.bin (RoadTool chunksave), writes:
    data/game/terrain_2m.u16     8192 x 8192 u16, row r = z -8192 + 2r, column c = x -8192 + 2c, metres x 32
    data/game/terrain_8m.u16     2048 x 2048, the same at 8 m (the editor's quick heights)
    data/game/relief.png         2048 x 2048 shaded relief, north up (the editor's background)
"""
import os
import struct
import sys
import tempfile
import uuid

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GAME = os.path.join(ROOT, "data", "game")
TERRAIN = os.path.join(GAME, "terrain")
N = 133                  # a node's heightfield: 129 x 129 samples and a border of 2
NODATA = 0x07FF          # outside the county
HALF = 8192.0
# The table names its nodes in 7 trees, one after another, each in pre-order with the children in the
# order (x0,z0) (x1,z0) (x1,z1) (x0,z1); the trees are the county's root split this way (the south-west
# quarter in four): located 02.12 by matching 36 heightfields with the terrain decals' heights.
TREES = [(4096.0, -8192.0, -8192.0), (4096.0, -4096.0, -8192.0), (4096.0, -4096.0, -4096.0), (4096.0, -8192.0, -4096.0),
         (8192.0, 0.0, -8192.0), (8192.0, 0.0, 0.0), (8192.0, -8192.0, 0.0)]
CHILD = [(0, 0), (1, 0), (1, 1), (0, 1)]


def table(tree):
    """The chunk table at the tree's end: {u32 size, guid, u8 k, k x (u32 size, guid), u16 flags} per node;
    flags 256: the node has four children. It starts where a parse runs exactly to the file's end - the
    earliest such place (every later record boundary would too)."""
    start = next(o for o in _candidates(tree) if _parses(tree, o))
    o, out = start, []
    while o < len(tree):
        size = struct.unpack_from("<I", tree, o)[0]
        g = uuid.UUID(bytes_le=tree[o + 4:o + 20])
        k = tree[o + 20]
        p, extra = o + 21, []
        for _ in range(k):
            extra.append(uuid.UUID(bytes_le=tree[p + 4:p + 20]))
            p += 20
        flags = struct.unpack_from("<H", tree, p)[0]
        out.append((size, g, extra, flags))
        o = p + 2
    return out


def _candidates(tree):
    """Places a record could start: a plausible size, k 0 or 1."""
    for o in range(0x84, len(tree) - 23):
        if tree[o + 3] == 0 and tree[o + 20] in (0, 1) and 1000 < struct.unpack_from("<I", tree, o)[0] < 4_000_000:
            yield o


def _parses(tree, start):
    o, n = start, 0
    while o < len(tree):
        if o + 23 > len(tree):
            return False
        size, k = struct.unpack_from("<I", tree, o)[0], tree[o + 20]
        if not (0 <= size < 50_000_000) or k > 4:          # (two nodes name no chunk: size 0)
            return False
        p = o + 21 + 20 * k
        if p + 2 > len(tree) or struct.unpack_from("<H", tree, p)[0] not in (0, 256):
            return False
        o, n = p + 2, n + 1
    return o == len(tree) and n > 100


def nodes(records):
    """Each record's square: (x0, z0, size)."""
    out, i = [], [0]

    def walk(x0, z0, size):
        out.append((x0, z0, size))
        me = i[0]
        i[0] += 1
        if records[me][3] == 256:
            h = size / 2
            for dx, dz in CHILD:
                walk(x0 + dx * h, z0 + dz * h, h)
    for size, x0, z0 in TREES:
        walk(x0, z0, size)
    if len(out) != len(records):
        raise SystemExit(f"the trees name {len(out)} nodes, the table {len(records)}")
    return out


def resize(a, n):
    """Bilinear resize of a square array to n x n (corners kept)."""
    m = a.shape[0]
    t = np.linspace(0, m - 1, n)
    i0 = np.clip(np.floor(t).astype(int), 0, m - 2)
    f = t - i0
    rows = a[i0] * (1 - f)[:, None] + a[i0 + 1] * f[:, None]
    return rows[:, i0] * (1 - f)[None, :] + rows[:, i0 + 1] * f[None, :]


def build():
    tree = open(os.path.join(TERRAIN, "tree.bin"), "rb").read()
    records = table(tree)
    pos = nodes(records)
    G = 8192
    grid = np.full((G + 1, G + 1), np.nan, dtype=np.float32)
    order = sorted(range(len(records)), key=lambda j: -pos[j][2])      # coarse first, the finer over them
    painted = 0
    for j in order:
        path = os.path.join(TERRAIN, "chunks", f"{records[j][1]}.bin")
        if not os.path.exists(path):
            continue
        with open(path, "rb") as f:
            b = f.read(N * N * 2)
        if len(b) < N * N * 2:
            continue
        h = np.frombuffer(b, "<u2").reshape(N, N)
        if np.abs(np.diff(h.astype(np.int32), axis=1)).mean() > 2000:      # not a heightfield (a colour tile)
            continue
        x0, z0, size = pos[j]
        inner = h[2:131, 2:131].astype(np.float32)
        n = int(size / 2) + 1
        hole = resize((inner == NODATA).astype(np.float32), n) > 0.01
        v = resize(np.where(inner == NODATA, 0, inner), n) / 32.0
        v[hole] = np.nan
        c, r = int((x0 + HALF) / 2), int((z0 + HALF) / 2)
        tgt = grid[r:r + n, c:c + n]
        ok = ~np.isnan(v)
        tgt[ok] = v[ok]
        painted += 1
    if not painted or not np.isfinite(grid).any():
        raise SystemExit("No terrain heights were read. Extract the terrain chunks first.")
    print(f"{painted} heightfields painted; heights {np.nanmin(grid):.1f}..{np.nanmax(grid):.1f} m")
    g2 = grid[:G, :G]
    g8 = g2[::4, ::4]
    with tempfile.TemporaryDirectory(dir=GAME) as staging:
        for name, heights in [("terrain_2m.u16", g2), ("terrain_8m.u16", g8)]:
            encoded = np.where(np.isnan(heights), 0, np.round(heights * 32)).astype("<u2")
            encoded.tofile(os.path.join(staging, name))
        relief(g8, os.path.join(staging, "relief.png"))
        # The running editor reads these paths. Publish the fine grid last, once
        # the relief and fast heights are ready.
        for name in ("relief.png", "terrain_8m.u16", "terrain_2m.u16"):
            os.replace(os.path.join(staging, name), os.path.join(GAME, name))
    print("->", os.path.join(GAME, "terrain_2m.u16"), "terrain_8m.u16, relief.png")


def relief(h, path):
    """A shaded relief in TurboRivals' navy and cyan, light from the north-west; no terrain is transparent."""
    z = np.nan_to_num(h, nan=np.nanmin(h))
    gz, gx = np.gradient(z, 8.0)                       # rows go north, columns east
    nx, ny, nz = -gx, -gz, np.ones_like(z)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz)
    light = np.array([-0.5, 0.6, 0.62])
    light /= np.linalg.norm(light)
    shade = np.clip((nx * light[0] + ny * light[1] + nz * light[2]) / norm, 0, 1)
    alt = (z - np.nanmin(h)) / (np.nanmax(h) - np.nanmin(h))
    base = np.stack([14 + 40 * alt, 24 + 60 * alt, 46 + 80 * alt], -1)         # navy, lighter up high
    rgb = base * (0.45 + 0.75 * shade[..., None])
    rgb = np.clip(rgb, 0, 255).astype(np.uint8)
    a = np.where(np.isnan(h), 0, 255).astype(np.uint8)
    img = np.dstack([rgb, a])[::-1]                    # north up
    Image.fromarray(img, "RGBA").save(path, optimize=True)


def ids():
    tree = open(os.path.join(TERRAIN, "tree.bin"), "rb").read()
    with open(os.path.join(TERRAIN, "ids.txt"), "w") as f:
        for _size, g, extra, _flags in table(tree):
            for c in [g] + extra:
                print(c, file=f)
    print("->", os.path.join(TERRAIN, "ids.txt"))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "ids":
        ids()
    elif len(sys.argv) > 1:
        print(__doc__)
    else:
        build()
