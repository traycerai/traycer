import {
  submittedJob,
  submittedJobCases,
} from "@traycer-clients/shared/test-fixtures/submitted-job";
import { EventEmitter } from "node:events";
import electronLog from "electron-log";
import { spawn } from "node:child_process";
import { LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS } from "@traycer-clients/shared/host-start-adoption/spawn-edge-bounds";
import type { ProbeCommandResult } from "@traycer-clients/shared/host-lifecycle";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
  type Mock,
} from "vitest";

// `inAppLaunchAgentPlistPath` reads `process.resourcesPath` synchronously
// inside `registerHostLoginItem` for log attribution. Electron's types
// declare it `readonly string`, so we mutate via `defineProperty` to bypass
// the readonly check at runtime (the test environment is plain Node, where
// the property doesn't exist at all by default). The exact value doesn't
// matter — nothing asserted reads it back.
//
// Default to Linux so bootout cannot touch the user's launchd domain.
// Darwin cases stub spawn, as do the direct runLaunchctlBootout tests.
let originalResourcesPath: PropertyDescriptor | undefined;
let originalPlatform: PropertyDescriptor | undefined;
beforeAll(() => {
  originalResourcesPath = Object.getOwnPropertyDescriptor(
    process,
    "resourcesPath",
  );
  Object.defineProperty(process, "resourcesPath", {
    value: "/tmp/traycer-test/Contents/Resources",
    writable: true,
    configurable: true,
  });
  originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", {
    value: "linux",
    writable: true,
    configurable: true,
  });
});
afterAll(() => {
  if (originalResourcesPath === undefined) {
    delete (process as { resourcesPath?: string }).resourcesPath;
  } else {
    Object.defineProperty(process, "resourcesPath", originalResourcesPath);
  }
  if (originalPlatform !== undefined) {
    Object.defineProperty(process, "platform", originalPlatform);
  }
});

interface LoginItemSettings {
  readonly status: string | undefined;
}
interface SetLoginItemSettingsOptions {
  readonly openAtLogin: boolean;
  readonly serviceName: string;
}
const setLoginItemSettings =
  vi.fn<(opts: SetLoginItemSettingsOptions) => void>();
const getLoginItemSettings = vi.fn<() => LoginItemSettings>();

vi.mock("electron", () => ({
  app: {
    setLoginItemSettings: (opts: SetLoginItemSettingsOptions): void =>
      setLoginItemSettings(opts),
    getLoginItemSettings: (): LoginItemSettings => getLoginItemSettings(),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// The module under test reads `config.environment` at import time via its
// `labelForEnvironment` import - make sure the config layer resolves to
// something defined for the tests.
vi.mock("../../../config", () => ({
  config: { environment: "production" },
  isDevBuild: false,
}));

// `registerHostLoginItem` re-checks the removed-by-user sentinel inside the
// locked section (so a register queued behind an uninstall's unregister can
// never resurrect the login item). The real module reads a JSON store under
// Electron's `userData` path - stub the leaf boolean probe instead.
const isHostRemovedByUserMock = vi.fn<() => Promise<boolean>>();
vi.mock("../../host/host-removal-state", () => ({
  isHostRemovedByUser: () => isHostRemovedByUserMock(),
}));

// Bun's os.homedir() can ignore HOME. Stub both paths so real rm calls
// cannot delete the user's ~/.traycer marker or ~/Library/LaunchAgents
// plist. Keep the module-init label helpers real.
vi.mock("../../host/host-paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../host/host-paths")>();
  return {
    ...actual,
    getHostFsLayout: (environment: string) =>
      buildTestHostFsLayout(environment),
    userLaunchAgentPlistPath: (labelId: string) =>
      testUserLaunchAgentPlistPath(labelId),
  };
});

// Deterministic hook for the "manifest reappeared after removal" branch:
// `removeCliLabelManifest`'s `rm` and `retireLegacyLabelRegistrations`'s
// positive re-probe are two separate real fs calls with no atomicity between
// them, so exercising "something wrote the manifest back before the re-probe
// ran" needs a seam ON `rm` itself rather than a timing race. Every other
// caller passes through to the real `node:fs/promises` untouched; only a
// test that sets `afterRemoveRecreate` (and only for the ONE `rm` call it
// arms for) observes different behavior.
const rmHook = vi.hoisted(() => ({
  afterRemoveRecreate: null as (() => void) | null,
}));

// `bootoutStaleAgent`'s spawn is injected via the production module's
// `setBootoutSpawnFnForTests` seam (see the rationale on the seam itself),
// NOT via `vi.mock("node:child_process")`: a mock of the builtin that
// silently fails to intercept (the `default.spawn` CJS-interop gotcha the
// `node:fs/promises` mock below documents) does not fail a test — it runs
// a REAL `launchctl bootout` against the developer's live host agent. The
// global `beforeEach` installs a throwing backstop so any test that
// reaches the bootout spawn without arranging a stub surfaces loudly as
// "bootout-failed" plus this error, never as a real launchctl invocation.

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const mockedRm = async (
    path: Parameters<typeof actual.rm>[0],
    opts: Parameters<typeof actual.rm>[1],
  ): Promise<void> => {
    const result = await actual.rm(path, opts);
    if (rmHook.afterRemoveRecreate !== null) {
      const recreate = rmHook.afterRemoveRecreate;
      rmHook.afterRemoveRecreate = null;
      recreate();
    }
    return result;
  };
  const mocked = { ...actual, rm: mockedRm };
  // Mirror onto `default` too - Vite/esbuild's CJS interop can read
  // `default.rm` rather than the top-level named export (see
  // `install-bundled-cli.test.ts` / `desktop-state-store.test.ts` for the
  // identical gotcha); a plain spread of the real namespace would otherwise
  // leave the un-mocked implementation reachable there, silently missing
  // the call `host-login-item.ts` makes.
  return { ...mocked, default: mocked };
});

interface FakeChildHandle {
  readonly child: EventEmitter & { kill: (signal: string) => boolean };
  readonly killCalls: ReadonlyArray<string>;
  fireExit(): void;
  fireError(err: Error): void;
}

// A bootout that exits 0 leaves the job draining; the production code then
// polls `launchctl print` until launchd reports it gone. The suite's default
// print runner (see the global `beforeEach`) answers "not found" to the print
// that follows such a bootout, then goes back to "loaded".
let bootoutDrainPending = false;

function makeFakeChild(): FakeChildHandle {
  const killCalls: string[] = [];
  const emitter = new EventEmitter();
  emitter.on("exit", (code: number | null) => {
    if (code === 0) bootoutDrainPending = true;
  });
  const child = Object.assign(emitter, {
    kill: (signal: string): boolean => {
      killCalls.push(signal);
      return true;
    },
  });
  return {
    child,
    killCalls,
    fireExit: () => {
      child.emit("exit", 0, null);
    },
    fireError: (err: Error) => {
      child.emit("error", err);
    },
  };
}

// Imported AFTER the mocks so module-init evaluates against them.
const {
  probeHostLoginItemRefresh,
  registerHostLoginItem,
  readHostLaunchdJobTarget,
  readLegacyHostLaunchdJobTarget,
  readHostLaunchdJobs,
  readHostLoginItemStatus,
  readHostStartLoginItemStatus,
  readParkedRegistrationTakeover,
  retireCompetingCliRegistrationAtLaunch,
  overrideAgentPrintRunnerForTests,
  overridePrintDisabledRunnerForTests,
  runLaunchctlBootout,
  withHostLoginItemRegistrationLock,
  hasPendingLoginItemRevision,
  hasUnappliedPendingLoginItemRevision,
  hostLoginItemRemoved,
  unregisterHostLoginItemGuarded,
  setBootoutSpawnFnForTests,
} = await import("../host-login-item");

// Module state on the imported singleton — clear it when the file is done
// so no stub outlives the suite.
afterAll(() => {
  setBootoutSpawnFnForTests(null);
});

// `registerHostLoginItem` clears the pending-login-item-revision marker via
// `getHostFsLayout(config.environment)` (config is mocked to "production"
// above). The layout is mocked (see the `host-paths` vi.mock rationale) to
// resolve under this per-test temp dir, so the real marker-file assertions
// below (and `registerHostLoginItem`'s real `rm` call) can never touch the
// invoking user's actual `~/.traycer` under ANY runtime.
let workHome: string;

function pendingRevisionMarkerPath(): string {
  return join(workHome, ".traycer", "host", "pending-login-item-revision.json");
}

// Sandboxed stand-in for `userLaunchAgentPlistPath` (see the host-paths
// vi.mock rationale). The register cycle's legacy cleanup targets the CLI
// label (`ai.traycer.host` under the mocked "production" config).
function testUserLaunchAgentPlistPath(labelId: string): string {
  return join(workHome, "Library", "LaunchAgents", `${labelId}.plist`);
}

function legacyCliManifestPath(): string {
  return testUserLaunchAgentPlistPath("ai.traycer.host");
}

