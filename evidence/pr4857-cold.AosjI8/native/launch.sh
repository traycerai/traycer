#!/bin/sh
set -eu
ulimit -c 0
probe_dir=$1
electron_path=$2
node cold-review-serve.mjs "$probe_dir/port" > "$probe_dir/vite.log" 2>&1 &
vite_pid=$!
Xvfb -displayfd 3 -screen 0 1280x1024x24 -nolisten tcp -noreset 3>"$probe_dir/display" > "$probe_dir/xvfb.log" 2>&1 &
display_pid=$!
trap 'kill "$vite_pid" "$display_pid" 2>/dev/null || true; wait "$vite_pid" "$display_pid" 2>/dev/null || true' EXIT
for attempt in $(seq 1 30); do
  if [ -s "$probe_dir/display" ] && [ -s "$probe_dir/port" ]; then break; fi
  if ! kill -0 "$vite_pid" "$display_pid" 2>/dev/null; then cat "$probe_dir/vite.log" "$probe_dir/xvfb.log"; exit 1; fi
  sleep 1
done
DISPLAY=":$(cat "$probe_dir/display")"
export DISPLAY
timeout 105s "$electron_path" --no-sandbox --disable-gpu --disable-dev-shm-usage "$probe_dir/run.cjs" > "$probe_dir/electron.log" 2>&1 || {
  result=$?
  tail -30 "$probe_dir/electron.log"
  tail -25 "$probe_dir/vite.log"
  exit "$result"
}
cat "$probe_dir/electron.log"
