import type { ReusableJpeg } from "./frame-paint";
import {
  LAST_VIEW_LIFETIME_MS,
  type FrameReuse,
} from "@traycer/protocol/host/frame-provenance";
import { NATIVE_CAPTURE_MAX_FRAME_BYTES } from "@traycer/protocol/host/browser/contracts";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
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
const frameListeners = new Set<() => void>();

function notifyFrames(): void {
  for (const listener of frameListeners) listener();
}

function subscribeFrames(listener: () => void): () => void {
  frameListeners.add(listener);
  return () => {
    frameListeners.delete(listener);
  };
}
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
  notifyFrames();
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
  if (lastFrameCache.delete(key)) notifyFrames();
}

export function clearAllBrowserPeekFrames(): void {
  frameGeneration += 1;
  for (const key of permitted.keys()) dropLastView(key);
  lastFrameCache.clear();
  frameOwners.clear();
  notifyFrames();
  for (const listener of [...generationListeners]) listener();
}

export function subscribeFrameGeneration(listener: () => void): () => void {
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
        clearLastBrowserPeekFrame(key);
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

export function useLastBrowserPeekFrame(key: string): BrowserPeekFrame | null {
  const read = useCallback(() => getLastBrowserPeekFrame(key), [key]);
  return useSyncExternalStore(subscribeFrames, read, read);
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

/** Bound viewers never import a picture from the legacy dormant cache. */
export interface LastViewClock {
  readonly wall: number;
  readonly monotonic: number;
}

export function lastViewClock(): LastViewClock {
  return { wall: Date.now(), monotonic: performance.now() };
}

function elapsed(start: LastViewClock): number {
  const wall = Date.now() - start.wall;
  const monotonic = performance.now() - start.monotonic;
  if (
    !Number.isFinite(wall) ||
    !Number.isFinite(monotonic) ||
    wall < 0 ||
    monotonic < 0
  )
    return Infinity;
  return Math.ceil(Math.max(wall, monotonic));
}

interface LastView {
  readonly src: string;
  readonly bytes: number;
  readonly start: LastViewClock;
  readonly reuse: FrameReuse;
  readonly timer: number;
  readonly eviction: AbortController;
}

const permitted = new Map<string, LastView>();
const MAX_RETAINED_BYTES = 32 * 1024 * 1024;
let retainedBytes = 0;
let stopVisibility: (() => void) | null = null;

export function dropLastView(key: string): void {
  const entry = permitted.get(key);
  if (entry === undefined) return;
  permitted.delete(key);
  retainedBytes -= entry.bytes;
  entry.eviction.abort();
  window.clearTimeout(entry.timer);
  URL.revokeObjectURL(entry.src);
  if (permitted.size === 0) {
    stopVisibility?.();
    stopVisibility = null;
  }
  notifyFrames();
}

function remaining(reuse: FrameReuse, start: LastViewClock): number {
  // Never compare clocks across machines. Time since subscribe includes all
  // possible transit and processing time, even after the machine slept.
  return (
    Math.min(LAST_VIEW_LIFETIME_MS - reuse.ageMs, reuse.remainingMs) -
    elapsed(start)
  );
}

export function retainLastView(
  key: string,
  start: LastViewClock,
  { reuse, bytes: jpeg }: ReusableJpeg,
  { width, height }: { width: number; height: number },
): void {
  const lifetime = remaining(reuse, start);
  const bytes = jpeg.byteLength + 4 * width * height;
  dropLastView(key);
  if (
    !isDocumentVisible() ||
    !Number.isFinite(lifetime) ||
    lifetime <= 0 ||
    !Number.isSafeInteger(bytes) ||
    width <= 0 ||
    height <= 0 ||
    bytes > MAX_RETAINED_BYTES ||
    jpeg.byteLength === 0 ||
    jpeg.byteLength > NATIVE_CAPTURE_MAX_FRAME_BYTES
  )
    return;
  for (const stale of permitted.keys()) {
    if (
      permitted.size < LAST_FRAME_CACHE_LIMIT &&
      retainedBytes + bytes <= MAX_RETAINED_BYTES
    )
      break;
    dropLastView(stale);
  }
  const src = URL.createObjectURL(
    new Blob([jpeg.slice().buffer], { type: "image/jpeg" }),
  );
  const timer = window.setTimeout(() => dropLastView(key), lifetime);
  retainedBytes += bytes;
  permitted.set(key, {
    reuse,
    start,
    src,
    bytes,
    timer,
    eviction: new AbortController(),
  });
  stopVisibility ??= subscribeDocumentVisibility(() => {
    if (!isDocumentVisible())
      for (const id of permitted.keys()) dropLastView(id);
  });
  notifyFrames();
}

export function lastViewAgeMs(entry: LastView): number {
  return entry.reuse.ageMs + elapsed(entry.start);
}

export function useLastView(
  key: string,
  proof: FrameReuse | null,
  start: LastViewClock,
): LastView | null {
  const read = useCallback(() => {
    const entry = permitted.get(key);
    if (
      entry === undefined ||
      proof === null ||
      !isDocumentVisible() ||
      !(remaining(proof, start) > 0) ||
      !(remaining(entry.reuse, entry.start) > 0)
    )
      return null;
    const { reuse } = entry;
    if (
      reuse.sessionId !== proof.sessionId ||
      reuse.instanceKey !== proof.instanceKey ||
      reuse.captureEpoch !== proof.captureEpoch ||
      reuse.sequence !== proof.sequence ||
      reuse.navigationGeneration !== proof.navigationGeneration ||
      reuse.permissionGeneration !== proof.permissionGeneration
    )
      return null;
    return entry;
  }, [key, proof, start]);
  const entry = useSyncExternalStore(subscribeFrames, read, read);
  useEffect(() => {
    if (entry === null || proof === null) return;
    const timer = window.setTimeout(
      () => {
        if (permitted.get(key) === entry) dropLastView(key);
      },
      Math.max(0, remaining(proof, start)),
    );
    return () => window.clearTimeout(timer);
  }, [entry, key, proof, start]);
  return entry;
}