function writeLegacyCliManifest(): void {
  mkdirSync(join(workHome, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(legacyCliManifestPath(), "<plist/>", "utf8");
}

async function withDarwinCodesignIdentity<T>(
  initialIdentity: string,
  fn: (setIdentity: (identity: string) => void) => Promise<T>,
): Promise<T> {
  const codesignDir = mkdtempSync(join(tmpdir(), "traycer-codesign-test-"));
  const codesignPath = join(codesignDir, "codesign");
  const setIdentity = (identity: string): void => {
    writeFileSync(
      codesignPath,
      `#!/bin/sh\nprintf 'CDHash=${identity}\\n' >&2\n`,
      "utf8",
    );
    chmodSync(codesignPath, 0o755);
  };
  setIdentity(initialIdentity);
  const previousPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  const previousUid = Object.getOwnPropertyDescriptor(process, "getuid");
  const previousPath = process.env.PATH;
  Object.defineProperty(process, "platform", {
    value: "darwin",
    writable: true,
    configurable: true,
  });
  // Keep this test hermetic: bootout is skipped when no UID resolver exists.
  Object.defineProperty(process, "getuid", {
    value: undefined,
    writable: true,
    configurable: true,
  });
  process.env.PATH = `${codesignDir}${previousPath === undefined ? "" : `:${previousPath}`}`;
  try {
    return await fn(setIdentity);
  } finally {
    process.env.PATH = previousPath;
    if (previousPlatform === undefined)
      delete (process as { platform?: string }).platform;
    else Object.defineProperty(process, "platform", previousPlatform);
    if (previousUid === undefined)
      delete (process as { getuid?: () => number }).getuid;
    else Object.defineProperty(process, "getuid", previousUid);
    rmSync(codesignDir, { recursive: true, force: true });
  }
}

async function withTestBundleRevision<T>(fn: () => Promise<T>): Promise<T> {
  const previous = Object.getOwnPropertyDescriptor(process, "resourcesPath");
  Object.defineProperty(process, "resourcesPath", {
    value: join(workHome, "Traycer.app", "Contents", "Resources"),
    writable: true,
    configurable: true,
  });
  const bundleAgents = join(
    workHome,
    "Traycer.app",
    "Contents",
    "Library",
    "LaunchAgents",
  );
  mkdirSync(bundleAgents, { recursive: true });
  writeFileSync(
    join(bundleAgents, "ai.traycer.host.agent.plist"),
    "<plist revision='before' />",
    "utf8",
  );
  try {
    return await fn();
  } finally {
    if (previous === undefined)
      delete (process as { resourcesPath?: string }).resourcesPath;
    else Object.defineProperty(process, "resourcesPath", previous);
  }
}

function buildTestHostFsLayout(environment: string): {
  rootDir: string;
  pidMetadataFile: string;
  logFile: string;
  installDir: string;
  installRecordFile: string;
  pendingLoginItemRevisionFile: string;
  environment: string;
} {
  const rootDir = join(workHome, ".traycer", "host");
  return {
    rootDir,
    pidMetadataFile: join(rootDir, "pid.json"),
    logFile: join(rootDir, "host.log"),
    installDir: join(rootDir, "install"),
    installRecordFile: join(rootDir, "install", "install.json"),
    pendingLoginItemRevisionFile: pendingRevisionMarkerPath(),
    environment,
  };
}

function writePendingRevisionMarker(): void {
  const dir = join(workHome, ".traycer", "host");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    pendingRevisionMarkerPath(),
    JSON.stringify({ pending: true }),
    "utf8",
  );
}

function agentJobNotFoundPrintResult(): ProbeCommandResult {
  return {
    exitCode: 113,
    stdout: "",
    stderr:
      'Could not find service "ai.traycer.host.agent" in domain for user gui: 501\n',
    timedOut: false,
    spawnFailed: false,
    signal: null,
  };
}

function printDisabledResult(entries: readonly string[]): ProbeCommandResult {
  return {
    exitCode: 0,
    stdout: ["disabled services = {", ...entries, "\t}", ""].join("\n"),
    stderr: "",
    timedOut: false,
    spawnFailed: false,
    signal: null,
  };
}

// What `launchctl print gui/<uid>/<agent-label>` answers when launchd holds
// the agent's job: any exit-0 print is a job launchd found, which the shared
// classifier reads as `observed`. This is the healthy-machine default every
// test starts from (see the global `beforeEach`).
function agentJobLoadedPrintResult(): ProbeCommandResult {
  return {
    exitCode: 0,
    stdout: [
      "gui/501/ai.traycer.host.agent = {",
      "\tactive count = 1",
      "\tpath = (submitted by smd.516)",
      "\ttype = Submitted",
      "\tmanaged_by = com.apple.xpc.ServiceManagement",
      "\tstate = running",
      "\tpid = 4242",
      "}",
      "",
    ].join("\n"),
    stderr: "",
    timedOut: false,
    spawnFailed: false,
    signal: null,
  };
}

beforeEach(() => {
  // `mockReset` (not `mockClear`) so persistent implementations set
  // via `mockReturnValue` / `mockImplementation` in one test don't
  // leak into the next. The "normalizes unknown" test uses
  // `mockReturnValue({ status: "something-new" })` without `Once`;
  // without a reset, a later test's `mockReturnValueOnce` would
  // fall back to that stale value once its one-shots are consumed.
  setLoginItemSettings.mockReset();
  getLoginItemSettings.mockReset();
  isHostRemovedByUserMock.mockReset().mockResolvedValue(false);
  // A register cycle that settles `enabled` ends by asking launchd whether
  // the agent's job exists, through `runAgentPrint`. Left unstubbed that is
  // the real `/bin/launchctl` against the developer's own launchd domain,
  // which the suite must never read - and on a machine with no such job it
  // would flip every `enabled` expectation below to `not-registered`. So
  // every test starts from a healthy, loaded agent; suites that exercise the
  // probe install their own runner in a nested `beforeEach`, which runs
  // after this one and wins.
  bootoutDrainPending = false;
  overrideAgentPrintRunnerForTests(async () => {
    if (!bootoutDrainPending) return agentJobLoadedPrintResult();
    bootoutDrainPending = false;
    return agentJobNotFoundPrintResult();
  });
  overridePrintDisabledRunnerForTests(async () => printDisabledResult([]));
  workHome = mkdtempSync(join(tmpdir(), "traycer-host-login-item-"));
  // Throwing backstop, re-armed for every test: reaching the bootout spawn
  // without an explicit stub is a test bug, and the ONLY acceptable failure
  // mode for that bug is a loud error — never the real `launchctl`.
  // (`bootoutStaleAgent` catches the throw and reports "bootout-failed".)
  setBootoutSpawnFnForTests(() => {
    throw new Error(
      "test reached bootoutStaleAgent's spawn without arranging a stub — " +
        "install one via setBootoutSpawnFnForTests before driving a darwin " +
        "register/unregister flow",
    );
  });
});

afterEach(() => {
  vi.useRealTimers();
  overrideAgentPrintRunnerForTests(null);
  overridePrintDisabledRunnerForTests(null);
  rmHook.afterRemoveRecreate = null;
  rmSync(workHome, { recursive: true, force: true });
});

const submittedFailure = [
  "gui/501/ai.traycer.host.agent = {",
  "\tactive count = 0",
  "\tpath = (submitted by smd.516)",
  "\ttype = Submitted",
  "\tmanaged_by = com.apple.xpc.ServiceManagement",
  "\tstate = spawn failed",
  "\tlast exit code = 78",
  "}",
  "",
].join("\n");

describe("registerHostLoginItem", () => {
  it("parks authority loss without compensating registration when the nested helper identity changes", async () => {
    await withDarwinCodesignIdentity("before", async (setIdentity) =>
      withTestBundleRevision(async () => {
        // Snapshot reads primary first, then legacy. Losing authority after
        // the second destructive edge must park the cycle; even an exact
        // prior registration is not a license for a compensating mutation
        // once the nested helper identity has changed.
        getLoginItemSettings
          .mockReturnValueOnce({ status: "enabled" })
          .mockReturnValueOnce({ status: "not-registered" })
          .mockReturnValue({ status: "not-registered" });
        const revalidate = vi.fn(() =>
          Promise.resolve().then(() => {
            if (setLoginItemSettings.mock.calls.length >= 2) {
              setIdentity("after");
              return false;
            }
            return true;
          }),
        );

        await expect(registerHostLoginItem(revalidate, null)).resolves.toBe(
          "deferred-busy",
        );
        expect(
          setLoginItemSettings.mock.calls.some(
            ([options]) => options.openAtLogin === true,
          ),
        ).toBe(false);
      }),
    );
  });

  it("does not manufacture a registration when the pre-cycle state was absent", async () => {
    await withTestBundleRevision(async () => {
      getLoginItemSettings.mockReturnValue({ status: "not-registered" });
      const revalidate = vi.fn(() =>
        Promise.resolve(setLoginItemSettings.mock.calls.length < 2),
      );

      await expect(registerHostLoginItem(revalidate, null)).resolves.toBe(
        "deferred-busy",
      );
      expect(
        setLoginItemSettings.mock.calls.some(
          ([options]) => options.openAtLogin === true,
        ),
      ).toBe(false);
    });
  });

  // Parking on a readable legacy manifest would block upgrades from <=1.1.6.
  // An unreadable one cannot be retired safely before adding a second label.
  it.skipIf(process.getuid?.() === 0)(
    "parks before destructive registration when the legacy manifest is unreadable, not merely present",
    async () => {
      const originalManifest = "<plist legacy='before'/>";
      writeLegacyCliManifest();
      writeFileSync(legacyCliManifestPath(), originalManifest, "utf8");
      const agentsDir = join(workHome, "Library", "LaunchAgents");
      // Drops the SEARCH (execute) bit, so `access()` on the known filename
      // fails EACCES rather than ENOENT - the probe's unreadable branch.
      chmodSync(agentsDir, 0o600);
      try {
        await withDarwinCodesignIdentity("before", async () =>
          withTestBundleRevision(async () => {
            getLoginItemSettings
              .mockReturnValueOnce({ status: "enabled" }) // snapshot: primary
              .mockReturnValueOnce({ status: "enabled" }) // snapshot: legacy
              .mockReturnValue({ status: "not-registered" });
            // Returning the prior enabled status would imply success.
            await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
              "parked",
            );
            expect(setLoginItemSettings).not.toHaveBeenCalled();
            expect(electronLog.warn).toHaveBeenLastCalledWith(
              "[host-login-item] registration parked: prior registration cannot be restored exactly",
              {
                primary: "enabled",
                legacy: "enabled",
                legacyManifest: "unreadable",
              },
            );
          }),
        );
      } finally {
        chmodSync(agentsDir, 0o755);
      }
      expect(existsSync(legacyCliManifestPath())).toBe(true);
      expect(readFileSync(legacyCliManifestPath(), "utf8")).toBe(
        originalManifest,
      );
    },
  );

  it("parks instead of restoring when the bundle revision changes before compensation", async () => {
    await withDarwinCodesignIdentity("before", async (setIdentity) =>
      withTestBundleRevision(async () => {
        getLoginItemSettings
          .mockReturnValueOnce({ status: "enabled" })
          .mockReturnValueOnce({ status: "not-registered" })
          .mockReturnValue({ status: "not-registered" });
        const revalidate = vi.fn(() => {
          if (setLoginItemSettings.mock.calls.length >= 2) {
            setIdentity("after");
            return Promise.resolve(false);
          }
          return Promise.resolve(true);
        });

        await expect(registerHostLoginItem(revalidate, null)).resolves.toBe(
          "deferred-busy",
        );
        expect(
          setLoginItemSettings.mock.calls.some(
            ([options]) => options.openAtLogin === true,
          ),
        ).toBe(false);
      }),
    );
  });

  it("runs the label-split cycle: legacy-serviceName unregister, then agent unregister → register - the agent label (`.agent`) is the only one ever registered", async () => {
    // `snapshotLoginItemRegistration` reads primary then legacy FIRST (both
    // must be `not-registered`/`enabled` to pass the entry guard); then:
    // 3rd read: post-unregister status; 4th: first post-register read
    // (which returns 'enabled' so the BTM-commit poll exits immediately).
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" });
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" });

    const status = await registerHostLoginItem(undefined, null);

    expect(setLoginItemSettings).toHaveBeenCalledTimes(3);
    // Step 3: transition cleanup of the pre-split serviceName. Never a
    // register - the legacy label is permanently poisoned by BTM legacy
    // records on upgraded machines.
    expect(setLoginItemSettings.mock.calls[0]?.[0]).toMatchObject({
      openAtLogin: false,
      serviceName: "ai.traycer.host.plist",
    });
    // Step 5: unregister → register pair, agent serviceName only.
    expect(setLoginItemSettings.mock.calls[1]?.[0]).toMatchObject({
      openAtLogin: false,
      serviceName: "ai.traycer.host.agent.plist",
    });
    expect(setLoginItemSettings.mock.calls[2]?.[0]).toMatchObject({
      openAtLogin: true,
      serviceName: "ai.traycer.host.agent.plist",
    });
    expect(status).toBe("enabled");
  });

  it("removes the legacy CLI LaunchAgent manifest once the cycle is committed - the old label's RunAtLoad agent must not start a competing host at next login", async () => {
    writeLegacyCliManifest();
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" });
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" });

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "enabled",
    );
    expect(existsSync(legacyCliManifestPath())).toBe(false);
  });

  it("parks with `deferred-busy` when the legacy-serviceName unregister throws - a throwing clear is a FAILED teardown, not best-effort noise to skip past into the fresh label", async () => {
    // A false result from setLoginItemSettingsWithGuard means Electron threw.
    // A thrown clear can leave the legacy registration live alongside the
    // new agent, so retirement must stop before touching the agent label.
    setLoginItemSettings.mockImplementationOnce(() => {
      throw new Error("no inert old plist in this bundle");
    });
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "deferred-busy",
    );
    expect(setLoginItemSettings).toHaveBeenCalledTimes(1);
  });

  it("returns the post-register status verbatim so callers can branch on `requires-approval`", async () => {
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" });
    getLoginItemSettings.mockReturnValueOnce({ status: "requires-approval" });

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "requires-approval",
    );
  });

  it("normalizes unknown / missing `status` values to `not-registered` so callers fail closed instead of treating an unknown state as success", async () => {
    // First read clears prior registration; subsequent reads keep returning
    // an unknown shape so the BTM-commit poll exhausts its deadline.
    getLoginItemSettings.mockReturnValue({ status: "something-new" });

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "not-registered",
    );
  });

  it("retries the post-register status read for the BTM-commit lag - a transient `not-registered` immediately followed by `enabled` resolves to `enabled` instead of failing closed", async () => {
    // The retry loop must persist until the BTM database has committed.
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // post-clear
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // post-register
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" }); // committed

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "enabled",
    );
  });

  it("surfaces `not-registered` instead of throwing when the AGENT `setLoginItemSettings` throws - the boundary catch keeps Electron API errors from poisoning the renderer", async () => {
    // `snapshotLoginItemRegistration` reads primary then legacy before any
    // destructive edge - both must pass the entry guard for this test to
    // actually exercise the throw path below, rather than parking earlier.
    //
    // Isolates the AGENT (primary) clear specifically: the legacy-
    // serviceName unregister must SUCCEED here, otherwise
    // `retireLegacyLabelRegistrations`'s own failed-clear park (pinned
    // above) fires first and this test would stop proving anything about
    // the agent-side catch it names.
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    setLoginItemSettings
      .mockImplementationOnce(() => undefined) // legacy-serviceName unregister succeeds
      .mockImplementation(() => {
        throw new Error("SMAppService bridge said no");
      });

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "not-registered",
    );
    expect(getLoginItemSettings).toHaveBeenCalledTimes(2);
  });

  it("refuses the whole cycle with `removed-by-user` when the removal sentinel is set - no SMAppService mutation runs and the legacy manifest stays intact", async () => {
    // The sentinel is re-read inside the locked section, so a register that
    // queued behind an uninstall's unregister sees the removal and cannot
    // re-create the BTM login item ("Remove Traycer" must stay removed).
    writeLegacyCliManifest();
    isHostRemovedByUserMock.mockResolvedValue(true);

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "removed-by-user",
    );
    expect(setLoginItemSettings).not.toHaveBeenCalled();
    expect(getLoginItemSettings).not.toHaveBeenCalled();
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  it("refuses the cycle with `deferred-busy` when the caller's revalidation guard fails once the cycle is dequeued - no SMAppService mutation runs and the legacy manifest stays intact", async () => {
    // Recheck under the lock before bootout. The host may have picked
    // up work while queued. Removing its manifest would prevent automatic
    // restart before a replacement exists.
    writeLegacyCliManifest();
    const revalidate = vi.fn().mockResolvedValue(false);

    await expect(registerHostLoginItem(revalidate, null)).resolves.toBe(
      "deferred-busy",
    );
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(setLoginItemSettings).not.toHaveBeenCalled();
    expect(getLoginItemSettings).not.toHaveBeenCalled();
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  it("proceeds with the cycle when the revalidation guard passes", async () => {
    const revalidate = vi.fn().mockResolvedValue(true);
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" });
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" });

    await expect(registerHostLoginItem(revalidate, null)).resolves.toBe(
      "enabled",
    );
    // Re-checked adjacent to every destructive edge (the top-level entry
    // guard, then once per edge: legacy bootout, legacy clear, primary
    // bootout, primary clear, primary register, pending-revision marker
    // removal). An exact count catches a missing recheck.
    expect(revalidate).toHaveBeenCalledTimes(7);
    expect(setLoginItemSettings).toHaveBeenCalledTimes(3);
  });

  // Regression coverage for the snapshots observed on real Macs after a
  // launchctl bootout. These exercise the production snapshot -> guard ->
  // register flow, rather than a mocked guard: a label SMAppService never
  // registered reports `not-found`, which means there is no registration to
  // restore, not an unsafe unknown state that should strand the host.
  it.each([
    ["the production bootout snapshot", "enabled", "not-found", false],
    ["the staging mirror snapshot", "not-found", "enabled", true],
  ] as const)(
    "registers through %s (%s, %s, legacy manifest %s)",
    async (_name, primary, legacy, hasLegacyManifest) => {
      if (hasLegacyManifest) writeLegacyCliManifest();
      getLoginItemSettings
        .mockReturnValueOnce({ status: primary }) // snapshot: primary
        .mockReturnValueOnce({ status: legacy }); // snapshot: legacy
      // A missing primary leg has no SMAppService clear, so its next read is
      // the post-register poll. An enabled primary still has a real clear
      // and consequently a post-clear status read first.
      if (primary === "enabled") {
        getLoginItemSettings
          .mockReturnValueOnce({ status: "not-registered" }) // post-clear
          .mockReturnValueOnce({ status: "enabled" }); // post-register
      } else {
        getLoginItemSettings.mockReturnValueOnce({ status: "enabled" }); // post-register
      }

      await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
        "enabled",
      );

      // The successful agent registration is the important assertion: a
      // `not-found` snapshot must not merely avoid logging a park. It also
      // has no clear operation of its own; throwing from a nonexistent
      // service's clear must never be able to park this cycle.
      expect(
        setLoginItemSettings.mock.calls.some(
          ([options]) =>
            options.openAtLogin === true &&
            options.serviceName === "ai.traycer.host.agent.plist",
        ),
      ).toBe(true);
      expect(
        setLoginItemSettings.mock.calls.some(
          ([options]) =>
            options.openAtLogin === false &&
            options.serviceName ===
              (primary === "not-found"
                ? "ai.traycer.host.agent.plist"
                : "ai.traycer.host.plist"),
        ),
      ).toBe(false);
      expect(existsSync(legacyCliManifestPath())).toBe(false);
    },
  );

  it.each([
    ["primary", "not-supported", "enabled"],
    ["legacy", "enabled", "not-supported"],
  ] as const)(
    "registers when the %s SMAppService leg is not-supported",
    async (_leg, primary, legacy) => {
      getLoginItemSettings
        .mockReturnValueOnce({ status: primary }) // snapshot: primary
        .mockReturnValueOnce({ status: legacy }); // snapshot: legacy
      if (primary === "enabled") {
        getLoginItemSettings
          .mockReturnValueOnce({ status: "not-registered" }) // post-clear
          .mockReturnValueOnce({ status: "enabled" }); // post-register
      } else {
        getLoginItemSettings.mockReturnValueOnce({ status: "enabled" }); // post-register
      }

      await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
        "enabled",
      );
      expect(
        setLoginItemSettings.mock.calls.some(
          ([options]) =>
            options.openAtLogin === true &&
            options.serviceName === "ai.traycer.host.agent.plist",
        ),
      ).toBe(true);
      expect(
        setLoginItemSettings.mock.calls.some(
          ([options]) =>
            options.openAtLogin === false &&
            options.serviceName ===
              (primary === "not-supported"
                ? "ai.traycer.host.agent.plist"
                : "ai.traycer.host.plist"),
        ),
      ).toBe(false);
    },
  );

  it.each([
    ["primary", "not-found", "enabled"],
    ["legacy", "enabled", "not-found"],
    ["primary", "not-supported", "enabled"],
    ["legacy", "enabled", "not-supported"],
  ] as const)(
    "skips the %s missing SMAppService clear even when that clear would throw",
    async (_leg, primary, legacy) => {
      getLoginItemSettings
        .mockReturnValueOnce({ status: primary }) // snapshot: primary
        .mockReturnValueOnce({ status: legacy }); // snapshot: legacy
      if (primary === "enabled") {
        getLoginItemSettings
          .mockReturnValueOnce({ status: "enabled" }) // post-clear
          .mockReturnValueOnce({ status: "enabled" }); // post-register
      } else {
        getLoginItemSettings.mockReturnValueOnce({ status: "enabled" }); // post-register
      }
      const missingServiceName =
        primary === "not-found" || primary === "not-supported"
          ? "ai.traycer.host.agent.plist"
          : "ai.traycer.host.plist";
      setLoginItemSettings.mockImplementation((options) => {
        if (
          options.openAtLogin === false &&
          options.serviceName === missingServiceName
        ) {
          throw new Error("missing SMAppService clear must not run");
        }
      });

      await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
        "enabled",
      );
      expect(setLoginItemSettings).not.toHaveBeenCalledWith(
        expect.objectContaining({
          openAtLogin: false,
          serviceName: missingServiceName,
        }),
      );
    },
  );

  it("still parks on an unreadable primary SMAppService status", async () => {
    getLoginItemSettings
      .mockImplementationOnce(() => {
        throw new Error("SMAppService status unreadable");
      })
      .mockReturnValueOnce({ status: "enabled" }); // snapshot: legacy

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "parked",
    );
    expect(setLoginItemSettings).not.toHaveBeenCalled();
    expect(electronLog.warn).toHaveBeenLastCalledWith(
      "[host-login-item] registration parked: prior registration cannot be restored exactly",
      {
        primary: null,
        legacy: "enabled",
        legacyManifest: "absent",
      },
    );
  });

  it.each([
    ["primary", "requires-approval", "enabled"],
    ["legacy", "enabled", "requires-approval"],
  ] as const)(
    "still parks when the %s SMAppService leg requires approval",
    async (_leg, primary, legacy) => {
      getLoginItemSettings
        .mockReturnValueOnce({ status: primary }) // snapshot: primary
        .mockReturnValueOnce({ status: legacy }); // snapshot: legacy

      await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
        "parked",
      );
      expect(setLoginItemSettings).not.toHaveBeenCalled();
    },
  );
});

