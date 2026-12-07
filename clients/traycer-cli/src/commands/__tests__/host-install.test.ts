import {
  readCredentialsFile,
  writeCredentialsFile,
} from "@traycer/protocol/config/credentials";
import {
  LegacyTeamHost,
  LEGACY_TEAM,
} from "../../host/__tests__/legacy-team-host";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// `host install` (Host Update Layer Redesign Tech Plan, "Lock-scope
// restructure" + "--no-service-register" + "--if-idle"): stage/verify/
// extract into an owner-tokened temp OUTSIDE `cli-lock`
// (`stageHostInstallSource`), then commit (reconcile -> stop -> swap ->
// start -> re-reconcile, `commitHostInstallSource`) INSIDE the lock. This
// suite pins the command-layer wiring around that split - lock scope,
// flag plumbing, and the busy-abort/discard path - by mocking the
// installer boundary and the service lifecycle, mirroring host-update.
// test.ts's mock style. The genuine two-process lock-contention coverage
// lives in host-install-lock.test.ts.

// HOME is redirected to a private temp dir BEFORE anything reads it: the
// command runs the REAL update-attempt segment, which takes its lock and
// reads its attempt record under `hostHomeDir()`, and `store/paths` binds
// `homedir()` at module load. Without this every row took (and read) this
// machine's REAL `~/.traycer/host` lock. The dir is made inside the
// `node:os` factory, so it exists before the first module that asks for
// `homedir()` is evaluated.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-host-install-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

const mocks = vi.hoisted(() => ({
  callOrder: [] as string[],
  legacyHost: null as LegacyTeamHost | null,
  stageHostInstallSourceMock: vi.fn(),
  commitHostInstallSourceMock: vi.fn(),
  discardStagedHostInstallSourceMock: vi.fn(),
  currentInstallPlatformMock: vi.fn(),
  createServiceInstallLifecycleMock: vi.fn(),
  createBytesOnlyInstallLifecycleMock: vi.fn(),
  createServiceControllerMock: vi.fn(),
  serviceLabelForMock: vi.fn(),
  assertHostNotBusyMock: vi.fn(),
  resolveHostAuthMock: vi.fn(),
  validateIdentityMock: vi.fn(),
  createStoreBackedRevalidatorMock: vi.fn(),
  readHostOwnershipMock: vi.fn(),
  readOwnTeamSeatRoleMock: vi.fn(),
  runDeviceAuthFlowMock: vi.fn(),
  provisionInstalledHostCredentialMock: vi.fn(),
  gateStoreFormatFloorMock: vi.fn(),
  readInstalledFloorOperandsMock: vi.fn(),
  publishHostStartAdoptionMock: vi.fn(),
  completeTeamInstallMock: vi.fn(),
  teamTokenPreparationMock: vi.fn(),
  waitForTeamTokenInstallMock: vi.fn(),
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    resolveEndpoint: async () => ({
      hostId: "host-local",
      websocketUrl: "ws://127.0.0.1:1/rpc",
    }),
    callHostRpcAtResolvedEndpoint: (
      ...callArgs: Parameters<typeof actual.callHostRpcAtResolvedEndpoint>
    ) => {
      if (mocks.legacyHost === null)
        throw new Error("No legacy host configured");
      return mocks.legacyHost.request(callArgs[0], callArgs[1], callArgs[4]);
    },
    callHostRpc: async () => ({ environments: [LEGACY_TEAM] }),
    callHostRpcWithDispatch: (
      ...callArgs: Parameters<typeof actual.callHostRpcWithDispatch>
    ) => {
      if (mocks.legacyHost === null)
        throw new Error("No legacy host configured");
      return mocks.legacyHost.request(...callArgs);
    },
  };
});

vi.mock("../../installer", () => ({
  // The two swap barriers this command observes: none. Inlined rather than
  // re-exported from the real module so this bare factory keeps the installer
  // out of the module graph entirely, which is what it exists for - and so
  // that the next export production reaches for fails loudly here rather
  // than arriving as `undefined`.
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

// The contender-aware command facade imports the commit edge from the
// concrete installer module, not through the package barrel above. Mock the
// same boundary there so this command-wiring suite cannot mutate the
// operator's real host install while still providing a genuine staged file
// for the pre-commit attestation path.
vi.mock("../../installer/install", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../installer/install")>();
  return {
    ...actual,
    commitHostInstallSource: async (
      ...callArgs: Parameters<typeof mocks.commitHostInstallSourceMock>
    ) => {
      mocks.callOrder.push("commit");
      return mocks.commitHostInstallSourceMock(...callArgs);
    },
  };
});

vi.mock("../../service/install-lifecycle", () => ({
  createServiceInstallLifecycle: mocks.createServiceInstallLifecycleMock,
  createBytesOnlyInstallLifecycle: mocks.createBytesOnlyInstallLifecycleMock,
}));

// `createServiceController`/`serviceLabelFor` must be mocked here too, not
// just `createServiceInstallLifecycle` - the bytes-only path
// (`--no-service-register`) now calls them directly, and the REAL
// `createServiceController()` builds a `createCliLogger` that does real
// filesystem I/O against the operator's actual `~/.traycer` home. Leaving
// this unmocked would run real disk writes from this suite. `formatService
// LifecycleWarning` is kept genuine (pure string formatting, no I/O).
vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: mocks.createServiceControllerMock,
    serviceLabelFor: mocks.serviceLabelForMock,
  };
});

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: (
    ...callArgs: Parameters<typeof mocks.assertHostNotBusyMock>
  ) => {
    mocks.callOrder.push("busy-probe");
    return mocks.assertHostNotBusyMock(...callArgs);
  },
}));

// `gateStoreFormatFloor` (unmocked) resolves `hostHomeDir` from
// `os.homedir()` at module load and walks it for real - the same hazard as
// `createServiceController`/`resolveHostAuth` above, against the operator's
// actual `~/.traycer/host`. This suite is not the floor's suite (that is
// `store-format-floor.test.ts`, against an explicit temp `hostHome`) - it
// pins the SITE's wiring, so the gate itself is mocked and `ungatedStore
// FormatFloorEvidence` is kept real (a pure function, nothing to fake).
vi.mock("../../host/store-format-floor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/store-format-floor")>();
  return {
    ...actual,
    // NOT pushed into the shared `callOrder` - several existing tests assert
    // an exact `callOrder` sequence, and this suite's job is the site's
    // refusal wiring, not this call's position among the others. `.mock.calls`
    // on the mock itself is enough to prove it ran and with what.
    gateStoreFormatFloor: (
      ...callArgs: Parameters<typeof mocks.gateStoreFormatFloorMock>
    ) => mocks.gateStoreFormatFloorMock(...callArgs),
  };
});

// `readInstalledFloorOperands` reads `install.json` via `readHostInstallRecord`
// - the same real-`~/.traycer` hazard as `gateStoreFormatFloor` above, and
// this suite pins the site's wiring, not the floor's own resolution of the
// installed side (that is `store-format-floor.test.ts`).
vi.mock("../../host/installed-store-formats", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/installed-store-formats")>();
  return {
    ...actual,
    readInstalledFloorOperands: (
      ...callArgs: Parameters<typeof mocks.readInstalledFloorOperandsMock>
    ) => mocks.readInstalledFloorOperandsMock(...callArgs),
  };
});

// The real `resolveHostAuth` reads `~/.traycer/cli/credentials` (via
// `createCliLogger` + `readCredentials`) - genuine filesystem I/O against
// the operator's actual home, same hazard as the `createServiceController`
// mock above. Must be mocked even for tests that never care about auth.
vi.mock("../../internal/host-auth", () => ({
  resolveHostAuth: async (
    ...callArgs: Parameters<typeof mocks.resolveHostAuthMock>
  ) => {
    mocks.callOrder.push("auth-resolve");
    return mocks.resolveHostAuthMock(...callArgs);
  },
}));

vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return {
    ...actual,
    validateAuthTokenIdentityAccessOnly: (
      ...callArgs: Parameters<typeof mocks.validateIdentityMock>
    ) => {
      mocks.callOrder.push("sign-in-list-read");
      return mocks.validateIdentityMock(...callArgs);
    },
  };
});

vi.mock("../../store/credentials-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials-store")>();
  return {
    ...actual,
    createStoreBackedRevalidator: (
      ...callArgs: Parameters<typeof actual.createStoreBackedRevalidator>
    ) => mocks.createStoreBackedRevalidatorMock(...callArgs),
  };
});

vi.mock(
  "@traycer-clients/shared/host-client/host-ownership",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-ownership")
      >();
    return {
      ...actual,
      readHostOwnershipViaHttp: (
        ...callArgs: Parameters<typeof actual.readHostOwnershipViaHttp>
      ) => mocks.readHostOwnershipMock(...callArgs),
    };
  },
);

vi.mock("@traycer-clients/shared/host-client/team-seat-role", () => ({
  readOwnTeamSeatRoleViaHttp: (
    ...callArgs: Parameters<typeof mocks.readOwnTeamSeatRoleMock>
  ) => mocks.readOwnTeamSeatRoleMock(...callArgs),
}));

vi.mock("../../auth/login-flow", () => ({
  runDeviceAuthFlow: async (
    ...callArgs: Parameters<typeof mocks.runDeviceAuthFlowMock>
  ) => {
    mocks.callOrder.push("device-login");
    return mocks.runDeviceAuthFlowMock(...callArgs);
  },
}));

// The real module dials a WebSocket (`provisionInstalledHostCredential`
// opens a `/stream` session against the just-installed host) - mandatory to
// mock for the whole suite, not just the tests that assert on it.
vi.mock("../../host/credential-provisioning", () => ({
  provisionInstalledHostCredential: async (
    ...callArgs: Parameters<typeof mocks.provisionInstalledHostCredentialMock>
  ) => {
    mocks.callOrder.push("credential-provision");
    return mocks.provisionInstalledHostCredentialMock(...callArgs);
  },
}));

