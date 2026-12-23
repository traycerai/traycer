import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MigrationId,
  MigrationJournal,
} from "@traycer/protocol/config/data-migration-contracts";
import type { RunResult } from "../../../service/process-runner";

vi.mock("../../../store/windows-cli-entry-image", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../store/windows-cli-entry-image")
    >();
  return {
    ...actual,
    windowsCliEntryImage: () => ({
      path: "C:\\Program Files\\Traycer\\traycer.exe",
      sha256: "0",
    }),
    windowsCliEntryImageMatches: async () => true,
  };
});
type Run = (command: string, args: readonly string[]) => Promise<RunResult>;
const runner = vi.hoisted(() => ({ run: null as Run | null }));
vi.mock("../../../service/process-runner", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../service/process-runner")>();
  return {
    ...actual,
    runCommand: (command: string, args: readonly string[]) => {
      if (runner.run === null) throw new Error("no scheduler installed");
      return runner.run(command, args);
    },
  };
});
vi.mock("../../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../logger")>();
  return { ...actual, createCliLogger: () => actual.noopLogger };
});

import type { MigrationEngineDeps } from "../../engine/engine-deps";
import type { EngineResult } from "../../engine/engine-types";
import type { MaintenanceClient } from "../../engine/maintenance-client";
import {
  recoverAutomatic,
  rollbackMigration,
  startMigration,
} from "../../engine/migration-engine";
import { readMoveReason } from "../../engine/move-reason";
import { cleanupSource } from "../../engine/source-cleanup";
import {
  assertDone,
  assertStopped,
  blockerCodes,
  crashAtCheckpoint,
  expectCrash,
  expectCompleted,
  expectRolledBack,
  factTree,
  harnessScope,
  hostStartAt,
  readActiveJournal,
  type EngineHarness,
} from "../../engine/__tests__/engine-fixtures";
import { windowsMoveTask } from "../windows-move-task";
import { FakeTaskScheduler, moveTaskName } from "./move-task-scheduler";

const INTERRUPTED = {
  code: "interrupted",
  message: "The move was interrupted.",
  digest: null,
};

/** Pids the harness probe reports exited until told otherwise. */
const EXITED_PID = 999_990;
const OTHER_PID = 424_242;

let scheduler = new FakeTaskScheduler();
/** Planning steps and task writes, in the order they happened. */
let events: string[] = [];
/** How many hosts had been started at each task deletion. */
let startsAtDelete: number[] = [];
let harness: EngineHarness | null = null;

beforeEach(() => {
  events = [];
  startsAtDelete = [];
  harness = null;
  scheduler = new FakeTaskScheduler();
  scheduler.onVerb = (verb, name) => {
    events.push(`${verb} ${name}`);
    if (verb === "/Delete")
      startsAtDelete.push(harness?.services.starts.length ?? 0);
  };
  scheduler.install();
  runner.run = scheduler.run;
});

afterEach(() => {
  runner.run = null;
  scheduler.uninstall();
});

function deps(
  h: EngineHarness,
  overrides: Partial<MigrationEngineDeps>,
): MigrationEngineDeps {
  harness = h;
  return h.makeDeps({ moveTask: windowsMoveTask, ...overrides });
}

function start(
  h: EngineHarness,
  destination: string,
  reviewImpact: boolean,
  overrides: Partial<MigrationEngineDeps>,
): Promise<EngineResult> {
  return startMigration(deps(h, overrides), {
    destination,
    acceptedSessionImpactDigest: null,
    reviewImpact,
  });
}

/** A maintenance run that fails at the copy repair, after `before`. */
function failingRepair(
  h: EngineHarness,
  before: () => Promise<void>,
): MaintenanceClient {
  return {
    run: async (input) => {
      if (input.operation !== "repair-copy") return h.maintenance.run(input);
      await before();
      throw new Error("the repair failed");
    },
  };
}

/** A coordinator that dies at `point`, before the move is terminal. */
async function crashAt(
  h: EngineHarness,
  point: string,
): Promise<MigrationJournal> {
  const crash = crashAtCheckpoint({
    target: point,
    occurrence: 1,
    normalize: h.normalizeCheckpoint,
  });
  await expectCrash(
    h,
    start(h, h.destinationRoot, false, { checkpoint: crash.checkpoint }),
    crash,
  );
  events.length = 0;
  return readActiveJournal(h.bootstrapDir);
}

