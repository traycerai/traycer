import { chmod, mkdir, rename, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  sessionImpactDigest,
  sha256DigestSchema,
  type MigrationId,
  type MigrationJournal,
  type SessionImpact,
  type Sha256Digest,
} from "@traycer/protocol/config/data-migration-contracts";
import type { MigrationCoordinatorLock } from "@traycer/protocol/config/data-migration-admission";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import type { MigrationEngineDeps } from "../../engine/engine-deps";
import { stopWith, UnexpectedDataAbort } from "../../engine/engine-types";
import { startMigration } from "../../engine/migration-engine";
import { readMoveReason } from "../../engine/move-reason";
import { setWindowsTaskActionDepsForTests } from "../../external-actions/windows-task-actions";
import { windowsMoveTask } from "../../external-actions/windows-move-task";
import {
  assertStopped,
  expectCompleted,
  expectRolledBack,
  factTree,
  FakeMoveTask,
  FakeProcessProbe,
  freshContextImpact,
  harnessScope,
  hostStartAt,
  ownedWindowsMigrationTask,
  pathExists,
  readActiveJournal,
  sampleJournal,
  snapshotIfPresent,
  type EngineHarness,
} from "../../engine/__tests__/engine-fixtures";
import {
  DATA_ROOT_AVAILABILITY,
  type DataRootAvailability,
} from "../data-availability";
import type {
  DataCommandDeps,
  DataCommandIo,
  DataCommandOutcome,
} from "../data-command-types";
import { dataMigrate, discardPlan } from "../data-migrate";
import { dataRecover } from "../data-recover";
import { nextStepLines } from "../data-report";

const ENABLED: DataRootAvailability = {
  win32: { init: true, migrate: true },
  posix: { init: true, migrate: true },
};

class ScriptedIo implements DataCommandIo {
  readonly json = false;
  readonly notes: string[] = [];
  readonly questions: string[] = [];
  constructor(
    readonly interactive: boolean,
    private readonly answers: boolean[],
  ) {}
  note(text: string): void {
    this.notes.push(text);
  }
  progress(): void {
    return undefined;
  }
  confirm(question: string): Promise<boolean> {
    this.questions.push(question);
    return Promise.resolve(this.answers.shift() ?? false);
  }
}

function depsFor(
  harness: EngineHarness,
  availability: DataRootAvailability,
  io: ScriptedIo,
): DataCommandDeps {
  return {
    homeDir: harness.home,
    platform: "posix",
    env: {},
    availability,
    probe: new FakeProcessProbe(),
    engine: () => harness.makeDeps({}),
    signal: new AbortController().signal,
    io,
  };
}

function nativeHold(sessionId: string): SessionImpact {
  return {
    ...freshContextImpact(sessionId),
    route: { primary: "native-resume", onFailure: "hold" },
  };
}

function errorOf(
  outcome: DataCommandOutcome,
): Extract<DataCommandOutcome, { status: "error" }> {
  if (outcome.status !== "error")
    throw new Error(
      `expected an error outcome, got ok: ${outcome.text.join(" | ")}`,
    );
  return outcome;
}

function okOf(
  outcome: DataCommandOutcome,
): Extract<DataCommandOutcome, { status: "ok" }> {
  if (outcome.status !== "ok")
    throw new Error(`expected ok, got ${outcome.code}: ${outcome.message}`);
  return outcome;
}

function digestOf(
  outcome: Extract<DataCommandOutcome, { status: "error" }>,
): Sha256Digest {
  return sha256DigestSchema.parse(outcome.details?.digest);
}

const START = { dryRun: false, acceptSessionImpact: null };
const PARTICIPANT_PID = 424242;
const CANCELLED = {
  code: "cancelled",
  object: null,
  message: "The move was cancelled.",
};

