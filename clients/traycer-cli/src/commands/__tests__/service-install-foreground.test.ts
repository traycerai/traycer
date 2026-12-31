import { useHome } from "../../../../../scripts/test-home";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { CommandContext } from "../../runner/runner";
import type { ServiceInstallArgs } from "../service-install";
import { writeInstalledHostFixture } from "./service-install-host-fixture";

// A desktop `--takeover` must refuse a live foreground host with
// `E_HOST_NOT_SERVICE_RUN` before either takeover or install. Terminal
// takeover still proceeds. Mock `homedir()` so the test can verify that
// the real `hostHomeDir` resolves under the isolated home.
//
// `store/paths` computes `TRAYCER_HOME` from `homedir()` ONCE AT MODULE
// LOAD, so redirecting `node:os` after `store/paths` has already been
// imported once in this process would not retarget it. Every module under
// test is therefore re-imported fresh via `vi.resetModules()` after the
// redirect (same pattern `host-restart-foreground.test.ts` and
// `host-restart.test.ts` already use for this reason), and `beforeEach`
// asserts `hostHomeDir()` itself resolves under this test's own temp HOME
// right after the reset - a positive proof the redirect took.
//
// "Live foreground run": real `supervisor.json` / `supervisor-run.json`
// records naming THIS TEST PROCESS's own pid and its own start identity, so
// `readLiveSupervisorRun` (inside `findForegroundHostRun`, left UNMOCKED)
// runs its genuine OS liveness/identity probe against a process that is
// actually alive. `findLiveIncumbentHost` (a live *host*, not a live
// *supervisor*) is mocked to report a fake reachable host - the same
// substitute `host-restart-foreground.test.ts` uses.

const commandTest = await vi.hoisted(async () => {
  const { createCommandTestScope } = await import("./command-test-scope");
  return createCommandTestScope();
});

const osHome = vi.hoisted(() => commandTest.fixture(() => ({ current: "" })));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const mocks = vi.hoisted(() =>
  commandTest.fixture(() => ({
    takeoverMock: vi.fn(),
    installMock: vi.fn(),
    findLiveIncumbentHostMock: vi.fn(),
  })),
);

vi.mock("../../host/update-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/update-mutation")>();
  return {
    ...actual,
    takeoverDesktopRegistrationWithAttempt: (
      ...callArgs: Parameters<typeof mocks.takeoverMock>
    ) => mocks.takeoverMock(...callArgs),
    installHostServiceWithAttempt: (
      ...callArgs: Parameters<typeof mocks.installMock>
    ) => mocks.installMock(...callArgs),
  };
});

// `createServiceController`/`resolveServiceCliInvocation` etc. must be
// mocked: the real controller does filesystem I/O against the operator's
// actual `~/.traycer` home, and the real invocation resolver reads the CLI
// manifest off disk. The controller object itself is never exercised for
// real here - `takeoverDesktopRegistrationWithAttempt`/
// `installHostServiceWithAttempt` are mocked wholesale above - so its shape
// only needs to satisfy the call signature.
vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => ({
      install: async () => undefined,
      takeoverDesktopRegistration: async () => ({
        kind: "cli-host-stopped" as const,
        cooperativeStop: "stopped" as const,
      }),
      hostStartAdoptionLabel: async (label: { id: string }) => label.id,
    }),
    resolveServiceCliInvocation: async () => ({
      command: "/usr/local/bin/traycer",
      args: [] as string[],
    }),
    serviceLabelFor: (environment: "dev" | "production") => ({
      id: "ai.traycer.host",
      displayName: "Traycer Host",
      environment,
      devSlot: null,
    }),
    serviceManifestPath: () => "/tmp/ai.traycer.host.plist",
    windowsTaskName: () => "ai.traycer.host",
  };
});

vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    runSignInPreflight: async () => ({
      state: "signed-in" as const,
      reason: null,
    }),
    maybeProvisionCredential: async () => null,
  };
});

vi.mock("../../host/attested-install-runtime", () => ({
  attestInstallRuntime: async () => ({
    installGeneration: null,
    runtimeVersion: null,
    runtimeWasNull: false,
  }),
}));

vi.mock("../../store/cli-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/cli-lock")>();
  return {
    ...actual,
    withCliLock: async <T>(
      _opts: { reason: string },
      fn: (handle: {
        path: string;
        metadata: Record<string, unknown>;
        release: () => Promise<void>;
      }) => Promise<T>,
    ): Promise<T> =>
      fn({ path: "/tmp/.lock", metadata: {}, release: async () => {} }),
  };
});

