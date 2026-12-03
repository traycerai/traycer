import type { NativeCaptureDrawSignal } from "./cdp-screencast-source";

/** The slice of Electron's `powerMonitor` the signal reads. */
export interface NativeCapturePowerPort {
  on(event: "suspend" | "resume", listener: () => void): unknown;
}

/**
 * `blocked` while the machine is suspended: what a remote viewer sees then is
 * the last frame, and the host refuses its input until a fresh one arrives.
 * Read from the OS, not inferred from silence, because an idle page is just
 * as silent.
 *
 * A locked screen is not a block. Every capture holds its guest's window
 * drawing (`holdBackgroundRendering`), so the page keeps drawing, streaming
 * and taking remote input behind the lock.
 *
 * The power monitor is first touched when a capture first asks, not when the
 * signal is made: nothing else needs it, and Electron allows it only once the
 * app is ready. A running process is not suspended, so there is nothing to
 * read at that point.
 */
export function createNativeCaptureDrawSignal(
  power: () => NativeCapturePowerPort,
): NativeCaptureDrawSignal {
  let watching = false;
  let suspended = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean): void => {
    if (next === suspended) return;
    suspended = next;
    for (const listener of Array.from(listeners)) listener();
  };
  const watch = (): void => {
    if (watching) return;
    watching = true;
    const monitor = power();
    monitor.on("suspend", () => set(true));
    monitor.on("resume", () => set(false));
  };
  return {
    current: () => {
      watch();
      return suspended ? "blocked" : "drawing";
    },
    subscribe: (listener) => {
      watch();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
