import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { PathLike, RmOptions } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataRootResolution } from "@traycer/protocol/config/data-root";
import type { BundledHostDescriptor } from "../bundled-descriptor";
import {
  ensureHost,
  type EnsureHostOptions,
  type HostEnsureResult,
} from "../../host/ensure";
import { noopLogger } from "../../logger";
import type { RuntimeContext } from "../../runner/runtime";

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

// Mirrors stage-reconcile.test.ts's seam: forces `unlink`/`rm`/`rename` to
// fail for one specific path while every other path proxies through to the
// real implementation - the exact operations layered invalidation and the
// commit rename depend on. `forceRenameFailureForDestination` matches on
// the rename's destination (`to`) argument, since the source is a
// dynamically-generated staging dir the test can't hardcode.
const mocks = vi.hoisted(() => ({
  forceUnlinkFailureForPath: null as string | null,
  forceRmFailureForPath: null as string | null,
  forceRenameFailureForDestination: null as string | null,
  // Finding-2 regression (reconcile-before-commit): the reconcile restore
  // rename and atomicSwap's own swap-in rename can share the exact same
  // destination (`install/`), so distinguishing "let the Nth call to this
  // destination succeed, fail a LATER one" needs a call-index gate on top
  // of the plain destination match above. `null` preserves every existing
  // test's behavior (fail on every call to the matched destination).
  forceRenameFailureForDestinationOnCall: null as number | null,
  // Prefix-matched variant of the destination match above, for renames
  // whose destination the test cannot hardcode - atomicSwap's aside rename
  // targets `install.old-<Date.now()>`. Call counting keys on the prefix.
  forceRenameFailureForDestinationPrefix: null as string | null,
  // Error code the simulated failure carries. "EIO" (non-retryable) by
  // default so a matched rename fails on the first attempt instead of
  // spending the swap retry schedule; the swap-lock-recovery tests set
  // "EBUSY" to exercise the retries.
  forceRenameFailureCode: "EIO" as string,
  // Retry-until-success gate: when set, calls 1..N to the matched
  // destination fail and later calls succeed. Mutually exclusive with the
  // exact-call gate above.
  forceRenameFailureUntilCall: null as number | null,
  renameCallCountByDestination: new Map<string, number>(),
  // The `RegistryClient` `stageHostInstallSource`'s registry arm resolves
  // through `createDefaultRegistryClient`. Only the private-source registry
  // pin sets it; every other test in this file stages from a local
  // directory and never reaches the registry at all.
  registryClient: null as RegistryClient | null,
  assertStoreFormatFloorAtCommitMock: vi.fn(),
  assertStoreFormatFloorAfterStopMock: vi.fn(),
  observeSwapQuiescenceMock: vi.fn(),
  observeLocalArchiveInstallQuiescenceMock: vi.fn(),
  serviceManagerMayRespawnMock: vi.fn(),
  verifyBundledHostArchiveMock: vi.fn(),
  // What reached the disk and what moved, in order: a `sync:<path>` once a
  // flush returned, a `rename:<destination>` once a rename did. Null records
  // nothing.
  diskEvents: null as string[] | null,
  // The one path whose flush fails.
  forceSyncFailureForPath: null as string | null,
  // Runs before each rename that is let through, with its destination.
  onRename: null as ((to: string) => void) | null,
  // What the volume says is free; `null` leaves the real answer.
  freeBytes: null as (() => number) | null,
  // Ends the unpacking once every file is there.
  unpackFailure: null as Error | null,
}));

vi.mock("../extract", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../extract")>();
  return {
    ...actual,
    extractHostSource: async (
      opts: Parameters<typeof actual.extractHostSource>[0],
    ) => {
      const archivedSha256 = await actual.extractHostSource(opts);
      if (mocks.unpackFailure !== null) throw mocks.unpackFailure;
      return archivedSha256;
    },
  };
});

// Paths whose bytes the disk refuses to give, as a program holding one does.
const unreadable = vi.hoisted(() => new Set<string>());
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: (path: PathLike) => {
      const stream = actual.createReadStream(path);
      if (unreadable.has(String(path))) {
        stream.destroy(
          Object.assign(new Error("simulated read refusal"), {
            code: "EACCES",
          }),
        );
      }
      return stream;
    },
  };
});

vi.mock("../bundled-descriptor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../bundled-descriptor")>();
  return {
    ...actual,
    verifyBundledHostArchive: async (
      ...callArgs: Parameters<typeof mocks.verifyBundledHostArchiveMock>
    ) => mocks.verifyBundledHostArchiveMock(...callArgs),
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const path = String(args[0]);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        if (path === mocks.forceSyncFailureForPath) {
          throw Object.assign(new Error("simulated sync failure"), {
            code: "EIO",
          });
        }
        await sync();
        mocks.diskEvents?.push(`sync:${path}`);
      };
      return handle;
    },
    statfs: async (path: string) =>
      mocks.freeBytes === null
        ? actual.statfs(path)
        : { bavail: mocks.freeBytes(), bsize: 1 },
    unlink: async (path: PathLike) => {
      if (path === mocks.forceUnlinkFailureForPath) {
        throw Object.assign(new Error("simulated unlink failure"), {
          code: "EPERM",
        });
      }
      return actual.unlink(path);
    },
    rm: async (path: PathLike, options: RmOptions) => {
      if (path === mocks.forceRmFailureForPath) {
        throw Object.assign(new Error("simulated rm failure"), {
          code: "EPERM",
        });
      }
      return actual.rm(path, options);
    },
    rename: async (from: PathLike, to: PathLike) => {
      const toKey = String(to);
      const prefix = mocks.forceRenameFailureForDestinationPrefix;
      const prefixMatched = prefix !== null && toKey.startsWith(prefix);
      if (to === mocks.forceRenameFailureForDestination || prefixMatched) {
        const countKey = prefixMatched && prefix !== null ? prefix : toKey;
        const callNumber =
          (mocks.renameCallCountByDestination.get(countKey) ?? 0) + 1;
        mocks.renameCallCountByDestination.set(countKey, callNumber);
        const gate = mocks.forceRenameFailureForDestinationOnCall;
        const until = mocks.forceRenameFailureUntilCall;
        const shouldFail =
          until !== null
            ? callNumber <= until
            : gate === null || callNumber === gate;
        if (shouldFail) {
          // "EIO" (non-retryable) unless a test overrides the code, so
          // `renameWithRetry` fails on the first attempt instead of
          // spending the retry schedule on EBUSY/EPERM/etc.
          throw Object.assign(new Error("simulated rename failure"), {
            code: mocks.forceRenameFailureCode,
          });
        }
      }
      mocks.onRename?.(toKey);
      await actual.rename(from, to);
      mocks.diskEvents?.push(`rename:${toKey}`);
    },
  };
});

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

// `observeSwapQuiescence`'s post-stop check asks `serviceManagerMayRespawn`
// (the `service/index.ts` facade - `swap-quiescence.ts` never reaches into
// `platforms/` directly), which shells out to `launchctl print` /
// `systemctl --user is-active` for real when it reaches the "no process right
// now" arms. Left unmocked, this suite reads the developer's OWN machine
// state - on a machine with a loaded, crash-throttled Traycer agent, that is
// load-bearing rather than benign: every test driving `commitInstallFromSource`
// past the pre-commit gate gets refused by the operator's real launchd/systemd
// state. Default to "cannot respawn" so the existing fixtures (which assume an
// ordinary quiescent machine) keep clearing as before.
vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    serviceManagerMayRespawn: (
      ...callArgs: Parameters<typeof actual.serviceManagerMayRespawn>
    ) => mocks.serviceManagerMayRespawnMock(...callArgs),
    createServiceController: () => ({
      status: async () => ({ state: "not-installed" }),
    }),
  };
});
// Nothing in this file resets this - set once, module scope, and every
// test that never mentions respawn risk inherits "cannot respawn" silently.
mocks.serviceManagerMayRespawnMock.mockResolvedValue(false);

// Only `createDefaultRegistryClient` is replaced - `releaseDownloadSlot` and
// the rest stay real, so the registry pin below exercises the same
// archive-release tail production runs.
vi.mock("../../registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../registry")>();
  return {
    ...actual,
    createDefaultRegistryClient: async (): Promise<RegistryClient> => {
      const client = mocks.registryClient;
      if (client === null) {
        throw new Error("no fake registry client installed for this test");
      }
      return client;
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
    hostStagedDir: (environment: Environment) =>
      join(hostHomeFor(environment), "staged"),
    hostInstallDir: (environment: Environment) => installDirFor(environment),
    hostInstallRecordPath: (environment: Environment) =>
      join(installDirFor(environment), "install.json"),
    hostStagingRoot: (environment: Environment) => stagingRootFor(environment),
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

// Real by default - `hostHomeDir` above is sandboxed to an empty temp tree,
// which the commit-tail floor clears unconditionally, so every existing
// test here runs the genuine check. Only the one test proving "the floor
// runs BEFORE `lifecycle.beforeSwap()`" configures a rejection.
vi.mock("../../host/store-format-floor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/store-format-floor")>();
  return {
    ...actual,
    assertStoreFormatFloorAtCommit: async (
      ...callArgs: Parameters<typeof actual.assertStoreFormatFloorAtCommit>
    ) => {
      if (mocks.assertStoreFormatFloorAtCommitMock.getMockImplementation()) {
        return mocks.assertStoreFormatFloorAtCommitMock(...callArgs);
      }
      mocks.assertStoreFormatFloorAtCommitMock(...callArgs);
      return actual.assertStoreFormatFloorAtCommit(...callArgs);
    },
    // Same pass-through-by-default shape as the commit-tail spy above: real
    // by default (an empty sandboxed `hostHome` and an absent pid.json clear
    // it unconditionally), so every existing test still exercises the
    // genuine post-stop check. Only the tests proving the
    // `restartAfterAbortedSwap` wiring configure a rejection.
    assertStoreFormatFloorAfterStop: async (
      ...callArgs: Parameters<typeof actual.assertStoreFormatFloorAfterStop>
    ) => {
      if (mocks.assertStoreFormatFloorAfterStopMock.getMockImplementation()) {
        return mocks.assertStoreFormatFloorAfterStopMock(...callArgs);
      }
      mocks.assertStoreFormatFloorAfterStopMock(...callArgs);
      return actual.assertStoreFormatFloorAfterStop(...callArgs);
    },
  };
});

// Same pass-through-by-default shape as the floor mocks above - real by
// default (an empty sandboxed `hostHome`, no pid.json), so every existing
// test still exercises the genuine post-stop probe. Only the test proving
// "a probe failure unrelated to the floor still triggers the restore, and
// surfaces as ITSELF rather than a floor refusal" configures a rejection.
vi.mock("../../host/swap-quiescence", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/swap-quiescence")>();
  return {
    ...actual,
    observeLocalArchiveInstallQuiescence: async (
      ...callArgs: Parameters<
        typeof actual.observeLocalArchiveInstallQuiescence
      >
    ) => {
      if (
        mocks.observeLocalArchiveInstallQuiescenceMock.getMockImplementation()
      ) {
        return mocks.observeLocalArchiveInstallQuiescenceMock(...callArgs);
      }
      return actual.observeLocalArchiveInstallQuiescence(...callArgs);
    },
    observeSwapQuiescence: async (
      ...callArgs: Parameters<typeof actual.observeSwapQuiescence>
    ) => {
      if (mocks.observeSwapQuiescenceMock.getMockImplementation()) {
        return mocks.observeSwapQuiescenceMock(...callArgs);
      }
      mocks.observeSwapQuiescenceMock(...callArgs);
      return actual.observeSwapQuiescence(...callArgs);
    },
  };
});

import {
  commitHostInstallSource as commitHostInstallSourceWithAuthority,
  commitInstallFromSource as commitInstallFromSourceWithAuthority,
  currentInstallArch,
  currentInstallPlatform,
  discardStagedHostInstallSource,
  installHost,
  setSwapRenameDelaysForTests,
  stageHostInstallSource as stageHostInstallSourceRaw,
  SWAP_RENAME_DELAYS_MS,
  SWAP_RENAME_MAX_TOTAL_MS,
  sweepOldTrash,
  type StagedHostInstallSource,
} from "../install";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import { createCliLogger } from "../../logger";
import { config } from "../../config";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { currentHostPlatformKey } from "../../registry";
import type {
  HostPlatformAsset,
  HostVersionEntry,
  HostVersionsManifest,
  RegistryClient,
} from "../../registry";
import {
  ungatedStoreFormatFloorEvidence,
  storeFloorTargetIdentity,
  type TargetRegistryEntry,
} from "../../host/store-format-floor";
import { EPIC_STATE_DIRNAME } from "../../host/chat-store-survey";
import {
  expectReached,
  expectStillGated,
  makeBarrierGate,
} from "../../__tests__/support/barrier-gate";

