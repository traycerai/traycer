import { useHome } from "../../../../../scripts/test-home";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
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
  type Mock,
} from "vitest";
import { writeAttemptRecordForEnvironment } from "./attempt-record-test-support";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { MINIMUM_HOST_VERSION } from "@traycer/protocol/host/minimum-host-version";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { ProgressInfo } from "../../runner/output";

// `host restart`'s command-level wiring (Host Update Layer Redesign Tech
// Plan, "Lifecycle lock coverage" + "host restart --if-idle"): the whole
// marker-reconcile -> stop -> finalize -> start sequence runs inside ONE
// `cli-lock` acquisition, and `--if-idle` gates immediately before it
// with a fresh busy probe. `restartWithPendingCliUpgradeFinalize` itself
// is already covered end-to-end (stub controller, real manifest I/O)
// by host-restart-finalize.test.ts - these tests only need to prove the
// NEW command-level wrapping (lock span, ordering, --if-idle gating),
// so the service controller is stubbed here too.

const commandTest = await vi.hoisted(async () => {
  const { createCommandTestScope } = await import("./command-test-scope");
  return createCommandTestScope();
});

const mocks = vi.hoisted(() =>
  commandTest.fixture(() => ({
    controllerCalls: [] as string[],
    lockEvents: [] as string[],
    helperEvents: [] as string[],
    commitFails: false,
    afterCommitWrite: null as (() => Promise<void>) | null,
    beforeCliLock: null as (() => void) | null,
    // Runs at the marker-reconciliation step - after the admission checks and
    // before the stop - so a test can publish a host in that window.
    afterAdmission: null as (() => Promise<void>) | null,
    // Runs once the stub's stop has completed, before the relaunch.
    afterStop: null as (() => Promise<void>) | null,
    realWindowsControl: false,
    schedulerFixturePid: null as number | null,
    fallbackSupervisorPid: null as number | null,
    shortRecoveryReadinessWait: false,
    ownerAcknowledged: true,
    // When set, the stub's relaunch issues a launch through the same edges a
    // platform controller does (spawn edge, authority check, the stop-target's
    // launch wrapper) and runs this inside the launching call.
    launchCall: null as (() => Promise<void>) | null,
    launches: 0,
    // Replaces the stub with a real platform controller over a recording runner.
    realController: null as import("../../service").ServiceController | null,
    // Answers a real controller's cooperative stop in place of a host.
    cooperativeStop: null as
      | (() => import("../../service/platforms/desktop-agent-shutdown").CooperativeShutdownOutcome)
      | null,
    // Answers a publication of the host-start adoption proof with the spawn
    // acknowledgement wait of that publication (counting from 1).
    spawnWaitFor: null as
      | ((publication: number) => Promise<() => Promise<void>>)
      | null,
    busyOverride: null as "busy" | null,
    busyCalls: [] as Array<string | undefined>,
    lockCalls: [] as Array<{ reason: string }>,
    stopForRestartForceValues: [] as boolean[],
    // When set, the stub's relaunch crosses the REAL service spawn edge, which
    // is what publishes the adoption proof - so the proof's origin becomes
    // observable in `publishedOrigins`. Off by default: every other case pins
    // command-level wiring and never publishes.
    crossSpawnEdge: false,
    publishedOrigins: [] as string[],
    credentialProvisionMock: vi.fn().mockResolvedValue({
      kind: "active",
      minted: true,
    }),
    publicationAdmissions: [] as Array<
      Parameters<
        typeof import("../../upgrade/windows-cli-publication").admitWindowsCliPublication
      >[0]
    >,
    platform: null as NodeJS.Platform | null,
    scheduleCalls: [] as Array<
      Parameters<
        typeof import("../../upgrade/finalize-helper").scheduleFinalizationHelper
      >[0]
    >,
    scheduleOutcome: null as
      | import("../../upgrade/finalize-helper").ScheduleHelperResult
      | null,
    schedulePromise: null as Promise<
      import("../../upgrade/finalize-helper").ScheduleHelperResult
    > | null,
    scheduleReached: null as (() => void) | null,
    connectFails: false,
    connectAttempts: 0,
  })),
);

vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    maybeProvisionCredential: (
      ...args: Parameters<typeof actual.maybeProvisionCredential>
    ) => mocks.credentialProvisionMock(...args),
  };
});

vi.mock("../../upgrade/windows-cli-publication", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../upgrade/windows-cli-publication")
    >();
  return {
    ...actual,
    admitWindowsCliPublication: async (
      ...args: Parameters<typeof actual.admitWindowsCliPublication>
    ) => {
      mocks.publicationAdmissions.push(args[0]);
      return { kind: "admitted" as const, sha256: null };
    },
  };
});

vi.mock("../../store/process-identity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/process-identity")>();
  return {
    ...actual,
    getPublishedProcessIdentityVerdict: (
      pid: number,
      identity:
        | import("@traycer/protocol/host/lifecycle").ProcessStartIdentity
        | null,
    ) =>
      pid === mocks.schedulerFixturePid
        ? Promise.resolve("current")
        : actual.getPublishedProcessIdentityVerdict(pid, identity),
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
      environment: import("../../runner/environment").Environment,
      deps: import("../../host/service-supervisor-relaunch").SupervisorRelaunchWaitDeps,
    ) =>
      actual.waitForSupervisorRelaunch(
        environment,
        mocks.shortRecoveryReadinessWait
          ? { ...deps, waitMs: Math.min(deps.waitMs, 100), pollIntervalMs: 10 }
          : deps,
      ),
    findLiveServiceSupervisor: (
      environment: import("../../runner/environment").Environment,
    ) =>
      mocks.fallbackSupervisorPid === null
        ? actual.findLiveServiceSupervisor(environment)
        : Promise.resolve({ supervisorPid: mocks.fallbackSupervisorPid }),
  };
});

vi.mock(
  "../../service/platforms/desktop-agent-shutdown",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../service/platforms/desktop-agent-shutdown")
      >();
    return {
      ...actual,
      requestCooperativeShutdownReporting: (
        ...args: Parameters<typeof actual.requestCooperativeShutdownReporting>
      ) =>
        mocks.cooperativeStop === null
          ? actual.requestCooperativeShutdownReporting(...args)
          : Promise.resolve(mocks.cooperativeStop()),
    };
  },
);

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => {
      const controller = mocks.realController ?? {
        install: async () => undefined,
        uninstall: async () => undefined,
        status: async () => ({
          state: "stopped" as const,
          version: null,
          listenUrl: null,
          pid: null,
        }),
        relaunchRegistration: async () => ({ kind: "registered" as const }),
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
          options: import("../../service").StopServiceOptions,
        ) => {
          mocks.controllerCalls.push("stopForRestart");
          mocks.stopForRestartForceValues.push(options.force);
          if (mocks.afterStop !== null) await mocks.afterStop();
          return { forcedRecycle: false };
        },
        relaunchAfterRestart: async () => {
          mocks.controllerCalls.push("relaunchAfterRestart");
          if (mocks.crossSpawnEdge) {
            const { atServiceSpawnEdge } =
              await import("../../service/spawn-edge");
            await atServiceSpawnEdge();
          }
          const launchCall = mocks.launchCall;
          if (launchCall !== null) {
            const { atServiceSpawnEdge } =
              await import("../../service/spawn-edge");
            const { verifyServiceMutationAuthority } =
              await import("../../service/mutation-authority");
            const { runAtStopTargetEdge } =
              await import("../../service/stop-target");
            await atServiceSpawnEdge();
            await verifyServiceMutationAuthority();
            await runAtStopTargetEdge(async () => {
              mocks.launches += 1;
              await launchCall();
            });
            // A later service call of the same command, against the host the
            // launch brought up.
            await verifyServiceMutationAuthority();
          }
        },
        hostStartAdoptionLabel: async (label: { id: string }) => label.id,
        takeoverDesktopRegistration: async () => ({
          kind: "not-applicable" as const,
        }),
        retireCompetingRegistration: async () => ({
          kind: "not-applicable" as const,
        }),
      };
      return mocks.platform === "win32"
        ? actual.withStopIntent(controller)
        : controller;
    },
  };
});

// The real `publishHostStartAdoption` waits (up to 30s) for a service-
// manager child to ack a spawn that never happens under a stubbed
// controller. This suite pins `host restart`'s command-level wiring, not
// the adoption handshake (that's `host-start-adoption.test.ts`), so
// replace it with an immediately-satisfied lease.
vi.mock("../../host/host-start-adoption", () => ({
  publishHostStartAdoption: async (
    _capability: unknown,
    _contenderOptions: unknown,
    _serviceLabel: string,
    origin: string,
  ) => {
    mocks.publishedOrigins.push(origin);
    return {
      waitForSpawn:
        mocks.spawnWaitFor === null
          ? async () => undefined
          : await mocks.spawnWaitFor(mocks.publishedOrigins.length),
      cancel: async () => undefined,
    };
  },
}));

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async (environment: string | undefined) => {
    mocks.busyCalls.push(environment);
    if (mocks.busyOverride === "busy") {
      throw Object.assign(new Error("host is busy"), { code: "E_HOST_BUSY" });
    }
  },
}));

vi.mock("../../store/cli-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/cli-lock")>();
  return {
    ...actual,
    withCliLock: async <T>(
      opts: { reason: string },
      fn: () => Promise<T>,
    ): Promise<T> => {
      mocks.lockCalls.push({ reason: opts.reason });
      if (opts.reason === "host-restart" && mocks.beforeCliLock !== null) {
        await Promise.resolve();
        mocks.beforeCliLock();
      }
      const result = await fn();
      mocks.lockEvents.push("lock released");
      return result;
    },
  };
});

vi.mock("../../upgrade/finalize-helper", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../upgrade/finalize-helper")>();
  return {
    ...actual,
    scheduleFinalizationHelper: (
      ...args: Parameters<typeof actual.scheduleFinalizationHelper>
    ) => {
      mocks.scheduleCalls.push(args[0]);
      mocks.scheduleReached?.();
      if (mocks.schedulePromise !== null) return mocks.schedulePromise;
      return mocks.scheduleOutcome === null
        ? actual.scheduleFinalizationHelper(...args)
        : Promise.resolve(mocks.scheduleOutcome);
    },
    connectWindowsRestartControl: async (
      ...args: Parameters<typeof actual.connectWindowsRestartControl>
    ) => {
      mocks.connectAttempts += 1;
      if (mocks.realWindowsControl)
        return actual.connectWindowsRestartControl(...args);
      if (mocks.connectFails) throw new Error("pipe connect failed");
      return {
        begin: async () => {
          expect(mocks.controllerCalls).toEqual([]);
          if (!mocks.ownerAcknowledged)
            throw new Error("No owned acknowledgement");
          mocks.helperEvents.push("owned");
        },
        stopped: async () => {
          expect(mocks.controllerCalls).toEqual(["stopForRestart"]);
          mocks.helperEvents.push("stopped");
          return "taking" as const;
        },
        close: () => {
          mocks.helperEvents.push("closed");
        },
      };
    },
    defaultWriteImpl: async (
      ...args: Parameters<typeof actual.defaultWriteImpl>
    ) => {
      if (args[0].endsWith(".committed")) {
        mocks.helperEvents.push("commit");
        if (mocks.commitFails) throw new Error(`write denied at ${args[0]}`);
      }
      await actual.defaultWriteImpl(...args);
      if (args[0].endsWith(".committed")) await mocks.afterCommitWrite?.();
    },
    reconcilePostFinalizeMarker: async (
      ...callArgs: Parameters<typeof actual.reconcilePostFinalizeMarker>
    ) => {
      if (mocks.afterAdmission !== null) await mocks.afterAdmission();
      return actual.reconcilePostFinalizeMarker(...callArgs);
    },
  };
});

