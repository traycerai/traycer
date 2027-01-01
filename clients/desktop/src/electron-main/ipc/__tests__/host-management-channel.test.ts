import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostActivationDeferTarget } from "@traycer-clients/shared/platform/runner-host";
import type { HostBusyVerdict } from "../../host/host-state";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { sandboxHome } from "../../__tests__/sandbox-home";
import type { IpcHostController } from "../runner-ipc-bridge";
import type {
  ActivateInstalledOk,
  ApplyStagedOk,
  ApplyStagedTrigger,
  ConvergeReadyOk,
  ConvergeReadyVersionPolicy,
  HostControllerStatus,
  HostRespawnMode,
  InstallVersionOk,
  LocalHostMutationIntent,
  MutationOutcome,
  MutationProgress,
  MutationKind,
  LifecycleAdmissionBlock,
  RemoveTraycerOk,
  ServiceDefinitionRefreshOk,
  ServiceRegistrationOk,
  TimedHostControllerStatus,
  UninstallOk,
} from "../../host/host-controller-types";
import { HOST_UNINSTALL_HOST_BUSY_MESSAGE } from "../../host/host-controller-types";

// Ticket 29cf341f - Desktop host-management IPC must respect the same
// prod/dev environment selected by Desktop main and `HostLifecycle`. These
// tests pin:
//
//   - Settings → Host installed-record read paths
//     (prod = ~/.traycer/host/install/install.json,
//     dev   = ~/.traycer/host/dev/install/install.json).
//   - Every long-running and short-lived host/service CLI call goes out
//     WITHOUT `--environment`; the CLI derives its slot from
//     `config.environment`, so it touches only the active environment's
//     pid/log/install paths.
//   - Dev Desktop never reads or mutates the prod install record even
//     when both records exist on disk.

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => "/tmp"),
    isPackaged: false,
    getAppPath: vi.fn(() => "/tmp"),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info", resolvePathFn: vi.fn() } },
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  transports: { file: { level: "info", resolvePathFn: vi.fn() } },
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

let restoreHome: (() => void) | undefined;
let workHome: string;

const ACTIVATION_POLL_INTERVAL_MS = 30_000;

type ExactActivationTarget = Extract<
  HostActivationDeferTarget,
  { readonly kind: "host" }
>;
const EXACT_ACTIVATION_ORIGIN = {
  pid: 4242,
  startIdentity: "linux:boot-a 4242",
};

interface MacActivationMonitorHarness {
  readonly bridge: FakeBridge;
  readonly activate: (event: unknown, raw: unknown) => Promise<unknown>;
  readonly getStatus: (event: unknown, raw: unknown) => Promise<unknown>;
  dispose(): void;
}

function statusForActivationTarget(
  target: ExactActivationTarget,
): HostControllerStatus {
  return {
    download: null,
    mutation: null,
    installedVersion: "1.7.0",
    latestVersion: null,
    stagedVersion: null,
    installedRuntimeVersion: null,
    runningRuntimeVersion: null,
    updateReady: false,
    activation: "pendingActivation",
    reachable: true,
    localAttempt: {
      attemptId: target.attemptId,
      generation: target.generation,
      sequence: target.sequence,
      activationInstallGeneration: target.installGeneration,
      targetVersion: "1.7.0",
      phase: "waiting-to-activate",
      continuation: "activate",
      updatedAt: "2026-01-01T00:00:00.000Z",
      error: null,
      liveness: "unknown",
      livenessObservedAtMs: null,
    },
    removedByUser: false,
    lastEnsureFailure: null,
    updateDeferral: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
  };
}

function activationPollGeneration(status: unknown): number | null {
  if (
    typeof status !== "object" ||
    status === null ||
    !("activationPollGeneration" in status)
  )
    return null;
  const generation = status.activationPollGeneration;
  return typeof generation === "number" ? generation : null;
}

async function createMacActivationMonitorHarness(
  probeBusy: () => Promise<HostBusyVerdict>,
): Promise<MacActivationMonitorHarness> {
  const platformDescriptor = Object.getOwnPropertyDescriptor(
    process,
    "platform",
  );
  Object.defineProperty(process, "platform", {
    configurable: true,
    enumerable: platformDescriptor?.enumerable ?? true,
    value: "darwin",
    writable: platformDescriptor?.writable ?? false,
  });
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  vi.doMock("../../host/host-state", async (importOriginal) => {
    const actual =
      await importOriginal<typeof import("../../host/host-state")>();
    return { ...actual, probeHostBusyVerdict: probeBusy };
  });
  installFakeCli({ runResult: {}, streamResult: {} });
  const mgmt = await import("../host-management-ipc");
  const { RunnerHostInvoke } =
    await import("../../../ipc-contracts/ipc-channels");
  const bridge = makeBridge();
  // G2 is unavailable: these cases exercise the Desktop-owned exact monitor.
  bridge.options.hostController.armIdleActivationResult = null;
  mgmt.registerHostManagementIpc(bridge as never);
  const activate = bridge.handlers.get(
    RunnerHostInvoke.traycerHostActivateInstalled,
  );
  const getStatus = bridge.handlers.get(
    RunnerHostInvoke.traycerHostControllerStatusGet,
  );
  if (activate === undefined || getStatus === undefined) {
    throw new Error("host activation IPC handlers were not registered");
  }
  return {
    bridge,
    activate,
    getStatus,
    dispose: () => {
      for (const dispose of bridge.disposeFns) dispose();
      vi.useRealTimers();
      if (platformDescriptor !== undefined) {
        Object.defineProperty(process, "platform", platformDescriptor);
      }
      vi.doUnmock("../../host/host-state");
    },
  };
}

beforeEach(() => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-host-mgmt-environment-"));
  restoreHome = sandboxHome(workHome);
  vi.resetModules();
});

afterEach(() => {
  restoreHome?.();
  rmSync(workHome, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.doUnmock("../../cli/traycer-cli");
});

// A committed install or apply refreshes the registry cache without awaiting
// it (`host-management-ipc.ts`). A test that fires one waits here for that
// write, so it can neither race this file's cleanup nor, once HOME has moved
// on, land in the next test's home. The fake CLI answers the forced probe with
// no manifest, so the refresh writes an unreachable entry; waiting for that,
// not for any file that parses, also outlasts a cache a test seeded itself.
async function awaitRegistryCacheWrite(
  environment: "production" | "dev",
): Promise<void> {
  const name =
    environment === "production"
      ? "registry-update-cache.json"
      : `registry-update-cache-${environment}.json`;
  const path = join(workHome, ".traycer", "desktop", name);
  await vi.waitFor(() => {
    const cache = JSON.parse(readFileSync(path, "utf8")) as {
      readonly reachable: boolean;
    };
    expect(cache.reachable).toBe(false);
  });
}

function writeInstallRecord(
  environment: "production" | "dev",
  body: Record<string, unknown>,
): string {
  const dir =
    environment === "dev"
      ? join(workHome, ".traycer", "host", "dev", "install")
      : join(workHome, ".traycer", "host", "install");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "install.json");
  writeFileSync(path, JSON.stringify(body), "utf8");
  return path;
}

interface RecordedCall {
  readonly kind: "run" | "run-bundled" | "stream";
  readonly args: readonly string[];
}

interface FakeCli {
  readonly calls: RecordedCall[];
  readonly runResult: unknown;
  readonly streamResult: unknown;
}

