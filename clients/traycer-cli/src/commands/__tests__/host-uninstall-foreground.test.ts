import { useHome } from "../../../../../scripts/test-home";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
import type { CommandContext } from "../../runner/runner";
import type { buildHostUninstallCommand as BuildHostUninstallCommandType } from "../host-uninstall";

// Under the contender lock, desktop `host uninstall` must refuse a live
// foreground run with `E_HOST_NOT_SERVICE_RUN` before deregistration, stop
// intent, stop or byte removal. Bare uninstall also stops the host, so the
// guard applies with or without `--all`. Linux also refuses a terminal-origin uninstall.
//
// Redirect `homedir()` before reloading the real `store/paths`. Clear the
// isolated host home before each test so supervisor records cannot leak.
//
// "Live foreground run": real records via the production
// `writeSupervisorRecords` helper (`../../host/lifecycle-files.ts`), naming
// THIS TEST PROCESS's own pid and real start identity, `admission:
// "foreground"`, so `readLiveSupervisorRun` (inside `findForegroundHostRun`,
// left UNMOCKED) runs its genuine OS liveness/identity probe against a
// process that is actually alive. `findLiveIncumbentHost` (a live *host*,
// not a live *supervisor*) is mocked to report a fake reachable host.
//
// PID.JSON: NOT written for these tests, so the supervisor is up and no host
// has published yet.
//
// `uninstallHostServiceWithAttempt`/`stopHostServiceWithAttempt`
// (`../../host/update-mutation.ts`) are left REAL - only
// `createServiceController` (`../../service`) and `uninstallHost`
// (`../../installer`) are mocked.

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
    uninstallMock: vi.fn(),
    stopMock: vi.fn(),
    statusMock: vi.fn(),
    uninstallHostMock: vi.fn(),
    findLiveIncumbentHostMock: vi.fn(),
  })),
);

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => ({
      uninstall: (...callArgs: Parameters<typeof mocks.uninstallMock>) =>
        mocks.uninstallMock(...callArgs),
      stop: (...callArgs: Parameters<typeof mocks.stopMock>) =>
        mocks.stopMock(...callArgs),
      status: (...callArgs: Parameters<typeof mocks.statusMock>) =>
        mocks.statusMock(...callArgs),
    }),
    serviceLabelFor: (environment: "dev" | "production") => ({
      id: "ai.traycer.host",
      displayName: "Traycer Host",
      environment,
      devSlot: null,
    }),
  };
});

vi.mock("../../service/platforms/linux", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/platforms/linux")>();
  return {
    ...actual,
    linuxRemovalState: () => Promise.resolve("absent" as const),
  };
});

