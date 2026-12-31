/**
 * The composition root's two settled behaviours: what it answers once it has
 * stopped serving, and the order it tears down in.
 */
import { describe, expect, it } from "vitest";
import { inertMutationResult } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RuntimeWorkerCallRequest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { createEpicRuntimeWorkerCore } from "../epic-runtime-core";
import type { EpicRuntimeCorePorts } from "../epic-runtime-core";

/**
 * Type the shared builder against the contract so new required fields fail
 * here instead of at each call site.
 *
 * `docGuid` is per-docKey because two docKeys are two documents; the core keys
 * idempotence on (docKey, generation) and never reads the guid, so no assertion
 * here depends on the value.
 */
const demote = (
  docKey: string,
  generation: number,
): RuntimeWorkerCallRequest<"body/demote"> => ({
  docKey,
  generation,
  docGuid: `guid-${docKey}`,
  update: Uint8Array.from([1]),
});

function createPorts(): EpicRuntimeCorePorts & {
  readonly closed: string[];
  /** Every `bodies.settle` that actually reached the port, in order. */
  readonly settles: string[];
} {
  const closed: string[] = [];
  const settles: string[] = [];
  return {
    refreshArtifactMembership: () => Promise.resolve(false),
    closed,
    settles,
    releaseAllBodyHolds: () => {},
    // The shared fail-closed answer, so this fixture does not become a fifth
    // hand-written switch over the mutation union.
    mutations: { apply: (mutation) => inertMutationResult(mutation) },
    commands: {
      apply: () => {},
      enqueueWrite: () => ({ outcome: "refused" as const }),
      adoptReplacement: () => false,
    },
    chatCreations: { read: () => [] },
    bodies: {
      materialize: ({ artifactId }) =>
        Promise.resolve({
          docKey: artifactId,
          docGuid: `guid-${artifactId}`,
          update: Uint8Array.from([2]),
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
        }),
      settle: (input) => {
        settles.push(`${input.docKey}:${String(input.generation)}`);
        return Promise.resolve({
          accepted: true,
          settledBytes: 7,
          reason: null,
        });
      },
      sendUpdate: () => Promise.resolve({ kind: "sent" }),
      applyAwareness: () => {},
      release: () => ({ released: true, reason: null }),
      heldDocKeys: () => [],
    },
    transport: {
      close: () => {
        closed.push("transport");
      },
    },
    durableStore: {
      close: () => {
        closed.push("durableStore");
      },
    },
  };
}

describe("shutdown order", () => {
  it("closes the transport before the durable store, and only once", () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    core.dispose();
    core.dispose();

    // The store is the only thing here with state outliving the process, so a
    // frame arriving after it closed is how a write lands past its own close.
    expect(ports.closed).toEqual(["transport", "durableStore"]);
  });
});

describe("after dispose", () => {
  it("answers materializations as unavailable instead of touching the replica", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);
    core.dispose();

    await expect(
      core.materializeBody({ artifactId: "artifact-1", sourceDocGuid: null }),
    ).resolves.toBeNull();
  });

  it("REFUSES a demote rather than accepting bytes it will not write", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);
    core.dispose();

    // Accepting here costs the edit: the main thread drops its live doc on an
    // accepted demote. Refusing costs one re-send after respawn.
    await expect(core.demoteBody(demote("artifact-1", 2))).resolves.toEqual({
      accepted: false,
      settledBytes: 0,
      reason: "not-held",
    });
  });

  it("serves normally before dispose", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    await expect(core.demoteBody(demote("artifact-1", 1))).resolves.toEqual({
      accepted: true,
      settledBytes: 7,
      reason: null,
    });
  });
});

