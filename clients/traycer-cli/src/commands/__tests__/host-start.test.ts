import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants as osConstants } from "node:os";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { CliError, CLI_ERROR_CODES } from "../../runner/errors";
import {
  continuesPredecessorRun,
  defaultRunHostStartDeps,
  exitOwesSuccessor,
  MAX_CONSECUTIVE_RELAUNCHES,
  RACED_STOP_KILL_GRACE_MS,
  RELAUNCH_BACKOFF_MS,
  resolveHostStartTarget,
  SUSTAINED_UPTIME_RESET_MS,
  MAX_IMMEDIATE_RESTARTS,
  STALE_INCUMBENT_KILL_GRACE_MS,
  STALE_INCUMBENT_REAP_WAIT_MS,
  YIELDED_INCUMBENT_EXIT_POLL_MS,
  YIELDED_INCUMBENT_EXIT_WAIT_MS,
  runHostStart,
  type HostStartTarget,
  type RunHostStartDeps,
} from "../host-start";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { ILogger } from "../../logger";
import type { Layer0FrameRead } from "../../host/lifecycle-probe";
import {
  parseHostPreviousExit,
  type HostPreviousExit,
} from "@traycer/protocol/config/host-previous-exit";
import {
  CRASH_REPORT_SPAWN_SLACK_MS,
  NO_HEAP_SPACE_USED_BYTES,
  NO_REPORT_MEMORY,
  STDERR_HEAD_MAX_BYTES,
  STDERR_TAIL_MAX_BYTES,
  StderrCaptureBuffer,
  type CrashReportMatch,
  type StderrTee,
} from "../../host/crash-diagnostics";
import {
  CRASH_REPORT_SCAN_TIMEOUT_MS,
  STDERR_END_WAIT_TIMEOUT_MS,
} from "../../service/spawn-edge-bounds";
import {
  RESTART_EXIT_CODE,
  SHUTDOWN_FORCE_EXIT_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import type { Environment } from "../../runner/environment";
import {
  actionableStopIntentReason,
  readStopIntentIdentity,
  writeStopIntent,
} from "../../host/stop-intent";
import type { StopIntentIdentity } from "../../host/stop-intent";
import { serviceLabelFor, withStopIntent } from "../../service";
import type { ServiceController } from "../../service";
import {
  readInheritableRunOwnership,
  writeSupervisorRecords,
} from "../../host/lifecycle-files";
import type {
  DesktopPresenceLiveness,
  LifecycleRecordRead,
  SupervisorRecords,
} from "../../host/lifecycle-files";
import type { DesktopPresence } from "@traycer/protocol/config/desktop-presence";
import type { HostPidMetadata } from "../../host/pid-metadata";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import { readProcessStartIdentity } from "../../store/process-identity";
import type { PublishedProcessIdentityVerdict } from "../../store/process-identity";
import {
  LIFECYCLE_OBSERVER_POLL_MS,
  LIFECYCLE_PRESENCE_CRASH_GRACE_MS,
} from "../../host/lifecycle-observer";
import {
  HOST_CRASH_REPORT_TIMEOUT_MS,
  type HostCrashTelemetry,
} from "../../host/crash-telemetry";
import {
  hostHomeDir,
  hostInstallDir,
  hostStopIntentPath,
} from "../../store/paths";
import { withDevDesktopSlotAsync as withDevDesktopSlot } from "@traycer-clients/shared/test-fixtures/dev-desktop-slot";
import type { ProbeMarker } from "@traycer-clients/shared/host-lifecycle";
import type {
  HostUpdateAttemptRecord,
  UpdateContenderAdmission,
  UpdateContenderOutcome,
} from "@traycer-clients/shared/host-update";
import type { HostLifecycleMode } from "@traycer/protocol/config/host-lifecycle-policy";
import type { HostStartOrigin } from "../../host/lifecycle-origin";
import type {
  HostStartAdoptionConsumeResult,
  HostStartAdoptionGrant,
} from "../../host/host-start-adoption";
import * as hostStartAdoptionModule from "../../host/host-start-adoption";
import {
  publishHostStartAdoption as publishAtHome,
  type HostStartAdoptionLease,
} from "@traycer-clients/shared/host-start-adoption";
import { withUpdateContender } from "@traycer-clients/shared/host-update";
import {
  updateAttemptLockPath,
  updateAttemptRecordPath,
} from "@traycer-clients/shared/host-update/paths";
import {
  endGrantPublishers,
  startGrantPublisher,
} from "../../host/__tests__/fixtures/grant-publisher";
import { __setBootIdForTest } from "@traycer/protocol/config/boot-id";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import { writeHostInstallRecord } from "../../manifest/host-install";

// The fake service controller writes real stop intent into the test directory.
// Give it the same outside-cgroup admission on every machine.
vi.mock("../../host/cgroup-relocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/cgroup-relocation")>()),
  assertNotInsideHostUnit: async () => undefined,
}));

// HOME is redirected to a private temp dir BEFORE anything reads it:
// `store/paths` binds `homedir()` at module load, and a row below writes a
// real stop intent under `hostHomeDir("dev")` and then removes that tree.
// Without this it wrote into - and `rmSync`ed - this machine's REAL
// `~/.traycer/host/dev-runs/<slot>`. The dir is made inside the `node:os`
// factory, so it exists before the first module that asks for `homedir()`.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-host-start-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

// Fail loudly, before any row runs, if the redirect above ever stops taking.
beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

// `traycer host start --environment <ch>` is the single supervisor entry
// point. There is one launch path: read the environment's
// HostInstallRecord, refuse to spawn with stable machine-readable
// codes when the record is missing / the executable is gone, and
// otherwise spawn `record.executablePath` directly. The dev orchestrator
// (`make dev-desktop`) stages a tiny wrapper script as the executable
// so the same code path covers SEA-installed prod hosts and node-
// bundled dev hosts - see `scripts/dev-desktop.js::stageHostDevRuntime`.

function sampleRecord(executablePath: string): HostInstallRecord {
  return {
    installId: null,
    version: "1.0.0",
    runtimeVersion: null,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-05-15T00:00:00.000Z",
    source: { kind: "registry", value: "1.0.0" },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-05-15T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1234,
    executablePath,
    executableSha256: null,
  };
}

describe("resolveHostStartTarget", () => {
  let work: string;
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "traycer-host-start-target-"));
  });
  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it("returns the install record's executablePath as the spawn target", async () => {
    const execPath = join(work, "traycer-host");
    writeFileSync(execPath, "#!/bin/sh\nexit 0\n");
    const target = await resolveHostStartTarget(
      { environment: "production", cwd: null },
      {
        readInstallRecord: async () => sampleRecord(execPath),
        pathExists: (p) => Promise.resolve(p === execPath),
      },
    );
    expect(target.executable).toBe(execPath);
    // Passes the resolved slot dir so a host baked for a different slot still
    // publishes pid.json where this environment expects it.
    expect(target.args).toEqual(["--host-data-dir", hostHomeDir("production")]);
    // The host home dir, never the executable's own directory: a CWD inside
    // `install/` is an open handle children inherit, and on Windows any such
    // child that outlives the pre-update kill fails the install swap rename
    // with EBUSY.
    expect(target.cwd).toBe(hostHomeDir("production"));
    expect(target.cwd).not.toBe(work);
    expect(target.record.version).toBe("1.0.0");
  });

  it("throws HOST_NOT_INSTALLED with the environment when no record exists", async () => {
    let thrown: unknown;
    try {
      await resolveHostStartTarget(
        { environment: "dev", cwd: null },
        {
          readInstallRecord: async () => null,
          pathExists: () => Promise.resolve(false),
        },
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(CliError);
    const err = thrown as CliError;
    expect(err.code).toBe(CLI_ERROR_CODES.HOST_NOT_INSTALLED);
    expect(err.details).toMatchObject({ environment: "dev" });
    // exitCode must be stable so the service manager can branch on it.
    expect(err.exitCode).toBe(69);
  });

  it("throws HOST_NOT_INSTALLED when the record's executablePath does not exist on disk", async () => {
    let thrown: unknown;
    try {
      await resolveHostStartTarget(
        { environment: "production", cwd: null },
        {
          readInstallRecord: async () => sampleRecord(join(work, "nope")),
          pathExists: () => Promise.resolve(false),
        },
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(CliError);
    const err = thrown as CliError;
    expect(err.code).toBe(CLI_ERROR_CODES.HOST_NOT_INSTALLED);
    expect(err.details).toMatchObject({
      environment: "production",
      version: "1.0.0",
    });
  });

  it("throws HOST_INSTALL_RECORD_INVALID when executablePath is empty", async () => {
    let thrown: unknown;
    try {
      await resolveHostStartTarget(
        { environment: "production", cwd: null },
        {
          readInstallRecord: async () => sampleRecord(""),
          pathExists: () => Promise.resolve(true),
        },
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as CliError).code).toBe(
      CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
    );
  });
});

// --------------------------------- runHostStart full-flow tests

interface StubChild extends EventEmitter {
  pid: number | undefined;
  kill: (signal: NodeJS.Signals) => boolean;
  stderr: PassThrough | null;
}

function makeStubChild(): StubChild {
  const emitter = new EventEmitter() as StubChild;
  emitter.pid = 4242;
  emitter.kill = () => true;
  emitter.stderr = null;
  return emitter;
}

function makeStubChildWithStderr(): StubChild {
  const child = makeStubChild();
  child.stderr = new PassThrough();
  return child;
}

/**
 * Keep the cast here because the `StubChild` EventEmitter lacks the full
 * `ChildProcess` structure.
 */
function asChildProcess(child: StubChild): ChildProcess {
  const bridged: unknown = child;
  return bridged as ChildProcess;
}

interface Recorded {
  readonly markers: Array<{
    readonly environment: string;
    readonly phase: string;
    readonly fields: Record<string, unknown>;
  }>;
  readonly errors: string[];
  exited: number | null;
  readonly exitWaiters: Array<() => void>;
  // Log rotations attempted, in order. Stubbed (not left to the real helper) so
  // a test run can never rotate the developer's actual ~/.traycer host log.
  readonly rotations: string[];
  // Ordered trace of the start lifecycle: rotate -> marker -> open fd -> spawn.
  // The ORDER is the invariant (see the ordering test), not just the calls.
  readonly sequence: string[];
  readonly spawnCalls: Array<{
    command: string;
    args: readonly string[];
    cwd: string | undefined;
    env: Record<string, string | undefined>;
    stdio: unknown;
    windowsHide: boolean | undefined;
  }>;
  // Crash-diagnostics DI observations (never touch real ~/.traycer).
  readonly preparedCrashReportDirs: string[];
  /** Names returned by the injected prepareCrashReportsDir (pre-existing set). */
  prepareCrashReportsReturn: readonly string[];
  readonly findCrashReportCalls: Array<{
    dir: string;
    sinceMs: number;
    excludeNames: ReadonlySet<string>;
  }>;
  findCrashReportResult: CrashReportMatch | null;
  /** When set, findCrashReport never resolves (scan-timeout path). */
  findCrashReportHangs: boolean;
  /** When set, findCrashReport rejects (must not skip marker/exit). */
  findCrashReportRejects: boolean;
  // Fleet crash telemetry (`deps.reportHostCrash`) observations. Injected so
  // suites never touch a real Sentry client or a real pid.json.
  readonly crashReports: HostCrashTelemetry[];
  /** Previous-exit records the supervisor asked to write, in order. */
  readonly previousExits: HostPreviousExit[];
  /** Environments the supervisor asked to resume crash-report state for. */
  readonly resumedCrashReports: Environment[];
  /** Service-definition refreshes a service-manager start asked for. */
  readonly refreshedDefinitions: Array<{
    environment: Environment;
    serviceLabel: string;
  }>;
  /** When set, reportHostCrash never resolves (report-timeout path). */
  reportHostCrashHangs: boolean;
  /** When set, reportHostCrash rejects (must not skip marker/exit). */
  reportHostCrashRejects: boolean;
  lastStderrTee: MemoryStderrTee | null;
  readonly stderrTees: MemoryStderrTee[];
  readonly loggerErrors: Array<{
    message: string;
    fields: Record<string, unknown>;
  }>;
  readonly loggerInfos: Array<{
    message: string;
    fields: Record<string, unknown>;
  }>;
  readonly loggerDebugs: Array<{
    message: string;
    fields: Record<string, unknown>;
  }>;
  readonly loggerWarns: Array<{
    message: string;
    fields: Record<string, unknown>;
  }>;
  // Lifecycle-policy records the supervisor published / removed. Stubbed so a
  // test run never writes `supervisor.json` into a real host home.
  readonly lifecycleRecordWrites: SupervisorRecords[];
  readonly lifecycleRecordRemovals: number[];
  // The third argument of each `removeRecords` call, in the same order.
  readonly lifecycleRecordRemovalScopes: string[];
}

/**
 * Capture-only stderr tee: never opens host.log. Typed as StderrTee so no
 * cast is required (concrete StderrLogTee private fields stay out of deps).
 */
class MemoryStderrTee implements StderrTee {
  readonly flushTimeouts: number[] = [];
  readonly capture = new StderrCaptureBuffer(
    STDERR_HEAD_MAX_BYTES,
    STDERR_TAIL_MAX_BYTES,
  );

  append(chunk: Buffer): void {
    this.capture.append(chunk);
  }

  teeDroppedBytes(): number {
    return 0;
  }

  flush(_timeoutMs: number): Promise<void> {
    this.flushTimeouts.push(_timeoutMs);
    return Promise.resolve();
  }
}

interface RunStubs {
  readonly child: StubChild;
  readonly recorded: Recorded;
  readonly deps: Partial<RunHostStartDeps>;
}

const TERMINAL_WRITER_EXIT_CASES: ReadonlyArray<
  readonly [string, number | null, NodeJS.Signals | null, number]
> = [
  ["clean exit", 0, null, 0],
  ["crash exit", 7, null, 7],
  ["signal exit", null, "SIGTERM", 143],
];

function makeRunStubs(
  installRecord: HostInstallRecord | null,
  existsOverride: ((path: string) => boolean) | null,
): RunStubs {
  const child = makeStubChild();
  const recorded: Recorded = {
    markers: [],
    errors: [],
    exited: null,
    exitWaiters: [],
    spawnCalls: [],
    rotations: [],
    sequence: [],
    preparedCrashReportDirs: [],
    prepareCrashReportsReturn: [],
    findCrashReportCalls: [],
    findCrashReportResult: null,
    findCrashReportHangs: false,
    findCrashReportRejects: false,
    crashReports: [],
    previousExits: [],
    resumedCrashReports: [],
    refreshedDefinitions: [],
    reportHostCrashHangs: false,
    reportHostCrashRejects: false,
    lastStderrTee: null,
    stderrTees: [],
    loggerErrors: [],
    loggerInfos: [],
    loggerDebugs: [],
    loggerWarns: [],
    lifecycleRecordWrites: [],
    lifecycleRecordRemovals: [],
    lifecycleRecordRemovalScopes: [],
  };
  // The stub implements only the surface `runHostStart` touches; route it
  // to `ChildProcess` through an explicit `unknown` intermediate rather than a
  // chained `as unknown as` assertion.
  const childAsUnknown: unknown = child;
  const childAsProcess: ChildProcess = childAsUnknown as ChildProcess;
  const spyLogger: ILogger = {
    debug: (message, fields) => {
      recorded.loggerDebugs.push({ message, fields: { ...fields } });
    },
    info: (message, fields) => {
      recorded.loggerInfos.push({ message, fields: { ...fields } });
    },
    warn: (message, fields) => {
      recorded.loggerWarns.push({ message, fields: { ...fields } });
    },
    error: (message, fields, _error) => {
      recorded.loggerErrors.push({
        message,
        fields: { ...fields },
      });
    },
  };
  const deps: Partial<RunHostStartDeps> = {
    // `runHostStart` falls back to the REAL `createCliLogger` (writing to
    // the actual production `~/.traycer/cli/cli.log`) via `deps.logger ??
    // createCliLogger(...)` whenever this is left unset - `??` treats
    // `undefined` as nullish just like a missing key, so it must be
    // supplied explicitly here, not left to the `Partial` default.
    // Spy wraps noop for crash-diagnostics message assertions.
    logger: spyLogger,
    // Same hazard as `logger` above: left unset, the `Partial` default falls
    // through to the REAL `findLiveIncumbentHost`, which reads the developer's
    // actual `~/.traycer/host/pid.json` and probes whatever host is live on
    // this machine. Every test below would then decline instead of spawning.
    findIncumbentHost: async () => null,
    // Keep the legacy launch-path fixtures focused on host-start behavior;
    // relaunch admission itself is covered by the dedicated table below.
    admitHostStartSpawn: async (_environment, run) => ({
      kind: "ran",
      result: await run(),
    }),
    // Same hazard class as `findIncumbentHost` above, now for the relaunch
    // loop:
    //   - unset, `hasStopIntent` falls through to the real implementation and
    //     reads the developer's actual `~/.traycer/host/stop-intent.json`, so a
    //     stray file left by a real `traycer host stop` would silently suppress
    //     every relaunch assertion below;
    //   - unset, `sleep` is a REAL timer, and one exhausted budget costs
    //     1+5+15+30+60 = 111s of wall clock, which no 10s test timeout
    //     survives.
    hasStopIntent: async () => null,
    // Same hazard as `hasStopIntent` above, and easier to miss because it is
    // read ONCE at startup rather than per attempt: unset, the `Partial`
    // default falls through to the real `readStopIntentIdentity`, which reads
    // the developer's actual `~/.traycer/host/stop-intent.json`. A stray record
    // from a real `traycer host stop` would then be remembered as "served at
    // startup", silently changing what every intent assertion below means.
    readStopIntentIdentity: async () => null,
    // Same hazard again: unset, it reads the real stop-intent file.
    stopIntentState: async () => "none",
    // Same hazard class once more: a child that yields to an incumbent makes
    // the supervisor poll THAT pid, and unset this falls through to the real
    // `isProcessAlive`, which would probe whatever process happens to hold
    // the fixture's pid on this machine. Rows that exercise the wait script
    // the answer themselves.
    isProcessAlive: () => false,
    // And the sharpest hazard of all: the eviction path signals a pid that is
    // NOT this supervisor's child. Unset, it would be a real `process.kill`
    // on whatever holds the fixture's pid. Rows that exercise eviction record
    // the signals themselves.
    signalProcess: () => {
      throw new Error("signalProcess is not expected in this test");
    },
    // The reads that gate that signal: unset, the real `pid.json` and the
    // real OS process table. Absent and unreadable here, which together can
    // never earn an eviction.
    readPidMetadataEvidence: async () => ({ kind: "absent" }),
    readProcessStartTimeMs: () => null,
    sleep: async () => undefined,
    closeLogFd: async () => undefined,
    // Default to one attempt so relaunches cannot mask its exit.
    maxRelaunches: 0,
    readLiveProbeContext: async () => ({
      kind: "unauthorised" as const,
      reason: "no-journal" as const,
    }),
    readLiveProbeContextForServiceLabel: async () => ({
      kind: "unauthorised" as const,
      reason: "no-journal" as const,
    }),
    readInstallRecord: async () => installRecord,
    // The default reads the real host home and moves its install folders.
    restoreInstallOfCutOffUpdate: async () => undefined,
    pathExists: async (p: string) =>
      (existsOverride ?? ((q: string) => q === installRecord?.executablePath))(
        p,
      ),
    spawn: (command, args, options) => {
      recorded.sequence.push("spawn");
      recorded.spawnCalls.push({
        command,
        args,
        cwd: typeof options.cwd === "string" ? options.cwd : undefined,
        env: (options.env ?? {}) as Record<string, string | undefined>,
        stdio: options.stdio,
        windowsHide: options.windowsHide,
      });
      return childAsProcess;
    },
    openLogFd: async () => {
      recorded.sequence.push("open-fd");
      return 42;
    },
    rotateLog: async (environment) => {
      recorded.rotations.push(environment);
      recorded.sequence.push("rotate");
      return "skipped";
    },
    readEnvOverrides: async () => ({
      EXTRA_FROM_OVERRIDE: "1",
      TRAYCER_TEST_UNSET: null,
    }),
    writeMarker: async (environment, phase, fields) => {
      recorded.sequence.push(`marker:${phase}`);
      recorded.markers.push({
        environment,
        phase,
        fields: { ...fields } as Record<string, unknown>,
      });
    },
    writeTerminalMarker: (environment, phase, fields) => {
      recorded.sequence.push(`terminal-marker:${phase}`);
      recorded.markers.push({
        environment,
        phase,
        fields: { ...fields } as Record<string, unknown>,
      });
    },
    writePreviousExit: (_environment, record) => {
      recorded.sequence.push("previous-exit");
      recorded.previousExits.push(record);
    },
    // The real supervisor calls process.exit which never returns. In
    // tests we record the requested code and resolve any pending waiter
    // so event-handler-driven exit paths surface to the test runner
    // without an uncaught throw.
    exit: (code) => {
      recorded.exited = code;
      while (recorded.exitWaiters.length > 0) {
        const waiter = recorded.exitWaiters.shift();
        if (waiter !== undefined) waiter();
      }
    },
    onError: (msg) => {
      recorded.errors.push(msg);
    },
    // Crash diagnostics: always inject so suites never touch real
    // ~/.traycer crash-reports or host.log tee paths.
    prepareCrashReportsDir: async (dir) => {
      recorded.preparedCrashReportDirs.push(dir);
      return recorded.prepareCrashReportsReturn;
    },
    findCrashReport: async (dir, sinceMs, excludeNames) => {
      recorded.findCrashReportCalls.push({
        dir,
        sinceMs,
        excludeNames: new Set(excludeNames),
      });
      if (recorded.findCrashReportRejects) {
        throw new Error("injected findCrashReport failure");
      }
      if (recorded.findCrashReportHangs) {
        return new Promise<CrashReportMatch | null>(() => {
          // Never resolves — exercises the scan timeout race.
        });
      }
      return recorded.findCrashReportResult;
    },
    reportHostCrash: async (telemetry) => {
      recorded.sequence.push("report-host-crash");
      if (recorded.reportHostCrashRejects) {
        throw new Error("injected reportHostCrash failure");
      }
      if (recorded.reportHostCrashHangs) {
        return new Promise<void>(() => {
          // Never resolves — exercises the report-timeout race.
        });
      }
      recorded.crashReports.push(telemetry);
    },
    resumeCrashReports: async (environment) => {
      recorded.resumedCrashReports.push(environment);
    },
    // Unset, a start collects this test worker's whole heap.
    releaseStartMemory: () => {
      recorded.sequence.push("release-start-memory");
    },
    // Unset, a labelled start rewrites the developer's real service
    // definition.
    refreshServiceDefinitionAtStart: async (environment, serviceLabel) => {
      recorded.sequence.push("refresh-definition");
      recorded.refreshedDefinitions.push({ environment, serviceLabel });
    },
    createStderrTee: (_environment: Environment): StderrTee => {
      const tee = new MemoryStderrTee();
      recorded.lastStderrTee = tee;
      recorded.stderrTees.push(tee);
      return tee;
    },
    // Same hazard as `hasStopIntent`: unset, the lifecycle gate reads the
    // developer's real `lifecycle-policy.json` / `desktop-presence.json` (a
    // non-Background machine would park every labelled start below), and an
    // admitted run WRITES `supervisor.json` into the real host home. The
    // default here is a Background machine, which is every pre-policy
    // install; the lifecycle tests opt into other modes explicitly.
    lifecycle: {
      readPolicy: async () => ({ kind: "absent" }),
      readPresence: async () => ({ kind: "absent" }),
      probePresence: async () => "indeterminate",
      consumeAdoption: async () => ({ kind: "absent" }),
      // Unset, a start takes the real host home's `supervisor.lock`.
      claimHome: async () => ({
        kind: "ours",
        lock: {
          guarded: () => true,
          ensure: async () => undefined,
          release: async () => undefined,
        },
      }),
      writeRecords: async (_environment, records) => {
        recorded.lifecycleRecordWrites.push(records);
      },
      republishRecords: async () => undefined,
      removeRecords: async (_environment, supervisorPid, removal) => {
        recorded.lifecycleRecordRemovals.push(supervisorPid);
        recorded.lifecycleRecordRemovalScopes.push(removal);
      },
      // Unset, a granted-maintenance or unattended start reads the real
      // `supervisor-run.json` and probes whatever pid it names.
      inheritRunOwnership: async () => null,
      ownStartIdentity: async () => null,
      cliVersion: "0.0.0-test",
      // Same hazard class again: unset, an admitted run arms a REAL 5s
      // interval and an `fs.watch` on the developer's real host home. The
      // ticks never fire here - every suite built on this harness asserts
      // what an attempt records, and the observer's own suites fire ticks by
      // hand - and a teardown that somehow ran would refuse at the lock
      // rather than reach a real host.
      observer: {
        nowMs: () => 0,
        scheduleTicks: () => () => undefined,
        watchHostHome: () => null,
        // Keep the observer from probing a real pid or reusing an alive verdict.
        processExists: () => "gone",
      },
      teardown: {
        platform: "linux",
        withLock: async () => {
          throw new Error("lifecycle teardown is not expected in this test");
        },
        enclosingStop: async () => false,
        readPidMetadata: async () => null,
        requestCooperativeShutdown: async () => ({ kind: "no-metadata" }),
        forceStopPublishedHost: async () => ({ kind: "no-metadata" }),
        killHostTree: async () => {
          throw new Error("lifecycle teardown is not expected in this test");
        },
        verifyPublishedInstance: async () => "indeterminate",
        removePidMetadataIfUnchanged: async () => false,
      },
    },
  };
  return { child, recorded, deps };
}

async function runUntilExit(
  invoke: () => Promise<void>,
  recorded: Recorded,
): Promise<void> {
  await invoke();
  if (recorded.exited === null) {
    // Wait for an async event-handler-driven exit (child 'exit'). The
    // stub `exit` resolves any pending waiter when called.
    await new Promise<void>((resolve) => {
      recorded.exitWaiters.push(resolve);
    });
  }
  expect(recorded.exited).not.toBeNull();
}

async function spawnAttemptLockHolder(home: string): Promise<{
  readonly child: ChildProcess;
  readonly release: () => Promise<void>;
}> {
  const source = `
    import { createInterface } from "node:readline";
    import { mkdir } from "node:fs/promises";
    import { acquireLock } from "../shared/host-lock/cross-process-lock.ts";
    import { updateAttemptLockPath } from "../shared/host-update/paths.ts";
    import { hostHomeDir } from "./src/store/paths.ts";
    const home = hostHomeDir("production");
    await mkdir(home, { recursive: true });
    const result = await acquireLock({
      lockPath: updateAttemptLockPath(home),
      reason: "host-start-test-attempt-holder",
      waitMs: 0,
      pollIntervalMs: 10,
    });
    if (result.kind !== "acquired") throw new Error("attempt lock was busy");
    process.stdout.write("locked\\n");
    const input = createInterface({ input: process.stdin });
    await new Promise((resolve) => input.once("line", resolve));
    input.close();
    await result.handle.release();
  `;
  const child = spawn("bun", ["-e", source], {
    cwd: process.cwd(),
    env: {
      HOME: home, // home-use HOME child host start subprocess
      USERPROFILE: home, // home-use USERPROFILE child host start subprocess
      PATH: process.env.PATH,
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  attemptLockWorkers.push(child);
  const stdout = child.stdout;
  const stdin = child.stdin;
  if (stdout === null || stdin === null) {
    throw new Error("attempt-lock worker streams are unavailable");
  }
  const lines = createInterface({ input: stdout })[Symbol.asyncIterator]();
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  const first = await lines.next();
  if (first.done || first.value !== "locked") {
    throw new Error("attempt-lock worker did not acquire its lock");
  }
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()),
  );
  const release = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    stdin.end("release\n");
    await exited;
  };
  return { child, release };
}

const attemptLockWorkers: ChildProcess[] = [];
afterEach(async () => {
  for (const child of attemptLockWorkers.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }
  }
});

/**
 * Schedule the stub child's terminal event AFTER spawn returns so the
 * supervisor has already attached its `exit` / `error` listeners.
 *
 * A plain `setTimeout(..., 0)` before `runHostStart` races the pre-spawn
 * awaits (`rotateLog`, `pruneCrashReports`, marker write, open fd). When
 * those take longer than a timer tick the exit event is lost and the test
 * hangs on `runUntilExit`. Emitting from a `setImmediate` nested inside
 * `spawn` always runs after the listener registration that follows spawn.
 */
function withChildExit(
  deps: Partial<RunHostStartDeps>,
  child: StubChild,
  code: number | null,
  signal: NodeJS.Signals | null,
): Partial<RunHostStartDeps> {
  const originalSpawn = deps.spawn;
  if (originalSpawn === undefined) {
    throw new Error("test spawn dependency missing");
  }
  return {
    ...deps,
    spawn: (command, args, options) => {
      const spawned = originalSpawn(command, args, options);
      setImmediate(() => {
        child.emit("exit", code, signal);
      });
      return spawned;
    },
  };
}

/**
 * One host per data dir.
 *
 * launchd runs at most one instance of a LABEL, but the CLI label
 * (`ai.traycer.host`) and Desktop's SMAppService agent label
 * (`ai.traycer.host.agent`) are distinct labels that both invoke this
 * supervisor against the same data dir, both with `RunAtLoad`. A machine
 * carrying both registrations spawned two hosts at every login, racing the
 * same pid.json and stores.
 */
describe("runHostStart - incumbent host guard", () => {
  it("exits cleanly without spawning or publishing, and abandons a taken grant", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const { grant, abandonCalls } = makeFakeGrant("terminal");
    const withGrant = withLifecyclePolicy(
      deps,
      "linked",
      async () => ({ kind: "grant", grant }),
      async () => ({ kind: "absent" }),
      async () => "indeterminate",
    );
    const lifecycle = withGrant.lifecycle;
    if (lifecycle === undefined)
      throw new Error("test lifecycle dependency missing");
    const guarded: Partial<RunHostStartDeps> = {
      ...withGrant,
      lifecycle: {
        ...lifecycle,
        claimHome: async () => ({ kind: "taken", supervisorPid: 48123 }),
      },
    };

    await runHostStart(LABELLED_START, guarded);

    expect(recorded.exited).toBe(0);
    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.markers).toHaveLength(0);
    expect(recorded.lifecycleRecordWrites).toHaveLength(0);
    expect(recorded.lifecycleRecordRemovals).toHaveLength(0);
    expect(abandonCalls).toHaveLength(1);
  });

  it("declines with exit 0 and never spawns when a live host owns the data dir", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const guarded: Partial<RunHostStartDeps> = {
      ...deps,
      findIncumbentHost: async () => ({
        pid: 40769,
        version: "1.1.8",
        websocketUrl: "ws://127.0.0.1:58036/rpc",
      }),
    };

    await runHostStart({ environment: "production", cwd: null }, guarded);

    expect(recorded.spawnCalls).toHaveLength(0);
    // Exit 0 is load-bearing: the macOS plists set
    // `KeepAlive.SuccessfulExit = false`, so a clean exit leaves the job
    // down. Any non-zero code would have launchd relaunch this supervisor
    // immediately and flap against the incumbent forever.
    expect(recorded.exited).toBe(0);
    // Declining is not a spawn attempt - it must not look like one in the
    // bootstrap markers doctor/host-status read.
    expect(recorded.markers).toHaveLength(0);
  });

  it("spawns normally when no live host owns the data dir", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);

    const invoke = () =>
      runHostStart(
        { environment: "production", cwd: null },
        withChildExit(deps, child, 0, null),
      );
    await runUntilExit(invoke, recorded);

    expect(recorded.spawnCalls).toHaveLength(1);
  });

  // A live incumbent settles what this invocation should do regardless of
  // whether THIS label can resolve its own install target. Resolving first
  // exited 69, which `KeepAlive.SuccessfulExit = false` treats as
  // restartable, so launchd relaunched the job into a throttled crash loop
  // while a healthy host was serving. Reachable whenever the record breaks
  // after the incumbent came up: uninstall, failed install, or the window
  // where `host install` has swapped `install/` aside.
  it("declines with exit 0 when a host owns the data dir even if the install record is broken", async () => {
    const { recorded, deps } = makeRunStubs(null, null);
    const guarded: Partial<RunHostStartDeps> = {
      ...deps,
      findIncumbentHost: async () => ({
        pid: 40769,
        version: "1.1.8",
        websocketUrl: "ws://127.0.0.1:58036/rpc",
      }),
    };

    await runHostStart({ environment: "production", cwd: null }, guarded);

    expect(recorded.exited).toBe(0);
    expect(recorded.spawnCalls).toHaveLength(0);
    // Not a spawn attempt, so no failed-to-spawn marker either.
    expect(recorded.markers).toHaveLength(0);
  });

  it("still surfaces the install-record error when no host owns the data dir", async () => {
    const { recorded, deps } = makeRunStubs(null, null);

    await runHostStart({ environment: "production", cwd: null }, deps);

    expect(recorded.exited).toBe(69);
    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.markers.map((m) => m.phase)).toContain("failed-to-spawn");
  });
});

describe("runHostStart - supervisor home lock lifecycle", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("claims after the park decision and before spawn or publication", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    const lifecycle = deps.lifecycle;
    if (originalSpawn === undefined || lifecycle === undefined) {
      throw new Error("test start dependencies are incomplete");
    }
    const order: string[] = [];
    const tracked: Partial<RunHostStartDeps> = {
      ...deps,
      spawn: (command, args, options) => {
        order.push("spawn");
        return originalSpawn(command, args, options);
      },
      lifecycle: {
        ...lifecycle,
        claimHome: async () => {
          order.push("claim");
          return {
            kind: "ours",
            lock: {
              guarded: () => true,
              ensure: async () => undefined,
              release: async () => undefined,
            },
          };
        },
        writeRecords: async () => {
          order.push("publish");
        },
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(tracked, child, 0, null),
        ),
      recorded,
    );

    expect(order.indexOf("claim")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("claim")).toBeLessThan(order.indexOf("spawn"));
    expect(order.indexOf("spawn")).toBeLessThan(order.indexOf("publish"));
  });

  it.each([
    {
      exit: "an ordinary exit removes its records, then releases the home lock",
      code: 0,
      removal: "all",
      expected: ["remove", "release"],
    },
    {
      exit: "an exit that owes a successor leaves the home lock to the end of its process",
      code: 77,
      removal: "keep-run-state",
      expected: ["remove"],
    },
  ] as const)("$exit", async ({ code, removal, expected }) => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const lifecycle = deps.lifecycle;
    if (lifecycle === undefined)
      throw new Error("test lifecycle dependency missing");
    const order: string[] = [];
    const tracked: Partial<RunHostStartDeps> = {
      ...deps,
      lifecycle: {
        ...lifecycle,
        claimHome: async () => ({
          kind: "ours",
          lock: {
            guarded: () => true,
            ensure: async () => undefined,
            release: async () => {
              order.push("release");
            },
          },
        }),
        removeRecords: async (_environment, supervisorPid, scope) => {
          order.push("remove");
          recorded.lifecycleRecordRemovals.push(supervisorPid);
          recorded.lifecycleRecordRemovalScopes.push(scope);
        },
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(tracked, child, code, null),
        ),
      recorded,
    );

    expect(recorded.lifecycleRecordRemovalScopes).toContain(removal);
    expect(order).toEqual(expected);
  });

  it("refuses the first launch of a legacy host while team recovery is pending", async () => {
    const home = hostHomeDir("production");
    mkdirSync(home, { recursive: true });
    const runtime = mkdtempSync(join(home, "legacy-"));
    const executable = join(runtime, "host.cjs");
    const marker = join(runtime, "started");
    const journal = join(home, "team-recovery.json");
    onTestFinished(() => {
      rmSync(journal, { force: true });
      rmSync(runtime, { recursive: true, force: true });
    });
    writeFileSync(
      executable,
      'require("node:fs").writeFileSync(require("node:path").join(__dirname, "started"), process.argv[3]);',
    );
    writeFileSync(
      join(runtime, "version.json"),
      JSON.stringify({ version: "1.0.0" }),
    );
    writeFileSync(journal, JSON.stringify({ state: { kind: "pending" } }));
    const { recorded, deps } = makeRunStubs(
      sampleRecord(executable),
      existsSync,
    );

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            spawn: (command, args) =>
              spawn(process.execPath, [command, ...args], { stdio: "ignore" }),
          },
        ),
      recorded,
    );
    expect(existsSync(marker)).toBe(false);
    expect(recorded.errors.join("\n")).toContain(
      CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
    );
  });

  it("checks team recovery again when a crashed child would be relaunched", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const home = hostHomeDir("production");
    const journal = join(home, "team-recovery.json");
    const scripted = withScriptedAttempts(
      {
        ...deps,
        maxRelaunches: 1,
        sleep: async () => {
          mkdirSync(home, { recursive: true });
          writeFileSync(
            journal,
            JSON.stringify({ state: { kind: "pending" } }),
          );
        },
      },
      [
        { code: 7, signal: null },
        { code: 0, signal: null },
      ],
    );
    try {
      await runUntilExit(
        () =>
          runHostStart({ environment: "production", cwd: null }, scripted.deps),
        recorded,
      );
      expect(recorded.spawnCalls).toHaveLength(1);
      expect(recorded.exited).not.toBe(0);
    } finally {
      rmSync(journal, { force: true });
    }
  });

  it("ensures an unguarded lock before every relaunch", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const lifecycle = deps.lifecycle;
    if (lifecycle === undefined)
      throw new Error("test lifecycle dependency missing");
    const order: string[] = [];
    let guarded = false;
    // Each ensure stays pending until the test lets it finish.
    const finishEnsure: (() => void)[] = [];
    const scripted = withScriptedAttempts(
      {
        ...deps,
        maxRelaunches: 2,
        lifecycle: {
          ...lifecycle,
          claimHome: async () => ({
            kind: "ours",
            lock: {
              guarded: () => guarded,
              ensure: () => {
                order.push("ensure");
                return new Promise<void>((resolve) => {
                  finishEnsure.push(() => {
                    guarded = true;
                    resolve();
                  });
                });
              },
              release: async () => undefined,
            },
          }),
        },
        sleep: async () => undefined,
      },
      [
        { code: 7, signal: null },
        { code: 7, signal: null },
        { code: 0, signal: null },
      ],
    );
    const originalSpawn = scripted.deps.spawn;
    if (originalSpawn === undefined)
      throw new Error("test spawn dependency missing");
    const traced: Partial<RunHostStartDeps> = {
      ...scripted.deps,
      spawn: (command, args, options) => {
        order.push("spawn");
        return originalSpawn(command, args, options);
      },
    };

    const run = runUntilExit(
      () => runHostStart({ environment: "production", cwd: null }, traced),
      recorded,
    );
    for (const pending of [
      ["spawn", "ensure"],
      ["spawn", "ensure", "spawn", "ensure"],
    ]) {
      await vi.waitFor(() => expect(order).toEqual(pending));
      // While ensure is pending, no relaunch spawns.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(order).toEqual(pending);
      finishEnsure.shift()?.();
    }
    await run;

    expect(order).toEqual(["spawn", "ensure", "spawn", "ensure", "spawn"]);
  });

  it("ensures an unguarded lock on an observer tick before republishing", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const lifecycle = deps.lifecycle;
    if (lifecycle === undefined)
      throw new Error("test lifecycle dependency missing");
    const order: string[] = [];
    let finishEnsure: () => void = () => {
      throw new Error("ensure was never entered");
    };
    const base: Partial<RunHostStartDeps> = {
      ...deps,
      lifecycle: {
        ...lifecycle,
        claimHome: async () => ({
          kind: "ours",
          lock: {
            guarded: () => false,
            ensure: () => {
              order.push("ensure");
              return new Promise<void>((resolve) => {
                finishEnsure = resolve;
              });
            },
            release: async () => undefined,
          },
        }),
        republishRecords: async () => {
          order.push("republish");
        },
      },
    };
    const rig = makeLifecycleRig(base, child, "linked");
    await startAndArm(rig);

    await fireTick(rig);

    await vi.waitFor(() => expect(order).toEqual(["ensure"]));
    // While ensure is pending, nothing is republished.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual(["ensure"]);
    finishEnsure();
    await vi.waitFor(() => expect(order).toEqual(["ensure", "republish"]));
    child.emit("exit", 0, null);
    await waitForExit(recorded);
  });
});

