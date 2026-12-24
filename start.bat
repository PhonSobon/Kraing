@echo off
rem Double-click to start the review tool. The photo folder is IMAGES_DIR in the .env file.
title Khmer handwriting review
cd /d "%~dp0"
set PY=python
if exist ".venv\Scripts\python.exe" set PY=.venv\Scripts\python.exe
%PY% -m hw_annotator serve --open
echo.
echo The app has stopped. Read the message above.
pause
