@echo off
chcp 65001 >nul
setlocal
title Проверка ИИ
rem One file: this part finds Node.js and starts the program below. Nothing is downloaded or installed.
rem Source: https://github.com/Bahrom787/ai-code-editor, folder ai-core/kit
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%USERPROFILE%\.lmstudio\.internal\utils\node.exe" set "NODE=%USERPROFILE%\.lmstudio\.internal\utils\node.exe"
if not defined NODE (
  echo Не найдена программа Node.js, без неё проверка не запустится.
  echo Установите её с https://nodejs.org ^(кнопка LTS^) и откройте этот файл ещё раз.
  pause
  exit /b 2
)
set "KIT_FILE=%~f0"
"%NODE%" -e "const v=process.versions.node.split('.').map(Number);if(v[0]<20||(v[0]===20&&v[1]<3)){console.log('Нужен Node.js 20.3 или новее, у вас '+process.versions.node+'. Обновите: https://nodejs.org');process.exit(2)}const t=require('fs').readFileSync(process.env.KIT_FILE,'utf8');const m='//'+'==PROGRAM==';import('data:text/javascript;base64,'+Buffer.from(t.slice(t.indexOf(m))).toString('base64'))" -- %*
set "code=%errorlevel%"
if not defined CI pause
exit /b %code%
