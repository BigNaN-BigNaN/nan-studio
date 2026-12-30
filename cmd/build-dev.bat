@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0.." || exit /b 1
set "NAN_CHANNEL=dev"
set "NAN_STUDIO_CHANNEL=dev"
set "NAN_STUDIO_HOME=%USERPROFILE%\.ns-dev"

set "result=1"
where node.exe >nul 2>&1 && where pnpm.cmd >nul 2>&1
if errorlevel 1 (
  echo [nan] 请先安装 Node.js 24.15 以上版本和 pnpm 10。
) else (
  echo [1/2] 正在编译 NaN Studio 开发版网页...
  call pnpm.cmd --filter @nan-studio/web build
  if errorlevel 1 (
    echo [nan] 编译失败，未重启开发服务。
  ) else (
    echo [2/2] 正在启动或刷新 dev 服务...
    node scripts\start-dev.mjs
    if not errorlevel 1 set "result=0"
  )
)
popd
if /i not "%~1"=="--no-pause" pause
exit /b %result%