// Migration must prove the legacy manifest is gone before registering the
// primary label, even if removal reported success.
describe("registerHostLoginItem - legacy manifest retirement (present-manifest deadlock fix)", () => {
  it("progress: a present legacy manifest is actually retired, re-probed absent, and the real post-register status (including requires-approval) propagates", async () => {
    writeLegacyCliManifest();
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: legacy
      .mockReturnValueOnce({ status: "not-registered" }) // post-primary-clear read
      .mockReturnValueOnce({ status: "requires-approval" }); // post-register (terminal)

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "requires-approval",
    );
    expect(existsSync(legacyCliManifestPath())).toBe(false);
    expect(setLoginItemSettings.mock.calls[0]?.[0]).toMatchObject({
      openAtLogin: false,
      serviceName: "ai.traycer.host.plist",
    });
    expect(setLoginItemSettings.mock.calls[2]?.[0]).toMatchObject({
      openAtLogin: true,
      serviceName: "ai.traycer.host.agent.plist",
    });
    // `requires-approval` means registered, only the user's toggle is off -
    // it must reach the caller as the real terminal status, not read as a
    // registration failure the way an `unreadable`/`failed` park would.
  });

  it.skipIf(process.getuid?.() === 0)(
    "fail-closed: a legacy manifest removal that FAILS parks before primary registration - the second half of the original defect",
    async () => {
      writeLegacyCliManifest();
      const agentsDir = join(workHome, "Library", "LaunchAgents");
      // Readable/searchable (the probe succeeds, sees `present`) but not
      // writable, so the `rm` itself throws - distinct from the unreadable-
      // probe park, and the half of the original defect where a legacy
      // manifest that could not be removed still let the cycle register a
      // second, competing label beside it. Root bypasses the write bit, so
      // this fixture is meaningless under root - skip it there, exactly like
      // the unreadable-directory tests in this file already do.
      chmodSync(agentsDir, 0o500);
      try {
        getLoginItemSettings
          .mockReturnValueOnce({ status: "enabled" }) // snapshot: primary
          .mockReturnValueOnce({ status: "enabled" }) // snapshot: legacy
          .mockReturnValue({ status: "not-registered" });

        await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
          "deferred-busy",
        );
        expect(setLoginItemSettings).not.toHaveBeenCalled();
      } finally {
        chmodSync(agentsDir, 0o755);
      }
      expect(existsSync(legacyCliManifestPath())).toBe(true);
    },
  );

  it("fail-closed: a manifest that reappears immediately after removal never reaches primary registration", async () => {
    writeLegacyCliManifest();
    // Arms the ONE `rm` call this cycle makes: right after it genuinely
    // deletes the manifest, something else (a concurrent CLI install, a
    // race with the launch repair) writes it straight back. The positive
    // re-probe after removal must catch this - `rm(force)` alone cannot
    // distinguish "removed it" from "there was nothing there", so a removal
    // that reports success is not proof the machine is actually clean.
    rmHook.afterRemoveRecreate = () => {
      writeFileSync(legacyCliManifestPath(), "<plist reappeared/>", "utf8");
    };
    getLoginItemSettings
      .mockReturnValueOnce({ status: "enabled" }) // snapshot: primary
      .mockReturnValueOnce({ status: "enabled" }) // snapshot: legacy
      .mockReturnValue({ status: "not-registered" });

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "deferred-busy",
    );
    expect(setLoginItemSettings).not.toHaveBeenCalled();
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  it("a park BEFORE the first mutation reports `parked`, never the prior primary status and never `deferred-busy`", async () => {
    // The warning records the prior state for diagnosis. Returning it
    // could make a parked cycle look successful.
    getLoginItemSettings
      .mockReturnValueOnce({ status: "requires-approval" }) // snapshot: primary - disqualifying
      .mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "parked",
    );
    expect(setLoginItemSettings).not.toHaveBeenCalled();
    expect(electronLog.warn).toHaveBeenLastCalledWith(
      "[host-login-item] registration parked: prior registration cannot be restored exactly",
      {
        primary: "requires-approval",
        legacy: "not-registered",
        legacyManifest: "absent",
      },
    );
  });
});

describe("hostLoginItemRemoved", () => {
  const read = (status: string | undefined): LoginItemSettings => ({ status });

  it.each([
    ["enabled", "not-registered", "not-found", true],
    ["enabled", "not-registered", "not-registered", true],
    ["not-registered", "not-registered", "not-found", true],
    // This build saw the record before, so its absence now is an answer.
    ["enabled", "not-found", "not-found", true],
    ["requires-approval", "not-found", "not-found", true],
    // It never saw one: the record can belong to an earlier build.
    ["not-found", "not-found", "not-found", false],
    ["not-registered", "not-found", "not-found", false],
    ["not-supported", "not-supported", "not-supported", false],
    ["enabled", "enabled", "not-found", false],
    ["enabled", "requires-approval", "not-found", false],
    ["enabled", "not-registered", "enabled", false],
    ["enabled", undefined, "not-found", false],
    ["enabled", "not-registered", undefined, false],
  ] as const)(
    "before %s, now %s with the legacy label %s: %s",
    (before, primary, legacy, removed) => {
      getLoginItemSettings
        .mockReturnValueOnce(read(primary))
        .mockReturnValueOnce(read(legacy));
      expect(hostLoginItemRemoved(before)).toBe(removed);
    },
  );

  it("is not proven when macOS cannot be asked", () => {
    getLoginItemSettings.mockImplementation(() => {
      throw new Error("login items unavailable");
    });
    expect(hostLoginItemRemoved("enabled")).toBe(false);
  });
});