describe("runHostStart - service definition refresh at supervisor start", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("a service-manager start (label, no authorised probe) refreshes its definition once, before the host is spawned", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
          },
          withChildExit(deps, child, 0, null),
        ),
      recorded,
    );

    expect(recorded.refreshedDefinitions).toEqual([
      { environment: "production", serviceLabel: "ai.traycer.host" },
    ]);
    expect(recorded.sequence.indexOf("refresh-definition")).toBeLessThan(
      recorded.sequence.indexOf("spawn"),
    );
  });

  it("an interactive start (no label) does not refresh", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(deps, child, 0, null),
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.refreshedDefinitions).toEqual([]);
  });

  it("a labelled start under an authorised probe does not refresh", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const status = new PassThrough();
    Object.assign(child, { stdio: [null, null, null, status] });
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined)
      throw new Error("test spawn dependency missing");

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
          },
          {
            ...deps,
            readLiveProbeContextForServiceLabel: async () => ({
              kind: "authorised" as const,
              context: {
                transitionId: "transition-1",
                probeNonce: "nonce-1",
                serviceLabel: "ai.traycer.host",
              },
            }),
            spawn: (command, args, options) => {
              const spawned = originalSpawn(command, args, options);
              setImmediate(() => {
                status.end();
                child.emit("exit", 0, null);
              });
              return spawned;
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.refreshedDefinitions).toEqual([]);
  });
});

describe("runHostStart - label-derived reclaim probe", () => {
  it("derives live probe authority from a label-only registration and bypasses the incumbent guard", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const status = new PassThrough();
    Object.assign(child, { stdio: [null, null, null, status] });
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined)
      throw new Error("test spawn dependency missing");

    const invoke = () =>
      runHostStart(
        {
          environment: "production",
          cwd: null,
          serviceLabel: "ai.traycer.host.fallback",
        },
        {
          ...deps,
          findIncumbentHost: async () => ({
            pid: 9001,
            version: "1.0.0",
            websocketUrl: "ws://127.0.0.1:9001/rpc",
          }),
          readLiveProbeContextForServiceLabel: async () => ({
            kind: "authorised" as const,
            context: {
              transitionId: "transition-1",
              probeNonce: "nonce-1",
              serviceLabel: "ai.traycer.host.fallback",
            },
          }),
          spawn: (command, args, options) => {
            const spawned = originalSpawn(command, args, options);
            setImmediate(() => {
              status.end();
              child.emit("exit", 0, null);
            });
            return spawned;
          },
        },
      );

    await runUntilExit(invoke, recorded);
    expect(recorded.spawnCalls).toHaveLength(1);
    // stdout stays on the log fd; stderr is piped for the crash-tail tee;
    // probe status pipe remains index 3 (LAYER0_STATUS_FD).
    expect(recorded.spawnCalls[0]?.stdio).toEqual([
      "ignore",
      42,
      "pipe",
      "pipe",
    ]);

    // The status transport is authorised EXPLICITLY, never inferred. The
    // supervisor opened the pipe at stdio[3], so it must also name that
    // descriptor - and the two must agree, or the host writes its frame into
    // a descriptor nobody is reading (or, worse, one somebody else is).
    const args = recorded.spawnCalls[0]?.args ?? [];
    const flagAt = args.indexOf("--layer0-status-fd");
    expect(flagAt).toBeGreaterThanOrEqual(0);
    expect(args[flagAt + 1]).toBe("3");
    const stdio = recorded.spawnCalls[0]?.stdio;
    expect(Array.isArray(stdio) ? stdio[Number(args[flagAt + 1])] : null).toBe(
      "pipe",
    );
  });

  it("keeps a label-only start behind the incumbent guard without a live reclaim journal", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);

    await runHostStart(
      {
        environment: "production",
        cwd: null,
        serviceLabel: "ai.traycer.host.fallback",
      },
      {
        ...deps,
        readLiveProbeContextForServiceLabel: async () => ({
          kind: "unauthorised" as const,
          reason: "no-journal" as const,
        }),
        findIncumbentHost: async () => ({
          pid: 9001,
          version: "1.0.0",
          websocketUrl: "ws://127.0.0.1:9001/rpc",
        }),
      },
    );

    expect(recorded.exited).toBe(0);
    expect(recorded.spawnCalls).toHaveLength(0);
  });

  it("writes an attested terminal probe marker for a known target-resolution failure", async () => {
    const markerWrites: unknown[] = [];
    const { recorded, deps } = makeRunStubs(null, null);

    await runHostStart(
      {
        environment: "production",
        cwd: null,
        serviceLabel: "ai.traycer.host.fallback",
      },
      {
        ...deps,
        readLiveProbeContextForServiceLabel: async () => ({
          kind: "authorised" as const,
          context: {
            transitionId: "transition-1",
            probeNonce: "nonce-1",
            serviceLabel: "ai.traycer.host.fallback",
          },
        }),
        attestProbeSupervisor: async (serviceLabel, supervisorPid) => ({
          serviceLabel,
          supervisorPid,
          capturedAt: "2026-07-27T00:00:00.000Z",
        }),
        writeProbeMarker: async (_environment, marker) => {
          markerWrites.push(marker);
        },
      },
    );

    expect(recorded.exited).toBe(69);
    expect(markerWrites).toHaveLength(1);
    expect(markerWrites[0]).toMatchObject({
      transitionId: "transition-1",
      outcome: {
        kind: "terminal",
        reason: "target-resolution-E_HOST_NOT_INSTALLED",
      },
    });
  });

  it("turns an asynchronous child spawn error into one attested terminal marker", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const markerWrites: ProbeMarker[] = [];
    const status = new PassThrough();
    Object.assign(child, { stdio: [null, null, null, status] });
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }

    const invoke = () =>
      runHostStart(
        {
          environment: "production",
          cwd: null,
          serviceLabel: "ai.traycer.host.fallback",
        },
        {
          ...deps,
          readLiveProbeContextForServiceLabel: async () => ({
            kind: "authorised" as const,
            context: {
              transitionId: "transition-async-spawn-error",
              probeNonce: "nonce-1",
              serviceLabel: "ai.traycer.host.fallback",
            },
          }),
          attestProbeSupervisor: async (serviceLabel, supervisorPid) => ({
            serviceLabel,
            supervisorPid,
            capturedAt: "2026-07-27T00:00:00.000Z",
          }),
          writeProbeMarker: async (_environment, marker) => {
            markerWrites.push(marker);
          },
          spawn: (command, args, options) => {
            const spawned = originalSpawn(command, args, options);
            setImmediate(() => {
              status.end();
              child.emit("error", new Error("ENOENT async"));
              child.emit("exit", 66, null);
            });
            return spawned;
          },
        },
      );

    await runUntilExit(invoke, recorded);

    expect(recorded.exited).toBe(66);
    expect(recorded.markers.map((marker) => marker.phase)).toContain(
      "failed-to-spawn",
    );
    expect(markerWrites).toEqual([
      expect.objectContaining({
        transitionId: "transition-async-spawn-error",
        outcome: { kind: "terminal", reason: "host-spawn-failed" },
      }),
    ]);
  });
});

describe("runHostStart - installed-record launch path", () => {
  it("does not hand the app's mark to the host it starts", async () => {
    const { child, recorded, deps } = makeRunStubs(
      sampleRecord("/opt/traycer/host/install/traycer-host"),
      null,
    );
    vi.stubEnv("TRAYCER_HOST_UPDATE_INITIATOR", "desktop");
    try {
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            withChildExit(deps, child, 0, null),
          ),
        recorded,
      );
    } finally {
      vi.unstubAllEnvs();
    }
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(
      recorded.spawnCalls[0]?.env.TRAYCER_HOST_UPDATE_INITIATOR,
    ).toBeUndefined();
  });

  it("spawns record.executablePath directly with no shell wrapping and the environment env exported", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const previousUnsetValue = process.env.TRAYCER_TEST_UNSET;
    const previousStagingToken = process.env.TRAYCER_STAGING_RELEASE_TOKEN;
    const previousMallocLargeCache = process.env.MallocLargeCache;
    const previousMallocArenaMax = process.env.MALLOC_ARENA_MAX;
    process.env.TRAYCER_TEST_UNSET = "inherited";
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "parent-secret";
    delete process.env.MallocLargeCache;
    delete process.env.MALLOC_ARENA_MAX;

    const invoke = () =>
      runHostStart(
        { environment: "production", cwd: null },
        withChildExit(deps, child, 0, null),
      );

    // Exit is scheduled from inside spawn (after listeners attach) so the
    // pre-spawn awaits cannot race the terminal event away.
    try {
      await runUntilExit(invoke, recorded);
    } finally {
      if (previousUnsetValue === undefined) {
        delete process.env.TRAYCER_TEST_UNSET;
      } else {
        process.env.TRAYCER_TEST_UNSET = previousUnsetValue;
      }
      if (previousStagingToken === undefined) {
        delete process.env.TRAYCER_STAGING_RELEASE_TOKEN;
      } else {
        process.env.TRAYCER_STAGING_RELEASE_TOKEN = previousStagingToken;
      }
      if (previousMallocLargeCache === undefined) {
        delete process.env.MallocLargeCache;
      } else {
        process.env.MallocLargeCache = previousMallocLargeCache;
      }
      if (previousMallocArenaMax === undefined) {
        delete process.env.MALLOC_ARENA_MAX;
      } else {
        process.env.MALLOC_ARENA_MAX = previousMallocArenaMax;
      }
    }

    expect(recorded.spawnCalls).toHaveLength(1);
    const call = recorded.spawnCalls[0];
    expect(call?.command).toBe(exec);
    // The supervisor passes the slot dir as `--host-data-dir` (NOT an
    // `--environment` arg or env): path-only, so the host writes pid.json in
    // this environment's slot while its cloud target stays baked.
    expect(call?.args.slice(0, 2)).toEqual([
      "--host-data-dir",
      hostHomeDir("production"),
    ]);
    expect(call?.args[2]).toBe("--layer0-attempt-id");
    expect(call?.args[3]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    // The status pipe is opened on EVERY attempt now (the clean-exit branch
    // reads the child's Layer 0 verdict from it), and the flag IS the
    // authorisation to write into it - so the two must agree here too:
    // passing the flag without the pipe is what let the host sniff fd 3 by
    // type and inject frames into an unrelated Node IPC channel.
    expect(call?.args.slice(4, 6)).toEqual(["--layer0-status-fd", "3"]);
    expect(call?.stdio).toEqual([
      "ignore",
      expect.anything(),
      expect.anything(),
      "pipe",
    ]);
    expect(call?.env.TRAYCER_CHANNEL).toBeUndefined();
    expect(call?.env.TRAYCER_STAGING_RELEASE_TOKEN).toBeUndefined();
    expect(call?.env.EXTRA_FROM_OVERRIDE).toBe("1");
    expect(call?.env.TRAYCER_TEST_UNSET).toBeUndefined();
    expect(call?.env.TERM_PROGRAM).toBe("traycer");
    // Each platform's own allocator setting reaches the host it launches, and
    // the other platform's never does: a variable that allocator does not read
    // would travel to every child until the host dropped it.
    expect(call?.env.MallocLargeCache).toBe(
      process.platform === "darwin" ? "0" : undefined,
    );
    expect(call?.env.MALLOC_ARENA_MAX).toBe(
      process.platform === "linux" ? "2" : undefined,
    );
    expect(call?.windowsHide).toBe(process.platform === "win32");
    // Production launch must NOT route through a shell - the spawn
    // command must be the executable itself.
    expect(call?.command.endsWith("/sh")).toBe(false);
    expect(call?.command).not.toContain("zsh");

    const phases = recorded.markers.map((m) => m.phase);
    expect(phases[0]).toBe("starting");
    expect(phases[phases.length - 1]).toBe("exited");
    expect(recorded.markers[0]?.environment).toBe("production");
    expect(recorded.exited).toBe(0);
  });

  it("writes bootstrap markers under the dev environment and passes no environment arg", async () => {
    const exec = "/opt/traycer/host/dev/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const invoke = () =>
      runHostStart(
        { environment: "dev", cwd: null },
        withChildExit(deps, child, 0, null),
      );
    await runUntilExit(invoke, recorded);
    expect(recorded.markers.every((m) => m.environment === "dev")).toBe(true);
    expect(recorded.spawnCalls[0]?.args.slice(0, 2)).toEqual([
      "--host-data-dir",
      hostHomeDir("dev"),
    ]);
    expect(recorded.spawnCalls[0]?.args[2]).toBe("--layer0-attempt-id");
    expect(recorded.spawnCalls[0]?.env.TRAYCER_CHANNEL).toBeUndefined();
  });

  it("rotates the log for this environment before anything appends to the run", async () => {
    const exec = "/opt/traycer/host/dev/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const invoke = () =>
      runHostStart(
        { environment: "dev", cwd: null },
        withChildExit(deps, child, 0, null),
      );
    await runUntilExit(invoke, recorded);

    expect(recorded.rotations).toEqual(["dev"]);
    // Ordering is load-bearing, not incidental, so assert the actual SEQUENCE
    // rather than just that each step ran. The `starting` marker must land in
    // the POST-rotation file, and the stdio fd opened after it lives for the
    // child's whole lifetime - an fd follows the inode across a rename, so
    // rotating any later would divert the host's own stdout into the
    // rotated-away file and split one session across two inodes.
    // Prefix, not the whole trace: the child's own exit appends `marker:exited`
    // afterwards, which is not part of the start sequence under test.
    expect(recorded.sequence.slice(0, 4)).toEqual([
      "rotate",
      "marker:starting",
      "open-fd",
      "spawn",
    ]);
  });

  it("passes the dev-desktop run host root to the host when a slot is set", async () => {
    await withDevDesktopSlot("Worktree Slot", async () => {
      const exec = "/opt/traycer/host/dev/install/traycer-host";
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const invoke = () =>
        runHostStart(
          { environment: "dev", cwd: null },
          withChildExit(deps, child, 0, null),
        );
      await runUntilExit(invoke, recorded);
      expect(recorded.spawnCalls[0]?.args.slice(0, 2)).toEqual([
        "--host-data-dir",
        hostHomeDir("dev"),
      ]);
      expect(recorded.spawnCalls[0]?.args[2]).toBe("--layer0-attempt-id");
      expect(hostHomeDir("dev")).toMatch(
        /[\\/]\.traycer[\\/]host[\\/]dev-runs[\\/]worktree-slot$/,
      );
    });
  });

  it("dev wrapper-script executablePath spawns through the same code path", async () => {
    // The dev orchestrator stages a small POSIX wrapper at
    // `~/.traycer/host/dev/runtime/traycer-host` that internally
    // exec's `node <bundle>`. The supervisor sees only the wrapper
    // path - it does NOT branch on bundle / node-bin args anymore.
    const wrapper = "/Users/dev/.traycer/host/dev/runtime/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(wrapper), null);
    const invoke = () =>
      runHostStart(
        { environment: "dev", cwd: null },
        withChildExit(deps, child, 0, null),
      );
    await runUntilExit(invoke, recorded);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.spawnCalls[0]?.command).toBe(wrapper);
    expect(recorded.spawnCalls[0]?.args.slice(0, 2)).toEqual([
      "--host-data-dir",
      hostHomeDir("dev"),
    ]);
    expect(recorded.spawnCalls[0]?.args[2]).toBe("--layer0-attempt-id");
  });
});

describe("runHostStart - signal/exit propagation", () => {
  it("persists a terminal marker before synchronous exit when an async append would be abandoned", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    let exited = false;
    const terminalMarkers: string[] = [];
    const durabilityDeps: Partial<RunHostStartDeps> = {
      ...deps,
      writeMarker: async (environment, phase, fields) => {
        if (phase === "starting") {
          recorded.markers.push({
            environment,
            phase,
            fields: { ...fields } as Record<string, unknown>,
          });
          return;
        }
        // Models an async append that cannot commit after process.exit().
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        if (!exited) terminalMarkers.push(phase);
      },
      writeTerminalMarker: (_environment, phase) => {
        expect(exited).toBe(false);
        terminalMarkers.push(phase);
      },
      exit: (code) => {
        exited = true;
        recorded.exited = code;
        while (recorded.exitWaiters.length > 0) {
          const waiter = recorded.exitWaiters.shift();
          if (waiter !== undefined) waiter();
        }
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(durabilityDeps, child, 7, null),
        ),
      recorded,
    );

    expect(terminalMarkers).toEqual(["crashed"]);
  });

  it("translates a SIGTERM-killed child into exit code 128+15", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const invoke = () =>
      runHostStart(
        { environment: "production", cwd: null },
        withChildExit(deps, child, null, "SIGTERM"),
      );
    await runUntilExit(invoke, recorded);
    expect(recorded.exited).toBe(143);
    const killed = recorded.markers.find((m) => m.phase === "killed");
    expect(killed?.fields.signal).toBe("SIGTERM");
  });

  it.each(TERMINAL_WRITER_EXIT_CASES)(
    "preserves the original %s code when the synchronous terminal writer throws",
    async (
      _name,
      code: number | null,
      signal: NodeJS.Signals | null,
      expected,
    ) => {
      const exec = "/opt/traycer/host/install/traycer-host";
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const throwingWriter: Partial<RunHostStartDeps> = {
        ...deps,
        writeTerminalMarker: () => {
          throw new Error("disk full");
        },
      };

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            withChildExit(throwingWriter, child, code, signal),
          ),
        recorded,
      );

      expect(recorded.exited).toBe(expected);
    },
  );

  it("propagates a non-zero exit code as a `crashed` marker", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const invoke = () =>
      runHostStart(
        { environment: "production", cwd: null },
        withChildExit(deps, child, 7, null),
      );
    await runUntilExit(invoke, recorded);
    expect(recorded.exited).toBe(7);
    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed?.fields.exitCode).toBe(7);
  });

  it("enriches a crashed marker with exitMeaning, report, and stderrTail via injected deps", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const stderr = new PassThrough();
    Object.assign(child, { stderr });

    // Pre-existing names returned by prepare — must be passed through to the scan.
    recorded.prepareCrashReportsReturn = [
      "report.prev-child.json",
      "report.older.json",
    ];
    recorded.findCrashReportResult = {
      filename: "report.oom.json",
      summary: "event=Allocation failed trigger=FatalError",
      heapOutOfMemory: false,
      memory: {
        heapLimitBytes: 4831838208,
        heapUsedBytes: 4100000000,
        rssBytes: 4750000000,
        heapSpaceUsedBytes: NO_HEAP_SPACE_USED_BYTES,
      },
    };

    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const beforeSpawnMs = Date.now();
    const enrichedDeps: Partial<RunHostStartDeps> = {
      ...deps,
      spawn: (command, args, options) => {
        const spawned = originalSpawn(command, args, options);
        setImmediate(() => {
          stderr.write(
            Buffer.from(
              "FATAL ERROR: Reached heap limit\nAllocation failed - JavaScript heap out of memory\n",
            ),
          );
          stderr.end();
          // NTSTATUS fail-fast (Windows 0xC0000409) as a positive decimal.
          child.emit("exit", 3221226505, null);
        });
        return spawned;
      },
    };

    await runUntilExit(
      () =>
        runHostStart({ environment: "production", cwd: null }, enrichedDeps),
      recorded,
    );

    expect(recorded.exited).toBe(3221226505);
    // Crash-reports dir is prepared under the child cwd (host home for production).
    expect(recorded.preparedCrashReportDirs).toEqual([
      join(hostHomeDir("production"), "crash-reports"),
    ]);
    // Scan uses spawn time minus slack AND the pre-existing exclude set.
    expect(recorded.findCrashReportCalls).toHaveLength(1);
    const call = recorded.findCrashReportCalls[0]!;
    expect(call.dir).toBe(join(hostHomeDir("production"), "crash-reports"));
    expect(call.sinceMs).toBeGreaterThanOrEqual(
      beforeSpawnMs - CRASH_REPORT_SPAWN_SLACK_MS - 50,
    );
    expect(call.sinceMs).toBeLessThanOrEqual(
      Date.now() - CRASH_REPORT_SPAWN_SLACK_MS + 50,
    );
    expect([...call.excludeNames].sort()).toEqual([
      "report.older.json",
      "report.prev-child.json",
    ]);

    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(3221226505);
    expect(String(crashed?.fields.exitMeaning)).toContain("0xC0000409");
    expect(String(crashed?.fields.exitMeaning)).toContain(
      "STATUS_STACK_BUFFER_OVERRUN",
    );
    expect(crashed?.fields.report).toBe("report.oom.json");
    expect(String(crashed?.fields.stderrTail)).toContain("FATAL ERROR");
    expect(String(crashed?.fields.stderrTail)).toContain("\\n");

    // Fleet crash telemetry: exactly one report, carrying the decoded exit
    // status and the INSTALL RECORD's version (not a possibly-different
    // running host version, which only identity resolution would know).
    expect(recorded.crashReports).toHaveLength(1);
    const report = recorded.crashReports[0]!;
    expect(report.exitCode).toBe(3221226505);
    expect(report.signal).toBeNull();
    expect(report.exitMeaning).toContain("0xC0000409");
    expect(report.hasDiagnosticReport).toBe(true);
    // The report's memory numbers reach the telemetry the supervisor sends.
    expect(report.reportMemory).toEqual({
      heapLimitBytes: 4831838208,
      heapUsedBytes: 4100000000,
      rssBytes: 4750000000,
      heapSpaceUsedBytes: NO_HEAP_SPACE_USED_BYTES,
    });
    expect(report.hostVersion).toBe(sampleRecord(exec).version);
    expect(report.attemptId).toBe(crashed?.fields.attemptId);
    expect(report.uptimeMs).toBeGreaterThanOrEqual(0);
    expect(report.environment).toBe("production");
    // The two verdicts the event splits an exit status on: this child wrote
    // a fatal block to stderr and nobody asked for a stop.
    expect(report.stderrEmpty).toBe(false);
    expect(report.stopRequested).toBe(false);
    // The crashed child's pid, as spawned by the stub - the crash telemetry
    // uses it to decide whether the pid.json on disk was written by THIS
    // child before attributing its published version to the crash.
    expect(report.childPid).toBe(child.pid);
    // Sent AFTER the terminal marker, never before - the marker is
    // readiness authority and must not wait on telemetry.
    const markerIndex = recorded.sequence.indexOf("terminal-marker:crashed");
    const reportIndex = recorded.sequence.indexOf("report-host-crash");
    expect(markerIndex).toBeGreaterThanOrEqual(0);
    expect(reportIndex).toBeGreaterThan(markerIndex);
  });

  it("enriches a killed+SIGABRT marker, logs Host crash diagnostics, and leaves SIGTERM bare", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const sigabrtNum = osConstants.signals.SIGABRT;
    expect(typeof sigabrtNum).toBe("number");
    const expectedAbrtExit = 128 + (sigabrtNum as number);

    {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const stderr = new PassThrough();
      Object.assign(child, { stderr });
      recorded.prepareCrashReportsReturn = ["report.preexisting.json"];
      recorded.findCrashReportResult = {
        filename: "report.abrt.json",
        summary: "event=FatalError",
        heapOutOfMemory: false,
        memory: NO_REPORT_MEMORY,
      };
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              spawn: (command, args, options) => {
                const spawned = originalSpawn(command, args, options);
                setImmediate(() => {
                  stderr.write(Buffer.from("abort: OOM\n"));
                  stderr.end();
                  child.emit("exit", null, "SIGABRT");
                });
                return spawned;
              },
            },
          ),
        recorded,
      );
      // Platform-correct signal number (macOS/Linux SIGABRT → 134).
      expect(recorded.exited).toBe(expectedAbrtExit);
      const killed = recorded.markers.find((m) => m.phase === "killed");
      expect(killed?.fields.signal).toBe("SIGABRT");
      expect(String(killed?.fields.exitMeaning)).toContain("SIGABRT");
      expect(killed?.fields.report).toBe("report.abrt.json");
      expect(String(killed?.fields.stderrTail)).toContain("abort");
      expect(recorded.findCrashReportCalls).toHaveLength(1);
      expect([...recorded.findCrashReportCalls[0]!.excludeNames]).toEqual([
        "report.preexisting.json",
      ]);
      // Same support-log line as the nonzero-exit crash branch.
      const diag = recorded.loggerErrors.find(
        (e) => e.message === "Host crash diagnostics",
      );
      expect(diag).toBeDefined();
      expect(String(diag?.fields.exitMeaning)).toContain("SIGABRT");
      expect(diag?.fields.report).toBe("report.abrt.json");
      // A decodable fatal signal is reported to the fleet exactly like a
      // decodable nonzero exit: same call, signal-shaped telemetry.
      expect(recorded.crashReports).toHaveLength(1);
      const abrtReport = recorded.crashReports[0]!;
      expect(abrtReport.signal).toBe("SIGABRT");
      expect(abrtReport.exitCode).toBeNull();
      expect(abrtReport.exitMeaning).toContain("SIGABRT");
      // The signal path carries the same two verdicts as a nonzero exit: the
      // child wrote to stderr, and no stop was asked for.
      expect(abrtReport.stderrEmpty).toBe(false);
      expect(abrtReport.stopRequested).toBe(false);
    }

    {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            withChildExit(deps, child, null, "SIGTERM"),
          ),
        recorded,
      );
      const killed = recorded.markers.find((m) => m.phase === "killed");
      expect(killed?.fields.signal).toBe("SIGTERM");
      expect(killed?.fields.exitMeaning).toBeUndefined();
      expect(killed?.fields.report).toBeUndefined();
      expect(killed?.fields.stderrTail).toBeUndefined();
      // Forwarded shutdown signals must not scan for a crash report.
      expect(recorded.findCrashReportCalls).toHaveLength(0);
      expect(
        recorded.loggerErrors.some(
          (e) => e.message === "Host crash diagnostics",
        ),
      ).toBe(false);
      // A forwarded SIGTERM is not a crash - no fleet report either.
      expect(recorded.crashReports).toHaveLength(0);
    }
  });

  it("writes a crashed marker without report when findCrashReport never resolves", async () => {
    // Production races the scan against CRASH_REPORT_SCAN_TIMEOUT_MS (2s).
    // A hanging findCrashReport must not block the terminal marker.
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    recorded.findCrashReportHangs = true;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(deps, child, 7, null),
        ),
      recorded,
    );

    expect(recorded.exited).toBe(7);
    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(7);
    expect(crashed?.fields.report).toBeUndefined();
    // The report is built AFTER the 2 s scan bound expired, but its uptime
    // is spawn-to-exit: the diagnostic wait must not be booked as time the
    // child ran.
    expect(recorded.crashReports).toHaveLength(1);
    expect(recorded.crashReports[0]?.uptimeMs).toBeLessThan(
      CRASH_REPORT_SCAN_TIMEOUT_MS,
    );
  }, 10_000);

  it("writes the terminal marker and exits when findCrashReport rejects", async () => {
    // Injected findCrashReport must not skip marker + deps.exit (the race
    // has a .catch; without it a rejection leaves the supervisor alive).
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    recorded.findCrashReportRejects = true;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(deps, child, 7, null),
        ),
      recorded,
    );

    expect(recorded.exited).toBe(7);
    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(7);
    expect(crashed?.fields.report).toBeUndefined();
  });

  it("survives an error on the stderr stream and still writes the terminal marker", async () => {
    // Major: an unhandled Readable error on child.stderr used to kill the
    // supervisor before persistChildExit wrote the marker Desktop reads.
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const stderr = new PassThrough();
    Object.assign(child, { stderr });
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            spawn: (command, args, options) => {
              const spawned = originalSpawn(command, args, options);
              setImmediate(() => {
                stderr.write(Buffer.from("partial fatal text\n"));
                // Stream error instead of a clean end — must be swallowed.
                stderr.emit("error", new Error("EIO on host stderr"));
                child.emit("exit", 7, null);
              });
              return spawned;
            },
          },
        ),
      recorded,
    );

    expect(recorded.exited).toBe(7);
    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(7);
    // Bytes that arrived before the error are still worth recording.
    expect(String(crashed?.fields.stderrTail)).toContain("partial fatal text");
  });

  it("writes the marker within the stderr-end deadline when the stream never ends", async () => {
    // A grandchild holding the inherited stderr fd can delay close forever;
    // the wait is bounded so the supervisor cannot hang on exit.
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const stderr = new PassThrough();
    Object.assign(child, { stderr });
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }

    const started = Date.now();
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            spawn: (command, args, options) => {
              const spawned = originalSpawn(command, args, options);
              setImmediate(() => {
                stderr.write(Buffer.from("partial\n"));
                // Never end/close — only exit.
                child.emit("exit", 7, null);
              });
              return spawned;
            },
          },
        ),
      recorded,
    );
    const elapsed = Date.now() - started;

    expect(recorded.exited).toBe(7);
    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    // Bound: wait is STDERR_END_WAIT_TIMEOUT_MS, not forever.
    expect(elapsed).toBeLessThan(STDERR_END_WAIT_TIMEOUT_MS + 1_500);
    expect(elapsed).toBeGreaterThanOrEqual(STDERR_END_WAIT_TIMEOUT_MS - 200);
  }, 10_000);

  describe("crash event: which kind of fatal the stderr capture holds", () => {
    // Real headline shapes. Each is written as the chunks the pipe delivers.
    const kb = (text: string, bytes: number): string =>
      text.repeat(Math.ceil(bytes / text.length));
    const oomBlock =
      "<--- Last few GCs --->\n\n[4121:0x5a3c0b0]   482113 ms: Mark-Compact 4039.6 (4082.3) -> 4038.9 (4081.8) MB, pooled: 0 MB, 1203.40 / 0.00 ms  (average mu = 0.081, current mu = 0.012) allocation failure; scavenge might not succeed\n\n\n<--- JS stacktrace --->\n\nFATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory\n----- Native stack trace -----\n\n" +
      kb(" 1: 0x7ff6a4d1b2c3 node::SetCppgcFlags+4129\n", 6_000);
    const priorWarnings = kb(
      "(node:4121) MaxListenersExceededWarning: Possible EventEmitter memory leak detected.\n",
      3_000,
    );

    const cases: ReadonlyArray<{
      readonly name: string;
      readonly chunks: readonly string[];
      readonly expected: string;
    }> = [
      {
        name: "heap exhaustion (Reached heap limit)",
        chunks: [
          "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n----- Native stack trace -----\n",
        ],
        expected: "v8-heap-oom",
      },
      {
        name: "heap exhaustion whose block arrives after about 3 KB of earlier stderr",
        chunks: [priorWarnings, oomBlock],
        expected: "v8-heap-oom",
      },
      {
        name: "another V8 fatal",
        chunks: [
          "FATAL ERROR: v8::ToLocalChecked Empty MaybeLocal\n----- Native stack trace -----\n",
        ],
        expected: "v8-fatal",
      },
      {
        name: "process (not heap) out of memory",
        chunks: [
          "FATAL ERROR: Failed to reserve virtual memory for CodeRange Allocation failed - process out of memory\n",
        ],
        expected: "v8-fatal",
      },
      {
        name: "a V8 CHECK block, after earlier stderr",
        chunks: [
          priorWarnings,
          "\n\n#\n# Fatal error in , line 0\n# Check failed: !IsInstructionStart(pc).\n#\n#\n#\n#FailureMessage Object: 0000007AFDFFD3E0\n",
        ],
        expected: "check-failed",
      },
      {
        name: "a libuv assertion on Windows",
        chunks: [
          "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 76\n",
        ],
        expected: "assertion",
      },
      {
        name: "a glibc assertion",
        chunks: [
          "node: ../deps/uv/src/unix/core.c:1066: uv__io_poll: Assertion `loop->watchers[w->fd] == w' failed.\n",
        ],
        expected: "assertion",
      },
      {
        name: "a console.assert line (the bare phrase, no native location)",
        chunks: ["Assertion failed: config ok\nError: boom\n"],
        expected: "other",
      },
      { name: "no stderr at all", chunks: [], expected: "none" },
      {
        name: "output that matches nothing",
        chunks: ["Error: spawn EBUSY\n    at ChildProcess.spawn\n"],
        expected: "other",
      },
    ];

    it.each(cases)("tags $name as $expected", async ({ chunks, expected }) => {
      const exec = "/opt/traycer/host/install/traycer-host";
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const stderr = new PassThrough();
      Object.assign(child, { stderr });
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              spawn: (command, args, options) => {
                const spawned = originalSpawn(command, args, options);
                setImmediate(() => {
                  for (const chunk of chunks) {
                    stderr.write(Buffer.from(chunk));
                  }
                  stderr.end();
                  child.emit("exit", 3221226505, null);
                });
                return spawned;
              },
            },
          ),
        recorded,
      );
      expect(recorded.crashReports).toHaveLength(1);
      expect(recorded.crashReports[0]?.stderrFatal).toBe(expected);
    });

    it("carries the closed-set evidence of a Node uncaught-error exit", async () => {
      const exec = "/opt/traycer/host/install/traycer-host";
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const stderr = new PassThrough();
      Object.assign(child, { stderr });
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              stopIntentState: async () => "stale",
              spawn: (command, args, options) => {
                const spawned = originalSpawn(command, args, options);
                setImmediate(() => {
                  stderr.write(
                    Buffer.from(
                      "[host] layer0-acquired attempt=a fs-type=NTFS\n",
                    ),
                  );
                  stderr.write(
                    Buffer.from(
                      "node:internal/process/promises:394\n    triggerUncaughtException(err, true);\n    ^\n\nTypeError: boom\n    at run (file.js:1:1) {\n  code: 'ERR_INVALID_ARG_TYPE'\n}\n\nNode.js v24.20.0\n",
                    ),
                  );
                  stderr.end();
                  child.emit("exit", 1, null);
                });
                return spawned;
              },
            },
          ),
        recorded,
      );
      expect(recorded.crashReports).toHaveLength(1);
      const report = recorded.crashReports[0];
      expect(report?.stderrFatal).toBe("node-uncaught");
      expect(report?.hostLastLine).toBe("layer0-acquired");
      expect(report?.errorClass).toBe("TypeError");
      expect(report?.errorCode).toBe("ERR_INVALID_ARG_TYPE");
      expect(report?.stopIntentState).toBe("stale");
      expect(report?.stopRequested).toBe(false);
    });

    it("tags a SIGABRT death the same way", async () => {
      const exec = "/opt/traycer/host/install/traycer-host";
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const stderr = new PassThrough();
      Object.assign(child, { stderr });
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              spawn: (command, args, options) => {
                const spawned = originalSpawn(command, args, options);
                setImmediate(() => {
                  stderr.write(Buffer.from(oomBlock));
                  stderr.end();
                  child.emit("exit", null, "SIGABRT");
                });
                return spawned;
              },
            },
          ),
        recorded,
      );
      expect(recorded.crashReports).toHaveLength(1);
      expect(recorded.crashReports[0]?.signal).toBe("SIGABRT");
      expect(recorded.crashReports[0]?.stderrFatal).toBe("v8-heap-oom");
    });

    it("carries the same closed-set evidence on a fatal-signal death", async () => {
      const exec = "/opt/traycer/host/install/traycer-host";
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const stderr = new PassThrough();
      Object.assign(child, { stderr });
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              stopIntentState: async () => "stale",
              spawn: (command, args, options) => {
                const spawned = originalSpawn(command, args, options);
                setImmediate(() => {
                  stderr.write(
                    Buffer.from(
                      "[host] layer0-acquired attempt=a fs-type=NTFS\n",
                    ),
                  );
                  stderr.write(Buffer.from(oomBlock));
                  stderr.end();
                  child.emit("exit", null, "SIGABRT");
                });
                return spawned;
              },
            },
          ),
        recorded,
      );
      expect(recorded.crashReports).toHaveLength(1);
      const report = recorded.crashReports[0];
      expect(report?.signal).toBe("SIGABRT");
      expect(report?.stderrFatal).toBe("v8-heap-oom");
      expect(report?.hostLastLine).toBe("layer0-acquired");
      expect(report?.errorClass).toBe("none");
      expect(report?.errorCode).toBe("none");
      expect(report?.stopIntentState).toBe("stale");
    });

    it("tags nothing-recognised as incomplete when the stderr pipe errored before it ended", async () => {
      const exec = "/opt/traycer/host/install/traycer-host";
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const stderr = new PassThrough();
      Object.assign(child, { stderr });
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              spawn: (command, args, options) => {
                const spawned = originalSpawn(command, args, options);
                setImmediate(() => {
                  stderr.write(Buffer.from("partial\n"));
                  // EIO / EPIPE after an abnormal death: bytes may be lost.
                  stderr.emit("error", new Error("EIO on host stderr"));
                  child.emit("exit", 7, null);
                });
                return spawned;
              },
            },
          ),
        recorded,
      );
      expect(recorded.crashReports[0]?.stderrFatal).toBe("incomplete");
    });

    // The wait for the pipe to end is bounded, but classification runs later,
    // after the tee flush and the report scan, while the capture is still fed.
    // A pipe a grandchild held past the deadline and then released in that
    // window leaves a whole capture, so it must read as whole.
    it.each([
      {
        name: "a silent capture whose pipe ends during the scan is none",
        chunks: [] as string[],
        settle: "end" as const,
        expected: "none",
      },
      {
        name: "an unrecognised capture whose pipe ends during the scan is other",
        chunks: ["Error: spawn EBUSY\n"],
        settle: "end" as const,
        expected: "other",
      },
      {
        name: "a pipe that errors during the scan stays incomplete",
        chunks: ["partial\n"],
        settle: "error" as const,
        expected: "incomplete",
      },
    ])(
      "$name, after the end-of-stream wait timed out",
      async ({ chunks, settle, expected }) => {
        const exec = "/opt/traycer/host/install/traycer-host";
        const { child, recorded, deps } = makeRunStubs(
          sampleRecord(exec),
          null,
        );
        const stderr = new PassThrough();
        Object.assign(child, { stderr });
        const originalSpawn = deps.spawn;
        const originalScan = deps.findCrashReport;
        if (originalSpawn === undefined || originalScan === undefined) {
          throw new Error("test dependency missing");
        }
        await runUntilExit(
          () =>
            runHostStart(
              { environment: "production", cwd: null },
              {
                ...deps,
                spawn: (command, args, options) => {
                  const spawned = originalSpawn(command, args, options);
                  setImmediate(() => {
                    for (const chunk of chunks) {
                      stderr.write(Buffer.from(chunk));
                    }
                    // Not ended: the supervisor waits out the deadline.
                    child.emit("exit", 7, null);
                  });
                  return spawned;
                },
                findCrashReport: async (dir, sinceMs, excludeNames) => {
                  // The scan runs after the deadline and the flush.
                  if (settle === "end") {
                    stderr.end();
                  } else {
                    stderr.emit("error", new Error("EIO on host stderr"));
                  }
                  await new Promise<void>((resolve) => setImmediate(resolve));
                  return originalScan(dir, sinceMs, excludeNames);
                },
              },
            ),
          recorded,
        );
        expect(recorded.crashReports[0]?.stderrFatal).toBe(expected);
      },
      15_000,
    );

    it("tags nothing-recognised as incomplete when the stream had not ended at the deadline", async () => {
      const exec = "/opt/traycer/host/install/traycer-host";
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const stderr = new PassThrough();
      Object.assign(child, { stderr });
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              spawn: (command, args, options) => {
                const spawned = originalSpawn(command, args, options);
                setImmediate(() => {
                  stderr.write(Buffer.from("partial\n"));
                  // Never end: a grandchild holds the inherited descriptor.
                  child.emit("exit", 7, null);
                });
                return spawned;
              },
            },
          ),
        recorded,
      );
      expect(recorded.crashReports[0]?.stderrFatal).toBe("incomplete");
    }, 10_000);
  });

  it("holds the supervisor exit for a reportHostCrash that never resolves until the report bound, and no longer", async () => {
    // Two contracts. The supervisor's EXIT waits for a report still in flight,
    // because the report writes the throttle state the next supervisor starts
    // from, but never past HOST_CRASH_REPORT_TIMEOUT_MS (this test). A RELAUNCH
    // never waits for it (see "crash-report settling at exit"). Real timers.
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    recorded.reportHostCrashHangs = true;

    const startedAtMs = Date.now();
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(deps, child, 7, null),
        ),
      recorded,
    );
    const elapsedMs = Date.now() - startedAtMs;

    expect(recorded.exited).toBe(7);
    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(7);
    // Dispatched (after the marker) but never landed: the hang is real.
    expect(recorded.sequence.indexOf("report-host-crash")).toBeGreaterThan(
      recorded.sequence.indexOf("terminal-marker:crashed"),
    );
    expect(recorded.crashReports).toHaveLength(0);
    expect(elapsedMs).toBeGreaterThanOrEqual(
      HOST_CRASH_REPORT_TIMEOUT_MS - 200,
    );
    // No upper wall-clock bound: a wait that never ended would hit the test
    // timeout below, and a tight bound would only measure CI event-loop delay.
  }, 10_000);

  // The supervisor's EXIT waits, for at most HOST_CRASH_REPORT_TIMEOUT_MS, for a
  // crash report and the start-up throttle-state resume still in flight (the
  // state they write is what the next supervisor starts from). A RELAUNCH never
  // waits for either. The tests below hold a dependency on a gate the test
  // opens and fake only setTimeout/clearTimeout, so the bound is crossed by
  // advancing a fake clock and no assertion reads a wall clock.
  describe("crash-report settling at exit", () => {
    const exec = "/opt/traycer/host/install/traycer-host";

    // The report's own deadline is unref'd. Only the supervisor's exit
    // deadline keeps the process alive. Wait for that timer before releasing
    // the held work or advancing the clock, even if startup is still doing I/O.
    async function startUntilExitWait(
      deps: Partial<RunHostStartDeps>,
      release: () => void,
    ): Promise<{ run: Promise<void> }> {
      const armed = Promise.withResolvers<void>();
      const watchdog = setTimeout(() => {
        armed.reject(
          new Error("supervisor never armed its telemetry exit deadline"),
        );
      }, 5_000);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const arm = globalThis.setTimeout;
      const spy = vi
        .spyOn(globalThis, "setTimeout")
        .mockImplementation((...args) => {
          const timer = arm(...args);
          if (args[1] === HOST_CRASH_REPORT_TIMEOUT_MS) {
            queueMicrotask(() => {
              if (timer.hasRef()) armed.resolve();
            });
          }
          return timer;
        });
      const run = runHostStart(FOREGROUND_START, deps);
      onTestFinished(async () => {
        release();
        try {
          await run;
        } finally {
          spy.mockRestore();
          vi.useRealTimers();
          clearTimeout(watchdog);
        }
      });
      await Promise.race([
        armed.promise,
        run.then(() => {
          throw new Error("supervisor exited without waiting for telemetry");
        }),
      ]);
      return { run };
    }

    /** `deps` with `probe` called as the supervisor exits, before the exit. */
    function withExitProbe(
      deps: Partial<RunHostStartDeps>,
      probe: () => void,
    ): Partial<RunHostStartDeps> {
      const originalExit = deps.exit;
      if (originalExit === undefined) {
        throw new Error("test exit dependency missing");
      }
      return {
        ...deps,
        exit: (code) => {
          probe();
          return originalExit(code);
        },
      };
    }

    it("lets the last crash report land before the supervisor exits", async () => {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const reporting = Promise.withResolvers<void>();
      let reportStarted = false;
      let landed = false;
      let landedAtExit: boolean | null = null;
      const slowReporting: Partial<RunHostStartDeps> = {
        ...deps,
        reportHostCrash: async () => {
          reportStarted = true;
          await reporting.promise;
          landed = true;
        },
      };

      const { run } = await startUntilExitWait(
        withChildExit(
          withExitProbe(slowReporting, () => {
            landedAtExit = landed;
          }),
          child,
          7,
          null,
        ),
        reporting.resolve,
      );
      expect(reportStarted).toBe(true);
      // The bound has not passed, so the exit is still waiting.
      expect(recorded.exited).toBeNull();
      reporting.resolve();
      await run;

      expect(recorded.exited).toBe(7);
      expect(landedAtExit).toBe(true);
    }, 10_000);

    it("does not wait past the report bound for a crash report that is merely slow", async () => {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const reporting = Promise.withResolvers<void>();
      let reportStarted = false;
      let landed = false;
      let landedAtExit: boolean | null = null;
      const slowReporting: Partial<RunHostStartDeps> = {
        ...deps,
        reportHostCrash: async () => {
          reportStarted = true;
          await reporting.promise;
          landed = true;
        },
      };

      const { run } = await startUntilExitWait(
        withChildExit(
          withExitProbe(slowReporting, () => {
            landedAtExit = landed;
          }),
          child,
          7,
          null,
        ),
        reporting.resolve,
      );
      expect(reportStarted).toBe(true);
      await vi.advanceTimersByTimeAsync(HOST_CRASH_REPORT_TIMEOUT_MS - 1);
      expect(recorded.exited).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await run;

      expect(recorded.exited).toBe(7);
      expect(landedAtExit).toBe(false);
    }, 10_000);

    it("never holds a relaunch on a crash report that never resolves", async () => {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const reporting = Promise.withResolvers<void>();
      let reportStarted = false;
      const scripted = withScriptedAttempts(
        {
          ...deps,
          reportHostCrash: async () => {
            reportStarted = true;
            await reporting.promise;
          },
        },
        [
          { code: 9, signal: null },
          { code: 0, signal: null },
        ],
      );
      // The supervisor must reach its final exit wait with the report
      // still pending and without advancing the clock for the relaunch.
      const { run } = await startUntilExitWait(
        { ...scripted.deps, maxRelaunches: 1 },
        reporting.resolve,
      );
      expect(scripted.children).toHaveLength(2);
      expect(reportStarted).toBe(true);
      reporting.resolve();
      await vi.advanceTimersByTimeAsync(HOST_CRASH_REPORT_TIMEOUT_MS);
      await run;
      expect(recorded.exited).toBe(0);
    }, 10_000);

    it("lets a throttle-state resume still in flight finish before a supervisor exit", async () => {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const resuming = Promise.withResolvers<void>();
      let resumeStarted = false;
      let resumed = false;
      let resumedAtExit: boolean | null = null;
      const slowResume: Partial<RunHostStartDeps> = {
        ...deps,
        resumeCrashReports: async () => {
          resumeStarted = true;
          await resuming.promise;
          resumed = true;
        },
      };

      const { run } = await startUntilExitWait(
        withChildExit(
          withExitProbe(slowResume, () => {
            resumedAtExit = resumed;
          }),
          child,
          7,
          null,
        ),
        resuming.resolve,
      );
      expect(resumeStarted).toBe(true);
      expect(recorded.exited).toBeNull();
      resuming.resolve();
      await run;

      expect(resumedAtExit).toBe(true);
    }, 10_000);

    it("lets a throttle-state resume still in flight finish before the exit that declines for a live incumbent", async () => {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const resuming = Promise.withResolvers<void>();
      let resumeStarted = false;
      let resumed = false;
      let resumedAtExit: boolean | null = null;
      const guarded: Partial<RunHostStartDeps> = {
        ...deps,
        findIncumbentHost: async () => ({
          pid: 40769,
          version: "1.1.8",
          websocketUrl: "ws://127.0.0.1:58036/rpc",
        }),
        resumeCrashReports: async () => {
          resumeStarted = true;
          await resuming.promise;
          resumed = true;
        },
      };

      const { run } = await startUntilExitWait(
        withExitProbe(guarded, () => {
          resumedAtExit = resumed;
        }),
        resuming.resolve,
      );
      expect(resumeStarted).toBe(true);
      expect(recorded.exited).toBeNull();
      resuming.resolve();
      await run;

      expect(recorded.exited).toBe(0);
      expect(resumedAtExit).toBe(true);
    }, 10_000);

    it("stops waiting for a throttle-state resume that never resolves at the report bound", async () => {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      let resumeStarted = false;
      const resuming = Promise.withResolvers<void>();
      const stuck: Partial<RunHostStartDeps> = {
        ...deps,
        findIncumbentHost: async () => ({
          pid: 40769,
          version: "1.1.8",
          websocketUrl: "ws://127.0.0.1:58036/rpc",
        }),
        resumeCrashReports: async () => {
          resumeStarted = true;
          return resuming.promise;
        },
      };

      const { run } = await startUntilExitWait(stuck, resuming.resolve);
      expect(resumeStarted).toBe(true);
      await vi.advanceTimersByTimeAsync(HOST_CRASH_REPORT_TIMEOUT_MS - 1);
      expect(recorded.exited).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await run;

      expect(recorded.exited).toBe(0);
    }, 10_000);
  });

  it("spawn() throw is translated into HOST_SPAWN_FAILED + exit 66", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const failingSpawn: Partial<RunHostStartDeps> = {
      ...deps,
      spawn: () => {
        throw new Error("ENOENT exec missing");
      },
    };
    const invoke = () =>
      runHostStart({ environment: "production", cwd: null }, failingSpawn);
    await runUntilExit(invoke, recorded);
    expect(recorded.exited).toBe(66);
    expect(recorded.errors.join("\n")).toContain(
      CLI_ERROR_CODES.HOST_SPAWN_FAILED,
    );
  });
});

