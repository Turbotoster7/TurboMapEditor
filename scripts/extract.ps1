# Takes the map data out of the game again (after a game update or a new kind of data): RoadTool areas,
# then the editor's JSON. RoadTool must be built (tool\build.ps1).
$root = Split-Path $PSScriptRoot
$work = "$env:LOCALAPPDATA\TurboMapEditor\frosty"
Push-Location $work
try {
    & "$work\RoadTool.exe" areas "$root\data\editor\areas_raw.json" | Select-Object -Last 1
    & "$work\RoadTool.exe" roadrefs "levels/hp2/r18" "$root\data\road_refs.txt" | Select-Object -Last 1
    & "$work\RoadTool.exe" resget "levels/hp2/roadai/rn_hp2pc32" "$root\data\game\rn_hp2pc32.bin" | Select-Object -Last 1
    & "$work\RoadTool.exe" resget "levels/hp2/r18_sl4/staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32" "$root\data\game\r18_sl4_group_physics.bin" | Select-Object -Last 1
} finally { Pop-Location }
python -I "$root\scripts\make_editor_data.py"
