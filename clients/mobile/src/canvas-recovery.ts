/**
 * The canvases on screen and their live boards, kept by the iOS app in memory
 * by canvas (`CanvasRecoveryPlugin.swift`), so the page that reloads after its
 * process ends can show those boards paused; with them, the memory pressure
 * the app is under. Android has no such plugin: each call fails there and is
 * read as "nothing kept, normal".
 */
import { registerPlugin } from "@capacitor/core";
import type { MemoryPressureLevel } from "@traycer-clients/gui-app";
import type { ShownCanvas } from "@traycer-clients/shared/platform/runner-host";

interface TraycerCanvasRecoveryPlugin {
  remember(canvas: ShownCanvas): Promise<void>;
  forget(options: { artifactId: string }): Promise<void>;
  take(): Promise<{ canvases: readonly ShownCanvas[]; pressure: string }>;
}

/** What the page needs before its first render. */
export interface StartState {
  readonly canvases: readonly ShownCanvas[];
  readonly pressure: MemoryPressureLevel;
}

const NOTHING_KEPT: StartState = { canvases: [], pressure: "normal" };

/**
 * How long the first render waits for the answer: a plugin call answers in a
 * few milliseconds, and one that never answers must not leave the app blank.
 */
const START_STATE_TIMEOUT_MS = 300;

const TraycerCanvasRecovery = registerPlugin<TraycerCanvasRecoveryPlugin>(
  "TraycerCanvasRecovery",
);

/** Fire and forget: a missing bridge can neither throw nor hold the page up. */
function forward(call: () => Promise<void>): void {
  try {
    void call().catch(() => undefined);
  } catch {
    // Nothing kept, as on Android.
  }
}

export function rememberShownCanvas(canvas: ShownCanvas): void {
  forward(() => TraycerCanvasRecovery.remember(canvas));
}

export function forgetShownCanvas(artifactId: string): void {
  forward(() => TraycerCanvasRecovery.forget({ artifactId }));
}

/**
 * What the app kept when the page's previous process ended, once, and the
 * memory pressure now; nothing kept and normal if it does not answer in time.
 */
export function takeStartState(): Promise<StartState> {
  const timeout = new Promise<StartState>((settle) => {
    window.setTimeout(() => settle(NOTHING_KEPT), START_STATE_TIMEOUT_MS);
  });
  try {
    const answer = TraycerCanvasRecovery.take().then(
      (result): StartState => ({
        canvases: result.canvases,
        pressure:
          result.pressure === "warning" || result.pressure === "critical"
            ? result.pressure
            : "normal",
      }),
      () => NOTHING_KEPT,
    );
    return Promise.race([answer, timeout]);
  } catch {
    return Promise.resolve(NOTHING_KEPT);
  }
}
