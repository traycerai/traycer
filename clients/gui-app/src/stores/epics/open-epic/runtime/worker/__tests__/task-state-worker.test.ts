/**
 * A real runtime worker, booted from the task-selected entry, driving its
 * state subscription from the status lane's attested pair and the task's read
 * grant. `boot-probe-worker-entry.ts` keeps the pin-off semantics and is
 * covered by the last case.
 */
import "@vitest/web-worker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { STATE_STREAM_VERSION_UNAVAILABLE } from "@traycer/protocol/host-transport/remote/stream-codec";
import type { RecordedSession } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import {
  EPOCH,
  LEGACY_ROWS,
  OTHER,
  RECORDS,
  STATUS,
  grantOwner,
  openOn,
  openRecordsWorker,
  openRecordsWorkerWith,
  stateSnapshot,
  statusSnapshot,
  type MethodSupportControl,
  type RecordsWorker,
} from "./records-worker-rig";

const INDEX = "epic.index.subscribe";
const TASK_ID = "worker-records-task";

const workers: RecordsWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) worker.handle.dispose();
});

function openTaskWorker(): Promise<{
  worker: RecordsWorker;
  support: MethodSupportControl;
}> {
  return openTaskWorkerOn(null);
}

/** A task-selected worker serving from `hostId`; `null` is the rig's own computer. */
async function openTaskWorkerOn(hostId: string | null): Promise<{
  worker: RecordsWorker;
  support: MethodSupportControl;
}> {
  const held: { support: MethodSupportControl | null } = { support: null };
  const worker = await openRecordsWorkerWith(
    {
      major: 1,
      statusMinor: 4,
      waitForRecordsLead: true,
      taskState: true,
      onSupportControl: (control) => {
        held.support = control;
      },
    },
    {
      hostId,
      writeCommand: () =>
        Promise.resolve({
          ok: true,
          hostId: "worker-records-host",
          lane: null,
        }),
      projection: null,
    },
  );
  workers.push(worker);
  if (held.support === null) throw new Error("the rig gave no support control");
  return { worker, support: held.support };
}

function attest(
  worker: RecordsWorker,
  epoch: string,
  pair: "state1" | "state2Index1" | null,
): void {
  worker.status.emitFrame(statusSnapshot(epoch, pair), null);
}

