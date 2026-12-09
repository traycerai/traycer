import { poolComputerUnavailable } from "@/hooks/host/use-pool-computer-unavailable";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import {
  useSelectionAuthorityStore,
  type SelectionAuthorityStoreState,
} from "@/stores/host/selection-authority-store";

/**
 * Whether a computer-only write sent to `hostId` cannot be taken now, so the
 * send would be refused unreceived after its retries and the person's change
 * rolled back. A control that sends it is shown disabled instead.
 *
 * Whoever serves the app. On Traycer cloud, the cloud's one rule
 * ({@link poolComputerUnavailable}). On a computer, only a host whose lease is
 * dead: another computer this app has not dialed yet reads `connecting`, and
 * a send dials it. A host the fleet holds no lease for (a collaborator's) is
 * left as it is.
 */
function hostCannotTakeWrite(
  state: Pick<
    SelectionAuthorityStoreState,
    "servingPeer" | "leases" | "returnWatchHostIds"
  >,
  hostId: string | null,
): boolean {
  if (state.servingPeer?.kind === "pool") {
    return poolComputerUnavailable(state, hostId, readLocalHostIdSnapshot);
  }
  return (
    state.leases.find((candidate) => candidate.hostId === hostId)?.status ===
    "dead"
  );
}

/** {@link hostCannotTakeWrite} as a reactive read. */
export function useHostCannotTakeWrite(hostId: string | null): boolean {
  return useSelectionAuthorityStore((state) =>
    hostCannotTakeWrite(state, hostId),
  );
}

/** {@link hostCannotTakeWrite} now, for a store snapshot that derives it. */
export function readHostCannotTakeWrite(hostId: string | null): boolean {
  return hostCannotTakeWrite(useSelectionAuthorityStore.getState(), hostId);
}
