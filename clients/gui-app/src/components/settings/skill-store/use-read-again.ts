import { useEffect, useEffectEvent, useRef } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * Each provider that is on is asked by itself, and each answer brings the whole
 * list of providers along: sixteen take a computer a second of processor time,
 * and a megabyte on the way.
 */
export const READ_AGAIN_MS = 60_000;

/** A window that comes back into view gains focus too, which is one return. */
const ONE_RETURN_MS = 1_000;

/**
 * Reads all of `reads` again and again while what they show is on screen, and at
 * once when the person comes back to the window: skills are put into folders
 * outside the app, and nothing tells of it. One round at a time, and none beside
 * a read that is under way for another reason. It rests while the computer isn't
 * ready.
 */
export function useReadAgain(
  client: HostClient<HostRpcRegistry> | null,
  reads: readonly HostQueryResult<unknown>[],
): void {
  const { hostId, isReady } = useReactiveHostReadiness(client);
  // Looked at here, or no change of it would draw the page anew.
  const isReading = reads.some(({ isFetching }) => isFetching);
  const isOwed = useRef(false);
  const lastReturn = useRef(0);
  const readAgain = useEffectEvent(() => {
    if (isReading) return;
    for (const { refetch } of reads) void refetch({ cancelRefetch: false });
  });
  const readOnReturn = useEffectEvent(() => {
    const now = Date.now();
    if (now - lastReturn.current < ONE_RETURN_MS) return;
    lastReturn.current = now;
    // What is under way may have looked before what the person did elsewhere.
    // So a return during each round has the next follow without a pause, which
    // is meant: whoever comes back sees what they did.
    if (isReading) isOwed.current = true;
    else readAgain();
  });
  useEffect(() => {
    if (isReading || !isOwed.current) return;
    isOwed.current = false;
    // Hidden again by now, the next return reads.
    if (isDocumentVisible()) readAgain();
  }, [isReading]);
  useEffect(() => {
    if (!isReady) return;
    const stopRounds = startVisibleInterval({
      tick: () => readAgain(),
      intervalMs: READ_AGAIN_MS,
      // Told apart from a round, below.
      fireOnShow: false,
    });
    const onReturn = () => {
      if (isDocumentVisible()) readOnReturn();
    };
    const stopWatching = subscribeDocumentVisibility(onReturn);
    // A window beside a terminal stays in view, so its focus alone tells of a
    // return. The window's own event: TanStack's never comes in the desktop app.
    window.addEventListener("focus", onReturn);
    return () => {
      stopRounds();
      stopWatching();
      window.removeEventListener("focus", onReturn);
      isOwed.current = false;
    };
  }, [hostId, isReady]);
}
