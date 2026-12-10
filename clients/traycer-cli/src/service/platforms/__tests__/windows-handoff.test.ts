import { existsSync, readdirSync, readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  utimes,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newMigrationId } from "@traycer/protocol/config/data-migration-contracts";
import * as bootstrapRecords from "@traycer/protocol/config/data-bootstrap-records";
import { resolveDataRoot } from "@traycer/protocol/config/data-root";
import * as runnerExit from "../../../runner/exit";
import { readProcessStartIdentity } from "../../../store/process-identity";
import type {
  RunBytesResult,
  RunOptions,
  RunResult,
} from "../../process-runner";

const whoami = vi.hoisted(() => ({
  run: null as ((timeout: number) => string) | null,
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: (...args: Parameters<typeof actual.execFileSync>) => {
      if (
        whoami.run !== null &&
        String(args[0]).toLowerCase().includes("whoami")
      ) {
        const options = args[2];
        const timeout =
          typeof options === "object" && options !== null
            ? options.timeout
            : undefined;
        return whoami.run(typeof timeout === "number" ? timeout : 0);
      }
      return actual.execFileSync(...args);
    },
  };
});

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
  bytes: null as
    | ((
        options: Omit<RunOptions, "tolerateNonZeroExit">,
      ) => Promise<RunBytesResult>)
    | null,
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
    runCommandForBytes: (
      command: string,
      args: readonly string[],
      options: Omit<RunOptions, "tolerateNonZeroExit">,
    ) =>
      runner.bytes === null
        ? actual.runCommandForBytes(command, args, options)
        : runner.bytes(options),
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
    faults.onRetrySleep?.();
    return Promise.resolve();
  },
}));

const faults = vi.hoisted(() => ({
  /** How many unlinks of a pending hand-off record fail, with this code. */
  unlink: { remaining: 0, code: "EPERM" },
  /** Renames of a pending record to its claim that fail, then the renames asked. */
  rename: { remaining: 0, code: "EBUSY", calls: 0 },
  /** Runs after a pending record was renamed to its claim, with the claim's path. */
  afterRename: null as ((claimed: string) => Promise<void>) | null,
  afterResultStage: null as ((path: string) => Promise<void>) | null,
  receiptReadFailures: 0,
  syncRenameFailures: 0,
  syncRenameCalls: 0,
  onRetrySleep: null as (() => void) | null,
  /** Removing a claimed record fails, as a file still held open does. */
  stuckClaimedRemoval: false,
  claimedRemovalCode: "EBUSY",
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (typeof to === "string" && to.endsWith(".result.json")) {
        faults.syncRenameCalls += 1;
        if (faults.syncRenameFailures > 0) {
          faults.syncRenameFailures -= 1;
          throw Object.assign(new Error("sharing violation"), {
            code: "EBUSY",
          });
        }
      }
      return actual.renameSync(from, to);
    },
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (
        String(args[0]).includes("handoff-failure-") &&
        faults.receiptReadFailures > 0
      ) {
        faults.receiptReadFailures -= 1;
        throw Object.assign(new Error("sharing denied"), { code: "EACCES" });
      }
      return actual.readFile(...args);
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      await actual.writeFile(...args);
      const path = String(args[0]);
      if (/\.result\.json\.[^.]+\.tmp$/u.test(path))
        await faults.afterResultStage?.(path);
    },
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
    rm: async (
      path: string,
      options: { readonly force: boolean } | undefined,
    ) => {
      if (faults.stuckClaimedRemoval && path.endsWith(".claimed.json"))
        throw Object.assign(new Error("still open"), {
          code: faults.claimedRemovalCode,
        });
      return actual.rm(path, options);
    },
  };
});

import { noteUpdateFailureWithoutStatus } from "../../../host/windows-host-stop-handoff";
import { config } from "../../../config";
import { resolveRuntimeContext } from "../../../runner/runtime";
import { CLI_ERROR_CODES, cliError } from "../../../runner/errors";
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
  setWindowsTaskHiddenProbeForTests,
  windowsDataMoveStopTarget,
} from "../windows";
import { windowsHandoffTaskName } from "../windows-task-gate";
import {
  ProcessRunError,
  ProcessSpawnError,
  ProcessTimeoutError,
} from "../../process-runner";
import {
  handoffWindowsHostStop,
  handoffWindowsDataMove,
  clearWindowsHostHandoffFailure,
  sweepWindowsHandoffsAfterRecovery,
  readWindowsHostHandoffFailure,
  refuseWindowsMaintenanceInJob,
  runWindowsHostStopWorker,
  selectWindowsHostStopWorker,
  withdrawWindowsHandoff,
  type WindowsHostStopHandoff,
} from "../windows-handoff";

// A pid no machine runs, so a published host is never mistaken for a live one.
const HOST_PID = 2_000_000_001;
const SHELL_PID = 7_002;
const SCAN_PID = 7_003;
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

const OTHER_HOST_PID = 7_100;
/** The published host started first and is this process's direct parent. */
const DIRECT_HOST: readonly TableRow[] = [
  rowAt(HOST_PID, 1, true, 10),
  rowAt(process.pid, HOST_PID, false, 20),
];
/** The direct parent is an interpreter that merely names a slot path; the host runs elsewhere. */
const INTERPRETER_PARENT: readonly TableRow[] = [
  rowAt(HOST_PID, 1, true, 10),
  rowAt(SHELL_PID, 1, true, 10),
  rowAt(process.pid, SHELL_PID, false, 20),
];
/** The published pid now wears an unrelated, non-slot process; the host runs elsewhere. */
const REUSED_PARENT: readonly TableRow[] = [
  rowAt(OTHER_HOST_PID, 1, true, 10),
  rowAt(HOST_PID, 1, false, 10),
  rowAt(process.pid, HOST_PID, false, 20),
];
/** The direct parent started after this process: the edge cannot be vouched for. */
const YOUNGER_PARENT: readonly TableRow[] = [
  rowAt(OTHER_HOST_PID, 1, true, 10),
  rowAt(HOST_PID, 1, false, 30),
  rowAt(process.pid, HOST_PID, false, 20),
];

/** The host started first, then a shell it started, then this process. */
const UNDER_HOST: readonly TableRow[] = [
  rowAt(HOST_PID, 1, true, 10),
  rowAt(SHELL_PID, HOST_PID, false, 20),
  rowAt(process.pid, SHELL_PID, false, 30),
];
/** A host running elsewhere in the table; this process is a genuine root. */
const BESIDE_HOST: readonly TableRow[] = [
  rowAt(HOST_PID, 1, true, 10),
  rowAt(process.pid, 0, false, 30),
];
/** A chain proved unrelated: validated up to an ancestor older than every slot process. */
const ROOT_PID = 4_000;
const MIDDLE_ANCESTOR_PID = 4_100;
const UNRELATED_CHAIN: readonly TableRow[] = [
  rowAt(HOST_PID, 1, true, 10),
  rowAt(ROOT_PID, 0, false, 2),
  rowAt(MIDDLE_ANCESTOR_PID, ROOT_PID, false, 15),
  rowAt(process.pid, MIDDLE_ANCESTOR_PID, false, 30),
];

