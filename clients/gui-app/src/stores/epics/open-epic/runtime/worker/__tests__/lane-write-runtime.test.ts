import "@vitest/web-worker";
import { describe, expect, it, vi } from "vitest";
import { COMMAND_AUTO_RETRY_WINDOW_MS } from "@traycer-clients/shared/replica-runtime";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  LaneDispatchMark,
  LanePinObservation,
  WriteCommandOutcome,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RecordedSession } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import {
  EPOCH,
  LEGACY_ROWS,
  OTHER,
  RECORDS,
  grantOwner,
  openOn,
  openRecordsWorker,
  resumeState,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "./records-worker-rig";
import { REFUSED_RETRY_IN_DOUBT } from "../../epic-write-command";

const IDENTITY = { kind: "spec", createdAt: 1 } as const;
const TASK_ID = "worker-records-task";

interface HeldWrite {
  readonly commandId: string;
  readonly intent: unknown;
  readonly fieldValues: readonly (string | number | null)[] | null;
  readonly answer: (outcome: WriteCommandOutcome) => void;
}

interface LaneSession {
  readonly rig: RecordsWorker;
  readonly held: readonly HeldWrite[];
}

/** A state@2 session whose host requests wait for the test to answer them. */
async function openLane(options: {
  readonly hostId: string;
  readonly bootProbe?: true;
}) {
  const held: HeldWrite[] = [];
  const rig = await openRecordsWorker({
    major: 2,
    statusMinor: 4,
    ...options,
    waitForRecordsLead: true,
    writeCommand: (commandId, intent, _attempt, fieldValues) =>
      new Promise<WriteCommandOutcome>((resolve) => {
        held.push({ commandId, intent, fieldValues, answer: resolve });
      }),
  });
  rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
  await rig.settle();
  const records = rig.latest(RECORDS);
  openOn(records, 2, 0);
  records.emitFrame(stateSnapshot(EPOCH, "Title"), null);
  await rig.settle();
  return { rig, held };
}

function renameIntent(artifactId: string, title: string, epoch: string) {
  return {
    kind: "rename-artifact",
    artifactId,
    title,
    lane: {
      pair: "state2Index1",
      authorityEpoch: epoch,
      baseline: { identity: IDENTITY, value: "Artifact" },
      identity: IDENTITY,
      destinationChain: null,
    },
  };
}

async function enqueue(rig: RecordsWorker, intent: unknown): Promise<string> {
  const answer = await rig.handle.port.call("command/enqueue", { intent }, []);
  if (answer.outcome !== "enqueued") throw new Error("the write was refused");
  return answer.commandId;
}

function commandOf(rig: RecordsWorker, commandId: string) {
  const found = (rig.view().writeCommands ?? []).find(
    (command) => command.commandId === commandId,
  );
  if (found === undefined) throw new Error(`no command ${commandId}`);
  return found;
}

async function waitingQueued(
  rig: RecordsWorker,
  commandId: string,
): Promise<void> {
  await vi.waitFor(() => {
    expect(commandOf(rig, commandId).delivery).toBe("queued");
  });
}

function pressRetry(rig: RecordsWorker, commandId: string): void {
  rig.handle.command({
    kind: "retry-write-command",
    payload: { commandId },
  });
}

/** Main numbers each answer it hears, in order. */
let heardCount = 0;

/** An answer before main says which record mode it was heard under. */
type HeardPin = Omit<LanePinObservation, "heardUnder">;

function titled(artifactId: string, title: string): HeardPin {
  heardCount += 1;
  return {
    artifactId,
    seq: heardCount,
    answer: {
      state: "live",
      identity: IDENTITY,
      title,
      status: null,
      parentId: null,
    },
  };
}

function currentCycle(rig: RecordsWorker): number {
  const mode = rig.view().artifactRecordMode;
  if (mode === null || mode === undefined) throw new Error("no record mode");
  return mode.cycle;
}

function observe(
  rig: RecordsWorker,
  cycle: number,
  pins: readonly HeardPin[],
  dispatches: readonly LaneDispatchMark[],
): void {
  rig.handle.command({
    kind: "observe-lane-pins",
    payload: {
      authorityEpoch: EPOCH,
      cycle,
      // Heard under the mode the evidence is sent under.
      pins: pins.map((pin) => ({
        ...pin,
        heardUnder: { authorityEpoch: EPOCH, cycle },
      })),
      dispatches,
    },
  });
}

/** A same-epoch re-declare: the worker's record mode takes a new cycle. */
async function redeclare(rig: RecordsWorker): Promise<void> {
  const records = rig.latest(RECORDS);
  records.emitStatus("reconnecting", null);
  await rig.settle();
  openOn(records, 2, 0);
  rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
  await rig.settle();
  resumeState(records, EPOCH, 4);
  await rig.settle();
}

const COMMITTED: WriteCommandOutcome = {
  ok: true,
  hostId: "worker-records-host",
  lane: null,
};

const LOST: WriteCommandOutcome = {
  ok: false,
  failure: { kind: "unknown-outcome", reason: "dropped" },
};

const HOST_REFUSED: WriteCommandOutcome = {
  ok: false,
  failure: {
    kind: "rejected",
    resolution: {
      kind: "rejected",
      code: "REFUSED",
      reason: "The host refused it",
      retryable: false,
    },
  },
};

/** A send that waits to go again, having reached the host or not. */
function waitingToGoAgain(mayHaveRun: boolean): WriteCommandOutcome {
  return {
    ok: false,
    failure: {
      kind: "queued",
      reason: "no connection",
      boundedRetry: true,
      retryAfterMs: null,
    },
    mayHaveRun,
    attemptDidNotRun: !mayHaveRun,
  };
}

/** Main holding back an attempt of a write that may have run. */
function heldByMain(retryAfterMs: number): WriteCommandOutcome {
  return {
    ok: false,
    failure: {
      kind: "queued",
      reason: "held",
      boundedRetry: false,
      retryAfterMs,
    },
    mayHaveRun: true,
    attemptDidNotRun: true,
  };
}

/** The attempt is known not to have run, and the write waits to go again. */
function answeredUnrun(
  boundedRetry: boolean,
  mayHaveRun: boolean,
  retryAfterMs: number,
): WriteCommandOutcome {
  return {
    ok: false,
    failure: {
      kind: "queued",
      reason: "did not run",
      boundedRetry,
      retryAfterMs,
    },
    mayHaveRun,
    attemptDidNotRun: true,
  };
}

/** Main ending a write unsent on a peer's edit its pin shows. */
const SUPERSEDED: WriteCommandOutcome = {
  ok: false,
  failure: {
    kind: "rejected",
    resolution: {
      kind: "superseded",
      observedAtMs: 1,
      via: "authoritative-projection",
    },
  },
};

async function moveToAnotherAuthority(rig: RecordsWorker): Promise<void> {
  rig.status.emitFrame(statusSnapshot(OTHER, "state2Index1"), null);
  await rig.settle();
  const records = rig.latest(RECORDS);
  openOn(records, 2, 0);
  records.emitFrame(stateSnapshot(OTHER, "Other"), null);
  await rig.settle();
  expect(rig.view().artifactRecordMode).toMatchObject({
    authorityEpoch: OTHER,
  });
}

/** The session reconnects on state@1 and opens its records, none read yet. */
async function openState1Records(rig: RecordsWorker): Promise<RecordedSession> {
  const paged = rig.latest(RECORDS);
  paged.emitStatus("reconnecting", null);
  rig.status.emitStatus("reconnecting", null);
  rig.recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
  await rig.settle();
  openOn(rig.status, 1, 3);
  rig.status.emitFrame(statusSnapshot(EPOCH, null), null);
  await rig.settle();
  const records = rig.latest(RECORDS);
  expect(records).not.toBe(paged);
  expect(paged.closeCount()).toBeGreaterThan(0);
  openOn(records, 1, 7);
  return records;
}

async function readState1Records(
  rig: RecordsWorker,
  records: RecordedSession,
): Promise<void> {
  records.emitFrame({ ...stateSnapshot(EPOCH, "Title"), ...LEGACY_ROWS }, null);
  await rig.settle();
  expect(rig.view().artifactRecordMode).toMatchObject({
    pair: "state1",
    authorityEpoch: EPOCH,
  });
}

describe("a lane write in the real runtime", () => {
  describe("admission", () => {
    it.each([
      ["a state@1 session", "state1"],
      ["another epoch", "other-epoch"],
      ["no record mode yet", "none"],
    ])("refuses it on %s", async (_label, setup) => {
      const rig = await openRecordsWorker({
        major: setup === "state1" ? 1 : 2,
        statusMinor: setup === "state1" ? 3 : 4,
      });
      try {
        if (setup === "state1") {
          rig.status.emitFrame(statusSnapshot(EPOCH, "state1"), null);
          rig
            .latest(RECORDS)
            .emitFrame(
              { ...stateSnapshot(EPOCH, "Title"), ...LEGACY_ROWS },
              null,
            );
        } else if (setup === "other-epoch") {
          rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
          rig.latest(RECORDS).emitFrame(stateSnapshot(EPOCH, "Title"), null);
        }
        await rig.settle();

        const epoch = setup === "other-epoch" ? OTHER : EPOCH;
        await expect(
          rig.handle.port.call(
            "command/enqueue",
            { intent: renameIntent("artifact", "New", epoch) },
            [],
          ),
        ).resolves.toEqual({ outcome: "refused" });
        expect(rig.writes).toEqual([]);
      } finally {
        rig.handle.dispose();
      }
    });

    it("admits it with no projection stamp, while a title write beside it is stamped", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        await enqueue(rig, {
          kind: "update-epic-title",
          title: "Queued title",
          updatedAt: 2,
        });
        await rig.settle();

        expect(held).toHaveLength(1);
        expect(rig.view().occupiedWriteFields).toEqual({ "epic-title": true });
      } finally {
        rig.handle.dispose();
      }
    });
  });

  describe("a move through a path an earlier move changes", () => {
    function moveIntent(
      artifactId: string,
      parentId: string,
      pathParent: string | null,
    ) {
      return {
        kind: "reparent-artifact",
        artifactId,
        parentId,
        lane: {
          pair: "state2Index1",
          authorityEpoch: EPOCH,
          baseline: { identity: IDENTITY, value: null },
          identity: IDENTITY,
          destinationChain: [
            { artifactId: parentId, identity: IDENTITY, parentId: pathParent },
          ],
        },
      };
    }

    it("is refused at admission, and is never sent, whatever becomes of the first move in the queue's history", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const first = await enqueue(rig, moveIntent("b", "a", null));
        await vi.waitFor(() => {
          expect(held).toHaveLength(1);
        });
        await enqueue(rig, renameIntent("blocker", "x", EPOCH));

        await expect(
          rig.handle.port.call(
            "command/enqueue",
            { intent: moveIntent("a", "b", null) },
            [],
          ),
        ).resolves.toEqual({ outcome: "refused" });
        held[0]?.answer(COMMITTED);
        await vi.waitFor(() => {
          expect(commandOf(rig, first).state).toBe("committed");
        });
        rig.handle.command({
          kind: "discard-write-command",
          payload: { commandId: first },
        });
        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });
        held[1]?.answer(COMMITTED);
        await rig.settle();

        expect(held.map((request) => request.intent)).toEqual([
          moveIntent("b", "a", null),
          renameIntent("blocker", "x", EPOCH),
        ]);
      } finally {
        rig.handle.dispose();
      }
    });
  });

  describe("the send guard", () => {
    it("keeps a write queued while the records gate is closed with no record mode, then sends it on the same cycle", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const head = await enqueue(rig, renameIntent("head", "Head", EPOCH));
        const queued = await enqueue(
          rig,
          renameIntent("artifact", "New", EPOCH),
        );
        const records = rig.latest(RECORDS);
        records.emitContinuity("reconnecting", "held");
        rig.status.emitContinuity("reconnecting", "held");
        await rig.settle();
        expect(rig.view().artifactRecordMode).toBeNull();

        held[0]?.answer(COMMITTED);
        await vi.waitFor(() => {
          expect(commandOf(rig, head).state).toBe("committed");
        });
        expect(commandOf(rig, queued)).toMatchObject({
          state: "pending",
          delivery: "queued",
        });
        expect(held).toHaveLength(1);

        records.emitContinuity("open", "continued");
        rig.status.emitContinuity("open", "continued");
        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });
        expect(held[1]?.commandId).toBe(queued);
      } finally {
        rig.handle.dispose();
      }
    });

    it("abandons a queued write without sending it when the session falls back to state@1 records, and sends the state@1 write behind it", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        await enqueue(rig, renameIntent("head", "Head", EPOCH));
        const lane = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        const title = await enqueue(rig, {
          kind: "update-epic-title",
          title: "After downgrade",
          updatedAt: 2,
        });
        const records = await openState1Records(rig);
        held[0]?.answer(COMMITTED);
        await rig.settle();
        // The gate stays closed until the whole state@1 records arrive: the
        // lane write is neither abandoned early nor sent.
        expect(commandOf(rig, lane)).toMatchObject({
          state: "pending",
          delivery: "queued",
        });
        expect(held).toHaveLength(1);

        await readState1Records(rig, records);

        await vi.waitFor(() => {
          expect(commandOf(rig, lane).state).toBe("abandoned");
        });
        await vi.waitFor(() => {
          expect(held.map((write) => write.commandId)).toEqual([
            held[0]?.commandId,
            title,
          ]);
        });
        // Sent once, and the lane write never goes out as a state@1 edit.
        expect(held.filter((write) => write.commandId === lane)).toEqual([]);
      } finally {
        rig.handle.dispose();
      }
    });

    it("abandons a queued write once the record mode is on another epoch, and never sends it", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        await enqueue(rig, renameIntent("head", "Head", EPOCH));
        const queued = await enqueue(
          rig,
          renameIntent("artifact", "New", EPOCH),
        );
        await moveToAnotherAuthority(rig);

        held[0]?.answer(COMMITTED);

        await vi.waitFor(() => {
          expect(commandOf(rig, queued).state).toBe("abandoned");
        });
        expect(held).toHaveLength(1);
      } finally {
        rig.handle.dispose();
      }
    });

    it.each([
      {
        ended: "was lost, and the session moves to another authority",
        reply: LOST,
        delivery: "unknown-outcome",
        change: moveToAnotherAuthority,
      },
      {
        ended: "was lost, and the session falls back to state@1 records",
        reply: LOST,
        delivery: "unknown-outcome",
        change: async (rig: RecordsWorker) => {
          await readState1Records(rig, await openState1Records(rig));
        },
      },
      {
        ended:
          "may have arrived and waits to go again, and the session moves to another authority",
        reply: waitingToGoAgain(true),
        delivery: "queued",
        change: moveToAnotherAuthority,
      },
    ])(
      "keeps a write in doubt, and does not send it again, when it is retried after its attempt $ended",
      async ({ reply, delivery, change }) => {
        const { rig, held } = await openLane({ hostId: "worker-records-host" });
        try {
          const sent = await enqueue(
            rig,
            renameIntent("artifact", "New", EPOCH),
          );
          held[0]?.answer(reply);
          await vi.waitFor(() => {
            expect(commandOf(rig, sent).delivery).toBe(delivery);
          });
          await change(rig);

          rig.handle.command({
            kind: "retry-write-command",
            payload: { commandId: sent },
          });

          await vi.waitFor(() => {
            expect(commandOf(rig, sent)).toMatchObject({
              state: "pending",
              delivery: "unknown-outcome",
            });
            expect(commandOf(rig, sent).attempts).toBeGreaterThan(1);
          });
          expect(held).toHaveLength(1);
        } finally {
          rig.handle.dispose();
        }
      },
    );

    it.each([
      {
        holder: "the worker's own gate is closed",
        holdRetry: async (rig: RecordsWorker, held: readonly HeldWrite[]) => {
          rig.latest(RECORDS).emitContinuity("reconnecting", "held");
          rig.status.emitContinuity("reconnecting", "held");
          await rig.settle();
          expect(rig.view().artifactRecordMode).toBeNull();
          rig.handle.command({
            kind: "retry-write-command",
            payload: { commandId: held[0].commandId },
          });
          await waitingQueued(rig, held[0].commandId);
          await vi.advanceTimersByTimeAsync(15_000);
        },
        endHold: async (rig: RecordsWorker) => {
          rig.latest(RECORDS).emitContinuity("open", "continued");
          rig.status.emitContinuity("open", "continued");
          await rig.settle();
        },
      },
      {
        holder: "main answers that it holds it",
        holdRetry: async (rig: RecordsWorker, held: readonly HeldWrite[]) => {
          rig.handle.command({
            kind: "retry-write-command",
            payload: { commandId: held[0].commandId },
          });
          // The queue asks again on its own timer, doubled per attempt.
          for (const [index, delayMs] of [
            1_000, 2_000, 4_000, 8_000,
          ].entries()) {
            await vi.waitFor(() => {
              expect(held).toHaveLength(index + 2);
            });
            held[index + 1].answer(heldByMain(500));
            // The queue's timer is armed once it lists the write as queued.
            await waitingQueued(rig, held[0].commandId);
            await vi.advanceTimersByTimeAsync(delayMs);
          }
          await vi.waitFor(() => {
            expect(held).toHaveLength(6);
          });
          held[5].answer(heldByMain(500));
        },
        endHold: async () => {
          await vi.advanceTimersByTimeAsync(16_000);
        },
      },
    ])(
      "keeps a retry of an unknown write queued past the first 30 s while $holder, and sends it once when that ends",
      async ({ holdRetry, endHold }) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const { rig, held } = await openLane({ hostId: "worker-records-host" });
        try {
          const sent = await enqueue(
            rig,
            renameIntent("artifact", "New", EPOCH),
          );
          held[0]?.answer(LOST);
          await vi.waitFor(() => {
            expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
          });
          await vi.advanceTimersByTimeAsync(20_000);

          // Leaves the clock about 35 s after the outcome became unknown.
          await holdRetry(rig, held);

          await vi.waitFor(() => {
            expect(commandOf(rig, sent)).toMatchObject({
              state: "pending",
              delivery: "queued",
              mayHaveRun: true,
            });
          });
          const asked = held.length;

          await endHold(rig);

          await vi.waitFor(() => {
            expect(held).toHaveLength(asked + 1);
          });
          expect(held[asked]?.commandId).toBe(sent);
          held[asked]?.answer(COMMITTED);
          await vi.waitFor(() => {
            expect(commandOf(rig, sent).state).toBe("committed");
          });
          expect(held).toHaveLength(asked + 1);
        } finally {
          vi.useRealTimers();
          rig.handle.dispose();
        }
      },
    );

    it.each([
      {
        refusal: "the session moves to another authority",
        asked: 2,
        // The worker refuses it itself.
        refuse: async ({ rig, held }: LaneSession) => {
          await moveToAnotherAuthority(rig);
          // The queue may ask at once or on its timer; stop when it has.
          const { commandId } = held[0];
          for (
            let waitedMs = 0;
            waitedMs < 20_000 &&
            commandOf(rig, commandId).delivery !== "unknown-outcome";
            waitedMs += 1_000
          ) {
            await vi.advanceTimersByTimeAsync(1_000);
            await rig.settle();
          }
        },
      },
      {
        refusal: "main refuses the queue's next ask",
        asked: 3,
        refuse: async ({ held }: LaneSession) => {
          await vi.advanceTimersByTimeAsync(20_000);
          await vi.waitFor(() => {
            expect(held).toHaveLength(3);
          });
          held[2].answer({
            ok: false,
            failure: REFUSED_RETRY_IN_DOUBT,
            mayHaveRun: true,
          });
        },
      },
    ])(
      "leaves a retry held past 30 s unknown for 30 s of its own when $refusal",
      async ({ asked, refuse }) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const { rig, held } = await openLane({ hostId: "worker-records-host" });
        try {
          const sent = await enqueue(
            rig,
            renameIntent("artifact", "New", EPOCH),
          );
          held[0]?.answer(LOST);
          await vi.waitFor(() => {
            expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
          });
          await vi.advanceTimersByTimeAsync(20_000);
          rig.handle.command({
            kind: "retry-write-command",
            payload: { commandId: sent },
          });
          await vi.waitFor(() => {
            expect(held).toHaveLength(2);
          });
          held[1]?.answer(heldByMain(30_000));
          await waitingQueued(rig, sent);
          await vi.advanceTimersByTimeAsync(12_000);
          expect(commandOf(rig, sent)).toMatchObject({
            state: "pending",
            delivery: "queued",
          });

          await refuse({ rig, held });

          await vi.waitFor(() => {
            expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
          });
          await vi.advanceTimersByTimeAsync(27_000);
          expect(commandOf(rig, sent).state).toBe("pending");
          await vi.advanceTimersByTimeAsync(4_000);
          await vi.waitFor(() => {
            expect(commandOf(rig, sent)).toMatchObject({
              state: "superseded",
              resolution: { via: "unconfirmed-write-expiry" },
            });
          });
          expect(held).toHaveLength(asked);
        } finally {
          vi.useRealTimers();
          rig.handle.dispose();
        }
      },
    );

    it("keeps a write pending while main has not answered its retry, and asks for the next only once it commits", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const head = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer(LOST);
        await vi.waitFor(() => {
          expect(commandOf(rig, head).delivery).toBe("unknown-outcome");
        });
        const tail = await enqueue(rig, renameIntent("other", "x", EPOCH));
        pressRetry(rig, head);
        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });

        await vi.advanceTimersByTimeAsync(60_000);
        await rig.settle();
        expect(commandOf(rig, head)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
        expect(held).toHaveLength(2);

        held[1]?.answer(COMMITTED);
        await vi.waitFor(() => {
          expect(held).toHaveLength(3);
        });
        expect(commandOf(rig, head).state).toBe("committed");
        expect(held.map((write) => write.commandId)).toEqual([
          head,
          head,
          tail,
        ]);
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    });

    it("sends nothing more on a second Retry while the first one's ask is out", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer(LOST);
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        });
        pressRetry(rig, sent);
        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });

        pressRetry(rig, sent);
        await rig.settle();
        expect(commandOf(rig, sent)).toMatchObject({
          delivery: "sending",
          attempts: 2,
        });

        held[1]?.answer(COMMITTED);
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).state).toBe("committed");
        });
        expect(held).toHaveLength(2);
      } finally {
        rig.handle.dispose();
      }
    });

    it("leaves a waiting write's backoff and replay window as they are on Retry", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer(answeredUnrun(true, false, 30_000));
        await waitingQueued(rig, sent);

        pressRetry(rig, sent);
        await rig.settle();
        await vi.advanceTimersByTimeAsync(29_000);
        expect(held).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(2_000);
        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });
        await vi.advanceTimersByTimeAsync(
          COMMAND_AUTO_RETRY_WINDOW_MS - 61_000,
        );
        held[1]?.answer(answeredUnrun(true, false, 30_000));
        await waitingQueued(rig, sent);
        // The backoff that ends as the first failure's five minutes do.
        await vi.advanceTimersByTimeAsync(31_000);

        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        });
        expect(held).toHaveLength(2);
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    });

    it("sends a Retry pressed just before the 30 s end, and does not end the write at 30 s", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer(LOST);
        // No fake time passes until the 30 s are armed, so they start now.
        await rig.settle();
        await rig.settle();
        await vi.advanceTimersByTimeAsync(0);
        await rig.settle();
        expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        await vi.advanceTimersByTimeAsync(29_999);

        pressRetry(rig, sent);
        await rig.settle();
        await vi.advanceTimersByTimeAsync(1_000);

        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });
        expect(commandOf(rig, sent)).toMatchObject({
          state: "pending",
          delivery: "sending",
        });
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    });

    it("asks main for nothing on a Retry pressed after the 30 s end", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer(LOST);
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        });
        await vi.advanceTimersByTimeAsync(31_000);
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).state).toBe("superseded");
        });

        pressRetry(rig, sent);
        await rig.settle();
        await vi.advanceTimersByTimeAsync(1_000);

        expect(commandOf(rig, sent)).toMatchObject({
          state: "superseded",
          resolution: { via: "unconfirmed-write-expiry" },
        });
        expect(held).toHaveLength(1);
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    });

    it("does not commit on the echo of an attempt answered as not run, and Retry asks main again", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        // A dial that ran out starts the queue's replay window.
        held[0]?.answer(answeredUnrun(true, false, 2_000));
        await waitingQueued(rig, sent);
        await vi.advanceTimersByTimeAsync(2_000);
        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });
        await vi.advanceTimersByTimeAsync(
          COMMAND_AUTO_RETRY_WINDOW_MS - 12_000,
        );
        const observedThrough = heardCount;
        observe(
          rig,
          currentCycle(rig),
          [titled("artifact", "New"), titled("artifact", "peer")],
          [{ commandId: sent, attempt: 2, observedThrough }],
        );

        held[1]?.answer(answeredUnrun(false, false, 30_000));
        await waitingQueued(rig, sent);
        // The queue's next timer, past the end of its replay window.
        await vi.advanceTimersByTimeAsync(30_000);

        await vi.waitFor(() => {
          expect(commandOf(rig, sent)).toMatchObject({
            state: "pending",
            delivery: "unknown-outcome",
          });
        });
        expect(held).toHaveLength(2);
        rig.handle.command({
          kind: "retry-write-command",
          payload: { commandId: sent },
        });
        await vi.waitFor(() => {
          expect(held).toHaveLength(3);
        });
        expect(held[2]?.commandId).toBe(sent);
      } finally {
        vi.useRealTimers();
        rig.handle.dispose();
      }
    });

    it("keeps a retry that the queue is to replay itself queued and still unknown", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer(LOST);
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        });
        rig.handle.command({
          kind: "retry-write-command",
          payload: { commandId: sent },
        });
        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });

        held[1]?.answer(waitingToGoAgain(true));

        await vi.waitFor(() => {
          expect(commandOf(rig, sent)).toMatchObject({
            state: "pending",
            delivery: "queued",
            attempts: 2,
            mayHaveRun: true,
          });
        });
      } finally {
        rig.handle.dispose();
      }
    });

    it("keeps a task title write of unknown outcome queued and still unknown when it is retried while the worker's own gate is closed", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, {
          kind: "update-epic-title",
          title: "Retitled",
          updatedAt: 2,
        });
        held[0]?.answer(LOST);
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        });
        rig.latest(RECORDS).emitContinuity("reconnecting", "held");
        rig.status.emitContinuity("reconnecting", "held");
        await rig.settle();

        rig.handle.command({
          kind: "retry-write-command",
          payload: { commandId: sent },
        });

        await vi.waitFor(() => {
          expect(commandOf(rig, sent)).toMatchObject({
            state: "pending",
            delivery: "queued",
            attempts: 2,
            mayHaveRun: true,
          });
        });
        expect(held).toHaveLength(1);
      } finally {
        rig.handle.dispose();
      }
    });

    it("abandons a write whose attempt never reached the host, unsent, when the session moves to another authority", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer(waitingToGoAgain(false));
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("queued");
        });
        expect(commandOf(rig, sent)).not.toHaveProperty("mayHaveRun");
        await moveToAnotherAuthority(rig);

        await vi.waitFor(() => {
          expect(commandOf(rig, sent).state).toBe("abandoned");
        });
        expect(held).toHaveLength(1);
      } finally {
        rig.handle.dispose();
      }
    });

    it.each(["editor", null] as const)(
      "holds an already queued write while the role is unanswered, then receives %s",
      async (role) => {
        const { rig, held } = await openLane({ hostId: "worker-records-host" });
        try {
          const head = await enqueue(rig, renameIntent("head", "Head", EPOCH));
          const queued = await enqueue(
            rig,
            renameIntent("artifact", "New", EPOCH),
          );
          await vi.waitFor(() => {
            expect(held.map((write) => write.commandId)).toEqual([head]);
          });
          rig.status.emitFrame(
            { ...statusSnapshot(EPOCH, "state2Index1"), permissionRole: null },
            null,
          );
          await vi.waitFor(() => {
            expect(rig.view()).toMatchObject({
              permissionRole: null,
              confirmedPermissionRole: "editor",
              accessLost: false,
            });
          });

          held[0].answer(COMMITTED);
          await vi.waitFor(() => {
            expect(commandOf(rig, head).state).toBe("committed");
          });
          expect(commandOf(rig, queued)).toMatchObject({
            state: "pending",
            delivery: "queued",
          });
          expect(held.map((write) => write.commandId)).toEqual([head]);

          rig.status.emitFrame(
            {
              kind: "permissionChanged",
              authorityEpoch: EPOCH,
              securityEpoch: 1,
              permissionRole: role,
              hasBinaryPayload: false,
            },
            null,
          );
          await vi.waitFor(() => {
            expect(rig.view()).toMatchObject({
              permissionRole: role,
              confirmedPermissionRole: role,
              accessLost: role === null,
            });
          });
          if (role === "editor") {
            // The role loss closed the records stream; the grant opens another.
            await rig.settle();
            expect(rig.sessions(RECORDS)).toHaveLength(2);
            const records = rig.latest(RECORDS);
            openOn(records, 2, 0);
            records.emitFrame(stateSnapshot(EPOCH, "Title"), null);
            await vi.waitFor(() => {
              expect(held.map((write) => write.commandId)).toEqual([
                head,
                queued,
              ]);
            });
          } else {
            await expect(
              rig.handle.port.call(
                "command/enqueue",
                { intent: renameIntent("another", "Still read-only", EPOCH) },
                [],
              ),
            ).resolves.toEqual({ outcome: "refused" });
            expect(held.map((write) => write.commandId)).toEqual([head]);
          }
        } finally {
          rig.handle.dispose();
        }
      },
    );

    it("refuses a lane write on a read-only role, and sends it once the role is granted and the write is made again", async () => {
      const { rig, held } = await openLane({
        hostId: "worker-records-host",
        bootProbe: true,
      });
      try {
        const first = rig.latest(RECORDS);
        rig.status.emitFrame(
          { ...statusSnapshot(EPOCH, "state2Index1"), permissionRole: null },
          null,
        );
        await rig.settle();

        await expect(
          rig.handle.port.call(
            "command/enqueue",
            { intent: renameIntent("artifact", "New", EPOCH) },
            [],
          ),
        ).resolves.toEqual({ outcome: "refused" });
        await rig.settle();
        expect(held).toHaveLength(0);
        expect(first.closeCount()).toBe(1);

        grantOwner(rig.status, 1);
        await rig.settle();
        expect(rig.sessions(RECORDS)).toHaveLength(2);
        const records = rig.latest(RECORDS);
        openOn(records, 2, 0);
        records.emitFrame(stateSnapshot(EPOCH, "Title"), null);
        await rig.settle();
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        await vi.waitFor(() => {
          expect(held.map((write) => write.commandId)).toEqual([sent]);
        });
        held[0].answer(COMMITTED);
        await vi.waitFor(() => {
          expect(commandOf(rig, sent)).toMatchObject({
            state: "committed",
            resolution: { kind: "committed", hostId: "worker-records-host" },
          });
        });
      } finally {
        rig.handle.dispose();
      }
    });
  });

  describe("evidence through the bridge", () => {
    it("sends a queued write with the value the person started from, whatever peer value this side has heard, and ends it superseded when main answers so", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        await enqueue(rig, renameIntent("head", "Head", EPOCH));
        const queued = await enqueue(
          rig,
          renameIntent("artifact", "New", EPOCH),
        );

        observe(rig, currentCycle(rig), [titled("artifact", "peer")], []);
        await rig.settle();
        expect(commandOf(rig, queued).state).toBe("pending");
        held[0]?.answer(COMMITTED);

        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });
        expect(held[1]).toMatchObject({
          commandId: queued,
          fieldValues: ["Artifact"],
        });
        held[1]?.answer(SUPERSEDED);
        await vi.waitFor(() => {
          expect(commandOf(rig, queued)).toMatchObject({
            state: "superseded",
            resolution: { via: "authoritative-projection" },
          });
        });
      } finally {
        rig.handle.dispose();
      }
    });

    it.each([
      ["committed", COMMITTED, ["Artifact", "Head"]],
      [
        "was refused by the host on its first attempt",
        HOST_REFUSED,
        ["Artifact"],
      ],
    ])(
      "names what the field may show in the request behind a write of the same field that %s",
      async (_label, outcome, fieldValues) => {
        const { rig, held } = await openLane({ hostId: "worker-records-host" });
        try {
          await enqueue(rig, renameIntent("artifact", "Head", EPOCH));
          const second = await enqueue(
            rig,
            renameIntent("artifact", "New", EPOCH),
          );
          held[0]?.answer(outcome);

          await vi.waitFor(() => {
            expect(held).toHaveLength(2);
          });
          expect(held[1]?.commandId).toBe(second);
          expect(held[1]?.fieldValues).toEqual(fieldValues);
        } finally {
          rig.handle.dispose();
        }
      },
    );

    describe("record modes passing before main sends under the current one", () => {
      async function unknownMarked() {
        const { rig, held } = await openLane({ hostId: "worker-records-host" });
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer({
          ok: false,
          failure: { kind: "unknown-outcome", reason: "dropped" },
        });
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        });
        const first = currentCycle(rig);
        observe(
          rig,
          first,
          [],
          [{ commandId: sent, attempt: 1, observedThrough: 0 }],
        );
        await redeclare(rig);
        const second = currentCycle(rig);
        await redeclare(rig);
        return { rig, sent, first, second, third: currentCycle(rig) };
      }

      it("ignores evidence of the mode two handoffs back, and shows an attempt by an in-flight observation of the one just left", async () => {
        const { rig, sent, first, second } = await unknownMarked();
        try {
          observe(rig, first, [titled("artifact", "New")], []);
          await rig.settle();
          expect(commandOf(rig, sent).state).toBe("pending");

          observe(rig, second, [titled("artifact", "New")], []);
          await vi.waitFor(() => {
            expect(commandOf(rig, sent).state).toBe("committed");
          });
        } finally {
          rig.handle.dispose();
        }
      });

      it("ignores a late observation of the mode just left once evidence of the current one has arrived", async () => {
        const { rig, sent, second, third } = await unknownMarked();
        try {
          observe(rig, third, [], []);
          observe(rig, second, [titled("artifact", "New")], []);
          await rig.settle();

          expect(commandOf(rig, sent).state).toBe("pending");
        } finally {
          rig.handle.dispose();
        }
      });
    });

    it("commits an unknown outcome on an echo to the host the attempt went to", async () => {
      const { rig, held } = await openLane({ hostId: "worker-records-host" });
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer({
          ok: false,
          failure: { kind: "unknown-outcome", reason: "dropped" },
        });
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        });

        // The transport took the attempt before main heard the echo.
        observe(
          rig,
          currentCycle(rig),
          [titled("artifact", "New")],
          [{ commandId: sent, attempt: 1, observedThrough: 0 }],
        );

        await vi.waitFor(() => {
          expect(commandOf(rig, sent)).toMatchObject({
            state: "committed",
            resolution: { kind: "committed", hostId: "worker-records-host" },
          });
        });
      } finally {
        rig.handle.dispose();
      }
    });
  });

  describe("adoption", () => {
    async function openPoolWithHeld() {
      const lane = await openLane({ hostId: POOL_HOST_ID });
      lane.rig.handle.currentUser("worker-records-viewer", 1);
      await lane.rig.settle();
      await vi.waitFor(() => {
        expect(lane.rig.view().poolTaskStatus).toBe("status-ready");
      });
      return lane;
    }

    async function openPool() {
      const { rig } = await openPoolWithHeld();
      return rig;
    }

    const PROJECTION_BASELINE = {
      kind: "rename-artifact",
      taskId: TASK_ID,
      artifact: { id: "artifact", kind: "spec", createdAt: 1 },
      title: "Artifact",
    } as const;

    interface CarriedRow {
      readonly command: {
        readonly commandId: string;
        readonly issuedAtMs: number;
        readonly attempts: number;
        readonly expectedEntityVersion: null;
        readonly intent: unknown;
      };
      readonly baseline: unknown;
      readonly laneAuthority: string | null;
    }

    function carried(
      intent: unknown,
      baseline: unknown,
      laneAuthority: string | null,
    ): CarriedRow {
      return {
        command: {
          commandId: "carried",
          issuedAtMs: 1,
          attempts: 0,
          expectedEntityVersion: null,
          intent,
        },
        baseline,
        laneAuthority,
      };
    }

    const LANE_PROOF = { kind: "lane", confirmedTargets: [] } as const;
    const plainRename = {
      kind: "rename-artifact",
      artifactId: "artifact",
      title: "New",
    } as const;

    async function prepare(
      rig: RecordsWorker,
      row: CarriedRow,
    ): Promise<boolean> {
      const reply = await rig.handle.port.call(
        "command/adopt-replacement",
        { phase: "prepare", commands: [row] },
        [],
      );
      return reply.accepted;
    }

    it("accepts a carried prefix holding a complete lane write bound to the authority the session answers for, and keeps the write", async () => {
      const rig = await openPool();
      try {
        await expect(
          prepare(
            rig,
            carried(renameIntent("artifact", "New", OTHER), LANE_PROOF, EPOCH),
          ),
        ).resolves.toBe(true);

        expect(commandOf(rig, "carried").state).toBe("pending");
      } finally {
        rig.handle.dispose();
      }
    });

    it.each([
      [
        "a binding that is another authority than the session answers for",
        OTHER,
      ],
      ["no binding", null],
    ])(
      "abandons a carried lane write bound to %s, once adopted",
      async (_label, binding) => {
        const rig = await openPool();
        try {
          await expect(
            prepare(
              rig,
              carried(
                renameIntent("artifact", "New", EPOCH),
                LANE_PROOF,
                binding,
              ),
            ),
          ).resolves.toBe(true);

          await vi.waitFor(() => {
            expect(commandOf(rig, "carried").state).toBe("abandoned");
          });
        } finally {
          rig.handle.dispose();
        }
      },
    );

    it("still adopts the same write without lane evidence, on its projection proof", async () => {
      const rig = await openPool();
      try {
        await expect(
          prepare(rig, carried(plainRename, PROJECTION_BASELINE, null)),
        ).resolves.toBe(true);
      } finally {
        rig.handle.dispose();
      }
    });

    it.each([
      [
        "a lane proof on a lane write with no enqueue baseline",
        {
          ...renameIntent("artifact", "New", EPOCH),
          lane: {
            ...renameIntent("artifact", "New", EPOCH).lane,
            baseline: null,
          },
        },
        LANE_PROOF,
        EPOCH,
      ],
      [
        "a lane proof with no confirmed targets",
        renameIntent("artifact", "New", EPOCH),
        { kind: "lane" },
        EPOCH,
      ],
      [
        "a lane proof whose confirmed targets are no array",
        renameIntent("artifact", "New", EPOCH),
        { kind: "lane", confirmedTargets: "New" },
        EPOCH,
      ],
      [
        "a lane proof whose confirmed targets hold an object",
        renameIntent("artifact", "New", EPOCH),
        { kind: "lane", confirmedTargets: ["One", {}] },
        EPOCH,
      ],
      [
        "a lane proof on a write that is no lane write",
        plainRename,
        LANE_PROOF,
        EPOCH,
      ],
      [
        "a projection proof on a lane write",
        renameIntent("artifact", "New", EPOCH),
        PROJECTION_BASELINE,
        null,
      ],
      [
        "a binding on a row that is no lane proof",
        plainRename,
        PROJECTION_BASELINE,
        EPOCH,
      ],
    ])(
      "refuses the prefix holding %s",
      async (_label, intent, proof, binding) => {
        const rig = await openPool();
        try {
          await expect(
            prepare(rig, carried(intent, proof, binding)),
          ).resolves.toBe(false);
        } finally {
          rig.handle.dispose();
        }
      },
    );

    describe("the activation's list of proven lane writes", () => {
      const TITLE_BASELINE = {
        kind: "update-epic-title",
        taskId: TASK_ID,
        title: "Title",
      } as const;

      /** A carried lane rename, a second rename of the same field that touches it, and an independent state-1 title edit, all prepared. */
      async function preparedMixedPrefix() {
        const { rig, held } = await openPoolWithHeld();
        const lane = carried(
          renameIntent("artifact", "One", OTHER),
          LANE_PROOF,
          EPOCH,
        );
        const dependent = {
          ...carried(renameIntent("artifact", "Two", OTHER), LANE_PROOF, EPOCH),
          command: {
            ...carried(
              renameIntent("artifact", "Two", OTHER),
              LANE_PROOF,
              EPOCH,
            ).command,
            commandId: "carried-dependent",
          },
        };
        const title = {
          command: {
            commandId: "carried-title",
            issuedAtMs: 2,
            attempts: 0,
            expectedEntityVersion: null,
            intent: {
              kind: "update-epic-title",
              title: "Retitled",
              updatedAt: 2,
            },
          },
          baseline: TITLE_BASELINE,
          laneAuthority: null,
        };
        await expect(
          rig.handle.port.call(
            "command/adopt-replacement",
            { phase: "prepare", commands: [lane, dependent, title] },
            [],
          ),
        ).resolves.toEqual({ accepted: true });
        return { rig, held };
      }

      interface Activation {
        readonly phase: "activate";
        readonly proven: readonly string[];
      }
      const activation = (proven: readonly string[]): Activation => ({
        phase: "activate",
        proven,
      });

      async function activate(rig: RecordsWorker, request: Activation) {
        await rig.handle.port.call("command/adopt-replacement", request, []);
        await rig.settle();
      }

      /** How many publications first showed the command ended `abandoned`. */
      function abandonments(rig: RecordsWorker, commandId: string): number {
        let before = false;
        let count = 0;
        for (const patch of rig.applied) {
          const found = patch.writeCommands?.find(
            (command) => command.commandId === commandId,
          );
          if (found === undefined) continue;
          const now = found.state === "abandoned";
          if (now && !before) count += 1;
          before = now;
        }
        return count;
      }

      it("sends a carried lane write the activation names, then what is behind it as each is answered", async () => {
        const { rig, held } = await preparedMixedPrefix();

        await activate(rig, activation(["carried", "carried-dependent"]));

        await vi.waitFor(() => {
          expect(held.map(({ commandId }) => commandId)).toEqual(["carried"]);
        });
        held[0]?.answer(COMMITTED);
        await vi.waitFor(() => {
          expect(held.map(({ commandId }) => commandId)).toEqual([
            "carried",
            "carried-dependent",
          ]);
        });
        held[1]?.answer(COMMITTED);
        await vi.waitFor(() => {
          expect(held.map(({ commandId }) => commandId)).toEqual([
            "carried",
            "carried-dependent",
            "carried-title",
          ]);
        });
        rig.handle.dispose();
      });

      /**
       * Each activation that proves nothing: the lane write and its
       * dependent are abandoned once, the state-1 write goes out once, and no
       * lane request does.
       */
      it.each([
        [
          "an empty list",
          (request: Activation) => {
            Reflect.set(request, "proven", []);
          },
        ],
        [
          "an id outside the prefix",
          (request: Activation) => {
            Reflect.set(request, "proven", ["not-in-the-prefix"]);
          },
        ],
        [
          "the right ids beside one outside the prefix",
          (request: Activation) => {
            Reflect.set(request, "proven", [
              "carried",
              "carried-dependent",
              "not-in-the-prefix",
            ]);
          },
        ],
        [
          "a non-string id",
          (request: Activation) => {
            Reflect.set(request, "proven", [1]);
          },
        ],
        [
          "the right ids beside a non-string",
          (request: Activation) => {
            Reflect.set(request, "proven", ["carried", "carried-dependent", 7]);
          },
        ],
        [
          "a missing list",
          (request: Activation) => {
            Reflect.deleteProperty(request, "proven");
          },
        ],
        [
          "a list that is no array",
          (request: Activation) => {
            Reflect.set(request, "proven", "x");
          },
        ],
        [
          "another phase",
          (request: Activation) => {
            Reflect.set(request, "phase", "other");
          },
        ],
      ])(
        "abandons the lane write and its dependent once each, and sends the state-1 write once, for %s",
        async (_label, damage) => {
          const { rig, held } = await preparedMixedPrefix();
          const request = activation(["carried", "carried-dependent"]);
          damage(request);

          await activate(rig, request);

          await vi.waitFor(() => {
            expect(held.map(({ commandId }) => commandId)).toEqual([
              "carried-title",
            ]);
          });
          expect(commandOf(rig, "carried").state).toBe("abandoned");
          expect(commandOf(rig, "carried-dependent").state).toBe("abandoned");
          expect(abandonments(rig, "carried")).toBe(1);
          expect(abandonments(rig, "carried-dependent")).toBe(1);
          rig.handle.dispose();
        },
      );

      /** An activation that arrives with no usable request: nothing is proven. */
      it.each([
        ["no request", undefined],
        ["null", null],
        ["a number", 7],
        ["a prepare naming no commands", { phase: "prepare" }],
        ["a prepare naming no writes", { phase: "prepare", commands: [] }],
      ])(
        "takes the activation path with nothing proven for %s, and abandons the lane write and its dependent once each",
        async (_label, request) => {
          const { rig, held } = await preparedMixedPrefix();

          const result = await rig.postRawCall(
            "command/adopt-replacement",
            request,
          );
          await rig.settle();

          expect(result).toMatchObject({ outcome: "ok" });
          await vi.waitFor(() => {
            expect(held.map(({ commandId }) => commandId)).toEqual([
              "carried-title",
            ]);
          });
          expect(commandOf(rig, "carried").state).toBe("abandoned");
          expect(commandOf(rig, "carried-dependent").state).toBe("abandoned");
          expect(abandonments(rig, "carried")).toBe(1);
          expect(abandonments(rig, "carried-dependent")).toBe(1);
          rig.handle.dispose();
        },
      );

      it("refuses a prepare that names no commands", async () => {
        const rig = await openPool();
        try {
          await expect(
            rig.postRawCall("command/adopt-replacement", { phase: "prepare" }),
          ).resolves.toMatchObject({
            outcome: "ok",
            value: { accepted: false },
          });
        } finally {
          rig.handle.dispose();
        }
      });

      const rowAs = (
        commandId: string,
        intent: unknown,
        proof: unknown,
        binding: string | null,
      ): CarriedRow => ({
        ...carried(intent, proof, binding),
        command: { ...carried(intent, proof, binding).command, commandId },
      });

      async function prepareRows(rig: RecordsWorker, rows: CarriedRow[]) {
        await expect(
          rig.handle.port.call(
            "command/adopt-replacement",
            { phase: "prepare", commands: rows },
            [],
          ),
        ).resolves.toEqual({ accepted: true });
      }

      /** The index of the first publication that showed the command abandoned. */
      function abandonedAt(rig: RecordsWorker, commandId: string): number {
        return rig.applied.findIndex(
          (patch) =>
            patch.writeCommands?.find(
              (command) => command.commandId === commandId,
            )?.state === "abandoned",
        );
      }

      it("abandons the writes behind an expired one in one batch, so none of them is sent in between", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const { rig, held } = await openPoolWithHeld();
        try {
          await prepareRows(
            rig,
            ["first", "second", "third"].map((commandId) =>
              rowAs(
                commandId,
                renameIntent("artifact", commandId, OTHER),
                LANE_PROOF,
                EPOCH,
              ),
            ),
          );
          await activate(rig, activation(["first", "second", "third"]));
          await vi.waitFor(() => {
            expect(held.map(({ commandId }) => commandId)).toEqual(["first"]);
          });
          held[0]?.answer({
            ok: false,
            failure: { kind: "unknown-outcome", reason: "dropped" },
          });
          await vi.waitFor(() => {
            expect(commandOf(rig, "first").delivery).toBe("unknown-outcome");
          });
          await vi.advanceTimersByTimeAsync(0);
          await vi.advanceTimersByTimeAsync(32_000);

          await vi.waitFor(() => {
            expect(commandOf(rig, "first")).toMatchObject({
              state: "superseded",
              resolution: { via: "unconfirmed-write-expiry" },
            });
          });
          await vi.waitFor(() => {
            expect(commandOf(rig, "third").state).toBe("abandoned");
          });
          expect(commandOf(rig, "second").state).toBe("abandoned");
          expect(commandOf(rig, "third").attempts).toBe(0);
          expect(held.map(({ commandId }) => commandId)).toEqual(["first"]);
          expect(abandonedAt(rig, "second")).toBeGreaterThanOrEqual(0);
          expect(abandonedAt(rig, "second")).toBe(abandonedAt(rig, "third"));
        } finally {
          vi.useRealTimers();
          rig.handle.dispose();
        }
      });

      it("abandons a write that touches only an abandoned one, not the write that ended", async () => {
        const { rig, held } = await openPoolWithHeld();
        try {
          const move = (
            commandId: string,
            artifactId: string,
            parent: string,
          ) =>
            rowAs(
              commandId,
              {
                kind: "reparent-artifact",
                artifactId,
                parentId: parent,
                lane: {
                  pair: "state2Index1",
                  authorityEpoch: OTHER,
                  baseline: { identity: IDENTITY, value: null },
                  identity: IDENTITY,
                  destinationChain: [
                    { artifactId: parent, identity: IDENTITY, parentId: null },
                  ],
                },
              },
              LANE_PROOF,
              EPOCH,
            );
          // `second` moves under `p`, which `head` moves; `third` moves under `a`, which only `second` moves.
          await prepareRows(rig, [
            move("head", "p", "q"),
            move("second", "a", "p"),
            move("third", "b", "a"),
          ]);
          await activate(rig, activation(["head", "second", "third"]));
          await vi.waitFor(() => {
            expect(held.map(({ commandId }) => commandId)).toEqual(["head"]);
          });

          held[0]?.answer(HOST_REFUSED);

          await vi.waitFor(() => {
            expect(commandOf(rig, "third").state).toBe("abandoned");
          });
          expect(commandOf(rig, "second").state).toBe("abandoned");
          expect(abandonedAt(rig, "second")).toBe(abandonedAt(rig, "third"));
          expect(held.map(({ commandId }) => commandId)).toEqual(["head"]);
        } finally {
          rig.handle.dispose();
        }
      });

      it("abandons a carried write behind a delete of its ancestor that ended uncommitted, with no request of its own", async () => {
        const { rig, held } = await openPoolWithHeld();
        try {
          const witness = {
            kind: "delete-artifact",
            taskId: TASK_ID,
            artifact: { id: "parent", kind: "spec", createdAt: 1 },
            parentId: null,
            descendants: [
              {
                artifact: { id: "artifact", kind: "spec", createdAt: 1 },
                parentId: "parent",
              },
            ],
          } as const;
          await prepareRows(rig, [
            rowAs(
              "delete-ancestor",
              {
                kind: "delete-artifact",
                artifactId: "parent",
                confirmedWitness: witness,
              },
              witness,
              null,
            ),
            rowAs(
              "behind-it",
              renameIntent("artifact", "New", OTHER),
              LANE_PROOF,
              EPOCH,
            ),
          ]);
          await activate(rig, activation(["behind-it"]));

          await vi.waitFor(() => {
            expect(commandOf(rig, "behind-it").state).toBe("abandoned");
          });
          expect(commandOf(rig, "delete-ancestor").state).not.toBe("committed");
          expect(held).toEqual([]);
          expect(abandonments(rig, "behind-it")).toBe(1);
        } finally {
          rig.handle.dispose();
        }
      });

      it("sends a carried write behind a delete that never went out and was abandoned, when its confirmed cascade names nothing of the write", async () => {
        const { rig, held } = await openPoolWithHeld();
        try {
          const witness = {
            kind: "delete-artifact",
            taskId: TASK_ID,
            artifact: { id: "parent", kind: "spec", createdAt: 1 },
            parentId: null,
            descendants: [],
          } as const;
          await prepareRows(rig, [
            rowAs(
              "delete-elsewhere",
              {
                kind: "delete-artifact",
                artifactId: "parent",
                confirmedWitness: witness,
              },
              witness,
              null,
            ),
            rowAs(
              "behind-it",
              renameIntent("artifact", "New", OTHER),
              LANE_PROOF,
              EPOCH,
            ),
          ]);
          await activate(rig, activation(["behind-it"]));

          await vi.waitFor(() => {
            expect(held.map(({ commandId }) => commandId)).toEqual([
              "behind-it",
            ]);
          });
          expect(commandOf(rig, "delete-elsewhere").state).toBe("abandoned");
        } finally {
          rig.handle.dispose();
        }
      });
    });

    describe("what a fenced session exports for an unsent lane write behind a committed one of its field", () => {
      /** The first rename of the artifact commits while an independent write is on the wire; then the session is fenced. */
      async function fencedBehindACommittedRename(
        first: unknown,
        second: unknown,
      ) {
        const { rig, held } = await openPoolWithHeld();
        await enqueue(rig, first);
        await vi.waitFor(() => {
          expect(held).toHaveLength(1);
        });
        await enqueue(rig, renameIntent("independent", "x", EPOCH));
        const behind = await enqueue(rig, second);
        held[0]?.answer(COMMITTED);
        await vi.waitFor(() => {
          expect(held).toHaveLength(2);
        });
        rig.status.emitFrame(
          statusSnapshot(`${EPOCH}-replacement`, "state2Index1"),
          null,
        );
        await rig.settle();
        const entry = rig
          .view()
          .poolReplacementWriteEvidence?.find(
            ({ command }) => command.commandId === behind,
          );
        return { rig, entry };
      }

      it("names the target the committed write set", async () => {
        const { rig, entry } = await fencedBehindACommittedRename(
          renameIntent("artifact", "One", EPOCH),
          renameIntent("artifact", "Two", EPOCH),
        );
        try {
          expect(entry).toMatchObject({
            dispatch: "not-sent",
            baseline: { kind: "lane", confirmedTargets: ["One"] },
          });
        } finally {
          rig.handle.dispose();
        }
      });

      it("names no target when the write was made on another artifact under that id", async () => {
        const replaced = renameIntent("artifact", "Two", EPOCH);
        const { rig, entry } = await fencedBehindACommittedRename(
          renameIntent("artifact", "One", EPOCH),
          {
            ...replaced,
            lane: {
              ...replaced.lane,
              baseline: {
                identity: { kind: "spec", createdAt: 2 },
                value: "Artifact",
              },
              identity: { kind: "spec", createdAt: 2 },
            },
          },
        );
        try {
          expect(entry).toMatchObject({
            dispatch: "not-sent",
            baseline: { kind: "lane", confirmedTargets: [] },
          });
        } finally {
          rig.handle.dispose();
        }
      });

      it("names the target of a committed write whose own baseline was incomplete but whose identity is the same", async () => {
        const first = renameIntent("artifact", "One", EPOCH);
        const { rig, entry } = await fencedBehindACommittedRename(
          { ...first, lane: { ...first.lane, baseline: null } },
          renameIntent("artifact", "Two", EPOCH),
        );
        try {
          expect(entry).toMatchObject({
            dispatch: "not-sent",
            baseline: { kind: "lane", confirmedTargets: ["One"] },
          });
        } finally {
          rig.handle.dispose();
        }
      });
    });

    describe("the confirmed values a long queue of one field passes on", () => {
      it("hands the last write each earlier target once, however many writes committed ahead of it", async () => {
        const { rig, held } = await openPoolWithHeld();
        try {
          const titles = Array.from(
            { length: 18 },
            (_, index) => `t${String(index)}`,
          );
          for (const title of titles) {
            await enqueue(rig, renameIntent("artifact", title, EPOCH));
          }
          await enqueue(rig, renameIntent("independent", "x", EPOCH));
          const last = await enqueue(
            rig,
            renameIntent("artifact", "last", EPOCH),
          );
          for (const [index] of titles.entries()) {
            await vi.waitFor(() => {
              expect(held).toHaveLength(index + 1);
            });
            held[index]?.answer(COMMITTED);
          }
          await vi.waitFor(() => {
            expect(held).toHaveLength(titles.length + 1);
          });
          rig.status.emitFrame(
            statusSnapshot(`${EPOCH}-replacement`, "state2Index1"),
            null,
          );
          await rig.settle();

          const entry = rig
            .view()
            .poolReplacementWriteEvidence?.find(
              ({ command }) => command.commandId === last,
            );

          expect(entry).toMatchObject({
            dispatch: "not-sent",
            baseline: { kind: "lane", confirmedTargets: titles },
          });
        } finally {
          rig.handle.dispose();
        }
      });
    });

    describe("a row that cannot be bound at prepare", () => {
      const laneRow = (
        commandId: string,
        artifactId: string,
        title: string,
        binding: string,
      ) => ({
        ...carried(renameIntent(artifactId, title, EPOCH), LANE_PROOF, binding),
        command: {
          ...carried(
            renameIntent(artifactId, title, EPOCH),
            LANE_PROOF,
            binding,
          ).command,
          commandId,
        },
      });

      it("is abandoned at prepare with each write behind it that touches it, and an independent write stays pending", async () => {
        const rig = await openPool();
        try {
          await expect(
            rig.handle.port.call(
              "command/adopt-replacement",
              {
                phase: "prepare",
                commands: [
                  laneRow("unbound", "artifact", "One", OTHER),
                  laneRow("touching", "artifact", "Two", EPOCH),
                  laneRow("independent", "other-artifact", "Three", EPOCH),
                ],
              },
              [],
            ),
          ).resolves.toEqual({ accepted: true });

          expect(commandOf(rig, "unbound").state).toBe("abandoned");
          expect(commandOf(rig, "touching").state).toBe("abandoned");
          expect(commandOf(rig, "independent").state).toBe("pending");
        } finally {
          rig.handle.dispose();
        }
      });
    });

    it("refuses a row with no laneAuthority member at all", async () => {
      const rig = await openPool();
      try {
        const row = {
          command: carried(plainRename, PROJECTION_BASELINE, null).command,
          baseline: PROJECTION_BASELINE,
        };
        await expect(
          rig.handle.port.call(
            "command/adopt-replacement",
            { phase: "prepare", commands: [row] },
            [],
          ),
        ).resolves.toEqual({ accepted: false });
      } finally {
        rig.handle.dispose();
      }
    });
  });

  describe("dispose", () => {
    it("settles nothing when an armed 30 s bound comes due after the runtime is disposed", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const live = await openLane({ hostId: "worker-records-host" });
      const gone = await openLane({ hostId: "worker-records-host" });
      try {
        const lost = async (lane: typeof live): Promise<string> => {
          const commandId = await enqueue(
            lane.rig,
            renameIntent("artifact", "New", EPOCH),
          );
          lane.held[0]?.answer({
            ok: false,
            failure: { kind: "unknown-outcome", reason: "dropped" },
          });
          await vi.waitFor(() => {
            expect(commandOf(lane.rig, commandId).delivery).toBe(
              "unknown-outcome",
            );
          });
          return commandId;
        };
        const liveId = await lost(live);
        await lost(gone);
        // The bound is armed on the worker's next turn.
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(commandOf(live.rig, liveId).state).toBe("pending");

        gone.rig.handle.dispose();
        const patches = gone.rig.applied.length;
        await vi.advanceTimersByTimeAsync(12_000);

        await vi.waitFor(() => {
          expect(commandOf(live.rig, liveId)).toMatchObject({
            state: "superseded",
            resolution: { via: "unconfirmed-write-expiry" },
          });
        });
        expect(gone.rig.applied).toHaveLength(patches);
      } finally {
        vi.useRealTimers();
        live.rig.handle.dispose();
        gone.rig.handle.dispose();
      }
    });
  });
});
