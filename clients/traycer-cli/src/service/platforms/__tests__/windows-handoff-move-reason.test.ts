import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { MigrationId } from "@traycer/protocol/config/data-migration-contracts";
import { resolveDataRoot } from "@traycer/protocol/config/data-root";
import type { RunResult } from "../../process-runner";

// The worker that runs a handed-off command records a failure thrown before the
// command's own body ran. For a move that is the move's own reason, which
// `traycer data status` shows from the real journal; a move never writes the
// host-status record. Only the process runner, the image and the home are
// faked; the worker, the engine's reason writer and the status command are real.

const world = vi.hoisted(() => ({
  home: "",
  waitFails: null as Error | null,
  afterRename: null as ((claimed: string) => Promise<void>) | null,
  /** From now on the data folder resolves to somewhere else. */
  rootMoved: false,
  resultWriteFails: false,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => world.home };
});
vi.mock("../../home-binding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      platform: "win32" as NodeJS.Platform,
      processHome: () => world.home,
      accountHome: () => world.home,
    },
  };
});
vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/data-root")>();
  return {
    ...actual,
    resolveDataRoot: (...args: Parameters<typeof actual.resolveDataRoot>) => {
      const resolution = actual.resolveDataRoot(...args);
      return world.rootMoved
        ? { ...resolution, root: "D:\\Elsewhere" }
        : resolution;
    },
  };
});
vi.mock("../../process-runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../process-runner")>();
  const ok = (stdout: string): RunResult => ({
    stdout,
    stderr: "",
    exitCode: 0,
  });
  return {
    ...actual,
    runCommand: (command: string, args: readonly string[]) => {
      if (command === "powershell.exe")
        // The worker's own snapshot: a root, with no slot process alive.
        return Promise.resolve(
          ok(
            JSON.stringify([
              {
                ProcessId: process.pid,
                ParentProcessId: 0,
                ClaimedParentProcessId: 0,
                Created: 50,
                Slot: false,
                CallerStartIdentity: null,
              },
            ]),
          ),
        );
      const script = Buffer.from(
        args[args.indexOf("-EncodedCommand") + 1] ?? "",
        "base64",
      ).toString("utf16le");
      if (/if \(\$true\) \{/u.test(script)) {
        if (world.waitFails !== null) return Promise.reject(world.waitFails);
        return Promise.resolve(ok("gone"));
      }
      if (script.includes("TraycerJobProbe"))
        return Promise.resolve(ok("outside:133500000000000000"));
      return Promise.reject(new Error(`unexpected process ${command}`));
    },
  };
});
vi.mock("../../../store/windows-cli-entry-image", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../store/windows-cli-entry-image")
    >();
  return {
    ...actual,
    windowsCliEntryImage: () => ({
      path: "C:\\Program Files\\Traycer\\traycer.exe",
      sha256: "a".repeat(64),
    }),
  };
});
vi.mock("../../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../logger")>();
  return { ...actual, createCliLogger: () => actual.noopLogger };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      if (world.resultWriteFails && String(args[0]).includes(".result.json."))
        throw new Error("result denied");
      return actual.writeFile(...args);
    },
    rename: async (from: string, to: string) => {
      await actual.rename(from, to);
      if (to.endsWith(".claimed.json")) await world.afterRename?.(to);
    },
  };
});

import { config } from "../../../config";
import { dataStatus } from "../../../data-migration/commands/data-status";
import type {
  DataCommandDeps,
  DataCommandIo,
} from "../../../data-migration/commands/data-command-types";
import type { DataRootAvailability } from "../../../data-migration/commands/data-availability";
import { readMoveReason } from "../../../data-migration/engine/move-reason";
import { startMigration } from "../../../data-migration/engine/migration-engine";
import {
  FakeMoveTask,
  FakeProcessProbe,
  harnessScope,
  readActiveJournal,
  type EngineHarness,
} from "../../../data-migration/engine/__tests__/engine-fixtures";
import { CLI_ERROR_CODES, cliError } from "../../../runner/errors";
import { serviceLabelFor } from "../../label";
import type {
  WindowsHandoffOutcome,
  WindowsHandoffRequest,
} from "../../windows-handoff-record";
import { runWindowsHostStopWorker } from "../windows-handoff";

const label = serviceLabelFor(config.environment);
const ENABLED: DataRootAvailability = {
  win32: { init: true, migrate: true },
  posix: { init: true, migrate: true },
};
const FIXED = "Traycer could not start the command. Run it again.";
const FAILED: WindowsHandoffOutcome = {
  exitCode: 1,
  error: null,
  data: null,
  text: ["it did not work"],
};