function installFakeCli(opts: {
  readonly runResult: unknown;
  readonly streamResult: unknown;
}): FakeCli {
  const calls: RecordedCall[] = [];
  vi.doMock("../../cli/traycer-cli", () => ({
    runTraycerCliJson: vi.fn((args: readonly string[]) => {
      calls.push({ kind: "run", args: [...args] });
      return Promise.resolve(opts.runResult);
    }),
    runBundledTraycerCliJson: vi.fn((args: readonly string[]) => {
      calls.push({ kind: "run-bundled", args: [...args] });
      return Promise.resolve(opts.runResult);
    }),
    streamTraycerCliJson: vi.fn(
      ({ args }: { readonly args: readonly string[] }) => {
        calls.push({ kind: "stream", args: [...args] });
        return Promise.resolve({ data: opts.streamResult });
      },
    ),
    TraycerCliError: class extends Error {},
  }));
  return { calls, runResult: opts.runResult, streamResult: opts.streamResult };
}

interface RecordedControllerCall {
  readonly method: string;
  readonly args: readonly unknown[];
}

/**
 * Fake `HostController` for the handlers `host-management-ipc.ts` now
 * delegates to (install/update/uninstall/remove/restart/register/deregister
 * /free-port-and-restart/ensure). Records every call so a test can assert
 * delegation + argument threading without spawning a real CLI subprocess;
 * `installVersionResult` / `applyStagedResult` / etc. are mutable so a test
 * can steer a specific outcome kind (busy/deferred/failed) before invoking
 * the handler. Deep behavioural coverage of what each `HostController`
 * method itself does (macOS SMAppService cycles, busy detection, dev-slot
 * CLI argv, ...) lives in `host-controller.test.ts` - this fake only proves
 * the IPC layer wires the right method + args and re-shapes the outcome.
 */
class FakeHostController implements IpcHostController {
  readonly calls: RecordedControllerCall[] = [];
  clearRemovalError: Error | null = null;
  // Idle by default: the maintenance install handler tests the lane before it
  // submits, so a non-null value here would refuse every install.
  lifecycleAdmissionBlock: LifecycleAdmissionBlock | null = null;
  private progressListeners = new Set<(progress: MutationProgress) => void>();

  installVersionResult: MutationOutcome<InstallVersionOk> = {
    kind: "ok",
    value: { installedVersion: "1.7.0", runningActivated: true },
  };
  applyStagedResult: MutationOutcome<ApplyStagedOk> = {
    kind: "ok",
    value: { appliedVersion: "1.7.0", runningActivated: true, applied: true },
  };
  activateInstalledResult: MutationOutcome<ActivateInstalledOk> = {
    kind: "ok",
    value: { activated: true },
  };
  armIdleActivationResult: MutationOutcome<ActivateInstalledOk> | null = null;
  deferIdleActivationResult = false;
  uninstallHostResult: MutationOutcome<UninstallOk> = {
    kind: "ok",
    value: {
      removedInstallDir: true,
      deregisteredService: true,
      serviceRegistrationRetained: null,
      serviceWarning: null,
    },
  };
  removeTraycerResult: MutationOutcome<RemoveTraycerOk> = {
    kind: "ok",
    value: {
      removedHost: true,
      deregisteredService: true,
      serviceRegistrationRetained: null,
      serviceWarning: null,
      removedLoginItem: false,
    },
  };
  respawnResult: MutationOutcome<ActivateInstalledOk> = {
    kind: "ok",
    value: { activated: true },
  };
  registerServiceResult: MutationOutcome<ServiceRegistrationOk> = {
    kind: "ok",
    value: { registered: true },
  };
  deregisterServiceResult: MutationOutcome<ServiceRegistrationOk> = {
    kind: "ok",
    value: { registered: false },
  };
  refreshServiceDefinitionResult: MutationOutcome<ServiceDefinitionRefreshOk> =
    {
      kind: "ok",
      value: { result: "current", appliesAt: null },
    };
  freePortAndRestartResult: MutationOutcome<ActivateInstalledOk> = {
    kind: "ok",
    value: { activated: true },
  };
  convergeReadyResult: MutationOutcome<ConvergeReadyOk> = {
    kind: "ok",
    value: { running: true, version: "1.7.0" },
  };
  // Fixup B1: `refreshRegistryUpdateState` now reads `getStatus().updateReady`
  // to project the legacy `updateAvailable` field - every handler that
  // force-refreshes after a mutation calls it, so this fake must answer
  // rather than throw.
  getStatusResult: HostControllerStatus = {
    download: null,
    mutation: null,
    installedVersion: null,
    latestVersion: null,
    stagedVersion: null,
    installedRuntimeVersion: null,
    runningRuntimeVersion: null,
    updateReady: false,
    activation: "unavailable",
    reachable: false,
    localAttempt: null,
    removedByUser: false,
    lastEnsureFailure: null,
    updateDeferral: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
  };

  // Lets a test simulate the forced post-mutation registry refresh's
  // `getStatus()` read rejecting (fs/identity/endpoint work can genuinely
  // fail) without touching the mutation call itself.
  getStatusError: Error | null = null;

  async getStatus(): Promise<HostControllerStatus> {
    if (this.getStatusError !== null) {
      throw this.getStatusError;
    }
    return this.getStatusResult;
  }
  async readTimedStatus(): Promise<TimedHostControllerStatus> {
    return { status: await this.getStatus(), expiresAtMs: null };
  }
  statusInputFiles(): readonly string[] {
    return [];
  }
  onStatusInputsChanged(): () => void {
    return () => undefined;
  }
  async convergeReady(
    force: boolean,
    intent: LocalHostMutationIntent,
    versionPolicy: ConvergeReadyVersionPolicy,
  ): Promise<MutationOutcome<ConvergeReadyOk>> {
    this.calls.push({
      method: "convergeReady",
      args: [force, intent, versionPolicy],
    });
    return this.convergeReadyResult;
  }
  async stageLatest(): Promise<void> {
    this.calls.push({ method: "stageLatest", args: [] });
  }
  // Set to defer `applyStaged`'s resolution until `resolveApplyStaged` is
  // called - lets a test observe an in-flight mutation (progress broadcast,
  // status-get mid-operation, a second concurrent call landing) instead of
  // the call resolving synchronously.
  applyStagedDeferred = false;
  private pendingApplyStaged: Array<
    (outcome: MutationOutcome<ApplyStagedOk>) => void
  > = [];

  async applyStaged(
    trigger: ApplyStagedTrigger,
    force: boolean,
  ): Promise<MutationOutcome<ApplyStagedOk>> {
    this.calls.push({ method: "applyStaged", args: [trigger, force] });
    if (this.applyStagedDeferred) {
      return new Promise((resolve) => {
        this.pendingApplyStaged.push(resolve);
      });
    }
    return this.applyStagedResult;
  }

