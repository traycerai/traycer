import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

/**
 * Offer at most one action even offline. Uninstall removes local components
 * via the CLI bridge. Remove ends account membership without changing the
 * machine. Sandboxes have their own destroy action.
 */
export type HostRemovalKind = "uninstall" | "remove";

export function hostRemovalKind(
  host: HostScopeOption | null,
  localBridgeAvailable: boolean,
): HostRemovalKind | null {
  if (host === null || host.sandbox !== null) return null;
  if (host.isLocalMachine) return localBridgeAvailable ? "uninstall" : null;
  // Registered only: a directory-only host has no membership to end.
  return host.registered && !isTeamOwnedHost(host) ? "remove" : null;
}

function isTeamOwnedHost(host: HostScopeOption): boolean {
  const entry = host.entry;
  const owner =
    host.item?.owner ??
    (entry !== null && isRemoteHostDirectoryEntry(entry) ? entry.owner : null);
  // Ownership is independent of lifecycle; explicit owners take precedence.
  // The machine kind identifies a team computer when owner details are absent.
  return owner === null ? host.kind === "machine" : owner.kind === "team";
}
