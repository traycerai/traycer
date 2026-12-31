import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { FLEET_ACTIVE_POLL_MS } from "@/lib/host/fleet-update/fleet-poll-policy";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import {
  warrantsFastPoll,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";

/**
 * While — and only while — a host reports a genuinely running operation,
 * refresh its `host.status` at the active cadence.
 *
 * Keep the shared 10s baseline. A conditional policy can disable polling
 * between updates, leaving Overview's destructive action without a trusted
 * count once its 30s stale time expires.
 *
 * Add the faster cadence only while an operation is moving. Parked,
 * terminal and qualified views do not warrant it.
 *
 * Invalidating the shared key (rather than holding a private fast query) is
 * deliberate: one key, one answer, and the acceleration benefits every surface
 * reading that host identically.
 *
 * Active observations go stale in about five seconds. Share acceleration
 * across surfaces to avoid showing live downloads as stale between 10s polls.
 */
interface AcceleratorEntry {
  count: number;
  readonly stop: () => void;
}

/**
 * One timer per (query client, host) — NOT per mounted consumer.
 *
 * Settings can overlay the landing page. Independent timers would multiply
 * the number of reads for one download.
 *
 * Ref-counted rather than last-one-wins: consumers mount and unmount
 * independently, so the timer must survive any one of them leaving and stop
 * only when the last does.
 *
 * Keyed by the query client FIRST, so a second client (a test, a re-provided
 * provider) never adopts a timer holding a closure over a different client's
 * cache. A `WeakMap` means a discarded client's bucket is collectable rather
 * than a leak keyed by an object nobody holds anymore.
 */
const acceleratorsByClient = new WeakMap<
  QueryClient,
  Map<string, AcceleratorEntry>
>();

function acquireAccelerator(
  queryClient: QueryClient,
  hostId: string,
): () => void {
  let byHost = acceleratorsByClient.get(queryClient);
  if (byHost === undefined) {
    byHost = new Map<string, AcceleratorEntry>();
    acceleratorsByClient.set(queryClient, byHost);
  }
  const hosts = byHost;
  const existing = hosts.get(hostId);
  if (existing !== undefined) {
    existing.count += 1;
  } else {
    hosts.set(hostId, {
      count: 1,
      stop: startVisibleInterval({
        tick: () => {
          // Default cancellation can starve reads slower than the tick.
          // Coalesce invalidations while the in-flight request finishes.
          void queryClient.invalidateQueries(
            { queryKey: hostQueryKeys.methodScope(hostId, "host.status") },
            { cancelRefetch: false },
          );
        },
        intervalMs: FLEET_ACTIVE_POLL_MS,
        fireOnShow: true,
      }),
    });
  }
  let released = false;
  return () => {
    // Idempotent: React can invoke a cleanup more than once (StrictMode's
    // mount/unmount/remount), and a second decrement would retire a timer other
    // consumers are still relying on.
    if (released) return;
    released = true;
    const entry = hosts.get(hostId);
    if (entry === undefined) return;
    entry.count -= 1;
    if (entry.count > 0) return;
    entry.stop();
    hosts.delete(hostId);
  };
}

export function useActiveUpdatePollAccelerator(input: {
  readonly hostId: string | null;
  readonly view: FleetUpdateView;
}): void {
  const queryClient = useQueryClient();
  const { hostId } = input;
  const fast = warrantsFastPoll(input.view);
  useEffect(() => {
    if (hostId === null || !fast) return;
    return acquireAccelerator(queryClient, hostId);
  }, [hostId, fast, queryClient]);
}

/** Test-only: how many consumers currently hold this host's accelerator. */
export function activeUpdateAcceleratorCountForTest(
  queryClient: QueryClient,
  hostId: string,
): number {
  return acceleratorsByClient.get(queryClient)?.get(hostId)?.count ?? 0;
}
