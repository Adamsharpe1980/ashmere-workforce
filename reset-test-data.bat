@echo off
cd /d "%~dp0"
echo This deletes all test changes and reloads the fictional organisation.
echo Close Ashmere Workforce first if it is running.
pause
if not exist node_modules call npm install
call npm run db:reset
pause
