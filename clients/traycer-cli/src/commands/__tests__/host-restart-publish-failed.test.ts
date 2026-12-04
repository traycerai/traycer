import type { PathLike } from "node:fs";
import {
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
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// Codex P1 #2 (fixed on top of the CLI-014 EXDEV work): `host restart`
// stops the service, calls `finalizePendingCliUpgrade`, and only
// relaunches AFTER it returns. Before this fix, a publication failure
// (full disk, unwritable dir, or - exercised here - a corrupted
// cross-device copy) threw out of `finalizePendingCliUpgrade`, which
// propagated past the relaunch call and left the host STOPPED because a
// bolt-on CLI self-upgrade failed. The fix makes `finalizePendingCliUpgrade`
// return `{status:"publish-failed", ...}` instead of throwing, so
// `restartWithPendingCliUpgradeFinalize` always reaches
// `controller.relaunchAfterRestart(...)`.
//
// This drives the FULL `buildHostRestartCommand`, not just the split-out
// helper (host-restart-finalize.test.ts covers that), specifically to
// observe the rendered `human` string - `humanForRestart` isn't exported,
// so going through the command is the only way to see its output.

const commandTest = await vi.hoisted(async () => {
  const { createCommandTestScope } = await import("./command-test-scope");
  return createCommandTestScope();
});

const mocks = vi.hoisted(() =>
  commandTest.fixture(() => ({
    controllerCalls: [] as string[],
    failRenameOnceFor: null as { src: string; dest: string } | null,
    corruptCopyDestSuffix: null as string | null,
    corruptContent: "corrupted-bytes-not-matching-anything",
  })),
);

vi.mock("../../store/cli-binary-version", () => ({
  readCliBinaryVersion: async (binaryPath: string) =>
    readFileSync(binaryPath, "utf8") === "staged-new-bytes-1.5.0"
      ? "1.5.0"
      : null,
}));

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
      stopForRestart: async () => {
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

// The attempt-gated relaunch publishes a host-start adoption and waits for
// the spawn; there is no real service here to spawn anything, so the wait
// must be stubbed exactly as host-restart.test.ts stubs it.
vi.mock("../../host/host-start-adoption", () => ({
  publishHostStartAdoption: async () => ({
    waitForSpawn: async () => undefined,
    cancel: async () => undefined,
  }),
}));

// Selectively fails `rename` with EXDEV once, and corrupts the
// destination-side copy `publishAcrossFilesystems` makes - same rig as
// `cli-upgrade-exdev-publish.test.ts`, reused here to reach the
// `publish-failed` outcome through the real (unmocked)
// `finalizePendingCliUpgrade` this restart path calls.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (src: PathLike, dest: PathLike): Promise<void> => {
      const target = mocks.failRenameOnceFor;
      if (target !== null && src === target.src && dest === target.dest) {
        mocks.failRenameOnceFor = null;
        const err = new Error(
          "EXDEV: cross-device link not permitted, rename",
        ) as NodeJS.ErrnoException;
        err.code = "EXDEV";
        throw err;
      }
      return actual.rename(src, dest);
    },
    copyFile: async (
      src: PathLike,
      dest: PathLike,
      mode: number | undefined,
    ): Promise<void> => {
      if (
        mocks.corruptCopyDestSuffix !== null &&
        typeof dest === "string" &&
        dest.includes(mocks.corruptCopyDestSuffix)
      ) {
        await actual.writeFile(dest, mocks.corruptContent);
        return;
      }
      return actual.copyFile(src, dest, mode);
    },
  };
});

// `store/paths` binds its home root from `os.homedir()` at module load.
const osHome = vi.hoisted(() => commandTest.fixture(() => ({ current: "" })));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

import type { CommandContext } from "../../runner/runner";

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;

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

function writeManifest(opts: {
  readonly liveBinaryPath: string;
  readonly stagedBinaryPath: string;
  readonly version: string;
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
        },
      },
      null,
      2,
    ),
    { encoding: "utf8", mode: 0o600 },
  );
  return manifestPath;
}

aroundEach(commandTest.run);

describe("host restart survives a CLI upgrade publication failure (Codex P1 #2)", () => {
  beforeEach(async () => {
    osHome.current = mkdtempSync(
      join(tmpdir(), "traycer-host-restart-publish-failed-test-"),
    );

    process.env.HOME = osHome.current;
    process.env.USERPROFILE = osHome.current;
    vi.resetModules();
    // HOME-safety guard: prove the redirect actually took before any test
    // can touch a real path under it.
    const { hostHomeDir } = await import("../../store/paths");
    expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
    mocks.controllerCalls = [];
    mocks.failRenameOnceFor = null;
    mocks.corruptCopyDestSuffix = null;
    mocks.corruptContent = "corrupted-bytes-not-matching-anything";
    await import("../host-restart");
  });

  afterEach(() => {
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
    vi.restoreAllMocks();
  });

  it("relaunches the service, does not throw, and the human output names the publication failure, even when the CLI swap could not be published", async () => {
    const liveBinaryPath = join(osHome.current, "bin", "traycer");
    mkdirSync(join(osHome.current, "bin"), { recursive: true });
    writeFileSync(liveBinaryPath, "original-live-bytes");

    const stagingDir = join(osHome.current, "staging");
    mkdirSync(stagingDir, { recursive: true });
    const stagedBinaryPath = join(stagingDir, "traycer-1.5.0");
    writeFileSync(stagedBinaryPath, "staged-new-bytes-1.5.0");

    const manifestPath = writeManifest({
      liveBinaryPath,
      stagedBinaryPath,
      version: "1.5.0",
    });

    mocks.failRenameOnceFor = { src: stagedBinaryPath, dest: liveBinaryPath };
    mocks.corruptCopyDestSuffix = ".traycer-upgrade-";

    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });

    // Must resolve, not reject - this is the regression: before the fix
    // the publish failure's CliError propagated out of this call and the
    // relaunch below never ran.
    const result = await command(fakeCtx());

    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
    expect(result.data).toMatchObject({
      restarted: true,
      cliUpgrade: {
        status: "publish-failed",
        stagedBinaryPath,
        livePath: liveBinaryPath,
      },
    });
    expect(result.human).toContain("could not publish");
    expect(result.human).toContain(stagedBinaryPath);
    expect(result.human).toContain(liveBinaryPath);
    expect(result.human).toContain("live binary unchanged");

    // The live binary was never touched - the whole point of the fix
    // this test is pinned to is that a bad copy does not corrupt it.
    expect(readFileSync(liveBinaryPath, "utf8")).toBe("original-live-bytes");

    const reread = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(reread.version).toBe("1.4.0");
    expect(reread.pendingUpgrade).not.toBeNull();
    expect(reread.pendingUpgrade.version).toBe("1.5.0");
    expect(existsSync(stagedBinaryPath)).toBe(true);
  });
});
