#!/bin/zsh
# Compatibility shim: the Node + sox version now lives in legacy/.
exec "${0:A:h}/legacy/start.sh" "$@"
