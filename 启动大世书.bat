@echo off
chcp 65001 >nul
title 大世书 - 本地启动器
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 后再双击启动。
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [大世书] 首次运行，正在安装依赖...
  call npm install
  if errorlevel 1 (
    echo [错误] 依赖安装失败。
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo [大世书] 首次运行，正在构建前端页面...
  call npm run build
  if errorlevel 1 (
    echo [错误] 构建失败。
    pause
    exit /b 1
  )
)

echo [大世书] 正在启动本地服务与 AI 代理，并自动打开浏览器...
echo [提示] 游玩期间请保留此窗口，关闭窗口即停止服务。
echo.
node scripts/local-ai-proxy.mjs --open
if errorlevel 1 (
  echo.
  echo [错误] 启动异常，请查看上方提示。
  pause
)
