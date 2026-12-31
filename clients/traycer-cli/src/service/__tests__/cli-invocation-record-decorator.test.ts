import { describe, expect, it, vi, beforeEach } from "vitest";
import type {
  CompetingRegistrationRetirement,
  ServiceController,
  ServiceLabel,
} from "../index";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const mocks = vi.hoisted(() => ({
  registrations: [] as string[],
  uninstalls: [] as string[],
  removals: [] as string[],
  hostHomes: [] as string[],
  callRegister: true,
  callUninstall: true,
  // When true, the mocked transaction wrapper throws BEFORE calling
  // `opts.uninstall()` at all - simulating a failed txn acquire - so tests
  // can assert nothing downstream (the stop intent) ran.
  throwBeforeUninstall: false,
  // Shared ordering trace: the transaction wrapper pushes "txn-open" before
  // calling the OS callback and "txn-commit" after it resolves, while the OS
  // callback itself (supplied per-test) pushes its own "os-*" marker, and the
  // stop-intent decorator pushes "stop-intent" when it writes the intent.
  // This proves the OS mutation runs INSIDE the transaction, not merely that
  // it ran at all, and that the transaction is entered before the intent is
  // written.
  order: [] as string[],
  platform: process.platform as NodeJS.Platform,
  accountHome: null as string | null,
  windowsCalls: [] as string[],
  // The `removed` predicate `withCliInvocationRecord` passes to
  // `runServiceRemovalWithInvocationRecord` for `retireCompetingRegistration`,
  // captured so tests can drive it directly against every
  // `CompetingRegistrationRetirement` kind rather than only the one kind a
  // single call happens to produce.
  lastRemovedPredicate: null as
    | ((result: CompetingRegistrationRetirement) => boolean)
    | null,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, platform: () => mocks.platform };
});

vi.mock("../cli-invocation-record", () => ({
  CLI_INVOCATION_TXN_WAIT_MS: 30_000,
  CLI_INVOCATION_TXN_POLL_MS: 100,
  runServiceRegistrationWithInvocationRecord: async (opts: {
    readonly serviceLabel: string;
    readonly hostHomeDir: string;
    readonly register: () => Promise<void>;
  }) => {
    mocks.registrations.push(opts.serviceLabel);
    mocks.hostHomes.push(opts.hostHomeDir);
    mocks.order.push("txn-open");
    if (mocks.callRegister) await opts.register();
    mocks.order.push("txn-commit");
  },
  runServiceUninstallWithInvocationRecord: async (opts: {
    readonly serviceLabel: string;
    readonly uninstall: () => Promise<void>;
  }) => {
    mocks.uninstalls.push(opts.serviceLabel);
    mocks.order.push("txn-open");
    if (mocks.throwBeforeUninstall) {
      throw new Error("txn-acquire-failed");
    }
    if (mocks.callUninstall) await opts.uninstall();
    mocks.order.push("txn-commit");
  },
  runServiceRemovalWithInvocationRecord: async (opts: {
    readonly serviceLabel: string;
    readonly hostHomeDir: string;
    readonly remove: () => Promise<CompetingRegistrationRetirement>;
    readonly removed: (result: CompetingRegistrationRetirement) => boolean;
  }) => {
    mocks.removals.push(opts.serviceLabel);
    mocks.hostHomes.push(opts.hostHomeDir);
    mocks.lastRemovedPredicate = opts.removed;
    mocks.order.push("txn-open");
    const result = await opts.remove();
    mocks.order.push("txn-commit");
    return result;
  },
}));

// The recording service controller runs with outside-cgroup admission.
vi.mock("../../host/cgroup-relocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/cgroup-relocation")>()),
  assertNotInsideHostUnit: async () => undefined,
}));

vi.mock("../../host/stop-intent", () => ({
  writeStopIntent: async () => {
    mocks.order.push("stop-intent");
    return true;
  },
  clearStopIntent: async () => undefined,
}));

// Every test file runs on a temp HOME (`vitest.setup.ts`). Here that home
// stands for the account's own, the one its service manager runs.
vi.mock("../home-binding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../home-binding")>();
  const os = await import("node:os");
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      accountHome: () => mocks.accountHome ?? os.homedir(), // home-use homedir fixture service account probe
    },
  };
});

