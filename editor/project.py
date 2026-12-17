"""A map project (projects/*.json) -> a RoadTool plan -> an .fbmod.

    python -I editor/project.py plan  projects/dust_lake_city.json     # writes the plan, prints it
    python -I editor/project.py build projects/dust_lake_city.json     # plan + RoadTool town + copy to Downloads

The project, as the editor saves it:
    name, version, description      the mod's title, version (Frosty re-applies a mod only when its name or
                                    version is new: every build gets one), description
    area                            the sublevel new objects go into (r18_sl4): they stream with it
    layers {static, roads}          that sublevel's layers for buildings and for road parts
    objects [{bp, x, y, z, yaw, rot?, layer}]   rot: 9 numbers (right, up, forward) for a tilted object
    open {walls: [area], oob: [area], streaming: bool, drivable: bool}
    extra [plan lines]              passed through as they are (physmove, remove ... from older plans)
    clearGrass                      the ground under the road parts buried: no grass (editor/ground.py), and
                                    under each flat straight a turned copy of it, so the asphalt's cracks
                                    show asphalt, not the pit
"""
import json
import os
import re
import shutil
import subprocess
import sys

# (03.12) run as `python -I editor/project.py build ...`, -I leaves the script's folder off the path: without
# this the ground module was not found and a build went out with the grass under its roads
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
MODS = os.path.join(ROOT, "mods")
WORK = os.path.join(os.environ.get("LOCALAPPDATA", ""), "TurboMapEditor", "frosty")
TOOL = os.path.join(WORK, "RoadTool.exe")
DOWNLOADS = os.path.join(os.path.expanduser("~"), "Downloads")

STREAMING = "levels/hp2/roads/layer0_roads_streaming_schematics"
MATERIALS = "levels/hp2/hp2/materialgrid_win32"

_areas = None


def areas():
    global _areas
    if _areas is None:
        with open(os.path.join(DATA, "editor", "areas.json"), encoding="utf-8") as f:
            _areas = {a["area"]: a for a in json.load(f)}
    return _areas


def slug(text):
    return re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_") or "map"


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save(path, project):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(project, f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, path)


def plan_lines(project):
    """The plan RoadTool town reads: one change a line."""
    lines = [f"# {project.get('name', 'map')} v{project.get('version', '0.1')}, made with TurboMapEditor"]
    open_ = project.get("open", {})
    known = areas()
    # (02.12, how Ryve_Ethan's Open Areas does it) an area's invisible walls: the physics entities of
    # its *_collisionwalls_schematic layer out, its *_collisionwalls layer (the shapes) switched off
    for name in open_.get("walls", []):
        a = known.get(name)
        if not a:
            lines.append(f"# no area {name}")
            continue
        for layer in sorted({w["layer"] for w in a.get("wallPhysics", [])}):
            lines.append(f"removeall|{layer}|VectorShapePhysicsEntityData")
        for layer in a["layers"].get("walls", []):
            lines.append(f"layeroff|{layer}")
    # an area's out-of-bounds rule: the OutOfBoundsEntityData that resets a car leaving the area
    for name in open_.get("oob", []):
        a = known.get(name)
        for layer in sorted({r["layer"] for r in (a or {}).get("oobRules", [])}):
            lines.append(f"removeall|{layer}|OutOfBoundsEntityData")
    # Open Areas' World Streaming Disabler: the roads' streaming zones out - the map stays loaded
    # past the bounds (no fall through the world, the "OOB softlock")
    if open_.get("streaming"):
        lines.append(f"removeall|{STREAMING}|RaceStreamZoneEntityData")
        lines.append(f"removeall|{STREAMING}|RaceStreamControlEntityData")
    # and no surface resets the car: the non-drivable materials made a medium surface
    if open_.get("drivable"):
        lines.append(f"setprop|{MATERIALS}|RaceMaterialPropertyPhysicsData|SurfaceType|VstNonDrivable|VstMedium")
    for m in project.get("hide", {}).get("meshes", []):
        lines.append(f"bend|{m}")
    for sub, member in project.get("hide", {}).get("collision", []):
        lines.append(f"memberparts|{sub}|{member}|0")
    # (14.12) the project's streaming zone drawn over new ground (the editor's Area tool): RoadTool checks
    # that it keeps the game's outline and enters no other zone (docs/techniques.md, zoneshape)
    zone = project.get("zone") or {}
    if zone.get("zone") and len(zone.get("outline") or []) >= 3:
        pts = ";".join(f"{x:.3f},{z:.3f}" for x, z in zone["outline"])
        lines.append(f"zoneshape|{zone['zone']}|{pts}")
    lines += [l for l in project.get("extra", []) if l.strip()]
    layers = project.get("layers", {})
    for o in project.get("objects", []):
        layer = layers.get(o.get("layer", "static"), o.get("layer"))
        if o.get("rot"):
            rot = "R:" + ",".join(f"{v:.6f}" for v in o["rot"])
        else:
            rot = f"{o.get('yaw', 0.0):.3f}"
        lines.append(f"{layer}|{o['bp']}|{o['x']:.3f}|{o['y']:.3f}|{o['z']:.3f}|{rot}")
    return lines


