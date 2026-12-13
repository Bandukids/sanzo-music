@echo off
setlocal
cd /d "%~dp0"
if "%~1"=="" (
  node scripts\google-drive.mjs connect --pick
) else (
  node scripts\google-drive.mjs connect "%~1"
)
if not errorlevel 1 node scripts\google-drive.mjs migrate
pause