vi.mock("../platforms/windows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platforms/windows")>();
  const windows = actual.createWindowsController(null, {
    now: actual.epochMicrosNow,
  });
  return {
    ...actual,
    createWindowsController: () => ({
      ...windows,
      prepareUnattendedHostSwap: async () => {
        mocks.windowsCalls.push("prepareUnattendedHostSwap");
        return null;
      },
      startForWindowsRecovery: async () => {
        mocks.windowsCalls.push("startForWindowsRecovery");
      },
    }),
  };
});

vi.mock("../../host/incumbent-check", () => ({
  findLiveIncumbentHost: async () => null,
}));

const { withCliInvocationRecord, withStopIntent, createServiceController } =
  await import("../index");
const { CLI_ERROR_CODES } = await import("../../runner/errors");
const { SERVICE_RUNS_ANOTHER_HOME } = await import("../home-binding");

const label: ServiceLabel = {
  id: "ai.traycer.host",
  displayName: "Traycer Host",
  environment: "production",
  devSlot: null,
};

function baseController(
  overrides: Partial<ServiceController>,
): ServiceController {
  const unimplemented = (): never => {
    throw new Error("not used in this test");
  };
  return {
    install: unimplemented,
    uninstall: unimplemented,
    status: unimplemented,
    stop: unimplemented,
    start: unimplemented,
    restart: unimplemented,
    stopForRestart: unimplemented,
    relaunchAfterRestart: unimplemented,
    relaunchRegistration: unimplemented,
    hostStartAdoptionLabel: unimplemented,
    retireCompetingRegistration: unimplemented,
    takeoverDesktopRegistration: unimplemented,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.registrations.length = 0;
  mocks.uninstalls.length = 0;
  mocks.removals.length = 0;
  mocks.hostHomes.length = 0;
  mocks.callRegister = true;
  mocks.callUninstall = true;
  mocks.throwBeforeUninstall = false;
  mocks.order.length = 0;
  mocks.lastRemovedPredicate = null;
  mocks.platform = process.platform;
  mocks.accountHome = null;
  mocks.windowsCalls.length = 0;
});

describe("withCliInvocationRecord", () => {
  it("runs OS install inside the registration transaction", async () => {
    const controller = withCliInvocationRecord(
      baseController({
        install: async () => {
          mocks.order.push("os-install");
        },
      }),
    );
    await controller.install({
      windowsBootRunLevel: null,
      label,
      cli: { command: "/abs/traycer", args: [] },
      enableLinger: false,
    });
    expect(mocks.registrations).toEqual([label.id]);
    expect(mocks.order).toEqual(["txn-open", "os-install", "txn-commit"]);
  });

  it("runs OS uninstall inside the uninstall transaction", async () => {
    const controller = withCliInvocationRecord(
      baseController({
        uninstall: async () => {
          mocks.order.push("os-uninstall");
        },
      }),
    );
    await controller.uninstall({ label, leaveForegroundRun: null });
    expect(mocks.uninstalls).toEqual([label.id]);
    expect(mocks.order).toEqual(["txn-open", "os-uninstall", "txn-commit"]);
  });

  it("propagates an OS install failure without swallowing it", async () => {
    const controller = withCliInvocationRecord(
      baseController({
        install: async () => {
          throw new Error("os-install-refused");
        },
      }),
    );
    await expect(
      controller.install({
        windowsBootRunLevel: null,
        label,
        cli: { command: "/abs/traycer", args: [] },
        enableLinger: false,
      }),
    ).rejects.toThrow("os-install-refused");
  });

  it("propagates an OS uninstall failure without swallowing it", async () => {
    const controller = withCliInvocationRecord(
      baseController({
        uninstall: async () => {
          throw new Error("os-uninstall-refused");
        },
      }),
    );
    await expect(
      controller.uninstall({ label, leaveForegroundRun: null }),
    ).rejects.toThrow("os-uninstall-refused");
  });

  it("leaves every other controller method untouched", () => {
    const status = vi.fn();
    const controller = withCliInvocationRecord(baseController({ status }));
    expect(controller.status).toBe(status);
  });

  it("forwards takeoverDesktopRegistration unchanged", () => {
    const takeoverDesktopRegistration = vi.fn();
    const controller = withCliInvocationRecord(
      baseController({ takeoverDesktopRegistration }),
    );
    expect(controller.takeoverDesktopRegistration).toBe(
      takeoverDesktopRegistration,
    );
  });
});