vi.mock("../../host/incumbent-check", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/incumbent-check")>();
  return {
    ...actual,
    findLiveIncumbentHost: (environment: string | undefined) =>
      mocks.findLiveIncumbentHostMock(environment),
  };
});

import { CLI_ERROR_CODES } from "../../runner/errors";

let restoreHome: (() => void) | undefined;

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
 * A live SERVICE-managed host under the CLI-owned label - no foreground run
 * at all. `readLiveSupervisorRun` must see nothing (no supervisor records on
 * disk), so `findForegroundHostRun` resolves `null` purely from the missing
 * supervisor pairing, exactly as it does in production when the service
 * itself is the one running the host.
 */
function writeNoForegroundRun(): void {
  // Deliberately writes nothing under hostRoot(): the absence of
  // supervisor.json/supervisor-run.json is itself the fixture.
}

function baseArgs(overrides: Partial<ServiceInstallArgs>): ServiceInstallArgs {
  return {
    enableLinger: true,
    startAtBoot: false,
    runAsAdministrator: false,
    allowSelfInvocation: false,
    takeover: false,
    attemptAdoption: null,
    lifecycleOrigin: "terminal",
    expectedHost: null,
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

aroundEach(commandTest.run);

beforeEach(async () => {
  osHome.current = mkdtempSync(
    join(tmpdir(), "traycer-service-install-fg-test-"),
  );

  restoreHome = useHome(osHome.current);
  vi.resetModules();
  const { hostHomeDir } = await import("../../store/paths");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
  // Every test starts clean: `osHome.current` is a fresh `mkdtempSync` directory
  // each time, but this sweep guards against any supervisor records
  // surviving from a prior test's fixture under this resolved home, so a
  // later "no foreground run" control can never accidentally inherit an
  // earlier test's live foreground run.
  rmSync(hostHomeDir("production"), { recursive: true, force: true });
  // The registration starts the installed host, so the command refuses
  // without a real install record and executable (`service-install-missing-host.test.ts`).
  writeInstalledHostFixture(
    (await import("../../store/paths")).hostInstallRecordPath("production"),
  );
  mocks.takeoverMock.mockReset();
  mocks.takeoverMock.mockResolvedValue({
    kind: "cli-host-stopped",
    cooperativeStop: "stopped",
  });
  mocks.installMock.mockReset();
  mocks.installMock.mockResolvedValue(undefined);
  mocks.findLiveIncumbentHostMock.mockReset();
  mocks.findLiveIncumbentHostMock.mockResolvedValue(LIVE_INCUMBENT_HOST);
  await import("../service-install");
});

afterEach(() => {
  restoreHome?.();
  rmSync(osHome.current, { recursive: true, force: true });
});

describe("buildServiceInstallCommand - takeover over a foreground run", () => {
  it("desktop-origin takeover over a live foreground run refuses E_HOST_NOT_SERVICE_RUN without calling either actuator", async () => {
    await writeLiveForegroundRun();

    const { buildServiceInstallCommand } = await import("../service-install");
    const command = buildServiceInstallCommand(
      baseArgs({ takeover: true, lifecycleOrigin: "desktop" }),
    );
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.takeoverMock).not.toHaveBeenCalled();
    expect(mocks.installMock).not.toHaveBeenCalled();
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: LIVE_INCUMBENT_HOST.pid },
    });
    expect((caught as { message: string }).message).toContain(
      `host service install: the running host was started in a terminal (supervisor pid ${String(process.pid)}) and is not run by the service; stop it there with Ctrl-C`,
    );
  });

  it("desktop takeover refuses a live foreground supervisor before its host answers", async () => {
    await writeLiveForegroundRun();
    mocks.findLiveIncumbentHostMock.mockResolvedValue(null);

    const { buildServiceInstallCommand } = await import("../service-install");
    const caught: unknown = await buildServiceInstallCommand(
      baseArgs({ takeover: true, lifecycleOrigin: "desktop" }),
    )(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.takeoverMock).not.toHaveBeenCalled();
    expect(mocks.installMock).not.toHaveBeenCalled();
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: null },
    });
  });

  it("(control) terminal-origin takeover over the same live foreground run still proceeds through both actuators", async () => {
    await writeLiveForegroundRun();

    const { buildServiceInstallCommand } = await import("../service-install");
    const command = buildServiceInstallCommand(
      baseArgs({ takeover: true, lifecycleOrigin: "terminal" }),
    );
    const result = await command(fakeCtx());

    expect(mocks.takeoverMock).toHaveBeenCalledTimes(1);
    expect(mocks.installMock).toHaveBeenCalledTimes(1);
    expect(result.exitCode).toBe(0);
    expect(result.data).toMatchObject({
      takeover: { kind: "cli-host-stopped", cooperativeStop: "stopped" },
    });
  });

  it("(control) desktop-origin takeover with no foreground run present still proceeds through both actuators", async () => {
    writeNoForegroundRun();

    // Positively prove the premise before running the real call: no live
    // supervisor run at all under this resolved home, so this control is
    // not accidentally passing because it silently inherited a foreground
    // run left behind by an earlier test (or any other leftover state).
    const { readLiveSupervisorRun } =
      await import("../../host/live-supervisor-run");
    expect(await readLiveSupervisorRun("production")).toBeNull();

    const { buildServiceInstallCommand } = await import("../service-install");
    const command = buildServiceInstallCommand(
      baseArgs({ takeover: true, lifecycleOrigin: "desktop" }),
    );
    const result = await command(fakeCtx());

    expect(mocks.takeoverMock).toHaveBeenCalledTimes(1);
    expect(mocks.installMock).toHaveBeenCalledTimes(1);
    expect(result.exitCode).toBe(0);
    expect(result.data).toMatchObject({
      takeover: { kind: "cli-host-stopped", cooperativeStop: "stopped" },
    });
  });
});

