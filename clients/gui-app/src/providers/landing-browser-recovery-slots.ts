// A route can lead to an indeterminate device that never sends inventory.
// The bridge caps concurrent streams to leave room for visible surfaces, and
// rotates stuck devices so none starves. A rotated device keeps its tombstones.
// The drain retries refused closes separately because a lone device never
// rotates.

/**
 * Allow a cold relay dial and host startup. Each device's first ready
 * inventory in a cohort can renew the shared deadline once for closes.
 */
export const LANDING_BROWSER_RECOVERY_ATTEMPT_MS = 30_000;

/**
 * Rank by yield order. The timer decides when to yield. Reading the clock
 * during render could change the selection and churn streams on a rerender.
 */
export type LandingBrowserRecoveryQueue = ReadonlyMap<string, number>;

/**
 * The bridge supplies unique routed hosts in oldest tombstone order.
 * Hosts that never yielded go first, then those that yielded longest
 * ago. Stable sorting preserves the supplied order on ties.
 */
export function selectLandingBrowserRecoveryHostIds(args: {
  readonly candidateHostIds: readonly string[];
  readonly queue: LandingBrowserRecoveryQueue;
  readonly cap: number;
}): readonly string[] {
  const ordered = [...args.candidateHostIds].sort((left, right) => {
    const leftYield = args.queue.get(left);
    const rightYield = args.queue.get(right);
    if (leftYield === undefined && rightYield === undefined) return 0;
    if (leftYield === undefined) return -1;
    if (rightYield === undefined) return 1;
    return leftYield - rightYield;
  });
  return ordered.slice(0, args.cap);
}

/**
 * Move yielding hosts to the back in order. Prune departed hosts to bound
 * memory and give them a fresh attempt if they return after losing a route
 * or draining their tombstones.
 */
export function yieldLandingBrowserRecoveryHosts(args: {
  readonly queue: LandingBrowserRecoveryQueue;
  readonly candidateHostIds: readonly string[];
  readonly yieldingHostIds: readonly string[];
}): LandingBrowserRecoveryQueue {
  const candidates = new Set(args.candidateHostIds);
  const next = new Map<string, number>();
  let nextOrder = 0;
  for (const [hostId, order] of args.queue) {
    if (!candidates.has(hostId)) continue;
    next.set(hostId, order);
    nextOrder = Math.max(nextOrder, order + 1);
  }
  for (const hostId of args.yieldingHostIds) {
    if (!candidates.has(hostId)) continue;
    next.set(hostId, nextOrder);
    nextOrder += 1;
  }
  return next;
}

export function landingBrowserRecoveryQueuesEqual(
  left: LandingBrowserRecoveryQueue,
  right: LandingBrowserRecoveryQueue,
): boolean {
  if (left.size !== right.size) return false;
  for (const [hostId, order] of left) {
    if (right.get(hostId) !== order) return false;
  }
  return true;
}
