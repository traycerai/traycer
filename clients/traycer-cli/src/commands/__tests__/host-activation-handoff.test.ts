import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { noteHostUpdateIdleCapability } from "@traycer/protocol/framework/host-update-idle-capability";
import type { ResponseOfMethod } from "../../../../shared/host-transport/host-messenger";
import type { HostAuth } from "../../internal/host-auth";
import type { HostPidMetadata } from "../../host/pid-metadata";
import type { HostInstallRecord } from "../../manifest/host-install";

type HostStatusResponse = ResponseOfMethod<HostRpcRegistry, "host.status">;

const fixture = vi.hoisted(() => ({
  home: "",
  status: null as HostStatusResponse | null,
  pidMetadata: null as HostPidMetadata | null,
  resolveHostAuth: vi.fn(),
  hostRpc: vi.fn(),
  activityBusy: vi.fn(),
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fixture.home || actual.tmpdir() };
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
    callHostRpcAtResolvedEndpoint: (...args: unknown[]) =>
      fixture.hostRpc(...args),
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

import { hostHomeDir, hostInstallDir } from "../../store/paths";
import { writeHostInstallRecord } from "../../manifest/host-install";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { readUpdateAttemptRecord } from "@traycer-clients/shared/host-update";
import type { CommandContext } from "../../runner/runner";
import { buildHostActivationHandoffCommand } from "../host-activation-handoff";

const ENVIRONMENT = "production";
const INSTALLED_VERSION = "1.7.0";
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
  await writeHostInstallRecord(ENVIRONMENT, installRecord());
});

afterEach(async () => {
  const home = fixture.home;
  fixture.home = "";
  fixture.status = null;
  fixture.pidMetadata = null;
  fixture.resolveHostAuth.mockReset();
  fixture.hostRpc.mockReset();
  fixture.activityBusy.mockReset();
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

  it("arms a real activation park when the capability is present and final activity is busy", async () => {
    const installed = installRecord();
    const installGeneration = encodeInstallGeneration(installed);
    const status = fixture.status;
    if (status === null) throw new Error("host status fixture is missing");
    noteHostUpdateIdleCapability("host.status", status, true);

    await expect(
      buildHostActivationHandoffCommand(
        INSTALLED_VERSION,
        installGeneration,
      )(commandContext()),
    ).resolves.toMatchObject({ data: { outcome: "armed" } });

    expect(fixture.resolveHostAuth).toHaveBeenCalledWith("optional");
    expect(fixture.hostRpc).toHaveBeenCalledTimes(1);
    expect(fixture.hostRpc.mock.calls[0]?.[0]).toBe("host.status");
    expect(fixture.hostRpc.mock.calls[0]?.[3]).toEqual(FAKE_AUTH);
    expect(fixture.activityBusy).toHaveBeenCalledTimes(1);
    expect(fixture.activityBusy).toHaveBeenCalledWith(
      "ws://127.0.0.1:5150/rpc",
    );
    expect(
      await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      kind: "valid",
      value: {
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
});
