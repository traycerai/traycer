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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataRootResolution } from "@traycer/protocol/config/data-root";
import type { Environment } from "../../runner/environment";

// Reconcile deletes an ineligible registry stage before apply stops anything.
// The claim RPC and the service-manager command are recorded so a stop that
// moved ahead of that delete is visible. The lifecycle constructor stays real.

const ENV: Environment = "production";
const INSTALLED_BYTES = "installed-bytes";
const STAGED_BYTES = "bad-stage-bytes";

let sandboxRoot = "";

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

const osHome = vi.hoisted(() => ({ current: "" }));
const seen = vi.hoisted(() => ({
  claims: [] as { method: string; params: Record<string, unknown> }[],
  commands: [] as string[],
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/data-root")>();
  const { homedir } = await import("node:os");
  return {
    ...actual,
    currentDataRootResolution: (): DataRootResolution => ({
      kind: "default",
      root: actual.defaultDataRoot(homedir()),
      bootstrapDir: actual.dataBootstrapDir(homedir()),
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

vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: async () => null,
    readHostPidMetadataEvidence: async () => ({ kind: "absent" as const }),
  };
});

vi.mock("../../service/process-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/process-runner")>()),
  runCommand: async (command: string, args: readonly string[]) => {
    seen.commands.push([command, ...args].join(" "));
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
    return { denied: "update-unverified" };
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
import {
  currentInstallArch,
  currentInstallPlatform,
  NO_INSTALL_PHASE_HOOKS,
} from "../install";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  writeHostStagedRecordAt,
  type HostStagedRecord,
} from "../../manifest/host-staged";
import { makeMldsaKey } from "../../registry/__tests__/mldsa-test-helpers";

type EvidenceShape = "missing" | "other-stage" | "other-archive";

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

describe("staged apply without matching ML-DSA evidence", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-apply-stage-evidence-"));
    osHome.current = sandboxRoot;
    seen.claims = [];
    seen.commands = [];
  });

  afterEach(() => {
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  it.each([
    [
      "host apply --no-service never applies a stage without matching ML-DSA evidence",
      false,
      true,
      "missing",
    ],
    [
      "host apply --no-service never applies a stage whose ML-DSA evidence names another stage",
      false,
      true,
      "other-stage",
    ],
    [
      "host apply --no-service never applies a stage whose ML-DSA evidence names another archive",
      false,
      true,
      "other-archive",
    ],
    [
      "host apply --force never applies a stage without matching ML-DSA evidence",
      true,
      false,
      "missing",
    ],
    [
      "host apply --force never applies a stage whose ML-DSA evidence names another stage",
      true,
      false,
      "other-stage",
    ],
    [
      "host apply --force never applies a stage whose ML-DSA evidence names another archive",
      true,
      false,
      "other-archive",
    ],
    [
      "a service-managed host apply never applies a stage without matching ML-DSA evidence",
      false,
      false,
      "missing",
    ],
    [
      "a service-managed host apply never applies a stage whose ML-DSA evidence names another stage",
      false,
      false,
      "other-stage",
    ],
    [
      "a service-managed host apply never applies a stage whose ML-DSA evidence names another archive",
      false,
      false,
      "other-archive",
    ],
  ] as const)("%s", async (_title, force, noService, shape) => {
    const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
    config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
    try {
      await writeInstall();
      const staged = await writeStaged();
      writeEvidence(shape, staged);
      const recordBefore = JSON.stringify(await readHostInstallRecord(ENV));

      const result = await applyHost({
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
        hooks: NO_INSTALL_PHASE_HOOKS,
        acceptStoreFormatLoss: false,
      });

      expect(result).toEqual({ outcome: "no-op", installedVersion: "1.0.0" });
      expect(readFileSync(installedExecutable(), "utf8")).toBe(INSTALLED_BYTES);
      expect(JSON.stringify(await readHostInstallRecord(ENV))).toBe(
        recordBefore,
      );
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
      expect(hostHasStageEvidence(hostHomeFor(ENV))).toBe(false);
      expect(
        seen.claims.filter((call) => call.method === "lifecycle.claimShutdown"),
      ).toEqual([]);
      expect(seen.commands).toEqual([]);
    } finally {
      config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
    }
  });
});
