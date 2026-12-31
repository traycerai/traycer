import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ownProcessStartIdentityAsync } from "../../store/process-identity";
import { hostPidMetadataPath } from "../../store/paths";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type {
  CompetingRegistrationRetirement,
  ServiceController,
  ServiceLabel,
  StopServiceOptions,
} from "../index";
import {
  createBytesOnlyInstallLifecycle,
  createServiceInstallLifecycle,
  type BootstrapServiceOptions,
  type ServiceInstallLifecycleState,
} from "../install-lifecycle";
import { CLI_ERROR_CODES, CliError, cliError } from "../../runner/errors";
import { NO_INSTALL_PHASE_HOOKS, type SwapLockRecovery } from "../../installer";
import { makeBarrierGate } from "../../__tests__/support/barrier-gate";
import { epochMicrosNow } from "../platforms/windows";
import { atServiceSpawnEdge } from "../spawn-edge";
import { reportServiceInstallKeptDisabled } from "../registration-repair";
import { SERVICE_KEPT_DISABLED_WARNING } from "../registration-owner";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

vi.mock("../home-binding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../home-binding")>();
  const os = await import("node:os");
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      accountHome: () => os.homedir(), // home-use homedir fixture service account probe
    },
  };
});

const mocks = vi.hoisted(() => ({
  createServiceControllerMock: vi.fn(),
  serviceLabelForMock: vi.fn(),
  resolveServiceCliInvocationMock: vi.fn(),
  readRegisteredCliInvocationMock: vi.fn(),
  cliLoggerWarnMock: vi.fn(),
  killLingeringSlotProcessesMock: vi.fn(),
  describeSlotLockHoldersMock: vi.fn(),
}));

it("refuses the Windows update lifecycle before stop when the task file is hidden", async () => {
  const {
    createWindowsController,
    setWindowsDefinitionDepsForTests,
    setWindowsTaskHiddenProbeForTests,
  } = await vi.importActual<typeof import("../platforms/windows")>(
    "../platforms/windows",
  );
  const queryTaskXml = vi.fn(async () => ({ kind: "absent" as const }));
  const hiddenTaskFile = vi.fn(async () => true);
  const run = vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 }));
  const onWillStopHost = vi.fn();
  const controller = createWindowsController(run, { now: () => 0 });
  mocks.createServiceControllerMock.mockReturnValue({
    ...controller,
    status: makeController("not-installed").controller.status,
  });
  mocks.serviceLabelForMock.mockReturnValue(label);
  setWindowsTaskHiddenProbeForTests(hiddenTaskFile);
  setWindowsDefinitionDepsForTests({
    queryTaskXml,
    predictCli: async () => {
      throw new Error("unexpected definition prediction");
    },
    resolveCli: async () => {
      throw new Error("unexpected CLI resolution");
    },
  });
  try {
    const { lifecycle, state } = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: null,
      force: false,
      onWillStopHost,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    await expect(lifecycle.beforeSwap()).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_TASK_NOT_OWNED,
      details: { reason: "unconfirmed" },
    });
    expect(queryTaskXml).toHaveBeenCalledTimes(2);
    expect(hiddenTaskFile).toHaveBeenCalledTimes(2);
    expect(onWillStopHost).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(state.stoppedBeforeSwap).toBe(false);
  } finally {
    setWindowsDefinitionDepsForTests(null);
    setWindowsTaskHiddenProbeForTests(null);
  }
});

// The externally-managed branch reports an unforeseen repair failure through
// the real CLI logger, which appends to the invoking user's `~/.traycer` log
// file. Stub it so the suite stays hermetic and that warning is assertable.
vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return {
    ...actual,
    createCliLogger: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: mocks.cliLoggerWarnMock,
      error: vi.fn(),
    }),
  };
});

vi.mock("../index", () => ({
  createServiceController: mocks.createServiceControllerMock,
  serviceLabelFor: mocks.serviceLabelForMock,
}));

vi.mock("../cli-binary", () => ({
  resolveServiceCliInvocation: mocks.resolveServiceCliInvocationMock,
}));

// The update path's no-repoint preservation reads the REAL registered
// LaunchAgent plist under the invoking user's home on darwin - stub it so
// the suite never depends on (or leaks) the developer's actual host
// registration.
vi.mock("../platforms/macos", () => ({
  readRegisteredCliInvocation: mocks.readRegisteredCliInvocationMock,
}));

// The Windows swap-lock recovery functions shell out to schtasks and
// powershell - stub the module so the wiring tests can assert
// the lifecycle hands the label through without touching the OS.
vi.mock("../platforms/windows", async () => {
  // The REAL clock helper, re-exported through the mock: the wiring test
  // below asserts by identity that this exact function reaches the platform
  // seam, and separately that it reads in the unit the kill loop compares
  // against. A reimplementation here would let both pass for a helper that
  // drifted.
  const actual = await vi.importActual<typeof import("../platforms/windows")>(
    "../platforms/windows",
  );
  return {
    killLingeringSlotProcesses: mocks.killLingeringSlotProcessesMock,
    describeSlotLockHolders: mocks.describeSlotLockHoldersMock,
    epochMicrosNow: actual.epochMicrosNow,
  };
});

// Deliberately NOT mocked: `../cli-invocation-shape`. The self-naming
// predicate under test in the preserve-path suite below must run for real -
// mocking it would make those tests assert nothing about the actual
// drop/preserve decision.

const label: ServiceLabel = {
  id: "ai.traycer.host",
  displayName: "Traycer Host",
  environment: "production",
  devSlot: null,
};

type HarnessServiceState =
  | "running"
  | "stopped"
  | "not-installed"
  | "externally-managed";

interface ControllerHarness {
  readonly controller: ServiceController;
  readonly install: Mock<() => Promise<void>>;
  readonly start: Mock<() => Promise<void>>;
  readonly restart: Mock<() => Promise<void>>;
  readonly stop: Mock<
    (label: ServiceLabel, options: StopServiceOptions) => Promise<void>
  >;
  /**
   * Whether the fake stop route reports a live host before acting
   * (`StopServiceOptions.onHostAddressed`). `true` models every fixture's
   * assumed running host; a test that models a stopped or dead one flips it.
   */
  stopAddressesHost: boolean;
  // The kickstart -k half of the post-swap externally-managed relaunch -
  // surfaced separately from `start` so tests can assert which of the two
  // kickstart routes the lifecycle actually took.
  readonly relaunchAfterRestart: Mock<() => Promise<void>>;
  readonly retireCompetingRegistration: Mock<
    () => Promise<CompetingRegistrationRetirement>
  >;
}

function makeController(initialState: HarnessServiceState): ControllerHarness {
  const currentState = initialState;
  // The real controller awaits the spawn edge immediately before the call
  // that launches the supervisor - these fakes model that so the adoption
  // publisher (armed at the edge, not before the call) runs where it should.
  const install = vi.fn(async () => {
    await atServiceSpawnEdge();
  });
  const start = vi.fn(async () => {
    await atServiceSpawnEdge();
  });
  const restart = vi.fn(async () => undefined);
  // A real route reports a live host only when its own pid read finds one:
  // `running` and `externally-managed` fixtures model a host that is up, a
  // `stopped` or unregistered one models none.
  const harnessState = {
    stopAddressesHost:
      initialState === "running" || initialState === "externally-managed",
  };
  const stop = vi.fn(
    async (_label: ServiceLabel, options: StopServiceOptions) => {
      if (harnessState.stopAddressesHost) options.onHostAddressed?.();
    },
  );
  const relaunchAfterRestart = vi.fn(async () => {
    await start();
  });
  const retireCompetingRegistration = vi.fn(
    async (): Promise<CompetingRegistrationRetirement> => ({
      kind: "nothing-to-retire",
    }),
  );
  const controller: ServiceController = {
    status: vi.fn(async () => ({
      state: currentState,
      version: null,
      listenUrl: null,
      pid: null,
    })),
    relaunchRegistration: vi.fn(async () => ({ kind: "registered" as const })),
    install,
    uninstall: vi.fn(async () => undefined),
    stop,
    start,
    restart,
    stopForRestart: vi.fn(async (serviceLabel, options) => {
      await stop(serviceLabel, options);
      return { forcedRecycle: false };
    }),
    relaunchAfterRestart,
    hostStartAdoptionLabel: vi.fn(async (serviceLabel) => serviceLabel.id),
    retireCompetingRegistration,
    takeoverDesktopRegistration: vi.fn(async () => ({
      kind: "not-applicable" as const,
    })),
  };
  return {
    controller,
    install,
    start,
    restart,
    stop,
    relaunchAfterRestart,
    retireCompetingRegistration,
    get stopAddressesHost() {
      return harnessState.stopAddressesHost;
    },
    set stopAddressesHost(value: boolean) {
      harnessState.stopAddressesHost = value;
    },
  };
}

const bootstrap: BootstrapServiceOptions = {
  enableLinger: true,
  allowSelfInvocation: true,
};

async function runLifecycle(
  priorState: HarnessServiceState,
  options: BootstrapServiceOptions | null,
  force: boolean,
): Promise<{
  readonly state: ServiceInstallLifecycleState;
  readonly harness: ControllerHarness;
}> {
  const harness = makeController(priorState);
  mocks.createServiceControllerMock.mockReturnValue(harness.controller);
  const handle = createServiceInstallLifecycle({
    stagedUpdate: false,
    command: "host install",
    environment: "production",
    bootstrap: options,
    force,
    onWillStopHost: null,
    hooks: NO_INSTALL_PHASE_HOOKS,
  });
  await handle.lifecycle.beforeSwap();
  await handle.lifecycle.afterSwap();
  return { state: handle.state, harness };
}

