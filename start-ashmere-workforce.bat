@echo off
title Ashmere Workforce (TEST - fictional data only)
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
start "" cmd /c "timeout /t 8 >nul & start http://localhost:4300"
call npm start
goto :eof
:failed
echo.
echo Something went wrong. Please copy the messages above and send them to the developer.
pause
