import { writeRuntimeFixture } from "../../installer/__tests__/runtime-fixture";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { RuntimeContext } from "../../runner/runtime";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import { noopLogger } from "../../logger";
import {
  assertWindowsEnsureCanMutate,
  withWindowsEnsureUntilMutate,
} from "../windows-host-stop-handoff";

const privateHome = await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  return usePrivateHome();
});

// Staging transfers bytes over the network and must stay outside the CLI
// lock. If a locked read overturns the fast path, release the lock, stage
// and reacquire it before committing.

const mocks = vi.hoisted(() => ({
  callOrder: [] as string[],
  stageHostInstallSourceMock: vi.fn(),
  commitHostInstallSourceMock: vi.fn(),
  discardStagedHostInstallSourceMock: vi.fn(),
  readHostInstallRecordMock: vi.fn(),
  createServiceControllerMock: vi.fn(),
  serviceLabelForMock: vi.fn(),
  createServiceInstallLifecycleMock: vi.fn(),
  assertHostNotBusyMock: vi.fn(),
  isVersionYankedMock: vi.fn(),
  resolveServiceCliInvocationMock: vi.fn(),
  holdVersionIfDowngradeMock: vi.fn(async () => undefined),
  holdVersionOnSwapCommittedMock: vi.fn(),
  onSwapCommittedSentinel: (async () => undefined) as (
    ...args: unknown[]
  ) => Promise<void>,
  lockHeld: false,
  lockAcquisitions: 0,
  gateStoreFormatFloorMock: vi.fn(),
  readHostPidMetadataMock: vi.fn(
    async (): Promise<import("../pid-metadata").HostPidMetadata | null> => null,
  ),
}));

vi.mock("../pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pid-metadata")>()),
  readHostPidMetadata: mocks.readHostPidMetadataMock,
  publishedHostProcessGoneAsync: async () => false,
}));

vi.mock("../../installer", () => ({
  // Inline the empty hooks to keep the real installer out of the module graph.
  NO_INSTALL_PHASE_HOOKS: {
    beforeSwapCommit: async () => {},
    afterSwap: async () => {},
  },
  stageHostInstallSource: async (
    ...callArgs: Parameters<typeof mocks.stageHostInstallSourceMock>
  ) => {
    expect(mocks.lockHeld).toBe(false);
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
}));

// The attempt committer imports the installer directly. Mock that path too
// to avoid running the real committer and attempt lock against host files.
vi.mock("../../installer/install", () => ({
  commitHostInstallSource: async (
    ...callArgs: Parameters<typeof mocks.commitHostInstallSourceMock>
  ) => {
    mocks.callOrder.push("commit");
    const result = await mocks.commitHostInstallSourceMock(...callArgs);
    mocks.readHostInstallRecordMock.mockResolvedValueOnce(result.record);
    return result;
  },
}));

vi.mock("../../manifest/host-install", () => ({
  readHostInstallRecord: mocks.readHostInstallRecordMock,
}));

// Mock the gate to avoid walking chat stores under the supplied survey roots.
// Keep the pure ungated evidence helper real.
vi.mock("../store-format-floor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../store-format-floor")>();
  return {
    ...actual,
    gateStoreFormatFloor: mocks.gateStoreFormatFloorMock,
  };
});

// Keep unrelated provision fixtures off the real scheduler on Windows.
// The two task cases below opt into the gate with simulated reads.
vi.mock("../../service/platforms/windows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/platforms/windows")>()),
  readWindowsServiceTaskOwnership: vi.fn(async () => ({ kind: "absent" })),
}));

vi.mock("../../service", () => ({
  createServiceController: mocks.createServiceControllerMock,
  serviceLabelFor: mocks.serviceLabelForMock,
}));

// runServiceRegister reads the resolved CLI invocation’s arguments.
vi.mock("../../service/cli-binary", () => ({
  resolveServiceCliInvocation: mocks.resolveServiceCliInvocationMock,
}));

vi.mock("../../service/install-lifecycle", () => ({
  createServiceInstallLifecycle: mocks.createServiceInstallLifecycleMock,
}));

vi.mock("../../store/cli-lock", () => ({
  withCliLock: async <T>(_opts: unknown, fn: () => Promise<T>): Promise<T> => {
    mocks.lockAcquisitions += 1;
    mocks.callOrder.push("lock-enter");
    mocks.lockHeld = true;
    try {
      return await fn();
    } finally {
      mocks.lockHeld = false;
      mocks.callOrder.push("lock-exit");
    }
  },
}));

vi.mock("../busy-check", () => ({
  assertHostNotBusy: mocks.assertHostNotBusyMock,
}));

// A stubbed controller never spawns a child to acknowledge adoption.
// Resolve the lease immediately to avoid the spawn acknowledgement timeout.
vi.mock("../host-start-adoption", () => ({
  publishHostStartAdoption: async () => ({
    waitForSpawn: async () => undefined,
    cancel: async () => undefined,
  }),
}));

// Phase hooks can reject after a successful swap. Check which observer the
// committer gets so an explicit downgrade can record its hold at swap time.
// held-host-version.test.ts covers the actual write.
vi.mock("../held-host-version", () => ({
  holdVersionIfDowngrade: (
    ...callArgs: Parameters<typeof mocks.holdVersionIfDowngradeMock>
  ) => mocks.holdVersionIfDowngradeMock(...callArgs),
  holdVersionOnSwapCommitted: (
    ...callArgs: Parameters<typeof mocks.holdVersionOnSwapCommittedMock>
  ) => {
    mocks.holdVersionOnSwapCommittedMock(...callArgs);
    return mocks.onSwapCommittedSentinel;
  },
}));

