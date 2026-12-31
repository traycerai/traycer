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

// Desktop restart must refuse a live terminal-owned host before calling
// the busy probe or the service controller. Check both effects and the code.
//
// Mock `homedir()` because a partial `store/paths` mock would leave sibling
// helpers pointing at the real `~/.traycer`. Reset modules after redirecting
// HOME because paths bind at import, then verify `hostHomeDir()` itself.
//
// "Live foreground run": real `supervisor.json` / `supervisor-run.json`
// records naming THIS TEST PROCESS's own pid and its own start identity, so
// `readLiveSupervisorRun` (inside `findForegroundHostRun`, left UNMOCKED)
// runs its genuine OS liveness/identity probe against a process that is
// actually alive. Mock findLiveIncumbentHost for the reachable host.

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
    controllerCalls: [] as string[],
    findLiveIncumbentHostMock: vi.fn(),
    publishedOrigins: [] as string[],
    busyCalls: [] as Array<string | undefined>,
  })),
);

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => ({
      install: async () => undefined,
      uninstall: async () => undefined,
      status: async () => ({
        state: "stopped" as const,
        version: null,
        listenUrl: null,
        pid: null,
      }),
      stop: async () => {
        mocks.controllerCalls.push("stop");
      },
      start: async () => {
        mocks.controllerCalls.push("start");
      },
      restart: async () => {
        mocks.controllerCalls.push("restart");
      },
      stopForRestart: async (
        _label: import("../../service").ServiceLabel,
        _options: import("../../service").StopServiceOptions,
      ) => {
        mocks.controllerCalls.push("stopForRestart");
        return { forcedRecycle: false };
      },
      relaunchAfterRestart: async () => {
        mocks.controllerCalls.push("relaunchAfterRestart");
      },
      hostStartAdoptionLabel: async (label: { id: string }) => label.id,
    }),
  };
});

// The stub controller never crosses the spawn edge. Stub adoption too so it
// cannot wait 76s for an acknowledgement from a child that never spawns.
vi.mock("../../host/host-start-adoption", () => ({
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
}));

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async (environment: string | undefined) => {
    mocks.busyCalls.push(environment);
  },
}));

vi.mock("../../store/cli-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/cli-lock")>();
  return {
    ...actual,
    withCliLock: async <T>(
      _opts: { reason: string },
      fn: () => Promise<T>,
    ): Promise<T> => fn(),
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
import { ownPidStartFingerprintAsync } from "@traycer/protocol/config/credentials-lock";
import { recordClaimPath } from "@traycer/protocol/config/record-claim";
import {
  LASTING_SUPERVISOR_KINDS,
  writeLastingSupervisorRecord,
} from "./lasting-supervisor-record-support";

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

async function claimSupervisorRecord(): Promise<void> {
  await writeLiveForegroundRun();
  const path = join(hostRoot(), "supervisor.json");
  writeFileSync(
    recordClaimPath(path, "release", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    }),
    "held",
  );
  rmSync(path);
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
  osHome.current = mkdtempSync(join(tmpdir(), "traycer-host-restart-fg-test-"));

  restoreHome = useHome(osHome.current);
  vi.resetModules();
  const { hostHomeDir } = await import("../../store/paths");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
  mocks.controllerCalls = [];
  mocks.findLiveIncumbentHostMock.mockReset();
  mocks.findLiveIncumbentHostMock.mockResolvedValue(LIVE_INCUMBENT_HOST);
  mocks.publishedOrigins = [];
  mocks.busyCalls = [];
  await import("../host-restart");
});

afterEach(() => {
  restoreHome?.();
  rmSync(osHome.current, { recursive: true, force: true });
});

describe("host restart - foreground-run guard", () => {
  it.each(LASTING_SUPERVISOR_KINDS)(
    "desktop restart proceeds when supervisor.json is a lasting %s",
    async (kind) => {
      await writeLiveForegroundRun();
      writeLastingSupervisorRecord(join(hostRoot(), "supervisor.json"), kind);

      const { buildHostRestartCommand } = await import("../host-restart");
      const result = await buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "desktop",
      } as Parameters<typeof buildHostRestartCommand>[0])(fakeCtx());

      expect(result.exitCode).toBe(0);
      expect(mocks.controllerCalls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
    },
  );

  it("desktop-origin restart refuses an in-motion run before controller or busy work", async () => {
    await claimSupervisorRecord();
    mocks.findLiveIncumbentHostMock.mockResolvedValue(LIVE_INCUMBENT_HOST);

    const { buildHostRestartCommand } = await import("../host-restart");
    const caught = await buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostRestartCommand>[0])(fakeCtx()).then(
      () => null,
      (error: unknown) => error,
    );

    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_RUN_UNCONFIRMED,
      message:
        "host restart: couldn't tell whether the running host was started in a terminal, so nothing changed. Try again in a moment.",
    });
    expect(mocks.controllerCalls).toEqual([]);
    expect(mocks.busyCalls).toEqual([]);
  });

  it("rejects E_HOST_NOT_SERVICE_RUN over a live foreground run with lifecycleOrigin 'desktop', never touching the controller", async () => {
    await writeLiveForegroundRun();

    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostRestartCommand>[0]);
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.controllerCalls).toEqual([]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
    });
  });

  it("refuses a live foreground supervisor before its host answers", async () => {
    await writeLiveForegroundRun();
    mocks.findLiveIncumbentHostMock.mockResolvedValue(null);

    const { buildHostRestartCommand } = await import("../host-restart");
    const caught: unknown = await buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostRestartCommand>[0])(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.controllerCalls).toEqual([]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: null },
    });
  });

  // Desktop `--force` skips the cooperative shutdown claim. It gives
  // no authority over a host the service never started.
  it("--force does not bypass the guard over the same live foreground run", async () => {
    await writeLiveForegroundRun();

    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: true,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostRestartCommand>[0]);
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.controllerCalls).toEqual([]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
    });
  });

  // Refuse before the busy probe because its RPC would contact the
  // terminal-owned host.
  it("--if-idle refuses before the busy probe ever runs, over the same live foreground run", async () => {
    await writeLiveForegroundRun();

    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: true,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostRestartCommand>[0]);
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.busyCalls).toEqual([]);
    expect(mocks.controllerCalls).toEqual([]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
    });
  });

  it("terminal-origin restart proceeds over an in-motion run", async () => {
    await claimSupervisorRecord();

    const { buildHostRestartCommand } = await import("../host-restart");
    const result = await buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    })(fakeCtx());

    expect(result.data).toMatchObject({ restarted: true });
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
  });

  it("(control) --force with lifecycleOrigin 'terminal' still reaches the controller normally", async () => {
    await writeLiveForegroundRun();

    const { buildHostRestartCommand } = await import("../host-restart");
    const result = await buildHostRestartCommand({
      ifIdle: false,
      force: true,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    })(fakeCtx());

    expect(result.data).toMatchObject({ restarted: true });
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
  });
});
