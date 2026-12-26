/**
 * A whole-list task whose status stream drops alone, and answers under a new
 * authority epoch that serves the task's artifacts from the index instead.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EPOCH,
  LEGACY_ROWS,
  OTHER,
  RECORDS,
  grantOwner,
  openOn,
  openRecordsWorkerWith,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "./records-worker-rig";

const workers: RecordsWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) worker.handle.dispose();
});

describe("a whole-list task that turns paged while its status is down", () => {
  it("drops the old records stream and retires the queued rename unsent", async () => {
    const worker = await openRecordsWorkerWith(
      { major: 1, statusMinor: 4, waitForRecordsLead: true },
      {
        hostId: null,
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
    worker.status.emitFrame(statusSnapshot(EPOCH, "state1"), null);
    await worker.settle();
    const records = worker.latest(RECORDS);
    expect(records.requiredVersion?.major).toBe(1);
    expect(records.declare()).toEqual({
      epicId: "worker-records-task",
      resume: null,
    });
    openOn(records, 1, 7);
    records.emitFrame(
      { ...stateSnapshot(EPOCH, "Whole-list task"), ...LEGACY_ROWS },
      null,
    );
    await worker.settle();
    grantOwner(worker.status, 2);
    await worker.settle();

    worker.status.emitStatus("reconnecting", null);
    await worker.settle();
    await worker.handle.port.call(
      "command/enqueue",
      {
        intent: {
          kind: "rename-artifact",
          artifactId: "artifact",
          title: "Renamed",
        },
      },
      [],
    );
    await worker.settle();
    openOn(worker.status, 1, 4);
    worker.status.emitFrame(
      { ...statusSnapshot(OTHER, "state2Index1"), securityEpoch: 2 },
      null,
    );
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
    await worker.settle();

    const queued = () =>
      worker.view().writeCommands?.map((command) => command.state);
    expect(records.closeCount()).toBe(1);
    expect(worker.view().artifactRecordMode).toBeNull();
    expect(queued()).toEqual(["pending"]);

    records.emitFrame(
      {
        kind: "delta",
        authorityEpoch: EPOCH,
        seq: 5,
        artifactUpserts: [],
        artifactTombstones: [],
        commentThreadUpserts: [],
        commentThreadRemovals: [],
        epicMeta: { revision: 5, meta: { title: "Late old", updatedAt: 5 } },
        hasBinaryPayload: false,
      },
      null,
    );
    await worker.settle();
    expect(worker.view().epic?.title).toBe("Whole-list task");

    const paged = worker.latest(RECORDS);
    expect(paged.requiredVersion?.major).toBe(2);
    openOn(paged, 2, 0);
    expect(paged.declare()).toEqual({
      epicId: "worker-records-task",
      resume: null,
    });
    await worker.settle();
    expect(worker.writes).toHaveLength(0);
    paged.emitFrame(stateSnapshot(OTHER, "Paged task"), null);
    await worker.settle();

    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: OTHER,
    });
    expect(worker.view().epic?.title).toBe("Paged task");
    // The rename was queued against the whole list: it is retired unsent.
    expect(queued()).toEqual(["superseded"]);
    expect(worker.writes).toHaveLength(0);
  });
});
