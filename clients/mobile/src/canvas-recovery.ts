/**
 * The canvases on screen and their live boards, kept by the iOS app in memory
 * by canvas (`CanvasRecoveryPlugin.swift`), so the page that reloads after its
 * process ends can show those boards paused. Android has no such plugin: each
 * call fails there and is read as "nothing kept".
 */
import { registerPlugin } from "@capacitor/core";
import type { ShownCanvas } from "@traycer-clients/shared/platform/runner-host";

interface TraycerCanvasRecoveryPlugin {
  remember(canvas: ShownCanvas): Promise<void>;
  forget(options: { artifactId: string }): Promise<void>;
  take(): Promise<{ canvases: readonly ShownCanvas[] }>;
}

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

/** What the app kept when the page's previous process ended, once. */
export function takeCanvasesBeforePageEnded(): Promise<readonly ShownCanvas[]> {
  try {
    return TraycerCanvasRecovery.take().then(
      (result) => result.canvases,
      () => [],
    );
  } catch {
    return Promise.resolve([]);
  }
}
