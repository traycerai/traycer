import { useCallback, useSyncExternalStore } from "react";
import {
  desktopAppResourceUsageFromMetrics,
  getDesktopDiagnosticsBridge,
  type DesktopAppResourceUsage,
} from "@/lib/resources/desktop-app-resource-usage";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

/**
 * This desktop shell's own process usage, sampled from the Electron
 * diagnostics bridge.
 *
 * ONE module-level sampler behind `useSyncExternalStore`, not a timer per
 * component: the poll is a real IPC round trip, so every surface that shows the
 * number has to share a cadence and a snapshot or they would disagree while
 * both were on screen. The interval starts with the first subscriber and stops
 * with the last, so nothing is sampled while nothing is displaying it.
 *
 * Outside Electron the bridge is absent and the reading is `null` — the shell
 * row simply does not exist in a browser.
 */
const DESKTOP_RESOURCE_SAMPLE_INTERVAL_MS = 1000;
const desktopAppResourceListeners = new Set<() => void>();
let desktopAppResourceSnapshot: DesktopAppResourceUsage | null = null;
let desktopAppResourceStop: (() => void) | null = null;
let desktopAppResourceInFlight = false;
// Identifies the sampler a request belongs to, so a reply that arrives after
// its sampler stopped can be told from one that is still wanted.
let desktopAppResourceGeneration = 0;

/**
 * `enabled` is required and is not a convenience: a subscriber is what STARTS
 * the sampler, and the sampler is a real IPC round trip every second. A surface
 * that mounts for the life of the window and reads this number only under one
 * of its two scopes — the status bar's resource segment — would otherwise poll
 * the shell forever for a value nothing renders. Pass what the surface actually
 * needs, not whether it might.
 *
 * A disabled call reads `null` rather than the last sample, so a caller cannot
 * quietly render a figure that stopped being refreshed.
 */
export function useDesktopAppResourceUsage(
  enabled: boolean,
): DesktopAppResourceUsage | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled ? subscribeDesktopAppResourceUsage(listener) : () => undefined,
    [enabled],
  );
  const getSnapshot = useCallback(
    () => (enabled ? getDesktopAppResourceSnapshot() : null),
    [enabled],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function subscribeDesktopAppResourceUsage(
  listener: () => void,
): () => void {
  // Electron installs the bridge before mounting React. A browser has no
  // desktop row and would otherwise run a timer that can only return null.
  if (getDesktopDiagnosticsBridge() === null) return () => undefined;
  desktopAppResourceListeners.add(listener);
  if (desktopAppResourceListeners.size === 1) {
    sampleDesktopAppResourceUsage();
    desktopAppResourceStop = startVisibleInterval({
      tick: sampleDesktopAppResourceUsage,
      intervalMs: DESKTOP_RESOURCE_SAMPLE_INTERVAL_MS,
      fireOnShow: true,
    });
  }
  return () => {
    desktopAppResourceListeners.delete(listener);
    if (
      desktopAppResourceListeners.size === 0 &&
      desktopAppResourceStop !== null
    ) {
      desktopAppResourceStop();
      desktopAppResourceStop = null;
      // The snapshot dies with the sampler, and that is the same promise the
      // `enabled` gate above makes: a reading nothing is refreshing is not a
      // reading. Kept, it would be handed to the NEXT subscriber synchronously
      // on mount - the first sample is an IPC round trip away - so a strip
      // reopened after an hour would spend that round trip showing an hour-old
      // figure with nothing to mark it stale. Assigned rather than published
      // through `setDesktopAppResourceSnapshot`, because by here there is no
      // one left to notify.
      desktopAppResourceSnapshot = null;
      desktopAppResourceGeneration += 1;
    }
  };
}

export function getDesktopAppResourceSnapshot(): DesktopAppResourceUsage | null {
  return desktopAppResourceSnapshot;
}

function sampleDesktopAppResourceUsage(): void {
  const bridge = getDesktopDiagnosticsBridge();
  if (bridge === null) {
    setDesktopAppResourceSnapshot(null);
    return;
  }
  if (desktopAppResourceInFlight) return;
  desktopAppResourceInFlight = true;
  // A round trip outlives the sampler that started it when the last subscriber
  // leaves mid-flight. Writing the reply then would restore exactly the figure
  // the teardown above cleared, and silently: no listener is left to re-render,
  // so it surfaces only when the NEXT subscriber reads it synchronously on
  // mount - the stale reading the clear exists to prevent.
  const generation = desktopAppResourceGeneration;
  void bridge
    .getMetrics()
    .then(
      (snapshot) => {
        if (generation !== desktopAppResourceGeneration) return;
        setDesktopAppResourceSnapshot(
          desktopAppResourceUsageFromMetrics(snapshot, Date.now()),
        );
      },
      () => {
        if (generation !== desktopAppResourceGeneration) return;
        setDesktopAppResourceSnapshot(null);
      },
    )
    .finally(() => {
      desktopAppResourceInFlight = false;
      // A new subscriber's immediate sample may have been blocked by the
      // previous generation's IPC. Don't leave it waiting for the next tick.
      if (
        generation !== desktopAppResourceGeneration &&
        desktopAppResourceListeners.size > 0
      ) {
        sampleDesktopAppResourceUsage();
      }
    });
}

function setDesktopAppResourceSnapshot(
  next: DesktopAppResourceUsage | null,
): void {
  if (next === desktopAppResourceSnapshot) return;
  desktopAppResourceSnapshot = next;
  for (const listener of Array.from(desktopAppResourceListeners)) {
    listener();
  }
}
