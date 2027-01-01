/**
 * A whole-list (state@1) task while the status stream reconnects on its own:
 * when the open records stream is kept and releases a queued write, and when it
 * is closed and asked for again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamFrameEnvelope } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { RecordedSession } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import type { WriteCommandOutcome } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS } from "@/lib/artifacts/artifact-delete-replay";
import {
  readWriteCommandIntent,
  UNCONFIRMED_WRITE_EXPIRY,
  type EpicWriteCommandIntent,
} from "../../epic-write-command";
import {
  EPOCH,
  LEGACY_ROWS,
  OTHER,
  RECORDS,
  grantOwner,
  laterStateSnapshot,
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

type StatusMinor = 3 | 4;
type Role = "owner" | "editor" | null;

interface StatusAnswer {
  readonly authorityEpoch: string;
  readonly securityEpoch: number;
  readonly role: Role;
  /** Carried by status 1.4 only. */
  readonly pair: "state1" | null;
}

/** The answer that names the same records the task already holds. */
const SAME: StatusAnswer = {
  authorityEpoch: EPOCH,
  securityEpoch: 2,
  role: "owner",
  pair: "state1",
};

const RENAME = {
  kind: "rename-artifact",
  artifactId: "artifact",
  title: "Renamed",
} as const;

async function openWorker(
  statusMinor: StatusMinor,
  taskState: boolean,
): Promise<RecordsWorker> {
  selection.taskState = taskState;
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
  return worker;
}

function answerStatus(
  worker: RecordsWorker,
  statusMinor: StatusMinor,
  answer: StatusAnswer,
): void {
  const { artifactPair, ...legacyStatus } = statusSnapshot(
    answer.authorityEpoch,
    answer.pair,
  );
  const answered = {
    ...legacyStatus,
    securityEpoch: answer.securityEpoch,
    permissionRole: answer.role,
  };
  worker.status.emitFrame(
    statusMinor === 3 ? answered : { ...answered, artifactPair },
    null,
  );
}

async function leadRecords(
  worker: RecordsWorker,
  records: RecordedSession,
  frame: StreamFrameEnvelope,
): Promise<void> {
  openOn(records, 1, 7);
  records.emitFrame({ ...frame, ...LEGACY_ROWS }, null);
  await worker.settle();
}

/** Bring an owner's whole-list task up on one open records stream. */
async function leadWholeList(
  worker: RecordsWorker,
  statusMinor: StatusMinor,
): Promise<RecordedSession> {
  answerStatus(worker, statusMinor, {
    ...SAME,
    securityEpoch: 1,
    role: "editor",
  });
  await worker.settle();
  const records = worker.latest(RECORDS);
  await leadRecords(worker, records, stateSnapshot(EPOCH, "Whole-list task"));
  grantOwner(worker.status, SAME.securityEpoch);
  await worker.settle();
  expect(worker.view().permissionRole).toBe("owner");
  expect(worker.sessions(RECORDS)).toHaveLength(1);
  expect(records.closeCount()).toBe(0);
  return records;
}

async function openWholeList(statusMinor: StatusMinor, taskState: boolean) {
  const worker = await openWorker(statusMinor, taskState);
  const records = await leadWholeList(worker, statusMinor);
  return { worker, records };
}

async function dropStatus(worker: RecordsWorker): Promise<void> {
  worker.status.emitStatus("reconnecting", null);
  await worker.settle();
}

async function reopenStatus(
  worker: RecordsWorker,
  statusMinor: StatusMinor,
): Promise<void> {
  openOn(worker.status, 1, statusMinor);
  await worker.settle();
}

async function recoverStatus(
  worker: RecordsWorker,
  statusMinor: StatusMinor,
  answer: StatusAnswer,
): Promise<void> {
  await reopenStatus(worker, statusMinor);
  answerStatus(worker, statusMinor, answer);
  await worker.settle();
}

async function enqueue(
  worker: RecordsWorker,
  intent: EpicWriteCommandIntent,
): Promise<void> {
  const pressed =
    intent.kind === "delete-artifact" && intent.confirmedWitness === undefined
      ? {
          ...intent,
          artifactDeleteView: worker.view().artifactDeleteView?.id ?? null,
        }
      : intent;
  await worker.handle.port.call("command/enqueue", { intent: pressed }, []);
  await worker.settle();
}

/** One state@1 commit: the task's title at `seq`. */
async function sendTitleDelta(
  worker: RecordsWorker,
  records: RecordedSession,
  seq: number,
  title: string,
): Promise<void> {
  records.emitFrame(
    {
      kind: "delta",
      authorityEpoch: EPOCH,
      seq,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: { revision: seq, meta: { title, updatedAt: seq } },
      hasBinaryPayload: false,
    },
    null,
  );
  await worker.settle();
}

