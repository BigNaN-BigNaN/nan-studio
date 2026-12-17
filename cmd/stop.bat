@echo off
setlocal EnableExtensions
cd /d "%~dp0.."

if not defined NAN_CHANNEL set "NAN_CHANNEL=dev"

echo [nan] repo=%CD%
echo [nan] channel=%NAN_CHANNEL%
echo [nan] stopping server...
call pnpm nan server stop --channel %NAN_CHANNEL%
if errorlevel 1 (
  echo [nan] server stop failed ^(is it running?^)
  exit /b 1
)

echo [nan] stopped
exit /b 0
