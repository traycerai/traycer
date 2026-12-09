import { appendFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  sha256DigestSchema,
  type MigrationId,
} from "@traycer/protocol/config/data-migration-contracts";
import type { EngineResult } from "../../engine/engine-types";
import {
  recoverAutomatic,
  resumeMigration,
  startMigration,
} from "../../engine/migration-engine";
import { underRoot } from "../../engine/content-inventory";
import { readMoveReason } from "../../engine/move-reason";
import {
  crashAtCheckpoint,
  expectCrash,
  assertStopped,
  STATE_DISABLED,
  FakeMoveTask,
  assertDone,
  FakeProcessProbe,
  freshContextImpact,
  harnessScope,
  NOTES_FILE,
  pathExists,
  readActiveJournal,
  runToCompletion,
  snapshotIfPresent,
  type EngineHarness,
} from "../../engine/__tests__/engine-fixtures";
import type { DataRootAvailability } from "../data-availability";
import type {
  DataCommandDeps,
  DataCommandIo,
  DataCommandOutcome,
} from "../data-command-types";
import { dataStatus } from "../data-status";

const ENABLED: DataRootAvailability = {
  win32: { init: true, migrate: true },
  posix: { init: true, migrate: true },
};

class RecordingIo implements DataCommandIo {
  readonly json = false;
  readonly interactive = false;
  readonly notes: string[] = [];
  note(text: string): void {
    this.notes.push(text);
  }
  progress(): void {
    return undefined;
  }
  confirm(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("expected an object");
  return value;
}

function okData(outcome: DataCommandOutcome): {
  readonly data: Record<string, unknown>;
  readonly text: string;
} {
  if (outcome.status !== "ok")
    throw new Error(`expected ok, got ${outcome.code}: ${outcome.message}`);
  return { data: outcome.data, text: outcome.text.join("\n") };
}

function startWithoutReview(harness: EngineHarness): Promise<EngineResult> {
  return startMigration(harness.makeDeps({}), {
    destination: harness.destinationRoot,
    acceptedSessionImpactDigest: null,
    reviewImpact: false,
  });
}

function statusDeps(harness: EngineHarness): DataCommandDeps {
  return {
    homeDir: harness.home,
    platform: "posix",
    env: {},
    availability: ENABLED,
    probe: new FakeProcessProbe(),
    engine: () => harness.makeDeps({}),
    signal: new AbortController().signal,
    io: new RecordingIo(),
  };
}

function migrationsOf(
  data: Record<string, unknown>,
): Record<string, unknown>[] {
  const migrations = data.migrations;
  if (!Array.isArray(migrations)) throw new Error("expected a migrations list");
  return migrations.map((entry) => record(entry));
}

async function tree(
  harness: EngineHarness,
): Promise<readonly (Map<string, string> | null)[]> {
  return [
    await snapshotIfPresent(harness.home),
    await snapshotIfPresent(harness.destinationParent),
  ];
}

describe.skipIf(process.platform === "win32")(
  "traycer data status",
  { timeout: 120_000 },
  () => {
    const scope = harnessScope();

    it("reports the default location and an open startup for a home with no records", async () => {
      const harness = await scope.create();
      const before = await tree(harness);
      const { data } = okData(await dataStatus(statusDeps(harness)));
      expect(record(data.location).kind).toBe("default");
      expect(record(data.location).root).toBe(harness.sourceRoot);
      expect(record(data.startup).kind).toBe("open");
      expect(migrationsOf(data)).toEqual([]);
      expect(await tree(harness)).toEqual(before);
      expect(await pathExists(harness.bootstrapDir)).toBe(false);
    });

    it("reports a malformed location record as an ok outcome with a location error and writes nothing", async () => {
      const harness = await scope.create();
      await mkdir(harness.bootstrapDir, { mode: 0o700 });
      await writeFile(
        join(harness.bootstrapDir, "location.json"),
        "{ not valid json",
      );
      const before = await tree(harness);

      const { data, text } = okData(await dataStatus(statusDeps(harness)));

      expect(record(data.location).kind).toBe("error");
      expect(record(data.location).code).toBe("record-malformed");
      expect(text).toContain("Data folder: unusable");
      expect(await tree(harness)).toEqual(before);
      expect(
        await pathExists(
          join(harness.bootstrapDir, "migration-coordinator.lock"),
        ),
      ).toBe(false);
    });

    it("reports a configured root whose folder is missing as root-unavailable", async () => {
      const harness = await scope.create();
      const missingRoot = join(harness.base, "missing-root");
      await mkdir(harness.bootstrapDir, { mode: 0o700 });
      await writeFile(
        join(harness.bootstrapDir, "location.json"),
        `${JSON.stringify({ version: 1, generation: 1, root: missingRoot, migrationId: null })}\n`,
      );
      const before = await tree(harness);

      const { data, text } = okData(await dataStatus(statusDeps(harness)));

      expect(record(data.location).kind).toBe("error");
      expect(record(data.location).code).toBe("root-unavailable");
      expect(text).toContain("Reconnect the drive");
      expect(await tree(harness)).toEqual(before);
      expect(await pathExists(missingRoot)).toBe(false);
    });

    it("reports an active migration at a barrier phase with its recovery commands, and writes nothing", async () => {
      const harness = await scope.create();
      const crash = crashAtCheckpoint({
        target: "after-journal:copying",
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
      const journal = readActiveJournal(harness.bootstrapDir);
      expect(journal.phase).toBe("copying");
      const before = await tree(harness);

      const { data, text } = okData(await dataStatus(statusDeps(harness)));

      const migrations = migrationsOf(data);
      expect(migrations).toHaveLength(1);
      expect(migrations[0]).toMatchObject({
        id: journal.id,
        phase: "copying",
        active: true,
        rollbackAllowed: true,
      });
      expect(record(data.startup).kind).toBe("blocked");
      expect(text).toContain("traycer data recover");
      expect(text).toContain("--rollback");
      expect(await tree(harness)).toEqual(before);
    });

    describe("a move that stopped and was put back", () => {
      function cleanupLines(harness: EngineHarness, id: string): string[] {
        return [
          "Next:",
          `  traycer data cleanup ${id}   delete the unused copy in ${harness.destinationRoot} (your data stays in ${harness.sourceRoot})`,
        ];
      }

      /** The exact text for a rolled-back move that status lists. */
      function rolledBackText(
        harness: EngineHarness,
        id: string,
        after: readonly string[],
      ): string[] {
        return [
          `Data folder: ${harness.sourceRoot} (default)`,
          `Location record folder: ${harness.bootstrapDir}`,
          "Traycer can start: yes",
          `Migration ${id}: rolled-back`,
          `  from ${harness.sourceRoot}`,
          `  to   ${harness.destinationRoot}`,
          ...after,
        ];
      }

      function rolledBackEntry(
        harness: EngineHarness,
        id: string,
      ): Record<string, unknown> {
        return {
          id,
          kind: "valid",
          phase: "rolled-back",
          active: true,
          source: harness.sourceRoot,
          destination: harness.destinationRoot,
          rollbackAllowed: false,
          destinationLeftover: "present",
          pointer: "previous",
        };
      }

      async function refusedAtRepair(): Promise<{
        readonly harness: EngineHarness;
        readonly id: MigrationId;
      }> {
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
        assertStopped(await startWithoutReview(harness));
        return { harness, id: readActiveJournal(harness.bootstrapDir).id };
      }

      it("shows the kept reason in text and JSON, writing nothing", async () => {
        const { harness, id } = await refusedAtRepair();
        const before = await tree(harness);

        const { data, text } = okData(await dataStatus(statusDeps(harness)));

        expect(text.split("\n")).toEqual(
          rolledBackText(harness, id, [
            "  a store is busy",
            ...cleanupLines(harness, id),
          ]),
        );
        expect(migrationsOf(data)).toEqual([
          {
            ...rolledBackEntry(harness, id),
            stopReason: {
              code: "busy-source",
              message: "a store is busy",
              digest: null,
            },
          },
        ]);
        expect(await tree(harness)).toEqual(before);
      });

      it("shows the new session impact digest, offering no cleanup when nothing was copied", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = ({ phase }) =>
          phase === "planned" ? [] : [freshContextImpact("s1")];
        const stopped = assertStopped(await startWithoutReview(harness));
        const digest = sha256DigestSchema.parse(stopped.blockers[0]?.object);
        const id = readActiveJournal(harness.bootstrapDir).id;

        const { data, text } = okData(await dataStatus(statusDeps(harness)));

        expect(text.split("\n")).toEqual(
          rolledBackText(harness, id, [
            "  The sessions affected by the move changed while Traycer was stopping.",
            `  Session impact digest: ${digest}`,
          ]),
        );
        expect(migrationsOf(data)).toEqual([
          {
            ...rolledBackEntry(harness, id),
            stopReason: {
              code: "session-impact-changed",
              message:
                "The sessions affected by the move changed while Traycer was stopping.",
              digest,
            },
          },
        ]);
      });

      it("still shows the reason, but offers no cleanup, once the unused copy folder is gone", async () => {
        const { harness, id } = await refusedAtRepair();
        await rm(harness.destinationRoot, { recursive: true });

        const { data, text } = okData(await dataStatus(statusDeps(harness)));

        expect(text.split("\n")).toEqual(
          rolledBackText(harness, id, ["  a store is busy"]),
        );
        expect(migrationsOf(data)[0]).toMatchObject({
          destinationLeftover: "missing",
          stopReason: { code: "busy-source" },
        });
      });

      it("offers no cleanup when the folder there cannot be confirmed as the move's copy", async () => {
        const { harness, id } = await refusedAtRepair();
        await rename(
          harness.destinationRoot,
          join(harness.destinationParent, "moved-away"),
        );
        await mkdir(harness.destinationRoot);
        await writeFile(join(harness.destinationRoot, "theirs"), "not ours");

        const { data, text } = okData(await dataStatus(statusDeps(harness)));

        expect(text.split("\n")).toEqual(
          rolledBackText(harness, id, ["  a store is busy"]),
        );
        expect(migrationsOf(data)[0]).toMatchObject({
          destinationLeftover: "changed",
        });
      });

      it("still shows the phase when the reason record is missing", async () => {
        const { harness, id } = await refusedAtRepair();
        await rm(join(harness.bootstrapDir, `move-reason-${id}.json`));

        const { data, text } = okData(await dataStatus(statusDeps(harness)));

        expect(text.split("\n")).toEqual(
          rolledBackText(harness, id, cleanupLines(harness, id)),
        );
        expect(migrationsOf(data)).toEqual([rolledBackEntry(harness, id)]);
      });

      it("lists a rolled-back move with neither reason nor copy folder in JSON only", async () => {
        const { harness, id } = await refusedAtRepair();
        await rm(join(harness.bootstrapDir, `move-reason-${id}.json`));
        await rm(harness.destinationRoot, { recursive: true });

        const { data, text } = okData(await dataStatus(statusDeps(harness)));

        expect(text).not.toContain(id);
        expect(migrationsOf(data)).toEqual([
          {
            id,
            kind: "valid",
            phase: "rolled-back",
            active: true,
            source: harness.sourceRoot,
            destination: harness.destinationRoot,
            rollbackAllowed: false,
            destinationLeftover: "missing",
          },
        ]);
      });
    });

    it("shows no reason under a move that was refused at activation and then completed", async () => {
      const harness = await scope.create();
      const moveTask = new FakeMoveTask(harness.services);
      const refused = assertStopped(
        await startMigration(
          harness.makeDeps({
            moveTask,
            checkpoint: async (point) => {
              if (point === "after-journal:activated")
                await writeFile(harness.services.statePath, "replaced\n");
            },
          }),
          {
            destination: harness.destinationRoot,
            acceptedSessionImpactDigest: null,
            reviewImpact: false,
          },
        ),
      );
      const { id } = readActiveJournal(harness.bootstrapDir);
      const why = refused.blockers[0]?.message;
      const stuck = okData(await dataStatus(statusDeps(harness)));
      expect(migrationsOf(stuck.data)[0]).toMatchObject({
        stopReason: { code: "external-conflict", message: why },
      });
      await writeFile(harness.services.statePath, STATE_DISABLED);

      assertDone(
        await resumeMigration(harness.makeDeps({ moveTask }), {
          acceptedSessionImpactDigest: null,
          reviewImpact: false,
        }),
      );
      const { data, text } = okData(await dataStatus(statusDeps(harness)));

      expect([...moveTask.armed]).toEqual([]);
      expect(migrationsOf(data)[0]).toMatchObject({ id, phase: "complete" });
      expect(migrationsOf(data)[0]).not.toHaveProperty("stopReason");
      expect(text).not.toContain(why);
      expect(readMoveReason(harness.bootstrapDir, id)).toBeNull();
    });

    it("keeps the reason under a move that recovery landed rolled back", async () => {
      const harness = await scope.create();
      const crash = crashAtCheckpoint({
        target: "after-journal:copying",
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
      const { id } = readActiveJournal(harness.bootstrapDir);

      assertDone(await recoverAutomatic(harness.makeDeps({}), id));
      const { data, text } = okData(await dataStatus(statusDeps(harness)));

      expect(migrationsOf(data)[0]).toMatchObject({
        id,
        phase: "rolled-back",
        stopReason: { code: "interrupted" },
      });
      expect(text.split("\n")).toContain("  The move was interrupted.");
    });

    it("reports an unchanged backup after a completed migration, with the cleanup step naming the migration id", async () => {
      const harness = await scope.create();
      const journal = await runToCompletion(harness);
      const before = await tree(harness);

      const { data, text } = okData(await dataStatus(statusDeps(harness)));

      const migrations = migrationsOf(data);
      expect(migrations).toHaveLength(1);
      expect(migrations[0]).toMatchObject({
        id: journal.id,
        phase: "complete",
        backup: "unchanged",
      });
      expect(text).toContain(`traycer data cleanup ${journal.id}`);
      expect(await tree(harness)).toEqual(before);
    });

    it("reports the backup as changed once a file is written into the source", async () => {
      const harness = await scope.create();
      const journal = await runToCompletion(harness);
      await writeFile(
        join(harness.sourceRoot, "added-after-the-move.txt"),
        "written by an older Traycer\n",
      );

      const { data, text } = okData(await dataStatus(statusDeps(harness)));

      expect(migrationsOf(data)[0]).toMatchObject({
        id: journal.id,
        backup: "changed",
      });
      expect(text).toContain("CHANGED since the move");
    });

    it("also reports the backup as changed when an existing source file is edited", async () => {
      const harness = await scope.create();
      const journal = await runToCompletion(harness);
      await appendFile(underRoot(harness.sourceRoot, NOTES_FILE), "edited\n");

      const { data } = okData(await dataStatus(statusDeps(harness)));

      expect(migrationsOf(data)[0]).toMatchObject({
        id: journal.id,
        backup: "changed",
      });
    });
  },
);
