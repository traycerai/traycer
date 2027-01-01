import { spawnSync } from "node:child_process";
import {
  sqliteBindingPath,
  writeRuntimeFixture,
} from "../../installer/__tests__/runtime-fixture";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  readHostHeldVersion,
  type HostInstallRecord,
} from "@traycer/protocol/config/installation";
import type { HostInstallCommitObserver } from "../../installer/install";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { RuntimeContext } from "../../runner/runtime";
import { noopLogger } from "../../logger";
import { reportServiceInstallKeptDisabled } from "../../service/registration-repair";
import { SERVICE_TASK_NOT_OWNED_MESSAGE } from "../../service/platforms/windows-task-gate";
import { SERVICE_KEPT_DISABLED_WARNING } from "../../service/registration-owner";

// Pins the `host ensure` state machine: a lock-free fast no-op when the
// host is already installed + registered + running, and the three
// mutating branches (full install, service-only register, start) keyed
// off the current install record + service status.

// HOME is redirected to a private temp dir BEFORE anything reads it:
// `ensureHost` runs the REAL `provisionHost`, whose update-attempt segment
// takes its lock and reads its attempt record under `hostHomeDir()`, and
// `store/paths` binds `homedir()` at module load. Without this every row
// took (and read) this machine's REAL `~/.traycer/host` lock. The dir is made
// inside the `node:os` factory, so it exists before the first module that
// asks for `homedir()` is evaluated.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = mkdtempSync(
      join(actual.tmpdir(), "traycer-ensure-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

const mocks = vi.hoisted(() => ({
  callOrder: [] as string[],
  stageHostInstallSourceMock: vi.fn(),
  commitHostInstallSourceMock: vi.fn(),
  discardStagedHostInstallSourceMock: vi.fn(),
  currentInstallPlatformMock: vi.fn(),
  resolveBundledHostArchiveMock: vi.fn(),
  readHostInstallRecordMock: vi.fn(),
  resolveServiceCliInvocationMock: vi.fn(),
  createServiceControllerMock: vi.fn(),
  serviceLabelForMock: vi.fn(),
  createServiceInstallLifecycleMock: vi.fn(),
  createBytesOnlyInstallLifecycleMock: vi.fn(),
  withCliLockMock: vi.fn(),
  assertHostNotBusyMock: vi.fn(),
  gateStoreFormatFloorMock: vi.fn(),
  isVersionYankedMock: vi.fn(),
  readBundledHostDescriptorMock: vi.fn(),
  createDefaultRegistryClientMock: vi.fn(),
  fetchManifestMock: vi.fn(),
  publishHostStartAdoptionMock: vi.fn(),
  readServiceRegistrationDisabledMock: vi.fn(),
}));

vi.mock("../../installer", () => ({
  // The two swap barriers this command observes: none. Inlined rather than
  // re-exported from the real module so this factory keeps the installer out
  // of the module graph entirely, which is what it exists for.
  NO_INSTALL_PHASE_HOOKS: {
    beforeSwapCommit: async () => {},
    afterSwap: async () => {},
  },
  stageHostInstallSource: async (
    ...callArgs: Parameters<typeof mocks.stageHostInstallSourceMock>
  ) => {
    mocks.callOrder.push("stage");
    return mocks.stageHostInstallSourceMock(...callArgs);
  },
  commitHostInstallSource: async (
    ...callArgs: Parameters<typeof mocks.commitHostInstallSourceMock>
  ) => {
    mocks.callOrder.push("commit");
    return mocks.commitHostInstallSourceMock(...callArgs);
  },
  discardStagedHostInstallSource: async (
    ...callArgs: Parameters<typeof mocks.discardStagedHostInstallSourceMock>
  ) => {
    mocks.callOrder.push("discard");
    return mocks.discardStagedHostInstallSourceMock(...callArgs);
  },
  currentInstallPlatform: mocks.currentInstallPlatformMock,
}));

// `commitHostInstallSourceWithAttempt` (update-mutation.ts) imports
// `commitHostInstallSource` straight from `../../installer/install`, not
// the barrel above - that direct import bypasses the barrel mock, so the
// REAL committer (and the real attempt-lock machinery it drives) would
// otherwise run against this process's actual host home. Mirror the same
// fake here.
vi.mock("../../installer/install", async (original) => ({
  ...(await original<typeof import("../../installer/install")>()),
  currentInstallPlatform: () => "linux",
  currentInstallArch: () => "x64",
  commitHostInstallSource: async (
    ...callArgs: Parameters<typeof mocks.commitHostInstallSourceMock>
  ) => {
    mocks.callOrder.push("commit");
    return mocks.commitHostInstallSourceMock(...callArgs);
  },
}));

vi.mock("../../installer/bundled-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../installer/bundled-host")>()),
  resolveBundledHostArchive: mocks.resolveBundledHostArchiveMock,
}));

vi.mock("../../installer/bundled-descriptor", () => ({
  readBundledHostDescriptor: mocks.readBundledHostDescriptorMock,
}));

vi.mock("../../registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../registry")>();
  return {
    ...actual,
    createDefaultRegistryClient: mocks.createDefaultRegistryClientMock,
  };
});

vi.mock("../../manifest/host-install", async (original) => ({
  ...(await original<typeof import("../../manifest/host-install")>()),
  readHostInstallRecord: mocks.readHostInstallRecordMock,
}));

// `ensureHost` calls the real `provisionHost`, which calls
// `gateStoreFormatFloor` - unmocked, that resolves `hostHomeDir` from
// `os.homedir()` at module load and walks it for real. This suite pins the
// ensure state machine, not the floor's own semantics (that is
// `store-format-floor.test.ts`, against an explicit temp `hostHome`), so the
// gate is mocked here.
vi.mock("../store-format-floor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../store-format-floor")>();
  return {
    ...actual,
    gateStoreFormatFloor: (
      ...callArgs: Parameters<typeof mocks.gateStoreFormatFloorMock>
    ) => mocks.gateStoreFormatFloorMock(...callArgs),
  };
});

vi.mock("../../service", () => ({
  serviceManagerMayRespawn: async () => false,
  createServiceController: mocks.createServiceControllerMock,
  serviceLabelFor: mocks.serviceLabelForMock,
}));

vi.mock("../../service/cli-binary", () => ({
  resolveServiceCliInvocation: mocks.resolveServiceCliInvocationMock,
}));

vi.mock("../../service/install-lifecycle", () => ({
  createServiceInstallLifecycle: mocks.createServiceInstallLifecycleMock,
  createBytesOnlyInstallLifecycle: mocks.createBytesOnlyInstallLifecycleMock,
}));

vi.mock("../../store/cli-lock", () => ({
  withCliLock: mocks.withCliLockMock,
}));

vi.mock("../busy-check", () => ({
  assertHostNotBusy: mocks.assertHostNotBusyMock,
}));

// Mock only the read. Default to `not-disabled` so unrelated cases still
// exercise runStart escalation.
vi.mock("../../service/registration-disabled", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../service/registration-disabled")
    >();
  return {
    ...actual,
    readServiceRegistrationDisabled: (
      ...callArgs: Parameters<typeof mocks.readServiceRegistrationDisabledMock>
    ) => mocks.readServiceRegistrationDisabledMock(...callArgs),
  };
});

// The real `publishHostStartAdoption` waits (up to 30s) for a service-
// manager child to ack a spawn that never happens under a stubbed
// controller. This suite pins `ensureHost`'s orchestration, not the
// adoption handshake (that's `host-start-adoption.test.ts`), so replace it
// with an immediately-satisfied lease.
vi.mock("../host-start-adoption", () => ({
  publishHostStartAdoption: (
    ...callArgs: Parameters<typeof mocks.publishHostStartAdoptionMock>
  ) => {
    mocks.publishHostStartAdoptionMock(...callArgs);
    return Promise.resolve({
      waitForSpawn: async () => undefined,
      cancel: async () => undefined,
    });
  },
}));

const {
  stageHostInstallSourceMock,
  commitHostInstallSourceMock,
  discardStagedHostInstallSourceMock,
  resolveBundledHostArchiveMock,
  readHostInstallRecordMock,
  readBundledHostDescriptorMock,
  resolveServiceCliInvocationMock,
  createServiceControllerMock,
  serviceLabelForMock,
  createServiceInstallLifecycleMock,
  createBytesOnlyInstallLifecycleMock,
  withCliLockMock,
  assertHostNotBusyMock,
  isVersionYankedMock,
  publishHostStartAdoptionMock,
  readServiceRegistrationDisabledMock,
} = mocks;

import { setHeldHostVersion, resetHeldHostVersion } from "../held-host-version";
import { ensureHost, type EnsureHostOptions } from "../ensure";
import { config } from "../../config";
import { cliError, CLI_ERROR_CODES } from "../../runner/errors";
import type { ServiceController } from "../../service";
import { hostHomeDir, hostInstallDir } from "../../store/paths";
import { atServiceSpawnEdge } from "../../service/spawn-edge";
import { currentHostPlatformKey } from "../../registry/platform-key";

beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

function makeRuntime(): RuntimeContext {
  return {
    json: false,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: false,
    environment: "production",
    logger: noopLogger,
  };
}

function makeOpts(overrides: Partial<EnsureHostOptions>): EnsureHostOptions {
  return {
    runtime: makeRuntime(),
    versionRequest: null,
    fromPath: null,
    enableLinger: true,
    allowSelfInvocation: true,
    noServiceRegister: false,
    force: false,
    acceptStoreFormatLoss: false,
    // Through the seam, never the real lookup: the "regression: installed
    // 1.2.0, pin 1.3.0-rc.4, --keep-installed" case below is the one path
    // that asks whether the installed version is yanked, and the real
    // lookup's manifest fetch runs under a 10 s watchdog - twice vitest's
    // default - so a runner with no egress would time the test out.
    yankLookup: { isVersionYanked: mocks.isVersionYankedMock },
    keepInstalled: false,
    onProgress: null,
    adoption: undefined,
    lifecycleOrigin: "terminal",
    beforeMutate: null,
    beforeLifecycleMutation: null,
    ...overrides,
  };
}

