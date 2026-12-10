import {
  normalizeServingPeer,
  servingPeerEquals,
  type SelectionAuthorityClient,
  type SelectionChange,
  type SelectionChangeCause,
  type SelectionRevisioned,
  type SelectionSubscription,
  type ServingPeer,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type {
  SelectionEvidenceKernel,
  SelectionKernelSnapshot,
} from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { toastSelectionSwitched } from "@/lib/host/selection-switch-toast";
import { appLogger } from "@/lib/logger";
import { notifyEffectiveHostChanged } from "@/stores/host/surface-host-selection-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * Read-only host labelling for the switch toast.
 *
 * There used to be a sibling here - `SelectionDirectoryBinding`, a one-method
 * view carrying `selectById`, through which this bridge moved the app-wide
 * selection into the directory's binding. It is gone with the active slot
 * (redesign P4.2): the derivation lands in the authority store and every
 * consumer resolves it through a pinned requester, so there is no second home
 * for "which host is effective" and therefore no write path to keep narrow.
 * Narration needs a name, not a writer - which is now the only kind of
 * directory access this file has.
 */
export interface SelectionHostLabels {
  labelFor(hostId: string): string;
}

export interface SelectionAuthorityBridge {
  dispose(): void;
}

export interface SelectionAuthorityBridgeOptions {
  readonly client: SelectionAuthorityClient;
  /**
   * This window's kernel, ALREADY CONSTRUCTED AND STARTED by the composition
   * root (redesign P1.3). It is no longer built here because the transports
   * must be able to report into it before this bridge mounts: the buffering
   * client drops evidence produced before the attach begins, and the bridge
   * mounts only after `auth.start()` and `directory.start()` have resolved -
   * a window in which the very first dials happen. Owning the kernel one level
   * up also makes the subscribe-time apply below load-bearing rather than
   * decorative; see there.
   */
  readonly kernel: SelectionEvidenceKernel;
  readonly hostLabels: SelectionHostLabels;
}

/**
 * Mounts this window's `SelectionEvidenceKernel` and wires its verdict into
 * the host directory (redesign P1.2).
 *
 * ONE-WAY, and that is the whole design. The authority derives
 * `effectiveHostId` and this bridge publishes it to the selection store,
 * which is where every consumer reads it from. It used to push into
 * `HostDirectoryService.selectById` as well, so that `HostRuntime`'s
 * `onSelectionChange → HostClient.bind` wiring could move an active slot;
 * P4.2 deleted all three, and nothing rebinds now - a consumer resolves the
 * published id through the registry per request. Nothing pushes back either:
 * a UI gesture that wants to move the app-wide selection calls
 * `SelectionAuthorityClient.activate(...)` and waits for the derivation to
 * come back down. That one-way rule is what keeps a second decider from
 * rebuilding the five-entry-points defect the audit found.
 *
 * Two subscriptions, on purpose:
 *
 *  1. `kernel.onChange` drives the directory + the renderer's read store. The
 *     kernel is what reconciles the attach snapshot against replayed events
 *     per slice, so it - not the raw stream - is the authority on what this
 *     window currently believes.
 *  2. A raw `client.onSelectionChanged` drives narration (analytics + the G4
 *     following-surface reset). It exists because the kernel snapshot cannot
 *     carry `cause`: the engine's `resolveCause` is not reconstructible from
 *     the tuple (a `fleet-shift` can legally leave `effective !== target`,
 *     which a phase-transition guess would mis-report as a failover), and
 *     hanging the last cause off the snapshot would replay a stale one on
 *     every lease-only publish. It carries its OWN monotonic high-water mark,
 *     the same rule the kernel applies to its selection slice, so a replayed
 *     or reordered event narrates at most once.
 *
 * The current snapshot is applied at subscribe time. Under THIS construction
 * it is provably a no-op - the kernel is built here and started in the same
 * tick, and every publish path (attach settle, buffered replay, a client
 * event) is at least one microtask away - so what actually delivers the
 * opening binding is subscribing BEFORE `start()`. That ordering is the real
 * invariant, and it is what the bridge suite pins. The line stays because the
 * bridge's contract is "apply what the kernel already knows", and P1.3 wires
 * the evidence PRODUCERS (the remote-session connect loop, the local dial,
 * the compat probe) into the same kernel - the first construction that hands
 * this bridge a kernel someone else already attached is the one where an
 * unbound slot would otherwise wait for a change event that may never come.
 * Deliberately not "covered" by contorting a test into reaching it (the
 * confirmed-dead-defensive rule).
 */
export function mountSelectionAuthorityBridge(
  options: SelectionAuthorityBridgeOptions,
): SelectionAuthorityBridge {
  const kernel = options.kernel;
  /**
   * The newest selection event this bridge has accepted for narration but not
   * yet narrated, because the kernel has not applied that revision here yet.
   * See {@link flushNarration}.
   */
  let pendingNarration: SelectionRevisioned<SelectionChange> | null = null;
  let narratedRevision = -1;
  const serviceMemory: ServiceMemory = {
    lastServingComputerId: null,
    activatedPick: null,
    lastNotifiedHostId: null,
  };

  /**
   * Narration runs only once the window's own state carries the revision being
   * narrated.
   *
   * Both paths call this because neither ordering can be assumed. Registration
   * order used to decide it: this bridge subscribed to the raw stream before
   * `kernel.start()` installed the kernel's, and buffered delivery preserves
   * insertion order, so `notifyEffectiveHostChanged` and the analytics event
   * both ran while the store and the directory still held the PREVIOUS
   * revision - a G4 subscriber re-reading either during its own reset saw
   * pre-move state. Gating on the applied revision instead of on subscription
   * order makes the invariant (store -> selectById -> fan-out) hold whichever
   * listener the client happens to call first.
   */
  const flushNarration = (appliedSelectionRevision: number): void => {
    const pending = pendingNarration;
    if (pending === null || pending.revision > appliedSelectionRevision) {
      return;
    }
    pendingNarration = null;
    narrate(pending.change, options.hostLabels, serviceMemory);
  };

  const apply = (snapshot: SelectionKernelSnapshot): void => {
    // The store is the ONLY place the derived host lands now. This used to
    // also push the id into the directory via `selectById`, which bound it
    // into `HostClient`'s active slot and fanned out synchronously - the
    // ordering comment that stood here existed to keep a consumer re-rendering
    // off that bind from reading a superseded `effectiveHostId`. P4.2 deleted
    // the slot, and with it the second home for "which host is effective":
    // every consumer resolves this store's id through a pinned requester.
    useSelectionAuthorityStore.getState().applyKernelSnapshot(snapshot);
    flushNarration(snapshot.selectionRevision);
  };

  const subscriptions: SelectionSubscription[] = [
    kernel.onChange(apply),
    options.client.onSelectionChanged((event) => {
      // Its OWN monotonic high-water, the same rule the kernel applies to its
      // selection slice, so a replayed or reordered event narrates at most
      // once. The raw stream is subscribed at all because the kernel snapshot
      // deliberately carries no `cause`: `resolveCause` is not reconstructible
      // from the tuple (a `fleet-shift` can legally leave `effective !==
      // target`, which a phase-transition guess would mis-report as a
      // failover), and hanging the last cause off the snapshot would replay a
      // stale one on every lease-only publish.
      if (event.revision <= narratedRevision) {
        return;
      }
      narratedRevision = event.revision;
      pendingNarration = event;
      flushNarration(kernel.snapshot().selectionRevision);
    }),
    // The engine asks for a re-attach after an account switch, having dropped
    // its own serving history: no computer has served this window for the
    // incoming account, so none it later serves from the pool is a switch
    // from another account's computer. The engine's other re-attach, a new
    // preferred-host lifetime, forgets it too, which can only keep a notice
    // silent.
    options.client.onReattachRequired(() => {
      serviceMemory.lastServingComputerId = null;
      serviceMemory.activatedPick = null;
      serviceMemory.lastNotifiedHostId = null;
    }),
  ];

  // The kernel is already started, so its attach may well have settled before
  // this bridge existed - which makes this the line that delivers the opening
  // binding, not a defensive no-op. (While the bridge owned construction it
  // was provably unreachable: every publish path was at least a microtask
  // away from a kernel built and started in the same tick.)
  apply(kernel.snapshot());

  return {
    dispose: () => {
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
      useSelectionAuthorityStore.getState().reset();
    },
  };
}

/**
 * The computer that last served this window, carried across events so a
 * computer taking service over from the pool can be compared with the one
 * that served before the pool did. An event leaving a computer names it as
 * `previousServingPeer`, so a window opened while that computer served learns
 * it from the first move away.
 */
interface ServiceMemory {
  lastServingComputerId: string | null;
  /**
   * The computer the person last activated, until service lands on it or the
   * effective computer moves off it: its taking service completes their own
   * Activate, which is never narrated.
   */
  activatedPick: string | null;
  lastNotifiedHostId: string | null;
}

/** One event's serving move, both sides read as the kernel reads them. */
interface ServingMove {
  readonly previous: ServingPeer | null;
  readonly next: ServingPeer | null;
}

function narrate(
  change: SelectionChange,
  hostLabels: SelectionHostLabels,
  memory: ServiceMemory,
): void {
  // A main process older than `previousServingPeer` omits it; read both sides
  // the way the kernel reads `servingPeer`.
  const move: ServingMove = {
    previous: normalizeServingPeer(
      change.previousServingPeer,
      change.previousEffectiveHostId,
    ),
    next: normalizeServingPeer(change.servingPeer, change.effectiveHostId),
  };
  const takeover = computerTakingOverFromPool(move, memory);
  const effectiveChanged =
    change.effectiveHostId !== change.previousEffectiveHostId;
  rememberActivation(change, effectiveChanged, memory);
  if (!effectiveChanged && servingPeerEquals(move.previous, move.next)) {
    finishActivation(move, memory);
    return;
  }
  if (effectiveChanged) {
    appLogger.debug("[selection-bridge] effective host changed", {
      cause: change.cause,
      from: change.previousEffectiveHostId,
      to: change.effectiveHostId,
      targetHostId: change.targetHostId,
    });
  }
  // A `null`-selection surface follows the computer that serves
  // (`useEffectiveHostId`), so it re-points and resets its host-dependent
  // state when that computer moves, not when a pick that still connects does.
  // Pinned instances ignore this by construction.
  notifyEffectiveHostChanged(
    servingComputerIdOf(move.previous),
    servingComputerIdOf(move.next),
  );
  const switched =
    takeover ??
    servingSwitch(change, move, effectiveChanged) ??
    lateRecoverySwitch(change, move, effectiveChanged, memory);
  const ownActivation =
    switched !== null && switched.toHostId === memory.activatedPick;
  if (ownActivation) memory.activatedPick = null;
  if (change.cause === "activate") finishActivation(move, memory);
  if (switched !== null && !ownActivation) {
    memory.lastNotifiedHostId = switched.toHostId;
    toastSelectionSwitched({
      ...(change.returnedToDepartedHost
        ? { returnedToDepartedHost: true }
        : {}),
      cause: change.cause,
      previousEffectiveHostId: switched.fromHostId,
      hostLabel: hostLabels.labelFor(switched.toHostId),
    });
  }
  if (move.next?.kind !== "computer") {
    memory.lastNotifiedHostId = null;
  }
  if (effectiveChanged) trackEffectiveMove(change.cause);
}

function finishActivation(move: ServingMove, memory: ServiceMemory): void {
  if (servingComputerIdOf(move.next) === memory.activatedPick) {
    memory.activatedPick = null;
  }
}

function rememberActivation(
  change: SelectionChange,
  effectiveChanged: boolean,
  memory: ServiceMemory,
): void {
  if (change.cause === "activate") {
    memory.activatedPick = change.targetHostId;
  } else if (
    effectiveChanged &&
    change.effectiveHostId !== memory.activatedPick
  ) {
    memory.activatedPick = null;
  }
}

/** A computer can serve before its recovery becomes effective. */
function lateRecoverySwitch(
  change: SelectionChange,
  move: ServingMove,
  effectiveChanged: boolean,
  memory: ServiceMemory,
): ServiceSwitch | null {
  if (
    change.cause !== "recovery" ||
    !effectiveChanged ||
    move.next?.kind !== "computer" ||
    move.next.hostId !== change.effectiveHostId ||
    memory.lastNotifiedHostId === move.next.hostId
  )
    return null;
  return {
    fromHostId: change.previousEffectiveHostId,
    toHostId: move.next.hostId,
  };
}

interface ServiceSwitch {
  readonly fromHostId: string | null;
  readonly toHostId: string;
}

/**
 * A computer takes service over from the pool, and it is not the one that
 * served before the pool. While the pool served, the effective computer may
 * already have moved to it in silence; this is the move the person sees.
 * Records the move in `memory` either way.
 */
function computerTakingOverFromPool(
  move: ServingMove,
  memory: ServiceMemory,
): ServiceSwitch | null {
  const servedBefore = memory.lastServingComputerId;
  if (move.next?.kind === "computer") {
    memory.lastServingComputerId = move.next.hostId;
  } else if (move.previous?.kind === "computer") {
    memory.lastServingComputerId = move.previous.hostId;
  }
  if (
    move.previous?.kind !== "pool" ||
    move.next?.kind !== "computer" ||
    servedBefore === null ||
    move.next.hostId === servedBefore
  ) {
    return null;
  }
  return { fromHostId: servedBefore, toHostId: move.next.hostId };
}

/** The computer `peer` names when a computer serves, else `null`. */
function servingComputerIdOf(peer: ServingPeer | null): string | null {
  return peer?.kind === "computer" ? peer.hostId : null;
}

/**
 * Service moved to a computer. From another computer it is a switch the
 * person sees, whatever the effective pick did; a pick still connecting while
 * another computer serves is none, since the surfaces still send to the one
 * that serves. From the pool or from nothing, a computer that was already the
 * effective pick taking service is no switch, and one the effective computer
 * moved to in the same change is ({@link computerTakingOverFromPool} has
 * already narrated a takeover it could compare). The global modal narrates
 * the absence of a serving computer.
 */
function servingSwitch(
  change: SelectionChange,
  move: ServingMove,
  effectiveChanged: boolean,
): ServiceSwitch | null {
  const servesNow = servingComputerIdOf(move.next);
  if (servesNow === null) return null;
  if (move.previous?.kind === "computer") {
    return move.previous.hostId === servesNow
      ? null
      : { fromHostId: move.previous.hostId, toHostId: servesNow };
  }
  return effectiveChanged
    ? { fromHostId: change.previousEffectiveHostId, toHostId: servesNow }
    : null;
}

/**
 * The authority's own verdict, never re-derived here: `recovery` is "landed
 * back on the target", `failover` is "left it". Intent (`HostSelected`)
 * belongs to Settings ▸ Activate and is not fired from a derivation, which is
 * the conflation this split ends.
 */
function trackEffectiveMove(cause: SelectionChangeCause): void {
  if (cause === "failover") {
    Analytics.getInstance().track(AnalyticsEvent.HostFailover, null);
    return;
  }
  if (cause === "recovery") {
    Analytics.getInstance().track(AnalyticsEvent.HostRecovered, null);
  }
}
