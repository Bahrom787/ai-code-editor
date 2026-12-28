@echo off
rem Checks LM Studio, Magnitude and Ollama on this computer. Downloads nothing.
chcp 65001 >nul
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js не найден. Установите Node.js 22.18 или новее: https://nodejs.org
  echo После установки запустите этот файл ещё раз.
  pause
  exit /b 2
)
node "%~dp0tools\check-ai.mjs" %*
set "code=%errorlevel%"
if not defined CI pause
exit /b %code%
