#!/bin/bash
# with-try.sh <gui-app dir>: the rows and the suites of the rule with the trial change, which is taken back at the end.
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$HOME/.bun/bin:$PATH"
Q=$(cd "$(dirname "$0")" && pwd); cd "$1"; F=src/stores/epics/open-epic/runtime/held-window-rule.ts
trap 'git checkout -q HEAD -- '$F EXIT
python3 $Q/try.py $F || exit 1
bash $Q/run.sh $PWD $Q/vm-try.txt > $Q/run-try.out; head -1 $Q/run-try.out; sed 's/ | {"streams".*//' $Q/vm-try.txt | grep "the computer is there"
L=$(grep -rlE "successor-body-rig|held-window-rule|held-body-release-rig|session-wait-rig|connection-blink-rig" src --include=*.test.ts --include=*.test.tsx); echo "$L" | wc -l
nice -n 10 npx vitest run $L > $Q/suites-try.log 2>&1; echo "suites exit $?"; sed "s/\x1b\[[0-9;]*m//g" $Q/suites-try.log | grep -E "^ +(Tests|Test Files) |^ FAIL" | sort -u | head -30
