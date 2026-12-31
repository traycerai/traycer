import { createHash } from "node:crypto";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataRootResolution } from "@traycer/protocol/config/data-root";
import type { HostStartAdoptionPublisher } from "../../host/host-start-adoption";
import { CLI_ERROR_CODES } from "../../runner/errors";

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

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const mocks = vi.hoisted(() => ({
  platformOverride: null as "win32" | null,
  busyOverride: null as "busy" | null,
  // Runs inside the busy check: after the reconcile, before the commit path.
  onBusyCheck: null as (() => void) | null,
  readHostPidMetadata: vi.fn(
    async (): Promise<
      import("../../host/pid-metadata").HostPidMetadata | null
    > => null,
  ),
  lifecycleCalls: [] as Array<{
    bootstrap: unknown;
    force: boolean;
    shutdown?: unknown;
    reportPostSwapDeferralInResult?: true;
  }>,
  // What `applyHost` handed the lifecycle as its pre-stop boundary, so a
  // pin can assert the SAME function reaches both actuators.
  lifecycleStopHooks: [] as Array<(() => void) | null>,
  lifecycleBeforeSwapShouldThrow: false,
  lifecyclePostSwapAction: "restart" as
    | "restart"
    | "start"
    | "install"
    | "none",
  lifecyclePostSwapError: null as string | null,
  lifecyclePostSwapFailure: null as {
    readonly error: Error;
    readonly code: string;
  } | null,
  // `vi.mock` factories are hoisted above this file's own top-level `let
  // sandboxRoot` - a direct reference there hits a TDZ `ReferenceError`,
  // so the live sandbox value has to live in this hoisted object instead.
  sandboxHome: "",
  // Cross-mock ordering timeline for the `onWillCommitStaged` placement
  // pins below: `assertHostNotBusy` and `createServiceInstallLifecycle`
  // (whose construction is `applyHost`'s first commit-path step after the
  // hook) both push into this SHARED array, alongside the hook itself, so
  // a single assertion can pin the hook strictly between the busy check
  // and the commit machinery.
  callOrder: [] as string[],
  // Counts calls into the mocked `requireCliUpdateMutationCapability` below
  // - proof that a test went through the real `applyHostWithAttempt`
  // wrapper (`host/update-mutation.ts`), not a bypassed `applyHost` call.
  verifyCapabilityCalls: 0,
  // Whatever `apply.ts` handed the lifecycle through
  // `setHostStartAdoptionPublisher`. Non-null only when the caller supplied
  // a publisher at all, which is exactly what the contender wrapper does
  // and a direct `applyHost` call does not.
  hostStartAdoptionPublisher: null as HostStartAdoptionPublisher | null,
  assertHostStoreFormatFloorMock: vi.fn(),
  serviceManagerMayRespawnMock: vi.fn(),
}));

// What the volume says is free; `null` leaves the real answer.
const diskMock = vi.hoisted(() => ({ freeBytes: null as number | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    statfs: async (path: string) =>
      diskMock.freeBytes === null
        ? actual.statfs(path)
        : { bavail: diskMock.freeBytes, bsize: 1 },
  };
});

vi.mock("../../host/pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/pid-metadata")>()),
  readHostPidMetadata: mocks.readHostPidMetadata,
  publishedHostProcessGoneAsync: async () => false,
}));

// `store/paths` computes `TRAYCER_HOME` from `os.homedir()` once at module
// load - any export the `store/paths` mock below leaves un-overridden
// would otherwise resolve against the REAL production `~/.traycer`, not
// this sandbox. `homedir` redirects `vi.importActual`'s fresh module
// evaluation to the sandbox (falling back to the real tmpdir, never the
// real home, before the first `beforeEach` has set `sandboxRoot`).
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    platform: () => mocks.platformOverride ?? actual.platform(),
    homedir: () => mocks.sandboxHome || actual.tmpdir(),
  };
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
// now" arms - unmocked, this suite reads the developer's OWN launchd/systemd
// state, and on a machine with a loaded, crash-throttled Traycer agent that
// refuses every commit this file drives. `false` keeps the existing fixtures
// clearing as an ordinary quiescent machine would.
vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    serviceManagerMayRespawn: (
      ...callArgs: Parameters<typeof actual.serviceManagerMayRespawn>
    ) => mocks.serviceManagerMayRespawnMock(...callArgs),
  };
});
mocks.serviceManagerMayRespawnMock.mockResolvedValue(false);

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async () => {
    mocks.callOrder.push("busy-check");
    mocks.onBusyCheck?.();
    if (mocks.busyOverride === "busy") {
      throw Object.assign(new Error("host is busy"), { code: "E_HOST_BUSY" });
    }
  },
}));

// Real by default - the sandboxed `hostHomeDir` above points it at an empty
// temp tree, which the floor clears unconditionally, so every existing test
// here runs the genuine gate. Only the one test proving "the gate runs BEFORE
// the busy check" configures a rejection.
vi.mock("../../host/store-format-floor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/store-format-floor")>();
  return {
    ...actual,
    assertHostStoreFormatFloor: async (
      ...callArgs: Parameters<typeof actual.assertHostStoreFormatFloor>
    ) => {
      if (mocks.assertHostStoreFormatFloorMock.getMockImplementation()) {
        return mocks.assertHostStoreFormatFloorMock(...callArgs);
      }
      // No override configured: still record the call (for the ordering/
      // operand assertions) but delegate to the real gate.
      mocks.assertHostStoreFormatFloorMock(...callArgs);
      return actual.assertHostStoreFormatFloor(...callArgs);
    },
  };
});

