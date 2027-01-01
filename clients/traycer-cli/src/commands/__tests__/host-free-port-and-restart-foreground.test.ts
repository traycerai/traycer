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
// Use the producer's type without loading a module before vi.hoisted.
import type { KillConflictingPortOwnerResult } from "../../host/free-port-kill";

// Desktop must refuse a live foreground run before signaling a PID or
// touching the service. Check those effects before the refusal code.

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
    killCalls: [] as Array<{ pid: number; port: number; commandName: string }>,
    findLiveIncumbentHostMock: vi.fn(),
    publishedOrigins: [] as string[],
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
      hostStartAdoptionLabel: async (label: { id: string }) => label.id,
    }),
  };
});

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

vi.mock("../../host/free-port-kill", () => ({
  killConflictingPortOwner: async (opts: {
    pid: number;
    port: number;
    commandName: string;
    verifyMutationCapability: () => Promise<void>;
  }) => {
    mocks.killCalls.push({
      pid: opts.pid,
      port: opts.port,
      commandName: opts.commandName,
    });
    await opts.verifyMutationCapability();
    return {
      killed: true,
      killError: null,
      release: "released",
      releaseDetail: "port has no listener",
      holderPid: null,
    } as KillConflictingPortOwnerResult;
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

let restoreHome: (() => void) | undefined;

const LIVE_INCUMBENT_HOST = {
  pid: 55_555,
  version: "1.9.0",
  websocketUrl: "ws://127.0.0.1:55555/rpc",
};

// A clearly-fake pid outside any real process range - it must never actually
// be signalled, whichever way this test resolves.
const FAKE_PID = 999_999_999;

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
    join(tmpdir(), "traycer-host-free-port-and-restart-fg-test-"),
  );

  restoreHome = useHome(osHome.current);
  vi.resetModules();
  const { hostHomeDir } = await import("../../store/paths");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
  mocks.controllerCalls = [];
  mocks.killCalls = [];
  mocks.findLiveIncumbentHostMock.mockReset();
  mocks.findLiveIncumbentHostMock.mockResolvedValue(LIVE_INCUMBENT_HOST);
  mocks.publishedOrigins = [];
  await import("../host-free-port-and-restart");
});

afterEach(() => {
  restoreHome?.();
  rmSync(osHome.current, { recursive: true, force: true });
});

describe("host free-port-and-restart - foreground-run guard", () => {
  // Supply a valid port with the PID so argument validation cannot
  // reject the command before it reaches the foreground guard.
  it("rejects E_HOST_NOT_SERVICE_RUN over a live foreground run with lifecycleOrigin 'desktop' and a valid pid+port, never signalling the pid or restarting", async () => {
    await writeLiveForegroundRun();

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const command = buildHostFreePortAndRestartCommand({
      pid: FAKE_PID,
      port: 45_678,
      deferIfParked: true,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostFreePortAndRestartCommand>[0]);
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.killCalls).toEqual([]);
    expect(mocks.controllerCalls).toEqual([]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
    });
  });

  it("rejects E_HOST_NOT_SERVICE_RUN over a live foreground run with lifecycleOrigin 'desktop' and no --pid/--port, never restarting", async () => {
    await writeLiveForegroundRun();

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const command = buildHostFreePortAndRestartCommand({
      pid: null,
      port: null,
      deferIfParked: true,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostFreePortAndRestartCommand>[0]);
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.killCalls).toEqual([]);
    expect(mocks.controllerCalls).toEqual([]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
    });
  });

  it("refuses a live foreground supervisor before its host answers", async () => {
    await writeLiveForegroundRun();
    mocks.findLiveIncumbentHostMock.mockResolvedValue(null);

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const caught: unknown = await buildHostFreePortAndRestartCommand({
      pid: null,
      port: null,
      deferIfParked: true,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostFreePortAndRestartCommand>[0])(
      fakeCtx(),
    ).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.killCalls).toEqual([]);
    expect(mocks.controllerCalls).toEqual([]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: null },
    });
  });

  // The same foreground fixture must allow a terminal restart. This
  // rules out a fixture that rejects every caller.
  it("(control) with lifecycleOrigin 'terminal' and no --pid/--port, the same live foreground run still restarts via the controller today", async () => {
    await writeLiveForegroundRun();

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const result = await buildHostFreePortAndRestartCommand({
      pid: null,
      port: null,
      deferIfParked: true,
      lifecycleOrigin: "terminal",
    })(fakeCtx());

    expect(mocks.killCalls).toEqual([]);
    expect(mocks.controllerCalls).toEqual(["restart"]);
    expect(result.data).toMatchObject({ restartedLabel: "ai.traycer.host" });
  });
});