const {
  stageHostInstallSourceMock,
  commitHostInstallSourceMock,
  discardStagedHostInstallSourceMock,
  readHostInstallRecordMock,
  createServiceControllerMock,
  serviceLabelForMock,
  createServiceInstallLifecycleMock,
  assertHostNotBusyMock,
  isVersionYankedMock,
  resolveServiceCliInvocationMock,
  holdVersionIfDowngradeMock,
  holdVersionOnSwapCommittedMock,
} = mocks;

import { SERVICE_TASK_NOT_OWNED_MESSAGE } from "../../service/platforms/windows-task-gate";
import { SERVICE_TASK_OWNER_UNCONFIRMED_MESSAGE } from "@traycer-clients/shared/platform/host-service-notices";
import { ensureHost } from "../ensure";
import { readWindowsServiceTaskOwnership } from "../../service/platforms/windows";
import { simulateWindowsTask } from "../../__tests__/support/windows-task-conflict";
import { provisionHost, type ProvisionHostOptions } from "../provision";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { StagedHostInstallSource } from "../../installer";
import type { ServiceInstallLifecycleHandle } from "../../service/install-lifecycle";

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

function makeOpts(
  overrides: Partial<ProvisionHostOptions>,
): ProvisionHostOptions {
  return {
    runtime: makeRuntime(),
    resolveInstallSource: async () => ({
      kind: "registry",
      versionRequest: "2.0.0",
    }),
    satisfaction: { kind: "exact", version: "2.0.0" },
    recordVersionOverride: null,
    enableLinger: true,
    allowSelfInvocation: true,
    registerService: true,
    lockReason: "test-provision",
    onProgress: null,
    force: false,
    acceptStoreFormatLoss: false,
    // Stub the registry lookup to test minimum versions offline.
    yankLookup: { isVersionYanked: mocks.isVersionYankedMock },
    holdExplicitDowngrade: false,
    adoption: undefined,
    lifecycleOrigin: "terminal",
    beforeMutate: null,
    beforeLifecycleMutation: null,
    supervisorRelaunchWait: null,
    ...overrides,
  };
}

// The on-disk record's `version` field, unlike the parsed `HostInstallRecord`
// type, can genuinely be unreadable (corrupt/missing) - `readHostInstallRecord`
// only PARSES the file's other fields strictly, tolerating a bad version string
// as `null` rather than rejecting the whole record. This intermediate type lets
// the fixture below express that shape without a type-system-bypassing cast.
type RecordWithUnreadableVersion = Omit<HostInstallRecord, "version"> & {
  readonly version: string | null;
};

function sampleRecord(version: string): HostInstallRecord {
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
    sizeBytes: 1,
    executablePath: writeRuntimeFixture(join(privateHome, "runtime"), {
      platform: "darwin",
      arch: "arm64",
    }),
    executableSha256: null,
  };
}

function sampleStaged(version: string): StagedHostInstallSource {
  return {
    stagingDir: "/tmp/staging-dir",
    archivePath: "/tmp/staging-dir/archive.tar.gz",
    archiveIsTemporary: true,
    acquiredFromLocalSource: false,
    executablePath: "/tmp/staging-dir/traycer-host",
    executableSha256: "c".repeat(64),
    version,
    runtimeVersion: null,
    source: { kind: "registry", value: version },
    archiveSha256: "b".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    targetRegistryEntry: null,
  };
}

function sampleLifecycleHandle(): ServiceInstallLifecycleHandle {
  return {
    state: {
      priorState: "not-installed",
      stoppedBeforeSwap: false,
      postSwapAction: "install",
      postSwapError: null,
      postSwapWarning: null,
    },
    lifecycle: {
      beforeSwap: async () => {},
      beforeSwapCommit: async () => {},
      afterSwap: async () => {},
      restartAfterAbortedSwap: async () => {},
      swapLockRecovery: null,
    },
  };
}

// clearAllMocks keeps implementations. Restore the passing default before
// nested setup so a refusal cannot leak into the next test.
beforeEach(() => {
  mocks.gateStoreFormatFloorMock.mockResolvedValue({
    clearedVersion: null,
    publishedStoreFormats: null,
    acceptStoreFormatLoss: false,
    site: "host ensure",
  });
});