describe("the settled-demote map — idempotence per (docKey, generation)", () => {
  it("answers a RESEND from the stored answer without touching the port again", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    const first = await core.demoteBody(demote("doc-1", 2));
    // `resendUnacknowledgedDemotes` re-posts the SAME generation on purpose:
    // the main thread does not know whether the first post was seen. Releasing
    // demand on both copies would unsubscribe a body that is still open.
    const resend = await core.demoteBody(demote("doc-1", 2));

    expect(first).toEqual({ accepted: true, settledBytes: 7, reason: null });
    expect(resend).toEqual(first);
    expect(ports.settles).toEqual(["doc-1:2"]);
  });

  it("REFUSES a generation older than the one already settled, without reaching the port", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    await core.demoteBody(demote("doc-1", 3));
    const stale = await core.demoteBody(demote("doc-1", 2));

    // It belongs to a lifetime the main thread has already moved past. Its own
    // guard drops this answer, but the worker must not RELEASE on it - and the
    // REASON names which refusal this is, which is the whole point of carrying
    // it: `newer-generation` is a stale post, `not-held` would be a worker with
    // nothing to settle into.
    expect(stale).toEqual({
      accepted: false,
      settledBytes: 0,
      reason: "newer-generation",
    });
    expect(ports.settles).toEqual(["doc-1:3"]);
  });

  it("runs a NEWER generation and replaces the entry", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    await core.demoteBody(demote("doc-1", 1));
    await core.demoteBody(demote("doc-1", 2));
    await core.demoteBody(demote("doc-1", 2));

    expect(ports.settles).toEqual(["doc-1:1", "doc-1:2"]);
  });

  it("keeps one entry per docKey, so two docs do not shadow each other", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    await core.demoteBody(demote("doc-1", 5));
    await core.demoteBody(demote("doc-2", 1));

    expect(ports.settles).toEqual(["doc-1:5", "doc-2:1"]);
  });

  it("clears the entry when the doc is materialized again — a new lifetime, a new sequence", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    await core.demoteBody(demote("artifact-1", 4));
    await core.materializeBody({
      artifactId: "artifact-1",
      sourceDocGuid: null,
    });
    // Generation 4 again, but for a doc that has been re-materialized since.
    // Without the clear this would answer from the previous lifetime and never
    // settle the new one.
    await core.demoteBody(demote("artifact-1", 4));

    expect(ports.settles).toEqual(["artifact-1:4", "artifact-1:4"]);
  });
});

/**
 * Ports whose settles the TEST decides the answer and the timing of.
 *
 * Arm answers before or after the settle reaches the port. Without
 * serialization the test resolves concurrent settles out of order. With
 * serialization the second settle finds its answer ready when it starts.
 */
function createGatedPorts(): EpicRuntimeCorePorts & {
  readonly settles: string[];
  /** The most settles this port ever had in flight AT ONCE for one docKey. */
  peakConcurrencyPerDoc(): number;
  answer(docKey: string, generation: number, value: DemoteAnswerForTest): void;
  /** Reject that settle instead of answering it. */
  fail(docKey: string, generation: number): void;
} {
  const base = createPorts();
  const armed = new Map<string, DemoteAnswerForTest>();
  const waiting = new Map<string, (value: DemoteAnswerForTest) => void>();
  // Keyed by doc AND generation: two docs legitimately share a generation
  // number, and a generation-only key silently answers the wrong one.
  const gateKey = (docKey: string, generation: number): string =>
    `${docKey}:${String(generation)}`;
  const rejecters = new Map<string, (reason: Error) => void>();
  const liveByDoc = new Map<string, number>();
  let peak = 0;
  const finish = (docKey: string): void => {
    liveByDoc.set(docKey, (liveByDoc.get(docKey) ?? 1) - 1);
  };
  return {
    ...base,
    peakConcurrencyPerDoc: () => peak,
    fail: (docKey, generation) => {
      const key = gateKey(docKey, generation);
      const pending = rejecters.get(key);
      if (pending === undefined)
        throw new Error(`no settle waiting for ${key}`);
      waiting.delete(key);
      rejecters.delete(key);
      pending(new Error(`settle failed for ${key}`));
    },
    answer: (docKey, generation, value) => {
      const key = gateKey(docKey, generation);
      const pending = waiting.get(key);
      if (pending === undefined) {
        armed.set(key, value);
        return;
      }
      waiting.delete(key);
      pending(value);
    },
    bodies: {
      ...base.bodies,
      settle: (input) => {
        base.settles.push(`${input.docKey}:${String(input.generation)}`);
        const live = (liveByDoc.get(input.docKey) ?? 0) + 1;
        liveByDoc.set(input.docKey, live);
        peak = Math.max(peak, live);
        const key = gateKey(input.docKey, input.generation);
        const already = armed.get(key);
        if (already !== undefined) {
          armed.delete(key);
          finish(input.docKey);
          return Promise.resolve(already);
        }
        return new Promise<DemoteAnswerForTest>((resolve, reject) => {
          waiting.set(key, (value) => {
            finish(input.docKey);
            resolve(value);
          });
          rejecters.set(key, (reason) => {
            finish(input.docKey);
            reject(reason);
          });
        });
      },
    },
  };
}

