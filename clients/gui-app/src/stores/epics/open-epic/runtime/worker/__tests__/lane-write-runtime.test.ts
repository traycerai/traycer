import "@vitest/web-worker";
import { describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  LaneDispatchMark,
  LanePinObservation,
  WriteCommandOutcome,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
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

const IDENTITY = { kind: "spec", createdAt: 1 } as const;
const TASK_ID = "worker-records-task";

interface HeldWrite {
  readonly commandId: string;
  readonly intent: unknown;
  readonly answer: (outcome: WriteCommandOutcome) => void;
}

/** A state@2 session whose host requests wait for the test to answer them. */
async function openLane(hostId: string) {
  const held: HeldWrite[] = [];
  const rig = await openRecordsWorker({
    major: 2,
    statusMinor: 4,
    hostId,
    writeCommand: (commandId, intent) =>
      new Promise<WriteCommandOutcome>((resolve) => {
        held.push({ commandId, intent, answer: resolve });
      }),
  });
  rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
  rig.latest(RECORDS).emitFrame(stateSnapshot(EPOCH, "Title"), null);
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
      const { rig, held } = await openLane("worker-records-host");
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
      const { rig, held } = await openLane("worker-records-host");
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
      const { rig, held } = await openLane("worker-records-host");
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
      const { rig, held } = await openLane("worker-records-host");
      try {
        await enqueue(rig, renameIntent("head", "Head", EPOCH));
        const lane = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        const title = await enqueue(rig, {
          kind: "update-epic-title",
          title: "After downgrade",
          updatedAt: 2,
        });
        const records = rig.latest(RECORDS);
        records.emitStatus("reconnecting", null);
        rig.status.emitStatus("reconnecting", null);
        rig.recording.setMethodVersion(RECORDS, { major: 1, minor: 7 });
        await rig.settle();
        openOn(records, 1, 7);
        openOn(rig.status, 1, 3);
        rig.status.emitFrame(statusSnapshot(EPOCH, null), null);
        held[0]?.answer(COMMITTED);
        await rig.settle();
        // The gate stays closed until the whole state@1 records arrive: the
        // lane write is neither abandoned early nor sent.
        expect(commandOf(rig, lane)).toMatchObject({
          state: "pending",
          delivery: "queued",
        });
        expect(held).toHaveLength(1);

        records.emitFrame(
          { ...stateSnapshot(EPOCH, "Title"), ...LEGACY_ROWS },
          null,
        );
        await rig.settle();
        expect(rig.view().artifactRecordMode).toBeNull();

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
      const { rig, held } = await openLane("worker-records-host");
      try {
        await enqueue(rig, renameIntent("head", "Head", EPOCH));
        const queued = await enqueue(
          rig,
          renameIntent("artifact", "New", EPOCH),
        );
        rig.status.emitFrame(statusSnapshot(OTHER, "state2Index1"), null);
        await rig.settle();
        const records = rig.latest(RECORDS);
        openOn(records, 2, 0);
        records.emitFrame(stateSnapshot(OTHER, "Other"), null);
        await rig.settle();
        expect(rig.view().artifactRecordMode).toMatchObject({
          authorityEpoch: OTHER,
        });

        held[0]?.answer(COMMITTED);

        await vi.waitFor(() => {
          expect(commandOf(rig, queued).state).toBe("abandoned");
        });
        expect(held).toHaveLength(1);
      } finally {
        rig.handle.dispose();
      }
    });

    it("refuses a lane write on a read-only role, and sends it once the role is granted and the write is made again", async () => {
      const { rig, held } = await openLane("worker-records-host");
      try {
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

        grantOwner(rig.status, 1);
        await rig.settle();
        await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        await vi.waitFor(() => {
          expect(held).toHaveLength(1);
        });
      } finally {
        rig.handle.dispose();
      }
    });
  });

  describe("evidence through the bridge", () => {
    it("supersedes a queued write on a peer value, and its host request never goes out", async () => {
      const { rig, held } = await openLane("worker-records-host");
      try {
        await enqueue(rig, renameIntent("head", "Head", EPOCH));
        const queued = await enqueue(
          rig,
          renameIntent("artifact", "New", EPOCH),
        );

        observe(rig, currentCycle(rig), [titled("artifact", "peer")], []);

        await vi.waitFor(() => {
          expect(commandOf(rig, queued)).toMatchObject({
            state: "superseded",
            resolution: { via: "authoritative-projection" },
          });
        });
        held[0]?.answer(COMMITTED);
        await rig.settle();
        expect(held).toHaveLength(1);
      } finally {
        rig.handle.dispose();
      }
    });

    describe("record modes passing before main sends under the current one", () => {
      async function unknownMarked() {
        const { rig, held } = await openLane("worker-records-host");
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

    it("lets evidence carrying the old cycle decide nothing after a same-epoch re-declare, and the new cycle decide", async () => {
      const { rig } = await openLane("worker-records-host");
      try {
        await enqueue(rig, renameIntent("head", "Head", EPOCH));
        const queued = await enqueue(
          rig,
          renameIntent("artifact", "New", EPOCH),
        );
        const before = currentCycle(rig);
        const records = rig.latest(RECORDS);
        records.emitStatus("reconnecting", null);
        await rig.settle();
        openOn(records, 2, 0);
        rig.status.emitFrame(statusSnapshot(EPOCH, "state2Index1"), null);
        await rig.settle();
        resumeState(records, EPOCH, 4);
        await rig.settle();
        const after = currentCycle(rig);
        expect(after).not.toBe(before);

        observe(rig, before, [titled("artifact", "peer")], []);
        await rig.settle();
        expect(commandOf(rig, queued).state).toBe("pending");

        observe(rig, after, [titled("artifact", "peer")], []);
        await vi.waitFor(() => {
          expect(commandOf(rig, queued).state).toBe("superseded");
        });
      } finally {
        rig.handle.dispose();
      }
    });

    it("commits an unknown outcome on an echo to the host the attempt went to", async () => {
      const { rig, held } = await openLane("worker-records-host");
      try {
        const sent = await enqueue(rig, renameIntent("artifact", "New", EPOCH));
        held[0]?.answer({
          ok: false,
          failure: { kind: "unknown-outcome", reason: "dropped" },
        });
        await vi.waitFor(() => {
          expect(commandOf(rig, sent).delivery).toBe("unknown-outcome");
        });

        // Main handed the attempt over before it heard the echo.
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
    async function openPool() {
      const { rig } = await openLane(POOL_HOST_ID);
      rig.handle.currentUser("worker-records-viewer", 1);
      await rig.settle();
      await vi.waitFor(() => {
        expect(rig.view().poolTaskStatus).toBe("status-ready");
      });
      return rig;
    }

    function carried(intent: unknown) {
      return {
        command: {
          commandId: "carried",
          issuedAtMs: 1,
          attempts: 0,
          expectedEntityVersion: null,
          intent,
        },
        baseline: {
          kind: "rename-artifact",
          taskId: TASK_ID,
          artifact: { id: "artifact", kind: "spec", createdAt: 1 },
          title: "Artifact",
        },
      };
    }

    it("refuses a carried prefix holding a lane write, and still adopts the same write without one", async () => {
      const refused = await openPool();
      try {
        await expect(
          refused.handle.port.call(
            "command/adopt-replacement",
            {
              phase: "prepare",
              commands: [carried(renameIntent("artifact", "New", EPOCH))],
            },
            [],
          ),
        ).resolves.toEqual({ accepted: false });
      } finally {
        refused.handle.dispose();
      }

      const adopted = await openPool();
      try {
        await expect(
          adopted.handle.port.call(
            "command/adopt-replacement",
            {
              phase: "prepare",
              commands: [
                carried({
                  kind: "rename-artifact",
                  artifactId: "artifact",
                  title: "New",
                }),
              ],
            },
            [],
          ),
        ).resolves.toEqual({ accepted: true });
      } finally {
        adopted.handle.dispose();
      }
    });
  });

  describe("dispose", () => {
    it("settles nothing when an armed 30 s bound comes due after the runtime is disposed", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const live = await openLane("worker-records-host");
      const gone = await openLane("worker-records-host");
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
