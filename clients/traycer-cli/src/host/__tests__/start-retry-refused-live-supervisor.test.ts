import { rmSync } from "node:fs";
import { rm, writeFile, mkdir } from "node:fs/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  withUpdateContender,
  updateAttemptRecordPath,
  type HostUpdateAttemptRecord,
  type UpdateMutationCapability,
} from "@traycer-clients/shared/host-update";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { SupervisorRecord } from "@traycer/protocol/config/supervisor-record";

// These regressions exercise update-mutation's response after a service
// relaunch has no spawn acknowledgement. Real attempt locks and supervisor
// records distinguish a live successor from an answering host, and retry
// decisions follow the supervisor's admission. The Windows composition rows
// use the real adapter and adoption lease with a recording scheduler.
//
// Report `supervisor-relaunching` only if the standing attempt admits a
// relaunch. For a refusal (e.g. downloading), wait for the supervisor to
// leave. An answering host wins. Retry once with fresh proof only after the
// supervisor leaves and the host is provably gone. If the supervisor stays
// through both waits, surface the original acknowledgement timeout.
//
// Redirect homedir before imports. The adoption helpers, attempt lock and
// record reader resolve their paths at module load.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = mkdtempSync(
      join(
        actual.tmpdir(),
        "traycer-start-retry-refused-live-supervisor-test-",
      ),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

// Keep lock and supervisor setup on real timers. The Windows composition rows
// switch to a fake clock only after the adoption lease begins waiting, then
// advance its unchanged acknowledgement budget or poll explicitly.
// Mock the shared bounds directly. The adoption lease reads its budget
// there, so mocking the CLI re-export would leave the real timeout in use.
const ACK_WAIT_MS_FOR_TEST = vi.hoisted(() => 300);
vi.mock(
  "@traycer-clients/shared/host-start-adoption/spawn-edge-bounds",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-start-adoption/spawn-edge-bounds")
      >();
    return { ...actual, HOST_START_ADOPTION_ACK_WAIT_MS: ACK_WAIT_MS_FOR_TEST };
  },
);

const incumbent = vi.hoisted(() => ({ hostServing: false }));
vi.mock("../incumbent-check", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../incumbent-check")>()),
  findLiveIncumbentHost: async () =>
    incumbent.hostServing
      ? {
          pid: process.pid,
          version: "1.0.0",
          websocketUrl: "ws://127.0.0.1:1/rpc",
        }
      : null,
}));

// Keep supervisor discovery and waiting real. Shorten the budget so the
// cap test avoids waiting 90 seconds per attempt.
const WAIT_DEPS_FOR_TEST = vi.hoisted(() => ({
  waitMs: 400,
  pollIntervalMs: 20,
}));
const waitCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../service-supervisor-relaunch", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../service-supervisor-relaunch")>();
  return {
    ...actual,
    defaultSupervisorRelaunchWaitDeps: {
      ...actual.defaultSupervisorRelaunchWaitDeps,
      now: () => {
        waitCalls.count += 1;
        return actual.defaultSupervisorRelaunchWaitDeps.now();
      },
      ...WAIT_DEPS_FOR_TEST,
    },
  };
});

import {
  admitSupervisorLifecycle,
  type SupervisorLifecycleGateDeps,
} from "../lifecycle-admission";
import { SpawnAcknowledgementTimeoutError } from "@traycer-clients/shared/host-start-adoption/spawn-acknowledgement-error";
import {
  consumeHostStartAdoption,
  readHostStartAdoptionNonce,
} from "../host-start-adoption";
import {
  relaunchHostAfterRestartWithAttempt,
  startHostServiceWithAttempt,
} from "../update-mutation";
import { atServiceSpawnEdge } from "../../service/spawn-edge";
import { HOST_START_ADOPTION_ACK_WAIT_MS } from "../../service/spawn-edge-bounds";
import { cliInstallHomeDir, hostHomeDir } from "../../store/paths";
import { readProcessStartIdentity } from "../../store/process-identity";
import {
  createWindowsController,
  setWindowsDefinitionDepsForTests,
  setWindowsStartEvidenceDepsForTests,
  setWindowsTaskUserSidReaderForTests,
  type ProcessRunner,
  type WindowsDefinitionDeps,
  type WindowsServiceController,
  type WindowsStartEvidenceDeps,
} from "../../service/platforms/windows";
import { CLI_ERROR_CODES } from "../../runner/errors";
import {
  removeSupervisorRecords,
  writeSupervisorRecords,
  type SupervisorRunState,
} from "../lifecycle-files";
import type { ServiceLabel, RestartStop } from "../../service";
import type {
  HostLifecycleMode,
  HostLifecyclePolicy,
} from "@traycer/protocol/config/host-lifecycle-policy";
import type { LifecycleRecordRead } from "../lifecycle-files";
import type { HostStartOrigin } from "../lifecycle-origin";
import type { SpawnEvidenceBaseline } from "../spawn-evidence";
import type { WithCliUpdateContenderOptions } from "../update-contender";

