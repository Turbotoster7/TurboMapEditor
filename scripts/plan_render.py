"""Pictures of the world plan: the county with every location numbered, and close-ups of the top five
with labelled contours, the routes coloured by grade and their height profiles.

    python -I scripts/plan_render.py      (after plan_routes.py) -> mods/_work/plan/plan_*.png
"""
import json
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))     # python -I leaves the script's folder out
import plan_bounds as pb  # noqa: E402
import plan_common as pc  # noqa: E402

PLAN = os.path.join(pc.EDITOR, "world_plan.json")
VCOL = {"2.1": (255, 214, 0), "2.2": (255, 140, 0), "2.3": (255, 80, 80), "2.4": (190, 90, 255),
        "3": (0, 200, 255), "4": (60, 230, 120), "5": (230, 230, 230)}
TOP5 = [("frontier", ["causeway", "dust-lake-leap", "mesa", "rimrock-strip", "lake-backroad", "junction-flats", "rimrock"],
         (-5900, 900, -3300, 4400)),
        ("highlands", ["crater-road", "crater-bowl", "highlands-lookout", "badlands-rally", "highlands-hamlet"],
         (-3800, 1500, -800, 3700)),
        ("rim", ["rim-road", "rim-return", "rimrock", "triangle-mesa", "canyon-skybridge"], (-6600, 3700, -2900, 6400)),
        ("escarpment", ["escarpment-grade", "high-plains"], (-8150, 1500, -5400, 3300)),
        ("snowline", ["snowline-pass", "snowmelt", "horseshoe-basin"], (2900, -4100, 7600, -1700))]


def grade_colour(g):
    return (60, 220, 90) if g < 6 else (255, 220, 0) if g < 9 else (255, 120, 0) if g < 12 else (255, 40, 40)


def draw_base(v, contour=None, bold=None, dim_outside=True):
    h = v.sample()
    rgb = pc.terrain_rgb(h, 1 / v.k, 0, 1300).astype(float)
    if dim_outside:
        # the play area's classes under each pixel: outside a bit darker, bands a faint orange
        xs = v.x0 + (np.arange(v.W) + 0.5) / v.k
        zs = v.z1 - (np.arange(v.H) + 0.5) / v.k
        C = pb.classes()
        ci = np.clip(((xs + pc.HALF) / 8).astype(int), 0, 2047)
        ri = np.clip(((zs + pc.HALF) / 8).astype(int), 0, 2047)
        cls = C[ri][:, ci]
        rgb[cls == 4] *= 0.72
        rgb[cls == 3] = rgb[cls == 3] * 0.8 + np.array([120, 40, 120]) * 0.2
        rgb[cls == 2] = rgb[cls == 2] * 0.75 + np.array([255, 130, 0]) * 0.25
    if contour:
        m, _ = pc.contour_mask(h, contour)
        rgb[m] *= 0.62
    if bold:
        m, _ = pc.contour_mask(h, bold)
        rgb[m] *= 0.25
    return Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).convert("RGBA"), h


def contour_labels(d, v, h, bold):
    """Height labels on the bold contours, spread out (no two within 120 px)."""
    m, b = pc.contour_mask(h, bold)
    ys, xs = np.nonzero(m[::6, ::6])
    placed = []
    f = pc.font(12, True)
    for y, x in zip(ys * 6, xs * 6):
        if x < 30 or y < 20 or x > v.W - 60 or y > v.H - 20:
            continue
        if any(abs(x - px) < 120 and abs(y - py) < 120 for px, py in placed):
            continue
        val = int(round(np.nanmax(h[max(0, y - 1):y + 2, max(0, x - 1):x + 2]) / bold) * bold)
        t = f"{val}"
        d.rectangle([x - 2, y - 7, x + 7 * len(t) + 2, y + 8], fill=(255, 255, 255, 170))
        d.text((x, y - 7), t, fill=(40, 30, 20), font=f)
        placed.append((x, y))


