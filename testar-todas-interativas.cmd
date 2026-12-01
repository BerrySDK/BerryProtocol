@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title BerryProtocol - Teste de todas as mensagens interativas

rem Uso: testar-todas-interativas.cmd NUMERO [--novo] [--qr-grande] [--pareamento=SEU_NUMERO]
rem Exemplo: testar-todas-interativas.cmd 19999999999

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js nao encontrado. Instale o Node 20 ou mais novo: https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules\.bin\tsc.cmd" (
  echo Instalando dependencias, isso so acontece na primeira vez...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo Falha ao instalar as dependencias.
    pause
    exit /b 1
  )
)

echo Compilando o BerryProtocol...
call "node_modules\.bin\tsc.cmd" -b packages/events packages/transport packages/protocol packages/messages packages/wa-message packages/media packages/store packages/auth packages/socket packages/core
if errorlevel 1 (
  echo.
  echo Nao foi possivel compilar o BerryProtocol.
  pause
  exit /b 1
)

node "scripts\testar-todas-interativas.js" %*
set "BERRY_EXIT_CODE=%ERRORLEVEL%"

if not "%BERRY_EXIT_CODE%"=="0" (
  echo.
  echo O teste terminou com erro.
  pause
)

exit /b %BERRY_EXIT_CODE%
