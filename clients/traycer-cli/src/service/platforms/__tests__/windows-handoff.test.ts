import { fixturePid } from "./fixture-pid";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newMigrationId } from "@traycer/protocol/config/data-migration-contracts";
import { resolveDataRoot } from "@traycer/protocol/config/data-root";
import * as runnerExit from "../../../runner/exit";
import { readProcessStartIdentity } from "../../../store/process-identity";
import { ProcessTimeoutError } from "../../process-runner";
import type { RunOptions, RunResult } from "../../process-runner";

const osHome = vi.hoisted(() => ({ current: "", account: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => osHome.current,
    platform: (): NodeJS.Platform => "win32",
  };
});
vi.mock("../../home-binding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      platform: "win32" as NodeJS.Platform,
      processHome: () => osHome.current,
      accountHome: () => osHome.account,
    },
  };
});

/** Whether the published host's process is gone; null leaves the real check. */
const hostGone = vi.hoisted(() => ({ value: null as boolean | null }));
vi.mock("../../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../host/pid-metadata")>();
  return {
    ...actual,
    publishedHostProcessGone: (
      metadata: Parameters<typeof actual.publishedHostProcessGone>[0],
    ) => hostGone.value ?? actual.publishedHostProcessGone(metadata),
  };
});

/** What the published host's start identity reads as: "current" is the host itself. */
const hostIdentity = vi.hoisted(() => ({ verdict: "current" as string }));
vi.mock("../../../store/process-identity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../store/process-identity")>();
  return {
    ...actual,
    getPublishedProcessIdentityVerdict: () =>
      Promise.resolve(hostIdentity.verdict),
  };
});

type Run = (
  command: string,
  args: readonly string[],
  options: RunOptions | undefined,
) => Promise<RunResult>;
const runner = vi.hoisted(() => ({
  run: null as Run | null,
}));
vi.mock("../../process-runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../process-runner")>();
  return {
    ...actual,
    runCommand: (
      command: string,
      args: readonly string[],
      options: RunOptions,
    ) => {
      if (runner.run === null) throw new Error("no runner installed");
      return runner.run(command, args, options);
    },
  };
});

const cli = vi.hoisted(() => ({
  path: "C:\\Program Files\\Traycer\\traycer.exe",
  sha256: "a".repeat(64),
  matches: true,
  present: true,
  digestPresent: true,
}));
vi.mock("../../../store/windows-cli-entry-image", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../store/windows-cli-entry-image")
    >();
  return {
    ...actual,
    windowsCliEntryImage: () =>
      cli.present
        ? { path: cli.path, sha256: cli.digestPresent ? cli.sha256 : null }
        : null,
    windowsCliEntryImageMatches: () => Promise.resolve(cli.matches),
  };
});

const secure = vi.hoisted(() => ({
  ok: true,
  throws: false,
  secured: [] as string[],
}));
vi.mock("@traycer/protocol/config/data-root-target", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer/protocol/config/data-root-target")
    >();
  const { mkdir: makeDirectory } = await import("node:fs/promises");
  return {
    ...actual,
    ensurePrivateBootstrapDir: async (input: { bootstrapDir: string }) => {
      secure.secured.push(input.bootstrapDir);
      if (secure.throws) throw new Error("security unavailable");
      if (!secure.ok)
        return { ok: false, code: "acl-failed", reason: "refused" };
      await makeDirectory(input.bootstrapDir, { recursive: true });
      return { ok: true, root: input.bootstrapDir };
    },
  };
});

/** The host command's CLI debug log, as the hand-off writes to it. */
const cliLog = vi.hoisted(() => ({
  debug: vi.fn<(message: string, fields: Record<string, unknown>) => void>(),
}));
vi.mock("../../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../logger")>();
  return {
    ...actual,
    createCliLogger: () => ({ ...actual.noopLogger, debug: cliLog.debug }),
  };
});

/** Time the retry loops read and sleep on: a sleep moves it, and returns. */
const clock = vi.hoisted(() => ({ now: 0 }));
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number): Promise<void> => {
    clock.now += ms;
    return Promise.resolve();
  },
}));

const faults = vi.hoisted(() => ({
  /** How many unlinks of a pending hand-off record fail, with this code. */
  unlink: { remaining: 0, code: "EPERM" },
  /** Renames of a pending record to its claim that fail, then the renames asked. */
  rename: {
    remaining: 0,
    code: "EBUSY",
    calls: 0,
    lockedUntil: null as number | null,
  },
  /** Runs after a pending record was renamed to its claim, with the claim's path. */
  afterRename: null as ((claimed: string) => Promise<void>) | null,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    unlink: async (path: string) => {
      if (faults.unlink.remaining > 0 && /handoff-[^\\/]+\.json$/u.test(path)) {
        faults.unlink.remaining -= 1;
        throw Object.assign(new Error("unlink refused"), {
          code: faults.unlink.code,
        });
      }
      return actual.unlink(path);
    },
    rename: async (from: string, to: string) => {
      if (
        /handoff-[^\\/]+\.json$/u.test(from) &&
        to.endsWith(".claimed.json")
      ) {
        faults.rename.calls += 1;
        if (
          faults.rename.lockedUntil !== null &&
          clock.now < faults.rename.lockedUntil
        )
          throw Object.assign(new Error("rename refused"), {
            code: faults.rename.code,
          });
        if (faults.rename.remaining > 0) {
          faults.rename.remaining -= 1;
          throw Object.assign(new Error("rename refused"), {
            code: faults.rename.code,
          });
        }
        await actual.rename(from, to);
        await faults.afterRename?.(to);
        return;
      }
      return actual.rename(from, to);
    },
  };
});

import { config } from "../../../config";
import { resolveRuntimeContext } from "../../../runner/runtime";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import { serviceLabelFor } from "../../label";
import type {
  WindowsHandoffOutcome,
  WindowsHandoffRequest,
} from "../../windows-handoff-record";
import {
  CALLER_SID,
  FakeTaskScheduler,
  hostTaskName,
  hostTaskXml,
} from "../../../data-migration/external-actions/__tests__/move-task-scheduler";
import {
  buildWindowsHandoffLauncherBytes,
  buildWindowsHandoffTaskXml,
  setWindowsDefinitionDepsForTests,
  windowsDataMoveStopTarget,
} from "../windows";
import { windowsHandoffTaskName } from "../windows-task-gate";
import { ProcessRunError } from "../../process-runner";
import {
  handoffWindowsHostStop,
  handoffWindowsDataMove,
  readWindowsHostHandoffFailure,
  refuseWindowsMaintenanceInJob,
  runWindowsHostStopWorker,
  selectWindowsHostStopWorker,
} from "../windows-handoff";

const INIT_PID = fixturePid(1);
// A pid no machine runs, so a published host is never mistaken for a live one.
const HOST_PID = fixturePid(2_000_000_001);
const SHELL_PID = fixturePid(7_002);
const SCAN_PID = fixturePid(7_003);
const CALLER_IDENTITY = "133500000000000000";
const label = serviceLabelFor(config.environment);
/** This service's hand-off files: `handoff-<label id>-<uuid>.<suffix>`. */
const HANDOFF_PREFIX = `handoff-${label.id}-`;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const isPendingRecord = (name: string): boolean =>
  name.startsWith(HANDOFF_PREFIX) &&
  new RegExp(`^${UUID}\\.json$`, "u").test(name.slice(HANDOFF_PREFIX.length));

const RESTART: Extract<WindowsHandoffRequest, { kind: "host" }> = {
  kind: "host",
  command: "host restart",
  args: ["host", "restart"],
  cwd: "C:\\work",
};

type TableRow = {
  readonly ProcessId: number;
  readonly ParentProcessId: number;
  readonly ClaimedParentProcessId: number;
  readonly Created: number;
  readonly Slot: boolean;
  /** Only the scan's own caller row carries its creation stamp. */
  readonly CallerStartIdentity: string | null;
};

const rowAt = (
  pid: number,
  parent: number,
  slot: boolean,
  created: number,
): TableRow => ({
  ProcessId: pid,
  ParentProcessId: parent,
  ClaimedParentProcessId: parent,
  Created: created,
  Slot: slot,
  CallerStartIdentity: pid === process.pid ? CALLER_IDENTITY : null,
});

const OTHER_HOST_PID = fixturePid(7_100);
/** The published host started first and is this process's direct parent. */
const DIRECT_HOST: readonly TableRow[] = [
  rowAt(HOST_PID, INIT_PID, true, 10),
  rowAt(process.pid, HOST_PID, false, 20),
];
/** The direct parent is an interpreter that merely names a slot path; the host runs elsewhere. */
const INTERPRETER_PARENT: readonly TableRow[] = [
  rowAt(HOST_PID, INIT_PID, true, 10),
  rowAt(SHELL_PID, INIT_PID, true, 10),
  rowAt(process.pid, SHELL_PID, false, 20),
];
/** The published pid now wears an unrelated, non-slot process; the host runs elsewhere. */
const REUSED_PARENT: readonly TableRow[] = [
  rowAt(OTHER_HOST_PID, INIT_PID, true, 10),
  rowAt(HOST_PID, INIT_PID, false, 10),
  rowAt(process.pid, HOST_PID, false, 20),
];
/** The direct parent started after this process: the edge cannot be vouched for. */
const YOUNGER_PARENT: readonly TableRow[] = [
  rowAt(OTHER_HOST_PID, INIT_PID, true, 10),
  rowAt(HOST_PID, INIT_PID, false, 30),
  rowAt(process.pid, HOST_PID, false, 20),
];

