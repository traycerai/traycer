#!/bin/bash
# run.sh <gui-app dir> <out txt>: temporary test files, removed afterwards.
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$HOME/.bun/bin:$PATH"
HERE=$(cd "$(dirname "$0")" && pwd); R=$1/src/lib/registries; RIG=$R/test-support/empty-tmp-rig.ts; T=$R/__tests__/harm.tmp.test.tsx
trap 'rm -f "$RIG" "$T"' EXIT
python3 "$HERE/patch-rig.py" "$HERE/rig.orig.ts" "$RIG" && python3 "$HERE/harm.part.py" "$HERE/blind.orig.tsx" "$T" "$2" || exit 1
: > "$2"; cd "$1" && nice -n 10 npx vitest run "$T" > "${2%.txt}.log" 2>&1; echo "exit $?"; sed "s/\x1b\[[0-9;]*m//g" "${2%.txt}.log" | grep -E "^ +Tests |^ FAIL|Error:" | head -20; cat "$2"