def title(project):
    return project.get("name") or "TurboRivals map"


def mod_file(project):
    return f"{title(project)} v{project.get('version', '0.1')}.fbmod"


def build(project, log=print):
    """Plan -> RoadTool town -> mods/<title> v<version>.fbmod, copied to Downloads. Returns the mod's path."""
    if not os.path.exists(TOOL):
        raise RuntimeError(f"no {TOOL}: run tool/build.ps1 first")
    os.makedirs(MODS, exist_ok=True)
    base = f"{slug(title(project))}_v{project.get('version', '0.1')}"
    plan = os.path.join(MODS, base + ".txt")
    lines = plan_lines(project)
    if project.get("open", {}).get("streaming"):
        log("WARNING: map streaming is off - the map's sublevels may not load: roads and buildings vanish (TestVideo 2.7, 03.12)")
    # (02.12, experimental) the ground under the project's roads repainted: no grass, no stones
    if project.get("clearGrass"):
        try:
            import ground  # pyright: ignore[reportMissingImports]
            lines += ground.clear(project, os.path.join(MODS, "ground", base), log)
            if project.get("bury", True):
                lines += ground.backing(project, log)
        except ImportError as e:
            log(f"WARNING: the ground is not cleared ({e})")
    with open(plan, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    out = os.path.join(MODS, mod_file(project))
    env = dict(os.environ)
    env["MOD_VERSION"] = str(project.get("version", "0.1"))
    env["MOD_DESCRIPTION"] = project.get("description") or "A TurboRivals map mod made with TurboMapEditor."
    env["BLOCKLIST"] = os.path.join(DATA, "blocklist.txt")
    log(f"plan: {plan}")
    proc = subprocess.Popen([TOOL, "town", plan, out, title(project)], cwd=WORK, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    for line in proc.stdout or []:
        line = line.rstrip()
        if line.startswith("  [log]"):
            continue
        log(line)
    if proc.wait() != 0 or not os.path.exists(out):
        raise RuntimeError("RoadTool town failed (see the log)")
    if os.path.isdir(DOWNLOADS) and not os.environ.get("TME_NO_COPY"):   # (tests build without it)
        shutil.copy2(out, DOWNLOADS)
        log(f"copied to {os.path.join(DOWNLOADS, os.path.basename(out))}")
    return out


def bump(version):
    """2.0 -> 2.1, 2.9 -> 2.10: every build needs a version Frosty has not seen."""
    parts = str(version).split(".")
    try:
        parts[-1] = str(int(parts[-1]) + 1)
    except ValueError:
        parts.append("1")
    return ".".join(parts)


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] not in ("plan", "build"):
        print(__doc__)
        sys.exit(2)
    p = load(sys.argv[2])
    if sys.argv[1] == "plan":
        print("\n".join(plan_lines(p)))
    else:
        build(p)