// Not otherwise reached by this suite's fixtures (`sampleLifecycleHandle()`
// has no `setHostStartAdoptionPublisher`, so `commitHostInstallSourceWithAttempt`
// never registers a publisher) - mocked here only so a fixture that DOES
// wire one up (the lifecycleOrigin desktop fixture below) never reaches the real handshake, which waits for
// a service-manager child ack that never comes, against the operator's real
// `~/.traycer` home.
vi.mock("../../host/host-start-adoption", () => ({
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

const noBeginCommit = (): void => undefined;

// Keep command activation real while the token file and receipt I/O have
// their own helper suite.
vi.mock("../../host/team-install-token", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/team-install-token")>();
  return {
    ...actual,
    withTeamTokenInstall: async (
      ...[environment, environmentId, piped, readToken, run]: Parameters<
        typeof actual.withTeamTokenInstall
      >
    ) => {
      if (environmentId === null) return run(null, noBeginCommit);
      mocks.callOrder.push("team-token-prepare");
      const prepared: PreparedTeamTokenInstall | null =
        await mocks.teamTokenPreparationMock(
          environment,
          environmentId,
          piped,
          readToken,
        );
      if (prepared === null) return run(null, noBeginCommit);
      try {
        return await run(prepared, noBeginCommit);
      } finally {
        mocks.callOrder.push("team-token-finished");
      }
    },
    waitForTeamTokenInstall: (
      ...callArgs: Parameters<typeof actual.waitForTeamTokenInstall>
    ) => {
      mocks.callOrder.push("team-token-wait");
      return mocks.waitForTeamTokenInstallMock(...callArgs);
    },
  };
});

// Keep the command's branch under test while the lower-level team auth and
// binding flow has its own real-filesystem coverage in team-install-auth.test.
vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    completeTeamInstall: (
      ...callArgs: Parameters<typeof actual.completeTeamInstall>
    ) => mocks.completeTeamInstallMock(...callArgs),
  };
});

vi.mock("../../store/cli-lock", () => ({
  withCliLock: async (
    _opts: unknown,
    fn: (handle: {
      path: string;
      metadata: Record<string, unknown>;
      release: () => Promise<void>;
    }) => Promise<unknown>,
  ) => {
    mocks.callOrder.push("lock-enter");
    const result = await fn({
      path: "/tmp/.lock",
      metadata: {},
      release: async () => {},
    });
    mocks.callOrder.push("lock-exit");
    return result;
  },
}));

import { buildHostInstallCommand, type HostInstallArgs } from "../host-install";
import * as installAuthModule from "../../host/install-auth";
import {
  TEAM_INSTALL_RECEIPT_WAIT_MS,
  type PreparedTeamTokenInstall,
} from "../../host/team-install-token";
import {
  CLI_ERROR_CODES,
  CommandCancelled,
  cliError,
} from "../../runner/errors";
import { config } from "../../config";
import type { CommandContext } from "../../runner/runner";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { HostCredentialProvisionOutcome } from "../../host/credential-provisioning";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import {
  NO_INSTALL_PHASE_HOOKS,
  type StagedHostInstallSource,
} from "../../installer";
import type { ServiceInstallLifecycleHandle } from "../../service/install-lifecycle";
import {
  cliCredentialsPath,
  hostEnrollmentRecordPath,
  hostHomeDir,
  hostTeamInstallTokenPath,
} from "../../store/paths";
import {
  AUTHN_UNREACHABLE_SENTENCE,
  directoryNamesPersonsComputer,
  directoryNamesTeamsComputer,
  ENROLLED_HOST_ID,
  type InlineSignIn,
  inlineSignIn,
  inlineSignInCredentials,
  MINT_FAILURES,
  MINTED_ENVIRONMENT_ID,
  MINTED_TOKEN,
  MINTED_TOKEN_FILE,
  mintedAnswer,
  RETAINED_SIGN_IN_WARNING,
  registerHostOnMachine,
  registerHostWithIdOnMachine,
  signedInAcmeUser,
  signedInNonMemberUser,
  stagedTeamTokenFile,
  stubMintAnswer,
  TEAM_INSTALL_ROADS,
  TEAM_SLUG_SENTENCE,
  VIEWER_CANNOT_ADD_COMPUTER_SENTENCE,
} from "../../host/__tests__/team-install-fixtures";

beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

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
    executablePath: "/tmp/traycer-host",
    executableSha256: null,
  };
}

const stagedFixtureRoots: string[] = [];

// The give names the team as the sign-in does, by its slug.
const teamBindingFixture = {
  hostId: "host-local",
  environment: {
    environmentId: "environment-acme",
    ownerKind: "organization",
    ownerId: "organization-acme",
    roomId: "room-acme",
    label: "acme",
  },
  explicit: true,
  enrolledByUserId: "member-1",
  canUnbind: true,
} satisfies EnvironmentHostBinding;

function sampleStaged(): StagedHostInstallSource {
  const fixtureRoot = mkdtempSync(
    join(tmpdir(), "traycer-host-install-stage-"),
  );
  stagedFixtureRoots.push(fixtureRoot);
  const stagingDir = join(fixtureRoot, "staging");
  const archivePath = join(fixtureRoot, "archive.tar.gz");
  const executablePath = join(stagingDir, "traycer-host");
  const executableBytes = "fixture host executable";
  mkdirSync(stagingDir, { recursive: true });
  writeFileSync(archivePath, "fixture verified archive");
  writeFileSync(executablePath, executableBytes);
  return {
    stagingDir,
    archivePath,
    archiveIsTemporary: true,
    acquiredFromLocalSource: false,
    executablePath,
    version: "2.0.0",
    runtimeVersion: null,
    source: { kind: "registry", value: "2.0.0" },
    archiveSha256: "b".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: Buffer.byteLength(executableBytes),
    targetRegistryEntry: null,
  };
}

