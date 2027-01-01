import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostReachability } from "@/hooks/agent/use-host-reachability";
import { create } from "zustand";
import type { RemoteDialAttemptOutcome } from "@traycer-clients/shared/host-selection/transport-evidence";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";

export const RELAY_NETWORK_MESSAGE =
  "Can't connect to your computers from this network. Still trying.";

// Every computer shares the same relay endpoint. Neither the direct cloud
// connection nor a local socket says whether this window can reach it.
const useFailedUpgrades = create<number>(() => 0);
const BLOCKED_AFTER = 3;

export function useRelayBlocked(): boolean {
  return useFailedUpgrades((count) => count >= BLOCKED_AFTER);
}

/** Event handlers can outlive the render that opened a menu. */
export function relayBlockedNow(): boolean {
  return useFailedUpgrades.getState() >= BLOCKED_AFTER;
}

export function observeRelayDial(outcome: RemoteDialAttemptOutcome): void {
  // A grant that could not be minted or expired in the queue never tested the link.
  if (outcome === "indeterminate") return;
  useFailedUpgrades.setState((count) =>
    outcome === "before-open" ? Math.min(BLOCKED_AFTER, count + 1) : 0,
  );
}

export function relayIsRoute(entry: HostDirectoryEntry | null): boolean {
  return entry?.kind === "remote" && hostUnavailability(entry) !== "offline";
}

/** Only for display. Routing, return watches and write gates need the real lease. */
export function displayLease(
  lease: HostLeaseSnapshot | null,
  relayBlocked: boolean,
): HostLeaseSnapshot | null {
  return relayBlocked && lease?.dead?.reason === "offline"
    ? { hostId: lease.hostId, status: "connecting", dead: null }
    : lease;
}

/** Chat reads the lease again after reachability, including before the first frame. */
export function useDisplayLease(
  lease: HostLeaseSnapshot | null,
  reachability: HostReachability,
): HostLeaseSnapshot | null {
  const blocked = useRelayBlocked();
  return displayLease(
    lease,
    blocked &&
      reachability.hostKind === "remote" &&
      reachability.status === "reachable",
  );
}
