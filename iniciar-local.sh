#!/usr/bin/env bash
# Caderno de Batalha — servidor local (mesma rede Wi-Fi)
# Uso: ./iniciar-local.sh   (porta padrão 8080; outra porta: PORT=9090 ./iniciar-local.sh)
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js nao encontrado. Instale em https://nodejs.org (PC) ou 'pkg install nodejs' (Termux)."
  exit 1
fi

if [ ! -d node_modules/ws ]; then
  echo "Primeira vez: instalando dependencias..."
  npm install --omit=dev
fi

export PORT="${PORT:-8080}"
export HOST="${HOST:-0.0.0.0}"
echo "Iniciando servidor local na porta $PORT (Ctrl+C para parar)..."
exec node server.js
