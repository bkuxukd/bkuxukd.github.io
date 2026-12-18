@echo off
setlocal
cd /d "%~dp0"

set "GIT=C:\Program Files\Git\cmd\git.exe"
if not exist "%GIT%" set "GIT=git"

echo [1/3] scanning tabs folder ...
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\build-tabs-index.ps1"
if errorlevel 1 goto fail

echo [2/3] git add and commit ...
"%GIT%" add tabs
"%GIT%" commit -m "update tab library"

echo [3/3] git push ...
"%GIT%" push origin main
if errorlevel 1 goto fail

echo.
echo Done. The site will be live in about a minute.
pause
exit /b 0

:fail
echo.
echo Something failed. Read the messages above.
pause
exit /b 1