vi.mock("../../service/install-lifecycle", () => ({
  createServiceInstallLifecycle: (options: {
    bootstrap: unknown;
    force: boolean;
    shutdown?: unknown;
    reportPostSwapDeferralInResult?: true;
    onWillStopHost: (() => void) | null;
    hooks: {
      beforeSwapCommit: () => Promise<void>;
      afterSwap: () => Promise<void>;
    };
  }) => {
    mocks.callOrder.push("lifecycle-created");
    mocks.lifecycleCalls.push({
      bootstrap: options.bootstrap,
      force: options.force,
      ...(options.shutdown === undefined ? {} : { shutdown: options.shutdown }),
      ...(options.reportPostSwapDeferralInResult === true
        ? { reportPostSwapDeferralInResult: true }
        : {}),
    });
    mocks.lifecycleStopHooks.push(options.onWillStopHost);
    const state = {
      priorState: "running" as const,
      stoppedBeforeSwap: false,
      postSwapAction: "none" as "restart" | "start" | "install" | "none",
      postSwapError: null as string | null,
      postSwapDeferred: undefined as true | undefined,
      postSwapWarning: null,
    };
    return {
      state,
      lifecycle: {
        // Present so `apply.ts`'s optional-chained
        // `setHostStartAdoptionPublisher?.(...)` is a real call rather than
        // a silent no-op - without it the wrapper's adoption wiring is
        // unobservable from this suite. Recording only; the four
        // `onWillCommitStaged` pins call `applyHost` directly, pass no
        // publisher, and therefore never reach this.
        setHostStartAdoptionPublisher: (
          publish: HostStartAdoptionPublisher,
        ) => {
          mocks.hostStartAdoptionPublisher = publish;
        },
        beforeSwap: async () => {
          if (mocks.lifecycleBeforeSwapShouldThrow) {
            throw new Error("simulated stop failure");
          }
          state.stoppedBeforeSwap = true;
        },
        // Forwarded exactly as the real `createServiceInstallLifecycle`
        // does, so the barrier pins observe the production call sites in
        // `commitInstallFromSource` rather than this stub's own bookkeeping.
        beforeSwapCommit: () => options.hooks.beforeSwapCommit(),
        afterSwap: async () => {
          // At the TOP, as the real lifecycle runs it.
          await options.hooks.afterSwap();
          const postSwapFailure = mocks.lifecyclePostSwapFailure;
          if (postSwapFailure !== null) {
            if (
              options.reportPostSwapDeferralInResult === true &&
              postSwapFailure.code === CLI_ERROR_CODES.HOST_BUSY
            ) {
              state.postSwapError = postSwapFailure.error.message;
              state.postSwapDeferred = true;
              return;
            }
            throw postSwapFailure.error;
          }
          state.postSwapAction = mocks.lifecyclePostSwapAction;
          state.postSwapError = mocks.lifecyclePostSwapError;
        },
        swapLockRecovery: null,
      },
    };
  },
}));

// `applyHostWithAttempt` (the real `host/update-mutation.ts` wrapper) checks
// a live `UpdateMutationCapability` through this function - a brand only its
// own module can mint, so a plain test-authored object literal cannot pass
// the real check. Stubbing this one function (and nothing else in the
// module - the executor facades, adoption helpers, etc. are untouched) lets
// the wrapper-level describe block below exercise the REAL
// `applyHostWithAttempt` -> `applyHost` call path with a fake capability,
// without rebuilding the lock/contender machinery `update-contender.ts`
// exists to own.
vi.mock("../../host/update-contender", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/update-contender")>();
  return {
    ...actual,
    requireCliUpdateMutationCapability: async (): Promise<void> => {
      mocks.verifyCapabilityCalls += 1;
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
  };
});

import { applyHost as applyHostWithAuthority } from "../apply";
import {
  currentInstallArch,
  currentInstallPlatform,
  NO_INSTALL_PHASE_HOOKS,
  type InstallPhaseHooks,
} from "../install";
import { config } from "../../config";
import { makeMldsaKey } from "../../registry/__tests__/mldsa-test-helpers";
import { applyHostWithAttempt } from "../../host/update-mutation";
import type { WithCliUpdateContenderOptions } from "../../host/update-contender";
import type { UpdateMutationCapability } from "@traycer-clients/shared/host-update";
import { readHostInstallRecord } from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  writeHostStagedRecordAt,
  type HostStagedRecord,
} from "../../manifest/host-staged";
import { writeHostInstallRecord } from "../../manifest/host-install";
import type { HostInstallRecord } from "../../manifest/host-install";
import { EPIC_STATE_DIRNAME } from "../../host/chat-store-survey";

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

const testMutationVerifier = async (): Promise<void> => undefined;
type ApplyOptions = Parameters<typeof applyHostWithAuthority>[0];
// The fields every call must state in production default to their "not
// tracking / not pinning" values here: a test that pins one passes it.
type ApplyDefaultedOptions =
  | "verifyMutationCapability"
  | "expectedStagedVersion"
  | "onWillCommitStaged"
  | "onWillDisruptHost"
  | "hooks"
  | "acceptStoreFormatLoss"
  | "lifecycleOrigin";
const applyHost = (
  options: Omit<ApplyOptions, ApplyDefaultedOptions> &
    Partial<Pick<ApplyOptions, ApplyDefaultedOptions>>,
) =>
  applyHostWithAuthority({
    ...options,
    verifyMutationCapability:
      options.verifyMutationCapability ?? testMutationVerifier,
    expectedStagedVersion: options.expectedStagedVersion ?? null,
    onWillCommitStaged: options.onWillCommitStaged ?? null,
    onWillDisruptHost: options.onWillDisruptHost ?? null,
    hooks: options.hooks ?? NO_INSTALL_PHASE_HOOKS,
    acceptStoreFormatLoss: options.acceptStoreFormatLoss ?? false,
    lifecycleOrigin: options.lifecycleOrigin ?? "terminal",
  });

const ENV: Environment = "production";

