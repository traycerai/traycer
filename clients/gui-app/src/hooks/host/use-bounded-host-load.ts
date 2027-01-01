import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { leaseUnavailability } from "@/lib/host/lease-unavailability";
import { useMemo } from "react";
import type { HostLeaseDeadState } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";

/**
 * What a surface waiting on host data should show. TOTAL by construction:
 * there is no arm that means "keep spinning indefinitely", which is the whole
 * point (`enabled:false` leaves `isPending` true, `data`
 * undefined and `error` null forever, a shape every caller reads as "still
 * loading" because it is indistinguishable from one).
 */
export type BoundedHostLoad =
  /** Nothing is pending - the caller has content to render. */
  | { readonly kind: "ready" }
  /** The host is up; its data is in flight. Within budget. */
  | { readonly kind: "loading"; readonly hostLabel: string | null }
  /** The host is not up YET (or the authority hasn't spoken). Within budget. */
  | { readonly kind: "connecting"; readonly hostLabel: string | null }
  /** The lease says dead. Terminal IMMEDIATELY - no waiting out the budget. */
  | {
      readonly kind: "dead";
      readonly dead: HostLeaseDeadState;
      readonly unreached?: boolean;
      readonly hostLabel: string | null;
    }
  /** The budget elapsed with no data and no verdict. Terminal, retryable. */
  | { readonly kind: "timed-out"; readonly hostLabel: string | null };

const READY: BoundedHostLoad = { kind: "ready" };

export interface UseBoundedHostLoadArgs {
  readonly hostId: string;
  /**
   * The label to name the host by, supplied by the CALLER rather than
   * re-resolved here. Every caller already renders a host name from
   * `useHostReachability`, and a second resolution is how one surface ends up
   * describing one host two ways.
   *
   * `null` when the directory has not resolved a label yet, in which case the
   * copy says "the host" rather than printing a raw id at a person. Callers
   * on a `HostReachability` should pass `resolvedHostLabel(reachability)`,
   * which encodes that rule once.
   */
  readonly hostLabel: string | null;
  /** True while the surface still has nothing to show. */
  readonly pending: boolean;
}

/**
 * Queries, streams and chat handles share one pending message because the
 * person waiting needs to know which host hasn't answered. A dead lease
 * gives an immediate answer without waiting for the 15s timeout.
 *
 * The deadline is keyed on the host alone, NOT on the lease status: keying it
 * on status would re-arm the budget on every connecting→degraded→connecting
 * flap, and a flapping host is exactly the case that must still terminate.
 */
export function useBoundedHostLoad(
  args: UseBoundedHostLoadArgs,
): BoundedHostLoad {
  const { hostId, hostLabel, pending } = args;
  const lease = useHostLease(pending ? hostId : null);
  const entry = useHostDirectoryEntry(
    lease?.dead?.reason === "offline" ? hostId : null,
  );
  const deadlineElapsed = useLoadDeadline(
    pending ? hostId : null,
    TILE_CONTENT_BUDGET_MS,
  );

  return useMemo<BoundedHostLoad>(() => {
    if (!pending) return READY;
    if (lease?.status === "dead")
      return {
        kind: "dead",
        dead: lease.dead,
        hostLabel,
        ...(leaseUnavailability(lease, entry) === "unreached"
          ? { unreached: true }
          : {}),
      };
    if (deadlineElapsed) return { kind: "timed-out", hostLabel };
    // `ready`/`degraded` mean the host itself is up, so "connecting to X"
    // would be false about the machine and would send the reader looking at
    // the wrong thing. Treat a missing lease as connecting and keep the
    // deadline even if the authority never attaches.
    if (
      lease !== null &&
      (lease.status === "ready" || lease.status === "degraded")
    ) {
      return { kind: "loading", hostLabel };
    }
    return { kind: "connecting", hostLabel };
  }, [deadlineElapsed, hostLabel, lease, pending, entry]);
}
