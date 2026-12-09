import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  useSelectionAuthorityStore,
  type SelectionAuthorityStoreState,
} from "@/stores/host/selection-authority-store";

/**
 * Whether Traycer cloud serves and a computer-only call aimed at `hostId`
 * cannot be taken, so the control that sends it is shown disabled. It agrees
 * with dispatch, which refuses a computer's work aimed at the cloud or at no
 * host, and sends it to any other named host:
 *
 * - the cloud itself, or no host, or a host the app has no lease for (no row
 *   to send it to);
 * - a host whose lease is `dead`;
 * - a host the authority watches (`returnWatchHostIds`) that is not `ready`.
 *   Its watch holds a session, so short of `ready` it is not answering.
 *
 * A host it does not watch (a sandbox, another member's team computer, this
 * machine's own host) reads `connecting` while it is up and no surface holds
 * a session to it, and a send dials it: it is left enabled unless `dead`.
 */
export function poolComputerUnavailable(
  state: Pick<
    SelectionAuthorityStoreState,
    "servingPeer" | "leases" | "returnWatchHostIds"
  >,
  hostId: string | null,
): boolean {
  if (state.servingPeer?.kind !== "pool") return false;
  if (hostId === null || hostId === POOL_HOST_ID) return true;
  const lease = state.leases.find((candidate) => candidate.hostId === hostId);
  if (lease === undefined || lease.status === "dead") return true;
  return state.returnWatchHostIds.includes(hostId) && lease.status !== "ready";
}

/** {@link poolComputerUnavailable} as a reactive read. */
export function usePoolComputerUnavailable(hostId: string | null): boolean {
  return useSelectionAuthorityStore((state) =>
    poolComputerUnavailable(state, hostId),
  );
}

/** {@link poolComputerUnavailable} now, for an event handler's last check. */
export function readPoolComputerUnavailable(hostId: string | null): boolean {
  return poolComputerUnavailable(useSelectionAuthorityStore.getState(), hostId);
}
