import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HostStartStatus,
  InstallVersionOk,
  MutationKind,
  MutationLaneStatus,
  MutationOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import type {
  ConvergeReadyVersionPolicy,
  GuardedMutationOutcome,
  HostRespawnMode,
  LifecycleAdmissionBlock,
  LocalHostMutationIntent,
  RemoveTraycerOk,
  UninstallOk,
} from "../../host/host-controller-types";
import {
  AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
  HOST_NOT_SERVICE_RUN_MESSAGE,
} from "../../host/host-controller-types";
import { sandboxHome } from "../../__tests__/sandbox-home";
import { TraycerCliError } from "../../cli/traycer-cli";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import {
  admissionBlockRestartMessage,
  laneBusyRestartMessage,
} from "../host-management-ipc";

const testUserData = vi.hoisted(() => ({ current: "/tmp" }));
const openExternal = vi.hoisted(() => vi.fn());

vi.mock("electron", () => ({
  shell: { openExternal },
  app: {
    getPath: vi.fn(() => testUserData.current),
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

const ALL_MUTATION_KINDS: readonly MutationKind[] = [
  "ensure",
  "apply",
  "activate",
  "install",
  "register",
  "deregister",
  "refreshService",
  "respawn",
  "recoverIfDown",
  "freePortAndRestart",
  "uninstallHost",
  "removeTraycer",
  "stopHost",
];

describe("laneBusyRestartMessage", () => {
  it("returns a non-empty message for every MutationKind", () => {
    for (const kind of ALL_MUTATION_KINDS) {
      expect(laneBusyRestartMessage(kind).length).toBeGreaterThan(0);
    }
  });

  it("groups kinds by the operation the watcher should wait for", () => {
    const installing =
      "Traycer is installing an update on this host. Restart it once that finishes.";
    const service =
      "Traycer is changing this host's background service. Restart it once that finishes.";
    const removing =
      "Traycer is removing this host. There is nothing to restart until that finishes.";
    const restarting = "This host is already restarting.";
    expect(laneBusyRestartMessage("install")).toBe(installing);
    expect(laneBusyRestartMessage("apply")).toBe(installing);
    expect(laneBusyRestartMessage("activate")).toBe(installing);
    expect(laneBusyRestartMessage("ensure")).toBe(installing);
    expect(laneBusyRestartMessage("register")).toBe(service);
    expect(laneBusyRestartMessage("deregister")).toBe(service);
    // `refreshService` ("host service refresh") groups with the other
    // service-definition mutations, not with update work.
    expect(laneBusyRestartMessage("refreshService")).toBe(service);
    expect(laneBusyRestartMessage("uninstallHost")).toBe(removing);
    expect(laneBusyRestartMessage("removeTraycer")).toBe(removing);
    expect(laneBusyRestartMessage("respawn")).toBe(restarting);
    expect(laneBusyRestartMessage("recoverIfDown")).toBe(restarting);
    expect(laneBusyRestartMessage("freePortAndRestart")).toBe(restarting);
  });
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
let workHome: string;

function beginSandbox(): void {
  workHome = mkdtempSync(join(tmpdir(), "traycer-maintenance-ipc-"));
  sandboxHome(workHome);
  testUserData.current = join(workHome, "userData");
  mkdirSync(testUserData.current, { recursive: true });
  vi.resetModules();
}

function endSandbox(): void {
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
  rmSync(workHome, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.doUnmock("../../cli/traycer-cli");
}

const bundledCliCalls: string[][] = [];

type CliErrorCtor = typeof TraycerCliError;

function installFakeCli(
  run: (args: readonly string[], CliError: CliErrorCtor) => Promise<unknown>,
): void {
  bundledCliCalls.length = 0;
  vi.doMock("../../cli/traycer-cli", async () => {
    const actual = await vi.importActual<
      typeof import("../../cli/traycer-cli")
    >("../../cli/traycer-cli");
    const runJson = (args: readonly string[]) => {
      bundledCliCalls.push([...args]);
      return run(args, actual.TraycerCliError);
    };
    return {
      ...actual,
      // Both the maintenance projections and `traycerHostAvailable` have to
      // see the same throw so a test can pin that the two lanes now DIVERGE
      // on `E_HOST_VERIFY_FAILED`.
      runBundledTraycerCliJson: vi.fn(runJson),
      runTraycerCliJson: vi.fn(runJson),
    };
  });
}

function resolveWith(
  result: unknown,
): (args: readonly string[], _cliError: CliErrorCtor) => Promise<unknown> {
  return () => Promise.resolve(result);
}

interface HandlerBridge {
  readonly handlers: Map<
    string,
    (event: unknown, raw: unknown) => Promise<unknown>
  >;
  // Registration parks the idle-restart monitor's teardown here.
  readonly disposeFns: Array<() => void>;
  handleInvoke(
    channel: string,
    handler: (event: unknown, raw: unknown) => unknown | Promise<unknown>,
  ): void;
  readonly options: {
    readonly host: {
      readonly reloadSnapshotFromDisk: () => Promise<null>;
      readonly getSnapshot: () => { readonly version: string };
      readonly identityEnrollmentFile: string;
      readonly pidMetadataFile: string;
    };
    readonly hostController: {
      lifecycleAdmissionBlock: LifecycleAdmissionBlock | null;
      getHostStartStatus?: () => Promise<HostStartStatus | null>;
      getStatus: () => Promise<{ readonly updateReady: boolean }>;
      installVersion: (
        version: string,
        force: boolean,
      ) => Promise<MutationOutcome<InstallVersionOk>>;
      respawn: (
        intent: LocalHostMutationIntent,
        mode: HostRespawnMode,
      ) => Promise<GuardedMutationOutcome<{ readonly activated: boolean }>>;
      convergeReady: (
        force: boolean,
        intent: LocalHostMutationIntent,
        versionPolicy: ConvergeReadyVersionPolicy,
      ) => Promise<GuardedMutationOutcome<null>>;
      registerService: (
        intent: LocalHostMutationIntent,
      ) => Promise<GuardedMutationOutcome<null>>;
      refreshServiceDefinition: () => Promise<
        MutationOutcome<{
          readonly result: "not-registered" | "current" | "refreshed";
          readonly appliesAt: "next-start" | "next-login" | null;
        }>
      >;
      freePortAndRestart: (
        pid: number | undefined,
        port: number | undefined,
        intent: LocalHostMutationIntent,
      ) => Promise<GuardedMutationOutcome<{ readonly activated: boolean }>>;
      removeTraycer: () => Promise<MutationOutcome<RemoveTraycerOk>>;
      uninstallHost: (all: boolean) => Promise<MutationOutcome<UninstallOk>>;
    };
  };
}

function makeBridge(): HandlerBridge {
  const handlers = new Map<
    string,
    (event: unknown, raw: unknown) => Promise<unknown>
  >();
  return {
    handlers,
    disposeFns: [],
    options: {
      host: {
        reloadSnapshotFromDisk: () => Promise.resolve(null),
        getSnapshot: () => ({ version: "1.1.11" }),
        identityEnrollmentFile: join(workHome, "identity", "enrollment.json"),
        pidMetadataFile: join(workHome, "pid.json"),
      },
      hostController: {
        lifecycleAdmissionBlock: null,
        getStatus: () => Promise.resolve({ updateReady: false }),
        installVersion: () =>
          Promise.resolve({
            kind: "ok" as const,
            value: { installedVersion: "1.2.0", runningActivated: true },
          }),
        respawn: () =>
          Promise.resolve({
            kind: "ok" as const,
            value: { activated: true },
          }),
        convergeReady: () =>
          Promise.resolve({ kind: "ok" as const, value: null }),
        registerService: () =>
          Promise.resolve({ kind: "ok" as const, value: null }),
        refreshServiceDefinition: () =>
          Promise.resolve({
            kind: "ok" as const,
            value: { result: "current" as const, appliesAt: null },
          }),
        freePortAndRestart: () =>
          Promise.resolve({
            kind: "ok" as const,
            value: { activated: true },
          }),
        removeTraycer: () =>
          Promise.resolve({
            kind: "ok" as const,
            value: {
              removedHost: true,
              deregisteredService: true,
              serviceRegistrationRetained: null,
              serviceWarning: null,
              removedLoginItem: true,
            },
          }),
        uninstallHost: () =>
          Promise.resolve({
            kind: "ok" as const,
            value: {
              removedInstallDir: true,
              deregisteredService: true,
              serviceRegistrationRetained: null,
              serviceWarning: null,
            },
          }),
      },
    },
    handleInvoke(channel, handler) {
      handlers.set(channel, async (event, raw) => handler(event, raw));
    },
  };
}

function realShapedAvailablePayload(): unknown {
  return {
    platformKey: "darwin-arm64",
    manifestUrl: "https://example.invalid/manifest.json",
    manifest: {
      schemaVersion: 1,
      generatedAt: "2026-08-12T00:00:00Z",
      latest: "1.2.0",
      versions: [
        {
          version: "1.2.0",
          releasedAt: "2026-08-12T00:00:00Z",
          releaseNotesUrl: "https://example.invalid/notes",
          yanked: false,
          deprecationReason: null,
          requiredCliVersion: "1.4.0",
          platforms: {
            "darwin-arm64": {
              available: true,
              unavailableReason: null,
              url: "https://example.invalid/host.tar.gz",
              sizeBytes: 1024,
              sha256: "a".repeat(64),
              signatureUrl: "https://example.invalid/host.tar.gz.minisig",
              signatureAlgorithm: "minisign",
              publicKeyId: "key-1",
            },
          },
        },
      ],
    },
  };
}

describe("restartHostIfIdle IPC", () => {
  beforeEach(beginSandbox);
  afterEach(endSandbox);

  async function registerRestartIfIdleHandler(
    bridge: HandlerBridge,
  ): Promise<(event: unknown, raw: unknown) => Promise<unknown>> {
    installFakeCli(resolveWith({}));
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    mgmt.registerHostManagementIpc(bridge as never);
    const handler = bridge.handlers.get(
      RunnerHostInvoke.traycerHostRestartIfIdle,
    );
    if (handler === undefined) {
      throw new Error("expected restartHostIfIdle handler");
    }
    return handler;
  }

  it("returns declined when the mutation lane is occupied, without calling respawn", async () => {
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.lifecycleAdmissionBlock = {
      kind: "mutation",
      lane: {
        kind: "install",
        progress: null,
        startedAt: "2026-08-12T00:00:00Z",
      },
    };
    bridge.options.hostController.respawn = respawn;
    const handler = await registerRestartIfIdleHandler(bridge);

    await expect(handler(null, null)).resolves.toEqual({
      kind: "declined",
      message: laneBusyRestartMessage("install"),
    });
    expect(respawn).not.toHaveBeenCalled();
  });

  it("calls respawn when nothing blocks admission and maps an ok outcome to restarted", async () => {
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.lifecycleAdmissionBlock = null;
    bridge.options.hostController.respawn = respawn;
    const handler = await registerRestartIfIdleHandler(bridge);

    await expect(handler(null, null)).resolves.toEqual({
      kind: "restarted",
    });
    expect(respawn).toHaveBeenCalledTimes(1);
  });

  it("reads admission before submitting — occupying the lane inside respawn still dispatches", async () => {
    const bridge = makeBridge();
    const occupied: { current: MutationLaneStatus | null } = {
      current: null,
    };
    const respawn = vi.fn(() => {
      occupied.current = {
        kind: "respawn",
        progress: null,
        startedAt: "2026-08-12T00:00:00Z",
      };
      bridge.options.hostController.lifecycleAdmissionBlock =
        occupied.current === null
          ? null
          : { kind: "mutation", lane: occupied.current };
      return Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      });
    });
    bridge.options.hostController.respawn = respawn;
    const handler = await registerRestartIfIdleHandler(bridge);

    await expect(handler(null, null)).resolves.toEqual({
      kind: "restarted",
    });
    expect(respawn).toHaveBeenCalledTimes(1);
    if (occupied.current === null) {
      throw new Error("expected respawn to occupy the mutation lane");
    }
    expect(occupied.current.kind).toBe("respawn");
  });
});

const HOST_CHANGED_MESSAGE =
  "This computer's host changed while that was open. Reopen Settings and try again.";
const HOST_UNVERIFIED_MESSAGE =
  "This computer's host can't confirm its identity right now. Try again in a moment.";
const LOGIN_ITEM_REFRESH_MESSAGE =
  "Traycer is refreshing this host's background service registration. Try again once that finishes.";
const LIVE_HOST_ID = "host-local";
const OTHER_HOST_ID = "host-other";

function writeEnrollment(hostId: string): void {
  const dir = join(workHome, "identity");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "enrollment.json"), JSON.stringify({ hostId }));
}

function writeMalformedEnrollment(): void {
  const dir = join(workHome, "identity");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "enrollment.json"), "{not-json");
}

function writePid(hostId: string): void {
  writeFileSync(
    join(workHome, "pid.json"),
    JSON.stringify({
      hostId,
      websocketUrl: "ws://127.0.0.1:1/rpc",
      version: "1.1.11",
      pid: 42,
    }),
  );
}

function occupyLaneOnIdentityFileAccess(bridge: HandlerBridge): void {
  const path = bridge.options.host.identityEnrollmentFile;
  Object.defineProperty(bridge.options.host, "identityEnrollmentFile", {
    configurable: true,
    enumerable: true,
    get() {
      bridge.options.hostController.lifecycleAdmissionBlock = {
        kind: "mutation",
        lane: {
          kind: "install",
          progress: null,
          startedAt: "2026-08-12T00:00:00Z",
        },
      };
      return path;
    },
  });
}

describe("maintenance identity + doctorRepairIfIdle IPC", () => {
  beforeEach(beginSandbox);
  afterEach(endSandbox);

  async function registerHandler(
    bridge: HandlerBridge,
    channel: string,
  ): Promise<(event: unknown, raw: unknown) => Promise<unknown>> {
    installFakeCli(resolveWith({}));
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    mgmt.registerHostManagementIpc(bridge as never);
    const handler = bridge.handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`expected handler for ${channel}`);
    }
    return handler;
  }

  it("opens the fixed Login Items pane only on fresh approval evidence", async () => {
    const bridge = makeBridge();
    const open = await registerHandler(
      bridge,
      RunnerHostInvoke.traycerHostOpenLoginItems,
    );
    const status: HostStartStatus = {
      state: "stopped",
      installGeneration: "install-generation-a",
      reason: "enabled-without-job",
      installedVersion: "1.7.0",
      details: null,
      fallbackDisabled: true,
    };
    bridge.options.hostController.getHostStartStatus = async () => status;
    await expect(open(null, null)).rejects.toThrow();
    expect(openExternal).not.toHaveBeenCalled();
    bridge.options.hostController.getHostStartStatus = async () => ({
      ...status,
      reason: "requires-approval",
      fallbackDisabled: false,
    });
    await open(null, "https://example.com");
    expect(openExternal).toHaveBeenCalledWith(
      "x-apple.systempreferences:com.apple.LoginItems-Settings.extension",
    );
  });

  it("guards stopped-host consent with identity and atomic lane admission", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const bridge = makeBridge();
    const respawn = vi.spyOn(bridge.options.hostController, "respawn");
    const start = await registerHandler(
      bridge,
      RunnerHostInvoke.traycerHostStartStopped,
    );
    const input = {
      expectedHostId: LIVE_HOST_ID,
      expectedInstallGeneration: "install-generation-a",
      enableFallback: true,
    };
    await expect(
      start(null, { ...input, enableFallback: "true" }),
    ).rejects.toThrow();
    await expect(
      start(null, { expectedHostId: LIVE_HOST_ID, enableFallback: true }),
    ).rejects.toThrow();
    expect(respawn).not.toHaveBeenCalled();
    await expect(
      start(null, { ...input, expectedHostId: OTHER_HOST_ID }),
    ).resolves.toMatchObject({ kind: "declined" });
    expect(respawn).not.toHaveBeenCalled();
    await expect(start(null, input)).resolves.toEqual({ kind: "restarted" });
    expect(respawn).toHaveBeenCalledWith(
      expect.objectContaining({ targetHostId: LIVE_HOST_ID }),
      {
        kind: "enable-fallback",
        expectedInstallGeneration: "install-generation-a",
      },
    );
    occupyLaneOnIdentityFileAccess(bridge);
    await expect(
      start(null, { ...input, enableFallback: false }),
    ).resolves.toMatchObject({ kind: "declined" });
    expect(respawn).toHaveBeenCalledTimes(1);
  });

  it("refuses a mismatched host on every maintenance write, without doing the work", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const registerService = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.respawn = respawn;
    bridge.options.hostController.convergeReady = convergeReady;
    bridge.options.hostController.registerService = registerService;

    const restart = await registerHandler(
      bridge,
      invoke.traycerHostRestartIfIdle,
    );
    const repair = bridge.handlers.get(invoke.traycerDoctorRepairIfIdle);
    if (repair === undefined) {
      throw new Error("expected repair handler");
    }

    const mismatched = { expectedHostId: OTHER_HOST_ID };
    await expect(restart(null, mismatched)).resolves.toEqual({
      kind: "declined",
      message: HOST_CHANGED_MESSAGE,
    });
    await expect(
      repair(null, { repair: "converge-ready", ...mismatched }),
    ).resolves.toEqual({
      kind: "host-changed",
      message: HOST_CHANGED_MESSAGE,
    });

    expect(bundledCliCalls).toEqual([]);
    expect(respawn).not.toHaveBeenCalled();
    expect(convergeReady).not.toHaveBeenCalled();
    expect(registerService).not.toHaveBeenCalled();
  });

  it("treats a null live id as not a change, so a repair still runs", async () => {
    const invoke = RunnerHostInvoke;
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.respawn = respawn;
    const restart = await registerHandler(
      bridge,
      invoke.traycerHostRestartIfIdle,
    );

    await expect(
      restart(null, { expectedHostId: OTHER_HOST_ID }),
    ).resolves.toEqual({ kind: "restarted" });
    expect(respawn).toHaveBeenCalledTimes(1);
  });

  it("refuses when the enrollment record exists but is unreadable, without dispatching", async () => {
    // Discriminator: the old fence treated unusable enrollment as "no
    // change" and submitted. A pid file naming another host must not leak
    // through either — that would refuse with the *changed* message.
    writeMalformedEnrollment();
    writePid(OTHER_HOST_ID);
    const invoke = RunnerHostInvoke;
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.respawn = respawn;
    bridge.options.hostController.convergeReady = convergeReady;
    const restart = await registerHandler(
      bridge,
      invoke.traycerHostRestartIfIdle,
    );
    const repair = bridge.handlers.get(invoke.traycerDoctorRepairIfIdle);
    if (repair === undefined) {
      throw new Error("expected repair handler");
    }

    const payload = { expectedHostId: LIVE_HOST_ID };
    await expect(restart(null, payload)).resolves.toEqual({
      kind: "declined",
      message: HOST_UNVERIFIED_MESSAGE,
    });
    await expect(
      repair(null, { repair: "converge-ready", ...payload }),
    ).resolves.toEqual({
      kind: "host-changed",
      message: HOST_UNVERIFIED_MESSAGE,
    });
    expect(respawn).not.toHaveBeenCalled();
    expect(convergeReady).not.toHaveBeenCalled();
    expect(bundledCliCalls).toEqual([]);
  });

  it("refuses when enrollment is absent and pid.json names a different host", async () => {
    writePid(OTHER_HOST_ID);
    const invoke = RunnerHostInvoke;
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.respawn = respawn;
    const restart = await registerHandler(
      bridge,
      invoke.traycerHostRestartIfIdle,
    );

    await expect(
      restart(null, { expectedHostId: LIVE_HOST_ID }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_CHANGED_MESSAGE,
    });
    expect(respawn).not.toHaveBeenCalled();
  });

  it("refuses watched writes during a login-item-refresh admission block", async () => {
    expect(admissionBlockRestartMessage({ kind: "login-item-refresh" })).toBe(
      LOGIN_ITEM_REFRESH_MESSAGE,
    );
    const invoke = RunnerHostInvoke;
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.lifecycleAdmissionBlock = {
      kind: "login-item-refresh",
    };
    bridge.options.hostController.respawn = respawn;
    bridge.options.hostController.convergeReady = convergeReady;
    const restart = await registerHandler(
      bridge,
      invoke.traycerHostRestartIfIdle,
    );
    const repair = bridge.handlers.get(invoke.traycerDoctorRepairIfIdle);
    if (repair === undefined) {
      throw new Error("expected repair handler");
    }

    await expect(
      restart(null, { expectedHostId: LIVE_HOST_ID }),
    ).resolves.toEqual({
      kind: "declined",
      message: LOGIN_ITEM_REFRESH_MESSAGE,
    });
    await expect(
      repair(null, {
        repair: "converge-ready",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "lane-busy",
      message: LOGIN_ITEM_REFRESH_MESSAGE,
    });
    expect(respawn).not.toHaveBeenCalled();
    expect(convergeReady).not.toHaveBeenCalled();
  });

  it("runDoctorRepairIfIdle returns lane-busy when occupied, without calling either controller", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const registerService = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.lifecycleAdmissionBlock = {
      kind: "mutation",
      lane: {
        kind: "install",
        progress: null,
        startedAt: "2026-08-12T00:00:00Z",
      },
    };
    bridge.options.hostController.convergeReady = convergeReady;
    bridge.options.hostController.registerService = registerService;
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairIfIdle,
    );

    await expect(
      handler(null, {
        repair: "converge-ready",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "lane-busy",
      message: laneBusyRestartMessage("install"),
    });
    await expect(
      handler(null, {
        repair: "register-service",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "lane-busy",
      message: laneBusyRestartMessage("install"),
    });
    expect(convergeReady).not.toHaveBeenCalled();
    expect(registerService).not.toHaveBeenCalled();
  });

  it("runDoctorRepairIfIdle dispatches convergeReady for converge-ready and registerService for register-service", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const convergeReady = vi.fn((force: boolean) => {
      expect(force).toBe(false);
      return Promise.resolve({ kind: "ok" as const, value: null });
    });
    const registerService = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.convergeReady = convergeReady;
    bridge.options.hostController.registerService = registerService;
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairIfIdle,
    );

    await expect(
      handler(null, {
        repair: "converge-ready",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "dispatched",
      outcome: { kind: "ok", value: null },
    });
    expect(convergeReady).toHaveBeenCalledTimes(1);
    expect(registerService).not.toHaveBeenCalled();

    await expect(
      handler(null, {
        repair: "register-service",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "dispatched",
      outcome: { kind: "ok", value: null },
    });
    expect(registerService).toHaveBeenCalledTimes(1);
  });

  // `converge-ready` (Doctor's liveness-only repair) must map to
  // `keep-installed`, and `converge-latest` ("Install host" - the ONE
  // explicit, version-seeking repair) must map to `pinned-minimum` -
  // `convergeVersionPolicyForRepair`'s whole job.
  it("runDoctorRepairIfIdle maps converge-ready to keep-installed and converge-latest to pinned-minimum", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const convergeReady = vi.fn(
      (
        _force: boolean,
        _intent: LocalHostMutationIntent,
        _versionPolicy: ConvergeReadyVersionPolicy,
      ) => Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.convergeReady = convergeReady;
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairIfIdle,
    );

    await handler(null, {
      repair: "converge-ready",
      expectedHostId: LIVE_HOST_ID,
    });
    expect(convergeReady.mock.calls[0]?.[2]).toBe("keep-installed");

    await handler(null, {
      repair: "converge-latest",
      expectedHostId: LIVE_HOST_ID,
    });
    expect(convergeReady.mock.calls[1]?.[2]).toBe("pinned-minimum");
  });

  it("runDoctorRepairIfIdle surfaces a non-ok controller outcome as dispatched, not thrown", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    bridge.options.hostController.convergeReady = () =>
      Promise.resolve({
        kind: "failed" as const,
        message: "converge failed",
        errorCode: null,
      });
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairIfIdle,
    );

    await expect(
      handler(null, {
        repair: "converge-ready",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "dispatched",
      outcome: {
        kind: "failed",
        message: "converge failed",
        errorCode: null,
      },
    });
  });

  it("runDoctorRepairIfIdle rejects an unknown repair without touching the lane", async () => {
    const invoke = RunnerHostInvoke;
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.convergeReady = convergeReady;
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairIfIdle,
    );

    await expect(
      handler(null, { repair: "free-port", expectedHostId: LIVE_HOST_ID }),
    ).rejects.toThrow("Unknown doctor repair: free-port");
    expect(convergeReady).not.toHaveBeenCalled();
  });

  it("traycerHostLogs throws on a mismatched expectedHostId and never shells the CLI", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const logs = await registerHandler(bridge, invoke.traycerHostLogs);

    await expect(
      logs(null, { tailLines: 50, expectedHostId: OTHER_HOST_ID }),
    ).rejects.toThrow(HOST_CHANGED_MESSAGE);
    expect(bundledCliCalls).toEqual([]);
  });

  it("traycerHostLogs refuses when the enrollment record exists but is unreadable, without shelling the CLI", async () => {
    // Discriminator: round 7 treated unusable enrollment as "no change".
    writeMalformedEnrollment();
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const logs = await registerHandler(bridge, invoke.traycerHostLogs);

    await expect(
      logs(null, { tailLines: 50, expectedHostId: LIVE_HOST_ID }),
    ).rejects.toThrow(HOST_UNVERIFIED_MESSAGE);
    expect(bundledCliCalls).toEqual([]);
  });

  it("traycerHostLogs returns the tail when expectedHostId matches the enrolled host", async () => {
    writeEnrollment(LIVE_HOST_ID);
    installFakeCli(
      resolveWith({ path: "/tmp/host.log", tail: "matching-host-line" }),
    );
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const logs = bridge.handlers.get(invoke.traycerHostLogs);
    if (logs === undefined) {
      throw new Error("expected traycerHostLogs handler");
    }

    await expect(
      logs(null, { tailLines: 50, expectedHostId: LIVE_HOST_ID }),
    ).resolves.toEqual({
      path: "/tmp/host.log",
      tail: "matching-host-line",
    });
    expect(bundledCliCalls).toEqual([
      ["host", "logs", "--tail", "50", "--json"],
    ]);
  });

  it("freePortAndRestartIfIdle returns lane-busy when occupied and never calls the controller", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const freePortAndRestart = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const bridge = makeBridge();
    const occupied: LifecycleAdmissionBlock = {
      kind: "mutation",
      lane: {
        kind: "install",
        progress: null,
        startedAt: "2026-08-12T00:00:00Z",
      },
    };
    bridge.options.hostController.lifecycleAdmissionBlock = occupied;
    bridge.options.hostController.freePortAndRestart = freePortAndRestart;
    const handler = await registerHandler(
      bridge,
      invoke.traycerFreePortAndRestartIfIdle,
    );

    await expect(
      handler(null, {
        port: 8765,
        pid: 4242,
        processName: "node",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "lane-busy",
      message: admissionBlockRestartMessage(occupied),
    });
    expect(freePortAndRestart).not.toHaveBeenCalled();
  });

  it("freePortAndRestartIfIdle returns host-changed on a mismatched id and never calls the controller", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const freePortAndRestart = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.freePortAndRestart = freePortAndRestart;
    const handler = await registerHandler(
      bridge,
      invoke.traycerFreePortAndRestartIfIdle,
    );

    await expect(
      handler(null, {
        port: 8765,
        pid: 4242,
        processName: "node",
        expectedHostId: OTHER_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "host-changed",
      message: HOST_CHANGED_MESSAGE,
    });
    expect(freePortAndRestart).not.toHaveBeenCalled();
  });

  it("freePortAndRestartIfIdle dispatches when idle and the expected host still matches", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const freePortAndRestart = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.freePortAndRestart = freePortAndRestart;
    const handler = await registerHandler(
      bridge,
      invoke.traycerFreePortAndRestartIfIdle,
    );

    await expect(
      handler(null, {
        port: 8765,
        pid: 4242,
        processName: "node",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "dispatched",
      outcome: { kind: "ok", value: null },
    });
    expect(freePortAndRestart).toHaveBeenCalledTimes(1);
  });
  it("queued converge-ready hands the controller a user-repair intent", async () => {
    // The sentinel clear and the identity re-ask BOTH moved into the
    // controller (`admitReprovision`), because this route queues: doing
    // either one here would prove something about a moment minutes before
    // the mutation runs. What the HANDLER still owes is a correctly built
    // intent, so that is what this pins — and, below, that its guard really
    // answers the identity question rather than being a stub.
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );
    const convergeReady = vi.fn(
      (_force: boolean, _intent: LocalHostMutationIntent) =>
        Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const registerService = vi.fn((_intent: LocalHostMutationIntent) =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const respawn = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: { activated: true } }),
    );
    bridge.options.hostController.convergeReady = convergeReady;
    bridge.options.hostController.registerService = registerService;
    bridge.options.hostController.respawn = respawn;

    await expect(
      handler(null, {
        repair: "converge-ready",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({ kind: "applied" });
    expect(convergeReady).toHaveBeenCalledTimes(1);
    expect(registerService).not.toHaveBeenCalled();
    expect(respawn).not.toHaveBeenCalled();

    const [force, intent] = convergeReady.mock.calls[0] ?? [];
    expect(force).toBe(false);
    if (intent?.kind !== "user-repair") {
      throw new Error("expected a user-repair intent");
    }
    // The guard is the whole point of the intent, so exercise it rather than
    // trusting its shape: matching identity proceeds...
    await expect(intent.guard()).resolves.toEqual({ kind: "proceed" });
    // ...and a host swapped underneath it abandons, which is the case the
    // pre-enqueue check structurally cannot see.
    writeEnrollment("some-other-host");
    await expect(intent.guard()).resolves.toEqual({
      kind: "abandon",
      message: expect.stringContaining("host changed"),
    });
  });

  it("queued converge-ready maps to keep-installed and queued converge-latest maps to pinned-minimum", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );
    const convergeReady = vi.fn(
      (
        _force: boolean,
        _intent: LocalHostMutationIntent,
        _versionPolicy: ConvergeReadyVersionPolicy,
      ) => Promise.resolve({ kind: "ok" as const, value: null }),
    );
    bridge.options.hostController.convergeReady = convergeReady;

    await handler(null, {
      repair: "converge-ready",
      expectedHostId: LIVE_HOST_ID,
    });
    expect(convergeReady.mock.calls[0]?.[2]).toBe("keep-installed");

    await handler(null, {
      repair: "converge-latest",
      expectedHostId: LIVE_HOST_ID,
    });
    expect(convergeReady.mock.calls[1]?.[2]).toBe("pinned-minimum");
  });

  it("queued restart hands the controller a user-repair intent", async () => {
    // The third sibling. A restart queues exactly like converge/register, so
    // a pre-enqueue check alone proves nothing about the host a zero-argument
    // respawn would eventually force-restart — the identity question has to
    // ride the intent to the head of the lane.
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );
    const respawn = vi.fn(
      (_intent: LocalHostMutationIntent, _mode: HostRespawnMode) =>
        Promise.resolve({ kind: "ok" as const, value: { activated: true } }),
    );
    bridge.options.hostController.respawn = respawn;

    await expect(
      handler(null, { repair: "restart", expectedHostId: LIVE_HOST_ID }),
    ).resolves.toEqual({ kind: "applied" });
    expect(respawn).toHaveBeenCalledTimes(1);
    // A queued restart is admitted through the same user-repair intent as a
    // confirmed Force restart, so it must pass the controller "force" too -
    // the fake here ignores mode entirely, so a flipped call site would
    // stay invisible without this assertion.
    expect(respawn.mock.calls[0]?.[1]).toBe("force");

    const [intent] = respawn.mock.calls[0] ?? [];
    if (intent?.kind !== "user-repair") {
      throw new Error("expected a user-repair intent");
    }
    await expect(intent.guard()).resolves.toEqual({ kind: "proceed" });
    writeEnrollment("some-other-host");
    await expect(intent.guard()).resolves.toEqual({
      kind: "abandon",
      message: expect.stringContaining("host changed"),
    });
  });

  it("the watched restart passes a user-repair intent and reports a late refusal as declined", async () => {
    // `traycerHostRestartIfIdle` is admitted only against an empty lane, but
    // admission-to-execution still crosses a microtask boundary, so the
    // guard re-asks the identity question at the head of the lane and its
    // refusal renders as the same `declined` the pre-submit check resolves.
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const handler = await registerHandler(
      bridge,
      invoke.traycerHostRestartIfIdle,
    );
    bridge.options.hostController.respawn = async (
      intent: LocalHostMutationIntent,
    ) => {
      if (intent.kind !== "user-repair")
        throw new Error("expected user-repair");
      writeEnrollment("some-other-host");
      const verdict = await intent.guard();
      return verdict.kind === "abandon"
        ? { kind: "abandoned" as const, message: verdict.message }
        : { kind: "ok" as const, value: { activated: true } };
    };

    await expect(
      handler(null, { expectedHostId: LIVE_HOST_ID }),
    ).resolves.toEqual({
      kind: "declined",
      message: expect.stringContaining("host changed"),
    });
  });

  it("watched repair hands the controller a user-repair intent too", async () => {
    // The twin. `traycerDoctorRepairIfIdle` cannot clear the sentinel itself
    // without putting an await between its lane test and its submit, so it
    // routes the same intent — which is what stops the two arms from drifting
    // apart again.
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairIfIdle,
    );
    const convergeReady = vi.fn(
      (_force: boolean, _intent: LocalHostMutationIntent) =>
        Promise.resolve({ kind: "ok" as const, value: null }),
    );
    bridge.options.hostController.convergeReady = convergeReady;

    await expect(
      handler(null, {
        repair: "converge-ready",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({
      kind: "dispatched",
      outcome: { kind: "ok", value: null },
    });
    const [force, intent] = convergeReady.mock.calls[0] ?? [];
    expect(force).toBe(false);
    if (intent?.kind !== "user-repair") {
      throw new Error("expected a user-repair intent");
    }
    await expect(intent.guard()).resolves.toEqual({ kind: "proceed" });
  });

  it("queued restart does not clear the removal sentinel", async () => {
    // A restart is not a reprovision; its own removed-by-user deferral
    // must stay. Fails if someone later clears for all three repairs.
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );
    const removal = await import("../../host/host-removal-state");
    await removal.markHostRemovedByUser();
    expect(await removal.isHostRemovedByUser()).toBe(true);

    const respawn = vi.fn(async () => {
      expect(await removal.isHostRemovedByUser()).toBe(true);
      return {
        kind: "ok" as const,
        value: { activated: true },
      };
    });
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const registerService = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    bridge.options.hostController.respawn = respawn;
    bridge.options.hostController.convergeReady = convergeReady;
    bridge.options.hostController.registerService = registerService;

    await expect(
      handler(null, { repair: "restart", expectedHostId: LIVE_HOST_ID }),
    ).resolves.toEqual({ kind: "applied" });
    expect(respawn).toHaveBeenCalledTimes(1);
    expect(convergeReady).not.toHaveBeenCalled();
    expect(registerService).not.toHaveBeenCalled();
    expect(await removal.isHostRemovedByUser()).toBe(true);
  });

  it("queued repair identity mismatch declines without dispatching any controller", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const registerService = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const refreshServiceDefinition = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { result: "current" as const, appliesAt: null },
      }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.convergeReady = convergeReady;
    bridge.options.hostController.registerService = registerService;
    bridge.options.hostController.respawn = respawn;
    bridge.options.hostController.refreshServiceDefinition =
      refreshServiceDefinition;
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );
    const mismatched = { expectedHostId: OTHER_HOST_ID };

    await expect(
      handler(null, { repair: "converge-ready", ...mismatched }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_CHANGED_MESSAGE,
    });
    await expect(
      handler(null, { repair: "register-service", ...mismatched }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_CHANGED_MESSAGE,
    });
    await expect(
      handler(null, { repair: "restart", ...mismatched }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_CHANGED_MESSAGE,
    });
    // refresh-service is refused the same way, before any refresh call.
    await expect(
      handler(null, { repair: "refresh-service", ...mismatched }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_CHANGED_MESSAGE,
    });
    expect(convergeReady).not.toHaveBeenCalled();
    expect(registerService).not.toHaveBeenCalled();
    expect(respawn).not.toHaveBeenCalled();
    expect(refreshServiceDefinition).not.toHaveBeenCalled();
  });

  it("queued repair unverifiable enrollment declines without dispatching any controller", async () => {
    writeMalformedEnrollment();
    const invoke = RunnerHostInvoke;
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const registerService = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const respawn = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { activated: true },
      }),
    );
    const refreshServiceDefinition = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: { result: "current" as const, appliesAt: null },
      }),
    );
    const bridge = makeBridge();
    bridge.options.hostController.convergeReady = convergeReady;
    bridge.options.hostController.registerService = registerService;
    bridge.options.hostController.respawn = respawn;
    bridge.options.hostController.refreshServiceDefinition =
      refreshServiceDefinition;
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );
    const payload = { expectedHostId: LIVE_HOST_ID };

    await expect(
      handler(null, { repair: "converge-ready", ...payload }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_UNVERIFIED_MESSAGE,
    });
    await expect(
      handler(null, { repair: "register-service", ...payload }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_UNVERIFIED_MESSAGE,
    });
    await expect(
      handler(null, { repair: "restart", ...payload }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_UNVERIFIED_MESSAGE,
    });
    // Same unverifiable-enrollment refusal, before any refresh call.
    await expect(
      handler(null, { repair: "refresh-service", ...payload }),
    ).resolves.toEqual({
      kind: "declined",
      message: HOST_UNVERIFIED_MESSAGE,
    });
    expect(convergeReady).not.toHaveBeenCalled();
    expect(registerService).not.toHaveBeenCalled();
    expect(respawn).not.toHaveBeenCalled();
    expect(refreshServiceDefinition).not.toHaveBeenCalled();
  });

  it("queued converge-ready and register-service reject a non-ok controller outcome", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    bridge.options.hostController.convergeReady = vi.fn(() =>
      Promise.resolve({
        kind: "failed" as const,
        message: "converge failed",
        errorCode: null,
      }),
    );
    bridge.options.hostController.registerService = vi.fn(() =>
      Promise.resolve({
        kind: "failed" as const,
        message: "register failed",
        errorCode: null,
      }),
    );
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );

    await expect(
      handler(null, {
        repair: "converge-ready",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).rejects.toThrow("converge failed");
    await expect(
      handler(null, {
        repair: "register-service",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).rejects.toThrow("register failed");
  });

  it("queued restart that the host declines resolves declined with the host's message", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    bridge.options.hostController.respawn = vi.fn(() =>
      Promise.resolve({
        kind: "deferred" as const,
        message: "Another process holds the host lock.",
      }),
    );
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );

    await expect(
      handler(null, { repair: "restart", expectedHostId: LIVE_HOST_ID }),
    ).resolves.toEqual({
      kind: "declined",
      message: "Another process holds the host lock.",
    });
  });

  it("queued refresh-service dispatches hostController.refreshServiceDefinition exactly once, and no other controller mutation", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    const refreshServiceDefinition = vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        value: {
          result: "refreshed" as const,
          appliesAt: "next-start" as const,
        },
      }),
    );
    const convergeReady = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const registerService = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: null }),
    );
    const respawn = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, value: { activated: true } }),
    );
    bridge.options.hostController.refreshServiceDefinition =
      refreshServiceDefinition;
    bridge.options.hostController.convergeReady = convergeReady;
    bridge.options.hostController.registerService = registerService;
    bridge.options.hostController.respawn = respawn;
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );

    await expect(
      handler(null, {
        repair: "refresh-service",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({ kind: "applied" });
    expect(refreshServiceDefinition).toHaveBeenCalledTimes(1);
    expect(convergeReady).not.toHaveBeenCalled();
    expect(registerService).not.toHaveBeenCalled();
    expect(respawn).not.toHaveBeenCalled();
  });

  it("queued refresh-service rejects with the failure message on a non-ok outcome", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    const bridge = makeBridge();
    bridge.options.hostController.refreshServiceDefinition = vi.fn(() =>
      Promise.resolve({
        kind: "failed" as const,
        message: "refresh failed",
        errorCode: null,
      }),
    );
    const handler = await registerHandler(
      bridge,
      invoke.traycerDoctorRepairQueued,
    );

    await expect(
      handler(null, {
        repair: "refresh-service",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).rejects.toThrow("refresh failed");
  });

  describe("queued Doctor repair: a deferral declines, never fails", () => {
    const DEFERRAL_CASES: ReadonlyArray<{
      readonly label: string;
      readonly repair:
        | "converge-ready"
        | "converge-latest"
        | "register-service";
      readonly message: string;
    }> = [
      {
        label: "converge-ready / committed-none deferral",
        repair: "converge-ready",
        message: AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
      },
      {
        label: "converge-ready / terminal-started host deferral",
        repair: "converge-ready",
        message: HOST_NOT_SERVICE_RUN_MESSAGE,
      },
      {
        label: "converge-latest / committed-none deferral",
        repair: "converge-latest",
        message: AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
      },
      {
        label: "converge-latest / terminal-started host deferral",
        repair: "converge-latest",
        message: HOST_NOT_SERVICE_RUN_MESSAGE,
      },
      {
        label: "register-service / committed-none deferral",
        repair: "register-service",
        message: AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
      },
    ];

    it.each(DEFERRAL_CASES)(
      "$label resolves declined, not a rejection",
      async ({ repair, message }) => {
        writeEnrollment(LIVE_HOST_ID);
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        const convergeReady = vi.fn(() =>
          Promise.resolve({ kind: "deferred" as const, message }),
        );
        const registerService = vi.fn(() =>
          Promise.resolve({ kind: "deferred" as const, message }),
        );
        const respawn = vi.fn(() =>
          Promise.resolve({
            kind: "ok" as const,
            value: { activated: true },
          }),
        );
        const refreshServiceDefinition = vi.fn(() =>
          Promise.resolve({
            kind: "ok" as const,
            value: { result: "current" as const, appliesAt: null },
          }),
        );
        bridge.options.hostController.convergeReady = convergeReady;
        bridge.options.hostController.registerService = registerService;
        bridge.options.hostController.respawn = respawn;
        bridge.options.hostController.refreshServiceDefinition =
          refreshServiceDefinition;
        const handler = await registerHandler(
          bridge,
          invoke.traycerDoctorRepairQueued,
        );

        await expect(
          handler(null, { repair, expectedHostId: LIVE_HOST_ID }),
        ).resolves.toEqual({ kind: "declined", message });

        if (repair === "register-service") {
          expect(registerService).toHaveBeenCalledTimes(1);
          expect(convergeReady).not.toHaveBeenCalled();
        } else {
          expect(convergeReady).toHaveBeenCalledTimes(1);
          expect(registerService).not.toHaveBeenCalled();
        }
        expect(respawn).not.toHaveBeenCalled();
        expect(refreshServiceDefinition).not.toHaveBeenCalled();
      },
    );

    it("refresh-service resolves declined, not a rejection, on the controller's lock-contention deferral", async () => {
      writeEnrollment(LIVE_HOST_ID);
      const invoke = RunnerHostInvoke;
      const bridge = makeBridge();
      // `LOCK_BUSY_MESSAGE` in host-controller.ts:180 - module-private, hence
      // the literal here rather than an import.
      const message = "Another Traycer process is managing the host.";
      const refreshServiceDefinition = vi.fn(() =>
        Promise.resolve({ kind: "deferred" as const, message }),
      );
      const convergeReady = vi.fn(() =>
        Promise.resolve({ kind: "ok" as const, value: null }),
      );
      const registerService = vi.fn(() =>
        Promise.resolve({ kind: "ok" as const, value: null }),
      );
      const respawn = vi.fn(() =>
        Promise.resolve({
          kind: "ok" as const,
          value: { activated: true },
        }),
      );
      bridge.options.hostController.refreshServiceDefinition =
        refreshServiceDefinition;
      bridge.options.hostController.convergeReady = convergeReady;
      bridge.options.hostController.registerService = registerService;
      bridge.options.hostController.respawn = respawn;
      const handler = await registerHandler(
        bridge,
        invoke.traycerDoctorRepairQueued,
      );

      await expect(
        handler(null, {
          repair: "refresh-service",
          expectedHostId: LIVE_HOST_ID,
        }),
      ).resolves.toEqual({ kind: "declined", message });
      expect(refreshServiceDefinition).toHaveBeenCalledTimes(1);
      expect(convergeReady).not.toHaveBeenCalled();
      expect(registerService).not.toHaveBeenCalled();
      expect(respawn).not.toHaveBeenCalled();
    });
  });

  // A `deferred` controller outcome is not a failure. Three
  // main-process routes resolve every `deferred` to a typed
  // `{kind: "declined", message}` with the outcome's exact message, never
  // rejecting; every other non-ok outcome still rejects, as today. The
  // success shape also gains a discriminant.
  describe("DECL: uninstall, Remove Traycer and queued free-port resolve a deferral as declined", () => {
    const DEFERRAL_MESSAGES: ReadonlyArray<{
      readonly label: string;
      readonly message: string;
    }> = [
      {
        label: "committed-none deferral",
        message: AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
      },
      {
        label: "terminal-started host deferral",
        message: HOST_NOT_SERVICE_RUN_MESSAGE,
      },
    ];

    describe("Remove Traycer (traycerAppUninstall)", () => {
      it.each(DEFERRAL_MESSAGES)(
        "$label resolves declined, and skips the registry refresh",
        async ({ message }) => {
          const invoke = RunnerHostInvoke;
          const bridge = makeBridge();
          bridge.options.hostController.removeTraycer = vi.fn(() =>
            Promise.resolve({ kind: "deferred" as const, message }),
          );
          const handler = await registerHandler(
            bridge,
            invoke.traycerAppUninstall,
          );

          await expect(handler(null, undefined)).resolves.toEqual({
            kind: "declined",
            message,
          });
          expect(
            bundledCliCalls.some(
              (call) => call[0] === "host" && call[1] === "available",
            ),
          ).toBe(false);
        },
      );

      it("an ok outcome resolves { kind: 'removed', ...the four fields }", async () => {
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        bridge.options.hostController.removeTraycer = () =>
          Promise.resolve({
            kind: "ok" as const,
            value: {
              removedHost: true,
              deregisteredService: true,
              serviceRegistrationRetained: null,
              serviceWarning: null,
              removedLoginItem: true,
            },
          });
        const handler = await registerHandler(
          bridge,
          invoke.traycerAppUninstall,
        );

        await expect(handler(null, undefined)).resolves.toEqual({
          kind: "removed",
          removedHost: true,
          deregisteredService: true,
          serviceRegistrationRetained: null,
          serviceWarning: null,
          removedLoginItem: true,
        });
      });

      it("control: a failed outcome still rejects with its message", async () => {
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        bridge.options.hostController.removeTraycer = () =>
          Promise.resolve({
            kind: "failed" as const,
            message: "uninstall failed",
            errorCode: null,
          });
        const handler = await registerHandler(
          bridge,
          invoke.traycerAppUninstall,
        );

        await expect(handler(null, undefined)).rejects.toThrow(
          "uninstall failed",
        );
      });
    });

    describe("Uninstall host (traycerHostUninstall)", () => {
      it.each(DEFERRAL_MESSAGES)(
        "$label resolves declined",
        async ({ message }) => {
          const invoke = RunnerHostInvoke;
          const bridge = makeBridge();
          bridge.options.hostController.uninstallHost = vi.fn(() =>
            Promise.resolve({ kind: "deferred" as const, message }),
          );
          const handler = await registerHandler(
            bridge,
            invoke.traycerHostUninstall,
          );

          await expect(handler(null, { all: true })).resolves.toEqual({
            kind: "declined",
            message,
          });
        },
      );

      it("an ok outcome resolves { kind: 'uninstalled', ...the three fields }", async () => {
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        bridge.options.hostController.uninstallHost = () =>
          Promise.resolve({
            kind: "ok" as const,
            value: {
              removedInstallDir: true,
              deregisteredService: true,
              serviceRegistrationRetained: null,
              serviceWarning: null,
            },
          });
        const handler = await registerHandler(
          bridge,
          invoke.traycerHostUninstall,
        );

        await expect(handler(null, { all: true })).resolves.toEqual({
          kind: "uninstalled",
          removedInstallDir: true,
          deregisteredService: true,
          serviceRegistrationRetained: null,
          serviceWarning: null,
        });
      });

      it("control: a failed outcome still rejects with its message", async () => {
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        bridge.options.hostController.uninstallHost = () =>
          Promise.resolve({
            kind: "failed" as const,
            message: "uninstall failed",
            errorCode: null,
          });
        const handler = await registerHandler(
          bridge,
          invoke.traycerHostUninstall,
        );

        await expect(handler(null, { all: true })).rejects.toThrow(
          "uninstall failed",
        );
      });
    });

    describe("Queued free-port (traycerFreePortAndRestart)", () => {
      it.each(DEFERRAL_MESSAGES)(
        "$label resolves declined",
        async ({ message }) => {
          writeEnrollment(LIVE_HOST_ID);
          const invoke = RunnerHostInvoke;
          const bridge = makeBridge();
          bridge.options.hostController.freePortAndRestart = vi.fn(() =>
            Promise.resolve({ kind: "deferred" as const, message }),
          );
          const handler = await registerHandler(
            bridge,
            invoke.traycerFreePortAndRestart,
          );

          await expect(
            handler(null, {
              port: 8765,
              pid: 4242,
              processName: "node",
              expectedHostId: LIVE_HOST_ID,
            }),
          ).resolves.toEqual({ kind: "declined", message });
        },
      );

      it("an ok outcome resolves { kind: 'applied', port, pid, processName }", async () => {
        writeEnrollment(LIVE_HOST_ID);
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        bridge.options.hostController.freePortAndRestart = () =>
          Promise.resolve({
            kind: "ok" as const,
            value: { activated: true },
          });
        const handler = await registerHandler(
          bridge,
          invoke.traycerFreePortAndRestart,
        );

        await expect(
          handler(null, {
            port: 8765,
            pid: 4242,
            processName: "node",
            expectedHostId: LIVE_HOST_ID,
          }),
        ).resolves.toEqual({
          kind: "applied",
          port: 8765,
          pid: 4242,
          processName: "node",
        });
      });

      it("control: a failed outcome still rejects with its message", async () => {
        writeEnrollment(LIVE_HOST_ID);
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        bridge.options.hostController.freePortAndRestart = () =>
          Promise.resolve({
            kind: "failed" as const,
            message: "free-port failed",
            errorCode: null,
          });
        const handler = await registerHandler(
          bridge,
          invoke.traycerFreePortAndRestart,
        );

        await expect(
          handler(null, {
            port: 8765,
            pid: 4242,
            processName: "node",
            expectedHostId: LIVE_HOST_ID,
          }),
        ).rejects.toThrow("free-port failed");
      });

      it("control: an abandoned outcome (the lane-head guard) still rejects with its message", async () => {
        writeEnrollment(LIVE_HOST_ID);
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        bridge.options.hostController.freePortAndRestart = () =>
          Promise.resolve({
            kind: "abandoned" as const,
            message: "abandoned by the lane-head guard",
          });
        const handler = await registerHandler(
          bridge,
          invoke.traycerFreePortAndRestart,
        );

        await expect(
          handler(null, {
            port: 8765,
            pid: 4242,
            processName: "node",
            expectedHostId: LIVE_HOST_ID,
          }),
        ).rejects.toThrow("abandoned by the lane-head guard");
      });

      it("control: an identity mismatch rejects without calling the controller", async () => {
        writeEnrollment(LIVE_HOST_ID);
        const invoke = RunnerHostInvoke;
        const bridge = makeBridge();
        const freePortAndRestart = vi.fn(() =>
          Promise.resolve({
            kind: "ok" as const,
            value: { activated: true },
          }),
        );
        bridge.options.hostController.freePortAndRestart = freePortAndRestart;
        const handler = await registerHandler(
          bridge,
          invoke.traycerFreePortAndRestart,
        );

        await expect(
          handler(null, {
            port: 8765,
            pid: 4242,
            processName: "node",
            expectedHostId: OTHER_HOST_ID,
          }),
        ).rejects.toThrow(HOST_CHANGED_MESSAGE);
        expect(freePortAndRestart).not.toHaveBeenCalled();
      });
    });
  });

  // Required test: drive the REAL doctor read and queued
  // repair handlers against a fake CLI that keeps reporting
  // HOST_SERVICE_DEFINITION_STALE until it has actually seen `host service
  // refresh` - proving the wire-through (queued repair -> hostController
  // .refreshServiceDefinition -> the CLI verb -> the next doctor read),
  // not just each handler in isolation.
  interface FakeServiceRefreshResult {
    readonly kind: "not-registered" | "current" | "refreshed";
    readonly appliesAt: "next-start" | "next-login" | null;
  }
  interface FakeServiceRefreshPayload {
    readonly result: FakeServiceRefreshResult;
  }

  it("the HOST_SERVICE_DEFINITION_STALE doctor issue clears after the queued refresh-service repair runs, against a fake CLI", async () => {
    writeEnrollment(LIVE_HOST_ID);
    const invoke = RunnerHostInvoke;
    let refreshSeen = 0;
    installFakeCli((args) => {
      if (args[0] === "host" && args[1] === "doctor") {
        return Promise.resolve({
          issues:
            refreshSeen > 0
              ? []
              : [
                  {
                    code: "HOST_SERVICE_DEFINITION_STALE",
                    severity: "warning",
                    title: "Host service definition is out of date",
                    message:
                      "The registered service predates the current launcher.",
                    fixAction: "service-refresh",
                    terminalCommand: "traycer host service refresh",
                    details: null,
                  },
                ],
        });
      }
      if (
        args[0] === "host" &&
        args[1] === "service" &&
        args[2] === "refresh"
      ) {
        refreshSeen += 1;
        return Promise.resolve({
          label: "traycer",
          environment: "production",
          result: {
            kind: "refreshed",
            form: "launcher-file",
            appliesAt: "next-start",
          },
        });
      }
      return Promise.reject(
        new Error(`unexpected CLI call: ${args.join(" ")}`),
      );
    });
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const bridge = makeBridge();
    bridge.options.hostController.refreshServiceDefinition = async () => {
      const { runBundledTraycerCliJson } =
        await import("../../cli/traycer-cli");
      const raw = await runBundledTraycerCliJson<FakeServiceRefreshPayload>([
        "host",
        "service",
        "refresh",
      ]);
      return {
        kind: "ok" as const,
        value: { result: raw.result.kind, appliesAt: raw.result.appliesAt },
      };
    };
    mgmt.registerHostManagementIpc(bridge as never);
    const doctor = bridge.handlers.get(invoke.traycerHostDoctor);
    const repair = bridge.handlers.get(invoke.traycerDoctorRepairQueued);
    if (doctor === undefined || repair === undefined) {
      throw new Error("expected doctor and repair handlers");
    }

    const before = await doctor(null, { expectedHostId: LIVE_HOST_ID });
    expect(before).toMatchObject({
      issues: [
        {
          code: "HOST_SERVICE_DEFINITION_STALE",
          severity: "warning",
          title: "Host service definition is out of date",
          message: "The registered service predates the current launcher.",
          fixAction: "service-refresh",
          terminalCommand: "traycer host service refresh",
          details: null,
        },
      ],
    });

    await expect(
      repair(null, {
        repair: "refresh-service",
        expectedHostId: LIVE_HOST_ID,
      }),
    ).resolves.toEqual({ kind: "applied" });

    const after = await doctor(null, { expectedHostId: LIVE_HOST_ID });
    expect(after).toMatchObject({ issues: [] });

    const refreshCalls = bundledCliCalls.filter(
      (call) => call.join(" ") === "host service refresh",
    );
    expect(refreshCalls).toHaveLength(1);
  });

  // The lifecycle card's new idle-gated SERVICE channel
  // (`traycerHostServiceRestartIfHostIdle`), which shares
  // `respawnWatchedLocalHost`'s identity fence and admission block with the
  // pre-existing `traycerHostRestartIfIdle` above - mirrored here rather than
  // re-proving the fence/admission mechanics (already covered by the
  // mismatch/admission-block tests above) - plus the ONE way it differs: the
  // mode it passes to `respawn()` and how it renders a busy outcome.
  describe("traycerHostServiceRestartIfHostIdle IPC", () => {
    it("an identity mismatch declines without calling respawn", async () => {
      writeEnrollment(LIVE_HOST_ID);
      const respawn = vi.fn(() =>
        Promise.resolve({ kind: "ok" as const, value: { activated: true } }),
      );
      const bridge = makeBridge();
      bridge.options.hostController.respawn = respawn;
      const restart = await registerHandler(
        bridge,
        RunnerHostInvoke.traycerHostServiceRestartIfHostIdle,
      );

      await expect(
        restart(null, { expectedHostId: OTHER_HOST_ID }),
      ).resolves.toEqual({ kind: "declined", message: HOST_CHANGED_MESSAGE });
      expect(respawn).not.toHaveBeenCalled();
    });

    it("an admission block declines without calling respawn", async () => {
      const respawn = vi.fn(() =>
        Promise.resolve({ kind: "ok" as const, value: { activated: true } }),
      );
      const bridge = makeBridge();
      bridge.options.hostController.lifecycleAdmissionBlock = {
        kind: "login-item-refresh",
      };
      bridge.options.hostController.respawn = respawn;
      const restart = await registerHandler(
        bridge,
        RunnerHostInvoke.traycerHostServiceRestartIfHostIdle,
      );

      await expect(
        restart(null, { expectedHostId: LIVE_HOST_ID }),
      ).resolves.toEqual({
        kind: "declined",
        message: LOGIN_ITEM_REFRESH_MESSAGE,
      });
      expect(respawn).not.toHaveBeenCalled();
    });

    it('otherwise respawn runs once with a user-repair intent fenced to expectedHostId and mode "if-idle"', async () => {
      writeEnrollment(LIVE_HOST_ID);
      const calls: Array<{
        readonly intent: LocalHostMutationIntent;
        readonly mode: HostRespawnMode;
      }> = [];
      const respawn = vi.fn(
        (intent: LocalHostMutationIntent, mode: HostRespawnMode) => {
          calls.push({ intent, mode });
          return Promise.resolve({
            kind: "ok" as const,
            value: { activated: true },
          });
        },
      );
      const bridge = makeBridge();
      bridge.options.hostController.respawn = respawn;
      const restart = await registerHandler(
        bridge,
        RunnerHostInvoke.traycerHostServiceRestartIfHostIdle,
      );

      await expect(
        restart(null, { expectedHostId: LIVE_HOST_ID }),
      ).resolves.toEqual({ kind: "restarted" });

      expect(calls).toHaveLength(1);
      expect(calls[0].mode).toBe("if-idle");
      if (calls[0].intent.kind !== "user-repair") {
        throw new Error("expected a user-repair intent");
      }
      expect(calls[0].intent.targetHostId).toBe(LIVE_HOST_ID);
    });

    it("a busy outcome maps to host-busy, not declined - the host's own refusal text is dropped", async () => {
      writeEnrollment(LIVE_HOST_ID);
      const respawn = vi.fn(() =>
        Promise.resolve({
          kind: "busy" as const,
          continuation: "retry-with-force" as const,
          message:
            "The host has work in progress; refusing to restart it and lose that work.",
        }),
      );
      const bridge = makeBridge();
      bridge.options.hostController.respawn = respawn;
      const restart = await registerHandler(
        bridge,
        RunnerHostInvoke.traycerHostServiceRestartIfHostIdle,
      );

      await expect(
        restart(null, { expectedHostId: LIVE_HOST_ID }),
      ).resolves.toEqual({ kind: "host-busy" });
    });

    it('traycerHostRestartIfIdle (the cooperative-fallback channel) still calls respawn with "force"', async () => {
      writeEnrollment(LIVE_HOST_ID);
      const modes: HostRespawnMode[] = [];
      const respawn = vi.fn(
        (_intent: LocalHostMutationIntent, mode: HostRespawnMode) => {
          modes.push(mode);
          return Promise.resolve({
            kind: "ok" as const,
            value: { activated: true },
          });
        },
      );
      const bridge = makeBridge();
      bridge.options.hostController.respawn = respawn;
      const restart = await registerHandler(
        bridge,
        RunnerHostInvoke.traycerHostRestartIfIdle,
      );

      await expect(
        restart(null, { expectedHostId: LIVE_HOST_ID }),
      ).resolves.toEqual({ kind: "restarted" });
      expect(modes).toEqual(["force"]);
    });
  });
});

