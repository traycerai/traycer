import { cloudDraftChanges } from "./cloud-draft-changes";

const LISTING_INTERVAL_MS = 30_000;

/**
 * Calls `list` when another device changed a draft in the cloud, and when the
 * window is shown or focused. While nothing tells of such a change it is every
 * 30 s. A window that is not visible lists once it is shown.
 */
export function onCloudDraftListingMoments(list: () => void): () => void {
  let queued = false;
  let stopped = false;
  const whenVisible = (): void => {
    if (!stopped && document.visibilityState === "visible") list();
  };
  // Showing a window also focuses it.
  const onShown = (): void => {
    if (queued) return;
    queued = true;
    cloudDraftChanges.reopen();
    queueMicrotask(() => {
      queued = false;
      whenVisible();
    });
  };
  const timer = setInterval(() => {
    if (!cloudDraftChanges.hasSignal()) whenVisible();
  }, LISTING_INTERVAL_MS);
  const unfollow = cloudDraftChanges.follow(whenVisible);
  window.addEventListener("focus", onShown);
  document.addEventListener("visibilitychange", onShown);
  return () => {
    stopped = true;
    clearInterval(timer);
    unfollow();
    window.removeEventListener("focus", onShown);
    document.removeEventListener("visibilitychange", onShown);
  };
}
