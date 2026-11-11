@echo off
chcp 65001 >nul
title Assistant
cd /d "%~dp0"
rem First run after download: install what the assistant needs.
if not exist node_modules (
	call npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund
	if errorlevel 1 goto failed
)
rem Run in the tray (bottom right), no console window. Right-click the tray icon to open, quit or start with Windows.
rem To see the output in a window instead, run: npm start
start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0scripts\tray.ps1"
exit /b 0
:failed
pause
