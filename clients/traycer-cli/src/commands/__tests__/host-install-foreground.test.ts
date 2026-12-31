import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandContext } from "../../runner/runner";

// The home and module mocks are fixed for this file. Load the command once
// after the hoisted reset, then isolate each case with fresh supervisor
// records and mock state. The liveness check probes the real test process.

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-host-install-foreground-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

const mocks = vi.hoisted(() => ({
  stageCalls: [] as string[],
  commitCalls: [] as string[],
  discardCalls: [] as string[],
  busyCalls: [] as Array<string | undefined>,
  findLiveIncumbentHostMock: vi.fn(),
}));

let stagingCounter = 0;

vi.mock("../../installer", () => ({
  currentInstallPlatform: () => "darwin" as const,
  NO_INSTALL_PHASE_HOOKS: {
    beforeSwapCommit: async () => {},
    afterSwap: async () => {},
  },
  stageHostInstallSource: async () => {
    mocks.stageCalls.push("stage");
    stagingCounter += 1;
    const stagingDir = join(
      osHome.current,
      `staging-dir-${String(stagingCounter)}`,
    );
    const executablePath = join(stagingDir, "traycer-host");
    const archivePath = join(stagingDir, "archive.tar.gz");
    const executableBytes = "fixture host executable";
    mkdirSync(stagingDir, { recursive: true });
    writeFileSync(executablePath, executableBytes);
    writeFileSync(archivePath, "fixture archive");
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
    };
  },
  discardStagedHostInstallSource: async () => {
    mocks.discardCalls.push("discard");
  },
}));

// The contender-aware facade (`host/update-mutation.ts`, unmocked) imports
// the commit edge from this concrete module - same boundary
// `host-install-lock.test.ts` fakes to keep valid staged bytes from ever
// reaching the real installer.
vi.mock("../../installer/install", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../installer/install")>();
  return {
    ...actual,
    commitHostInstallSource: async () => {
      mocks.commitCalls.push("commit");
      return {
        record: {
          installId: "install-2.0.0",
          version: "2.0.0",
          runtimeVersion: null,
          platform: "darwin" as const,
          arch: "arm64" as const,
          installedAt: "2026-01-01T00:00:00.000Z",
          source: { kind: "registry" as const, value: "2.0.0" },
          archiveSha256: "b".repeat(64),
          signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
          signatureKeyId: "test-key",
          sizeBytes: Buffer.byteLength("fixture host executable"),
          executablePath: "/tmp/traycer-host",
        },
        previous: null,
        installGeneration: "id:install-2.0.0",
      };
    },
  };
});

vi.mock("../../service/install-lifecycle", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/install-lifecycle")>();
  return {
    ...actual,
    createServiceInstallLifecycle: () => ({
      state: {
        priorState: "not-installed" as const,
        stoppedBeforeSwap: false,
        postSwapAction: "none" as const,
        postSwapError: null,
        postSwapWarning: null,
      },
      lifecycle: {
        beforeSwap: async () => {},
        beforeSwapCommit: async () => {},
        afterSwap: async () => {},
        swapLockRecovery: null,
      },
    }),
  };
});

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async (environment: string | undefined) => {
    mocks.busyCalls.push(environment);
  },
}));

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
import { readLiveSupervisorRun } from "../../host/live-supervisor-run";
import { hostHomeDir } from "../../store/paths";
import { buildHostInstallCommand, type HostInstallArgs } from "../host-install";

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

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: true,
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

function baseArgs(overrides: Partial<HostInstallArgs>): HostInstallArgs {
  return {
    team: null,
    versionRequest: "latest",
    fromPath: null,
    bundledPath: null,
    enableLinger: true,
    allowSelfInvocation: false,
    noServiceRegister: false,
    ifIdle: false,
    force: false,
    acceptStoreFormatLoss: false,
    attemptAdoption: null,
    lifecycleOrigin: "terminal",
    ...overrides,
  };
}

beforeEach(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production")).toBe(hostRoot());
  rmSync(hostRoot(), { recursive: true, force: true });
  mocks.stageCalls = [];
  mocks.commitCalls = [];
  mocks.discardCalls = [];
  mocks.busyCalls = [];
  mocks.findLiveIncumbentHostMock.mockReset();
  mocks.findLiveIncumbentHostMock.mockResolvedValue(LIVE_INCUMBENT_HOST);
});

describe("host install - foreground-run guard", () => {
  it("rejects E_HOST_NOT_SERVICE_RUN over a live foreground run with lifecycleOrigin 'desktop', never probing busy or committing, and scrubs the staged temp", async () => {
    await writeLiveForegroundRun();

    const command = buildHostInstallCommand(
      baseArgs({ lifecycleOrigin: "desktop", ifIdle: true }),
    );
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.busyCalls).toEqual([]);
    expect(mocks.commitCalls).toEqual([]);
    expect(mocks.discardCalls).toEqual(["discard"]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: LIVE_INCUMBENT_HOST.pid },
    });
    expect((caught as { message: string }).message).toContain(
      `host install: the running host was started in a terminal (supervisor pid ${String(process.pid)}) and is not run by the service; stop it there with Ctrl-C`,
    );
  });

  it("desktop install refuses a live foreground supervisor before its host answers", async () => {
    await writeLiveForegroundRun();
    mocks.findLiveIncumbentHostMock.mockResolvedValue(null);

    const caught: unknown = await buildHostInstallCommand(
      baseArgs({ lifecycleOrigin: "desktop" }),
    )(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.commitCalls).toEqual([]);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: null },
    });
  });

  it("(control) lifecycleOrigin 'terminal' over the same live foreground run still proceeds to commit", async () => {
    await writeLiveForegroundRun();

    const command = buildHostInstallCommand(
      baseArgs({ lifecycleOrigin: "terminal" }),
    );
    const result = await command(fakeCtx());

    expect(mocks.commitCalls).toEqual(["commit"]);
    expect(result.data).toMatchObject({
      version: "2.0.0",
      installGeneration: "id:install-2.0.0",
    });
  });

  it("(control) lifecycleOrigin 'desktop' with NO foreground run present still proceeds to commit", async () => {
    // No supervisor.json / supervisor-run.json written at all - positively
    // confirmed clean (the `beforeEach` sweep above removed any leftover
    // records from an earlier test in this same per-file temp HOME) before
    // trusting this control's premise.
    expect(await readLiveSupervisorRun("production")).toBeNull();

    const command = buildHostInstallCommand(
      baseArgs({ lifecycleOrigin: "desktop" }),
    );
    const result = await command(fakeCtx());

    expect(mocks.commitCalls).toEqual(["commit"]);
    expect(result.data).toMatchObject({
      version: "2.0.0",
      installGeneration: "id:install-2.0.0",
    });
  });

  it("(control) lifecycleOrigin 'desktop' with noServiceRegister over the same live foreground run still proceeds (bytes-only path unaffected)", async () => {
    await writeLiveForegroundRun();

    const command = buildHostInstallCommand(
      baseArgs({ lifecycleOrigin: "desktop", noServiceRegister: true }),
    );
    const result = await command(fakeCtx());

    expect(mocks.commitCalls).toEqual(["commit"]);
    expect(result.data).toMatchObject({
      version: "2.0.0",
      installGeneration: "id:install-2.0.0",
    });
  });
});
