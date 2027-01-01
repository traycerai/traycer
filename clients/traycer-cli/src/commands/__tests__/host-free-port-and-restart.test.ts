import { useHome } from "../../../../../scripts/test-home";
import { mkdtempSync, rmSync } from "node:fs";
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
import { writeAttemptRecordForEnvironment } from "./attempt-record-test-support";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import type { HostInstallRecord } from "../../manifest/host-install";
// Use the producer type to catch new required fields without importing
// runtime code before vi.hoisted.
import type { KillConflictingPortOwnerResult } from "../../host/free-port-kill";

// The optional kill and the restart must share one CLI lock acquisition.
// The kill and verification logic is tested separately.

const commandTest = await vi.hoisted(async () => {
  const { createCommandTestScope } = await import("./command-test-scope");
  return createCommandTestScope();
});

const mocks = vi.hoisted(() =>
  commandTest.fixture(() => ({
    controllerCalls: [] as string[],
    lockCalls: [] as Array<{ reason: string }>,
    // The job the service manager runs for the label, when it is not the label.
    serviceJobId: null as string | null,
    lockEvents: [] as string[],
    killCalls: [] as Array<{ pid: number; port: number; commandName: string }>,
    killResult: {
      killed: true,
      killError: null,
      release: "released",
      releaseDetail: "port 51820 has no listener (pid 4242 released it)",
      holderPid: null,
    } as KillConflictingPortOwnerResult,
    killThrows: null as Error | null,
    // Cross the spawn edge only to observe the adoption proof's origin.
    crossSpawnEdge: false,
    publishedOrigins: [] as string[],
    credentialProvisionMock: vi.fn(),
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
        if (mocks.crossSpawnEdge) {
          const { atServiceSpawnEdge } =
            await import("../../service/spawn-edge");
          await atServiceSpawnEdge();
        }
      },
      hostStartAdoptionLabel: async (label: { id: string }) => {
        mocks.lockEvents.push("job read");
        return mocks.serviceJobId ?? label.id;
      },
    }),
  };
});

// The stub controller spawns no child to acknowledge adoption. Resolve
// immediately to avoid waiting out HOST_START_ADOPTION_ACK_WAIT_MS.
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
    // Recorded WITHOUT the capability callback so the `toEqual` assertions
    // below stay value-comparisons; the callback's wiring is exercised by
    // the revalidation tests, not by identity on this record.
    mocks.killCalls.push({
      pid: opts.pid,
      port: opts.port,
      commandName: opts.commandName,
    });
    await opts.verifyMutationCapability();
    if (mocks.killThrows !== null) throw mocks.killThrows;
    return mocks.killResult;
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
      const result = await fn();
      mocks.lockEvents.push("lock released");
      return result;
    },
  };
});

import { buildHostFreePortAndRestartCommand } from "../host-free-port-and-restart";
import type { CommandContext } from "../../runner/runner";

// Redirect homedir so the real contender lock and attempt record stay
// out of the operator's host home.
const osHome = vi.hoisted(() => commandTest.fixture(() => ({ current: "" })));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

let restoreHome: (() => void) | undefined;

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

