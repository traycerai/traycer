import { leaseUnavailability } from "@/lib/host/lease-unavailability";
import { OFFLINE_LABEL } from "@/lib/host/lease-unavailability";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostDirectoryEntryNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostStatusCrossHostMessaging } from "@traycer/protocol/host/status/contracts";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";

/** A host's connection as the side strip names it. */
export type HostHealth =
  | "ready"
  | "degraded"
  | "pending"
  | "down"
  | "unknown"
  | "update-required"
  | "network"
  | "offline";

/** The word the side strip says a host's connection in. */
export const HOST_HEALTH_WORD: Readonly<Record<HostHealth, string>> = {
  ready: "Connected",
  degraded: "Connected",
  pending: "Connecting",
  down: "Unavailable",
  "update-required": "Update required",
  offline: "Offline",
  network: OFFLINE_LABEL.network,
  unknown: "No host",
};

/**
 * How long a host's messages with the account's other hosts stay paused before
 * the side strip says so. The host retries on its own, first about half a
 * minute after the pause, so a pause this old has outlasted a retry; one that
 * a wake from sleep, a network change or a deploy began ends well inside it.
 */
const MESSAGES_PAUSED_SHOWN_AFTER_MS = 2 * 60_000;

/**
 * Whether a host's messages with the account's other hosts have been paused
 * for long enough to say so. A pause the host gives no start for counts at
 * once: there is nothing to wait out.
 */
export function useMessagesPausedForLong(
  messaging: HostStatusCrossHostMessaging | null,
): boolean {
  const paused = messaging?.state === "paused";
  const since = paused ? messaging.pausedSince : null;
  const lasted = useDeadlineReached(
    since === null ? null : since + MESSAGES_PAUSED_SHOWN_AFTER_MS,
  );
  return paused && (since === null || lasted);
}

function olderComputerHealth(
  entry: HostDirectoryEntry | null,
  lease: HostLeaseSnapshot | null,
): HostHealth | null {
  if (
    entry === null ||
    !isRemoteHostDirectoryEntry(entry) ||
    entry.sandbox !== null ||
    !hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION)
  )
    return null;
  return entry.remoteStatus.connectivity === "offline" ||
    lease?.dead?.reason === "offline"
    ? "offline"
    : "update-required";
}

export function hostHealthOf(
  lease: HostLeaseSnapshot | null,
  entry: HostDirectoryEntry | null,
  messagesPausedForLong: boolean,
): HostHealth {
  const dead = lease?.dead;
  if (leaseUnavailability(dead, entry) === "network") return "network";
  const reason = dead?.reason;
  if (reason === "removed") return "down";
  const older = olderComputerHealth(entry, lease);
  if (older !== null) return older;
  if (reason === "incompatible") return "update-required";
  if (lease === null) return "unknown";
  switch (lease.status) {
    case "ready":
      return messagesPausedForLong ? "degraded" : "ready";
    case "connecting":
    case "degraded":
    case "restarting-expected":
      return "pending";
    case "dead":
      return "down";
  }
}