// --------------------------------- The Windows requested-kill arm
//
// On Windows, `$process.Kill()` is `TerminateProcess(-1)`, leaving the child
// with exit code 4294967295 (0xffffffff) and NO signal - indistinguishable,
// by exit shape alone, from a genuine crash. `persistChildExit` only records
// `killed` (no crash marker, no telemetry, no diagnostics logging) for that
// exact code, on `platform === "win32"`, and only when a stop was actually
// requested (the `shuttingDown` latch, or a stop intent `hasStopIntent`
// reads). Every other combination - a different code, a different platform,
// or no stop requested at all - stays on the ordinary crash path. These
// tests pin both halves: the arm firing when every condition holds, and each
// condition's absence falling back to the unchanged crash behaviour.

function withLifecyclePlatform(
  base: Partial<RunHostStartDeps>,
  platform: NodeJS.Platform,
): Partial<RunHostStartDeps> {
  const baseLifecycle = base.lifecycle;
  if (baseLifecycle === undefined) {
    throw new Error("test lifecycle dependency missing");
  }
  return {
    ...base,
    lifecycle: {
      ...baseLifecycle,
      teardown: { ...baseLifecycle.teardown, platform },
    },
  };
}

describe("runHostStart - a host that forced its shutdown", () => {
  // Verbatim what traycer-internal's `host-shutdown.ts` writes.
  const forcedLine =
    "host-shutdown-forced reason=watchdog pending=host close (30000ms), before-terminals phase (30000ms), notification room comm-graph-sync-worker (12044ms)";

  async function runChildExit(
    chunks: readonly string[],
    code: number,
  ): Promise<Recorded> {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const stderr = new PassThrough();
    Object.assign(child, { stderr });
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            spawn: (command, args, options) => {
              const spawned = originalSpawn(command, args, options);
              setImmediate(() => {
                for (const chunk of chunks) {
                  stderr.write(Buffer.from(chunk));
                }
                stderr.end();
                child.emit("exit", code, null);
              });
              return spawned;
            },
          },
        ),
      recorded,
    );
    return recorded;
  }

  function terminalMarkers(recorded: Recorded): readonly unknown[] {
    return recorded.markers.filter((marker) => marker.phase !== "starting");
  }

  it("records exit 0 with the line as killed, naming it, and stands down with no crash", async () => {
    const recorded = await runChildExit(
      ["(node:1) some warning\n", `${forcedLine}\n`],
      0,
    );

    expect(terminalMarkers(recorded)).toEqual([
      expect.objectContaining({
        phase: "killed",
        fields: expect.objectContaining({ exitCode: 0, error: forcedLine }),
      }),
    ]);
    expect(recorded.crashReports).toEqual([]);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("reads the line split across stderr chunks and behind a long stderr", async () => {
    const recorded = await runChildExit(
      [
        "(node:1) noise\n".repeat(600),
        forcedLine.slice(0, 40),
        `${forcedLine.slice(40)}\n`,
      ],
      0,
    );

    expect(terminalMarkers(recorded)).toEqual([
      expect.objectContaining({
        phase: "killed",
        fields: expect.objectContaining({ error: forcedLine }),
      }),
    ]);
  });

  it("names a forced restart at WARN and relaunches as any exit 87 does", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const stderr = new PassThrough();
    Object.assign(child, { stderr });
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let exits = 0;
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            spawn: (command, args, options) => {
              const spawned = originalSpawn(command, args, options);
              exits += 1;
              if (exits === 1) {
                setImmediate(() => {
                  stderr.write(Buffer.from(`${forcedLine}\n`));
                  stderr.end();
                  child.emit("exit", RESTART_EXIT_CODE, null);
                });
              } else {
                setImmediate(() => {
                  child.emit("exit", 0, null);
                });
              }
              return spawned;
            },
          },
        ),
      recorded,
    );

    expect(recorded.loggerWarns).toContainEqual(
      expect.objectContaining({
        message: "Host child did not finish its shutdown",
        fields: expect.objectContaining({ forcedShutdown: forcedLine }),
      }),
    );
    expect(recorded.crashReports).toEqual([]);
    expect(recorded.spawnCalls).toHaveLength(2);
  });

  it("keeps a clean exit clean, phrase in the middle of a line included", async () => {
    const recorded = await runChildExit([`warning: saw ${forcedLine}\n`], 0);

    expect(terminalMarkers(recorded)).toEqual([
      expect.objectContaining({ phase: "exited" }),
    ]);
  });
});

