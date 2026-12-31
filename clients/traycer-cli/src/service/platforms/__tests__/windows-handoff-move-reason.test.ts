import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MigrationId } from "@traycer/protocol/config/data-migration-contracts";
import { resolveDataRoot } from "@traycer/protocol/config/data-root";
import type { RunResult } from "../../process-runner";
import type {
  DataCommandDeps,
  DataCommandIo,
} from "../../../data-migration/commands/data-command-types";
import type { DataRootAvailability } from "../../../data-migration/commands/data-availability";

// The worker and move-reason writer are real; only Windows process evidence is faked.

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const world = vi.hoisted(() => ({
  home: "",
  afterRename: null as ((claimed: string) => Promise<void>) | null,
}));
const production = vi.hoisted(() => ({
  deps: null as (() => unknown) | null,
}));
vi.mock(
  "../../../data-migration/engine/engine-deps",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../data-migration/engine/engine-deps")
      >();
    return {
      ...actual,
      productionMigrationEngineDeps: () => {
        if (production.deps === null)
          throw new Error("no migration deps installed");
        return production.deps();
      },
    };
  },
);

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
        return Promise.resolve(ok("gone"));
      }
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
    rename: async (from: string, to: string) => {
      await actual.rename(from, to);
      if (to.endsWith(".claimed.json")) await world.afterRename?.(to);
    },
  };
});

import { config } from "../../../config";
import { dataStatus } from "../../../data-migration/commands/data-status";
import { runHandedOffDataMove } from "../../../data-migration/commands/data-migrate";
import { readMoveReason } from "../../../data-migration/engine/move-reason";
import { startMigration } from "../../../data-migration/engine/migration-engine";
import {
  FakeMoveTask,
  FakeProcessProbe,
  harnessScope,
  readActiveJournal,
  type EngineHarness,
} from "../../../data-migration/engine/__tests__/engine-fixtures";
import { serviceLabelFor } from "../../label";
import type {
  WindowsHandoffOutcome,
  WindowsHandoffRequest,
} from "../../windows-handoff-record";
import { runWindowsHostStopWorker } from "../windows-handoff";

const label = serviceLabelFor(config.environment);
const FIXED = "Traycer could not start the command. Run it again.";
const FAILED: WindowsHandoffOutcome = { exitCode: 1 };
const ENABLED: DataRootAvailability = {
  win32: { init: true, migrate: true },
  posix: { init: true, migrate: true },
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

    afterEach(() => {
      production.deps = null;
    });

    /** A move handed off while `planned`, as the foreground leaves it. */
    async function plannedMove(): Promise<{
      harness: EngineHarness;
      id: MigrationId;
      request: Extract<WindowsHandoffRequest, { kind: "move" }>;
    }> {
      const harness = await scope.create();
      world.home = harness.home;
      world.afterRename = null;
      const requests: Extract<WindowsHandoffRequest, { kind: "move" }>[] = [];
      await startMigration(
        harness.makeDeps({
          moveTask: new FakeMoveTask(harness.services),
          handoffMove: (request, sourceRoot) => {
            expect(sourceRoot).toBe(harness.sourceRoot);
            requests.push(request);
            return Promise.resolve(true);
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
        }),
      );
    }

    const hostStatusFile = (harness: EngineHarness): string =>
      join(harness.bootstrapDir, `handoff-failure-${label.id}.json`);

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

    const homeRoot = (harness: EngineHarness): string =>
      resolveDataRoot(harness.home, "win32").root;

    const WORKER_ID = "77777777-7777-4777-8777-777777777777";

    it("changed claimed bytes refuse before execution and data status shows the reason", async () => {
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

    it("a stale revision does not write a move refusal", async () => {
      const { harness, id, request } = await plannedMove();
      production.deps = () => harness.makeDeps({});
      const executeMove = vi.fn(runHandedOffDataMove);
      await publish(
        harness,
        WORKER_ID,
        { ...request, revision: request.revision + 1 },
        homeRoot(harness),
      );

      const exit = await runWindowsHostStopWorker(
        WORKER_ID,
        (workerRequest) => {
          if (workerRequest.kind !== "move")
            throw new Error("expected a move hand-off");
          return executeMove(workerRequest);
        },
      );

      expect(exit).toBe(1);
      expect(executeMove).toHaveBeenCalledWith({
        ...request,
        revision: request.revision + 1,
      });
      expect(readMoveReason(harness.bootstrapDir, id)).toBeNull();
      expect(readActiveJournal(harness.bootstrapDir).phase).toBe("planned");
      expect(existsSync(hostStatusFile(harness))).toBe(false);
    });
  },
);