// Written the same way `chat-store-survey.test.ts` writes its fixtures - the
// real on-disk shape the host itself produces, at
// `<hostHome>/epic-state/<epicId>/chat/chat.db`.
async function writeStampedChatDbFor(
  environment: Environment,
  epicId: string,
  schemaVersion: number,
): Promise<void> {
  const dir = join(
    hostHomeFor(environment),
    EPIC_STATE_DIRNAME,
    epicId,
    "chat",
  );
  mkdirSync(dir, { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dir, "chat.db"));
  try {
    db.exec(
      "CREATE TABLE chat_db_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    db.prepare("INSERT INTO chat_db_meta (key, value) VALUES (?, ?)").run(
      "schema_version",
      String(schemaVersion),
    );
  } finally {
    db.close();
  }
}

const ENV: Environment = "production";

const testMutationVerifier = async (): Promise<void> => undefined;
const noopBeforeExtract = async (): Promise<void> => undefined;
type CommitHostOptions = Parameters<
  typeof commitHostInstallSourceWithAuthority
>[0];
const commitHostInstallSource = (
  options: Omit<CommitHostOptions, "verifyMutationCapability"> &
    Partial<Pick<CommitHostOptions, "verifyMutationCapability">>,
) =>
  commitHostInstallSourceWithAuthority({
    ...options,
    verifyMutationCapability:
      options.verifyMutationCapability ?? testMutationVerifier,
  });
type CommitSourceOptions = Parameters<
  typeof commitInstallFromSourceWithAuthority
>[0];
// `onWillSwap` joins `verifyMutationCapability` in the defaulted set: it is
// the actuator-reported disruption boundary (#1752 rounds 10/11), which every
// call must STATE in production and which only the pins that assert the
// boundary care about here. The sites that do assert it pass their own.
type CommitDefaultedOptions =
  | "verifyMutationCapability"
  | "onWillSwap"
  | "executableSha256"
  | "targetRegistryEntry";
const commitInstallFromSource = (
  options: Omit<CommitSourceOptions, CommitDefaultedOptions> &
    Partial<Pick<CommitSourceOptions, CommitDefaultedOptions>>,
) =>
  commitInstallFromSourceWithAuthority({
    ...options,
    verifyMutationCapability:
      options.verifyMutationCapability ?? testMutationVerifier,
    onWillSwap: options.onWillSwap ?? null,
    executableSha256: options.executableSha256 ?? null,
    targetRegistryEntry: options.targetRegistryEntry ?? null,
  });
type StageSourceOptions = Parameters<typeof stageHostInstallSourceRaw>[0];
const stageHostInstallSource = (
  options: Omit<
    StageSourceOptions,
    "verifyMutationCapability" | "beforeExtract"
  > &
    Partial<
      Pick<StageSourceOptions, "verifyMutationCapability" | "beforeExtract">
    >,
) =>
  stageHostInstallSourceRaw({
    ...options,
    verifyMutationCapability:
      options.verifyMutationCapability ?? testMutationVerifier,
    beforeExtract: options.beforeExtract ?? noopBeforeExtract,
  });

function writeLocalHostSource(sourceDir: string, marker: string): void {
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, "traycer-host"), `binary-${marker}`);
}

interface FakeRegistryOptions {
  readonly version: string;
  readonly onDownloadStart: () => void;
  // Held open by the private-registry pin so the test can prove the hook
  // runs on the far side of verification.
  readonly downloadGate: Promise<void>;
  readonly onArchiveWritten: (archivePath: string) => void;
}

// A `RegistryClient` double for the registry arm of `stageHostInstallSource`
// (the shape `host update --allow-downgrade` drives). The real minisign and
// sha256 chain lives inside `downloadAndVerify` and has its own suites -
// what matters here is only that this call RESOLVES before the staging code
// touches the bytes, so the double writes its "verified" archive at the
// moment the real one would.
function fakeRegistryClient(opts: FakeRegistryOptions): RegistryClient {
  const platformKey = currentHostPlatformKey();
  const asset: HostPlatformAsset = {
    available: true,
    unavailableReason: null,
    url: `https://example.com/${opts.version}/traycer-host`,
    sizeBytes: Buffer.byteLength("fake host binary"),
    sha256: "unused-in-fake",
    signatureUrl: `https://example.com/${opts.version}/traycer-host.minisig`,
    signatureAlgorithm: "minisign",
    publicKeyId: "fake-key-id",
  };
  const entry: HostVersionEntry = {
    version: opts.version,
    releasedAt: new Date().toISOString(),
    releaseNotesUrl: "",
    yanked: false,
    deprecationReason: null,
    requiredCliVersion: null,
    minimumEpoch: null,
    storeFormats: null,
    platforms: { [platformKey]: asset },
  };
  const manifest: HostVersionsManifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    latest: opts.version,
    versions: [entry],
  };
  return {
    async fetchManifest() {
      return manifest;
    },
    async resolveAsset() {
      return { entry, asset };
    },
    async downloadAndVerify(_entry, downloadAsset, onProgress) {
      opts.onDownloadStart();
      onProgress({
        downloadedBytes: downloadAsset.sizeBytes,
        totalBytes: downloadAsset.sizeBytes,
      });
      await opts.downloadGate;
      // `extractHostSource`'s bare-file branch copies using the SOURCE
      // file's own basename, so the archive must be named exactly like the
      // executable `resolveHostExecutable` then looks for. Kept outside the
      // staging root so the "nothing extracted yet" assertions there stay
      // about the staging tree alone.
      const archiveDir = join(sandboxRoot, "archives", randomUUID());
      mkdirSync(archiveDir, { recursive: true });
      const archivePath = join(archiveDir, "traycer-host");
      writeFileSync(archivePath, "fake host binary");
      opts.onArchiveWritten(archivePath);
      return {
        archivePath,
        archiveSha256: "f".repeat(64),
        signatureKeyId: "fake-key-id",
        signatureVerifiedAt: new Date().toISOString(),
      };
    },
  };
}

describe("sweepOldTrash", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-install-test-"));
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    mocks.forceUnlinkFailureForPath = null;
    mocks.forceRmFailureForPath = null;
    mocks.forceRenameFailureForDestination = null;
    mocks.forceRenameFailureForDestinationOnCall = null;
    mocks.renameCallCountByDestination.clear();
    mocks.assertStoreFormatFloorAtCommitMock.mockReset();
    mocks.assertStoreFormatFloorAfterStopMock.mockReset();
    mocks.observeSwapQuiescenceMock.mockReset();
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  it("invalidates install.old-* litter even when the sidecar unlink AND the recursive removal both fail", async () => {
    // Same shape as stage-reconcile.test.ts's identical staged-aside test:
    // the rename-to-`.dead-*` primary layer is left real (not forced to
    // fail), so forcing exactly the two operations that were the pre-parity
    // implementation's whole defense to fail no longer matters - the
    // candidate is already structurally invisible to the `.old-*` scan
    // before unlink/rm are ever reached.
    const installDir = installDirFor(ENV);
    mkdirSync(installDir, { recursive: true });
    const asideDir = `${installDir}.old-${Date.now()}`;
    mkdirSync(asideDir, { recursive: true });
    writeFileSync(join(asideDir, "install.json"), '{"version":"1.0.0"}');
    mocks.forceUnlinkFailureForPath = join(asideDir, "install.json");
    mocks.forceRmFailureForPath = asideDir;

    const logger = createCliLogger(ENV);
    await sweepOldTrash(
      installDir,
      "install.json",
      logger,
      testMutationVerifier,
    );

    expect(existsSync(asideDir)).toBe(false);
    // Not restorable by a subsequent sweep either - nothing is left under
    // the `.old-*` prefix that `sweepOldTrash`'s listing scans.
    const remaining = readdirSync(hostHomeFor(ENV)).filter((name) =>
      name.includes(".old-"),
    );
    expect(remaining).toEqual([]);
  });
});

describe("installHost", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-install-test-"));
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    mocks.forceUnlinkFailureForPath = null;
    mocks.forceRmFailureForPath = null;
    mocks.forceRenameFailureForDestination = null;
    mocks.forceRenameFailureForDestinationOnCall = null;
    mocks.renameCallCountByDestination.clear();
    mocks.assertStoreFormatFloorAtCommitMock.mockReset();
    mocks.assertStoreFormatFloorAfterStopMock.mockReset();
    mocks.observeSwapQuiescenceMock.mockReset();
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  it("mints a fresh installId on every successful install", async () => {
    const sourceDir = join(sandboxRoot, "source-1");
    writeLocalHostSource(sourceDir, "v1");

    const { record } = await installHost({
      environment: ENV,
      source: { kind: "local-file", path: sourceDir },
      onProgress: () => {},
      lifecycle: null,
      recordVersionOverride: "1.0.0",
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
    });

    expect(record.installId).not.toBeNull();
    expect(typeof record.installId).toBe("string");
    const stored = await readHostInstallRecord(ENV);
    expect(stored?.installId).toBe(record.installId);
  });

  it("replaces an existing install and leaves no install.old-* trash behind", async () => {
    const firstSource = join(sandboxRoot, "source-1");
    writeLocalHostSource(firstSource, "v1");
    const first = await installHost({
      environment: ENV,
      source: { kind: "local-file", path: firstSource },
      onProgress: () => {},
      lifecycle: null,
      recordVersionOverride: "1.0.0",
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
    });

    const secondSource = join(sandboxRoot, "source-2");
    writeLocalHostSource(secondSource, "v2");
    const second = await installHost({
      environment: ENV,
      source: { kind: "local-file", path: secondSource },
      onProgress: () => {},
      lifecycle: null,
      recordVersionOverride: "2.0.0",
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
    });

    expect(second.previous?.version).toBe("1.0.0");
    expect(second.record.version).toBe("2.0.0");
    // installId is a fresh identity per materialization, not reused across
    // installs - see the shared install-generation fingerprint module.
    expect(second.record.installId).not.toBe(first.record.installId);
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary-v2",
    );

    const leftoverTrash = readdirSync(hostHomeFor(ENV)).filter((name) =>
      name.includes(".old-"),
    );
    expect(leftoverTrash).toEqual([]);
  });
});

