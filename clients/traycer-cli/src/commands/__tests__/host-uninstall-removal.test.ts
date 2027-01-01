import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readStopIntent } from "../../host/stop-intent";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { supervisorRecordPath } from "@traycer/protocol/config/supervisor-record";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { HostPidMetadata } from "../../host/pid-metadata";
import type { PublishedProcessIdentityVerdict } from "../../store/process-identity";

// `host uninstall` against a published host, through the real command, lock,
// claim client and stop intent. Only the host's RPC answers, the process table,
// the service manager and the installer are doubles, and each records what it
// was asked in one shared order.

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const world = vi.hoisted(() => ({
  events: [] as string[],
  verdicts: new Map<number, PublishedProcessIdentityVerdict>(),
  onProbe: null as ((pid: number) => void) | null,
  onDeregister: null as (() => void) | null,
  failDuringDeregister: false,
  insideHostUnit: false,
  removalSlotEmpty: true,
  forcedTarget: null as {
    readonly pid: number;
    readonly startIdentity: string;
  } | null,
  removalIntentReasonAtForce: null as string | null,
  uninstallOptions: [] as {
    readonly onRemovalStarted?: () => void;
    readonly removalStopped?: boolean;
    readonly force?: boolean;
  }[],
  claim: vi.fn(),
  commit: vi.fn(),
}));

vi.mock("../../store/process-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/process-identity")>()),
  getPublishedProcessIdentityVerdict: async (pid: number) => {
    const verdict = world.verdicts.get(pid) ?? "dead";
    world.onProbe?.(pid);
    return verdict;
  },
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  callHostRpcAtExplicitEndpoint: async (method: string) => {
    world.events.push(method);
    return world.claim();
  },
  callHostRpcAtEndpoint: async (method: string) => {
    world.events.push(method);
    return method === "lifecycle.commitShutdown"
      ? world.commit()
      : { released: true };
  },
}));

vi.mock("../../host/cgroup-relocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/cgroup-relocation")>()),
  assertNotInsideHostUnit: async () => {
    if (world.insideHostUnit) throw new Error("inside the host unit");
  },
}));

vi.mock("../../host/update-mutation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/update-mutation")>()),
  forceStopRemovalTarget: async (
    _label: unknown,
    target: { readonly pid: number; readonly startIdentity: string },
  ) => {
    world.events.push("force stop");
    world.forcedTarget = target;
    world.removalIntentReasonAtForce =
      (await readStopIntent("production"))?.reason ?? null;
    hostExits();
  },
}));

vi.mock("../../service/platforms/linux", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/platforms/linux")>()),
  linuxRemovalState: async () => "absent" as const,
}));

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    removalSlotEmpty: async (environment: "dev" | "production") =>
      world.removalSlotEmpty
        ? actual.removalSlotEmpty(environment, null)
        : false,
    createServiceController: () => ({
      uninstall: async (options: {
        readonly onRemovalStarted?: () => void;
        readonly removalStopped?: boolean;
        readonly force?: boolean;
      }) => {
        world.uninstallOptions.push(options);
        options.onRemovalStarted?.();
        world.events.push("deregister");
        world.onDeregister?.();
        if (world.failDuringDeregister) {
          throw new Error("service manager failed after disabling the unit");
        }
      },
      stop: async () => {
        world.events.push("service stop");
        hostExits();
      },
      status: async () => ({
        state: "not-installed" as const,
        version: null,
        listenUrl: null,
        pid: null,
      }),
    }),
  };
});

vi.mock("../../installer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../installer")>()),
  uninstallHost: async () => {
    world.events.push("remove install");
    return {
      removedRecord: null,
      removedInstallDir: true,
      removedStagedDir: true,
      purgedRuntime: false,
    };
  },
}));

import { CLI_ERROR_CODES } from "../../runner/errors";
import { writeSupervisorRecordsFixture } from "../../host/__tests__/fixtures/parked-attempt-and-supervisor";
import { HOST_EXIT_WAIT_MS } from "../../host/published-process-exit";
import { supervisorRunStatePath } from "../../host/lifecycle-files";
import {
  hostHomeDir,
  hostPidMetadataPath,
  hostStopIntentPath,
} from "../../store/paths";
import type { CommandResult } from "../../runner/runner";
import {
  buildHostUninstallCommand,
  type HostUninstallArgs,
} from "../host-uninstall";
import { makeCtx } from "./command-test-support";

