import {
  traycerDataRoot,
  withDataRootPaths,
} from "@traycer/protocol/config/data-root";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpawnEvidenceBaseline } from "../../host/spawn-evidence";
import type { RunResult } from "../process-runner";

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => osHome.current,
    platform: (): NodeJS.Platform => "win32",
  };
});
vi.mock("../home-binding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      processHome: () => osHome.current,
      accountHome: () => osHome.current,
    },
  };
});

type Run = (command: string, args: readonly string[]) => Promise<RunResult>;
const scheduler = vi.hoisted(() => ({ run: null as Run | null }));
vi.mock("../process-runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../process-runner")>();
  return {
    ...actual,
    runCommand: (command: string, args: readonly string[]) => {
      if (scheduler.run === null) throw new Error("no scheduler installed");
      return scheduler.run(command, args);
    },
  };
});

import { createServiceController, startRelocatedHost } from "../index";
import { serviceLabelFor, windowsTaskName } from "../label";
import {
  buildScheduledTaskXml,
  setWindowsAccountSidResolverForTests,
  setWindowsDefinitionDepsForTests,
  setWindowsStartEvidenceDepsForTests,
  setWindowsTaskHiddenProbeForTests,
  setWindowsTaskUserSidReaderForTests,
} from "../platforms/windows";
import {
  captureSpawnEvidenceBaseline,
  createSpawnEvidenceReader,
} from "../../host/spawn-evidence";

const SID = "S-1-5-21-1111-2222-3333-1001";
const label = serviceLabelFor("staging");
const taskName = windowsTaskName(label);

const created: string[] = [];
const baselines: SpawnEvidenceBaseline[] = [];
let demands: string[][] = [];

async function scratch(): Promise<string> {
  const path = await realpath(
    await mkdtemp(join(tmpdir(), "traycer-relocated-start-")),
  );
  created.push(path);
  return path;
}

type Folders = {
  /** What this process resolved at startup. */
  readonly pinned: string;
  /** The folder the move hands to the start. */
  readonly passed: string;
};

/** The process started on the old folder; the pointer has since moved. */
async function activationFolders(): Promise<Folders> {
  const home = await scratch();
  osHome.current = home;
  const passed = join(await scratch(), "data");
  await mkdir(passed, { recursive: true });
  return { pinned: join(home, ".traycer"), passed };
}

/** The process started on the new folder; a rollback from `switched` starts the old one. */
async function rollbackFolders(): Promise<Folders> {
  const home = await scratch();
  const pinned = join(await scratch(), "data");
  await mkdir(pinned, { recursive: true });
  await mkdir(join(home, ".traycer"), { recursive: true });
  await mkdir(join(home, ".traycer-bootstrap"), { mode: 0o700 });
  await writeFile(
    join(home, ".traycer-bootstrap", "location.json"),
    `${JSON.stringify({ version: 1, generation: 1, root: pinned, migrationId: null })}\n`,
  );
  osHome.current = home;
  return { pinned, passed: join(home, ".traycer") };
}

const hostHome = (root: string): string =>
  join(root, "host", label.environment);