function makeController(
  state: "running" | "stopped" | "not-installed",
): ServiceController {
  let current = state;
  return {
    status: vi.fn(async () => ({
      state: current,
      version: null,
      listenUrl: null,
      pid: null,
    })),
    relaunchRegistration: vi.fn(async () =>
      current === "not-installed"
        ? { kind: "none" as const }
        : { kind: "registered" as const },
    ),
    install: vi.fn(async () => {
      current = "running";
    }),
    start: vi.fn(async () => {
      current = "running";
    }),
    uninstall: vi.fn(async () => {
      current = "not-installed";
    }),
    stop: vi.fn(async () => {
      current = "stopped";
    }),
    stopForRestart: vi.fn(async () => {
      current = "stopped";
      return { forcedRecycle: false };
    }),
    relaunchAfterRestart: vi.fn(async () => {
      current = "running";
    }),
    restart: vi.fn(async () => {
      current = "running";
    }),
    hostStartAdoptionLabel: vi.fn(async (serviceLabel) => serviceLabel.id),
    // `host ensure` never reaches the externally-managed repair path (its
    // stub states are all CLI-managed), so a plain no-op is faithful here.
    retireCompetingRegistration: vi.fn(async () => ({
      kind: "not-applicable" as const,
    })),
    takeoverDesktopRegistration: vi.fn(async () => ({
      kind: "not-applicable" as const,
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.callOrder = [];
  config.supportedHostVersion = null;
  readBundledHostDescriptorMock.mockResolvedValue({
    version: "1.7.2",
    platformKey: "darwin-arm64",
    sha256: "a".repeat(64),
    sizeBytes: 1024,
    publicKeyId: "0123456789abcdef",
    requiredCliVersion: null,
    minimumEpoch: 2,
    storeFormats: { chatDb: 22 },
    canonicalUrl: "https://releases.example.invalid/host/1.7.2/runtime.tar.gz",
  });
  mocks.createDefaultRegistryClientMock.mockResolvedValue({
    fetchManifest: mocks.fetchManifestMock,
  });
  mocks.fetchManifestMock.mockResolvedValue({ versions: [] });
  serviceLabelForMock.mockImplementation(
    (environment: "production" | "dev") => ({
      id: environment === "dev" ? "ai.traycer.host.dev" : "ai.traycer.host",
      displayName: "Traycer Host",
      environment,
      devSlot: null,
    }),
  );
  resolveServiceCliInvocationMock.mockResolvedValue({
    command: "/usr/local/bin/traycer",
    args: [],
  });
  resolveBundledHostArchiveMock.mockResolvedValue(null);
  isVersionYankedMock.mockResolvedValue(false);
  withCliLockMock.mockImplementation(
    async (_opts: unknown, fn: () => Promise<unknown>) => {
      mocks.callOrder.push("lock-enter");
      const result = await fn();
      mocks.callOrder.push("lock-exit");
      return result;
    },
  );
  createServiceInstallLifecycleMock.mockImplementation(() => ({
    state: {
      priorState: "not-installed",
      stoppedBeforeSwap: false,
      postSwapAction: "install",
      postSwapError: null,
      postSwapWarning: null,
    },
    lifecycle: {
      beforeSwap: vi.fn(),
      beforeSwapCommit: vi.fn(),
      afterSwap: vi.fn(),
      swapLockRecovery: null,
    },
  }));
  createBytesOnlyInstallLifecycleMock.mockImplementation(() => ({
    beforeSwap: vi.fn(),
    beforeSwapCommit: vi.fn(),
    afterSwap: vi.fn(),
    swapLockRecovery: null,
  }));
  stageHostInstallSourceMock.mockResolvedValue({
    stagingDir: "/tmp/staged",
    version: "1.6.0",
    // The install branch logs source provenance when replacing a version.
    source: { kind: "registry", value: "1.6.0" },
  });
  commitHostInstallSourceMock.mockImplementation(async () => {
    const record = {
      installId: "install-1.6.0",
      version: "1.6.0",
      runtimeVersion: null,
      executablePath: process.execPath,
      source: { kind: "registry", value: "1.6.0" },
    };
    readHostInstallRecordMock.mockResolvedValue(record);
    return { record, previous: null, installGeneration: "id:install-1.6.0" };
  });
  assertHostNotBusyMock.mockResolvedValue(undefined);
  mocks.currentInstallPlatformMock.mockReturnValue("darwin");
  mocks.gateStoreFormatFloorMock.mockResolvedValue({
    clearedVersion: null,
    publishedStoreFormats: null,
    acceptStoreFormatLoss: false,
    site: "host ensure",
  });
  readServiceRegistrationDisabledMock.mockResolvedValue({
    kind: "not-disabled",
  });
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("ensureHost", () => {
  it("rejects --no-service-register on Windows before inspecting or stopping a live host", async () => {
    mocks.currentInstallPlatformMock.mockReturnValue("win32");

    await expect(
      ensureHost(makeOpts({ noServiceRegister: true })),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.INVALID_ARGUMENT });

    expect(readHostInstallRecordMock).not.toHaveBeenCalled();
    expect(createServiceControllerMock).not.toHaveBeenCalled();
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("repairs the missing recorded executable once before starting a stopped service", async () => {
    config.supportedHostVersion = "1.6.0";
    const record = {
      version: "1.6.0",
      source: { kind: "registry", value: "1.6.0" },
      executablePath: osHome.current + "/missing",
    };
    readHostInstallRecordMock.mockResolvedValue(record);
    const controller = makeController("stopped");
    createServiceControllerMock.mockReturnValue(controller);
    commitHostInstallSourceMock.mockImplementationOnce(async () => {
      const repaired = {
        ...record,
        runtimeVersion: null,
        executablePath: process.execPath,
      };
      readHostInstallRecordMock.mockResolvedValue(repaired);
      vi.mocked(controller.status).mockResolvedValue({
        state: "running",
        version: null,
        listenUrl: null,
        pid: null,
      });
      return {
        record: repaired,
        previous: record,
        installGeneration: "id:repair",
      };
    });
    expect(await ensureHost(makeOpts({}))).toMatchObject({
      action: "installed",
      installed: true,
      running: true,
    });
    expect((await ensureHost(makeOpts({}))).action).toBe("noop");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it("rechecks a missing executable after a concurrent swap before refusing or fetching", async () => {
    config.supportedHostVersion = "1.6.0";
    readHostInstallRecordMock
      .mockResolvedValueOnce({
        version: "2.0.0",
        executablePath: osHome.current + "/missing",
      })
      .mockResolvedValue({
        version: "1.6.0",
        executablePath: process.execPath,
      });
    createServiceControllerMock.mockReturnValue(makeController("running"));
    stageHostInstallSourceMock.mockRejectedValue(new Error("unavailable"));
    expect(await ensureHost(makeOpts({}))).toMatchObject({
      action: "noop",
      version: "1.6.0",
    });
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it.each([
    { version: "2.0.0", keepInstalled: false },
    { version: "1.0.0", keepInstalled: true },
  ])(
    "does not replace missing $version with the implicit pin",
    async ({ version, keepInstalled }) => {
      config.supportedHostVersion = "1.6.0";
      readHostInstallRecordMock.mockResolvedValue({
        version,
        source: { kind: "registry", value: version },
        executablePath: osHome.current + "/missing",
      });
      createServiceControllerMock.mockReturnValue(makeController("running"));
      await expect(
        ensureHost(makeOpts({ keepInstalled })),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_INSTALL_FAILED });
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    },
  );

  it("preserves a held installation even without --keep-installed", async () => {
    config.supportedHostVersion = "1.6.0";
    const version = "1.0.0";
    const installId = "12345678-1234-4234-8234-123456789abc";
    readHostInstallRecordMock.mockResolvedValue({
      version,
      installId,
      source: { kind: "registry", value: version },
      executablePath: osHome.current + "/missing",
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));
    await setHeldHostVersion("production", version, installId);
    try {
      const signIn = vi.fn(async () => {});
      await expect(
        ensureHost(makeOpts({ beforeMutate: signIn })),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      });
      expect(signIn).not.toHaveBeenCalled();
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    } finally {
      await resetHeldHostVersion("production");
    }
  });

  it.each(["matching", "stale"])(
    "repairs the same release with a %s hold",
    async (kind) => {
      const version = "1.6.0";
      config.supportedHostVersion = version;
      const previous: HostInstallRecord = {
        installId: "previous",
        version,
        runtimeVersion: null,
        platform: "darwin",
        arch: "arm64",
        installedAt: "2026-01-01T00:00:00.000Z",
        source: { kind: "registry", value: version },
        archiveSha256: null,
        signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
        signatureKeyId: "test-key",
        sizeBytes: 1,
        executablePath: osHome.current + "/missing",
        executableSha256: null,
      };
      const record = {
        ...previous,
        installId: "repaired",
        executablePath: process.execPath,
      };
      readHostInstallRecordMock.mockResolvedValue(previous);
      createServiceControllerMock.mockReturnValue(makeController("running"));
      commitHostInstallSourceMock.mockImplementationOnce(
        async ({
          onSwapCommitted,
        }: {
          onSwapCommitted: HostInstallCommitObserver | null;
        }) => {
          readHostInstallRecordMock.mockResolvedValue(record);
          await onSwapCommitted?.({ record, previous });
          return { record, previous, installGeneration: "id:repaired" };
        },
      );
      await setHeldHostVersion(
        "production",
        version,
        kind === "matching" ? "previous" : "stale",
      );
      try {
        const result = await ensureHost(makeOpts({ keepInstalled: true }));
        expect(result.installGeneration).toBe("id:repaired");
        expect(await readHostHeldVersion("production")).toEqual({
          version,
          installId: kind === "matching" ? "repaired" : "stale",
        });
      } finally {
        await resetHeldHostVersion("production");
      }
    },
  );

  it("repairs a missing newer, held host when the person chooses --release", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      installId: "held",
      version: "2.0.0",
      source: { kind: "registry", value: "2.0.0" },
      executablePath: osHome.current + "/missing",
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));
    await setHeldHostVersion("production", "2.0.0", "held");
    try {
      expect(
        await ensureHost(makeOpts({ versionRequest: "1.6.0" })),
      ).toMatchObject({
        action: "installed",
        version: "1.6.0",
      });
      expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
        expect.objectContaining({
          source: { kind: "registry", versionRequest: "1.6.0" },
        }),
      );
    } finally {
      await resetHeldHostVersion("production");
    }
  });

  it("stops when the installation record cannot be read", async () => {
    const error = Object.assign(new Error("read failed"), { code: "EACCES" });
    readHostInstallRecordMock.mockRejectedValue(error);
    createServiceControllerMock.mockReturnValue(makeController("running"));
    await expect(ensureHost(makeOpts({}))).rejects.toBe(error);
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "fails if the executable disappears immediately after the swap (noServiceRegister=%s)",
    async (noServiceRegister) => {
      const record = {
        version: "1.6.0",
        executablePath: osHome.current + "/removed",
      };
      readHostInstallRecordMock.mockResolvedValue(null);
      createServiceControllerMock.mockReturnValue(
        makeController("not-installed"),
      );
      commitHostInstallSourceMock.mockImplementationOnce(async () => {
        readHostInstallRecordMock.mockResolvedValue(record);
        return { record, previous: null, installGeneration: "id:removed" };
      });
      await expect(
        ensureHost(makeOpts({ noServiceRegister })),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      });
      expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["stopped", "not-installed"] as const)(
    "reports a lost executable after starting a %s service",
    async (state) => {
      const record = { version: "1.6.0", executablePath: process.execPath };
      readHostInstallRecordMock.mockResolvedValue(record);
      const controller = makeController(state);
      const remove = async () => {
        readHostInstallRecordMock.mockResolvedValue({
          ...record,
          executablePath: osHome.current + "/removed",
        });
      };
      if (state === "stopped") controller.start = remove;
      else controller.install = remove;
      createServiceControllerMock.mockReturnValue(controller);
      expect(await ensureHost(makeOpts({}))).toMatchObject({
        action: state === "stopped" ? "started" : "service-registered",
        installed: false,
      });
    },
  );

  it("does not swap missing bytes under a busy host", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      version: "1.6.0",
      executablePath: osHome.current + "/missing",
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));
    assertHostNotBusyMock.mockRejectedValueOnce(new Error("busy"));
    await expect(
      ensureHost(makeOpts({ noServiceRegister: true })),
    ).rejects.toThrow("busy");
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("discards a staged repair when the locked record is now newer and missing", async () => {
    config.supportedHostVersion = "1.6.0";
    const missing = {
      version: "1.6.0",
      source: { kind: "registry", value: "1.6.0" },
      executablePath: osHome.current + "/missing",
    };
    readHostInstallRecordMock.mockResolvedValue(missing);
    withCliLockMock.mockImplementationOnce(
      async (_opts: unknown, fn: () => Promise<unknown>) => {
        readHostInstallRecordMock.mockResolvedValue({
          ...missing,
          version: "2.0.0",
        });
        return fn();
      },
    );
    createServiceControllerMock.mockReturnValue(makeController("running"));
    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
    });
    expect(discardStagedHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("reports an unreadable path without changing the host", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      version: "1.0.0",
      executablePath: "bad\0path",
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));
    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: "ERR_INVALID_ARG_VALUE",
    });
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("fast no-op when installed + registered + running (no lock, no install)", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.5.0",
      source: { kind: "registry", value: "1.5.0" },
    });
    const controller = makeController("running");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({}));

    expect(result.action).toBe("noop");
    expect(result.running).toBe(true);
    expect(result.installGeneration).toBeNull();
    expect(withCliLockMock).not.toHaveBeenCalled();
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(controller.install).not.toHaveBeenCalled();
    expect(controller.start).not.toHaveBeenCalled();
  });

  it("starts a registered-but-stopped host without reinstalling, and attests the current record's generation", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      installId: "install-1.5.0",
      version: "1.5.0",
      runtimeVersion: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      archiveSha256: "a".repeat(64),
    });
    const controller = makeController("stopped");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({}));

    expect(result.action).toBe("started");
    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(controller.install).not.toHaveBeenCalled();
    expect(result.installGeneration).toBe("id:install-1.5.0");
    expect(result.serviceLifecycle).toEqual({
      priorServiceState: "stopped",
      stoppedBeforeSwap: false,
      postSwapAction: "start",
      postSwapError: null,
    });
  });

  // Desktop provisioning calls host ensure after authentication. Exercise
  // its origin explicitly because makeOpts defaults to terminal.
  it("threads lifecycleOrigin: desktop through to the published host-start adoption proof", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      installId: "install-1.5.0",
      version: "1.5.0",
      runtimeVersion: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      archiveSha256: "a".repeat(64),
    });
    const controller = makeController("stopped");
    // `makeController`'s plain `start` never reaches `atServiceSpawnEdge()`
    // (same convention as every other fixture in this file, and in
    // `provision-supervisor-relaunch.test.ts`), so the armed publish hook
    // never fires and the mocked `publishHostStartAdoption` is never called.
    // This case is specifically about what reaches that publish call, so its
    // `start` must reach the real spawn edge - wrapping (not replacing) the
    // original keeps the same closure's mutable `current` state in sync.
    const originalStart = controller.start;
    controller.start = vi.fn(async (label, dataRoot) => {
      await atServiceSpawnEdge();
      return originalStart(label, dataRoot);
    });
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({ lifecycleOrigin: "desktop" }));

    expect(result.action).toBe("started");
    expect(publishHostStartAdoptionMock).toHaveBeenCalledTimes(1);
    expect(publishHostStartAdoptionMock.mock.calls[0]?.[3]).toBe("desktop");
  });

  it("escalate-once: install's own recovery run is accepted without a duplicate IgnoreNew start", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.5.0",
      source: { kind: "registry", value: "1.5.0" },
    });
    const controller = makeController("stopped");
    let startCalls = 0;
    let recovered = false;
    controller.start = vi.fn(async () => {
      startCalls += 1;
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "schtasks /Run accepted but no spawn evidence",
        details: { lastRunResult: "0x1" },
        exitCode: 1,
      });
    });
    // Windows install recreates the task and issues its own verified `/Run`.
    // A second `/Run` would be suppressed by IgnoreNew and incorrectly fail.
    controller.install = vi.fn(async () => {
      recovered = true;
    });
    // Fast-path + locked recheck both need registered+stopped; only the
    // post-recovery status probe reports running.
    controller.status = vi.fn(async () => {
      if (!recovered) {
        return {
          state: "stopped" as const,
          version: null,
          listenUrl: null,
          pid: null,
        };
      }
      return {
        state: "running" as const,
        version: "1.5.0",
        listenUrl: "ws://127.0.0.1:7100/rpc",
        pid: 4242,
      };
    });
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({}));

    expect(result.action).toBe("started");
    expect(result.running).toBe(true);
    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(controller.install).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("escalate-once: failed install launch gets one verified retry, then reports its honest retry error", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.5.0",
      source: { kind: "registry", value: "1.5.0" },
    });
    const controller = makeController("stopped");
    const startError = cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: "still no spawn evidence after rewrite",
      details: { lastRunResult: "0x41301" },
      exitCode: 1,
    });
    controller.start = vi.fn(async () => {
      throw startError;
    });
    controller.install = vi.fn(async () => {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "recreated task but initial /Run was rejected",
        details: null,
        exitCode: 1,
      });
    });
    controller.status = vi.fn(async () => ({
      state: "stopped" as const,
      version: null,
      listenUrl: null,
      pid: null,
    }));
    createServiceControllerMock.mockReturnValue(controller);

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: "still no spawn evidence after rewrite",
    });
    expect(controller.start).toHaveBeenCalledTimes(2);
    expect(controller.install).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("surfaces a failed task-definition rewrite instead of retrying the stale task", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.5.0",
      source: { kind: "registry", value: "1.5.0" },
    });
    const controller = makeController("stopped");
    controller.start = vi.fn(async () => {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "old task never published spawn evidence",
        details: null,
        exitCode: 1,
      });
    });
    controller.install = vi.fn(async () => {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
        message: "schtasks /Create /F rejected the rewritten definition",
        details: null,
        exitCode: 1,
      });
    });
    createServiceControllerMock.mockReturnValue(controller);

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: "schtasks /Create /F rejected the rewritten definition",
    });
    // Starting again here could succeed only because the stale task remains
    // registered, falsely reporting a repair that never rewrote anything.
    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(controller.install).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("registers the service when installed but not registered (no download), and attests the current record's generation", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      installId: "install-1.5.0",
      version: "1.5.0",
      runtimeVersion: null,
      installedAt: "2026-01-01T00:00:00.000Z",
      archiveSha256: "a".repeat(64),
    });
    const controller = makeController("not-installed");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({}));

    expect(result.action).toBe("service-registered");
    expect(controller.install).toHaveBeenCalledTimes(1);
    expect(resolveServiceCliInvocationMock).toHaveBeenCalledTimes(1);
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(result.installGeneration).toBe("id:install-1.5.0");
    expect(result.serviceLifecycle).toEqual({
      priorServiceState: "not-installed",
      stoppedBeforeSwap: false,
      postSwapAction: "install",
      postSwapError: null,
    });
  });

  it("installs from the registry (latest) when no host is installed, staging entirely before the lock is ever acquired", async () => {
    readHostInstallRecordMock.mockResolvedValue(null);
    const controller = makeController("not-installed");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({}));

    expect(result.action).toBe("installed");
    expect(result.version).toBe("1.6.0");
    expect(result.installGeneration).toBe("id:install-1.6.0");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "registry", versionRequest: "latest" },
      }),
    );
    expect(mocks.callOrder).toEqual([
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
    ]);
  });

  it("uses the configured supported host version for default registry installs", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue(null);
    const controller = makeController("not-installed");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({}));

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "registry", versionRequest: "1.7.2" },
      }),
    );
  });

  it("reinstalls when the supported host version does not match the record", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.6.0",
      source: { kind: "registry", value: "1.6.0" },
    });
    const controller = makeController("running");
    createServiceControllerMock.mockReturnValue(controller);
    commitHostInstallSourceMock.mockResolvedValue({
      record: {
        installId: "install-1.7.2",
        version: "1.7.2",
        runtimeVersion: null,
      },
      previous: { installId: "install-1.6.0", version: "1.6.0" },
      installGeneration: "id:install-1.7.2",
    });

    const result = await ensureHost(makeOpts({}));

    expect(result.action).toBe("installed");
    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "registry", versionRequest: "1.7.2" },
      }),
    );
  });

  it("probes the busy check before reinstalling a running host (not forced)", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.6.0",
      source: { kind: "registry", value: "1.6.0" },
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));

    const result = await ensureHost(makeOpts({}));

    expect(assertHostNotBusyMock).toHaveBeenCalledTimes(1);
    expect(result.action).toBe("installed");
  });

  it("aborts the reinstall when the busy probe throws E_HOST_BUSY, discarding the already-staged temp without ever committing", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.6.0",
      source: { kind: "registry", value: "1.6.0" },
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));
    assertHostNotBusyMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "busy",
        details: null,
        exitCode: 1,
      }),
    );

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });
    // Staging (outside the lock) already ran by prediction before the busy
    // probe (inside the lock) ever gets a chance to throw.
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(discardStagedHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it("--force skips the busy probe and reinstalls a running host", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.6.0",
      source: { kind: "registry", value: "1.6.0" },
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));

    const result = await ensureHost(makeOpts({ force: true }));

    expect(assertHostNotBusyMock).not.toHaveBeenCalled();
    expect(result.action).toBe("installed");
  });

  it("always consults the busy check when reinstalling (the check no-ops when no live host)", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.6.0",
      source: { kind: "registry", value: "1.6.0" },
    });
    createServiceControllerMock.mockReturnValue(makeController("stopped"));

    const result = await ensureHost(makeOpts({}));

    // The gate no longer keys on the service `running` flag; the busy-check
    // module itself returns for a dead/absent host (see busy-check.test.ts).
    // Here the mock no-ops, so the install proceeds.
    expect(assertHostNotBusyMock).toHaveBeenCalledTimes(1);
    expect(result.action).toBe("installed");
  });

  it("--force reinstalls even when the install record already matches (no satisfied no-op)", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.7.2",
      source: { kind: "registry", value: "1.7.2" },
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: {
        installId: "install-1.7.2",
        version: "1.7.2",
        runtimeVersion: null,
      },
      previous: { installId: "install-1.7.2-prev", version: "1.7.2" },
      installGeneration: "id:install-1.7.2",
    });

    const result = await ensureHost(makeOpts({ force: true }));

    // Without force this is a no-op (installed + registered + running + version
    // matches); force must still reinstall + restart (D5).
    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(assertHostNotBusyMock).not.toHaveBeenCalled();
  });

  it("noServiceRegister installs bytes only - no service register/start, no lifecycle", async () => {
    readHostInstallRecordMock.mockResolvedValue(null);
    const controller = makeController("not-installed");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({ noServiceRegister: true }));

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    // Host (desktop SMAppService) owns registration - the CLI must not
    // touch the OS service or build a registering lifecycle.
    expect(controller.install).not.toHaveBeenCalled();
    expect(controller.start).not.toHaveBeenCalled();
    expect(createServiceInstallLifecycleMock).not.toHaveBeenCalled();
    // The bytes-only builder IS used - Windows still needs its `beforeSwap`
    // to release stray file handles before the rename.
    expect(createBytesOnlyInstallLifecycleMock).toHaveBeenCalledTimes(1);
    expect(result.serviceLifecycle).toBeNull();
  });

  it("noServiceRegister no-ops when bytes already installed (ignores service state)", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.5.0",
      source: { kind: "registry", value: "1.5.0" },
    });
    const controller = makeController("not-installed");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({ noServiceRegister: true }));

    expect(result.action).toBe("noop");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(controller.install).not.toHaveBeenCalled();
  });

  it("uses the signed packaged descriptor as an implicit minimum for latest", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue(null);
    resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
    const controller = makeController("not-installed");
    createServiceControllerMock.mockReturnValue(controller);

    await ensureHost(makeOpts({}));

    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: {
          kind: "bundled",
          path: "/bundle/host.tar.gz",
          descriptor: expect.objectContaining({ version: "1.7.2" }),
        },
      }),
    );
    expect(readBundledHostDescriptorMock).toHaveBeenCalledWith(
      "/bundle/host.tar.gz",
    );
    expect(mocks.gateStoreFormatFloorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        targetVersion: "1.7.2",
        consultRegistry: false,
        publishedEntry: {
          storeFormats: { chatDb: 22 },
          archiveSha256: "a".repeat(64),
        },
      }),
    );
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });

  it("keeps an explicit --release on the registry route when a bundle is present", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue(null);
    resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
    createServiceControllerMock.mockReturnValue(
      makeController("not-installed"),
    );

    await ensureHost(makeOpts({ versionRequest: "1.6.0" }));

    expect(readBundledHostDescriptorMock).not.toHaveBeenCalled();
    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "registry", versionRequest: "1.6.0" },
      }),
    );
  });

  it("keeps the descriptor-free own-build route for an unpinned bundle", async () => {
    readHostInstallRecordMock.mockResolvedValue(null);
    resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
    createServiceControllerMock.mockReturnValue(
      makeController("not-installed"),
    );

    await ensureHost(makeOpts({}));

    expect(readBundledHostDescriptorMock).not.toHaveBeenCalled();
    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "local-file", path: "/bundle/host.tar.gz" },
      }),
    );
  });

  it("fails a pinned bundle ensure when the adjacent descriptor is missing", async () => {
    config.supportedHostVersion = "1.7.2";
    resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
    readBundledHostDescriptorMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
        message: "bundled host descriptor: file is missing",
        details: null,
        exitCode: 1,
      }),
    );

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: expect.stringContaining("bundled host descriptor"),
    });
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
  });

  describe("yanked installed bundle repair", () => {
    function prepareWithdrawnInstalledBundle(): void {
      config.supportedHostVersion = "1.7.2";
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        version: "1.7.2",
        source: { kind: "registry", value: "1.7.2" },
      });
      resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
      isVersionYankedMock.mockResolvedValue(true);
      createServiceControllerMock.mockReturnValue(makeController("running"));
      const platformKey = currentHostPlatformKey();
      mocks.fetchManifestMock.mockResolvedValue({
        versions: [
          {
            version: "1.7.1",
            yanked: false,
            platforms: { [platformKey]: { available: true } },
          },
          {
            version: "1.7.2",
            yanked: true,
            platforms: { [platformKey]: { available: true } },
          },
          {
            version: "1.8.0",
            yanked: false,
            platforms: { [platformKey]: { available: true } },
          },
          {
            version: "1.9.0",
            yanked: true,
            platforms: { [platformKey]: { available: true } },
          },
        ],
      });
    }

    it("repairs only from the newest available non-yanked registry version at or above the descriptor pin", async () => {
      prepareWithdrawnInstalledBundle();

      await ensureHost(makeOpts({}));

      expect(mocks.createDefaultRegistryClientMock).toHaveBeenCalledTimes(1);
      expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
        expect.objectContaining({
          source: { kind: "registry", versionRequest: "1.8.0" },
        }),
      );
    });

    it("preserves the installed withdrawn bundle when Desktop requests preserve", async () => {
      prepareWithdrawnInstalledBundle();
      await ensureHost(makeOpts({ keepInstalled: "preserve" }));
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
      expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    });

    it("keeps a stable bundle off a newer release candidate", async () => {
      prepareWithdrawnInstalledBundle();
      const platformKey = currentHostPlatformKey();
      mocks.fetchManifestMock.mockResolvedValue({
        versions: [
          {
            version: "1.8.0",
            yanked: false,
            platforms: { [platformKey]: { available: true } },
          },
          {
            version: "1.9.0-rc.1",
            yanked: false,
            platforms: { [platformKey]: { available: true } },
          },
        ],
      });

      await ensureHost(makeOpts({}));

      expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
        expect.objectContaining({
          source: { kind: "registry", versionRequest: "1.8.0" },
        }),
      );
    });

    it("keeps the running host when every newer candidate is a release candidate", async () => {
      prepareWithdrawnInstalledBundle();
      const platformKey = currentHostPlatformKey();
      mocks.fetchManifestMock.mockResolvedValue({
        versions: [
          {
            version: "1.9.0-rc.1",
            yanked: false,
            platforms: { [platformKey]: { available: true } },
          },
        ],
      });

      const result = await ensureHost(makeOpts({}));

      expect(result.action).toBe("noop");
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    });

    it("repairs a release-candidate bundle to a newer release candidate", async () => {
      prepareWithdrawnInstalledBundle();
      config.supportedHostVersion = "1.7.2-rc.1";
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        version: "1.7.2-rc.1",
        source: { kind: "registry", value: "1.7.2-rc.1" },
      });
      readBundledHostDescriptorMock.mockResolvedValue({
        version: "1.7.2-rc.1",
        platformKey: "darwin-arm64",
        sha256: "a".repeat(64),
        sizeBytes: 1024,
        publicKeyId: "0123456789abcdef",
        requiredCliVersion: null,
        minimumEpoch: 2,
        storeFormats: { chatDb: 22 },
        canonicalUrl:
          "https://releases.example.invalid/host/1.7.2-rc.1/runtime.tar.gz",
      });
      const platformKey = currentHostPlatformKey();
      mocks.fetchManifestMock.mockResolvedValue({
        versions: [
          {
            version: "1.7.2-rc.2",
            yanked: false,
            platforms: { [platformKey]: { available: true } },
          },
        ],
      });

      await ensureHost(makeOpts({}));

      expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
        expect.objectContaining({
          source: { kind: "registry", versionRequest: "1.7.2-rc.2" },
        }),
      );
    });

    it("repairs a stable bundle to a newer staging version", async () => {
      prepareWithdrawnInstalledBundle();
      const platformKey = currentHostPlatformKey();
      mocks.fetchManifestMock.mockResolvedValue({
        versions: [
          {
            version: "1.8.0-staging.1.gabcdef1",
            yanked: false,
            platforms: { [platformKey]: { available: true } },
          },
        ],
      });

      await ensureHost(makeOpts({}));

      expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
        expect.objectContaining({
          source: {
            kind: "registry",
            versionRequest: "1.8.0-staging.1.gabcdef1",
          },
        }),
      );
    });

    it("keeps the running host when the registry cannot provide a repair", async () => {
      prepareWithdrawnInstalledBundle();
      mocks.fetchManifestMock.mockRejectedValue(
        new Error("registry unavailable"),
      );

      const result = await ensureHost(makeOpts({}));

      expect(result.action).toBe("noop");
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
      expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    });

    it("keeps the running host when downloading the registry repair fails", async () => {
      prepareWithdrawnInstalledBundle();
      stageHostInstallSourceMock.mockRejectedValueOnce(
        cliError({
          code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
          message: "registry repair failed verification",
          details: null,
          exitCode: 1,
        }),
      );

      const result = await ensureHost(makeOpts({}));

      expect(result.action).toBe("noop");
      expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
      expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    });
  });

  // The descriptor pin drives the bundled route's registry-minimum policy;
  // only an explicit operator `--from` remains an own-build source.
  it.each([
    [
      "the packaged archive",
      { fromPath: null },
      "bundled",
      "implicit-registry-minimum",
    ],
    [
      "an explicit --bundled archive",
      { fromPath: null, bundledPath: "/elsewhere/host.tar.gz" },
      "bundled",
      "implicit-registry-minimum",
    ],
    [
      "an explicit --from archive",
      { fromPath: "/elsewhere/host.tar.gz" },
      "local-file",
      "own-build-minimum",
    ],
  ] as const)(
    "resolves %s with source %s and satisfaction %s",
    async (_label, overrides, sourceKind, satisfactionKind) => {
      config.supportedHostVersion = "1.7.2";
      readHostInstallRecordMock.mockResolvedValue(null);
      resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
      createServiceControllerMock.mockReturnValue(
        makeController("not-installed"),
      );
      const debug = vi.fn();

      await ensureHost(
        makeOpts({
          ...overrides,
          runtime: { ...makeRuntime(), logger: { ...noopLogger, debug } },
        }),
      );

      expect(debug).toHaveBeenCalledWith(
        "Host ensure provisioning target computed",
        expect.objectContaining({
          sourceKind,
          satisfactionKind,
          satisfactionVersion:
            satisfactionKind === "own-build-minimum" ? config.version : "1.7.2",
        }),
      );
    },
  );

  it.each(
    [
      {
        route: "implicit discovery",
        bundledPath: null,
        expectedPath: "/bundle/host.tar.gz",
      },
      {
        route: "explicit --bundled path",
        bundledPath: "/explicit/host-runtime.tar.gz",
        expectedPath: "/explicit/host-runtime.tar.gz",
      },
    ].flatMap((route) =>
      [
        { state: "absent", version: null, expectedAction: "installed" },
        { state: "older", version: "1.7.1", expectedAction: "installed" },
        {
          state: "incomparable",
          version: "dogfood-build",
          expectedAction: "installed",
        },
        { state: "equal", version: "1.7.2", expectedAction: "noop" },
        { state: "newer", version: "1.8.0", expectedAction: "noop" },
        {
          state: "same-release other build",
          version: "1.7.2+other",
          expectedAction: "noop",
        },
      ].map((installed) => ({ ...route, ...installed })),
    ),
  )(
    "$route: $state install follows the signed descriptor minimum",
    async ({ bundledPath, expectedPath, version, expectedAction }) => {
      config.supportedHostVersion = "1.7.2";
      readHostInstallRecordMock.mockResolvedValue(
        version === null
          ? null
          : {
              executablePath: process.execPath,
              version,
              source: { kind: "registry", value: version },
            },
      );
      resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
      createServiceControllerMock.mockReturnValue(
        makeController(version === null ? "not-installed" : "running"),
      );
      isVersionYankedMock.mockResolvedValue(false);

      const result = await ensureHost(makeOpts({ bundledPath }));

      expect(result.action).toBe(expectedAction);
      if (expectedAction === "installed") {
        expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
          expect.objectContaining({
            source: {
              kind: "bundled",
              path: expectedPath,
              descriptor: expect.objectContaining({ version: "1.7.2" }),
            },
          }),
        );
      } else {
        expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
        expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
      }
      if (version === null) {
        expect(isVersionYankedMock).not.toHaveBeenCalled();
      }
    },
  );

  it("keeps explicit latest as a live registry request even when a default version is configured", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue(null);
    const controller = makeController("not-installed");
    createServiceControllerMock.mockReturnValue(controller);

    await ensureHost(makeOpts({ versionRequest: "latest" }));

    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "registry", versionRequest: "latest" },
      }),
    );
  });

  it("reinstalls when an explicit --release version does not match the record", async () => {
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.5.0",
      source: { kind: "registry", value: "1.5.0" },
    });
    const controller = makeController("running");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({ versionRequest: "1.6.0" }));

    expect(result.action).toBe("installed");
    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "registry", versionRequest: "1.6.0" },
      }),
    );
  });

  // With --keep-installed, a viable older install takes precedence over
  // the preferred pin.
  it("regression: installed 1.2.0, pin 1.3.0-rc.4, --keep-installed - no-op, no reinstall", async () => {
    config.supportedHostVersion = "1.3.0-rc.4";
    readBundledHostDescriptorMock.mockResolvedValue({
      version: "1.3.0-rc.4",
      platformKey: "darwin-arm64",
      sha256: "a".repeat(64),
      sizeBytes: 1024,
      publicKeyId: "0123456789abcdef",
      requiredCliVersion: null,
      minimumEpoch: 2,
      storeFormats: { chatDb: 22 },
      canonicalUrl:
        "https://releases.example.invalid/host/1.3.0-rc.4/runtime.tar.gz",
    });
    resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
    readHostInstallRecordMock.mockResolvedValue({
      executablePath: process.execPath,
      version: "1.2.0",
      source: { kind: "registry", value: "1.2.0" },
    });
    const controller = makeController("running");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({ keepInstalled: true }));

    expect(result.action).toBe("noop");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(controller.install).not.toHaveBeenCalled();
  });

  it("uses the signed bundle for a first install even with --keep-installed", async () => {
    config.supportedHostVersion = "1.7.2";
    readHostInstallRecordMock.mockResolvedValue(null);
    resolveBundledHostArchiveMock.mockResolvedValue("/bundle/host.tar.gz");
    createServiceControllerMock.mockReturnValue(
      makeController("not-installed"),
    );

    await ensureHost(makeOpts({ keepInstalled: true }));

    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: expect.objectContaining({
          kind: "bundled",
          path: "/bundle/host.tar.gz",
        }),
      }),
    );
  });

  it("a lost race (locked recheck finds the host already provisioned by another actor) discards the pre-staged temp and never commits", async () => {
    // Fast (lock-free) read predicts install is needed (not installed yet);
    // by the time the lock is acquired, a concurrent actor has already
    // installed - the locked recheck must win and the speculative stage
    // must be discarded rather than committed on top.
    readHostInstallRecordMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        version: "1.6.0",
        executablePath: process.execPath,
      });
    const controller = makeController("running");
    createServiceControllerMock.mockReturnValue(controller);

    const result = await ensureHost(makeOpts({}));

    expect(result.action).toBe("noop");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(discardStagedHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  // A failed status probe can mean access denied or timeout. Treating it
  // as a missing Windows task would run /Create /F over an existing task,
  // discarding disabled or customized settings.
  describe("a status probe failure must not be read as 'not registered'", () => {
    function accessDeniedStatusError(): Promise<never> {
      return import("../../service/process-runner").then(
        ({ ProcessRunError }) => {
          throw new ProcessRunError(
            "schtasks /Query /TN ai.traycer.host exited with code 1: ERROR: Access is denied.",
            "schtasks",
            ["/Query", "/TN", "ai.traycer.host"],
            1,
            "",
            "ERROR: Access is denied.\r\n",
          );
        },
      );
    }

    function timeoutStatusError(): Promise<never> {
      return import("../../service/process-runner").then(
        ({ ProcessTimeoutError }) => {
          throw new ProcessTimeoutError(
            "schtasks /Query /TN ai.traycer.host timed out after 15000ms (killed via SIGTERM)",
            "schtasks",
            ["/Query", "/TN", "ai.traycer.host"],
            -1,
            "",
            "",
            15_000,
          );
        },
      );
    }

    function spyLogger(): {
      readonly logger: RuntimeContext["logger"];
      readonly info: Mock;
    } {
      const info = vi.fn();
      return {
        logger: { debug: vi.fn(), info, warn: vi.fn(), error: vi.fn() },
        info,
      };
    }

    it("(i) install record at the requested version + an access-denied status rejection: starts the registered service instead of re-registering it", async () => {
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        installId: "install-1.5.0",
        version: "1.5.0",
        runtimeVersion: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        archiveSha256: "a".repeat(64),
      });
      const controller = makeController("stopped");
      controller.status = vi.fn(accessDeniedStatusError);
      createServiceControllerMock.mockReturnValue(controller);
      const { logger, info } = spyLogger();

      const result = await ensureHost(
        makeOpts({ runtime: { ...makeRuntime(), logger } }),
      );

      expect(controller.start).toHaveBeenCalledTimes(1);
      expect(controller.install).not.toHaveBeenCalled();
      expect(result.action).toBe("started");
      // `info` also carries unrelated lines this flow logs regardless (e.g.
      // "Host provisioning started" at the top of `provisionHost`), so count
      // THIS message specifically rather than every `info` call.
      const statusUnreadableLines = info.mock.calls.filter(
        (call) =>
          call[0] ===
          "Host provisioning could not read the service status; starting the registered service instead of re-registering it",
      );
      expect(statusUnreadableLines).toHaveLength(1);
    });

    it("(ii) the same, with a timeout-shaped status rejection: starts the registered service instead of re-registering it", async () => {
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        installId: "install-1.5.0",
        version: "1.5.0",
        runtimeVersion: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        archiveSha256: "a".repeat(64),
      });
      const controller = makeController("stopped");
      controller.status = vi.fn(timeoutStatusError);
      createServiceControllerMock.mockReturnValue(controller);
      const { logger, info } = spyLogger();

      const result = await ensureHost(
        makeOpts({ runtime: { ...makeRuntime(), logger } }),
      );

      expect(controller.start).toHaveBeenCalledTimes(1);
      expect(controller.install).not.toHaveBeenCalled();
      expect(result.action).toBe("started");
      const statusUnreadableLines = info.mock.calls.filter(
        (call) =>
          call[0] ===
          "Host provisioning could not read the service status; starting the registered service instead of re-registering it",
      );
      expect(statusUnreadableLines).toHaveLength(1);
    });

    it("(iii) control: a genuinely missing task (status resolves 'not-installed') DOES register the service - same fixture as the pinned 'registers the service when installed but not registered' row above", async () => {
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        installId: "install-1.5.0",
        version: "1.5.0",
        runtimeVersion: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        archiveSha256: "a".repeat(64),
      });
      const controller = makeController("not-installed");
      createServiceControllerMock.mockReturnValue(controller);

      const result = await ensureHost(makeOpts({}));

      expect(result.action).toBe("service-registered");
      expect(controller.install).toHaveBeenCalledTimes(1);
    });

    it("(iv) evidence path: the probe rejects AND the start itself fails - the escalation re-registers on THAT evidence, exactly once, after the failed start", async () => {
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        installId: "install-1.5.0",
        version: "1.5.0",
        runtimeVersion: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        archiveSha256: "a".repeat(64),
      });
      const controller = makeController("stopped");
      controller.status = vi.fn(accessDeniedStatusError);
      controller.start = vi.fn(async () => {
        throw new Error("start failed: the registered task could not be run");
      });
      createServiceControllerMock.mockReturnValue(controller);

      const result = await ensureHost(makeOpts({}));

      expect(controller.start).toHaveBeenCalledTimes(1);
      expect(controller.install).toHaveBeenCalledTimes(1);
      const startOrder = vi.mocked(controller.start).mock
        .invocationCallOrder[0];
      const installOrder = vi.mocked(controller.install).mock
        .invocationCallOrder[0];
      if (startOrder === undefined || installOrder === undefined) {
        throw new Error("unreachable: both mocks must have been called");
      }
      expect(startOrder).toBeLessThan(installOrder);
      // `runStart`'s escalation retries `start` again only when the REWRITE
      // itself failed with SERVICE_CONTROL_FAILED (Windows' `/Run` launch
      // verification). This fixture's `install` succeeds cleanly - the fake
      // controller's own registration IS the recovery launch, per
      // `runStart`'s comment - so no second `start` call follows it.
      expect(controller.start).toHaveBeenCalledTimes(1);
      expect(result.action).toBe("started");
    });
  });

  describe("a user-disabled Scheduled Task must not be silently re-registered", () => {
    function stoppedControllerWithFailingStart(): ServiceController {
      const controller = makeController("stopped");
      controller.status = vi.fn(async () => ({
        state: "stopped" as const,
        version: null,
        listenUrl: null,
        pid: null,
      }));
      // The exact shape `runTaskAndVerifyStart` (windows.ts) throws when
      // `/Run` fails - the trigger `runStart`'s `catch (firstError)` reads
      // `readServiceRegistrationDisabled` over, mocked separately per row.
      controller.start = vi.fn(async () => {
        throw cliError({
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
          message:
            "schtasks /Run failed for ai.traycer.host: schtasks /Run /TN ai.traycer.host exited with code 1: ERROR: The attempted operation is not supported for a task that is disabled.",
          details: {
            task: "ai.traycer.host",
            cause:
              "schtasks /Run /TN ai.traycer.host exited with code 1: ERROR: The attempted operation is not supported for a task that is disabled.",
            registrationCommitted: true,
          },
          exitCode: 1,
        });
      });
      return controller;
    }

    it("(p1) disabled: rejects with E_SERVICE_REGISTRATION_DISABLED and never calls install", async () => {
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        installId: "install-1.5.0",
        version: "1.5.0",
        runtimeVersion: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        archiveSha256: "a".repeat(64),
      });
      const controller = stoppedControllerWithFailingStart();
      createServiceControllerMock.mockReturnValue(controller);
      readServiceRegistrationDisabledMock.mockResolvedValue({
        kind: "disabled",
      });

      await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_REGISTRATION_DISABLED,
        message:
          "the Traycer Host task is disabled in Task Scheduler; enable it or run `traycer host service install`",
      });
      expect(controller.start).toHaveBeenCalledTimes(1);
      expect(controller.install).not.toHaveBeenCalled();
      expect(readServiceRegistrationDisabledMock).toHaveBeenCalledWith(
        {
          id: "ai.traycer.host",
          displayName: "Traycer Host",
          environment: "production",
          devSlot: null,
        },
        process.platform,
      );
    });

    it("(p2) unknown: the escalation runs as before (install is still called once)", async () => {
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        installId: "install-1.5.0",
        version: "1.5.0",
        runtimeVersion: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        archiveSha256: "a".repeat(64),
      });
      const controller = stoppedControllerWithFailingStart();
      createServiceControllerMock.mockReturnValue(controller);
      readServiceRegistrationDisabledMock.mockResolvedValue({
        kind: "unknown",
        reason: "schtasks /Query could not run (ETIMEDOUT)",
      });

      const result = await ensureHost(makeOpts({}));

      expect(controller.install).toHaveBeenCalledTimes(1);
      expect(result.action).toBe("started");
    });

    it("(p3) not-disabled: the escalation runs as before (install is still called once)", async () => {
      readHostInstallRecordMock.mockResolvedValue({
        executablePath: process.execPath,
        installId: "install-1.5.0",
        version: "1.5.0",
        runtimeVersion: null,
        installedAt: "2026-01-01T00:00:00.000Z",
        archiveSha256: "a".repeat(64),
      });
      const controller = stoppedControllerWithFailingStart();
      createServiceControllerMock.mockReturnValue(controller);
      readServiceRegistrationDisabledMock.mockResolvedValue({
        kind: "not-disabled",
      });

      const result = await ensureHost(makeOpts({}));

      expect(controller.install).toHaveBeenCalledTimes(1);
      expect(result.action).toBe("started");
    });
  });
});