// Async-capable counterpart to the sync `withPlatform` helper further down
// this file (scoped to the "swap-lock recovery wiring" describe block,
// unchanged). The tests below need `process.platform` pinned across
// `await`s spanning `beforeSwap`/`afterSwap` - an `it.runIf`/`it.skipIf`
// gate on `process.platform` would silently never run its darwin branch on
// Linux CI, which is exactly the gap this stub closes.
async function withPlatformAsync<T>(
  platform: string,
  run: () => Promise<T>,
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  if (original === undefined) {
    throw new Error("process.platform descriptor missing");
  }
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  });
  try {
    return await run();
  } finally {
    Object.defineProperty(process, "platform", original);
  }
}

describe("service install lifecycle re-registration", () => {
  it.each([
    { kind: "registered" as const, stops: 1 },
    { kind: "none" as const, stops: 0 },
  ])(
    "strict swap uses relaunch registration when status is not-installed ($kind)",
    async ({ kind, stops }) => {
      const harness = makeController("not-installed");
      vi.mocked(harness.controller.relaunchRegistration).mockResolvedValue({
        kind,
      });
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        shutdown: { shutdownMode: "require-cooperative" },
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await handle.lifecycle.beforeSwap();

      expect(harness.controller.stopForRestart).toHaveBeenCalledTimes(stops);
    },
  );
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.serviceLabelForMock.mockReturnValue(label);
    mocks.resolveServiceCliInvocationMock.mockResolvedValue({
      command: "/usr/local/bin/traycer",
      args: [],
    });
    // Default: no registered manifest to preserve - updates fall through to
    // normal resolution, matching the pre-preservation expectations below.
    mocks.readRegisteredCliInvocationMock.mockResolvedValue(null);
  });

  it.each(["running", "stopped"] as const)(
    "re-registers an existing %s service with install, not start/restart",
    async (priorState) => {
      const { state, harness } = await runLifecycle(
        priorState,
        bootstrap,
        false,
      );

      expect(state.priorState).toBe(priorState);
      expect(state.postSwapAction).toBe("install");
      expect(harness.install).toHaveBeenCalledTimes(1);
      expect(harness.start).not.toHaveBeenCalled();
      expect(harness.restart).not.toHaveBeenCalled();
      expect(mocks.resolveServiceCliInvocationMock).toHaveBeenCalledWith({
        environment: "production",
        override: null,
        allowSelfInvocation: true,
      });
      expect(harness.install).toHaveBeenCalledWith({
        windowsBootRunLevel: null,
        label,
        cli: { command: "/usr/local/bin/traycer", args: [] },
        enableLinger: true,
      });
    },
  );

  it("runs hooks.afterSwap at the TOP of its own afterSwap, before the re-registration install call", async () => {
    const harness = makeController("running");
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const order: string[] = [];
    harness.install.mockImplementation(async () => {
      order.push("install");
    });
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: {
        beforeSwapCommit: async () => {},
        afterSwap: async () => {
          order.push("hooks.afterSwap");
        },
      },
    });

    await handle.lifecycle.beforeSwap();
    await handle.lifecycle.afterSwap();

    expect(order).toEqual(["hooks.afterSwap", "install"]);
    // Falsification: move `await options.hooks.afterSwap()` below the
    // re-registration branch in `install-lifecycle.ts`'s `afterSwap` (or
    // drop the call) and "install" would lead "hooks.afterSwap" in `order`,
    // or the hook would never appear at all.
  });

  it("leaves a not-installed service untouched when bootstrap is null", async () => {
    const { state, harness } = await runLifecycle("not-installed", null, false);

    expect(state.postSwapAction).toBe("none");
    expect(harness.install).not.toHaveBeenCalled();
    expect(mocks.resolveServiceCliInvocationMock).not.toHaveBeenCalled();
  });

  it("installs a not-installed service when bootstrap options are provided", async () => {
    const { state, harness } = await runLifecycle(
      "not-installed",
      bootstrap,
      false,
    );

    expect(state.postSwapAction).toBe("install");
    expect(harness.install).toHaveBeenCalledWith({
      windowsBootRunLevel: null,
      label,
      cli: { command: "/usr/local/bin/traycer", args: [] },
      enableLinger: true,
    });
    expect(mocks.resolveServiceCliInvocationMock).toHaveBeenCalledWith({
      environment: "production",
      override: null,
      allowSelfInvocation: true,
    });
  });

  // R5 §49a: the bootstrap branch (`priorState === "not-installed"`,
  // `options.bootstrap !== null` - `host install` on a machine read as not
  // installed) registers through `registerService` directly, NOT through
  // `withServiceInstallReport` as the existing-registration branch does
  // (compare the "reloads an existing ... registration" tests below), so a
  // controller whose `install` reports kept-disabled has nowhere for that
  // report to land.
  //
  // RED today: `state.postSwapWarning` stays `null`.
  it("49a: a controller that reports kept-disabled on the bootstrap install still sets postSwapWarning to SERVICE_KEPT_DISABLED_WARNING", async () => {
    const harness = makeController("not-installed");
    harness.install.mockImplementation(async () => {
      await atServiceSpawnEdge();
      reportServiceInstallKeptDisabled();
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    await handle.lifecycle.beforeSwap();
    await handle.lifecycle.afterSwap();

    expect(handle.state.postSwapAction).toBe("install");
    expect(handle.state.postSwapWarning).toEqual(SERVICE_KEPT_DISABLED_WARNING);
    expect(handle.state.postSwapError).toBeNull();
  });

  it("rechecks the mutation verifier at raw stop, start, and register actuators", async () => {
    const lost = new Error("update attempt capability was lost");

    // A running host must not be stopped after the lifecycle's verifier flips
    // lost between admission and beforeSwap's raw controller.stop call.
    const running = makeController("running");
    mocks.createServiceControllerMock.mockReturnValue(running.controller);
    const runningHandle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    runningHandle.lifecycle.setMutationVerifier?.(async () => {
      throw lost;
    });
    await expect(runningHandle.lifecycle.beforeSwap()).rejects.toBe(lost);
    expect(running.stop).not.toHaveBeenCalled();

    // A Desktop-managed host gets a post-swap competing-registration repair
    // and kickstart. The second verifier call flips lost, so neither raw
    // retire nor raw start/relaunch may run.
    const externallyManaged = makeController("externally-managed");
    mocks.createServiceControllerMock.mockReturnValue(
      externallyManaged.controller,
    );
    const externalHandle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    let verifierCalls = 0;
    externalHandle.lifecycle.setMutationVerifier?.(async () => {
      verifierCalls += 1;
      if (verifierCalls === 2) throw lost;
    });
    await withPlatformAsync("darwin", async () => {
      await externalHandle.lifecycle.beforeSwap();
      await expect(externalHandle.lifecycle.afterSwap()).rejects.toBe(lost);
    });
    expect(
      externallyManaged.retireCompetingRegistration,
    ).not.toHaveBeenCalled();
    expect(externallyManaged.start).not.toHaveBeenCalled();
    expect(externallyManaged.relaunchAfterRestart).not.toHaveBeenCalled();

    // A clean bootstrap resolves its CLI before the final verifier. Loss at
    // that boundary must leave the raw controller.install actuator untouched.
    const notInstalled = makeController("not-installed");
    mocks.createServiceControllerMock.mockReturnValue(notInstalled.controller);
    const bootstrapHandle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    bootstrapHandle.lifecycle.setMutationVerifier?.(async () => {
      throw lost;
    });
    await bootstrapHandle.lifecycle.beforeSwap();
    await expect(bootstrapHandle.lifecycle.afterSwap()).rejects.toBe(lost);
    expect(notInstalled.install).not.toHaveBeenCalled();
    expect(bootstrapHandle.state.postSwapError).toBeNull();
  });

  it("reloads an existing host-update registration with linger off and self-invocation permitted", async () => {
    const { state, harness } = await runLifecycle("stopped", null, false);

    expect(state.postSwapAction).toBe("install");
    expect(state.postSwapError).toBeNull();
    expect(mocks.resolveServiceCliInvocationMock).toHaveBeenCalledWith({
      environment: "production",
      override: null,
      // Brew/manual installs have no CLI manifest; self-invocation is
      // the supported fallback so reinstall does not leave the host down.
      allowSelfInvocation: true,
    });
    expect(harness.install).toHaveBeenCalledWith({
      windowsBootRunLevel: null,
      label,
      cli: { command: "/usr/local/bin/traycer", args: [] },
      enableLinger: false,
    });
    // Still re-registers (reload definition), never plain start/restart.
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.restart).not.toHaveBeenCalled();
  });

  it("host update re-registers with self-invocation CLI when no manifest is available", async () => {
    // Brew/manual: resolveServiceCliInvocation falls back to the running
    // process (process.execPath + entry argv). Lifecycle must still reload
    // the definition via install — not leave the service stopped-with-success.
    const selfInvocationCli = {
      command: process.execPath,
      args: ["/path/to/traycer-cli/entry.js"],
    };
    mocks.resolveServiceCliInvocationMock.mockResolvedValue(selfInvocationCli);

    const { state, harness } = await runLifecycle("running", null, false);

    expect(state.priorState).toBe("running");
    expect(state.postSwapAction).toBe("install");
    expect(state.postSwapError).toBeNull();
    expect(mocks.resolveServiceCliInvocationMock).toHaveBeenCalledWith({
      environment: "production",
      override: null,
      allowSelfInvocation: true,
    });
    expect(harness.install).toHaveBeenCalledTimes(1);
    expect(harness.install).toHaveBeenCalledWith({
      windowsBootRunLevel: null,
      label,
      cli: selfInvocationCli,
      enableLinger: false,
    });
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.restart).not.toHaveBeenCalled();
  });

  it.each(["darwin", "linux", "win32"] as const)(
    "leaves an externally-managed (SMAppService-owned) REGISTRATION untouched, cycling the host only on macOS (%s)",
    async (platform) => {
      // Desktop owns this label. Any manifest rewrite / bootstrap from the
      // CLI would either corrupt the BTM registration or run into
      // installService's SMAppService refusal - that half is unchanged. What
      // changed: on macOS the host PROCESS is now stopped through its own
      // lifecycle RPCs before the swap (an honest install, instead of
      // printing "stopping service" and swapping under the live host) and
      // kickstarted back on the new bytes after - via `relaunchAfterRestart`
      // (kickstart -k semantics), since the pre-swap stop RESOLVED and proved
      // the host child gone.
      const { state, harness } = await withPlatformAsync(platform, () =>
        runLifecycle("externally-managed", bootstrap, false),
      );

      expect(state.priorState).toBe("externally-managed");
      expect(state.postSwapError).toBeNull();
      expect(harness.install).not.toHaveBeenCalled();
      expect(harness.restart).not.toHaveBeenCalled();
      expect(mocks.resolveServiceCliInvocationMock).not.toHaveBeenCalled();
      if (platform === "darwin") {
        expect(harness.stop).toHaveBeenCalledTimes(1);
        // Not asserting `harness.start` counts here - `relaunchAfterRestart`'s
        // mock internally calls `start()` too, so a count on `start` conflates
        // the two routes. `relaunchAfterRestart` is the one that matters.
        expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
        expect(harness.relaunchAfterRestart).toHaveBeenCalledWith(label, {
          forcedRecycle: true,
        });
        expect(state.postSwapAction).toBe("start");
      } else {
        expect(state.postSwapAction).toBe("none");
        expect(harness.start).not.toHaveBeenCalled();
        if (platform !== "win32") {
          // win32 always stops in beforeSwap (stray-process cleanup before
          // the dir swap); Linux has no Desktop-managed arm at all.
          expect(harness.stop).not.toHaveBeenCalled();
        }
      }
    },
  );

  it("a refused publication at the post-swap relaunch (resolved stop): postSwapError carries the wrapped stopped-for-install wording", async () => {
    const harness = makeController("externally-managed");
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error("install lifecycle exposes no adoption publisher seam");
    }
    const publishError = new Error("proof write failed");
    setPublisher(async () => {
      throw publishError;
    });

    await withPlatformAsync("darwin", async () => {
      await handle.lifecycle.beforeSwap();
      expect(handle.state.stoppedBeforeSwap).toBe(true);
      await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
    });

    // `postSwapAction` is only ever set to "start" once the post-swap
    // relaunch RESOLVES; a refused publication throws before that
    // assignment runs, so it stays at its "none" default.
    expect(handle.state.postSwapAction).toBe("none");
    expect(handle.state.postSwapError).not.toBeNull();
    expect(handle.state.postSwapError).toContain("proof write failed");
    expect(handle.state.postSwapError).toContain(
      "stopped for the install and is still stopped",
    );
    expect(handle.state.postSwapError).toContain(
      "Run 'traycer host service start'",
    );
  });

  it("force-stops the Desktop-managed host when force is set", async () => {
    // `--force` threads into the pre-swap `controller.stop` on the
    // externally-managed path exactly like every other stop route: the
    // caller's stated consent to kill in-flight work, not an implicit
    // side effect of installing.
    const { harness } = await withPlatformAsync("darwin", () =>
      runLifecycle("externally-managed", bootstrap, true),
    );

    expect(harness.stop).toHaveBeenCalledWith(
      label,
      expect.objectContaining({ force: true }),
    );
  });

  it("force-stops a running CLI-owned host when force is set", async () => {
    // Not darwin-gated in source: the running/win32 branch of beforeSwap
    // forwards `options.force` on every platform.
    const { harness } = await runLifecycle("running", bootstrap, true);

    expect(harness.stop).toHaveBeenCalledWith(
      label,
      expect.objectContaining({ force: true }),
    );
  });

  it("aborts the swap when the Desktop-managed host denies the shutdown claim (busy)", async () => {
    // Never swap the install dir out from under live work: a busy denial
    // from the cooperative stop is a user-visible refusal, not a
    // degradation to swap-anyway.
    const harness = makeController("externally-managed");
    harness.stop.mockRejectedValue(
      new CliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message:
          "host stop: the running host has work in progress and denied the shutdown claim; retry once the work completes, or re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).",
        details: null,
        exitCode: 1,
      }),
    );
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      await expect(handle.lifecycle.beforeSwap()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_BUSY,
      });
    });
    expect(handle.state.stoppedBeforeSwap).toBe(false);
  });

  it.each([
    [CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED],
    [CLI_ERROR_CODES.HOST_UPDATE_UNCHECKED],
  ])("keeps a typed staged-update refusal terminal (%s)", async (code) => {
    const harness = makeController("externally-managed");
    harness.stop.mockRejectedValue(
      new CliError({
        code,
        message: "update verification refused",
        details: null,
        exitCode: 1,
      }),
    );
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      stagedUpdate: true,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      await expect(handle.lifecycle.beforeSwap()).rejects.toMatchObject({
        code,
      });
    });
    expect(harness.stop).toHaveBeenCalledWith(
      label,
      expect.objectContaining({ stagedUpdate: true }),
    );
    expect(harness.install).not.toHaveBeenCalled();
    expect(handle.state.stoppedBeforeSwap).toBe(false);
  });

  it("strict Desktop-managed update carries the non-recycling stop into post-swap start without retiring a registration", async () => {
    const harness = makeController("externally-managed");
    const strictStop = {
      forcedRecycle: false,
      shutdownMode: "require-cooperative" as const,
      cooperativeExit: true as const,
    };
    const stopForRestart = vi
      .spyOn(harness.controller, "stopForRestart")
      .mockImplementation(async (_serviceLabel, options) => {
        options.onHostAddressed?.();
        return strictStop;
      });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      shutdown: { shutdownMode: "require-cooperative" },
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      expect(handle.lifecycle.swapLockRecovery).toBeNull();
      await handle.lifecycle.beforeSwap();
      await handle.lifecycle.afterSwap();
    });

    expect(stopForRestart).toHaveBeenCalledWith(
      label,
      expect.objectContaining({
        force: false,
        shutdownMode: "require-cooperative",
      }),
    );
    expect(harness.relaunchAfterRestart).toHaveBeenCalledWith(
      label,
      strictStop,
    );
    expect(harness.retireCompetingRegistration).not.toHaveBeenCalled();
    expect(harness.install).not.toHaveBeenCalled();
  });

  it("records a late strict E_HOST_BUSY as post-swap deferral without registration repair", async () => {
    const harness = makeController("running");
    const strictStop = {
      forcedRecycle: false,
      shutdownMode: "require-cooperative" as const,
      cooperativeExit: true as const,
    };
    vi.spyOn(harness.controller, "stopForRestart").mockImplementation(
      async (_serviceLabel, options) => {
        options.onHostAddressed?.();
        return strictStop;
      },
    );
    const lateBusy = cliError({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: "the host remains busy after the swap",
      details: null,
      exitCode: 1,
    });
    vi.spyOn(harness.controller, "relaunchAfterRestart").mockRejectedValue(
      lateBusy,
    );
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: null,
      force: false,
      shutdown: { shutdownMode: "require-cooperative" },
      reportPostSwapDeferralInResult: true,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      await handle.lifecycle.beforeSwap();
      await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
    });

    expect(handle.state.postSwapError).toBe(lateBusy.message);
    expect(handle.state.postSwapDeferred).toBe(true);
    expect(handle.state.postSwapAction).toBe("none");
    expect(harness.controller.relaunchAfterRestart).toHaveBeenCalledWith(
      label,
      strictStop,
    );
    expect(harness.retireCompetingRegistration).not.toHaveBeenCalled();
    expect(harness.install).not.toHaveBeenCalled();
  });

  it("strict Windows update carries the non-recycling stop through aborted-swap recovery without preparing a swap sweep", async () => {
    const harness = makeController("running");
    const prepareUnattendedHostSwap = vi.fn(async () => null);
    const controller = Object.assign(harness.controller, {
      prepareUnattendedHostSwap,
    });
    const strictStop = {
      forcedRecycle: false,
      shutdownMode: "require-cooperative" as const,
    };
    const stopForRestart = vi
      .spyOn(controller, "stopForRestart")
      .mockImplementation(async (_serviceLabel, options) => {
        options.onHostAddressed?.();
        return strictStop;
      });
    mocks.createServiceControllerMock.mockReturnValue(controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      shutdown: { shutdownMode: "require-cooperative" },
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("win32", async () => {
      expect(handle.lifecycle.swapLockRecovery).toBeNull();
      await handle.lifecycle.beforeSwap();
      await handle.lifecycle.restartAfterAbortedSwap();
    });

    expect(stopForRestart).toHaveBeenCalledWith(
      label,
      expect.objectContaining({
        force: false,
        shutdownMode: "require-cooperative",
      }),
    );
    expect(harness.relaunchAfterRestart).toHaveBeenCalledWith(
      label,
      strictStop,
    );
    expect(prepareUnattendedHostSwap).not.toHaveBeenCalled();
    expect(harness.install).not.toHaveBeenCalled();
  });

  it("kickstarts the agent post-swap with a plain start (not relaunchAfterRestart) when the cooperative stop is unreachable", async () => {
    // A host too broken to answer its own RPC must not make the install
    // refuse - that is the lockout shape this epic exists to end. The
    // swap proceeds exactly as it did before the cooperative era and the
    // degradation is logged. The machine is no longer left alone
    // post-swap, though: a plain kickstart starts a genuinely stopped job
    // and is a silent no-op at the launchd layer on one that is still
    // live (never `relaunchAfterRestart`'s forced recycle - the stop
    // never proved the host child dead, so recycling could kill live
    // work).
    const harness = makeController("externally-managed");
    harness.stop.mockRejectedValue(
      new CliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "host stop: RPC endpoint unreachable (dial timeout)",
        details: null,
        exitCode: 1,
      }),
    );
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      await expect(handle.lifecycle.beforeSwap()).resolves.toBeUndefined();
      expect(handle.state.stoppedBeforeSwap).toBe(false);
      expect(mocks.cliLoggerWarnMock).toHaveBeenCalled();

      await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
    });
    expect(handle.state.postSwapAction).toBe("start");
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
  });

  it("a refused publication at the post-swap plain start (degraded stop): postSwapError equals the raw refusal message, unwrapped", async () => {
    const harness = makeController("externally-managed");
    harness.stop.mockRejectedValue(
      new CliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "host stop: RPC endpoint unreachable (dial timeout)",
        details: null,
        exitCode: 1,
      }),
    );
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error("install lifecycle exposes no adoption publisher seam");
    }
    const publishError = new Error("proof write failed");
    setPublisher(async () => {
      throw publishError;
    });

    await withPlatformAsync("darwin", async () => {
      await expect(handle.lifecycle.beforeSwap()).resolves.toBeUndefined();
      expect(handle.state.stoppedBeforeSwap).toBe(false);

      await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
    });

    // Same as the resolved-stop variant above: the assignment to "start"
    // never runs when the relaunch throws.
    expect(handle.state.postSwapAction).toBe("none");
    expect(handle.state.postSwapError).toBe(publishError.message);
  });

  it("starts the agent post-swap even when the host was already stopped (stop --force then install must not leave the machine hostless)", async () => {
    // Field scenario: a prior `host stop --force` purges pid.json, so the
    // pre-swap stop here throws no-endpoint rather than resolving - the
    // same degraded path as an unreachable RPC, just a different cause.
    // The OLD (gated) post-swap logic skipped the kickstart whenever
    // `stoppedBeforeSwap` was false, which left a completed install, a
    // printed "starting service", and no host running until someone ran
    // `host restart` by hand. The unconditional post-swap kickstart
    // exists to close exactly this gap.
    const harness = makeController("externally-managed");
    harness.stop.mockRejectedValue(
      new CliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message:
          "host stop: no host endpoint is published for 'ai.traycer.host' (pid metadata is missing or unreadable); the host may already be stopped",
        details: null,
        exitCode: 1,
      }),
    );
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      await expect(handle.lifecycle.beforeSwap()).resolves.toBeUndefined();
      expect(handle.state.stoppedBeforeSwap).toBe(false);

      await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
    });
    expect(handle.state.postSwapAction).toBe("start");
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
  });

  it("records postSwapError without throwing when the post-swap kickstart itself fails", async () => {
    // The completed install must not be undone by a failing kickstart -
    // the failure is recorded for the command to surface (and Doctor to
    // flag), never thrown.
    const harness = makeController("externally-managed");
    harness.relaunchAfterRestart.mockRejectedValue(
      new Error("launchctl kickstart -k failed: no such process"),
    );
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      await handle.lifecycle.beforeSwap();

      await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
    });
    expect(handle.state.postSwapAction).toBe("none");
    expect(handle.state.postSwapError).not.toBeNull();
  });

  // The repair half: leaving Desktop's registration alone must NOT mean
  // leaving a competing CLI-label registration alone. This is the one
  // routine flow that reaches a machine poisoned during the v1.1.7 window,
  // and a refusal alone can never clean up what already exists.
  it("retires a competing CLI registration on the externally-managed path", async () => {
    const { harness } = await runLifecycle(
      "externally-managed",
      bootstrap,
      false,
    );

    expect(harness.retireCompetingRegistration).toHaveBeenCalledWith(label);
  });

  // Starting the agent beside a host that is still shutting down would only
  // have that host decline and stay down.
  const STILL_EXITING_RETIREMENTS: ReadonlyArray<
    readonly [string, CompetingRegistrationRetirement]
  > = [
    [
      "removed-host-still-exiting",
      { kind: "removed-host-still-exiting", manifestRemoved: true },
    ],
    [
      "a failed manifest removal beside it",
      {
        kind: "retire-failed",
        bootoutFailed: false,
        manifestRemovalFailed: true,
        bootedOut: true,
        bootoutIndeterminate: false,
        manifestRemoved: false,
        retiredHostStillExiting: true,
      },
    ],
  ];

  it.each(STILL_EXITING_RETIREMENTS)(
    "does not start the host when the retired CLI host is still shutting down, and says so (%s)",
    async (_name, retirement) => {
      const harness = makeController("externally-managed");
      harness.retireCompetingRegistration.mockResolvedValue(retirement);
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await withPlatformAsync("darwin", async () => {
        await handle.lifecycle.beforeSwap();
        await handle.lifecycle.afterSwap();
      });

      expect(handle.state.postSwapError).toBe(
        "the previous CLI-registered host may still be running, so the host was not started",
      );
      expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
      expect(harness.start).not.toHaveBeenCalled();
    },
  );

  it("starts the host as before when the retirement failed without a host still exiting", async () => {
    const harness = makeController("externally-managed");
    harness.retireCompetingRegistration.mockResolvedValue({
      kind: "retire-failed",
      bootoutFailed: false,
      manifestRemovalFailed: true,
      bootedOut: true,
      bootoutIndeterminate: false,
      manifestRemoved: false,
      retiredHostStillExiting: false,
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      await handle.lifecycle.beforeSwap();
      await handle.lifecycle.afterSwap();
    });

    expect(handle.state.postSwapError).toBeNull();
    expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
  });

  it("starts the host as before when the competing registration was retired", async () => {
    const harness = makeController("externally-managed");
    harness.retireCompetingRegistration.mockResolvedValue({
      kind: "retired",
      bootedOut: true,
      manifestRemoved: true,
      agentStartRequested: true,
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("darwin", async () => {
      await handle.lifecycle.beforeSwap();
      await handle.lifecycle.afterSwap();
    });

    expect(handle.state.postSwapError).toBeNull();
    expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
  });

  // The repair is contractually non-throwing, but the lifecycle must not rely
  // on that politely holding: an install whose bytes are already swapped in
  // must never be failed by its own opportunistic cleanup.
  it.each(["darwin", "linux", "win32"] as const)(
    "does not fail the install when the competing-registration repair throws (%s)",
    async (platform) => {
      const harness = makeController("externally-managed");
      harness.retireCompetingRegistration.mockRejectedValue(
        new Error("launchctl exploded"),
      );
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await withPlatformAsync(platform, async () => {
        await handle.lifecycle.beforeSwap();

        await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
      });
      // The repair throw never aborts the lifecycle; on macOS the
      // cooperative stop still gets its kickstart-back (via
      // `relaunchAfterRestart`, since the stop resolved), elsewhere the
      // service is left alone.
      expect(handle.state.postSwapAction).toBe(
        platform === "darwin" ? "start" : "none",
      );
      if (platform === "darwin") {
        expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
      }
      // Caught, but never silent. Every failure the repair anticipates is
      // logged at its own seam, so the only way into that catch is an
      // unforeseen throw - exactly the case that escaped the logging.
      expect(mocks.cliLoggerWarnMock).toHaveBeenCalled();
    },
  );

  // Every other prior state either registers the CLI label itself or
  // deliberately leaves the service alone; there is no Desktop-owned agent
  // to defer to, so a competing registration cannot exist to repair.
  it.each(["running", "stopped", "not-installed"] as const)(
    "does not attempt a competing-registration repair from prior state %s",
    async (priorState) => {
      const { harness } = await runLifecycle(priorState, bootstrap, false);

      expect(harness.retireCompetingRegistration).not.toHaveBeenCalled();
    },
  );

  it("host update preserves the registered plist's CLI invocation instead of repointing to freshly resolved binaries", async () => {
    // Brew/manual cohort: a stale staged ~/.traycer/cli binary would win
    // normal resolution, silently repointing the plist away from the brew
    // binary the registration actually invokes.
    const registered = { command: "/opt/homebrew/bin/traycer", args: [] };
    mocks.readRegisteredCliInvocationMock.mockResolvedValue(registered);
    mocks.resolveServiceCliInvocationMock.mockResolvedValue({
      command: "/Users/example/.traycer/cli/bin/traycer",
      args: [],
    });

    const { state, harness } = await withPlatformAsync("darwin", () =>
      runLifecycle("running", null, false),
    );

    expect(state.postSwapAction).toBe("install");
    expect(state.postSwapError).toBeNull();
    expect(harness.install).toHaveBeenCalledWith({
      windowsBootRunLevel: null,
      label,
      cli: registered,
      enableLinger: false,
    });
    // Preservation bypasses resolution entirely - nothing to repoint to.
    expect(mocks.resolveServiceCliInvocationMock).not.toHaveBeenCalled();
  });

  // Preserve-path coverage for the self-naming drop (isSelfNamingCliInvocation
  // is NOT mocked in this suite - see the module comment near the top of this
  // file). Platform is stubbed rather than `it.runIf`-gated so this actually
  // runs on Linux CI, not just real darwin hosts.
  it("drops a registered self-naming invocation instead of preserving it, re-resolving via resolveServiceCliInvocation", async () => {
    // The pre-fix packaged fallback registered `<SEA> traycer host start` -
    // a shape that can never launch (`error: unknown command 'traycer'`).
    // `isSelfNamingCliInvocation` recognizes this, so host update must fall
    // through to normal resolution rather than preserving a broken unit.
    const brokenSelfNaming = {
      command: "/usr/local/bin/traycer",
      args: ["traycer"],
    };
    mocks.readRegisteredCliInvocationMock.mockResolvedValue(brokenSelfNaming);
    const resolvedCli = {
      command: "/Users/example/.traycer/cli/bin/traycer",
      args: [] as string[],
    };
    mocks.resolveServiceCliInvocationMock.mockResolvedValue(resolvedCli);

    const { state, harness } = await withPlatformAsync("darwin", () =>
      runLifecycle("running", null, false),
    );

    expect(state.postSwapAction).toBe("install");
    expect(state.postSwapError).toBeNull();
    expect(mocks.resolveServiceCliInvocationMock).toHaveBeenCalledWith({
      environment: "production",
      override: null,
      allowSelfInvocation: true,
    });
    expect(harness.install).toHaveBeenCalledWith({
      windowsBootRunLevel: null,
      label,
      cli: resolvedCli,
      enableLinger: false,
    });
  });

  it("still preserves a legitimate registered invocation (no leading args) verbatim without consulting the resolver", async () => {
    const legitimate = { command: "/opt/homebrew/bin/traycer", args: [] };
    mocks.readRegisteredCliInvocationMock.mockResolvedValue(legitimate);

    const { state, harness } = await withPlatformAsync("darwin", () =>
      runLifecycle("running", null, false),
    );

    expect(state.postSwapAction).toBe("install");
    expect(state.postSwapError).toBeNull();
    expect(mocks.resolveServiceCliInvocationMock).not.toHaveBeenCalled();
    expect(harness.install).toHaveBeenCalledWith({
      windowsBootRunLevel: null,
      label,
      cli: legitimate,
      enableLinger: false,
    });
  });

  it.each(["linux", "win32"] as const)(
    "reloads an existing registration after its stop (%s)",
    async (platform) => {
      // Explicit bootstrap (host install / orchestrator) with a staged CLI
      // path: existing registration must rewrite+reload via install, never
      // plain start/restart of a cached definition.
      const manifestCli = {
        command: "/Users/example/.traycer/cli/bin/traycer",
        args: [] as string[],
      };
      mocks.resolveServiceCliInvocationMock.mockResolvedValue(manifestCli);

      const { state, harness } = await withPlatformAsync(platform, () =>
        runLifecycle("running", bootstrap, false),
      );

      expect(state.postSwapAction).toBe("install");
      expect(state.postSwapError).toBeNull();
      expect(mocks.resolveServiceCliInvocationMock).toHaveBeenCalledWith({
        environment: "production",
        override: null,
        allowSelfInvocation: true,
      });
      expect(harness.install).toHaveBeenCalledWith({
        windowsBootRunLevel: null,
        label,
        cli: manifestCli,
        enableLinger: true,
        ...(platform === "win32" ? { windowsStartAfterStop: true } : {}),
      });
      expect(harness.start).not.toHaveBeenCalled();
      expect(harness.restart).not.toHaveBeenCalled();
    },
  );
});

