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
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { updateAttemptRecordPath } from "@traycer-clients/shared/host-update";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import type { HostInstallRecord } from "../../manifest/host-install";
import { writeHostInstallRecord } from "../../manifest/host-install";
import type { CommandContext } from "../../runner/runner";
import type { ServiceInstallArgs } from "../service-install";
import { CLI_ERROR_CODES } from "../../runner/errors";
import { hostHomeDir, hostInstallDir } from "../../store/paths";
import { writeAttemptRecordForEnvironment } from "./attempt-record-test-support";

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const state = vi.hoisted(() => ({
  actuatorCalls: [] as string[],
  idleProbe: vi.fn(),
}));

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
      },
      status: async () => ({
        state: "stopped" as const,
        version: null,
        listenUrl: null,
        pid: null,
      }),
      stop: async () => {
        state.actuatorCalls.push("stop");
      },
      start: async () => undefined,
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

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
const ORIGINAL_PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");
let workHome: string;

const INSTALLED_VERSION = "1.7.0";
const ATTEMPT_ID = "teardown-active-attempt";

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
  readonly run: () => Promise<unknown>;
  readonly actuator: "stop" | "uninstall";
  readonly idleGate: boolean;
};

async function cliRoutes(): Promise<readonly Route[]> {
  const [{ buildHostStopCommand }, { serviceUninstallCommand }] =
    await Promise.all([import("../host-stop"), import("../service-uninstall")]);
  return [
    {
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
      run: () => serviceUninstallCommand(fakeCtx()),
      actuator: "uninstall",
      idleGate: false,
    },
  ];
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

async function runServiceInstall(args: ServiceInstallArgs): Promise<unknown> {
  const { buildServiceInstallCommand } = await import("../service-install");
  return buildServiceInstallCommand(args)(fakeCtx());
}

async function runServiceUninstall(): Promise<unknown> {
  const { serviceUninstallCommand } = await import("../service-uninstall");
  return serviceUninstallCommand(fakeCtx());
}

beforeEach(async () => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-host-lifecycle-attempt-"));
  osHome.current = workHome;
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  vi.resetModules();
  state.actuatorCalls = [];
  state.idleProbe.mockReset();
  state.idleProbe.mockResolvedValue(undefined);
  const { hostHomeDir: resolveHome } = await import("../../store/paths");
  expect(resolveHome("production").startsWith(workHome)).toBe(true);
  rmSync(resolveHome("production"), { recursive: true, force: true });
});

afterEach(() => {
  if (ORIGINAL_PLATFORM !== undefined) {
    Object.defineProperty(process, "platform", ORIGINAL_PLATFORM);
  }
  if (ORIGINAL_HOME === undefined) delete process.env.HOME;
  else process.env.HOME = ORIGINAL_HOME;
  if (ORIGINAL_USERPROFILE === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = ORIGINAL_USERPROFILE;
  osHome.current = "";
  rmSync(workHome, { recursive: true, force: true });
});

describe("CLI lifecycle teardown while a durable update attempt is active", () => {
  it.each(["active-applying", "waiting-for-work"] as const)(
    "%s records are handled by each real stop and standalone-uninstall route",
    async (attemptKind) => {
      const install = await seedInstall();
      const expectedBytes = await seedAttempt(attemptKind, install);
      const routes = await cliRoutes();

      for (const route of routes) {
        state.actuatorCalls = [];
        state.idleProbe.mockClear();
        if (attemptKind === "active-applying") {
          await expect(route.run()).rejects.toMatchObject({
            code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
          });
          expect(state.actuatorCalls).toEqual([]);
          expect(state.idleProbe).not.toHaveBeenCalled();
        } else {
          await route.run();
          expect(state.actuatorCalls).toEqual([route.actuator]);
          expect(state.idleProbe).toHaveBeenCalledTimes(route.idleGate ? 1 : 0);
        }
        expect(recordBytes()).toBe(expectedBytes);
      }
    },
  );

  it("lets explicit Disable → ordinary Enable run through a matching activation park", async () => {
    useMacPlatform();
    const install = await seedInstall();
    const expectedBytes = await seedAttempt(
      "matching-activation-park",
      install,
    );

    const disabled = await runServiceUninstall();
    expect(disabled).toMatchObject({ exitCode: 0 });
    expect(state.actuatorCalls).toEqual(["uninstall"]);

    const enabled = await runServiceInstall(serviceInstallArgs({}));
    expect(enabled).toMatchObject({ exitCode: 0 });
    expect(state.actuatorCalls).toEqual(["uninstall", "install"]);
    expect(recordBytes()).toBe(expectedBytes);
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
});
