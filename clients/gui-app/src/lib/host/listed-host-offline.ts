import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/** A ready session supersedes both stale directory and lease evidence. */
export function listedHostOffline(
  entry: HostDirectoryEntry | null,
  lease: HostLeaseSnapshot | null,
  ready: boolean,
): boolean {
  if (entry === null || ready || lease?.status === "restarting-expected")
    return false;
  return (
    (lease?.status === "dead" && lease.dead.reason === "offline") ||
    hostUnavailability(entry) === "offline"
  );
}

/** Live snapshot for non-render readers, including after a recovery dial. */
export function readListedHostOffline(
  entry: HostDirectoryEntry | null,
): boolean {
  if (entry === null) return false;
  const lease = useSelectionAuthorityStore
    .getState()
    .leases.find((item) => item.hostId === entry.hostId);
  return listedHostOffline(
    entry,
    lease ?? null,
    hasReadyRemoteSession(entry.hostId),
  );
}