vi.mock("../../installer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../installer")>();
  return {
    ...actual,
    uninstallHost: (...callArgs: Parameters<typeof mocks.uninstallHostMock>) =>
      mocks.uninstallHostMock(...callArgs),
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

import { CLI_ERROR_CODES } from "../../runner/errors";

let restoreHome: (() => void) | undefined;

const LIVE_INCUMBENT_HOST = {
  pid: 55_555,
  version: "1.9.0",
  websocketUrl: "ws://127.0.0.1:55555/rpc",
};

const UNINSTALL_HOST_RESULT = {
  removedRecord: null,
  removedInstallDir: true,
  removedStagedDir: true,
  purgedRuntime: false,
};

const NOT_INSTALLED_STATUS = {
  state: "not-installed" as const,
  version: null,
  listenUrl: null,
  pid: null,
};

/** `stop-intent.json` directly under the host home
 * (`protocol/src/config/host-stop-intent.ts`'s `HOST_STOP_INTENT_FILENAME`).
 * A refused request must never write it. */
function stopIntentFilePath(): string {
  return join(osHome.current, ".traycer", "host", "stop-intent.json");
}

/** A REAL live foreground run: this test process's own pid and identity. */
async function writeLiveForegroundRun(): Promise<void> {
  const { ownProcessStartIdentity } =
    await import("../../store/process-identity");
  const { writeSupervisorRecords } = await import("../../host/lifecycle-files");
  await writeSupervisorRecords("production", {
    record: {
      v: 1,
      pid: process.pid,
      cliVersion: "1.9.0",
      capabilities: ["lifecycle-policy-v1"],
      startedAt: "2026-09-01T00:00:00.000Z",
    },
    runState: {
      v: 1,
      supervisorPid: process.pid,
      supervisorStartIdentity: ownProcessStartIdentity(),
      admission: "foreground",
      origin: null,
      adopted: false,
      lastPresence: null,
      updatedAt: "2026-09-01T00:00:00.000Z",
    },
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
    join(tmpdir(), "traycer-host-uninstall-fg-test-"),
  );

  restoreHome = useHome(osHome.current);
  vi.resetModules();
  const { hostHomeDir } = await import("../../store/paths");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
  rmSync(hostHomeDir("production"), { recursive: true, force: true });
  mocks.uninstallMock.mockReset();
  mocks.uninstallMock.mockResolvedValue(undefined);
  mocks.stopMock.mockReset();
  mocks.stopMock.mockResolvedValue(undefined);
  mocks.statusMock.mockReset();
  mocks.statusMock.mockResolvedValue(NOT_INSTALLED_STATUS);
  mocks.uninstallHostMock.mockReset();
  mocks.uninstallHostMock.mockResolvedValue(UNINSTALL_HOST_RESULT);
  mocks.findLiveIncumbentHostMock.mockReset();
  mocks.findLiveIncumbentHostMock.mockResolvedValue(LIVE_INCUMBENT_HOST);
  await import("../host-uninstall");
});

afterEach(() => {
  restoreHome?.();
  rmSync(osHome.current, { recursive: true, force: true });
});

describe("buildHostUninstallCommand --all - refusal over a foreground run", () => {
  it("desktop-origin --all over a live foreground run refuses E_HOST_NOT_SERVICE_RUN before any write", async () => {
    await writeLiveForegroundRun();

    const { buildHostUninstallCommand } = await import("../host-uninstall");
    const command = (
      buildHostUninstallCommand as typeof BuildHostUninstallCommandType
    )({
      all: true,
      force: false,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostUninstallCommand>[0]);
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.uninstallMock).not.toHaveBeenCalled();
    expect(mocks.uninstallHostMock).not.toHaveBeenCalled();
    expect(mocks.stopMock).not.toHaveBeenCalled();
    expect(existsSync(stopIntentFilePath())).toBe(false);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: LIVE_INCUMBENT_HOST.pid },
    });
    const message = (caught as { message: string }).message;
    expect(message).toContain(
      "host uninstall: the running host was started in a terminal",
    );
    expect(message).toContain("then remove Traycer");
    expect(message).not.toContain("--force");
  });

  it("desktop --all uninstall refuses a live foreground supervisor before its host answers", async () => {
    await writeLiveForegroundRun();
    mocks.findLiveIncumbentHostMock.mockResolvedValue(null);

    const { buildHostUninstallCommand } = await import("../host-uninstall");
    const caught: unknown = await (
      buildHostUninstallCommand as typeof BuildHostUninstallCommandType
    )({
      all: true,
      force: false,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostUninstallCommand>[0])(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.uninstallMock).not.toHaveBeenCalled();
    expect(mocks.uninstallHostMock).not.toHaveBeenCalled();
    expect(mocks.stopMock).not.toHaveBeenCalled();
    expect(existsSync(stopIntentFilePath())).toBe(false);
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
      details: { supervisorPid: process.pid, hostPid: null },
    });
  });

  // The live supervisor owns the run even before a child publishes, and a
  // stale predecessor publication does not make it safe to remove.
  it.skipIf(process.platform !== "linux").each([
    { child: "not published", force: false },
    { child: "not published", force: true },
    { child: "published predecessor is dead", force: false },
    { child: "published predecessor is dead", force: true },
  ])(
    "terminal-origin --all refuses a live foreground supervisor when its child is $child (--force: $force)",
    async ({ child, force }) => {
      await writeLiveForegroundRun();
      if (child === "published predecessor is dead") {
        const { hostPidMetadataPath } = await import("../../store/paths");
        const path = hostPidMetadataPath("production");
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(
          path,
          JSON.stringify({
            pid: 2_000_000_001,
            hostId: "stale-predecessor",
            version: "1.9.0",
            websocketUrl: "ws://127.0.0.1:55555/rpc",
            startedAt: "2026-09-01T00:00:00.000Z",
            processStartIdentity: "linux:fixture-boot 44",
            processStartIdentityRead: "present",
            layer0: null,
            layer0Slot: null,
          }),
        );
      }
      mocks.findLiveIncumbentHostMock.mockResolvedValue(null);

      const { buildHostUninstallCommand } = await import("../host-uninstall");
      const caught: unknown = await buildHostUninstallCommand({
        all: true,
        force,
        lifecycleOrigin: "terminal",
      })(fakeCtx()).then(
        () => null,
        (err: unknown) => err,
      );

      expect(caught).toMatchObject({
        code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
        details: { supervisorPid: process.pid, hostPid: null },
      });
      expect(mocks.uninstallMock).not.toHaveBeenCalled();
      expect(mocks.uninstallHostMock).not.toHaveBeenCalled();
      expect(mocks.stopMock).not.toHaveBeenCalled();
      expect(existsSync(stopIntentFilePath())).toBe(false);
      expect((caught as { message: string }).message).toContain(
        "stop it there with Ctrl-C",
      );
      expect((caught as { message: string }).message).not.toContain("--force");
      expect((caught as { message: string }).message).not.toContain(
        "service uninstall",
      );
      expect((caught as { message: string }).message).not.toContain(
        "uninstall --all",
      );
    },
  );

  it("(control) desktop-origin --all with no foreground run present still proceeds through the actuators", async () => {
    const { readLiveSupervisorRun } =
      await import("../../host/live-supervisor-run");
    expect(await readLiveSupervisorRun("production")).toBeNull();

    const { buildHostUninstallCommand } = await import("../host-uninstall");
    const command = (
      buildHostUninstallCommand as typeof BuildHostUninstallCommandType
    )({
      all: true,
      force: false,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostUninstallCommand>[0]);
    const result = await command(fakeCtx());

    expect(mocks.uninstallMock).toHaveBeenCalledTimes(1);
    expect(mocks.uninstallHostMock).toHaveBeenCalledTimes(1);
    expect(result.exitCode).toBe(0);
  });

  it("desktop-origin bare uninstall (no --all) over a live foreground run refuses E_HOST_NOT_SERVICE_RUN before any write", async () => {
    await writeLiveForegroundRun();

    const { buildHostUninstallCommand } = await import("../host-uninstall");
    const command = (
      buildHostUninstallCommand as typeof BuildHostUninstallCommandType
    )({
      all: false,
      force: false,
      lifecycleOrigin: "desktop",
    } as Parameters<typeof buildHostUninstallCommand>[0]);
    const caught: unknown = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(mocks.uninstallMock).not.toHaveBeenCalled();
    expect(mocks.uninstallHostMock).not.toHaveBeenCalled();
    expect(mocks.stopMock).not.toHaveBeenCalled();
    expect(caught).toMatchObject({
      code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
    });
  });
});

// The PRODUCTION `readPublishedHost` (not a test double) must report an
// unreadable `pid.json` as "did not answer", never as "nothing published".
// `--force` names no process here either, so it changes nothing too.
describe("buildHostUninstallCommand --all - unreadable pid.json", () => {
  it.each([
    { force: false, code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING },
    { force: true, code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED },
  ])(
    "a malformed pid.json changes nothing (--force: $force)",
    async ({ force, code }) => {
      const { hostPidMetadataPath } = await import("../../store/paths");
      const path = hostPidMetadataPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "{ this is not json");

      const { buildHostUninstallCommand } = await import("../host-uninstall");
      const caught: unknown = await buildHostUninstallCommand({
        all: true,
        force,
        lifecycleOrigin: "terminal",
      })(fakeCtx()).then(
        () => null,
        (err: unknown) => err,
      );

      expect(caught).toMatchObject({ code, exitCode: 1 });
      expect(mocks.uninstallMock).not.toHaveBeenCalled();
      expect(mocks.uninstallHostMock).not.toHaveBeenCalled();
    },
  );
});
