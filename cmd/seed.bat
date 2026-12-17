@echo off
setlocal EnableExtensions
cd /d "%~dp0.."

if not defined NAN_CHANNEL set "NAN_CHANNEL=dev"

where pnpm >nul 2>&1
if errorlevel 1 (
  echo [nan] ERROR: pnpm not found in PATH.
  exit /b 1
)

echo [nan] seeding dogfood workspace and Case ^(channel=%NAN_CHANNEL%, repo=%CD%^)...
call pnpm nan dogfood seed --channel %NAN_CHANNEL% --repo "%CD%" %*
if errorlevel 1 (
  echo [nan] seed failed. Is the server running? Try: cmd\start.bat
  exit /b 1
)

echo [nan] seed complete. Open Canvas: cmd\web.bat --next "/?view=canvas&case=self-host-boot"
exit /b 0