  // Fixup B16: resolves exactly the OLDEST still-pending `applyStaged` call
  // (FIFO), one per invocation - mirrors the real `HostController`'s
  // exclusive mutation lane, where a second concurrent call doesn't settle
  // until the first one's own job has. The previous version resolved every
  // pending call at once regardless of submission order, which is why the
  // concurrent-call test never actually exercised the legacy shim's
  // cross-attribution bug (fixup B16) - nothing ever queued behind
  // anything else's still-running progress window.
  resolveApplyStaged(outcome: MutationOutcome<ApplyStagedOk>): void {
    const resolve = this.pendingApplyStaged.shift();
    if (resolve !== undefined) resolve(outcome);
  }
  async activateInstalled(
    force: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    this.calls.push({ method: "activateInstalled", args: [force] });
    return this.activateInstalledResult;
  }
  async armIdleActivation(): Promise<MutationOutcome<ActivateInstalledOk> | null> {
    this.calls.push({ method: "armIdleActivation", args: [] });
    return this.armIdleActivationResult;
  }
  async deferIdleActivation(
    target: Extract<HostActivationDeferTarget, { readonly kind: "host" }>,
  ): Promise<boolean> {
    this.calls.push({ method: "deferIdleActivation", args: [target] });
    return this.deferIdleActivationResult;
  }
  async installVersion(
    pin: string,
    force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>> {
    this.calls.push({ method: "installVersion", args: [pin, force] });
    return this.installVersionResult;
  }
  async clearRemoval(): Promise<void> {
    this.calls.push({ method: "clearRemoval", args: [] });
    if (this.clearRemovalError !== null) throw this.clearRemovalError;
  }
  async registerService(): Promise<MutationOutcome<ServiceRegistrationOk>> {
    this.calls.push({ method: "registerService", args: [] });
    return this.registerServiceResult;
  }
  async deregisterService(): Promise<MutationOutcome<ServiceRegistrationOk>> {
    this.calls.push({ method: "deregisterService", args: [] });
    return this.deregisterServiceResult;
  }
  async refreshServiceDefinition(): Promise<
    MutationOutcome<ServiceDefinitionRefreshOk>
  > {
    this.calls.push({ method: "refreshServiceDefinition", args: [] });
    return this.refreshServiceDefinitionResult;
  }
  async respawn(
    intent: LocalHostMutationIntent,
    mode: HostRespawnMode,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    this.calls.push({ method: "respawn", args: [intent, mode] });
    return this.respawnResult;
  }
  async recoverIfDown(): Promise<
    MutationOutcome<ActivateInstalledOk> | { readonly kind: "suppressed" }
  > {
    throw new Error(
      "FakeHostController.recoverIfDown: not used by these tests",
    );
  }
  async freePortAndRestart(
    pid: number | null,
    port: number | null,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    this.calls.push({ method: "freePortAndRestart", args: [pid, port] });
    return this.freePortAndRestartResult;
  }
  async uninstallHost(all: boolean): Promise<MutationOutcome<UninstallOk>> {
    this.calls.push({ method: "uninstallHost", args: [all] });
    return this.uninstallHostResult;
  }
  async removeTraycer(): Promise<MutationOutcome<RemoveTraycerOk>> {
    this.calls.push({ method: "removeTraycer", args: [] });
    return this.removeTraycerResult;
  }
  isPendingRevisionRefreshQuarantined(): boolean {
    return false;
  }
  onMutationProgress(
    listener: (progress: MutationProgress) => void,
  ): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }
}

interface FakeBridge {
  readonly handlers: Map<
    string,
    (event: unknown, raw: unknown) => Promise<unknown>
  >;
  readonly fanOut: Mock;
  readonly disposeFns: Array<() => void>;
  readonly options: {
    readonly host: {
      readonly reloadSnapshotFromDisk: Mock;
      readonly getSnapshot: Mock;
      // The identity-fenced handlers classify this machine from these two
      // files. Pointed into the test home with NEITHER written, which is the
      // `unenrolled` arm - a legacy install with no identity machinery, where
      // the fence has nothing to compare and admits. That keeps these argv
      // tests about argv; the fence itself is pinned in the maintenance suite.
      readonly identityEnrollmentFile: string;
      readonly pidMetadataFile: string;
    };
    readonly hostController: FakeHostController;
    readonly reopenForHostUpdate: Mock;
  };
  handleInvoke(
    environment: string,
    handler: (event: unknown, raw: unknown) => unknown | Promise<unknown>,
  ): void;
}

function makeBridge(): FakeBridge {
  return makeBridgeWithHostController(new FakeHostController());
}

function makeBridgeWithHostController(
  hostController: FakeHostController,
): FakeBridge {
  const handlers = new Map<
    string,
    (event: unknown, raw: unknown) => Promise<unknown>
  >();
  return {
    handlers,
    fanOut: vi.fn(),
    disposeFns: [],
    options: {
      host: {
        reloadSnapshotFromDisk: vi.fn(() => Promise.resolve(null)),
        getSnapshot: vi.fn(() => ({ version: "1.7.0" })),
        identityEnrollmentFile: join(workHome, "identity", "enrollment.json"),
        pidMetadataFile: join(workHome, "pid.json"),
      },
      hostController,
      reopenForHostUpdate: vi.fn(),
    },
    handleInvoke(environment, handler) {
      handlers.set(environment, async (event, raw) => handler(event, raw));
    },
  };
}

it("checks the current Windows refusal again before reopening", async () => {
  installFakeCli({ runResult: {}, streamResult: {} });
  const mgmt = await import("../host-management-ipc");
  const { RunnerHostInvoke } =
    await import("../../../ipc-contracts/ipc-channels");
  const bridge = makeBridge();
  mgmt.registerHostManagementIpc(bridge as never);
  const reopen = bridge.handlers.get(
    RunnerHostInvoke.traycerHostReopenForUpdate,
  );
  if (!reopen) throw new Error("Missing reopen handler");
  const controller = bridge.options.hostController;
  const initial = controller.getStatusResult;
  const saved = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "win32",
    });
    await reopen(null, { code: "E_WINDOWS_HOST_REOPEN_REQUIRED" });
    expect(bridge.options.reopenForHostUpdate).not.toHaveBeenCalled();
    controller.getStatusResult = {
      ...initial,
      lastEnsureFailure: {
        code: "E_WINDOWS_HOST_REOPEN_REQUIRED",
        message: "Update blocked",
      },
    };
    await reopen(null, null);
    expect(
      bridge.options.reopenForHostUpdate,
    ).toHaveBeenCalledExactlyOnceWith();
  } finally {
    if (saved) Object.defineProperty(process, "platform", saved);
  }
});

describe("host-management IPC - configurable host name", () => {
  it("persists a custom host name in the active host layout and reloads the snapshot", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);

    const setHandler = bridge.handlers.get(RunnerHostInvoke.traycerHostNameSet);
    const getHandler = bridge.handlers.get(RunnerHostInvoke.traycerHostNameGet);
    expect(setHandler).toBeDefined();
    expect(getHandler).toBeDefined();

    const settings = (await setHandler!(null, {
      customName: "  Studio   Mac  ",
    })) as { customName: string | null; effectiveName: string };

    expect(settings.customName).toBe("Studio Mac");
    expect(settings.effectiveName).toBe("Studio Mac");
    expect(bridge.options.host.reloadSnapshotFromDisk).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(
      readFileSync(
        join(workHome, ".traycer", "host", "host-name.json"),
        "utf8",
      ),
    ) as { customName: string | null };
    expect(stored.customName).toBe("Studio Mac");

    const readBack = (await getHandler!(null, null)) as {
      customName: string | null;
      effectiveName: string;
    };
    expect(readBack.customName).toBe("Studio Mac");
    expect(readBack.effectiveName).toBe("Studio Mac");
  });
});

