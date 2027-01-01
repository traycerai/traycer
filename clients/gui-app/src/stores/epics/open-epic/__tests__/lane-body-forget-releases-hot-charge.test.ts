/**
 * `forget()` must release the hot-doc charge, not just drop the entry.
 *
 * When a room disappears, the caller destroys its main-thread document.
 * Leaving it charged can evict unrelated live documents.
 *
 * ## Why the method's own doc comment does not excuse it
 *
 * The worker has no replica to demote, but the main budget still owns
 * the charge. Settle zero cold bytes because no bytes come back.
 */
import { describe, expect, it } from "vitest";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import {
  createFakeBridgePair,
  type FakeBridgePair,
} from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RuntimeScheduler } from "@traycer-clients/shared/replica-runtime";
import {
  createArtifactBodyLeaseBridge,
  type ArtifactBodyLeaseBridge,
  type HotBodyBudget,
  type MainThreadBodyDocs,
} from "../runtime/worker/artifact-body-lease-bridge";

const LINGER_MS = 60_000;
const MAX_HOT = 10;
const ARTIFACT_ID = "artifact-1";
const DOC_KEY = "room-1";
/** Any non-empty payload: the charge is taken on `update.byteLength`. */
const BODY_BYTES = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);

/**
 * Answers every `body/materialize` with bytes, so installation charges hot.
 *
 * Post through unknown because the generic result does not narrow across
 * the frame union and triggers no-unsafe-assignment.
 */
function createGrantingWorker(pair: FakeBridgePair): void {
  pair.worker.subscribe((message) => {
    if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
    const { callId, call } = message;
    if (call.kind !== "body/materialize") return;
    const respond = (value: unknown): void => {
      pair.worker.post(
        { frame: "result", callId, result: { outcome: "ok", value } },
        [],
      );
    };
    respond({
      docKey: DOC_KEY,
      update: BODY_BYTES,
      docGuid: "guid-1",
      seedMode: "full",
      hostStateVector: null,
      awarenessFrames: [],
    });
  });
}

interface BudgetLog {
  readonly charged: ReadonlyArray<{
    readonly docKey: string;
    readonly bytes: number;
  }>;
  readonly settled: ReadonlyArray<{
    readonly docKey: string;
    readonly settledBytes: number;
  }>;
}

function createRecordingBudget(): { port: HotBodyBudget; log: BudgetLog } {
  const charged: { docKey: string; bytes: number }[] = [];
  const settled: { docKey: string; settledBytes: number }[] = [];
  return {
    port: {
      chargeHot: (docKey, bytes) => charged.push({ docKey, bytes }),
      settleCold: (docKey, settledBytes) =>
        settled.push({ docKey, settledBytes }),
    },
    log: { charged, settled },
  };
}

function createInertDocs(): MainThreadBodyDocs {
  return {
    install: () => undefined,
    encode: () => Uint8Array.from([]),
    drop: () => undefined,
    has: () => false,
    applyRemoteAwareness: () => undefined,
  };
}

function createInertScheduler(): RuntimeScheduler {
  return {
    schedule: () => ({ cancel: () => undefined }),
    scheduleMicrotask: (callback) => callback(),
  };
}

function setup(): { leases: ArtifactBodyLeaseBridge; log: BudgetLog } {
  const pair = createFakeBridgePair("sync");
  createGrantingWorker(pair);
  const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
  const budget = createRecordingBudget();
  const leases = createArtifactBodyLeaseBridge({
    bridge: main,
    docs: createInertDocs(),
    budget: budget.port,
    scheduler: createInertScheduler(),
    lingerMs: LINGER_MS,
    maxHotDocs: MAX_HOT,
    reportAwaitingStalled: () => undefined,
  });
  return { leases, log: budget.log };
}

describe("forget() - the binding-epoch drop path", () => {
  it("releases the hot charge it was given at installation", async () => {
    const { leases, log } = setup();

    const grant = await leases.acquire(ARTIFACT_ID, "linger");
    if (grant.kind !== "granted") {
      throw new Error(`expected a granted lease, got ${grant.kind}`);
    }

    // Prove there was a charge to release.
    expect(log.charged).toEqual([
      { docKey: DOC_KEY, bytes: BODY_BYTES.byteLength },
    ]);
    expect(log.settled).toEqual([]);

    // The room is gone - `dropBodiesWhoseRoomIsGone`'s call, verbatim.
    leases.forget(DOC_KEY);

    expect(log.settled).toEqual([{ docKey: DOC_KEY, settledBytes: 0 }]);
  });

  it("stays silent for a doc key it never held", () => {
    const { leases, log } = setup();

    // Settling an unknown key would credit bytes never charged.
    leases.forget("room-never-held");

    expect(log.charged).toEqual([]);
    expect(log.settled).toEqual([]);
  });
});
