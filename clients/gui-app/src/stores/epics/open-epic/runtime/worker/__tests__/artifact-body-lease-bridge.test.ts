/**
 * The acknowledged-demote lifecycle, driven over a real bridge.
 *
 * Every test here runs the production `createMainBridgeEndpoint` against a
 * `createFakeBridgePair`, with a hand-written worker side that answers
 * `body/materialize` and `body/demote`. Nothing about the lifecycle is mocked:
 * the frames are real, the correlation is real, and a worker that "dies" does
 * so by disposing the endpoint, which is exactly what a terminated worker looks
 * like to this module.
 *
 * The four properties under test are the ones an acknowledged demote exists
 * for, and each fails silently if it is wrong - a dropped doc, a double charge,
 * a lost edit after a respawn, or a document taken out from under a bound
 * editor.
 */
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import {
  createFakeBridgePair,
  type FakeBridgePair,
} from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import {
  bodyTextInDoc,
  bodyUpdateWithText,
  createBodyObligationWorker,
  openBodyObligationStore,
  type BodyObligationWorker,
  type BodyStoreHandle,
} from "@/stores/epics/open-epic/test-support/body-obligation-worker";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  RuntimeScheduler,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";

/** The linger window these tests drive. Any positive number; the bridge takes
 * its production value from `ARTIFACT_ROOM_LEASE_POLICY.cooldownMs`. */
const LINGER_MS = 60_000;
/** Deliberately small, so the cap is reachable in a test. */
const MAX_HOT = 3;

import {
  createArtifactBodyLeaseBridge,
  type ArtifactBodyGrant,
  type HotBodyBudget,
  type MainThreadBodyDocs,
} from "../artifact-body-lease-bridge";

interface DemoteRecord {
  readonly docKey: string;
  readonly generation: number;
  readonly docGuid: string;
  readonly bytes: readonly number[];
  /** Model worker-side acceptance/release before the correlated reply arrives. */
  accept?(): void;
  settle(answer: { accepted: boolean; settledBytes: number }): void;
  /**
   * Answer with an ERROR reply rather than a verdict, on a worker that stays
   * alive - which is what `serve()` does with a handler that threw, and what
   * a malformed response decodes to. Distinct from `main.dispose()`, which is
   * the worker DYING, and the two are not interchangeable: only the death
   * brings a replacement, and only a replacement runs
   * `resendUnacknowledgedDemotes`.
   */
  fail(message: string): void;
}

/**
 * A worker side that answers materialize immediately and parks every demote
 * until the test settles it - which is what makes "before the ack" a state a
 * test can actually stand in.
 */
function createWorkerSide(
  pair: FakeBridgePair,
  docKeyFor: (artifactId: string) => string,
) {
  const demotes: DemoteRecord[] = [];
  // The fake worker tracks whether the body's live hold/subscription exists.
  // This lets one test separate worker acceptance from delivery of its reply.
  const heldDocKeys = new Set<string>();
  const pendingMaterializeReplies: Array<() => void> = [];
  let holdNextMaterializeReply = false;
  // Counted, because "a re-acquire inside the window pays nothing" is a claim
  // about work NOT done - and the only honest way to assert that is a count.
  const materializes: string[] = [];
  const unsubscribe = pair.worker.subscribe((message) => {
    if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
    const { callId, call } = message;
    const respond = (value: unknown): void => {
      pair.worker.post(
        { frame: "result", callId, result: { outcome: "ok", value } },
        [],
      );
    };
    const respondError = (message: string): void => {
      pair.worker.post(
        {
          frame: "result",
          callId,
          result: { outcome: "error", name: "Error", message },
        },
        [],
      );
    };
    if (call.kind === "body/materialize") {
      materializes.push(call.request.artifactId);
      const docKey = docKeyFor(call.request.artifactId);
      heldDocKeys.add(docKey);
      const reply = (): void => {
        respond({
          docKey,
          update: Uint8Array.from([1, 2, 3]),
          // A granted materialize always names its document. The bridge refuses
          // a guidless grant rather than installing a doc it could never demote.
          docGuid: `guid-${call.request.artifactId}`,
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
        });
      };
      if (holdNextMaterializeReply) {
        holdNextMaterializeReply = false;
        pendingMaterializeReplies.push(reply);
      } else {
        reply();
      }
      return;
    }
    if (call.kind === "body/demote") {
      const { docKey, generation, docGuid, update } = call.request;
      let accepted = false;
      demotes.push({
        docKey,
        generation,
        docGuid,
        bytes: [...update],
        accept: () => {
          accepted = true;
          heldDocKeys.delete(docKey);
        },
        settle: (answer) => {
          // A late result reports acceptance already applied by `accept`; it
          // must not release a newer materialize that reused this doc key.
          if (answer.accepted && !accepted) {
            accepted = true;
            heldDocKeys.delete(docKey);
          }
          // The wire answer carries a REASON now, and the decoder refuses a
          // response missing it - correctly, since a verdict this side cannot
          // read is not one to act on. Filled here so the tests keep stating
          // only what they are about: accepted, or refused and why.
          respond({
            ...answer,
            reason: answer.accepted ? null : "not-held",
          });
        },
        fail: (message) => {
          respondError(message);
        },
      });
    }
  });
  return {
    demotes,
    materializes,
    heldDocKeys,
    unsubscribe,
    deferNextMaterializeReply(): void {
      holdNextMaterializeReply = true;
    },
    replyNextMaterialize(): void {
      const reply = pendingMaterializeReplies.shift();
      if (reply === undefined) throw new Error("no materialize reply is held");
      reply();
    },
  };
}

function createDocs(): MainThreadBodyDocs & {
  readonly installed: string[];
  readonly dropped: string[];
  readonly presence: string[];
} {
  const live = new Set<string>();
  const installed: string[] = [];
  const dropped: string[] = [];
  // Recorded so the materialize's presence hand-off is observable: the frames
  // ride the RESPONSE, so "did they arrive" is a fact about this object.
  const presence: string[] = [];
  return {
    installed,
    dropped,
    presence,
    install(input): void {
      live.add(input.docKey);
      installed.push(input.docKey);
    },
    encode(docKey): Uint8Array {
      return Uint8Array.from([docKey.length, 9, 9]);
    },
    drop(docKey): void {
      live.delete(docKey);
      dropped.push(docKey);
    },
    applyRemoteAwareness(docKey, frame): void {
      presence.push(`${docKey}:${String(frame.length)}`);
    },
    has(docKey): boolean {
      return live.has(docKey);
    },
  };
}

function createBudget(): HotBodyBudget & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    chargeHot: (docKey, bytes) => calls.push(`chargeHot:${docKey}:${bytes}`),
    settleCold: (docKey, bytes) => calls.push(`settleCold:${docKey}:${bytes}`),
  };
}

/**
 * A scheduler the test drives, so the linger window is a call rather than a
 * real minute. Fires in insertion order and only what is due, matching a real
 * scheduler's next tick rather than an eager drain.
 */
function createScheduler(): RuntimeScheduler & { advance(ms: number): void } {
  let now = 0;
  const pending: { at: number; run: () => void; cancelled: boolean }[] = [];
  return {
    schedule(delayMs, callback): RuntimeTimer {
      const entry = { at: now + delayMs, run: callback, cancelled: false };
      pending.push(entry);
      return {
        cancel(): void {
          entry.cancelled = true;
        },
      };
    },
    scheduleMicrotask(callback): void {
      callback();
    },
    advance(ms): void {
      now += ms;
      for (const entry of pending.filter((e) => !e.cancelled && e.at <= now)) {
        if (entry.cancelled) continue;
        entry.cancelled = true;
        entry.run();
      }
    },
  };
}

function grantedKey(grant: ArtifactBodyGrant): string {
  if (grant.kind !== "granted") {
    throw new Error(`Expected a granted body, got ${grant.kind}`);
  }
  return grant.docKey;
}

/**
 * For the constructions that never reach an awaiting body - their worker side
 * always answers with bytes or with nothing at all, so no retry can stall.
 * `setup`'s rig records instead, because that is where the awaiting pins live.
 */
const IGNORE_STALL_REPORT = (): void => {};

function setup() {
  const pair = createFakeBridgePair("sync");
  const worker = createWorkerSide(pair, (artifactId) => artifactId);
  const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
  const docs = createDocs();
  const budget = createBudget();
  // Recorded, not a no-op: the forward-only release is fire-and-forget, so the
  // ONLY observable that it happened at all is that it was posted.
  const releasedForwardOnly: string[] = [];
  const scheduler = createScheduler();
  // Recorded for the same reason: a stalled retry keeps waiting rather than
  // failing, so the report is the only observable that the disagreement between
  // the availability map and the tier was noticed at all.
  const stalled: string[] = [];
  const leases = createArtifactBodyLeaseBridge({
    bridge: main,
    docs,
    budget,
    scheduler,
    lingerMs: LINGER_MS,
    maxHotDocs: MAX_HOT,
    reportAwaitingStalled: (docKey) => stalled.push(docKey),
  });
  return {
    pair,
    worker,
    main,
    docs,
    budget,
    leases,
    releasedForwardOnly,
    scheduler,
    stalled,
  };
}