// Bootout and SMAppService clears leave the raw RunAtLoad plist on disk,
// where it can restart the host at login. Both paths must prove removal.
// Off Darwin each bootout checks authority before returning. With two
// clearable labels, the guards run in order for agent and legacy bootouts,
// primary and legacy clears, then removal of a present, readable manifest.
describe("unregisterHostLoginItemGuarded - CLI LaunchAgent manifest retirement (register/unregister symmetry)", () => {
  function countingRevalidator(
    trueForFirstNCalls: number,
  ): () => Promise<boolean> {
    let calls = 0;
    return async () => {
      calls += 1;
      return calls <= trueForFirstNCalls;
    };
  }

  it("happy path: a present manifest is genuinely removed and unregister reports true", async () => {
    writeLegacyCliManifest();
    getLoginItemSettings.mockReturnValue({ status: "not-registered" });

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(true);

    expect(existsSync(legacyCliManifestPath())).toBe(false);
    expect(setLoginItemSettings).toHaveBeenCalledTimes(2);
    expect(setLoginItemSettings.mock.calls[0]?.[0]).toMatchObject({
      openAtLogin: false,
      serviceName: "ai.traycer.host.agent.plist",
    });
    expect(setLoginItemSettings.mock.calls[1]?.[0]).toMatchObject({
      openAtLogin: false,
      serviceName: "ai.traycer.host.plist",
    });
  });

  it("`deferred`: the guard refusing mid-teardown (at the manifest step specifically) reports false and does not claim teardown succeeded", async () => {
    writeLegacyCliManifest();
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" })
      .mockReturnValueOnce({ status: "not-registered" });

    // True for calls 1-4 (both bootouts, both clears), false on call 5 -
    // which lands inside `removeCliLabelManifest`'s own `mutationAllowed`
    // check, since the manifest is present and readable.
    await expect(
      unregisterHostLoginItemGuarded(countingRevalidator(4), true),
    ).resolves.toBe(false);

    // Even after both clears, a surviving plist makes teardown incomplete.
    expect(setLoginItemSettings).toHaveBeenCalledTimes(2);
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  it.skipIf(process.getuid?.() === 0)(
    "`failed`: a manifest removal that errors reports false and leaves the manifest in place",
    async () => {
      writeLegacyCliManifest();
      const agentsDir = join(workHome, "Library", "LaunchAgents");
      // Readable/searchable (probe sees `present`) but not writable, so `rm`
      // itself throws - mirrors the register-side "removal FAILS" fixture.
      // Root bypasses the write bit, so this fixture is meaningless under
      // root - skip it there, exactly like the unreadable-directory tests in
      // this file already do.
      chmodSync(agentsDir, 0o500);
      try {
        getLoginItemSettings
          .mockReturnValueOnce({ status: "not-registered" })
          .mockReturnValueOnce({ status: "not-registered" });

        await expect(
          unregisterHostLoginItemGuarded(async () => true, true),
        ).resolves.toBe(false);
      } finally {
        chmodSync(agentsDir, 0o755);
      }
      expect(existsSync(legacyCliManifestPath())).toBe(true);
      // Both clears still ran - the manifest step is last, and a failure
      // there does not retroactively undo the two clears that already
      // committed. `false` is what tells the caller teardown is incomplete.
      expect(setLoginItemSettings).toHaveBeenCalledTimes(2);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "`unreadable` probe: an unreadable LaunchAgents directory parks at the FIRST guard, before any bootout or clear",
    async () => {
      writeLegacyCliManifest();
      const agentsDir = join(workHome, "Library", "LaunchAgents");
      // Without the search bit, access fails with EACCES instead of ENOENT.
      // The removal guard rejects that snapshot before any mutation.
      chmodSync(agentsDir, 0o600);
      try {
        getLoginItemSettings
          .mockReturnValueOnce({ status: "not-registered" })
          .mockReturnValueOnce({ status: "not-registered" });

        await expect(
          unregisterHostLoginItemGuarded(async () => true, true),
        ).resolves.toBe(false);
        expect(setLoginItemSettings).not.toHaveBeenCalled();
      } finally {
        chmodSync(agentsDir, 0o755);
      }
    },
  );

  it("reappeared: a manifest that comes back immediately after removal reports false, not a false success", async () => {
    writeLegacyCliManifest();
    // Arms the ONE `rm` call this cycle makes, same fixture the register
    // side's reappeared test uses.
    rmHook.afterRemoveRecreate = () => {
      writeFileSync(legacyCliManifestPath(), "<plist reappeared/>", "utf8");
    };
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" })
      .mockReturnValueOnce({ status: "not-registered" });

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(false);

    expect(existsSync(legacyCliManifestPath())).toBe(true);
    expect(setLoginItemSettings).toHaveBeenCalledTimes(2);
  });

  it("absent: a clean machine with no manifest still succeeds - the fix must not turn a clean machine into a park", async () => {
    getLoginItemSettings.mockReturnValue({ status: "not-registered" });

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(true);

    expect(existsSync(legacyCliManifestPath())).toBe(false);
    expect(setLoginItemSettings).toHaveBeenCalledTimes(2);
  });

  // `false` from `setLoginItemSettingsWithGuard` means the Electron call
  // THREW - a failed teardown, not a clean "nothing was registered". The
  // fix this pair pins: neither clear may report "torn down" over a throw
  // it never observed succeeding, and a failed primary clear must not go on
  // to attempt the legacy clear or manifest removal as if it had.
  it("primary clear throws: reports false rather than success, and never reaches the legacy clear or manifest removal", async () => {
    writeLegacyCliManifest();
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    setLoginItemSettings.mockImplementationOnce(() => {
      throw new Error("SMAppService bridge said no (primary clear)");
    });

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(false);

    expect(setLoginItemSettings).toHaveBeenCalledTimes(1);
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  it("legacy clear throws after a successful primary clear: reports false and leaves the manifest in place", async () => {
    writeLegacyCliManifest();
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    setLoginItemSettings
      .mockImplementationOnce(() => undefined) // primary clear succeeds
      .mockImplementationOnce(() => {
        throw new Error("SMAppService bridge said no (legacy clear)");
      });

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(false);

    expect(setLoginItemSettings).toHaveBeenCalledTimes(2);
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });
});

describe("runLaunchctlBootout", () => {
  // The BTM-clearing side effect happens server-side in launchd as
  // soon as the bootout RPC is received — exit code is the signal
  // that tells us whether the RPC was actually issued, but the
  // mutation has already taken place by the time launchctl returns.
  // These tests pin the argv shape, the exit-code classification
  // (success / "not loaded" no-op / unexpected failure), and the
  // failure-mode safety net (timeout kill, error event).
  //
  // Registration can proceed after an unconfirmed bootout. Uninstall must
  // fail because BTM may still hold the registration.

  it("invokes `/bin/launchctl bootout <target>` (never `--wait`, a usage error on macOS 15) with `stdio: ignore` so output never leaks into the Electron main process", async () => {
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireExit();
    });

    await runLaunchctlBootout("gui/501/ai.traycer.host.staging", spawnFn);

    expect(spawnFn).toHaveBeenCalledOnce();
    expect(spawnFn.mock.calls[0]?.[0]).toBe("/bin/launchctl");
    expect(spawnFn.mock.calls[0]?.[1]).toEqual([
      "bootout",
      "gui/501/ai.traycer.host.staging",
    ]);
    expect(spawnFn.mock.calls[0]?.[2]).toEqual({ stdio: "ignore" });
  });

  it("resolves true once launchd reports the job gone, polling while it is still draining", async () => {
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireExit();
    });
    let prints = 0;
    overrideAgentPrintRunnerForTests(async () => {
      prints += 1;
      // Still draining on the first two polls, gone on the third.
      return prints >= 3
        ? agentJobNotFoundPrintResult()
        : agentJobLoadedPrintResult();
    });

    await expect(
      runLaunchctlBootout("gui/501/test.label", spawnFn),
    ).resolves.toBe(true);
    expect(prints).toBe(3);
    expect(fake.killCalls).toHaveLength(0);
  });

  it("treats exit codes 3 / 5 / 113 as 'not loaded' no-ops and resolves true without polling — clean-machine bootout has nothing to clear and that's success", async () => {
    let prints = 0;
    overrideAgentPrintRunnerForTests(async () => {
      prints += 1;
      return agentJobLoadedPrintResult();
    });
    for (const code of [3, 5, 113]) {
      const fake = makeFakeChild();
      const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
      queueMicrotask(() => {
        fake.child.emit("exit", code, null);
      });

      await expect(
        runLaunchctlBootout("gui/501/test.label", spawnFn),
      ).resolves.toBe(true);
    }
    expect(prints).toBe(0);
  });

  // The job is only provably gone when launchd says so: a probe that cannot
  // tell (spawn failure, timeout, unrecognised output) is not an answer, and
  // a register or teardown must not proceed over it.
  it("fails closed when the probe cannot tell whether the job is gone", async () => {
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireExit();
    });
    overrideAgentPrintRunnerForTests(async () => ({
      exitCode: -1,
      stdout: "",
      stderr: "",
      timedOut: false,
      spawnFailed: true,
      signal: null,
    }));

    await expect(
      runLaunchctlBootout("gui/501/test.label", spawnFn),
    ).resolves.toBe(false);
  });

  it("fails closed when the probe itself throws", async () => {
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireExit();
    });
    overrideAgentPrintRunnerForTests(async () => {
      throw new Error("launchctl gone");
    });

    await expect(
      runLaunchctlBootout("gui/501/test.label", spawnFn),
    ).resolves.toBe(false);
  });

  it("resolves false when the job is still loaded at the deadline, never later than the one budget", async () => {
    vi.useFakeTimers();
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireExit();
    });
    overrideAgentPrintRunnerForTests(async () => agentJobLoadedPrintResult());
    const started = Date.now();

    const promise = runLaunchctlBootout("gui/501/test.label", spawnFn);
    let settled = false;
    void promise.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(promise).resolves.toBe(false);
    expect(Date.now() - started).toBe(LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS);
  });

  it("holds the one budget under slow calls: each probe is capped to what is left", async () => {
    vi.useFakeTimers();
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireExit();
    });
    const caps: number[] = [];
    overrideAgentPrintRunnerForTests(async (_target, timeoutMs) => {
      caps.push(timeoutMs);
      // Each probe takes its whole cap, as a wedged launchctl would.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, timeoutMs);
      });
      return {
        exitCode: -1,
        stdout: "",
        stderr: "",
        timedOut: true,
        spawnFailed: false,
        signal: "SIGTERM",
      };
    });
    const started = Date.now();

    const promise = runLaunchctlBootout("gui/501/test.label", spawnFn);
    await vi.advanceTimersByTimeAsync(LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS);

    await expect(promise).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThanOrEqual(
      LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS,
    );
    expect(caps.length).toBeGreaterThan(0);
    for (const cap of caps) {
      expect(cap).toBeLessThanOrEqual(LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS);
    }
  });

  it("caps a probe to the budget left after a slow bootout", async () => {
    vi.useFakeTimers();
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    const caps: number[] = [];
    overrideAgentPrintRunnerForTests(async (_target, timeoutMs) => {
      caps.push(timeoutMs);
      return agentJobNotFoundPrintResult();
    });

    const promise = runLaunchctlBootout("gui/501/test.label", spawnFn);
    await vi.advanceTimersByTimeAsync(
      LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS - 1_000,
    );
    fake.fireExit();

    await expect(promise).resolves.toBe(true);
    expect(caps).toEqual([1_000]);
  });

  // Node treats a timeout of 0 as no timeout, so a probe must never be given
  // the remainder when the clock can tick to the deadline between the check
  // that admits it and the read that sizes it.
  it("never gives a probe a zero cap when the clock reaches the deadline between two reads", async () => {
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireExit();
    });
    const caps: number[] = [];
    overrideAgentPrintRunnerForTests(async (_target, timeoutMs) => {
      caps.push(timeoutMs);
      return agentJobLoadedPrintResult();
    });
    // Reads: the deadline, the bootout's admission, the probe's admission
    // (1 ms left), then the deadline itself on every later read.
    const reads = [0, 0, LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS - 1];
    const now = vi.spyOn(Date, "now").mockImplementation(() => {
      return reads.shift() ?? LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS;
    });
    try {
      await expect(
        runLaunchctlBootout("gui/501/test.label", spawnFn),
      ).resolves.toBe(false);
    } finally {
      now.mockRestore();
    }

    expect(caps).toEqual([1]);
  });

  // The bootout is the only launchd mutation. The wait after it only reads, so
  // an authority lost during the wait has nothing further to stop, and no
  // second bootout edge exists to run without a fresh authority check.
  it("issues exactly one bootout, even when the wait outlasts the caller's authority", async () => {
    vi.useFakeTimers();
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireExit();
    });
    overrideAgentPrintRunnerForTests(async () => agentJobLoadedPrintResult());

    const promise = runLaunchctlBootout("gui/501/test.label", spawnFn);
    await vi.advanceTimersByTimeAsync(LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS);

    await expect(promise).resolves.toBe(false);
    expect(spawnFn).toHaveBeenCalledOnce();
  });

  it("resolves false on an unexpected exit code — the BTM entry may still be present", async () => {
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.child.emit("exit", 1, null);
    });

    await expect(
      runLaunchctlBootout("gui/501/test.label", spawnFn),
    ).resolves.toBe(false);
  });

  it("resolves false (never throws) when the child emits an error event — degrades to a bootout-failed verdict rather than failing the register cycle", async () => {
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);
    queueMicrotask(() => {
      fake.fireError(new Error("ENOENT"));
    });

    await expect(
      runLaunchctlBootout("gui/501/test.label", spawnFn),
    ).resolves.toBe(false);
  });

  it("kills the child with SIGTERM once the timeout elapses and resolves false — a wedged launchctl cannot hold the register cycle hostage", async () => {
    vi.useFakeTimers();
    const fake = makeFakeChild();
    const spawnFn = vi.fn().mockReturnValueOnce(fake.child);

    const promise = runLaunchctlBootout("gui/501/test.label", spawnFn);
    // Advance to the derived bootout-and-drain bound; the child never fires
    // exit or error, so only the setTimeout path can resolve us. Just before
    // it the drain is still being waited on.
    await vi.advanceTimersByTimeAsync(LAUNCHCTL_BOOTOUT_WAIT_TIMEOUT_MS - 1);
    expect(fake.killCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);

    await expect(promise).resolves.toBe(false);
    expect(fake.killCalls).toContain("SIGTERM");
  });
});

describe("readHostLoginItemStatus", () => {
  it("requires explicit approval evidence for both labels before a Start", () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "enabled" })
      .mockReturnValueOnce({ status: "requires-approval" });
    expect(readHostStartLoginItemStatus()).toBe("requires-approval");
    getLoginItemSettings
      .mockReturnValueOnce({ status: "enabled" })
      .mockReturnValueOnce({ status: "unexpected" });
    expect(readHostStartLoginItemStatus()).toBeNull();
    getLoginItemSettings
      .mockReturnValueOnce({ status: "enabled" })
      .mockReturnValueOnce({ status: "not-found" });
    expect(readHostStartLoginItemStatus()).toBe("enabled");
  });

  it("does not mutate registration state", () => {
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" });

    expect(readHostLoginItemStatus()).toBe("enabled");
    expect(setLoginItemSettings).not.toHaveBeenCalled();
  });

  it("returns `not-registered` instead of propagating when `getLoginItemSettings` throws", () => {
    getLoginItemSettings.mockImplementationOnce(() => {
      throw new Error("BTM database is sad");
    });

    expect(readHostLoginItemStatus()).toBe("not-registered");
  });
});

// `readHostLaunchdJobs` answers whether launchd has a job under EITHER host
// label. The login item's status cannot: it reads the BTM record, and a
// `launchctl bootout` of the agent unloads the job while the record still
// reads `enabled` - the state that sent the app's Restart to the CLI, whose
// relaunch then had no loaded label to start (in-app field report). Only a
// definite not-found from BOTH labels is `neither-loaded`; an unanswerable
// label is `indeterminate`, and callers act on `neither-loaded` alone.
describe("readHostLaunchdJobs", () => {
  // The labels the mocked "production" config yields, as the neighbouring
  // suites spell them.
  const HOST_AGENT_LABEL = "ai.traycer.host.agent";
  const CLI_HOST_LABEL = "ai.traycer.host";
  const uid = process.getuid?.() ?? 0;
  const agentTarget = `gui/${uid}/${HOST_AGENT_LABEL}`;
  const cliTarget = `gui/${uid}/${CLI_HOST_LABEL}`;

  function printResult(fields: {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly timedOut: boolean;
    readonly spawnFailed: boolean;
  }): ProbeCommandResult {
    return { ...fields, signal: null };
  }

  const notFound = printResult({
    exitCode: 113,
    stdout: "",
    stderr:
      'Could not find service "ai.traycer.host" in domain for user gui: 501\n',
    timedOut: false,
    spawnFailed: false,
  });

  function loaded(stdout: string): ProbeCommandResult {
    return printResult({
      exitCode: 0,
      stdout,
      stderr: "",
      timedOut: false,
      spawnFailed: false,
    });
  }

  // Every way a print can fail to be an ANSWER. None may read as "absent".
  const spawnFailed = printResult({
    exitCode: -1,
    stdout: "",
    stderr: "",
    timedOut: false,
    spawnFailed: true,
  });
  const timedOut = printResult({
    exitCode: -1,
    stdout: "",
    stderr: "",
    timedOut: true,
    spawnFailed: false,
  });
  const permissionDenied = printResult({
    exitCode: 1,
    stdout: "",
    stderr: "Operation not permitted\n",
    timedOut: false,
    spawnFailed: false,
  });
  const unrecognizedExit = printResult({
    exitCode: 5,
    stdout: "",
    stderr: "Could not kickstart service: 5",
    timedOut: false,
    spawnFailed: false,
  });

  let printRunner: Mock<(target: string) => Promise<ProbeCommandResult>>;

  // Answers per label and records every target, so a test states which label
  // answered what and asserts which labels were asked about, in order.
  function stagePrints(answers: {
    readonly agent: ProbeCommandResult | Error;
    readonly cli: ProbeCommandResult | Error;
  }): void {
    printRunner.mockImplementation(async (target) => {
      const answer = target.endsWith(`/${HOST_AGENT_LABEL}`)
        ? answers.agent
        : answers.cli;
      if (answer instanceof Error) throw answer;
      return answer;
    });
  }

  function printedTargets(): readonly string[] {
    return printRunner.mock.calls.map((call) => call[0]);
  }

  // Same convention as the neighbouring launchd-probe suites: the runner is
  // always stubbed so the suite never reads the developer's real launchd
  // domain.
  beforeEach(() => {
    printRunner = vi.fn<(target: string) => Promise<ProbeCommandResult>>(
      async () => notFound,
    );
    overrideAgentPrintRunnerForTests(printRunner);
  });

  afterEach(() => {
    overrideAgentPrintRunnerForTests(null);
  });

  it("is `neither-loaded` when launchd answers not-found for both labels, having asked about the agent label first", async () => {
    stagePrints({ agent: notFound, cli: notFound });

    await expect(readHostLaunchdJobs()).resolves.toBe("neither-loaded");

    expect(printedTargets()).toEqual([agentTarget, cliTarget]);
  });

  // A print that succeeds is a job launchd found, whatever it says about the
  // job's state: a job that is loaded but idle or waiting is still loaded.
  it.each([
    ["no output", ""],
    ["an idle job", "\tstate = waiting\n\tpath = /some/path\n"],
    ["a running job", "\tstate = running\n\tpid = 4242\n"],
  ] as const)(
    "is `loaded` as soon as the agent label prints successfully (%s), without asking about the CLI label",
    async (_name, stdout) => {
      stagePrints({ agent: loaded(stdout), cli: notFound });

      await expect(readHostLaunchdJobs()).resolves.toBe("loaded");

      expect(printedTargets()).toEqual([agentTarget]);
    },
  );

  it("is `loaded` when the agent label is not-found and the CLI label prints successfully", async () => {
    stagePrints({
      agent: notFound,
      cli: loaded("\tstate = waiting\n"),
    });

    await expect(readHostLaunchdJobs()).resolves.toBe("loaded");

    expect(printedTargets()).toEqual([agentTarget, cliTarget]);
  });

  // A loaded label settles it: the other label being unanswerable leaves no
  // question about whether launchd has SOME job.
  it.each([
    ["a spawn failure", spawnFailed],
    ["a timeout", timedOut],
  ] as const)(
    "is `loaded`, not `indeterminate`, when the agent label's print is %s but the CLI label is loaded",
    async (_name, agentAnswer) => {
      stagePrints({ agent: agentAnswer, cli: loaded("") });

      await expect(readHostLaunchdJobs()).resolves.toBe("loaded");
    },
  );

  it.each([
    ["a spawn failure", spawnFailed],
    ["a timeout", timedOut],
  ] as const)(
    "is `indeterminate` when the agent label's print is %s and the CLI label is not-found, and still asks about both",
    async (_name, agentAnswer) => {
      stagePrints({ agent: agentAnswer, cli: notFound });

      await expect(readHostLaunchdJobs()).resolves.toBe("indeterminate");

      expect(printedTargets()).toEqual([agentTarget, cliTarget]);
    },
  );

  it.each([
    ["a permission refusal", permissionDenied],
    ["a non-zero exit with unrecognized output", unrecognizedExit],
    ["a spawn failure", spawnFailed],
    ["a timeout", timedOut],
  ] as const)(
    "is `indeterminate` when the agent label is not-found and the CLI label's print is %s",
    async (_name, cliAnswer) => {
      stagePrints({ agent: notFound, cli: cliAnswer });

      await expect(readHostLaunchdJobs()).resolves.toBe("indeterminate");
    },
  );

  it("is `indeterminate` when the print runner itself rejects for the agent label and the CLI label is not-found", async () => {
    stagePrints({
      agent: new Error("spawn EAGAIN"),
      cli: notFound,
    });

    await expect(readHostLaunchdJobs()).resolves.toBe("indeterminate");
    expect(printedTargets()).toEqual([agentTarget, cliTarget]);
  });

  it("is `indeterminate` when the print runner itself rejects for the CLI label and the agent label is not-found", async () => {
    stagePrints({
      agent: notFound,
      cli: new Error("spawn EAGAIN"),
    });

    await expect(readHostLaunchdJobs()).resolves.toBe("indeterminate");
  });
});