/** The host started first, then a shell it started, then this process. */
const UNDER_HOST: readonly TableRow[] = [
  rowAt(HOST_PID, INIT_PID, true, 10),
  rowAt(SHELL_PID, HOST_PID, false, 20),
  rowAt(process.pid, SHELL_PID, false, 30),
];
/** A host running elsewhere in the table; this process is a genuine root. */
const BESIDE_HOST: readonly TableRow[] = [
  rowAt(HOST_PID, INIT_PID, true, 10),
  rowAt(process.pid, 0, false, 30),
];
/** A chain proved unrelated: validated up to an ancestor older than every slot process. */
const ROOT_PID = fixturePid(4_000);
const MIDDLE_ANCESTOR_PID = fixturePid(4_100);
const UNRELATED_CHAIN: readonly TableRow[] = [
  rowAt(HOST_PID, INIT_PID, true, 10),
  rowAt(ROOT_PID, 0, false, 2),
  rowAt(MIDDLE_ANCESTOR_PID, ROOT_PID, false, 15),
  rowAt(process.pid, MIDDLE_ANCESTOR_PID, false, 30),
];

// The chain a live Windows run reported: three Bash shells that match no slot
// path between the CLI and the published host, which a supervisor started
// through a launcher under the Service Control Manager.
const WININIT_PID = fixturePid(500);
const SERVICES_PID = fixturePid(504);
const SVCHOST_PID = fixturePid(600);
const WSCRIPT_PID = fixturePid(700);
const SUPERVISOR_PID = fixturePid(800);
const BASH_PIDS = [
  fixturePid(7_201),
  fixturePid(7_202),
  fixturePid(7_203),
] as const;
const liveChain = (
  overrides: (rows: TableRow[]) => TableRow[],
): readonly TableRow[] =>
  overrides([
    rowAt(WININIT_PID, 0, false, 1),
    rowAt(SERVICES_PID, WININIT_PID, false, 2),
    rowAt(SVCHOST_PID, SERVICES_PID, false, 3),
    rowAt(WSCRIPT_PID, SVCHOST_PID, true, 4),
    rowAt(SUPERVISOR_PID, WSCRIPT_PID, true, 5),
    rowAt(HOST_PID, SUPERVISOR_PID, true, 6),
    rowAt(BASH_PIDS[0], HOST_PID, false, 7),
    rowAt(BASH_PIDS[1], BASH_PIDS[0], false, 8),
    rowAt(BASH_PIDS[2], BASH_PIDS[1], false, 9),
    rowAt(process.pid, BASH_PIDS[2], false, 10),
  ]);
const LIVE_CHAIN = liveChain((rows) => rows);
/** One link of the chain is not in the snapshot. */
const LIVE_CHAIN_MISSING_LINK = liveChain((rows) =>
  rows.filter((entry) => entry.ProcessId !== BASH_PIDS[1]),
);
/** A parent created at the same time as its child cannot be its parent. */
const LIVE_CHAIN_EQUAL_TIME = liveChain((rows) =>
  rows.map((entry) =>
    entry.ProcessId === BASH_PIDS[1] ? { ...entry, Created: 9 } : entry,
  ),
);
/** The claimed parent is not the process the table holds under that id. */
const LIVE_CHAIN_REUSED_LINK = liveChain((rows) =>
  rows.map((entry) =>
    entry.ProcessId === BASH_PIDS[2]
      ? { ...entry, ClaimedParentProcessId: fixturePid(9_999) }
      : entry,
  ),
);
const NO_HOST: readonly TableRow[] = [rowAt(process.pid, 0, false, 30)];
/** The scan's own PowerShell, which carries the slot paths in its command line. */
const ONLY_THE_SCAN: readonly TableRow[] = [
  rowAt(process.pid, 0, false, 30),
  rowAt(SCAN_PID, process.pid, true, 40),
];

/** The worker's own snapshot: a Scheduler-started process under an ancestor older than every slot process. */
const SCHEDULER_PID = fixturePid(6_500);
const WORKER_CREATED = 50;
const workerRow = (
  parent: number,
  claimed: number,
  created: number,
): TableRow => ({
  ...rowAt(process.pid, parent, false, created),
  ClaimedParentProcessId: claimed,
});
const WORKER_OUTSIDE_SLOT: readonly TableRow[] = [
  rowAt(HOST_PID, INIT_PID, true, 10),
  rowAt(SCHEDULER_PID, 0, false, 2),
  workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
];

const ok = (stdout: string): RunResult => ({
  stdout,
  stderr: "",
  exitCode: 0,
});

function decoded(args: readonly string[]): string {
  const at = args.indexOf("-EncodedCommand");
  return at < 0
    ? (args.at(-1) ?? "")
    : Buffer.from(args[at + 1] ?? "", "base64").toString("utf16le");
}

/** Task Scheduler, the process table, job membership and the worker's start. */
class World {
  readonly scheduler = new FakeTaskScheduler();
  table: readonly TableRow[] | "unreadable" = UNDER_HOST;
  /** Whether the foreground command belongs to a job. */
  inJob = false;
  /** The worker's own process table, read after Task Scheduler started it. */
  workerTable: readonly TableRow[] | "unreadable" = WORKER_OUTSIDE_SLOT;
  /** The creation stamp the native job probe reports for the caller. */
  probeIdentity = CALLER_IDENTITY;
  probeFails = false;
  /** What the Scheduler reports for any task: 3 ready, 4 running, 2 queued. */
  taskState: () => string = () => "3";
  /** Jobs asked about, with the pid in the probe's script. */
  readonly jobProbes: { pid: number; worker: boolean }[] = [];
  readonly waits: { pid: number; identity: string }[] = [];
  tableScans = 0;
  workerRunning = false;
  runs: string[] = [];
  runFails = false;
  /** Starts the worker when the hand-off task is run; null leaves it unstarted. */
  autoStart = true;
  /** Rewrites the pending record between the foreground's write and the worker's read. */
  tamper: ((pendingPath: string) => Promise<void>) | null = null;
  /** Runs inside the worker's proofs, before it has claimed anything. */
  duringProof: (() => Promise<void>) | null = null;
  workerExit: number | null = null;
  readonly executed: WindowsHandoffRequest[] = [];
  outcome: WindowsHandoffOutcome = {
    exitCode: 0,
    errorMessage: null,
    noRelaunch: false,
    text: "restarted",
  };
  duringExecute: (() => Promise<void>) | null = null;
  /** What was on disk when the worker ran the command. */
  atExecute: string[] = [];

  bootstrapDir = "";

  readonly run = async (
    command: string,
    args: readonly string[],
  ): Promise<RunResult> => {
    if (command === "schtasks") {
      if (args[0] === "/Run") return this.runTask(args[2] ?? "");
      return this.scheduler.run(command, args);
    }
    if (command === "powershell.exe") {
      this.tableScans += 1;
      if (this.workerRunning) await this.duringProof?.();
      const table = this.workerRunning ? this.workerTable : this.table;
      if (table === "unreadable") throw new Error("the scan failed");
      return ok(JSON.stringify(table));
    }
    const script = decoded(args);
    if (script.includes("AllowDemandStart")) return ok(this.taskState());
    if (script.includes("TraycerJobProbe")) return this.probe(script);
    throw new Error(`unexpected process ${command}`);
  };

  private async probe(script: string): Promise<RunResult> {
    const pid = Number(/GetProcessById\((\d+)\)/u.exec(script)?.[1]);
    if (this.probeFails && !this.workerRunning) {
      this.jobProbes.push({ pid, worker: false });
      throw new Error("the job probe failed");
    }
    if (/if \(\$true\) \{/u.test(script)) {
      const identity = /-ne '(\d+)'/u.exec(script)?.[1] ?? "";
      this.waits.push({ pid, identity });
      return ok("gone");
    }
    this.jobProbes.push({ pid, worker: this.workerRunning });
    const inside = !this.workerRunning && this.inJob;
    return ok(`${inside ? "inside" : "outside"}:${this.probeIdentity}`);
  }

  private async runTask(taskName: string): Promise<RunResult> {
    this.runs.push(taskName);
    const id = /Handoff-(.+)$/u.exec(taskName)?.[1];
    if (id === undefined) throw new Error(`unexpected task ${taskName}`);
    if (this.runFails) throw new Error("/Run was refused");
    if (this.autoStart) await this.startWorker(id);
    return ok("");
  }

  async startWorker(id: string): Promise<number> {
    const pending = join(this.bootstrapDir, `${HANDOFF_PREFIX}${id}.json`);
    if (this.tamper !== null && existsSync(pending)) await this.tamper(pending);
    this.workerRunning = true;
    try {
      this.workerExit = await runWindowsHostStopWorker(id, async (request) => {
        this.executed.push(request);
        this.atExecute = (await readdir(this.bootstrapDir)).sort();
        await this.duringExecute?.();
        return this.outcome;
      });
      return this.workerExit;
    } finally {
      this.workerRunning = false;
    }
  }
}

let world = new World();
let originalPlatform: PropertyDescriptor | undefined;
const created: string[] = [];

async function scratch(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "traycer-handoff-"));
  created.push(path);
  return path;
}

function setPlatform(platform: NodeJS.Platform): void {
  if (originalPlatform === undefined) throw new Error("no platform");
  Object.defineProperty(process, "platform", {
    ...originalPlatform,
    value: platform,
  });
}

