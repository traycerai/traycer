import { writeRuntimeFixture } from "../../installer/__tests__/runtime-fixture";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { noopLogger } from "../../logger";
import type { RuntimeContext } from "../../runner/runtime";

// A live foreground supervisor must block a desktop service reinstall
// with E_HOST_NOT_SERVICE_RUN even under force or before the host answers.
// A bytes-only install leaves the foreground run alone.
//
// Redirect homedir() before imports because the real withUpdateContender
// can create the host home. Probe the test process through real temporary
// supervisor records and mock the incumbent, install and service operations.

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-provision-foreground-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

beforeAll(async () => {
  const { hostHomeDir } = await import("../../store/paths");
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

const mocks = vi.hoisted(() => ({
  stageHostInstallSourceMock: vi.fn(),
  commitHostInstallSourceMock: vi.fn(),
  discardStagedHostInstallSourceMock: vi.fn(),
  readHostInstallRecordMock: vi.fn(),
  createServiceControllerMock: vi.fn(),
  serviceLabelForMock: vi.fn(),
  createServiceInstallLifecycleMock: vi.fn(),
  createBytesOnlyInstallLifecycleMock: vi.fn(),
  assertHostNotBusyMock: vi.fn(),
  resolveServiceCliInvocationMock: vi.fn(),
  gateStoreFormatFloorMock: vi.fn(),
  findLiveIncumbentHostMock: vi.fn(),
}));

vi.mock("../../installer", () => ({
  NO_INSTALL_PHASE_HOOKS: {
    beforeSwapCommit: async () => {},
    afterSwap: async () => {},
  },
  stageHostInstallSource: (
    ...callArgs: Parameters<typeof mocks.stageHostInstallSourceMock>
  ) => mocks.stageHostInstallSourceMock(...callArgs),
  commitHostInstallSource: (
    ...callArgs: Parameters<typeof mocks.commitHostInstallSourceMock>
  ) => mocks.commitHostInstallSourceMock(...callArgs),
  discardStagedHostInstallSource: (
    ...callArgs: Parameters<typeof mocks.discardStagedHostInstallSourceMock>
  ) => mocks.discardStagedHostInstallSourceMock(...callArgs),
}));

// `commitHostInstallSourceWithAttempt` imports `commitHostInstallSource`
// straight from `../../installer/install`, bypassing the barrel above.
vi.mock("../../installer/install", () => ({
  commitHostInstallSource: (
    ...callArgs: Parameters<typeof mocks.commitHostInstallSourceMock>
  ) => mocks.commitHostInstallSourceMock(...callArgs),
}));

vi.mock("../../manifest/host-install", () => ({
  readHostInstallRecord: mocks.readHostInstallRecordMock,
}));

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

vi.mock("../../store/cli-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/cli-lock")>();
  return {
    ...actual,
    withCliLock: async <T>(_opts: unknown, fn: () => Promise<T>): Promise<T> =>
      fn(),
  };
});

vi.mock("../busy-check", () => ({
  assertHostNotBusy: mocks.assertHostNotBusyMock,
}));

vi.mock("../host-start-adoption", () => ({
  publishHostStartAdoption: async () => ({
    waitForSpawn: async () => undefined,
    cancel: async () => undefined,
  }),
}));

vi.mock("../incumbent-check", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../incumbent-check")>();
  return {
    ...actual,
    findLiveIncumbentHost: (environment: string | undefined) =>
      mocks.findLiveIncumbentHostMock(environment),
  };
});

const {
  stageHostInstallSourceMock,
  commitHostInstallSourceMock,
  discardStagedHostInstallSourceMock,
  readHostInstallRecordMock,
  createServiceControllerMock,
  serviceLabelForMock,
  createServiceInstallLifecycleMock,
  createBytesOnlyInstallLifecycleMock,
  assertHostNotBusyMock,
  resolveServiceCliInvocationMock,
  gateStoreFormatFloorMock,
  findLiveIncumbentHostMock,
} = mocks;

import { provisionHost, type ProvisionHostOptions } from "../provision";
import { CLI_ERROR_CODES } from "../../runner/errors";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { StagedHostInstallSource } from "../../installer";
import { hostHomeDir } from "../../store/paths";
import { readLiveSupervisorRun } from "../live-supervisor-run";

const LIVE_INCUMBENT_HOST = {
  pid: 55_555,
  version: "1.9.0",
  websocketUrl: "ws://127.0.0.1:55555/rpc",
};

function hostRoot(): string {
  return join(osHome.current, ".traycer", "host");
}

function writeSupervisorRecordFile(pid: number): void {
  mkdirSync(hostRoot(), { recursive: true });
  writeFileSync(
    join(hostRoot(), "supervisor.json"),
    JSON.stringify(
      {
        v: 1,
        pid,
        cliVersion: "1.9.0",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-09-01T00:00:00.000Z",
      },
      null,
      2,
    ),
    "utf8",
  );
}