// `readParkedRegistrationTakeover` decides whether a parked register cycle
// can be finished by the CLI-owned LaunchAgent (`host service install
// --takeover`) instead of failing. Five gates, in order, every refusal
// naming which one fired:
//
//   1. primary label manageable by SMAppService (not not-found/not-supported,
//      or unreadable) -> `primary-manageable`, no further reads at all.
//   2. legacy label IS a BTM registration (enabled/requires-approval/
//      unreadable) -> `legacy-registered`.
//   3. the raw CLI manifest could not be probed -> `manifest-unreadable`
//      (present AND absent both pass this gate).
//   4. either label has a live launchd job (a pid, or `state = running`) or
//      an unanswerable print -> `job-running` / `job-indeterminate`.
//   5. otherwise takeover, naming the primary status.
//
// The job probe is shared with the retirement gate's `runAgentPrint` seam
// (`overrideAgentPrintRunnerForTests`) and checks HOST_AGENT_LABEL
// (`ai.traycer.host.agent`) before CLI_HOST_LABEL (`ai.traycer.host`).
describe("readParkedRegistrationTakeover", () => {
  const HOST_AGENT_LABEL = "ai.traycer.host.agent";

  function agentPrintTarget(target: string): "agent" | "cli" {
    return target.endsWith(`/${HOST_AGENT_LABEL}`) ? "agent" : "cli";
  }

  function notLoadedPrintResult() {
    return {
      exitCode: 113,
      stdout: "",
      stderr: "Could not find specified service\n",
      timedOut: false,
      spawnFailed: false,
      signal: null,
    };
  }

  function observedPrintResult(fields: readonly string[]) {
    return {
      exitCode: 0,
      stdout: [
        "gui/501/some.label = {",
        ...fields.map((field) => `\t${field}`),
        "}",
        "",
      ].join("\n"),
      stderr: "",
      timedOut: false,
      spawnFailed: false,
      signal: null,
    };
  }

  // Every test installs its own print stub (or relies on the default
  // "not loaded" stub below) so the suite never reads the developer's real
  // launchd domain, mirroring the `retireCompetingCliRegistrationAtLaunch`
  // convention above.
  let printRunner: Mock<(target: string) => Promise<ProbeCommandResult>>;

  beforeEach(() => {
    printRunner = vi.fn<(target: string) => Promise<ProbeCommandResult>>(
      async () => notLoadedPrintResult(),
    );
    overrideAgentPrintRunnerForTests(printRunner);
  });

  afterEach(() => {
    overrideAgentPrintRunnerForTests(null);
  });

  it("(not-found, not-found, manifest absent, both labels absent) is a takeover", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-found" }); // legacy

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "takeover",
      status: "not-found",
    });
    expect(getLoginItemSettings).toHaveBeenCalledTimes(2);
    expect(printRunner).toHaveBeenCalledTimes(2);
  });

  it("(not-supported, not-registered, manifest present, jobs absent) is a takeover", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-supported" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    writeLegacyCliManifest();

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "takeover",
      status: "not-supported",
    });
  });

  // A label that IS loaded but carries neither a pid nor a `running` job
  // state is "none" for this purpose - `runAgentPrint` returning `observed`
  // does not by itself prove a live process.
  it("is a takeover when a label is observed but has no pid and its job state is not running", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async () =>
      observedPrintResult(["state = waiting", "path = /some/path"]),
    );

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "takeover",
      status: "not-found",
    });
    expect(printRunner).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["not-registered", { status: "not-registered" }],
    ["enabled", { status: "enabled" }],
  ] as const)(
    "primary %s is no-takeover/primary-manageable, and reads nothing else",
    async (_label, settings) => {
      getLoginItemSettings.mockReturnValueOnce(settings);

      await expect(readParkedRegistrationTakeover()).resolves.toEqual({
        kind: "no-takeover",
        reason: "primary-manageable",
      });
      expect(getLoginItemSettings).toHaveBeenCalledTimes(1);
      expect(printRunner).not.toHaveBeenCalled();
    },
  );

  it("a throwing primary read is no-takeover/primary-manageable, and reads nothing else", async () => {
    getLoginItemSettings.mockImplementationOnce(() => {
      throw new Error("BTM database is sad");
    });

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "no-takeover",
      reason: "primary-manageable",
    });
    expect(getLoginItemSettings).toHaveBeenCalledTimes(1);
    expect(printRunner).not.toHaveBeenCalled();
  });

  it.each([
    ["enabled", { status: "enabled" }],
    ["requires-approval", { status: "requires-approval" }],
  ] as const)(
    "(not-found, legacy %s) is no-takeover/legacy-registered, and never prints",
    async (_label, legacySettings) => {
      getLoginItemSettings
        .mockReturnValueOnce({ status: "not-found" }) // primary
        .mockReturnValueOnce(legacySettings); // legacy

      await expect(readParkedRegistrationTakeover()).resolves.toEqual({
        kind: "no-takeover",
        reason: "legacy-registered",
      });
      expect(printRunner).not.toHaveBeenCalled();
    },
  );

  it("(not-found, then a throwing legacy read) is no-takeover/legacy-registered, and never prints", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockImplementationOnce(() => {
        throw new Error("BTM database is sad");
      }); // legacy

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "no-takeover",
      reason: "legacy-registered",
    });
    expect(printRunner).not.toHaveBeenCalled();
  });

  // Root ignores file mode bits, so the probe would succeed and this would
  // assert the wrong branch (same convention as the register-cycle tests
  // above).
  it.skipIf(process.getuid?.() === 0)(
    "an unreadable CLI manifest directory is no-takeover/manifest-unreadable",
    async () => {
      getLoginItemSettings
        .mockReturnValueOnce({ status: "not-found" }) // primary
        .mockReturnValueOnce({ status: "not-registered" }); // legacy
      const agentsDir = join(workHome, "Library", "LaunchAgents");
      mkdirSync(agentsDir, { recursive: true });
      // Drops the SEARCH (execute) bit, so `access()` on the known filename
      // fails EACCES rather than ENOENT - the probe's unreadable branch.
      chmodSync(agentsDir, 0o600);
      try {
        await expect(readParkedRegistrationTakeover()).resolves.toEqual({
          kind: "no-takeover",
          reason: "manifest-unreadable",
        });
      } finally {
        chmodSync(agentsDir, 0o755);
      }
      expect(printRunner).not.toHaveBeenCalled();
    },
  );

  it("a pid on the agent label is no-takeover/job-running, and the CLI label is never even probed", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async (target: string) =>
      agentPrintTarget(target) === "agent"
        ? observedPrintResult(["state = running", "pid = 123"])
        : notLoadedPrintResult(),
    );

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "no-takeover",
      reason: "job-running",
    });
    expect(printRunner).toHaveBeenCalledTimes(1);
  });

  it("a running job state on the CLI label (agent label absent) is no-takeover/job-running", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async (target: string) =>
      agentPrintTarget(target) === "agent"
        ? notLoadedPrintResult()
        : observedPrintResult(["state = running"]),
    );

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "no-takeover",
      reason: "job-running",
    });
    expect(printRunner).toHaveBeenCalledTimes(2);
  });

  // `pid = 0` is launchd's idle-job marker, not a live process: the shared
  // parser still reports it as `observed` (it is a finite number), so a
  // reader that treated ANY observed pid as running would park every boot
  // cycle on a job with nothing left to interrupt. Only a positive pid or an
  // explicit `running` job state may call it live - see
  // `probeLaunchdJobProcess` in `host-login-item.ts`.
  it("a `pid = 0` line with no running state on the agent label is an idle job: the CLI label is probed next and the verdict is takeover", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async (target: string) =>
      agentPrintTarget(target) === "agent"
        ? observedPrintResult(["state = waiting", "pid = 0"])
        : notLoadedPrintResult(),
    );

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "takeover",
      status: "not-found",
    });
    expect(printRunner).toHaveBeenCalledTimes(2);
  });

  it("a `pid = 0` line with no running state on the CLI label (agent label absent) is an idle job, and the verdict is takeover", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async (target: string) =>
      agentPrintTarget(target) === "agent"
        ? notLoadedPrintResult()
        : observedPrintResult(["state = waiting", "pid = 0"]),
    );

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "takeover",
      status: "not-found",
    });
    expect(printRunner).toHaveBeenCalledTimes(2);
  });

  it("an exit-0 print with no recognizable job fields (indeterminate ownership) is no-takeover/job-indeterminate, not an idle job", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async () =>
      observedPrintResult(["some unknown field = value"]),
    );

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "no-takeover",
      reason: "job-indeterminate",
    });
    // An indeterminate agent result stops takeover before the CLI probe.
    expect(printRunner).toHaveBeenCalledTimes(1);
  });

  it("a spawn-failed print is no-takeover/job-indeterminate", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async () => ({
      exitCode: -1,
      stdout: "",
      stderr: "",
      timedOut: false,
      spawnFailed: true,
      signal: null,
    }));

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "no-takeover",
      reason: "job-indeterminate",
    });
  });

  it("a timed-out print is no-takeover/job-indeterminate", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async () => ({
      exitCode: -1,
      stdout: "",
      stderr: "",
      timedOut: true,
      spawnFailed: false,
      signal: null,
    }));

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "no-takeover",
      reason: "job-indeterminate",
    });
  });

  it("a non-zero exit whose output is not a not-found message is no-takeover/job-indeterminate", async () => {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-found" }) // primary
      .mockReturnValueOnce({ status: "not-registered" }); // legacy
    printRunner.mockImplementation(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "some unrecognized launchctl failure\n",
      timedOut: false,
      spawnFailed: false,
      signal: null,
    }));

    await expect(readParkedRegistrationTakeover()).resolves.toEqual({
      kind: "no-takeover",
      reason: "job-indeterminate",
    });
  });
});

// When host activity is busy or indeterminate, desktop-install-cloud.js
// leaves pending-login-item-revision.json for ensure to retry at idle
// (see getHostFsLayout). Keep the marker until registration is enabled.
describe("registerHostLoginItem - pending LaunchAgent revision marker", () => {
  it("clears the marker when the register cycle ends enabled", async () => {
    writePendingRevisionMarker();
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" });
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" });

    const status = await registerHostLoginItem(undefined, null);

    expect(status).toBe("enabled");
    expect(existsSync(pendingRevisionMarkerPath())).toBe(false);
  });

  it("leaves the marker in place when the register cycle ends requires-approval", async () => {
    writePendingRevisionMarker();
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" });
    getLoginItemSettings.mockReturnValueOnce({ status: "requires-approval" });

    const status = await registerHostLoginItem(undefined, null);

    expect(status).toBe("requires-approval");
    expect(existsSync(pendingRevisionMarkerPath())).toBe(true);
  });
  it("is a no-op when no marker was ever written", async () => {
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" });
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" });

    const status = await registerHostLoginItem(undefined, null);

    expect(status).toBe("enabled");
    expect(existsSync(pendingRevisionMarkerPath())).toBe(false);
  });
});

