/**
 * The runtime host booting inside a real worker realm.
 *
 * Every other suite in this directory drives the host over a fake bridge pair
 * on one thread. This one loads the worker module graph with `new Worker(...)`
 * and reads what comes back off a real `postMessage`, which is the only way to
 * observe three things no same-thread test can:
 *
 * - the graph is IMPORTABLE in a worker realm at all - no module in it reaches
 *   for a DOM global at import time, and since the flip that graph is the whole
 *   composition root rather than just the bridge;
 * - `ready` survives the structured clone, carrying the protocol version the
 *   main side negotiates against;
 * - the composition runs BEFORE `ready`, which is what makes `ready` mean "I
 *   can serve" rather than "I have loaded".
 *
 * It boots `test-support/boot-probe-worker-entry.ts` rather than the shipped
 * entry, and that module's header says why: the shim's `self` is window-shaped,
 * so the shipped entry's scope guard refuses it - correctly. The guard is
 * pinned separately in both directions.
 */
import "@vitest/web-worker";
import { describe, expect, it } from "vitest";
// The CONSTANT, never a literal. This handshake broke silently at the v11
// bump and stayed broken because nothing ran it: a hardcoded version turns a
// negotiation pin into a countdown to the next bump.
import { RUNTIME_BRIDGE_PROTOCOL_VERSION } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { EpicArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import type { RecordedSession } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import { createRecordingAccountingPort } from "../../../test-support/accounting-port-fixture";
import type { EpicRuntimeProjection } from "../../epic-runtime-projection";
import { spawnEpicRuntimeWorker } from "../spawn-epic-runtime-worker";

const BOOT_TIMEOUT_MS = 10_000;

interface WorkerFrame {
  readonly frame: string;
  readonly event: { readonly kind: string };
}

function isWorkerFrame(value: unknown): value is WorkerFrame {
  if (typeof value !== "object" || value === null) return false;
  const event: unknown = Reflect.get(value, "event");
  if (typeof event !== "object" || event === null) return false;
  return typeof Reflect.get(event, "kind") === "string";
}

/**
 * Every frame up to and including the first of `kind`.
 *
 * Collecting rather than taking the first is the point, and it is a lesson
 * this file learned the hard way: the composition emits before `ready` does,
 * so a first-frame assertion pins whichever side effect happens to come first
 * and reds every time one is added. What matters is which frames arrived and
 * in what ORDER - so the failure message names what was seen.
 */
function framesUntil(worker: Worker, kind: string): Promise<WorkerFrame[]> {
  return new Promise<WorkerFrame[]>((resolve, reject) => {
    const seen: WorkerFrame[] = [];
    const timer = setTimeout(() => {
      reject(
        new Error(
          `no ${kind} frame within ${String(BOOT_TIMEOUT_MS)}ms; saw ${
            seen.length === 0
              ? "nothing"
              : seen.map((frame) => describeFrame(frame)).join(", ")
          }`,
        ),
      );
    }, BOOT_TIMEOUT_MS);
    worker.addEventListener("message", (event: MessageEvent) => {
      const data: unknown = event.data;
      if (!isWorkerFrame(data)) return;
      seen.push(data);
      if (data.event.kind !== kind) return;
      clearTimeout(timer);
      resolve(seen);
    });
    worker.addEventListener("error", (event: ErrorEvent) => {
      clearTimeout(timer);
      reject(new Error(`worker failed to load: ${event.message}`));
    });
  });
}

/**
 * A frame's kind, plus a `fatal`'s message.
 *
 * Without the message a composition failure reads as "saw fatal" and the
 * diagnosis costs a round trip. The fatal IS the diagnosis - it carries what
 * threw inside the worker, where no stack reaches the suite.
 */
function describeFrame(frame: WorkerFrame): string {
  if (frame.event.kind !== "fatal") return frame.event.kind;
  const message: unknown = Reflect.get(frame.event, "message");
  return `fatal(${typeof message === "string" ? message : "?"})`;
}

function bootProbeWorker(): Worker {
  return new Worker(
    new URL("../test-support/boot-probe-worker-entry.ts", import.meta.url),
    { type: "module" },
  );
}

function bootstrapFrame(protocolVersion: number): unknown {
  return {
    frame: "event",
    event: {
      kind: "bootstrap",
      bootstrap: {
        protocolVersion,
        epicId: "boot-probe-epic",
        hostId: "boot-probe-host",
        windowLabel: "boot-probe",
      },
    },
  };
}

describe("the runtime worker host in a worker realm", () => {
  it("answers the bootstrap handshake with ready over a real postMessage", async () => {
    const worker = bootProbeWorker();

    try {
      const frames = framesUntil(worker, "ready");
      // `ready` answers a bootstrap; it is not a boot announcement. Sending
      // the handshake is what makes this a test of the version negotiation
      // rather than of module loading, and a worker that loads but disagrees
      // on the version answers `fatal` here instead.
      worker.postMessage(bootstrapFrame(RUNTIME_BRIDGE_PROTOCOL_VERSION));
      const received = await frames;

      // Asserted as the whole frame rather than by reaching into it: the shape
      // is the contract the main side parses, and a test that plucked
      // `protocolVersion` out would still pass if the envelope changed.
      expect(received.at(-1)).toEqual({
        frame: "event",
        event: {
          kind: "ready",
          protocolVersion: RUNTIME_BRIDGE_PROTOCOL_VERSION,
        },
      });
    } finally {
      worker.terminate();
    }
  });

  it("registers the runtime's books before it answers ready", async () => {
    // The ordering IS the contract. `ready` is what makes main start sending
    // calls, so a core installed after it leaves a window where the worker
    // answers "not held" to reads the runtime could have served - and a books
    // registration after it leaves the accountant blind to a runtime that is
    // already allocating.
    const worker = bootProbeWorker();

    try {
      const frames = framesUntil(worker, "ready");
      worker.postMessage(bootstrapFrame(RUNTIME_BRIDGE_PROTOCOL_VERSION));
      const kinds = (await frames).map((frame) => frame.event.kind);

      expect(kinds).toContain("accounting/books");
      expect(kinds.indexOf("accounting/books")).toBeLessThan(
        kinds.indexOf("ready"),
      );
    } finally {
      worker.terminate();
    }
  });

  it("answers a version-skewed bootstrap with fatal, and composes nothing", async () => {
    // Two claims, and the second is the one worth having: a worker that
    // disagrees on the version must not build a runtime. If it did, it would
    // register books and open streams for a session main is about to reject,
    // and the books would then hold a runtime nothing can reach.
    const worker = bootProbeWorker();

    try {
      const frames = framesUntil(worker, "fatal");
      worker.postMessage(bootstrapFrame(9));
      const received = await frames;

      expect(received.at(-1)).toMatchObject({
        frame: "event",
        event: { kind: "fatal" },
      });
      expect(JSON.stringify(received.at(-1))).toContain("protocol mismatch");
      expect(received.map((frame) => frame.event.kind)).not.toContain(
        "accounting/books",
      );
    } finally {
      worker.terminate();
    }
  });
});

const RECORDS = "epic.state.subscribe";
const STATUS = "epic.status.subscribe";
const EPOCH = "task-epoch";
const OTHER = "next-task-epoch";

function openOn(session: RecordedSession, major: number, minor: number): void {
  session.setNegotiatedVersion({ major, minor });
  session.emitStatus("open", null);
}

function statusSnapshot(
  authorityEpoch: string,
  artifactPair: EpicArtifactPair | null,
) {
  return {
    kind: "snapshot",
    authorityEpoch,
    artifactPair,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    durability: "cloud",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
    hasBinaryPayload: false,
  };
}

function stateSnapshot(authorityEpoch: string, title: string) {
  return {
    kind: "snapshot",
    authorityEpoch,
    position: 4,
    basis: "cold",
    reconciledWithCloud: true,
    epicMeta: { revision: 1, meta: { title, updatedAt: 1 } },
    commentThreads: [
      {
        artifactId: "artifact",
        threadId: "thread",
        resolved: false,
        createdAt: 1,
        comments: [],
        data: { createdByUserId: "user" },
        revision: 1,
      },
    ],
    hasBinaryPayload: false,
  };
}

function laterStateSnapshot(authorityEpoch: string, title: string) {
  const snapshot = stateSnapshot(authorityEpoch, title);
  return {
    ...snapshot,
    position: 5,
    epicMeta: {
      revision: 2,
      meta: { ...snapshot.epicMeta.meta, updatedAt: 2 },
    },
  };
}

const LEGACY_ROWS = {
  artifactRecords: [
    {
      kind: "spec",
      id: "artifact",
      folderName: "artifact",
      title: "Artifact",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      layout: "folder",
      revision: 1,
    },
  ],
  deletedArtifacts: [
    {
      kind: "spec",
      id: "retired",
      title: "Retired",
      deletedAt: "2026-01-01T00:00:00.000Z",
      revision: 1,
    },
  ],
};

async function openRecordsWorker(options: {
  readonly major: 1 | 2;
  readonly statusMinor: 3 | 4;
  readonly hostId?: string;
  readonly waitForRecordsLead?: boolean;
}) {
  const { major, statusMinor } = options;
  const hostId = options.hostId ?? "worker-records-host";
  const recording = createRecordingStreamClient();
  const worker = bootProbeWorker();
  const applied: Partial<EpicRuntimeProjection>[] = [];
  const writes: unknown[] = [];
  const faults: string[] = [];
  let view: Partial<EpicRuntimeProjection> = {
    artifactRecordMode: null,
    snapshotFetchError: null,
  };
  recording.setMethodVersion(RECORDS, { major, minor: major === 1 ? 7 : 0 });
  recording.setMethodVersion(STATUS, { major: 1, minor: statusMinor });
  const handle = spawnEpicRuntimeWorker<Partial<EpicRuntimeProjection>>({
    epicId: "worker-records-task",
    hostId,
    windowLabel: "records-worker-test",
    createWorker: () => ({
      postMessage: (message, transfers) =>
        worker.postMessage(message, transfers),
      addEventListener: (_kind, listener) =>
        worker.addEventListener("message", listener),
      removeEventListener: (_kind, listener) =>
        worker.removeEventListener("message", listener),
      terminate: () => worker.terminate(),
      onWorkerFault: (listener) =>
        worker.addEventListener("error", (error) => listener(error.message)),
    }),
    relay: {
      log: () => {},
      fatal: (message) => faults.push(message),
    },
    methodSupport: {
      getMethodSupport: () => "supported",
      subscribeMethodSupport: () => () => {},
    },
    streams: recording.client,
    accounting: createRecordingAccountingPort().port,
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
    laneUnary: () =>
      Promise.resolve({ ok: false, reason: "Unavailable in fixture" }),
    writeCommand: (_id, intent) => {
      writes.push(intent);
      return Promise.resolve({ ok: true, hostId });
    },
    projection: {
      accept: (value): Partial<EpicRuntimeProjection> | null =>
        typeof value === "object" && value !== null ? value : null,
      apply: (patch) => {
        applied.push(patch);
        view = { ...view, ...patch };
      },
      reject: (reason) => faults.push(reason),
    },
  });
  // The port answers behind prior inbound stream frames on the same bridge.
  const settle = async (): Promise<void> => {
    await handle.port.call("root/encode", {}, []);
    expect(faults).toEqual([]);
  };
  const sessions = (method: string) =>
    recording.opened().filter((session) => session.method === method);
  const latest = (method: string): RecordedSession => {
    const found = sessions(method).at(-1);
    if (found === undefined) throw new Error(`No ${method} session`);
    return found;
  };
  try {
    await handle.ready;
    await settle();
    const status = latest(STATUS);
    openOn(status, 1, statusMinor);
    if (options.waitForRecordsLead !== true)
      openOn(latest(RECORDS), major, major === 1 ? 7 : 0);
    return {
      handle,
      recording,
      status,
      latest,
      sessions,
      applied,
      settle,
      writes,
      view: () => view,
    };
  } catch (error) {
    handle.dispose();
    throw error;
  }
}

function projectedPosition(authorityEpoch: string, position: number) {
  return { major: 2, authorityEpoch, projectedPosition: position };
}

function resumeState(
  session: RecordedSession,
  authorityEpoch: string,
  position: number,
): void {
  session.emitFrame(
    {
      kind: "resumed",
      authorityEpoch,
      position,
      reconciledWithCloud: true,
      hasBinaryPayload: false,
    },
    null,
  );
}

function refuseRecords(session: RecordedSession): void {
  session.emitStatus("closed", {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "PAIR_NOT_SELECTED",
      reason: "Pair was refused",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
}

function grantOwner(status: RecordedSession, securityEpoch: number): void {
  status.emitFrame(
    {
      kind: "permissionChanged",
      authorityEpoch: EPOCH,
      securityEpoch,
      permissionRole: "owner",
      hasBinaryPayload: false,
    },
    null,
  );
}
describe("artifact record modes in the worker", () => {
  it("applies an exact-epoch state@2 lead only after a task selection", async () => {
    const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
    try {
      const first = rig.latest(RECORDS);
      rig.status.emitFrame(
        { ...statusSnapshot(EPOCH, null), permissionRole: null },
        null,
      );
      first.emitFrame(stateSnapshot(EPOCH, "Before selection"), null);
      rig.status.emitFrame(
        {
          kind: "artifactPairSelected",
          authorityEpoch: OTHER,
          artifactPair: "state2Index1",
          hasBinaryPayload: false,
        },
        null,
      );
      await rig.settle();
      expect(rig.view().artifactRecordMode).toBeNull();
      expect(rig.view().accessLost).not.toBe(true);
      expect(rig.view().epic?.title).not.toBe("Before selection");

      rig.status.emitFrame(
        {
          kind: "artifactPairSelected",
          authorityEpoch: EPOCH,
          artifactPair: "state2Index1",
          hasBinaryPayload: false,
        },
        null,
      );
      await rig.settle();
      const selected = rig.latest(RECORDS);
      expect(selected).not.toBe(first);
      openOn(selected, 2, 0);
      first.emitFrame(stateSnapshot(EPOCH, "Superseded stream"), null);
      selected.emitFrame(stateSnapshot(OTHER, "Wrong epoch"), null);
      await rig.settle();
      expect(rig.view().artifactRecordMode).toBeNull();

      selected.emitFrame(stateSnapshot(EPOCH, "Selected metadata"), null);
      await rig.settle();
      expect(
        rig.applied.find(
          (patch) => patch.artifactRecordMode?.pair === "state2Index1",
        ),
      ).toMatchObject({
        artifactRecordMode: { pair: "state2Index1", authorityEpoch: EPOCH },
        epic: { title: "Selected metadata" },
        commentThreads: {
          byArtifactId: { artifact: [{ threadId: "thread" }] },
        },
      });
      expect(rig.view().artifacts?.allIds).toEqual([]);
      expect(rig.view().deletedArtifacts?.allIds).toEqual([]);
    } finally {
      rig.handle.dispose();
    }
  });

  it("keeps an old peer's complete state@1 artifact and tombstone projection", async () => {
    const rig = await openRecordsWorker({ major: 1, statusMinor: 3 });
    try {
      rig.status.emitFrame(statusSnapshot(EPOCH, null), null);
      rig
        .latest(RECORDS)
        .emitFrame(
          { ...stateSnapshot(EPOCH, "Legacy metadata"), ...LEGACY_ROWS },
          null,
        );
      await rig.settle();
      expect(rig.view().artifactRecordMode).toBeNull();
      expect(rig.view().artifacts?.allIds).toEqual(["artifact"]);
      expect(rig.view().deletedArtifacts?.allIds).toEqual(["retired"]);
      expect(rig.view().epic?.title).toBe("Legacy metadata");
    } finally {
      rig.handle.dispose();
    }
  });

  it("clears the old row population and offers a cold cursor when the selected major changes", async () => {
    const rig = await openRecordsWorker({ major: 1, statusMinor: 4 });
    try {
      const v1 = rig.latest(RECORDS);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state1"), null);
      v1.emitFrame(
        { ...stateSnapshot(EPOCH, "Whole tree"), ...LEGACY_ROWS },
        null,
      );
      await rig.settle();
      expect(rig.view().artifacts?.allIds).toEqual(["artifact"]);
      expect(rig.view().artifactRecordMode?.pair).toBe("state1");

      rig.recording.setMethodVersion(RECORDS, { major: 2, minor: 0 });
      rig.status.emitFrame(statusSnapshot(OTHER, "state2Index1"), null);
      await rig.settle();
      const v2 = rig.latest(RECORDS);
      expect(v2).not.toBe(v1);
      expect(v2.initialParams).toEqual({
        epicId: "worker-records-task",
        resume: null,
      });
      expect(rig.view().artifacts?.allIds).toEqual([]);
      expect(rig.view().deletedArtifacts?.allIds).toEqual([]);
      expect(rig.view().artifactRecordMode).toBeNull();

      openOn(v2, 2, 0);
      v1.emitFrame(
        { ...stateSnapshot(EPOCH, "Late records"), ...LEGACY_ROWS },
        null,
      );
      v2.emitFrame(stateSnapshot(OTHER, "Only metadata"), null);
      await rig.settle();
      expect(rig.view().artifactRecordMode).toMatchObject({
        pair: "state2Index1",
        authorityEpoch: OTHER,
      });
      expect(rig.view().epic?.title).toBe("Only metadata");

      const back = "whole-tree-again";
      rig.status.emitFrame(statusSnapshot(back, "state1"), null);
      await rig.settle();
      const awaitingState1 = rig.latest(RECORDS);
      openOn(awaitingState1, 2, 0);
      awaitingState1.emitFrame(stateSnapshot(back, "Wrong major"), null);
      await rig.settle();
      expect(rig.view().artifactRecordMode).toBeNull();
      expect(rig.view().epic?.title).not.toBe("Wrong major");

      rig.recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
      awaitingState1.emitStatus("reconnecting", null);
      await rig.settle();
      expect(awaitingState1.readParams()).toMatchObject({ resume: null });
      openOn(awaitingState1, 1, 7);
      awaitingState1.emitFrame(
        { ...stateSnapshot(back, "Whole tree again"), ...LEGACY_ROWS },
        null,
      );
      await rig.settle();
      expect(rig.view().artifactRecordMode).toMatchObject({
        pair: "state1",
        authorityEpoch: back,
      });
      expect(rig.view().artifacts?.allIds).toEqual(["artifact"]);
    } finally {
      rig.handle.dispose();
    }
  });

  it("holds the cycle across continuation and waits for a new lead on re-declare", async () => {
    const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
    try {
      const records = rig.latest(RECORDS);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      records.emitFrame(stateSnapshot(EPOCH, "Read contract"), null);
      await rig.settle();
      const current = rig.view().artifactRecordMode;
      expect(current?.pair).toBe("state2Index1");
      records.emitContinuity("reconnecting", "held");
      rig.status.emitContinuity("reconnecting", "held");
      await rig.settle();
      expect(rig.view().artifactRecordMode).toBeNull();
      records.emitContinuity("open", "continued");
      rig.status.emitContinuity("open", "continued");
      await rig.settle();
      expect(rig.view().artifactRecordMode).toEqual(current);

      records.emitStatus("reconnecting", null);
      await rig.settle();
      expect(records.readParams()).toMatchObject({
        resume: projectedPosition(EPOCH, 4),
      });
      openOn(records, 2, 0);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      await rig.settle();
      expect(rig.view().artifactRecordMode).toBeNull();

      await expect(
        rig.handle.port.call(
          "command/enqueue",
          {
            intent: {
              kind: "update-epic-title",
              title: "Queued title",
              updatedAt: 2,
            },
          },
          [],
        ),
      ).resolves.toMatchObject({ outcome: "enqueued" });
      await rig.settle();
      expect(rig.writes).toEqual([]);

      resumeState(records, EPOCH, 4);
      await rig.settle();
      expect(rig.view().artifactRecordMode).toMatchObject({
        pair: "state2Index1",
        authorityEpoch: EPOCH,
      });
      expect(rig.view().artifactRecordMode?.cycle).not.toBe(current?.cycle);
      expect(rig.writes).toHaveLength(1);
    } finally {
      rig.handle.dispose();
    }
  });

  it("reopens a gap from the last applied projected position", async () => {
    const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
    try {
      const records = rig.latest(RECORDS);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      records.emitFrame(stateSnapshot(EPOCH, "Before gap"), null);
      await rig.settle();
      function sendDelta(
        session: RecordedSession,
        seq: number,
        title: string,
      ): void {
        session.emitFrame(
          {
            kind: "delta",
            authorityEpoch: EPOCH,
            seq,
            epicMeta: { revision: seq, meta: { title } },
            commentThreadUpserts: [],
            commentThreadRemovals: [
              { artifactId: "artifact", threadId: "thread", revision: seq },
            ],
            hasBinaryPayload: false,
          },
          null,
        );
      }
      sendDelta(records, 6, "Gap");
      await rig.settle();
      const replay = rig.latest(RECORDS);
      expect(replay).not.toBe(records);
      expect(replay.initialParams).toMatchObject({
        resume: projectedPosition(EPOCH, 4),
      });
      expect(rig.view().epic?.title).toBe("Before gap");
      expect(rig.view().artifactRecordMode).toBeNull();
      openOn(replay, 2, 0);
      resumeState(replay, EPOCH, 4);
      sendDelta(replay, 5, "Replayed");
      await rig.settle();
      expect(rig.view().epic?.title).toBe("Replayed");
      expect(rig.view().commentThreads?.byArtifactId.artifact).toEqual([]);
    } finally {
      rig.handle.dispose();
    }
  });

  it("spends one refused attempt per selected epoch across equivalent snapshots", async () => {
    const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
    try {
      rig.status.emitFrame(statusSnapshot(EPOCH, null), null);
      refuseRecords(rig.latest(RECORDS));
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      await rig.settle();
      expect(rig.sessions(RECORDS)).toHaveLength(2);
      refuseRecords(rig.latest(RECORDS));
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      await rig.settle();
      expect(rig.sessions(RECORDS)).toHaveLength(2);
      expect(rig.view().artifactRecordMode).toBeNull();
      rig.status.emitFrame(statusSnapshot(OTHER, "state2Index1"), null);
      await rig.settle();
      expect(rig.sessions(RECORDS)).toHaveLength(3);
    } finally {
      rig.handle.dispose();
    }
  });
});

describe("fresh status and records on an open task", () => {
  it("reopens a same-epoch records lead that raced the fresh status answer", async () => {
    const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
    try {
      const initial = rig.latest(RECORDS);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      initial.emitFrame(stateSnapshot(EPOCH, "Initial metadata"), null);
      await rig.settle();
      // This re-declare starts while status is still current for EPOCH.
      initial.emitStatus("reconnecting", null);
      await rig.settle();
      initial.readParams();
      rig.status.emitStatus("reconnecting", null);
      openOn(initial, 2, 0);
      initial.emitFrame(stateSnapshot(EPOCH, "Early records"), null);
      await rig.settle();
      expect(rig.view().artifactRecordMode).toBeNull();
      expect(rig.view().epic?.title).toBe("Initial metadata");

      openOn(rig.status, 1, 4);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      await rig.settle();
      const retried = rig.latest(RECORDS);
      expect(retried).not.toBe(initial);
      openOn(retried, 2, 0);
      retried.emitFrame(
        {
          ...laterStateSnapshot(EPOCH, "Fresh metadata"),
          basis: "resumeTooOld",
        },
        null,
      );
      await rig.settle();
      expect(rig.view().artifactRecordMode?.pair).toBe("state2Index1");
      expect(rig.view().epic?.title).toBe("Fresh metadata");
    } finally {
      rig.handle.dispose();
    }
  });

  it("waits for the current status negotiation before applying an early state@1 lead", async () => {
    const rig = await openRecordsWorker({ major: 1, statusMinor: 3 });
    try {
      const records = rig.latest(RECORDS);
      rig.status.emitFrame(statusSnapshot(EPOCH, null), null);
      records.emitFrame(
        { ...stateSnapshot(EPOCH, "Original metadata"), ...LEGACY_ROWS },
        null,
      );
      await rig.settle();
      expect(rig.view().epic?.title).toBe("Original metadata");

      rig.status.emitStatus("reconnecting", null);
      records.emitStatus("reconnecting", null);
      openOn(records, 1, 7);
      records.emitFrame(
        { ...stateSnapshot(EPOCH, "Unchecked metadata"), ...LEGACY_ROWS },
        null,
      );
      await rig.settle();
      expect(rig.view().epic?.title).toBe("Original metadata");

      openOn(rig.status, 1, 4);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state1"), null);
      await rig.settle();
      const next = rig.latest(RECORDS);
      expect(next).not.toBe(records);
      openOn(next, 1, 7);
      next.emitFrame(
        {
          ...laterStateSnapshot(EPOCH, "Checked metadata"),
          ...LEGACY_ROWS,
          basis: "resumeTooOld",
        },
        null,
      );
      await rig.settle();
      expect(rig.view().epic?.title).toBe("Checked metadata");
      expect(rig.view().artifactRecordMode?.pair).toBe("state1");
    } finally {
      rig.handle.dispose();
    }
  });

  it.each(["before the first frame", "after the lead"] as const)(
    "charges a refusal after automatic re-declare %s to the current selection",
    async (timing) => {
      const beforeLead = timing === "before the first frame";
      const rig = await openRecordsWorker({
        major: 2,
        statusMinor: 4,
        waitForRecordsLead: beforeLead,
      });
      try {
        const records = rig.latest(RECORDS);
        rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
        if (!beforeLead)
          records.emitFrame(stateSnapshot(EPOCH, "Available"), null);
        await rig.settle();

        if (beforeLead) {
          records.emitRetryableReconnect({
            code: "EPIC_INIT_FAILED",
            reason: "Retrying before the first record frame",
            retryable: true,
            incompatibleMethods: null,
            upgradeGuidance: null,
          });
        } else {
          records.emitStatus("reconnecting", null);
        }
        await rig.settle();
        records.readParams();
        refuseRecords(records);
        rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
        await rig.settle();
        expect(rig.sessions(RECORDS)).toHaveLength(1);
        expect(rig.view().snapshotFetchError).toBeNull();

        rig.status.emitFrame(statusSnapshot(OTHER, "state2Index1"), null);
        await rig.settle();
        expect(rig.sessions(RECORDS)).toHaveLength(2);
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it("requires a fresh status snapshot after a security-epoch permission transition", async () => {
    const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
    try {
      const records = rig.latest(RECORDS);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      records.emitFrame(stateSnapshot(EPOCH, "Current title"), null);
      await rig.settle();
      const before = rig.view().artifactRecordMode?.cycle;
      expect(before).toBeTypeOf("number");

      records.emitContinuity("reconnecting", "held");
      await expect(
        rig.handle.port.call(
          "command/enqueue",
          {
            intent: {
              kind: "update-epic-title",
              title: "After security reset",
              updatedAt: 2,
            },
          },
          [],
        ),
      ).resolves.toMatchObject({ outcome: "enqueued" });
      grantOwner(rig.status, 2);
      await rig.settle();
      const newStatus = rig.latest(STATUS);
      expect(newStatus).not.toBe(rig.status);
      expect(rig.writes).toEqual([]);
      openOn(newStatus, 1, 4);

      newStatus.emitFrame(
        {
          ...statusSnapshot(EPOCH, "state2Index1"),
          securityEpoch: 2,
          permissionRole: "owner",
        },
        null,
      );
      await rig.settle();
      expect(rig.view().artifactRecordMode).toBeNull();
      expect(rig.writes).toEqual([]);
      const newRecords = rig.latest(RECORDS);
      openOn(newRecords, 2, 0);
      newRecords.emitFrame(stateSnapshot(EPOCH, "Current title"), null);
      await rig.settle();
      expect(rig.view().artifactRecordMode?.cycle).not.toBe(before);
      expect(rig.writes).toHaveLength(1);
    } finally {
      rig.handle.dispose();
    }
  });

  it("keeps a decided pre-open pair readable and waits for the granted role to send", async () => {
    const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
    try {
      const records = rig.latest(RECORDS);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      records.emitFrame(stateSnapshot(EPOCH, "Current title"), null);
      await rig.settle();
      rig.status.emitStatus("reconnecting", null);
      await expect(
        rig.handle.port.call(
          "command/enqueue",
          {
            intent: {
              kind: "update-epic-title",
              title: "Waiting for role",
              updatedAt: 2,
            },
          },
          [],
        ),
      ).resolves.toMatchObject({ outcome: "enqueued" });

      openOn(rig.status, 1, 4);
      rig.status.emitFrame(
        {
          ...statusSnapshot(EPOCH, "state2Index1"),
          permissionRole: null,
          dirty: null,
        },
        null,
      );
      await rig.settle();
      expect(rig.view().artifactRecordMode?.pair).toBe("state2Index1");
      expect(rig.view().accessLost).not.toBe(true);
      expect(rig.writes).toEqual([]);

      grantOwner(rig.status, 1);
      await rig.settle();
      expect(rig.writes).toHaveLength(1);
    } finally {
      rig.handle.dispose();
    }
  });

  it.each([1, 2] as const)(
    "waits for a full pool records answer after a state@%s resume",
    async (major) => {
      const rig = await openRecordsWorker({
        major,
        statusMinor: 4,
        hostId: POOL_HOST_ID,
      });
      try {
        rig.handle.currentUser("worker-records-viewer", 1);
        const records = rig.latest(RECORDS);
        rig.status.emitFrame(
          statusSnapshot(EPOCH, major === 1 ? "state1" : "state2Index1"),
          null,
        );
        const original = stateSnapshot(EPOCH, "Original pool title");
        records.emitFrame(
          major === 1 ? { ...original, ...LEGACY_ROWS } : original,
          null,
        );
        await rig.settle();
        expect(rig.view().poolTaskStatus).toBe("status-ready");

        records.emitStatus("reconnecting", null);
        await rig.settle();
        expect(records.readParams()).toMatchObject({
          resume:
            major === 1
              ? { authorityEpoch: EPOCH, position: 4 }
              : projectedPosition(EPOCH, 4),
        });
        openOn(records, major, major === 1 ? 7 : 0);
        await expect(
          rig.handle.port.call(
            "command/adopt-replacement",
            {
              phase: "prepare",
              commands: [
                {
                  command: {
                    commandId: "pool-carried-title",
                    issuedAtMs: 1,
                    attempts: 0,
                    expectedEntityVersion: null,
                    intent: {
                      kind: "update-epic-title",
                      title: "Carried edit",
                      updatedAt: 2,
                    },
                  },
                  baseline: {
                    kind: "update-epic-title",
                    taskId: "worker-records-task",
                    title: "Original pool title",
                  },
                },
              ],
            },
            [],
          ),
        ).resolves.toEqual({ accepted: true });
        await expect(
          rig.handle.port.call(
            "command/adopt-replacement",
            { phase: "activate" },
            [],
          ),
        ).resolves.toEqual({ accepted: true });

        resumeState(records, EPOCH, 4);
        await rig.settle();
        expect(rig.writes).toEqual([]);
        const full = rig.latest(RECORDS);
        expect(full).not.toBe(records);
        expect(full.initialParams).toMatchObject({ resume: null });
        openOn(full, major, major === 1 ? 7 : 0);
        const peer = laterStateSnapshot(EPOCH, "Peer title");
        full.emitFrame(major === 1 ? { ...peer, ...LEGACY_ROWS } : peer, null);
        await rig.settle();
        expect(rig.view().epic?.title).toBe("Peer title");
        expect(rig.writes).toEqual([]);
      } finally {
        rig.handle.dispose();
      }
    },
  );
});

it("waits for a whole records lead when a paired task re-declares to an older peer", async () => {
  const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
  try {
    const records = rig.latest(RECORDS);
    rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
    records.emitFrame(stateSnapshot(EPOCH, "Indexed title"), null);
    await rig.settle();
    expect(rig.view().artifactRecordMode?.pair).toBe("state2Index1");

    records.emitStatus("reconnecting", null);
    await expect(
      rig.handle.port.call(
        "command/enqueue",
        {
          intent: {
            kind: "update-epic-title",
            title: "Title after downgrade",
            updatedAt: 2,
          },
        },
        [],
      ),
    ).resolves.toMatchObject({ outcome: "enqueued" });
    rig.status.emitStatus("reconnecting", null);
    rig.recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
    await rig.settle();
    expect(records.readParams()).toMatchObject({ resume: null });
    openOn(records, 1, 7);
    openOn(rig.status, 1, 3);
    rig.status.emitFrame(statusSnapshot(EPOCH, null), null);
    await rig.settle();
    expect(rig.view().artifactRecordMode).toBeNull();
    expect(rig.writes).toEqual([]);

    records.emitFrame(
      { ...stateSnapshot(EPOCH, "Indexed title"), ...LEGACY_ROWS },
      null,
    );
    await rig.settle();
    expect(
      rig.writes,
      "the whole state@1 snapshot releases the first write",
    ).toHaveLength(1);
    expect(rig.view().artifacts?.allIds).toEqual(["artifact"]);

    records.emitStatus("reconnecting", null);
    await rig.settle();
    expect(records.readParams()).toMatchObject({
      resume: { authorityEpoch: EPOCH, position: 4 },
    });
    openOn(records, 1, 7);
    await expect(
      rig.handle.port.call(
        "command/enqueue",
        {
          intent: {
            kind: "update-epic-title",
            title: "Title after resume",
            updatedAt: 3,
          },
        },
        [],
      ),
    ).resolves.toMatchObject({ outcome: "enqueued" });
    await rig.settle();
    expect(rig.writes).toHaveLength(1);
    resumeState(records, EPOCH, 4);
    await rig.settle();
    expect(
      rig.writes,
      "a same-domain resume releases the second write",
    ).toHaveLength(2);
  } finally {
    rig.handle.dispose();
  }
});

it("keeps the speculative allowance when the opening relay reports no re-declaration", async () => {
  const rig = await openRecordsWorker({
    major: 2,
    statusMinor: 4,
    waitForRecordsLead: true,
  });
  try {
    const records = rig.latest(RECORDS);
    rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
    rig.status.emitContinuity("reconnecting", "held");
    // A budget notice can reach an unanswered subscription without asking the
    // socket for another open. The original speculative attempt is still live.
    records.emitStatus("reconnecting", null);
    rig.status.emitContinuity("open", "continued");
    refuseRecords(records);
    await rig.settle();
    expect(rig.sessions(RECORDS)).toHaveLength(2);
  } finally {
    rig.handle.dispose();
  }
});

it.each(["records first", "status first"] as const)(
  "lands the new epoch on a downgrade with %s",
  async (order) => {
    const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
    try {
      const records = rig.latest(RECORDS);
      rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
      records.emitFrame(stateSnapshot(EPOCH, "Original index task"), null);
      await rig.settle();
      expect(rig.view().artifactRecordMode?.pair).toBe("state2Index1");
      rig.status.emitStatus("reconnecting", null);
      records.emitStatus("reconnecting", null);
      rig.recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
      await rig.settle();
      expect(records.readParams()).toMatchObject({ resume: null });
      openOn(rig.status, 1, 3);
      openOn(records, 1, 7);

      const snapshot = {
        ...stateSnapshot(OTHER, "New whole task"),
        ...LEGACY_ROWS,
      };
      if (order === "records first") {
        records.emitFrame(snapshot, null);
        await rig.settle();
        expect(rig.view().epic?.title).not.toBe("New whole task");
      }
      rig.status.emitFrame(statusSnapshot(OTHER, null), null);
      await rig.settle();
      const current = rig.latest(RECORDS);
      if (order === "records first") {
        expect(current).not.toBe(records);
        expect(current.initialParams).toMatchObject({ resume: null });
        openOn(current, 1, 7);
      }
      current.emitFrame(snapshot, null);
      await rig.settle();
      expect(rig.view().epic?.title).toBe("New whole task");
      expect(rig.view().artifacts?.allIds).toEqual(["artifact"]);
      expect(rig.view().artifactRecordMode).toBeNull();
    } finally {
      rig.handle.dispose();
    }
  },
);

it("restores status and records after a security reset on a downgraded connection", async () => {
  const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
  try {
    const records = rig.latest(RECORDS);
    rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
    records.emitFrame(stateSnapshot(EPOCH, "Task title"), null);
    await rig.settle();
    expect(rig.view().artifactRecordMode?.pair).toBe("state2Index1");

    rig.status.emitStatus("reconnecting", null);
    records.emitStatus("reconnecting", null);
    rig.recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
    await rig.settle();
    expect(records.readParams()).toMatchObject({ resume: null });
    openOn(rig.status, 1, 3);
    openOn(records, 1, 7);
    rig.status.emitFrame(statusSnapshot(EPOCH, null), null);
    const whole = { ...stateSnapshot(EPOCH, "Task title"), ...LEGACY_ROWS };
    records.emitFrame(whole, null);
    await rig.settle();
    expect(rig.view().artifacts?.allIds).toEqual(["artifact"]);

    records.emitContinuity("reconnecting", "held");
    await expect(
      rig.handle.port.call(
        "command/enqueue",
        {
          intent: {
            kind: "update-epic-title",
            title: "After legacy security reset",
            updatedAt: 2,
          },
        },
        [],
      ),
    ).resolves.toMatchObject({ outcome: "enqueued" });
    grantOwner(rig.status, 2);
    await rig.settle();
    const status = rig.latest(STATUS);
    expect(status).not.toBe(rig.status);
    expect(rig.writes).toEqual([]);
    openOn(status, 1, 3);
    status.emitFrame(
      {
        ...statusSnapshot(EPOCH, null),
        securityEpoch: 2,
        permissionRole: "owner",
      },
      null,
    );
    await rig.settle();
    expect(rig.writes).toEqual([]);

    const newRecords = rig.latest(RECORDS);
    expect(newRecords).not.toBe(records);
    openOn(newRecords, 1, 7);
    newRecords.emitFrame(whole, null);
    await rig.settle();
    expect(rig.writes).toHaveLength(1);
  } finally {
    rig.handle.dispose();
  }
});

it("opens a legacy records subscription after a modern refusal when the status epoch changes", async () => {
  const rig = await openRecordsWorker({ major: 2, statusMinor: 4 });
  try {
    const records = rig.latest(RECORDS);
    rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
    records.emitFrame(stateSnapshot(EPOCH, "Indexed task"), null);
    await rig.settle();
    expect(rig.view().artifactRecordMode?.pair).toBe("state2Index1");

    records.emitStatus("reconnecting", null);
    await rig.settle();
    expect(records.readParams()).toMatchObject({
      resume: projectedPosition(EPOCH, 4),
    });
    refuseRecords(records);
    rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
    await rig.settle();
    expect(rig.sessions(RECORDS)).toHaveLength(1);

    rig.recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
    rig.status.emitStatus("reconnecting", null);
    openOn(rig.status, 1, 3);
    rig.status.emitFrame(statusSnapshot(OTHER, null), null);
    await rig.settle();
    const legacy = rig.latest(RECORDS);
    expect(legacy).not.toBe(records);
    expect(legacy.initialParams).toMatchObject({ resume: null });
    openOn(legacy, 1, 7);
    legacy.emitFrame(
      { ...stateSnapshot(OTHER, "Legacy task"), ...LEGACY_ROWS },
      null,
    );
    await rig.settle();
    expect(rig.view().artifacts?.allIds).toEqual(["artifact"]);
    expect(rig.view().epic?.title).toBe("Legacy task");
  } finally {
    rig.handle.dispose();
  }
});