describe("runHostStart - Windows requested-kill arm", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  const WIN32_KILL_EXIT_CODE = 0xffffffff;

  it("records a killed marker with no crash evidence when a forwarded signal latches the stop", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const child = makeStubChild();
    // The host receives Ctrl-C on the same console. Simulate its own exit.
    let killCalled = false;
    child.kill = () => {
      killCalled = true;
      return true;
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...win32Deps,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                // `ownedChild` is assigned once spawn() returns, so by now
                // the handler has a child to latch the stop against.
                process.emit("SIGTERM");
                // The console event reaches the host directly; the
                // supervisor never calls `child.kill` for it, so the ending
                // is driven here rather than by a forwarded kill.
                child.emit("exit", WIN32_KILL_EXIT_CODE, null);
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    // The evidence this test is named for is the SIGNAL latch, never a
    // supervisor-forwarded kill - win32 leaves the stop to the child now.
    expect(killCalled).toBe(false);
    const killed = recorded.markers.find((m) => m.phase === "killed");
    expect(killed).toBeDefined();
    expect(killed?.fields.exitCode).toBe(WIN32_KILL_EXIT_CODE);
    expect(killed?.fields.signal).toBeUndefined();
    expect(recorded.markers.some((m) => m.phase === "crashed")).toBe(false);
    expect(recorded.crashReports).toHaveLength(0);
    expect(
      recorded.loggerErrors.some((e) => e.message === "Host crash diagnostics"),
    ).toBe(false);
    expect(
      recorded.loggerErrors.some(
        (e) => e.message === "Host child exited with non-zero status",
      ),
    ).toBe(false);
    const info = recorded.loggerInfos.find(
      (e) => e.message === "Host child ended by a requested stop",
    );
    expect(info).toBeDefined();
    expect(info?.fields.exitCode).toBe(WIN32_KILL_EXIT_CODE);
    expect(info?.fields.environment).toBe("production");
  });

  it("records the same outcome when the stop evidence is a stop INTENT rather than the latch", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const child = makeStubChild();
    let stopIntentPresent = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...win32Deps,
            // `false` until the child is about to end - every earlier read
            // (the pre-spawn guard, the admission-window check, the
            // post-spawn raced-stop probe) sees `null` and finds nothing, so
            // `shuttingDown` is never latched here. Only `stopRequested`'s
            // own read, and `decideRelaunch`'s later one, see the intent.
            hasStopIntent: async () => (stopIntentPresent ? "stop" : null),
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                stopIntentPresent = true;
                child.emit("exit", WIN32_KILL_EXIT_CODE, null);
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    const killed = recorded.markers.find((m) => m.phase === "killed");
    expect(killed).toBeDefined();
    expect(killed?.fields.exitCode).toBe(WIN32_KILL_EXIT_CODE);
    expect(killed?.fields.signal).toBeUndefined();
    expect(recorded.markers.some((m) => m.phase === "crashed")).toBe(false);
    expect(recorded.crashReports).toHaveLength(0);
    expect(
      recorded.loggerErrors.some((e) => e.message === "Host crash diagnostics"),
    ).toBe(false);
    expect(
      recorded.loggerErrors.some(
        (e) => e.message === "Host child exited with non-zero status",
      ),
    ).toBe(false);
    const info = recorded.loggerInfos.find(
      (e) => e.message === "Host child ended by a requested stop",
    );
    expect(info).toBeDefined();
    // Not relaunched: `decideRelaunch` reads the same still-present intent
    // and refuses with the plain "stop" mapping (exit 0), never the child's
    // raw 4294967295.
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("crash control (a): win32 with no stop requested still crashes on 4294967295", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(win32Deps, child, WIN32_KILL_EXIT_CODE, null),
        ),
      recorded,
    );

    expect(recorded.exited).toBe(WIN32_KILL_EXIT_CODE);
    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(WIN32_KILL_EXIT_CODE);
    expect(recorded.crashReports).toHaveLength(1);
    expect(recorded.crashReports[0]?.exitCode).toBe(WIN32_KILL_EXIT_CODE);
    expect(
      recorded.loggerErrors.some(
        (e) => e.message === "Host child exited with non-zero status",
      ),
    ).toBe(true);
    expect(
      recorded.loggerErrors.some((e) => e.message === "Host crash diagnostics"),
    ).toBe(true);
  });

  it("crash control (b): win32 with a stop requested still crashes on a different code", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const accessViolation = 0xc0000005;
    let stopIntentPresent = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...win32Deps,
            hasStopIntent: async () => (stopIntentPresent ? "stop" : null),
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                stopIntentPresent = true;
                child.emit("exit", accessViolation, null);
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(accessViolation);
    expect(recorded.markers.some((m) => m.phase === "killed")).toBe(false);
    expect(recorded.crashReports).toHaveLength(1);
    expect(recorded.crashReports[0]?.exitCode).toBe(accessViolation);
    // Reported as a crash AND carrying that a stop was asked for and that the
    // child said nothing: the two facts that tell this from an unprompted one.
    expect(recorded.crashReports[0]?.stopRequested).toBe(true);
    expect(recorded.crashReports[0]?.stderrEmpty).toBe(true);
    expect(
      recorded.loggerErrors.some(
        (e) => e.message === "Host child exited with non-zero status",
      ),
    ).toBe(true);
    expect(
      recorded.loggerErrors.some((e) => e.message === "Host crash diagnostics"),
    ).toBe(true);
  });

  it("crash control (c): a non-Windows platform still crashes on 4294967295 even when stop was requested", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    // Explicit, though it is the harness default: this control's whole point
    // is the PLATFORM half of the guard.
    const linuxDeps = withLifecyclePlatform(deps, "linux");
    const originalSpawn = linuxDeps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let stopIntentPresent = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...linuxDeps,
            hasStopIntent: async () => (stopIntentPresent ? "stop" : null),
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                stopIntentPresent = true;
                child.emit("exit", WIN32_KILL_EXIT_CODE, null);
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(WIN32_KILL_EXIT_CODE);
    expect(recorded.markers.some((m) => m.phase === "killed")).toBe(false);
    expect(recorded.crashReports).toHaveLength(1);
    expect(
      recorded.loggerErrors.some(
        (e) => e.message === "Host child exited with non-zero status",
      ),
    ).toBe(true);
    expect(
      recorded.loggerErrors.some((e) => e.message === "Host crash diagnostics"),
    ).toBe(true);
  });

  it("never consumes the stop intent it reads: the file is unchanged and decideRelaunch still sees it", async () => {
    const slot = `owin1-nonconsuming-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await withDevDesktopSlot(slot, async () => {
      const devHome = hostHomeDir("dev");
      // The tree the `finally` removes must be this row's own slot under the
      // redirected HOME - never a real dev-runs root.
      expect(devHome.startsWith(osHome.current)).toBe(true);
      expect(devHome).toMatch(/dev-runs[\\/]owin1-/);
      try {
        const { child, recorded, deps } = makeRunStubs(
          sampleRecord(exec),
          null,
        );
        const win32Deps = withLifecyclePlatform(deps, "win32");
        const realStopIntentDeps: Partial<RunHostStartDeps> = {
          ...win32Deps,
          // The REAL implementations, not the harness's file-avoiding stubs:
          // this test's whole point is whether `persistChildExit`'s caller
          // leaves the on-disk record untouched.
          readStopIntentIdentity,
          hasStopIntent: actionableStopIntentReason,
        };
        const originalSpawn = realStopIntentDeps.spawn;
        if (originalSpawn === undefined) {
          throw new Error("test spawn dependency missing");
        }
        let bytesAtWrite: Buffer | undefined;

        await runUntilExit(
          () =>
            runHostStart(
              { environment: "dev", cwd: null },
              {
                ...realStopIntentDeps,
                spawn: (command, args, options) => {
                  originalSpawn(command, args, options);
                  setImmediate(() => {
                    // No record exists when this supervisor "starts" (see
                    // `servedStopIntentAtStartup` above), so this is a stop
                    // that races the running child - written only now, well
                    // after every pre-spawn check already read nothing.
                    void writeStopIntent("dev", "stop").then(() => {
                      bytesAtWrite = readFileSync(hostStopIntentPath("dev"));
                      child.emit("exit", WIN32_KILL_EXIT_CODE, null);
                    });
                  });
                  return asChildProcess(child);
                },
              },
            ),
          recorded,
        );

        const killed = recorded.markers.find((m) => m.phase === "killed");
        expect(killed).toBeDefined();
        expect(killed?.fields.exitCode).toBe(WIN32_KILL_EXIT_CODE);
        expect(recorded.crashReports).toHaveLength(0);

        if (bytesAtWrite === undefined) {
          throw new Error("test did not capture the intent file's bytes");
        }
        const bytesAfterRun = readFileSync(hostStopIntentPath("dev"));
        expect(bytesAfterRun.equals(bytesAtWrite)).toBe(true);

        // `decideRelaunch` reads the SAME still-present record: no relaunch,
        // and the supervisor exits with the "stop" mapping (0), never the
        // child's raw 4294967295.
        expect(recorded.spawnCalls).toHaveLength(1);
        expect(recorded.exited).toBe(0);
      } finally {
        rmSync(devHome, { recursive: true, force: true });
      }
    });
  });
});

// --------------------------------- Windows session-end exits
//
// A relaunch attempted while the window station is closing fails at DLL
// initialisation with STATUS_DLL_INIT_FAILED_LOGOFF (0xC000026B), which is a
// session ending by its own name. The crash marker and the diagnostics line
// stay (support still reads them), but the fleet crash count must not carry
// it. 0xC0000142 and DBG_TERMINATE_PROCESS (0x40010004) are NOT skipped: the
// latter is most often the user's session ending but any caller of
// TerminateProcess can produce it, so it is reported (as a warning, see
// crash-telemetry) rather than dropped. Controls pin that every other code,
// and the same code on another platform, is still reported.

describe("runHostStart - Windows session-end exits", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  const DBG_TERMINATE_PROCESS = 0x40010004;
  const DLL_INIT_FAILED_LOGOFF = 0xc000026b;

  it("writes the crash marker but reports no crash telemetry for STATUS_DLL_INIT_FAILED_LOGOFF on win32", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(win32Deps, child, DLL_INIT_FAILED_LOGOFF, null),
        ),
      recorded,
    );

    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(crashed).toBeDefined();
    expect(crashed?.fields.exitCode).toBe(DLL_INIT_FAILED_LOGOFF);
    expect(
      recorded.loggerErrors.some((e) => e.message === "Host crash diagnostics"),
    ).toBe(true);
    expect(recorded.crashReports).toHaveLength(0);
  });

  it("resumes the crash-report throttle state once as the supervisor starts, before any crash", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(deps, child, 3, null),
        ),
      recorded,
    );

    expect(recorded.resumedCrashReports).toEqual(["production"]);
  });

  it("control: DBG_TERMINATE_PROCESS on win32 still produces a crash report", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(win32Deps, child, DBG_TERMINATE_PROCESS, null),
        ),
      recorded,
    );

    expect(recorded.crashReports).toHaveLength(1);
    expect(recorded.crashReports[0]?.exitCode).toBe(DBG_TERMINATE_PROCESS);
  });

  it("control: the same code on a non-Windows platform is still reported", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const linuxDeps = withLifecyclePlatform(deps, "linux");

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(linuxDeps, child, DBG_TERMINATE_PROCESS, null),
        ),
      recorded,
    );

    expect(recorded.crashReports).toHaveLength(1);
    expect(recorded.crashReports[0]?.exitCode).toBe(DBG_TERMINATE_PROCESS);
  });

  it("control: a win32 native crash code is still reported", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const accessViolation = 0xc0000005;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(win32Deps, child, accessViolation, null),
        ),
      recorded,
    );

    expect(recorded.crashReports).toHaveLength(1);
    expect(recorded.crashReports[0]?.exitCode).toBe(accessViolation);
  });
});

/**
 * The harness for the console-stop describe block below: win32 platform, a
 * captured `escalateAfter` standing in for the real ~35s
 * `RACED_STOP_KILL_GRACE_MS` timer, and counting fakes for the four
 * actuators `forceConsoleStoppedChild` drives once that escalation fires -
 * `killHostTree`, `readPidMetadata`, `verifyPublishedInstance` and
 * `removePidMetadataIfUnchanged`. Mirrors `makeLifecycleRig` further below,
 * scoped to this one code path.
 *
 * `child.kill` is wired once here too, for every test in the block: it is
 * the ONE handle `OwnedHostChild.signal("SIGKILL")` (the
 * `killHostTree`-rejected fallback) reaches the stub through. Win32's
 * shutdown handler itself never calls it - a test that observes a call here
 * has exercised the fallback, never the ordinary forward.
 */
interface ConsoleStopRig {
  deps: Partial<RunHostStartDeps>;
  readonly escalateCalls: number[];
  escalateRun: (() => void) | null;
  cancelCount: number;
  readonly killCalls: NodeJS.Signals[];
  readonly killHostTreeCalls: Array<{
    environment: Environment;
    pid: number;
    verify: () => Promise<void>;
  }>;
  killHostTreeRejects: boolean;
  readonly readPidMetadataCalls: Environment[];
  pidRecord: HostPidMetadata | null;
  readonly verifyPublishedInstanceCalls: Array<{
    pid: number;
    identity: ProcessStartIdentity | null;
  }>;
  verifyVerdict: PublishedProcessIdentityVerdict;
  readonly removePidMetadataCalls: Array<
    Pick<HostPidMetadata, "pid" | "processStartIdentity">
  >;
  removeResult: boolean;
  /**
   * Token log across the four actuators plus `deps.exit`, in call order -
   * Proof that the exit happens only after the record is settled.
   */
  readonly order: string[];
}

function makeConsoleStopRig(
  base: Partial<RunHostStartDeps>,
  child: StubChild,
): ConsoleStopRig {
  const baseLifecycle = base.lifecycle;
  if (baseLifecycle === undefined) {
    throw new Error("test lifecycle dependency missing");
  }
  const baseExit = base.exit;
  if (baseExit === undefined) {
    throw new Error("test exit dependency missing");
  }
  const rig: ConsoleStopRig = {
    deps: base,
    escalateCalls: [],
    escalateRun: null,
    cancelCount: 0,
    killCalls: [],
    killHostTreeCalls: [],
    killHostTreeRejects: false,
    readPidMetadataCalls: [],
    pidRecord: null,
    verifyPublishedInstanceCalls: [],
    verifyVerdict: "dead",
    removePidMetadataCalls: [],
    removeResult: true,
    order: [],
  };
  // The `killHostTree`-rejected fallback (`OwnedHostChild.signal`) is the
  // only path to this: SIGKILL always ends the stub, matching what a real
  // handle-bound kill does to a process that ignored the tree kill.
  child.kill = (signal) => {
    rig.killCalls.push(signal);
    if (signal === "SIGKILL") {
      setImmediate(() => {
        child.emit("exit", 0, null);
      });
    }
    return true;
  };
  rig.deps = {
    ...base,
    escalateAfter: (ms, run) => {
      rig.escalateCalls.push(ms);
      rig.escalateRun = run;
      return () => {
        rig.cancelCount += 1;
      };
    },
    exit: (code) => {
      rig.order.push("exit");
      baseExit(code);
    },
    lifecycle: {
      ...baseLifecycle,
      teardown: {
        ...baseLifecycle.teardown,
        platform: "win32",
        killHostTree: async (environment, rootPid, verify) => {
          rig.killHostTreeCalls.push({ environment, pid: rootPid, verify });
          rig.order.push("killHostTree");
          if (rig.killHostTreeRejects) {
            throw new Error("injected killHostTree failure");
          }
          // The verified tree kill succeeding IS the host ending; the real
          // actuator only resolves once the tree is proved down.
          setImmediate(() => {
            child.emit("exit", 0, null);
          });
        },
        readPidMetadata: async (environment) => {
          rig.readPidMetadataCalls.push(environment);
          rig.order.push("readPidMetadata");
          return rig.pidRecord;
        },
        verifyPublishedInstance: async (pid, identity) => {
          rig.verifyPublishedInstanceCalls.push({ pid, identity });
          rig.order.push("verifyPublishedInstance");
          return rig.verifyVerdict;
        },
        removePidMetadataIfUnchanged: async (_environment, instance) => {
          rig.removePidMetadataCalls.push(instance);
          rig.order.push("removePidMetadataIfUnchanged");
          return rig.removeResult;
        },
      },
    },
  };
  return rig;
}

// On Windows `child.kill` uses `TerminateProcess`, skipping host teardown
// and leaving orphaned ConPTY conhosts and stale `pid.json`. Let the console
// event reach the host directly. If the child outlives the grace period
// (`RACED_STOP_KILL_GRACE_MS`), try one verified tree kill and fall back
// to handle-bound SIGKILL if that throws.
// After child exit, remove only unchanged metadata for the matching pid
// whose recorded identity no longer verifies as current.
describe("runHostStart - a Windows console stop is left to the host, then forced", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  // `makeStubChild()` fixes the stub's pid at 4242 - used as a literal so
  // every test below can name "the child's own pid" without threading
  // `child.pid` (typed `number | undefined`) through each assertion.
  const CHILD_PID = 4242;

  it("win32 SIGINT while the child runs only arms the escalation; a clean exit needs no force", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const rig = makeConsoleStopRig(win32Deps, child);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...rig.deps,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                // `ownedChild` is assigned once spawn() returns, so by now
                // `leaveConsoleStopToChild` has a child to arm against.
                process.emit("SIGINT");
                expect(rig.killCalls).toEqual([]);
                expect(rig.killHostTreeCalls).toEqual([]);
                expect(rig.escalateCalls).toEqual([RACED_STOP_KILL_GRACE_MS]);
                // The console event reached the host directly and it ended
                // on its own - a graceful host exit, well inside the grace.
                child.emit("exit", 0, null);
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(recorded.exited).toBe(0);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(rig.cancelCount).toBe(1);
    expect(rig.removePidMetadataCalls).toEqual([]);
  });

  it("win32 SIGINT, the child outlives the grace, and the verified tree kill purges its own dead record", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const rig = makeConsoleStopRig(win32Deps, child);
    rig.pidRecord = hostPidRecord(CHILD_PID);
    rig.verifyVerdict = "dead";

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...rig.deps,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                process.emit("SIGINT");
                // The child does not exit on its own; only invoking the
                // captured escalation below ends it.
                const run = rig.escalateRun;
                if (run === null) {
                  throw new Error("escalateAfter was never called");
                }
                run();
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(rig.killHostTreeCalls).toEqual([
      {
        environment: "production",
        pid: CHILD_PID,
        verify: expect.any(Function),
      },
    ]);
    expect(rig.readPidMetadataCalls).toEqual(["production"]);
    expect(rig.verifyPublishedInstanceCalls).toEqual([
      { pid: CHILD_PID, identity: "child-ident" },
    ]);
    expect(rig.removePidMetadataCalls).toEqual([hostPidRecord(CHILD_PID)]);
    // The order proves the exit waits on the settled record, not the other
    // way around: `exitSupervisor` awaits the in-flight force before it
    // calls `deps.exit`.
    expect(rig.order).toEqual([
      "killHostTree",
      "readPidMetadata",
      "verifyPublishedInstance",
      "removePidMetadataIfUnchanged",
      "exit",
    ]);
    expect(recorded.exited).toBe(0);
    expect(recorded.spawnCalls).toHaveLength(1);
  });

  // `exitSupervisor` awaits an in-flight console-stop force
  // (`consoleStopForce`, host-start.ts:1419) before it calls `deps.exit`.
  // Gates `removePidMetadataIfUnchanged` on a deferred so the wait is
  // proved by blocking, not just by call order.
  it("exitSupervisor waits for an in-flight console-stop force to settle the record before exiting", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const rig = makeConsoleStopRig(win32Deps, child);
    rig.pidRecord = hostPidRecord(CHILD_PID);
    rig.verifyVerdict = "dead";

    // A holder, not a `let`: TypeScript does not see the executor's
    // assignment and would narrow a `let` to `null` at the release below.
    const purge: { release: (() => void) | null } = { release: null };
    const purgeGate = new Promise<void>((resolve) => {
      purge.release = resolve;
    });
    const baseLifecycle = rig.deps.lifecycle;
    const baseTeardown = baseLifecycle?.teardown;
    if (baseLifecycle === undefined || baseTeardown === undefined) {
      throw new Error("test teardown dependency missing");
    }
    const gatedRemovePidMetadataIfUnchanged =
      baseTeardown.removePidMetadataIfUnchanged;
    const gatedDeps: Partial<RunHostStartDeps> = {
      ...rig.deps,
      lifecycle: {
        ...baseLifecycle,
        teardown: {
          ...baseTeardown,
          removePidMetadataIfUnchanged: async (environment, instance) => {
            await purgeGate;
            return gatedRemovePidMetadataIfUnchanged(environment, instance);
          },
        },
      },
    };

    void runHostStart(
      { environment: "production", cwd: null },
      {
        ...gatedDeps,
        spawn: (command, args, options) => {
          originalSpawn(command, args, options);
          setImmediate(() => {
            process.emit("SIGINT");
            const run = rig.escalateRun;
            if (run === null) {
              throw new Error("escalateAfter was never called");
            }
            run();
          });
          return asChildProcess(child);
        },
      },
    );

    await vi.waitFor(() => {
      expect(rig.verifyPublishedInstanceCalls).toHaveLength(1);
    });
    // The record settle is gated: exit must not have happened yet.
    await flush();
    expect(recorded.exited).toBeNull();

    purge.release?.();
    await waitForExit(recorded);
    expect(recorded.exited).toBe(0);
    expect(rig.removePidMetadataCalls).toEqual([hostPidRecord(CHILD_PID)]);
  });

  it.each([
    [
      "a record naming another pid is left alone",
      hostPidRecord(CHILD_PID + 1),
      "dead" as const,
      false,
    ],
    [
      "a live current instance is left alone",
      hostPidRecord(CHILD_PID),
      "current" as const,
      false,
    ],
    ["no pid record on disk", null, "dead" as const, false],
    [
      "an indeterminate verdict still purges",
      hostPidRecord(CHILD_PID),
      "indeterminate" as const,
      true,
    ],
    [
      "a mismatch verdict still purges",
      hostPidRecord(CHILD_PID),
      "mismatch" as const,
      true,
    ],
  ] as const)("%s", async (_label, pidRecord, verdict, expectPurge) => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const rig = makeConsoleStopRig(win32Deps, child);
    rig.pidRecord = pidRecord;
    rig.verifyVerdict = verdict;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...rig.deps,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                process.emit("SIGINT");
                const run = rig.escalateRun;
                if (run === null) {
                  throw new Error("escalateAfter was never called");
                }
                run();
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    // The force ran in every row - what differs is only the record it
    // leaves behind.
    expect(rig.killHostTreeCalls).toHaveLength(1);
    expect(rig.removePidMetadataCalls).toHaveLength(expectPurge ? 1 : 0);
    expect(recorded.exited).toBe(0);
  });

  it("a failed tree kill falls back to a handle-bound SIGKILL, then purges the record the same way", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const rig = makeConsoleStopRig(win32Deps, child);
    rig.killHostTreeRejects = true;
    rig.pidRecord = hostPidRecord(CHILD_PID);
    rig.verifyVerdict = "dead";

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...rig.deps,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                process.emit("SIGINT");
                const run = rig.escalateRun;
                if (run === null) {
                  throw new Error("escalateAfter was never called");
                }
                run();
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(rig.killHostTreeCalls).toHaveLength(1);
    // The handle cannot reach a recycled pid, and it ends the root at least -
    // the fallback the tree-kill throw leaves behind.
    expect(rig.killCalls).toEqual(["SIGKILL"]);
    expect(rig.removePidMetadataCalls).toEqual([hostPidRecord(CHILD_PID)]);
    expect(recorded.exited).toBe(0);
  });

  it("SIGHUP behaves like SIGINT on win32, and a second signal arms no second escalation", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const originalSpawn = win32Deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const rig = makeConsoleStopRig(win32Deps, child);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...rig.deps,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                process.emit("SIGHUP");
                expect(rig.killCalls).toEqual([]);
                expect(rig.escalateCalls).toEqual([RACED_STOP_KILL_GRACE_MS]);
                // `consoleStopArmed` is already latched, so a second console
                // signal arms nothing further.
                process.emit("SIGINT");
                expect(rig.escalateCalls).toEqual([RACED_STOP_KILL_GRACE_MS]);
                child.emit("exit", 0, null);
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(rig.killCalls).toEqual([]);
    expect(recorded.exited).toBe(0);
  });

  it("(control) a non-win32 platform still forwards SIGINT directly, arming no escalation", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const linuxDeps = withLifecyclePlatform(deps, "linux");
    const originalSpawn = linuxDeps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const escalateCalls: number[] = [];
    const killCalls: NodeJS.Signals[] = [];
    child.kill = (signal) => {
      killCalls.push(signal);
      setImmediate(() => {
        child.emit("exit", null, signal);
      });
      return true;
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...linuxDeps,
            escalateAfter: (ms) => {
              escalateCalls.push(ms);
              return () => undefined;
            },
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              setImmediate(() => {
                process.emit("SIGINT");
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(killCalls).toEqual(["SIGINT"]);
    expect(escalateCalls).toEqual([]);
    expect(recorded.exited).toBe(0);
  });

  it("win32 SIGINT before any child exists arms no escalation and does not throw", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const win32Deps = withLifecyclePlatform(deps, "win32");
    const escalateCalls: number[] = [];
    let admissionEntered = false;

    // `leaveConsoleStopToChild` is reachable with `ownedChild === null` only
    // in the admission-wait window: the handler still latches `shuttingDown`
    // unconditionally, which is itself enough for the SAME re-check that the
    // "a stop that lands DURING the admission wait" table exercises - so no
    // spawn happens at all here, and `leaveConsoleStopToChild` never gets a
    // child to arm against in the first place. That is the shape this test
    // pins: the win32 branch's null-child guard costs nothing extra and
    // throws nothing, it simply has no escalation left to arm.
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...win32Deps,
            escalateAfter: (ms) => {
              escalateCalls.push(ms);
              return () => undefined;
            },
            admitHostStartSpawn: async (_environment, run) => {
              admissionEntered = true;
              // No `ownedChild` exists yet - spawn happens only inside
              // `run()` below. This is the one window a console signal can
              // land in before this supervisor owns a child to leave a stop
              // to.
              process.emit("SIGINT");
              return { kind: "ran", result: await run() };
            },
          },
        ),
      recorded,
    );

    expect(admissionEntered).toBe(true);
    expect(escalateCalls).toEqual([]);
    // The pre-spawn re-check inside admission caught the latch first, so no
    // host process was ever created.
    expect(recorded.spawnCalls).toHaveLength(0);
    expect(
      recorded.markers.some(
        (marker) =>
          marker.phase === "failed-to-spawn" &&
          String(marker.fields.error) === "stop requested during admission",
      ),
    ).toBe(true);
    expect(recorded.exited).toBe(0);
  });
});

describe("HostStartTarget", () => {
  it("returns the --host-data-dir slot arg and the install record on the only supported path", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const target: HostStartTarget = await resolveHostStartTarget(
      { environment: "production", cwd: null },
      {
        readInstallRecord: async () => sampleRecord(exec),
        pathExists: () => Promise.resolve(true),
      },
    );
    expect(target.args).toEqual(["--host-data-dir", hostHomeDir("production")]);
    expect(target.record.version).toBe("1.0.0");
  });
});

// --------------------------------- service manifest sanity tests
//
// Check for invalid flags only. The probe pattern also contains
// `--service-label`, so a substring match cannot prove identity binding.
//
// The binding is proven by EXECUTING the emitted artifact:
//   * macOS      - service/platforms/__tests__/macos.test.ts
//   * systemd    - service/platforms/__tests__/linux.test.ts
//   * Windows    - service/platforms/__tests__/windows-hidden-launcher.test.ts
//   * real CLI   - host/__tests__/capabilities.test.ts

describe("service manifests never leak a flag `host start` does not have", () => {
  const REMOVED_FLAGS = ["--environment", "--bundle", "--node-bin"] as const;

  it("macOS plist", async () => {
    const { buildLaunchAgentPlist } =
      await import("../../service/platforms/macos");
    const xml = buildLaunchAgentPlist({
      label: {
        id: "ai.traycer.host.prod",
        displayName: "Traycer Host",
        environment: "production",
      } as never,
      cli: {
        command: "/Users/test/.traycer/cli/bin/traycer",
        args: [],
      },
    });
    // launchd execs ProgramArguments[0]; the compatibility program is the
    // per-label launcher FILE (macOS names the login item after it - the
    // former inline `/bin/sh -c` vector surfaced as "sh" in Login Items).
    expect(xml).toContain("/ai.traycer.host.prod/traycer-host-start</string>");
    expect(xml).not.toContain("<string>/bin/sh</string>");
    for (const flag of REMOVED_FLAGS) expect(xml).not.toContain(flag);
  });

  it("systemd unit", async () => {
    const { buildSystemdUnit } = await import("../../service/platforms/linux");
    const unit = buildSystemdUnit({
      label: {
        id: "ai.traycer.host.dev",
        displayName: "Traycer Host (dev)",
        environment: "dev",
      } as never,
      cli: {
        command: "/home/test/.traycer/cli/bin/traycer",
        args: [],
      },
    });
    for (const flag of REMOVED_FLAGS) expect(unit).not.toContain(flag);
  });

  it("Windows Scheduled Task XML and its hidden launcher", async () => {
    const { buildScheduledTaskXml, buildWindowsHiddenHostLauncher } =
      await import("../../service/platforms/windows");
    const cli = {
      command: "C:\\Users\\test\\.traycer\\cli\\bin\\traycer.exe",
      args: [],
    };
    const label = {
      id: "ai.traycer.host.prod",
      displayName: "Traycer Host",
      environment: "production" as const,
      devSlot: null,
    };
    // The install resolves the task's `<UserId>` and hands it to the builder;
    // any fixed identity serves a check of the XML's launch shape.
    const xml = buildScheduledTaskXml(
      { windowsBootRunLevel: null, label, cli },
      "testuser",
      true,
    );
    const launcher = buildWindowsHiddenHostLauncher(cli, label);
    // The task must launch the GUI script host, not the console CLI, or
    // Task Scheduler flashes a window on every login.
    expect(xml).toContain("<Hidden>true</Hidden>");
    expect(xml).toContain("wscript.exe");
    expect(xml).toContain("host-start-hidden.vbs");
    expect(xml).not.toContain(
      "<Command>C:\\Users\\test\\.traycer\\cli\\bin\\traycer.exe</Command>",
    );
    for (const flag of REMOVED_FLAGS) {
      expect(`${xml}\n${launcher}`).not.toContain(flag);
    }
  });
});

// ---------------------------------------------------------------------------
// Crash-relaunch loop (int #4826, from OSS #916)
//
// With Desktop closed there is no health monitor or launch convergence.
// The Windows Scheduled Task may leave a crash such as 0xC0000409 alone,
// so the supervisor relaunches its own child.
//
// The tests that assert an ABSENCE of relaunch matter most, because that is
// where this feature can do damage (resurrecting a host the user stopped). They
// are written so they cannot pass vacuously: the spawn seam counts calls, so a
// mechanism that never ran at all fails just as loudly as one that ran twice.
// ---------------------------------------------------------------------------

/**
 * Drive N attempts whose child outcome is scripted per attempt.
 *
 * `outcomes[i]` is applied to the i-th spawn; the last entry repeats, so a
 * "crashes forever" host is `[{ code: 7 }]`. Emitting from inside `spawn`
 * (rather than a timer) guarantees the supervisor has attached its listeners,
 * which is the same reason `withChildExit` does it that way.
 */
function withScriptedAttempts(
  deps: Partial<RunHostStartDeps>,
  outcomes: ReadonlyArray<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }>,
): { deps: Partial<RunHostStartDeps>; children: StubChild[] } {
  const originalSpawn = deps.spawn;
  if (originalSpawn === undefined) {
    throw new Error("test spawn dependency missing");
  }
  const children: StubChild[] = [];
  return {
    children,
    deps: {
      ...deps,
      spawn: (command, args, options) => {
        const index = children.length;
        // A FRESH child per attempt, mirroring production: reusing one emitter
        // would let a stale listener settle the next attempt's promise.
        const child = makeStubChild();
        children.push(child);
        originalSpawn(command, args, options);
        const outcome = outcomes[Math.min(index, outcomes.length - 1)] ?? {
          code: 0,
          signal: null,
        };
        setImmediate(() => {
          child.emit("exit", outcome.code, outcome.signal);
        });
        return asChildProcess(child);
      },
    },
  };
}

function withRestartAttempts(deps: Partial<RunHostStartDeps>): {
  deps: Partial<RunHostStartDeps>;
  children: StubChild[];
} {
  const originalSpawn = deps.spawn;
  if (originalSpawn === undefined) {
    throw new Error("test spawn dependency missing");
  }
  const outcomes = [
    { code: RESTART_EXIT_CODE, signal: null },
    { code: 0, signal: null },
  ] as const;
  const children: StubChild[] = [];
  return {
    children,
    deps: {
      ...deps,
      spawn: (command, args, options) => {
        const index = children.length;
        const child = makeStubChildWithStderr();
        const status = new PassThrough();
        Object.assign(child, { stdio: [null, null, null, status] });
        children.push(child);
        originalSpawn(command, args, options);
        const outcome = outcomes[index] ?? outcomes[outcomes.length - 1];
        setImmediate(() => {
          if (index === 0) {
            child.stderr?.write("first-attempt-restart-stderr\n");
          }
          status.end();
          child.stderr?.end();
          child.emit("exit", outcome.code, outcome.signal);
        });
        return asChildProcess(child);
      },
    },
  };
}

function startingAttemptIds(recorded: Recorded): string[] {
  return recorded.markers
    .filter((m) => m.phase === "starting")
    .map((m) => String(m.fields.attemptId));
}

function hostStartAttemptRecord(
  phase: HostUpdateAttemptRecord["phase"],
  execution: HostUpdateAttemptRecord["execution"],
): HostUpdateAttemptRecord {
  return {
    schemaVersion: 2,
    attemptId: "attempt-host-start",
    generation: 1,
    sequence: 1,
    trigger: "automatic",
    targetVersion: "2.0.0",
    phase,
    execution,
    continuation: phase === "waiting-to-activate" ? "activate" : null,
    progress: null,
    startedAt: "2026-08-25T00:00:00.000Z",
    updatedAt: "2026-08-25T00:00:00.000Z",
    completedAt: execution === "terminal" ? "2026-08-25T00:01:00.000Z" : null,
    error: null,
  };
}

function refusedHostStartAdmission(
  admission: UpdateContenderAdmission,
  record: HostUpdateAttemptRecord,
): UpdateContenderOutcome<ChildProcess> {
  return {
    kind: "nonterminal-attempt",
    disposition: "yield",
    admission,
    record,
  };
}

function corruptHostStartAdmission(
  admission: UpdateContenderAdmission,
): UpdateContenderOutcome<ChildProcess> {
  return {
    kind: "record-fail-closed",
    admission,
    record: { kind: "corrupt" },
  };
}

describe("runHostStart - attempt admission on every relaunch", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it.each([
    [
      "parked waiting-to-activate",
      refusedHostStartAdmission(
        "runtime-repair-maintenance",
        hostStartAttemptRecord("waiting-to-activate", "parked"),
      ),
    ],
    [
      "corrupt attempt evidence",
      corruptHostStartAdmission("runtime-repair-maintenance"),
    ],
  ] as const)(
    "refuses a crash relaunch with %s evidence",
    async (_name, refusal) => {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined)
        throw new Error("test spawn dependency missing");
      let spawnCount = 0;
      let admissionCount = 0;
      const admittedThenRefused: Partial<RunHostStartDeps> = {
        ...deps,
        maxRelaunches: 1,
        spawn: (command, args, options) => {
          const spawned = originalSpawn(command, args, options);
          const code = spawnCount === 0 ? 7 : 0;
          spawnCount += 1;
          setImmediate(() => child.emit("exit", code, null));
          return spawned;
        },
        admitHostStartSpawn: async (_environment, run) => {
          admissionCount += 1;
          if (admissionCount === 1) {
            return { kind: "ran", result: await run() };
          }
          return refusal;
        },
      };

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            admittedThenRefused,
          ),
        recorded,
      );

      expect(admissionCount).toBe(2);
      expect(recorded.spawnCalls).toHaveLength(1);
      expect(recorded.exited).toBe(0);
      expect(
        recorded.markers.some(
          (marker) =>
            marker.phase === "failed-to-spawn" &&
            /attempt evidence|attempt-host-start is/.test(
              String(marker.fields.error),
            ),
        ),
      ).toBe(true);
    },
  );

  it("allows a terminal record to participate in an ordinary crash relaunch", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined)
      throw new Error("test spawn dependency missing");
    let spawnCount = 0;
    let admissionCount = 0;
    const terminalAllowed: Partial<RunHostStartDeps> = {
      ...deps,
      maxRelaunches: 1,
      spawn: (command, args, options) => {
        const spawned = originalSpawn(command, args, options);
        const code = spawnCount === 0 ? 7 : 0;
        spawnCount += 1;
        setImmediate(() => child.emit("exit", code, null));
        return spawned;
      },
      admitHostStartSpawn: async (_environment, run) => {
        admissionCount += 1;
        return { kind: "ran", result: await run() };
      },
    };

    await runUntilExit(
      () =>
        runHostStart({ environment: "production", cwd: null }, terminalAllowed),
      recorded,
    );

    expect(admissionCount).toBe(2);
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
  });
});

describe("runHostStart - a child ending during admission's own post-spawn await", () => {
  // `admitHostStartSpawn` owns real awaits AFTER `run()` returns the spawned
  // child - an adoption grant's `acknowledgeSpawn()`, or
  // `withUpdateContender`'s post-callback capability verification. The
  // child's terminal-evidence listeners are attached synchronously inside
  // `run()`, at the spawn site itself, precisely so an ending emitted in
  // that window is not lost: an `error` used to be an uncaught event that
  // crashed the supervisor, and an `exit` here left `await childEnding`
  // pending forever with the attempt lock held.
  const exec = "/opt/traycer/host/install/traycer-host";

  it("forwards SIGTERM after spawn while admission is still pending", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const kill = vi.spyOn(child, "kill");

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            admitHostStartSpawn: async (_environment, run) => {
              const spawned = await run();
              process.emit("SIGTERM");
              // Settle even if the signal was lost so the assertion can report it.
              child.emit("exit", null, "SIGTERM");
              return { kind: "ran", result: spawned };
            },
          },
        ),
      recorded,
    );

    expect(kill.mock.calls).toEqual([["SIGTERM"]]);
    expect(recorded.exited).toBe(0);
  });

  it("settles a spawn-error emitted during admission's post-spawn await as a normal spawn failure", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const admitWithPostSpawnGap: Partial<RunHostStartDeps> = {
      ...deps,
      admitHostStartSpawn: async (_environment, run) => {
        const spawned = await run();
        // The simulated round trip: the child is already spawned and
        // listened to, but admission has not returned yet.
        await new Promise<void>((resolve) => {
          setImmediate(() => {
            child.emit("error", new Error("ENOENT: spawn traycer-host"));
            resolve();
          });
        });
        return { kind: "ran", result: spawned };
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          admitWithPostSpawnGap,
        ),
      recorded,
    );

    // Reaches the normal async-spawn-failure path - a marker and a stable
    // exit code - instead of hanging or taking the test process down with
    // an uncaught exception.
    expect(recorded.exited).toBe(66);
    expect(
      recorded.markers.some(
        (marker) =>
          marker.phase === "failed-to-spawn" &&
          String(marker.fields.error).includes("ENOENT"),
      ),
    ).toBe(true);
  });

  it("settles an exit emitted during admission's post-spawn await instead of hanging forever", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const admitWithPostSpawnGap: Partial<RunHostStartDeps> = {
      ...deps,
      admitHostStartSpawn: async (_environment, run) => {
        const spawned = await run();
        await new Promise<void>((resolve) => {
          setImmediate(() => {
            child.emit("exit", 0, null);
            resolve();
          });
        });
        return { kind: "ran", result: spawned };
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          admitWithPostSpawnGap,
        ),
      recorded,
    );

    // A clean exit recorded before `childEnding` even had listeners of its
    // own must still reach the terminal-marker path, not strand the
    // supervisor waiting on an ending it will never observe again.
    expect(recorded.exited).toBe(0);
    expect(recorded.markers.some((marker) => marker.phase === "exited")).toBe(
      true,
    );
  });

  it("keeps the last error lines of a host that dies during admission's post-spawn await", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    // A real process: only Node's own child handling throws away the output
    // of a pipe nobody listens to when the child exits.
    const admitAfterTheHostDied: Partial<RunHostStartDeps> = {
      ...deps,
      spawn: () =>
        spawn(
          process.execPath,
          [
            "-e",
            'process.stderr.write("why it died\\n"); process.exitCode = 7;',
          ],
          { stdio: ["ignore", "ignore", "pipe"] },
        ),
      admitHostStartSpawn: async (_environment, run) => {
        const spawned = await run();
        await new Promise((resolve) => spawned.once("close", resolve));
        return { kind: "ran", result: spawned };
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          admitAfterTheHostDied,
        ),
      recorded,
    );

    const crashed = recorded.markers.find((m) => m.phase === "crashed");
    expect(String(crashed?.fields.stderrTail)).toContain("why it died");
    expect(recorded.crashReports[0]?.stderrEmpty).toBe(false);
  });
});

describe("runHostStart - crash relaunch loop", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("relaunches an intentional restart immediately without budget or crash evidence", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const sleepCalls: number[] = [];
    const probeMarkers: ProbeMarker[] = [];
    const scripted = withRestartAttempts(deps);

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host.restart-test",
          },
          {
            ...scripted.deps,
            maxRelaunches: MAX_CONSECUTIVE_RELAUNCHES,
            sleep: async (ms) => {
              sleepCalls.push(ms);
            },
            readLiveProbeContextForServiceLabel: async () => ({
              kind: "authorised" as const,
              context: {
                transitionId: "restart-transition",
                probeNonce: "restart-nonce",
                serviceLabel: "ai.traycer.host.restart-test",
              },
            }),
            readLayer0Frame: async (): Promise<Layer0FrameRead> => {
              const attemptId = recorded.markers
                .filter((marker) => marker.phase === "starting")
                .at(-1)?.fields.attemptId;
              if (typeof attemptId !== "string") {
                return { kind: "indeterminate", reason: "missing-attempt" };
              }
              return {
                kind: "frame",
                frame: { attemptId, layer0: "acquired" },
              };
            },
            attestProbeSupervisor: async (serviceLabel, supervisorPid) => ({
              serviceLabel,
              supervisorPid,
              capturedAt: "2026-08-12T00:00:00.000Z",
            }),
            writeProbeMarker: async (_environment, marker) => {
              probeMarkers.push(marker);
            },
          },
        ),
      recorded,
    );

    // Exit 87 is the host's explicit restart handshake. It must not consume
    // the crash budget or wait through crash backoff before starting again.
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(sleepCalls).toEqual([]);
    expect(recorded.exited).toBe(0);
    expect(
      recorded.markers.filter((marker) => marker.phase === "crashed"),
    ).toHaveLength(0);
    expect(recorded.findCrashReportCalls).toHaveLength(0);

    const firstChild = scripted.children[0];
    expect(firstChild?.stderr?.destroyed).toBe(true);
    expect(firstChild?.stderr?.listenerCount("data")).toBe(0);
    const firstTee = recorded.stderrTees[0];
    expect(firstTee).toBeDefined();
    expect(firstTee?.flushTimeouts).toHaveLength(1);
    expect(firstTee?.capture.escapedForMarker()).toContain(
      "first-attempt-restart-stderr",
    );
    expect(probeMarkers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          outcome: {
            kind: "terminal",
            reason: "child-exit-87",
          },
        }),
      ]),
    );
  });

  it("lets a sustained run forgive the crash budget even when it ends in a requested restart", async () => {
    // The restart branch returns to the top of the loop directly, so it never
    // reaches the sustained-uptime reset the abnormal path applies. Without
    // its own copy, a host that burned budget, then ran well past
    // `SUSTAINED_UPTIME_RESET_MS`, then was restarted ON PURPOSE would hand
    // its replacement the stale crash history that the sustained run had
    // already earned off - so an operator-requested restart quietly shortens
    // the next real crash allowance.
    //
    // `shouldAdvanceTime` because the restart path really does wait on timers
    // (the bounded stderr-end wait and tee flush). Frozen fake time never
    // fires them and the attempt never finalizes.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      const outcomes = [
        { code: 9, signal: null },
        { code: RESTART_EXIT_CODE, signal: null },
        { code: 9, signal: null },
        { code: 0, signal: null },
      ] as const;
      let spawned = 0;

      await runUntilExit(
        () =>
          runHostStart(
            {
              environment: "production",
              cwd: null,
              serviceLabel: "ai.traycer.host.budget-test",
            },
            {
              ...deps,
              // One relaunch of budget: enough that the SECOND crash can only
              // be survived if the sustained run reset the counter.
              maxRelaunches: 1,
              sleep: async () => undefined,
              spawn: (command, args, options) => {
                const index = spawned;
                spawned += 1;
                const child = makeStubChildWithStderr();
                const status = new PassThrough();
                Object.assign(child, { stdio: [null, null, null, status] });
                originalSpawn(command, args, options);
                // `childSpawnedAtMs` is stamped before this call, so advancing
                // here is the child running. Only the restart attempt runs long.
                if (index === 1) {
                  vi.setSystemTime(
                    Date.now() + SUSTAINED_UPTIME_RESET_MS + 1_000,
                  );
                }
                const outcome =
                  outcomes[index] ?? outcomes[outcomes.length - 1];
                setImmediate(() => {
                  status.end();
                  child.stderr?.end();
                  child.emit("exit", outcome.code, outcome.signal);
                });
                return asChildProcess(child);
              },
              readLiveProbeContextForServiceLabel: async () => ({
                kind: "authorised" as const,
                context: {
                  transitionId: "budget-transition",
                  probeNonce: "budget-nonce",
                  serviceLabel: "ai.traycer.host.budget-test",
                },
              }),
              readLayer0Frame: async (): Promise<Layer0FrameRead> => {
                const attemptId = recorded.markers
                  .filter((marker) => marker.phase === "starting")
                  .at(-1)?.fields.attemptId;
                if (typeof attemptId !== "string") {
                  return { kind: "indeterminate", reason: "missing-attempt" };
                }
                return {
                  kind: "frame",
                  frame: { attemptId, layer0: "acquired" },
                };
              },
              attestProbeSupervisor: async (serviceLabel, supervisorPid) => ({
                serviceLabel,
                supervisorPid,
                capturedAt: "2026-08-12T00:00:00.000Z",
              }),
              writeProbeMarker: async () => undefined,
            },
          ),
        recorded,
      );

      // crash → sustained run ending in restart → crash → clean stand-down.
      // Carrying the stale count stops one attempt earlier, on exit 9.
      expect(recorded.spawnCalls).toHaveLength(4);
      expect(recorded.exited).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops respawning a host that requests a restart faster than it can start", async () => {
    // Exit 87 deliberately skips the crash budget AND the backoff - it is a
    // hand-off, not a failure. But "skips the budget" must not mean unbounded:
    // a host whose restart handshake fires during startup would otherwise
    // spawn / exit 87 / respawn with no delay for the supervisor's lifetime.
    // Exiting with the child's own 87 hands the decision up to the service
    // supervisor, which is the only layer that can space the attempts.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host.restart-storm",
          },
          {
            ...deps,
            maxRelaunches: MAX_CONSECUTIVE_RELAUNCHES,
            sleep: async () => undefined,
            spawn: (command, args, options) => {
              const child = makeStubChildWithStderr();
              const status = new PassThrough();
              Object.assign(child, { stdio: [null, null, null, status] });
              originalSpawn(command, args, options);
              // Never runs long enough to clear the immediate-restart floor.
              setImmediate(() => {
                status.end();
                child.stderr?.end();
                child.emit("exit", RESTART_EXIT_CODE, null);
              });
              return asChildProcess(child);
            },
            readLiveProbeContextForServiceLabel: async () => ({
              kind: "authorised" as const,
              context: {
                transitionId: "storm-transition",
                probeNonce: "storm-nonce",
                serviceLabel: "ai.traycer.host.restart-storm",
              },
            }),
            readLayer0Frame: async (): Promise<Layer0FrameRead> => {
              const attemptId = recorded.markers
                .filter((marker) => marker.phase === "starting")
                .at(-1)?.fields.attemptId;
              if (typeof attemptId !== "string") {
                return { kind: "indeterminate", reason: "missing-attempt" };
              }
              return {
                kind: "frame",
                frame: { attemptId, layer0: "acquired" },
              };
            },
            attestProbeSupervisor: async (serviceLabel, supervisorPid) => ({
              serviceLabel,
              supervisorPid,
              capturedAt: "2026-08-12T00:00:00.000Z",
            }),
            writeProbeMarker: async () => undefined,
          },
        ),
      recorded,
    );

    // Bounded, not infinite - and bounded by the RESTART cap rather than the
    // crash budget, which this path must never consume.
    expect(recorded.spawnCalls).toHaveLength(MAX_IMMEDIATE_RESTARTS);
    expect(recorded.exited).toBe(RESTART_EXIT_CODE);
    expect(
      recorded.markers.filter((marker) => marker.phase === "crashed"),
    ).toHaveLength(0);
  });

  it.each([
    [4, 0, 4],
    [MAX_IMMEDIATE_RESTARTS, RESTART_EXIT_CODE, MAX_IMMEDIATE_RESTARTS],
  ] as const)(
    "a fresh uninstall intent racing exit 87 on rapid restart %i exits %i after %i spawns",
    async (intentOnRestart, expectedExit, expectedSpawns) => {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      let stopLanded = false;

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              maxRelaunches: MAX_CONSECUTIVE_RELAUNCHES,
              hasStopIntent: async () => (stopLanded ? "uninstall" : null),
              sleep: async () => undefined,
              spawn: (command, args, options) => {
                const child = makeStubChildWithStderr();
                const status = new PassThrough();
                Object.assign(child, { stdio: [null, null, null, status] });
                originalSpawn(command, args, options);
                const attempt = recorded.spawnCalls.length;
                setImmediate(() => {
                  status.end();
                  child.stderr?.end();
                  stopLanded = attempt === intentOnRestart;
                  child.emit("exit", RESTART_EXIT_CODE, null);
                });
                return asChildProcess(child);
              },
              readLiveProbeContextForServiceLabel: async () => ({
                kind: "authorised" as const,
                context: {
                  transitionId: "uninstall-restart-transition",
                  probeNonce: "uninstall-restart-nonce",
                  serviceLabel: "ai.traycer.host.uninstall-restart-race",
                },
              }),
              readLayer0Frame: async (): Promise<Layer0FrameRead> => {
                const attemptId = recorded.markers
                  .filter((marker) => marker.phase === "starting")
                  .at(-1)?.fields.attemptId;
                if (typeof attemptId !== "string") {
                  return { kind: "indeterminate", reason: "missing-attempt" };
                }
                return {
                  kind: "frame",
                  frame: { attemptId, layer0: "acquired" },
                };
              },
              attestProbeSupervisor: async (serviceLabel, supervisorPid) => ({
                serviceLabel,
                supervisorPid,
                capturedAt: "2026-08-12T00:00:00.000Z",
              }),
              writeProbeMarker: async () => undefined,
            },
          ),
        recorded,
      );

      expect(recorded.spawnCalls).toHaveLength(expectedSpawns);
      expect(recorded.exited).toBe(expectedExit);
    },
  );

  it("does not relaunch a host that exits cleanly", async () => {
    // exit 0 is the host standing down on purpose - and is also the
    // incumbent-declined path. `KeepAlive{SuccessfulExit:false}` restated.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 0, signal: null }]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 5 },
        ),
      recorded,
    );

    expect(recorded.exited).toBe(0);
    // Not "no second marker" - the SPAWN seam, so a broken loop that never
    // spawned anything at all could not pass this by accident.
    expect(recorded.spawnCalls).toHaveLength(1);
  });

  it("relaunches a crashed host and gives the new attempt its own identity", async () => {
    // `spawn-evidence.ts` pairs a post-baseline `starting` marker with its
    // terminal marker. A relaunch that reused the first attempt's id would read
    // as a second ending for the first attempt.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: 7, signal: null },
      { code: 0, signal: null },
    ]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 5 },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
    const ids = startingAttemptIds(recorded);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(recorded.markers.filter((m) => m.phase === "crashed")).toHaveLength(
      1,
    );
  });

  it("gives up after the budget and exits with the child's own code", async () => {
    // Exhaustion must hand the machine back to launchd / systemd / the next
    // logon rather than spin - and must not launder the crash code into a 0.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 9, signal: null }]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 2 },
        ),
      recorded,
    );

    // 1 initial + 2 relaunches.
    expect(recorded.spawnCalls).toHaveLength(3);
    expect(recorded.exited).toBe(9);
    expect(recorded.markers.filter((m) => m.phase === "crashed")).toHaveLength(
      3,
    );
  });

  it("relaunches a fatal signal death but never a forwarded shutdown signal", async () => {
    // A Node fatal abort on POSIX IS the crash, wearing a signal. A forwarded
    // SIGTERM is the opposite and must not be recovered.
    const fatal = makeRunStubs(sampleRecord(exec), null);
    const fatalScript = withScriptedAttempts(fatal.deps, [
      { code: null, signal: "SIGABRT" },
      { code: 0, signal: null },
    ]);
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...fatalScript.deps, maxRelaunches: 5 },
        ),
      fatal.recorded,
    );
    expect(fatal.recorded.spawnCalls).toHaveLength(2);

    // The forwarded case has to actually FORWARD: the supervisor is signalled,
    // latches, and passes it on. Scripting a SIGTERM child death without
    // signalling the supervisor does not exercise this - it is the direct-kill
    // case below, and asserting "no relaunch" on it was pinning a bug.
    //
    // Signal after spawn returns so `currentChild` is set and the forwarded
    // kill can cause the exit. A scripted death alone cannot prove forwarding.
    const term = makeRunStubs(sampleRecord(exec), null);
    const termSpawn = term.deps.spawn;
    if (termSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const forwarded: string[] = [];
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...term.deps,
            maxRelaunches: 5,
            spawn: (command, args, options) => {
              termSpawn(command, args, options);
              const child = makeStubChild();
              // The child dies ONLY from the forwarded signal, which is what
              // makes this a forwarding test rather than a latch test.
              child.kill = (signal: NodeJS.Signals | undefined) => {
                forwarded.push(String(signal));
                setImmediate(() => {
                  child.emit("exit", null, signal ?? "SIGTERM");
                });
                return true;
              };
              setImmediate(() => {
                // `currentChild` is assigned once this spawn call returns, so
                // by now the handler has a child to forward to. The handler
                // runs synchronously inside `emit`.
                process.emit("SIGTERM");
                if (forwarded.length === 0) {
                  // Nothing forwarded: end the attempt so the assertion below
                  // reports it instead of hanging the suite.
                  child.emit("exit", null, "SIGTERM");
                }
              });
              return asChildProcess(child);
            },
          },
        ),
      term.recorded,
    );
    // The load-bearing assertion: the supervisor passed the signal on.
    expect(forwarded).toEqual(["SIGTERM"]);
    expect(term.recorded.spawnCalls).toHaveLength(1);
    // Exit 0, NOT 128+SIGTERM. This is the ordinary macOS `host stop`: launchd
    // signals the supervisor, it forwards, and the child dies by that signal.
    // Reporting 143 would be `KeepAlive{SuccessfulExit:false}`'s cue to start a
    // replacement supervisor - which reads the stop intent as predating its own
    // invocation, treats it as served, and starts the host. Not relaunching
    // in-process while telling the service manager to relaunch us is not a stop.
    expect(term.recorded.exited).toBe(0);
  });

  it.each([
    ["restart", 77],
    ["stop", 0],
    ["uninstall", 0],
    ["install-swap", 0],
  ] as const)(
    "Q13: a %s stop intent ends the supervisor with exit %i",
    async (stopReason, expected) => {
      // The exit code is how the supervisor answers the service manager, and
      // for one of these four the old answer left machines down. `restart` is
      // what every update's pre-swap stop announces (`stopForRestart` ->
      // `announceStop(env, "restart", ...)`), and the protocol defines it as
      // the ONLY reason that promises a comeback. Exiting 0 told systemd and
      // launchd the job had finished successfully; on a CLI-only install, if
      // the CLI that promised the restart then died, nothing brought the host
      // back.
      //
      // The other three keep exit 0 and must: `stop` and `uninstall` mean do
      // not bring this back, and `install-swap` "deliberately promises no
      // comeback, because a CLI swap's relaunch is unbounded" - so re-arming
      // a manager for it would contradict what it announces. Its name is the
      // trap here, which is why it is pinned rather than assumed.
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      let stopLanded = false;

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              maxRelaunches: 5,
              hasStopIntent: async () => (stopLanded ? stopReason : null),
              spawn: (command, args, options) => {
                originalSpawn(command, args, options);
                stopLanded = true;
                const child = makeStubChild();
                setImmediate(() => {
                  child.emit("exit", 0, null);
                });
                return asChildProcess(child);
              },
            },
          ),
        recorded,
      );

      expect(recorded.exited).toBe(expected);
      // Whatever the code, the supervisor does NOT relaunch in-process: a
      // stop that was requested is honoured here and handed to the manager,
      // never worked around by spawning again ourselves.
      expect(recorded.spawnCalls).toHaveLength(1);
    },
  );

  it.each([
    ["restart", 77],
    ["stop", 0],
    ["uninstall", 0],
    ["install-swap", 0],
  ] as const)(
    "Q13: a %s stop already on disk ends the PRE-SPAWN guard with exit %i",
    async (stopReason, expected) => {
      // The same four rows against the OTHER exit. The table above lands its
      // stop after the spawn, so it only ever exercised the ending path's
      // mapping; the pre-spawn guard has an exit of its own and had its own
      // answer, reducing the reason to `!== null` and returning 0 for all
      // four. An update's `restart` stop that landed while this supervisor
      // was still in setup - incumbent probe, target resolution, log
      // rotation, marker write, fd open - therefore told the manager the job
      // had finished successfully, which is exactly the case
      // `RESTART_OWED_EXIT_CODE` exists for.
      //
      // `install-swap` is the row that keeps this honest: it reads like the
      // one an update announces, and it is the one that must stay 0.
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              maxRelaunches: 5,
              hasStopIntent: async () => stopReason,
            },
          ),
        recorded,
      );

      // Nothing was spawned at all. This is what makes the assertion below an
      // assertion about the PRE-spawn guard: on the ending path the child has
      // to exist first, so a run that reaches this line with zero spawns can
      // only have exited from the guard.
      expect(recorded.spawnCalls).toHaveLength(0);
      expect(recorded.exited).toBe(expected);
    },
  );

  it.each([
    ["restart", 77],
    ["stop", 0],
    ["uninstall", 0],
    ["install-swap", 0],
  ] as const)(
    "Q13: a %s stop that lands DURING the admission wait is honoured, exit %i",
    async (stopReason, expected) => {
      // The gap the two tables above cannot reach. The pre-spawn guard runs
      // BEFORE `admitHostStartSpawn`, whose wait is bounded at
      // `SUPERVISOR_ADMISSION_WAIT_MS` - 60s of real time - and the ending
      // path only exists once a child does. A stop arriving in between was
      // seen by neither: `host stop` wrote its intent, scanned, found no
      // child to kill because this supervisor had not spawned one yet, and
      // returned SUCCESSFULLY - and then the host came up.
      //
      // So the stop is landed here at the one moment that reproduces it: the
      // guard has already read `null`, and the callback that spawns has not
      // been invoked.
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const originalSpawn = deps.spawn;
      if (originalSpawn === undefined) {
        throw new Error("test spawn dependency missing");
      }
      let stopLanded = false;
      let admissionEntered = false;
      const stopDuringAdmission: Partial<RunHostStartDeps> = {
        ...deps,
        hasStopIntent: async () => (stopLanded ? stopReason : null),
        // Never reached while the re-check holds - and that is exactly why it
        // is scripted. Delete the re-check and the supervisor spawns here; a
        // child with no terminal event would then hang `await childEnding` and
        // the row would fail on the 5s timeout, which is a red that proves
        // only that something changed. With an ending, the ablated run
        // completes normally and fails on `spawnCalls`, naming the defect.
        spawn: (command, args, options) => {
          originalSpawn(command, args, options);
          const child = makeStubChild();
          setImmediate(() => {
            child.emit("exit", 0, null);
          });
          return asChildProcess(child);
        },
        admitHostStartSpawn: async (_environment, run) => {
          admissionEntered = true;
          // The wait itself. Nothing here is a spawn: `run()` below is what
          // creates the child, and it is invoked only after the stop is on
          // disk.
          await new Promise<void>((resolve) => {
            setImmediate(resolve);
          });
          stopLanded = true;
          return { kind: "ran", result: await run() };
        },
      };

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            stopDuringAdmission,
          ),
        recorded,
      );

      // The run really did get past the pre-spawn guard and into the wait -
      // otherwise this would be the previous table again, passing for the
      // wrong reason.
      expect(admissionEntered).toBe(true);
      // And still never spawned. This is the assertion that distinguishes the
      // fix from the weaker one: the re-check sits immediately before
      // `spawn()` inside the admission callback, so no host process is ever
      // created. Killing one after the fact would leave this at 1.
      expect(recorded.spawnCalls).toHaveLength(0);
      expect(recorded.exited).toBe(expected);
      expect(
        recorded.markers.some(
          (marker) =>
            marker.phase === "failed-to-spawn" &&
            String(marker.fields.error) === "stop requested during admission",
        ),
      ).toBe(true);
    },
  );

  it("escalates a raced stop to SIGKILL when the child ignores SIGTERM", async () => {
    // Without this the supervisor awaits `childEnding` with no deadline, and
    // nothing else intervenes: the stop announced itself on disk, `host stop`
    // has already returned, and no service manager is watching this process. A
    // child that never handles SIGTERM would leave the supervisor waiting
    // forever while the host it was told to stop kept serving.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const killed: string[] = [];
    let stopLanded = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 5,
            hasStopIntent: async () => (stopLanded ? ("stop" as const) : null),
            // Fire the escalation immediately instead of after 30s.
            escalateAfter: (_ms, run) => {
              setImmediate(run);
              return () => undefined;
            },
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              stopLanded = true;
              const child = makeStubChild();
              child.kill = (signal: NodeJS.Signals | undefined) => {
                killed.push(String(signal));
                // SIGTERM is IGNORED - only the escalation ends this child.
                if (signal === "SIGKILL") {
                  setImmediate(() => {
                    child.emit("exit", null, "SIGKILL");
                  });
                }
                return true;
              };
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(killed).toEqual(["SIGTERM", "SIGKILL"]);
    // Still a deliberate stop: no relaunch, and no nonzero exit asking the
    // service manager to start a replacement.
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("a raced RESTART intent still exits restart-owed (77) when the child dies by signal, not the plain stop's 0", async () => {
    // Preserve the restart reason alongside `shuttingDown`. Exit 0 would
    // tell systemd or launchd the job finished and strand the stopped host.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let stopLanded = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 5,
            hasStopIntent: async () =>
              stopLanded ? ("restart" as const) : null,
            escalateAfter: (_ms, run) => {
              setImmediate(run);
              return () => undefined;
            },
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              stopLanded = true;
              const child = makeStubChild();
              child.kill = (signal: NodeJS.Signals | undefined) => {
                if (signal === "SIGKILL") {
                  setImmediate(() => {
                    child.emit("exit", null, "SIGKILL");
                  });
                }
                return true;
              };
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(77);
  });

  it("keeps the production supervisor alive until a delayed host exit after the restart intent, then exits restart-owed", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined)
      throw new Error("test spawn dependency missing");
    const started = Promise.withResolvers<void>();
    const child = makeStubChild();
    const completion = runHostStart(
      { environment: "production", cwd: null },
      {
        ...deps,
        hasStopIntent: (environment, nowMs, servedAtStartup) =>
          actionableStopIntentReason(environment, nowMs, servedAtStartup),
        spawn: (command, args, options) => {
          originalSpawn(command, args, options);
          setImmediate(() => started.resolve());
          return asChildProcess(child);
        },
      },
    );
    await started.promise;
    expect(await writeStopIntent("production", "restart")).not.toBeNull();
    expect(recorded.exited).toBeNull();
    child.emit("exit", null, "SIGTERM");
    await runUntilExit(() => completion, recorded);
    expect(recorded.exited).toBe(77);
  });

  it("a SIGNAL-latched shutdown with a standing RESTART intent exits restart-owed (77) when the child dies by the forwarded signal", async () => {
    // On POSIX every `host restart` and every update's pre-swap stop write
    // the `restart` record FIRST and only THEN signal this process
    // (`launchctl kill TERM` on macOS, `systemctl kill --signal=SIGTERM` on
    // Linux) - chosen over a stop JOB precisely so the manager's on-failure
    // policy stays armed. Await the shutdown reason so the manager can
    // recover even if the CLI dies between kill and start.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let stopLanded = false;
    const forwarded: string[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 5,
            hasStopIntent: async () =>
              stopLanded ? ("restart" as const) : null,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              const child = makeStubChild();
              // The child dies ONLY from the forwarded signal.
              child.kill = (signal: NodeJS.Signals | undefined) => {
                forwarded.push(String(signal));
                setImmediate(() => {
                  child.emit("exit", null, signal ?? "SIGTERM");
                });
                return true;
              };
              setImmediate(() => {
                // `currentChild` is assigned once this spawn call returns.
                // The record only stands from HERE, immediately before the
                // signal - not from the spawn - so the racedStop re-check
                // that runs synchronously right after spawn still sees
                // `null` and this stays a pure signal-latch case rather than
                // also tripping the raced-stop kill.
                stopLanded = true;
                process.emit("SIGTERM");
                if (forwarded.length === 0) {
                  child.emit("exit", null, "SIGTERM");
                }
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(forwarded).toEqual(["SIGTERM"]);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(77);
  });

  it("a SIGNAL-latched shutdown with a STOP intent still exits 0", async () => {
    // The other half of the same latch: `stop` means do not bring this back,
    // unlike a standing `restart`. Still exercises `resolveShutdownReason`'s
    // one memoised read, just answered differently.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let stopLanded = false;
    const forwarded: string[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 5,
            hasStopIntent: async () => (stopLanded ? ("stop" as const) : null),
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              const child = makeStubChild();
              child.kill = (signal: NodeJS.Signals | undefined) => {
                forwarded.push(String(signal));
                setImmediate(() => {
                  child.emit("exit", null, signal ?? "SIGTERM");
                });
                return true;
              };
              setImmediate(() => {
                // Same reasoning as the row above: stand the record up right
                // before the signal, not at spawn, so this stays the
                // signal-latch case rather than also tripping the raced-stop
                // re-check.
                stopLanded = true;
                process.emit("SIGTERM");
                if (forwarded.length === 0) {
                  child.emit("exit", null, "SIGTERM");
                }
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(forwarded).toEqual(["SIGTERM"]);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("a SIGNAL-latched shutdown with no stop intent still exits 0", async () => {
    // No record ever stands: a bare forwarded signal with nothing on disk is
    // this process being torn down, asking for nothing.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const forwarded: string[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 5,
            hasStopIntent: async () => null,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              const child = makeStubChild();
              child.kill = (signal: NodeJS.Signals | undefined) => {
                forwarded.push(String(signal));
                setImmediate(() => {
                  child.emit("exit", null, signal ?? "SIGTERM");
                });
                return true;
              };
              setImmediate(() => {
                process.emit("SIGTERM");
                if (forwarded.length === 0) {
                  child.emit("exit", null, "SIGTERM");
                }
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(forwarded).toEqual(["SIGTERM"]);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("a child's own 87 during a SIGNAL-latched shutdown with a standing RESTART intent exits restart-owed (77), not 0", async () => {
    // The OTHER settlement site: the child's own exit-87 restart request
    // landing while `shuttingDown` is already latched by a forwarded signal
    // ("Ignoring a requested restart during shutdown"). It has to resolve
    // through the SAME `resolveShutdownReason` the rows above exercise, so a
    // standing `restart` intent still owes its comeback here too.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let stopLanded = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 5,
            hasStopIntent: async () =>
              stopLanded ? ("restart" as const) : null,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              const child = makeStubChild();
              // The forwarded signal is IGNORED by this child - it dies from
              // its own exit-87 restart request instead, on a LATER
              // setImmediate so the 87 lands only after `shuttingDown` has
              // already latched.
              child.kill = (_signal: NodeJS.Signals | undefined) => true;
              setImmediate(() => {
                // Stand the record up right before the signal, not at
                // spawn, so the racedStop re-check (which runs synchronously
                // right after spawn) still sees `null` and this stays a
                // pure signal-latch case.
                stopLanded = true;
                process.emit("SIGTERM");
                setImmediate(() => {
                  child.emit("exit", RESTART_EXIT_CODE, null);
                });
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(77);
  });

  it("relaunches a host the OOM killer took, which no diagnostic whitelist names", async () => {
    // Recoverability and diagnosability are different questions, and deciding
    // one with the other's answer is the bug this pins. `describeFatalSignal`
    // lists native-crash signals so a support log can explain them; SIGKILL is
    // deliberately absent because there is nothing to explain. Keying "should
    // we relaunch" off that list made the single most likely signal death on
    // Linux - the OOM killer - the one death that was never recovered.
    //
    // The real question is only whether the death was ASKED FOR, and this
    // supervisor asks with SIGTERM/SIGINT/SIGHUP.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: null, signal: "SIGKILL" },
      { code: 0, signal: null },
    ]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 5 },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
  });

  it("does not relaunch when a stop was requested", async () => {
    // The Windows half of the deliberate-stop guard: `schtasks /End` never
    // signals this process, so a stop announces itself on disk instead.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 1, signal: null }]);
    let intentChecks = 0;
    // The stop is requested while the FIRST child is running - the ordinary
    // shape. Returning `true` from the start would instead exercise the
    // spawn-boundary guard and never let a child run at all, which is a
    // different test (see the setup-window cases below).
    let stopRequested = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            spawn: (command, args, options) => {
              const child = scripted.deps.spawn?.(command, args, options);
              stopRequested = true;
              if (child === undefined) {
                throw new Error("test spawn dependency missing");
              }
              return child;
            },
            hasStopIntent: async () => {
              intentChecks += 1;
              return stopRequested ? ("stop" as const) : null;
            },
          },
        ),
      recorded,
    );

    // Three halves, really: the guard was consulted, nothing respawned, AND the
    // exit code does not ask the platform to respawn on our behalf. Asserting
    // only the spawn count would pass if the loop never ran - and asserting the
    // child's code, as this used to, passed while the stop was undone one
    // process later.
    expect(intentChecks).toBeGreaterThanOrEqual(1);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("abandons the relaunch when another host claims the data dir during backoff", async () => {
    // Backoff holds a claim on the data dir for seconds-to-minutes while
    // nothing serves. `traycer host ensure` can legitimately win that race, and
    // stacking a second host on top is what the incumbent policy exists to
    // prevent. Declining is never eviction: exit 0, leave the winner alone.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 3, signal: null }]);
    let incumbentCalls = 0;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            findIncumbentHost: async () => {
              incumbentCalls += 1;
              // Absent at the entry gate, present by the time we would respawn.
              return incumbentCalls === 1
                ? null
                : {
                    pid: 5150,
                    version: "1.1.9",
                    websocketUrl: "ws://127.0.0.1:9/rpc",
                  };
            },
          },
        ),
      recorded,
    );

    expect(incumbentCalls).toBe(2);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("re-resolves the install target before each attempt and inside admission", async () => {
    // An install swap renames `install/` aside mid-life. A supervisor holding
    // the first attempt's path would relaunch a binary that has moved - today a
    // fresh launchd-spawned supervisor re-resolves, and the loop must keep that.
    const moved = "/opt/traycer/host/install/traycer-host-v2";
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: 4, signal: null },
      { code: 0, signal: null },
    ]);
    let reads = 0;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            readInstallRecord: async () => {
              reads += 1;
              return sampleRecord(reads <= 2 ? exec : moved);
            },
            pathExists: async () => true,
          },
        ),
      recorded,
    );

    // The outer setup resolves once for diagnostics, then the admitted
    // callback resolves again before each spawn to bind the selected binary
    // to the live contender boundary.
    expect(reads).toBe(4);
    expect(recorded.spawnCalls[0]?.command).toBe(exec);
    expect(recorded.spawnCalls[1]?.command).toBe(moved);
  });

  it("reopens the host log fd for each attempt", async () => {
    // The host rotates host.log BY RENAME. An fd held across a rotation writes
    // the next child's stdout into host.log.1.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: 5, signal: null },
      { code: 0, signal: null },
    ]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 5 },
        ),
      recorded,
    );

    expect(recorded.sequence.filter((s) => s === "open-fd")).toHaveLength(2);
    expect(recorded.sequence.filter((s) => s === "rotate")).toHaveLength(2);
  });

  it("registers one set of signal listeners no matter how many attempts run", async () => {
    // Five relaunches must not install five listener sets on `process` - and
    // the one set that IS installed must not outlive the call. Production
    // never notices the second half, because `deps.exit` is `process.exit`
    // there; an injected `exit` returns, and every such call used to strand
    // three listeners.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 6, signal: null }]);
    const before = process.listenerCount("SIGTERM");
    const duringRun: number[] = [];
    const originalSpawn = scripted.deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 3,
            spawn: (command, args, options) => {
              duringRun.push(process.listenerCount("SIGTERM") - before);
              return originalSpawn(command, args, options);
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(4);
    // One set while running, on every attempt - not one set per attempt.
    expect(duringRun).toEqual([1, 1, 1, 1]);
    // And nothing left behind once the supervisor has returned.
    expect(process.listenerCount("SIGTERM") - before).toBe(0);
  });

  it("resets the budget only after a child that actually ran for the sustained window", async () => {
    // The governor's hard-won rule, transplanted: a host that dies shortly
    // after boot every time answers "it started" every time, and treating that
    // as recovery is what let the original respawn loop re-arm itself forever.
    // Here every child dies INSTANTLY, so the budget must still terminate.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 8, signal: null }]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 2 },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(3);
    expect(recorded.exited).toBe(8);
  });

  it("measures that window at the child's DEATH, not after the diagnostics", async () => {
    // Exclude the stderr end wait (2s), tee flush (1s) and crash-report scan
    // (2s) from runtime. Crediting those five seconds to a short-lived child
    // could reset the relaunch budget on every crash.
    //
    // Here every child dies 1s short of the window and the diagnostics burn 5s,
    // so the two readings fall on opposite sides of the threshold.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.parse("2026-08-06T00:00:00.000Z"));
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      // The 6th outcome is a CLEAN exit, purely so the buggy reading
      // terminates: without it, a budget that keeps resetting never stops and
      // this test would hang instead of failing.
      const scripted = withScriptedAttempts(deps, [
        { code: 9, signal: null },
        { code: 9, signal: null },
        { code: 9, signal: null },
        { code: 9, signal: null },
        { code: 9, signal: null },
        { code: 0, signal: null },
      ]);
      const scriptedSpawn = scripted.deps.spawn;
      // The post-mortem writes through `writeTerminalMarker`, NOT `writeMarker`
      // - `writeMarker` only carries "starting" and "failed-to-spawn", so
      // hooking it puts the clock advance AFTER `ranForMs` is computed and
      // makes this test inert.
      const scriptedTerminal = scripted.deps.writeTerminalMarker;
      if (scriptedSpawn === undefined || scriptedTerminal === undefined) {
        throw new Error("test dependencies missing");
      }

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...scripted.deps,
              maxRelaunches: 2,
              sleep: async () => undefined,
              spawn: (command, args, options) => {
                const child = scriptedSpawn(command, args, options);
                // `childSpawnedAtMs` is stamped before this call, so advancing
                // here is the child running. It dies one second short.
                vi.setSystemTime(
                  Date.now() + SUSTAINED_UPTIME_RESET_MS - 1_000,
                );
                return child;
              },
              writeTerminalMarker: (environment, phase, fields) => {
                // The post-mortem, between the child's death and the comparison.
                if (phase === "crashed") {
                  vi.setSystemTime(Date.now() + 5_000);
                }
                scriptedTerminal(environment, phase, fields);
              },
            },
          ),
        recorded,
      );

      // 1 initial + 2 relaunches, then the budget is spent. Reading the clock
      // after the diagnostics instead reaches the 6th, clean-exit attempt.
      expect(recorded.spawnCalls).toHaveLength(3);
      expect(recorded.exited).toBe(9);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// Regressions found by cold review of the relaunch loop. Each of these passed
// the original loop tests and was still wrong.
// ---------------------------------------------------------------------------

describe("runHostStart - relaunch loop, guards re-checked across the backoff", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it.each(["before spawn", "before grant acknowledgement"])(
    "a removal request arriving %s cannot stop the next child",
    async (edge) => {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const lifecycle = deps.lifecycle;
      if (!lifecycle) throw new Error("missing test lifecycle");
      const scripted = withScriptedAttempts(deps, [
        { code: 1, signal: null },
        { code: 0, signal: null },
      ]);
      const home = hostHomeDir("production");
      const path = join(home, "remove-during-backoff.json");
      const startIdentity: ProcessStartIdentity = "linux:boot 654";
      const request = () => {
        const [exit] = recorded.previousExits;
        if (!exit) throw new Error("missing first crash");
        mkdirSync(home, { recursive: true });
        writeFileSync(
          path,
          JSON.stringify({
            nonce: randomUUID(),
            pid: process.pid,
            startIdentity,
            attemptId: exit.attemptId,
            expires: Date.now() + 10000,
          }),
        );
      };
      const killed = vi.fn(() => true);
      try {
        await runUntilExit(
          () =>
            runHostStart(
              {
                environment: "production",
                cwd: null,
                serviceLabel: "ai.traycer.host",
              },
              {
                ...scripted.deps,
                lifecycle: {
                  ...lifecycle,
                  ownStartIdentity: async () => startIdentity,
                },
                maxRelaunches: 1,
                sleep: async () => {},
                admitHostStartSpawn: async (
                  _options,
                  run,
                  _beside,
                  handoff,
                ) => {
                  if (scripted.children.length === 0)
                    return { kind: "ran", result: await run() };
                  handoff.onGranted(null);
                  if (edge === "before spawn") request();
                  const spawned = await run();
                  const child = scripted.children[1];
                  if (!child) throw new Error("missing successor");
                  child.kill = killed;
                  if (edge === "before grant acknowledgement") request();
                  return { kind: "ran", result: spawned };
                },
              },
            ),
          recorded,
        );
        expect(recorded.spawnCalls).toHaveLength(2);
        expect(killed).not.toHaveBeenCalled();
        expect(existsSync(path + ".accepted")).toBe(false);
      } finally {
        rmSync(path, { force: true });
        rmSync(path + ".accepted", { force: true });
      }
    },
  );

  it("acknowledges only the reaped child's removal request at the end of crash backoff", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const lifecycle = deps.lifecycle;
    if (!lifecycle) throw new Error("missing test lifecycle");
    const scripted = withScriptedAttempts(deps, [{ code: 1, signal: null }]);
    const home = hostHomeDir("production");
    const path = join(home, "remove-during-backoff.json");
    const nonce = randomUUID();
    const startIdentity: ProcessStartIdentity = "linux:boot 654";
    try {
      await runUntilExit(
        () =>
          runHostStart(
            {
              environment: "production",
              cwd: null,
              serviceLabel: "ai.traycer.host",
            },
            {
              ...scripted.deps,
              lifecycle: {
                ...lifecycle,
                ownStartIdentity: async () => startIdentity,
              },
              maxRelaunches: 1,
              sleep: async () => {
                const [exit] = recorded.previousExits;
                if (!exit) throw new Error("backoff without child exit");
                mkdirSync(home, { recursive: true });
                writeFileSync(
                  path,
                  JSON.stringify({
                    nonce,
                    pid: process.pid,
                    startIdentity,
                    attemptId: exit.attemptId,
                    expires: Date.now() + 10000,
                  }),
                );
              },
            },
          ),
        recorded,
      );
      expect(recorded.spawnCalls).toHaveLength(1);
      expect(recorded.exited).toBe(0);
      expect(
        JSON.parse(readFileSync(path + ".accepted", "utf8")),
      ).toMatchObject({ nonce });
    } finally {
      rmSync(path, { force: true });
      rmSync(path + ".accepted", { force: true });
    }
  });

  it("honours a stop that lands DURING the backoff, not just one already present", async () => {
    // Recheck stop intent after up to a minute of backoff. A stop is likely
    // while the host is down, and sampling only before sleep misses it.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 1, signal: null }]);
    let stopRequested = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            hasStopIntent: async () =>
              stopRequested ? ("stop" as const) : null,
            // The stop happens WHILE we are backing off.
            sleep: async () => {
              stopRequested = true;
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    // Propagating the child's failure can trigger a replacement supervisor
    // under launchd, systemd or the Scheduled Task. That supervisor sees the
    // older stop as already served and starts the host again.
    expect(recorded.exited).toBe(0);
  });

  it("honours a shutdown signal that lands DURING the backoff", async () => {
    // Same race through the POSIX door: `launchctl bootout` signals this
    // process mid-backoff. A boolean snapshot taken before the await cannot
    // see it, which is why the decision reads a live getter.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 1, signal: null }]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            sleep: async () => {
              process.emit("SIGTERM");
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("ends the backoff when a stop intent lands, instead of sleeping it out", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 1, signal: null }]);
    let stopRequested = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            hasStopIntent: async () =>
              stopRequested ? ("restart" as const) : null,
            // A backoff that never ends by itself.
            sleep: () => {
              stopRequested = true;
              return new Promise<void>(() => undefined);
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(77);
  });

  it("ends the real default attempt-lock wait with the stop marker and owed exit", async () => {
    rmSync(hostStopIntentPath("production"), { force: true });
    const holder = await spawnAttemptLockHolder(osHome.current);
    let intentWrittenDuringWait = false;
    const { recorded, deps } = makeRunStubs(
      sampleRecord("/opt/traycer/host/install/traycer-host"),
      null,
    );
    try {
      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...deps,
              maxRelaunches: 5,
              hasStopIntent: async (environment, nowMs, servedAtStartup) =>
                actionableStopIntentReason(environment, nowMs, servedAtStartup),
              admitHostStartSpawn: async (
                options,
                run,
                onAdmittedBeside,
                handoff,
              ) =>
                defaultRunHostStartDeps.admitHostStartSpawn(
                  options,
                  run,
                  onAdmittedBeside,
                  {
                    ...handoff,
                    stopRequested: async () => {
                      if (!intentWrittenDuringWait) {
                        await writeStopIntent("production", "restart");
                        intentWrittenDuringWait = true;
                      }
                      return handoff.stopRequested();
                    },
                  },
                ),
            },
          ),
        recorded,
      );

      expect(intentWrittenDuringWait).toBe(true);
      expect(recorded.spawnCalls).toHaveLength(0);
      expect(recorded.exited).toBe(77);
      expect(recorded.markers.map((marker) => marker.phase)).toEqual([
        "starting",
        "failed-to-spawn",
      ]);
      expect(recorded.markers[1]?.fields.error).toBe(
        "stop requested during admission",
      );
    } finally {
      await holder.release();
      rmSync(hostStopIntentPath("production"), { force: true });
    }
  }, 15_000);
});

// ---------------------------------------------------------------------------
// The exit code IS the refusal, on every route out of the loop.
//
// `decideRelaunch` returning `stop` only settles what THIS process does next.
// What the machine does next is decided by the number this process exits with,
// because launchd (`KeepAlive{SuccessfulExit:false}`), systemd
// (`Restart=on-failure`) and the Scheduled Task's `RestartOnFailure` all read a
// nonzero exit as a crash worth answering with a fresh supervisor - and that
// supervisor starts AFTER the stop intent was written, so it reads the record as
// already served and starts the host. A stop honoured with a nonzero exit is a
// stop that survives one process.
//
// Reported against the target-resolution branch; the same mistake was in all
// four, so these pin every one, plus the budget half that must NOT change.
// ---------------------------------------------------------------------------

describe("runHostStart - a stop exits 0 wherever it is honoured", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("exits 0, not 69, when a stop interrupts target-resolution retries", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 0, signal: null }]);
    let stopRequested = false;

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
          },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            // The install record never comes back, so every attempt fails to
            // resolve a target and the loop keeps retrying.
            readInstallRecord: async () => null,
            hasStopIntent: async () =>
              stopRequested ? ("stop" as const) : null,
            sleep: async () => {
              stopRequested = true;
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.exited).toBe(0);
  });

  it("still exits 69 when target resolution runs out of budget instead", async () => {
    // The other half, and the reason this is a `cause` rather than a blanket
    // "stop means 0": exhaustion deliberately hands the machine back to the
    // platform, and it needs the nonzero code to do that.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 0, signal: null }]);

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
          },
          {
            ...scripted.deps,
            maxRelaunches: 0,
            readInstallRecord: async () => null,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.exited).toBe(69);
  });

  it("exits 0, not 66, when a stop interrupts a throwing spawn", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let stopRequested = false;

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
          },
          {
            ...deps,
            maxRelaunches: 5,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              throw new Error("EBUSY: install swap in progress");
            },
            hasStopIntent: async () =>
              stopRequested ? ("stop" as const) : null,
            sleep: async () => {
              stopRequested = true;
            },
          },
        ),
      recorded,
    );

    expect(recorded.exited).toBe(0);
  });

  it("exits 0, not 66, when a stop interrupts an async spawn failure", async () => {
    // `spawn()` reporting through the `error` event rather than throwing is a
    // platform detail, so the two routes must not disagree about this either.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let stopRequested = false;

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
          },
          {
            ...deps,
            maxRelaunches: 5,
            spawn: (command, args, options) => {
              originalSpawn(command, args, options);
              const child = makeStubChild();
              setImmediate(() => {
                child.emit("error", new Error("ENOENT: bundle vanished"));
              });
              return asChildProcess(child);
            },
            hasStopIntent: async () =>
              stopRequested ? ("stop" as const) : null,
            sleep: async () => {
              stopRequested = true;
            },
          },
        ),
      recorded,
    );

    expect(recorded.exited).toBe(0);
  });
});

describe("runHostStart - relaunch loop, per-attempt isolation", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("arms the transition probe on the first attempt only", async () => {
    // The probe answers "did THIS transition succeed" - a one-shot verdict
    // owned by the install/restart lifecycle. A relaunch re-arming it would
    // overwrite that verdict with the outcome of unrelated recovery work.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const markerWrites: ProbeMarker[] = [];
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    // Every attempt needs a readable fd 3 or the probe observer cannot
    // attach and write verdict markers.
    let spawns = 0;
    const scripted = {
      deps: {
        ...deps,
        spawn: (command: string, args: readonly string[], options: object) => {
          spawns += 1;
          originalSpawn(command, args, options);
          const child = makeStubChild();
          Object.assign(child, {
            stdio: [null, null, null, new PassThrough()],
          });
          const code = spawns === 1 ? 2 : 0;
          setImmediate(() => {
            child.emit("exit", code, null);
          });
          return asChildProcess(child);
        },
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            probe: {
              transitionId: "t-1",
              probeNonce: "n-1",
              serviceLabel: "ai.traycer.host",
            },
          },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            readLiveProbeContext: async () => ({
              kind: "authorised" as const,
              context: {
                transitionId: "t-1",
                probeNonce: "n-1",
                serviceLabel: "ai.traycer.host",
              },
            }),
            attestProbeSupervisor: async () => ({
              serviceLabel: "ai.traycer.host",
              supervisorPid: process.pid,
              capturedAt: "2026-08-05T00:00:00.000Z",
            }),
            writeProbeMarker: async (_environment, marker) => {
              markerWrites.push(marker);
            },
            // Answer with a frame for whichever attempt is being observed
            // right now. `observeProbeStatus` discards a frame whose
            // `attemptId` does not match, so a fixed id here would make the
            // test vacuous in exactly the direction that hides the bug.
            readLayer0Frame: async () => {
              const ids = startingAttemptIds(recorded);
              return {
                kind: "frame" as const,
                frame: {
                  attemptId: ids[ids.length - 1] ?? "",
                  layer0: "acquired" as const,
                },
              };
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(2);
    // Both attempts open fd 3 and pass the flag: the status transport is
    // per-attempt now (the clean-exit branch reads every child's Layer 0
    // verdict from it). What stays one-shot is the PROBE - the observer that
    // turns a frame into a transition marker - so argv and stdio no longer
    // say anything about re-arming, and the marker counts below are the
    // whole assertion.
    const first = recorded.spawnCalls[0];
    const second = recorded.spawnCalls[1];
    expect(first?.args).toContain("--layer0-status-fd");
    expect(second?.args).toContain("--layer0-status-fd");
    expect((first?.stdio as unknown[]).length).toBe(4);
    expect((second?.stdio as unknown[]).length).toBe(4);
    // Spawn arguments alone cannot reveal an observer using stale context.
    // Two writes belong to the PROBE attempt: the observation
    // (`awaiting-readiness`, from its Layer-0 frame) and the finalization that
    // resolves it once the child's fate is known. Attempt 2 observing as well
    // would make it four, and would resolve a second terminal verdict over the
    // first - which is what "one-shot" forbids.
    expect(markerWrites).toHaveLength(2);
    expect(
      markerWrites.filter((m) => m.outcome.kind === "terminal"),
    ).toHaveLength(1);
  });

  it("releases the supervisor's log descriptor for every attempt", async () => {
    // The supervisor now outlives many attempts, and a sustained-uptime reset
    // can extend the loop indefinitely - so an fd opened per attempt and never
    // closed is an unbounded leak, not a bounded one.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 4, signal: null }]);
    const opened: number[] = [];
    const closed: number[] = [];
    let nextFd = 100;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 2,
            openLogFd: async () => {
              nextFd += 1;
              opened.push(nextFd);
              return nextFd;
            },
            closeLogFd: async (fd) => {
              closed.push(fd);
            },
          },
        ),
      recorded,
    );

    expect(opened).toHaveLength(3);
    expect(closed).toEqual(opened);
  });

  // The test above exercises ordinary child EXITS only, which is why removing
  // the close on the synchronous-throw path left it green. Each attempt-end
  // route gets its own case: an fd is a per-attempt resource, and "some paths
  // close it" is the shape of a leak, not the absence of one.
  const FD_RELEASE_CASES: ReadonlyArray<{
    readonly name: string;
    readonly arrange: (
      deps: Partial<RunHostStartDeps>,
      recorded: Recorded,
    ) => Partial<RunHostStartDeps>;
  }> = [
    {
      name: "a synchronous spawn throw",
      arrange: (deps) => {
        const originalSpawn = deps.spawn;
        if (originalSpawn === undefined) {
          throw new Error("test spawn dependency missing");
        }
        return {
          ...deps,
          spawn: (command, args, options) => {
            originalSpawn(command, args, options);
            throw new Error("EBUSY: install swap in progress");
          },
        };
      },
    },
    {
      name: "an asynchronous child spawn error",
      arrange: (deps) => {
        const originalSpawn = deps.spawn;
        if (originalSpawn === undefined) {
          throw new Error("test spawn dependency missing");
        }
        return {
          ...deps,
          spawn: (command, args, options) => {
            originalSpawn(command, args, options);
            const child = makeStubChild();
            setImmediate(() => {
              child.emit("error", new Error("ENOENT: no such file"));
            });
            return asChildProcess(child);
          },
        };
      },
    },
  ];

  for (const testCase of FD_RELEASE_CASES) {
    it(`releases the supervisor's log descriptor after ${testCase.name}`, async () => {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const opened: number[] = [];
      const closed: number[] = [];
      let nextFd = 200;
      const arranged = testCase.arrange(deps, recorded);

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...arranged,
              maxRelaunches: 0,
              openLogFd: async () => {
                nextFd += 1;
                opened.push(nextFd);
                return nextFd;
              },
              closeLogFd: async (fd) => {
                closed.push(fd);
              },
            },
          ),
        recorded,
      );

      expect(opened).toHaveLength(1);
      expect(closed).toEqual(opened);
    });
  }

  it("releases the supervisor's log descriptor when a stop preempts the spawn", async () => {
    // The pre-spawn guard returns without ever reaching the child, so it owns
    // the fd it just opened.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 0, signal: null }]);
    const opened: number[] = [];
    const closed: number[] = [];
    let nextFd = 300;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 0,
            openLogFd: async () => {
              nextFd += 1;
              opened.push(nextFd);
              return nextFd;
            },
            closeLogFd: async (fd) => {
              closed.push(fd);
            },
            hasStopIntent: async () => "stop" as const,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(0);
    expect(opened).toHaveLength(1);
    expect(closed).toEqual(opened);
  });
});