describe("a task-selected worker's state subscription", () => {
  it("opens nothing until the status lane attests a pair, then asks for that pair's line", async () => {
    const { worker } = await openTaskWorker();
    await worker.settle();
    expect(worker.sessions(RECORDS)).toHaveLength(0);

    attest(worker, EPOCH, null);
    await worker.settle();
    expect(worker.sessions(RECORDS)).toHaveLength(0);

    attest(worker, EPOCH, "state1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const records = worker.latest(RECORDS);
    expect(records.requiredVersion).toEqual({ major: 1, minor: 0 });
    records.setNegotiatedVersion({ major: 1, minor: 7 });
    expect(records.declare()).toEqual({ epicId: TASK_ID, resume: null });
  });

  it("holds an indexed pair back until the computer serves the index, in either order", async () => {
    const { worker, support } = await openTaskWorker();
    support.set(INDEX, "unsupported");
    attest(worker, EPOCH, "state2Index1");
    await worker.settle();
    expect(worker.sessions(RECORDS)).toHaveLength(0);

    support.set(INDEX, "supported");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    expect(worker.latest(RECORDS).requiredVersion).toEqual({
      major: 2,
      minor: 0,
    });

    const ordered = await openTaskWorker();
    attest(ordered.worker, EPOCH, "state2Index1");
    await vi.waitFor(() =>
      expect(ordered.worker.sessions(RECORDS)).toHaveLength(1),
    );
    expect(ordered.worker.latest(RECORDS).requiredVersion).toEqual({
      major: 2,
      minor: 0,
    });
  });

  it("declares nothing for an attested indexed pair until the task's read grant arrives, then exactly once", async () => {
    const { worker } = await openTaskWorker();

    worker.status.emitFrame(
      { ...statusSnapshot(EPOCH, "state2Index1"), permissionRole: null },
      null,
    );
    await worker.settle();
    expect(worker.sessions(RECORDS)).toHaveLength(0);

    grantOwner(worker.status, 1);
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    await worker.settle();
    expect(worker.sessions(RECORDS)).toHaveLength(1);
    expect(worker.latest(RECORDS).requiredVersion).toEqual({
      major: 2,
      minor: 0,
    });
  });

  it("continues a held stream without a new declaration and re-attests after a fresh reconnect", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const first = worker.latest(RECORDS);
    first.setNegotiatedVersion({ major: 1, minor: 7 });
    first.declare();

    worker.status.emitContinuity("reconnecting", "held");
    worker.status.emitContinuity("open", "continued");
    await worker.settle();
    expect(worker.sessions(RECORDS)).toHaveLength(1);
    expect(first.closeCount()).toBe(0);

    // A fresh reconnect spends the declaration: nothing reopens until the
    // status lane attests again.
    worker.status.emitStatus("reconnecting", null);
    await worker.settle();
    expect(first.closeCount()).toBeGreaterThan(0);
    expect(worker.sessions(RECORDS)).toHaveLength(1);
    expect(first.declare()).toBeNull();

    openOn(worker.status, 1, 4);
    attest(worker, EPOCH, "state1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
    expect(worker.latest(RECORDS).requiredVersion).toEqual({
      major: 1,
      minor: 0,
    });
  });

  it("drops the open stream when the attested pair no longer matches, and reopens only on the new attestation", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const first = worker.latest(RECORDS);

    attest(worker, OTHER, "state2Index1");
    await vi.waitFor(() => expect(first.closeCount()).toBeGreaterThan(0));
    expect(worker.view().artifactRecordMode ?? null).toBeNull();
  });

  it("follows a kept task to state@1 only when its status attests a new authority epoch", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const indexed = worker.latest(RECORDS);
    openOn(indexed, 2, 0);
    indexed.emitFrame(stateSnapshot(EPOCH, "Live task"), null);
    await worker.settle();
    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: EPOCH,
    });

    worker.status.emitStatus("reconnecting", null);
    openOn(worker.status, 1, 4);
    attest(worker, EPOCH, "state1");
    await worker.settle();
    expect(indexed.closeCount()).toBe(1);
    expect(worker.sessions(RECORDS)).toHaveLength(1);
    expect(worker.view().artifactRecordMode).toBeNull();

    attest(worker, OTHER, "state1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
    const unpaged = worker.latest(RECORDS);
    expect(unpaged.requiredVersion).toEqual({ major: 1, minor: 0 });
    expect(worker.view().artifactRecordMode).toBeNull();
    openOn(unpaged, 1, 7);
    unpaged.emitFrame(
      { ...stateSnapshot(OTHER, "Kept task"), ...LEGACY_ROWS },
      null,
    );
    await worker.settle();
    expect(worker.view()).toMatchObject({
      artifactRecordMode: { pair: "state1", authorityEpoch: OTHER },
      artifacts: { allIds: ["artifact"] },
    });
  });

  it("re-reads the resume at a new declaration and offers it only to the epoch it was applied under", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const first = worker.latest(RECORDS);
    openOn(first, 2, 0);
    first.emitFrame(stateSnapshot(EPOCH, "applied title"), null);
    await worker.settle();

    worker.status.emitStatus("reconnecting", null);
    await worker.settle();
    openOn(worker.status, 1, 4);
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
    const same = worker.latest(RECORDS);
    same.setNegotiatedVersion({ major: 2, minor: 0 });
    expect(same.declare()).toMatchObject({
      epicId: TASK_ID,
      resume: { major: 2, authorityEpoch: EPOCH },
    });

    worker.status.emitStatus("reconnecting", null);
    await worker.settle();
    openOn(worker.status, 1, 4);
    attest(worker, OTHER, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(3));
    const other = worker.latest(RECORDS);
    other.setNegotiatedVersion({ major: 2, minor: 0 });
    expect(other.declare()).toEqual({ epicId: TASK_ID, resume: null });
  });
});

/** One v2 commit: a title patch at `seq`. */
function sendDelta(session: RecordedSession, seq: number, title: string): void {
  session.emitFrame(
    {
      kind: "delta",
      authorityEpoch: EPOCH,
      seq,
      epicMeta: { revision: seq, meta: { title } },
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      hasBinaryPayload: false,
    },
    null,
  );
}

