/**
 * Process-wide accounting makes combined usage visible across planes with
 * independent budgets.
 *
 * 1. **Budgets are SOFT, with protected regions.** A hard ceiling reproduces
 *    the hydrate/evict/refetch livelock the chat plane discovered: the server
 *    always serves the first requested row whatever it costs, so a single
 *    visible row larger than the whole budget is a legal response. Evict it as
 *    "over budget" and its gap is still on screen, the planner re-requests it,
 *    and the client hydrates, evicts and refetches that one row forever while
 *    it never renders once. Protecting what the reader is looking at bounds the
 *    overage by one viewport and ends when they scroll away.
 * 2. **Reclaiming zero bytes is a legal, non-exceptional answer.** It means
 *    everything left is protected. The accountant must record it and stop -
 *    retrying is the livelock with an extra step.
 */
import type { RuntimeEnvironment } from "./runtime-environment";

/** Which budget a charge belongs to: `"epic-replicas"`, `"chat-windows"`, … */
export type BudgetPlaneId = string;

/**
 * What is being charged inside a plane - one transcript window, one
 * materialised doc, one replica's record tables.
 *
 * Charges are per holder rather than a single running total so eviction can be
 * targeted and so a leak is attributable. A plane with one aggregate number can
 * tell you it is over budget and nothing about why.
 */
export type BudgetHolderId = string;

export type BudgetPressure =
  /** Comfortably inside the budget. */
  | "under"
  /** Inside, but close enough that the plane should stop growing eagerly. */
  | "near"
  /** Over, with evictable bytes remaining. */
  | "over"
  /**
   * Over, and everything left is protected.
   *
   * The honest terminal state, and the one a caller must NOT respond to by
   * asking again. Surface it, telemeter it, and let the protection expire on
   * its own (the reader scrolls away, the lease is released, the required row
   * stops being required).
   */
  | "over-protected";

/**
 * Why a region cannot be evicted. Supplied by the plane, which is the only
 * component that knows; the accountant only needs to know that it exists so it
 * can report `"over-protected"` honestly rather than reporting a failure.
 */
export type ProtectedRegionKind =
  /**
   * Where a live turn happens and where every snapshot re-seats content.
   * Re-hydratable: dropping it leaves a gap the planner or the next snapshot
   * fills. Windowed live records and the tail span use this.
   */
  | "tail"
  /** On screen right now. */
  | "visible"
  /** Unconditionally re-planned, so evicting it re-requests it immediately. */
  | "required"
  /** Held by a lease - an editor is bound to it, by reference. */
  | "leased"
  /**
   * The only copy. There is no cheaper representation and no range hydration
   * that can restore it. The pre-windowed whole-transcript residency uses
   * this: reclaiming it would drop the session's only messages/events.
   */
  | "sole-copy";

export interface ProtectedBytes {
  readonly kind: ProtectedRegionKind;
  readonly bytes: number;
}

export interface EvictionOutcome {
  readonly reclaimedBytes: number;
  /**
   * What is still charged and cannot be dropped, with why. Empty when the plane
   * simply had nothing more to give.
   */
  readonly protectedBytesByKind: readonly ProtectedBytes[];
}

/**
 * Registered by each plane. The accountant calls it when the plane is over its
 * soft limit and asks for a specific number of bytes back.
 *
 * The plane decides WHAT to drop and applies its own protection rules - the
 * accountant never names a holder to evict, because "coldest" means something
 * different for a span-based transcript window than for an LRU of materialised
 * docs.
 *
 * Synchronous by contract. An async eviction hook would let a second budget
 * check run against state the first one is still mutating, which is how a
 * double eviction of the same span becomes possible.
 */
export type BudgetEvictionHook = (overBytes: number) => EvictionOutcome;

export interface PlaneBudgetSpec {
  readonly planeId: BudgetPlaneId;
  /**
   * SOFT. Crossing it triggers {@link evict}; it never causes a rejection, and
   * nothing in the runtime may refuse to hydrate because of it.
   */
  readonly softLimitBytes: number;
  /**
   * Fraction of {@link softLimitBytes} at which pressure becomes `"near"`.
   * Planes use it to stop growing eagerly (drop a prefetch, shrink a read-ahead)
   * before anything has to be thrown away.
   */
  readonly nearThresholdRatio: number;
  readonly evict: BudgetEvictionHook;
}

export interface BudgetRegistration {
  readonly planeId: BudgetPlaneId;
  /** Unregisters the plane and forgets every charge against it. */
  release(): void;
}

