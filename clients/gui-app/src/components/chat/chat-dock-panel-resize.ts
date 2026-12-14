/**
 * Cancel callback for the single attached-panel resize drag currently in
 * flight, if any. Read by the chip and slot Escape handlers instead of a
 * global keydown listener so no global listener ever swallows Escape from a
 * modal dialog or leaves a stale capture after pointer loss.
 */
let activeDockPanelResizeCancel: (() => void) | null = null;

/**
 * Registers the resize drag now in flight. The returned cleanup clears the
 * registration only while it is still this drag's.
 */
export function registerDockPanelResize(cancel: () => void): () => void {
  activeDockPanelResizeCancel = cancel;
  return () => {
    if (activeDockPanelResizeCancel === cancel) {
      activeDockPanelResizeCancel = null;
    }
  };
}

/**
 * Cancels an active attached-panel resize drag, restoring the saved size
 * without writing to storage. Returns true when a drag was active so the
 * caller's Escape handler leaves the panel open.
 */
export function cancelActiveDockPanelResize(): boolean {
  const cancel = activeDockPanelResizeCancel;
  if (cancel === null) return false;
  cancel();
  return true;
}
