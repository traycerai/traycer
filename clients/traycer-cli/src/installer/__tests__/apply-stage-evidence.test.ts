import { spawn, type ChildProcess } from "node:child_process";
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
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  markRequestNotSent,
  RetryableTransportError,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type { DataRootResolution } from "@traycer/protocol/config/data-root";
import type { Environment } from "../../runner/environment";

// Reconcile deletes an ineligible registry stage before apply stops anything.
// A matching stage is the same fixture plus evidence from the real writer.
// The service-managed and --force lanes publish a live process: status is
// running only then, and that is what makes the lifecycle call stop. The
// runner ends that process only when systemd is told to stop the host unit.

const ENV: Environment = "production";
const INSTALLED_BYTES = "installed-bytes";
const STAGED_BYTES = "staged-bytes";

let sandboxRoot = "";
let hostProcess: ChildProcess | null = null;

function hostHomeFor(environment: Environment): string {
  return join(sandboxRoot, "host", environment);
}
function installDirFor(environment: Environment): string {
  return join(hostHomeFor(environment), "install");
}
function stagingRootFor(environment: Environment): string {
  return join(hostHomeFor(environment), "install-staging");
}
function stagedDirFor(environment: Environment): string {
  return join(hostHomeFor(environment), "staged");
}
function installedExecutable(): string {
  return join(installDirFor(ENV), "traycer-host");
}

type SeenEvent =
  | {
      readonly kind: "claim";
      readonly method: string;
      readonly params: Record<string, unknown>;
    }
  | { readonly kind: "command"; readonly line: string }
  | { readonly kind: "swap" };

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const osHome = vi.hoisted(() => ({ current: "" }));
const seen = vi.hoisted(() => ({
  pid: null as number | null,
  endChild: async (): Promise<void> => {},
  stopCommand: "systemctl",
  stopArgs: [] as string[],
  order: [] as SeenEvent[],
  claims: [] as { method: string; params: Record<string, unknown> }[],
  commands: [] as string[],
}));

function isHostUnitStop(command: string, args: readonly string[]): boolean {
  if (command !== seen.stopCommand || args.length !== seen.stopArgs.length) {
    return false;
  }
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== seen.stopArgs[index]) return false;
  }
  return true;
}

// Pre-send dial from `transientFailure` in
// clients/shared/host-transport/ws-rpc-client.ts: the socket never opened.
function unansweredDial(method: string): RetryableTransportError {
  return markRequestNotSent(
    new RetryableTransportError({
      code: "RPC_ERROR",
      message: "WebSocket transport error: ECONNREFUSED",
      requestId: "pre-send-dial",
      method,
      fatalDetails: null,
      replaySafetyFromKey: false,
    }),
  );
}

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

vi.mock("../../service/home-binding", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      processHome: () => osHome.current,
      accountHome: () => osHome.current,
      realpath: (path: string) => path,
    },
  };
});

vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/data-root")>();
  const { homedir } = await import("node:os"); // home-use homedir fixture mocked install root
  return {
    ...actual,
    currentDataRootResolution: (): DataRootResolution => ({
      kind: "default",
      root: actual.defaultDataRoot(homedir()), // home-use homedir fixture mocked install root
      bootstrapDir: actual.dataBootstrapDir(homedir()), // home-use homedir fixture mocked bootstrap directory
    }),
  };
});

vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return {
    ...actual,
    createCliLogger: () => ({
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    }),
  };
});

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async () => {},
}));

// The real guard refuses a stop when the test runner itself is inside the host
// unit's cgroup. This file tests the recorded systemctl stop, so the guard is
// out of scope.
vi.mock("../../host/cgroup-relocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/cgroup-relocation")>()),
  assertNotInsideHostUnit: async () => undefined,
}));

vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/pid-metadata")>();
  const published = () =>
    seen.pid === null
      ? null
      : {
          pid: seen.pid,
          hostId: "host-test",
          websocketUrl: "ws://127.0.0.1:53123/rpc",
          version: "2.0.0",
          startedAt: "2026-01-01T00:00:00.000Z",
          processStartIdentity: null,
          processStartIdentityRead: "absent" as const,
          layer0: null,
          layer0Slot: null,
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

vi.mock("../../service/process-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/process-runner")>()),
  runCommand: async (command: string, args: readonly string[]) => {
    const line = [command, ...args].join(" ");
    seen.commands.push(line);
    seen.order.push({ kind: "command", line });
    if (isHostUnitStop(command, args)) await seen.endChild();
    return { stdout: "inactive\n", stderr: "", exitCode: 0 };
  },
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  callHostRpcAtEndpoint: async (
    method: string,
    params: Record<string, unknown>,
  ) => {
    seen.claims.push({ method, params });
    seen.order.push({ kind: "claim", method, params });
    throw unansweredDial(method);
  },
}));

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
    hostStagingRoot: (environment: Environment) => stagingRootFor(environment),
    hostStagedDir: (environment: Environment) => stagedDirFor(environment),
    ensureHostHomeDir: async (environment: Environment) => {
      mkdirSync(hostHomeFor(environment), { recursive: true });
    },
    ensureHostInstallDir: async (environment: Environment) => {
      mkdirSync(installDirFor(environment), { recursive: true });
    },
    ensureHostStagingRoot: async (environment: Environment) => {
      mkdirSync(stagingRootFor(environment), { recursive: true });
    },
  };
});