export interface PlaneUsage {
  readonly planeId: BudgetPlaneId;
  readonly softLimitBytes: number;
  /** Bytes the plane has SETTLED - measured, authoritative. */
  readonly settledBytes: number;
  /**
   * Bytes charged provisionally and not yet settled.
   *
   * Deferred settling exists because measuring is expensive relative to
   * appending: a live turn appends continuously, and re-measuring per append
   * would dominate the cost of the append itself. The plane charges an estimate
   * and settles the real figure at a boundary. Estimates count toward pressure
   * but can differ from measured sizes, so settle before deciding to evict.
   */
  readonly provisionalBytes: number;
  readonly holderCount: number;
  readonly pressure: BudgetPressure;
  /** Cumulative, for eviction-effectiveness telemetry. */
  readonly evictionsRequested: number;
  readonly bytesReclaimed: number;
  /**
   * Times an eviction returned zero because everything left was protected AND
   * nothing was dispatched to free it later.
   * Read alongside {@link evictionsDeferred} to account for off-thread work.
   */
  readonly evictionsRefused: number;
  /**
   * Times an eviction returned zero because the freeing was DISPATCHED rather
   * than declined — the plane's tier is off-thread and its settles arrive on
   * their own schedule.
   *
   * Mutually exclusive with {@link evictionsRefused}: one breach increments
   * exactly one of the two, never both.
   */
  readonly evictionsDeferred: number;
  /**
   * Why the last reconcile could not reclaim more, empty when the plane is
   * under its limit or simply had nothing more to give. Survives on the
   * snapshot so `"over-protected"` is attributable.
   */
  readonly protectedBytesByKind: readonly ProtectedBytes[];
}

/**
 * Point-in-time telemetry. The exit criteria for putting a plane under the
 * accountant are stated in these terms - docs resident, bytes decoded,
 * projection row counts, eviction effectiveness, per-plane budget pressure -
 * so the snapshot is part of the contract rather than a debugging afterthought.
 */
export interface AccountantSnapshot {
  readonly takenAtMs: number;
  readonly planes: readonly PlaneUsage[];
  readonly totalChargedBytes: number;
}

export interface MemoryAccountant {
  register(spec: PlaneBudgetSpec): BudgetRegistration;

  /** Observe completed holder measurements and releases. */
  subscribeSettlements(listener: () => void): () => void;

  /** Observe cheap provisional growth without reconciling on the edit path. */
  subscribeProvisionalCharges(listener: () => void): () => void;

  /**
   * Charge an estimate. Cheap, called on the hot path, superseded by
   * {@link settle}.
   */
  chargeProvisional(
    planeId: BudgetPlaneId,
    holderId: BudgetHolderId,
    bytes: number,
  ): void;

  /**
   * Record the measured size of a holder. REPLACES the holder's total - both
   * its provisional and its previous settled figure - rather than adding to it,
   * because the argument is the answer to "how big is this now", not "how much
   * did it grow".
   */
  settle(planeId: BudgetPlaneId, holderId: BudgetHolderId, bytes: number): void;

  /** Forget a holder entirely (it was evicted, demoted, or disposed). */
  release(planeId: BudgetPlaneId, holderId: BudgetHolderId): void;

  /**
   * Declare, from inside a plane's own `evict`, that the freeing was
   * DISPATCHED rather than declined.
   *
   * Only off-thread tiers need to signal this, so it stays separate from
   * `EvictionOutcome`.
   */
  noteEvictionDeferred(planeId: BudgetPlaneId): void;

  /**
   * Reconcile after settling at a consistent boundary. Evicting mid-frame
   * could drop a span needed later in the same frame.
   */
  reconcile(planeId: BudgetPlaneId): BudgetPressure;

  pressure(planeId: BudgetPlaneId): BudgetPressure;

  snapshot(): AccountantSnapshot;
}

export interface MemoryAccountantOptions {
  readonly environment: RuntimeEnvironment;
  /**
   * Total across all planes, for telemetry and for a future global arbitration
   * pass. Deliberately NOT enforced here: the per-plane soft limits are what
   * govern, and a global hard ceiling would reintroduce the livelock at a level
   * where no plane can see which protection is blocking it.
   */
  readonly observedCeilingBytes: number;
}

/** String IDs let other planes register without changing this list. */
export const BUDGET_PLANE_IDS = {
  epicReplicas: "epic-replicas",
  chatWindows: "chat-windows",
  hotDocs: "hot-docs",
} as const;