it.each([
  { marker: "missing", fields: {} },
  { marker: "null", fields: { artifactDeleteView: null } },
])(
  "refuses a computer Delete whose press marker is $marker",
  async ({ fields }) => {
    const { worker } = await openWholeList(4, true);
    expect(worker.view().artifactDeleteView?.id).toBeTruthy();
    const answer = await worker.handle.port.call(
      "command/enqueue",
      {
        intent: { kind: "delete-artifact", artifactId: "artifact", ...fields },
      },
      [],
    );
    await worker.settle();
    expect(answer).toMatchObject({ outcome: "refused" });
    expect(worker.writes).toHaveLength(0);
  },
);

it("expires an unknown computer Delete when reconnect finds its wall deadline passed", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    selection.taskState = true;
    const lostReply = Promise.withResolvers<WriteCommandOutcome>();
    const handedOff = Promise.withResolvers<void>();
    const unknown = Promise.withResolvers<void>();
    const worker = await openRecordsWorkerWith(
      { major: 1, statusMinor: 4, waitForRecordsLead: true },
      {
        hostId: "worker-records-host",
        writeCommand: (_commandId, intent) => {
          if (readWriteCommandIntent(intent)?.kind === "delete-artifact") {
            handedOff.resolve();
            return lostReply.promise;
          }
          return Promise.resolve({
            ok: true,
            hostId: "worker-records-host",
            lane: null,
          });
        },
        projection: {
          apply: ({ writeCommands }) => {
            if (
              writeCommands?.some(
                ({ delivery }) => delivery === "unknown-outcome",
              )
            )
              unknown.resolve();
          },
        },
      },
    );
    workers.push(worker);
    await leadWholeList(worker, 4);
    const deleteIntent = {
      kind: "delete-artifact",
      artifactId: "artifact",
    } as const;
    const title = {
      kind: "update-epic-title",
      title: "Renamed after wake",
      updatedAt: 2,
    } as const;
    const limit = ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS;
    const wallDeadlineMs = Date.now() + limit;
    await enqueue(worker, deleteIntent);
    await handedOff.promise;
    vi.advanceTimersByTime(1_000);
    lostReply.resolve({
      ok: false,
      mayHaveRun: true,
      failure: { kind: "unknown-outcome", reason: "Lost reply" },
      deleteExpiry: { wallDeadlineMs, remainingMs: limit - 1_000 },
    });
    await unknown.promise;
    await enqueue(worker, title);
    expect(worker.writes).toMatchObject([deleteIntent]);
    await dropStatus(worker);
    await recoverStatus(worker, 4, SAME);
    expect(worker.writes).toMatchObject([deleteIntent]);
    await dropStatus(worker);

    // Simulate waking without running the worker's relative timer.
    vi.setSystemTime(Date.now() + 60_000);
    expect(worker.view().writeCommands).toMatchObject([
      { delivery: "unknown-outcome", mayHaveRun: true },
      { delivery: "queued" },
    ]);

    await recoverStatus(worker, 4, SAME);
    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state1",
      authorityEpoch: EPOCH,
    });
    expect(worker.writes).toMatchObject([deleteIntent, title]);
    expect(
      worker
        .view()
        .writeCommands?.find(({ intent }) => intent.kind === "delete-artifact"),
    ).toMatchObject({
      state: "superseded",
      resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
    });
  } finally {
    vi.useRealTimers();
  }
});

const STATUS_MINORS = [3, 4] as const;

const SELECTIONS = [
  { selected: "shipped", taskState: true },
  { selected: "parent", taskState: false },
] as const;

const WRITES = [
  { write: "rename", intent: RENAME },
  {
    write: "delete",
    intent: { kind: "delete-artifact", artifactId: "artifact" },
  },
] as const;

/** Where the records stream is while the status stream reconnects. */
const RECORDS_MEANWHILE = [
  { meanwhile: "stays open", held: false, continued: null },
  {
    meanwhile: "is held and continues before the answer",
    held: true,
    continued: "before",
  },
  {
    meanwhile: "is held and continues after the answer",
    held: true,
    continued: "after",
  },
] as const;

const RECOVERIES = STATUS_MINORS.flatMap((statusMinor) =>
  SELECTIONS.flatMap((configuration) =>
    WRITES.flatMap((written) =>
      RECORDS_MEANWHILE.map((stream) => ({
        statusMinor,
        ...configuration,
        ...written,
        ...stream,
      })),
    ),
  ),
);

async function continueRecords(
  worker: RecordsWorker,
  records: RecordedSession,
): Promise<void> {
  records.emitContinuity("open", "continued");
  await worker.settle();
}

