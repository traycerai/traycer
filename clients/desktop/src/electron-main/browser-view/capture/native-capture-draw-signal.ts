import type { NativeCaptureDrawSignal } from "./cdp-screencast-source";

/** The slice of Electron's `powerMonitor` the signal reads. */
export interface NativeCapturePowerPort {
  on(event: NativeCapturePowerEvent, listener: () => void): unknown;
  getSystemIdleState(idleThreshold: number): string;
}

const POWER_EVENTS = [
  "lock-screen",
  "unlock-screen",
  "suspend",
  "resume",
] as const;
type NativeCapturePowerEvent = (typeof POWER_EVENTS)[number];

/**
 * `blocked` while the screen is locked or the machine is suspended: what a
 * remote viewer sees then is the last frame, and the host refuses its input
 * until a fresh one arrives. Read from the OS, not inferred from silence,
 * because an idle page is just as silent.
 */
export function createNativeCaptureDrawSignal(
  power: NativeCapturePowerPort,
): NativeCaptureDrawSignal {
  let locked = power.getSystemIdleState(60) === "locked";
  let suspended = false;
  const listeners = new Set<() => void>();
  const set = (next: { locked: boolean; suspended: boolean }): void => {
    if (next.locked === locked && next.suspended === suspended) return;
    locked = next.locked;
    suspended = next.suspended;
    for (const listener of Array.from(listeners)) listener();
  };
  const handlers: Record<NativeCapturePowerEvent, () => void> = {
    "lock-screen": () => set({ locked: true, suspended }),
    "unlock-screen": () => set({ locked: false, suspended }),
    suspend: () => set({ locked, suspended: true }),
    resume: () => set({ locked, suspended: false }),
  };
  for (const event of POWER_EVENTS) power.on(event, handlers[event]);
  return {
    current: () => (locked || suspended ? "blocked" : "drawing"),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