export type KnownBudgetPlaneId =
  (typeof BUDGET_PLANE_IDS)[keyof typeof BUDGET_PLANE_IDS];

interface HolderCharge {
  settled: number;
  provisional: number;
}

interface PlaneState {
  readonly spec: PlaneBudgetSpec;
  readonly holders: Map<BudgetHolderId, HolderCharge>;
  evictionsRequested: number;
  bytesReclaimed: number;
  evictionsRefused: number;
  evictionsDeferred: number;
  /**
   * Set by {@link MemoryAccountant.noteEvictionDeferred} DURING the plane's
   * own `evict` call, and consumed by the reconcile that made it. Same shape
   * and lifetime as `reconciling` above - a flag scoped to one pass, not
   * state anyone reads across passes.
   */
  deferredInFlight: boolean;
  /**
   * Set when a reconcile asked the plane to evict and the plane could not get
   * back under the soft limit. Cleared by any later charge, settle, or
   * release — those are the moments new evictable bytes (or expired
   * protection) might have appeared. Reconcile while latched does not call
   * the hook again: that retry is the hydrate/evict/refetch livelock with an
   * extra step.
   */
  protectedLatch: boolean;
  /**
   * True while this plane's eviction hook is on the stack. Process-wide: one
   * session's publish must not re-enter `evict` through another session's
   * settle. Nested reconcile returns the current pressure without walking.
   */
  reconciling: boolean;
  lastProtectedBytesByKind: readonly ProtectedBytes[];
}

function holderChargedBytes(holder: HolderCharge): number {
  return holder.settled + holder.provisional;
}

function planeChargedBytes(plane: PlaneState): number {
  let total = 0;
  for (const holder of plane.holders.values()) {
    total += holderChargedBytes(holder);
  }
  return total;
}

function pressureOf(plane: PlaneState): BudgetPressure {
  const charged = planeChargedBytes(plane);
  const near = plane.spec.softLimitBytes * plane.spec.nearThresholdRatio;
  if (charged <= near) return "under";
  if (charged <= plane.spec.softLimitBytes) return "near";
  if (plane.protectedLatch) return "over-protected";
  return "over";
}

function requireFiniteNonNegative(bytes: number, verb: string): void {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new Error(
      `memory accountant: ${verb} bytes must be a finite non-negative number`,
    );
  }
}

function requireRegistered(
  planes: ReadonlyMap<BudgetPlaneId, PlaneState>,
  planeId: BudgetPlaneId,
): PlaneState {
  const plane = planes.get(planeId);
  if (plane === undefined) {
    throw new Error(
      `memory accountant: plane ${JSON.stringify(planeId)} is not registered`,
    );
  }
  return plane;
}

function usageOf(plane: PlaneState): PlaneUsage {
  return {
    planeId: plane.spec.planeId,
    softLimitBytes: plane.spec.softLimitBytes,
    settledBytes: [...plane.holders.values()].reduce(
      (sum, holder) => sum + holder.settled,
      0,
    ),
    provisionalBytes: [...plane.holders.values()].reduce(
      (sum, holder) => sum + holder.provisional,
      0,
    ),
    holderCount: plane.holders.size,
    pressure: pressureOf(plane),
    evictionsRequested: plane.evictionsRequested,
    bytesReclaimed: plane.bytesReclaimed,
    evictionsRefused: plane.evictionsRefused,
    evictionsDeferred: plane.evictionsDeferred,
    protectedBytesByKind: plane.lastProtectedBytesByKind,
  };
}

/**
 * Process-wide memory accountant. Pure, worker-portable, no DOM.
 *
 * Charges are per holder and `settle` REPLACES the holder's total — the
 * argument is "how big is this now", not "how much did it grow". Eviction is
 * never automatic on charge: {@link MemoryAccountant.reconcile} is the
 * settle-then-check boundary, and reclaiming nothing is a legal answer.
 */
