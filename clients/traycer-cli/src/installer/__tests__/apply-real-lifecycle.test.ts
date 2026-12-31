import { createHash } from "node:crypto";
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
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import type {
  ServiceController,
  ServiceLabel,
  StopServiceOptions,
} from "../../service";

// Cold review A, finding R2. `apply.test.ts` replaces
// `service/install-lifecycle` with a stub that forwards the phase hooks
// itself, so the REAL forwarding could be deleted without a single failure,
// and its synchronous hook bodies could not tell an awaited barrier from a
// dropped promise. This suite closes both gaps: the lifecycle constructors
// are the real ones, only the controller / OS / contender boundaries are
// mocked, and every barrier is held open on a deferred promise so the
// actuator behind it must be proven not to have run.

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
  sandboxHome: "",
  controller: null as ServiceController | null,
  busyCheckCalls: 0,
  verifyCapabilityCalls: 0,
  // Every `(serviceLabel)` the wrapper's adoption publisher was invoked
  // with. Non-empty proves the publisher reached a real service start, not
  // merely that it was handed to the lifecycle (D-15's assertion, upgraded:
  // the real lifecycle actually calls it).
  adoptionPublishedFor: [] as string[],
  serviceManagerMayRespawnMock: vi.fn(),
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => mocks.sandboxHome || actual.tmpdir(),
  };
});

vi.mock("../../service/home-binding", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      accountHome: () =>
        mocks.sandboxHome || actual.OS_HOME_PROBE.accountHome(),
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

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async () => {
    mocks.busyCheckCalls += 1;
  },
}));

// The host is stopped. Keep runHostUpdate's activation check off the real pid.json.
vi.mock("../../host/pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/pid-metadata")>()),
  readHostPidMetadata: async () => null,
}));

// The one function that would refuse a test-authored capability. Everything
// else in the contender module stays real - see `apply.test.ts` for the same
// narrow stub and why the capability itself cannot be forged.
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

// The far end of the wrapper's adoption chain: `update-mutation.ts` closes
// over this, `apply.ts` hands the closure to the lifecycle, and the real
// lifecycle invokes it immediately before asking the OS to start the host.
vi.mock("../../host/host-start-adoption", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/host-start-adoption")>();
  return {
    ...actual,
    publishHostStartAdoption: async (
      _capability: unknown,
      _contenderOptions: unknown,
      serviceLabel: string,
    ) => {
      mocks.adoptionPublishedFor.push(serviceLabel);
      return {
        waitForSpawn: async (): Promise<void> => undefined,
        cancel: async (): Promise<void> => undefined,
      };
    },
  };
});

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: (): ServiceController => {
      const controller = mocks.controller;
      if (controller === null) {
        throw new Error("no controller harness installed for this test");
      }
      return controller;
    },
    serviceLabelFor: (environment: Environment): ServiceLabel => ({
      id: "ai.traycer.host",
      displayName: "Traycer Host",
      environment,
      devSlot: null,
    }),
    // `observeSwapQuiescence`'s post-stop check asks this facade (never
    // `platforms/` directly), which shells out to `launchctl print` /
    // `systemctl --user is-active` for real when it reaches the "no process
    // right now" arm - on a machine with a loaded, crash-throttled Traycer
    // agent, that reads the developer's own launchd/systemd state and
    // refuses the commit. `false` keeps every existing fixture here clearing
    // as an ordinary quiescent machine would.
    serviceManagerMayRespawn: (
      ...callArgs: Parameters<typeof actual.serviceManagerMayRespawn>
    ) => mocks.serviceManagerMayRespawnMock(...callArgs),
  };
});
mocks.serviceManagerMayRespawnMock.mockResolvedValue(false);

vi.mock("../../service/cli-binary", () => ({
  resolveServiceCliInvocation: async () => ({
    command: "/usr/local/bin/traycer",
    args: ["host", "start"],
  }),
}));

// Reads the invoking user's REAL LaunchAgent plist on darwin. Partial mocks
// (not wholesale replacements) - `service/index.ts` imports
// `createMacosController` / `createLinuxController` from these same modules,
// and a wholesale factory here would silently drop them, working only by
// luck of what a given test happens to touch (CodeRabbit finding).
vi.mock("../../service/platforms/macos", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/platforms/macos")>();
  return {
    ...actual,
    readRegisteredCliInvocation: async () => null,
  };
});

