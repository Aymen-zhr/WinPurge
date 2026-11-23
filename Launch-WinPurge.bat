@echo off
title WinPurge — Windows Slop, Space & Edge Annihilator
cd /d "%~dp0"
if exist "%~dp0WinPurge.exe" (
    start "" "%~dp0WinPurge.exe"
) else (
    node "%~dp0server.js" --open
)
