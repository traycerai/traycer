import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sandboxHome } from "../../__tests__/sandbox-home";

// Host lifecycle modes, desktop half: the controller's stop request, the
// automatic-intent suspension (`quiesce` / `holdAutomaticIntents`), the lane
// barrier (`deferMutationsUntil`), and where `--lifecycle-origin desktop`
// lands. Same mocking boundary as `host-controller.test.ts`: the CLI wrapper,
// the macOS login-item bindings and readiness polling are mocked; host state,
// paths and the desktop cli-lock are real against a temp `$HOME`.
//
// Every claim below is asserted over the SPAWNER's call list (the mocked
// `streamBundledTraycerCliJson` / `runBundledTraycerCliJson` /
// `spawnDetachedBundledTraycerCliJson`), never over an outcome alone: an
// outcome can read "deferred" for the wrong reason, a spawn count cannot.

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => join(process.env.HOME ?? "/tmp", "userData")),
    isPackaged: false,
    getAppPath: vi.fn(() => "/tmp"),
    getVersion: vi.fn(() => "9.9.9"),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../cli/traycer-cli", () => ({
  runBundledTraycerCliJson: vi.fn(async () => ({})),
  streamBundledTraycerCliJson: vi.fn(async () => ({ data: {} })),
  spawnDetachedBundledTraycerCliJson: vi.fn(async () => ({
    pid: 4242,
    stdoutPath: "/tmp/stop.ndjson",
    stderrPath: "/tmp/stop.log",
    completion: Promise.resolve({}),
  })),
  TraycerCliError: class extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock("../../cli/cli-discovery", () => ({
  resolveBundledCliPath: vi.fn(async () => null),
  readCliManifest: vi.fn(async () => null),
  // No version metadata, as in a local build: no supervisor predates it.
  BUNDLED_CLI_LOCAL_VERSION: "0.0.0-local",
  readBundledCliVersion: vi.fn(async () => "0.0.0-local"),
}));

vi.mock("../../app/host-login-item", () => ({
  hostManagesHostLoginItem: vi.fn(async () => false),
  registerHostLoginItem: vi.fn(async () => "enabled"),
  unregisterHostLoginItemGuarded: vi.fn(async () => true),
  retireCompetingCliRegistrationAtLaunchGuarded: vi.fn(
    async () => "not-applicable",
  ),
  hasUnappliedPendingLoginItemRevision: vi.fn(async () => false),
  readHostStartLoginItemStatus: vi.fn(() => "enabled"),
  readHostLoginItemStatus: vi.fn(() => "enabled"),
  readParkedRegistrationTakeover: vi.fn(async () => ({
    kind: "no-takeover",
    reason: "primary-manageable",
  })),
}));

vi.mock("../host-readiness", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../host-readiness")>();
  return {
    ...actual,
    waitForHostReady: vi.fn(async () => ({
      ready: true,
      version: "1.0.0",
      pid: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      reason: "ready",
    })),
  };
});

vi.mock("@traycer-clients/shared/host-client/host-activity-probe", () => ({
  probeHostActivityBusy: vi.fn(async () => false),
}));

vi.mock("../../app/update-preferences", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../app/update-preferences")>();
  return {
    ...actual,
    prereleaseUpdatesEnabled: vi.fn(() => false),
  };
});

import log from "electron-log";
import {
  runBundledTraycerCliJson,
  spawnDetachedBundledTraycerCliJson,
  streamBundledTraycerCliJson,
  TraycerCliError,
} from "../../cli/traycer-cli";
import { prereleaseUpdatesEnabled } from "../../app/update-preferences";
import {
  hasUnappliedPendingLoginItemRevision,
  hostManagesHostLoginItem,
  readHostStartLoginItemStatus,
  readHostLoginItemStatus,
  readParkedRegistrationTakeover,
  registerHostLoginItem,
  unregisterHostLoginItemGuarded,
} from "../../app/host-login-item";
import { resolveBundledCliPath } from "../../cli/cli-discovery";
import { waitForHostReady } from "../host-readiness";
import { probeHostActivityBusy } from "@traycer-clients/shared/host-client/host-activity-probe";
import {
  DESKTOP_LOCK_POLL_INTERVAL_MS,
  DESKTOP_LOCK_WAIT_MS,
  HostController,
  type HostControllerHostLifecycle,
} from "../host-controller";
import {
  AUTOMATIC_INTENTS_HELD_MESSAGE,
  AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
  type LocalHostMutationIntent,
  type MutationOutcome,
  type StopHostMode,
  type StopHostOutcome,
  type StopHostRequest,
  type StopHostSpawn,
} from "../host-controller-types";
import { getHostFsLayout } from "../host-paths";
import { DEV_DESKTOP_SLOT_ENV } from "../dev-desktop-slot";
import {
  __resetHostRemovalStateForTest,
  isHostRemovedByUser,
} from "../host-removal-state";
import { withDesktopLifecycleOrigin } from "../lifecycle-origin-args";
import {
  formatDarwinProcessStartIdentity,
  type ProcessStartIdentity,
} from "@traycer/protocol/host/lifecycle/process-start-identity";
import { HostLifecyclePolicyStore } from "../host-lifecycle-policy";
import { HostLifecycleService } from "../host-lifecycle-transitions";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  updateAttemptRecordPath,
  type HostUpdateAttemptRecord,
} from "@traycer-clients/shared/host-update";
import { readHostInstallRecordAtPath } from "@traycer/protocol/config/installation";
import { NO_SUPERVISOR_RUN } from "./fixtures/no-supervisor-run";

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
const ORIGINAL_DEV_DESKTOP_SLOT = process.env[DEV_DESKTOP_SLOT_ENV];
const ORIGINAL_PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");
const TEARDOWN_INSTALL_VERSION = "1.7.0";
let workHome: string;

beforeEach(() => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-host-controller-lifecycle-"));
  sandboxHome(workHome);
  delete process.env[DEV_DESKTOP_SLOT_ENV];
  mkdirSync(join(workHome, ".traycer", "cli"), { recursive: true });
  __resetHostRemovalStateForTest();
  vi.mocked(hostManagesHostLoginItem).mockResolvedValue(false);
  vi.mocked(prereleaseUpdatesEnabled).mockReturnValue(false);
  vi.mocked(runBundledTraycerCliJson).mockResolvedValue({});
  vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });
  vi.mocked(spawnDetachedBundledTraycerCliJson).mockResolvedValue({
    pid: 4242,
    stdoutPath: "/tmp/stop.ndjson",
    stderrPath: "/tmp/stop.log",
    completion: Promise.resolve({}),
  });
  vi.mocked(waitForHostReady).mockResolvedValue({
    ready: true,
    version: "1.0.0",
    pid: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    reason: "ready",
  });
  vi.mocked(hasUnappliedPendingLoginItemRevision).mockResolvedValue(false);
  vi.mocked(readHostLoginItemStatus).mockReturnValue("enabled");
  vi.mocked(readHostStartLoginItemStatus).mockReturnValue("enabled");
  vi.mocked(readParkedRegistrationTakeover).mockResolvedValue({
    kind: "no-takeover",
    reason: "primary-manageable",
  });
  vi.mocked(registerHostLoginItem).mockResolvedValue("enabled");
  vi.mocked(unregisterHostLoginItemGuarded).mockResolvedValue(true);
  vi.mocked(probeHostActivityBusy).mockResolvedValue(false);
  vi.mocked(resolveBundledCliPath).mockResolvedValue(null);
});

