@echo off
REM Starts the ABIS AI engine and server on this computer (offline, localhost only).
setlocal
set ROOT=%~dp0
if "%ABIS_AI_TOKEN%"=="" (
  for /f %%i in ('python -I -c "import secrets;print(secrets.token_hex(16))"') do set ABIS_AI_TOKEN=%%i
)
start "ABIS AI engine" /D "%ROOT%ai_engine" python -I run_ai.py
start "ABIS server" /D "%ROOT%server" node src\index.js
echo ABIS is starting. Open http://127.0.0.1:8420 (or run the desktop app).
echo The first run prints a temporary admin password in the "ABIS server" window.
endlocal
