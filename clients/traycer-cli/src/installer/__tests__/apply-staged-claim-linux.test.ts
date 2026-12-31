import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLI_ERROR_CODES } from "../../runner/errors";
import type { Environment } from "../../runner/environment";

// A staged `host apply` over a live host, through the REAL Linux controller and
// the REAL install lifecycle. Only the boundaries are faked: the host's claim
// RPC answers, the service manager command runner records, and the published
// host is a real child process that exits when its commit is accepted.

const ENV: Environment = "production";
const INSTALLED_BYTES = "installed-bytes";
const STAGED_BYTES = "staged-bytes";

let sandboxRoot = "";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const fake = vi.hoisted(() => ({
  home: "",
  host: null as null | { pid: number },
  claimAnswer: { denied: "update-unverified" } as
    | { denied: string }
    | { granted: { token: string } }
    | "unanswered",
  claims: [] as { method: string; params: Record<string, unknown> }[],
  onCommit: async (): Promise<void> => {},
  commands: [] as string[],
}));

function hostHomeFor(environment: Environment): string {
  return join(sandboxRoot, "host", environment);
}
function installDirFor(environment: Environment): string {
  return join(hostHomeFor(environment), "install");
}
function stagedDirFor(environment: Environment): string {
  return join(hostHomeFor(environment), "staged");
}

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fake.home || actual.homedir() }; // home-use homedir read fallback before the mock home is set
});

vi.mock("../../service/home-binding", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      processHome: () => fake.home,
      accountHome: () => fake.home,
      realpath: (path: string) => path,
    },
  };
});

vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return {
    ...actual,
    createCliLogger: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }),
  };
});

vi.mock("../../service/process-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/process-runner")>()),
  runCommand: async (command: string, args: readonly string[]) => {
    fake.commands.push([command, ...args].join(" "));
    return { stdout: "", stderr: "", exitCode: 0 };
  },
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  callHostRpcAtEndpoint: async (
    method: string,
    params: Record<string, unknown>,
  ) => {
    fake.claims.push({ method, params });
    if (method === "lifecycle.claimShutdown") {
      if (fake.claimAnswer === "unanswered") {
        throw new Error("the host did not answer the claim");
      }
      return fake.claimAnswer;
    }
    if (method === "lifecycle.commitShutdown") {
      await fake.onCommit();
      return { committed: true };
    }
    return { released: true };
  },
}));

vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/pid-metadata")>();
  const published = () =>
    fake.host === null
      ? null
      : {
          pid: fake.host.pid,
          hostId: "host-test",
          websocketUrl: "ws://127.0.0.1:53123/rpc",
          version: "2.0.0",
          startedAt: "2026-01-01T00:00:00.000Z",
          processStartIdentity: null,
          processStartIdentityRead: "absent" as const,
        };
  return {
    ...actual,
    readHostPidMetadata: async () => published(),
    readHostPidMetadataEvidence: async () => {
      const metadata = published();
      return metadata === null
        ? { kind: "absent" as const }
        : { kind: "read" as const, metadata };
    },
  };
});

vi.mock("../../service/mutation-authority", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../service/mutation-authority")
  >()),
  verifyServiceMutationAuthority: async () => {},
  verifyServiceStopTarget: async () => {},
}));

vi.mock("../../host/cgroup-relocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/cgroup-relocation")>()),
  assertNotInsideHostUnit: async () => undefined,
  relocateOutOfHostCgroupIfNeeded: async () => ({ kind: "not-needed" }),
  acknowledgeRelocationEntry: () => undefined,
}));

vi.mock("../../host/busy-check", () => ({ assertHostNotBusy: async () => {} }));

vi.mock("../../host/update-contender", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/update-contender")>()),
  requireCliUpdateMutationCapability: async (): Promise<void> => undefined,
}));

vi.mock("../../host/host-start-adoption", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/host-start-adoption")>()),
  publishHostStartAdoption: async () => ({
    waitForSpawn: async (): Promise<void> => undefined,
    cancel: async (): Promise<void> => undefined,
  }),
}));

vi.mock("../../service/cli-binary", () => ({
  resolveServiceCliInvocation: async () => ({
    command: "/usr/local/bin/traycer",
    args: ["host", "start"],
  }),
}));

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    serviceManagerMayRespawn: async () => false,
    serviceManagerUnreachable: async () => false,
  };
});

vi.mock("../../store/paths", async () => {
  const actual =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  return {
    ...actual,
    hostHomeDir: (environment: Environment) => hostHomeFor(environment),
    hostInstallDir: (environment: Environment) => installDirFor(environment),
    hostInstallRecordPath: (environment: Environment) =>
      join(installDirFor(environment), "install.json"),
    hostStagingRoot: (environment: Environment) =>
      join(hostHomeFor(environment), "install-staging"),
    hostStagedDir: (environment: Environment) => stagedDirFor(environment),
    ensureHostHomeDir: async (environment: Environment) => {
      mkdirSync(hostHomeFor(environment), { recursive: true });
    },
    ensureHostInstallDir: async (environment: Environment) => {
      mkdirSync(installDirFor(environment), { recursive: true });
    },
    ensureHostStagingRoot: async (environment: Environment) => {
      mkdirSync(join(hostHomeFor(environment), "install-staging"), {
        recursive: true,
      });
    },
  };
});