afterEach(() => {
  if (ORIGINAL_PLATFORM !== undefined) {
    Object.defineProperty(process, "platform", ORIGINAL_PLATFORM);
  }
  if (ORIGINAL_HOME === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = ORIGINAL_HOME;
  }
  if (ORIGINAL_USERPROFILE === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = ORIGINAL_USERPROFILE;
  }
  if (ORIGINAL_DEV_DESKTOP_SLOT === undefined) {
    delete process.env[DEV_DESKTOP_SLOT_ENV];
  } else {
    process.env[DEV_DESKTOP_SLOT_ENV] = ORIGINAL_DEV_DESKTOP_SLOT;
  }
  rmSync(workHome, { recursive: true, force: true });
  vi.clearAllMocks();
});

function usePackagedMacHost(): void {
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.mocked(hostManagesHostLoginItem).mockResolvedValue(true);
  vi.mocked(waitForHostReady).mockResolvedValue({
    ready: true,
    version: TEARDOWN_INSTALL_VERSION,
    pid: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    reason: "ready",
  });
}

async function seedTeardownAttempt(
  kind:
    | "active-applying"
    | "matching-activation-park"
    | "mismatched-activation-park",
): Promise<string> {
  writeInstallRecord(TEARDOWN_INSTALL_VERSION);
  const layout = getHostFsLayout("production");
  const install = await readHostInstallRecordAtPath(layout.installRecordFile);
  if (install === null) throw new Error("fixture install record is missing");
  const generation = encodeInstallGeneration(install);
  const parked = kind !== "active-applying";
  const matchingPark = kind === "matching-activation-park";
  const attempt: HostUpdateAttemptRecord = {
    schemaVersion: 2,
    attemptId: "desktop-teardown-attempt",
    generation: 3,
    sequence: 7,
    trigger: "manual",
    targetVersion: parked ? install.version : "1.8.0",
    phase: parked ? "waiting-to-activate" : "applying",
    execution: parked ? "parked" : "active",
    continuation: parked ? "activate" : "resume-apply",
    progress: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    error: null,
    claim: {
      installedVersion: install.version,
      installGeneration: matchingPark
        ? generation
        : parked
          ? "different-install-generation"
          : generation,
      stageFingerprint: parked ? null : "stage-1.8.0",
      allowDowngrade: false,
      acceptStoreFormatLoss: false,
    },
  };
  const bytes = `${JSON.stringify(attempt)}\n`;
  mkdirSync(layout.rootDir, { recursive: true });
  writeFileSync(updateAttemptRecordPath(layout.rootDir), bytes);
  return bytes;
}

function teardownAttemptBytes(): string {
  const rootDir = getHostFsLayout("production").rootDir;
  return readFileSync(updateAttemptRecordPath(rootDir), "utf8");
}

// ---- harness ---------------------------------------------------------------

function fakeHostLifecycle(): HostControllerHostLifecycle {
  return {
    notifyRespawning: vi.fn(),
    ensureWatcherInstalled: vi.fn(),
    reloadSnapshotFromDisk: vi.fn(async () => ({
      hostId: "host-1",
      websocketUrl: "ws://127.0.0.1:55555/rpc",
      version: "1.0.0",
      pid: process.pid,
      systemHostName: "test-host",
      displayName: "Test Host",
      availability: "available",
    })),
  };
}

function newController(
  reachabilityProbe: (websocketUrl: string) => Promise<boolean>,
): HostController {
  return new HostController({
    environment: "production",
    hostLifecycle: fakeHostLifecycle(),
    reachabilityProbe,
    desktopLockWaitMs: DESKTOP_LOCK_WAIT_MS,
    desktopLockPollIntervalMs: DESKTOP_LOCK_POLL_INTERVAL_MS,
    supervisorRun: NO_SUPERVISOR_RUN,
  });
}

function newReachableController(): HostController {
  return newController(async () => true);
}

function writeInstallRecord(runtimeVersion: string | null): void {
  const layout = getHostFsLayout("production");
  mkdirSync(layout.installDir, { recursive: true });
  writeFileSync(
    layout.installRecordFile,
    JSON.stringify({
      installId: "install-1",
      version: "1.7.0",
      runtimeVersion,
      installedAt: "2026-01-01T00:00:00.000Z",
      archiveSha256: "a".repeat(64),
      platform: process.platform,
      arch: process.arch,
      source: { kind: "registry", value: "1.7.0" },
      signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
      signatureKeyId: "test-key",
      sizeBytes: 1,
      executablePath: join(layout.installDir, "traycer-host"),
    }),
  );
}

function writeStagedRecord(): void {
  const layout = getHostFsLayout("production");
  mkdirSync(layout.stagedDir, { recursive: true });
  writeFileSync(
    layout.stagedRecordFile,
    JSON.stringify({
      stageId: "stage-1.8.0",
      version: "1.8.0",
      runtimeVersion: "1.8.0",
    }),
  );
}

function removeStagedRecord(): void {
  rmSync(getHostFsLayout("production").stagedRecordFile, { force: true });
}

