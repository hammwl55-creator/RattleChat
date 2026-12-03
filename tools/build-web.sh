#!/bin/zsh
# Rebuild the browser version: WebAssembly modem (needs Emscripten) + service-worker cache version.
# End users never run this: web/ is committed ready to serve.
set -e
cd "${0:A:h}/.."
if [[ ! -d vendor/rattlegram ]]; then
  mkdir -p vendor
  git clone https://github.com/aicodix/rattlegram.git vendor/rattlegram
fi
git -C vendor/rattlegram checkout -q "$(awk '$1=="rattlegram"{print $3}' vendor.lock)"
command -v em++ >/dev/null || { echo "missing em++ — run: brew install emscripten"; exit 1; }
make -s -C native wasm
# cache name = hash of everything the service worker caches, so installed apps pick up changes
hash=$(cd web && find . -type f ! -name sw.js ! -name '.DS_Store' ! -name '*-OFL.txt' -print0 | sort -z | xargs -0 shasum | shasum | cut -c1-12)
sed -i '' -E "s/^const VERSION = '[^']*';/const VERSION = 'rattlechat-$hash';/" web/sw.js
echo "web/ built; service worker cache rattlechat-$hash"