describe("runWithPublishedHostStartAdoption (via registerService's install)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.serviceLabelForMock.mockReturnValue(label);
    mocks.resolveServiceCliInvocationMock.mockResolvedValue({
      command: "/usr/local/bin/traycer",
      args: [],
    });
    mocks.readRegisteredCliInvocationMock.mockResolvedValue(null);
  });

  it("publishes the grant at the controller's spawn edge, after the call's pre-edge work", async () => {
    // Publish-before-the-call (the old arrangement) and publish-at-the-edge
    // (the new one) both yield the same `publish -> install` tail if the
    // fake only records entry and exit. The "controller-entered" marker,
    // pushed as soon as `install` is entered and BEFORE it reaches its own
    // spawn edge, is what separates them: it can only land ahead of
    // "publish" when the edge, not the call itself, triggers publication.
    const events: string[] = [];
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    const harness = makeController("running");
    harness.install.mockImplementation(async () => {
      events.push("controller-entered");
      await atServiceSpawnEdge();
      events.push("install");
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error("install lifecycle exposes no adoption publisher seam");
    }
    setPublisher(async () => {
      events.push("publish");
      return lease;
    });
    await handle.lifecycle.beforeSwap();
    await handle.lifecycle.afterSwap();

    expect(handle.state.postSwapAction).toBe("install");
    expect(handle.state.postSwapError).toBeNull();
    expect(events).toEqual(["controller-entered", "publish", "install"]);
  });

  it("waits for the adoption lease before surfacing a committed-registration error", async () => {
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    const committedError = new CliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: "registered, but the record could not be committed",
      details: {
        label: "ai.traycer.host",
        phase: "commit",
        registrationCommitted: true,
      },
      exitCode: 1,
    });
    const harness = makeController("running");
    harness.install.mockImplementation(async () => {
      await atServiceSpawnEdge();
      throw committedError;
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error("install lifecycle exposes no adoption publisher seam");
    }
    setPublisher(async () => lease);
    await handle.lifecycle.beforeSwap();
    await handle.lifecycle.afterSwap();

    expect(handle.state.postSwapAction).toBe("install");
    expect(handle.state.postSwapError).toContain("could not be committed");
    expect(lease.waitForSpawn).toHaveBeenCalledTimes(1);
    expect(lease.cancel).toHaveBeenCalledTimes(1);
    expect(lease.waitForSpawn.mock.invocationCallOrder[0]).toBeLessThan(
      lease.cancel.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it("does not wait for the adoption lease on an ordinary OS-actuator error", async () => {
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    const osError = new Error("os-failed");
    const harness = makeController("running");
    harness.install.mockImplementation(async () => {
      await atServiceSpawnEdge();
      throw osError;
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error("install lifecycle exposes no adoption publisher seam");
    }
    setPublisher(async () => lease);
    await handle.lifecycle.beforeSwap();
    await handle.lifecycle.afterSwap();

    expect(handle.state.postSwapError).toContain("os-failed");
    expect(lease.waitForSpawn).not.toHaveBeenCalled();
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  // A rejecting `cancel()` must never replace the actuator error being
  // reported: `finally { await lease?.cancel().catch(() => undefined); }`
  // exists so a cleanup failure can never swap itself in for the real
  // failure. `postSwapError` only ever carries an Error's `.message` (this
  // branch never rethrows the raw object for a non-authority error), so
  // `toBe` here pins the surfaced string to exactly `startError.message` -
  // never the cancel error's message - which is the only identity check
  // reachable through the public `createServiceInstallLifecycle` seam.
  it("surfaces the start error, not a rejecting lease cancel, when both fail", async () => {
    const startError = new Error("os-failed");
    const cancelError = new Error("cancel blew up");
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => {
        throw cancelError;
      }),
    };
    const harness = makeController("running");
    harness.install.mockImplementation(async () => {
      await atServiceSpawnEdge();
      throw startError;
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error("install lifecycle exposes no adoption publisher seam");
    }
    setPublisher(async () => lease);
    await handle.lifecycle.beforeSwap();

    await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
    expect(handle.state.postSwapError).toBe(startError.message);
    expect(lease.waitForSpawn).not.toHaveBeenCalled();
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  // Companion to the failing-start case above: a successful install with a
  // rejecting `cancel()` must not turn a completed install into a reported
  // failure either.
  it("does not fail the install when a successful lease's cancel rejects", async () => {
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => {
        throw new Error("cancel blew up");
      }),
    };
    const harness = makeController("running");
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error("install lifecycle exposes no adoption publisher seam");
    }
    setPublisher(async () => lease);
    await handle.lifecycle.beforeSwap();

    await expect(handle.lifecycle.afterSwap()).resolves.toBeUndefined();
    expect(handle.state.postSwapAction).toBe("install");
    expect(handle.state.postSwapError).toBeNull();
    expect(lease.waitForSpawn).toHaveBeenCalledTimes(1);
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  it("still surfaces the original committed-registration error when the honoured wait itself rejects", async () => {
    const lease = {
      waitForSpawn: vi.fn(async () => {
        throw new Error("spawn wait transport failed");
      }),
      cancel: vi.fn(async () => undefined),
    };
    const committedError = new CliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: "registered, but the lifecycle generation could not be written",
      details: {
        label: "ai.traycer.host",
        phase: "lifecycle",
        registrationCommitted: true,
      },
      exitCode: 1,
    });
    const harness = makeController("running");
    harness.install.mockImplementation(async () => {
      await atServiceSpawnEdge();
      throw committedError;
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error("install lifecycle exposes no adoption publisher seam");
    }
    setPublisher(async () => lease);
    await handle.lifecycle.beforeSwap();
    await handle.lifecycle.afterSwap();

    expect(handle.state.postSwapError).toContain(
      "lifecycle generation could not be written",
    );
    expect(lease.waitForSpawn).toHaveBeenCalledTimes(1);
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });
});

describe("swap-lock recovery wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.serviceLabelForMock.mockReturnValue(label);
    mocks.killLingeringSlotProcessesMock.mockResolvedValue(undefined);
    mocks.describeSlotLockHoldersMock.mockResolvedValue([]);
  });

  function withPlatform(platform: string, run: () => void): void {
    const original = Object.getOwnPropertyDescriptor(process, "platform");
    if (original === undefined) {
      throw new Error("process.platform descriptor missing");
    }
    Object.defineProperty(process, "platform", {
      value: platform,
      configurable: true,
    });
    try {
      run();
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  }

  it("wires Windows recovery to the platform kill and detail scan on both lifecycle factories", async () => {
    let recoveries: (SwapLockRecovery | null)[] = [];
    withPlatform("win32", () => {
      const harness = makeController("stopped");
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const serviceHandle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });
      const bytesOnly = createBytesOnlyInstallLifecycle(
        harness.controller,
        label,
        false,
        NO_INSTALL_PHASE_HOOKS,
      );
      recoveries = [
        serviceHandle.lifecycle.swapLockRecovery,
        bytesOnly.swapLockRecovery,
      ];
    });

    for (const recovery of recoveries) {
      // A null here is exactly the quiet regression this test exists to
      // catch: the installer would silently run without re-kill or
      // holder diagnostics on the only platform that needs them.
      expect(recovery).not.toBeNull();
      if (recovery === null) throw new Error("unreachable");
      await recovery.killLingeringProcesses();
      const holders = [
        { pid: 7, name: "orphan.exe", executablePath: "C:\\orphan.exe" },
      ];
      mocks.describeSlotLockHoldersMock.mockResolvedValueOnce(holders);
      await expect(recovery.describeLockHolders()).resolves.toEqual(holders);
    }
    expect(mocks.killLingeringSlotProcessesMock).toHaveBeenCalledTimes(2);
    // The clock is a required dependency, not an ambient one: the kill loop
    // bounds its cross-round victim memory with it, and a caller that forgot to
    // pass one would fail at the call rather than quietly reading a global.
    // Asserted by IDENTITY (the real `epochMicrosNow`, re-exported through the
    // mock above) and by UNIT: the loop compares this clock against creation
    // times the scan projects in epoch microseconds, so a clock in
    // milliseconds would put every victim's window a thousand times too early.
    expect(mocks.killLingeringSlotProcessesMock).toHaveBeenCalledWith(
      label,
      null,
      { now: epochMicrosNow },
    );
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      expect(epochMicrosNow()).toBe(1_700_000_000_000_000);
    } finally {
      nowSpy.mockRestore();
    }
    expect(mocks.describeSlotLockHoldersMock).toHaveBeenCalledWith(label, null);
  });

  it("carries no swap-lock recovery off Windows", () => {
    withPlatform("darwin", () => {
      const harness = makeController("stopped");
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const serviceHandle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });
      const bytesOnly = createBytesOnlyInstallLifecycle(
        harness.controller,
        label,
        false,
        NO_INSTALL_PHASE_HOOKS,
      );
      expect(serviceHandle.lifecycle.swapLockRecovery).toBeNull();
      expect(bytesOnly.swapLockRecovery).toBeNull();
    });
  });
});