describe("provisionHost - Finding 1: lost fast-path prediction never stages inside cli-lock", () => {
  beforeEach(() => {
    mocks.callOrder = [];
    mocks.lockHeld = false;
    mocks.lockAcquisitions = 0;
    serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      environment: "production",
    });
    assertHostNotBusyMock.mockResolvedValue(undefined);
    discardStagedHostInstallSourceMock.mockResolvedValue(undefined);
    createServiceInstallLifecycleMock.mockReturnValue(sampleLifecycleHandle());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("releases and reacquires the lock instead of staging while it is held", async () => {
    createServiceControllerMock.mockReturnValue({
      status: async () => {
        return {
          state: "not-installed",
          version: null,
          listenUrl: null,
          pid: null,
        };
      },
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    });

    let installRecordCall = 0;
    readHostInstallRecordMock.mockImplementation(async () => {
      installRecordCall += 1;
      // Call 1: the fast, unlocked read - reports installed at target.
      if (installRecordCall === 1) return sampleRecord("2.0.0");
      // Call 2: the FIRST locked re-read - a concurrent uninstall landed in
      // the race window, so the install branch is now required and
      // `preStaged` is null -> must signal "need-stage", not download here.
      if (installRecordCall === 2) return null;
      // Call 3: the SECOND locked re-read (after staging outside the first
      // lock) - still not installed, so the (now-staged) install branch
      // commits.
      return null;
    });

    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("2.0.0"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const result = await provisionHost(makeOpts({}));

    expect(result.action).toBe("installed");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(mocks.lockAcquisitions).toBe(2);
    expect(mocks.callOrder).toEqual([
      "lock-enter",
      "lock-exit",
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
    ]);
    expect(discardStagedHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("stages once, upfront, when the fast read already predicts install (the common case)", async () => {
    createServiceControllerMock.mockReturnValue({
      status: async () => ({
        state: "not-installed",
        version: null,
        listenUrl: null,
        pid: null,
      }),
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    });
    readHostInstallRecordMock.mockResolvedValue(null);
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("2.0.0"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const result = await provisionHost(makeOpts({}));

    expect(result.action).toBe("installed");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(mocks.lockAcquisitions).toBe(1);
    expect(mocks.callOrder).toEqual([
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
    ]);
  });

  it("uses the exact cooperative stop when ensure upgrades a running 1.5.4 service", async () => {
    createServiceControllerMock.mockReturnValue({
      status: async () => ({
        state: "running",
        version: "1.5.4",
        listenUrl: "ws://127.0.0.1:7100/rpc",
        pid: 4242,
      }),
    });
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.5.4"));
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("2.0.0"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: sampleRecord("1.5.4"),
      installGeneration: "id:install-2.0.0",
    });
    mocks.readHostPidMetadataMock.mockResolvedValueOnce({
      pid: 4242,
      hostId: "released-host",
      websocketUrl: "ws://127.0.0.1:7100/rpc",
      version: "1.5.4",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: "linux:fixture-boot 44",
      processStartIdentityRead: "present",
      layer0: null,
      layer0Slot: null,
    });

    await expect(provisionHost(makeOpts({}))).resolves.toMatchObject({
      action: "installed",
    });
    expect(createServiceInstallLifecycleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        force: false,
        shutdown: {
          shutdownMode: "require-cooperative",
          expectedShutdownHost: {
            pid: 4242,
            startIdentity: "linux:fixture-boot 44",
          },
        },
      }),
    );
  });
});

describe("provisionHost - Finding D: implicit-registry-minimum satisfaction", () => {
  beforeEach(() => {
    mocks.callOrder = [];
    mocks.lockHeld = false;
    mocks.lockAcquisitions = 0;
    serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      environment: "production",
    });
    assertHostNotBusyMock.mockResolvedValue(undefined);
    discardStagedHostInstallSourceMock.mockResolvedValue(undefined);
    createServiceInstallLifecycleMock.mockReturnValue(sampleLifecycleHandle());
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("1.7.2"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("1.7.2"),
      previous: null,
      installGeneration: "id:install-1.7.2",
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function runningController() {
    return {
      status: async () => ({
        state: "running" as const,
        version: "host",
        listenUrl: "ws://127.0.0.1:7100/rpc",
        pid: 4242,
      }),
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    };
  }

  it("treats a newer non-yanked install as satisfied and never downgrades it", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.8.0"));
    isVersionYankedMock.mockResolvedValue(false);

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "implicit-registry-minimum", version: "1.7.2" },
      }),
    );

    expect(result.action).toBe("noop");
    expect(isVersionYankedMock).toHaveBeenCalledWith("1.8.0");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("reinstalls a newer install the registry marks yanked", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.8.0"));
    isVersionYankedMock.mockResolvedValue(true);

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "implicit-registry-minimum", version: "1.7.2" },
      }),
    );

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it("keeps another build of the requested release only when the registry has not yanked it - the string is the artifact, the comparator only ranks it", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("2.0.0+bar"));
    isVersionYankedMock.mockResolvedValue(false);

    const kept = await provisionHost(
      makeOpts({
        satisfaction: {
          kind: "implicit-registry-minimum",
          version: "2.0.0+foo",
        },
      }),
    );
    expect(kept.action).toBe("noop");
    expect(isVersionYankedMock).toHaveBeenCalledWith("2.0.0+bar");

    isVersionYankedMock.mockReset();
    isVersionYankedMock.mockResolvedValue(true);
    const replaced = await provisionHost(
      makeOpts({
        satisfaction: {
          kind: "implicit-registry-minimum",
          version: "2.0.0+foo",
        },
      }),
    );
    expect(replaced.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it("treats the exact requested string as satisfied without a yank lookup (control for the other-build row)", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("2.0.0+bar"));

    const result = await provisionHost(
      makeOpts({
        satisfaction: {
          kind: "implicit-registry-minimum",
          version: "2.0.0+bar",
        },
      }),
    );

    expect(result.action).toBe("noop");
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });

  it("reinstalls an older install and never consults the yank list for it", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.6.0"));

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "implicit-registry-minimum", version: "1.7.2" },
      }),
    );

    expect(result.action).toBe("installed");
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });
});

