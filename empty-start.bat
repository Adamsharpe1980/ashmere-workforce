@echo off
cd /d "%~dp0"
echo.
echo  EMPTY START
echo  This DELETES ALL DATA in Ashmere Workforce on this PC (the fictional test data and anything you added)
echo  and sets up the three homes, Head Office, settings, shift patterns and training catalogue with NO people.
echo  One administrator account is created and a one-time setup code is shown.
echo.
echo  This is still the test build: only fictional details are accepted. Do not enter real staff information.
echo  To go back to the fictional test organisation, run reset-test-data.bat.
echo.
echo  Close Ashmere Workforce first if it is running.
set /p CONFIRM=Type EMPTY and press Enter to continue: 
if /I not "%CONFIRM%"=="EMPTY" (
  echo Cancelled. Nothing was changed.
  pause
  exit /b
)
if not exist node_modules call npm install
call npm run db:empty
pause
