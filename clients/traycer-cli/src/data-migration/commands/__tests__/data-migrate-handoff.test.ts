import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sessionImpactDigest,
  type SessionImpact,
  type Sha256Digest,
} from "@traycer/protocol/config/data-migration-contracts";
import { CLI_ERROR_CODES, cliError } from "../../../runner/errors";
import type { WindowsHostStopHandoff } from "../../../service/windows-host-stop";
import type { MigrationEngineDeps } from "../../engine/engine-deps";
import { startMigration } from "../../engine/migration-engine";
import { engineBlocker } from "../../engine/engine-types";
import { readMoveReason, recordMoveReason } from "../../engine/move-reason";

const production = vi.hoisted(() => ({
  deps: null as (() => unknown) | null,
}));
vi.mock("../../engine/engine-deps", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../engine/engine-deps")>();
  return {
    ...actual,
    productionMigrationEngineDeps: () => {
      if (production.deps === null) throw new Error("no deps installed");
      return production.deps();
    },
  };
});

import {
  assertStopped,
  crashAtCheckpoint,
  expectCompleted,
  expectCrash,
  expectRolledBack,
  FakeMoveTask,
  FakeProcessProbe,
  freshContextImpact,
  harnessScope,
  hostStartAt,
  readActiveJournal,
  type EngineHarness,
} from "../../engine/__tests__/engine-fixtures";
import type { DataRootAvailability } from "../data-availability";
import type {
  DataCommandDeps,
  DataCommandIo,
  DataCommandOutcome,
} from "../data-command-types";
import { dataMigrate, runHandedOffDataMove } from "../data-migrate";
import { dataRecover } from "../data-recover";

const ENABLED: DataRootAvailability = {
  win32: { init: true, migrate: true },
  posix: { init: true, migrate: true },
};

