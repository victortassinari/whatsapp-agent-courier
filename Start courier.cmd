@echo off
rem Double-click to start the courier. Close with Ctrl+C or with "npm run stop".
chcp 65001 >nul
title WhatsApp Agent Courier
cd /d "%~dp0"
node src\start.mjs courier
pause