const adoptionWaitObserver = vi.hoisted(() => ({
  onWaitStarted: null as (() => void) | null,
  waitForSpawn: null as
    | ((waitForSpawn: () => Promise<number | void>) => Promise<number | void>)
    | null,
}));

vi.mock("../host-start-adoption", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../host-start-adoption")>();
  return {
    ...actual,
    publishHostStartAdoption: async (
      capability: UpdateMutationCapability,
      options: WithCliUpdateContenderOptions,
      serviceLabel: string,
      origin: HostStartOrigin,
    ) => {
      const lease = await actual.publishHostStartAdoption(
        capability,
        options,
        serviceLabel,
        origin,
      );
      return {
        cancel: lease.cancel,
        waitForSpawn: async () => {
          const waitForSpawn = adoptionWaitObserver.waitForSpawn;
          const waiting =
            waitForSpawn === null
              ? lease.waitForSpawn()
              : waitForSpawn(lease.waitForSpawn);
          const onWaitStarted = adoptionWaitObserver.onWaitStarted;
          if (onWaitStarted !== null) onWaitStarted();
          return waiting;
        },
      };
    },
  };
});

beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
  expect(HOST_START_ADOPTION_ACK_WAIT_MS).toBe(ACK_WAIT_MS_FOR_TEST);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

const pendingTimers: NodeJS.Timeout[] = [];
const pendingRecordRemovals: Promise<void>[] = [];

afterEach(async () => {
  incumbent.hostServing = false;
  adoptionWaitObserver.onWaitStarted = null;
  for (const timer of pendingTimers.splice(0)) clearTimeout(timer);
  await Promise.all(pendingRecordRemovals.splice(0));
  setWindowsDefinitionDepsForTests(null);
  setWindowsStartEvidenceDepsForTests(null);
  setWindowsTaskUserSidReaderForTests(null);
  await rm(hostHomeDir("production"), { recursive: true, force: true });
});

const ENVIRONMENT = "production" as const;
const LABEL: ServiceLabel = {
  id: "ai.traycer.host",
  displayName: "Traycer Host",
  environment: "production",
  devSlot: null,
};

function linkedPolicy(): LifecycleRecordRead<HostLifecyclePolicy> {
  const mode: HostLifecycleMode = "linked";
  return {
    kind: "valid",
    record: {
      v: 1,
      rev: 1,
      mode,
      updatedAt: "2026-01-01T00:00:00.000Z",
      updatedBy: "cli",
    },
  };
}

/** A fresh supervisor consumes the proof published by this call. */
function gateDeps(): SupervisorLifecycleGateDeps {
  return {
    readPolicy: async () => linkedPolicy(),
    readPresence: async () => ({ kind: "absent" }),
    probePresence: async () => {
      throw new Error(
        "probePresence must not be called: readPresence is absent",
      );
    },
    consumeAdoption: (environment, serviceLabel, adoptionNonce) =>
      consumeHostStartAdoption(environment, serviceLabel, adoptionNonce),
    now: () => new Date().toISOString(),
  };
}

// Recovery maintenance admits both facades even during downloading or
// preparing, so they can reach the supervisor's stricter relaunch check.
const CONTENDER_OPTIONS = {
  environment: ENVIRONMENT,
  reason: "start-retry-refused-live-supervisor-test",
  waitMs: 0,
  pollIntervalMs: 10,
  admission: "recovery-maintenance" as const,
};