async function writeInstall(
  version: string,
  overrides: Partial<HostInstallRecord>,
): Promise<HostInstallRecord> {
  const installDir = installDirFor(ENV);
  mkdirSync(installDir, { recursive: true });
  const executablePath = join(installDir, "traycer-host");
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

async function writeStaged(
  version: string,
  overrides: Partial<HostStagedRecord>,
): Promise<HostStagedRecord> {
  const stagedDir = stagedDirFor(ENV);
  mkdirSync(stagedDir, { recursive: true });
  const executableRelPath = "traycer-host";
  writeFileSync(join(stagedDir, executableRelPath), "binary");
  const record: HostStagedRecord = {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: overrides.stageId ?? "test-stage-id",
    version,
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: 1,
    source: { kind: "registry", value: version },
    signatureKeyId: "test-key",
    signatureVerifiedAt: new Date().toISOString(),
    executablePath: executableRelPath,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    executableSha256: null,
    ...overrides,
  };
  await writeHostStagedRecordAt(stagedDir, record);
  return record;
}

describe("applyHost", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-apply-test-"));
    mocks.sandboxHome = sandboxRoot;
  });

  afterEach(() => {
    mocks.platformOverride = null;
    mocks.busyOverride = null;
    mocks.onBusyCheck = null;
    mocks.lifecycleCalls = [];
    mocks.lifecycleBeforeSwapShouldThrow = false;
    mocks.lifecyclePostSwapAction = "restart";
    mocks.lifecyclePostSwapError = null;
    mocks.lifecyclePostSwapFailure = null;
    mocks.callOrder = [];
    mocks.lifecycleStopHooks = [];
    mocks.verifyCapabilityCalls = 0;
    mocks.hostStartAdoptionPublisher = null;
    mocks.assertHostStoreFormatFloorMock.mockReset();
    diskMock.freeBytes = null;
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  // A stage of a 100 MB download needs 125 MB to take over, and 625 MB for a
  // whole new try.
  describe("on a disk that filled up after the update was prepared", () => {
    const ARCHIVE_BYTES = 100_000_000;

    function fileBytes(dir: string): Record<string, string> {
      return Object.fromEntries(
        readdirSync(dir).map((name) => [
          name,
          readFileSync(join(dir, name)).toString("base64"),
        ]),
      );
    }

    async function applyStaged(
      onWillCommitStaged: (stagedVersion: string) => Promise<void>,
    ) {
      return applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
        onWillCommitStaged,
      });
    }

    it("refuses with the host still running, and removes only the prepared update", async () => {
      await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", { sizeBytes: ARCHIVE_BYTES });
      const running = fileBytes(installDirFor(ENV));
      // An earlier install, put there once the reconcile has had its turn: it
      // drops those beside a complete install itself.
      const older = `${installDirFor(ENV)}.old-1000`;
      const olderFiles = {
        "install.json": "older record",
        "traycer-host": "older binary",
      };
      mocks.onBusyCheck = () => {
        mkdirSync(older);
        for (const [name, content] of Object.entries(olderFiles)) {
          writeFileSync(join(older, name), content);
        }
      };
      diskMock.freeBytes = 100_000_000;
      const onWillCommitStaged = vi.fn(async () => undefined);

      await expect(applyStaged(onWillCommitStaged)).rejects.toMatchObject({
        code: "E_HOST_DISK_FULL",
        message: "Not enough disk space. Free up at least 530 MB.",
      });

      expect(onWillCommitStaged).not.toHaveBeenCalled();
      // Stopping the host and swapping both go through the lifecycle.
      expect(mocks.lifecycleCalls).toHaveLength(0);
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
      expect(fileBytes(installDirFor(ENV))).toEqual(running);
      expect(fileBytes(older)).toEqual(
        Object.fromEntries(
          Object.entries(olderFiles).map(([name, content]) => [
            name,
            Buffer.from(content).toString("base64"),
          ]),
        ),
      );
    });

    it.each([
      { freeBytes: 124_999_999, outcome: "refuses", version: "1.0.0" },
      { freeBytes: 125_000_000, outcome: "switches", version: "2.0.0" },
    ])(
      "$outcome with $freeBytes bytes free",
      async ({ freeBytes, version }) => {
        await writeInstall("1.0.0", {});
        await writeStaged("2.0.0", { sizeBytes: ARCHIVE_BYTES });
        diskMock.freeBytes = freeBytes;

        await applyStaged(async () => undefined).catch((err: unknown) => {
          expect(err).toMatchObject({ code: "E_HOST_DISK_FULL" });
        });

        expect((await readHostInstallRecord(ENV))?.version).toBe(version);
      },
    );
  });

  describe("with the checksum its program was staged with", () => {
    const attested = createHash("sha256").update("binary").digest("hex");

    async function applyStaged(
      onWillCommitStaged: (stagedVersion: string) => Promise<void>,
    ) {
      return applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
        onWillCommitStaged,
      });
    }

    it("refuses a program that has changed since, with the host still running, and removes the update", async () => {
      const installed = await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", { executableSha256: attested });
      writeFileSync(join(stagedDirFor(ENV), "traycer-host"), "binarz");
      const onWillCommitStaged = vi.fn(async () => undefined);

      await expect(applyStaged(onWillCommitStaged)).rejects.toMatchObject({
        code: "E_HOST_INSTALL_FAILED",
        message: expect.stringContaining("'traycer-host'"),
      });

      expect(onWillCommitStaged).not.toHaveBeenCalled();
      expect(mocks.lifecycleCalls).toHaveLength(0);
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
      expect(await readHostInstallRecord(ENV)).toEqual(installed);
    });

    it("installs with that checksum, not with one of what the disk holds by then", async () => {
      await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", { executableSha256: attested });

      await applyStaged(async () => {
        writeFileSync(join(stagedDirFor(ENV), "traycer-host"), "binarz");
      });

      expect(await readHostInstallRecord(ENV)).toMatchObject({
        version: "2.0.0",
        executableSha256: attested,
      });
    });
  });

  it("no-ops when nothing is staged", async () => {
    await writeInstall("1.0.0", {});

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result).toEqual({ outcome: "no-op", installedVersion: "1.0.0" });
    expect(mocks.lifecycleCalls).toHaveLength(0);
  });

  it.each([
    ["does not commit", true, "no-op", "1.0.0"],
    ["commits as before", false, "applied", "2.0.0"],
  ])(
    "%s a stage without countersignature evidence (key baked: %s)",
    async (_name, baked, outcome, installedVersion) => {
      const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
      config.hostTrustedMldsaPubkeys = baked
        ? [makeMldsaKey().publicKeyText]
        : [];
      try {
        await writeInstall("1.0.0", {});
        await writeStaged("2.0.0", {});

        const result = await applyHost({
          environment: ENV,
          command: "host apply",
          force: false,
          noService: false,
          expectedStageFingerprint: null,
          onProgress: () => {},
        });

        expect(result.outcome).toBe(outcome);
        expect((await readHostInstallRecord(ENV))?.version).toBe(
          installedVersion,
        );
        expect(mocks.lifecycleCalls).toHaveLength(baked ? 0 : 1);
      } finally {
        config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
      }
    },
  );

  // chmod cannot make a file unreadable to root, nor on Windows.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0).each([
    ["unpinned", null],
    ["pinned to that stage", "test-stage-id"],
  ])(
    "refuses to apply (%s) of a stage whose countersignature evidence cannot be read",
    async (_name, expectedStageFingerprint) => {
      const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
      config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
      try {
        await writeInstall("1.0.0", {});
        const record = await writeStaged("2.0.0", {});
        const evidencePath = join(stagedDirFor(ENV), "staged.mldsa.json");
        writeFileSync(
          evidencePath,
          JSON.stringify({
            stageId: record.stageId,
            archiveSha256: record.archiveSha256,
          }),
          { mode: 0o000 },
        );

        await expect(
          applyHost({
            environment: ENV,
            command: "host apply",
            force: false,
            noService: false,
            expectedStageFingerprint,
            onProgress: () => {},
          }),
        ).rejects.toMatchObject({ code: "E_HOST_INSTALL_RECORD_INVALID" });

        expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
        expect(mocks.lifecycleCalls).toHaveLength(0);
        expect(existsSync(evidencePath)).toBe(true);
      } finally {
        config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
      }
    },
  );

  it("consults the store-format floor BEFORE the busy check, and refuses without ever probing busy when the floor refuses - even with force: true", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("1.2.0", {});
    mocks.assertHostStoreFormatFloorMock.mockRejectedValue(
      Object.assign(new Error("host apply: refusing to install host 1.2.0"), {
        code: "E_HOST_STORE_FORMAT_FLOOR",
      }),
    );

    await expect(
      applyHost({
        environment: ENV,
        command: "host apply",
        force: true,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      }),
    ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

    expect(mocks.assertHostStoreFormatFloorMock).toHaveBeenCalledTimes(1);
    expect(
      mocks.assertHostStoreFormatFloorMock.mock.calls[0]?.[0],
    ).toMatchObject({
      targetVersion: "1.2.0",
      site: "host apply",
    });
    // `--force` bypasses the busy PROBE, never the floor - "busy-check"
    // must not appear in the order at all.
    expect(mocks.callOrder).not.toContain("busy-check");
    expect(mocks.lifecycleCalls).toHaveLength(0);
  });

  describe("targetVersion resolution at the staged-apply gate - the floor runs genuinely, not mocked", () => {
    // Unlike `host install --from` (Task C, `install.test.ts`),
    // `HostStagedRecord.version` is schema-validated as strict SemVer
    // (`hostStagedRecordSchema` in `@traycer/protocol/config/installation-records`
    // - `readTolerantRecord` silently discards anything that fails it, which
    // is why a `local-<basename>-<timestamp>` staged record reads back as
    // "nothing staged" rather than as a stage to judge). So the on-disk
    // `staged/` promotion path this describe block exercises can never carry
    // the exact synthetic string `host install --from` produces - only
    // `commitInstallFromSource`'s direct callers can. What IS reachable, and
    // what these tests pin instead, is `apply.ts`'s own wiring of
    // `storeFormatFloorBuildVersion(staged.runtimeVersion, staged.version)`:
    // a staged record's own declared runtime stamp must be the version the
    // gate judges, not the record's `version` field, whenever the two
    // diverge.
    it("judges by staged.runtimeVersion, not staged.version, when they diverge - falsified by a silent clear if the wiring regresses", async () => {
      await writeInstall("1.3.0-rc.4", {});
      // If `apply.ts` judged `staged.version` ("1.4.0" - an upgrade, chatDb
      // 9) instead of `runtimeVersion` ("1.2.0" - a downgrade, chatDb 8),
      // this would resolve silently with no error at all: 1.4.0 clears
      // WITHOUT even walking disk (`storeFloorClearedByFormats`), so a
      // wiring regression here does not merely pick the wrong message - it
      // stops refusing altogether.
      await writeStaged("1.4.0", { runtimeVersion: "1.2.0" });
      await writeStampedChatDbFor(ENV, "epic-on-disk", 9);
      const onWillCommitStaged = vi.fn(async () => undefined);

      await expect(
        applyHost({
          environment: ENV,
          command: "host apply",
          force: false,
          noService: false,
          expectedStageFingerprint: null,
          onProgress: () => {},
          onWillCommitStaged,
        }),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

      expect(
        mocks.assertHostStoreFormatFloorMock.mock.calls[0]?.[0],
      ).toMatchObject({ targetVersion: "1.2.0", site: "host apply" });
      expect(onWillCommitStaged).not.toHaveBeenCalled();
      expect(mocks.callOrder).not.toContain("busy-check");
      expect(mocks.lifecycleCalls).toHaveLength(0);
    });

    it("evaluates a staged registry build whose stamp disagrees with its catalog version", async () => {
      // Both strings sort above the install, so the version shortcut would
      // stand aside. Nothing places the stamp, and a store is on disk.
      await writeInstall("1.3.0-rc.4", {});
      await writeStaged("1.4.0", { runtimeVersion: "1.5.0" });
      await writeStampedChatDbFor(ENV, "epic-on-disk", 9);

      await expect(
        applyHost({
          environment: ENV,
          command: "host apply",
          force: false,
          noService: false,
          expectedStageFingerprint: null,
          onProgress: () => {},
        }),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

      // The commit tail repeats the identity test, so this gate's own answer
      // shows in where it refuses: before the busy gate.
      expect(mocks.callOrder).not.toContain("busy-check");
    });

    it("evaluates a staged registry build over a side-load, whose version is no identity", async () => {
      await writeInstall("local-host-20261017", {
        runtimeVersion: "1.5.2",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
      });
      await writeStaged("1.5.9", { runtimeVersion: "1.5.9" });
      await writeStampedChatDbFor(ENV, "epic-on-disk", 22);

      await expect(
        applyHost({
          environment: ENV,
          command: "host apply",
          force: false,
          noService: false,
          expectedStageFingerprint: null,
          onProgress: () => {},
        }),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

      expect(mocks.callOrder).not.toContain("busy-check");
    });

    it("judges a staged registry build by its catalog version when its stamp is off the ladder", async () => {
      await writeInstall("local-host-20261017", {
        runtimeVersion: "1.5.2",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
      });
      await writeStaged("1.5.1", {
        runtimeVersion: "staging.1783550586518.bb8c937d9",
      });
      await writeStampedChatDbFor(ENV, "epic-on-disk", 22);

      await expect(
        applyHost({
          environment: ENV,
          command: "host apply",
          force: false,
          noService: false,
          expectedStageFingerprint: null,
          onProgress: () => {},
        }),
      ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

      expect(mocks.callOrder).not.toContain("busy-check");
    });

    it("lets a local stage's off-ladder stamp stand, with no catalog version to judge instead", async () => {
      await writeInstall("local-host-20261017", {
        runtimeVersion: "1.5.2",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
      });
      await writeStaged("1.5.1", {
        runtimeVersion: "staging.1783550586518.bb8c937d9",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
      });
      await writeStampedChatDbFor(ENV, "epic-on-disk", 22);

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      });

      expect(result.outcome).toBe("applied");
    });

    it("reads no registry entry into a promoted stage, so its released stamp alone places it", async () => {
      await writeInstall("1.3.0-rc.1", {});
      await writeStaged("1.9.0", { runtimeVersion: "1.3.0-rc.4" });
      await writeStampedChatDbFor(ENV, "epic-on-disk", 9);

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      });

      expect(result.outcome).toBe("applied");
    });

    it("judges a side-loaded install by its runtime version and clears the identical archive", async () => {
      await writeInstall("local-host.tar.gz-2026-11-01T07-54-28-844Z", {
        runtimeVersion: "1.3.0-rc.4",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
        archiveSha256: "a".repeat(64),
      });
      await writeStaged("1.4.0", {
        runtimeVersion: "1.2.0",
        archiveSha256: "a".repeat(64),
      });
      await writeStampedChatDbFor(ENV, "epic-on-disk", 9);

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      });

      expect(result.outcome).toBe("applied");
      expect(
        mocks.assertHostStoreFormatFloorMock.mock.calls[0]?.[0],
      ).toMatchObject({
        installedVersion: "1.3.0-rc.4",
        provenance: { sameArchive: true },
      });
    });

    it("applies when the staged tree's own version.json declares a storeFormats that clears the chat store on disk", async () => {
      // Deliberately the SAME fixture as the negative test right above -
      // installed 1.3.0-rc.4, staged 1.4.0 with runtimeVersion 1.2.0, a v9
      // store on disk - so the target genuinely resolves to 1.2.0 (chatDb 8
      // from the fixed table) and the gate genuinely runs. The declared
      // storeFormats sidecar is the ONLY variable between the two tests.
      //
      // An earlier version of this test used installed "1.0.0" staged
      // "1.2.0" (no runtimeVersion) to dodge reconcile's stale-or-equal
      // deletion rule - and that fixture is an UPGRADE
      // (`storeFloorApplicability` returns `target-not-older`), so neither
      // gate ever ran. Deleting the sidecar entirely still passed. Reusing
      // the adjacent refusal's fixture is what keeps this test in the
      // branch its comment claims to cover.
      await writeInstall("1.3.0-rc.4", {});
      await writeStaged("1.4.0", { runtimeVersion: "1.2.0" });
      writeFileSync(
        join(stagedDirFor(ENV), "version.json"),
        JSON.stringify({ version: "1.2.0", storeFormats: { chatDb: 9 } }),
      );
      await writeStampedChatDbFor(ENV, "epic-on-disk", 9);

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      });

      expect(result.outcome).toBe("applied");
      expect(
        mocks.assertHostStoreFormatFloorMock.mock.calls[0]?.[0],
      ).toMatchObject({
        targetVersion: "1.2.0",
        declaredStoreFormats: { chatDb: 9 },
        site: "host apply",
      });
    });
  });

  it("rejects a different staged handoff under the apply lock without consuming it", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", { stageId: "stage-a" });

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: "stage-b",
      onProgress: () => {},
    });

    expect(result).toEqual({
      outcome: "stage-fingerprint-mismatch",
      installedVersion: "1.0.0",
      expectedStageFingerprint: "stage-b",
      actualStageFingerprint: "stage-a",
    });
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
    expect(mocks.lifecycleCalls).toHaveLength(0);
  });

  it("rejects a legacy staged record with no stageId when the production apply command was given an expected handoff", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    const recordPath = join(stagedDirFor(ENV), "staged.json");
    const legacyRecord = JSON.parse(readFileSync(recordPath, "utf8")) as {
      stageId?: unknown;
    };
    delete legacyRecord.stageId;
    writeFileSync(recordPath, JSON.stringify(legacyRecord));

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: "stage-a",
      onProgress: () => {},
    });

    expect(result).toEqual({
      outcome: "stage-fingerprint-mismatch",
      installedVersion: "1.0.0",
      expectedStageFingerprint: "stage-a",
      actualStageFingerprint: null,
    });
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
    expect(mocks.lifecycleCalls).toHaveLength(0);
  });

  it("checks the expected fingerprint after reconcile restores a replacement, before any commit can consume it", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", { stageId: "stage-b" });
    const replacementAside = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    renameSync(stagedDirFor(ENV), replacementAside);
    // This expected stage is deliberately stale/equal and reconcile removes
    // it. Its valid aside replacement is then restored as canonical stage-b.
    await writeStaged("1.0.0", { stageId: "stage-a" });

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: "stage-a",
      onProgress: () => {},
    });

    expect(result).toEqual({
      outcome: "stage-fingerprint-mismatch",
      installedVersion: "1.0.0",
      expectedStageFingerprint: "stage-a",
      actualStageFingerprint: "stage-b",
    });
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
    expect(existsSync(replacementAside)).toBe(false);
    expect(mocks.lifecycleCalls).toHaveLength(0);
  });

  it("no-ops when the only staged version is comparable and not newer than installed (swept by reconcile's own stale-or-equal-version rule)", async () => {
    await writeInstall("2.0.0", {});
    await writeStaged("2.0.0", {});

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result).toEqual({ outcome: "no-op", installedVersion: "2.0.0" });
    // Reconcile (applyHost's own first step) deletes a stale-or-equal
    // stage BEFORE applyHost ever reads it - there is no separate "staged
    // but not newer" outcome left to preserve a stage for.
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  });

  it("proceeds (does not no-op) when the installed version is incomparable to a comparable stage", async () => {
    await writeInstall("local-custom-build-2026", {});
    await writeStaged("1.5.0", {});

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result.outcome).toBe("applied");
  });

  it("throws E_HOST_NOT_INSTALLED with no install record at all", async () => {
    await expect(
      applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      }),
    ).rejects.toMatchObject({ code: "E_HOST_NOT_INSTALLED" });
  });

  it("refuses a busy host with the stage left intact", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    mocks.busyOverride = "busy";

    await expect(
      applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      }),
    ).rejects.toMatchObject({ code: "E_HOST_BUSY" });

    expect(existsSync(stagedDirFor(ENV))).toBe(true);
    expect(existsSync(installDirFor(ENV))).toBe(true);
  });

  describe("onWillCommitStaged", () => {
    it("is called exactly once with the staged version, after the busy check and before the commit", async () => {
      // Falsification: move the `onWillCommitStaged` call above the busy
      // gate in `apply.ts` and "busy-check" would land AFTER "hook" in the
      // order below instead of before it.
      await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", {});
      const onWillCommitStaged = vi.fn(async (stagedVersion: string) => {
        mocks.callOrder.push("hook");
        expect(stagedVersion).toBe("2.0.0");
      });

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
        onWillCommitStaged,
      });

      expect(result.outcome).toBe("applied");
      expect(onWillCommitStaged).toHaveBeenCalledTimes(1);
      expect(onWillCommitStaged).toHaveBeenCalledWith("2.0.0");
      // Strictly between the busy check and the commit machinery
      // (`createServiceInstallLifecycle` is `applyHost`'s first commit-path
      // step once it decides to proceed).
      expect(mocks.callOrder).toEqual([
        "busy-check",
        "hook",
        "lifecycle-created",
      ]);
    });

    it("is not called when nothing is staged (the no-op outcome)", async () => {
      await writeInstall("1.0.0", {});
      const onWillCommitStaged = vi.fn(async () => undefined);

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
        onWillCommitStaged,
      });

      expect(result).toEqual({ outcome: "no-op", installedVersion: "1.0.0" });
      expect(onWillCommitStaged).not.toHaveBeenCalled();
    });

    it("is not called on a fingerprint mismatch", async () => {
      await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", { stageId: "stage-a" });
      const onWillCommitStaged = vi.fn(async () => undefined);

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: "stage-b",
        onProgress: () => {},
        onWillCommitStaged,
      });

      expect(result.outcome).toBe("stage-fingerprint-mismatch");
      expect(onWillCommitStaged).not.toHaveBeenCalled();
    });

    it("is not called when the busy check throws", async () => {
      await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", {});
      mocks.busyOverride = "busy";
      const onWillCommitStaged = vi.fn(async () => undefined);

      await expect(
        applyHost({
          environment: ENV,
          command: "host apply",
          force: false,
          noService: false,
          expectedStageFingerprint: null,
          onProgress: () => {},
          onWillCommitStaged,
        }),
      ).rejects.toMatchObject({ code: "E_HOST_BUSY" });

      expect(onWillCommitStaged).not.toHaveBeenCalled();
    });
  });

  it("--force bypasses the busy check", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    mocks.busyOverride = "busy";

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: true,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result.outcome).toBe("applied");
    // `--force` is not just the busy-check bypass above - it also has to
    // reach the service lifecycle's pre-swap stop (service/install-
    // lifecycle.ts's `beforeSwap`), or a busy Desktop-managed host would
    // still deny the cooperative shutdown claim and abort anyway.
    expect(mocks.lifecycleCalls).toEqual([{ bootstrap: null, force: true }]);
  });

  it("uses the exact cooperative stop for a service-bound apply over 1.5.4", async () => {
    await writeInstall("1.5.4", {});
    await writeStaged("2.0.0", {});
    mocks.readHostPidMetadata.mockResolvedValueOnce({
      pid: 4242,
      hostId: "released-host",
      websocketUrl: "ws://127.0.0.1:58036/rpc",
      version: "1.5.4",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: "linux:fixture-boot 44",
      processStartIdentityRead: "present",
      layer0: null,
      layer0Slot: null,
    });

    await expect(
      applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      }),
    ).resolves.toMatchObject({ outcome: "applied" });
    expect(mocks.lifecycleCalls).toEqual([
      {
        bootstrap: null,
        force: false,
        shutdown: {
          shutdownMode: "require-cooperative",
          expectedShutdownHost: {
            pid: 4242,
            startIdentity: "linux:fixture-boot 44",
          },
        },
      },
    ]);
  });

  it("--no-service skips the busy check and the service lifecycle entirely, reporting runningActivated: false", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    mocks.busyOverride = "busy";

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: true,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result.outcome).toBe("applied");
    if (result.outcome === "applied") {
      expect(result.runningActivated).toBe(false);
      expect(result.postSwapError).toBeNull();
      // `--no-service` never constructs a lifecycle - no service facts
      // to report, not a synthesized "not-installed" guess.
      expect(result.serviceLifecycle).toBeNull();
    }
    expect(mocks.lifecycleCalls).toHaveLength(0);
  });

  it("--no-service is rejected on Windows", async () => {
    mocks.platformOverride = "win32";
    await writeInstall("1.0.0", { platform: "win32" });
    await writeStaged("2.0.0", { platform: "win32" });

    await expect(
      applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: true,
        expectedStageFingerprint: null,
        onProgress: () => {},
      }),
    ).rejects.toMatchObject({ code: "E_INVALID_ARGUMENT" });
  });

  it("commits a null-runtime source normally, yielding a null-runtime record with a fresh installId", async () => {
    const previous = await writeInstall("1.0.0", {
      installId: "prior-install-id",
    });
    await writeStaged("2.0.0", { runtimeVersion: null });

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result.outcome).toBe("applied");
    if (result.outcome === "applied") {
      expect(result.record.runtimeVersion).toBeNull();
      expect(result.record.installId).not.toBeNull();
      expect(result.record.installId).not.toBe(previous.installId);
      expect(result.previous?.installId).toBe(previous.installId);
    }
  });

  it("reports runningActivated: true and the committed installGeneration on a clean apply", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    mocks.lifecyclePostSwapAction = "restart";
    mocks.lifecyclePostSwapError = null;

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result.outcome).toBe("applied");
    if (result.outcome === "applied") {
      expect(result.runningActivated).toBe(true);
      expect(result.installGeneration).toContain(result.record.installId);
      expect(result.postSwapError).toBeNull();
      expect(result.serviceLifecycle).toEqual({
        priorServiceState: "running",
        stoppedBeforeSwap: true,
        postSwapAction: "restart",
      });
    }
  });

  it("reports a postSwapError without throwing when the post-swap start fails (no rollback)", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    mocks.lifecyclePostSwapAction = "restart";
    mocks.lifecyclePostSwapError = "simulated start failure";

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result.outcome).toBe("applied");
    if (result.outcome === "applied") {
      expect(result.postSwapError).toBe("simulated start failure");
      expect(result.runningActivated).toBe(false);
    }
    // No rollback - the new bytes stay installed despite the start failure.
    const stored = await readHostInstallRecord(ENV);
    expect(stored?.version).toBe("2.0.0");
  });

  it("reports a strict post-swap E_HOST_BUSY as a committed apply result", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    const lateBusy = Object.assign(new Error("host update is still waiting"), {
      code: "E_HOST_BUSY",
    });
    mocks.lifecyclePostSwapFailure = {
      error: lateBusy,
      code: CLI_ERROR_CODES.HOST_BUSY,
    };

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      shutdown: { shutdownMode: "require-cooperative" },
      reportPostSwapDeferralInResult: true,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(result.outcome).toBe("applied");
    if (result.outcome === "applied") {
      expect(result.postSwapError).toBe(lateBusy.message);
      expect(result.postSwapDeferred).toBe(true);
      expect(result.runningActivated).toBe(false);
    }

    expect(mocks.lifecycleCalls).toEqual([
      {
        bootstrap: null,
        force: false,
        shutdown: { shutdownMode: "require-cooperative" },
        reportPostSwapDeferralInResult: true,
      },
    ]);
    expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
  });

  it("propagates a pre-commit stop failure (beforeSwap) rather than swallowing it, leaving the stage intact", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    mocks.lifecycleBeforeSwapShouldThrow = true;

    await expect(
      applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      }),
    ).rejects.toThrow("simulated stop failure");

    // Pre-commit failure - stage intact, install intact (recovery table).
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
    const stored = await readHostInstallRecord(ENV);
    expect(stored?.version).toBe("1.0.0");
  });

  it("consumes the stage exactly at commit", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});

    await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    expect(existsSync(stagedDirFor(ENV))).toBe(false);
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary",
    );
  });

  // Finding 10 (ticket-2 review round 1): `stage-reconcile.test.ts` already
  // pins these two crash-boundary recoveries by calling `reconcileHostStage`
  // directly - that proves the helper's own logic, but not that `applyHost`
  // (the actual command entry point, which owns calling reconcile as its
  // first step before touching anything else) genuinely wires it in and
  // completes normally afterward. These two mirror those fixtures exactly,
  // driven through `applyHost` end-to-end instead.
  it("recovers install/ from a target-missing install.old-* aside via its own pre-reconcile, then applies normally (crash window: a prior rename-aside never followed by its commit)", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    // Simulate the crash window between a PRIOR operation's rename-aside
    // and its commit (installer/install.ts's atomicSwap pattern): install/
    // was moved aside and never renamed back in.
    const asideDir = `${installDirFor(ENV)}.old-${Date.now()}`;
    renameSync(installDirFor(ENV), asideDir);
    expect(existsSync(installDirFor(ENV))).toBe(false);

    const result = await applyHost({
      environment: ENV,
      command: "host apply",
      force: false,
      noService: false,
      expectedStageFingerprint: null,
      onProgress: () => {},
    });

    // Pre-reconcile recovered install/ from the aside BEFORE applyHost's
    // own "no install record" check, busy check, or commit ever ran - had
    // it not, this would have thrown E_HOST_NOT_INSTALLED instead of
    // completing the apply.
    expect(result.outcome).toBe("applied");
    if (result.outcome === "applied") {
      expect(result.record.version).toBe("2.0.0");
      expect(result.previous?.version).toBe("1.0.0");
    }
    expect(existsSync(installDirFor(ENV))).toBe(true);
  });

  it("sweeps install.old-* trash litter via its own pre-reconcile even when the apply itself is refused as busy and never reaches commit", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    // Pure litter: install/ already exists (canonical), but a prior
    // apply/install left its own trash aside behind uncleaned.
    const staleTrash = `${installDirFor(ENV)}.old-${Date.now() - 1000}`;
    mkdirSync(staleTrash, { recursive: true });
    // Busy: applyHost throws AFTER its pre-reconcile step but BEFORE
    // commit (`commitInstallFromSource`'s own `atomicSwap` - which
    // ALSO unconditionally sweeps `install.old-*` on entry - never runs
    // at all). Trash being gone here can only be pre-reconcile's own
    // doing, not commit's redundant sweep riding along with a
    // successful apply.
    mocks.busyOverride = "busy";

    await expect(
      applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      }),
    ).rejects.toMatchObject({ code: "E_HOST_BUSY" });

    expect(existsSync(staleTrash)).toBe(false);
    // The busy refusal only swept trash litter - the live stage itself
    // is untouched (recovery table: busy -> stage kept).
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("refuses a stale stage when install recovery cannot read its only backup", async () => {
    await writeInstall("2.0.0", {});
    rmSync(join(installDirFor(ENV), "traycer-host"));
    await writeStaged("1.5.0", {});
    const stageBytes = readFileSync(join(stagedDirFor(ENV), "traycer-host"));
    const aside = `${installDirFor(ENV)}.old-1000`;
    mkdirSync(aside, { recursive: true });
    writeFileSync(join(aside, "install.json"), "{}\n");
    const onWillCommitStaged = vi.fn(async () => undefined);

    await expect(
      applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
        onWillCommitStaged,
      }),
    ).rejects.toMatchObject({ code: "E_HOST_INSTALL_RECORD_INVALID" });

    expect(onWillCommitStaged).not.toHaveBeenCalled();
    expect(readFileSync(join(stagedDirFor(ENV), "traycer-host"))).toEqual(
      stageBytes,
    );
    expect(readFileSync(join(aside, "install.json"), "utf8")).toBe("{}\n");
  });

  describe("expectedStagedVersion", () => {
    it("refuses a stage naming another version before the busy gate and the hook, consuming nothing", async () => {
      // Falsification: move the version check below the busy gate and
      // "busy-check" appears in the order; drop it and the outcome is
      // `applied` for a version the caller never confirmed.
      await writeInstall("1.0.0", {});
      await writeStaged("2.1.0", {});
      const onWillCommitStaged = vi.fn(async () => undefined);

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        expectedStagedVersion: "2.0.0",
        onProgress: () => {},
        onWillCommitStaged,
      });

      expect(result).toEqual({
        outcome: "stage-version-mismatch",
        installedVersion: "1.0.0",
        expectedStagedVersion: "2.0.0",
        actualStagedVersion: "2.1.0",
      });
      expect(mocks.callOrder).toEqual([]);
      expect(onWillCommitStaged).not.toHaveBeenCalled();
      expect(existsSync(stagedDirFor(ENV))).toBe(true);
      expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    });

    it("commits the stage that names the confirmed version", async () => {
      await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", {});

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        expectedStagedVersion: "2.0.0",
        onProgress: () => {},
      });

      expect(result.outcome).toBe("applied");
      expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
    });
  });

  describe("while the data folder is moved", () => {
    afterEach(() => {
      dataRootMock.movedRoot = null;
    });

    it("refuses a staged registry build over a local-* install and leaves the install untouched", async () => {
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");
      await writeInstall("local-host-20261017", {});
      await writeStaged("2.0.0", {});

      await expect(
        applyHost({
          environment: ENV,
          command: "host apply",
          force: false,
          noService: false,
          expectedStageFingerprint: null,
          onProgress: () => {},
        }),
      ).rejects.toMatchObject({ code: "E_HOST_UPDATE_NOT_NEWER" });

      expect((await readHostInstallRecord(ENV))?.version).toBe(
        "local-host-20261017",
      );
      expect(mocks.lifecycleCalls).toHaveLength(0);
    });

    it("applies a staged build over a side-loaded install its runtime version orders", async () => {
      dataRootMock.movedRoot = join(sandboxRoot, "moved-data");
      await writeInstall("local-host-20261017", {
        runtimeVersion: "1.0.0",
        source: { kind: "local-file", value: "dl/host.tar.gz" },
      });
      await writeStaged("2.0.0", {});

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      });

      expect(result.outcome).toBe("applied");
    });

    it("control: the same stage applies when the data folder is the default one", async () => {
      await writeInstall("local-host-20261017", {});
      await writeStaged("2.0.0", {});

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
      });

      expect(result.outcome).toBe("applied");
      expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
    });
  });

  describe("onWillDisruptHost", () => {
    it("reaches the lifecycle as its pre-stop boundary and, when the lifecycle does not stop, fires from the swap itself before the install directory changes", async () => {
      // The mocked lifecycle's `beforeSwap` never calls the hook (it models
      // "decided not to stop"), so the one call below is the swap's - and
      // it sees the OLD install record. Falsification: fire the boundary
      // from the `swap` progress line instead and it still fires once, but
      // the lifecycle-side assertion reddens (no hook handed over); fire it
      // after `atomicSwap` and the record read inside it is 2.0.0.
      await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", {});
      const versionsAtBoundary: string[] = [];
      const onWillDisruptHost = (): void => {
        mocks.callOrder.push("disrupt");
        const record = JSON.parse(
          readFileSync(join(installDirFor(ENV), "install.json"), "utf8"),
        ) as { version: string };
        versionsAtBoundary.push(record.version);
      };

      const result = await applyHost({
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        onProgress: () => {},
        onWillDisruptHost,
      });

      expect(result.outcome).toBe("applied");
      expect(mocks.lifecycleStopHooks).toEqual([onWillDisruptHost]);
      expect(versionsAtBoundary).toEqual(["1.0.0"]);
      expect(mocks.callOrder).toEqual([
        "busy-check",
        "lifecycle-created",
        "disrupt",
      ]);
    });

    it("is NOT fired by the `service-stop` progress line: a lifecycle that fails before its actuator leaves the boundary unreported", async () => {
      // Falsification: derive the boundary from progress stages (the shape
      // `host update` used to have) and the hook fires here although the
      // host was never touched.
      await writeInstall("1.0.0", {});
      await writeStaged("2.0.0", {});
      mocks.lifecycleBeforeSwapShouldThrow = true;
      const onWillDisruptHost = vi.fn();
      const stages: string[] = [];

      await expect(
        applyHost({
          environment: ENV,
          command: "host apply",
          force: false,
          noService: false,
          expectedStageFingerprint: null,
          onProgress: (info) => {
            stages.push(info.stage);
          },
          onWillDisruptHost,
        }),
      ).rejects.toThrow("simulated stop failure");

      expect(stages).toContain("service-stop");
      expect(onWillDisruptHost).not.toHaveBeenCalled();
      expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    });
  });
});