// Desktop's force restart of a host that stopped answering can reach this
// takeover from its packaged-macOS re-register fallback, after waiting for
// this command's lock. The takeover boots out whatever `pid.json` names, so
// a restart confirmed for one host process must refuse a different live one
// published meanwhile, before either actuator runs.
describe("buildServiceInstallCommand - takeover bound to one host process", () => {
  const CONFIRMED_HOST = { pid: 4242, startIdentity: "linux:boot-a 4242" };

  async function writePidMetadata(published: {
    readonly pid: number;
    readonly identity: string | null;
  }): Promise<void> {
    const { hostHomeDir, hostPidMetadataPath } =
      await import("../../store/paths");
    mkdirSync(hostHomeDir("production"), { recursive: true });
    writeFileSync(
      hostPidMetadataPath("production"),
      JSON.stringify({
        pid: published.pid,
        hostId: "host-b",
        version: "1.9.0",
        websocketUrl: `ws://127.0.0.1:${String(published.pid)}/rpc`,
        startedAt: "2026-09-01T00:00:00.000Z",
        processStartIdentity: published.identity,
      }),
      "utf8",
    );
  }

  async function runDesktopTakeover(
    expectedHost: ServiceInstallArgs["expectedHost"],
  ): Promise<unknown> {
    const { buildServiceInstallCommand } = await import("../service-install");
    return buildServiceInstallCommand(
      baseArgs({ takeover: true, lifecycleOrigin: "desktop", expectedHost }),
    )(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );
  }

  it("refuses E_HOST_RESTART_TARGET_CHANGED when pid.json names a different live host, without touching either actuator", async () => {
    const { ownProcessStartIdentity } =
      await import("../../store/process-identity");
    await writePidMetadata({
      pid: process.pid,
      identity: ownProcessStartIdentity(),
    });

    const caught = await runDesktopTakeover(CONFIRMED_HOST);

    expect(mocks.takeoverMock).not.toHaveBeenCalled();
    expect(mocks.installMock).not.toHaveBeenCalled();
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_RESTART_TARGET_CHANGED,
    });
  });

  it("proceeds through both actuators when pid.json still names the confirmed host", async () => {
    await writePidMetadata({
      pid: CONFIRMED_HOST.pid,
      identity: CONFIRMED_HOST.startIdentity,
    });

    const caught = await runDesktopTakeover(CONFIRMED_HOST);

    expect(caught).toBeNull();
    expect(mocks.takeoverMock).toHaveBeenCalledTimes(1);
    expect(mocks.installMock).toHaveBeenCalledTimes(1);
  });

  it("proceeds when no host is published", async () => {
    const caught = await runDesktopTakeover(CONFIRMED_HOST);

    expect(caught).toBeNull();
    expect(mocks.takeoverMock).toHaveBeenCalledTimes(1);
  });

  it("is not held to any host when the takeover was not bound to one", async () => {
    const { ownProcessStartIdentity } =
      await import("../../store/process-identity");
    await writePidMetadata({
      pid: process.pid,
      identity: ownProcessStartIdentity(),
    });

    const caught = await runDesktopTakeover(null);

    expect(caught).toBeNull();
    expect(mocks.takeoverMock).toHaveBeenCalledTimes(1);
  });
});
