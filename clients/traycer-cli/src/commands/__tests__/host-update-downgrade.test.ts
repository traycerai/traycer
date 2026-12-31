import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { Environment } from "../../runner/environment";
import type { ServiceInstallLifecycleState } from "../../service/install-lifecycle";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const mocks = vi.hoisted(() => ({
  sandboxHome: "",
  createDefaultRegistryClientMock: vi.fn(),
  busy: false,
  beforeSwapError: false,
  lifecycleCalls: [] as Array<{
    readonly force: boolean;
    readonly onWillStopHost: (() => void) | null;
  }>,
  gateStoreFormatFloorMock: vi.fn(),
  serviceManagerMayRespawnMock: vi.fn(),
  fetchTextMock: vi.fn(),
  // The host-start adoption publisher the commit facade hands the install
  // lifecycle (`setHostStartAdoptionPublisher`), and the origin each proof it
  // published carried. The real lifecycle calls the publisher at its
  // post-swap service spawn; the stand-in below only records it.
  adoptionPublisher: null as
    | ((serviceLabel: string) => Promise<unknown>)
    | null,
  publishedOrigins: [] as string[],
}));

// Only the publication is replaced: it records the proof's origin and hands
// back an immediately-satisfied lease instead of waiting on a service child.
vi.mock("../../host/host-start-adoption", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/host-start-adoption")>();
  return {
    ...actual,
    publishHostStartAdoption: async (
      _capability: unknown,
      _contenderOptions: unknown,
      _serviceLabel: string,
      origin: string,
    ) => {
      mocks.publishedOrigins.push(origin);
      return {
        waitForSpawn: async () => undefined,
        cancel: async () => undefined,
      };
    },
  };
});

// The real store-format floor (kept real below) consults the registry on
// every genuine downgrade: `lookupPublishedStoreFormats` fetches the LIVE
// `versions.json` from GitHub Releases, under a 5 s watchdog that equals
// vitest's default test timeout. Left real, every downgrade case here is a
// network round trip, and one slow CDN reply kills the case before the
// watchdog's own fallback can land (seen on `main` CI, 2026-09-14). Stubbed
// to an unreachable registry: the floor logs the miss and resolves from its
// fixed table - the same answer the live manifest gives these fixture
// versions, which publish no store formats.
vi.mock("../../registry/fetch-resource", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../registry/fetch-resource")>();
  return {
    ...actual,
    fetchText: (...callArgs: Parameters<typeof actual.fetchText>) =>
      mocks.fetchTextMock(...callArgs),
  };
});

// The commit tail's post-stop check asks `serviceManagerMayRespawn` (the
// `service/index.ts` facade) and, since the settle-wait, POLLS it for up to
// 15 s while it answers "may respawn". Left real it reads the developer's own
// launchd/systemd state - on a machine with a loaded Traycer job every commit
// here would sit through that window and time the test out. Stubbed to
// "cannot respawn", the ordinary quiescent machine these fixtures assume.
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

// Real by default (the sandboxed `hostHomeDir` below points it at an empty
// temp tree, which the floor clears unconditionally) - mocked only for the
// gate-site test that proves a refusal here happens BEFORE any bytes are
// staged, which a real empty sandbox can never observe.
vi.mock("../../host/store-format-floor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/store-format-floor")>();
  return {
    ...actual,
    gateStoreFormatFloor: (
      ...callArgs: Parameters<typeof actual.gateStoreFormatFloor>
    ) =>
      mocks.gateStoreFormatFloorMock.getMockImplementation() === undefined
        ? actual.gateStoreFormatFloor(...callArgs)
        : mocks.gateStoreFormatFloorMock(...callArgs),
  };
});