import type { UpdateMutationCapability } from "@traycer-clients/shared/host-update";
import { applyHostWithAttempt } from "../../host/update-mutation";
import type { WithCliUpdateContenderOptions } from "../../host/update-contender";
import {
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  writeHostStagedRecordAt,
  type HostStagedRecord,
} from "../../manifest/host-staged";
import { serviceLabelFor, serviceManifestPath } from "../../service";
import { currentInstallArch, currentInstallPlatform } from "../install";

const capability: UpdateMutationCapability = { hostHomeDir: "unused" };
const contenderOptions: WithCliUpdateContenderOptions = {
  environment: ENV,
  reason: "test-apply-staged-claim-linux",
  waitMs: 0,
  pollIntervalMs: 0,
  admission: "legacy-update-shadow",
};

function installedExecutablePath(): string {
  return join(installDirFor(ENV), "traycer-host");
}

function installedBytes(): string {
  return readFileSync(installedExecutablePath(), "utf8");
}

async function writeInstall(): Promise<void> {
  mkdirSync(installDirFor(ENV), { recursive: true });
  writeFileSync(installedExecutablePath(), INSTALLED_BYTES);
  const record: HostInstallRecord = {
    installId: "installed-id",
    version: "2.0.0",
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: new Date().toISOString(),
    source: { kind: "registry", value: "2.0.0" },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: new Date().toISOString(),
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: installedExecutablePath(),
    executableSha256: null,
  };
  await writeHostInstallRecord(ENV, record);
}

async function writeStaged(): Promise<void> {
  mkdirSync(stagedDirFor(ENV), { recursive: true });
  writeFileSync(join(stagedDirFor(ENV), "traycer-host"), STAGED_BYTES);
  const record: HostStagedRecord = {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: "test-stage-id",
    version: "2.1.0",
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: 1,
    source: { kind: "registry", value: "2.1.0" },
    signatureKeyId: "test-key",
    signatureVerifiedAt: new Date().toISOString(),
    executablePath: "traycer-host",
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    executableSha256: null,
  };
  await writeHostStagedRecordAt(stagedDirFor(ENV), record);
}

const SERVICE_MANAGED = { force: false, noService: false };

let hostProcess: ChildProcess | null = null;

// The published host: a live process that exits when its commit is accepted.
async function startLiveHost(): Promise<void> {
  const child = spawn("sleep", ["300"], { stdio: "ignore" });
  hostProcess = child;
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  if (child.pid === undefined) throw new Error("the host fixture has no pid");
  fake.host = { pid: child.pid };
  fake.onCommit = async () => {
    const exited = new Promise<void>((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await exited;
  };
}

function applyStaged(lane: { force: boolean; noService: boolean }) {
  return applyHostWithAttempt(capability, contenderOptions, "terminal", {
    environment: ENV,
    command: "host apply",
    force: lane.force,
    noService: lane.noService,
    expectedStageFingerprint: null,
    acceptStoreFormatLoss: false,
    onProgress: () => {},
    expectedStagedVersion: null,
    onWillCommitStaged: null,
    onWillDisruptHost: null,
    hooks: {
      beforeSwapCommit: async () => {},
      afterSwap: async () => {},
    },
  });
}

describe.skipIf(process.platform !== "linux")(
  "host apply over a live host through the real Linux controller",
  () => {
    beforeEach(async () => {
      sandboxRoot = mkdtempSync(join(tmpdir(), "apply-staged-claim-linux-"));
      fake.home = join(sandboxRoot, "home");
      mkdirSync(fake.home, { recursive: true });
      fake.host = null;
      fake.claims = [];
      fake.commands = [];
      fake.onCommit = async () => {};
      const manifest = serviceManifestPath(serviceLabelFor(ENV));
      mkdirSync(dirname(manifest), { recursive: true });
      writeFileSync(manifest, "registered systemd unit fixture");
      await writeInstall();
      await writeStaged();
      await startLiveHost();
    });

    afterEach(() => {
      hostProcess?.kill("SIGKILL");
      hostProcess = null;
      rmSync(sandboxRoot, { recursive: true, force: true });
    });

    it("sends the update cause and refuses an unverified stage before the service manager or the swap", async () => {
      fake.claimAnswer = { denied: "update-unverified" };

      await expect(applyStaged(SERVICE_MANAGED)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED,
      });

      expect(fake.claims.map((claim) => claim.method)).toEqual([
        "lifecycle.claimShutdown",
      ]);
      expect(fake.claims[0]?.params).toMatchObject({
        intent: "restart",
        restartCause: "update",
      });
      expect(fake.commands).toEqual([]);
      expect(installedBytes()).toBe(INSTALLED_BYTES);
      expect(existsSync(join(stagedDirFor(ENV), "traycer-host"))).toBe(true);
    });

    it("commits a granted claim, swaps the install and consumes the stage", async () => {
      fake.claimAnswer = { granted: { token: "token-1" } };

      const outcome = await applyStaged(SERVICE_MANAGED);

      expect(outcome.outcome).toBe("applied");
      expect(fake.claims.map((claim) => claim.method)).toEqual([
        "lifecycle.claimShutdown",
        "lifecycle.commitShutdown",
      ]);
      expect(fake.claims[0]?.params).toMatchObject({
        intent: "restart",
        restartCause: "update",
      });
      expect(installedBytes()).toBe(STAGED_BYTES);
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
    });
  },
);
