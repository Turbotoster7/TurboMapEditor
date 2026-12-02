# Takes the map data out of the game again (after a game update or a new kind of data): RoadTool areas,
# then the editor's JSON. RoadTool must be built (tool\build.ps1).
$root = Split-Path $PSScriptRoot
$work = "$env:LOCALAPPDATA\TurboMapEditor\frosty"
Push-Location $work
try {
    & "$work\RoadTool.exe" areas "$root\data\editor\areas_raw.json" | Select-Object -Last 1
    & "$work\RoadTool.exe" roadrefs "levels/hp2/r18" "$root\data\road_refs.txt" | Select-Object -Last 1
    # the terrain: its streaming tree, then every chunk it names (about 270 MB, data/game/terrain/chunks)
    New-Item -ItemType Directory -Force "$root\data\game\terrain" | Out-Null
    & "$work\RoadTool.exe" resget "levels/hp2/hp2_terrain/hp2_terrain.streamingtree_win32" "$root\data\game\terrain\tree.bin" | Select-Object -Last 1
    python -I "$root\scripts\terrain.py" ids
    & "$work\RoadTool.exe" chunksave "$root\data\game\terrain\ids.txt" "$root\data\game\terrain\chunks" | Select-Object -Last 1
    & "$work\RoadTool.exe" resget "levels/hp2/roadai/rn_hp2pc32" "$root\data\game\rn_hp2pc32.bin" | Select-Object -Last 1
    & "$work\RoadTool.exe" resget "levels/hp2/r18_sl4/staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32" "$root\data\game\r18_sl4_group_physics.bin" | Select-Object -Last 1
} finally { Pop-Location }
python -I "$root\scripts\make_editor_data.py"
python -I "$root\scripts\terrain.py"