describe("a whole-list task when only the status stream reconnects", () => {
  it.each(RECOVERIES)(
    "keeps its records and sends the queued $write once (status 1.$statusMinor, $selected selection, records stream $meanwhile)",
    async ({ statusMinor, taskState, intent, held, continued }) => {
      const { worker, records } = await openWholeList(statusMinor, taskState);
      if (held) {
        records.emitContinuity("reconnecting", "held");
        await worker.settle();
      }
      await dropStatus(worker);
      await enqueue(worker, intent);
      expect(worker.writes).toHaveLength(0);
      expect(worker.view().permissionRole).toBeNull();
      expect(worker.view().artifactRecordMode).toBeNull();

      if (continued === "before") {
        await continueRecords(worker, records);
        expect(worker.writes).toHaveLength(0);
      }
      await recoverStatus(worker, statusMinor, SAME);
      if (continued === "after") {
        // The parent selection on status 1.3 does not wait on a record mode.
        if (taskState) expect(worker.writes).toHaveLength(0);
        await continueRecords(worker, records);
      }

      expect(worker.writes).toHaveLength(1);
      expect(worker.writes).toMatchObject([intent]);
      expect(worker.view().permissionRole).toBe("owner");
      if (taskState) {
        expect(worker.view().artifactRecordMode).toMatchObject({
          pair: "state1",
          authorityEpoch: EPOCH,
        });
      }
      expect(worker.sessions(RECORDS)).toHaveLength(1);
      expect(records.closeCount()).toBe(0);
    },
  );

  it.each(STATUS_MINORS)(
    "leaves the kept stream live, through a second status reconnect and a later records drop (status 1.%i)",
    async (statusMinor) => {
      const { worker, records } = await openWholeList(statusMinor, true);
      await dropStatus(worker);
      await recoverStatus(worker, statusMinor, SAME);

      await sendTitleDelta(worker, records, 5, "After recovery");
      expect(worker.view().epic?.title).toBe("After recovery");

      await dropStatus(worker);
      await enqueue(worker, RENAME);
      expect(worker.writes).toHaveLength(0);
      expect(worker.view().artifactRecordMode).toBeNull();
      await recoverStatus(worker, statusMinor, SAME);
      expect(worker.writes).toHaveLength(1);
      expect(worker.view().artifactRecordMode).toMatchObject({
        pair: "state1",
        authorityEpoch: EPOCH,
      });
      expect(records.closeCount()).toBe(0);

      records.emitStatus("reconnecting", null);
      await worker.settle();
      await enqueue(worker, { ...RENAME, title: "Renamed again" });
      expect(worker.writes).toHaveLength(1);
      expect(worker.view().artifactRecordMode).toBeNull();
      expect(records.closeCount()).toBe(0);

      const lead = stateSnapshot(EPOCH, "Led again");
      await leadRecords(worker, records, {
        ...lead,
        position: 6,
        epicMeta: {
          revision: 6,
          meta: { ...lead.epicMeta.meta, updatedAt: 6 },
        },
      });
      expect(worker.writes).toHaveLength(2);
      expect(worker.view().artifactRecordMode).toMatchObject({
        pair: "state1",
        authorityEpoch: EPOCH,
      });
      expect(worker.view().epic?.title).toBe("Led again");
      expect(worker.sessions(RECORDS)).toHaveLength(1);
      expect(records.closeCount()).toBe(0);
    },
  );
});

interface Disruption {
  readonly disruption: string;
  readonly whileDown: (
    worker: RecordsWorker,
    records: RecordedSession,
  ) => Promise<void>;
  readonly beforeAnswer: (
    worker: RecordsWorker,
    records: RecordedSession,
  ) => Promise<void>;
  readonly answer: StatusAnswer;
}

function nothing(): Promise<void> {
  return Promise.resolve();
}

/** A delta the closed-off task must not apply. */
async function deltaInTheGap(
  worker: RecordsWorker,
  records: RecordedSession,
): Promise<void> {
  expect(records.closeCount()).toBe(0);
  await sendTitleDelta(worker, records, 5, "Unmatched");
  expect(worker.view().epic?.title).toBe("Whole-list task");
}

const DISRUPTIONS: readonly Disruption[] = [
  {
    disruption: "a records delta arrives while the status is down",
    whileDown: deltaInTheGap,
    beforeAnswer: nothing,
    answer: SAME,
  },
  {
    disruption: "a records delta arrives before the reopened status answers",
    whileDown: nothing,
    beforeAnswer: deltaInTheGap,
    answer: SAME,
  },
  {
    disruption: "the records stream drops too",
    whileDown: async (worker, records) => {
      expect(records.closeCount()).toBe(0);
      records.emitStatus("reconnecting", null);
      await worker.settle();
      // Closed at once, so it cannot resubscribe for a refused snapshot.
      expect(records.closeCount()).toBe(1);
      expect(worker.sessions(RECORDS)).toHaveLength(1);
    },
    beforeAnswer: nothing,
    answer: SAME,
  },
  {
    disruption: "the status answers with a higher security epoch",
    whileDown: nothing,
    beforeAnswer: nothing,
    answer: { ...SAME, securityEpoch: 3 },
  },
];