import { config } from "../../config";
import { applyHost } from "../apply";
import { currentInstallArch, currentInstallPlatform } from "../install";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  writeHostStagedRecordAt,
  writeStageCountersignatureEvidence,
  type HostStagedRecord,
} from "../../manifest/host-staged";
import { makeMldsaKey } from "../../registry/__tests__/mldsa-test-helpers";
import { serviceLabelFor, serviceManifestPath } from "../../service";

type EvidenceShape = "missing" | "other-stage" | "other-archive";

seen.stopArgs = ["--user", "stop", `${serviceLabelFor(ENV).id}.service`];

function hostUnitStopLine(): string {
  return [seen.stopCommand, ...seen.stopArgs].join(" ");
}

function resetSeen(): void {
  seen.pid = null;
  seen.endChild = async (): Promise<void> => {};
  seen.order = [];
  seen.claims = [];
  seen.commands = [];
}

function endPublishedChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });
}

async function startLiveHost(): Promise<void> {
  const child = spawn("sleep", ["300"], { stdio: "ignore" });
  hostProcess = child;
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  if (child.pid === undefined) {
    throw new Error("the host fixture has no pid");
  }
  seen.pid = child.pid;
  seen.endChild = () => endPublishedChild(child);
  const manifest = serviceManifestPath(serviceLabelFor(ENV));
  mkdirSync(dirname(manifest), { recursive: true });
  writeFileSync(manifest, "registered systemd unit fixture");
}

function stopHostProcess(): void {
  if (hostProcess !== null && hostProcess.exitCode === null) {
    hostProcess.kill("SIGKILL");
  }
  hostProcess = null;
}

async function writeInstall(): Promise<HostInstallRecord> {
  const installDir = installDirFor(ENV);
  mkdirSync(installDir, { recursive: true });
  const executablePath = installedExecutable();
  writeFileSync(executablePath, INSTALLED_BYTES);
  const record: HostInstallRecord = {
    installId: null,
    version: "1.0.0",
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: "1.0.0" },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: INSTALLED_BYTES.length,
    executablePath,
    executableSha256: null,
  };
  await writeHostInstallRecord(ENV, record);
  return record;
}

async function writeStaged(): Promise<HostStagedRecord> {
  const stagedDir = stagedDirFor(ENV);
  mkdirSync(stagedDir, { recursive: true });
  writeFileSync(join(stagedDir, "traycer-host"), STAGED_BYTES);
  const record: HostStagedRecord = {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: "stage-under-test",
    version: "2.0.0",
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: STAGED_BYTES.length,
    source: { kind: "registry", value: "2.0.0" },
    signatureKeyId: "test-key",
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    executablePath: "traycer-host",
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    executableSha256: null,
  };
  await writeHostStagedRecordAt(stagedDir, record);
  return record;
}

function writeEvidence(shape: EvidenceShape, record: HostStagedRecord): void {
  if (shape === "missing") return;
  const evidence = {
    stageId: shape === "other-stage" ? "another-stage" : record.stageId,
    archiveSha256:
      shape === "other-archive" ? "c".repeat(64) : record.archiveSha256,
  };
  writeFileSync(
    join(stagedDirFor(ENV), "staged.mldsa.json"),
    `${JSON.stringify(evidence)}\n`,
  );
}

function hostHasStageEvidence(root: string): boolean {
  if (!existsSync(root)) return false;
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (dir === undefined) return false;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "staged" || entry.name === "staged.mldsa.json") {
        return true;
      }
      if (entry.isDirectory()) pending.push(join(dir, entry.name));
    }
  }
  return false;
}

function applyLane(force: boolean, noService: boolean) {
  return applyHost({
    environment: ENV,
    command: "host apply",
    force,
    noService,
    expectedStageFingerprint: null,
    expectedStagedVersion: null,
    lifecycleOrigin: "terminal",
    onProgress: () => {},
    verifyMutationCapability: async (): Promise<void> => undefined,
    onWillCommitStaged: null,
    onWillDisruptHost: null,
    hooks: {
      beforeSwapCommit: async () => {
        seen.order.push({ kind: "swap" });
      },
      afterSwap: async () => {},
    },
    acceptStoreFormatLoss: false,
  });
}

function claimShutdowns(): {
  method: string;
  params: Record<string, unknown>;
}[] {
  return seen.claims.filter(
    (call) => call.method === "lifecycle.claimShutdown",
  );
}

function milestones(): string[] {
  const stopLine = hostUnitStopLine();
  return seen.order.flatMap((event) => {
    if (event.kind === "claim") return ["claim"];
    if (event.kind === "swap") return ["swap"];
    if (event.kind === "command" && event.line === stopLine) return ["stop"];
    return [];
  });
}