beforeEach(async () => {
  originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  setPlatform("win32");
  osHome.current = await scratch();
  osHome.account = osHome.current;
  world = new World();
  world.bootstrapDir = join(osHome.current, ".traycer-bootstrap");
  world.scheduler.install();
  world.scheduler.tasks.set(hostTaskName, hostTaskXml("LeastPrivilege"));
  runner.run = world.run;
  hostIdentity.verdict = "current";
  hostGone.value = null;
  await publishHost(HOST_PID);
  cliLog.debug.mockClear();
  cli.matches = true;
  cli.present = true;
  cli.digestPresent = true;
  cli.path = "C:\\Program Files\\Traycer\\traycer.exe";
  cli.sha256 = "a".repeat(64);
  secure.ok = true;
  secure.throws = false;
  secure.secured.length = 0;
  faults.unlink.remaining = 0;
  faults.rename.remaining = 0;
  faults.rename.calls = 0;
  faults.rename.lockedUntil = null;
  faults.afterRename = null;
  clock.now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock.now);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (originalPlatform !== undefined)
    Object.defineProperty(process, "platform", originalPlatform);
  world.scheduler.uninstall();
  runner.run = null;
  for (const path of created.splice(0))
    await rm(path, { recursive: true, force: true });
});

const bootstrapFiles = async (): Promise<string[]> =>
  (await readdir(world.bootstrapDir).catch(() => [])).sort();

/** Nothing the hand-off wrote is left, and nothing was run or stopped. */
async function expectNothingChanged(): Promise<void> {
  expect(world.scheduler.tasks.size).toBe(1);
  expect(world.scheduler.tasks.has(hostTaskName)).toBe(true);
  expect(world.executed).toEqual([]);
  expect(
    (await bootstrapFiles()).filter((name) => name.startsWith("handoff-")),
  ).toEqual([]);
}

/** No host is published: the host never ran, or its record is gone. */
async function unpublishHost(): Promise<void> {
  await rm(
    join(osHome.current, ".traycer", "host", config.environment, "pid.json"),
    {
      force: true,
    },
  );
}

