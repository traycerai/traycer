import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { PathLike } from "node:fs";
import { tmpdir, uptime } from "node:os";
import { Readable } from "node:stream";
import { dirname, join } from "node:path";
import {
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { powershellSingleQuoted } from "@traycer-clients/shared/platform/powershell-quote";
import { ACTIVITY_PROBE_TIMEOUT_MS } from "@traycer-clients/shared/host-client/host-activity-probe";
import { WINDOWS_START_IDENTITY_TIMEOUT_MS } from "@traycer-clients/shared/host-lock/process-identity";
import { HOST_START_ADOPTION_MAX_AGE_MS } from "@traycer-clients/shared/host-start-adoption/spawn-edge-bounds";
import { WINDOWS_TASKLIST_LIVENESS_TIMEOUT_MS } from "@traycer/protocol/config/process-liveness";
import {
  exerciseWindowsRecoveryReceipt,
  windowsReceiptTestPowerShell,
} from "../../__tests__/support/windows-recovery-receipt";
import { DRAIN_WATCHDOG_MS } from "../../runner/exit";

import { formatWindowsProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { RestartStop } from "../../service";
import type { CommandContext } from "../../runner/runner";
import type { ServiceLabel } from "../../service/label";
import type { ScheduledTaskXmlQuery } from "../../service/platforms/windows";
import { config } from "../../config";
import {
  createFeedSigningKey,
  feedPayload,
  signFeedPayload,
} from "../../registry/__tests__/signed-feed-test-helpers";

const foreignIdentityBudgetMs =
  WINDOWS_TASKLIST_LIVENESS_TIMEOUT_MS + 2 * WINDOWS_START_IDENTITY_TIMEOUT_MS;
const sampleBudgetMs = ACTIVITY_PROBE_TIMEOUT_MS + 2 * foreignIdentityBudgetMs;

// `host restart` is the controlled supervisor restart that owns the
// pending CLI upgrade finalize step. Between `controller.stop()` and
// `controller.start()` the live CLI binary's lock is released, so the
// command attempts the staged-binary swap in that window.
//
// We exercise the split-out helper `restartWithPendingCliUpgradeFinalize`
// with a controller stub so the test doesn't depend on a real OS
// service manager. The CLI manifest is written under a tmp HOME so
// the manifest read/write paths exercise the real on-disk format.

// `store/paths` binds its home root from `os.homedir()` at module load.
// Keep the environment mutation below, but redirect `homedir()` too.
const commandTest = await vi.hoisted(async () => {
  const { createCommandTestScope } = await import("./command-test-scope");
  return createCommandTestScope();
});

const osHome = vi.hoisted(() => commandTest.fixture(() => ({ current: "" })));
const configState = vi.hoisted(() =>
  commandTest.fixture(() => ({
    environment: "dev",
    hostTrustedPubkeys: [] as readonly string[],
  })),
);
const windowsHandoff = vi.hoisted(() =>
  commandTest.fixture(() => ({
    serviceStartCalls: 0,
    hostRunning: false,
    serviceCalls: [] as string[],
    readinessPort: null as number | null,
    currentProcess: true,
    waitingForDemand: false,
    evidenceUnreadable: false,
    gonePids: [] as number[],
    transientSuccessorPidFile: null as string | null,
    recoveryVetoes: 0,
    delayAtRecoveryEdge: false,
    monotonicOffsetMs: 0,
    sampleClockMs: null as number | null,
    lastSampleRemainingMs: null as number | null,
    identityChecks: 0,
    identityCheckMs: 0,
  })),
);
const publicStart = vi.hoisted(() =>
  commandTest.fixture(() => ({
    enabled: false,
    statusResponses: [] as Array<import("../../service").ServiceStatus>,
    credentialProvisionMock: vi.fn(),
  })),
);
const fsMocks = vi.hoisted(() =>
  commandTest.fixture(() => ({
    failHelperPreparation: false,
    failManifestRenameTarget: null as string | null,
    failBinaryRenameTarget: null as string | null,
    binaryPublicationTarget: null as string | null,
    binaryPublicationAttempts: 0,
    advanceBootClockAfterBinaryPublicationMs: null as number | null,
    feedVersion: "1.5.1",
    feedSha256: "0".repeat(64),
  })),
);
vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    ensureCliInstallHomeDir: async (
      ...args: Parameters<typeof actual.ensureCliInstallHomeDir>
    ) => {
      if (fsMocks.failHelperPreparation)
        throw new Error("install-home access denied");
      return actual.ensureCliInstallHomeDir(...args);
    },
  };
});
vi.mock("../../store/cli-binary-version", () => ({
  readCliBinaryVersion: async (binaryPath: string) => {
    if (!existsSync(binaryPath)) return null;
    const contents = readFileSync(binaryPath, "utf8");
    return /^staged-(?:new-)?bytes-(1\.5\.[01])$/.exec(contents)?.[1] ?? null;
  },
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => osHome.current || actual.tmpdir(),
    tmpdir: () => osHome.current || actual.tmpdir(),
    uptime: () =>
      windowsHandoff.sampleClockMs === null
        ? actual.uptime() + windowsHandoff.monotonicOffsetMs / 1000
        : (windowsHandoff.sampleClockMs + 0.25) / 1000,
  };
});
vi.mock("../../config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config")>();
  const sharedConfig = { ...actual.config };
  Object.defineProperties(sharedConfig, {
    environment: {
      enumerable: true,
      get: () => configState.environment,
      set: (value: string) => {
        configState.environment = value;
      },
    },
    hostTrustedPubkeys: {
      enumerable: true,
      get: () => configState.hostTrustedPubkeys,
      set: (value: readonly string[]) => {
        configState.hostTrustedPubkeys = value;
      },
    },
  });
  return { ...actual, config: sharedConfig };
});
vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => {
      if (!publicStart.enabled) return actual.createServiceController();
      const controller: import("../../service").ServiceController = {
        install: async () => undefined,
        uninstall: async () => undefined,
        status: async () => {
          const status = publicStart.statusResponses.shift();
          if (status === undefined)
            throw new Error("The public start status fixture was exhausted");
          return status;
        },
        stop: async () => undefined,
        start: async () => undefined,
        restart: async () => undefined,
        hostStartAdoptionLabel: async (label) => label.id,
        stopForRestart: async () => ({ forcedRecycle: false }),
        relaunchAfterRestart: async () => undefined,
        takeoverDesktopRegistration: async () => {
          throw new Error("Unexpected desktop registration takeover");
        },
        retireCompetingRegistration: async () => {
          throw new Error("Unexpected competing registration retirement");
        },
      };
      return controller;
    },
  };
});
vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    maybeProvisionCredential: (
      ...args: Parameters<typeof actual.maybeProvisionCredential>
    ) =>
      publicStart.enabled
        ? publicStart.credentialProvisionMock(...args)
        : actual.maybeProvisionCredential(...args),
  };
});
vi.mock("../../host/update-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/update-mutation")>();
  return {
    ...actual,
    startHostServiceWithAttempt: async (
      ...args: Parameters<typeof actual.startHostServiceWithAttempt>
    ) => {
      if (windowsHandoff.delayAtRecoveryEdge)
        windowsHandoff.monotonicOffsetMs = 11_000;
      const pidFile = windowsHandoff.transientSuccessorPidFile;
      if (pidFile !== null) {
        windowsHandoff.transientSuccessorPidFile = null;
        mkdirSync(dirname(pidFile), { recursive: true });
        writeFileSync(
          pidFile,
          JSON.stringify({
            pid: process.pid,
            hostId: "transient-successor",
            version: "1.4.0",
            websocketUrl: "ws://127.0.0.1:1/rpc",
            startedAt: "2026-05-01T00:00:00Z",
          }),
        );
      }
      try {
        if (args[3].canRunWindowsRecovery?.() === false) {
          windowsHandoff.recoveryVetoes += 1;
          throw new Error("The fixture recovery edge refused to run");
        }
      } finally {
        if (pidFile !== null) rmSync(pidFile);
      }
      windowsHandoff.serviceStartCalls += 1;
      windowsHandoff.hostRunning = true;
      windowsHandoff.serviceCalls.push("start");
      args[5]?.(99002);
      return { kind: "started" as const };
    },
    stopHostForRestartWithAttempt: async () => {
      expect(windowsHandoff.hostRunning).toBe(true);
      windowsHandoff.hostRunning = false;
      windowsHandoff.serviceCalls.push("stop");
      return { forcedRecycle: false };
    },
  };
});
vi.mock("../../host/live-supervisor-run", () => ({
  readLiveSupervisorRun: async () =>
    windowsHandoff.hostRunning
      ? {
          supervisorPid: 99002,
          admission: "granted",
        }
      : null,
}));
vi.mock("../../store/process-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/process-identity")>()),
  getPublishedProcessIdentityVerdict: async (pid: number) => {
    if (pid === 99003 && windowsHandoff.sampleClockMs !== null) {
      windowsHandoff.identityChecks += 1;
      windowsHandoff.sampleClockMs += windowsHandoff.identityCheckMs;
    }
    return windowsHandoff.gonePids.includes(pid)
      ? "dead"
      : windowsHandoff.currentProcess
        ? "current"
        : "mismatch";
  },
}));
vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/pid-metadata")>();
  const readHostPidMetadata = async (
    ...args: Parameters<typeof actual.readHostPidMetadata>
  ) => {
    if (windowsHandoff.readinessPort === null) {
      return actual.readHostPidMetadata(...args);
    }
    if (
      (windowsHandoff.waitingForDemand || windowsHandoff.gonePids.length > 0) &&
      !windowsHandoff.hostRunning
    )
      return null;
    const started = "2026-01-01T00:00:00.0000000Z";
    return {
      pid: 99003,
      hostId: "restoration-fixture",
      version: "1.4.0",
      websocketUrl: `ws://127.0.0.1:${windowsHandoff.readinessPort}/rpc`,
      startedAt: started,
      processStartIdentity: formatWindowsProcessStartIdentity(started),
      processStartIdentityRead: "present" as const,
      layer0: null,
      layer0Slot: null,
    };
  };
  return {
    ...actual,
    readHostPidMetadata,
    readHostPidMetadataEvidence: async (
      ...args: Parameters<typeof actual.readHostPidMetadataEvidence>
    ) => {
      if (windowsHandoff.readinessPort === null)
        return actual.readHostPidMetadataEvidence(...args);
      if (windowsHandoff.evidenceUnreadable)
        return { kind: "unreadable", cause: "fixture" };
      const metadata = await readHostPidMetadata(...args);
      return metadata === null
        ? { kind: "absent" }
        : { kind: "read", metadata };
    },
  };
});
vi.mock("../../host/service-supervisor-relaunch", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../host/service-supervisor-relaunch")
    >();
  return {
    ...actual,
    waitForSupervisorRelaunch: (
      env: import("../../runner/environment").Environment,
      deps: import("../../host/service-supervisor-relaunch").SupervisorRelaunchWaitDeps,
    ) => {
      const remaining = windowsHandoff.lastSampleRemainingMs;
      if (remaining !== null && deps.waitMs >= HOST_START_ADOPTION_MAX_AGE_MS) {
        const readyUntil = deps.now() + deps.waitMs;
        windowsHandoff.sampleClockMs = readyUntil - remaining;
        return actual.waitForSupervisorRelaunch(env, {
          ...deps,
          waitMs: remaining,
          sleep: async (ms) => {
            windowsHandoff.sampleClockMs = deps.now() + ms;
          },
        });
      }
      return actual.waitForSupervisorRelaunch(env, {
        ...deps,
        waitMs: Math.min(deps.waitMs, 350),
        pollIntervalMs: 10,
      });
    },
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (src: PathLike, dest: PathLike): Promise<void> => {
      const binaryPublication = dest === fsMocks.binaryPublicationTarget;
      if (binaryPublication) fsMocks.binaryPublicationAttempts++;
      if (dest === fsMocks.failBinaryRenameTarget) {
        const error: NodeJS.ErrnoException = new Error(
          "binary is still locked",
        );
        error.code = "EBUSY";
        throw error;
      }
      if (dest === fsMocks.failManifestRenameTarget) {
        fsMocks.failManifestRenameTarget = null;
        throw new Error("manifest rename failed: read-only filesystem");
      }
      await actual.rename(src, dest);
      if (binaryPublication) {
        const overrunAt = fsMocks.advanceBootClockAfterBinaryPublicationMs;
        if (overrunAt !== null) windowsHandoff.sampleClockMs = overrunAt;
      }
    },
  };
});
vi.mock("../../registry/cli-versions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../registry/cli-versions")>();
  return {
    ...actual,
    // The feed and the staged images below describe a Windows x64 install.
    currentCliPlatformKey: () => "win32-x64",
    fetchCliVersions: async () => {
      const asset = {
        available: true,
        unavailableReason: null,
        url: `https://example.test/cli/${fsMocks.feedVersion}/win32-x64`,
        sizeBytes: 1,
        sha256: fsMocks.feedSha256,
        signatureUrl: `https://example.test/cli/${fsMocks.feedVersion}/win32-x64.minisig`,
        signatureAlgorithm: "minisign" as const,
        publicKeyId: "test-key",
      };
      return {
        schemaVersion: 1,
        generatedAt: "2026-05-01T00:00:00Z",
        latest: fsMocks.feedVersion,
        version: fsMocks.feedVersion,
        releaseNotesUrl: "https://example.test/release-notes",
        compatibilityEpoch: null,
        platforms: {
          "win32-x64": asset,
          "linux-x64": asset,
        },
      };
    },
  };
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;