// `enabled` is BTM's record of the login item, not launchd's job. On macOS 27
// smd refused a register ("rejected by BTM: invalid record generation") while
// the status kept reading `enabled` and neither Electron call threw, so
// launchd held nothing under the agent label and no host ever started. The
// cycle's tail therefore asks launchd (`launchctl print gui/<uid>/<label>`)
// once the status settles `enabled`: a not-found that outlasts the 2 s window
// is a failed register (and leaves the pending-revision marker for a later
// cycle), while a print that cannot answer is not absence and keeps `enabled`.
describe("registerHostLoginItem - launchd job check after an enabled register", () => {
  const HOST_AGENT_LABEL = "ai.traycer.host.agent";
  // The uid is pinned below so the target is the same on every machine.
  const agentTarget = `gui/501/${HOST_AGENT_LABEL}`;
  const originalGetuid = Object.getOwnPropertyDescriptor(process, "getuid");

  // launchctl's own not-found answer: non-zero exit plus a not-found
  // signature, which the shared classifier reads as `absent`.
  const notFound: ProbeCommandResult = {
    exitCode: 113,
    stdout: "",
    stderr: `Could not find service "${HOST_AGENT_LABEL}" in domain for user gui: 501\n`,
    timedOut: false,
    spawnFailed: false,
    signal: null,
  };

  // Every way a print can fail to be an ANSWER; none may read as "absent".
  const spawnFailed: ProbeCommandResult = {
    exitCode: -1,
    stdout: "",
    stderr: "",
    timedOut: false,
    spawnFailed: true,
    signal: null,
  };
  const timedOut: ProbeCommandResult = {
    exitCode: -1,
    stdout: "",
    stderr: "",
    timedOut: true,
    spawnFailed: false,
    signal: null,
  };

  let printRunner: Mock<(target: string) => Promise<ProbeCommandResult>>;

  beforeEach(() => {
    Object.defineProperty(process, "getuid", {
      value: () => 501,
      writable: true,
      configurable: true,
    });
    // Starts loaded, like the global default; each test scripts its own
    // answers on top. Records every target, so a test can assert which label
    // was asked about and how often.
    printRunner = vi.fn<(target: string) => Promise<ProbeCommandResult>>(
      async () => agentJobLoadedPrintResult(),
    );
    overrideAgentPrintRunnerForTests(printRunner);
    // `electron-log` is mocked once for the file and its call history
    // persists across tests, so the warning assertions below start clean.
    vi.mocked(electronLog.warn).mockClear();
  });

  afterEach(() => {
    if (originalGetuid === undefined) {
      delete (process as { getuid?: () => number }).getuid;
    } else {
      Object.defineProperty(process, "getuid", originalGetuid);
    }
  });

  // The post-register read is the 4th `getLoginItemSettings` call: snapshot
  // primary, snapshot legacy, post-clear, then the settled status.
  function stageRegisterSettlingAs(status: string): void {
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: legacy
      .mockReturnValueOnce({ status: "not-registered" }) // post-clear
      .mockReturnValueOnce({ status }); // post-register
  }

  // This is the only test that waits out the whole 2 s window, in real time
  // (the cycle's fs work is real I/O, so fake timers would not be advanced in
  // step with it). The explicit timeout keeps a loaded worker from tripping
  // the 5 s default.
  it("returns `enabled-without-job` and keeps the pending-revision marker when launchd answers not-found for the whole window - an `enabled` status with no job is a register that never reached launchd", async () => {
    writePendingRevisionMarker();
    stageRegisterSettlingAs("enabled");
    printRunner.mockImplementation(async () => notFound);

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "enabled-without-job",
    );

    // Polled, not asked once: every print was for the agent label, and
    // more than one of them ran before the cycle gave up.
    expect(printRunner.mock.calls.length).toBeGreaterThan(1);
    expect(
      printRunner.mock.calls.every(([target]) => target === agentTarget),
    ).toBe(true);
    // The on-disk plist is NOT the one active in launchd, so the marker
    // that asks for another apply must survive.
    expect(existsSync(pendingRevisionMarkerPath())).toBe(true);
    expect(electronLog.warn).toHaveBeenCalledWith(
      expect.stringContaining("launchd holds no job under its label"),
      { serviceName: "ai.traycer.host.agent.plist", label: HOST_AGENT_LABEL },
    );
  }, 10_000);

  it("rides out launchd's lag: not-found on the first print and loaded on the second resolves `enabled` and clears the marker", async () => {
    writePendingRevisionMarker();
    stageRegisterSettlingAs("enabled");
    printRunner
      .mockResolvedValueOnce(notFound)
      .mockResolvedValueOnce(agentJobLoadedPrintResult());

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "enabled",
    );

    expect(printRunner).toHaveBeenCalledTimes(2);
    expect(printRunner).toHaveBeenNthCalledWith(
      1,
      agentTarget,
      expect.any(Number),
    );
    expect(printRunner).toHaveBeenNthCalledWith(
      2,
      agentTarget,
      expect.any(Number),
    );
    expect(existsSync(pendingRevisionMarkerPath())).toBe(false);
    expect(electronLog.warn).not.toHaveBeenCalledWith(
      expect.stringContaining("launchd holds no job under its label"),
      expect.anything(),
    );
  });

  it("asks launchd once and resolves `enabled` when the agent's job is loaded on the first print", async () => {
    writePendingRevisionMarker();
    stageRegisterSettlingAs("enabled");

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "enabled",
    );

    expect(printRunner).toHaveBeenCalledTimes(1);
    expect(printRunner).toHaveBeenCalledWith(agentTarget, expect.any(Number));
    expect(existsSync(pendingRevisionMarkerPath())).toBe(false);
  });

  it.each([
    ["a spawn failure", spawnFailed],
    ["a timeout", timedOut],
  ] as const)(
    "resolves `enabled` and clears the marker when the print runner reports %s - launchd could not be asked, which is not absence",
    async (_name, answer) => {
      writePendingRevisionMarker();
      stageRegisterSettlingAs("enabled");
      printRunner.mockImplementation(async () => answer);

      await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
        "enabled",
      );

      // An unanswerable print ends the poll at once: no waiting out a window
      // for an answer that is not coming.
      expect(printRunner).toHaveBeenCalledTimes(1);
      expect(existsSync(pendingRevisionMarkerPath())).toBe(false);
      expect(electronLog.warn).not.toHaveBeenCalledWith(
        expect.stringContaining("launchd holds no job under its label"),
        expect.anything(),
      );
    },
  );

  it("resolves `enabled` when the print runner itself rejects", async () => {
    stageRegisterSettlingAs("enabled");
    printRunner.mockRejectedValue(new Error("spawn EAGAIN"));

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "enabled",
    );
    expect(printRunner).toHaveBeenCalledTimes(1);
  });

  // The check belongs to the `enabled` branch alone: any other settled
  // status already fails or defers on its own terms, and asking launchd
  // there would only add a probe (and a window) where nothing depends on it.
  it.each(["requires-approval", "not-found"] as const)(
    "never asks launchd when the register settles %s",
    async (status) => {
      writePendingRevisionMarker();
      stageRegisterSettlingAs(status);
      printRunner.mockImplementation(async () => notFound);

      await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
        status,
      );

      expect(printRunner).not.toHaveBeenCalled();
      expect(existsSync(pendingRevisionMarkerPath())).toBe(true);
      expect(electronLog.warn).not.toHaveBeenCalledWith(
        expect.stringContaining("launchd holds no job under its label"),
        expect.anything(),
      );
    },
  );
});

describe("hasPendingLoginItemRevision", () => {
  it("reports true only while the marker file exists on disk for the given environment", async () => {
    await expect(hasPendingLoginItemRevision("production")).resolves.toBe(
      false,
    );

    writePendingRevisionMarker();

    await expect(hasPendingLoginItemRevision("production")).resolves.toBe(true);
  });
});

// `hasUnappliedPendingLoginItemRevision` is the re-cycle gate the
// HostController actually consults. It differs from the raw existence check
// above only when a successful apply could not delete its marker (best-effort
// unlink failed): that lingering marker must read as "already applied" so the
// controller does not re-run the disruptive SMAppService cycle forever, while a
// genuinely newer revision (rewritten marker -> newer mtime) still re-arms.
describe("hasUnappliedPendingLoginItemRevision (M-B)", () => {
  it("is false when no marker exists", async () => {
    await expect(
      hasUnappliedPendingLoginItemRevision("production"),
    ).resolves.toBe(false);
  });

  it("is true for a freshly written marker this process has not applied", async () => {
    writePendingRevisionMarker();
    await expect(
      hasUnappliedPendingLoginItemRevision("production"),
    ).resolves.toBe(true);
  });
  it("treats a marker whose clear FAILED as already-applied, but re-arms for a newer revision", async () => {
    writePendingRevisionMarker();
    const markerDir = join(workHome, ".traycer", "host");
    // A read-only parent dir makes the marker's `rm` (and only that) fail, so
    // the register cycle applies the revision but leaves the marker on disk -
    // the exact best-effort-clear-failed condition M-B guards.
    chmodSync(markerDir, 0o555);
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: primary
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy
    getLoginItemSettings.mockReturnValueOnce({ status: "not-registered" });
    getLoginItemSettings.mockReturnValueOnce({ status: "enabled" });
    await registerHostLoginItem(undefined, null);
    chmodSync(markerDir, 0o755);

    // The marker is still on disk, but it was applied by the cycle above -
    // suppressed, so no redundant disruptive re-cycle.
    await expect(
      hasUnappliedPendingLoginItemRevision("production"),
    ).resolves.toBe(false);

    // A genuinely newer revision (installer rewrites the marker -> newer mtime)
    // re-arms and applies normally.
    await new Promise((resolve) => setTimeout(resolve, 10));
    writePendingRevisionMarker();
    await expect(
      hasUnappliedPendingLoginItemRevision("production"),
    ).resolves.toBe(true);
  });
});