// The desktop may converge whenever the host is down or has yet to connect.
// Bundled and Windows --from installs must preserve a newer viable host,
// including its version and install identity.
describe("provisionHost - Q7: own-build-minimum satisfaction", () => {
  beforeEach(() => {
    mocks.callOrder = [];
    mocks.lockHeld = false;
    mocks.lockAcquisitions = 0;
    serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      environment: "production",
    });
    assertHostNotBusyMock.mockResolvedValue(undefined);
    discardStagedHostInstallSourceMock.mockResolvedValue(undefined);
    createServiceInstallLifecycleMock.mockReturnValue(sampleLifecycleHandle());
    resolveServiceCliInvocationMock.mockResolvedValue({
      command: "/usr/local/bin/traycer",
      args: [],
    });
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("1.7.2"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("1.7.2"),
      previous: null,
      installGeneration: "id:install-1.7.2",
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function runningController() {
    return {
      status: async () => ({
        state: "running" as const,
        version: "host",
        listenUrl: "ws://127.0.0.1:7100/rpc",
        pid: 4242,
      }),
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    };
  }

  // The desktop can have installed bytes without a service or listener.
  function downController() {
    return {
      ...runningController(),
      status: async () => ({
        state: "not-installed" as const,
        version: null,
        listenUrl: null,
        pid: null,
      }),
    };
  }

  function ownBuild(version: string): ProvisionHostOptions["satisfaction"] {
    return { kind: "own-build-minimum", version };
  }

  it("keeps a comparably NEWER install and leaves its record untouched (the anti-downgrade row)", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    const installed = sampleRecord("1.8.0");
    readHostInstallRecordMock.mockResolvedValue(installed);
    isVersionYankedMock.mockResolvedValue(false);

    const result = await provisionHost(
      makeOpts({
        satisfaction: ownBuild("1.7.2"),
        // The desktop sends its bundled version even for a newer host.
        recordVersionOverride: "1.7.2",
      }),
    );

    expect(result.action).toBe("noop");
    expect(isVersionYankedMock).toHaveBeenCalledWith("1.8.0");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    // Restamping would mint a new install id.
    expect(result.version).toBe("1.8.0");
    expect(installed.version).toBe("1.8.0");
    expect(installed.installId).toBe("install-1.8.0");
  });

  it("keeps the exact stamp without consulting the yank list", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.7.2"));

    const result = await provisionHost(
      makeOpts({ satisfaction: ownBuild("1.7.2") }),
    );

    expect(result.action).toBe("noop");
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    // Only a strictly newer version needs a yank lookup under this policy.
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });

  it("reinstalls an OLDER install", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.6.0"));

    const result = await provisionHost(
      makeOpts({ satisfaction: ownBuild("1.7.2") }),
    );

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });

  it("reinstalls an UNORDERABLE install - a staging or dev stamp converges exactly as it did under `exact`", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(
      sampleRecord("staging.1788716277681.312db41da0"),
    );

    const result = await provisionHost(
      makeOpts({
        satisfaction: ownBuild("staging.1788780730120.1d4be2fe71"),
      }),
    );

    // Unordered stamps cannot prove the installed version is newer.
    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });

  it("reinstalls another build of the same release - the comparator ranks it equal, the string says it is a different artifact", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("2.0.0+bar"));

    const result = await provisionHost(
      makeOpts({ satisfaction: ownBuild("2.0.0+foo") }),
    );

    // The registry arm KEEPS this one (yank-checked); an own build must not,
    // or `ensure`'s "a rebuilt host is reinstalled" promise dies quietly.
    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it("reinstalls a newer install the registry has YANKED", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.8.0"));
    isVersionYankedMock.mockResolvedValue(true);

    const result = await provisionHost(
      makeOpts({ satisfaction: ownBuild("1.7.2") }),
    );

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it("announces the replacement of a DIFFERENT version at INFO, before the swap, and stays quiet otherwise", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.6.0"));
    const info = vi.fn();

    await provisionHost(
      makeOpts({
        satisfaction: ownBuild("1.7.2"),
        runtime: { ...makeRuntime(), logger: { ...noopLogger, info } },
      }),
    );

    // Log both versions and source kind before replacement, omitting install
    // ids, generations and paths.
    expect(info).toHaveBeenCalledWith(
      "Host provisioning replacing a different installed version",
      {
        environment: "production",
        installedVersion: "1.6.0",
        targetVersion: "1.7.2",
        sourceKind: "registry",
      },
    );

    info.mockClear();
    readHostInstallRecordMock.mockResolvedValue(null);
    await provisionHost(
      makeOpts({
        satisfaction: ownBuild("1.7.2"),
        runtime: { ...makeRuntime(), logger: { ...noopLogger, info } },
      }),
    );
    expect(info).not.toHaveBeenCalledWith(
      "Host provisioning replacing a different installed version",
      expect.anything(),
    );

    info.mockClear();
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.7.2"));
    await provisionHost(
      makeOpts({
        satisfaction: ownBuild("1.7.2"),
        force: true,
        runtime: { ...makeRuntime(), logger: { ...noopLogger, info } },
      }),
    );
    expect(info).not.toHaveBeenCalledWith(
      "Host provisioning replacing a different installed version",
      expect.anything(),
    );
  });

  // Override the registry fixture to distinguish a bundled replacement.
  it("names `local-file` as the source kind when it is the OWN BUILD doing the replacing", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.8.0"));
    isVersionYankedMock.mockResolvedValue(false);
    stageHostInstallSourceMock.mockResolvedValue({
      ...sampleStaged("1.7.2"),
      source: { kind: "local-file", value: "/bundle/host.tar.gz" },
    });
    const info = vi.fn();

    await provisionHost(
      makeOpts({
        // Force replacement because the installed version is newer.
        satisfaction: ownBuild("1.7.2"),
        recordVersionOverride: "1.7.2",
        force: true,
        runtime: { ...makeRuntime(), logger: { ...noopLogger, info } },
      }),
    );

    expect(info).toHaveBeenCalledWith(
      "Host provisioning replacing a different installed version",
      {
        environment: "production",
        installedVersion: "1.8.0",
        targetVersion: "1.7.2",
        sourceKind: "local-file",
      },
    );
  });

  // The desktop starts the host itself after provisioning with registration
  // disabled. A newer viable host must survive even when stopped.
  it("keeps a newer install when the host is NOT running and registration is host-owned", async () => {
    createServiceControllerMock.mockReturnValue(downController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.8.0"));
    isVersionYankedMock.mockResolvedValue(false);

    const result = await provisionHost(
      makeOpts({
        satisfaction: ownBuild("1.7.2"),
        recordVersionOverride: "1.7.2",
        registerService: false,
      }),
    );

    // Either isSatisfied or the locked no-registration guard can return
    // noop independently. This case catches a running-state requirement
    // in the shared version check but cannot isolate either guard.
    expect(result.action).toBe("noop");
    expect(result.running).toBe(false);
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    // The desktop reads the installed version after convergence.
    expect(result.version).toBe("1.8.0");
  });

  // Windows requests registration. For an unregistered host both no-op
  // guards fail, so reinstallVersionSatisfied must prevent a downgrade.
  it("registers instead of replacing when a newer install is unregistered and the CLI owns the service", async () => {
    createServiceControllerMock.mockReturnValue(downController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.8.0"));
    isVersionYankedMock.mockResolvedValue(false);

    const result = await provisionHost(
      makeOpts({
        satisfaction: ownBuild("1.7.2"),
        recordVersionOverride: "1.7.2",
        registerService: true,
      }),
    );

    expect(result.action).toBe("service-registered");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("still replaces a newer install under `--force` - the operator's own escape hatch is unchanged", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.8.0"));
    isVersionYankedMock.mockResolvedValue(false);

    const result = await provisionHost(
      makeOpts({ satisfaction: ownBuild("1.7.2"), force: true }),
    );

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });
});

// host ensure uses beforeMutate for sign-in. A lock-free no-op must never
// prompt a signed-out operator. The command test mocks ensureHost, so
// check the actual decision here.
describe("provisionHost - beforeMutate gate", () => {
  beforeEach(() => {
    mocks.callOrder = [];
    mocks.lockHeld = false;
    mocks.lockAcquisitions = 0;
    serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      environment: "production",
    });
    assertHostNotBusyMock.mockResolvedValue(undefined);
    discardStagedHostInstallSourceMock.mockResolvedValue(undefined);
    createServiceInstallLifecycleMock.mockReturnValue(sampleLifecycleHandle());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("does not invoke beforeMutate when the lock-free fast path is already satisfied (noop)", async () => {
    createServiceControllerMock.mockReturnValue({
      status: async () => ({
        state: "running",
        version: "host",
        listenUrl: "ws://127.0.0.1:7100/rpc",
        pid: 4242,
      }),
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    });
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("2.0.0"));
    const beforeMutateMock = vi.fn().mockResolvedValue(undefined);

    const result = await provisionHost(
      makeOpts({ beforeMutate: beforeMutateMock }),
    );

    expect(result.action).toBe("noop");
    expect(beforeMutateMock).not.toHaveBeenCalled();
  });

  it.each([
    ["readable", "other-owner"],
    ["hidden", "unconfirmed"],
  ] as const)(
    "refuses a %s Windows task conflict before staging or mutating the host",
    async (visibility, reason) => {
      simulateWindowsTask(visibility);
      const windows = await vi.importActual<
        typeof import("../../service/platforms/windows")
      >("../../service/platforms/windows");
      vi.mocked(readWindowsServiceTaskOwnership).mockImplementationOnce(
        windows.readWindowsServiceTaskOwnership,
      );
      createServiceControllerMock.mockReturnValue({
        status: async () => ({
          state: "not-installed",
          version: null,
          listenUrl: null,
          pid: null,
        }),
      });
      readHostInstallRecordMock.mockResolvedValue(null);
      const beforeMutate = vi.fn(async () => {
        throw new Error(
          "provisioning reached mutation for another user's task",
        );
      });
      await expect(
        ensureHost({
          runtime: makeRuntime(),
          versionRequest: "2.0.0",
          fromPath: null,
          enableLinger: true,
          allowSelfInvocation: false,
          noServiceRegister: false,
          force: false,
          acceptStoreFormatLoss: false,
          yankLookup: { isVersionYanked: mocks.isVersionYankedMock },
          keepInstalled: false,
          onProgress: null,
          beforeMutate,
          beforeLifecycleMutation: null,
          adoption: undefined,
          lifecycleOrigin: "terminal",
        }),
      ).rejects.toMatchObject({
        code: "E_SERVICE_TASK_NOT_OWNED",
        message:
          visibility === "readable"
            ? SERVICE_TASK_NOT_OWNED_MESSAGE
            : SERVICE_TASK_OWNER_UNCONFIRMED_MESSAGE,
        details: { reason },
      });
      expect(beforeMutate).not.toHaveBeenCalled();
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
      expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    },
  );

  it("invokes beforeMutate before the install branch's work, and before staging, when work is required", async () => {
    createServiceControllerMock.mockReturnValue({
      status: async () => ({
        state: "not-installed",
        version: null,
        listenUrl: null,
        pid: null,
      }),
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    });
    readHostInstallRecordMock.mockResolvedValue(null);
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("2.0.0"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    const beforeMutateMock = vi.fn(async () => {
      mocks.callOrder.push("before-mutate");
    });

    const result = await provisionHost(
      makeOpts({ beforeMutate: beforeMutateMock }),
    );

    expect(result.action).toBe("installed");
    expect(beforeMutateMock).toHaveBeenCalledTimes(1);
    // Sign-in must precede both network staging and the locked commit.
    expect(mocks.callOrder).toEqual([
      "before-mutate",
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
    ]);
  });

  it.each([
    { name: "install", record: null, state: "not-installed", force: false },
    {
      name: "register",
      record: sampleRecord("2.0.0"),
      state: "not-installed",
      force: false,
    },
    {
      name: "start",
      record: sampleRecord("2.0.0"),
      state: "stopped",
      force: false,
    },
    {
      name: "forced replacement",
      record: sampleRecord("2.0.0"),
      state: "running",
      force: true,
    },
  ] as const)(
    "refuses $name before staging, lock, or service mutation in an input-bound ensure",
    async ({ record, state, force }) => {
      const install = vi.fn();
      const start = vi.fn();
      createServiceControllerMock.mockReturnValue({
        status: async () => ({
          state,
          version: "2.0.0",
          listenUrl: null,
          pid: null,
        }),
        install,
        start,
        hostStartAdoptionLabel: vi.fn(
          async (label: { id: string }) => label.id,
        ),
      });
      readHostInstallRecordMock.mockResolvedValue(record);
      await expect(
        withWindowsEnsureUntilMutate(() =>
          provisionHost(
            makeOpts({
              force,
              beforeMutate: async () => assertWindowsEnsureCanMutate(),
            }),
          ),
        ),
      ).rejects.toMatchObject({
        message: expect.stringContaining("needs input"),
      });
      expect(mocks.lockAcquisitions).toBe(0);
      expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
      expect(install).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    },
  );

  it("beforeMutate: null does not crash a mutating run", async () => {
    createServiceControllerMock.mockReturnValue({
      status: async () => ({
        state: "not-installed",
        version: null,
        listenUrl: null,
        pid: null,
      }),
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    });
    readHostInstallRecordMock.mockResolvedValue(null);
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("2.0.0"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const result = await provisionHost(makeOpts({ beforeMutate: null }));

    expect(result.action).toBe("installed");
  });

  describe("beforeLifecycleMutation", () => {
    const notInstalledController = (): {
      readonly install: Mock;
      readonly start: Mock;
    } => {
      const controller = {
        status: async () => ({
          state: "not-installed" as const,
          version: null,
          listenUrl: null,
          pid: null,
        }),
        install: vi.fn(),
        start: vi.fn(),
        hostStartAdoptionLabel: vi.fn(
          async (label: { id: string }) => label.id,
        ),
      };
      createServiceControllerMock.mockReturnValue(controller);
      readHostInstallRecordMock.mockResolvedValue(null);
      stageHostInstallSourceMock.mockResolvedValue(sampleStaged("2.0.0"));
      commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });
      return controller;
    };

    it("runs under the lock after staging and before the commit", async () => {
      notInstalledController();

      const result = await provisionHost(
        makeOpts({
          beforeLifecycleMutation: () => {
            mocks.callOrder.push("before-lifecycle-mutation");
          },
        }),
      );

      expect(result.action).toBe("installed");
      expect(mocks.callOrder).toEqual([
        "stage",
        "lock-enter",
        "before-lifecycle-mutation",
        "commit",
        "lock-exit",
      ]);
    });

    it("is not called on a no-op run", async () => {
      createServiceControllerMock.mockReturnValue({
        status: async () => ({
          state: "running",
          version: "host",
          listenUrl: "ws://127.0.0.1:7100/rpc",
          pid: 4242,
        }),
        install: vi.fn(),
        start: vi.fn(),
        hostStartAdoptionLabel: vi.fn(
          async (label: { id: string }) => label.id,
        ),
      });
      readHostInstallRecordMock.mockResolvedValue(sampleRecord("2.0.0"));
      const hook = vi.fn();

      const result = await provisionHost(
        makeOpts({ beforeLifecycleMutation: hook }),
      );

      expect(result.action).toBe("noop");
      expect(hook).not.toHaveBeenCalled();
    });

    it("ends the call with the hook's error before any commit, install or start", async () => {
      const controller = notInstalledController();
      const refusal = new Error("cancelled before the commit");

      await expect(
        provisionHost(
          makeOpts({
            beforeLifecycleMutation: () => {
              throw refusal;
            },
          }),
        ),
      ).rejects.toBe(refusal);

      expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
      expect(controller.install).not.toHaveBeenCalled();
      expect(controller.start).not.toHaveBeenCalled();
    });
  });
});

