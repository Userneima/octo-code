#!/bin/bash
set -eu
root="$(cd "$(dirname "$0")" && pwd)"
export T3CODE_HOME="$HOME/.yuchao-code"
# Releases before the rename kept their data in ~/.octo-code; keep using it if it is the only one.
if [[ ! -e "$T3CODE_HOME" && -d "$HOME/.octo-code" ]]; then export T3CODE_HOME="$HOME/.octo-code"; fi
export T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=false
export T3CODE_LAN=false
export T3CODE_TAILSCALE_SERVE=false
unset VITE_DEV_SERVER_URL T3CODE_BOOTSTRAP_FD
cd "$HOME"
echo 'yuchao-code · Unofficial fork of T3 Code. Not affiliated with T3 Tools, Inc.'
echo 'Keep this window open. Press Control-C to stop.'
exec "$root/runtime/t3" --host 127.0.0.1 --port 47832 --base-dir "$T3CODE_HOME"