function writePidMetadata(): void {
  const layout = getHostFsLayout("production");
  mkdirSync(layout.rootDir, { recursive: true });
  writeFileSync(
    layout.pidMetadataFile,
    JSON.stringify({
      hostId: "host-1",
      websocketUrl: "ws://127.0.0.1:55555/rpc",
      version: "1.7.0",
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }),
  );
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (err: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
}

/** Every args list the streaming spawner received. */
function streamCalls(): readonly (readonly string[])[] {
  return vi
    .mocked(streamBundledTraycerCliJson)
    .mock.calls.map(([opts]) => [...opts.args]);
}

/** Every args list the plain-run spawner received. */
function runCalls(): readonly (readonly string[])[] {
  return vi
    .mocked(runBundledTraycerCliJson)
    .mock.calls.map(([args]) => [...args]);
}

function detachedCalls(): number {
  return vi.mocked(spawnDetachedBundledTraycerCliJson).mock.calls.length;
}

function totalSpawns(): number {
  return streamCalls().length + runCalls().length + detachedCalls();
}

function streamCallsWith(word: string): number {
  return streamCalls().filter((args) => args.includes(word)).length;
}

const BACKGROUND: LocalHostMutationIntent = { kind: "background" };

function userRepair(): LocalHostMutationIntent {
  return {
    kind: "user-repair",
    targetHostId: "host-1",
    guard: async () => ({ kind: "proceed" }),
  };
}

function stopRequest(
  mode: StopHostMode,
  spawn: StopHostSpawn,
  withdrawal: AbortSignal | null,
): StopHostRequest {
  return { mode, spawn, withdrawal };
}

function converge(controller: HostController, intent: LocalHostMutationIntent) {
  return controller.convergeReady(false, intent, "keep-installed");
}

const ENSURE_NOOP = {
  data: {
    running: true,
    runtimeVersion: "1.7.0",
    version: "1.7.0",
    action: "noop",
  },
};

// ---- stopHost --------------------------------------------------------------

describe("stopHost outcome mapping", () => {
  it("resolves stopped with the CLI's own `forced` when its result carries one", async () => {
    const controller = newReachableController();
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { forced: true },
    });
    await expect(
      controller.stopHost(stopRequest("if-idle", "attached", null)),
    ).resolves.toEqual({ kind: "stopped", forced: true });
    expect(streamCallsWith("stop")).toBe(1);

    // The CLI's answer wins over the request in the other direction as well.
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { forced: false },
    });
    await expect(
      controller.stopHost(stopRequest("force", "attached", null)),
    ).resolves.toEqual({ kind: "stopped", forced: false });
  });

  it("falls back to the requested mode for `forced` when the result carries none", async () => {
    const controller = newReachableController();
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({ data: {} });
    await expect(
      controller.stopHost(stopRequest("force", "attached", null)),
    ).resolves.toEqual({ kind: "stopped", forced: true });
    await expect(
      controller.stopHost(stopRequest("if-idle", "attached", null)),
    ).resolves.toEqual({ kind: "stopped", forced: false });
  });

  const errorCases: readonly {
    readonly code: string;
    readonly kind: "host-busy" | "lock-busy" | "update-active" | "failed";
  }[] = [
    { code: "E_HOST_BUSY", kind: "host-busy" },
    { code: "E_CLI_LOCK_BUSY", kind: "lock-busy" },
    { code: "E_HOST_UPDATE_ATTEMPT_ACTIVE", kind: "update-active" },
    { code: "E_SOMETHING_ELSE", kind: "failed" },
  ];
  for (const { code, kind } of errorCases) {
    it(`maps a ${code} CLI error to ${kind}`, async () => {
      const controller = newReachableController();
      vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
        new TraycerCliError(code, "cli said no"),
      );
      const outcome = await controller.stopHost(
        stopRequest("if-idle", "attached", null),
      );
      expect(outcome.kind).toBe(kind);
      // The CLI really was asked; the mapping is not a short-circuit.
      expect(streamCallsWith("stop")).toBe(1);
    });
  }

  it("maps a non-CLI error to failed", async () => {
    const controller = newReachableController();
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new Error("spawn exploded"),
    );
    const outcome = await controller.stopHost(
      stopRequest("force", "attached", null),
    );
    expect(outcome.kind).toBe("failed");
  });

  // The running host is a terminal's
  // `traycer host start`, not the service's - the service stop reached
  // nothing and the host still runs. This is NOT a failure of this app or
  // the CLI (never `failed`, and never `stopped`): it gets its own outcome
  // and a single INFO log, distinct from the WARN `classifyStopHostError`
  // logs for an unrecognised code.
  it("maps E_HOST_NOT_SERVICE_RUN to not-service-run, with one INFO log naming the reason and code, and no WARN", async () => {
    const controller = newReachableController();
    vi.mocked(streamBundledTraycerCliJson).mockRejectedValue(
      new TraycerCliError(
        "E_HOST_NOT_SERVICE_RUN",
        "host stop: the running host was started in a terminal (supervisor pid 4242) and is not run by the service; stop it there with Ctrl-C, or pass --force",
      ),
    );
    const outcome = await controller.stopHost(
      stopRequest("if-idle", "attached", null),
    );
    expect(outcome.kind).toBe("not-service-run");
    // The CLI really was asked; the mapping is not a short-circuit.
    expect(streamCallsWith("stop")).toBe(1);
    expect(log.info).toHaveBeenCalledWith(
      "[host-controller] host stop refused",
      {
        mode: "if-idle",
        reason: "not-service-run",
        code: "E_HOST_NOT_SERVICE_RUN",
      },
    );
    expect(
      vi
        .mocked(log.info)
        .mock.calls.filter(
          ([message]) => message === "[host-controller] host stop refused",
        ),
    ).toHaveLength(1);
    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe("stopHost withdrawal", () => {
  it("resolves withdrawn with zero spawns when the signal is already aborted", async () => {
    const controller = newReachableController();
    const abort = new AbortController();
    abort.abort();
    await expect(
      controller.stopHost(stopRequest("if-idle", "attached", abort.signal)),
    ).resolves.toEqual({ kind: "withdrawn" });
    await expect(
      controller.stopHost(stopRequest("force", "detached", abort.signal)),
    ).resolves.toEqual({ kind: "withdrawn" });
    expect(totalSpawns()).toBe(0);
  });

  it("positive control: a signal that is not aborted spawns the stop", async () => {
    const controller = newReachableController();
    const abort = new AbortController();
    await expect(
      controller.stopHost(stopRequest("if-idle", "attached", abort.signal)),
    ).resolves.toEqual({ kind: "stopped", forced: false });
    expect(streamCallsWith("stop")).toBe(1);
  });

  async function stopQueuedBehindSlowInstall(
    abortWhileQueued: boolean,
  ): Promise<{
    readonly outcome: StopHostOutcome;
  }> {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    const installGate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("install")) return installGate.promise;
      return { data: {} };
    });
    const install = controller.installVersion("1.8.0", true);
    await vi.waitFor(() => {
      expect(streamCallsWith("install")).toBe(1);
    });

    const abort = new AbortController();
    const stop = controller.stopHost(
      stopRequest("if-idle", "attached", abort.signal),
    );
    await settle();
    // Queued, not spawned: the lane is still held by the install.
    expect(streamCallsWith("stop")).toBe(0);

    if (abortWhileQueued) abort.abort();
    installGate.resolve({
      data: { version: "1.8.0", installGeneration: null },
    });
    await install;
    return { outcome: await stop };
  }

  it("aborted while queued behind a slow mutation: withdrawn, and no stop is ever spawned", async () => {
    const { outcome } = await stopQueuedBehindSlowInstall(true);
    expect(outcome).toEqual({ kind: "withdrawn" });
    expect(streamCallsWith("stop")).toBe(0);
    expect(detachedCalls()).toBe(0);
  });

  it("positive control: the same queued stop, not aborted, spawns once the lane frees", async () => {
    const { outcome } = await stopQueuedBehindSlowInstall(false);
    expect(outcome.kind).toBe("stopped");
    expect(streamCallsWith("stop")).toBe(1);
  });
});

describe("stopHost spawn form", () => {
  it("attached: streams exactly `host stop --if-idle --lifecycle-origin desktop`", async () => {
    const controller = newReachableController();
    await controller.stopHost(stopRequest("if-idle", "attached", null));
    expect(streamCalls().filter((args) => args.includes("stop"))).toEqual([
      ["host", "stop", "--if-idle", "--lifecycle-origin", "desktop"],
    ]);
    expect(detachedCalls()).toBe(0);
  });

  it("attached force: streams exactly `host stop --force --lifecycle-origin desktop`", async () => {
    const controller = newReachableController();
    await controller.stopHost(stopRequest("force", "attached", null));
    expect(streamCalls().filter((args) => args.includes("stop"))).toEqual([
      ["host", "stop", "--force", "--lifecycle-origin", "desktop"],
    ]);
    expect(detachedCalls()).toBe(0);
  });

  it("detached: spawns through the detached spawner into <host root>/desktop-cli, never the stream spawner", async () => {
    const controller = newReachableController();
    const outcome = await controller.stopHost(
      stopRequest("if-idle", "detached", null),
    );
    expect(outcome).toEqual({ kind: "stopped", forced: false });

    expect(detachedCalls()).toBe(1);
    expect(spawnDetachedBundledTraycerCliJson).toHaveBeenCalledWith({
      args: ["host", "stop", "--if-idle", "--lifecycle-origin", "desktop"],
      outputDir: join(getHostFsLayout("production").rootDir, "desktop-cli"),
      outputStem: "stop",
    });
    expect(streamCallsWith("stop")).toBe(0);
    expect(runCalls().filter((args) => args.includes("stop"))).toEqual([]);
  });

  it("detached force carries --force, and a rejected completion maps like an attached failure", async () => {
    const controller = newReachableController();
    vi.mocked(spawnDetachedBundledTraycerCliJson).mockImplementation(
      async () => ({
        pid: 4242,
        stdoutPath: "/tmp/stop.ndjson",
        stderrPath: "/tmp/stop.log",
        completion: Promise.reject(new TraycerCliError("E_HOST_BUSY", "busy")),
      }),
    );
    const outcome = await controller.stopHost(
      stopRequest("force", "detached", null),
    );
    expect(outcome.kind).toBe("host-busy");
    expect(spawnDetachedBundledTraycerCliJson).toHaveBeenCalledWith(
      expect.objectContaining({
        args: ["host", "stop", "--force", "--lifecycle-origin", "desktop"],
      }),
    );
    expect(streamCallsWith("stop")).toBe(0);
  });
});