function sampleLifecycleHandle(): ServiceInstallLifecycleHandle {
  return {
    state: {
      priorState: "running",
      stoppedBeforeSwap: true,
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

function baseArgs(overrides: Partial<HostInstallArgs>): HostInstallArgs {
  return {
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
    ...overrides,
  };
}

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

// Sign-in pre-flight tests need to vary `nonInteractive`/`json` without
// touching every other test's plain `fakeCtx()` call site.
function fakeCtxWithRuntime(overrides: {
  nonInteractive: boolean;
  json: boolean;
}): CommandContext {
  const ctx = fakeCtx();
  return {
    ...ctx,
    runtime: {
      ...ctx.runtime,
      nonInteractive: overrides.nonInteractive,
      json: overrides.json,
    },
  };
}

// The sign-in pre-flight's prompt gate reads `process.stdout.isTTY` directly
// (not through `ctx`). Under vitest it is normally an absent property (no
// own descriptor), not `false` - captured once at module load, before any
// test touches it, so `afterEach` can restore the exact original shape.
const originalStdoutIsTTYDescriptor = Object.getOwnPropertyDescriptor(
  process.stdout,
  "isTTY",
);

function setStdoutIsTTY(value: boolean): void {
  Object.defineProperty(process.stdout, "isTTY", {
    value,
    configurable: true,
  });
}

function inlineSignInDeviceFlow(token: string): () => Promise<InlineSignIn> {
  return async () => {
    mocks.resolveHostAuthMock.mockResolvedValue({
      token,
      authnBaseUrl: "https://authn.test",
      userId: "test-person",
    });
    await writeCredentialsFile(
      cliCredentialsPath("production"),
      inlineSignInCredentials(token),
      0,
    );
    return inlineSignIn(token);
  };
}

const RECOVERING_NOTE =
  "host authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it";

describe("buildHostInstallCommand", () => {
  beforeEach(() => {
    mocks.legacyHost = null;
    // Default stand-ins so the bytes-only branch (which now calls these
    // directly) never falls through to the real, side-effecting
    // implementations. `resetAllMocks` in `afterEach` wipes these between
    // tests, so they're re-applied here rather than once at module load.
    mocks.createServiceControllerMock.mockReturnValue({
      install: vi.fn(),
      uninstall: vi.fn(),
      status: vi.fn(),
      stop: vi.fn(),
      start: vi.fn(),
      restart: vi.fn(),
    });
    mocks.serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      displayName: "Traycer Host",
      environment: "production",
      devSlot: null,
    });
    mocks.currentInstallPlatformMock.mockReturnValue("darwin");
    // Pin the prompt gate rather than depending on vitest leaving `isTTY`
    // absent: a TTY-attached local run would otherwise send the signed-out
    // tests down the prompt path and fail only on some machines. Tests that
    // want the prompt call `setStdoutIsTTY(true)` themselves.
    setStdoutIsTTY(false);
    // Every existing test predates the sign-in pre-flight and expects to run
    // as signed-in with zero prompt/warning noise - default to that so only
    // the tests that care about auth need to override it.
    mocks.resolveHostAuthMock.mockResolvedValue({
      token: "test-token",
      authnBaseUrl: "https://authn.test",
      userId: "user-1",
    });
    // Every signed-in, non-JSON, service-started install now also runs
    // post-install credential provisioning. Default to an outcome that adds
    // NO human suffix ({ kind: "active", minted: false }) so existing
    // human/data assertions on other fields stay green; only the tests below
    // that care about provisioning override this.
    mocks.provisionInstalledHostCredentialMock.mockResolvedValue({
      kind: "active",
      minted: false,
    });
    // Default: the floor clears. Individual tests override this to prove
    // the site's refusal wiring.
    mocks.readInstalledFloorOperandsMock.mockResolvedValue({
      version: null,
      storeFormats: null,
    });
    mocks.gateStoreFormatFloorMock.mockResolvedValue({
      clearedVersion: "2.0.0",
      publishedStoreFormats: null,
      acceptStoreFormatLoss: false,
      site: "host install",
    });
    mocks.validateIdentityMock.mockResolvedValue({
      kind: "valid",
      user: signedInAcmeUser(),
    });
    mocks.readOwnTeamSeatRoleMock.mockResolvedValue("admin");
    mocks.completeTeamInstallMock.mockResolvedValue(teamBindingFixture);
    mocks.teamTokenPreparationMock.mockResolvedValue(null);
    mocks.waitForTeamTokenInstallMock.mockResolvedValue({
      hostId: "host-local",
      environmentId: "environment-acme",
    });
  });

  afterEach(() => {
    // resetAllMocks (not clearAllMocks) so a mockResolvedValue/
    // mockRejectedValue configured in one test can't leak into the next -
    // matches host-update.test.ts's convention.
    vi.resetAllMocks();
    vi.unstubAllGlobals();
    mocks.callOrder = [];
    rmSync(hostEnrollmentRecordPath("production"), { force: true });
    rmSync(hostEnrollmentRecordPath(config.environment), { force: true });
    rmSync(hostTeamInstallTokenPath("production"), { force: true });
    for (const fixtureRoot of stagedFixtureRoots.splice(0)) {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
    // Unconditional: a test that never touched `isTTY` restores a no-op
    // descriptor identical to the original, so this can't leak either way.
    if (originalStdoutIsTTYDescriptor === undefined) {
      Reflect.deleteProperty(process.stdout, "isTTY");
    } else {
      Object.defineProperty(
        process.stdout,
        "isTTY",
        originalStdoutIsTTYDescriptor,
      );
    }
  });

  it("stages entirely before the lock is ever acquired, and commits only inside it", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: sampleRecord("1.0.0"),
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(baseArgs({}));
    await command(fakeCtx());

    expect(mocks.callOrder).toEqual([
      "auth-resolve",
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
      // Post-install credential provisioning: signed in, service started,
      // not JSON - re-reads auth, then provisions.
      "auth-resolve",
      "credential-provision",
    ]);
  });

  it("sends a successful --team install on a machine with a registered host through the shared team completion step", async () => {
    registerHostOnMachine();
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const ctx = fakeCtx();
    const result = await buildHostInstallCommand(
      baseArgs({ team: "team/acme" }),
    )(ctx);

    expect(result.data).toMatchObject({ teamBinding: teamBindingFixture });
    expect(result.human).toBe(
      "installed host 2.0.0 (executable=/tmp/traycer-host); belongs to acme",
    );

    expect(mocks.completeTeamInstallMock).toHaveBeenCalledWith(
      "team/acme",
      expect.objectContaining({
        preflight: { state: "signed-in", reason: null },
        inlineSignIn: null,
      }),
      ctx.progress,
    );
    expect(mocks.callOrder.indexOf("sign-in-list-read")).toBeGreaterThanOrEqual(
      0,
    );
    expect(mocks.callOrder.indexOf("sign-in-list-read")).toBeLessThan(
      mocks.callOrder.indexOf("stage"),
    );
  });

  // What the summary says of the credential probe while the give is pending.
  // The probe judged the process the command started, before the give.
  const pendingGiveProbes: readonly {
    readonly probe: string;
    readonly credentialProvision: HostCredentialProvisionOutcome;
    readonly human: string;
  }[] = [
    {
      probe:
        "authorized the computer for the person, which the give ended: no note",
      credentialProvision: { kind: "active", minted: true },
      human: `installed host 2.0.0 (executable=/tmp/traycer-host); belongs to acme\n${RECOVERING_NOTE}`,
    },
    {
      probe: "ended with the still-recovering note: printed once",
      credentialProvision: { kind: "unreachable" },
      human: `installed host 2.0.0 (executable=/tmp/traycer-host); ${RECOVERING_NOTE}; belongs to acme`,
    },
    {
      probe: "ended with an update hint: printed as before",
      credentialProvision: { kind: "unsupported" },
      human: `installed host 2.0.0 (executable=/tmp/traycer-host); host authorization not confirmed - update the Traycer CLI using your install method, run \`traycer host update\`, then \`traycer login\`; belongs to acme\n${RECOVERING_NOTE}`,
    },
  ];

  it.each(pendingGiveProbes)(
    "install --team keeps its first line, names the team and ends still recovering, exit 0, when the give ends pending and the credential probe $probe",
    async ({ credentialProvision, human }) => {
      registerHostOnMachine();
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });
      mocks.provisionInstalledHostCredentialMock.mockResolvedValue(
        credentialProvision,
      );
      mocks.completeTeamInstallMock.mockRejectedValue(
        new installAuthModule.TeamGivePending("acme"),
      );

      const result = await buildHostInstallCommand(baseArgs({ team: "acme" }))(
        fakeCtx(),
      );

      expect(result).toMatchObject({
        data: {
          teamBinding: null,
          teamRecoveryPending: true,
          credentialProvision: { kind: "recovery-pending" },
        },
        human,
        exitCode: 0,
      });
    },
  );

  it.each(
    [
      {
        label: "a person who belongs to no team",
        user: signedInNonMemberUser,
        team: "team/acme",
      },
      {
        label: "a member who mistypes the slug",
        user: signedInAcmeUser,
        team: "team/acmee",
      },
    ].flatMap((teamCase) =>
      TEAM_INSTALL_ROADS.map((road) => ({ ...teamCase, ...road })),
    ),
  )(
    "stops --team for $label on $road before anything is installed",
    async ({ user, team, hostRegistered }) => {
      if (hostRegistered) registerHostOnMachine();
      const mintRequests = stubMintAnswer(() => null);
      mocks.validateIdentityMock.mockResolvedValue({
        kind: "valid",
        user: user(),
      });
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );

      await expect(
        buildHostInstallCommand(baseArgs({ team }))(fakeCtx()),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: TEAM_SLUG_SENTENCE,
        exitCode: 1,
      });

      expect(mocks.callOrder).not.toContain("stage");
      expect(mocks.callOrder).not.toContain("commit");
      expect(mocks.stageHostInstallSourceMock).not.toHaveBeenCalled();
      expect(mocks.commitHostInstallSourceMock).not.toHaveBeenCalled();
      expect(mocks.createServiceInstallLifecycleMock).not.toHaveBeenCalled();
      expect(mocks.createBytesOnlyInstallLifecycleMock).not.toHaveBeenCalled();
      expect(mocks.completeTeamInstallMock).not.toHaveBeenCalled();
      expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
      expect(mocks.legacyHost).toBeNull();
      expect(mintRequests).toEqual([]);
      expect(stagedTeamTokenFile()).toBeNull();
    },
  );

  it.each(TEAM_INSTALL_ROADS)(
    "stops --team on $road before anything is installed when the sign-in's teams cannot be read",
    async ({ hostRegistered }) => {
      if (hostRegistered) registerHostOnMachine();
      const mintRequests = stubMintAnswer(() => null);
      mocks.validateIdentityMock.mockResolvedValue({ kind: "network-error" });
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());

      await expect(
        buildHostInstallCommand(baseArgs({ team: "team/acme" }))(fakeCtx()),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
        message: AUTHN_UNREACHABLE_SENTENCE,
        exitCode: 1,
      });

      expect(mocks.stageHostInstallSourceMock).not.toHaveBeenCalled();
      expect(mocks.createServiceInstallLifecycleMock).not.toHaveBeenCalled();
      expect(mocks.completeTeamInstallMock).not.toHaveBeenCalled();
      expect(mintRequests).toEqual([]);
      expect(stagedTeamTokenFile()).toBeNull();
    },
  );

  it("uses a prepared team token before auth, waits after commit, and returns only the target receipt", async () => {
    const prepared = {
      environmentId: "environment-acme",
      tokenHash: "e".repeat(64),
    } satisfies PreparedTeamTokenInstall;
    const receipt = {
      hostId: "host-local",
      environmentId: "environment-acme",
    };
    mocks.teamTokenPreparationMock.mockResolvedValue(prepared);
    mocks.waitForTeamTokenInstallMock.mockResolvedValue(receipt);
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    const signInPreflight = vi.spyOn(installAuthModule, "runSignInPreflight");
    const personalProvision = vi.spyOn(
      installAuthModule,
      "maybeProvisionCredential",
    );

    const result = await buildHostInstallCommand(
      baseArgs({ team: "environment-acme" }),
    )(fakeCtx());

    expect(mocks.callOrder).toEqual([
      "team-token-prepare",
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
      "team-token-wait",
      "team-token-finished",
    ]);
    expect(mocks.waitForTeamTokenInstallMock).toHaveBeenCalledWith(
      "production",
      prepared,
      TEAM_INSTALL_RECEIPT_WAIT_MS,
      "environment-acme",
    );
    expect(signInPreflight).not.toHaveBeenCalled();
    expect(personalProvision).not.toHaveBeenCalled();
    expect(mocks.completeTeamInstallMock).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({ teamInstallReceipt: receipt });
    expect(JSON.stringify(result.data)).not.toContain(prepared.tokenHash);
    expect(JSON.stringify(result.data)).not.toContain('"token"');
  });

  it("reports that a token install is still being confirmed before waiting for its receipt", async () => {
    const prepared = {
      environmentId: "environment-acme",
      tokenHash: "c".repeat(64),
    } satisfies PreparedTeamTokenInstall;
    const receipt = {
      hostId: "host-local",
      environmentId: "environment-acme",
    };
    const ctx = fakeCtx();
    mocks.teamTokenPreparationMock.mockResolvedValue(prepared);
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    mocks.waitForTeamTokenInstallMock.mockImplementation(async () => {
      expect(ctx.progress).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: "host-team",
          message: "Waiting for this computer to join the team…",
        }),
      );
      return receipt;
    });

    await buildHostInstallCommand(baseArgs({ team: "environment-acme" }))(ctx);

    expect(mocks.waitForTeamTokenInstallMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a failing install inside the team-token operation before any receipt wait", async () => {
    const prepared = {
      environmentId: "environment-acme",
      tokenHash: "f".repeat(64),
    } satisfies PreparedTeamTokenInstall;
    mocks.teamTokenPreparationMock.mockResolvedValue(prepared);
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.stageHostInstallSourceMock.mockRejectedValue(
      new Error("token-path staging failed"),
    );

    await expect(
      buildHostInstallCommand(baseArgs({ team: "environment-acme" }))(
        fakeCtx(),
      ),
    ).rejects.toThrow("token-path staging failed");

    expect(mocks.callOrder.at(-1)).toBe("team-token-finished");
    expect(mocks.waitForTeamTokenInstallMock).not.toHaveBeenCalled();
    expect(mocks.completeTeamInstallMock).not.toHaveBeenCalled();
  });

  it("propagates a team-token receipt timeout after the install commits", async () => {
    const prepared = {
      environmentId: "environment-acme",
      tokenHash: "b".repeat(64),
    } satisfies PreparedTeamTokenInstall;
    mocks.teamTokenPreparationMock.mockResolvedValue(prepared);
    mocks.waitForTeamTokenInstallMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "team install receipt deadline reached",
        details: null,
        exitCode: 1,
      }),
    );
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    await expect(
      buildHostInstallCommand(baseArgs({ team: "environment-acme" }))(
        fakeCtx(),
      ),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.AUTH_REJECTED });
    expect(mocks.callOrder).toEqual([
      "team-token-prepare",
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
      "team-token-wait",
      "team-token-finished",
    ]);
    expect(mocks.completeTeamInstallMock).not.toHaveBeenCalled();
  });

  it.each(TEAM_INSTALL_ROADS)(
    "stops --team for a Viewer on $road before anything is installed",
    async ({ hostRegistered }) => {
      if (hostRegistered) registerHostWithIdOnMachine(ENROLLED_HOST_ID);
      const mintRequests = stubMintAnswer(mintedAnswer);
      mocks.readOwnTeamSeatRoleMock.mockResolvedValue("viewer");
      mocks.readHostOwnershipMock.mockResolvedValue(
        directoryNamesPersonsComputer(),
      );
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );

      await expect(
        buildHostInstallCommand(baseArgs({ team: "team/acme" }))(fakeCtx()),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.ENVIRONMENT_SEAT_WITHOUT_WRITE,
        message: VIEWER_CANNOT_ADD_COMPUTER_SENTENCE,
        exitCode: 1,
      });

      expect(mocks.callOrder).not.toContain("stage");
      expect(mocks.callOrder).not.toContain("commit");
      expect(mocks.stageHostInstallSourceMock).not.toHaveBeenCalled();
      expect(mocks.commitHostInstallSourceMock).not.toHaveBeenCalled();
      expect(mocks.createServiceInstallLifecycleMock).not.toHaveBeenCalled();
      expect(mocks.createBytesOnlyInstallLifecycleMock).not.toHaveBeenCalled();
      expect(mocks.completeTeamInstallMock).not.toHaveBeenCalled();
      expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
      expect(mocks.legacyHost).toBeNull();
      expect(mintRequests).toEqual([]);
      expect(stagedTeamTokenFile()).toBeNull();
    },
  );

  it("sends --team install for a Viewer whose registered computer is already the team's through the shared team completion step", async () => {
    registerHostWithIdOnMachine(ENROLLED_HOST_ID);
    mocks.readOwnTeamSeatRoleMock.mockResolvedValue("viewer");
    mocks.readHostOwnershipMock.mockResolvedValue(
      directoryNamesTeamsComputer(),
    );
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const result = await buildHostInstallCommand(
      baseArgs({ team: "team/acme" }),
    )(fakeCtx());

    expect(mocks.readHostOwnershipMock).toHaveBeenCalledWith(
      "https://authn.test",
      "test-token",
      ENROLLED_HOST_ID,
    );
    expect(mocks.completeTeamInstallMock).toHaveBeenCalledOnce();
    expect(result.data).toMatchObject({ teamBinding: teamBindingFixture });
  });

  it.each(TEAM_INSTALL_ROADS)(
    "does not stop --team on $road when the person's role is not read",
    async ({ hostRegistered }) => {
      if (hostRegistered) registerHostWithIdOnMachine(ENROLLED_HOST_ID);
      const mintRequests = stubMintAnswer(mintedAnswer);
      mocks.readOwnTeamSeatRoleMock.mockResolvedValue(null);
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });

      await buildHostInstallCommand(baseArgs({ team: "team/acme" }))(fakeCtx());

      expect(mocks.readHostOwnershipMock).not.toHaveBeenCalled();
      expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledOnce();
      expect(mocks.completeTeamInstallMock).toHaveBeenCalledTimes(
        hostRegistered ? 1 : 0,
      );
      expect(mintRequests).toHaveLength(hostRegistered ? 0 : 1);
    },
  );

  it("installs, then ends a Viewer's give with the sentence and sends nothing to the computer, when the directory did not answer before the install", async () => {
    registerHostWithIdOnMachine(ENROLLED_HOST_ID);
    mocks.readOwnTeamSeatRoleMock.mockResolvedValue("viewer");
    mocks.readHostOwnershipMock
      .mockResolvedValueOnce({ kind: "network-error" })
      .mockResolvedValue(directoryNamesPersonsComputer());
    const legacyHost = new LegacyTeamHost();
    mocks.legacyHost = legacyHost;
    const actual = await vi.importActual<
      typeof import("../../host/install-auth")
    >("../../host/install-auth");
    mocks.completeTeamInstallMock.mockImplementation(
      actual.completeTeamInstall,
    );
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const ctx = fakeCtx();
    await expect(
      buildHostInstallCommand(baseArgs({ team: "acme" }))(ctx),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.ENVIRONMENT_SEAT_WITHOUT_WRITE,
      message: VIEWER_CANNOT_ADD_COMPUTER_SENTENCE,
      exitCode: 1,
    });

    expect(mocks.stageHostInstallSourceMock).toHaveBeenCalledOnce();
    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledOnce();
    expect(mocks.readHostOwnershipMock).toHaveBeenCalledTimes(2);
    expect(legacyHost.requests).toEqual([]);
    expect(ctx.progress).not.toHaveBeenCalledWith(
      expect.objectContaining({ stage: "host-team" }),
    );
  });

  it("the CLI does not send a team target to a host that cannot transfer", async () => {
    registerHostOnMachine();
    mocks.resolveHostAuthMock.mockResolvedValue({
      token: "test-token",
      authnBaseUrl: "https://authn.test",
      userId: "user-1",
    });
    mocks.validateIdentityMock.mockResolvedValue({
      kind: "valid",
      user: signedInAcmeUser(),
    });
    mocks.readHostOwnershipMock.mockResolvedValue({
      kind: "ok",
      host: {
        hostId: "host-local",
        owner: { kind: "user", id: "user-1" },
        kind: "personal",
        remoteAccess: false,
      },
    });
    const legacyHost = new LegacyTeamHost();
    mocks.legacyHost = legacyHost;
    const actual = await vi.importActual<
      typeof import("../../host/install-auth")
    >("../../host/install-auth");
    mocks.completeTeamInstallMock.mockImplementation(
      actual.completeTeamInstall,
    );
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "install-compat",
    });

    const ctx = fakeCtx();
    await expect(
      buildHostInstallCommand(baseArgs({ team: "acme" }))(ctx),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_INCOMPATIBLE,
      message: expect.stringContaining("traycer host update"),
    });
    expect(mocks.validateIdentityMock).toHaveBeenCalledTimes(2);
    expect(legacyHost.requests).toEqual([]);
    expect(ctx.progress).not.toHaveBeenCalledWith(
      expect.objectContaining({ stage: "host-team" }),
    );
  });

  it.each(["stage", "transfer", "post-swap"] as const)(
    "warns about the retained sign-in when team install fails at %s through the real credentials file",
    async (failure) => {
      registerHostOnMachine();
      setStdoutIsTTY(true);
      mocks.resolveHostAuthMock.mockResolvedValue(null);
      const token = `retained-install-${failure}`;
      mocks.runDeviceAuthFlowMock.mockImplementation(
        inlineSignInDeviceFlow(token),
      );
      const handle = sampleLifecycleHandle();
      if (failure === "stage")
        mocks.stageHostInstallSourceMock.mockRejectedValue(
          new Error("stage failed"),
        );
      else mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      if (failure === "transfer")
        mocks.completeTeamInstallMock.mockRejectedValue(
          new Error("transfer failed"),
        );
      if (failure === "post-swap") handle.state.postSwapError = "start failed";
      mocks.createServiceInstallLifecycleMock.mockReturnValue(handle);
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "install-warning",
      });
      const ctx = fakeCtx();
      const pending = buildHostInstallCommand(baseArgs({ team: "acme" }))(ctx);
      if (failure === "post-swap")
        await expect(pending).resolves.toMatchObject({ exitCode: 1 });
      else await expect(pending).rejects.toThrow(`${failure} failed`);
      expect(
        (await readCredentialsFile(cliCredentialsPath("production")))?.token,
      ).toBe(token);
      expect(ctx.output.humanRequired).toHaveBeenCalledWith(
        RETAINED_SIGN_IN_WARNING,
      );
    },
  );

  it("passes the inline-created sign-in token into team completion", async () => {
    registerHostOnMachine();
    mocks.resolveHostAuthMock.mockResolvedValue(null);
    mocks.runDeviceAuthFlowMock.mockImplementation(() => {
      mocks.resolveHostAuthMock.mockResolvedValue({
        token: "inline-team-token",
        authnBaseUrl: "https://authn.test",
        userId: "member-1",
      });
      return Promise.resolve({
        token: "inline-team-token",
        user: { id: "member-1", email: "member@example.test", name: "Member" },
        authnBaseUrl: "https://authn.test",
      });
    });
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    setStdoutIsTTY(true);

    const ctx = fakeCtx();
    await buildHostInstallCommand(baseArgs({ team: "acme" }))(ctx);

    expect(mocks.completeTeamInstallMock).toHaveBeenCalledWith(
      "acme",
      expect.objectContaining({
        inlineSignIn: { token: "inline-team-token", userId: "member-1" },
      }),
      ctx.progress,
    );
  });

  it("signed out + noninteractive --team refuses before any staged bytes exist", async () => {
    mocks.resolveHostAuthMock.mockResolvedValue(null);
    const fixtureRoot = mkdtempSync(
      join(tmpdir(), "traycer-team-install-preflight-"),
    );
    const stagedBytesPath = join(fixtureRoot, "staged-host-bytes");
    mocks.stageHostInstallSourceMock.mockImplementation(async () => {
      writeFileSync(stagedBytesPath, "host archive");
      return sampleStaged();
    });

    try {
      await expect(
        buildHostInstallCommand(baseArgs({ team: "acme" }))(
          fakeCtxWithRuntime({ nonInteractive: true, json: true }),
        ),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS });

      expect(existsSync(stagedBytesPath)).toBe(false);
      expect(mocks.stageHostInstallSourceMock).not.toHaveBeenCalled();
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  describe("--team on a machine with no host yet", () => {
    it("mints by the resolved environment id and stages the token before download or start, with no personal credential, transfer or restart", async () => {
      const mintRequests = stubMintAnswer(mintedAnswer);
      const inlineToken = "inline-enrol-success";
      setStdoutIsTTY(true);
      mocks.resolveHostAuthMock.mockResolvedValue(null);
      mocks.runDeviceAuthFlowMock.mockImplementation(
        inlineSignInDeviceFlow(inlineToken),
      );
      mocks.validateIdentityMock.mockResolvedValue({
        kind: "valid",
        user: signedInAcmeUser(),
      });
      const tokenFileWhen: { at: string; file: string | null }[] = [];
      mocks.stageHostInstallSourceMock.mockImplementation(() => {
        tokenFileWhen.push({ at: "stage", file: stagedTeamTokenFile() });
        return Promise.resolve(sampleStaged());
      });
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockImplementation(() => {
        tokenFileWhen.push({ at: "start", file: stagedTeamTokenFile() });
        return Promise.resolve({
          record: sampleRecord("2.0.0"),
          previous: null,
          installGeneration: "id:install-2.0.0",
        });
      });
      const receipt = {
        hostId: "host-local",
        environmentId: MINTED_ENVIRONMENT_ID,
      };
      mocks.waitForTeamTokenInstallMock.mockResolvedValue(receipt);

      const ctx = fakeCtx();
      const result = await buildHostInstallCommand(
        baseArgs({ team: "team/acme" }),
      )(ctx);

      expect(mintRequests).toEqual([
        {
          url: `${config.authnBaseUrl}/api/v3/hosts/team-install-tokens`,
          authorization: `Bearer ${inlineToken}`,
          body: { environmentId: MINTED_ENVIRONMENT_ID },
        },
      ]);
      expect(tokenFileWhen).toEqual([
        { at: "stage", file: MINTED_TOKEN_FILE },
        { at: "start", file: MINTED_TOKEN_FILE },
      ]);
      expect(mocks.callOrder.indexOf("sign-in-list-read")).toBeGreaterThan(-1);
      expect(mocks.callOrder.indexOf("sign-in-list-read")).toBeLessThan(
        mocks.callOrder.indexOf("stage"),
      );
      expect(mocks.callOrder.indexOf("team-token-wait")).toBeGreaterThan(
        mocks.callOrder.indexOf("commit"),
      );
      expect(mocks.waitForTeamTokenInstallMock).toHaveBeenCalledWith(
        "production",
        {
          environmentId: MINTED_ENVIRONMENT_ID,
          tokenHash: createHash("sha256").update(MINTED_TOKEN).digest("hex"),
        },
        TEAM_INSTALL_RECEIPT_WAIT_MS,
        "team/acme",
      );
      expect(result.human).toContain("This computer belongs to acme.");
      expect(result.exitCode).toBe(0);
      expect(result.data).toMatchObject({
        teamBinding: null,
        teamInstallReceipt: receipt,
      });
      expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
      expect(mocks.callOrder).not.toContain("credential-provision");
      expect(mocks.completeTeamInstallMock).not.toHaveBeenCalled();
      expect(mocks.legacyHost).toBeNull();
      expect(ctx.progress).not.toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("Restarting Traycer"),
        }),
      );
      expect(JSON.stringify(result)).not.toContain(MINTED_TOKEN);
      expect(
        JSON.stringify(vi.mocked(ctx.output.human).mock.calls),
      ).not.toContain(MINTED_TOKEN);
      expect(ctx.output.humanRequired).not.toHaveBeenCalledWith(
        RETAINED_SIGN_IN_WARNING,
      );
    });

    it("a cancel signal during the download clears the stage and the abandoned install never commits", async () => {
      stubMintAnswer(mintedAnswer);
      setStdoutIsTTY(true);
      mocks.resolveHostAuthMock.mockResolvedValue(null);
      mocks.runDeviceAuthFlowMock.mockImplementation(
        inlineSignInDeviceFlow("inline-enrol-cancelled"),
      );
      mocks.validateIdentityMock.mockResolvedValue({
        kind: "valid",
        user: signedInAcmeUser(),
      });
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      const downloadBegan = Promise.withResolvers<void>();
      const download = Promise.withResolvers<StagedHostInstallSource>();
      const discarded = Promise.withResolvers<void>();
      let stagedWhenDownloadBegan: string | null = null;
      mocks.stageHostInstallSourceMock.mockImplementation(() => {
        stagedWhenDownloadBegan = stagedTeamTokenFile();
        downloadBegan.resolve();
        return download.promise;
      });
      mocks.discardStagedHostInstallSourceMock.mockImplementation(async () => {
        discarded.resolve();
      });
      const listenersBefore = process.listenerCount("SIGINT");

      const ctx = fakeCtx();
      const running = buildHostInstallCommand(baseArgs({ team: "team/acme" }))(
        ctx,
      );
      const settled = running.then(
        () => null,
        (error: unknown) => error,
      );
      await downloadBegan.promise;
      process.emit("SIGINT");
      const rejection = await settled;

      expect(stagedWhenDownloadBegan).toBe(MINTED_TOKEN_FILE);
      expect(rejection).toBeInstanceOf(CommandCancelled);
      expect(rejection).toMatchObject({ signal: "SIGINT" });
      expect(stagedTeamTokenFile()).toBeNull();
      expect(process.listenerCount("SIGINT")).toBe(listenersBefore);
      expect(ctx.output.humanRequired).toHaveBeenCalledWith(
        RETAINED_SIGN_IN_WARNING,
      );

      download.resolve(sampleStaged());
      await discarded.promise;

      expect(mocks.commitHostInstallSourceMock).not.toHaveBeenCalled();
      expect(mocks.callOrder).not.toContain("commit");
      expect(mocks.discardStagedHostInstallSourceMock).toHaveBeenCalledTimes(1);
      expect(stagedTeamTokenFile()).toBeNull();
    }, 5_000);

    it.each(MINT_FAILURES)(
      "stops before anything is installed when $label at the token's mint",
      async ({ answer, error, mints }) => {
        const mintRequests = stubMintAnswer(answer);
        mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
        mocks.createServiceInstallLifecycleMock.mockReturnValue(
          sampleLifecycleHandle(),
        );

        await expect(
          buildHostInstallCommand(baseArgs({ team: "acme" }))(fakeCtx()),
        ).rejects.toMatchObject({ ...error, exitCode: 1 });

        expect(mintRequests).toHaveLength(mints);
        expect(mocks.stageHostInstallSourceMock).not.toHaveBeenCalled();
        expect(mocks.createServiceInstallLifecycleMock).not.toHaveBeenCalled();
        expect(mocks.commitHostInstallSourceMock).not.toHaveBeenCalled();
        expect(mocks.completeTeamInstallMock).not.toHaveBeenCalled();
        expect(
          mocks.provisionInstalledHostCredentialMock,
        ).not.toHaveBeenCalled();
        expect(stagedTeamTokenFile()).toBeNull();
      },
    );

    it("reminds about an inline-created sign-in when staging fails after the token was staged", async () => {
      const inlineToken = "inline-enrol-stage-failure";
      setStdoutIsTTY(true);
      mocks.resolveHostAuthMock.mockResolvedValue(null);
      mocks.runDeviceAuthFlowMock.mockImplementation(
        inlineSignInDeviceFlow(inlineToken),
      );
      mocks.validateIdentityMock.mockResolvedValue({
        kind: "valid",
        user: signedInAcmeUser(),
      });
      const mintRequests = stubMintAnswer(mintedAnswer);
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.stageHostInstallSourceMock.mockRejectedValue(
        new Error("host download staging failed"),
      );
      const ctx = fakeCtx();

      await expect(
        buildHostInstallCommand(baseArgs({ team: "acme" }))(ctx),
      ).rejects.toThrow("host download staging failed");

      expect(mintRequests).toHaveLength(1);
      expect(mocks.callOrder).toContain("stage");
      expect(mocks.commitHostInstallSourceMock).not.toHaveBeenCalled();
      expect(mocks.createServiceInstallLifecycleMock).toHaveBeenCalledTimes(1);
      expect(mocks.waitForTeamTokenInstallMock).not.toHaveBeenCalled();
      expect(stagedTeamTokenFile()).toBeNull();
      expect(ctx.output.humanRequired).toHaveBeenCalledWith(
        RETAINED_SIGN_IN_WARNING,
      );
      expect(
        (await readCredentialsFile(cliCredentialsPath("production")))?.token,
      ).toBe(inlineToken);
    });

    it("reminds a person who signed in inline that the sign-in stays when the team is refused", async () => {
      setStdoutIsTTY(true);
      mocks.resolveHostAuthMock.mockResolvedValue(null);
      mocks.runDeviceAuthFlowMock.mockImplementation(
        inlineSignInDeviceFlow("retained-refused-team"),
      );
      mocks.validateIdentityMock.mockResolvedValue({
        kind: "valid",
        user: signedInNonMemberUser(),
      });
      const mintRequests = stubMintAnswer(() => null);
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());

      const ctx = fakeCtx();
      await expect(
        buildHostInstallCommand(baseArgs({ team: "acme" }))(ctx),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: TEAM_SLUG_SENTENCE,
      });

      expect(ctx.output.humanRequired).toHaveBeenCalledWith(
        RETAINED_SIGN_IN_WARNING,
      );
      expect(mintRequests).toEqual([]);
      expect(mocks.stageHostInstallSourceMock).not.toHaveBeenCalled();
    });
  });

  // Every existing fixture in this file passes `lifecycleOrigin:
  // "terminal"` (`baseArgs`'s default), so nothing here pins that an
  // explicit `--lifecycle-origin desktop` actually reaches the publisher
  // `commitHostInstallSourceWithAttempt` registers on the lifecycle handle.
  it("threads lifecycleOrigin: desktop into the host-start adoption publisher registered on the lifecycle handle", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    const setHostStartAdoptionPublisherMock = vi.fn();
    mocks.createServiceInstallLifecycleMock.mockReturnValue({
      ...sampleLifecycleHandle(),
      lifecycle: {
        ...sampleLifecycleHandle().lifecycle,
        setHostStartAdoptionPublisher: setHostStartAdoptionPublisherMock,
      },
    });
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: sampleRecord("1.0.0"),
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(
      baseArgs({ lifecycleOrigin: "desktop" }),
    );
    await command(fakeCtx());

    expect(setHostStartAdoptionPublisherMock).toHaveBeenCalledTimes(1);
    const registeredPublisher = setHostStartAdoptionPublisherMock.mock
      .calls[0]?.[0] as (serviceLabel: string) => Promise<unknown>;
    expect(typeof registeredPublisher).toBe("function");

    await registeredPublisher("ai.traycer.host");

    expect(mocks.publishHostStartAdoptionMock).toHaveBeenCalledTimes(1);
    expect(mocks.publishHostStartAdoptionMock.mock.calls[0]?.[3]).toBe(
      "desktop",
    );
  });

  it("consults the store-format floor with the explicit --release target before staging, and refuses without staging anything when the floor refuses", async () => {
    mocks.gateStoreFormatFloorMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
        message: "host install: refusing to install host 1.2.0",
        details: null,
        exitCode: 1,
      }),
    );

    const command = buildHostInstallCommand(
      baseArgs({ versionRequest: "1.2.0" }),
    );

    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
    });

    expect(mocks.gateStoreFormatFloorMock).toHaveBeenCalledTimes(1);
    expect(mocks.gateStoreFormatFloorMock.mock.calls[0]?.[0]).toMatchObject({
      targetVersion: "1.2.0",
      site: "host install",
    });
    // Nothing downstream of the refused gate ran.
    expect(mocks.stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(mocks.commitHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("proceeds to stage when the floor clears, threading --accept-store-format-loss into the gate call", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("1.2.0"),
      previous: sampleRecord("1.0.0"),
      installGeneration: "id:install-1.2.0",
    });

    const command = buildHostInstallCommand(
      baseArgs({ versionRequest: "1.2.0", acceptStoreFormatLoss: true }),
    );
    await command(fakeCtx());

    expect(mocks.gateStoreFormatFloorMock).toHaveBeenCalledTimes(1);
    expect(mocks.gateStoreFormatFloorMock.mock.calls[0]?.[0]).toMatchObject({
      targetVersion: "1.2.0",
      acceptStoreFormatLoss: true,
      site: "host install",
    });
    expect(mocks.stageHostInstallSourceMock).toHaveBeenCalledTimes(1);
  });

  it("--no-service-register skips the service lifecycle entirely: no stop, no register, no start (Finding 4)", async () => {
    // `createServiceInstallLifecycle`'s `bootstrap: null` still rewrites and
    // re-loads an EXISTING OS registration post-swap (see `service/install-
    // lifecycle.ts`'s `afterSwap`) - that is NOT the bytes-only contract
    // `--no-service-register` promises. The fix skips that lifecycle
    // entirely and uses the bytes-only builder instead.
    const bytesOnlyLifecycle = {
      beforeSwap: vi.fn(async () => {}),
      afterSwap: vi.fn(async () => {}),
      swapLockRecovery: null,
    };
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createBytesOnlyInstallLifecycleMock.mockReturnValue(
      bytesOnlyLifecycle,
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(
      baseArgs({ noServiceRegister: true }),
    );
    const result = await command(fakeCtx());

    // The stop/register/rewrite/start-capable lifecycle is never built at
    // all - not built-then-unused, never constructed.
    expect(mocks.createServiceInstallLifecycleMock).not.toHaveBeenCalled();
    expect(mocks.createBytesOnlyInstallLifecycleMock).toHaveBeenCalledTimes(1);
    // The bytes-only lifecycle - not a `createServiceInstallLifecycle`
    // handle's lifecycle - is what actually reaches the commit.
    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({ lifecycle: bytesOnlyLifecycle }),
    );
    // `commitHostInstallSource` (which owns invoking the hooks) is mocked
    // here, so neither hook having fired proves nothing in the command
    // layer itself calls stop/register/start directly.
    expect(bytesOnlyLifecycle.beforeSwap).not.toHaveBeenCalled();
    expect(bytesOnlyLifecycle.afterSwap).not.toHaveBeenCalled();
    // No service action is reported - activation remains a separate step.
    expect(result.data).toMatchObject({ serviceLifecycle: null });
  });

  it("rejects --force combined with --if-idle before staging anything (mutually exclusive: one refuses on busy work, the other kills it)", async () => {
    await expect(
      buildHostInstallCommand(baseArgs({ force: true, ifIdle: true }))(
        fakeCtx(),
      ),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.INVALID_ARGUMENT });

    expect(mocks.stageHostInstallSourceMock).not.toHaveBeenCalled();
    expect(mocks.commitHostInstallSourceMock).not.toHaveBeenCalled();
    expect(mocks.createServiceInstallLifecycleMock).not.toHaveBeenCalled();
    expect(mocks.createBytesOnlyInstallLifecycleMock).not.toHaveBeenCalled();
  });

  it("passes the enableLinger/allowSelfInvocation bootstrap payload when --no-service-register is NOT set", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(
      baseArgs({
        noServiceRegister: false,
        enableLinger: false,
        allowSelfInvocation: true,
      }),
    );
    await command(fakeCtx());

    // No `attemptAdoption` here, deliberately: `host install` mints its own
    // adoption for the children it spawns rather than forwarding one into the
    // service-install lifecycle. Production is right; the field was carried in
    // this assertion from an earlier shape of the call.
    expect(mocks.createServiceInstallLifecycleMock).toHaveBeenCalledWith({
      command: "host install",
      environment: "production",
      bootstrap: { enableLinger: false, allowSelfInvocation: true },
      force: false,
      // A first install has no disruption boundary to report: there is no
      // running host of this environment to stop, and no marker to stamp.
      onWillStopHost: null,
      // `host install` is not an update: it observes neither swap barrier.
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
  });

  it("forwards --force into the service install lifecycle so the pre-swap stop can skip the cooperative claim", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(baseArgs({ force: true }));
    await command(fakeCtx());

    expect(mocks.createServiceInstallLifecycleMock).toHaveBeenCalledWith(
      expect.objectContaining({ force: true }),
    );
  });

  it("plain install (no --if-idle) never probes busy", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(baseArgs({ ifIdle: false }));
    await command(fakeCtx());

    expect(mocks.assertHostNotBusyMock).not.toHaveBeenCalled();
  });

  it("--if-idle probes busy inside the lock, immediately before commit, and proceeds to commit when idle", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.assertHostNotBusyMock.mockResolvedValue(undefined);
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(baseArgs({ ifIdle: true }));
    await command(fakeCtx());

    expect(mocks.callOrder).toEqual([
      "auth-resolve",
      "stage",
      "lock-enter",
      "busy-probe",
      "commit",
      "lock-exit",
      // Post-install credential provisioning runs after the lock is
      // released.
      "auth-resolve",
      "credential-provision",
    ]);
  });

  it("--if-idle busy: discards the staged temp, never calls commitHostInstallSource, and rethrows E_HOST_BUSY", async () => {
    const staged = sampleStaged();
    mocks.stageHostInstallSourceMock.mockResolvedValue(staged);
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.assertHostNotBusyMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "The running host has work in progress",
        details: null,
        exitCode: 1,
      }),
    );

    const command = buildHostInstallCommand(baseArgs({ ifIdle: true }));
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });

    expect(mocks.commitHostInstallSourceMock).not.toHaveBeenCalled();
    // The third argument is the verify callback, whose signature has now
    // settled: the discard runs under the same execution segment as the commit
    // it is scrubbing after, so it re-verifies the capability at the actuator
    // rather than trusting the one captured at segment entry.
    expect(mocks.discardStagedHostInstallSourceMock).toHaveBeenCalledWith(
      "production",
      staged,
      expect.any(Function),
    );
  });

  it("on a cli-lock/commit failure, discards the staged temp and rethrows unchanged", async () => {
    const staged = sampleStaged();
    mocks.stageHostInstallSourceMock.mockResolvedValue(staged);
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
        message: "swap failed",
        details: null,
        exitCode: 1,
      }),
    );

    const command = buildHostInstallCommand(baseArgs({}));
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
    });

    // The third argument is the verify callback, whose signature has now
    // settled: the discard runs under the same execution segment as the commit
    // it is scrubbing after, so it re-verifies the capability at the actuator
    // rather than trusting the one captured at segment entry.
    expect(mocks.discardStagedHostInstallSourceMock).toHaveBeenCalledWith(
      "production",
      staged,
      expect.any(Function),
    );
  });

  it("on success, never discards the staged temp - commitHostInstallSource already owns that cleanup", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(baseArgs({}));
    await command(fakeCtx());

    expect(mocks.discardStagedHostInstallSourceMock).not.toHaveBeenCalled();
  });

  it("carries the attested installGeneration from commitHostInstallSource's result into the command's data payload", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: { ...sampleRecord("2.0.0"), runtimeVersion: "2.0.0" },
      previous: sampleRecord("1.0.0"),
      installGeneration: "id:install-2.0.0:attested",
    });

    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(fakeCtx());

    expect(result.data).toMatchObject({
      installGeneration: "id:install-2.0.0:attested",
      version: "2.0.0",
      runtimeVersion: "2.0.0",
      previousVersion: "1.0.0",
    });
  });

  it("resolves a local-file source (--from) instead of a registry version request", async () => {
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(
      baseArgs({ fromPath: "/tmp/local-host-build", versionRequest: "" }),
    );
    await command(fakeCtx());

    expect(mocks.stageHostInstallSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "local-file", path: "/tmp/local-host-build" },
      }),
    );
  });

  it("signed in: skips the device-auth flow entirely and reports state=signed-in", async () => {
    // `resolveHostAuthMock` already resolves non-null via `beforeEach`'s
    // default - this test just asserts the consequences of that default.
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const ctx = fakeCtx();
    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(ctx);

    expect(mocks.runDeviceAuthFlowMock).not.toHaveBeenCalled();
    expect(ctx.output.humanRequired).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({
      authPreflight: { state: "signed-in", reason: null },
    });
  });

  it("signed out + interactive: runs the device-auth flow before staging and reports state=signed-in-inline", async () => {
    mocks.resolveHostAuthMock.mockResolvedValue(null);
    mocks.runDeviceAuthFlowMock.mockResolvedValue({
      token: "t",
      user: { id: "u1", email: "u@x.dev", name: "U" },
      authnBaseUrl: "https://authn.test",
    });
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    setStdoutIsTTY(true);

    const ctx = fakeCtx();
    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(ctx);

    // The device flow runs, and completes, BEFORE staging ever starts.
    // `resolveHostAuthMock` stays pinned to `null` for the whole test (it is
    // never re-armed after the inline sign-in), so the credential-
    // provisioning re-read also comes back null and skips the mint - only
    // the extra `auth-resolve` shows up, never `credential-provision`.
    expect(mocks.callOrder).toEqual([
      "auth-resolve",
      "device-login",
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
      "auth-resolve",
    ]);
    expect(result.data).toMatchObject({
      authPreflight: { state: "signed-in-inline", reason: null },
    });
    expect(ctx.output.humanRequired).toHaveBeenCalledWith(
      expect.stringContaining("Signed in as u@x.dev"),
    );
  });

  it("signed out + interactive: the inline sign-in's OWN credentials provision the started host", async () => {
    // The end-to-end shape of the whole feature, and the one combination the
    // test above cannot show: the real device flow persists credentials, so
    // the post-install re-read succeeds and provisioning runs on the token
    // the inline sign-in just wrote - not on the pre-flight's (absent) one.
    mocks.resolveHostAuthMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        token: "inline-token",
        authnBaseUrl: "https://authn.test",
        userId: "user-1",
      });
    mocks.runDeviceAuthFlowMock.mockResolvedValue({
      token: "inline-token",
      user: { id: "u1", email: "u@x.dev", name: "U" },
      authnBaseUrl: "https://authn.test",
    });
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    mocks.provisionInstalledHostCredentialMock.mockResolvedValue({
      kind: "active",
      minted: true,
    });
    setStdoutIsTTY(true);

    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(fakeCtx());

    expect(mocks.callOrder).toEqual([
      "auth-resolve",
      "device-login",
      "stage",
      "lock-enter",
      "commit",
      "lock-exit",
      "auth-resolve",
      "credential-provision",
    ]);
    expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({ token: "inline-token" }),
      }),
    );
    expect(result.data).toMatchObject({
      authPreflight: { state: "signed-in-inline", reason: null },
      credentialProvision: { kind: "active", minted: true },
    });
    expect(result.human ?? "").toMatch(/host authorized$/);
  });

  it("signed out + interactive, device flow declined: install still commits, reports sign-in-incomplete", async () => {
    mocks.resolveHostAuthMock.mockResolvedValue(null);
    mocks.runDeviceAuthFlowMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "Sign-in was denied. Re-run `traycer login` to try again.",
        details: null,
        exitCode: 1,
      }),
    );
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    setStdoutIsTTY(true);

    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(fakeCtx());

    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      authPreflight: { state: "unauthenticated", reason: "sign-in-incomplete" },
    });
    expect(result.human).toContain("not signed in - the host is unprovisioned");
  });

  it("signed out + interactive, device flow fails: reports the same sign-in-incomplete reason, with the detail in the warning", async () => {
    mocks.resolveHostAuthMock.mockResolvedValue(null);
    mocks.runDeviceAuthFlowMock.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.AUTH_NETWORK,
        message:
          "Could not reach the authn service to start sign-in; check your network.",
        details: null,
        exitCode: 2,
      }),
    );
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    setStdoutIsTTY(true);

    const ctx = fakeCtx();
    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(ctx);

    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    // A network failure and a denial are NOT distinguished by `reason` - the
    // device flow raises `AUTH_REJECTED` for denial, expiry, invalid request
    // and token rejection alike, so any split there would be false precision.
    // The flow's own message is what carries the difference.
    expect(result.data).toMatchObject({
      authPreflight: { state: "unauthenticated", reason: "sign-in-incomplete" },
    });
    expect(ctx.output.humanRequired).toHaveBeenCalledWith(
      expect.stringContaining(
        "Could not reach the authn service to start sign-in",
      ),
    );
  });

  it("signed out + nonInteractive: never prompts (isTTY alone would allow it), reports noninteractive-cannot-prompt", async () => {
    mocks.resolveHostAuthMock.mockResolvedValue(null);
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    // isTTY true proves the gate is `nonInteractive`, not the TTY check.
    setStdoutIsTTY(true);

    const ctx = fakeCtxWithRuntime({ nonInteractive: true, json: false });
    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(ctx);

    expect(mocks.runDeviceAuthFlowMock).not.toHaveBeenCalled();
    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      authPreflight: {
        state: "unauthenticated",
        reason: "noninteractive-cannot-prompt",
      },
    });
    expect(ctx.output.humanRequired).toHaveBeenCalledWith(
      expect.stringContaining("not signed in"),
    );
  });

  it("signed out + json mode: never prompts, reports noninteractive-cannot-prompt", async () => {
    mocks.resolveHostAuthMock.mockResolvedValue(null);
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    // isTTY true proves the gate is `json`, not the TTY check.
    setStdoutIsTTY(true);

    const ctx = fakeCtxWithRuntime({ nonInteractive: false, json: true });
    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(ctx);

    expect(mocks.runDeviceAuthFlowMock).not.toHaveBeenCalled();
    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      authPreflight: {
        state: "unauthenticated",
        reason: "noninteractive-cannot-prompt",
      },
    });
    expect(ctx.output.humanRequired).toHaveBeenCalledWith(
      expect.stringContaining("not signed in"),
    );
  });

  it("signed out + stdout not a TTY: never prompts, reports noninteractive-cannot-prompt", async () => {
    mocks.resolveHostAuthMock.mockResolvedValue(null);
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    setStdoutIsTTY(false);

    const ctx = fakeCtx();
    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(ctx);

    expect(mocks.runDeviceAuthFlowMock).not.toHaveBeenCalled();
    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      authPreflight: {
        state: "unauthenticated",
        reason: "noninteractive-cannot-prompt",
      },
    });
    expect(ctx.output.humanRequired).toHaveBeenCalledWith(
      expect.stringContaining("not signed in"),
    );
  });

  it("credentials file unreadable at pre-flight: does not fail the install, continues unauthenticated", async () => {
    // `resolveHostAuth` only maps ENOENT to `null`; every other fs error
    // (EACCES on a foreign-owned credentials file, EISDIR, ...) rethrows.
    // `host install` never read credentials before the pre-flight existed, so
    // letting that escape would turn an unreadable file into a command that
    // refuses to install at all.
    const eacces = new Error(
      "EACCES: permission denied, open '/home/other/.traycer/cli/credentials'",
    );
    mocks.resolveHostAuthMock.mockRejectedValue(eacces);
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });
    setStdoutIsTTY(false);

    const ctx = fakeCtx();
    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(ctx);

    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      authPreflight: {
        state: "unauthenticated",
        reason: "noninteractive-cannot-prompt",
      },
    });
    expect(ctx.runtime.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("could not read the stored credentials"),
      expect.objectContaining({ stage: "preflight" }),
    );
  });

  it("credentials file unreadable at the provisioning re-read: install still succeeds, but the loss surfaces as unauthorized", async () => {
    // The nastier half of the same hazard: this read happens AFTER the bytes
    // are swapped and the service started, so a throw here would report an
    // install that genuinely succeeded as a failure. The lost credentials are
    // no longer silently swallowed either - the pre-flight said signed-in, so
    // `maybeProvisionCredential` reports `unauthorized` rather than skipping
    // provisioning outright, and the human line names the remedy.
    mocks.resolveHostAuthMock
      .mockResolvedValueOnce({
        token: "test-token",
        authnBaseUrl: "https://authn.test",
        userId: "user-1",
      })
      .mockRejectedValueOnce(new Error("EIO: i/o error, read"));
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createServiceInstallLifecycleMock.mockReturnValue(
      sampleLifecycleHandle(),
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const ctx = fakeCtx();
    const command = buildHostInstallCommand(baseArgs({}));
    const result = await command(ctx);

    expect(mocks.commitHostInstallSourceMock).toHaveBeenCalledTimes(1);
    expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({
      authPreflight: { state: "signed-in", reason: null },
      credentialProvision: { kind: "unauthorized" },
    });
    expect(result.human ?? "").toContain("your sign-in is no longer valid");
    expect(result.exitCode).toBe(0);
    expect(ctx.runtime.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("could not read the stored credentials"),
      expect.objectContaining({ stage: "provision" }),
    );
  });

  it("--no-service-register: skips the sign-in pre-flight entirely, reports state=not-checked", async () => {
    const bytesOnlyLifecycle = {
      beforeSwap: vi.fn(async () => {}),
      afterSwap: vi.fn(async () => {}),
      swapLockRecovery: null,
    };
    mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
    mocks.createBytesOnlyInstallLifecycleMock.mockReturnValue(
      bytesOnlyLifecycle,
    );
    mocks.commitHostInstallSourceMock.mockResolvedValue({
      record: sampleRecord("2.0.0"),
      previous: null,
      installGeneration: "id:install-2.0.0",
    });

    const command = buildHostInstallCommand(
      baseArgs({ noServiceRegister: true }),
    );
    const result = await command(fakeCtx());

    expect(mocks.resolveHostAuthMock).not.toHaveBeenCalled();
    expect(mocks.runDeviceAuthFlowMock).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({
      authPreflight: { state: "not-checked", reason: "bytes-only" },
    });
  });

  describe("post-install credential provisioning", () => {
    it("signed-in install: provisions once, deadline-bounded, with the re-read auth, after the lock exits", async () => {
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });
      mocks.provisionInstalledHostCredentialMock.mockResolvedValue({
        kind: "active",
        minted: false,
      });

      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(fakeCtx());

      expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledTimes(
        1,
      );
      expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledWith(
        expect.objectContaining({
          environment: "production",
          deadlineMs: 30_000,
          auth: {
            token: "test-token",
            authnBaseUrl: "https://authn.test",
            userId: "user-1",
          },
        }),
      );
      expect(result.data).toMatchObject({
        credentialProvision: { kind: "active", minted: false },
      });
      expect(mocks.callOrder).toEqual([
        "auth-resolve",
        "stage",
        "lock-enter",
        "commit",
        "lock-exit",
        "auth-resolve",
        "credential-provision",
      ]);
    });

    it("{ kind: active, minted: true }: human ends with 'host authorized'", async () => {
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });
      mocks.provisionInstalledHostCredentialMock.mockResolvedValue({
        kind: "active",
        minted: true,
      });

      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(fakeCtx());

      expect(result.human ?? "").toMatch(/host authorized$/);
      expect(result.exitCode).toBe(0);
    });

    it("{ kind: not-adopted }: human says the authorization is not confirmed, exit code stays 0", async () => {
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });
      mocks.provisionInstalledHostCredentialMock.mockResolvedValue({
        kind: "not-adopted",
      });

      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(fakeCtx());

      expect(result.data).toMatchObject({
        credentialProvision: { kind: "not-adopted" },
      });
      expect(result.human).toContain(
        "host authorization not confirmed (the host did not confirm it in time)",
      );
      expect(result.exitCode).toBe(0);
    });

    it("json mode: STILL provisions - automation is the caller that most needs it", async () => {
      // `--json` is the documented automation mode, not a signal that some
      // GUI will connect and mint later. A headless provisioning script is
      // precisely the run with no other minting client coming, so gating on
      // output format denied the credential to the cohort that needed it.
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });
      mocks.provisionInstalledHostCredentialMock.mockResolvedValue({
        kind: "active",
        minted: true,
      });

      const ctx = fakeCtxWithRuntime({ nonInteractive: false, json: true });
      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(ctx);

      expect(mocks.provisionInstalledHostCredentialMock).toHaveBeenCalledTimes(
        1,
      );
      expect(result.data).toMatchObject({
        credentialProvision: { kind: "active", minted: true },
      });
    });

    it("unauthenticated preflight (non-interactive, cannot prompt): never provisions a credential", async () => {
      mocks.resolveHostAuthMock.mockResolvedValue(null);
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });

      const ctx = fakeCtxWithRuntime({ nonInteractive: true, json: false });
      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(ctx);

      expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
      expect(result.data).toMatchObject({ credentialProvision: null });
    });

    it("--no-service-register: never provisions a credential", async () => {
      const bytesOnlyLifecycle = {
        beforeSwap: vi.fn(async () => {}),
        afterSwap: vi.fn(async () => {}),
        swapLockRecovery: null,
      };
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createBytesOnlyInstallLifecycleMock.mockReturnValue(
        bytesOnlyLifecycle,
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });

      const command = buildHostInstallCommand(
        baseArgs({ noServiceRegister: true }),
      );
      const result = await command(fakeCtx());

      expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
      expect(result.data).toMatchObject({ credentialProvision: null });
    });

    it("post-swap error: never provisions a credential (nothing came up to dial)", async () => {
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue({
        state: {
          priorState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "start",
          postSwapError: "failed to start the host process",
          postSwapWarning: null,
        },
        lifecycle: {
          beforeSwap: async () => {},
          afterSwap: async () => {},
          swapLockRecovery: null,
        },
      });
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });

      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(fakeCtx());

      expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
      expect(result.data).toMatchObject({ credentialProvision: null });
    });

    // A post-swap start failure is a failed
    // install to a shell, even though the swap itself committed - the exit
    // code must say so while the JSON payload stays exactly what it was
    // (Desktop's runners trust the terminal `ok` line over a non-zero exit,
    // see `traycer-cli.ts`'s `sawTerminalOk`/`extractTerminalEnvelope`).
    it("a post-swap start failure exits 1, with serviceLifecycle.postSwapError unchanged in the payload", async () => {
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue({
        state: {
          priorState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "start",
          postSwapError: "failed to start the host process",
          postSwapWarning: null,
        },
        lifecycle: {
          beforeSwap: async () => {},
          afterSwap: async () => {},
          swapLockRecovery: null,
        },
      });
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });

      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(fakeCtx());

      expect(result.exitCode).toBe(1);
      expect(result.data).toMatchObject({
        serviceLifecycle: {
          postSwapAction: "start",
          postSwapError: "failed to start the host process",
          serviceWarning: null,
        },
      });
    });

    // The registration was refused (another user's task) or kept disabled (its
    // owner's setting): the bytes are in and the install SUCCEEDED, so the exit
    // is 0 - unlike a post-swap start failure - and the payload and the human
    // line say why nothing started. Nothing started, so there is no host for the
    // credential probe to dial.
    it.each([
      {
        name: "another user's task",
        warning: {
          code: "E_SERVICE_TASK_NOT_OWNED",
          message:
            "The Traycer Host task on this PC is owned by another Windows user.",
          details: { reason: "other-owner" },
        },
      },
      {
        name: "a task kept disabled",
        warning: {
          code: "E_SERVICE_REGISTRATION_DISABLED",
          message:
            "The host is stopped because the Traycer Host task is disabled in Task Scheduler.",
          details: null,
        },
      },
    ])(
      "a registration left as it was ($name): exit 0, serviceWarning in the payload and the human line, no credential probe",
      async ({ warning }) => {
        mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
        mocks.createServiceInstallLifecycleMock.mockReturnValue({
          state: {
            priorState: "not-installed",
            stoppedBeforeSwap: false,
            postSwapAction: "install",
            postSwapError: null,
            postSwapWarning: warning,
          },
          lifecycle: {
            beforeSwap: async () => {},
            afterSwap: async () => {},
            swapLockRecovery: null,
          },
        });
        mocks.commitHostInstallSourceMock.mockResolvedValue({
          record: sampleRecord("2.0.0"),
          previous: null,
          installGeneration: "id:install-2.0.0",
        });

        const result = await buildHostInstallCommand(baseArgs({}))(fakeCtx());

        expect(result.exitCode).toBe(0);
        expect(result.data).toMatchObject({
          serviceLifecycle: { postSwapError: null, serviceWarning: warning },
        });
        expect(result.human ?? "").toContain(warning.message);
        expect(
          mocks.provisionInstalledHostCredentialMock,
        ).not.toHaveBeenCalled();
      },
    );

    // The positive twins - a clean post-swap start, and the bytes-only
    // (`--no-service-register`) path where no service lifecycle ran at all -
    // both exit 0.
    it("no post-swap error exits 0, and a --no-service-register (bytes-only) install exits 0", async () => {
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });

      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(fakeCtx());
      expect(result.exitCode).toBe(0);

      const bytesOnlyLifecycle = {
        beforeSwap: vi.fn(async () => {}),
        afterSwap: vi.fn(async () => {}),
        swapLockRecovery: null,
      };
      mocks.createBytesOnlyInstallLifecycleMock.mockReturnValue(
        bytesOnlyLifecycle,
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });

      const bytesOnlyCommand = buildHostInstallCommand(
        baseArgs({ noServiceRegister: true }),
      );
      const bytesOnlyResult = await bytesOnlyCommand(fakeCtx());
      expect(bytesOnlyResult.exitCode).toBe(0);
    });

    it("resolveHostAuth going null between the preflight and the re-read: surfaces as unauthorized, not skipped", async () => {
      mocks.resolveHostAuthMock.mockResolvedValueOnce({
        token: "test-token",
        authnBaseUrl: "https://authn.test",
        userId: "user-1",
      });
      mocks.resolveHostAuthMock.mockResolvedValueOnce(null);
      mocks.stageHostInstallSourceMock.mockResolvedValue(sampleStaged());
      mocks.createServiceInstallLifecycleMock.mockReturnValue(
        sampleLifecycleHandle(),
      );
      mocks.commitHostInstallSourceMock.mockResolvedValue({
        record: sampleRecord("2.0.0"),
        previous: null,
        installGeneration: "id:install-2.0.0",
      });

      const command = buildHostInstallCommand(baseArgs({}));
      const result = await command(fakeCtx());

      expect(mocks.resolveHostAuthMock).toHaveBeenCalledTimes(2);
      expect(mocks.provisionInstalledHostCredentialMock).not.toHaveBeenCalled();
      expect(result.data).toMatchObject({
        authPreflight: { state: "signed-in", reason: null },
        credentialProvision: { kind: "unauthorized" },
      });
      expect(result.human ?? "").toContain("your sign-in is no longer valid");
      expect(result.exitCode).toBe(0);
    });
  });
});