/**
 * A coordinator that dies right after the terminal write. A rejected
 * checkpoint would still be followed by the landing, so this one never settles.
 */
async function dieAfterTerminal(
  h: EngineHarness,
  point: "after-journal:complete" | "after-journal:rolled-back",
  overrides: Partial<MigrationEngineDeps>,
): Promise<MigrationJournal> {
  const reached = Promise.withResolvers<void>();
  const run = start(h, h.destinationRoot, false, {
    ...overrides,
    checkpoint: (at) => {
      if (at !== point) return Promise.resolve();
      reached.resolve();
      return new Promise<void>(() => undefined);
    },
  });
  await Promise.race([
    reached.promise,
    run.then((result) => {
      throw new Error(`finished before ${point}: ${result.kind}`);
    }),
  ]);
  await h.writeCoordinatorLock(EXITED_PID);
  events.length = 0;
  return readActiveJournal(h.bootstrapDir);
}

function recover(h: EngineHarness, id: MigrationId): Promise<EngineResult> {
  return recoverAutomatic(deps(h, {}), id);
}

function cleanup(
  h: EngineHarness,
  id: MigrationId,
  overrides: Partial<MigrationEngineDeps>,
): Promise<EngineResult> {
  harness = h;
  return cleanupSource(
    h.makeDestinationDeps({ moveTask: windowsMoveTask, ...overrides }),
    { migrationId: id },
  );
}

const launcher = (h: EngineHarness, id: MigrationId): string =>
  join(h.bootstrapDir, `move-${id}.vbs`);

const armed = (id: MigrationId): boolean =>
  scheduler.tasks.has(moveTaskName(id));
const created = (id: MigrationId): string => `/Create ${moveTaskName(id)}`;
const deleted = (id: MigrationId): string => `/Delete ${moveTaskName(id)}`;

function armedXml(id: MigrationId): string {
  const xml = scheduler.tasks.get(moveTaskName(id));
  if (xml === undefined) throw new Error("no task is armed");
  return xml;
}

/** The task and launcher of `id`, as they stand now, to be put back later. */
async function keepTask(
  h: EngineHarness,
  id: MigrationId,
): Promise<() => Promise<void>> {
  const xml = armedXml(id);
  const body = await readFile(launcher(h, id));
  return async () => {
    scheduler.tasks.set(moveTaskName(id), xml);
    await writeFile(launcher(h, id), body);
  };
}