// `stopHost` is never coalesced - every request carries its own mode
// (and withdrawal), so a force must not join an if-idle that is about to be
// refused, or vice versa. Prove it with the mechanism (two spawns, two
// distinct outcomes), not just an end state a coalesced pair could also
// produce by accident.
describe("stopHost is never coalesced", () => {
  it("a force stop submitted while an if-idle stop is still in flight is not coalesced into it", async () => {
    const controller = newReachableController();
    const idleGate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("--if-idle")) return idleGate.promise;
      return { data: { forced: true } };
    });

    const idleStop = controller.stopHost(
      stopRequest("if-idle", "attached", null),
    );
    await vi.waitFor(() => {
      expect(streamCallsWith("stop")).toBe(1);
    });

    // Submitted while the if-idle stop is still pending on the lane.
    const forceStop = controller.stopHost(
      stopRequest("force", "attached", null),
    );
    await settle();
    // Still only one spawn: the force stop queues behind the if-idle one on
    // the exclusive mutation lane - it must not be swallowed into it.
    expect(streamCallsWith("stop")).toBe(1);

    idleGate.resolve({ data: { forced: false } });

    const [idleOutcome, forceOutcome] = await Promise.all([
      idleStop,
      forceStop,
    ]);
    expect(idleOutcome).toEqual({ kind: "stopped", forced: false });
    expect(forceOutcome).toEqual({ kind: "stopped", forced: true });
    expect(streamCalls().filter((args) => args.includes("stop"))).toEqual([
      ["host", "stop", "--if-idle", "--lifecycle-origin", "desktop"],
      ["host", "stop", "--force", "--lifecycle-origin", "desktop"],
    ]);
  });
});

describe("spawnServiceDefinitionRefresh", () => {
  it('spawns detached with exactly `host service refresh` (never --lifecycle-origin: "refresh" is not a start-capable command) and resolves "spawned"', async () => {
    const controller = newReachableController();
    const outcome = await controller.spawnServiceDefinitionRefresh();
    expect(outcome).toBe("spawned");
    expect(detachedCalls()).toBe(1);
    expect(spawnDetachedBundledTraycerCliJson).toHaveBeenCalledWith({
      args: ["host", "service", "refresh"],
      outputDir: join(getHostFsLayout("production").rootDir, "desktop-cli"),
      outputStem: "refresh",
    });
  });

  it('a spawn that throws resolves "failed", never rejects', async () => {
    const controller = newReachableController();
    vi.mocked(spawnDetachedBundledTraycerCliJson).mockRejectedValueOnce(
      new Error("ENOENT"),
    );
    await expect(controller.spawnServiceDefinitionRefresh()).resolves.toBe(
      "failed",
    );
  });

  it("spawns without waiting for an in-flight detached stop still held by the lane", async () => {
    const controller = newReachableController();
    const stopCompletion = deferred<unknown>();
    vi.mocked(spawnDetachedBundledTraycerCliJson).mockImplementation(
      async (opts) => {
        if (opts.args.includes("stop")) {
          return {
            pid: 4242,
            stdoutPath: "/tmp/stop.ndjson",
            stderrPath: "/tmp/stop.log",
            completion: stopCompletion.promise,
          };
        }
        return {
          pid: 4343,
          stdoutPath: "/tmp/refresh.ndjson",
          stderrPath: "/tmp/refresh.log",
          completion: Promise.resolve({}),
        };
      },
    );
    // Detached stop occupies the mutation lane and never settles here.
    const stopOutcome = controller.stopHost(
      stopRequest("if-idle", "detached", null),
    );

    const refreshOutcome = await controller.spawnServiceDefinitionRefresh();

    expect(refreshOutcome).toBe("spawned");
    expect(
      vi
        .mocked(spawnDetachedBundledTraycerCliJson)
        .mock.calls.some(([opts]) => opts.args.includes("refresh")),
    ).toBe(true);

    stopCompletion.resolve({ kind: "stopped" });
    await stopOutcome;
  });
});

// ---- automatic-intent suspension ---------------------------------------------

describe("quiesce", () => {
  it("defers a background converge with zero spawns", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);
    controller.quiesce();
    expect(controller.automaticIntentsSuspended).toBe(true);

    const background = await converge(controller, BACKGROUND);
    expect(background.kind).toBe("deferred");
    expect(totalSpawns()).toBe(0);
  });

  // An explicit start after an in-session `none` brings the host back
  // unmanaged, so a user-repair converge must ALSO stay off the CLI while
  // quiesced (see the "explicit start-capable intents" describe below) - this positive control moved
  // onto a FRESH, unsuspended controller instead of the quiesced one above.
  it("positive control: a fresh, unsuspended controller's user-repair converge still spawns", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);
    await converge(controller, userRepair());
    expect(streamCallsWith("ensure")).toBe(1);
  });

  it("positive control: an unsuspended controller's background converge spawns ensure", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);
    expect(controller.automaticIntentsSuspended).toBe(false);
    await converge(controller, BACKGROUND);
    expect(streamCallsWith("ensure")).toBe(1);
  });

  it("suppresses recoverIfDown with zero spawns", async () => {
    // Reachability false and no pid.json: the host reads as down, which is
    // exactly the state recoverIfDown restarts from.
    const controller = newController(async () => false);
    writeInstallRecord("1.7.0");
    controller.quiesce();
    await expect(controller.recoverIfDown()).resolves.toEqual({
      kind: "suppressed",
    });
    expect(totalSpawns()).toBe(0);
  });

  it("positive control: recoverIfDown on an unsuspended controller restarts a down host", async () => {
    const controller = newController(async () => false);
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { activated: true },
    });
    await controller.recoverIfDown();
    expect(streamCallsWith("restart")).toBe(1);
  });

  it('defers applyStaged("launch") with zero spawns', async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    writeStagedRecord();
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        outcome: "applied",
        record: { version: "1.8.0" },
        runningActivated: true,
        installGeneration: null,
      },
    });
    controller.quiesce();

    const launch = await controller.applyStaged("launch", false);
    expect(launch.kind).toBe("deferred");
    expect(totalSpawns()).toBe(0);
  });

  // An explicit "Update now" is a start-capable intent too, so it must
  // ALSO stay off the CLI while quiesced (see the "explicit start-capable intents" describe below) -
  // this positive control moved onto a FRESH, unsuspended controller.
  it('positive control: a fresh, unsuspended controller applies applyStaged("manual")', async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    writeStagedRecord();
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: {
        outcome: "applied",
        record: { version: "1.8.0" },
        runningActivated: true,
        installGeneration: null,
      },
    });

    const manual = await controller.applyStaged("manual", false);
    expect(manual.kind).toBe("ok");
    expect(streamCallsWith("apply")).toBe(1);
  });

  it("defers the implicit activateInstalled(false, false) with zero spawns", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { activated: true },
    });
    controller.quiesce();

    const implicit = await controller.activateInstalled(false, false);
    expect(implicit.kind).toBe("deferred");
    expect(totalSpawns()).toBe(0);
  });

  // The explicit form (a person clicking Restart/Update) is a
  // start-capable intent too, so it must ALSO stay off the CLI while
  // quiesced (see the "explicit start-capable intents" describe below) - this positive control moved
  // onto a FRESH, unsuspended controller.
  it("positive control: a fresh, unsuspended controller's explicit activateInstalled(false, true) still spawns restart", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { activated: true },
    });
    await controller.activateInstalled(false, true);
    expect(streamCallsWith("restart")).toBe(1);
  });

  async function backgroundConvergeQueuedBehindInstall(
    quiesceWhileQueued: boolean,
  ): Promise<{ readonly kind: string }> {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    const installGate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("install")) return installGate.promise;
      return ENSURE_NOOP;
    });
    const install = controller.installVersion("1.8.0", true);
    await vi.waitFor(() => {
      expect(streamCallsWith("install")).toBe(1);
    });

    // Submitted BEFORE any suspension, so it passes the submission check and
    // waits its turn on the lane.
    const queued = converge(controller, BACKGROUND);
    await settle();
    expect(streamCallsWith("ensure")).toBe(0);

    if (quiesceWhileQueued) controller.quiesce();
    installGate.resolve({
      data: { version: "1.8.0", installGeneration: null },
    });
    await install;
    return queued;
  }

  it("re-checks at the lane head: a converge queued before quiesce is deferred and spawns no ensure", async () => {
    const outcome = await backgroundConvergeQueuedBehindInstall(true);
    expect(outcome.kind).toBe("deferred");
    expect(streamCallsWith("ensure")).toBe(0);
  });

  it("positive control: the same queued converge, never quiesced, spawns ensure", async () => {
    await backgroundConvergeQueuedBehindInstall(false);
    expect(streamCallsWith("ensure")).toBe(1);
  });
});

