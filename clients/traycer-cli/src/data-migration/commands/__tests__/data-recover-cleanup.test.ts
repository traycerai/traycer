import { chmod, rename } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import * as windowsHandoff from "../../../service/windows-host-stop";
import type {
  MigrationId,
  SessionImpact,
} from "@traycer/protocol/config/data-migration-contracts";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import type { MigrationEngineDeps } from "../../engine/engine-deps";
import { underRoot } from "../../engine/content-inventory";
import {
  rollbackMigration,
  startMigration,
} from "../../engine/migration-engine";
import {
  assertDone,
  assertStopped,
  crashAtCheckpoint,
  expectCompleted,
  expectCrash,
  expectRolledBack,
  factTree,
  FakeProcessProbe,
  FakeMoveTask,
  freshContextImpact,
  harnessScope,
  hostStartAt,
  NOTES_FILE,
  pathExists,
  readActiveJournal,
  runToCompletion,
  type EngineHarness,
} from "../../engine/__tests__/engine-fixtures";
import type { DataRootAvailability } from "../data-availability";
import type {
  DataCommandDeps,
  DataCommandIo,
  DataCommandOutcome,
} from "../data-command-types";
import { dataCleanup } from "../data-cleanup";
import { dataRecover } from "../data-recover";

const ENABLED: DataRootAvailability = {
  win32: { init: true, migrate: true },
  posix: { init: true, migrate: true },
};
const UNKNOWN_MIGRATION: MigrationId = "m-00000000-0000-4000-8000-0000000000aa";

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
  io: ScriptedIo,
  engine: () => MigrationEngineDeps,
): DataCommandDeps {
  return {
    homeDir: harness.home,
    platform: "posix",
    env: {},
    availability: ENABLED,
    probe: new FakeProcessProbe(),
    engine,
    signal: new AbortController().signal,
    io,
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

const RECOVER = {
  automatic: null,
  restoreRecord: false,
  acceptSessionImpact: null,
};

describe.skipIf(process.platform === "win32")(
  "traycer data recover and cleanup",
  { timeout: 180_000 },
  () => {
    const scope = harnessScope();

    /** A migration halted just after `phase` was recorded. */
    async function haltedAfter(phase: string): Promise<EngineHarness> {
      const harness = await scope.create();
      const crash = crashAtCheckpoint({
        target: `after-journal:${phase}`,
        occurrence: 1,
        normalize: harness.normalizeCheckpoint,
      });
      await expectCrash(
        harness,
        startMigration(harness.makeDeps({ checkpoint: crash.checkpoint }), {
          destination: harness.destinationRoot,
          acceptedSessionImpactDigest: null,
          reviewImpact: false,
        }),
        crash,
      );
      expect(readActiveJournal(harness.bootstrapDir).phase).toBe(phase);
      return harness;
    }

    function recoverDeps(
      harness: EngineHarness,
      io: ScriptedIo,
    ): DataCommandDeps {
      return depsFor(harness, io, () => harness.makeDeps({}));
    }

    function cleanupDeps(
      harness: EngineHarness,
      io: ScriptedIo,
      fromDestination: boolean,
    ): DataCommandDeps {
      return depsFor(harness, io, () =>
        fromDestination
          ? harness.makeDestinationDeps({})
          : harness.makeDeps({}),
      );
    }

    describe("automatic recovery hand-off cleanup", () => {
      it("sweeps after the real recovery has rolled the journal back", async () => {
        const harness = await haltedAfter("copying");
        const id = readActiveJournal(harness.bootstrapDir).id;
        let phaseAtSweep = "";
        const sweep = vi
          .spyOn(windowsHandoff, "sweepWindowsHandoffsAfterRecovery")
          .mockImplementation(() => {
            phaseAtSweep = readActiveJournal(harness.bootstrapDir).phase;
            return Promise.resolve();
          });
        try {
          const deps = depsFor(harness, new ScriptedIo(false, []), () =>
            harness.makeDeps({ moveTask: new FakeMoveTask(harness.services) }),
          );
          const outcome = await dataRecover(deps, {
            ...RECOVER,
            automatic: id,
            rollback: false,
            yes: false,
          });
          expect(outcome.status).toBe("ok");
          expect(phaseAtSweep).toBe("rolled-back");
          expect(sweep).toHaveBeenCalledExactlyOnceWith(harness.home);
        } finally {
          sweep.mockRestore();
        }
      });
    });

    describe("dataRecover", () => {
      it("--rollback --yes at a barrier phase puts everything back", async () => {
        const harness = await haltedAfter("copying");
        const outcome = okOf(
          await dataRecover(recoverDeps(harness, new ScriptedIo(false, [])), {
            ...RECOVER,
            rollback: true,
            yes: true,
          }),
        );
        expect(outcome.data.phase).toBe("rolled-back");
        await expectRolledBack(
          harness,
          readActiveJournal(harness.bootstrapDir),
          harness.initial,
        );
      });

      it("refuses a rollback after activation and leaves the migration where it was", async () => {
        const harness = await haltedAfter("activated");
        const outcome = errorOf(
          await dataRecover(recoverDeps(harness, new ScriptedIo(false, [])), {
            ...RECOVER,
            rollback: true,
            yes: true,
          }),
        );
        expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED);
        expect(outcome.message).toContain("can no longer be rolled back");
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe("activated");
      });

      it("plain recover resumes a halted move to done", async () => {
        const harness = await haltedAfter("copying");
        const outcome = okOf(
          await dataRecover(recoverDeps(harness, new ScriptedIo(false, [])), {
            ...RECOVER,
            rollback: false,
            yes: true,
          }),
        );
        expect(outcome.data.phase).toBe("complete");
        await expectCompleted(
          harness,
          readActiveJournal(harness.bootstrapDir),
          harness.initial,
        );
      });

      it.each([
        { name: "with no prompt available", interactive: false },
        { name: "on a terminal", interactive: true },
      ])(
        "finishes a move stopped behind the barrier without --yes and asks nothing, $name",
        async ({ interactive }) => {
          const harness = await haltedAfter("copying");
          const io = new ScriptedIo(interactive, []);
          const outcome = okOf(
            await dataRecover(recoverDeps(harness, io), {
              ...RECOVER,
              rollback: false,
              yes: false,
            }),
          );
          expect(outcome.data.phase).toBe("complete");
          expect(io.questions).toEqual([]);
          await expectCompleted(
            harness,
            readActiveJournal(harness.bootstrapDir),
            harness.initial,
          );
        },
      );

      it("rolls back a stopped move without --yes, a prompt or a question", async () => {
        const harness = await haltedAfter("copying");
        const io = new ScriptedIo(true, []);
        const outcome = okOf(
          await dataRecover(recoverDeps(harness, io), {
            ...RECOVER,
            rollback: true,
            yes: false,
          }),
        );
        expect(outcome.data.phase).toBe("rolled-back");
        expect(io.questions).toEqual([]);
        await expectRolledBack(
          harness,
          readActiveJournal(harness.bootstrapDir),
          harness.initial,
        );
        expect(harness.services.starts).toEqual([
          hostStartAt(harness.sourceRoot),
        ]);
      });

      it.each([
        { start: "confirmed", confirmsRunning: true, running: true },
        { start: "unconfirmed", confirmsRunning: false, running: false },
      ])(
        "says everything is back, and claims a running host only when the start was $start",
        async ({ confirmsRunning, running }) => {
          const harness = await haltedAfter("copying");
          harness.services.confirmsRunning = confirmsRunning;

          const outcome = okOf(
            await dataRecover(recoverDeps(harness, new ScriptedIo(false, [])), {
              ...RECOVER,
              rollback: true,
              yes: false,
            }),
          );

          const back = `Everything is back in ${harness.sourceRoot}.`;
          const { id } = readActiveJournal(harness.bootstrapDir);
          expect(outcome.text).toEqual([
            running ? `${back} Traycer is running from it.` : back,
            "Next:",
            `  traycer data cleanup ${id}   delete the unused copy in ${harness.destinationRoot} (your data stays in ${harness.sourceRoot})`,
          ]);
        },
      );

      it.each([
        {
          flags: "--rollback",
          input: { rollback: true, yes: false, restoreRecord: false },
          message:
            "Use `traycer data recover --rollback` on its own to undo a move.",
        },
        {
          flags: "--yes",
          input: { rollback: false, yes: true, restoreRecord: false },
          message: "Remove `--automatic` to run recovery with other options.",
        },
        {
          flags: "--restore-record",
          input: { rollback: false, yes: false, restoreRecord: true },
          message: "Remove `--automatic` to run recovery with other options.",
        },
        {
          flags: "no other flag, where there is no move task",
          input: { rollback: false, yes: false, restoreRecord: false },
          message:
            "`--automatic` is for Windows only. Run `traycer data recover`.",
        },
      ])(
        "refuses --automatic with $flags and changes nothing",
        async ({ input, message }) => {
          const harness = await haltedAfter("copying");
          const before = readActiveJournal(harness.bootstrapDir);

          const outcome = errorOf(
            await dataRecover(recoverDeps(harness, new ScriptedIo(false, [])), {
              ...input,
              automatic: before.id,
              acceptSessionImpact: null,
            }),
          );

          expect(outcome.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
          expect(outcome.message).toBe(message);
          expect(readActiveJournal(harness.bootstrapDir)).toEqual(before);
        },
      );

      describe("rolling back a planned move", () => {
        async function plannedHarness(): Promise<EngineHarness> {
          const harness = await scope.create();
          const impact: SessionImpact = {
            ...freshContextImpact("s2"),
            route: { primary: "native-resume", onFailure: "hold" },
          };
          harness.maintenance.impacts = () => [impact];
          const stopped = assertStopped(
            await startMigration(harness.makeDeps({}), {
              destination: harness.destinationRoot,
              acceptedSessionImpactDigest: null,
              reviewImpact: true,
            }),
          );
          expect(stopped.journal?.phase).toBe("planned");
          return harness;
        }

        it("still needs --yes without a prompt while Traycer has not stopped", async () => {
          const harness = await plannedHarness();

          const outcome = errorOf(
            await dataRecover(recoverDeps(harness, new ScriptedIo(false, [])), {
              ...RECOVER,
              rollback: false,
              yes: false,
            }),
          );

          expect(outcome.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
          expect(readActiveJournal(harness.bootstrapDir).phase).toBe("planned");
          expect(harness.services.stopCalls).toBe(0);
        });

        it("describes it as nothing copied, and reports it rolled back before anything was copied", async () => {
          const harness = await plannedHarness();
          const io = new ScriptedIo(false, []);

          const outcome = okOf(
            await dataRecover(recoverDeps(harness, io), {
              ...RECOVER,
              rollback: true,
              yes: true,
            }),
          );

          expect(io.notes.join("\n")).toContain(
            `Discard the planned move to ${harness.destinationRoot}.`,
          );
          const text = outcome.text.join("\n");
          expect(text).toContain("rolled back before anything was copied");
          expect(text).not.toContain("Everything is back");
          expect(outcome.data.phase).toBe("rolled-back");
          expect(readActiveJournal(harness.bootstrapDir).phase).toBe(
            "rolled-back",
          );
          expect(await factTree(harness.sourceRoot)).toEqual(
            harness.initial.facts,
          );
        });
      });
    });

    describe("dataCleanup", () => {
      it("after completion deletes the old folder, and the prompt names it as the OLD folder", async () => {
        const harness = await scope.create();
        const journal = await runToCompletion(harness);
        const io = new ScriptedIo(true, [true]);

        const outcome = okOf(
          await dataCleanup(cleanupDeps(harness, io, true), {
            migrationId: journal.id,
            yes: false,
          }),
        );

        expect(outcome.data).toMatchObject({
          migrationId: journal.id,
          deleted: "source",
          path: harness.sourceRoot,
        });
        expect(io.questions).toHaveLength(1);
        expect(io.questions[0]).toContain(harness.sourceRoot);
        const notes = io.notes.join("\n");
        expect(notes).toContain(harness.sourceRoot);
        expect(notes).toContain("OLD folder");
        expect(await pathExists(harness.sourceRoot)).toBe(false);
        expect(await pathExists(harness.destinationRoot)).toBe(true);
      });

      it("with --yes names the old folder in its notes and deletes it", async () => {
        const harness = await scope.create();
        const journal = await runToCompletion(harness);
        const io = new ScriptedIo(false, []);

        okOf(
          await dataCleanup(cleanupDeps(harness, io, true), {
            migrationId: journal.id,
            yes: true,
          }),
        );

        const notes = io.notes.join("\n");
        expect(notes).toContain(harness.sourceRoot);
        expect(notes).toContain("OLD folder");
        expect(await pathExists(harness.sourceRoot)).toBe(false);
      });

      it("a second cleanup after the old folder was deleted reports it already deleted and succeeds", async () => {
        const harness = await scope.create();
        const journal = await runToCompletion(harness);

        const first = okOf(
          await dataCleanup(
            cleanupDeps(harness, new ScriptedIo(false, []), true),
            { migrationId: journal.id, yes: true },
          ),
        );

        const second = okOf(
          await dataCleanup(
            cleanupDeps(harness, new ScriptedIo(false, []), true),
            { migrationId: journal.id, yes: true },
          ),
        );
        expect(second.data).toMatchObject({
          migrationId: journal.id,
          deleted: "source",
          path: harness.sourceRoot,
          phase: "complete",
          alreadyDeleted: true,
        });
        expect(second.text.join("\n")).toContain("was already deleted");
        expect(first.data).toMatchObject({ alreadyDeleted: false });

        const third = await dataCleanup(
          {
            ...cleanupDeps(harness, new ScriptedIo(false, []), true),
            engine: () => {
              throw new Error("nothing is left for an engine to do");
            },
          },
          { migrationId: journal.id, yes: true },
        );
        expect(third).toEqual(second);
      });

      it("a cancelled cleanup of the old folder is headed as a stopped cleanup, not a move", async () => {
        const harness = await scope.create();
        const journal = await runToCompletion(harness);
        const controller = new AbortController();
        const deps = depsFor(harness, new ScriptedIo(false, []), () =>
          harness.makeDestinationDeps({
            signal: controller.signal,
            checkpoint: (point) => {
              if (point === "after-journal:cleaning") controller.abort();
              return Promise.resolve();
            },
          }),
        );

        const outcome = errorOf(
          await dataCleanup(deps, { migrationId: journal.id, yes: true }),
        );

        expect(outcome.message).toBe("Cleanup stopped.");
        expect(outcome.text).toEqual([
          `Cleanup of ${harness.sourceRoot} stopped. What it already deleted is recorded; \`traycer data cleanup ${journal.id}\` continues from there once the problem below is resolved.`,
          "Stopped:",
          "  - cleanup was cancelled; run it again to continue [cancelled]",
          `Traycer uses ${harness.destinationRoot}.`,
          "Next:",
          `  traycer data cleanup ${journal.id}   finish deleting the old folder ${harness.sourceRoot}`,
        ]);
      });

      it("after a rollback from copying discards the unused destination and says the source is untouched", async () => {
        const harness = await haltedAfter("copying");
        assertDone(await rollbackMigration(harness.makeDeps({})));
        const journal = readActiveJournal(harness.bootstrapDir);
        expect(journal.phase).toBe("rolled-back");
        const io = new ScriptedIo(false, []);

        const outcome = okOf(
          await dataCleanup(cleanupDeps(harness, io, false), {
            migrationId: journal.id,
            yes: true,
          }),
        );

        expect(outcome.data).toMatchObject({
          migrationId: journal.id,
          deleted: "destination",
          path: harness.destinationRoot,
        });
        const notes = io.notes.join("\n");
        expect(notes).toContain(harness.destinationRoot);
        expect(notes).toContain("not touched");
        expect(notes).toContain(harness.sourceRoot);
        expect(await pathExists(harness.destinationRoot)).toBe(false);
        expect(await factTree(harness.sourceRoot)).toEqual(
          harness.initial.facts,
        );
      });

      it("a second cleanup after a rollback reports the unused copy already deleted and asks nothing", async () => {
        const harness = await haltedAfter("copying");
        assertDone(await rollbackMigration(harness.makeDeps({})));
        const journal = readActiveJournal(harness.bootstrapDir);
        okOf(
          await dataCleanup(
            cleanupDeps(harness, new ScriptedIo(false, []), false),
            { migrationId: journal.id, yes: true },
          ),
        );
        const io = new ScriptedIo(true, []);

        const again = okOf(
          await dataCleanup(cleanupDeps(harness, io, false), {
            migrationId: journal.id,
            yes: false,
          }),
        );

        expect(again.data).toMatchObject({
          migrationId: journal.id,
          deleted: "destination",
          path: harness.destinationRoot,
          phase: "rolled-back",
          alreadyDeleted: true,
        });
        expect(again.text.join("\n")).toContain("was already deleted");
        expect(io.questions).toEqual([]);
      });

      // A missing parent stands in for an offline drive, whose paths also
      // answer ENOENT: that proves nothing was deleted.
      it("after a rollback, an unreachable destination drive refuses and deletes nothing", async () => {
        const harness = await haltedAfter("copying");
        assertDone(await rollbackMigration(harness.makeDeps({})));
        const journal = readActiveJournal(harness.bootstrapDir);
        const offline = `${harness.destinationParent}-offline`;
        await rename(harness.destinationParent, offline);

        const refused = errorOf(
          await dataCleanup(
            cleanupDeps(harness, new ScriptedIo(false, []), false),
            { migrationId: journal.id, yes: true },
          ),
        );

        expect(refused.code).toBe(CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED);
        expect(refused.message).toContain("cannot reach");
        expect(refused.message).toContain("Nothing was deleted");
        expect(refused.details).not.toMatchObject({ alreadyDeleted: true });
        await rename(offline, harness.destinationParent);
        expect(await pathExists(harness.destinationRoot)).toBe(true);
      });

      it("after a rollback, an unreadable destination parent refuses and deletes nothing", async () => {
        const harness = await haltedAfter("copying");
        assertDone(await rollbackMigration(harness.makeDeps({})));
        const journal = readActiveJournal(harness.bootstrapDir);
        await chmod(harness.destinationParent, 0o000);

        const outcome = await dataCleanup(
          cleanupDeps(harness, new ScriptedIo(false, []), false),
          { migrationId: journal.id, yes: true },
        ).finally(() => chmod(harness.destinationParent, 0o755));

        const refused = errorOf(outcome);
        expect(refused.code).toBe(CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED);
        expect(refused.message).toContain("cannot reach");
        expect(await pathExists(harness.destinationRoot)).toBe(true);
      });

      // After repair the engine keeps repaired stores (no exact byte record
      // proves them unchanged; source-cleanup.ts discard rules), so the discard
      // stops with only kept-file blockers and the user may finish by hand.
      it("after a rollback from ready keeps the repaired stores, deletes the plain copies and says the folder can be deleted by hand", async () => {
        const harness = await haltedAfter("ready");
        assertDone(await rollbackMigration(harness.makeDeps({})));
        const journal = readActiveJournal(harness.bootstrapDir);
        expect(journal.phase).toBe("rolled-back");
        const io = new ScriptedIo(false, []);

        const outcome = await dataCleanup(cleanupDeps(harness, io, false), {
          migrationId: journal.id,
          yes: true,
        });

        if (outcome.status !== "error")
          throw new Error("expected the discard to stop with kept files");
        expect(outcome.code).toBe(CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED);
        expect(outcome.message).toBe("Cleanup stopped.");
        expect(outcome.text.join("\n")).not.toContain("The move was");
        const blockers = (outcome.details?.blockers ?? []) as readonly {
          readonly code: string;
        }[];
        expect(blockers.length).toBeGreaterThan(0);
        expect(
          blockers.every((blocker) => blocker.code.startsWith("discard-")),
        ).toBe(true);
        expect(
          blockers.some((blocker) => blocker.code === "discard-repaired-store"),
        ).toBe(true);
        expect(outcome.text.join("\n")).toContain(
          "you can delete that folder yourself",
        );
        expect(
          await pathExists(underRoot(harness.destinationRoot, NOTES_FILE)),
        ).toBe(false);
        expect(await factTree(harness.sourceRoot)).toEqual(
          harness.initial.facts,
        );
      });

      it("gives E_NOT_FOUND for an unknown migration id", async () => {
        const harness = await scope.create();
        const outcome = errorOf(
          await dataCleanup(
            cleanupDeps(harness, new ScriptedIo(false, []), true),
            { migrationId: UNKNOWN_MIGRATION, yes: true },
          ),
        );
        expect(outcome.code).toBe(CLI_ERROR_CODES.NOT_FOUND);
      });

      it("gives E_INVALID_ARGUMENT for a malformed migration id", async () => {
        const harness = await scope.create();
        const outcome = errorOf(
          await dataCleanup(
            cleanupDeps(harness, new ScriptedIo(false, []), true),
            { migrationId: "not-a-migration", yes: true },
          ),
        );
        expect(outcome.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
      });

      it("without --yes and without a prompt deletes nothing", async () => {
        const harness = await scope.create();
        const journal = await runToCompletion(harness);
        const outcome = errorOf(
          await dataCleanup(
            cleanupDeps(harness, new ScriptedIo(false, []), true),
            { migrationId: journal.id, yes: false },
          ),
        );
        expect(outcome.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
        expect(outcome.message).toContain("--yes");
        expect(await factTree(harness.sourceRoot)).toEqual(
          harness.initial.facts,
        );
      });

      it("declining at the prompt deletes nothing", async () => {
        const harness = await scope.create();
        const journal = await runToCompletion(harness);
        const io = new ScriptedIo(true, [false]);
        errorOf(
          await dataCleanup(cleanupDeps(harness, io, true), {
            migrationId: journal.id,
            yes: false,
          }),
        );
        expect(io.questions).toHaveLength(1);
        expect(await factTree(harness.sourceRoot)).toEqual(
          harness.initial.facts,
        );
      });
    });
  },
);
