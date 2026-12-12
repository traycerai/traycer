import { readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { MigrationCoordinatorLock } from "@traycer/protocol/config/data-migration-admission";
import {
  sessionImpactDigest,
  type MigrationId,
  type SessionImpact,
  type Sha256Digest,
} from "@traycer/protocol/config/data-migration-contracts";
import { CLI_ERROR_CODES, cliError } from "../../../runner/errors";
import type { WindowsHostStopHandoff } from "../../../service/windows-host-stop";
import type { WindowsHandoffRequest } from "../../../service/windows-handoff-record";
import type { MigrationEngineDeps } from "../engine-deps";
import { engineBlocker, type EngineResult } from "../engine-types";
import {
  recoverAutomatic,
  resumeHandedOffMigration,
  resumeMigration,
  startMigration,
} from "../migration-engine";
import { readMoveReason, recordMoveReason } from "../move-reason";
import {
  assertDone,
  assertStopped,
  crashAtCheckpoint,
  expectCompleted,
  expectCrash,
  expectLandedOnSource,
  expectRolledBack,
  FakeMoveTask,
  freshContextImpact,
  harnessScope,
  hostStartAt,
  nativeFallbackImpact,
  readActiveJournal,
  STATE_ENABLED,
  type EngineHarness,
} from "./engine-fixtures";

type MoveRequest = Extract<WindowsHandoffRequest, { kind: "move" }>;

const HANDED_OFF: WindowsHostStopHandoff = { wait: null };

function digestOf(
  impact: readonly SessionImpact[],
  harness: EngineHarness,
): Sha256Digest {
  return sessionImpactDigest({
    version: 1,
    sourceRoot: harness.sourceRoot,
    destinationRoot: harness.destinationRoot,
    sessions: [...impact],
  });
}

/** What the machine looked like at the instant a move was handed off. */
type AtHandoff = {
  readonly phase: string;
  readonly gate: string;
  readonly armed: readonly MigrationId[];
  readonly stopCalls: number;
  readonly taskState: string;
  readonly censusCalls: number;
};

/** A hand-off that records the request and the state it saw, and answers `answer`. */
function recordedHandoff(
  harness: EngineHarness,
  moveTask: FakeMoveTask,
  answer: () => Promise<WindowsHostStopHandoff | null>,
) {
  const requests: MoveRequest[] = [];
  const seen: AtHandoff[] = [];
  return {
    requests,
    seen,
    handoffMove: async (
      request: MoveRequest,
    ): Promise<WindowsHostStopHandoff | null> => {
      requests.push(request);
      seen.push({
        phase: readActiveJournal(harness.bootstrapDir).phase,
        gate: harness.gate().kind,
        armed: [...moveTask.armed],
        stopCalls: harness.services.stopCalls,
        taskState: await harness.readTaskState(),
        censusCalls: harness.census.calls.length,
      });
      return answer();
    },
  };
}

function start(
  harness: EngineHarness,
  overrides: Partial<MigrationEngineDeps>,
): Promise<EngineResult> {
  return startMigration(harness.makeDeps(overrides), {
    destination: harness.destinationRoot,
    acceptedSessionImpactDigest: null,
    reviewImpact: false,
  });
}

function resume(
  harness: EngineHarness,
  accepted: Sha256Digest | null,
  overrides: Partial<MigrationEngineDeps>,
): Promise<EngineResult> {
  return resumeMigration(harness.makeDeps(overrides), {
    acceptedSessionImpactDigest: accepted,
    reviewImpact: false,
  });
}

const IMPACT = [freshContextImpact("s1")];
const CHANGED = [freshContextImpact("s1"), nativeFallbackImpact("s2")];

describe.skipIf(process.platform === "win32")(
  "a move handed to a worker outside the terminal",
  { timeout: 120_000 },
  () => {
    const scope = harnessScope();

    /** The foreground: plans, takes the accepted digest, and hands off while `planned`. */
    async function handedOff(harness: EngineHarness) {
      harness.maintenance.impacts = () => IMPACT;
      const digest = digestOf(IMPACT, harness);
      const moveTask = new FakeMoveTask(harness.services);
      const recorder = recordedHandoff(harness, moveTask, () =>
        Promise.resolve(HANDED_OFF),
      );
      const refused = assertStopped(await start(harness, { moveTask }));
      expect(refused.reason).toBe("acceptance-required");

      const result = await resume(harness, digest, {
        moveTask,
        handoffMove: recorder.handoffMove,
      });
      const [request] = recorder.requests;
      if (request === undefined) throw new Error("the move was not handed off");
      return { digest, moveTask, recorder, request, result };
    }

    describe("the foreground", () => {
      it("hands off while the move is still planned, carrying the accepted digest in the record", async () => {
        const h = await scope.create();

        const { digest, recorder, request, result } = await handedOff(h);

        const journal = readActiveJournal(h.bootstrapDir);
        expect(result).toEqual({
          kind: "done",
          journal,
          handoff: HANDED_OFF,
        });
        expect(journal.phase).toBe("planned");
        expect(recorder.requests).toEqual([
          {
            kind: "move",
            id: journal.id,
            revision: journal.revision,
            acceptedDigest: digest,
            plannedDigest: digest,
          },
        ]);
        expect(request.revision).toBe(journal.revision);
      });

      it("has changed nothing by then: no barrier, no crash-cover task, no ledger action, no stop", async () => {
        const h = await scope.create();

        const { moveTask, recorder } = await handedOff(h);

        expect(recorder.seen).toEqual([
          {
            phase: "planned",
            gate: "open",
            armed: [],
            stopCalls: 0,
            taskState: STATE_ENABLED,
            censusCalls: 0,
          },
        ]);
        expect([...moveTask.armed]).toEqual([]);
        expect(h.services.stopCalls).toBe(0);
        expect(h.services.starts).toEqual([]);
        expect(h.gate()).toEqual({ kind: "open", generation: null });
        expect(await readdir(h.destinationRoot)).toEqual([]);
      });

      it("hands off a move that needs no acceptance with no accepted digest", async () => {
        const h = await scope.create();
        const moveTask = new FakeMoveTask(h.services);
        const recorder = recordedHandoff(h, moveTask, () =>
          Promise.resolve(HANDED_OFF),
        );

        const result = await start(h, {
          moveTask,
          handoffMove: recorder.handoffMove,
        });

        const journal = readActiveJournal(h.bootstrapDir);
        expect(result).toEqual({ kind: "done", journal, handoff: HANDED_OFF });
        expect(recorder.requests).toEqual([
          {
            kind: "move",
            id: journal.id,
            revision: journal.revision,
            acceptedDigest: null,
            plannedDigest: digestOf([], h),
          },
        ]);
      });

      it("goes on here, and finishes, when the hand-off is not needed", async () => {
        const h = await scope.create();
        const moveTask = new FakeMoveTask(h.services);
        const recorder = recordedHandoff(h, moveTask, () =>
          Promise.resolve(null),
        );

        const journal = assertDone(
          await start(h, { moveTask, handoffMove: recorder.handoffMove }),
        );

        expect(recorder.requests).toHaveLength(1);
        await expectCompleted(h, journal, h.initial);
        expect(h.services.starts).toEqual([hostStartAt(h.destinationRoot)]);
      });

      it("asks for no hand-off at all when none is wired (any platform but Windows)", async () => {
        const h = await scope.create();

        const journal = assertDone(await start(h, {}));

        await expectCompleted(h, journal, h.initial);
      });

      it("stops before anything changes when the hand-off is refused, leaving only the planned journal", async () => {
        const h = await scope.create();
        const moveTask = new FakeMoveTask(h.services);
        const message =
          "Traycer could not continue this command outside the terminal. Nothing was stopped. Run the command again.";
        const recorder = recordedHandoff(h, moveTask, () =>
          Promise.reject(
            cliError({
              code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
              message,
              details: null,
              exitCode: 1,
            }),
          ),
        );

        const result = assertStopped(
          await start(h, { moveTask, handoffMove: recorder.handoffMove }),
        );

        const journal = readActiveJournal(h.bootstrapDir);
        expect(result.blockers).toEqual([
          { code: "move-handoff-refused", object: journal.id, message },
        ]);
        expect(journal.phase).toBe("planned");
        expect(result.journal).toEqual(journal);
        expect([...moveTask.armed]).toEqual([]);
        expect(h.services.stopCalls).toBe(0);
        expect(h.census.calls).toEqual([]);
        expect(h.gate()).toEqual({ kind: "open", generation: null });
        expect(await h.readTaskState()).toBe(STATE_ENABLED);
        expect(await readdir(h.destinationRoot)).toEqual([]);
      });
    });

    describe("a worker that died before it advanced", () => {
      it("leaves only a planned journal, which blocks no start and which the next move refuses, naming how to discard it", async () => {
        const h = await scope.create();
        const { request } = await handedOff(h);
        const planned = readActiveJournal(h.bootstrapDir);
        expect(planned.phase).toBe("planned");
        expect(planned.id).toBe(request.id);
        expect(h.gate()).toEqual({ kind: "open", generation: null });

        const next = assertStopped(await start(h, {}));

        expect(next.reason).toBe("blocked");
        expect(next.blockers).toEqual([
          {
            code: "migration-active",
            object: planned.id,
            message:
              "An earlier move is still planned. Run `traycer data recover --rollback` to discard it.",
          },
        ]);
        expect(readActiveJournal(h.bootstrapDir)).toEqual(planned);
      });

      it("does not say that for a move that is further along", async () => {
        const h = await scope.create();
        const crash = crashAtCheckpoint({
          target: "after-journal:copying",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(h, start(h, { checkpoint: crash.checkpoint }), crash);

        const next = assertStopped(await start(h, {}));

        expect(next.blockers[0]).toMatchObject({
          code: "migration-active",
          message:
            "A Traycer data migration is already in progress. Run `traycer data recover`.",
        });
      });
    });

    describe("the worker", () => {
      it("re-runs the planned checks, arms the crash-cover task and only then stops Traycer, and finishes the move", async () => {
        const h = await scope.create();
        const { digest, request } = await handedOff(h);
        const order: string[] = [];
        class OrderedMoveTask extends FakeMoveTask {
          override arm(lock: MigrationCoordinatorLock, id: MigrationId) {
            order.push(`arm:${readActiveJournal(h.bootstrapDir).phase}`);
            return super.arm(lock, id);
          }
        }
        const moveTask = new OrderedMoveTask(h.services);
        h.services.onStopRunningHosts = () => {
          order.push("stop");
        };

        const result = await resumeHandedOffMigration(
          h.makeDeps({ moveTask }),
          request,
        );

        const journal = assertDone(result);
        expect(order).toEqual(["arm:planned", "stop"]);
        expect(journal.phase).toBe("complete");
        expect(journal.acceptedSessionImpactDigest).toBe(digest);
        await expectCompleted(h, journal, h.initial);
        expect(h.maintenance.calls.map((call) => call.operation)).toContain(
          "inventory",
        );
        expect([...moveTask.armed]).toEqual([]);
        expect(moveTask.removals).toEqual([
          { id: journal.id, startsBefore: 1 },
        ]);
        expect(h.services.starts).toEqual([hostStartAt(h.destinationRoot)]);
      });

      it("refuses with the changed-sessions reason when the impact changed since it was accepted, and changes nothing", async () => {
        const h = await scope.create();
        const { digest, request } = await handedOff(h);
        h.maintenance.impacts = () => CHANGED;
        const moveTask = new FakeMoveTask(h.services);

        const result = assertStopped(
          await resumeHandedOffMigration(h.makeDeps({ moveTask }), request),
        );

        const changed = digestOf(CHANGED, h);
        expect(changed).not.toBe(digest);
        expect(result.reason).toBe("session-impact-changed");
        expect(result.blockers[0]).toEqual({
          code: "session-impact-changed",
          object: changed,
          message:
            "The sessions affected by the move changed. Run the move again to review them.",
        });
        const journal = readActiveJournal(h.bootstrapDir);
        expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual({
          code: "session-impact-changed",
          message:
            "The sessions affected by the move changed. Run the move again to review them.",
          digest: changed,
        });
        expect(moveTask.armed.size).toBe(0);
        expect(h.services.stopCalls).toBe(0);
        expect(h.services.starts).toEqual([]);
        expect(h.census.calls).toEqual([]);
        expect(journal.rollbackFromPhase).toBeNull();
        await expectRolledBack(h, journal, h.initial);
      });

      it.each([
        {
          why: "a different journal",
          change: (request: MoveRequest): MoveRequest => ({
            ...request,
            id: "m-00000000-0000-4000-8000-0000000000aa",
          }),
        },
        {
          why: "a journal that moved on since the hand-off",
          change: (request: MoveRequest): MoveRequest => ({
            ...request,
            revision: request.revision + 1,
          }),
        },
      ])(
        "refuses a request for $why without touching the move",
        async ({ change }) => {
          const h = await scope.create();
          const { request } = await handedOff(h);
          const before = readActiveJournal(h.bootstrapDir);
          const moveTask = new FakeMoveTask(h.services);

          const result = assertStopped(
            await resumeHandedOffMigration(
              h.makeDeps({ moveTask }),
              change(request),
            ),
          );

          expect(result.reason).toBe("conflict");
          expect(result.blockers).toEqual([
            {
              code: "move-changed",
              object: change(request).id,
              message:
                "The move changed before it could start. Run `traycer data status`.",
            },
          ]);
          expect(readActiveJournal(h.bootstrapDir)).toEqual(before);
          expect(moveTask.armed.size).toBe(0);
          expect(h.services.stopCalls).toBe(0);
        },
      );

      it("refuses a request for a move that is no longer at the start", async () => {
        const h = await scope.create();
        const { request } = await handedOff(h);
        const crash = crashAtCheckpoint({
          target: "after-journal:copying",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(
          h,
          resume(h, digestOf(IMPACT, h), { checkpoint: crash.checkpoint }),
          crash,
        );
        const journal = readActiveJournal(h.bootstrapDir);
        expect(journal.phase).toBe("copying");

        const result = assertStopped(
          await resumeHandedOffMigration(h.makeDeps({}), {
            ...request,
            id: journal.id,
            revision: journal.revision,
          }),
        );

        expect(result.blockers[0]?.code).toBe("move-changed");
        expect(readActiveJournal(h.bootstrapDir)).toEqual(journal);
      });

      it("records a refusal in the planned checks and discards the plan, having stopped nothing", async () => {
        const h = await scope.create();
        const { request } = await handedOff(h);
        h.maintenance.blockers = {
          inventory: [
            { code: "busy-source", storeKey: "host/db", message: "busy" },
          ],
        };
        const moveTask = new FakeMoveTask(h.services);

        const result = assertStopped(
          await resumeHandedOffMigration(h.makeDeps({ moveTask }), request),
        );

        const journal = readActiveJournal(h.bootstrapDir);
        expect(result.blockers[0]?.code).toBe("busy-source");
        expect(readMoveReason(h.bootstrapDir, journal.id)?.code).toBe(
          "busy-source",
        );
        expect(moveTask.armed.size).toBe(0);
        expect(h.services.stopCalls).toBe(0);
        await expectRolledBack(h, journal, h.initial);
      });

      it("rolls back, and starts Traycer from the old folder, when it refuses after the advance", async () => {
        const h = await scope.create();
        const { request } = await handedOff(h);
        h.census.result = {
          kind: "users",
          users: [{ pid: 555, name: "zsh", evidence: "cwd" }],
        };
        const moveTask = new FakeMoveTask(h.services);

        const result = assertStopped(
          await resumeHandedOffMigration(h.makeDeps({ moveTask }), request),
        );

        await expectLandedOnSource(h, result, "quiescing", {
          code: "process-using-data-folder",
          digest: null,
        });
        expect([...moveTask.armed]).toEqual([]);
      });

      it("leaves the per-move boot task to roll the move back when the worker died after the advance", async () => {
        const h = await scope.create();
        const { request } = await handedOff(h);
        const moveTask = new FakeMoveTask(h.services);
        const crash = crashAtCheckpoint({
          target: "after-journal:quiescing",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(
          h,
          resumeHandedOffMigration(
            h.makeDeps({ moveTask, checkpoint: crash.checkpoint }),
            request,
          ),
          crash,
        );
        const dead = readActiveJournal(h.bootstrapDir);
        expect(dead.phase).toBe("quiescing");
        expect([...moveTask.armed]).toEqual([dead.id]);
        expect(h.services.starts).toEqual([]);

        const result = assertDone(
          await recoverAutomatic(h.makeDeps({ moveTask }), dead.id),
        );

        expect(result.phase).toBe("rolled-back");
        expect(result.rollbackFromPhase).toBe("quiescing");
        await expectRolledBack(h, result, h.initial);
        expect(h.services.starts).toEqual([hostStartAt(h.sourceRoot)]);
        expect([...moveTask.armed]).toEqual([]);
      });
    });

    describe("arming a move clears every earlier reason, its own included", () => {
      it("a hand-off reason left on the planned move is gone once it is armed, so an interrupted run records its own", async () => {
        const h = await scope.create();
        const { request } = await handedOff(h);
        await recordMoveReason(
          h.bootstrapDir,
          request.id,
          engineBlocker(
            "move-handoff-refused",
            request.id,
            "The move changed before it could start. Run `traycer data status`.",
          ),
        );
        expect(readMoveReason(h.bootstrapDir, request.id)?.code).toBe(
          "move-handoff-refused",
        );
        const moveTask = new FakeMoveTask(h.services);
        const crash = crashAtCheckpoint({
          target: "after-journal:quiescing",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(
          h,
          resumeHandedOffMigration(
            h.makeDeps({ moveTask, checkpoint: crash.checkpoint }),
            request,
          ),
          crash,
        );

        // Armed: the stale reason is gone before anything else happens.
        expect(readMoveReason(h.bootstrapDir, request.id)).toBeNull();

        const result = assertDone(
          await recoverAutomatic(h.makeDeps({ moveTask }), request.id),
        );

        expect(result.phase).toBe("rolled-back");
        expect(readMoveReason(h.bootstrapDir, request.id)).toEqual({
          code: expect.any(String),
          message: "The move was interrupted.",
          digest: null,
        });
      });
    });

    describe("a move that resumes already holding the barrier at quiescing", () => {
      async function atQuiescing(harness: EngineHarness) {
        const crash = crashAtCheckpoint({
          target: "after-journal:quiescing",
          occurrence: 1,
          normalize: harness.normalizeCheckpoint,
        });
        await expectCrash(
          harness,
          start(harness, { checkpoint: crash.checkpoint }),
          crash,
        );
        const journal = readActiveJournal(harness.bootstrapDir);
        expect(journal.phase).toBe("quiescing");
        return journal;
      }

      it("hands off before applying its ledger or stopping anything", async () => {
        const h = await scope.create();
        const journal = await atQuiescing(h);
        const moveTask = new FakeMoveTask(h.services);
        const recorder = recordedHandoff(h, moveTask, () =>
          Promise.resolve(HANDED_OFF),
        );

        const result = await resume(h, null, {
          moveTask,
          handoffMove: recorder.handoffMove,
        });

        expect(result).toEqual({
          kind: "done",
          journal: readActiveJournal(h.bootstrapDir),
          handoff: HANDED_OFF,
        });
        expect(recorder.requests).toEqual([
          {
            kind: "move",
            id: journal.id,
            revision: journal.revision,
            acceptedDigest: journal.acceptedSessionImpactDigest,
            plannedDigest: journal.sessionImpactDigest,
          },
        ]);
        expect(recorder.seen).toMatchObject([
          { phase: "quiescing", taskState: STATE_ENABLED, stopCalls: 0 },
        ]);
        expect(h.services.stopCalls).toBe(0);
      });

      it("keeps a refusal through hand-off, then clears it before a resumed worker can be interrupted", async () => {
        const h = await scope.create();
        const journal = await atQuiescing(h);
        await recordMoveReason(
          h.bootstrapDir,
          journal.id,
          engineBlocker(
            "move-handoff-refused",
            journal.id,
            "earlier worker could not start",
          ),
        );
        const moveTask = new FakeMoveTask(h.services);
        const recorder = recordedHandoff(h, moveTask, () =>
          Promise.resolve(HANDED_OFF),
        );
        await resume(h, null, { moveTask, handoffMove: recorder.handoffMove });
        expect(readMoveReason(h.bootstrapDir, journal.id)?.message).toBe(
          "earlier worker could not start",
        );
        const [request] = recorder.requests;
        if (request === undefined) throw new Error("not handed off");
        const crash = crashAtCheckpoint({
          target: "after-journal:copying",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(
          h,
          resumeHandedOffMigration(
            h.makeDeps({ moveTask, checkpoint: crash.checkpoint }),
            request,
          ),
          crash,
        );
        expect(readMoveReason(h.bootstrapDir, journal.id)).toBeNull();
        const recovered = assertDone(
          await recoverAutomatic(h.makeDeps({ moveTask }), journal.id),
        );
        expect(recovered.phase).toBe("rolled-back");
        expect(readMoveReason(h.bootstrapDir, journal.id)?.message).toBe(
          "The move was interrupted.",
        );
      });

      it("goes on here when the hand-off is not needed", async () => {
        const h = await scope.create();
        await atQuiescing(h);
        const moveTask = new FakeMoveTask(h.services);
        const recorder = recordedHandoff(h, moveTask, () =>
          Promise.resolve(null),
        );

        const journal = assertDone(
          await resume(h, null, {
            moveTask,
            handoffMove: recorder.handoffMove,
          }),
        );

        expect(recorder.requests).toHaveLength(1);
        expect(journal.phase).toBe("complete");
      });

      it("is finished by the worker that takes it over, which does not hand it off again", async () => {
        const h = await scope.create();
        const journal = await atQuiescing(h);
        const moveTask = new FakeMoveTask(h.services);
        const recorder = recordedHandoff(h, moveTask, () =>
          Promise.resolve(HANDED_OFF),
        );
        const handed = await resume(h, null, {
          moveTask,
          handoffMove: recorder.handoffMove,
        });
        expect(handed.kind).toBe("done");
        const [request] = recorder.requests;
        if (request === undefined) throw new Error("not handed off");

        const finished = assertDone(
          await resumeHandedOffMigration(
            h.makeDeps({ moveTask, handoffMove: () => Promise.resolve(null) }),
            request,
          ),
        );

        expect(finished.id).toBe(journal.id);
        expect(finished.phase).toBe("complete");
        await expectCompleted(h, finished, h.initial);
      });
    });
  },
);
