@echo off
chcp 65001 >nul
title Assistant
cd /d "%~dp0"
call npm.cmd run -s web
rem Only keep the window open when something went wrong, so the error can be read.
if errorlevel 1 pause