// The launch-time dual-registration repair. Unlike the register cycle it
// runs on EVERY launch, so its gates carry the whole safety burden: the
// asymmetry is that failing to retire leaves a duplicate host, while
// retiring on the wrong machine takes away its only host.
describe("retireCompetingCliRegistrationAtLaunch", () => {
  // The outer `beforeAll` pins the platform off-darwin so the register
  // cycle's `bootoutStaleAgent` can never touch the developer's real
  // launchd domain. This repair mutates nothing via launchctl (its only
  // spawn is the read-only agent print, and that is overridden below so
  // the suite never reads the developer's real launchd domain), so darwin
  // is safe to restore here, and required: `hostManagesHostLoginItem()`
  // short-circuits on every other platform.
  beforeEach(() => {
    // Default: a loaded, healthy agent - the pre-gate behavior. Wedge
    // tests override per-test.
    overrideAgentPrintRunnerForTests(async () => ({
      exitCode: 0,
      stdout: [
        "gui/501/ai.traycer.host.agent = {",
        "\tactive count = 1",
        "\tpath = (submitted by smd.516)",
        "\ttype = Submitted",
        "\tmanaged_by = com.apple.xpc.ServiceManagement",
        "\tstate = running",
        "\tpid = 4242",
        "}",
        "",
      ].join("\n"),
      stderr: "",
      timedOut: false,
      spawnFailed: false,
      signal: null,
    }));
    Object.defineProperty(process, "platform", {
      value: "darwin",
      writable: true,
      configurable: true,
    });
    // Point the bundle inside the per-test temp dir rather than the shared
    // fixed path, so `hostManagesHostLoginItem`'s in-bundle plist probe is
    // hermetic per test.
    Object.defineProperty(process, "resourcesPath", {
      value: join(workHome, "Traycer.app", "Contents", "Resources"),
      writable: true,
      configurable: true,
    });
    const bundleAgents = join(
      workHome,
      "Traycer.app",
      "Contents",
      "Library",
      "LaunchAgents",
    );
    mkdirSync(bundleAgents, { recursive: true });
    writeFileSync(
      join(bundleAgents, "ai.traycer.host.agent.plist"),
      "<plist/>",
      "utf8",
    );
  });

  afterEach(() => {
    overrideAgentPrintRunnerForTests(null);
    Object.defineProperty(process, "platform", {
      value: "linux",
      writable: true,
      configurable: true,
    });
  });

  it("keeps the CLI job and marker through a refresh when the enabled agent is absent", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    writeLegacyCliManifest();
    writePendingRevisionMarker();
    const bootout = vi.fn((): never => {
      throw new Error("unexpected bootout");
    });
    setBootoutSpawnFnForTests(bootout);
    overrideAgentPrintRunnerForTests(async () => agentJobNotFoundPrintResult());

    await expect(
      registerHostLoginItem(
        undefined,
        async () => (await probeHostLoginItemRefresh()) === "allowed",
      ),
    ).resolves.toBe("deferred-busy");
    expect(bootout).not.toHaveBeenCalled();
    expect(setLoginItemSettings).not.toHaveBeenCalled();
    expect(existsSync(legacyCliManifestPath())).toBe(true);
    expect(await hasPendingLoginItemRevision("production")).toBe(true);
  });

  it("requires a running agent and rules out a live or unreadable CLI job before refresh", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    let cli = agentJobLoadedPrintResult();
    overrideAgentPrintRunnerForTests(async (target) =>
      target.endsWith(".agent") ? agentJobLoadedPrintResult() : cli,
    );

    await expect(probeHostLoginItemRefresh()).resolves.toBe("not-refreshable");
    cli = { ...cli, timedOut: true };
    await expect(probeHostLoginItemRefresh()).resolves.toBe("not-refreshable");
    cli = agentJobNotFoundPrintResult();
    await expect(probeHostLoginItemRefresh()).resolves.toBe("allowed");
  });

  it("does not refresh an agent job that is loaded but has no process yet", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    const loaded = agentJobLoadedPrintResult();
    overrideAgentPrintRunnerForTests(async (target) =>
      target.endsWith(".agent")
        ? {
            ...loaded,
            stdout: loaded.stdout
              .replace("state = running", "state = spawn scheduled")
              .replace("\tpid = 4242\n", ""),
          }
        : agentJobNotFoundPrintResult(),
    );

    await expect(probeHostLoginItemRefresh()).resolves.toBe("not-refreshable");
  });

  const unreadable = printDisabledResult(['"ai.traycer.host" => maybe']);
  it.each([
    {
      name: "disabled",
      listing: printDisabledResult([
        '\t\t"ai.traycer.host.agent" => enabled',
        '\t\t"ai.traycer.host" => disabled',
      ]),
      verdict: "fallback-disabled",
    },
    {
      name: "enabled, but macOS has the agent's own label disabled",
      listing: printDisabledResult(['\t\t"ai.traycer.host.agent" => disabled']),
      verdict: "fallback-disabled",
    },
    {
      name: "in no readable listing",
      listing: unreadable,
      verdict: "fallback-unknown",
    },
    {
      name: "in a listing that timed out",
      listing: { ...printDisabledResult([]), timedOut: true },
      verdict: "fallback-unknown",
    },
    {
      name: "in a listing launchctl refused",
      listing: { ...printDisabledResult([]), exitCode: 1 },
      verdict: "fallback-unknown",
    },
  ])(
    "keeps the running agent through a refresh when the fallback service is $name",
    async ({ listing, verdict }) => {
      getLoginItemSettings.mockReturnValue({ status: "enabled" });
      writePendingRevisionMarker();
      const bootout = vi.fn((): never => {
        throw new Error("unexpected bootout");
      });
      setBootoutSpawnFnForTests(bootout);
      overrideAgentPrintRunnerForTests(async (target) =>
        target.endsWith(".agent")
          ? agentJobLoadedPrintResult()
          : agentJobNotFoundPrintResult(),
      );
      const domains: string[] = [];
      overridePrintDisabledRunnerForTests(async (domain) => {
        domains.push(domain);
        return listing;
      });

      await expect(probeHostLoginItemRefresh()).resolves.toBe(verdict);
      await expect(
        registerHostLoginItem(
          undefined,
          async () => (await probeHostLoginItemRefresh()) === "allowed",
        ),
      ).resolves.toBe("deferred-busy");
      expect(new Set(domains)).toEqual(
        new Set([`gui/${process.getuid?.() ?? 0}`]),
      );
      expect(bootout).not.toHaveBeenCalled();
      expect(setLoginItemSettings).not.toHaveBeenCalled();
      expect(await hasPendingLoginItemRevision("production")).toBe(true);
    },
  );

  it.each([
    {
      name: "stops before the agent when the fallback is disabled",
      disabledAfterFirstBootout: true,
    },
    {
      name: "boots the agent out while the fallback stays enabled",
      disabledAfterFirstBootout: false,
    },
  ])(
    "rechecks the fallback between bootouts: $name",
    async ({ disabledAfterFirstBootout }) => {
      getLoginItemSettings.mockReturnValue({ status: "enabled" });
      writePendingRevisionMarker();
      overrideAgentPrintRunnerForTests(async (target) =>
        target.endsWith(".agent")
          ? agentJobLoadedPrintResult()
          : agentJobNotFoundPrintResult(),
      );
      const booted: string[] = [];
      setBootoutSpawnFnForTests((_command, args) => {
        booted.push(args[1]);
        if (args[1].endsWith(".agent"))
          throw new Error("agent bootout reached");
        if (disabledAfterFirstBootout) {
          overridePrintDisabledRunnerForTests(async () =>
            printDisabledResult(['\t\t"ai.traycer.host" => disabled']),
          );
        }
        throw new Error("nothing to boot out");
      });
      await registerHostLoginItem(
        undefined,
        async () => (await probeHostLoginItemRefresh()) === "allowed",
      );
      const uid = process.getuid?.() ?? 0;
      expect(booted).toEqual(
        disabledAfterFirstBootout
          ? [`gui/${uid}/ai.traycer.host`]
          : [`gui/${uid}/ai.traycer.host`, `gui/${uid}/ai.traycer.host.agent`],
      );
    },
  );

  it("refreshes when only other labels are disabled", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    overrideAgentPrintRunnerForTests(async (target) =>
      target.endsWith(".agent")
        ? agentJobLoadedPrintResult()
        : agentJobNotFoundPrintResult(),
    );
    overridePrintDisabledRunnerForTests(async () =>
      printDisabledResult([
        '\t\t"ai.traycer.host.staging" => disabled',
        '\t\t"ai.traycer.host" => enabled',
      ]),
    );

    await expect(probeHostLoginItemRefresh()).resolves.toBe("allowed");
  });

  it("removes a competing CLI manifest when the agent is enabled", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    writeLegacyCliManifest();

    await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
      "retired",
    );
    expect(existsSync(legacyCliManifestPath())).toBe(false);
  });

  // The availability gate. Under `requires-approval` launchd will not spawn
  // the agent, so the CLI registration may be the only thing that starts a
  // host at login - removing it would leave the machine with none.
  it("leaves the competing manifest alone when the agent is not enabled", async () => {
    getLoginItemSettings.mockReturnValue({ status: "requires-approval" });
    writeLegacyCliManifest();

    await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
      "agent-not-enabled",
    );
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  it("does not repair a host the user removed on this device", async () => {
    isHostRemovedByUserMock.mockResolvedValue(true);
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    writeLegacyCliManifest();

    await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
      "not-applicable",
    );
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  // An LWCR/EX_CONFIG-wedged agent can
  // read `enabled` while every spawn dies. On that machine the CLI
  // registration may be the machine's only working host - including one
  // just installed via `service install --takeover` - and deleting it
  // would hand the machine back to a host that cannot run.
  it("leaves the competing manifest alone when the agent's print carries wedge markers", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    writeLegacyCliManifest();
    overrideAgentPrintRunnerForTests(async () => ({
      exitCode: 0,
      stdout: submittedFailure,
      stderr: "",
      timedOut: false,
      spawnFailed: false,
      signal: null,
    }));

    await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
      "agent-possibly-wedged",
    );
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  // Unknown must fail toward keeping the duplicate (one more login of
  // dual-host, which Layer 0 makes data-safe), never toward deleting what
  // may be the only working registration.
  it("leaves the competing manifest alone when the wedge probe cannot answer", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    writeLegacyCliManifest();
    overrideAgentPrintRunnerForTests(async () => ({
      exitCode: -1,
      stdout: "",
      stderr: "",
      timedOut: false,
      spawnFailed: true,
      signal: null,
    }));

    await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
      "agent-possibly-wedged",
    );
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  // `enabled` can outlive a job launchd cannot identify after Desktop
  // reopens. The CLI plist is the user's approved working fallback and must
  // survive until launchd positively identifies this SMAppService agent.
  it.each([
    [
      "a loaded but idle SMAppService job",
      0,
      "gui/501/ai.traycer.host.agent = {\n\ttype = Submitted\n\tstate = waiting\n}",
      "",
    ],
    [
      "a running job with no positive pid",
      0,
      "gui/501/ai.traycer.host.agent = {\n\ttype = Submitted\n\tstate = running\n\tpid = 0\n}",
      "",
    ],
    ["an absent job", 113, "", "Could not find specified service\n"],
    ["empty output", 0, "", ""],
    [
      "truncated output",
      0,
      "gui/501/ai.traycer.host.agent = {\n\tstate = running",
      "",
    ],
    [
      "a job owned by another manager",
      0,
      [
        "gui/501/ai.traycer.host.agent = {",
        "\ttype = Submitted",
        "\tmanaged_by = com.example.foreign-manager",
        "\tstate = running",
        "\tpid = 4242",
        "}",
      ].join("\n"),
      "",
    ],
  ] as const)(
    "preserves the CLI fallback when launchctl reports %s",
    async (_case, exitCode, stdout, stderr) => {
      getLoginItemSettings.mockReturnValue({ status: "enabled" });
      writeLegacyCliManifest();
      overrideAgentPrintRunnerForTests(async () => ({
        exitCode,
        stdout,
        stderr,
        timedOut: false,
        spawnFailed: false,
        signal: null,
      }));

      await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
        "agent-possibly-wedged",
      );
      expect(existsSync(legacyCliManifestPath())).toBe(true);
    },
  );

  it("is a no-op on a healthy machine with no competing manifest", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });

    await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
      "nothing-to-retire",
    );
  });

  // Repair only - it must never register, unregister, or bootout anything.
  // Eviction authority stays with the register cycle and the CLI's explicit
  // install, both of which know they are allowed to disrupt a running host.
  // A regression fence rather than evidence: no path here can currently
  // reach `setLoginItemSettings`, and the point is that none ever should.
  it("never mutates SMAppService state", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    writeLegacyCliManifest();

    await retireCompetingCliRegistrationAtLaunch();

    expect(setLoginItemSettings).not.toHaveBeenCalled();
  });

  // The gate that keeps this off every non-packaged build. Without it a dev
  // build - or any run outside an .app bundle, including this very test
  // suite - would delete the developer's REAL
  // `~/Library/LaunchAgents/ai.traycer.host.plist` and deregister their
  // running host. Every other test here stages a valid bundle, so this is
  // the only place the gate is exercised.
  it("never runs on a build that does not own registration", async () => {
    // No in-bundle LaunchAgent plist => `hostManagesHostLoginItem()` false.
    rmSync(
      join(
        workHome,
        "Traycer.app",
        "Contents",
        "Library",
        "LaunchAgents",
        "ai.traycer.host.agent.plist",
      ),
      { force: true },
    );
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    writeLegacyCliManifest();

    await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
      "not-applicable",
    );
    expect(existsSync(legacyCliManifestPath())).toBe(true);
  });

  // Skipped as root: root ignores directory mode bits, so the `unlink` would
  // succeed and the test would assert the wrong branch. Real CI runs
  // unprivileged; this only bites in a root container.
  it.skipIf(process.getuid?.() === 0)(
    "reports retire-failed when the manifest cannot be removed",
    async () => {
      getLoginItemSettings.mockReturnValue({ status: "enabled" });
      writeLegacyCliManifest();
      // Read-only parent directory: the file still stats, but unlink fails.
      const agentsDir = join(workHome, "Library", "LaunchAgents");
      chmodSync(agentsDir, 0o500);
      try {
        await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
          "retire-failed",
        );
      } finally {
        chmodSync(agentsDir, 0o755);
      }
      expect(existsSync(legacyCliManifestPath())).toBe(true);
    },
  );

  // An unreadable LaunchAgents directory must not read as "already clean".
  // `0o600` drops the directory's SEARCH (execute) bit, which is the one that
  // makes `access` on a known filename fail with EACCES; a directory that is
  // merely unlistable (`0o300`) still resolves names inside it just fine. That
  // EACCES-vs-ENOENT split is the whole distinction under test. Skipped as
  // root for the same reason as the test above.
  it.skipIf(process.getuid?.() === 0)(
    "does not report an unreadable LaunchAgents directory as nothing-to-retire",
    async () => {
      getLoginItemSettings.mockReturnValue({ status: "enabled" });
      writeLegacyCliManifest();
      const agentsDir = join(workHome, "Library", "LaunchAgents");
      chmodSync(agentsDir, 0o600);
      try {
        await expect(retireCompetingCliRegistrationAtLaunch()).resolves.toBe(
          "retire-failed",
        );
      } finally {
        chmodSync(agentsDir, 0o755);
      }
      // Untouched: we never attempt an `rm` on a path we could not read.
      expect(existsSync(legacyCliManifestPath())).toBe(true);
    },
  );

  // The doc comment sells serialization through the registration lock as a
  // safety property; pin it. A repair must not interleave with a register
  // cycle's own CLI-label cleanup.
  it("serializes against an in-flight register cycle", async () => {
    getLoginItemSettings.mockReturnValue({ status: "enabled" });
    writeLegacyCliManifest();

    const order: string[] = [];
    const cycle = withHostLoginItemRegistrationLock(async () => {
      order.push("cycle:start");
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("cycle:end");
    });
    const repair = retireCompetingCliRegistrationAtLaunch().then((outcome) => {
      order.push("repair");
      return outcome;
    });

    await Promise.all([cycle, repair]);

    expect(order).toEqual(["cycle:start", "cycle:end", "repair"]);
  });
});

// `requires-approval` is a registered item with the user toggle off.
// Re-registration cannot restore that choice, but explicit removal has
// nothing to restore and must still clear the item.
describe("unregisterHostLoginItemGuarded - removable-state entry guard", () => {
  it("REMOVES a registered-but-disabled (requires-approval) login item", async () => {
    getLoginItemSettings
      .mockReturnValue({ status: "not-registered" })
      .mockReturnValueOnce({ status: "requires-approval" });

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(true);

    // Not merely "returned true": the SMAppService record was actually cleared.
    expect(setLoginItemSettings).toHaveBeenCalled();
  });

  it("REMOVES it on the legacy label too", async () => {
    getLoginItemSettings
      .mockReturnValue({ status: "not-registered" })
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "requires-approval" }); // snapshot: legacy

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(true);
    expect(setLoginItemSettings).toHaveBeenCalled();
  });

  // Unreadable status or manifest blocks removal. `not-found` and
  // `not-supported` skip just that label's clear. Both bootouts, the
  // other clearable label and manifest retirement still apply.
  it("not-found admits removal — its own clear leg is skipped, the other label's still runs", async () => {
    getLoginItemSettings
      .mockReturnValue({ status: "not-registered" })
      .mockReturnValueOnce({ status: "not-found" });

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(true);
    expect(setLoginItemSettings).toHaveBeenCalledTimes(1);
    expect(setLoginItemSettings.mock.calls[0]?.[0]).toMatchObject({
      openAtLogin: false,
      serviceName: "ai.traycer.host.plist",
    });
  });

  it.each(["requires-approval", undefined])(
    "refuses to report a removed registration when the final status is %s",
    async (finalStatus) => {
      getLoginItemSettings
        .mockReturnValueOnce({ status: "enabled" })
        .mockReturnValueOnce({ status: "not-registered" })
        .mockReturnValue({ status: finalStatus });

      await expect(
        unregisterHostLoginItemGuarded(async () => true, true),
      ).resolves.toBe(false);
      expect(setLoginItemSettings).toHaveBeenCalledTimes(2);
    },
  );
});