describe.skipIf(process.platform === "win32")(
  "traycer data migrate",
  { timeout: 180_000 },
  () => {
    const scope = harnessScope();

    it("is unavailable under the production availability: no destination and no journal", async () => {
      const harness = await scope.create();
      const outcome = errorOf(
        await dataMigrate(
          depsFor(harness, DATA_ROOT_AVAILABILITY, new ScriptedIo(false, [])),
          { ...START, to: harness.destinationRoot, yes: true },
        ),
      );
      expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_OPERATION_UNAVAILABLE);
      expect(await pathExists(harness.destinationRoot)).toBe(false);
      expect(await pathExists(harness.bootstrapDir)).toBe(false);
    });

    it("--dry-run writes nothing even when the migration is enabled", async () => {
      const harness = await scope.create();
      const before = [
        await snapshotIfPresent(harness.home),
        await snapshotIfPresent(harness.destinationParent),
      ];
      const outcome = okOf(
        await dataMigrate(
          depsFor(harness, ENABLED, new ScriptedIo(false, [])),
          {
            to: harness.destinationRoot,
            dryRun: true,
            yes: false,
            acceptSessionImpact: null,
          },
        ),
      );
      expect(outcome.data.available).toBe(true);
      expect(outcome.text.join("\n")).toContain("This dry run changed nothing");
      expect([
        await snapshotIfPresent(harness.home),
        await snapshotIfPresent(harness.destinationParent),
      ]).toEqual(before);
      expect(await pathExists(harness.bootstrapDir)).toBe(false);
      expect(await pathExists(harness.destinationRoot)).toBe(false);
    });

    it("on a machine with no data folder, refuses with source-absent and describes no move", async () => {
      const harness = await scope.create();
      await rm(harness.sourceRoot, { recursive: true, force: true });

      for (const dryRun of [true, false]) {
        const outcome = errorOf(
          await dataMigrate(
            depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            { ...START, to: harness.destinationRoot, dryRun, yes: true },
          ),
        );
        expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED);
        const text = outcome.text.join("\n");
        expect(text).toContain("[source-absent]");
        expect(text).not.toMatch(/Moves:|Space:|backup/u);
      }
      expect(await pathExists(harness.destinationRoot)).toBe(false);
    });

    describe("impact acceptance", () => {
      it("non-interactive --yes with an impact needing acceptance reports the digest and rolls the plan back; the digest then completes", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [freshContextImpact("s1")];
        const sourceBefore = await factTree(harness.sourceRoot);

        const stopped = errorOf(
          await dataMigrate(
            depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            { ...START, to: harness.destinationRoot, yes: true },
          ),
        );

        expect(stopped.code).toBe(CLI_ERROR_CODES.DATA_ACCEPTANCE_REQUIRED);
        const digest = digestOf(stopped);
        expect(stopped.message).toContain(digest);
        expect(stopped.details?.phase).toBe("rolled-back");
        const text = stopped.text.join("\n");
        expect(text).toContain("rolled back");
        expect(text).toContain(
          `The destination folder ${harness.destinationRoot} is no longer there.`,
        );
        expect(text).toContain("Its record stays in ~/.traycer-bootstrap");
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
        expect(harness.gate()).toEqual({ kind: "open", generation: null });
        expect(await factTree(harness.sourceRoot)).toEqual(sourceBefore);

        const done = okOf(
          await dataMigrate(
            depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            {
              ...START,
              to: harness.destinationRoot,
              yes: true,
              acceptSessionImpact: digest,
            },
          ),
        );
        expect(done.data.phase).toBe("complete");
        await expectCompleted(
          harness,
          readActiveJournal(harness.bootstrapDir),
          harness.initial,
        );
      });

      it("an interactive review stops even an all-native impact, shows it, and completes after confirm", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [nativeHold("s2")];
        const io = new ScriptedIo(true, [true, true]);

        const done = okOf(
          await dataMigrate(depsFor(harness, ENABLED, io), {
            ...START,
            to: harness.destinationRoot,
            yes: false,
          }),
        );

        expect(done.data.phase).toBe("complete");
        expect(io.questions).toEqual(["Start the move?", "Continue the move?"]);
        expect(io.notes.join("\n")).toContain(
          "Sessions whose working folder or provider files move: 1",
        );
        await expectCompleted(
          harness,
          readActiveJournal(harness.bootstrapDir),
          harness.initial,
        );
      });

      it("declining at the impact review discards the plan and changes nothing", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [nativeHold("s2")];
        const io = new ScriptedIo(true, [true, false]);
        const sourceBefore = await factTree(harness.sourceRoot);

        const outcome = errorOf(
          await dataMigrate(depsFor(harness, ENABLED, io), {
            ...START,
            to: harness.destinationRoot,
            yes: false,
          }),
        );

        expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_ACCEPTANCE_REQUIRED);
        expect(outcome.message).toBe("the move was not continued");
        expect(io.notes.join("\n")).toContain(
          "Sessions whose working folder or provider files move: 1",
        );
        expect(outcome.text.join("\n")).toContain("rolled back");
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
        expect(harness.gate()).toEqual({ kind: "open", generation: null });
        expect(await factTree(harness.sourceRoot)).toEqual(sourceBefore);
        expect(await harness.readTaskState()).toBe("enabled\n");
      });

      it("keeps a pre-existing private empty destination after declining review and describes that outcome", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [nativeHold("s2")];
        await mkdir(harness.destinationRoot, { mode: 0o700 });
        const io = new ScriptedIo(true, [true, false]);

        const outcome = errorOf(
          await dataMigrate(depsFor(harness, ENABLED, io), {
            ...START,
            to: harness.destinationRoot,
            yes: false,
          }),
        );

        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
        expect
          .soft(outcome.text.join("\n"))
          .toContain(
            `The destination folder ${harness.destinationRoot} was kept.`,
          );
        expect(await pathExists(harness.destinationRoot)).toBe(true);
      });

      it("declining the first prompt changes nothing: no journal, no destination", async () => {
        const harness = await scope.create();
        const io = new ScriptedIo(true, [false]);
        const outcome = errorOf(
          await dataMigrate(depsFor(harness, ENABLED, io), {
            ...START,
            to: harness.destinationRoot,
            yes: false,
          }),
        );
        expect(outcome.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
        expect(io.questions).toEqual(["Start the move?"]);
        expect(await pathExists(harness.bootstrapDir)).toBe(false);
        expect(await pathExists(harness.destinationRoot)).toBe(false);
      });

      it("--yes on an interactive terminal never prompts, even for an all-native impact", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [nativeHold("s2")];
        const io = new ScriptedIo(true, []);
        const done = okOf(
          await dataMigrate(depsFor(harness, ENABLED, io), {
            ...START,
            to: harness.destinationRoot,
            yes: true,
          }),
        );
        expect(done.data.phase).toBe("complete");
        expect(io.questions).toEqual([]);
      });

      it("--yes on an interactive terminal does not prompt for an impact needing acceptance either", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [freshContextImpact("s1")];
        const io = new ScriptedIo(true, []);
        const outcome = errorOf(
          await dataMigrate(depsFor(harness, ENABLED, io), {
            ...START,
            to: harness.destinationRoot,
            yes: true,
          }),
        );
        expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_ACCEPTANCE_REQUIRED);
        expect(io.questions).toEqual([]);
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
      });

      it("refuses without --yes when there is no prompt", async () => {
        const harness = await scope.create();
        const outcome = errorOf(
          await dataMigrate(
            depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            { ...START, to: harness.destinationRoot, yes: false },
          ),
        );
        expect(outcome.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
        expect(await pathExists(harness.bootstrapDir)).toBe(false);
        expect(await pathExists(harness.destinationRoot)).toBe(false);
      });
    });

    describe("a move that stops after Traycer did", () => {
      const SESSIONS_CHANGED =
        "The sessions affected by the move changed while Traycer was stopping.";

      it("asks nothing again, reports the changed sessions and says to run the move again", async () => {
        const harness = await scope.create();
        const quiesced = [nativeHold("s2"), nativeHold("s3")];
        harness.maintenance.impacts = ({ phase }) =>
          phase === "planned" ? [nativeHold("s2")] : quiesced;
        const io = new ScriptedIo(true, [true, true]);

        const outcome = errorOf(
          await dataMigrate(depsFor(harness, ENABLED, io), {
            ...START,
            to: harness.destinationRoot,
            yes: false,
          }),
        );

        const journal = readActiveJournal(harness.bootstrapDir);
        const digest = sessionImpactDigest({
          version: 1,
          sourceRoot: harness.sourceRoot,
          destinationRoot: harness.destinationRoot,
          sessions: quiesced,
        });
        expect(io.questions).toEqual(["Start the move?", "Continue the move?"]);
        expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED);
        expect(outcome.message).toBe(
          `The move was undone. Traycer is running from ${harness.sourceRoot}.`,
        );
        expect(outcome.details).toEqual({
          reason: "session-impact-changed",
          migrationId: journal.id,
          phase: "rolled-back",
          blockers: [
            {
              code: "session-impact-changed",
              object: digest,
              message: SESSIONS_CHANGED,
            },
          ],
        });
        // Nothing was copied, so no cleanup is offered.
        expect(outcome.text).toEqual([
          "Stopped:",
          `  - ${SESSIONS_CHANGED} (${digest}) [session-impact-changed]`,
          "Run the move again when you're ready.",
        ]);
        await expectRolledBack(harness, journal, harness.initial);
        expect(harness.services.starts).toEqual([
          hostStartAt(harness.sourceRoot),
        ]);
      });

      it("after copying, names the old folder and what the next move needs", async () => {
        const harness = await scope.create();
        harness.maintenance.blockers = {
          "repair-copy": [
            {
              code: "busy-source",
              storeKey: "host/db",
              message: "a store is busy",
            },
          ],
        };

        const outcome = errorOf(
          await dataMigrate(
            depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            { ...START, to: harness.destinationRoot, yes: true },
          ),
        );

        const journal = readActiveJournal(harness.bootstrapDir);
        expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED);
        expect(outcome.message).toBe(
          `The move was undone. Traycer is running from ${harness.sourceRoot}.`,
        );
        expect(outcome.details).toMatchObject({
          reason: "blocked",
          phase: "rolled-back",
        });
        expect(outcome.text).toEqual([
          "Stopped:",
          "  - a store is busy (host/db) [busy-source]",
          "Choose an empty folder for the next move, or clean up the unused copy first.",
          "Next:",
          `  traycer data cleanup ${journal.id}   delete the unused copy in ${harness.destinationRoot} (your data stays in ${harness.sourceRoot})`,
        ]);
        expect(harness.services.starts).toEqual([
          hostStartAt(harness.sourceRoot),
        ]);
      });

      it("names only the data folder when the undone move leaves the host parked", async () => {
        const harness = await scope.create();
        harness.services.confirmsRunning = false;
        harness.maintenance.blockers = {
          "repair-copy": [
            {
              code: "busy-source",
              storeKey: "host/db",
              message: "a store is busy",
            },
          ],
        };

        const outcome = errorOf(
          await dataMigrate(
            depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            { ...START, to: harness.destinationRoot, yes: true },
          ),
        );

        expect(outcome.message).toBe(
          `The move was undone. Traycer's data is in ${harness.sourceRoot}.`,
        );
        expect(outcome.details).toMatchObject({
          phase: "rolled-back",
          blockers: [{ code: "busy-source" }],
        });
      });

      it.each(["host-start-failed", "pointer-conflict"])(
        "reports the undone move and the refused start after a rollback (%s)",
        async (code) => {
          const harness = await scope.create();
          harness.maintenance.blockers = {
            "repair-copy": [
              {
                code: "busy-source",
                storeKey: "host/db",
                message: "a store is busy",
              },
            ],
          };
          harness.services.startHosts = () =>
            Promise.resolve([
              { code, object: null, message: "the host did not start" },
            ]);

          const outcome = errorOf(
            await dataMigrate(
              depsFor(harness, ENABLED, new ScriptedIo(false, [])),
              { ...START, to: harness.destinationRoot, yes: true },
            ),
          );

          expect(outcome.message).toBe(
            `The move was undone. Traycer's data is in ${harness.sourceRoot}.`,
          );
          expect(outcome.details).toMatchObject({
            phase: "rolled-back",
            blockers: [{ code: "busy-source" }, { code }],
          });
        },
      );

      describe.each([
        {
          interrupt: "Ctrl+C",
          reason: undefined,
          blocker: CANCELLED,
        },
        {
          interrupt: "a fatal abort",
          reason: new UnexpectedDataAbort(
            Object.assign(new Error("lost"), { code: "EIO" }),
          ),
          blocker: {
            code: "move-failed",
            object: null,
            message: "The move hit an unexpected error (EIO) and was stopped.",
          },
        },
      ])("$interrupt", ({ reason, blocker }) => {
        it.each<{
          readonly when: string;
          readonly arrange: (
            harness: EngineHarness,
            abort: () => void,
          ) => Promise<Partial<MigrationEngineDeps>>;
        }>([
          {
            when: "between two phases",
            arrange: (_harness, abort) =>
              Promise.resolve({
                checkpoint: (point) => {
                  if (point === "after-journal:repairing") abort();
                  return Promise.resolve();
                },
              }),
          },
          {
            when: "while waiting for participants to quit",
            arrange: async (harness, abort) => {
              harness.probe.alive.add(PARTICIPANT_PID);
              await harness.writeAdmissionEntry({
                pid: PARTICIPANT_PID,
                dataMigrationProtocol: 1,
              });
              return {
                drain: { waitMs: 60_000, pollMs: 1 },
                progress: (event) => {
                  if (event.kind === "waiting-for-participants") abort();
                },
              };
            },
          },
          {
            when: "during the process census",
            arrange: (_harness, abort) =>
              Promise.resolve({
                census: {
                  // A cancelled census cannot rule anything out.
                  census: () => {
                    abort();
                    return Promise.resolve({
                      kind: "unprovable",
                      reason: "the census was cancelled",
                    });
                  },
                },
              }),
          },
        ])("$when undoes the move and keeps why", async ({ arrange }) => {
          const harness = await scope.create();
          const controller = new AbortController();
          const overrides = await arrange(harness, () => {
            controller.abort(reason);
          });
          const deps: DataCommandDeps = {
            ...depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            engine: () =>
              harness.makeDeps({ ...overrides, signal: controller.signal }),
          };

          const outcome = errorOf(
            await dataMigrate(deps, {
              ...START,
              to: harness.destinationRoot,
              yes: true,
            }),
          );

          const journal = readActiveJournal(harness.bootstrapDir);
          expect(outcome.message).toBe(
            `The move was undone. Traycer is running from ${harness.sourceRoot}.`,
          );
          expect(outcome.details).toEqual({
            reason: "failed",
            migrationId: journal.id,
            phase: "rolled-back",
            blockers: [blocker],
          });
          expect(outcome.text.slice(0, 2)).toEqual([
            "Stopped:",
            `  - ${blocker.message} [${blocker.code}]`,
          ]);
          expect(readMoveReason(harness.bootstrapDir, journal.id)).toEqual({
            code: blocker.code,
            message: blocker.message,
            digest: null,
          });
          await expectRolledBack(harness, journal, harness.initial);
          expect(harness.services.starts).toEqual([
            hostStartAt(harness.sourceRoot),
          ]);
        });
      });

      it("a cancel before Traycer stopped discards the plan and says it was cancelled", async () => {
        const harness = await scope.create();
        const controller = new AbortController();
        const deps: DataCommandDeps = {
          ...depsFor(harness, ENABLED, new ScriptedIo(false, [])),
          engine: () =>
            harness.makeDeps({
              signal: controller.signal,
              checkpoint: (point) => {
                if (point === "after-journal:planned") controller.abort();
                return Promise.resolve();
              },
            }),
        };

        const outcome = errorOf(
          await dataMigrate(deps, {
            ...START,
            to: harness.destinationRoot,
            yes: true,
          }),
        );

        expect(outcome.message).toBe("The move was cancelled.");
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
        expect(harness.services.stopCalls).toBe(0);
      });

      const PRIVATE_PATH = "/Users/someone/private-project/secret.txt";

      it.each([
        {
          failure: "a system error",
          error: Object.assign(
            new Error(`ENOSPC: no space left on device, write ${PRIVATE_PATH}`),
            { code: "ENOSPC" },
          ),
          label: "ENOSPC",
        },
        {
          failure: "a named error",
          error: Object.assign(new Error(`lost ${PRIVATE_PATH}`), {
            name: "StoreVanished",
          }),
          label: "StoreVanished",
        },
      ])(
        "reports $failure as $label without its message, on screen and in the kept reason",
        async ({ error, label }) => {
          const harness = await scope.create();
          const deps: DataCommandDeps = {
            ...depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            engine: () =>
              harness.makeDeps({
                checkpoint: (point) =>
                  point === "after-journal:ready"
                    ? Promise.reject(error)
                    : Promise.resolve(),
              }),
          };

          const outcome = errorOf(
            await dataMigrate(deps, {
              ...START,
              to: harness.destinationRoot,
              yes: true,
            }),
          );

          const journal = readActiveJournal(harness.bootstrapDir);
          const reason = readMoveReason(harness.bootstrapDir, journal.id);
          const message = `The move hit an unexpected error (${label}) and was stopped.`;
          expect(outcome.details).toEqual({
            reason: "failed",
            migrationId: journal.id,
            phase: "rolled-back",
            blockers: [{ code: "move-failed", object: null, message }],
          });
          expect(reason).toEqual({
            code: "move-failed",
            message,
            digest: null,
          });
          expect(outcome.text[1]).toBe(`  - ${message} [move-failed]`);
          expect(JSON.stringify([outcome, reason])).not.toContain(PRIVATE_PATH);
        },
      );

      it("gives the remedy when this CLI cannot arm the move, before Traycer stops", async () => {
        const harness = await scope.create();
        setWindowsTaskActionDepsForTests(ownedWindowsMigrationTask().deps);
        try {
          const deps: DataCommandDeps = {
            ...depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            engine: () => harness.makeDeps({ moveTask: windowsMoveTask }),
          };

          const outcome = errorOf(
            await dataMigrate(deps, {
              ...START,
              to: harness.destinationRoot,
              yes: true,
            }),
          );

          expect(outcome.text).toContain("Stopped:");
          expect(outcome.details).toMatchObject({
            blockers: [
              {
                code: "move-task-cli-unavailable",
                message: "Run the move again using the installed Traycer CLI.",
              },
            ],
          });
          expect(harness.services.stopCalls).toBe(0);
          expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
            "rolled-back",
          );
        } finally {
          setWindowsTaskActionDepsForTests(null);
        }
      });

      it.each([
        { refusal: "read", readable: false },
        { refusal: "deleted", readable: true },
      ])(
        "starts a new move past an earlier one whose task cannot be $refusal, and reports only the new move",
        async ({ readable }) => {
          const harness = await scope.create();
          harness.census.result = {
            kind: "users",
            users: [{ pid: 555, name: "zsh", evidence: "cwd" }],
          };
          errorOf(
            await dataMigrate(
              depsFor(harness, ENABLED, new ScriptedIo(false, [])),
              { ...START, to: harness.destinationRoot, yes: true },
            ),
          );
          const earlier = readActiveJournal(harness.bootstrapDir).id;
          harness.census.result = { kind: "clear" };
          const refused: string[] = [];
          const refuse = (): Promise<never> => {
            refused.push(earlier);
            return Promise.reject(new Error("the earlier task is refused"));
          };
          class StuckEarlierTask extends FakeMoveTask {
            override exists(id: MigrationId): Promise<boolean> {
              if (id !== earlier) return super.exists(id);
              return readable ? Promise.resolve(true) : refuse();
            }

            override remove(
              lock: MigrationCoordinatorLock,
              id: MigrationId,
            ): Promise<void> {
              return id === earlier ? refuse() : super.remove(lock, id);
            }
          }
          const moveTask = new StuckEarlierTask(harness.services);
          const destination = join(harness.destinationParent, "second");
          const deps: DataCommandDeps = {
            ...depsFor(harness, ENABLED, new ScriptedIo(false, [])),
            engine: () => harness.makeDeps({ moveTask }),
          };

          const outcome = okOf(
            await dataMigrate(deps, { ...START, to: destination, yes: true }),
          );

          const journal = readActiveJournal(harness.bootstrapDir);
          expect(refused).not.toEqual([]);
          expect(outcome.data).toEqual({
            migrationId: journal.id,
            phase: "complete",
            source: harness.sourceRoot,
            destination,
          });
          expect(outcome.text[0]).toBe(
            `Done. Traycer now uses ${destination}.`,
          );
          expect(JSON.stringify(outcome)).not.toContain(earlier);
          expect(moveTask.removals).toMatchObject([{ id: journal.id }]);
        },
      );

      it("when activation stays refused, says Traycer uses the new folder and offers only finishing", async () => {
        const harness = await scope.create();
        const deps: DataCommandDeps = {
          ...depsFor(harness, ENABLED, new ScriptedIo(false, [])),
          engine: () =>
            harness.makeDeps({
              checkpoint: async (point) => {
                if (point === "after-journal:activated")
                  await writeFile(harness.services.statePath, "replaced\n");
              },
            }),
        };

        const outcome = errorOf(
          await dataMigrate(deps, {
            ...START,
            to: harness.destinationRoot,
            yes: true,
          }),
        );

        const journal = readActiveJournal(harness.bootstrapDir);
        expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED);
        expect(outcome.message).toBe(
          "something changed outside Traycer; nothing was overwritten",
        );
        expect(outcome.details).toMatchObject({
          reason: "conflict",
          phase: "activated",
          blockers: [{ code: "external-conflict" }],
        });
        expect(outcome.text.slice(2)).toEqual([
          `Traycer uses ${harness.destinationRoot}.`,
          "Next:",
          "  traycer data recover              finish the move (it can no longer be undone)",
        ]);
        expect(journal.phase).toBe("activated");
        expect(harness.services.starts).toEqual([]);
      });
    });

    describe("a discarded plan whose leftovers cannot be removed", () => {
      class UndeletableMoveTask extends FakeMoveTask {
        override remove(): Promise<void> {
          return Promise.reject(
            stopWith("blocked", "move-task-delete-failed", null, "it stayed"),
          );
        }
      }
      const LEFTOVERS =
        "The planned move was discarded, but Traycer could not remove what it left in Windows:";
      const FINISH = "Run `traycer data recover` to finish the discard.";

      it("after the plan was not accepted, says so, where the destination stands and how to finish", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [freshContextImpact("s1")];
        const deps: DataCommandDeps = {
          ...depsFor(harness, ENABLED, new ScriptedIo(false, [])),
          engine: () =>
            harness.makeDeps({
              moveTask: new UndeletableMoveTask(harness.services),
            }),
        };

        const outcome = errorOf(
          await dataMigrate(deps, {
            ...START,
            to: harness.destinationRoot,
            yes: true,
          }),
        );

        expect(outcome.text.slice(-5)).toEqual([
          LEFTOVERS,
          "  - it stayed [move-task-delete-failed]",
          FINISH,
          `The destination folder ${harness.destinationRoot} is no longer there.`,
          "Its record stays in ~/.traycer-bootstrap.",
        ]);
        expect(outcome.text).not.toContain("Next:");
        expect(await pathExists(harness.destinationRoot)).toBe(false);
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
      });

      it("after an explicit rollback, says so and offers only finishing the discard", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [nativeHold("s2")];
        assertStopped(
          await startMigration(harness.makeDeps({}), {
            destination: harness.destinationRoot,
            acceptedSessionImpactDigest: null,
            reviewImpact: true,
          }),
        );
        const deps: DataCommandDeps = {
          ...depsFor(harness, ENABLED, new ScriptedIo(false, [])),
          engine: () =>
            harness.makeDeps({
              moveTask: new UndeletableMoveTask(harness.services),
            }),
        };

        const outcome = errorOf(
          await dataRecover(deps, {
            rollback: true,
            yes: true,
            restoreRecord: false,
            automatic: null,
            acceptSessionImpact: null,
          }),
        );

        expect(outcome.message).toBe(LEFTOVERS);
        expect(outcome.text).toEqual([
          "Stopped:",
          "  - it stayed [move-task-delete-failed]",
          FINISH,
        ]);
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
      });
    });

    describe("discardPlan", () => {
      async function planned(
        harness: EngineHarness,
      ): Promise<MigrationJournal> {
        harness.maintenance.impacts = () => [nativeHold("s2")];
        const stopped = assertStopped(
          await startMigration(harness.makeDeps({}), {
            destination: harness.destinationRoot,
            acceptedSessionImpactDigest: null,
            reviewImpact: true,
          }),
        );
        if (stopped.journal === null)
          throw new Error("the stop carries the planned journal");
        expect(stopped.journal.phase).toBe("planned");
        return stopped.journal;
      }

      function expectRecordLine(text: string): void {
        expect(text).toContain("Its record stays in ~/.traycer-bootstrap");
      }

      it("keeps a swapped-in destination when preparation returns the replaced root", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => [nativeHold("s2")];
        const baseDeps = harness.makeDeps({});
        const deps = harness.makeDeps({
          destination: {
            ...baseDeps.destination,
            prepare: async (input) => {
              const prepared = await baseDeps.destination.prepare(input);
              await rename(
                harness.destinationRoot,
                `${harness.destinationRoot}-old`,
              );
              await mkdir(harness.destinationRoot, { mode: 0o700 });
              return prepared;
            },
          },
        });

        const stopped = assertStopped(
          await startMigration(deps, {
            destination: harness.destinationRoot,
            acceptedSessionImpactDigest: null,
            reviewImpact: true,
          }),
        );
        if (stopped.journal !== null)
          await discardPlan(harness.makeDeps({}), stopped.journal);

        expect(await pathExists(harness.destinationRoot)).toBe(true);
        expect(await pathExists(`${harness.destinationRoot}-old`)).toBe(true);
        expect(await readdir(harness.destinationRoot)).toEqual([]);
      });

      it("reports that the empty destination is no longer there", async () => {
        const harness = await scope.create();
        const journal = await planned(harness);
        const result = await discardPlan(harness.makeDeps({}), journal);
        const text = result.lines.join("\n");
        expect(result.discarded).toBe(true);
        expect(text).toContain(
          `The destination folder ${harness.destinationRoot} is no longer there.`,
        );
        expectRecordLine(text);
        expect(await pathExists(harness.destinationRoot)).toBe(false);
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
      });

      it("says the destination was kept when something was written into it", async () => {
        const harness = await scope.create();
        const journal = await planned(harness);
        await writeFile(
          join(harness.destinationRoot, "stray.txt"),
          "not ours\n",
        );
        const result = await discardPlan(harness.makeDeps({}), journal);
        const text = result.lines.join("\n");
        expect(result.discarded).toBe(true);
        expect(text).toContain(
          `The destination folder ${harness.destinationRoot} was kept.`,
        );
        expect(text).not.toContain("is no longer there");
        expectRecordLine(text);
        expect(await pathExists(harness.destinationRoot)).toBe(true);
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
      });

      it.each(["lost evidence", "replaced folder"])(
        "keeps an empty destination after %s",
        async (reason) => {
          const harness = await scope.create();
          const journal = await planned(harness);
          if (reason === "lost evidence") {
            await rm(
              join(harness.bootstrapDir, `move-created-${journal.id}.json`),
              { force: true },
            );
          } else {
            await rename(
              harness.destinationRoot,
              `${harness.destinationRoot}-original`,
            );
            await mkdir(harness.destinationRoot, { mode: 0o700 });
          }
          const result = await discardPlan(harness.makeDeps({}), journal);
          expect(result.discarded).toBe(true);
          expect(await readdir(harness.destinationRoot)).toEqual([]);
        },
      );

      it("says it could not be checked, never removed, when the destination and its parent are gone", async () => {
        const harness = await scope.create();
        const journal = await planned(harness);
        await rename(
          harness.destinationRoot,
          join(harness.destinationParent, "data-away"),
        );
        await rename(
          harness.destinationParent,
          join(harness.base, "dest-away"),
        );
        const result = await discardPlan(harness.makeDeps({}), journal);
        const text = result.lines.join("\n");
        expect(result.discarded).toBe(true);
        expect(text).toContain("could not check whether");
        expect(text).not.toContain("was kept");
        expect(text).not.toContain("is no longer there");
        expectRecordLine(text);
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
          "rolled-back",
        );
      });

      it.skipIf(process.getuid !== undefined && process.getuid() === 0)(
        "says it could not be checked, never removed, when the parent cannot be read (EACCES)",
        async () => {
          const harness = await scope.create();
          const journal = await planned(harness);
          const parent = dirname(journal.destination.path);
          await chmod(parent, 0o000);
          try {
            const result = await discardPlan(harness.makeDeps({}), journal);
            const text = result.lines.join("\n");
            expect(result.discarded).toBe(true);
            expect(text).toContain("could not check whether");
            expect(text).not.toContain("was kept");
            expect(text).not.toContain("is no longer there");
            expectRecordLine(text);
          } finally {
            await chmod(parent, 0o700);
          }
          expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
            "rolled-back",
          );
        },
      );
    });

    describe("nextStepLines for a planned journal", () => {
      it("says nothing was copied yet, not that nothing has been changed", () => {
        const text = nextStepLines(
          sampleJournal({ maintenanceBuild: null }),
        ).join("\n");
        expect(text).toContain("nothing was copied yet");
        expect(text).not.toContain("nothing has been changed");
        expect(text).toContain("traycer data recover --rollback");
      });
    });
  },
);
