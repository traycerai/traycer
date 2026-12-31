import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { platform as osPlatform } from "node:os";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { c as tarCreate } from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostHeldVersionRecord } from "@traycer/protocol/config/installation";
import type { DataRootResolution } from "@traycer/protocol/config/data-root";
import type { AttemptRecoveryEvidenceObservation } from "../../host/update-recovery-evidence";

type Environment = "dev" | "production";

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
function cliHomeFor(): string {
  return join(sandboxRoot, "cli");
}

// `store/paths` computes `TRAYCER_HOME` from `os.homedir()` once at module
// load - any export this mock leaves un-overridden would otherwise resolve
// against the REAL production `~/.traycer`, not this sandbox. Redirect the
// `os` boundary itself so `vi.importActual`'s fresh module evaluation picks
// up the sandbox (falling back to the real tmpdir, never the real home,
// before the first `beforeEach` has set `sandboxRoot`).
// `vi.mock` factories are hoisted above this file's own top-level `let
// sandboxRoot` - a direct reference hits a TDZ `ReferenceError`, so the
// live value has to live in `vi.hoisted` instead.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

// The moved-data-root guard reads the process's data-root resolution. A test
// moves the data folder by setting `movedRoot`; null is the default folder.
const dataRootMock = vi.hoisted(() => ({ movedRoot: null as string | null }));
vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/data-root")>();
  const { homedir } = await import("node:os"); // home-use homedir fixture mocked install root
  return {
    ...actual,
    currentDataRootResolution: (): DataRootResolution => {
      const bootstrapDir = actual.dataBootstrapDir(homedir()); // home-use homedir fixture mocked bootstrap directory
      const movedRoot = dataRootMock.movedRoot;
      if (movedRoot === null) {
        return {
          kind: "default",
          root: actual.defaultDataRoot(homedir()), // home-use homedir fixture mocked install root
          bootstrapDir,
        };
      }
      return {
        kind: "configured",
        root: movedRoot,
        bootstrapDir,
        record: {
          version: 1,
          generation: 1,
          root: movedRoot,
          migrationId: null,
        },
      };
    },
  };
});

// What reached the disk and what moved, in order: a `sync:<path>` once a
// flush returned, a `rename:<from>><to>` once a rename did.
// `freeBytes` is what the volume says is free, `null` for the real answer;
// `askedAt` lists where it was asked. A flush of a path that ends in
// `fullAt` finds the disk full.
const disk = vi.hoisted(() => ({
  events: [] as string[],
  freeBytes: null as number | null,
  askedAt: [] as string[],
  fullAt: null as string | null,
  // While this folder exists, nothing is free.
  takenUpBy: null as string | null,
  failSyncAfterRenameFrom: null as string | null,
  failSyncAfterRenameTo: null as string | null,
  failSyncAt: null as string | null,
  failRenameTo: null as string | null,
  failStagedReadPath: null as string | null,
  stagedReadCount: 0,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (
        String(args[0]) === disk.failStagedReadPath &&
        ++disk.stagedReadCount === 2
      ) {
        throw Object.assign(new Error("EIO: simulated staged sidecar read"), {
          code: "EIO",
        });
      }
      return actual.readFile(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        const path = String(args[0]);
        if (disk.fullAt !== null && path.endsWith(disk.fullAt)) {
          disk.askedAt.push(path);
          disk.takenUpBy = dirname(path);
          throw Object.assign(new Error("ENOSPC: simulated"), {
            code: "ENOSPC",
          });
        }
        if (disk.failSyncAt === path) {
          disk.failSyncAt = null;
          throw Object.assign(
            new Error("EIO: simulated directory sync failure"),
            {
              code: "EIO",
            },
          );
        }
        await sync();
        disk.events.push(`sync:${String(args[0])}`);
      };
      return handle;
    },
    statfs: async (path: string) => {
      if (disk.freeBytes === null) return actual.statfs(path);
      disk.askedAt.push(path);
      const takenUp = disk.takenUpBy !== null && existsSync(disk.takenUpBy);
      return { bavail: takenUp ? 0 : disk.freeBytes, bsize: 1 };
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      const from = String(args[0]);
      const to = String(args[1]);
      if (disk.failRenameTo === to) {
        disk.failRenameTo = null;
        throw Object.assign(new Error("EIO: simulated record rename failure"), {
          code: "EIO",
        });
      }
      await actual.rename(...args);
      disk.events.push(`rename:${from}>${to}`);
      if (
        disk.failSyncAfterRenameFrom === from ||
        disk.failSyncAfterRenameTo === to
      ) {
        disk.failSyncAt = dirname(to);
        disk.failSyncAfterRenameFrom = null;
        disk.failSyncAfterRenameTo = null;
      }
    },
  };
});

const recoveryEvidenceMock = vi.hoisted(() => ({ observe: vi.fn() }));
vi.mock("../../host/update-recovery-evidence", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../host/update-recovery-evidence")
    >();
  return {
    ...actual,
    observeAttemptRecoveryEvidence: recoveryEvidenceMock.observe,
  };
});

const updateOriginMock = vi.hoisted(() => ({ byDesktop: false }));
vi.mock("../../host/update-contender", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/update-contender")>();
  return { ...actual, runByDesktop: () => updateOriginMock.byDesktop };
});

const heldVersionMock = vi.hoisted(() => ({
  value: null as HostHeldVersionRecord | null,
}));
vi.mock("@traycer/protocol/config/installation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer/protocol/config/installation")
    >();
  return {
    ...actual,
    readHostHeldVersion: async () => heldVersionMock.value,
  };
});

const stageFloorMock = vi.hoisted(() => ({
  failure: null as Error | null,
  failOnCall: 1 as 1 | 2,
  calls: 0,
}));
vi.mock("../apply", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../apply")>();
  return {
    ...actual,
    checkStagedHostFloor: async (
      ...args: Parameters<typeof actual.checkStagedHostFloor>
    ) => {
      stageFloorMock.calls += 1;
      if (
        stageFloorMock.failure !== null &&
        stageFloorMock.calls === stageFloorMock.failOnCall
      ) {
        throw stageFloorMock.failure;
      }
      return actual.checkStagedHostFloor(...args);
    },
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
    ensureHostHomeDirForStaged: async (environment: Environment) => {
      mkdirSync(hostHomeFor(environment), { recursive: true });
    },
    cliLockPath: () => join(cliHomeFor(), ".lock"),
    ensureCliInstallHomeDir: async () => {
      mkdirSync(cliHomeFor(), { recursive: true });
    },
  };
});

import { currentInstallArch, currentInstallPlatform } from "../install";
import {
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import {
  readHostStagedRecord,
  readHostStagedRecordAt,
  writeHostStagedRecordAt,
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  type HostStagedRecord,
} from "../../manifest/host-staged";
import { currentHostPlatformKey } from "../../registry";
import type {
  HostPlatformAsset,
  HostVersionEntry,
  HostVersionsManifest,
  RegistryClient,
} from "../../registry";
import { config } from "../../config";
import { makeMldsaKey } from "../../registry/__tests__/mldsa-test-helpers";
import { CLI_ERROR_CODES, CliError, cliError } from "../../runner/errors";
import { acquireCliLock } from "../../store/cli-lock";
import {
  decideHostDownloadPromotion,
  downloadAndStageHost,
  resolveUpdatePlan,
  type HostDownloadOutcome,
} from "../download-stage";
import {
  updateAttemptRecordPath,
  acquireUpdateAttemptLock,
  commitAttemptMutation,
  readUpdateAttemptRecord,
  type HostUpdateAttemptIdentity,
  type HostUpdateAttemptRecord,
} from "@traycer-clients/shared/host-update";
import { commitExecutorOnlyAttemptMutation } from "@traycer-clients/shared/host-update/store";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  expectReached,
  expectStillGated,
} from "../../__tests__/support/barrier-gate";

const ENV: Environment = "production";
let archiveTmpDir = "";
// Path the fake registry client handed back on its most recent download,
// so a test can assert the caller released that exact slot.
let lastFakeArchivePath = "";

function executableBasename(): string {
  return osPlatform() === "win32" ? "traycer-host.exe" : "traycer-host";
}

interface FakeVersionSpec {
  readonly version: string;
  readonly yanked: boolean;
}

interface FakeClientOptions {
  readonly latest: string;
  readonly versions: readonly FakeVersionSpec[];
  readonly downloadGate: Promise<void> | null;
  readonly onDownloadStart: (() => void) | null;
}

function buildManifest(opts: FakeClientOptions): HostVersionsManifest {
  const platformKey = currentHostPlatformKey();
  const versions: HostVersionEntry[] = opts.versions.map((v) => {
    const asset: HostPlatformAsset = {
      available: true,
      unavailableReason: null,
      url: `https://example.com/${v.version}/${executableBasename()}`,
      sizeBytes: Buffer.byteLength("fake host binary"),
      sha256: "unused-in-fake",
      signatureUrl: `https://example.com/${v.version}/${executableBasename()}.minisig`,
      signatureAlgorithm: "minisign",
      publicKeyId: "fake-key-id",
    };
    return {
      version: v.version,
      releasedAt: new Date().toISOString(),
      releaseNotesUrl: "",
      yanked: v.yanked,
      deprecationReason: v.yanked ? "test-yanked" : null,
      requiredCliVersion: null,
      minimumEpoch: null,
      storeFormats: null,
      platforms: { [platformKey]: asset },
    };
  });
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    latest: opts.latest,
    versions,
  };
}

// A hand-rolled `RegistryClient` double - bypasses the real minisign trust
// chain entirely (already covered by `registry/__tests__/{client,
// minisign}.test.ts`). These tests exercise `download-stage.ts`'s OWN
// logic: short-circuits, promote policy, reconcile integration, and lock
// timing around the transfer.
function fakeRegistryClient(opts: FakeClientOptions): RegistryClient {
  const manifest = buildManifest(opts);
  return {
    async fetchManifest() {
      return manifest;
    },
    async resolveAsset(versionRequest, platformKey) {
      const resolvedVersion =
        versionRequest === "latest" ? manifest.latest : versionRequest;
      const entry = manifest.versions.find(
        (v) => v.version === resolvedVersion,
      );
      if (entry === undefined) {
        throw new CliError({
          code: CLI_ERROR_CODES.REGISTRY_VERSION_NOT_FOUND,
          message: `fake registry: version '${resolvedVersion}' not found`,
          details: null,
          exitCode: 1,
        });
      }
      if (entry.yanked) {
        throw new CliError({
          code: CLI_ERROR_CODES.REGISTRY_VERSION_NOT_FOUND,
          message: `fake registry: version '${resolvedVersion}' is yanked`,
          details: null,
          exitCode: 1,
        });
      }
      const asset = entry.platforms[platformKey];
      if (asset === undefined) {
        throw new CliError({
          code: CLI_ERROR_CODES.REGISTRY_VERSION_NOT_FOUND,
          message: `fake registry: no asset for ${platformKey}`,
          details: null,
          exitCode: 1,
        });
      }
      return { entry, asset };
    },
    async downloadAndVerify(entry, asset, onProgress) {
      if (opts.onDownloadStart !== null) opts.onDownloadStart();
      onProgress({
        downloadedBytes: asset.sizeBytes,
        totalBytes: asset.sizeBytes,
      });
      if (opts.downloadGate !== null) await opts.downloadGate;
      // `extractHostSource`'s bare-file branch copies using the SOURCE
      // file's own basename, so the archive's basename must be exactly
      // the expected executable name - not version-prefixed. Each call
      // gets its own unique directory so overlapping/sequential calls in
      // one test never collide.
      const callDir = mkdtempSync(join(archiveTmpDir, "arc-"));
      const archivePath = join(callDir, executableBasename());
      writeFileSync(archivePath, "fake host binary");
      // The real client stages into the shared download cache and stamps
      // the archive with an ownership marker holding ITS OWN process identity
      // (registry/download-cache.ts). Mirror that sibling faithfully - the
      // release path is a compare-and-delete, so a marker recording someone
      // else's pid is deliberately left alone.
      writeFileSync(
        `${archivePath}.owner`,
        JSON.stringify({ pid: process.pid, startedAtMs: null }),
      );
      lastFakeArchivePath = archivePath;
      return {
        archivePath,
        archiveSha256: asset.sha256.toLowerCase(),
        signatureKeyId: "fake-key-id",
        signatureVerifiedAt: new Date().toISOString(),
      };
    },
  };
}

// Downloads "successfully" but stages an archive whose basename is not the
// expected host executable, so `resolveHostExecutable` throws AFTER the
// transfer and verification have both passed. Reproduces every local
// post-download failure - a bad extract, a tree missing the binary, a
// `cli-lock` wait that times out - in the one shape this harness can force.
function unresolvableArchiveRegistryClient(
  base: RegistryClient,
  onArchive: (archivePath: string) => void,
): RegistryClient {
  return {
    ...base,
    async downloadAndVerify(entry, asset, onProgress) {
      onProgress({
        downloadedBytes: asset.sizeBytes,
        totalBytes: asset.sizeBytes,
      });
      const callDir = mkdtempSync(join(archiveTmpDir, "arc-"));
      const archivePath = join(callDir, "not-the-host-binary");
      writeFileSync(archivePath, "fake host binary");
      writeFileSync(
        `${archivePath}.owner`,
        JSON.stringify({ pid: process.pid, startedAtMs: null }),
      );
      onArchive(archivePath);
      return {
        archivePath,
        archiveSha256: asset.sha256.toLowerCase(),
        signatureKeyId: "fake-key-id",
        signatureVerifiedAt: new Date().toISOString(),
      };
    },
  };
}

// Every method throws - the `resolveUpdatePlan` seam for proving an intent
// that must complete with the registry unreachable never actually calls it.
// A `RegistryClient` the plan never touches is the only honest way to prove
// "never touches the registry": a spy that merely counts calls would still
// let the plan reach the network in a real run.
function unreachableRegistryClient(): RegistryClient {
  return {
    async fetchManifest() {
      throw new Error("resolveUpdatePlan must not call fetchManifest here");
    },
    async resolveAsset() {
      throw new Error("resolveUpdatePlan must not call resolveAsset here");
    },
    async downloadAndVerify() {
      throw new Error("resolveUpdatePlan must not call downloadAndVerify here");
    },
  };
}

function throwingRegistryClient(base: RegistryClient): RegistryClient {
  return {
    ...base,
    async downloadAndVerify() {
      throw new Error("simulated download failure");
    },
  };
}

// One download-and-stage run against a registry offering only `latest`.
function stageFrom(
  versionRequest: string | null,
  latest: string,
  onDownloadStart: () => void,
  downloadGate: Promise<void> | null,
) {
  return downloadAndStageHost({
    environment: ENV,
    versionRequest,
    automatic: false,
    onProgress: noopProgress,
    registryClient: fakeRegistryClient({
      latest,
      versions: [{ version: latest, yanked: false }],
      downloadGate,
      onDownloadStart,
    }),
    onWillDownload: null,
    beforeExtract: async () => {},
    ownAttempt: null,
  });
}

