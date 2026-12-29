import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isTeamComputer,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";

// A personal computer can serve its local feed offline, before the registry
// has named its owner. Only a known team computer needs the pool.
export function canServePersonalNotifications(
  entry: HostDirectoryEntry | null | undefined,
): boolean {
  return (
    readProcessHostRpcTierPlan().pool === null ||
    entry === null ||
    entry === undefined ||
    !isTeamComputer(entry)
  );
}