describe("runHostStart - relaunch loop, spawn-failure policy", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("retries a synchronous spawn throw on a relaunch, like the async one", async () => {
    // Whether `spawn()` throws or reports through the `error` event is a
    // platform detail. Letting the two disagree meant a transient EBUSY
    // mid-swap could still exit a supervisor that had budget left.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let calls = 0;
    const child = makeStubChild();

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 3,
            spawn: (command, args, options) => {
              calls += 1;
              originalSpawn(command, args, options);
              // Attempt 1 crashes; attempt 2's spawn throws synchronously.
              if (calls === 2) {
                throw new Error("EBUSY: install swap in progress");
              }
              setImmediate(() => {
                child.emit("exit", calls === 1 ? 7 : 0, null);
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    // 1 crash, 1 sync throw that was RETRIED, then a clean run.
    expect(calls).toBe(3);
    expect(recorded.exited).toBe(0);
  });

  it("leaves terminal evidence when a relaunch cannot resolve its target", async () => {
    // A `starting` marker alone cannot explain why a retry never spawned.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 3, signal: null }]);
    let reads = 0;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 1,
            readInstallRecord: async () => {
              reads += 1;
              // Attempt 1 resolves; the relaunch finds the install gone.
              return reads === 1 ? sampleRecord(exec) : null;
            },
          },
        ),
      recorded,
    );

    const failed = recorded.markers.filter(
      (m) => m.phase === "failed-to-spawn",
    );
    expect(failed).toHaveLength(1);
    expect(String(failed[0]?.fields.error)).toContain("HOST_NOT_INSTALLED");
  });

  it("retries a FIRST-attempt spawn failure when the service manager started it", async () => {
    // The Windows hole an attempt-number gate left open: a Scheduled Task
    // action that hits a transient EBUSY mid-swap on its very first spawn
    // exits, handing the machine back to the `RestartOnFailure` mechanism this
    // loop exists precisely because it cannot be relied on. Nothing is
    // listening to a service start, so it spends the budget instead.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let calls = 0;
    const child = makeStubChild();

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
          },
          {
            ...deps,
            maxRelaunches: 3,
            spawn: (command, args, options) => {
              calls += 1;
              originalSpawn(command, args, options);
              if (calls === 1) {
                throw new Error("EBUSY: install swap in progress");
              }
              setImmediate(() => {
                child.emit("exit", 0, null);
              });
              return asChildProcess(child);
            },
          },
        ),
      recorded,
    );

    expect(calls).toBe(2);
    expect(recorded.exited).toBe(0);
  });

  it("surfaces a FIRST-attempt spawn failure immediately for an interactive start", async () => {
    // The other half of the same decision. A person - or Desktop, which parses
    // the result envelope and is waiting on it - must not sit through the full
    // backoff ladder before being told the install is broken.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    let calls = 0;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 3,
            spawn: (command, args, options) => {
              calls += 1;
              originalSpawn(command, args, options);
              throw new Error("EBUSY: install swap in progress");
            },
          },
        ),
      recorded,
    );

    expect(calls).toBe(1);
    expect(recorded.exited).toBe(66);
  });

  it("retries a FIRST-attempt target-resolution failure only for a service start", async () => {
    // Same split, on the other failure route: a task action whose install
    // record is momentarily absent mid-swap retries, an interactive start
    // reports E_HOST_NOT_INSTALLED now.
    const serviceRun = makeRunStubs(sampleRecord(exec), null);
    const serviceScripted = withScriptedAttempts(serviceRun.deps, [
      { code: 0, signal: null },
    ]);
    let serviceReads = 0;

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
          },
          {
            ...serviceScripted.deps,
            maxRelaunches: 2,
            readInstallRecord: async () => {
              serviceReads += 1;
              return serviceReads === 1 ? null : sampleRecord(exec);
            },
          },
        ),
      serviceRun.recorded,
    );

    expect(serviceRun.recorded.spawnCalls).toHaveLength(1);
    expect(serviceRun.recorded.exited).toBe(0);

    const interactiveRun = makeRunStubs(sampleRecord(exec), null);
    const interactiveScripted = withScriptedAttempts(interactiveRun.deps, [
      { code: 0, signal: null },
    ]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...interactiveScripted.deps,
            maxRelaunches: 2,
            readInstallRecord: async () => null,
          },
        ),
      interactiveRun.recorded,
    );

    expect(interactiveRun.recorded.spawnCalls).toHaveLength(0);
    expect(interactiveRun.recorded.exited).toBe(69);
  });
});

describe("runHostStart - production defaults", () => {
  it("wires the real budget and backoff ladder when nothing is injected", async () => {
    // Every other test injects `maxRelaunches`, so without this the shipped
    // default (5) and the ladder are never exercised end to end.
    const exec = "/opt/traycer/host/install/traycer-host";
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 11, signal: null }]);
    const slept: number[] = [];
    const { maxRelaunches: _omitted, ...withoutBudget } = scripted.deps;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withoutBudget,
            sleep: async (ms) => {
              slept.push(ms);
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(MAX_CONSECUTIVE_RELAUNCHES + 1);
    expect(slept).toEqual([...RELAUNCH_BACKOFF_MS]);
    expect(recorded.exited).toBe(11);
  });

  it("keeps the backoff timer referenced so the supervisor survives the wait", async () => {
    // Every other test injects `sleep`, so the REAL one is otherwise never
    // exercised - and it is the only thing holding the event loop open during
    // a backoff. By then the child is dead, its stderr is closed and the log
    // descriptor has been released; signal listeners do not ref the loop and
    // neither does an awaited promise. An `unref()`ed timer here means Node
    // drains and exits 0 mid-wait, and the relaunch never happens - silently,
    // in production only.
    // Spy on the timer factory so this observes the handle created by `sleep`
    // itself, rather than comparing against unrelated process-wide timers.
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      const pending = defaultRunHostStartDeps.sleep(20);
      expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

      const timerResult = setTimeoutSpy.mock.results.at(-1);
      if (timerResult?.type !== "return") {
        throw new Error("sleep did not return a timer handle");
      }
      expect(timerResult.value.hasRef()).toBe(true);

      await pending;
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("keeps the raced-stop escalation timer referenced, and cancels it on demand", async () => {
    // Same argument as the backoff timer, one path over: this timer is the only
    // thing that ends an unbounded wait on a child that will not honour
    // SIGTERM. Unref'd, Node could decide the supervisor had nothing left to do
    // and exit while the host it was told to stop kept serving.
    const countTimers = (): number =>
      process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

    const before = countTimers();
    let fired = false;
    const cancel = defaultRunHostStartDeps.escalateAfter(60_000, () => {
      fired = true;
    });
    const during = countTimers();
    cancel();

    expect(during).toBe(before + 1);
    // And the canceller really cancels - otherwise the ordinary path leaks a
    // 30s timer per attempt.
    expect(countTimers()).toBeLessThan(during);
    expect(fired).toBe(false);
  });

  it("gives a raced stop longer than the host's own force-exit watchdog", async () => {
    // Derived, not chosen. A functioning host arms its own force-exit watchdog,
    // so a grace at or below it would SIGKILL hosts that were moments from
    // completing the exact shutdown we asked for. This is the assertion that
    // fails if someone later "tunes" the constant down to a literal.
    expect(RACED_STOP_KILL_GRACE_MS).toBeGreaterThan(SHUTDOWN_FORCE_EXIT_MS);
  });
});