function downloadAutomatic(
  latest: string,
  versions: readonly FakeVersionSpec[],
  options: {
    readonly downloadGate?: Promise<void> | null;
    readonly onDownloadStart?: (() => void) | null;
    readonly beforeExtract?: () => Promise<void>;
    readonly authorizeParkReplacement?: (
      generation: string,
    ) => Promise<boolean>;
  },
): Promise<HostDownloadOutcome> {
  return downloadAndStageHost({
    environment: ENV,
    versionRequest: null,
    automatic: true,
    onProgress: noopProgress,
    registryClient: fakeRegistryClient({
      latest,
      versions,
      downloadGate: options.downloadGate ?? null,
      onDownloadStart: options.onDownloadStart ?? null,
    }),
    onWillDownload: null,
    beforeExtract: options.beforeExtract ?? (async () => {}),
    ownAttempt: null,
    authorizeParkReplacement: options.authorizeParkReplacement,
  });
}

async function writeInstall(
  version: string,
  overrides: Partial<HostInstallRecord>,
): Promise<HostInstallRecord> {
  const installDir = installDirFor(ENV);
  mkdirSync(installDir, { recursive: true });
  const executablePath = join(installDir, executableBasename());
  writeFileSync(executablePath, "binary");
  const record: HostInstallRecord = {
    installId: null,
    version,
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: new Date().toISOString(),
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: new Date().toISOString(),
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath,
    executableSha256: null,
    ...overrides,
  };
  await writeHostInstallRecord(ENV, record);
  return record;
}

function noopProgress(): void {
  // Progress events aren't asserted in most tests - a no-op sink keeps
  // call sites terse.
}

function attemptRecord(
  overrides: Partial<HostUpdateAttemptRecord>,
): HostUpdateAttemptRecord {
  return {
    schemaVersion: 2,
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    trigger: "manual",
    targetVersion: "1.2.0",
    phase: "downloading",
    execution: "active",
    continuation: null,
    progress: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    error: null,
    ...overrides,
  };
}

async function seedParkedAttempt(input: {
  readonly installed: HostInstallRecord;
  readonly stage: HostStagedRecord;
  readonly trigger?: "automatic" | "manual" | "support-floor";
}): Promise<HostUpdateAttemptRecord> {
  const acquired = await acquireUpdateAttemptLock({
    hostHomeDir: hostHomeFor(ENV),
    reason: "seed-parked-attempt",
    waitMs: 0,
    pollIntervalMs: 10,
  });
  if (acquired.kind !== "acquired") {
    throw new Error(`expected the seeding lock, got ${acquired.kind}`);
  }
  try {
    const created = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "create",
        request: {
          targetVersion: input.stage.version,
          trigger: input.trigger ?? "automatic",
          action: "start",
          expected: null,
          newAttemptId: "parked-automatic-update",
          initialPhase: "preparing",
          initialContinuation: null,
          claim: {
            installedVersion: input.installed.version,
            installGeneration: encodeInstallGeneration(input.installed),
            stageFingerprint: input.stage.stageId,
            allowDowngrade: false,
            acceptStoreFormatLoss: false,
          },
          nowIso: "2026-01-01T00:00:00.000Z",
        },
      },
    });
    if (created.kind !== "committed") {
      throw new Error(`seed create failed: ${created.kind}`);
    }
    const parked = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "advance",
        held: created.identity,
        advance: {
          phase: "waiting-for-work",
          continuation: "resume-apply",
          progress: null,
          error: null,
          claimRefresh: null,
          verification: null,
          nowIso: "2026-01-01T00:01:00.000Z",
        },
      },
    });
    if (parked.kind !== "committed") {
      throw new Error(`seed park failed: ${parked.kind}`);
    }
    return parked.record;
  } finally {
    await acquired.handle.release();
  }
}

// State injection for the ordinary/unparked route: these tests model an
// attempt that appears while a normal stage-maintenance segment owns its
// capability. The dedicated automatic waiting-for-work replacement case
// below exercises the unlocked transfer route with real parked records. A
// normal download keeps its segment lock for transfer; only an exact eligible
// automatic park can release both locks and recheck before promotion.
function writeAttemptRecord(overrides: Partial<HostUpdateAttemptRecord>): void {
  const home = hostHomeFor(ENV);
  mkdirSync(home, { recursive: true });
  writeFileSync(
    updateAttemptRecordPath(home),
    `${JSON.stringify(attemptRecord(overrides))}\n`,
  );
}

// Recursive path->content snapshot of a directory tree, for `resolveUpdatePlan`'s
// no-writes pin: a plan that reads the install/staged records and the
// registry must leave every byte on disk exactly as it found it. Returns
// `{}` for a directory that does not exist, so "the host home was never
// created" and "the host home was created but left empty" both snapshot
// identically, matching what a genuine no-write function does either way.
function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(root)) return out;
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const entryPath = join(dir, name);
      if (statSync(entryPath).isDirectory()) {
        walk(entryPath);
      } else {
        out[entryPath] = readFileSync(entryPath, "utf8");
      }
    }
  };
  walk(root);
  return out;
}

// A manually-releasable gate for simulating a slow download. Stored as an
// object property (rather than a bare `let` reassigned inside the promise
// executor) so `release()` stays soundly typed as `() => void` at every
// call site - TS's control-flow narrowing doesn't track reassignment
// through a closure reliably for a plain nullable `let`.
interface Gate {
  readonly promise: Promise<void>;
  readonly release: () => void;
}
function makeGate(): Gate {
  const state: { resolve: (() => void) | null } = { resolve: null };
  const promise = new Promise<void>((resolve) => {
    state.resolve = resolve;
  });
  return {
    promise,
    release: () => state.resolve?.(),
  };
}

