"""Where a car may go today: a classification of the county's 8 m grid for the world plan.

    python -I scripts/plan_bounds.py      -> mods/_work/plan/bounds.npy (uint8 2048 x 2048, row 0 south),
                                             mods/_work/plan/bounds.png

The areas' out-of-bounds outlines (`oobShapes`) are not the play area: they are the reset volumes, bands
alongside the roads' corridors (2.6% of the road samples fall in one, at junctions and bridges). The play
area is what is left between them, so it is worked out here:

    1 open       reachable from a road without crossing a band or a wall, ground under 40 degrees,
                 inside the envelope of the road network: legal off-road land today
    2 band       inside an out-of-bounds outline (or on a wall line): the reset
    3 enclosed   inside the envelope but cut off from the roads by bands (the inside of the west loop,
                 the central basin): opened by removing that area's bands
    4 outside    beyond the envelope: the backdrop. Needs the bands opened and the ground kept loaded
                 (streaming), the research in progress
    5 steep      inside the envelope, reachable land under 40 degrees not, ground 40 degrees or more
    0 none       no terrain

The envelope: everything a flood from the county's edge cannot reach through the bands, the walls and
the roads (the outer roads close the ring where the bands have gaps, e.g. at the south-east, where a
flood from the roads alone leaks 100 km2 into the eastern backdrop).
"""
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))     # python -I leaves the script's folder out
import plan_common as pc  # noqa: E402

N, S = 2048, 8.0


def rasterise():
    bar = Image.new("L", (N, N), 0)
    d = ImageDraw.Draw(bar)

    def cr(p):
        return [((p[i] + pc.HALF) / S, (p[i + 1] + pc.HALF) / S) for i in range(0, len(p), 2)]

    for a in pc.areas():
        for sh in a["oobShapes"]:
            d.polygon(cr(sh["p"]), fill=255)
        for sh in a["walls"]:
            d.line(cr(sh["p"]), fill=255, width=2)
    return np.array(bar) > 0


def grow(m, k):
    o = m.copy()
    for _ in range(k):
        g = o.copy()
        g[1:] |= o[:-1]; g[:-1] |= o[1:]; g[:, 1:] |= o[:, :-1]; g[:, :-1] |= o[:, 1:]
        o = g
    return o


def flood(seed, free):
    seen = seed & free
    front = seen.copy()
    while front.any():
        g = np.zeros_like(front)
        g[1:] |= front[:-1]; g[:-1] |= front[1:]; g[:, 1:] |= front[:, :-1]; g[:, :-1] |= front[:, 1:]
        g &= free & ~seen
        seen |= g
        front = g
    return seen


def build():
    H = pc.h8()
    terr = ~np.isnan(H)
    band = rasterise()
    roadm = grow(pc.road_mask(), 1)
    # the envelope: flood from the edge of the county (and from the no-terrain holes) through what is
    # neither band nor road
    edge = np.zeros((N, N), dtype=bool)
    edge[0, :] = edge[-1, :] = edge[:, 0] = edge[:, -1] = True
    edge |= ~terr
    outside = flood(edge | ~terr, ~(grow(band, 2) | roadm))
    envelope = ~outside
    sl = np.nan_to_num(pc.slope_deg(H, S), nan=90)
    free = ~grow(band, 2) & terr & (sl < 40) & envelope
    open_ = flood(pc.road_mask() & free, free)
    cls = np.zeros((N, N), dtype=np.uint8)
    cls[terr & outside] = 4
    cls[terr & envelope] = 3
    cls[terr & envelope & (sl >= 40)] = 5
    cls[open_] = 1
    cls[band] = 2
    cls[roadm & terr] = 1
    np.save(os.path.join(pc.WORK, "bounds.npy"), cls)
    for k, name in ((1, "open"), (2, "band"), (3, "enclosed"), (4, "outside"), (5, "steep")):
        print(f"{name:9s} {np.sum(cls == k) * S * S / 1e6:7.1f} km2")
    rgb = pc.terrain_rgb(H, S).astype(float)
    tint = {1: (40, 120, 255), 2: (255, 120, 0), 3: (200, 40, 200), 5: (120, 60, 160)}
    for k, c in tint.items():
        m = cls == k
        rgb[m] = rgb[m] * 0.45 + np.array(c) * 0.55
    rgb[pc.road_mask()] = (0, 0, 0)
    Image.fromarray(rgb[::-1].astype(np.uint8)).resize((1200, 1200)).save(os.path.join(pc.WORK, "bounds.png"))
    return cls


_cls = None


def classes():
    global _cls
    if _cls is None:
        p = os.path.join(pc.WORK, "bounds.npy")
        _cls = np.load(p) if os.path.exists(p) else build()
    return _cls


NAMES = {0: "none", 1: "open", 2: "band", 3: "enclosed", 4: "outside", 5: "steep"}


def status_along(poly):
    """Shares of a polyline's length in each class: {'open': .6, 'outside': .4, ...}."""
    p = pc.densify(poly, 8.0)
    c = classes()[np.clip(((p[:, 1] + pc.HALF) / S).astype(int), 0, N - 1),
                  np.clip(((p[:, 0] + pc.HALF) / S).astype(int), 0, N - 1)]
    out = {}
    for k in np.unique(c):
        out[NAMES[int(k)]] = round(float(np.mean(c == k)), 2)
    return out


def status_at(x, z):
    return NAMES[int(classes()[int(np.clip((z + pc.HALF) / S, 0, N - 1)), int(np.clip((x + pc.HALF) / S, 0, N - 1))])]


if __name__ == "__main__":
    build()
