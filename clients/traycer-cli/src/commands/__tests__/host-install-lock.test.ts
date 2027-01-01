import { useHome } from "../../../../../scripts/test-home";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandContext } from "../../runner/runner";

// Use a foreign lock holder to exercise real contention. Staging must
// finish outside the CLI lock, but commit must wait for release. Check
// --if-idle after acquisition to catch work started during the wait.
// If that check fails, discard staging without stopping or committing.
// Plain install skips this probe. Mock extraction and download here.

const mocks = vi.hoisted(() => ({
  stageCalls: [] as string[],
  commitCalls: [] as string[],
  discardCalls: [] as string[],
  busyOverride: null as "busy" | null,
}));

// `host install` gates the store-format floor with `consultRegistry: true`
// before staging, and the floor's `lookupPublishedStoreFormats` fetches the
// LIVE `versions.json` from GitHub Releases through the real `fetchText` -
// four attempts with backoff on a miss, under a 5 s watchdog that equals
// vitest's default test timeout. Both cases here reached it (audited with a
// fetch-logging preload, 2026-09-14). Stubbed to an unreachable registry so
// the floor resolves from its fixed table and this suite never touches the
// network; the sibling `host-update-downgrade.test.ts` does the same.
vi.mock("../../registry/fetch-resource", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../registry/fetch-resource")>();
  return {
    ...actual,
    fetchText: async () => {
      throw new Error("registry unreachable in this sandbox");
    },
  };
});

vi.mock("../../installer", () => ({
  // Inline the empty swap hooks to keep this factory independent of the
  // real installer.
  NO_INSTALL_PHASE_HOOKS: {
    beforeSwapCommit: async () => {},
    afterSwap: async () => {},
  },
  stageHostInstallSource: async () => {
    mocks.stageCalls.push("stage");
    const stagingDir = join(workHome, "staging-dir");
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
  commitHostInstallSource: async () => {
    mocks.commitCalls.push("commit");
    return {
      record: {
        installId: "install-2.0.0",
        version: "2.0.0",
        runtimeVersion: null,
        platform: "darwin",
        arch: "arm64",
        installedAt: "2026-01-01T00:00:00.000Z",
        source: { kind: "registry", value: "2.0.0" },
        archiveSha256: "b".repeat(64),
        signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
        signatureKeyId: "test-key",
        sizeBytes: 1,
        executablePath: "/tmp/traycer-host",
      },
      previous: null,
      installGeneration: "id:install-2.0.0",
    };
  },
  discardStagedHostInstallSource: async () => {
    mocks.discardCalls.push("discard");
  },
}));

// The contender facade imports the concrete installer directly. Mock
// both paths to prevent valid staged bytes from reaching a real install.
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

vi.mock("../../service/install-lifecycle", () => ({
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
}));

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async () => {
    if (mocks.busyOverride === "busy") {
      throw Object.assign(new Error("host is busy"), { code: "E_HOST_BUSY" });
    }
  },
}));

// Bun can cache the startup home. Mock homedir directly to avoid contending
// for the operator's live CLI lock. Redirect HOME too for direct readers.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

let restoreHome: (() => void) | undefined;
let workHome: string;

function waitForFile(path: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (existsSync(path)) {
        resolve();
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error(`timed out waiting for ${path}`));
        return;
      }
      setTimeout(poll, 20);
    };
    poll();
  });
}

