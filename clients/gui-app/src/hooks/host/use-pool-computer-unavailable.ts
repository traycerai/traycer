import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
  type SelectionAuthorityStoreState,
} from "@/stores/host/selection-authority-store";

/**
 * Whether dispatch cannot give a computer's work to `hostId`. It refuses work
 * aimed at the cloud or at no host, and sends it to any other named host, so
 * this is:
 *
 * - the cloud itself, or no host, or a host the app has no lease for (no row
 *   to send it to);
 * - a host whose lease is `dead`;
 * - a host whose lease is live evidence and is not `ready`: a host the
 *   authority watches (`returnWatchHostIds`), whose watch holds a session, or
 *   this machine's own host, which its own transport holds. Short of `ready`,
 *   either is not answering. This machine's host id is read only here
 *   (`readLocalHostId`), the one case that needs it. The renderer's directory
 *   reads it from the same pid metadata the authority's fleet is built from.
 *
 * A host whose lease nothing holds live (a sandbox, another member's team
 * computer) reads `connecting` while it is up and no surface holds a session
 * to it, and a send dials it: it is left enabled unless `dead`.
 */
export function dispatchRefusesHost(
  state: Pick<SelectionAuthorityStoreState, "leases" | "returnWatchHostIds">,
  hostId: string | null,
  readLocalHostId: () => string | null,
): boolean {
  if (hostId === null || hostId === POOL_HOST_ID) return true;
  const lease = state.leases.find((candidate) => candidate.hostId === hostId);
  if (lease === undefined || lease.status === "dead") return true;
  if (lease.status === "ready") return false;
  return (
    state.returnWatchHostIds.includes(hostId) || hostId === readLocalHostId()
  );
}

/**
 * Whether Traycer cloud serves and a computer-only call aimed at `hostId`
 * cannot be taken ({@link dispatchRefusesHost}), so the control that sends it
 * is shown disabled.
 */
export function poolComputerUnavailable(
  state: Pick<
    SelectionAuthorityStoreState,
    "servingPeer" | "leases" | "returnWatchHostIds"
  >,
  hostId: string | null,
  readLocalHostId: () => string | null,
): boolean {
  return (
    state.servingPeer?.kind === "pool" &&
    dispatchRefusesHost(state, hostId, readLocalHostId)
  );
}

/**
 * Whether a new bot has no host to go to: none resolved, or dispatch refuses
 * the one that did. The serving computer is taken on the app's word, through
 * a reconnect or a busy moment.
 */
export function useNewBotHostUnavailable(hostId: string | null): boolean {
  const localHostId = useReactiveLocalHostId();
  return useSelectionAuthorityStore(
    (state) =>
      state.servingPeer !== null &&
      (hostId === null || servingComputerHostIdOf(state) !== hostId) &&
      dispatchRefusesHost(state, hostId, () => localHostId),
  );
}

/** {@link poolComputerUnavailable} as a reactive read. */
export function usePoolComputerUnavailable(hostId: string | null): boolean {
  // Reactive, so a verdict drawn before the directory knew this machine's
  // host is redrawn when it learns it, not at the next authority publish.
  const localHostId = useReactiveLocalHostId();
  return useSelectionAuthorityStore((state) =>
    poolComputerUnavailable(state, hostId, () => localHostId),
  );
}

/** {@link poolComputerUnavailable} now, for an event handler's last check. */
export function readPoolComputerUnavailable(hostId: string | null): boolean {
  return poolComputerUnavailable(
    useSelectionAuthorityStore.getState(),
    hostId,
    readLocalHostIdSnapshot,
  );
}