function writeSupervisorRunStateFile(input: {
  readonly supervisorPid: number;
  readonly supervisorStartIdentity: string | null;
}): void {
  mkdirSync(hostRoot(), { recursive: true });
  writeFileSync(
    join(hostRoot(), "supervisor-run.json"),
    JSON.stringify(
      {
        v: 1,
        supervisorPid: input.supervisorPid,
        supervisorStartIdentity: input.supervisorStartIdentity,
        admission: "foreground",
        origin: null,
        adopted: false,
        lastPresence: null,
        updatedAt: "2026-09-01T00:00:00.000Z",
      },
      null,
      2,
    ),
    "utf8",
  );
}

/** A REAL live foreground run: this test process's own pid and identity. */
async function writeLiveForegroundRun(): Promise<void> {
  const { ownProcessStartIdentity } =
    await import("../../store/process-identity");
  writeSupervisorRecordFile(process.pid);
  writeSupervisorRunStateFile({
    supervisorPid: process.pid,
    supervisorStartIdentity: ownProcessStartIdentity(),
  });
}

/**
 * Clear the whole environment directory so no supervisor evidence survives
 * between tests sharing the same temporary home.
 */
function clearSupervisorRecords(): void {
  rmSync(hostHomeDir("production"), { recursive: true, force: true });
}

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
    executablePath: writeRuntimeFixture(join(osHome.current, "runtime"), {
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
    stop: vi.fn(),
    hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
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
    lockReason: "test-provision-foreground",
    onProgress: null,
    force: false,
    acceptStoreFormatLoss: false,
    yankLookup: { isVersionYanked: async () => false },
    holdExplicitDowngrade: false,
    adoption: undefined,
    lifecycleOrigin: "terminal",
    beforeMutate: null,
    beforeLifecycleMutation: null,
    supervisorRelaunchWait: null,
    ...overrides,
  };
}

const EXPECTED_MESSAGE_FRAGMENT =
  "host ensure: the running host was started in a terminal (supervisor pid ";

beforeEach(() => {
  clearSupervisorRecords();
  vi.clearAllMocks();
  serviceLabelForMock.mockReturnValue({
    id: "ai.traycer.host",
    environment: "production",
  });
  createServiceControllerMock.mockReturnValue(runningController());
  assertHostNotBusyMock.mockResolvedValue(undefined);
  discardStagedHostInstallSourceMock.mockResolvedValue(undefined);
  createServiceInstallLifecycleMock.mockReturnValue({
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
  });
  createBytesOnlyInstallLifecycleMock.mockReturnValue({
    setMutationVerifier: () => {},
    beforeSwap: async () => {},
    beforeSwapCommit: async () => {},
    afterSwap: async () => {},
    restartAfterAbortedSwap: async () => {},
    swapLockRecovery: null,
  });
  resolveServiceCliInvocationMock.mockResolvedValue({
    command: "/usr/local/bin/traycer",
    args: [],
  });
  gateStoreFormatFloorMock.mockResolvedValue({
    clearedVersion: null,
    publishedStoreFormats: null,
    acceptStoreFormatLoss: false,
    site: "host ensure",
  });
  readHostInstallRecordMock.mockResolvedValue(sampleRecord("1.0.0"));
  stageHostInstallSourceMock.mockResolvedValue(sampleStaged("2.0.0"));
  commitHostInstallSourceMock.mockResolvedValue({
    record: sampleRecord("2.0.0"),
    previous: sampleRecord("1.0.0"),
    installGeneration: "id:install-2.0.0",
  });
  findLiveIncumbentHostMock.mockReset();
  findLiveIncumbentHostMock.mockResolvedValue(LIVE_INCUMBENT_HOST);
});