interface DemoteAnswerForTest {
  readonly accepted: boolean;
  readonly settledBytes: number;
  readonly reason: "not-held" | "newer-generation" | "pinned" | null;
}

describe("concurrent demote generations", () => {
  /**
   * The corruption this serialization exists to prevent.
   *
   * The main thread CAN have two demotes outstanding for one doc: the lease
   * bridge re-acquires a doc whose demote is unacknowledged (`reviveAndHold`,
   * which bumps the generation) and then ends that lifetime again
   * (`postLifecycleEnd`, which bumps and posts). If the older completion
   * overwrites the newer record, a resend can ask an empty tier to settle
   * again and leave main stuck with a pending demote and a hot doc.
   */
  it("does not let an older completion overwrite a newer settled record", async () => {
    const ports = createGatedPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    const older = core.demoteBody(demote("artifact-1", 2));
    const newer = core.demoteBody(demote("artifact-1", 4));

    // Arm the newer answer first to expose out-of-order completion if
    // serialization breaks.
    ports.answer("artifact-1", 4, {
      accepted: true,
      settledBytes: 11,
      reason: null,
    });
    ports.answer("artifact-1", 2, {
      accepted: false,
      settledBytes: 0,
      reason: "not-held",
    });

    await expect(older).resolves.toEqual({
      accepted: false,
      settledBytes: 0,
      reason: "not-held",
    });
    await expect(newer).resolves.toEqual({
      accepted: true,
      settledBytes: 11,
      reason: null,
    });

    // THE PIN. `resendUnacknowledgedDemotes` re-posts the SAME generation, and
    // it must replay the answer gen 4 already settled.
    await expect(core.demoteBody(demote("artifact-1", 4))).resolves.toEqual({
      accepted: true,
      settledBytes: 11,
      reason: null,
    });
    // And must NOT have asked the tier a third time: a second settle for a doc
    // the tier has already released decrements demand twice.
    expect(ports.settles).toEqual(["artifact-1:2", "artifact-1:4"]);
  });

  /**
   * Serializing also prevents a double release. Concurrent `bodies.settle`
   * calls could both release the retained lease before either records its
   * result, even if the final record were correct.
   */
  it("never has two settles in flight for one doc at the same time", async () => {
    const ports = createGatedPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    const older = core.demoteBody(demote("artifact-1", 2));
    const newer = core.demoteBody(demote("artifact-1", 4));
    // A THIRD doc key, to show the serialization is per-doc and not a global
    // lock - two different docs may settle at once and must not queue.
    const other = core.demoteBody(demote("artifact-2", 2));

    ports.answer("artifact-1", 4, {
      accepted: true,
      settledBytes: 11,
      reason: null,
    });
    ports.answer("artifact-1", 2, {
      accepted: false,
      settledBytes: 0,
      reason: "not-held",
    });
    ports.answer("artifact-2", 2, {
      accepted: true,
      settledBytes: 1,
      reason: null,
    });
    await Promise.all([older, newer, other]);

    expect(ports.peakConcurrencyPerDoc()).toBe(1);
    // Both docs did reach the port - a "peak of 1" that came from one of them
    // never settling at all would be vacuous.
    expect(ports.settles).toEqual([
      "artifact-1:2",
      "artifact-2:2",
      "artifact-1:4",
    ]);
  });

  /**
   * Without sharing, a queued resend could still read a successful result
   * from the settled record. A rejected settle leaves no record, so the
   * resend would ask the tier again after it may have released the doc.
   */
  it("does not re-ask the tier when the shared settle REJECTS", async () => {
    const ports = createGatedPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    const first = core.demoteBody(demote("artifact-1", 3));
    const resend = core.demoteBody(demote("artifact-1", 3));

    ports.fail("artifact-1", 3);

    await expect(first).rejects.toThrow("settle failed");
    await expect(resend).rejects.toThrow("settle failed");
    expect(ports.settles).toEqual(["artifact-1:3"]);
  });

  it("shares one settle with a resend that arrives while its twin is in flight", async () => {
    const ports = createGatedPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    // "Not seen yet" and "seen and still settling" are indistinguishable from
    // the main thread, so the resend can land inside the settle window. It must
    // join, not queue behind and settle a second time.
    const first = core.demoteBody(demote("artifact-1", 3));
    const resend = core.demoteBody(demote("artifact-1", 3));

    ports.answer("artifact-1", 3, {
      accepted: true,
      settledBytes: 5,
      reason: null,
    });

    await expect(first).resolves.toEqual({
      accepted: true,
      settledBytes: 5,
      reason: null,
    });
    await expect(resend).resolves.toEqual({
      accepted: true,
      settledBytes: 5,
      reason: null,
    });
    expect(ports.settles).toEqual(["artifact-1:3"]);
  });

  it("drops a settle whose lifetime ended while it was in flight", async () => {
    const ports = createGatedPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    const inFlight = core.demoteBody(demote("artifact-1", 6));
    // The doc is re-materialized before that settle comes back, so main's
    // generation counter restarts at 1 for the new lifetime - it is NOT
    // monotonic across lifetimes (`artifact-body-lease-bridge.ts` deletes its
    // entry on ack and re-creates it at `generation: 1`). A record written by
    // the old lifetime would therefore outrank every generation of the new one
    // and refuse them all.
    await core.materializeBody({
      artifactId: "artifact-1",
      sourceDocGuid: null,
    });
    ports.answer("artifact-1", 6, {
      accepted: true,
      settledBytes: 3,
      reason: null,
    });
    await inFlight;

    // The new lifetime's first demote must REACH the port rather than be
    // answered "newer-generation" from the dead lifetime's record.
    ports.answer("artifact-1", 1, {
      accepted: true,
      settledBytes: 2,
      reason: null,
    });
    await expect(core.demoteBody(demote("artifact-1", 1))).resolves.toEqual({
      accepted: true,
      settledBytes: 2,
      reason: null,
    });
    expect(ports.settles).toEqual(["artifact-1:6", "artifact-1:1"]);
  });
});

describe("body/update", () => {
  it("forwards the lane's own outcome while serving", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);

    await expect(
      core.updateBody({
        docKey: "doc-1",
        docGuid: null,
        localSequence: 1,
        update: Uint8Array.from([1]),
      }),
    ).resolves.toEqual({ outcome: { kind: "sent" } });
  });

  it("drops an update after dispose rather than claiming it was queued", async () => {
    const ports = createPorts();
    const core = createEpicRuntimeWorkerCore(ports);
    core.dispose();

    const answer = await core.updateBody({
      docKey: "doc-1",
      docGuid: null,
      localSequence: 1,
      update: Uint8Array.from([1]),
    });

    // `queued` would claim something here is holding it. Nothing is - the
    // main thread's live doc is, and the edit crosses on the next
    // materialize/demote cycle.
    expect(answer.outcome.kind).toBe("dropped");
  });
});