describe("commitInstallFromSource", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-install-test-"));
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    mocks.forceUnlinkFailureForPath = null;
    mocks.forceRmFailureForPath = null;
    mocks.forceRenameFailureForDestination = null;
    mocks.forceRenameFailureForDestinationOnCall = null;
    mocks.renameCallCountByDestination.clear();
    mocks.assertStoreFormatFloorAtCommitMock.mockReset();
    mocks.assertStoreFormatFloorAfterStopMock.mockReset();
    mocks.observeSwapQuiescenceMock.mockReset();
    mocks.observeLocalArchiveInstallQuiescenceMock.mockReset();
    mocks.diskEvents = null;
    mocks.forceSyncFailureForPath = null;
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  function commitLocal(sourceDir: string, version: string) {
    return commitInstallFromSource({
      freshWindowsSlot: false,
      environment: ENV,
      sourceDir,
      executablePath: join(sourceDir, "traycer-host"),
      version,
      runtimeVersion: null,
      acquiredFromLocalSource: true,
      source: { kind: "local-file", value: sourceDir },
      archiveSha256: null,
      signatureVerifiedAt: new Date().toISOString(),
      signatureKeyId: "local-file:unsigned",
      sizeBytes: 0,
      onProgress: () => {},
      lifecycle: null,
      onSwapCommitted: null,
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
      onCommitted: () => {},
    });
  }

  // Windows opens no folder, so it has none of the folder flushes.
  it.skipIf(process.platform === "win32")(
    "has the bytes on the disk before the record, the record before the first rename, and each rename after it",
    async () => {
      const first = join(sandboxRoot, "pre-staged-1");
      writeLocalHostSource(first, "v1");
      await commitLocal(first, "1.0.0");

      const source = join(sandboxRoot, "pre-staged-2");
      writeLocalHostSource(source, "v2");
      const folder = join(source, "lib", "native");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "addon.node"), "addon");
      const events: string[] = [];
      mocks.diskEvents = events;

      await commitLocal(source, "2.0.0");

      const recordWritten = events.indexOf(
        `rename:${join(source, "install.json")}`,
      );
      const movedAside = events.findIndex((event) =>
        event.startsWith(`rename:${installDirFor(ENV)}.old-`),
      );
      const movedIn = events.indexOf(`rename:${installDirFor(ENV)}`);
      expect(recordWritten).toBeGreaterThanOrEqual(0);
      expect(movedAside).toBeGreaterThan(recordWritten);
      expect(movedIn).toBeGreaterThan(movedAside);

      expect(events.slice(0, recordWritten)).toEqual(
        expect.arrayContaining(
          [
            source,
            join(source, "lib"),
            folder,
            join(source, "traycer-host"),
            join(folder, "addon.node"),
          ].map((path) => `sync:${path}`),
        ),
      );
      expect(events.slice(recordWritten + 1, movedAside)).toEqual([
        `sync:${join(source, "install.json")}`,
        `sync:${source}`,
      ]);
      const homeFlushed = `sync:${hostHomeFor(ENV)}`;
      expect(events.slice(movedAside + 1, movedIn)).toContain(homeFlushed);
      expect(events.slice(movedIn + 1)).toContain(homeFlushed);
    },
  );

  it("moves nothing when a file cannot be written to the disk", async () => {
    const first = join(sandboxRoot, "pre-staged-1");
    writeLocalHostSource(first, "v1");
    await commitLocal(first, "1.0.0");

    const source = join(sandboxRoot, "pre-staged-2");
    writeLocalHostSource(source, "v2");
    mocks.forceSyncFailureForPath = join(source, "traycer-host");
    const events: string[] = [];
    mocks.diskEvents = events;

    await expect(commitLocal(source, "2.0.0")).rejects.toThrow(
      "simulated sync failure",
    );

    expect(events.filter((event) => event.startsWith("rename:"))).toEqual([]);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
  });

  it("materializes install.json inside the source tree BEFORE the commit rename, so it survives a failed swap", async () => {
    // Proves the crash-safety property the commit tail exists for: the
    // record and the bytes travel in ONE rename, not a rename followed by
    // a separate post-swap write (which could land bytes with no record on
    // a crash in between). Forcing the commit rename itself to fail here
    // means the source dir is never consumed - if the write happened
    // AFTER the rename (the pre-refactor ordering), it would never have
    // been attempted at all.
    const sourceDir = join(sandboxRoot, "pre-staged");
    writeLocalHostSource(sourceDir, "v1");
    const executablePath = join(sourceDir, "traycer-host");
    mocks.forceRenameFailureForDestination = installDirFor(ENV);

    await expect(
      commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir,
        executablePath,
        version: "1.0.0",
        runtimeVersion: null,
        acquiredFromLocalSource: true,
        source: { kind: "local-file", value: sourceDir },
        archiveSha256: null,
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: null,
        onWillSwap: null,
        onSwapCommitted: null,
        onCommitted: () => {},
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      }),
    ).rejects.toThrow();

    expect(existsSync(installDirFor(ENV))).toBe(false);
    const recordPath = join(sourceDir, "install.json");
    expect(existsSync(recordPath)).toBe(true);
    const parsed = JSON.parse(readFileSync(recordPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(parsed.version).toBe("1.0.0");
    expect(typeof parsed.installId).toBe("string");
  });

  it("the late fallback: a refused store-format floor at the commit tail runs BEFORE lifecycle.beforeSwap, and nothing is stopped or swapped", async () => {
    const sourceDir = join(sandboxRoot, "pre-staged");
    writeLocalHostSource(sourceDir, "v1");
    const executablePath = join(sourceDir, "traycer-host");
    mocks.assertStoreFormatFloorAtCommitMock.mockRejectedValue(
      Object.assign(new Error("host install: refusing to install host 1.0.0"), {
        code: "E_HOST_STORE_FORMAT_FLOOR",
      }),
    );
    let beforeSwapCalled = false;

    await expect(
      commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir,
        executablePath,
        version: "1.0.0",
        runtimeVersion: null,
        acquiredFromLocalSource: true,
        source: { kind: "local-file", value: sourceDir },
        archiveSha256: null,
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: {
          beforeSwap: async () => {
            beforeSwapCalled = true;
          },
          beforeSwapCommit: async () => {},
          afterSwap: async () => {},
          restartAfterAbortedSwap: async () => {},
          swapLockRecovery: null,
        },
        onWillSwap: null,
        onCommitted: () => {},
        onSwapCommitted: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      }),
    ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

    expect(mocks.assertStoreFormatFloorAtCommitMock).toHaveBeenCalledTimes(1);
    expect(beforeSwapCalled).toBe(false);
    expect(existsSync(installDirFor(ENV))).toBe(false);
  });

  it.each([
    {
      case: "fresh bytes-only local archive",
      site: "host install",
      source: "local-file",
      bytesOnly: true,
      installed: false,
      offline: true,
    },
    {
      case: "host ensure",
      site: "host ensure",
      source: "local-file",
      bytesOnly: true,
      installed: false,
      offline: false,
    },
    {
      case: "registry archive",
      site: "host install",
      source: "registry",
      bytesOnly: true,
      installed: false,
      offline: false,
    },
    {
      case: "registered install",
      site: "host install",
      source: "local-file",
      bytesOnly: false,
      installed: false,
      offline: false,
    },
    {
      case: "prior install record",
      site: "host install",
      source: "local-file",
      bytesOnly: true,
      installed: true,
      offline: false,
    },
  ] as const)(
    "selects the quiescence observer for $case",
    async ({ site, source, bytesOnly, installed, offline }) => {
      const sourceDir = join(sandboxRoot, "selector-source");
      writeLocalHostSource(sourceDir, "new");
      if (installed) {
        const previousDir = join(sandboxRoot, "selector-installed");
        writeLocalHostSource(previousDir, "old");
        await installHost({
          environment: ENV,
          source: { kind: "local-file", path: previousDir },
          onProgress: () => {},
          lifecycle: null,
          recordVersionOverride: null,
          storeFormatFloor: ungatedStoreFormatFloorEvidence(
            "host install",
            false,
          ),
        });
      }

      const archiveProbe = new Error("offline archive quiescence observer");
      const ordinaryProbe = new Error("ordinary quiescence observer");
      mocks.observeLocalArchiveInstallQuiescenceMock.mockRejectedValueOnce(
        archiveProbe,
      );
      mocks.observeSwapQuiescenceMock.mockRejectedValueOnce(ordinaryProbe);
      mocks.assertStoreFormatFloorAtCommitMock.mockResolvedValueOnce(undefined);
      mocks.assertStoreFormatFloorAfterStopMock.mockImplementationOnce(
        async ({ observeQuiescence }) => {
          await observeQuiescence();
        },
      );
      await expect(
        commitInstallFromSource({
          environment: ENV,
          sourceDir,
          executablePath: join(sourceDir, "traycer-host"),
          version: "1.0.0",
          runtimeVersion: null,
          acquiredFromLocalSource: source === "local-file",
          source: { kind: source, value: sourceDir },
          archiveSha256: null,
          signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
          signatureKeyId: "local-file:unsigned",
          sizeBytes: 0,
          onProgress: () => {},
          lifecycle: {
            ...(bytesOnly ? { bytesOnly: true as const } : {}),
            beforeSwap: async () => {},
            beforeSwapCommit: async () => {},
            afterSwap: async () => {},
            restartAfterAbortedSwap: async () => {},
            swapLockRecovery: null,
          },
          onCommitted: () => {},
          onSwapCommitted: null,
          freshWindowsSlot: false,
          storeFormatFloor: ungatedStoreFormatFloorEvidence(site, false),
        }),
      ).rejects.toBe(offline ? archiveProbe : ordinaryProbe);
    },
  );

  describe("the post-stop refusal (assertStoreFormatFloorAfterStop) and restartAfterAbortedSwap", () => {
    it("calls restartAfterAbortedSwap and never reaches atomicSwap - the install dir still holds the old bytes", async () => {
      // The host is stopped by the time this arm runs (it sits after
      // `lifecycle.beforeSwap()`), so a refusal here owes the machine its
      // host back - that is the whole reason the member exists.
      const sourceDir = join(sandboxRoot, "pre-staged");
      writeLocalHostSource(sourceDir, "v2");
      const executablePath = join(sourceDir, "traycer-host");
      // A real prior install, so "the install dir still holds the old
      // bytes" is something this test can actually observe rather than
      // just "no install dir was ever created".
      const oldInstallDir = installDirFor(ENV);
      mkdirSync(oldInstallDir, { recursive: true });
      writeFileSync(join(oldInstallDir, "traycer-host"), "binary-v1");
      mocks.assertStoreFormatFloorAfterStopMock.mockRejectedValue(
        Object.assign(
          new Error("host install: refusing to install host 1.0.0"),
          { code: "E_HOST_STORE_FORMAT_FLOOR" },
        ),
      );
      const restartAfterAbortedSwap = vi.fn(async () => {});

      await expect(
        commitInstallFromSource({
          freshWindowsSlot: false,
          environment: ENV,
          sourceDir,
          executablePath,
          version: "1.0.0",
          runtimeVersion: null,
          acquiredFromLocalSource: true,
          source: { kind: "local-file", value: sourceDir },
          archiveSha256: null,
          signatureVerifiedAt: new Date().toISOString(),
          signatureKeyId: "local-file:unsigned",
          sizeBytes: 0,
          onProgress: () => {},
          lifecycle: {
            beforeSwap: async () => {},
            beforeSwapCommit: async () => {},
            afterSwap: async () => {},
            restartAfterAbortedSwap,
            swapLockRecovery: null,
          },
          onWillSwap: null,
          onCommitted: () => {},
          onSwapCommitted: null,
          storeFormatFloor: ungatedStoreFormatFloorEvidence(
            "host install",
            false,
          ),
        }),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

      expect(mocks.assertStoreFormatFloorAfterStopMock).toHaveBeenCalledTimes(
        1,
      );
      expect(restartAfterAbortedSwap).toHaveBeenCalledTimes(1);
      expect(readFileSync(join(oldInstallDir, "traycer-host"), "utf8")).toBe(
        "binary-v1",
      );
    });

    it("a restartAfterAbortedSwap that itself rejects does NOT replace the original refusal - the caller still sees E_HOST_STORE_FORMAT_FLOOR, and the restart failure is a warn", async () => {
      const sourceDir = join(sandboxRoot, "pre-staged");
      writeLocalHostSource(sourceDir, "v2");
      const executablePath = join(sourceDir, "traycer-host");
      mocks.assertStoreFormatFloorAfterStopMock.mockRejectedValue(
        Object.assign(
          new Error("host install: refusing to install host 1.0.0"),
          { code: "E_HOST_STORE_FORMAT_FLOOR" },
        ),
      );
      const restartAfterAbortedSwap = vi.fn(async () => {
        throw new Error("simulated restart failure");
      });

      let thrown: unknown;
      try {
        await commitInstallFromSource({
          freshWindowsSlot: false,
          environment: ENV,
          sourceDir,
          executablePath,
          version: "1.0.0",
          runtimeVersion: null,
          acquiredFromLocalSource: true,
          source: { kind: "local-file", value: sourceDir },
          archiveSha256: null,
          signatureVerifiedAt: new Date().toISOString(),
          signatureKeyId: "local-file:unsigned",
          sizeBytes: 0,
          onProgress: () => {},
          lifecycle: {
            beforeSwap: async () => {},
            beforeSwapCommit: async () => {},
            afterSwap: async () => {},
            restartAfterAbortedSwap,
            swapLockRecovery: null,
          },
          onWillSwap: null,
          onCommitted: () => {},
          onSwapCommitted: null,
          storeFormatFloor: ungatedStoreFormatFloorEvidence(
            "host install",
            false,
          ),
        });
      } catch (err) {
        thrown = err;
      }

      // The ORIGINAL refusal, not the restart failure.
      expect(thrown).toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });
      expect(restartAfterAbortedSwap).toHaveBeenCalledTimes(1);
    });

    it("a quiescence PROBE failure unrelated to the floor (a launchctl spawn error, a timeout, a revoked mutation capability) still triggers the restore, and surfaces as ITSELF - not a floor refusal, not the restore's own failure", async () => {
      // `observeSwapQuiescence` used to be awaited BEFORE the try in
      // `assertFloorAfterStopOrRestore`, so a throw from the probe itself
      // (as opposed to a REFUSAL the floor decided) skipped the restore
      // entirely and left a stopped host's machine hostless for a reason
      // that has nothing to do with the floor. Moving the await inside the
      // try is the fix; this pins that the restore still runs and that the
      // PROBE's own error - not a synthesized floor refusal - is what the
      // caller sees.
      const sourceDir = join(sandboxRoot, "pre-staged");
      writeLocalHostSource(sourceDir, "v2");
      const executablePath = join(sourceDir, "traycer-host");
      const probeFailure = Object.assign(
        new Error("simulated launchctl spawn failure"),
        { code: "ENOENT" },
      );
      mocks.observeSwapQuiescenceMock.mockRejectedValue(probeFailure);
      const restartAfterAbortedSwap = vi.fn(async () => {});

      let thrown: unknown;
      try {
        await commitInstallFromSource({
          freshWindowsSlot: false,
          environment: ENV,
          sourceDir,
          executablePath,
          version: "1.0.0",
          runtimeVersion: null,
          acquiredFromLocalSource: true,
          source: { kind: "local-file", value: sourceDir },
          archiveSha256: null,
          signatureVerifiedAt: new Date().toISOString(),
          signatureKeyId: "local-file:unsigned",
          sizeBytes: 0,
          onProgress: () => {},
          lifecycle: {
            beforeSwap: async () => {},
            beforeSwapCommit: async () => {},
            afterSwap: async () => {},
            restartAfterAbortedSwap,
            swapLockRecovery: null,
          },
          onWillSwap: null,
          onCommitted: () => {},
          onSwapCommitted: null,
          storeFormatFloor: ungatedStoreFormatFloorEvidence(
            "host install",
            false,
          ),
        });
      } catch (err) {
        thrown = err;
      }

      // The PROBE's own error - neither a floor refusal (no
      // E_HOST_STORE_FORMAT_FLOOR code) nor a restore failure (the restore
      // here never fails).
      expect(thrown).toBe(probeFailure);
      expect(mocks.observeSwapQuiescenceMock).toHaveBeenCalledTimes(1);
      // The probe is asked from INSIDE `assertStoreFormatFloorAfterStop`
      // (lazily, once formats fail to settle the move), so the check ran and
      // the probe's own rejection is what escaped it - not a refusal it
      // synthesized.
      expect(mocks.assertStoreFormatFloorAfterStopMock).toHaveBeenCalledTimes(
        1,
      );
      expect(restartAfterAbortedSwap).toHaveBeenCalledTimes(1);
    });

    it("an ordinary successful install calls restartAfterAbortedSwap zero times", async () => {
      const sourceDir = join(sandboxRoot, "pre-staged");
      writeLocalHostSource(sourceDir, "v1");
      const executablePath = join(sourceDir, "traycer-host");
      const restartAfterAbortedSwap = vi.fn(async () => {});

      const { record } = await commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir,
        executablePath,
        version: "1.0.0",
        runtimeVersion: null,
        acquiredFromLocalSource: true,
        source: { kind: "local-file", value: sourceDir },
        archiveSha256: null,
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: {
          beforeSwap: async () => {},
          beforeSwapCommit: async () => {},
          afterSwap: async () => {},
          restartAfterAbortedSwap,
          swapLockRecovery: null,
        },
        onWillSwap: null,
        onCommitted: () => {},
        onSwapCommitted: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });

      expect(record.version).toBe("1.0.0");
      expect(restartAfterAbortedSwap).not.toHaveBeenCalled();
    });
  });

  it("invokes onCommitted only after the rename succeeds, never on a failed swap", async () => {
    const sourceDir = join(sandboxRoot, "pre-staged");
    writeLocalHostSource(sourceDir, "v1");
    const executablePath = join(sourceDir, "traycer-host");
    mocks.forceRenameFailureForDestination = installDirFor(ENV);
    let committed = false;

    await expect(
      commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir,
        executablePath,
        version: "1.0.0",
        runtimeVersion: null,
        acquiredFromLocalSource: true,
        source: { kind: "local-file", value: sourceDir },
        archiveSha256: null,
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: null,
        onWillSwap: null,
        onSwapCommitted: null,
        onCommitted: () => {
          committed = true;
        },
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      }),
    ).rejects.toThrow();

    expect(committed).toBe(false);
  });

  it("awaits beforeSwapCommit between beforeSwap resolving and atomicSwap replacing the install dir", async () => {
    const sourceDir = join(sandboxRoot, "pre-staged");
    writeLocalHostSource(sourceDir, "v1");
    const executablePath = join(sourceDir, "traycer-host");
    const order: string[] = [];

    await commitInstallFromSource({
      freshWindowsSlot: false,
      environment: ENV,
      sourceDir,
      executablePath,
      version: "1.0.0",
      runtimeVersion: null,
      acquiredFromLocalSource: true,
      source: { kind: "local-file", value: sourceDir },
      archiveSha256: null,
      signatureVerifiedAt: new Date().toISOString(),
      signatureKeyId: "local-file:unsigned",
      sizeBytes: 0,
      onProgress: () => {},
      lifecycle: {
        beforeSwap: async () => {
          order.push("beforeSwap");
        },
        beforeSwapCommit: async () => {
          order.push("beforeSwapCommit");
          // The stop resolved, but nothing has moved yet - `atomicSwap`
          // has not run.
          expect(existsSync(installDirFor(ENV))).toBe(false);
        },
        afterSwap: async () => {
          order.push("afterSwap");
        },
        restartAfterAbortedSwap: async () => {},
        swapLockRecovery: null,
      },
      onSwapCommitted: null,
      onCommitted: () => {},
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
    });

    expect(order).toEqual(["beforeSwap", "beforeSwapCommit", "afterSwap"]);
    expect(existsSync(installDirFor(ENV))).toBe(true);
    // Falsification: await `beforeSwapCommit` before `beforeSwap`, or after
    // `atomicSwap`, and either `order` reorders or the pre-swap existence
    // check above fails.
  });

  it("never calls beforeSwapCommit and swaps nothing when beforeSwap denies the cooperative stop", async () => {
    const sourceDir = join(sandboxRoot, "pre-staged");
    writeLocalHostSource(sourceDir, "v1");
    const executablePath = join(sourceDir, "traycer-host");
    let beforeSwapCommitCalled = false;

    await expect(
      commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir,
        executablePath,
        version: "1.0.0",
        runtimeVersion: null,
        acquiredFromLocalSource: true,
        source: { kind: "local-file", value: sourceDir },
        archiveSha256: null,
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: {
          beforeSwap: async () => {
            throw new Error("host busy");
          },
          beforeSwapCommit: async () => {
            beforeSwapCommitCalled = true;
          },
          afterSwap: async () => {},
          restartAfterAbortedSwap: async () => {},
          swapLockRecovery: null,
        },
        onSwapCommitted: null,
        onCommitted: () => {},
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      }),
    ).rejects.toThrow("host busy");

    expect(beforeSwapCommitCalled).toBe(false);
    expect(existsSync(installDirFor(ENV))).toBe(false);
    // Falsification: move `beforeSwapCommit` ahead of `beforeSwap`, or
    // swallow `beforeSwap`'s rejection instead of propagating it, and
    // `beforeSwapCommitCalled` flips to `true`.
  });

  it("reaches neither lifecycle barrier on the lifecycle: null path (--no-service)", async () => {
    // There is no lifecycle object to observe here - `--no-service`'s whole
    // point is stopping nothing and starting nothing, so there is no
    // stop-succeeded or pre-relaunch moment for a barrier to mark. This pin
    // only needs the `noService` commit to keep succeeding with a `null`
    // lifecycle now that `InstallHostLifecycle` carries a required
    // `beforeSwapCommit` member - a caller passing `lifecycle: null` is
    // exempt from that requirement altogether.
    const sourceDir = join(sandboxRoot, "pre-staged");
    writeLocalHostSource(sourceDir, "v1");
    const executablePath = join(sourceDir, "traycer-host");

    const { record } = await commitInstallFromSource({
      freshWindowsSlot: false,
      environment: ENV,
      sourceDir,
      executablePath,
      version: "1.0.0",
      runtimeVersion: null,
      acquiredFromLocalSource: true,
      source: { kind: "local-file", value: sourceDir },
      archiveSha256: null,
      signatureVerifiedAt: new Date().toISOString(),
      signatureKeyId: "local-file:unsigned",
      sizeBytes: 0,
      onProgress: () => {},
      lifecycle: null,
      onSwapCommitted: null,
      onCommitted: () => {},
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
    });

    expect(record.version).toBe("1.0.0");
    expect(existsSync(installDirFor(ENV))).toBe(true);
  });

  describe("host install --from a released archive - the floor runs genuinely, not mocked", () => {
    // `assertStoreFormatFloorAtCommitMock` is a pass-through spy by default
    // (see the `../../host/store-format-floor` mock above) - none of these
    // tests configure an implementation, so the REAL floor decides. This is
    // the regression these tests exist to pin: `host install --from` records
    // `deriveLocalVersion(sourcePath)` (`local-<basename>-<timestamp>`) as
    // the install version, which no released-version table can place, so
    // before the production fix the floor stood aside on precisely the
    // downgrade it exists to refuse. `runtimeVersion`/`version.json` are what
    // let the tail resolve the ACTUAL release being installed instead.
    const LOCAL_VERSION = "local-host-v1.2.0.tar.gz-2026-01-01T00-00-00-000Z";

    async function setUpPreviousInstall(): Promise<void> {
      // The hostHome is empty at this point - no chat stores yet - so the
      // floor clears this setup install unconditionally regardless of
      // version, exactly like every other `installHost` call in this file.
      const firstSource = join(sandboxRoot, "source-previous");
      writeLocalHostSource(firstSource, "previous");
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: firstSource },
        onProgress: () => {},
        lifecycle: null,
        recordVersionOverride: "1.3.0-rc.4",
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
      await writeStampedChatDbFor(ENV, "epic-on-disk", 9);
    }

    it("refuses a released archive with no storeFormats declaration, never swapping - the bug this fixes", async () => {
      await setUpPreviousInstall();
      const sourceDir = join(sandboxRoot, "source-1.2.0-undeclared");
      writeLocalHostSource(sourceDir, "1.2.0-undeclared");
      writeFileSync(
        join(sourceDir, "version.json"),
        JSON.stringify({ version: "1.2.0" }),
      );
      const executablePath = join(sourceDir, "traycer-host");
      let beforeSwapCalled = false;

      await expect(
        commitInstallFromSource({
          freshWindowsSlot: false,
          environment: ENV,
          sourceDir,
          executablePath,
          version: LOCAL_VERSION,
          runtimeVersion: "1.2.0",
          acquiredFromLocalSource: true,
          source: { kind: "local-file", value: sourceDir },
          archiveSha256: null,
          signatureVerifiedAt: new Date().toISOString(),
          signatureKeyId: "local-file:unsigned",
          sizeBytes: 0,
          onProgress: () => {},
          lifecycle: {
            beforeSwap: async () => {
              beforeSwapCalled = true;
            },
            beforeSwapCommit: async () => {},
            afterSwap: async () => {},
            restartAfterAbortedSwap: async () => {},
            swapLockRecovery: null,
          },
          onWillSwap: null,
          onCommitted: () => {},
          onSwapCommitted: null,
          storeFormatFloor: ungatedStoreFormatFloorEvidence(
            "host install",
            false,
          ),
        }),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

      // Nothing was stopped or swapped - a refusal that happens after the
      // stop is not a floor.
      expect(beforeSwapCalled).toBe(false);
      expect(
        readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8"),
      ).toBe("binary-previous");
    });

    it("commits when the archive declares a storeFormats that clears the chat store on disk", async () => {
      await setUpPreviousInstall();
      const sourceDir = join(sandboxRoot, "source-1.2.0-declared");
      writeLocalHostSource(sourceDir, "1.2.0-declared");
      writeFileSync(
        join(sourceDir, "version.json"),
        JSON.stringify({ version: "1.2.0", storeFormats: { chatDb: 9 } }),
      );
      const executablePath = join(sourceDir, "traycer-host");

      const { record } = await commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir,
        executablePath,
        version: LOCAL_VERSION,
        runtimeVersion: "1.2.0",
        acquiredFromLocalSource: true,
        source: { kind: "local-file", value: sourceDir },
        archiveSha256: null,
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: null,
        onWillSwap: null,
        onCommitted: () => {},
        onSwapCommitted: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });

      expect(record.version).toBe(LOCAL_VERSION);
      expect(
        readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8"),
      ).toBe("binary-1.2.0-declared");
    });

    // A registry build stamped off the ladder, declaring nothing, over a host
    // that writes format 22.
    async function commitOffLadderStamp(
      targetRegistryEntry: TargetRegistryEntry | null,
      beforeSwap: () => Promise<void>,
    ): Promise<unknown> {
      const previousSource = join(sandboxRoot, "source-local-1.5.2");
      writeLocalHostSource(previousSource, "local-1.5.2");
      writeFileSync(
        join(previousSource, "version.json"),
        JSON.stringify({ version: "1.5.2", storeFormats: { chatDb: 22 } }),
      );
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: previousSource },
        onProgress: () => {},
        lifecycle: null,
        recordVersionOverride: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
      const sourceDir = join(sandboxRoot, "source-registry-1.5.1");
      writeLocalHostSource(sourceDir, "registry-1.5.1");
      writeFileSync(
        join(sourceDir, "version.json"),
        JSON.stringify({ version: "staging.1783550586518.bb8c937d9" }),
      );
      return commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir,
        executablePath: join(sourceDir, "traycer-host"),
        version: "1.5.1",
        runtimeVersion: "staging.1783550586518.bb8c937d9",
        acquiredFromLocalSource: false,
        source: { kind: "registry", value: "1.5.1" },
        archiveSha256: "a".repeat(64),
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "key-1",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: {
          beforeSwap,
          beforeSwapCommit: async () => {},
          afterSwap: async () => {},
          restartAfterAbortedSwap: async () => {},
          swapLockRecovery: null,
        },
        onWillSwap: null,
        onCommitted: () => {},
        onSwapCommitted: null,
        targetRegistryEntry,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
    }

    it("judges the post-stop check by the staged entry's formats too, so a store that moved after the tail still refuses", async () => {
      await expect(
        commitOffLadderStamp({ storeFormats: { chatDb: 20 } }, async () => {
          await writeStampedChatDbFor(ENV, "epic-stamped-late", 22);
        }),
      ).rejects.toMatchObject({
        code: "E_HOST_STORE_FORMAT_FLOOR",
        message: expect.stringContaining("it reads agent data store format 20"),
      });
    });

    it("refuses an off-ladder stamp with no entry at the tail, before anything is stopped", async () => {
      await writeStampedChatDbFor(ENV, "epic-at-22", 22);
      const beforeSwap = vi.fn(async () => {});

      await expect(
        commitOffLadderStamp(null, beforeSwap),
      ).rejects.toMatchObject({
        code: "E_HOST_STORE_FORMAT_FLOOR",
        message: expect.stringContaining("host 1.5.1"),
      });

      expect(beforeSwap).not.toHaveBeenCalled();
    });

    it("refuses an off-ladder stamp with no entry after the stop too, when a store moved", async () => {
      await expect(
        commitOffLadderStamp(null, async () => {
          await writeStampedChatDbFor(ENV, "epic-stamped-late", 22);
        }),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });
    });

    it("judges a REGISTRY target by its declaration when the installed tree came from a local archive recorded under the same version (the `ensure --from` shape)", async () => {
      // `host ensure --from` records a bundled local build under the CLI's
      // own version. A registry artifact of that version landing over it is
      // a same-string move between DIFFERENT bytes, so the version shortcut
      // must not apply: the installed sidecar says format 10, the registry
      // build declares 9, and a format-10 store is on disk.
      const previousSource = join(sandboxRoot, "source-local-1.3.0");
      writeLocalHostSource(previousSource, "local-1.3.0");
      writeFileSync(
        join(previousSource, "version.json"),
        JSON.stringify({ version: "1.3.0", storeFormats: { chatDb: 10 } }),
      );
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: previousSource },
        onProgress: () => {},
        lifecycle: null,
        recordVersionOverride: "1.3.0",
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
      await writeStampedChatDbFor(ENV, "epic-on-format-10", 10);
      const sourceDir = join(sandboxRoot, "source-registry-1.3.0");
      writeLocalHostSource(sourceDir, "registry-1.3.0");
      writeFileSync(
        join(sourceDir, "version.json"),
        JSON.stringify({ version: "1.3.0", storeFormats: { chatDb: 9 } }),
      );
      const executablePath = join(sourceDir, "traycer-host");

      await expect(
        commitInstallFromSource({
          freshWindowsSlot: false,
          environment: ENV,
          sourceDir,
          executablePath,
          version: "1.3.0",
          runtimeVersion: "1.3.0",
          acquiredFromLocalSource: false,
          source: { kind: "registry", value: "1.3.0" },
          archiveSha256: "a".repeat(64),
          signatureVerifiedAt: new Date().toISOString(),
          signatureKeyId: "key-1",
          sizeBytes: 0,
          onProgress: () => {},
          lifecycle: null,
          onWillSwap: null,
          onCommitted: () => {},
          onSwapCommitted: null,
          storeFormatFloor: ungatedStoreFormatFloorEvidence(
            "host install",
            false,
          ),
        }),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

      expect(
        readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8"),
      ).toBe("binary-local-1.3.0");
    });

    it("commits an archive with no version.json at all - unchanged off-ladder behaviour", async () => {
      await setUpPreviousInstall();
      const sourceDir = join(sandboxRoot, "source-no-version-json");
      writeLocalHostSource(sourceDir, "no-version-json");
      const executablePath = join(sourceDir, "traycer-host");

      const { record } = await commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir,
        executablePath,
        version: LOCAL_VERSION,
        runtimeVersion: null,
        acquiredFromLocalSource: true,
        source: { kind: "local-file", value: sourceDir },
        archiveSha256: null,
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: null,
        onWillSwap: null,
        onCommitted: () => {},
        onSwapCommitted: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });

      expect(record.version).toBe(LOCAL_VERSION);
      expect(
        readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8"),
      ).toBe("binary-no-version-json");
    });
  });

  it("fires onSwapCommitted at the swap-in rename even when post-rename work rejects", async () => {
    // A pre-existing install is required so the post-rename work
    // (`preserveLegacyProviders` / aside invalidation) actually runs - both
    // are gated on `targetExists`.
    const firstSourceDir = join(sandboxRoot, "pre-staged-1");
    writeLocalHostSource(firstSourceDir, "v1");
    const { record: firstRecord } = await commitInstallFromSource({
      freshWindowsSlot: false,
      environment: ENV,
      sourceDir: firstSourceDir,
      executablePath: join(firstSourceDir, "traycer-host"),
      version: "1.0.0",
      runtimeVersion: null,
      acquiredFromLocalSource: true,
      source: { kind: "local-file", value: firstSourceDir },
      archiveSha256: null,
      signatureVerifiedAt: new Date().toISOString(),
      signatureKeyId: "local-file:unsigned",
      sizeBytes: 0,
      onProgress: () => {},
      lifecycle: null,
      onSwapCommitted: null,
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
      onCommitted: () => {},
    });

    const secondSourceDir = join(sandboxRoot, "pre-staged-2");
    writeLocalHostSource(secondSourceDir, "v2");
    // Succeeds through the swap-in rename, then starts throwing a
    // lost-mutation-authority error the instant the NEW install.json is on
    // disk at `install/` - the exact edge `preserveLegacyProviders` and the
    // aside invalidation revalidate against.
    const verifyMutationCapability = async (): Promise<void> => {
      const recordPath = join(installDirFor(ENV), "install.json");
      if (!existsSync(recordPath)) return;
      const parsed = JSON.parse(readFileSync(recordPath, "utf8")) as Record<
        string,
        unknown
      >;
      if (parsed.version === "2.0.0") {
        throw new CliError({
          code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
          message: "lost mutation authority",
          details: null,
          exitCode: 1,
        });
      }
    };
    const observed: Array<{
      readonly record: { readonly installId: string | null };
      readonly previous: { readonly installId: string | null } | null;
    }> = [];

    await expect(
      commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir: secondSourceDir,
        executablePath: join(secondSourceDir, "traycer-host"),
        version: "2.0.0",
        runtimeVersion: null,
        acquiredFromLocalSource: true,
        source: { kind: "local-file", value: secondSourceDir },
        archiveSha256: null,
        signatureVerifiedAt: new Date().toISOString(),
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: null,
        verifyMutationCapability,
        onSwapCommitted: async (info) => {
          observed.push(info);
        },
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
        onCommitted: () => {},
      }),
    ).rejects.toThrow("lost mutation authority");

    expect(existsSync(installDirFor(ENV))).toBe(true);
    const onDisk = JSON.parse(
      readFileSync(join(installDirFor(ENV), "install.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(onDisk.version).toBe("2.0.0");
    expect(observed).toHaveLength(1);
    expect(observed[0]?.record.installId).toBe(onDisk.installId);
    expect(observed[0]?.previous?.installId).toBe(firstRecord.installId);
  });

  it("runs onSwapCommitted before onCommitted and before lifecycle.afterSwap", async () => {
    const sourceDir = join(sandboxRoot, "pre-staged");
    writeLocalHostSource(sourceDir, "v1");
    const executablePath = join(sourceDir, "traycer-host");
    const order: string[] = [];

    await commitInstallFromSource({
      freshWindowsSlot: false,
      environment: ENV,
      sourceDir,
      executablePath,
      version: "1.0.0",
      runtimeVersion: null,
      acquiredFromLocalSource: true,
      source: { kind: "local-file", value: sourceDir },
      archiveSha256: null,
      signatureVerifiedAt: new Date().toISOString(),
      signatureKeyId: "local-file:unsigned",
      sizeBytes: 0,
      onProgress: () => {},
      lifecycle: {
        beforeSwap: async () => {},
        beforeSwapCommit: async () => {},
        afterSwap: async () => {
          order.push("afterSwap");
        },
        restartAfterAbortedSwap: async () => {},
        swapLockRecovery: null,
      },
      onSwapCommitted: async () => {
        order.push("onSwapCommitted");
      },
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
      onCommitted: () => {
        order.push("onCommitted");
      },
    });

    expect(order).toEqual(["onSwapCommitted", "onCommitted", "afterSwap"]);
  });

  it("swallows an onSwapCommitted rejection without failing the commit", async () => {
    const sourceDir = join(sandboxRoot, "pre-staged");
    writeLocalHostSource(sourceDir, "v1");
    const executablePath = join(sourceDir, "traycer-host");
    let committed = false;

    const { record } = await commitInstallFromSource({
      freshWindowsSlot: false,
      environment: ENV,
      sourceDir,
      executablePath,
      version: "1.0.0",
      runtimeVersion: null,
      acquiredFromLocalSource: true,
      source: { kind: "local-file", value: sourceDir },
      archiveSha256: null,
      signatureVerifiedAt: new Date().toISOString(),
      signatureKeyId: "local-file:unsigned",
      sizeBytes: 0,
      onProgress: () => {},
      lifecycle: null,
      onSwapCommitted: async () => {
        throw new Error("observer boom");
      },
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
      onCommitted: () => {
        committed = true;
      },
    });

    expect(record.version).toBe("1.0.0");
    expect(committed).toBe(true);
    expect(existsSync(installDirFor(ENV))).toBe(true);
  });
});

