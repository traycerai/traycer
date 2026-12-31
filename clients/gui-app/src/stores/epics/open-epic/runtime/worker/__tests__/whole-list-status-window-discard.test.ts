/**
 * A whole-list task that discards a records frame while its status stream is
 * down: the rows it keeps miss that frame, so its cursor cannot be resumed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecordedSession } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import {
  EPOCH,
  LEGACY_ROWS,
  RECORDS,
  grantOwner,
  openOn,
  openRecordsWorkerWith,
  resumeState,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "./records-worker-rig";

const workers: RecordsWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) worker.handle.dispose();
});

const RENAME = {
  kind: "rename-artifact",
  artifactId: "artifact",
  title: "Renamed",
} as const;

const MISSED = {
  revision: 5,
  meta: { title: "Missed", updatedAt: 5 },
} as const;

/** The frames a task can be sent while it has no status to match them with. */
const FRAMES = {
  delta: {
    kind: "delta",
    authorityEpoch: EPOCH,
    seq: 5,
    artifactUpserts: [],
    artifactTombstones: [],
    commentThreadUpserts: [],
    commentThreadRemovals: [],
    epicMeta: MISSED,
    hasBinaryPayload: false,
  },
  snapshot: {
    ...stateSnapshot(EPOCH, "Missed"),
    ...LEGACY_ROWS,
    position: 5,
    epicMeta: MISSED,
  },
} as const;

const CASES = ([3, 4] as const).flatMap((statusMinor) =>
  (["delta", "snapshot"] as const).flatMap((frame) =>
    (["while the status is down", "before the status answers"] as const).map(
      (when) => ({ statusMinor, frame, when }),
    ),
  ),
);

describe("a whole-list task that discards a records frame", () => {
  it.each(CASES)(
    "asks cold and waits for a snapshot after a $frame $when (status 1.$statusMinor)",
    async ({ statusMinor, frame, when }) => {
      const worker = await openRecordsWorkerWith(
        { major: 1, statusMinor, waitForRecordsLead: true },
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
      const answer = () => {
        const { artifactPair, ...legacy } = statusSnapshot(EPOCH, "state1");
        worker.status.emitFrame(
          statusMinor === 3 ? legacy : { ...legacy, artifactPair },
          null,
        );
      };
      const discard = async (records: RecordedSession) => {
        records.emitFrame(FRAMES[frame], null);
        await worker.settle();
        expect(worker.view().epic?.title).toBe("Held");
      };
      answer();
      await worker.settle();
      const records = worker.latest(RECORDS);
      openOn(records, 1, 7);
      records.emitFrame(
        { ...stateSnapshot(EPOCH, "Held"), ...LEGACY_ROWS },
        null,
      );
      await worker.settle();
      grantOwner(worker.status, 2);
      await worker.settle();

      worker.status.emitStatus("reconnecting", null);
      await worker.settle();
      await worker.handle.port.call("command/enqueue", { intent: RENAME }, []);
      if (when === "while the status is down") await discard(records);
      openOn(worker.status, 1, statusMinor);
      await worker.settle();
      if (when === "before the status answers") await discard(records);
      answer();
      await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
      await worker.settle();
      expect(records.closeCount()).toBe(1);
      expect(worker.writes).toHaveLength(0);

      const second = worker.latest(RECORDS);
      openOn(second, 1, 7);
      await worker.settle();
      expect.soft(second.declare()).toMatchObject({ resume: null });
      resumeState(second, EPOCH, 4);
      await worker.settle();
      expect.soft(worker.writes).toHaveLength(0);

      second.emitFrame(
        {
          ...FRAMES.snapshot,
          position: 6,
          epicMeta: {
            revision: 6,
            meta: { title: "Fresh", updatedAt: 6 },
          },
        },
        null,
      );
      await worker.settle();
      expect(worker.view().epic?.title).toBe("Fresh");
      expect(worker.writes).toHaveLength(1);
      expect(worker.writes).toMatchObject([RENAME]);
    },
  );
});
