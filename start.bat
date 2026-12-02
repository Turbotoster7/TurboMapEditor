@echo off
rem TurboMapEditor: starts the local server and opens the editor in the browser.
cd /d "%~dp0"
if not exist "%LOCALAPPDATA%\TurboMapEditor\frosty\RoadTool.exe" (
  echo RoadTool is not built yet: building it once ^(copies Frosty Editor to %LOCALAPPDATA%\TurboMapEditor^)...
  powershell -NoProfile -ExecutionPolicy Bypass -File tool\build.ps1
)
start "" http://127.0.0.1:8765
python -I editor\server.py 8765