// The disruption boundary `host update` restores a taken-over progress
// marker against: reported from the actuator, after the status probe and
// the authority check, never before either.
describe("service install lifecycle onWillStopHost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.serviceLabelForMock.mockReturnValue(label);
    mocks.resolveServiceCliInvocationMock.mockResolvedValue({
      command: "/usr/local/bin/traycer",
      args: [],
    });
    mocks.readRegisteredCliInvocationMock.mockResolvedValue(null);
  });

  it("fires once, after the authority check and immediately before the stop of a running host", async () => {
    // Falsification: call it before `withServiceMutationAuthority` and the
    // refused-authority pin below reddens; call it after `controller.stop`
    // and the order here flips.
    const harness = makeController("running");
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const order: string[] = [];
    harness.stop.mockImplementation(async () => {
      order.push("stop");
    });
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: null,
      force: false,
      onWillStopHost: () => {
        order.push("boundary");
      },
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await handle.lifecycle.beforeSwap();

    expect(order).toEqual(["boundary", "stop"]);
    expect(handle.state.stoppedBeforeSwap).toBe(true);
  });

  it("does not fire when the mutation authority is refused - nothing was touched", async () => {
    const harness = makeController("running");
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const onWillStopHost = vi.fn();
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: null,
      force: false,
      onWillStopHost,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    const lost = new Error("update attempt capability was lost");
    handle.lifecycle.setMutationVerifier?.(async () => {
      throw lost;
    });

    await expect(handle.lifecycle.beforeSwap()).rejects.toBe(lost);

    expect(onWillStopHost).not.toHaveBeenCalled();
    expect(harness.stop).not.toHaveBeenCalled();
  });

  it("does not fire when the status probe itself throws - nothing was touched", async () => {
    const harness = makeController("running");
    const probeFailure = new Error("launchctl print failed");
    vi.mocked(harness.controller.status).mockRejectedValue(probeFailure);
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const onWillStopHost = vi.fn();
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: null,
      force: false,
      onWillStopHost,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await expect(handle.lifecycle.beforeSwap()).rejects.toBe(probeFailure);

    expect(onWillStopHost).not.toHaveBeenCalled();
    expect(harness.stop).not.toHaveBeenCalled();
  });

  it("does not fire for a service the lifecycle decides not to stop (stopped, on POSIX) - the swap reports that boundary", async () => {
    const harness = makeController("stopped");
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const onWillStopHost = vi.fn();
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: null,
      force: false,
      onWillStopHost,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });

    await withPlatformAsync("linux", () => handle.lifecycle.beforeSwap());

    expect(onWillStopHost).not.toHaveBeenCalled();
    expect(harness.stop).not.toHaveBeenCalled();
    expect(handle.state.stoppedBeforeSwap).toBe(false);
  });
});

