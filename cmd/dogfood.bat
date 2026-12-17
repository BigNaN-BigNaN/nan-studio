@echo off
setlocal EnableExtensions
cd /d "%~dp0.."

if not defined NAN_CHANNEL set "NAN_CHANNEL=dev"

call "%~dp0start.bat"
if errorlevel 1 exit /b %ERRORLEVEL%

echo.
echo [nan] Dogfood quick commands ^(channel=%NAN_CHANNEL%^):
echo   pnpm nan dogfood templates
echo   pnpm nan dogfood new --template self/fix-bug --title "Fix item"
echo   pnpm nan dogfood new --template self/feat-slice --title "Add slice"
echo   pnpm nan dogfood new --template self/review-batch --title "Review batch"
exit /b 0