// Shell out to schtasks / powershell / taskkill. `install-lifecycle.ts` and
// `service/index.ts` import the real module - `createWindowsController` among
// others - so a wholesale replacement here would drop those exports and work
// only by luck of what a given test touches. Spread the actual module instead.
vi.mock("../../service/platforms/windows", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/platforms/windows")>();
  return {
    ...actual,
    killLingeringSlotProcesses: async () => undefined,
    describeSlotLockHolders: async () => [],
    epochMicrosNow: () => 0,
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

vi.mock("../install", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../install")>()),
  stageHostInstallSource: vi.fn(),
}));
vi.mock("../../host/install-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/install-auth")>()),
  runSignInPreflight: async () => ({
    state: "not-checked",
    reason: "account-unconfirmed",
  }),
}));
vi.mock("../../host/store-format-floor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/store-format-floor")>();
  return {
    ...actual,
    gateStoreFormatFloor: async ({
      site,
    }: Parameters<typeof actual.gateStoreFormatFloor>[0]) =>
      actual.ungatedStoreFormatFloorEvidence(site, false),
  };
});

import { runHostUpdate } from "../../host/update-run";
import { buildHostInstallCommand } from "../../commands/host-install";
import { SERVICE_TASK_NOT_OWNED_MESSAGE } from "../../service/platforms/windows-task-gate";
import { SERVICE_TASK_OWNER_UNCONFIRMED_MESSAGE } from "@traycer-clients/shared/platform/host-service-notices";
import { simulateWindowsTask } from "../../__tests__/support/windows-task-conflict";
import { buildHostApplyCommand } from "../../commands/host-apply";
import { makeCtx } from "../../commands/__tests__/command-test-helpers";
import { createWindowsController } from "../../service/platforms/windows";
import { applyHostWithAttempt } from "../../host/update-mutation";
import type { WithCliUpdateContenderOptions } from "../../host/update-contender";
import type { UpdateMutationCapability } from "@traycer-clients/shared/host-update";
import {
  commitInstallFromSource,
  stageHostInstallSource,
  currentInstallArch,
  currentInstallPlatform,
  type InstallPhaseHooks,
} from "../install";
import { createBytesOnlyInstallLifecycle } from "../../service/install-lifecycle";
import { atServiceSpawnEdge } from "../../service/spawn-edge";
import { ungatedStoreFormatFloorEvidence } from "../../host/store-format-floor";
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
import {
  expectReached,
  expectStillGated,
  makeBarrierGate,
  type BarrierGate,
} from "../../__tests__/support/barrier-gate";

const ENV: Environment = "production";
const INSTALLED_BYTES = "installed-bytes";
const STAGED_BYTES = "staged-bytes";

const fakeCapability: UpdateMutationCapability = { hostHomeDir: "unused" };
const fakeContenderOptions: WithCliUpdateContenderOptions = {
  environment: ENV,
  reason: "test-apply-real-lifecycle",
  waitMs: 0,
  pollIntervalMs: 0,
  admission: "legacy-update-shadow",
};

function installedExecutablePath(): string {
  return join(installDirFor(ENV), "traycer-host");
}

// What is at `install/traycer-host` right now: the swap is exactly the
// moment this flips from the installed bytes to the staged ones.
function installedBytes(): string {
  return existsSync(installedExecutablePath())
    ? readFileSync(installedExecutablePath(), "utf8")
    : "<absent>";
}

async function writeInstall(version: string): Promise<void> {
  const installDir = installDirFor(ENV);
  mkdirSync(installDir, { recursive: true });
  writeFileSync(installedExecutablePath(), INSTALLED_BYTES);
  const record: HostInstallRecord = {
    installId: "installed-id",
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
    executablePath: installedExecutablePath(),
    executableSha256: null,
  };
  await writeHostInstallRecord(ENV, record);
}

