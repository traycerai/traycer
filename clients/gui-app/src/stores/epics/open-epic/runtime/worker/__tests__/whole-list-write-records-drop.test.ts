/**
 * A whole-list (state@1) rename around a drop of the records stream alone,
 * with the status lane open: the shipped task-state selection beside the
 * eager-open selection its parent ran.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WriteCommandOutcome } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  EPOCH,
  LEGACY_ROWS,
  RECORDS,
  grantOwner,
  openOn,
  openRecordsWorkerWith,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "./records-worker-rig";

/** Set explicitly for every runtime this file builds. */
const selection = vi.hoisted(() => ({ taskState: true }));

vi.mock("../install-epic-runtime-core", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../install-epic-runtime-core")>();
  return {
    ...actual,
    buildProxiedRuntimeFactories: (
      host: Parameters<typeof actual.buildProxiedRuntimeFactories>[0],
      facts: Parameters<typeof actual.buildProxiedRuntimeFactories>[1],
    ) =>
      actual.buildProxiedRuntimeFactories(host, {
        ...facts,
        taskStateSelectionSupported: selection.taskState,
      }),
  };
});

const workers: RecordsWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) worker.handle.dispose();
});

type Drop = "held" | "not held";

/** An owner's ready whole-list task. */
async function openWholeList(statusMinor: 3 | 4, taskState: boolean) {
  selection.taskState = taskState;
  const unanswered: ((outcome: WriteCommandOutcome) => void)[] = [];
  const answering = { now: true };
  const committed: WriteCommandOutcome = {
    ok: true,
    hostId: "worker-records-host",
    lane: null,
  };
  const worker = await openRecordsWorkerWith(
    { major: 1, statusMinor, waitForRecordsLead: true },
    {
      hostId: null,
      writeCommand: () =>
        answering.now
          ? Promise.resolve(committed)
          : new Promise<WriteCommandOutcome>((resolve) => {
              unanswered.push(resolve);
            }),
      projection: null,
    },
  );
  workers.push(worker);
  // The flag took: only the eager-open selection opens records unattested.
  expect(worker.sessions(RECORDS)).toHaveLength(taskState ? 0 : 1);
  const { artifactPair, ...legacyStatus } = statusSnapshot(EPOCH, "state1");
  worker.status.emitFrame(
    statusMinor === 3 ? legacyStatus : { ...legacyStatus, artifactPair },
    null,
  );
  await worker.settle();
  const lead = async (): Promise<void> => {
    const records = worker.latest(RECORDS);
    openOn(records, 1, 7);
    records.emitFrame(
      { ...stateSnapshot(EPOCH, "Whole-list task"), ...LEGACY_ROWS },
      null,
    );
    await worker.settle();
  };
  await lead();
  grantOwner(worker.status, 2);
  await worker.settle();
  expect(worker.view().permissionRole).toBe("owner");
  return {
    worker,
    /** Writes from here on wait for `answer`. */
    stopAnswering: (): void => {
      answering.now = false;
    },
    answer: async (): Promise<void> => {
      const resolve = unanswered.shift();
      if (resolve === undefined) throw new Error("no write is unanswered");
      answering.now = true;
      resolve(committed);
      await worker.settle();
    },
    rename: async (title: string): Promise<void> => {
      await worker.handle.port.call(
        "command/enqueue",
        {
          intent: { kind: "rename-artifact", artifactId: "artifact", title },
        },
        [],
      );
      await worker.settle();
    },
    dropRecords: async (drop: Drop): Promise<void> => {
      const records = worker.latest(RECORDS);
      if (drop === "held") records.emitContinuity("reconnecting", "held");
      else records.emitStatus("reconnecting", null);
      await worker.settle();
    },
    reconnectRecords: async (drop: Drop): Promise<void> => {
      if (drop === "held") {
        worker.latest(RECORDS).emitContinuity("open", "continued");
        await worker.settle();
        return;
      }
      await lead();
    },
  };
}

async function observeQueuedDuringDrop(
  statusMinor: 3 | 4,
  taskState: boolean,
  drop: Drop,
) {
  const task = await openWholeList(statusMinor, taskState);
  await task.dropRecords(drop);
  await task.rename("New");
  const sentDuringDrop = task.worker.writes.length;
  const roleDuringDrop = task.worker.view().permissionRole;
  await task.reconnectRecords(drop);
  await task.worker.settle();
  return {
    sentDuringDrop,
    roleDuringDrop,
    sentAfterReconnect: task.worker.writes.length,
  };
}

async function observeQueuedBeforeDrop(
  statusMinor: 3 | 4,
  taskState: boolean,
  drop: Drop,
) {
  const task = await openWholeList(statusMinor, taskState);
  task.stopAnswering();
  await task.rename("First");
  await task.rename("Second");
  const sentBeforeDrop = task.worker.writes.length;
  await task.dropRecords(drop);
  await task.answer();
  await task.worker.settle();
  const sentDuringDrop = task.worker.writes.length;
  const roleDuringDrop = task.worker.view().permissionRole;
  await task.reconnectRecords(drop);
  await task.worker.settle();
  return {
    sentBeforeDrop,
    sentDuringDrop,
    roleDuringDrop,
    sentAfterReconnect: task.worker.writes.length,
  };
}

/** Both selections, on both status minors, around each kind of drop. */
const COMBINATIONS = ([3, 4] as const).flatMap((statusMinor) =>
  [
    { selected: "shipped", taskState: true },
    { selected: "parent", taskState: false },
  ].flatMap((configuration) =>
    (
      [
        // A drop held for reconnection keeps the role; one that is not
        // held withdraws it until the records lead returns.
        { drop: "held", role: "owner" },
        { drop: "not held", role: null },
      ] as const
    ).map((dropped) => ({ statusMinor, ...configuration, ...dropped })),
  ),
);

describe("a whole-list rename while only the records stream is down", () => {
  it.each(COMBINATIONS)(
    "waits for the records and goes out once (status 1.$statusMinor, $selected selection, drop $drop)",
    async ({ statusMinor, taskState, drop, role }) => {
      expect(
        await observeQueuedDuringDrop(statusMinor, taskState, drop),
      ).toEqual({
        sentDuringDrop: 0,
        roleDuringDrop: role,
        sentAfterReconnect: 1,
      });
      expect(
        await observeQueuedBeforeDrop(statusMinor, taskState, drop),
      ).toEqual({
        sentBeforeDrop: 1,
        sentDuringDrop: 1,
        roleDuringDrop: role,
        sentAfterReconnect: 2,
      });
    },
  );
});