import type { CommandContext, CommandFn } from "../../runner/runner";

// `store/paths` binds its home root from `os.homedir()` at module load.
// Keep the environment mutation below, but redirect `homedir()` too.
const osHome = vi.hoisted(() => commandTest.fixture(() => ({ current: "" })));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => osHome.current || actual.tmpdir(),
    platform: () => mocks.platform ?? actual.platform(),
  };
});

let restoreHome: (() => void) | undefined;

type RestartProgress = Mock<(info: ProgressInfo) => void>;

function createFakeCtx(json: boolean): CommandContext & {
  readonly progress: RestartProgress;
} {
  const progress = vi.fn();
  return {
    runtime: {
      json,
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
    progress,
  };
}

function fakeCtx(): CommandContext {
  return createFakeCtx(false);
}

function fakeJsonCtx(): {
  readonly ctx: CommandContext;
  readonly progress: RestartProgress;
} {
  const ctx = createFakeCtx(true);
  return { ctx, progress: ctx.progress };
}

function expectWindowsParentFallback(progress: RestartProgress): void {
  const stages = progress.mock.calls.map(([event]) => event.stage);
  expect(stages).toContain("windows-restart-helper-parent-fallback");
}

// Returns the record it wrote so callers can compute the SAME
// `installGeneration` a matching park's claim would carry
// (`encodeInstallGeneration(record)`) - never a hand-rebuilt literal, for the
// exact reason `install-generation.ts` warns about: a per-site copy of the
// four fields is how the claim baseline and this fixture would drift apart
// silently.
async function writeInstallRecordForAttestation(): Promise<HostInstallRecord> {
  const { writeHostInstallRecord } =
    await import("../../manifest/host-install");
  const record: HostInstallRecord = {
    installId: "restart-attestation-install",
    version: "1.7.0",
    runtimeVersion: null,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: "1.7.0" },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: join(osHome.current, "host", "traycer-host"),
    executableSha256: null,
  };
  await writeHostInstallRecord("production", record);
  return record;
}

aroundEach(commandTest.run);