async function writeStaged(version: string): Promise<void> {
  const stagedDir = stagedDirFor(ENV);
  mkdirSync(stagedDir, { recursive: true });
  writeFileSync(join(stagedDir, "traycer-host"), STAGED_BYTES);
  const record: HostStagedRecord = {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: "test-stage-id",
    version,
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: 1,
    source: { kind: "registry", value: version },
    signatureKeyId: "test-key",
    signatureVerifiedAt: new Date().toISOString(),
    executablePath: "traycer-host",
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    executableSha256: null,
  };
  await writeHostStagedRecordAt(stagedDir, record);
}

interface ControllerHarness {
  readonly controller: ServiceController;
  readonly order: string[];
  // Released the moment the named actuator is entered, so a test can prove
  // it has NOT been entered while an earlier barrier is still open.
  readonly stopEntered: BarrierGate;
  readonly registerEntered: BarrierGate;
  readonly stopOptions: { current: StopServiceOptions | undefined };
}

// A controller whose pre-swap stop is held open by `stopGate`, and whose
// post-swap registration records its own entry. Nothing here touches the OS.
function makeController(stopGate: Promise<void>): ControllerHarness {
  const order: string[] = [];
  const stopEntered = makeBarrierGate();
  const registerEntered = makeBarrierGate();
  const stopOptions: { current: StopServiceOptions | undefined } = {
    current: undefined,
  };
  const controller: ServiceController = {
    status: async () => ({
      state: "running",
      version: null,
      listenUrl: null,
      pid: null,
    }),
    relaunchRegistration: async () => ({ kind: "registered" as const }),
    install: async () => {
      order.push("controller.install");
      // The real controller awaits the spawn edge immediately before the
      // call that launches the supervisor - this fake models that so the
      // wrapper's adoption publisher (armed at the edge, not before the
      // call) actually runs.
      await atServiceSpawnEdge();
      registerEntered.release();
    },
    uninstall: async () => undefined,
    stop: async (_label, options) => {
      order.push("controller.stop");
      stopOptions.current = options;
      stopEntered.release();
      await stopGate;
    },
    start: async () => {
      order.push("controller.start");
      await atServiceSpawnEdge();
      registerEntered.release();
    },
    restart: async () => undefined,
    stopForRestart: async () => ({ forcedRecycle: false }),
    relaunchAfterRestart: async () => {
      order.push("controller.relaunchAfterRestart");
      await atServiceSpawnEdge();
      registerEntered.release();
    },
    hostStartAdoptionLabel: async (serviceLabel) => serviceLabel.id,
    retireCompetingRegistration: async () => ({ kind: "nothing-to-retire" }),
    takeoverDesktopRegistration: async () => ({ kind: "not-applicable" }),
  };
  return { controller, order, stopEntered, registerEntered, stopOptions };
}

function setupWindowsController(visibility: "readable" | "hidden" | "failed") {
  simulateWindowsTask(visibility);
  const harness = makeController(Promise.resolve());
  const runner = vi.fn(async () => ({
    stdout: "",
    stderr: "",
    exitCode: 0,
  }));
  const windows = createWindowsController(runner, { now: () => 0 });
  const controller = {
    ...harness.controller,
    status: async () => ({
      state: "not-installed" as const,
      version: null,
      listenUrl: null,
      pid: null,
    }),
    install: vi.fn(windows.install),
    prepareUnattendedHostSwap: windows.prepareUnattendedHostSwap,
  };
  mocks.controller = controller;

  return { harness, runner, install: controller.install };
}

// Private stages for install and downgrade. Only acquisition is faked. The
// caller still owns the lifecycle, file swap and registration decision.
function preparePrivateStage(version: string) {
  const stagingDir = join(stagingRootFor(ENV), "private");
  mkdirSync(stagingDir, { recursive: true });
  const executablePath = join(stagingDir, "traycer-host");
  const archivePath = join(stagingRootFor(ENV), "archive.tar.gz");
  writeFileSync(archivePath, "fixture archive");
  writeFileSync(executablePath, STAGED_BYTES);
  vi.mocked(stageHostInstallSource).mockImplementationOnce(
    async ({ beforeExtract }) => {
      await beforeExtract();
      return {
        stagingDir,
        archivePath,
        archiveIsTemporary: true,
        acquiredFromLocalSource: false,
        executablePath,
        executableSha256: createHash("sha256")
          .update(STAGED_BYTES)
          .digest("hex"),
        version,
        runtimeVersion: null,
        source: { kind: "registry", value: version },
        archiveSha256: "b".repeat(64),
        signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
        signatureKeyId: "test-key",
        sizeBytes: Buffer.byteLength(STAGED_BYTES),
        targetRegistryEntry: null,
      };
    },
  );
}

