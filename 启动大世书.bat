@echo off
chcp 65001 >nul
rem Keep this file ASCII-only: cmd.exe splits UTF-8 batch lines that contain Chinese text.
rem All messages, the first-run steps and the local-model check live in scripts\local-ai-proxy.mjs.
title DaShiShu Launcher
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org/ and double-click again.
  pause
  exit /b 1
)

node scripts\local-ai-proxy.mjs --open --launcher
if errorlevel 1 (
  echo.
  pause
)
