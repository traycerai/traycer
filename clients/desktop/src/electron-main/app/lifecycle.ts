import { app, powerMonitor, session } from "electron";
import { join } from "node:path";
import { DESKTOP_APP_USER_MODEL_ID } from "../../config";
import { log } from "./logger";

/**
 * Persists V8 bytecode cache to disk so subsequent launches skip the JS
 * parse/compile step for hot modules. Measurable cold-start gain on a
 * multi-MB renderer bundle. Must be called after `app.whenReady()` since
 * `session.defaultSession` is not available before it.
 */
export function configureV8CodeCache(): void {
  const cacheDir = join(app.getPath("userData"), "v8-code-cache");
  session.defaultSession.setCodeCachePath(cacheDir);
  log.debug("[lifecycle] configured V8 code cache");
}

/**
 * The two Chromium throttles that slow a HIDDEN page's timers beyond the
 * plain one-second alignment, switched off so a covered (macOS) or minimised
 * window stops rendering but keeps its timer cadence.
 *
 * GUI windows are background-throttled (`windows/background-rendering.ts`).
 * Left on, these two would make that unsafe for the transport: a stream pings
 * every 25 s and drops its socket 60 s after the last pong, and after five
 * minutes hidden the first wakes a chained timer once a minute, while the
 * second caps a hidden page's timer CPU at 1%. Either can push a ping past
 * the cutoff and close a healthy socket.
 *
 * - `IntensiveWakeUpThrottling`: the once-a-minute wake-up.
 * - `AllowAggressiveThrottlingWithWebSocket`: with it off, a page holding a
 *   WebSocket (every GUI window does) is exempt from the CPU budget. Electron
 *   carries a patch that keeps this feature switchable for that reason.
 */
const BACKGROUND_TIMER_THROTTLES = [
  "IntensiveWakeUpThrottling",
  "AllowAggressiveThrottlingWithWebSocket",
] as const;

/**
 * With this feature on, Chromium keeps a finger's move until the next scroll
 * step and sends the two together. A tiny last move of two fingers can make a
 * zoom step and no scroll step, and a page at its end none at all, so the lift
 * overtakes the move. The page then gets it with the next gesture's first
 * scroll step and lists a finger that has lifted.
 */
const HELD_TOUCH_MOVES = "SendEmptyGestureScrollUpdate";

/**
 * Chromium features switched off before start: the ones the app never uses
 * (less RSS and CPU for subsystems that would otherwise sit idle),
 * {@link BACKGROUND_TIMER_THROTTLES} and {@link HELD_TOUCH_MOVES}. One switch,
 * because a second `disable-features` would replace the first. Must be called
 * before `app.whenReady()` - command-line switches are read at Chromium init.
 */
export function trimUnusedChromiumFeatures(): void {
  app.commandLine.appendSwitch(
    "disable-features",
    [
      "Translate",
      "MediaRouter",
      "OptimizationHints",
      "OptimizationGuideModelDownloading",
      "InterestFeedContentSuggestions",
      "AutofillServerCommunication",
      ...BACKGROUND_TIMER_THROTTLES,
      HELD_TOUCH_MOVES,
    ].join(","),
  );
  // Cap Chromium's HTTP/code disk cache. Without a cap it grows to a
  // percentage of free disk; this app serves its bundle from a single
  // `app://` origin, so 256 MB is generous and bounds the footprint.
  app.commandLine.appendSwitch("disk-cache-size", String(256 * 1024 * 1024));
}

/**
 * Sets V8's heap flags for every renderer. The main process's V8 has already
 * started when app code runs, so it does not get them. Must run pre-ready.
 *
 * - `--max-old-space-size=4096`: Traycer's renderer holds long-lived agent
 *   transcripts, document snapshots, and cached host state, and a lower
 *   ceiling can run out of memory on large epics.
 * - `--no-memory-pool`, macOS only: V8 cannot give back a page the system
 *   compressed while it waited in the pool of freed pages.
 * - `--heap-growing-percent=50`: starts a full collection at about 1.5 times
 *   what the last one kept, where V8 may otherwise wait for 4 times. macOS
 *   also keeps charging the app for a page it compressed before V8 freed it,
 *   until V8 reuses that address, so there the app is charged for the heap's
 *   highest point. The value replaces V8's own factor in every mode, hidden
 *   windows included.
 * - `--flush-baseline-code`: lets V8 flush Sparkplug baseline code (and the
 *   bytecode it would otherwise pin) for functions idle past V8's ageing window
 *   (~180 s), cutting live compiled-code memory in long-lived windows and
 *   workers. Placed last because it is the flag most likely to be retired once
 *   Chromium enables baseline flushing by default.
 *
 * Check the last three on each Electron upgrade: `--trace-gc-verbose` prints
 * the growing factor in use. V8 stops reading this string at the first flag it
 * does not know, so the heap ceiling stays first and `--flush-baseline-code`
 * stays last.
 */
export function configureV8HeapSize(): void {
  const flags = ["--max-old-space-size=4096"];
  if (process.platform === "darwin") flags.push("--no-memory-pool");
  flags.push("--heap-growing-percent=50");
  flags.push("--flush-baseline-code");
  app.commandLine.appendSwitch("js-flags", flags.join(" "));
}

/**
 * Windows-only: required for toast-notification grouping and jumplist
 * support. Without an AppUserModelId, toasts may be attributed to
 * "electron.app.Traycer" instead of the product, and jumplist entries are
 * dropped. The id must match the AppUserModelId baked into the installer -
 * electron-builder uses `appId` from `build.appId` for this.
 */
export function configureAppUserModelId(): void {
  if (process.platform !== "win32") return;
  app.setAppUserModelId(DESKTOP_APP_USER_MODEL_ID);
}

/**
 * Subscribes to OS power events. Callers receive coarse-grained signals so
 * they can pause polling (host lifecycle watcher) or release expensive
 * resources on sleep, and resume on wake.
 */
export interface PowerEventHandlers {
  readonly onSuspend: (() => void) | undefined;
  readonly onResume: (() => void) | undefined;
  readonly onLockScreen: (() => void) | undefined;
  readonly onUnlockScreen: (() => void) | undefined;
}

export function installPowerMonitorListeners(
  handlers: Partial<PowerEventHandlers>,
): void {
  powerMonitor.on("suspend", () => {
    log.info("[lifecycle] system suspending");
    handlers.onSuspend?.();
  });
  powerMonitor.on("resume", () => {
    log.info("[lifecycle] system resumed");
    handlers.onResume?.();
  });
  powerMonitor.on("lock-screen", () => {
    log.info("[lifecycle] screen locked");
    handlers.onLockScreen?.();
  });
  powerMonitor.on("unlock-screen", () => {
    log.info("[lifecycle] screen unlocked");
    handlers.onUnlockScreen?.();
  });
}