async function runStarter(controller: FakeController) {
  const admitted = await withUpdateContender(
    {
      hostHomeDir: hostHomeDir(ENVIRONMENT),
      reason: CONTENDER_OPTIONS.reason,
      waitMs: 0,
      pollIntervalMs: 10,
      admission: CONTENDER_OPTIONS.admission,
    },
    (capability) =>
      startHostServiceWithAttempt(
        capability,
        CONTENDER_OPTIONS,
        "terminal",
        controller,
        LABEL,
        undefined,
      ),
  );
  if (admitted.kind !== "ran") {
    throw new Error(`the contender did not admit the start: ${admitted.kind}`);
  }
  return admitted.result;
}

const STOPPED: RestartStop = { forcedRecycle: false };

async function runRelauncher(controller: FakeRelauncher, stopped: RestartStop) {
  const admitted = await withUpdateContender(
    {
      hostHomeDir: hostHomeDir(ENVIRONMENT),
      reason: CONTENDER_OPTIONS.reason,
      waitMs: 0,
      pollIntervalMs: 10,
      admission: CONTENDER_OPTIONS.admission,
    },
    (capability) =>
      relaunchHostAfterRestartWithAttempt(
        capability,
        CONTENDER_OPTIONS,
        "maintenance",
        controller,
        LABEL,
        stopped,
      ),
  );
  if (admitted.kind !== "ran") {
    throw new Error(
      `the contender did not admit the relaunch: ${admitted.kind}`,
    );
  }
  return admitted.result;
}

interface FakeStatus {
  readonly state: "running" | "stopped" | "externally-managed";
  readonly version: string;
  readonly listenUrl: null;
  readonly pid: null;
}

interface FakeController {
  status: () => Promise<FakeStatus>;
  relaunchRegistration: () => Promise<{ kind: "registered" | "none" }>;
  start: () => Promise<void>;
  hostStartAdoptionLabel: (label: ServiceLabel) => Promise<string>;
}

interface FakeControllerHandle {
  readonly controller: FakeController;
  readonly calls: { start: number; status: number };
  readonly service: { active: boolean };
  readonly grants: { count: number };
  readonly noOpDecided: Promise<void>;
}

/**
 * Publish the real proof at the spawn edge. An active service ignores the
 * start, leaving the proof to time out. A stopped one launches a supervisor
 * that consumes and acknowledges this call's proof.
 */
function fakeManagedController(): FakeControllerHandle {
  const calls = { start: 0, status: 0 };
  const service = { active: true };
  const grants = { count: 0 };
  let resolveNoOpDecided: () => void;
  const noOpDecided = new Promise<void>((resolve) => {
    resolveNoOpDecided = resolve;
  });
  return {
    controller: {
      status: async (): Promise<FakeStatus> => {
        calls.status += 1;
        return {
          state: service.active ? "running" : "stopped",
          version: "1.0.0",
          listenUrl: null,
          pid: null,
        };
      },
      relaunchRegistration: async () => ({ kind: "registered" }),
      start: async () => {
        calls.start += 1;
        await atServiceSpawnEdge();
        if (service.active) {
          resolveNoOpDecided();
          return;
        }
        service.active = true;
        const nonce = await readHostStartAdoptionNonce(ENVIRONMENT, LABEL.id);
        const gate = await admitSupervisorLifecycle(
          {
            environment: ENVIRONMENT,
            serviceLaunch: { serviceLabel: LABEL.id, adoptionNonce: nonce },
          },
          gateDeps(),
        );
        if (
          gate.kind === "run" &&
          gate.consumed !== null &&
          gate.consumed.kind === "grant"
        ) {
          grants.count += 1;
          await gate.consumed.grant.acknowledgeSpawn();
        }
      },
      hostStartAdoptionLabel: async (label: ServiceLabel) => label.id,
    },
    calls,
    service,
    grants,
    noOpDecided,
  };
}

interface FakeRelauncher {
  status: () => Promise<FakeStatus>;
  relaunchRegistration: () => Promise<{ kind: "registered" | "none" }>;
  relaunchAfterRestart: (
    label: ServiceLabel,
    stop: RestartStop,
  ) => Promise<void>;
  hostStartAdoptionLabel: (label: ServiceLabel) => Promise<string>;
}

