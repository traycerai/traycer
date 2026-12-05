import type {
  HostLeaseSnapshot,
  SelectionFleetMembership,
} from "./selection-authority-contract";

/**
 * What a selection authority has published about the fleet, as the pin
 * resolver needs it. Passed in so the rule below stays a pure function that
 * a window and the main process judge alike.
 */
export interface SurfacePinFleetView {
  /** `useSelectionAuthorityAttached()` - false before the kernel speaks. */
  readonly authorityAttached: boolean;
  /** `useHostLeases()` - one lease per fleet host, empty before attach. */
  readonly leases: readonly HostLeaseSnapshot[];
  readonly membership?: SelectionFleetMembership | undefined;
}

/**
 * A desktop pin needs a lease in the current account's fleet, even during
 * discovery. The saved pin can outlive that lease. An expected restart keeps
 * the incumbent pinned, and clients without membership retain their existing
 * behavior before the authority first publishes leases.
 */
export function isSurfacePinDeposed(
  pinnedHostId: string,
  fleet: SurfacePinFleetView,
): boolean {
  if (
    fleet.membership === undefined &&
    (!fleet.authorityAttached || fleet.leases.length === 0)
  )
    return false;
  if (
    !fleet.authorityAttached ||
    fleet.membership?.hostIds.includes(pinnedHostId) === false
  )
    return true;
  const lease = fleet.leases.find((lease) => lease.hostId === pinnedHostId);
  return lease === undefined || lease.status === "dead";
}
