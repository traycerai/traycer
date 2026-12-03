#!/bin/bash
# repair.sh <tree>: the harm rows, then the repair with its tests: red without the rule, green with it, and every suite that reaches the rule. The tree is clean again at the end.
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$HOME/.bun/bin:$PATH"
Q=$(cd "$(dirname "$0")" && pwd); cd "$1" || exit 1; [ -z "$(git status --short)" ] || { echo "tree not clean"; exit 1; }
git checkout -q --detach f0d3c8257a || exit 1; git log --oneline -1
G=clients/gui-app; F=$G/src/stores/epics/open-epic/runtime/held-window-rule.ts; T=src/lib/registries/__tests__/epic-session-held-body-release.test.ts
trap 'cd "'$1'" && git checkout -q HEAD -- '$G'; git status --short' EXIT
sum() { sed "s/\x1b\[[0-9;]*m//g" "$1" | grep -E "^ +(Tests|Test Files) |^ FAIL|^AssertionError" | sort -u | head -${2:-30}; }
bash $Q/harm.sh $PWD/$G 2>&1 | sed -n '/with the 4 lines/,$p' | grep -E "^a |^g |^i |^j |^m "
git apply $Q/repair.patch || exit 1; cp $F $Q/rule.new; git checkout -q HEAD -- $F; cd $G
nice -n 10 npx vitest run $T > $Q/red.log 2>&1; echo "== tests without the rule: exit $?"; sum $Q/red.log
cp $Q/rule.new src/stores/epics/open-epic/runtime/held-window-rule.ts
nice -n 10 npx vitest run $T > $Q/green.log 2>&1; echo "== tests with the rule: exit $?"; sum $Q/green.log
L=$(grep -rlE "successor-body-rig|held-window-rule|held-body-release-rig|session-wait-rig|connection-blink-rig|judge-successor-body|artifact-seed-coverage|session-controller-test-support|named-body-obligations" src --include=*.test.ts --include=*.test.tsx)
nice -n 10 npx vitest run $L > $Q/all.log 2>&1; echo "== every suite that reaches it ($(echo "$L" | wc -l) files): exit $?"; sum $Q/all.log 40
echo done
