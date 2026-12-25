/**
 * Behavioural coverage for `createArtifactBodyTier` — the hot/cold artifact
 * room lease registry.
 *
 * Pins, per the module doc and the invariants written down beside each
 * closure in `artifact-body-tier.ts`:
 *
 *  1. `isPinned`'s three independent arms (lease / local divergence / remote
 *     awareness peers), each verified via `demoteIdle()` against an otherwise
 *     identical unpinned control room that DOES demote.
 *  2. The cooldown timer demotes an unpinned room after
 *     `ARTIFACT_BODY_LEASE_POLICY.cooldownMs`, driven by the injected
 *     `RuntimeEnvironment` scheduler rather than vitest fake timers, and
 *     releasing a lease re-arms it.
 *  3. `applySnapshot`'s three outcomes: `"filed-cold"` / `"seeded"` /
 *     `"merged"`.
 *  4. `materialize` (via `acquireSync`) returns nothing to `peek` for a
 *     never-seeded room — no fabricated empty doc, and the grant is
 *     `"awaiting-seed"` WITH a lease rather than a refusal.
 *  5. Cold awareness frames are bounded at `COLD_ROOM_AWARENESS_FRAMES` (32)
 *     and replayed on materialization.
 *
 * Real `Y.Doc` / `Awareness` objects throughout; fakes only at the
 * `RuntimeEnvironment` / `EpicSessionFacts` / transport boundary, matching
 * `open-epic/__tests__` convention.
 */
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { startEpicRuntimeWorkerHost } from "../worker/epic-runtime-worker-host";
import { stubCore } from "../../test-support/stub-epic-runtime-worker-core";
import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import type {
  LeaseGrant,
  LeaseHandle,
  RuntimeEnvironment,
  RuntimeTimer,
  SendOutcome,
} from "@traycer-clients/shared/replica-runtime";
import type { BodyPlacedRefused } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  MAX_ARTIFACT_SESSION_RECORDS,
  type ArtifactPlacing,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  ARTIFACT_BODY_LEASE_POLICY,
  createArtifactBodyTier,
  type ArtifactBodyReplicaEntry,
  type ArtifactBodyTier,
} from "../artifact-body-tier";
import { HOT_DOCS_MAX_MATERIALIZED } from "@/stores/replica-memory/budget-limits";
import type { HotDocBudgetSink } from "@/stores/replica-memory/hot-doc-budget";
import type { EpicSessionFacts } from "../session-facts";
import { encodeDocStateVectorBase64 } from "../dirty-watermark";
import type { EpicOutboundRequest } from "../epic-runtime-events";

// ─── Fakes ──────────────────────────────────────────────────────────────────

/**
 * A controllable clock/scheduler with no real timers — the injected seam
 * used INSTEAD OF `vi.useFakeTimers`, mirroring
 * `replica-runtime-seam.test.ts`'s `createFakeEnvironment`.
 */
function createFakeEnvironment(): RuntimeEnvironment & {
  advanceClock(ms: number): void;
} {
  let nowMs = 0;
  const pendingTimers: {
    fireAt: number;
    callback: () => void;
    cancelled: boolean;
  }[] = [];

  return {
    clock: {
      now(): number {
        return nowMs;
      },
    },
    scheduler: {
      schedule(delayMs: number, callback: () => void): RuntimeTimer {
        const entry = { fireAt: nowMs + delayMs, callback, cancelled: false };
        pendingTimers.push(entry);
        return {
          cancel(): void {
            entry.cancelled = true;
          },
        };
      },
      scheduleMicrotask(callback: () => void): void {
        callback();
      },
    },
    logger: {
      debug: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    advanceClock(ms: number): void {
      nowMs += ms;
      // Fire in insertion order, snapshotting the due set first so a re-arm
      // scheduled BY a firing callback is not drained within this same
      // advance — matching a real scheduler's next tick, not an eager loop.
      const due = pendingTimers.filter(
        (entry) => !entry.cancelled && entry.fireAt <= nowMs,
      );
      for (const entry of due) {
        if (entry.cancelled) continue;
        entry.cancelled = true;
        entry.callback();
      }
    },
  };
}

interface FakeSessionState {
  transportStatus: StreamConnectionStatus;
  permissionRole: PermissionRole | null;
  hasFreshRootSnapshotForOpenCycle: boolean;
  canSendBodyWrites: boolean;
}

/** A mutable `EpicSessionFacts` fake, defaulting to a writable, fully-open session. */
function createFakeSession(): EpicSessionFacts & {
  readonly state: FakeSessionState;
} {
  const state: FakeSessionState = {
    transportStatus: "open",
    permissionRole: "owner",
    hasFreshRootSnapshotForOpenCycle: true,
    canSendBodyWrites: true,
  };
  return {
    state,
    transportStatus: () => state.transportStatus,
    permissionRole: () => state.permissionRole,
    writeGateRole: () => state.permissionRole,
    isWritableRole: () => state.permissionRole !== null,
    hasFreshRootSnapshotForOpenCycle: () =>
      state.hasFreshRootSnapshotForOpenCycle,
    canSendBodyWrites: () => state.canSendBodyWrites,
    degradedReason: () => null,
  };
}

interface TestHarness {
  readonly tier: ArtifactBodyTier;
  readonly environment: RuntimeEnvironment & {
    advanceClock(ms: number): void;
  };
  readonly session: EpicSessionFacts & { readonly state: FakeSessionState };
  readonly revokedBodyReceipts: readonly string[];
  readonly refusedPlacings: readonly BodyPlacedRefused[];
  readonly sent: EpicOutboundRequest[];
  /**
   * The frames the transport ACCEPTED, which is a different set from `sent`
   * the moment a test installs a refusing answer - and the difference is the
   * whole subject of the outbound-queue pins. Asserting on `sent` would count
   * a refused frame as delivered, which is precisely the bug.
   */
  readonly delivered: EpicOutboundRequest[];
  /**
   * What the transport answers. Mutable because a body LANE refuses
   * independently of every epic-level fact `session` carries - no adapter yet,
   * or no `docGuid` because no snapshot has seeded it - and that refusal is
   * only observable through the outcome.
   */
  readonly transport: {
    answer: (request: EpicOutboundRequest) => SendOutcome;
  };
}

// No override parameter. It was an unused `overrides?: Partial<...>` - both an
// ESLint-banned optional parameter and dead surface, since no call site ever
// passed one. A test that needs a different source builds the tier directly;
// re-adding a spread-over-defaults hole would let a future override silently
// replace a source this harness is asserting through.
function createHarness(): TestHarness {
  const environment = createFakeEnvironment();
  const session = createFakeSession();
  const revokedBodyReceipts: string[] = [];
  const refusedPlacings: BodyPlacedRefused[] = [];
  const sent: EpicOutboundRequest[] = [];
  const delivered: EpicOutboundRequest[] = [];
  const transport: {
    answer: (request: EpicOutboundRequest) => SendOutcome;
  } = { answer: () => ({ kind: "sent" }) };
  const tier = createArtifactBodyTier({
    environment,
    session,
    send: (request) => {
      // Recorded even when refused: "the transport was asked and said no" is a
      // different fact from "nothing was attempted", and a pin for the queue
      // has to be able to tell them apart.
      sent.push(request);
      const outcome = transport.answer(request);
      if (outcome.kind === "sent") delivered.push(request);
      return outcome;
    },
    onSentBatchRevoked: (key) => revokedBodyReceipts.push(key),
    onPlacedRefused: (refused) => refusedPlacings.push(refused),
    onDivergenceChanged: () => undefined,
    isDisposed: () => false,
    budget: null,
  });
  return {
    revokedBodyReceipts,
    refusedPlacings,
    tier,
    environment,
    session,
    sent,
    delivered,
    transport,
  };
}

/** Encodes a fresh `Y.Doc` containing `text` as a full snapshot, plus its base64 state vector. */
function makeSnapshotBytes(text: string): {
  bytes: Uint8Array;
  hostStateVectorBase64: string;
} {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, text);
  const bytes = Y.encodeStateAsUpdate(doc);
  const hostStateVectorBase64 = encodeDocStateVectorBase64(doc);
  doc.destroy();
  return { bytes, hostStateVectorBase64 };
}

/** Fails loudly instead of silently narrowing — `peek()`'s null covers both
 * "cold" and "unknown", so a test that expects hot must say so explicitly. */
function requireHotEntry(
  tier: ArtifactBodyTier,
  roomId: string,
): ArtifactBodyReplicaEntry {
  const entry = tier.peek(roomId);
  if (entry === null) {
    throw new Error(`expected artifact room "${roomId}" to be materialized`);
  }
  return entry;
}

/**
 * A single-client awareness update naming a distinct, deterministic remote
 * peer with an editor open: the `user` the caret extension publishes.
 * `clientID` is set directly on the scratch doc (not left to Yjs's random
 * assignment) so 40 of these are guaranteed pairwise distinct — load bearing
 * for the frame-bound test, which counts distinct clients after replay.
 */
function remoteAwarenessFrame(clientId: number): Uint8Array {
  const scratchDoc = new Y.Doc();
  scratchDoc.clientID = clientId;
  const scratchAwareness = new Awareness(scratchDoc);
  scratchAwareness.setLocalState({
    user: { name: `peer-${String(clientId)}`, color: "#ef4444" },
  });
  const frame = encodeAwarenessUpdate(scratchAwareness, [clientId]);
  scratchAwareness.destroy();
  scratchDoc.destroy();
  return frame;
}

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

function trackTierDisposal(tier: ArtifactBodyTier): void {
  disposers.push(() => tier.dispose());
}

// ─── 1. isPinned's three arms ───────────────────────────────────────────────

/**
 * The lease out of a grant, refusing the one arm that has none.
 *
 * Narrowing rather than a cast, and it earns its place twice: the shared
 * contract's rule is "if you got a lease, you release it", so a test that
 * silently skipped the release would leak demand into the next assertion - and
 * `"unavailable"` reaching here at all would mean the tier refused to register
 * demand for a room it should have, which is precisely the defect the
 * `"awaiting-seed"` arm exists to prevent.
 */
function leaseOf(grant: LeaseGrant<ArtifactBodyReplicaEntry>): LeaseHandle {
  if (grant.kind === "unavailable") {
    throw new Error(
      `expected a lease-bearing grant, got "unavailable": ${grant.reason}`,
    );
  }
  return grant.lease;
}

describe("ARTIFACT_BODY_LEASE_POLICY.maxMaterialized", () => {
  it("is the budget-limits constant, not a second copy of 32", () => {
    expect(ARTIFACT_BODY_LEASE_POLICY.maxMaterialized).toBe(
      HOT_DOCS_MAX_MATERIALIZED,
    );
  });
});

