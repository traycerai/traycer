export interface AppActivateDeps {
  /** Focuses the most recently used window; false when there is none. */
  readonly focusMru: () => boolean;
  /** An authorized exit is under way and admits no window. */
  readonly isRefusingNewWindows: () => boolean;
  readonly openWindowWithoutLiveWindow: () => void;
}

/**
 * The macOS `activate` event (a Dock click). During an authorized exit the
 * click is ignored: it is an expected result, not a failed window creation.
 */
export function handleAppActivate(deps: AppActivateDeps): void {
  if (deps.focusMru()) return;
  if (deps.isRefusingNewWindows()) return;
  deps.openWindowWithoutLiveWindow();
}
