import { mkdirSync, rmSync } from "node:fs";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { CommandContext } from "../../runner/runner";

const home = vi.hoisted(() => ({ path: "" }));
const mocks = vi.hoisted(() => ({
  failGuard: false,
  events: [] as string[],
  guardLocks: [] as Array<{ attempt: string; cli: string }>,
  publisherLocks: [] as Array<{
    admission: string;
    attempt: string;
    cli: string;
  }>,
  statuses: [] as Array<{
    state: "stopped" | "running";
    version: string | null;
    listenUrl: string | null;
    pid: number | null;
  }>,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  if (home.path === "") {
    home.path = mkdtempSync(join(actual.tmpdir(), "service-start-protected-"));
  }
  return { ...actual, homedir: () => home.path };
});

vi.mock("../../host/protected-automatic-recovery", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../host/protected-automatic-recovery")
    >();
  return {
    ...actual,
    assertProtectedRecoveryForLock: async (
      environment: "production" | "dev",
      _allowAbsentInstall: boolean,
      _lock: unknown,
    ) => {
      const [
        { readLockHolder },
        { hostHomeDir, cliLockPath },
        { updateAttemptLockPath },
      ] = await Promise.all([
        import("@traycer-clients/shared/host-lock/cross-process-lock"),
        import("../../store/paths"),
        import("@traycer-clients/shared/host-update"),
      ]);
      const [attempt, cli] = await Promise.all([
        readLockHolder(updateAttemptLockPath(hostHomeDir(environment))),
        readLockHolder(cliLockPath(environment)),
      ]);
      mocks.guardLocks.push({ attempt: attempt.kind, cli: cli.kind });
      mocks.events.push("guard");
      if (mocks.failGuard) {
        throw Object.assign(new Error("protected recovery refused"), {
          code: "E_HOST_UPDATE_ATTEMPT_ACTIVE",
          details: { reason: "protected-recovery" },
        });
      }
    },
  };
});

vi.mock("../../host/host-start-adoption", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/host-start-adoption")>();
  return {
    ...actual,
    publishHostStartAdoption: async (
      _capability: unknown,
      options: { admission: string },
    ) => {
      const [
        { readLockHolder },
        { hostHomeDir, cliLockPath },
        { updateAttemptLockPath },
      ] = await Promise.all([
        import("@traycer-clients/shared/host-lock/cross-process-lock"),
        import("../../store/paths"),
        import("@traycer-clients/shared/host-update"),
      ]);
      const [attempt, cli] = await Promise.all([
        readLockHolder(updateAttemptLockPath(hostHomeDir("production"))),
        readLockHolder(cliLockPath("production")),
      ]);
      mocks.publisherLocks.push({
        admission: options.admission,
        attempt: attempt.kind,
        cli: cli.kind,
      });
      mocks.events.push("publish");
      return {
        waitForSpawn: async () => undefined,
        cancel: async () => undefined,
      };
    },
  };
});

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    serviceLabelFor: () => ({
      id: "com.traycer.host",
      displayName: "Traycer Host",
      environment: "production",
      devSlot: null,
    }),
    createServiceController: () => ({
      status: async () => {
        mocks.events.push("status");
        return (
          mocks.statuses.shift() ?? {
            state: "stopped",
            version: null,
            listenUrl: null,
            pid: null,
          }
        );
      },
      start: async () => {
        const { atServiceSpawnEdge } = await import("../../service/spawn-edge");
        // Match the real platform controller's launch edge. Publication is
        // lazy and must not happen until the controller reaches this point.
        await atServiceSpawnEdge();
        mocks.events.push("start");
      },
      hostStartAdoptionLabel: async (label: { id: string }) => label.id,
    }),
  };
});

vi.mock("../../host/incumbent-check", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/incumbent-check")>()),
  findLiveIncumbentHost: async () => null,
}));

import { config } from "../../config";
import { buildServiceStartCommand } from "../service-start";

let originalTrust: readonly string[];

function context(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: true,
      environment: "production",
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    },
    output: {
      progress: () => undefined,
      human: () => undefined,
      humanRequired: () => undefined,
      emitResult: () => undefined,
      emitError: () => undefined,
    },
    progress: () => undefined,
  };
}

beforeEach(() => {
  mkdirSync(home.path, { recursive: true });
  originalTrust = config.hostTrustedMldsaPubkeys;
  config.hostTrustedMldsaPubkeys = ["test-trust-key"];
  mocks.failGuard = false;
  mocks.events = [];
  mocks.guardLocks = [];
  mocks.publisherLocks = [];
  mocks.statuses = [];
});

afterEach(() => {
  config.hostTrustedMldsaPubkeys = originalTrust;
});

afterAll(() => {
  if (home.path !== "") rmSync(home.path, { recursive: true, force: true });
});

describe("protected service-start recovery actuator", () => {
  it("propagates protected recovery refusal while both real locks are held, before status or start", async () => {
    mocks.failGuard = true;
    await expect(
      buildServiceStartCommand({ lifecycleOrigin: "desktop" })(context()),
    ).rejects.toMatchObject({
      code: "E_HOST_UPDATE_ATTEMPT_ACTIVE",
      details: { reason: "protected-recovery" },
    });
    expect(mocks.guardLocks).toEqual([{ attempt: "held", cli: "held" }]);
    expect(mocks.events).toEqual(["guard"]);
    expect(mocks.publisherLocks).toEqual([]);
  });

  it("routes ordinary no-debt protected start through the grant publisher under both real locks", async () => {
    mocks.statuses = [
      { state: "stopped", version: null, listenUrl: null, pid: null },
      { state: "running", version: "1.5.4", listenUrl: null, pid: 4242 },
    ];
    await buildServiceStartCommand({ lifecycleOrigin: "desktop" })(context());
    expect(mocks.guardLocks).toEqual([{ attempt: "held", cli: "held" }]);
    expect(mocks.publisherLocks).toEqual([
      {
        admission: "protected-recovery-maintenance",
        attempt: "held",
        cli: "held",
      },
    ]);
    expect(mocks.events.indexOf("guard")).toBeLessThan(
      mocks.events.indexOf("status"),
    );
    expect(mocks.events.indexOf("publish")).toBeLessThan(
      mocks.events.indexOf("start"),
    );
    expect(mocks.events).toContain("start");
  });
});
