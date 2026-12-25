#!/usr/bin/env bash
# Serve Dearly's built dist/ on the tailnet with Bun (gzip, application/wasm).
# Usage: scripts/serve.sh [port]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${1:-4173}"
BUN="${BUN:-$(command -v bun || true)}"
if [[ -z "$BUN" && -x "$HOME/.bun/bin/bun" ]]; then
    BUN="$HOME/.bun/bin/bun"
fi
if [[ -z "$BUN" || ! -x "$BUN" ]]; then
    echo "Bun not found (install from https://bun.sh or set BUN=/path/to/bun)" >&2
    exit 1
fi
if [[ ! -f "$ROOT/dist/index.html" ]]; then
    "$ROOT/scripts/build.sh"
fi
exec "$BUN" "$ROOT/scripts/serve.js" "$PORT" "$ROOT/dist"
