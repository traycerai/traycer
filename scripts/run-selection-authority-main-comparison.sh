#!/usr/bin/env bash
set -euo pipefail
app="$(cd "$(dirname "$0")/.." && pwd)"
shared="$app/clients/shared"
for file in "$shared/host-selection/zz-main-engine.ts" "$shared/host-selection/__tests__/zz-main-harness.ts" "$shared/host-selection/__tests__/zz-serving-comparison.test.ts"; do
  if [ -e "$file" ]; then
    printf 'Refusing to overwrite %s\n' "$file" >&2
    exit 1
  fi
done
cleanup() {
  rm -f "$shared/host-selection/zz-main-engine.ts" "$shared/host-selection/__tests__/zz-main-harness.ts" "$shared/host-selection/__tests__/zz-serving-comparison.test.ts"
}
trap cleanup EXIT
git -C "$app" show 36adcb57c637f38bae3dbf42285c851fec718c74:clients/shared/host-selection/selection-authority-engine.ts > "$shared/host-selection/zz-main-engine.ts"
sed 's|"../selection-authority-engine"|"../zz-main-engine"|' "$shared/host-selection/__tests__/selection-authority-harness.ts" > "$shared/host-selection/__tests__/zz-main-harness.ts"
cp "$app/scripts/selection-authority-main-comparison.test.ts.fixture" "$shared/host-selection/__tests__/zz-serving-comparison.test.ts"
cd "$shared"
bun run vitest run host-selection/__tests__/zz-serving-comparison.test.ts
