@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0.."

rem 默认使用 dev 通道（端口 47220，配置目录 %%USERPROFILE%%\.ns-dev），绝不触碰 prod（%%USERPROFILE%%\.ns）。
if not defined NAN_CHANNEL set "NAN_CHANNEL=dev"

where pnpm >nul 2>&1
if errorlevel 1 (
  echo [nan] 错误：未在 PATH 中检测到 pnpm，请先安装 Node 24+ 与 pnpm 10+。
  exit /b 1
)

echo [nan] 工作台目录=%CD%
echo [nan] 运行通道=%NAN_CHANNEL%（默认 home：%%USERPROFILE%%\.ns-dev）

if not exist "dist\web\index.html" (
  echo [nan] 未找到 dist\web\index.html，正在构建中文 Web 前端...
  call pnpm --filter @nan-studio/web build
  if errorlevel 1 (
    echo [nan] 错误：构建 @nan-studio/web 失败
    exit /b 1
  )
)

call pnpm -s nan server status --channel %NAN_CHANNEL% >nul 2>&1
if errorlevel 1 (
  echo [nan] 正在启动 %NAN_CHANNEL% 通道后台服务...
  call pnpm nan server start --channel %NAN_CHANNEL%
  if errorlevel 1 (
    echo [nan] 错误：服务启动失败（请检查 studio.lock 或端口占用）
    exit /b 1
  )
) else (
  echo [nan] %NAN_CHANNEL% 通道服务已在运行
)

echo [nan] 正在生成24 小时内可复用的 Web 登录链接...
set "WEB_URL="
for /f "usebackq delims=" %%A in (`pnpm -s nan web --channel %NAN_CHANNEL% --next "/" 2^>nul`) do (
  set "WEB_URL=%%A"
)

if not defined WEB_URL (
  echo [nan] 错误：生成登录链接失败，可尝试执行 pnpm nan web --channel %NAN_CHANNEL%
  exit /b 1
)

echo [nan] 正在打开浏览器：!WEB_URL!
start "" "!WEB_URL!"
echo [nan] 已就绪！请在浏览器按以下步骤使用：
echo   1. 工作区：输入任意本地目录路径并初始化 .ns/，设为当前工作区
echo   2. 智能体：浏览内置智能体与 prompts/rules/skills 资产，点击「新对话」
echo   3. 单聊：多轮发送消息，支持中止与 Ask 权限中文答复
echo   4. 设置：点击「立即探测全部引擎」查看 agy / cursor / codebuddy / codex / native 状态
exit /b 0
