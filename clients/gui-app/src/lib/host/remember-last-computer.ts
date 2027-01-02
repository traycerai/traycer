import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { writeLastComputer } from "@traycer-clients/shared/host-client/last-computer";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { servingPeerHostIdOf } from "@/lib/host/serving-decision";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * Keeps which of the person's own computers serves the website, for the next
 * page's early connection. Never a sandbox: dialing one wakes it, which costs.
 */
export function rememberLastComputer(): () => void {
  return useSelectionAuthorityStore.subscribe((state, before) => {
    if (state.servingPeer === before.servingPeer) return;
    const hostId = servingPeerHostIdOf(state.servingPeer);
    const userId = useAuthStore.getState().contextMetadata?.userId;
    const entry = hostId === null ? null : readHostDirectoryEntry(hostId);
    if (
      userId === undefined ||
      entry === null ||
      !isRemoteHostDirectoryEntry(entry) ||
      entry.sandbox !== null
    )
      return;
    try {
      writeLastComputer(userId, entry.hostId);
    } catch (error) {
      // A full store: the next page connects as late as it always has.
      appLogger.warn("[host] could not keep the last computer", {
        error: describeLogErrorSummary(error),
      });
    }
  });
}