def roads_layer(d, v, width=3):
    for s in pc.roads():
        if s["off"]:
            continue
        p = np.array(s["p"]).reshape(-1, 2)
        if p[:, 0].max() < v.x0 or p[:, 0].min() > v.x1 or p[:, 1].max() < v.z0 or p[:, 1].min() > v.z1:
            continue
        d.line(v.pts(s["p"]), fill=(15, 15, 25, 255), width=width)


def zones_layer(d, v):
    for zn in pc.zones():
        d.polygon(v.pts([c for q in zn["outline"] for c in q]), outline=(0, 210, 255, 150))


def badge(d, x, y, n, col, r=11):
    d.ellipse([x - r, y - r, x + r, y + r], fill=(20, 24, 38, 235), outline=col, width=3)
    f = pc.font(13 if n < 10 else 12, True)
    t = str(n)
    w = d.textlength(t, font=f)
    d.text((x - w / 2, y - 8), t, fill=(255, 255, 255), font=f)


def draw_loc(d, v, loc, width=4, by_grade=False):
    col = VCOL[loc["version"]] + (255,)
    for key in ("route",):
        if key in loc:
            pts = v.pts(loc[key])
            if by_grade and len(pts) > 2 and "route_y" in loc:
                P = pc.densify3(np.c_[np.array(loc[key]).reshape(-1, 2), loc["route_y"]], 16.0)
                q = [v.px(x, z) for x, z in P[:, :2]]
                seg = np.maximum(np.hypot(*np.diff(P[:, :2], axis=0).T), 1e-6)
                g = np.abs(np.diff(P[:, 2])) / seg * 100
                g = np.concatenate([g, g[-1:]])
                for i in range(len(q) - 1):
                    d.line([q[i], q[i + 1]], fill=grade_colour(g[i]) + (255,), width=width + 2)
            else:
                d.line(pts, fill=(0, 0, 0, 200), width=width + 3)
                d.line(pts, fill=col, width=width)
    if "spur" in loc:
        d.line(v.pts(loc["spur"]["route"]), fill=(0, 0, 0, 200), width=5)
        d.line(v.pts(loc["spur"]["route"]), fill=col, width=3)
    if "ramp" in loc:
        d.line(v.pts(loc["ramp"]["line"]), fill=(255, 255, 255, 255), width=width + 1)
    if "site" in loc:
        d.polygon(v.pts(loc["site"]["polygon"]), outline=col, width=3, fill=col[:3] + (60,))