const finalization = commandTest.fixture(() => ({
  signingKey: createFeedSigningKey(),
  previousTrustedKeys: [] as readonly string[],
  previousEnvironment: "",
  readinessServer: null as Server | null,
}));
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

aroundEach(commandTest.run);

beforeEach(async () => {
  osHome.current = mkdtempSync(join(tmpdir(), "traycer-host-restart-test-"));

  process.env.HOME = osHome.current;
  process.env.USERPROFILE = osHome.current;
  // The `store/paths` module captures `homedir()` once at module
  // load - drop the module cache so each test sees its own tmp HOME.
  vi.resetModules();
  fsMocks.failManifestRenameTarget = null;
  fsMocks.failHelperPreparation = false;
  fsMocks.failBinaryRenameTarget = null;
  fsMocks.binaryPublicationTarget = null;
  fsMocks.binaryPublicationAttempts = 0;
  fsMocks.advanceBootClockAfterBinaryPublicationMs = null;
  fsMocks.feedVersion = "1.5.1";
  fsMocks.feedSha256 = "0".repeat(64);
  windowsHandoff.serviceStartCalls = 0;
  windowsHandoff.hostRunning = false;
  windowsHandoff.serviceCalls = [];
  windowsHandoff.readinessPort = null;
  windowsHandoff.currentProcess = true;
  windowsHandoff.waitingForDemand = false;
  windowsHandoff.evidenceUnreadable = false;
  windowsHandoff.gonePids = [];
  windowsHandoff.transientSuccessorPidFile = null;
  windowsHandoff.recoveryVetoes = 0;
  windowsHandoff.delayAtRecoveryEdge = false;
  windowsHandoff.monotonicOffsetMs = 0;
  windowsHandoff.sampleClockMs = null;
  windowsHandoff.lastSampleRemainingMs = null;
  windowsHandoff.identityChecks = 0;
  windowsHandoff.identityCheckMs = 0;
  publicStart.enabled = false;
  publicStart.statusResponses = [];
  publicStart.credentialProvisionMock.mockReset().mockResolvedValue({
    kind: "active",
    minted: false,
  });
  finalization.previousTrustedKeys = config.hostTrustedPubkeys;
  finalization.previousEnvironment = config.environment;
  config.hostTrustedPubkeys = [finalization.signingKey.publicKeyText];
  config.environment = "production";
  // The fixture rewires this module's Windows task readers below. Load it
  // before the test body so a cold transform cannot overlap the next case.
  await import("../host-restart");
  await import("../cli-finalize-upgrade");
  await import("../service-start");
});

afterEach(async () => {
  const server = finalization.readinessServer;
  finalization.readinessServer = null;
  try {
    if (server?.listening === true) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } finally {
    config.hostTrustedPubkeys = finalization.previousTrustedKeys;
    config.environment = finalization.previousEnvironment;
    if (originalPlatform !== undefined) {
      Object.defineProperty(process, "platform", originalPlatform);
    }
    if (ORIGINAL_HOME === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = ORIGINAL_HOME;
    }
    if (ORIGINAL_USERPROFILE === undefined) {
      delete process.env.USERPROFILE;
    } else {
      process.env.USERPROFILE = ORIGINAL_USERPROFILE;
    }
    rmSync(osHome.current, { recursive: true, force: true });
  }
});

interface StubCalls {
  readonly calls: string[];
  readonly events?: string[];
  // What `relaunchAfterRestart` actually received. Recorded because the whole
  // point of splitting restart into halves is that the stop's verdict reaches
  // the relaunch - a stub that discards the argument cannot show that.
  relaunchStop: RestartStop | null;
}

interface StubController {
  install: () => Promise<void>;
  uninstall: () => Promise<void>;
  status: () => Promise<{
    state: "stopped";
    version: null;
    listenUrl: null;
    pid: null;
  }>;
  stop: () => Promise<void>;
  start: () => Promise<void>;
  restart: () => Promise<void>;
  // Parameters mirrored from the real `ServiceController`, not elided to
  // `()`. A zero-arg stub type is the same erasure as the duplicated call
  // tokens: it makes the argument the halves exist to carry invisible to
  // both the compiler and the assertions.
  stopForRestart: (label: ServiceLabel) => Promise<RestartStop>;
  relaunchAfterRestart: (
    label: ServiceLabel,
    stop: RestartStop,
  ) => Promise<void>;
}

function makeStubController(calls: StubCalls): StubController {
  return {
    install: async () => undefined,
    uninstall: async () => undefined,
    status: async () => ({
      state: "stopped" as const,
      version: null,
      listenUrl: null,
      pid: null,
    }),
    stop: async () => {
      calls.calls.push("stop");
    },
    start: async () => {
      calls.calls.push("start");
    },
    restart: async () => {
      calls.calls.push("restart");
    },
    // DISTINCT tokens, deliberately.
    //
    // These used to push "stop"/"start" - the same tokens as the plain
    // primitives - so every `toEqual(["stop", "start"])` below passed
    // identically whether `host restart` used the cooperative halves this
    // changeset introduces or fell back to the old `stop()` + `start()` path.
    // The suite could not observe the distinction it exists to protect.
    stopForRestart: async () => {
      calls.calls.push("stopForRestart");
      calls.events?.push("stop");
      return { forcedRecycle: false };
    },
    relaunchAfterRestart: async (_label, stop) => {
      calls.calls.push("relaunchAfterRestart");
      calls.events?.push("relaunch");
      calls.relaunchStop = stop;
    },
  };
}

function writeManifest(opts: {
  readonly liveBinaryPath: string;
  readonly stagedBinaryPath: string;
  readonly version: string;
  readonly windowsEvidence?: "signed-feed-v1";
}): string {
  const cliDir = join(osHome.current, ".traycer", "cli");
  mkdirSync(cliDir, { recursive: true, mode: 0o700 });
  const manifestPath = join(cliDir, "manifest.json");
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        version: "1.4.0",
        installedAt: "2026-04-01T00:00:00Z",
        binaryPath: opts.liveBinaryPath,
        source: "manual",
        pendingUpgrade: {
          version: opts.version,
          stagedBinaryPath: opts.stagedBinaryPath,
          stagedAt: "2026-05-10T00:00:00Z",
          reason: "binary-locked",
          ...(opts.windowsEvidence === undefined
            ? {}
            : { windowsEvidence: opts.windowsEvidence }),
        },
      },
      null,
      2,
    ),
    { encoding: "utf8", mode: 0o600 },
  );
  return manifestPath;
}

function peImage(payload: Buffer): Buffer {
  const header = Buffer.alloc(68);
  header.write("MZ", 0, "ascii");
  header.writeUInt32LE(64, 0x3c);
  header.write("PE\0\0", 64, "binary");
  return Buffer.concat([header, payload]);
}

async function capturePackagedRunnerFixture(): Promise<string> {
  const { captureWindowsCliFixture } =
    await import("../../__tests__/support/windows-cli-entry-image");
  const runnerPath = join(osHome.current, "runner.exe");
  writeFileSync(runnerPath, peImage(Buffer.from("packaged runner image")));
  captureWindowsCliFixture(runnerPath);
  return runnerPath;
}

async function signedCliEvidence(
  version: string,
  sha256: string,
): Promise<string> {
  const platformAsset = {
    available: true,
    unavailableReason: null,
    url: `https://example.test/cli/${version}/win32-x64`,
    sizeBytes: 1,
    sha256,
    signatureUrl: `https://example.test/cli/${version}/win32-x64.minisig`,
    signatureAlgorithm: "minisign",
    publicKeyId: finalization.signingKey.keyId,
  };
  return signFeedPayload(
    JSON.stringify(
      feedPayload({
        feed: "cli",
        target: "production",
        latest: version,
        versions: [
          {
            version,
            releaseNotesUrl: `https://example.test/releases/${version}`,
            platforms: {
              "win32-x64": platformAsset,
              "linux-x64": platformAsset,
            },
          },
        ],
      }),
    ),
    finalization.signingKey,
  );
}