interface FakeRelauncherHandle {
  readonly controller: FakeRelauncher;
  readonly calls: { relaunch: number; status: number };
  readonly service: { active: boolean };
  readonly grants: { count: number };
  readonly noOpDecided: Promise<void>;
}

function fakeManagedRelauncher(): FakeRelauncherHandle {
  const calls = { relaunch: 0, status: 0 };
  const service = { active: true };
  const grants = { count: 0 };
  let resolveNoOpDecided: () => void;
  const noOpDecided = new Promise<void>((resolve) => {
    resolveNoOpDecided = resolve;
  });
  return {
    controller: {
      status: async (): Promise<FakeStatus> => {
        calls.status += 1;
        return {
          state: service.active ? "running" : "stopped",
          version: "1.0.0",
          listenUrl: null,
          pid: null,
        };
      },
      relaunchRegistration: async () => ({ kind: "registered" }),
      relaunchAfterRestart: async () => {
        calls.relaunch += 1;
        await atServiceSpawnEdge();
        if (service.active) {
          resolveNoOpDecided();
          return;
        }
        service.active = true;
        const nonce = await readHostStartAdoptionNonce(ENVIRONMENT, LABEL.id);
        const gate = await admitSupervisorLifecycle(
          {
            environment: ENVIRONMENT,
            serviceLaunch: { serviceLabel: LABEL.id, adoptionNonce: nonce },
          },
          gateDeps(),
        );
        if (
          gate.kind === "run" &&
          gate.consumed !== null &&
          gate.consumed.kind === "grant"
        ) {
          grants.count += 1;
          await gate.consumed.grant.acknowledgeSpawn();
        }
      },
      hostStartAdoptionLabel: async (label: ServiceLabel) => label.id,
    },
    calls,
    service,
    grants,
    noOpDecided,
  };
}

function sampleSupervisorRecord(pid: number): SupervisorRecord {
  return {
    v: 1,
    pid,
    cliVersion: "1.0.0",
    capabilities: [],
    startedAt: new Date().toISOString(),
    startIdentity: null,
    admittedAs: null,
  };
}

function sampleRunState(
  pid: number,
  identity: ProcessStartIdentity | null,
): SupervisorRunState {
  return {
    v: 1,
    supervisorPid: pid,
    supervisorStartIdentity: identity,
    admission: "granted",
    origin: null,
    adopted: false,
    lastPresence: null,
    updatedAt: new Date().toISOString(),
  };
}

/** Use this process's identity to model a competing live supervisor. */
async function writeLiveServiceSupervisorRecord(): Promise<void> {
  const identity = readProcessStartIdentity(process.pid);
  await writeSupervisorRecords(ENVIRONMENT, {
    record: sampleSupervisorRecord(process.pid),
    runState: sampleRunState(process.pid, identity),
  });
}

async function removeLiveServiceSupervisorRecord(): Promise<void> {
  await removeSupervisorRecords(ENVIRONMENT, process.pid, "all");
}

/** Schedule best-effort removal and settle it before deleting the fixture home. */
function scheduleSupervisorRecordRemoval(
  ms: number,
  beforeRemoval: (() => void) | undefined,
): void {
  const timer = setTimeout(() => {
    beforeRemoval?.();
    pendingRecordRemovals.push(
      removeLiveServiceSupervisorRecord().catch(() => undefined),
    );
  }, ms);
  pendingTimers.push(timer);
}

function attemptRecord(
  overrides: Partial<HostUpdateAttemptRecord>,
): HostUpdateAttemptRecord {
  return {
    schemaVersion: 2,
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    trigger: "manual",
    targetVersion: "1.2.3",
    phase: "downloading",
    execution: "active",
    continuation: null,
    progress: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    error: null,
    ...overrides,
  };
}

async function writeAttemptRecord(
  overrides: Partial<HostUpdateAttemptRecord>,
): Promise<void> {
  const home = hostHomeDir(ENVIRONMENT);
  await mkdir(home, { recursive: true });
  await writeFile(
    updateAttemptRecordPath(home),
    `${JSON.stringify(attemptRecord(overrides))}\n`,
    "utf8",
  );
}

