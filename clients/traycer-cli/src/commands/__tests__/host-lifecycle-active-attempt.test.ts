import { stubHome } from "../../../../../scripts/test-home";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  readHostTeardownProcesses,
  type HostTeardownProcess,
} from "@traycer-clients/shared/host-lifecycle";
import {
  HostCapabilityMissingError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  acquireUpdateAttemptLock,
  attemptIdentityOf,
  commitAttemptMutation,
  readUpdateAttemptRecord,
  updateAttemptRecordPath,
  type HostUpdateAttemptRecord,
} from "@traycer-clients/shared/host-update";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import type { HostInstallRecord } from "../../manifest/host-install";
import { writeHostInstallRecord } from "../../manifest/host-install";
import { HOST_EXIT_WAIT_MS } from "../../host/published-process-exit";
import type { HostPidMetadata } from "../../host/pid-metadata";
import type { CommandContext } from "../../runner/runner";
import { serviceLabelFor } from "../../service";
import type { ServiceInstallArgs } from "../service-install";
import { CLI_ERROR_CODES } from "../../runner/errors";
import {
  cliLogPath,
  hostHomeDir,
  hostInstallDir,
  hostPidMetadataPath,
} from "../../store/paths";
import { writeAttemptRecordForEnvironment } from "./attempt-record-test-support";

const commandTest = await vi.hoisted(async () => {
  const { createCommandTestScope } = await import("./command-test-scope");
  return createCommandTestScope();
});

const osHome = vi.hoisted(() => commandTest.fixture(() => ({ current: "" })));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const state = vi.hoisted(() =>
  commandTest.fixture(() => ({
    actuatorCalls: [] as string[],
    idleProbe: vi.fn(),
    trackPublishedExit: false,
    publishedPid: 0,
    publishedStartIdentity: null as string | null,
    processExited: false,
    publishedProcessChecks: [] as Array<{
      readonly pid: number;
      readonly startIdentity: string | null;
    }>,
    publishedProcessVerdicts: new Map<
      string,
      "current" | "dead" | "mismatch" | "indeterminate"
    >(),
    onUninstall: null as (() => void) | null,
    receiptRenameError: null as Error | null,
    hostStopHandshake: "none" as "none" | "emulate" | "rpc",
    stopGateAuthorizations: 0,
    hostRpcFailure: null as Error | null,
    hostRpcCalls: [] as Array<{
      readonly kind: "claim" | "preflight";
      readonly method: string | null;
      readonly capability: string;
    }>,
    afterTeardownProbe: null as (() => void) | null,
    linuxTeardownSettled: vi.fn(
      async (_label: unknown, _operation: unknown, _runner: unknown) => true,
    ),
    macosTeardownSettled: vi.fn(
      async (_label: unknown, _operation: unknown, _runner: unknown) => true,
    ),
    macRemovalSlotEmpty: vi.fn(async () => false),
  })),
);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: (...args: Parameters<typeof actual.rename>) => {
      const [, target] = args;
      if (
        state.receiptRenameError !== null &&
        typeof target === "string" &&
        target.endsWith("teardown-processes.json")
      ) {
        return Promise.reject(state.receiptRenameError);
      }
      return actual.rename(...args);
    },
  };
});

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => ({
      install: async () => {
        state.actuatorCalls.push("install");
      },
      takeoverDesktopRegistration: async () => {
        state.actuatorCalls.push("takeover");
        return {
          kind: "cli-host-stopped" as const,
          cooperativeStop: "no-host" as const,
        };
      },
      uninstall: async () => {
        state.actuatorCalls.push("uninstall");
        state.onUninstall?.();
      },
      status: async () => ({
        state: "stopped" as const,
        version: null,
        listenUrl: null,
        pid: null,
      }),
      stop: async () => {
        if (state.hostStopHandshake !== "none") {
          const { guardedHostStop } =
            await import("../../service/guarded-host-stop");
          const gate = guardedHostStop();
          if (gate === undefined) {
            throw new Error("parked host Stop did not establish its guard");
          }
          if (state.hostStopHandshake === "emulate") {
            gate.answered = true;
            await gate.authorize();
            state.stopGateAuthorizations += 1;
          } else {
            const { requestCooperativeShutdownReporting } =
              await import("../../service/platforms/desktop-agent-shutdown");
            await requestCooperativeShutdownReporting(
              "production",
              "host stop",
              "shutdown",
              null,
            );
          }
        }
        state.actuatorCalls.push("stop");
      },
      start: async () => {
        state.actuatorCalls.push("start");
      },
      restart: async () => undefined,
      hostStartAdoptionLabel: async (label: { id: string }) => label.id,
    }),
    resolveServiceCliInvocation: async () => ({
      command: "/usr/local/bin/traycer",
      args: [] as string[],
    }),
    serviceLabelFor: (environment: "dev" | "production") => ({
      id: "ai.traycer.host",
      displayName: "Traycer Host",
      environment,
      devSlot: null,
    }),
    serviceManifestPath: () => "/tmp/ai.traycer.host.plist",
    windowsTaskName: () => "ai.traycer.host",
  };
});

vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    runSignInPreflight: async () => ({
      state: "signed-in" as const,
      reason: null,
    }),
    maybeProvisionCredential: async () => null,
  };
});

vi.mock("../../host/attested-install-runtime", () => ({
  attestInstallRuntime: async () => ({
    installGeneration: null,
    runtimeVersion: null,
    runtimeWasNull: false,
  }),
}));

vi.mock("../../host/busy-check", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../host/busy-check")>();
  return {
    ...actual,
    assertHostIdleForStop: (environment: string) =>
      state.idleProbe(environment),
  };
});

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    callHostRpcAtEndpointRequiringCapability: (
      ...args: Parameters<
        typeof actual.callHostRpcAtEndpointRequiringCapability
      >
    ) => {
      state.hostRpcCalls.push({
        kind: "claim",
        method: args[0],
        capability: args[3],
      });
      return Promise.reject(
        state.hostRpcFailure ?? new Error("test RPC capability unavailable"),
      );
    },
    requireHostRpcCapabilityAtEndpoint: (
      ...args: Parameters<typeof actual.requireHostRpcCapabilityAtEndpoint>
    ) => {
      state.hostRpcCalls.push({
        kind: "preflight",
        method: null,
        capability: args[1],
      });
      return Promise.reject(
        state.hostRpcFailure ?? new Error("test RPC capability unavailable"),
      );
    },
  };
});