// The chain a live Windows run reported: three Bash shells that match no slot
// path between the CLI and the published host, which a supervisor started
// through a launcher under the Service Control Manager.
const WININIT_PID = 500;
const SERVICES_PID = 504;
const SVCHOST_PID = 600;
const WSCRIPT_PID = 700;
const SUPERVISOR_PID = 800;
const BASH_PIDS = [7_201, 7_202, 7_203] as const;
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
      ? { ...entry, ClaimedParentProcessId: 9_999 }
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
const SCHEDULER_PID = 6_500;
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
  rowAt(HOST_PID, 1, true, 10),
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
  /** Job membership of the foreground command, then of the worker. */
  inJob = false;
  workerInJob = false;
  /** The worker's own process table, read after Task Scheduler started it. */
  workerTable: readonly TableRow[] | "unreadable" = WORKER_OUTSIDE_SLOT;
  /** The creation stamp the native job probe reports for the caller. */
  probeIdentity = CALLER_IDENTITY;
  /** The command's body throws instead of returning. */
  executeThrows: Error | null = null;
  /** Waiting for the caller to exit fails with this. */
  waitThrows: Error | null = null;
  /** The worker's job-membership diagnostic cannot be read. */
  workerProbeFails = false;
  /** Whether a child of the foreground can leave its job. */
  canBreakAway = false;
  probeFails = false;
  /** What the Scheduler reports for any task: 3 ready, 4 running, 2 queued. */
  taskState: () => string = () => "3";
  stateReads = 0;
  /** The task's run history: a recorded run, the never-run HRESULT, or no run time. */
  lastRun: "ran" | "never-run-result" | "no-run-time" = "ran";
  /** Awaited at each state read, before it answers. */
  onStateRead: ((reads: number) => Promise<void>) | null = null;
  /** The breakaway trial itself cannot be run. */
  trialFails = false;
  /** Jobs asked about, with the pid in the probe's script. */
  readonly jobProbes: { pid: number; worker: boolean }[] = [];
  readonly waits: { pid: number; identity: string }[] = [];
  breakawayTrials = 0;
  tableScans = 0;
  workerRunning = false;
  activeWorkerId: string | null = null;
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
    error: null,
    data: { restarted: true },
    text: ["restarted"],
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
    if (script.includes("AllowDemandStart")) {
      if (
        this.workerRunning &&
        this.activeWorkerId !== null &&
        script.includes(`Handoff-${this.activeWorkerId}`)
      )
        return ok("4");
      this.stateReads += 1;
      await this.onStateRead?.(this.stateReads);
      // A read that asks for run history says nothing for a task that never ran.
      if (script.includes("LastTaskResult") && this.lastRun !== "ran")
        return ok("");
      return ok(this.taskState());
    }
    if (script.includes("TraycerJobProbe")) return this.probe(script);
    if (script.includes("$notArmedPath")) return this.breakawayTrial(script);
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
      if (this.waitThrows !== null) throw this.waitThrows;
      return ok("gone");
    }
    this.jobProbes.push({ pid, worker: this.workerRunning });
    if (this.workerRunning && this.workerProbeFails)
      throw new Error("the worker's job probe failed");
    const inside = this.workerRunning ? this.workerInJob : this.inJob;
    return ok(`${inside ? "inside" : "outside"}:${this.probeIdentity}`);
  }

  private async breakawayTrial(launcher: string): Promise<RunResult> {
    this.breakawayTrials += 1;
    if (this.trialFails) throw new Error("the breakaway trial could not run");
    const script = /'([^']*probe\.ps1)' \+ '"'/u.exec(launcher)?.[1] ?? "";
    const answer = /WriteAllText\('([^']*)'/u.exec(
      await readFile(script, "utf8"),
    )?.[1];
    if (answer === undefined) throw new Error("the trial names no answer file");
    await writeFile(answer, this.canBreakAway ? "True" : "False");
    return ok("");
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
    this.activeWorkerId = id;
    try {
      this.workerExit = await runWindowsHostStopWorker(id, async (request) => {
        this.executed.push(request);
        this.atExecute = (await readdir(this.bootstrapDir)).sort();
        await this.duringExecute?.();
        if (this.executeThrows !== null) throw this.executeThrows;
        return this.outcome;
      });
      return this.workerExit;
    } finally {
      this.workerRunning = false;
      this.activeWorkerId = null;
    }
  }

  get ids(): string[] {
    return [...this.scheduler.tasks.keys()].map(
      (name) => /Handoff-(.+)$/u.exec(name)?.[1] ?? name,
    );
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
  faults.afterRename = null;
  faults.afterResultStage = null;
  faults.receiptReadFailures = 0;
  faults.syncRenameFailures = 0;
  faults.syncRenameCalls = 0;
  faults.onRetrySleep = null;
  faults.stuckClaimedRemoval = false;
  faults.claimedRemovalCode = "EBUSY";
  clock.now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock.now);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (originalPlatform !== undefined)
    Object.defineProperty(process, "platform", originalPlatform);
  world.scheduler.uninstall();
  runner.run = null;
  runner.bytes = null;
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
        mode: "exit",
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
            rowAt(HOST_PID, 1, sourceIncluded, 10),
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
    readonly canBreakAway: boolean;
    readonly result: "exit" | "wait" | "local";
    /** Whether the breakaway trial is consulted at all. */
    readonly trial: boolean;
    /** Whether the foreground asks the native job probe. */
    readonly probe: boolean;
    /** What the published host's start identity reads as. */
    readonly identity: "current" | "unread";
  };

  it.each<Row>([
    {
      name: "direct: the host is the direct parent, in a job that refuses breakaway: local, no probe",
      table: DIRECT_HOST,
      inJob: true,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "direct: the host is the direct parent, in a job that allows breakaway: local, no probe",
      table: DIRECT_HOST,
      inJob: true,
      canBreakAway: true,
      result: "local",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "direct: the host is the direct parent, outside any job: local, no probe",
      table: DIRECT_HOST,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "indirect: the host through one shell, in a job that refuses breakaway: exit, no probe",
      table: UNDER_HOST,
      inJob: true,
      canBreakAway: false,
      result: "exit",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "indirect: the host through one shell, in a job that allows breakaway: exit, no probe",
      table: UNDER_HOST,
      inJob: true,
      canBreakAway: true,
      result: "exit",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "indirect: the host through one shell, outside any job: exit, no probe",
      table: UNDER_HOST,
      inJob: false,
      canBreakAway: false,
      result: "exit",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "indirect: the host through the live chain of three Bash shells, in a job that refuses breakaway: exit, no probe",
      table: LIVE_CHAIN,
      inJob: true,
      canBreakAway: false,
      result: "exit",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "indirect: the host through the live chain of three Bash shells, in a job that allows breakaway: exit, no probe",
      table: LIVE_CHAIN,
      inJob: true,
      canBreakAway: true,
      result: "exit",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "indirect: the host through the live chain of three Bash shells, outside any job: exit, no probe",
      table: LIVE_CHAIN,
      inJob: false,
      canBreakAway: false,
      result: "exit",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "unknown: the live chain with a missing link, in a job that refuses breakaway: exit",
      table: LIVE_CHAIN_MISSING_LINK,
      inJob: true,
      canBreakAway: false,
      result: "exit",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: the live chain with a missing link, in a job that allows breakaway: local",
      table: LIVE_CHAIN_MISSING_LINK,
      inJob: true,
      canBreakAway: true,
      result: "local",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: the live chain with a missing link, outside any job: local",
      table: LIVE_CHAIN_MISSING_LINK,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: the live chain with an equal-time link, in a job that refuses breakaway: exit",
      table: LIVE_CHAIN_EQUAL_TIME,
      inJob: true,
      canBreakAway: false,
      result: "exit",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: the live chain with an equal-time link, in a job that allows breakaway: local",
      table: LIVE_CHAIN_EQUAL_TIME,
      inJob: true,
      canBreakAway: true,
      result: "local",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: the live chain with an equal-time link, outside any job: local",
      table: LIVE_CHAIN_EQUAL_TIME,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: the live chain with a reused link, in a job that refuses breakaway: exit",
      table: LIVE_CHAIN_REUSED_LINK,
      inJob: true,
      canBreakAway: false,
      result: "exit",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: the live chain with a reused link, in a job that allows breakaway: local",
      table: LIVE_CHAIN_REUSED_LINK,
      inJob: true,
      canBreakAway: true,
      result: "local",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: the live chain with a reused link, outside any job: local",
      table: LIVE_CHAIN_REUSED_LINK,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: true,
      identity: "current",
    },
    {
      name: "slot-parent: a slot process as the parent, host identity unread, in a job that refuses breakaway: exit",
      table: INTERPRETER_PARENT,
      inJob: true,
      canBreakAway: false,
      result: "exit",
      trial: true,
      probe: true,
      identity: "unread",
    },
    {
      name: "slot-parent: a slot process as the parent, host identity unread, in a job that allows breakaway: local",
      table: INTERPRETER_PARENT,
      inJob: true,
      canBreakAway: true,
      result: "local",
      trial: true,
      probe: true,
      identity: "unread",
    },
    {
      name: "slot-parent: a slot process as the parent, host identity unread, outside any job: local",
      table: INTERPRETER_PARENT,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: true,
      identity: "unread",
    },
    {
      name: "unknown: an interpreter parent while the published host is elsewhere, in a job that refuses breakaway: exit",
      table: INTERPRETER_PARENT,
      inJob: true,
      canBreakAway: false,
      result: "exit",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "unknown: an interpreter parent while the published host is elsewhere, outside any job: local",
      table: INTERPRETER_PARENT,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: true,
      identity: "current",
    },
    {
      name: "none: no host ancestor (a genuine root), in a job that refuses breakaway: wait",
      table: BESIDE_HOST,
      inJob: true,
      canBreakAway: false,
      result: "wait",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "none: no host ancestor (a genuine root), in a job that allows breakaway: local",
      table: BESIDE_HOST,
      inJob: true,
      canBreakAway: true,
      result: "local",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "none: no host ancestor (a genuine root), outside any job: local",
      table: BESIDE_HOST,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: true,
      identity: "current",
    },
    {
      name: "none: a chain validated up to an ancestor older than every slot process, in a job that refuses breakaway: wait",
      table: UNRELATED_CHAIN,
      inJob: true,
      canBreakAway: false,
      result: "wait",
      trial: true,
      probe: true,
      identity: "current",
    },
    {
      name: "none: a chain validated up to an ancestor older than every slot process, outside any job: local",
      table: UNRELATED_CHAIN,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: true,
      identity: "current",
    },
    {
      name: "no host for the slot, in a job that refuses breakaway: local",
      table: NO_HOST,
      inJob: true,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "no host for the slot, outside any job: local",
      table: NO_HOST,
      inJob: false,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: false,
      identity: "current",
    },
    {
      name: "only the scan's own process carrying the slot paths, in a job: local",
      table: ONLY_THE_SCAN,
      inJob: true,
      canBreakAway: false,
      result: "local",
      trial: false,
      probe: false,
      identity: "current",
    },
  ])(
    "$name",
    async ({ table, inJob, canBreakAway, result, trial, probe, identity }) => {
      world.table = table;
      world.inJob = inJob;
      world.canBreakAway = canBreakAway;
      hostIdentity.verdict = identity === "current" ? "current" : "unread";
      if (table === NO_HOST || table === ONLY_THE_SCAN) await unpublishHost();

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      if (result === "local") {
        expect(handoff).toBeNull();
        expect(world.scheduler.commands).toEqual([]);
        expect(world.runs).toEqual([]);
        expect(world.executed).toEqual([]);
        expect(await bootstrapFiles()).toEqual([]);
      } else {
        expect(handoff?.wait === null).toBe(result === "exit");
        expect(world.executed).toEqual([RESTART]);
      }
      expect(world.breakawayTrials).toBe(trial ? 1 : 0);
      expect(world.jobProbes.some((entry) => !entry.worker)).toBe(probe);
    },
  );

  describe("a parent that only looks like the host is unknown, never the host", () => {
    it("a parent that started after this command: a job that refuses breakaway exits", async () => {
      world.table = YOUNGER_PARENT;
      world.inJob = true;

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff?.wait).toBeNull();
      expect(world.executed).toEqual([RESTART]);
    });

    it("a parent that started after this command: outside a job it runs locally", async () => {
      world.table = YOUNGER_PARENT;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
    });

    it("the published pid's start identity differs: not the host, so a job that refuses breakaway exits", async () => {
      world.table = REUSED_PARENT;
      world.inJob = true;
      hostIdentity.verdict = "mismatch";

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff?.wait).toBeNull();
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

  it("asks the job probe about this CLI's own pid", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.canBreakAway = true;

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.jobProbes).toEqual([{ pid: process.pid, worker: false }]);
  });

  describe("when the process table cannot be read", () => {
    it("a live published host: the caller is unknown, so a job that refuses breakaway exits and no job runs locally", async () => {
      world.table = "unreadable";
      await publishHost(process.pid);

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
      expect(world.scheduler.commands).toEqual([]);

      world.inJob = true;
      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff?.wait).toBeNull();
      expect(world.executed).toEqual([RESTART]);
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
      "$name: no slot was observed, so even a job that would refuse breakaway runs the command locally, starting nothing",
      async ({ arrange }) => {
        world.table = "unreadable";
        world.inJob = true;
        world.canBreakAway = false;
        await arrange();

        await expect(
          handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
        ).resolves.toBeNull();

        expect(world.jobProbes).toEqual([]);
        expect(world.breakawayTrials).toBe(0);
        expect(world.scheduler.commands).toEqual([]);
        await expectNothingChanged();
      },
    );
  });

  describe("when the job probe fails", () => {
    it.each<{ readonly name: string; readonly table: readonly TableRow[] }>([
      { name: "no host ancestor", table: BESIDE_HOST },
      {
        name: "a slot process as the direct parent",
        table: INTERPRETER_PARENT,
      },
    ])(
      "$name: the command runs locally, as it did before, with nothing changed",
      async ({ table }) => {
        world.table = table;
        world.inJob = true;
        world.probeFails = true;
        await publishHost(HOST_PID);

        await expect(
          handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
        ).resolves.toBeNull();
        await expectNothingChanged();
      },
    );

    it("a distant host ancestor: the command is still handed off and exits, never asking the job", async () => {
      world.table = UNDER_HOST;
      world.probeFails = true;

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff?.wait).toBeNull();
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

  it.each([
    "missing image",
    "missing digest",
    "percent in image",
    "host task absent",
    "launcher write",
    "definition write",
    "pending write",
  ] as const)(
    "pre-publication %s falls back in wait mode and refuses in exit mode",
    async (failure) => {
      const originalWrite = bootstrapRecords.writeFileAtomic;
      const spy = vi
        .spyOn(bootstrapRecords, "writeFileAtomic")
        .mockImplementation((path, data) => {
          const bad =
            (failure === "launcher write" && path.endsWith(".vbs")) ||
            (failure === "definition write" && path.endsWith(".xml")) ||
            (failure === "pending write" &&
              isPendingRecord(path.split(/[\\/]/u).at(-1) ?? ""));
          return bad
            ? Promise.reject(new Error("write denied"))
            : originalWrite(path, data);
        });
      if (failure === "missing image") cli.present = false;
      if (failure === "missing digest") cli.digestPresent = false;
      if (failure === "percent in image") cli.path = "C:\\%TEMP%\\traycer.exe";
      if (failure === "host task absent")
        world.scheduler.tasks.delete(hostTaskName);
      try {
        world.table = BESIDE_HOST;
        world.inJob = true;
        await expect(
          handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
        ).resolves.toBeNull();
        expect(world.executed).toEqual([]);
        expect(
          (await bootstrapFiles()).filter((name) =>
            name.startsWith(HANDOFF_PREFIX),
          ),
        ).toEqual([]);
        world.table = UNDER_HOST;
        await expect(
          handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
        ).rejects.toThrow();
        expect(world.executed).toEqual([]);
        expect(
          (await bootstrapFiles()).filter((name) =>
            name.startsWith(HANDOFF_PREFIX),
          ),
        ).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it("a security exception falls back in wait mode and remains an error in exit mode", async () => {
    secure.throws = true;
    world.table = BESIDE_HOST;
    world.inJob = true;
    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).resolves.toBeNull();
    await expectNothingChanged();
    world.table = UNDER_HOST;
    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toThrow("security unavailable");
    await expectNothingChanged();
  });

  it.each(["foreign", "existing caller task"] as const)(
    "a %s at the create gate is preserved in both modes",
    async (kind) => {
      const foreign = hostTaskXml("LeastPrivilege");
      setWindowsDefinitionDepsForTests({
        queryTaskXml: async (name) => {
          if (name === hostTaskName) return { kind: "xml", xml: foreign };
          if (name.includes("Handoff-")) {
            const launcher = join(
              world.bootstrapDir,
              `${HANDOFF_PREFIX}${name.split("Handoff-")[1]}.vbs`,
            );
            const xml =
              kind === "foreign"
                ? foreign
                : buildWindowsHandoffTaskXml(launcher, foreign);
            world.scheduler.tasks.set(name, xml);
            return { kind: "xml", xml };
          }
          return { kind: "absent" };
        },
        predictCli: () => Promise.reject(new Error("not used")),
        resolveCli: () => Promise.reject(new Error("not used")),
      });
      world.table = BESIDE_HOST;
      world.inJob = true;
      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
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
      ).toHaveLength(2);
      expect(
        (await bootstrapFiles()).filter((name) =>
          name.startsWith(HANDOFF_PREFIX),
        ),
      ).toEqual([]);
    },
  );

  it("a percent in the launcher profile falls back in wait mode and refuses in exit mode", async () => {
    osHome.current = join(osHome.current, "profile%name");
    osHome.account = osHome.current;
    world.bootstrapDir = join(osHome.current, ".traycer-bootstrap");
    await publishHost(HOST_PID);
    world.table = BESIDE_HOST;
    world.inJob = true;
    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).resolves.toBeNull();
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

    expect(handoff?.wait).toBeNull();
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
      mode: "exit",
    });
  });

  it("is deleted, with its launcher, once the worker has run the command", async () => {
    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.executed).toEqual([RESTART]);
    expect(world.scheduler.tasks.size).toBe(1);
    // Only an exit worker's diagnostic sidecar is left, for the sweep to remove.
    expect(
      (await bootstrapFiles()).filter((name) => name.startsWith("handoff-")),
    ).toEqual([expect.stringMatching(/\.result\.json$/u)]);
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

    expect(handoff?.wait).toBeNull();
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
    const COMMAND_LINE = `schtasks /Create /TN \\Traycer\\Handoff-x /XML ${PRIVATE}\\handoff.xml /RU private-person`;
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

    const rawFailure = (
      kind: "denied" | "timeout" | "unavailable",
    ): ProcessRunError => {
      const args = ["/Create", "/XML", `${PRIVATE}\\handoff.xml`];
      if (kind === "denied")
        return new ProcessRunError(
          `${COMMAND_LINE} exited 1`,
          "schtasks",
          args,
          1,
          "",
          `ERROR: Access is denied. (${PRIVATE})`,
        );
      if (kind === "timeout")
        return new ProcessTimeoutError(
          `${COMMAND_LINE} timed out`,
          "schtasks",
          args,
          -1,
          "",
          "",
          15_000,
        );
      return new ProcessSpawnError(
        `${COMMAND_LINE} could not be spawned (ENOENT)`,
        "schtasks",
        args,
        -1,
        "",
        "",
      );
    };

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

    it.each([
      {
        name: "access denied",
        verb: "/Create" as const,
        raw: "denied" as const,
        expected: stage("create", "Windows denied access."),
      },
      {
        name: "a timeout",
        verb: "/Run" as const,
        raw: "timeout" as const,
        expected: stage("start", "Windows timed out."),
      },
      {
        name: "an unavailable Scheduler",
        verb: "/Run" as const,
        raw: "unavailable" as const,
        expected: stage("start", "Task Scheduler was unavailable."),
      },
    ])(
      "$name at $verb: the fixed wording, with the cause in the debug log only",
      async ({ verb, raw, expected }) => {
        const error = rawFailure(raw);
        failVerb(verb, error);

        const failure = await handoffWindowsHostStop(RESTART, () =>
          Promise.resolve(false),
        ).catch((cause: unknown) => cause);

        expect(failure).toMatchObject({ message: expected });
        expectNoLeak(failure);
        expect(taskFailureLogs()).toHaveLength(1);
        expect(taskFailureLogs()[0]?.[1]).toMatchObject({
          error: error.message,
        });
        await expectNothingChanged();
      },
    );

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
      failVerb("/Create", rawFailure("denied"));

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

  describe("the claim wait polls the task up to its 30 s bound", () => {
    const CLAIM_BOUND_MS = 30_000;

    it.each([
      { state: "4", name: "running" },
      { state: "2", name: "queued" },
      { state: "unreadable", name: "unreadable" },
    ])(
      "a task that is $name keeps the wait to the bound, then refuses with nothing changed",
      async ({ state }) => {
        world.autoStart = false;
        world.taskState = () => state;
        const before = clock.now;

        await expect(
          handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
        ).rejects.toMatchObject({
          message: `Traycer could not continue this command outside the terminal. Nothing was stopped. Run the command again.`,
        });

        expect(clock.now - before).toBeGreaterThanOrEqual(CLAIM_BOUND_MS);
        expect(clock.now - before).toBeLessThan(CLAIM_BOUND_MS + 1_500);
        expect(world.stateReads).toBeGreaterThanOrEqual(25);
        await expectNothingChanged();
      },
    );

    it("a task that stopped without a claim or a reason refuses at the first state read", async () => {
      world.autoStart = false;
      world.taskState = () => "3";
      const before = clock.now;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: `Traycer could not continue this command outside the terminal. Nothing was stopped. Run the command again.`,
      });

      expect(clock.now - before).toBeLessThan(2_000);
      expect(world.stateReads).toBe(1);
      await expectNothingChanged();
    });

    it("a task that runs for a while and then stops ends the wait there", async () => {
      world.autoStart = false;
      world.taskState = () => (world.stateReads <= 3 ? "4" : "3");
      const before = clock.now;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: `Traycer could not continue this command outside the terminal. Nothing was stopped. Run the command again.`,
      });

      expect(world.stateReads).toBe(4);
      expect(clock.now - before).toBeGreaterThanOrEqual(3_000);
      expect(clock.now - before).toBeLessThan(6_000);
    });

    it("a worker's reason ends the wait at once, whatever the task is doing", async () => {
      world.taskState = () => "4";
      world.tamper = () => {
        cli.sha256 = "b".repeat(64);
        return Promise.resolve();
      };
      const before = clock.now;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: `Traycer could not continue this command outside the terminal. Traycer changed while the command was starting. Nothing was changed.`,
      });

      expect(clock.now - before).toBeLessThan(2_000);
    });
  });

  it.each(["timeout", "worker proof refusal"] as const)(
    "wait mode runs locally after a verified withdrawal: %s",
    async (cause) => {
      world.table = BESIDE_HOST;
      world.inJob = true;
      if (cause === "timeout") {
        world.autoStart = false;
        world.taskState = () => "4";
      } else {
        world.tamper = () => {
          cli.sha256 = "b".repeat(64);
          return Promise.resolve();
        };
      }

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
      await expectNothingChanged();
    },
  );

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

