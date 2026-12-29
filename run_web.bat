@echo off
setlocal
cd /d "%~dp0"

set "NODE_EXE="
where node >nul 2>nul && set "NODE_EXE=node"
if not defined NODE_EXE if exist "D:\Program Files\nodejs\node.exe" set "NODE_EXE=D:\Program Files\nodejs\node.exe"
if not defined NODE_EXE if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"

if not defined NODE_EXE (
  echo [ERROR] Node.js was not found in PATH or common install folders.
  echo Install Node.js 22+ and run this file again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\vite\bin\vite.js" (
  echo [ERROR] Project dependencies are missing.
  echo Run "pnpm install" in:
  echo %CD%
  echo.
  pause
  exit /b 1
)

echo Starting Wensan3D P1 viewer...
echo URL: http://127.0.0.1:5425/
echo Keep this window open. Press Ctrl+C or close the window to stop.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:5425/'"
"%NODE_EXE%" "node_modules\vite\bin\vite.js" --config "web\vite.config.ts"
echo.
echo Server stopped.
pause