describe("stageHostInstallSource", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-install-test-"));
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  function makeBundledArchive(runtimeVersion: string): {
    readonly archivePath: string;
    readonly descriptor: BundledHostDescriptor;
  } {
    const sourceDir = join(sandboxRoot, `bundled-runtime-${runtimeVersion}`);
    writeLocalHostSource(sourceDir, runtimeVersion);
    writeFileSync(
      join(sourceDir, "version.json"),
      JSON.stringify({ version: runtimeVersion, storeFormats: { chatDb: 22 } }),
    );
    const archivePath = join(
      sandboxRoot,
      `host-runtime-${runtimeVersion}.tar.gz`,
    );
    execFileSync("tar", ["-czf", archivePath, "-C", sourceDir, "."]);
    const descriptor = {
      version: runtimeVersion,
      platformKey: currentHostPlatformKey(),
      sha256: "a".repeat(64),
      sizeBytes: 1,
      publicKeyId: "0123456789abcdef",
      requiredCliVersion: null,
      minimumEpoch: 2,
      storeFormats: { chatDb: 22 },
      canonicalUrl: `https://releases.example.invalid/host/${runtimeVersion}/runtime.tar.gz`,
    };
    mocks.verifyBundledHostArchiveMock.mockResolvedValue({
      archiveSha256: "a".repeat(64),
      signatureKeyId: "0123456789abcdef",
      signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    });
    return { archivePath, descriptor };
  }

  it("refuses a signed bundle whose extracted runtime version differs from its descriptor", async () => {
    const { archivePath, descriptor } = makeBundledArchive("1.5.2");
    const mismatchedDescriptor = { ...descriptor, version: "1.5.3" };

    await expect(
      stageHostInstallSource({
        environment: ENV,
        source: {
          kind: "bundled",
          path: archivePath,
          descriptor: mismatchedDescriptor,
        },
        onProgress: () => undefined,
        recordVersionOverride: null,
      }),
    ).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
      message: expect.stringContaining(
        "extracted runtime version does not match the signed descriptor",
      ),
    });
  });

  it("persists an accepted bundled install with registry provenance at the descriptor version", async () => {
    const { archivePath, descriptor } = makeBundledArchive("1.5.3");
    const { record } = await installHost({
      environment: ENV,
      source: { kind: "bundled", path: archivePath, descriptor },
      onProgress: () => undefined,
      lifecycle: null,
      recordVersionOverride: null,
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
    });
    const persisted = await readHostInstallRecord(ENV);

    expect(persisted).toEqual(record);
    expect(persisted).toMatchObject({
      version: "1.5.3",
      runtimeVersion: "1.5.3",
      source: { kind: "registry", value: "1.5.3" },
      signatureKeyId: "0123456789abcdef",
    });
    if (persisted === null)
      throw new Error("expected persisted install record");
    expect(storeFloorTargetIdentity(persisted, null)).toBe("registry-artifact");
  });

  it("blocks extraction until beforeExtract RESOLVES - the downgrade/private-source path, not only downloadAndStageHost", async () => {
    // The ticket's first ablation: putting `beforeExtract` only in
    // `downloadAndStageHost` (download-stage.ts) would leave THIS path -
    // `stageHostInstallSource`, which `commands/host-update-downgrade.ts`
    // drives for a private-source downgrade - never observing the barrier
    // at all. This pin calls `stageHostInstallSource` directly, so that
    // ablation reddens it.
    const sourceDir = join(sandboxRoot, "source-1");
    writeLocalHostSource(sourceDir, "v1");
    const order: string[] = [];
    const hookEntered = makeBarrierGate();
    const hookGate = makeBarrierGate();
    const extractionStarted = makeBarrierGate();

    const stagePromise = stageHostInstallSource({
      environment: ENV,
      source: { kind: "local-file", path: sourceDir },
      onProgress: (info) => {
        if (
          info.stage === "extract" &&
          order[order.length - 1] !== "progress-extract"
        ) {
          order.push("progress-extract");
          extractionStarted.release();
        }
      },
      recordVersionOverride: "9.9.9",
      beforeExtract: async () => {
        order.push("before-extract");
        // The owned temp dir under the staging root already exists (it is
        // created before staging begins), but nothing has been extracted
        // into it yet. The ownership marker (`store/owned-temp.ts`) is
        // written at creation, so ITS presence - and nothing else - is
        // what a not-yet-extracted tree looks like.
        const [ownedDirName, ...rest] = readdirSync(stagingRootFor(ENV));
        expect(rest).toEqual([]);
        if (ownedDirName === undefined) {
          throw new Error("expected one owned staging dir to exist by now");
        }
        expect(readdirSync(join(stagingRootFor(ENV), ownedDirName))).toEqual([
          ".owner.json",
        ]);
        hookEntered.release();
        await hookGate.promise;
      },
    });

    await expectReached(hookEntered.promise, "beforeExtract");
    // The gating claim, which an ordering array cannot make on its own:
    // extraction has not begun while this hook is pending.
    await expectStillGated(extractionStarted.promise, "extraction started");
    expect(order).toEqual(["before-extract"]);

    hookGate.release();
    const staged = await stagePromise;

    expect(order).toEqual(["before-extract", "progress-extract"]);
    expect(existsSync(staged.executablePath)).toBe(true);
    // Falsification: change `await opts.beforeExtract()` in
    // `stageVerifiedSource` to `void opts.beforeExtract()` and extraction
    // runs while this hook is still pending - `expectStillGated` reddens.
  });

  it("awaits the hook AFTER downloadAndVerify has returned, on the private REGISTRY source", async () => {
    // The local-directory arm above cannot see this edge: it has no
    // download to be after. `commands/host-update-downgrade.ts` stages a
    // registry version through this same function, so the verified-bytes
    // ordering has to be pinned on the registry arm too - moving
    // `beforeExtract` ahead of the transfer would otherwise be invisible on
    // both of this file's paths.
    const order: string[] = [];
    const downloadStarted = makeBarrierGate();
    const downloadGate = makeBarrierGate();
    const hookEntered = makeBarrierGate();
    const hookGate = makeBarrierGate();
    const extractionStarted = makeBarrierGate();
    let verifiedArchivePath = "";
    // What the transfer had produced by the time the hook ran.
    let archiveAtHook = "";
    mocks.registryClient = fakeRegistryClient({
      version: "3.2.1",
      onDownloadStart: () => {
        order.push("download-start");
        downloadStarted.release();
      },
      downloadGate: downloadGate.promise,
      onArchiveWritten: (archivePath) => {
        verifiedArchivePath = archivePath;
      },
    });

    const stagePromise = stageHostInstallSource({
      environment: ENV,
      source: { kind: "registry", versionRequest: "3.2.1" },
      onProgress: (info) => {
        if (
          info.stage === "extract" &&
          order[order.length - 1] !== "progress-extract"
        ) {
          order.push("progress-extract");
          extractionStarted.release();
        }
      },
      recordVersionOverride: null,
      beforeExtract: async () => {
        order.push("before-extract");
        // Captured, not asserted, INSIDE the hook: a throw here would
        // reject before `hookEntered` fires and the gating assertions below
        // would hang to the suite timeout instead of failing on the spot.
        archiveAtHook = verifiedArchivePath;
        hookEntered.release();
        await hookGate.promise;
      },
    });

    // Checked BEFORE waiting on the download so a hook hoisted ahead of the
    // transfer fails this assertion outright instead of deadlocking the
    // test: with the hook in front, `downloadStarted` would never fire at
    // all (the hoisted hook blocks on its own gate) and a plain
    // `await downloadStarted.promise` here would hang to the suite timeout.
    await expectStillGated(hookEntered.promise, "beforeExtract ran");
    await downloadStarted.promise;
    expect(order).toEqual(["download-start"]);

    downloadGate.release();
    await expectReached(hookEntered.promise, "beforeExtract");
    await expectStillGated(extractionStarted.promise, "extraction started");

    hookGate.release();
    const staged = await stagePromise;

    expect(order).toEqual([
      "download-start",
      "before-extract",
      "progress-extract",
    ]);
    // `downloadAndVerify` had RETURNED before the hook ran - sha256 and
    // minisign both live inside it - so its verified archive was on disk.
    expect(archiveAtHook).toBe(verifiedArchivePath);
    expect(archiveAtHook).not.toBe("");
    expect(staged.version).toBe("3.2.1");
    expect(existsSync(staged.executablePath)).toBe(true);
    // Falsification: run `beforeExtract` before the registry transfer (the
    // reviewer's mutation - hoist it to just after the owned temp dir is
    // created) and the `expectStillGated(hookEntered...)` above reddens;
    // drop its `await` and the extraction gate reddens.
  });

  it("propagates a rejecting beforeExtract, extracts nothing, and scrubs the staging tree", async () => {
    const sourceDir = join(sandboxRoot, "source-1");
    writeLocalHostSource(sourceDir, "v1");
    let extractProgressSeen = false;

    await expect(
      stageHostInstallSource({
        environment: ENV,
        source: { kind: "local-file", path: sourceDir },
        onProgress: (info) => {
          if (info.stage === "extract") extractProgressSeen = true;
        },
        recordVersionOverride: "9.9.9",
        beforeExtract: async () => {
          throw new Error("the writer refused the preparing phase");
        },
      }),
    ).rejects.toThrow("the writer refused the preparing phase");

    expect(extractProgressSeen).toBe(false);
    // `stageHostInstallSource`'s own catch scrubs the owner-tokened temp on
    // every throw between staging and the return - a refusing hook is now
    // one of them, and must not leak a staging tree.
    expect(readdirSync(stagingRootFor(ENV))).toEqual([]);
    // Falsification: swallow the hook's rejection in `stageVerifiedSource`
    // and this resolves with `extractProgressSeen` true.
  });
});