describe("withdrawing a pending record against the worker's claim", () => {
  let directory = "";
  let sequence = 0;

  beforeEach(async () => {
    directory = await scratch();
    sequence = 0;
  });

  async function pendingRecord(): Promise<{
    readonly pending: string;
    readonly claimed: string;
  }> {
    sequence += 1;
    const pending = join(directory, `handoff-${sequence}.json`);
    await writeFile(pending, "{}");
    return {
      pending,
      claimed: join(directory, `handoff-${sequence}.claimed.json`),
    };
  }

  it("claim first: the withdrawal finds nothing, and the transfer happened", async () => {
    const { pending, claimed } = await pendingRecord();

    await rename(pending, claimed);

    await expect(withdrawWindowsHandoff(pending, "host")).resolves.toBe(false);
    expect(existsSync(claimed)).toBe(true);
  });

  it("withdrawal first: the worker's claim fails, and the record is gone", async () => {
    const { pending, claimed } = await pendingRecord();

    await expect(withdrawWindowsHandoff(pending, "host")).resolves.toBe(true);

    await expect(rename(pending, claimed)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(existsSync(claimed)).toBe(false);
  });

  it("raced against each other, exactly one of the two wins every time", async () => {
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { pending, claimed } = await pendingRecord();
      const [withdrawn, claim] = await Promise.all([
        withdrawWindowsHandoff(pending, "host"),
        rename(pending, claimed).then(
          () => true,
          () => false,
        ),
      ]);
      outcomes.push(`${withdrawn}/${claim}`);
      expect(existsSync(claimed)).toBe(claim);
    }

    expect(outcomes.filter((outcome) => outcome === "true/true")).toEqual([]);
    expect(outcomes.filter((outcome) => outcome === "false/false")).toEqual([]);
  });

  it("retries a refused unlink and withdraws once Windows lets go", async () => {
    const { pending } = await pendingRecord();
    faults.unlink.remaining = 3;

    await expect(withdrawWindowsHandoff(pending, "host")).resolves.toBe(true);
    expect(existsSync(pending)).toBe(false);
  });

  it.each([
    { kind: "host" as const, status: "traycer host status" },
    { kind: "move" as const, status: "traycer data status" },
  ])(
    "gives up on a persistently refused unlink with the status command for a $kind",
    async ({ kind, status }) => {
      const { pending } = await pendingRecord();
      faults.unlink.remaining = Number.POSITIVE_INFINITY;

      await expect(withdrawWindowsHandoff(pending, kind)).rejects.toMatchObject(
        {
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
          message: `Traycer could not confirm whether this command will continue. Check \`${status}\` before running it again.`,
        },
      );
      expect(existsSync(pending)).toBe(true);
    },
  );
});

