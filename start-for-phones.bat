@echo off
title Ashmere Workforce on the office network (TEST - fictional data only)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and then run this again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing for the first time. This takes a few minutes...
  call npm install
  if errorlevel 1 goto failed
)
if not exist dist\web\index.html (
  echo Building the website...
  call npm run build
  if errorlevel 1 goto failed
)
echo.
echo ================================================================
echo  Ashmere Workforce is being shared on this network.
echo  Phones and tablets on the SAME Wi-Fi can reach it at:
echo.
setlocal enabledelayedexpansion
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do (
  set "ip=%%a"
  set "ip=!ip: =!"
  echo     http://!ip!:4300
)
endlocal
echo.
echo  Type that address into the Ashmere Staff app the first time it opens.
echo  If Windows asks about the firewall, tick "Private networks" and Allow.
echo  FICTIONAL TEST DATA ONLY. Close this window to stop sharing.
echo ================================================================
echo.
set HOST=0.0.0.0
start "" cmd /c "timeout /t 8 >nul & start http://localhost:4300"
call npm start
goto :eof
:failed
echo.
echo Something went wrong. Please copy the messages above and send them to the developer.
pause
