#!/bin/sh
# Assemble the GitHub Pages site in _site/ (not committed):
#   _site/index.html, guide.css   the install guide (site/)
#   _site/app/                    the app, an exact copy of web/
# All paths are relative, so it works at https://USER.github.io/REPO/ and on localhost.
#   tools/build-site.sh && node tools/serve.mjs 8811 --root _site --base /rattlechat/
set -e
cd "$(dirname "$0")/.."
rm -rf _site
mkdir -p _site/app
cp site/index.html site/guide.css _site/
cp -R web/. _site/app/
touch _site/.nojekyll
echo "built _site/ (guide + app)"