describe("holdAutomaticIntents", () => {
  it("suspends until released, then a background converge spawns again", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);

    expect(controller.automaticIntentsSuspended).toBe(false);
    const hold = controller.holdAutomaticIntents();
    expect(controller.automaticIntentsSuspended).toBe(true);

    const suspended = await converge(controller, BACKGROUND);
    expect(suspended.kind).toBe("deferred");
    expect(streamCallsWith("ensure")).toBe(0);

    hold.release();
    expect(controller.automaticIntentsSuspended).toBe(false);
    await converge(controller, BACKGROUND);
    expect(streamCallsWith("ensure")).toBe(1);
  });

  it("a double release is a no-op: it must not release a second, still-open hold", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);

    const first = controller.holdAutomaticIntents();
    const second = controller.holdAutomaticIntents();
    first.release();
    first.release();
    expect(controller.automaticIntentsSuspended).toBe(true);
    const stillSuspended = await converge(controller, BACKGROUND);
    expect(stillSuspended.kind).toBe("deferred");
    expect(streamCallsWith("ensure")).toBe(0);

    second.release();
    expect(controller.automaticIntentsSuspended).toBe(false);
    await converge(controller, BACKGROUND);
    expect(streamCallsWith("ensure")).toBe(1);
  });

  it("two holds need both released", async () => {
    const controller = newReachableController();
    const first = controller.holdAutomaticIntents();
    const second = controller.holdAutomaticIntents();
    second.release();
    expect(controller.automaticIntentsSuspended).toBe(true);
    first.release();
    expect(controller.automaticIntentsSuspended).toBe(false);
  });

  it("releasing every hold does not undo a quiesce", () => {
    const controller = newReachableController();
    const hold = controller.holdAutomaticIntents();
    controller.quiesce();
    hold.release();
    expect(controller.automaticIntentsSuspended).toBe(true);
  });
});

describe("suspended background converge names its cause", () => {
  async function deferredMessage(
    prepare: (controller: HostController) => void,
  ): Promise<string> {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);
    prepare(controller);
    const outcome = await converge(controller, BACKGROUND);
    expect(totalSpawns()).toBe(0);
    if (outcome.kind !== "deferred") {
      throw new Error(`expected deferred, got ${outcome.kind}`);
    }
    return outcome.message;
  }

  it("quiesce() → the QUIESCED message", async () => {
    const message = await deferredMessage((controller) => {
      controller.quiesce();
    });
    expect(message).toBe(AUTOMATIC_INTENTS_QUIESCED_MESSAGE);
  });

  it("a hold alone → the HELD message", async () => {
    const message = await deferredMessage((controller) => {
      controller.holdAutomaticIntents();
    });
    expect(message).toBe(AUTOMATIC_INTENTS_HELD_MESSAGE);
  });

  it("quiesce() while a hold is open → the QUIESCED message", async () => {
    const message = await deferredMessage((controller) => {
      controller.holdAutomaticIntents();
      controller.quiesce();
    });
    expect(message).toBe(AUTOMATIC_INTENTS_QUIESCED_MESSAGE);
  });

  it("the two messages are distinct (the boot ladder branches on them)", () => {
    expect(AUTOMATIC_INTENTS_QUIESCED_MESSAGE).not.toBe(
      AUTOMATIC_INTENTS_HELD_MESSAGE,
    );
  });
});

// ---- deferMutationsUntil -----------------------------------------------------

// The barrier itself is the invariant, not a race against a real
// timer - `enqueueMutation`'s job body cannot run until `mutationTail`
// settles, and `mutationTail` cannot settle until the barrier does, however
// long that takes. So the negative needs no wall-clock wait at all: draining
// a handful of microtask ticks proves as much as 30ms of real time did,
// without a chance of passing vacuously under load.
async function drainMicrotasks(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await Promise.resolve();
  }
}

describe("deferMutationsUntil", () => {
  it("holds a converge off the CLI until the barrier resolves", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);
    const barrier = deferred<void>();
    controller.deferMutationsUntil(barrier.promise);

    const pending = converge(controller, BACKGROUND);
    await drainMicrotasks();
    // Admission, not spawns: `mutationStatus` (and so `lifecycleAdmissionBlock`)
    // is set SYNCHRONOUSLY on the job's first line, before any fs I/O - see
    // `enqueueLaneJob`. That makes this deterministic in both directions: held,
    // there is no admission no matter how long we wait; ablated, the job is
    // admitted within a couple of microtasks, well before it could reach the
    // CLI's own fs reads. A spawn-count check alone cannot tell "still blocked"
    // from "unblocked but not there yet", which is why the earlier version of
    // this test passed vacuously under the deferMutationsUntil-no-op mutation.
    expect(controller.lifecycleAdmissionBlock).toBeNull();
    expect(totalSpawns()).toBe(0);

    barrier.resolve();
    await vi.waitFor(() => {
      expect(streamCallsWith("ensure")).toBe(1);
    });
    await pending;
  });

  it("a rejected barrier releases the lane too", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);
    const barrier = deferred<void>();
    // Consumed regardless of whether deferMutationsUntil is ablated, so the
    // reject below never surfaces as an unhandled rejection either way.
    barrier.promise.catch(() => undefined);
    controller.deferMutationsUntil(barrier.promise);

    const pending = converge(controller, BACKGROUND);
    await drainMicrotasks();
    expect(controller.lifecycleAdmissionBlock).toBeNull();
    expect(totalSpawns()).toBe(0);

    barrier.reject(new Error("presence record write failed"));
    await vi.waitFor(() => {
      expect(streamCallsWith("ensure")).toBe(1);
    });
    await pending;
  });

  it("positive control: without a barrier the same converge spawns immediately", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);
    await converge(controller, BACKGROUND);
    expect(streamCallsWith("ensure")).toBe(1);
  });
});

// ---- The launch presence lands before the first CLI spawn -----------

function fakeLifecycleRecordWatch(): {
  watchLifecycleRecords: () => Promise<void>;
  onLifecycleRecordsChanged: (listener: () => void) => () => void;
} {
  return {
    watchLifecycleRecords: () => Promise.resolve(),
    onLifecycleRecordsChanged: () => () => undefined,
  };
}