describe("ensureHost over a service registration that is another user's, or kept disabled", () => {
  const installedRecord = {
    executablePath: process.execPath,
    installId: "install-1.5.0",
    version: "1.5.0",
    runtimeVersion: null,
    installedAt: "2026-01-01T00:00:00.000Z",
    archiveSha256: "a".repeat(64),
  };

  function notOwnedError() {
    return cliError({
      code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
      message: SERVICE_TASK_NOT_OWNED_MESSAGE,
      details: { task: "\\Traycer\\Host", verb: "run", reason: "other-owner" },
      exitCode: 1,
    });
  }

  // `ensure` promises a RUNNING host. A task another user owns is never
  // started for this account, and the rewrite the escalation would try is the
  // `/Create /F` takeover the ownership gate exists to stop: so the refusal is
  // final on the first read - no re-registration, no retry, no second start.
  it("a start refused as another user's task ends the run there: E_SERVICE_TASK_NOT_OWNED, install never called, the disabled switch never read", async () => {
    readHostInstallRecordMock.mockResolvedValue(installedRecord);
    const controller = makeController("stopped");
    controller.start = vi.fn(async () => {
      throw notOwnedError();
    });
    createServiceControllerMock.mockReturnValue(controller);

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
      message: SERVICE_TASK_NOT_OWNED_MESSAGE,
    });
    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(controller.install).not.toHaveBeenCalled();
    expect(readServiceRegistrationDisabledMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("a re-registration refused as another user's task surfaces the same code and is not retried", async () => {
    readHostInstallRecordMock.mockResolvedValue(installedRecord);
    const controller = makeController("not-installed");
    controller.install = vi.fn(async () => {
      throw notOwnedError();
    });
    createServiceControllerMock.mockReturnValue(controller);

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
    });
    expect(controller.install).toHaveBeenCalledTimes(1);
    expect(controller.start).not.toHaveBeenCalled();
  });

  it("reports the disabled task found during registration instead of expecting a start", async () => {
    readHostInstallRecordMock.mockResolvedValue(installedRecord);
    const controller = makeController("not-installed");
    controller.install = vi.fn(async () => {
      reportServiceInstallKeptDisabled();
    });
    createServiceControllerMock.mockReturnValue(controller);

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_REGISTRATION_DISABLED,
      exitCode: 1,
    });
    expect(controller.install).toHaveBeenCalledOnce();
    expect(controller.start).not.toHaveBeenCalled();
  });

  // The escalation's rewrite of a task whose owner disabled it carries the
  // switch over and starts nothing. The read that gated the rewrite could not
  // tell (`unknown`), so the rewrite's own read is what says so: the outcome
  // is the same typed refusal a start over a disabled task always gave.
  it("a rewrite that kept a disabled task disabled fails E_SERVICE_REGISTRATION_DISABLED, without a retried start", async () => {
    readHostInstallRecordMock.mockResolvedValue(installedRecord);
    const controller = makeController("stopped");
    controller.start = vi.fn(async () => {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "schtasks /Run failed",
        details: null,
        exitCode: 1,
      });
    });
    controller.install = vi.fn(async () => {
      reportServiceInstallKeptDisabled();
    });
    createServiceControllerMock.mockReturnValue(controller);
    readServiceRegistrationDisabledMock.mockResolvedValue({
      kind: "unknown",
      reason: "schtasks /Query could not run",
    });

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_REGISTRATION_DISABLED,
    });
    expect(controller.install).toHaveBeenCalledTimes(1);
    expect(controller.start).toHaveBeenCalledTimes(1);
  });

  it("control: a rewrite that did not keep it disabled recovers as before", async () => {
    readHostInstallRecordMock.mockResolvedValue(installedRecord);
    const controller = makeController("stopped");
    controller.start = vi.fn(async () => {
      throw cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "schtasks /Run failed",
        details: null,
        exitCode: 1,
      });
    });
    createServiceControllerMock.mockReturnValue(controller);
    readServiceRegistrationDisabledMock.mockResolvedValue({
      kind: "not-disabled",
    });

    const result = await ensureHost(makeOpts({}));
    expect(result.action).toBe("started");
    expect(controller.install).toHaveBeenCalledTimes(1);
  });

  // The install branch (no host installed): the bytes go in, but ensure
  // promises a running host, and a registration that is refused or kept
  // disabled starts none - so it FAILS with the typed code (`host install`
  // reports the same facts as a warning beside its success).
  for (const [name, warning, code] of [
    [
      "another user's task",
      {
        code: "E_SERVICE_TASK_NOT_OWNED",
        message: SERVICE_TASK_NOT_OWNED_MESSAGE,
        details: { reason: "other-owner" },
      },
      CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
    ],
    [
      "a task kept disabled",
      SERVICE_KEPT_DISABLED_WARNING,
      CLI_ERROR_CODES.SERVICE_REGISTRATION_DISABLED,
    ],
  ] as const) {
    it(`the install branch over ${name}: the bytes are committed and ensure fails ${code}`, async () => {
      readHostInstallRecordMock.mockResolvedValue(null);
      const controller = makeController("not-installed");
      createServiceControllerMock.mockReturnValue(controller);
      createServiceInstallLifecycleMock.mockImplementation(() => ({
        state: {
          priorState: "not-installed",
          stoppedBeforeSwap: false,
          postSwapAction: "install",
          postSwapError: null,
          postSwapWarning: warning,
        },
        lifecycle: {
          beforeSwap: vi.fn(),
          beforeSwapCommit: vi.fn(),
          afterSwap: vi.fn(),
          swapLockRecovery: null,
        },
      }));

      await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({ code });
      expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    });
  }

  // Keep the warning text and reason so an unconfirmed owner remains
  // distinguishable from another user's task.
  it("the install branch over a task whose owner could not be confirmed: E_SERVICE_TASK_NOT_OWNED with details.reason unconfirmed and the unconfirmed copy", async () => {
    const UNCONFIRMED =
      "Traycer couldn't confirm that the Traycer Host task on this PC belongs to your Windows account, so it left the task alone. Try again, or run `traycer host doctor`.";
    readHostInstallRecordMock.mockResolvedValue(null);
    const controller = makeController("not-installed");
    createServiceControllerMock.mockReturnValue(controller);
    createServiceInstallLifecycleMock.mockImplementation(() => ({
      state: {
        priorState: "not-installed",
        stoppedBeforeSwap: false,
        postSwapAction: "install",
        postSwapError: null,
        postSwapWarning: {
          code: "E_SERVICE_TASK_NOT_OWNED",
          message: UNCONFIRMED,
          details: { reason: "unconfirmed" },
        },
      },
      lifecycle: {
        beforeSwap: vi.fn(),
        beforeSwapCommit: vi.fn(),
        afterSwap: vi.fn(),
        swapLockRecovery: null,
      },
    }));

    await expect(ensureHost(makeOpts({}))).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
      message: UNCONFIRMED,
      details: { reason: "unconfirmed" },
    });
  });
});

