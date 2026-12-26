import { create } from "zustand";
import type {
  HostLeaseSnapshot,
  NoPeerPresentation,
  SelectionFleetMembership,
  ServingPeer,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { SelectionKernelSnapshot } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";

/**
 * The renderer bridge is the sole writer of this in-memory projection.
 * The authority can name a computer before the directory has its entry.
 * Read `servingPeer` for the peer serving requests while it connects.
 */
export interface SelectionAuthorityStoreState {
  /** False until this window's kernel has attached (or after it detached). */
  readonly attached: boolean;
  readonly fleetMembership: SelectionFleetMembership | undefined;
  /** This computer's host ID, or null when there is no local host. */
  readonly targetHostId: string | null;
  readonly effectiveHostId: string | null;
  /**
   * The peer that serves the app's account-wide work: the effective computer,
   * or the server pool when no computer can serve (see `ServingPeer`).
   */
  readonly servingPeer: ServingPeer | null;
  readonly noPeerPresentation: NoPeerPresentation | null;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly departedHostIds: readonly string[];
  /**
   * The viewer key under which `ownTargetHostId` and `registeredTargetHostId`
   * were observed, so sign-out or an account switch invalidates them in the
   * same render.
   */
  readonly targetObservationViewerKey: string | null;
  /**
   * The `targetHostId` already observed in this session as this machine's own
   * local computer (`isLocalMachine`), held across list gaps until genuine
   * removal or sign-out.
   */
  readonly ownTargetHostId: string | null;
  /**
   * The `targetHostId` already observed in this session with an account
   * registry row. Once registered, disappearing from settled lists while its
   * lease is dead establishes deregistration or transfer.
   */
  readonly registeredTargetHostId: string | null;
  /**
   * The computers the authority holds a connection to so that one coming
   * back is heard (`SelectionChange.returnWatchHostIds`). Only for these does
   * a lease short of `ready` mean the computer cannot be reached: a phone or
   * browser lease is `ready` only while a session is live, and nothing holds
   * one to a host left out here (a sandbox, another member's team computer,
   * this machine's own host).
   */
  readonly returnWatchHostIds: readonly string[];
  readonly applyKernelSnapshot: (snapshot: SelectionKernelSnapshot) => void;
  readonly noteOwnTargetHost: (
    hostId: string,
    viewerKey: string,
    registered: boolean,
  ) => void;
  readonly clearTargetHostObservations: () => void;
  readonly dropOwnTargetHost: () => void;
  /** Back to detached. The bridge calls this on unmount; tests reuse it. */
  readonly reset: () => void;
}

const DETACHED = {
  attached: false,
  fleetMembership: undefined,
  targetHostId: null,
  effectiveHostId: null,
  servingPeer: null,
  noPeerPresentation: null,
  leases: [] as readonly HostLeaseSnapshot[],
  departedHostIds: [] as readonly string[],
  targetObservationViewerKey: null as string | null,
  ownTargetHostId: null as string | null,
  registeredTargetHostId: null as string | null,
  returnWatchHostIds: [] as readonly string[],
};

function resolveRegisteredTargetHostId(
  hostId: string,
  registered: boolean,
  sameViewer: boolean,
  previousId: string | null,
): string | null {
  if (registered) return hostId;
  return sameViewer ? previousId : null;
}

export const useSelectionAuthorityStore =
  create<SelectionAuthorityStoreState>()((set) => ({
    ...DETACHED,
    applyKernelSnapshot: (snapshot) => {
      set((state) => {
        const sameTarget =
          snapshot.attached &&
          snapshot.targetHostId !== null &&
          state.targetHostId === snapshot.targetHostId;
        return {
          attached: snapshot.attached,
          fleetMembership: snapshot.fleetMembership,
          targetHostId: snapshot.targetHostId,
          effectiveHostId: snapshot.effectiveHostId,
          servingPeer: snapshot.servingPeer,
          noPeerPresentation: snapshot.noPeerPresentation,
          leases: snapshot.leases,
          departedHostIds: snapshot.departedHostIds ?? [],
          targetObservationViewerKey: sameTarget
            ? state.targetObservationViewerKey
            : null,
          ownTargetHostId:
            sameTarget && state.ownTargetHostId === snapshot.targetHostId
              ? state.ownTargetHostId
              : null,
          registeredTargetHostId:
            sameTarget && state.registeredTargetHostId === snapshot.targetHostId
              ? state.registeredTargetHostId
              : null,
          returnWatchHostIds: snapshot.returnWatchHostIds ?? [],
        };
      });
    },
    noteOwnTargetHost: (hostId, viewerKey, registered) => {
      set((state) => {
        if (state.targetHostId !== hostId) return state;
        const sameViewer = state.targetObservationViewerKey === viewerKey;
        const nextOwn = hostId;
        const nextRegistered = resolveRegisteredTargetHostId(
          hostId,
          registered,
          sameViewer,
          state.registeredTargetHostId,
        );
        if (
          sameViewer &&
          state.ownTargetHostId === nextOwn &&
          state.registeredTargetHostId === nextRegistered
        ) {
          return state;
        }
        return {
          targetObservationViewerKey: viewerKey,
          ownTargetHostId: nextOwn,
          registeredTargetHostId: nextRegistered,
        };
      });
    },
    clearTargetHostObservations: () => {
      set((state) =>
        state.targetObservationViewerKey === null &&
        state.ownTargetHostId === null &&
        state.registeredTargetHostId === null
          ? state
          : {
              targetObservationViewerKey: null,
              ownTargetHostId: null,
              registeredTargetHostId: null,
            },
      );
    },
    dropOwnTargetHost: () => {
      set((state) =>
        state.ownTargetHostId === null ? state : { ownTargetHostId: null },
      );
    },
    reset: () => {
      set(DETACHED);
    },
  }));

/**
 * The computer that serves the app, or `null` while Traycer cloud serves or
 * nothing does. This, not the derived `effectiveHostId`, is the app-wide
 * host: the derivation can name a computer that is still connecting while
 * the cloud or another computer serves. In a build with no pool the authority
 * serves from the effective computer, so the two agree there.
 */
export function servingComputerHostIdOf(
  state: Pick<SelectionAuthorityStoreState, "servingPeer">,
): string | null {
  return state.servingPeer?.kind === "computer"
    ? state.servingPeer.hostId
    : null;
}

/**
 * The app-wide host for a caller with no render to hang a hook on.
 *
 * Named and single-homed rather than left as an inline `getState()` at each
 * call site, because the non-React reads of this value are exactly the ones
 * that must stay greppable: they are how event-edge code (a router loader, a
 * guard checking whether the pointer moved mid-route) asks the same question
 * `useEffectiveHostId()` asks in render. `null` means no computer serves -
 * Traycer cloud does, or nothing does - and a caller that needs "is it
 * addressable yet" resolves it through a requester instead.
 */
export function readEffectiveHostIdSnapshot(): string | null {
  return servingComputerHostIdOf(useSelectionAuthorityStore.getState());
}

/** The serving peer for a caller with no render to hang a hook on. */
export function readServingPeerSnapshot(): ServingPeer | null {
  return useSelectionAuthorityStore.getState().servingPeer;
}
