#!/bin/bash
# harm.sh <gui-app dir>: the harm rows as it is and with the trial change, which is taken back at the end.
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$HOME/.bun/bin:$PATH"
Q=$(cd "$(dirname "$0")" && pwd); cd "$1"; F=src/stores/epics/open-epic/runtime/held-window-rule.ts
sed 's/vm.part.py/harm.part.py/; s/vm.tmp.test/harm.tmp.test/' $Q/run.sh > $Q/run-harm.sh
trap 'git checkout -q HEAD -- '$F EXIT
bash $Q/run-harm.sh $PWD $Q/harm-now.txt > $Q/harm-now.out; head -1 $Q/harm-now.out; echo "== today"; cat $Q/harm-now.txt
python3 $Q/try.py $F || exit 1
bash $Q/run-harm.sh $PWD $Q/harm-try.txt > $Q/harm-try.out; head -1 $Q/harm-try.out; echo "== with the 4 lines"; cat $Q/harm-try.txt