describe("installHost on a full disk", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-install-test-"));
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    mocks.freeBytes = null;
    mocks.unpackFailure = null;
    mocks.registryClient = null;
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  // A registry whose download is a compressed archive, as a release is.
  function compressedDownload(onArchive: (archivePath: string) => void) {
    const base = fakeRegistryClient({
      version: "3.0.0",
      onDownloadStart: () => undefined,
      downloadGate: Promise.resolve(),
      onArchiveWritten: () => undefined,
    });
    const client: RegistryClient = {
      ...base,
      async downloadAndVerify(entry, asset, onProgress) {
        const downloaded = await base.downloadAndVerify(
          entry,
          asset,
          onProgress,
        );
        const dir = dirname(downloaded.archivePath);
        const archivePath = join(dir, "host.tar.gz");
        execFileSync("tar", ["-czf", archivePath, "-C", dir, "traycer-host"]);
        writeFileSync(
          `${archivePath}.owner`,
          JSON.stringify({ pid: process.pid, startedAtMs: null }),
        );
        onArchive(archivePath);
        return { ...downloaded, archivePath };
      },
    };
    return client;
  }

  it.each([
    {
      when: "before unpacking",
      unpackFailure: null,
      freeBytes: (): number => 7,
    },
    {
      // Room for the check before the unpacking, and 7 bytes once everything
      // of the refused try is gone: only those count for the next one.
      when: "when the unpacking fills the disk",
      unpackFailure: Object.assign(new Error("ENOSPC: simulated"), {
        code: "ENOSPC",
      }),
      freeBytes: (archive: string): number =>
        existsSync(archive) || readdirSync(stagingRootFor(ENV)).length > 0
          ? 1_000_000_000
          : 7,
    },
  ])(
    "refuses $when, and leaves the install, no temp folder and no archive",
    async ({ unpackFailure, freeBytes }) => {
      const source = join(sandboxRoot, "installed");
      writeLocalHostSource(source, "v1");
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: source },
        onProgress: () => undefined,
        lifecycle: null,
        recordVersionOverride: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
      const installed = readFileSync(
        join(installDirFor(ENV), "install.json"),
        "utf8",
      );
      let archive = "";
      mocks.registryClient = compressedDownload((archivePath) => {
        archive = archivePath;
      });
      mocks.freeBytes = () => freeBytes(archive);
      mocks.unpackFailure = unpackFailure;

      await expect(
        installHost({
          environment: ENV,
          source: { kind: "registry", versionRequest: "3.0.0" },
          onProgress: () => undefined,
          lifecycle: null,
          recordVersionOverride: null,
          storeFormatFloor: ungatedStoreFormatFloorEvidence(
            "host install",
            false,
          ),
        }),
      ).rejects.toMatchObject({
        code: "E_HOST_DISK_FULL",
        details: { freeBytes: 7 },
      });

      expect(archive).not.toBe("");
      expect(existsSync(archive)).toBe(false);
      expect(readdirSync(stagingRootFor(ENV))).toEqual([]);
      expect(
        readFileSync(join(installDirFor(ENV), "install.json"), "utf8"),
      ).toBe(installed);
      expect(
        readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8"),
      ).toBe("binary-v1");
    },
  );
});

