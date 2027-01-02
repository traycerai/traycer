import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

/**
 * Uninstall removes local components via the CLI bridge. Remove ends account
 * membership without changing the machine, and remove-for-good ends its id too.
 */
export type HostRemovalKind = "uninstall" | "remove" | "remove-for-good";

const NONE: readonly HostRemovalKind[] = [];
const UNINSTALL: readonly HostRemovalKind[] = ["uninstall"];
const FROM_ACCOUNT: readonly HostRemovalKind[] = ["remove", "remove-for-good"];

/**
 * The removals a host offers, even offline. Sandboxes have their own destroy
 * action.
 */
export function hostRemovalKinds(
  host: HostScopeOption | null,
  localBridgeAvailable: boolean,
): readonly HostRemovalKind[] {
  if (host === null || host.sandbox !== null) return NONE;
  if (host.isLocalMachine) return localBridgeAvailable ? UNINSTALL : NONE;
  // Registered only: a directory-only host has no membership to end.
  return host.registered && !isTeamOwnedHost(host) ? FROM_ACCOUNT : NONE;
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
