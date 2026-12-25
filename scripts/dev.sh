#!/usr/bin/env bash
# Rebuild, then serve Dearly on the tailnet. Usage: scripts/dev.sh [port]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/build.sh"
exec "$ROOT/scripts/serve.sh" "${1:-4173}"