describe("stageHostInstallSource while the data folder is moved", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-install-test-"));
    osHome.current = sandboxRoot;
    dataRootMock.movedRoot = join(sandboxRoot, "moved-data");
  });

  afterEach(() => {
    dataRootMock.movedRoot = null;
    config.supportedHostVersion = null;
    mocks.registryClient = null;
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  async function writeInstalled(
    version: string,
    overrides: Partial<HostInstallRecord>,
  ): Promise<void> {
    const installDir = installDirFor(ENV);
    mkdirSync(installDir, { recursive: true });
    const executablePath = join(installDir, "traycer-host");
    writeFileSync(executablePath, "binary");
    await writeHostInstallRecord(ENV, {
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
    });
  }

  function registryFor(
    version: string,
    onDownloadStart: () => void,
  ): RegistryClient {
    return fakeRegistryClient({
      version,
      onDownloadStart,
      downloadGate: Promise.resolve(),
      onArchiveWritten: () => undefined,
    });
  }

  it("refuses an older registry source over the install before any download or owned temp dir", async () => {
    await writeInstalled("2.0.0", {});
    let downloads = 0;
    mocks.registryClient = registryFor("1.0.0", () => {
      downloads += 1;
    });

    await expect(
      stageHostInstallSource({
        environment: ENV,
        source: { kind: "registry", versionRequest: "1.0.0" },
        onProgress: () => undefined,
        recordVersionOverride: null,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
    });

    expect(downloads).toBe(0);
    expect(existsSync(stagingRootFor(ENV))).toBe(false);
  });

  it("orders a side-loaded install by its runtime version, not its label", async () => {
    await writeInstalled("local-host.tar.gz-2026-11-01T07-54-28-844Z", {
      runtimeVersion: "1.0.0",
      source: { kind: "local-file", value: "dl/host.tar.gz" },
    });
    mocks.registryClient = registryFor("1.0.0", () => undefined);

    const staged = await stageHostInstallSource({
      environment: ENV,
      source: { kind: "registry", versionRequest: "1.0.0" },
      onProgress: () => undefined,
      recordVersionOverride: null,
    });

    expect(staged.version).toBe("1.0.0");
  });

  it("with NO install record, refuses a registry source below the CLI's stamped supported host before any download or owned temp dir", async () => {
    // Seam: `config.supportedHostVersion` (config.ts), read through
    // `configuredSupportedHostVersion` (host/supported-host-version.ts);
    // host/__tests__/ensure.test.ts stamps it by assigning the field.
    config.supportedHostVersion = "2.0.0";
    let downloads = 0;
    mocks.registryClient = registryFor("1.0.0", () => {
      downloads += 1;
    });

    await expect(
      stageHostInstallSource({
        environment: ENV,
        source: { kind: "registry", versionRequest: "latest" },
        onProgress: () => undefined,
        recordVersionOverride: null,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UPDATE_NOT_NEWER,
    });

    expect(downloads).toBe(0);
    expect(existsSync(stagingRootFor(ENV))).toBe(false);
  });

  it("control: an unstamped build (supported host null) with no install record stages latest as before", async () => {
    config.supportedHostVersion = null;
    let downloads = 0;
    mocks.registryClient = registryFor("1.0.0", () => {
      downloads += 1;
    });

    const staged = await stageHostInstallSource({
      environment: ENV,
      source: { kind: "registry", versionRequest: "latest" },
      onProgress: () => undefined,
      recordVersionOverride: null,
    });

    expect(downloads).toBe(1);
    expect(staged.version).toBe("1.0.0");
  });

  it("control: with no install record the registry source stages as before", async () => {
    let downloads = 0;
    mocks.registryClient = registryFor("1.0.0", () => {
      downloads += 1;
    });

    const staged = await stageHostInstallSource({
      environment: ENV,
      source: { kind: "registry", versionRequest: "1.0.0" },
      onProgress: () => undefined,
      recordVersionOverride: null,
    });

    expect(downloads).toBe(1);
    expect(staged.version).toBe("1.0.0");
  });
});

describe("atomicSwap - swap-lock recovery", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-install-test-"));
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    mocks.forceUnlinkFailureForPath = null;
    mocks.forceRmFailureForPath = null;
    mocks.forceRenameFailureForDestination = null;
    mocks.forceRenameFailureForDestinationOnCall = null;
    mocks.forceRenameFailureForDestinationPrefix = null;
    mocks.forceRenameFailureCode = "EIO";
    mocks.forceRenameFailureUntilCall = null;
    mocks.renameCallCountByDestination.clear();
    setSwapRenameDelaysForTests(null);
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  async function installVersion(marker: string, version: string) {
    const sourceDir = join(sandboxRoot, `source-${marker}`);
    writeLocalHostSource(sourceDir, marker);
    return installHost({
      environment: ENV,
      source: { kind: "local-file", path: sourceDir },
      onProgress: () => {},
      lifecycle: null,
      recordVersionOverride: version,
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
    });
  }

  it("re-kills lingering slot processes between retryable aside-rename attempts and then succeeds", async () => {
    await installVersion("v1", "1.0.0");
    // The aside rename targets `install.old-<Date.now()>` - only the
    // prefix is predictable. Two EBUSY failures, then the rename goes
    // through: the shape of a lingering handle that a re-kill releases.
    mocks.forceRenameFailureForDestinationPrefix = `${installDirFor(ENV)}.old-`;
    mocks.forceRenameFailureCode = "EBUSY";
    mocks.forceRenameFailureUntilCall = 2;
    const kill = vi.fn(async () => {});

    const sourceDir = join(sandboxRoot, "source-v2");
    writeLocalHostSource(sourceDir, "v2");
    const { record } = await installHost({
      environment: ENV,
      source: { kind: "local-file", path: sourceDir },
      onProgress: () => {},
      lifecycle: {
        beforeSwap: async () => {},
        beforeSwapCommit: async () => {},
        afterSwap: async () => {},
        restartAfterAbortedSwap: async () => {},
        swapLockRecovery: {
          killLingeringProcesses: kill,
          describeLockHolders: async () => [],
        },
      },
      recordVersionOverride: "2.0.0",
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
    });

    expect(record.version).toBe("2.0.0");
    expect(kill).toHaveBeenCalledTimes(2);
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary-v2",
    );
  });

  it("wraps a stuck aside rename in a CliError naming the lock holders and leaves the previous install intact", async () => {
    await installVersion("v1", "1.0.0");
    // Default "EIO" fails the aside rename on the first attempt - the
    // exhausted-retries shape without the schedule's wall-clock cost.
    mocks.forceRenameFailureForDestinationPrefix = `${installDirFor(ENV)}.old-`;

    const sourceDir = join(sandboxRoot, "source-v2");
    writeLocalHostSource(sourceDir, "v2");
    let thrown: unknown;
    try {
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: sourceDir },
        onProgress: () => {},
        lifecycle: {
          beforeSwap: async () => {},
          beforeSwapCommit: async () => {},
          afterSwap: async () => {},
          restartAfterAbortedSwap: async () => {},
          swapLockRecovery: {
            killLingeringProcesses: async () => {},
            describeLockHolders: async () => [
              {
                pid: 4242,
                name: "claude.exe",
                executablePath: "C:\\clients\\claude.exe",
              },
            ],
          },
        },
        recordVersionOverride: "2.0.0",
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(CliError);
    const cliErr = thrown as CliError;
    expect(cliErr.code).toBe(CLI_ERROR_CODES.HOST_INSTALL_FAILED);
    expect(cliErr.message).toContain(
      "failed to move the previous install aside",
    );
    expect(cliErr.message).toContain(
      "processes still holding the install directory: pid 4242 (claude.exe) at C:\\clients\\claude.exe",
    );
    expect(cliErr.details?.lockHolders).toEqual([
      {
        pid: 4242,
        name: "claude.exe",
        executablePath: "C:\\clients\\claude.exe",
      },
    ]);
    // The aside rename is the FIRST move - nothing has been swapped, so
    // the previous install must still be fully in place.
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary-v1",
    );
  });

  it("names the lock holders when the swap-in rename fails too", async () => {
    await installVersion("v1", "1.0.0");
    mocks.forceRenameFailureForDestination = installDirFor(ENV);

    const sourceDir = join(sandboxRoot, "source-v2");
    writeLocalHostSource(sourceDir, "v2");
    let thrown: unknown;
    try {
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: sourceDir },
        onProgress: () => {},
        lifecycle: {
          beforeSwap: async () => {},
          beforeSwapCommit: async () => {},
          afterSwap: async () => {},
          restartAfterAbortedSwap: async () => {},
          swapLockRecovery: {
            killLingeringProcesses: async () => {},
            describeLockHolders: async () => [
              { pid: 77, name: null, executablePath: null },
            ],
          },
        },
        recordVersionOverride: "2.0.0",
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(CliError);
    const cliErr = thrown as CliError;
    expect(cliErr.code).toBe(CLI_ERROR_CODES.HOST_INSTALL_FAILED);
    expect(cliErr.message).toContain("failed to swap staging dir into place");
    expect(cliErr.message).toContain(
      "processes still holding the install directory: pid 77",
    );
    expect(cliErr.details?.lockHolders).toEqual([
      { pid: 77, name: null, executablePath: null },
    ]);
  });

  it("gives rollback the same verified retry schedule without re-killing from compensation", async () => {
    // CodeRabbit finding on PR #829: the restore rename (trash -> target,
    // the worst failure path - it runs when the swap-in itself already
    // failed, and its own failure leaves NO install dir at all) used the
    // plain `renameWithRetry` default (~2.5s) while a comment claimed it
    // "gets the same retry" as the forward renames. Rollback now shares the
    // bounded schedule and per-attempt verifier, but deliberately does not
    // re-kill: compensation may restore old bytes, never kill another process
    // on behalf of a stale forward transaction.
    // Both the swap-in and the restore target the SAME destination
    // (`target`), so one shared call-count gate drives both: calls 1-4
    // fail, call 5+ succeeds.
    //   - swap-in: 3 calls (attempt, retry, retry) against a 2-entry test
    //     schedule - exhausts and throws, invoking the kill hook twice.
    //   - restore: call 4 fails without a kill hook, call 5 succeeds.
    // The successful fifth call distinguishes the shared test schedule from
    // a one-shot restore; the kill count pins the no-destructive-compensation
    // invariant.
    await installVersion("v1", "1.0.0");
    setSwapRenameDelaysForTests([1, 1]);
    mocks.forceRenameFailureForDestination = installDirFor(ENV);
    mocks.forceRenameFailureCode = "EBUSY";
    mocks.forceRenameFailureUntilCall = 4;
    const killAfterRenameAttempts: number[] = [];
    const kill = vi.fn(async () => {
      killAfterRenameAttempts.push(
        mocks.renameCallCountByDestination.get(installDirFor(ENV)) ?? 0,
      );
    });

    const sourceDir = join(sandboxRoot, "source-v2");
    writeLocalHostSource(sourceDir, "v2");
    let thrown: unknown;
    try {
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: sourceDir },
        onProgress: () => {},
        lifecycle: {
          beforeSwap: async () => {},
          beforeSwapCommit: async () => {},
          afterSwap: async () => {},
          restartAfterAbortedSwap: async () => {},
          swapLockRecovery: {
            killLingeringProcesses: kill,
            describeLockHolders: async () => [],
          },
        },
        recordVersionOverride: "2.0.0",
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as CliError).message).toContain(
      "failed to swap staging dir into place",
    );
    // The forward swap re-kills after its first and second failed attempts.
    expect(killAfterRenameAttempts.filter((attempt) => attempt < 4)).toEqual([
      1, 2,
    ]);
    // Compensation may restore old bytes but must never kill another process
    // as part of a stale forward transaction. The restore's first failure is
    // destination attempt 4; no kill may occur at or after that boundary.
    expect(killAfterRenameAttempts.filter((attempt) => attempt >= 4)).toEqual(
      [],
    );
    expect(mocks.renameCallCountByDestination.get(installDirFor(ENV))).toBe(5);
    // The restore itself succeeded (on its 2nd call) - the previous
    // install is back in place rather than stranded as `install.old-*`.
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary-v1",
    );
  });

  it("gives an actionable fallback when EBUSY exhausts every retry and the scan names nothing", async () => {
    // The field cohort the scan is structurally blind to: a CWD-only
    // holder has no install path in its exe or command line, so the
    // re-kill runs on every retry, releases nothing, and the detail scan
    // comes back empty. The user must get told what actually unblocks
    // them instead of a bare errno. Production timing would sleep the
    // whole ~24s schedule here - inject a short one.
    await installVersion("v1", "1.0.0");
    setSwapRenameDelaysForTests([1, 1]);
    mocks.forceRenameFailureForDestinationPrefix = `${installDirFor(ENV)}.old-`;
    mocks.forceRenameFailureCode = "EBUSY";
    const kill = vi.fn(async () => {});

    const sourceDir = join(sandboxRoot, "source-v2");
    writeLocalHostSource(sourceDir, "v2");
    let thrown: unknown;
    try {
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: sourceDir },
        onProgress: () => {},
        lifecycle: {
          beforeSwap: async () => {},
          beforeSwapCommit: async () => {},
          afterSwap: async () => {},
          restartAfterAbortedSwap: async () => {},
          swapLockRecovery: {
            killLingeringProcesses: kill,
            describeLockHolders: async () => [],
          },
        },
        recordVersionOverride: "2.0.0",
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(CliError);
    const cliErr = thrown as CliError;
    expect(cliErr.code).toBe(CLI_ERROR_CODES.HOST_INSTALL_FAILED);
    // One re-kill per schedule entry - the retries genuinely ran.
    expect(kill).toHaveBeenCalledTimes(2);
    expect(cliErr.message).toContain(
      "no Traycer process matches the install directory",
    );
    expect(cliErr.message).toContain("restart Windows");
    expect(cliErr.details?.lockHolders).toEqual([]);
    // The previous install must survive the failed update untouched.
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary-v1",
    );
  });

  it("keeps the raw error unembellished for a non-lock failure code", async () => {
    // A genuine I/O failure is not lock contention - steering the user
    // toward "close the program holding it" there would be a lie.
    await installVersion("v1", "1.0.0");
    mocks.forceRenameFailureForDestinationPrefix = `${installDirFor(ENV)}.old-`;

    const sourceDir = join(sandboxRoot, "source-v2");
    writeLocalHostSource(sourceDir, "v2");
    let thrown: unknown;
    try {
      await installHost({
        environment: ENV,
        source: { kind: "local-file", path: sourceDir },
        onProgress: () => {},
        lifecycle: {
          beforeSwap: async () => {},
          beforeSwapCommit: async () => {},
          afterSwap: async () => {},
          restartAfterAbortedSwap: async () => {},
          swapLockRecovery: {
            killLingeringProcesses: async () => {},
            describeLockHolders: async () => [],
          },
        },
        recordVersionOverride: "2.0.0",
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as CliError).message).not.toContain(
      "another program is holding it open",
    );
  });
});

