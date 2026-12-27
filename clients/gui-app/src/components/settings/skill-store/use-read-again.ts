import { useEffect, useEffectEvent } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * Each provider that is on is asked by itself, and each answer brings the whole
 * list of providers along: sixteen take a computer a second of processor time,
 * and a megabyte on the way.
 */
export const READ_AGAIN_MS = 60_000;

/**
 * Reads all of `reads` again and again while what they show is on screen, and at
 * once when the window comes back: skills are put into folders outside the app,
 * and nothing tells of it. One round at a time, and none beside a read that is
 * under way for another reason. It rests while the computer isn't ready.
 */
export function useReadAgain(
  client: HostClient<HostRpcRegistry> | null,
  reads: readonly HostQueryResult<unknown>[],
): void {
  const { hostId, isReady } = useReactiveHostReadiness(client);
  // Looked at here, or no change of it would draw the page anew.
  const isReading = reads.some(({ isFetching }) => isFetching);
  const readAgain = useEffectEvent(() => {
    if (isReading) return;
    for (const { refetch } of reads) void refetch({ cancelRefetch: false });
  });
  useEffect(() => {
    if (!isReady) return;
    return startVisibleInterval({
      tick: () => readAgain(),
      intervalMs: READ_AGAIN_MS,
      fireOnShow: true,
    });
  }, [hostId, isReady]);
}