// Force restart bypasses the busy check. The format floor still applies
// because waiting cannot undo data loss.
describe("provisionHost - --force does not bypass the store-format floor", () => {
  beforeEach(() => {
    mocks.callOrder = [];
    mocks.lockHeld = false;
    mocks.lockAcquisitions = 0;
    serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      environment: "production",
    });
    assertHostNotBusyMock.mockResolvedValue(undefined);
    discardStagedHostInstallSourceMock.mockResolvedValue(undefined);
    createServiceInstallLifecycleMock.mockReturnValue(sampleLifecycleHandle());
    createServiceControllerMock.mockReturnValue({
      status: async () => ({
        state: "running" as const,
        version: "1.8.0",
        listenUrl: "ws://127.0.0.1:7100/rpc",
        pid: 4242,
      }),
      install: vi.fn(),
      stop: vi.fn(),
      start: vi.fn(),
    });
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.8.0"));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("still refuses, and never stages, when the floor rejects even with force: true", async () => {
    mocks.gateStoreFormatFloorMock.mockRejectedValue(
      Object.assign(new Error("host ensure: refusing to install host 1.2.0"), {
        code: "E_HOST_STORE_FORMAT_FLOOR",
      }),
    );

    await expect(
      provisionHost(
        makeOpts({
          satisfaction: { kind: "exact", version: "1.2.0" },
          force: true,
        }),
      ),
    ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });

    expect(mocks.gateStoreFormatFloorMock).toHaveBeenCalledTimes(1);
    expect(mocks.gateStoreFormatFloorMock.mock.calls[0]?.[0]).toMatchObject({
      targetVersion: "1.2.0",
      installedProvenance: { recordVersion: expect.any(String) },
      site: "host ensure",
    });
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });
});

