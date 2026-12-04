# Android headless drag travel trace

Use the same fixture and gesture in each arm. Capture rows before classifying the shortfall.

## Source and build pins

- Android OSS main `07acd48daf3f7634db66a6c498d7e40789a1981d`. The Android instrumentation patch is `android-trace.patch`. The trace-only branch is `scratch/dec4-t4-android-drag-app`.
- Host internal development `1126a770581266ed247ce8dcf9ff2b0da81a24e5`, with recorded OSS gitlink `e6a5f758861a4542ca5c6608dba1c87cfdf0b7f4`. The host instrumentation patch is `host-trace.patch`. The trace-only branch is `scratch/dec4-t4-android-drag-host`.
- Node v24.20.0 and Bun 1.4.4. The Android SDK fallback needs compileSdk 36. Both source builds passed on host-3. Its Android web output is `android/clients/mobile/dist/web`. Native APK packaging is with T7 on an SDK-equipped host. Record the APK's SHA256 before install.
- The staging Node host entry built on host-3 is `host/traycer-host/dist-node-dev/main.cjs`. Keep the sibling output tree and its workspace dependencies. Its staged `host-main.cjs` SHA256 is `dadbf0b740d75f0ca05a38521e48d4655950e0b8ab50c02183f8aaf74fc452cf`.

## Rebuild and start

1. In the pinned Android scratch tree, apply the patch and run a frozen Bun install. From `clients/mobile`, run `bun run build:web:staging` then `TRAYCER_MOBILE_ENV=staging bun x cap sync android`. From `android`, run `./gradlew --no-daemon -I /absolute/path/suffix.init.gradle assembleDebug`. The init file adds `.t7`: `allprojects { p -> p.plugins.withId('com.android.application') { p.android.buildTypes.debug.applicationIdSuffix = '.t7' } }`.
2. In the pinned internal scratch tree, apply the host patch and install with its intact recorded submodule and Node first on PATH. Save `traycer-host/src/config.ts`. From `traycer-host`, run `bun scripts/set-deploy-target.cjs --target=staging --version=staging.<epoch-ms>.1126a77058` and `bun run build:node-dev`, then restore the source config. Check that `host-main.cjs` contains `TRAYCER_DRAG` and staging authn URL.
3. Run the trace host in the foreground using T7's existing isolated staging test home and launch arguments, with `TRAYCER_HOST_UPDATES=external`. Capture stdout and stderr. In a separate shell on that machine run `node scroll-fixture.mjs` and capture its output. The fixture binds `127.0.0.1:5186` without any host route changes.

## Capture and aggregate

1. In each arm, use the same headless session geometry, same gesture path, same duration and same starting scroll offset. Load `http://127.0.0.1:5186/?row=video-01` (or `jpeg-01`, etc.). Wait for the labeled page baseline at y=3200 and stable pixels. Confirm the selected plane from the client trace. Repeat with fresh row IDs. Record ADB start/end screen coordinates, duration, viewport and APK hash next to each row.
2. Take one swipe per row, leaving a quiet gap until the fixture prints `page_settled` and the dispatch results arrive. Save one client logcat slice, one host stdout slice, and the matching fixture rows. Keep other subscribers idle. Prefer multiple repetitions of both directions. A trace-only video-over-reliable control can be added if the measured split warrants it.
3. Run `python3 aggregate-drag.py --client client.log --host host.log --page page.log --row video-01`. Save its JSON alongside the sanitized inputs. The fingertip endpoint delta is signed CSS travel; raw moves recorded before the slop gate are cumulative and should not be summed. `touch_encode` emits each committed travel segment and can flag a held, null, or unaimed step.
4. Deduplicate armEpoch/seq within the single subscriber's swipe slice at each outbound and ingress stage. Use `wire_ingress` to count arrivals and `control_ingress` for subscriber identity. `queue_verdict` preserves stale or rate-limit reasons. Never sum the raw and validated stages together. Use `host_dispatch` deltas for actual post-coalescing command totals; `host_dispatch_result` supplies outcomes without adding another delta. Compare with fixture y deltas only when its minimum and maximum stayed strictly inside the extent.
5. The DataChannel send marker follows a successful send call; direct mux follows a successful write. Remote mux is marked `mux-remote-enqueue` at successful scheduler admission. On a missing remote-mux sequence, report that distinction rather than calling it a socket loss. Healthy-link lossy loss needs the measured travel split and owner approval before a production change.