describe("applyHostWithAttempt through the REAL service install lifecycle", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-apply-real-lifecycle-"));
    mocks.sandboxHome = sandboxRoot;
    mocks.controller = null;
    vi.mocked(stageHostInstallSource).mockReset();
    mocks.busyCheckCalls = 0;
    mocks.verifyCapabilityCalls = 0;
    mocks.adoptionPublishedFor = [];
  });

  afterEach(() => {
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  it.each(["readable", "hidden", "failed"] as const)(
    "plain host apply with a %s Windows task and no local host running",
    async (visibility) => {
      const { harness, runner, install } = setupWindowsController(visibility);
      await writeInstall("1.0.0");
      await writeStaged("2.0.0");
      const apply = buildHostApplyCommand({
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        respectHold: false,
        attemptAdoption: null,
        lifecycleOrigin: "terminal",
        acceptStoreFormatLoss: false,
      })(makeCtx());

      if (visibility === "readable") {
        await expect(apply).resolves.toMatchObject({
          data: {
            outcome: "applied",
            activation: "not-attempted",
            postSwapWarning: {
              code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
              details: { reason: "other-owner" },
            },
          },
        });
        expect(installedBytes()).toBe(STAGED_BYTES);
        expect(harness.order).toEqual(["controller.stop"]);
      } else {
        await expect(apply).rejects.toMatchObject(
          visibility === "hidden"
            ? {
                code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
                message: SERVICE_TASK_OWNER_UNCONFIRMED_MESSAGE,
                details: { reason: "unconfirmed" },
              }
            : {
                code: CLI_ERROR_CODES.SERVICE_DEFINITION_REFRESH_FAILED,
                details: {
                  reason: "Windows did not confirm how the task starts",
                },
              },
        );
        expect(installedBytes()).toBe(INSTALLED_BYTES);
        expect(existsSync(stagedDirFor(ENV))).toBe(true);
        expect(harness.order).toEqual([]);
      }
      expect(install).not.toHaveBeenCalled();
      expect(runner).not.toHaveBeenCalled();
    },
  );

  it.each(["update", "downgrade"] as const)(
    "forced %s with a readable Windows task owned by another account",
    async (direction) => {
      const { runner, install } = setupWindowsController("readable");
      const downgrade = direction === "downgrade";
      const version = downgrade ? "1.0.0" : "2.0.0";
      await writeInstall(downgrade ? "2.0.0" : "1.0.0");
      if (downgrade) preparePrivateStage(version);
      else await writeStaged(version);
      const outcome = runHostUpdate(
        {
          environment: ENV,
          logger: makeCtx().runtime.logger,
          onProgress: vi.fn(),
          onUpdateLockWait: vi.fn(),
          lockWaitMs: null,
          versionRequest: version,
          allowDowngrade: downgrade,
          force: true,
          acceptStoreFormatLoss: false,
          ackNonce: null,
          intent: null,
          expectAttempt: null,
          expectGeneration: null,
          expectSequence: null,
          registryClient: {
            fetchManifest: async () => ({
              schemaVersion: 1,
              generatedAt: "2026-01-01T00:00:00.000Z",
              latest: version,
              versions: [],
            }),
            resolveAsset: async () => {
              throw new Error("unexpected registry lookup");
            },
            downloadAndVerify: async () => {
              throw new Error("unexpected download");
            },
          },
          verifyBudgetMs: 200,
          verifyPollIntervalMs: 5,
        },
        {},
      );
      // As on main, --force commits the bytes. With no host running,
      // verification then reports the unavailable service.
      await expect(outcome).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_HEALTH_CHECK_FAILED,
        details: { version, postSwapError: SERVICE_TASK_NOT_OWNED_MESSAGE },
      });
      expect(await readHostInstallRecord(ENV)).toMatchObject({ version });
      expect(installedBytes()).toBe(STAGED_BYTES);
      expect(install).not.toHaveBeenCalled();
      expect(runner).not.toHaveBeenCalled();
    },
  );

  it("plain install with a readable Windows task keeps the files and warns about registration", async () => {
    const { runner, install } = setupWindowsController("readable");
    preparePrivateStage("2.0.0");
    await expect(
      buildHostInstallCommand({
        team: null,
        versionRequest: "2.0.0",
        fromPath: null,
        bundledPath: null,
        enableLinger: true,
        allowSelfInvocation: false,
        noServiceRegister: false,
        ifIdle: false,
        force: false,
        attemptAdoption: null,
        lifecycleOrigin: "terminal",
        acceptStoreFormatLoss: false,
      })(makeCtx()),
    ).resolves.toMatchObject({
      data: {
        serviceLifecycle: {
          serviceWarning: {
            code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
            details: { reason: "other-owner" },
          },
        },
      },
    });
    expect(installedBytes()).toBe(STAGED_BYTES);
    expect(install).toHaveBeenCalledTimes(1);
    expect(runner).not.toHaveBeenCalled();
  });

  it("holds the swap behind the real stop AND the real beforeSwapCommit forwarding, and the relaunch behind afterSwap", async () => {
    await writeInstall("1.0.0");
    await writeStaged("2.0.0");
    const stopGate = makeBarrierGate();
    const harness = makeController(stopGate.promise);
    mocks.controller = harness.controller;

    const swapProgressSeen = makeBarrierGate();
    const commitHookEntered = makeBarrierGate();
    const commitHookGate = makeBarrierGate();
    const afterSwapEntered = makeBarrierGate();
    const afterSwapGate = makeBarrierGate();
    const hooks: InstallPhaseHooks = {
      beforeSwapCommit: async () => {
        harness.order.push("hooks.beforeSwapCommit");
        commitHookEntered.release();
        await commitHookGate.promise;
      },
      afterSwap: async () => {
        harness.order.push("hooks.afterSwap");
        afterSwapEntered.release();
        await afterSwapGate.promise;
      },
    };

    const applyPromise = applyHostWithAttempt(
      fakeCapability,
      fakeContenderOptions,
      "terminal",
      {
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        acceptStoreFormatLoss: false,
        onProgress: (info) => {
          if (info.stage === "swap") swapProgressSeen.release();
        },
        expectedStagedVersion: null,
        onWillCommitStaged: null,
        onWillDisruptHost: null,
        hooks,
      },
    );

    // 1. The stop is running. Neither the commit barrier nor the swap may
    //    have happened: `beforeSwapCommit` sits on the far side of a
    //    RESOLVED stop, which is the whole reason a busy denial cannot
    //    announce work.
    await expectReached(harness.stopEntered.promise, "the pre-swap stop");
    await expectStillGated(commitHookEntered.promise, "beforeSwapCommit ran");
    expect(installedBytes()).toBe(INSTALLED_BYTES);

    // 2. The stop resolves; the commit barrier opens and holds the swap.
    stopGate.release();
    await expectReached(commitHookEntered.promise, "beforeSwapCommit");
    await expectStillGated(swapProgressSeen.promise, "the swap started");
    expect(installedBytes()).toBe(INSTALLED_BYTES);

    // 3. The swap runs, and the post-swap barrier holds the relaunch. The
    //    bytes have moved by the time `afterSwap` is entered - that is what
    //    makes "restarting" truthful when a caller writes it from here.
    commitHookGate.release();
    await expectReached(afterSwapEntered.promise, "the post-swap hook");
    expect(installedBytes()).toBe(STAGED_BYTES);
    await expectStillGated(
      harness.registerEntered.promise,
      "the service was asked to come back up",
    );

    // 4. Everything completes once the last barrier opens.
    afterSwapGate.release();
    const outcome = await applyPromise;

    expect(outcome.outcome).toBe("applied");
    expect(harness.order).toEqual([
      "controller.stop",
      "hooks.beforeSwapCommit",
      "hooks.afterSwap",
      "controller.install",
    ]);
    expect(mocks.busyCheckCalls).toBe(1);
    // The wrapper's own two contributions, through the real lifecycle: the
    // capability verifier, and the adoption publisher, which the lifecycle
    // invokes for real immediately before the registration start (D-15).
    expect(mocks.verifyCapabilityCalls).toBeGreaterThan(0);
    expect(mocks.adoptionPublishedFor).toEqual(["ai.traycer.host"]);
    // Falsification: replace the real `beforeSwapCommit` forwarding in
    // `service/install-lifecycle.ts` with `async () => {}` and step 3's
    // `installedBytes()` check reddens (nothing was holding the swap, so it
    // already ran) along with the order assertion. Drop the `await` before
    // `opts.lifecycle.beforeSwapCommit()` in `commitInstallFromSource`, or
    // before `options.hooks.afterSwap()` in the lifecycle, and step 2 or
    // step 3's `expectStillGated` reddens.
  });

  it("never reaches beforeSwapCommit when the real stop denies, and swaps nothing", async () => {
    await writeInstall("1.0.0");
    await writeStaged("2.0.0");
    const harness = makeController(Promise.resolve());
    // A busy host's cooperative refusal, raised where the real controller
    // raises it.
    const denyingController: ServiceController = {
      ...harness.controller,
      relaunchRegistration: async () => ({ kind: "registered" as const }),
      stop: async () => {
        harness.order.push("controller.stop");
        throw Object.assign(new Error("host is busy"), {
          code: "E_HOST_BUSY",
        });
      },
    };
    mocks.controller = denyingController;
    let beforeSwapCommitCalled = false;

    await expect(
      applyHostWithAttempt(fakeCapability, fakeContenderOptions, "terminal", {
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        acceptStoreFormatLoss: false,
        onProgress: () => {},
        expectedStagedVersion: null,
        onWillCommitStaged: null,
        onWillDisruptHost: null,
        hooks: {
          beforeSwapCommit: async () => {
            beforeSwapCommitCalled = true;
          },
          afterSwap: async () => {},
        },
      }),
    ).rejects.toThrow("host is busy");

    expect(harness.order).toEqual(["controller.stop"]);
    expect(beforeSwapCommitCalled).toBe(false);
    expect(installedBytes()).toBe(INSTALLED_BYTES);
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
    // Falsification: forward `beforeSwapCommit` from the lifecycle's
    // `beforeSwap` instead of its own member, or move its await ahead of
    // the stop in `commitInstallFromSource`, and this flips to `true`.
  });

  it("carries the staged update intent and keeps a typed stop refusal ahead of the swap", async () => {
    await writeInstall("1.0.0");
    await writeStaged("2.0.0");
    const harness = makeController(Promise.resolve());
    const typedRefusal = cliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED,
      message: "update verification refused",
      details: null,
      exitCode: 1,
    });
    mocks.controller = {
      ...harness.controller,
      stop: async (_label, options) => {
        harness.order.push("controller.stop");
        harness.stopOptions.current = options;
        throw typedRefusal;
      },
    };
    let beforeSwapCommitCalled = false;

    await expect(
      applyHostWithAttempt(fakeCapability, fakeContenderOptions, "terminal", {
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        acceptStoreFormatLoss: false,
        onProgress: () => {},
        expectedStagedVersion: null,
        onWillCommitStaged: null,
        onWillDisruptHost: null,
        hooks: {
          beforeSwapCommit: async () => {
            beforeSwapCommitCalled = true;
          },
          afterSwap: async () => {},
        },
      }),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED });

    expect(harness.stopOptions.current).toHaveProperty("stagedUpdate", true);
    expect(harness.order).toEqual(["controller.stop"]);
    expect(beforeSwapCommitCalled).toBe(false);
    expect(installedBytes()).toBe(INSTALLED_BYTES);
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("T6: beforeSwapCommit REJECTING after the stop still swaps and restarts, then surfaces the error", async () => {
    // The hooks are durable bookkeeping writes, and `phaseWrite` rejects for
    // more than exotic I/O: another actor bumping the generation between the
    // claim and this write, a record gone unreadable, a durability error after
    // the rename, the marker mirror throwing after the record committed - all
    // arrive as `E_HOST_INSTALL_RECORD_INVALID`, and nothing above catches.
    // The old behaviour threw here, which left the machine STOPPED on the OLD
    // bytes because a write ABOUT the work was refused.
    // Falsification (the ablation): rethrow at the `beforeSwapCommit` capture
    // in `commitInstallFromSource` instead of holding the error, and the swap,
    // the restart and the order assertion all redden together.
    await writeInstall("1.0.0");
    await writeStaged("2.0.0");
    const harness = makeController(Promise.resolve());
    mocks.controller = harness.controller;
    const refusal = Object.assign(
      new Error("host update: the attempt record refused a applying write"),
      { code: "E_HOST_INSTALL_RECORD_INVALID" },
    );
    let afterSwapCalled = false;

    await expect(
      applyHostWithAttempt(fakeCapability, fakeContenderOptions, "terminal", {
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        acceptStoreFormatLoss: false,
        onProgress: () => {},
        expectedStagedVersion: null,
        onWillCommitStaged: null,
        onWillDisruptHost: null,
        hooks: {
          beforeSwapCommit: async () => {
            harness.order.push("hooks.beforeSwapCommit");
            throw refusal;
          },
          afterSwap: async () => {
            harness.order.push("hooks.afterSwap");
            afterSwapCalled = true;
          },
        },
      }),
      // Surfaced with its OWN code and message - never swallowed, never
      // replaced by a summary of it.
    ).rejects.toBe(refusal);

    // The bytes are placed and the host was asked to come back: the whole
    // point of holding the error rather than throwing it where it happened.
    expect(installedBytes()).toBe(STAGED_BYTES);
    expect(afterSwapCalled).toBe(true);
    expect(harness.order).toEqual([
      "controller.stop",
      "hooks.beforeSwapCommit",
      "hooks.afterSwap",
      "controller.install",
    ]);
  });

  it("T6: afterSwap REJECTING still runs the post-swap actuators, then surfaces the error", async () => {
    // The caller's hook runs at the TOP of the lifecycle's own `afterSwap`, so
    // a rejection propagating from there skipped every actuator below it - the
    // machine ended up on NEW bytes with nothing registered and nothing
    // started. The capture is inside the lifecycle for exactly that reason.
    // Falsification (the ablation): delete the lifecycle-internal capture in
    // `createServiceInstallLifecycle.afterSwap` and `controller.install`
    // disappears from the order.
    await writeInstall("1.0.0");
    await writeStaged("2.0.0");
    const harness = makeController(Promise.resolve());
    mocks.controller = harness.controller;
    const refusal = Object.assign(
      new Error("host update: the attempt record refused a restarting write"),
      { code: "E_HOST_INSTALL_RECORD_INVALID" },
    );

    await expect(
      applyHostWithAttempt(fakeCapability, fakeContenderOptions, "terminal", {
        environment: ENV,
        command: "host apply",
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        acceptStoreFormatLoss: false,
        onProgress: () => {},
        expectedStagedVersion: null,
        onWillCommitStaged: null,
        onWillDisruptHost: null,
        hooks: {
          beforeSwapCommit: async () => {
            harness.order.push("hooks.beforeSwapCommit");
          },
          afterSwap: async () => {
            harness.order.push("hooks.afterSwap");
            throw refusal;
          },
        },
      }),
    ).rejects.toBe(refusal);

    expect(installedBytes()).toBe(STAGED_BYTES);
    // `controller.install` is the actuator that used to be skipped.
    expect(harness.order).toEqual([
      "controller.stop",
      "hooks.beforeSwapCommit",
      "hooks.afterSwap",
      "controller.install",
    ]);
  });
});

