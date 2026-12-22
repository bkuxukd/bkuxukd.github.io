@echo off
title bxd.info local preview
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0preview.ps1"
if errorlevel 1 pause
