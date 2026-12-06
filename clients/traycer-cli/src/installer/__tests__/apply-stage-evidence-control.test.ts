import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataRootResolution } from "@traycer/protocol/config/data-root";
import type { Environment } from "../../runner/environment";

// A matching stage still swaps. The lifecycle constructor is replaced so the
// force and service-managed controls commit without a service-manager grace.
// `beforeSwapCommit` and `afterSwap` are the production hooks, so the rename
// stays `commitInstallFromSource`'s.

const ENV: Environment = "production";
const INSTALLED_BYTES = "installed-bytes";
const STAGED_BYTES = "staged-bytes";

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
const serviceManagerMayRespawn = vi.hoisted(() => vi.fn(async () => false));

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

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return { ...actual, serviceManagerMayRespawn };
});

vi.mock("../../service/install-lifecycle", () => ({
  createServiceInstallLifecycle: (options: {
    hooks: {
      beforeSwapCommit: () => Promise<void>;
      afterSwap: () => Promise<void>;
    };
  }) => {
    const state = {
      priorState: "not-installed" as const,
      stoppedBeforeSwap: false,
      postSwapAction: "none" as const,
      postSwapError: null,
      postSwapWarning: null,
    };
    return {
      state,
      lifecycle: {
        beforeSwap: async () => {
          state.stoppedBeforeSwap = true;
        },
        beforeSwapCommit: () => options.hooks.beforeSwapCommit(),
        afterSwap: async () => {
          await options.hooks.afterSwap();
        },
        swapLockRecovery: null,
      },
    };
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
  writeStageCountersignatureEvidence,
  type HostStagedRecord,
} from "../../manifest/host-staged";
import { makeMldsaKey } from "../../registry/__tests__/mldsa-test-helpers";

async function writeInstall(): Promise<void> {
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
}

async function writeMatchingStage(): Promise<void> {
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
  await writeStageCountersignatureEvidence(stagedDir, record);
}

async function applyLane(force: boolean, noService: boolean) {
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
    hooks: NO_INSTALL_PHASE_HOOKS,
    acceptStoreFormatLoss: false,
  });
}

describe("staged apply with matching ML-DSA evidence", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(
      join(tmpdir(), "traycer-apply-stage-evidence-control-"),
    );
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  it.each([
    [
      "host apply --no-service applies a stage whose ML-DSA evidence matches the record",
      false,
      true,
    ],
    [
      "host apply --force applies a stage whose ML-DSA evidence matches the record",
      true,
      false,
    ],
    [
      "a service-managed host apply applies a stage whose ML-DSA evidence matches the record",
      false,
      false,
    ],
  ] as const)("%s", async (_title, force, noService) => {
    const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
    config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
    try {
      await writeInstall();
      await writeMatchingStage();

      const result = await applyLane(force, noService);

      expect(result.outcome).toBe("applied");
      expect(readFileSync(installedExecutable(), "utf8")).toBe(STAGED_BYTES);
      expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
    } finally {
      config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
    }
  });
});
