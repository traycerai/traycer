import "@vitest/web-worker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  STATE_STREAM_VERSION_UNAVAILABLE,
  STREAM_DECLARATION_REQUIRES_SELECTION,
} from "@traycer/protocol/host-transport/remote/stream-codec";
import type { RecordedSession } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import {
  EPOCH,
  LEGACY_ROWS,
  OTHER,
  RECORDS,
  STATUS,
  grantOwner,
  openOn,
  openRecordsWorkerWith,
  refuseRecords as refusePair,
  resumeState,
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
  return openTaskWorkerOn(null, 4);
}

/** A task-selected worker serving from `hostId`; `null` is the rig's own computer. */
async function openTaskWorkerOn(
  hostId: string | null,
  statusMinor: 3 | 4,
): Promise<{
  worker: RecordsWorker;
  support: MethodSupportControl;
}> {
  const held: { support: MethodSupportControl | null } = { support: null };
  const worker = await openRecordsWorkerWith(
    {
      major: 1,
      statusMinor,
      waitForRecordsLead: true,
      bootProbe: true,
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
    support.set(INDEX, "unknown");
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

  it("follows a published task to state@2 only when its status attests a new authority epoch", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const unpaged = worker.latest(RECORDS);
    openOn(unpaged, 1, 7);
    unpaged.emitFrame(
      { ...stateSnapshot(EPOCH, "Unpublished task"), ...LEGACY_ROWS },
      null,
    );
    await worker.settle();
    expect(worker.view()).toMatchObject({
      artifactRecordMode: { pair: "state1", authorityEpoch: EPOCH },
      artifacts: { allIds: ["artifact"] },
    });

    worker.status.emitStatus("reconnecting", null);
    openOn(worker.status, 1, 4);
    attest(worker, EPOCH, "state2Index1");
    await worker.settle();
    expect(unpaged.closeCount()).toBe(1);
    expect(worker.sessions(RECORDS)).toHaveLength(1);
    expect(worker.view().artifactRecordMode).toBeNull();

    attest(worker, OTHER, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
    const paged = worker.latest(RECORDS);
    expect(paged.requiredVersion).toEqual({ major: 2, minor: 0 });
    expect(worker.view().artifactRecordMode).toBeNull();
    openOn(paged, 2, 0);
    paged.emitFrame(stateSnapshot(OTHER, "Published task"), null);
    await worker.settle();
    expect(worker.view()).toMatchObject({
      artifactRecordMode: { pair: "state2Index1", authorityEpoch: OTHER },
      artifacts: { allIds: [] },
    });
  });

  it("follows a kept task to state@1 only when its status attests a new authority epoch", async () => {
    const { worker } = await openTaskWorker();
    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const indexed = worker.latest(RECORDS);
    expect(indexed.requiredVersion).toEqual({ major: 2, minor: 0 });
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
    expect(first.closeCount()).toBe(1);
    expect(worker.view().artifactRecordMode).toBeNull();

    sendDelta(first, 5, "Late title from the old session");
    await worker.settle();
    expect(worker.view().epic?.title).toBe("applied title");

    openOn(worker.status, 1, 4);
    await worker.settle();
    expect(worker.sessions(RECORDS)).toHaveLength(1);

    attest(worker, EPOCH, "state2Index1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
    const same = worker.latest(RECORDS);
    same.setNegotiatedVersion({ major: 2, minor: 0 });
    expect(same.declare()).toMatchObject({
      epicId: TASK_ID,
      resume: { major: 2, authorityEpoch: EPOCH, projectedPosition: 4 },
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
    { hostId: null, pair: "state1", major: 1 },
    { hostId: null, pair: "state2Index1", major: 2 },
    { hostId: POOL_HOST_ID, pair: "state1", major: 1 },
    { hostId: POOL_HOST_ID, pair: "state2Index1", major: 2 },
  ] as const)(
    "ends the open when $hostId cannot offer the attested state major $major",
    async ({ hostId, pair, major }) => {
      const { worker } = await openTaskWorkerOn(hostId, 4);
      attest(worker, EPOCH, pair);
      await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
      const records = worker.latest(RECORDS);
      expect(records.requiredVersion).toEqual({ major, minor: 0 });
      records.emitStatus("closed", {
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

      expect(worker.status.closeCount()).toBe(1);
      expect(worker.view().artifactRecordMode).toBeNull();
      if (hostId === POOL_HOST_ID) {
        expect(worker.view().poolTaskStatus).toBe("unserved");
      } else {
        expect(worker.view().snapshotFetchError?.code).toBe(
          STATE_STREAM_VERSION_UNAVAILABLE,
        );
      }
      attest(worker, OTHER, pair);
      await worker.settle();
      expect(worker.sessions(RECORDS)).toHaveLength(1);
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
});

describe("the shipped task-state offer", () => {
  it.each([3, 4] as const)(
    "publishes the whole list from a status 1.%i peer serving state@1",
    async (statusMinor) => {
      const { worker } = await openTaskWorkerOn(null, statusMinor);
      const { artifactPair, ...legacyStatus } = statusSnapshot(EPOCH, "state1");
      worker.status.emitFrame(
        statusMinor === 3 ? legacyStatus : { ...legacyStatus, artifactPair },
        null,
      );
      await worker.settle();

      const records = worker.latest(RECORDS);
      openOn(records, 1, 7);
      expect(records.requiredVersion).toEqual({ major: 1, minor: 0 });
      records.emitFrame(
        { ...stateSnapshot(EPOCH, "Whole-list task"), ...LEGACY_ROWS },
        null,
      );
      await worker.settle();
      expect(worker.view()).toMatchObject({
        artifactRecordMode: { pair: "state1", authorityEpoch: EPOCH },
        artifacts: { allIds: ["artifact"] },
        deletedArtifacts: { allIds: ["retired"] },
      });
    },
  );

  it("does not open records for an unknown artifact pair", async () => {
    const { worker } = await openTaskWorker();
    worker.status.emitFrame(
      { ...statusSnapshot(EPOCH, null), artifactPair: "state3Index1" },
      null,
    );
    await worker.settle();
    expect(worker.sessions(RECORDS)).toHaveLength(0);
    expect(worker.view().artifactRecordMode).toBeNull();
  });
});

async function reconnectWholeList(
  worker: RecordsWorker,
): Promise<RecordedSession> {
  const nextCount = worker.sessions(RECORDS).length + 1;
  const records = worker.latest(RECORDS);
  worker.status.emitStatus("reconnecting", null);
  records.emitStatus("reconnecting", null);
  await worker.settle();
  openOn(worker.status, 1, 4);
  attest(worker, EPOCH, "state1");
  await vi.waitFor(() =>
    expect(worker.sessions(RECORDS)).toHaveLength(nextCount),
  );
  const replacement = worker.latest(RECORDS);
  replacement.setNegotiatedVersion({ major: 1, minor: 7 });
  return replacement;
}

async function openWholeList(): Promise<RecordsWorker> {
  const { worker } = await openTaskWorkerOn(null, 4);
  attest(worker, EPOCH, "state1");
  await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
  const first = worker.latest(RECORDS);
  first.setNegotiatedVersion({ major: 1, minor: 7 });
  expect(first.declare()).toMatchObject({ resume: null });
  openOn(first, 1, 7);
  first.emitFrame({ ...stateSnapshot(EPOCH, "Held"), ...LEGACY_ROWS }, null);
  await worker.settle();
  return worker;
}

async function openResumableWholeList(): Promise<RecordsWorker> {
  const worker = await openWholeList();
  const resumed = await reconnectWholeList(worker);
  expect(resumed.declare()).toMatchObject({ resume: { position: 4 } });
  openOn(resumed, 1, 7);
  resumeState(resumed, EPOCH, 4);
  await worker.settle();
  expect(worker.view().artifactRecordMode?.pair).toBe("state1");
  expect(worker.view().artifactMembershipNeedsSnapshot).toBe(true);
  expect(worker.sessions(RECORDS)).toHaveLength(2);
  return worker;
}

it("refreshes whole-list membership only on demand after a resume", async () => {
  const worker = await openResumableWholeList();
  const resumed = worker.latest(RECORDS);
  const firstRead = worker.handle.port.call(
    "artifact-membership/refresh",
    {},
    [],
  );
  const secondRead = worker.handle.port.call(
    "artifact-membership/refresh",
    {},
    [],
  );
  await worker.settle();
  expect(worker.sessions(RECORDS)).toHaveLength(3);
  const fresh = worker.latest(RECORDS);
  fresh.setNegotiatedVersion({ major: 1, minor: 7 });
  expect(fresh.declare()).toMatchObject({ resume: null });
  openOn(fresh, 1, 7);
  resumed.emitFrame(
    { ...stateSnapshot(EPOCH, "Retired"), ...LEGACY_ROWS },
    null,
  );
  await worker.settle();
  expect(worker.view().artifactMembershipNeedsSnapshot).toBe(true);

  fresh.emitFrame(
    {
      ...stateSnapshot(EPOCH, "Fresh"),
      ...LEGACY_ROWS,
      position: 5,
      epicMeta: { revision: 5, meta: { title: "Fresh", updatedAt: 5 } },
    },
    null,
  );
  await worker.settle();
  await expect(Promise.all([firstRead, secondRead])).resolves.toEqual([
    { applied: true },
    { applied: true },
  ]);
  expect(worker.view().epic?.title).toBe("Fresh");
  expect(worker.view().artifactMembershipNeedsSnapshot).toBe(false);
});

it("settles the membership read and starts cold after declaration refusal", async () => {
  const worker = await openResumableWholeList();
  const answered = vi.fn();
  void requestMembership(worker).then(answered);
  await worker.settle();
  expect(worker.sessions(RECORDS)).toHaveLength(3);
  const waiting = worker.latest(RECORDS);
  waiting.setNegotiatedVersion({ major: 1, minor: 7 });
  expect(waiting.declare()).toMatchObject({ resume: null });
  waiting.emitStatus("closed", {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: STREAM_DECLARATION_REQUIRES_SELECTION,
      reason: "The records declaration needs a selection",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
  await worker.settle();

  expect(answered).toHaveBeenCalledExactlyOnceWith({ applied: false });
  expect(waiting.closeCount()).toBe(1);
  expect(worker.sessions(RECORDS)).toHaveLength(4);
  const next = worker.latest(RECORDS);
  next.setNegotiatedVersion({ major: 1, minor: 7 });
  expect(next.declare()).toMatchObject({ resume: null });
});

it("fails a fresh membership read when the task's read grant ends", async () => {
  const worker = await openResumableWholeList();
  const answers: boolean[] = [];
  void worker.handle.port
    .call("artifact-membership/refresh", {}, [])
    .then((answer) => answers.push(answer.applied));
  await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(3));
  const waiting = worker.latest(RECORDS);
  openOn(waiting, 1, 7);

  worker.status.emitFrame(
    {
      kind: "permissionChanged",
      authorityEpoch: EPOCH,
      securityEpoch: 2,
      permissionRole: null,
      hasBinaryPayload: false,
    },
    null,
  );
  await worker.settle();

  expect(waiting.closeCount()).toBe(1);
  expect(answers).toEqual([false]);
});

const refusalOrders = [
  "before resume",
  "after resume",
  "during refresh",
  "current pair refused",
  "without a list",
] as const;

type RefusalOrder = (typeof refusalOrders)[number];

async function prepareRefusedRecords(
  worker: RecordsWorker,
  order: RefusalOrder,
): Promise<RecordedSession> {
  if (order === "without a list") {
    attest(worker, EPOCH, "state1");
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    return worker.latest(RECORDS);
  }

  const records = await reconnectWholeList(worker);
  expect(records.declare()).toMatchObject({ resume: { position: 4 } });
  openOn(records, 1, 7);
  if (order !== "before resume") resumeState(records, EPOCH, 4);
  await worker.settle();
  return records;
}

function requestMembership(worker: RecordsWorker) {
  return worker.handle.port.call("artifact-membership/refresh", {}, []);
}

async function refuseInOrder(
  worker: RecordsWorker,
  order: RefusalOrder,
): Promise<void> {
  let records = await prepareRefusedRecords(worker, order);
  const read =
    order === "during refresh" || order === "current pair refused"
      ? requestMembership(worker)
      : null;
  if (read !== null) {
    const resumed = records;
    await worker.settle();
    records = worker.latest(RECORDS);
    expect(records).not.toBe(resumed);
    records.setNegotiatedVersion({ major: 1, minor: 7 });
    expect(records.declare()).toMatchObject({ resume: null });
    openOn(records, 1, 7);
  }
  const resolved = vi.fn();
  void read?.then(resolved);
  if (order === "current pair refused") refusePair(records);
  else refuseRecords(records);
  await worker.settle();
  if (read !== null) {
    await vi.waitFor(() =>
      expect(resolved).toHaveBeenCalledExactlyOnceWith({ applied: false }),
    );
  }
  records.emitFrame({ ...stateSnapshot(EPOCH, "Late"), ...LEGACY_ROWS }, null);
  await worker.settle();
}

describe.each(refusalOrders)("records refusal %s", (order) => {
  it("answers an export's membership request with refusal", async () => {
    const worker =
      order === "without a list"
        ? (await openTaskWorker()).worker
        : await openWholeList();
    await refuseInOrder(worker, order);
    await expect(requestMembership(worker)).resolves.toEqual({
      applied: false,
    });
  });
});

function refuseRecords(records: RecordedSession): void {
  records.emitStatus("closed", {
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
}
