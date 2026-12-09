import type { BrowserViewNativeTabCapability } from "@traycer-clients/shared/platform/browser-view";

const nativeTabClosedListeners = new WeakMap<
  object,
  (capability: BrowserViewNativeTabCapability) => void
>();

/**
 * Registers a per-manager listener invoked when a native guest finishes
 * closing, after any partition last-tab cookie flush settles.
 */
export function observeNativeTabClosed(
  manager: object,
  listener: (capability: BrowserViewNativeTabCapability) => void,
): () => void {
  nativeTabClosedListeners.set(manager, listener);
  return () => {
    if (nativeTabClosedListeners.get(manager) === listener) {
      nativeTabClosedListeners.delete(manager);
    }
  };
}

/** Notifies any registered close observer for `manager` after flush work settles. */
export function notifyNativeTabClosedObserver(
  manager: object,
  capability: BrowserViewNativeTabCapability,
): void {
  nativeTabClosedListeners.get(manager)?.(capability);
}
