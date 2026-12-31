import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { formatDarwinProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import { noteHostUpdateIdleCapability } from "@traycer/protocol/framework/host-update-idle-capability";
import type { ResponseOfMethod } from "../../../../shared/host-transport/host-messenger";
import type { HostAuth } from "../../internal/host-auth";
import type { HostPidMetadata } from "../../host/pid-metadata";
import type { HostInstallRecord } from "../../manifest/host-install";
import type {
  RestartStop,
  ServiceController,
  ServiceLabel,
  StopServiceOptions,
} from "../../service";

type HostStatusResponse = ResponseOfMethod<HostRpcRegistry, "host.status">;

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const fixture = vi.hoisted(() => ({
  home: "",
  status: null as HostStatusResponse | null,
  pidMetadata: null as HostPidMetadata | null,
  skipStoreFormatFloors: false,
  resolveHostAuth: vi.fn(),
  hostRpc: vi.fn(),
  activityBusy: vi.fn(),
  // The macOS controller on a Mac whose host the Desktop app's agent runs:
  // `status` reports that registration as `externally-managed`. A member the
  // activation path never calls fails the test if it is reached.
  serviceController: {
    install: async () => {
      throw new Error("install is not on the activation path");
    },
    uninstall: async () => {
      throw new Error("uninstall is not on the activation path");
    },
    status: vi.fn<ServiceController["status"]>(),
    stop: async () => {
      throw new Error("stop is not on the activation path");
    },
    start: async () => {
      throw new Error("start is not on the activation path");
    },
    restart: async () => {
      throw new Error("restart is not on the activation path");
    },
    hostStartAdoptionLabel: async (label: { readonly id: string }) => label.id,
    stopForRestart: vi.fn<ServiceController["stopForRestart"]>(async () => ({
      forcedRecycle: false,
    })),
    relaunchAfterRestart: vi.fn<ServiceController["relaunchAfterRestart"]>(
      async () => {},
    ),
    relaunchRegistration: vi.fn<ServiceController["relaunchRegistration"]>(),
    takeoverDesktopRegistration: async () => {
      throw new Error("takeover is not on the activation path");
    },
    retireCompetingRegistration: async () => ({
      kind: "not-applicable" as const,
    }),
  } satisfies ServiceController,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fixture.home || actual.tmpdir() };
});

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  const { join } = await import("node:path");
  // The executor's lock and attempt writes need an explicit fixture root.
  // The homedir mock also covers the protocol helpers that resolve their own paths.
  const hostHomeDir = (): string => {
    if (fixture.home === "") throw new Error("host home fixture is missing");
    return join(fixture.home, ".traycer", "host");
  };
  return {
    ...actual,
    hostHomeDir,
    hostPidMetadataPath: () => actual.hostPidMetadataPathIn(hostHomeDir()),
  };
});

vi.mock("../../internal/host-auth", () => ({
  resolveHostAuth: (...args: unknown[]) => fixture.resolveHostAuth(...args),
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    resolveEndpoint: async () => ({
      hostId: "host-local",
      websocketUrl: "ws://127.0.0.1:5150/rpc",
    }),
    callHostUpdateRpcAtEndpoint: (
      method: string,
      params: unknown,
      endpoint: unknown,
      preflight: { readonly auth: HostAuth; readonly dispatch: unknown } | null,
    ) =>
      preflight === null
        ? fixture.hostRpc(method, params, endpoint)
        : fixture.hostRpc(
            method,
            params,
            endpoint,
            preflight.auth,
            preflight.dispatch,
          ),
  };
});

vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/pid-metadata")>();
  const metadata = (): HostPidMetadata => {
    const current = fixture.pidMetadata;
    if (current === null) throw new Error("pid metadata fixture is missing");
    return current;
  };
  return {
    ...actual,
    readHostPidMetadata: async () => metadata(),
    readHostPidMetadataEvidence: async () => ({
      kind: "read" as const,
      metadata: metadata(),
    }),
  };
});

vi.mock(
  "@traycer-clients/shared/host-client/host-activity-probe",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-activity-probe")
      >();
    return {
      ...actual,
      probeHostActivityBusy: (...args: unknown[]) =>
        fixture.activityBusy(...args),
    };
  },
);

vi.mock("../../service/home-binding", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      accountHome: () => fixture.home,
      processHome: () => fixture.home,
    },
  };
});

vi.mock("../../host/update-service-unstartable", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../host/update-service-unstartable")
    >();
  return {
    ...actual,
    refuseUpdateOverUnstartableService: async () => null,
  };
});

vi.mock("../../host/store-format-floor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/store-format-floor")>();
  return {
    ...actual,
    assertHostStoreFormatFloor: async (
      args: Parameters<typeof actual.assertHostStoreFormatFloor>[0],
    ) => {
      if (fixture.skipStoreFormatFloors) return;
      return actual.assertHostStoreFormatFloor(args);
    },
    assertStoreFormatFloorAfterStop: async (
      args: Parameters<typeof actual.assertStoreFormatFloorAfterStop>[0],
    ) => {
      if (fixture.skipStoreFormatFloors) return;
      return actual.assertStoreFormatFloorAfterStop(args);
    },
  };
});

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => fixture.serviceController,
  };
});

import {
  hostHomeDir,
  hostInstallDir,
  hostPidMetadataPath,
  hostStagedDir,
} from "../../store/paths";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  readHostStagedRecord,
  writeHostStagedRecordAt,
} from "../../manifest/host-staged";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import { verifyServiceMutationAuthority } from "../../service/mutation-authority";
import { requireCooperativeShutdown } from "../../service/platforms/required-cooperative-stop";
import { __setAsyncProcessStartIdentityReaderForTest } from "../../store/process-identity";
import {
  __setAsyncProcessLivenessReaderForTest,
  __setProcessStartIdentityReaderForTest,
} from "@traycer-clients/shared/host-lock/process-identity";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  readHostUpdateLastAttempt,
  readUpdateAttemptRecord,
  writeHostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import type { CommandContext } from "../../runner/runner";
import type { HostStagedRecord } from "../../manifest/host-staged";
import { createMacosController } from "../../service/platforms/macos";
import { buildHostActivationHandoffCommand } from "../host-activation-handoff";
import { hostStatusCommand } from "../host-status";
import { buildHostApplyCommand } from "../host-apply";
import { buildHostUpdateCommand } from "../host-update";
import type { HostUpdateArgs } from "../host-update";
import { submitDesktopActivationHandoff } from "../../host/desktop-activation-handoff";