describe("runHostStart - stop signals outside the child-running window", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("does not spawn when a shutdown signal arrives during per-attempt setup", async () => {
    // Installing the signal handlers once, up front, SUPPRESSES Node's default
    // "die on SIGTERM". The single-shot supervisor relied on that default: it
    // registered its handler only after spawning, so a signal during setup
    // killed the process. Setup is a chain of awaits, and a stop landing in it
    // must not be followed by a brand-new child that never received it.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            maxRelaunches: 5,
            // Stand in for any await in the setup chain.
            openLogFd: async () => {
              process.emit("SIGTERM");
              return 42;
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.exited).toBe(0);
  });

  it("ignores the stop intent it saw at startup, so the next crash is recoverable", async () => {
    // Stop the host, log back in inside the sentinel's freshness window, and
    // the new supervisor must not read the previous stop as still in progress
    // and refuse to recover its OWN child's first crash.
    //
    // Remember the startup record's identity. Clearing the file could erase
    // a stop written after invocation. The stub checks that identity.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: 5, signal: null },
      { code: 0, signal: null },
    ]);
    const startupRecord = {
      requestedAt: "2026-08-06T12:00:00.000Z",
      requestedByPid: 4242,
    };
    let servedSeen: StopIntentIdentity | null = null;
    let sawIdentity = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            readStopIntentIdentity: async () => startupRecord,
            hasStopIntent: async (_environment, _nowMs, servedAtStartup) => {
              servedSeen = servedAtStartup;
              sawIdentity = true;
              // The record on disk IS the one this supervisor started with, so
              // its own start already answered it. Deliberately no clock here:
              // that is the whole point of the identity rule.
              return servedAtStartup === null ? ("stop" as const) : null;
            },
          },
        ),
      recorded,
    );

    // The supervisor actually handed down the startup identity rather than
    // null, which would make every pre-existing record look actionable.
    expect(sawIdentity).toBe(true);
    expect(servedSeen).toEqual(startupRecord);
    // The crash WAS recovered rather than misread as part of the old stop.
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
  });

  it("does not spawn when stop intent lands during the FIRST attempt's setup", async () => {
    // The Windows shape, and the one a POSIX-only latch cannot see: `schtasks
    // /End` never signals this process, so `shuttingDown` stays false forever.
    // The stopper writes intent and scans for a child while the supervisor is
    // still opening its log - finding nothing to kill, because nothing has
    // been spawned yet. Without an intent read at the spawn boundary the
    // supervisor then starts a host after `host stop` already returned.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 0, signal: null }]);
    let stopRequested = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            openLogFd: async () => {
              stopRequested = true;
              return 42;
            },
            hasStopIntent: async () =>
              stopRequested ? ("stop" as const) : null,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.exited).toBe(0);
    // The attempt already wrote `starting` before the guard ran, and
    // `spawn-evidence.ts` pairs that against a terminal marker. Leaving it
    // unpaired makes a cleanly stopped host read as an attempt still in
    // progress.
    expect(recorded.markers.map((m) => m.phase)).toEqual([
      "starting",
      "failed-to-spawn",
    ]);
  });

  it("does not spawn when stop intent lands during a RELAUNCH's setup", async () => {
    // Same hole one attempt later: `decideRelaunch` re-reads intent around the
    // backoff, but per-attempt setup is a chain of awaits AFTER that read, and
    // a stop can complete inside it.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [{ code: 9, signal: null }]);
    let attempts = 0;
    let stopRequested = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            openLogFd: async () => {
              attempts += 1;
              // Lands while attempt 2 is setting up - after the post-backoff
              // re-read has already passed.
              if (attempts === 2) stopRequested = true;
              return 42;
            },
            hasStopIntent: async () =>
              stopRequested ? ("stop" as const) : null,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });
});

describe("runHostStart - a stop that lands INSIDE the pre-spawn read", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("does not spawn when the signal arrives during the intent read itself", async () => {
    // The narrowest window in the pre-spawn guard, and the one operand order
    // decides. `||` short-circuits: asking `shuttingDown` FIRST reads it as of
    // before the intent await, so a signal delivered while that read is in
    // flight is invisible to the condition it is supposed to trip.
    //
    // Nothing downstream caught it either. The handler latches and forwards to
    // `currentChild`, still null this early, so the signal reached no process;
    // and the post-spawn guard is gated on `!shuttingDown`, which the latch had
    // just made false. The supervisor created a child AFTER a stop, never
    // signalled it, and sat waiting on it.
    //
    // `hasStopIntent` returning false is not a contrived stub: it is what
    // `launchctl bootout`, `systemctl stop`, and a CLI stop whose best-effort
    // intent write failed all look like. On those paths the signal IS the whole
    // notification.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    // Scripted so a regression spawns and then EXITS rather than hanging the
    // suite - the assertion below, not a timeout, is what reports it.
    const scripted = withScriptedAttempts(deps, [{ code: 0, signal: null }]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            hasStopIntent: async () => {
              process.emit("SIGTERM");
              return null;
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.exited).toBe(0);
  });
});

describe("runHostStart - a marker write must never cost the host", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("still recovers a crash when every marker write fails", async () => {
    // Marker writes are diagnostic. Letting EBUSY, EACCES or ENOSPC escape
    // would produce exit 1, which the Windows Scheduled Task may leave
    // without a replacement supervisor.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: 7, signal: null },
      { code: 0, signal: null },
    ]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            writeMarker: async () => {
              throw new Error("EBUSY: marker file momentarily locked");
            },
          },
        ),
      recorded,
    );

    // The crash was recovered on the evidence path's own failure: two spawns,
    // clean exit. Losing a line of evidence is the whole cost.
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
  });
});

describe("runHostStart - per-attempt setup failures stay inside the budget", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("spends an attempt and retries when opening the log fd fails mid-ladder", async () => {
    // A Windows scanner or transient EACCES can block `openLogFd`. An
    // uncaught error would mean exit 1, which the Scheduled Task may leave
    // without a replacement supervisor.
    //
    // It is NOT diagnostics, so swallowing it would be wrong too: the attempt
    // genuinely cannot proceed. The right answer is the policy target
    // resolution and spawn already had - cost an attempt, then retry.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: 7, signal: null },
      { code: 0, signal: null },
    ]);
    let opens = 0;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...scripted.deps,
            maxRelaunches: 5,
            openLogFd: async () => {
              opens += 1;
              if (opens === 2) {
                throw new Error("EACCES: host.log momentarily unopenable");
              }
              return 42;
            },
          },
        ),
      recorded,
    );

    // Attempt 1 spawned and crashed, attempt 2 died in setup and cost a slot,
    // attempt 3 spawned and exited cleanly.
    expect(opens).toBe(3);
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
    // The failed attempt still left a paired terminal marker behind.
    expect(recorded.markers.some((m) => m.phase === "failed-to-spawn")).toBe(
      true,
    );
  });
});

describe("runHostStart - a child that yields to an incumbent still exiting", () => {
  // A retiring host can stop serving yet hold the Layer 0 lock beyond
  // the replacement child's 750ms retry window. If the supervisor treats
  // the child's decline as an intentional stop, launchd sees a clean exit
  // and has no reason to restart it.
  //
  // The child's own verdict tells the two apart: a decline NAMES the pid it
  // lost to. A clean exit carrying that verdict is a wait, not a stop.
  const exec = "/opt/traycer/host/install/traycer-host";
  const incumbentPid = 1098;

  /**
   * Every attempt gets a child with a readable fd 3 and exits 0. The first
   * attempt's frame declines in favour of `incumbentPid` with the evidence
   * given; every later attempt's frame is `acquired`, so the supervisor's own
   * clean-exit policy ends the run once the relaunch has happened.
   */
  function withYieldingFirstAttempt(
    recorded: Recorded,
    deps: Partial<RunHostStartDeps>,
    evidence:
      | {
          readonly kind: "pid-metadata";
          readonly pid?: number;
          readonly startedAt?: string;
        }
      | { readonly kind: "held-retry-window" },
  ): Partial<RunHostStartDeps> {
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    return {
      ...deps,
      maxRelaunches: 5,
      spawn: (command, args, options) => {
        originalSpawn(command, args, options);
        const child = makeStubChild();
        const status = new PassThrough();
        Object.assign(child, { stdio: [null, null, null, status] });
        setImmediate(() => {
          status.end();
          child.emit("exit", 0, null);
        });
        return asChildProcess(child);
      },
      readLayer0Frame: async (): Promise<Layer0FrameRead> => {
        const ids = startingAttemptIds(recorded);
        const attemptId = ids[ids.length - 1] ?? "";
        if (ids.length > 1) {
          return { kind: "frame", frame: { attemptId, layer0: "acquired" } };
        }
        return {
          kind: "frame",
          frame: {
            attemptId,
            layer0: "declined",
            incumbentEvidence:
              evidence.kind === "pid-metadata"
                ? {
                    kind: "pid-metadata",
                    pid: evidence.pid ?? incumbentPid,
                    hostId: "host-a",
                    // Old by default: a lock far past the boot ceiling, so
                    // the never-evict rows below have to EARN their answer
                    // from pid.json rather than from a young lock.
                    startedAt: evidence.startedAt ?? "2026-10-16T00:34:11.000Z",
                  }
                : {
                    kind: "held-retry-window",
                    lockPath: "/tmp/lifecycle.lock",
                    observedForMs: 750,
                  },
          },
        };
      },
    };
  }

  it("waits for the named incumbent to exit, then respawns instead of exiting 0", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const sleeps: number[] = [];
    const livenessProbes: number[] = [];
    // Alive for three polls - the dying host still tearing down - then gone.
    let aliveFor = 3;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: (pid) => {
              livenessProbes.push(pid);
              aliveFor -= 1;
              return aliveFor >= 0;
            },
            sleep: async (ms) => {
              sleeps.push(ms);
            },
          },
        ),
      recorded,
    );

    // The load-bearing assertion: the host came back from THIS supervisor.
    // Before the fix the run ends at one spawn and exit 0, which is the
    // outage - launchd does not relaunch a job that exited cleanly.
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
    // It waited on the pid the child named, not on a clock: one poll per
    // "still alive" answer, and the respawn followed the first "gone".
    expect(livenessProbes.every((pid) => pid === incumbentPid)).toBe(true);
    expect(sleeps).toEqual([
      YIELDED_INCUMBENT_EXIT_POLL_MS,
      YIELDED_INCUMBENT_EXIT_POLL_MS,
      YIELDED_INCUMBENT_EXIT_POLL_MS,
    ]);
    // A yield is not a crash: no crash evidence, no crash budget spent.
    expect(
      recorded.markers.filter((marker) => marker.phase === "crashed"),
    ).toHaveLength(0);
    expect(recorded.findCrashReportCalls).toHaveLength(0);
    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message ===
          "Host supervisor relaunching after the incumbent it yielded to exited",
      ),
    ).toBe(true);
    // The verdict can only be read if EVERY attempt opens the status pipe and
    // authorises the host to write into it - not just a probed first attempt.
    for (const call of recorded.spawnCalls) {
      const flagAt = call.args.indexOf("--layer0-status-fd");
      expect(flagAt).toBeGreaterThanOrEqual(0);
      expect(call.args[flagAt + 1]).toBe("3");
      expect(Array.isArray(call.stdio) ? call.stdio.length : 0).toBe(4);
    }
  });

  /** The fixture lock's `startedAt`, as `withYieldingFirstAttempt` reports it. */
  const fixtureLockStartedAtMs = Date.parse("2026-10-16T00:34:11.000Z");

  /**
   * The teardown port as the still-alive branch reads it: pid.json (or none)
   * and the identity verdict on whatever it names, with every signal the
   * supervisor sends to a non-child pid recorded.
   */
  function withIncumbentRecords(
    deps: Partial<RunHostStartDeps>,
    records: {
      readonly pidRecord: HostPidMetadata | null | "unreadable";
      readonly verdict?: PublishedProcessIdentityVerdict;
      // The OS start time of the live pid. Defaults to a process that is
      // older than the fixture lock, i.e. the one that took it.
      readonly processStartedAtMs?: number | null;
    },
  ): {
    readonly deps: Partial<RunHostStartDeps>;
    readonly signals: Array<{ pid: number; signal: string }>;
  } {
    const baseLifecycle = deps.lifecycle;
    if (baseLifecycle === undefined) {
      throw new Error("test lifecycle dependency missing");
    }
    const signals: Array<{ pid: number; signal: string }> = [];
    return {
      signals,
      deps: {
        ...deps,
        signalProcess: (pid, signal) => {
          signals.push({ pid, signal });
        },
        readPidMetadataEvidence: async () =>
          records.pidRecord === "unreadable"
            ? { kind: "unreadable", cause: "EACCES" }
            : records.pidRecord === null
              ? { kind: "absent" }
              : { kind: "read", metadata: records.pidRecord },
        readProcessStartTimeMs: () =>
          records.processStartedAtMs === undefined
            ? fixtureLockStartedAtMs - 1_000
            : records.processStartedAtMs,
        lifecycle: {
          ...baseLifecycle,
          teardown: {
            ...baseLifecycle.teardown,
            verifyPublishedInstance: async () =>
              records.verdict ?? "indeterminate",
          },
        },
      },
    };
  }

  const wholeWaitPolls = Math.ceil(
    YIELDED_INCUMBENT_EXIT_WAIT_MS / YIELDED_INCUMBENT_EXIT_POLL_MS,
  );
  const killGracePolls = Math.ceil(
    STALE_INCUMBENT_KILL_GRACE_MS / YIELDED_INCUMBENT_EXIT_POLL_MS,
  );
  const reapPolls = Math.ceil(
    STALE_INCUMBENT_REAP_WAIT_MS / YIELDED_INCUMBENT_EXIT_POLL_MS,
  );

  it("keeps the never-evict policy when the incumbent outlives the whole wait and pid.json names it", async () => {
    // A genuine second host - serving, not dying - is exactly what the
    // incumbent guard exists to leave alone. The wait is bounded by the
    // host's own force-exit watchdog: a host that has not exited by then is
    // not exiting. What makes it a SERVING host, and not a wedged one, is
    // the pid.json it published and still owns - the lock here is old.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, {
      pidRecord: hostPidRecord(incumbentPid),
      verdict: "current",
    });
    const sleeps: number[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => true,
            sleep: async (ms) => {
              sleeps.push(ms);
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(sleeps).toHaveLength(wholeWaitPolls);
    expect(signals).toEqual([]);
    const left = recorded.loggerWarns.find(
      (entry) =>
        entry.message ===
        "Host supervisor leaving a live incumbent in place - it did not exit within the wait",
    );
    expect(left?.fields.standing).toBe("serving");
  });

  it("leaves a serving incumbent alone when its identity cannot be verified", async () => {
    // `indeterminate` (and `dead`, which contradicts the liveness poll) are
    // inconclusive, and inconclusive fails toward leaving: only `mismatch`
    // says the record is an earlier process's.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, {
      pidRecord: hostPidRecord(incumbentPid),
      verdict: "indeterminate",
    });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => true,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(signals).toEqual([]);
  });

  it("leaves an unpublished incumbent alone while its lock is younger than the boot ceiling", async () => {
    // No pid.json yet and a lock taken moments ago: a host still coming up
    // (a freshly downloaded binary's first exec can take minutes). Not ours
    // to end; the next supervisor cycle will find pid.json or an old lock.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, { pidRecord: null });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
              startedAt: new Date().toISOString(),
            }),
            isProcessAlive: () => true,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(signals).toEqual([]);
    const left = recorded.loggerWarns.find(
      (entry) =>
        entry.message ===
        "Host supervisor leaving a live incumbent in place - it did not exit within the wait",
    );
    expect(left?.fields.standing).toBe("booting");
  });

  it("leaves an unpublished incumbent alone when the lock's age cannot be read", async () => {
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, { pidRecord: null });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
              startedAt: "not-a-time",
            }),
            isProcessAlive: () => true,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(signals).toEqual([]);
    const left = recorded.loggerWarns.find(
      (entry) =>
        entry.message ===
        "Host supervisor leaving a live incumbent in place - it did not exit within the wait",
    );
    expect(left?.fields.standing).toBe("indeterminate");
    expect(left?.fields.reason).toBe("lock-time-unparseable");
  });

  it("leaves the incumbent alone when pid.json exists but cannot be read", async () => {
    // Unreadable is not absent: a torn write or a permission slip on a file
    // that may well name this pid. The teardown port's `readPidMetadata`
    // folds that into `null`, which is why the classifier reads EVIDENCE.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, {
      pidRecord: "unreadable",
    });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => true,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(signals).toEqual([]);
    const left = recorded.loggerWarns.find(
      (entry) =>
        entry.message ===
        "Host supervisor leaving a live incumbent in place - it did not exit within the wait",
    );
    expect(left?.fields.reason).toBe("pid-json-unreadable");
  });

  it("leaves a pid that started after the lock was taken - a recycled pid, not the holder", async () => {
    // The frame's pid was the lock holder when the child read it, a whole
    // wait ago. A process that began after the lock's own `startedAt`
    // cannot be the one that took it, whatever else is missing.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, {
      pidRecord: null,
      processStartedAtMs: fixtureLockStartedAtMs + 60_000,
    });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => true,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(signals).toEqual([]);
    const left = recorded.loggerWarns.find(
      (entry) =>
        entry.message ===
        "Host supervisor leaving a live incumbent in place - it did not exit within the wait",
    );
    expect(left?.fields.standing).toBe("recycled");
    expect(left?.fields.startedAfterLockByMs).toBe(60_000);
  });

  it("leaves the incumbent alone when the OS will not say when the pid started", async () => {
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, {
      pidRecord: null,
      processStartedAtMs: null,
    });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => true,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(signals).toEqual([]);
    const left = recorded.loggerWarns.find(
      (entry) =>
        entry.message ===
        "Host supervisor leaving a live incumbent in place - it did not exit within the wait",
    );
    expect(left?.fields.reason).toBe("process-start-unreadable");
  });

  it.each([
    ["zero, the caller's own process group", 0],
    ["a negative, a process group", -1],
    ["a fraction", 1098.5],
    ["pid 1", 1],
    ["this supervisor's own pid", process.pid],
  ])(
    "treats a frame naming %s as naming nothing: no wait, no signal, exit 0",
    async (_label, badPid) => {
      // The decoder accepts any number; `process.kill` does not read every
      // number as a pid. None of these can be a process a child of ours
      // yielded to, so the answer is the no-pid answer: today's exit 0.
      const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
      const { deps, signals } = withIncumbentRecords(base, { pidRecord: null });
      const livenessProbes: number[] = [];

      await runUntilExit(
        () =>
          runHostStart(
            { environment: "production", cwd: null },
            {
              ...withYieldingFirstAttempt(recorded, deps, {
                kind: "pid-metadata",
                pid: badPid,
              }),
              isProcessAlive: (pid) => {
                livenessProbes.push(pid);
                return true;
              },
            },
          ),
        recorded,
      );

      expect(recorded.spawnCalls).toHaveLength(1);
      expect(recorded.exited).toBe(0);
      expect(livenessProbes).toEqual([]);
      expect(signals).toEqual([]);
    },
  );

  it("evicts a wedged incumbent - alive, unpublished, lock past the boot ceiling - and relaunches", async () => {
    // Teardown removes pid.json first. A live holder stuck in Node's exit
    // path can keep the lock beyond the boot ceiling without publishing.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, { pidRecord: null });
    const sleeps: number[] = [];
    const livenessProbes: number[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: (pid) => {
              livenessProbes.push(pid);
              return signals.length === 0;
            },
            sleep: async (ms) => {
              sleeps.push(ms);
            },
          },
        ),
      recorded,
    );

    expect(signals).toEqual([{ pid: incumbentPid, signal: "SIGTERM" }]);
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
    expect(livenessProbes.every((pid) => pid === incumbentPid)).toBe(true);
    // The whole wait first - eviction is never the first answer - and then
    // the first poll after SIGTERM found it gone.
    expect(sleeps).toHaveLength(wholeWaitPolls);
    expect(
      recorded.loggerWarns.some(
        (entry) =>
          entry.message ===
          "Host supervisor evicting a wedged incumbent - alive past the wait, publishing no pid.json, holding a lock older than the boot ceiling",
      ),
    ).toBe(true);
    const relaunched = recorded.loggerInfos.find(
      (entry) =>
        entry.message ===
        "Host supervisor relaunching after the incumbent it yielded to exited",
    );
    expect(relaunched?.fields.evicted).toBe(true);
    // Not a crash: no crash evidence, no crash budget spent.
    expect(
      recorded.markers.filter((marker) => marker.phase === "crashed"),
    ).toHaveLength(0);
  });

  it("evicts a wedged incumbent whose pid.json belongs to an earlier process", async () => {
    // A `mismatch` verdict is the one answer that says the record is NOT the
    // live pid's: a stale file from a recycled pid. The live holder is then
    // as unpublished as if there were no file at all.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, {
      pidRecord: hostPidRecord(incumbentPid),
      verdict: "mismatch",
    });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => signals.length === 0,
          },
        ),
      recorded,
    );

    expect(signals).toEqual([{ pid: incumbentPid, signal: "SIGTERM" }]);
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
  });

  it("escalates a wedged incumbent that ignores SIGTERM to SIGKILL after the host's own exit bound", async () => {
    // A host parked past `process.exit` has no main thread left to run a
    // SIGTERM handler; only SIGKILL reaches it. The grace is the host's own
    // force-exit bound so a host that CAN still exit cleanly gets to.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, { pidRecord: null });
    const sleeps: number[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () =>
              !signals.some((entry) => entry.signal === "SIGKILL"),
            sleep: async (ms) => {
              sleeps.push(ms);
            },
          },
        ),
      recorded,
    );

    expect(signals).toEqual([
      { pid: incumbentPid, signal: "SIGTERM" },
      { pid: incumbentPid, signal: "SIGKILL" },
    ]);
    expect(sleeps).toHaveLength(wholeWaitPolls + killGracePolls);
    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
    expect(
      recorded.loggerWarns.some(
        (entry) =>
          entry.message ===
          "Host supervisor escalating the wedged incumbent to SIGKILL",
      ),
    ).toBe(true);
  });

  it("falls back to leaving the incumbent when even SIGKILL does not take", async () => {
    // Not ours to end after all (another user's process, or one the kernel
    // holds). The never-evict answer stands, exit 0, and the next cycle
    // tries again.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, { pidRecord: null });
    const sleeps: number[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => true,
            sleep: async (ms) => {
              sleeps.push(ms);
            },
          },
        ),
      recorded,
    );

    expect(signals.map((entry) => entry.signal)).toEqual([
      "SIGTERM",
      "SIGKILL",
    ]);
    expect(sleeps).toHaveLength(wholeWaitPolls + killGracePolls + reapPolls);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(
      recorded.loggerWarns.some(
        (entry) =>
          entry.message ===
          "Host supervisor leaving a live incumbent in place - it survived SIGKILL",
      ),
    ).toBe(true);
  });

  it("survives a signal the OS refuses and answers from liveness", async () => {
    // EPERM / ESRCH: logged, never thrown through the supervisor. The pid is
    // gone by the next poll here (ESRCH's case), so the relaunch follows.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps } = withIncumbentRecords(base, { pidRecord: null });
    let signalled = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            signalProcess: () => {
              signalled = true;
              throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
            },
            isProcessAlive: () => !signalled,
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(2);
    expect(recorded.exited).toBe(0);
    expect(
      recorded.loggerWarns.some(
        (entry) =>
          entry.message ===
          "Host supervisor could not signal the wedged incumbent",
      ),
    ).toBe(true);
  });

  it("sends nothing when a stop latches while the standing is being read", async () => {
    // The classifier awaits pid.json between the wait and the first signal.
    // A stop that lands inside that read is a newer instruction than the
    // eviction: no SIGTERM goes out, and the supervisor exits 0 as it does
    // for a stop during the wait itself.
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, { pidRecord: null });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => true,
            readPidMetadataEvidence: async () => {
              process.emit("SIGTERM");
              return { kind: "absent" };
            },
          },
        ),
      recorded,
    );

    expect(signals).toEqual([]);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message === "Host supervisor not relaunching - shutting down" &&
          entry.fields.observed === "during-eviction",
      ),
    ).toBe(true);
  });

  it("honours a stop that latches during the eviction grace", async () => {
    const { recorded, deps: base } = makeRunStubs(sampleRecord(exec), null);
    const { deps, signals } = withIncumbentRecords(base, { pidRecord: null });

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => {
              if (signals.length === 1) process.emit("SIGTERM");
              return true;
            },
          },
        ),
      recorded,
    );

    expect(signals).toEqual([{ pid: incumbentPid, signal: "SIGTERM" }]);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message === "Host supervisor not relaunching - shutting down" &&
          entry.fields.observed === "during-eviction",
      ),
    ).toBe(true);
  });

  it("abandons the wait when a shutdown signal latches, exit 0", async () => {
    // `launchctl bootout` / `systemctl stop` reach this supervisor as a
    // signal while it is polling. The wait is raced against the latch like
    // the backoff is, so the stop is honoured within one poll, not after the
    // whole bound - and with no record standing it exits 0 and stays down.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const sleeps: number[] = [];
    let livenessProbes = 0;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => {
              livenessProbes += 1;
              // Latched from inside the second poll: the handler sets the
              // flag and resolves `shutdownRequested` before this returns.
              if (livenessProbes === 2) process.emit("SIGTERM");
              return true;
            },
            sleep: async (ms) => {
              sleeps.push(ms);
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    // Two polls, not the full bound.
    expect(sleeps).toEqual([
      YIELDED_INCUMBENT_EXIT_POLL_MS,
      YIELDED_INCUMBENT_EXIT_POLL_MS,
    ]);
    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message === "Host supervisor not relaunching - shutting down" &&
          entry.fields.reason === "yielded-to-incumbent",
      ),
    ).toBe(true);
  });

  it("does not wait on a PROBED attempt's decline", async () => {
    // A transition probe skips the incumbent gate and is EXPECTED to decline
    // against the live host it is reclaiming from: its product is the marker,
    // and the desktop owns the next step. Holding that supervisor for the
    // whole bound - or relaunching from under the desktop's kickstart - would
    // be a new behaviour on a path the wait was never meant for.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const sleeps: number[] = [];
    const markerWrites: ProbeMarker[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            probe: {
              transitionId: "t-yield",
              probeNonce: "n-yield",
              serviceLabel: "ai.traycer.host",
            },
          },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => true,
            sleep: async (ms) => {
              sleeps.push(ms);
            },
            readLiveProbeContext: async () => ({
              kind: "authorised" as const,
              context: {
                transitionId: "t-yield",
                probeNonce: "n-yield",
                serviceLabel: "ai.traycer.host",
              },
            }),
            attestProbeSupervisor: async () => ({
              serviceLabel: "ai.traycer.host",
              supervisorPid: process.pid,
              capturedAt: "2026-10-18T21:37:52.000Z",
            }),
            writeProbeMarker: async (_environment, marker) => {
              markerWrites.push(marker);
            },
          },
        ),
      recorded,
    );

    // The probe ran (its verdict was recorded) and the supervisor ended at
    // once, as before: one spawn, no polls, exit 0.
    expect(
      markerWrites.some((marker) => marker.outcome.kind === "lock-declined"),
    ).toBe(true);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(sleeps).toEqual([]);
    expect(recorded.exited).toBe(0);
  });

  it("honours a restart intent found once the incumbent has exited, exit 77", async () => {
    // The wait is a window like the admission wait and the backoff: a stop
    // announced inside it is a newer instruction than the relaunch. `restart`
    // is the reason that owes a comeback, so it exits RESTART_OWED, never 0.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    let incumbentGone = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "pid-metadata",
            }),
            isProcessAlive: () => {
              const alive = !incumbentGone;
              incumbentGone = true;
              return alive;
            },
            hasStopIntent: async () => (incumbentGone ? "restart" : null),
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(77);
  });

  it("exits 0 as before when the decline names no pid to wait for", async () => {
    // `held-retry-window` is a flock that nothing attests: there is no process
    // to wait on, so there is nothing this branch can add to today's answer.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const livenessProbes: number[] = [];

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...withYieldingFirstAttempt(recorded, deps, {
              kind: "held-retry-window",
            }),
            isProcessAlive: (pid) => {
              livenessProbes.push(pid);
              return true;
            },
          },
        ),
      recorded,
    );

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(livenessProbes).toEqual([]);
  });
});

describe("runHostStart - a SERVICE launch refused as busy exits non-zero so it is retried", () => {
  // `host download` holds the execution segment throughout transfer, so
  // mutual exclusion can block service admission before `dispositionFor`.
  // The download never restarts the host. A busy service launch must exit
  // nonzero for launchd's `KeepAlive.SuccessfulExit = false` to retry it.
  const exec = "/opt/traycer/host/install/traycer-host";
  const busy = { kind: "busy" as const, holder: null };

  it("service-manager launch + busy -> exit 76 (launchd relaunches a non-zero exit)", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const refused: Partial<RunHostStartDeps> = {
      ...deps,
      admitHostStartSpawn: async () => busy,
    };

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host.agent",
          },
          refused,
        ),
      recorded,
    );

    expect(recorded.exited).toBe(76);
    expect(recorded.spawnCalls).toHaveLength(0);
  });

  it("Q13: the busy refusal is an INFO keyed by attempt id, carrying no account identifiers", async () => {
    // Expected lock contention belongs at INFO because the manager retries.
    // INFO and above must never include account or user identifiers.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const refused: Partial<RunHostStartDeps> = {
      ...deps,
      admitHostStartSpawn: async () => busy,
    };

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host.agent",
          },
          refused,
        ),
      recorded,
    );

    const retryLine = recorded.loggerInfos.find((entry) =>
      entry.message.includes("so the service manager retries"),
    );
    expect(retryLine).toBeDefined();
    // Check the entire field set to catch additional identifiers. Pin the
    // reason text too because nearby `describeHostStartAdmission` branches
    // interpolate record contents.
    expect(retryLine?.fields).toEqual({
      environment: "production",
      attemptId: expect.any(String),
      reason:
        "another update execution segment currently owns the restart boundary",
    });
    // And pin the level by where the line ISN'T. Without this a future edit
    // that emits BOTH an info and a warn passes, because the assertion above
    // only looks in one sink.
    expect(
      recorded.loggerWarns.filter((entry) =>
        entry.message.includes("so the service manager retries"),
      ),
    ).toHaveLength(0);
  });

  it("INTERACTIVE launch + busy -> still exit 0, unchanged", async () => {
    // The scoping half. An interactive or Desktop-driven start has a caller
    // watching that can decide for itself, so its exit semantics must not move;
    // turning every busy refusal non-zero was the fleet-wide change this was
    // deliberately narrowed away from.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const refused: Partial<RunHostStartDeps> = {
      ...deps,
      admitHostStartSpawn: async () => busy,
    };

    await runUntilExit(
      () => runHostStart({ environment: "production", cwd: null }, refused),
      recorded,
    );

    expect(recorded.exited).toBe(0);
    expect(recorded.spawnCalls).toHaveLength(0);
  });

  it("service launch refused for a NON-busy reason -> still exit 0", async () => {
    // Only `busy` is transient. `lock-not-live`, `nonterminal-attempt`,
    // `record-fail-closed` and `held-in-process` are states a relaunch cannot
    // clear, so retrying them would be a throttled crash loop rather than a
    // recovery - the exact failure this suite already records for exit 69.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const refused: Partial<RunHostStartDeps> = {
      ...deps,
      admitHostStartSpawn: async () => ({
        kind: "lock-not-live" as const,
        verdict: { kind: "lost" as const, observed: null },
      }),
    };

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host.agent",
          },
          refused,
        ),
      recorded,
    );

    expect(recorded.exited).toBe(0);
    expect(recorded.spawnCalls).toHaveLength(0);
  });

  it("Q9: a relaunch admitted BESIDE a durable attempt announces it once, on the injected logger", async () => {
    // The supervisor now admits an interrupted record whose own next act is
    // starting the host, and leaves that record untouched for recovery. The
    // host simply comes up, so without this line nothing distinguishes "the
    // host is up" from "the host is up and an update is still outstanding" -
    // and the record is cleared only by the `host update` claim path, which
    // nobody has run yet.
    //
    // The INJECTED logger is half the assertion. Emitting from inside the
    // admission would have to build a logger of its own, which writes to the
    // real `~/.traycer/cli/cli.log`; routing the announcement out through a
    // callback is what keeps it observable here and inside the sandbox.
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const standing = {
      schemaVersion: 2 as const,
      attemptId: "attempt-wedged",
      generation: 1,
      sequence: 9,
      trigger: "manual" as const,
      targetVersion: "2.0.0",
      phase: "restarting" as const,
      execution: "active" as const,
      continuation: "activate" as const,
      progress: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      completedAt: null,
      error: null,
    };
    const admitted: Partial<RunHostStartDeps> = {
      ...withChildExit(deps, child, 0, null),
      admitHostStartSpawn: async (_options, run, onAdmittedBeside) => {
        onAdmittedBeside(standing);
        return { kind: "ran" as const, result: await run() };
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host.agent",
          },
          admitted,
        ),
      recorded,
    );

    const announcements = recorded.loggerInfos.filter((entry) =>
      entry.message.includes("durable update attempt"),
    );
    expect(announcements).toHaveLength(1);
    expect(announcements[0]?.fields).toMatchObject({
      attemptId: "attempt-wedged",
      phase: "restarting",
      execution: "active",
      continuation: "activate",
      targetVersion: "2.0.0",
      // Says what the supervisor did NOT do. It holds no capability that
      // could advance or terminalize a record, and the line must not read as
      // though the update were handled.
      leftForRecovery: true,
    });
    // The spawn still happened: the announcement is a note beside an admitted
    // relaunch, never a substitute for one.
    expect(recorded.spawnCalls.length).toBeGreaterThan(0);
  });
});

// --------------------------------- lifecycle admission, handoff and records

/**
 * A labelled service launch, exactly as a launchd/systemd/Scheduled Task
 * invocation supplies it: a service label and no adoption nonce.
 */
const LABELLED_START = {
  environment: "production",
  cwd: null,
  serviceLabel: "ai.traycer.host.fallback",
  adoptionNonce: null,
} as const;

/**
 * Overlays the lifecycle policy mode and the gate's adoption/presence reads
 * on top of whatever `makeRunStubs` already configured, leaving
 * `writeRecords` / `removeRecords` / `ownStartIdentity` / `cliVersion`
 * exactly as the harness set them.
 */
function withLifecyclePolicy(
  base: Partial<RunHostStartDeps>,
  mode: HostLifecycleMode,
  consumeAdoption: RunHostStartDeps["lifecycle"]["consumeAdoption"],
  readPresence: RunHostStartDeps["lifecycle"]["readPresence"],
  probePresence: RunHostStartDeps["lifecycle"]["probePresence"],
): Partial<RunHostStartDeps> {
  const baseLifecycle = base.lifecycle;
  if (baseLifecycle === undefined) {
    throw new Error("test lifecycle dependency missing");
  }
  return {
    ...base,
    lifecycle: {
      ...baseLifecycle,
      readPolicy: async () => ({
        kind: "valid",
        record: {
          v: 1,
          rev: 1,
          mode,
          updatedAt: "2026-01-01T00:00:00.000Z",
          updatedBy: "cli",
        },
      }),
      consumeAdoption,
      readPresence,
      probePresence,
    },
  };
}

/** A minimal adoption grant, tracking how many times each method fired. */
function makeFakeGrant(origin: HostStartOrigin | null): {
  readonly grant: HostStartAdoptionGrant;
  readonly abandonCalls: number[];
  readonly acknowledgeSpawnCalls: number[];
} {
  const abandonCalls: number[] = [];
  const acknowledgeSpawnCalls: number[] = [];
  const grant: HostStartAdoptionGrant = {
    origin,
    acknowledgeSpawnWithPid: () => grant.acknowledgeSpawn(),
    acknowledgeSpawn: async () => {
      acknowledgeSpawnCalls.push(acknowledgeSpawnCalls.length);
      return true;
    },
    abandon: async () => {
      abandonCalls.push(abandonCalls.length);
    },
  };
  return { grant, abandonCalls, acknowledgeSpawnCalls };
}

/**
 * Overlays `lifecycle.writeRecords` / `removeRecords` with a Set-backed model
 * of `supervisor.json` presence (write adds this pid, remove deletes it), so
 * a test can assert presence/absence directly rather than only counting
 * calls.
 */
function withPidTrackingLifecycle(
  base: Partial<RunHostStartDeps>,
  published: Set<number>,
  writeCalls: SupervisorRecords[],
  removeCalls: number[],
): Partial<RunHostStartDeps> {
  const baseLifecycle = base.lifecycle;
  if (baseLifecycle === undefined) {
    throw new Error("test lifecycle dependency missing");
  }
  return {
    ...base,
    lifecycle: {
      ...baseLifecycle,
      writeRecords: async (_environment, records) => {
        writeCalls.push(records);
        published.add(records.record.pid);
      },
      removeRecords: async (_environment, supervisorPid) => {
        removeCalls.push(supervisorPid);
        published.delete(supervisorPid);
      },
    },
  };
}

describe("runHostStart - lifecycle admission park rule", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("parks a labelled start under a non-Background mode with no proof and dead/absent presence, publishing nothing", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const published = new Set<number>();
    const writeCalls: SupervisorRecords[] = [];
    const removeCalls: number[] = [];
    const tracking = withPidTrackingLifecycle(
      withLifecyclePolicy(
        deps,
        "linked",
        async () => ({ kind: "absent" }),
        async () => ({ kind: "absent" }),
        async () => "indeterminate",
      ),
      published,
      writeCalls,
      removeCalls,
    );
    const lifecycle = tracking.lifecycle;
    if (lifecycle === undefined)
      throw new Error("test lifecycle dependency missing");
    let claimCalls = 0;
    const counted: Partial<RunHostStartDeps> = {
      ...tracking,
      lifecycle: {
        ...lifecycle,
        claimHome: async () => {
          claimCalls += 1;
          return {
            kind: "ours",
            lock: {
              guarded: () => true,
              ensure: async () => undefined,
              release: async () => undefined,
            },
          };
        },
      },
    };

    await runUntilExit(() => runHostStart(LABELLED_START, counted), recorded);

    expect(recorded.exited).toBe(0);
    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.markers).toHaveLength(0);
    expect(writeCalls).toHaveLength(0);
    expect(removeCalls).toHaveLength(0);
    expect(published.size).toBe(0);
    expect(claimCalls).toBe(0);

    const parkedLogs = recorded.loggerInfos.filter(
      (entry) => entry.message === "Host supervisor parked by lifecycle policy",
    );
    expect(parkedLogs).toHaveLength(1);
    expect(parkedLogs[0]?.fields).toEqual({ mode: "linked" });
  });
});