const REOPENINGS = STATUS_MINORS.flatMap((statusMinor) =>
  DISRUPTIONS.map((disrupted) => ({ statusMinor, ...disrupted })),
);

describe("a whole-list task whose kept records can no longer be used", () => {
  it.each(REOPENINGS)(
    "reopens the records when $disruption (status 1.$statusMinor)",
    async ({ statusMinor, whileDown, beforeAnswer, answer }) => {
      const { worker, records } = await openWholeList(statusMinor, true);
      await dropStatus(worker);
      await enqueue(worker, RENAME);
      await whileDown(worker, records);
      await reopenStatus(worker, statusMinor);
      await beforeAnswer(worker, records);
      answerStatus(worker, statusMinor, answer);
      await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
      await worker.settle();
      expect(records.closeCount()).toBe(1);
      expect(worker.writes).toHaveLength(0);

      const second = worker.latest(RECORDS);
      openOn(second, 1, 7);
      await worker.settle();
      expect(worker.writes).toHaveLength(0);

      await leadRecords(
        worker,
        second,
        laterStateSnapshot(EPOCH, "Second lead"),
      );
      expect(worker.view().epic?.title).toBe("Second lead");
      expect(worker.writes).toHaveLength(1);
      expect(worker.writes).toMatchObject([RENAME]);
    },
  );

  // No queued write here: what an epoch change owes one is not this contract.
  it.each(STATUS_MINORS)(
    "reopens the records under the authority epoch the status answers for (status 1.%i)",
    async (statusMinor) => {
      const { worker, records } = await openWholeList(statusMinor, true);
      await dropStatus(worker);
      expect(records.closeCount()).toBe(0);
      await recoverStatus(worker, statusMinor, {
        ...SAME,
        authorityEpoch: OTHER,
      });
      await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(2));
      expect(records.closeCount()).toBe(1);
      expect(worker.view().artifactRecordMode).toBeNull();

      await leadRecords(
        worker,
        worker.latest(RECORDS),
        stateSnapshot(OTHER, "Next authority"),
      );
      expect(worker.view().artifactRecordMode).toMatchObject({
        pair: "state1",
        authorityEpoch: OTHER,
      });
    },
  );

  it.each([
    {
      answered: "no role",
      statusMinor: 3,
      answer: { ...SAME, role: null },
    },
    // Status 1.4 naming a pair without a role emits no permission event.
    {
      answered: "no role beside pair state1",
      statusMinor: 4,
      answer: { ...SAME, role: null },
    },
    {
      answered: "a role beside no pair",
      statusMinor: 4,
      answer: { ...SAME, pair: null },
    },
  ] as const)(
    "closes the records for good when status 1.$statusMinor answers $answered",
    async ({ statusMinor, answer }) => {
      const { worker, records } = await openWholeList(statusMinor, true);
      await dropStatus(worker);
      await enqueue(worker, RENAME);
      expect(records.closeCount()).toBe(0);

      await recoverStatus(worker, statusMinor, answer);
      await worker.settle();

      expect(records.closeCount()).toBe(1);
      expect(worker.sessions(RECORDS)).toHaveLength(1);
      expect(worker.writes).toHaveLength(0);
    },
  );

  it.each(STATUS_MINORS)(
    "closes the records when the status stream closes for good (status 1.%i)",
    async (statusMinor) => {
      const { worker, records } = await openWholeList(statusMinor, true);
      worker.status.emitStatus("closed", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "INTERNAL_ERROR",
          reason: "The stream ended",
          retryable: false,
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
      await worker.settle();

      expect(records.closeCount()).toBe(1);
      expect(worker.sessions(RECORDS)).toHaveLength(1);
    },
  );
});

describe("an indexed task when only the status stream reconnects", () => {
  it("closes its records stream at once", async () => {
    selection.taskState = true;
    const worker = await openRecordsWorkerWith(
      { major: 2, statusMinor: 4, waitForRecordsLead: true },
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
    worker.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
    await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
    const records = worker.latest(RECORDS);
    openOn(records, 2, 0);
    records.emitFrame(stateSnapshot(EPOCH, "Indexed task"), null);
    await worker.settle();
    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Index1",
      authorityEpoch: EPOCH,
    });
    expect(records.closeCount()).toBe(0);

    await dropStatus(worker);

    expect(records.closeCount()).toBe(1);
    expect(worker.sessions(RECORDS)).toHaveLength(1);
  });
});