/** Publishes `pid` as the running host, the way the host writes pid.json. */
async function publishHost(pid: number): Promise<void> {
  const home = join(osHome.current, ".traycer", "host", config.environment);
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, "pid.json"),
    JSON.stringify({
      pid,
      hostId: "host-1",
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:1",
      startedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
}

describe("deciding whether a command is handed off", () => {
  it("sends every source home beyond the Windows argv limit to one process snapshot", async () => {
    const homes = Array.from({ length: 150 }, (_, index) =>
      join(
        osHome.current,
        ".traycer",
        "host",
        "dev-runs",
        `slot-${index}-${"x".repeat(65)}`,
      ),
    );
    const expected = homes.flatMap((home) => {
      const normalize = (value: string): string =>
        value
          .replace(/[\\/]+$/u, "")
          .toLowerCase()
          .replaceAll("/", "\\");
      return [
        `${normalize(join(home, "install"))}\\`,
        `${normalize(join(home, "install-staging"))}\\`,
        normalize(join(home, "install.old-")),
        normalize(join(home, "host.log")),
        normalize(join(home, "pid.json")),
      ];
    });
    const calls: { args: readonly string[]; stdin: string | undefined }[] = [];
    const target = await windowsDataMoveStopTarget(
      homes,
      process.pid,
      async (_command, args, options) => {
        calls.push({ args, stdin: options.stdin });
        return ok(JSON.stringify([rowAt(process.pid, 0, false, 30)]));
      },
    );

    expect(JSON.stringify(expected).length).toBeGreaterThan(32_767);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.join(" ").length).toBeLessThan(32_767);
    expect(
      calls[0]?.args.join(" ").match(/Get-CimInstance Win32_Process/gu),
    ).toHaveLength(1);
    expect(JSON.parse(calls[0]?.stdin ?? "null")).toEqual(expected);
    expect(target).toMatchObject({ ancestry: "none", slotObserved: false });
  });

  it("refuses the move before the worker claims when source A names this process despite a path miss", async () => {
    const nativePlatform = originalPlatform?.value;
    if (nativePlatform === undefined) throw new Error("no native platform");
    setPlatform(nativePlatform);
    const identity = readProcessStartIdentity(process.pid);
    setPlatform("win32");
    if (identity === null) throw new Error("no process identity");
    await unpublishHost();
    const sourceHome = join(
      osHome.current,
      ".traycer",
      "host",
      "dev-runs",
      "a",
    );
    await mkdir(sourceHome, { recursive: true });
    await writeFile(
      join(sourceHome, "pid.json"),
      JSON.stringify({
        pid: process.pid,
        hostId: "source-a",
        version: "1.0.0",
        websocketUrl: "ws://127.0.0.1:1",
        startedAt: "2026-01-01T00:00:00.000Z",
        processStartIdentity: identity,
      }),
    );
    world.table = [rowAt(process.pid, 0, false, 30)];
    world.workerTable = [rowAt(process.pid, 0, false, 30)];
    const move: Extract<WindowsHandoffRequest, { kind: "move" }> = {
      kind: "move",
      id: newMigrationId(),
      revision: 1,
      acceptedDigest: null,
      plannedDigest: null,
    };

    await expect(
      handoffWindowsDataMove(move, join(osHome.current, ".traycer")),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED });
    expect(world.runs).toEqual([]);
    expect(world.executed).toEqual([]);
    expect(faults.rename.calls).toBe(0);
    const id = "77777777-7777-4777-8777-777777777777";
    await mkdir(world.bootstrapDir, { recursive: true });
    const pending = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.json`);
    await writeFile(
      pending,
      JSON.stringify({
        request: move,
        profile: osHome.current,
        dataRoot: join(osHome.current, ".traycer"),
        slot: label.devSlot,
        imageSha256: cli.sha256,
        callerPid: process.pid,
        callerStartIdentity: CALLER_IDENTITY,
      }),
    );
    const execute = vi.fn(async () => world.outcome);
    world.workerRunning = true;
    try {
      expect(await runWindowsHostStopWorker(id, execute)).toBe(1);
    } finally {
      world.workerRunning = false;
    }
    expect(execute).not.toHaveBeenCalled();
    expect(existsSync(pending)).toBe(true);
    expect(faults.rename.calls).toBe(0);
    hostIdentity.verdict = "mismatch";
    await expect(
      handoffWindowsDataMove(move, join(osHome.current, ".traycer")),
    ).resolves.toBeNull();
  });

  it("refuses a move before quiescence when its source host is an ancestor and the selected slot is idle", async () => {
    await unpublishHost();
    await mkdir(join(osHome.current, ".traycer", "host", "dev-runs", "a"), {
      recursive: true,
    });
    world.scheduler.tasks.delete(hostTaskName);
    let sourceIncluded = false;
    runner.run = async (command, args, options) => {
      if (command === "powershell.exe" && !world.workerRunning) {
        const paths: unknown = JSON.parse(options?.stdin ?? "[]");
        sourceIncluded =
          Array.isArray(paths) &&
          paths.some(
            (path: unknown) =>
              typeof path === "string" &&
              path.endsWith("host\\dev-runs\\a\\install\\"),
          );
        return ok(
          JSON.stringify([
            rowAt(HOST_PID, INIT_PID, sourceIncluded, 10),
            rowAt(SHELL_PID, HOST_PID, false, 20),
            rowAt(process.pid, SHELL_PID, false, 30),
          ]),
        );
      }
      return world.run(command, args);
    };
    const move: Extract<WindowsHandoffRequest, { kind: "move" }> = {
      kind: "move",
      id: newMigrationId(),
      revision: 1,
      acceptedDigest: null,
      plannedDigest: null,
    };

    await expect(
      handoffWindowsDataMove(move, join(osHome.current, ".traycer")),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED });
    expect(sourceIncluded).toBe(true);
    expect(world.executed).toEqual([]);
    expect(world.runs).toEqual([]);
  });

  type Row = {
    readonly name: string;
    readonly table: readonly TableRow[];
    readonly inJob: boolean;
    readonly result: "handed-off" | "local" | "refused";
    /** Whether the foreground asks the native job probe. */
    readonly probe: boolean;
    /** What the published host's start identity reads as. */
    readonly identity: "current" | "unread";
  };

  it.each<Row>([
    {
      name: "direct host parent in a job: local, no probe",
      table: DIRECT_HOST,
      inJob: true,
      result: "local",
      probe: false,
      identity: "current",
    },
    {
      name: "direct host parent outside a job: local, no probe",
      table: DIRECT_HOST,
      inJob: false,
      result: "local",
      probe: false,
      identity: "current",
    },
    {
      name: "host through one shell in a job: hand-off runs, no probe",
      table: UNDER_HOST,
      inJob: true,
      result: "handed-off",
      probe: false,
      identity: "current",
    },
    {
      name: "host through one shell outside a job: hand-off runs, no probe",
      table: UNDER_HOST,
      inJob: false,
      result: "handed-off",
      probe: false,
      identity: "current",
    },
    {
      name: "host through three Bash shells in a job: hand-off runs, no probe",
      table: LIVE_CHAIN,
      inJob: true,
      result: "handed-off",
      probe: false,
      identity: "current",
    },
    {
      name: "host through three Bash shells outside a job: hand-off runs, no probe",
      table: LIVE_CHAIN,
      inJob: false,
      result: "handed-off",
      probe: false,
      identity: "current",
    },
    {
      name: "missing live-chain link in a job: refused",
      table: LIVE_CHAIN_MISSING_LINK,
      inJob: true,
      result: "refused",
      probe: true,
      identity: "current",
    },
    {
      name: "missing live-chain link outside a job: local",
      table: LIVE_CHAIN_MISSING_LINK,
      inJob: false,
      result: "local",
      probe: true,
      identity: "current",
    },
    {
      name: "equal-time live-chain link in a job: refused",
      table: LIVE_CHAIN_EQUAL_TIME,
      inJob: true,
      result: "refused",
      probe: true,
      identity: "current",
    },
    {
      name: "equal-time live-chain link outside a job: local",
      table: LIVE_CHAIN_EQUAL_TIME,
      inJob: false,
      result: "local",
      probe: true,
      identity: "current",
    },
    {
      name: "reused live-chain link in a job: refused",
      table: LIVE_CHAIN_REUSED_LINK,
      inJob: true,
      result: "refused",
      probe: true,
      identity: "current",
    },
    {
      name: "reused live-chain link outside a job: local",
      table: LIVE_CHAIN_REUSED_LINK,
      inJob: false,
      result: "local",
      probe: true,
      identity: "current",
    },
    {
      name: "slot parent with unread host identity in a job: refused",
      table: INTERPRETER_PARENT,
      inJob: true,
      result: "refused",
      probe: true,
      identity: "unread",
    },
    {
      name: "slot parent with unread host identity outside a job: local",
      table: INTERPRETER_PARENT,
      inJob: false,
      result: "local",
      probe: true,
      identity: "unread",
    },
    {
      name: "interpreter parent with host elsewhere in a job: refused",
      table: INTERPRETER_PARENT,
      inJob: true,
      result: "refused",
      probe: true,
      identity: "current",
    },
    {
      name: "interpreter parent with host elsewhere outside a job: local",
      table: INTERPRETER_PARENT,
      inJob: false,
      result: "local",
      probe: true,
      identity: "current",
    },
    {
      name: "no host ancestor in a job: local",
      table: BESIDE_HOST,
      inJob: true,
      result: "local",
      probe: false,
      identity: "current",
    },
    {
      name: "no host ancestor outside a job: local",
      table: BESIDE_HOST,
      inJob: false,
      result: "local",
      probe: false,
      identity: "current",
    },
    {
      name: "validated unrelated ancestor in a job: local",
      table: UNRELATED_CHAIN,
      inJob: true,
      result: "local",
      probe: false,
      identity: "current",
    },
    {
      name: "validated unrelated ancestor outside a job: local",
      table: UNRELATED_CHAIN,
      inJob: false,
      result: "local",
      probe: false,
      identity: "current",
    },
    {
      name: "no host for the slot in a job: local",
      table: NO_HOST,
      inJob: true,
      result: "local",
      probe: false,
      identity: "current",
    },
    {
      name: "no host for the slot outside a job: local",
      table: NO_HOST,
      inJob: false,
      result: "local",
      probe: false,
      identity: "current",
    },
    {
      name: "only the scan process carries slot paths in a job: local",
      table: ONLY_THE_SCAN,
      inJob: true,
      result: "local",
      probe: false,
      identity: "current",
    },
  ])("$name", async ({ table, inJob, result, probe, identity }) => {
    world.table = table;
    world.inJob = inJob;
    hostIdentity.verdict = identity === "current" ? "current" : "unread";
    if (table === NO_HOST || table === ONLY_THE_SCAN) await unpublishHost();

    const handoffPromise = handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    if (result === "refused") {
      await expect(handoffPromise).rejects.toMatchObject({
        message: expect.stringContaining(
          "Run the command from a terminal outside Traycer.",
        ),
      });
      expect(world.executed).toEqual([]);
    } else {
      const handoff = await handoffPromise;
      if (result === "local") {
        expect(handoff).toBeNull();
        expect(world.scheduler.commands).toEqual([]);
        expect(world.runs).toEqual([]);
        expect(world.executed).toEqual([]);
        expect(await bootstrapFiles()).toEqual([]);
      } else {
        expect(handoff).toBe(true);
        expect(world.executed).toEqual([RESTART]);
      }
    }
    expect(world.jobProbes.some((entry) => !entry.worker)).toBe(probe);
  });

  describe("a parent that only looks like the host is unknown, never the host", () => {
    it("refuses a caller whose apparent host parent started later", async () => {
      world.table = YOUNGER_PARENT;
      world.inJob = true;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: expect.stringContaining(
          "Run the command from a terminal outside Traycer.",
        ),
      });
      expect(world.executed).toEqual([]);
    });

    it("a parent that started after this command: outside a job it runs locally", async () => {
      world.table = YOUNGER_PARENT;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
    });

    it("refuses when the published host identity does not match the apparent parent", async () => {
      world.table = REUSED_PARENT;
      world.inJob = true;
      hostIdentity.verdict = "mismatch";

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: expect.stringContaining(
          "Run the command from a terminal outside Traycer.",
        ),
      });
    });

    it("the published pid's start identity differs: outside a job it runs locally", async () => {
      world.table = REUSED_PARENT;
      hostIdentity.verdict = "mismatch";

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
    });

    it("the published direct host remains local when liveness is indeterminate", async () => {
      world.table = DIRECT_HOST;
      world.inJob = true;
      hostIdentity.verdict = "indeterminate";

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
      expect(world.jobProbes).toEqual([]);
      expect(world.executed).toEqual([]);
    });

    it("the same table with the identity current is the host: it runs locally and starts no probe", async () => {
      world.table = REUSED_PARENT;
      world.inJob = true;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
      expect(world.jobProbes).toEqual([]);
    });
  });

  it("does nothing on any platform but Windows: no scan, no probe, no task", async () => {
    for (const platform of ["linux", "darwin"] as const) {
      setPlatform(platform);

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
    }
    expect(world.tableScans).toBe(0);
    expect(world.jobProbes).toEqual([]);
    expect(world.scheduler.commands).toEqual([]);
  });

  it.each([
    ["missing-parent", LIVE_CHAIN_MISSING_LINK, "current"],
    ["invalid-edge", LIVE_CHAIN_EQUAL_TIME, "current"],
    ["caller-missing", [rowAt(HOST_PID, INIT_PID, true, 10)], "current"],
    ["identity-unconfirmed", UNDER_HOST, "indeterminate"],
    ["no-slot-row", NO_HOST, "current"],
    ["slot-parent", INTERPRETER_PARENT, "indeterminate"],
    ["slot-ancestor", INTERPRETER_PARENT, "current"],
    ["scan-failed", "unreadable", "current"],
  ] as const)(
    "reports %s without authorizing a stop",
    async (ancestryCause, table, identity) => {
      world.table = table;
      hostIdentity.verdict = identity;
      hostGone.value = false;
      world.inJob = true;
      await expect(
        handoffWindowsHostStop(
          {
            ...RESTART,
            command: "host ensure",
            args: ["host", "ensure", "--lifecycle-origin", "desktop"],
          },
          () => Promise.resolve(false),
        ),
      ).rejects.toMatchObject({
        code: "E_SERVICE_CONTROL_FAILED",
        details: {
          reason: "windows-host-ancestry",
          command: "host ensure",
          ancestryCause,
          job: "in-job",
        },
      });
      expect(world.scheduler.commands).toEqual([]);
      expect(world.executed).toEqual([]);
    },
  );

  it.each([
    ["scan-timeout", { ...ok(""), exitCode: -1, timedOut: true }],
    ["scan-empty", ok("  ")],
    ["scan-invalid", ok("malformed output")],
    ["scan-failed", { ...ok(""), exitCode: 1 }],
  ] as const)(
    "separates %s from a failed job probe",
    async (ancestryCause, result) => {
      hostGone.value = false;
      world.probeFails = true;
      runner.run = async (command, args) =>
        command === "powershell.exe" ? result : world.run(command, args);
      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        code: "E_SERVICE_CONTROL_FAILED",
        details: {
          reason: "windows-host-ancestry",
          command: "host restart",
          ancestryCause,
          job: "probe-failed",
        },
      });
      expect(world.scheduler.commands).toEqual([]);
      expect(world.executed).toEqual([]);
    },
  );

  it("does not probe an unrelated caller", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.jobProbes).toEqual([]);
  });

  describe("when the process table cannot be read", () => {
    it("a live published host with unknown ancestry is refused from a restrictive job", async () => {
      world.table = "unreadable";
      await publishHost(process.pid);

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
      expect(world.scheduler.commands).toEqual([]);

      world.inJob = true;
      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: expect.stringContaining(
          "Run the command from a terminal outside Traycer.",
        ),
      });
      expect(world.executed).toEqual([]);
    });

    it.each([
      { name: "no published host", arrange: unpublishHost },
      {
        name: "a published host that is gone",
        arrange: async () => {
          await publishHost(HOST_PID);
          hostGone.value = true;
        },
      },
    ])(
      "$name: no slot was observed, so the command runs locally, starting nothing",
      async ({ arrange }) => {
        world.table = "unreadable";
        world.inJob = true;
        await arrange();

        await expect(
          handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
        ).resolves.toBeNull();

        expect(world.jobProbes).toEqual([]);
        expect(world.scheduler.commands).toEqual([]);
        await expectNothingChanged();
      },
    );
  });

  describe("when the job probe fails", () => {
    it("a proven unrelated caller runs locally", async () => {
      world.table = BESIDE_HOST;
      world.inJob = true;
      world.probeFails = true;
      await publishHost(HOST_PID);

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
      await expectNothingChanged();
    });

    it("a distant host ancestor: the command is still handed off and exits, never asking the job", async () => {
      world.table = UNDER_HOST;
      world.probeFails = true;

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff).toBe(true);
      expect(world.executed).toEqual([RESTART]);
      expect(world.jobProbes.filter((probe) => !probe.worker)).toEqual([]);
    });

    it("the direct host: the command runs locally and no probe is started", async () => {
      world.table = DIRECT_HOST;
      world.inJob = true;
      world.probeFails = true;
      await publishHost(HOST_PID);

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
      expect(world.jobProbes).toEqual([]);
    });
  });

  it("refuses a command that needs the terminal's input, before any hand-off", async () => {
    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(true)),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "This command needs input and must be run from a terminal outside Traycer.",
    });
    expect(world.scheduler.commands).toEqual([]);
    await expectNothingChanged();
  });

  it.each([
    "input",
    "identity",
    "profile",
    "image",
    "bootstrap",
    "create",
    "start",
  ] as const)(
    "a proven outside caller falls back locally when %s prevents hand-off",
    async (failure) => {
      world.table = BESIDE_HOST;
      world.inJob = true;
      if (failure === "identity") world.probeIdentity = "bad";
      if (failure === "profile") osHome.account = join(osHome.current, "other");
      if (failure === "image") cli.matches = false;
      if (failure === "bootstrap") secure.ok = false;
      if (failure === "create") world.scheduler.refuse = "/Create";
      if (failure === "start") world.runFails = true;

      await expect(
        handoffWindowsHostStop(RESTART, () =>
          Promise.resolve(failure === "input"),
        ),
      ).resolves.toBeNull();
      await expectNothingChanged();
    },
  );

  it("a security exception refuses the hand-off", async () => {
    secure.throws = true;
    world.table = UNDER_HOST;
    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toThrow("security unavailable");
    await expectNothingChanged();
  });

  it("preserves a foreign task at the create gate", async () => {
    const foreign = hostTaskXml("LeastPrivilege");
    setWindowsDefinitionDepsForTests({
      queryTaskXml: async (name) => {
        if (name === hostTaskName) return { kind: "xml", xml: foreign };
        if (name.includes("Handoff-")) {
          world.scheduler.tasks.set(name, foreign);
          return { kind: "xml", xml: foreign };
        }
        return { kind: "absent" };
      },
      predictCli: () => Promise.reject(new Error("not used")),
      resolveCli: () => Promise.reject(new Error("not used")),
    });
    world.table = UNDER_HOST;
    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toThrow();
    expect(
      world.scheduler.commands.filter((command) => command[0] === "/Delete"),
    ).toEqual([]);
    expect(
      [...world.scheduler.tasks.keys()].filter((name) =>
        name.includes("Handoff-"),
      ),
    ).toHaveLength(1);
    expect(
      (await bootstrapFiles()).filter((name) =>
        name.startsWith(HANDOFF_PREFIX),
      ),
    ).toEqual([]);
  });

  it("refuses a percent in the launcher profile", async () => {
    osHome.current = join(osHome.current, "profile%name");
    osHome.account = osHome.current;
    world.bootstrapDir = join(osHome.current, ".traycer-bootstrap");
    await publishHost(HOST_PID);
    world.table = UNDER_HOST;
    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toThrow("path contains %");
    await expectNothingChanged();
  });

  it("lets a command that needs input run where it needs no hand-off", async () => {
    world.table = NO_HOST;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(true)),
    ).resolves.toBeNull();
  });
});

describe("the hand-off task and its launcher", () => {
  it("does not clean an old hand-off while its registered task is active", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    const launcher = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.vbs`);
    const paths = [
      join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.json`),
      launcher,
      join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.refused`),
    ];
    await mkdir(world.bootstrapDir, { recursive: true });
    const old = new Date(Date.now() - 2 * 60 * 60 * 1_000);
    for (const path of paths) {
      await writeFile(path, "old");
      await utimes(path, old, old);
    }
    const taskName = windowsHandoffTaskName(id);
    world.scheduler.tasks.set(
      taskName,
      buildWindowsHandoffTaskXml(launcher, hostTaskXml("LeastPrivilege")),
    );
    world.taskState = () => "4";

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(paths.every((path) => existsSync(path))).toBe(true);
    expect(world.scheduler.tasks.has(taskName)).toBe(true);
    expect(
      world.scheduler.commands.some(
        (command) => command[0] === "/Delete" && command[2] === taskName,
      ),
    ).toBe(false);
  });

  it("publishes an unsuccessful receipt when a real worker sees process fatal", async () => {
    world.autoStart = true;
    vi.spyOn(runnerExit, "isProcessFatal").mockReturnValue(true);

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).resolves.toBe(true);

    expect(world.workerExit).toBe(1);
    expect(world.executed).toEqual([RESTART]);
    const receiptName = (await bootstrapFiles()).find((name) =>
      name.startsWith("handoff-failure-"),
    );
    expect(
      JSON.parse(
        await readFile(join(world.bootstrapDir, receiptName ?? ""), "utf8"),
      ),
    ).toEqual({
      command: RESTART.command,
      message: "the CLI process failed while this command was running",
    });
  });

  it.each([
    {
      host: "an unattended boot task",
      xml: () => hostTaskXml("HighestAvailable"),
      logon: "S4U",
      level: "HighestAvailable",
    },
    {
      host: "a boot task at the least privilege",
      xml: () => hostTaskXml("LeastPrivilege"),
      logon: "S4U",
      level: "LeastPrivilege",
    },
    {
      host: "a login task",
      xml: () => hostTaskXml(null),
      logon: "InteractiveToken",
      level: "LeastPrivilege",
    },
  ])(
    "is registered like $host: the same principal, no trigger, hidden, never restarted",
    async ({ xml, logon, level }) => {
      world.scheduler.tasks.set(hostTaskName, xml());
      let registered = "";
      world.scheduler.onVerb = (verb, name) => {
        if (verb === "/Create" && name.includes("Handoff-"))
          registered = world.scheduler.tasks.get(name) ?? "";
      };

      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

      expect(registered).toContain(`<UserId>${CALLER_SID}</UserId>`);
      expect(registered).toContain(`<LogonType>${logon}</LogonType>`);
      expect(registered).toContain(`<RunLevel>${level}</RunLevel>`);
      expect(registered).toContain("<Triggers />");
      expect(registered).not.toMatch(/<(Boot|Logon|Time|Calendar)Trigger/u);
      expect(registered).not.toContain("RestartOnFailure");
      expect(registered).toMatch(/<Hidden>true<\/Hidden>/u);
      expect(registered).toMatch(/<AllowStartOnDemand>true</u);
    },
  );

  it("runs the verified CLI hidden through a private launcher that sets the caller's profile and slot", async () => {
    let launcher = "";
    let action = "";
    world.scheduler.onVerb = (verb, name) => {
      if (verb === "/Create" && name.includes("Handoff-"))
        action = world.scheduler.tasks.get(name) ?? "";
    };
    world.duringProof = async () => {
      const files = await bootstrapFiles();
      const name = files.find((file) => file.endsWith(".vbs")) ?? "";
      launcher = (await readFile(join(world.bootstrapDir, name))).toString(
        "utf16le",
      );
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(secure.secured.length).toBeGreaterThan(0);
    expect(secure.secured.every((path) => path === world.bootstrapDir)).toBe(
      true,
    );
    expect(action).toContain("wscript.exe");
    expect(action).toContain(`${HANDOFF_PREFIX}`);
    expect(action).toMatch(/-[0-9a-f-]{36}\.vbs/u);
    expect(launcher).toContain(`profile("USERPROFILE") = "${osHome.current}"`);
    expect(launcher).toContain(`profile("HOME") = "${osHome.current}"`);
    expect(launcher).toContain(
      label.devSlot === null
        ? 'If Len(profile("DEV_DESKTOP_SLOT")) > 0 Then profile.Remove "DEV_DESKTOP_SLOT"'
        : `profile("DEV_DESKTOP_SLOT") = "${label.devSlot}"`,
    );
    expect(launcher).toMatch(
      /WScript\.Quit shell\.Run\("""C:\\Program Files\\Traycer\\traycer\.exe"" ""--windows-host-stop-worker"" ""[0-9a-f-]{36}""", 0, True\)/u,
    );
  });

  it.each([
    { slot: "3", line: 'profile("DEV_DESKTOP_SLOT") = "3"' },
    {
      slot: null,
      line: 'If Len(profile("DEV_DESKTOP_SLOT")) > 0 Then profile.Remove "DEV_DESKTOP_SLOT"',
    },
  ])(
    "the launcher pins the slot to $slot, never inheriting the scheduler's",
    ({ slot, line }) => {
      const bytes = buildWindowsHandoffLauncherBytes(
        cli.path,
        "C:\\Users\\me",
        slot,
        "00000000-0000-4000-8000-000000000001",
      ).toString("utf16le");

      expect(bytes).toContain(`${line}\r\n`);
      expect(bytes).toContain('profile("TRAYCER_NONINTERACTIVE") = "1"');
      // The slot is settled before the worker is marked and started.
      expect(bytes.indexOf(line)).toBeLessThan(
        bytes.indexOf('profile("TRAYCER_NONINTERACTIVE")'),
      );
      expect(bytes.indexOf(line)).toBeLessThan(bytes.indexOf("shell.Run"));
      expect(bytes).not.toMatch(/On Error Resume Next/iu);
    },
  );

  it("the launcher is BOM-prefixed UTF-16LE", () => {
    const bytes = buildWindowsHandoffLauncherBytes(
      cli.path,
      "C:\\Users\\me",
      null,
      "00000000-0000-4000-8000-000000000001",
    );

    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
  });

  it("marks the worker non-interactive, so a handed-off command takes the branch that never prompts", async () => {
    let launcher = "";
    world.duringProof = async () => {
      const name = (await bootstrapFiles()).find((file) =>
        file.endsWith(".vbs"),
      );
      launcher = (
        await readFile(join(world.bootstrapDir, name ?? ""))
      ).toString("utf16le");
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(launcher).toContain('profile("TRAYCER_NONINTERACTIVE") = "1"');
    // The worker's environment is what the launcher sets and nothing else.
    const workerEnv: Record<string, string> = {};
    for (const match of launcher.matchAll(
      /profile\("([A-Z_]+)"\) = "([^"]*)"/gu,
    ))
      workerEnv[match[1] ?? ""] = match[2] ?? "";
    const flags = {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
    };
    expect(resolveRuntimeContext(flags, workerEnv).nonInteractive).toBe(true);
    expect(resolveRuntimeContext(flags, {}).nonInteractive).toBe(false);
  });

  it("a reason file left beside a claim never turns a transfer into a refusal", async () => {
    world.duringExecute = async () => {
      const name = (await bootstrapFiles()).find((file) =>
        file.endsWith(".claimed.json"),
      );
      const id =
        new RegExp(
          `^${HANDOFF_PREFIX.replaceAll(".", "\\.")}(${UUID})`,
          "u",
        ).exec(name ?? "")?.[1] ?? "";
      await writeFile(
        join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.refused`),
        "Traycer's data folder changed. Run the command again.",
      );
    };

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    expect(handoff).toBe(true);
    expect(world.executed).toEqual([RESTART]);
  });

  it("the record names the typed command, the caller's incarnation and the resolved profile and root", async () => {
    let record = "";
    world.duringProof = async () => {
      const files = await bootstrapFiles();
      const name = files.find(isPendingRecord);
      record = await readFile(join(world.bootstrapDir, name ?? ""), "utf8");
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(JSON.parse(record)).toEqual({
      request: RESTART,
      profile: osHome.current,
      dataRoot: join(osHome.current, ".traycer"),
      slot: label.devSlot,
      imageSha256: "a".repeat(64),
      callerPid: process.pid,
      callerStartIdentity: CALLER_IDENTITY,
    });
  });

  it("is deleted, with its launcher, once the worker has run the command", async () => {
    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.executed).toEqual([RESTART]);
    expect(world.scheduler.tasks.size).toBe(1);
    const statusName = (await bootstrapFiles()).find((name) =>
      name.startsWith("handoff-failure-"),
    );
    expect(statusName).toBeDefined();
    expect(
      JSON.parse(
        await readFile(join(world.bootstrapDir, statusName ?? ""), "utf8"),
      ),
    ).toMatchObject({
      kind: "finished",
      command: "host restart",
      message: "restarted",
    });
  });
});

describe("the transfer", () => {
  it("runs the worker's proofs before it claims the record, and the command only after", async () => {
    const proofs: string[][] = [];
    world.duringProof = async () => {
      proofs.push(await bootstrapFiles());
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    const during = proofs.at(-1) ?? [];
    expect(during.filter(isPendingRecord)).toHaveLength(1);
    expect(during.some((name) => name.endsWith(".claimed.json"))).toBe(false);
    const atExecute = world.atExecute;
    expect(atExecute.some((name) => name.endsWith(".claimed.json"))).toBe(true);
    expect(atExecute.some(isPendingRecord)).toBe(false);
  });

  it("a host-owned caller is waited for by its recorded incarnation before the command runs", async () => {
    let callerGoneBeforeCommand = false;
    world.duringExecute = () => {
      callerGoneBeforeCommand = world.waits.length === 1;
      return Promise.resolve();
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.waits).toEqual([
      { pid: process.pid, identity: CALLER_IDENTITY },
    ]);
    expect(callerGoneBeforeCommand).toBe(true);
  });

  describe.each([
    {
      proof: "the worker runs under another user profile",
      arrange: () => {
        world.duringProof = () => {
          osHome.account = join(osHome.current, "other");
          return Promise.resolve();
        };
      },
      reason:
        "Windows started the command under a different user profile. Nothing was changed.",
    },
    {
      proof: "the data folder is no longer the one recorded",
      arrange: () => {
        world.tamper = async (pending) => {
          const record = JSON.parse(await readFile(pending, "utf8"));
          await writeFile(
            pending,
            JSON.stringify({ ...record, dataRoot: "D:\\Elsewhere" }),
          );
        };
      },
      reason: "Traycer's data folder changed. Run the command again.",
    },
    {
      proof: "the CLI image is no longer the one recorded",
      arrange: () => {
        world.tamper = () => {
          cli.sha256 = "b".repeat(64);
          return Promise.resolve();
        };
      },
      reason:
        "Traycer changed while the command was starting. Nothing was changed.",
    },
  ])("when $proof", ({ arrange, reason }) => {
    it("the worker never claims, runs nothing and leaves its reason, which the foreground reports", async () => {
      arrange();
      const before = clock.now;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: `Traycer could not continue this command outside the terminal. ${reason}`,
      });

      // The wait ends on the reason file, not at the end of the claim window.
      expect(clock.now - before).toBeLessThan(10_000);
      expect(world.workerExit).toBe(1);
      expect(world.waits).toEqual([]);
      await expectNothingChanged();
      expect(await bootstrapFiles()).not.toContainEqual(
        expect.stringMatching(/\.(claimed\.json|refused)$/u),
      );
    });
  });

  it("a worker that finds no record does nothing", async () => {
    const id = "00000000-0000-4000-8000-000000000001";

    await expect(world.startWorker(id)).resolves.toBe(1);

    expect(world.executed).toEqual([]);
    expect(world.jobProbes).toEqual([]);
    expect(await bootstrapFiles()).toEqual([]);
  });

  it("a worker that arrives after the foreground withdrew finds nothing and runs nothing", async () => {
    world.autoStart = false;
    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toMatchObject({
      message:
        "Traycer could not continue this command outside the terminal. Nothing was stopped. Run the command again.",
    });
    const [id] = world.runs.map((name) => /Handoff-(.+)$/u.exec(name)?.[1]);

    await expect(world.startWorker(id ?? "")).resolves.toBe(1);

    expect(world.executed).toEqual([]);
    await expectNothingChanged();
  });

  it("a worker still in its proofs when the foreground withdraws loses its claim and runs nothing", async () => {
    const proving = Promise.withResolvers<void>();
    const withdrawn = Promise.withResolvers<void>();
    world.autoStart = false;
    let worker: Promise<number> = Promise.resolve(-1);
    world.scheduler.onVerb = (verb) => {
      // The task is deleted only after the foreground has withdrawn.
      if (verb === "/Delete") withdrawn.resolve();
    };
    world.duringProof = async () => {
      proving.resolve();
      await withdrawn.promise;
    };
    const base = world.run;
    runner.run = async (command, args) => {
      const result = await base(command, args);
      if (command === "schtasks" && args[0] === "/Run") {
        const id = /Handoff-(.+)$/u.exec(args[2] ?? "")?.[1] ?? "";
        worker = world.startWorker(id);
        await proving.promise;
      }
      return result;
    };

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toMatchObject({
      message:
        "Traycer could not continue this command outside the terminal. Nothing was stopped. Run the command again.",
    });

    await expect(worker).resolves.toBe(1);
    expect(world.executed).toEqual([]);
    await expectNothingChanged();
  });

  it("a demand that reports failure after the worker claimed still counts as started", async () => {
    world.scheduler.onVerb = () => undefined;
    const base = world.run;
    runner.run = async (command, args) => {
      const result = await base(command, args);
      if (command === "schtasks" && args[0] === "/Run")
        throw new Error("the /Run reply was lost");
      return result;
    };

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    expect(handoff).toBe(true);
    expect(world.executed).toEqual([RESTART]);
  });

  it.each([
    {
      failure: "no host task to copy",
      arrange: () => world.scheduler.tasks.delete(hostTaskName),
      reason: "Windows could not confirm how Traycer starts on this computer.",
      verbs: [],
    },
    {
      failure: "the bootstrap folder cannot be secured",
      arrange: () => {
        secure.ok = false;
      },
      reason: "Windows could not secure this command. Run the command again.",
      verbs: [],
    },
    {
      failure: "a CLI image that is not the installed one",
      arrange: () => {
        cli.matches = false;
      },
      reason: "Run the command again using the installed Traycer CLI.",
      verbs: [],
    },
  ])(
    "refuses before creating anything when there is $failure",
    async ({ arrange, reason, verbs }) => {
      arrange();

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: `Traycer could not continue this command outside the terminal. ${reason}`,
      });

      expect(world.scheduler.commands).toEqual(verbs);
      expect(world.runs).toEqual([]);
      expect(world.executed).toEqual([]);
      expect(
        (await bootstrapFiles()).filter((name) => name.startsWith("handoff-")),
      ).toEqual([]);
    },
  );

  describe("the refusal names a fixed stage and a classified reason, never the raw failure", () => {
    const PRIVATE = "C:\\Users\\private-person\\AppData\\Local\\Traycer";
    const stage = (action: string, reason: string | null): string =>
      `Traycer could not continue this command outside the terminal. Windows could not ${action} the task for this command.${reason === null ? "" : ` ${reason}`}`;

    /** Makes the Scheduler verb fail with `error` the way the process runner reports it. */
    function failVerb(verb: "/Create" | "/Run", error: Error): void {
      const base = world.run;
      runner.run = (command, args) =>
        command === "schtasks" && args[0] === verb
          ? Promise.reject(error)
          : base(command, args);
    }

    const deniedFailure = new ProcessRunError(
      `schtasks /Create /XML ${PRIVATE}\\handoff.xml exited 1`,
      "schtasks",
      ["/Create", "/XML", `${PRIVATE}\\handoff.xml`],
      1,
      "",
      `ERROR: Access is denied. (${PRIVATE})`,
    );

    /** What the hand-off logged about the failed task step. */
    const taskFailureLogs = () =>
      cliLog.debug.mock.calls.filter(
        ([message]) => message === "Windows hand-off task failed",
      );

    /** The refusal carries neither the command line nor the private path. */
    function expectNoLeak(failure: unknown): void {
      const text = `${String(failure)} ${JSON.stringify(failure)}`;
      expect(text).not.toContain("private-person");
      expect(text).not.toContain("schtasks");
      expect(text).not.toContain("/XML");
      expect(text).not.toContain("/RU");
    }

    it("reports denied task creation without exposing command details", async () => {
      failVerb("/Create", deniedFailure);

      const failure = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      ).catch((cause: unknown) => cause);

      expect(failure).toMatchObject({
        message: stage("create", "Windows denied access."),
      });
      expectNoLeak(failure);
      await expectNothingChanged();
    });

    it("reports a Scheduler timeout with the established timeout reason", async () => {
      failVerb(
        "/Create",
        new ProcessTimeoutError(
          "the task command timed out",
          "schtasks",
          ["/Create", "/XML", `${PRIVATE}\\\\handoff.xml`],
          1,
          "",
          "",
          5_000,
        ),
      );

      const failure = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      ).catch((cause: unknown) => cause);

      expect(failure).toMatchObject({
        message: stage("create", "Windows timed out."),
      });
      expectNoLeak(failure);
      await expectNothingChanged();
    });

    it("a plain failure with no class: the stage alone", async () => {
      world.scheduler.refuse = "/Create";

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({ message: stage("create", null) });

      expect(world.runs).toEqual([]);
      await expectNothingChanged();
    });

    it("a refused start: the stage alone, removing the task and its record", async () => {
      world.runFails = true;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({ message: stage("start", null) });

      expect(world.runs).toHaveLength(1);
      await expectNothingChanged();
    });

    it.each([
      {
        name: "another account's task",
        arrange: (name: string) => {
          const xml = world.scheduler.tasks.get(name) ?? "";
          world.scheduler.tasks.set(
            name,
            xml.replaceAll(CALLER_SID, "S-1-5-21-9-9-9-500"),
          );
        },
        reason: "The task belongs to another Windows account.",
      },
      {
        name: "a task whose owner cannot be confirmed",
        arrange: () => {
          world.scheduler.unreadable.has = (task) => task.includes("Handoff-");
        },
        reason: "Windows could not confirm that this account owns the task.",
      },
    ])(
      "the check step with $name: classified, never the gate's raw words",
      async ({ arrange, reason }) => {
        world.scheduler.onVerb = (verb, name) => {
          if (verb === "/Create" && name.includes("Handoff-")) arrange(name);
        };

        const failure = await handoffWindowsHostStop(RESTART, () =>
          Promise.resolve(false),
        ).catch((cause: unknown) => cause);

        expect(failure).toMatchObject({ message: stage("check", reason) });
        expectNoLeak(failure);
        expect(taskFailureLogs()).toHaveLength(1);
        expect(world.executed).toEqual([]);
      },
    );

    it("an unreadable definition before the task exists is a check failure, classified", async () => {
      world.scheduler.unreadable.has = (name) => name.includes("Handoff-");

      const failure = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      ).catch((cause: unknown) => cause);

      expect(failure).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining("Windows could not check the task"),
      });
      expect(String(failure)).not.toContain("Nothing was stopped");
      expect(world.runs).toEqual([]);
      expect(world.executed).toEqual([]);
    });

    it("a data move writes no CLI log: the fixed wording reaches the person, the cause stays unlogged", async () => {
      failVerb("/Create", deniedFailure);

      const failure = await handoffWindowsDataMove(
        {
          kind: "move",
          id: newMigrationId(),
          revision: 1,
          acceptedDigest: null,
          plannedDigest: null,
        },
        resolveDataRoot(osHome.current, "win32").root,
      ).catch((cause: unknown) => cause);

      expect(failure).toMatchObject({
        message: stage("create", "Windows denied access."),
      });
      expectNoLeak(failure);
      expect(taskFailureLogs()).toEqual([]);
    });

    it("a worker's reason file wins over the failure the foreground retained", async () => {
      world.tamper = async (pending) => {
        const record = JSON.parse(await readFile(pending, "utf8"));
        await writeFile(
          pending,
          JSON.stringify({ ...record, dataRoot: "D:\\Elsewhere" }),
        );
      };
      const base = world.run;
      runner.run = async (command, args) => {
        const result = await base(command, args);
        if (command === "schtasks" && args[0] === "/Run")
          throw new Error("the /Run reply was lost");
        return result;
      };

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: `Traycer could not continue this command outside the terminal. Traycer's data folder changed. Run the command again.`,
      });
      expect(world.executed).toEqual([]);
    });
  });

  it("states that it is unconfirmed, never that nothing stopped, when Windows will not prove the withdrawal", async () => {
    world.autoStart = false;
    faults.unlink.remaining = Number.POSITIVE_INFINITY;

    const failure = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    ).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message:
        "Traycer could not confirm whether this command will continue. Check `traycer host status` before running it again.",
    });
    expect(String(failure)).not.toContain("Nothing was stopped");
    expect(world.executed).toEqual([]);
  });

  it("cleans up the task, launcher and definition before reporting an unconfirmed withdrawal", async () => {
    world.autoStart = false;
    faults.unlink.remaining = Number.POSITIVE_INFINITY;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toMatchObject({
      message: expect.stringContaining("could not confirm"),
    });

    expect(world.scheduler.tasks.size).toBe(1);
    expect(world.scheduler.tasks.has(hostTaskName)).toBe(true);
    const left = await bootstrapFiles();
    expect(left.some((name) => name.endsWith(".vbs"))).toBe(false);
    expect(left.some((name) => name.endsWith(".xml"))).toBe(false);
  });
});

