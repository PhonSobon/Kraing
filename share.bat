@echo off
rem Puts Kraing on the internet at an address of your own Cloudflare domain (docs/deploy.md).
title Kraing on the internet
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Start Kraing with start.bat once, then try again.
  pause
  exit /b 1
)
set "ADDRESS="
set /p "ADDRESS=Address for your team, for example kraing.example.com: "
.venv\Scripts\python.exe kraing.py share "%ADDRESS%"
echo.
pause
