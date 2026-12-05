set -eu
run_dir=$1
probe() (
  label=$1
  port=$2
  dest="$run_dir/$label"
  node "$dest/serve.mjs" >"$dest/native-vite.log" 2>&1 &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
  for attempt in $(seq 1 25); do
    if curl -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1; then break; fi
    if ! kill -0 "$pid" 2>/dev/null; then cat "$dest/native-vite.log"; exit 1; fi
    sleep 1
  done
  status=0
  timeout 65s "$PWD/clients/desktop/node_modules/electron/dist/electron" --no-sandbox --disable-gpu --disable-dev-shm-usage "$dest/run.cjs" >"$dest/native-result.log" 2>&1 || status=$?
  printf '\n%s exit=%s\n' "$label" "$status"
  tail -18 "$dest/native-result.log"
)
probe mermaid 43271
probe table 43274
probe table-single-cell 43274
probe index 43279