describe("refusing the maintenance lease inside a job", () => {
  it("lets a lease outside every job run", async () => {
    world.table = BESIDE_HOST;
    world.inJob = false;

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
  });

  it("lets a proven outside caller run locally even in a restrictive job", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
  });

  it("probes an interpreter parent and lets it run outside a job", async () => {
    world.table = INTERPRETER_PARENT;
    world.inJob = false;

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();

    expect(world.jobProbes).toEqual([{ pid: process.pid, worker: false }]);
  });

  it("refuses an unproven caller in a restrictive job through its own protocol's error", async () => {
    world.table = INTERPRETER_PARENT;
    world.inJob = true;

    await expect(refuseWindowsMaintenanceInJob()).rejects.toMatchObject({
      message:
        "Traycer could not continue this command outside the terminal. Run maintenance from a terminal outside Traycer.",
    });
  });

  it("refuses confirmed indirect host ancestry before checking job membership", async () => {
    world.table = UNDER_HOST;

    await expect(refuseWindowsMaintenanceInJob()).rejects.toMatchObject({
      message: expect.stringContaining("Run maintenance from a terminal"),
    });
    expect(world.jobProbes).toEqual([]);
  });

  it.each([
    { name: "no host for the slot", table: NO_HOST },
    { name: "the host as the direct parent", table: DIRECT_HOST },
  ])(
    "$name: the lease runs as it always did, inside a job",
    async ({ table }) => {
      world.table = table;
      world.inJob = true;
      if (table === NO_HOST) await unpublishHost();

      await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
    },
  );

  it("an unknown caller (the chain cannot be validated) in a restrictive job is refused, as it needs the host's exit not to end it", async () => {
    world.table = LIVE_CHAIN_MISSING_LINK;
    world.inJob = true;

    await expect(refuseWindowsMaintenanceInJob()).rejects.toMatchObject({
      message: expect.stringContaining("Run maintenance from a terminal"),
    });
  });

  it("an unreadable table with a live published host is a live slot: a restrictive job is refused", async () => {
    world.table = "unreadable";
    world.inJob = true;
    await publishHost(process.pid);

    await expect(refuseWindowsMaintenanceInJob()).rejects.toMatchObject({
      message: expect.stringContaining("Run maintenance from a terminal"),
    });
  });

  it("an unreadable table with no published host is no evidence of a live slot: the lease runs", async () => {
    world.table = "unreadable";
    world.inJob = true;
    await unpublishHost();

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
  });

  it("asks nothing off Windows", async () => {
    setPlatform("linux");
    world.inJob = true;

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
    expect(world.jobProbes).toEqual([]);
  });
});