/**
 * `traycerHostAvailable` resolves the DISCOVERED manifest/PATH CLI, which —
 * unlike the bundled, version-matched CLI the maintenance projections use —
 * can be older than the app driving it. Sending it a flag it does not have
 * turned "untick Include release candidates" into a hard error.
 */
describe("traycerHostAvailable old-CLI compatibility", () => {
  beforeEach(beginSandbox);
  afterEach(endSandbox);

  const NEGATIVE_FLAG = "--no-include-pre-releases";

  function rejectUnknownOption(
    flag: string,
  ): (args: readonly string[], CliError: CliErrorCtor) => Promise<unknown> {
    return (args, CliError) => {
      if (args.includes(flag)) {
        // The real envelope: the CLI entry's `applyRunnerErrorRouting` routes
        // commander's parse failure into the JSON error contract under
        // `--json`, carrying commander's own code in `details`.
        return Promise.reject(
          new CliError(
            {
              message: `unknown option '${flag}'\n(Did you mean --include-pre-releases?)`,
              code: "E_INVALID_ARGUMENT",
              details: { commanderCode: "commander.unknownOption" },
              exitCode: 1,
              stderrTail: "",
            },
            null,
          ),
        );
      }
      return Promise.resolve(realShapedAvailablePayload());
    };
  }

  async function availableHandler(): Promise<
    (event: unknown, raw: unknown) => Promise<unknown>
  > {
    const mgmt = await import("../host-management-ipc");
    mgmt.setActiveEnvironment("production");
    const { RunnerHostInvoke } =
      await import("../../../ipc-contracts/ipc-channels");
    const bridge = makeBridge();
    mgmt.registerHostManagementIpc(bridge as never);
    const handler = bridge.handlers.get(RunnerHostInvoke.traycerHostAvailable);
    if (handler === undefined) {
      throw new Error("expected traycerHostAvailable handler");
    }
    return handler;
  }

  it("retries once without the negative flag when the CLI does not know it", async () => {
    installFakeCli(rejectUnknownOption(NEGATIVE_FLAG));
    const handler = await availableHandler();

    const result = await handler(null, { includePreReleases: false });

    expect(bundledCliCalls).toEqual([
      ["host", "available", "--json", NEGATIVE_FLAG],
      // Dropping the flag is not a degradation: a CLI that lacks it also
      // predates derived defaults, so its no-flag behaviour IS stable-only.
      ["host", "available", "--json"],
    ]);
    expect(result).toMatchObject({ latest: "1.2.0" });
  });

  it("does NOT retry a generic CLI failure", async () => {
    installFakeCli((_args, CliError) =>
      Promise.reject(
        new CliError(
          {
            message: "registry unreachable",
            code: "E_REGISTRY_UNREACHABLE",
            details: null,
            exitCode: 1,
            stderrTail: "",
          },
          null,
        ),
      ),
    );
    const handler = await availableHandler();

    await expect(handler(null, { includePreReleases: false })).rejects.toThrow(
      "registry unreachable",
    );
    expect(bundledCliCalls).toHaveLength(1);
  });

  it("does NOT retry when an unrelated option is the unknown one", async () => {
    // The refusal names a DIFFERENT flag, so it is a caller bug rather than
    // version skew and must surface rather than trigger a second run.
    installFakeCli((_args, CliError) =>
      Promise.reject(
        new CliError(
          {
            message: "unknown option '--totally-unrelated'",
            code: "E_INVALID_ARGUMENT",
            details: { commanderCode: "commander.unknownOption" },
            exitCode: 1,
            stderrTail: "",
          },
          null,
        ),
      ),
    );
    const handler = await availableHandler();

    await expect(handler(null, { includePreReleases: false })).rejects.toThrow(
      "unknown option",
    );
    expect(bundledCliCalls).toHaveLength(1);
  });

  it("does NOT retry an include or derive request", async () => {
    installFakeCli(rejectUnknownOption("--include-pre-releases"));
    const handler = await availableHandler();

    await expect(handler(null, { includePreReleases: true })).rejects.toThrow(
      "unknown option",
    );
    expect(bundledCliCalls).toHaveLength(1);
  });
});