describe("provisionHost - foreground-run guard", () => {
  it("rejects E_HOST_NOT_SERVICE_RUN over a live foreground run with lifecycleOrigin 'desktop', never staging or committing", async () => {
    await writeLiveForegroundRun();

    const caught: unknown = await provisionHost(
      makeOpts({ lifecycleOrigin: "desktop", force: true }),
    ).then(
      () => null,
      (err: unknown) => err,
    );

    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    // Checking both stages rules out an install that began before refusal.
    // Force skips the busy guard independently of the foreground refusal.
    expect(assertHostNotBusyMock).not.toHaveBeenCalled();
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: {
        supervisorPid: process.pid,
        hostPid: LIVE_INCUMBENT_HOST.pid,
      },
    });
    expect((caught as { message: string }).message).toContain(
      `${EXPECTED_MESSAGE_FRAGMENT}${process.pid})`,
    );
    expect((caught as { message: string }).message).toContain(
      "and is not run by the service; stop it there with Ctrl-C",
    );
  });

  it("desktop ensure refuses a live foreground supervisor before its host answers", async () => {
    await writeLiveForegroundRun();
    findLiveIncumbentHostMock.mockResolvedValue(null);

    const caught: unknown = await provisionHost(
      makeOpts({ lifecycleOrigin: "desktop", force: true }),
    ).then(
      () => null,
      (err: unknown) => err,
    );

    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: null },
    });
  });

  // Changing only the origin rules out a failure caused by the fixture.
  it("(control) lifecycleOrigin 'terminal' proceeds through the install branch over the same live foreground run", async () => {
    await writeLiveForegroundRun();

    const result = await provisionHost(
      makeOpts({ lifecycleOrigin: "terminal", force: true }),
    );

    expect(result.action).toBe("installed");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it("(control) lifecycleOrigin 'desktop' proceeds through the install branch when there is no foreground run", async () => {
    findLiveIncumbentHostMock.mockResolvedValue(null);

    // Rule out leftover supervisor records before testing this control.
    expect(await readLiveSupervisorRun("production")).toBeNull();

    const result = await provisionHost(
      makeOpts({ lifecycleOrigin: "desktop", force: true }),
    );

    expect(result.action).toBe("installed");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  // Test 4 (control): `lifecycleOrigin: "desktop"`, `registerService: false`
  // (the bytes-only path the desktop itself uses, since it registers the
  // macOS login item via SMAppService) over a live foreground run -
  // unaffected by the guard: the CLI never touches the OS service on this
  // path, so there is no service run for the guard to protect.
  it("(control) registerService: false proceeds unaffected over a live foreground run with lifecycleOrigin 'desktop'", async () => {
    await writeLiveForegroundRun();

    const result = await provisionHost(
      makeOpts({
        lifecycleOrigin: "desktop",
        force: true,
        registerService: false,
      }),
    );

    expect(result.action).toBe("installed");
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(createBytesOnlyInstallLifecycleMock).toHaveBeenCalledTimes(1);
    expect(createServiceInstallLifecycleMock).not.toHaveBeenCalled();
  });

  // The lock-free no-op returns before any mutation needs guarding.
  it("(control) a satisfied no-op never refuses, even with lifecycleOrigin 'desktop' over a live foreground run", async () => {
    await writeLiveForegroundRun();
    readHostInstallRecordMock.mockResolvedValue(sampleRecord("2.0.0"));

    const result = await provisionHost(
      makeOpts({
        lifecycleOrigin: "desktop",
        force: false,
        satisfaction: { kind: "exact", version: "2.0.0" },
      }),
    );

    expect(result.action).toBe("noop");
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("refuses while the foreground run is live, then proceeds and installs once it is gone (same options, same call)", async () => {
    await writeLiveForegroundRun();

    const caughtA: unknown = await provisionHost(
      makeOpts({ lifecycleOrigin: "desktop", force: true }),
    ).then(
      () => null,
      (err: unknown) => err,
    );
    expect(caughtA).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
    });
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();

    // Clear both the real supervisor records and the mocked incumbent before
    // retrying with identical options.
    clearSupervisorRecords();
    findLiveIncumbentHostMock.mockResolvedValue(null);

    const resultB = await provisionHost(
      makeOpts({ lifecycleOrigin: "desktop", force: true }),
    );

    expect(resultB.action).toBe("installed");
    expect(resultB.version).toBe("2.0.0");
    expect(commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  // A stopped service with current bytes needs a start, so the fast read
  // predicts no install and skips the pre-staging guard. The locked read
  // finds stale bytes and must refuse before checking whether the host is
  // busy.
  it("a desktop ensure refuses an install the locked re-read finds, even when the fast path predicted none", async () => {
    await writeLiveForegroundRun();
    createServiceControllerMock.mockReturnValue({
      status: async () => ({
        state: "stopped" as const,
        version: "host",
        listenUrl: null,
        pid: null,
      }),
      install: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label: { id: string }) => label.id),
    });
    readHostInstallRecordMock.mockResolvedValueOnce(sampleRecord("2.0.0"));
    readHostInstallRecordMock.mockResolvedValueOnce(sampleRecord("1.0.0"));

    const caught: unknown = await provisionHost(
      makeOpts({
        lifecycleOrigin: "desktop",
        force: false,
        registerService: true,
        satisfaction: { kind: "exact", version: "2.0.0" },
      }),
    ).then(
      () => null,
      (err: unknown) => err,
    );

    expect(assertHostNotBusyMock).not.toHaveBeenCalled();
    expect(stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: {
        supervisorPid: process.pid,
        hostPid: LIVE_INCUMBENT_HOST.pid,
      },
    });
  });
});