describe("runHostStart - lifecycle admission never parks a run-worthy start", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("never parks an unlabelled (foreground) start, whatever the mode", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const tracking = withChildExit(
      withLifecyclePolicy(
        deps,
        "linked",
        async () => ({ kind: "absent" }),
        async () => ({ kind: "absent" }),
        async () => "indeterminate",
      ),
      child,
      0,
      null,
    );

    await runUntilExit(
      () => runHostStart({ environment: "production", cwd: null }, tracking),
      recorded,
    );

    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message === "Host supervisor parked by lifecycle policy",
      ),
    ).toBe(false);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("never parks a start the gate consumed a grant for, whatever presence says", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const { grant } = makeFakeGrant("terminal");
    const tracking = withChildExit(
      withLifecyclePolicy(
        deps,
        "linked",
        async () => ({ kind: "grant", grant }),
        async () => ({ kind: "absent" }),
        async () => "dead",
      ),
      child,
      0,
      null,
    );

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message === "Host supervisor parked by lifecycle policy",
      ),
    ).toBe(false);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });

  it("never parks on indeterminate presence, and records the run as not adopted", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const tracking = withChildExit(
      withLifecyclePolicy(
        deps,
        "linked",
        async () => ({ kind: "absent" }),
        async () => ({
          kind: "valid",
          record: {
            v: 1,
            pid: 4242,
            processStartIdentity: "pid:4242:indeterminate",
            onExit: "stop",
            policyRev: 1,
            writtenAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        async () => "indeterminate",
      ),
      child,
      0,
      null,
    );

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message === "Host supervisor parked by lifecycle policy",
      ),
    ).toBe(false);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(recorded.exited).toBe(0);
    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
    expect(recorded.lifecycleRecordWrites[0]?.runState.adopted).toBe(false);
  });

  it("records the run as adopted when the gate observed a live desktop presence", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const tracking = withChildExit(
      withLifecyclePolicy(
        deps,
        "linked",
        async () => ({ kind: "absent" }),
        async () => ({
          kind: "valid",
          record: {
            v: 1,
            pid: 4242,
            processStartIdentity: "pid:4242:alive",
            onExit: "stop",
            policyRev: 1,
            writtenAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        async () => "alive",
      ),
      child,
      0,
      null,
    );

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(recorded.exited).toBe(0);
    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
    expect(recorded.lifecycleRecordWrites[0]?.runState.adopted).toBe(true);
  });
});

describe("runHostStart - host-start adoption handoff", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("hands the gate's consumed proof to only the first admission call, and null to every relaunch", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const { grant } = makeFakeGrant("terminal");
    const consumedResult: HostStartAdoptionConsumeResult = {
      kind: "grant",
      grant,
    };
    const withLinked = withLifecyclePolicy(
      deps,
      "linked",
      async () => consumedResult,
      async () => ({ kind: "absent" }),
      async () => "indeterminate",
    );
    const scripted = withScriptedAttempts(withLinked, [
      { code: 9, signal: null },
      { code: 0, signal: null },
    ]);
    const consumedSeen: Array<HostStartAdoptionConsumeResult | null> = [];
    const tracking: Partial<RunHostStartDeps> = {
      ...scripted.deps,
      maxRelaunches: 1,
      admitHostStartSpawn: async (
        _options,
        run,
        _onAdmittedBeside,
        handoff,
      ) => {
        consumedSeen.push(handoff.consumed);
        return { kind: "ran", result: await run() };
      },
    };

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(consumedSeen).toHaveLength(2);
    expect(consumedSeen[0]).toBe(consumedResult);
    expect(consumedSeen[1]).toBeNull();
  });

  it("hands null to the first admission call under the default Background-mode lifecycle stub", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const consumedSeen: Array<HostStartAdoptionConsumeResult | null> = [];
    const tracking: Partial<RunHostStartDeps> = {
      ...withChildExit(deps, child, 0, null),
      admitHostStartSpawn: async (
        _options,
        run,
        _onAdmittedBeside,
        handoff,
      ) => {
        consumedSeen.push(handoff.consumed);
        return { kind: "ran", result: await run() };
      },
    };

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(consumedSeen).toHaveLength(1);
    expect(consumedSeen[0]).toBeNull();
  });
});

/** Run `body` as a living command that offers its grant to this very service. */
async function withOfferedGrant(
  body: (lease: HostStartAdoptionLease) => Promise<void>,
): Promise<void> {
  const home = hostHomeDir("production");
  const outcome = await withUpdateContender(
    {
      hostHomeDir: home,
      reason: "nonce-test",
      waitMs: 0,
      pollIntervalMs: 10,
      admission: "recovery-maintenance",
    },
    async (capability) => {
      const lease = await publishAtHome(
        capability,
        home,
        LABELLED_START.serviceLabel,
        "terminal",
      );
      try {
        await body(lease);
      } finally {
        await lease.cancel();
      }
    },
  );
  expect(outcome.kind).toBe("ran");
}

describe("runHostStart - a killed command's grant", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  const home = (): string => hostHomeDir("production");

  afterEach(async () => {
    await endGrantPublishers();
    rmSync(updateAttemptLockPath(home()), { force: true });
    rmSync(join(home(), ".host-start-adoption.json"), { force: true });
  });

  it("parks a start under a mode other than Background with no desktop running", async () => {
    const publisher = await startGrantPublisher(
      home(),
      LABELLED_START.serviceLabel,
    );
    await publisher.publish();
    await publisher.kill();
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);

    await runUntilExit(
      () =>
        runHostStart(LABELLED_START, {
          ...withLifecyclePolicy(
            deps,
            "linked",
            hostStartAdoptionModule.consumeHostStartAdoption,
            async () => ({ kind: "absent" }),
            async () => "indeterminate",
          ),
          admitHostStartSpawn: defaultRunHostStartDeps.admitHostStartSpawn,
        }),
      recorded,
    );

    expect(recorded.exited).toBe(0);
    expect(recorded.loggerInfos).toContainEqual({
      message: "Host supervisor parked by lifecycle policy",
      fields: { mode: "linked" },
    });
    expect(recorded.markers).toEqual([]);
    expect(recorded.spawnCalls).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "ends the host when the command is killed between the claim and the acknowledgement, and the next try runs exactly one",
    async () => {
      const publisher = await startGrantPublisher(
        home(),
        LABELLED_START.serviceLabel,
      );
      const nonce = await publisher.publish();
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const hosts: ChildProcess[] = [];
      const ends: Promise<unknown>[] = [];
      onTestFinished(async () => {
        for (const host of hosts) host.kill("SIGKILL");
        await Promise.all(ends);
      });
      const secondAdmitted = Promise.withResolvers<void>();
      const exited = runUntilExit(
        () =>
          runHostStart(
            { ...LABELLED_START, adoptionNonce: nonce },
            {
              ...deps,
              maxRelaunches: 1,
              spawn: () => {
                const host = spawn(
                  process.execPath,
                  ["-e", "setInterval(() => {}, 1000)"],
                  { stdio: "ignore" },
                );
                hosts.push(host);
                ends.push(once(host, "exit"));
                return host;
              },
              admitHostStartSpawn: async (options, run, beside, handoff) => {
                const admission =
                  await defaultRunHostStartDeps.admitHostStartSpawn(
                    options,
                    async () => {
                      const host = await run();
                      if (hosts.length === 1) await publisher.kill();
                      return host;
                    },
                    beside,
                    handoff,
                  );
                secondAdmitted.resolve();
                return admission;
              },
            },
          ),
        recorded,
      );
      await secondAdmitted.promise;

      expect(hosts).toHaveLength(2);
      await ends[0];
      expect(hosts[0].signalCode).toBe("SIGTERM");
      expect(hosts[1].killed).toBe(false);
      expect(hosts[1].exitCode).toBeNull();

      hosts[1].kill("SIGKILL");
      await exited;
      expect(hosts).toHaveLength(2);
    },
  );
});

describe("runHostStart - nonce-less service refusal", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it.each([
    [null, 80],
    ["stop", 0],
    ["restart", 77],
  ] as const)(
    "honors stop %s with exit %i after admission",
    async (stop, expected) => {
      const home = hostHomeDir("production");
      const outcome = await withUpdateContender(
        {
          hostHomeDir: home,
          reason: "nonce-test",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "recovery-maintenance",
        },
        async (capability) => {
          const lease = await publishAtHome(
            capability,
            home,
            LABELLED_START.serviceLabel,
            "terminal",
          );
          try {
            const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
            let admissionFinished = false;
            const sleep = vi.fn(async () => undefined);
            await runUntilExit(
              () =>
                runHostStart(LABELLED_START, {
                  ...deps,
                  maxRelaunches: 2,
                  sleep,
                  hasStopIntent: async () => (admissionFinished ? stop : null),
                  admitHostStartSpawn: async (...args) => {
                    try {
                      return await defaultRunHostStartDeps.admitHostStartSpawn(
                        ...args,
                      );
                    } finally {
                      admissionFinished = true;
                    }
                  },
                }),
              recorded,
            );
            expect(recorded.exited).toBe(expected);
            if (expected === 80) {
              expect(
                recorded.loggerErrors.some(
                  (entry) => entry.fields.exitCode === 80,
                ),
              ).toBe(true);
            }
            expect(recorded.spawnCalls).toHaveLength(0);
            expect(
              recorded.markers.filter((marker) => marker.phase === "starting"),
            ).toHaveLength(1);
            expect(sleep).not.toHaveBeenCalled();
          } finally {
            await lease.cancel();
          }
        },
      );
      expect(outcome.kind).toBe("ran");
    },
  );

  it("leaves the retry to the Windows launcher that promised one", async () => {
    await withOfferedGrant(async () => {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const sleep = vi.fn(async () => undefined);
      await runUntilExit(
        () =>
          runHostStart(
            { ...LABELLED_START, launcherRetry: true },
            {
              ...withLifecyclePlatform(deps, "win32"),
              maxRelaunches: 1,
              sleep,
              admitHostStartSpawn: defaultRunHostStartDeps.admitHostStartSpawn,
            },
          ),
        recorded,
      );
      expect(recorded.exited).toBe(80);
      expect(sleep).not.toHaveBeenCalled();
    });
  });

  it.each([
    {
      label: "a Windows start without a nonce or a launcher's retry",
      platform: "win32",
      nonce: null,
    },
    {
      label: "a start with an older nonce",
      platform: "linux",
      nonce: "11111111-1111-4111-8111-111111111111",
    },
  ] as const)(
    "refuses $label, and its relaunch starts one host under the grant on offer",
    async ({ platform, nonce }) => {
      await withOfferedGrant(async (lease) => {
        const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
        const scripted = withScriptedAttempts(deps, [
          { code: 0, signal: null },
        ]);
        const sleep = vi.fn(async () => undefined);
        await runUntilExit(
          () =>
            runHostStart(
              { ...LABELLED_START, adoptionNonce: nonce, launcherRetry: false },
              {
                ...withLifecyclePlatform(scripted.deps, platform),
                maxRelaunches: 1,
                sleep,
                admitHostStartSpawn:
                  defaultRunHostStartDeps.admitHostStartSpawn,
              },
            ),
          recorded,
        );
        expect(
          recorded.markers.slice(0, 3).map((marker) => marker.phase),
        ).toEqual(["starting", "failed-to-spawn", "starting"]);
        expect(sleep).toHaveBeenCalledOnce();
        expect(recorded.spawnCalls).toHaveLength(1);
        expect(await lease.waitForSpawn()).toBe(process.pid);
      });
    },
  );

  it("starts the next host under the grant on offer after a child has run", async () => {
    await withOfferedGrant(async (lease) => {
      const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const scripted = withScriptedAttempts(deps, [
        { code: 9, signal: null },
        { code: 0, signal: null },
      ]);
      const sleep = vi.fn(async () => undefined);
      let admits = 0;
      await runUntilExit(
        () =>
          runHostStart(LABELLED_START, {
            ...scripted.deps,
            maxRelaunches: 1,
            sleep,
            admitHostStartSpawn: async (...args) => {
              admits += 1;
              if (admits === 1) return { kind: "ran", result: await args[1]() };
              return defaultRunHostStartDeps.admitHostStartSpawn(...args);
            },
          }),
        recorded,
      );
      expect(sleep).toHaveBeenCalledOnce();
      expect(recorded.spawnCalls).toHaveLength(2);
      expect(await lease.waitForSpawn()).toBe(process.pid);
    });
  });

  it("keeps the first-attempt failure for a label-derived probe", async () => {
    const home = hostHomeDir("production");
    const outcome = await withUpdateContender(
      {
        hostHomeDir: home,
        reason: "nonce-test",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "recovery-maintenance",
      },
      async (capability) => {
        const lease = await publishAtHome(
          capability,
          home,
          LABELLED_START.serviceLabel,
          "terminal",
        );
        try {
          const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
          const sleep = vi.fn(async () => undefined);
          await runUntilExit(
            () =>
              runHostStart(LABELLED_START, {
                ...deps,
                sleep,
                maxRelaunches: 1,
                readLiveProbeContextForServiceLabel: async () => ({
                  kind: "authorised",
                  context: {
                    transitionId: "transition-1",
                    probeNonce: "nonce-1",
                    serviceLabel: LABELLED_START.serviceLabel,
                  },
                }),
                admitHostStartSpawn:
                  defaultRunHostStartDeps.admitHostStartSpawn,
              }),
            recorded,
          );
          expect(recorded.exited).toBe(66);
          expect(sleep).not.toHaveBeenCalled();
        } finally {
          await lease.cancel();
        }
      },
    );
    expect(outcome.kind).toBe("ran");
  });

  it.each(["different label", "malformed proof"])(
    "keeps the relaunch refused for %s",
    async (scenario) => {
      const home = hostHomeDir("production");
      const outcome = await withUpdateContender(
        {
          hostHomeDir: home,
          reason: "nonce-test",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "recovery-maintenance",
        },
        async (capability) => {
          const lease = await publishAtHome(
            capability,
            home,
            LABELLED_START.serviceLabel,
            "terminal",
          );
          try {
            if (scenario === "malformed proof") {
              writeFileSync(join(home, ".host-start-adoption.json"), "{}");
            }
            const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
            const sleep = vi.fn(async () => undefined);
            const options = {
              ...LABELLED_START,
              serviceLabel:
                scenario === "different label"
                  ? "other-label"
                  : LABELLED_START.serviceLabel,
              adoptionNonce: null,
            };
            await runUntilExit(
              () =>
                runHostStart(options, {
                  ...deps,
                  maxRelaunches: 1,
                  sleep,
                  admitHostStartSpawn:
                    defaultRunHostStartDeps.admitHostStartSpawn,
                }),
              recorded,
            );
            expect(recorded.exited).toBe(66);
            expect(
              recorded.markers.filter((marker) => marker.phase === "starting"),
            ).toHaveLength(2);
            expect(sleep).toHaveBeenCalledOnce();
          } finally {
            await lease.cancel();
            rmSync(join(home, ".host-start-adoption.json"), { force: true });
          }
        },
      );
      expect(outcome.kind).toBe("ran");
    },
  );
});

describe("runHostStart - published supervisor records", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("publishes pid, capabilities and cliVersion from the injected lifecycle deps", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const tracking = withChildExit(deps, child, 0, null);

    await runUntilExit(
      () => runHostStart({ environment: "production", cwd: null }, tracking),
      recorded,
    );

    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
    const record = recorded.lifecycleRecordWrites[0]?.record;
    expect(record?.pid).toBe(process.pid);
    expect(record?.capabilities).toContain("lifecycle-policy-v1");
    expect(record?.cliVersion).toBe(deps.lifecycle?.cliVersion);
  });

  it("publishes once per supervisor, not once per relaunch attempt", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: 9, signal: null },
      { code: 0, signal: null },
    ]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 1 },
        ),
      recorded,
    );

    expect(scripted.children).toHaveLength(2);
    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
  });

  it("records admission as foreground for an unlabelled start", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const tracking = withChildExit(deps, child, 0, null);

    await runUntilExit(
      () => runHostStart({ environment: "production", cwd: null }, tracking),
      recorded,
    );

    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
    expect(recorded.lifecycleRecordWrites[0]?.runState.admission).toBe(
      "foreground",
    );
    expect(recorded.lifecycleRecordWrites[0]?.runState.origin).toBeNull();
  });

  it("records admission as unattended for a labelled start the admission consumed no proof for", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const tracking = withChildExit(deps, child, 0, null);

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
    expect(recorded.lifecycleRecordWrites[0]?.runState.admission).toBe(
      "unattended",
    );
  });

  it("records admission as granted, with the granting origin, when admission reports a grant", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const tracking: Partial<RunHostStartDeps> = {
      ...withChildExit(deps, child, 0, null),
      admitHostStartSpawn: async (
        _options,
        run,
        _onAdmittedBeside,
        handoff,
      ) => {
        handoff.onGranted("desktop");
        return { kind: "ran", result: await run() };
      },
    };

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
    expect(recorded.lifecycleRecordWrites[0]?.runState.admission).toBe(
      "granted",
    );
    expect(recorded.lifecycleRecordWrites[0]?.runState.origin).toBe("desktop");
  });
});

describe("runHostStart - supervisor.json lifecycle across outcomes", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("is never written when the lifecycle policy parks the start", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const published = new Set<number>();
    const writeCalls: SupervisorRecords[] = [];
    const removeCalls: number[] = [];
    const onHostStarted = vi.fn(() => Promise.resolve());
    const tracking = {
      ...withPidTrackingLifecycle(
        withLifecyclePolicy(
          deps,
          "linked",
          async () => ({ kind: "absent" }),
          async () => ({ kind: "absent" }),
          async () => "indeterminate",
        ),
        published,
        writeCalls,
        removeCalls,
      ),
      onHostStarted,
    };

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(onHostStarted).not.toHaveBeenCalled();
    expect(recorded.exited).toBe(0);
    expect(writeCalls).toHaveLength(0);
    expect(removeCalls).toHaveLength(0);
    expect(published.size).toBe(0);
  });

  it("is written then removed around a cooperative, clean child exit", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const published = new Set<number>();
    const writeCalls: SupervisorRecords[] = [];
    const removeCalls: number[] = [];
    const tracking = withChildExit(
      withPidTrackingLifecycle(deps, published, writeCalls, removeCalls),
      child,
      0,
      null,
    );

    await runUntilExit(
      () => runHostStart({ environment: "production", cwd: null }, tracking),
      recorded,
    );

    expect(recorded.exited).toBe(0);
    expect(writeCalls).toHaveLength(1);
    expect(removeCalls).toEqual([process.pid]);
    expect(published.has(process.pid)).toBe(false);
  });

  it("is written once and removed once, at the very end of a crash-budget exhaustion", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const published = new Set<number>();
    const writeCalls: SupervisorRecords[] = [];
    const removeCalls: number[] = [];
    const tracking = withPidTrackingLifecycle(
      deps,
      published,
      writeCalls,
      removeCalls,
    );
    const scripted = withScriptedAttempts(tracking, [
      { code: 9, signal: null },
    ]);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 2 },
        ),
      recorded,
    );

    // 1 initial + 2 relaunches, all crashing, before the budget gives up.
    expect(scripted.children).toHaveLength(3);
    expect(recorded.exited).toBe(9);
    expect(writeCalls).toHaveLength(1);
    expect(removeCalls).toEqual([process.pid]);
    expect(published.has(process.pid)).toBe(false);
  });

  it("is written then removed via exitSupervisor(69) when relaunch target resolution CliErrors after a successful attempt already published it", async () => {
    // On relaunch, `HOST_NOT_INSTALLED` reaches `exitSupervisor(69)` once
    // the retry budget runs out. Direct cleanup and rethrow apply to an
    // unexpected resolution error on a first, non-retrying attempt.
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const published = new Set<number>();
    const writeCalls: SupervisorRecords[] = [];
    const removeCalls: number[] = [];
    const tracking = withPidTrackingLifecycle(
      deps,
      published,
      writeCalls,
      removeCalls,
    );
    const scripted = withScriptedAttempts(tracking, [
      { code: 9, signal: null },
    ]);
    let readInstallRecordCalls = 0;
    const withFailingRelaunchResolve: Partial<RunHostStartDeps> = {
      ...scripted.deps,
      maxRelaunches: 1,
      readInstallRecord: async () => {
        readInstallRecordCalls += 1;
        // The first attempt resolves normally (twice: once outside the
        // admission callback, once again inside it, under the lock). Every
        // read from the second attempt onward fails, so that relaunch hits
        // the target-resolution throw path instead of spawning again.
        return readInstallRecordCalls <= 2 ? sampleRecord(exec) : null;
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withFailingRelaunchResolve,
        ),
      recorded,
    );

    // One successful spawn, then a target-resolution CliError on the
    // relaunch attempt that the exhausted budget refuses to retry.
    expect(scripted.children).toHaveLength(1);
    expect(recorded.exited).toBe(69);
    expect(writeCalls).toHaveLength(1);
    expect(removeCalls).toEqual([process.pid]);
    expect(published.has(process.pid)).toBe(false);
  });
});

describe("runHostStart - published run records survive across the relaunch ladder, not just at the end", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("keeps supervisor.json published across spawn 2 and spawn 3 of a crash relaunch ladder", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const published = new Set<number>();
    const writeCalls: SupervisorRecords[] = [];
    const removeCalls: number[] = [];
    const tracking = withPidTrackingLifecycle(
      deps,
      published,
      writeCalls,
      removeCalls,
    );
    // Three crashing attempts (1 initial + 2 relaunches), so this exercises
    // spawn 2 and spawn 3 of the ladder before the crash budget gives up.
    const scripted = withScriptedAttempts(tracking, [
      { code: 9, signal: null },
    ]);
    const originalSpawn = scripted.deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    const publishedAtSpawn: boolean[] = [];
    const withSpawnSnapshots: Partial<RunHostStartDeps> = {
      ...scripted.deps,
      spawn: (command, args, options) => {
        publishedAtSpawn.push(published.has(process.pid));
        return originalSpawn(command, args, options);
      },
    };

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...withSpawnSnapshots, maxRelaunches: 2 },
        ),
      recorded,
    );

    expect(scripted.children).toHaveLength(3);
    expect(publishedAtSpawn).toHaveLength(3);
    // The record must still exist at spawns 2 and 3 after the first spawn.
    expect(publishedAtSpawn[1]).toBe(true);
    expect(publishedAtSpawn[2]).toBe(true);
    expect(writeCalls).toHaveLength(1);
    expect(removeCalls).toEqual([process.pid]);
    expect(published.has(process.pid)).toBe(false);
  });
});

describe("runHostStart - an unspent gate-consumed grant is abandoned", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("abandons the grant when a stop lands before the first spawn", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const { grant, abandonCalls } = makeFakeGrant("terminal");
    const tracking: Partial<RunHostStartDeps> = {
      ...withLifecyclePolicy(
        deps,
        "linked",
        async () => ({ kind: "grant", grant }),
        async () => ({ kind: "absent" }),
        async () => "indeterminate",
      ),
      // Simulates `host stop` landing after the gate already consumed the
      // grant but before this attempt's pre-spawn guard - the guard the
      // supervisor asks on EVERY attempt, including the first, immediately
      // before it would create a child.
      hasStopIntent: async () => "stop",
    };

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(recorded.spawnCalls).toHaveLength(0);
    expect(recorded.exited).toBe(0);
    expect(abandonCalls).toHaveLength(1);
    expect(recorded.lifecycleRecordWrites).toHaveLength(0);
    expect(recorded.lifecycleRecordRemovals).toHaveLength(0);
  });
});

// --------------------------------- lifecycle observer and teardown, end to end

interface LifecycleRig {
  readonly deps: Partial<RunHostStartDeps>;
  /** The captured observer tick; `null` until the observer is armed. */
  readonly ticker: { fn: (() => void) | null };
  readonly clock: { now: number };
  readonly presence: {
    record: LifecycleRecordRead<DesktopPresence>;
    liveness: DesktopPresenceLiveness;
  };
  readonly counts: {
    scheduled: number;
    cancelled: number;
    watchInstalled: number;
    watchClosed: number;
  };
  readonly teardown: {
    lockCalls: number;
    lockError: Error | null;
    cooperative: string[];
    pidRecord: HostPidMetadata | null;
    removed: number[];
    onLock: () => void;
    onCompleteParkFence: () => Promise<void>;
  };
  readonly intent: { value: "stop" | "restart" | null };
}

function desktopPresence(
  pid: number,
  onExit: "stop" | "keep" | "handoff",
): LifecycleRecordRead<DesktopPresence> {
  return {
    kind: "valid",
    record: {
      v: 1,
      pid,
      processStartIdentity: "ident",
      onExit,
      policyRev: 1,
      writtenAt: "2026-01-01T00:00:00.000Z",
    },
  };
}

function hostPidRecord(pid: number): HostPidMetadata {
  return {
    pid,
    hostId: "h",
    version: "1.0.0",
    websocketUrl: "ws://127.0.0.1:1",
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: "child-ident",
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
  };
}

/**
 * The harness plus a manually driven observer (captured tick, controllable
 * clock, counted watcher) and recording teardown fakes. The cooperative stop
 * ends the stub child the way a real host's exit would.
 */
function makeLifecycleRig(
  base: Partial<RunHostStartDeps>,
  child: StubChild,
  mode: HostLifecycleMode,
): LifecycleRig {
  const ticker: LifecycleRig["ticker"] = { fn: null };
  const clock = { now: 0 };
  const presence: LifecycleRig["presence"] = {
    record: { kind: "absent" },
    liveness: "indeterminate",
  };
  const counts = {
    scheduled: 0,
    cancelled: 0,
    watchInstalled: 0,
    watchClosed: 0,
  };
  const teardown: LifecycleRig["teardown"] = {
    lockCalls: 0,
    lockError: null,
    cooperative: [],
    pidRecord: hostPidRecord(4242),
    removed: [],
    onLock: () => undefined,
    onCompleteParkFence: async () => undefined,
  };
  const intent: LifecycleRig["intent"] = { value: null };
  const withPolicy = withLifecyclePolicy(
    base,
    mode,
    async () => ({ kind: "absent" }),
    async () => presence.record,
    async () => presence.liveness,
  );
  const baseLifecycle = withPolicy.lifecycle;
  if (baseLifecycle === undefined) {
    throw new Error("test lifecycle dependency missing");
  }
  const deps: Partial<RunHostStartDeps> = {
    ...withPolicy,
    hasStopIntent: async () => intent.value,
    lifecycle: {
      ...baseLifecycle,
      observer: {
        nowMs: () => clock.now,
        scheduleTicks: (_interval, tick) => {
          counts.scheduled += 1;
          ticker.fn = tick;
          return () => {
            counts.cancelled += 1;
          };
        },
        watchHostHome: () => {
          counts.watchInstalled += 1;
          return {
            close: () => {
              counts.watchClosed += 1;
            },
            failed: () => false,
          };
        },
        // Keep the observer from probing a real pid or reusing an alive verdict.
        processExists: () => "gone",
      },
      teardown: {
        platform: "linux",
        withLock: async (_environment, run) => {
          teardown.lockCalls += 1;
          teardown.onLock();
          if (teardown.lockError !== null) {
            const failure = teardown.lockError;
            teardown.lockError = null;
            throw failure;
          }
          return run(
            async () => undefined,
            async (_child, _ended, _onGuardedStop, stopAndFinish) =>
              stopAndFinish(() => teardown.onCompleteParkFence()),
          );
        },
        enclosingStop: async () => false,
        readPidMetadata: async () => teardown.pidRecord,
        requestCooperativeShutdown: async (_environment, operation, kind) => {
          teardown.cooperative.push(`${operation}:${kind}`);
          setImmediate(() => {
            child.emit("exit", 0, null);
          });
          return { kind: "stopped" };
        },
        forceStopPublishedHost: async () => ({ kind: "no-metadata" }),
        killHostTree: async () => undefined,
        verifyPublishedInstance: async () => "dead",
        removePidMetadataIfUnchanged: async (_environment, instance) => {
          teardown.removed.push(instance.pid);
          teardown.pidRecord = null;
          return true;
        },
      },
    },
  };
  return { deps, ticker, clock, presence, counts, teardown, intent };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function fireTick(rig: LifecycleRig): Promise<void> {
  const tick = rig.ticker.fn;
  if (tick === null) throw new Error("the observer was never armed");
  tick();
  await flush();
}

async function waitForExit(recorded: Recorded): Promise<void> {
  if (recorded.exited !== null) return;
  await new Promise<void>((resolve) => {
    recorded.exitWaiters.push(resolve);
  });
}

/**
 * `runHostStart` resolves only after the supervisor's exit, so the run is left
 * in flight and the test waits for the observer to arm (the first admitted
 * spawn has happened by then).
 */
async function startAndArm(rig: LifecycleRig): Promise<void> {
  void runHostStart(FOREGROUND_START, rig.deps);
  await vi.waitFor(() => {
    expect(rig.ticker.fn).not.toBeNull();
  });
}

const FOREGROUND_START = { environment: "production", cwd: null } as const;

describe("runHostStart - lifecycle observer and teardown", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  const GRACE = LIFECYCLE_PRESENCE_CRASH_GRACE_MS;

  it("arms the observer once after the first admitted spawn; exiting cancels it and closes the watcher", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    await startAndArm(rig);
    expect(rig.counts.scheduled).toBe(1);
    expect(rig.counts.watchInstalled).toBe(1);
    expect(rig.counts.cancelled).toBe(0);

    child.emit("exit", 7, null);
    await waitForExit(recorded);

    // Child died by itself before any commit: the usual code, no teardown.
    expect(recorded.exited).toBe(7);
    expect(rig.teardown.lockCalls).toBe(0);
    expect(rig.counts.scheduled).toBe(1);
    expect(rig.counts.cancelled).toBe(1);
    expect(rig.counts.watchClosed).toBeGreaterThanOrEqual(1);
    expect(recorded.lifecycleRecordRemovals).toEqual([process.pid]);
  });

  it("gives the start's memory back once the first tick is done, and again when it starts another host", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    const releases = () =>
      recorded.sequence.filter((step) => step === "release-start-memory");
    await startAndArm(rig);
    await flush();
    expect(releases()).toHaveLength(0);

    await fireTick(rig);
    await fireTick(rig);
    expect(releases()).toHaveLength(1);

    child.emit("exit", RESTART_EXIT_CODE, null);
    await vi.waitFor(() => {
      expect(recorded.spawnCalls).toHaveLength(2);
      expect(releases()).toHaveLength(2);
    });
    child.emit("exit", 0, null);
    await waitForExit(recorded);
  });

  // A foreground (ungranted) run is never adoptable (runIsAdoptable in
  // lifecycle-observer.ts), so this scenario needs a desktop-GRANTED
  // service run to reach the adopted path it exercises.
  it("adopts on a live presence, then stops the host after the grace under a stop verdict", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    const granting: Partial<RunHostStartDeps> = {
      ...rig.deps,
      admitHostStartSpawn: async (_options, run, _beside, handoff) => {
        handoff.onGranted("desktop");
        return { kind: "ran", result: await run() };
      },
    };
    void runHostStart(FOREGROUND_START, granting);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });

    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "alive";
    await fireTick(rig);
    expect(recorded.lifecycleRecordWrites.at(-1)?.runState.adopted).toBe(true);

    rig.presence.liveness = "dead";
    rig.clock.now = 1_000;
    await fireTick(rig);
    // The clock started; the grace has not elapsed.
    expect(rig.teardown.lockCalls).toBe(0);
    expect(recorded.exited).toBeNull();

    rig.clock.now = 1_000 + GRACE;
    await fireTick(rig);
    await waitForExit(recorded);

    expect(rig.teardown.lockCalls).toBe(1);
    expect(rig.teardown.cooperative).toEqual([
      "lifecycle-presence-stop:shutdown",
    ]);
    expect(recorded.exited).toBe(0);
    expect(recorded.lifecycleRecordRemovals).toEqual([process.pid]);
    expect(rig.teardown.removed).toEqual([4242]);
  });

  it.each(["keep", "handoff"] as const)(
    "a %s verdict never tears the host down",
    async (verdict) => {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const rig = makeLifecycleRig(deps, child, "linked");
      await startAndArm(rig);
      rig.presence.record = desktopPresence(777, verdict);
      rig.presence.liveness = "alive";
      await fireTick(rig);
      rig.presence.liveness = "dead";
      rig.clock.now = 1_000;
      await fireTick(rig);
      rig.clock.now = 1_000 + GRACE * 10;
      await fireTick(rig);
      expect(rig.teardown.lockCalls).toBe(0);
      expect(recorded.exited).toBeNull();
      expect(recorded.lifecycleRecordRemovals).toEqual([]);
      // Let the supervisor leave so its signal handlers are released.
      child.emit("exit", 0, null);
      await waitForExit(recorded);
    },
  );

  it("a run whose presence was never alive is never adopted or torn down", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    await startAndArm(rig);
    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "dead";
    rig.clock.now = 1_000;
    await fireTick(rig);
    rig.clock.now = 1_000 + GRACE * 10;
    await fireTick(rig);
    expect(rig.teardown.lockCalls).toBe(0);
    expect(recorded.exited).toBeNull();
    expect(recorded.lifecycleRecordWrites.at(-1)?.runState.adopted).toBe(false);
    child.emit("exit", 0, null);
    await waitForExit(recorded);
  });

  // A foreground (ungranted) run is never adoptable, so this scenario
  // needs a desktop-GRANTED service run to reach the adopted/teardown path.
  it("a committed teardown owns the exit code: 0 even when a restart intent would exit 77", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    const granting: Partial<RunHostStartDeps> = {
      ...rig.deps,
      admitHostStartSpawn: async (_options, run, _beside, handoff) => {
        handoff.onGranted("desktop");
        return { kind: "ran", result: await run() };
      },
    };
    void runHostStart(FOREGROUND_START, granting);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });
    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "alive";
    await fireTick(rig);
    rig.presence.liveness = "dead";
    rig.clock.now = 1_000;
    await fireTick(rig);
    rig.intent.value = "restart";
    rig.clock.now = 1_000 + GRACE;
    await fireTick(rig);
    await waitForExit(recorded);
    expect(rig.teardown.lockCalls).toBe(1);
    expect(recorded.exited).toBe(0);
    // A teardown-owned exit is always 0, so nothing is owed to a successor.
    expect(recorded.lifecycleRecordRemovalScopes).toEqual(["all"]);
  });

  // A foreground (ungranted) run is never adoptable, so this scenario
  // needs a desktop-GRANTED service run to reach the adopted/teardown path.
  it("a busy lock on the first due tick touches nothing and latches nothing; the next tick completes", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    const granting: Partial<RunHostStartDeps> = {
      ...rig.deps,
      admitHostStartSpawn: async (_options, run, _beside, handoff) => {
        handoff.onGranted("desktop");
        return { kind: "ran", result: await run() };
      },
    };
    void runHostStart(FOREGROUND_START, granting);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });
    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "alive";
    await fireTick(rig);
    rig.presence.liveness = "dead";
    rig.clock.now = 1_000;
    await fireTick(rig);

    rig.teardown.lockError = new CliError({
      code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
      message: "busy",
      details: null,
      exitCode: 1,
    });
    rig.clock.now = 1_000 + GRACE;
    await fireTick(rig);
    expect(rig.teardown.lockCalls).toBe(1);
    expect(rig.teardown.cooperative).toEqual([]);
    expect(recorded.exited).toBeNull();

    // Not latched: a child death now would still read as a crash and be
    // handled by the ordinary loop, so nothing has been committed yet.
    rig.clock.now = 1_000 + GRACE + LIFECYCLE_OBSERVER_POLL_MS;
    await fireTick(rig);
    await waitForExit(recorded);
    expect(rig.teardown.lockCalls).toBe(2);
    expect(rig.teardown.cooperative).toHaveLength(1);
    expect(recorded.exited).toBe(0);
  });
});

describe("runHostStart - observer admission gating", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  const GRACE = LIFECYCLE_PRESENCE_CRASH_GRACE_MS;

  // A foreground start without a label or grant stays exempt from desktop
  // adoption and teardown even after the desktop crash grace expires.
  it("a foreground start's observer never tears its host down, even past the crash grace", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    await startAndArm(rig);

    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "alive";
    await fireTick(rig);
    rig.presence.liveness = "dead";
    rig.clock.now = 1_000;
    await fireTick(rig);
    rig.clock.now = 1_000 + GRACE;
    await fireTick(rig);

    // Republishing `adopted: true` on the first alive tick would make
    // `host status` report desktop ownership for a terminal run.
    expect(
      recorded.lifecycleRecordWrites.some(
        (write) => write.runState.adopted === true,
      ),
    ).toBe(false);
    expect(
      recorded.lifecycleRecordWrites.every(
        (write) => write.runState.admission === "foreground",
      ),
    ).toBe(true);
    expect(rig.teardown.cooperative).toEqual([]);
    expect(rig.teardown.lockCalls).toBe(0);
    expect(recorded.exited).toBeNull();
    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message ===
          "Host supervisor run is now owned by a live desktop",
      ),
    ).toBe(false);

    // Let the supervisor leave so its signal handlers are released.
    child.emit("exit", 0, null);
    await waitForExit(recorded);
  });

  // Control (green on head): the same scenario as a granted desktop start
  // IS torn down and DOES get adopted - admission gating must not disturb
  // this path.
  it("control: the same scenario as a granted desktop start is torn down", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    const granting: Partial<RunHostStartDeps> = {
      ...rig.deps,
      admitHostStartSpawn: async (_options, run, _beside, handoff) => {
        handoff.onGranted("desktop");
        return { kind: "ran", result: await run() };
      },
    };
    void runHostStart(FOREGROUND_START, granting);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });

    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "alive";
    await fireTick(rig);
    rig.presence.liveness = "dead";
    rig.clock.now = 1_000;
    await fireTick(rig);
    rig.clock.now = 1_000 + GRACE;
    await fireTick(rig);
    await waitForExit(recorded);

    expect(
      recorded.lifecycleRecordWrites.some(
        (write) => write.runState.adopted === true,
      ),
    ).toBe(true);
    expect(rig.teardown.lockCalls).toBe(1);
    expect(recorded.exited).toBe(0);
  });
});