// Keep the real staging and commit primitives, but route their host paths to a
// disposable tree. The downgrade helper must therefore replace real bytes and
// records, not merely pass a version through a mocked apply function.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => mocks.sandboxHome || actual.tmpdir(),
  };
});

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    hostHomeDir: (environment: Environment) =>
      join(mocks.sandboxHome, "host", environment),
    hostInstallDir: (environment: Environment) =>
      join(mocks.sandboxHome, "host", environment, "install"),
    hostInstallRecordPath: (environment: Environment) =>
      join(mocks.sandboxHome, "host", environment, "install", "install.json"),
    hostStagingRoot: (environment: Environment) =>
      join(mocks.sandboxHome, "host", environment, "install-staging"),
    hostStagedDir: (environment: Environment) =>
      join(mocks.sandboxHome, "host", environment, "staged"),
    hostStagedRecordPath: (environment: Environment) =>
      join(mocks.sandboxHome, "host", environment, "staged", "staged.json"),
    hostDownloadCacheDir: (environment: Environment) =>
      join(mocks.sandboxHome, "host", environment, "download-cache"),
    ensureHostHomeDir: async (environment: Environment) => {
      mkdirSync(join(mocks.sandboxHome, "host", environment), {
        recursive: true,
      });
    },
    ensureHostInstallDir: async (environment: Environment) => {
      mkdirSync(join(mocks.sandboxHome, "host", environment, "install"), {
        recursive: true,
      });
    },
    ensureHostStagingRoot: async (environment: Environment) => {
      mkdirSync(
        join(mocks.sandboxHome, "host", environment, "install-staging"),
        { recursive: true },
      );
    },
  };
});

vi.mock("../../registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../registry")>();
  return {
    ...actual,
    createDefaultRegistryClient: mocks.createDefaultRegistryClientMock,
  };
});

// The helper's real stage/commit primitives still run, while the contender
// facade is reduced to a live capability callback so this suite focuses on
// staging, the busy gate, swap, and cleanup rather than lock-process setup.
vi.mock("../../host/update-contender", () => ({
  withCliUpdateExecutionSegment: async (
    _options: unknown,
    run: (capability: { readonly hostHomeDir: string }) => Promise<unknown>,
  ) => run({ hostHomeDir: mocks.sandboxHome }),
  withCliAttemptMutation: async (
    _capability: unknown,
    _options: unknown,
    run: () => Promise<unknown>,
  ) => run(),
  requireCliUpdateMutationCapability: async () => undefined,
}));

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async () => {
    if (mocks.busy) throw new Error("host is busy");
  },
}));

vi.mock("../../service/install-lifecycle", () => ({
  createServiceInstallLifecycle: (options: {
    // The production lifecycle forwards the caller's `InstallPhaseHooks` at
    // the two barriers of the same name, so this stand-in does too: without
    // that the `beforeSwapCommit` pins below would assert against a hook
    // nothing calls.
    readonly hooks: {
      readonly beforeSwapCommit: () => Promise<void>;
      readonly afterSwap: () => Promise<void>;
    };
    readonly force: boolean;
    readonly onWillStopHost: (() => void) | null;
  }) => {
    mocks.lifecycleCalls.push({
      force: options.force,
      onWillStopHost: options.onWillStopHost,
    });
    const state = {
      priorState: "running" as ServiceInstallLifecycleState["priorState"],
      stoppedBeforeSwap: false,
      postSwapAction: "none" as ServiceInstallLifecycleState["postSwapAction"],
      postSwapError: null as ServiceInstallLifecycleState["postSwapError"],
      postSwapWarning: null as ServiceInstallLifecycleState["postSwapWarning"],
    };
    return {
      state,
      lifecycle: {
        beforeSwap: async () => {
          if (mocks.beforeSwapError) throw new Error("precommit failed");
          state.stoppedBeforeSwap = true;
        },
        beforeSwapCommit: async () => {
          await options.hooks.beforeSwapCommit();
        },
        afterSwap: async () => {
          state.postSwapAction = "install";
          await options.hooks.afterSwap();
        },
        swapLockRecovery: null,
        setHostStartAdoptionPublisher: (
          publish: (serviceLabel: string) => Promise<unknown>,
        ) => {
          mocks.adoptionPublisher = publish;
        },
      },
    };
  },
}));

import {
  readHostInstallRecord,
  writeHostInstallRecord,
} from "../../manifest/host-install";
import { NO_INSTALL_PHASE_HOOKS } from "../../installer/install";
import { installHostDowngrade } from "../host-update-downgrade";

