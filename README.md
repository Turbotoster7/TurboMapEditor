# TurboMapEditor

A map editor for TurboRivals (Need for Speed Rivals): a top view of Redview County where you place
buildings and road pieces, open areas (invisible walls, out-of-bounds rules, the streaming softlock),
and build the Frosty mod (`.fbmod`) in one click.

## Start

    start.bat                      (or: python -I editor/server.py, then http://127.0.0.1:8765)

Once, before the first build: `powershell -File tool\build.ps1`. It copies the Frosty Editor
(`Documents\FrostyEditor`, opened on Rivals at least once so it has its cache) to
`%LOCALAPPDATA%\TurboMapEditor\frosty` and compiles `RoadTool.exe` there. Nothing of the game or of
your Frosty install is changed: the editor writes mods, Frosty Mod Manager applies them.

## Using it

- **Objects**: the catalog - the game's 375 buildings (326 of them tested in game: 325 work,
  `docs/showroom-results.md`), R18's 61 road parts (straights, curves, intersections, drawn as their own
  mesh), trees and props. Pick one, click on the map to put it down (again and again), `Q`/`E` turn it, `Esc` stops.
  Far-view buildings (DZ2/DZ3: they vanish up close and leave their collision) are hidden unless asked
  for; the one that crashes the game cannot be placed. Road parts from R18's other sublevels are marked
  TEST: they are brought into the project's sublevel - try them alone in the game first.
- **Draw roads** (Road `R`, Curve `C`, top left of the map): click points - for a curve, the bend and then
  the end; `Shift` turns in 15-degree steps, `Enter` or a double click ends, `Backspace` takes the last
  point back, `Esc` cancels; starting or ending on a road part's end joins it. The road part picked in
  the Roads catalog is laid end to end along the line (Part5 when none is picked), each one fitted to
  the terrain; rigid parts make a curve of straight ones turned at the joints (over 20 degrees a joint
  leaves gaps: the preview turns red). Roads lie 0.1 m over the ground (View).
- On the map: click to select, drag to move, drag on empty ground to select a box, right mouse to pan,
  wheel to zoom, `Shift`+wheel to turn by 1 degree, `Ctrl+D` duplicate, `Del` delete, `Ctrl+Z` undo.
- The inspector: x, y (height), z, turn, and for road pieces the pitch (along: a ramp) and roll (across).
  **Fit to terrain** puts a road piece 0.3 m over the ground under it, pitched and rolled to it (its own
  slope taken off), and a building onto the lowest ground under it; with "fit to the terrain when
  placing" (View) every new object is fitted as it is put down. The map shows the terrain's relief and
  the ground's height under the cursor.
- **Areas**: per area, take out its invisible walls and/or its out-of-bounds rule; for the whole map,
  switch the roads' streaming off (the bypass of the out-of-bounds softlock) and make non-drivable
  surfaces drivable. Walls are red on the map, bounds orange, opened ones green.
- **Build mod**: saves, writes the plan (`mods/<name>_v<version>.txt`), runs RoadTool, puts
  `<name> v<version>.fbmod` in `mods/` and in Downloads, and raises the version for the next build
  (Frosty applies a mod again only under a new name or version).
- Everyone in a session needs the same map mod and version.

## Layout

| path | what |
|---|---|
| `editor/server.py` | the local server (127.0.0.1 only, standard library) |
| `editor/project.py` | project -> plan -> RoadTool -> `.fbmod` (also from the command line) |
| `editor/web/` | the editor page (TurboRivals' look: the launcher's colours, Rajdhani and Share Tech Mono under the OFL, `fonts/`) |
| `tool/RoadTool.cs`, `tool/build.ps1` | the FrostySdk tool: reads the game, writes the mods, inspects other mods (`moddiff`) |
| `projects/` | the maps (JSON); `dust_lake_city.json` is Dust Lake City 1.9 |
| `data/` | what was taken from the game: buildings and their boxes, R18 objects and walls; `data/editor/` the editor's map data (`scripts/make_editor_data.py`); `data/game/` raw game files (not in git) |
| `plans/` | the planners the city was made with before the editor |
| `docs/techniques.md` | what changes what in the world: walls, bounds, the softlock, groups, buildings, grass |
| `docs/file-formats.md` | the terrain decals, AI roads, group collision, terrain streaming |

## Rebuilding the map data

    powershell -File scripts\extract.ps1

It takes the areas, the road parts, the AI network and the terrain out of the game (the terrain's
chunks are about 270 MB in `data/game/terrain/`), then runs `scripts/make_editor_data.py` (the editor's
map data) and `scripts/terrain.py` (`data/game/terrain_2m.u16`, `terrain_8m.u16`, `relief.png`: the
heights at 2 m and 8 m, and the relief under the map).

## Thanks

The area-opening techniques were learned from Ryve_Ethan's Open Areas mod (nfsmods.xyz/mod/7049), by
comparing it with the game; none of its files are part of this repository.
