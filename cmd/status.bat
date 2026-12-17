@echo off
setlocal EnableExtensions
cd /d "%~dp0.."

if not defined NAN_CHANNEL set "NAN_CHANNEL=dev"

call pnpm nan server status --channel %NAN_CHANNEL%
exit /b %ERRORLEVEL%
