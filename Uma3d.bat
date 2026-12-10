@echo off
rem Serves the site over http (browsers block it when opened as a file:// page) and opens it.
cd /d "%~dp0"
start "" cmd /c "timeout /t 1 >nul & start http://localhost:8767"
python serve.py 8767
pause