// Codex P2: `restartAfterAbortedSwap` used to gate on "did we call stop?"
// when the question is "was there a host to put back?". Those differ on
// Windows, where both lifecycles stop UNCONDITIONALLY - a force-kill of
// stray processes whose open handles inside `install/` would fail the
// rename, not a host shutdown. A service the probe found `stopped` still
// set the flag, and a refused post-stop floor check then started a host the
// user had deliberately stopped, directly against the bytes-only no-start
// contract. Fixed via `hostWasRunningBefore(priorState)`, true only for
// `running`/`externally-managed`. These tests call `restartAfterAbortedSwap`
// directly after `beforeSwap` - exactly what `assertFloorAfterStopOrRestore`
// does on a refusal, without needing to drive a real floor refusal through
// the full install path.
describe("restartAfterAbortedSwap (hostWasRunningBefore gating)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.serviceLabelForMock.mockReturnValue(label);
  });

  describe("service lifecycle", () => {
    it("restarts a host that was RUNNING before the stop via relaunchAfterRestart, not a plain start", async () => {
      // NOT `controller.start` - macOS's `stopService` waits on the HOST
      // pid from `pid.json`, while the launchd job is the SUPERVISOR, which
      // outlives its child by the whole post-mortem. There is a window
      // where the host is gone, the stop has returned, and launchd still
      // considers the job running - and a plain kickstart against a
      // running job is a silent no-op (`relaunchServiceAfterRestart`,
      // `platforms/macos.ts`). The recovery would report success and leave
      // the machine hostless on the old install.
      const harness = makeController("running");
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await withPlatformAsync("linux", () => handle.lifecycle.beforeSwap());
      expect(handle.state.stoppedBeforeSwap).toBe(true);

      await handle.lifecycle.restartAfterAbortedSwap();

      expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
      expect(harness.relaunchAfterRestart).toHaveBeenCalledWith(label, {
        forcedRecycle: true,
      });
    });

    it("relaunchAfterRestart refused at its spawn edge: reported as SERVICE_CONTROL_FAILED naming the install-stopped-it wording, not the raw refusal", async () => {
      const harness = makeController("running");
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });
      const setPublisher = handle.lifecycle.setHostStartAdoptionPublisher;
      if (setPublisher === undefined) {
        throw new Error("install lifecycle exposes no adoption publisher seam");
      }
      const publishError = new Error("proof write failed");
      setPublisher(async () => {
        throw publishError;
      });

      await withPlatformAsync("linux", () => handle.lifecycle.beforeSwap());
      expect(handle.state.stoppedBeforeSwap).toBe(true);

      const rejection: unknown = await handle.lifecycle
        .restartAfterAbortedSwap()
        .catch((cause: unknown) => cause);

      expect(rejection).not.toBe(publishError);
      expect(rejection).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      });
      const message = rejection instanceof Error ? rejection.message : "";
      expect(message).toContain(`relaunch of '${label.id}'`);
      expect(message).toContain("proof write failed");
      expect(message).toContain("stopped for the install and is still stopped");
      expect(message).toContain("Run 'traycer host service start'");
    });

    it("relaunchAfterRestart throwing an ALREADY-reported CliError (a controller's own reporting edge) passes through unchanged", async () => {
      const harness = makeController("running");
      const alreadyReported = new CliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "start of the-task after its stop: already reported",
        details: null,
        exitCode: 1,
      });
      harness.relaunchAfterRestart.mockRejectedValue(alreadyReported);
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await withPlatformAsync("linux", () => handle.lifecycle.beforeSwap());
      expect(handle.state.stoppedBeforeSwap).toBe(true);

      await expect(handle.lifecycle.restartAfterAbortedSwap()).rejects.toBe(
        alreadyReported,
      );
    });

    it("on Windows, never restarts a service the probe found STOPPED, even though the handle-kill stop still ran", async () => {
      const harness = makeController("stopped");
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await withPlatformAsync("win32", () => handle.lifecycle.beforeSwap());
      // The Windows handle-kill runs regardless of prior state - this is the
      // fact `stoppedBeforeSwap` alone used to be (wrongly) read as "there
      // is a host to put back".
      expect(handle.state.stoppedBeforeSwap).toBe(true);
      expect(harness.stop).toHaveBeenCalledTimes(1);

      await withPlatformAsync("win32", () =>
        handle.lifecycle.restartAfterAbortedSwap(),
      );

      // Both routes, so a future regression cannot slip through on
      // whichever one this suite left unwatched.
      expect(harness.start).not.toHaveBeenCalled();
      expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
    });

    it("a degraded Desktop-managed stop still counts as DISPATCHED - relaunchAfterRestart runs on a post-stop refusal even though controller.stop rejected", async () => {
      // `state.stoppedBeforeSwap` is assigned only after `controller.stop`
      // RESOLVES. A Desktop-managed stop that degrades - the claim commits
      // on the host but its acknowledgement is lost, so this route reports
      // `unreachable`/`hung` and the `externally-managed` + darwin branch
      // swallows it - used to leave that flag false, no-opping the restore
      // and finishing the shutdown the host had already committed to: a
      // machine left hostless with the old install never touched. Gating on
      // DISPATCH (`onWillStopHost` firing) instead of success is the fix.
      const harness = makeController("externally-managed");
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      // The route found the live host (and reports it) before the claim
      // degraded - the shape of a commit whose acknowledgement was lost.
      harness.stop.mockImplementation(async (_label, options) => {
        options.onHostAddressed?.();
        throw Object.assign(new Error("simulated degraded stop"), {
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        });
      });
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await withPlatformAsync("darwin", () => handle.lifecycle.beforeSwap());
      // The degrade is swallowed - `beforeSwap` itself does not throw - and
      // `stoppedBeforeSwap` stays false because the stop never resolved.
      expect(handle.state.stoppedBeforeSwap).toBe(false);

      await handle.lifecycle.restartAfterAbortedSwap();

      expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
      expect(harness.relaunchAfterRestart).toHaveBeenCalledWith(label, {
        forcedRecycle: true,
      });
    });

    it("the same degraded-stop configuration does NOT restore a service that was never running - keeps the hostWasRunningBefore gate honest", async () => {
      // Same rejecting `controller.stop`, but a `stopped` prior state never
      // reaches either stop branch at all on darwin/POSIX, so nothing is
      // dispatched. This is the counterpart that proves DISPATCH alone
      // is not sufficient either - `restartAfterAbortedSwap` still needs
      // `hostWasRunningBefore(priorState)` to be true.
      const harness = makeController("stopped");
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      harness.stop.mockRejectedValue(
        Object.assign(new Error("simulated degraded stop"), {
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        }),
      );
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host install",
        environment: "production",
        bootstrap: null,
        force: false,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await withPlatformAsync("darwin", () => handle.lifecycle.beforeSwap());
      expect(harness.stop).not.toHaveBeenCalled();

      await handle.lifecycle.restartAfterAbortedSwap();

      expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
      expect(harness.start).not.toHaveBeenCalled();
    });
  });

  it.each([false, true])(
    "refuses to bootstrap over a live unstamped released host (explicit strict=%s)",
    async (strict) => {
      const pidPath = hostPidMetadataPath("production");
      await mkdir(dirname(pidPath), { recursive: true });
      await writeFile(
        pidPath,
        JSON.stringify({
          pid: process.pid,
          hostId: "released-host",
          version: "1.5.4",
          websocketUrl: "ws://127.0.0.1:55555/rpc",
          startedAt: "2026-01-01T00:00:00.000Z",
        }),
      );
      try {
        const harness = makeController("not-installed");
        const relaunchRegistration = vi.fn(async () => ({
          kind: "none" as const,
        }));
        mocks.createServiceControllerMock.mockReturnValue({
          ...harness.controller,
          relaunchRegistration,
        });
        const { lifecycle } = createServiceInstallLifecycle({
          stagedUpdate: false,
          environment: "production",
          command: "host install",
          bootstrap: { enableLinger: false, allowSelfInvocation: false },
          force: false,
          ...(strict
            ? { shutdown: { shutdownMode: "require-cooperative" as const } }
            : {}),
          onWillStopHost: null,
          hooks: NO_INSTALL_PHASE_HOOKS,
        });

        await expect(lifecycle.beforeSwap()).rejects.toMatchObject({
          code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
          message: expect.stringContaining(
            "stop it from its terminal or service manager",
          ),
        });
        expect(harness.stop).not.toHaveBeenCalled();
        expect(harness.install).not.toHaveBeenCalled();
      } finally {
        await rm(pidPath);
      }
    },
  );

  describe("bytes-only lifecycle", () => {
    it.each([false, true])(
      "uses the cooperative Windows stop for 1.5.4 unless it was explicitly forced (force=%s)",
      async (force) => {
        const startIdentity = await ownProcessStartIdentityAsync();
        if (startIdentity === null)
          throw new Error("missing fixture process start identity");
        const pidPath = hostPidMetadataPath("production");
        await mkdir(dirname(pidPath), { recursive: true });
        await writeFile(
          pidPath,
          JSON.stringify({
            pid: process.pid,
            processStartIdentity: startIdentity,
            hostId: "released-host",
            version: "1.5.4",
            websocketUrl: "ws://127.0.0.1:55555/rpc",
            startedAt: "2026-01-01T00:00:00.000Z",
          }),
        );
        try {
          const harness = makeController("running");
          await withPlatformAsync("win32", async () => {
            const lifecycle = createBytesOnlyInstallLifecycle(
              harness.controller,
              label,
              force,
              NO_INSTALL_PHASE_HOOKS,
            );
            await lifecycle.beforeSwap();
            expect(harness.stop).toHaveBeenCalledWith(
              label,
              force
                ? { force: false, stagedUpdate: false }
                : {
                    force: false,
                    stagedUpdate: false,
                    shutdownMode: "require-cooperative",
                    expectedShutdownHost: { pid: process.pid, startIdentity },
                  },
            );
            if (force) {
              expect(lifecycle.swapLockRecovery).not.toBeNull();
            } else {
              expect(lifecycle.swapLockRecovery).toBeNull();
            }
          });
        } finally {
          await rm(pidPath);
        }
      },
    );

    it("on Windows, restarts a host that was RUNNING before the handle-kill stop via a plain start - deliberately NOT relaunchAfterRestart", async () => {
      // This lifecycle only ever restores on Windows, where there is no
      // launchd supervisor and therefore no kickstart-against-a-running-job
      // hazard - `controller.start` is correct here, unlike the service
      // lifecycle above.
      const harness = makeController("running");
      const lifecycle = createBytesOnlyInstallLifecycle(
        harness.controller,
        label,
        false,
        NO_INSTALL_PHASE_HOOKS,
      );

      await withPlatformAsync("win32", () => lifecycle.beforeSwap());
      expect(harness.stop).toHaveBeenCalledTimes(1);

      await withPlatformAsync("win32", () =>
        lifecycle.restartAfterAbortedSwap(),
      );

      expect(harness.start).toHaveBeenCalledTimes(1);
      expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
    });

    it("on Windows, leaves a STOPPED service stopped, but the handle-kill stop still ran - the regression this pins", async () => {
      // If a future "fix" skips the stop entirely when the service is not
      // running, the rename loses its handle-kill and Windows installs
      // start failing with EBUSY. Asserting `stop` WAS called is what makes
      // that regression visible instead of passing quietly alongside the
      // "never restarts" half.
      const harness = makeController("stopped");
      const lifecycle = createBytesOnlyInstallLifecycle(
        harness.controller,
        label,
        false,
        NO_INSTALL_PHASE_HOOKS,
      );

      await withPlatformAsync("win32", () => lifecycle.beforeSwap());
      expect(harness.stop).toHaveBeenCalledTimes(1);

      await withPlatformAsync("win32", () =>
        lifecycle.restartAfterAbortedSwap(),
      );

      expect(harness.start).not.toHaveBeenCalled();
      expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
    });

    it("on POSIX, stops nothing before the swap, so restartAfterAbortedSwap is already a no-op", async () => {
      const harness = makeController("running");
      const lifecycle = createBytesOnlyInstallLifecycle(
        harness.controller,
        label,
        false,
        NO_INSTALL_PHASE_HOOKS,
      );

      await withPlatformAsync("linux", () => lifecycle.beforeSwap());
      expect(harness.stop).not.toHaveBeenCalled();

      await withPlatformAsync("linux", () =>
        lifecycle.restartAfterAbortedSwap(),
      );

      expect(harness.start).not.toHaveBeenCalled();
    });
  });
});

