#!/bin/sh
export TMPDIR="$(pwd)/tmp"
browser_dir="$TMPDIR/c5ee-cold-review/extra-browser"
node "$browser_dir/serve.mjs" > "$browser_dir/vite.log" 2>&1 &
fixture_pid="$!"
trap 'kill "$fixture_pid" 2>/dev/null || true' EXIT
fixture_attempt=0
until curl -fsS -o /dev/null http://127.0.0.1:43274/ 2>/dev/null
do
  fixture_attempt=$((fixture_attempt+1))
  if [ "$fixture_attempt" -gt 25 ] || ! kill -0 "$fixture_pid" 2>/dev/null; then cat "$browser_dir/vite.log"; exit 2; fi
  sleep 1
done
timeout 45s xvfb-run -a "$browser_dir/electron/electron" --no-sandbox --disable-gpu --disable-dev-shm-usage "$browser_dir/run.cjs" > "$browser_dir/result.log" 2>&1
test_status="$?"
tail -n 20 "$browser_dir/result.log"
exit "$test_status"
