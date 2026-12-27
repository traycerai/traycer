import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isTeamComputer,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";

// The local process can appear before its registry owner. Use the person's
// pool feed until the directory confirms a personal computer.
export function canServePersonalNotifications(
  entry: HostDirectoryEntry | null | undefined,
): boolean {
  return (
    readProcessHostRpcTierPlan().pool === null ||
    (entry?.owner?.kind === "user" && !isTeamComputer(entry))
  );
}