describe("downloadAndStageHost", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-download-stage-test-"));
    osHome.current = sandboxRoot;
    archiveTmpDir = mkdtempSync(
      join(tmpdir(), "traycer-download-stage-archives-"),
    );
    // Cleared per test so an absence assertion cannot pass against a stale
    // path from an earlier test whose files are already gone - that would
    // make a "the slot was released" check succeed without a release.
    lastFakeArchivePath = "";
    disk.events = [];
    disk.freeBytes = null;
    disk.askedAt = [];
    disk.fullAt = null;
    disk.takenUpBy = null;
    disk.failSyncAfterRenameFrom = null;
    disk.failSyncAfterRenameTo = null;
    disk.failSyncAt = null;
    disk.failRenameTo = null;
    disk.failStagedReadPath = null;
    disk.stagedReadCount = 0;
    updateOriginMock.byDesktop = false;
    heldVersionMock.value = null;
    stageFloorMock.failure = null;
    stageFloorMock.calls = 0;
  });

  afterEach(() => {
    rmSync(sandboxRoot, { recursive: true, force: true });
    rmSync(archiveTmpDir, { recursive: true, force: true });
    recoveryEvidenceMock.observe.mockReset();
    updateOriginMock.byDesktop = false;
    heldVersionMock.value = null;
    stageFloorMock.failure = null;
    stageFloorMock.calls = 0;
  });

  // The fake's archive is a bare executable, which needs no unpacking room.
  // This one hands over a compressed archive of it.
  function compressedArchiveClient(version: string): RegistryClient {
    const base = fakeRegistryClient({
      latest: version,
      versions: [{ version, yanked: false }],
      downloadGate: null,
      onDownloadStart: null,
    });
    return {
      ...base,
      async downloadAndVerify(entry, asset, onProgress) {
        const downloaded = await base.downloadAndVerify(
          entry,
          asset,
          onProgress,
        );
        const dir = dirname(downloaded.archivePath);
        const archivePath = join(dir, "host.tar.gz");
        await tarCreate({ file: archivePath, cwd: dir, gzip: true }, [
          executableBasename(),
        ]);
        renameSync(`${downloaded.archivePath}.owner`, `${archivePath}.owner`);
        rmSync(downloaded.archivePath);
        lastFakeArchivePath = archivePath;
        return { ...downloaded, archivePath };
      },
    };
  }

  it.each([
    {
      when: "there is no room to unpack the download",
      fill: (): void => {
        disk.freeBytes = 7;
      },
      client: (): RegistryClient => compressedArchiveClient("1.5.0"),
    },
    {
      when: "the disk fills while the unpacked files are flushed",
      fill: (): void => {
        disk.freeBytes = 7;
        disk.fullAt = executableBasename();
      },
      client: (): RegistryClient =>
        fakeRegistryClient({
          latest: "1.5.0",
          versions: [{ version: "1.5.0", yanked: false }],
          downloadGate: null,
          onDownloadStart: null,
        }),
    },
  ])(
    "stages nothing and keeps nothing of the download when $when",
    async ({ fill, client }) => {
      await writeInstall("1.0.0", {});
      const installed = snapshotTree(installDirFor(ENV));
      fill();

      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: null,
          automatic: false,
          onProgress: noopProgress,
          registryClient: client(),
          onWillDownload: null,
          beforeExtract: async () => {},
          ownAttempt: null,
        }),
      ).rejects.toMatchObject({
        code: "E_HOST_DISK_FULL",
        // What is free once the refused try has gone, not while it is there.
        details: { freeBytes: 7 },
      });

      expect(existsSync(stagedDirFor(ENV))).toBe(false);
      // The first place asked, or the file flushed, is in the temp folder.
      const asked = disk.askedAt[0];
      const tempDir = disk.fullAt === null ? asked : dirname(asked);
      expect(tempDir).not.toBe(hostHomeFor(ENV));
      expect(existsSync(tempDir)).toBe(false);
      expect(existsSync(lastFakeArchivePath)).toBe(false);
      expect(snapshotTree(installDirFor(ENV))).toEqual(installed);
    },
  );

  it.each([
    {
      damage: "cut short",
      apply: (program: string) => truncateSync(program, 1),
      message: "(1 of ",
    },
    {
      damage: "changed without a change of its length",
      apply: (program: string) =>
        writeFileSync(program, readFileSync(program).fill("#", 0, 1)),
      message: "is not the one in the archive",
    },
  ])(
    "stages nothing when the unpacked program is $damage before its checksum is taken",
    async ({ apply, message }) => {
      await writeInstall("1.0.0", {});
      const realOpen = fsPromises.open;
      let damaged = false;
      const open = vi
        .spyOn(fsPromises, "open")
        .mockImplementation(async (path, flags, mode) => {
          const handle = await realOpen(path, flags, mode);
          if (!damaged && basename(String(path)) === executableBasename()) {
            damaged = true;
            const close = handle.close.bind(handle);
            handle.close = async () => {
              await close();
              apply(String(path));
            };
          }
          return handle;
        });

      try {
        await expect(
          downloadAndStageHost({
            environment: ENV,
            versionRequest: null,
            automatic: false,
            onProgress: noopProgress,
            registryClient: compressedArchiveClient("1.5.0"),
            onWillDownload: null,
            // From here on, the next file opened is the one being unpacked. The
            // library imports `open` by name; this hands it the stand-in.
            beforeExtract: async () => syncBuiltinESMExports(),
            ownAttempt: null,
          }),
        ).rejects.toMatchObject({
          code: "E_HOST_INSTALL_FAILED",
          message: expect.stringContaining(message),
        });
      } finally {
        open.mockRestore();
        syncBuiltinESMExports();
      }

      expect(damaged).toBe(true);
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
    },
  );

  it("stages a compressed download with the checksum of its program", async () => {
    await writeInstall("1.0.0", {});

    await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: compressedArchiveClient("1.5.0"),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });

    expect(await readHostStagedRecordAt(stagedDirFor(ENV))).toMatchObject({
      version: "1.5.0",
      executableSha256: createHash("sha256")
        .update(readFileSync(join(stagedDirFor(ENV), executableBasename())))
        .digest("hex"),
    });
  });

  it("throws E_HOST_NOT_INSTALLED when no host is installed", async () => {
    const client = fakeRegistryClient({
      latest: "1.0.0",
      versions: [{ version: "1.0.0", yanked: false }],
      downloadGate: null,
      onDownloadStart: null,
    });
    await expect(
      downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: false,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      }),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_NOT_INSTALLED });
  });

  // Windows opens no folder, so it has no folder flush.
  it.skipIf(process.platform === "win32")(
    "has the staged files and their record on the disk before the stage takes its name, and the home folder after",
    async () => {
      await writeInstall("1.0.0", {});

      await downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.5.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions: [{ version: "1.5.0", yanked: false }],
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });

      const suffix = `>${stagedDirFor(ENV)}`;
      const published = disk.events.findIndex(
        (event) => event.startsWith("rename:") && event.endsWith(suffix),
      );
      expect(published).toBeGreaterThanOrEqual(0);
      const temp = disk.events[published].slice(
        "rename:".length,
        -suffix.length,
      );
      const before = disk.events.slice(0, published);
      const record = join(temp, "staged.json");
      const recorded = before.indexOf(`rename:${record}.tmp>${record}`);
      expect(recorded).toBeGreaterThanOrEqual(0);
      expect(before.slice(0, recorded)).toContain(
        `sync:${join(temp, executableBasename())}`,
      );
      expect(before.slice(recorded + 1)).toEqual([
        `sync:${record}`,
        `sync:${temp}`,
      ]);
      expect(disk.events.slice(published + 1)).toContain(
        `sync:${hostHomeFor(ENV)}`,
      );
    },
  );

  it("a delivered restarting attempt is completed before download stages the next version", async () => {
    await writeInstall("1.2.0", {});
    writeAttemptRecord({
      attemptId: "delivered-attempt",
      targetVersion: "1.2.0",
      phase: "restarting",
      execution: "active",
      continuation: "activate",
    });
    const deliveredEvidence = {
      evidence: {
        installed: { kind: "verified", version: "1.2.0" },
        staged: { kind: "absent" },
        running: {
          kind: "verified",
          version: "1.2.0",
          owner: "host-home-bound",
        },
      },
      fingerprint: "delivered-host-evidence",
      runningDiagnosis: "classified",
      runningRefusal: null,
      identityCompared: true,
      installIdentity: null,
      stageFingerprint: null,
    } satisfies AttemptRecoveryEvidenceObservation;
    recoveryEvidenceMock.observe.mockResolvedValue(deliveredEvidence);

    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions: [
          { version: "1.2.0", yanked: false },
          { version: "1.5.0", yanked: false },
        ],
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });

    expect(outcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "1.5.0",
    });
    const record = await readUpdateAttemptRecord(hostHomeFor(ENV));
    expect(record).toMatchObject({
      kind: "valid",
      value: {
        attemptId: "delivered-attempt",
        phase: "complete",
        execution: "terminal",
      },
    });
    expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");
  });

  it.each([
    {
      name: "a resumable activation: the target installed, the old version running",
      installed: "1.2.0",
      running: "1.0.0",
    },
    {
      name: "evidence that proves no continuation: the old version installed and running",
      installed: "1.0.0",
      running: "1.0.0",
    },
  ])(
    "leaves an undelivered restarting attempt byte-identical and yields to it ($name)",
    async ({ installed, running }) => {
      await writeInstall("1.0.0", {});
      writeAttemptRecord({
        attemptId: "undelivered-attempt",
        targetVersion: "1.2.0",
        phase: "restarting",
        execution: "active",
        continuation: "activate",
      });
      const path = updateAttemptRecordPath(hostHomeFor(ENV));
      const before = readFileSync(path, "utf8");
      recoveryEvidenceMock.observe.mockResolvedValue({
        evidence: {
          installed: { kind: "verified", version: installed },
          staged: { kind: "absent" },
          running: {
            kind: "verified",
            version: running,
            owner: "host-home-bound",
          },
        },
        fingerprint: `installed-${installed}-running-${running}`,
        runningDiagnosis: "classified",
        runningRefusal: null,
        identityCompared: true,
        installIdentity: null,
        stageFingerprint: null,
      } satisfies AttemptRecoveryEvidenceObservation);

      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: "1.5.0",
          automatic: false,
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "1.5.0",
            versions: [
              { version: "1.0.0", yanked: false },
              { version: "1.5.0", yanked: false },
            ],
            downloadGate: null,
            onDownloadStart: null,
          }),
          onWillDownload: null,
          beforeExtract: async () => {},
          ownAttempt: null,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });

      expect(readFileSync(path, "utf8")).toBe(before);
      expect(await readHostStagedRecord(ENV)).toBeNull();
    },
  );

  it("admits a download after a refused restarting attempt is terminal failed", async () => {
    await writeInstall("1.0.0", {});
    writeAttemptRecord({
      attemptId: "refused-attempt",
      targetVersion: "1.2.0",
      phase: "failed",
      execution: "terminal",
      continuation: null,
      completedAt: "2026-12-01T00:00:00.000Z",
      error: {
        code: CLI_ERROR_CODES.HOST_UPDATE_RESTART_REQUIRED,
        phase: "restarting",
        message: "no Traycer host service is registered",
      },
    });

    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions: [
          { version: "1.0.0", yanked: false },
          { version: "1.5.0", yanked: false },
        ],
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });

    expect(outcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "1.5.0",
    });
    expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");
  });

  it("does not alter an active attempt while a live holder owns its lock", async () => {
    await writeInstall("1.0.0", {});
    writeAttemptRecord({
      attemptId: "live-attempt",
      targetVersion: "1.2.0",
      phase: "restarting",
      execution: "active",
      continuation: "activate",
    });
    const path = updateAttemptRecordPath(hostHomeFor(ENV));
    const before = readFileSync(path, "utf8");
    const acquired = await acquireUpdateAttemptLock({
      hostHomeDir: hostHomeFor(ENV),
      reason: "live-holder",
      waitMs: 0,
      pollIntervalMs: 25,
    });
    if (acquired.kind !== "acquired") throw new Error("lock was not free");

    try {
      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: "1.5.0",
          automatic: false,
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "1.5.0",
            versions: [
              { version: "1.0.0", yanked: false },
              { version: "1.5.0", yanked: false },
            ],
            downloadGate: null,
            onDownloadStart: null,
          }),
          onWillDownload: null,
          beforeExtract: async () => {},
          ownAttempt: null,
        }),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.CLI_LOCK_BUSY });
    } finally {
      await acquired.handle.release();
    }

    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("throws before any lock or transfer when the manifest's latest is not valid SemVer", async () => {
    await writeInstall("1.0.0", {});
    let downloadStarted = false;
    const client = fakeRegistryClient({
      // Malformed - the "v" prefix is not valid SemVer. A real registry
      // publisher bug, not user input.
      latest: "v2.0.0",
      versions: [{ version: "v2.0.0", yanked: false }],
      downloadGate: null,
      onDownloadStart: () => {
        downloadStarted = true;
      },
    });
    await expect(
      downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: false,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      }),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE });
    expect(downloadStarted).toBe(false);
    expect(await readHostStagedRecord(ENV)).toBeNull();
  });
  it("short-circuits when the installed version is already at or above the target", async () => {
    await writeInstall("1.5.0", {});
    let downloadStarted = false;
    const client = fakeRegistryClient({
      latest: "1.5.0",
      versions: [{ version: "1.5.0", yanked: false }],
      downloadGate: null,
      onDownloadStart: () => {
        downloadStarted = true;
      },
    });
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: client,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "short-circuit",
      reason: "installed-up-to-date",
    });
    expect(downloadStarted).toBe(false);
  });

  it("EXPLICIT request for another build of the installed release (2.0.0+foo over 2.0.0+bar): refused as E_HOST_UPDATE_NOT_NEWER before any transfer, not 'up to date'", async () => {
    // Codex r3945280604: the comparator calls the pair equal, so this read
    // as installed-up-to-date and `host update --version 2.0.0+foo` exited 0
    // with the requested artifact never delivered. Falsification: drop the
    // string check in phase 1 and this resolves as a short-circuit.
    await writeInstall("2.0.0+bar", {});
    let downloadStarted = false;
    let announced = false;
    await expect(
      downloadAndStageHost({
        environment: ENV,
        versionRequest: "2.0.0+foo",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "2.0.0+foo",
          versions: [{ version: "2.0.0+foo", yanked: false }],
          downloadGate: null,
          onDownloadStart: () => {
            downloadStarted = true;
          },
        }),
        onWillDownload: async () => {
          announced = true;
        },
        beforeExtract: async () => {},
        ownAttempt: null,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
      details: { targetVersion: "2.0.0+foo", installedVersion: "2.0.0+bar" },
    });
    expect(downloadStarted).toBe(false);
    expect(announced).toBe(false);
    expect(await readHostStagedRecord(ENV)).toBeNull();
  });

  it("EXPLICIT request BELOW the installed record (1.2.0 over 2.0.0): refused as E_HOST_UPDATE_NOT_NEWER before any transfer - a request that delivered nothing does not report 'up to date'", async () => {
    // Falsification: narrow the phase-1 check back to the comparator's
    // "equal" and this resolves as installed-up-to-date, exit 0, with
    // nothing delivered for 1.2.0.
    await writeInstall("2.0.0", {});
    let downloadStarted = false;
    await expect(
      downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.2.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "2.0.0",
          versions: [
            { version: "1.2.0", yanked: false },
            { version: "2.0.0", yanked: false },
          ],
          downloadGate: null,
          onDownloadStart: () => {
            downloadStarted = true;
          },
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
      message: expect.stringContaining("newer than the requested 1.2.0"),
      details: { targetVersion: "1.2.0", installedVersion: "2.0.0" },
    });
    expect(downloadStarted).toBe(false);
    expect(await readHostStagedRecord(ENV)).toBeNull();
  });

  it("EXPLICIT request for the installed record's own string (2.0.0+bar over 2.0.0+bar): up to date (control)", async () => {
    await writeInstall("2.0.0+bar", {});
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: "2.0.0+bar",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "2.0.0+bar",
        versions: [{ version: "2.0.0+bar", yanked: false }],
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "short-circuit",
      reason: "installed-up-to-date",
      installedVersion: "2.0.0+bar",
    });
  });

  it("IMPLICIT latest 2.0.0 over an installed 2.0.0+bar: up to date - the registry's release is installed, in a build the promote gate would not replace (control)", async () => {
    await writeInstall("2.0.0+bar", {});
    let downloadStarted = false;
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "2.0.0",
        versions: [{ version: "2.0.0", yanked: false }],
        downloadGate: null,
        onDownloadStart: () => {
          downloadStarted = true;
        },
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "short-circuit",
      reason: "installed-up-to-date",
    });
    expect(downloadStarted).toBe(false);
  });

  it("short-circuits when the target is already staged", async () => {
    await writeInstall("1.0.0", {});
    let downloadStarted = false;
    const versions = [
      { version: "1.0.0", yanked: false },
      { version: "1.5.0", yanked: false },
    ];
    // First call stages 1.5.0.
    await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");

    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: null,
        onDownloadStart: () => {
          downloadStarted = true;
        },
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "short-circuit",
      reason: "already-staged",
    });
    expect(downloadStarted).toBe(false);
  });

  async function downloadsAgainOverStageWith(
    forge: typeof linkSync | null,
  ): Promise<void> {
    await writeInstall("1.0.0", {});
    let downloads = 0;
    const stage = () =>
      downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.5.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions: [{ version: "1.5.0", yanked: false }],
          downloadGate: null,
          onDownloadStart: () => {
            downloads += 1;
          },
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
    const evidencePath = join(stagedDirFor(ENV), "staged.mldsa.json");
    const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
    try {
      // The older CLI: bakes no key, so writes no evidence.
      config.hostTrustedMldsaPubkeys = [];
      await stage();
      expect(existsSync(evidencePath)).toBe(false);
      if (forge !== null) {
        forge(join(stagedDirFor(ENV), "staged.json"), evidencePath);
      }

      config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
      const outcome = await stage();

      expect(outcome.outcome).not.toBe("short-circuit");
      expect(downloads).toBe(2);
      const record = await readHostStagedRecord(ENV);
      expect(JSON.parse(readFileSync(evidencePath, "utf8"))).toEqual({
        stageId: record?.stageId,
        archiveSha256: record?.archiveSha256,
      });
    } finally {
      config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
    }
  }

  it.each([
    ["no evidence", null],
    ["evidence hard-linked to staged.json", linkSync],
  ])("downloads again over an older CLI's stage with %s", (_n, forge) =>
    downloadsAgainOverStageWith(forge),
  );

  it.skipIf(process.platform === "win32")(
    "downloads again over an older CLI's stage with evidence symlinked to staged.json",
    () => downloadsAgainOverStageWith(symlinkSync),
  );

  // A stage whose evidence cannot be opened. chmod cannot do that to root,
  // nor on Windows.
  async function writeUnreadableStage(version: string): Promise<void> {
    const stagedDir = stagedDirFor(ENV);
    mkdirSync(stagedDir, { recursive: true });
    writeFileSync(join(stagedDir, executableBasename()), "binary");
    await writeHostStagedRecordAt(stagedDir, {
      schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
      stageId: "unreadable-stage",
      version,
      runtimeVersion: null,
      archiveSha256: "b".repeat(64),
      sizeBytes: 1,
      source: { kind: "registry", value: version },
      signatureKeyId: "test-key",
      signatureVerifiedAt: new Date().toISOString(),
      executablePath: executableBasename(),
      platform: currentInstallPlatform(),
      arch: currentInstallArch(),
      executableSha256: null,
    });
    writeFileSync(join(stagedDir, "staged.mldsa.json"), "{}", { mode: 0o000 });
  }

  async function withBakedKey(run: () => Promise<void>): Promise<void> {
    const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
    config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
    try {
      await run();
    } finally {
      config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
    }
  }

  // The stage and its unreadable evidence are exactly as they were left.
  async function expectUntouchedStage(): Promise<void> {
    expect((await readHostStagedRecordAt(stagedDirFor(ENV)))?.stageId).toBe(
      "unreadable-stage",
    );
    expect(
      statSync(join(stagedDirFor(ENV), "staged.mldsa.json")).mode & 0o777,
    ).toBe(0);
  }

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "stops before any transfer on a stage whose evidence cannot be read",
    async () => {
      await writeInstall("1.0.0", {});
      await withBakedKey(async () => {
        await writeUnreadableStage("1.5.0");
        let downloads = 0;

        await expect(
          stageFrom(
            null,
            "1.5.0",
            () => {
              downloads += 1;
            },
            null,
          ),
        ).rejects.toMatchObject({ code: "E_HOST_INSTALL_RECORD_INVALID" });

        expect(downloads).toBe(0);
        await expectUntouchedStage();
      });
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "promotes nothing over an unreadable stage that appeared mid-download",
    async () => {
      await writeInstall("1.0.0", {});
      await withBakedKey(async () => {
        let started = (): void => undefined;
        let release = (): void => undefined;
        const downloading = new Promise<void>((resolve) => {
          started = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const run = stageFrom(null, "1.5.0", () => started(), gate);
        await downloading;
        await writeUnreadableStage("1.5.0");
        release();

        await expect(run).rejects.toMatchObject({
          code: "E_HOST_INSTALL_RECORD_INVALID",
        });
        await expectUntouchedStage();
      });
    },
  );

  it("preserves a newer canonical stage when its sidecar read fails at the locked download decision", async () => {
    await writeInstall("1.0.0", {});
    let started = (): void => undefined;
    let release = (): void => undefined;
    const downloading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = stageFrom(null, "1.5.0", () => started(), gate);
    await downloading;
    await writeUnreadableStage("1.6.0");
    // Let reconciliation read it. Only the locked promotion read fails.
    disk.failStagedReadPath = join(stagedDirFor(ENV), "staged.json");
    release();

    await expect.soft(run).rejects.toMatchObject({ code: "EIO" });
    disk.failStagedReadPath = null;
    expect((await readHostStagedRecordAt(stagedDirFor(ENV)))?.stageId).toBe(
      "unreadable-stage",
    );
  });

  it.each(["before", "during"])(
    "keeps the stage if install recovery becomes unreadable %s a download",
    async (when) => {
      const installed = await writeInstall("1.0.0", {});
      await stageFrom(null, "1.5.0", () => undefined, null);
      const stage = snapshotTree(stagedDirFor(ENV));
      const aside = `${installDirFor(ENV)}.old-1000`;
      const damageInstall = () => {
        rmSync(installed.executablePath);
        mkdirSync(aside);
        writeFileSync(join(aside, "install.json"), "{}");
      };
      if (when === "before") damageInstall();
      const onDownloadStart = vi.fn(() => {
        if (when === "during") damageInstall();
      });
      const versions = ["1.5.0", "1.6.0"].map((version) => ({
        version,
        yanked: false,
      }));
      await expect(
        downloadAutomatic("1.6.0", versions, { onDownloadStart }),
      ).rejects.toMatchObject({ code: "E_HOST_INSTALL_RECORD_INVALID" });
      expect(onDownloadStart).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
      expect(snapshotTree(stagedDirFor(ENV))).toEqual(stage);
      expect(readFileSync(join(aside, "install.json"), "utf8")).toBe("{}");
    },
  );

  it.each(["known install with newer aside", "unreadable newest aside"])(
    "automatic download refuses conflicting recovery evidence (%s) without changing install artifacts",
    async (conflict) => {
      const installDir = installDirFor(ENV);
      const home = hostHomeFor(ENV);
      await writeInstall("2.0.0", {});
      renameSync(installDir, `${installDir}.old-2000`);
      const known = await writeInstall("1.0.0", {});
      if (conflict === "known install with newer aside") {
        rmSync(known.executablePath);
      } else {
        renameSync(installDir, `${installDir}.old-0001`);
        writeFileSync(join(`${installDir}.old-2000`, "install.json"), "{}");
      }
      const snapshot = (): Record<string, Record<string, string>> =>
        Object.fromEntries(
          readdirSync(home)
            .filter(
              (entry) => entry === "install" || entry.startsWith("install."),
            )
            .map((name) => [name, snapshotTree(join(home, name))]),
        );
      const before = snapshot();

      for (let attempt = 0; attempt < 2; attempt += 1) {
        await expect(
          downloadAutomatic("3.0.0", [{ version: "3.0.0", yanked: false }], {}),
        ).rejects.toMatchObject({ code: "E_HOST_INSTALL_RECORD_INVALID" });
        expect(snapshot()).toEqual(before);
      }
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps the old stage and the verified archive when an explicit download meets evidence gone unreadable",
    async () => {
      await writeInstall("1.0.0", {});
      await withBakedKey(async () => {
        await stageFrom("1.5.0", "1.5.0", () => undefined, null);
        const old = await readHostStagedRecord(ENV);
        let started = (): void => undefined;
        let release = (): void => undefined;
        const downloading = new Promise<void>((resolve) => {
          started = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const run = downloadAndStageHost({
          environment: ENV,
          versionRequest: "1.6.0",
          automatic: false,
          onProgress: noopProgress,
          // The feed still offers 1.5.0, so its stage is not withdrawn.
          registryClient: fakeRegistryClient({
            latest: "1.6.0",
            versions: [
              { version: "1.5.0", yanked: false },
              { version: "1.6.0", yanked: false },
            ],
            downloadGate: gate,
            onDownloadStart: () => started(),
          }),
          onWillDownload: null,
          beforeExtract: async () => {},
          ownAttempt: null,
        });
        await downloading;
        const evidencePath = join(stagedDirFor(ENV), "staged.mldsa.json");
        chmodSync(evidencePath, 0o000);
        release();

        await expect(run).rejects.toMatchObject({
          code: "E_HOST_INSTALL_RECORD_INVALID",
        });
        expect((await readHostStagedRecordAt(stagedDirFor(ENV)))?.stageId).toBe(
          old?.stageId,
        );
        expect(statSync(evidencePath).mode & 0o777).toBe(0);
        expect(existsSync(lastFakeArchivePath)).toBe(true);
      });
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "plans around an unreadable stage by its identity without throwing",
    async () => {
      await writeInstall("1.0.0", {});
      await withBakedKey(async () => {
        await writeUnreadableStage("1.5.0");

        const plan = await resolveUpdatePlan({
          environment: ENV,
          request: {
            intent: "install",
            versionRequest: null,
            allowDowngrade: false,
          },
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "1.5.0",
            versions: [{ version: "1.5.0", yanked: false }],
            downloadGate: null,
            onDownloadStart: null,
          }),
        });

        expect(plan).toMatchObject({
          kind: "already-staged",
          identity: {
            stagedVersion: "1.5.0",
            stageFingerprint: "unreadable-stage",
          },
        });
      });
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "purges a withdrawn stage with unreadable evidence and stages the replacement",
    async () => {
      await writeInstall("1.0.0", {});
      await withBakedKey(async () => {
        await writeUnreadableStage("1.6.0");

        const outcome = await downloadAndStageHost({
          environment: ENV,
          versionRequest: null,
          automatic: false,
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "1.5.0",
            versions: [
              { version: "1.6.0", yanked: true },
              { version: "1.5.0", yanked: false },
            ],
            downloadGate: null,
            onDownloadStart: null,
          }),
          onWillDownload: null,
          beforeExtract: async () => {},
          ownAttempt: null,
        });

        expect(outcome).toMatchObject({ outcome: "promoted" });
        expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "promotes nothing from an archive that carries the evidence name",
    async () => {
      await writeInstall("1.0.0", {});
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions: [{ version: "1.5.0", yanked: false }],
        downloadGate: null,
        onDownloadStart: null,
      });
      const tree = mkdtempSync(join(archiveTmpDir, "tree-"));
      writeFileSync(join(tree, executableBasename()), "fake host binary");
      symlinkSync(executableBasename(), join(tree, "staged.mldsa.json"));
      const archivePath = join(archiveTmpDir, "host.tar.gz");
      execFileSync("tar", ["-czf", archivePath, "-C", tree, "."]);
      const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
      config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
      try {
        await expect(
          downloadAndStageHost({
            environment: ENV,
            versionRequest: "1.5.0",
            automatic: false,
            onProgress: noopProgress,
            registryClient: {
              ...client,
              downloadAndVerify: async (entry, asset, onProgress) => ({
                ...(await client.downloadAndVerify(entry, asset, onProgress)),
                archivePath,
              }),
            },
            onWillDownload: null,
            beforeExtract: async () => {},
            ownAttempt: null,
          }),
        ).rejects.toMatchObject({ code: "E_HOST_INSTALL_FAILED" });
        expect(existsSync(stagedDirFor(ENV))).toBe(false);
      } finally {
        config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
      }
    },
  );

  it("replaces a legacy target-stage with no handoff fingerprint instead of short-circuiting it forever", async () => {
    await writeInstall("1.0.0", {});
    const versions = [
      { version: "1.0.0", yanked: false },
      { version: "1.5.0", yanked: false },
    ];
    await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    const recordPath = join(stagedDirFor(ENV), "staged.json");
    const legacy = JSON.parse(readFileSync(recordPath, "utf8")) as {
      stageId?: unknown;
    };
    delete legacy.stageId;
    writeFileSync(recordPath, JSON.stringify(legacy));

    let downloadStarted = false;
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: true,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: null,
        onDownloadStart: () => {
          downloadStarted = true;
        },
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });

    expect(outcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "1.5.0",
    });
    expect(downloadStarted).toBe(true);
    expect((await readHostStagedRecord(ENV))?.stageId).not.toBeNull();
  });

  it("downloads and promotes a fresh, strictly-newer version by default (latest)", async () => {
    await writeInstall("1.0.0", {});
    const client = fakeRegistryClient({
      latest: "1.5.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ],
      downloadGate: null,
      onDownloadStart: null,
    });
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: client,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "1.5.0",
      installedVersion: "1.0.0",
    });
    const staged = await readHostStagedRecord(ENV);
    expect(staged?.version).toBe("1.5.0");
    expect(staged?.platform).toBe(currentInstallPlatform());
    expect(staged?.arch).toBe(currentInstallArch());
    expect(staged?.source).toEqual({ kind: "registry", value: "1.5.0" });
  });

  it("releases the download slot - archive and ownership marker - on a successful promote, without touching the cache dir", async () => {
    await writeInstall("1.0.0", {});
    const client = fakeRegistryClient({
      latest: "1.5.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ],
      downloadGate: null,
      onDownloadStart: null,
    });
    await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: client,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    // The archive now lives in the SHARED download cache keyed by
    // version+sha (registry/download-cache.ts), so the consumer must drop
    // its own archive plus the ownership marker and nothing else. The old
    // `rm(dirname(archivePath))` would take the whole cache with it -
    // including another process's in-flight partial.
    // The download actually ran, so the absence checks below are about this
    // test's own archive rather than an empty path.
    expect(lastFakeArchivePath).not.toBe("");
    expect(existsSync(lastFakeArchivePath)).toBe(false);
    expect(existsSync(`${lastFakeArchivePath}.owner`)).toBe(false);
    expect(existsSync(dirname(lastFakeArchivePath))).toBe(true);
  });

  it("keeps the verified archive and drops only the claim when the work AFTER the download fails", async () => {
    await writeInstall("1.0.0", {});
    let stagedArchivePath = "";
    const client = unresolvableArchiveRegistryClient(
      fakeRegistryClient({
        latest: "1.5.0",
        versions: [
          { version: "1.0.0", yanked: false },
          { version: "1.5.0", yanked: false },
        ],
        downloadGate: null,
        onDownloadStart: null,
      }),
      (archivePath) => {
        stagedArchivePath = archivePath;
      },
    );
    await expect(
      downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: false,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      }),
    ).rejects.toThrow(/expected executable/);
    // These bytes already cleared sha256 AND minisign. Whatever failed
    // afterwards is local, so re-downloading them over the throttled link
    // this whole feature exists for could not produce anything different -
    // the next run resumes this file over a single 416 instead. Only the
    // ownership claim comes off, so another process is free to take it.
    expect(existsSync(stagedArchivePath)).toBe(true);
    expect(existsSync(`${stagedArchivePath}.owner`)).toBe(false);
  });

  it("yank-heal: discards a now-yanked stage with no download when the target resolves back to installed", async () => {
    await writeInstall("1.0.0", {});
    const olderVersions = [
      { version: "1.0.0", yanked: false },
      { version: "1.5.0", yanked: false },
    ];
    await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions: olderVersions,
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");

    // 1.5.0 gets yanked and the registry's latest reverts to 1.0.0
    // (already installed).
    let downloadStarted = false;
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.0.0",
        versions: [
          { version: "1.0.0", yanked: false },
          { version: "1.5.0", yanked: true },
        ],
        downloadGate: null,
        onDownloadStart: () => {
          downloadStarted = true;
        },
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(downloadStarted).toBe(false);
    expect(outcome).toMatchObject({
      outcome: "short-circuit",
      reason: "installed-up-to-date",
    });
    expect(await readHostStagedRecord(ENV)).toBeNull();
  });

  it("yank-heal: discards a yanked stage and re-stages a newer replacement", async () => {
    await writeInstall("1.0.0", {});
    await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions: [
          { version: "1.0.0", yanked: false },
          { version: "1.5.0", yanked: false },
        ],
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");

    // 1.5.0 gets yanked; 2.0.0 is now latest.
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "2.0.0",
        versions: [
          { version: "1.0.0", yanked: false },
          { version: "1.5.0", yanked: true },
          { version: "2.0.0", yanked: false },
        ],
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "2.0.0",
    });
    expect((await readHostStagedRecord(ENV))?.version).toBe("2.0.0");
  });

  it("--automatic refuses to stage over an incomparable (local-*) installed version, without announcing a download", async () => {
    await writeInstall("local-custom-build-2026", {});
    let downloadStarted = false;
    // The third short-circuit named in `onWillDownload`'s doc: nothing is
    // transferred, so nothing is announced. Falsification: move the hook
    // above the promotion decision and it fires here.
    const onWillDownload = vi.fn(async () => undefined);
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: true,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions: [{ version: "1.5.0", yanked: false }],
        downloadGate: null,
        onDownloadStart: () => {
          downloadStarted = true;
        },
      }),
      onWillDownload,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "short-circuit",
      reason: "automatic-refused-incomparable-installed",
    });
    expect(downloadStarted).toBe(false);
    expect(onWillDownload).not.toHaveBeenCalled();
  });
  it("an explicit version request proceeds over an incomparable (local-*) installed version", async () => {
    await writeInstall("local-custom-build-2026", {});
    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions: [{ version: "1.5.0", yanked: false }],
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "1.5.0",
    });
  });

  it("an explicit download discards when the installed version overtakes it during the unlocked transfer", async () => {
    await writeInstall("1.0.0", {});
    const gate = makeGate();
    const started = makeGate();
    const client = fakeRegistryClient({
      latest: "1.5.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
        { version: "2.0.0", yanked: false },
      ],
      downloadGate: gate.promise,
      onDownloadStart: () => started.release(),
    });
    const downloadPromise = downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: client,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    await started.promise;
    // Simulate a concurrent, faster `host install 2.0.0` completing while
    // this explicit download for 1.5.0 is still in flight - the fresh
    // locked read at promote time must catch that 1.5.0 is no longer
    // newer than what's now installed.
    await writeInstall("2.0.0", {});
    gate.release();
    const outcome = await downloadPromise;
    expect(outcome).toMatchObject({
      outcome: "discarded",
      reason: "not-newer-than-installed",
    });
    expect(await readHostStagedRecord(ENV)).toBeNull();
  });

  it("--automatic discards when the installed version becomes incomparable during the unlocked transfer", async () => {
    await writeInstall("1.0.0", {});
    const gate = makeGate();
    const started = makeGate();
    const client = fakeRegistryClient({
      latest: "1.5.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ],
      downloadGate: gate.promise,
      onDownloadStart: () => started.release(),
    });
    const downloadPromise = downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: true,
      onProgress: noopProgress,
      registryClient: client,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    await started.promise;
    // Simulate a concurrent local-file install swapping in an
    // incomparable build while this automatic download is still in
    // flight - phase 1 saw a comparable installed version and let the
    // download proceed, but phase 3's fresh locked read must re-refuse.
    await writeInstall("local-swapped-build-2026", {});
    gate.release();
    const outcome = await downloadPromise;
    expect(outcome).toMatchObject({
      outcome: "discarded",
      reason: "automatic-refused-incomparable-installed",
    });
    expect(await readHostStagedRecord(ENV)).toBeNull();
  });

  it("an explicit version request replaces any existing stage, even a newer one", async () => {
    await writeInstall("1.0.0", {});
    const versions = [
      { version: "1.0.0", yanked: false },
      { version: "1.2.0", yanked: false },
      { version: "1.5.0", yanked: false },
    ];
    await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.5.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");

    const outcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: "1.2.0",
      automatic: false,
      onProgress: noopProgress,
      registryClient: fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: null,
        onDownloadStart: null,
      }),
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(outcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "1.2.0",
    });
    expect((await readHostStagedRecord(ENV))?.version).toBe("1.2.0");
  });

  it("serializes overlapping downloads across the transfer", async () => {
    await writeInstall("1.0.0", {});
    const gate = makeGate();
    const slowStarted = makeGate();
    let fastStarted = false;
    const slowClient = fakeRegistryClient({
      latest: "1.2.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.2.0", yanked: false },
      ],
      downloadGate: gate.promise,
      onDownloadStart: () => slowStarted.release(),
    });
    const fastClient = fakeRegistryClient({
      latest: "1.5.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ],
      downloadGate: null,
      onDownloadStart: () => {
        fastStarted = true;
      },
    });

    const slowPromise = downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: slowClient,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    await slowStarted.promise;
    const firstFastAttempt = downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: fastClient,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    const firstFastResult = firstFastAttempt.then(
      (outcome) => ({ kind: "outcome" as const, outcome }),
      (error: unknown) => ({ kind: "error" as const, error }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    // T2 serialization: one outer stage-maintenance capability spans the
    // transfer, so overlapping downloads in one segment are unrepresentable.
    // Positively prove the second transfer has not started while the first
    // owns that capability.
    expect(fastStarted).toBe(false);
    const busyResult = await firstFastResult;
    expect(busyResult.kind).toBe("error");
    if (busyResult.kind !== "error") {
      throw new Error("concurrent same-process download unexpectedly ran");
    }
    expect(busyResult.error).toBeInstanceOf(CliError);
    expect((busyResult.error as CliError).code).toBe(
      CLI_ERROR_CODES.CLI_LOCK_BUSY,
    );

    gate.release();
    const slowOutcome = await slowPromise;
    expect(slowOutcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "1.2.0",
    });

    const fastOutcome = await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: fastClient,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(fastOutcome).toMatchObject({
      outcome: "promoted",
      stagedVersion: "1.5.0",
    });
    expect(fastStarted).toBe(true);
    expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");
  });

  it("keeps latest-stage promotion monotonic for either completion order", () => {
    expect(
      decideHostDownloadPromotion({
        candidateVersion: "1.2.0",
        installedVersion: "1.0.0",
        stagedVersion: "1.5.0",
        stagedStageId: "newer-stage",
        explicitVersionRequested: false,
        automatic: false,
      }),
    ).toEqual({ kind: "discard", reason: "not-strictly-newer" });
    expect(
      decideHostDownloadPromotion({
        candidateVersion: "1.5.0",
        installedVersion: "1.0.0",
        stagedVersion: "1.2.0",
        stagedStageId: "older-stage",
        explicitVersionRequested: false,
        automatic: false,
      }),
    ).toEqual({ kind: "promote" });
  });

  it("promote-after-uninstall does not resurrect a stage", async () => {
    await writeInstall("1.0.0", {});
    const gate = makeGate();
    // Handshake so the simulated uninstall only fires once the download
    // has genuinely reached phase 2 (past phase 1's own install-record
    // read) - without it, the synchronous `rmSync` below can race ahead
    // of `downloadAndStageHost`'s first `await` and delete the install
    // dir before phase 1 even runs, making the whole call throw
    // E_HOST_NOT_INSTALLED instead of exercising the promote-time
    // "install-record-vanished" discard path this test targets.
    const started = makeGate();
    const client = fakeRegistryClient({
      latest: "1.5.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ],
      downloadGate: gate.promise,
      onDownloadStart: () => started.release(),
    });
    const downloadPromise = downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: client,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    await started.promise;
    // Simulate a concurrent `host uninstall` completing while the download
    // is still in flight (no lock is held during transfer, so this is a
    // legitimate interleaving).
    rmSync(installDirFor(ENV), { recursive: true, force: true });

    gate.release();
    const outcome = await downloadPromise;
    expect(outcome).toMatchObject({
      outcome: "discarded",
      reason: "install-record-vanished",
    });
    expect(await readHostStagedRecord(ENV)).toBeNull();
  });

  it("holds no cli-lock during the download/extract transfer", async () => {
    await writeInstall("1.0.0", {});
    const gate = makeGate();
    let lockAcquiredDuringTransfer = false;
    const client = fakeRegistryClient({
      latest: "1.5.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ],
      downloadGate: gate.promise,
      onDownloadStart: () => {
        // Fires once download has started, i.e. past the phase-1 lock
        // section. A contender (standing in for `host ensure`) must be
        // able to acquire the lock promptly.
        void (async () => {
          const handle = await acquireCliLock({
            environment: ENV,
            reason: "ensure-probe",
            waitMs: 2000,
            pollIntervalMs: 25,
          });
          lockAcquiredDuringTransfer = true;
          await handle.release();
          gate.release();
        })();
      },
    });
    await downloadAndStageHost({
      environment: ENV,
      versionRequest: null,
      automatic: false,
      onProgress: noopProgress,
      registryClient: client,
      onWillDownload: null,
      beforeExtract: async () => {},
      ownAttempt: null,
    });
    expect(lockAcquiredDuringTransfer).toBe(true);
  });

  it("leaves no stage or temp litter when download/verify fails", async () => {
    await writeInstall("1.0.0", {});
    const base = fakeRegistryClient({
      latest: "1.5.0",
      versions: [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ],
      downloadGate: null,
      onDownloadStart: null,
    });
    await expect(
      downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: false,
        onProgress: noopProgress,
        registryClient: throwingRegistryClient(base),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      }),
    ).rejects.toThrow(/simulated download failure/);

    expect(await readHostStagedRecord(ENV)).toBeNull();
    const stagingRoot = stagingRootFor(ENV);
    const leftoverEntries = (() => {
      try {
        return readdirSync(stagingRoot);
      } catch {
        return [];
      }
    })();
    expect(leftoverEntries).toEqual([]);
  });

  // Attempt admission and stage promotion. The ordinary stage-maintenance
  // route keeps its lock through transfer; the eligible automatic parked
  // route snapshots both locks briefly and rechecks the park at promotion.
  describe("parked automatic replacement and ordinary promotion guards", () => {
    const versions = [
      { version: "6.5.6", yanked: false },
      { version: "6.5.7", yanked: false },
      { version: "6.5.8", yanked: false },
      { version: "6.6.9", yanked: false },
      { version: "6.7.0", yanked: false },
    ];
    async function setupParkedStage(
      installedVersion: string,
      installOverrides: Partial<HostInstallRecord>,
    ) {
      const installed = await writeInstall(installedVersion, installOverrides);
      await expect(
        downloadAutomatic("6.5.8", versions, {}),
      ).resolves.toMatchObject({
        outcome: "promoted",
        stagedVersion: "6.5.8",
      });
      const stage = await readHostStagedRecord(ENV);
      if (stage === null) throw new Error("fixture stage was not written");
      const park = await seedParkedAttempt({ installed, stage });
      return { installed, stage, park };
    }

    it("does not transfer a pinned Desktop replacement when the local permission is denied", async () => {
      const { stage, park } = await setupParkedStage("6.5.7", {});
      updateOriginMock.byDesktop = true;
      const waitingPath = join(stagedDirFor(ENV), executableBasename());
      const waitingBytes = readFileSync(waitingPath);
      let transfers = 0;
      const client = fakeRegistryClient({
        latest: "6.7.0",
        versions,
        downloadGate: null,
        onDownloadStart: () => {
          transfers++;
        },
      });
      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: "6.6.9",
          automatic: false,
          onProgress: noopProgress,
          registryClient: client,
          onWillDownload: null,
          beforeExtract: async () => {},
          ownAttempt: null,
          authorizeParkReplacement: async () => false,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(transfers).toBe(0);
      expect(readFileSync(waitingPath)).toEqual(waitingBytes);
      expect(await readHostStagedRecord(ENV)).toEqual(stage);
      expect(await readUpdateAttemptRecord(hostHomeFor(ENV))).toMatchObject({
        kind: "valid",
        value: { attemptId: park.attemptId, targetVersion: stage.version },
      });
    });

    it("keeps parked A when automatic permission turns off during B's transfer", async () => {
      const { stage, park } = await setupParkedStage("6.5.7", {});
      let permission = true;
      let transfers = 0;
      const waitingPath = join(stagedDirFor(ENV), executableBasename());
      const waitingBytes = readFileSync(waitingPath);
      await expect(
        downloadAutomatic("6.6.9", versions, {
          authorizeParkReplacement: async () => permission,
          onDownloadStart: () => {
            transfers++;
            permission = false;
          },
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(transfers).toBe(1);
      expect(readFileSync(waitingPath)).toEqual(waitingBytes);
      expect(await readHostStagedRecord(ENV)).toEqual(stage);
      expect(await readUpdateAttemptRecord(hostHomeFor(ENV))).toMatchObject({
        kind: "valid",
        value: { attemptId: park.attemptId, targetVersion: stage.version },
      });
    });

    it("promotes a newer automatic stage over a waiting-for-work target without touching the installed host", async () => {
      const {
        installed,
        stage: parkedStage,
        park: seededAttempt,
      } = await setupParkedStage("6.5.7", {});
      const attemptBefore = await readUpdateAttemptRecord(hostHomeFor(ENV));
      expect(attemptBefore.kind).toBe("valid");
      if (attemptBefore.kind !== "valid") {
        throw new Error("parked attempt was not written to disk");
      }
      expect(attemptBefore.value).toMatchObject({
        attemptId: seededAttempt.attemptId,
        targetVersion: "6.5.8",
        trigger: "automatic",
        phase: "waiting-for-work",
        continuation: "resume-apply",
        claim: { stageFingerprint: parkedStage.stageId },
      });
      const installedBytes = readFileSync(installed.executablePath);

      const gate = makeGate();
      const downloadStarted = makeGate();
      const unlockedPhases: string[] = [];
      const proveLocksReleased = async (phase: string): Promise<void> => {
        const attemptLock = await acquireUpdateAttemptLock({
          hostHomeDir: hostHomeFor(ENV),
          reason: `probe-${phase}`,
          waitMs: 0,
          pollIntervalMs: 10,
        });
        if (attemptLock.kind !== "acquired") {
          throw new Error(`attempt lock was held during ${phase}`);
        }
        try {
          const cliLock = await acquireCliLock({
            environment: ENV,
            reason: `probe-${phase}`,
            waitMs: 0,
            pollIntervalMs: 10,
          });
          await cliLock.release();
        } finally {
          await attemptLock.handle.release();
        }
        unlockedPhases.push(phase);
      };
      const downloadPromise = downloadAutomatic("6.6.9", versions, {
        downloadGate: gate.promise,
        onDownloadStart: () => downloadStarted.release(),
        beforeExtract: () => proveLocksReleased("extract"),
      });
      try {
        await Promise.race([
          downloadStarted.promise,
          downloadPromise.then(() => {
            throw new Error("replacement completed before its transfer gate");
          }),
        ]);
        await proveLocksReleased("download");
      } finally {
        gate.release();
      }
      const outcome = await downloadPromise;

      expect(outcome).toMatchObject({
        outcome: "promoted",
        stagedVersion: "6.6.9",
      });
      expect(unlockedPhases).toEqual(["download", "extract"]);
      const stageAfter = await readHostStagedRecord(ENV);
      expect(stageAfter?.version).toBe("6.6.9");
      const attemptAfter = await readUpdateAttemptRecord(hostHomeFor(ENV));
      expect(attemptAfter.kind).toBe("valid");
      if (attemptAfter.kind !== "valid") {
        throw new Error("replacement waiting attempt was not written to disk");
      }
      expect(attemptAfter.value).toMatchObject({
        targetVersion: "6.6.9",
        trigger: "automatic",
        phase: "waiting-for-work",
        continuation: "resume-apply",
        claim: { stageFingerprint: stageAfter?.stageId },
      });
      expect(attemptAfter.value.attemptId).not.toBe(
        attemptBefore.value.attemptId,
      );
      expect(attemptAfter.value.claim?.stageFingerprint).not.toBe(
        attemptBefore.value.claim?.stageFingerprint,
      );
      expect(readFileSync(installed.executablePath)).toEqual(installedBytes);
    });

    async function assertInterruptedPromotion(
      boundary: string,
      canonicalVersion: string | null,
      attemptVersion: string,
    ): Promise<void> {
      const { installed } = await setupParkedStage("6.5.7", {});

      const stagePath = stagedDirFor(ENV);
      const home = hostHomeFor(ENV);
      const oldOne = join(home, "staged.old-fixture-a");
      const oldTwo = join(home, "staged.old-fixture-b");
      cpSync(stagePath, oldOne, { recursive: true });
      cpSync(stagePath, oldTwo, { recursive: true });
      if (boundary === "all old-aside invalidations are synced") {
        disk.failSyncAfterRenameFrom = oldOne;
      } else if (boundary === "the current stage is moved aside") {
        disk.failSyncAfterRenameFrom = stagePath;
      } else if (boundary === "before the replacement park record rename") {
        disk.failRenameTo = updateAttemptRecordPath(home);
      } else if (boundary === "the replacement park is published") {
        disk.failSyncAfterRenameTo = updateAttemptRecordPath(home);
      } else {
        disk.failSyncAfterRenameTo = stagePath;
      }

      const promotion = downloadAutomatic("6.6.9", versions, {});
      if (
        boundary === "before the replacement park record rename" ||
        boundary === "the replacement park is published"
      ) {
        await expect(promotion).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
          message: expect.stringContaining(
            "host update attempt state cannot be verified",
          ),
        });
      } else {
        await expect(promotion).rejects.toThrow(
          /simulated directory sync failure/,
        );
      }

      const canonical = await readHostStagedRecord(ENV);
      expect(canonical?.version ?? null).toBe(canonicalVersion);
      const attempt = await readUpdateAttemptRecord(home);
      expect(attempt.kind).toBe("valid");
      if (attempt.kind !== "valid") throw new Error("attempt record vanished");
      expect(attempt.value).toMatchObject({
        targetVersion: attemptVersion,
        phase: "waiting-for-work",
        continuation: "resume-apply",
      });
      const names = readdirSync(home);
      expect(names.filter((name) => name.startsWith("staged.old-"))).toEqual(
        [],
      );
      expect(
        names.filter((name) => name.startsWith("staged.dead-")).length,
      ).toBeGreaterThanOrEqual(2);
      if (canonicalVersion === "6.6.9") {
        expect(attempt.value.claim?.stageFingerprint).toBe(canonical?.stageId);
      }
      expect(readFileSync(installed.executablePath, "utf8")).toBe("binary");
    }

    for (const fixture of [
      {
        boundary: "all old-aside invalidations are synced",
        canonicalVersion: "6.5.8",
        attemptVersion: "6.5.8",
      },
      {
        boundary: "the current stage is moved aside",
        canonicalVersion: null,
        attemptVersion: "6.5.8",
      },
      {
        boundary: "the replacement park is published",
        canonicalVersion: null,
        attemptVersion: "6.6.9",
      },
      {
        boundary: "the candidate becomes canonical",
        canonicalVersion: "6.6.9",
        attemptVersion: "6.6.9",
      },
    ] as const) {
      it.skipIf(process.platform === "win32")(
        `does not roll back when replacement is interrupted at ${fixture.boundary}`,
        async () =>
          assertInterruptedPromotion(
            fixture.boundary,
            fixture.canonicalVersion,
            fixture.attemptVersion,
          ),
      );
    }

    it("keeps the old park when the replacement park record rename fails", async () => {
      await assertInterruptedPromotion(
        "before the replacement park record rename",
        null,
        "6.5.8",
      );
    });

    it("lets one background replacement win and cleans only the losing download's temp", async () => {
      const { stage: startingStage } = await setupParkedStage("6.5.7", {});

      const firstGate = makeGate();
      const secondGate = makeGate();
      const firstStarted = makeGate();
      const secondStarted = makeGate();
      const first = downloadAutomatic("6.6.9", versions, {
        downloadGate: firstGate.promise,
        onDownloadStart: () => firstStarted.release(),
      });
      const second = downloadAutomatic("6.6.9", versions, {
        downloadGate: secondGate.promise,
        onDownloadStart: () => secondStarted.release(),
      });
      const waitForStart = (
        started: Gate,
        download: Promise<unknown>,
      ): Promise<void> =>
        Promise.race([
          started.promise,
          download.then(() => {
            throw new Error("replacement completed before its transfer gate");
          }),
        ]);
      try {
        await Promise.all([
          waitForStart(firstStarted, first),
          waitForStart(secondStarted, second),
        ]);
        firstGate.release();
        const winner = await first;
        expect(winner).toMatchObject({
          outcome: "promoted",
          stagedVersion: "6.6.9",
        });
        const winningStage = await readHostStagedRecord(ENV);
        if (winningStage === null)
          throw new Error("winning stage was not written");
        secondGate.release();
        await expect(second).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
        });
        expect((await readHostStagedRecord(ENV))?.stageId).toBe(
          winningStage.stageId,
        );
        const attempt = await readUpdateAttemptRecord(hostHomeFor(ENV));
        expect(attempt.kind).toBe("valid");
        if (attempt.kind === "valid") {
          expect(attempt.value.targetVersion).toBe("6.6.9");
          expect(attempt.value.claim?.stageFingerprint).toBe(
            winningStage.stageId,
          );
        }
      } finally {
        firstGate.release();
        secondGate.release();
        await Promise.all([
          first.catch(() => undefined),
          second.catch(() => undefined),
        ]);
      }
      expect(readdirSync(stagingRootFor(ENV))).toEqual([]);
    });

    it.each(["force", "continue", "defer"] as const)(
      "%s can claim the same park during transfer and makes the replacement yield",
      async (action) => {
        const { stage: startingStage, park } = await setupParkedStage(
          "6.5.7",
          {},
        );
        const gate = makeGate();
        const started = makeGate();
        const replacement = downloadAutomatic("6.6.9", versions, {
          downloadGate: gate.promise,
          onDownloadStart: () => started.release(),
        });
        try {
          await Promise.race([
            started.promise,
            replacement.then(() => {
              throw new Error("replacement completed before its transfer gate");
            }),
          ]);
          const lock = await acquireUpdateAttemptLock({
            hostHomeDir: hostHomeFor(ENV),
            reason: `claim-${action}-during-download`,
            waitMs: 0,
            pollIntervalMs: 10,
          });
          if (lock.kind !== "acquired")
            throw new Error("park claim lock was held");
          try {
            const expected = {
              attemptId: park.attemptId,
              generation: park.generation,
              sequence: park.sequence,
            };
            if (action === "defer") {
              const deferred = await commitExecutorOnlyAttemptMutation({
                handle: lock.handle,
                intent: {
                  kind: "retire-park",
                  expected,
                  continuation: "resume-apply",
                  installGeneration: park.claim?.installGeneration ?? "",
                  nowIso: new Date().toISOString(),
                },
              });
              expect(deferred.kind).toBe("committed");
            } else {
              const claimed = await commitAttemptMutation({
                handle: lock.handle,
                intent: {
                  kind: "resume",
                  request: {
                    targetVersion: park.targetVersion,
                    trigger: "automatic",
                    action,
                    expected,
                    newAttemptId: `claimed-${action}`,
                    initialPhase: "preparing",
                    initialContinuation: null,
                    claim: park.claim ?? null,
                    nowIso: "2026-01-01T00:02:00.000Z",
                  },
                },
              });
              expect(claimed.kind).toBe("committed");
            }
          } finally {
            await lock.handle.release();
          }
          gate.release();
          await expect(replacement).rejects.toMatchObject({
            code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
          });
        } finally {
          gate.release();
          await replacement.catch(() => undefined);
        }
        expect((await readHostStagedRecord(ENV))?.stageId).toBe(
          startingStage.stageId,
        );
        const after = await readUpdateAttemptRecord(hostHomeFor(ENV));
        expect(after.kind).toBe("valid");
        if (after.kind === "valid") {
          expect(after.value.attemptId).toBe(park.attemptId);
          if (action === "defer") {
            expect(after.value.phase).toBe("superseded");
            expect(after.value.execution).toBe("terminal");
          } else {
            expect(after.value.generation).toBeGreaterThan(park.generation);
            expect(after.value.phase).toBe("preparing");
          }
        }
        expect(readdirSync(stagingRootFor(ENV))).toEqual([]);
      },
    );

    it.each(["manual", "support-floor", "active", "activation"] as const)(
      "keeps an automatic replacement away from a %s attempt and succeeds after it clears",
      async (guardKind) => {
        const { installed } = await setupParkedStage("6.5.7", {});
        await downloadAutomatic("6.6.9", versions, {});
        const replacedStage = await readHostStagedRecord(ENV);
        if (replacedStage === null)
          throw new Error("replacement stage was not written");

        rmSync(updateAttemptRecordPath(hostHomeFor(ENV)), { force: true });
        if (guardKind === "manual" || guardKind === "support-floor") {
          await seedParkedAttempt({
            installed,
            stage: replacedStage,
            trigger: guardKind,
          });
        } else {
          if (guardKind === "active") {
            recoveryEvidenceMock.observe.mockResolvedValue({
              evidence: {
                installed: { kind: "verified", version: installed.version },
                staged: { kind: "absent" },
                running: {
                  kind: "verified",
                  version: installed.version,
                  owner: "host-home-bound",
                },
              },
              fingerprint: `installed-${installed.version}-running-${installed.version}`,
              runningDiagnosis: "classified",
              runningRefusal: null,
              identityCompared: true,
              installIdentity: null,
              stageFingerprint: null,
            } satisfies AttemptRecoveryEvidenceObservation);
          }
          writeAttemptRecord({
            attemptId: `parked-${guardKind}`,
            targetVersion: replacedStage.version,
            trigger: "automatic",
            phase: guardKind === "active" ? "applying" : "waiting-to-activate",
            execution: guardKind === "active" ? "active" : "parked",
            continuation: guardKind === "active" ? null : "activate",
          });
        }
        const attemptBefore = await readUpdateAttemptRecord(hostHomeFor(ENV));
        const stageBefore = await readHostStagedRecord(ENV);
        let transferStarted = false;
        await expect(
          downloadAutomatic("6.7.0", versions, {
            onDownloadStart: () => {
              transferStarted = true;
            },
          }),
        ).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
        });
        expect(transferStarted).toBe(false);
        expect(await readHostStagedRecord(ENV)).toEqual(stageBefore);
        expect(await readUpdateAttemptRecord(hostHomeFor(ENV))).toEqual(
          attemptBefore,
        );

        rmSync(updateAttemptRecordPath(hostHomeFor(ENV)), { force: true });
        await expect(
          downloadAutomatic("6.7.0", versions, {}),
        ).resolves.toMatchObject({
          outcome: "promoted",
          stagedVersion: "6.7.0",
        });
      },
    );

    it("requires the replacement to be newer than both the installed version and the parked target", async () => {
      const { stage, park } = await setupParkedStage("6.5.6", {});
      await expect(
        downloadAutomatic("6.5.7", versions, {}),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      await expect(
        downloadAutomatic("6.5.8", versions, {}),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(await readHostStagedRecord(ENV)).toEqual(stage);
      expect(await readUpdateAttemptRecord(hostHomeFor(ENV))).toMatchObject({
        kind: "valid",
        value: { attemptId: park.attemptId, targetVersion: "6.5.8" },
      });
      await expect(
        downloadAutomatic("6.6.9", versions, {}),
      ).resolves.toMatchObject({
        outcome: "promoted",
        stagedVersion: "6.6.9",
      });
    });

    it("a held install refuses replacement and can proceed after the hold is released", async () => {
      const { installed, stage, park } = await setupParkedStage("6.5.7", {
        installId: "held-instance",
      });
      heldVersionMock.value = {
        version: installed.version,
        installId: "held-instance",
      };

      await expect(
        downloadAutomatic("6.6.9", versions, {}),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(await readHostStagedRecord(ENV)).toEqual(stage);
      expect(await readUpdateAttemptRecord(hostHomeFor(ENV))).toMatchObject({
        kind: "valid",
        value: { attemptId: park.attemptId, targetVersion: stage.version },
      });

      heldVersionMock.value = null;
      await expect(
        downloadAutomatic("6.6.9", versions, {}),
      ).resolves.toMatchObject({
        outcome: "promoted",
        stagedVersion: "6.6.9",
      });
    });

    it.each([1, 2] as const)(
      "a store-format floor refusal on check %i leaves the park intact",
      async (failOnCall) => {
        const { stage, park } = await setupParkedStage("6.5.7", {});
        const failure = cliError({
          code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
          message: "candidate cannot read the stored format",
          details: { targetVersion: "6.6.9" },
          exitCode: 1,
        });
        stageFloorMock.failure = failure;
        stageFloorMock.failOnCall = failOnCall;
        stageFloorMock.calls = 0;

        await expect(downloadAutomatic("6.6.9", versions, {})).rejects.toBe(
          failure,
        );
        expect(stageFloorMock.calls).toBe(failOnCall);
        expect(await readHostStagedRecord(ENV)).toEqual(stage);
        expect(await readUpdateAttemptRecord(hostHomeFor(ENV))).toMatchObject({
          kind: "valid",
          value: { attemptId: park.attemptId, targetVersion: stage.version },
        });

        stageFloorMock.failure = null;
        stageFloorMock.calls = 0;
        await expect(
          downloadAutomatic("6.6.9", versions, {}),
        ).resolves.toMatchObject({
          outcome: "promoted",
          stagedVersion: "6.6.9",
        });
      },
    );

    it("the app replaces with its exact pin while a terminal request keeps ordinary admission", async () => {
      await setupParkedStage("6.5.7", {});
      updateOriginMock.byDesktop = true;

      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: "6.6.9",
          automatic: false,
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "6.7.0",
            versions,
            downloadGate: null,
            onDownloadStart: null,
          }),
          onWillDownload: null,
          beforeExtract: async () => {},
          ownAttempt: null,
        }),
      ).resolves.toMatchObject({ outcome: "promoted", stagedVersion: "6.6.9" });
      expect((await readHostStagedRecord(ENV))?.version).toBe("6.6.9");
      const appPark = await readUpdateAttemptRecord(hostHomeFor(ENV));
      expect(appPark).toMatchObject({
        kind: "valid",
        value: { trigger: "automatic", targetVersion: "6.6.9" },
      });

      updateOriginMock.byDesktop = false;
      let terminalTransferStarted = false;
      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: "6.7.0",
          automatic: false,
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "6.7.0",
            versions,
            downloadGate: null,
            onDownloadStart: () => {
              terminalTransferStarted = true;
            },
          }),
          onWillDownload: null,
          beforeExtract: async () => {},
          ownAttempt: null,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(terminalTransferStarted).toBe(false);
      expect((await readHostStagedRecord(ENV))?.version).toBe("6.6.9");
    });

    it("a parked waiting-to-activate attempt appearing during a background/latest download's transfer window yields at promote and preserves the parked attempt's staged bytes", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.2.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      // Stage 1.2.0 first - stands in for the parked attempt's already-
      // placed bytes, exactly as `waiting-to-activate` means "bytes are
      // already placed; only activation may proceed".
      await downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.2.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      const stagedBefore = await readHostStagedRecord(ENV);
      expect(stagedBefore?.version).toBe("1.2.0");
      const executablePath = join(stagedDirFor(ENV), executableBasename());
      const executableBefore = readFileSync(executablePath);

      const gate = makeGate();
      const started = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: gate.promise,
        onDownloadStart: () => started.release(),
      });
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: true,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      await started.promise;
      // This models an attempt appearing on the ordinary locked route. The
      // automatic waiting-for-work replacement path uses a real claim and
      // never relies on this state injection.
      writeAttemptRecord({
        attemptId: "parked-attempt-1",
        targetVersion: "1.2.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });
      gate.release();

      const result = await downloadPromise.then(
        (outcome) => ({ kind: "outcome" as const, outcome }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );

      // The load-bearing negative: the parked attempt's staged record AND
      // its staged bytes are byte-for-byte untouched by the yielded
      // download - not merely "some record still exists at some version".
      const stagedAfter = await readHostStagedRecord(ENV);
      expect(stagedAfter).toEqual(stagedBefore);
      expect(readFileSync(executablePath)).toEqual(executableBefore);
      expect(result).toMatchObject({
        kind: "error",
        error: {
          code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
          details: expect.objectContaining({
            disposition: "yield",
            attemptId: "parked-attempt-1",
            phase: "waiting-to-activate",
            targetVersion: "1.2.0",
            candidateVersion: "1.5.0",
          }),
        },
      });
    });

    it("fails closed on corrupt attempt bytes appearing during transfer and preserves the existing stage", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.2.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      await downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.2.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      const stagedBefore = await readHostStagedRecord(ENV);
      const executablePath = join(stagedDirFor(ENV), executableBasename());
      const executableBefore = readFileSync(executablePath);

      const gate = makeGate();
      const started = makeGate();
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: true,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: gate.promise,
          onDownloadStart: () => started.release(),
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      await started.promise;
      writeFileSync(
        updateAttemptRecordPath(hostHomeFor(ENV)),
        "{not-valid-json\n",
      );
      gate.release();

      const result = await downloadPromise.then(
        (outcome) => ({ kind: "outcome" as const, outcome }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );
      const stagedAfter = await readHostStagedRecord(ENV);
      expect(stagedAfter).toEqual(stagedBefore);
      expect(readFileSync(executablePath)).toEqual(executableBefore);
      expect(result).toMatchObject({
        kind: "error",
        error: {
          code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
          details: expect.objectContaining({
            reason: "host-download-promote",
            recordKind: "corrupt",
          }),
        },
      });
    });

    it("ablation: a TERMINAL attempt present at the same promote-time race does not block the background/latest promotion", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.2.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      await downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.2.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });

      const gate = makeGate();
      const started = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: gate.promise,
        onDownloadStart: () => started.release(),
      });
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: true,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      await started.promise;
      // Same timing as the positive case above - only `phase`/`execution`
      // differ (a finished, terminal attempt instead of a park). Proves the
      // guard keys on nonterminal execution, not merely "a record exists".
      writeAttemptRecord({
        attemptId: "finished-attempt-1",
        targetVersion: "1.2.0",
        phase: "complete",
        execution: "terminal",
        continuation: null,
        completedAt: "2026-01-01T00:05:00.000Z",
      });
      gate.release();

      const outcome = await downloadPromise;
      expect(outcome).toMatchObject({
        outcome: "promoted",
        stagedVersion: "1.5.0",
      });
      expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");
    }); // The absent-attempt direction of the same ablation (no `update-attempt.json`

    it("an explicit `host download <version>` yields at promote when a parked attempt appears during transfer, preserving the parked attempt's staged bytes", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.2.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      await downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.2.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      const stagedBefore = await readHostStagedRecord(ENV);
      const executablePath = join(stagedDirFor(ENV), executableBasename());
      const executableBefore = readFileSync(executablePath);

      const gate = makeGate();
      const started = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: gate.promise,
        onDownloadStart: () => started.release(),
      });
      // Explicit version request - normally replaces ANY existing stage,
      // even a newer one (see "an explicit version request replaces any
      // existing stage" above). The promote-time guard must still yield in
      // front of that otherwise-unconditional replace-any-stage policy.
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.5.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      await started.promise;
      writeAttemptRecord({
        attemptId: "parked-attempt-2",
        targetVersion: "1.2.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });
      gate.release();

      const result = await downloadPromise.then(
        (outcome) => ({ kind: "outcome" as const, outcome }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );

      const stagedAfter = await readHostStagedRecord(ENV);
      expect(stagedAfter).toEqual(stagedBefore);
      expect(readFileSync(executablePath)).toEqual(executableBefore);
      expect(result).toMatchObject({
        kind: "error",
        error: {
          code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
          details: expect.objectContaining({
            disposition: "yield",
            attemptId: "parked-attempt-2",
            phase: "waiting-to-activate",
            targetVersion: "1.2.0",
            candidateVersion: "1.5.0",
          }),
        },
      });
    });

    it("ablation: a TERMINAL attempt present at the same explicit-download promote-time race does not block the replace-any-stage promotion", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.2.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      await downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.2.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });

      const gate = makeGate();
      const started = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: gate.promise,
        onDownloadStart: () => started.release(),
      });
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.5.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      await started.promise;
      writeAttemptRecord({
        attemptId: "finished-attempt-2",
        targetVersion: "1.2.0",
        phase: "complete",
        execution: "terminal",
        continuation: null,
        completedAt: "2026-01-01T00:05:00.000Z",
      });
      gate.release();

      const outcome = await downloadPromise;
      expect(outcome).toMatchObject({
        outcome: "promoted",
        stagedVersion: "1.5.0",
      });
      expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");
    });
    // at all at promote time) is already load-bearing coverage from the
    // pre-existing "downloads and promotes a fresh, strictly-newer version by
    // default (latest)" and "an explicit version request replaces any
    // existing stage, even a newer one" tests above - every test in this
    // file before this `describe` block runs with no attempt record ever
    // written, so those promotions already prove the absent direction.

    it("promotes over its own nonterminal attempt when ownAttempt names the same attemptId AND the candidate target", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const gate = makeGate();
      const started = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: gate.promise,
        onDownloadStart: () => started.release(),
      });
      const ownAttempt: HostUpdateAttemptIdentity = {
        attemptId: "own-attempt-1",
        generation: 1,
        sequence: 1,
      };
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: true,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt,
      });
      await started.promise;
      // The record this run is itself advancing - same attemptId, same
      // target as the candidate. Generation/sequence are deliberately
      // mismatched from `ownAttempt` above: the guard's identity is the
      // attempt id and target only, per the ticket's own-attempt rule.
      writeAttemptRecord({
        attemptId: "own-attempt-1",
        generation: 9,
        sequence: 9,
        targetVersion: "1.5.0",
        phase: "downloading",
        execution: "active",
        continuation: null,
      });
      gate.release();

      const outcome = await downloadPromise;
      expect(outcome).toMatchObject({
        outcome: "promoted",
        stagedVersion: "1.5.0",
      });
      expect((await readHostStagedRecord(ENV))?.version).toBe("1.5.0");
      // Falsification: drop the target-match half of the exemption (compare
      // only `attemptId`) and this still passes, but the next test - same
      // id, DIFFERENT target - would wrongly promote too.
    });

    it("yields HOST_UPDATE_ATTEMPT_ACTIVE when ownAttempt's attemptId matches but the record's target does not", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.2.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const gate = makeGate();
      const started = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: gate.promise,
        onDownloadStart: () => started.release(),
      });
      const ownAttempt: HostUpdateAttemptIdentity = {
        attemptId: "own-attempt-2",
        generation: 1,
        sequence: 1,
      };
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: true,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt,
      });
      await started.promise;
      // Same attemptId as `ownAttempt`, but pointed at a DIFFERENT target
      // (1.2.0, not the 1.5.0 candidate) - this run has moved on from
      // whatever that record describes, so it is not "this run's own work".
      writeAttemptRecord({
        attemptId: "own-attempt-2",
        targetVersion: "1.2.0",
        phase: "downloading",
        execution: "active",
        continuation: null,
      });
      gate.release();

      const result = await downloadPromise.then(
        (outcome) => ({ kind: "outcome" as const, outcome }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );

      expect(result).toMatchObject({
        kind: "error",
        error: {
          code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
          details: expect.objectContaining({
            disposition: "yield",
            attemptId: "own-attempt-2",
            targetVersion: "1.2.0",
            candidateVersion: "1.5.0",
          }),
        },
      });
      // Falsification: drop the target comparison from the guard (own-id
      // match alone exempts) and this reddens with a "promoted" outcome.
    });

    it("yields HOST_UPDATE_ATTEMPT_ACTIVE for a foreign nonterminal attempt even when ownAttempt is set to a different id", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const gate = makeGate();
      const started = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: gate.promise,
        onDownloadStart: () => started.release(),
      });
      const ownAttempt: HostUpdateAttemptIdentity = {
        attemptId: "own-attempt-3",
        generation: 1,
        sequence: 1,
      };
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: true,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt,
      });
      await started.promise;
      // A DIFFERENT attemptId at the very same target this run is staging -
      // a foreign contender, not this run's own work.
      writeAttemptRecord({
        attemptId: "foreign-attempt-1",
        targetVersion: "1.5.0",
        phase: "downloading",
        execution: "active",
        continuation: null,
      });
      gate.release();

      const result = await downloadPromise.then(
        (outcome) => ({ kind: "outcome" as const, outcome }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );

      expect(result).toMatchObject({
        kind: "error",
        error: {
          code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
          details: expect.objectContaining({
            disposition: "yield",
            attemptId: "foreign-attempt-1",
            targetVersion: "1.5.0",
            candidateVersion: "1.5.0",
          }),
        },
      });
      // Falsification: exempt on target match alone (ignore attemptId) and
      // this reddens with a "promoted" outcome.
    });

    it("ablation: a TERMINAL attempt never yields even when ownAttempt is set and does not match it", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const gate = makeGate();
      const started = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: gate.promise,
        onDownloadStart: () => started.release(),
      });
      const ownAttempt: HostUpdateAttemptIdentity = {
        attemptId: "own-attempt-4",
        generation: 1,
        sequence: 1,
      };
      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: true,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt,
      });
      await started.promise;
      writeAttemptRecord({
        attemptId: "finished-attempt-3",
        targetVersion: "1.5.0",
        phase: "complete",
        execution: "terminal",
        continuation: null,
        completedAt: "2026-01-01T00:05:00.000Z",
      });
      gate.release();

      const outcome = await downloadPromise;
      expect(outcome).toMatchObject({
        outcome: "promoted",
        stagedVersion: "1.5.0",
      });
    });
  });

  describe("beforeExtract barrier (shared with stageHostInstallSource)", () => {
    it("blocks extraction until the hook RESOLVES, after downloadAndVerify has returned", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const order: string[] = [];
      const downloadGate = makeGate();
      const downloadStarted = makeGate();
      // Released by the FIRST `extract` progress event, which
      // `stageVerifiedSource` emits immediately before `extractHostSource`.
      // While the hook is pending this must never fire.
      const extractionStarted = makeGate();
      const hookEntered = makeGate();
      const hookGate = makeGate();
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: downloadGate.promise,
        onDownloadStart: () => {
          order.push("download-start");
          downloadStarted.release();
        },
      });

      const downloadPromise = downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: true,
        onProgress: (info) => {
          // `createExtractHeartbeat` emits its own "extract" ticks per entry
          // on top of that single boundary event, so only the FIRST one
          // marks the edge - dedupe consecutive repeats.
          if (
            info.stage === "extract" &&
            order[order.length - 1] !== "progress-extract"
          ) {
            order.push("progress-extract");
            extractionStarted.release();
          }
        },
        registryClient: client,
        onWillDownload: null,
        beforeExtract: async () => {
          order.push("before-extract");
          // The AFTER-verification edge: `downloadAndVerify` has already
          // RETURNED (sha256 in the transport, minisign in the registry
          // client both happen inside it), so its verified archive is on
          // disk by the time this runs.
          expect(existsSync(lastFakeArchivePath)).toBe(true);
          hookEntered.release();
          await hookGate.promise;
        },
        ownAttempt: null,
      });

      await downloadStarted.promise;
      downloadGate.release();
      await expectReached(hookEntered.promise, "beforeExtract");
      // The BEFORE-extraction edge, and the one an ordering array cannot
      // prove on its own: while this hook is pending, extraction has not
      // begun. An unawaited call would have raced ahead by now.
      await expectStillGated(extractionStarted.promise, "extraction started");
      expect(order).toEqual(["download-start", "before-extract"]);

      hookGate.release();
      const outcome = await downloadPromise;

      expect(outcome).toMatchObject({
        outcome: "promoted",
        stagedVersion: "1.5.0",
      });
      expect(order).toEqual([
        "download-start",
        "before-extract",
        "progress-extract",
      ]);
      // Falsification: change `await opts.beforeExtract()` in
      // `stageVerifiedSource` to `void opts.beforeExtract()` and extraction
      // runs while this hook is still pending - `expectStillGated` above
      // sees "fired" and the interim `order` assertion also reddens.
    });

    it("propagates a rejecting hook, extracts nothing, and leaves no owned temp behind", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      let extractProgressSeen = false;
      const client = fakeRegistryClient({
        latest: "1.5.0",
        versions,
        downloadGate: null,
        onDownloadStart: null,
      });

      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: null,
          automatic: true,
          onProgress: (info) => {
            if (info.stage === "extract") extractProgressSeen = true;
          },
          registryClient: client,
          onWillDownload: null,
          beforeExtract: async () => {
            throw new Error("the writer refused the preparing phase");
          },
          ownAttempt: null,
        }),
      ).rejects.toThrow("the writer refused the preparing phase");

      // Nothing was extracted and nothing was promoted: the barrier is
      // upstream of both.
      expect(extractProgressSeen).toBe(false);
      expect(await readHostStagedRecord(ENV)).toBeNull();
      // The `finally` cleanup owns the owner-tokened temp on every throw
      // path, this new one included - a hook that refuses must not leak a
      // staging tree.
      expect(readdirSync(stagingRootFor(ENV))).toEqual([]);
      // Falsification: swallow the hook's rejection in `stageVerifiedSource`
      // (call it inside a `try {} catch {}`) and this resolves `promoted`
      // with `extractProgressSeen` true.
    });
  });

  describe("resolveUpdatePlan", () => {
    it("reports not-installed with no install record at all", async () => {
      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: unreachableRegistryClient(),
      });
      expect(plan).toEqual({ kind: "not-installed" });
    });

    it("activate: never touches the registry and returns the identity facts", async () => {
      const installed = await writeInstall("1.2.0", {});
      const before = snapshotTree(hostHomeFor(ENV));

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: { intent: "activate" },
        onProgress: noopProgress,
        registryClient: unreachableRegistryClient(),
      });

      expect(plan).toEqual({
        kind: "activate",
        identity: {
          installedVersion: "1.2.0",
          installGeneration: encodeInstallGeneration({
            installId: installed.installId,
            installedAt: installed.installedAt,
            archiveSha256: installed.archiveSha256,
            version: installed.version,
          }),
          installedRuntimeVersion: installed.runtimeVersion,
          stagedVersion: null,
          stageFingerprint: null,
        },
      });
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);
      // Falsification: have `resolveUpdatePlan` call `planRegistryClient`
      // unconditionally (even on `activate`) and this throws instead of
      // resolving.
    });

    it("continue with needsTransfer: false: never touches the registry", async () => {
      await writeInstall("1.2.0", {});
      const before = snapshotTree(hostHomeFor(ENV));

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "continue",
          targetVersion: "1.5.0",
          needsTransfer: false,
        },
        onProgress: noopProgress,
        registryClient: unreachableRegistryClient(),
      });

      expect(plan).toMatchObject({
        kind: "resume",
        targetVersion: "1.5.0",
        entry: null,
        asset: null,
      });
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);
    });

    it("continue with needsTransfer: true resolves the manifest/asset for the resumed target", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "continue",
          targetVersion: "1.5.0",
          needsTransfer: true,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
      });

      expect(plan).toMatchObject({ kind: "resume", targetVersion: "1.5.0" });
      if (plan.kind === "resume") {
        expect(plan.entry?.version).toBe("1.5.0");
        expect(plan.asset).not.toBeNull();
      }
    });

    it("install: an EXPLICIT request BELOW the installed record is REFUSED, not a no-op - the request delivered nothing (#1752 round 14)", async () => {
      // The rule this replaces read "installed is at or above the target ->
      // no-op", which answered `host update --version 1.0.0` with exit 0 over
      // a host at 1.5.0, having delivered nothing the caller asked for. It is
      // the same "a request for X is never answered `already at Y`" the apply
      // binding and the under-lock activation check enforce, applied at the
      // first place the executor can see it. Falsification: drop the
      // `explicitOtherArtifact` guard and this resolves `no-op` again.
      await writeInstall("1.5.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const before = snapshotTree(hostHomeFor(ENV));

      await expect(
        resolveUpdatePlan({
          environment: ENV,
          request: {
            intent: "install",
            versionRequest: "1.0.0",
            allowDowngrade: false,
          },
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "1.5.0",
            versions,
            downloadGate: null,
            onDownloadStart: null,
          }),
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
        details: { installedVersion: "1.5.0", targetVersion: "1.0.0" },
      });
      // Refused before anything is fetched, staged or written.
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);
    });

    it("install: an installed PRERELEASE above the registry's stable latest is a no-op, never a silent downgrade", async () => {
      // The host-side sibling of the `cli upgrade` downgrade floor: a feed
      // that publishes stable builds only is NOT an upper bound, so a box on
      // 1.5.2-rc.1 sits above a `latest` of 1.5.1 and must not be staged
      // backwards onto it. The cases above reach the same no-op from EQUAL
      // versions; this one reaches it from strictly-above, which is the
      // shape a release-candidate machine is actually in and the one an
      // `installedVsTarget` reading narrowed to `equal` would stage.
      await writeInstall("1.5.2-rc.1", {});
      const before = snapshotTree(hostHomeFor(ENV));

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.1",
          versions: [
            { version: "1.5.0", yanked: false },
            { version: "1.5.1", yanked: false },
          ],
          downloadGate: null,
          onDownloadStart: null,
        }),
      });

      expect(plan).toMatchObject({ kind: "no-op", targetVersion: "1.5.1" });
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);
    });

    it("install: an IMPLICIT latest at or above the installed record IS the no-op - the binding is the explicit request's alone", async () => {
      await writeInstall("1.5.0", {});
      const before = snapshotTree(hostHomeFor(ENV));

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions: [{ version: "1.5.0", yanked: false }],
          downloadGate: null,
          onDownloadStart: null,
        }),
      });

      expect(plan).toMatchObject({ kind: "no-op", targetVersion: "1.5.0" });
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);
    });

    it("install: an EXPLICIT request for the installed record's OWN STRING is the no-op (control)", async () => {
      // The separator between this and the refusal above is string equality,
      // not the comparator: it is what makes the two `2.0.0+…` cases below
      // land on opposite sides.
      await writeInstall("1.5.0", {});

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: "1.5.0",
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions: [{ version: "1.5.0", yanked: false }],
          downloadGate: null,
          onDownloadStart: null,
        }),
      });

      expect(plan).toMatchObject({ kind: "no-op", targetVersion: "1.5.0" });
    });

    it("install: ANOTHER BUILD of the installed release (2.0.0+foo over 2.0.0+bar) is refused without consent and takes the OWNED installer with it", async () => {
      // The comparator orders these two EQUAL - it ignores build metadata -
      // so the old at-or-above reading called it up to date and the requested
      // artifact was never delivered. Identity is the STRING. With consent
      // the owned installer takes it, because the shared monotonic stage
      // would refuse to promote a candidate that is not strictly newer.
      // Falsification: compare with `compareHostVersions` instead of `===`
      // and both halves collapse into `no-op`.
      await writeInstall("2.0.0+bar", {});
      const registry = {
        latest: "2.0.0+foo",
        versions: [{ version: "2.0.0+foo", yanked: false }],
        downloadGate: null,
        onDownloadStart: null,
      };

      await expect(
        resolveUpdatePlan({
          environment: ENV,
          request: {
            intent: "install",
            versionRequest: "2.0.0+foo",
            allowDowngrade: false,
          },
          onProgress: noopProgress,
          registryClient: fakeRegistryClient(registry),
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
      });

      const consented = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: "2.0.0+foo",
          allowDowngrade: true,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient(registry),
      });
      expect(consented).toMatchObject({
        kind: "downgrade",
        targetVersion: "2.0.0+foo",
      });
    });

    it("install: --allow-downgrade on the record's OWN STRING stays the no-op - the installer never runs (control)", async () => {
      await writeInstall("2.0.0+bar", {});

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: "2.0.0+bar",
          allowDowngrade: true,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "2.0.0+bar",
          versions: [{ version: "2.0.0+bar", yanked: false }],
          downloadGate: null,
          onDownloadStart: null,
        }),
      });

      expect(plan).toMatchObject({ kind: "no-op", targetVersion: "2.0.0+bar" });
    });

    it("install: already-staged when the target is already staged and promotable", async () => {
      const installed = await writeInstall("1.0.0", {});
      const stagedDir = stagedDirFor(ENV);
      mkdirSync(stagedDir, { recursive: true });
      const stagedRecord: HostStagedRecord = {
        schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
        stageId: "test-stage-id",
        version: "1.5.0",
        runtimeVersion: null,
        archiveSha256: "b".repeat(64),
        sizeBytes: 1,
        source: { kind: "registry", value: "1.5.0" },
        signatureKeyId: "test-key",
        signatureVerifiedAt: new Date().toISOString(),
        executablePath: executableBasename(),
        platform: currentInstallPlatform(),
        arch: currentInstallArch(),
        executableSha256: null,
      };
      await writeHostStagedRecordAt(stagedDir, stagedRecord);
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const before = snapshotTree(hostHomeFor(ENV));

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: "1.5.0",
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
      });

      expect(plan).toEqual({
        kind: "already-staged",
        targetVersion: "1.5.0",
        identity: {
          installedVersion: "1.0.0",
          installGeneration: encodeInstallGeneration({
            installId: installed.installId,
            installedAt: installed.installedAt,
            archiveSha256: installed.archiveSha256,
            version: installed.version,
          }),
          installedRuntimeVersion: installed.runtimeVersion,
          stagedVersion: "1.5.0",
          stageFingerprint: "test-stage-id",
        },
      });
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);
    });

    it("install: upgrade when the target is newer and nothing is staged for it", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      const before = snapshotTree(hostHomeFor(ENV));

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
      });

      expect(plan).toMatchObject({ kind: "upgrade", targetVersion: "1.5.0" });
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);
    });

    it("install: downgrade requires BOTH allowDowngrade and an explicit versionRequest below installed", async () => {
      await writeInstall("2.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "2.0.0", yanked: false },
      ];
      const before = snapshotTree(hostHomeFor(ENV));

      const downgradePlan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: "1.0.0",
          allowDowngrade: true,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "2.0.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
      });
      expect(downgradePlan).toMatchObject({
        kind: "downgrade",
        targetVersion: "1.0.0",
      });
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);

      // `allowDowngrade` alone, resolving `latest` (which stays at or below
      // installed) is still up to date - the flag is not itself a downgrade
      // request without an EXPLICIT below-installed version.
      const noOpPlan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: true,
        },
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.0.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
      });
      expect(noOpPlan).toMatchObject({ kind: "no-op", targetVersion: "1.0.0" });
      // Falsification: drop the `request.versionRequest !== null` clause
      // from the downgrade branch and `noOpPlan` reddens to `kind:
      // "downgrade"`.
    });
  });

  describe("resolveUpdatePlan while the data folder is moved", () => {
    const VERSIONS = [
      { version: "1.0.0", yanked: false },
      { version: "1.5.0", yanked: false },
      { version: "2.0.0", yanked: false },
    ];
    function registry(latest: string): RegistryClient {
      return fakeRegistryClient({
        latest,
        versions: VERSIONS,
        downloadGate: null,
        onDownloadStart: null,
      });
    }
    function listStagingRoot(): string[] {
      return existsSync(stagingRootFor(ENV))
        ? readdirSync(stagingRootFor(ENV))
        : [];
    }

    afterEach(() => {
      dataRootMock.movedRoot = null;
      config.supportedHostVersion = null;
    });

    it("refuses --allow-downgrade to an explicit older target and stages nothing", async () => {
      await writeInstall("2.0.0", {});
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");
      const before = snapshotTree(hostHomeFor(ENV));

      await expect(
        resolveUpdatePlan({
          environment: ENV,
          request: {
            intent: "install",
            versionRequest: "1.0.0",
            allowDowngrade: true,
          },
          onProgress: noopProgress,
          registryClient: registry("2.0.0"),
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
      });

      expect(await readHostStagedRecord(ENV)).toBeNull();
      expect(listStagingRoot()).toEqual([]);
      expect(snapshotTree(hostHomeFor(ENV))).toEqual(before);
    });

    it("refuses a registry target over a local-* install", async () => {
      await writeInstall("local-host-20261017", {});
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      await expect(
        resolveUpdatePlan({
          environment: ENV,
          request: {
            intent: "install",
            versionRequest: null,
            allowDowngrade: false,
          },
          onProgress: noopProgress,
          registryClient: registry("1.5.0"),
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
      });
      expect(await readHostStagedRecord(ENV)).toBeNull();
    });

    it("refuses a registry target over an install recorded as the source-tree sentinel", async () => {
      await writeInstall("0.0.0-dev", {});
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      await expect(
        resolveUpdatePlan({
          environment: ENV,
          request: {
            intent: "install",
            versionRequest: null,
            allowDowngrade: false,
          },
          onProgress: noopProgress,
          registryClient: registry("1.5.0"),
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
      });
    });

    it("plans an upgrade over a side-loaded install its runtime version orders", async () => {
      await writeInstall("local-host-20261017", {
        runtimeVersion: "1.0.0",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
      });
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: registry("1.5.0"),
      });

      expect(plan).toMatchObject({ targetVersion: "1.5.0" });
    });

    it("plans an explicit downgrade to the runtime version of a local install recorded under a newer one", async () => {
      await writeInstall("2.0.0", {
        runtimeVersion: "1.0.0",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
      });
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: "1.0.0",
          allowDowngrade: true,
        },
        onProgress: noopProgress,
        registryClient: registry("2.0.0"),
      });

      expect(plan).toMatchObject({ kind: "downgrade", targetVersion: "1.0.0" });
    });

    it("still plans an upgrade to a comparable newer target", async () => {
      await writeInstall("1.0.0", {});
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: registry("1.5.0"),
      });

      expect(plan).toMatchObject({ kind: "upgrade", targetVersion: "1.5.0" });
    });

    it("refuses an upgrade that is above the install but below the stamped supported host", async () => {
      await writeInstall("1.0.0", {});
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");
      config.supportedHostVersion = "3.0.0";

      await expect(
        resolveUpdatePlan({
          environment: ENV,
          request: {
            intent: "install",
            versionRequest: "2.0.0",
            allowDowngrade: false,
          },
          onProgress: noopProgress,
          registryClient: registry("2.0.0"),
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
        // The host's dispatch contract reads this phrase to latch a park.
        message: expect.stringMatching(
          /Traycer's data folder was moved to .*needs host 3\.0\.0/,
        ),
      });
      expect(await readHostStagedRecord(ENV)).toBeNull();
    });

    it("control: the same upgrade is planned when the supported host is the target", async () => {
      await writeInstall("1.0.0", {});
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");
      config.supportedHostVersion = "2.0.0";

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: "2.0.0",
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: registry("2.0.0"),
      });

      expect(plan).toMatchObject({ kind: "upgrade", targetVersion: "2.0.0" });
    });

    it("control: a default data folder still plans the explicit downgrade", async () => {
      await writeInstall("2.0.0", {});

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: "1.0.0",
          allowDowngrade: true,
        },
        onProgress: noopProgress,
        registryClient: registry("2.0.0"),
      });

      expect(plan).toMatchObject({ kind: "downgrade", targetVersion: "1.0.0" });
    });

    it("control: a moved folder with nothing installed is still not-installed", async () => {
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: noopProgress,
        registryClient: unreachableRegistryClient(),
      });

      expect(plan).toEqual({ kind: "not-installed" });
    });

    it("continue: refuses a park whose target is below the install, before any registry call", async () => {
      await writeInstall("2.0.0", {});
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      await expect(
        resolveUpdatePlan({
          environment: ENV,
          request: {
            intent: "continue",
            targetVersion: "1.0.0",
            needsTransfer: false,
          },
          onProgress: noopProgress,
          registryClient: unreachableRegistryClient(),
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
        // The host's dispatch contract reads this phrase to latch the park.
        message: expect.stringContaining("Traycer's data folder was moved to"),
      });
    });

    it("continue: resumes a park at a side-loaded install's runtime version", async () => {
      await writeInstall("local-host-20261017", {
        runtimeVersion: "1.2.0",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
      });
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "continue",
          targetVersion: "1.2.0",
          needsTransfer: false,
        },
        onProgress: noopProgress,
        registryClient: unreachableRegistryClient(),
      });

      expect(plan).toMatchObject({ kind: "resume", targetVersion: "1.2.0" });
    });

    it("continue: a park already at the installed version resumes unchanged", async () => {
      await writeInstall("1.2.0", {});
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "continue",
          targetVersion: "1.2.0",
          needsTransfer: false,
        },
        onProgress: noopProgress,
        registryClient: unreachableRegistryClient(),
      });

      expect(plan).toMatchObject({ kind: "resume", targetVersion: "1.2.0" });
    });
  });

  // `onWillDownload` (Host Update Layer Redesign - busy park + early
  // marker): awaited exactly once, after the phase-1 short-circuit decision
  // and before the first network call of the transfer itself.
  describe("onWillDownload hook", () => {
    it("calls onWillDownload exactly once with the target version, before resolveAsset and before downloadAndVerify", async () => {
      await writeInstall("1.0.0", {});
      const order: string[] = [];
      const baseClient = fakeRegistryClient({
        latest: "1.5.0",
        versions: [
          { version: "1.0.0", yanked: false },
          { version: "1.5.0", yanked: false },
        ],
        downloadGate: null,
        onDownloadStart: () => {
          order.push("download-start");
        },
      });
      const client: RegistryClient = {
        ...baseClient,
        async resolveAsset(versionRequest, platformKey) {
          order.push("resolve-asset");
          return baseClient.resolveAsset(versionRequest, platformKey);
        },
      };
      let willDownloadCalls = 0;
      const outcome = await downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: false,
        onProgress: noopProgress,
        registryClient: client,
        onWillDownload: async (targetVersion) => {
          willDownloadCalls += 1;
          expect(targetVersion).toBe("1.5.0");
          order.push("will-download");
        },
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      expect(willDownloadCalls).toBe(1);
      expect(order).toEqual([
        "will-download",
        "resolve-asset",
        "download-start",
      ]);
      expect(outcome).toMatchObject({
        outcome: "promoted",
        stagedVersion: "1.5.0",
      });
    });

    it("never calls onWillDownload on the installed-up-to-date short-circuit", async () => {
      await writeInstall("1.5.0", {});
      let called = false;
      const outcome = await downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions: [{ version: "1.5.0", yanked: false }],
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: async () => {
          called = true;
        },
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      expect(outcome).toMatchObject({
        outcome: "short-circuit",
        reason: "installed-up-to-date",
      });
      // Falsification: move the hook call above the phase-1 short-circuit
      // return and this goes red.
      expect(called).toBe(false);
    });

    it("never calls onWillDownload on the already-staged short-circuit", async () => {
      await writeInstall("1.0.0", {});
      const versions = [
        { version: "1.0.0", yanked: false },
        { version: "1.5.0", yanked: false },
      ];
      await downloadAndStageHost({
        environment: ENV,
        versionRequest: "1.5.0",
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: null,
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      let called = false;
      const outcome = await downloadAndStageHost({
        environment: ENV,
        versionRequest: null,
        automatic: false,
        onProgress: noopProgress,
        registryClient: fakeRegistryClient({
          latest: "1.5.0",
          versions,
          downloadGate: null,
          onDownloadStart: null,
        }),
        onWillDownload: async () => {
          called = true;
        },
        beforeExtract: async () => {},
        ownAttempt: null,
      });
      expect(outcome).toMatchObject({
        outcome: "short-circuit",
        reason: "already-staged",
      });
      // Falsification: move the hook call above the phase-1 short-circuit
      // return and this goes red.
      expect(called).toBe(false);
    });

    it("never calls onWillDownload when the manifest's latest is not valid SemVer", async () => {
      await writeInstall("1.0.0", {});
      let called = false;
      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: null,
          automatic: false,
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "v2.0.0",
            versions: [{ version: "v2.0.0", yanked: false }],
            downloadGate: null,
            onDownloadStart: null,
          }),
          onWillDownload: async () => {
            called = true;
          },
          beforeExtract: async () => {},
          ownAttempt: null,
        }),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE });
      // Falsification: move the manifest-validity check below the hook call
      // and this goes red.
      expect(called).toBe(false);
    });

    it("propagates a rejecting onWillDownload and starts no transfer", async () => {
      await writeInstall("1.0.0", {});
      let downloadStarted = false;
      await expect(
        downloadAndStageHost({
          environment: ENV,
          versionRequest: null,
          automatic: false,
          onProgress: noopProgress,
          registryClient: fakeRegistryClient({
            latest: "1.5.0",
            versions: [
              { version: "1.0.0", yanked: false },
              { version: "1.5.0", yanked: false },
            ],
            downloadGate: null,
            onDownloadStart: () => {
              downloadStarted = true;
            },
          }),
          onWillDownload: async () => {
            throw new Error("hook failed");
          },
          beforeExtract: async () => {},
          ownAttempt: null,
        }),
      ).rejects.toThrow("hook failed");
      // Falsification: swallow the hook's rejection (e.g. wrap the `await
      // opts.onWillDownload(...)` call in a try/catch) and this goes red.
      expect(downloadStarted).toBe(false);
      expect(await readHostStagedRecord(ENV)).toBeNull();
    });
  });

  it("structurally pins capability checks on every deliberate discard and release edge", () => {
    // The public function currently owns its contender internally, so this is
    // a source-contract guard for the exact cleanup boundary. Runtime holder
    // loss is exercised by the contender/lifecycle suites; this assertion
    // prevents a future refactor from moving these checks outside the edges.
    //
    // The promote-time discard edge still checks and THROWS directly (a
    // capability loss there aborts the promote decision itself). The three
    // `finally`-block cleanup edges route through the shared
    // `cleanupAdmitted()` helper instead (fixup ticket, change 11): a
    // capability loss there must skip the destructive op and return `false`
    // rather than throw, so it can never replace the primary promote/discard
    // outcome the caller classifies with a spurious `E_CLI_LOCK_BUSY`.
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../download-stage.ts"),
      "utf8",
    );
    expect(source).toContain('reason: "host-download-discard"');
    expect(source).toContain(
      "const cleanupAdmitted = async (reason: string): Promise<boolean>",
    );
    expect(source).toContain('cleanupAdmitted("host-download-temp-cleanup")');
    expect(source).toContain(
      'cleanupAdmitted("host-download-archive-release")',
    );
    expect(source).toContain("await releaseDownloadSlot(");
    expect(source).toContain("await releaseDownloadSlotOwnership(");
    // The helper never throws: a lost capability returns `false` instead.
    expect(source).toMatch(
      /cleanupAdmitted[\s\S]*?catch\s*{\s*return false;\s*}/,
    );
    expect(
      source.indexOf('cleanupAdmitted("host-download-temp-cleanup")'),
    ).toBeLessThan(source.indexOf("await rm(ownedPath"));
    expect(
      source.lastIndexOf('cleanupAdmitted("host-download-archive-release")'),
    ).toBeLessThan(source.lastIndexOf("await releaseDownloadSlotOwnership("));
  });
});