def anchor(v, loc):
    x, z = loc["centre"]
    if "route" in loc and "site" not in loc:
        r = np.array(loc["route"]).reshape(-1, 2)
        x, z = r[len(r) // 2]
    return v.px(x, z)


def overview(plan):
    v = pc.View(-8192, -7400, 8192, 8192, 2400)
    img, h = draw_base(v, contour=100, bold=500)
    ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    zones_layer(d, v)
    roads_layer(d, v, 2)
    for loc in plan["locations"]:
        draw_loc(d, v, loc, 4)
    X, Y = v.px(*plan["dust_lake_city"]["centre"])
    d.rectangle([X - 9, Y - 9, X + 9, Y + 9], fill=(255, 255, 255, 255), outline=(0, 0, 0, 255), width=2)
    img = Image.alpha_composite(img, ov)
    d = ImageDraw.Draw(img)
    f = pc.font(16, True)
    d.text((X + 12, Y - 10), "Dust Lake City", fill=(255, 255, 255), font=f, stroke_width=3, stroke_fill=(0, 0, 0))
    spots = []
    for loc in plan["locations"]:
        x, y = anchor(v, loc)
        # nudge badges apart
        for _ in range(12):
            clash = [s for s in spots if math.hypot(s[0] - x, s[1] - y) < 24]
            if not clash:
                break
            x, y = x + 18, y - 14
        spots.append((x, y))
        badge(d, x, y, loc["n"], VCOL[loc["version"]])
    # grid
    fg = pc.font(14, True)
    for gx in range(-8000, 8001, 2000):
        X, _ = v.px(gx, 0)
        d.text((X + 3, 3), f"x {gx}", fill=(255, 255, 255), font=fg, stroke_width=2, stroke_fill=(0, 0, 0))
        d.line([(X, 0), (X, v.H)], fill=(255, 255, 255, 50))
    for gz in range(-6000, 8001, 2000):
        _, Y = v.px(0, gz)
        d.text((3, Y + 3), f"z {gz}", fill=(255, 255, 255), font=fg, stroke_width=2, stroke_fill=(0, 0, 0))
        d.line([(0, Y), (v.W, Y)], fill=(255, 255, 255, 50))
    # legend panel on the right (the county's empty north-east corner)
    lx, ly = 1560, 20
    d.rectangle([lx - 10, ly - 10, v.W - 10, ly + 960], fill=(14, 20, 34, 235), outline=(0, 200, 255))
    d.text((lx, ly), "TurboRivals world plan - Redview County", fill=(0, 220, 255), font=pc.font(20, True))
    ly += 34
    fl = pc.font(14)
    names = {"2.1": "v2.1 Dust Lake Frontier", "2.2": "v2.2 Highlands", "2.3": "v2.3 Canyon Rim",
             "2.4": "v2.4 Escape routes and lookouts", "3": "v3 Escarpment and High Plains", "4": "v4 Snowline (east)",
             "5": "v5 The North"}
    col2 = 0
    for ver in VCOL:
        d.text((lx, ly), names[ver], fill=VCOL[ver], font=pc.font(15, True))
        ly += 20
        for loc in plan["locations"]:
            if loc["version"] == ver:
                d.text((lx + 14, ly), f"{loc['n']:2d}  {loc['name']}", fill=(235, 235, 235), font=fl)
                ly += 18
        ly += 6
    ly += 6
    for t, c in (("darker ground: outside today's play area", (170, 170, 170)), ("orange tint: out-of-bounds bands", (255, 150, 60)),
                 ("purple tint: enclosed by bands", (200, 120, 220)), ("cyan outlines: streaming zones", (0, 210, 255)),
                 ("black: existing roads; white square: city", (255, 255, 255)), ("contours 100 m, bold 500 m", (200, 200, 200))):
        d.text((lx, ly), t, fill=c, font=pc.font(13))
        ly += 17
    path = pc.save(img.convert("RGB"), "plan_overview.png")
    print("->", path)


def profile_panel(img, loc, x0, y0, w, hgt):
    d = ImageDraw.Draw(img)
    d.rectangle([x0, y0, x0 + w, y0 + hgt], fill=(14, 20, 34, 230), outline=(0, 200, 255))
    # the road's own heights (route_y) and the ground under it
    P = pc.densify3(np.c_[np.array(loc["route"]).reshape(-1, 2), loc["route_y"]], 8.0)
    y = P[:, 2]
    yg = pc.height(P[:, 0], P[:, 1])
    seg = np.maximum(np.hypot(*np.diff(P[:, :2], axis=0).T), 1e-6)
    gr = np.abs(np.diff(y)) / seg * 100
    prof = {"_g": gr, "grade_p95": round(float(np.percentile(gr, 95)), 1), "grade_max": round(float(gr.max()), 1)}
    L = float(seg.sum())
    lo, hi = float(np.nanmin(np.minimum(y, yg))) - 10, float(np.nanmax(np.maximum(y, yg))) + 10
    s = np.concatenate([[0], np.cumsum(seg)])
    gpts = [(x0 + 40 + (w - 60) * si / max(L, 1), y0 + hgt - 22 - (hgt - 44) * (yi - lo) / max(hi - lo, 1))
            for si, yi in zip(s, np.nan_to_num(yg, nan=lo))]
    d.line(gpts, fill=(150, 130, 110), width=1)
    pts = [(x0 + 40 + (w - 60) * si / max(L, 1), y0 + hgt - 22 - (hgt - 44) * (yi - lo) / max(hi - lo, 1)) for si, yi in zip(s, y)]
    g = np.concatenate([prof["_g"], prof["_g"][-1:]])
    for i in range(len(pts) - 1):
        d.line([pts[i], pts[i + 1]], fill=grade_colour(g[i]), width=3)
    f = pc.font(12)
    d.text((x0 + 4, y0 + 4), f"{loc['n']} {loc['name']}: {L / 1000:.2f} km, {lo + 10:.0f}-{hi - 10:.0f} m, "
           f"grade p95 {prof['grade_p95']}% max {prof['grade_max']}%", fill=(255, 255, 255), font=pc.font(13, True))
    d.text((x0 + 4, y0 + hgt - 18), "road: green <6%  yellow 6-9%  orange 9-12%  red >12%; brown: the ground today",
           fill=(200, 200, 200), font=f)
    d.text((x0 + 4, y0 + 22), f"{hi - 10:.0f}", fill=(200, 200, 200), font=f)
    d.text((x0 + 4, y0 + hgt - 36), f"{lo + 10:.0f}", fill=(200, 200, 200), font=f)


def closeup(plan, name, ids, box, rank):
    x0, z0, x1, z1 = box
    v = pc.View(x0, z0, x1, z1, 1600)
    span = (x1 - x0)
    step, bold = (10, 50) if span < 3200 else (20, 100)
    img, h = draw_base(v, contour=step, bold=bold)
    ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    zones_layer(d, v)
    roads_layer(d, v, 4)
    by = {loc["id"]: loc for loc in plan["locations"]}
    for loc in plan["locations"]:          # all of them for context; the close-up's own roads by grade
        draw_loc(d, v, loc, 5, by_grade=loc["id"] in ids and loc["kind"] in ("road", "dirt"))
    X, Y = v.px(*plan["dust_lake_city"]["centre"])
    if 0 <= X < v.W and 0 <= Y < v.H:
        d.rectangle([X - 10, Y - 10, X + 10, Y + 10], fill=(255, 255, 255, 255), outline=(0, 0, 0, 255), width=2)
    img = Image.alpha_composite(img, ov)
    d = ImageDraw.Draw(img)
    contour_labels(d, v, h, bold)
    if 0 <= X < v.W and 0 <= Y < v.H:
        d.text((X + 14, Y - 10), "Dust Lake City", fill=(255, 255, 255), font=pc.font(16, True), stroke_width=3, stroke_fill=(0, 0, 0))
    for loc in plan["locations"]:
        x, y = anchor(v, loc)
        if 0 <= x < v.W and 0 <= y < v.H:
            badge(d, x, y, loc["n"], VCOL[loc["version"]], 13)
            d.text((x + 16, y - 8), loc["name"], fill=(255, 255, 255), font=pc.font(14, True), stroke_width=3, stroke_fill=(0, 0, 0))
    # scale bar
    bar = 500 if span > 2500 else 250
    d.rectangle([20, v.H - 30, 20 + bar * v.k, v.H - 24], fill=(255, 255, 255))
    d.text((20, v.H - 50), f"{bar} m   contours {step} m (labelled {bold} m)", fill=(255, 255, 255), font=pc.font(13, True),
           stroke_width=2, stroke_fill=(0, 0, 0))
    roads = [by[i] for i in ids if i in by and "route_y" in by[i]]
    py = 10
    for loc in roads[:3]:
        profile_panel(img, loc, v.W - 610, py, 600, 150)
        py += 160
    path = pc.save(img.convert("RGB"), f"plan_top{rank}_{name}.png")
    print("->", path)


def main():
    plan = json.load(open(PLAN, encoding="utf-8"))
    overview(plan)
    only = sys.argv[1:]
    for rank, (name, ids, box) in enumerate(TOP5, 1):
        if not only or name in only:
            closeup(plan, name, ids, box, rank)


if __name__ == "__main__":
    main()
