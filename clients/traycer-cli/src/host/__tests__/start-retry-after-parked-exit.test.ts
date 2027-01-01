import { join } from "node:path";
import { rmSync } from "node:fs";
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { withUpdateContender } from "@traycer-clients/shared/host-update";
import type {
  HostLifecyclePolicy,
  HostLifecycleMode,
} from "@traycer/protocol/config/host-lifecycle-policy";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { SupervisorRecord } from "@traycer/protocol/config/supervisor-record";

// A parking supervisor checks the adoption proof one last time before
// exiting. If a starter publishes after that check but before exit, the
// service manager can see an active unit and do nothing. The supervisor
// exits without acknowledging the proof and the starter times out.
//
// After an acknowledgement timeout, confirm registration before checking
// for an answering host or an admitted service supervisor relaunch. Either
// avoids a second start. Retry once with fresh proof only if neither is
// found, no service supervisor remains and the PID record is absent or the
// process is provably gone. A failed registration read keeps the timeout.
//
// HOME is redirected to a private temp dir before anything reads it (in
// addition to `vitest.setup.ts`'s file-wide isolation) - the real
// `consumeHostStartAdoption`/`readHostStartAdoptionNonce` and the real outer
// update-attempt lock all resolve paths off `os.homedir()` at module load.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = mkdtempSync(
      join(actual.tmpdir(), "traycer-start-retry-after-parked-exit-test-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

// Shrink the production 76 s acknowledgement budget at its shared source.
// waitForSpawn bypasses the CLI wrapper. Fake timers can stall real lock
// and supervisor polling, and advancing them races the deadline.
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

// Linux and Windows status can reflect stale PID metadata. Simulate an
// answering incumbent independently of the reported status.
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

import {
  admitSupervisorLifecycle,
  type SupervisorLifecycleGateDeps,
} from "../lifecycle-admission";
import {
  consumeHostStartAdoption,
  readHostStartAdoptionNonce,
} from "../host-start-adoption";
import {
  relaunchHostAfterRestartWithAttempt,
  startHostServiceWithAttempt,
} from "../update-mutation";
import {
  recordWindowsRestartTimeout,
  atServiceSpawnEdge,
} from "../../service/spawn-edge";
import { HOST_START_ADOPTION_ACK_WAIT_MS } from "../../service/spawn-edge-bounds";
import {
  bootstrapLogPath,
  hostHomeDir,
  hostPidMetadataPath,
} from "../../store/paths";
import { readProcessStartIdentity } from "../../store/process-identity";
import {
  writeSupervisorRecords,
  type SupervisorRunState,
} from "../lifecycle-files";
import { readHostPidMetadataEvidence } from "../pid-metadata";
import { CLI_ERROR_CODES } from "../../runner/errors";
import { WindowsStartEvidenceTimeout } from "../../service/windows-start-evidence";
import type { ServiceLabel, RestartStop } from "../../service";
import type { LifecycleRecordRead } from "../lifecycle-files";

beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
  expect(HOST_START_ADOPTION_ACK_WAIT_MS).toBe(ACK_WAIT_MS_FOR_TEST);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

afterEach(async () => {
  incumbent.hostServing = false;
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

/** Linked mode uses the real proof consumer. Absent presence skips probing. */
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

/** Runs the supervisor gate to completion with no adoption nonce of its own
 * (a routine service-manager relaunch, not an explicit nonce-bearing start) -
 * the shape that races an explicit starter's proof. */
async function runParkingSupervisor() {
  return admitSupervisorLifecycle(
    {
      environment: ENVIRONMENT,
      serviceLaunch: { serviceLabel: LABEL.id, adoptionNonce: null },
    },
    gateDeps(),
  );
}

const CONTENDER_OPTIONS = {
  environment: ENVIRONMENT,
  reason: "start-retry-after-parked-exit-test",
  waitMs: 0,
  pollIntervalMs: 10,
  admission: "service-maintenance" as const,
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
  readonly calls: {
    start: number;
    status: number;
    relaunchRegistration: number;
  };
  readonly service: { active: boolean };
  /** Count grants consumed by the fake supervisor before it acknowledges. */
  readonly grants: { count: number };
  /**
   * Wait for the manager’s no-op before marking the service inactive.
   * Publishing the proof does asynchronous file I/O before the active
   * check. Flipping early would launch a supervisor instead.
   */
  readonly noOpDecided: Promise<void>;
}

/**
 * Publish the real proof at the spawn edge. An active service ignores
 * the start. A stopped one runs the real gate in a fake supervisor.
 */
function fakeManagedController(): FakeControllerHandle {
  const calls = { start: 0, status: 0, relaunchRegistration: 0 };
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
      relaunchRegistration: async () => {
        calls.relaunchRegistration += 1;
        return { kind: "registered" as const };
      },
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

/** The exact Windows verify-loop refusal (`service/platforms/windows.ts`'s
 * `runTaskAndVerifyStart`): `/Run` under `IgnoreNew` is suppressed against
 * the still-parking supervisor's active service, so no spawn evidence ever
 * appears inside its 15s poll, and it throws this instead of returning. */
function windowsSpawnEvidenceTimeout() {
  return new WindowsStartEvidenceTimeout("ai.traycer.host", "267009", 15_000);
}

/**
 * On Windows the active service can report SERVICE_CONTROL_FAILED
 * after registration commits. The lease waits for acknowledgement, then
 * rethrows the original error. A timeout marks that error so the starter
 * can recognize a lost launch.
 */
function fakeWindowsNoOpThrowsController(): FakeControllerHandle {
  const calls = { start: 0, status: 0, relaunchRegistration: 0 };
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
      relaunchRegistration: async () => {
        calls.relaunchRegistration += 1;
        return { kind: "registered" as const };
      },
      start: async () => {
        calls.start += 1;
        await atServiceSpawnEdge();
        if (service.active) {
          resolveNoOpDecided();
          throw windowsSpawnEvidenceTimeout();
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

/**
 * A Windows verification failure can follow a genuine acknowledgement.
 * Surface the original error without retrying a successful launch.
 */
function fakeWindowsAcknowledgedButReportedLostController(): FakeControllerHandle {
  const calls = { start: 0, status: 0, relaunchRegistration: 0 };
  const service = { active: false };
  const grants = { count: 0 };
  const noOpDecided = Promise.resolve();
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
      relaunchRegistration: async () => {
        calls.relaunchRegistration += 1;
        return { kind: "registered" as const };
      },
      start: async () => {
        calls.start += 1;
        await atServiceSpawnEdge();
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
        throw windowsSpawnEvidenceTimeout();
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
  admission: SupervisorRunState["admission"],
  identity: ProcessStartIdentity | null,
): SupervisorRunState {
  return {
    v: 1,
    supervisorPid: pid,
    supervisorStartIdentity: identity,
    admission,
    origin: null,
    adopted: false,
    lastPresence: null,
    updatedAt: new Date().toISOString(),
  };
}

/** Model another supervisor beating the retry using this process’s identity. */
async function writeLiveServiceSupervisorRecord(): Promise<void> {
  const identity = readProcessStartIdentity(process.pid);
  await writeSupervisorRecords(ENVIRONMENT, {
    record: sampleSupervisorRecord(process.pid),
    runState: sampleRunState(process.pid, "granted", identity),
  });
}

/** A live process in pid.json rules out positive evidence of a stop. */
async function writeLivePidMetadata(): Promise<void> {
  const home = hostHomeDir(ENVIRONMENT);
  await mkdir(home, { recursive: true });
  await writeFile(
    hostPidMetadataPath(ENVIRONMENT),
    JSON.stringify({
      pid: process.pid,
      hostId: "test-host",
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:54998/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: readProcessStartIdentity(process.pid),
      processStartIdentityRead: "present",
      layer0: null,
      layer0Slot: null,
    }),
    "utf8",
  );
}

/** An unreadable PID record cannot establish that the process is gone. */
async function writeCorruptPidMetadata(): Promise<void> {
  const home = hostHomeDir(ENVIRONMENT);
  await mkdir(home, { recursive: true });
  await writeFile(hostPidMetadataPath(ENVIRONMENT), "{not json", "utf8");
}

describe("a starter's proof published after the gate's late-consume window", () => {
  it("the parking gate finds no proof and parks (sanity: the race window is real)", async () => {
    const result = await runParkingSupervisor();
    expect(result).toEqual({ kind: "park", mode: "linked" });
  });

  it("an unacknowledged start whose service is positively stopped is retried once with a fresh proof, and the relaunched supervisor adopts it", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, grants, noOpDecided } =
      fakeManagedController();
    incumbent.hostServing = false;

    const starterOutcome = runStarter(controller);
    // Wait for the manager's own "already active" no-op decision before the
    // parked supervisor exits - otherwise `service.active` could flip to
    // `false` before `start()` ever reads it, which would take the "launch"
    // branch instead of racing it.
    await noOpDecided;
    service.active = false;

    await expect(starterOutcome).resolves.toEqual({ kind: "started" });
    expect(calls.start).toBe(2);
    expect(calls.relaunchRegistration).toBeGreaterThanOrEqual(1);
    expect(grants.count).toBe(1);
    // With registration confirmed and no incumbent or service supervisor,
    // an absent PID record permits a retry.
    expect((await readHostPidMetadataEvidence(ENVIRONMENT)).kind).toBe(
      "absent",
    );
  });

  it("control (a): a failing relaunch-registration probe must not cause a retry, and must not replace the ack-timeout error", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, noOpDecided } = fakeManagedController();
    controller.relaunchRegistration = async () => {
      throw new Error("registration probe failed");
    };

    const starterOutcome = runStarter(controller);
    await noOpDecided;
    service.active = false;

    await expect(starterOutcome).rejects.toMatchObject({
      message: expect.stringContaining(
        "host-start supervisor did not acknowledge its spawn",
      ),
    });
    expect(calls.start).toBe(1);
  });

  // Once registration is confirmed, an answering host satisfies the start
  // even if the acknowledgement timed out.
  it("control (b): the service already running, and positively serving, by the timeout means no second start", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, noOpDecided } = fakeManagedController();
    controller.status = async () => ({
      state: "running" as const,
      version: "1.0.0",
      listenUrl: null,
      pid: null,
    });
    incumbent.hostServing = true;

    const starterOutcome = runStarter(controller);
    await noOpDecided;
    service.active = false;

    await expect(starterOutcome).resolves.toEqual({ kind: "started" });
    expect(calls.start).toBe(1);
  });

  // A live PID without an answering host proves neither that the host is
  // serving nor that it is safe to retry.
  it("control (d): a stale 'running' status, with no host positively serving and no live supervisor, keeps the timeout", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, noOpDecided } = fakeManagedController();
    controller.status = async () => ({
      state: "running" as const,
      version: "1.0.0",
      listenUrl: null,
      pid: null,
    });
    incumbent.hostServing = false;
    await writeLivePidMetadata();

    const starterOutcome = runStarter(controller);
    await noOpDecided;
    service.active = false;

    await expect(starterOutcome).rejects.toMatchObject({
      message: expect.stringContaining(
        "host-start supervisor did not acknowledge its spawn",
      ),
    });
    expect(calls.start).toBe(1);
  });

  // Desktop-owned macOS services report externally-managed regardless of
  // liveness. Use registration and direct liveness evidence for the retry.
  it("control (e): macOS Desktop-owned (externally-managed) is retried exactly like a stopped service", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, grants, noOpDecided } =
      fakeManagedController();
    controller.status = async () => ({
      state: "externally-managed" as const,
      version: "1.0.0",
      listenUrl: null,
      pid: null,
    });
    incumbent.hostServing = false;

    const starterOutcome = runStarter(controller);
    await noOpDecided;
    service.active = false;

    await expect(starterOutcome).resolves.toEqual({ kind: "started" });
    expect(calls.start).toBe(2);
    expect(grants.count).toBe(1);
  });

  it("control (f): an unreadable pid record keeps the timeout", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, noOpDecided } = fakeManagedController();
    controller.status = async () => ({
      state: "stopped" as const,
      version: "1.0.0",
      listenUrl: null,
      pid: null,
    });
    incumbent.hostServing = false;
    await writeCorruptPidMetadata();

    const starterOutcome = runStarter(controller);
    await noOpDecided;
    service.active = false;

    await expect(starterOutcome).rejects.toMatchObject({
      message: expect.stringContaining(
        "host-start supervisor did not acknowledge its spawn",
      ),
    });
    expect(calls.start).toBe(1);
  });

  it("control (c): stopped, but a live service supervisor is now on record - no second start, reports supervisor-relaunching", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, noOpDecided } = fakeManagedController();
    controller.status = async () => ({
      state: "stopped" as const,
      version: "1.0.0",
      listenUrl: null,
      pid: null,
    });

    const starterOutcome = runStarter(controller);
    await noOpDecided;
    service.active = false;
    await writeLiveServiceSupervisorRecord();

    await expect(starterOutcome).resolves.toEqual({
      kind: "supervisor-relaunching",
      supervisorPid: process.pid,
    });
    expect(calls.start).toBe(1);
  });

  it("(g) a Windows-shaped lost start (verify timed out, registration committed, no acknowledgement) is retried once with a fresh proof", async () => {
    await runParkingSupervisor();
    const { controller, calls, grants, service, noOpDecided } =
      fakeWindowsNoOpThrowsController();
    incumbent.hostServing = false;

    const starterOutcome = runStarter(controller);
    await noOpDecided;
    service.active = false;

    await expect(starterOutcome).resolves.toEqual({ kind: "started" });
    expect(calls.start).toBe(2);
    expect(grants.count).toBe(1);
  });

  it("a Windows start outside the restart scope preserves a committed failure despite an acknowledgement", async () => {
    await runParkingSupervisor();
    const { controller, calls } =
      fakeWindowsAcknowledgedButReportedLostController();
    incumbent.hostServing = false;

    const starterOutcome = runStarter(controller);

    await expect(starterOutcome).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      details: expect.objectContaining({ registrationCommitted: true }),
    });
    expect(calls.start).toBe(1);
  });
});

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
  readonly calls: {
    relaunch: number;
    status: number;
    relaunchRegistration: number;
  };
  readonly service: { active: boolean };
  readonly grants: { count: number };
  readonly noOpDecided: Promise<void>;
}

