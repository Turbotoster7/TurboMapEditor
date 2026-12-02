"""A showroom of every building in the game (02.12, the maintainer: "all the houses in the game, to
test them all"): the building blueprints (RoadTool buildings -> data/buildings.csv) in rows on the
dry lake by the R18 lake road, where the village stands (the village is off during these tests),
fronts toward the road, numbered. One mod a batch: a few dozen types, so one that breaks the game
can be found in its batch, and the 32-bit game is not handed everything at once.

    python showroom.py        -> plans/showroom_NN.txt, .png, .md (the numbers and names)
"""
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
GROUND = 281.70
STATIC = "levels/hp2/r18_sl4/layer2_r18_sl4_dz1_static"
O = np.array([-3876.0, 2789.0])                         # the village's grid (village_r18.py)
H = math.radians(36.0)
d = np.array([math.sin(H), math.cos(H)])
n = np.array([math.cos(H), -math.sin(H)])
def world(u, v): return O + u * d + v * n
def heading(vec): return math.degrees(math.atan2(vec[0], vec[1]))
YAW = heading(-n)                                       # local +z toward the road, local +x along +u

GAP, LANE = 8.0, 16.0                                   # between buildings in a row; the lane between rows
MID = dict(u0=-55.0, u1=235.0, v0=16.0, v1=262.0)       # the flat part by the road and the lake beyond it
BIG = dict(u0=-55.0, u1=430.0, v0=16.0, v1=300.0)       # the big lots and plots get the lake to themselves
TINY, LARGE = 3.0, 60.0                                 # footprints under 3 m are parts (doors, pillars)

rows = []
for line in open(os.path.join(DATA, "buildings.csv")).read().splitlines()[1:]:
    f = line.split("|")
    b = tuple(map(float, f[2:8]))
    w, h, dz = b[3] - b[0], b[4] - b[1], b[5] - b[2]
    folder = "/".join(f[0].split("/")[3:5])
    rows.append(dict(name=f[0], uses=int(f[1]), box=b, w=w, h=h, dz=dz, folder=folder))
parts = [r for r in rows if max(r["w"], r["dz"]) < TINY]
mids = [r for r in rows if TINY <= max(r["w"], r["dz"]) <= LARGE]
bigs = [r for r in rows if max(r["w"], r["dz"]) > LARGE]

def pack(items, area):
    """Shelf packing: rows along u, each as deep as its deepest building, a lane between rows.
    Returns the batches: lists of (item, u origin, v origin)."""
    batches, cur = [], []
    u, v, depth = area["u0"], area["v0"], 0.0
    for r in items:
        if r["w"] > area["u1"] - area["u0"] or r["dz"] > area["v1"] - area["v0"]:
            print("  too big for any batch:", r["name"].split("/")[-1], round(r["w"]), "x", round(r["dz"])); continue
        if u + r["w"] > area["u1"]:                     # next row
            u, v, depth = area["u0"], v + depth + LANE, 0.0
        if v + r["dz"] > area["v1"]:                    # next batch
            batches.append(cur); cur = []
            u, v, depth = area["u0"], area["v0"], 0.0
        b = r["box"]
        # yaw toward the road: local x -> +u, local z -> -v; the box's min x at u, its max z at v
        cur.append((r, u - b[0], v + b[5]))
        u += r["w"] + GAP
        depth = max(depth, r["dz"])
    if cur: batches.append(cur)
    return batches

order = lambda r: (r["folder"], -r["dz"], r["name"])
batches = pack(sorted(mids, key=order), MID) + pack(sorted(bigs, key=lambda r: (-r["dz"], r["name"])), BIG)

try:
    font = ImageFont.truetype("C:/Windows/Fonts/arialbd.ttf", 13)
except Exception:
    font = ImageFont.load_default()
summary = []
for i, batch in enumerate(batches, 1):
    tag = f"{i:02d}"
    lines = [f"# TurboRivals buildings test {tag}: {len(batch)} building types, fronts toward the lake road"]
    md = [f"# TurboRivals buildings test {tag}", "",
          "Numbers as on the picture; from the road's side (left to right = along the road, south-east).", "",
          "| nr | building | region | size (m) | in game layers |", "|---|---|---|---|---|"]
    for k, (r, uo, vo) in enumerate(batch, 1):
        p = world(uo, vo)
        lines.append(f"{STATIC}|{r['name']}|{p[0]:.2f}|{GROUND - 0.10:.2f}|{p[1]:.2f}|{YAW:.2f}")
        md.append(f"| {k} | {r['name'].split('/')[-1]} | {r['folder']} | {r['w']:.0f} x {r['dz']:.0f} x {r['h']:.0f} | {r['uses']} |")
    open(os.path.join(HERE, f"showroom_{tag}.txt"), "w").write("\n".join(lines) + "\n")
    open(os.path.join(HERE, f"showroom_{tag}.md"), "w", encoding="utf-8").write("\n".join(md) + "\n")
    area = BIG if any(max(r["w"], r["dz"]) > LARGE for r, _, _ in batch) else MID
    S = 2.0
    img = Image.new("RGB", (int((area["u1"] - area["u0"] + 40) * S), int((area["v1"] + 40) * S)), (232, 220, 192))
    dr = ImageDraw.Draw(img)
    def px(u, v): return ((u - area["u0"] + 20) * S, (area["v1"] + 20 - v) * S)
    dr.rectangle([px(area["u0"] - 20, 8), px(area["u1"] + 20, -8)], fill=(120, 120, 130))
    dr.text(px(area["u0"], -2), "lake road  ->  south-east (toward the scrapyard)", fill=(255, 255, 255), font=font)
    for k, (r, uo, vo) in enumerate(batch, 1):
        b = r["box"]
        u0_, u1_, v0_, v1_ = uo + b[0], uo + b[3], vo - b[5], vo - b[2]
        dr.rectangle([px(u0_, v1_), px(u1_, v0_)], fill=(205, 155, 85), outline=(0, 0, 0))
        dr.text(px((u0_ + u1_) / 2 - 3, (v0_ + v1_) / 2 + 2), str(k), fill=(0, 0, 0), font=font)
    img.save(os.path.join(HERE, f"showroom_{tag}.png"))
    folders = sorted({r["folder"] for r, _, _ in batch})
    summary.append(f"{tag}: {len(batch):3} types  ({', '.join(folders)[:110]})")
print(f"{len(rows)} blueprints: {len(parts)} parts left out, {len(mids)} buildings, {len(bigs)} big lots -> {len(batches)} batches")
print("\n".join(summary))
