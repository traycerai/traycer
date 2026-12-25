const LISTING_INTERVAL_MS = 30_000;

/**
 * Calls `list` when the window is shown or focused, and every 30 s while it is
 * visible: the only news of a draft that another device saved to the cloud.
 */
export function onCloudDraftListingMoments(list: () => void): () => void {
  let queued = false;
  const whenVisible = (): void => {
    if (document.visibilityState === "visible") list();
  };
  // Showing a window also focuses it.
  const onShown = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      whenVisible();
    });
  };
  const timer = setInterval(whenVisible, LISTING_INTERVAL_MS);
  window.addEventListener("focus", onShown);
  document.addEventListener("visibilitychange", onShown);
  return () => {
    clearInterval(timer);
    window.removeEventListener("focus", onShown);
    document.removeEventListener("visibilitychange", onShown);
  };
}
