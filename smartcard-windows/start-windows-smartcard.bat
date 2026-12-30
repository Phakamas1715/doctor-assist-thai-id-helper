@echo off
setlocal
chcp 65001 >nul
title Thai ID Smart Card Bridge (Doctor Assist - Port 8189)
set "DIR=%~dp0"
set "BIN=%DIR%thai-id-smartcard-bridge.exe"

echo =======================================================================
echo   Thai ID Smart Card Bridge for Windows (Doctor Assist / Port 8189)
echo =======================================================================
echo.

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:8189/api/health'; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if %errorlevel%==0 (
  echo [OK] Smart Card Bridge is already running on port 8189!
  echo      You can now click "อ่านบัตรประชาชน" in Chrome/Edge.
  echo.
  pause
  exit /b 0
)

if not exist "%BIN%" (
  echo Compiling bridge on first run (uses built-in Windows .NET, no download needed)...
  call "%DIR%build.bat"
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
  )
)

echo Starting Smart Card Bridge on 127.0.0.1:8189 (keep this window open while reading cards)...
echo.
"%BIN%"
pause