describe("waiting for a worker's result", () => {
  it("returns the worker's outcome from the record it wrote, and removes that record", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.outcome = {
      exitCode: 0,
      error: null,
      data: { restarted: true },
      text: ["restarted"],
    };

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    expect(handoff?.wait).toEqual(expect.any(Function));
    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
    expect(world.waits).toEqual([]);
    expect(
      (await bootstrapFiles()).filter((name) => name.startsWith("handoff-")),
    ).toEqual([]);
  });

  it("keeps successful completion evidence when worker cleanup is interrupted after the caller reads it", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.scheduler.refuse = "/Delete";
    faults.stuckClaimedRemoval = true;
    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    expect(handoff?.wait).toEqual(expect.any(Function));
    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
    expect(
      (await bootstrapFiles()).some((name) => name.endsWith(".claimed.json")),
    ).toBe(true);
    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
  });

  it("mirrors a failing worker's code and message", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.outcome = {
      exitCode: 3,
      error: {
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "The host has work in progress.",
        details: null,
      },
      data: null,
      text: [],
    };

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
  });

  it("mirrors the error outcome a worker records when the command's body fails", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.duringExecute = () => Promise.reject(new Error("never settles here"));
    world.outcome = {
      exitCode: 0,
      error: null,
      data: null,
      text: [],
    };
    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    // The worker recorded an error outcome, which is still a result.
    const outcome = await handoff?.wait?.();

    expect(outcome?.exitCode).toBe(1);
    expect(outcome?.error?.message).toBe("never settles here");
  });

  it("publishes the worker result even if its failure status cannot be written", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.outcome = { exitCode: 3, error: null, data: null, text: ["failed"] };
    const write = bootstrapRecords.writeFileAtomic;
    vi.spyOn(bootstrapRecords, "writeFileAtomic").mockImplementation(
      (path, data) =>
        path.includes("handoff-failure-")
          ? Promise.reject(new Error("status denied"))
          : write(path, data),
    );

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
  });

  it("records the failure status even when the result cannot be written", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.outcome = { exitCode: 3, error: null, data: null, text: ["failed"] };
    faults.afterResultStage = () => Promise.reject(new Error("result denied"));

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    await expect(handoff?.wait?.()).rejects.toThrow("Check Traycer's status");
    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host restart",
      message: "failed",
    });
  });

  it("clears the earlier failure before publishing a successful result", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    await mkdir(world.bootstrapDir, { recursive: true });
    const failure = join(
      world.bootstrapDir,
      `handoff-failure-${label.id}.json`,
    );
    await writeFile(
      failure,
      JSON.stringify({ command: "host stop", message: "old failure" }),
    );
    let statusAtResult: boolean | null = null;
    faults.afterResultStage = async () => {
      statusAtResult = existsSync(failure);
    };

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
    expect(statusAtResult).toBe(false);
  });

  const UNCONFIRMED =
    "Traycer could not continue this command outside the terminal. Check Traycer's status before trying again.";

  async function withoutTheResult(): Promise<WindowsHostStopHandoff | null> {
    world.table = BESIDE_HOST;
    world.inJob = true;
    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    // The worker claimed the record and ran the command; its result never arrived.
    expect(world.executed).toHaveLength(1);
    for (const name of await bootstrapFiles())
      if (name.endsWith(".result.json"))
        await rm(join(world.bootstrapDir, name));
    return handoff;
  }

  it("reports the result as unconfirmed when the worker claimed the record and ended without writing one", async () => {
    const handoff = await withoutTheResult();

    expect(
      (await bootstrapFiles()).filter((name) => name.endsWith(".json")),
    ).toEqual([]);
    expect(handoff?.wait).toEqual(expect.any(Function));
    await expect(handoff?.wait?.()).rejects.toMatchObject({
      message: UNCONFIRMED,
    });
  });

  it("an unconfirmed task state reaches the bounded wait", async () => {
    const handoff = await withoutTheResult();
    const id = /Handoff-(.+)$/u.exec(world.runs.at(-1) ?? "")?.[1];
    if (id === undefined) throw new Error("no hand-off task ran");
    await writeFile(
      join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.claimed.json`),
      "{}",
    );
    world.taskState = () => "unreadable";
    const before = clock.now;

    await expect(handoff?.wait?.()).rejects.toMatchObject({
      message: UNCONFIRMED,
    });
    expect(clock.now - before).toBeGreaterThanOrEqual(30_000);
    expect(clock.now - before).toBeLessThan(32_000);
  });

  it("a running worker can finish after thirty seconds and its result is returned", async () => {
    const handoff = await withoutTheResult();
    const id = /Handoff-(.+)$/u.exec(world.runs.at(-1) ?? "")?.[1];
    if (id === undefined) throw new Error("no hand-off task ran");
    const prefix = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}`);
    await writeFile(`${prefix}.claimed.json`, "{}");
    world.taskState = () => "4";
    const before = clock.now;
    world.onStateRead = async () => {
      if (clock.now - before >= 35_000)
        await writeFile(
          `${prefix}.result.json`,
          JSON.stringify({
            ...world.outcome,
            workerAncestry: "outside-slot",
            workerInJob: false,
          }),
        );
    };

    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
    expect(clock.now - before).toBeGreaterThanOrEqual(35_000);
  });

  it("unknown reads between active reads do not end the wait", async () => {
    const handoff = await withoutTheResult();
    const id = /Handoff-(.+)$/u.exec(world.runs.at(-1) ?? "")?.[1];
    if (id === undefined) throw new Error("no hand-off task ran");
    const prefix = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}`);
    await writeFile(`${prefix}.claimed.json`, "{}");
    const before = clock.now;
    world.taskState = () => (world.stateReads % 2 === 0 ? "4" : "unreadable");
    world.onStateRead = async () => {
      if (clock.now - before >= 35_000)
        await writeFile(
          `${prefix}.result.json`,
          JSON.stringify({
            ...world.outcome,
            workerAncestry: "outside-slot",
            workerInJob: false,
          }),
        );
    };

    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
    expect(clock.now - before).toBeGreaterThanOrEqual(35_000);
  });

  it("returns a result written during the final task-state read", async () => {
    const handoff = await withoutTheResult();
    const id = /Handoff-(.+)$/u.exec(world.runs.at(-1) ?? "")?.[1];
    if (id === undefined) throw new Error("no hand-off task ran");
    const prefix = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}`);
    await writeFile(`${prefix}.claimed.json`, "{}");
    world.taskState = () => "3";
    world.onStateRead = () =>
      writeFile(
        `${prefix}.result.json`,
        JSON.stringify({
          ...world.outcome,
          workerAncestry: "outside-slot",
          workerInJob: false,
        }),
      );

    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
  });

  it("reports the result as unconfirmed when the task finished and the claimed record is still there without a result", async () => {
    const handoff = await withoutTheResult();
    const id = /Handoff-(.+)$/u.exec(world.runs.at(-1) ?? "")?.[1];
    if (id === undefined) throw new Error("no hand-off task ran");
    await writeFile(
      join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.claimed.json`),
      "{}",
    );
    world.taskState = () => "3";
    const before = clock.now;
    const readsBefore = world.stateReads;

    expect(handoff?.wait).toEqual(expect.any(Function));
    await expect(handoff?.wait?.()).rejects.toMatchObject({
      message: UNCONFIRMED,
    });
    expect(world.stateReads - readsBefore).toBe(1);
    expect(clock.now - before).toBeLessThan(2_000);
  });
});

describe("the worker's receipt for the other host commands", () => {
  const FAILED: WindowsHandoffOutcome = {
    exitCode: 1,
    error: {
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: "The host has work in progress.",
      details: null,
    },
    data: null,
    text: [],
  };

  it("leaves a receipt when the command did not run, which host status can read", async () => {
    world.outcome = FAILED;

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host restart",
      message: "The host has work in progress.",
    });
  });

  it.each(["host restart", "host free-port-and-restart"] as const)(
    "a successful %s that did not restart leaves its explanation in status",
    async (command) => {
      const text =
        "stopped service without relaunch because a packaged update is waiting for its explicit activation; the host is now down";
      world.outcome = {
        exitCode: 0,
        error: null,
        data:
          command === "host restart"
            ? { restarted: false, deferredForParkedActivation: false }
            : { restartedLabel: null, deferredForParkedActivation: false },
        text: [text],
      };
      const request: Extract<WindowsHandoffRequest, { kind: "host" }> = {
        kind: "host",
        command,
        args: command.split(" "),
        cwd: "C:\\work",
      };
      await handoffWindowsHostStop(request, () => Promise.resolve(false));
      expect(world.executed).toEqual([request]);
      await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
        kind: "no-relaunch",
        command,
        message: text,
      });
      world.outcome = {
        exitCode: 0,
        error: null,
        data:
          command === "host restart"
            ? { restarted: true }
            : { restartedLabel: label.id },
        text: ["restarted"],
      };
      await handoffWindowsHostStop(request, () => Promise.resolve(false));
      await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
    },
  );

  it("a waiting caller receives the unchanged no-relaunch result", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.outcome = {
      exitCode: 0,
      error: null,
      data: { restarted: false, deferredForParkedActivation: true },
      text: ["left service untouched pending activation"],
    };
    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
  });

  it("clears the receipt after the next successful hand-off", async () => {
    world.outcome = FAILED;
    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
    world.outcome = {
      exitCode: 0,
      error: null,
      data: null,
      text: ["restarted"],
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
  });

  it("reports a detached update refused before it could claim its own attempt", async () => {
    world.outcome = {
      exitCode: 1,
      error: {
        code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
        message: "Another update holds the lock.",
        details: null,
      },
      data: null,
      text: [],
    };
    world.duringExecute = () => {
      noteUpdateFailureWithoutStatus();
      return Promise.resolve();
    };
    const update: WindowsHandoffRequest = {
      ...RESTART,
      command: "host update",
      args: ["host", "update", "--force", "--release", "1.2.3"],
    };
    await handoffWindowsHostStop(update, () => Promise.resolve(false));
    expect(world.executed).toEqual([update]);
    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      command: "host update",
      message: "Another update holds the lock.",
    });
  });

  it("reports a detached update's fatal process failure even after its command completed", async () => {
    const message = "the CLI process failed while this command was running";
    world.outcome = {
      exitCode: 1,
      error: {
        code: CLI_ERROR_CODES.UNEXPECTED,
        message,
        details: { commandExitCode: 0, commandResult: { updated: true } },
      },
      data: null,
      text: [],
    };
    world.duringExecute = () => {
      noteUpdateFailureWithoutStatus();
      return Promise.resolve();
    };
    const update: WindowsHandoffRequest = {
      ...RESTART,
      command: "host update",
      args: ["host", "update"],
    };
    await handoffWindowsHostStop(update, () => Promise.resolve(false));
    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      command: "host update",
      message,
    });
  });

  it("leaves no receipt for a failed update, which the update attempt records itself", async () => {
    world.outcome = FAILED;

    await handoffWindowsHostStop(
      { ...RESTART, command: "host update", args: ["host", "update"] },
      () => Promise.resolve(false),
    );

    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
  });

  it("leaves no receipt for a failed move, which the journal records itself", async () => {
    world.outcome = FAILED;
    const move: Extract<WindowsHandoffRequest, { kind: "move" }> = {
      kind: "move",
      id: newMigrationId(),
      revision: 1,
      acceptedDigest: null,
      plannedDigest: null,
    };
    await handoffWindowsDataMove(
      move,
      resolveDataRoot(osHome.current, "win32").root,
    );

    expect(world.executed).toEqual([move]);
    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
  });

  describe("a receipt left by an earlier refused command", () => {
    const SUCCEEDED: WindowsHandoffOutcome = {
      exitCode: 0,
      error: null,
      data: null,
      text: [],
    };
    const MOVE: Extract<WindowsHandoffRequest, { kind: "move" }> = {
      kind: "move",
      id: newMigrationId(),
      revision: 1,
      acceptedDigest: null,
      plannedDigest: null,
    };
    const UPDATE: Extract<WindowsHandoffRequest, { kind: "host" }> = {
      ...RESTART,
      command: "host update",
      args: ["host", "update"],
    };

    const receiptPath = (): string =>
      join(world.bootstrapDir, `handoff-failure-${label.id}.json`);

    /** A refused `host restart` leaves its receipt; returns the bytes it wrote. */
    async function seedRefusedRestart(): Promise<string> {
      world.outcome = FAILED;
      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
      const bytes = await readFile(receiptPath(), "utf8");
      expect(JSON.parse(bytes)).toEqual({
        command: "host restart",
        message: "The host has work in progress.",
      });
      return bytes;
    }

    it.each([
      { name: "a move", request: MOVE },
      { name: "an update", request: UPDATE },
    ])(
      "$name that finishes with exit 0 removes the receipt, so host status reads nothing",
      async ({ request }) => {
        await seedRefusedRestart();
        world.outcome = SUCCEEDED;

        await (request.kind === "move"
          ? handoffWindowsDataMove(
              request,
              resolveDataRoot(osHome.current, "win32").root,
            )
          : handoffWindowsHostStop(request, () => Promise.resolve(false)));

        expect(world.executed.at(-1)).toEqual(request);
        expect(existsSync(receiptPath())).toBe(false);
        await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
      },
    );

    it.each([
      { name: "a move", request: MOVE },
      { name: "an update", request: UPDATE },
    ])(
      "$name that fails with exit 1 leaves the same receipt, byte for byte",
      async ({ request }) => {
        const before = await seedRefusedRestart();
        world.outcome = FAILED;

        await (request.kind === "move"
          ? handoffWindowsDataMove(
              request,
              resolveDataRoot(osHome.current, "win32").root,
            )
          : handoffWindowsHostStop(request, () => Promise.resolve(false)));

        expect(world.executed.at(-1)).toEqual(request);
        expect(await readFile(receiptPath(), "utf8")).toBe(before);
        await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
          command: "host restart",
          message: "The host has work in progress.",
        });
      },
    );
  });

  describe("a failure before the command's own body ran is recorded for a host command", () => {
    const PRIVATE = "C:\\Users\\private-person\\AppData\\Local\\Traycer";
    const SUCCEEDED: WindowsHandoffOutcome = {
      exitCode: 0,
      error: null,
      data: null,
      text: [],
    };
    const UPDATE: Extract<WindowsHandoffRequest, { kind: "host" }> = {
      ...RESTART,
      command: "host update",
      args: ["host", "update"],
    };
    const receiptPath = (): string =>
      join(world.bootstrapDir, `handoff-failure-${label.id}.json`);

    it("host update whose body throws a CliError: the receipt carries that message", async () => {
      world.executeThrows = cliError({
        code: CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED,
        message: "A data move is in progress.",
        details: null,
        exitCode: 1,
      });

      await handoffWindowsHostStop(UPDATE, () => Promise.resolve(false));

      await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
        command: "host update",
        message: "A data move is in progress.",
      });
    });

    it("host restart whose wait for the caller throws a plain error with a path: the fixed sentence, no path", async () => {
      world.waitThrows = new Error(`${PRIVATE}\\caller.lock is busy`);

      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

      const failure = await readWindowsHostHandoffFailure();
      expect(failure).toEqual({
        command: "host restart",
        message: "Traycer could not start the command. Run it again.",
      });
      expect(await readFile(receiptPath(), "utf8")).not.toContain(
        "private-person",
      );
      expect(world.executed).toEqual([]);
    });

    it("host update returning exit 1 writes nothing, and a seeded receipt keeps its bytes", async () => {
      world.outcome = FAILED;
      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
      const before = await readFile(receiptPath(), "utf8");

      await handoffWindowsHostStop(UPDATE, () => Promise.resolve(false));

      expect(await readFile(receiptPath(), "utf8")).toBe(before);
    });

    it("host update returning exit 1 with no receipt writes none", async () => {
      world.outcome = FAILED;

      await handoffWindowsHostStop(UPDATE, () => Promise.resolve(false));

      expect(existsSync(receiptPath())).toBe(false);
    });

    it.each([
      {
        name: "a thrown CliError",
        arrange: () => {
          world.executeThrows = cliError({
            code: CLI_ERROR_CODES.DATA_MIGRATION_BLOCKED,
            message: "A data move is in progress.",
            details: null,
            exitCode: 1,
          });
        },
      },
      {
        name: "a failed caller wait",
        arrange: () => {
          world.waitThrows = new Error("the wait failed");
        },
      },
    ])(
      "after $name, any command that finishes with exit 0 removes the receipt",
      async ({ arrange }) => {
        arrange();
        await handoffWindowsHostStop(UPDATE, () => Promise.resolve(false));
        expect(existsSync(receiptPath())).toBe(true);
        world.executeThrows = null;
        world.waitThrows = null;
        world.outcome = SUCCEEDED;

        await handoffWindowsDataMove(
          {
            kind: "move",
            id: newMigrationId(),
            revision: 1,
            acceptedDigest: null,
            plannedDigest: null,
          },
          resolveDataRoot(osHome.current, "win32").root,
        );

        expect(world.executed.at(-1)?.kind).toBe("move");
        expect(existsSync(receiptPath())).toBe(false);
        await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
      },
    );
  });

  it("reads no receipt off Windows", async () => {
    world.outcome = FAILED;
    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
    await expect(readWindowsHostHandoffFailure()).resolves.not.toBeNull();
    setPlatform("linux");

    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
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
    world.canBreakAway = false;

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
  });

  it("refuses an unproven caller in a restrictive job through its own protocol's error", async () => {
    world.table = INTERPRETER_PARENT;
    world.inJob = true;
    world.canBreakAway = false;

    await expect(refuseWindowsMaintenanceInJob()).rejects.toMatchObject({
      message:
        "Traycer could not continue this command outside the terminal. Run maintenance from a terminal outside Traycer.",
    });
  });

  it("a distant or slot-parent host is no different: the proven job decides", async () => {
    world.table = UNDER_HOST;
    world.inJob = true;
    world.canBreakAway = false;

    await expect(refuseWindowsMaintenanceInJob()).rejects.toMatchObject({
      message: expect.stringContaining("Run maintenance from a terminal"),
    });
  });

  it.each([
    { name: "no host for the slot", table: NO_HOST },
    { name: "the host as the direct parent", table: DIRECT_HOST },
  ])(
    "$name: the lease runs as it always did, inside a job",
    async ({ table }) => {
      world.table = table;
      world.inJob = true;
      world.canBreakAway = false;
      if (table === NO_HOST) await unpublishHost();

      await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
    },
  );

  it("an unknown caller (the chain cannot be validated) in a restrictive job is refused, as it needs the host's exit not to end it", async () => {
    world.table = LIVE_CHAIN_MISSING_LINK;
    world.inJob = true;
    world.canBreakAway = false;

    await expect(refuseWindowsMaintenanceInJob()).rejects.toMatchObject({
      message: expect.stringContaining("Run maintenance from a terminal"),
    });
  });

  it("an unreadable table with a live published host is a live slot: a restrictive job is refused", async () => {
    world.table = "unreadable";
    world.inJob = true;
    world.canBreakAway = false;
    await publishHost(process.pid);

    await expect(refuseWindowsMaintenanceInJob()).rejects.toMatchObject({
      message: expect.stringContaining("Run maintenance from a terminal"),
    });
  });

  it("an unreadable table with no published host is no evidence of a live slot: the lease runs", async () => {
    world.table = "unreadable";
    world.inJob = true;
    world.canBreakAway = false;
    await unpublishHost();

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
  });

  it("a job that allows breakaway leaves the lease alone", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.canBreakAway = true;

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
  });

  it("job membership that cannot be read leaves the lease alone", async () => {
    world.table = BESIDE_HOST;
    world.probeFails = true;

    await expect(refuseWindowsMaintenanceInJob()).resolves.toBeUndefined();
  });

  it("a breakaway trial that cannot run leaves the lease alone", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.trialFails = true;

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

      expect(handoff?.wait).toBeNull();
      expect(faults.rename.calls).toBe(2);
      expect(world.executed).toEqual([RESTART]);
    },
  );

  it("retries a sharing error up to four times after the first failure", async () => {
    faults.rename.remaining = 4;

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(faults.rename.calls).toBe(5);
    expect(world.executed).toEqual([RESTART]);
  });

  it("gives up after the bound: nothing is claimed, nothing runs, the foreground refuses with nothing changed", async () => {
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

describe("the worker finishing", () => {
  it("writes its outcome before it removes the task, and has cleaned up when it returns", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    let outcomeAtDelete: boolean | null = null;
    world.scheduler.onVerb = (verb, name) => {
      if (verb === "/Delete" && name.includes("Handoff-"))
        outcomeAtDelete = existsSync(
          join(
            world.bootstrapDir,
            readdirSync(world.bootstrapDir).find((file) =>
              file.endsWith(".result.json"),
            ) ?? "missing",
          ),
        );
    };

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    expect(outcomeAtDelete).toBe(true);
    expect(world.scheduler.tasks.size).toBe(1);
    const left = await bootstrapFiles();
    expect(left.some((name) => name.endsWith(".vbs"))).toBe(false);
    expect(left.some((name) => name.endsWith(".claimed.json"))).toBe(false);
    await expect(handoff?.wait?.()).resolves.toMatchObject({ exitCode: 0 });
  });

  it("a claimed file that cannot be removed leaves a success as a success", async () => {
    faults.stuckClaimedRemoval = true;

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.workerExit).toBe(0);
    expect(world.scheduler.tasks.size).toBe(1);
    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
  });

  it("a claimed file that cannot be removed leaves a failure as the command's own failure", async () => {
    faults.stuckClaimedRemoval = true;
    world.outcome = {
      exitCode: 3,
      error: null,
      data: null,
      text: ["it did not work"],
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(world.workerExit).toBe(3);
  });
});

describe("sweeping abandoned hand-offs", () => {
  const OLD_MS = 2 * 60 * 60 * 1_000;
  const FRESH_MS = 5 * 60 * 1_000;
  const OTHER_LABEL = "handoff-ai.traycer.host.other-";

  async function age(path: string, ms: number): Promise<void> {
    const when = new Date(Date.now() - ms);
    await utimes(path, when, when);
  }

  /** A dead worker's files and its task, `ms` old. */
  async function abandoned(
    id: string,
    ms: number,
    taskXml: "registered" | "foreign" | "none",
  ): Promise<string[]> {
    await mkdir(world.bootstrapDir, { recursive: true });
    const launcher = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.vbs`);
    const paths = [
      join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.json`),
      launcher,
      join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.refused`),
    ];
    for (const path of paths) {
      await writeFile(path, "x");
      await age(path, ms);
    }
    const name = windowsHandoffTaskName(id);
    if (taskXml === "registered")
      world.scheduler.tasks.set(
        name,
        buildWindowsHandoffTaskXml(launcher, hostTaskXml("LeastPrivilege")),
      );
    if (taskXml === "foreign")
      world.scheduler.tasks.set(name, hostTaskXml("LeastPrivilege"));
    return paths;
  }

  const untouched = async (paths: readonly string[]): Promise<boolean> =>
    paths.every((path) => existsSync(path));
  const deleted = (id: string): boolean =>
    world.scheduler.commands.some(
      (command) =>
        command[0] === "/Delete" && command[2] === windowsHandoffTaskName(id),
    );

  const DEAD = "11111111-1111-4111-8111-111111111111";
  const YOUNG = "22222222-2222-4222-8222-222222222222";
  const RUNNING = "33333333-3333-4333-8333-333333333333";
  const REPLACED = "44444444-4444-4444-8444-444444444444";
  const OTHER = "55555555-5555-4555-8555-555555555555";

  async function claimedWorker(
    id: string,
    request: WindowsHandoffRequest,
  ): Promise<string[]> {
    await mkdir(world.bootstrapDir, { recursive: true });
    const prefix = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}`);
    const launcher = `${prefix}.vbs`;
    const claimed = `${prefix}.claimed.json`;
    await writeFile(launcher, "launcher");
    await writeFile(
      claimed,
      JSON.stringify({
        request,
        profile: osHome.current,
        dataRoot: osHome.current,
        slot: null,
        imageSha256: "a".repeat(64),
        callerPid: process.pid,
        callerStartIdentity: CALLER_IDENTITY,
        mode: "exit",
      }),
    );
    world.scheduler.tasks.set(
      windowsHandoffTaskName(id),
      buildWindowsHandoffTaskXml(launcher, hostTaskXml("LeastPrivilege")),
    );
    return [claimed, launcher];
  }

  it("retains a worker interrupted after a stop-only restart publishes its receipt", async () => {
    const later: WindowsHandoffRequest = {
      ...RESTART,
      command: "host stop",
      args: ["host", "stop"],
    };
    const paths = await claimedWorker(DEAD, later);
    let observed: unknown = null;
    let interrupted = false;
    world.taskState = () => (interrupted ? "3" : "4");
    world.outcome = {
      exitCode: 0,
      error: null,
      data: { restarted: false },
      text: ["Traycer did not restart."],
    };
    const write = bootstrapRecords.writeFileAtomic;
    vi.spyOn(bootstrapRecords, "writeFileAtomic").mockImplementation(
      async (path, data) => {
        await write(path, data);
        if (!path.endsWith(`handoff-failure-${label.id}.json`)) return;
        observed = await readWindowsHostHandoffFailure();
        interrupted = true;
      },
    );

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(observed).toEqual({
      command: "host restart",
      kind: "no-relaunch",
      message: "Traycer did not restart.",
    });
    expect(world.scheduler.tasks.has(windowsHandoffTaskName(DEAD))).toBe(true);
    expect(paths.every((path) => existsSync(path))).toBe(true);
    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host stop",
      message: "Traycer could not confirm the command finished.",
    });
  });

  it("reports a fatal during status settlement through the waiting worker result", async () => {
    await claimedWorker(DEAD, RESTART);
    world.table = BESIDE_HOST;
    world.inJob = true;
    let fatal = false;
    vi.spyOn(runnerExit, "isProcessFatal").mockImplementation(() => fatal);
    world.outcome = {
      exitCode: 0,
      error: null,
      data: { restarted: true },
      text: ["restarted"],
    };
    world.onStateRead = async () => {
      if (world.workerRunning) fatal = true;
    };

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    const outcome = await handoff?.wait?.();

    expect(fatal).toBe(true);
    expect(outcome).toMatchObject({
      exitCode: 1,
      error: {
        code: CLI_ERROR_CODES.UNEXPECTED,
        details: { commandExitCode: 0, commandResult: { restarted: true } },
      },
      text: ["restarted"],
    });
  });

  it("does not publish a successful wait result when a fatal occurs after staging", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    let fatal = false;
    vi.spyOn(runnerExit, "isProcessFatal").mockImplementation(() => fatal);
    world.outcome = {
      exitCode: 0,
      error: null,
      data: { restarted: true },
      text: ["restarted"],
    };
    const staged = Promise.withResolvers<string>();
    const release = Promise.withResolvers<void>();
    const hold = async (path: string) => {
      staged.resolve(path);
      await release.promise;
    };
    faults.afterResultStage = hold;
    const pending = handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    const stagedPath = await staged.promise;
    const publishedPath = stagedPath.replace(/\.[^.]+\.tmp$/u, "");
    const publishedBeforeFatal = existsSync(publishedPath);
    fatal = true;
    faults.afterResultStage = null;
    release.resolve();

    const handoff = await pending;
    const outcome = await handoff?.wait?.();
    expect(publishedBeforeFatal).toBe(false);
    expect(world.workerExit).toBe(1);
    expect(outcome).toMatchObject({
      exitCode: 1,
      error: {
        code: CLI_ERROR_CODES.UNEXPECTED,
        details: { commandExitCode: 0, commandResult: { restarted: true } },
      },
      text: ["restarted"],
    });
  });

  it.each([false, true])(
    "a sharing violation during result rename retries unless a fatal lands in backoff: %s",
    async (fatalInBackoff) => {
      world.table = BESIDE_HOST;
      world.inJob = true;
      let fatal = false;
      vi.spyOn(runnerExit, "isProcessFatal").mockImplementation(() => fatal);
      world.outcome = {
        exitCode: 0,
        error: null,
        data: { restarted: true },
        text: ["restarted"],
      };
      faults.syncRenameFailures = 1;
      faults.onRetrySleep = () => {
        if (fatalInBackoff) fatal = true;
      };

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );
      const outcome = await handoff?.wait?.();

      expect(faults.syncRenameCalls).toBe(fatalInBackoff ? 1 : 2);
      if (fatalInBackoff) {
        expect(outcome).toMatchObject({
          exitCode: 1,
          error: {
            code: CLI_ERROR_CODES.UNEXPECTED,
            details: { commandExitCode: 0, commandResult: { restarted: true } },
          },
          text: ["restarted"],
        });
      } else {
        expect(outcome).toEqual(world.outcome);
      }
    },
  );

  it("retains a typed refusal when a fatal occurs while its worker settles status", async () => {
    await claimedWorker(DEAD, RESTART);
    world.table = BESIDE_HOST;
    world.inJob = true;
    let fatal = false;
    vi.spyOn(runnerExit, "isProcessFatal").mockImplementation(() => fatal);
    world.outcome = {
      exitCode: 7,
      error: {
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "busy refusal",
        details: { session: "active" },
      },
      data: null,
      text: [],
    };
    world.onStateRead = async () => {
      if (world.workerRunning) fatal = true;
    };

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    const outcome = await handoff?.wait?.();

    expect(fatal).toBe(true);
    expect(outcome).toMatchObject({
      exitCode: 1,
      error: {
        code: CLI_ERROR_CODES.UNEXPECTED,
        details: {
          commandExitCode: 7,
          commandError: {
            code: CLI_ERROR_CODES.HOST_BUSY,
            message: "busy refusal",
            details: { session: "active" },
          },
        },
      },
    });
  });

  it("publishes a detached update fatal during settlement without changing its update attempt", async () => {
    await claimedWorker(DEAD, RESTART);
    const attempt = join(
      osHome.current,
      ".traycer",
      "host",
      config.environment,
      "update-last-attempt.json",
    );
    await mkdir(join(osHome.current, ".traycer", "host", config.environment), {
      recursive: true,
    });
    const attemptBytes = '{"attempt":"existing"}';
    await writeFile(attempt, attemptBytes);
    let fatal = false;
    vi.spyOn(runnerExit, "isProcessFatal").mockImplementation(() => fatal);
    world.outcome = {
      exitCode: 0,
      error: null,
      data: { updated: true },
      text: ["updated"],
    };
    world.onStateRead = async () => {
      if (world.workerRunning) fatal = true;
    };
    const update: WindowsHandoffRequest = {
      ...RESTART,
      command: "host update",
      args: ["host", "update"],
    };

    await handoffWindowsHostStop(update, () => Promise.resolve(false));

    expect(fatal).toBe(true);
    expect(world.workerExit).toBe(1);
    expect(await readFile(attempt, "utf8")).toBe(attemptBytes);
    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      command: "host update",
      message: "the CLI process failed while this command was running",
    });
  });

  it("keeps dead-worker evidence and its task without writing status", async () => {
    const paths = await claimedWorker(DEAD, RESTART);
    for (const path of paths) await age(path, OLD_MS);
    const spy = vi.spyOn(bootstrapRecords, "writeFileAtomic");
    await sweepWindowsHandoffsAfterRecovery(osHome.current);
    expect(paths.every((path) => existsSync(path))).toBe(true);
    expect(world.scheduler.tasks.has(windowsHandoffTaskName(DEAD))).toBe(true);
    expect(deleted(DEAD)).toBe(false);
    expect(world.stateReads).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      command: "host restart",
    });
  });

  it("does not publish a dead-worker status after the waiter consumed a success and the claim was removed", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    expect(handoff?.wait).toEqual(expect.any(Function));
    const id = /Handoff-(.+)$/u.exec(world.runs.at(-1) ?? "")?.[1];
    if (id === undefined) throw new Error("no hand-off task ran");
    const prefix = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}`);
    await rm(`${prefix}.result.json`, { force: true });
    await claimedWorker(id, RESTART);
    world.scheduler.refuse = "/Delete";
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    world.onStateRead = async () => {
      entered.resolve();
      await release.promise;
    };
    const observation = readWindowsHostHandoffFailure();
    await entered.promise;
    try {
      await writeFile(
        `${prefix}.result.json`,
        JSON.stringify({
          ...world.outcome,
          workerAncestry: "outside-slot",
          workerInJob: false,
        }),
      );
      await rm(`${prefix}.claimed.json`);
      await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
      expect(existsSync(`${prefix}.result.json`)).toBe(false);
    } finally {
      release.resolve();
      await expect(observation).resolves.toBeNull();
    }
    expect(world.scheduler.tasks.has(windowsHandoffTaskName(id))).toBe(true);
    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
  });

  it("preserves a newer real failure published during a successful command's sweep", async () => {
    await claimedWorker(DEAD, RESTART);
    const status = join(world.bootstrapDir, `handoff-failure-${label.id}.json`);
    await writeFile(
      status,
      JSON.stringify({ command: "host restart", message: "old failure" }),
    );
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    world.onStateRead = async (reads) => {
      if (reads === 1) {
        entered.resolve();
        await release.promise;
      }
    };
    const success = clearWindowsHostHandoffFailure();
    await entered.promise;
    const newer = { command: "host stop", message: "new failure" };
    try {
      await bootstrapRecords.writeFileAtomic(status, JSON.stringify(newer));
    } finally {
      release.resolve();
      await success;
    }
    await expect(readWindowsHostHandoffFailure()).resolves.toEqual(newer);
  });

  it("reports a later hand-off refusal when deletion of an earlier dead task is denied", async () => {
    const paths = await claimedWorker(DEAD, RESTART);
    const schedulerRun = world.scheduler.run;
    let deniedEarlierDeletion = false;
    vi.spyOn(world.scheduler, "run").mockImplementation(
      async (command, args) => {
        if (args[0] === "/Delete" && args[2] === windowsHandoffTaskName(DEAD)) {
          deniedEarlierDeletion = true;
          throw new Error("Access is denied");
        }
        return schedulerRun(command, args);
      },
    );
    let sawEarlierAtPrelaunch = false;
    world.duringProof = async () => {
      sawEarlierAtPrelaunch = paths.every((path) => existsSync(path));
    };
    world.outcome = {
      exitCode: 1,
      error: {
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "The host has work in progress.",
        details: null,
      },
      data: null,
      text: [],
    };
    const later: WindowsHandoffRequest = {
      ...RESTART,
      command: "host stop",
      args: ["host", "stop"],
    };

    await handoffWindowsHostStop(later, () => Promise.resolve(false));

    expect(sawEarlierAtPrelaunch).toBe(true);
    expect(deniedEarlierDeletion).toBe(true);
    expect(world.scheduler.tasks.has(windowsHandoffTaskName(DEAD))).toBe(true);
    expect(paths.every((path) => existsSync(path))).toBe(true);
    expect(world.executed).toEqual([later]);
    expect(world.workerExit).toBe(1);
    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host stop",
      message: "The host has work in progress.",
    });
  });

  it("keeps a superseded dead claim hidden across later refusal and success when its state becomes unknown", async () => {
    const paths = await claimedWorker(DEAD, RESTART);
    const schedulerRun = world.scheduler.run;
    vi.spyOn(world.scheduler, "run").mockImplementation(
      async (command, args) => {
        if (args[0] === "/Delete" && args[2] === windowsHandoffTaskName(DEAD))
          throw new Error("Access is denied");
        return schedulerRun(command, args);
      },
    );
    world.outcome = {
      exitCode: 1,
      error: {
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "B refused",
        details: null,
      },
      data: null,
      text: [],
    };
    const later: WindowsHandoffRequest = {
      ...RESTART,
      command: "host stop",
      args: ["host", "stop"],
    };
    await handoffWindowsHostStop(later, () => Promise.resolve(false));
    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host stop",
      message: "B refused",
    });
    expect(paths.every((path) => existsSync(path))).toBe(true);

    world.taskState = () => "unreadable";
    faults.receiptReadFailures = 1;
    world.outcome = {
      ...world.outcome,
      error: {
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "C refused",
        details: null,
      },
    };
    await handoffWindowsHostStop(later, () => Promise.resolve(false));
    expect(faults.receiptReadFailures).toBe(0);
    world.taskState = () => "3";
    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host stop",
      message: "C refused",
    });

    const receiptPath = join(
      world.bootstrapDir,
      `handoff-failure-${label.id}.json`,
    );
    const beforeDenied = await readFile(receiptPath, "utf8");
    faults.receiptReadFailures = 12;
    world.outcome = {
      ...world.outcome,
      error: {
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "D refused",
        details: null,
      },
    };
    await handoffWindowsHostStop(later, () => Promise.resolve(false));
    expect(world.workerExit).toBe(1);
    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      kind: "incomplete",
    });
    expect(faults.receiptReadFailures).toBe(0);
    expect(await readFile(receiptPath, "utf8")).toBe(beforeDenied);

    world.taskState = () => "unreadable";
    await clearWindowsHostHandoffFailure();
    world.taskState = () => "3";
    expect(paths.every((path) => existsSync(path))).toBe(true);
    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
    await claimedWorker(YOUNG, RESTART);
    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host restart",
      message: "Traycer could not confirm the command finished.",
    });
  });

  it("a dead host worker takes precedence over a stored failure", async () => {
    await claimedWorker(DEAD, RESTART);
    await writeFile(
      join(world.bootstrapDir, `handoff-failure-${label.id}.json`),
      JSON.stringify({ command: "host stop", message: "older failure" }),
    );

    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host restart",
      message: "Traycer could not confirm the command finished.",
    });
  });

  it("reports incomplete status when the receipt cannot be read", async () => {
    await claimedWorker(DEAD, RESTART);
    await mkdir(join(world.bootstrapDir, `handoff-failure-${label.id}.json`));

    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      kind: "incomplete",
      message: expect.any(String),
    });
  });

  it("does not probe Scheduler for a move claim when reading host status", async () => {
    await claimedWorker(DEAD, {
      kind: "move",
      id: newMigrationId(),
      revision: 1,
      acceptedDigest: null,
      plannedDigest: null,
    });
    await claimedWorker(YOUNG, RESTART);

    await expect(readWindowsHostHandoffFailure()).resolves.toEqual({
      command: "host restart",
      message: "Traycer could not confirm the command finished.",
    });
    expect(world.stateReads).toBe(1);
  });

  it("does not choose UUID order when multiple interrupted host workers remain", async () => {
    await claimedWorker(DEAD, RESTART);
    await claimedWorker(YOUNG, {
      ...RESTART,
      command: "host stop",
      args: ["host", "stop"],
    });

    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      kind: "interrupted-order-unknown",
      message: expect.any(String),
    });
    expect(world.stateReads).toBe(2);
  });

  it("bounds Scheduler reads for host status when many workers remain running", async () => {
    for (const id of [DEAD, YOUNG, RUNNING, REPLACED, OTHER])
      await claimedWorker(id, RESTART);
    world.taskState = () => "4";
    const receipt = { command: "host stop", message: "recorded failure" };
    await writeFile(
      join(world.bootstrapDir, `handoff-failure-${label.id}.json`),
      JSON.stringify(receipt),
    );

    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      ...receipt,
      incompleteReason: expect.any(String),
    });
    expect(world.stateReads).toBeLessThanOrEqual(4);
  });

  it("does not start another Scheduler probe after a slow status read exhausts the window", async () => {
    await claimedWorker(DEAD, RESTART);
    await claimedWorker(YOUNG, RESTART);
    world.taskState = () => "4";
    world.onStateRead = async () => {
      clock.now += 10_001;
    };

    vi.stubGlobal("performance", { now: () => clock.now });
    try {
      await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
        kind: "incomplete",
        message: expect.any(String),
      });
      expect(world.stateReads).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the remaining status budget through cold account and ownership reads", async () => {
    await claimedWorker(DEAD, RESTART);
    const xml = world.scheduler.tasks.get(windowsHandoffTaskName(DEAD));
    if (xml === undefined) throw new Error("no task");
    const namedXml = xml.replace(CALLER_SID, "CONTOSO\\alice");
    world.scheduler.uninstall();
    setWindowsDefinitionDepsForTests(null);
    const timeouts: { step: string; timeout: number }[] = [];
    whoami.run = (timeout) => {
      timeouts.push({ step: "whoami", timeout });
      clock.now += 2_000;
      return `"CONTOSO\\alice","${CALLER_SID}"`;
    };
    runner.bytes = async (options) => {
      timeouts.push({ step: "xml", timeout: options.timeoutMs });
      clock.now += 1_000;
      return {
        stdout: Buffer.from(Buffer.from(namedXml).toString("base64")),
        stderr: "",
        exitCode: 0,
      };
    };
    runner.run = async (_command, args, options) => {
      const script = args.join(" ");
      const timeout = options?.timeoutMs ?? 0;
      if (script.includes("NTAccount")) {
        timeouts.push({ step: "account", timeout });
        clock.now += 3_000;
        return ok(CALLER_SID);
      }
      if (script.includes("AllowDemandStart")) {
        timeouts.push({ step: "state", timeout });
        return ok("3");
      }
      timeouts.push({ step: `unexpected:${script}`, timeout });
      throw new Error("unexpected ownership call");
    };
    try {
      const status = await readWindowsHostHandoffFailure();
      expect(timeouts).toEqual([
        { step: "xml", timeout: 10_000 },
        { step: "whoami", timeout: 9_000 },
        { step: "account", timeout: 7_000 },
        { step: "state", timeout: 4_000 },
      ]);
      expect(status).toEqual({
        command: "host restart",
        message: "Traycer could not confirm the command finished.",
      });
      timeouts.length = 0;
      const hiddenProbe = vi.fn(() => Promise.resolve(true));
      setWindowsTaskHiddenProbeForTests(hiddenProbe);
      runner.bytes = async (options) => {
        timeouts.push({ step: "xml", timeout: options.timeoutMs });
        return { stdout: Buffer.alloc(0), stderr: "", exitCode: 2 };
      };
      await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
      expect(timeouts).toEqual([{ step: "xml", timeout: 10_000 }]);
      expect(hiddenProbe).not.toHaveBeenCalled();
    } finally {
      whoami.run = null;
    }
  });

  it.each(["running", "never ran", "absent", "pending", "result"] as const)(
    "does not report a dead worker when %s",
    async (state) => {
      const [claimed] = await claimedWorker(DEAD, RESTART);
      if (state === "running") world.taskState = () => "4";
      if (state === "never ran") world.lastRun = "never-run-result";
      if (state === "absent")
        world.scheduler.tasks.delete(windowsHandoffTaskName(DEAD));
      if (state === "pending")
        await writeFile(claimed.replace(".claimed.json", ".json"), "pending");
      if (state === "result")
        await writeFile(
          claimed.replace(".claimed.json", ".result.json"),
          "result",
        );

      await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
    },
  );

  it.each(["secured", "security refused", "not Windows"] as const)(
    "automatic recovery sweep: %s",
    async (state) => {
      const request: WindowsHandoffRequest = {
        kind: "move",
        id: newMigrationId(),
        revision: 1,
        acceptedDigest: null,
        plannedDigest: null,
      };
      const paths = await claimedWorker(DEAD, request);
      if (state === "security refused") secure.ok = false;
      if (state === "not Windows") setPlatform("linux");
      await sweepWindowsHandoffsAfterRecovery(osHome.current);
      expect(paths.every((path) => existsSync(path))).toBe(state !== "secured");
      expect(deleted(DEAD)).toBe(state === "secured");
      await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
    },
  );

  it("a worker that dies after another hand-off's launch sweep is retired on its success", async () => {
    const paths = await claimedWorker(DEAD, RESTART);
    let alive = true;
    world.taskState = () => (alive ? "4" : "3");
    world.duringExecute = () => {
      alive = false;
      return Promise.resolve();
    };

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(paths.every((path) => !existsSync(path))).toBe(true);
    expect(deleted(DEAD)).toBe(true);
    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
  });

  it("a successful hand-off retires an earlier dead worker even when writing its failure would fail", async () => {
    const paths = await claimedWorker(DEAD, RESTART);
    let alive = true;
    world.taskState = () => (alive ? "4" : "3");
    world.duringExecute = () => {
      alive = false;
      return Promise.resolve();
    };
    const write = bootstrapRecords.writeFileAtomic;
    const statusWrite = vi
      .spyOn(bootstrapRecords, "writeFileAtomic")
      .mockImplementation((path, data) =>
        path.includes("handoff-failure-")
          ? Promise.reject(new Error("status denied"))
          : write(path, data),
      );
    try {
      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );
      expect(handoff?.wait).toBeNull();
      expect(world.executed).toEqual([RESTART]);
      expect(paths.every((path) => !existsSync(path))).toBe(true);
      expect(deleted(DEAD)).toBe(true);
      await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
    } finally {
      statusWrite.mockRestore();
    }
  });

  it("leaves an old unresolved claim when its strict state read is unknown", async () => {
    const paths = await claimedWorker(DEAD, RESTART);
    for (const path of paths) await age(path, OLD_MS);
    world.taskState = () => (world.stateReads === 1 ? "unreadable" : "3");

    await sweepWindowsHandoffsAfterRecovery(osHome.current);

    expect(paths.every((path) => existsSync(path))).toBe(true);
    expect(deleted(DEAD)).toBe(false);
    expect(world.stateReads).toBe(0);
    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      command: "host restart",
    });
    expect(world.stateReads).toBeGreaterThanOrEqual(2);
  });

  it("preserves a live old worker's freshly published result for its waiter during the age sweep", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );
    expect(handoff?.wait).toEqual(expect.any(Function));
    const id = /Handoff-(.+)$/u.exec(world.runs.at(-1) ?? "")?.[1];
    if (id === undefined) throw new Error("no task ran");
    const prefix = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}`);
    await rm(`${prefix}.result.json`, { force: true });
    const paths = await claimedWorker(id, RESTART);
    for (const path of paths) await age(path, OLD_MS);
    world.stateReads = 0;
    world.taskState = () => (world.stateReads === 1 ? "unreadable" : "3");
    let published = false;
    const finishWorker = async (): Promise<void> => {
      await writeFile(
        `${prefix}.result.json`,
        JSON.stringify({
          ...world.outcome,
          workerAncestry: "outside-slot",
          workerInJob: false,
        }),
      );
      world.scheduler.tasks.delete(windowsHandoffTaskName(id));
      published = true;
    };
    world.onStateRead = async (reads) => {
      if (reads === 2) await finishWorker();
    };

    await sweepWindowsHandoffsAfterRecovery(osHome.current);
    // A sweep that leaves the unresolved claim alone never performs a second
    // read; the worker can still complete after the sweep returns.
    if (!published) await finishWorker();

    await expect(handoff?.wait?.()).resolves.toEqual(world.outcome);
  });

  it("a successful hand-off preserves another still-running worker", async () => {
    const paths = await claimedWorker(DEAD, RESTART);
    world.taskState = () => "4";
    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
    expect(paths.every((path) => existsSync(path))).toBe(true);
    expect(deleted(DEAD)).toBe(false);
  });

  it("clears a dead worker and its status when a local command succeeds", async () => {
    const paths = await claimedWorker(DEAD, RESTART);
    await expect(readWindowsHostHandoffFailure()).resolves.toMatchObject({
      command: "host restart",
    });

    await clearWindowsHostHandoffFailure();

    expect(paths.every((path) => !existsSync(path))).toBe(true);
    expect(deleted(DEAD)).toBe(true);
    await expect(readWindowsHostHandoffFailure()).resolves.toBeNull();
  });

  it.each(["host", "move"] as const)(
    "sweeps a fresh dead %s worker during a hand-off",
    async (kind) => {
      const request: WindowsHandoffRequest =
        kind === "host"
          ? RESTART
          : {
              kind: "move",
              id: newMigrationId(),
              revision: 1,
              acceptedDigest: null,
              plannedDigest: null,
            };
      const paths = await claimedWorker(DEAD, request);

      world.autoStart = false;
      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toThrow();

      expect(paths.every((path) => existsSync(path))).toBe(kind === "host");
      expect(deleted(DEAD)).toBe(kind === "move");
      await expect(readWindowsHostHandoffFailure()).resolves.toEqual(
        kind === "host"
          ? {
              command: "host restart",
              message: "Traycer could not confirm the command finished.",
            }
          : null,
      );
    },
  );

  it("removes a dead worker's old files and deletes its task through the gate", async () => {
    const paths = await abandoned(DEAD, OLD_MS, "registered");

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(paths.every((path) => !existsSync(path))).toBe(true);
    expect(deleted(DEAD)).toBe(true);
    expect(world.scheduler.tasks.has(windowsHandoffTaskName(DEAD))).toBe(false);
  });

  it("removes old files whose task is already gone", async () => {
    const paths = await abandoned(DEAD, OLD_MS, "none");

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(paths.every((path) => !existsSync(path))).toBe(true);
  });

  it("leaves a group with any file younger than an hour whole, task included", async () => {
    const paths = await abandoned(YOUNG, OLD_MS, "registered");
    await age(paths[2] ?? "", FRESH_MS);

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(await untouched(paths)).toBe(true);
    expect(world.scheduler.tasks.has(windowsHandoffTaskName(YOUNG))).toBe(true);
    expect(deleted(YOUNG)).toBe(false);
  });

  it("leaves an old group whose task is still running", async () => {
    const paths = await abandoned(RUNNING, OLD_MS, "registered");
    world.taskState = () => "4";

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(await untouched(paths)).toBe(true);
    expect(deleted(RUNNING)).toBe(false);
  });

  it("leaves an old group whose task is not the one this hand-off registered", async () => {
    const paths = await abandoned(REPLACED, OLD_MS, "foreign");

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(await untouched(paths)).toBe(true);
    expect(world.scheduler.tasks.has(windowsHandoffTaskName(REPLACED))).toBe(
      true,
    );
    expect(deleted(REPLACED)).toBe(false);
  });

  it("never touches another service's files or a file that is not a hand-off group", async () => {
    await mkdir(world.bootstrapDir, { recursive: true });
    const foreign = [
      join(world.bootstrapDir, `${OTHER_LABEL}${OTHER}.json`),
      join(world.bootstrapDir, `${HANDOFF_PREFIX}notes.json`),
      join(world.bootstrapDir, "data-root.json"),
    ];
    for (const path of foreign) {
      await writeFile(path, "x");
      await age(path, OLD_MS);
    }

    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

    expect(await untouched(foreign)).toBe(true);
    expect(deleted(OTHER)).toBe(false);
  });

  it("a sweep that fails never stops the hand-off", async () => {
    const paths = await abandoned(REPLACED, OLD_MS, "foreign");
    world.scheduler.unreadable.has = (name) => name.includes(REPLACED);

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    expect(handoff?.wait).toBeNull();
    expect(await untouched(paths)).toBe(true);
    expect(world.executed).toEqual([RESTART]);
  });

  it("sweeps only after the bootstrap folder is secured", async () => {
    await abandoned(DEAD, OLD_MS, "registered");
    secure.ok = false;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED });

    expect(deleted(DEAD)).toBe(false);
  });
});

describe("the caller's exact start stamp and the breakaway evidence", () => {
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
      expect(handoff?.wait).toBeNull();
      expect(world.waits).toEqual([
        { pid: process.pid, identity: "133888888888888888" },
      ]);
      expect(world.executed).toEqual([RESTART]);
    },
  );

  it("a breakaway trial that cannot run is no evidence of a restrictive job: the command runs locally", async () => {
    world.table = BESIDE_HOST;
    world.inJob = true;
    world.trialFails = true;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).resolves.toBeNull();
    await expectNothingChanged();
  });
});

describe("the claim poll reads the task's run history before its state", () => {
  const CLAIM_BOUND_MS = 30_000;
  const PFX = "Traycer could not continue this command outside the terminal.";
  const NEVER_RAN = ["never-run-result", "no-run-time"] as const;

  it.each(NEVER_RAN)(
    "a Ready task that never ran (%s) is not finished: the wait holds until the worker is running and claims",
    async (history) => {
      world.autoStart = false;
      world.lastRun = history;
      world.taskState = () => "3";
      const before = clock.now;
      world.onStateRead = async (reads) => {
        // Windows has launched the worker: it now has a run record and runs.
        if (reads !== 3) return;
        world.lastRun = "ran";
        world.taskState = () => "4";
        const id = world.ids.find((name) => !name.startsWith("\\"));
        await world.startWorker(id ?? "");
      };

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff?.wait).toBeNull();
      expect(world.executed).toEqual([RESTART]);
      expect(world.stateReads).toBe(3);
      expect(clock.now - before).toBeLessThan(CLAIM_BOUND_MS);
    },
  );

  it.each(NEVER_RAN)(
    "a Ready task that never ran (%s) holds the wait to the bound, then refuses with nothing changed",
    async (history) => {
      world.autoStart = false;
      world.lastRun = history;
      world.taskState = () => "3";
      const before = clock.now;

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).rejects.toMatchObject({
        message: `${PFX} Nothing was stopped. Run the command again.`,
      });

      expect(clock.now - before).toBeGreaterThanOrEqual(CLAIM_BOUND_MS);
      expect(world.stateReads).toBeGreaterThanOrEqual(25);
      await expectNothingChanged();
    },
  );

  it("a Ready task after a recorded run, with no claim and no reason, refuses at that read", async () => {
    world.autoStart = false;
    world.lastRun = "ran";
    world.taskState = () => "3";
    const before = clock.now;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toMatchObject({
      message: `${PFX} Nothing was stopped. Run the command again.`,
    });

    expect(world.stateReads).toBe(1);
    expect(clock.now - before).toBeLessThan(2_000);
    await expectNothingChanged();
  });

  it("a worker's reason still ends the wait at once while the task has no run record", async () => {
    world.lastRun = "never-run-result";
    world.taskState = () => "3";
    world.tamper = () => {
      cli.sha256 = "b".repeat(64);
      return Promise.resolve();
    };
    const before = clock.now;

    await expect(
      handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
    ).rejects.toMatchObject({
      message: `${PFX} Traycer changed while the command was starting. Nothing was changed.`,
    });

    expect(clock.now - before).toBeLessThan(2_000);
  });

  it.each(NEVER_RAN)(
    "the abandoned-file sweep still removes an idle task that never ran (%s)",
    async (history) => {
      const id = "66666666-6666-4666-8666-666666666666";
      await mkdir(world.bootstrapDir, { recursive: true });
      const launcher = join(world.bootstrapDir, `${HANDOFF_PREFIX}${id}.vbs`);
      await writeFile(launcher, "x");
      const old = new Date(Date.now() - 2 * 60 * 60 * 1_000);
      await utimes(launcher, old, old);
      world.scheduler.tasks.set(
        windowsHandoffTaskName(id),
        buildWindowsHandoffTaskXml(launcher, hostTaskXml("LeastPrivilege")),
      );
      world.lastRun = history;

      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

      expect(existsSync(launcher)).toBe(false);
      expect(world.scheduler.tasks.has(windowsHandoffTaskName(id))).toBe(false);
    },
  );
});

describe("the worker proves the host's exit cannot end it, by ancestry", () => {
  const PFX = "Traycer could not continue this command outside the terminal.";
  const UNPROVEN = `${PFX} Traycer could not confirm the hidden worker runs outside this terminal. Nothing was changed.`;
  const LAUNCHER_PID = 6_001;
  const MIDDLE_PID = 6_600;
  const MISSING_PID = 6_999;

  /** A workers' tables: a slot process at `created` times, and the worker with `chain`. */
  const slot = (pid: number, created: number): TableRow =>
    rowAt(pid, 1, true, created);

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

      expect(handoff).toMatchObject({ wait: null });
      expect(world.executed).toEqual([RESTART]);
    });

    it("no live slot process at all: the worker claims, whatever its own chain looks like", async () => {
      const handoff = await handedOff([
        workerRow(MISSING_PID, MISSING_PID, WORKER_CREATED),
      ]);

      expect(handoff).toMatchObject({ wait: null });
      expect(world.executed).toEqual([RESTART]);
    });

    it("a slot process that is the worker's own descendant is not a live host", async () => {
      const handoff = await handedOff([
        workerRow(MISSING_PID, MISSING_PID, WORKER_CREATED),
        rowAt(MIDDLE_PID, process.pid, true, 60),
      ]);

      expect(handoff).toMatchObject({ wait: null });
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

  describe("the job the worker is in is a diagnostic only", () => {
    const sidecar = async (): Promise<unknown> => {
      const name = (await bootstrapFiles()).find((file) =>
        file.endsWith(".result.json"),
      );
      return JSON.parse(
        await readFile(join(world.bootstrapDir, name ?? ""), "utf8"),
      );
    };

    it.each([
      { name: "in a job", inJob: true, probeFails: false, recorded: true },
      { name: "in no job", inJob: false, probeFails: false, recorded: false },
      { name: "unavailable", inJob: false, probeFails: true, recorded: null },
    ])(
      "$name: the worker claims and runs, and an exit hand-off leaves only the diagnostics",
      async ({ inJob, probeFails, recorded }) => {
        world.workerInJob = inJob;
        world.workerProbeFails = probeFails;

        const handoff = await handoffWindowsHostStop(RESTART, () =>
          Promise.resolve(false),
        );

        expect(handoff?.wait).toBeNull();
        expect(world.executed).toEqual([RESTART]);
        expect(await sidecar()).toEqual({
          workerAncestry: "outside-slot",
          workerInJob: recorded,
        });
      },
    );

    it("a worker with no live slot records that verdict", async () => {
      world.workerTable = [workerRow(MISSING_PID, MISSING_PID, WORKER_CREATED)];

      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

      expect(await sidecar()).toEqual({
        workerAncestry: "no-live-slot",
        workerInJob: false,
      });
    });

    it.each([
      { name: "in a job", inJob: true, probeFails: false, recorded: true },
      { name: "unavailable", inJob: false, probeFails: true, recorded: null },
    ])(
      "wait mode, $name: the receipt carries the diagnostics and the caller gets the normal result without them",
      async ({ inJob, probeFails, recorded }) => {
        world.table = BESIDE_HOST;
        world.inJob = true;
        world.workerInJob = inJob;
        world.workerProbeFails = probeFails;
        let receipt: unknown = null;
        world.scheduler.onVerb = (verb, name) => {
          if (verb !== "/Delete" || !name.includes("Handoff-")) return;
          const file = readdirSync(world.bootstrapDir).find((entry) =>
            entry.endsWith(".result.json"),
          );
          receipt = JSON.parse(
            readFileSync(join(world.bootstrapDir, file ?? ""), "utf8"),
          );
        };

        const handoff = await handoffWindowsHostStop(RESTART, () =>
          Promise.resolve(false),
        );
        const result = await handoff?.wait?.();

        expect(receipt).toEqual({
          ...world.outcome,
          workerAncestry: "outside-slot",
          workerInJob: recorded,
        });
        expect(result).toEqual(world.outcome);
        expect(result).not.toHaveProperty("workerAncestry");
        expect(result).not.toHaveProperty("workerInJob");
      },
    );
  });

  describe("access denied, in both of Windows' spellings", () => {
    it.each(["ERROR: Access is denied.", "access denied (0x80070005)"])(
      "%s is classified, with the private text kept out of the refusal",
      async (stderr) => {
        const base = world.run;
        runner.run = (command, args) =>
          command === "schtasks" && args[0] === "/Create"
            ? Promise.reject(
                new ProcessRunError(
                  "schtasks /Create /XML C:\\Users\\private-person\\x.xml exited 1",
                  "schtasks",
                  args,
                  1,
                  "",
                  stderr,
                ),
              )
            : base(command, args);

        const failure = await handoffWindowsHostStop(RESTART, () =>
          Promise.resolve(false),
        ).catch((error: unknown) => error);

        expect(failure).toMatchObject({
          message: `${PFX} Windows could not create the task for this command. Windows denied access.`,
        });
        expect(String(failure)).not.toContain("private-person");
      },
    );
  });
});

describe("classification diagnostics", () => {
  it.each([
    {
      name: "empty",
      stdout: "",
      exitCode: 0,
      stderr: "",
      expected: { scan: "exited-zero", refusal: "empty", stderr: "empty" },
    },
    {
      name: "invalid JSON",
      stdout: "private non-json",
      exitCode: -1,
      stderr: "ParserError private",
      expected: {
        scan: "no-exit-status",
        refusal: "not-json",
        stderr: "parse-error",
      },
    },
    {
      name: "row",
      stdout: "[42]",
      exitCode: 1,
      stderr: "Access is denied",
      expected: {
        scan: "exited-non-zero",
        refusal: "row-not-object",
        row: 0,
        rowCount: 1,
        stderr: "access-denied",
      },
    },
    {
      name: "field",
      stdout: JSON.stringify([
        { ...rowAt(123, 1, false, 2), ProcessId: "private" },
      ]),
      exitCode: 0,
      stderr: "",
      expected: {
        refusal: "field",
        row: 0,
        rowCount: 1,
        field: "ProcessId",
        shape: "string",
      },
    },
    {
      name: "duplicate",
      stdout: JSON.stringify([
        rowAt(123, 1, false, 2),
        rowAt(123, 1, false, 2),
      ]),
      exitCode: 0,
      stderr: "",
      expected: { refusal: "duplicate-pid", row: 1, rowCount: 2 },
    },
  ])(
    "reports $name without raw scan data",
    async ({ stdout, exitCode, stderr, expected }) => {
      const base = world.run;
      runner.run = (command, args) =>
        command === "powershell.exe"
          ? Promise.resolve({ stdout, stderr, exitCode })
          : base(command, args);
      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
      const call = cliLog.debug.mock.calls.find(
        ([message]) => message === "Windows hand-off classification",
      );
      expect(call?.[1]).toMatchObject({ tableRows: null, tableMiss: expected });
      expect(JSON.stringify(call?.[1])).not.toContain("private");
    },
  );

  it.each([
    ["is not recognized as the name of a cmdlet", "command-not-found"],
    ["module could not be loaded", "module-load"],
    ["constrainedlanguage", "language-mode"],
    ["invalid namespace", "wmi"],
    ["other private failure", "other"],
  ])(
    "classifies scan stderr as %s without copying it",
    async (stderr, classification) => {
      const base = world.run;
      runner.run = (command, args) =>
        command === "powershell.exe"
          ? Promise.resolve({ stdout: "", stderr, exitCode: 1 })
          : base(command, args);
      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
      const call = cliLog.debug.mock.calls.find(
        ([message]) => message === "Windows hand-off classification",
      );
      expect(call?.[1]).toMatchObject({
        tableMiss: {
          stderr: classification,
          stderrBytes: Buffer.byteLength(stderr),
        },
      });
      expect(JSON.stringify(call?.[1])).not.toContain(stderr);
    },
  );

  it("records the validated caller-to-host links and the host index", async () => {
    world.table = LIVE_CHAIN;
    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
    const call = cliLog.debug.mock.calls.find(
      ([message]) => message === "Windows hand-off classification",
    );
    expect(call?.[1]).toMatchObject({
      tableRows: LIVE_CHAIN.length,
      tableMiss: null,
      hostIndex: 3,
      links: [
        {
          pid: process.pid,
          parentPresent: true,
          parentValidated: true,
          parentAge: "older",
          parentPublishedHost: false,
        },
        {
          parentPresent: true,
          parentValidated: true,
          parentAge: "older",
          parentPublishedHost: false,
        },
        {
          parentPresent: true,
          parentValidated: true,
          parentAge: "older",
          parentPublishedHost: false,
        },
        {
          parentPid: HOST_PID,
          parentPresent: true,
          parentValidated: true,
          parentAge: "older",
          parentSlot: true,
          parentPublishedHost: true,
        },
      ],
    });
  });

  it("records a thrown scan by class without the error message", async () => {
    world.table = "unreadable";
    await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));
    const call = cliLog.debug.mock.calls.find(
      ([message]) => message === "Windows hand-off classification",
    );
    expect(call?.[1]).toMatchObject({
      tableRows: null,
      tableMiss: { scan: "threw", error: "Error" },
    });
    expect(JSON.stringify(call?.[1])).not.toContain("the scan failed");
  });
});

describe("the caller found through its validated parent chain to the published host", () => {
  it.each([
    { name: "in a job that refuses breakaway", inJob: true },
    { name: "outside any job", inJob: false },
  ])(
    "the live chain, $name: the command exits, forwarding the table's exact caller stamp and starting no job probe",
    async ({ inJob }) => {
      world.table = LIVE_CHAIN;
      world.inJob = inJob;
      // A different stamp from the table's would show the probe was consulted.
      world.probeIdentity = "133999999999999999";

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff?.wait).toBeNull();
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

    expect(handoff?.wait).toBeNull();
    expect(world.executed).toEqual([RESTART]);
  });

  it("a published host that is on another branch leaves the caller unrelated: the job decides", async () => {
    world.table = [...BESIDE_HOST, rowAt(SHELL_PID, HOST_PID, false, 20)];
    world.inJob = true;

    const handoff = await handoffWindowsHostStop(RESTART, () =>
      Promise.resolve(false),
    );

    expect(handoff?.wait).toEqual(expect.any(Function));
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

  describe("the caller's start stamp", () => {
    const withoutStamp = (table: readonly TableRow[]): readonly TableRow[] =>
      table.map((entry) =>
        entry.ProcessId === process.pid
          ? { ...entry, CallerStartIdentity: null }
          : entry,
      );

    it("falls back to the native stamp when the scan carries none, for an unknown caller in a restrictive job", async () => {
      world.table = withoutStamp(LIVE_CHAIN_MISSING_LINK);
      world.inJob = true;
      world.probeIdentity = "133888888888888888";

      const handoff = await handoffWindowsHostStop(RESTART, () =>
        Promise.resolve(false),
      );

      expect(handoff?.wait).toBeNull();
      expect(world.waits).toEqual([
        { pid: process.pid, identity: "133888888888888888" },
      ]);
    });

    it("falls back to the native stamp for a slot-parent in a restrictive job", async () => {
      world.table = withoutStamp(INTERPRETER_PARENT);
      world.inJob = true;
      hostIdentity.verdict = "unread";
      world.probeIdentity = "133888888888888888";

      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

      expect(world.waits).toEqual([
        { pid: process.pid, identity: "133888888888888888" },
      ]);
    });

    it("prefers the scan's exact stamp when both exist", async () => {
      world.table = LIVE_CHAIN_MISSING_LINK;
      world.inJob = true;
      world.probeIdentity = "133888888888888888";

      await handoffWindowsHostStop(RESTART, () => Promise.resolve(false));

      expect(world.waits).toEqual([
        { pid: process.pid, identity: CALLER_IDENTITY },
      ]);
    });

    it("a native stamp that is not a FILETIME is no evidence of a job: the command runs locally, nothing created", async () => {
      world.table = withoutStamp(LIVE_CHAIN_MISSING_LINK);
      world.inJob = true;
      world.probeIdentity = "not-a-filetime";

      await expect(
        handoffWindowsHostStop(RESTART, () => Promise.resolve(false)),
      ).resolves.toBeNull();
      expect(world.scheduler.commands).toEqual([]);
    });
  });
});
