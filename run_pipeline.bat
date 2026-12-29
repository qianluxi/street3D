@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo First create/install the virtual environment: python -m venv .venv ^&^& .venv\Scripts\python -m pip install -e .
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m pipeline.run_pipeline %*
echo.
echo Pipeline command finished. Press any key to close.
pause
