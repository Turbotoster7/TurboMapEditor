"""An older RoadTool plan (plans/*.txt) -> an editor project (projects/*.json).

    python -I scripts/import_plan.py plans/city_r18_v1.9.txt projects/dust_lake_city.json "Dust Lake City" 2.0

Placement lines become objects the editor can move; every other line (remove, physmove, ...) is kept
as it is in the project's "extra" list.
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main(src, dst, name, version):
    objects, extra, layers = [], [], {}
    for raw in open(src, encoding="utf-8"):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        f = line.split("|")
        if f[0].startswith("levels/") and len(f) == 6 and f[1].startswith("Levels/"):
            kind = "roads" if "roadmesh" in f[0] or "/Roads/" in f[1] else "static"
            layers.setdefault(kind, f[0])
            o = {"bp": f[1], "x": float(f[2]), "y": float(f[3]), "z": float(f[4]), "layer": kind}
            if f[5].startswith("R:"):
                o["rot"] = [float(v) for v in f[5][2:].split(",")]
                o["yaw"] = 0.0
            else:
                o["yaw"] = float(f[5])
            objects.append(o)
        else:
            extra.append(line)
    m = re.match(r"levels/hp2/([^/]+)/", next(iter(layers.values()))) if layers else None
    area = m.group(1) if m else "r18_sl4"
    project = {"format": 1, "name": name, "version": version,
               "description": f"{name}: imported from {os.path.basename(src)}.",
               "area": area, "layers": layers, "ground": 281.7,
               "open": {"walls": [], "oob": [], "streaming": False, "drivable": False},
               "hide": {"meshes": [], "collision": []}, "extra": extra, "objects": objects}
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(project, f, indent=1, ensure_ascii=False)
        f.write("\n")
    print(f"{len(objects)} objects, {len(extra)} other lines -> {dst}")


if __name__ == "__main__":
    if len(sys.argv) < 5:
        print(__doc__)
        sys.exit(2)
    main(*sys.argv[1:5])