// Above every platform's pid range, so the real process table has none of them.
const HOST_PID = 2_000_000_001;
const SUCCESSOR_PID = 2_000_000_002;
const SUPERVISOR_PID = 2_000_000_003;
const HOST_IDENTITY: ProcessStartIdentity = "linux:fixture-boot 44";
const SUCCESSOR_IDENTITY: ProcessStartIdentity = "linux:fixture-boot 45";
const SUPERVISOR_IDENTITY: ProcessStartIdentity = "linux:fixture-boot 43";

const CLAIM = "lifecycle.claimShutdown";
const COMMIT = "lifecycle.commitShutdown";
const RELEASE = "lifecycle.releaseShutdown";

const REMOVE_ALL: HostUninstallArgs = { all: true, force: false };

function publish(pid: number, identity: ProcessStartIdentity): void {
  const metadata: HostPidMetadata = {
    pid,
    hostId: "host-under-test",
    version: "1.9.0",
    websocketUrl: "ws://127.0.0.1:51234/rpc",
    startedAt: "2026-07-12T00:00:00.000Z",
    processStartIdentity: identity,
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
  };
  const path = hostPidMetadataPath("production");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(metadata));
  world.verdicts.set(pid, "current");
}

function hostExits(): void {
  world.verdicts.set(HOST_PID, "dead");
  rmSync(hostPidMetadataPath("production"), { force: true });
}

async function writeLiveServiceSupervisor(
  admission: "granted" | "unattended",
): Promise<void> {
  const { ownProcessStartIdentity } =
    await import("../../store/process-identity");
  const { writeSupervisorRecords } = await import("../../host/lifecycle-files");
  world.verdicts.set(process.pid, "current");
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
      admission,
      origin: null,
      adopted: false,
      lastPresence: null,
      updatedAt: "2026-09-01T00:00:00.000Z",
    },
  });
}

function successorReplacesHost(): void {
  world.verdicts.set(HOST_PID, "dead");
  publish(SUCCESSOR_PID, SUCCESSOR_IDENTITY);
}

function uninstall(args: HostUninstallArgs): Promise<CommandResult> {
  return buildHostUninstallCommand({ ...args, lifecycleOrigin: "terminal" })(
    makeCtx(),
  );
}