/** A bounded wait for something that must NOT happen: the elapsed time is the assertion. */
function quiet(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

describe("a task-selected worker through a held connection and a refused line", () => {
  it("applies an in-flight same-epoch delta and the next contiguous one across a held then continued status and records, on the same session, and returns the mode", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const records = worker.latest(RECORDS);
    openOn(records, 2, 0);
    records.emitFrame(stateSnapshot(EPOCH, "Applied lead"), null);
    await worker.settle();
    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: EPOCH,
    });

    worker.status.emitContinuity("reconnecting", "held");
    records.emitContinuity("reconnecting", "held");
    await worker.settle();
    sendDelta(records, 5, "In flight");
    await worker.settle();

    worker.status.emitContinuity("open", "continued");
    records.emitContinuity("open", "continued");
    await worker.settle();
    expect(worker.view().epic?.title).toBe("In flight");
    sendDelta(records, 6, "Contiguous");
    await worker.settle();

    expect(worker.view().epic?.title).toBe("Contiguous");
    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: EPOCH,
    });
    expect(worker.sessions(RECORDS)).toHaveLength(1);
    expect(records.closeCount()).toBe(0);
  });

  it("applies a first v2 snapshot delivered while held, then the continuation and a later delta, on the same session", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const records = worker.latest(RECORDS);
    openOn(records, 2, 0);

    // No lead has applied yet: the first snapshot arrives while both are held.
    worker.status.emitContinuity("reconnecting", "held");
    records.emitContinuity("reconnecting", "held");
    await worker.settle();
    records.emitFrame(stateSnapshot(EPOCH, "First lead"), null);
    await worker.settle();

    worker.status.emitContinuity("open", "continued");
    records.emitContinuity("open", "continued");
    await worker.settle();
    sendDelta(records, 5, "After continue");
    await worker.settle();

    expect(worker.view().epic?.title).toBe("After continue");
    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: EPOCH,
    });
    expect(worker.sessions(RECORDS)).toHaveLength(1);
    expect(records.closeCount()).toBe(0);
  });

  it.each([
    ["a computer", null],
    ["a pool", POOL_HOST_ID],
  ])(
    "on %s, does not retry a refused state@1 line on the same status cycle, and recovers through a valid v1 lead after a fresh same-epoch status",
    async (_host, hostId) => {
      const { worker } = await openTaskWorkerOn(hostId);
      attest(worker, EPOCH, "state1");
      await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
      worker.latest(RECORDS).emitStatus("closed", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: STATE_STREAM_VERSION_UNAVAILABLE,
          reason: "The line is not available",
          retryable: false,
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
      await worker.settle();
      attest(worker, EPOCH, "state1");
      await worker.settle();
      await quiet();
      expect(worker.sessions(RECORDS)).toHaveLength(1);

      worker.status.emitStatus("reconnecting", null);
      openOn(worker.status, 1, 4);
      attest(worker, EPOCH, "state1");
      await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
      const retried = worker.latest(RECORDS);
      expect(retried.requiredVersion).toEqual({ major: 1, minor: 0 });

      openOn(retried, 1, 7);
      retried.emitFrame(
        { ...stateSnapshot(EPOCH, "Recovered"), ...LEGACY_ROWS },
        null,
      );
      await worker.settle();
      expect(worker.view().artifactRecordMode).toMatchObject({
        pair: "state1",
        authorityEpoch: EPOCH,
      });
      expect(worker.view().snapshotFetchError).toBeNull();
      expect(worker.view().epic?.title).toBe("Recovered");
    },
  );

  it("withdraws the indexed mode in the first status capability refusal projection", async () => {
    const { worker, support } = await openTaskWorker();
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const records = worker.latest(RECORDS);
    openOn(records, 2, 0);
    records.emitFrame(stateSnapshot(EPOCH, "Held title"), null);
    await worker.settle();
    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: EPOCH,
    });

    const before = worker.applied.length;
    support.set(STATUS, "unsupported");
    await worker.settle();

    const refused = worker.applied
      .slice(before)
      .find((patch) => patch.snapshotFetchError?.code === "INCOMPATIBLE");
    expect(refused).toMatchObject({ artifactRecordMode: null });
    expect(worker.view().epic?.title).toBe("Held title");
    expect(records.closeCount()).toBe(1);
  });

  it("opens state@2 for a new authorized epoch after a state@1 line was refused at the old one, on the same status session", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    worker.latest(RECORDS).emitStatus("closed", {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code: STATE_STREAM_VERSION_UNAVAILABLE,
        reason: "The task's line is not available",
        retryable: false,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    await worker.settle();

    attest(worker, OTHER, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));

    expect(worker.latest(RECORDS).requiredVersion).toEqual({
      major: 2,
      minor: 0,
    });
  });

  it("does not retry an unavailable line on equivalent snapshots of the same status cycle, and retries after a fresh status cycle re-attests", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    worker.latest(RECORDS).emitStatus("closed", {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code: STATE_STREAM_VERSION_UNAVAILABLE,
        reason: "The task's line is not available",
        retryable: false,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    await worker.settle();

    attest(worker, EPOCH, "state2Index1");
    attest(worker, EPOCH, "state2Index1");
    await worker.settle();
    await quiet();
    expect(worker.sessions(RECORDS)).toHaveLength(1);

    worker.status.emitStatus("reconnecting", null);
    openOn(worker.status, 1, 4);
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
    expect(worker.latest(RECORDS).requiredVersion).toEqual({
      major: 2,
      minor: 0,
    });
  });
});

describe("the boot probe entry, pin off", () => {
  it("opens its state subscription as before, with no explicit line and no pair gate", async () => {
    const worker = await openRecordsWorker({
      major: 1,
      statusMinor: 4,
      bootProbe: true,
    });
    workers.push(worker);

    expect(worker.latest(RECORDS).requiredVersion).toBeNull();
    expect(worker.sessions(STATUS)).toHaveLength(1);
  });
});