// Return the written record so claims use its real install generation.
async function writeInstallRecordForAttestation(): Promise<HostInstallRecord> {
  const { writeHostInstallRecord } =
    await import("../../manifest/host-install");
  const record: HostInstallRecord = {
    installId: "free-port-and-restart-attestation-install",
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

describe("buildHostFreePortAndRestartCommand", () => {
  beforeEach(async () => {
    osHome.current = mkdtempSync(
      join(tmpdir(), "traycer-host-free-port-and-restart-cmd-test-"),
    );

    restoreHome = useHome(osHome.current);
    // Reload store/paths to bind this test's temporary home.
    vi.resetModules();
    // HOME-safety guard: prove the redirect actually took before any test
    // can touch a real path under it.
    const { hostHomeDir } = await import("../../store/paths");
    expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
    mocks.crossSpawnEdge = false;
    mocks.publishedOrigins = [];
    mocks.credentialProvisionMock.mockReset().mockResolvedValue({
      kind: "active",
      minted: true,
    });
    await import("../host-free-port-and-restart");
  });

  afterEach(() => {
    restoreHome?.();
    rmSync(osHome.current, { recursive: true, force: true });
  });

  it.each([false, true])(
    "protects team recovery before restarting with port repair %s",
    async (repair) => {
      mocks.controllerCalls = [];
      mocks.killCalls = [];
      const { hostHomeDir } = await import("../../store/paths");
      const { mkdir, writeFile } = await import("node:fs/promises");
      const home = hostHomeDir("production");
      await mkdir(home, { recursive: true });
      await writeFile(
        join(home, "team-recovery.json"),
        JSON.stringify({ state: { kind: "pending" } }),
      );
      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: repair ? 4242 : null,
        port: repair ? 51820 : null,
        deferIfParked: false,
        lifecycleOrigin: "terminal",
      });
      await expect(command(fakeCtx())).rejects.toMatchObject({
        code: "E_HOST_STORE_FORMAT_FLOOR",
      });
      expect(mocks.killCalls).toEqual([]);
      expect(mocks.controllerCalls).toEqual([]);
    },
  );

  it("with no pid, restarts inside one cli-lock acquisition without touching the kill helper", async () => {
    mocks.controllerCalls = [];
    mocks.lockCalls = [];
    mocks.killCalls = [];
    mocks.lockEvents = [];
    mocks.credentialProvisionMock.mockImplementation(() => {
      mocks.lockEvents.push("credential-probe");
      return Promise.resolve({ kind: "active", minted: true });
    });

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const command = buildHostFreePortAndRestartCommand({
      pid: null,
      port: null,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    const result = await command(fakeCtx());

    expect(mocks.lockCalls).toEqual([{ reason: "host-free-port-and-restart" }]);
    expect(mocks.killCalls).toEqual([]);
    expect(mocks.controllerCalls).toEqual(["restart"]);
    expect(result.data).toMatchObject({
      pid: null,
      killed: false,
      release: null,
    });
    expect(result.data).toMatchObject({
      credentialProvision: { kind: "active" },
    });
    expect(result.data).toHaveProperty("credentialProvision", {
      kind: "active",
    });
    expect(result.human).toContain("host authorized");
    expect(mocks.credentialProvisionMock).toHaveBeenCalledWith(
      expect.anything(),
      "start",
      null,
    );
    expect(mocks.lockEvents).toContain("lock released");
    expect(mocks.lockEvents.indexOf("lock released")).toBeLessThan(
      mocks.lockEvents.indexOf("credential-probe"),
    );
    expect(result.exitCode).toBe(0);
  });

  it("names the job it restarted when that is Desktop's agent", async () => {
    mocks.serviceJobId = "ai.traycer.host.agent";
    try {
      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");

      const result = await buildHostFreePortAndRestartCommand({
        pid: null,
        port: null,
        deferIfParked: false,
        lifecycleOrigin: "terminal",
      })(fakeCtx());

      expect(result.human).toContain(
        "restart requested for service 'ai.traycer.host.agent'",
      );
      expect(mocks.lockEvents.slice(-2)).toEqual(["job read", "lock released"]);
    } finally {
      mocks.serviceJobId = null;
      mocks.lockEvents = [];
    }
  });

  it("publishes the restart's adoption proof as `maintenance`, whoever asked for it", async () => {
    // Lifecycle modes: the restart leg brings back a run that already
    // existed, so it records `maintenance` in the proof the supervisor
    // consumes - `--lifecycle-origin` is accepted on this command and inert.
    mocks.controllerCalls = [];
    mocks.lockCalls = [];
    mocks.killCalls = [];
    mocks.crossSpawnEdge = true;

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const command = buildHostFreePortAndRestartCommand({
      pid: null,
      port: null,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    const result = await command(fakeCtx());

    expect(mocks.controllerCalls).toEqual(["restart"]);
    expect(mocks.publishedOrigins).toEqual(["maintenance"]);
    expect(result.exitCode).toBe(0);
  });

  it("with a pid+port, kills then restarts inside the SAME cli-lock acquisition", async () => {
    mocks.controllerCalls = [];
    mocks.lockCalls = [];
    mocks.killCalls = [];
    mocks.killResult = {
      killed: true,
      killError: null,
      release: "released",
      releaseDetail: "pid 4242 exited after SIGTERM",
      holderPid: null,
    };

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const command = buildHostFreePortAndRestartCommand({
      pid: 4242,
      port: 51820,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    const result = await command(fakeCtx());

    expect(mocks.lockCalls).toEqual([{ reason: "host-free-port-and-restart" }]);
    expect(mocks.killCalls).toEqual([
      {
        pid: 4242,
        port: 51820,
        commandName: "host free-port-and-restart",
      },
    ]);
    expect(mocks.controllerCalls).toEqual(["restart"]);
    expect(result.data).toMatchObject({
      pid: 4242,
      killed: true,
      release: "released",
    });
    expect(result.exitCode).toBe(0);
  });

  it("rejects --pid without --port before ever acquiring the lock", async () => {
    mocks.controllerCalls = [];
    mocks.lockCalls = [];
    mocks.killCalls = [];

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const command = buildHostFreePortAndRestartCommand({
      pid: 4242,
      port: null,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
    });
    expect(mocks.lockCalls).toEqual([]);
    expect(mocks.controllerCalls).toEqual([]);
  });

  it("a kill validation failure aborts before restart is ever called", async () => {
    mocks.controllerCalls = [];
    mocks.lockCalls = [];
    mocks.killCalls = [];
    mocks.killThrows = Object.assign(new Error("does not own port"), {
      code: "E_INVALID_ARGUMENT",
    });

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const command = buildHostFreePortAndRestartCommand({
      pid: 4242,
      port: 51820,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
    });
    expect(mocks.controllerCalls).toEqual([]);
    mocks.killThrows = null;
  });

  // A failed signal must not restart the host into an occupied port.
  it("a failed SIGTERM throws E_HOST_PORT_KILL_FAILED and never calls restart", async () => {
    mocks.controllerCalls = [];
    mocks.lockCalls = [];
    mocks.killCalls = [];
    mocks.killResult = {
      killed: false,
      killError: "EPERM",
      release: "still-held",
      releaseDetail: "SIGTERM was not delivered",
      holderPid: 4242,
    };

    const { buildHostFreePortAndRestartCommand } =
      await import("../host-free-port-and-restart");
    const command = buildHostFreePortAndRestartCommand({
      pid: 4242,
      port: 51820,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_HOST_PORT_KILL_FAILED",
    });
    expect(mocks.controllerCalls).toEqual([]);
  });

  it("release: still-held throws E_HOST_PORT_STILL_HELD and never calls restart", async () => {
    mocks.controllerCalls = [];
    mocks.lockCalls = [];
    mocks.killCalls = [];
    mocks.killResult = {
      killed: true,
      killError: null,
      release: "still-held",
      releaseDetail:
        "pid 4242 is still alive and still owns port 51820 5000ms after SIGTERM",
      holderPid: 4242,
    };

    const command = buildHostFreePortAndRestartCommand({
      pid: 4242,
      port: 51820,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_HOST_PORT_STILL_HELD",
    });
    expect(mocks.controllerCalls).toEqual([]);
  });

  // The original PID released the port. Name the replacement listener.
  it("names the replacement holder - not the dead original - when a new pid took the port", async () => {
    mocks.controllerCalls = [];
    mocks.killResult = {
      killed: true,
      killError: null,
      release: "still-held",
      releaseDetail:
        "pid 4242 released port 51820, but pid 7777 is now listening on it",
      holderPid: 7777,
    };

    const command = buildHostFreePortAndRestartCommand({
      pid: 4242,
      port: 51820,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    const rejection = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(rejection).toMatchObject({ code: "E_HOST_PORT_STILL_HELD" });
    const message = (rejection as { message: string }).message;
    expect(message).toContain("7777");
    // The dead original must NOT be the thing the user is told to stop.
    expect(message).not.toMatch(/Stop pid 4242 yourself/);
    expect(message).toMatch(/supervis/i);
    expect(mocks.controllerCalls).toEqual([]);
  });

  // After ESRCH, report the verified replacement listener. Leading with
  // the signal error would direct the user to the dead process.
  it("prefers the verified replacement holder over the signal error when both are present", async () => {
    mocks.controllerCalls = [];
    mocks.killResult = {
      killed: false,
      killError: "kill ESRCH",
      release: "still-held",
      releaseDetail:
        "pid 4242 released port 51820, but pid 7777 is now listening on it",
      holderPid: 7777,
    };

    const command = buildHostFreePortAndRestartCommand({
      pid: 4242,
      port: 51820,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    const rejection = await command(fakeCtx()).then(
      () => null,
      (err: unknown) => err,
    );

    expect(rejection).toMatchObject({ code: "E_HOST_PORT_STILL_HELD" });
    const message = (rejection as { message: string }).message;
    expect(message).toContain("7777");
    expect(message).not.toMatch(/could not terminate pid 4242/);
    // The signal's own fate is still recorded, just not the headline.
    expect(rejection).toMatchObject({ details: { killError: "kill ESRCH" } });
    expect(mocks.controllerCalls).toEqual([]);
  });

  it("release: unverified throws E_HOST_PORT_RELEASE_UNVERIFIED and never calls restart", async () => {
    mocks.controllerCalls = [];
    mocks.lockCalls = [];
    mocks.killCalls = [];
    mocks.killResult = {
      killed: true,
      killError: null,
      release: "unverified",
      releaseDetail:
        "could not determine whether pid 4242 still owns port 51820 (probe=unsupported)",
      holderPid: null,
    };

    const command = buildHostFreePortAndRestartCommand({
      pid: 4242,
      port: 51820,
      deferIfParked: false,
      lifecycleOrigin: "terminal",
    });
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_HOST_PORT_RELEASE_UNVERIFIED",
    });
    expect(mocks.controllerCalls).toEqual([]);
  });

  // Port repair can stop a service without relaunching it. Exercise deferral
  // with a real attempt record and the shared contender logic.
  describe("--defer-if-parked", () => {
    it("a stop-only record + --defer-if-parked refuses WITHOUT ever stopping the service", async () => {
      mocks.controllerCalls = [];
      mocks.lockCalls = [];
      mocks.killCalls = [];
      await writeAttemptRecordForEnvironment("production", {
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });

      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: null,
        port: null,
        deferIfParked: true,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual([]);
      expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
      // Paired positive, so this test cannot pass merely because the
      // command failed early and never reached the branch under test.
      expect(result.data).toMatchObject({
        restartedLabel: null,
        deferredForParkedActivation: true,
      });
    });

    it("the same stop-only record WITHOUT --defer-if-parked keeps the old behavior: stops the service", async () => {
      mocks.controllerCalls = [];
      mocks.lockCalls = [];
      mocks.killCalls = [];
      await writeAttemptRecordForEnvironment("production", {
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });

      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: null,
        port: null,
        deferIfParked: false,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["stop"]);
      expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
      expect(result.data).toMatchObject({
        restartedLabel: null,
        deferredForParkedActivation: false,
      });
      // After a stop-only decision, explain how to resume the parked update.
      expect(result.human).toContain("traycer host update");
    });

    it("a stop-only record with a failed SIGTERM composes the warning with the action that actually ran (stop), not a hardcoded restart claim", async () => {
      mocks.controllerCalls = [];
      mocks.lockCalls = [];
      mocks.killCalls = [];
      // After a failed SIGTERM, only verified release permits service
      // action. The warning must name the actual action, here a stop.
      mocks.killResult = {
        killed: false,
        killError: "EPERM",
        release: "released",
        releaseDetail: "port 51820 has no listener (freed before the signal)",
        holderPid: null,
      };
      await writeAttemptRecordForEnvironment("production", {
        phase: "waiting-to-activate",
        execution: "parked",
        continuation: "activate",
      });

      const { serviceLabelFor } = await import("../../service");
      const label = serviceLabelFor("production");
      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: 4242,
        port: 51820,
        deferIfParked: false,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["stop"]);
      expect(result.data).toMatchObject({ killed: false, killError: "EPERM" });
      expect(result.human).toBe(
        `pid 4242 could not be signalled (EPERM); port verified free anyway (port 51820 has no listener (freed before the signal)); stopped '${label.id}' without activating parked update bytes; the host is now down: an update to host 1.2.3 is parked at waiting-to-activate with no updater running; run 'traycer host update' to resume it, which also starts the host if none is running`,
      );
      mocks.killResult = {
        killed: true,
        killError: null,
        release: "released",
        releaseDetail: "port 51820 has no listener (pid 4242 released it)",
        holderPid: null,
      };
    });

    it("a restart-current record (restarting/activate) still restarts even with --defer-if-parked set", async () => {
      mocks.controllerCalls = [];
      mocks.lockCalls = [];
      mocks.killCalls = [];
      await writeAttemptRecordForEnvironment("production", {
        phase: "restarting",
        execution: "active",
        continuation: "activate",
      });

      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: null,
        port: null,
        deferIfParked: true,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["restart"]);
      expect(result.data).toMatchObject({
        restartedLabel: "ai.traycer.host",
        deferredForParkedActivation: false,
      });
    });
  });

  // A waiting-to-activate claim matching the installed bytes needs a restart.
  // The ordinary restart path must continue it, as host restart does.
  describe("a parked record whose claim matches the installed bytes", () => {
    it("restarts via the controller's restart, restartedLabel set, deferredForParkedActivation:false", async () => {
      mocks.controllerCalls = [];
      mocks.lockCalls = [];
      mocks.killCalls = [];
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

      const { serviceLabelFor } = await import("../../service");
      const label = serviceLabelFor("production");
      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: null,
        port: null,
        deferIfParked: false,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["restart"]);
      expect(result.data).toMatchObject({
        restartedLabel: label.id,
        deferredForParkedActivation: false,
      });
    });

    it("--defer-if-parked still defers even over a MATCHING park: decided before the park is examined", async () => {
      mocks.controllerCalls = [];
      mocks.lockCalls = [];
      mocks.killCalls = [];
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

      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: null,
        port: null,
        deferIfParked: true,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual([]);
      expect(result.data).toMatchObject({
        restartedLabel: null,
        deferredForParkedActivation: true,
      });
      // The install comparison runs for a DEFERRED record too (traycer#2208
      // review): a deferred park that still matches the install must not be
      // called stale.
      expect(result.human).toContain("run 'traycer host update' to resume it");
      expect(result.human).not.toContain("no longer matches");
    });

    it("--defer-if-parked over a MISMATCHING park: still defers, but the human text calls it stale, not resumable", async () => {
      mocks.controllerCalls = [];
      mocks.lockCalls = [];
      mocks.killCalls = [];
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

      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: null,
        port: null,
        deferIfParked: true,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual([]);
      expect(result.data).toMatchObject({
        restartedLabel: null,
        deferredForParkedActivation: true,
      });
      expect(result.human).toContain("installed host no longer matches");
    });

    it("an ACTIVE record (preparing/activate) stays stop-only regardless of a matching claim", async () => {
      mocks.controllerCalls = [];
      mocks.lockCalls = [];
      mocks.killCalls = [];
      const installed = await writeInstallRecordForAttestation();
      await writeAttemptRecordForEnvironment("production", {
        targetVersion: "1.7.0",
        phase: "preparing",
        execution: "active",
        continuation: "activate",
        claim: {
          installedVersion: "1.7.0",
          installGeneration: encodeInstallGeneration(installed),
          stageFingerprint: null,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      });

      const { buildHostFreePortAndRestartCommand } =
        await import("../host-free-port-and-restart");
      const command = buildHostFreePortAndRestartCommand({
        pid: null,
        port: null,
        deferIfParked: false,
        lifecycleOrigin: "terminal",
      });
      const result = await command(fakeCtx());

      expect(mocks.controllerCalls).toEqual(["stop"]);
      expect(result.data).toMatchObject({
        restartedLabel: null,
        deferredForParkedActivation: false,
      });
    });
  });
});