export function createMemoryAccountant(
  options: MemoryAccountantOptions,
): MemoryAccountant {
  const { environment, observedCeilingBytes } = options;
  requireFiniteNonNegative(observedCeilingBytes, "observedCeiling");

  const planes = new Map<BudgetPlaneId, PlaneState>();
  const settlementListeners = new Set<() => void>();
  const provisionalChargeListeners = new Set<() => void>();

  const snapshot = (): AccountantSnapshot => {
    const usages = [...planes.values()].map(usageOf);
    return {
      takenAtMs: environment.clock.now(),
      planes: usages,
      totalChargedBytes: usages.reduce(
        (sum, usage) => sum + usage.settledBytes + usage.provisionalBytes,
        0,
      ),
    };
  };

  return {
    subscribeSettlements(listener): () => void {
      settlementListeners.add(listener);
      return () => settlementListeners.delete(listener);
    },

    subscribeProvisionalCharges(listener): () => void {
      provisionalChargeListeners.add(listener);
      return () => provisionalChargeListeners.delete(listener);
    },

    register(spec: PlaneBudgetSpec): BudgetRegistration {
      if (planes.has(spec.planeId)) {
        throw new Error(
          `memory accountant: plane ${JSON.stringify(spec.planeId)} is already registered`,
        );
      }
      requireFiniteNonNegative(spec.softLimitBytes, "softLimit");
      if (
        !Number.isFinite(spec.nearThresholdRatio) ||
        spec.nearThresholdRatio <= 0 ||
        spec.nearThresholdRatio > 1
      ) {
        throw new Error(
          "memory accountant: nearThresholdRatio must be in (0, 1]",
        );
      }
      planes.set(spec.planeId, {
        spec,
        holders: new Map(),
        evictionsRequested: 0,
        bytesReclaimed: 0,
        evictionsRefused: 0,
        evictionsDeferred: 0,
        deferredInFlight: false,
        protectedLatch: false,
        reconciling: false,
        lastProtectedBytesByKind: [],
      });
      return {
        planeId: spec.planeId,
        release(): void {
          planes.delete(spec.planeId);
        },
      };
    },

    chargeProvisional(
      planeId: BudgetPlaneId,
      holderId: BudgetHolderId,
      bytes: number,
    ): void {
      requireFiniteNonNegative(bytes, "chargeProvisional");
      const plane = requireRegistered(planes, planeId);
      const held = plane.holders.get(holderId);
      if (held === undefined) {
        plane.holders.set(holderId, { settled: 0, provisional: bytes });
      } else {
        held.provisional += bytes;
      }
      plane.protectedLatch = false;
      for (const listener of provisionalChargeListeners) listener();
    },

    settle(
      planeId: BudgetPlaneId,
      holderId: BudgetHolderId,
      bytes: number,
    ): void {
      requireFiniteNonNegative(bytes, "settle");
      const plane = requireRegistered(planes, planeId);
      plane.holders.set(holderId, { settled: bytes, provisional: 0 });
      plane.protectedLatch = false;
      for (const listener of settlementListeners) listener();
    },

    release(planeId: BudgetPlaneId, holderId: BudgetHolderId): void {
      const plane = planes.get(planeId);
      if (plane === undefined) return;
      if (!plane.holders.delete(holderId)) return;
      plane.protectedLatch = false;
      for (const listener of settlementListeners) listener();
    },

    noteEvictionDeferred(planeId: BudgetPlaneId): void {
      const plane = planes.get(planeId);
      if (plane === undefined) return;
      plane.deferredInFlight = true;
    },

    reconcile(planeId: BudgetPlaneId): BudgetPressure {
      const plane = requireRegistered(planes, planeId);
      if (plane.reconciling) return pressureOf(plane);
      if (plane.protectedLatch) return "over-protected";
      const charged = planeChargedBytes(plane);
      if (charged <= plane.spec.softLimitBytes) {
        plane.lastProtectedBytesByKind = [];
        return pressureOf(plane);
      }

      plane.reconciling = true;
      try {
        plane.evictionsRequested += 1;
        // Reset immediately before the call whose duration is the flag's whole
        // life; a tier that dispatches sets it from inside `evict`.
        plane.deferredInFlight = false;
        const outcome = plane.spec.evict(charged - plane.spec.softLimitBytes);
        plane.bytesReclaimed += outcome.reclaimedBytes;
        plane.lastProtectedBytesByKind = outcome.protectedBytesByKind;
        const stillOver = planeChargedBytes(plane) > plane.spec.softLimitBytes;
        if (stillOver) {
          plane.protectedLatch = true;
          if (outcome.reclaimedBytes === 0) {
            // Exactly one of the two, never both: freeing that was dispatched
            // is not freeing that was declined, and a telemetry reader cannot
            // tell them apart after the fact.
            if (plane.deferredInFlight) plane.evictionsDeferred += 1;
            else plane.evictionsRefused += 1;
          }
        }
        return pressureOf(plane);
      } finally {
        plane.reconciling = false;
      }
    },

    pressure(planeId: BudgetPlaneId): BudgetPressure {
      return pressureOf(requireRegistered(planes, planeId));
    },

    snapshot,
  };
}