describe("withCliInvocationRecord retireCompetingRegistration wiring", () => {
  it("runs OS retireCompetingRegistration inside the removal transaction and returns its result unchanged", async () => {
    const retirement: CompetingRegistrationRetirement = {
      kind: "retired",
      bootedOut: true,
      manifestRemoved: true,
      agentStartRequested: false,
    };
    const controller = withCliInvocationRecord(
      baseController({
        retireCompetingRegistration: async () => {
          mocks.order.push("os-retire");
          return retirement;
        },
      }),
    );
    const result = await controller.retireCompetingRegistration(label);
    expect(result).toEqual(retirement);
    expect(mocks.removals).toEqual([label.id]);
    expect(mocks.order).toEqual(["txn-open", "os-retire", "txn-commit"]);
  });

  it("propagates an OS retireCompetingRegistration failure without swallowing it", async () => {
    const controller = withCliInvocationRecord(
      baseController({
        retireCompetingRegistration: async () => {
          throw new Error("retire-refused");
        },
      }),
    );
    await expect(controller.retireCompetingRegistration(label)).rejects.toThrow(
      "retire-refused",
    );
  });

  it("classifies retired and a retire-failed that removed something as removed - every other outcome as untouched", async () => {
    // `retired` and a `retire-failed` with a successful half both mean the
    // registration was taken away wholly or in part, so the record must be
    // invalidated exactly as an uninstall does; a `retire-failed` whose
    // halves both did nothing (a failed bootout on an already-absent
    // manifest) and every other outcome touched nothing on the OS side and
    // must leave the record alone. This drives the captured `removed`
    // predicate directly against every `CompetingRegistrationRetirement`
    // kinds, rather than relying on whichever one kind a single call
    // happens to produce - the case ablation D targets specifically
    // (`removed: () => false` would flip only the first two).
    const controller = withCliInvocationRecord(
      baseController({
        retireCompetingRegistration: async () => ({
          kind: "not-applicable",
        }),
      }),
    );
    await controller.retireCompetingRegistration(label);
    const removed = mocks.lastRemovedPredicate;
    if (removed === null) {
      throw new Error("expected the removed predicate to be captured");
    }
    expect(
      removed({
        kind: "retired",
        bootedOut: true,
        manifestRemoved: true,
        agentStartRequested: false,
      }),
    ).toBe(true);
    // Booted out, but the host it ran was still exiting: the registration is
    // gone all the same.
    expect(
      removed({ kind: "removed-host-still-exiting", manifestRemoved: false }),
    ).toBe(true);
    // Half-retired: the bootout failed but the manifest went.
    expect(
      removed({
        kind: "retire-failed",
        bootoutFailed: true,
        manifestRemovalFailed: false,
        bootedOut: false,
        bootoutIndeterminate: false,
        manifestRemoved: true,
        retiredHostStillExiting: false,
      }),
    ).toBe(true);
    // The other half: evicted, but the manifest could not be removed.
    expect(
      removed({
        kind: "retire-failed",
        bootoutFailed: false,
        manifestRemovalFailed: true,
        bootedOut: true,
        bootoutIndeterminate: false,
        manifestRemoved: false,
        retiredHostStillExiting: false,
      }),
    ).toBe(true);
    // Attempted and unconfirmed: a `bootout --wait` timeout kills the waiter
    // after launchd may already have accepted the eviction, so "not
    // confirmed" is not "did not happen" and the record must not outlive it.
    expect(
      removed({
        kind: "retire-failed",
        bootoutFailed: true,
        manifestRemovalFailed: false,
        bootedOut: false,
        bootoutIndeterminate: true,
        manifestRemoved: false,
        retiredHostStillExiting: false,
      }),
    ).toBe(true);
    // Nothing happened: no bootout was attempted (the owner could not be
    // read) and the manifest was already absent, so the registration is
    // exactly as it was, and the record with it.
    expect(
      removed({
        kind: "retire-failed",
        bootoutFailed: true,
        manifestRemovalFailed: false,
        bootedOut: false,
        bootoutIndeterminate: false,
        manifestRemoved: false,
        retiredHostStillExiting: false,
      }),
    ).toBe(false);
    expect(removed({ kind: "not-applicable" })).toBe(false);
    expect(removed({ kind: "nothing-to-retire" })).toBe(false);
    expect(
      removed({ kind: "kept-agent-possibly-wedged", probe: "wedged" }),
    ).toBe(false);
  });
});

