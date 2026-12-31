import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "../../app/logger";
import {
  AUTOMATIC_INTENTS_HELD_MESSAGE,
  AUTOMATIC_INTENTS_QUIESCED_MESSAGE,
  HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
  SERVICE_TASK_NOT_OWNED_MESSAGE,
} from "../../host/host-controller-types";
import type { IpcHostController } from "../../ipc/runner-ipc-bridge";
import type {
  ActivateInstalledOk,
  ApplyStagedOk,
  ApplyStagedTrigger,
  ConvergeReadyOk,
  ConvergeReadyVersionPolicy,
  HostControllerStatus,
  LocalHostMutationIntent,
  MutationOutcome,
} from "../../host/host-controller-types";
import type { HostRegistryUpdateState } from "../../../ipc-contracts/host-management-types";
import type { DesktopStartupTestHooks } from "../desktop-startup";
import type { SignedInGate } from "../host-launch-converge";

const electronMock = vi.hoisted(() => ({
  app: {
    getPath: vi.fn(() => "/tmp"),
    getName: vi.fn(() => "Traycer"),
    getVersion: vi.fn(() => "0.0.0"),
    on: vi.fn(),
  },
  nativeImage: {},
}));
vi.mock("electron", () => electronMock);
vi.mock("@sentry/electron/main", () => ({}));