async function publishPid(root: string): Promise<void> {
  await mkdir(hostHome(root), { recursive: true });
  await writeFile(
    join(hostHome(root), "pid.json"),
    JSON.stringify({
      pid: process.pid,
      hostId: "host-1",
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:1",
      startedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
}

/** The S4U boot task a move retargeted: its launcher lives under `root`. */
function installBootTask(root: string): void {
  const xml = withDataRootPaths(root, () =>
    buildScheduledTaskXml(
      {
        label,
        cli: { command: "C:\\traycer\\traycer.exe", args: [] },
        windowsBootRunLevel: "LeastPrivilege",
      },
      SID,
      true,
    ),
  );
  setWindowsDefinitionDepsForTests({
    queryTaskXml: async (name) =>
      name === taskName ? { kind: "xml", xml } : { kind: "absent" },
    predictCli: () => Promise.reject(new Error("unexpected prediction")),
    resolveCli: () => Promise.reject(new Error("unexpected resolution")),
  });
}

/** Answers every query; `/Run` runs `onDemand`, the launched host. */
function installScheduler(onDemand: () => Promise<void>): void {
  scheduler.run = async (command, args) => {
    if (command === "schtasks" && args[0] === "/Run") {
      demands.push([...args]);
      await onDemand();
    }
    return { stdout: "", stderr: "", exitCode: 0 };
  };
}

beforeEach(() => {
  demands = [];
  baselines.length = 0;
  setWindowsTaskUserSidReaderForTests(() => SID);
  setWindowsAccountSidResolverForTests(async () => null);
  setWindowsTaskHiddenProbeForTests(async () => false);
  setWindowsStartEvidenceDepsForTests({
    captureBaseline: async (environment) => {
      const baseline = await captureSpawnEvidenceBaseline(environment);
      baselines.push(baseline);
      return baseline;
    },
    createEvidenceReader: (baseline) => createSpawnEvidenceReader(baseline),
    sleep: async () => undefined,
    verifyTimeoutMs: 2_000,
    verifyPollMs: 1,
  });
});

afterEach(async () => {
  scheduler.run = null;
  setWindowsTaskUserSidReaderForTests(null);
  setWindowsAccountSidResolverForTests(null);
  setWindowsTaskHiddenProbeForTests(null);
  setWindowsDefinitionDepsForTests(null);
  setWindowsStartEvidenceDepsForTests(null);
  for (const path of created.splice(0))
    await rm(path, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32").each([
  ["activation", activationFolders],
  ["a rollback from the switched phase", rollbackFolders],
])("starting the relocated host for %s", (_name, folders) => {
  it("takes recognition, the baseline and the after-run evidence from the passed folder, and leaves the process on its own", async () => {
    const { pinned, passed } = await folders();
    expect(traycerDataRoot()).toBe(pinned);
    installBootTask(passed);
    // A live host recorded under the pinned folder is not this start's host.
    await publishPid(pinned);

    const demanded = Promise.withResolvers<void>();
    // Registered outside the start, so it runs outside its path scope.
    const outside = demanded.promise.then(() => traycerDataRoot());
    const inside: string[] = [];
    installScheduler(async () => {
      inside.push(traycerDataRoot());
      demanded.resolve();
      await outside;
      // Published only under the passed folder: verification must read there.
      await publishPid(passed);
    });
    const verified: string[] = [];

    await startRelocatedHost(label, passed, () => {
      verified.push(traycerDataRoot());
    });

    expect(demands).toEqual([["/Run", "/TN", taskName]]);
    expect(inside).toEqual([passed]);
    expect(await outside).toBe(pinned);
    expect(new Set(verified)).toEqual(new Set([passed]));
    expect(
      baselines.map((baseline) => ({
        log: baseline.log.path,
        pidPath: baseline.pidMetadata.path,
        pid: baseline.pidMetadata.pid,
      })),
    ).toEqual([
      {
        log: join(hostHome(passed), "host.log"),
        pidPath: join(hostHome(passed), "pid.json"),
        pid: null,
      },
    ]);
    expect(traycerDataRoot()).toBe(pinned);
  });

  it("takes the current host from the passed folder: one already running there is not started again", async () => {
    const { pinned, passed } = await folders();
    expect(traycerDataRoot()).toBe(pinned);
    installBootTask(passed);
    await publishPid(passed);
    installScheduler(() => Promise.resolve());

    await startRelocatedHost(label, passed, () => undefined);

    expect(demands).toEqual([]);
    expect(baselines).toEqual([]);
    expect(traycerDataRoot()).toBe(pinned);
  });

  it("follows the folder given to the controller itself, with no outer scope", async () => {
    const { pinned, passed } = await folders();
    installBootTask(passed);
    installScheduler(() => publishPid(passed));

    await createServiceController().start(label, passed);

    expect(demands).toEqual([["/Run", "/TN", taskName]]);
    expect(baselines.map((baseline) => baseline.log.path)).toEqual([
      join(hostHome(passed), "host.log"),
    ]);
    expect(traycerDataRoot()).toBe(pinned);
  });

  it("refuses the same retargeted task when the passed folder is not the one it launches from", async () => {
    const { pinned, passed } = await folders();
    installBootTask(passed);
    installScheduler(() => Promise.resolve());

    await expect(
      createServiceController().start(label, pinned),
    ).rejects.toMatchObject({ code: "E_SERVICE_TASK_NOT_OWNED" });
    expect(demands).toEqual([]);
  });

  it("starts nothing once the location can no longer be verified", async () => {
    const { pinned, passed } = await folders();
    installBootTask(passed);
    installScheduler(() => Promise.resolve());
    const moved = new Error("the selected folder changed");

    await expect(
      startRelocatedHost(label, passed, () => {
        throw moved;
      }),
    ).rejects.toBe(moved);
    expect(demands).toEqual([]);
    expect(traycerDataRoot()).toBe(pinned);
  });
});
