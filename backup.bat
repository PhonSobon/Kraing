@echo off
rem Saves all the work of Kraing in one ZIP file in the folder backups.
title Kraing backup
cd /d "%~dp0"
.venv\Scripts\python.exe kraing.py backup
echo.
pause
