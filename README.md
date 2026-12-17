# TurboMapEditor

A map editor for TurboRivals (Need for Speed Rivals). Place buildings and road pieces on the 2D map,
check your edits in the live 3D preview, and build a Frosty mod (`.fbmod`).

## Start

    start.bat                      (or: python -I editor/server.py, then http://127.0.0.1:8765)

Once, before the first build: `powershell -File tool\build.ps1`. It copies the Frosty Editor
(`Documents\FrostyEditor`, opened on Rivals at least once so it has its cache) to
`%LOCALAPPDATA%\TurboMapEditor\frosty` and compiles `RoadTool.exe` there. Nothing of the game or of
your Frosty install is changed: the editor writes mods, Frosty Mod Manager applies them.

For a different Steam library or a separate offline copy, set
`TME_GAME_DIRECTORY` to the folder containing `NFS14.exe` before starting the
editor. The same setting works for RoadTool commands. For example, in PowerShell:

```powershell
$env:TME_GAME_DIRECTORY = 'D:\Games\Need for Speed(TM) Rivals'
python -I editor/server.py
```

## Using it

### Live Redview preview

Save a county export as `data/game/preview.redview` and start the editor.
The preview opens with the project and streams the export from disk as you
move around. The export stays out of Git. You can set `TME_PREVIEW_MAP` to
use a file in another folder, or use **Open map file** in the 3D pane.
If you already have a streamed export folder, package it with
`node editor/web/redview/tools/pack-map-file.mjs <export-folder> data/game/preview.redview`.
Without an export, make one from what the extraction already wrote (a few seconds, about 55 MB):
`python -I scripts/make_preview.py`. It holds the terrain (2 m over Dust Lake and the west of the
county, 4 m elsewhere), every road part of the county at its place, and a box for each building, tree
and prop of the catalog.

Drag the narrow dividers to give a pane more space. Double-click a divider
to reset it. The editor remembers the layout in that browser.

Click or drag a project object in either view. Shift-click adds or removes
objects from the selection. Press **G** to move the selection with the mouse.
**X** and **Z** constrain movement across the map. **Y** uses vertical mouse
movement to change height, since Rivals uses Y up. Click or press **Enter**
to place it. **Esc** or right-click cancels. **Ctrl+Z** undoes the whole move.
In 3D, middle-drag orbits and right-drag pans. **Focus selection** brings the
3D camera to the selected object.

The preview count shows how many project placements have a mesh in the export.
Picking in 3D uses the bounds of those placements. Where objects overlap, use
another camera angle or pick on the 2D map.
Removing stock objects, collision changes and generated terrain are outside
the live preview. The preview is based on
[Redview Workshop](editor/web/redview/NOTICE.md) and runs entirely on this PC.

- **Objects**: the catalog - the game's 375 buildings (326 of them tested in game: 325 work,
  `docs/showroom-results.md`), R18's 61 road parts (straights, curves, intersections, drawn as their own
  mesh), trees and props. Pick one, click on the map to put it down (again and again), `Q`/`E` turn it, `Esc` stops.
  Far-view buildings (DZ2/DZ3: they vanish up close and leave their collision) are hidden unless asked
  for; the one that crashes the game cannot be placed. Road parts from R18's other sublevels are marked
  TEST: they are brought into the project's sublevel - try them alone in the game first.
- **Draw roads** (Road `R`, Curve `C`, Freeform `V`, top left of the map), as in a city builder: click
  where the road starts, then every click builds the road up to there at once and the next stretch goes
  on from its end. `Shift` turns in 15-degree steps; right click or `Enter` starts a new road with the
  next click; `Esc` goes back to Select; starting or ending on a road's end (green ring) joins it.
  - **Road** lays the part picked in the Roads catalog (Part5 when none is) in whole parts along a
    straight line, each fitted to the terrain.
  - **Curve**: a click for the bend, one for the end. Going on from a road, the bend stays on the road's
    heading, so the curve leaves it without a kink (`Alt` frees it).
  - **Freeform**: every click is the end of an arc that goes on from the road's end without a kink.
  - Curve and Freeform lay the picked part's whole family - its curved parts and short straights - chosen
    to follow the line (`editor/web/roadsolve.js`), each part's start on the last one's end in 3D: no
    gap, no kink, no step across, the pitch following the ground. The tightest R18 curve is R 117 m: a
    tighter line is followed as closely as the parts go (amber), and so is a road that runs into the
    ground (the label by the cursor says how deep). Most curved R18 parts come from R18's other
    sublevels (TEST in the catalog): try them in the game.
  - The parts are the game's own, rigid and about 100 m long; roads lie 0.1 m over the ground (View).
- **New ground** (Area `A`, or Areas > New ground): a sublevel loads only while the car is in a
  streaming zone that loads it, and the game's zones run along its roads. Draw the project's zone over
  the ground you build on - drag a corner, drag an edge's dot for a new corner, right click takes one
  out; a corner snaps to another zone's corner. The editor checks what RoadTool checks (the new outline
  keeps the old one and enters no other zone), lists the walls and bounds still standing on the new
  ground and opens them with one click. Project details counts the objects outside the zone. The build
  writes it as `zoneshape`. `projects/dust_lake_frontier.json` starts the west of Dust Lake this way.
- `?project=<id>` in the address opens that project.
- On the map: click to select, drag to move, drag on empty ground to select a box, right mouse to pan,
  wheel to zoom, `Shift`+wheel to turn by 1 degree, `Ctrl+D` duplicate, `Del` delete, `Ctrl+Z` undo.
- The inspector edits position and heading. Roads also have pitch and roll. **Fit to terrain** sets
  those angles from the ground and lifts the start of the road by the amount set under **View**
  (0.1 m by default). It fits a building to the lowest sampled ground under it. Enable **Fit to
  terrain when placing** under **View** to fit new objects as you place them.
- **Areas**: per area, take out its invisible walls and/or its out-of-bounds rule; for the whole map,
  switch the roads' streaming off (the bypass of the out-of-bounds softlock) and make non-drivable
  surfaces drivable. Walls are red on the map, bounds orange, opened ones green.
- **Build mod** saves the project and runs RoadTool. The plan and `.fbmod` are saved in `mods/`.
  By default it also copies the mod to Downloads when that folder is available. The build log
  shows the output location. The next build gets a new version so Frosty can apply it again.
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

If the editor says **No terrain heights**, set up the terrain on its own.
Use the same game folder as RoadTool. This enables **Fit to terrain**, cursor
heights and the relief under the 2D map. Reload the editor when it finishes.

```powershell
python -m pip install numpy pillow
.\scripts\extract.ps1 -TerrainOnly
```

Pass `-Python` with the path to your Python executable if it is outside PATH.
Use `-Work` if you built RoadTool in a custom directory. The generated files
stay under this checkout's `data/game/`.

To refresh the rest of the editor data as well:

    powershell -File scripts\extract.ps1

It takes the areas, the road parts, the AI network and the terrain out of the game (the terrain's
chunks are about 270 MB in `data/game/terrain/`), then runs `scripts/make_editor_data.py` (the editor's
map data) and `scripts/terrain.py` (`data/game/terrain_2m.u16`, `terrain_8m.u16`, `relief.png`: the
heights at 2 m and 8 m, and the relief under the map).

## Thanks

The area-opening techniques were learned from Ryve_Ethan's Open Areas mod (nfsmods.xyz/mod/7049), by
comparing it with the game; none of its files are part of this repository.
