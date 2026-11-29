import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `cli finalize-upgrade`'s command-level wiring (Host Update Layer
// Redesign Tech Plan, "Windows CLI-finalize helper"): the swap +
// service-start run inside one `cli-lock` acquisition this leaf command
// takes itself (no caller wraps it - it's invoked directly by the
// detached finalize-helper script via the staged binary). On a lock
// timeout it writes NO marker, deferring to the existing
// `pendingUpgrade` for the next `host restart`.

const mocks = vi.hoisted(() => ({
  finalizeResult: { status: "no-pending" } as Record<string, unknown>,
  controllerCalls: [] as string[],
  serviceStartThrows: null as Error | null,
  lockCalls: [] as Array<{ reason: string; waitMs: number }>,
  lockThrows: null as Error | null,
  // Cross-mock ordering timeline for the Finding 6 orchestration test
  // (ticket-2 review round 1) - a SHARED array all three boundary mocks
  // below push into, so a single assertion can pin their relative order
  // (lock span must fully enclose finalize+start) instead of only each
  // mock's own call count.
  callOrder: [] as string[],
  // When set, the stub's start crosses the REAL service spawn edge, which is
  // what publishes the adoption proof - so the proof's origin becomes
  // observable in `publishedOrigins`. Off by default: every other case pins
  // command-level wiring and never publishes.
  crossSpawnEdge: false,
  publishedOrigins: [] as string[],
  credentialProvisionMock: vi.fn(),
  workerInput: null as string | null,
  observeWorkerMutation: null as (() => Promise<void>) | null,
}));

vi.mock("node:readline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:readline")>();
  const { Readable } = await import("node:stream");
  return {
    ...actual,
    createInterface: (options: import("node:readline").ReadLineOptions) =>
      actual.createInterface(
        mocks.workerInput === null
          ? options
          : { ...options, input: Readable.from([mocks.workerInput + "\n"]) },
      ),
  };
});

vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    maybeProvisionCredential: (
      ...args: Parameters<typeof actual.maybeProvisionCredential>
    ) => {
      mocks.callOrder.push("credential-provision");
      return mocks.credentialProvisionMock(...args);
    },
  };
});

vi.mock("../cli-upgrade", () => ({
  finalizePendingCliUpgrade: async () => {
    // Stands in for the real fs-rename `finalizePendingCliUpgrade`
    // performs when it resolves "finalised" - this suite mocks the call
    // itself out (re-testing the real rename belongs to cli-upgrade.
    // test.ts), but still marks WHEN it ran relative to the lock/service
    // markers below.
    mocks.callOrder.push("finalize-call");
    await mocks.observeWorkerMutation?.();
    return mocks.finalizeResult;
  },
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
        mocks.callOrder.push("service-start");
        if (mocks.serviceStartThrows !== null) throw mocks.serviceStartThrows;
        if (mocks.crossSpawnEdge) {
          const { atServiceSpawnEdge } =
            await import("../../service/spawn-edge");
          await atServiceSpawnEdge();
        }
      },
      startForWindowsRecovery: async () => {
        mocks.controllerCalls.push("guarded-start");
        mocks.callOrder.push("guarded-start");
        await mocks.observeWorkerMutation?.();
        if (mocks.serviceStartThrows !== null) throw mocks.serviceStartThrows;
      },
      restart: async () => {
        mocks.controllerCalls.push("restart");
      },
      hostStartAdoptionLabel: async (label: { id: string }) => label.id,
    }),
  };
});

// The real `publishHostStartAdoption` waits (up to 30s) for a service-
// manager child to ack a spawn that never happens under a stubbed
// controller. This suite pins `cli finalize-upgrade`'s command-level
// wiring, not the adoption handshake (that's `host-start-adoption.
// test.ts`), so replace it with an immediately-satisfied lease.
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

vi.mock("../../store/cli-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/cli-lock")>();
  return {
    ...actual,
    withCliLock: async <T>(
      opts: { reason: string; waitMs: number },
      fn: () => Promise<T>,
    ): Promise<T> => {
      mocks.lockCalls.push({ reason: opts.reason, waitMs: opts.waitMs });
      if (mocks.lockThrows !== null) throw mocks.lockThrows;
      mocks.callOrder.push("lock-enter");
      try {
        return await fn();
      } finally {
        mocks.callOrder.push("lock-exit");
      }
    },
  };
});

