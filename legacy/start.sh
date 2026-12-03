#!/bin/zsh
# Legacy RattleChat (Node + sox, macOS only). Builds bin/rg if needed, starts the server, opens the UI.
set -e
cd "${0:A:h}/.."          # repo root
PORT=${PORT:-8765}

for t in clang++ make node git; do command -v $t >/dev/null || { echo "missing: $t (see README.md)"; exit 1; }; done
[[ -x /opt/homebrew/bin/sox || -n $(command -v sox) ]] || { echo "missing: sox — run: brew install sox"; exit 1; }

if [[ ! -d vendor/rattlegram ]]; then
  mkdir -p vendor
  git clone https://github.com/aicodix/rattlegram.git vendor/rattlegram
  git -C vendor/rattlegram checkout -q "$(awk '$1=="rattlegram"{print $3}' vendor.lock)"
fi
make -s -C native rg

if curl -s -o /dev/null "http://localhost:$PORT/api/status"; then
  echo "Already running on http://localhost:$PORT"
  open "http://localhost:$PORT"
  exit 0
fi

( sleep 1; open "http://localhost:$PORT" ) &
exec node legacy/server.js