describe("swap rename schedule contract", () => {
  it("stays far above the default ~2.5s retry and is never truncated by its own ceiling", () => {
    // The whole point of the schedule is outlasting AV scans and orphan
    // handle release that the previous ~2.5s budget could not - pin the
    // floor so a refactor cannot quietly regress it. The ceiling exists
    // for slow RE-KILLS, so it must clear the sleep schedule itself with
    // room for healthy (couple-of-seconds) hook passes.
    const totalDelayMs = SWAP_RENAME_DELAYS_MS.reduce((sum, d) => sum + d, 0);
    expect(totalDelayMs).toBeGreaterThanOrEqual(20_000);
    expect(SWAP_RENAME_DELAYS_MS.length).toBeGreaterThanOrEqual(7);
    expect(SWAP_RENAME_MAX_TOTAL_MS).toBeGreaterThanOrEqual(totalDelayMs * 2);
  });
});

describe("commitHostInstallSource - reconcile runs BEFORE the commit (Finding 2)", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-install-test-"));
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    mocks.forceUnlinkFailureForPath = null;
    mocks.forceRmFailureForPath = null;
    mocks.forceRenameFailureForDestination = null;
    mocks.forceRenameFailureForDestinationOnCall = null;
    mocks.renameCallCountByDestination.clear();
    mocks.assertStoreFormatFloorAtCommitMock.mockReset();
    mocks.assertStoreFormatFloorAfterStopMock.mockReset();
    mocks.observeSwapQuiescenceMock.mockReset();
    mocks.onRename = null;
    unreadable.clear();
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  function seedRecoverableAside(version: string, suffix: string): string {
    // `install/` itself does NOT exist - only a valid `install.old-*`
    // aside does. `validateInstallAsideCandidate` requires `executablePath`
    // to resolve (relative to the FINAL install dir, not the aside's own
    // path) to a file that actually exists in the aside.
    const installDir = installDirFor(ENV);
    const asideDir = `${installDir}.old-${suffix}`;
    mkdirSync(asideDir, { recursive: true });
    writeFileSync(join(asideDir, "traycer-host"), `binary-${version}`);
    writeFileSync(
      join(asideDir, "install.json"),
      JSON.stringify({
        installId: `install-${version}`,
        version,
        runtimeVersion: null,
        platform: currentInstallPlatform(),
        arch: currentInstallArch(),
        installedAt: "2026-01-01T00:00:00.000Z",
        source: { kind: "local-file", value: version },
        archiveSha256: null,
        signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
        signatureKeyId: "local-file:unsigned",
        sizeBytes: 0,
        executablePath: join(installDir, "traycer-host"),
      }),
    );
    return asideDir;
  }

  function snapshotInstallArtifacts(): Record<string, string> {
    const state: Record<string, string> = {};
    const home = hostHomeFor(ENV);
    for (const name of readdirSync(home).filter(
      (entry) => entry === "install" || entry.startsWith("install."),
    )) {
      const path = join(home, name);
      state[`${name}/`] = "directory";
      for (const file of readdirSync(path)) {
        state[`${name}/${file}`] = readFileSync(join(path, file)).toString(
          "base64",
        );
      }
    }
    return state;
  }

  function runtime(): RuntimeContext {
    return {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: ENV,
      logger: noopLogger,
    };
  }

  function ensureOpts(fromPath: string): EnsureHostOptions {
    return {
      runtime: runtime(),
      versionRequest: null,
      fromPath,
      enableLinger: false,
      allowSelfInvocation: true,
      noServiceRegister: true,
      force: false,
      acceptStoreFormatLoss: false,
      yankLookup: null,
      keepInstalled: "preserve",
      onProgress: null,
      adoption: undefined,
      lifecycleOrigin: "desktop",
      beforeMutate: null,
      beforeLifecycleMutation: null,
    };
  }

  async function ensureFromNewerBuild(): Promise<HostEnsureResult> {
    const source = freshStagedSource("2.0.0");
    const previousVersion = config.version;
    config.version = "2.0.0";
    try {
      return await ensureHost(ensureOpts(source.stagingDir));
    } finally {
      config.version = previousVersion;
    }
  }

  function freshStagedSource(version: string): StagedHostInstallSource {
    const stagingDir = join(sandboxRoot, `fresh-staged-${version}`);
    writeLocalHostSource(stagingDir, version);
    const executablePath = join(stagingDir, "traycer-host");
    return {
      stagingDir,
      archivePath: join(stagingDir, "archive.tar.gz"),
      archiveIsTemporary: false,
      acquiredFromLocalSource: true,
      executablePath,
      executableSha256: createHash("sha256")
        .update(readFileSync(executablePath))
        .digest("hex"),
      version,
      runtimeVersion: null,
      source: { kind: "local-file", value: stagingDir },
      archiveSha256: null,
      signatureVerifiedAt: new Date().toISOString(),
      signatureKeyId: "local-file:unsigned",
      sizeBytes: 0,
      targetRegistryEntry: null,
    };
  }

  // An aside whose record attests to its executable, which cannot be read.
  function seedUnreadableAside(): string {
    const asideDir = seedRecoverableAside("1.0.0", "1000");
    const recordPath = join(asideDir, "install.json");
    writeFileSync(
      recordPath,
      JSON.stringify({
        ...JSON.parse(readFileSync(recordPath, "utf8")),
        executableSha256: "a".repeat(64),
      }),
    );
    unreadable.add(join(asideDir, "traycer-host"));
    return asideDir;
  }

  // `install/` with its record and no executable.
  function seedDamagedInstall(): void {
    const asideDir = seedRecoverableAside("2.0.0", "1000");
    rmSync(join(asideDir, "traycer-host"));
    renameSync(asideDir, installDirFor(ENV));
  }

  it("keeps an unreadable earlier install through a swap that fails over a damaged install/", async () => {
    seedDamagedInstall();
    const aside = seedUnreadableAside();
    const installDir = installDirFor(ENV);
    const dead = `${installDir}.dead-500`;
    mkdirSync(dead);
    const atSwapRenames: { dead: boolean; aside: boolean }[] = [];
    mocks.onRename = (to) => {
      if (to === installDir || to.startsWith(`${installDir}.old-`)) {
        atSwapRenames.push({
          dead: existsSync(dead),
          aside: existsSync(aside),
        });
      }
    };
    // The swap-in fails; the rollback after it goes through.
    mocks.forceRenameFailureForDestination = installDir;
    mocks.forceRenameFailureForDestinationOnCall = 1;

    await expect(
      commitHostInstallSource({
        freshWindowsSlot: false,
        environment: ENV,
        staged: freshStagedSource("3.0.0"),
        onProgress: () => {},
        lifecycle: null,
        onWillSwap: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
        onSwapCommitted: null,
      }),
    ).rejects.toMatchObject({ code: "E_HOST_INSTALL_FAILED" });

    // The move aside and the rollback; the swap-in was refused.
    expect(atSwapRenames).toEqual([
      { dead: false, aside: true },
      { dead: false, aside: true },
    ]);
    expect(existsSync(aside)).toBe(true);
    expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
  });

  // No reconcile around this call, so only the swap itself can drop them.
  it.each(["damaged", "missing"])(
    "drops an unreadable earlier install once the new one is in place, over a %s install/",
    async (state) => {
      if (state === "damaged") seedDamagedInstall();
      seedUnreadableAside();
      const staged = freshStagedSource("3.0.0");

      await commitInstallFromSource({
        freshWindowsSlot: false,
        environment: ENV,
        sourceDir: staged.stagingDir,
        executablePath: staged.executablePath,
        version: staged.version,
        runtimeVersion: null,
        acquiredFromLocalSource: true,
        source: staged.source,
        archiveSha256: null,
        signatureVerifiedAt: staged.signatureVerifiedAt,
        signatureKeyId: staged.signatureKeyId,
        sizeBytes: 0,
        onProgress: () => {},
        lifecycle: null,
        onSwapCommitted: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
        onCommitted: () => {},
      });

      expect((await readHostInstallRecord(ENV))?.version).toBe("3.0.0");
      expect(
        readdirSync(hostHomeFor(ENV)).filter((name) =>
          name.startsWith("install.old-"),
        ),
      ).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "real ensure preserves a recoverable prior install instead of replacing it with a newer source",
    async () => {
      const aside = seedRecoverableAside("1.0.0", "1000");
      const result = await ensureFromNewerBuild();

      expect(result.version).toBe("1.0.0");
      expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
      expect(
        readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8"),
      ).toBe("binary-1.0.0");
      expect(existsSync(aside)).toBe(false);
    },
  );

  it
    .skipIf(process.platform === "win32")
    .each(["damaged", "unreadable"] as const)(
    "real ensure refuses a %s aside instead of treating it as an empty first install",
    async (kind) => {
      const aside =
        kind === "damaged"
          ? seedRecoverableAside("1.0.0", "1000")
          : seedUnreadableAside();
      if (kind === "damaged")
        writeFileSync(join(aside, "install.json"), "{broken");
      await expect(ensureFromNewerBuild()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
      });
      expect(existsSync(installDirFor(ENV))).toBe(false);
      expect(existsSync(aside)).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")(
    "real ensure bootstraps a genuinely empty preserve-mode install",
    async () => {
      const result = await ensureFromNewerBuild();

      expect(result.version).toBe("2.0.0");
      expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
    },
  );

  it.skipIf(process.platform === "win32")(
    "preserve ensure refuses a newer whole aside when the known installed version has lost its executable, on consecutive attempts",
    async () => {
      const knownInstall = seedRecoverableAside("1.0.0", "0000");
      const installDir = installDirFor(ENV);
      renameSync(knownInstall, installDir);
      rmSync(join(installDir, "traycer-host"));
      seedRecoverableAside("2.0.0", "2000");
      const before = snapshotInstallArtifacts();

      for (let attempt = 0; attempt < 2; attempt += 1) {
        await expect(ensureFromNewerBuild()).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
        });
        expect(snapshotInstallArtifacts()).toEqual(before);
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "preserve ensure keeps unreadable newest evidence and refuses an older whole aside on consecutive attempts",
    async () => {
      seedRecoverableAside("1.0.0", "0001");
      seedUnreadableAside();
      const before = snapshotInstallArtifacts();

      for (let attempt = 0; attempt < 2; attempt += 1) {
        await expect(ensureFromNewerBuild()).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
        });
        expect(snapshotInstallArtifacts()).toEqual(before);
      }
    },
  );

  it("restores a missing install/ from its .old-* aside before the swap, so a later swap failure still leaves an install", async () => {
    seedRecoverableAside("1.0.0", "1000");
    expect(existsSync(installDirFor(ENV))).toBe(false);

    // Let the reconcile's restore through and fail the swap-in after it.
    // Without the reconcile first there is only one rename onto `install/`,
    // and nothing to roll back to if it fails.
    mocks.forceRenameFailureForDestination = installDirFor(ENV);
    mocks.forceRenameFailureForDestinationOnCall = 2;

    await expect(
      commitHostInstallSource({
        freshWindowsSlot: false,
        environment: ENV,
        staged: freshStagedSource("2.0.0"),
        onProgress: () => {},
        lifecycle: null,
        onWillSwap: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
        onSwapCommitted: null,
      }),
    ).rejects.toThrow();

    // With reconcile running first, `install/` already existed (restored
    // from the aside) when atomicSwap ran, so `targetExists === true`
    // meant the failed swap-in (call 2) triggered atomicSwap's own
    // rollback (`renameWithRetry(trash, target)`) - the recovered v1.0.0
    // install survives rather than being lost.
    expect(existsSync(installDirFor(ENV))).toBe(true);
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary-1.0.0",
    );
    const record = await readHostInstallRecord(ENV);
    expect(record?.version).toBe("1.0.0");
  });

  it.each(["empty", "stage file", "sidecar directory"])(
    "installs a fresh source with the stage slot in state %s",
    async (slot) => {
      if (slot !== "empty") {
        seedDamagedInstall();
        const dir = join(hostHomeFor(ENV), "staged");
        if (slot === "stage file") writeFileSync(dir, "not a directory");
        else mkdirSync(join(dir, "staged.json"), { recursive: true });
      }
      const result = await commitHostInstallSource({
        freshWindowsSlot: false,
        environment: ENV,
        staged: freshStagedSource("2.0.0"),
        onProgress: () => {},
        lifecycle: null,
        onWillSwap: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
        onSwapCommitted: null,
      });

      expect(result.record.version).toBe("2.0.0");
      expect(
        readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8"),
      ).toBe("binary-2.0.0");
    },
  );

  it("cleans the staged source when pre-commit reconciliation throws", async () => {
    // A present but malformed install record makes the first reconcile throw
    // before `commitInstallFromSource` begins. The staged tree still belongs
    // to this call and must be cleaned by commitHostInstallSource's finally.
    mkdirSync(installDirFor(ENV), { recursive: true });
    writeFileSync(join(installDirFor(ENV), "install.json"), "not-json");
    const staged = freshStagedSource("2.0.0");

    await expect(
      commitHostInstallSource({
        freshWindowsSlot: false,
        environment: ENV,
        staged,
        onProgress: () => {},
        lifecycle: null,
        onWillSwap: null,
        storeFormatFloor: ungatedStoreFormatFloorEvidence(
          "host install",
          false,
        ),
        onSwapCommitted: null,
      }),
    ).rejects.toMatchObject({ code: "E_HOST_INSTALL_RECORD_INVALID" });

    expect(existsSync(staged.stagingDir)).toBe(false);
  });

  // Change 12 (fixup ticket): `cleanupStagingArtifacts`'s finally-block
  // cleanup used to let a rejecting `verifyMutationCapability` throw
  // straight out of `discardStagedHostInstallSource`/`commitHostInstallSource`'s
  // `finally` - which, from a REAL `finally`, replaces whatever the caller
  // was already returning or throwing. Best-effort cleanup losing its
  // capability must degrade to "leave the leftovers for the next admitted
  // run's sweep", never surface as this call's own failure.
  it("discardStagedHostInstallSource does not throw when verifyMutationCapability rejects during cleanup, and leaves the staging dir for a later sweep", async () => {
    const staged = freshStagedSource("2.0.0");
    expect(existsSync(staged.stagingDir)).toBe(true);

    await expect(
      discardStagedHostInstallSource(ENV, staged, async () => {
        throw new Error("mutation capability lost mid-cleanup");
      }),
    ).resolves.toBeUndefined();

    // The capability loss skipped the destructive removal rather than
    // throwing through it - the staged tree is still on disk for the next
    // admitted run to sweep.
    expect(existsSync(staged.stagingDir)).toBe(true);
  });
});