function requireIdentity(
  value: ProcessStartIdentity | null,
): ProcessStartIdentity {
  if (value === null) throw new Error("test fixture: identity was null");
  return value;
}

const OWN_START_IDENTITY = requireIdentity(
  formatDarwinProcessStartIdentity("Sun Jul 6 12:00:00 2026"),
);

describe("the launch presence lands before the first CLI spawn", () => {
  it("holds a converge submitted right after holdLaneOnLaunchPresence() until the presence write's identity read settles, and the presence is already on disk at the first spawn", async () => {
    const layout = getHostFsLayout("production");
    const identityGate = deferred<ProcessStartIdentity | null>();
    const store = new HostLifecyclePolicyStore({
      hostHomeDir: layout.rootDir,
      pidMetadataFile: layout.pidMetadataFile,
      ownPid: process.pid,
      readOwnStartIdentity: () => identityGate.promise,
      now: () => new Date("2026-09-24T10:00:00.000Z"),
    });
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    const presenceExistsAtFirstSpawn: boolean[] = [];
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      if (presenceExistsAtFirstSpawn.length === 0) {
        presenceExistsAtFirstSpawn.push((await store.readPresence()) !== null);
      }
      return ENSURE_NOOP;
    });
    const service = new HostLifecycleService({
      store,
      controller,
      records: fakeLifecycleRecordWatch(),
      localHostCapability: "managed",
      pollIntervalMs: 3_600_000,
    });

    const launchPresence = service.holdLaneOnLaunchPresence();
    const convergePromise = converge(controller, BACKGROUND);
    // Admission, not spawns - see the barrier-vs-race note above: `lifecycleAdmissionBlock`
    // is set synchronously on the job's first line, before any fs I/O, so a
    // drained microtask queue is enough to prove nothing was admitted while
    // the identity gate (which we control and never resolves on its own) is
    // still held.
    await drainMicrotasks();
    expect(controller.lifecycleAdmissionBlock).toBeNull();
    expect(totalSpawns()).toBe(0);

    identityGate.resolve(OWN_START_IDENTITY);
    await launchPresence;
    await convergePromise;

    expect(totalSpawns()).toBeGreaterThan(0);
    expect(presenceExistsAtFirstSpawn).toEqual([true]);
    service.dispose();
  });

  it("positive control: with localHostCapability 'none' nothing is held and no presence is ever written", async () => {
    const layout = getHostFsLayout("production");
    const identityGate = deferred<ProcessStartIdentity | null>();
    const store = new HostLifecyclePolicyStore({
      hostHomeDir: layout.rootDir,
      pidMetadataFile: layout.pidMetadataFile,
      ownPid: process.pid,
      readOwnStartIdentity: () => identityGate.promise,
      now: () => new Date("2026-09-24T10:00:00.000Z"),
    });
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue(ENSURE_NOOP);
    const service = new HostLifecycleService({
      store,
      controller,
      records: fakeLifecycleRecordWatch(),
      localHostCapability: "none",
      pollIntervalMs: 3_600_000,
    });

    const launchPresence = service.holdLaneOnLaunchPresence();
    await launchPresence;
    expect(await store.readPresence()).toBeNull();

    await converge(controller, BACKGROUND);
    expect(streamCallsWith("ensure")).toBe(1);
    service.dispose();
  });
});

// ---- --lifecycle-origin desktop ------------------------------------------------

// Written out here rather than imported: the production list is the thing under
// test, so the expectation must not be derived from it.
const START_CAPABLE_COMMANDS: readonly (readonly string[])[] = [
  ["host", "ensure"],
  ["host", "install"],
  ["host", "apply"],
  ["host", "service", "install"],
  ["host", "service", "start"],
  ["host", "restart"],
  ["host", "free-port-and-restart"],
  ["host", "stop"],
  // Starts nothing, but refuses Remove Traycer over a terminal's host.
  ["host", "uninstall"],
];

const NON_START_COMMANDS: readonly (readonly string[])[] = [
  ["host", "download", "1.8.0"],
  ["host", "download", "--automatic"],
  ["host", "service", "uninstall"],
  ["host", "service", "status"],
  ["host", "update-verify", "--attempt-id", "attempt-1"],
  ["host", "stamp-runtime", "--observed-pid", "1"],
  ["host", "purge-stage", "--expected-stage-fingerprint", "fp"],
  ["host", "available", "--json"],
  ["host", "doctor"],
  ["host", "status"],
  ["config", "shell", "set"],
];

function isStartCapable(args: readonly string[]): boolean {
  return START_CAPABLE_COMMANDS.some((command) =>
    command.every((word, index) => args[index] === word),
  );
}

function commandKey(args: readonly string[]): string {
  return args.slice(0, args[1] === "service" ? 3 : 2).join(" ");
}

function hasOrigin(args: readonly string[]): boolean {
  return args.includes("--lifecycle-origin");
}

describe("withDesktopLifecycleOrigin", () => {
  for (const command of START_CAPABLE_COMMANDS) {
    it(`appends the origin to \`${command.join(" ")}\``, () => {
      const args = [...command, "--if-idle"];
      expect(withDesktopLifecycleOrigin(args)).toEqual([
        ...args,
        "--lifecycle-origin",
        "desktop",
      ]);
    });
  }

  for (const args of NON_START_COMMANDS) {
    it(`leaves \`${args.join(" ")}\` untouched`, () => {
      expect(withDesktopLifecycleOrigin(args)).toBe(args);
    });
  }

  it("does not add a second origin to args that already carry one", () => {
    const args = ["host", "stop", "--lifecycle-origin", "desktop"];
    expect(withDesktopLifecycleOrigin(args)).toBe(args);
  });
});

type PackagedMacTeardownRoute = readonly [
  string,
  (controller: HostController) => Promise<MutationOutcome<unknown>>,
  boolean,
];

const PACKAGED_MAC_TEARDOWN_ROUTES: readonly PackagedMacTeardownRoute[] = [
  [
    "deregisterService",
    (controller: HostController) => controller.deregisterService(),
    false,
  ],
  [
    "uninstallHost(true)",
    (controller: HostController) => controller.uninstallHost(true),
    true,
  ],
  [
    "removeTraycer",
    (controller: HostController) => controller.removeTraycer(),
    true,
  ],
] as const;

describe.each(PACKAGED_MAC_TEARDOWN_ROUTES)(
  "packaged macOS %s with a durable update attempt",
  (routeName, runRoute, submitsFullUninstall) => {
    it("refuses an active apply before unregister or CLI uninstall and preserves its record", async () => {
      usePackagedMacHost();
      const expectedBytes = await seedTeardownAttempt("active-applying");
      const events: string[] = [];
      vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(async () => {
        events.push("unregister");
        return true;
      });
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          events.push(opts.args.join(" "));
          return {
            data: { removedInstallDir: true, serviceUninstalled: true },
          };
        },
      );

      const outcome = await runRoute(newReachableController());

      expect(outcome.kind).toBe("deferred");
      expect(events).toEqual([]);
      expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
      expect(teardownAttemptBytes()).toBe(expectedBytes);
      if (routeName === "removeTraycer") {
        expect(await isHostRemovedByUser()).toBe(false);
      }
    });

    it("advances only the matching activation park sequence and orders full uninstall after unregister", async () => {
      usePackagedMacHost();
      const previousBytes = await seedTeardownAttempt(
        "matching-activation-park",
      );
      const previous: unknown = JSON.parse(previousBytes);
      if (previous === null || typeof previous !== "object") {
        throw new Error("fixture update attempt is not a record");
      }
      const expected = { ...previous, sequence: 8 };
      const events: string[] = [];
      const attemptsAtUninstall: string[] = [];
      vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
        async (revalidate, confirmRegistrationAbsent) => {
          events.push("unregister");
          return confirmRegistrationAbsent && (await revalidate());
        },
      );
      vi.mocked(streamBundledTraycerCliJson).mockImplementation(
        async (opts) => {
          attemptsAtUninstall.push(teardownAttemptBytes());
          events.push(opts.args.join(" "));
          return {
            data: { removedInstallDir: true, serviceUninstalled: true },
          };
        },
      );

      const outcome = await runRoute(newReachableController());

      expect(outcome.kind).toBe("ok");
      expect(events).toEqual(
        submitsFullUninstall
          ? ["unregister", "host uninstall --all --lifecycle-origin desktop"]
          : ["unregister"],
      );
      expect(unregisterHostLoginItemGuarded).toHaveBeenCalledTimes(1);
      expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(
        submitsFullUninstall ? 1 : 0,
      );
      if (submitsFullUninstall) {
        expect(
          attemptsAtUninstall.map((bytes): unknown => JSON.parse(bytes)),
        ).toEqual([expected]);
      } else {
        expect(JSON.parse(teardownAttemptBytes())).toEqual(expected);
      }
      if (routeName === "removeTraycer") {
        expect(await isHostRemovedByUser()).toBe(true);
      }
    });
  },
);