describe("recognising the worker invocation", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const argv = (...rest: string[]): string[] => ["node", "traycer", ...rest];

  it("selects exactly the worker form with a well-formed id", () => {
    expect(
      selectWindowsHostStopWorker(argv("--windows-host-stop-worker", id)),
    ).toBe(id);
  });

  it.each([
    argv("host", "restart"),
    argv("--windows-host-stop-worker"),
    argv("--windows-host-stop-worker", "not-an-id"),
    argv("--windows-host-stop-worker", id, "--json"),
    argv("host", "--windows-host-stop-worker", id),
  ])("selects nothing from %j", (...argvs) => {
    expect(selectWindowsHostStopWorker(argvs)).toBeNull();
  });

  it("selects nothing off Windows", () => {
    setPlatform("linux");

    expect(
      selectWindowsHostStopWorker(argv("--windows-host-stop-worker", id)),
    ).toBeNull();
  });
});

describe("the worker's claim by rename", () => {
  it.each(["EBUSY", "EPERM", "EACCES"])(
    "retries a %s sharing error and then claims, still comparing the claimed bytes",
    async (code) => {
      faults.rename.remaining = 1;
      faults.rename.code = code;

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff).toBe(true);
      expect(faults.rename.calls).toBe(2);
      expect(world.executed).toEqual([RESTART]);
    },
  );

  it("runs the command when a sharing lock clears before the 400 ms retry", async () => {
    const startedAt = clock.now;
    faults.rename.lockedUntil = startedAt + 390;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).resolves.toBe(true);

    expect(clock.now - startedAt).toBe(400);
    expect(faults.rename.calls).toBe(5);
    expect(world.executed).toEqual([RESTART]);
  });

  it("gives up after five attempts without claiming or running the command", async () => {
    faults.rename.remaining = Number.POSITIVE_INFINITY;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toMatchObject({
      message:
        "Traycer could not continue this command outside the terminal. Nothing was stopped. Run the command again.",
    });

    expect(faults.rename.calls).toBe(5);
    expect(world.workerExit).toBe(1);
    await expectNothingChanged();
  });

  it("ENOENT is final at once: the record is gone, so nobody claims it", async () => {
    faults.rename.remaining = Number.POSITIVE_INFINITY;
    faults.rename.code = "ENOENT";

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED });

    expect(faults.rename.calls).toBe(1);
    expect(world.executed).toEqual([]);
  });

  it("a claimed record whose bytes changed is never run, and its failure is the receipt", async () => {
    faults.afterRename = async (claimed) => {
      await writeFile(claimed, "{}");
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.executed).toEqual([]);
    expect(world.workerExit).toBe(1);
    // A plain error before the body ran is reported as a fixed sentence, never
    // its own text.
    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host restart",
      message: "Traycer could not start the command. Run it again.",
    });
  });
});