vi.mock("../../store/process-identity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/process-identity")>();
  return {
    ...actual,
    verifyProcessIdentityAsync: (
      token: Parameters<typeof actual.verifyProcessIdentityAsync>[0],
    ) => {
      if (
        state.trackPublishedExit &&
        token.pid === state.publishedPid &&
        token.startIdentity === state.publishedStartIdentity
      ) {
        return Promise.resolve(
          state.processExited ? ("dead" as const) : ("alive-same" as const),
        );
      }
      return actual.verifyProcessIdentityAsync(token);
    },
    getPublishedProcessIdentityVerdict: (
      ...args: Parameters<typeof actual.getPublishedProcessIdentityVerdict>
    ) => {
      const [pid, startIdentity] = args;
      if (!state.trackPublishedExit) {
        return actual.getPublishedProcessIdentityVerdict(pid, startIdentity);
      }
      state.publishedProcessChecks.push({ pid, startIdentity });
      if (
        state.actuatorCalls.includes("stop") ||
        state.actuatorCalls.includes("uninstall")
      ) {
        state.afterTeardownProbe?.();
      }
      const exactVerdict = state.publishedProcessVerdicts.get(
        `${pid}:${startIdentity ?? ""}`,
      );
      if (exactVerdict !== undefined) {
        return Promise.resolve(exactVerdict);
      }
      if (
        pid !== state.publishedPid ||
        startIdentity !== state.publishedStartIdentity
      ) {
        return Promise.resolve("indeterminate" as const);
      }
      return Promise.resolve(state.processExited ? "dead" : "current");
    },
  };
});

vi.mock("../../service/platforms/linux", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/platforms/linux")>();
  return {
    ...actual,
    linuxRemovalState: () => Promise.resolve("absent" as const),
    linuxServiceTeardownSettled: (
      ...args: Parameters<typeof actual.linuxServiceTeardownSettled>
    ) => state.linuxTeardownSettled(...args),
  };
});

vi.mock("../../service/platforms/macos", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/platforms/macos")>();
  return {
    ...actual,
    macRemovalSlotEmpty: () => state.macRemovalSlotEmpty(),
    macosServiceTeardownSettled: (
      ...args: Parameters<typeof actual.macosServiceTeardownSettled>
    ) => state.macosTeardownSettled(...args),
  };
});

const ORIGINAL_PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");

const INSTALLED_VERSION = "1.7.0";
const ATTEMPT_ID = "teardown-active-attempt";
const PUBLISHED_PID = 74_291;
const PUBLISHED_START_IDENTITY = "linux:boot-a 4242";
const RETAINED_PROCESS: HostTeardownProcess = {
  pid: 74_300,
  startIdentity: "linux:fixture-start",
};
const SUCCESSOR_PROCESS: HostTeardownProcess = {
  pid: 74_301,
  startIdentity: "linux:successor-start",
};

function installedRecord(): HostInstallRecord {
  return {
    installId: "teardown-install-1",
    version: INSTALLED_VERSION,
    runtimeVersion: INSTALLED_VERSION,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: INSTALLED_VERSION },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: join(hostInstallDir("production"), "traycer-host"),
    executableSha256: null,
  };
}

async function seedInstall(): Promise<HostInstallRecord> {
  const record = installedRecord();
  mkdirSync(hostInstallDir("production"), { recursive: true });
  writeFileSync(record.executablePath, "fixture host executable");
  await writeHostInstallRecord("production", record);
  return record;
}

async function seedAttempt(
  kind:
    | "active-applying"
    | "waiting-for-work"
    | "matching-activation-park"
    | "mismatched-activation-park",
  install: HostInstallRecord,
): Promise<string> {
  const generation = encodeInstallGeneration(install);
  const active = kind === "active-applying";
  const activation =
    kind === "matching-activation-park" ||
    kind === "mismatched-activation-park";
  const record = {
    phase: active
      ? ("applying" as const)
      : activation
        ? ("waiting-to-activate" as const)
        : ("waiting-for-work" as const),
    execution: active ? ("active" as const) : ("parked" as const),
    continuation: activation
      ? ("activate" as const)
      : ("resume-apply" as const),
    targetVersion: activation ? install.version : "1.8.0",
    ...(active || activation
      ? {
          claim: {
            installedVersion: install.version,
            installGeneration:
              kind === "mismatched-activation-park"
                ? "different-install-generation"
                : generation,
            stageFingerprint: active ? "stage-1.8.0" : null,
            allowDowngrade: false,
            acceptStoreFormatLoss: false,
          },
        }
      : {}),
  };
  await writeAttemptRecordForEnvironment("production", {
    ...record,
    attemptId: ATTEMPT_ID,
  });
  return recordBytes();
}

function recordBytes(): string {
  return readFileSync(
    updateAttemptRecordPath(hostHomeDir("production")),
    "utf8",
  );
}

async function attemptRecord() {
  const result = await readUpdateAttemptRecord(hostHomeDir("production"));
  if (result.kind !== "valid") {
    throw new Error(`expected a valid update attempt, got ${result.kind}`);
  }
  return result.value;
}

async function tryResumePark(park: HostUpdateAttemptRecord) {
  const lock = await acquireUpdateAttemptLock({
    hostHomeDir: hostHomeDir("production"),
    reason: "test-bound-resume",
    waitMs: 0,
    pollIntervalMs: 1,
  });
  if (lock.kind !== "acquired") return lock;
  try {
    return await commitAttemptMutation({
      handle: lock.handle,
      intent: {
        kind: "resume",
        request: {
          targetVersion: park.targetVersion,
          trigger: park.trigger,
          action: "continue",
          expected: attemptIdentityOf(park),
          newAttemptId: park.attemptId,
          initialPhase: "preparing",
          initialContinuation:
            park.continuation === "activate" ? "activate" : null,
          claim: park.claim ?? null,
          nowIso: new Date().toISOString(),
        },
      },
    });
  } finally {
    await lock.handle.release();
  }
}