describe("packaged macOS registration over a durable update attempt", () => {
  it("completes the Disable → explicit Register pair over a matching activation park", async () => {
    usePackagedMacHost();
    const previousBytes = await seedTeardownAttempt("matching-activation-park");
    const previous: unknown = JSON.parse(previousBytes);
    if (previous === null || typeof previous !== "object") {
      throw new Error("fixture update attempt is not a record");
    }
    const events: string[] = [];
    vi.mocked(unregisterHostLoginItemGuarded).mockImplementation(
      async (revalidate, confirmRegistrationAbsent) => {
        events.push("unregister");
        return confirmRegistrationAbsent && (await revalidate());
      },
    );
    vi.mocked(registerHostLoginItem).mockImplementation(async () => {
      events.push("register");
      return "enabled";
    });

    const controller = newReachableController();
    const disabled = await controller.deregisterService();
    const enabled = await controller.registerService(BACKGROUND);

    expect(disabled.kind).toBe("ok");
    expect(enabled, JSON.stringify(enabled)).toMatchObject({ kind: "ok" });
    expect(events).toEqual(["unregister", "register"]);
    expect(waitForHostReady).toHaveBeenCalled();
    expect(JSON.parse(teardownAttemptBytes())).toEqual({
      ...previous,
      sequence: 8,
    });
  });

  it.each(["active-applying", "mismatched-activation-park"] as const)(
    "refuses Register over a %s record before any actuator",
    async (attemptKind) => {
      usePackagedMacHost();
      const expectedBytes = await seedTeardownAttempt(attemptKind);
      const controller = newReachableController();

      const outcome = await controller.registerService(BACKGROUND);

      expect(outcome.kind).toBe("deferred");
      expect(registerHostLoginItem).not.toHaveBeenCalled();
      expect(unregisterHostLoginItemGuarded).not.toHaveBeenCalled();
      expect(streamBundledTraycerCliJson).not.toHaveBeenCalled();
      expect(waitForHostReady).not.toHaveBeenCalled();
      expect(teardownAttemptBytes()).toBe(expectedBytes);
    },
  );

  it("uses the private register-over-park flag only on the explicit CLI takeover fallback", async () => {
    usePackagedMacHost();
    const expectedBytes = await seedTeardownAttempt("matching-activation-park");
    vi.mocked(registerHostLoginItem).mockResolvedValue("not-found");
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async () => {
      expect(teardownAttemptBytes()).toBe(expectedBytes);
      return { data: {} };
    });

    const outcome = await newReachableController().registerService(BACKGROUND);

    expect(outcome, JSON.stringify(outcome)).toMatchObject({ kind: "ok" });
    expect(streamBundledTraycerCliJson).toHaveBeenCalledTimes(1);
    expect(streamCalls()).toEqual([
      [
        "host",
        "service",
        "install",
        "--takeover",
        "--desktop-register-over-park",
        "--lifecycle-origin",
        "desktop",
      ],
    ]);
    expect(waitForHostReady).toHaveBeenCalled();
    expect(teardownAttemptBytes()).toBe(expectedBytes);
  });
});

describe("--lifecycle-origin desktop over the controller's real spawns", () => {
  it("is on exactly the start-capable commands the controller spawns, and on no other", async () => {
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      const args = opts.args;
      if (args.includes("ensure")) return ENSURE_NOOP;
      if (args.includes("apply")) {
        return {
          data: {
            outcome: "applied",
            record: { version: "1.8.0" },
            runningActivated: true,
            installGeneration: null,
          },
        };
      }
      if (args.includes("install") && args.includes("--release")) {
        return { data: { version: "1.8.0", installGeneration: null } };
      }
      if (args.includes("free-port-and-restart")) {
        return {
          data: {
            installGeneration: "free-port-command-generation",
            runtimeVersion: null,
            runtimeWasNull: true,
          },
        };
      }
      if (args.includes("uninstall") && !args.includes("service")) {
        return { data: { removedInstallDir: true, serviceUninstalled: true } };
      }
      return { data: { activated: true } };
    });
    vi.mocked(runBundledTraycerCliJson).mockImplementation(async (args) => {
      if (args.includes("stamp-runtime")) return { outcome: "stamped" };
      return {};
    });

    const controller = newReachableController();

    writeInstallRecord("1.7.0");
    await converge(controller, BACKGROUND);
    await controller.installVersion("1.8.0", false);
    await controller.installVersion("1.8.0", true);
    await controller.registerService(BACKGROUND);
    await controller.respawn(BACKGROUND, "force");
    await controller.deregisterService();
    await controller.uninstallHost(false);
    await controller.uninstallHost(true);
    await controller.stopHost(stopRequest("if-idle", "attached", null));
    await controller.stopHost(stopRequest("force", "attached", null));
    await controller.stopHost(stopRequest("if-idle", "detached", null));

    writeStagedRecord();
    await controller.applyStaged("manual", false);
    removeStagedRecord();

    // Last: a null-runtime install with a live pid.json is the shape that also
    // drives `host stamp-runtime` through the plain-run spawner.
    const downController = newController(async () => false);
    writeInstallRecord(null);
    writePidMetadata();
    await downController.freePortAndRestart(null, null, BACKGROUND);

    const spawned: (readonly string[])[] = [
      ...streamCalls(),
      ...runCalls(),
      ...vi
        .mocked(spawnDetachedBundledTraycerCliJson)
        .mock.calls.map(([opts]) => [...opts.args]),
    ];
    expect(spawned.length).toBeGreaterThan(0);

    for (const args of spawned) {
      if (isStartCapable(args)) {
        // Exactly once, and as the trailing pair.
        expect(args.filter((arg) => arg === "--lifecycle-origin")).toHaveLength(
          1,
        );
        expect(args.slice(-2)).toEqual(["--lifecycle-origin", "desktop"]);
      } else {
        expect(hasOrigin(args)).toBe(false);
      }
    }

    // The census is only as good as what it reached: every start-capable
    // command the controller can spawn must actually have been observed
    // carrying the flag (the eighth, `host service start`, is a CLI-side
    // command the controller does not spawn; the table above pins it), and
    // the non-start commands it can reach must have been observed without it.
    const observed = new Set(spawned.map(commandKey));
    for (const key of [
      "host ensure",
      "host install",
      "host apply",
      "host service install",
      "host restart",
      "host free-port-and-restart",
      "host stop",
      "host uninstall",
    ]) {
      expect(observed.has(key)).toBe(true);
      const carriers = spawned.filter((args) => commandKey(args) === key);
      expect(carriers.every((args) => hasOrigin(args))).toBe(true);
    }
    for (const key of ["host service uninstall", "host stamp-runtime"]) {
      expect(observed.has(key)).toBe(true);
      const carriers = spawned.filter((args) => commandKey(args) === key);
      expect(carriers.some((args) => hasOrigin(args))).toBe(false);
    }
  });
});