beforeEach(() => {
  rmSync(hostHomeDir("production"), { recursive: true, force: true });
  world.events = [];
  world.verdicts.clear();
  world.onProbe = null;
  world.onDeregister = null;
  world.failDuringDeregister = false;
  world.insideHostUnit = false;
  world.removalSlotEmpty = true;
  world.forcedTarget = null;
  world.removalIntentReasonAtForce = null;
  world.uninstallOptions = [];
  world.claim.mockReset();
  world.claim.mockResolvedValue({ granted: { token: "removal-token" } });
  world.commit.mockReset();
  world.commit.mockImplementation(() => {
    hostExits();
    return { committed: true };
  });
  publish(HOST_PID, HOST_IDENTITY);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("host uninstall over a running host", () => {
  it.each([
    { all: true, teardown: ["deregister", "remove install"] },
    { all: false, teardown: ["remove install"] },
  ])(
    "stops the host before it changes anything (--all: $all)",
    async ({ all, teardown }) => {
      await expect(uninstall({ all, force: false })).resolves.toMatchObject({
        exitCode: 0,
        data: { removedInstallDir: true },
      });

      expect(world.events).toEqual([CLAIM, COMMIT, ...teardown]);
    },
  );

  it.runIf(process.platform === "linux")(
    "leaves a terminal run untouched",
    async () => {
      await writeSupervisorRecordsFixture(
        "production",
        SUPERVISOR_PID,
        "foreground",
        SUPERVISOR_IDENTITY,
      );
      world.verdicts.set(SUPERVISOR_PID, "current");
      await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
        message:
          "The host was started in a terminal. Please stop it there with Ctrl-C, then try again.",
      });
      expect(world.events).toEqual([]);
      expect(existsSync(hostStopIntentPath("production"))).toBe(false);
    },
  );

  it("waits for the service supervisor to exit after commit before deregistration", async () => {
    await writeSupervisorRecordsFixture(
      "production",
      SUPERVISOR_PID,
      "unattended",
      SUPERVISOR_IDENTITY,
    );
    world.verdicts.set(SUPERVISOR_PID, "current");
    let eventsAtSupervisorExit: readonly string[] | null = null;
    world.commit.mockImplementation(() => {
      hostExits();
      world.onProbe = (pid) => {
        if (pid !== SUPERVISOR_PID) return;
        world.onProbe = null;
        eventsAtSupervisorExit = [...world.events];
        world.verdicts.set(SUPERVISOR_PID, "dead");
      };
      return { committed: true };
    });

    await uninstall(REMOVE_ALL);

    expect(eventsAtSupervisorExit).toEqual([CLAIM, COMMIT]);
    expect(world.events).toEqual([
      CLAIM,
      COMMIT,
      "deregister",
      "remove install",
    ]);
  });

  it("refuses a busy host with nothing changed and no stop intent written", async () => {
    world.claim.mockResolvedValue({ denied: "busy" });

    await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: "Finish work and close terminals first.",
    });

    expect(world.events).toEqual([CLAIM]);
    expect(existsSync(hostStopIntentPath("production"))).toBe(false);
  });

  it("takes back its stop intent when the host refuses the commit", async () => {
    let intentAtCommit = false;
    world.commit.mockImplementation(() => {
      intentAtCommit = existsSync(hostStopIntentPath("production"));
      return { denied: "expired-or-unknown" };
    });

    await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });

    expect(intentAtCommit).toBe(true);
    expect(world.events).toEqual([CLAIM, COMMIT, RELEASE]);
    expect(existsSync(hostStopIntentPath("production"))).toBe(false);
  });

  it("says why it refuses inside the host's own unit, before it asks the host", async () => {
    world.insideHostUnit = true;

    await expect(uninstall(REMOVE_ALL)).rejects.toThrow("inside the host unit");

    expect(world.events).toEqual([]);
    expect(existsSync(hostStopIntentPath("production"))).toBe(false);
  });

  it("does not ask the host to stop when its supervisor record cannot be read", async () => {
    writeFileSync(supervisorRecordPath(hostHomeDir("production")), "{");

    await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      details: { serviceDeregistrationRequested: false },
    });

    expect(world.events).toEqual([]);
  });

  it("does not ask the host to stop when its supervisor run record cannot be read", async () => {
    writeFileSync(supervisorRunStatePath("production"), "{");

    await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      details: { serviceDeregistrationRequested: false },
    });

    expect(world.events).toEqual([]);
  });

  it("changes nothing when the host does not answer the claim", async () => {
    world.claim.mockRejectedValue(new Error("dial failed"));

    await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      details: {
        removedInstallDir: false,
        serviceDeregistrationRequested: false,
      },
    });

    expect(world.events).toEqual([CLAIM]);
  });

  it.each([
    { all: true, forced: "'traycer host uninstall --all --force'" },
    { all: false, forced: "'traycer host uninstall --force'" },
  ])(
    "changes nothing when the host agrees to stop and never exits, naming $forced",
    async ({ all, forced }) => {
      const waiting = Promise.withResolvers<void>();
      world.commit.mockImplementation(() => {
        world.onProbe = () => waiting.resolve();
        return { committed: true };
      });
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
      });

      const outcome = uninstall({ all, force: false }).then(
        () => null,
        (error: unknown) => error,
      );
      await waiting.promise;
      await vi.advanceTimersByTimeAsync(HOST_EXIT_WAIT_MS);

      await expect(outcome).resolves.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        message: expect.stringContaining(forced),
      });
      expect(world.events).toEqual([CLAIM, COMMIT]);
    },
  );
});

describe("host uninstall when another host appears after the stop", () => {
  it("leaves the service registered when it appears before the deregistration", async () => {
    world.commit.mockImplementation(() => {
      successorReplacesHost();
      return { committed: true };
    });

    await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      details: { serviceDeregistrationRequested: false },
    });

    expect(world.events).toEqual([CLAIM, COMMIT]);
  });

  it("keeps the install when it appears after the deregistration, and says the service is gone", async () => {
    world.onDeregister = successorReplacesHost;

    await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      details: { serviceDeregistrationRequested: true },
    });

    expect(world.events).toEqual([CLAIM, COMMIT, "deregister"]);
  });
});

describe("the in-app removal's own steps", () => {
  it("--prepare-removal stops the host and touches neither the service nor the files", async () => {
    await expect(
      uninstall({ all: false, force: false, prepareRemoval: true }),
    ).resolves.toMatchObject({ data: { stopped: true }, exitCode: 0 });

    expect(world.events).toEqual([CLAIM, COMMIT]);
  });

  it("--require-stopped refuses a live host without asking it to stop", async () => {
    await expect(
      uninstall({ ...REMOVE_ALL, requireStopped: true }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      details: { serviceDeregistrationRequested: false },
    });

    expect(world.events).toEqual([]);
  });

  it("--require-stopped removes a host that has already stopped", async () => {
    hostExits();

    await expect(
      uninstall({ ...REMOVE_ALL, requireStopped: true }),
    ).resolves.toMatchObject({ exitCode: 0 });

    expect(world.events).toEqual(["deregister", "remove install"]);
  });

  it.each([
    { step: "--prepare-removal", args: { all: false, prepareRemoval: true } },
    { step: "--require-stopped", args: { all: true, requireStopped: true } },
  ])("$step refuses --force and changes nothing", async ({ args }) => {
    hostExits();

    await expect(uninstall({ ...args, force: true })).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });

    expect(world.events).toEqual([]);
  });
});