describe("ensureHost - missing runtime files", () => {
  const NATIVE = sqliteBindingPath({ platform: "linux", arch: "x64" });

  function installRuntime(
    platform: "linux" | "win32" | "darwin",
    arch: "x64" | "arm64",
  ) {
    return installRuntimeAt(
      mkdtempSync(join(osHome.current, "runtime-")),
      platform,
      arch,
    );
  }

  function installRuntimeAt(
    dir: string,
    platform: HostInstallRecord["platform"],
    arch: HostInstallRecord["arch"],
  ) {
    const native = sqliteBindingPath({ platform, arch });
    const executable =
      platform === "win32" ? "traycer-host.exe" : "traycer-host";
    writeRuntimeFixture(dir, { platform, arch });
    const record: HostInstallRecord = {
      installId: randomUUID(),
      version: "1.5.5",
      runtimeVersion: null,
      platform,
      arch,
      installedAt: "2026-01-01T00:00:00.000Z",
      source: { kind: "registry", value: "1.5.5" },
      archiveSha256: null,
      signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
      signatureKeyId: "test-key",
      sizeBytes: 1,
      executablePath: join(dir, executable),
      executableSha256: null,
    };
    return {
      record,
      native,
      remove: (file: string) =>
        rmSync(join(dir, file), { recursive: true, force: true }),
    };
  }

  function brokenInstall(missing: string) {
    const runtime = installRuntime("linux", "x64");
    runtime.remove(missing);
    readHostInstallRecordMock.mockResolvedValue(runtime.record);
    return runtime.record;
  }

  const automatic = () =>
    makeOpts({ lifecycleOrigin: "desktop", keepInstalled: true });

  beforeEach(() => {
    rmSync(hostHomeDir("production"), { recursive: true, force: true });
    config.supportedHostVersion = "1.5.5";
    stageHostInstallSourceMock.mockResolvedValue({
      stagingDir: "/tmp/staged",
      version: "1.5.5",
      source: { kind: "registry", value: "1.5.5" },
    });
    createServiceControllerMock.mockReturnValue(makeController("running"));
    commitHostInstallSourceMock.mockImplementation(async () => {
      const { record } = installRuntime("linux", "x64");
      readHostInstallRecordMock.mockResolvedValue(record);
      return {
        record,
        previous: null,
        installGeneration: `id:${record.installId}`,
      };
    });
  });

  it.each([
    ["linux", "x64"],
    ["win32", "x64"],
    ["darwin", "arm64"],
    ["darwin", "x64"],
  ] as const)(
    "keeps an unloadable %s native file and repairs a missing one",
    async (platform, arch) => {
      const runtime = installRuntime(platform, arch);
      readHostInstallRecordMock.mockResolvedValue(runtime.record);
      expect((await ensureHost(automatic())).action).toBe("noop");
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();

      runtime.remove(runtime.native);
      expect((await ensureHost(automatic())).action).toBe("installed");
      expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["node_modules", "running"],
    ["node_modules", "stopped"],
    ["host-main.cjs", "running"],
    ["node_modules/node-gyp-build/node-gyp-build.js", "stopped"],
  ] as const)(
    "reinstalls the same release when %s is missing (%s service)",
    async (missing, state) => {
      brokenInstall(missing);
      createServiceControllerMock.mockReturnValue(makeController(state));

      expect((await ensureHost(automatic())).action).toBe("installed");
      expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
        expect.objectContaining({
          source: { kind: "registry", versionRequest: "1.5.5" },
        }),
      );
      expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    },
  );

  it("does not swap a broken install under a busy host", async () => {
    brokenInstall("node_modules");
    assertHostNotBusyMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "busy",
        details: null,
        exitCode: 1,
      }),
    );

    await expect(ensureHost(automatic())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it.each([true, "preserve"] as const)(
    "does not repair with another release (keepInstalled=%s)",
    async (keepInstalled) => {
      brokenInstall("node_modules");
      config.supportedHostVersion = "1.7.0";

      await expect(
        ensureHost(makeOpts({ lifecycleOrigin: "desktop", keepInstalled })),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_INSTALL_FAILED });
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    },
  );

  it("repairs the installed release instead of latest when automatic updates are off", async () => {
    config.supportedHostVersion = null;
    brokenInstall("node_modules");

    const result = await ensureHost(
      makeOpts({ lifecycleOrigin: "desktop", keepInstalled: "preserve" }),
    );

    expect(result).toMatchObject({ action: "installed", version: "1.5.5" });
    expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "registry", versionRequest: "1.5.5" },
      }),
    );
  });

  it.each([
    ["download", stageHostInstallSourceMock],
    ["swap", commitHostInstallSourceMock],
  ] as const)(
    "does not download again by itself after a failed %s, but does when asked",
    async (_step, failing) => {
      brokenInstall("node_modules");
      failing.mockRejectedValue(new Error("unavailable"));
      await expect(ensureHost(automatic())).rejects.toThrow("unavailable");

      await ensureHost(automatic()).catch(() => undefined);
      expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);

      await expect(ensureHost({ ...automatic(), force: true })).rejects.toThrow(
        "unavailable",
      );
      await expect(ensureHost(makeOpts({}))).rejects.toThrow("unavailable");
      expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(3);
    },
  );

  it("retries on request without forcing, then allows a later independent repair", async () => {
    brokenInstall("host-main.cjs");
    stageHostInstallSourceMock.mockRejectedValueOnce(new Error("offline"));
    await expect(ensureHost(automatic())).rejects.toThrow("offline");
    await expect(
      ensureHost({ ...automatic(), keepInstalled: "preserve" }),
    ).rejects.toThrow("repair attempt");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(
      (
        await ensureHost({
          ...automatic(),
          keepInstalled: "preserve",
          retryRepair: true,
        })
      ).action,
    ).toBe("installed");
    brokenInstall(NATIVE);
    expect((await ensureHost(automatic())).action).toBe("installed");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(3);
  });

  it.each(["terminal", "retry", "doctor"])(
    "remembers a failed %s repair without blocking another request",
    async (who) => {
      brokenInstall(NATIVE);
      const requested =
        who === "terminal"
          ? makeOpts({})
          : {
              ...automatic(),
              retryRepair: true,
              keepInstalled: who === "doctor" ? true : ("preserve" as const),
            };
      stageHostInstallSourceMock.mockRejectedValueOnce(new Error("offline"));
      await expect(ensureHost(requested)).rejects.toThrow("offline");
      await expect(ensureHost(automatic())).rejects.toThrow("repair attempt");
      expect((await ensureHost(requested)).action).toBe("installed");
      expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["reinstall", "downgrade"])(
    "allows one repair after an independent %s",
    async (event) => {
      brokenInstall(NATIVE);
      stageHostInstallSourceMock.mockRejectedValueOnce(new Error("offline"));
      await expect(ensureHost(automatic())).rejects.toThrow("offline");
      const fresh = installRuntime("linux", "x64");
      if (event === "downgrade") {
        readHostInstallRecordMock.mockResolvedValue({
          ...fresh.record,
          version: "1.7.0",
          installId: randomUUID(),
        });
        expect((await ensureHost(automatic())).action).toBe("noop");
      }
      readHostInstallRecordMock.mockResolvedValue(fresh.record);
      expect((await ensureHost(automatic())).action).toBe("noop");
      fresh.remove(NATIVE);
      expect((await ensureHost(automatic())).action).toBe("installed");
      expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(2);
    },
  );

  it("does not repeat a download when a new install ID has the same gap", async () => {
    brokenInstall(NATIVE);
    commitHostInstallSourceMock.mockImplementationOnce(
      async ({ staged }: { staged: { repairInstallId: string } }) => {
        const record = {
          ...brokenInstall(NATIVE),
          installId: staged.repairInstallId,
        };
        readHostInstallRecordMock.mockResolvedValue(record);
        return {
          record,
          previous: null,
          installGeneration: `id:${record.installId}`,
        };
      },
    );
    await expect(ensureHost(automatic())).rejects.toThrow("required host file");
    await expect(ensureHost(automatic())).rejects.toThrow("repair attempt");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["background", null],
    ["background", "1.5.5"],
    ["background", "2.0.0"],
    ["retry", "1.5.5"],
    ["retry", "2.0.0"],
  ] as const)(
    "repairs at the held version and keeps the hold (%s, backup %s)",
    async (intent, version) => {
      const dir = hostInstallDir("production");
      const runtime = installRuntimeAt(dir, "linux", "x64");
      const { record: previous } = runtime;
      if (version !== null) {
        const backup = dir + ".old-1000";
        cpSync(dir, backup, { recursive: true });
        writeFileSync(
          join(backup, "install.json"),
          JSON.stringify({ ...previous, installId: randomUUID(), version }),
        );
      }
      writeFileSync(join(dir, "install.json"), JSON.stringify(previous));
      runtime.remove(NATIVE);
      readHostInstallRecordMock.mockResolvedValue(previous);
      const { record } = installRuntime("linux", "x64");
      commitHostInstallSourceMock.mockImplementationOnce(
        async ({
          onSwapCommitted,
        }: {
          onSwapCommitted: HostInstallCommitObserver | null;
        }) => {
          readHostInstallRecordMock.mockResolvedValue(record);
          await onSwapCommitted?.({ record, previous });
          return {
            record,
            previous,
            installGeneration: `id:${record.installId}`,
          };
        },
      );

      await setHeldHostVersion(
        "production",
        previous.version,
        String(previous.installId),
      );
      const result = await ensureHost({
        ...automatic(),
        keepInstalled: version === null ? true : "preserve",
        retryRepair: intent === "retry",
      });
      expect(result).toMatchObject({
        action: "installed",
        version: previous.version,
      });
      expect(stageHostInstallSourceMock).toHaveBeenCalledWith(
        expect.objectContaining({
          source: { kind: "registry", versionRequest: previous.version },
        }),
      );
      expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
      expect(assertHostNotBusyMock).toHaveBeenCalled();
      expect(await readHostHeldVersion("production")).toEqual({
        version: previous.version,
        installId: record.installId,
      });
    },
  );

  it.each([
    ["2.0.1", NATIVE],
    ["1.5.5", NATIVE],
    ["2.0.1", "node_modules"],
    ["1.5.5", "node_modules"],
  ])(
    "refuses a %s repair missing both automation and %s before stop or cleanup",
    async (version, missing) => {
      const { commitHostInstallSource } = await vi.importActual<
        typeof import("../../installer/install")
      >("../../installer/install");
      const { readHostInstallRecord } = await vi.importActual<
        typeof import("../../manifest/host-install")
      >("../../manifest/host-install");
      commitHostInstallSourceMock.mockImplementation(commitHostInstallSource);
      readHostInstallRecordMock.mockImplementation(readHostInstallRecord);
      config.supportedHostVersion = version;
      const dir = hostInstallDir("production");
      const placed = installRuntimeAt(dir, "linux", "x64");
      const installId = randomUUID();
      const record = {
        ...placed.record,
        version,
        installId,
        source: { kind: "registry", value: version },
      };
      writeFileSync(join(dir, "install.json"), JSON.stringify(record));
      const backups = [dir + ".old-1000", dir + ".old-2000"];
      for (const backup of backups) cpSync(dir, backup, { recursive: true });
      placed.remove(NATIVE);
      await setHeldHostVersion("production", version, installId);
      const candidate = installRuntime("linux", "x64");
      candidate.remove("host-automation.cjs");
      candidate.remove(missing);
      stageHostInstallSourceMock.mockResolvedValue({
        ...record,
        executablePath: candidate.record.executablePath,
        stagingDir: dirname(candidate.record.executablePath),
        archivePath: join(osHome.current, "download"),
        archiveIsTemporary: false,
        acquiredFromLocalSource: false,
        targetRegistryEntry: null,
      });
      const stop = vi.fn();
      createServiceInstallLifecycleMock.mockReturnValue({
        state: {
          priorState: "running",
          stoppedBeforeSwap: false,
          postSwapAction: "none",
          postSwapError: null,
          postSwapWarning: null,
        },
        lifecycle: {
          beforeSwap: stop,
          beforeSwapCommit: vi.fn(),
          afterSwap: vi.fn(),
          swapLockRecovery: null,
        },
      });
      await expect(
        ensureHost({ ...automatic(), keepInstalled: "preserve" }),
      ).rejects.toThrow(missing);
      expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      expect((await readHostInstallRecord("production"))?.installId).toBe(
        installId,
      );
      expect((await readHostHeldVersion("production"))?.installId).toBe(
        installId,
      );
      for (const backup of backups) {
        expect(readFileSync(join(backup, "install.json"), "utf8")).toBe(
          JSON.stringify(record),
        );
        expect(existsSync(join(backup, NATIVE))).toBe(true);
      }
    },
  );

  it.each(["unloadable", "other"] as const)(
    "does not reinstall for a present runtime that exits (%s)",
    async (cause) => {
      const { record } = installRuntime("linux", "x64");
      const entry = join(dirname(record.executablePath), "host-main.cjs");
      writeFileSync(
        entry,
        cause === "other" ? "process.exit(17)" : `require("./${NATIVE}")`,
      );
      readHostInstallRecordMock.mockResolvedValue(record);
      const controller = makeController("stopped");
      // A manager can accept a start even though the child dies immediately.
      const exits: number[] = [];
      controller.start = vi.fn(async () => {
        const child = spawnSync(process.execPath, [entry], {
          encoding: "utf8",
        });
        if (cause === "unloadable")
          expect(child.stderr).toContain("ERR_DLOPEN_FAILED");
        exits.push(child.status ?? -1);
      });
      createServiceControllerMock.mockReturnValue(controller);
      expect(await ensureHost(automatic())).toMatchObject({
        action: "started",
        running: false,
      });
      expect(exits).toEqual([cause === "other" ? 17 : 1]);
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    },
  );

  it("does not download again by itself after a repair that was killed", async () => {
    brokenInstall("node_modules");
    const home = hostHomeDir("production");
    const killed = join(osHome.current, "killed-home");
    const withoutLocks = (path: string) => !path.includes("lock");
    stageHostInstallSourceMock.mockImplementationOnce(async () => {
      // What is on disk now is all a killed process would leave behind.
      mkdirSync(home, { recursive: true });
      cpSync(home, killed, { recursive: true, filter: withoutLocks });
      throw new Error("killed");
    });
    await expect(ensureHost(automatic())).rejects.toThrow("killed");
    rmSync(home, { recursive: true, force: true });
    cpSync(killed, home, { recursive: true });
    rmSync(killed, { recursive: true, force: true });

    await ensureHost(automatic()).catch(() => undefined);
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });
});