// ---- Explicit start-capable intents while suspended --------------------
//
// An in-session `none` (`quiesce`) or a reversible hold
// (`holdAutomaticIntents`) must refuse every intent that can bring the local
// host BACK, whether that intent is automatic or explicit: once the host is
// suspended, no click and no queued job may start it again until either the
// hold releases or the app restarts. Only `stopHost`, `refreshServiceDefinition`
// and `uninstallHost` - which never start anything - stay unaffected.

/** What a narrowing check over one of these suspended-intent cases' outcome needs, and nothing more. */
interface DeferrableOutcome {
  readonly kind: string;
  readonly message?: string;
}

/** The 8 explicit, start-capable intents that must be refused while suspended. */
const QUIESCED_START_INTENT_CASES: readonly {
  readonly label: string;
  readonly run: (controller: HostController) => Promise<DeferrableOutcome>;
}[] = [
  {
    label: "respawn(userRepair(), force)",
    run: (controller) => controller.respawn(userRepair(), "force"),
  },
  {
    label: "respawn(background, if-idle)",
    run: (controller) => controller.respawn(BACKGROUND, "if-idle"),
  },
  {
    label: "convergeReady(userRepair())",
    run: (controller) => converge(controller, userRepair()),
  },
  {
    label: "registerService(userRepair())",
    run: (controller) => controller.registerService(userRepair()),
  },
  {
    label: "freePortAndRestart(null, null, userRepair())",
    run: (controller) =>
      controller.freePortAndRestart(null, null, userRepair()),
  },
  {
    label: 'installVersion("1.8.0", false)',
    run: (controller) => controller.installVersion("1.8.0", false),
  },
  {
    label: 'applyStaged("manual", false)',
    run: (controller) => controller.applyStaged("manual", false),
  },
  {
    label: "activateInstalled(false, true)",
    run: (controller) => controller.activateInstalled(false, true),
  },
];

describe("explicit start-capable intents are refused while the local host is suspended", () => {
  it.each(QUIESCED_START_INTENT_CASES)(
    "after quiesce(), $label does not reach the CLI",
    async ({ run }) => {
      const controller = newReachableController();
      writeInstallRecord("1.7.0");
      writeStagedRecord();
      controller.quiesce();

      const outcome = await run(controller);
      expect(outcome.kind).toBe("deferred");
      expect(outcome.message).toBe(AUTOMATIC_INTENTS_QUIESCED_MESSAGE);
      expect(totalSpawns()).toBe(0);
    },
  );

  it("under a hold, an explicit restart is refused with the HELD message, and runs once released", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    vi.mocked(streamBundledTraycerCliJson).mockResolvedValue({
      data: { activated: true },
    });
    const hold = controller.holdAutomaticIntents();

    const held = await controller.respawn(userRepair(), "force");
    expect(held.kind).toBe("deferred");
    if (held.kind !== "deferred") throw new Error("expected deferred");
    expect(held.message).toBe(AUTOMATIC_INTENTS_HELD_MESSAGE);
    expect(totalSpawns()).toBe(0);

    hold.release();

    // Positive control: released, the identical explicit restart runs.
    await controller.respawn(userRepair(), "force");
    expect(streamCallsWith("restart")).toBe(1);
  });

  it("an explicit restart queued before quiesce is refused at the lane head", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    const installGate = deferred<{ data: unknown }>();
    vi.mocked(streamBundledTraycerCliJson).mockImplementation(async (opts) => {
      if (opts.args.includes("install")) return installGate.promise;
      return { data: { activated: true } };
    });
    const install = controller.installVersion("1.8.0", true);
    await vi.waitFor(() => {
      expect(streamCallsWith("install")).toBe(1);
    });

    // Submitted BEFORE any suspension, so it passes the submission check and
    // waits its turn on the lane behind the install.
    const respawnPromise = controller.respawn(userRepair(), "force");
    await settle();
    expect(streamCallsWith("restart")).toBe(0);

    controller.quiesce();
    installGate.resolve({
      data: { version: "1.8.0", installGeneration: null },
    });
    await install;

    const respawned = await respawnPromise;
    expect(respawned.kind).toBe("deferred");
    expect(streamCallsWith("restart")).toBe(0);
  });

  it("after quiesce(), stop, service refresh and uninstall still run", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    controller.quiesce();

    await controller.stopHost(stopRequest("if-idle", "attached", null));
    expect(streamCallsWith("stop")).toBe(1);

    await controller.refreshServiceDefinition();
    expect(runCalls().filter((args) => args.includes("refresh")).length).toBe(
      1,
    );

    await controller.uninstallHost(false);
    expect(
      streamCalls().filter((args) => args.includes("uninstall")).length,
    ).toBe(1);
  });

  it("the HELD message does not call an explicit start automatic", () => {
    expect(AUTOMATIC_INTENTS_HELD_MESSAGE).not.toMatch(/automatic/i);
  });
});

// ---- The lane-head recheck covers every host-start intent, not just
// convergeReady - applyStaged("launch"), the implicit activateInstalled and
// recoverIfDown must each refuse an intent queued BEFORE quiesce() once it
// reaches the head of the lane, not just at submission. `recoverIfDown`
// refuses at submission while `mutationStatus !== null`, so its lane is held
// with `deferMutationsUntil` (a barrier ahead of the lane) rather than an
// in-flight install, which would make `mutationStatus` non-null and refuse it
// before it ever reaches the lane.

describe("applyStaged/activateInstalled/recoverIfDown recheck suspension at the lane head", () => {
  it('applyStaged("launch") queued before quiesce is deferred and spawns no apply', async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    writeStagedRecord();
    const gate = deferred<void>();
    controller.deferMutationsUntil(gate.promise);

    const applyPromise = controller.applyStaged("launch", false);
    await settle();
    expect(streamCallsWith("apply")).toBe(0);

    controller.quiesce();
    gate.resolve();

    const applied = await applyPromise;
    expect(applied.kind).toBe("deferred");
    expect(streamCallsWith("apply")).toBe(0);
  });

  it("the implicit activateInstalled(false, false) queued before quiesce is deferred and spawns no restart", async () => {
    const controller = newReachableController();
    writeInstallRecord("1.7.0");
    const gate = deferred<void>();
    controller.deferMutationsUntil(gate.promise);

    const activatePromise = controller.activateInstalled(false, false);
    await settle();
    expect(streamCallsWith("restart")).toBe(0);

    controller.quiesce();
    gate.resolve();

    const activated = await activatePromise;
    expect(activated.kind).toBe("deferred");
    expect(streamCallsWith("restart")).toBe(0);
  });

  it("recoverIfDown() queued before quiesce is deferred and spawns no restart", async () => {
    const controller = newController(async () => false);
    writeInstallRecord("1.7.0");
    const gate = deferred<void>();
    controller.deferMutationsUntil(gate.promise);

    const recoverPromise = controller.recoverIfDown();
    await settle();
    expect(streamCallsWith("restart")).toBe(0);

    controller.quiesce();
    gate.resolve();

    const recovered = await recoverPromise;
    expect(recovered.kind).toBe("deferred");
    expect(streamCallsWith("restart")).toBe(0);
  });
});