// See host-restart-lock.test.ts's identical helper: the "exit" listener
// must be registered immediately, not lazily - the worker can legitimately
// exit within milliseconds of the release barrier.
function spawnLockWorker(
  workerScript: string,
  env: Record<string, string>,
): {
  readonly child: ChildProcessWithoutNullStreams;
  readonly exited: Promise<number | null>;
} {
  const child = spawn("bun", ["run", workerScript], {
    env: { ...process.env, ...env },
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  return { child, exited };
}

const WORKER_SCRIPT = join(
  __dirname,
  "..",
  "..",
  "store",
  "__tests__",
  "fixtures",
  "cli-lock-worker.ts",
);

describe.skipIf(process.platform === "win32")(
  "host install - genuine cli-lock contention",
  () => {
    beforeEach(() => {
      workHome = mkdtempSync(join(tmpdir(), "traycer-host-install-lock-test-"));
      osHome.current = workHome;
      restoreHome = useHome(workHome);
      // `store/paths` captures `homedir()` once at module load - drop the
      // module cache so the dynamic imports below see this test's own
      // tmp HOME (the mocked `node:os.homedir()` above, not the real one).
      vi.resetModules();
      mocks.stageCalls = [];
      mocks.commitCalls = [];
      mocks.discardCalls = [];
      mocks.busyOverride = null;
    });

    afterEach(() => {
      restoreHome?.();
      rmSync(workHome, { recursive: true, force: true });
    });

    it("stages without waiting on the lock, then blocks behind a foreign lock holder and commits only after it releases", async () => {
      const { cliLockPath, ensureCliInstallHomeDir } =
        await import("../../store/paths");
      await ensureCliInstallHomeDir("production");
      const lockPath = cliLockPath("production");

      const holdBarrierDir = mkdtempSync(
        join(tmpdir(), "traycer-install-lock-barrier-"),
      );
      const { exited } = spawnLockWorker(WORKER_SCRIPT, {
        WORKER_LOCK_PATH: lockPath,
        WORKER_MARKER_DIR: holdBarrierDir,
        WORKER_LABEL: "foreign-holder",
        WORKER_HOLD_BARRIER_DIR: holdBarrierDir,
      });

      try {
        await waitForFile(join(holdBarrierDir, "held"));

        const { buildHostInstallCommand } = await import("../host-install");
        const command = buildHostInstallCommand({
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
        });
        const pending = command(fakeCtx());

        // Staging happens outside the lock - it must complete even while
        // the foreign holder still owns the lock on disk.
        await waitForCallCount(() => mocks.stageCalls.length, 1);

        // Give the command every chance to (wrongly) proceed to commit
        // while the worker still genuinely holds the lock on disk.
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(mocks.commitCalls).toEqual([]);

        writeFileSync(join(holdBarrierDir, "release"), "");
        const result = await pending;
        expect(mocks.commitCalls).toEqual(["commit"]);
        expect(result.data).toMatchObject({
          version: "2.0.0",
          installGeneration: "id:install-2.0.0",
        });
      } finally {
        expect(await exited).toBe(0);
        rmSync(holdBarrierDir, { recursive: true, force: true });
      }
    }, 20_000);

    it("--if-idle probes AFTER lock acquisition: an agent that starts busy while install is still waiting behind a foreign holder is still caught, and the staged temp is discarded", async () => {
      const { cliLockPath, ensureCliInstallHomeDir } =
        await import("../../store/paths");
      await ensureCliInstallHomeDir("production");
      const lockPath = cliLockPath("production");

      const holdBarrierDir = mkdtempSync(
        join(tmpdir(), "traycer-install-lock-barrier-idle-"),
      );
      const { exited } = spawnLockWorker(WORKER_SCRIPT, {
        WORKER_LOCK_PATH: lockPath,
        WORKER_MARKER_DIR: holdBarrierDir,
        WORKER_LABEL: "foreign-holder",
        WORKER_HOLD_BARRIER_DIR: holdBarrierDir,
      });

      try {
        await waitForFile(join(holdBarrierDir, "held"));

        const { buildHostInstallCommand } = await import("../host-install");
        const command = buildHostInstallCommand({
          team: null,
          versionRequest: "2.0.0",
          fromPath: null,
          bundledPath: null,
          enableLinger: true,
          allowSelfInvocation: false,
          noServiceRegister: false,
          ifIdle: true,
          force: false,
          attemptAdoption: null,
          lifecycleOrigin: "terminal",
          acceptStoreFormatLoss: false,
        });
        const pending = command(fakeCtx());

        await waitForCallCount(() => mocks.stageCalls.length, 1);

        // Make the host busy while the worker holds the lock. A probe before
        // the wait would miss the change.
        await new Promise((resolve) => setTimeout(resolve, 100));
        mocks.busyOverride = "busy";

        writeFileSync(join(holdBarrierDir, "release"), "");
        await expect(pending).rejects.toMatchObject({ code: "E_HOST_BUSY" });
        expect(mocks.commitCalls).toEqual([]);
        expect(mocks.discardCalls).toEqual(["discard"]);
      } finally {
        expect(await exited).toBe(0);
        rmSync(holdBarrierDir, { recursive: true, force: true });
      }
    }, 20_000);
  },
);

function waitForCallCount(read: () => number, expected: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (read() >= expected) {
        resolve();
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error(`timed out waiting for call count ${expected}`));
        return;
      }
      setTimeout(poll, 20);
    };
    poll();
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
