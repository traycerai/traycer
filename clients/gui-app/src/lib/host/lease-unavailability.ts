import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  HostLeaseDeadState,
  HostLeaseSnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";

export type OfflineCause = "network" | "offline";

export const OFFLINE_LABEL: Record<OfflineCause, string> = {
  network: "Unreachable from this network",
  offline: "Offline",
};

export function listedOffline(
  entry: HostDirectoryEntry | null | undefined,
): boolean {
  return (
    !!entry &&
    (!isRemoteHostDirectoryEntry(entry) ||
      entry.remoteStatus.connectivity === "offline")
  );
}

export function leaseUnavailability(
  dead: HostLeaseDeadState | null | undefined,
  entry: HostDirectoryEntry | null | undefined,
): OfflineCause | null {
  if (dead?.reason !== "offline") return null;
  if (dead.relayReached !== false) return "offline";
  if (listedOffline(entry)) return "offline";
  return "network";
}

/** A directory offline report takes precedence over the lease's explanation. */
export function tileLease(
  lease: HostLeaseSnapshot | null,
  entry: HostDirectoryEntry | null,
): HostLeaseSnapshot | null {
  if (
    lease?.status !== "dead" ||
    lease.dead.reason !== "offline" ||
    lease.dead.relayReached !== false ||
    !listedOffline(entry)
  )
    return lease;
  return { ...lease, dead: { reason: "offline" } };
}

export function hostUnavailableText(
  label: string,
  networkBlocked: boolean,
): string {
  return `${hostLabelAtSentenceStart(label)} ${networkBlocked ? "can't be reached from this network" : "is offline"}`;
}