describe("host-management IPC - installed record reads the active environment", () => {
  it("prod environment reads ~/.traycer/host/install/install.json", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const prodPath = writeInstallRecord("production", {
      version: "1.7.0",
      platform: process.platform,
      arch: process.arch,
      installedAt: "2026-05-15T00:00:00Z",
      executablePath: "/opt/traycer/prod-host",
      source: { kind: "registry", value: "1.7.0" },
      archiveSha256: "a".repeat(64),
      signatureKeyId: "prod-key",
      sizeBytes: 1234,
    });
    writeInstallRecord("dev", {
      version: "DEV-2.0.0",
      platform: process.platform,
      arch: process.arch,
      installedAt: "2026-05-15T01:00:00Z",
      executablePath: "/opt/traycer/dev-host",
      source: { kind: "registry", value: "DEV-2.0.0" },
      archiveSha256: "b".repeat(64),
      signatureKeyId: "dev-key",
      sizeBytes: 4321,
    });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const handler = bridge.handlers.get(RunnerHostInvoke.traycerHostInstalled);
    expect(handler).toBeDefined();
    const record = (await handler!(null, null)) as { version: string };
    expect(record).not.toBeNull();
    expect(record.version).toBe("1.7.0");
    expect(prodPath.endsWith(join("host", "install", "install.json"))).toBe(
      true,
    );
  });

  it("dev environment reads ~/.traycer/host/dev/install/install.json and ignores any prod record", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    writeInstallRecord("production", {
      version: "PROD-1.7.0",
      platform: process.platform,
      arch: process.arch,
      installedAt: "2026-05-15T00:00:00Z",
      executablePath: "/opt/traycer/prod-host",
      source: { kind: "registry", value: "PROD-1.7.0" },
      archiveSha256: "a".repeat(64),
      signatureKeyId: "prod-key",
      sizeBytes: 1234,
    });
    writeInstallRecord("dev", {
      version: "DEV-2.0.0",
      platform: process.platform,
      arch: process.arch,
      installedAt: "2026-05-15T01:00:00Z",
      executablePath: "/opt/traycer/dev-host",
      source: { kind: "registry", value: "DEV-2.0.0" },
      archiveSha256: "b".repeat(64),
      signatureKeyId: "dev-key",
      sizeBytes: 4321,
    });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("dev");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const handler = bridge.handlers.get(RunnerHostInvoke.traycerHostInstalled);
    const record = (await handler!(null, null)) as { version: string };
    expect(record).not.toBeNull();
    expect(record.version).toBe("DEV-2.0.0");
  });

  it("dev environment returns null when only the prod install record exists (never reads prod)", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    writeInstallRecord("production", {
      version: "PROD-1.7.0",
      platform: process.platform,
      arch: process.arch,
      installedAt: "2026-05-15T00:00:00Z",
      executablePath: "/opt/traycer/prod-host",
      source: { kind: "registry", value: "PROD-1.7.0" },
      archiveSha256: "a".repeat(64),
      signatureKeyId: "prod-key",
      sizeBytes: 1234,
    });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("dev");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const handler = bridge.handlers.get(RunnerHostInvoke.traycerHostInstalled);
    const record = await handler!(null, null);
    expect(record).toBeNull();
  });
});

