@echo off
setlocal
set "ROOT=%~dp0"
set "T3CODE_HOME=%USERPROFILE%\.yuchao-code"
rem Releases before the rename kept their data in .octo-code; keep using it if it is the only one.
if not exist "%T3CODE_HOME%" if exist "%USERPROFILE%\.octo-code\" set "T3CODE_HOME=%USERPROFILE%\.octo-code"
set "T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=false"
set "T3CODE_LAN=false"
set "T3CODE_TAILSCALE_SERVE=false"
set "VITE_DEV_SERVER_URL="
set "T3CODE_BOOTSTRAP_FD="
cd /d "%USERPROFILE%"
echo yuchao-code - Unofficial fork of T3 Code. Not affiliated with T3 Tools, Inc.
echo Keep this window open. Press Control-C to stop.
"%ROOT%runtime\t3.exe" --host 127.0.0.1 --port 47832 --base-dir "%T3CODE_HOME%"
if errorlevel 1 pause
