@echo off
chcp 65001 >nul
title Assistant
cd /d "%~dp0"
rem First run after download: install what the assistant needs.
if not exist node_modules (
	call npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund
	if errorlevel 1 goto failed
)
call npm.cmd start -s
rem Only keep the window open when something went wrong, so the error can be read.
if errorlevel 1 goto failed
exit /b 0
:failed
pause