describe("host-management IPC - CLI subprocess argv carries NO --environment (CLI derives its slot)", () => {
  it("production environment passes no --environment for host logs/doctor/available", async () => {
    const fake = installFakeCli({
      runResult: {
        // `host available` projector needs a manifest envelope; the
        // other run-style callers (logs, doctor) tolerate this shape since
        // they only read specific fields.
        manifest: {
          generatedAt: "2026-05-15T00:00:00Z",
          latest: "1.7.0",
          versions: [],
        },
        platformKey: "darwin-arm64",
        manifestUrl: "https://example.invalid/versions.json",
        issues: [],
      },
      streamResult: {},
    });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);

    await bridge.handlers.get(RunnerHostInvoke.traycerHostLogs)!(null, {
      tailLines: 50,
    });
    await bridge.handlers.get(RunnerHostInvoke.traycerHostDoctor)!(null, null);
    await bridge.handlers.get(RunnerHostInvoke.traycerHostAvailable)!(
      null,
      null,
    );

    // No --environment - the CLI resolves its slot from config.environment.
    for (const call of fake.calls) {
      expect(call.args).not.toContain("--environment");
    }
  });

  // Host Update Layer Redesign Tech Plan ("Single-writer cutover"): install /
  // update / uninstall / remove / restart / register / deregister /
  // free-port-and-restart no longer shell out to the CLI directly from this
  // IPC layer - they delegate to `HostController`, the single writer, which
  // owns the CLI invocation (and the macOS SMAppService path) itself. These
  // tests pin the delegation + argument threading; `HostController`'s own
  // CLI argv (including the dev-slot service-install flags) is covered by
  // `host-controller.test.ts`.
  it("delegates install/update/uninstall/remove/restart/register/deregister/free-port to HostController with the right args", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const hostController = bridge.options.hostController;

    await bridge.handlers.get(RunnerHostInvoke.traycerHostInstallVersion)!(
      null,
      { pin: "1.7.0", force: true },
    );
    await bridge.handlers.get(RunnerHostInvoke.traycerHostApplyStaged)!(null, {
      trigger: "manual",
      force: false,
    });
    await bridge.handlers.get(RunnerHostInvoke.traycerHostUninstall)!(null, {
      all: true,
    });
    await bridge.handlers.get(RunnerHostInvoke.traycerAppUninstall)!(
      null,
      null,
    );
    await bridge.handlers.get(RunnerHostInvoke.traycerHostRestart)!(null, null);
    await bridge.handlers.get(RunnerHostInvoke.traycerServiceRegister)!(
      null,
      null,
    );
    await bridge.handlers.get(RunnerHostInvoke.traycerServiceDeregister)!(
      null,
      null,
    );
    await bridge.handlers.get(RunnerHostInvoke.traycerFreePortAndRestart)!(
      null,
      { port: 7000, pid: 1234, processName: "rogue" },
    );

    expect(hostController.calls).toEqual([
      { method: "installVersion", args: ["1.7.0", true] },
      { method: "applyStaged", args: ["manual", false] },
      { method: "uninstallHost", args: [true] },
      { method: "removeTraycer", args: [] },
      { method: "respawn", args: [{ kind: "background" }, "force"] },
      { method: "registerService", args: [] },
      { method: "deregisterService", args: [] },
      { method: "freePortAndRestart", args: [1234, 7000] },
    ]);
  });

  it("preserves an incomplete removal result through the app-uninstall IPC", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.removeTraycerResult = {
      kind: "ok",
      value: {
        removedHost: false,
        deregisteredService: false,
        serviceRegistrationRetained: null,
        serviceWarning: null,
        removedLoginItem: true,
      },
    };
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerAppUninstall)!(null, null),
    ).resolves.toEqual({
      kind: "incomplete",
      removedHost: false,
      deregisteredService: false,
      serviceRegistrationRetained: null,
      serviceWarning: null,
      removedLoginItem: true,
    });
  });

  it("returns the held removal clear refusal through IPC", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.clearRemovalError = new Error(
      "Work in progress",
    );
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostRemovalClear)!(
        null,
        null,
      ),
    ).rejects.toThrow("Work in progress");
    expect(bridge.options.hostController.calls).toContainEqual({
      method: "clearRemoval",
      args: [],
    });
  });

  it("returns applyStaged's committed ok outcome when its post-apply registry projection rejects", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.getStatusError = new Error(
      "status projection failed",
    );
    bridge.options.hostController.applyStagedResult = {
      kind: "ok",
      value: { appliedVersion: "2.0.0", runningActivated: true, applied: true },
    };
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostApplyStaged)!(null, {
        trigger: "manual",
        force: false,
      }),
    ).resolves.toEqual(bridge.options.hostController.applyStagedResult);
    await awaitRegistryCacheWrite("production");
  });

  it("returns installVersion's committed ok outcome when its post-pin registry projection rejects", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.getStatusError = new Error(
      "status projection failed",
    );
    bridge.options.hostController.installVersionResult = {
      kind: "ok",
      value: { installedVersion: "2.0.0", runningActivated: true },
    };
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostInstallVersion)!(null, {
        pin: "2.0.0",
        force: false,
      }),
    ).resolves.toEqual(bridge.options.hostController.installVersionResult);
    await awaitRegistryCacheWrite("production");
  });

  it("passes applyStaged's busy continuation through unchanged", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.applyStagedResult = {
      kind: "busy",
      continuation: "activate",
      message: "finish activating the installed host",
    };
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostApplyStaged)!(null, {
        trigger: "manual",
        force: false,
      }),
    ).resolves.toEqual(bridge.options.hostController.applyStagedResult);
  });

  it("passes activateInstalled's deferred outcome through unchanged", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.activateInstalledResult = {
      kind: "deferred",
      message: "the host is unavailable",
    };
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostActivateInstalled)!(
        null,
        {
          force: true,
        },
      ),
    ).resolves.toEqual(bridge.options.hostController.activateInstalledResult);
  });

  it("activateInstalled with force still takes the plain forced path, even beside retryWhenIdle", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    const activate = vi.spyOn(
      bridge.options.hostController,
      "activateInstalled",
    );
    mgmt.registerHostManagementIpc(bridge as never);
    const handler = bridge.handlers.get(
      RunnerHostInvoke.traycerHostActivateInstalled,
    )!;

    await handler(null, { force: true });
    await handler(null, { force: true, retryWhenIdle: true });

    expect(activate.mock.calls).toEqual([
      [true, true],
      [true, true],
    ]);
  });

  it("activateInstalled with retryWhenIdle arms the idle monitor instead of the plain activation", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.armIdleActivationResult = null;
    // The fake's status carries no activation debt, so the monitor answers
    // "nothing pending" itself; the plain path would call the controller.
    const activate = vi.spyOn(
      bridge.options.hostController,
      "activateInstalled",
    );
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostActivateInstalled)!(
        null,
        { force: false, retryWhenIdle: true },
      ),
    ).resolves.toEqual({ kind: "ok", value: { activated: false } });
    expect(activate).not.toHaveBeenCalled();
    expect(bridge.options.hostController.calls).toContainEqual({
      method: "armIdleActivation",
      args: [],
    });
  });

  it("returns an accepted host idle activation handoff without arming the app monitor", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    const accepted: MutationOutcome<ActivateInstalledOk> = {
      kind: "busy",
      continuation: "activate",
      message: "the host will restart when nothing is running",
    };
    bridge.options.hostController.armIdleActivationResult = accepted;
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostActivateInstalled)!(
        null,
        { force: false, retryWhenIdle: true },
      ),
    ).resolves.toEqual(accepted);
    expect(bridge.options.hostController.calls).toContainEqual({
      method: "armIdleActivation",
      args: [],
    });
    expect(bridge.options.hostController.calls).not.toContainEqual({
      method: "activateInstalled",
      args: [false],
    });
  });

  it("Force supersedes an in-flight unsupported host handoff without falling back to the idle monitor", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.getStatusResult = {
      ...bridge.options.hostController.getStatusResult,
      activation: "pendingActivation",
      reachable: true,
    };
    const handoff = Promise.withResolvers<null>();
    const armHandoff = vi
      .spyOn(bridge.options.hostController, "armIdleActivation")
      .mockReturnValue(handoff.promise);
    const getStatus = vi.spyOn(bridge.options.hostController, "getStatus");
    mgmt.registerHostManagementIpc(bridge as never);
    const activate = bridge.handlers.get(
      RunnerHostInvoke.traycerHostActivateInstalled,
    )!;

    const arming = activate(null, { force: false, retryWhenIdle: true });
    expect(armHandoff).toHaveBeenCalledTimes(1);

    await expect(activate(null, { force: true })).resolves.toEqual({
      kind: "ok",
      value: { activated: true },
    });
    handoff.resolve(null);

    await expect(arming).resolves.toEqual({
      kind: "ok",
      value: { activated: false },
    });
    expect(getStatus).not.toHaveBeenCalled();
    expect(bridge.options.hostController.calls).toEqual([
      { method: "activateInstalled", args: [true] },
    ]);
  });

  it("passes the exact host activation snapshot to the controller's Defer path", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.deferIdleActivationResult = false;
    mgmt.registerHostManagementIpc(bridge as never);
    const target = {
      kind: "host",
      attemptId: "activation-attempt-7",
      generation: 4,
      sequence: 9,
      installGeneration: "install-generation-7",
    };

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostDeferIdleActivation)!(
        null,
        target,
      ),
    ).resolves.toBe(false);
    expect(bridge.options.hostController.calls).toContainEqual({
      method: "deferIdleActivation",
      args: [target],
    });
  });

  it("arms the existing exact park from Restart when idle without asking the host to create another", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    const target = {
      kind: "host" as const,
      attemptId: "still-owed",
      generation: 4,
      sequence: 9,
      installGeneration: "installed-generation",
    };
    const readIdleActivationPark = vi.fn(() =>
      Promise.resolve({
        kind: "parked" as const,
        target: { ...target, generation: 5, sequence: 10 },
        origin: EXACT_ACTIVATION_ORIGIN,
      }),
    );
    Object.assign(bridge.options.hostController, { readIdleActivationPark });
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostActivateInstalled)!(
        null,
        {
          force: false,
          retryWhenIdle: true,
          handoff: target,
        },
      ),
    ).resolves.toMatchObject({ kind: "busy", continuation: "activate" });
    expect(readIdleActivationPark).toHaveBeenCalledWith(target);
    expect(bridge.options.hostController.calls).toEqual([]);
  });

  it("keeps the exact Mac monitor through refused Force and retakes the same attempt's repark", async () => {
    const firstTake =
      Promise.withResolvers<MutationOutcome<ActivateInstalledOk>>();
    const firstTakeStarted = Promise.withResolvers<void>();
    const harness = await createMacActivationMonitorHarness(() =>
      Promise.resolve("idle"),
    );
    const target: ExactActivationTarget = {
      kind: "host",
      attemptId: "activation-attempt-force-race",
      generation: 4,
      sequence: 9,
      installGeneration: "install-generation-force-race",
    };
    const reparked = { ...target, generation: 5, sequence: 10 };
    let currentPosition = target;
    let takeCount = 0;
    const readIdleActivationPark = vi.fn(() =>
      Promise.resolve({
        kind: "parked" as const,
        target: currentPosition,
        origin: EXACT_ACTIVATION_ORIGIN,
      }),
    );
    const activateIdleHandoffWhenIdle = vi.fn(
      (
        _position: ExactActivationTarget,
        _origin: typeof EXACT_ACTIVATION_ORIGIN,
      ) => {
        takeCount += 1;
        if (takeCount === 1) {
          firstTakeStarted.resolve();
          return firstTake.promise;
        }
        return Promise.resolve({
          kind: "ok" as const,
          value: { activated: true },
        });
      },
    );
    const activateIdleHandoff = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: false },
      }),
    );
    Object.assign(harness.bridge.options.hostController, {
      getStatusResult: statusForActivationTarget(target),
      readIdleActivationPark,
      activateIdleHandoffWhenIdle,
      activateIdleHandoff,
    });

    try {
      await expect(
        harness.activate(null, {
          force: false,
          retryWhenIdle: true,
          handoff: target,
        }),
      ).resolves.toMatchObject({ kind: "busy", continuation: "activate" });
      const beforeForce = activationPollGeneration(
        await harness.getStatus(null, null),
      );
      expect(beforeForce).not.toBeNull();
      await vi.advanceTimersByTimeAsync(ACTIVATION_POLL_INTERVAL_MS);
      await firstTakeStarted.promise;

      await expect(
        harness.activate(null, { force: true, handoff: target }),
      ).resolves.toEqual({ kind: "ok", value: { activated: false } });
      const afterForce = activationPollGeneration(
        await harness.getStatus(null, null),
      );
      expect(afterForce).not.toBeNull();
      expect(afterForce).not.toBe(beforeForce);
      currentPosition = reparked;
      firstTake.resolve({ kind: "ok", value: { activated: false } });

      await vi.advanceTimersByTimeAsync(ACTIVATION_POLL_INTERVAL_MS);

      expect(readIdleActivationPark.mock.calls).toEqual([
        [target],
        [target],
        [target],
      ]);
      expect(activateIdleHandoff).toHaveBeenCalledExactlyOnceWith(target, true);
      expect(activateIdleHandoffWhenIdle.mock.calls).toEqual([
        [target, EXACT_ACTIVATION_ORIGIN],
        [reparked, EXACT_ACTIVATION_ORIGIN],
      ]);
      expect(harness.bridge.options.hostController.calls).not.toContainEqual({
        method: "armIdleActivation",
        args: [],
      });
      await expect(harness.getStatus(null, null)).resolves.not.toHaveProperty(
        "activationPollGeneration",
      );
    } finally {
      harness.dispose();
    }
  });

  it("keeps an exact Restart-when-idle target across a transient read and stops on a conclusive gone", async () => {
    const harness = await createMacActivationMonitorHarness(() =>
      Promise.resolve("idle"),
    );
    const target: ExactActivationTarget = {
      kind: "host",
      attemptId: "activation-attempt-transient-read",
      generation: 7,
      sequence: 12,
      installGeneration: "install-generation-transient-read",
    };
    const reparked = { ...target, generation: 8, sequence: 13 };
    const goneTarget = {
      ...target,
      attemptId: "activation-attempt-gone",
      generation: 2,
      sequence: 3,
    };
    let readState: "wait" | "parked" | "gone" = "wait";
    const readIdleActivationPark = vi.fn(
      (_requested: ExactActivationTarget) => {
        if (readState === "wait") {
          return Promise.resolve({ kind: "wait" as const });
        }
        if (readState === "gone") {
          return Promise.resolve({ kind: "gone" as const });
        }
        return Promise.resolve({
          kind: "parked" as const,
          target: reparked,
          origin: EXACT_ACTIVATION_ORIGIN,
        });
      },
    );
    const activateIdleHandoffWhenIdle = vi.fn(
      (
        _position: ExactActivationTarget,
        _origin: typeof EXACT_ACTIVATION_ORIGIN,
      ) =>
        Promise.resolve({
          kind: "ok" as const,
          value: { activated: true },
        }),
    );
    Object.assign(harness.bridge.options.hostController, {
      getStatusResult: statusForActivationTarget(target),
      readIdleActivationPark,
      activateIdleHandoffWhenIdle,
    });

    try {
      await expect(
        harness.activate(null, {
          force: false,
          retryWhenIdle: true,
          handoff: target,
        }),
      ).resolves.toMatchObject({ kind: "busy", continuation: "activate" });
      const generationBeforeRepeat = activationPollGeneration(
        await harness.getStatus(null, null),
      );
      expect(generationBeforeRepeat).not.toBeNull();

      await expect(
        harness.activate(null, {
          force: false,
          retryWhenIdle: true,
          handoff: target,
        }),
      ).resolves.toMatchObject({ kind: "busy", continuation: "activate" });
      const generationAfterRepeat = activationPollGeneration(
        await harness.getStatus(null, null),
      );
      expect(generationAfterRepeat).toBe(generationBeforeRepeat);

      readState = "parked";
      await vi.advanceTimersByTimeAsync(ACTIVATION_POLL_INTERVAL_MS);
      expect(activateIdleHandoffWhenIdle).toHaveBeenCalledExactlyOnceWith(
        reparked,
        EXACT_ACTIVATION_ORIGIN,
      );

      readState = "gone";
      await expect(
        harness.activate(null, {
          force: false,
          retryWhenIdle: true,
          handoff: goneTarget,
        }),
      ).resolves.toEqual({ kind: "ok", value: { activated: false } });
      await expect(harness.getStatus(null, null)).resolves.not.toHaveProperty(
        "activationPollGeneration",
      );
      expect(readIdleActivationPark.mock.calls).toEqual([
        [target],
        [target],
        [target],
        [goneTarget],
      ]);
      expect(harness.bridge.options.hostController.calls).not.toContainEqual({
        method: "armIdleActivation",
        args: [],
      });
    } finally {
      harness.dispose();
    }
  });

  it("retains a late exact handoff target after Force supersedes its unbound response", async () => {
    const harness = await createMacActivationMonitorHarness(() =>
      Promise.resolve("idle"),
    );
    const target: ExactActivationTarget = {
      kind: "host",
      attemptId: "activation-attempt-late-handoff",
      generation: 11,
      sequence: 16,
      installGeneration: "install-generation-late-handoff",
    };
    const pendingHandoff = Promise.withResolvers<
      | (MutationOutcome<ActivateInstalledOk> & {
          readonly activationTarget?: ExactActivationTarget;
        })
      | null
    >();
    const armIdleActivation = vi
      .spyOn(harness.bridge.options.hostController, "armIdleActivation")
      .mockReturnValue(pendingHandoff.promise);
    harness.bridge.options.hostController.activateInstalledResult = {
      kind: "ok",
      value: { activated: false },
    };
    const readIdleActivationPark = vi.fn(() =>
      Promise.resolve({
        kind: "parked" as const,
        target,
        origin: EXACT_ACTIVATION_ORIGIN,
      }),
    );
    const activateIdleHandoffWhenIdle = vi.fn(
      (
        _position: ExactActivationTarget,
        _origin: typeof EXACT_ACTIVATION_ORIGIN,
      ) =>
        Promise.resolve({
          kind: "ok" as const,
          value: { activated: true },
        }),
    );
    Object.assign(harness.bridge.options.hostController, {
      getStatusResult: statusForActivationTarget(target),
      readIdleActivationPark,
      activateIdleHandoffWhenIdle,
    });

    try {
      const arming = harness.activate(null, {
        force: false,
        retryWhenIdle: true,
      });
      expect(armIdleActivation).toHaveBeenCalledTimes(1);
      await expect(harness.activate(null, { force: true })).resolves.toEqual({
        kind: "ok",
        value: { activated: false },
      });
      pendingHandoff.resolve({
        kind: "busy",
        continuation: "activate",
        message: "the exact activation is waiting for idle",
        activationTarget: target,
      });

      await expect(arming).resolves.toEqual({
        kind: "ok",
        value: { activated: false },
      });
      const generation = activationPollGeneration(
        await harness.getStatus(null, null),
      );
      expect(generation).not.toBeNull();
      await vi.advanceTimersByTimeAsync(ACTIVATION_POLL_INTERVAL_MS);

      expect(readIdleActivationPark.mock.calls).toEqual([[target], [target]]);
      expect(activateIdleHandoffWhenIdle).toHaveBeenCalledExactlyOnceWith(
        target,
        EXACT_ACTIVATION_ORIGIN,
      );
    } finally {
      harness.dispose();
    }
  });

  it("passes installVersion's installed-not-converged outcome through unchanged", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.installVersionResult = {
      kind: "installed-not-converged",
      message: "installed but not reachable",
    };
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerHostInstallVersion)!(null, {
        pin: "2.0.0",
        force: true,
      }),
    ).resolves.toEqual(bridge.options.hostController.installVersionResult);
  });

  it("passes registerService's failed outcome through unchanged", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    bridge.options.hostController.registerServiceResult = {
      kind: "failed",
      message: "service registration failed",
      errorCode: null,
    };
    mgmt.registerHostManagementIpc(bridge as never);

    await expect(
      bridge.handlers.get(RunnerHostInvoke.traycerServiceRegister)!(null, null),
    ).resolves.toEqual(bridge.options.hostController.registerServiceResult);
  });

  it("passes --include-pre-releases to host available only when requested", async () => {
    const fake = installFakeCli({
      runResult: {
        manifest: {
          generatedAt: "2026-05-15T00:00:00Z",
          latest: "1.7.0",
          versions: [],
        },
        platformKey: "darwin-arm64",
        manifestUrl: "https://example.invalid/versions.json",
      },
      streamResult: {},
    });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);

    await bridge.handlers.get(RunnerHostInvoke.traycerHostAvailable)!(
      null,
      null,
    );
    await bridge.handlers.get(RunnerHostInvoke.traycerHostAvailable)!(null, {
      includePreReleases: true,
    });

    expect(fake.calls[0]?.args).toEqual(["host", "available", "--json"]);
    expect(fake.calls[1]?.args).toEqual([
      "host",
      "available",
      "--json",
      "--include-pre-releases",
    ]);
  });

  it("dev environment passes no --environment for host doctor", async () => {
    const fake = installFakeCli({
      runResult: { issues: [] },
      streamResult: {},
    });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("dev");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);

    await bridge.handlers.get(RunnerHostInvoke.traycerHostDoctor)!(null, null);

    for (const call of fake.calls) {
      expect(call.args).not.toContain("--environment");
    }
  });

  // Dev-slot CLI argv (the `--allow-self-invocation` dev wrapper flag,
  // Ticket f0ae4530) is now HostController's own concern
  // (`devServiceInstallExtras()` on the controller, environment-aware since
  // it already carries `environment`) - pinned by `host-controller.test.ts`.
  // This IPC layer only has to prove it delegates register/deregister/
  // install/uninstall/restart to the controller regardless of which
  // environment is active, and never itself threads an `--environment` flag
  // anywhere (there is nothing left here that could).
  it("dev environment delegates install/uninstall/restart/register/deregister to HostController", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("dev");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const hostController = bridge.options.hostController;

    await bridge.handlers.get(RunnerHostInvoke.traycerHostInstallVersion)!(
      null,
      { pin: "latest", force: true },
    );
    await awaitRegistryCacheWrite("dev");
    await bridge.handlers.get(RunnerHostInvoke.traycerHostUninstall)!(null, {
      all: true,
    });
    await bridge.handlers.get(RunnerHostInvoke.traycerHostRestart)!(null, null);
    await bridge.handlers.get(RunnerHostInvoke.traycerServiceRegister)!(
      null,
      null,
    );
    await bridge.handlers.get(RunnerHostInvoke.traycerServiceDeregister)!(
      null,
      null,
    );

    expect(hostController.calls).toEqual([
      { method: "installVersion", args: ["latest", true] },
      { method: "uninstallHost", args: [true] },
      { method: "respawn", args: [{ kind: "background" }, "force"] },
      { method: "registerService", args: [] },
      { method: "deregisterService", args: [] },
    ]);
  });

  // Pin the per-environment CLI manifest path read by Settings → Host
  // (Ticket: agent-7 second-pass). The handler must read
  //   prod → ~/.traycer/cli/manifest.json
  //   dev  → ~/.traycer/cli/dev/manifest.json
  // and never cross-read the other environment's file. We capture the actual
  // path by spying on `fs/promises.readFile`.
  it("traycerCliManifestRead reads ~/.traycer/cli/manifest.json on prod environment", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const prodDir = join(workHome, ".traycer", "cli");
    const devDir = join(workHome, ".traycer", "cli", "dev");
    mkdirSync(prodDir, { recursive: true });
    mkdirSync(devDir, { recursive: true });
    const prodManifest = {
      version: "1.5.0",
      installedAt: "2026-05-15T00:00:00.000Z",
      binaryPath: "/usr/local/bin/traycer-prod",
      source: "manual",
    };
    const devManifest = {
      version: "9.9.9-dev",
      installedAt: "2026-05-15T00:00:00.000Z",
      binaryPath: "/usr/local/bin/traycer-dev",
      source: "manual",
    };
    writeFileSync(join(prodDir, "manifest.json"), JSON.stringify(prodManifest));
    writeFileSync(join(devDir, "manifest.json"), JSON.stringify(devManifest));
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const result = (await bridge.handlers.get(
      RunnerHostInvoke.traycerCliManifestRead,
    )!(null, null)) as { version: string; binaryPath: string } | null;
    expect(result?.version).toBe("1.5.0");
    expect(result?.binaryPath).toBe("/usr/local/bin/traycer-prod");
  });

  it("traycerCliManifestRead reads ~/.traycer/cli/dev/manifest.json on dev environment", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const prodDir = join(workHome, ".traycer", "cli");
    const devDir = join(workHome, ".traycer", "cli", "dev");
    mkdirSync(prodDir, { recursive: true });
    mkdirSync(devDir, { recursive: true });
    const prodManifest = {
      version: "1.5.0",
      installedAt: "2026-05-15T00:00:00.000Z",
      binaryPath: "/usr/local/bin/traycer-prod",
      source: "manual",
    };
    const devManifest = {
      version: "9.9.9-dev",
      installedAt: "2026-05-15T00:00:00.000Z",
      binaryPath: "/usr/local/bin/traycer-dev",
      source: "manual",
    };
    writeFileSync(join(prodDir, "manifest.json"), JSON.stringify(prodManifest));
    writeFileSync(join(devDir, "manifest.json"), JSON.stringify(devManifest));
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("dev");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const result = (await bridge.handlers.get(
      RunnerHostInvoke.traycerCliManifestRead,
    )!(null, null)) as { version: string; binaryPath: string } | null;
    expect(result?.version).toBe("9.9.9-dev");
    expect(result?.binaryPath).toBe("/usr/local/bin/traycer-dev");
  });

  it("echoes the confirmed port/pid/processName back after HostController.freePortAndRestart succeeds", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("dev");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const result = await bridge.handlers.get(
      RunnerHostInvoke.traycerFreePortAndRestart,
    )!(null, { port: 7000, pid: 1234, processName: "rogue" });
    expect(result).toEqual({
      kind: "applied",
      port: 7000,
      pid: 1234,
      processName: "rogue",
    });
    expect(bridge.options.hostController.calls).toContainEqual({
      method: "freePortAndRestart",
      args: [1234, 7000],
    });
  });
});