describe("the caller's exact start stamp", () => {
  it("a distant ancestor forwards the table's exact stamp to the wait on the caller's handle", async () => {
    world.table = UNDER_HOST;

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.waits).toEqual([
      { pid: process.pid, identity: CALLER_IDENTITY },
    ]);
  });

  it.each([
    { name: "missing", stamp: null },
    { name: "malformed", stamp: "not-a-filetime" },
  ])(
    "a distant ancestor whose stamp is $name refuses before creating anything",
    async ({ stamp }) => {
      world.table = UNDER_HOST.map((entry) =>
        entry.ProcessId === process.pid
          ? { ...entry, CallerStartIdentity: stamp }
          : entry,
      );

      world.probeFails = true;
      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message:
          "Traycer could not continue this command outside the terminal. Windows could not identify this command. Run the command again.",
      });

      expect(world.scheduler.commands).toEqual([]);
      await expectNothingChanged();
    },
  );

  it.each([null, "not-a-filetime"])(
    "a missing or malformed scan stamp uses the native caller identity: %s",
    async (stamp) => {
      world.table = UNDER_HOST.map((entry) =>
        entry.ProcessId === process.pid
          ? { ...entry, CallerStartIdentity: stamp }
          : entry,
      );
      world.probeIdentity = "133888888888888888";

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );
      expect(handoff).toBe(true);
      expect(world.waits).toEqual([
        { pid: process.pid, identity: "133888888888888888" },
      ]);
      expect(world.executed).toEqual([RESTART]);
    },
  );
});