import type { CommandContext } from "../../runner/runner";

// `store/paths` binds its home root from `os.homedir()` at module load.
// Keep the environment mutation below, but redirect `homedir()` too.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
let workHome: string;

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

describe("cliFinalizeUpgradeCommand / runFinalizeUpgradeSwap", () => {
  beforeEach(() => {
    workHome = mkdtempSync(
      join(tmpdir(), "traycer-cli-finalize-upgrade-test-"),
    );
    osHome.current = workHome;
    process.env.HOME = workHome;
    process.env.USERPROFILE = workHome;
    // `store/paths` captures `homedir()` once at module load - drop the
    // module cache so each test's dynamic import sees its own tmp HOME.
    vi.resetModules();
    mocks.finalizeResult = { status: "no-pending" };
    mocks.controllerCalls = [];
    mocks.serviceStartThrows = null;
    mocks.lockCalls = [];
    mocks.lockThrows = null;
    mocks.workerInput = null;
    mocks.observeWorkerMutation = null;
    mocks.callOrder = [];
    mocks.crossSpawnEdge = false;
    mocks.publishedOrigins = [];
    mocks.credentialProvisionMock.mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    rmSync(workHome, { recursive: true, force: true });
  });

  function markerPath(): string {
    const dir = join(workHome, ".traycer", "cli");
    const receipt = existsSync(dir)
      ? readdirSync(dir).find((name) =>
          /^post-finalize\.[a-f0-9-]{36}\.json$/u.test(name),
        )
      : undefined;
    return join(dir, receipt ?? "post-finalize.json");
  }

  describe("receipt publication", () => {
    let writePostFinalizeMarkerFile: typeof import("../cli-finalize-upgrade").writePostFinalizeMarkerFile;
    let path: string;

    beforeEach(async () => {
      // Load after the outer hook resets the module cache and isolates the
      // home. Cold imports do not belong to the timed receipt race.
      ({ writePostFinalizeMarkerFile } =
        await import("../cli-finalize-upgrade"));
      const { newCliPostFinalizeReceiptPath } =
        await import("../../store/paths");
      path = newCliPostFinalizeReceiptPath("production");
    });

    it("publishes complete receipts exclusively if writers target the same attempt", async () => {
      const first = {
        status: "swapped",
        attemptedAt: "2026-05-01T00:00:00.000Z",
        livePath: "live.exe",
        stagedBinaryPath: "staged.exe",
        errorMessage: null,
        serviceStartError: null,
      } as const;
      const second = {
        ...first,
        status: "swap-failed",
        errorMessage: "the second attempt failed",
      } as const;

      const firstWrite = writePostFinalizeMarkerFile(path, first);
      const secondWrite = writePostFinalizeMarkerFile(path, second);
      const [one, two] = await Promise.allSettled([firstWrite, secondWrite]);

      expect([one.status, two.status].sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(
        one.status === "fulfilled" ? first : second,
      );
      expect(readdirSync(dirname(path))).toEqual([basename(path)]);
    });
  });

  it("on a finalised swap, starts the service and writes a 'swapped' marker", async () => {
    mocks.credentialProvisionMock.mockResolvedValue({
      kind: "active",
      minted: true,
    });
    mocks.finalizeResult = {
      status: "finalised",
      previousVersion: "1.4.0",
      version: "1.5.0",
      binaryPath: "/opt/traycer/cli/traycer",
    };

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    const result = await cliFinalizeUpgradeCommand(fakeCtx());

    expect(mocks.lockCalls.map(({ reason }) => reason)).toEqual([
      "cli-finalize-upgrade",
    ]);
    expect(mocks.controllerCalls).toEqual(["start"]);
    expect(result.data).toEqual({
      credentialProvision: { kind: "active" },
      status: "swapped",
      previousVersion: "1.4.0",
      version: "1.5.0",
      serviceStartError: null,
    });
    expect(result.human).toBe(
      "finalized cli upgrade 1.4.0 -> 1.5.0; host authorized",
    );
    expect(mocks.credentialProvisionMock).toHaveBeenCalledWith(
      expect.anything(),
      "start",
      null,
    );
    expect(existsSync(markerPath())).toBe(true);
    const marker = JSON.parse(readFileSync(markerPath(), "utf8"));
    expect(marker).toMatchObject({
      status: "swapped",
      livePath: "/opt/traycer/cli/traycer",
      serviceStartError: null,
    });
  });

  it("keeps a confirmed Windows swap successful when post-finalize receipt publication fails", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    if (platform === undefined) throw new Error("missing platform descriptor");
    Object.defineProperty(process, "platform", {
      ...platform,
      value: "win32",
    });
    try {
      const paths = await import("../../store/paths");
      const blocked = join(workHome, "blocked-receipt-directory");
      const receipt = join(blocked, "post-finalize.json");
      writeFileSync(blocked, "receipt parent is a file");
      vi.spyOn(paths, "newCliPostFinalizeReceiptPath").mockReturnValue(receipt);
      mocks.finalizeResult = {
        status: "finalised",
        previousVersion: "1.4.0",
        version: "1.5.0",
        binaryPath: join(workHome, "traycer.exe"),
      };

      const { buildCliFinalizeUpgradeCommand } =
        await import("../cli-finalize-upgrade");
      const result = await buildCliFinalizeUpgradeCommand({
        expectedStagedPath: join(workHome, "staged.exe"),
      })(fakeCtx());

      expect(mocks.callOrder).toEqual([
        "lock-enter",
        "finalize-call",
        "guarded-start",
        "lock-exit",
        "credential-provision",
      ]);
      expect(result.data).toEqual({
        status: "swapped",
        version: "1.5.0",
        previousVersion: "1.4.0",
        serviceStartError: null,
        serviceRestore: "started",
        credentialProvision: null,
      });
      expect(result.human).toBe("The CLI upgrade finished.");
      expect(readFileSync(blocked, "utf8")).toBe("receipt parent is a file");
      expect(existsSync(receipt)).toBe(false);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  // Finding 6 (ticket-2 review round 1): no test in this repo executes the
  // Windows finalize-helper's full real path (parent-exit wait -> staged-
  // executable invocation -> real staged->live rename -> service start) -
  // that's a genuine, currently-unclosed coverage gap, not a code bug the
  // review found. A real end-to-end run needs an actual Windows machine
  // (PowerShell + a live OS service); `test-windows-cli-exit` is a
  // `windows-latest` job in `.github/workflows/test.yml` now, but it runs
  // only the SEA build/smoke/exit-code checks, clients/shared's denied-read
  // vitest file, and the finalize-helper launch test
  // (`upgrade/__tests__/finalize-helper-launch.win32.test.ts`: the real
  // PowerShell handoff that arms the helper). None of them touches the
  // rename+service-start path this test is about. Adding a
  // `skipIf(win32)`-inverted test here would still never actually run
  // against that path in this environment and would be fake coverage, so
  // this suite does NOT add one - per the fixup ticket's own instruction,
  // this is recorded as an honest residual instead:
  //
  //   RESIDUAL: the real Windows rename+start path
  //   (`installer/install.ts`-analogous binary replace via
  //   `tryReplaceLiveBinary`, then `ServiceController.start` on a live
  //   Scheduled Task) is NOT exercised by any automated test. Verify
  //   manually on Windows before a release that touches
  //   `upgrade/finalize-helper.ts`, `commands/cli-finalize-upgrade.ts`, or
  //   `commands/cli-upgrade.ts`'s `tryReplaceLiveBinary`: stage a CLI
  //   upgrade, let a real `host restart` schedule the PowerShell helper,
  //   confirm the parent CLI process exit is detected, the staged binary
  //   becomes live, and the OS service starts successfully.
  //
  // What IS achievable and added below: an orchestration test that proves
  // the platform-agnostic ordering contract `cli-finalize-upgrade.ts`
  // itself owns - the swap (`finalize-call`, standing in for the real
  // fs-rename) happens BEFORE the service start, and the `cli-lock` span
  // (`lock-enter`/`lock-exit`) fully ENCLOSES both, with no release/
  // reacquire gap in between. This runs on every platform this repo's CI
  // actually has (Linux/macOS) and would catch an orchestration or lock-
  // scope regression regardless of OS - it just can't stand in for a real
  // Windows PowerShell + Scheduled Task run.
  it("publishes the service start's adoption proof as `maintenance`", async () => {
    // Lifecycle modes: this start completes the restart whose stop
    // released the CLI binary - a relaunch of a run that already existed -
    // so it records `maintenance` in the proof the supervisor consumes.
    mocks.finalizeResult = {
      status: "finalised",
      previousVersion: "1.4.0",
      version: "1.5.0",
      binaryPath: "/opt/traycer/cli/traycer",
    };
    mocks.crossSpawnEdge = true;

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    await cliFinalizeUpgradeCommand(fakeCtx());

    expect(mocks.controllerCalls).toEqual(["start"]);
    expect(mocks.publishedOrigins).toEqual(["maintenance"]);
  });

  it("orchestration: cli-lock spans the whole rename-then-service-start sequence in order, never released in between", async () => {
    mocks.finalizeResult = {
      status: "finalised",
      previousVersion: "1.4.0",
      version: "1.5.0",
      binaryPath: "/opt/traycer/cli/traycer",
    };

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    await cliFinalizeUpgradeCommand(fakeCtx());

    expect(mocks.callOrder).toEqual([
      "lock-enter",
      "finalize-call",
      "service-start",
      "lock-exit",
      "credential-provision",
    ]);
  });

  it("on a finalised swap where the service fails to start, records serviceStartError in both the outcome and the marker", async () => {
    mocks.finalizeResult = {
      status: "finalised",
      previousVersion: "1.4.0",
      version: "1.5.0",
      binaryPath: "/opt/traycer/cli/traycer",
    };
    mocks.serviceStartThrows = new Error("schtasks /Run failed");

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    const result = await cliFinalizeUpgradeCommand(fakeCtx());

    expect(result.data).toMatchObject({
      status: "swapped",
      serviceStartError: "schtasks /Run failed",
    });
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
    const marker = JSON.parse(readFileSync(markerPath(), "utf8"));
    expect(marker.serviceStartError).toBe("schtasks /Run failed");
  });

  it("on still-locked, writes a 'swap-failed' marker AND starts the service (Codex P1: the helper owns handing the host back on every path)", async () => {
    mocks.finalizeResult = {
      status: "still-locked",
      handoff: null,
      stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
      livePath: "/opt/traycer/cli/traycer",
      errorMessage: "binary still held by another process",
    };

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    const result = await cliFinalizeUpgradeCommand(fakeCtx());

    expect(mocks.controllerCalls).toEqual(["start"]);
    expect(result.data).toEqual({
      credentialProvision: null,
      status: "swap-failed",
      errorMessage: "binary still held by another process",
    });
    const marker = JSON.parse(readFileSync(markerPath(), "utf8"));
    expect(marker).toMatchObject({
      status: "swap-failed",
      errorMessage: "binary still held by another process",
      serviceStartError: null,
    });
  });

  it("on publish-failed, writes a 'swap-failed' marker carrying the errorMessage, collapses to the swap-failed outcome, AND starts the service (Codex P1 #2, then the follow-up P1 that generalised it to every failure path)", async () => {
    // `finalizePendingCliUpgrade` now catches publication failures
    // (full disk, unwritable dir, digest mismatch) instead of throwing,
    // so `restartWithPendingCliUpgradeFinalize` can still relaunch the
    // service. `runFinalizeUpgradeSwap` maps that outcome onto the same
    // `swap-failed` marker/status a still-locked swap gets - the live
    // binary is untouched and pendingUpgrade stands either way, so
    // readers of the marker (Doctor, a cross-version finalize helper)
    // don't need a new status to react to. And because THIS command is
    // the one that owns handing the host back on Windows (the restart
    // that scheduled it deliberately skips its own relaunch), a failed
    // swap must not also leave the service down.
    mocks.finalizeResult = {
      status: "publish-failed",
      stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
      livePath: "/opt/traycer/cli/traycer",
      errorMessage: "cross-device copy hash mismatch",
    };

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    const result = await cliFinalizeUpgradeCommand(fakeCtx());

    expect(mocks.controllerCalls).toEqual(["start"]);
    expect(result.data).toEqual({
      credentialProvision: null,
      status: "swap-failed",
      errorMessage: "cross-device copy hash mismatch",
    });
    const marker = JSON.parse(readFileSync(markerPath(), "utf8"));
    expect(marker).toMatchObject({
      status: "swap-failed",
      livePath: "/opt/traycer/cli/traycer",
      stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
      errorMessage: "cross-device copy hash mismatch",
      serviceStartError: null,
    });
  });

  it("on manifest-update-failed, starts the service and leaves a swapped marker for reconciliation", async () => {
    mocks.finalizeResult = {
      status: "manifest-update-failed",
      previousVersion: "1.4.0",
      version: "1.5.0",
      stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
      livePath: "/opt/traycer/cli/traycer",
      errorMessage: "manifest write failed: EACCES",
    };

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    const result = await cliFinalizeUpgradeCommand(fakeCtx());

    expect(mocks.controllerCalls).toEqual(["start"]);
    expect(result.data).toMatchObject({
      status: "manifest-update-failed",
      version: "1.5.0",
      errorMessage: "manifest write failed: EACCES",
      serviceStartError: null,
    });
    expect(JSON.parse(readFileSync(markerPath(), "utf8"))).toMatchObject({
      status: "swapped",
      livePath: "/opt/traycer/cli/traycer",
      stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
      errorMessage: "manifest write failed: EACCES",
      serviceStartError: null,
    });
  });

  it.each(["no-pending", "no-manifest"])(
    "on %s, writes no marker but still starts the service (this command only ever runs after a restart that stopped it and skipped its own relaunch)",
    async (status) => {
      mocks.finalizeResult = { status };

      const { cliFinalizeUpgradeCommand } =
        await import("../cli-finalize-upgrade");
      const result = await cliFinalizeUpgradeCommand(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["start"]);
      expect(result.data).toEqual({
        credentialProvision: null,
        status: "no-pending",
        serviceStartError: null,
      });
      expect(existsSync(markerPath())).toBe(false);
    },
  );

  it("on staged-binary-missing, keeps the distinct status, writes a 'swap-failed' marker naming the missing staged path, AND starts the service", async () => {
    mocks.finalizeResult = {
      status: "staged-binary-missing",
      stagedVersion: "1.5.0",
      stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
      livePath: "/opt/traycer/cli/traycer",
    };

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    const result = await cliFinalizeUpgradeCommand(fakeCtx());

    expect(mocks.controllerCalls).toEqual(["start"]);
    expect(result.data).toEqual({
      credentialProvision: null,
      status: "staged-binary-missing",
      stagedVersion: "1.5.0",
      stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
      livePath: "/opt/traycer/cli/traycer",
    });
    expect(existsSync(markerPath())).toBe(true);
    const marker = JSON.parse(readFileSync(markerPath(), "utf8"));
    expect(marker).toMatchObject({
      status: "swap-failed",
      livePath: "/opt/traycer/cli/traycer",
      stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
      errorMessage:
        "staged binary for 1.5.0 is missing at /opt/traycer/cli/traycer-1.5.0",
      serviceStartError: null,
    });
  });

  it.each([
    ["still-locked", "swap-failed"],
    ["staged-binary-missing", "staged-binary-missing"],
    ["no-pending", "no-pending"],
  ] as const)(
    "on %s, a service-start failure never masks the swap outcome - it's recorded as the marker's/outcome's serviceStartError instead",
    async (finalizeStatus, expectedOutcomeStatus) => {
      // The point: a failure ALREADY on the table (or a clean no-op) must
      // not be swallowed or overwritten just because handing the host
      // back also failed. `startServiceBestEffort` is best-effort by
      // design - see its doc comment - so this pins that contract for
      // every branch that calls it, not just the "swapped" happy path
      // `cli-finalize-upgrade.test.ts` already covered before this round.
      mocks.finalizeResult =
        finalizeStatus === "still-locked"
          ? {
              status: "still-locked",
              handoff: null,
              stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
              livePath: "/opt/traycer/cli/traycer",
              errorMessage: "binary still held by another process",
            }
          : finalizeStatus === "staged-binary-missing"
            ? {
                status: "staged-binary-missing",
                stagedVersion: "1.5.0",
                stagedBinaryPath: "/opt/traycer/cli/traycer-1.5.0",
                livePath: "/opt/traycer/cli/traycer",
              }
            : { status: "no-pending" };
      mocks.serviceStartThrows = new Error("schtasks /Run failed");

      const { cliFinalizeUpgradeCommand } =
        await import("../cli-finalize-upgrade");
      const result = await cliFinalizeUpgradeCommand(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["start"]);
      expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
      expect(result.data).toMatchObject({ status: expectedOutcomeStatus });

      if (finalizeStatus === "no-pending") {
        expect(result.data).toMatchObject({
          serviceStartError: "schtasks /Run failed",
        });
        const marker = JSON.parse(readFileSync(markerPath(), "utf8"));
        expect(marker).toMatchObject({
          status: "swap-failed",
          livePath: "",
          stagedBinaryPath: "",
          errorMessage:
            "no pending CLI upgrade remained when the finalize helper ran",
          serviceStartError: "schtasks /Run failed",
        });
      } else {
        const marker = JSON.parse(readFileSync(markerPath(), "utf8"));
        expect(marker.serviceStartError).toBe("schtasks /Run failed");
        // The original failure reason survives alongside it.
        expect(marker.errorMessage.length).toBeGreaterThan(0);
      }
    },
  );

  it("reports a non-detached cli-lock timeout without a marker or a swap", async () => {
    // `cli-finalize-upgrade.ts` checks `err instanceof CliError` against
    // the CliError class from ITS OWN post-vi.resetModules() import
    // generation - a CliError built from a top-level (pre-reset) import
    // would be a distinct class and fail that check. Import errors.ts
    // dynamically, in the same generation as the command under test.
    const { CLI_ERROR_CODES: freshCodes, cliError: freshCliError } =
      await import("../../runner/errors");
    mocks.lockThrows = freshCliError({
      code: freshCodes.CLI_LOCK_BUSY,
      message: "cli-lock busy",
      details: null,
      exitCode: 75,
    });

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    const result = await cliFinalizeUpgradeCommand(fakeCtx());

    expect(result.data).toEqual({
      credentialProvision: null,
      status: "lock-timeout",
    });
    expect(mocks.controllerCalls).toEqual([]);
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
    expect(existsSync(markerPath())).toBe(false);
  });

  it.each(["granted", "refused"] as const)(
    "uses one Windows recovery hold for the swap and Start (%s)",
    async (lock) => {
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      if (platform === undefined)
        throw new Error("missing platform descriptor");
      Object.defineProperty(process, "platform", {
        ...platform,
        value: "win32",
      });
      try {
        const { CLI_ERROR_CODES, cliError } =
          await import("../../runner/errors");
        const { writeHostInstallRecord } =
          await import("../../manifest/host-install");
        const { buildCliFinalizeUpgradeCommand } =
          await import("../cli-finalize-upgrade");
        const detached = buildCliFinalizeUpgradeCommand({
          expectedStagedPath: join(workHome, "staged.exe"),
          windowsWorkerReceiptId: "c3349888-373c-47cd-ab5a-0b415dc54dbd",
        });
        if (lock === "refused")
          mocks.lockThrows = cliError({
            code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
            message: `fixture lock held at ${workHome}`,
            details: { lockPath: workHome },
            exitCode: 75,
          });
        mocks.finalizeResult = {
          status: "finalised",
          previousVersion: "1.4.0",
          version: "1.5.0",
          binaryPath: join(workHome, "traycer.exe"),
        };
        await writeHostInstallRecord("production", {
          version: "1.4.0",
          runtimeVersion: null,
          platform: "win32",
          arch: "x64",
          installId: "restoration-recovery-fixture",
          installedAt: "2026-05-01T00:00:00Z",
          source: { kind: "local-file", value: join(workHome, "host.exe") },
          archiveSha256: null,
          executableSha256: null,
          signatureVerifiedAt: "2026-05-01T00:00:00Z",
          signatureKeyId: "fixture-key",
          sizeBytes: 10,
          executablePath: join(workHome, "host.exe"),
        });
        const { uptime } = await import("node:os");
        const incumbent = Buffer.from(
          JSON.stringify({ supervisor: null, runtime: null }),
        ).toString("base64url");
        const now = Math.floor(uptime() * 1000);
        const { writeStopIntent } = await import("../../host/stop-intent");
        const intent = await writeStopIntent("production", "restart");
        if (intent === null) throw new Error("Missing restart intent");
        mocks.workerInput = `restart swap ${now + 90_000} ${now} ${incumbent} ${intent.requestedAt} ${intent.requestedByPid}`;
        const { hostHomeDir } = await import("../../store/paths");
        const { updateAttemptLockPath } =
          await import("@traycer-clients/shared/host-update");
        const { readLockHolder } =
          await import("@traycer-clients/shared/host-lock/cross-process-lock");
        const tokens: string[] = [];
        mocks.observeWorkerMutation = async () => {
          const lock = await readLockHolder(
            updateAttemptLockPath(hostHomeDir("production")),
          );
          if (lock.kind !== "held" || lock.holder.token === null)
            throw new Error("The restart mutation lost its update contender");
          tokens.push(lock.holder.token);
        };
        const result = await detached(fakeCtx());

        expect(mocks.lockCalls).toHaveLength(1);
        expect(mocks.lockCalls[0]?.waitMs).toBeGreaterThan(30_000);
        expect(mocks.callOrder).toEqual(
          lock === "granted"
            ? ["lock-enter", "finalize-call", "guarded-start", "lock-exit"]
            : [],
        );
        if (lock === "granted") {
          expect(tokens).toHaveLength(2);
          expect(tokens[1]).toBe(tokens[0]);
          expect(result.data).toMatchObject({ swapStatus: "swapped" });
        } else {
          expect(result).toEqual({
            data: {
              swapStatus: "deferred",
              pendingStagedAtBase64: null,
              serviceObservation: { status: "not-ready" },
            },
            human: "",
            exitCode: 0,
          });
        }
      } finally {
        Object.defineProperty(process, "platform", platform);
      }
    },
  );

  it.each([
    ["malformed JSON", "{"],
    [
      "a schema-invalid incumbent",
      JSON.stringify({
        supervisor: { pid: "not-a-pid", identity: null },
        runtime: null,
      }),
    ],
  ] as const)(
    "refuses the real Windows worker command with unconfirmed admission for %s",
    async (_description, incumbentJson) => {
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      if (platform === undefined)
        throw new Error("missing platform descriptor");
      Object.defineProperty(process, "platform", {
        ...platform,
        value: "win32",
      });
      try {
        const { uptime } = await import("node:os");
        const { WINDOWS_RESTORE_UNCONFIRMED } =
          await import("../../service/windows-task-restoration");
        const { buildCliFinalizeUpgradeCommand } =
          await import("../cli-finalize-upgrade");
        const workerReceiptId = "1a9a0e42-a9b1-4ee4-b4a2-6c1898dcbf73";
        const incumbent = Buffer.from(incumbentJson).toString("base64url");
        const now = Math.floor(uptime() * 1000);
        mocks.workerInput = `restart swap ${now + 30_000} ${now} ${incumbent} 2026-11-29T00:00:00.000Z ${process.pid}`;
        const command = buildCliFinalizeUpgradeCommand({
          expectedStagedPath: join(workHome, "staged.exe"),
          windowsWorkerReceiptId: workerReceiptId,
        });

        const rejection: unknown = await command(fakeCtx()).catch(
          (cause: unknown) => cause,
        );

        expect(rejection).toMatchObject({
          message: WINDOWS_RESTORE_UNCONFIRMED,
        });
        expect(mocks.lockCalls).toEqual([]);
        expect(mocks.controllerCalls).toEqual([]);
        expect(mocks.callOrder).toEqual([]);
        expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
        expect(existsSync(markerPath())).toBe(false);
      } finally {
        Object.defineProperty(process, "platform", platform);
      }
    },
  );

  it.each(["plain", "receipt-write-failed", "receipt-collision"] as const)(
    "records an unconfirmed detached start without a second demand start (%s)",
    async (mode) => {
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      if (platform === undefined)
        throw new Error("missing platform descriptor");
      Object.defineProperty(process, "platform", {
        ...platform,
        value: "win32",
      });
      try {
        const { CLI_ERROR_CODES, cliError } =
          await import("../../runner/errors");
        const { buildCliFinalizeUpgradeCommand } =
          await import("../cli-finalize-upgrade");
        const paths = await import("../../store/paths");
        mocks.lockThrows = cliError({
          code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
          message: "fixture lock held",
          details: null,
          exitCode: 1,
        });
        const expected =
          "The service start could not be confirmed. Retry with 'traycer host start'.";
        const existingReceipt = JSON.stringify({
          status: "swapped",
          attemptedAt: "2026-05-01T00:00:00.000Z",
          livePath: join(workHome, "live.exe"),
          stagedBinaryPath: join(workHome, "other-staged.exe"),
          errorMessage: null,
          serviceStartError: null,
        });
        const blocked = join(workHome, "blocked-receipt-directory");
        const receipt =
          mode === "receipt-write-failed"
            ? join(blocked, "receipt.json")
            : paths.newCliPostFinalizeReceiptPath("production");
        if (mode === "receipt-write-failed") {
          writeFileSync(blocked, "existing file");
        } else if (mode === "receipt-collision") {
          mkdirSync(dirname(receipt), { recursive: true });
          writeFileSync(receipt, existingReceipt);
        }
        vi.spyOn(paths, "newCliPostFinalizeReceiptPath").mockReturnValue(
          receipt,
        );
        const result = await buildCliFinalizeUpgradeCommand({
          expectedStagedPath: join(workHome, "staged.exe"),
        })(fakeCtx());

        expect(mocks.controllerCalls).toEqual([]);
        expect(result.data).toMatchObject({
          status: "lock-timeout",
          serviceRestore: "restore-failed",
        });
        expect(result.human).toContain(expected);
        if (mode === "receipt-write-failed") {
          expect(result.data).toMatchObject({
            serviceRestoreReceiptErrorCode:
              "E_WINDOWS_RESTORE_RECEIPT_WRITE_FAILED",
          });
          expect(readFileSync(blocked, "utf8")).toBe("existing file");
        } else if (mode === "receipt-collision") {
          expect(result.data).not.toHaveProperty(
            "serviceRestoreReceiptErrorCode",
          );
          expect(readFileSync(receipt, "utf8")).toBe(existingReceipt);
        } else {
          expect(JSON.parse(readFileSync(receipt, "utf8"))).toMatchObject({
            status: "swap-failed",
            serviceStartError: expected,
          });
        }
      } finally {
        Object.defineProperty(process, "platform", platform);
      }
    },
  );

  it("on an active host-update attempt (E_HOST_UPDATE_ATTEMPT_ACTIVE), writes no marker, never runs the swap, and does not throw", async () => {
    // Mirrors the cli-lock-timeout test above: the catch in
    // `cli-finalize-upgrade.ts` maps BOTH `CLI_LOCK_BUSY` and
    // `HOST_UPDATE_ATTEMPT_ACTIVE` to the same deferred "lock-timeout"
    // outcome (exit 0). `withCliLock` is the seam this suite already uses
    // to inject a CliError from inside the contender's critical section -
    // the outer `withCliUpdateContender` unwraps whichever CliError
    // propagates out of it identically regardless of which layer actually
    // raised it, so reusing this seam with the other code is a faithful
    // regression test for the new mapping.
    const { CLI_ERROR_CODES: freshCodes, cliError: freshCliError } =
      await import("../../runner/errors");
    mocks.lockThrows = freshCliError({
      code: freshCodes.HOST_UPDATE_ATTEMPT_ACTIVE,
      message: "a host update attempt is in progress",
      details: null,
      exitCode: 75,
    });

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    const result = await cliFinalizeUpgradeCommand(fakeCtx());

    expect(result.data).toEqual({
      credentialProvision: null,
      status: "lock-timeout",
    });
    expect(result.exitCode).toBe(0);
    expect(mocks.controllerCalls).toEqual([]);
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
    expect(existsSync(markerPath())).toBe(false);
  });

  it("propagates a non-lock error from withCliLock instead of swallowing it", async () => {
    mocks.lockThrows = new Error("unexpected disk failure");

    const { cliFinalizeUpgradeCommand } =
      await import("../cli-finalize-upgrade");
    await expect(cliFinalizeUpgradeCommand(fakeCtx())).rejects.toThrow(
      "unexpected disk failure",
    );
  });
});