// Dev builds ship without trusted registry signing keys, so the CLI rejects
// `host available --json` and the registry probe with
// `E_HOST_VERIFY_FAILED`. There's no user action that can recover from
// that - Settings → Host used to surface the raw stderr ("host registry:
// no trusted signing keys are configured for this build, …") in the Updates
// row and the Pick-a-version list. The IPC handlers now normalise this into
// a "no updates available" / empty version snapshot for dev/staging and
// keep propagating it for production (where the same error means a real
// signing-key bug).
function installFakeCliRejectingWithVerifyFailed(): {
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  class FakeTraycerCliError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }
  vi.doMock("../../cli/traycer-cli", () => ({
    runTraycerCliJson: vi.fn((args: readonly string[]) => {
      calls.push({ kind: "run", args: [...args] });
      return Promise.reject(
        new FakeTraycerCliError(
          "E_HOST_VERIFY_FAILED",
          "host registry: no trusted signing keys are configured for this build",
        ),
      );
    }),
    streamTraycerCliJson: vi.fn(
      ({ args }: { readonly args: readonly string[] }) => {
        calls.push({ kind: "stream", args: [...args] });
        return Promise.resolve({ data: {} });
      },
    ),
    TraycerCliError: FakeTraycerCliError,
  }));
  return { calls };
}

