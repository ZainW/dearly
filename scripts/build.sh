#!/usr/bin/env bash
# Build Dearly's Blood source into a browser-ready dist/ directory.
# Usage: scripts/build.sh [build|test]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-build}"
BLOOD_SRC="${BLOOD_SRC:-$ROOT/vendor/blood}"
BLOOD="${BLOOD:-$HOME/.blood/bin/blood}"
STAGE="$ROOT/.build/blood"

if [[ ! -x "$BLOOD" ]]; then
    echo "Blood compiler not found at $BLOOD (set BLOOD=/path/to/blood)" >&2
    exit 1
fi
if [[ -z "${BLOOD_WASM_LD:-}" && -x "$ROOT/.toolchain/lld23/wasm-ld" ]]; then
    export BLOOD_WASM_LD="$ROOT/.toolchain/lld23/wasm-ld"
fi

mkdir -p "$STAGE/pkg/preview" "$ROOT/dist"
for lib in std pkg/verify pkg/abi pkg/ui; do
    rsync -ac --delete "$BLOOD_SRC/$lib/" "$STAGE/$lib/"
done
# Keep only the packages this preview needs.
for d in "$STAGE/pkg"/*; do
    [[ -d "$d" ]] || continue
    base="${d##*/}"
    [[ "$base" == "preview" || "$base" == "ui" || "$base" == "verify" || "$base" == "abi" ]] || rm -rf -- "$d"
done
rm -f "$STAGE/pkg/preview/"*.blood
printf '%s\n' 'Workspace { members: ["std", "pkg/verify", "pkg/abi", "pkg/ui", "pkg/ui/tokens", "pkg/ui/authority", "pkg/ui/doc", "pkg/ui/handoff", "pkg/ui/render_plan", "pkg/ui/web", "pkg/preview"] }' > "$STAGE/workspace.blood"
cp "$ROOT/package.blood" "$STAGE/pkg/preview/package.blood"
cp "$ROOT"/src/*.blood "$STAGE/pkg/preview/"

cd "$STAGE"
export BLOOD_STD_STORE=0
deps_hash="$(
    {
        cat workspace.blood
        find pkg -maxdepth 3 -name package.blood -print0 | LC_ALL=C sort -z | xargs -0 cat
        cat pkg/preview/package.blood
    } | sha256sum | cut -d' ' -f1
)"
if [[ ! -f .loaded || "$(cat .loaded)" != "$deps_hash" ]]; then
    "$BLOOD" --db db load .
    printf '%s\n' "$deps_hash" > .loaded
fi

if [[ "$MODE" == "test" ]]; then
    "$BLOOD" --db db test pkg/preview/app_tests.blood
    exit 0
fi

"$BLOOD" --db db build preview --cdylib --target wasm32-unknown-unknown -o surface.wasm
mkdir -p "$ROOT/dist/fonts" "$ROOT/dist/icons"
cp "$STAGE/surface.wasm" "$ROOT/dist/surface.wasm"
cp "$ROOT"/web/host/*.js "$ROOT/dist/"
cp "$ROOT/web/index.html" "$ROOT/web/app.js" "$ROOT/web/styles.css" "$ROOT/web/manifest.webmanifest" "$ROOT/dist/"
cp -a "$ROOT/web/icons/." "$ROOT/dist/icons/"
cp -a "$ROOT/web/fonts/." "$ROOT/dist/fonts/"
cp "$STAGE/pkg/ui/linux/shaders.wgsl.inc" "$ROOT/dist/ui.wgsl"
echo "built $ROOT/dist ($(wc -c < "$ROOT/dist/surface.wasm") bytes wasm)"