describe("buildHostRestartCommand", () => {
  beforeEach(async () => {
    osHome.current = mkdtempSync(
      join(tmpdir(), "traycer-host-restart-cmd-test-"),
    );

    restoreHome = useHome(osHome.current);
    // `store/paths` captures `homedir()` once at module load - drop the
    // module cache so each test (and the dynamic import below) sees its
    // own tmp HOME, matching host-restart-finalize.test.ts's pattern.
    vi.resetModules();
    // HOME-safety guard: prove the redirect actually took before any test
    // can touch a real path under it.
    const { hostHomeDir } = await import("../../store/paths");
    expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
    await import("../host-restart");
    await import("../cli-finalize-upgrade");
    await import("../host-stop");
  });

  afterEach(() => {
    restoreHome?.();
    rmSync(osHome.current, { recursive: true, force: true });
  });

  it("wraps the whole restart in one cli-lock acquisition, without a busy probe by default", async () => {
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    await command(fakeCtx());

    expect(mocks.lockCalls).toEqual([{ reason: "host-restart" }]);
    expect(mocks.busyCalls).toHaveLength(0);
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
  });

  it("closes by naming the job it drove on a Desktop-managed Mac, through the real controller", async () => {
    const { createMacosController } =
      await import("../../service/platforms/macos");
    const agentPrint = [
      "gui/501/ai.traycer.host.agent = {",
      "\tpath = (submitted by smd.347)",
      "\ttype = Submitted",
      "\tmanaged_by = com.apple.xpc.ServiceManagement",
      "\tstate = running",
      "\tpid = 89066",
      "}",
      "",
    ].join("\n");
    const launchctl: string[] = [];
    mocks.realController = createMacosController(async (_command, args) => {
      launchctl.push(args.join(" "));
      mocks.lockEvents.push(args[0] ?? "");
      return args[0] === "print" && args[1]?.endsWith(".agent") === true
        ? { stdout: agentPrint, stderr: "", exitCode: 0 }
        : { stdout: "", stderr: "", exitCode: 0 };
    });
    const { buildHostRestartCommand } = await import("../host-restart");

    const result = await buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    })(fakeCtx());

    expect(result.human).toBe(
      "requested restart for service 'ai.traycer.host.agent'; host authorized",
    );
    expect(result.data).toMatchObject({ label: "ai.traycer.host" });
    const jobs = launchctl.map((call) => call.split("/").at(-1));
    expect(new Set(jobs)).toEqual(new Set(["ai.traycer.host.agent"]));
    expect(
      launchctl.filter((call) => call.startsWith("kickstart")),
    ).toHaveLength(1);
    // The closing line's own read, under the lock that excluded a takeover.
    expect(mocks.lockEvents.slice(-3)).toEqual([
      "kickstart",
      "print",
      "lock released",
    ]);
  });

  it("macOS: a CLI label still loaded after its plist is gone is stopped and kickstarted through the real controller", async () => {
    const { createMacosController } =
      await import("../../service/platforms/macos");
    const { serviceLabelFor } = await import("../../service/label");
    const label = serviceLabelFor("production");
    const calls: string[] = [];
    const controller = createMacosController(async (_command, args) => {
      calls.push(args.join(" "));
      if (args[0] === "print" && args[1]?.endsWith(".agent") === true) {
        return { stdout: "", stderr: "not loaded", exitCode: 113 };
      }
      if (args[0] === "print") {
        return {
          stdout: `gui/501/${label.id} = {\n\ttype = LaunchAgent\n\tstate = running\n}\n`,
          stderr: "",
          exitCode: 0,
        };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    });
    mocks.realController = controller;
    await expect(controller.status(label)).resolves.toMatchObject({
      state: "not-installed",
    });
    const { buildHostRestartCommand } = await import("../host-restart");

    await buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    })(fakeCtx());

    expect(calls.some((call) => call.startsWith("kill "))).toBe(true);
    expect(
      calls.some(
        (call) => call.startsWith("kickstart ") && call.endsWith(label.id),
      ),
    ).toBe(true);
    expect(
      calls.some(
        (call) =>
          call.startsWith("kickstart ") && call.endsWith(`${label.id}.agent`),
      ),
    ).toBe(false);
  });

  it.each([false, true])(
    "macOS: restart refuses before stop and leaves the published host untouched when neither label is loaded (%s)",
    async (plistPresent) => {
      const { createMacosController } =
        await import("../../service/platforms/macos");
      const { serviceLabelFor, serviceManifestPath } =
        await import("../../service/label");
      const { hostPidMetadataPath } = await import("../../store/paths");
      const { readProcessStartIdentity } =
        await import("../../store/process-identity");
      const label = serviceLabelFor("production");
      const child = spawn(
        process.execPath,
        ["-e", "setInterval(() => undefined, 1000);"],
        { stdio: "ignore" },
      );
      const pidPath = hostPidMetadataPath("production");
      try {
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        if (child.pid === undefined)
          throw new Error("fixture host did not spawn");
        const identity = readProcessStartIdentity(child.pid);
        if (identity === null)
          throw new Error("fixture host has no start identity");
        mkdirSync(dirname(pidPath), { recursive: true });
        const pidRecord = JSON.stringify({
          pid: child.pid,
          hostId: "fixture-host",
          version: "2.0.0",
          websocketUrl: "ws://127.0.0.1:54999/rpc",
          startedAt: "2026-01-01T00:00:00.000Z",
          processStartIdentity: identity,
        });
        writeFileSync(pidPath, pidRecord, "utf8");
        if (plistPresent) {
          const path = serviceManifestPath(label);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, '<?xml version="1.0"?><plist/>', "utf8");
        }
        const calls: string[] = [];
        const controller = createMacosController(async (_command, args) => {
          calls.push(args.join(" "));
          return {
            stdout: "",
            stderr: "Could not find specified service",
            exitCode: 113,
          };
        });
        mocks.realController = controller;
        await expect(controller.status(label)).resolves.toMatchObject({
          state: plistPresent ? "running" : "not-installed",
        });
        const { buildHostRestartCommand } = await import("../host-restart");
        const restart = buildHostRestartCommand({
          ifIdle: false,
          force: false,
          deferIfParked: false,
          expectedHost: null,
          lifecycleOrigin: "terminal",
        });

        await expect(restart(fakeCtx())).rejects.toMatchObject({
          code: "E_SERVICE_CONTROL_FAILED",
          message: expect.stringContaining(
            "no job loaded under either host label",
          ),
        });

        expect(calls.every((call) => call.startsWith("print "))).toBe(true);
        expect(child.exitCode).toBeNull();
        expect(child.signalCode).toBeNull();
        expect(
          await (await import("node:fs/promises")).readFile(pidPath, "utf8"),
        ).toBe(pidRecord);
        expect(mocks.controllerCalls).toEqual([]);
      } finally {
        child.kill();
        rmSync(pidPath, { force: true });
      }
    },
  );

  it.each(["loaded", "not-found"] as const)(
    "Linux: host restart follows systemd LoadState=%s after the unit file is gone",
    async (loadState) => {
      const { createLinuxController } =
        await import("../../service/platforms/linux");
      const calls: string[] = [];
      mocks.realController = createLinuxController(async (_command, args) => {
        calls.push(args.join(" "));
        return {
          stdout: args.includes("--property=LoadState") ? loadState : "",
          stderr: "",
          exitCode: 0,
        };
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const restart = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });

      if (loadState === "loaded") {
        await expect(restart(fakeCtx())).resolves.toMatchObject({
          data: { restarted: true },
        });
        expect(calls).toContain("--user restart ai.traycer.host.service");
      } else {
        await expect(restart(fakeCtx())).rejects.toMatchObject({
          code: "E_SERVICE_CONTROL_FAILED",
          message: expect.stringContaining(
            "no 'ai.traycer.host.service' unit loaded",
          ),
        });
      }
      if (loadState === "not-found") {
        expect(calls.some((call) => /--user (kill|stop) /.test(call))).toBe(
          false,
        );
      }
    },
  );

  it("Linux: host restart starts the unit that systemd is already relaunching after a cooperative stop", async () => {
    const { createLinuxController } =
      await import("../../service/platforms/linux");
    let unitState = "ActiveState=active\nSubState=running";
    mocks.cooperativeStop = () => {
      unitState = "ActiveState=activating\nSubState=auto-restart";
      return { kind: "stopped" };
    };
    const changes: string[] = [];
    mocks.realController = createLinuxController(async (_command, args) => {
      if (args[1] !== "show") changes.push(args.slice(1).join(" "));
      return {
        stdout: args.includes("--property=LoadState")
          ? "loaded"
          : `${unitState}\nInvocationID=run-a\n`,
        stderr: "",
        exitCode: 0,
      };
    });
    const { buildHostRestartCommand } = await import("../host-restart");

    await expect(
      buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      })(fakeCtx()),
    ).resolves.toMatchObject({ data: { restarted: true } });

    expect(changes).toEqual(["start ai.traycer.host.service"]);
  });

  it("records a restart that resumes after another fixture in its original case", async () => {
    const { buildHostRestartCommand } = await import("../host-restart");
    const restart = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    const releaseFirst = Promise.withResolvers<void>();
    const firstRecorder = Promise.withResolvers<string[]>();
    const home = osHome.current;
    const firstRestart = commandTest.run(async () => {
      osHome.current = home;
      firstRecorder.resolve(mocks.controllerCalls);
      await releaseFirst.promise;
      await restart(fakeCtx());
    });
    const firstCalls = await firstRecorder.promise;
    try {
      await restart(fakeCtx());
    } finally {
      releaseFirst.resolve();
      await firstRestart;
    }
    expect(firstCalls).toEqual(["stopForRestart", "relaunchAfterRestart"]);
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
  });

  it("publishes the relaunch's adoption proof as `maintenance`, whoever asked for the restart", async () => {
    // Lifecycle modes: a restart brings back a run that already
    // existed, so its relaunch leg records `maintenance` in the proof the
    // supervisor consumes - never the caller's `--lifecycle-origin`.
    mocks.crossSpawnEdge = true;
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    await command(fakeCtx());

    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
    expect(mocks.publishedOrigins).toEqual(["maintenance"]);
  });

  it("plain restart proceeds unconditionally even when the host is busy", async () => {
    mocks.busyOverride = "busy";
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    const result = await command(fakeCtx());

    expect(mocks.busyCalls).toHaveLength(0);
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
    expect(result.data).toMatchObject({ restarted: true });
  });

  it("reports a Windows supervisor relaunch without provisioning credentials before it starts", async () => {
    mocks.platform = "win32";
    mocks.fallbackSupervisorPid = 99005;
    mocks.crossSpawnEdge = true;
    const { SpawnAcknowledgementTimeoutError } =
      await import("../../service/spawn-edge");
    mocks.spawnWaitFor = async (publication) => async () => {
      if (publication === 1) throw new SpawnAcknowledgementTimeoutError();
    };
    const { buildHostRestartCommand } = await import("../host-restart");

    const result = await buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    })(fakeCtx());

    expect(result.data).toMatchObject({
      restarted: true,
      supervisorRelaunchingPid: 99005,
      credentialProvision: null,
    });
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
    expect(mocks.publishedOrigins).toEqual(["maintenance"]);
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
  });

  it("rechecks team recovery before relaunch after a restart stop", async () => {
    await writeInstallRecordForAttestation();
    const { hostHomeDir } = await import("../../store/paths");
    mocks.afterStop = async () => {
      writeFileSync(join(hostHomeDir("production"), "team-recovery.json"), "{");
    };
    const { buildHostRestartCommand } = await import("../host-restart");
    await expect(
      buildHostRestartCommand({
        ifIdle: false,
        force: true,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      })(fakeCtx()),
    ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });
    expect(mocks.controllerCalls).toEqual(["stopForRestart"]);
  });

  it("refuses a restart before stopping a live host over damaged team recovery", async () => {
    mocks.controllerCalls = [];
    const record = await writeInstallRecordForAttestation();
    const { hostHomeDir } = await import("../../store/paths");
    writeFileSync(join(hostHomeDir("production"), "team-recovery.json"), "{");
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: true,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_HOST_STORE_FORMAT_FLOOR",
    });
    expect(mocks.controllerCalls).toEqual([]);
    mkdirSync(dirname(record.executablePath), { recursive: true });
    writeFileSync(
      join(dirname(record.executablePath), "version.json"),
      JSON.stringify({ teamCustody: 1 }),
    );
    await command(fakeCtx());
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
  });

  it("returns the install record it observed under cli-lock for Desktop's post-restart CAS", async () => {
    await writeInstallRecordForAttestation();
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });

    const result = await command(fakeCtx());

    expect(result.data).toMatchObject({
      runtimeVersion: null,
      runtimeWasNull: true,
      installGeneration: expect.stringContaining("restart-attestation-install"),
    });
  });

  it("reports a completed restart's real provisioning outcome after the lifecycle lock", async () => {
    mocks.credentialProvisionMock.mockImplementation(() => {
      mocks.lockEvents.push("credential-probe");
      return Promise.resolve({ kind: "active", minted: true });
    });
    const { buildHostRestartCommand } = await import("../host-restart");
    const result = await buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    })(fakeCtx());

    expect(result.data).toMatchObject({
      restarted: true,
      credentialProvision: { kind: "active" },
    });
    expect(result.data).toHaveProperty("credentialProvision", {
      kind: "active",
    });
    expect(result.human).toContain("host authorized");
    expect(mocks.lockEvents).toContain("lock released");
    expect(mocks.lockEvents.indexOf("lock released")).toBeLessThan(
      mocks.lockEvents.indexOf("credential-probe"),
    );
    expect(mocks.credentialProvisionMock).toHaveBeenCalledWith(
      expect.anything(),
      "start",
      null,
    );
  });

  function setArmedWindowsHelper(pipe: string): void {
    mocks.scheduleOutcome = {
      status: "armed",
      platform: "win32",
      scriptPath: join(osHome.current, "helper.ps1"),
      armedPath: join(osHome.current, "helper.armed"),
      markerPath: join(osHome.current, "post-finalize.json"),
      helperPid: 99001,
      errorMessage: null,
      restartHandoff: {
        pipe,
        commitPath: join(osHome.current, "helper.committed"),
        helperPid: 99001,
      },
    };
  }

  it.each(["current", "unrecognized"] as const)(
    "checks a %s unattended action before restarting with a missing staged CLI",
    async (action) => {
      mocks.platform = "win32";
      const { stagedBinaryPath } = writePriorSwapFailedMarker({
        serviceStartError: null,
        stagedBinaryName: "traycer-1.5.0.exe",
      });
      rmSync(join(osHome.current, ".traycer", "cli", "post-finalize.json"));
      rmSync(stagedBinaryPath);
      setArmedWindowsHelper("missing-stage-fixture");
      const windows = await import("../../service/platforms/windows");
      const { serviceLabelFor } = await import("../../service");
      const label = serviceLabelFor("production");
      const sid = "S-1-5-21-100-200-300-1001";
      const cli = { command: "C:\\Traycer\\traycer.exe", args: [] };
      const currentXml = windows.buildScheduledTaskXml(
        { label, cli, windowsBootRunLevel: "LeastPrivilege" },
        sid,
        true,
      );
      const xml =
        action === "current"
          ? currentXml
          : currentXml.replace(
              /<Command>[\s\S]*?<\/Command>/u,
              "<Command>C:\\unrelated.exe</Command>",
            );
      windows.setWindowsTaskUserSidReaderForTests(() => sid);
      const queryTaskXml = vi.fn(async () => ({ kind: "xml" as const, xml }));
      windows.setWindowsDefinitionDepsForTests({
        queryTaskXml,
        predictCli: async () => cli,
        resolveCli: async () => cli,
      });
      try {
        const { buildHostRestartCommand } = await import("../host-restart");
        const restart = buildHostRestartCommand({
          ifIdle: false,
          force: false,
          deferIfParked: false,
          expectedHost: null,
          lifecycleOrigin: "terminal",
        })(fakeCtx());

        if (action === "unrecognized") {
          await expect(restart).rejects.toMatchObject({
            code: "E_SERVICE_TASK_NOT_OWNED",
            message:
              "The Windows task at the host label does not launch this Traycer host.",
            details: { verb: "run" },
            exitCode: 1,
          });
          expect(mocks.controllerCalls).toEqual([]);
        } else {
          const result = await restart;
          expect(mocks.controllerCalls).toEqual([
            "stopForRestart",
            "relaunchAfterRestart",
          ]);
          expect(result.data).toMatchObject({
            restarted: true,
            cliUpgrade: { status: "staged-binary-missing" },
            helper: null,
          });
          expect(result.human).toContain(
            "The staged CLI is missing. Retry with 'traycer cli upgrade'.",
          );
        }
        expect(queryTaskXml).toHaveBeenCalledOnce();
        expect(mocks.scheduleCalls).toEqual([]);
        expect(mocks.publicationAdmissions).toEqual([]);
        expect(existsSync(stagedBinaryPath)).toBe(false);
        const { readCliManifest } = await import("../../manifest/cli-manifest");
        expect(
          (await readCliManifest("production"))?.pendingUpgrade,
        ).toMatchObject({ version: "1.5.0", stagedBinaryPath });
      } finally {
        windows.setWindowsDefinitionDepsForTests(null);
        windows.setWindowsTaskUserSidReaderForTests(null);
      }
    },
  );

  it.each([
    "armed",
    "commit-failed",
    "commit-timeout",
    "replaced-entry",
    "runner-unavailable",
    "arm-failed",
    "sentinel-failed",
    "pipe-connect-failed",
    "in-job",
    "in-job-empty-retry",
    "in-job-supervisor",
    "no-owner",
    "stop-failed",
    "stop-watchdog",
  ] as const)(
    "keeps the Windows pending-upgrade restart private when it is %s",
    async (state) => {
      mocks.platform = "win32";
      const entryPath = join(osHome.current, "current", "traycer.exe");
      const entryBytes = "Windows packaged entry image fixture";
      if (state !== "runner-unavailable") {
        mkdirSync(dirname(entryPath), { recursive: true });
        writeFileSync(entryPath, entryBytes);
        const { captureWindowsCliFixture } =
          await import("../../__tests__/support/windows-cli-entry-image");
        captureWindowsCliFixture(entryPath);
      }
      const { stagedBinaryPath, liveBinaryPath } = writePriorSwapFailedMarker({
        serviceStartError: null,
      });
      rmSync(join(osHome.current, ".traycer", "cli", "post-finalize.json"));
      setArmedWindowsHelper("fixture-helper");
      if (state === "replaced-entry") {
        mocks.beforeCliLock = () => {
          const next = join(osHome.current, "replacement.exe");
          writeFileSync(next, "replacement bytes");
          renameSync(next, entryPath);
        };
      }
      const inJob = state.startsWith("in-job");
      if (state === "arm-failed" || state === "sentinel-failed" || inJob) {
        mocks.scheduleOutcome = {
          status: "failed",
          platform: "win32",
          scriptPath: null,
          armedPath: null,
          markerPath: join(osHome.current, "post-finalize.json"),
          helperPid: null,
          errorMessage: inJob
            ? "the finalize helper did not arm (in-job)"
            : state === "sentinel-failed"
              ? `the helper sentinel was unreadable at ${join(osHome.current, "private.armed")}`
              : `launcher failed at ${entryPath}`,
          ...(inJob && { refusalReason: "in-job" as const }),
        };
      }
      mocks.connectFails = state === "pipe-connect-failed";
      mocks.commitFails = state === "commit-failed";
      mocks.ownerAcknowledged = state !== "no-owner";
      const stopError = new Error("stop fixture refused");
      if (state === "stop-failed") {
        mocks.afterStop = async () => {
          throw stopError;
        };
      }
      const stopBegan = Promise.withResolvers<void>();
      const finishStop = Promise.withResolvers<void>();
      if (state === "stop-watchdog") {
        mocks.afterStop = async () => {
          stopBegan.resolve();
          await finishStop.promise;
        };
      }
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      if (
        state === "replaced-entry" ||
        state === "runner-unavailable" ||
        state === "arm-failed" ||
        state === "sentinel-failed" ||
        state === "pipe-connect-failed" ||
        state === "no-owner"
      ) {
        mocks.credentialProvisionMock.mockResolvedValueOnce({
          kind: "active",
          minted: false,
        });
        const { ctx, progress } = fakeJsonCtx();
        const result = await command(ctx);
        expect(result.data).toMatchObject({
          restarted: true,
          cliUpgrade: { status: "still-locked" },
          swapCommitted: false,
        });
        expect(result.human).toBe(
          "Requested restart for service 'ai.traycer.host'. The CLI upgrade is still pending.",
        );
        expect(result.human).not.toContain(osHome.current);
        expect(JSON.stringify(result.data)).not.toMatch(
          /stagedBinaryPath|markerPath|sha256|private\.armed|current\\traycer/u,
        );
        expect(JSON.stringify(result)).not.toContain(osHome.current);
        expect(mocks.controllerCalls).toEqual([
          "stopForRestart",
          "relaunchAfterRestart",
        ]);
        expect(mocks.helperEvents).toEqual(
          state === "no-owner" ? ["closed"] : [],
        );
        expect(mocks.scheduleCalls).toHaveLength(
          state === "arm-failed" ||
            state === "sentinel-failed" ||
            state === "pipe-connect-failed" ||
            state === "no-owner"
            ? 1
            : 0,
        );
        expect(mocks.connectAttempts).toBe(
          state === "pipe-connect-failed" || state === "no-owner" ? 1 : 0,
        );
        expectWindowsParentFallback(progress);
        return;
      }

      if (state === "stop-watchdog") {
        const { WINDOWS_RESTART_STOP_WAIT_MS } =
          await import("../../upgrade/finalize-helper");
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const restart = command(fakeCtx());
          const failure = expect(restart).rejects.toThrow(
            "Refusing to report the host stopped.",
          );
          await Promise.race([stopBegan.promise, restart]);
          await vi.advanceTimersByTimeAsync(WINDOWS_RESTART_STOP_WAIT_MS);
          await failure;
          finishStop.resolve();
          await vi.advanceTimersByTimeAsync(0);
          expect(mocks.controllerCalls).toEqual(["stopForRestart"]);
          expect(mocks.helperEvents).toEqual(["owned", "closed"]);
        } finally {
          finishStop.resolve();
          vi.useRealTimers();
        }
        return;
      }

      if (state === "stop-failed") {
        await expect(command(fakeCtx())).rejects.toBe(stopError);
        expect(mocks.controllerCalls).toEqual(["stopForRestart"]);
        expect(mocks.helperEvents).toEqual(["owned", "closed"]);
        return;
      }

      if (inJob) {
        if (state !== "in-job") {
          const { SpawnAcknowledgementTimeoutError } =
            await import("../../service/spawn-edge");
          mocks.crossSpawnEdge = true;
          mocks.spawnWaitFor = async (publication) => async () => {
            if (publication === 1) throw new SpawnAcknowledgementTimeoutError();
          };
          if (state === "in-job-supervisor")
            mocks.fallbackSupervisorPid = 99005;
        }
        mocks.credentialProvisionMock.mockResolvedValueOnce({
          kind: "active",
          minted: false,
        });
        const { ctx, progress } = fakeJsonCtx();
        const result = await command(ctx);
        const supervisor = state === "in-job-supervisor";
        expect(result.data).toMatchObject({
          restarted: true,
          deferredForParkedActivation: false,
          label: expect.any(String),
          helper: { status: "failed", refusalReason: "in-job" },
          ...(supervisor ? { supervisorRelaunchingPid: 99005 } : {}),
        });
        expect(result.human).toBe(
          "Requested restart for service 'ai.traycer.host'. The CLI upgrade is still pending.",
        );
        expect(result.human).not.toContain(osHome.current);
        expect(JSON.stringify(result.data)).not.toMatch(
          /stagedBinaryPath|markerPath|sha256|helper\.ps1|fixture-helper/u,
        );
        expect(JSON.stringify(result)).not.toContain(osHome.current);
        expect(result.exitCode).toBe(0);
        expect(mocks.controllerCalls).toEqual([
          "stopForRestart",
          "relaunchAfterRestart",
          ...(state === "in-job-empty-retry" ? ["relaunchAfterRestart"] : []),
        ]);
        expect(mocks.helperEvents).toEqual([]);
        expectWindowsParentFallback(progress);
        const { readCliManifest } = await import("../../manifest/cli-manifest");
        expect(
          (await readCliManifest("production"))?.pendingUpgrade
            ?.stagedBinaryPath,
        ).toBe(stagedBinaryPath);
        return;
      }

      const finishCommitWrite = Promise.withResolvers<void>();
      const commitWritten = Promise.withResolvers<void>();
      if (state === "commit-timeout") {
        mocks.afterCommitWrite = () => {
          commitWritten.resolve();
          return finishCommitWrite.promise;
        };
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      }
      const result = await (async () => {
        try {
          const restart = command(fakeCtx());
          if (state === "commit-timeout") {
            const { HELPER_ARM_WAIT_MS } =
              await import("../../upgrade/finalize-helper");
            // The helper can read the token even though the parent still has
            // no confirmation that the commit write returned.
            await Promise.race([commitWritten.promise, restart]);
            await vi.advanceTimersByTimeAsync(HELPER_ARM_WAIT_MS);
          }
          return await restart;
        } finally {
          finishCommitWrite.resolve();
          if (state === "commit-timeout") vi.useRealTimers();
        }
      })();
      expect(result.data).toMatchObject({
        restarted: true,
        cliUpgrade: { status: "still-locked" },
        helper: { status: "armed", helperPid: 99001 },
        serviceRestore: null,
        swapCommitted: state === "commit-timeout" ? null : state === "armed",
      });
      expect(JSON.stringify(result.data)).not.toMatch(
        /stagedBinaryPath|markerPath|sha256/u,
      );
      expect(JSON.stringify(result)).not.toContain(osHome.current);
      expect(result.exitCode).toBe(0);
      if (state === "commit-failed")
        expect(result.human).toContain("The CLI upgrade is still pending.");
      if (state === "commit-timeout")
        expect(result.human).toBe(
          "Requested restart for service 'ai.traycer.host'.",
        );
      expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
      expect(mocks.controllerCalls).toEqual(["stopForRestart"]);
      expect(mocks.helperEvents).toEqual([
        "owned",
        "stopped",
        "closed",
        "commit",
      ]);
      expect(mocks.scheduleCalls).toEqual([
        expect.objectContaining({
          stagedBinaryPath,
          stagedSha256: null,
          currentWindowsRunner: expect.objectContaining({
            path: entryPath,
            sha256: createHash("sha256").update(entryBytes).digest("hex"),
            legacyDetached: true,
          }),
          livePath: liveBinaryPath,
        }),
      ]);
    },
  );

  it("uses the parent path at the arm deadline and ignores a helper that arms afterward", async () => {
    mocks.platform = "win32";
    const entryPath = join(osHome.current, "current.exe");
    writeFileSync(entryPath, "Windows packaged entry image fixture");
    const { captureWindowsCliFixture } =
      await import("../../__tests__/support/windows-cli-entry-image");
    captureWindowsCliFixture(entryPath);
    writePriorSwapFailedMarker({ serviceStartError: null });
    rmSync(join(osHome.current, ".traycer", "cli", "post-finalize.json"));

    const lateHelper: import("../../upgrade/finalize-helper").ScheduleHelperResult =
      {
        status: "armed",
        platform: "win32",
        scriptPath: join(osHome.current, "private-helper.ps1"),
        armedPath: join(osHome.current, "private-helper.armed"),
        markerPath: join(osHome.current, "private-marker.json"),
        helperPid: 99001,
        errorMessage: null,
        restartHandoff: {
          pipe: "late-arm-fixture",
          commitPath: join(osHome.current, "private-helper.committed"),
          helperPid: 99001,
        },
      };
    const schedule =
      Promise.withResolvers<
        import("../../upgrade/finalize-helper").ScheduleHelperResult
      >();
    const scheduleReached = Promise.withResolvers<void>();
    mocks.schedulePromise = schedule.promise;
    mocks.scheduleReached = scheduleReached.resolve;

    const { buildHostRestartCommand } = await import("../host-restart");
    const { HELPER_ARM_WAIT_MS } =
      await import("../../upgrade/finalize-helper");
    const { ctx, progress } = fakeJsonCtx();
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    mocks.credentialProvisionMock.mockResolvedValueOnce({
      kind: "active",
      minted: false,
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const restart = command(ctx);
      await scheduleReached.promise;
      await vi.advanceTimersByTimeAsync(HELPER_ARM_WAIT_MS);
      const result = await restart;

      expect(result.data).toMatchObject({
        restarted: true,
        cliUpgrade: { status: "still-locked" },
        swapCommitted: false,
      });
      expect(result.human).toBe(
        "Requested restart for service 'ai.traycer.host'. The CLI upgrade is still pending.",
      );
      expect(result.human).not.toContain(osHome.current);
      expect(JSON.stringify(result)).not.toContain(osHome.current);
      expect(mocks.controllerCalls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
      expect(mocks.connectAttempts).toBe(0);
      expect(mocks.helperEvents).not.toContain("commit");
      expectWindowsParentFallback(progress);

      schedule.resolve(lateHelper);
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(mocks.controllerCalls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
      expect(mocks.connectAttempts).toBe(0);
      expect(mocks.helperEvents).not.toContain("commit");
    } finally {
      vi.useRealTimers();
    }
  });

  type LateHelperFault =
    | "taking arrived late"
    | "later Stop"
    | "newer Restart"
    | "successor during diagnostic";

  interface LateTakingSchedulerFixture {
    readonly counts: () => {
      demands: number;
      instances: number;
      diagnostics: number;
    };
    readonly close: () => Promise<void>;
  }

  async function lateTakingSchedulerFixture(
    fault: LateHelperFault,
  ): Promise<LateTakingSchedulerFixture> {
    const windows = await import("../../service/platforms/windows");
    const { serviceLabelFor } = await import("../../service");
    const { windowsTaskName } = await import("../../service/label");
    const { captureSpawnEvidenceBaseline } =
      await import("../../host/spawn-evidence");
    const { hostPidMetadataPath } = await import("../../store/paths");
    const label = serviceLabelFor("production");
    const cli = { command: "C:\\Traycer\\traycer.exe", args: [] };
    const sid = "S-1-5-21-100-200-300-1001";
    const xml = windows.buildScheduledTaskXml(
      { label, cli, windowsBootRunLevel: null },
      sid,
      true,
    );
    expect(xml).toContain(
      "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    );
    windows.setWindowsTaskUserSidReaderForTests(() => sid);
    windows.setWindowsTaskHiddenProbeForTests(async () => false);
    windows.setWindowsDefinitionDepsForTests({
      queryTaskXml: async () => ({ kind: "xml", xml }),
      resolveCli: async () => cli,
      predictCli: async () => cli,
    });
    const binding = createHttpServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"busy":false}');
    });
    const evidence: import("../../service/platforms/windows").WindowsStartEvidenceDeps =
      {
        captureBaseline: captureSpawnEvidenceBaseline,
        createEvidenceReader: () => ({
          collect: async () =>
            binding.listening
              ? {
                  kind: "starting-marker",
                  reason: "fixture task started",
                  marker: null,
                  pid: null,
                }
              : null,
        }),
        sleep: async () => undefined,
        verifyTimeoutMs: fault === "successor during diagnostic" ? 0 : 500,
        verifyPollMs: 1,
      };
    windows.setWindowsStartEvidenceDepsForTests(evidence);
    mocks.shortRecoveryReadinessWait = true;

    let demands = 0;
    let instances = 0;
    let diagnostics = 0;
    const path = hostPidMetadataPath("production");
    const task = windowsTaskName(label);
    const publishSuccessor = () => {
      const address = binding.address();
      if (address === null || typeof address === "string")
        throw new Error("The scheduled fixture runtime did not bind");
      const pid = process.pid + 1;
      mocks.schedulerFixturePid = pid;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify({
          pid,
          hostId: "scheduled-fixture",
          version: "1.4.0",
          websocketUrl: `ws://127.0.0.1:${address.port}/rpc`,
          startedAt: new Date().toISOString(),
          processStartIdentity: "win32:2026-01-01T00:00:00.0000000Z",
        }),
      );
    };
    const controller = windows.createWindowsController(
      async (command, argv) => {
        if (
          (argv[3] ?? "").includes("[Console]::Out.Write([int]$task.State)")
        ) {
          expect(command).toMatch(/powershell\.exe$/i);
          expect(binding.listening).toBe(false);
          return { stdout: "3", stderr: "", exitCode: 0 };
        }
        expect(command).toBe("schtasks");
        if (argv[0] === "/Query") {
          expect(fault).toBe("successor during diagnostic");
          expect(argv).toEqual([
            "/Query",
            "/TN",
            task,
            "/V",
            "/FO",
            "CSV",
            "/NH",
          ]);
          expect(demands).toBe(1);
          diagnostics += 1;
          publishSuccessor();
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        expect(argv).toEqual(["/Run", "/TN", task]);
        demands += 1;
        if (!binding.listening) {
          instances += 1;
          await new Promise<void>((resolve) =>
            binding.listen(0, "127.0.0.1", resolve),
          );
        }
        if (fault === "taking arrived late") publishSuccessor();
        return { stdout: "", stderr: "", exitCode: 0 };
      },
      { now: () => Date.now() * 1000 },
    );
    mocks.realController = {
      ...controller,
      stop: async () => {
        await new Promise<void>((resolve) => binding.close(() => resolve()));
        rmSync(path, { force: true });
      },
      stopForRestart: async () => {
        mocks.controllerCalls.push("stopForRestart");
        await mocks.afterStop?.();
        return { forcedRecycle: false };
      },
    };
    return {
      counts: () => ({ demands, instances, diagnostics }),
      close: async () => {
        windows.setWindowsTaskUserSidReaderForTests(null);
        windows.setWindowsTaskHiddenProbeForTests(null);
        windows.setWindowsDefinitionDepsForTests(null);
        windows.setWindowsStartEvidenceDepsForTests(null);
        mocks.schedulerFixturePid = null;
        await new Promise<void>((resolve) => binding.close(() => resolve()));
      },
    };
  }

  it.each([
    "destroyed",
    "read expired",
    "taking arrived late",
    "later Stop",
    "newer Restart",
    "successor during diagnostic",
  ] as const)(
    "classifies the helper pipe outcome without duplicating service start when %s",
    async (fault) => {
      mocks.platform = "win32";
      mocks.realWindowsControl = true;
      const entryPath = join(osHome.current, "current.exe");
      writeFileSync(entryPath, "Windows packaged entry image fixture");
      const { captureWindowsCliFixture } =
        await import("../../__tests__/support/windows-cli-entry-image");
      captureWindowsCliFixture(entryPath);
      const { stagedBinaryPath } = writePriorSwapFailedMarker({
        serviceStartError: null,
      });
      rmSync(join(osHome.current, ".traycer", "cli", "post-finalize.json"));
      const pipe = `traycer-restart-test-${randomUUID()}`;
      setArmedWindowsHelper(pipe);
      const frameReceived = Promise.withResolvers<{
        line: string;
        replyTaking: () => Promise<void>;
      }>();
      const readClosed = Promise.withResolvers<void>();
      const server = createServer((socket) => {
        const lines = createInterface({ input: socket });
        socket.on("error", () => undefined);
        socket.once("close", readClosed.resolve);
        socket.write("armed\n");
        lines.on("line", (line) => {
          if (line === "stop") {
            socket.write("owned\n");
            if (fault === "destroyed") socket.end();
          } else if (line.startsWith("stopped ")) {
            frameReceived.resolve({
              line,
              replyTaking: () =>
                new Promise<void>((resolve, reject) => {
                  socket.write("taking\n", (error) => {
                    if (error) reject(error);
                    else resolve();
                  });
                }),
            });
          }
        });
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(`\\\\.\\pipe\\${pipe}`, resolve);
      });
      if (fault === "destroyed") mocks.afterStop = () => readClosed.promise;
      let fixture: LateTakingSchedulerFixture | null = null;
      try {
        if (fault === "read expired")
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        if (fault !== "destroyed" && fault !== "read expired") {
          fixture = await lateTakingSchedulerFixture(fault);
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        }
        const { buildHostRestartCommand } = await import("../host-restart");
        const { HELPER_ARM_WAIT_MS } =
          await import("../../upgrade/finalize-helper");
        const { ctx, progress } = fakeJsonCtx();
        const restart = buildHostRestartCommand({
          ifIdle: false,
          force: false,
          deferIfParked: false,
          expectedHost: null,
          lifecycleOrigin: "terminal",
        })(ctx);
        if (fault !== "destroyed") {
          const stoppedFrame = await Promise.race([
            frameReceived.promise,
            restart.then(() => {
              throw new Error("Restart exited before sending the frame");
            }),
          ]);
          const restartResult = restart.catch((cause: unknown) => cause);
          if (fault === "taking arrived late") {
            // Deliver the reply after the monotonic deadline while its timeout
            // callback is still held, as it can be on a loaded event loop.
            const late = performance.now() + HELPER_ARM_WAIT_MS + 1;
            const clock = vi.spyOn(performance, "now").mockReturnValue(late);
            try {
              await stoppedFrame.replyTaking();
              await restartResult;
            } finally {
              clock.mockRestore();
            }
          } else {
            await vi.advanceTimersByTimeAsync(HELPER_ARM_WAIT_MS);
          }
          vi.useRealTimers();
          const refusal = await restartResult;
          expect(refusal).toMatchObject({
            code: "E_SERVICE_CONTROL_FAILED",
            message:
              "The service start could not be confirmed. Retry with 'traycer host start'.",
            exitCode: 1,
          });
          expect(mocks.controllerCalls).toEqual(["stopForRestart"]);
          expect(mocks.helperEvents).not.toContain("commit");
          const stages = progress.mock.calls.map(([event]) => event.stage);
          expect(stages).toContain(
            "windows-restart-helper-handoff-unconfirmed",
          );
          expect(stages).not.toContain(
            "windows-restart-helper-parent-fallback",
          );
          const { readCliManifest } =
            await import("../../manifest/cli-manifest");
          expect(
            (await readCliManifest("production"))?.pendingUpgrade
              ?.stagedBinaryPath,
          ).toBe(stagedBinaryPath);
          if (fault === "read expired") return;
          if (fixture === null)
            throw new Error("The scheduler fixture was not initialized");
          expect(fixture.counts()).toEqual({
            demands: 0,
            instances: 0,
            diagnostics: 0,
          });
          const requestedAt = stoppedFrame.line.split(" ")[2];
          if (requestedAt === undefined)
            throw new Error(
              "The stopped frame did not include its request time",
            );

          if (fault === "later Stop") {
            const { buildHostStopCommand } = await import("../host-stop");
            const stop = await buildHostStopCommand({
              force: true,
              ifIdle: false,
              lifecycleOrigin: "terminal",
            })(fakeCtx());
            expect(stop.data).toMatchObject({ stopped: true });
          }
          if (fault === "newer Restart") {
            const { readStopIntent } = await import("../../host/stop-intent");
            const { hostStopIntentPath } = await import("../../store/paths");
            const intent = await readStopIntent("production");
            if (intent === null)
              throw new Error("The parent did not write its stop intent");
            expect(intent).toMatchObject({
              reason: "restart",
              requestedAt,
              requestedByPid: process.pid,
            });
            writeFileSync(
              hostStopIntentPath("production"),
              JSON.stringify({
                ...intent,
                requestedAt: new Date(
                  Date.parse(requestedAt) + 1,
                ).toISOString(),
              }),
            );
          }

          const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
          const platform = Object.getOwnPropertyDescriptor(process, "platform");
          if (stdin === undefined || platform === undefined)
            throw new Error("Missing CLI stream or platform descriptor");
          const { buildCliFinalizeUpgradeCommand } =
            await import("../cli-finalize-upgrade");
          const { uptime } = await import("node:os");
          const bootMs = Math.floor(uptime() * 1000);
          const recordedIncumbent = mocks.scheduleCalls[0]?.incumbent;
          if (recordedIncumbent === undefined)
            throw new Error(
              "The helper did not receive the pre-stop incumbent",
            );
          const incumbent = Buffer.from(
            JSON.stringify(recordedIncumbent),
          ).toString("base64url");
          Object.defineProperty(process, "platform", {
            ...platform,
            value: "win32",
          });
          Object.defineProperty(process, "stdin", {
            value: Readable.from([
              `restart start-only ${bootMs + 10_000} ${bootMs + 10_000} ${incumbent} ${requestedAt} ${process.pid}\n`,
            ]),
          });
          try {
            const workerResult = await buildCliFinalizeUpgradeCommand({
              expectedStagedPath: stagedBinaryPath,
              windowsWorkerReceiptId: "c3349888-373c-47cd-ab5a-0b415dc54dbd",
            })(fakeCtx());
            const superseded =
              fault === "later Stop" || fault === "newer Restart";
            expect(fixture.counts()).toEqual({
              demands: superseded ? 0 : 1,
              instances: superseded ? 0 : 1,
              diagnostics: fault === "successor during diagnostic" ? 1 : 0,
            });
            const status = superseded
              ? "superseded-by-later-stop"
              : "endpoint-ready";
            expect(workerResult.data).toEqual({
              swapStatus: "deferred",
              pendingStagedAtBase64: null,
              serviceObservation:
                status === "endpoint-ready"
                  ? {
                      status,
                      metadataRuntimeVersion: "1.4.0",
                      pidRecordCurrentBeforeAndAfter: true,
                    }
                  : { status },
            });
            expect(mocks.controllerCalls).toEqual(["stopForRestart"]);
            expect(mocks.helperEvents).not.toContain("commit");
            expect(
              (await readCliManifest("production"))?.pendingUpgrade
                ?.stagedBinaryPath,
            ).toBe(stagedBinaryPath);
          } finally {
            Object.defineProperty(process, "stdin", stdin);
            Object.defineProperty(process, "platform", platform);
          }
          return;
        }

        mocks.credentialProvisionMock.mockResolvedValueOnce({
          kind: "active",
          minted: false,
        });
        const result = await restart;
        expect(result.data).toMatchObject({
          restarted: true,
          swapCommitted: false,
          serviceRestore: null,
          helper: { status: "failed" },
        });
        expect(result.human).toBe(
          "Requested restart for service 'ai.traycer.host'. The CLI upgrade is still pending.",
        );
        expect(result.human).not.toContain(osHome.current);
        expect(JSON.stringify(result)).not.toContain(osHome.current);
        expect(mocks.controllerCalls).toEqual([
          "stopForRestart",
          "relaunchAfterRestart",
        ]);
        expect(mocks.helperEvents).not.toContain("commit");
        expectWindowsParentFallback(progress);
        const { readCliManifest } = await import("../../manifest/cli-manifest");
        expect(
          (await readCliManifest("production"))?.pendingUpgrade
            ?.stagedBinaryPath,
        ).toBe(stagedBinaryPath);
      } finally {
        vi.useRealTimers();
        try {
          if (fixture !== null) await fixture.close();
        } finally {
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
      }
    },
  );

  it("does not start again after a Windows stop fails", async () => {
    mocks.platform = "win32";
    const expected = new Error("stop fixture refused");
    const events: string[] = [];
    mocks.afterStop = async () => {
      events.push("end");
      throw expected;
    };
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });

    await expect(command(fakeCtx())).rejects.toBe(expected);
    expect(events).toEqual(["end"]);
    expect(mocks.controllerCalls).toEqual(["stopForRestart"]);
  });

  it("--if-idle probes busy (inside the lock) before stop, and proceeds when idle", async () => {
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: true,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    await command(fakeCtx());

    expect(mocks.busyCalls).toEqual(["production"]);
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
  });

  it("--if-idle refuses with E_HOST_BUSY before the Windows stop or restoration", async () => {
    mocks.platform = "win32";
    mocks.busyOverride = "busy";
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: true,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });

    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_HOST_BUSY",
    });
    expect(mocks.controllerCalls).toEqual([]);
  });

  it("--if-idle and --force together throw E_INVALID_ARGUMENT before the lock is ever taken", async () => {
    // One flag widens the busy gate, the other removes it - a command
    // carrying both has no coherent intent, so this must be refused before
    // any lock/probe/stop side effect runs, not merely resolved in favour
    // of one flag over the other.
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: true,
      force: true,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });

    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
    });
    expect(mocks.lockCalls).toEqual([]);
    expect(mocks.busyCalls).toEqual([]);
    expect(mocks.controllerCalls).toEqual([]);
  });

  it("threads --force through to stopForRestart", async () => {
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: true,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    await command(fakeCtx());

    expect(mocks.stopForRestartForceValues).toEqual([true]);
    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
  });

  it("without --force, stopForRestart still sees force: false", async () => {
    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    await command(fakeCtx());

    expect(mocks.stopForRestartForceValues).toEqual([false]);
  });

  // `--defer-if-parked` (Desktop's force-restart path, round-2 revalidation
  // redesign): the classification and the action it authorizes happen under
  // ONE contender-lock acquisition, so these tests drive it via a REAL
  // attempt record on disk (read by the real, unmocked shared contender
  // layer) rather than a stubbed `recoveryAction` - a stub would only prove
  // the wiring reads a field, not that the field is derived from the record
  // this flag exists to protect.
  describe("--defer-if-parked", () => {
    it("a stop-only record + --defer-if-parked refuses WITHOUT ever stopping the service", async () => {
      await writeAttemptRecordForEnvironment("production", {
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: true,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      // The load-bearing negative: the service was never touched.
      expect(mocks.controllerCalls).toEqual([]);
      // Paired positive, so this test cannot pass merely because the
      // command failed early and never reached the branch under test.
      expect(result.data).toMatchObject({
        restarted: false,
        deferredForParkedActivation: true,
      });
    });

    it("a CLAIM-LESS park WITHOUT --defer-if-parked keeps the old stop-only behavior: stops the service, restarted:false, human names 'traycer host update'", async () => {
      await writeAttemptRecordForEnvironment("production", {
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["stop"]);
      expect(result.data).toMatchObject({
        restarted: false,
        deferredForParkedActivation: false,
      });
      // The 2026-09-27 staging outage: the old stop-only sentence gave the
      // reader no way back. The stopped-outcome human text must now name the
      // one command that recovers a parked record.
      expect(result.human).toContain("traycer host update");
    });

    it("a restart-current record (restarting/activate) still restarts even with --defer-if-parked set", async () => {
      await writeAttemptRecordForEnvironment("production", {
        phase: "restarting",
        execution: "active",
        continuation: "activate",
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: true,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      // The actual restart happened - not merely "did not defer".
      expect(mocks.controllerCalls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
      expect(result.data).toMatchObject({
        restarted: true,
        deferredForParkedActivation: false,
      });
    });

    it("a restart-current record (verifying/activate) also still restarts with --defer-if-parked set", async () => {
      await writeAttemptRecordForEnvironment("production", {
        phase: "verifying",
        execution: "active",
        continuation: "activate",
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: true,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
      expect(result.data).toMatchObject({
        restarted: true,
        deferredForParkedActivation: false,
      });
    });
  });

  // `parkedActivationRelaunchable` (`host/parked-activation-relaunch.ts`):
  // a `waiting-to-activate` park whose claim names EXACTLY the bytes
  // installed right now is not a generic stop-only hazard - it is the
  // activation restart the park itself is waiting for, so a plain
  // `host restart` (no flags) must continue it rather than stop the host and
  // leave the machine down beside a park nothing then resumes.
  describe("a parked record whose claim matches the installed bytes", () => {
    it("restarts (stopForRestart + relaunchAfterRestart), restarted: true", async () => {
      const installed = await writeInstallRecordForAttestation();
      await writeAttemptRecordForEnvironment("production", {
        targetVersion: "1.7.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: {
          installedVersion: "1.7.0",
          installGeneration: encodeInstallGeneration(installed),
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
      expect(result.data).toMatchObject({
        restarted: true,
        deferredForParkedActivation: false,
      });
    });

    it("--defer-if-parked still defers even over a MATCHING park: decided before the park is examined", async () => {
      const installed = await writeInstallRecordForAttestation();
      await writeAttemptRecordForEnvironment("production", {
        targetVersion: "1.7.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: {
          installedVersion: "1.7.0",
          installGeneration: encodeInstallGeneration(installed),
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: true,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      // Desktop's force-restart caller runs its own activation once this
      // command reports `deferred` - a matching park must still defer rather
      // than be activated here behind its back, so this is UNCONDITIONAL on
      // `deferIfParked`, not merely "when it wouldn't have matched anyway".
      expect(mocks.controllerCalls).toEqual([]);
      expect(result.data).toMatchObject({
        restarted: false,
        deferredForParkedActivation: true,
      });
      // The install comparison runs for a DEFERRED record too (traycer#2208
      // review): a deferred park that still matches the install must not be
      // called stale - Desktop's own activation is what resumes it next.
      expect(result.human).toContain("run 'traycer host update' to resume it");
      expect(result.human).not.toContain("no longer matches");
    });

    it("--defer-if-parked over a MISMATCHING park: still defers, but the human text calls it stale, not resumable", async () => {
      const installed = await writeInstallRecordForAttestation();
      await writeAttemptRecordForEnvironment("production", {
        targetVersion: "1.7.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: {
          // The claim names a DIFFERENT installed version than what is
          // actually on disk (still "1.7.0", from
          // `writeInstallRecordForAttestation`).
          installedVersion: "1.6.0",
          installGeneration: encodeInstallGeneration(installed),
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: true,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      // Still deferred - `--defer-if-parked` is decided BEFORE the match is
      // examined, so the service is never touched here either.
      expect(mocks.controllerCalls).toEqual([]);
      expect(result.data).toMatchObject({
        restarted: false,
        deferredForParkedActivation: true,
      });
      expect(result.human).toContain("installed host no longer matches");
    });

    it("a claim whose installedVersion disagrees with the installed bytes stays stop-only", async () => {
      const installed = await writeInstallRecordForAttestation();
      await writeAttemptRecordForEnvironment("production", {
        targetVersion: "1.7.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: {
          // The claim names a DIFFERENT installed version than what is
          // actually on disk (still "1.7.0", from `writeInstallRecordForAttestation`).
          installedVersion: "1.6.0",
          installGeneration: encodeInstallGeneration(installed),
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["stop"]);
      expect(result.data).toMatchObject({
        restarted: false,
        deferredForParkedActivation: false,
      });
      // The guidance is about THIS record: a stale park is not brought back
      // by `host update` alone (it retires the record `install-changed` and
      // exits), so the sentence must not promise that (traycer#2208 review).
      expect(result.human).toContain("installed host no longer matches");
      expect(result.human).toContain("'traycer host ensure' to start the host");
      expect(result.human).not.toContain("also starts the host");
    });

    it("a claim whose installGeneration disagrees with the installed bytes stays stop-only", async () => {
      await writeInstallRecordForAttestation();
      await writeAttemptRecordForEnvironment("production", {
        targetVersion: "1.7.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: {
          installedVersion: "1.7.0",
          // A generation that does not match the install record's own
          // `installId`-derived fingerprint - a different install instance
          // that happens to carry the same version string.
          installGeneration: "id:some-other-install",
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["stop"]);
      expect(result.data).toMatchObject({
        restarted: false,
        deferredForParkedActivation: false,
      });
    });

    it("a matching claim with NO install record on disk stays stop-only (unverifiable is refused, never admitted)", async () => {
      // Deliberately no `writeInstallRecordForAttestation()` call - there is
      // no install record at all, so `readHostInstallRecord` returns `null`
      // and the park cannot be verified against anything.
      await writeAttemptRecordForEnvironment("production", {
        targetVersion: "1.7.0",
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
        claim: {
          installedVersion: "1.7.0",
          installGeneration: "id:restart-attestation-install",
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["stop"]);
      expect(result.data).toMatchObject({
        restarted: false,
        deferredForParkedActivation: false,
      });
    });

    it.each([
      {
        phase: "applying" as const,
        execution: "active" as const,
        continuation: null,
      },
      {
        phase: "preparing" as const,
        execution: "active" as const,
        continuation: "activate" as const,
      },
    ])(
      "an ACTIVE record ($phase/$execution) stays stop-only regardless of a matching claim - never even reaches the parked exemption",
      async ({ phase, execution, continuation }) => {
        const installed = await writeInstallRecordForAttestation();
        await writeAttemptRecordForEnvironment("production", {
          targetVersion: "1.7.0",
          phase,
          execution,
          continuation,
          claim: {
            installedVersion: "1.7.0",
            installGeneration: encodeInstallGeneration(installed),
            stageFingerprint: null,
            allowDowngrade: false,
            acceptStoreFormatLoss: false,
          },
        });
        const { buildHostRestartCommand } = await import("../host-restart");
        const command = buildHostRestartCommand({
          ifIdle: false,
          force: false,
          deferIfParked: false,
          expectedHost: null,
          lifecycleOrigin: "terminal",
        });
        const result = await command(fakeCtx());

        expect(mocks.controllerCalls).toEqual(["stop"]);
        expect(result.data).toMatchObject({
          restarted: false,
          deferredForParkedActivation: false,
        });
      },
    );
  });

  // Report the prior helper's service-start failure when consuming its
  // swap-failed marker so the user knows why the service stayed down.
  function writePriorSwapFailedMarker(opts: {
    readonly serviceStartError: string | null;
    readonly stagedBinaryName?: string;
  }): { readonly liveBinaryPath: string; readonly stagedBinaryPath: string } {
    const liveBinaryPath = join(osHome.current, "bin", "traycer");
    const stagedBinaryPath = join(
      osHome.current,
      "bin",
      opts.stagedBinaryName ?? "traycer-1.5.0",
    );
    mkdirSync(join(osHome.current, "bin"), { recursive: true });
    writeFileSync(liveBinaryPath, "live-bytes");
    writeFileSync(stagedBinaryPath, "staged-bytes-1.5.0");
    const cliDir = join(osHome.current, ".traycer", "cli");
    mkdirSync(cliDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(cliDir, "manifest.json"),
      JSON.stringify(
        {
          version: "1.4.0",
          installedAt: "2026-04-01T00:00:00Z",
          binaryPath: liveBinaryPath,
          source: "manual",
          pendingUpgrade: {
            version: "1.5.0",
            stagedBinaryPath,
            stagedAt: "2026-05-10T00:00:00Z",
            reason: "binary-locked",
          },
        },
        null,
        2,
      ),
      { encoding: "utf8", mode: 0o600 },
    );
    writeFileSync(
      join(cliDir, "post-finalize.json"),
      JSON.stringify({
        status: "swap-failed",
        attemptedAt: "2026-05-11T00:00:00Z",
        livePath: liveBinaryPath,
        stagedBinaryPath,
        errorMessage: "MoveFileEx error 5: Access denied",
        serviceStartError: opts.serviceStartError,
      }),
      { encoding: "utf8", mode: 0o600 },
    );
    return { liveBinaryPath, stagedBinaryPath };
  }

  it("surfaces a prior helper's service-start failure in the human output when reconciling a swap-failed marker that carries one", async () => {
    writePriorSwapFailedMarker({
      serviceStartError: "schtasks /Run failed: service already stopped",
    });

    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    const result = await command(fakeCtx());

    expect(result.human).toContain(
      "could not restart the service (schtasks /Run failed: service already stopped)",
    );
  });

  it("consumes a retained failed-start receipt after the ordinary restart relaunch succeeds", async () => {
    mocks.platform = "win32";
    const { newCliPostFinalizeReceiptPath } = await import("../../store/paths");
    const failurePath = newCliPostFinalizeReceiptPath("production");
    mkdirSync(dirname(failurePath), { recursive: true, mode: 0o700 });
    writeFileSync(
      failurePath,
      JSON.stringify({
        status: "start-only",
        attemptedAt: "2026-05-11T00:00:00Z",
        pendingStagedAt: null,
        livePath: "",
        stagedBinaryPath: "",
        errorMessage: null,
        serviceStartError: "The prior service start was not confirmed.",
        serviceObservation: { status: "not-ready" },
      }),
      { encoding: "utf8", mode: 0o600 },
    );
    mocks.afterStop = async () => {
      expect(existsSync(failurePath)).toBe(true);
    };

    const { buildHostRestartCommand } = await import("../host-restart");
    const result = await buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    })(fakeCtx());

    expect(mocks.controllerCalls).toEqual([
      "stopForRestart",
      "relaunchAfterRestart",
    ]);
    expect(result.human).toContain(
      "Requested restart for service 'ai.traycer.host'.",
    );
    expect(existsSync(failurePath)).toBe(false);
  });

  it.each([
    ["stale-marker-discarded", "Discarded a stale CLI upgrade marker."],
    ["marker-invalid", "The prior CLI upgrade could not be confirmed."],
    ["applied-swap-failed", "The prior service start could not be confirmed."],
  ] as const)(
    "redacts a Windows pending restart with a %s prior marker",
    async (markerStatus, diagnostic) => {
      mocks.platform = "win32";
      const { stagedBinaryPath } = writePriorSwapFailedMarker({
        serviceStartError: `cannot run ${join(osHome.current, "registered.exe")}`,
      });
      const entryPath = join(osHome.current, "current.exe");
      writeFileSync(entryPath, "Windows packaged entry fixture");
      const { captureWindowsCliFixture } =
        await import("../../__tests__/support/windows-cli-entry-image");
      captureWindowsCliFixture(entryPath);
      setArmedWindowsHelper("fixture-helper");
      const markerPath = join(
        osHome.current,
        ".traycer",
        "cli",
        "post-finalize.json",
      );
      if (markerStatus === "stale-marker-discarded") {
        writeFileSync(
          markerPath,
          JSON.stringify({
            status: "swap-failed",
            attemptedAt: "2026-05-11T00:00:00Z",
            livePath: join(osHome.current, "different.exe"),
            stagedBinaryPath,
            errorMessage: null,
          }),
        );
      } else if (markerStatus === "marker-invalid") {
        writeFileSync(markerPath, osHome.current);
      }
      const { buildHostRestartCommand } = await import("../host-restart");
      const result = await buildHostRestartCommand({
        ifIdle: false,
        force: false,
        deferIfParked: false,
        expectedHost: null,
        lifecycleOrigin: "terminal",
      })(fakeCtx());

      expect(result.data).toMatchObject({
        restarted: true,
        cliUpgrade: { status: "still-locked" },
        markerReconcile: { status: markerStatus },
      });
      expect(JSON.stringify(result.data)).not.toContain(osHome.current);
      expect(result.human).toContain(diagnostic);
      expect(result.human).not.toContain(osHome.current);
    },
  );

  it("does not mention a service-start failure when reconciling a swap-failed marker whose serviceStartError is null", async () => {
    writePriorSwapFailedMarker({ serviceStartError: null });

    const { buildHostRestartCommand } = await import("../host-restart");
    const command = buildHostRestartCommand({
      ifIdle: false,
      force: false,
      deferIfParked: false,
      expectedHost: null,
      lifecycleOrigin: "terminal",
    });
    const result = await command(fakeCtx());

    expect(result.human).toContain("prior helper swap failed");
    expect(result.human).not.toContain("could not restart the service");
  });

  // Desktop's force restart of a host that stopped answering is bound to the
  // process the person confirmed (`--expect-host-pid`): pid.json is read
  // inside the lock, before the busy probe or any stop, and a different live
  // host published in its place refuses the restart.
  describe("a restart bound to one host process", () => {
    const EXPECTED_HOST = {
      pid: 4242,
      startIdentity: "linux:boot-a 4242",
    } as const;

    async function writePidMetadata(published: {
      readonly pid: number;
      readonly identity: string | null;
    }): Promise<void> {
      const { hostPidMetadataPath } = await import("../../store/paths");
      const path = hostPidMetadataPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify({
          pid: published.pid,
          hostId: "host-b",
          version: MINIMUM_HOST_VERSION,
          websocketUrl: `ws://127.0.0.1:${String(published.pid)}/rpc`,
          startedAt: "2026-09-01T00:00:00.000Z",
          processStartIdentity: published.identity,
        }),
        "utf8",
      );
    }

    async function buildBoundForceRestart(): Promise<CommandFn> {
      const { buildHostRestartCommand } = await import("../host-restart");
      return buildHostRestartCommand({
        ifIdle: false,
        force: true,
        deferIfParked: true,
        expectedHost: EXPECTED_HOST,
        lifecycleOrigin: "desktop",
      });
    }

    it("refuses E_HOST_RESTART_TARGET_CHANGED when pid.json names a different live host, stopping nothing", async () => {
      const { ownProcessStartIdentity } =
        await import("../../store/process-identity");
      await writePidMetadata({
        pid: process.pid,
        identity: ownProcessStartIdentity(),
      });

      const command = await buildBoundForceRestart();

      await expect(command(fakeCtx())).rejects.toMatchObject({
        code: "E_HOST_RESTART_TARGET_CHANGED",
        message: expect.stringContaining("so nothing was stopped"),
      });
      expect(mocks.controllerCalls).toEqual([]);
    });

    it("restarts when pid.json still names the confirmed host", async () => {
      await writePidMetadata({
        pid: EXPECTED_HOST.pid,
        identity: EXPECTED_HOST.startIdentity,
      });

      const command = await buildBoundForceRestart();
      await command(fakeCtx());

      expect(mocks.stopForRestartForceValues).toEqual([true]);
      expect(mocks.controllerCalls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
    });

    it("restarts when no host is published", async () => {
      const command = await buildBoundForceRestart();
      await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual([
        "stopForRestart",
        "relaunchAfterRestart",
      ]);
    });

    it("refuses when pid.json cannot be read, stopping nothing", async () => {
      const { hostPidMetadataPath } = await import("../../store/paths");
      const path = hostPidMetadataPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "{ not json", "utf8");

      const command = await buildBoundForceRestart();

      await expect(command(fakeCtx())).rejects.toMatchObject({
        code: "E_HOST_RESTART_TARGET_CHANGED",
      });
      expect(mocks.controllerCalls).toEqual([]);
    });

    // The admission check above runs once the command holds the lock, but a
    // host the supervisor admitted earlier can publish after it and before
    // the stop. The stop re-reads pid.json at each of its own edges.
    it("refuses a host published after the admission check and before the stop, stopping and relaunching nothing", async () => {
      const { ownProcessStartIdentity } =
        await import("../../store/process-identity");
      await writePidMetadata({
        pid: EXPECTED_HOST.pid,
        identity: EXPECTED_HOST.startIdentity,
      });
      mocks.afterAdmission = async () => {
        await writePidMetadata({
          pid: process.pid,
          identity: ownProcessStartIdentity(),
        });
      };

      const command = await buildBoundForceRestart();

      await expect(command(fakeCtx())).rejects.toMatchObject({
        code: "E_HOST_RESTART_TARGET_CHANGED",
        message: expect.stringContaining("so nothing was stopped"),
      });
      expect(mocks.controllerCalls).toEqual([]);
    });

    // The relaunch's `kickstart -k` / `systemctl restart` kills whatever the
    // label runs, so it is as destructive as the stop and is held to the
    // confirmed host up to its own launch.
    it("refuses a host published after the stop and before the relaunch's launch, issuing no launch, and says the stop had already run", async () => {
      const { ownProcessStartIdentity } =
        await import("../../store/process-identity");
      await writePidMetadata({
        pid: EXPECTED_HOST.pid,
        identity: EXPECTED_HOST.startIdentity,
      });
      mocks.launchCall = async () => undefined;
      mocks.afterStop = async () => {
        await writePidMetadata({
          pid: process.pid,
          identity: ownProcessStartIdentity(),
        });
      };

      const command = await buildBoundForceRestart();

      await expect(command(fakeCtx())).rejects.toMatchObject({
        code: "E_HOST_RESTART_TARGET_CHANGED",
        message: expect.stringContaining(
          "its stop had already run against the confirmed host",
        ),
      });
      expect(mocks.launches).toBe(0);
    });

    it("accepts the host the relaunch's own launch publishes, and holds nothing after it", async () => {
      const { ownProcessStartIdentity } =
        await import("../../store/process-identity");
      await writePidMetadata({
        pid: EXPECTED_HOST.pid,
        identity: EXPECTED_HOST.startIdentity,
      });
      // The supervisor the launch brings up publishes its host while the
      // launching call is still running; the stub then makes one more service
      // call of the same command.
      mocks.launchCall = async () => {
        await writePidMetadata({
          pid: process.pid,
          identity: ownProcessStartIdentity(),
        });
      };

      const command = await buildBoundForceRestart();
      const result = await command(fakeCtx());

      expect(result.data).toMatchObject({ restarted: true });
      expect(mocks.launches).toBe(1);
    });

    it("an --if-idle restart refuses a replaced host before its busy probe", async () => {
      const { ownProcessStartIdentity } =
        await import("../../store/process-identity");
      await writePidMetadata({
        pid: process.pid,
        identity: ownProcessStartIdentity(),
      });
      const { buildHostRestartCommand } = await import("../host-restart");
      const command = buildHostRestartCommand({
        ifIdle: true,
        force: false,
        deferIfParked: true,
        expectedHost: EXPECTED_HOST,
        lifecycleOrigin: "desktop",
      });

      await expect(command(fakeCtx())).rejects.toMatchObject({
        code: "E_HOST_RESTART_TARGET_CHANGED",
      });
      expect(mocks.busyCalls).toEqual([]);
      expect(mocks.controllerCalls).toEqual([]);
    });

    // The same command over a real platform controller and a recording
    // runner, so what is refused is the controller's own subprocess call.
    describe("through a platform controller", () => {
      const spawned: ChildProcess[] = [];

      afterEach(() => {
        for (const child of spawned.splice(0)) child.kill("SIGKILL");
      });

      async function startedChild(source: string): Promise<ChildProcess> {
        const script = join(
          osHome.current,
          `child-${String(spawned.length)}.js`,
        );
        writeFileSync(script, source, "utf8");
        const child = spawn(process.execPath, [script], { stdio: "ignore" });
        spawned.push(child);
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", () => resolve());
          child.once("error", reject);
        });
        return child;
      }

      // A pid nothing holds any more: its record is "gone" without any
      // process-table fixture.
      async function exitedPid(): Promise<number> {
        const child = await startedChild("");
        await new Promise<void>((resolve) => {
          child.once("exit", () => resolve());
        });
        if (child.pid === undefined) throw new Error("child had no pid");
        return child.pid;
      }

      async function publishThisProcess(): Promise<void> {
        const { ownProcessStartIdentity } =
          await import("../../store/process-identity");
        await writePidMetadata({
          pid: process.pid,
          identity: ownProcessStartIdentity(),
        });
      }

      async function buildBoundRestart(host: {
        readonly pid: number;
        readonly startIdentity: string;
      }): Promise<CommandFn> {
        const { buildHostRestartCommand } = await import("../host-restart");
        return buildHostRestartCommand({
          ifIdle: false,
          force: false,
          deferIfParked: true,
          expectedHost: host,
          lifecycleOrigin: "desktop",
        });
      }

      it("macOS: a stop that asks for a job recycle never reaches `kickstart -k` when a different host is published after it", async () => {
        const { createMacosController } =
          await import("../../service/platforms/macos");
        const pid = await exitedPid();
        const host = { pid, startIdentity: `linux:boot-a ${String(pid)}` };
        await writePidMetadata({ pid, identity: host.startIdentity });
        const calls: string[] = [];
        mocks.realController = createMacosController(async (command, args) => {
          calls.push([command, ...args].join(" "));
          // The job's SIGTERM lands and the host exits; a different one comes
          // up before the relaunch.
          if (args[0] === "kill") await publishThisProcess();
          return { stdout: "", stderr: "", exitCode: 0 };
        });

        const command = await buildBoundRestart(host);

        await expect(command(fakeCtx())).rejects.toMatchObject({
          code: "E_HOST_RESTART_TARGET_CHANGED",
          message: expect.stringContaining(
            "its stop had already run against the confirmed host",
          ),
        });
        expect(calls.some((call) => / kill /.test(call))).toBe(true);
        expect(calls.some((call) => call.includes("kickstart"))).toBe(false);
      });

      it("Linux: a forced-recycle stop never reaches `systemctl restart` when a different host is published after it", async () => {
        const { createLinuxController, setRestartStopGracesForTests } =
          await import("../../service/platforms/linux");
        const { readProcessStartIdentity } =
          await import("../../store/process-identity");
        // The host survives both signals, so the stop can only report a
        // recycle.
        const live = await startedChild("setInterval(() => undefined, 1000);");
        const pid = live.pid;
        if (pid === undefined) throw new Error("child had no pid");
        const startIdentity = readProcessStartIdentity(pid);
        if (startIdentity === null) throw new Error("no start identity");
        await writePidMetadata({ pid, identity: startIdentity });
        setRestartStopGracesForTests({ sigtermMs: 20, sigkillMs: 20 });
        try {
          const calls: string[] = [];
          mocks.realController = createLinuxController(
            async (command, args) => {
              calls.push([command, ...args].join(" "));
              if (args.includes("--signal=SIGKILL")) {
                await publishThisProcess();
              }
              return { stdout: "", stderr: "", exitCode: 0 };
            },
          );

          const command = await buildBoundRestart({ pid, startIdentity });

          await expect(command(fakeCtx())).rejects.toMatchObject({
            code: "E_HOST_RESTART_TARGET_CHANGED",
            message: expect.stringContaining(
              "its stop had already run against the confirmed host",
            ),
          });
          expect(calls.some((call) => call.includes("--signal=SIGKILL"))).toBe(
            true,
          );
          expect(
            calls.some((call) => /systemctl --user restart/.test(call)),
          ).toBe(false);
        } finally {
          setRestartStopGracesForTests(null);
        }
      });

      // A launch whose proof no supervisor acknowledged is retried on a read
      // that nothing runs. A host published after that read is not the first
      // launch's, so the retry is held to the confirmed host again.
      it("Linux: a retried launch is refused when a different host is published after the first launch went unacknowledged", async () => {
        const { createLinuxController } =
          await import("../../service/platforms/linux");
        const { serviceLabelFor, serviceManifestPath } =
          await import("../../service/label");
        const { SpawnAcknowledgementTimeoutError } =
          await import("@traycer-clients/shared/host-start-adoption/spawn-acknowledgement-error");
        const pid = await exitedPid();
        const host = { pid, startIdentity: `linux:boot-a ${String(pid)}` };
        await writePidMetadata({ pid, identity: host.startIdentity });
        // The service is registered, which is what a status read needs to see.
        const manifest = serviceManifestPath(serviceLabelFor("production"));
        mkdirSync(dirname(manifest), { recursive: true });
        writeFileSync(manifest, "[Unit]\n", "utf8");
        mocks.spawnWaitFor = async (publication) => {
          if (publication === 1) {
            return async () => {
              throw new SpawnAcknowledgementTimeoutError();
            };
          }
          // The second proof is published as the retry reaches its edge.
          await publishThisProcess();
          return async () => undefined;
        };
        const calls: string[] = [];
        mocks.realController = createLinuxController(async (command, args) => {
          calls.push([command, ...args].join(" "));
          return { stdout: "", stderr: "", exitCode: 0 };
        });

        const command = await buildBoundRestart(host);

        await expect(command(fakeCtx())).rejects.toMatchObject({
          code: "E_HOST_RESTART_TARGET_CHANGED",
        });
        expect(
          calls.filter((call) => /systemctl --user start/.test(call)),
        ).toHaveLength(1);
      });
    });
  });
});