const ENV: Environment = "production";

function installDir(): string {
  return join(mocks.sandboxHome, "host", ENV, "install");
}

function stagingRoot(): string {
  return join(mocks.sandboxHome, "host", ENV, "install-staging");
}

function downloadCache(): string {
  return join(mocks.sandboxHome, "host", ENV, "download-cache");
}

function record(version: string): HostInstallRecord {
  return {
    installId: `install-${version}`,
    version,
    runtimeVersion: null,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 3,
    executablePath: join(installDir(), "traycer-host"),
    executableSha256: null,
  };
}

function configureRegistry(version: string, bytes: string): void {
  mkdirSync(downloadCache(), { recursive: true });
  const archivePath = join(downloadCache(), "traycer-host");
  writeFileSync(archivePath, bytes);
  writeFileSync(
    `${archivePath}.owner`,
    JSON.stringify({ pid: process.pid, startedAtMs: null }),
  );
  mocks.createDefaultRegistryClientMock.mockResolvedValue({
    resolveAsset: async () => ({
      entry: { version },
      asset: { sizeBytes: Buffer.byteLength(bytes) },
    }),
    downloadAndVerify: async (
      _entry: unknown,
      _asset: unknown,
      onProgress: (progress: {
        readonly downloadedBytes: number;
        readonly totalBytes: number;
      }) => void,
    ) => {
      onProgress({
        downloadedBytes: Buffer.byteLength(bytes),
        totalBytes: Buffer.byteLength(bytes),
      });
      return {
        archivePath,
        archiveSha256: "b".repeat(64),
        signatureKeyId: "test-key",
        signatureVerifiedAt: "2026-01-02T00:00:00.000Z",
      };
    },
  });
}

async function writeInstalled(version: string, bytes: string): Promise<void> {
  mkdirSync(installDir(), { recursive: true });
  writeFileSync(join(installDir(), "traycer-host"), bytes);
  await writeHostInstallRecord(ENV, record(version));
}

const noopProgress = (): void => undefined;

