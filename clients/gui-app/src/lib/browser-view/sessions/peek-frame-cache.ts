import { useCallback, useEffect, useSyncExternalStore } from "react";
import { compositeKey } from "@/lib/browser-view/tiles/browser-view-keys";

/** What the dormant placeholder paints: the last frame's pixels, nothing else. */
interface BrowserPeekFrame {
  readonly src: string;
}

/**
 * Best-effort last-known frame per tab, outside React state on purpose.
 *
 * The dormant placeholder (`browser-tab-tile.tsx`) greys this
 * out when a tab's host goes unreachable - and by then the peek tile has
 * usually already unmounted, since the parent renders the placeholder instead.
 * A frame kept only in that component's state would be gone; this cache is
 * keyed the same way the screencast session is (host+session+tab+tile
 * instance).
 *
 * The cache survives the viewer unmounting, including a restart after a
 * runtime change. The caller that knows the tab is gone frees it through
 * {@link clearLastBrowserPeekFrame}.
 */
const lastFrameCache = new Map<string, BrowserPeekFrame>();
const frameOwners = new Map<string, Set<object>>();
const generationListeners = new Set<() => void>();
let frameGeneration = 0;

/**
 * Every tile open/close cycle mints a fresh `instanceId`, so keys are never
 * reused and the targeted `clearLastBrowserPeekFrame` cannot reclaim the
 * strays. Insertion-order eviction bounds what the strays can cost.
 */
const LAST_FRAME_CACHE_LIMIT = 20;

function retainLastFrame(key: string, image: BrowserPeekFrame): void {
  lastFrameCache.delete(key);
  lastFrameCache.set(key, image);
  for (const stale of lastFrameCache.keys()) {
    if (lastFrameCache.size <= LAST_FRAME_CACHE_LIMIT) break;
    lastFrameCache.delete(stale);
  }
}

/**
 * The one key builder for a browser peek tile's frame cache / dormant
 * placeholder lookup - host+session+tab+tile-instance. Shared by the tile and
 * by `browser-tab-tile.tsx`'s placeholder/self-close reads, so the shape
 * cannot drift between the write side and any of its readers.
 */
export function browserPeekFrameKey(node: {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly instanceId: string;
}): string {
  return compositeKey(node.hostId, node.sessionId, node.tabId, node.instanceId);
}

export function getLastBrowserPeekFrame(key: string): BrowserPeekFrame | null {
  return lastFrameCache.get(key) ?? null;
}

export function clearLastBrowserPeekFrame(key: string): void {
  lastFrameCache.delete(key);
}

export function clearAllBrowserPeekFrames(): void {
  frameGeneration += 1;
  lastFrameCache.clear();
  frameOwners.clear();
  for (const listener of generationListeners) listener();
}

function subscribeFrameGeneration(listener: () => void): () => void {
  generationListeners.add(listener);
  return () => {
    generationListeners.delete(listener);
  };
}

function readFrameGeneration(): number {
  return frameGeneration;
}

export function useBrowserPeekFrameGeneration(): number {
  return useSyncExternalStore(
    subscribeFrameGeneration,
    readFrameGeneration,
    readFrameGeneration,
  );
}

export function isBrowserPeekFrameGenerationCurrent(
  generation: number,
): boolean {
  return frameGeneration === generation;
}

/** The tab tile outlives its peek viewer, including dormant/native transitions. */
export function useBrowserPeekFrameOwner(
  key: string,
  generation: number,
): void {
  useEffect(() => {
    const owners = frameOwners.get(key) ?? new Set<object>();
    const owner = {};
    owners.add(owner);
    frameOwners.set(key, owners);
    return () => {
      owners.delete(owner);
      queueMicrotask(() => {
        if (frameOwners.get(key) !== owners || owners.size !== 0) return;
        frameOwners.delete(key);
        lastFrameCache.delete(key);
      });
    };
  }, [key, generation]);
}