vi.mock("../../app/logger", () => ({
  initLogger: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const isHostRemovedByUserMock = vi.fn<() => Promise<boolean>>(
  async () => false,
);
vi.mock("../../host/host-removal-state", async (original) => ({
  ...(await original<typeof import("../../host/host-removal-state")>()),
  isHostRemovedByUser: () => isHostRemovedByUserMock(),
}));

const refreshRegistryUpdateStateMock =
  vi.fn<
    (
      hostController: IpcHostController,
      opts: { readonly force: boolean; readonly maxAgeMs: number | null },
    ) => Promise<HostRegistryUpdateState>
  >();
vi.mock("../../ipc/host-management-ipc", () => ({
  refreshRegistryUpdateState: (
    hostController: IpcHostController,
    opts: { readonly force: boolean; readonly maxAgeMs: number | null },
  ) => refreshRegistryUpdateStateMock(hostController, opts),
}));

// Imported after the mocks above so the module under test picks them up.
const {
  runLaunchHostConvergeReconcile,
  armLocalHostBootOnSignIn,
  refreshHostRegistryIfNotRemoved,
  applyHostUpdateMenuState,
  LOCAL_HOST_BOOT_RETRY_LADDER_MS,
} = await import("../host-launch-converge");
const { __setDesktopStartupTestHooks, runDesktopStartup } =
  await import("../desktop-startup");

/**
 * A {@link SignedInGate} whose answer can flip, so a test can drive the
 * sign-in TRANSITION rather than only the already-signed-in case - the
 * transition is the arm that reproduces the pre-retirement timing, where the
 * host was installed once the gate mounted after sign-in.
 */
function fakeSignedInGate(initial: boolean): SignedInGate & {
  signIn(): void;
  signOut(): void;
  listenerCount(): number;
} {
  let signedIn = initial;
  const listeners = new Set<(next: boolean) => void>();
  return {
    isSignedIn: () => signedIn,
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signIn: () => {
      signedIn = true;
      for (const listener of Array.from(listeners)) listener(true);
    },
    // Notifies exactly like `signIn`, because the production gate does: the
    // arm's handler is what ignores the falling edge, and a fake that stayed
    // silent would hide whether that is safe.
    signOut: () => {
      signedIn = false;
      for (const listener of Array.from(listeners)) listener(false);
    },
    listenerCount: () => listeners.size,
  };
}

function fakeMenu() {
  return {
    setHostUpdateAvailableVersion: vi.fn<(version: string | null) => void>(),
  };
}

function fakeStatus(
  updateReady: boolean,
  activation: HostControllerStatus["activation"],
  removedByUser: boolean,
): HostControllerStatus {
  return {
    localAttempt: null,
    download: null,
    mutation: null,
    installedVersion: "1.4.0",
    latestVersion: "1.4.1",
    stagedVersion: updateReady ? "1.4.1" : null,
    installedRuntimeVersion: null,
    runningRuntimeVersion: null,
    updateReady,
    activation,
    reachable: true,
    removedByUser,
    lastEnsureFailure: null,
    updateDeferral: null,
    checkedAt: new Date().toISOString(),
  };
}

function fakeRegistryState(): HostRegistryUpdateState {
  return {
    checkedAt: new Date().toISOString(),
    latestVersion: "1.4.1",
    installedVersion: "1.4.1",
    updateAvailable: false,
    reachable: true,
    errorMessage: null,
  };
}

// Implements every `IpcHostController` method a caller could reach, throwing
// on anything not `not used by these tests` for the given scenario - the same
// fake pattern used in `registry-update-cache.test.ts`.
function fakeHostController(
  status: HostControllerStatus,
  applyStagedOutcome: MutationOutcome<ApplyStagedOk>,
  activateInstalledOutcome: MutationOutcome<ActivateInstalledOk>,
): IpcHostController & {
  readonly applyStagedCalls: readonly [ApplyStagedTrigger, boolean][];
  readonly activateInstalledCalls: readonly [boolean, boolean][];
  readonly convergeReadyCalls: readonly boolean[];
  /**
   * The full 3-arg call, `force` alongside the intent/version-policy every
   * launch-converge call site is required to pass. Kept alongside the
   * force-only `convergeReadyCalls` above (which every existing assertion in
   * this file already reads) rather than replacing it, since every call site
   * here passes the SAME `{kind:"background"}, "keep-installed"` pair -
   * `convergeReadyPolicyCalls` exists to pin that uniformity once, not to
   * duplicate every force-only assertion.
   */
  readonly convergeReadyPolicyCalls: readonly [
    boolean,
    LocalHostMutationIntent,
    ConvergeReadyVersionPolicy,
  ][];
  readonly stageLatestCalls: number;
  /**
   * How many times status was sampled. Lets a test wait for an actor that
   * DECLINES to act - "no converge" is not observable until you know the
   * decision was actually reached, rather than still pending.
   */
  readonly getStatusCalls: number;
  /**
   * Method names in invocation order. Counts alone cannot express "recovery
   * ran BEFORE the release download", which is the whole point of the
   * unavailable-first ordering.
   */
  readonly callOrder: readonly string[];
} {
  const applyStagedCalls: [ApplyStagedTrigger, boolean][] = [];
  const activateInstalledCalls: [boolean, boolean][] = [];
  const convergeReadyCalls: boolean[] = [];
  const convergeReadyPolicyCalls: [
    boolean,
    LocalHostMutationIntent,
    ConvergeReadyVersionPolicy,
  ][] = [];
  const callOrder: string[] = [];
  let stageLatestCalls = 0;
  let getStatusCalls = 0;
  return {
    lifecycleAdmissionBlock: null,
    get callOrder() {
      return callOrder;
    },
    get applyStagedCalls() {
      return applyStagedCalls;
    },
    get activateInstalledCalls() {
      return activateInstalledCalls;
    },
    get convergeReadyCalls() {
      return convergeReadyCalls;
    },
    get convergeReadyPolicyCalls() {
      return convergeReadyPolicyCalls;
    },
    get stageLatestCalls() {
      return stageLatestCalls;
    },
    get getStatusCalls() {
      return getStatusCalls;
    },
    async getStatus(): Promise<HostControllerStatus> {
      getStatusCalls += 1;
      return status;
    },
    async readTimedStatus() {
      return { status: await this.getStatus(), expiresAtMs: null };
    },
    statusInputFiles: () => [],
    onStatusInputsChanged: () => () => undefined,
    async applyStaged(
      trigger: ApplyStagedTrigger,
      force: boolean,
    ): Promise<MutationOutcome<ApplyStagedOk>> {
      applyStagedCalls.push([trigger, force]);
      return applyStagedOutcome;
    },
    async activateInstalled(
      force: boolean,
      promoteReadyStage: boolean,
    ): Promise<MutationOutcome<ActivateInstalledOk>> {
      activateInstalledCalls.push([force, promoteReadyStage]);
      return activateInstalledOutcome;
    },
    async convergeReady(
      force: boolean,
      intent: LocalHostMutationIntent,
      versionPolicy: ConvergeReadyVersionPolicy,
    ): Promise<MutationOutcome<ConvergeReadyOk>> {
      convergeReadyCalls.push(force);
      convergeReadyPolicyCalls.push([force, intent, versionPolicy]);
      callOrder.push("convergeReady");
      return { kind: "ok", value: { running: true, version: "1.4.0" } };
    },
    async stageLatest(): Promise<void> {
      stageLatestCalls += 1;
      callOrder.push("stageLatest");
    },
    installVersion: () => {
      throw new Error(
        "fakeHostController.installVersion: not used by these tests",
      );
    },
    registerService: () => {
      throw new Error(
        "fakeHostController.registerService: not used by these tests",
      );
    },
    deregisterService: () => {
      throw new Error(
        "fakeHostController.deregisterService: not used by these tests",
      );
    },
    refreshServiceDefinition: () => {
      throw new Error(
        "fakeHostController.refreshServiceDefinition: not used by these tests",
      );
    },
    respawn: () => {
      throw new Error("fakeHostController.respawn: not used by these tests");
    },
    recoverIfDown: () => {
      throw new Error(
        "fakeHostController.recoverIfDown: not used by these tests",
      );
    },
    freePortAndRestart: () => {
      throw new Error(
        "fakeHostController.freePortAndRestart: not used by these tests",
      );
    },
    uninstallHost: () => {
      throw new Error(
        "fakeHostController.uninstallHost: not used by these tests",
      );
    },
    removeTraycer: () => {
      throw new Error(
        "fakeHostController.removeTraycer: not used by these tests",
      );
    },
    isPendingRevisionRefreshQuarantined: () => {
      throw new Error(
        "fakeHostController.isPendingRevisionRefreshQuarantined: not used by these tests",
      );
    },
    onMutationProgress: () => {
      throw new Error(
        "fakeHostController.onMutationProgress: not used by these tests",
      );
    },
  };
}

describe("runLaunchHostConvergeReconcile (fixup B1 + B2)", () => {
  afterEach(() => {
    vi.clearAllMocks();
    // `clearAllMocks` only wipes call history, not implementations set via
    // `mockResolvedValue` - a test that opts into the removed-by-user branch
    // would otherwise leave that override in place for every test after it,
    // in this describe and the next.
    isHostRemovedByUserMock.mockResolvedValue(false);
  });

  it("B2: applies the stage instead of activating when a ready update is staged", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    refreshRegistryUpdateStateMock.mockResolvedValue(fakeRegistryState());

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
    expect(controller.activateInstalledCalls).toEqual([]);
    // `applied: true` (bytes actually moved) never falls through to the
    // activation/recovery arms - unlike the parked (`applied: false`) cases
    // below, which re-sample status and run them.
    expect(controller.convergeReadyCalls).toEqual([]);
  });

  it("does not start a second activation cycle when the launch apply already armed the idle handoff", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      {
        kind: "busy",
        continuation: "activate",
        message:
          "The update was installed, but the host has work in progress; it will restart when that work finishes.",
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
    expect(controller.activateInstalledCalls).toEqual([]);
    expect(controller.convergeReadyCalls).toEqual([]);
  });

  // Final hold model (Codex P2 series, afc39760d and follow-ups): the version
  // hold is no longer a desktop-side gate at all - any snapshot this process
  // holds can be raced by a terminal downgrade, so `host apply --respect-hold`
  // under the CLI's own mutation lock is the ONLY authority, and the launch
  // reconcile ALWAYS calls `applyStaged("launch", false)` when `updateReady`.
  // `ApplyStagedOk.applied` reports what the CLI actually decided: `false`
  // when it parked a held (and still-viable) install, `true` when bytes
  // moved. A parked apply started nothing, so the arms below must re-sample
  // status and run against what the host actually looks like now.
  it("re-samples status and activates when the launch apply is parked, leaving activation debt", async () => {
    const status = fakeStatus(true, "unavailable", false);
    const armStatus = fakeStatus(true, "pendingActivation", false);
    const controller = fakeHostController(
      status,
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.0",
          runningActivated: true,
          applied: false,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    vi.spyOn(controller, "getStatus")
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce(status)
      .mockResolvedValue(armStatus);

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
    expect(controller.activateInstalledCalls).toEqual([[false, false]]);
    expect(controller.convergeReadyCalls).toEqual([]);
  });

  // A held host that is DOWN does NOT take the `ok/applied:false` branch:
  // `noOpApplyOutcome` (real controller) only returns `ok/applied:false` when
  // the reachability probe finds a live endpoint - an unreachable no-op is
  // `installed-not-converged` instead (a `failed`-shaped outcome), which
  // `recoverAfterFailedApply` - not the parked-`ok` arm above - routes to
  // `convergeReady`. That path is already covered by the
  // "recovers an absent service after %s" table below (its
  // "bytes that committed without converging" row is exactly this CLI no-op
  // shape, against `fakeStatus(true, "unavailable", false)`); nothing new to
  // add here.

  it("returns without running the activation/recovery arms when the re-sampled status is removed-by-user after a parked apply", async () => {
    const status = fakeStatus(true, "unavailable", false);
    const armStatus = fakeStatus(true, "unavailable", true);
    const controller = fakeHostController(
      status,
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.0",
          runningActivated: true,
          applied: false,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    vi.spyOn(controller, "getStatus")
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce(status)
      .mockResolvedValue(armStatus);

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
    expect(controller.activateInstalledCalls).toEqual([]);
    expect(controller.convergeReadyCalls).toEqual([]);
  });

  it("F7: stages a release before deciding launch convergence, then applies that same launch", async () => {
    const initial = fakeStatus(false, "activated", false);
    const staged = fakeStatus(true, "activated", false);
    const controller = fakeHostController(
      initial,
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    vi.spyOn(controller, "getStatus")
      .mockResolvedValueOnce(initial)
      .mockResolvedValue(staged);
    refreshRegistryUpdateStateMock.mockResolvedValue(fakeRegistryState());

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.stageLatestCalls).toBe(1);
    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
    expect(controller.activateInstalledCalls).toEqual([]);
  });

  it("B2: activates pre-existing installed activation debt instead of applying when nothing is staged/ready", async () => {
    const controller = fakeHostController(
      fakeStatus(false, "pendingActivation", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    // Finding (final): every launch activation suppresses stage promotion
    // unconditionally - `promoteReadyStage` is always `false` here, not just
    // for a held host, so a launch never indirectly reverts a held install
    // via the "ready update supersedes activation debt" optimization.
    expect(controller.activateInstalledCalls).toEqual([[false, false]]);
    expect(controller.applyStagedCalls).toEqual([]);
    // The activate branch never moves `installedVersion` - no re-probe needed.
    expect(refreshRegistryUpdateStateMock).not.toHaveBeenCalled();
  });

  it("P1: leaves an already activated healthy host running on launch", async () => {
    const controller = fakeHostController(
      fakeStatus(false, "activated", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([]);
    expect(controller.activateInstalledCalls).toEqual([]);
    expect(controller.convergeReadyCalls).toEqual([]);
  });

  it("re-registers and starts an installed host when reinstall left its service unavailable", async () => {
    const controller = fakeHostController(
      fakeStatus(false, "unavailable", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.convergeReadyCalls).toEqual([false]);
    expect(controller.applyStagedCalls).toEqual([]);
    expect(controller.activateInstalledCalls).toEqual([]);
  });

  it("recovers an unavailable service BEFORE joining the release download", async () => {
    const controller = fakeHostController(
      fakeStatus(false, "unavailable", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.callOrder).toEqual(["convergeReady", "stageLatest"]);
    // Exactly once: the post-stage arm must not re-run a recovery that the
    // pre-stage pass already performed.
    expect(controller.convergeReadyCalls).toEqual([false]);
    // Ticket 4 (installId-bound hold): launch recovery is background
    // liveness only - it must never move the installed version as a side
    // effect of bringing a down host back up, so it always requests
    // `"keep-installed"` under a `background` intent (never a user-repair,
    // which would clear the removal sentinel).
    expect(controller.convergeReadyPolicyCalls).toEqual([
      [false, { kind: "background" }, "keep-installed"],
    ]);
  });

  // Applying is itself the fastest route back to a running host and
  // re-registers on the way, so a ready stage keeps its precedence rather
  // than paying for a separate recovery first.
  // `activation: "unavailable"` describes the RUNNING runtime, so a machine
  // that has never installed a host reports it too. Recovering there would
  // provision and start a background host before sign-in, bypassing the
  // renderer's signed-in provisioning gate.
  it("does not provision a host that was never installed", async () => {
    const controller = fakeHostController(
      { ...fakeStatus(false, "unavailable", false), installedVersion: null },
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.convergeReadyCalls).toEqual([]);
    expect(controller.applyStagedCalls).toEqual([]);
    expect(controller.activateInstalledCalls).toEqual([]);
  });

  it("keeps apply-first precedence when an update is already staged", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.convergeReadyCalls).toEqual([]);
    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
  });

  // The other side of that precedence. `applyStaged` RESOLVES its failures
  // rather than throwing, and the pre-stage recovery stood down because a
  // stage was ready - so when the apply then does not land, an absent service
  // had nobody left to re-register it and the machine stayed unreachable until
  // the next launch.
  it.each([
    [
      "a failed apply",
      { kind: "failed" as const, message: "apply failed", errorCode: null },
    ],
    [
      "a stage that no longer matches",
      { kind: "stage-fingerprint-mismatch" as const, message: "mismatch" },
    ],
    [
      "bytes that committed without converging",
      { kind: "installed-not-converged" as const, message: "not converged" },
    ],
    // Codex P1: `deferred` is NOT always contention. A registry outage leaves
    // the stage un-eligibility-checked and resolves this same arm while
    // holding no lock at all - skipping recovery there left an installed
    // service unregistered because a network probe failed. The lock-contention
    // reading is safe here too: convergeReady runs its own bounded CLI-lock
    // retry and resolves deferred itself.
    [
      "an apply deferred by an unreachable registry",
      {
        kind: "deferred" as const,
        message: "The staged host could not be eligibility-checked.",
      },
    ],
  ])("recovers an absent service after %s", async (_label, outcome) => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      outcome,
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
    expect(controller.convergeReadyCalls).toEqual([false]);
  });

  // The launch apply that WAITS on a disabled service registration is not a
  // failed apply: the same switch is why the host is down, and the ensure a
  // recovery would run is refused by it, so recovery is not chased (the
  // update-ready row carries the notice and the enable action).
  it("does not chase an apply deferred over a disabled service registration with a recovery", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      { kind: "deferred", message: HOST_UPDATE_SERVICE_DISABLED_MESSAGE },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
    expect(controller.convergeReadyCalls).toEqual([]);
    expect(controller.activateInstalledCalls).toEqual([]);
  });

  it("does not chase an apply deferred over a task whose owner could not be confirmed", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      {
        kind: "deferred",
        message:
          "Traycer couldn't confirm that the Traycer Host task on this PC belongs to your Windows account, so it left the task alone. Try again, or run `traycer host doctor`.",
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.convergeReadyCalls).toEqual([]);
    expect(controller.activateInstalledCalls).toEqual([]);
  });

  // `busy` is the one pass-through: the controller's own gate says the host
  // has work in progress, and convergeReady consults the same gate. Note the
  // asymmetry with `deferred` above - that arm carries a non-contention
  // meaning (registry outage) and so must go through the status gates.
  it("does not chase a busy apply with a recovery", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      {
        kind: "busy",
        continuation: "retry-with-force",
        message: "busy",
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([["launch", false]]);
    expect(controller.convergeReadyCalls).toEqual([]);
  });

  it.each([
    ["update", true, "activated"],
    ["restart onto an installed update", false, "pendingActivation"],
  ] as const)(
    "hands a busy host's %s on to be tried again",
    async (_step, updateReady, activation) => {
      const busy = {
        kind: "busy",
        continuation: "retry-with-force",
        message: "busy",
      } as const;
      const followLaunchUpdate = vi.fn();
      const controller = Object.assign(
        fakeHostController(
          fakeStatus(updateReady, activation, false),
          busy,
          busy,
        ),
        { followLaunchUpdate },
      );

      await runLaunchHostConvergeReconcile(controller, fakeMenu());

      expect(followLaunchUpdate).toHaveBeenCalledExactlyOnceWith(busy);
    },
  );

  it("P1: does not resurrect a host removed by the user", async () => {
    const controller = fakeHostController(
      fakeStatus(false, "pendingActivation", true),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(controller.applyStagedCalls).toEqual([]);
    expect(controller.activateInstalledCalls).toEqual([]);
  });

  it("V2/P1: runDesktopStartup reaches deferred launch convergence, activating debt once and leaving the next launch running", async () => {
    const launchOneController = fakeHostController(
      fakeStatus(false, "pendingActivation", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const launchTwoController = fakeHostController(
      fakeStatus(false, "activated", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const background = vi.fn();
    const config = {
      environment: "production" as const,
      isDev: false,
      preloadPath: "/tmp/preload.js",
      iconPath: "/tmp/icon.png",
      dockIconPath: "/tmp/icon.png",
      authnBaseUrl: "https://auth.example.test",
    };
    const hooks = (
      hostController: IpcHostController,
    ): DesktopStartupTestHooks => ({
      config,
      runPreReady: () => undefined,
      whenReady: async () => undefined,
      runOnReady: async () => undefined,
      // SIGNED OUT for this composition test, so the first-install actor
      // provably cannot contribute to the assertions below: it arms, sees no
      // signed-in identity, and waits. What is under test here is activation
      // debt on a host that already exists.
      runWindowPhase: async () => ({
        hostController,
        menu: fakeMenu(),
        signedIn: fakeSignedInGate(false),
        localHostCapability: "managed",
      }),
      runDeferredBackground: background,
    });

    try {
      __setDesktopStartupTestHooks(hooks(launchOneController));
      await runDesktopStartup();
      await vi.waitFor(() => {
        expect(background).toHaveBeenCalledOnce();
        expect(launchOneController.applyStagedCalls).toEqual([]);
        expect(launchOneController.activateInstalledCalls).toEqual([
          [false, false],
        ]);
      });

      __setDesktopStartupTestHooks(hooks(launchTwoController));
      await runDesktopStartup();
      await vi.waitFor(() => {
        expect(background).toHaveBeenCalledTimes(2);
        expect(launchTwoController.applyStagedCalls).toEqual([]);
        expect(launchTwoController.activateInstalledCalls).toEqual([]);
      });
    } finally {
      __setDesktopStartupTestHooks(null);
    }
  });

  it("B1: force-refreshes the registry and updates the menu after a successful apply", async () => {
    const readyStatus = fakeStatus(true, "unavailable", false);
    const convergedStatus = fakeStatus(false, "activated", false);
    const controller = fakeHostController(
      readyStatus,
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    // `runLaunchHostConvergeReconcile` reads status twice before deciding to
    // apply (initial removed-by-user check, then the post-stageLatest
    // decision read) - both must still show `updateReady` for the apply
    // branch to run at all. The third read (inside
    // `refreshHostRegistryIfNotRemoved`, after the apply committed) is what
    // this test is actually exercising.
    vi.spyOn(controller, "getStatus")
      .mockResolvedValueOnce(readyStatus)
      .mockResolvedValueOnce(readyStatus)
      .mockResolvedValue(convergedStatus);
    refreshRegistryUpdateStateMock.mockResolvedValue(fakeRegistryState());
    const menu = fakeMenu();

    await runLaunchHostConvergeReconcile(controller, menu);

    expect(refreshRegistryUpdateStateMock).toHaveBeenCalledWith(controller, {
      force: true,
      maxAgeMs: null,
    });
    // The stage was consumed by the apply and the record is now activated -
    // menu cleared, not left advertising the update that was just applied.
    expect(menu.setHostUpdateAvailableVersion).toHaveBeenCalledWith(null);
  });

  it("B1: does not force-refresh when the apply outcome is not ok (busy/failed/deferred)", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      { kind: "busy", continuation: "retry-with-force", message: "busy" },
      { kind: "ok", value: { activated: true } },
    );

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(refreshRegistryUpdateStateMock).not.toHaveBeenCalled();
  });

  it("B1: skips the post-apply refresh when the host was removed by the user mid-apply", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    isHostRemovedByUserMock.mockResolvedValue(true);

    await runLaunchHostConvergeReconcile(controller, fakeMenu());

    expect(refreshRegistryUpdateStateMock).not.toHaveBeenCalled();
  });
});

describe("armLocalHostBootOnSignIn", () => {
  const neverInstalled = (removedByUser: boolean): HostControllerStatus => ({
    ...fakeStatus(false, "unavailable", removedByUser),
    installedVersion: null,
  });

  afterEach(() => {
    // Several tests below arm real ladder timers via `vi.useFakeTimers()`;
    // leaving fake timers active would leak into whatever test runs next in
    // this file.
    vi.useRealTimers();
  });

  it("re-arms after an attempt that THREW, and retries on the ladder rather than a sign-in edge", async () => {
    // `settled` used to be set before the async work started, and the detached
    // promise had no catch: one transient IPC failure retired first-install for
    // the whole process, leaving a signed-in user in the unavailable-host flow
    // until a manual retry or a relaunch. The retry now comes from the LADDER
    // TIMER a throw schedules (when still signed in), not from waiting on
    // another sign-in edge - so this also proves a same-state sign-in change
    // (e.g. a token refresh) does not bypass the ladder while a timer is
    // already pending.
    vi.useFakeTimers();
    const controller = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    let statusCalls = 0;
    const throwsFirstTime: IpcHostController = {
      ...controller,
      getStatus: () => {
        statusCalls += 1;
        if (statusCalls === 1) {
          return Promise.reject(new Error("host ipc unavailable"));
        }
        return controller.getStatus();
      },
    };
    const gate = fakeSignedInGate(true);

    armLocalHostBootOnSignIn(throwsFirstTime, gate);
    await vi.advanceTimersByTimeAsync(0);

    expect(statusCalls).toBe(1);
    expect(controller.convergeReadyCalls).toEqual([]);
    // The subscription is what the failure re-arms against, so it must still
    // be there - the immediate-attempt path used to skip subscribing entirely.
    expect(gate.listenerCount()).toBe(1);

    // A same-state "signed in" edge must not bypass the ladder while a retry
    // timer is already pending.
    gate.signIn();
    await vi.advanceTimersByTimeAsync(0);
    expect(statusCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[0]);
    expect(controller.convergeReadyCalls).toEqual([false]);
    // And the retry that succeeded settles it: no third attempt.
    expect(gate.listenerCount()).toBe(0);
  });

  it("stays armed after a RESOLVED non-ok outcome, and retries on the ladder without a sign-in edge", async () => {
    // Deliberately NOT a throw. The throw path is the test directly above;
    // this is the surviving half - `busy`, `deferred` and `failed` are
    // ordinary resolved values, so they never reach the catch, and
    // `outcome.kind` was logged without being read. Before the ladder this
    // arm only retried on the NEXT SIGN-IN EDGE, which for a user who stays
    // signed in never comes - the local host used to come up again without
    // anyone signing in again, and the user has ruled it must keep doing so.
    // This test drives the whole ladder with NO sign-in edge at all.
    //
    // `convergeReady` is OVERRIDDEN rather than configured, because
    // `fakeHostController` hardcodes it to `ok` - its second parameter is
    // `applyStagedOutcome`, not the converge outcome. Passing a `failed`
    // there drives the SUCCESS path while looking like a failure fixture, and
    // an earlier version of this test did exactly that and passed for the
    // wrong reason.
    vi.useFakeTimers();
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const convergeCalls: boolean[] = [];
    let outcomeKind: MutationOutcome<ConvergeReadyOk>["kind"] = "failed";
    const failsConverge: IpcHostController = {
      ...base,
      convergeReady: (force: boolean) => {
        convergeCalls.push(force);
        return Promise.resolve(
          outcomeKind === "ok"
            ? {
                kind: "ok" as const,
                value: { running: true, version: "1.4.0" },
              }
            : {
                kind: "failed" as const,
                message: "installer could not write to the prefix",
                errorCode: null,
              },
        );
      },
    };
    const gate = fakeSignedInGate(true);

    armLocalHostBootOnSignIn(failsConverge, gate);
    await vi.advanceTimersByTimeAsync(0);
    expect(convergeCalls).toEqual([false]);

    // Premise, positively: the convergence really ran and really came back
    // non-ok, and nothing is installed. Without this the assertions below are
    // satisfied by an arm that never attempted anything.
    expect(outcomeKind).toBe("failed");
    expect(await failsConverge.getStatus()).toMatchObject({
      installedVersion: null,
    });
    expect(gate.listenerCount()).toBe(1);

    // Nothing happens until rung 0 actually elapses - no sign-in edge fires
    // anywhere in this test.
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[0] - 1);
    expect(convergeCalls).toEqual([false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(convergeCalls).toEqual([false, false]);

    // Rung 1 is longer than rung 0 - the ladder actually backs off between
    // failures rather than retrying at a flat interval.
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[1] - 1);
    expect(convergeCalls).toEqual([false, false]);

    // ...and that third attempt, this time succeeding, settles the arm.
    // Asserting only the listener count would pass on a build that kept the
    // subscription and never acted on it - the point is the retry, not the
    // bookkeeping.
    outcomeKind = "ok";
    await vi.advanceTimersByTimeAsync(1);
    expect(convergeCalls).toEqual([false, false, false]);
    expect(gate.listenerCount()).toBe(0);

    // Settled arms never re-arm, no matter how long the process keeps running.
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[3] * 2);
    expect(convergeCalls).toEqual([false, false, false]);
  });

  describe("host lifecycle suspension deferrals", () => {
    const BOOT_WARN = "[host-controller] local host boot did not complete";

    function bootWarnCount(): number {
      return vi
        .mocked(log.warn)
        .mock.calls.filter(([message]) => message === BOOT_WARN).length;
    }

    function controllerReturning(
      results: readonly MutationOutcome<ConvergeReadyOk>[],
      calls: boolean[],
    ): IpcHostController {
      const base = fakeHostController(
        neverInstalled(false),
        {
          kind: "ok",
          value: {
            appliedVersion: "1.4.1",
            runningActivated: true,
            applied: true,
          },
        },
        { kind: "ok", value: { activated: true } },
      );
      return {
        ...base,
        convergeReady: (force: boolean) => {
          const index = Math.min(calls.length, results.length - 1);
          calls.push(force);
          return Promise.resolve(results[index]);
        },
      };
    }

    it("QUIESCED deferral retires the ladder: one call, no retry, no WARN", async () => {
      vi.useFakeTimers();
      vi.mocked(log.warn).mockClear();
      const calls: boolean[] = [];
      const gate = fakeSignedInGate(true);
      armLocalHostBootOnSignIn(
        controllerReturning(
          [{ kind: "deferred", message: AUTOMATIC_INTENTS_QUIESCED_MESSAGE }],
          calls,
        ),
        gate,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(
        LOCAL_HOST_BOOT_RETRY_LADDER_MS.reduce((sum, ms) => sum + ms, 0) * 2,
      );
      expect(calls).toHaveLength(1);
      expect(bootWarnCount()).toBe(0);
      expect(gate.listenerCount()).toBe(0);
    });

    it("HELD deferral retries on the ladder without a WARN, and settles once ok", async () => {
      vi.useFakeTimers();
      vi.mocked(log.warn).mockClear();
      const calls: boolean[] = [];
      const gate = fakeSignedInGate(true);
      armLocalHostBootOnSignIn(
        controllerReturning(
          [
            { kind: "deferred", message: AUTOMATIC_INTENTS_HELD_MESSAGE },
            { kind: "ok", value: { running: true, version: "1.4.0" } },
          ],
          calls,
        ),
        gate,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      expect(bootWarnCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[0] - 1);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[3] * 2);
      expect(calls).toHaveLength(2);
      expect(bootWarnCount()).toBe(0);
      expect(gate.listenerCount()).toBe(0);
    });

    it("another Windows user's task retires the ladder: one call, no retry, no WARN, and the sign-in subscription is released", async () => {
      vi.useFakeTimers();
      vi.mocked(log.warn).mockClear();
      const calls: boolean[] = [];
      const gate = fakeSignedInGate(true);
      armLocalHostBootOnSignIn(
        controllerReturning(
          [{ kind: "deferred", message: SERVICE_TASK_NOT_OWNED_MESSAGE }],
          calls,
        ),
        gate,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(
        LOCAL_HOST_BOOT_RETRY_LADDER_MS.reduce((sum, ms) => sum + ms, 0) * 2,
      );
      expect(calls).toHaveLength(1);
      expect(bootWarnCount()).toBe(0);
      expect(gate.listenerCount()).toBe(0);
    });

    // T08 ruling 13: the unconfirmed-owner copy retires the ladder the same way.
    it("a task whose owner could not be confirmed retires the ladder the same way", async () => {
      vi.useFakeTimers();
      vi.mocked(log.warn).mockClear();
      const calls: boolean[] = [];
      const gate = fakeSignedInGate(true);
      armLocalHostBootOnSignIn(
        controllerReturning(
          [
            {
              kind: "deferred",
              message:
                "Traycer couldn't confirm that the Traycer Host task on this PC belongs to your Windows account, so it left the task alone. Try again, or run `traycer host doctor`.",
            },
          ],
          calls,
        ),
        gate,
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(
        LOCAL_HOST_BOOT_RETRY_LADDER_MS.reduce((sum, ms) => sum + ms, 0) * 2,
      );
      expect(calls).toHaveLength(1);
      expect(bootWarnCount()).toBe(0);
      expect(gate.listenerCount()).toBe(0);
    });

    it("control: a deferral with any other message still WARNs and retries", async () => {
      vi.useFakeTimers();
      vi.mocked(log.warn).mockClear();
      const calls: boolean[] = [];
      armLocalHostBootOnSignIn(
        controllerReturning(
          [
            {
              kind: "deferred",
              message: "Another Traycer process is managing the host.",
            },
          ],
          calls,
        ),
        fakeSignedInGate(true),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      expect(bootWarnCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[0]);
      expect(calls).toHaveLength(2);
    });
  });

  it("installs once for a signed-in user on a machine that has never had a host", async () => {
    const controller = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    armLocalHostBootOnSignIn(controller, fakeSignedInGate(true));

    await vi.waitFor(() => {
      expect(controller.convergeReadyCalls).toEqual([false]);
    });
    // The reconciler's arms are not this actor's business, and vice versa.
    expect(controller.applyStagedCalls).toEqual([]);
    expect(controller.activateInstalledCalls).toEqual([]);
  });

  it("CONSENT: a signed-out launch installs nothing, and waits rather than giving up", async () => {
    const controller = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const gate = fakeSignedInGate(false);

    armLocalHostBootOnSignIn(controller, gate);
    await Promise.resolve();

    // Installing a background service is consent-bearing: the retired renderer
    // path only ever provisioned for a signed-in user, and restoring it
    // unconditionally would be the same action under a weaker precondition.
    expect(controller.convergeReadyCalls).toEqual([]);
    // ...and it is WAITING, not declining. A test that only asserted the empty
    // call list would pass just as happily against an actor that gave up.
    expect(gate.listenerCount()).toBe(1);
  });

  it("installs on the sign-in TRANSITION - the pre-retirement timing", async () => {
    const controller = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const gate = fakeSignedInGate(false);
    armLocalHostBootOnSignIn(controller, gate);

    gate.signIn();

    await vi.waitFor(() => {
      expect(controller.convergeReadyCalls).toEqual([false]);
    });
    // One-shot: the subscription is released once it has acted.
    expect(gate.listenerCount()).toBe(0);
  });

  it("CONSENT: a sign-out landing inside the status round trip installs nothing", async () => {
    // The window is real and not narrow in wall-clock terms: `getStatus()` is
    // an IPC round trip to the host controller, and the arm's decision to act
    // was taken BEFORE it. The falling edge reaches the subscription while
    // that promise is pending and is ignored there by design (the handler only
    // acts on `signedIn`), so nothing between the decision and the install
    // re-reads consent unless this arm does.
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const gate = fakeSignedInGate(true);
    const convergeCalls: boolean[] = [];
    let statusCalls = 0;
    // The sign-out is delivered FROM INSIDE the status read, which is what
    // makes this deterministic rather than a race the scheduler might win: the
    // continuation cannot run before its own await resolves.
    const signsOutMidStatus: IpcHostController = {
      ...base,
      getStatus: () => {
        statusCalls += 1;
        if (statusCalls === 1) gate.signOut();
        return Promise.resolve(neverInstalled(false));
      },
      convergeReady: (force: boolean) => {
        convergeCalls.push(force);
        return Promise.resolve({
          kind: "ok" as const,
          value: { running: true, version: "1.4.0" },
        });
      },
    };

    armLocalHostBootOnSignIn(signsOutMidStatus, gate);

    await vi.waitFor(() => {
      expect(statusCalls).toBe(1);
    });
    // Premise, positively: the attempt really did start under a signed-in
    // gate and really did reach the status read. Without this the assertion
    // below is satisfied by an arm that never attempted anything at all.
    expect(gate.isSignedIn()).toBe(false);
    expect(convergeCalls).toEqual([]);

    // WAITING, not declining - the same shape as a signed-out launch. An
    // assertion on the empty call list alone would pass against an arm that
    // gave up and left the machine hostless for the session.
    expect(gate.listenerCount()).toBe(1);

    // And the wait is live: a real sign-in still installs. This is the arm
    // that fails if the re-read were implemented by settling instead of
    // returning.
    gate.signIn();
    await vi.waitFor(() => {
      expect(convergeCalls).toEqual([false]);
    });
    await vi.waitFor(() => {
      expect(gate.listenerCount()).toBe(0);
    });
  });

  it("CONSENT: a host the user removed is never reinstalled, even signed in", async () => {
    const controller = fakeHostController(
      neverInstalled(true),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    armLocalHostBootOnSignIn(controller, fakeSignedInGate(true));
    await vi.waitFor(() => {
      expect(controller.getStatusCalls).toBeGreaterThan(0);
    });

    // `installedVersion` is null for a REMOVED host too, so the sentinel is
    // the only thing separating "never had one" from "deliberately got rid of
    // it" - and it is checked at the moment of acting, not at arming.
    expect(controller.convergeReadyCalls).toEqual([]);
  });

  it("does nothing when a host is already RUNNING - activation debt is the reconciler's", async () => {
    // Fixture is `activated` (a live runtime), so this still describes a
    // one-shot no-op for THIS actor. What changed is the neighbour case: an
    // INSTALLED host that is NOT running is no longer the reconciler's alone
    // to catch - see "boots an INSTALLED host that is not running at launch"
    // below, which is this actor's now too.
    const controller = fakeHostController(
      fakeStatus(false, "activated", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );

    armLocalHostBootOnSignIn(controller, fakeSignedInGate(true));
    await vi.waitFor(() => {
      expect(controller.getStatusCalls).toBeGreaterThan(0);
    });

    expect(controller.convergeReadyCalls).toEqual([]);
  });

  it("boots an INSTALLED host that is not running at launch, and leaves a running one alone", async () => {
    // The widened contract: the owed condition is "no host RUNNING"
    // (`activation === "unavailable"`), not "nothing installed"
    // (`installedVersion === null`). An installed host with no running
    // service is owed a boot from THIS actor now - not only from the
    // one-shot reconciler, which can miss it entirely (see the regression
    // test right below this one) - and a host that answers with any other
    // activation value is already running and must settle without ever
    // calling `convergeReady`.
    const downController = fakeHostController(
      fakeStatus(false, "unavailable", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const downGate = fakeSignedInGate(true);

    armLocalHostBootOnSignIn(downController, downGate);

    await vi.waitFor(() => {
      expect(downController.convergeReadyCalls).toEqual([false]);
    });
    expect(downGate.listenerCount()).toBe(0);

    const runningController = fakeHostController(
      fakeStatus(false, "activated", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const runningGate = fakeSignedInGate(true);

    armLocalHostBootOnSignIn(runningController, runningGate);

    await vi.waitFor(() => {
      expect(runningController.getStatusCalls).toBeGreaterThan(0);
    });
    expect(runningController.convergeReadyCalls).toEqual([]);
    // Settling because a host is running IS the point - assert it directly
    // rather than only the absence of a converge call, which would pass just
    // as happily against an arm that got stuck.
    await vi.waitFor(() => {
      expect(runningGate.listenerCount()).toBe(0);
    });
  });

  it("a half-completed first install (bytes landed, service never started) is still owed a boot", async () => {
    // THE regression this widening exists to prevent: before it, `settle()`
    // fired the moment `installedVersion !== null`, so an install whose bytes
    // landed but whose service never registered looked "done" to this actor
    // on its very first status read - a half-completed first install left the
    // machine hostless with nothing retrying. The status read below models
    // exactly that machine: `neverInstalled` on the FIRST read, then
    // `installed but unavailable` on every read after - and the arm must ask
    // `convergeReady` a second time rather than treat the now-installed bytes
    // as a settled outcome.
    vi.useFakeTimers();
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    let getStatusCalls = 0;
    let convergeOutcome: MutationOutcome<ConvergeReadyOk> = {
      kind: "failed",
      message: "installer could not write to the prefix",
      errorCode: null,
    };
    const convergeReadyCalls: boolean[] = [];
    const controller: IpcHostController = {
      ...base,
      getStatus: () => {
        getStatusCalls += 1;
        return Promise.resolve(
          getStatusCalls === 1
            ? neverInstalled(false)
            : fakeStatus(false, "unavailable", false),
        );
      },
      convergeReady: (force: boolean) => {
        convergeReadyCalls.push(force);
        return Promise.resolve(convergeOutcome);
      },
    };
    const gate = fakeSignedInGate(true);

    armLocalHostBootOnSignIn(controller, gate);
    await vi.advanceTimersByTimeAsync(0);
    expect(convergeReadyCalls).toEqual([false]);
    expect(gate.listenerCount()).toBe(1);

    convergeOutcome = {
      kind: "ok",
      value: { running: true, version: "1.4.0" },
    };
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[0]);
    // The second read now carries a real `installedVersion` - and the arm did
    // NOT settle on that; it asked `convergeReady` again.
    expect(convergeReadyCalls).toEqual([false, false]);
    expect(gate.listenerCount()).toBe(0);
  });

  it("a `busy` outcome earns the next rung - it is a fail-safe, not a running host", async () => {
    // The tempting reading is "only a LIVE host declines a byte swap", and an
    // earlier revision of this actor settled on it. `assertHostNotBusy` raises
    // `E_HOST_BUSY` whenever a live PID's idle state cannot be DETERMINED -
    // `/activity` timed out, refused, answered malformed, or 404'd - which is
    // what a WEDGED host looks like. Settling there retired this process's
    // only retry ladder for a host that may never serve, and the authority
    // cannot always cover it: it can only ensure a host the fleet can NAME,
    // and an unusable enrollment record makes `readLastKnownLocalHostId`
    // answer null outright.
    vi.useFakeTimers();
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const convergeReadyCalls: boolean[] = [];
    const controller: IpcHostController = {
      ...base,
      convergeReady: (force: boolean) => {
        convergeReadyCalls.push(force);
        return Promise.resolve({
          kind: "busy" as const,
          continuation: "retry-with-force" as const,
          message: "host is mid-mutation",
        });
      },
    };
    const gate = fakeSignedInGate(true);

    armLocalHostBootOnSignIn(controller, gate);
    await vi.advanceTimersByTimeAsync(0);

    expect(convergeReadyCalls).toEqual([false]);
    // STILL ARMED: the ladder is what a wedged host needs, so the
    // subscription is not released here.
    expect(gate.listenerCount()).toBe(1);

    // And the rung really fires - asserting the listener count alone would
    // pass against an arm that kept its subscription and never acted.
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[0]);
    expect(convergeReadyCalls).toEqual([false, false]);
  });

  it("a `deferred` outcome (CLI lock held elsewhere) earns the next rung, not a sign-in wait", async () => {
    // `deferred` is an ordinary resolved outcome, same as `failed` above - it
    // never reaches the catch, and it clears on its own once the other
    // Traycer process releases the CLI lock, so it earns a ladder retry
    // exactly like `failed` rather than falling back to the pre-ladder
    // "wait for a sign-in edge" behaviour.
    vi.useFakeTimers();
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    let outcomeKind: MutationOutcome<ConvergeReadyOk>["kind"] = "deferred";
    const convergeReadyCalls: boolean[] = [];
    const controller: IpcHostController = {
      ...base,
      convergeReady: (force: boolean) => {
        convergeReadyCalls.push(force);
        return Promise.resolve(
          outcomeKind === "ok"
            ? {
                kind: "ok" as const,
                value: { running: true, version: "1.4.0" },
              }
            : {
                kind: "deferred" as const,
                message: "another Traycer process holds the CLI lock",
              },
        );
      },
    };
    const gate = fakeSignedInGate(true);

    armLocalHostBootOnSignIn(controller, gate);
    await vi.advanceTimersByTimeAsync(0);
    expect(convergeReadyCalls).toEqual([false]);
    expect(gate.listenerCount()).toBe(1);

    outcomeKind = "ok";
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[0]);
    expect(convergeReadyCalls).toEqual([false, false]);
    expect(gate.listenerCount()).toBe(0);
  });

  it("CONSENT: a sign-out mid-ladder cancels the pending retry, and the next sign-in starts the ladder over", async () => {
    // The other half of consent-as-precondition: a sign-out must stop a
    // pending retry from firing into an account that just left, and the
    // ladder itself must not carry over - a real re-login gets the same
    // rung-0 pace a fresh sign-in would, never the tail end of the previous
    // attempt's backoff.
    vi.useFakeTimers();
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const convergeReadyCalls: boolean[] = [];
    const controller: IpcHostController = {
      ...base,
      convergeReady: (force: boolean) => {
        convergeReadyCalls.push(force);
        return Promise.resolve({
          kind: "failed" as const,
          message: "installer could not write to the prefix",
          errorCode: null,
        });
      },
    };
    const gate = fakeSignedInGate(true);

    armLocalHostBootOnSignIn(controller, gate);
    await vi.advanceTimersByTimeAsync(0);
    expect(convergeReadyCalls).toEqual([false]);

    gate.signOut();
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[3] * 2);
    // No attempt fires while signed out, however long the process runs.
    expect(convergeReadyCalls).toEqual([false]);

    gate.signIn();
    await vi.advanceTimersByTimeAsync(0);
    // A real re-login attempts immediately - there is no timer left pending
    // to gate it.
    expect(convergeReadyCalls).toEqual([false, false]);

    // The ladder reset: the NEXT retry lands after rung 0, not rung 1.
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[0] - 1);
    expect(convergeReadyCalls).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(convergeReadyCalls).toEqual([false, false, false]);
  });

  it("the disposer clears a pending retry", async () => {
    // The returned disposer is the one thing standing between an armed retry
    // ladder and a leaked timer once main no longer wants this actor running.
    vi.useFakeTimers();
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const convergeReadyCalls: boolean[] = [];
    const controller: IpcHostController = {
      ...base,
      convergeReady: (force: boolean) => {
        convergeReadyCalls.push(force);
        return Promise.resolve({
          kind: "failed" as const,
          message: "installer could not write to the prefix",
          errorCode: null,
        });
      },
    };
    const gate = fakeSignedInGate(true);

    const dispose = armLocalHostBootOnSignIn(controller, gate);
    await vi.advanceTimersByTimeAsync(0);
    expect(convergeReadyCalls).toEqual([false]);

    dispose();
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[3] * 2);

    expect(convergeReadyCalls).toEqual([false]);
    expect(gate.listenerCount()).toBe(0);
  });

  it("the disposer stops an attempt BEFORE it can start provisioning", async () => {
    // The sibling test above proves a disposed actor cannot re-ARM. This one
    // proves it cannot START: teardown landing inside the `getStatus()` round
    // trip left the continuation free to walk on to `convergeReady`, spawning
    // a CLI `host ensure` against a controller the app was tearing down.
    // Recording terminal in `dispose()` alone did not cover that - the guard
    // has to be read again AFTER the await, which is what this asserts.
    //
    // Deterministic, not a scheduler race: `getStatus` parks on a promise this
    // test holds the resolver for, so `dispose()` runs from the test body
    // while the attempt is provably inside that await.
    vi.useFakeTimers();
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const convergeReadyCalls: boolean[] = [];
    let statusCalls = 0;
    let releaseStatus: (status: HostControllerStatus) => void = () => undefined;
    const controller: IpcHostController = {
      ...base,
      getStatus: () => {
        statusCalls += 1;
        return new Promise<HostControllerStatus>((resolve) => {
          releaseStatus = resolve;
        });
      },
      convergeReady: (force: boolean) => {
        convergeReadyCalls.push(force);
        return Promise.resolve({
          kind: "ok" as const,
          value: { running: true, version: "1.4.0" },
        });
      },
    };
    const gate = fakeSignedInGate(true);

    const dispose = armLocalHostBootOnSignIn(controller, gate);
    await vi.advanceTimersByTimeAsync(0);
    // Premise: the attempt is parked inside the status round trip, and has
    // not yet decided anything.
    expect(statusCalls).toBe(1);
    expect(convergeReadyCalls).toEqual([]);

    dispose();
    // The account is STILL SIGNED IN, so nothing else in the continuation
    // would turn it back: without the post-await guard the status below
    // (never installed, `activation: "unavailable"`) sends it straight into
    // `convergeReady`.
    expect(gate.isSignedIn()).toBe(true);
    releaseStatus(neverInstalled(false));
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[3] * 2);

    expect(convergeReadyCalls).toEqual([]);
    expect(gate.listenerCount()).toBe(0);
  });

  it("the disposer fences an attempt that is already in flight", async () => {
    // `dispose()` used to clear the timer and the subscription without
    // setting `settled` - so an attempt already in flight when it ran had its
    // CONTINUATION land after disposal and walk straight into
    // `scheduleRetry()`, arming a fresh timer for an actor main just tore
    // down: a disposed actor that keeps provisioning. `dispose()` now sets
    // `settled = true` before anything else, so that continuation's
    // `scheduleRetry()` sees it and returns without arming.
    //
    // The disposal below lands INSIDE the in-flight window deterministically,
    // not as a race the scheduler might win: `convergeReady` returns a
    // promise this test holds the resolver for, so `dispose()` runs from the
    // test body itself while that promise is PROVABLY still pending - only
    // after it returns do we resolve `convergeReady` and let the
    // continuation run.
    vi.useFakeTimers();
    const base = fakeHostController(
      neverInstalled(false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const convergeReadyCalls: boolean[] = [];
    let resolveConverge: (
      outcome: MutationOutcome<ConvergeReadyOk>,
    ) => void = () => undefined;
    const controller: IpcHostController = {
      ...base,
      convergeReady: (force: boolean) => {
        convergeReadyCalls.push(force);
        return new Promise<MutationOutcome<ConvergeReadyOk>>((resolve) => {
          resolveConverge = resolve;
        });
      },
    };
    const gate = fakeSignedInGate(true);

    const dispose = armLocalHostBootOnSignIn(controller, gate);
    await vi.advanceTimersByTimeAsync(0);
    // Premise: the attempt is really in flight, parked on the unresolved
    // `convergeReady` promise - not merely about to start one.
    expect(convergeReadyCalls).toEqual([false]);
    expect(gate.listenerCount()).toBe(1);

    dispose();
    expect(gate.listenerCount()).toBe(0);

    // The in-flight promise now resolves - straight onto the disposed actor.
    resolveConverge({
      kind: "failed",
      message: "installer could not write to the prefix",
      errorCode: null,
    });
    // WITHOUT the fix (`settled` left false by `dispose()`), this advance
    // would let the resolved continuation's `scheduleRetry()` arm rung 0 and
    // then fire it, producing a SECOND `convergeReady` call below.
    await vi.advanceTimersByTimeAsync(LOCAL_HOST_BOOT_RETRY_LADDER_MS[3] * 2);

    expect(convergeReadyCalls).toEqual([false]);
    expect(gate.listenerCount()).toBe(0);
  });
});

describe("applyHostUpdateMenuState", () => {
  it("sets the staged version when a ready update is available", () => {
    const menu = fakeMenu();
    applyHostUpdateMenuState(menu, fakeStatus(true, "unavailable", false));
    expect(menu.setHostUpdateAvailableVersion).toHaveBeenCalledWith("1.4.1");
  });

  it("sets the installed version for pendingActivation debt (no ready update)", () => {
    const menu = fakeMenu();
    applyHostUpdateMenuState(
      menu,
      fakeStatus(false, "pendingActivation", false),
    );
    expect(menu.setHostUpdateAvailableVersion).toHaveBeenCalledWith("1.4.0");
  });
  it("a ready update supersedes activation debt", () => {
    // updateReady + pendingActivation both true is the coexistence case the
    // reconcile explicitly prioritizes - the menu must show the ready
    // update's version, not the installed one.
    const menu = fakeMenu();
    applyHostUpdateMenuState(
      menu,
      fakeStatus(true, "pendingActivation", false),
    );
    expect(menu.setHostUpdateAvailableVersion).toHaveBeenCalledWith("1.4.1");
  });

  it("clears the menu state when up to date with no activation debt", () => {
    const menu = fakeMenu();
    applyHostUpdateMenuState(menu, fakeStatus(false, "activated", false));
    expect(menu.setHostUpdateAvailableVersion).toHaveBeenCalledWith(null);
  });

  it("never renders debt UI for activation:unavailable", () => {
    const menu = fakeMenu();
    applyHostUpdateMenuState(menu, fakeStatus(false, "unavailable", false));
    expect(menu.setHostUpdateAvailableVersion).toHaveBeenCalledWith(null);
  });
});

describe("refreshHostRegistryIfNotRemoved", () => {
  afterEach(() => {
    vi.clearAllMocks();
    // `clearAllMocks` only wipes call history, not implementations set via
    // `mockResolvedValue` - a test that opts into the removed-by-user branch
    // would otherwise leave that override in place for every test after it,
    // in this describe and the next.
    isHostRemovedByUserMock.mockResolvedValue(false);
  });

  it("skips the refresh entirely when the host was removed by the user", async () => {
    isHostRemovedByUserMock.mockResolvedValue(true);
    const controller = fakeHostController(
      fakeStatus(false, "unavailable", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    const menu = fakeMenu();

    await refreshHostRegistryIfNotRemoved(controller, menu, {
      force: true,
      maxAgeMs: null,
    });

    expect(refreshRegistryUpdateStateMock).not.toHaveBeenCalled();
    expect(menu.setHostUpdateAvailableVersion).not.toHaveBeenCalled();
  });

  it("re-derives the menu label from a fresh status read after refreshing", async () => {
    const controller = fakeHostController(
      fakeStatus(true, "unavailable", false),
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
    refreshRegistryUpdateStateMock.mockResolvedValue(fakeRegistryState());
    const menu = fakeMenu();

    await refreshHostRegistryIfNotRemoved(controller, menu, {
      force: true,
      maxAgeMs: null,
    });

    expect(refreshRegistryUpdateStateMock).toHaveBeenCalledWith(controller, {
      force: true,
      maxAgeMs: null,
    });
    expect(menu.setHostUpdateAvailableVersion).toHaveBeenCalledWith("1.4.1");
  });

  function refreshTestController(status: HostControllerStatus) {
    return fakeHostController(
      status,
      {
        kind: "ok",
        value: {
          appliedVersion: "1.4.1",
          runningActivated: true,
          applied: true,
        },
      },
      { kind: "ok", value: { activated: true } },
    );
  }

  it("keeps a newer broadcast stage on the menu when an older healthy refresh read finishes late", async () => {
    const oldHealthy = fakeStatus(false, "activated", false);
    const newerStaged = fakeStatus(true, "unavailable", false);
    const controller = refreshTestController(newerStaged);
    const oldReadStarted = Promise.withResolvers<void>();
    const oldReadResult = Promise.withResolvers<HostControllerStatus>();
    vi.spyOn(controller, "getStatus").mockImplementationOnce(() => {
      oldReadStarted.resolve();
      return oldReadResult.promise;
    });
    refreshRegistryUpdateStateMock.mockResolvedValue(fakeRegistryState());
    const menu = fakeMenu();

    const refreshPromise = refreshHostRegistryIfNotRemoved(controller, menu, {
      force: false,
      maxAgeMs: 60 * 60 * 1000,
    });
    await oldReadStarted.promise;

    // Broadcast delivers the newly staged version before the held read returns.
    applyHostUpdateMenuState(menu, newerStaged);
    expect(
      menu.setHostUpdateAvailableVersion.mock.calls.map(([version]) => version),
    ).toEqual(["1.4.1"]);

    oldReadResult.resolve(oldHealthy);
    await refreshPromise;

    expect(
      menu.setHostUpdateAvailableVersion.mock.calls.map(([version]) => version),
    ).toEqual(["1.4.1"]);

    // Control: a later uncontested update still clears the menu normally.
    applyHostUpdateMenuState(menu, oldHealthy);
    expect(
      menu.setHostUpdateAvailableVersion.mock.calls.map(([version]) => version),
    ).toEqual(["1.4.1", null]);
  });

  it("drops an older overlapping direct refresh read once a newer refresh settles", async () => {
    const oldHealthy = fakeStatus(false, "activated", false);
    const newerStaged = fakeStatus(true, "unavailable", false);
    const controller = refreshTestController(newerStaged);
    const firstReadStarted = Promise.withResolvers<void>();
    const firstReadResult = Promise.withResolvers<HostControllerStatus>();
    vi.spyOn(controller, "getStatus")
      .mockImplementationOnce(async () => oldHealthy)
      .mockImplementationOnce(() => {
        firstReadStarted.resolve();
        return firstReadResult.promise;
      });
    refreshRegistryUpdateStateMock.mockResolvedValue(fakeRegistryState());
    const menu = fakeMenu();

    // Control: uncontested refresh updates the menu before any overlap.
    await refreshHostRegistryIfNotRemoved(controller, menu, {
      force: false,
      maxAgeMs: 60 * 60 * 1000,
    });
    expect(
      menu.setHostUpdateAvailableVersion.mock.calls.map(([version]) => version),
    ).toEqual([null]);

    const olderRefresh = refreshHostRegistryIfNotRemoved(controller, menu, {
      force: false,
      maxAgeMs: 60 * 60 * 1000,
    });
    await firstReadStarted.promise;

    const newerRefresh = refreshHostRegistryIfNotRemoved(controller, menu, {
      force: true,
      maxAgeMs: null,
    });
    await newerRefresh;

    firstReadResult.resolve(oldHealthy);
    await olderRefresh;

    expect(
      menu.setHostUpdateAvailableVersion.mock.calls.map(([version]) => version),
    ).toEqual([null, "1.4.1"]);
  });
});
