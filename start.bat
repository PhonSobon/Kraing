@echo off
rem Double-click to start Kraing. The first start installs what it needs.
title Kraing
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" python -m venv .venv
if not exist ".venv\Scripts\python.exe" py -3 -m venv .venv
if not exist ".venv\Scripts\python.exe" (
  echo Python was not found. Install it from https://www.python.org/downloads and tick "Add python.exe to PATH".
  pause
  exit /b 1
)
.venv\Scripts\python.exe kraing.py
echo.
echo Kraing has stopped. Read the message above.
pause