describe("installHostDowngrade", () => {
  beforeEach(() => {
    mocks.sandboxHome = mkdtempSync(join(tmpdir(), "traycer-host-downgrade-"));
    mocks.busy = false;
    mocks.beforeSwapError = false;
    mocks.lifecycleCalls = [];
    mocks.adoptionPublisher = null;
    mocks.publishedOrigins = [];
    mocks.fetchTextMock.mockRejectedValue(
      new Error("registry unreachable in this sandbox"),
    );
  });

  afterEach(() => {
    rmSync(mocks.sandboxHome, { recursive: true, force: true });
    vi.resetAllMocks();
  });

  it("hands the install lifecycle a publisher whose proof records `maintenance`", async () => {
    // Lifecycle modes: a downgrade is a `host update` leg - it replaces
    // the bytes of a run that already existed - so the relaunch after the
    // swap records `maintenance` in the proof the supervisor consumes,
    // whoever invoked the update.
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");

    const outcome = await installHostDowngrade({
      environment: ENV,
      version: "1.2.0",
      force: false,
      acceptStoreFormatLoss: false,
      onProgress: noopProgress,
      onBeforeCommit: async () => undefined,
      onWillDisruptHost: () => undefined,
      beforeExtract: async () => undefined,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    expect(outcome.outcome).toBe("applied");

    // What the real lifecycle does at its post-swap service spawn.
    const publish = mocks.adoptionPublisher;
    if (publish === null) {
      throw new Error("the commit never handed the lifecycle a publisher");
    }
    await publish("ai.traycer.host");
    expect(mocks.publishedOrigins).toEqual(["maintenance"]);
  });

  it("stages and commits lower-version bytes over the current install, preserving force", async () => {
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");

    const outcome = await installHostDowngrade({
      environment: ENV,
      version: "1.2.0",
      force: true,
      acceptStoreFormatLoss: false,
      onProgress: noopProgress,
      onBeforeCommit: async () => undefined,
      onWillDisruptHost: () => undefined,
      beforeExtract: async () => undefined,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    expect(outcome.outcome).toBe("applied");
    if (outcome.outcome !== "applied") throw new Error("unreachable");
    expect(outcome.previous?.version).toBe("1.3.0-rc.1");
    expect(outcome.record.version).toBe("1.2.0");
    expect(readFileSync(join(installDir(), "traycer-host"), "utf8")).toBe(
      "new",
    );
    expect(mocks.lifecycleCalls).toMatchObject([{ force: true }]);
    expect(await readHostInstallRecord(ENV)).toMatchObject({
      version: "1.2.0",
    });
  });

  it("re-derives the install record under its lock: the requested version already installed by another actor is a no-op - no commit, no busy gate, no onBeforeCommit, the owned staged tree discarded", async () => {
    // The caller decided "requested below installed" before this lock. An
    // explicit `host update 1.2.0` of another actor landed meanwhile.
    // Falsification: drop the under-lock version check and identical bytes
    // are committed over the install with a lifecycle stop/start.
    await writeInstalled("1.2.0", "old");
    configureRegistry("1.2.0", "new");
    mocks.busy = true;
    let onBeforeCommitCalls = 0;

    const outcome = await installHostDowngrade({
      environment: ENV,
      version: "1.2.0",
      force: false,
      acceptStoreFormatLoss: false,
      onProgress: noopProgress,
      onBeforeCommit: async () => {
        onBeforeCommitCalls += 1;
      },
      onWillDisruptHost: () => undefined,
      beforeExtract: async () => undefined,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    expect(outcome).toEqual({ outcome: "no-op", installedVersion: "1.2.0" });
    expect(onBeforeCommitCalls).toBe(0);
    expect(mocks.lifecycleCalls).toEqual([]);
    expect(readFileSync(join(installDir(), "traycer-host"), "utf8")).toBe(
      "old",
    );
    expect(await readHostInstallRecord(ENV)).toMatchObject({
      version: "1.2.0",
    });
    expect(readdirSync(stagingRoot())).toEqual([]);
  });

  it("hands ONE disruption boundary to both actuators - the lifecycle's onWillStopHost and the commit's onWillSwap - and it fires before the install record changes", async () => {
    // The downgrade forwards `onWillDisruptHost` to the lifecycle
    // (`onWillStopHost`, fired before the stop under its authority check -
    // mocked here, so the identity is what this half pins) and to the
    // commit (`onWillSwap`, fired after the pre-swap verify - real here,
    // so the ORDER is what that half pins: the record read inside the
    // callback is still the old install). Falsification: drop either
    // forward in `installHostDowngrade` - the identity assertion or the
    // call count below goes red.
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");
    // The hook is synchronous, so what it can observe is read synchronously:
    // the installed bytes at the instant it fires.
    const bytesAtCall: string[] = [];
    const onWillDisruptHost = (): void => {
      bytesAtCall.push(
        readFileSync(join(installDir(), "traycer-host"), "utf8"),
      );
    };
    await installHostDowngrade({
      environment: ENV,
      version: "1.2.0",
      force: false,
      acceptStoreFormatLoss: false,
      onProgress: noopProgress,
      onBeforeCommit: async () => undefined,
      onWillDisruptHost,
      beforeExtract: async () => undefined,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    expect(mocks.lifecycleCalls).toHaveLength(1);
    expect(mocks.lifecycleCalls[0].onWillStopHost).toBe(onWillDisruptHost);
    // The real commit fired the same function exactly once (`onWillSwap`),
    // while the old bytes were still installed; the mocked lifecycle never
    // calls its copy, so the count isolates the commit's forward.
    expect(bytesAtCall).toEqual(["old"]);
    expect(readFileSync(join(installDir(), "traycer-host"), "utf8")).toBe(
      "new",
    );
  });

  it("checks busy before commit and discards the owned staged tree without replacing the install", async () => {
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");
    mocks.busy = true;

    await expect(
      installHostDowngrade({
        environment: ENV,
        version: "1.2.0",
        force: false,
        acceptStoreFormatLoss: false,
        onProgress: noopProgress,
        onBeforeCommit: async () => undefined,
        onWillDisruptHost: () => undefined,
        beforeExtract: async () => undefined,
        hooks: NO_INSTALL_PHASE_HOOKS,
      }),
    ).rejects.toThrow("host is busy");

    expect(readFileSync(join(installDir(), "traycer-host"), "utf8")).toBe(
      "old",
    );
    expect(await readHostInstallRecord(ENV)).toMatchObject({
      version: "1.3.0-rc.1",
    });
    expect(readdirSync(stagingRoot())).toEqual([]);
  });

  it("cleans the owned staged tree when the precommit lifecycle fails", async () => {
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");
    mocks.beforeSwapError = true;

    await expect(
      installHostDowngrade({
        environment: ENV,
        version: "1.2.0",
        force: false,
        acceptStoreFormatLoss: false,
        onProgress: noopProgress,
        onBeforeCommit: async () => undefined,
        onWillDisruptHost: () => undefined,
        beforeExtract: async () => undefined,
        hooks: NO_INSTALL_PHASE_HOOKS,
      }),
    ).rejects.toThrow("precommit failed");

    expect(readFileSync(join(installDir(), "traycer-host"), "utf8")).toBe(
      "old",
    );
    expect(existsSync(join(stagingRoot(), "install-"))).toBe(false);
    expect(readdirSync(stagingRoot())).toEqual([]);
  });

  it("invokes onBeforeCommit exactly once, after the busy gate and before the commit lands", async () => {
    // `onBeforeCommit` is `host update`'s marker-takeover hook, run under
    // the mutation lock AFTER the busy gate and immediately before the
    // commit - the first point at which this command is the only updater
    // acting AND has committed to acting (a busy refusal must come first,
    // so a parked run never seizes a marker for work it then does not do).
    // Observing the install record from INSIDE the callback (rather than
    // just counting calls) pins the "before the commit" half: a call that
    // ran after the swap would see the NEW version already committed.
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");
    mocks.busy = false;
    let beforeCommitCalls = 0;
    let installedVersionAtCallTime: string | undefined;

    await installHostDowngrade({
      environment: ENV,
      version: "1.2.0",
      force: false,
      acceptStoreFormatLoss: false,
      onProgress: noopProgress,
      onBeforeCommit: async () => {
        beforeCommitCalls += 1;
        const installed = await readHostInstallRecord(ENV);
        installedVersionAtCallTime = installed?.version;
      },
      onWillDisruptHost: () => undefined,
      beforeExtract: async () => undefined,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    expect(beforeCommitCalls).toBe(1);
    expect(installedVersionAtCallTime).toBe("1.3.0-rc.1");
    expect(readFileSync(join(installDir(), "traycer-host"), "utf8")).toBe(
      "new",
    );
  });

  it("is NOT called when the busy gate throws - a parked run never seizes the marker for work it then does not do", async () => {
    // Falsification: move the `onBeforeCommit()` call in
    // `installHostDowngrade` to before `assertHostNotBusy` and
    // `beforeCommitCalls` below goes to 1 even though the run is busy.
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");
    mocks.busy = true;
    let beforeCommitCalls = 0;

    await expect(
      installHostDowngrade({
        environment: ENV,
        version: "1.2.0",
        force: false,
        acceptStoreFormatLoss: false,
        onProgress: noopProgress,
        onBeforeCommit: async () => {
          beforeCommitCalls += 1;
        },
        onWillDisruptHost: () => undefined,
        beforeExtract: async () => undefined,
        hooks: NO_INSTALL_PHASE_HOOKS,
      }),
    ).rejects.toThrow("host is busy");

    expect(beforeCommitCalls).toBe(0);
    expect(readFileSync(join(installDir(), "traycer-host"), "utf8")).toBe(
      "old",
    );
  });

  it("invokes hooks.beforeSwapCommit exactly once, after the busy gate and before the commit lands", async () => {
    // `hooks.beforeSwapCommit` is the attempt-driving caller's `applying`
    // barrier (ticket 03). It sits one step LATER than `onBeforeCommit`
    // above - that one runs before the cooperative stop, this one only once
    // that stop has resolved - and both are before the commit, which is what
    // this pins. Observing the install record from INSIDE the callback
    // (rather than just counting calls) pins the "before the commit" half: a
    // call that ran after the swap would see the NEW version already
    // committed.
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");
    mocks.busy = false;
    let barrierCalls = 0;
    let installedVersionAtCallTime: string | undefined;

    await installHostDowngrade({
      environment: ENV,
      version: "1.2.0",
      force: false,
      acceptStoreFormatLoss: false,
      onProgress: noopProgress,
      onBeforeCommit: async () => undefined,
      onWillDisruptHost: () => undefined,
      beforeExtract: async () => undefined,
      hooks: {
        beforeSwapCommit: async () => {
          barrierCalls += 1;
          const installed = await readHostInstallRecord(ENV);
          installedVersionAtCallTime = installed?.version;
        },
        afterSwap: async () => undefined,
      },
    });

    expect(barrierCalls).toBe(1);
    expect(installedVersionAtCallTime).toBe("1.3.0-rc.1");
    expect(readFileSync(join(installDir(), "traycer-host"), "utf8")).toBe(
      "new",
    );
    // Falsification: drop the `beforeSwapCommit` forwarding from
    // `createServiceInstallLifecycle` and `barrierCalls` stays 0; move it
    // after the swap and `installedVersionAtCallTime` becomes "1.2.0".
  });

  it("never reaches hooks.beforeSwapCommit when the busy gate throws", async () => {
    // Falsification: move the busy gate in `installHostDowngradeInSegment`
    // to after `commitHostInstallSourceWithAttempt` and `barrierCalls` below
    // goes to 1 even though the run is busy.
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");
    mocks.busy = true;
    let barrierCalls = 0;

    await expect(
      installHostDowngrade({
        environment: ENV,
        version: "1.2.0",
        force: false,
        acceptStoreFormatLoss: false,
        onProgress: noopProgress,
        onBeforeCommit: async () => undefined,
        onWillDisruptHost: () => undefined,
        beforeExtract: async () => undefined,
        hooks: {
          beforeSwapCommit: async () => {
            barrierCalls += 1;
          },
          afterSwap: async () => undefined,
        },
      }),
    ).rejects.toThrow("host is busy");

    expect(barrierCalls).toBe(0);
  });

  it("reaches beforeExtract on the private staging path, before any commit", async () => {
    // The verified-bytes barrier: the private source is staged and verified
    // on THIS arm too, so an attempt-driving caller reaches `preparing` here
    // exactly as it does on the shared stage.
    await writeInstalled("1.3.0-rc.1", "old");
    configureRegistry("1.2.0", "new");
    mocks.busy = false;
    const order: string[] = [];

    await installHostDowngrade({
      environment: ENV,
      version: "1.2.0",
      force: false,
      acceptStoreFormatLoss: false,
      onProgress: noopProgress,
      onBeforeCommit: async () => {
        order.push("onBeforeCommit");
      },
      onWillDisruptHost: () => undefined,
      beforeExtract: async () => {
        order.push("beforeExtract");
      },
      hooks: {
        beforeSwapCommit: async () => {
          order.push("beforeSwapCommit");
        },
        afterSwap: async () => {
          order.push("afterSwap");
        },
      },
    });

    expect(order).toEqual([
      "beforeExtract",
      "onBeforeCommit",
      "beforeSwapCommit",
      "afterSwap",
    ]);
    // Falsification: stop forwarding `beforeExtract` into
    // `stageHostInstallSource` and it drops out of `order` entirely; hand it
    // to the lifecycle instead and it moves behind `onBeforeCommit`.
  });

  it("consults the store-format floor before staging, and refuses without ever reaching the registry when the floor refuses", async () => {
    await writeInstalled("1.3.0-rc.4", "old");
    mocks.gateStoreFormatFloorMock.mockRejectedValue(
      Object.assign(new Error("host update: refusing to install host 1.2.0"), {
        code: "E_HOST_STORE_FORMAT_FLOOR",
      }),
    );

    await expect(
      installHostDowngrade({
        environment: ENV,
        version: "1.2.0",
        force: true,
        acceptStoreFormatLoss: false,
        onProgress: noopProgress,
        onBeforeCommit: async () => undefined,
        onWillDisruptHost: () => undefined,
        beforeExtract: async () => undefined,
        hooks: NO_INSTALL_PHASE_HOOKS,
      }),
    ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

    expect(mocks.gateStoreFormatFloorMock).toHaveBeenCalledTimes(1);
    expect(mocks.gateStoreFormatFloorMock.mock.calls[0]?.[0]).toMatchObject({
      targetVersion: "1.2.0",
      installedProvenance: { recordVersion: expect.any(String) },
      site: "host update",
    });
    // Nothing downstream of the refused gate ran - not even a network
    // client was constructed, let alone a download or a stage.
    expect(mocks.createDefaultRegistryClientMock).not.toHaveBeenCalled();
  });

  // Final hold model: the downgrade write now happens INSIDE
  // `installHostDowngradeInSegment` itself, at the committed-swap boundary
  // under `withCliAttemptMutation` - not in `downgradeArm`'s `afterSwap` hook
  // (which no longer touches the hold at all). Exercised against the real
  // `holdVersionIfDowngrade`/`readHostHeldVersion`, not a mock, since the
  // point is the record on disk.
  describe("version hold", () => {
    // `ensureHostHomeDir` is overridden above to this suite's own
    // `mocks.sandboxHome/host/<env>` tree, but the hold record's actual path
    // comes from the PROTOCOL package's own (unmocked) `hostInstallHomeDir`,
    // which resolves through the real (mocked-at-call-time) `os.homedir()`
    // to `mocks.sandboxHome/.traycer/host/<env>` instead - a different root.
    // Pre-creating that real parent keeps the write inside the sandbox
    // rather than relying on the (here, mismatched) override.
    async function heldVersionPath(): Promise<string> {
      const { hostHeldVersionRecordPath } =
        await import("@traycer/protocol/config/installation");
      return hostHeldVersionRecordPath(ENV);
    }

    it("holds the committed version+installId on a genuine downgrade", async () => {
      await writeInstalled("1.3.0", "old");
      configureRegistry("1.2.0", "new");
      const heldPath = await heldVersionPath();
      mkdirSync(join(heldPath, ".."), { recursive: true });

      const outcome = await installHostDowngrade({
        environment: ENV,
        version: "1.2.0",
        force: false,
        acceptStoreFormatLoss: false,
        onProgress: noopProgress,
        onBeforeCommit: async () => undefined,
        onWillDisruptHost: () => undefined,
        beforeExtract: async () => undefined,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      expect(outcome.outcome).toBe("applied");
      if (outcome.outcome !== "applied") throw new Error("unreachable");
      const { readHostHeldVersion } =
        await import("@traycer/protocol/config/installation");
      await expect(readHostHeldVersion(ENV)).resolves.toEqual({
        version: "1.2.0",
        installId: outcome.record.installId,
      });
    });

    // Strict compare: an equal-precedence rebuild (build metadata is
    // ignored per SemVer, so `2.0.0+foo` and `2.0.0+bar` compare `equal`,
    // not `less`) commits new bytes through this same downgrade-capable
    // arm but is NOT a downgrade, and so must not be held.
    it("does not hold an equal-precedence rebuild (2.0.0+foo -> 2.0.0+bar)", async () => {
      await writeInstalled("2.0.0+foo", "old");
      configureRegistry("2.0.0+bar", "new");
      const heldPath = await heldVersionPath();
      mkdirSync(join(heldPath, ".."), { recursive: true });

      const outcome = await installHostDowngrade({
        environment: ENV,
        version: "2.0.0+bar",
        force: false,
        acceptStoreFormatLoss: false,
        onProgress: noopProgress,
        onBeforeCommit: async () => undefined,
        onWillDisruptHost: () => undefined,
        beforeExtract: async () => undefined,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      expect(outcome.outcome).toBe("applied");
      expect(existsSync(heldPath)).toBe(false);
    });
  });
});