const ENVIRONMENT = "production";
const INSTALLED_VERSION = "1.7.0";
const TARGET_VERSION = "1.8.0";
const TARGET_RUNTIME_VERSION = "runtime-installed-2";
const STAGE_FINGERPRINT = "activation-stage-1.8.0";
const INSTALLED_RUNTIME_VERSION = "runtime-installed-1";
const RUNNING_RUNTIME_VERSION = "runtime-running-1";
const FAKE_AUTH: HostAuth = {
  token: "fixture-bearer",
  authnBaseUrl: "https://auth.example.test",
  userId: "fixture-user",
};
const ORIGINAL_PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");

function statusResponse(): HostStatusResponse {
  return {
    ready: true,
    hostVersion: RUNNING_RUNTIME_VERSION,
    protocolVersion: { major: 1, minor: 3 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: { kind: "none" },
    updateTransaction: { recordSchemaVersion: 2, authority: "attempt" },
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: false,
    previousExit: null,
    recordsHub: false,
  };
}

function installRecord(): HostInstallRecord {
  return {
    installId: "installed-generation-1",
    version: INSTALLED_VERSION,
    runtimeVersion: INSTALLED_RUNTIME_VERSION,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: INSTALLED_VERSION },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: join(hostInstallDir(ENVIRONMENT), "traycer-host"),
    executableSha256: null,
  };
}

async function writeVerifiedInstalledHost(): Promise<HostInstallRecord> {
  const executable = "installed host bytes";
  const installed = {
    ...installRecord(),
    executableSha256: createHash("sha256").update(executable).digest("hex"),
  };
  await writeFile(installed.executablePath, executable, { mode: 0o755 });
  await writeHostInstallRecord(ENVIRONMENT, installed);
  return installed;
}

function stagedRecord(install: HostInstallRecord): HostStagedRecord {
  return {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: STAGE_FINGERPRINT,
    version: TARGET_VERSION,
    runtimeVersion: TARGET_RUNTIME_VERSION,
    archiveSha256: "c".repeat(64),
    sizeBytes: 1,
    source: { kind: "registry", value: TARGET_VERSION },
    signatureKeyId: "test-key",
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    executablePath: "traycer-host",
    platform: install.platform,
    arch: install.arch,
    executableSha256: null,
  };
}

async function publishHostProcess(
  pid: number,
  version: string,
  startIdentity: string,
): Promise<void> {
  const current = fixture.pidMetadata;
  if (current === null) throw new Error("pid metadata fixture is missing");
  const published = {
    ...current,
    pid,
    version,
    processStartIdentity: startIdentity,
    processStartIdentityRead: "present" as const,
  };
  fixture.pidMetadata = published;
  await writeFile(hostPidMetadataPath(ENVIRONMENT), JSON.stringify(published));
}

async function publishInstalledRunningHost(
  startIdentity: string,
): Promise<void> {
  const currentStatus = fixture.status;
  if (currentStatus === null) throw new Error("host status fixture is missing");
  await publishHostProcess(
    process.pid,
    INSTALLED_RUNTIME_VERSION,
    startIdentity,
  );
  fixture.status = {
    ...currentStatus,
    hostVersion: INSTALLED_RUNTIME_VERSION,
  };
}

function isUpdateCauseClaim(params: unknown): boolean {
  return (
    typeof params === "object" &&
    params !== null &&
    "intent" in params &&
    params.intent === "restart" &&
    "restartCause" in params &&
    params.restartCause === "update"
  );
}

function commandContext(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: true,
      environment: ENVIRONMENT,
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    },
    output: {
      progress: () => undefined,
      human: () => undefined,
      humanRequired: () => undefined,
      emitResult: () => undefined,
      emitError: () => undefined,
    },
    progress: () => undefined,
  };
}

beforeEach(async () => {
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: "darwin",
  });
  fixture.home = await mkdtemp(join(tmpdir(), "traycer-activation-handoff-"));
  fixture.status = statusResponse();
  fixture.skipStoreFormatFloors = false;
  fixture.pidMetadata = {
    pid: process.pid,
    hostId: "host-local",
    version: RUNNING_RUNTIME_VERSION,
    websocketUrl: "ws://127.0.0.1:5150/rpc",
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: null,
    processStartIdentityRead: "absent",
    layer0: null,
    layer0Slot: null,
  };
  fixture.resolveHostAuth.mockReset().mockResolvedValue(FAKE_AUTH);
  fixture.hostRpc.mockReset().mockImplementation(() => {
    const status = fixture.status;
    if (status === null) throw new Error("host status fixture is missing");
    return Promise.resolve(status);
  });
  fixture.activityBusy.mockReset().mockResolvedValue(true);
  fixture.serviceController.status.mockReset().mockResolvedValue({
    state: "externally-managed",
    version: null,
    listenUrl: null,
    pid: null,
  });
  fixture.serviceController.relaunchRegistration
    .mockReset()
    .mockResolvedValue({ kind: "registered" });
  fixture.serviceController.stopForRestart
    .mockReset()
    .mockResolvedValue({ forcedRecycle: false });
  fixture.serviceController.relaunchAfterRestart
    .mockReset()
    .mockResolvedValue(undefined);
  __setAsyncProcessLivenessReaderForTest(null);
  __setAsyncProcessStartIdentityReaderForTest(null);
  await writeHostInstallRecord(ENVIRONMENT, installRecord());
});

afterEach(async () => {
  const home = fixture.home;
  fixture.home = "";
  fixture.status = null;
  fixture.pidMetadata = null;
  fixture.skipStoreFormatFloors = false;
  fixture.resolveHostAuth.mockReset();
  fixture.hostRpc.mockReset();
  fixture.activityBusy.mockReset();
  fixture.serviceController.status.mockReset();
  fixture.serviceController.relaunchRegistration.mockReset();
  fixture.serviceController.stopForRestart.mockReset();
  fixture.serviceController.relaunchAfterRestart.mockReset();
  __setAsyncProcessLivenessReaderForTest(null);
  __setAsyncProcessStartIdentityReaderForTest(null);
  vi.unstubAllEnvs();
  __setProcessStartIdentityReaderForTest(null);
  if (ORIGINAL_PLATFORM !== undefined) {
    Object.defineProperty(process, "platform", ORIGINAL_PLATFORM);
  }
  await rm(home, { recursive: true, force: true });
});

