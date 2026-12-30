@echo off
setlocal
chcp 65001 >nul
set "DIR=%~dp0"
set "SRC=%DIR%ThaiIdSmartCardBridge.cs"
set "BIN=%DIR%thai-id-smartcard-bridge.exe"

set "CSC="
if exist "%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" (
  set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
) else if exist "%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe" (
  set "CSC=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)

if "%CSC%"=="" (
  echo [ERROR] Could not find built-in Windows .NET Framework 4.x csc.exe.
  exit /b 1
)

echo Compiling Thai ID Smart Card Bridge for Windows...
"%CSC%" /nologo /optimize+ /target:exe /out:"%BIN%" "%SRC%"
if errorlevel 1 exit /b 1
echo Built: "%BIN%"

if "%~1"=="--self-test" (
  "%BIN%" --self-test
  if errorlevel 1 exit /b 1
)
exit /b 0
