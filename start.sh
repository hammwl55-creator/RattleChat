#!/bin/zsh
# Build (if needed) and start RattleChat, then open the UI.
set -e
cd "${0:A:h}"
PORT=${PORT:-8765}

for t in clang++ make node git; do command -v $t >/dev/null || { echo "missing: $t (see README.md)"; exit 1; }; done
[[ -x /opt/homebrew/bin/sox || -n $(command -v sox) ]] || { echo "missing: sox — run: brew install sox"; exit 1; }

if [[ ! -d vendor/rattlegram ]]; then
  mkdir -p vendor
  git clone --depth 1 https://github.com/aicodix/rattlegram.git vendor/rattlegram
fi
make -s -C native

if curl -s -o /dev/null "http://localhost:$PORT/api/status"; then
  echo "Already running on http://localhost:$PORT"
  open "http://localhost:$PORT"
  exit 0
fi

( sleep 1; open "http://localhost:$PORT" ) &
exec node server.js
