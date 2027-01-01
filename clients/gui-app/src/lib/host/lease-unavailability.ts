import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { UNNAMED_HOST_LABEL } from "@/lib/host/host-name";

export type OfflineCause = "unreached" | "offline";

export const OFFLINE_LABEL: Record<OfflineCause, string> = {
  unreached: "Unreachable",
  offline: "Offline",
};

/** A relay attachment can outlive a computer falling asleep. The lease
 * establishes that we couldn't reach it, but only the list can say more. */
export function leaseUnavailability(
  lease: HostLeaseSnapshot | null | undefined,
  entry: HostDirectoryEntry | null | undefined,
): OfflineCause | null {
  if (lease?.dead?.reason !== "offline") return null;
  if (
    !entry ||
    entry.hostId !== lease.hostId ||
    !isRemoteHostDirectoryEntry(entry)
  )
    return "offline";
  const status = entry.remoteStatus.connectivity;
  return status === "connectable" || status === "unknown"
    ? "unreached"
    : "offline";
}

export function unreachedMessage(
  label: string | null,
  form: "full" | "short" | "clause",
): string {
  const name =
    !label || label === UNNAMED_HOST_LABEL ? "the host" : `"${label}"`;
  if (form === "clause") return `can't reach ${name} right now`;
  return form === "short"
    ? `Can't reach ${name} right now.`
    : `Can't reach ${name}. It may be asleep, or this network may be blocking the connection.`;
}
