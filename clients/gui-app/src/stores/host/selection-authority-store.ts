import { create } from "zustand";
import type {
  HostLeaseSnapshot,
  NoPeerPresentation,
  SelectionFleetMembership,
  ServingPeer,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { SelectionKernelSnapshot } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";

/**
 * The window's READ-ONLY projection of the selection authority (D16).
 *
 * The authority owns `preferredHostId` and derives `effectiveHostId` in the
 * desktop main process; this store is where the one renderer-side bridge
 * (`mountSelectionAuthorityBridge`) parks the kernel snapshot so React can
 * read it. It has exactly ONE writer, and it is not a picker: every UI
 * gesture that wants to move the app-wide selection goes UP through
 * `SelectionAuthorityClient.activate(...)` and comes back DOWN through here.
 * Nothing in the tree may `set` it.
 *
 * Deliberately NOT persisted. `preferredHostId` is persisted by the
 * authority, identity-scoped, and `effectiveHostId` is derived - never
 * persisted, by definition. A persisted copy here would
 * be a second answer to "which host is this window on" that outlives the
 * process that computed it.
 *
 * `effectiveHostId` is the value `useEffectiveHostId()` publishes, and it is
 * read from HERE rather than from the bound `HostClient`: the authority can
 * name a host the directory has no row for yet, and the client's answer for
 * that window is `null` - which is the same answer it gives for "no host at
 * all". Two different facts, one value, is exactly the conflation the
 * derivation replaced.
 */
export interface SelectionAuthorityStoreState {
  /** False until this window's kernel has attached (or after it detached). */
  readonly attached: boolean;
  readonly fleetMembership: SelectionFleetMembership | undefined;
  readonly preferredHostId: string | null;
  /** Preferred, or the local host when preferred is null (M5), or null. */
  readonly targetHostId: string | null;
  readonly effectiveHostId: string | null;
  /**
   * The peer that serves the app's account-wide work: the effective computer,
   * or the server pool when no computer can serve (see `ServingPeer`).
   */
  readonly servingPeer: ServingPeer | null;
  readonly noPeerPresentation: NoPeerPresentation | null;
  readonly leases: readonly HostLeaseSnapshot[];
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
  /** Back to detached. The bridge calls this on unmount; tests reuse it. */
  readonly reset: () => void;
}

const DETACHED = {
  attached: false,
  fleetMembership: undefined,
  preferredHostId: null,
  targetHostId: null,
  effectiveHostId: null,
  servingPeer: null,
  noPeerPresentation: null,
  leases: [] as readonly HostLeaseSnapshot[],
  returnWatchHostIds: [] as readonly string[],
};

export const useSelectionAuthorityStore =
  create<SelectionAuthorityStoreState>()((set) => ({
    ...DETACHED,
    applyKernelSnapshot: (snapshot) => {
      set({
        attached: snapshot.attached,
        fleetMembership: snapshot.fleetMembership,
        preferredHostId: snapshot.preferredHostId,
        targetHostId: snapshot.targetHostId,
        effectiveHostId: snapshot.effectiveHostId,
        servingPeer: snapshot.servingPeer,
        noPeerPresentation: snapshot.noPeerPresentation,
        leases: snapshot.leases,
        returnWatchHostIds: snapshot.returnWatchHostIds ?? [],
      });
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