describe("host activation-handoff command", () => {
  it("does not create an attempt when the authenticated status lacks the capability", async () => {
    await expect(
      buildHostActivationHandoffCommand(
        INSTALLED_VERSION,
        encodeInstallGeneration(installRecord()),
        false,
      )(commandContext()),
    ).resolves.toMatchObject({ data: { outcome: "unsupported" } });

    expect(fixture.resolveHostAuth).toHaveBeenCalledWith("optional");
    expect(fixture.hostRpc).toHaveBeenCalledTimes(1);
    expect(fixture.hostRpc.mock.calls[0]?.[0]).toBe("host.status");
    expect(fixture.hostRpc.mock.calls[0]?.[3]).toEqual(FAKE_AUTH);
    expect(await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT))).toEqual({
      kind: "absent",
    });
    expect(fixture.activityBusy).not.toHaveBeenCalled();
  });

  it("uses a cooperative stop for a reachable exact host without the idle capability", async () => {
    const installed = await writeVerifiedInstalledHost();
    const startIdentity = formatDarwinProcessStartIdentity(
      "Sun Jan  1 00:00:00 2023",
    );
    if (startIdentity === null)
      throw new Error("the exact process stamp fixture is invalid");
    await publishHostProcess(
      process.pid,
      RUNNING_RUNTIME_VERSION,
      startIdentity,
    );
    __setProcessStartIdentityReaderForTest((pid) =>
      pid === process.pid ? startIdentity : null,
    );
    __setAsyncProcessStartIdentityReaderForTest(async (pid) =>
      pid === process.pid ? startIdentity : null,
    );
    fixture.activityBusy.mockResolvedValue(false);
    const stopped: RestartStop = {
      forcedRecycle: false,
      cooperativeExit: true,
      shutdownMode: "require-cooperative",
      macosRawCooperativeStop: true,
    };
    fixture.serviceController.stopForRestart.mockResolvedValue(stopped);
    fixture.serviceController.relaunchAfterRestart.mockImplementation(
      async () => publishInstalledRunningHost(startIdentity),
    );

    await expect(
      buildHostActivationHandoffCommand(
        INSTALLED_VERSION,
        encodeInstallGeneration(installed),
        true,
      )(commandContext()),
    ).resolves.toMatchObject({ data: { outcome: "activated" } });

    expect(fixture.resolveHostAuth).toHaveBeenCalledWith("optional");
    expect(fixture.hostRpc).toHaveBeenCalledWith(
      "host.status",
      {},
      expect.anything(),
      FAKE_AUTH,
      expect.anything(),
    );
    expect(fixture.activityBusy).toHaveBeenCalledTimes(1);
    expect(fixture.serviceController.stopForRestart).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ai.traycer.host" }),
      {
        force: false,
        shutdownMode: "require-cooperative",
        stagedUpdate: false,
      },
    );
    expect(fixture.serviceController.relaunchAfterRestart).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ai.traycer.host" }),
      stopped,
    );
  });

  it("refuses activation when no service registration can relaunch the host", async () => {
    const installed = await writeVerifiedInstalledHost();
    const startIdentity = formatDarwinProcessStartIdentity(
      "Sun Jan  1 00:00:00 2023",
    );
    if (startIdentity === null)
      throw new Error("the exact process stamp fixture is invalid");
    await publishHostProcess(
      process.pid,
      RUNNING_RUNTIME_VERSION,
      startIdentity,
    );
    __setProcessStartIdentityReaderForTest((pid) =>
      pid === process.pid ? startIdentity : null,
    );
    __setAsyncProcessStartIdentityReaderForTest(async (pid) =>
      pid === process.pid ? startIdentity : null,
    );
    fixture.serviceController.relaunchRegistration.mockResolvedValue({
      kind: "none",
    });

    await expect(
      buildHostActivationHandoffCommand(
        INSTALLED_VERSION,
        encodeInstallGeneration(installed),
        true,
      )(commandContext()),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UPDATE_RESTART_REQUIRED,
    });

    expect(fixture.activityBusy).not.toHaveBeenCalled();
    expect(fixture.serviceController.stopForRestart).not.toHaveBeenCalled();
    expect(
      fixture.serviceController.relaunchAfterRestart,
    ).not.toHaveBeenCalled();
  });

  it("does not refuse a CLI registration launchd still holds loaded after its plist is gone", async () => {
    const installed = await writeVerifiedInstalledHost();
    const startIdentity = formatDarwinProcessStartIdentity(
      "Sun Jan  1 00:00:00 2023",
    );
    if (startIdentity === null)
      throw new Error("the exact process stamp fixture is invalid");
    await publishHostProcess(
      process.pid,
      RUNNING_RUNTIME_VERSION,
      startIdentity,
    );
    __setProcessStartIdentityReaderForTest((pid) =>
      pid === process.pid ? startIdentity : null,
    );
    __setAsyncProcessStartIdentityReaderForTest(async (pid) =>
      pid === process.pid ? startIdentity : null,
    );
    // No plist under the fixture home; launchd holds the CLI label loaded and
    // has no agent label.
    const macos = createMacosController(async (_command, args) => {
      const target = args[0] === "print" ? (args[1] ?? "") : "";
      if (target === "" || target.endsWith(".agent")) {
        return {
          stdout: "",
          stderr: "Could not find service in domain for port",
          exitCode: 113,
        };
      }
      const labelId = target.slice(target.lastIndexOf("/") + 1);
      return {
        stdout: [
          `${target} = {`,
          `\tpath = /Users/fixture/Library/LaunchAgents/${labelId}.plist`,
          "\ttype = LaunchAgent",
          "\tstate = running",
          `\tpid = ${process.pid}`,
          "}",
          "",
        ].join("\n"),
        stderr: "",
        exitCode: 0,
      };
    });
    fixture.serviceController.status.mockImplementation(macos.status);
    fixture.serviceController.relaunchRegistration.mockImplementation(
      macos.relaunchRegistration,
    );

    await buildHostActivationHandoffCommand(
      INSTALLED_VERSION,
      encodeInstallGeneration(installed),
      true,
    )(commandContext());

    // Past the refusal: it is asked before the busy probe, which parks here.
    expect(fixture.activityBusy).toHaveBeenCalled();
  });

  it.each(["missing", "unverified"] as const)(
    "declines without creating an attempt when the exact origin identity is %s",
    async (evidence) => {
      if (evidence === "unverified") {
        const current = fixture.pidMetadata;
        if (current === null)
          throw new Error("pid metadata fixture is missing");
        const startIdentity = formatDarwinProcessStartIdentity(
          "Sun Jan  1 00:00:00 2023",
        );
        if (startIdentity === null)
          throw new Error("the exact process stamp fixture is invalid");
        fixture.pidMetadata = {
          ...current,
          processStartIdentity: startIdentity,
          processStartIdentityRead: "present",
        };
        __setAsyncProcessStartIdentityReaderForTest(async () => null);
      }

      await expect(
        buildHostActivationHandoffCommand(
          INSTALLED_VERSION,
          encodeInstallGeneration(installRecord()),
          true,
        )(commandContext()),
      ).resolves.toMatchObject({ data: { outcome: "unsupported" } });

      expect(fixture.resolveHostAuth).not.toHaveBeenCalled();
      expect(fixture.hostRpc).not.toHaveBeenCalled();
      expect(fixture.activityBusy).not.toHaveBeenCalled();
      expect(fixture.serviceController.stopForRestart).not.toHaveBeenCalled();
      expect(
        fixture.serviceController.relaunchAfterRestart,
      ).not.toHaveBeenCalled();
      expect(await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT))).toEqual({
        kind: "absent",
      });
    },
  );

  it("starts from an exactly dead publication with strict shutdown and no cooperative exit", async () => {
    const installed = await writeVerifiedInstalledHost();
    const deadPid = 91_234_567;
    const startIdentity = formatDarwinProcessStartIdentity(
      "Sun Jan  1 00:00:00 2023",
    );
    if (startIdentity === null)
      throw new Error("the exact process stamp fixture is invalid");
    await publishHostProcess(deadPid, RUNNING_RUNTIME_VERSION, startIdentity);
    const readLiveness = __setAsyncProcessLivenessReaderForTest(null);
    __setAsyncProcessLivenessReaderForTest(async (pid) =>
      pid === deadPid ? "dead" : readLiveness(pid),
    );
    __setAsyncProcessStartIdentityReaderForTest(async (pid) =>
      pid === process.pid ? startIdentity : null,
    );
    const startOnly: RestartStop = {
      forcedRecycle: false,
      shutdownMode: "require-cooperative",
      macosRawCooperativeStop: true,
    };
    fixture.serviceController.stopForRestart.mockResolvedValue(startOnly);
    fixture.serviceController.relaunchAfterRestart.mockImplementation(
      async () => publishInstalledRunningHost(startIdentity),
    );

    await expect(
      buildHostActivationHandoffCommand(
        INSTALLED_VERSION,
        encodeInstallGeneration(installed),
        true,
      )(commandContext()),
    ).resolves.toMatchObject({ data: { outcome: "activated" } });

    expect(fixture.resolveHostAuth).not.toHaveBeenCalled();
    expect(fixture.activityBusy).not.toHaveBeenCalled();
    expect(fixture.serviceController.stopForRestart).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ai.traycer.host" }),
      {
        force: false,
        shutdownMode: "require-cooperative",
        stagedUpdate: false,
      },
    );
    expect(fixture.serviceController.relaunchAfterRestart).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ai.traycer.host" }),
      startOnly,
    );
  });

  it("returns the private removed-by-user result when the Desktop sentinel already exists", async () => {
    const removalStatePath = join(fixture.home, "desktop-removal-state.json");
    vi.stubEnv("TRAYCER_DESKTOP_HOST_REMOVAL_STATE_PATH", removalStatePath);
    await writeFile(
      removalStatePath,
      JSON.stringify({ v: 1, value: true, removedByUser: true }),
    );

    await expect(
      buildHostActivationHandoffCommand(
        INSTALLED_VERSION,
        encodeInstallGeneration(installRecord()),
        false,
      )(commandContext()),
    ).resolves.toMatchObject({ data: { outcome: "removed-by-user" } });

    expect(fixture.resolveHostAuth).not.toHaveBeenCalled();
    expect(fixture.hostRpc).not.toHaveBeenCalled();
    expect(fixture.activityBusy).not.toHaveBeenCalled();
    expect(await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT))).toEqual({
      kind: "absent",
    });
  });

  it("returns removed-by-user when the sentinel appears during the busy probe", async () => {
    const removalStatePath = join(fixture.home, "desktop-removal-state.json");
    vi.stubEnv("TRAYCER_DESKTOP_HOST_REMOVAL_STATE_PATH", removalStatePath);
    const status = fixture.status;
    const pidMetadata = fixture.pidMetadata;
    if (status === null) throw new Error("host status fixture is missing");
    if (pidMetadata === null)
      throw new Error("pid metadata fixture is missing");
    noteHostUpdateIdleCapability("host.status", status, true);
    await writeFile(
      hostPidMetadataPath(ENVIRONMENT),
      JSON.stringify(pidMetadata),
    );
    const probe = Promise.withResolvers<boolean>();
    const probeStarted = Promise.withResolvers<void>();
    fixture.activityBusy.mockImplementation(() => {
      probeStarted.resolve();
      return probe.promise;
    });

    const handoff = submitDesktopActivationHandoff(
      commandContext(),
      INSTALLED_VERSION,
      encodeInstallGeneration(installRecord()),
      false,
    );
    await probeStarted.promise;
    await writeFile(
      removalStatePath,
      JSON.stringify({ v: 1, value: true, removedByUser: true }),
    );
    probe.resolve(true);

    await expect(handoff).resolves.toEqual({ outcome: "removed-by-user" });
    expect(fixture.activityBusy).toHaveBeenCalledTimes(1);
    const attempt = await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT));
    expect(
      attempt.kind === "absent" ||
        (attempt.kind === "valid" && attempt.value.phase === "superseded"),
    ).toBe(true);
    expect(fixture.serviceController.stopForRestart).not.toHaveBeenCalled();
    expect(
      fixture.serviceController.relaunchAfterRestart,
    ).not.toHaveBeenCalled();
  });

  it("arms a real activation park when the capability is present and final activity is busy", async () => {
    const installed = installRecord();
    const installGeneration = encodeInstallGeneration(installed);
    const status = fixture.status;
    if (status === null) throw new Error("host status fixture is missing");
    noteHostUpdateIdleCapability("host.status", status, true);

    const result = await buildHostActivationHandoffCommand(
      INSTALLED_VERSION,
      installGeneration,
      false,
    )(commandContext());

    const attempt = await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT));
    if (attempt.kind !== "valid") {
      throw new Error("the activation handoff did not publish its park");
    }
    const target = {
      kind: "host",
      attemptId: attempt.value.attemptId,
      generation: attempt.value.generation,
      sequence: attempt.value.sequence,
      installGeneration,
    } as const;
    expect(result.data).toEqual({ outcome: "armed", target });
    expect(
      await readHostUpdateLastAttempt(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      command: "host update",
      outcome: "parked",
      targetVersion: INSTALLED_VERSION,
      attemptId: target.attemptId,
    });

    expect(fixture.resolveHostAuth).toHaveBeenCalledWith("optional");
    expect(fixture.hostRpc).toHaveBeenCalledTimes(1);
    expect(fixture.hostRpc.mock.calls[0]?.[0]).toBe("host.status");
    expect(fixture.hostRpc.mock.calls[0]?.[3]).toEqual(FAKE_AUTH);
    expect(fixture.activityBusy).toHaveBeenCalledTimes(1);
    expect(fixture.activityBusy).toHaveBeenCalledWith(
      "ws://127.0.0.1:5150/rpc",
    );
    expect(attempt).toMatchObject({
      kind: "valid",
      value: {
        attemptId: target.attemptId,
        generation: target.generation,
        sequence: target.sequence,
        trigger: "manual",
        targetVersion: INSTALLED_VERSION,
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: {
          installedVersion: INSTALLED_VERSION,
          installGeneration,
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      },
    });
  });

  it("serializes two exact-bound activate commands for the same park through the real attempt executor", async () => {
    const installed = await writeVerifiedInstalledHost();
    const installGeneration = encodeInstallGeneration(installed);
    const status = fixture.status;
    if (status === null) throw new Error("host status fixture is missing");
    noteHostUpdateIdleCapability("host.status", status, true);
    const handoff = await buildHostActivationHandoffCommand(
      INSTALLED_VERSION,
      installGeneration,
      false,
    )(commandContext());
    const parked = await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT));
    if (parked.kind !== "valid") {
      throw new Error("the handoff did not publish its activation park");
    }
    const target = {
      attemptId: parked.value.attemptId,
      generation: parked.value.generation,
      sequence: parked.value.sequence,
    };
    expect(handoff.data).toMatchObject({ outcome: "armed" });
    fixture.activityBusy.mockResolvedValue(false);

    const stopEntered = Promise.withResolvers<void>();
    const releaseStop = Promise.withResolvers<void>();
    fixture.serviceController.stopForRestart.mockImplementation(async () => {
      stopEntered.resolve();
      await releaseStop.promise;
      return { forcedRecycle: false };
    });
    fixture.serviceController.relaunchAfterRestart.mockImplementation(
      async () => {
        const currentPid = fixture.pidMetadata;
        const currentStatus = fixture.status;
        if (currentPid === null || currentStatus === null) {
          throw new Error("host activation fixture is missing");
        }
        const stamp = formatDarwinProcessStartIdentity(
          "Sun Jan  1 00:00:00 2023",
        );
        if (stamp === null) throw new Error("invalid process stamp fixture");
        __setAsyncProcessStartIdentityReaderForTest(async (pid) =>
          pid === currentPid.pid ? stamp : null,
        );
        fixture.pidMetadata = {
          ...currentPid,
          version: INSTALLED_RUNTIME_VERSION,
          processStartIdentity: stamp,
          processStartIdentityRead: "present",
        };
        fixture.status = {
          ...currentStatus,
          hostVersion: INSTALLED_RUNTIME_VERSION,
        };
      },
    );
    const args: HostUpdateArgs = {
      force: false,
      allowDowngrade: false,
      acceptStoreFormatLoss: false,
      versionRequest: INSTALLED_VERSION,
      ackNonce: null,
      requireCooperativeStop: true,
      intent: "activate",
      expectAttempt: target.attemptId,
      expectGeneration: String(target.generation),
      expectSequence: String(target.sequence),
    };
    const first = buildHostUpdateCommand(args)(commandContext());
    const firstSettled = first.then(
      (result) => ({ kind: "resolved" as const, result }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    const firstAdmission = await Promise.race([
      stopEntered.promise.then(() => ({ kind: "stop-entered" as const })),
      firstSettled.then((outcome) => ({ kind: "settled" as const, outcome })),
    ]);
    if (firstAdmission.kind === "settled") {
      if (firstAdmission.outcome.kind === "rejected") {
        throw firstAdmission.outcome.error;
      }
      throw new Error("the first activation settled before reaching stop");
    }

    const secondWaiting = Promise.withResolvers<void>();
    const secondBaseContext = commandContext();
    const secondContext: CommandContext = {
      ...secondBaseContext,
      output: {
        ...secondBaseContext.output,
        humanRequired: () => secondWaiting.resolve(),
      },
    };
    const second = buildHostUpdateCommand(args)(secondContext);
    const secondSettled = second.then(
      (result) => ({ kind: "resolved" as const, result }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    const secondAdmission = await Promise.race([
      secondWaiting.promise.then(() => ({ kind: "waiting" as const })),
      secondSettled.then((outcome) => ({ kind: "settled" as const, outcome })),
    ]);
    if (secondAdmission.kind === "settled") {
      if (secondAdmission.outcome.kind === "rejected") {
        throw secondAdmission.outcome.error;
      }
      throw new Error("the second activation settled before waiting on lock");
    }
    releaseStop.resolve();

    const [firstOutcome, secondOutcome] = await Promise.all([
      firstSettled,
      secondSettled,
    ]);
    if (firstOutcome.kind === "rejected") throw firstOutcome.error;
    if (secondOutcome.kind === "rejected") throw secondOutcome.error;
    const firstResult = firstOutcome.result;
    const secondResult = secondOutcome.result;
    expect(firstResult.exitCode).toBe(0);
    expect(secondResult.exitCode).toBe(0);
    expect(fixture.serviceController.stopForRestart).toHaveBeenCalledTimes(1);
    expect(
      fixture.serviceController.relaunchAfterRestart,
    ).toHaveBeenCalledTimes(1);
    expect(
      await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      kind: "valid",
      value: {
        attemptId: target.attemptId,
        phase: "complete",
        execution: "terminal",
        continuation: null,
      },
    });
    expect(
      await readHostUpdateLastAttempt(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      command: "host update",
      outcome: "complete",
      targetVersion: INSTALLED_VERSION,
      attemptId: target.attemptId,
    });
  });

  const desktopApplyArgs = {
    force: false,
    expectedStageFingerprint: STAGE_FINGERPRINT,
    desktopStagedTarget: TARGET_VERSION,
    acceptStoreFormatLoss: false,
    attemptAdoption: null,
    lifecycleOrigin: "desktop",
  } as const;

  async function prepareMacStage(runtimeVersion: string) {
    const previous = {
      ...installRecord(),
      platform: currentInstallPlatform(),
      arch: currentInstallArch(),
    };
    const staged = stagedRecord(previous);
    await mkdir(hostInstallDir(ENVIRONMENT), { recursive: true });
    await writeFile(previous.executablePath, "old host", { mode: 0o755 });
    await writeHostInstallRecord(ENVIRONMENT, previous);
    await mkdir(hostStagedDir(ENVIRONMENT), { recursive: true });
    await writeFile(
      join(hostStagedDir(ENVIRONMENT), staged.executablePath),
      "new host",
      { mode: 0o755 },
    );
    await writeHostStagedRecordAt(hostStagedDir(ENVIRONMENT), staged);
    const startIdentity = formatDarwinProcessStartIdentity(
      "Sun Jan  1 00:00:00 2023",
    );
    if (startIdentity === null)
      throw new Error("the exact process stamp fixture is invalid");
    await publishHostProcess(process.pid, runtimeVersion, startIdentity);
    __setProcessStartIdentityReaderForTest((pid) =>
      pid === process.pid ? startIdentity : null,
    );
    __setAsyncProcessStartIdentityReaderForTest(async (pid) =>
      pid === process.pid ? startIdentity : null,
    );

    const status = fixture.status;
    if (status === null) throw new Error("host status fixture is missing");
    fixture.status = { ...status, hostVersion: runtimeVersion };
    noteHostUpdateIdleCapability("host.status", fixture.status, true);
    fixture.skipStoreFormatFloors = true;

    return startIdentity;
  }

  it.each(["launch", "Update now"] as const)(
    "parks the committed Mac %s generation when work arrives before the cooperative stop",
    async (mode) => {
      await prepareMacStage(RUNNING_RUNTIME_VERSION);
      if (mode === "Update now") {
        await expect(
          buildHostApplyCommand({
            ...desktopApplyArgs,
            noService: false,
            respectHold: true,
          })(commandContext()),
        ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_BUSY });
        expect(
          await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
        ).toMatchObject({
          kind: "valid",
          value: { phase: "waiting-for-work", continuation: "resume-apply" },
        });
      }
      fixture.activityBusy.mockClear().mockResolvedValue(false);
      fixture.serviceController.stopForRestart.mockRejectedValueOnce(
        cliError({
          code: CLI_ERROR_CODES.HOST_BUSY,
          message: "work arrived after the idle probe",
          details: null,
          exitCode: 1,
        }),
      );

      const result = await buildHostApplyCommand({
        ...desktopApplyArgs,
        noService: true,
        respectHold: mode === "launch",
      })(commandContext());

      const installed = await readHostInstallRecord(ENVIRONMENT);
      if (installed === null)
        throw new Error("the committed install is missing");
      const installGeneration = encodeInstallGeneration(installed);
      expect(result.data).toMatchObject({
        outcome: "applied",
        record: {
          version: TARGET_VERSION,
          runtimeVersion: TARGET_RUNTIME_VERSION,
          installId: installed.installId,
        },
        installGeneration,
        desktopActivationHandoff: "armed",
      });
      expect(await readFile(installed.executablePath, "utf8")).toBe("new host");
      expect(
        await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
      ).toMatchObject({
        kind: "valid",
        value: {
          targetVersion: TARGET_VERSION,
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
          claim: {
            installedVersion: TARGET_VERSION,
            installGeneration,
          },
        },
      });
      expect(fixture.hostRpc).toHaveBeenCalledTimes(1);
      expect(fixture.activityBusy).toHaveBeenCalledWith(
        "ws://127.0.0.1:5150/rpc",
      );
      expect(fixture.serviceController.stopForRestart).toHaveBeenCalledTimes(1);
      expect(fixture.serviceController.stopForRestart).toHaveBeenCalledWith(
        expect.anything(),
        {
          force: false,
          stagedUpdate: false,
          shutdownMode: "require-cooperative",
        },
      );
      expect(
        fixture.serviceController.relaunchAfterRestart,
      ).not.toHaveBeenCalled();
    },
  );

  it("keeps a matching waiting-for-work park when a compatible Mac host refuses the strict stop", async () => {
    await prepareMacStage("2.0.0");
    fixture.serviceController.status.mockResolvedValue({
      state: "running",
      version: "2.0.0",
      listenUrl: null,
      pid: process.pid,
    });
    await expect(
      buildHostApplyCommand({
        ...desktopApplyArgs,
        noService: false,
        respectHold: true,
      })(commandContext()),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_BUSY });
    const home = hostHomeDir(ENVIRONMENT);
    const parked = await readUpdateAttemptRecord(home);
    expect(parked).toMatchObject({
      kind: "valid",
      value: {
        phase: "waiting-for-work",
        execution: "parked",
        continuation: "resume-apply",
        claim: {
          installedVersion: INSTALLED_VERSION,
          installGeneration: encodeInstallGeneration(installRecord()),
          stageFingerprint: STAGE_FINGERPRINT,
        },
      },
    });
    const installed = await readHostInstallRecord(ENVIRONMENT);
    const staged = await readHostStagedRecord(ENVIRONMENT);
    if (installed === null || staged === null)
      throw new Error("missing staged fixture");
    const stagedPath = join(hostStagedDir(ENVIRONMENT), staged.executablePath);
    const installedBytes = await readFile(installed.executablePath);
    const stagedBytes = await readFile(stagedPath);
    fixture.activityBusy.mockReset().mockResolvedValue(false);
    fixture.serviceController.stopForRestart.mockRejectedValueOnce(
      cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "the cooperative stop was not acknowledged",
        details: null,
        exitCode: 1,
      }),
    );

    await expect(
      buildHostApplyCommand({
        ...desktopApplyArgs,
        noService: false,
        respectHold: false,
      })(commandContext()),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      details: { phase: "waiting-for-work" },
    });
    expect(fixture.activityBusy).toHaveBeenCalledWith(
      "ws://127.0.0.1:5150/rpc",
    );
    expect(fixture.serviceController.stopForRestart).toHaveBeenCalledOnce();
    expect(fixture.serviceController.stopForRestart).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        force: false,
        shutdownMode: "require-cooperative",
      }),
    );
    expect(
      fixture.serviceController.relaunchAfterRestart,
    ).not.toHaveBeenCalled();
    expect(await readHostInstallRecord(ENVIRONMENT)).toEqual(installed);
    expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(staged);
    expect(await readFile(installed.executablePath)).toEqual(installedBytes);
    expect(await readFile(stagedPath)).toEqual(stagedBytes);
    expect(await readUpdateAttemptRecord(home)).toEqual(parked);
  });

  it("hands off a committed CLI-owned Mac apply after a late strict relaunch refusal", async () => {
    const identity = await prepareMacStage("1.0.0");
    await expect(
      buildHostApplyCommand({
        ...desktopApplyArgs,
        noService: false,
        respectHold: true,
      })(commandContext()),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_BUSY });
    const oldPark = await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT));
    if (oldPark.kind !== "valid")
      throw new Error("missing waiting-for-work park");
    expect(oldPark.value).toMatchObject({
      phase: "waiting-for-work",
      continuation: "resume-apply",
    });
    fixture.activityBusy
      .mockReset()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    fixture.serviceController.relaunchAfterRestart.mockRejectedValueOnce(
      cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "work arrived before relaunch",
        details: null,
        exitCode: 1,
      }),
    );

    const result = await buildHostApplyCommand({
      ...desktopApplyArgs,
      noService: false,
      respectHold: false,
    })(commandContext());
    const installed = await readHostInstallRecord(ENVIRONMENT);
    if (installed === null) throw new Error("missing committed install");
    const installGeneration = encodeInstallGeneration(installed);
    expect(result.data).toMatchObject({
      outcome: "applied",
      postSwapDeferred: true,
      installGeneration,
      desktopActivationHandoff: "armed",
      desktopActivationTarget: { kind: "host", installGeneration },
    });
    expect(fixture.serviceController.stopForRestart).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        force: false,
        shutdownMode: "require-cooperative",
        expectedShutdownHost: { pid: process.pid, startIdentity: identity },
      }),
    );
    expect(
      fixture.serviceController.relaunchAfterRestart,
    ).toHaveBeenCalledOnce();
    expect(await readFile(installed.executablePath, "utf8")).toBe("new host");
    const activationPark = await readUpdateAttemptRecord(
      hostHomeDir(ENVIRONMENT),
    );
    expect(activationPark).toMatchObject({
      kind: "valid",
      value: {
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: { installedVersion: TARGET_VERSION, installGeneration },
      },
    });
    if (activationPark.kind !== "valid")
      throw new Error("missing activation park");
    expect(activationPark.value.attemptId).not.toBe(oldPark.value.attemptId);
  });

  it("acknowledges the exact existing park without replacing the applied mirror", async () => {
    const installed = installRecord();
    const installGeneration = encodeInstallGeneration(installed);
    const status = fixture.status;
    if (status === null) throw new Error("host status fixture is missing");
    noteHostUpdateIdleCapability("host.status", status, true);

    const firstResult = await buildHostActivationHandoffCommand(
      INSTALLED_VERSION,
      installGeneration,
      false,
    )(commandContext());
    const attempt = await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT));
    if (attempt.kind !== "valid") {
      throw new Error("the initial handoff did not publish its park");
    }
    const target = {
      kind: "host",
      attemptId: attempt.value.attemptId,
      generation: attempt.value.generation,
      sequence: attempt.value.sequence,
      installGeneration,
    } as const;
    expect(firstResult.data).toMatchObject({ outcome: "armed" });

    await writeHostUpdateLastAttempt(
      hostHomeDir(ENVIRONMENT),
      {
        command: "host apply",
        initiator: "desktop",
        outcome: "applied",
        targetVersion: INSTALLED_VERSION,
        attemptId: null,
        code: null,
        message: null,
      },
      { info: () => undefined },
    );
    const mirrorPath = join(
      hostHomeDir(ENVIRONMENT),
      "update-last-attempt.json",
    );
    const appliedMirror = await readFile(mirrorPath, "utf8");

    const repeatedResult = await buildHostActivationHandoffCommand(
      INSTALLED_VERSION,
      installGeneration,
      false,
    )(commandContext());

    expect(await readFile(mirrorPath, "utf8")).toBe(appliedMirror);
    expect(repeatedResult.data).toEqual({ outcome: "armed", target });
    expect(
      await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      kind: "valid",
      value: {
        attemptId: target.attemptId,
        generation: target.generation,
        sequence: target.sequence,
        targetVersion: INSTALLED_VERSION,
        phase: "waiting-to-activate",
      },
    });
    expect(fixture.activityBusy).toHaveBeenCalledTimes(1);
  });

  it("supersedes after the locked host identity changes and preserves the committed bytes-only apply result", async () => {
    const installed = installRecord();
    const installGeneration = encodeInstallGeneration(installed);
    const status = fixture.status;
    if (status === null) throw new Error("host status fixture is missing");
    noteHostUpdateIdleCapability("host.status", status, true);
    const initialPidMetadata = fixture.pidMetadata;
    if (initialPidMetadata === null)
      throw new Error("pid metadata fixture is missing");
    await writeFile(
      hostPidMetadataPath(ENVIRONMENT),
      JSON.stringify(initialPidMetadata),
    );
    fixture.activityBusy.mockImplementation(async () => {
      const current = fixture.pidMetadata;
      if (current === null) throw new Error("pid metadata fixture is missing");
      const replaced = { ...current, hostId: "host-replaced" };
      fixture.pidMetadata = replaced;
      await writeFile(
        hostPidMetadataPath(ENVIRONMENT),
        JSON.stringify(replaced),
      );
      return false;
    });
    await writeHostUpdateLastAttempt(
      hostHomeDir(ENVIRONMENT),
      {
        command: "host apply",
        initiator: "desktop",
        outcome: "applied",
        targetVersion: INSTALLED_VERSION,
        attemptId: null,
        code: null,
        message: null,
      },
      { info: () => undefined },
    );

    fixture.serviceController.stopForRestart.mockRejectedValueOnce(
      new Error("fixture observed the forbidden stop"),
    );
    const result = await buildHostActivationHandoffCommand(
      INSTALLED_VERSION,
      installGeneration,
      false,
    )(commandContext()).then(
      (resolved) => ({ kind: "resolved" as const, resolved }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );

    expect(fixture.activityBusy).toHaveBeenCalledTimes(1);
    expect(fixture.serviceController.stopForRestart).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      kind: "resolved",
      resolved: {
        data: { outcome: "nothing-to-do" },
      },
    });
    expect(
      fixture.serviceController.relaunchAfterRestart,
    ).not.toHaveBeenCalled();
    expect(
      await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({ kind: "valid", value: { phase: "superseded" } });
    expect(
      await readHostUpdateLastAttempt(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      command: "host apply",
      initiator: "desktop",
      outcome: "applied",
      targetVersion: INSTALLED_VERSION,
    });
  });

  it.each([
    "a different pid",
    "the same pid with a different start stamp",
  ] as const)(
    "refuses the cooperative stop after %s arrives during the stop authority scope",
    async (replacementKind) => {
      const status = fixture.status;
      const original = fixture.pidMetadata;
      if (status === null) throw new Error("host status fixture is missing");
      if (original === null) throw new Error("pid metadata fixture is missing");
      noteHostUpdateIdleCapability("host.status", status, true);
      const startIdentity = formatDarwinProcessStartIdentity(
        "Sun Jan  1 00:00:00 2023",
      );
      if (startIdentity === null)
        throw new Error("the initial process stamp fixture is invalid");
      const authenticated = {
        ...original,
        processStartIdentity: startIdentity,
        processStartIdentityRead: "present" as const,
      };
      fixture.pidMetadata = authenticated;
      await writeFile(
        hostPidMetadataPath(ENVIRONMENT),
        JSON.stringify(authenticated),
      );

      await writeHostUpdateLastAttempt(
        hostHomeDir(ENVIRONMENT),
        {
          command: "host apply",
          initiator: "desktop",
          outcome: "applied",
          targetVersion: INSTALLED_VERSION,
          attemptId: null,
          code: null,
          message: null,
        },
        { info: () => undefined },
      );
      const mirrorPath = join(
        hostHomeDir(ENVIRONMENT),
        "update-last-attempt.json",
      );
      const appliedMirror = await readFile(mirrorPath, "utf8");

      const stopReached = Promise.withResolvers<void>();
      const releaseStop = Promise.withResolvers<void>();
      let acceptedStop = false;
      fixture.serviceController.stopForRestart.mockImplementation(async () => {
        stopReached.resolve();
        await releaseStop.promise;
        await verifyServiceMutationAuthority();
        acceptedStop = true;
        return { forcedRecycle: false };
      });
      fixture.activityBusy.mockResolvedValue(false);

      const handoff = buildHostActivationHandoffCommand(
        INSTALLED_VERSION,
        encodeInstallGeneration(installRecord()),
        false,
      )(commandContext()).then(
        (resolved) => ({ kind: "resolved" as const, resolved }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      await stopReached.promise;

      const replacement =
        replacementKind === "a different pid"
          ? {
              ...authenticated,
              pid: process.ppid,
              processStartIdentity: null,
              processStartIdentityRead: "absent" as const,
            }
          : {
              ...authenticated,
              processStartIdentity:
                formatDarwinProcessStartIdentity("Sun Jan  1 00:00:01 2023") ??
                startIdentity,
            };
      fixture.pidMetadata = replacement;
      await writeFile(
        hostPidMetadataPath(ENVIRONMENT),
        JSON.stringify(replacement),
      );
      releaseStop.resolve();

      const result = await handoff;
      expect(fixture.serviceController.stopForRestart).toHaveBeenCalledTimes(1);
      expect(acceptedStop).toBe(false);
      expect(result).toMatchObject({
        kind: "resolved",
        resolved: {
          data: { outcome: "nothing-to-do" },
        },
      });
      expect(
        fixture.serviceController.relaunchAfterRestart,
      ).not.toHaveBeenCalled();
      expect(
        await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
      ).toMatchObject({ kind: "valid", value: { phase: "superseded" } });
      expect(await readFile(mirrorPath, "utf8")).toBe(appliedMirror);
    },
  );

  it("a restart that already happened returns nothing-to-do with the target running and writes no attempt", async () => {
    const installed = await writeVerifiedInstalledHost();
    const startIdentity = formatDarwinProcessStartIdentity(
      "Sun Jan  1 00:00:00 2023",
    );
    if (startIdentity === null)
      throw new Error("the exact process stamp fixture is invalid");
    __setProcessStartIdentityReaderForTest((pid) =>
      pid === process.pid ? startIdentity : null,
    );
    __setAsyncProcessStartIdentityReaderForTest(async (pid) =>
      pid === process.pid ? startIdentity : null,
    );
    await publishInstalledRunningHost(startIdentity);
    const claims: unknown[] = [];
    fixture.hostRpc.mockImplementation((method: string, params: unknown) => {
      if (method === "lifecycle.claimShutdown") claims.push(params);
      const status = fixture.status;
      if (status === null) throw new Error("host status fixture is missing");
      return Promise.resolve(status);
    });
    expect(await readHostStagedRecord(ENVIRONMENT)).toBeNull();
    const before = await hostStatusCommand(commandContext());

    const handoff = await submitDesktopActivationHandoff(
      commandContext(),
      INSTALLED_VERSION,
      encodeInstallGeneration(installed),
      true,
    );

    expect(claims).toEqual([]);
    expect(handoff).toEqual({
      outcome: "nothing-to-do",
      targetRunning: true,
    });
    const command = await buildHostActivationHandoffCommand(
      INSTALLED_VERSION,
      encodeInstallGeneration(installed),
      true,
    )(commandContext());
    expect(command.exitCode).toBe(0);
    expect(command.data).toEqual({ outcome: "nothing-to-do" });
    expect(claims).toEqual([]);
    expect(await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT))).toEqual({
      kind: "absent",
    });
    expect(
      await readHostUpdateLastAttempt(hostHomeDir(ENVIRONMENT)),
    ).toBeNull();
    const after = await hostStatusCommand(commandContext());
    expect(after.exitCode).toBe(0);
    expect(after.human).toBe(before.human);
    expect(after.data).toEqual(before.data);
  });

  it("an activation still pending with nothing staged grants one update-cause claim and returns activated", async () => {
    const installed = await writeVerifiedInstalledHost();
    const startIdentity = formatDarwinProcessStartIdentity(
      "Sun Jan  1 00:00:00 2023",
    );
    if (startIdentity === null)
      throw new Error("the exact process stamp fixture is invalid");
    __setProcessStartIdentityReaderForTest((pid) =>
      pid === process.pid ? startIdentity : null,
    );
    __setAsyncProcessStartIdentityReaderForTest(async (pid) =>
      pid === process.pid ? startIdentity : null,
    );
    await publishHostProcess(
      process.pid,
      RUNNING_RUNTIME_VERSION,
      startIdentity,
    );
    fixture.activityBusy.mockResolvedValue(false);
    const claims: unknown[] = [];
    fixture.hostRpc.mockImplementation((method: string, params: unknown) => {
      if (method === "lifecycle.claimShutdown") {
        claims.push(params);
        return Promise.resolve(
          isUpdateCauseClaim(params)
            ? { granted: { token: "activation-grant" } }
            : { denied: "busy" },
        );
      }
      if (method === "lifecycle.commitShutdown") {
        __setAsyncProcessLivenessReaderForTest(async () => "dead");
        return Promise.resolve({ committed: true });
      }
      if (method === "lifecycle.releaseShutdown") {
        return Promise.resolve({ released: true });
      }
      const status = fixture.status;
      if (status === null) throw new Error("host status fixture is missing");
      return Promise.resolve(status);
    });
    fixture.serviceController.stopForRestart.mockImplementation(
      async (
        label: ServiceLabel,
        options: StopServiceOptions,
      ): Promise<RestartStop> => {
        if (options.force) throw new Error("expected the cooperative stop");
        if (options.shutdownMode !== "require-cooperative") {
          throw new Error("expected the cooperative stop");
        }
        const stopped = await requireCooperativeShutdown(
          label.environment,
          "restart",
          options,
        );
        if (stopped !== "stopped") {
          throw new Error("the cooperative stop did not stand the host down");
        }
        return {
          forcedRecycle: false,
          cooperativeExit: true,
          shutdownMode: options.shutdownMode,
        };
      },
    );
    fixture.serviceController.relaunchAfterRestart.mockImplementation(
      async () => {
        __setAsyncProcessLivenessReaderForTest(async (pid) =>
          pid === process.pid ? "alive" : "dead",
        );
        await publishInstalledRunningHost(startIdentity);
      },
    );
    expect(await readHostStagedRecord(ENVIRONMENT)).toBeNull();

    const handoff = await submitDesktopActivationHandoff(
      commandContext(),
      INSTALLED_VERSION,
      encodeInstallGeneration(installed),
      true,
    );

    expect(claims).toEqual([
      expect.objectContaining({
        intent: "restart",
        restartCause: "update",
      }),
    ]);
    expect(handoff).toEqual({ outcome: "activated", previousPid: process.pid });
    expect(
      await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      kind: "valid",
      value: { phase: "complete" },
    });
  });
});