// Background convergence checks liveness without imposing a version pin.
// The registry client returns false on lookup failure to keep working hosts
// through outages. The lookup mock here supplies that result directly.
describe("provisionHost - Ticket 1: viability satisfaction (downgrade-revert RCA)", () => {
  beforeEach(() => {
    mocks.callOrder = [];
    mocks.lockHeld = false;
    mocks.lockAcquisitions = 0;
    serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      environment: "production",
    });
    assertHostNotBusyMock.mockResolvedValue(undefined);
    discardStagedHostInstallSourceMock.mockResolvedValue(undefined);
    createServiceInstallLifecycleMock.mockReturnValue(sampleLifecycleHandle());
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("1.3.0-rc.4"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("1.3.0-rc.4"),
      previous: null,
      installGeneration: "id:install-1.3.0-rc.4",
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function runningController() {
    return {
      status: async () => ({
        state: "running" as const,
        version: "host",
        listenUrl: "ws://127.0.0.1:7100/rpc",
        pid: 4242,
      }),
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    };
  }

  function stoppedController() {
    let current: "stopped" | "running" = "stopped";
    return {
      status: async () => ({
        state: current,
        version: "host",
        listenUrl: current === "running" ? "ws://127.0.0.1:7100/rpc" : null,
        pid: current === "running" ? 4242 : null,
      }),
      install: vi.fn(),
      start: vi.fn(async () => {
        current = "running";
      }),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    };
  }

  function notInstalledController() {
    let current: "not-installed" | "running" = "not-installed";
    return {
      status: async () => ({
        state: current,
        version: null,
        listenUrl: current === "running" ? "ws://127.0.0.1:7100/rpc" : null,
        pid: current === "running" ? 4242 : null,
      }),
      install: vi.fn(async () => {
        current = "running";
      }),
      start: vi.fn(async () => {
        current = "running";
      }),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    };
  }

  it("a viable OLDER install that is already running is a no-op - never reinstalled to the pin", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.2.0"));
    isVersionYankedMock.mockResolvedValue(false);

    const result = await provisionHost(
      makeOpts({ satisfaction: { kind: "viability" } }),
    );

    expect(result.action).toBe("noop");
    expect(isVersionYankedMock).toHaveBeenCalledWith("1.2.0");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  // A prerelease pin must not displace a viable older install.
  it("regression: installed 1.2.0, pin 1.3.0-rc.4, viability - no-op, no reinstall", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.2.0"));
    isVersionYankedMock.mockResolvedValue(false);

    const result = await provisionHost(
      makeOpts({
        resolveInstallSource: async () => ({
          kind: "registry",
          versionRequest: "1.3.0-rc.4",
        }),
        satisfaction: { kind: "viability" },
      }),
    );

    expect(result.action).toBe("noop");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("a viable OLDER install that is DOWN is started on its own bytes, never reinstalled", async () => {
    const controller = stoppedController();
    createServiceControllerMock.mockReturnValue(controller);
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.2.0"));
    isVersionYankedMock.mockResolvedValue(false);

    const result = await provisionHost(
      makeOpts({ satisfaction: { kind: "viability" } }),
    );

    expect(result.action).toBe("started");
    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("preserves a withdrawn installed version under viability.preserveWithdrawn", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.2.0"));
    isVersionYankedMock.mockResolvedValue(true);

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "viability", preserveWithdrawn: true },
      }),
    );

    expect(result.action).toBe("noop");
    expect(isVersionYankedMock).not.toHaveBeenCalled();
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("propagates an invalid install record under viability.preserveWithdrawn", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    const invalid = cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
      message: "invalid install record",
      details: null,
      exitCode: 1,
    });
    readHostInstallRecordMock.mockRejectedValue(invalid);

    await expect(
      provisionHost(
        makeOpts({
          satisfaction: { kind: "viability", preserveWithdrawn: true },
        }),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
    });
  });

  it("a yanked installed version is replaced even under viability", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.2.0"));
    isVersionYankedMock.mockResolvedValue(true);

    const result = await provisionHost(
      makeOpts({ satisfaction: { kind: "viability" } }),
    );

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  // `ownBuildVersion` (`recordVersionOverride`) is what a local-file
  // (bundled / `--from`) install would record: an installed host already
  // carrying THIS build can only be "unsatisfied" via a yank, and
  // reinstalling identical withdrawn bytes heals nothing - it just restarts
  // the host and repeats on the next liveness converge. Kept, not replaced.
  it("a local-file source that IS the installed (yanked) build is a no-op under viability - reinstalling it heals nothing", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.3.0"));
    isVersionYankedMock.mockResolvedValue(true);

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "viability" },
        recordVersionOverride: "1.3.0",
      }),
    );

    expect(result.action).toBe("noop");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    // The same-build check precedes the yank lookup.
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });

  it("a local-file source that IS the installed (yanked) build is a no-op under own-build-minimum too", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.3.0"));
    isVersionYankedMock.mockResolvedValue(true);

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "own-build-minimum", version: "1.3.0" },
        recordVersionOverride: "1.3.0",
      }),
    );

    expect(result.action).toBe("noop");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });

  it("a local-file source that is a DIFFERENT build than the installed, yanked version still replaces it", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.3.0"));
    isVersionYankedMock.mockResolvedValue(true);

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "viability" },
        recordVersionOverride: "1.4.0",
      }),
    );

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(isVersionYankedMock).toHaveBeenCalledWith("1.3.0");
  });

  it("installs the resolved pin when nothing is installed (viability cannot bootstrap)", async () => {
    createServiceControllerMock.mockReturnValue(notInstalledController());
    readHostInstallRecordMock.mockResolvedValue(null);

    const result = await provisionHost(
      makeOpts({ satisfaction: { kind: "viability" } }),
    );

    expect(result.action).toBe("installed");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(isVersionYankedMock).not.toHaveBeenCalled();
  });

  // An unreadable version fails before the viability check or yank lookup.
  it("reinstalls (never trusts) an install whose version record cannot be read, without consulting the yank lookup", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    const unreadableVersionRecord: RecordWithUnreadableVersion = {
      ...sampleRecord("1.2.0"),
      version: null,
    };
    readHostInstallRecordMock.mockResolvedValue(unreadableVersionRecord);

    const result = await provisionHost(
      makeOpts({ satisfaction: { kind: "viability" } }),
    );

    expect(result.action).toBe("installed");
    expect(isVersionYankedMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });
});