describe("InstallPhaseHooks forwarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("createServiceInstallLifecycle forwards beforeSwapCommit to the caller's hook and waits for it", async () => {
    // Cold review A (R2): this suite drove `beforeSwap` and `afterSwap` but
    // never `beforeSwapCommit`, so the real forwarding could be replaced by
    // an async no-op with nothing failing here. The barrier's PLACEMENT
    // (after a resolved stop, before the swap) belongs to
    // `commitInstallFromSource` and is pinned in
    // `installer/__tests__/apply-real-lifecycle.test.ts`; what this pins is
    // that the constructor hands the member through at all, and returns the
    // caller's promise rather than a resolved one.
    const harness = makeController("running");
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    let released = false;
    const gate = makeBarrierGate();
    const calls: string[] = [];
    const handle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap,
      force: false,
      onWillStopHost: null,
      hooks: {
        beforeSwapCommit: async () => {
          calls.push("beforeSwapCommit");
          await gate.promise;
          released = true;
        },
        afterSwap: async () => {
          calls.push("afterSwap");
        },
      },
    });

    const pending = handle.lifecycle.beforeSwapCommit();
    gate.release();
    await pending;

    expect(calls).toEqual(["beforeSwapCommit"]);
    // The awaited half: a forwarding that dropped the caller's promise
    // would resolve `pending` before the hook body finished.
    expect(released).toBe(true);
    // Falsification: replace the forwarding with `async () => {}` and
    // `calls` stays empty; return without awaiting the caller's promise and
    // `released` is false.
  });

  it("createBytesOnlyInstallLifecycle forwards both barriers verbatim and starts nothing itself", async () => {
    const harness = makeController("running");
    const calls: string[] = [];
    const lifecycle = createBytesOnlyInstallLifecycle(
      harness.controller,
      label,
      false,
      {
        beforeSwapCommit: async () => {
          calls.push("beforeSwapCommit");
        },
        afterSwap: async () => {
          calls.push("afterSwap");
        },
      },
    );

    await lifecycle.beforeSwapCommit();
    await lifecycle.afterSwap();

    expect(calls).toEqual(["beforeSwapCommit", "afterSwap"]);
    // This lifecycle never starts/registers anything on its own - its
    // `afterSwap` IS the caller's hook, verbatim, with nothing else behind
    // it (unlike the service lifecycle's `afterSwap`, which runs the hook
    // and THEN its own retire/kickstart/register work).
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.restart).not.toHaveBeenCalled();
    expect(harness.install).not.toHaveBeenCalled();
    // Falsification: have `createBytesOnlyInstallLifecycle` wrap the hooks
    // in its own logic (e.g. swallow their errors, or re-derive `afterSwap`
    // from `hooks.beforeSwapCommit`) and `calls` would stop matching the
    // exact identity/order pinned above.
  });
});

