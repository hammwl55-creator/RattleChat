#!/bin/zsh
# Serve the browser version of RattleChat on http://localhost:8801 and open it in Chrome.
# (Any static server works; this one needs only Node. Ctrl-C to stop.)
cd "${0:A:h}"
PORT=${PORT:-8801}
[[ $PORT == 8765 ]] && { echo "8765 belongs to the legacy server; pick another PORT"; exit 1; }
if lsof -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $PORT is already in use (maybe RattleChat is already being served): opening it"
else
  node tools/serve.mjs $PORT &
  trap "kill $! 2>/dev/null" EXIT INT TERM
  sleep 0.5
fi
if [[ -d "/Applications/Google Chrome.app" ]]; then open -a "Google Chrome" "http://localhost:$PORT"; else open "http://localhost:$PORT"; fi
wait