// Final hold model (T6-safe write site): `commitHostInstallSourceWithAttempt`
// is not a no-throw-after-commit boundary - its phase hooks can reject AFTER
// the bytes commit and the host restarts - so `provisionHost` cannot write the
// hold itself after the call returns; a committed downgrade's write could be
// lost. Instead it hands the committer an `onSwapCommitted` OBSERVER (built by
// `holdVersionOnSwapCommitted`, which the committer fires right after the
// atomic swap, still inside its own try/catch), for an explicit release.
// A missing executable can also need a hold transferred during repair.
// This suite pins the PROPAGATION - which observer
// (a function, or `null`) reaches the (mocked) committer, and when - not the
// observer's own write/no-write matrix (covered in `held-host-version.test.ts`,
// alongside `holdVersionOnSwapCommitted` itself).
describe("provisionHost - version hold write (holdExplicitDowngrade)", () => {
  beforeEach(() => {
    mocks.callOrder = [];
    mocks.lockHeld = false;
    mocks.lockAcquisitions = 0;
    serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      environment: "production",
    });
    assertHostNotBusyMock.mockResolvedValue(undefined);
    discardStagedHostInstallSourceMock.mockResolvedValue(undefined);
    createServiceInstallLifecycleMock.mockReturnValue(sampleLifecycleHandle());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function runningController() {
    return {
      status: async () => ({
        state: "running" as const,
        version: "host",
        listenUrl: "ws://127.0.0.1:7100/rpc",
        pid: 4242,
      }),
      install: vi.fn(),
      start: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    };
  }

  it("holdExplicitDowngrade:true passes an onSwapCommitted observer (built from the actual runtime environment) to the committer", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.5.0"));
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("1.2.0"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("1.2.0"),
      previous: sampleRecord("1.5.0"),
      installGeneration: "id:install-1.2.0",
    });

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "exact", version: "1.2.0" },
        holdExplicitDowngrade: true,
      }),
    );

    expect(result.action).toBe("installed");
    expect(holdVersionOnSwapCommittedMock).toHaveBeenCalledWith("production");
    expect(commitHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        onSwapCommitted: mocks.onSwapCommittedSentinel,
      }),
    );
  });

  it("holdExplicitDowngrade:true builds the observer BEFORE the committer resolves (still under the mocked lock)", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.5.0"));
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("1.2.0"));
    let builtWhileLockHeld = false;
    holdVersionOnSwapCommittedMock.mockImplementation(() => {
      builtWhileLockHeld = mocks.lockHeld;
    });
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("1.2.0"),
      previous: sampleRecord("1.5.0"),
      installGeneration: "id:install-1.2.0",
    });

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "exact", version: "1.2.0" },
        holdExplicitDowngrade: true,
      }),
    );

    expect(result.action).toBe("installed");
    expect(builtWhileLockHeld).toBe(true);
  });

  it("holdExplicitDowngrade:false passes onSwapCommitted: null, even on what would be a downgrade (implicit convergence never creates a hold)", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.5.0"));
    stageHostInstallSourceMock.mockResolvedValue(sampleStaged("1.2.0"));
    commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("1.2.0"),
      previous: sampleRecord("1.5.0"),
      installGeneration: "id:install-1.2.0",
    });

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "exact", version: "1.2.0" },
        holdExplicitDowngrade: false,
      }),
    );

    expect(result.action).toBe("installed");
    expect(holdVersionOnSwapCommittedMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({ onSwapCommitted: null }),
    );
  });

  it("holdExplicitDowngrade:true never builds an observer when the install branch is never reached (already satisfied, fast-path noop)", async () => {
    createServiceControllerMock.mockReturnValue(runningController());
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.2.0"));

    const result = await provisionHost(
      makeOpts({
        satisfaction: { kind: "exact", version: "1.2.0" },
        holdExplicitDowngrade: true,
      }),
    );

    expect(result.action).toBe("noop");
    expect(holdVersionOnSwapCommittedMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });
});
