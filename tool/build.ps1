# Builds RoadTool.exe into a working copy of the Frosty Editor. The tool runs with that copy as its
# current directory, reading its cache and profiles; the user's own Frosty install is never touched.
param([string]$Work = "$env:LOCALAPPDATA\TurboMapEditor\frosty")
$src = Join-Path $PSScriptRoot "RoadTool.cs"
if (-not (Test-Path "$Work\FrostySdk.dll")) {
    if (-not (Test-Path "$env:USERPROFILE\Documents\FrostyEditor\FrostySdk.dll")) {
        throw "no Frosty Editor in Documents\FrostyEditor - install it and open Need for Speed Rivals in it once (that makes its cache)"
    }
    New-Item -ItemType Directory -Force $Work | Out-Null
    Copy-Item "$env:USERPROFILE\Documents\FrostyEditor\*" $Work -Recurse -Force
}
if (-not (Test-Path (Join-Path (Split-Path $Work) "editor_config.json"))) {
    Copy-Item "$env:LOCALAPPDATA\Frosty\editor_config.json" (Split-Path $Work)
}
$wpf = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF"
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /platform:x64 /out:"$Work\RoadTool.exe" `
    /r:"$Work\FrostySdk.dll" /r:"$Work\FrostyCore.dll" /r:"$Work\Plugins\MeshSetPlugin.dll" `
    /r:Microsoft.CSharp.dll /r:System.Core.dll /r:"$wpf\WindowsBase.dll" /r:"$wpf\PresentationCore.dll" $src
if ($LASTEXITCODE -ne 0) { throw "csc failed" }
"built $Work\RoadTool.exe - run it with $Work as the current directory"