async function withBootTaskDefinition<T>(
  label: ServiceLabel,
  action: (queryCalls: string[]) => Promise<T>,
  modes: readonly ("logon" | "boot" | "disabled" | "unavailable")[],
  events: string[] | null,
): Promise<T> {
  const windows = await import("../../service/platforms/windows");
  const queryCalls: string[] = [];
  const queries: readonly ScheduledTaskXmlQuery[] = modes.map((mode) =>
    mode === "unavailable"
      ? { kind: "failed", reason: "Task Scheduler is unavailable" }
      : {
          kind: "xml",
          xml: windows.buildScheduledTaskXml(
            {
              label,
              cli: { command: "C:\\Traycer\\traycer.exe", args: [] },
              windowsBootRunLevel: mode === "boot" ? "HighestAvailable" : null,
            },
            "S-1-5-21-1234-5678-9012-1001",
            mode !== "disabled",
          ),
        },
  );
  windows.setWindowsTaskUserSidReaderForTests(
    () => "S-1-5-21-1234-5678-9012-1001",
  );
  windows.setWindowsTaskHiddenProbeForTests(async () => false);
  windows.setWindowsDefinitionDepsForTests({
    queryTaskXml: async (taskName) => {
      const mode = modes[Math.min(queryCalls.length, modes.length - 1)];
      queryCalls.push(taskName);
      if (mode !== undefined) events?.push(`query:${mode}`);
      return (
        queries[Math.min(queryCalls.length - 1, queries.length - 1)] ?? {
          kind: "failed",
          reason: "test fixture has no task definition",
        }
      );
    },
    predictCli: async () => {
      throw new Error("predictCli should not be called");
    },
    resolveCli: async () => {
      throw new Error("resolveCli should not be called");
    },
  });
  try {
    return await action(queryCalls);
  } finally {
    windows.setWindowsDefinitionDepsForTests(null);
    windows.setWindowsTaskHiddenProbeForTests(null);
    windows.setWindowsTaskUserSidReaderForTests(null);
  }
}

interface RestartArgsBaseline {
  readonly environment: "production" | "dev";
  readonly force: boolean;
  readonly controller: StubController;
  readonly label: { readonly id: string };
  readonly parentPid: number;
  readonly platform: NodeJS.Platform;
  readonly spawnImpl: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => {
    readonly pid: number | undefined;
    unref: () => void;
    kill: () => void;
    readonly exited: Promise<{
      readonly exitCode: number | null;
      readonly errorMessage: string | null;
    }>;
  };
  readonly writeImpl: (path: string, body: string) => void;
  readonly armWait: {
    readonly now: () => number;
    readonly sleep: (ms: number) => Promise<void>;
    readonly waitMs: number;
    readonly pollIntervalMs: number;
  };
}

// A clock the helper's arm wait runs on without waiting.
function fakeArmWait(): RestartArgsBaseline["armWait"] {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    waitMs: 10_000,
    pollIntervalMs: 100,
  };
}

// Most existing tests don't care about helper scheduling - they
// exercise the POSIX path where finalize either succeeds or surfaces
// a manifest-state outcome and the helper isn't invoked. The default
// platform is "linux" so the Windows helper branch stays inert; the
// spawn/write stubs throw if accidentally invoked so a regression
// would be caught.
function defaultArgs(controller: StubController): RestartArgsBaseline {
  return {
    environment: "production",
    force: false,
    controller,
    label: {
      id: "ai.traycer.host.production",
      displayName: "Traycer Host",
      environment: "production",
    } as never,
    parentPid: 4242,
    platform: "linux",
    spawnImpl: (() => {
      throw new Error(
        "spawnImpl should not be invoked on POSIX still-locked path",
      );
    }) as RestartArgsBaseline["spawnImpl"],
    writeImpl: (() => {
      throw new Error(
        "writeImpl should not be invoked on POSIX still-locked path",
      );
    }) as RestartArgsBaseline["writeImpl"],
    armWait: fakeArmWait(),
  };
}

function testActuators(
  args: RestartArgsBaseline,
  events: string[] | undefined,
) {
  return {
    stop: async () => {
      const stopped = await args.controller.stopForRestart(
        args.label as ServiceLabel,
      );
      if (args.platform !== "win32") return stopped;
      return {
        ...stopped,
        stopIntent: {
          requestedAt: new Date().toISOString(),
          requestedByPid: args.parentPid,
        },
      };
    },
    relaunch: (stopped: RestartStop) =>
      args.controller.relaunchAfterRestart(args.label as ServiceLabel, stopped),
    connectWindowsRestart: async () => ({
      begin: async () => {
        events?.push("owner-armed");
      },
      stopped: async () => {
        events?.push("stop-reported");
        return "taking" as const;
      },
      close: () => undefined,
    }),
  };
}

function writtenReceiptPath(): string {
  const dir = join(osHome.current, ".traycer", "cli");
  const receipt = readdirSync(dir).find((name) =>
    /^post-finalize\.[a-f0-9-]{36}\.json$/u.test(name),
  );
  if (receipt === undefined) throw new Error("finalize receipt missing");
  return join(dir, receipt);
}