// `externally-managed` says only that Desktop owns the loaded label -
// `statusService` reports it with no pid - so it is as true of a Desktop host
// the person deliberately stopped as of one that is serving. The restore after
// a refused swap must not START the stopped one, and must not leave down one
// this operation took down: only the stop route's own pid read can say which,
// and it reports through `StopServiceOptions.onHostAddressed`.
describe("restartAfterAbortedSwap (Desktop-managed: the stop route reports what it addressed)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.serviceLabelForMock.mockReturnValue(label);
  });

  function desktopLifecycle(harness: ControllerHarness) {
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    return createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "production",
      bootstrap: null,
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
  }

  it.each([false, true])(
    "keeps a successor when aborting a forced managed update (lost stop acknowledgement: %s)",
    async (lostAck) => {
      const harness = makeController("externally-managed");
      if (lostAck) {
        harness.stop.mockImplementation(async (_label, options) => {
          options.onHostAddressed?.();
          throw new Error("stop acknowledgement lost");
        });
      }
      mocks.createServiceControllerMock.mockReturnValue(harness.controller);
      const handle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command: "host update",
        environment: "production",
        bootstrap: null,
        force: true,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await withPlatformAsync("darwin", () => handle.lifecycle.beforeSwap());
      expect(harness.controller.stopForRestart).toHaveBeenCalledWith(
        label,
        expect.objectContaining({ force: true, restartForUpdate: true }),
      );
      expect(handle.state.stoppedBeforeSwap).toBe(!lostAck);
      await handle.lifecycle.restartAfterAbortedSwap();
      expect(harness.relaunchAfterRestart).toHaveBeenCalledWith(label, {
        forcedRecycle: false,
      });
    },
  );

  it("does NOT restore when the route addressed no host and the stop degraded on no-metadata - a Desktop host the person had stopped", async () => {
    const harness = makeController("externally-managed");
    harness.stopAddressesHost = false;
    harness.stop.mockImplementation(async () => {
      throw new CliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "host stop: no host endpoint is published",
        details: {},
        exitCode: 1,
      });
    });
    const handle = desktopLifecycle(harness);

    await withPlatformAsync("darwin", () => handle.lifecycle.beforeSwap());
    expect(harness.stop).toHaveBeenCalledTimes(1);

    await handle.lifecycle.restartAfterAbortedSwap();

    expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("does NOT restore when the stop RESOLVED without addressing a host - a stale record naming a dead process (`no-host`)", async () => {
    const harness = makeController("externally-managed");
    harness.stopAddressesHost = false;
    const handle = desktopLifecycle(harness);

    await withPlatformAsync("darwin", () => handle.lifecycle.beforeSwap());
    expect(handle.state.stoppedBeforeSwap).toBe(true);

    await handle.lifecycle.restartAfterAbortedSwap();

    expect(harness.relaunchAfterRestart).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("restores a running Desktop-managed host the route addressed and stopped", async () => {
    const harness = makeController("externally-managed");
    const handle = desktopLifecycle(harness);

    await withPlatformAsync("darwin", () => handle.lifecycle.beforeSwap());
    expect(harness.stop).toHaveBeenCalledWith(
      label,
      expect.objectContaining({ onHostAddressed: expect.any(Function) }),
    );

    await handle.lifecycle.restartAfterAbortedSwap();

    expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
  });

  it("restores when the route addressed a live host and the stop then DEGRADED - the claim may have committed with its acknowledgement lost", async () => {
    const harness = makeController("externally-managed");
    harness.stop.mockImplementation(async (_label, options) => {
      options.onHostAddressed?.();
      throw new CliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "host stop: the running host's RPC endpoint is unreachable",
        details: {},
        exitCode: 1,
      });
    });
    const handle = desktopLifecycle(harness);

    await withPlatformAsync("darwin", () => handle.lifecycle.beforeSwap());
    expect(handle.state.stoppedBeforeSwap).toBe(false);

    await handle.lifecycle.restartAfterAbortedSwap();

    expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
  });

  it("a CLI-owned RUNNING service is restored on the status probe's word, and the route's report is passed along too", async () => {
    const harness = makeController("running");
    harness.stopAddressesHost = false;
    const handle = desktopLifecycle(harness);

    await withPlatformAsync("linux", () => handle.lifecycle.beforeSwap());
    await handle.lifecycle.restartAfterAbortedSwap();

    expect(harness.relaunchAfterRestart).toHaveBeenCalledTimes(1);
  });
});

