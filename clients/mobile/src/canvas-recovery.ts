/**
 * The canvas on screen and its live boards, kept by the iOS app in memory
 * (`CanvasRecoveryPlugin.swift`) so the page that reloads after its process
 * ends can show those boards paused. Android has no such plugin: each call
 * fails there and is read as "nothing kept".
 */
import { registerPlugin } from "@capacitor/core";
import type { ShownCanvas } from "@traycer-clients/shared/platform/runner-host";

interface TraycerCanvasRecoveryPlugin {
  remember(options: { canvas: ShownCanvas | null }): Promise<void>;
  take(): Promise<{ canvas: ShownCanvas | null }>;
}

const TraycerCanvasRecovery = registerPlugin<TraycerCanvasRecoveryPlugin>(
  "TraycerCanvasRecovery",
);

/** Fire and forget: a missing bridge can neither throw nor hold the page up. */
export function rememberShownCanvas(canvas: ShownCanvas | null): void {
  try {
    void TraycerCanvasRecovery.remember({ canvas }).catch(() => undefined);
  } catch {
    // Nothing kept, as on Android.
  }
}

export function takeCanvasBeforePageEnded(): Promise<ShownCanvas | null> {
  try {
    return TraycerCanvasRecovery.take().then(
      (result) => result.canvas,
      () => null,
    );
  } catch {
    return Promise.resolve(null);
  }
}