function publishPidMetadata(
  overrides: Partial<HostPidMetadata>,
): HostPidMetadata {
  const metadata: HostPidMetadata = {
    pid: PUBLISHED_PID,
    hostId: "teardown-host",
    version: INSTALLED_VERSION,
    websocketUrl: "ws://127.0.0.1:4040/rpc",
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: PUBLISHED_START_IDENTITY,
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
    ...overrides,
  };
  writeFileSync(
    hostPidMetadataPath("production"),
    `${JSON.stringify(metadata)}\n`,
  );
  return metadata;
}

function writeTeardownProcesses(
  processes: readonly HostTeardownProcess[],
): string {
  const bytes = `${JSON.stringify({ v: 1, processes })}\n`;
  writeFileSync(teardownProcessesPath(), bytes);
  return bytes;
}

function teardownProcessesPath(): string {
  return join(hostHomeDir("production"), "teardown-processes.json");
}

function teardownProcessesBytes(): string {
  return readFileSync(teardownProcessesPath(), "utf8");
}

function setProcessVerdict(
  process: HostTeardownProcess,
  verdict: "current" | "dead" | "mismatch" | "indeterminate",
): void {
  state.publishedProcessVerdicts.set(
    `${process.pid}:${process.startIdentity}`,
    verdict,
  );
}

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: true,
      environment: "production",
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

type Route = {
  readonly name: "stop" | "force-stop" | "if-idle-stop" | "disable";
  readonly run: () => Promise<unknown>;
  readonly actuator: "stop" | "uninstall";
  readonly idleGate: boolean;
};

async function cliRoutes(): Promise<readonly Route[]> {
  const [{ buildHostStopCommand }, { serviceUninstallCommand }] =
    await Promise.all([import("../host-stop"), import("../service-uninstall")]);
  return [
    {
      name: "stop",
      run: () =>
        buildHostStopCommand({
          force: false,
          ifIdle: false,
          lifecycleOrigin: "terminal",
        })(fakeCtx()),
      actuator: "stop",
      idleGate: false,
    },
    {
      name: "force-stop",
      run: () =>
        buildHostStopCommand({
          force: true,
          ifIdle: false,
          lifecycleOrigin: "terminal",
        })(fakeCtx()),
      actuator: "stop",
      idleGate: false,
    },
    {
      name: "if-idle-stop",
      run: () =>
        buildHostStopCommand({
          force: false,
          ifIdle: true,
          lifecycleOrigin: "terminal",
        })(fakeCtx()),
      actuator: "stop",
      idleGate: true,
    },
    {
      name: "disable",
      run: () => serviceUninstallCommand(fakeCtx()),
      actuator: "uninstall",
      idleGate: false,
    },
  ];
}

async function cliRoute(name: Route["name"]): Promise<Route> {
  const route = (await cliRoutes()).find(
    (candidate) => candidate.name === name,
  );
  if (route === undefined) throw new Error(`${name} route missing`);
  return route;
}

function serviceInstallArgs(
  overrides: Partial<ServiceInstallArgs>,
): ServiceInstallArgs {
  return {
    enableLinger: true,
    allowSelfInvocation: false,
    takeover: false,
    startAtBoot: false,
    runAsAdministrator: false,
    expectedHost: null,
    attemptAdoption: null,
    lifecycleOrigin: "terminal",
    ...overrides,
  };
}

function useMacPlatform(): void {
  Object.defineProperty(process, "platform", { value: "darwin" });
}

function useLinuxPlatform(): void {
  Object.defineProperty(process, "platform", { value: "linux" });
}

async function runServiceInstall(args: ServiceInstallArgs): Promise<unknown> {
  const { buildServiceInstallCommand } = await import("../service-install");
  return buildServiceInstallCommand(args)(fakeCtx());
}

async function runServiceUninstall(): Promise<unknown> {
  const { serviceUninstallCommand } = await import("../service-uninstall");
  return serviceUninstallCommand(fakeCtx());
}

async function runFullHostRemove(): Promise<unknown> {
  const { buildHostUninstallCommand } = await import("../host-uninstall");
  return buildHostUninstallCommand({
    all: true,
    force: false,
    lifecycleOrigin: "terminal",
  })(fakeCtx());
}

aroundEach(commandTest.run);

beforeEach(async () => {
  osHome.current = mkdtempSync(
    join(tmpdir(), "traycer-host-lifecycle-attempt-"),
  );

  stubHome(osHome.current, vi);
  vi.resetModules();
  state.actuatorCalls = [];
  state.idleProbe.mockReset();
  state.idleProbe.mockResolvedValue(undefined);
  state.trackPublishedExit = false;
  state.publishedPid = 0;
  state.publishedStartIdentity = null;
  state.processExited = false;
  state.publishedProcessChecks = [];
  state.publishedProcessVerdicts.clear();
  state.onUninstall = null;
  state.receiptRenameError = null;
  state.hostStopHandshake = "none";
  state.stopGateAuthorizations = 0;
  state.hostRpcFailure = null;
  state.hostRpcCalls = [];
  state.afterTeardownProbe = null;
  state.linuxTeardownSettled.mockReset();
  state.linuxTeardownSettled.mockResolvedValue(true);
  state.macosTeardownSettled.mockReset();
  state.macosTeardownSettled.mockResolvedValue(true);
  state.macRemovalSlotEmpty.mockReset();
  state.macRemovalSlotEmpty.mockResolvedValue(false);
  const { hostHomeDir: resolveHome } = await import("../../store/paths");
  expect(resolveHome("production").startsWith(osHome.current)).toBe(true);
  rmSync(resolveHome("production"), { recursive: true, force: true });
  await import("../host-stop");
  await import("../host-uninstall");
  await import("../service-install");
  await import("../service-uninstall");
});

afterEach(() => {
  vi.useRealTimers();
  if (ORIGINAL_PLATFORM !== undefined) {
    Object.defineProperty(process, "platform", ORIGINAL_PLATFORM);
  }
  vi.unstubAllEnvs();
  rmSync(osHome.current, { recursive: true, force: true });
});