describe("runHostStart - exitSupervisor waits for a committed teardown", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  const GRACE = LIFECYCLE_PRESENCE_CRASH_GRACE_MS;

  // A committed teardown that could not finish on its own tick
  // (cooperative busy, then the forced stop hung) must still be the one to
  // purge `pid.json` and complete its park fence before `deps.exit` - even
  // when nothing scheduled a further tick and the child ends on its own.
  it("a committed teardown that retried once still purges before deps.exit, when the child ends with no tick running", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    const baseLifecycle = rig.deps.lifecycle;
    const baseTeardown = baseLifecycle?.teardown;
    const baseExit = rig.deps.exit;
    if (
      baseLifecycle === undefined ||
      baseTeardown === undefined ||
      baseExit === undefined
    ) {
      throw new Error("test dependency missing");
    }
    const order: string[] = [];
    rig.teardown.onLock = () => {
      order.push("lock");
    };
    rig.teardown.onCompleteParkFence = async () => {
      order.push("completeParkFence");
    };
    const customized: Partial<RunHostStartDeps> = {
      ...rig.deps,
      exit: (code) => {
        order.push("exit");
        return baseExit(code);
      },
      admitHostStartSpawn: async (_options, run, _beside, handoff) => {
        handoff.onGranted("desktop");
        return { kind: "ran", result: await run() };
      },
      lifecycle: {
        ...baseLifecycle,
        teardown: {
          ...baseTeardown,
          // Cooperative refuses busy, then the forced stop hangs: one full
          // attempt commits but cannot complete, so it retries.
          requestCooperativeShutdown: async (_environment, operation, kind) => {
            rig.teardown.cooperative.push(`${operation}:${kind}`);
            return { kind: "busy", holder: null };
          },
          forceStopPublishedHost: async () => ({ kind: "hung", pid: 4242 }),
          removePidMetadataIfUnchanged: async (_environment, instance) => {
            order.push("purge");
            rig.teardown.removed.push(instance.pid);
            rig.teardown.pidRecord = null;
            return true;
          },
        },
      },
    };

    void runHostStart(FOREGROUND_START, customized);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });

    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "alive";
    await fireTick(rig);
    rig.presence.liveness = "dead";
    rig.clock.now = 1_000;
    await fireTick(rig);
    rig.clock.now = 1_000 + GRACE;
    await fireTick(rig);

    // The first committed attempt could not finish: cooperative busy, then
    // the forced stop hung, so the actuator retried without completing or
    // touching the child.
    expect(rig.teardown.cooperative).toEqual([
      "lifecycle-presence-stop:shutdown",
    ]);
    expect(rig.teardown.lockCalls).toBe(1);
    expect(order).toEqual(["lock"]);
    expect(recorded.exited).toBeNull();

    // No tick is running: the host ends on its own between polls.
    child.emit("exit", 0, null);
    await waitForExit(recorded);

    // The committed retry reacquires the lock, purges, completes the fence,
    // then lets exitSupervisor call deps.exit. A teardown-owned exit is 0.
    expect(order).toEqual([
      "lock",
      "lock",
      "purge",
      "completeParkFence",
      "exit",
    ]);
    expect(recorded.exited).toBe(0);
    expect(rig.teardown.lockCalls).toBe(2);
  });
});

describe("exitOwesSuccessor / continuesPredecessorRun", () => {
  it.each([
    [77, true],
    [76, true],
    [0, false],
    [1, false],
    [7, false],
    [66, false],
    [75, false],
    [87, false],
  ] as const)("exitOwesSuccessor(%i) is %s", (code, expected) => {
    expect(exitOwesSuccessor(code)).toBe(expected);
  });

  it.each([
    ["unattended", "desktop", true],
    ["unattended", "terminal", true],
    ["unattended", "maintenance", true],
    ["unattended", null, true],
    ["granted", "maintenance", true],
    ["granted", "desktop", false],
    ["granted", "terminal", false],
    ["granted", null, false],
    ["foreground", "desktop", false],
    ["foreground", "terminal", false],
    ["foreground", "maintenance", false],
    ["foreground", null, false],
  ] as const)(
    "continuesPredecessorRun(%s, %s) is %s",
    (admission, origin, expected) => {
      expect(continuesPredecessorRun(admission, origin)).toBe(expected);
    },
  );
});

describe("runHostStart - run-state removal scope and successor inheritance", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  const INHERITED_OBSERVATION = {
    pid: 777,
    onExit: "stop",
    liveness: "alive",
    observedAt: "2026-01-01T00:00:00.000Z",
  } as const;

  function withInheritance(
    rig: LifecycleRig,
    inherit: RunHostStartDeps["lifecycle"]["inheritRunOwnership"],
  ): Partial<RunHostStartDeps> {
    const lifecycle = rig.deps.lifecycle;
    if (lifecycle === undefined) {
      throw new Error("test lifecycle dependency missing");
    }
    return {
      ...rig.deps,
      lifecycle: { ...lifecycle, inheritRunOwnership: inherit },
    };
  }

  it.each([
    ["restart", 77, "keep-run-state"],
    ["stop", 0, "all"],
  ] as const)(
    "a %s intent after an admitted spawn exits %i and removes with scope %s",
    async (reason, code, scope) => {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const rig = makeLifecycleRig(deps, child, "linked");
      await startAndArm(rig);
      rig.intent.value = reason;
      child.emit("exit", 0, null);
      await waitForExit(recorded);
      expect(recorded.exited).toBe(code);
      expect(recorded.lifecycleRecordRemovalScopes).toEqual([scope]);
    },
  );

  it("a crash exit (7) removes with scope all", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    await startAndArm(rig);
    child.emit("exit", 7, null);
    await waitForExit(recorded);
    expect(recorded.exited).toBe(7);
    expect(recorded.lifecycleRecordRemovalScopes).toEqual(["all"]);
  });

  it("an unattended start inherits the predecessor's ownership and the teardown then stops the host", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "indeterminate";
    let calls = 0;
    const inheriting = withInheritance(rig, async () => {
      calls += 1;
      return { adopted: true, lastPresence: INHERITED_OBSERVATION };
    });
    void runHostStart(LABELLED_START, inheriting);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });

    expect(calls).toBe(1);
    expect(recorded.lifecycleRecordWrites[0]?.runState.adopted).toBe(true);
    expect(recorded.lifecycleRecordWrites[0]?.runState.admission).toBe(
      "unattended",
    );
    const line = recorded.loggerInfos.find(
      (entry) =>
        entry.message ===
        "Host supervisor continues a desktop-owned run across its relaunch",
    );
    expect(line).toBeDefined();
    expect(Object.keys(line?.fields ?? {}).sort()).toEqual([
      "admission",
      "reason",
    ]);
    expect(line?.fields).toEqual({
      reason: "successor-of-owed-exit",
      admission: "unattended",
    });

    // The inherited ownership is enough: the desktop is dead past the grace.
    rig.presence.liveness = "dead";
    rig.clock.now = 1_000;
    await fireTick(rig);
    rig.clock.now = 1_000 + LIFECYCLE_PRESENCE_CRASH_GRACE_MS;
    await fireTick(rig);
    await waitForExit(recorded);
    expect(rig.teardown.lockCalls).toBe(1);
    expect(recorded.exited).toBe(0);
  });

  it("a foreground start never asks for inherited ownership", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    let calls = 0;
    const inheriting = withInheritance(rig, async () => {
      calls += 1;
      return { adopted: true, lastPresence: INHERITED_OBSERVATION };
    });
    void runHostStart(FOREGROUND_START, inheriting);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });
    expect(calls).toBe(0);
    expect(recorded.lifecycleRecordWrites[0]?.runState.adopted).toBe(false);
    child.emit("exit", 0, null);
    await waitForExit(recorded);
  });

  it.each([
    ["maintenance", 1],
    ["terminal", 0],
    ["desktop", 0],
  ] as const)(
    "a granted start with origin %s asks for inherited ownership %i time(s)",
    async (origin, expectedCalls) => {
      const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
      const rig = makeLifecycleRig(deps, child, "linked");
      let calls = 0;
      const inheriting = withInheritance(rig, async () => {
        calls += 1;
        return { adopted: true, lastPresence: INHERITED_OBSERVATION };
      });
      const granting: Partial<RunHostStartDeps> = {
        ...inheriting,
        admitHostStartSpawn: async (_options, run, _beside, handoff) => {
          handoff.onGranted(origin);
          return { kind: "ran", result: await run() };
        },
      };
      void runHostStart(FOREGROUND_START, granting);
      await vi.waitFor(() => {
        expect(rig.ticker.fn).not.toBeNull();
      });
      expect(calls).toBe(expectedCalls);
      expect(recorded.lifecycleRecordWrites[0]?.runState.admission).toBe(
        "granted",
      );
      expect(recorded.lifecycleRecordWrites[0]?.runState.adopted).toBe(
        expectedCalls === 1,
      );
      child.emit("exit", 0, null);
      await waitForExit(recorded);
    },
  );

  /** A `ServiceController` whose `stop` resolves without touching any file -
   * every other member is unused by `withStopIntent(...).stop(...)` and
   * throws if that ever stops being true. */
  function fakeStopOnlyController(): ServiceController {
    const notUsed = (): Promise<never> => {
      throw new Error("not used in this test");
    };
    return {
      install: notUsed,
      uninstall: notUsed,
      status: notUsed,
      stop: async () => undefined,
      start: notUsed,
      restart: notUsed,
      hostStartAdoptionLabel: notUsed,
      stopForRestart: notUsed,
      relaunchAfterRestart: notUsed,
      relaunchRegistration: notUsed,
      takeoverDesktopRegistration: notUsed,
      retireCompetingRegistration: notUsed,
    };
  }

  /** Spawns a real, briefly-alive process; reads its real identity while it
   * is alive, then kills it and awaits the real exit - so a predecessor
   * "supervisor" pid genuinely reads as dead. */
  async function spawnAndKillRealPredecessor(): Promise<{
    readonly pid: number;
    readonly identity: string;
  }> {
    const proc = spawn("sleep", ["5"]);
    const pid = await new Promise<number>((resolve, reject) => {
      proc.once("spawn", () => {
        if (proc.pid === undefined) {
          reject(new Error("spawned process has no pid"));
          return;
        }
        resolve(proc.pid);
      });
      proc.once("error", reject);
    });
    const identity = readProcessStartIdentity(pid);
    if (identity === null) {
      throw new Error("cannot read spawned predecessor's start identity");
    }
    const exited = new Promise<void>((resolve) => {
      proc.once("exit", () => resolve());
    });
    proc.kill("SIGKILL");
    await exited;
    return { pid, identity };
  }

  async function writePredecessorRunRecords(
    pid: number,
    identity: string,
  ): Promise<void> {
    await writeSupervisorRecords("production", {
      record: {
        v: 1,
        pid,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-01-01T00:00:00.000Z",
      },
      runState: {
        v: 1,
        supervisorPid: pid,
        supervisorStartIdentity: identity,
        admission: "unattended",
        origin: null,
        adopted: true,
        lastPresence: INHERITED_OBSERVATION,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
  }

  const CONTINUES_DESKTOP_OWNED_RUN_MESSAGE =
    "Host supervisor continues a desktop-owned run across its relaunch";

  // A supervisor killed by a stop whose cleanup never ran
  // (the Windows shape - `stop` ends the process directly, so the
  // supervisor's own `exitSupervisor`/`releaseLifecycleResources` never
  // fires) leaves BOTH `supervisor.json` and `supervisor-run.json`, still
  // naming itself. The real `readInheritableRunOwnership`, wired through
  // `withInheritance`, must not let the next unattended admission inherit
  // `adopted: true` from that shape.
  it("after a stop that killed the supervisor (its cleanup skipped), an unattended admission with an indeterminate probe does not inherit adopted: true", async () => {
    const { pid, identity } = await spawnAndKillRealPredecessor();
    await writePredecessorRunRecords(pid, identity);

    await withStopIntent(fakeStopOnlyController()).stop(
      serviceLabelFor("production"),
      { stagedUpdate: false, force: false },
    );

    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "indeterminate";
    const inheriting = withInheritance(rig, readInheritableRunOwnership);
    void runHostStart(LABELLED_START, inheriting);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });

    expect(recorded.lifecycleRecordWrites[0]?.runState.adopted).toBe(false);
    expect(recorded.lifecycleRecordWrites[0]?.runState.admission).toBe(
      "unattended",
    );
    expect(
      recorded.loggerInfos.some(
        (entry) => entry.message === CONTINUES_DESKTOP_OWNED_RUN_MESSAGE,
      ),
    ).toBe(false);

    child.emit("exit", 0, null);
    await waitForExit(recorded);
  });

  // Control: the SAME wiring and pre-state, minus `supervisor.json` and the
  // stop intent - the owed-exit shape (77/76:
  // `removeSupervisorRecords(..., "keep-run-state")` removed `supervisor.json`
  // and kept `supervisor-run.json`) - still inherits.
  it("the same wiring over the owed-exit shape (run state kept, supervisor.json removed) still inherits", async () => {
    const { pid, identity } = await spawnAndKillRealPredecessor();
    const { supervisorRunStatePath } =
      await import("../../host/lifecycle-files");
    // Write both, then do exactly what an owed exit does - mark the run
    // state, then `removeSupervisorRecords(..., "keep-run-state")` -
    // `supervisor.json` gone, `supervisor-run.json` kept and marked.
    await writeSupervisorRecords("production", {
      record: {
        v: 1,
        pid,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-01-01T00:00:00.000Z",
      },
      runState: {
        v: 1,
        supervisorPid: pid,
        supervisorStartIdentity: identity,
        admission: "unattended",
        origin: null,
        adopted: true,
        lastPresence: INHERITED_OBSERVATION,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    // In the order the owed exit's `removeRecords` binding runs them: the
    // mark first (only an exit that owes a successor writes it), then the
    // `keep-run-state` removal.
    const { markSupervisorRunOwed, removeSupervisorRecords } =
      await import("../../host/lifecycle-files");
    await markSupervisorRunOwed("production", pid);
    await removeSupervisorRecords("production", pid, "keep-run-state");
    // Confirm the control's own shape before asserting on the run under test.
    const fs = await import("node:fs/promises");
    await expect(
      fs.readFile(supervisorRunStatePath("production"), "utf8"),
    ).resolves.not.toBe("");

    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const rig = makeLifecycleRig(deps, child, "linked");
    rig.presence.record = desktopPresence(777, "stop");
    rig.presence.liveness = "indeterminate";
    const inheriting = withInheritance(rig, readInheritableRunOwnership);
    void runHostStart(LABELLED_START, inheriting);
    await vi.waitFor(() => {
      expect(rig.ticker.fn).not.toBeNull();
    });

    expect(recorded.lifecycleRecordWrites[0]?.runState.adopted).toBe(true);
    expect(recorded.lifecycleRecordWrites[0]?.runState.admission).toBe(
      "unattended",
    );
    expect(
      recorded.loggerInfos.some(
        (entry) => entry.message === CONTINUES_DESKTOP_OWNED_RUN_MESSAGE,
      ),
    ).toBe(true);

    child.emit("exit", 0, null);
    await waitForExit(recorded);
  });
});

// ---------------------------------------------------------------- lifecycle admission gate

/**
 * Models the consume handoff needed by the lifecycle gate tests. Refusals
 * throw a generic error; the nonce-required exit uses production admission.
 */
function modeledAdmitHostStartSpawn(
  consumeAdoptionFake: RunHostStartDeps["lifecycle"]["consumeAdoption"],
  seen: {
    admits: number;
    consumedSeen: Array<HostStartAdoptionConsumeResult | null>;
  },
): RunHostStartDeps["admitHostStartSpawn"] {
  return async (options, run, _onAdmittedBeside, handoff) => {
    seen.admits += 1;
    seen.consumedSeen.push(handoff.consumed);
    const serviceLabel =
      "serviceLabel" in options ? options.serviceLabel : null;
    const adoptionNonce =
      "adoptionNonce" in options ? options.adoptionNonce : null;
    // Production consumes a proof only for a labelled start; an unlabelled
    // one has none to consume and reads as `absent`.
    const adoption =
      handoff.consumed ??
      (serviceLabel === null
        ? { kind: "absent" as const }
        : await consumeAdoptionFake(
            options.environment,
            serviceLabel,
            adoptionNonce,
          ));
    if (adoption.kind !== "absent" && adoption.kind !== "grant") {
      throw new Error(adoption.reason);
    }
    if (adoption.kind === "grant") {
      handoff.onGranted(adoption.grant.origin);
      return { kind: "ran", result: await run() };
    }
    return { kind: "ran", result: await run() };
  };
}

describe("runHostStart - the lifecycle gate is not re-asked on a same-run relaunch", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("spawns unattended on attempt 2 without ever asking the park rule, when attempt 1's own proof was refused", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    let consumeCalls = 0;
    const consumeAdoptionFake: RunHostStartDeps["lifecycle"]["consumeAdoption"] =
      async () => {
        consumeCalls += 1;
        // Read adoption again on retry. The new verdict can be absent.
        return consumeCalls === 1
          ? { kind: "refused", reason: "test-refused" }
          : { kind: "absent" };
      };
    let readPresenceCalls = 0;
    const withLinked = withLifecyclePolicy(
      deps,
      "linked",
      consumeAdoptionFake,
      async () => {
        readPresenceCalls += 1;
        return { kind: "absent" };
      },
      async () => "dead",
    );
    const seen = {
      admits: 0,
      consumedSeen: [] as Array<HostStartAdoptionConsumeResult | null>,
    };
    const tracking: Partial<RunHostStartDeps> = {
      ...withChildExit(withLinked, child, 0, null),
      maxRelaunches: 1,
      admitHostStartSpawn: modeledAdmitHostStartSpawn(
        consumeAdoptionFake,
        seen,
      ),
    };

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    // With no proof and dead/absent presence, `decideUnattendedStart`
    // (lifecycle-admission.ts) parks: no attempt should ever reach a spawn,
    // and the park rule must be asked again for attempt 2's own `absent`
    // verdict, not just for the gate's one pre-loop ask.
    expect(recorded.spawnCalls).toHaveLength(0);
    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message === "Host supervisor parked by lifecycle policy",
      ),
    ).toBe(true);
    expect(recorded.exited).toBe(0);
    expect(seen.admits).toBe(1);
    expect(readPresenceCalls).toBe(1);
  });

  it("spawns unattended on attempt 2 even though presence has gone alive by the second ask", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    let consumeCalls = 0;
    const consumeAdoptionFake: RunHostStartDeps["lifecycle"]["consumeAdoption"] =
      async () => {
        consumeCalls += 1;
        return consumeCalls === 1
          ? { kind: "lost", reason: "test-lost" }
          : { kind: "absent" };
      };
    const withLinked = withLifecyclePolicy(
      deps,
      "linked",
      consumeAdoptionFake,
      async () => ({
        kind: "valid",
        record: {
          v: 1,
          pid: 4242,
          processStartIdentity: "pid:4242:alive",
          onExit: "stop",
          policyRev: 1,
          writtenAt: "2026-01-01T00:00:00.000Z",
        },
      }),
      async () => "alive",
    );
    const seen = {
      admits: 0,
      consumedSeen: [] as Array<HostStartAdoptionConsumeResult | null>,
    };
    const tracking: Partial<RunHostStartDeps> = {
      ...withChildExit(withLinked, child, 0, null),
      maxRelaunches: 1,
      admitHostStartSpawn: modeledAdmitHostStartSpawn(
        consumeAdoptionFake,
        seen,
      ),
    };

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(recorded.spawnCalls).toHaveLength(1);
    expect(consumeCalls).toBe(2);
    expect(recorded.exited).toBe(0);
    // Retry must see its own absent verdict.
    expect(seen.consumedSeen[1]?.kind).toBe("absent");
  });
});

describe("runHostStart - admission for a probed service-labelled launch", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("records admission as unattended for a service-labelled probe launch with no grant", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const status = new PassThrough();
    Object.assign(child, { stdio: [null, null, null, status] });
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }

    const invoke = () =>
      runHostStart(
        {
          environment: "production",
          cwd: null,
          serviceLabel: "ai.traycer.host.fallback",
        },
        {
          ...deps,
          readLiveProbeContextForServiceLabel: async () => ({
            kind: "authorised" as const,
            context: {
              transitionId: "transition-1",
              probeNonce: "nonce-1",
              serviceLabel: "ai.traycer.host.fallback",
            },
          }),
          spawn: (command, args, options) => {
            const spawned = originalSpawn(command, args, options);
            setImmediate(() => {
              status.end();
              child.emit("exit", 0, null);
            });
            return spawned;
          },
        },
      );

    await runUntilExit(invoke, recorded);

    // An authorised probe makes `serviceStarted` false but leaves the
    // service label intact. Without an adoption grant, the run is still
    // unattended and parkable. A foreground run cannot be parked.
    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
    expect(recorded.lifecycleRecordWrites[0]?.runState.admission).toBe(
      "unattended",
    );
  });
});

// ---------------------------------------------------------------- admitHostStartSpawn

describe("defaultRunHostStartDeps.admitHostStartSpawn - a handed-off grant is honoured without re-consuming", () => {
  it("acknowledges and runs on the gate's handed-off grant, never calling consumeHostStartAdoption itself", async () => {
    const { grant, abandonCalls, acknowledgeSpawnCalls } =
      makeFakeGrant("desktop");
    const onGrantedCalls: Array<HostStartOrigin | null> = [];
    const consumeSpy = vi.spyOn(
      hostStartAdoptionModule,
      "consumeHostStartAdoption",
    );
    const child = asChildProcess(makeStubChild());

    const result = await defaultRunHostStartDeps.admitHostStartSpawn(
      {
        environment: "production",
        cwd: null,
        serviceLabel: "ai.traycer.host.fallback",
        adoptionNonce: null,
      },
      async () => child,
      () => undefined,
      {
        attemptId: "fallback-spawn",
        isRelaunch: false,
        consumed: { kind: "grant", grant },
        onGranted: (origin) => onGrantedCalls.push(origin),
        stopRequested: async () => null,
      },
    );

    // The gate already consumed the proof to decide the park rule
    // (`lifecycle-admission.ts`); this admission must use THAT result, not
    // consume a second, fresh proof of its own.
    expect(consumeSpy).not.toHaveBeenCalled();
    expect(onGrantedCalls).toEqual(["desktop"]);
    expect(acknowledgeSpawnCalls).toHaveLength(1);
    expect(abandonCalls).toHaveLength(1);
    expect(result).toEqual({ kind: "ran", result: child });

    consumeSpy.mockRestore();
  });
});

describe("runHostStart - the run state records this supervisor's own start identity", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("stamps supervisorStartIdentity from lifecycle.ownStartIdentity() into the published run state", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const TOKEN: ProcessStartIdentity = "linux:test-own-identity-token";
    const baseLifecycle = deps.lifecycle;
    if (baseLifecycle === undefined) {
      throw new Error("test lifecycle dependency missing");
    }
    const tracking: Partial<RunHostStartDeps> = withChildExit(
      {
        ...deps,
        lifecycle: {
          ...baseLifecycle,
          ownStartIdentity: async () => TOKEN,
        },
      },
      child,
      0,
      null,
    );

    await runUntilExit(
      () => runHostStart({ environment: "production", cwd: null }, tracking),
      recorded,
    );

    expect(recorded.lifecycleRecordWrites).toHaveLength(1);
    expect(
      recorded.lifecycleRecordWrites[0]?.runState.supervisorStartIdentity,
    ).toBe(TOKEN);
  });
});

describe("runHostStart - a proof published during a slow presence probe (settling)", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  it("honours a late grant instead of parking", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const { grant } = makeFakeGrant("desktop");
    let consumeCalls = 0;
    const consumeAdoptionFake: RunHostStartDeps["lifecycle"]["consumeAdoption"] =
      async () => {
        consumeCalls += 1;
        // The gate's own first ask is `absent`; a second ask - one only the
        // FIXED code would ever make, after the slow presence probe below
        // resolves - models an explicit starter's proof landing while that
        // probe was in flight.
        return consumeCalls === 1
          ? { kind: "absent" }
          : { kind: "grant", grant };
      };
    const tracking = withChildExit(
      withLifecyclePolicy(
        deps,
        "linked",
        consumeAdoptionFake,
        async () => ({
          kind: "valid",
          record: {
            v: 1,
            pid: 4242,
            processStartIdentity: "pid:4242:dead",
            onExit: "stop",
            policyRev: 1,
            writtenAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        async () => "dead",
      ),
      child,
      0,
      null,
    );

    await runUntilExit(() => runHostStart(LABELLED_START, tracking), recorded);

    expect(
      recorded.loggerInfos.some(
        (entry) =>
          entry.message === "Host supervisor parked by lifecycle policy",
      ),
    ).toBe(false);
    expect(recorded.spawnCalls).toHaveLength(1);
    expect(consumeCalls).toBe(2);
  });
});

describe("runHostStart - previous-exit record", () => {
  const exec = "/opt/traycer/host/install/traycer-host";
  const heapLimitBytes = 4831838208;
  const heapUsedBytes = 4100000000;
  const heapFatalLine =
    "FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory\n";

  /** Every record the supervisor wrote must be one the host's parser accepts. */
  function expectEveryRecordParses(recorded: Recorded): void {
    for (const record of recorded.previousExits) {
      expect(parseHostPreviousExit(record)).toEqual(record);
    }
  }

  async function runExit(options: {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly stderrText: string | null;
    readonly report: CrashReportMatch | null;
    /** Deps layered over the stubs; given the run's recorder. */
    readonly overrides: (
      recorded: Recorded,
      base: Partial<RunHostStartDeps>,
    ) => Partial<RunHostStartDeps>;
  }): Promise<Recorded> {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const stderr = new PassThrough();
    Object.assign(child, { stderr });
    recorded.findCrashReportResult = options.report;
    const originalSpawn = deps.spawn;
    if (originalSpawn === undefined) {
      throw new Error("test spawn dependency missing");
    }
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...deps,
            ...options.overrides(recorded, deps),
            spawn: (command, args, spawnOptions) => {
              const spawned = originalSpawn(command, args, spawnOptions);
              setImmediate(() => {
                if (options.stderrText !== null) {
                  stderr.write(Buffer.from(options.stderrText));
                }
                stderr.end();
                child.emit("exit", options.code, options.signal);
              });
              return spawned;
            },
          },
        ),
      recorded,
    );
    return recorded;
  }

  const oomReport: CrashReportMatch = {
    filename: "report.oom.json",
    summary: "event=Allocation failed trigger=OOMError",
    memory: {
      heapLimitBytes,
      heapUsedBytes,
      rssBytes: null,
      heapSpaceUsedBytes: NO_HEAP_SPACE_USED_BYTES,
    },
    heapOutOfMemory: true,
  };

  it("records out-of-memory with this attempt's id and the report's heap numbers when a SIGABRT death printed the heap fatal line", async () => {
    const recorded = await runExit({
      code: null,
      signal: "SIGABRT",
      stderrText: heapFatalLine,
      report: oomReport,
      overrides: () => ({}),
    });
    expectEveryRecordParses(recorded);
    const marker = recorded.markers.find((m) => m.phase === "killed");
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]).toMatchObject({
      v: 1,
      kind: "out-of-memory",
      attemptId: marker?.fields.attemptId,
      signal: "SIGABRT",
      exitCode: null,
      heapLimitBytes,
      heapUsedBytes,
    });
    expect(recorded.sequence.indexOf("previous-exit")).toBeGreaterThan(
      recorded.sequence.indexOf("terminal-marker:killed"),
    );
  });

  it("records out-of-memory from the report's flag alone on a nonzero exit", async () => {
    const recorded = await runExit({
      code: 134,
      signal: null,
      stderrText: null,
      report: oomReport,
      overrides: () => ({}),
    });
    expectEveryRecordParses(recorded);
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]?.kind).toBe("out-of-memory");
    expect(recorded.previousExits[0]?.exitCode).toBe(134);
    expect(recorded.previousExits[0]?.heapLimitBytes).toBe(heapLimitBytes);
  });

  it("records out-of-memory from the stderr fatal line alone, with null heap numbers", async () => {
    const recorded = await runExit({
      code: 134,
      signal: null,
      stderrText: heapFatalLine,
      report: null,
      overrides: () => ({}),
    });
    expectEveryRecordParses(recorded);
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]).toMatchObject({
      kind: "out-of-memory",
      heapLimitBytes: null,
      heapUsedBytes: null,
    });
  });

  it("records crashed for a plain nonzero exit with no out-of-memory evidence", async () => {
    const recorded = await runExit({
      code: 7,
      signal: null,
      stderrText: null,
      report: null,
      overrides: () => ({}),
    });
    expectEveryRecordParses(recorded);
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]?.kind).toBe("crashed");
    expect(recorded.previousExits[0]?.exitCode).toBe(7);
  });

  it("records crashed for an unsolicited SIGKILL, which no stop asked for", async () => {
    const recorded = await runExit({
      code: null,
      signal: "SIGKILL",
      stderrText: null,
      report: null,
      overrides: () => ({ maxRelaunches: 0 }),
    });
    expectEveryRecordParses(recorded);
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]).toMatchObject({
      kind: "crashed",
      signal: "SIGKILL",
      exitCode: null,
    });
  });

  it("records stopped for a SIGKILL while a stop was requested", async () => {
    // The stop lands while the child runs; true from the start would end the
    // run at the spawn-boundary guard before any child existed.
    const recorded = await runExit({
      code: null,
      signal: "SIGKILL",
      stderrText: null,
      report: null,
      overrides: (run) => ({
        maxRelaunches: 0,
        hasStopIntent: async () => (run.spawnCalls.length > 0 ? "stop" : null),
      }),
    });
    expectEveryRecordParses(recorded);
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]).toMatchObject({
      kind: "stopped",
      signal: "SIGKILL",
    });
  });

  it("records a requested restart as stopped for the first attempt, before the second spawns", async () => {
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withScriptedAttempts(deps, [
      { code: RESTART_EXIT_CODE, signal: null },
      { code: 0, signal: null },
    ]);
    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          { ...scripted.deps, maxRelaunches: 5 },
        ),
      recorded,
    );
    expectEveryRecordParses(recorded);
    const firstAttempt = recorded.markers.find((m) => m.phase === "starting");
    expect(recorded.previousExits[0]).toMatchObject({
      kind: "stopped",
      exitCode: RESTART_EXIT_CODE,
      signal: null,
      attemptId: firstAttempt?.fields.attemptId,
    });
    const spawns = recorded.sequence
      .map((label, index) => (label === "spawn" ? index : -1))
      .filter((index) => index >= 0);
    expect(spawns).toHaveLength(2);
    expect(recorded.sequence.indexOf("previous-exit")).toBeLessThan(spawns[1]);
  });

  it("writes a parseable record for a forced shutdown (recorded as stopped)", async () => {
    const recorded = await runExit({
      code: 0,
      signal: null,
      stderrText:
        "host-shutdown-forced reason=watchdog pending=host close (30000ms)\n",
      report: null,
      overrides: () => ({}),
    });
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]).toMatchObject({
      kind: "stopped",
      exitCode: 0,
      signal: null,
    });
    expectEveryRecordParses(recorded);
  });

  it("writes a parseable record for a Windows requested kill (recorded as stopped)", async () => {
    const recorded = await runExit({
      code: 0xffffffff,
      signal: null,
      stderrText: null,
      report: null,
      overrides: (run, base) => ({
        ...withLifecyclePlatform(base, "win32"),
        maxRelaunches: 0,
        hasStopIntent: async () => (run.spawnCalls.length > 0 ? "stop" : null),
      }),
    });
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]).toMatchObject({
      kind: "stopped",
      exitCode: 0xffffffff,
      signal: null,
    });
    expectEveryRecordParses(recorded);
  });

  it("writes a parseable record for a Windows session end (recorded as stopped)", async () => {
    const recorded = await runExit({
      code: 0xc000026b,
      signal: null,
      stderrText: null,
      report: null,
      overrides: (_run, base) => ({
        ...withLifecyclePlatform(base, "win32"),
        maxRelaunches: 0,
      }),
    });
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]).toMatchObject({
      kind: "stopped",
      exitCode: 0xc000026b,
      signal: null,
    });
    expectEveryRecordParses(recorded);
  });

  it("records exited for a clean exit", async () => {
    const recorded = await runExit({
      code: 0,
      signal: null,
      stderrText: null,
      report: null,
      overrides: () => ({}),
    });
    expectEveryRecordParses(recorded);
    expect(recorded.previousExits).toHaveLength(1);
    expect(recorded.previousExits[0]?.kind).toBe("exited");
  });

  it("keeps the exit outcome and the marker when the record cannot be written", async () => {
    const attempts: string[] = [];
    const recorded = await runExit({
      code: 7,
      signal: null,
      stderrText: null,
      report: null,
      overrides: () => ({
        writePreviousExit: () => {
          attempts.push("write");
          throw new Error("disk full");
        },
      }),
    });
    expectEveryRecordParses(recorded);
    expect(attempts).toEqual(["write"]);
    expect(recorded.exited).toBe(7);
    expect(recorded.markers.some((m) => m.phase === "crashed")).toBe(true);
  });
});

describe("runHostStart - advisory work after an admitted manual start", () => {
  it("starts the advisory once across an intentional restart without waiting for it", async () => {
    const exec = "/opt/traycer/host/install/traycer-host";
    const { recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const scripted = withRestartAttempts(deps);
    let releaseProbe: () => void = () => {
      throw new Error("advisory probe gate was not initialized");
    };
    let probeSettled = false;
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const probeRun = probeGate.then(() => {
      probeSettled = true;
    });
    const onHostStarted = vi.fn(() => {
      recorded.sequence.push("credential-probe");
      return probeRun;
    });
    let runSettled = false;
    const supervision = runHostStart(
      { environment: "production", cwd: null },
      {
        ...scripted.deps,
        maxRelaunches: MAX_CONSECUTIVE_RELAUNCHES,
        onHostStarted,
      },
    ).finally(() => {
      runSettled = true;
    });

    try {
      await vi.waitFor(() => {
        expect(recorded.spawnCalls).toHaveLength(2);
        expect(runSettled).toBe(true);
      });

      expect(onHostStarted).toHaveBeenCalledTimes(1);
      expect(recorded.spawnCalls).toHaveLength(2);
      expect(recorded.exited).toBe(0);
      expect(probeSettled).toBe(false);
      expect(recorded.sequence.indexOf("spawn")).toBeLessThan(
        recorded.sequence.indexOf("credential-probe"),
      );
    } finally {
      releaseProbe();
      await supervision;
    }

    await probeRun;
    expect(probeSettled).toBe(true);
  });

  it("logs a rejected advisory diagnostic only at debug level and still supervises the child", async () => {
    const diagnostic =
      "manual-start-probe-marker path=/private/test/credentials body=distinctive";
    const exec = "/opt/traycer/host/install/traycer-host";
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    const onHostStarted = vi.fn(async () => {
      throw new Error(diagnostic);
    });
    const tracking = withChildExit({ ...deps, onHostStarted }, child, 0, null);

    await runUntilExit(
      () => runHostStart({ environment: "production", cwd: null }, tracking),
      recorded,
    );
    await vi.waitFor(() => expect(recorded.loggerWarns).toHaveLength(1));

    expect(onHostStarted).toHaveBeenCalledTimes(1);
    expect(recorded.exited).toBe(0);
    expect(recorded.loggerWarns[0]).toEqual({
      message:
        "Host credential provisioning threw; the command itself was unaffected",
      fields: { kind: "error" },
    });
    expect(JSON.stringify(recorded.loggerWarns)).not.toContain(diagnostic);
    expect(JSON.stringify(recorded.loggerDebugs)).toContain(diagnostic);
  });
});

describe("runHostStart - an update the machine went down in", () => {
  const exec = "/opt/traycer/host/install/traycer-host";

  function removeHostHome(): void {
    rmSync(hostHomeDir("production"), { recursive: true, force: true });
  }

  beforeEach(removeHostHome);

  afterEach(() => {
    __setBootIdForTest(undefined);
    removeHostHome();
  });

  it("restores the install before it resolves what to start", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);
    let restored = false;

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(
            {
              ...deps,
              restoreInstallOfCutOffUpdate: async () => {
                restored = true;
              },
              // Nothing is installed until the restore has run.
              readInstallRecord: async () =>
                restored ? sampleRecord(exec) : null,
            },
            child,
            0,
            null,
          ),
        ),
      recorded,
    );

    expect(recorded.errors).toEqual([]);
    expect(recorded.spawnCalls.map((call) => call.command)).toEqual([exec]);
  });

  it("starts anyway, with one warning, when the restore fails", async () => {
    const { child, recorded, deps } = makeRunStubs(sampleRecord(exec), null);

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          withChildExit(
            {
              ...deps,
              restoreInstallOfCutOffUpdate: async () => {
                throw new Error("the disk said no");
              },
            },
            child,
            0,
            null,
          ),
        ),
      recorded,
    );

    expect(recorded.spawnCalls.map((call) => call.command)).toEqual([exec]);
    expect(recorded.loggerWarns).toEqual([
      {
        message: "Could not check the install an update was replacing",
        fields: { environment: "production", error: "the disk said no" },
      },
    ]);
  });

  async function writeInstall(version: string): Promise<void> {
    const installDir = hostInstallDir("production");
    const executablePath = join(installDir, "traycer-host");
    mkdirSync(installDir, { recursive: true });
    writeFileSync(executablePath, `host ${version}`);
    await writeHostInstallRecord("production", {
      ...sampleRecord(executablePath),
      version,
      platform: currentInstallPlatform(),
      arch: currentInstallArch(),
      executableSha256: createHash("sha256")
        .update(`host ${version}`)
        .digest("hex"),
    });
  }

  function writeRecordOfAnotherBoot(phase: "applying" | "preparing"): void {
    mkdirSync(hostHomeDir("production"), { recursive: true });
    writeFileSync(
      updateAttemptRecordPath(hostHomeDir("production")),
      `${JSON.stringify({
        schemaVersion: 2,
        attemptId: "attempt-1",
        generation: 1,
        sequence: 1,
        trigger: "manual",
        targetVersion: "2.0.0",
        phase,
        execution: "active",
        continuation: null,
        progress: null,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        completedAt: null,
        error: null,
        bootId: "boot-a",
      })}\n`,
    );
    __setBootIdForTest("boot-b");
  }

  /** The start with the real restore, resolution and admission. */
  async function startFromDisk(): Promise<string[]> {
    const { child, recorded, deps } = makeRunStubs(null, null);
    const {
      admitHostStartSpawn: _admit,
      readInstallRecord: _read,
      pathExists: _exists,
      restoreInstallOfCutOffUpdate: _restore,
      ...stubbed
    } = deps;
    const spawned: string[] = [];
    const wired = withChildExit(stubbed, child, 0, null);
    const spawn = wired.spawn;
    if (spawn === undefined) throw new Error("test spawn dependency missing");

    await runUntilExit(
      () =>
        runHostStart(
          { environment: "production", cwd: null },
          {
            ...wired,
            spawn: (command, args, options) => {
              spawned.push(readFileSync(command, "utf8"));
              return spawn(command, args, options);
            },
          },
        ),
      recorded,
    );
    return spawned;
  }

  it("starts the previous host where the swap left a truncated one", async () => {
    await writeInstall("1.0.0");
    renameSync(
      hostInstallDir("production"),
      `${hostInstallDir("production")}.old-1000`,
    );
    await writeInstall("2.0.0");
    writeFileSync(join(hostInstallDir("production"), "traycer-host"), "host");
    writeRecordOfAnotherBoot("applying");

    expect(await startFromDisk()).toEqual(["host 1.0.0"]);
  });

  it("starts the installed host where the update was still preparing", async () => {
    await writeInstall("1.0.0");
    writeRecordOfAnotherBoot("preparing");

    expect(await startFromDisk()).toEqual(["host 1.0.0"]);
  });
});
