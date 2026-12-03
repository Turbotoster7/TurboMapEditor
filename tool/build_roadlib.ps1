# Builds tool\RoadLib.cs (the road library's reader: road parts, every placement, static model groups) into
# the Frosty work folder, with the command line of tool\build.ps1 - only the source and the output differ,
# so it never touches RoadTool.exe. (03.12)
$Work = "$env:LOCALAPPDATA\TurboMapEditor\frosty"
$src = Join-Path $PSScriptRoot "RoadLib.cs"
$wpf = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF"
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /platform:x64 /out:"$Work\RoadLib.exe" `
    /r:"$Work\FrostySdk.dll" /r:"$Work\FrostyCore.dll" /r:"$Work\Plugins\MeshSetPlugin.dll" `
    /r:Microsoft.CSharp.dll /r:System.Core.dll /r:"$wpf\WindowsBase.dll" /r:"$wpf\PresentationCore.dll" $src
if ($LASTEXITCODE -ne 0) { throw "csc failed" }
"built $Work\RoadLib.exe"
