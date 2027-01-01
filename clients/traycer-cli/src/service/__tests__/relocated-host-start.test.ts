import {
  traycerDataRoot,
  withDataRootPaths,
} from "@traycer/protocol/config/data-root";
import {
  appendFile,
  mkdtemp,
  mkdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  desktopPresencePath,
  serializeDesktopPresence,
} from "@traycer/protocol/config/desktop-presence";
import {
  hostLifecyclePolicyPath,
  serializeHostLifecyclePolicy,
  type HostLifecycleMode,
} from "@traycer/protocol/config/host-lifecycle-policy";
import { formatDarwinProcessStartIdentity } from "@traycer/protocol/host/lifecycle/process-start-identity";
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

/** The desktop a presence record names, and what reading and probing it saw. */
const desktop = vi.hoisted(() => ({
  pid: 424_242,
  verdict: "dead" as "alive-same" | "dead",
  probed: [] as number[],
  /** The data folder in force at each presence read. */
  reads: [] as string[],
}));
vi.mock("../../store/process-identity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/process-identity")>();
  return {
    ...actual,
    verifyProcessIdentityAsync: (
      token: Parameters<typeof actual.verifyProcessIdentityAsync>[0],
    ) => {
      if (token.pid !== desktop.pid)
        return actual.verifyProcessIdentityAsync(token);
      desktop.probed.push(token.pid);
      return Promise.resolve(desktop.verdict);
    },
  };
});
vi.mock("../../host/lifecycle-files", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/lifecycle-files")>();
  const { traycerDataRoot } =
    await import("@traycer/protocol/config/data-root");
  return {
    ...actual,
    readDesktopPresence: (
      environment: Parameters<typeof actual.readDesktopPresence>[0],
    ) => {
      desktop.reads.push(traycerDataRoot());
      return actual.readDesktopPresence(environment);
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
  desktop.verdict = "dead";
  desktop.probed.length = 0;
  desktop.reads.length = 0;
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
    await writeFile(join(hostHome(passed), "team-recovery.json"), "{");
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

async function writePolicy(
  root: string,
  mode: HostLifecycleMode,
): Promise<void> {
  await mkdir(hostHome(root), { recursive: true });
  await writeFile(
    hostLifecyclePolicyPath(hostHome(root)),
    serializeHostLifecyclePolicy({
      v: 1,
      rev: 1,
      mode,
      updatedAt: "2026-01-01T00:00:00.000Z",
      updatedBy: "cli",
    }),
  );
}

async function writePresence(root: string): Promise<void> {
  const identity = formatDarwinProcessStartIdentity("Sun Jul 6 12:00:00 2026");
  if (identity === null) throw new Error("the fixture identity did not parse");
  await writeFile(
    desktopPresencePath(hostHome(root)),
    serializeDesktopPresence({
      v: 1,
      pid: desktop.pid,
      processStartIdentity: identity,
      onExit: "keep",
      policyRev: 1,
      writtenAt: "2026-01-01T00:00:00.000Z",
    }),
  );
}

describe.skipIf(process.platform === "win32")(
  "the relocated start under the passed folder's lifecycle policy",
  () => {
    /** `mode` under the passed folder, `pinnedMode` under the process's own. */
    async function arrange(
      mode: HostLifecycleMode,
      pinnedMode: HostLifecycleMode,
      recorded: boolean,
    ): Promise<Folders> {
      const folders = await activationFolders();
      installBootTask(folders.passed);
      await writePolicy(folders.passed, mode);
      await writePolicy(folders.pinned, pinnedMode);
      if (recorded) await writePresence(folders.passed);
      installScheduler(() => publishPid(folders.passed));
      return folders;
    }

    it.each<{
      readonly mode: HostLifecycleMode;
      readonly presence: string;
      readonly recorded: boolean;
    }>([
      { mode: "linked", presence: "no desktop record", recorded: false },
      { mode: "ask", presence: "no desktop record", recorded: false },
      { mode: "stop-if-idle", presence: "no desktop record", recorded: false },
      { mode: "none", presence: "no desktop record", recorded: false },
      { mode: "linked", presence: "a dead desktop", recorded: true },
    ])(
      "parks under $mode with $presence: no demand, no error, not running",
      async ({ mode, recorded }) => {
        const { passed } = await arrange(mode, "background", recorded);
        await writeFile(join(hostHome(passed), "team-recovery.json"), "{");

        await expect(
          startRelocatedHost(label, passed, () => undefined),
        ).resolves.toBe(false);
        expect(demands).toEqual([]);
        expect(desktop.reads).toEqual([passed]);
        expect(desktop.probed).toEqual(recorded ? [desktop.pid] : []);
      },
    );

    it("checks team recovery at the selected data root before a real start", async () => {
      const { passed } = await arrange("background", "linked", false);
      await writeFile(join(hostHome(passed), "team-recovery.json"), "{");
      await expect(
        startRelocatedHost(label, passed, () => undefined),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });
      expect(demands).toEqual([]);
    });

    it("starts under a non-background mode while the desktop is alive", async () => {
      const { passed } = await arrange("linked", "background", true);
      desktop.verdict = "alive-same";

      await expect(
        startRelocatedHost(label, passed, () => undefined),
      ).resolves.toBe(true);
      expect(demands).toEqual([["/Run", "/TN", taskName]]);
      expect(desktop.reads).toEqual([passed]);
      expect(desktop.probed).toEqual([desktop.pid]);
    });

    it.each([
      { presence: "no desktop record", recorded: false },
      { presence: "a dead desktop", recorded: true },
    ])(
      "starts under background with $presence, never reading or probing it",
      async ({ recorded }) => {
        const { passed } = await arrange("background", "linked", recorded);

        await expect(
          startRelocatedHost(label, passed, () => undefined),
        ).resolves.toBe(true);
        expect(demands).toEqual([["/Run", "/TN", taskName]]);
        expect(desktop.reads).toEqual([]);
        expect(desktop.probed).toEqual([]);
      },
    );
  },
);

/** A marker the supervisor appends to the host log under `root`. */
async function appendMarker(root: string, phase: string): Promise<void> {
  await mkdir(hostHome(root), { recursive: true });
  await appendFile(
    join(hostHome(root), "host.log"),
    `[2026-01-01T00:00:00.000Z] phase=${phase} writer=supervisor\n`,
  );
}

describe.skipIf(process.platform === "win32")(
  "a relocated start the status does not read as running",
  () => {
    it.each(["exited", "crashed", "killed", "failed-to-spawn"])(
      "is a failed start when the host left a %s marker while starting",
      async (phase) => {
        const { passed } = await activationFolders();
        installBootTask(passed);
        installScheduler(() => appendMarker(passed, phase));

        await expect(
          startRelocatedHost(label, passed, () => undefined),
        ).rejects.toThrow("The relocated host failed to start");
        expect(demands).toEqual([["/Run", "/TN", taskName]]);
      },
    );

    it.each<{
      readonly left: string;
      readonly before: (folders: Folders) => Promise<void>;
      readonly onDemand: (folders: Folders) => Promise<void>;
    }>([
      {
        left: "a starting marker",
        before: () => Promise.resolve(),
        onDemand: ({ passed }) => appendMarker(passed, "starting"),
      },
      {
        left: "pid evidence of a process already gone",
        before: () => Promise.resolve(),
        onDemand: async ({ passed }) => {
          await mkdir(hostHome(passed), { recursive: true });
          await writeFile(
            join(hostHome(passed), "pid.json"),
            JSON.stringify({
              pid: 999_999_999,
              hostId: "host-1",
              version: "1.0.0",
              websocketUrl: "ws://127.0.0.1:1",
              startedAt: "2026-01-01T00:00:00.000Z",
            }),
          );
        },
      },
      {
        left: "terminal markers only from before the demand or in the pinned folder",
        before: ({ passed }) => appendMarker(passed, "crashed"),
        onDemand: async ({ pinned, passed }) => {
          await appendMarker(pinned, "crashed");
          await appendMarker(passed, "starting");
        },
      },
    ])(
      "stays unconfirmed without an error after $left",
      async ({ before, onDemand }) => {
        const folders = await activationFolders();
        installBootTask(folders.passed);
        await before(folders);
        installScheduler(() => onDemand(folders));

        await expect(
          startRelocatedHost(label, folders.passed, () => undefined),
        ).resolves.toBe(false);
        expect(demands).toEqual([["/Run", "/TN", taskName]]);
      },
    );

    it("stays unconfirmed without an error when the status after the start cannot be read", async () => {
      const { passed } = await activationFolders();
      installBootTask(passed);
      let unreadable = false;
      scheduler.run = async (command, args) => {
        if (unreadable && args[0] === "/Query")
          throw new Error("the Scheduler stopped answering");
        if (command === "schtasks" && args[0] === "/Run") {
          demands.push([...args]);
          // Would fail the start, were the evidence consulted.
          await appendMarker(passed, "crashed");
          unreadable = true;
        }
        return { stdout: "", stderr: "", exitCode: 0 };
      };

      await expect(
        startRelocatedHost(label, passed, () => undefined),
      ).resolves.toBe(false);
      expect(demands).toEqual([["/Run", "/TN", taskName]]);
    });
  },
);