describe.skipIf(process.platform === "win32")(
  "the move's recovery task through a move",
  { timeout: 120_000 },
  () => {
    const scope = harnessScope();

    it("is armed as the last planned step, before the phase advances, and removed after the new folder's host starts", async () => {
      const h = await scope.create();
      const planQuiesce = h.services.planQuiesce.bind(h.services);
      h.services.planQuiesce = () => {
        events.push("plan quiesce");
        return planQuiesce();
      };

      const journal = assertDone(
        await start(h, h.destinationRoot, false, {
          maintenance: {
            run: (input) => {
              if (input.journal.phase === "planned")
                events.push(`maintenance ${input.operation}`);
              return h.maintenance.run(input);
            },
          },
          checkpoint: (point) => {
            // Later writes within the phase reach the same checkpoint.
            if (
              point === "before-journal:quiescing" &&
              !events.includes("advance to quiescing")
            )
              events.push("advance to quiescing");
            return Promise.resolve();
          },
        }),
      );

      expect(events).toEqual([
        "maintenance inventory",
        "plan quiesce",
        created(journal.id),
        "advance to quiescing",
        deleted(journal.id),
      ]);
      expect(h.services.starts).toEqual([hostStartAt(h.destinationRoot)]);
      expect(startsAtDelete).toEqual([1]);
      expect(existsSync(launcher(h, journal.id))).toBe(false);
      expect(armed(journal.id)).toBe(false);
    });

    it.each([
      [
        "a registration that cannot be quiesced",
        false,
        (h: EngineHarness) => {
          h.services.quiesceBlockers = [
            {
              code: "task-not-owned",
              object: h.services.statePath,
              message: "not owned",
            },
          ];
        },
        "task-not-owned",
      ],
      [
        "an unanswered impact review",
        true,
        () => undefined,
        "session-impact-review",
      ],
    ])("is not armed on %s", async (_name, review, arrange, code) => {
      const h = await scope.create();
      arrange(h);

      const result = assertStopped(
        await start(h, h.destinationRoot, review, {}),
      );

      expect(blockerCodes(result)).toEqual([code]);
      expect(readActiveJournal(h.bootstrapDir).phase).toBe("planned");
      expect(scheduler.commands).toEqual([]);
    });

    it.each([
      ["automatic recovery", recover],
      [
        "an explicit rollback",
        (h: EngineHarness) => rollbackMigration(deps(h, {})),
      ],
    ])(
      "is removed when %s discards the plan, leaving the host alone",
      async (_name, discard) => {
        const h = await scope.create();
        const planned = await crashAt(h, "before-journal:quiescing");
        expect(planned.phase).toBe("planned");
        expect(armed(planned.id)).toBe(true);
        expect(existsSync(launcher(h, planned.id))).toBe(true);

        const journal = assertDone(await discard(h, planned.id));

        expect(journal.phase).toBe("rolled-back");
        expect(events).toEqual([deleted(planned.id)]);
        expect(h.services.starts).toEqual([]);
        expect(existsSync(launcher(h, planned.id))).toBe(false);
        expect(await factTree(h.sourceRoot)).toEqual(h.initial.facts);
      },
    );

    it("removes the launcher of a plan whose registration was refused when that plan is discarded", async () => {
      const h = await scope.create();
      scheduler.refuse = "/Create";
      assertStopped(await start(h, h.destinationRoot, false, {}));
      const planned = readActiveJournal(h.bootstrapDir);
      expect(existsSync(launcher(h, planned.id))).toBe(true);
      expect(armed(planned.id)).toBe(false);

      assertDone(await rollbackMigration(deps(h, {})));

      expect(existsSync(launcher(h, planned.id))).toBe(false);
    });

    it("is removed after a rollback lands the old host", async () => {
      const h = await scope.create();

      const result = assertStopped(
        await start(h, h.destinationRoot, false, {
          maintenance: failingRepair(h, () => Promise.resolve()),
        }),
      );

      const journal = readActiveJournal(h.bootstrapDir);
      expect(blockerCodes(result)).toEqual(["move-failed"]);
      await expectRolledBack(h, journal, h.initial);
      expect(events).toEqual([created(journal.id), deleted(journal.id)]);
      expect(h.services.starts).toEqual([hostStartAt(h.sourceRoot)]);
      expect(startsAtDelete).toEqual([1]);
      expect(existsSync(launcher(h, journal.id))).toBe(false);
    });

    it("is kept, and nothing started, when the rollback is refused", async () => {
      const h = await scope.create();

      assertStopped(
        await start(h, h.destinationRoot, false, {
          maintenance: failingRepair(h, () =>
            writeFile(h.services.statePath, "edited outside\n"),
          ),
        }),
      );

      const journal = readActiveJournal(h.bootstrapDir);
      expect(journal.phase).toBe("rollback-requested");
      expect(events).toEqual([created(journal.id)]);
      expect(h.services.starts).toEqual([]);
      expect(armed(journal.id)).toBe(true);
      expect(existsSync(launcher(h, journal.id))).toBe(true);
    });

    it("is kept, and nothing started, when activation fails", async () => {
      const h = await scope.create();

      assertStopped(
        await start(h, h.destinationRoot, false, {
          checkpoint: async (point) => {
            if (point === "after-journal:activated")
              await writeFile(h.services.statePath, "edited outside\n");
          },
        }),
      );

      const journal = readActiveJournal(h.bootstrapDir);
      expect(journal.phase).toBe("activated");
      expect(events).toEqual([created(journal.id)]);
      expect(h.services.starts).toEqual([]);
      expect(armed(journal.id)).toBe(true);
      expect(existsSync(launcher(h, journal.id))).toBe(true);
    });

    it("lands a completed move whose host was never started, with no interruption record", async () => {
      const h = await scope.create();
      const complete = await dieAfterTerminal(h, "after-journal:complete", {});
      expect(armed(complete.id)).toBe(true);

      const journal = assertDone(await recover(h, complete.id));

      expect(journal).toEqual(complete);
      expect(h.services.starts).toEqual([hostStartAt(h.destinationRoot)]);
      expect(events).toEqual([deleted(complete.id)]);
      expect(startsAtDelete).toEqual([1]);
      expect(existsSync(launcher(h, complete.id))).toBe(false);
      expect(readMoveReason(h.bootstrapDir, complete.id)).toBeNull();
    });

    it("lands and removes itself when it finds a rolled-back move whose host was never started", async () => {
      const h = await scope.create();
      const rolledBack = await dieAfterTerminal(
        h,
        "after-journal:rolled-back",
        { maintenance: failingRepair(h, () => Promise.resolve()) },
      );

      assertDone(await recover(h, rolledBack.id));

      expect(h.services.starts).toEqual([hostStartAt(h.sourceRoot)]);
      expect(events).toEqual([deleted(rolledBack.id)]);
      expect(existsSync(launcher(h, rolledBack.id))).toBe(false);
    });

    it("sweeps the launcher a finished move left without a task, starting nothing", async () => {
      const h = await scope.create();
      const complete = await dieAfterTerminal(h, "after-journal:complete", {});
      scheduler.tasks.delete(moveTaskName(complete.id));

      assertDone(await recover(h, complete.id));

      expect(existsSync(launcher(h, complete.id))).toBe(false);
      expect(h.services.starts).toEqual([]);
      expect(events).toEqual([]);
    });

    it("run for an earlier, finished move deletes only itself and leaves the later move's journal, task and host alone", async () => {
      const h = await scope.create();
      const restore: (() => Promise<void>)[] = [];
      assertStopped(
        await start(h, h.destinationRoot, false, {
          maintenance: failingRepair(h, async () => {
            restore.push(
              await keepTask(h, readActiveJournal(h.bootstrapDir).id),
            );
          }),
        }),
      );
      const earlier = readActiveJournal(h.bootstrapDir);
      const crash = crashAtCheckpoint({
        target: "before-journal:quiescing",
        occurrence: 1,
        normalize: h.normalizeCheckpoint,
      });
      await expectCrash(
        h,
        start(h, join(h.destinationParent, "second"), false, {
          checkpoint: crash.checkpoint,
        }),
        crash,
      );
      const later = readActiveJournal(h.bootstrapDir);
      expect(later.id).not.toBe(earlier.id);
      expect(restore).toHaveLength(1);
      for (const putBack of restore) await putBack();
      const laterXml = armedXml(later.id);
      const startsBefore = [...h.services.starts];
      events.length = 0;

      const journal = assertDone(await recover(h, earlier.id));

      expect(journal).toEqual(earlier);
      expect(events).toEqual([deleted(earlier.id)]);
      expect(existsSync(launcher(h, earlier.id))).toBe(false);
      expect(h.services.starts).toEqual(startsBefore);
      expect(readActiveJournal(h.bootstrapDir)).toEqual(later);
      expect(armedXml(later.id)).toBe(laterXml);
      expect(existsSync(launcher(h, later.id))).toBe(true);
      expect(readMoveReason(h.bootstrapDir, later.id)).toBeNull();
    });

    it("is removed by cleanup, under the lock, before any source content is deleted", async () => {
      const h = await scope.create();
      const done = await dieAfterTerminal(h, "after-journal:complete", {});

      assertDone(
        await cleanup(h, done.id, {
          checkpoint: (point) => {
            if (
              point === "before-cleanup-delete" &&
              !events.includes("delete source content")
            )
              events.push("delete source content");
            return Promise.resolve();
          },
        }),
      );

      expect(events).toEqual([deleted(done.id), "delete source content"]);
      expect(existsSync(launcher(h, done.id))).toBe(false);
    });

    it("is removed by a resumed cleanup whose source is already gone, before it records completion", async () => {
      const h = await scope.create();
      const done = await dieAfterTerminal(h, "after-journal:complete", {});
      const putBack = await keepTask(h, done.id);
      const crash = crashAtCheckpoint({
        target: "before-journal:complete",
        occurrence: 1,
        normalize: h.normalizeCheckpoint,
      });
      await expectCrash(
        h,
        cleanup(h, done.id, { checkpoint: crash.checkpoint }),
        crash,
      );
      expect(existsSync(h.sourceRoot)).toBe(false);
      expect(readActiveJournal(h.bootstrapDir).phase).toBe("cleaning");
      await putBack();
      events.length = 0;
      const atCompletion: boolean[][] = [];

      const journal = assertDone(
        await cleanup(h, done.id, {
          checkpoint: (point) => {
            if (point === "before-journal:complete")
              atCompletion.push([
                armed(done.id),
                existsSync(launcher(h, done.id)),
              ]);
            return Promise.resolve();
          },
        }),
      );

      expect(journal.phase).toBe("complete");
      expect(events).toEqual([deleted(done.id)]);
      expect(atCompletion).toEqual([[false, false]]);
    });

    it("keeps the task, launcher and source when cleanup cannot remove the task", async () => {
      const h = await scope.create();
      const done = await dieAfterTerminal(h, "after-journal:complete", {});
      scheduler.refuse = "/Delete";

      const result = assertStopped(await cleanup(h, done.id, {}));

      expect(blockerCodes(result)).toEqual(["move-task-delete-failed"]);
      expect(readActiveJournal(h.bootstrapDir)).toEqual(done);
      expect(await factTree(h.sourceRoot)).toEqual(h.initial.facts);
      expect(armed(done.id)).toBe(true);
      expect(existsSync(launcher(h, done.id))).toBe(true);
    });

    it.each([
      [
        "is still running",
        (h: EngineHarness) => h.probe.alive.add(OTHER_PID),
        "coordinator-held",
      ],
      [
        "cannot be proven gone",
        (h: EngineHarness) => h.probe.indeterminate.add(OTHER_PID),
        "coordinator-ambiguous",
      ],
    ])(
      "changes and starts nothing while the lock's holder %s",
      async (_name, report, code) => {
        const h = await scope.create();
        const switched = await crashAt(h, "after-journal:switched");
        await h.writeCoordinatorLock(OTHER_PID);
        report(h);
        const xml = armedXml(switched.id);

        const result = assertStopped(await recover(h, switched.id));

        expect(blockerCodes(result)).toEqual([code]);
        expect(readActiveJournal(h.bootstrapDir)).toEqual(switched);
        expect(armedXml(switched.id)).toBe(xml);
        expect(readMoveReason(h.bootstrapDir, switched.id)).toBeNull();
        expect(h.services.starts).toEqual([]);
        expect(events).toEqual([]);
      },
    );

    it("rolls back a move whose coordinator exited before activation, then starts the old host", async () => {
      const h = await scope.create();
      const switched = await crashAt(h, "after-journal:switched");

      const journal = assertDone(await recover(h, switched.id));

      await expectRolledBack(h, journal, h.initial);
      expect(journal.rollbackFromPhase).toBe("switched");
      expect(h.services.starts).toEqual([hostStartAt(h.sourceRoot)]);
      expect(events).toEqual([deleted(switched.id)]);
      expect(startsAtDelete).toEqual([1]);
      expect(readMoveReason(h.bootstrapDir, switched.id)).toEqual(INTERRUPTED);
    });

    it("finishes a move whose coordinator exited at activation, then starts the new host", async () => {
      const h = await scope.create();
      const activated = await crashAt(h, "after-journal:activated");
      expect(activated.phase).toBe("activated");

      const journal = assertDone(await recover(h, activated.id));

      await expectCompleted(h, journal, h.initial);
      expect(h.services.starts).toEqual([hostStartAt(h.destinationRoot)]);
      expect(events).toEqual([deleted(activated.id)]);
      expect(startsAtDelete).toEqual([1]);
      expect(readMoveReason(h.bootstrapDir, activated.id)).toBeNull();
    });
  },
);