describe("host-management IPC - verify-disabled normalisation for dev builds", () => {
  it("traycerHostAvailable returns an empty snapshot when the CLI rejects with E_HOST_VERIFY_FAILED in dev", async () => {
    installFakeCliRejectingWithVerifyFailed();
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("dev");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const result = await bridge.handlers.get(
      RunnerHostInvoke.traycerHostAvailable,
    )!(null, null);
    expect(result).toMatchObject({
      latest: "",
      versions: [],
    });
  });

  it("traycerHostAvailable normalises E_HOST_VERIFY_FAILED to an empty snapshot in production too - end user can't act on a missing-pubkeys release-engineering bug from the UI", async () => {
    installFakeCliRejectingWithVerifyFailed();
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const result = await bridge.handlers.get(
      RunnerHostInvoke.traycerHostAvailable,
    )!(null, null);
    expect(result).toMatchObject({ latest: "", versions: [] });
  });

  it("traycerRegistryCheck reports `reachable: true` with `updateAvailable: false` when verify is disabled in dev", async () => {
    installFakeCliRejectingWithVerifyFailed();
    writeInstallRecord("dev", {
      version: "DEV-1.0.0",
      platform: process.platform,
      arch: process.arch,
      installedAt: "2026-05-15T00:00:00Z",
      executablePath: "/opt/traycer/dev-host",
      source: { kind: "registry", value: "DEV-1.0.0" },
      archiveSha256: "a".repeat(64),
      signatureKeyId: "k",
      sizeBytes: 1,
    });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("dev");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const result = (await bridge.handlers.get(
      RunnerHostInvoke.traycerRegistryCheck,
    )!(null, { force: true })) as {
      readonly reachable: boolean;
      readonly updateAvailable: boolean;
      readonly errorMessage: string | null;
      readonly installedVersion: string | null;
      readonly latestVersion: string | null;
    };
    expect(result.reachable).toBe(true);
    expect(result.updateAvailable).toBe(false);
    expect(result.errorMessage).toBeNull();
    // latestVersion is pinned to installedVersion so the diff in
    // buildUpdateState yields updateAvailable=false.
    expect(result.latestVersion).toBe("DEV-1.0.0");
    expect(result.installedVersion).toBe("DEV-1.0.0");
  });
});