// `createBytesOnlyInstallLifecycle`'s `restartAfterAbortedSwap` calls a
// bare `controller.start(label)`, unlike `createServiceInstallLifecycle`'s
// equivalent restore (`:366-380`), which wraps its start in
// `runWithPublishedHostStartAdoption` so the controller's spawn-edge lease
// can publish a host-start adoption proof. The bytes-only lifecycle has no
// `setHostStartAdoptionPublisher` at all, so a Windows install that stops a
// running host, aborts before the swap, and restarts it leaves no adoption
// proof behind.
describe("createBytesOnlyInstallLifecycle publishes host-start adoption on restartAfterAbortedSwap", () => {
  it("Windows, a running host: setHostStartAdoptionPublisher is wired, and restartAfterAbortedSwap publishes before/at the restart's spawn edge", async () => {
    const harness = makeController("running");
    // The same edge probe the post-swap rows above use: "controller-entered"
    // lands BEFORE the fake reaches its spawn edge, so it can precede
    // "publish" only when the edge - not the call - publishes the proof.
    const events: string[] = [];
    harness.start.mockImplementation(async () => {
      events.push("controller-entered");
      await atServiceSpawnEdge();
      events.push("start");
    });
    mocks.createServiceControllerMock.mockReturnValue(harness.controller);
    const bytesOnly = createBytesOnlyInstallLifecycle(
      harness.controller,
      label,
      false,
      NO_INSTALL_PHASE_HOOKS,
    );

    await withPlatformAsync("win32", () => bytesOnly.beforeSwap());
    expect(harness.stop).toHaveBeenCalledTimes(1);

    expect(bytesOnly.setHostStartAdoptionPublisher).not.toBeUndefined();
    const setPublisher = bytesOnly.setHostStartAdoptionPublisher;
    if (setPublisher === undefined) {
      throw new Error(
        "createBytesOnlyInstallLifecycle exposes no adoption publisher seam",
      );
    }
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    const publishSpy = vi.fn(async (serviceLabel: string) => {
      expect(serviceLabel).toBe(label.id);
      events.push("publish");
      return lease;
    });
    setPublisher(publishSpy);

    await withPlatformAsync("win32", () => bytesOnly.restartAfterAbortedSwap());

    expect(publishSpy).toHaveBeenCalledTimes(1);
    expect(publishSpy).toHaveBeenCalledWith(label.id);
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["controller-entered", "publish", "start"]);
    expect(lease.waitForSpawn).toHaveBeenCalledTimes(1);
  });
});