class RecordingIo implements DataCommandIo {
  readonly json = false;
  readonly interactive = false;
  note(): void {
    return undefined;
  }
  progress(): void {
    return undefined;
  }
  confirm(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

describe.skipIf(process.platform === "win32")(
  "the worker's record of a failure before the command's body ran",
  { timeout: 120_000 },
  () => {
    const scope = harnessScope();

    /** A move handed off while `planned`, as the foreground leaves it. */
    async function plannedMove(): Promise<{
      harness: EngineHarness;
      id: MigrationId;
      request: Extract<WindowsHandoffRequest, { kind: "move" }>;
    }> {
      const harness = await scope.create();
      world.home = harness.home;
      world.waitFails = null;
      world.afterRename = null;
      world.rootMoved = false;
      world.resultWriteFails = false;
      const requests: Extract<WindowsHandoffRequest, { kind: "move" }>[] = [];
      await startMigration(
        harness.makeDeps({
          moveTask: new FakeMoveTask(harness.services),
          handoffMove: (request, sourceRoot) => {
            expect(sourceRoot).toBe(harness.sourceRoot);
            requests.push(request);
            return Promise.resolve({ wait: null });
          },
        }),
        {
          destination: harness.destinationRoot,
          acceptedSessionImpactDigest: null,
          reviewImpact: false,
        },
      );
      const journal = readActiveJournal(harness.bootstrapDir);
      expect(journal.phase).toBe("planned");
      const request = requests[0];
      expect(requests).toHaveLength(1);
      if (request === undefined) throw new Error("Move was not handed off");
      expect(request.id).toBe(journal.id);
      expect(request.revision).toBe(journal.revision);
      return { harness, id: journal.id, request };
    }

    function pendingPath(harness: EngineHarness, id: string): string {
      return join(harness.bootstrapDir, `handoff-${label.id}-${id}.json`);
    }

    async function publish(
      harness: EngineHarness,
      id: string,
      request: WindowsHandoffRequest,
      dataRoot: string,
    ): Promise<void> {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        pendingPath(harness, id),
        JSON.stringify({
          request,
          profile: harness.home,
          dataRoot,
          slot: label.devSlot,
          imageSha256: "a".repeat(64),
          callerPid: process.pid,
          callerStartIdentity: "133500000000000000",
          mode: "exit",
        }),
      );
    }

    const homeRoot = (harness: EngineHarness): string =>
      resolveDataRoot(harness.home, "win32").root;

    const hostStatusFile = (harness: EngineHarness): string =>
      join(harness.bootstrapDir, `handoff-failure-${label.id}.json`);

    /** The move's reason as `traycer data status` shows it, through the real command. */
    async function statusText(harness: EngineHarness): Promise<string> {
      const deps: DataCommandDeps = {
        homeDir: harness.home,
        platform: "posix",
        env: {},
        availability: ENABLED,
        probe: new FakeProcessProbe(),
        engine: () => harness.makeDeps({}),
        signal: new AbortController().signal,
        io: new RecordingIo(),
      };
      const outcome = await dataStatus(deps);
      if (outcome.status !== "ok") throw new Error(outcome.message);
      return outcome.text.join("\n");
    }

    const WORKER_ID = "77777777-7777-4777-8777-777777777777";

    it("a move whose claimed bytes change before it runs: its own reason, shown by data status, with the journal still planned", async () => {
      const { harness, id, request } = await plannedMove();
      await publish(harness, WORKER_ID, request, homeRoot(harness));
      world.afterRename = async (claimed) => {
        const { writeFile } = await import("node:fs/promises");
        await writeFile(claimed, "{}");
      };
      const executed: WindowsHandoffRequest[] = [];

      const exit = await runWindowsHostStopWorker(WORKER_ID, (request) => {
        executed.push(request);
        return Promise.resolve({ ...FAILED, exitCode: 0 });
      });

      expect(exit).toBe(1);
      expect(executed).toEqual([]);
      expect(
        JSON.parse(
          await readFile(
            join(harness.bootstrapDir, `move-reason-${id}.json`),
            "utf8",
          ),
        ),
      ).toEqual({
        code: "move-handoff-refused",
        message: FIXED,
        digest: null,
      });
      expect(existsSync(hostStatusFile(harness))).toBe(false);
      expect(readActiveJournal(harness.bootstrapDir).phase).toBe("planned");
      expect(await statusText(harness)).toContain(FIXED);
    });

    it("a move whose recorded data folder differs is refused by the proof before the claim: nothing was changed, no reason", async () => {
      const { harness, id, request } = await plannedMove();
      await publish(harness, WORKER_ID, request, "D:\\Elsewhere");

      const exit = await runWindowsHostStopWorker(WORKER_ID, () =>
        Promise.resolve(FAILED),
      );

      // The data folder is proved before the claim, so nothing was claimed or run.
      expect(exit).toBe(1);
      expect(readMoveReason(harness.bootstrapDir, id)).toBeNull();
      expect(existsSync(pendingPath(harness, WORKER_ID))).toBe(true);
      expect(existsSync(hostStatusFile(harness))).toBe(false);
    });

    it("a move whose data folder changes after the claim: its own reason names the data folder", async () => {
      const { harness, id, request } = await plannedMove();
      await publish(harness, WORKER_ID, request, homeRoot(harness));
      // After the claim, the configured data folder resolves somewhere else.
      world.afterRename = () => {
        world.rootMoved = true;
        return Promise.resolve();
      };

      await runWindowsHostStopWorker(WORKER_ID, () => Promise.resolve(FAILED));

      expect(readMoveReason(harness.bootstrapDir, id)).toEqual({
        code: "move-handoff-refused",
        message: "Traycer's data folder changed. Run the command again.",
        digest: null,
      });
      expect(existsSync(hostStatusFile(harness))).toBe(false);
    });

    it("keeps the move reason when publishing the wait result fails", async () => {
      const { harness, id, request } = await plannedMove();
      await publish(harness, WORKER_ID, request, homeRoot(harness));
      const pending = pendingPath(harness, WORKER_ID);
      const { writeFile } = await import("node:fs/promises");
      const record = JSON.parse(await readFile(pending, "utf8"));
      await writeFile(pending, JSON.stringify({ ...record, mode: "wait" }));
      world.afterRename = () => {
        world.rootMoved = true;
        return Promise.resolve();
      };
      world.resultWriteFails = true;
      await expect(
        runWindowsHostStopWorker(WORKER_ID, () => Promise.resolve(FAILED)),
      ).rejects.toThrow("result denied");
      expect(readMoveReason(harness.bootstrapDir, id)).toEqual({
        code: "move-handoff-refused",
        message: "Traycer's data folder changed. Run the command again.",
        digest: null,
      });
      expect(await statusText(harness)).toContain(
        "Traycer's data folder changed.",
      );
      expect(existsSync(hostStatusFile(harness))).toBe(false);
    });

    it("a move whose body throws: no reason and no host-status record from the worker", async () => {
      const { harness, id, request } = await plannedMove();
      await publish(harness, WORKER_ID, request, homeRoot(harness));

      const execute = vi.fn(() =>
        Promise.reject(
          cliError({
            code: CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED,
            message: "The move stopped.",
            details: null,
            exitCode: 1,
          }),
        ),
      );
      const exit = await runWindowsHostStopWorker(WORKER_ID, execute);

      expect(exit).toBe(1);
      expect(execute).toHaveBeenCalledWith(request);
      expect(readMoveReason(harness.bootstrapDir, id)).toBeNull();
      expect(existsSync(hostStatusFile(harness))).toBe(false);
    });

    it("a move whose body returns exit 1: neither record", async () => {
      const { harness, id, request } = await plannedMove();
      await publish(harness, WORKER_ID, request, homeRoot(harness));

      const execute = vi.fn(() => Promise.resolve(FAILED));
      const exit = await runWindowsHostStopWorker(WORKER_ID, execute);

      expect(exit).toBe(1);
      expect(execute).toHaveBeenCalledWith(request);
      expect(readMoveReason(harness.bootstrapDir, id)).toBeNull();
      expect(existsSync(hostStatusFile(harness))).toBe(false);
    });

    it("a move whose caller-exit wait fails with a CliError before the body: that error's own message", async () => {
      const { harness, id, request } = await plannedMove();
      await publish(harness, WORKER_ID, request, homeRoot(harness));
      world.waitFails = cliError({
        code: CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED,
        message: "A different move is running.",
        details: null,
        exitCode: 1,
      });

      await runWindowsHostStopWorker(WORKER_ID, () => Promise.resolve(FAILED));

      expect(readMoveReason(harness.bootstrapDir, id)).toEqual({
        code: "move-handoff-refused",
        message: "A different move is running.",
        digest: null,
      });
      expect(existsSync(hostStatusFile(harness))).toBe(false);
    });

    it("a move whose caller-exit wait fails with a plain error holding a path: the fixed sentence, never the path", async () => {
      const { harness, id, request } = await plannedMove();
      await publish(harness, WORKER_ID, request, homeRoot(harness));
      world.waitFails = new Error("C:\\Users\\private-person\\x.lock is busy");

      await runWindowsHostStopWorker(WORKER_ID, () => Promise.resolve(FAILED));

      expect(readMoveReason(harness.bootstrapDir, id)).toEqual({
        code: "move-handoff-refused",
        message: FIXED,
        digest: null,
      });
    });

    it("a host command refused by the data-folder proof after the claim: that proof's own message, in the host-status record only", async () => {
      const { harness, id } = await plannedMove();
      await publish(
        harness,
        WORKER_ID,
        {
          kind: "host",
          command: "host restart",
          args: ["host", "restart"],
          cwd: "C:\\work",
        },
        homeRoot(harness),
      );
      world.afterRename = () => {
        world.rootMoved = true;
        return Promise.resolve();
      };

      await runWindowsHostStopWorker(WORKER_ID, () => Promise.resolve(FAILED));

      expect(
        JSON.parse(await readFile(hostStatusFile(harness), "utf8")),
      ).toEqual({
        command: "host restart",
        message: "Traycer's data folder changed. Run the command again.",
      });
      expect(readMoveReason(harness.bootstrapDir, id)).toBeNull();
    });
  },
);