async function assertBadStage(
  force: boolean,
  noService: boolean,
  shape: EvidenceShape,
): Promise<void> {
  const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
  config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
  try {
    await writeInstall();
    const staged = await writeStaged();
    writeEvidence(shape, staged);
    const recordBefore = JSON.stringify(await readHostInstallRecord(ENV));

    const result = await applyLane(force, noService);

    expect(result).toEqual({ outcome: "no-op", installedVersion: "1.0.0" });
    expect(readFileSync(installedExecutable(), "utf8")).toBe(INSTALLED_BYTES);
    expect(JSON.stringify(await readHostInstallRecord(ENV))).toBe(recordBefore);
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
    expect(hostHasStageEvidence(hostHomeFor(ENV))).toBe(false);
    expect(claimShutdowns()).toEqual([]);
    expect(seen.commands).toEqual([]);
  } finally {
    config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
  }
}

// The evidence file sits in the stage tree, so a swap installs it with the
// bytes. Only a rejected stage deletes it.
async function assertApplied(): Promise<void> {
  expect(readFileSync(installedExecutable(), "utf8")).toBe(STAGED_BYTES);
  expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
  expect(existsSync(stagedDirFor(ENV))).toBe(false);
}

const BAD_SHAPES = [
  ["without matching ML-DSA evidence", "missing"],
  ["whose ML-DSA evidence names another stage", "other-stage"],
  ["whose ML-DSA evidence names another archive", "other-archive"],
] as const;

describe("staged apply without matching ML-DSA evidence", () => {
  describe.skipIf(process.platform === "win32")("--no-service", () => {
    beforeEach(() => {
      sandboxRoot = mkdtempSync(
        join(tmpdir(), "traycer-apply-stage-evidence-"),
      );
      osHome.current = sandboxRoot;
      resetSeen();
    });

    afterEach(() => {
      rmSync(sandboxRoot, { recursive: true, force: true });
    });

    it.each(BAD_SHAPES)(
      "host apply --no-service never applies a stage %s",
      async (_title, shape) => {
        await assertBadStage(false, true, shape);
      },
    );

    it("host apply --no-service applies a stage whose ML-DSA evidence matches the record", async () => {
      const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
      config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
      try {
        await writeInstall();
        const staged = await writeStaged();
        await writeStageCountersignatureEvidence(stagedDirFor(ENV), staged);

        const result = await applyLane(false, true);

        expect(result.outcome).toBe("applied");
        await assertApplied();
        expect(claimShutdowns()).toEqual([]);
        expect(seen.commands).toEqual([]);
      } finally {
        config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
      }
    });
  });

  describe("--force", () => {
    beforeEach(async () => {
      sandboxRoot = mkdtempSync(
        join(tmpdir(), "traycer-apply-stage-evidence-"),
      );
      osHome.current = sandboxRoot;
      resetSeen();
      await startLiveHost();
    });

    afterEach(() => {
      stopHostProcess();
      rmSync(sandboxRoot, { recursive: true, force: true });
    });

    it.skipIf(process.platform !== "linux").each(BAD_SHAPES)(
      "host apply --force never applies a stage %s",
      async (_title, shape) => {
        await assertBadStage(true, false, shape);
      },
    );

    it.skipIf(process.platform !== "linux")(
      "host apply --force applies a stage whose ML-DSA evidence matches the record",
      async () => {
        const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
        config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
        try {
          await writeInstall();
          const staged = await writeStaged();
          await writeStageCountersignatureEvidence(stagedDirFor(ENV), staged);

          const result = await applyLane(true, false);

          expect(result.outcome).toBe("applied");
          await assertApplied();
          // A forced stop repeats the unit stop to cancel a pending relaunch.
          expect(milestones()).toEqual(["stop", "stop", "swap"]);
        } finally {
          config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
        }
      },
    );
  });

  describe("service-managed", () => {
    beforeEach(async () => {
      sandboxRoot = mkdtempSync(
        join(tmpdir(), "traycer-apply-stage-evidence-"),
      );
      osHome.current = sandboxRoot;
      resetSeen();
      await startLiveHost();
    });

    afterEach(() => {
      stopHostProcess();
      rmSync(sandboxRoot, { recursive: true, force: true });
    });

    it.skipIf(process.platform !== "linux").each(BAD_SHAPES)(
      "a service-managed host apply whose host does not answer never applies a stage %s",
      async (_title, shape) => {
        await assertBadStage(false, false, shape);
      },
    );

    it.skipIf(process.platform !== "linux")(
      "a service-managed host apply whose host does not answer applies a stage whose ML-DSA evidence matches the record",
      async () => {
        const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
        config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
        try {
          await writeInstall();
          const staged = await writeStaged();
          await writeStageCountersignatureEvidence(stagedDirFor(ENV), staged);

          const result = await applyLane(false, false);

          expect(result.outcome).toBe("applied");
          await assertApplied();
          expect(milestones()).toEqual(["claim", "stop", "swap"]);
          const claims = claimShutdowns();
          expect(claims).toHaveLength(1);
          const claim = claims[0];
          if (claim === undefined) {
            throw new Error("the update-cause claim was not sent");
          }
          expect(claim.params).toMatchObject({
            intent: "restart",
            restartCause: "update",
          });
        } finally {
          config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
        }
      },
    );
  });
});