describe("the worker proves the host's exit cannot end it, by ancestry", () => {
  const PFX = "Traycer could not continue this command outside the terminal.";
  const UNPROVEN = `${PFX} Traycer could not confirm the hidden worker runs outside this terminal. Nothing was changed.`;
  const LAUNCHER_PID = fixturePid(6_001);
  const MIDDLE_PID = fixturePid(6_600);
  const MISSING_PID = fixturePid(6_999);

  /** A workers' tables: a slot process at `created` times, and the worker with `chain`. */
  const slot = (pid: number, created: number): TableRow =>
    rowAt(pid, INIT_PID, true, created);

  /** The foreground command is handed off with this worker snapshot. */
  async function handedOff(
    workerTable: readonly TableRow[] | "unreadable",
  ): Promise<unknown> {
    world.workerTable = workerTable;
    return handoffWindowsHostStop(RESTART, () => Promise.resolve(false)).catch(
      (error: unknown) => error,
    );
  }

  async function expectRefusedBeforeClaim(failure: unknown): Promise<void> {
    expect(failure).toMatchObject({ message: UNPROVEN });
    const text = `${String(failure)} ${JSON.stringify(failure)}`;
    expect(text).not.toMatch(/powershell|ProcessId|schema|\.json|C:\\/iu);
    expect(faults.rename.calls).toBe(0);
    expect(world.executed).toEqual([]);
    await expectNothingChanged();
  }

  describe("a chain that proves it", () => {
    it.each([
      {
        name: "a genuine root with no parent at all",
        table: [slot(HOST_PID, 10), workerRow(0, 0, WORKER_CREATED)],
      },
      {
        name: "a verified ancestor older than every slot process",
        table: WORKER_OUTSIDE_SLOT,
      },
      {
        name: "an ancestor older than the cutoff whose own parent is missing",
        table: [
          slot(HOST_PID, 10),
          rowAt(SCHEDULER_PID, MISSING_PID, false, 2),
          workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a chain through verified non-slot parents down to a root",
        table: [
          slot(HOST_PID, 10),
          rowAt(MIDDLE_PID, 0, false, 5),
          rowAt(SCHEDULER_PID, MIDDLE_PID, false, 20),
          workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a parent older than the published host but older than the oldest launcher too",
        table: [
          slot(LAUNCHER_PID, 12),
          slot(HOST_PID, 40),
          rowAt(SCHEDULER_PID, MISSING_PID, false, 8),
          workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
        ],
      },
    ])("$name: the worker claims and runs the command", async ({ table }) => {
      const handoff = await handedOff(table);

      expect(handoff).toBe(true);
      expect(world.executed).toEqual([RESTART]);
    });

    it("no live slot process at all: the worker claims, whatever its own chain looks like", async () => {
      const handoff = await handedOff([
        workerRow(MISSING_PID, MISSING_PID, WORKER_CREATED),
      ]);

      expect(handoff).toBe(true);
      expect(world.executed).toEqual([RESTART]);
    });

    it("a slot process that is the worker's own descendant is not a live host", async () => {
      const handoff = await handedOff([
        workerRow(MISSING_PID, MISSING_PID, WORKER_CREATED),
        rowAt(MIDDLE_PID, process.pid, true, 60),
      ]);

      expect(handoff).toBe(true);
      expect(world.executed).toEqual([RESTART]);
    });
  });

  describe("a chain that does not: refused before the rename, in fixed words", () => {
    it.each([
      {
        name: "a parent older than the host but younger than the oldest slot launcher, with its own parent missing",
        table: [
          slot(LAUNCHER_PID, 10),
          slot(HOST_PID, 40),
          rowAt(SCHEDULER_PID, MISSING_PID, false, 25),
          workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a slot process as the worker's parent",
        table: [
          slot(HOST_PID, 10),
          workerRow(HOST_PID, HOST_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a slot process further up a verified chain",
        table: [
          slot(HOST_PID, 20),
          rowAt(MIDDLE_PID, HOST_PID, false, 30),
          workerRow(MIDDLE_PID, MIDDLE_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a parent that is missing from the table, below the cutoff",
        table: [
          slot(HOST_PID, 10),
          workerRow(MISSING_PID, MISSING_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a reused parent: the claimed parent is not the process in the table",
        table: [
          slot(HOST_PID, 10),
          rowAt(SCHEDULER_PID, 0, false, 2),
          workerRow(SCHEDULER_PID, MIDDLE_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a parent created at the same time as the worker",
        table: [
          slot(HOST_PID, 10),
          rowAt(SCHEDULER_PID, 0, false, WORKER_CREATED),
          workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a parent created after the worker",
        table: [
          slot(HOST_PID, 10),
          rowAt(SCHEDULER_PID, 0, false, WORKER_CREATED + 5),
          workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a parent whose creation time is unknown",
        table: [
          slot(HOST_PID, 10),
          rowAt(SCHEDULER_PID, 0, false, 0),
          workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a slot process whose creation time is unknown, so the cutoff cannot be used",
        table: [
          slot(HOST_PID, 0),
          rowAt(SCHEDULER_PID, MISSING_PID, false, 2),
          workerRow(SCHEDULER_PID, SCHEDULER_PID, WORKER_CREATED),
        ],
      },
      {
        name: "a worker row that is missing from its own snapshot",
        table: [slot(HOST_PID, 10), rowAt(SCHEDULER_PID, 0, false, 2)],
      },
      {
        name: "a worker row that is itself a slot process",
        table: [
          slot(HOST_PID, 10),
          { ...workerRow(0, 0, WORKER_CREATED), Slot: true },
        ],
      },
    ])("$name", async ({ table }) => {
      await expectRefusedBeforeClaim(await handedOff(table));
    });

    it("a process table that cannot be read", async () => {
      await expectRefusedBeforeClaim(await handedOff("unreadable"));
    });

    it("a refusal names no raw error even when the scan itself fails with one", async () => {
      world.workerTable = "unreadable";

      const failure = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      ).catch((error: unknown) => error);

      expect(String(failure)).not.toContain("the scan failed");
    });
  });
});

describe("the caller found through its validated parent chain to the published host", () => {
  it.each([
    { name: "in a job", inJob: true },
    { name: "outside any job", inJob: false },
  ])(
    "the live chain, $name: the worker runs the command using the caller stamp and no job probe",
    async ({ inJob }) => {
      world.table = LIVE_CHAIN;
      world.inJob = inJob;
      // A different stamp from the table's would show the probe was consulted.
      world.probeIdentity = "133999999999999999";

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff).toBe(true);
      expect(world.executed).toEqual([RESTART]);
      expect(world.waits).toEqual([
        { pid: process.pid, identity: CALLER_IDENTITY },
      ]);
      expect(world.jobProbes.filter((entry) => !entry.worker)).toEqual([]);
    },
  );

  it("a host row that matches no slot path is still the host: the published incarnation decides", async () => {
    world.table = liveChain((rows) =>
      rows.map((entry) =>
        entry.ProcessId === HOST_PID ? { ...entry, Slot: false } : entry,
      ),
    );

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    expect(handoff).toBe(true);
    expect(world.executed).toEqual([RESTART]);
  });

  it("a published host on another branch leaves the unrelated caller local", async () => {
    world.table = [...BESIDE_HOST, rowAt(SHELL_PID, HOST_PID, false, 20)];
    world.inJob = true;

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    expect(handoff).toBeNull();
    expect(world.scheduler.commands).toEqual([]);
  });

  it("a verified direct host stays local even when the table has no caller stamp", async () => {
    world.table = DIRECT_HOST.map((entry) =>
      entry.ProcessId === process.pid
        ? { ...entry, CallerStartIdentity: null }
        : entry,
    );
    world.inJob = true;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).resolves.toBeNull();
  });
});