describe("createBytesOnlyInstallLifecycle forwarding, through the real commit", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-apply-real-lifecycle-"));
    mocks.sandboxHome = sandboxRoot;
    mocks.controller = null;
  });

  afterEach(() => {
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  it("holds the swap behind its forwarded beforeSwapCommit and returns only after afterSwap resolves", async () => {
    // The bytes-only lifecycle starts nothing of its own, so its `afterSwap`
    // IS the caller's barrier - which is exactly why its forwarding needs
    // pinning separately: a dropped await here has no service actuator
    // downstream to notice.
    const sourceDir = join(sandboxRoot, "pre-staged");
    mkdirSync(sourceDir, { recursive: true });
    const executablePath = join(sourceDir, "traycer-host");
    writeFileSync(executablePath, STAGED_BYTES);
    await writeInstall("1.0.0");

    const harness = makeController(Promise.resolve());
    const order: string[] = [];
    const swapProgressSeen = makeBarrierGate();
    const commitHookEntered = makeBarrierGate();
    const commitHookGate = makeBarrierGate();
    const afterSwapEntered = makeBarrierGate();
    const afterSwapGate = makeBarrierGate();

    const lifecycle = createBytesOnlyInstallLifecycle(
      harness.controller,
      {
        id: "ai.traycer.host",
        displayName: "Traycer Host",
        environment: ENV,
        devSlot: null,
      },
      false,
      {
        beforeSwapCommit: async () => {
          order.push("hooks.beforeSwapCommit");
          commitHookEntered.release();
          await commitHookGate.promise;
        },
        afterSwap: async () => {
          order.push("hooks.afterSwap");
          afterSwapEntered.release();
          await afterSwapGate.promise;
        },
      },
    );

    const commitPromise = commitInstallFromSource({
      freshWindowsSlot: false,
      environment: ENV,
      sourceDir,
      executablePath,
      executableSha256: null,
      version: "2.0.0",
      runtimeVersion: null,
      acquiredFromLocalSource: true,
      source: { kind: "local-file", value: sourceDir },
      archiveSha256: null,
      signatureVerifiedAt: new Date().toISOString(),
      signatureKeyId: "local-file:unsigned",
      sizeBytes: 0,
      onProgress: (info) => {
        if (info.stage === "swap") swapProgressSeen.release();
      },
      lifecycle,
      onCommitted: () => {},
      verifyMutationCapability: async () => undefined,
      onWillSwap: null,
      targetRegistryEntry: null,
      storeFormatFloor: ungatedStoreFormatFloorEvidence("host apply", false),
      onSwapCommitted: null,
    });

    await expectReached(commitHookEntered.promise, "beforeSwapCommit");
    await expectStillGated(swapProgressSeen.promise, "the swap started");
    expect(installedBytes()).toBe(INSTALLED_BYTES);

    commitHookGate.release();
    await expectReached(afterSwapEntered.promise, "the post-swap hook");
    expect(installedBytes()).toBe(STAGED_BYTES);
    // The commit itself must not resolve while the post-swap barrier is
    // open - the caller's write has to land before its caller moves on.
    const commitSettled = makeBarrierGate();
    void commitPromise.then(() => commitSettled.release());
    await expectStillGated(commitSettled.promise, "the commit resolved");

    afterSwapGate.release();
    const { record } = await commitPromise;

    expect(record.version).toBe("2.0.0");
    expect(order).toEqual(["hooks.beforeSwapCommit", "hooks.afterSwap"]);
    // This lifecycle asks for no START of its own on any platform. What it
    // does ask for is platform-dependent, so the assertion is too
    // (CodeRabbit T4): `createBytesOnlyInstallLifecycle.beforeSwap` returns
    // immediately off win32, and on win32 stops the service because a running
    // host holds the executable open against the swap rename. Asserting `[]`
    // unconditionally made this suite fail on a Windows developer's machine.
    // No CI job runs THIS suite on Windows - `test-windows-cli-exit` does
    // run vitest there now (clients/shared's denied-read test), but no
    // traycer-cli suite - so nothing here was red; the suite simply could
    // not be trusted where the branch it covers actually executes.
    expect(harness.order).toEqual(
      process.platform === "win32" ? ["controller.stop"] : [],
    );
    // Falsification: replace either forwarding in
    // `createBytesOnlyInstallLifecycle` with an async no-op, or drop an
    // await around it, and one of the three gates above reddens.
  });
});
