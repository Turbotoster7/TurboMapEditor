"""Fills docs/world_plan.md's tables from data/editor/world_plan.json (between the <!-- ...:start/end -->
markers and in the roadmap's object column), so the document's numbers are the measured ones.

    python -I scripts/plan_doc.py
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))     # python -I leaves the script's folder out
import plan_common as pc  # noqa: E402

DOC = os.path.join(pc.ROOT, "docs", "world_plan.md")
# buildings a place needs (a designer's sizing: a town's main street and blocks, a village's crossroads)
BUILDINGS = {"town": (60, 100), "village": (25, 40), "hamlet": (10, 15), "arena": (0, 5), "lookout": (0, 2),
             "jump": (0, 0), "drag": (0, 0), "landmark": (0, 0), "road": (0, 0), "dirt": (0, 0)}
PROPS = {"town": 80, "village": 40, "hamlet": 15, "arena": 20, "lookout": 6, "jump": 10, "drag": 20,
         "landmark": 0, "road": 0, "dirt": 0}


def share(b):
    return " / ".join(f"{int(round(b.get(k, 0) * 100))}" for k in ("open", "band", "enclosed", "outside"))


def tables(plan):
    roads = ["| n | road | kind | v | length km | climb m | grade p95 / max % | tightest bend m | hairpins | "
             "cut/fill max m | bounds o/b/e/out % | zone % | ends on | parts | terrain tiles |",
             "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    sites = ["| n | place | kind | v | centre (x, z) | y m | size m | span m | flat % | road m | bounds | zone | node m |",
             "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for loc in plan["locations"]:
        st = loc.get("stats")
        if loc["kind"] in ("road", "dirt") and st and "ends" in st and not st.get("routed", True):
            roads.append(f"| {loc['n']} | {loc['name']} | {loc['kind']} | {loc['version']} | ~{st['length_m'] / 1000:.1f} | "
                         f"- | not routed: no line under 14% (designer's legs) | - | - | - | {share(st['bounds'])} | "
                         f"{int(st['zone_share_today'] * 100)} | - | - | - |")
        elif loc["kind"] in ("road", "dirt") and st and "ends" in st:
            e = st["ends"]
            ends = "; ".join(f"{x['road_name']} {x['road_dist']} m" for x in e)
            roads.append(f"| {loc['n']} | {loc['name']} | {loc['kind']} | {loc['version']} | {st['length_m'] / 1000:.2f} | "
                         f"{st['climb_m']:.0f} | {st['grade_p95_pct']} / {st['grade_max_pct']} | {st['min_radius_m']:.0f} | "
                         f"{st['hairpins']} | {st['cut_fill_max_m']} | {share(st['bounds'])} | {int(st['zone_share_today'] * 100)} | "
                         f"{ends} | {st['parts_today'] or 'dirt'} | {st['terrain_tiles_256m']} |")
        elif st and loc["kind"] in ("drag", "road"):
            roads.append(f"| {loc['n']} | {loc['name']} | {loc['kind']} | {loc['version']} | {st['length_m'] / 1000:.2f} | "
                         f"{st.get('y_range_m', '')} (range) | {st['grade_max_pct']} max | straight | 0 | - | "
                         f"{share(st['bounds'])} | {int(st['zone_share_today'] * 100)} | - | {st.get('parts_today', '')} | - |")
        if "site" in loc:
            s = loc["site"]
            c = loc["centre"]
            w = loc.get("size", None)
            poly = s["polygon"]
            xs, zs = poly[0::2], poly[1::2]
            size = f"{max(xs) - min(xs):.0f} x {max(zs) - min(zs):.0f}"
            sites.append(f"| {loc['n']} | {loc['name']} | {loc['kind']} | {loc['version']} | ({c[0]}, {c[1]}) | {s['y']} | "
                         f"{size} | {s['y_span_m']} | {int(s['flat_share_under_5deg'] * 100)} | {s['road_dist']} | {s['bounds']} | "
                         f"{s['zone_today'] or 'none (%s m to %s)' % (s['nearest_zone']['dist_m'], s['nearest_zone']['id'])} | "
                         f"{s['terrain_node_m']:.0f} |")
            if "ramp" in loc:
                r = loc["ramp"]["stats"]
                sites.append(f"| | ramp | | | {loc['ramp']['line'][:2]} -> {loc['ramp']['line'][2:]} | +{r['rise_m']} | "
                             f"{r['length_m']:.0f} long | fill max {r['fill_max_m']} | {r['grade_pct']}% | | | | |")
            if "spur" in loc:
                r = loc["spur"]["stats"]
                sites.append(f"| | access spur | dirt | | | | {r['length_m']:.0f} long | climb {r['climb_m']:.0f} | "
                             f"p95 {r['grade_p95_pct']}% | | | | |")
    return "\n".join(["### Roads", "", *roads, "", "### Places", "", *sites])


def play(plan):
    out = []
    for loc in plan["locations"]:
        out.append(f"- **{loc['n']}. {loc['name']}** ({loc['kind']}, v{loc['version']}). {loc['play']} "
                   f"*Risks:* {loc['risks']}")
    return "\n".join(out)


def events(plan):
    out = ["| event | type | v | route | why |", "|---|---|---|---|---|"]
    for e in plan["events"]:
        out.append(f"| {e['name']} | {e['type']} | {e['version']} | {' > '.join(e['path'])} | {e['note']} |")
    return "\n".join(out)


def estimate(plan, ver):
    parts = tiles = b0 = b1 = props = 0
    for loc in plan["locations"]:
        if loc["version"] != ver:
            continue
        st = loc.get("stats") or {}
        parts += st.get("parts_today", 0) or 0
        tiles += st.get("terrain_tiles_256m", 0) or 0
        if "ramp" in loc:
            parts += loc["ramp"]["stats"]["parts_today"]
        if "spur" in loc:
            tiles += loc["spur"]["stats"]["terrain_tiles_256m"]
        lo, hi = BUILDINGS.get(loc["kind"], (0, 0))
        b0, b1 = b0 + lo, b1 + hi
        props += PROPS.get(loc["kind"], 0)
    return (f"~{parts} road parts, {b0}-{b1} buildings, ~{props} props, {tiles} terrain tiles "
            f"(~{tiles * 0.1:.1f} MB)")


def put(doc, tag, text):
    return re.sub(f"<!-- {tag}:start -->.*?<!-- {tag}:end -->", lambda m: f"<!-- {tag}:start -->\n{text}\n<!-- {tag}:end -->",
                  doc, flags=re.S)


def main():
    plan = json.load(open(os.path.join(pc.EDITOR, "world_plan.json"), encoding="utf-8"))
    doc = open(DOC, encoding="utf-8").read()
    doc = put(doc, "tables", tables(plan))
    doc = put(doc, "play", play(plan))
    doc = put(doc, "events", events(plan))
    for ver, tag in (("2.1", "v21"), ("2.2", "v22"), ("2.3", "v23"), ("2.4", "v24"), ("3", "v3"), ("4", "v4"), ("5", "v5")):
        doc = re.sub(f"<!-- {tag} -->[^|]*", f"<!-- {tag} -->{estimate(plan, ver)} ", doc)
    open(DOC, "w", encoding="utf-8").write(doc)
    print("->", DOC)


if __name__ == "__main__":
    main()