it("reports a manager failure after its first change as incomplete removal", async () => {
  world.failDuringDeregister = true;

  await expect(uninstall(REMOVE_ALL)).rejects.toMatchObject({
    code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
    message: "Traycer removal incomplete. Try again.",
    details: {
      serviceDeregistrationRequested: true,
      removalStarted: true,
    },
  });

  expect(world.events).toEqual([CLAIM, COMMIT, "deregister"]);
});

describe("host uninstall --all --force when another host replaces the one it identified", () => {
  it("ends nothing when the replacement appears before the first change", async () => {
    world.onProbe = (pid) => {
      if (pid !== HOST_PID) return;
      world.onProbe = null;
      successorReplacesHost();
    };

    await expect(uninstall({ all: true, force: true })).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });

    expect(world.events).toEqual([]);
  });

  it("never stops a replacement that appears after the deregistration", async () => {
    hostExits();
    world.onDeregister = successorReplacesHost;

    await expect(uninstall({ all: true, force: true })).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      details: { serviceDeregistrationRequested: true },
    });

    expect(world.events).toEqual(["deregister"]);
  });
});

describe("Linux host uninstall --all --force", () => {
  it("announces removal before force-stopping only the published process and deregisters with that stop recorded", async () => {
    await expect(uninstall({ all: true, force: true })).resolves.toMatchObject({
      exitCode: 0,
    });

    expect(world.forcedTarget).toEqual({
      pid: HOST_PID,
      startIdentity: HOST_IDENTITY,
    });
    expect(world.removalIntentReasonAtForce).toBe("uninstall");
    expect(world.events).toEqual([
      "force stop",
      "deregister",
      "remove install",
    ]);
    expect(world.uninstallOptions).toMatchObject([{ removalStopped: true }]);
  });

  it.skipIf(process.platform !== "linux").each([
    {
      all: true,
      force: false,
      admission: "unattended" as const,
      publication: "absent" as const,
    },
    {
      all: true,
      force: true,
      admission: "granted" as const,
      publication: "absent" as const,
    },
    {
      all: false,
      force: false,
      admission: "granted" as const,
      publication: "stale" as const,
    },
    {
      all: false,
      force: true,
      admission: "unattended" as const,
      publication: "stale" as const,
    },
  ])(
    "warns about a live service supervisor with $publication publication and gives scoped recovery (all: $all, force: $force, admission: $admission)",
    async ({ all, force, admission, publication }) => {
      if (publication === "absent") hostExits();
      await writeLiveServiceSupervisor(admission);
      if (publication === "stale") world.verdicts.set(HOST_PID, "dead");

      const caught: unknown = await uninstall({ all, force }).then(
        () => null,
        (error: unknown) => error,
      );

      expect(caught).toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      });
      const message = (caught as { message: string }).message;
      expect(message).toContain("Save work and warn everyone first");
      expect(message).toContain("can end running work");
      if (all) {
        const serviceUninstall = message.indexOf(
          "traycer host service uninstall",
        );
        const removeAll = message.indexOf("traycer host uninstall --all");
        expect(serviceUninstall).toBeGreaterThanOrEqual(0);
        expect(removeAll).toBeGreaterThan(serviceUninstall);
      } else {
        const stop = message.indexOf("traycer host stop");
        const uninstall = message.indexOf("traycer host uninstall");
        expect(stop).toBeGreaterThanOrEqual(0);
        expect(uninstall).toBeGreaterThan(stop);
        expect(message).not.toContain("traycer host service uninstall");
        expect(message).not.toContain("traycer host uninstall --all");
      }
      expect(world.events).toEqual([]);
      expect(world.uninstallOptions).toEqual([]);
    },
  );

  it.skipIf(process.platform !== "linux")(
    "does not give destructive recovery guidance when no supervisor or child evidence identifies the live slot",
    async () => {
      hostExits();
      world.removalSlotEmpty = false;

      const caught: unknown = await uninstall({ all: true, force: true }).then(
        () => null,
        (error: unknown) => error,
      );

      expect(caught).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "Could not confirm that the host stopped. Retry the command.",
      });
      const message = (caught as { message: string }).message;
      expect(message).not.toContain("traycer host service uninstall");
      expect(message).not.toContain("traycer host uninstall --all");
      expect(message).not.toContain("--force");
      expect(world.events).toEqual([]);
      expect(world.uninstallOptions).toEqual([]);
    },
  );
});