const WINDOWS_TASK_USER_SID = "S-1-5-21-1000-2000-3000-1001";

function strictWindowsTaskXml(): string {
  const command = `${cliInstallHomeDir(ENVIRONMENT)}/bin/traycer.exe`;
  return `<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><Principals><Principal id="Author"><UserId>${WINDOWS_TASK_USER_SID}</UserId></Principal></Principals><Settings><Enabled>true</Enabled><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy></Settings><Actions Context="Author"><Exec><Command>${command}</Command><Arguments>host start</Arguments></Exec></Actions></Task>`;
}

function useStrictWindowsTaskFixture(): void {
  setWindowsTaskUserSidReaderForTests(() => WINDOWS_TASK_USER_SID);
  const deps: WindowsDefinitionDeps = {
    queryTaskXml: async () => ({ kind: "xml", xml: strictWindowsTaskXml() }),
    predictCli: async () => {
      throw new Error("strict relaunch must not resolve a new CLI");
    },
    resolveCli: async () => {
      throw new Error("strict relaunch must not stage a new CLI");
    },
  };
  setWindowsDefinitionDepsForTests(deps);
}

function isTaskStateRead(command: string, args: readonly string[]): boolean {
  const script = args[3] ?? "";
  return (
    command
      .toLowerCase()
      .endsWith("\\windowspowershell\\v1.0\\powershell.exe") &&
    args[0] === "-NoProfile" &&
    args[1] === "-NonInteractive" &&
    args[2] === "-Command" &&
    script.includes("Schedule.Service") &&
    script.includes("[Console]::Out.Write([int]$task.State)")
  );
}

function success(stdout: string) {
  return { stdout, stderr: "", exitCode: 0 };
}

function emptySpawnBaseline(): SpawnEvidenceBaseline {
  return {
    log: {
      path: "/tmp/host.log",
      exists: false,
      size: 0,
      dev: null,
      ino: null,
      mtimeMs: null,
    },
    pidMetadata: {
      path: "/tmp/pid.json",
      exists: false,
      mtimeMs: null,
      pid: null,
    },
  };
}

function noSpawnEvidenceDeps(): WindowsStartEvidenceDeps {
  return {
    captureBaseline: async () => emptySpawnBaseline(),
    createEvidenceReader: () => ({ collect: async () => null }),
    sleep: async () => undefined,
    verifyTimeoutMs: 20,
    verifyPollMs: 1,
  };
}

function recordingWindowsRelaunchController(
  taskState: () => string,
  onRun: () => Promise<void>,
): {
  readonly calls: {
    readonly command: string;
    readonly args: readonly string[];
  }[];
  readonly controller: WindowsServiceController;
} {
  useStrictWindowsTaskFixture();
  const calls: { command: string; args: readonly string[] }[] = [];
  const runner: ProcessRunner = async (command, args) => {
    calls.push({ command, args });
    if (isTaskStateRead(command, args)) return success(taskState());
    if (command === "schtasks") {
      if (args[0] === "/Run") await onRun();
      return success("");
    }
    throw new Error(`unexpected Windows scheduler command: ${command}`);
  };
  const adapter = createWindowsController(runner, { now: () => 0 });
  return {
    calls,
    controller: {
      ...adapter,
      status: async () => ({
        state: "stopped",
        version: null,
        listenUrl: null,
        pid: null,
      }),
    },
  };
}

const ACK_TIMEOUT_MESSAGE =
  "host-start supervisor did not acknowledge its spawn";

