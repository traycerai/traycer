/**
 * The records stream a task opens beside its status, before the status has
 * named the pair that serves it, through the real worker.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { RecordedSession } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import {
  EPOCH,
  OTHER,
  RECORDS,
  openOn,
  openRecordsWorkerWith,
  refuseRecords,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "./records-worker-rig";

const workers: RecordsWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) worker.handle.dispose();
});

/** A task whose status has not answered, and the stream opened beside it. */
async function openTask(): Promise<{
  readonly worker: RecordsWorker;
  readonly ahead: RecordedSession;
}> {
  const opened: RecordedSession[] = [];
  const worker = await openRecordsWorkerWith(
    {
      major: 2,
      statusMinor: 7,
      waitForRecordsLead: true,
      onRecordsAhead: (session) => opened.push(session),
    },
    {
      hostId: null,
      writeCommand: () => Promise.reject(new Error("no write is expected")),
      projection: null,
    },
  );
  workers.push(worker);
  expect(opened).toHaveLength(1);
  return { worker, ahead: opened[0] };
}

const title = (worker: RecordsWorker): unknown => worker.view().epic?.title;

describe("the records stream opened beside the status", () => {
  it("is declared before the status answers, and only once", async () => {
    const { ahead } = await openTask();

    expect(ahead.requiredVersion).toEqual({ major: 2, minor: 1 });
    ahead.setNegotiatedVersion({ major: 2, minor: 1 });
    expect(ahead.declare()).toMatchObject({ resume: null });
    expect(ahead.declare()).toBeNull();
  });

  it("is not declared once the status has named another line", async () => {
    const { worker, ahead } = await openTask();
    ahead.setNegotiatedVersion({ major: 2, minor: 1 });

    worker.status.emitFrame(statusSnapshot(EPOCH, "state1"), null);

    expect(ahead.declare()).toBeNull();
  });

  it("shows its records once the status names its pair, on the same stream", async () => {
    const { worker, ahead } = await openTask();
    openOn(ahead, 2, 1);
    ahead.emitFrame(stateSnapshot(EPOCH, "Read ahead"), null);
    await worker.settle();
    expect(worker.view().artifactRecordMode).toBeNull();
    expect(title(worker)).not.toBe("Read ahead");

    worker.status.emitFrame(statusSnapshot(EPOCH, "state2Read1"), null);
    await worker.settle();

    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Read1",
      authorityEpoch: EPOCH,
    });
    expect(title(worker)).toBe("Read ahead");
    expect(worker.sessions(RECORDS)).toEqual([ahead]);
    expect(ahead.closeCount()).toBe(0);
  });

  it("serves the task when its records answer after the status", async () => {
    const { worker, ahead } = await openTask();
    worker.status.emitFrame(statusSnapshot(EPOCH, "state2Read1"), null);
    await worker.settle();

    openOn(ahead, 2, 1);
    ahead.emitFrame(stateSnapshot(EPOCH, "Read ahead"), null);
    await worker.settle();

    expect(title(worker)).toBe("Read ahead");
    expect(worker.sessions(RECORDS)).toEqual([ahead]);
  });

  it("is let go when the status names another pair", async () => {
    const { worker, ahead } = await openTask();
    openOn(ahead, 2, 1);
    ahead.emitFrame(stateSnapshot(EPOCH, "Read ahead"), null);

    worker.status.emitFrame(statusSnapshot(EPOCH, "state1"), null);
    await worker.settle();

    expect(ahead.closeCount()).toBe(1);
    expect(worker.sessions(RECORDS)).toHaveLength(2);
    expect(worker.latest(RECORDS).requiredVersion?.major).toBe(1);
    expect(title(worker)).not.toBe("Read ahead");
  });

  it.each([
    ["refused", refuseRecords],
    [
      "lost",
      (ahead: RecordedSession) => ahead.emitStatus("reconnecting", null),
    ],
  ])(
    "is replaced when it was %s before the status answered",
    async (_, end) => {
      const { worker, ahead } = await openTask();
      end(ahead);
      await worker.settle();
      expect(worker.sessions(RECORDS)).toEqual([ahead]);

      worker.status.emitFrame(statusSnapshot(EPOCH, "state2Read1"), null);
      await worker.settle();

      expect(ahead.closeCount()).toBe(1);
      expect(worker.sessions(RECORDS)).toHaveLength(2);
      openOn(worker.latest(RECORDS), 2, 1);
      worker
        .latest(RECORDS)
        .emitFrame(stateSnapshot(EPOCH, "Asked again"), null);
      await worker.settle();
      expect(title(worker)).toBe("Asked again");
    },
  );

  it("shows nothing of records that belong to another epoch", async () => {
    const { worker, ahead } = await openTask();
    openOn(ahead, 2, 1);
    ahead.emitFrame(stateSnapshot(OTHER, "Replaced since"), null);

    worker.status.emitFrame(statusSnapshot(EPOCH, "state2Read1"), null);
    await worker.settle();

    expect(worker.view().artifactRecordMode).toBeNull();
    expect(title(worker)).not.toBe("Replaced since");
  });

  it("shows the records its stream sends again under the named epoch", async () => {
    const { worker, ahead } = await openTask();
    openOn(ahead, 2, 1);
    ahead.emitFrame(stateSnapshot(OTHER, "Replaced since"), null);
    worker.status.emitFrame(statusSnapshot(EPOCH, "state2Read1"), null);
    await worker.settle();

    ahead.emitFrame(
      { ...stateSnapshot(EPOCH, "Now"), basis: "authorityEpochChanged" },
      null,
    );
    await worker.settle();

    expect(title(worker)).toBe("Now");
    expect(worker.sessions(RECORDS)).toEqual([ahead]);
  });

  it("asks again once the status names the epoch its records had", async () => {
    const { worker, ahead } = await openTask();
    openOn(ahead, 2, 1);
    ahead.emitFrame(stateSnapshot(OTHER, "Replaced since"), null);
    worker.status.emitFrame(statusSnapshot(EPOCH, "state2Read1"), null);
    await worker.settle();

    worker.status.emitFrame(statusSnapshot(OTHER, "state2Read1"), null);
    await worker.settle();

    expect(ahead.closeCount()).toBe(1);
    expect(worker.sessions(RECORDS)).toHaveLength(2);
    openOn(worker.latest(RECORDS), 2, 1);
    worker.latest(RECORDS).emitFrame(stateSnapshot(OTHER, "Now"), null);
    await worker.settle();
    expect(title(worker)).toBe("Now");
  });
});