describe("CLI lifecycle teardown while a durable update attempt is active", () => {
  it.each(["waiting-for-work", "matching-activation-park"] as const)(
    "%s keeps exit proof and directs to Restart if the stopped park cannot advance",
    async (kind) => {
      useLinuxPlatform();
      await seedAttempt(kind, await seedInstall());
      const before = recordBytes();
      publishPidMetadata({});
      state.trackPublishedExit = true;
      state.publishedPid = PUBLISHED_PID;
      state.publishedStartIdentity = PUBLISHED_START_IDENTITY;
      state.hostStopHandshake = "emulate";
      state.afterTeardownProbe = () => {
        rmSync(hostPidMetadataPath("production"), { force: true });
        state.processExited = true;
        state.afterTeardownProbe = null;
      };
      const { __setBeforeRecordRenameHookForTest: setRenameHook } =
        await import("@traycer-clients/shared/host-update/store");
      setRenameHook(async () => {
        throw new Error("fixture cannot write the park sequence");
      });
      try {
        await expect((await cliRoute("stop")).run()).rejects.toMatchObject({
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
          message:
            "Traycer couldn't confirm an earlier host stop finished. Run 'traycer host restart', then try again.",
        });
      } finally {
        setRenameHook(null);
      }
      expect(
        await readHostTeardownProcesses(hostHomeDir("production")),
      ).toEqual([
        { pid: PUBLISHED_PID, startIdentity: PUBLISHED_START_IDENTITY },
      ]);
      expect(existsSync(hostPidMetadataPath("production"))).toBe(false);
      await expect((await cliRoute("force-stop")).run()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(state.actuatorCalls).toEqual(["stop"]);
      expect(recordBytes()).toBe(before);
    },
  );

  it("runs ordinary Stop and Disable beside unreadable evidence when there is no park", async () => {
    useLinuxPlatform();
    await seedInstall();
    const malformed = "{";
    writeFileSync(teardownProcessesPath(), malformed);
    const routes = (await cliRoutes()).filter(
      (route) => route.name === "stop" || route.name === "disable",
    );
    for (const route of routes) {
      await expect(route.run()).resolves.toMatchObject({ exitCode: 0 });
    }
    expect(state.actuatorCalls).toEqual(["stop", "uninstall"]);
    expect(state.hostRpcCalls).toEqual([]);
    expect(teardownProcessesBytes()).toBe(malformed);
  });

  it.each(["active-applying", "waiting-for-work"] as const)(
    "%s records are handled by each real stop and standalone-uninstall route",
    async (attemptKind) => {
      if (attemptKind === "waiting-for-work") useLinuxPlatform();
      const install = await seedInstall();
      const routes = await cliRoutes();

      for (const route of routes) {
        const expectedBytes = await seedAttempt(attemptKind, install);
        const before = await attemptRecord();
        state.actuatorCalls = [];
        state.idleProbe.mockClear();
        if (attemptKind === "active-applying" || route.actuator === "stop") {
          await expect(route.run()).rejects.toMatchObject({
            code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
          });
          expect(state.actuatorCalls).toEqual([]);
          if (attemptKind === "active-applying") {
            expect(state.idleProbe).not.toHaveBeenCalled();
          } else {
            expect(state.idleProbe).toHaveBeenCalledTimes(
              route.idleGate ? 1 : 0,
            );
          }
        } else {
          await route.run();
          expect(state.actuatorCalls).toEqual([route.actuator]);
          expect(state.idleProbe).toHaveBeenCalledTimes(route.idleGate ? 1 : 0);
        }
        if (attemptKind === "active-applying" || route.actuator === "stop") {
          expect(recordBytes()).toBe(expectedBytes);
        } else {
          expect(await attemptRecord()).toEqual({
            ...before,
            sequence: before.sequence + 1,
          });
        }
      }
    },
  );

  it("lets explicit Disable → ordinary Enable run through a matching activation park", async () => {
    useMacPlatform();
    const install = await seedInstall();
    await seedAttempt("matching-activation-park", install);
    const before = await attemptRecord();

    const disabled = await runServiceUninstall();
    expect(disabled).toMatchObject({ exitCode: 0 });
    expect(state.actuatorCalls).toEqual(["uninstall"]);

    const enabled = await runServiceInstall(serviceInstallArgs({}));
    expect(enabled).toMatchObject({ exitCode: 0 });
    expect(state.actuatorCalls).toEqual(["uninstall", "install"]);
    expect(await attemptRecord()).toEqual({
      ...before,
      sequence: before.sequence + 1,
    });
  });

  it.each(["active-applying", "mismatched-activation-park"] as const)(
    "does not register or start over a %s record",
    async (attemptKind) => {
      useMacPlatform();
      const install = await seedInstall();
      const expectedBytes = await seedAttempt(attemptKind, install);

      await expect(
        runServiceInstall(serviceInstallArgs({})),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(state.actuatorCalls).toEqual([]);
      expect(recordBytes()).toBe(expectedBytes);
    },
  );

  it("allows only the explicitly flagged Desktop takeover over the matching activation park", async () => {
    useMacPlatform();
    const install = await seedInstall();
    const expectedBytes = await seedAttempt(
      "matching-activation-park",
      install,
    );
    const flaggedArgs = {
      ...serviceInstallArgs({ takeover: true, lifecycleOrigin: "desktop" }),
      desktopRegisterOverPark: true,
    };

    await expect(runServiceInstall(flaggedArgs)).resolves.toMatchObject({
      exitCode: 0,
    });
    expect(state.actuatorCalls).toEqual(["takeover", "install"]);
    expect(recordBytes()).toBe(expectedBytes);
  });

  it("refuses an unflagged Desktop takeover over the same matching activation park", async () => {
    useMacPlatform();
    const install = await seedInstall();
    const expectedBytes = await seedAttempt(
      "matching-activation-park",
      install,
    );

    await expect(
      runServiceInstall(
        serviceInstallArgs({ takeover: true, lifecycleOrigin: "desktop" }),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
    });
    expect(state.actuatorCalls).toEqual([]);
    expect(recordBytes()).toBe(expectedBytes);
  });

  it.each([
    ["waiting-for-work", "waiting-for-work"],
    ["waiting-to-activate", "matching-activation-park"],
  ] as const)(
    "%s stop and disable wait for the captured host identity before advancing the park",
    async (_name, attemptKind) => {
      useLinuxPlatform();
      const install = await seedInstall();
      const routes = (await cliRoutes()).filter(
        (route) => route.name === "stop" || route.name === "disable",
      );

      for (const route of routes) {
        await seedAttempt(attemptKind, install);
        state.hostStopHandshake = route.name === "stop" ? "emulate" : "none";
        state.stopGateAuthorizations = 0;
        const before = await attemptRecord();
        publishPidMetadata({});
        state.trackPublishedExit = true;
        state.publishedPid = PUBLISHED_PID;
        state.publishedStartIdentity = PUBLISHED_START_IDENTITY;
        state.processExited = false;
        state.publishedProcessChecks = [];
        state.actuatorCalls = [];
        state.linuxTeardownSettled.mockClear();
        const firstProbe = Promise.withResolvers<void>();
        state.afterTeardownProbe = () => firstProbe.resolve();

        let settled = false;
        const command = route.run().then(
          (value) => {
            settled = true;
            return { kind: "resolved" as const, value };
          },
          (error: unknown) => {
            settled = true;
            return { kind: "rejected" as const, error };
          },
        );
        await firstProbe.promise;

        try {
          expect(settled).toBe(false);
          expect(state.publishedProcessChecks[0]).toEqual({
            pid: PUBLISHED_PID,
            startIdentity: PUBLISHED_START_IDENTITY,
          });
          expect(state.linuxTeardownSettled).not.toHaveBeenCalled();
          await expect(tryResumePark(before)).resolves.toMatchObject({
            kind: "busy",
            holder: { pid: process.pid },
          });
        } finally {
          state.processExited = true;
          await command;
        }
        const result = await command;
        expect(result.kind).toBe("resolved");
        if (result.kind !== "resolved") {
          throw new Error(
            `service ${route.name} failed: ${String(result.error)}`,
          );
        }

        expect(state.actuatorCalls).toEqual([route.actuator]);
        expect(state.stopGateAuthorizations).toBe(
          route.name === "stop" ? 1 : 0,
        );
        expect(
          state.publishedProcessChecks.every(
            (check) =>
              check.pid === PUBLISHED_PID &&
              check.startIdentity === PUBLISHED_START_IDENTITY,
          ),
        ).toBe(true);
        expect(state.linuxTeardownSettled).toHaveBeenCalledTimes(1);
        expect(state.linuxTeardownSettled).toHaveBeenCalledWith(
          serviceLabelFor("production"),
          route.name === "stop" ? "stop" : "disable",
          null,
        );
        const fenced = await attemptRecord();
        expect(fenced).toEqual({
          ...before,
          sequence: before.sequence + 1,
        });
        await expect(tryResumePark(before)).resolves.toMatchObject({
          kind: "rejected",
          reason: "intent-not-legal",
        });
        expect(await attemptRecord()).toEqual(fenced);
        state.afterTeardownProbe = null;
      }
    },
  );

  it.each(["waiting-for-work", "matching-activation-park"] as const)(
    "refuses teardown when the bound %s continuation claims first",
    async (attemptKind) => {
      useLinuxPlatform();
      await seedAttempt(attemptKind, await seedInstall());
      const parked = await attemptRecord();
      await expect(tryResumePark(parked)).resolves.toMatchObject({
        kind: "committed",
        record: { execution: "active" },
      });
      const active = recordBytes();
      const routes = await cliRoutes();
      for (const route of routes) {
        await expect(route.run()).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
        });
      }
      expect(state.actuatorCalls).toEqual([]);
      expect(recordBytes()).toBe(active);
    },
  );

  it.each([
    [
      "stop",
      `host stop: the host (pid=${PUBLISHED_PID}) is still running after the stop request; stop did not take effect. Re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).`,
    ],
    ["disable", "Could not confirm that the host stopped. Retry the command."],
  ] as const)(
    "keeps the waiting update and installed bytes intact when %s leaves the host alive",
    async (routeName, message) => {
      useLinuxPlatform();
      const install = await seedInstall();
      const beforeBytes = await seedAttempt("waiting-for-work", install);
      const originalExecutable = readFileSync(install.executablePath, "utf8");
      publishPidMetadata({});
      state.trackPublishedExit = true;
      state.publishedPid = PUBLISHED_PID;
      state.publishedStartIdentity = PUBLISHED_START_IDENTITY;
      const firstProbe = Promise.withResolvers<void>();
      state.afterTeardownProbe = () => firstProbe.resolve();
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
      });

      const route = await cliRoute(routeName);
      if (routeName === "stop") state.hostStopHandshake = "emulate";
      const outcome = route.run().then(
        (value) => ({ kind: "resolved" as const, value }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      await firstProbe.promise;
      expect(state.processExited).toBe(false);
      expect(state.actuatorCalls).toEqual([route.actuator]);

      await vi.advanceTimersByTimeAsync(HOST_EXIT_WAIT_MS);
      const result = await outcome;

      expect(result.kind).toBe("rejected");
      if (result.kind !== "rejected") {
        throw new Error("stop unexpectedly accepted a live published host");
      }
      expect(result.error).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message,
        exitCode: 1,
      });
      expect(recordBytes()).toBe(beforeBytes);
      expect(readFileSync(install.executablePath, "utf8")).toBe(
        originalExecutable,
      );
      expect(state.actuatorCalls).toEqual([route.actuator]);
      expect(state.linuxTeardownSettled).not.toHaveBeenCalled();
    },
  );

  it("advances a parked attempt when Disable finds no published host process", async () => {
    useLinuxPlatform();
    const install = await seedInstall();
    await seedAttempt("waiting-for-work", install);
    const before = await attemptRecord();
    const disable = (await cliRoutes()).find(
      (route) => route.name === "disable",
    );
    if (disable === undefined) throw new Error("service disable route missing");

    await disable.run();

    expect(state.actuatorCalls).toEqual(["uninstall"]);
    expect(state.publishedProcessChecks).toEqual([]);
    expect(state.linuxTeardownSettled).toHaveBeenCalledTimes(1);
    expect(state.linuxTeardownSettled).toHaveBeenCalledWith(
      serviceLabelFor("production"),
      "disable",
      null,
    );
    expect(await attemptRecord()).toEqual({
      ...before,
      sequence: before.sequence + 1,
    });
  });

  it.each([
    ["stop", "requested stop for service 'ai.traycer.host'"],
    ["force-stop", "force-stopped service 'ai.traycer.host'"],
    ["if-idle-stop", "requested stop for service 'ai.traycer.host'"],
    ["disable", "service 'ai.traycer.host' deregistered"],
  ] as const)(
    "keeps the released %s result without a waiting update, even with earlier stop evidence",
    async (routeName, human) => {
      useLinuxPlatform();
      await seedInstall();
      const retained = writeTeardownProcesses([RETAINED_PROCESS]);
      state.trackPublishedExit = true;
      setProcessVerdict(RETAINED_PROCESS, "current");
      const route = await cliRoute(routeName);

      await expect(route.run()).resolves.toMatchObject({ human, exitCode: 0 });
      expect(state.actuatorCalls).toEqual([route.actuator]);
      expect(state.publishedProcessChecks).toEqual([]);
      expect(state.linuxTeardownSettled).not.toHaveBeenCalled();
      expect(teardownProcessesBytes()).toBe(retained);
    },
  );

  it("keeps the released Remove refusal for a surviving host without a waiting update", async () => {
    useLinuxPlatform();
    const install = await seedInstall();
    const retained = writeTeardownProcesses([RETAINED_PROCESS]);
    state.onUninstall = () => publishPidMetadata({});
    state.trackPublishedExit = true;
    setProcessVerdict(
      { pid: PUBLISHED_PID, startIdentity: PUBLISHED_START_IDENTITY },
      "current",
    );

    await expect(runFullHostRemove()).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      message:
        "host uninstall: the host did not stop, so its install was kept. If it is not responding, run 'traycer host uninstall --all --force' to stop it and remove the install (running terminal sessions and in-flight agent work will be killed).",
      exitCode: 1,
    });
    expect(existsSync(install.executablePath)).toBe(true);
    expect(teardownProcessesBytes()).toBe(retained);
    expect(state.linuxTeardownSettled).not.toHaveBeenCalled();
  });

  it.each([
    ["waiting-for-work", "waiting-for-work"],
    ["waiting-to-activate", "matching-activation-park"],
  ] as const)(
    "%s Disable retains a surviving receipt process when pid.json is absent",
    async (_name, attemptKind) => {
      useLinuxPlatform();
      const install = await seedInstall();
      const parkBytes = await seedAttempt(attemptKind, install);
      const receiptBytes = writeTeardownProcesses([RETAINED_PROCESS]);
      expect(existsSync(hostPidMetadataPath("production"))).toBe(false);
      state.trackPublishedExit = true;
      setProcessVerdict(RETAINED_PROCESS, "current");

      await expect((await cliRoute("disable")).run()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      });

      expect(state.actuatorCalls).toEqual(["uninstall"]);
      expect(state.publishedProcessChecks).toContainEqual({
        pid: RETAINED_PROCESS.pid,
        startIdentity: RETAINED_PROCESS.startIdentity,
      });
      expect(teardownProcessesBytes()).toBe(receiptBytes);
      await expect(
        readHostTeardownProcesses(hostHomeDir("production")),
      ).resolves.toEqual([RETAINED_PROCESS]);
      expect(recordBytes()).toBe(parkBytes);
    },
  );

  it.each([
    ["waiting-for-work", "dead"],
    ["waiting-for-work", "mismatch"],
    ["waiting-to-activate", "dead"],
    ["waiting-to-activate", "mismatch"],
  ] as const)(
    "%s Disable retires retained evidence when a retry returns %s for the old process",
    async (phase, verdict) => {
      useLinuxPlatform();
      const install = await seedInstall();
      const attemptKind =
        phase === "waiting-for-work"
          ? "waiting-for-work"
          : "matching-activation-park";
      const park = await seedAttempt(attemptKind, install);
      const before = await attemptRecord();
      writeTeardownProcesses([RETAINED_PROCESS]);
      state.trackPublishedExit = true;
      setProcessVerdict(RETAINED_PROCESS, "current");
      const disable = await cliRoute("disable");

      await expect(disable.run()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      });
      expect(teardownProcessesBytes()).toBe(
        `${JSON.stringify({ v: 1, processes: [RETAINED_PROCESS] })}\n`,
      );

      setProcessVerdict(RETAINED_PROCESS, verdict);
      await disable.run();

      expect(state.actuatorCalls).toEqual(["uninstall", "uninstall"]);
      expect(
        await readHostTeardownProcesses(hostHomeDir("production")),
      ).toEqual([]);
      expect(existsSync(teardownProcessesPath())).toBe(false);
      const fenced = await attemptRecord();
      expect(fenced).toEqual({ ...before, sequence: before.sequence + 1 });
      expect(recordBytes()).not.toBe(park);
    },
  );

  it.each([
    ["waiting-for-work", "stop", "unreachable"],
    ["waiting-to-activate", "stop", "unreachable"],
    ["waiting-for-work", "force-stop", "missing"],
    ["waiting-to-activate", "force-stop", "missing"],
  ] as const)(
    "%s refuses %s when guarded dispatch is %s",
    async (phase, routeName, failureKind) => {
      useLinuxPlatform();
      const install = await seedInstall();
      const attemptKind =
        phase === "waiting-for-work"
          ? "waiting-for-work"
          : "matching-activation-park";
      const parkBytes = await seedAttempt(attemptKind, install);
      const parked = await attemptRecord();
      publishPidMetadata({});
      state.trackPublishedExit = true;
      state.publishedPid = PUBLISHED_PID;
      state.publishedStartIdentity = PUBLISHED_START_IDENTITY;
      state.hostStopHandshake = routeName === "stop" ? "rpc" : "none";
      state.hostRpcFailure =
        failureKind === "missing"
          ? new HostCapabilityMissingError(
              "hostUpdateDispatchesGuarded",
              "fixture-request",
              "host.open",
            )
          : new HostTransportFailureError({
              code: "RPC_ERROR",
              message: "host endpoint is unreachable",
              requestId: "fixture-request",
              method: "lifecycle.claimShutdown",
              fatalDetails: null,
            });
      const route = await cliRoute(routeName);

      await expect(route.run()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
        details: { phase },
      });

      expect(state.hostRpcCalls).toEqual([
        {
          kind: routeName === "stop" ? "claim" : "preflight",
          method: routeName === "stop" ? "lifecycle.claimShutdown" : null,
          capability: "hostUpdateDispatchesGuarded",
        },
      ]);
      expect(state.actuatorCalls).toEqual([]);
      expect(existsSync(teardownProcessesPath())).toBe(false);
      expect(recordBytes()).toBe(parkBytes);
      expect(await attemptRecord()).toEqual(parked);
    },
  );

  it.each([
    ["waiting-for-work", "stop"],
    ["waiting-to-activate", "stop"],
    ["waiting-for-work", "force-stop"],
    ["waiting-to-activate", "force-stop"],
    ["waiting-for-work", "disable"],
    ["waiting-to-activate", "disable"],
  ] as const)(
    "refuses %s %s on an unreadable receipt before its actuator",
    async (phase, routeName) => {
      useLinuxPlatform();
      const install = await seedInstall();
      const attemptKind =
        phase === "waiting-for-work"
          ? "waiting-for-work"
          : "matching-activation-park";
      const parkBytes = await seedAttempt(attemptKind, install);
      const unreadableBytes = "{invalid receipt\n";
      writeFileSync(teardownProcessesPath(), unreadableBytes);

      await expect((await cliRoute(routeName)).run()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      });

      expect(state.actuatorCalls).toEqual([]);
      expect(state.hostRpcCalls).toEqual([]);
      expect(recordBytes()).toBe(parkBytes);
      expect(teardownProcessesBytes()).toBe(unreadableBytes);
      expect(state.publishedProcessChecks).toEqual([]);
    },
  );

  it("retains a Disable successor even if it unpublishes before retry", async () => {
    useLinuxPlatform();
    const install = await seedInstall();
    const parkBytes = await seedAttempt("waiting-for-work", install);
    writeTeardownProcesses([RETAINED_PROCESS]);
    expect(existsSync(hostPidMetadataPath("production"))).toBe(false);
    state.trackPublishedExit = true;
    setProcessVerdict(RETAINED_PROCESS, "dead");
    setProcessVerdict(SUCCESSOR_PROCESS, "current");
    state.onUninstall = () => {
      publishPidMetadata({
        pid: SUCCESSOR_PROCESS.pid,
        processStartIdentity: SUCCESSOR_PROCESS.startIdentity,
      });
    };

    await expect((await cliRoute("disable")).run()).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });

    expect(state.actuatorCalls).toEqual(["uninstall"]);
    expect(await readHostTeardownProcesses(hostHomeDir("production"))).toEqual([
      RETAINED_PROCESS,
      SUCCESSOR_PROCESS,
    ]);
    expect(recordBytes()).toBe(parkBytes);
    expect(state.publishedProcessChecks).toContainEqual({
      pid: SUCCESSOR_PROCESS.pid,
      startIdentity: SUCCESSOR_PROCESS.startIdentity,
    });
    expect(state.publishedProcessChecks).toContainEqual({
      pid: RETAINED_PROCESS.pid,
      startIdentity: RETAINED_PROCESS.startIdentity,
    });

    state.onUninstall = null;
    rmSync(hostPidMetadataPath("production"));
    state.publishedProcessChecks = [];
    await expect((await cliRoute("disable")).run()).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });
    expect(state.publishedProcessChecks).toContainEqual(SUCCESSOR_PROCESS);
    expect(recordBytes()).toBe(parkBytes);
  });

  it("retains a successor published after Disable reads a stale post-stop PID", async () => {
    useLinuxPlatform();
    const parkBytes = await seedAttempt(
      "waiting-for-work",
      await seedInstall(),
    );
    state.trackPublishedExit = true;
    setProcessVerdict(RETAINED_PROCESS, "dead");
    setProcessVerdict(SUCCESSOR_PROCESS, "current");
    publishPidMetadata({
      pid: RETAINED_PROCESS.pid,
      processStartIdentity: RETAINED_PROCESS.startIdentity,
    });
    state.linuxTeardownSettled.mockImplementationOnce(async () => {
      state.afterTeardownProbe = () => {
        publishPidMetadata({
          pid: SUCCESSOR_PROCESS.pid,
          processStartIdentity: SUCCESSOR_PROCESS.startIdentity,
        });
      };
      return true;
    });

    await expect((await cliRoute("disable")).run()).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });
    expect(await readHostTeardownProcesses(hostHomeDir("production"))).toEqual([
      RETAINED_PROCESS,
      SUCCESSOR_PROCESS,
    ]);
    expect(recordBytes()).toBe(parkBytes);
  });

  it.each([
    ["waiting-for-work", "waiting-for-work"],
    ["waiting-to-activate", "matching-activation-park"],
  ] as const)(
    "full Remove keeps the install and retained-only %s receipt while its process is live",
    async (_phase, attemptKind) => {
      useLinuxPlatform();
      const install = await seedInstall();
      const parkBytes = await seedAttempt(attemptKind, install);
      const receiptBytes = writeTeardownProcesses([RETAINED_PROCESS]);
      const installedBytes = readFileSync(install.executablePath, "utf8");
      expect(existsSync(hostPidMetadataPath("production"))).toBe(false);
      state.trackPublishedExit = true;
      setProcessVerdict(RETAINED_PROCESS, "current");

      await expect(runFullHostRemove()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        message:
          "host uninstall: the host did not stop, so its install was kept. If it is not responding, run 'traycer host uninstall --all --force' to stop it and remove the install (running terminal sessions and in-flight agent work will be killed).",
        exitCode: 1,
      });

      expect(state.actuatorCalls).toEqual(["uninstall"]);
      expect(state.linuxTeardownSettled).toHaveBeenCalledTimes(1);
      expect(state.linuxTeardownSettled).toHaveBeenCalledWith(
        serviceLabelFor("production"),
        "disable",
        null,
      );
      expect(readFileSync(install.executablePath, "utf8")).toBe(installedBytes);
      expect(recordBytes()).toBe(parkBytes);
      expect(teardownProcessesBytes()).toBe(receiptBytes);
      await expect(
        readHostTeardownProcesses(hostHomeDir("production")),
      ).resolves.toEqual([RETAINED_PROCESS]);
      expect(state.publishedProcessChecks).toContainEqual({
        pid: RETAINED_PROCESS.pid,
        startIdentity: RETAINED_PROCESS.startIdentity,
      });
    },
  );

  it.each([
    ["waiting-for-work", "dead"],
    ["waiting-for-work", "mismatch"],
    ["waiting-to-activate", "dead"],
    ["waiting-to-activate", "mismatch"],
  ] as const)(
    "full Remove retires a %s receipt process after retry proves it %s",
    async (phase, verdict) => {
      useLinuxPlatform();
      const install = await seedInstall();
      const attemptKind =
        phase === "waiting-for-work"
          ? "waiting-for-work"
          : "matching-activation-park";
      const parkBytes = await seedAttempt(attemptKind, install);
      writeTeardownProcesses([RETAINED_PROCESS]);
      state.trackPublishedExit = true;
      setProcessVerdict(RETAINED_PROCESS, "current");

      await expect(runFullHostRemove()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        exitCode: 1,
      });
      expect(recordBytes()).toBe(parkBytes);
      expect(teardownProcessesBytes()).toBe(
        `${JSON.stringify({ v: 1, processes: [RETAINED_PROCESS] })}\n`,
      );

      setProcessVerdict(RETAINED_PROCESS, verdict);
      const result = await runFullHostRemove();

      expect(result).toMatchObject({
        exitCode: 0,
        data: { removedInstallDir: true },
      });
      expect(state.actuatorCalls).toEqual(["uninstall", "uninstall"]);
      expect(state.linuxTeardownSettled).toHaveBeenCalledTimes(2);
      expect(state.linuxTeardownSettled).toHaveBeenNthCalledWith(
        1,
        serviceLabelFor("production"),
        "disable",
        null,
      );
      expect(state.linuxTeardownSettled).toHaveBeenNthCalledWith(
        2,
        serviceLabelFor("production"),
        "disable",
        null,
      );
      expect(existsSync(hostInstallDir("production"))).toBe(false);
      expect(existsSync(install.executablePath)).toBe(false);
      expect(existsSync(teardownProcessesPath())).toBe(false);
      expect(
        existsSync(updateAttemptRecordPath(hostHomeDir("production"))),
      ).toBe(false);
      expect(
        await readHostTeardownProcesses(hostHomeDir("production")),
      ).toEqual([]);
      expect(await readUpdateAttemptRecord(hostHomeDir("production"))).toEqual({
        kind: "absent",
      });
    },
  );

  it("full Remove leaves malformed receipt bytes opaque while removing the install", async () => {
    useLinuxPlatform();
    const install = await seedInstall();
    await seedAttempt("waiting-for-work", install);
    const unreadableBytes = "{malformed teardown receipt\n";
    writeFileSync(teardownProcessesPath(), unreadableBytes);

    const result = await runFullHostRemove();

    expect(result).toMatchObject({
      exitCode: 0,
      data: { removedInstallDir: true },
    });
    expect(state.actuatorCalls).toEqual(["uninstall"]);
    expect(existsSync(hostInstallDir("production"))).toBe(false);
    expect(teardownProcessesBytes()).toBe(unreadableBytes);
    expect(await readUpdateAttemptRecord(hostHomeDir("production"))).toEqual({
      kind: "absent",
    });
  });

  it.each([
    "successor saved",
    "rename refused",
    "start stamp unavailable",
  ] as const)(
    "full Remove on a successor during registration proof (%s)",
    async (outcome) => {
      const unstamped = outcome === "start stamp unavailable";
      if (unstamped) useMacPlatform();
      else useLinuxPlatform();
      if (unstamped) state.macRemovalSlotEmpty.mockResolvedValue(true);
      const install = await seedInstall();
      const parkBytes = await seedAttempt("waiting-for-work", install);
      const receiptBytes = writeTeardownProcesses([RETAINED_PROCESS]);
      state.trackPublishedExit = true;
      setProcessVerdict(RETAINED_PROCESS, "dead");
      setProcessVerdict(SUCCESSOR_PROCESS, "current");
      const entered = Promise.withResolvers<void>();
      const settled = Promise.withResolvers<boolean>();
      const teardownSettled = unstamped
        ? state.macosTeardownSettled
        : state.linuxTeardownSettled;
      teardownSettled.mockImplementationOnce(() => {
        entered.resolve();
        return settled.promise;
      });

      const removing = runFullHostRemove();
      await entered.promise;
      publishPidMetadata({
        pid: SUCCESSOR_PROCESS.pid,
        processStartIdentity: unstamped
          ? null
          : SUCCESSOR_PROCESS.startIdentity,
      });
      if (outcome === "rename refused") {
        state.receiptRenameError = Object.assign(
          new Error("fixture filesystem details must not be logged"),
          { code: "EIO" },
        );
      }
      settled.resolve(true);

      await expect(removing).rejects.toMatchObject({
        code:
          outcome === "successor saved"
            ? CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING
            : CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        exitCode: 1,
        ...(outcome !== "successor saved" && {
          message:
            "Traycer couldn't confirm an earlier host stop finished. Run 'traycer host restart', then try again.",
        }),
      });
      expect(existsSync(install.executablePath)).toBe(true);
      expect(recordBytes()).toBe(parkBytes);
      if (outcome !== "successor saved") {
        expect(teardownProcessesBytes()).toBe(receiptBytes);
        expect(
          readdirSync(hostHomeDir("production")).filter(
            (name) =>
              name.startsWith("teardown-processes.json.") &&
              name.endsWith(".tmp"),
          ),
        ).toEqual([]);
        const rows = readFileSync(cliLogPath("production"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        expect(rows.filter((row) => row.level === "warn")).toEqual([
          {
            timestamp: expect.any(String),
            level: "warn",
            message:
              "Traycer couldn't confirm an earlier host stop finished. Run 'traycer host restart', then try again.",
            fields: {
              slot: "production",
              errorClass: unstamped
                ? "TeardownSuccessorIdentityUnavailable"
                : "HostTeardownProcessEvidenceError",
            },
            error: null,
          },
        ]);
        return;
      }
      expect(
        await readHostTeardownProcesses(hostHomeDir("production")),
      ).toEqual([RETAINED_PROCESS, SUCCESSOR_PROCESS]);
      rmSync(hostPidMetadataPath("production"));
      await expect(runFullHostRemove()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        exitCode: 1,
      });
      expect(existsSync(install.executablePath)).toBe(true);
      expect(recordBytes()).toBe(parkBytes);
    },
  );
});
