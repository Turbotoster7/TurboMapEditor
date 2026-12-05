# Takes the map data out of the game again (after a game update or a new kind of data): RoadTool areas,
# then the editor's JSON. RoadTool must be built (tool\build.ps1).
param(
    [switch]$TerrainOnly,
    [string]$Python = 'python',
    [string]$Work = "$env:LOCALAPPDATA\TurboMapEditor\frosty"
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $Work 'RoadTool.exe') -PathType Leaf)) {
    throw "RoadTool.exe is missing from $Work. Run tool\build.ps1 first."
}
$work = (Resolve-Path -LiteralPath $Work).Path
$roadTool = Join-Path $work 'RoadTool.exe'
$pythonExe = (Get-Command -Name $Python -CommandType Application).Source
& $pythonExe -I -c 'import numpy, PIL'
if ($LASTEXITCODE -ne 0) {
    throw 'The selected Python needs NumPy and Pillow to extract terrain.'
}

$terrain = Join-Path $root 'data\game\terrain'
$terrainScript = Join-Path $PSScriptRoot 'terrain.py'

function Export-Terrain {
    New-Item -ItemType Directory -Force $terrain | Out-Null
    & $roadTool resget 'levels/hp2/hp2_terrain/hp2_terrain.streamingtree_win32' (Join-Path $terrain 'tree.bin') | Select-Object -Last 1
    if ($LASTEXITCODE -ne 0) { throw 'RoadTool could not read the terrain tree.' }
    & $pythonExe -I $terrainScript ids
    if ($LASTEXITCODE -ne 0) { throw 'Could not list the terrain chunks.' }
    & $roadTool chunksave (Join-Path $terrain 'ids.txt') (Join-Path $terrain 'chunks') | Select-Object -Last 1
    if ($LASTEXITCODE -ne 0) { throw 'RoadTool could not extract the terrain chunks.' }
}

Push-Location $work
try {
    if (-not $TerrainOnly) {
        & $roadTool areas "$root\data\editor\areas_raw.json" | Select-Object -Last 1
        & $roadTool roadrefs 'levels/hp2/r18' "$root\data\road_refs.txt" | Select-Object -Last 1
    }
    Export-Terrain
    if (-not $TerrainOnly) {
        & $roadTool resget "levels/hp2/roadai/rn_hp2pc32" "$root\data\game\rn_hp2pc32.bin" | Select-Object -Last 1
        & $roadTool resget "levels/hp2/r18_sl4/staticmodelgroup_rigidbodycollisionlayer_invalid_physics_win32" "$root\data\game\r18_sl4_group_physics.bin" | Select-Object -Last 1
        & $roadTool zones "$root\data\editor\stream_zones.json" | Select-Object -Last 1
        # Optional road library. roadtex fills the texture table written by parts.
        $roadLib = Join-Path $work 'RoadLib.exe'
        if (Test-Path -LiteralPath $roadLib) {
            $lib = "$root\data\game\roadlib"
            & $roadLib parts $lib | Select-Object -Last 1
            & $roadLib roadtex $lib | Select-Object -Last 1
            & $roadLib refs "$lib\refs.tsv" | Select-Object -Last 1
            & $roadLib groups "$lib\groups.tsv" | Select-Object -Last 1
            & $roadLib resdump "staticmodelgroup.*physics" "$lib\smg" | Select-Object -Last 1
        }
    }
} finally { Pop-Location }
if (-not $TerrainOnly) { & $pythonExe -I "$root\scripts\make_editor_data.py" }
& $pythonExe -I $terrainScript
if ($LASTEXITCODE -ne 0) { throw 'Could not build the editor terrain grids.' }
if (-not $TerrainOnly -and (Test-Path "$root\data\game\roadlib\parts.tsv")) {
    & $pythonExe -I "$root\scripts\road_library.py"
}