class ScriptedIo implements DataCommandIo {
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

function commandDeps(
  harness: EngineHarness,
  overrides: Partial<MigrationEngineDeps>,
): DataCommandDeps {
  return {
    homeDir: harness.home,
    platform: "posix",
    env: {},
    availability: ENABLED,
    probe: new FakeProcessProbe(),
    engine: () => harness.makeDeps(overrides),
    signal: new AbortController().signal,
    io: new ScriptedIo(),
  };
}

function errorOf(
  outcome: DataCommandOutcome,
): Extract<DataCommandOutcome, { status: "error" }> {
  if (outcome.status !== "error")
    throw new Error(`expected an error, got ok: ${outcome.text.join(" | ")}`);
  return outcome;
}

function okOf(
  outcome: DataCommandOutcome,
): Extract<DataCommandOutcome, { status: "ok" }> {
  if (outcome.status !== "ok")
    throw new Error(`expected ok, got ${outcome.code}: ${outcome.message}`);
  return outcome;
}

const START = { dryRun: false, acceptSessionImpact: null };
const RECOVER = {
  rollback: false,
  yes: false,
  restoreRecord: false,
  automatic: null,
  acceptSessionImpact: null,
};
const IMPACT: SessionImpact[] = [freshContextImpact("s1")];
const HAND_OFF_TEXT =
  "Traycer will move your data. This terminal will close, and Traycer will start again. Check the result with `traycer data status`.";

describe.skipIf(process.platform === "win32")(
  "traycer data migrate, handed to a worker",
  { timeout: 120_000 },
  () => {
    const scope = harnessScope();

    function digestOf(harness: EngineHarness): Sha256Digest {
      return sessionImpactDigest({
        version: 1,
        sourceRoot: harness.sourceRoot,
        destinationRoot: harness.destinationRoot,
        sessions: IMPACT,
      });
    }

    describe("in the foreground", () => {
      it("says the terminal will close and where to look, and leaves the move planned for the worker", async () => {
        const harness = await scope.create();
        const handoffMove = vi.fn(() =>
          Promise.resolve<WindowsHostStopHandoff | null>(true),
        );

        const outcome = okOf(
          await dataMigrate(commandDeps(harness, { handoffMove }), {
            ...START,
            to: harness.destinationRoot,
            yes: true,
          }),
        );

        const journal = readActiveJournal(harness.bootstrapDir);
        expect(outcome.data).toEqual({
          migrationId: journal.id,
          handedOff: true,
        });
        expect(outcome.text).toEqual([HAND_OFF_TEXT]);
        expect(journal.phase).toBe("planned");
        expect(harness.services.stopCalls).toBe(0);
        expect(harness.gate()).toEqual({ kind: "open", generation: null });
      });

      it("carries the digest the person accepted to the worker", async () => {
        const harness = await scope.create();
        harness.maintenance.impacts = () => IMPACT;
        const handoffMove = vi.fn(() =>
          Promise.resolve<WindowsHostStopHandoff | null>(true),
        );
        const digest = digestOf(harness);

        okOf(
          await dataMigrate(commandDeps(harness, { handoffMove }), {
            ...START,
            to: harness.destinationRoot,
            yes: true,
            acceptSessionImpact: digest,
          }),
        );

        expect(handoffMove).toHaveBeenCalledTimes(1);
        expect(handoffMove).toHaveBeenCalledWith(
          expect.objectContaining({ kind: "move", acceptedDigest: digest }),
          harness.sourceRoot,
        );
      });

      it("goes on and finishes here when no hand-off is needed", async () => {
        const harness = await scope.create();
        const handoffMove = vi.fn(() =>
          Promise.resolve<WindowsHostStopHandoff | null>(null),
        );

        const outcome = okOf(
          await dataMigrate(commandDeps(harness, { handoffMove }), {
            ...START,
            to: harness.destinationRoot,
            yes: true,
          }),
        );

        expect(outcome.data).toMatchObject({ phase: "complete" });
        await expectCompleted(
          harness,
          readActiveJournal(harness.bootstrapDir),
          harness.initial,
        );
      });

      it("refuses, naming the hand-off, discards the plan and stops nothing when the hand-off is refused", async () => {
        const harness = await scope.create();
        const message =
          "Traycer could not continue this command outside the terminal. Nothing was stopped. Run the command again.";
        const handoffMove = vi.fn(() =>
          Promise.reject<WindowsHostStopHandoff | null>(
            cliError({
              code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
              message,
              details: null,
              exitCode: 1,
            }),
          ),
        );

        const outcome = errorOf(
          await dataMigrate(commandDeps(harness, { handoffMove }), {
            ...START,
            to: harness.destinationRoot,
            yes: true,
          }),
        );

        const journal = readActiveJournal(harness.bootstrapDir);
        expect(outcome.details).toMatchObject({
          reason: "blocked",
          blockers: [
            { code: "move-handoff-refused", object: journal.id, message },
          ],
        });
        expect(outcome.text.join("\n")).toContain(message);
        expect(journal.phase).toBe("rolled-back");
        expect(journal.rollbackFromPhase).toBeNull();
        expect(harness.services.stopCalls).toBe(0);
        expect(harness.services.starts).toEqual([]);
        await expectRolledBack(harness, journal, harness.initial);
      });
    });

    describe("data recover resuming at quiescing", () => {
      it("hands the move off before applying its ledger, and says so", async () => {
        const harness = await scope.create();
        const crash = crashAtCheckpoint({
          target: "after-journal:quiescing",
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
        const handoffMove = vi.fn(() =>
          Promise.resolve<WindowsHostStopHandoff | null>(true),
        );

        const outcome = okOf(
          await dataRecover(commandDeps(harness, { handoffMove }), RECOVER),
        );

        expect(outcome.text).toEqual([HAND_OFF_TEXT]);
        expect(outcome.data).toMatchObject({ handedOff: true });
        expect(harness.services.stopCalls).toBe(0);
        expect(readActiveJournal(harness.bootstrapDir).phase).toBe("quiescing");
      });
    });

    describe("the worker's entry, runHandedOffDataMove", () => {
      afterEach(() => {
        production.deps = null;
        vi.restoreAllMocks();
      });

      async function plannedHandoff(harness: EngineHarness) {
        const handoffMove = vi.fn<
          NonNullable<MigrationEngineDeps["handoffMove"]>
        >(() => Promise.resolve(true));
        await dataMigrate(commandDeps(harness, { handoffMove }), {
          ...START,
          to: harness.destinationRoot,
          yes: true,
        });
        const request = handoffMove.mock.calls[0]?.[0];
        if (request === undefined) throw new Error("not handed off");
        return request;
      }

      it("finishes the move, reports it as the worker's outcome, and never hands off again", async () => {
        const harness = await scope.create();
        const request = await plannedHandoff(harness);
        const handoffMove = vi.fn(() =>
          Promise.resolve<WindowsHostStopHandoff | null>(true),
        );
        const moveTask = new FakeMoveTask(harness.services);
        production.deps = () => harness.makeDeps({ moveTask, handoffMove });

        const outcome = await runHandedOffDataMove(request);

        const journal = readActiveJournal(harness.bootstrapDir);
        expect(handoffMove).not.toHaveBeenCalled();
        expect(journal.phase).toBe("complete");
        expect(outcome).toEqual({ exitCode: 0 });
        expect(harness.services.starts).toEqual([
          hostStartAt(harness.destinationRoot),
        ]);
        expect([...moveTask.armed]).toEqual([]);
      });

      it("a stale same-id worker cannot publish a refusal over a completed move", async () => {
        const harness = await scope.create();
        const request = await plannedHandoff(harness);
        production.deps = () =>
          harness.makeDeps({ moveTask: new FakeMoveTask(harness.services) });
        const first = await runHandedOffDataMove(request);
        expect(first.exitCode).toBe(0);
        const completed = readActiveJournal(harness.bootstrapDir);
        expect(completed.phase).toBe("complete");
        expect(readMoveReason(harness.bootstrapDir, request.id)).toBeNull();

        const stale = await runHandedOffDataMove(request);

        expect(stale.exitCode).toBe(1);
        expect(readActiveJournal(harness.bootstrapDir)).toEqual(completed);
        expect(readMoveReason(harness.bootstrapDir, request.id)).toBeNull();
      });

      it("records a blocker refusal and rolls back the move", async () => {
        const harness = await scope.create();
        const request = await plannedHandoff(harness);
        harness.census.result = {
          kind: "users",
          users: [{ pid: 555, name: "zsh", evidence: "cwd" }],
        };
        production.deps = () => harness.makeDeps({});

        const outcome = await runHandedOffDataMove(request);

        const journal = readActiveJournal(harness.bootstrapDir);
        expect(outcome.exitCode).toBe(1);
        expect(readMoveReason(harness.bootstrapDir, journal.id)?.code).toBe(
          "process-using-data-folder",
        );
        expect(journal.phase).toBe("rolled-back");
        expect(harness.services.starts).toEqual([
          hostStartAt(harness.sourceRoot),
        ]);
      });

      describe("a refusal before the engine ran records the move's own reason", () => {
        it("a journal whose revision differs from the request's", async () => {
          const harness = await scope.create();
          const request = await plannedHandoff(harness);
          production.deps = () => harness.makeDeps({});

          const outcome = await runHandedOffDataMove({
            ...request,
            revision: request.revision + 1,
          });

          expect(readMoveReason(harness.bootstrapDir, request.id)).toBeNull();
          expect(outcome.exitCode).toBe(1);
          expect(readActiveJournal(harness.bootstrapDir).phase).toBe("planned");
        });

        it("records a precondition refusal for the still-active matching revision", async () => {
          const harness = await scope.create();
          const request = await plannedHandoff(harness);
          await harness.admitThisProcess();
          production.deps = () => harness.makeDeps({});
          const outcome = await runHandedOffDataMove(request);
          expect(outcome.exitCode).toBe(1);
          expect(
            readMoveReason(harness.bootstrapDir, request.id),
          ).toMatchObject({
            code: "move-handoff-refused",
            message: expect.any(String),
          });
          expect(readActiveJournal(harness.bootstrapDir).phase).toBe("planned");
        });

        it("a reason already on record for the move is kept, byte for byte", async () => {
          const harness = await scope.create();
          const request = await plannedHandoff(harness);
          await recordMoveReason(
            harness.bootstrapDir,
            request.id,
            engineBlocker("busy-source", request.id, "a store is busy"),
          );
          const path = join(
            harness.bootstrapDir,
            `move-reason-${request.id}.json`,
          );
          const before = await readFile(path);
          await harness.admitThisProcess();
          production.deps = () => harness.makeDeps({});

          const outcome = await runHandedOffDataMove(request);

          expect(outcome.exitCode).toBe(1);
          expect(await readFile(path)).toEqual(before);
        });

        it("a refusal after the engine ran (the session impact changed): the engine's own reason, nothing extra", async () => {
          const harness = await scope.create();
          const request = await plannedHandoff(harness);
          harness.maintenance.impacts = () => [freshContextImpact("s1")];
          production.deps = () => harness.makeDeps({});

          const outcome = await runHandedOffDataMove(request);

          expect(outcome.exitCode).toBe(1);
          expect(
            readMoveReason(harness.bootstrapDir, request.id),
          ).toMatchObject({ code: "session-impact-changed" });
          expect(
            (await readdir(harness.bootstrapDir)).filter((name) =>
              name.startsWith("move-reason-"),
            ),
          ).toEqual([`move-reason-${request.id}.json`]);
        });
      });
    });
  },
);