// Renderers branch on the raw outcome. Failed and deferred calls resolve,
// and busy needs no disk read to synthesize a version. HostController tests
// cover the underlying lifecycle decisions.
describe("host-management IPC - traycerHostConvergeReady delegates to HostController.convergeReady", () => {
  it("forwards force and returns the raw ok outcome unchanged", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    bridge.options.hostController.convergeReadyResult = {
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    };

    const result = await bridge.handlers.get(
      RunnerHostInvoke.traycerHostConvergeReady,
    )!(null, { force: true });

    expect(result).toEqual({
      kind: "ok",
      value: { running: true, version: "1.7.0" },
    });
    expect(bridge.options.hostController.calls).toContainEqual({
      method: "convergeReady",
      args: [true, { kind: "background", retry: true }, "keep-installed"],
    });
  });

  it("defaults force to false when omitted", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    bridge.options.hostController.convergeReadyResult = {
      kind: "ok",
      value: { running: false, version: null },
    };

    const result = await bridge.handlers.get(
      RunnerHostInvoke.traycerHostConvergeReady,
    )!(null, null);

    expect(result).toEqual({
      kind: "ok",
      value: { running: false, version: null },
    });
    expect(bridge.options.hostController.calls).toContainEqual({
      method: "convergeReady",
      args: [false, { kind: "background", retry: true }, "keep-installed"],
    });
  });

  it("forwards a busy outcome unchanged, with no disk-reload side effect", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    bridge.options.hostController.convergeReadyResult = {
      kind: "busy",
      continuation: "activate",
      message: "host busy",
    };

    const result = await bridge.handlers.get(
      RunnerHostInvoke.traycerHostConvergeReady,
    )!(null, null);

    expect(result).toEqual({
      kind: "busy",
      continuation: "activate",
      message: "host busy",
    });
    expect(bridge.options.host.reloadSnapshotFromDisk).not.toHaveBeenCalled();
  });

  it("resolves (never rejects) a deferred/failed outcome", async () => {
    installFakeCli({ runResult: {}, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    bridge.options.hostController.convergeReadyResult = {
      kind: "failed",
      message: "no host installed",
      errorCode: null,
    };

    const result = await bridge.handlers.get(
      RunnerHostInvoke.traycerHostConvergeReady,
    )!(null, null);

    expect(result).toEqual({
      kind: "failed",
      message: "no host installed",
      errorCode: null,
    });
  });
});

describe("host-management IPC - removal check", () => {
  it("asks the bundled CLI and leaves the host controller alone", async () => {
    const check = {
      kind: "running",
      hostId: "host-1",
      sessions: {
        agents: [],
        terminals: [{ taskId: null, sessionId: "t-1", name: "npm run dev" }],
      },
      shells: 0,
      busy: false,
    };
    const fake = installFakeCli({ runResult: check, streamResult: {} });
    const mgmt = await import("../host-management-ipc");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);

    const result = await bridge.handlers.get(
      RunnerHostInvoke.traycerRemovalCheck,
    )!(null, null);

    expect(result).toEqual(check);
    expect(fake.calls).toEqual([
      { kind: "run-bundled", args: ["host", "status", "--removal-check"] },
    ]);
    expect(bridge.options.hostController.calls).toEqual([]);
  });
});

describe("host-management IPC - uninstall routes resolve a deferred outcome as declined", () => {
  it.each([
    { name: "traycerHostUninstall", channel: "traycerHostUninstall" },
    { name: "traycerAppUninstall", channel: "traycerAppUninstall" },
  ] as const)(
    "$name resolves the host-busy deferral as declined with its message",
    async ({ channel }) => {
      installFakeCli({ runResult: {}, streamResult: {} });
      const mgmt = await import("../host-management-ipc");
      const { RunnerHostInvoke } =
        await import("../../../ipc-contracts/ipc-channels");
      const bridge = makeBridge();
      mgmt.registerHostManagementIpc(bridge as never);
      const deferred = {
        kind: "deferred" as const,
        message: HOST_UNINSTALL_HOST_BUSY_MESSAGE,
      };
      bridge.options.hostController.uninstallHostResult = deferred;
      bridge.options.hostController.removeTraycerResult = deferred;

      const result = await bridge.handlers.get(RunnerHostInvoke[channel])!(
        null,
        { all: true },
      );

      expect(result).toEqual({
        kind: "declined",
        message: HOST_UNINSTALL_HOST_BUSY_MESSAGE,
      });
    },
  );
});

// host-controller.test.ts covers the exclusive mutation lane, so progress
// needs no caller ID. host-controller-status-broadcast.test.ts covers fresh
// status reads on progress ticks. The controller clears the mutation on
// settlement, so the broadcaster needs no separate cleanup.