describe("isPinned — three independent arms, verified via demoteIdle()", () => {
  it("an unpinned control room (no lease, no divergence, no remote peers) demotes", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    expect(
      tier.applySnapshot({
        artifactRoomId: "room-control",
        snapshotBytes: bytes,
        hostStateVectorBase64,
        seed: "full",
        docGuid: null,
      }),
    ).toBe("filed-cold");
    const leaseGrant = tier.acquireSync("room-control");
    requireHotEntry(tier, "room-control"); // sanity: materialized
    leaseOf(leaseGrant).release();

    tier.demoteIdle();

    expect(tier.peek("room-control")).toBeNull();
    expect(tier.materializedIds()).not.toContain("room-control");
  });

  it("an active lease keeps the room hot through demoteIdle()", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    tier.applySnapshot({
      artifactRoomId: "room-leased",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const leaseGrant = tier.acquireSync("room-leased");
    requireHotEntry(tier, "room-leased");

    tier.demoteIdle();

    expect(tier.peek("room-leased")).not.toBeNull();
    expect(tier.materializedIds()).toContain("room-leased");
    expect(tier.leaseCount("room-leased")).toBe(1);

    leaseOf(leaseGrant).release();
  });

  it("local divergence (a queued/dirty local edit) keeps the room hot through demoteIdle()", () => {
    const { tier, session } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    tier.applySnapshot({
      artifactRoomId: "room-dirty",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const leaseGrant = tier.acquireSync("room-dirty");
    const entry = requireHotEntry(tier, "room-dirty");
    leaseOf(leaseGrant).release(); // drop the lease pin so divergence is the ONLY remaining arm

    session.state.permissionRole = "owner"; // writable — required for the doc-update handler to mark dirty
    entry.doc.getMap("body").set("local-edit", "1");

    expect(entry.dirtyWatermarkStateVectorBase64).not.toBeNull();
    expect(tier.hasDivergence()).toBe(true);

    tier.demoteIdle();

    expect(tier.peek("room-dirty")).not.toBeNull();
    expect(tier.materializedIds()).toContain("room-dirty");
  });

  it("a remote awareness peer keeps the room hot through demoteIdle()", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    tier.applySnapshot({
      artifactRoomId: "room-peered",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const leaseGrant = tier.acquireSync("room-peered");
    requireHotEntry(tier, "room-peered");
    leaseOf(leaseGrant).release(); // drop the lease pin so the remote peer is the ONLY remaining arm

    tier.applyAwareness("room-peered", remoteAwarenessFrame(999));
    const entry = requireHotEntry(tier, "room-peered");
    // The replica announces no state of its own, so the remote editor is the
    // only state the room holds.
    expect([...entry.awareness.getStates().keys()]).toEqual([999]);

    tier.demoteIdle();

    expect(tier.peek("room-peered")).not.toBeNull();
    expect(tier.materializedIds()).toContain("room-peered");
  });

  it("the RELAYED main-thread identity does NOT keep the room hot", () => {
    // The twin of the arm above, and the one with a leak behind it.
    //
    // After the worker relocation the editor's presence arrives under a
    // main-side `clientID` that is not `entry.awareness.clientID`. Read
    // naively that is "a remote collaborator is present", which is a
    // materialisation PIN - so the room would never cool while an editor was
    // open, and would stay hot forever if the departure frame never arrived
    // (a teardown-order accident, permanent when it happens).
    //
    // `relayedLocalClientId` is what makes the predicate tell the two apart.
    // Ablate its exclusion in `isOwnAwarenessClient` and this goes red.
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    tier.applySnapshot({
      artifactRoomId: "room-relayed",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const leaseGrant = tier.acquireSync("room-relayed");
    requireHotEntry(tier, "room-relayed");
    leaseOf(leaseGrant).release(); // the relayed identity is the ONLY arm left

    tier.relayLocalAwareness("room-relayed", remoteAwarenessFrame(4242), 4242);
    const entry = requireHotEntry(tier, "room-relayed");
    // The state IS present - this is not a room where nothing was relayed.
    // Without that check the cooling below would pass vacuously.
    expect(entry.awareness.getStates().has(4242)).toBe(true);
    expect(entry.relayedLocalClientId).toBe(4242);

    tier.demoteIdle();

    // COOLED. This is the assertion the remote-peer arm inverts.
    expect(tier.peek("room-relayed")).toBeNull();
  });

  it("replaces a changed relayed identity and evicts the old one", () => {
    // A rematerialize builds a fresh main-side `Y.Doc`, so `Awareness` takes a
    // NEW clientID for the same room. The old id must be evicted, not merely
    // forgotten: once this field names the new id, nothing excludes the old
    // one any more - it becomes exactly the stranger that pins the room hot,
    // and no teardown will ever remove it.
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    tier.applySnapshot({
      artifactRoomId: "room-reidentified",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const leaseGrant = tier.acquireSync("room-reidentified");
    requireHotEntry(tier, "room-reidentified");
    leaseOf(leaseGrant).release();

    tier.relayLocalAwareness(
      "room-reidentified",
      remoteAwarenessFrame(1001),
      1001,
    );
    expect(
      requireHotEntry(tier, "room-reidentified")
        .awareness.getStates()
        .has(1001),
    ).toBe(true);

    tier.relayLocalAwareness(
      "room-reidentified",
      remoteAwarenessFrame(1002),
      1002,
    );
    const entry = requireHotEntry(tier, "room-reidentified");

    expect(entry.relayedLocalClientId).toBe(1002);
    // The old identity is GONE from the state map, not just unreferenced.
    expect(entry.awareness.getStates().has(1001)).toBe(false);
    expect(entry.awareness.getStates().has(1002)).toBe(true);

    // And the room still cools: the superseded id is not left behind as a
    // stranger pinning it hot, which is the whole failure this guards.
    tier.demoteIdle();
    expect(tier.peek("room-reidentified")).toBeNull();
  });

  it("does not replay the relayed identity back as a peer after a demote", () => {
    // The GHOST-CURSOR twin, and it has its own ablation: `encodePeerAwareness`
    // filters by the same helper, and reverting THAT call site alone (leaving
    // `hasRemoteEditor` correct) reds only this test.
    //
    // The demote replay exists so a peer who was present before a room cooled
    // is still visible after it comes back. The relayed identity must be
    // excluded for the reason the exclusion was written for in the first
    // place: the editor sets its own state when it rebinds, so replaying a
    // stale copy fights that - here by rendering the user their own cursor as
    // a stranger sitting in the room.
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    tier.applySnapshot({
      artifactRoomId: "room-replayed",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const leaseGrant = tier.acquireSync("room-replayed");
    requireHotEntry(tier, "room-replayed");
    leaseOf(leaseGrant).release();

    tier.relayLocalAwareness("room-replayed", remoteAwarenessFrame(7777), 7777);
    expect(
      requireHotEntry(tier, "room-replayed").awareness.getStates().has(7777),
    ).toBe(true);

    // Cools (per the arm above), encoding its peer replay on the way out.
    tier.demoteIdle();
    expect(tier.peek("room-replayed")).toBeNull();

    // Back from cold: the replay runs here.
    const revived = tier.acquireSync("room-replayed");
    const entry = requireHotEntry(tier, "room-replayed");

    expect(entry.awareness.getStates().has(7777)).toBe(false);
    leaseOf(revived).release();
  });
});

// ─── 2. Cooldown timer + re-arm on release ─────────────────────────────────

describe("cooldown timer", () => {
  it("demotes an unpinned room after cooldownMs, and releasing a lease re-arms it for the next elapse", () => {
    const { tier, environment } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    tier.applySnapshot({
      artifactRoomId: "room-cooldown",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const leaseGrant = tier.acquireSync("room-cooldown");
    requireHotEntry(tier, "room-cooldown");

    // While leased, no cooldown is armed at all — advancing past cooldownMs
    // must not demote a pinned room.
    environment.advanceClock(ARTIFACT_BODY_LEASE_POLICY.cooldownMs);
    expect(tier.peek("room-cooldown")).not.toBeNull();

    // Releasing the lease re-arms the linger timer.
    leaseOf(leaseGrant).release();
    environment.advanceClock(ARTIFACT_BODY_LEASE_POLICY.cooldownMs - 1);
    expect(tier.peek("room-cooldown")).not.toBeNull(); // not yet — one ms short

    environment.advanceClock(1);
    expect(tier.peek("room-cooldown")).toBeNull(); // cooldownMs fully elapsed — demoted

    // Re-materialize (the demoted bytes are retained cold) and re-lease, to
    // prove release RE-ARMS rather than firing once and going inert.
    const secondLeaseGrant = tier.acquireSync("room-cooldown");
    requireHotEntry(tier, "room-cooldown");
    leaseOf(secondLeaseGrant).release();

    environment.advanceClock(ARTIFACT_BODY_LEASE_POLICY.cooldownMs);
    expect(tier.peek("room-cooldown")).toBeNull();
  });
});

// ─── 3. applySnapshot outcomes ──────────────────────────────────────────────

describe("applySnapshot outcomes", () => {
  it('returns "filed-cold" for a room with no lease and no prior replica', () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    const outcome = tier.applySnapshot({
      artifactRoomId: "room-cold",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });

    expect(outcome).toBe("filed-cold");
    expect(tier.peek("room-cold")).toBeNull();
  });

  it('returns "seeded" when a lease was already taken on an unseeded room', () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);

    const leaseGrant = tier.acquireSync("room-seeded");
    expect(tier.peek("room-seeded")).toBeNull(); // materialize() found nothing to bring up

    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");
    const outcome = tier.applySnapshot({
      artifactRoomId: "room-seeded",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });

    expect(outcome).toBe("seeded");
    expect(tier.peek("room-seeded")).not.toBeNull();

    leaseOf(leaseGrant).release();
  });

  it('returns "merged" when a replica already existed from a prior applySnapshot on the same id', () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const leaseGrant = tier.acquireSync("room-merged");

    const first = makeSnapshotBytes("first");
    expect(
      tier.applySnapshot({
        artifactRoomId: "room-merged",
        snapshotBytes: first.bytes,
        hostStateVectorBase64: first.hostStateVectorBase64,
        seed: "full",
        docGuid: null,
      }),
    ).toBe("seeded");

    const second = makeSnapshotBytes("first-and-second");
    const outcome = tier.applySnapshot({
      artifactRoomId: "room-merged",
      snapshotBytes: second.bytes,
      hostStateVectorBase64: second.hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });

    expect(outcome).toBe("merged");
    leaseOf(leaseGrant).release();
  });
});

// ─── 4. materialize returns nothing for a never-seeded room ────────────────

describe("materialize (via acquire) on a never-seeded room", () => {
  it("does not fabricate an empty doc — peek() is null right after acquire()", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);

    const leaseGrant = tier.acquireSync("room-unseeded");

    expect(tier.peek("room-unseeded")).toBeNull();

    // Confirmed by the applySnapshot outcome on the SAME id: "seeded", never
    // "merged" — proving no doc existed before this snapshot.
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");
    expect(
      tier.applySnapshot({
        artifactRoomId: "room-unseeded",
        snapshotBytes: bytes,
        hostStateVectorBase64,
        seed: "full",
        docGuid: null,
      }),
    ).toBe("seeded");

    leaseOf(leaseGrant).release();
  });
});

// ─── 5. Cold awareness frames are bounded and replayed ─────────────────────

describe("cold awareness frames", () => {
  it("retains only the most recent 32 frames and replays them on materialization", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");

    // File the room cold first — recordColdAwareness only extends a room the
    // host has already snapshotted.
    expect(
      tier.applySnapshot({
        artifactRoomId: "room-frames",
        snapshotBytes: bytes,
        hostStateVectorBase64,
        seed: "full",
        docGuid: null,
      }),
    ).toBe("filed-cold");

    // 40 distinct-clientID frames while the room stays cold (no lease taken
    // yet), exceeding COLD_ROOM_AWARENESS_FRAMES (32).
    for (let clientId = 1; clientId <= 40; clientId += 1) {
      tier.applyAwareness("room-frames", remoteAwarenessFrame(clientId));
    }
    expect(tier.peek("room-frames")).toBeNull(); // still cold — no lease taken

    const leaseGrant = tier.acquireSync("room-frames");
    const entry = requireHotEntry(tier, "room-frames");

    // Only the last-32-window's worth of distinct remote clients survived -
    // clientIDs 9..40, not all 40. The replica announces no state of its own.
    expect(entry.awareness.getStates().size).toBe(32);
    expect(entry.awareness.getStates().has(1)).toBe(false); // pushed out
    expect(entry.awareness.getStates().has(8)).toBe(false); // pushed out
    expect(entry.awareness.getStates().has(9)).toBe(true); // start of retained window
    expect(entry.awareness.getStates().has(40)).toBe(true); // most recent

    leaseOf(leaseGrant).release();
  });
});

// ─── 6. dispose() is terminal for DEMAND, not just for resources ────────────

describe("dispose() — the registry's terminal contract", () => {
  it("releases every outstanding lease, clears demand, and refuses later acquisition", () => {
    const { tier } = createHarness();

    // Both lease-bearing arms, because the contract is about every HELD lease
    // and the two arms reach it by different routes: one has a live resource,
    // one is demand on a room with no bytes yet.
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("seeded body");
    const seededGrant = tier.acquireSync("room-granted");
    tier.applySnapshot({
      artifactRoomId: "room-granted",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const grantedAgain = tier.acquireSync("room-granted");
    expect(grantedAgain.kind).toBe("granted");
    const awaitingGrant = tier.acquireSync("room-awaiting");
    expect(awaitingGrant.kind).toBe("awaiting-seed");

    expect(leaseOf(seededGrant).isReleased()).toBe(false);
    expect(leaseOf(awaitingGrant).isReleased()).toBe(false);
    expect(tier.leaseCount("room-granted")).toBe(2);
    expect(tier.leaseCount("room-awaiting")).toBe(1);

    tier.dispose();

    // Every held lease reads as released IMMEDIATELY - no polling, no
    // re-acquire, no walk of a handle list that could have missed one.
    expect(leaseOf(seededGrant).isReleased()).toBe(true);
    expect(leaseOf(grantedAgain).isReleased()).toBe(true);
    expect(leaseOf(awaitingGrant).isReleased()).toBe(true);

    // Demand is gone. A disposed registry still reporting a holder is what a
    // memory accountant and a worker lifecycle would both read as live.
    expect(tier.leaseCount("room-granted")).toBe(0);
    expect(tier.leaseCount("room-awaiting")).toBe(0);
    expect(tier.materializedIds()).toEqual([]);

    // Releasing after dispose is a no-op, not a decrement: the map was cleared
    // wholesale, so a decrement would re-enter a key for a dead registry.
    leaseOf(seededGrant).release();
    leaseOf(awaitingGrant).release();
    expect(tier.leaseCount("room-granted")).toBe(0);

    // And nothing new may be acquired - the one arm that registers no demand.
    expect(tier.acquireSync("room-granted").kind).toBe("unavailable");
    expect(tier.acquireSync("room-fresh").kind).toBe("unavailable");
  });
});

// ─── 7. applySnapshot's doc identity (seed/docGuid) and null-vector handling ─

describe("applySnapshot — doc identity (seed/docGuid) and null-vector watermark handling", () => {
  it('"full" with a CHANGED guid REPLACES the held doc, never splices histories', () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);

    // Seed the room under "guid-a", holding a lease so it materialises.
    const leaseGrant = tier.acquireSync("room-replace");
    const alpha = makeSnapshotBytes("alpha");
    const seedOutcome = tier.applySnapshot({
      artifactRoomId: "room-replace",
      snapshotBytes: alpha.bytes,
      hostStateVectorBase64: alpha.hostStateVectorBase64,
      seed: "full",
      docGuid: "guid-a",
    });
    expect(seedOutcome).toBe("seeded");
    const entryBefore = requireHotEntry(tier, "room-replace");
    // `toJSON()`, not `toString()`: yjs declares `toJSON(): string` on `Y.Text`
    // and does NOT declare `toString`, so the latter resolves to
    // `Object.prototype.toString` in the type system - it happens to work at
    // runtime, which is exactly what makes it worth not relying on.
    expect(entryBefore.doc.getText("body").toJSON()).toBe("alpha");

    // A deleted-and-recreated artifact: same room id, new guid, unrelated
    // content.
    const beta = makeSnapshotBytes("beta");
    const replaceOutcome = tier.applySnapshot({
      artifactRoomId: "room-replace",
      snapshotBytes: beta.bytes,
      hostStateVectorBase64: beta.hostStateVectorBase64,
      seed: "full",
      docGuid: "guid-b",
    });

    // "seeded", not "merged" - the room was torn down and rebuilt, so
    // anything bound to `entryBefore` by reference is now stale and must
    // rebind.
    expect(replaceOutcome).toBe("seeded");
    const entryAfter = requireHotEntry(tier, "room-replace");
    expect(entryAfter).not.toBe(entryBefore);

    // A splice would leave BOTH texts in the doc (interleaved or
    // concatenated). Assert the new content is present AND the old content
    // is explicitly absent - not just that "beta" appears somewhere, which a
    // splice would also satisfy.
    const finalText = entryAfter.doc.getText("body").toJSON();
    expect(finalText).toBe("beta");
    expect(finalText).not.toContain("alpha");

    leaseOf(leaseGrant).release();
  });

  it("merges a full same-GUID seed containing the outstanding edit’s basis", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);

    const leaseGrant = tier.acquireSync("room-merge-same-guid");
    const seed = makeSnapshotBytes("seed-content");
    const seedOutcome = tier.applySnapshot({
      artifactRoomId: "room-merge-same-guid",
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid: "guid-c",
    });
    expect(seedOutcome).toBe("seeded");
    const entry = requireHotEntry(tier, "room-merge-same-guid");

    // Local content added BETWEEN the two snapshots.
    entry.doc.getMap("local-marker").set("kept", "yes");

    const second = new Y.Doc();
    Y.applyUpdate(second, seed.bytes);
    second.getText("body").insert(0, "more-content");
    const outcome = tier.applySnapshot({
      artifactRoomId: "room-merge-same-guid",
      snapshotBytes: Y.encodeStateAsUpdate(second),
      hostStateVectorBase64: encodeDocStateVectorBase64(second),
      seed: "full",
      docGuid: "guid-c",
    });

    second.destroy();
    expect(outcome).toBe("merged");
    expect(tier.peek("room-merge-same-guid")).toBe(entry);
    expect(entry.doc.getMap("local-marker").get("kept")).toBe("yes");

    leaseOf(leaseGrant).release();
  });

  it('a null docGuid never replaces - two "full" snapshots with no stated identity both merge', () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);

    // The legacy `@1` arm's exact call shape: docGuid is null on every call.
    const leaseGrant = tier.acquireSync("room-null-guid");
    const first = makeSnapshotBytes("first-null-guid");
    const seedOutcome = tier.applySnapshot({
      artifactRoomId: "room-null-guid",
      snapshotBytes: first.bytes,
      hostStateVectorBase64: first.hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    expect(seedOutcome).toBe("seeded");
    const entry = requireHotEntry(tier, "room-null-guid");

    entry.doc.getMap("local-marker").set("kept", "yes");

    const second = makeSnapshotBytes("second-null-guid");
    const outcome = tier.applySnapshot({
      artifactRoomId: "room-null-guid",
      snapshotBytes: second.bytes,
      hostStateVectorBase64: second.hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });

    // "merged", the SAME entry survives, and the local edit is intact - the
    // guarantee that the `@1` arm (which never states an identity) is
    // unchanged by the guid-replace rule.
    expect(outcome).toBe("merged");
    expect(tier.peek("room-null-guid")).toBe(entry);
    expect(entry.doc.getMap("local-marker").get("kept")).toBe("yes");

    leaseOf(leaseGrant).release();
  });

  it("hostStateVectorBase64: null does not clear the dirty watermark; a covering vector does", () => {
    const { tier, session } = createHarness();
    trackTierDisposal(tier);

    const seed = makeSnapshotBytes("dirty-seed");
    const leaseGrant = tier.acquireSync("room-null-vector-dirty");
    tier.applySnapshot({
      artifactRoomId: "room-null-vector-dirty",
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const entry = requireHotEntry(tier, "room-null-vector-dirty");

    // Local edit while the room cannot send - the same writable-role gate as
    // the local-divergence pin above, plus `canSendBodyWrites: false` so the
    // edit is queued rather than drained immediately.
    session.state.permissionRole = "owner";
    session.state.canSendBodyWrites = false;
    entry.doc.getMap("dirty-marker").set("edit", "1");

    expect(entry.dirtyWatermarkStateVectorBase64).not.toBeNull();
    expect(tier.hasDivergence()).toBe(true);

    // A snapshot with no watermark proves nothing about what the host has
    // durably seen - it must NOT clear the dirty mark.
    const noVectorResend = makeSnapshotBytes("host-resend-no-vector");
    tier.applySnapshot({
      artifactRoomId: "room-null-vector-dirty",
      snapshotBytes: noVectorResend.bytes,
      hostStateVectorBase64: null,
      seed: "full",
      docGuid: null,
    });

    expect(entry.dirtyWatermarkStateVectorBase64).not.toBeNull();
    expect(tier.hasDivergence()).toBe(true);

    // A snapshot carrying a vector that actually covers the watermark clears
    // it - proving the assertions above are not just a tier that never
    // clears the watermark at all. The covering vector and bytes are the
    // replica's own current full state taken at the same instant, so the
    // diff against them is trivial by construction and the coverage check
    // is unambiguous.
    const coveringVector = encodeDocStateVectorBase64(entry.doc);
    const coveringBytes = Y.encodeStateAsUpdate(entry.doc);
    tier.applySnapshot({
      artifactRoomId: "room-null-vector-dirty",
      snapshotBytes: coveringBytes,
      hostStateVectorBase64: coveringVector,
      seed: "full",
      docGuid: null,
    });

    expect(entry.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(tier.hasDivergence()).toBe(false);

    leaseOf(leaseGrant).release();
  });
});

// ─── 9. the doc-identity fence on INCREMENTAL frames ──────────────────────
//
// `applySnapshot` has always fenced on identity: a stated change REPLACES
// everything held, because a deleted-and-recreated artifact shares no ancestor
// with what this client holds. The incremental frames had no fence at all -
// their guid was dropped one layer up, in `laneBodyTranslationOf`, so nothing
// down here could compare it.
//
// `DocUpdateEvent.docGuid` names the owner of this check in its own words:
// "REQUIRED, and the replica - not the adapter - owns the drop", because
// leaving it off the event "would push a core replica invariant into every
// adapter, where it would be enforced three times and eventually only twice".

describe("incremental frames naming a superseded doc identity", () => {
  it("DROPS an update from the generation a reseed replaced, rather than splicing two histories", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const leaseGrant = tier.acquireSync("room-fence");
    const seed = makeSnapshotBytes("seed content");
    tier.applySnapshot({
      artifactRoomId: "room-fence",
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid: "guid-current",
    });
    const entry = requireHotEntry(tier, "room-fence");
    const seeded = entry.doc.getText("body").toJSON();

    // A delayed `doc-update` from the generation this seed superseded. Its
    // bytes are perfectly valid Yjs - that is exactly the problem. Applied,
    // `Y.applyUpdate` splices two histories that share no ancestor into one
    // document, and no later frame can separate them again.
    tier.applyUpdate(
      "room-fence",
      makeSnapshotBytes("STALE GENERATION").bytes,
      null,
      "guid-superseded",
    );

    // THE REDDENING ASSERTION.
    expect(entry.doc.getText("body").toJSON()).toBe(seeded);

    leaseOf(leaseGrant).release();
  });

  it("APPLIES an update naming the current identity, and one naming none", () => {
    // The two controls, and they are not decoration: a fence that dropped
    // every update, or that dropped every update on the `@1` arm (where no
    // identity is ever stated), would satisfy the pin above completely while
    // making bodies stop updating for everyone.
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const leaseGrant = tier.acquireSync("room-fence-ok");
    const seed = makeSnapshotBytes("seed content");
    tier.applySnapshot({
      artifactRoomId: "room-fence-ok",
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid: "guid-current",
    });
    const entry = requireHotEntry(tier, "room-fence-ok");

    tier.applyUpdate(
      "room-fence-ok",
      makeSnapshotBytes("MATCHING").bytes,
      null,
      "guid-current",
    );
    expect(entry.doc.getText("body").toJSON()).toContain("MATCHING");

    // An unstated identity (`null`) cannot be found to have changed - the same
    // rule `seedReplacesHeldDoc` applies to snapshots.
    tier.applyUpdate(
      "room-fence-ok",
      makeSnapshotBytes("UNSTATED GUID").bytes,
      null,
      null,
    );
    expect(entry.doc.getText("body").toJSON()).toContain("UNSTATED GUID");

    leaseOf(leaseGrant).release();
  });

  it("DROPS a coverage ack from a superseded generation, so it cannot retire the live document's watermark", () => {
    // The quieter loss of the two, and permanent in a way an update is not:
    // coverage retires the dirty watermark, so an ack accepted from a
    // generation the host has replaced marks the CURRENT document's unsent
    // edits as durable when the host has never seen them. They then leave the
    // divergence accounting while existing nowhere but this tab.
    const { tier, session } = createHarness();
    trackTierDisposal(tier);
    const seed = makeSnapshotBytes("seed content");
    const leaseGrant = tier.acquireSync("room-fence-coverage");
    tier.applySnapshot({
      artifactRoomId: "room-fence-coverage",
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid: "guid-current",
    });
    const entry = requireHotEntry(tier, "room-fence-coverage");

    // Same writable-role gate section 8 uses, and for the same reason: the
    // doc-update handler only marks the replica dirty for a role that may
    // write.
    session.state.permissionRole = "owner";
    entry.doc.getText("body").insert(0, "local-edit ");
    expect(entry.dirtyWatermarkStateVectorBase64).not.toBeNull();

    // A vector that COVERS the local edit - so the only thing standing between
    // it and a retired watermark is the identity fence.
    const coveringVector = encodeDocStateVectorBase64(entry.doc);
    tier.applyCoverage(
      "room-fence-coverage",
      coveringVector,
      "guid-superseded",
      undefined,
    );

    // THE REDDENING ASSERTION.
    expect(entry.dirtyWatermarkStateVectorBase64).not.toBeNull();
    expect(tier.hasDivergence()).toBe(true);

    // ...and the same vector under the CURRENT identity does retire it, which
    // is what makes the assertion above about the guid rather than the vector.
    tier.applyCoverage(
      "room-fence-coverage",
      coveringVector,
      "guid-current",
      undefined,
    );
    expect(entry.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(tier.hasDivergence()).toBe(false);

    leaseOf(leaseGrant).release();
  });
});

// ─── 8. applyCoverage retires local divergence on the body lane ───────────

describe("applyCoverage — the body lane's own retirement path for local divergence", () => {
  it("clears divergence only when the coverage vector actually covers the local edit, not merely on any call", () => {
    const { tier, session } = createHarness();
    trackTierDisposal(tier);
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("seed content");

    const leaseGrant = tier.acquireSync("room-coverage");
    tier.applySnapshot({
      artifactRoomId: "room-coverage",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    const entry = requireHotEntry(tier, "room-coverage");

    // Captured BEFORE the local edit below, for the non-covering half at the
    // end of this test — it names a point in the doc's history that does not
    // yet include the edit's own clock advance.
    const preEditVector = encodeDocStateVectorBase64(entry.doc);

    // The same writable-role gate the file's other local-divergence pin uses
    // ("local divergence ... keeps the room hot" above): "owner" is required
    // for the doc-update handler to mark the replica dirty. `canSendBodyWrites`
    // is left at the harness's default `true` (NOT the `false` the null-vector
    // pin uses) so the edit is SENT rather than queued: `applyCoverage` only
    // ever retires the dirty WATERMARK, never a queued `pendingUpdates` entry
    // (that queue drains solely on a reconnect reconcile, via `applySnapshot` -
    // see `clearPendingRoomUpdates`). A queued edit would make this pin
    // unwritable, since `hasDivergence()` would then stay `true` regardless of
    // what vector `applyCoverage` was given.
    session.state.permissionRole = "owner";
    entry.doc.getMap("body").set("local-edit", "1");

    expect(entry.dirtyWatermarkStateVectorBase64).not.toBeNull();
    expect(tier.hasDivergence()).toBe(true);

    // A vector captured BEFORE the edit does not cover it — divergence must
    // survive. This half runs FIRST, while the watermark is still set: once
    // divergence is retired there is nothing left to test a non-covering
    // vector against (an absent watermark reads as trivially "covered"), so
    // running this after the covering half below would make it vacuous — a
    // tier that clears the watermark unconditionally on any `applyCoverage`
    // call would still pass.
    tier.applyCoverage("room-coverage", preEditVector, null, undefined);
    expect(tier.hasDivergence()).toBe(true);
    expect(entry.dirtyWatermarkStateVectorBase64).not.toBeNull();

    // The doc's own CURRENT state vector covers everything written so far,
    // including the local edit — the body lane's `room-coverage` event is the
    // authority stating how much of what this client pushed it now holds.
    // Taken from the replica's own current full state, so the comparison is
    // trivially exact by construction, matching the covering-vector pattern
    // the null-vector pin above already uses for the `@1` `room-update` path.
    const coveringVector = encodeDocStateVectorBase64(entry.doc);
    tier.applyCoverage("room-coverage", coveringVector, null, undefined);

    expect(entry.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(tier.hasDivergence()).toBe(false);

    leaseOf(leaseGrant).release();
  });
});

/**
 * The settle path REFUSES a pinned room — ruling (c).
 *
 * The hot doc's lifetime moved to the main thread, but two of the three pin
 * arms read TIER state (local divergence, remote presence). Rather than copy
 * the predicate across the bridge — where it would be a stale snapshot of an
 * output — the predicate stays with the state it reads and reaches main
 * through the refusal the demote contract already has. One predicate, one
 * owner.
 *
 * The divergence arm is the one with a data-loss cost, and it is still real
 * after the relocation: `flushPending` reads `replicas.get(artifactRoomId)`
 * and RETURNS when the entry is absent, so the reconnect reconcile ships only
 * from a LIVE replica. Settling a divergent room would move exactly those
 * bytes into cold state, where the reconcile never looks — the edits are not
 * dropped loudly, they are filed somewhere nothing reads.
 */
describe("zero-byte carry authority coverage", () => {
  function withUntrackedLiveBatch() {
    const { tier, sent } = createHarness();
    trackTierDisposal(tier);
    const artifactId = "carry-awaiting-authority";
    const docGuid = "same-guid";
    const seed = makeSnapshotBytes("authority");
    tier.acquireSync(artifactId);
    tier.applySnapshot({
      artifactRoomId: artifactId,
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid,
    });
    const entry = requireHotEntry(tier, artifactId);
    // A worker-local edit has a real outstanding batch and no renderer cut.
    entry.doc.getText("body").insert(0, "worker-owned ");
    expect(sent).toHaveLength(1);
    expect(entry.inFlightUpdate).not.toBeNull();
    const request = {
      artifactId,
      docGuid,
      binding: "binding",
      target: { docGuid, attachment: "attachment", hold: "hold" },
      generation: 1,
      attemptId: "attempt",
      update: null,
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(entry.doc)),
    };
    return { tier, entry, seed, request, sent };
  }

  it("applies an unheld carry before ACK and accepts its exact replay after a seed change", async () => {
    const { tier, entry, request, seed, sent } = withUntrackedLiveBatch();
    tier.applyCoverage(
      request.artifactId,
      encodeDocStateVectorBase64(entry.doc),
      request.docGuid,
      undefined,
    );
    const { attemptId: _attemptId, ...requestWithoutAttempt } = request;
    const submissionsBeforeCarry = sent.length;
    const pair = createFakeBridgePair("sync");
    const host = startEpicRuntimeWorkerHost(pair.worker);
    const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
    host.installCore(
      stubCore({
        acceptBodyCarry: (input) => tier.acceptExternalCarry(input, () => true),
      }),
    );
    onTestFinished(() => {
      main.dispose();
      host.shutdown();
    });
    const editor = new Y.Doc();
    onTestFinished(() => editor.destroy());
    Y.applyUpdate(editor, seed.bytes);
    editor.getText("body").insert(0, "external ");
    const update = Y.encodeStateAsUpdate(
      editor,
      Y.encodeStateVector(entry.doc),
    );
    const carry = {
      ...requestWithoutAttempt,
      update,
      admission: "apply",
    } as const;

    await expect(main.call("body/accept-carry", carry, [])).resolves.toEqual({
      admitted: true,
      covered: false,
    });
    expect(entry.doc.getText("body").toJSON()).toContain("external ");
    expect(sent).toHaveLength(submissionsBeforeCarry + 1);

    // A peer edit changes the current seed; exact replay still succeeds because
    // these bytes are already integrated, without submitting another update.
    tier.applyUpdate(
      request.artifactId,
      makeSnapshotBytes("peer edit").bytes,
      null,
      request.docGuid,
    );
    await expect(main.call("body/accept-carry", carry, [])).resolves.toEqual({
      admitted: true,
      covered: false,
    });
    expect(sent).toHaveLength(submissionsBeforeCarry + 1);

    const coverage = main.call(
      "body/accept-carry",
      { ...carry, admission: "coverage" },
      [],
    );
    await vi.waitFor(() => expect(entry.carryWaiters.size).toBe(1));
    expect(sent).toHaveLength(submissionsBeforeCarry + 1);
    tier.applyCoverage(
      request.artifactId,
      encodeDocStateVectorBase64(entry.doc),
      request.docGuid,
      undefined,
    );
    await expect(coverage).resolves.toEqual({ covered: true });
  });

  it("shares a pending equality prepare across one unanswered delivery until the covering ACK", async () => {
    const { tier, entry, request } = withUntrackedLiveBatch();
    const pair = createFakeBridgePair("sync");
    const host = startEpicRuntimeWorkerHost(pair.worker);
    const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
    host.installCore(
      stubCore({
        acceptBodyCarry: (input) => tier.acceptExternalCarry(input, () => true),
      }),
    );
    vi.useFakeTimers();
    onTestFinished(() => {
      main.dispose();
      host.shutdown();
      vi.useRealTimers();
    });
    const preparing = main.call(
      "body/accept-carry",
      { ...request, admission: "prepare" },
      [],
    );
    const pending = entry.pendingCarrySeed;
    expect(pending?.request.attemptId).toBe(request.attemptId);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(pair.fromMain).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(pair.fromMain).toHaveLength(2);
    expect(pair.fromMain[1]?.delivered).toEqual(pair.fromMain[0]?.delivered);
    expect(entry.pendingCarrySeed).toBe(pending);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pair.fromMain).toHaveLength(2);
    expect(pair.fromWorker).toHaveLength(0);
    tier.applyCoverage(
      request.artifactId,
      encodeDocStateVectorBase64(entry.doc),
      request.docGuid,
      undefined,
    );
    await expect(preparing).resolves.toEqual({
      covered: false,
      admitted: true,
    });
    await expect(
      main.call("body/accept-carry", { ...request, admission: "commit" }, []),
    ).resolves.toEqual({ covered: true });
  });

  it("waits through an irrelevant ACK for the exact batch on the same attachment", async () => {
    const { tier, entry, seed, request } = withUntrackedLiveBatch();
    const prepare = { ...request, admission: "prepare" } as const;
    const finished = vi.fn();
    const preparing = tier.acceptExternalCarry(prepare, () => true);
    void preparing.then(finished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    expect(entry.carryAdmission).toBeNull();

    tier.applyCoverage(
      request.artifactId,
      seed.hostStateVectorBase64,
      request.docGuid,
      undefined,
    );
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    expect(entry.carryAdmission).toBeNull();

    tier.applyCoverage(
      request.artifactId,
      encodeDocStateVectorBase64(entry.doc),
      request.docGuid,
      undefined,
    );
    expect(await preparing).toBe(true);
    expect(entry.carryAdmission).toMatchObject({
      attemptId: request.attemptId,
    });
    expect(
      await tier.acceptExternalCarry(
        { ...request, admission: "commit" },
        () => true,
      ),
    ).toBe(true);
  });

  it("cancels a pending exact prepare without consuming the batch it needed", async () => {
    const { tier, entry, request } = withUntrackedLiveBatch();
    const preparing = tier.acceptExternalCarry(
      { ...request, admission: "prepare" },
      () => true,
    );
    await tier.acceptExternalCarry(
      { ...request, admission: "cancel" },
      () => true,
    );
    expect(await preparing).toBe(false);
    expect(entry.inFlightUpdate).not.toBeNull();
    tier.applyCoverage(
      request.artifactId,
      encodeDocStateVectorBase64(entry.doc),
      request.docGuid,
      undefined,
    );
    expect(entry.carryAdmission).toBeNull();
    expect(
      await tier.acceptExternalCarry(
        { ...request, admission: "commit" },
        () => true,
      ),
    ).toBe(false);
  });

  it("waits for the sent batch and the queued continuation on the same attachment", async () => {
    const { tier, entry, seed, request } = withUntrackedLiveBatch();
    const firstVector = encodeDocStateVectorBase64(entry.doc);
    entry.doc.getText("body").insert(0, "queued ");
    expect(entry.pendingUpdates).toHaveLength(1);
    const prepare = {
      ...request,
      admission: "prepare",
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(entry.doc)),
    } as const;
    const finished = vi.fn();
    const preparing = tier.acceptExternalCarry(prepare, () => true);
    void preparing.then(finished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();

    tier.applyCoverage(
      request.artifactId,
      seed.hostStateVectorBase64,
      request.docGuid,
      undefined,
    );
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();

    tier.applyCoverage(
      request.artifactId,
      firstVector,
      request.docGuid,
      undefined,
    );
    await Promise.resolve();
    expect(entry.inFlightUpdate).not.toBeNull();
    expect(entry.pendingUpdates).toHaveLength(0);
    expect(entry.carryAdmission).toBeNull();
    expect(finished).not.toHaveBeenCalled();

    tier.applyCoverage(
      request.artifactId,
      encodeDocStateVectorBase64(entry.doc),
      request.docGuid,
      undefined,
    );
    expect(await preparing).toBe(true);
    expect(entry.carryAdmission).toMatchObject({
      attemptId: request.attemptId,
    });
  });

  it("continues waiting for the frozen seed after a later worker-local edit", async () => {
    const { tier, entry, seed, request } = withUntrackedLiveBatch();
    const firstVector = encodeDocStateVectorBase64(entry.doc);
    entry.doc.getText("body").insert(0, "queued ");
    expect(entry.pendingUpdates).toHaveLength(1);
    const prepare = {
      ...request,
      admission: "prepare",
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(entry.doc)),
    } as const;
    const finished = vi.fn();
    const preparing = tier.acceptExternalCarry(prepare, () => true);
    void preparing.then(finished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();

    tier.applyCoverage(
      request.artifactId,
      seed.hostStateVectorBase64,
      request.docGuid,
      undefined,
    );
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();

    entry.doc.getText("body").insert(0, "later ");
    expect(entry.pendingUpdates).toHaveLength(2);

    tier.applyCoverage(
      request.artifactId,
      firstVector,
      request.docGuid,
      undefined,
    );
    await Promise.resolve();
    expect(entry.inFlightUpdate).not.toBeNull();
    expect(entry.pendingUpdates).toHaveLength(0);
    expect(entry.carryAdmission).toBeNull();
    expect(finished).not.toHaveBeenCalled();

    tier.applyCoverage(
      request.artifactId,
      encodeDocStateVectorBase64(entry.doc),
      request.docGuid,
      undefined,
    );
    expect(await preparing).toBe(true);
    expect(entry.carryAdmission).toMatchObject({
      attemptId: request.attemptId,
    });
  });

  it("binds the continued receipt to the frozen seed through commit", async () => {
    const { tier, entry, request } = withUntrackedLiveBatch();
    const firstVector = encodeDocStateVectorBase64(entry.doc);
    entry.doc.getText("body").delete(0, 1);
    const frozen = {
      ...request,
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(entry.doc)),
    };
    const preparing = tier.acceptExternalCarry(
      { ...frozen, admission: "prepare" },
      () => true,
    );
    entry.doc.getText("body").insert(0, "later ");
    tier.applyCoverage(
      request.artifactId,
      firstVector,
      request.docGuid,
      undefined,
    );
    tier.applyCoverage(
      request.artifactId,
      encodeDocStateVectorBase64(entry.doc),
      request.docGuid,
      undefined,
    );
    expect(await preparing).toBe(true);

    const commit = { ...frozen, admission: "commit" } as const;
    expect(
      await tier.acceptExternalCarry(
        { ...commit, seedSnapshot: Y.encodeSnapshot(Y.snapshot(entry.doc)) },
        () => true,
      ),
    ).toBe(false);
    expect(await tier.acceptExternalCarry(commit, () => true)).toBe(true);
    expect(await tier.acceptExternalCarry(commit, () => true)).toBe(false);
  });
});

// The credit for acknowledged words proved against a seed (`admission:
// "read"`): a read of the served copy, with no role, no write admission and
// no wait, so a read-only successor settles them without a write.
describe("read check of a served copy for acknowledged words", () => {
  function withServedCopy() {
    const harness = createHarness();
    const { tier } = harness;
    trackTierDisposal(tier);
    const artifactId = "carry-read-check";
    const docGuid = "served-guid";
    const seed = makeSnapshotBytes("served words");
    tier.acquireSync(artifactId);
    tier.applySnapshot({
      artifactRoomId: artifactId,
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid,
    });
    const entry = requireHotEntry(tier, artifactId);
    const request = {
      artifactId,
      docGuid,
      binding: "binding",
      target: { docGuid, attachment: "attachment", hold: "hold" },
      generation: 1,
      update: null,
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(entry.doc)),
      admission: "read",
    } as const;
    return { ...harness, entry, request, docGuid };
  }

  it("answers for the proved seed with no writable role and sends nothing", async () => {
    const { tier, session, sent, entry, request } = withServedCopy();
    session.state.permissionRole = null;
    session.state.canSendBodyWrites = false;
    tier.revokeCarryAdmissions(request.artifactId);
    expect(await tier.acceptExternalCarry(request, () => true)).toBe(true);
    // The write-admitted path refuses the same request in the same state.
    const unadmitted = { ...request, admission: undefined };
    expect(await tier.acceptExternalCarry(unadmitted, () => true)).toBe(false);
    expect(sent).toHaveLength(0);
    expect(entry.carryAdmission).toBeNull();
    expect(entry.carryWaiters.size).toBe(0);
    expect(entry.pendingCarrySeed).toBeNull();
  });

  it("refuses at once a seed the served copy does not equal", async () => {
    const { tier, sent, request } = withServedCopy();
    const other = new Y.Doc();
    other.getText("body").insert(0, "a word the copy lacks");
    const seedSnapshot = Y.encodeSnapshot(Y.snapshot(other));
    other.destroy();
    expect(
      await tier.acceptExternalCarry({ ...request, seedSnapshot }, () => true),
    ).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("refuses once a refresh changed the copy after the proof, and answers for the refreshed seed", async () => {
    const { tier, sent, entry, request, docGuid } = withServedCopy();
    tier.applyUpdate(
      request.artifactId,
      makeSnapshotBytes("refreshed").bytes,
      null,
      docGuid,
    );
    expect(await tier.acceptExternalCarry(request, () => true)).toBe(false);
    const refreshed = {
      ...request,
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(entry.doc)),
    };
    expect(await tier.acceptExternalCarry(refreshed, () => true)).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it("refuses another document, and an attachment that is no longer current", async () => {
    const { tier, request } = withServedCopy();
    expect(
      await tier.acceptExternalCarry(
        { ...request, docGuid: "superseded-guid" },
        () => true,
      ),
    ).toBe(false);
    expect(await tier.acceptExternalCarry(request, () => false)).toBe(false);
  });

  it("refuses while the copy holds a local edit no coverage has confirmed", async () => {
    const { tier, entry, request } = withServedCopy();
    entry.doc.getText("body").insert(0, "unconfirmed ");
    const local = {
      ...request,
      seedSnapshot: Y.encodeSnapshot(Y.snapshot(entry.doc)),
    };
    expect(await tier.acceptExternalCarry(local, () => true)).toBe(false);
    expect(entry.pendingCarrySeed).toBeNull();
  });
});

describe("permission-loss fallback receipt fence", () => {
  it.each(["local observer", "queue flush"])(
    "retires the sent batch before clearing it through the %s",
    (fallback) => {
      const { tier, session, sent, revokedBodyReceipts } = createHarness();
      trackTierDisposal(tier);
      const room = "write-before-revocation";
      const seed = makeSnapshotBytes("base");
      tier.acquireSync(room);
      tier.applySnapshot({
        artifactRoomId: room,
        snapshotBytes: seed.bytes,
        hostStateVectorBase64: seed.hostStateVectorBase64,
        seed: "full",
        docGuid: "named-body",
      });
      const entry = requireHotEntry(tier, room);
      const text = entry.doc.getText("body");
      text.insert(text.length, " sent");
      expect(sent).toHaveLength(1);
      expect(entry.inFlightUpdate).not.toBeNull();

      session.state.permissionRole = null;
      if (fallback === "local observer") text.insert(text.length, " revoked");
      else tier.flushPending(room);
      expect(revokedBodyReceipts).toEqual([room]);
      expect(entry.inFlightUpdate).toBeNull();
      expect(entry.pendingUpdates).toEqual([]);
      expect(sent).toHaveLength(1);
    },
  );
});

describe("settleColdState refuses a pinned room", () => {
  const GUID = "guid-settle";

  function seedRoomWithIdentity(
    tier: ArtifactBodyTier,
    artifactRoomId: string,
  ): void {
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");
    tier.applySnapshot({
      artifactRoomId,
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: GUID,
    });
  }

  it("ACCEPTS for an unpinned room, so the refusals below are not vacuous", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    seedRoomWithIdentity(tier, "room-settle-clean");
    leaseOf(tier.acquireSync("room-settle-clean")).release();

    const settlement = tier.settleColdState(
      "room-settle-clean",
      makeSnapshotBytes("hello").bytes,
      GUID,
    );

    expect(settlement.accepted).toBe(true);
  });

  it("refuses with `pinned` while the room holds unacknowledged edits", () => {
    // THE data-loss pin. Ablate the `isPinnedByTierState` guard in
    // `settleColdState` and this goes red - and in production those edits go
    // cold where the reconcile cannot find them.
    const { tier, session } = createHarness();
    trackTierDisposal(tier);
    seedRoomWithIdentity(tier, "room-settle-dirty");
    const grant = tier.acquireSync("room-settle-dirty");
    const entry = requireHotEntry(tier, "room-settle-dirty");
    leaseOf(grant).release(); // divergence is the ONLY remaining arm

    session.state.permissionRole = "owner";
    entry.doc.getMap("body").set("local-edit", "1");
    expect(entry.dirtyWatermarkStateVectorBase64).not.toBeNull();

    const settlement = tier.settleColdState(
      "room-settle-dirty",
      makeSnapshotBytes("hello").bytes,
      GUID,
    );

    // Narrowed by a guard rather than by a ternary on `accepted`: the union's
    // refusal arm is the one that carries `reason`, and reading it through a
    // boolean comparison hides that from both the reader and the compiler.
    if (settlement.accepted) throw new Error("expected a refusal");
    expect(settlement.reason).toBe("pinned");
    // And the room is still live, which is what main relies on when it keeps
    // its own copy and re-arms.
    expect(tier.peek("room-settle-dirty")).not.toBeNull();
  });

  it("refuses with `pinned` while a remote collaborator is present", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    seedRoomWithIdentity(tier, "room-settle-peer");
    leaseOf(tier.acquireSync("room-settle-peer")).release();

    tier.applyAwareness("room-settle-peer", remoteAwarenessFrame(555));

    const settlement = tier.settleColdState(
      "room-settle-peer",
      makeSnapshotBytes("hello").bytes,
      GUID,
    );

    // Narrowed by a guard rather than by a ternary on `accepted`: the union's
    // refusal arm is the one that carries `reason`, and reading it through a
    // boolean comparison hides that from both the reader and the compiler.
    if (settlement.accepted) throw new Error("expected a refusal");
    expect(settlement.reason).toBe("pinned");
  });

  it("settles once the pin clears, so a refusal is a delay and not a wedge", () => {
    // The other half: a refusal that could never resolve would trade the leak
    // the linger fixed for a doc that is never reclaimed at all.
    const { tier } = createHarness();
    trackTierDisposal(tier);
    seedRoomWithIdentity(tier, "room-settle-clears");
    leaseOf(tier.acquireSync("room-settle-clears")).release();

    tier.applyAwareness("room-settle-clears", remoteAwarenessFrame(556));
    expect(
      tier.settleColdState(
        "room-settle-clears",
        makeSnapshotBytes("hello").bytes,
        GUID,
      ).accepted,
    ).toBe(false);

    // The peer leaves.
    const entry = requireHotEntry(tier, "room-settle-clears");
    entry.awareness.getStates().delete(556);

    expect(
      tier.settleColdState(
        "room-settle-clears",
        makeSnapshotBytes("hello").bytes,
        GUID,
      ).accepted,
    ).toBe(true);
  });
});

describe("outbound body updates — the transport's ANSWER decides whether bytes are retained", () => {
  /** A seeded, leased room, ready to take a local edit. */
  function readyRoom(
    harness: TestHarness,
    artifactRoomId: string,
  ): ArtifactBodyReplicaEntry {
    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");
    harness.tier.applySnapshot({
      artifactRoomId,
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    harness.tier.acquireSync(artifactRoomId);
    return requireHotEntry(harness.tier, artifactRoomId);
  }

  /** Every `room-update` payload the transport was handed, in order. */
  function shippedUpdates(harness: TestHarness): readonly Uint8Array[] {
    return harness.delivered
      .filter((request) => request.kind === "room-update")
      .map((request) => request.update);
  }

  /**
   * The keys a fresh doc ends up with after applying `updates` over the same
   * snapshot the room was seeded from.
   *
   * Asserting on CONVERGENCE rather than on frame counts, because that is the
   * property the queue exists to hold: an edit dropped in the middle of a
   * partial flush is not a reordering Yjs absorbs, it is a key that never
   * arrives.
   */
  function keysAfterApplying(updates: readonly Uint8Array[]): string[] {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, makeSnapshotBytes("hello").bytes);
    for (const update of updates) Y.applyUpdate(doc, update);
    const keys = Array.from(doc.getMap("body").keys()).sort();
    doc.destroy();
    return keys;
  }

  it("QUEUES an update the transport refused, even though the SESSION may write", () => {
    // The gap the lane arm opened. Every epic-level fact says "you may write",
    // and the body's own lane refuses anyway - it has no adapter yet, or no
    // `docGuid` because no snapshot has seeded it. `canSendBodyWrites()` cannot
    // see either, so the outcome is the only thing that can.
    const harness = createHarness();
    trackTierDisposal(harness.tier);
    const entry = readyRoom(harness, "room-refused");

    harness.transport.answer = () => ({
      kind: "queued",
      reason: "body-not-seeded",
    });
    entry.doc.getMap("body").set("local-edit", "1");

    // It was ATTEMPTED and REFUSED - this is a transport saying no, not an
    // epic-level gate that held before the call. The two are indistinguishable
    // from the queue's side unless the outcome is read, which is the finding.
    expect(harness.sent).toHaveLength(1);
    expect(shippedUpdates(harness)).toHaveLength(0);

    // THE REDDENING ASSERTION. A `queued` outcome is a statement to the caller
    // that IT must retain the bytes; before this the caller treated the
    // attempt as delivery and kept nothing, so the edit reached the host on no
    // path at all and the next flush had nothing to ship.
    harness.delivered.length = 0;
    harness.transport.answer = () => ({ kind: "sent" });
    harness.tier.flushPending("room-refused");
    expect(keysAfterApplying(shippedUpdates(harness))).toEqual(["local-edit"]);
  });

  it("still treats an ACCEPTED update as sent, so the queue is not a second copy", () => {
    // The control. A tier that queued unconditionally would re-ship every edit
    // on the next flush - worse than the bug, and invisible to the pin above.
    const harness = createHarness();
    trackTierDisposal(harness.tier);
    const entry = readyRoom(harness, "room-accepted");

    entry.doc.getMap("body").set("local-edit", "1");
    expect(shippedUpdates(harness)).toHaveLength(1);

    harness.delivered.length = 0;
    harness.tier.flushPending("room-accepted");
    expect(shippedUpdates(harness)).toHaveLength(0);
  });

  it("re-queues a PARTIALLY refused flush, losing no edit from the middle", () => {
    const harness = createHarness();
    trackTierDisposal(harness.tier);
    const entry = readyRoom(harness, "room-partial");

    // Three edits made while the lane is refusing, so all three are queued.
    harness.transport.answer = () => ({
      kind: "dropped",
      reason: "no-transport",
    });
    entry.doc.getMap("body").set("edit-1", "1");
    entry.doc.getMap("body").set("edit-2", "2");
    entry.doc.getMap("body").set("edit-3", "3");

    // The flush gets exactly one frame through and is refused on the next.
    let accepted = 0;
    harness.transport.answer = () => {
      accepted += 1;
      return accepted <= 1
        ? { kind: "sent" }
        : { kind: "queued", reason: "body-not-seeded" };
    };
    harness.delivered.length = 0;
    harness.tier.flushPending("room-partial");
    const firstPass = shippedUpdates(harness);

    // The lane recovers and the remainder ships.
    harness.transport.answer = () => ({ kind: "sent" });
    harness.delivered.length = 0;
    harness.tier.flushPending("room-partial");
    const secondPass = shippedUpdates(harness);

    // THE REDDENING ASSERTION: all three edits arrive across the two passes.
    // Under a flush that dropped what it could not send, the two refused
    // frames are gone and this reads `["edit-1"]`.
    expect(keysAfterApplying([...firstPass, ...secondPass])).toEqual([
      "edit-1",
      "edit-2",
      "edit-3",
    ]);
  });

  it("stashes a snapshot reconcile the transport refused instead of clearing the queue", () => {
    // The third member of the class, and the one nobody flagged: the merge arm
    // clears `pendingUpdates` on the strength of "the reconcile subsumes it",
    // which is only true once the reconcile has actually gone out.
    const harness = createHarness();
    trackTierDisposal(harness.tier);
    const entry = readyRoom(harness, "room-reconcile");

    harness.transport.answer = () => ({
      kind: "queued",
      reason: "body-not-seeded",
    });
    entry.doc.getMap("body").set("offline-edit", "1");

    // A fresh snapshot lands while the lane is still refusing. The merge arm
    // computes a reconcile that subsumes the queued edit and tries to ship it.
    const merged = makeSnapshotBytes("hello there");
    harness.tier.applySnapshot({
      artifactRoomId: "room-reconcile",
      snapshotBytes: merged.bytes,
      hostStateVectorBase64: merged.hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });

    harness.transport.answer = () => ({ kind: "sent" });
    harness.delivered.length = 0;
    harness.tier.flushPending("room-reconcile");
    expect(keysAfterApplying(shippedUpdates(harness))).toContain(
      "offline-edit",
    );
  });

  it("sends three queued edits together after the real in-flight receipt", () => {
    const harness = createHarness();
    trackTierDisposal(harness.tier);
    const artifactRoomId = "room-coalesced-ack";
    const docGuid = "guid-coalesced-ack";
    const seed = makeSnapshotBytes("hello");
    harness.tier.applySnapshot({
      artifactRoomId,
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid,
    });
    harness.tier.acquireSync(artifactRoomId);
    const entry = requireHotEntry(harness.tier, artifactRoomId);
    const authority = new Y.Doc();
    Y.applyUpdate(authority, seed.bytes);

    entry.doc.getMap("body").set("edit-1", "one");
    const firstBatch = shippedUpdates(harness).at(0);
    if (firstBatch === undefined) {
      throw new Error("expected the first body update to be accepted");
    }
    Y.applyUpdate(authority, firstBatch);

    entry.doc.getMap("body").set("edit-2", "two");
    entry.doc.getMap("body").set("edit-3", "three");
    entry.doc.getMap("body").set("edit-4", "four");
    expect(shippedUpdates(harness)).toHaveLength(1);

    // The receiver applies the actual first batch before reporting its
    // coverage vector; the three later edits are not in that ACK.
    harness.tier.applyCoverage(
      artifactRoomId,
      encodeDocStateVectorBase64(authority),
      docGuid,
      undefined,
    );
    const acceptedAfterFirstAck = shippedUpdates(harness);
    expect(acceptedAfterFirstAck).toHaveLength(2);
    const coalescedBatch = acceptedAfterFirstAck.at(1);
    if (coalescedBatch === undefined) {
      throw new Error("expected one coalesced follow-up body update");
    }
    Y.applyUpdate(authority, coalescedBatch);

    // The first receipt covers only edit-1. The next delivery must carry every
    // later edit so one matching coverage ACK can retire them together.
    const authorityBody = authority.getMap("body");
    expect(authorityBody.get("edit-2"), "the batch carries edit-2").toBe("two");
    expect(authorityBody.get("edit-3"), "the batch carries edit-3").toBe(
      "three",
    );
    expect(authorityBody.get("edit-4"), "the batch carries edit-4").toBe(
      "four",
    );

    harness.tier.applyCoverage(
      artifactRoomId,
      encodeDocStateVectorBase64(authority),
      docGuid,
      undefined,
    );
    expect(shippedUpdates(harness)).toHaveLength(2);
    expect(entry.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(harness.tier.hasDivergence()).toBe(false);
    authority.destroy();
  });

  it("retires a delete-only receipt with explicit unchanged-vector coverage", () => {
    const harness = createHarness();
    trackTierDisposal(harness.tier);
    const artifactRoomId = "room-delete-only-ack";
    const docGuid = "guid-delete-only-ack";
    const seedDoc = new Y.Doc();
    seedDoc.getMap("body").set("delete-me", "present");
    const seedBytes = Y.encodeStateAsUpdate(seedDoc);
    const seedVector = encodeDocStateVectorBase64(seedDoc);
    harness.tier.applySnapshot({
      artifactRoomId,
      snapshotBytes: seedBytes,
      hostStateVectorBase64: seedVector,
      seed: "full",
      docGuid,
    });
    harness.tier.acquireSync(artifactRoomId);
    const entry = requireHotEntry(harness.tier, artifactRoomId);
    const authority = new Y.Doc();
    Y.applyUpdate(authority, seedBytes);
    const beforeDeleteVector = encodeDocStateVectorBase64(entry.doc);

    entry.doc.getMap("body").delete("delete-me");
    expect(encodeDocStateVectorBase64(entry.doc)).toBe(beforeDeleteVector);
    const deleteOnlyBatch = shippedUpdates(harness).at(0);
    if (deleteOnlyBatch === undefined) {
      throw new Error("expected the delete-only body update to be accepted");
    }
    Y.applyUpdate(authority, deleteOnlyBatch);
    expect(authority.getMap("body").has("delete-me")).toBe(false);
    expect(encodeDocStateVectorBase64(authority)).toBe(beforeDeleteVector);

    harness.tier.applyCoverage(
      artifactRoomId,
      encodeDocStateVectorBase64(authority),
      docGuid,
      undefined,
    );

    expect(entry.inFlightUpdate).toBeNull();
    expect(entry.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(harness.tier.hasDivergence()).toBe(false);
    expect(shippedUpdates(harness)).toHaveLength(1);
    seedDoc.destroy();
    authority.destroy();
  });
});

describe("atomic named body admission", () => {
  it.each(["insert", "delete"] as const)(
    "requires current seed evidence to cover a reflected %s",
    (kind) => {
      const covered = vi.fn();
      const tier = createArtifactBodyTier({
        environment: createFakeEnvironment(),
        session: createFakeSession(),
        send: () => ({ kind: "sent" }),
        onDivergenceChanged: () => undefined,
        onBodyCutCoverage: covered,
        isDisposed: () => false,
        budget: null,
      });
      trackTierDisposal(tier);
      const room = "room-authority-reseed";
      const docGuid = "same-guid";
      const seed = makeSnapshotBytes("original body");
      const staleSnapshot = {
        artifactRoomId: room,
        snapshotBytes: seed.bytes,
        hostStateVectorBase64: seed.hostStateVectorBase64,
        seed: "full",
        docGuid,
      } as const;
      tier.acquireSync(room);
      tier.applySnapshot(staleSnapshot);
      const attachment = tier.statedAttachment(room);
      if (attachment === null) throw new Error("Expected an attachment");

      const editor = new Y.Doc();
      try {
        Y.applyUpdate(editor, seed.bytes);
        const beforeEdit = Y.encodeStateVector(editor);
        const text = editor.getText("body");
        if (kind === "delete") text.delete(0, "original ".length);
        else text.insert(text.length, " appended");
        const update = Y.encodeStateAsUpdate(editor, beforeEdit);
        expect(
          tier.admitLocalEdit(room, {
            attachment,
            binding: "original-binding",
            docGuid,
            localSequence: 1,
            update,
          }),
        ).toBe("worker-owned");
        tier.applyUpdate(room, update, null, docGuid);
        expect(covered).not.toHaveBeenCalled();

        tier.applySnapshot(staleSnapshot);
        expect(covered).not.toHaveBeenCalled();

        const hostVector = encodeDocStateVectorBase64(editor);
        const delta = Y.encodeStateAsUpdate(
          editor,
          Y.encodeStateVector(editor),
        );
        expect(Y.decodeUpdate(delta).structs).toEqual([]);
        if (kind === "delete") {
          expect(hostVector).toBe(seed.hostStateVectorBase64);
          // Same vector without the delete set cannot settle the operation.
          tier.applySnapshot({
            ...staleSnapshot,
            seed: "delta-against-offer",
            snapshotBytes: Uint8Array.of(0, 0),
          });
          expect(covered).not.toHaveBeenCalled();
        }
        tier.applySnapshot({
          ...staleSnapshot,
          seed: "delta-against-offer",
          snapshotBytes: delta,
          hostStateVectorBase64: hostVector,
        });
        expect(covered).toHaveBeenCalledExactlyOnceWith({
          docKey: room,
          binding: "original-binding",
          sequences: [1],
        });
      } finally {
        editor.destroy();
      }
    },
  );

  it.each(["ack", "full reseed after eviction"] as const)(
    "retains the exact read-only basis until %s covers the replay batch",
    (delivery) => {
      const { tier, sent } = createHarness();
      trackTierDisposal(tier);
      const room = "read-only-basis";
      const docGuid = "same-guid";
      const seed = makeSnapshotBytes("body");
      const reseed = () =>
        tier.applySnapshot({
          artifactRoomId: room,
          snapshotBytes: seed.bytes,
          hostStateVectorBase64: seed.hostStateVectorBase64,
          seed: "full",
          docGuid,
        });
      tier.acquireSync(room);
      reseed();
      const live = requireHotEntry(tier, room);
      const initialAttachment = tier.statedAttachment(room);
      if (initialAttachment === null) throw new Error("expected an attachment");
      tier.noteOfferedAttachment(room, initialAttachment);

      reseed();
      expect(tier.readOwedSources(room)).toEqual([]);
      const sourceAttachment = tier.statedAttachment(room);
      if (sourceAttachment === null) throw new Error("expected an attachment");
      tier.noteOfferedAttachment(room, sourceAttachment);
      tier.noteRefusedReadOnlyEdit(room, initialAttachment);
      tier.noteRefusedReadOnlyEdit(room, sourceAttachment);
      tier.noteRefusedReadOnlyEdit(room, sourceAttachment);

      reseed();
      const target = requireHotEntry(tier, room);
      const targetAttachment = tier.statedAttachment(room);
      if (targetAttachment === null) throw new Error("expected an attachment");
      expect(target).toBe(live);
      expect(targetAttachment).not.toBe(sourceAttachment);
      const sources = tier.readOwedSources(room);
      expect(sources).toHaveLength(1);
      const source = sources.at(0);
      if (source === undefined) throw new Error("expected a retained basis");
      expect(source.sourceAttachment).toBe(sourceAttachment);
      expect(source.baseUpdate).toEqual(seed.bytes);
      expect(source.localUpdate).toEqual(seed.bytes);
      expect(tier.hasDivergence()).toBe(false);
      expect(sent).toHaveLength(0);

      const editor = new Y.Doc();
      try {
        Y.applyUpdate(editor, source.baseUpdate);
        const basis = Y.encodeStateVector(editor);
        const body = editor.getText("body");
        body.insert(body.length, " queued edit");
        const update = Y.encodeStateAsUpdate(editor, basis);
        expect(
          tier.admitReplay(
            room,
            {
              id: "read-only-replay",
              target: { docGuid, attachment: targetAttachment, hold: "hold" },
              sources: [
                {
                  cutId: source.cutId,
                  throughLocalSequence: source.includedLocalSequence,
                },
              ],
              rendererSequences: [1],
              rendererUpdates: [
                { cutId: source.cutId, sequences: [1], update },
              ],
              placement: { kind: "write" },
            },
            update,
            undefined,
          ),
        ).toBe("worker-owned");
        expect(sent).toHaveLength(1);
        expect(tier.hasDivergence()).toBe(true);

        if (delivery === "ack") {
          tier.applyCoverage(
            room,
            encodeDocStateVectorBase64(editor),
            docGuid,
            undefined,
          );
          expect(tier.readOwedSources(room)).toEqual([]);
          expect(tier.hasDivergence()).toBe(false);
        } else {
          tier.destroyAll(true);
          expect(tier.holdsNamedBody()).toBe(true);
          reseed();
          const rotated = tier
            .readOwedSources(room)
            .find(
              (item) =>
                item.sourceAttachment === sourceAttachment &&
                item.includedLocalSequence === 1,
            );
          if (rotated === undefined)
            throw new Error(
              "The stale seed must leave the original renderer tail owed",
            );
          tier.applySnapshot({
            artifactRoomId: room,
            docGuid,
            seed: "full",
            snapshotBytes: Y.encodeStateAsUpdate(editor),
            hostStateVectorBase64: encodeDocStateVectorBase64(editor),
          });
          expect(
            tier.readOwedSources(room).map((item) => item.cutId),
          ).not.toContain(rotated.cutId);
        }
      } finally {
        editor.destroy();
      }
    },
  );

  it.each(["ordinary", "replay"])(
    "refuses a mixed %s update without integrating or queuing any part",
    (kind) => {
      const harness = createHarness();
      const { tier } = harness;
      trackTierDisposal(tier);
      const room = "mixed-update";
      const docGuid = "named-cut";
      const seed = makeSnapshotBytes("base");
      tier.acquireSync(room);
      tier.applySnapshot({
        artifactRoomId: room,
        snapshotBytes: seed.bytes,
        hostStateVectorBase64: seed.hostStateVectorBase64,
        seed: "full",
        docGuid,
      });
      const attachment = tier.statedAttachment(room);
      if (attachment === null) throw new Error("expected a named attachment");

      const donor = new Y.Doc();
      const independent = new Y.Doc();
      const control = new Y.Doc();
      try {
        const text = donor.getText("body");
        text.insert(0, "missing predecessor");
        const predecessor = Y.encodeStateAsUpdate(donor);
        const predecessorClock = Y.encodeStateVector(donor);
        text.insert(text.length, " withheld tail");
        const unresolved = Y.encodeStateAsUpdate(donor, predecessorClock);
        independent.getText("body").insert(0, "independent part");
        const mixed = Y.mergeUpdates([
          unresolved,
          Y.encodeStateAsUpdate(independent),
        ]);

        // Applying this input directly demonstrates Yjs's partial integration.
        Y.applyUpdate(control, seed.bytes);
        Y.applyUpdate(control, mixed);
        expect(control.getText("body").toJSON()).toContain("independent part");
        expect(control.store.pendingStructs).not.toBeNull();

        const entry = requireHotEntry(tier, room);
        const before = Y.encodeStateAsUpdate(entry.doc);
        const admit = () =>
          kind === "ordinary"
            ? tier.admitLocalEdit(room, {
                docGuid,
                attachment,
                update: mixed,
                localSequence: 1,
              })
            : tier.admitReplay(
                room,
                {
                  id: "mixed-replay",
                  target: { docGuid, attachment, hold: "hold" },
                  placement: { kind: "write" },
                  sources: [],
                  rendererSequences: [1],
                },
                mixed,
                undefined,
              );
        expect(admit()).toBe("refused");
        expect(Y.encodeStateAsUpdate(entry.doc)).toEqual(before);
        expect(entry.doc.store.pendingStructs).toBeNull();
        expect(entry.doc.store.pendingDs).toBeNull();
        expect(harness.sent).toHaveLength(0);
        expect(tier.hasDivergence()).toBe(false);

        // Later authority input must not integrate anything the worker refused.
        tier.applyUpdate(room, predecessor, null, docGuid);
        expect(entry.doc.getText("body").toJSON()).not.toContain(
          "withheld tail",
        );
        expect(entry.doc.getText("body").toJSON()).not.toContain(
          "independent part",
        );
        expect(harness.sent).toHaveLength(0);

        expect(admit()).toBe("worker-owned");
        expect(entry.doc.getText("body").toJSON()).toContain("withheld tail");
        expect(entry.doc.getText("body").toJSON()).toContain(
          "independent part",
        );
        expect(harness.sent).toHaveLength(1);
      } finally {
        donor.destroy();
        independent.destroy();
        control.destroy();
      }
    },
  );
  it("rejects a malformed carry and retains each accepted edit across eviction", () => {
    const { tier, sent } = createHarness();
    trackTierDisposal(tier);
    const room = "malformed-carried-subset";
    const sourceSeed = makeSnapshotBytes("source");
    const targetSeed = makeSnapshotBytes("target");
    tier.acquireSync(room);
    tier.applySnapshot({
      artifactRoomId: room,
      snapshotBytes: sourceSeed.bytes,
      hostStateVectorBase64: sourceSeed.hostStateVectorBase64,
      seed: "full",
      docGuid: "source-guid",
    });
    const sourceAttachment = tier.statedAttachment(room);
    if (sourceAttachment === null)
      throw new Error("expected a source attachment");

    const sourceEditor = new Y.Doc();
    const targetEditor = new Y.Doc();
    try {
      Y.applyUpdate(sourceEditor, sourceSeed.bytes);
      const sourceText = sourceEditor.getText("body");
      const beforeEdit = Y.encodeStateVector(sourceEditor);
      sourceText.insert(sourceText.length, " worker edit");
      expect(
        tier.admitLocalEdit(room, {
          docGuid: "source-guid",
          attachment: sourceAttachment,
          update: Y.encodeStateAsUpdate(sourceEditor, beforeEdit),
          localSequence: 1,
        }),
      ).toBe("worker-owned");

      const beforeTail = Y.encodeStateVector(sourceEditor);
      sourceText.insert(sourceText.length, " renderer tail");
      const tail = Y.encodeStateAsUpdate(sourceEditor, beforeTail);
      tier.applySnapshot({
        artifactRoomId: room,
        snapshotBytes: targetSeed.bytes,
        hostStateVectorBase64: targetSeed.hostStateVectorBase64,
        seed: "full",
        docGuid: "target-guid",
      });
      const targetAttachment = tier.statedAttachment(room);
      const sources = tier.readOwedSources(room);
      const cut = sources.at(0);
      if (targetAttachment === null || cut === undefined) {
        throw new Error("expected a target attachment and the archived source");
      }

      Y.applyUpdate(targetEditor, targetSeed.bytes);
      const targetText = targetEditor.getText("body");
      const beforePlacement = Y.encodeStateVector(targetEditor);
      targetText.insert(targetText.length, " worker edit renderer tail");
      const placed = Y.encodeStateAsUpdate(targetEditor, beforePlacement);
      const entry = requireHotEntry(tier, room);
      const before = Y.encodeStateAsUpdate(entry.doc);
      const sentBefore = sent.length;
      const admit = (carriedUpdate: Uint8Array) =>
        tier.admitReplay(
          room,
          {
            id: "cutless-tail",
            target: {
              docGuid: "target-guid",
              attachment: targetAttachment,
              hold: "hold",
            },
            sources: [
              {
                cutId: cut.cutId,
                throughLocalSequence: cut.includedLocalSequence,
              },
            ],
            rendererSequences: [2],
            rendererUpdates: [
              { cutId: cut.cutId, sequences: [2], update: tail },
            ],
            placement: { kind: "write", carriedUpdate },
          },
          placed,
          undefined,
        );
      expect(() => admit(Uint8Array.of(255))).toThrow();
      expect(Y.encodeStateAsUpdate(entry.doc)).toEqual(before);
      expect(entry.inFlightUpdate).toBeNull();
      expect(sent).toHaveLength(sentBefore);
      expect(tier.readOwedSources(room)).toEqual(sources);

      expect(admit(placed)).toBe("worker-owned");
      expect(entry.doc.getText("body").toJSON()).toBe(
        "target worker edit renderer tail",
      );
      expect(sent).toHaveLength(sentBefore + 1);
      tier.destroyAll(true);
      tier.applySnapshot({
        artifactRoomId: room,
        snapshotBytes: targetSeed.bytes,
        hostStateVectorBase64: targetSeed.hostStateVectorBase64,
        seed: "full",
        docGuid: "target-guid",
      });
      const original = tier
        .readOwedSources(room)
        .filter((source) => source.sourceDocGuid === "source-guid");
      expect(
        original.map(({ includedLocalSequence }) => includedLocalSequence),
      ).toEqual([1, 2]);
      const [first, second] = original;
      expect(first.cutId).toBe(cut.cutId);
      expect(second.cutId).not.toBe(cut.cutId);
      expect(second.workerUpdate).toEqual(tail);
      const recovered = new Y.Doc();
      try {
        for (const source of original)
          Y.applyUpdate(recovered, source.localUpdate);
        expect(recovered.getText("body").toJSON()).toBe(
          "source worker edit renderer tail",
        );
      } finally {
        recovered.destroy();
      }
    } finally {
      sourceEditor.destroy();
      targetEditor.destroy();
    }
  });
});

describe("settleColdState's no-op shadow stays stable", () => {
  const GUID = "guid-no-op-settle";
  const ROOM = "room-no-op-settle";

  function seedRoom(tier: ArtifactBodyTier): {
    entry: ArtifactBodyReplicaEntry;
    release: () => void;
  } {
    const seed = makeSnapshotBytes("cache survives settle");
    tier.applySnapshot({
      artifactRoomId: ROOM,
      snapshotBytes: seed.bytes,
      hostStateVectorBase64: seed.hostStateVectorBase64,
      seed: "full",
      docGuid: GUID,
    });
    const grant = tier.acquireSync(ROOM);
    return {
      entry: requireHotEntry(tier, ROOM),
      release: () => leaseOf(grant).release(),
    };
  }

  it("preserves the named shadow when identical held bytes settle", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { entry, release } = seedRoom(tier);
    const coveredBeforeSettle = entry.coveredDoc;

    const sameHeldUpdate = Y.encodeStateAsUpdate(entry.doc);
    const settlement = tier.settleColdState(ROOM, sameHeldUpdate, GUID);
    expect(settlement.accepted).toBe(true);

    // Settlement must preserve the covered cut already named by this entry.
    expect(entry.coveredDoc).toBe(coveredBeforeSettle);
    expect(entry.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(tier.hasDivergence()).toBe(false);

    release();
    tier.demoteIdle();
    expect(tier.peek(ROOM)).toBeNull();
    const rematerialized = tier.acquireSync(ROOM);
    expect(rematerialized.kind).toBe("granted");
    expect(requireHotEntry(tier, ROOM).doc.getText("body").toJSON()).toBe(
      "cache survives settle",
    );
  });

  it("preserves an existing no-op shadow without dirtying or changing cached bytes", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const { entry, release } = seedRoom(tier);
    entry.doc.transact(() => undefined);
    const priorShadow = entry.coveredDoc;
    if (priorShadow === null) {
      throw new Error("expected the no-op transaction to capture a shadow");
    }
    expect(entry.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(tier.hasDivergence()).toBe(false);

    const settlement = tier.settleColdState(
      ROOM,
      Y.encodeStateAsUpdate(entry.doc),
      GUID,
    );
    expect(settlement.accepted).toBe(true);
    expect(entry.coveredDoc).toBe(priorShadow);
    expect(entry.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(tier.hasDivergence()).toBe(false);

    release();
    tier.demoteIdle();
    expect(tier.peek(ROOM)).toBeNull();
    tier.acquireSync(ROOM);
    expect(requireHotEntry(tier, ROOM).doc.getText("body").toJSON()).toBe(
      "cache survives settle",
    );
  });
});

describe("dispose clears archived source docs", () => {
  it("releases replay state archived under an old document GUID", () => {
    const { tier } = createHarness();
    trackTierDisposal(tier);
    const artifactRoomId = "room-dispose-replay-archive";
    const oldGuid = "guid-before-archive";
    const newGuid = "guid-after-archive";
    const oldSeed = makeSnapshotBytes("old body");
    tier.applySnapshot({
      artifactRoomId,
      snapshotBytes: oldSeed.bytes,
      hostStateVectorBase64: oldSeed.hostStateVectorBase64,
      seed: "full",
      docGuid: oldGuid,
    });
    tier.acquireSync(artifactRoomId);
    const oldEntry = requireHotEntry(tier, artifactRoomId);
    oldEntry.doc.getText("body").insert(0, "local ");

    const newSeed = makeSnapshotBytes("new body");
    tier.applySnapshot({
      artifactRoomId,
      snapshotBytes: newSeed.bytes,
      hostStateVectorBase64: newSeed.hostStateVectorBase64,
      seed: "full",
      docGuid: newGuid,
    });
    expect(tier.readReplaySource(artifactRoomId, oldGuid)).not.toBeNull();

    tier.dispose();

    // Archived replay state only survives a live replacement. Terminal
    // disposal ends that owner, including the old-generation local cut.
    expect(
      tier.readReplaySource(artifactRoomId, oldGuid) === null,
      "dispose removes the archived old-GUID replay source",
    ).toBe(true);
    expect(tier.statedDocGuid(artifactRoomId)).toBeNull();
    expect(tier.hasDivergence()).toBe(false);
  });
});

describe("hot-growth accounting survives a transport that TRANSFERS the update", () => {
  it("measures the update before handing it over, not after", () => {
    // The runtime can live in a worker, and the outbound frame then crosses the
    // bridge by `postMessage` with a transfer list. `takeBytesForTransfer`
    // MOVES the backing `ArrayBuffer` rather than copying it whenever the view
    // owns all of it - which a Yjs update does - so the sender's view detaches
    // synchronously and reads `byteLength === 0` rather than throwing.
    //
    // Reproduced here with a real `structuredClone` transfer rather than a
    // stub that returns zero, so the pin fails for the reason production would.
    const charges: number[] = [];
    const budget: HotDocBudgetSink = {
      settle: () => undefined,
      settleCold: () => undefined,
      release: () => undefined,
      chargeProvisional: (_artifactRoomId, bytes) => {
        charges.push(bytes);
      },
    };
    let ownedItsWholeBuffer = false;
    const tier = createArtifactBodyTier({
      environment: createFakeEnvironment(),
      session: createFakeSession(),
      send: (request) => {
        if (request.kind === "room-update") {
          const { update } = request;
          const buffer = update.buffer;
          // The precondition the transfer path turns on. Recorded rather than
          // assumed: if a future Yjs hands back a VIEW into a larger buffer,
          // `takeBytesForTransfer` copies instead and this pin would go
          // vacuously green - so the assertion below fails loudly instead.
          ownedItsWholeBuffer =
            buffer instanceof ArrayBuffer &&
            update.byteOffset === 0 &&
            update.byteLength === buffer.byteLength;
          if (ownedItsWholeBuffer && buffer instanceof ArrayBuffer) {
            structuredClone(update, { transfer: [buffer] });
          }
        }
        return { kind: "sent" };
      },
      onDivergenceChanged: () => undefined,
      isDisposed: () => false,
      budget,
    });
    trackTierDisposal(tier);

    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");
    tier.applySnapshot({
      artifactRoomId: "room-transfer",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    tier.acquireSync("room-transfer");
    charges.length = 0;

    requireHotEntry(tier, "room-transfer")
      .doc.getMap("body")
      .set("local-edit", "1");

    expect(ownedItsWholeBuffer).toBe(true);
    // THE REDDENING ASSERTION. Measured after the send, this is 0: the room
    // records no growth at all, so an actively edited body can grow past the
    // hot budget without ever becoming an eviction candidate.
    expect(charges).toHaveLength(1);
    expect(charges[0]).toBeGreaterThan(0);
  });

  it("copies before transfer so a later Yjs observer can still read the shared update", () => {
    let transferred = false;
    let transferredUpdate: Uint8Array | null = null;
    let laterObserverUpdate: Uint8Array | null = null;
    const tier = createArtifactBodyTier({
      environment: createFakeEnvironment(),
      session: createFakeSession(),
      send: (request) => {
        if (request.kind === "room-update") {
          transferredUpdate = request.update;
          const buffer = request.update.buffer;
          if (
            buffer instanceof ArrayBuffer &&
            request.update.byteOffset === 0 &&
            request.update.byteLength === buffer.byteLength
          ) {
            structuredClone(request.update, { transfer: [buffer] });
            transferred = true;
          }
        }
        return { kind: "sent" };
      },
      onDivergenceChanged: () => undefined,
      isDisposed: () => false,
      budget: null,
    });
    trackTierDisposal(tier);

    const { bytes, hostStateVectorBase64 } = makeSnapshotBytes("hello");
    tier.applySnapshot({
      artifactRoomId: "room-two-holders",
      snapshotBytes: bytes,
      hostStateVectorBase64,
      seed: "full",
      docGuid: null,
    });
    tier.acquireSync("room-two-holders");
    const entry = requireHotEntry(tier, "room-two-holders");

    // This observer is attached AFTER the tier's outbound observer. It sees
    // the same Yjs-owned update, not a second synthetic callback invocation.
    entry.doc.on("update", (update) => {
      expect(transferred).toBe(true);
      laterObserverUpdate = update;
      const readableUpdate = update.slice();
      const replay = new Y.Doc();
      Y.applyUpdate(replay, readableUpdate);
      expect(replay.getMap("body").get("local-edit")).toBe("1");
      replay.destroy();
    });
    entry.doc.getMap("body").set("local-edit", "1");

    expect(transferredUpdate).not.toBeNull();
    expect(laterObserverUpdate).not.toBeNull();
    // Compare identity as a boolean. Passing the detached outbound view into a
    // matcher makes Vitest's failure-message formatter iterate its bytes,
    // which throws before the identity result can be reported.
    expect(Object.is(laterObserverUpdate, transferredUpdate)).toBe(false);
  });
});

it.each([true, false])(
  "settles a reset transport copy only when the same-GUID full seed contains the deletion (covered=%s)",
  async (coversDeletion) => {
    const { tier, sent } = createHarness();
    trackTierDisposal(tier);
    const room = "reset-transport-copy";
    const docGuid = "regranted-guid";
    const server = new Y.Doc();
    onTestFinished(() => server.destroy());
    const body = server.getText("body");
    body.insert(0, "hello old");
    const initial = Y.encodeStateAsUpdate(server);
    const vector = encodeDocStateVectorBase64(server);
    const receive = (bytes: Uint8Array) =>
      tier.applySnapshot({
        artifactRoomId: room,
        docGuid,
        seed: "full",
        snapshotBytes: bytes,
        hostStateVectorBase64: vector,
      });
    tier.acquireSync(room);
    receive(initial);
    const originalSeed = Y.encodeSnapshot(Y.snapshot(server));
    body.delete(5, 4);
    const deletion = Y.encodeStateAsUpdate(
      server,
      Y.encodeStateVectorFromUpdate(initial),
    );
    expect(encodeDocStateVectorBase64(server)).toBe(vector);
    const offer = () => {
      const attachment = tier.statedAttachment(room);
      if (attachment === null)
        throw new Error("expected the serving attachment");
      return tier.acceptExternalCarry(
        {
          artifactId: room,
          docGuid,
          binding: "outgoing-binding",
          target: { docGuid, attachment, hold: "held-editor" },
          generation: 1,
          seedSnapshot: originalSeed,
          update: deletion,
        },
        () => tier.statedAttachment(room) === attachment,
      );
    };
    const first = offer();
    expect(sent).toHaveLength(1);
    tier.invalidate(room, true);
    expect(await first).toBe(false);
    receive(coversDeletion ? Y.encodeStateAsUpdate(server) : initial);
    expect(sent).toHaveLength(1);
    expect(tier.encodeColdState(room)?.workerOwesBodyWork).toBeUndefined();
    expect(tier.readCarryManifest({ artifactId: room }).bodies).toHaveLength(0);
    expect(tier.hasDivergence()).toBe(!coversDeletion);
    if (!coversDeletion) {
      const resend = offer();
      expect(sent).toHaveLength(2);
      tier.applyCoverage(room, vector, docGuid, undefined);
      expect(await resend).toBe(true);
    }
    expect(tier.hasDivergence()).toBe(false);
    const covered = tier.encodeCoveredBody(room);
    if (covered === null) throw new Error("expected the covered body");
    const saved = new Y.Doc();
    onTestFinished(() => saved.destroy());
    Y.applyUpdate(saved, covered);
    expect(saved.getText("body").toJSON()).toBe("hello");
  },
);

it.each(["insertion", "delete only"] as const)(
  "reads a same-GUID full rollback as current authority before reconciliation ACK (%s)",
  async (change) => {
    const harness = createHarness();
    const { tier } = harness;
    trackTierDisposal(tier);
    const room = "synthetic-rollback-room";
    const docGuid = "synthetic-rollback-guid";
    const server = new Y.Doc();
    onTestFinished(() => server.destroy());
    server.getText("body").insert(0, "start");
    const before = Y.encodeStateAsUpdate(server);
    const rollback = new Y.Doc();
    onTestFinished(() => rollback.destroy());
    Y.applyUpdate(rollback, before);

    if (change === "insertion") server.getText("body").insert(5, " saved");
    else server.getText("body").delete(0, 1);
    const coveredBefore = Y.snapshot(server);
    const savedText = server.getText("body").toJSON();
    const lease = leaseOf(tier.acquireSync(room));
    onTestFinished(() => lease.release());
    const seed = (doc: Y.Doc) =>
      tier.applySnapshot({
        artifactRoomId: room,
        docGuid,
        seed: "full",
        snapshotBytes: Y.encodeStateAsUpdate(doc),
        hostStateVectorBase64: encodeDocStateVectorBase64(doc),
      });
    seed(server);
    const oldResident = requireHotEntry(tier, room).doc;
    const initial = tier.encodeCoveredBody(room);
    if (initial === null) throw new Error("Expected initial authority");
    expect(initial).toEqual(Y.encodeStateAsUpdate(server));
    tier.abandonPendingReceipt(room);
    harness.delivered.length = 0;

    expect(seed(rollback)).toBe("merged");
    expect(requireHotEntry(tier, room).doc).toBe(oldResident);
    expect(oldResident.getText("body").toJSON()).toBe(savedText);
    const covered = tier.encodeCoveredBody(room);
    if (covered === null) throw new Error("Expected replacement authority");
    const reader = new Y.Doc();
    onTestFinished(() => reader.destroy());
    Y.applyUpdate(reader, covered);
    expect.soft(reader.getText("body").toJSON()).toBe("start");
    expect
      .soft(Y.equalSnapshots(Y.snapshot(reader), Y.snapshot(rollback)))
      .toBe(true);

    const attachment = tier.statedAttachment(room);
    if (attachment === null) throw new Error("Expected current attachment");
    const readCovered = () =>
      tier.acceptExternalCarry(
        {
          artifactId: room,
          docGuid,
          target: { docGuid, attachment, hold: "synthetic-hold" },
          binding: "synthetic-binding",
          generation: 1,
          update: null,
          seedSnapshot: Y.encodeSnapshot(coveredBefore),
          admission: "read",
        },
        () => tier.statedAttachment(room) === attachment,
      );
    expect.soft(await readCovered()).toBe(false);

    const writes = harness.delivered.filter(
      (request) => request.kind === "room-update",
    );
    expect(writes).toHaveLength(1);
    Y.applyUpdate(rollback, writes[0].update);
    expect(rollback.getText("body").toJSON()).toBe(savedText);
    tier.applyCoverage(
      room,
      encodeDocStateVectorBase64(rollback),
      docGuid,
      undefined,
    );
    expect(await readCovered()).toBe(true);
  },
);

describe("edits of an earlier document placed again", () => {
  const ROOM = "placing-room";
  const DOC_GUID = "placing-guid";
  const PLACED = {
    placedId: "placing-1",
    onPublishedSeq: 4,
    sessions: [{ docGuid: "typed", snapshotBase64: "AAA=" }],
  };

  /** A served document that takes in "again", stated as `placed`. */
  function placeAgain(placed: ArtifactPlacing) {
    const harness = createHarness();
    const { tier, delivered } = harness;
    trackTierDisposal(tier);
    const server = new Y.Doc();
    onTestFinished(() => server.destroy());
    server.getText("body").insert(0, "saved ");
    const lease = leaseOf(tier.acquireSync(ROOM));
    onTestFinished(() => lease.release());
    const seed = () =>
      tier.applySnapshot({
        artifactRoomId: ROOM,
        docGuid: DOC_GUID,
        seed: "full",
        snapshotBytes: Y.encodeStateAsUpdate(server),
        hostStateVectorBase64: encodeDocStateVectorBase64(server),
      });
    seed();
    const attachment = tier.statedAttachment(ROOM);
    if (attachment === null) throw new Error("expected the serving attachment");
    const writer = new Y.Doc();
    onTestFinished(() => writer.destroy());
    Y.applyUpdate(writer, Y.encodeStateAsUpdate(server));
    const place = (word: string, statement: ArtifactPlacing) => {
      const before = Y.encodeStateVector(writer);
      writer.getText("body").insert(6, word);
      return tier.acceptExternalCarry(
        {
          artifactId: ROOM,
          docGuid: DOC_GUID,
          binding: "earlier-binding",
          target: { docGuid: DOC_GUID, attachment, hold: "held-editor" },
          generation: 1,
          seedSnapshot: Y.encodeSnapshot(Y.snapshot(server)),
          update: Y.encodeStateAsUpdate(writer, before),
          placed: statement,
        },
        () => tier.statedAttachment(ROOM) === attachment,
      );
    };
    const covered = place("again", placed);
    const writes = () =>
      delivered.filter((request) => request.kind === "room-update");
    return {
      ...harness,
      server,
      seed,
      place,
      covered,
      writes,
      attachment,
      writer,
    };
  }

  it("are stated with the batch they go in, and not with the next one", async () => {
    const { tier, server, covered, writes } = placeAgain(PLACED);
    expect(writes().map(({ placed }) => placed)).toEqual([PLACED]);

    requireHotEntry(tier, ROOM).doc.getText("body").insert(0, "typed ");
    Y.applyUpdate(server, writes()[0].update);
    tier.applyCoverage(
      ROOM,
      encodeDocStateVectorBase64(server),
      DOC_GUID,
      undefined,
    );
    expect(await covered).toBe(true);
    expect(writes().map(({ placed }) => placed)).toEqual([PLACED, null]);
  });

  it.each([
    ["again where the server does not have them", false],
    ["no more where the server has them", true],
  ])("are stated after a lost connection %s", async (_name, arrived) => {
    const { tier, server, seed, covered, writes } = placeAgain(PLACED);
    if (arrived) Y.applyUpdate(server, writes()[0].update);
    tier.abandonPendingReceipt(ROOM);
    seed();
    requireHotEntry(tier, ROOM).doc.getText("body").insert(0, "typed ");
    tier.flushPending(ROOM);

    expect(writes().length).toBeGreaterThan(1);
    expect(writes()[1].placed).toEqual(arrived ? null : PLACED);
    tier.dispose();
    await covered;
  });

  it("keep the latest statements when a lost connection joins too many", async () => {
    const state = (docGuid: string, snapshotBase64: string) => ({
      docGuid,
      snapshotBase64,
    });
    const earlier = Array.from(
      { length: MAX_ARTIFACT_SESSION_RECORDS },
      (_, index) => state(`typed-${String(index)}`, "AAA="),
    );
    const { tier, seed, place, covered, writes } = placeAgain({
      ...PLACED,
      sessions: earlier,
    });
    const later = [state(earlier[0].docGuid, "AAE="), state("latest", "AAA=")];
    const alsoCovered = place("later ", {
      ...PLACED,
      placedId: "placing-2",
      sessions: later,
    });
    tier.abandonPendingReceipt(ROOM);
    seed();
    tier.flushPending(ROOM);

    expect(writes()[1].placed).toEqual({
      ...PLACED,
      placedId: "placing-2",
      sessions: [...earlier.slice(2), ...later],
    });
    tier.dispose();
    await Promise.all([covered, alsoCovered]);
  });

  it("are not stated when the document did not take them", async () => {
    const { tier, server, covered, writes } = placeAgain(PLACED);
    Y.applyUpdate(server, writes()[0].update);
    tier.applyCoverage(
      ROOM,
      encodeDocStateVectorBase64(server),
      DOC_GUID,
      undefined,
    );
    expect(await covered).toBe(true);

    const attachment = tier.statedAttachment(ROOM);
    if (attachment === null) throw new Error("expected the serving attachment");
    const writer = new Y.Doc();
    onTestFinished(() => writer.destroy());
    writer.getText("body").insert(0, "never sent");
    const before = Y.encodeStateVector(writer);
    writer.getText("body").insert(5, "later");
    expect(
      tier.admitReplay(
        ROOM,
        {
          id: "incomplete",
          target: { docGuid: DOC_GUID, attachment, hold: "held-editor" },
          sources: [],
          rendererSequences: [],
          placement: { kind: "write" },
          placed: { ...PLACED, placedId: "placing-2" },
        },
        Y.encodeStateAsUpdate(writer, before),
        undefined,
      ),
    ).toBe("refused");
    requireHotEntry(tier, ROOM).doc.getText("body").insert(0, "typed ");
    expect(writes().map(({ placed }) => placed)).toEqual([PLACED, null]);
  });

  /**
   * After the first placing has arrived: three more edits carried as parts,
   * and an observer of the document that fails while the second goes in.
   */
  async function partsOfWhichOneFails() {
    const placing = placeAgain(PLACED);
    const { tier, server, writer, attachment, covered, writes } = placing;
    const arrives = (update: Uint8Array) => {
      Y.applyUpdate(server, update);
      tier.applyCoverage(
        ROOM,
        encodeDocStateVectorBase64(server),
        DOC_GUID,
        undefined,
      );
    };
    arrives(writes()[0].update);
    expect(await covered).toBe(true);

    const text = writer.getText("body");
    const parts = ["one ", "two ", "three "].map((word) => {
      const before = Y.encodeStateVector(writer);
      text.insert(text.length, word);
      return Y.encodeStateAsUpdate(writer, before);
    });
    const later = { ...PLACED, placedId: "placing-2" };
    const carry = () =>
      tier.acceptExternalCarry(
        {
          artifactId: ROOM,
          docGuid: DOC_GUID,
          binding: "earlier-binding",
          target: { docGuid: DOC_GUID, attachment, hold: "held-editor" },
          generation: 1,
          seedSnapshot: Y.encodeSnapshot(Y.snapshot(server)),
          update: Y.mergeUpdates(parts),
          parts,
          placed: later,
        },
        () => tier.statedAttachment(ROOM) === attachment,
      );
    const shown = requireHotEntry(tier, ROOM).doc.getText("body");
    let arrivals = 0;
    const failsOnTheSecond = () => {
      arrivals += 1;
      if (arrivals === 2) throw new Error("an observer failed");
    };
    shown.observe(failsOnTheSecond);
    await expect(carry()).rejects.toThrow(
      "Could not apply the carried artifact edit",
    );
    shown.unobserve(failsOnTheSecond);
    expect(shown.toJSON()).toBe("saved againone two ");
    return { ...placing, arrives, carry, later, shown };
  }

  it("carried in parts of which one fails: the parts that are in go out at once, and the rest with the placing when carried again", async () => {
    const { server, writes, arrives, carry, later } =
      await partsOfWhichOneFails();
    // Without another edit, answer or connection.
    expect(writes().length).toBe(2);
    expect(writes()[1].placed).toBeNull();
    arrives(writes()[1].update);
    expect(server.getText("body").toJSON()).toBe("saved againone two ");

    const again = carry();
    expect(writes().length).toBe(3);
    expect(writes()[2].placed).toEqual(later);
    arrives(writes()[2].update);
    expect(await again).toBe(true);
    expect(server.getText("body").toJSON()).toBe("saved againone two three ");
  });

  it("carried in parts of which one fails: no write says the whole carry is placed while a part is missing", async () => {
    const { writes, shown, later } = await partsOfWhichOneFails();
    shown.insert(0, "typed ");
    expect(writes().map(({ placed }) => placed)).not.toContainEqual(later);
  });

  /**
   * After the first placing has arrived: three more edits carried as parts,
   * each too large to share a write with another. With `stated`, the carry
   * says what its first part, and its first two, place.
   */
  async function partsTooLargeForOneWrite(stated: boolean) {
    const placing = placeAgain(PLACED);
    const { tier, server, writer, attachment, covered, writes } = placing;
    const arrives = (update: Uint8Array) => {
      Y.applyUpdate(server, update);
      tier.applyCoverage(
        ROOM,
        encodeDocStateVectorBase64(server),
        DOC_GUID,
        undefined,
      );
    };
    arrives(writes()[0].update);
    expect(await covered).toBe(true);

    const text = writer.getText("body");
    const parts = ["x", "y", "z"].map((letter) => {
      const before = Y.encodeStateVector(writer);
      text.insert(text.length, letter.repeat(600 * 1024));
      return Y.encodeStateAsUpdate(writer, before);
    });
    const whole = { ...PLACED, placedId: "placing-whole" };
    const through = [0, 1].map((part) => ({
      part,
      placed: { ...PLACED, placedId: `placing-through-${String(part)}` },
    }));
    const carry = () =>
      tier.acceptExternalCarry(
        {
          artifactId: ROOM,
          docGuid: DOC_GUID,
          binding: "earlier-binding",
          target: { docGuid: DOC_GUID, attachment, hold: "held-editor" },
          generation: 1,
          seedSnapshot: Y.encodeSnapshot(Y.snapshot(server)),
          update: Y.mergeUpdates(parts),
          parts,
          placed: whole,
          ...(stated ? { placedThrough: through } : {}),
        },
        () => tier.statedAttachment(ROOM) === attachment,
      );
    /** What the writes after the first placing stated, each arriving in turn. */
    const statedInTurn = (from: number) => {
      const stated: (ArtifactPlacing | null)[] = [];
      for (let write = from; write < writes().length; write += 1) {
        stated.push(writes()[write].placed);
        arrives(writes()[write].update);
      }
      return stated;
    };
    return {
      ...placing,
      carry,
      arrives,
      statedInTurn,
      whole,
      first: through[0].placed,
      firstTwo: through[1].placed,
    };
  }

  it("carried in parts too large for one write: each write states what has gone by its end, the last the whole carry", async () => {
    const { carry, statedInTurn, whole, first, firstTwo } =
      await partsTooLargeForOneWrite(true);
    const carried = carry();
    expect(statedInTurn(1)).toEqual([first, firstTwo, whole]);
    expect(await carried).toBe(true);
  });

  it("carried in parts too large for one write, the carry not saying what its leading parts place: only the last write states", async () => {
    const { carry, statedInTurn, whole } =
      await partsTooLargeForOneWrite(false);
    const carried = carry();
    expect(statedInTurn(1)).toEqual([null, null, whole]);
    expect(await carried).toBe(true);
  });

  it("carried in parts too large for one write, the first write not sent: it goes later with the same statement, and the others with theirs", async () => {
    const {
      tier,
      transport,
      sent,
      carry,
      statedInTurn,
      whole,
      first,
      firstTwo,
    } = await partsTooLargeForOneWrite(true);
    transport.answer = () => ({ kind: "queued", reason: "body-not-seeded" });
    const carried = carry();
    expect(sent.at(-1)).toMatchObject({ kind: "room-update", placed: first });
    expect(statedInTurn(1)).toEqual([]);

    transport.answer = () => ({ kind: "sent" });
    tier.flushPending(ROOM);
    expect(statedInTurn(1)).toEqual([first, firstTwo, whole]);
    expect(await carried).toBe(true);
  });

  it("carried in parts too large for one write, the connection lost on the second: what is left goes as the one write made on return, with the whole carry's statement", async () => {
    const {
      tier,
      seed,
      carry,
      writes,
      arrives,
      statedInTurn,
      whole,
      first,
      firstTwo,
    } = await partsTooLargeForOneWrite(true);
    const carried = carry();
    arrives(writes()[1].update);
    expect(writes().map(({ placed }) => placed)).toEqual([
      PLACED,
      first,
      firstTwo,
    ]);
    // The second write never arrived.
    tier.abandonPendingReceipt(ROOM);
    seed();
    tier.flushPending(ROOM);
    expect(statedInTurn(3)).toEqual([whole]);
    tier.dispose();
    await carried;
  });

  it("start over when the server refuses the batch in flight, and only then", async () => {
    const { tier, refusedPlacings, covered, server } = placeAgain(PLACED);
    tier.startOverAfterRefusal(ROOM, DOC_GUID, "another placing");
    tier.startOverAfterRefusal(ROOM, "another document", PLACED.placedId);
    expect(refusedPlacings).toEqual([]);
    expect(requireHotEntry(tier, ROOM).doc.getText("body").toJSON()).toBe(
      "saved again",
    );

    tier.startOverAfterRefusal(ROOM, DOC_GUID, PLACED.placedId);
    expect(refusedPlacings).toEqual([{ docKey: ROOM, docGuid: DOC_GUID }]);
    expect(await covered).toBe(false);
    tier.applySnapshot({
      artifactRoomId: ROOM,
      docGuid: DOC_GUID,
      seed: "full",
      snapshotBytes: Y.encodeStateAsUpdate(server),
      hostStateVectorBase64: encodeDocStateVectorBase64(server),
    });
    const lease = leaseOf(tier.acquireSync(ROOM));
    onTestFinished(() => lease.release());
    expect(requireHotEntry(tier, ROOM).doc.getText("body").toJSON()).toBe(
      "saved ",
    );
  });
});
