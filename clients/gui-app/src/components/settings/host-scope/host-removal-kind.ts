import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

/**
 * Whichever removal verb a computer actually has.
 *
 * They are not two versions of one action. `uninstall` removes components from
 * THIS computer over the CLI bridge; `remove` ends a host's membership of the
 * account and changes nothing on its machine. A computer is offered one, so
 * two destructive verbs never stand side by side with a difference that only
 * shows afterwards. Each uses its own authority, even while the host is
 * offline. A sandbox is destroyed by its own menu item, not removed.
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
