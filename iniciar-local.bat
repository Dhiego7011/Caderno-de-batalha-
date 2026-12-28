@echo off
rem Caderno de Batalha - servidor local (mesma rede Wi-Fi)
rem Dois cliques pra iniciar. Porta padrao 8080.
cd /d "%~dp0"
title Caderno de Batalha - Servidor Local

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js nao encontrado. Instale em https://nodejs.org e tente de novo.
  pause
  exit /b 1
)

if not exist node_modules\ws (
  echo Primeira vez: instalando dependencias, aguarde...
  call npm install --omit=dev
)

if "%PORT%"=="" set PORT=8080
if "%HOST%"=="" set HOST=0.0.0.0
echo Iniciando servidor local na porta %PORT% (Ctrl+C para parar)...
echo Se o Windows perguntar sobre o firewall, clique em Permitir acesso.
node server.js
pause