describe("invocation-record decorator nesting order", () => {
  it("enters the invocation-record transaction before the stop intent is written on uninstall", async () => {
    const controller = withCliInvocationRecord(
      withStopIntent(
        baseController({
          uninstall: async () => {
            mocks.order.push("os-uninstall");
          },
        }),
      ),
    );
    await controller.uninstall({ label, leaveForegroundRun: null });
    expect(mocks.order).toEqual([
      "txn-open",
      "stop-intent",
      "os-uninstall",
      "txn-commit",
    ]);
  });

  it("never writes the stop intent when the transaction fails before uninstall runs", async () => {
    mocks.throwBeforeUninstall = true;
    const controller = withCliInvocationRecord(
      withStopIntent(
        baseController({
          uninstall: async () => {
            mocks.order.push("os-uninstall");
          },
        }),
      ),
    );
    await expect(
      controller.uninstall({ label, leaveForegroundRun: null }),
    ).rejects.toThrow("txn-acquire-failed");
    expect(mocks.order).toEqual(["txn-open"]);
  });
});

describe("createServiceController wiring", () => {
  it("home-binds Windows-only swap and recovery routes, and reaches both backends for this home", async () => {
    const previousPlatform = mocks.platform;
    const previousAccountHome = mocks.accountHome;
    mocks.platform = "win32";

    try {
      mocks.accountHome = "/made-up/another-home";
      const anotherHomeController = createServiceController();
      if (!("prepareUnattendedHostSwap" in anotherHomeController)) {
        throw new Error("expected the Windows service controller");
      }
      await expect(
        anotherHomeController.prepareUnattendedHostSwap(label),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_RUNS_ANOTHER_HOME,
        message: `service restart: ${SERVICE_RUNS_ANOTHER_HOME}`,
      });
      await expect(
        anotherHomeController.startForWindowsRecovery(label, undefined),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_RUNS_ANOTHER_HOME,
        message: `service start: ${SERVICE_RUNS_ANOTHER_HOME}`,
      });
      expect(mocks.windowsCalls).toEqual([]);

      mocks.accountHome = null;
      const thisHomeController = createServiceController();
      if (!("prepareUnattendedHostSwap" in thisHomeController)) {
        throw new Error("expected the Windows service controller");
      }
      await expect(
        thisHomeController.prepareUnattendedHostSwap(label),
      ).resolves.toBeNull();
      await expect(
        thisHomeController.startForWindowsRecovery(label, undefined),
      ).resolves.toBeUndefined();
      expect(mocks.windowsCalls).toEqual([
        "prepareUnattendedHostSwap",
        "startForWindowsRecovery",
      ]);
    } finally {
      mocks.platform = previousPlatform;
      mocks.accountHome = previousAccountHome;
    }
  });

  it("routes install through the invocation-record wrapper without requiring OS mutation", async () => {
    mocks.callRegister = false;
    const controller = createServiceController();
    await controller.install({
      windowsBootRunLevel: null,
      label,
      cli: { command: "/abs/traycer", args: [] },
      enableLinger: false,
    });
    expect(mocks.registrations).toEqual([label.id]);
    expect(mocks.hostHomes.length).toBe(1);
  });

  it("routes uninstall through the invocation-record wrapper without requiring OS mutation", async () => {
    mocks.callUninstall = false;
    const controller = createServiceController();
    await controller.uninstall({ label, leaveForegroundRun: null });
    expect(mocks.uninstalls).toEqual([label.id]);
  });

  it("wraps the same platform controller for both install and uninstall on the current platform", async () => {
    // Wiring bug class: install and uninstall silently resolving to
    // different platform backends (e.g. one branch left unwrapped after a
    // refactor). Both calls must reach the SAME mocked transaction wrapper
    // with the SAME label/environment, on whichever platform this suite
    // actually runs on.
    mocks.callRegister = false;
    mocks.callUninstall = false;
    const controller = createServiceController();
    await controller.install({
      windowsBootRunLevel: null,
      label,
      cli: { command: "/abs/traycer", args: [] },
      enableLinger: false,
    });
    await controller.uninstall({ label, leaveForegroundRun: null });
    expect(mocks.registrations).toEqual([label.id]);
    expect(mocks.uninstalls).toEqual([label.id]);
  });
});