// Script launchctl exits through the spawn stub to distinguish bootout
// failure from loss of authority. Only teardown requires bootout success.
describe("registerHostLoginItem / unregisterHostLoginItemGuarded - launchctl bootout failure (production change A)", () => {
  const originalGetuid = Object.getOwnPropertyDescriptor(process, "getuid");

  beforeEach(() => {
    Object.defineProperty(process, "platform", {
      value: "darwin",
      writable: true,
      configurable: true,
    });
    // A concrete UID resolver, independent of the machine running the
    // suite: `bootoutStaleAgent` short-circuits to "ok" without one (see
    // `withDarwinCodesignIdentity`, which relies on exactly that), and
    // these tests need the bootout to RUN.
    Object.defineProperty(process, "getuid", {
      value: () => 501,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", {
      value: "linux",
      writable: true,
      configurable: true,
    });
    if (originalGetuid === undefined) {
      delete (process as { getuid?: () => number }).getuid;
    } else {
      Object.defineProperty(process, "getuid", originalGetuid);
    }
  });

  // Every `runLaunchctlBootout` call this fixture drives gets its OWN fresh
  // fake child that exits with the scripted code on the next microtask -
  // two calls (one per label) must each observe an exit, not share one
  // already-consumed EventEmitter. Returns the spy so tests can assert the
  // bootouts actually RAN - a fixture that trips an earlier guard would
  // produce the same return value with zero spawns, which is exactly the
  // vacuous pass these counts exist to rule out.
  function scriptBootoutExits(codes: ReadonlyArray<number>) {
    let calls = 0;
    const spawnStub = vi.fn(() => {
      const code = codes[Math.min(calls, codes.length - 1)];
      calls += 1;
      const fake = makeFakeChild();
      queueMicrotask(() => {
        fake.child.emit("exit", code, null);
      });
      return fake.child;
    });
    setBootoutSpawnFnForTests(spawnStub);
    return spawnStub;
  }

  it.each(["agent", "legacy"] as const)(
    "treats a path-only %s launchd print as unreadable",
    async (whichLabel) => {
      const targetLabel =
        whichLabel === "agent" ? "ai.traycer.host.agent" : "ai.traycer.host";
      overrideAgentPrintRunnerForTests(async (target) => {
        if (target.endsWith(`/${targetLabel}`)) {
          return {
            exitCode: 0,
            stdout: "path = /some/job.plist\n",
            stderr: "",
            timedOut: false,
            spawnFailed: false,
            signal: null,
          };
        }
        return {
          exitCode: 113,
          stdout: "",
          stderr: `Could not find service "${targetLabel}" in domain\n`,
          timedOut: false,
          spawnFailed: false,
          signal: null,
        };
      });
      const targetReader =
        whichLabel === "agent"
          ? readHostLaunchdJobTarget
          : readLegacyHostLaunchdJobTarget;
      await expect(targetReader()).resolves.toEqual({ kind: "unreadable" });
    },
  );

  it.each(submittedJobCases)(
    "reads a submitted job with %s and %s for Desktop teardown",
    async (first, second, idle) => {
      overrideAgentPrintRunnerForTests(async (target) => ({
        ...agentJobLoadedPrintResult(),
        stdout: submittedJob(target, first, second),
      }));
      await expect(readHostLaunchdJobTarget()).resolves.toEqual({
        kind: idle ? "absent" : "unreadable",
      });
    },
  );

  it.each([
    ["submitted spawn failed", "agent", submittedFailure],
    [
      "spawn failed",
      "agent",
      "gui/501/ai.traycer.host.agent = {\n\tpath = /Applications/Traycer.app/Contents/Library/LaunchAgents/ai.traycer.host.agent.plist\n\tstate = spawn failed\n}\n",
    ],
    [
      "spawnfailed",
      "legacy",
      "gui/501/ai.traycer.host = {\n\tpath = /Library/LaunchAgents/ai.traycer.host.plist\n\tstate = spawnfailed\n}\n",
    ],
    ["not running", "agent", "state = not running\n"],
    ["exited", "legacy", "state = exited\n"],
    ["waiting", "agent", "state = waiting\n"],
    ["pid zero", "legacy", "pid = 0\n"],
  ] as const)(
    "reads proven idle evidence as absent: %s (%s label)",
    async (_idleName, whichLabel, idleEvidence) => {
      const targetLabel =
        whichLabel === "agent" ? "ai.traycer.host.agent" : "ai.traycer.host";
      overrideAgentPrintRunnerForTests(async (target) => {
        if (target.endsWith(`/${targetLabel}`)) {
          return {
            exitCode: 0,
            stdout: idleEvidence,
            stderr: "",
            timedOut: false,
            spawnFailed: false,
            signal: null,
          };
        }
        return agentJobNotFoundPrintResult();
      });
      const targetReader =
        whichLabel === "agent"
          ? readHostLaunchdJobTarget
          : readLegacyHostLaunchdJobTarget;
      await expect(targetReader()).resolves.toEqual({ kind: "absent" });
    },
  );

  it("register cycle: completes and reaches `enabled` even when both launchctl bootouts fail - best-effort, not a park", async () => {
    const spawnStub = scriptBootoutExits([1]);
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: legacy
      .mockReturnValueOnce({ status: "not-registered" }) // post-clear read
      .mockReturnValueOnce({ status: "enabled" }); // post-register (BTM committed)

    await expect(registerHostLoginItem(undefined, null)).resolves.toBe(
      "enabled",
    );
    // The agent-label clear/register pair (and the legacy-serviceName
    // unregister) still ran despite both bootouts failing - the register
    // cycle's docstring promise that bootout failure degrades to the
    // pre-fix behavior for this one call, not a park.
    expect(setLoginItemSettings).toHaveBeenCalledTimes(3);
    // Both bootout edges ran and failed: the legacy retirement's CLI-label
    // bootout and the step-4 agent-label BTM flush.
    expect(spawnStub).toHaveBeenCalledTimes(2);
  });

  // The old job's drain is what the bootout must wait for: registering over a
  // job still draining its shutdown can fail, or start a replacement that sees
  // the still-serving incumbent and exits 0 (KeepAlive does not revive it).
  it("register cycle: the agent registration does not start until the old job has left launchd", async () => {
    let released = false;
    let agentGoneAnswered = false;
    let agentPrintsWhileDraining = 0;
    overrideAgentPrintRunnerForTests(async (target) => {
      if (!target.endsWith(".agent")) return agentJobNotFoundPrintResult();
      if (!released) {
        agentPrintsWhileDraining += 1;
        return agentJobLoadedPrintResult();
      }
      if (agentGoneAnswered) return agentJobLoadedPrintResult();
      agentGoneAnswered = true;
      return agentJobNotFoundPrintResult();
    });
    const bootoutArgs: Array<readonly string[]> = [];
    const spawnStub = vi.fn((_command: string, args: readonly string[]) => {
      bootoutArgs.push(args);
      const fake = makeFakeChild();
      queueMicrotask(() => fake.child.emit("exit", 0, null));
      return fake.child;
    });
    setBootoutSpawnFnForTests(spawnStub);
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: legacy
      .mockReturnValueOnce({ status: "not-registered" }) // post-clear read
      .mockReturnValueOnce({ status: "enabled" }); // post-register (BTM committed)

    const cycle = registerHostLoginItem(undefined, null);
    await vi.waitFor(() => expect(agentPrintsWhileDraining).toBeGreaterThan(1));
    const mutationsWhileDraining = setLoginItemSettings.mock.calls.length;
    released = true;
    await expect(cycle).resolves.toBe("enabled");

    expect(bootoutArgs.map((args) => args[0])).toEqual(["bootout", "bootout"]);
    // Only the legacy retirement's clear may have run while the agent's job
    // was still draining; the agent's clear and register came after it.
    expect(mutationsWhileDraining).toBeLessThan(3);
    expect(setLoginItemSettings).toHaveBeenCalledTimes(3);
  });

  it("register cycle: authority lost while the old job drains parks the cycle before any registration", async () => {
    let drainPolls = 0;
    overrideAgentPrintRunnerForTests(async (target) => {
      if (!target.endsWith(".agent")) return agentJobNotFoundPrintResult();
      drainPolls += 1;
      return drainPolls > 2
        ? agentJobNotFoundPrintResult()
        : agentJobLoadedPrintResult();
    });
    setBootoutSpawnFnForTests(() => {
      const fake = makeFakeChild();
      queueMicrotask(() => fake.child.emit("exit", 0, null));
      return fake.child;
    });
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: legacy
      .mockReturnValueOnce({ status: "not-registered" }); // post-clear read
    // Authority holds for the bootout and goes while the job drains.
    const revalidate = vi.fn(async () => drainPolls === 0);

    await expect(registerHostLoginItem(revalidate, null)).resolves.toBe(
      "deferred-busy",
    );

    expect(
      setLoginItemSettings.mock.calls.filter(
        ([settings]) => settings.openAtLogin,
      ),
    ).toHaveLength(0);
  });

  // The confirmed-target callback is the second half of the same guard the
  // revalidation callback is: asked at the front and immediately before each
  // edge that can stop a running host, and not once the stop has happened.
  it("register cycle confirmed for one host: a target that no longer holds at the front defers with no launchctl bootout and no registration change", async () => {
    const spawnStub = scriptBootoutExits([0]);
    const confirmTarget = vi.fn(async () => false);
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy

    await expect(registerHostLoginItem(undefined, confirmTarget)).resolves.toBe(
      "deferred-busy",
    );

    expect(confirmTarget).toHaveBeenCalledTimes(1);
    expect(spawnStub).not.toHaveBeenCalled();
    expect(setLoginItemSettings).not.toHaveBeenCalled();
  });

  it("register cycle confirmed for one host: a target lost after the front check stops the cycle at the legacy retirement, before any launchctl bootout", async () => {
    const spawnStub = scriptBootoutExits([0]);
    // Holds at the front; a different host is published before the legacy
    // retirement's bootout.
    const confirmTarget = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy

    await expect(registerHostLoginItem(undefined, confirmTarget)).resolves.toBe(
      "deferred-busy",
    );

    expect(confirmTarget).toHaveBeenCalledTimes(2);
    expect(spawnStub).not.toHaveBeenCalled();
    expect(setLoginItemSettings).not.toHaveBeenCalled();
  });

  it("register cycle confirmed for one host: a target lost only after the agent bootout does not undo the cycle - the callback is not asked again", async () => {
    const spawnStub = scriptBootoutExits([0]);
    // Holds through the last bootout (legacy, then agent); counts any ask made
    // once both have run, which would refuse the host this cycle's own
    // register publishes.
    let askedAfterBootouts = 0;
    const confirmTarget = vi.fn(async () => {
      if (spawnStub.mock.calls.length < 2) return true;
      askedAfterBootouts += 1;
      return false;
    });
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: legacy
      .mockReturnValueOnce({ status: "not-registered" }) // post-clear read
      .mockReturnValueOnce({ status: "enabled" }); // post-register (BTM committed)

    await expect(registerHostLoginItem(undefined, confirmTarget)).resolves.toBe(
      "enabled",
    );

    expect(spawnStub).toHaveBeenCalledTimes(2);
    expect(confirmTarget).toHaveBeenCalled();
    expect(askedAfterBootouts).toBe(0);
    expect(setLoginItemSettings).toHaveBeenCalledTimes(3);
  });

  it("unregister teardown: returns false (not parked) when the primary launchctl bootout exits with an unexpected code - teardown is incomplete", async () => {
    const spawnStub = scriptBootoutExits([1]);
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(false);
    // A TEARDOWN must not report success over an unproven bootout: the
    // primary bootout's failure short-circuits before either SMAppService
    // clear or the legacy bootout ever runs, unlike the register cycle's
    // best-effort proceed above.
    expect(setLoginItemSettings).not.toHaveBeenCalled();
    // Exactly the primary (agent-label) bootout ran - proving the false
    // came from ITS failure, not from the removable-state entry guard.
    expect(spawnStub).toHaveBeenCalledTimes(1);
  });

  it("unregister teardown: still returns false when only the LEGACY bootout fails after a successful primary bootout", async () => {
    const spawnStub = scriptBootoutExits([0, 1]);
    getLoginItemSettings
      .mockReturnValueOnce({ status: "not-registered" }) // snapshot: primary
      .mockReturnValueOnce({ status: "not-registered" }); // snapshot: legacy

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(false);
    expect(setLoginItemSettings).not.toHaveBeenCalled();
    expect(spawnStub).toHaveBeenCalledTimes(2);
  });

  it("keeps the released unregister result when no waiting update needs registration proof", async () => {
    const spawnStub = scriptBootoutExits([3, 3]);
    const readJob = vi.fn(async () => agentJobLoadedPrintResult());
    overrideAgentPrintRunnerForTests(readJob);
    getLoginItemSettings.mockReturnValue({ status: "not-registered" });

    await expect(
      unregisterHostLoginItemGuarded(async () => true, false),
    ).resolves.toBe(true);
    expect(spawnStub).toHaveBeenCalledTimes(2);
    expect(readJob).not.toHaveBeenCalled();
  });

  it("refuses completion when final launchd evidence shows the legacy job still loaded", async () => {
    const spawnStub = scriptBootoutExits([3, 3]);
    getLoginItemSettings.mockReturnValue({ status: "not-registered" });
    const readJob = vi.fn(async (target: string) =>
      target.endsWith(".agent")
        ? agentJobNotFoundPrintResult()
        : agentJobLoadedPrintResult(),
    );
    overrideAgentPrintRunnerForTests(readJob);

    await expect(
      unregisterHostLoginItemGuarded(async () => true, true),
    ).resolves.toBe(false);
    expect(spawnStub).toHaveBeenCalledTimes(2);
    expect(
      readJob.mock.calls.map(([target]) => target.split("/").at(-1)),
    ).toEqual(["ai.traycer.host.agent", "ai.traycer.host"]);
  });
});

describe("readHostLaunchdJobTarget", () => {
  function printResult(
    exitCode: number,
    stdout: string,
    stderr: string,
  ): ProbeCommandResult {
    return {
      exitCode,
      stdout,
      stderr,
      timedOut: false,
      spawnFailed: false,
      signal: null,
    };
  }

  function jobPrint(
    target: string,
    fields: readonly string[],
  ): ProbeCommandResult {
    return printResult(
      0,
      [`${target} = {`, ...fields.map((field) => `\t${field}`), "}", ""].join(
        "\n",
      ),
      "",
    );
  }

  async function exitedPid(): Promise<number> {
    const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => resolve());
    });
    if (child.pid === undefined) throw new Error("test fixture: no pid");
    return child.pid;
  }

  afterEach(() => {
    overrideAgentPrintRunnerForTests(null);
  });

  it.each([
    [
      "launchd has no such job",
      () => printResult(113, "", "Could not find specified service\n"),
    ],
    [
      "the job is idle",
      (target: string) =>
        jobPrint(target, ["state = waiting", "path = /some/path"]),
    ],
  ] as const)("is absent when %s", async (_label, print) => {
    overrideAgentPrintRunnerForTests(async (target) => print(target));

    await expect(readHostLaunchdJobTarget()).resolves.toEqual({
      kind: "absent",
    });
  });

  it.each([
    [
      "launchctl could not be run",
      async (): Promise<ProbeCommandResult> => ({
        ...printResult(-1, "", ""),
        spawnFailed: true,
      }),
    ],
    [
      "launchctl timed out",
      async (): Promise<ProbeCommandResult> => ({
        ...printResult(-1, "", ""),
        timedOut: true,
      }),
    ],
    [
      "the job runs but launchd printed no pid",
      async (target: string) =>
        jobPrint(target, ["state = running", "path = /some/path"]),
    ],
    [
      "the job's pid has no readable start identity",
      async (target: string) =>
        jobPrint(target, ["state = running", `pid = ${await exitedPid()}`]),
    ],
  ] as const)("is unreadable when %s", async (_label, print) => {
    overrideAgentPrintRunnerForTests(print);

    await expect(readHostLaunchdJobTarget()).resolves.toEqual({
      kind: "unreadable",
    });
  });

  it("publishes a running job's pid and start identity", async () => {
    overrideAgentPrintRunnerForTests(async (target) =>
      jobPrint(target, ["state = running", `pid = ${process.pid}`]),
    );

    await expect(readHostLaunchdJobTarget()).resolves.toMatchObject({
      kind: "published",
      pid: process.pid,
      startIdentity: expect.any(String),
    });
  });

  it("reads the legacy CLI job target independently from the primary agent label", async () => {
    const uid = process.getuid?.() ?? 0;
    const cliTarget = `gui/${uid}/ai.traycer.host`;
    const targets: string[] = [];
    overrideAgentPrintRunnerForTests(async (target) => {
      targets.push(target);
      return jobPrint(target, ["state = running", `pid = ${process.pid}`]);
    });

    await expect(readLegacyHostLaunchdJobTarget()).resolves.toMatchObject({
      kind: "published",
      pid: process.pid,
      startIdentity: expect.any(String),
    });
    expect(targets).toEqual([cliTarget]);
  });
});
