import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ScrollRestorationAdapter } from "@/hooks/scroll/scroll-restoration-adapter";
import { isEpicCanvasTileInstanceLive } from "@/stores/epics/canvas/tile-instance-liveness";
import {
  clearReadingPositionTombstones,
  readReadingPosition,
  readingPositionIdentityForTileInstance,
  registerReadingPositionCapture,
  saveReadingPosition,
  subscribeReadingPosition,
  type ReadingPositionIdentity,
} from "@/lib/reading-position";
import { isTileScrollAnchor } from "@/hooks/scroll/scroll-anchor-types";

/** Frames to keep retrying a restore while content is still laying out. */
const MAX_RESTORE_FRAMES = 8;

/**
 * Preserve and restore a tile's scroll position across keep-alive hiding and a
 * full unmount/remount within the session.
 *
 * Capture is CONTINUOUS, not on-hide. The browser zeroes `scrollTop` the moment
 * a container goes `display:none`, and that happens in the same commit as the
 * `visible -> false` prop change - before any layout effect runs. So the
 * adapter reads from a ref it keeps fresh on every scroll; this hook only
 * decides WHEN to copy that ref into the session store (on hide and on unmount)
 * and WHEN to apply it back (on show, and once async content is ready).
 *
 * `visible` is `paneVisible && tabSelected`. `contentReady` gates the
 * remount/async path so restore waits until the surface actually has content to
 * scroll (messages loaded, diff fetched, file read).
 */
export interface UseScrollRestorationResult {
  readonly cancelRetry: () => void;
  readonly commit: () => void;
}

export function useScrollRestoration(
  identityInput: ReadingPositionIdentity | string,
  adapter: ScrollRestorationAdapter,
  visible: boolean,
  contentReady: boolean,
): UseScrollRestorationResult {
  const surfaceKind = adapter.surfaceKind;
  const [identity] = useState<ReadingPositionIdentity>(() =>
    typeof identityInput === "string"
      ? readingPositionIdentityForTileInstance(identityInput)
      : identityInput,
  );
  // Kept fresh in a layout effect (writing a ref during render trips the React
  // Compiler's `react-hooks/refs` rule); adapters are stable so it never churns.
  const adapterRef = useRef(adapter);
  useLayoutEffect(() => {
    adapterRef.current = adapter;
  }, [adapter]);

  const wasVisibleRef = useRef(visible);
  const mountedRef = useRef(false);
  const restoredRef = useRef(false);
  const reconciledExternalRef = useRef(false);
  const pendingFrameRef = useRef<number | null>(null);

  const cancelRetry = useCallback((): void => {
    if (pendingFrameRef.current === null) return;
    cancelAnimationFrame(pendingFrameRef.current);
    pendingFrameRef.current = null;
  }, []);

  const commit = useCallback((): void => {
    const anchor = adapterRef.current.captureAnchor();
    if (anchor !== null) {
      saveReadingPosition(identity, surfaceKind, anchor);
    }
  }, [identity, surfaceKind]);

  // On unmount we save ONLY if the tile is still live (LRU eviction / hide for
  // reopen). A permanent close removes the tile from the canvas first, which
  // synchronously fires the store's anchor sweep (see `store.ts`); guarding the
  // save here is what stops this later cleanup from resurrecting that anchor.
  // Clearing is the sweep's job alone - the hook never clears.
  const commitIfTileLive = useCallback((): void => {
    if (isEpicCanvasTileInstanceLive(identity.viewKey)) commit();
  }, [commit, identity.viewKey]);

  const runRestore = useCallback((): void => {
    if (restoredRef.current || pendingFrameRef.current !== null) return;
    let frame = 0;
    function attempt(): void {
      pendingFrameRef.current = null;
      const anchor = readReadingPosition(
        identity,
        surfaceKind,
        isTileScrollAnchor,
      );
      const result =
        anchor === null ? "gave-up" : adapterRef.current.applyAnchor(anchor);
      const retry = result === "retry" || result === "defend";
      if (retry && frame < MAX_RESTORE_FRAMES) {
        frame += 1;
        pendingFrameRef.current = requestAnimationFrame(attempt);
      } else {
        restoredRef.current = true;
      }
    }
    attempt();
  }, [identity, surfaceKind]);

  useLayoutEffect(() => {
    clearReadingPositionTombstones(identity);
  }, [identity]);

  useLayoutEffect(
    () =>
      registerReadingPositionCapture({
        captureKey: identity.viewKey,
        identity,
        capture: commit,
      }),
    [commit, identity],
  );

  useLayoutEffect(() => {
    const reconcile = (): void => {
      if (reconciledExternalRef.current || !visible || !contentReady) return;
      // A real local scroll populates the adapter's coherent mirror. Never let
      // a late cross-window storage event jump over that newer interaction.
      if (adapterRef.current.captureAnchor() !== null) return;
      reconciledExternalRef.current = true;
      restoredRef.current = false;
      runRestore();
    };
    return subscribeReadingPosition(identity, surfaceKind, reconcile);
  }, [contentReady, identity, runRestore, surfaceKind, visible]);

  useLayoutEffect(() => {
    const firstRun = !mountedRef.current;
    mountedRef.current = true;
    const wasVisible = wasVisibleRef.current;
    wasVisibleRef.current = visible;

    if (!visible) {
      // Became hidden: snapshot the last-known position so a later show or
      // remount can restore it, and re-arm the restore latch.
      if (!firstRun && wasVisible) commit();
      restoredRef.current = false;
      cancelRetry();
      return;
    }
    // Visible. Restore on first mount while visible, on hidden -> visible, or
    // once `contentReady` flips true (this effect re-runs on that dep).
    if (contentReady) runRestore();
  }, [visible, contentReady, commit, runRestore, cancelRetry]);

  // Final snapshot on unmount (LRU eviction): the DOM node still exists during
  // layout-effect cleanup and the adapter reads its live ref, so the position
  // survives even though nothing transitioned to hidden first.
  useLayoutEffect(() => {
    return () => {
      commitIfTileLive();
      cancelRetry();
    };
  }, [commitIfTileLive, cancelRetry]);

  // Hidden bundle settlements and lifecycle snapshots must not consume a restore.
  const commitScroll = useCallback(() => {
    commit();
    cancelRetry();
    restoredRef.current = wasVisibleRef.current;
  }, [cancelRetry, commit]);

  return { cancelRetry, commit: commitScroll };
}