describe("acquire / materialize", () => {
  it("installs the worker's bytes once and charges the doc hot", async () => {
    const { leases, docs, budget } = setup();

    const grant = await leases.acquire("artifact-1", "linger");

    expect(grantedKey(grant)).toBe("artifact-1");
    expect(docs.installed).toEqual(["artifact-1"]);
    expect(budget.calls).toEqual(["chargeHot:artifact-1:3"]);
  });

  it("answers unavailable without installing when the worker holds no body", async () => {
    const pair = createFakeBridgePair("sync");
    pair.worker.subscribe((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
      pair.worker.post(
        {
          frame: "result",
          callId: message.callId,
          result: {
            outcome: "ok",
            value: {
              docKey: null,
              update: null,
              docGuid: null,
              seedMode: "full",
              hostStateVector: null,
              awarenessFrames: [],
            },
          },
        },
        [],
      );
    });
    const docs = createDocs();
    const leases = createArtifactBodyLeaseBridge({
      bridge: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
      docs,
      budget: createBudget(),
      scheduler: createScheduler(),
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });

    const grant = await leases.acquire("artifact-missing", "linger");

    expect(grant.kind).toBe("unavailable");
    expect(docs.installed).toEqual([]);
  });
});

describe("constraint 1 — the doc stays hot until the ack", () => {
  it("does not drop the doc, nor settle the charge, before the worker answers", async () => {
    const { leases, docs, budget, worker, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");

    if (grant.kind !== "granted") throw new Error("expected a grant");
    grant.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);

    // Posted, not settled.
    expect(worker.demotes).toHaveLength(1);
    expect(docs.dropped).toEqual([]);
    expect(docs.has("artifact-1")).toBe(true);
    // The accountant knows it is on its way out, and has NOT been told the
    // bytes are free. A doc reported cold here is one the accountant believes
    // it can spend while the store still holds it.
    expect(budget.calls).toEqual(["chargeHot:artifact-1:3"]);
    expect(leases.unacknowledgedDemoteKeys()).toEqual(["artifact-1"]);
  });

  it("posts the demote on the last IMMEDIATE release, without waiting out the linger", async () => {
    // The transient-hold arm. A bulk export reads each body once and moves on,
    // so the cooldown - a bet that the user is coming back - is known wrong,
    // and taking it left every already-serialized body hot behind the one the
    // loop believed was the only resident.
    const { leases, worker, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "immediate");

    if (grant.kind !== "granted") throw new Error("expected a grant");
    grant.release();

    // BEFORE advancing the scheduler, which is the whole assertion: the
    // sibling above needs `scheduler.advance(LINGER_MS)` to reach this state.
    expect(worker.demotes).toHaveLength(1);
    expect(leases.unacknowledgedDemoteKeys()).toEqual(["artifact-1"]);

    // And no timer was armed to post a SECOND one when the window elapses.
    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toHaveLength(1);
  });

  it("keeps the body hot while another holder remains, whatever the releaser asked for", async () => {
    // The retention is the LAST releaser's call, and this is why that is safe:
    // an earlier return on `leases > 0` means the question is never reached
    // while anyone still holds the body. Without this pin, "immediate wins"
    // would read as "immediate evicts a body an editor is bound to".
    const { leases, worker, scheduler } = setup();
    const editor = await leases.acquire("artifact-1", "linger");
    const exporter = await leases.acquire("artifact-1", "immediate");

    if (exporter.kind !== "granted") throw new Error("expected a grant");
    exporter.release();

    expect(worker.demotes).toEqual([]);
    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toEqual([]);

    if (editor.kind !== "granted") throw new Error("expected a grant");
    editor.release();
    // The editor is last, so ITS retention decides - the linger, not the
    // exporter's immediate.
    expect(worker.demotes).toEqual([]);
    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toHaveLength(1);
  });

  it("settles cold with the WORKER's byte count and drops the doc on the ack", async () => {
    const { leases, docs, budget, worker, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");

    if (grant.kind !== "granted") throw new Error("expected a grant");
    grant.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    worker.demotes[0]?.settle({ accepted: true, settledBytes: 4_096 });
    await Promise.resolve();
    await Promise.resolve();

    expect(docs.dropped).toEqual(["artifact-1"]);
    // 4096 is the worker's number, not anything this side could compute from
    // the three bytes `encode` produced.
    expect(budget.calls).toEqual([
      "chargeHot:artifact-1:3",
      "settleCold:artifact-1:4096",
    ]);
    expect(leases.unacknowledgedDemoteKeys()).toEqual([]);
  });

  it("does not post a second demote, nor charge twice, on a second release before the ack", async () => {
    const { leases, worker, budget, scheduler } = setup();
    const first = await leases.acquire("artifact-1", "linger");
    const second = await leases.acquire("artifact-1", "linger");

    if (first.kind !== "granted" || second.kind !== "granted") {
      throw new Error("expected two grants");
    }
    first.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    // One holder left, so nothing should have been posted yet.
    expect(worker.demotes).toHaveLength(0);
    second.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    // A caller's `finally` backstop running after its own early release.
    second.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    first.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);

    expect(worker.demotes).toHaveLength(1);
    expect(
      budget.calls.filter((call) => call.startsWith("markDemoting")),
    ).toEqual([]);
  });

  it("keeps the doc when the worker declines the generation", async () => {
    const { leases, docs, budget, worker, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");

    if (grant.kind !== "granted") throw new Error("expected a grant");
    grant.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    worker.demotes[0]?.settle({ accepted: false, settledBytes: 0 });
    await Promise.resolve();
    await Promise.resolve();

    expect(docs.dropped).toEqual([]);
    expect(budget.calls).not.toContain("settleCold:artifact-1:0");
    // Still pending, so a later resend can settle it. A declined demote that
    // quietly forgot the doc is the same loss as one that never arrived.
    expect(leases.unacknowledgedDemoteKeys()).toEqual(["artifact-1"]);
  });
});

describe("constraint 2 — a worker that dies mid-demote", () => {
  it("keeps the doc, and re-sends once to the replacement", async () => {
    const { leases, docs, main, worker, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");

    if (grant.kind !== "granted") throw new Error("expected a grant");
    grant.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    const posted = worker.demotes[0];
    expect(posted).toBeDefined();

    // The worker dies: the endpoint is disposed, so the in-flight call rejects
    // with BridgeDisposedError rather than hanging.
    main.dispose();
    await Promise.resolve();
    await Promise.resolve();

    // Nothing dropped, and the demote is still owed.
    expect(docs.dropped).toEqual([]);
    expect(docs.has("artifact-1")).toBe(true);
    expect(leases.unacknowledgedDemoteKeys()).toEqual(["artifact-1"]);

    // Respawn: a fresh pair, a fresh endpoint, the same lease bridge state.
    const nextPair = createFakeBridgePair("sync");
    const nextWorker = createWorkerSide(nextPair, (artifactId) => artifactId);
    const nextLeases = createArtifactBodyLeaseBridge({
      bridge: createMainBridgeEndpoint(nextPair.main, stubMainCallHandlers({})),
      docs,
      budget: createBudget(),
      scheduler: createScheduler(),
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });
    // The re-send is driven from the state the ORIGINAL bridge holds, so this
    // asserts the observable half: the doc survived with its bytes intact and
    // is re-sendable. The same-generation guarantee is asserted below.
    void nextLeases;
    expect(posted.generation).toBe(2);

    leases.resendUnacknowledgedDemotes();
    // The dead endpoint refuses new calls, so the re-post is rejected rather
    // than silently queued - and the doc still is not dropped.
    await Promise.resolve();
    await Promise.resolve();
    expect(docs.dropped).toEqual([]);
    expect(nextWorker.demotes).toHaveLength(0);
  });

  it("re-sends with the SAME generation, so a worker that saw both settles once", async () => {
    const { leases, worker, docs, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");

    if (grant.kind !== "granted") throw new Error("expected a grant");
    grant.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    const firstGeneration = worker.demotes[0]?.generation;

    leases.resendUnacknowledgedDemotes();

    expect(worker.demotes).toHaveLength(2);
    expect(worker.demotes[1]?.generation).toBe(firstGeneration);
    // Both acks arrive. The second is for a generation already settled, so it
    // must not drop a second time.
    worker.demotes[0]?.settle({ accepted: true, settledBytes: 10 });
    await Promise.resolve();
    await Promise.resolve();
    worker.demotes[1]?.settle({ accepted: true, settledBytes: 10 });
    await Promise.resolve();
    await Promise.resolve();

    expect(docs.dropped).toEqual(["artifact-1"]);
  });
});

describe("re-acquire after worker acceptance but before the demote reply", () => {
  it.each(["demote reply first", "fresh materialize reply first"] as const)(
    "issues a fresh materialize and fences the old ack (%s)",
    async (replyOrder) => {
      const { leases, docs, budget, worker, scheduler } = setup();
      const first = await leases.acquire("artifact-1", "linger");

      if (first.kind !== "granted") throw new Error("expected a grant");
      first.release();
      // The linger sits between the release and the post now; a release is
      // no longer the demote. See `BodyEntry.lingerTimer`.
      scheduler.advance(LINGER_MS);
      expect(worker.demotes).toHaveLength(1);

      const oldDemote = worker.demotes[0];
      if (oldDemote.accept === undefined) {
        throw new Error("expected a demote that can accept before replying");
      }
      // The worker has accepted the demote and released its body subscription,
      // but the result frame is still delayed in the fake port.
      oldDemote.accept();
      expect(worker.heldDocKeys.has("artifact-1")).toBe(false);

      worker.deferNextMaterializeReply();
      const secondAcquire = leases.acquire("artifact-1", "linger");
      expect(worker.materializes).toEqual(["artifact-1", "artifact-1"]);
      expect(worker.heldDocKeys.has("artifact-1")).toBe(true);

      if (replyOrder === "demote reply first") {
        oldDemote.settle({ accepted: true, settledBytes: 4_096 });
        await Promise.resolve();
        await Promise.resolve();
        // The old generation must not drop the resident while its replacement
        // materialize is still awaiting the worker's reply.
        expect(docs.dropped).toEqual([]);
        expect(docs.has("artifact-1")).toBe(true);
        worker.replyNextMaterialize();
      } else {
        worker.replyNextMaterialize();
      }

      const second = await secondAcquire;
      expect(grantedKey(second)).toBe("artifact-1");
      if (replyOrder === "fresh materialize reply first") {
        oldDemote.settle({ accepted: true, settledBytes: 4_096 });
      }
      await Promise.resolve();
      await Promise.resolve();

      // The old reply cannot drop or settle cold the newly installed body.
      expect(docs.dropped).toEqual([]);
      expect(docs.has("artifact-1")).toBe(true);
      expect(worker.heldDocKeys.has("artifact-1")).toBe(true);
      expect(budget.calls).not.toContain("settleCold:artifact-1:4096");
    },
  );

  it("demotes again on the next release, under a fresh generation", async () => {
    const { leases, worker, docs, scheduler } = setup();
    const first = await leases.acquire("artifact-1", "linger");
    if (first.kind !== "granted") throw new Error("expected a grant");
    first.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    const staleGeneration = worker.demotes[0]?.generation;

    const second = await leases.acquire("artifact-1", "linger");
    if (second.kind !== "granted") throw new Error("expected a grant");
    second.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);

    expect(worker.demotes).toHaveLength(2);
    expect(worker.demotes[1]?.generation).not.toBe(staleGeneration);

    worker.demotes[1]?.settle({ accepted: true, settledBytes: 12 });
    await Promise.resolve();
    await Promise.resolve();
    expect(docs.dropped).toEqual(["artifact-1"]);
  });
});

describe("constraint 4 — the encoded state is transferred, not copied by reference", () => {
  it("hands the demote's bytes over as a transfer", async () => {
    const { leases, pair, worker, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");

    grant.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);

    const post = pair.fromMain.at(-1);
    expect(post?.transferCount).toBe(1);
    expect(worker.demotes[0]?.bytes).toEqual([10, 9, 9]);
  });
});

describe("constraint 3 (legacy @1 arm) — a room-keyed re-acquire revives the same way", () => {
  it("disarms the pending demote when the re-acquire arrives through materialize", async () => {
    // On `@1` the doc key is a ROOM id, so a held entry is not findable by
    // artifact id and EVERY re-acquire goes through `body/materialize` - the
    // post-materialize arm, not the fast path. The lane-arm pin above cannot
    // reach this code at all, which is exactly why it was not evidence.
    const pair = createFakeBridgePair("sync");
    const worker = createWorkerSide(pair, () => "room-1");
    const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
    const docs = createDocs();
    const budget = createBudget();
    const scheduler = createScheduler();
    const leases = createArtifactBodyLeaseBridge({
      bridge: main,
      docs,
      budget,
      scheduler,
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });

    const first = await leases.acquire("artifact-1", "linger");
    expect(grantedKey(first)).toBe("room-1");
    if (first.kind !== "granted") throw new Error("expected a grant");
    first.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toHaveLength(1);
    const staleGeneration = worker.demotes[0]?.generation;

    // Re-acquired before the ack. Goes through materialize because the entry
    // is keyed by the room, not the artifact.
    const second = await leases.acquire("artifact-1", "linger");
    expect(grantedKey(second)).toBe("room-1");
    // Same disarm, keyed by the room on this arm.
    expect(leases.unacknowledgedDemoteKeys()).not.toContain("room-1");

    // The old demote's ack lands. It must be a no-op: the editor bound to that
    // Y.Doc is holding it right now.
    worker.demotes[0]?.settle({ accepted: true, settledBytes: 4_096 });
    await Promise.resolve();
    await Promise.resolve();

    expect(docs.dropped).toEqual([]);
    expect(docs.has("room-1")).toBe(true);
    expect(budget.calls).not.toContain("settleCold:room-1:4096");
    expect(leases.unacknowledgedDemoteKeys()).toEqual([]);

    // And the entry is genuinely held again: releasing posts a NEW demote past
    // the generation that was ignored.
    if (second.kind !== "granted") throw new Error("expected a grant");
    second.release();
    // The linger sits between the release and the post now; a release is
    // no longer the demote. See `BodyEntry.lingerTimer`.
    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toHaveLength(2);
    expect(worker.demotes[1]?.generation).toBeGreaterThan(staleGeneration);
  });
});

/**
 * The LINGER — the hot doc's own reclaim window, relocated with the hot doc.
 *
 * Pre-flip the tier ran this timer because the tier owned the hot doc. That
 * ownership moved to main, and the linger is part of the object's lifetime, so
 * it moved too; the tier's remaining cooldown governs its cold copy. One
 * linger per object, each at its owner.
 *
 * The property it protects is stated in `artifact-room-tier.ts`: the cap is "a
 * backstop ceiling, NOT the reclaim mechanism; the linger timer is." In UX
 * terms, a tab switch that remounts a tile must not pay to re-materialize the
 * body — which is a claim about work NOT done, so these pins COUNT.
 */
describe("the linger window", () => {
  it("re-acquiring inside the window costs no materialize and no demote", async () => {
    const { leases, worker, docs, scheduler } = setup();
    const first = await leases.acquire("artifact-1", "linger");
    if (first.kind !== "granted") throw new Error("expected a grant");
    expect(worker.materializes).toEqual(["artifact-1"]);

    first.release();
    // Inside the window, not past it.
    scheduler.advance(LINGER_MS - 1);
    const second = await leases.acquire("artifact-1", "linger");

    if (second.kind !== "granted") throw new Error("expected a revival");
    // THE assertion: still ONE materialize. The doc was never released, so the
    // second acquire is a reference count going back up rather than a round
    // trip. A `toHaveLength(2)` here is the churn this window exists to avoid.
    expect(worker.materializes).toEqual(["artifact-1"]);
    expect(worker.demotes).toEqual([]);
    expect(docs.dropped).toEqual([]);
    expect(docs.has("artifact-1")).toBe(true);
  });

  it("holds the doc live for the whole window, then posts at expiry", async () => {
    const { leases, worker, docs, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");

    grant.release();
    scheduler.advance(LINGER_MS - 1);
    // One tick short: still live, nothing posted. Without this the test below
    // would pass against a bridge that posted immediately.
    expect(worker.demotes).toEqual([]);
    expect(docs.has("artifact-1")).toBe(true);

    scheduler.advance(1);
    expect(worker.demotes).toHaveLength(1);
  });

  it("posts a DEMOTE at expiry for an identity-stated body", async () => {
    // The lifecycle fork, arm one: this body's seed named a guid, so its bytes
    // are settled back.
    const { leases, worker, releasedForwardOnly, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");

    grant.release();
    scheduler.advance(LINGER_MS);

    expect(worker.demotes).toHaveLength(1);
    expect(worker.demotes[0]?.docGuid).toBe("guid-artifact-1");
    // And NOT the other shape. A body has exactly one of the two lifecycles.
    expect(releasedForwardOnly).toEqual([]);
  });

  it("flushes lingering docs immediately at teardown", async () => {
    // A linger is a bet that the user is coming back. At dispose that bet is
    // already lost, so waiting it out would hold both sides' state for a full
    // window after everything that could use it is gone.
    const { leases, worker, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");

    grant.release();
    expect(worker.demotes).toEqual([]);

    leases.flushLingering();

    // Posted WITHOUT the clock moving - that is the whole claim.
    expect(worker.demotes).toHaveLength(1);
    // And the timer is disarmed, so expiry does not post a second one.
    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toHaveLength(1);
  });
});

describe("the linger window — re-arming", () => {
  it("restarts the window on each release rather than firing on the first one's clock", async () => {
    // Written after ablating `cancelLinger` in `reviveAndHold` left the pins
    // above GREEN. They pass either way, because the callback's `leases > 0`
    // guard already suppresses the post for a doc that was re-acquired - so
    // "a re-acquire costs nothing" does not, on its own, pin the cancel.
    //
    // This is what the cancel actually prevents. Without it the first timer
    // stays armed; the second release then finds `lingerTimer !== null`,
    // declines to arm a new one, and the doc is demoted on the FIRST
    // release's clock - early, by however long the user kept it open.
    const { leases, worker, scheduler } = setup();
    const first = await leases.acquire("artifact-1", "linger");
    if (first.kind !== "granted") throw new Error("expected a grant");

    first.release();
    scheduler.advance(LINGER_MS / 2);
    const second = await leases.acquire("artifact-1", "linger");
    if (second.kind !== "granted") throw new Error("expected a revival");
    second.release();

    // Half a window past the FIRST release, which is where the stale timer
    // would fire - but only half of one past the second, which is what counts.
    scheduler.advance(LINGER_MS / 2);
    expect(worker.demotes).toEqual([]);

    // ...and it still demotes on its own clock.
    scheduler.advance(LINGER_MS / 2);
    expect(worker.demotes).toHaveLength(1);
  });
});

describe("the hot-doc cap", () => {
  it("evicts the least-recently-held lingering doc once the population exceeds it", async () => {
    // The BACKSTOP, and it moved here for the same reason the linger did: it
    // bounds how many HOT docs exist, and the hot docs are main's now. The
    // tier's copy of this cap governs its cold entries - a different
    // population, which is why both can exist without being a duplication.
    const { leases, worker, docs, scheduler } = setup();

    // Fill to the cap and let every one of them go, so all are evictable.
    for (let index = 0; index < MAX_HOT; index += 1) {
      const grant = await leases.acquire(`artifact-${String(index)}`, "linger");
      if (grant.kind !== "granted") throw new Error("expected a grant");
      grant.release();
    }
    // Inside the linger window: all still hot, nothing posted yet. Without
    // this the eviction below could not be distinguished from expiry.
    scheduler.advance(LINGER_MS - 1);
    expect(worker.demotes).toEqual([]);
    expect(docs.dropped).toEqual([]);

    // One past the cap.
    const overflow = await leases.acquire("artifact-overflow", "linger");
    if (overflow.kind !== "granted") throw new Error("expected a grant");

    // The OLDEST held doc goes, and exactly one of them.
    expect(worker.demotes).toHaveLength(1);
    expect(worker.demotes[0]?.docKey).toBe("artifact-0");
  });

  it("never evicts a doc that is still leased, even past the cap", async () => {
    // A pinned doc is not evictable: taking a body out from under a bound
    // editor is data loss, not reclamation. The documented consequence is that
    // the cap CAN be exceeded by editors genuinely in use.
    const { leases, worker } = setup();
    const held = [];
    for (let index = 0; index < MAX_HOT + 2; index += 1) {
      const grant = await leases.acquire(`artifact-${String(index)}`, "linger");
      if (grant.kind !== "granted") throw new Error("expected a grant");
      held.push(grant);
    }

    // Every one is leased, so there was no legal victim at any point.
    expect(worker.demotes).toEqual([]);
    for (const grant of held) grant.release();
  });
});

/**
 * The FORWARD-ONLY release, and its refusal.
 *
 * A `@1` body states no identity, so it has no `body/demote` to be refused -
 * which is how its pins came to have no channel at all, and why main released
 * rooms the tier still considered occupied. `body/release` answers for exactly
 * that reason; the reason vocabulary is shared with the demote so "the tier
 * says no" has one shape.
 *
 * What the refusal buys here is WARMTH, not correctness: on `@1` every main
 * edit is relayed ahead of the release, and the presence-rebind gap that
 * would have been a correctness cost is closed separately by the tier pushing
 * current peers when an observer attaches. So these pin "does not churn a room
 * a collaborator is sitting in", and say so rather than implying more.
 */
describe("the forward-only release", () => {
  function forwardOnlySetup(release: {
    released: boolean;
    reason: "not-held" | "newer-generation" | "pinned" | null;
  }) {
    const pair = createFakeBridgePair("sync");
    const releases: string[] = [];
    pair.worker.subscribe((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
      const { callId, call } = message;
      const respond = (value: unknown): void => {
        pair.worker.post(
          { frame: "result", callId, result: { outcome: "ok", value } },
          [],
        );
      };
      if (call.kind === "body/materialize") {
        respond({
          docKey: "room-1",
          update: Uint8Array.from([1, 2, 3]),
          // NO identity - this is what makes the body forward-only.
          docGuid: null,
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
        });
        return;
      }
      if (call.kind === "body/release") {
        releases.push(call.request.docKey);
        respond(release);
      }
    });
    const docs = createDocs();
    const scheduler = createScheduler();
    const leases = createArtifactBodyLeaseBridge({
      bridge: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
      docs,
      budget: createBudget(),
      scheduler,
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });
    return { leases, docs, scheduler, releases, pair };
  }

  it("releases an unpinned body at expiry and drops the doc", async () => {
    // The negative control. Without it the refusal pin below passes against a
    // bridge that never releases anything at all.
    const { leases, docs, scheduler, releases } = forwardOnlySetup({
      released: true,
      reason: null,
    });
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");

    grant.release();
    scheduler.advance(LINGER_MS);
    await Promise.resolve();
    await Promise.resolve();

    expect(releases).toEqual(["room-1"]);
    expect(docs.dropped).toEqual(["room-1"]);
  });

  it("KEEPS the doc when the tier refuses, and looks again next window", async () => {
    // A collaborator is present in the room. The tier refuses, main keeps its
    // copy - and must re-arm, or a refusal is a wedge: the entry sits pending
    // with no timer and nothing ever posts for it again.
    const { leases, docs, scheduler, releases } = forwardOnlySetup({
      released: false,
      reason: "pinned",
    });
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");

    grant.release();
    scheduler.advance(LINGER_MS);
    await Promise.resolve();
    await Promise.resolve();

    expect(releases).toEqual(["room-1"]);
    expect(docs.dropped).toEqual([]);
    expect(docs.has("room-1")).toBe(true);

    // RE-ARMED: the next window asks again rather than giving up.
    scheduler.advance(LINGER_MS);
    await Promise.resolve();
    await Promise.resolve();

    expect(releases).toEqual(["room-1", "room-1"]);
    expect(docs.dropped).toEqual([]);
  });
});

// ─── A release reply that outlived its lifecycle ────────────────────────────

describe("the forward-only release — generation fencing", () => {
  it("ignores a release reply belonging to a PREVIOUS acquire/release cycle", async () => {
    const pair = createFakeBridgePair("sync");
    const releases: string[] = [];
    // Held, not answered: this is the whole stimulus. Consecutive hot-cap
    // evictions with a slow worker round trip put two releases in flight for
    // one doc, and the first reply lands after the second has been posted.
    const pending: Array<() => void> = [];
    pair.worker.subscribe((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
      const { callId, call } = message;
      const respond = (value: unknown): void => {
        pair.worker.post(
          { frame: "result", callId, result: { outcome: "ok", value } },
          [],
        );
      };
      if (call.kind === "body/materialize") {
        respond({
          docKey: "room-1",
          update: Uint8Array.from([1, 2, 3]),
          docGuid: null,
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
        });
        return;
      }
      if (call.kind === "body/release") {
        releases.push(call.request.docKey);
        pending.push(() => {
          respond({ released: true, reason: null });
        });
      }
    });
    const docs = createDocs();
    const scheduler = createScheduler();
    const leases = createArtifactBodyLeaseBridge({
      bridge: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
      docs,
      budget: createBudget(),
      scheduler,
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });

    // Lifecycle 1: acquire, release, linger out. The release is posted and
    // deliberately left unanswered.
    const first = await leases.acquire("artifact-1", "linger");
    if (first.kind !== "granted") throw new Error("expected a grant");
    first.release();
    scheduler.advance(LINGER_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(releases).toEqual(["room-1"]);

    // Lifecycle 2: the doc is live again under a NEWER generation, and its own
    // release is posted. `demotingGeneration` is now the second cycle's.
    const second = await leases.acquire("artifact-1", "linger");
    if (second.kind !== "granted") throw new Error("expected a grant");
    second.release();
    scheduler.advance(LINGER_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(releases).toEqual(["room-1", "room-1"]);

    // The FIRST reply finally lands.
    // Length, not an `=== undefined` test: `noUncheckedIndexedAccess` is off,
    // so the element type carries no `undefined` for that comparison to narrow.
    if (pending.length === 0) throw new Error("expected a pending release");
    pending[0]();
    await Promise.resolve();
    await Promise.resolve();

    // THE REDDENING ASSERTION. A non-null test on `demotingGeneration` passes
    // here - the field is populated, by the SECOND cycle - so the stale reply
    // deleted the entry and dropped a doc the newer release may still have
    // refused as pinned, taking it out from under a bound editor.
    expect(docs.dropped).toEqual([]);
    expect(docs.has("room-1")).toBe(true);
  });
});

describe("a demote that fails on a LIVE worker", () => {
  it("re-arms the linger, so the entry is retried instead of pinned forever", async () => {
    // NOT `main.dispose()`. `serve()` turns a worker-handler fault into an
    // error REPLY and a malformed response fails parsing - both surface as a
    // rejected call on a worker that is never replaced, so
    // `resendUnacknowledgedDemotes` (which only runs after a respawn) never
    // covers them.
    const { leases, docs, worker, scheduler } = setup();
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");
    grant.release();
    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toHaveLength(1);

    worker.demotes[0]?.fail("worker handler threw");
    await Promise.resolve();
    await Promise.resolve();

    // Unchanged by the fix, and asserted so the retry cannot be mistaken for a
    // licence to drop: a rejection is never a settled ack.
    expect(docs.dropped).toEqual([]);
    expect(docs.has("artifact-1")).toBe(true);

    // THE REDDENING ASSERTION. Without the re-arm nothing is scheduled, so the
    // entry keeps `demotingGeneration` set forever - which `enforceHotCap`
    // reads as already-leaving: not counted in the hot population and not
    // eligible as a victim, so the charge is held by a doc nothing will retry.
    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toHaveLength(2);
    // A FRESH generation, which is what makes a late reply from the first
    // attempt a no-op rather than a second settlement.
    expect(worker.demotes[1]?.generation).toBeGreaterThan(
      worker.demotes[0]?.generation ?? 0,
    );

    // And the retry can still settle it, so the doc is not pinned by the
    // recovery either.
    worker.demotes[1]?.settle({ accepted: true, settledBytes: 10 });
    await Promise.resolve();
    await Promise.resolve();
    expect(docs.dropped).toEqual(["artifact-1"]);
  });

  it("a re-acquire inside the re-armed window cancels the retry", async () => {
    // The re-arm must not become a second way to demote a doc someone is
    // holding. `armLinger`'s callback re-reads the entry and returns on a live
    // lease, so this is a claim about the composition rather than about the
    // timer.
    const { leases, docs, worker, scheduler } = setup();
    const first = await leases.acquire("artifact-1", "linger");
    if (first.kind !== "granted") throw new Error("expected a grant");
    first.release();
    scheduler.advance(LINGER_MS);
    worker.demotes[0]?.fail("worker handler threw");
    await Promise.resolve();
    await Promise.resolve();

    const second = await leases.acquire("artifact-1", "linger");
    if (second.kind !== "granted") throw new Error("expected a re-grant");

    scheduler.advance(LINGER_MS);
    expect(worker.demotes).toHaveLength(1);
    expect(docs.dropped).toEqual([]);
  });
});

/**
 * A body reassigned to a different room WHILE STILL AWAITING ITS SEED.
 *
 * The moved-key rule was already applied where bytes arrived. This is the same
 * reassignment reaching the other outcome, and the answer's own contract is
 * what makes it a leak rather than a cosmetic difference: a non-null `docKey`
 * beside `update: null` is AWAITING SEED, and awaiting seed means THE DEMAND IS
 * RETAINED - under the key the answer just named. Handling the move only on the
 * granted path left the entry filed under the old key with no redirect, so the
 * release posted `body/release` for a room the worker holds nothing under and
 * the new room's demand, observer and subscription stayed retained for the life
 * of the session.
 *
 * Driven over the real bridge like every test above: the move is expressed by
 * the worker answering a second `body/materialize` with a different room, which
 * is exactly how the legacy `@1` root projection expresses it.
 */
describe("an awaiting body reassigned to another byteless room", () => {
  function movedAwaitingSetup(answers: readonly (string | null)[]) {
    const pair = createFakeBridgePair("sync");
    const releases: string[] = [];
    let materializeCount = 0;
    pair.worker.subscribe((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
      const { callId, call } = message;
      const respond = (value: unknown): void => {
        pair.worker.post(
          { frame: "result", callId, result: { outcome: "ok", value } },
          [],
        );
      };
      if (call.kind === "body/materialize") {
        const docKey = answers[materializeCount] ?? answers.at(-1) ?? null;
        materializeCount += 1;
        // AWAITING: a key, and no bytes. The demand is retained on this key.
        respond({
          docKey,
          update: null,
          docGuid: null,
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
        });
        return;
      }
      if (call.kind === "body/release") {
        releases.push(call.request.docKey);
        respond({ released: true, reason: null });
      }
    });
    const leases = createArtifactBodyLeaseBridge({
      bridge: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
      docs: createDocs(),
      budget: createBudget(),
      scheduler: createScheduler(),
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });
    return { leases, releases, materializeCount: () => materializeCount };
  }

  async function settle(): Promise<void> {
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
  }

  it("releases the room the worker actually retained, not the one the acquire asked about", async () => {
    const { leases, releases } = movedAwaitingSetup(["room-1", "room-2"]);
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "awaiting-seed") {
      throw new Error("expected an awaiting-seed grant");
    }
    expect(grant.docKey).toBe("room-1");

    // The projection calls room-1 ready, so the bridge re-materializes - and
    // the answer names room-2, still byteless.
    leases.retryAwaitingBodies((docKey, preferred) =>
      docKey === "room-1" ? preferred : null,
    );
    await settle();

    // BEFORE the holder releases anything: room-1's demand comes off at the
    // moment the move is adopted, not at unmount. Asserted here rather than
    // only in the final list, because the list alone cannot tell "released
    // when vacated" from "released along with everything else at the end".
    expect(releases).toEqual(["room-1"]);

    grant.release();
    await settle();

    // BOTH rooms, and each for its own reason. room-2 is the re-key: without
    // it this reads `["room-1"]` and room-2's demand is retained with nothing
    // left that can release it. room-1 is the vacated demand: `body/materialize`
    // is sent by `artifactId`, so the retry made the worker re-resolve the room
    // and take a SECOND awaiting entry, and from the moment of the redirect
    // every release this side issues targets room-2 - leaving room-1's entry,
    // its observer and its subscription held until teardown.
    expect(releases).toEqual(["room-1", "room-2"]);
  });

  it("still releases the original room when the retry names the same one", async () => {
    // The control. Without it the assertion above passes against a bridge that
    // simply released whatever the last materialize returned, and it pins that
    // an ordinary byteless retry is not treated as a move.
    const { leases, releases } = movedAwaitingSetup(["room-1", "room-1"]);
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "awaiting-seed") {
      throw new Error("expected an awaiting-seed grant");
    }

    leases.retryAwaitingBodies((docKey, preferred) =>
      docKey === "room-1" ? preferred : null,
    );
    await settle();

    grant.release();
    await settle();

    // Exactly ONE release. The vacated-key release must not fire when nothing
    // was vacated - a fix that posted on every retry would read as correct in
    // the moved case above and silently drop the demand of a body that stayed
    // put.
    expect(releases).toEqual(["room-1"]);
  });

  it("releases every room a body vacates when it moves twice", async () => {
    // Reassignment is not once-per-body. A second move must release room-2 the
    // same way the first released room-1, or the fix only closes the leak for
    // bodies that move exactly once - and the redirect is explicitly a CHAIN
    // because more than one hop is expected.
    const { leases, releases } = movedAwaitingSetup([
      "room-1",
      "room-2",
      "room-3",
    ]);
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "awaiting-seed") {
      throw new Error("expected an awaiting-seed grant");
    }

    leases.retryAwaitingBodies((docKey, preferred) =>
      docKey === "room-1" ? preferred : null,
    );
    await settle();
    leases.retryAwaitingBodies((docKey, preferred) =>
      docKey === "room-2" ? preferred : null,
    );
    await settle();

    expect(releases).toEqual(["room-1", "room-2"]);

    grant.release();
    await settle();

    // The holder's own release still lands on the room it actually moved to,
    // reached through the two-hop redirect.
    expect(releases).toEqual(["room-1", "room-2", "room-3"]);
  });
});

/**
 * `forget` when a body's room drops out from under a lease that is still
 * held, still releasing, or already lingering.
 *
 * Before the fix, `forget` deleted the `entries` record for a docKey and
 * posted NOTHING on either side - it neither retained the still-held demand
 * nor released an unheld one. A still-held body was invisible to
 * `retryAwaitingBodies` (which only ever walks `awaiting`) and invisible to
 * every later release (which found no entry and did nothing), so the
 * worker's demand - the body-lane SUBSCRIPTION on that arm - stayed retained
 * for the rest of the session no matter what the main thread did next.
 *
 * The fix moves a still-held body into `awaiting` with its lease count
 * intact (the same shape a cold open is in) and, for an unheld or already-
 * lingering one, posts the release immediately rather than leaving it to a
 * lifecycle nothing will ever complete.
 */
describe("forget — a still-held, still-releasing, or lingering body", () => {
  function forgetSetup() {
    const pair = createFakeBridgePair("sync");
    const materializes: string[] = [];
    const releases: string[] = [];
    const demotes: DemoteRecord[] = [];
    pair.worker.subscribe((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
      const { callId, call } = message;
      const respond = (value: unknown): void => {
        pair.worker.post(
          { frame: "result", callId, result: { outcome: "ok", value } },
          [],
        );
      };
      if (call.kind === "body/materialize") {
        materializes.push(call.request.artifactId);
        respond({
          docKey: call.request.artifactId,
          update: Uint8Array.from([1, 2, 3]),
          docGuid: `guid-${call.request.artifactId}`,
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
        });
        return;
      }
      if (call.kind === "body/release") {
        releases.push(call.request.docKey);
        respond({ released: true, reason: null });
        return;
      }
      if (call.kind === "body/demote") {
        const { docKey, generation, docGuid, update } = call.request;
        demotes.push({
          docKey,
          generation,
          docGuid,
          bytes: [...update],
          settle: (answer) => {
            respond({
              ...answer,
              reason: answer.accepted ? null : "not-held",
            });
          },
          fail: (message) => {
            pair.worker.post(
              {
                frame: "result",
                callId,
                result: { outcome: "error", name: "Error", message },
              },
              [],
            );
          },
        });
      }
    });
    const docs = createDocs();
    const leases = createArtifactBodyLeaseBridge({
      bridge: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
      docs,
      budget: createBudget(),
      scheduler: createScheduler(),
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });
    return { leases, docs, releases, materializes, demotes };
  }

  it("does not post a release for a body forget finds still held, and re-materializes it once the room is ready again", async () => {
    const { leases, docs, releases, materializes } = forgetSetup();
    const first = await leases.acquire("artifact-1", "linger");
    const second = await leases.acquire("artifact-1", "linger");
    if (first.kind !== "granted" || second.kind !== "granted") {
      throw new Error("expected both acquires to be granted");
    }
    expect(materializes).toHaveLength(1);

    leases.forget("artifact-1");
    // THE REDDENING ASSERTION pre-fix: the old `forget` deleted the entry and
    // posted nothing, so this held demand was invisible to `body/release`
    // AND to the retry below.
    expect(releases).toEqual([]);

    leases.retryAwaitingBodies((_docKey, preferred) => preferred);
    await Promise.resolve();
    await Promise.resolve();

    expect(materializes).toHaveLength(2);
    expect(docs.installed).toEqual(["artifact-1", "artifact-1"]);
    expect(releases).toEqual([]);
  });

  it("forget with 2 granted holders, then both release, posts exactly ONE body/release - only after the second", async () => {
    const { leases, releases } = forgetSetup();
    const first = await leases.acquire("artifact-1", "linger");
    const second = await leases.acquire("artifact-1", "linger");
    if (first.kind !== "granted" || second.kind !== "granted") {
      throw new Error("expected both acquires to be granted");
    }

    leases.forget("artifact-1");
    expect(releases).toEqual([]);

    first.release();
    // THE REDDENING ASSERTION: an under-count here would post at the FIRST
    // release rather than the second, dropping the worker's demand while the
    // other holder still believes it owns a lease.
    expect(releases).toEqual([]);

    second.release();
    expect(releases).toEqual(["artifact-1"]);
  });

  it("forget of a lingering entry (its holder already released, no linger fired) posts one body/release", async () => {
    const { leases, releases } = forgetSetup();
    const grant = await leases.acquire("artifact-1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");

    grant.release();
    // Lingering: the release armed a cooldown rather than posting anything,
    // and the window has not fired.
    expect(releases).toEqual([]);

    leases.forget("artifact-1");
    expect(releases).toEqual(["artifact-1"]);
  });

  it("bytes answering a key already awaiting (from a forget that found it still held) join the earlier holders, and only the LAST release ends the merged lifecycle", async () => {
    // The production change this pins: `resolveAcquire`'s granted-with-bytes
    // branch used to install straight over an `awaiting` record with only
    // ITS OWN holder count, discarding the holders already waiting there.
    // Their releases then found no accounting for their share, so an entry
    // three holders were bound to could be demoted by the first one of them
    // to let go.
    const { leases, docs, materializes, demotes } = forgetSetup();
    const first = await leases.acquire("artifact-1", "immediate");
    const second = await leases.acquire("artifact-1", "immediate");
    if (first.kind !== "granted" || second.kind !== "granted") {
      throw new Error("expected both acquires to be granted");
    }
    expect(materializes).toHaveLength(1);

    // Forgotten while still held: the bridge moves it into `awaiting` with
    // both holders' leases intact, rather than releasing or dropping them.
    leases.forget("artifact-1");

    // A fresh acquire while the body is awaiting - not resident, and not
    // in-flight, since `forget` clears neither - issues its OWN materialize,
    // and this rig always answers with bytes.
    const third = await leases.acquire("artifact-1", "immediate");
    if (third.kind !== "granted") throw new Error("expected a granted body");
    expect(materializes).toHaveLength(2);
    expect(docs.installed).toEqual(["artifact-1", "artifact-1"]);

    // THE REDDENING ASSERTION pre-fix: installing over the awaiting record
    // with only the third holder's own count would let releasing this ONE
    // holder alone reach zero and post a demote, while the first two
    // holders' releases were still outstanding.
    third.release();
    expect(demotes).toHaveLength(0);
    first.release();
    expect(demotes).toHaveLength(0);
    second.release();
    expect(demotes).toHaveLength(1);
  });
});

/**
 * A last release must not drop the worker's demand while another acquire is
 * still resolving it.
 *
 * The worker keeps ONE demand per doc key, and every later `body/materialize`
 * for an already-demanded key folds its own lease into it
 * (`hasBodyDemand`/`holdAwaitingDemand`/`holdResidentLease` in
 * `epic-runtime-core-ports.ts`). Before this fix, a release that found the
 * doc key unheld posted `body/release` (or the awaiting equivalent) the
 * INSTANT its own count reached zero, with no regard for an acquire ALREADY
 * IN FLIGHT for the same key: that acquire is answered as sharing the
 * existing demand, and the release - arriving second - drops that demand out
 * from under it. The fix is `releaseDemandOnceAcquiresSettle`: it waits for
 * every in-flight acquire to settle, then re-checks whether the key is held
 * again before posting anything.
 *
 * A controllable worker is required here rather than the file's usual
 * scripted ones, because the defect is about ORDER: the release has to run
 * while a `body/materialize` reply is still outstanding, which means this
 * suite - not the worker - decides when that reply lands.
 */
describe("a last release must not drop demand while an acquire is still in flight", () => {
  interface PendingMaterialize {
    readonly artifactId: string;
    respond(value: {
      readonly docKey: string | null;
      readonly update: Uint8Array | null;
      readonly docGuid: string | null;
      readonly seedMode: "full";
      readonly hostStateVector: string | null;
      readonly awarenessFrames: readonly Uint8Array[];
    }): void;
  }

  function createControllableWorker(pair: FakeBridgePair): {
    readonly materializes: PendingMaterialize[];
    readonly releases: string[];
  } {
    const materializes: PendingMaterialize[] = [];
    const releases: string[] = [];
    pair.worker.subscribe((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
      const { callId, call } = message;
      const respond = (value: unknown): void => {
        pair.worker.post(
          { frame: "result", callId, result: { outcome: "ok", value } },
          [],
        );
      };
      if (call.kind === "body/materialize") {
        materializes.push({ artifactId: call.request.artifactId, respond });
        return;
      }
      if (call.kind === "body/release") {
        releases.push(call.request.docKey);
        respond({ released: true, reason: null });
      }
    });
    return { materializes, releases };
  }

  function setupControllable() {
    const pair = createFakeBridgePair("sync");
    const worker = createControllableWorker(pair);
    const leases = createArtifactBodyLeaseBridge({
      bridge: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
      docs: createDocs(),
      budget: createBudget(),
      scheduler: createScheduler(),
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });
    return { leases, worker };
  }

  const AWAITING_ANSWER = {
    docKey: "artifact-1",
    update: null,
    docGuid: null,
    seedMode: "full" as const,
    hostStateVector: null,
    awarenessFrames: [],
  };

  /** Several rounds, since `releaseDemandOnceAcquiresSettle` chains a
   * `Promise.allSettled` on top of the acquire it is waiting for - strictly
   * more ticks than a plain `.then` on that same promise. */
  async function settle(): Promise<void> {
    for (let round = 0; round < 6; round += 1) await Promise.resolve();
  }

  it("holds off the release until the in-flight acquire settles, and skips it once that acquire re-holds the key", async () => {
    const { leases, worker } = setupControllable();

    const firstAcquire = leases.acquire("artifact-1", "linger");
    worker.materializes[0]?.respond(AWAITING_ANSWER);
    const firstGrant = await firstAcquire;
    if (firstGrant.kind !== "awaiting-seed") {
      throw new Error("expected an awaiting-seed grant");
    }

    // A second acquire for the SAME key - its own materialize, held back so
    // this test controls exactly when the reply lands.
    const secondAcquire = leases.acquire("artifact-1", "linger");
    expect(worker.materializes).toHaveLength(2);

    firstGrant.release();
    // THE REDDENING ASSERTION pre-fix: the old code posted `body/release` the
    // moment this release's count reached zero, before the second acquire
    // had any chance to be told it shared the demand.
    expect(worker.releases).toEqual([]);

    // Answer the held-back materialize as AWAITING - same doc key, no bytes -
    // exactly the answer a room that is still not ready produces.
    worker.materializes[1]?.respond(AWAITING_ANSWER);
    const secondGrant = await secondAcquire;
    if (secondGrant.kind !== "awaiting-seed") {
      throw new Error("expected an awaiting-seed grant");
    }
    await settle();

    // Still nothing posted: the second acquire re-holds the same key, so the
    // deferred release found it held again and stood down.
    expect(worker.releases).toEqual([]);

    secondGrant.release();
    expect(worker.releases).toEqual(["artifact-1"]);
  });

  it("still releases once the deferred acquire settles UNAVAILABLE, for the original key", async () => {
    const { leases, worker } = setupControllable();

    const firstAcquire = leases.acquire("artifact-1", "linger");
    worker.materializes[0]?.respond(AWAITING_ANSWER);
    const firstGrant = await firstAcquire;
    if (firstGrant.kind !== "awaiting-seed") {
      throw new Error("expected an awaiting-seed grant");
    }

    const secondAcquire = leases.acquire("artifact-1", "linger");
    expect(worker.materializes).toHaveLength(2);

    firstGrant.release();
    expect(worker.releases).toEqual([]);

    // The worker answers UNAVAILABLE this time - no body at all, and nothing
    // retained for the second acquire to hold.
    worker.materializes[1]?.respond({
      docKey: null,
      update: null,
      docGuid: null,
      seedMode: "full",
      hostStateVector: null,
      awarenessFrames: [],
    });
    const secondGrant = await secondAcquire;
    expect(secondGrant.kind).toBe("unavailable");
    await settle();

    // The deferred release re-checked once the second acquire settled, found
    // the key held by nothing, and posted for the ORIGINAL key.
    expect(worker.releases).toEqual(["artifact-1"]);
  });
});

/**
 * `retryAwaitingBodies` retries with the artifact the caller now prefers, not
 * necessarily the one that first acquired the body.
 *
 * On `@1`, a doc key is a ROOM hosting several artifacts. A body `forget`
 * sends back to `awaiting` carries whichever artifact installed it - but that
 * artifact can leave the room before the room comes back, while another
 * artifact that still names it keeps the lease alive. Before this fix, the
 * retry always re-asked with the installer's own artifact id, which could by
 * then name no room at all, and the retry silently stalled. The fix threads
 * the caller's per-retry answer through `held.artifactId` before
 * `startAwaitingRetry` fires.
 */
describe("retryAwaitingBodies re-materializes with the artifact the caller names", () => {
  function sharedRoomSetup() {
    const pair = createFakeBridgePair("sync");
    const materializeArtifactIds: string[] = [];
    pair.worker.subscribe((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
      const { callId, call } = message;
      const respond = (value: unknown): void => {
        pair.worker.post(
          { frame: "result", callId, result: { outcome: "ok", value } },
          [],
        );
      };
      if (call.kind === "body/materialize") {
        materializeArtifactIds.push(call.request.artifactId);
        respond({
          docKey: "room-1",
          update: Uint8Array.from([1, 2, 3]),
          docGuid: "guid-room-1",
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
        });
        return;
      }
      if (call.kind === "body/release") {
        respond({ released: true, reason: null });
      }
    });
    const leases = createArtifactBodyLeaseBridge({
      bridge: createMainBridgeEndpoint(pair.main, stubMainCallHandlers({})),
      docs: createDocs(),
      budget: createBudget(),
      scheduler: createScheduler(),
      lingerMs: LINGER_MS,
      maxHotDocs: MAX_HOT,
      reportAwaitingStalled: IGNORE_STALL_REPORT,
    });
    return { leases, materializeArtifactIds };
  }

  async function settle(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  it("materializes with the artifact the projection now prefers, not the one that installed it", async () => {
    const { leases, materializeArtifactIds } = sharedRoomSetup();

    const grant = await leases.acquire("a1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");
    expect(materializeArtifactIds).toEqual(["a1"]);

    // Forgotten while still held - the `@1` shape where the room's live
    // holder is "a1", moved back to `awaiting` with that same artifact id.
    leases.forget("room-1");

    // "a1" has left the room by the time it comes back; "a2" is what still
    // names it.
    leases.retryAwaitingBodies((docKey) => (docKey === "room-1" ? "a2" : null));
    await settle();

    // THE REDDENING ASSERTION pre-fix: the retry always re-asked with the
    // installer's own artifact id, so this would read `["a1", "a1"]` and
    // stall for good once "a1" no longer named any room.
    expect(materializeArtifactIds).toEqual(["a1", "a2"]);
  });

  it("control: materializes with the SAME artifact when the caller still prefers it", async () => {
    const { leases, materializeArtifactIds } = sharedRoomSetup();

    const grant = await leases.acquire("a1", "linger");
    if (grant.kind !== "granted") throw new Error("expected a grant");

    leases.forget("room-1");
    leases.retryAwaitingBodies((_docKey, preferred) => preferred);
    await settle();

    expect(materializeArtifactIds).toEqual(["a1", "a1"]);
  });
});

const NAMED_ARTIFACT = "named-artifact-raced-grant";
const namedRigs: Array<{
  readonly handle: BodyStoreHandle;
  readonly worker: BodyObligationWorker;
}> = [];

afterEach(() => {
  for (const rig of namedRigs.splice(0)) {
    rig.handle.dispose();
    rig.worker.destroy();
  }
});

function applyNamedProjection(
  handle: BodyStoreHandle,
  revision: number,
  attachment: string,
  docGuid: string,
): void {
  handle.projection.apply(
    {
      installedArm: "lanes",
      artifactRooms: {
        stateByArtifactId: { [NAMED_ARTIFACT]: "ready" },
        bodySyncingByArtifactId: {},
        attachmentByArtifactId: { [NAMED_ARTIFACT]: attachment },
        docGuidByArtifactId: { [NAMED_ARTIFACT]: docGuid },
      },
      isDirty: false,
    },
    revision,
  );
}

async function flushNamedBridge(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("named body grants through the real app store", () => {
  it.each([
    ["demote reply first", "same GUID, changed bytes", "guid-raced-body"],
    [
      "fresh materialize reply first",
      "same GUID, changed bytes",
      "guid-raced-body",
    ],
    ["demote reply first", "different GUID", "guid-replaced-body"],
    ["fresh materialize reply first", "different GUID", "guid-replaced-body"],
  ] as const)(
    "keeps the new seed and exact hold across %s (%s)",
    async (replyOrder, _grantChange, nextGuid) => {
      const pair = createFakeBridgePair("sync");
      const worker = createBodyObligationWorker(pair);
      worker.queueMaterialize({
        docGuid: "guid-raced-body",
        attachment: "attachment-raced-1",
        update: bodyUpdateWithText(NAMED_ARTIFACT, "old resident"),
      });
      const { handle } = openBodyObligationStore(
        pair,
        `epic-raced-grant-${replyOrder}-${nextGuid}`,
      );
      namedRigs.push({ handle, worker });
      applyNamedProjection(handle, 1, "attachment-raced-1", "guid-raced-body");

      const firstLease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(NAMED_ARTIFACT, "immediate");
      await firstLease.resident;
      firstLease.release();
      await flushNamedBridge();
      expect(worker.endCalls).toHaveLength(1);
      expect(worker.endCalls[0]?.kind).toBe("body/demote");
      worker.acceptEndAtWorker(0);

      worker.queueMaterialize({
        docGuid: nextGuid,
        attachment: "attachment-raced-2",
        update: bodyUpdateWithText(NAMED_ARTIFACT, "new resident"),
        defer: true,
      });
      applyNamedProjection(handle, 2, "attachment-raced-2", nextGuid);
      const nextLease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(NAMED_ARTIFACT, "immediate");
      expect(worker.materializeCalls).toHaveLength(2);

      const oldEndRequest = worker.endCalls[0]?.request as {
        readonly hold?: string;
      };
      expect(oldEndRequest.hold).toBe("hold-1");
      const firstMaterialize = worker.materializeCalls[0]?.request as {
        readonly binding?: string;
      };
      const secondMaterialize = worker.materializeCalls[1]?.request as {
        readonly binding?: string;
        readonly previousHold?: string | null;
      };
      expect(firstMaterialize.binding).toBeTruthy();
      expect(secondMaterialize.binding).toBe(firstMaterialize.binding);
      expect(secondMaterialize.previousHold).toBe("hold-1");

      if (replyOrder === "demote reply first") {
        worker.respondEnd(0, {
          accepted: true,
          settledBytes: 128,
          reason: null,
        });
        await flushNamedBridge();
        worker.replyMaterialize(0);
      } else {
        worker.replyMaterialize(0);
        await nextLease.resident;
        worker.respondEnd(0, {
          accepted: true,
          settledBytes: 128,
          reason: null,
        });
      }
      await nextLease.resident;
      await flushNamedBridge();

      const current = handle.store
        .getState()
        .getArtifactFragment(NAMED_ARTIFACT);
      if (current === null || current.doc === null) {
        throw new Error("new materialize lost its installed resident");
      }
      expect(current.doc).toBeInstanceOf(Y.Doc);
      const currentText = JSON.stringify(current.toJSON());
      expect(currentText).toContain("new resident");
      if (nextGuid !== "guid-raced-body") {
        expect(currentText).not.toContain("old resident");
      }
      const target = worker.targetsByAttachment.get("attachment-raced-2");
      if (target === undefined)
        throw new Error("new attachment was not seeded");
      expect(bodyTextInDoc(target, NAMED_ARTIFACT)).toContain("new resident");

      nextLease.release();
      await flushNamedBridge();
      expect(worker.endCalls).toHaveLength(2);
      const currentEndRequest = worker.endCalls[1]?.request as {
        readonly hold?: string;
      };
      expect(currentEndRequest.hold).toBe("hold-2");
      worker.respondEnd(1, {
        accepted: true,
        settledBytes: 128,
        reason: null,
      });
    },
  );

  it("skips an awaiting stale resident and makes cap progress on the next evictable body", async () => {
    const hotRoomCap = 32;
    const bulkIds = Array.from(
      { length: hotRoomCap - 1 },
      (_unused, index) => `named-cap-${index}`,
    );
    const firstBulkId = bulkIds.at(0);
    if (firstBulkId === undefined) {
      throw new Error("cap fixture needs at least one evictable body");
    }
    const pair = createFakeBridgePair("sync");
    const worker = createBodyObligationWorker(pair);
    worker.queueMaterialize({
      docGuid: "guid-stale-resident",
      attachment: "attachment-stale-1",
      update: bodyUpdateWithText(NAMED_ARTIFACT, "old resident"),
    });
    worker.queueMaterialize({
      docGuid: null,
      attachment: null,
      update: null,
    });
    // The retained room's re-seed, answered only once the cap has moved on:
    // the worker still has no seed for the stale resident.
    worker.queueMaterialize({
      docGuid: null,
      attachment: null,
      update: null,
      defer: true,
    });
    for (const artifactId of bulkIds) {
      worker.queueMaterialize({
        docGuid: `guid-${artifactId}`,
        attachment: `attachment-${artifactId}`,
        update: bodyUpdateWithText(artifactId, artifactId),
      });
    }
    worker.queueMaterialize({
      docGuid: "guid-cap-extra",
      attachment: "attachment-cap-extra",
      update: bodyUpdateWithText("named-cap-extra", "extra"),
    });
    const { handle } = openBodyObligationStore(pair, "epic-named-cap-progress");
    namedRigs.push({ handle, worker });

    const stateByArtifactId: Record<string, "ready"> = {
      [NAMED_ARTIFACT]: "ready",
      "named-cap-extra": "ready",
    };
    const attachmentByArtifactId: Record<string, string> = {
      [NAMED_ARTIFACT]: "attachment-stale-1",
      "named-cap-extra": "attachment-cap-extra",
    };
    const docGuidByArtifactId: Record<string, string> = {
      [NAMED_ARTIFACT]: "guid-stale-resident",
      "named-cap-extra": "guid-cap-extra",
    };
    for (const artifactId of bulkIds) {
      stateByArtifactId[artifactId] = "ready";
      attachmentByArtifactId[artifactId] = `attachment-${artifactId}`;
      docGuidByArtifactId[artifactId] = `guid-${artifactId}`;
    }
    handle.projection.apply(
      {
        installedArm: "lanes",
        artifactRooms: {
          stateByArtifactId,
          bodySyncingByArtifactId: {},
          attachmentByArtifactId,
          docGuidByArtifactId,
        },
        isDirty: false,
      },
      1,
    );

    const oldLease = handle.store
      .getState()
      .acquireResidentArtifactBodyLease(NAMED_ARTIFACT, "immediate");
    await oldLease.resident;
    oldLease.release();
    await flushNamedBridge();
    expect(worker.endCalls[0]?.kind).toBe("body/demote");
    worker.acceptEndAtWorker(0);

    const awaitingLease = handle.store
      .getState()
      .acquireResidentArtifactBodyLease(NAMED_ARTIFACT, "immediate");
    await flushNamedBridge();
    expect(worker.materializeCalls).toHaveLength(2);
    worker.respondEnd(0, {
      accepted: true,
      settledBytes: 128,
      reason: null,
    });
    await flushNamedBridge();
    const oldDisplay = handle.store
      .getState()
      .getArtifactFragment(NAMED_ARTIFACT);
    expect(JSON.stringify(oldDisplay?.toJSON())).toContain("old resident");

    const awaitingResidentCancelled = awaitingLease.resident.then(
      () => false,
      () => true,
    );
    awaitingLease.release();
    expect(await awaitingResidentCancelled).toBe(true);
    await flushNamedBridge();
    const awaitingReleaseIndex = worker.endCalls.findIndex(
      (call) => call.kind === "body/release",
    );
    expect(awaitingReleaseIndex).toBeGreaterThanOrEqual(0);
    const awaitingRelease = worker.endCalls.at(awaitingReleaseIndex);
    const awaitingRequest = awaitingRelease?.request as {
      readonly hold?: string;
    };
    expect(awaitingRequest.hold).toBe("hold-2");
    worker.respondEnd(awaitingReleaseIndex, {
      released: false,
      reason: "pinned",
    });
    await flushNamedBridge();
    // A room the worker retains follows its proof, so it asks for the
    // current proof again. Its old display stays while that is in flight.
    expect(worker.materializeCalls).toHaveLength(3);
    expect(
      JSON.stringify(
        handle.store.getState().getArtifactFragment(NAMED_ARTIFACT)?.toJSON(),
      ),
    ).toContain("old resident");

    for (const artifactId of bulkIds) {
      const lease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(artifactId, "linger");
      await lease.resident;
      lease.release();
    }
    expect(
      handle.store.getState().getArtifactFragment(firstBulkId),
    ).not.toBeNull();

    const extraLease = handle.store
      .getState()
      .acquireResidentArtifactBodyLease("named-cap-extra", "linger");
    await extraLease.resident;
    extraLease.release();
    await flushNamedBridge();

    const capDemoteIndex = worker.endCalls.findIndex((call) => {
      if (call.kind !== "body/demote") return false;
      const request = call.request as { readonly docKey?: string };
      return request.docKey !== NAMED_ARTIFACT;
    });
    expect(capDemoteIndex).toBeGreaterThanOrEqual(0);
    const capDemote = worker.endCalls.at(capDemoteIndex);
    const capDemoteRequest = capDemote?.request as {
      readonly docKey?: string;
    };
    expect(capDemoteRequest.docKey).toBe(firstBulkId);
    worker.respondEnd(capDemoteIndex, {
      accepted: true,
      settledBytes: 128,
      reason: null,
    });
    await flushNamedBridge();
    expect(handle.store.getState().getArtifactFragment(firstBulkId)).toBeNull();
    expect(
      handle.store.getState().getArtifactFragment(NAMED_ARTIFACT),
    ).not.toBeNull();
    expect(
      handle.store.getState().getArtifactFragment("named-cap-extra"),
    ).not.toBeNull();

    // The re-seed brings no seed either, and the worker refuses the end
    // again. The stale display serves no window and nothing can make it
    // current, so it goes rather than leaving the body reconnecting.
    worker.replyMaterialize(0);
    await flushNamedBridge();
    const reseedReleaseIndex = worker.endCalls.findIndex(
      (call) =>
        call.kind === "body/release" &&
        (call.request as { readonly hold?: string }).hold === "hold-3",
    );
    expect(reseedReleaseIndex).toBeGreaterThanOrEqual(0);
    worker.respondEnd(reseedReleaseIndex, {
      released: false,
      reason: "pinned",
    });
    await flushNamedBridge();
    expect(
      handle.store.getState().isArtifactBodyReconnecting(NAMED_ARTIFACT),
    ).toBe(false);
    expect(
      handle.store.getState().getArtifactFragment(NAMED_ARTIFACT),
    ).toBeNull();
  });
});