describe("afterUnacknowledgedStart must ask whether supervisor-relaunch would admit the standing attempt, not trust it unconditionally", () => {
  // Downloading blocks supervisor relaunch, so retry must wait for departure.
  it("(e1-start) downloading: a live supervisor that leaves before the wait cap is followed by one more start", async () => {
    await writeAttemptRecord({});
    const { controller, calls, service, grants, noOpDecided } =
      fakeManagedController();
    incumbent.hostServing = false;

    const outcome = runStarter(controller);
    await noOpDecided;
    service.active = false;
    await writeLiveServiceSupervisorRecord();
    // Remove after the ack timeout but before the wait cap. Earlier removal
    // would exercise the ordinary stopped-service retry instead.
    scheduleSupervisorRecordRemoval(ACK_WAIT_MS_FOR_TEST + 150, undefined);

    await expect(outcome).resolves.toEqual({ kind: "started" });
    expect(calls.start).toBe(2);
    expect(grants.count).toBe(1);
  });

  it("(e1-relaunch) downloading: a live supervisor that leaves before the wait cap is followed by one more relaunch", async () => {
    await writeAttemptRecord({});
    const { controller, calls, service, grants, noOpDecided } =
      fakeManagedRelauncher();
    incumbent.hostServing = false;

    const outcome = runRelauncher(controller, STOPPED);
    await noOpDecided;
    service.active = false;
    await writeLiveServiceSupervisorRecord();
    scheduleSupervisorRecordRemoval(ACK_WAIT_MS_FOR_TEST + 150, undefined);

    await expect(outcome).resolves.toEqual({ kind: "started" });
    expect(calls.relaunch).toBe(2);
    expect(grants.count).toBe(1);
  });

  it("(e2) preparing (continuation null): a live supervisor that leaves before the wait cap is followed by one more relaunch", async () => {
    await writeAttemptRecord({
      phase: "preparing",
      execution: "active",
      continuation: null,
    });
    const { controller, calls, service, grants, noOpDecided } =
      fakeManagedRelauncher();
    incumbent.hostServing = false;

    const outcome = runRelauncher(controller, STOPPED);
    await noOpDecided;
    service.active = false;
    await writeLiveServiceSupervisorRecord();
    scheduleSupervisorRecordRemoval(ACK_WAIT_MS_FOR_TEST + 150, undefined);

    await expect(outcome).resolves.toEqual({ kind: "started" });
    expect(calls.relaunch).toBe(2);
    expect(grants.count).toBe(1);
  });

  // The relaunch disposition accepts a valid `waiting-for-work` record
  // without checking the installed version.
  it("(e3 guard) waiting-for-work with a live supervisor resolves immediately - no wait", async () => {
    await writeAttemptRecord({
      phase: "waiting-for-work",
      execution: "parked",
      continuation: "resume-apply",
      targetVersion: "9.9.9",
    });
    waitCalls.count = 0;
    const { controller, calls, service, noOpDecided } = fakeManagedController();
    incumbent.hostServing = false;

    const outcome = runStarter(controller);
    await noOpDecided;
    service.active = false;
    await writeLiveServiceSupervisorRecord();

    await expect(outcome).resolves.toEqual({
      kind: "supervisor-relaunching",
      supervisorPid: process.pid,
    });
    expect(calls.start).toBe(1);
    expect(waitCalls.count).toBe(0);
  });

  // With no attempt, there is no disposition to check.
  it("(e4 guard) no attempt record at all, with a live supervisor, resolves immediately - no wait", async () => {
    waitCalls.count = 0;
    const { controller, calls, service, noOpDecided } = fakeManagedController();
    incumbent.hostServing = false;

    const outcome = runStarter(controller);
    await noOpDecided;
    service.active = false;
    await writeLiveServiceSupervisorRecord();

    await expect(outcome).resolves.toEqual({
      kind: "supervisor-relaunching",
      supervisorPid: process.pid,
    });
    expect(calls.start).toBe(1);
    expect(waitCalls.count).toBe(0);
  });

  it("preserves the start failure when an unacknowledged strict relaunch finds a live supervisor", async () => {
    waitCalls.count = 0;
    const { controller, calls, noOpDecided } = fakeManagedRelauncher();
    incumbent.hostServing = false;

    const outcome = runRelauncher(controller, {
      forcedRecycle: false,
      shutdownMode: "require-cooperative",
      cooperativeExit: true,
    });
    await noOpDecided;
    await writeLiveServiceSupervisorRecord();

    await expect(outcome).rejects.toMatchObject({
      message: expect.stringContaining(ACK_TIMEOUT_MESSAGE),
    });
    expect(calls.relaunch).toBe(1);
    expect(waitCalls.count).toBe(0);
  });

  it("keeps a failed Windows /Run when its live successor never acknowledges, then releases the attempt lock", async () => {
    try {
      incumbent.hostServing = false;
      let taskState = "3";
      const { controller, calls } = recordingWindowsRelaunchController(
        () => taskState,
        async () => {
          taskState = "4";
          await writeLiveServiceSupervisorRecord();
        },
      );
      setWindowsStartEvidenceDepsForTests(noSpawnEvidenceDeps());
      const options = {
        ...CONTENDER_OPTIONS,
        reason: "windows-live-successor-without-ack-test",
      };
      const stopped: RestartStop = {
        forcedRecycle: false,
        shutdownMode: "require-cooperative",
        cooperativeExit: true,
      };
      const { promise: waitStarted, resolve: signalWaitStarted } =
        Promise.withResolvers<void>();
      const { promise: ackWait, reject: rejectAckWait } = Promise.withResolvers<
        number | void
      >();
      adoptionWaitObserver.onWaitStarted = signalWaitStarted;
      adoptionWaitObserver.waitForSpawn = async () => ackWait;
      const attempt = withUpdateContender(
        {
          hostHomeDir: hostHomeDir(ENVIRONMENT),
          reason: options.reason,
          waitMs: 0,
          pollIntervalMs: options.pollIntervalMs,
          admission: options.admission,
        },
        (capability) =>
          relaunchHostAfterRestartWithAttempt(
            capability,
            options,
            "maintenance",
            controller,
            LABEL,
            stopped,
          ),
      ).catch((cause: unknown) => cause);

      await waitStarted;
      const contending = await withUpdateContender(
        {
          hostHomeDir: hostHomeDir(ENVIRONMENT),
          reason: "windows-live-successor-lock-check",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "recovery-maintenance",
        },
        async () => "unexpectedly acquired",
      );

      rejectAckWait(new SpawnAcknowledgementTimeoutError());
      const failure: unknown = await attempt;
      expect(contending.kind).toBe("held-in-process");
      expect(failure).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining(
          "accepted the request but no host spawn evidence appeared",
        ),
      });
      const failureMessage = failure instanceof Error ? failure.message : "";
      expect(failureMessage).not.toContain(ACK_TIMEOUT_MESSAGE);
      expect(
        calls
          .filter((call) => call.command === "schtasks")
          .map((call) => call.args[0]),
      ).toEqual(["/Run", "/Query"]);
      expect(
        await readHostStartAdoptionNonce(ENVIRONMENT, LABEL.id),
      ).toBeNull();

      const reacquired = await withUpdateContender(
        {
          hostHomeDir: hostHomeDir(ENVIRONMENT),
          reason: "windows-live-successor-lock-release-check",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "recovery-maintenance",
        },
        async () => "attempt lock reacquired",
      );
      expect(reacquired).toEqual({
        kind: "ran",
        result: "attempt lock reacquired",
      });
      expect(
        calls.some(
          (call) => call.command === "schtasks" && call.args[0] === "/End",
        ),
      ).toBe(false);
    } finally {
      adoptionWaitObserver.waitForSpawn = null;
      vi.useRealTimers();
    }
  });

  it("keeps the Windows /Run failure when the exact successor grant acknowledges during the lease wait", async () => {
    try {
      incumbent.hostServing = false;
      let taskState = "3";
      const { controller, calls } = recordingWindowsRelaunchController(
        () => taskState,
        async () => {
          taskState = "4";
        },
      );
      setWindowsStartEvidenceDepsForTests(noSpawnEvidenceDeps());
      const options = {
        ...CONTENDER_OPTIONS,
        reason: "windows-late-successor-ack-test",
      };
      const stopped: RestartStop = {
        forcedRecycle: false,
        shutdownMode: "require-cooperative",
        cooperativeExit: true,
      };
      const { promise: waitStarted, resolve: signalWaitStarted } =
        Promise.withResolvers<void>();
      const { promise: leaseDecision, resolve: decideLease } =
        Promise.withResolvers<"acknowledged" | "timed-out">();
      let acknowledged = false;
      adoptionWaitObserver.onWaitStarted = signalWaitStarted;
      adoptionWaitObserver.waitForSpawn = async (waitForSpawn) => {
        const decision = await leaseDecision;
        if (decision === "timed-out")
          throw new SpawnAcknowledgementTimeoutError();
        return waitForSpawn();
      };
      const attempt = withUpdateContender(
        {
          hostHomeDir: hostHomeDir(ENVIRONMENT),
          reason: options.reason,
          waitMs: 0,
          pollIntervalMs: options.pollIntervalMs,
          admission: options.admission,
        },
        (capability) =>
          relaunchHostAfterRestartWithAttempt(
            capability,
            options,
            "maintenance",
            controller,
            LABEL,
            stopped,
          ),
      ).catch((cause: unknown) => cause);

      await waitStarted;
      const contending = await withUpdateContender(
        {
          hostHomeDir: hostHomeDir(ENVIRONMENT),
          reason: "windows-late-successor-ack-lock-check",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "recovery-maintenance",
        },
        async () => "unexpectedly acquired",
      );

      try {
        const nonce = await readHostStartAdoptionNonce(ENVIRONMENT, LABEL.id);
        if (nonce === null)
          throw new Error("the Windows spawn edge published no grant");
        const lifecycle = await admitSupervisorLifecycle(
          {
            environment: ENVIRONMENT,
            serviceLaunch: { serviceLabel: LABEL.id, adoptionNonce: nonce },
          },
          gateDeps(),
        );
        if (
          lifecycle.kind !== "run" ||
          lifecycle.consumed === null ||
          lifecycle.consumed.kind !== "grant"
        ) {
          throw new Error(
            "the successor did not claim the exact Windows grant",
          );
        }
        await expect(lifecycle.consumed.grant.acknowledgeSpawn()).resolves.toBe(
          true,
        );
        acknowledged = true;
      } finally {
        decideLease(acknowledged ? "acknowledged" : "timed-out");
        await attempt;
      }
      const failure: unknown = await attempt;
      expect(contending.kind).toBe("held-in-process");
      expect(failure).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: expect.stringContaining(
          "accepted the request but no host spawn evidence appeared",
        ),
      });
      expect(
        calls
          .filter((call) => call.command === "schtasks")
          .map((call) => call.args[0]),
      ).toEqual(["/Run", "/Query"]);
      expect(
        await readHostStartAdoptionNonce(ENVIRONMENT, LABEL.id),
      ).toBeNull();

      const reacquired = await withUpdateContender(
        {
          hostHomeDir: hostHomeDir(ENVIRONMENT),
          reason: "windows-late-successor-ack-lock-release-check",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "recovery-maintenance",
        },
        async () => "attempt lock reacquired",
      );
      expect(reacquired).toEqual({
        kind: "ran",
        result: "attempt lock reacquired",
      });
      expect(
        calls.some(
          (call) => call.command === "schtasks" && call.args[0] === "/End",
        ),
      ).toBe(false);
    } finally {
      adoptionWaitObserver.waitForSpawn = null;
      vi.useRealTimers();
    }
  });

  it("(e5 cap) downloading: a live supervisor that never leaves exhausts the wait cap and the original ack-timeout stands", async () => {
    await writeAttemptRecord({});
    const { controller, calls, service, noOpDecided } = fakeManagedRelauncher();
    incumbent.hostServing = false;

    const outcome = runRelauncher(controller, STOPPED);
    await noOpDecided;
    service.active = false;
    await writeLiveServiceSupervisorRecord();

    await expect(outcome).rejects.toMatchObject({
      message: expect.stringContaining(ACK_TIMEOUT_MESSAGE),
    });
    expect(calls.relaunch).toBe(1);
  });

  // Schedule both changes after the ack timeout. The wait checks the host
  // before the supervisor so an answer wins over simultaneous departure.
  it("(e6) downloading: the host answers as the supervisor leaves - no second start", async () => {
    await writeAttemptRecord({});
    const { controller, calls, service, noOpDecided } = fakeManagedController();
    incumbent.hostServing = false;

    const outcome = runStarter(controller);
    await noOpDecided;
    service.active = false;
    await writeLiveServiceSupervisorRecord();

    scheduleSupervisorRecordRemoval(ACK_WAIT_MS_FOR_TEST + 50, () => {
      incumbent.hostServing = true;
    });

    await expect(outcome).resolves.toEqual({ kind: "started" });
    expect(calls.start).toBe(1);
  });
});