// Ticket 03 acceptance: the barrier sequence pinned through `applyHost`
// above must also hold through the REAL contender wrapper,
// `host/update-mutation.ts`'s `applyHostWithAttempt` - not only the lower
// installer. A new describe block (rather than folding this into
// `describe("applyHost", ...)` above) keeps the four `onWillCommitStaged`
// position pins in that suite untouched: this block adds one extra mock
// (`../../host/update-contender`) that those pins never needed and must not
// be coupled to.
describe("applyHostWithAttempt (through the real host/update-mutation wrapper)", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-apply-test-"));
    mocks.sandboxHome = sandboxRoot;
  });

  afterEach(() => {
    mocks.platformOverride = null;
    mocks.busyOverride = null;
    mocks.lifecycleCalls = [];
    mocks.lifecycleBeforeSwapShouldThrow = false;
    mocks.lifecyclePostSwapAction = "restart";
    mocks.lifecyclePostSwapError = null;
    mocks.callOrder = [];
    mocks.lifecycleStopHooks = [];
    mocks.verifyCapabilityCalls = 0;
    mocks.hostStartAdoptionPublisher = null;
    mocks.assertHostStoreFormatFloorMock.mockReset();
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  // The capability itself carries no brand a plain object literal could
  // forge in production (`UpdateMutationCapability`'s doc comment says so
  // explicitly) - it is only usable here because the module-level mock
  // above replaces the one function that would otherwise check it.
  const fakeCapability: UpdateMutationCapability = { hostHomeDir: "unused" };
  const fakeContenderOptions: WithCliUpdateContenderOptions = {
    environment: ENV,
    reason: "test-apply-through-wrapper",
    waitMs: 0,
    pollIntervalMs: 0,
    admission: "legacy-update-shadow",
  };

  it("runs busy pre-check -> onWillCommitStaged -> stop -> beforeSwapCommit -> swap -> afterSwap -> start, with the wrapper's capability verifier invoked", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    const onWillCommitStaged = vi.fn(async (): Promise<void> => {
      mocks.callOrder.push("onWillCommitStaged");
    });
    const hooks: InstallPhaseHooks = {
      beforeSwapCommit: async () => {
        mocks.callOrder.push("beforeSwapCommit");
      },
      afterSwap: async () => {
        mocks.callOrder.push("afterSwap");
      },
    };

    const result = await applyHostWithAttempt(
      fakeCapability,
      fakeContenderOptions,
      "terminal",
      {
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        expectedStagedVersion: null,
        onProgress: (info) => {
          if (
            info.stage === "service-stop" ||
            info.stage === "swap" ||
            info.stage === "service-start"
          ) {
            mocks.callOrder.push(`progress:${info.stage}`);
          }
        },
        onWillCommitStaged,
        onWillDisruptHost: null,
        hooks,
        acceptStoreFormatLoss: false,
      },
    );

    expect(result.outcome).toBe("applied");
    expect(mocks.callOrder).toEqual([
      "busy-check",
      "onWillCommitStaged",
      "lifecycle-created",
      "progress:service-stop",
      "beforeSwapCommit",
      "progress:swap",
      // `commitInstallFromSource` emits the "service-start" progress event
      // BEFORE calling `lifecycle.afterSwap()` - the stub's `afterSwap`
      // (mirroring the real `createServiceInstallLifecycle`) is what
      // forwards `hooks.afterSwap()` at its own top.
      "progress:service-start",
      "afterSwap",
    ]);
    // Proof the REAL wrapper ran (not a call to `applyHost` that skipped
    // it): its capability verifier fires at least once, and the adoption
    // publisher it builds around the capability reached the lifecycle. Both
    // are things only `applyHostWithAttempt` supplies - `applyHost` called
    // directly leaves `publishHostStartAdoption` undefined, so `apply.ts`'s
    // optional-chained `setHostStartAdoptionPublisher?.(...)` never runs.
    expect(mocks.verifyCapabilityCalls).toBeGreaterThan(0);
    expect(mocks.hostStartAdoptionPublisher).not.toBeNull();
    // Falsification: call `applyHost` directly instead of
    // `applyHostWithAttempt` and `verifyCapabilityCalls` stays 0 and the
    // publisher stays null, while every other assertion above still passes.
  });

  it("denies the stop after onWillCommitStaged and never reaches beforeSwapCommit, even through the wrapper", async () => {
    await writeInstall("1.0.0", {});
    await writeStaged("2.0.0", {});
    mocks.lifecycleBeforeSwapShouldThrow = true;
    const onWillCommitStaged = vi.fn(async (): Promise<void> => {
      mocks.callOrder.push("onWillCommitStaged");
    });
    let beforeSwapCommitCalled = false;
    const hooks: InstallPhaseHooks = {
      beforeSwapCommit: async () => {
        beforeSwapCommitCalled = true;
      },
      afterSwap: async () => {},
    };

    await expect(
      applyHostWithAttempt(fakeCapability, fakeContenderOptions, "terminal", {
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        expectedStagedVersion: null,
        onProgress: () => {},
        onWillCommitStaged,
        onWillDisruptHost: null,
        hooks,
        acceptStoreFormatLoss: false,
      }),
    ).rejects.toThrow("simulated stop failure");

    expect(onWillCommitStaged).toHaveBeenCalledTimes(1);
    expect(beforeSwapCommitCalled).toBe(false);
    // Pre-commit failure - stage intact, install intact (recovery table),
    // same as the existing `lifecycleBeforeSwapShouldThrow` seam's pin
    // above, now proven through the real wrapper too.
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
    const stored = await readHostInstallRecord(ENV);
    expect(stored?.version).toBe("1.0.0");
    // Falsification: move `beforeSwapCommit`'s await ahead of the stop (or
    // swallow the stop's rejection) and `beforeSwapCommitCalled` flips to
    // `true`.
  });
});