describe("restartWithPendingCliUpgradeFinalize", () => {
  it("refuses an unsupported boot-task downgrade before stopping the host", async () => {
    const binDir = join(osHome.current, "bin");
    mkdirSync(binDir, { recursive: true });
    const liveBinaryPath = join(binDir, "traycer.exe");
    const stagedBinaryPath = join(binDir, "traycer-1.5.1.exe");
    const liveBytes = Buffer.from([0x4d, 0x5a, 1, 2, 3]);
    const stagedBytes = Buffer.from([0x4d, 0x5a, 4, 5, 6]);
    writeFileSync(liveBinaryPath, liveBytes);
    writeFileSync(stagedBinaryPath, stagedBytes);
    fsMocks.feedVersion = "1.5.1";
    fsMocks.feedSha256 = createHash("sha256").update(stagedBytes).digest("hex");
    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.1",
    });
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.version = "1.5.2-rc.1";
    manifest.pendingUpgrade.allowDowngrade = true;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const calls: StubCalls = { calls: [], relaunchStop: null };
    const controller = makeStubController(calls);
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");
    const { serviceLabelFor } = await import("../../service/label");
    const label = serviceLabelFor("production");
    const args = {
      ...defaultArgs(controller),
      label,
      platform: "win32" as const,
    };

    await withBootTaskDefinition(
      label,
      async (queryCalls) => {
        const { CLI_ERROR_CODES } = await import("../../runner/errors");
        await expect(
          restartWithPendingCliUpgradeFinalize(
            args as never,
            testActuators(args, undefined),
          ),
        ).rejects.toMatchObject({
          code: CLI_ERROR_CODES.CLI_UPGRADE_BOOT_TASK_UNSUPPORTED,
          message: expect.stringContaining("--start-at-boot"),
          exitCode: 1,
        });

        expect(queryCalls).toHaveLength(1);
        expect(calls.calls).toEqual([]);
        expect(readFileSync(liveBinaryPath)).toEqual(liveBytes);
        expect(readFileSync(stagedBinaryPath)).toEqual(stagedBytes);
        expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toMatchObject({
          version: "1.5.2-rc.1",
          pendingUpgrade: {
            version: "1.5.1",
            allowDowngrade: true,
            stagedBinaryPath,
          },
        });
      },
      ["boot"],
      null,
    );
  });

  it("retries unavailable Task Scheduler twice before stop for a newer signed staged release and digest-bound installed image", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    const binDir = join(osHome.current, "scheduler-unavailable-bin");
    mkdirSync(binDir, { recursive: true });
    const liveBinaryPath = join(binDir, "traycer.exe");
    const stagedBinaryPath = join(binDir, "traycer-1.5.1.exe");
    const installedBytes = peImage(
      Buffer.from(
        "traycer:windows-unattended-service:1:ed362e23-7428-47cf-b857-ff24ea69d5d2\n",
      ),
    );
    const stagedBytes = peImage(Buffer.from("signed 1.5.1 image"));
    writeFileSync(liveBinaryPath, installedBytes);
    writeFileSync(stagedBinaryPath, stagedBytes);
    const installedSha256 = createHash("sha256")
      .update(installedBytes)
      .digest("hex");
    const stagedSha256 = createHash("sha256").update(stagedBytes).digest("hex");
    fsMocks.feedVersion = "1.5.1";
    fsMocks.feedSha256 = stagedSha256;
    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.1",
    });
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.version = "1.5.0";
    manifest.pendingUpgrade.windowsEvidence = "signed-feed-v1";
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    writeFileSync(
      `${liveBinaryPath}.release-evidence.json`,
      await signedCliEvidence("1.5.0", installedSha256),
    );
    writeFileSync(
      `${stagedBinaryPath}.release-evidence.json`,
      await signedCliEvidence("1.5.1", stagedSha256),
    );

    const calls: StubCalls = { calls: [], relaunchStop: null };
    const controller = makeStubController(calls);
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");
    const { serviceLabelFor } = await import("../../service/label");
    const label = serviceLabelFor("production");
    const args = {
      ...defaultArgs(controller),
      label,
      platform: "win32" as const,
    };

    await withBootTaskDefinition(
      label,
      async (queryCalls) => {
        await expect(
          restartWithPendingCliUpgradeFinalize(
            args as never,
            testActuators(args, undefined),
          ),
        ).rejects.toMatchObject({
          code: "E_CLI_UPGRADE_BOOT_TASK_UNSUPPORTED",
          message: expect.stringContaining("Task Scheduler is available"),
        });
        expect(queryCalls).toHaveLength(2);
        expect(calls.calls).toEqual([]);
        expect(readFileSync(liveBinaryPath)).toEqual(installedBytes);
        expect(readFileSync(stagedBinaryPath)).toEqual(stagedBytes);
        expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toMatchObject({
          version: "1.5.0",
          pendingUpgrade: {
            version: "1.5.1",
            windowsEvidence: "signed-feed-v1",
          },
        });
      },
      ["unavailable", "unavailable"],
      null,
    );
  });

  it("binds the verified staged digest and confirms the recovery owner before stop", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    await capturePackagedRunnerFixture();
    const binDir = join(osHome.current, "guarded-bin");
    mkdirSync(binDir, { recursive: true });
    const liveBinaryPath = join(binDir, "traycer.exe");
    const stagedBinaryPath = join(binDir, "traycer-1.5.1.exe");
    const liveBytes = peImage(Buffer.from("installed image"));
    const stagedBytes = peImage(
      Buffer.concat([
        Buffer.from("release image"),
        Buffer.from(
          "traycer:windows-unattended-service:1:ed362e23-7428-47cf-b857-ff24ea69d5d2\n",
        ),
      ]),
    );
    writeFileSync(liveBinaryPath, liveBytes);
    writeFileSync(stagedBinaryPath, stagedBytes);
    const stagedSha256 = createHash("sha256").update(stagedBytes).digest("hex");
    fsMocks.feedVersion = "1.5.2";
    fsMocks.feedSha256 = stagedSha256;
    fsMocks.failBinaryRenameTarget = liveBinaryPath;
    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.1",
    });

    const events: string[] = [];
    const calls: StubCalls = { calls: [], relaunchStop: null, events };
    const controller = makeStubController(calls);
    writeFileSync(
      `${stagedBinaryPath}.release-evidence.json`,
      await signedCliEvidence("1.5.1", stagedSha256),
    );
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");
    const { serviceLabelFor } = await import("../../service/label");
    const label = serviceLabelFor("production");
    const argsBase = defaultArgs(controller);
    let helperScriptPath: string | null = null;
    const args = {
      ...argsBase,
      label,
      platform: "win32" as const,
      spawnImpl: (
        command: string,
        _argv: readonly string[],
        _options: unknown,
      ) => {
        expect(command).toMatch(
          /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/iu,
        );
        const scriptPath = helperScriptPath;
        if (scriptPath === null)
          throw new Error("helper script was not written");
        writeFileSync(scriptPath.replace(/\.ps1$/, ".armed"), "99001");
        return {
          pid: 99001,
          unref: () => undefined,
          kill: () => undefined,
          exited: Promise.resolve({ exitCode: 0, errorMessage: null }),
        };
      },
      writeImpl: async (path: string, body: string) => {
        if (path.endsWith(".ps1")) helperScriptPath = path;
        writeFileSync(path, body);
      },
      armWait: fakeArmWait(),
    } as RestartArgsBaseline;

    await withBootTaskDefinition(
      label,
      async (queryCalls) => {
        const result = await restartWithPendingCliUpgradeFinalize(
          args as never,
          testActuators(args, events),
        );

        expect(queryCalls).toHaveLength(1);
        expect(result.finalize).toMatchObject({
          status: "still-locked",
          stagedBinaryPath,
          livePath: liveBinaryPath,
          handoff: {
            stagedBinaryPath,
            sha256: stagedSha256,
            windowsEvidence: undefined,
          },
        });
        expect(result.helper).toMatchObject({
          status: "armed",
          helperPid: 99001,
        });
        expect(result.helperArmed).toBe(true);
        expect(events).toEqual([
          "query:logon",
          "owner-armed",
          "stop",
          "stop-reported",
        ]);
        expect(calls.calls).toEqual(["stopForRestart"]);
        expect(readFileSync(liveBinaryPath)).toEqual(liveBytes);
        expect(readFileSync(stagedBinaryPath)).toEqual(stagedBytes);
        expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toMatchObject({
          pendingUpgrade: { version: "1.5.1", stagedBinaryPath },
        });
        if (helperScriptPath === null)
          throw new Error("helper script was not written");
        expect(readFileSync(helperScriptPath, "utf8")).toContain(stagedSha256);
      },
      ["logon", "boot"],
      events,
    );
  });

  async function useReadinessServer(server: Server): Promise<void> {
    finalization.readinessServer = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("The readiness server did not bind loopback");
    windowsHandoff.readinessPort = address.port;
  }

  function finalizeContext(): CommandContext {
    return {
      runtime: {
        json: true,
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

  it.each([
    {
      label: "supervisor still alive while a different child serves",
      gone: [99001],
      live: true,
      answers: [],
      result: { status: "incumbent-not-proven-gone" },
      starts: 0,
    },
    {
      label: "fresh runtime identity evidence unreadable",
      gone: [99001, 99004],
      live: false,
      answers: [],
      result: { status: "incumbent-not-proven-gone" },
      starts: 0,
    },
    {
      label: "successor already answering",
      gone: [99001, 99004],
      live: true,
      answers: [200],
      result: {
        status: "endpoint-ready",
        metadataRuntimeVersion: "1.4.0",
        pidRecordCurrentBeforeAndAfter: true,
      },
      starts: 0,
    },
    {
      label: "transient successor exits without ever answering ready",
      gone: [99001, 99004],
      live: true,
      answers: [503, 200],
      result: {
        status: "endpoint-ready",
        metadataRuntimeVersion: "1.4.0",
        pidRecordCurrentBeforeAndAfter: true,
      },
      starts: 1,
    },
    {
      label: "503 then ready after one guarded start",
      gone: [99001, 99004],
      live: false,
      answers: [503, 200],
      result: {
        status: "endpoint-ready",
        metadataRuntimeVersion: "1.4.0",
        pidRecordCurrentBeforeAndAfter: true,
      },
      starts: 1,
    },
    {
      label: "admission expires after observation and before the actuator",
      gone: [99001, 99004],
      live: false,
      answers: [],
      result: { status: "not-ready" },
      starts: 0,
    },
    {
      label: "503 at deadline",
      gone: [99001, 99004],
      live: false,
      answers: [503],
      result: { status: "not-ready" },
      starts: 1,
    },
    {
      label: "the responding process is replaced mid-probe",
      gone: [99001, 99004],
      live: false,
      answers: [200],
      result: { status: "not-ready" },
      starts: 1,
    },
  ])(
    "reports the Windows recovery observation for $label",
    async ({ label, gone, live, answers, result, starts }) => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const { buildCliFinalizeUpgradeCommand } =
        await import("../cli-finalize-upgrade");
      windowsHandoff.gonePids = gone;
      windowsHandoff.hostRunning = live;
      windowsHandoff.waitingForDemand = true;
      windowsHandoff.delayAtRecoveryEdge =
        label === "admission expires after observation and before the actuator";
      windowsHandoff.evidenceUnreadable =
        label === "fresh runtime identity evidence unreadable";
      const statuses: number[] = [];
      await useReadinessServer(
        createServer((request, response) => {
          expect(request.url).toBe("/activity");
          const status =
            answers[Math.min(statuses.length, answers.length - 1)] ?? 503;
          statuses.push(status);
          if (
            label ===
              "transient successor exits without ever answering ready" &&
            status === 503
          )
            windowsHandoff.hostRunning = false;
          if (label === "the responding process is replaced mid-probe")
            windowsHandoff.currentProcess = false;
          response.writeHead(status, { "content-type": "application/json" });
          response.end('{"busy":false}');
        }),
      );
      const identity = formatWindowsProcessStartIdentity(
        "2026-01-01T00:00:00.0000000Z",
      );
      const frame = Buffer.from(
        JSON.stringify({
          supervisor: { pid: 99004, identity },
          runtime: { pid: 99001, identity },
        }),
      ).toString("base64url");
      const { writeStopIntent } = await import("../../host/stop-intent");
      const intent = await writeStopIntent("production", "restart");
      if (intent === null) throw new Error("Missing restart intent");
      const now = Math.floor(uptime() * 1000);
      const originalStdin = Object.getOwnPropertyDescriptor(process, "stdin");
      if (originalStdin === undefined)
        throw new Error("The stdin property is missing");
      Object.defineProperty(process, "stdin", {
        value: Readable.from([
          `restart start-only ${now + 10_000} ${now} ${frame} ${intent.requestedAt} ${intent.requestedByPid}\n`,
        ]),
      });
      try {
        const outcome = await buildCliFinalizeUpgradeCommand({
          expectedStagedPath: join(osHome.current, "pending.exe"),
          windowsWorkerReceiptId: "c3349888-373c-47cd-ab5a-0b415dc54dbd",
        })(finalizeContext());
        expect(outcome.data).toEqual({
          swapStatus: "deferred",
          pendingStagedAtBase64: null,
          serviceObservation: result,
        });
        expect(windowsHandoff.serviceStartCalls).toBe(starts);
        expect([...new Set(statuses)]).toEqual(answers);
      } finally {
        Object.defineProperty(process, "stdin", originalStdin);
      }
    },
  );

  it("finishes an admitted swap that overruns its budget, returns not-ready, then permits public start", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
    if (platform === undefined || stdin === undefined)
      throw new Error("The process platform or stdin descriptor is missing");
    try {
      Object.defineProperty(process, "platform", {
        ...platform,
        value: "win32",
      });
      publicStart.enabled = true;
      publicStart.statusResponses = [
        { state: "stopped", version: null, listenUrl: null, pid: null },
        { state: "stopped", version: null, listenUrl: null, pid: null },
      ];

      const { buildCliFinalizeUpgradeCommand } =
        await import("../cli-finalize-upgrade");
      const { readCliManifest } = await import("../../manifest/cli-manifest");
      const { writeStopIntent } = await import("../../host/stop-intent");
      const { serviceLabelFor } = await import("../../service/label");
      const intent = await writeStopIntent("production", "restart");
      if (intent === null) throw new Error("Missing restart intent");
      const frame = Buffer.from(
        JSON.stringify({ supervisor: null, runtime: null }),
      ).toString("base64url");
      const now = Math.floor(uptime() * 1000);
      const admissionDeadline = now + 90_000;

      const liveBinaryPath = join(osHome.current, "live.exe");
      const stagedBinaryPath = join(osHome.current, "pending.exe");
      const liveBytes = peImage(Buffer.from("installed CLI"));
      const stagedBytes = peImage(
        Buffer.concat([
          Buffer.from("staged CLI"),
          Buffer.from(
            "traycer:windows-unattended-service:1:ed362e23-7428-47cf-b857-ff24ea69d5d2\n",
          ),
        ]),
      );
      writeFileSync(liveBinaryPath, liveBytes);
      writeFileSync(stagedBinaryPath, stagedBytes);
      const stagedSha256 = createHash("sha256")
        .update(stagedBytes)
        .digest("hex");
      writeManifest({
        liveBinaryPath,
        stagedBinaryPath,
        version: "1.5.1",
        windowsEvidence: "signed-feed-v1",
      });
      writeFileSync(
        `${stagedBinaryPath}.release-evidence.json`,
        await signedCliEvidence("1.5.1", stagedSha256),
      );
      fsMocks.binaryPublicationTarget = liveBinaryPath;
      fsMocks.advanceBootClockAfterBinaryPublicationMs = admissionDeadline + 1;
      Object.defineProperty(process, "stdin", {
        value: Readable.from([
          `restart swap ${admissionDeadline} ${now} ${frame} ${intent.requestedAt} ${intent.requestedByPid}\n`,
        ]),
      });

      const context = finalizeContext();
      const workerResult = await withBootTaskDefinition(
        serviceLabelFor("production"),
        () =>
          buildCliFinalizeUpgradeCommand({
            legacyDetached: false,
            expectedStagedPath: stagedBinaryPath,
            expectedStagedSha256: stagedSha256,
            windowsWorkerReceiptId: "c3349888-373c-47cd-ab5a-0b415dc54dbd",
          })(context),
        ["boot"],
        null,
      );

      expect(workerResult.data).toEqual({
        swapStatus: "swapped",
        pendingStagedAtBase64: Buffer.from("2026-05-10T00:00:00Z").toString(
          "base64",
        ),
        serviceObservation: { status: "not-ready" },
      });
      expect(windowsHandoff.serviceStartCalls).toBe(0);
      expect(windowsHandoff.serviceCalls).toEqual([]);
      expect(windowsHandoff.sampleClockMs).toBe(admissionDeadline + 1);
      expect(fsMocks.binaryPublicationAttempts).toBe(1);
      expect(readFileSync(liveBinaryPath)).toEqual(stagedBytes);
      expect(existsSync(stagedBinaryPath)).toBe(false);
      expect(await readCliManifest("production")).toMatchObject({
        version: "1.5.1",
        binaryPath: liveBinaryPath,
        pendingUpgrade: null,
      });
      expect(publicStart.credentialProvisionMock).not.toHaveBeenCalled();

      const { buildServiceStartCommand } = await import("../service-start");
      const publicResult = await buildServiceStartCommand({
        lifecycleOrigin: "terminal",
      })(context);

      expect(publicResult.exitCode).toBe(0);
      expect(windowsHandoff.serviceStartCalls).toBe(1);
      expect(windowsHandoff.serviceCalls).toEqual(["start"]);
      expect(publicStart.credentialProvisionMock).toHaveBeenCalledOnce();
      expect(publicStart.credentialProvisionMock).toHaveBeenCalledWith(
        context,
        "start",
        null,
      );
    } finally {
      Object.defineProperty(process, "stdin", stdin);
      Object.defineProperty(process, "platform", platform);
    }
  });

  it.each([
    {
      time: "210 seconds into readiness",
      remainingMs: HOST_START_ADOPTION_MAX_AGE_MS - 210_000,
      identityCheckMs: 1,
    },
    {
      time: "one millisecond before the cutoff",
      remainingMs: 1,
      identityCheckMs: foreignIdentityBudgetMs,
    },
  ])(
    "records a ready sample started $time",
    async ({ remainingMs, identityCheckMs }) => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const { buildCliFinalizeUpgradeCommand } =
        await import("../cli-finalize-upgrade");
      const { writeStopIntent } = await import("../../host/stop-intent");
      const intent = await writeStopIntent("production", "restart");
      if (intent === null) throw new Error("Missing restart intent");
      windowsHandoff.waitingForDemand = true;
      windowsHandoff.lastSampleRemainingMs = remainingMs;
      windowsHandoff.identityCheckMs = identityCheckMs;
      let requests = 0;
      const answer = (): void => {
        const clock = windowsHandoff.sampleClockMs;
        if (clock === null) throw new Error("Missing readiness clock");
        windowsHandoff.sampleClockMs = clock + 1;
        requests += 1;
      };
      await useReadinessServer(
        createServer((_request, response) => {
          answer();
          response.writeHead(200, { "content-type": "application/json" });
          response.end('{"busy":false}');
        }),
      );
      const frame = Buffer.from(
        JSON.stringify({ supervisor: null, runtime: null }),
      ).toString("base64url");
      const now = Math.floor(uptime() * 1000);
      const admitUntil = now + 10_000;
      windowsHandoff.sampleClockMs = now;
      const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
      if (stdin === undefined) throw new Error("The stdin property is missing");
      Object.defineProperty(process, "stdin", {
        value: Readable.from([
          `restart start-only ${admitUntil} ${now} ${frame} ${intent.requestedAt} ${intent.requestedByPid}\n`,
        ]),
      });
      // Return a 200 within the one millisecond left for HTTP without
      // depending on the real scheduler to serve a loopback request that fast.
      const fetchSpy =
        remainingMs === 1
          ? vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
              expect(String(url)).toBe(
                `http://127.0.0.1:${windowsHandoff.readinessPort}/activity`,
              );
              answer();
              return new Response('{"busy":false}', { status: 200 });
            })
          : null;
      try {
        const outcome = await buildCliFinalizeUpgradeCommand({
          expectedStagedPath: join(osHome.current, "pending.exe"),
          windowsWorkerReceiptId: "c3349888-373c-47cd-ab5a-0b415dc54dbd",
        })(finalizeContext());
        const observation = {
          status: "endpoint-ready",
          metadataRuntimeVersion: "1.4.0",
          pidRecordCurrentBeforeAndAfter: true,
        };
        expect(outcome.data).toEqual({
          swapStatus: "deferred",
          pendingStagedAtBase64: null,
          serviceObservation: observation,
        });
        expect(windowsHandoff.serviceStartCalls).toBe(1);
        expect(windowsHandoff.identityChecks).toBe(2);
        expect(requests).toBe(1);
        const readyUntil = admitUntil + HOST_START_ADOPTION_MAX_AGE_MS;
        const sampleFinishedMs =
          readyUntil - remainingMs + 2 * identityCheckMs + 1;
        expect(windowsHandoff.sampleClockMs).toBe(sampleFinishedMs);
        if (windowsReceiptTestPowerShell !== undefined) {
          const elapsedAfterReadinessMs = Math.max(
            0,
            sampleFinishedMs - readyUntil,
          );
          const line = JSON.stringify({
            type: "result",
            status: "ok",
            data: outcome.data,
          });
          const receipt = await exerciseWindowsRecoveryReceipt({
            home: osHome.current,
            powerShell: windowsReceiptTestPowerShell,
            waitForExitMargin: true,
            expectedExitMarginMs: sampleBudgetMs + DRAIN_WATCHDOG_MS,
            elapsedAfterReadinessMs,
            workerCode: `setTimeout(() => console.log(${JSON.stringify(line)}),
              Math.max(0, Number(process.env.PROOF_START_UNTIL) - Date.now() + ${elapsedAfterReadinessMs} + 50));`,
          });
          expect(receipt).toMatchObject({
            status: "start-only",
            serviceObservation: observation,
          });
        }
      } finally {
        fetchSpy?.mockRestore();
        Object.defineProperty(process, "stdin", stdin);
      }
    },
    20_000,
  );

  it.each(["swapped", "swap-failed"] as const)(
    "retries a vetoed Start without repeating the %s swap",
    async (swapStatus) => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const { buildCliFinalizeUpgradeCommand } =
        await import("../cli-finalize-upgrade");
      const { hostPidMetadataPath } = await import("../../store/paths");
      const { serviceLabelFor } = await import("../../service/label");
      const { writeStopIntent } = await import("../../host/stop-intent");
      const intent = await writeStopIntent("production", "restart");
      if (intent === null) throw new Error("Missing restart intent");
      const liveBinaryPath = join(osHome.current, "live.exe");
      const stagedBinaryPath = join(osHome.current, "pending.exe");
      const liveBytes = peImage(Buffer.from("installed CLI"));
      const stagedBytes = peImage(Buffer.from("staged CLI"));
      writeFileSync(liveBinaryPath, liveBytes);
      writeFileSync(stagedBinaryPath, stagedBytes);
      const digest = createHash("sha256").update(stagedBytes).digest("hex");
      writeManifest({ liveBinaryPath, stagedBinaryPath, version: "1.5.1" });
      writeFileSync(
        `${stagedBinaryPath}.release-evidence.json`,
        await signedCliEvidence("1.5.1", digest),
      );
      fsMocks.binaryPublicationTarget = liveBinaryPath;
      if (swapStatus === "swap-failed")
        fsMocks.failBinaryRenameTarget = liveBinaryPath;
      windowsHandoff.waitingForDemand = true;
      windowsHandoff.transientSuccessorPidFile =
        hostPidMetadataPath("production");
      await useReadinessServer(
        createServer((_request, response) => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end('{"busy":false}');
        }),
      );
      const frame = Buffer.from(
        JSON.stringify({ supervisor: null, runtime: null }),
      ).toString("base64url");
      const now = Math.floor(uptime() * 1000);
      const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
      if (stdin === undefined) throw new Error("The stdin property is missing");
      Object.defineProperty(process, "stdin", {
        value: Readable.from([
          `restart swap ${now + 90_000} ${now} ${frame} ${intent.requestedAt} ${intent.requestedByPid}\n`,
        ]),
      });
      try {
        const context = finalizeContext();
        const outcome = await withBootTaskDefinition(
          serviceLabelFor("production"),
          () =>
            buildCliFinalizeUpgradeCommand({
              legacyDetached: true,
              expectedStagedPath: stagedBinaryPath,
              expectedStagedSha256: digest,
              windowsWorkerReceiptId: "c3349888-373c-47cd-ab5a-0b415dc54dbd",
            })(context),
          ["logon"],
          null,
        );
        expect(windowsHandoff.recoveryVetoes).toBe(1);
        expect(windowsHandoff.serviceStartCalls).toBe(1);
        expect(context.progress).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            stage: `windows-finalize-swap-${swapStatus}`,
          }),
        );
        expect(outcome.data).toMatchObject({
          swapStatus,
          serviceObservation: { status: "endpoint-ready" },
        });
        expect(readFileSync(liveBinaryPath)).toEqual(
          swapStatus === "swapped" ? stagedBytes : liveBytes,
        );
        expect(fsMocks.binaryPublicationAttempts).toBe(1);
      } finally {
        Object.defineProperty(process, "stdin", stdin);
      }
    },
  );

  it.each([
    {
      evidence: "without",
      result: "boot-before-stop",
      modes: ["logon", "boot"],
    },
    {
      evidence: "with",
      result: "boot-before-stop",
      modes: ["logon", "boot"],
    },
    {
      evidence: "with",
      result: "swapped",
      modes: ["logon", "logon", "logon"],
    },
  ] as const)(
    "finalizes under one start owner ($result, $evidence signed legacy sidecar)",
    async ({ evidence, result, modes }) => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const runnerPath = await capturePackagedRunnerFixture();
      const binDir = join(osHome.current, "legacy-helper-bin");
      mkdirSync(binDir, { recursive: true });
      const liveBinaryPath = join(binDir, "traycer.exe");
      const stagedBinaryPath = join(binDir, "traycer-1.5.1.exe");
      const liveBytes = peImage(Buffer.from("installed legacy image"));
      const stagedBytes = peImage(
        Buffer.from(
          "traycer:windows-unattended-service:1:ed362e23-7428-47cf-b857-ff24ea69d5d2\n",
        ),
      );
      writeFileSync(liveBinaryPath, liveBytes);
      writeFileSync(stagedBinaryPath, stagedBytes);
      fsMocks.feedVersion = "1.5.1";
      fsMocks.failBinaryRenameTarget = liveBinaryPath;
      const manifestPath = writeManifest({
        liveBinaryPath,
        stagedBinaryPath,
        version: "1.5.1",
      });
      const signedDigest =
        evidence === "with"
          ? createHash("sha256").update(stagedBytes).digest("hex")
          : undefined;
      if (signedDigest !== undefined) {
        writeFileSync(
          `${stagedBinaryPath}.release-evidence.json`,
          await signedCliEvidence("1.5.1", signedDigest),
        );
      }

      const events: string[] = [];
      const calls: StubCalls = { calls: [], relaunchStop: null, events };
      const controller = makeStubController(calls);
      const { restartWithPendingCliUpgradeFinalize } =
        await import("../host-restart");
      const { serviceLabelFor } = await import("../../service/label");
      const { buildCliFinalizeUpgradeCommand } =
        await import("../cli-finalize-upgrade");
      const label = serviceLabelFor("production");
      let helperScriptPath: string | null = null;
      const args = {
        ...defaultArgs(controller),
        label,
        platform: "win32" as const,
        spawnImpl: (
          command: string,
          argv: readonly string[],
          _options: unknown,
        ) => {
          expect(command).toMatch(
            /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/iu,
          );
          expect(argv).toContain("-EncodedCommand");
          if (helperScriptPath === null)
            throw new Error("helper script was not written");
          writeFileSync(helperScriptPath.replace(/\.ps1$/, ".armed"), "99002");
          return {
            pid: 99002,
            unref: () => undefined,
            kill: () => undefined,
            exited: Promise.resolve({ exitCode: 0, errorMessage: null }),
          };
        },
        writeImpl: async (path: string, body: string) => {
          if (path.endsWith(".ps1")) helperScriptPath = path;
          writeFileSync(path, body);
        },
        armWait: fakeArmWait(),
      } as RestartArgsBaseline;

      await withBootTaskDefinition(
        label,
        async (queryCalls) => {
          const restart = await restartWithPendingCliUpgradeFinalize(
            args as never,
            testActuators(args, undefined),
          );
          expect(restart.finalize.status).toBe("still-locked");
          expect(restart.helper).toMatchObject({
            status: "armed",
            helperPid: 99002,
          });
          expect(restart.helperArmed).toBe(true);
          expect(queryCalls).toHaveLength(1);
          expect(events).toEqual(["query:logon", "stop"]);
          expect(calls.calls).toEqual(["stopForRestart"]);
          if (helperScriptPath === null)
            throw new Error("helper script was not written");
          const helperScript = readFileSync(helperScriptPath, "utf8");
          expect(helperScript).toContain(
            `[System.IO.File]::Copy(${powershellSingleQuoted(runnerPath)}, $invokeBinary, $false)`,
          );
          expect(helperScript).toContain("--legacy-windows-handoff");
          expect(helperScript).toContain(
            `--expected-staged-path=${stagedBinaryPath}`,
          );
          if (signedDigest !== undefined) {
            expect(helperScript).toContain(
              `--expected-staged-sha256=${signedDigest}`,
            );
          }

          fsMocks.failBinaryRenameTarget = null;
          windowsHandoff.waitingForDemand = true;
          await useReadinessServer(
            createServer((_request, response) => {
              response.writeHead(200, { "content-type": "application/json" });
              response.end('{"busy":false}');
            }),
          );
          const { writeStopIntent } = await import("../../host/stop-intent");
          const intent = await writeStopIntent("production", "restart");
          if (intent === null) throw new Error("Missing restart intent");
          const frame = Buffer.from(
            JSON.stringify({ supervisor: null, runtime: null }),
          ).toString("base64url");
          const now = Math.floor(uptime() * 1000);
          const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
          if (stdin === undefined)
            throw new Error("The stdin property is missing");
          Object.defineProperty(process, "stdin", {
            value: Readable.from([
              `restart swap ${now + 90_000} ${now} ${frame} ${intent.requestedAt} ${intent.requestedByPid}\n`,
            ]),
          });
          const finalize = await buildCliFinalizeUpgradeCommand({
            legacyDetached: true,
            expectedStagedPath: stagedBinaryPath,
            expectedStagedSha256: signedDigest,
            windowsWorkerReceiptId: "c3349888-373c-47cd-ab5a-0b415dc54dbd",
          })(finalizeContext()).finally(() =>
            Object.defineProperty(process, "stdin", stdin),
          );

          expect(queryCalls).toHaveLength(modes.length);
          expect(events).toEqual([
            "query:logon",
            "stop",
            ...modes.slice(1).map((mode) => `query:${mode}`),
          ]);
          expect(windowsHandoff.serviceCalls).toEqual(["start"]);
          expect(windowsHandoff.hostRunning).toBe(true);
          expect(finalize.data).toMatchObject({
            swapStatus: result === "swapped" ? "swapped" : "swap-failed",
            serviceObservation: { status: "endpoint-ready" },
          });
          if (result === "swapped") {
            expect(readFileSync(liveBinaryPath)).toEqual(stagedBytes);
            expect(existsSync(stagedBinaryPath)).toBe(false);
            expect(
              JSON.parse(readFileSync(manifestPath, "utf8")),
            ).toMatchObject({
              version: "1.5.1",
            });
            return;
          }
          expect(finalize.human).not.toContain(osHome.current);
          expect(JSON.stringify(finalize.data)).not.toContain(osHome.current);
          expect(readFileSync(liveBinaryPath)).toEqual(liveBytes);
          expect(readFileSync(stagedBinaryPath)).toEqual(stagedBytes);
          expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toMatchObject({
            version: "1.4.0",
            pendingUpgrade: { version: "1.5.1", stagedBinaryPath },
          });
        },
        modes,
        events,
      );
    },
  );

  it("stops, finalises the staged binary, then starts (lifecycle order matters)", async () => {
    const liveBinaryPath = join(osHome.current, "bin", "traycer");
    const stagedBinaryPath = join(osHome.current, "bin", "traycer-1.5.0");
    mkdirSync(join(osHome.current, "bin"), { recursive: true });
    writeFileSync(liveBinaryPath, "live-bytes");
    writeFileSync(stagedBinaryPath, "staged-bytes-1.5.0");
    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.0",
    });

    const calls: StubCalls = { calls: [], relaunchStop: null };
    const controller = makeStubController(calls);
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");
    const args = defaultArgs(controller);
    const result = await restartWithPendingCliUpgradeFinalize(
      args as never,
      testActuators(args, undefined),
    );

    expect(calls.calls).toEqual(["stopForRestart", "relaunchAfterRestart"]);
    // The halves exist so the stop's verdict reaches the relaunch — macOS
    // needs `forcedRecycle` to decide how to bring the job back. Asserting the
    // call order alone would pass against a relaunch that ignored it.
    expect(calls.relaunchStop).toEqual({ forcedRecycle: false });
    expect(result.finalize.status).toBe("finalised");
    if (result.finalize.status === "finalised") {
      expect(result.finalize.version).toBe("1.5.0");
      expect(result.finalize.previousVersion).toBe("1.4.0");
    }
    expect(result.helper).toBeNull();
    expect(result.helperArmed).toBe(false);
    expect(readFileSync(liveBinaryPath, "utf8")).toBe("staged-bytes-1.5.0");
    expect(existsSync(stagedBinaryPath)).toBe(false);
    const reread = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(reread.version).toBe("1.5.0");
    expect(reread.pendingUpgrade).toBeNull();
  });

  it("records a swapped marker when the binary moves but the manifest update fails", async () => {
    const liveBinaryPath = join(osHome.current, "bin", "traycer");
    const stagedBinaryPath = join(osHome.current, "bin", "traycer-1.5.0");
    mkdirSync(join(osHome.current, "bin"), { recursive: true });
    writeFileSync(liveBinaryPath, "live-bytes");
    writeFileSync(stagedBinaryPath, "staged-bytes-1.5.0");
    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.0",
    });
    fsMocks.failManifestRenameTarget = manifestPath;

    const calls: StubCalls = { calls: [], relaunchStop: null };
    const controller = makeStubController(calls);
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");
    const args = defaultArgs(controller);
    const result = await restartWithPendingCliUpgradeFinalize(
      args as never,
      testActuators(args, undefined),
    );

    expect(result.finalize.status).toBe("manifest-update-failed");
    expect(calls.calls).toEqual(["stopForRestart", "relaunchAfterRestart"]);
    expect(readFileSync(liveBinaryPath, "utf8")).toBe("staged-bytes-1.5.0");
    expect(existsSync(stagedBinaryPath)).toBe(false);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(manifest.version).toBe("1.4.0");
    expect(manifest.pendingUpgrade.version).toBe("1.5.0");
    const marker = JSON.parse(readFileSync(writtenReceiptPath(), "utf8"));
    expect(marker).toMatchObject({
      status: "swapped",
      livePath: liveBinaryPath,
      stagedBinaryPath,
      serviceStartError: null,
    });
    expect(marker.errorMessage).toContain("manifest rename failed");
    const { cliPostFinalizeMarkerPath } = await import("../../store/paths");
    const { reconcilePostFinalizeMarker } =
      await import("../../upgrade/finalize-helper");
    const legacyPath = cliPostFinalizeMarkerPath(args.environment);
    const recovery = JSON.parse(readFileSync(legacyPath, "utf8"));
    expect(recovery).toMatchObject({
      status: "swapped",
      livePath: liveBinaryPath,
      stagedBinaryPath,
      pendingStagedAt: manifest.pendingUpgrade.stagedAt,
    });
    expect(Date.parse(recovery.attemptedAt)).toBeGreaterThanOrEqual(
      Date.parse(manifest.pendingUpgrade.stagedAt),
    );
    fsMocks.failManifestRenameTarget = manifestPath;
    await expect(
      reconcilePostFinalizeMarker({ environment: args.environment }),
    ).rejects.toThrow("manifest rename failed");
    expect(JSON.parse(readFileSync(legacyPath, "utf8"))).toEqual(recovery);

    await expect(
      reconcilePostFinalizeMarker({ environment: args.environment }),
    ).resolves.toMatchObject({
      status: "applied-swapped",
      version: "1.5.0",
    });
    expect(existsSync(legacyPath)).toBe(false);
    expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toMatchObject({
      version: "1.5.0",
      pendingUpgrade: null,
    });
    await expect(
      reconcilePostFinalizeMarker({ environment: args.environment }),
    ).resolves.toEqual({ status: "no-marker" });
  });

  it("returns no-pending and still cycles the service when no upgrade is staged", async () => {
    const cliDir = join(osHome.current, ".traycer", "cli");
    mkdirSync(cliDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(cliDir, "manifest.json"),
      JSON.stringify(
        {
          version: "1.5.0",
          installedAt: "2026-05-01T00:00:00Z",
          binaryPath: join(osHome.current, "bin", "traycer"),
          source: "manual",
          pendingUpgrade: null,
        },
        null,
        2,
      ),
      { encoding: "utf8", mode: 0o600 },
    );

    const calls: StubCalls = { calls: [], relaunchStop: null };
    const controller = makeStubController(calls);
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");
    const args = defaultArgs(controller);
    const result = await restartWithPendingCliUpgradeFinalize(
      args as never,
      testActuators(args, undefined),
    );
    expect(result.finalize.status).toBe("no-pending");
    expect(calls.calls).toEqual(["stopForRestart", "relaunchAfterRestart"]);
    expect(result.helper).toBeNull();
  });

  it("returns no-manifest when CLI has never been installed and still cycles the service", async () => {
    // Fresh machine: no CLI install manifest on disk. The restart
    // command must still cycle the host service - supervisor users
    // depend on `host restart` even before any CLI upgrade has
    // happened.
    const calls: StubCalls = { calls: [], relaunchStop: null };
    const controller = makeStubController(calls);
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");
    const args = defaultArgs(controller);
    const result = await restartWithPendingCliUpgradeFinalize(
      args as never,
      testActuators(args, undefined),
    );
    expect(result.finalize.status).toBe("no-manifest");
    expect(calls.calls).toEqual(["stopForRestart", "relaunchAfterRestart"]);
    expect(result.helper).toBeNull();
  });

  it("keeps an ordinary Windows relaunch failure outside CLI upgrade restoration", async () => {
    const calls: StubCalls = { calls: [], relaunchStop: null };
    const args = {
      ...defaultArgs(makeStubController(calls)),
      platform: "win32" as const,
    };
    const relaunchError = new Error("ordinary Windows relaunch failed");
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");

    await expect(
      restartWithPendingCliUpgradeFinalize(args as never, {
        stop: testActuators(args, undefined).stop,
        relaunch: async () => {
          throw relaunchError;
        },
      }),
    ).rejects.toBe(relaunchError);
    expect(calls.calls).toEqual(["stopForRestart"]);
    expect(windowsHandoff.serviceCalls).toEqual([]);
  });

  // Locked Windows case: the final rename fails with EBUSY while the
  // verified sibling copy can still be prepared.
  // The recording launcher can publish a result on either side of the arm
  // deadline. A late arm has no control connection from the parent.
  type HelperSentinel =
    | "armed"
    | "in-job"
    | "arm-publish-failed"
    | "runner-replaced"
    | "none"
    | "late-arm"
    | "prep-failed"
    | "arm-blocked"
    | "commit-failed"
    | "commit-blocked";
  async function runWindowsStillLocked(sentinel: HelperSentinel) {
    const { captureWindowsCliFixture } =
      await import("../../__tests__/support/windows-cli-entry-image");
    const runnerPath = join(osHome.current, "runner.exe");
    const runnerBytes = "original packaged runner";
    writeFileSync(runnerPath, runnerBytes);
    captureWindowsCliFixture(runnerPath);
    const runnerDigest = createHash("sha256").update(runnerBytes).digest("hex");
    const lockedDir = join(osHome.current, "locked-bin");
    mkdirSync(lockedDir, { recursive: true });
    const liveBinaryPath = join(lockedDir, "traycer.exe");
    writeFileSync(liveBinaryPath, "live-bytes");
    const stagingDir = join(osHome.current, "staging");
    mkdirSync(stagingDir, { recursive: true });
    const stagedBinaryPath = join(stagingDir, "traycer-1.5.0.exe");
    const stagedBytes = Buffer.from("staged-bytes-1.5.0");
    writeFileSync(stagedBinaryPath, stagedBytes);
    fsMocks.feedVersion = "1.5.0";
    fsMocks.feedSha256 = createHash("sha256").update(stagedBytes).digest("hex");
    fsMocks.failBinaryRenameTarget = liveBinaryPath;
    writeFileSync(
      `${stagedBinaryPath}.release-evidence.json`,
      await signedCliEvidence("1.5.0", fsMocks.feedSha256),
    );
    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.0",
    });
    const originalManifest = readFileSync(manifestPath, "utf8");
    fsMocks.failHelperPreparation = sentinel === "prep-failed";

    const { rmSync } = await import("node:fs");
    const sentinelFiles: string[] = [];
    let lateArmPublishedBeforeWaitReturned = false;
    const blocking =
      sentinel === "arm-blocked" || sentinel === "commit-blocked";
    const blockedIo = Promise.withResolvers<void>();
    try {
      const calls: StubCalls = { calls: [], relaunchStop: null };
      const controller = makeStubController(calls);
      const spawnCalls: Array<{
        command: string;
        args: readonly string[];
      }> = [];
      const writeCalls: Array<{ path: string; body: string }> = [];
      const spawnStub: RestartArgsBaseline["spawnImpl"] = (command, args) => {
        spawnCalls.push({ command, args });
        if (
          sentinel === "armed" ||
          sentinel === "commit-failed" ||
          sentinel === "commit-blocked"
        ) {
          const armedPath = (writeCalls[0]?.path ?? "").replace(
            /\.ps1$/,
            ".armed",
          );
          writeFileSync(armedPath, "99001");
          sentinelFiles.push(armedPath);
        } else if (
          sentinel === "in-job" ||
          sentinel === "arm-publish-failed" ||
          sentinel === "runner-replaced"
        ) {
          const notArmedPath = (writeCalls[0]?.path ?? "").replace(
            /\.ps1$/,
            ".not-armed",
          );
          if (sentinel === "runner-replaced") {
            // Recording spawner models the native helper edge. Native
            // PowerShell coverage executes the rendered guard itself.
            writeFileSync(runnerPath, "replacement runner bytes");
            expect(
              createHash("sha256")
                .update(readFileSync(runnerPath))
                .digest("hex"),
            ).not.toBe(runnerDigest);
          }
          writeFileSync(
            notArmedPath,
            sentinel === "runner-replaced" ? "runner-unverified" : sentinel,
          );
          sentinelFiles.push(notArmedPath);
        }
        return {
          pid: 1,
          unref: () => undefined,
          kill: () => undefined,
          exited: Promise.resolve({ exitCode: 0, errorMessage: null }),
        };
      };
      const writeStub: RestartArgsBaseline["writeImpl"] = async (
        path,
        body,
      ) => {
        writeCalls.push({ path, body });
        if (sentinel === "commit-failed" && path.endsWith(".committed")) {
          throw new Error("commit denied");
        }
        if (
          (sentinel === "commit-blocked" && path.endsWith(".committed")) ||
          (sentinel === "arm-blocked" && path.endsWith(".ps1"))
        ) {
          blockedIo.resolve();
          await new Promise<void>(() => undefined);
        }
      };
      const { restartWithPendingCliUpgradeFinalize } =
        await import("../host-restart");
      const { serviceLabelFor } = await import("../../service/label");
      if (blocking)
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const armWait = fakeArmWait();
      const armWaitWithLatePublication = {
        ...armWait,
        sleep: async (ms: number): Promise<void> => {
          if (sentinel === "late-arm" && armWait.now() + ms >= armWait.waitMs) {
            const armedPath = (writeCalls[0]?.path ?? "").replace(
              /\.ps1$/u,
              ".armed",
            );
            writeFileSync(armedPath, "99001");
            sentinelFiles.push(armedPath);
            lateArmPublishedBeforeWaitReturned = true;
          }
          await armWait.sleep(ms);
        },
      };
      const args = {
        ...defaultArgs(controller),
        platform: "win32",
        spawnImpl: spawnStub,
        writeImpl: writeStub,
        armWait: armWaitWithLatePublication,
      } as RestartArgsBaseline;
      const pending = withBootTaskDefinition(
        serviceLabelFor("production"),
        () =>
          restartWithPendingCliUpgradeFinalize(
            args as never,
            testActuators(args, undefined),
          ),
        ["logon"],
        null,
      );
      const expectsHandoff =
        sentinel === "armed" ||
        sentinel === "commit-failed" ||
        sentinel === "commit-blocked";
      if (blocking) {
        await Promise.race([
          blockedIo.promise,
          pending.then(() => {
            throw new Error(
              `Restart settled before the ${sentinel} write started`,
            );
          }),
        ]);
        await vi.advanceTimersByTimeAsync(10_000);
      }
      const result = await pending;
      if (!expectsHandoff) {
        expect(readFileSync(manifestPath, "utf8")).toBe(originalManifest);
        expect(readFileSync(liveBinaryPath, "utf8")).toBe("live-bytes");
        expect(readFileSync(stagedBinaryPath)).toEqual(stagedBytes);
      }
      return {
        calls,
        result,
        spawnCalls,
        writeCalls,
        liveBinaryPath,
        stagedBinaryPath,
        stagedSha256: fsMocks.feedSha256,
        runnerPath,
        runnerDigest,
        lateArmPublishedBeforeWaitReturned,
      };
    } finally {
      if (blocking) vi.useRealTimers();
      for (const f of sentinelFiles) rmSync(f, { force: true });
    }
  }

  it("hands the Windows relaunch to the armed helper without reporting it restored", async () => {
    const run = await runWindowsStillLocked("armed");
    expect(run.calls.calls).toEqual(["stopForRestart"]);
    expect(run.result?.helper).not.toBeNull();
    expect(run.result?.helper?.status).toBe("armed");
    expect(run.result?.helper?.helperPid).toBe(99001);
    expect(run.result?.helperArmed).toBe(true);
    expect(run.spawnCalls).toHaveLength(1);
    expect(run.spawnCalls[0]?.command).toMatch(
      /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/iu,
    );
    expect(run.spawnCalls[0]?.args).toContain("-EncodedCommand");
    expect(run.spawnCalls[0]?.args).not.toContain("-File");
    expect(run.writeCalls).toHaveLength(2);
    expect(run.writeCalls[1]?.path).toMatch(/\.committed$/u);
    expect(run.writeCalls[1]?.body).toBe("99001");
    const script = run.writeCalls[0]?.body ?? "";
    expect(script).toContain("$ParentPid = 4242");
    expect(script).toContain(run.liveBinaryPath);
    expect(script).toContain(run.stagedBinaryPath);
    expect(run.stagedSha256).toBe(
      createHash("sha256")
        .update(Buffer.from("staged-bytes-1.5.0"))
        .digest("hex"),
    );
    expect(script).toContain(
      "Join-Path (Split-Path -Parent $MarkerPath) (\".x-$PID-$([Guid]::NewGuid().ToString('N').Substring(0, 24))\")",
    );
    expect(script).toContain(
      "$invokeBinary = Join-Path $invokeDir 'traycer.exe'",
    );
    expect(script).toContain(
      `[System.IO.File]::Copy(${powershellSingleQuoted(run.runnerPath)}, $invokeBinary, $false)`,
    );
    const openIndex = script.indexOf(
      "$stagedHandle = [System.IO.File]::Open($invokeBinary, 'Open', 'Read', 'Read')",
    );
    const digestIndex = script.indexOf(
      `if ($digest -ine '${run.runnerDigest}')`,
    );
    const armIndex = script.indexOf("# END ARM GUARD");
    const invokeIndex = script.indexOf("function Invoke-Worker");
    expect(script).toContain(`--expected-staged-sha256=${run.stagedSha256}`);
    expect(openIndex).toBeGreaterThan(-1);
    expect(digestIndex).toBeGreaterThan(openIndex);
    expect(armIndex).toBeGreaterThan(digestIndex);
    expect(invokeIndex).toBeGreaterThan(armIndex);
    expect(script).toContain("finally {");
    expect(script).toContain("$stagedHandle.Dispose()");
    expect(script).toContain(
      "Remove-Item -LiteralPath $invokeDir -Recurse -Force -ErrorAction SilentlyContinue",
    );
  });

  it.each([
    "prep-failed",
    "arm-blocked",
    "none",
    "late-arm",
    "arm-publish-failed",
  ] as const)(
    "restarts through the parent if the helper cannot arm (%s)",
    async (fault) => {
      const run = await runWindowsStillLocked(fault);
      expect(run.calls.calls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
      expect(run.result).toMatchObject({
        helperArmed: false,
        helperFallback: true,
        finalize: { status: "still-locked" },
        swapCommitted: false,
      });
      expect(
        run.writeCalls.some(({ path }) => path.endsWith(".committed")),
      ).toBe(false);
      if (fault === "late-arm")
        expect(run.lateArmPublishedBeforeWaitReturned).toBe(true);
    },
  );

  it.each(["in-job", "runner-replaced"] as const)(
    "restarts through the parent after an explicit %s refusal",
    async (fault) => {
      const run = await runWindowsStillLocked(fault);
      expect(run.calls.calls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
      expect(run.result).toMatchObject({
        helperArmed: false,
        finalize: { status: "still-locked" },
      });
      expect(
        run.writeCalls.some(({ path }) => path.endsWith(".committed")),
      ).toBe(false);
    },
  );

  it.each(["commit-failed", "commit-blocked"] as const)(
    "keeps the armed helper as the only restoration owner after %s",
    async (fault) => {
      const run = await runWindowsStillLocked(fault);
      expect(run.calls.calls).toEqual(["stopForRestart"]);
      expect(run.result).toMatchObject({
        helperArmed: true,
        swapCommitted: fault === "commit-blocked" ? null : false,
      });
      expect(run.writeCalls[1]?.path).toMatch(/\.committed$/u);
    },
  );

  it("on POSIX still-locked, leaves pendingUpgrade visible and does NOT schedule the helper", async () => {
    // POSIX still-locked is a genuine read-only-install case, not a
    // current-process-holds-binary case. There is no benefit to a
    // detached helper there - the next CLI run can retry once the
    // operator fixes the install dir. Doctor still surfaces
    // pendingUpgrade.
    if (process.platform === "win32") return;
    if (typeof process.getuid === "function" && process.getuid() === 0) return;

    const lockedDir = join(osHome.current, "ro-bin");
    mkdirSync(lockedDir, { recursive: true });
    const liveBinaryPath = join(lockedDir, "traycer");
    writeFileSync(liveBinaryPath, "live-bytes");
    const stagingDir = join(osHome.current, "staging-posix");
    mkdirSync(stagingDir, { recursive: true });
    const stagedBinaryPath = join(stagingDir, "traycer-1.5.0");
    writeFileSync(stagedBinaryPath, "staged-bytes-1.5.0");
    writeManifest({ liveBinaryPath, stagedBinaryPath, version: "1.5.0" });

    const { chmodSync } = await import("node:fs");
    chmodSync(lockedDir, 0o555);

    try {
      const calls: StubCalls = { calls: [], relaunchStop: null };
      const controller = makeStubController(calls);
      const { restartWithPendingCliUpgradeFinalize } =
        await import("../host-restart");
      const args = defaultArgs(controller);
      const result = await restartWithPendingCliUpgradeFinalize(
        args as never,
        testActuators(args, undefined),
      );
      expect(result.finalize.status).toBe("still-locked");
      expect(result.helper).toBeNull();
      // POSIX falls through to the normal start() - supervisor not
      // affected by the read-only install dir.
      expect(calls.calls).toEqual(["stopForRestart", "relaunchAfterRestart"]);
      const reread = JSON.parse(
        readFileSync(
          join(osHome.current, ".traycer", "cli", "manifest.json"),
          "utf8",
        ),
      );
      expect(reread.pendingUpgrade.version).toBe("1.5.0");
    } finally {
      chmodSync(lockedDir, 0o755);
    }
  });

  it("applies a prior helper's post-finalize marker (swapped) before cycling the service, clearing pendingUpgrade", async () => {
    // Simulates a Windows machine where the helper from a previous
    // `host restart` invocation succeeded after the CLI exited.
    // The marker file is on disk; this restart cycle reads it,
    // clears pendingUpgrade in the manifest, then proceeds with the
    // standard stop/start cycle.
    const liveBinaryPath = join(osHome.current, "bin", "traycer");
    const stagedBinaryPath = join(osHome.current, "bin", "traycer-1.5.0");
    mkdirSync(join(osHome.current, "bin"), { recursive: true });
    // The helper already moved staged → live, so only the live file
    // exists. We mirror that here.
    writeFileSync(liveBinaryPath, "staged-bytes-1.5.0");
    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.0",
    });
    // Marker written by a prior helper run.
    const markerPath = join(
      osHome.current,
      ".traycer",
      "cli",
      "post-finalize.json",
    );
    writeFileSync(
      markerPath,
      JSON.stringify(
        {
          status: "swapped",
          attemptedAt: "2026-05-11T00:00:00Z",
          livePath: liveBinaryPath,
          stagedBinaryPath,
          errorMessage: null,
          serviceStartError: null,
        },
        null,
        2,
      ),
      { encoding: "utf8", mode: 0o600 },
    );

    const calls: StubCalls = { calls: [], relaunchStop: null };
    const controller = makeStubController(calls);
    const { restartWithPendingCliUpgradeFinalize } =
      await import("../host-restart");
    const args = defaultArgs(controller);
    const result = await restartWithPendingCliUpgradeFinalize(
      args as never,
      testActuators(args, undefined),
    );

    expect(result.markerReconcile?.status).toBe("applied-swapped");
    expect(calls.calls).toEqual(["stopForRestart", "relaunchAfterRestart"]);
    expect(result.helper).toBeNull();
    // pendingUpgrade is now null and the marker has been consumed.
    expect(existsSync(markerPath)).toBe(false);
    const reread = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(reread.version).toBe("1.5.0");
    expect(reread.pendingUpgrade).toBeNull();
  });

  it("applies a prior helper's swap-failed marker, consumes the marker, and surfaces the error message", async () => {
    // The previous helper attempt failed during the move. The marker
    // reconcile records the error and consumes the marker so we don't
    // re-apply it next cycle. (Whether the subsequent in-process
    // finalize succeeds depends on the install dir's writability;
    // either way the marker reconcile contract is independent.)
    if (process.platform === "win32") return;
    if (typeof process.getuid === "function" && process.getuid() === 0) return;

    const lockedDir = join(osHome.current, "ro-bin");
    mkdirSync(lockedDir, { recursive: true });
    const liveBinaryPath = join(lockedDir, "traycer");
    writeFileSync(liveBinaryPath, "live-bytes");
    const stagingDir = join(osHome.current, "staging-failed");
    mkdirSync(stagingDir, { recursive: true });
    const stagedBinaryPath = join(stagingDir, "traycer-1.5.0");
    writeFileSync(stagedBinaryPath, "staged-bytes-1.5.0");
    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.0",
    });
    const markerPath = join(
      osHome.current,
      ".traycer",
      "cli",
      "post-finalize.json",
    );
    writeFileSync(
      markerPath,
      JSON.stringify({
        status: "swap-failed",
        attemptedAt: "2026-05-11T00:00:00Z",
        livePath: liveBinaryPath,
        stagedBinaryPath,
        errorMessage: "MoveFileEx error 5: Access denied",
        serviceStartError: null,
      }),
      { encoding: "utf8", mode: 0o600 },
    );

    const { chmodSync } = await import("node:fs");
    // Strip parent-dir write so the in-process finalize also returns
    // still-locked. That's the realistic shape for a swap-failed
    // marker: the underlying lock is still in place and the next
    // retry should keep pendingUpgrade visible.
    chmodSync(lockedDir, 0o555);

    try {
      const calls: StubCalls = { calls: [], relaunchStop: null };
      const controller = makeStubController(calls);
      const { restartWithPendingCliUpgradeFinalize } =
        await import("../host-restart");
      const args = defaultArgs(controller);
      const result = await restartWithPendingCliUpgradeFinalize(
        args as never,
        testActuators(args, undefined),
      );
      expect(result.markerReconcile?.status).toBe("applied-swap-failed");
      if (result.markerReconcile?.status === "applied-swap-failed") {
        expect(result.markerReconcile.errorMessage).toContain("Access denied");
      }
      expect(existsSync(markerPath)).toBe(false);
      const reread = JSON.parse(readFileSync(manifestPath, "utf8"));
      // The marker reconcile alone does not clear pendingUpgrade on a
      // swap-failed outcome; the in-process finalize also failed
      // (locked dir), so pendingUpgrade survives.
      expect(reread.pendingUpgrade).not.toBeNull();
      expect(reread.pendingUpgrade.version).toBe("1.5.0");
    } finally {
      chmodSync(lockedDir, 0o755);
    }
  });
});
