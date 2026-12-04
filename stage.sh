#!/usr/bin/env bash
set -euo pipefail
reuse=$1
pin=$2
row=$3
mkdir -p "$row/source"
git -C "$reuse" archive "$pin" clients/desktop/src clients/gui-app/src clients/shared protocol/src protocol/utils packages/html-source | tar -x -C "$row/source"
for folder in '' clients/desktop clients/gui-app clients/shared protocol; do
  if [ -d "$reuse/$folder/node_modules" ] && [ -d "$row/source/$folder" ]; then
    ln -s "$reuse/$folder/node_modules" "$row/source/$folder/node_modules"
  fi
done
cat > "$row/source/tsconfig.json" <<'CONFIG'
{"compilerOptions":{"jsx":"react-jsx","paths":{"@traycer-clients/shared/*":["./clients/shared/*"],"@traycer/protocol/utils/*":["./protocol/utils/*"],"@traycer/protocol/*":["./protocol/src/*"],"@traycer/html-source":["./packages/html-source/src/index.ts"]}}}
CONFIG
cat > "$row/source/clients/gui-app/tsconfig.json" <<'CONFIG'
{"extends":"../../tsconfig.json","compilerOptions":{"jsx":"react-jsx","paths":{"@/*":["./src/*"],"@/providers/use-runner-host":["./proof-host.ts"],"@/lib/runner-error-toast":["./proof-toast.ts"],"@traycer-clients/shared/*":["../shared/*"],"@traycer/protocol/utils/*":["../../protocol/utils/*"],"@traycer/protocol/*":["../../protocol/src/*"],"@traycer/html-source":["../../packages/html-source/src/index.ts"]}}}
CONFIG
cp "$PWD/renderer.tsx" "$PWD/proof-host.ts" "$PWD/proof-toast.ts" "$row/source/clients/gui-app"
cp "$PWD/main-entry.ts" "$PWD/preload.ts" "$row/source"
bun build "$row/source/main-entry.ts" --target=node --format=cjs --external electron --outfile "$row/main-bundle.cjs"
bun build "$row/source/preload.ts" --target=node --format=cjs --external electron --outfile "$row/preload.cjs"
bun build "$row/source/clients/gui-app/renderer.tsx" --target=browser --format=iife --outfile "$row/renderer.js"
cp "$PWD/app.html" "$PWD/guest.html" "$PWD/test.cjs" "$row/"