/** The relaunch leg's OS-manager-eye view, same shape as
 * `fakeManagedController` - no-op while active, launches (consumes and
 * acknowledges a fresh proof) once genuinely stopped. */
function fakeManagedRelauncher(): FakeRelauncherHandle {
  const calls = { relaunch: 0, status: 0, relaunchRegistration: 0 };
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
      relaunchRegistration: async () => {
        calls.relaunchRegistration += 1;
        return { kind: "registered" as const };
      },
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

const STOPPED: RestartStop = { forcedRecycle: false };

async function runRelauncher(
  controller: Parameters<typeof relaunchHostAfterRestartWithAttempt>[3],
  stopped: RestartStop,
) {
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

describe("the restart/update relaunch leg", () => {
  it.each([
    ["poll", "starting", true],
    ["poll", "failed-to-spawn", true],
    ["poll", "recovered", true],
    ["poll", "retry restart", true],
    ["poll", "retry update", true],
    ["deadline", "failed-to-spawn", false],
    ["query", "failed-to-spawn", false],
    ["deadline", "starting", false],
    ["query", "starting", false],
    ["query", "older host PID", false],
    ["query", "reused PID", false],
    ["query", "another supervisor", false],
    ["query", "old log becomes readable", false],
    ["query", "starting after exit", false],
    ["query", "old PID becomes readable", false],
    ["query", "old PID changes mtime", false],
    ["query", "recovered", true],
    ["query", "update", true],
    ["query", "plain start", false],
    ["query", "recovery", false],
  ] as const)(
    "checks Windows start results at %s with %s",
    async (when, phase, started) => {
      const windows = await import("../../service/platforms/windows");
      const { spawn } = await import("node:child_process");
      const { writeBootstrapMarker } = await import("../bootstrap-log");
      const { captureSpawnEvidenceBaseline, createSpawnEvidenceReader } =
        await import("../spawn-evidence");
      const cli = { command: "C:\\Traycer\\traycer.exe", args: [] };
      const sid = "S-1-5-21-100-200-300-1001";
      const xml = windows.buildScheduledTaskXml(
        { label: LABEL, cli, windowsBootRunLevel: null },
        sid,
        true,
      );
      windows.setWindowsTaskUserSidReaderForTests(() => sid);
      windows.setWindowsTaskHiddenProbeForTests(async () => false);
      windows.setWindowsDefinitionDepsForTests({
        queryTaskXml: async () => ({ kind: "xml", xml }),
        resolveCli: async () => cli,
        predictCli: async () => cli,
      });
      let now = Date.now();
      const retry = phase === "retry restart" || phase === "retry update";
      const grants = new Set<string>();
      const clock = vi.spyOn(Date, "now");
      if (!retry) clock.mockImplementation(() => now);
      let elapsed = 0;
      let demands = 0;
      let queries = 0;
      const fields = {
        attemptId: "old-supervisor",
        supervisorPid: process.pid,
        bundle: "unavailable",
        shell: undefined,
        args: undefined,
        exitCode: undefined,
        signal: undefined,
        error: undefined,
        exitMeaning: undefined,
        report: undefined,
        stderrTail: undefined,
      };
      const pidPath = hostPidMetadataPath(ENVIRONMENT);
      const logPath = bootstrapLogPath(ENVIRONMENT);
      // Hide pre-existing files until the diagnostic query, preserving their
      // contents and timestamps across the period when they are unreadable.
      if (phase === "old log becomes readable") {
        await writeBootstrapMarker(ENVIRONMENT, "starting", fields);
        await writeBootstrapMarker(ENVIRONMENT, "exited", fields);
        await rename(logPath, logPath + ".hidden");
      }
      if (
        phase === "old PID becomes readable" ||
        phase === "old PID changes mtime"
      ) {
        await writeLivePidMetadata();
        await rename(pidPath, pidPath + ".hidden");
      }
      const publish = async () => {
        const nonce = await readHostStartAdoptionNonce(ENVIRONMENT, LABEL.id);
        const consumed = await consumeHostStartAdoption(
          ENVIRONMENT,
          LABEL.id,
          nonce,
        );
        if (consumed.kind !== "grant") throw new Error("expected a grant");
        if (nonce !== null) grants.add(nonce);
        if (phase === "recovered") {
          await writeBootstrapMarker(ENVIRONMENT, "failed-to-spawn", {
            ...fields,
            attemptId: "earlier",
          });
        }
        if (phase !== "old log becomes readable")
          await writeBootstrapMarker(ENVIRONMENT, "starting", fields);
        if (retry) {
          if (demands === 1) {
            await consumed.grant.abandon();
            await writeBootstrapMarker(ENVIRONMENT, "failed-to-spawn", {
              ...fields,
              error: "spawn EBUSY",
            });
          } else {
            expect(
              await consumed.grant.acknowledgeSpawnWithPid(process.pid),
            ).toBe(true);
          }
          return;
        }
        const confirmed =
          phase === "recovered" ||
          phase === "update" ||
          phase === "recovery" ||
          phase === "plain start";
        // The old supervisor wrote its own PID even when spawn returned no child PID.
        if (phase === "failed-to-spawn" || phase === "starting") {
          const child = spawn(join(osHome.current, "missing-executable"), [], {
            stdio: "ignore",
          });
          const failure = new Promise<NodeJS.ErrnoException>((resolve) =>
            child.once("error", resolve),
          );
          expect(child.pid).toBeUndefined();
          expect((await failure).code).toBe("ENOENT");
        }
        await writeFile(
          join(hostHomeDir(ENVIRONMENT), `.host-start-adoption.${nonce}.ack`),
          JSON.stringify({
            version: 2,
            nonce,
            childPid: process.pid,
            hostSpawned: confirmed ? true : undefined,
          }),
        );
        await consumed.grant.abandon();
        if (phase === "older host PID" || phase === "reused PID") {
          await writeLivePidMetadata();
          if (phase === "reused PID") {
            const old = JSON.parse(await readFile(pidPath, "utf8"));
            await writeFile(
              pidPath,
              JSON.stringify({ ...old, processStartIdentity: "linux:1" }),
            );
          }
        } else if (phase === "another supervisor") {
          const other = { ...fields, supervisorPid: process.pid + 1 };
          await writeBootstrapMarker(ENVIRONMENT, "starting", other);
          await writeBootstrapMarker(ENVIRONMENT, "exited", other);
        } else if (phase === "starting after exit") {
          await writeBootstrapMarker(ENVIRONMENT, "exited", fields);
          await writeBootstrapMarker(ENVIRONMENT, "starting", fields);
        } else if (phase === "old log becomes readable") {
          await rename(logPath + ".hidden", logPath);
        } else if (
          phase === "old PID becomes readable" ||
          phase === "old PID changes mtime"
        ) {
          await rename(pidPath + ".hidden", pidPath);
          if (phase === "old PID changes mtime") {
            const bumped = new Date((await stat(pidPath)).mtimeMs + 1000);
            await utimes(pidPath, bumped, bumped);
          }
        } else if (phase === "failed-to-spawn")
          await writeBootstrapMarker(ENVIRONMENT, phase, fields);
      };
      windows.setWindowsStartEvidenceDepsForTests({
        captureBaseline: async (environment) => {
          const baseline = await captureSpawnEvidenceBaseline(environment);
          if (phase !== "old PID changes mtime") return baseline;
          // stat succeeded but reading the PID failed at the baseline.
          return {
            ...baseline,
            pidMetadata: {
              ...baseline.pidMetadata,
              exists: true,
              mtimeMs: (await stat(pidPath + ".hidden")).mtimeMs,
            },
          };
        },
        createEvidenceReader: createSpawnEvidenceReader,
        verifyTimeoutMs: 15_000,
        verifyPollMs: 250,
        sleep: async (ms) => {
          elapsed += ms;
          now += ms;
          if (when === "deadline" && elapsed === 15_000) {
            now -= 100;
            await publish();
            now += 100;
          }
        },
      });
      const controller = windows.createWindowsController(
        async (_command, args) => {
          if (args[0] === "/Run") {
            demands++;
            if (when === "poll") await publish();
          }
          if (args.includes("/V")) {
            queries++;
            if (when === "query") await publish();
          }
          return { stdout: "3", stderr: "", exitCode: 0 };
        },
        { now: () => now * 1000 },
      );
      try {
        const stopped: RestartStop =
          phase === "retry update" || phase === "update"
            ? {
                ...STOPPED,
                shutdownMode: "require-cooperative",
                cooperativeExit: true,
                windowsRestartBaseline:
                  await captureSpawnEvidenceBaseline(ENVIRONMENT),
              }
            : STOPPED;
        const acknowledged = vi.fn();
        const result =
          phase === "plain start" || phase === "recovery"
            ? withUpdateContender(
                { ...CONTENDER_OPTIONS, hostHomeDir: hostHomeDir(ENVIRONMENT) },
                (capability) =>
                  startHostServiceWithAttempt(
                    capability,
                    CONTENDER_OPTIONS,
                    "maintenance",
                    controller,
                    LABEL,
                    phase === "recovery" ? acknowledged : undefined,
                  ),
              )
            : runRelauncher(controller, stopped);
        if (started) await expect(result).resolves.toEqual({ kind: "started" });
        else {
          await expect(result).rejects.toMatchObject({
            code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
            grant: "acknowledged",
            message: expect.stringContaining("no host spawn evidence"),
          });
        }
        if (phase === "recovery")
          expect(acknowledged).toHaveBeenCalledWith(process.pid);
        expect(demands).toBe(retry ? 2 : 1);
        expect(grants.size).toBe(demands);
        expect(queries).toBe(when === "poll" ? 0 : 1);
      } finally {
        clock.mockRestore();
        windows.setWindowsStartEvidenceDepsForTests(null);
        windows.setWindowsDefinitionDepsForTests(null);
        windows.setWindowsTaskHiddenProbeForTests(null);
        windows.setWindowsTaskUserSidReaderForTests(null);
      }
    },
  );

  it.each([
    ["win32", "failed spawn"],
    ["win32", "spawn then exit"],
    ["win32", "legacy supervisor"],
    ["darwin", "failed spawn"],
    ["linux", "failed spawn"],
  ])(
    "checks child launch evidence on %s after the restart poll expires (%s)",
    async (platform, scenario) => {
      const { spawn } = await import("node:child_process");
      const { defaultRunHostStartDeps } =
        await import("../../commands/host-start");
      const { controller, calls } = fakeManagedRelauncher();
      const timeout = windowsSpawnEvidenceTimeout();
      const launch = controller.relaunchAfterRestart;
      controller.relaunchAfterRestart = async (label, stop) => {
        await launch(label, stop);
        recordWindowsRestartTimeout(timeout);
        const nonce = await readHostStartAdoptionNonce(ENVIRONMENT, LABEL.id);
        const consumed = await consumeHostStartAdoption(
          ENVIRONMENT,
          LABEL.id,
          nonce,
        );
        if (consumed.kind !== "grant") throw new Error("expected a grant");
        if (scenario === "legacy supervisor") {
          // The old wire acknowledgement carries only the supervisor PID.
          await writeFile(
            join(hostHomeDir(ENVIRONMENT), `.host-start-adoption.${nonce}.ack`),
            JSON.stringify({ version: 2, nonce, childPid: process.pid }),
          );
          await consumed.grant.abandon();
        } else {
          const ending = Promise.withResolvers<string | number | null>();
          const failed = scenario === "failed spawn";
          const original = process.platform;
          await defaultRunHostStartDeps
            .admitHostStartSpawn(
              {
                environment: ENVIRONMENT,
                cwd: null,
                serviceLabel: LABEL.id,
                adoptionNonce: nonce,
              },
              async () => {
                const child = failed
                  ? spawn(osHome.current + "/does-not-exist", [], {
                      stdio: "ignore",
                    })
                  : spawn(process.execPath, ["-e", "process.exit(3)"], {
                      stdio: "ignore",
                    });
                child.once("error", (error: NodeJS.ErrnoException) =>
                  ending.resolve(error.code ?? null),
                );
                child.once("exit", (code) => ending.resolve(code));
                // Use native spawn, then exercise the specified supervisor policy.
                Object.defineProperty(process, "platform", { value: platform });
                return child;
              },
              () => undefined,
              {
                attemptId: "test-restart",
                isRelaunch: false,
                consumed,
                onGranted: () => undefined,
                stopRequested: async () => null,
              },
            )
            .finally(() =>
              Object.defineProperty(process, "platform", { value: original }),
            );
          expect(await ending.promise).toBe(failed ? "ENOENT" : 3);
        }
        throw timeout;
      };
      // Do not let a second demand mask the result of the first.
      controller.relaunchRegistration = async () => ({ kind: "none" });
      const result = runRelauncher(controller, STOPPED);
      if (scenario === "spawn then exit") {
        await expect(result).resolves.toEqual({ kind: "started" });
      } else {
        await expect(result).rejects.toBe(timeout);
        expect(timeout.grant).toBe("acknowledged");
      }
      expect(calls.relaunch).toBe(1);
    },
  );

  it.each(["win32", "darwin", "linux"])(
    "handles an indeterminate supervisor identity on %s before retry",
    async (platform) => {
      const original = process.platform;
      const { controller, calls } = fakeManagedRelauncher();
      const launch = controller.relaunchAfterRestart;
      controller.relaunchAfterRestart = async (label, stop) => {
        await launch(label, stop);
        await writeSupervisorRecords(ENVIRONMENT, {
          record: sampleSupervisorRecord(process.pid),
          runState: sampleRunState(process.pid, "granted", null),
        });
        if (platform === "win32") {
          const timeout = windowsSpawnEvidenceTimeout();
          recordWindowsRestartTimeout(timeout);
          throw timeout;
        }
      };
      controller.relaunchRegistration = async () => {
        Object.defineProperty(process, "platform", { value: platform });
        return { kind: "registered" };
      };
      try {
        const result = runRelauncher(controller, STOPPED);
        await expect(result).rejects.toThrow();
        expect(calls.relaunch).toBe(2);
      } finally {
        Object.defineProperty(process, "platform", { value: original });
      }
    },
  );

  it.each(["unknown", "stopped"])(
    "keeps the final Windows failure after a %s observation",
    async (state) => {
      await runParkingSupervisor();
      incumbent.hostServing = false;
      const { controller, calls } = fakeManagedRelauncher();
      if (state === "unknown")
        controller.relaunchRegistration = async () => ({ kind: "none" });
      const launch = controller.relaunchAfterRestart;
      controller.relaunchAfterRestart = async (label, stop) => {
        await launch(label, stop);
        const timeout = windowsSpawnEvidenceTimeout();
        recordWindowsRestartTimeout(timeout);
        throw timeout;
      };
      const failure = await runRelauncher(controller, STOPPED).catch(
        (error: unknown) => error,
      );
      if (!(failure instanceof WindowsStartEvidenceTimeout))
        throw new Error("expected a Windows timeout");
      expect(calls.relaunch).toBe(state === "unknown" ? 1 : 2);
      expect(failure.sentryTags()).toMatchObject({
        windows_start_grant: "timed-out",
        windows_start_retry: state === "unknown" ? "withheld" : "retried",
        windows_start_readiness: state === "unknown" ? "unknown" : "unchecked",
      });
    },
  );

  it("(r1) an unacknowledged relaunch whose service is positively stopped is relaunched once more with a fresh proof", async () => {
    await runParkingSupervisor();
    const { controller, calls, grants, service, noOpDecided } =
      fakeManagedRelauncher();
    incumbent.hostServing = false;

    const relaunchOutcome = runRelauncher(controller, STOPPED);
    await noOpDecided;
    service.active = false;

    await expect(relaunchOutcome).resolves.toEqual({ kind: "started" });
    expect(calls.relaunch).toBe(2);
    expect(grants.count).toBe(1);
  });

  it("control (r2): a failing relaunch-registration probe keeps the ack-timeout rejection", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, noOpDecided } = fakeManagedRelauncher();
    controller.relaunchRegistration = async () => {
      throw new Error("registration probe failed");
    };

    const relaunchOutcome = runRelauncher(controller, STOPPED);
    await noOpDecided;
    service.active = false;

    await expect(relaunchOutcome).rejects.toMatchObject({
      message: expect.stringContaining(
        "host-start supervisor did not acknowledge its spawn",
      ),
    });
    expect(calls.relaunch).toBe(1);
  });

  it("control (r3): the host positively serving means no second relaunch", async () => {
    await runParkingSupervisor();
    const { controller, calls, service, noOpDecided } = fakeManagedRelauncher();
    controller.status = async () => ({
      state: "running" as const,
      version: "1.0.0",
      listenUrl: null,
      pid: null,
    });
    incumbent.hostServing = true;

    const relaunchOutcome = runRelauncher(controller, STOPPED);
    await noOpDecided;
    service.active = false;

    await expect(relaunchOutcome).resolves.toEqual({ kind: "started" });
    expect(calls.relaunch).toBe(1);
  });
});
