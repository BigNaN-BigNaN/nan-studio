@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0.."

rem 重新签发一次性登录链接并打开中文 Web 界面（要求服务已启动）
if not defined NAN_CHANNEL set "NAN_CHANNEL=dev"

where pnpm >nul 2>&1
if errorlevel 1 (
  echo [nan] 错误：未在 PATH 中检测到 pnpm。
  exit /b 1
)

echo [nan] 正在生成 Web 登录链接（通道=%NAN_CHANNEL%）...
set "WEB_URL="
for /f "usebackq delims=" %%A in (`pnpm -s nan web --channel %NAN_CHANNEL% %* 2^>nul`) do (
  set "WEB_URL=%%A"
)

if not defined WEB_URL (
  echo [nan] 获取链接失败，请确认服务已启动（可先运行 cmd\start.bat）。
  exit /b 1
)

echo [nan] 正在打开浏览器：!WEB_URL!
start "" "!WEB_URL!"
exit /b 0
