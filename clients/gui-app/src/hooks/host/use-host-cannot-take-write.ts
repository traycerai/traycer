import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  useSelectionAuthorityStore,
  type SelectionAuthorityStoreState,
} from "@/stores/host/selection-authority-store";

/**
 * Whether a computer-only write sent to `hostId` cannot be taken now, so the
 * send would be refused unreceived after its retries and the person's change
 * rolled back. A control that sends it is shown disabled instead.
 *
 * Whoever serves the app. On Traycer cloud, any host that is not ready: the
 * cloud cannot dial a computer, and the cloud itself takes none of these. On a
 * computer, a host whose lease is dead: another computer this app has not
 * dialed yet reads `connecting`, and a send dials it, so only a computer known
 * to be down is refused. A host the fleet holds no lease for (a
 * collaborator's) is left as it is.
 */
function hostCannotTakeWrite(
  state: Pick<SelectionAuthorityStoreState, "servingPeer" | "leases">,
  hostId: string | null,
): boolean {
  const lease = state.leases.find((candidate) => candidate.hostId === hostId);
  if (state.servingPeer?.kind === "pool") {
    return hostId === POOL_HOST_ID || lease?.status !== "ready";
  }
  return lease?.status === "dead";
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