export function useRetainLastBrowserPeekFrame(
  key: string,
  image: BrowserPeekFrame | null,
  generation: number,
): void {
  useEffect(() => {
    if (image !== null && isBrowserPeekFrameGenerationCurrent(generation))
      retainLastFrame(key, image);
  }, [key, image, generation]);
}

/** Never notifies: this cache is read at mount, not subscribed to. */
function subscribeToNothing(): () => void {
  return () => {};
}

/**
 * The dormant placeholder's read of the cache.
 *
 * `useSyncExternalStore` rather than a render-phase `useState` initializer
 * because the write can land BETWEEN this component's render and its commit:
 * React runs destroys before creates, and the video plane writes its dormant
 * snapshot from the peek tile's teardown (`captureDormantSnapshot`) in the very
 * commit that mounts this placeholder. A render-phase read misses that frame;
 * the post-commit snapshot re-check does not. The stored value is a stable
 * object identity, so the re-check settles after one extra render at most.
 */
export function useLastBrowserPeekFrame(key: string): BrowserPeekFrame | null {
  const read = useCallback(() => getLastBrowserPeekFrame(key), [key]);
  return useSyncExternalStore(subscribeToNothing, read, read);
}

const VIDEO_SNAPSHOT_JPEG_QUALITY = 0.7;
const VIDEO_SNAPSHOT_MAX_EDGE_PX = 960;

/**
 * Draws a `<video>` element's currently decoded frame into the same cache the
 * JPEG pump writes, under the same key - so the dormant placeholder still has
 * something to show when a tab's last live pixels arrived over WebRTC.
 *
 * Called from the video plane's teardown (`use-screencast-session.ts`'s
 * `captureDormantSnapshot` option), while the element still has its last frame
 * and before `srcObject` is cleared.
 *
 * Both guards live here, not at the call site, so a test can pin them directly:
 * - `wasActivePlane` - only write when the video plane was actually painting;
 *   otherwise an ordinary fallback-to-JPEG teardown would overwrite a fresher
 *   JPEG frame with stale/blank video pixels.
 * - `videoWidth`/`videoHeight` - an element with no decoded frame reports 0x0.
 *
 * Same-origin media (the host's own peer connection) never taints the canvas.
 */
export function snapshotVideoFrameIntoPeekCache(
  key: string,
  video: HTMLVideoElement,
  wasActivePlane: boolean,
): void {
  if (!wasActivePlane) return;
  if (video.videoWidth <= 0 || video.videoHeight <= 0) return;
  // The placeholder renders this at opacity-30/grayscale/object-contain, so
  // native resolution buys nothing and costs a ~16MiB RGBA buffer plus a
  // synchronous `toDataURL` on the main thread during unmount.
  const logicalWidth = Number(video.dataset.viewportWidth);
  const logicalHeight = Number(video.dataset.viewportHeight);
  const aspect =
    logicalWidth > 0 && logicalHeight > 0
      ? logicalWidth / logicalHeight
      : video.videoWidth / video.videoHeight;
  const cropWidth = Math.min(video.videoWidth, video.videoHeight * aspect);
  const cropHeight = Math.min(video.videoHeight, video.videoWidth / aspect);
  const scale = Math.min(
    1,
    VIDEO_SNAPSHOT_MAX_EDGE_PX / Math.max(cropWidth, cropHeight),
  );
  const canvas = document.createElement("canvas");
  // Clamped: an extreme aspect ratio can round a scaled axis to 0, and
  // `toDataURL` on a zero-dimension canvas throws inside this unmount path.
  canvas.width = Math.max(1, Math.round(cropWidth * scale));
  canvas.height = Math.max(1, Math.round(cropHeight * scale));
  const context = canvas.getContext("2d");
  if (context === null) return;
  context.drawImage(
    video,
    0,
    0,
    cropWidth,
    cropHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  retainLastFrame(key, {
    src: canvas.toDataURL("image/jpeg", VIDEO_SNAPSHOT_JPEG_QUALITY),
  });
}
