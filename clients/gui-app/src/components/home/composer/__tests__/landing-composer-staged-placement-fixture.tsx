import "fake-indexeddb/auto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { expect, onTestFinished, vi } from "vitest";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import {
  UndeliveredSendsTestMain,
  ManualSendsClock,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { nodeUndeliveredSendsFs } from "../../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import type { HostDirectoryFixture } from "./landing-composer-real-actions-harness-core";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { LandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type {
  StagedSandbox,
  StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import type { RealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { QueuedEpicRequester } from "@/hooks/epic/__tests__/queued-epic-create-fixture";

const NEW_STAGE: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 8192,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "",
  wakeString: null,
};

/** The host's answer to the one epic.create, per case. */
const CREATE_ANSWERS = {
  accepted: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  // Accepted, then the app's pending-sends driver takes the send up.
  acceptedThenDriven: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  // Accepted and driven, then the person cancels while the create is out.
  acceptedThenCancelled: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  // The person cancels on the sending row while the task's create is out; the
  // create is then accepted.
  cancelledWhileCreating: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  // The first press's handoff is refused after its record is published; the
  // second press is accepted.
  afterRefusedHand: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  // A second press, made while the first holds the staged attempt, waits in
  // admission; the first stands down on the pick changed between them, and
  // the second is accepted.
  afterSupersededPress: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  // The first press's handoff is refused as in afterRefusedHand, but main
  // keeps its record; once the window drops it, the second press is accepted.
  afterKeptRecord: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  // As afterKeptRecord, but the second press comes before the driver's pass:
  // its hand drops the resting record first.
  restingThenSent: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  // As afterKeptRecord, but the draft is deleted before the driver's pass;
  // nothing is created.
  restingThenDeleted: {
    result: { roomInfo: null, task: null, initialTurnStarted: true },
    error: null,
  },
  refused: {
    result: null,
    error: { code: "E_NO_PROVIDER", message: "No provider is signed in" },
  },
  // The connection drops after the create went out: the host may hold it.
  unknownAbsent: null,
} as const;

/** Answer the create as the case says; no answer drops the connection after it went out. */
function answerCreate<Answer extends object>(
  answer: Answer | null,
  fire: (answer: Answer) => void,
  drop: () => void,
): void {
  if (answer === null) drop();
  else fire(answer);
}

/** How the create's own promise settles, per case. */
const CREATE_COMPLETIONS = {
  accepted: "resolved",
  acceptedThenDriven: "resolved",
  acceptedThenCancelled: "resolved",
  cancelledWhileCreating: "resolved",
  afterRefusedHand: "resolved",
  afterSupersededPress: "resolved",
  afterKeptRecord: "resolved",
  restingThenSent: "resolved",
  restingThenDeleted: "resolved",
  refused: "rejected",
  unknownAbsent: "rejected",
} as const;

/** The Send presses each case makes, and how many of them reach a staged launch. */
const PRESSES = {
  accepted: { presses: 1, launches: 1 },
  acceptedThenDriven: { presses: 1, launches: 1 },
  acceptedThenCancelled: { presses: 1, launches: 1 },
  cancelledWhileCreating: { presses: 1, launches: 1 },
  afterRefusedHand: { presses: 2, launches: 2 },
  afterSupersededPress: { presses: 2, launches: 1 },
  afterKeptRecord: { presses: 2, launches: 2 },
  restingThenSent: { presses: 2, launches: 2 },
  restingThenDeleted: { presses: 1, launches: 1 },
  refused: { presses: 1, launches: 1 },
  unknownAbsent: { presses: 1, launches: 1 },
} as const;

/** Publish the window's host binding, as its provider does; a give-back's authority reads it. */
function publishHostBinding(binding: unknown): () => void {
  const runtimeState: unknown = Reflect.get(
    globalThis,
    "__TRAYCER_HOST_RUNTIME_STATE__",
  );
  const snapshot: unknown =
    typeof runtimeState === "object" && runtimeState !== null
      ? Reflect.get(runtimeState, "bindingSnapshot")
      : null;
  if (typeof snapshot !== "object" || snapshot === null)
    throw new Error("the host runtime state is not reachable");
  Reflect.set(snapshot, "value", binding);
  return () => Reflect.set(snapshot, "value", null);
}

/** Whether this requester's records or sockets carry more than the one epic.create. */
function repeatedEpicCreate(requester: QueuedEpicRequester): boolean {
  return (
    requester
      .requestCompletions()
      .filter((request) => request.method === "epic.create").length > 1 ||
    requester
      .sockets()
      .flatMap((socket) => socket.sentFrames)
      .filter(
        (frame) => frame.kind === "request" && frame.method === "epic.create",
      ).length > 1
  );
}

// Each case loads the composer harness's module graph inside itself, after the
// real undelivered-sends bridge is installed, the load that took 14 s of the
// staged main-clear case on a loaded machine. The budget covers it, not a wait.
vi.setConfig({ testTimeout: 60_000 });

type StagedSendScenario =
  | keyof typeof CREATE_ANSWERS
  | {
      readonly beforeCreate: "kept" | "uncertain";
      readonly challenge?:
        | "press"
        | "ipc"
        | "split"
        | "peer"
        | "unavailable"
        | "retired"
        | "lost";
    }
  | { readonly reloadAfterRetirement: "exists" | "absent" };

function startConditions(scenario: StagedSendScenario) {
  return {
    challenge:
      typeof scenario === "object" && "beforeCreate" in scenario
        ? scenario.challenge
        : undefined,
    outcome: typeof scenario === "string" ? scenario : ("accepted" as const),
    beforeCreate:
      typeof scenario === "object" && "beforeCreate" in scenario
        ? scenario.beforeCreate
        : null,
  };
}

export const stagedSend = async (
  scenario: StagedSendScenario,
  signal: AbortSignal,
): Promise<void> => {
  const { outcome, beforeCreate, challenge } = startConditions(scenario);
  // Each case loads its own bridges, stores and harness.
  vi.resetModules();
  localStorage.clear();
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const unfinished: Array<Promise<unknown>> = [];
  const releaseBeforeDrain: Array<() => void> = [];
  let lastAwaited = "setup:start";
  let lastCompleted = "setup:none";
  let cleanupPhase = "not-started";
  let firstSkippedCleanup: string | null = null;
  let firstInterruptedCleanup: string | null = null;
  let firstFailedCleanup: string | null = null;
  const mark = (label: string): void => {
    lastAwaited = label;
  };
  const stopped = Promise.withResolvers<void>();
  const stoppedNotice = (): void => stopped.resolve();
  signal.addEventListener("abort", stoppedNotice, { once: true });
  if (signal.aborted) stopped.resolve();
  const observe = async <T,>(work: Promise<T>): Promise<T> => {
    const thisWait = lastAwaited;
    void work.catch(() => undefined);
    signal.throwIfAborted();
    const answer = await Promise.race([
      work.then((value) => ({ kind: "value" as const, value })),
      stopped.promise.then(() => ({ kind: "aborted" as const })),
    ]).catch((error: unknown) => {
      throw new Error(`staged queue wait failed: ${thisWait}`, {
        cause: error,
      });
    });
    if (answer.kind === "aborted") throw signal.reason;
    signal.throwIfAborted();
    lastCompleted = thisWait;
    return answer.value;
  };
  const wait = <T,>(work: Promise<T>): Promise<T> => {
    unfinished.push(work);
    return observe(work);
  };

  let main: DesktopStateTestMain | null = null;
  let ledger: LandingSendsTestMain | null = null;
  let sends: UndeliveredSendsTestMain | null = null;
  let detachProjection = (): void => undefined;
  let cleanupHarness = (): void => undefined;
  const preMainCloseDisposers: Array<() => void> = [];
  let signIn: RealSignInBinding | null = null;
  let view: { unmount(): void } | null = null;
  let stopProjection: (() => void) | null = null;
  let flushProjection: (() => Promise<void>) | null = null;
  const testSpies: Array<() => void> = [];
  let requestQuery: QueryClient | null = null;
  let queue: QueuedEpicRequester | null = null;
  const requesters: QueuedEpicRequester[] = [];
  const stopObservations: Array<() => void> = [];
  let cleanupError: unknown = null;
  let bodyFailed = false;
  let bodyError: unknown = null;
  let disposeImages = (): void => undefined;
  let acquisitionFailed = false;
  let duplicateActivity = false;
  let cleanupStarted = false;
  let syncDisposed = false;
  let cleanupPromise: Promise<void> | null = null;
  const acquire = <T,>(
    pending: Promise<T>,
    keep: (value: T) => void,
    late: (value: T) => Promise<void> | void,
  ): Promise<T> => {
    const tracked = pending.then(
      async (value) => {
        if (signal.aborted || cleanupStarted) {
          acquisitionFailed = true;
          await late(value);
          throw new Error(
            "fixture acquisition completed after teardown started",
          );
        }
        keep(value);
        return value;
      },
      (error: unknown) => {
        acquisitionFailed = true;
        throw error;
      },
    );
    return wait(tracked);
  };
  const load = <T,>(pending: Promise<T>): Promise<T> =>
    acquire(
      pending,
      () => undefined,
      () => undefined,
    );
  const disposeSync = (): void => {
    cleanupStarted = true;
    if (syncDisposed) return;
    syncDisposed = true;
    const mounted = view;
    const activeQueue = queue;
    const detach = detachProjection;
    view = null;
    queue = null;
    detachProjection = () => undefined;
    for (const stop of [
      () => mounted?.unmount(),
      () => activeQueue?.requester.dispose(),
      () => detach(),
      ...releaseBeforeDrain.splice(0),
    ]) {
      try {
        stop();
      } catch (error: unknown) {
        cleanupError ??= error;
      }
    }
  };
  signal.addEventListener("abort", disposeSync, { once: true });
  if (signal.aborted) disposeSync();
  const tearDown = async (): Promise<void> => {
    cleanupPhase = "dispose-sync";
    disposeSync();
    const errors: unknown[] = [];
    let complete = !signal.aborted && !acquisitionFailed;
    const fail = (error: unknown): void => {
      complete = false;
      errors.push(error);
    };
    const attempt = (operation: () => void): void => {
      try {
        operation();
      } catch (error: unknown) {
        fail(error);
      }
    };
    const drain = async (work: Promise<unknown>): Promise<void> => {
      if (signal.aborted) {
        complete = false;
        firstSkippedCleanup ??= cleanupPhase;
        return;
      }
      try {
        const done = await Promise.race([
          work.then(() => true),
          stopped.promise.then(() => false),
        ]);
        if (!done) {
          complete = false;
          firstInterruptedCleanup ??= cleanupPhase;
        }
      } catch (error: unknown) {
        complete = false;
        firstFailedCleanup ??= cleanupPhase;
        errors.push(error);
      }
    };
    const releaseRenderer = async (): Promise<void> => {
      cleanupPhase = "owned-operations";
      await drain(Promise.allSettled(unfinished));
      cleanupPhase = "projection-flush";
      if (!signal.aborted && flushProjection !== null)
        await drain(flushProjection());
      cleanupPhase = "projection-dispose";
      attempt(() => stopProjection?.());
      stopProjection = null;
      flushProjection = null;
      cleanupPhase = "harness-cleanup";
      attempt(cleanupHarness);
      cleanupHarness = () => undefined;
      cleanupPhase = "renderer-disposers";
      for (const stop of preMainCloseDisposers.splice(0)) attempt(stop);
      cleanupPhase = "release-idle";
      for (const requester of requesters)
        attempt(() => requester.releaseIdle());
    };
    const closeMain = async (): Promise<void> => {
      cleanupPhase = "sends-close";
      if (!signal.aborted && sends !== null) await drain(sends.close());
      const openSends = sends;
      if ((signal.aborted || !complete) && openSends !== null)
        attempt(() => openSends.closeWindow("window-1"));
      attempt(disposeImages);
      cleanupPhase = "ledger-close";
      if (!signal.aborted && ledger !== null) await drain(ledger.close());
      const openLedger = ledger;
      if (signal.aborted && openLedger !== null)
        attempt(() => openLedger.stop());
      cleanupPhase = "main-quit";
      if (!signal.aborted && main !== null) await drain(main.quit());
    };
    const restoreTestState = (): void => {
      cleanupPhase = "restore-spies";
      for (const restore of testSpies.splice(0).reverse()) attempt(restore);
      attempt(() => {
        if (originalFetch === undefined)
          Reflect.deleteProperty(globalThis, "fetch");
        else Object.defineProperty(globalThis, "fetch", originalFetch);
      });
      if (cleanupError !== null) complete = false;
      if (
        duplicateActivity ||
        requesters.some(
          (requester) =>
            requester
              .requestCompletions()
              .filter((request) => request.method === "epic.create").length > 1,
        )
      )
        fail(new Error("unexpected or late requester activity"));
      cleanupPhase = "stop-observers";
      for (const stop of stopObservations.splice(0)) attempt(stop);
    };
    const checkFinalEvidence = (): void => {
      // Recheck the raw request and frame records before permitting deletion.
      cleanupPhase = "final-evidence";
      if (duplicateActivity || requesters.some(repeatedEpicCreate))
        complete = false;
      const openMain = main;
      const openLedger = ledger;
      if (openMain === null || openLedger === null) return;
      attempt(() => {
        if (
          !openMain.service.isDrained() ||
          openMain.service.unsavedStores().length > 0 ||
          !openLedger.disk.isDrained()
        )
          fail(new Error("desktop fixture has unfinished or unsaved writes"));
      });
    };
    // An already-started remove is still uncertain on timeout.
    const removeMainDirectory = async (
      requestCountsAtStop: readonly number[],
    ): Promise<void> => {
      cleanupPhase = "remove-directory";
      if (complete && !bodyFailed && !signal.aborted && main !== null)
        await drain(rm(main.directory, { recursive: true, force: true }));
      if (
        duplicateActivity ||
        requesters.some(
          (requester, index) =>
            requester.requestCompletions().length !==
            requestCountsAtStop[index],
        )
      )
        complete = false;
    };
    await releaseRenderer();
    await closeMain();
    restoreTestState();
    const requestCountsAtStop = requesters.map(
      (requester) => requester.requestCompletions().length,
    );
    checkFinalEvidence();
    await removeMainDirectory(requestCountsAtStop);
    const summary = `last awaited ${lastAwaited}; last completed ${lastCompleted}; first skipped cleanup ${firstSkippedCleanup ?? "none"}; first interrupted cleanup ${firstInterruptedCleanup ?? "none"}; first failed cleanup ${firstFailedCleanup ?? "none"}; cleanup ${cleanupPhase}`;
    if (!complete || signal.aborted || acquisitionFailed)
      errors.push(
        new Error(`staged queue fixture drain incomplete; ${summary}`),
      );
    signal.removeEventListener("abort", disposeSync);
    signal.removeEventListener("abort", stoppedNotice);
    if (cleanupError !== null) errors.push(cleanupError);
    if (errors.length > 0)
      throw new AggregateError(
        errors,
        `staged queue fixture cleanup incomplete; ${summary}`,
      );
  };
  const finish = (): Promise<void> => {
    if (cleanupPromise !== null) return cleanupPromise;
    cleanupStarted = true;
    const finished = Promise.withResolvers<void>();
    cleanupPromise = finished.promise;
    void tearDown().then(finished.resolve, finished.reject);
    return cleanupPromise;
  };
  onTestFinished(finish);
  try {
    signal.throwIfAborted();
    const session = new DesktopStateTestAuthSession();
    mark("acquire-main");
    main = await acquire(
      DesktopStateTestMain.createWithSession(session),
      (value) => {
        main = value;
      },
      (value) => value.quit(),
    );
    main.setSignedIn("user-a", "user-a@example.com");
    const clock = new ManualSendsClock();
    const mainForWindows = main;
    mark("acquire-ledger");
    ledger = await acquire(
      LandingSendsTestMain.attachWithDraftAccountAndWindows(
        [main.service, main.directory, clock, session],
        (windows) => windows.followAccounts(mainForWindows.admissions),
      ),
      (value) => {
        ledger = value;
      },
      (value) => value.stop(),
    );
    main.attachSavedLandingWindows(ledger.windows, ledger.disk);
    const window = ledger.openWindow("window-1");
    mark("load-images");
    const imageModule = await load(
      import("../../../../../../desktop/src/electron-main/draft-images/draft-image-store"),
    );
    const stateModule = await load(
      import("../../../../../../desktop/src/electron-main/desktop-state/desktop-state-service"),
    );
    const images = new imageModule.DraftImageStore({
      directory: join(main.directory, "draft-images"),
      logger: { info: () => undefined, warn: () => undefined },
      ledger: main.service,
      clock: stateModule.systemDesktopStateClock,
    });
    disposeImages = () => images.dispose();
    mark("load-image-store");
    await wait(images.load());
    mark("acquire-sends");
    sends = await acquire(
      UndeliveredSendsTestMain.attach({
        service: main.service,
        folder: main.directory,
        clock,
        fs: nodeUndeliveredSendsFs,
      }),
      (value) => {
        sends = value;
      },
      (value) => value.close(),
    );
    sends.attachPendingLandingReturn(main.admissions, ledger.windows, images);
    const pendingMain = sends;
    const pendingBridge = pendingMain.bridgeForDocument(
      "window-1",
      window.document,
    );
    const finishPendingReturn =
      pendingBridge.finishLandingReturn?.bind(pendingBridge);
    if (finishPendingReturn === undefined)
      throw new Error("missing pending return IPC");
    expect(finishPendingReturn({ kind: "source-removal-capability" })).toBe(
      "source-removal-v1",
    );
    mark("load-sendsPort");
    const sendsPort = await load(
      import("@/lib/persist/undelivered-sends-port"),
    );
    preMainCloseDisposers.push(() => sendsPort.resetUndeliveredSendsForTests());
    signal.throwIfAborted();
    let beforeRemoval = (): void => undefined;
    let removalReply: unknown;
    const submittedIds: string[] = [];
    const siblingReady = Promise.withResolvers<void>();
    const siblingRelease = Promise.withResolvers<void>();
    releaseBeforeDrain.push(() => siblingRelease.resolve());
    let absenceWhileHeld: unknown;
    let staleConfirmation: unknown;
    sendsPort.installDesktopUndeliveredSends({
      ...pendingBridge,
      async prepareLandingReturn(request) {
        if (!pendingBridge.prepareLandingReturn)
          throw new Error("missing prepare IPC");
        if ("kind" in request && request.kind === "remove-source") {
          submittedIds.push(request.pendingId);
          if (challenge === "press" && submittedIds.length === 1) {
            // The sibling queues behind the originating window and keeps the
            // first reservation until the second press has finished.
            void navigator.locks.request(
              "traycer:pending-sandbox-send:" + request.pendingId,
              async () => {
                siblingReady.resolve();
                await siblingRelease.promise;
              },
            );
          }
          beforeRemoval();
        }
        const result = await pendingBridge.prepareLandingReturn(request);
        if ("kind" in request && request.kind === "remove-source") {
          removalReply = result;
          if (beforeCreate === "uncertain" || challenge === "lost")
            throw new Error("lost removal reply");
        }
        return result;
      },
      finishLandingReturn(request) {
        if (
          typeof scenario === "string" ||
          !("reloadAfterRetirement" in scenario) ||
          request.kind !== "confirm-source"
        )
          return finishPendingReturn(request);
        // Retirement has committed, but the original frame still holds the proof.
        absenceWhileHeld = finishPendingReturn({
          kind: "unclaimed-source-absence",
          pendingId: request.pendingId,
          accountId: request.accountId,
          clearRevision: request.clearRevision,
          expectedRaw: request.expectedRaw,
          writeAdmissionId: request.writeAdmissionId,
        });
        window.document.navigate();
        staleConfirmation = finishPendingReturn(request);
        return staleConfirmation;
      },
    });

    // The test alone loads the hook-free harness after the actual bridge.
    // Its mocks register before it imports the real composer and stores.
    mark("load-harness");
    const harness = await acquire(
      import("./landing-composer-real-actions-harness-core"),
      () => undefined,
      () => undefined,
    );
    const {
      LANDING_SURFACE: SURFACE,
      HOST_ID,
      EMPTY_TERMINAL,
      TYPED,
      sharedComposerMocks,
      typeComposerContent,
      mountComposerWithDraftSurface,
    } = harness;
    mark("load-hostFixtures");
    const hostFixtures = await load(
      import("@traycer-clients/shared/host-client/mock/mock-host-directory"),
    );
    mark("load-manifestRegistry");
    const manifestRegistry = await load(
      import("@traycer-clients/shared/host-transport/negotiated-manifest-registry"),
    );
    mark("load-preferenceModule");
    const preferenceModule = await load(
      import("@/lib/persist/preference-storage"),
    );
    mark("load-landingPort");
    const landingPort = await load(import("@/lib/persist/landing-sends-port"));
    mark("load-projectionModule");
    const projectionModule = await load(
      import("@/lib/windows/per-window-projection-debounce"),
    );
    mark("load-landingStore");
    const landingStore = await load(
      import("@/stores/home/landing-draft-store"),
    );
    mark("load-authStore");
    const authStore = await load(import("@/stores/auth/auth-store"));
    mark("load-runtimeRegistry");
    const runtimeRegistry = await load(
      import("@/stores/home/draft-runtime-registry"),
    );
    mark("load-stageStore");
    const stageStore = await load(
      import("@/stores/composer/staged-sandbox-store"),
    );
    mark("load-hostSelection");
    const hostSelection = await load(
      import("@/stores/host/surface-host-selection-store"),
    );
    mark("load-signInFixture");
    const signInFixture = await load(
      import("@/hooks/environment/__tests__/real-sign-in-binding"),
    );
    mark("load-epicMutationModule");
    const epicMutationModule = await load(
      import("@/hooks/epic/use-epic-create-mutation"),
    );
    mark("load-modelCatalogModule");
    const modelCatalogModule = await load(
      import("@/hooks/harnesses/use-gui-harness-catalog"),
    );
    mark("load-queryModule");
    const queryModule = await load(import("@/lib/query-client"));
    mark("load-queueFixture");
    const queueFixture = await load(
      import("@/hooks/epic/__tests__/queued-epic-create-fixture"),
    );
    mark("load-persist");
    const persist = await load(import("@/lib/persist"));
    const { mockLocalHostEntry } = hostFixtures;
    const { recordNegotiatedHostManifest } = manifestRegistry;
    const {
      bindAccountPreferences,
      boundAccountPreferences,
      installedAccountPreferences,
      openDesktopPreferences,
      subscribeAccountPreferences,
      desktopWriteAdmission,
    } = preferenceModule;
    const { installDesktopLandingSends } = landingPort;
    const { createDesktopPerWindowProjectionBridge } = projectionModule;
    const {
      applyLandingDraftDesktopProjection,
      flushLandingDraftProjection,
      setLandingDraftDesktopProjectionBridge,
      useLandingDraftStore,
    } = landingStore;
    const { useAuthStore } = authStore;
    const { draftRuntimeRegistry } = runtimeRegistry;
    const { readStagedSandbox, useStagedSandboxStore } = stageStore;
    const { useSurfaceHostSelectionStore } = hostSelection;
    const { createRealSignInBinding } = signInFixture;
    const { queryClient } = queryModule;
    const { createQueuedEpicRequesterForIdentity } = queueFixture;
    const { persistKey, STORE_KEYS } = persist;
    const { host } = sharedComposerMocks();
    const previousAuth = useAuthStore.getState();
    const previousPreferenceTarget = boundAccountPreferences();
    detachProjection = () => setLandingDraftDesktopProjectionBridge(null);
    preMainCloseDisposers.push(
      () => bindAccountPreferences(previousPreferenceTarget),
      () => signIn?.dispose(),
      () => useAuthStore.setState(previousAuth, true),
      () => {
        requestQuery?.clear();
        host.composerQueryClient?.clear();
      },
      () => {
        host.binding = null;
        host.placementClient = null;
        host.placementHostId = HOST_ID;
        host.hostlessSource = false;
        host.composerQueryClient = null;
        host.composerHostId = null;
      },
      () => queryClient.clear(),
    );
    cleanupHarness = () => harness.cleanupComposerHarness();
    harness.setupComposerHarness();
    const configureProvider = () => {
      if (challenge === "press") {
        host.providers = host.providers?.map((provider) => ({
          ...provider,
          auth: { ...provider.auth, status: "authenticated" },
          profiles: provider.profiles.map((profile) => ({
            ...profile,
            auth: { ...profile.auth, status: "authenticated" },
          })),
        }));
      }
    };
    configureProvider();
    const activeLedger = ledger;
    const preferenceBridge = main.bridge;
    installDesktopLandingSends(window.landingSends);
    mark("open-preferences");
    await wait(openDesktopPreferences(preferenceBridge));
    const accountInstalled = Promise.withResolvers<void>();
    const unlisten = subscribeAccountPreferences(() => {
      if (installedAccountPreferences() === "user-a")
        accountInstalled.resolve();
    });
    stopObservations.push(unlisten);
    bindAccountPreferences({
      accountId: "user-a",
      legacyEmail: "user-a@example.com",
    });
    if (installedAccountPreferences() === "user-a") accountInstalled.resolve();
    mark("account-install");
    await observe(accountInstalled.promise);
    const readAccountAdmission = () => {
      const current = desktopWriteAdmission();
      if (current === null || current.accountId !== "user-a")
        throw new Error("the test window has no A admission");
      return current;
    };
    const admission = readAccountAdmission();
    mark("bind-landing-account");
    expect(
      await wait(
        ledger.windows.bindLandingAccount(
          "window-1",
          "user-a",
          admission.admissionId,
        ),
      ),
    ).toBe(true);
    const projection = createDesktopPerWindowProjectionBridge({
      update: window.updateWindowState,
    });
    stopProjection = () => projection.dispose();
    flushProjection = () => projection.flush();
    projection.setLandingAdmission(null);
    setLandingDraftDesktopProjectionBridge(projection);
    applyLandingDraftDesktopProjection(window.firstSnapshot());
    projection.setLandingAdmission(
      admission.writeAdmissionId ?? admission.admissionId,
    );
    let lostChecks = 0;
    window.onSnapshot((snapshot) => {
      if (
        (challenge !== "ipc" &&
          challenge !== "unavailable" &&
          challenge !== "retired") ||
        !snapshot.landingDraftsRestored
      )
        return applyLandingDraftDesktopProjection(snapshot);
      const call = window.landingSends.call.bind(window.landingSends);
      const spy = vi
        .spyOn(window.landingSends, "call")
        .mockImplementation((request) => {
          if (
            request.kind === "check-draft" &&
            request.draftId === draftId &&
            challenge === "retired" &&
            lostChecks === 1
          ) {
            lostChecks++;
            return { kind: "draft-checked", delivered: true };
          }
          if (
            request.kind === "check-draft" &&
            (lostChecks === 0 || challenge === "unavailable")
          ) {
            lostChecks++;
            throw new Error("IPC lost");
          }
          return call(request);
        });
      try {
        applyLandingDraftDesktopProjection(snapshot);
      } finally {
        spy.mockRestore();
      }
    });

    mark("acquire-auth");
    signIn = await acquire(
      createRealSignInBinding(),
      (value) => {
        signIn = value;
      },
      (value) => value.dispose(),
    );
    // The real-auth helper intentionally has no local host. The controlled
    // directory and queued requester use the same synthetic local entry.
    const readDialableLocalEntry = () => {
      const { websocketUrl, version } = mockLocalHostEntry;
      if (
        mockLocalHostEntry.kind !== "local" ||
        mockLocalHostEntry.transportDialability !== "dialable" ||
        websocketUrl === null ||
        version === null
      )
        throw new Error("the synthetic local entry is not dialable");
      return {
        ...mockLocalHostEntry,
        kind: "local" as const,
        websocketUrl,
        version,
        transportDialability: "dialable" as const,
      };
    };
    const localEntry = readDialableLocalEntry();
    const { hostId } = localEntry;
    const directory: HostDirectoryFixture = {
      findById: (candidate) => (candidate === hostId ? localEntry : null),
      refresh: () => Promise.resolve([]),
      getLocalHostId: () => hostId,
      onChange: () => ({ dispose: () => undefined }),
    };
    host.binding = { auth: signIn.auth, directory };
    const ownerSpy = vi
      .spyOn(signIn.runnerHost, "readHostOwnership")
      .mockImplementation((_bearer, candidate) => {
        if (candidate !== hostId)
          throw new Error("owner read used a different host");
        const answer: HostOwnershipResult = {
          kind: "ok",
          host: {
            hostId,
            owner: { kind: "user", id: "user-a" },
            kind: "personal",
            sharingGeneration: null,
            environmentId: null,
          },
        };
        return Promise.resolve(answer);
      });
    stopObservations.push(() => ownerSpy.mockRestore());
    host.placementHostId = hostId;
    host.hostlessSource = true;
    recordNegotiatedHostManifest(hostId, {
      "epic.create": { major: 1, minor: 2 },
    });
    const binding = signIn.binding;
    const signedInAuth = signIn.auth;
    preMainCloseDisposers.push(publishHostBinding(binding));
    const mutationLoad = vi.importActual<
      typeof import("@/hooks/epic/use-epic-create-mutation")
    >("@/hooks/epic/use-epic-create-mutation");
    mark("load-actualMutation");
    const actualMutation = await load(mutationLoad);
    const mutationSpy = vi
      .spyOn(epicMutationModule, "useEpicCreateForClient")
      .mockImplementation(actualMutation.useEpicCreateForClient);
    testSpies.push(() => mutationSpy.mockRestore());
    const originalModels = modelCatalogModule.useGuiHarnessModelsQueryForClient;
    const modelsSpy = vi
      .spyOn(modelCatalogModule, "useGuiHarnessModelsQueryForClient")
      .mockImplementation((client, harnessId, cwd, activity) => ({
        ...originalModels(client, harnessId, cwd, activity),
        entryHash: JSON.stringify([
          client?.getActiveHostId() ?? null,
          harnessId,
          cwd,
          activity.profileId,
        ]),
      }));
    testSpies.push(() => modelsSpy.mockRestore());
    const previousRunnerHost = Object.getOwnPropertyDescriptor(
      globalThis,
      "runnerHost",
    );
    if (previousRunnerHost !== undefined)
      throw new Error("desktop window global already installed");
    Reflect.set(globalThis, "runnerHost", {
      windows: { windowId: "window-1" },
    });
    preMainCloseDisposers.push(() => {
      Reflect.deleteProperty(globalThis, "runnerHost");
    });
    // The desktop renderer has Web Locks and jsdom does not. The send's
    // reservation is granted as the API grants it: after the request returns.
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    const locks = new Map<string, Promise<void>>();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (
          name: string,
          options: LockOptions | (() => Promise<void>),
          callback: (() => Promise<void>) | undefined,
        ) => {
          const grant = typeof options === "function" ? options : callback;
          const done = (locks.get(name) ?? Promise.resolve()).then(grant);
          locks.set(name, done);
          return done;
        },
      },
    });
    testSpies.push(() => {
      if (originalLocks === undefined)
        Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", originalLocks);
    });
    const imagePartition = await load(
      import("@/lib/composer/landing-image-store"),
    );
    expect(imagePartition.landingImagePartition()).toBe("window-1");
    const tabs = await load(import("@/stores/tabs/store"));
    const coordinator = await load(
      import("@/stores/tabs/tab-command-coordinator"),
    );
    const pendingStore = await load(
      import("@/stores/sandboxes/pending-sandbox-send-store"),
    );
    const actionsModule = await load(
      import("@/components/home/hooks/use-landing-composer-actions"),
    );
    const actualActions = actionsModule.useLandingComposerActions;
    let actionCalls = 0;
    let actionObservation: { desktop: boolean; handCalled: boolean } | null =
      null;
    let submitCalls = 0;
    const { presses, launches } = PRESSES[outcome];
    let submittedPromise: Promise<unknown> | null = null;
    type SubmitTerminal =
      | { readonly kind: "resolved"; readonly value: unknown }
      | { readonly kind: "rejected"; readonly error: unknown }
      | { readonly kind: "threw"; readonly error: unknown };
    let submitTerminal = Promise.withResolvers<SubmitTerminal>();
    host.observeSubmit = (observation) => {
      submitCalls += 1;
      if (
        submitCalls > presses + Number(challenge === "press") ||
        cleanupStarted
      )
        duplicateActivity = true;
      if (observation.kind === "threw") {
        submitTerminal.resolve({ kind: "threw", error: observation.error });
      } else if (observation.value instanceof Promise) {
        const submitted: Promise<unknown> = observation.value;
        submittedPromise = submitted;
        const settled = submitted.then(
          (value) => ({ kind: "resolved" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
        unfinished.push(settled);
        void settled.then((value) => submitTerminal.resolve(value));
      } else {
        submitTerminal.resolve({
          kind: "resolved",
          value: observation.value,
        });
      }
    };
    testSpies.push(() => {
      host.observeSubmit = null;
    });
    // The staged launch: main removes the source, then the task is created.
    let launch = Promise.withResolvers<void>();
    // The first press's owner read and the second press's admission, held.
    const ownerHeld = Promise.withResolvers<void>();
    const releaseOwner = Promise.withResolvers<void>();
    const admissionHeld = Promise.withResolvers<void>();
    const releaseAdmission = Promise.withResolvers<void>();
    let ownerReadsForCreate = 0;
    let admissions = 0;
    const holdSupersededPresses = (
      actions: LandingComposerActions,
    ): Partial<LandingComposerActions> => {
      if (outcome !== "afterSupersededPress") return {};
      return {
        resolveOwnerForCreate: (owner) => {
          ownerReadsForCreate += 1;
          const resolved = actions.resolveOwnerForCreate(owner);
          if (ownerReadsForCreate > 1) return resolved;
          releaseBeforeDrain.push(() =>
            releaseOwner.reject(
              new Error("Owner read cancelled during teardown"),
            ),
          );
          ownerHeld.resolve();
          return releaseOwner.promise.then(() => resolved);
        },
        admitIntroDraft: (sendingDraftId, sandbox) => {
          admissions += 1;
          const admitted = actions.admitIntroDraft(sendingDraftId, sandbox);
          if (admissions !== 2) return admitted;
          releaseBeforeDrain.push(() =>
            releaseAdmission.reject(
              new Error("Admission cancelled during teardown"),
            ),
          );
          admissionHeld.resolve();
          return releaseAdmission.promise.then(() => admitted);
        },
      };
    };
    const actionSpy = vi
      .spyOn(actionsModule, "useLandingComposerActions")
      .mockImplementation((target) => {
        const actions = actualActions(target);
        return {
          ...actions,
          ...holdSupersededPresses(actions),
          startTaskOnStagedSandbox: (args) => {
            let handCalled = false;
            const result = actions.startTaskOnStagedSandbox({
              ...args,
              hand: (id, taskHostId) => {
                handCalled = true;
                return args.hand(id, taskHostId);
              },
            });
            actionCalls += 1;
            if (
              actionCalls > presses + Number(challenge === "press") ||
              cleanupStarted
            )
              duplicateActivity = true;
            actionObservation = {
              desktop: args.stagedDesktop === true,
              handCalled,
            };
            if (result instanceof Promise) {
              unfinished.push(result);
              launch.resolve(result);
            }
            return result;
          },
        };
      });
    testSpies.push(() => actionSpy.mockRestore());
    queue = createQueuedEpicRequesterForIdentity({
      hostId,
      userId: "user-a",
      retryPolicy: null,
    });
    const requester = queue;
    requesters.push(requester);
    const stopRequests = requester.onRequest((request) => {
      if (cleanupStarted) duplicateActivity = true;
      unfinished.push(
        request.completion.then(
          () => undefined,
          () => undefined,
        ),
      );
    });
    stopObservations.push(stopRequests);
    host.placementClient = requester.requester;
    host.hostlessSource = false;
    const draftId = useLandingDraftStore.getState().createDraft(EMPTY_TERMINAL);
    // A refused send main kept, while it rests in this window.
    const resting: { key: string | null } = { key: null };
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, TYPED, { from: 1, to: 1 });
    coordinator.tabCommandCoordinator.installSourceReconciliation();
    tabs.useTabsStore
      .getState()
      .setStripOrder([{ kind: "draft", id: draftId }]);
    expect(tabs.useTabsStore.getState().stripOrder).toContainEqual({
      kind: "draft",
      id: draftId,
    });
    useSurfaceHostSelectionStore.getState().setSelection(SURFACE, hostId);
    useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { phase: "creating", sendTaken: false });
    const pendingName = persistKey(STORE_KEYS.pendingSandboxSend);
    const stageName = persistKey(STORE_KEYS.stagedSandboxSend);
    expect(sendsPort.desktopUndeliveredSends()).toBe(true);
    sendsPort.requireUndeliveredSendsLoaded(pendingName);
    sendsPort.requireUndeliveredSendsLoaded(stageName);
    const pendingBefore = {
      ...pendingStore.usePendingSandboxSendStore.getState().sends,
    };
    const mainPendingBefore = sendsPort.listUndeliveredSends(pendingName);
    const mainStagesBefore = sendsPort.listUndeliveredSends(stageName);
    view = mountComposerWithDraftSurface(draftId, null, binding);
    requestQuery = host.composerQueryClient;
    typeComposerContent();
    act(() => draftRuntimeRegistry.flush(draftId));
    mark("project-typed-source");
    await wait(flushLandingDraftProjection());
    const saved = activeLedger.windows
      .get("window-1")
      .landingDrafts.find((draft) => draft.id === draftId);
    expect(saved?.content).toEqual(TYPED);
    const prepareRefusal = async (): Promise<void> => {
      if (beforeCreate === null) return;
      tabs.useTabsStore.getState().focusRef({ kind: "draft", id: draftId });
      if (beforeCreate !== "kept") return;
      // Another open window prevents removal after the source tab is replaced.
      if (saved === undefined) throw new Error("missing source draft");
      const sibling = activeLedger.openWindow("window-2");
      expect(
        mainForWindows.admissions.bind(
          "window-2",
          admission.admissionId,
          "user-a",
          0,
        ),
      ).toBe(true);
      expect(
        await wait(
          activeLedger.windows.bindLandingAccount(
            "window-2",
            "user-a",
            admission.admissionId,
          ),
        ),
      ).toBe(true);
      await wait(
        sibling.updateWindowState({
          landingAdmissionId:
            admission.writeAdmissionId ?? admission.admissionId,
          landingDraftEdits: [
            { kind: "create", draft: saved, clearRevision: 0 },
          ],
        }),
      );
      expect(sibling.firstSnapshot().landingDrafts).toContainEqual(saved);
    };
    await prepareRefusal();
    const prepareSplit = () => {
      if (
        challenge !== "split" &&
        challenge !== "peer" &&
        challenge !== "unavailable"
      )
        return null;
      const peer = {
        kind: "draft" as const,
        id: useLandingDraftStore.getState().createDraft(EMPTY_TERMINAL),
      };
      const source = { kind: "draft" as const, id: draftId };
      const otherFocused = challenge === "peer" || challenge === "unavailable";
      const left = otherFocused ? peer : source;
      const right = otherFocused ? source : peer;
      const side = otherFocused ? "right" : "left";
      const pair = {
        kind: "split",
        id: "pair",
        left: { kind: "tab", ref: left },
        right: { kind: "tab", ref: right },
        focusedSide: side,
        routeBackingSide: side,
        leftRatio: 0.4,
      } as const;
      tabs.useTabsStore.setState({
        items: [pair],
        activeItemId: pair.id,
        stripOrder: [left, right],
      });
      useLandingDraftStore.getState().setActiveDraft(draftId);
      if (otherFocused) {
        beforeRemoval = () => {
          coordinator.tabCommandCoordinator.activateTab({
            kind: "ref",
            ref: peer,
          });
          useLandingDraftStore.getState().setActiveDraft(peer.id);
        };
      }
      return {
        ...pair,
        focusedSide: "left",
        routeBackingSide: "left",
      } as const;
    };
    const expectedPair = prepareSplit();
    const expectReturnedLayout = () => {
      const layout = tabs.useTabsStore.getState();
      if (expectedPair !== null) {
        expect(layout.items).toEqual([expectedPair]);
        expect(layout.activeItemId).toBe(expectedPair.id);
      } else {
        expect(layout.stripOrder).toEqual([{ kind: "draft", id: draftId }]);
      }
      expect(useLandingDraftStore.getState().activeDraftId).toBe(
        expectedPair?.left.ref.id ?? draftId,
      );
    };
    const ready = waitFor(
      () => {
        const button = screen.getByRole("button", { name: "Submit landing" });
        if (!(button instanceof HTMLButtonElement) || button.disabled)
          throw new Error("composer not ready");
        expect(host.composerHostId).toBe(hostId);
      },
      { timeout: 15_000 },
    );
    mark("composer-ready");
    await wait(ready);
    const requireReadyStage = (): void => {
      const ready = readStagedSandbox(SURFACE);
      if (ready === null || ready.sendTaken)
        throw new Error("the source stage is not ready");
    };
    /** The refused send was taken back from main, and its stage came back to the composer, which says so. */
    const expectWithdrawn = (stageAtPress: StagedSandbox | null): void => {
      expect(screen.getByTestId("composer-host-notice").textContent).toContain(
        "Message not sent. Try again.",
      );
      expect(readStagedSandbox(SURFACE)).toBe(stageAtPress);
      expect(
        Object.keys(
          pendingStore.usePendingSandboxSendStore.getState().sends,
        ).filter((id) => !Object.hasOwn(pendingBefore, id)),
      ).toEqual([]);
      const withdrawn = Object.entries(
        sendsPort.listUndeliveredSends(pendingName).entries,
      ).filter(
        ([key]) =>
          key !== pendingName && !Object.hasOwn(mainPendingBefore.entries, key),
      );
      expect(withdrawn.map(([, value]) => value)).toEqual(["null"]);
    };
    /**
     * Main kept the refused send with its stage. A reload reads both again,
     * and the window, owning the send as its driver does, finds its source
     * draft still here and drops it: main's copy is tombstoned, and the
     * composer stages the send's sandbox again with its create key.
     */
    const dropKeptRecord = async (
      stageAtPress: StagedSandbox | null,
    ): Promise<void> => {
      const kept = Object.keys(
        pendingStore.usePendingSandboxSendStore.getState().sends,
      ).filter((id) => !Object.hasOwn(pendingBefore, id));
      expect(kept).toHaveLength(1);
      const [keptId] = kept;
      const keptKey = recordMapStorageKey(pendingName, keptId);
      const keptSurface = pendingStore.pendingSendSurfaceKey(keptId);
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();
      mark("reload-kept-send");
      await wait(
        Promise.all([
          pendingStore.usePendingSandboxSendStore.persist.rehydrate(),
          stageStore.useStagedSandboxStore.persist.rehydrate(),
        ]),
      );
      const reloaded = pendingStore.readPendingSandboxSend(keptId);
      if (reloaded === null) throw new Error("the reload lost the kept send");
      expect(sendsPort.listUndeliveredSends(pendingName).entries[keptKey]).toBe(
        pendingStore.pendingSandboxSendRecordText(reloaded),
      );
      const keptStage = readStagedSandbox(keptSurface);
      if (keptStage === null || keptStage.clientRequestId === null)
        throw new Error("the reload lost the kept stage's create key");
      mark("load-reconciliation");
      const sendModule = await load(
        import("@/lib/sandboxes/pending-sandbox-send"),
      );
      const driverModule = await load(
        import("@/components/sandboxes/pending-sandbox-sends"),
      );
      const runtimeModule = await load(import("@/lib/host/runtime"));
      const owned = pendingStore.readPendingSandboxSend(keptId);
      if (owned === null) throw new Error("the reload lost the kept send");
      expect(sendModule.markedSourceStillPresent(owned)).toBe(true);
      if (requestQuery === null) throw new Error("no composer query client");
      // The app's own driver finds the kept send and drops it.
      mark("drop-kept-send");
      const driver = render(
        <QueryClientProvider client={requestQuery}>
          <runtimeModule.HostRuntimeContext.Provider value={binding}>
            <driverModule.PendingSandboxSendsDriver />
          </runtimeModule.HostRuntimeContext.Provider>
        </QueryClientProvider>,
      );
      testSpies.push(() => driver.unmount());
      await wait(
        waitFor(() => {
          expect(
            sendsPort.listUndeliveredSends(pendingName).entries[keptKey],
          ).toBe("null");
        }),
      );
      expect(sendsPort.listUndeliveredSends(pendingName).entries[keptKey]).toBe(
        "null",
      );
      expect(pendingStore.readPendingSandboxSend(keptId)).toBeNull();
      expect(readStagedSandbox(keptSurface)).toBeNull();
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        target: stageAtPress?.target,
        clientRequestId: keptStage.clientRequestId,
        sendTaken: false,
      });
    };
    /**
     * Main kept the refused send, and a reload reads it again. The window
     * holds it as its driver does, before the driver's own pass reaches
     * it, and the person picks the sandbox again.
     */
    const holdRestingRecord = async (): Promise<void> => {
      const kept = Object.keys(
        pendingStore.usePendingSandboxSendStore.getState().sends,
      ).filter((id) => !Object.hasOwn(pendingBefore, id));
      expect(kept).toHaveLength(1);
      const [keptId] = kept;
      mark("reload-resting-send");
      await wait(
        Promise.all([
          pendingStore.usePendingSandboxSendStore.persist.rehydrate(),
          stageStore.useStagedSandboxStore.persist.rehydrate(),
        ]),
      );
      expect(pendingStore.readPendingSandboxSend(keptId)).not.toBeNull();
      const ownership = await load(
        import("@/lib/sandboxes/pending-sandbox-send-ownership"),
      );
      const held = ownership.holdPendingSandboxSendOwnership(keptId);
      testSpies.push(held.release);
      mark("hold-resting-send");
      expect(await wait(held.ready)).toBe(true);
      resting.key = recordMapStorageKey(pendingName, keptId);
      act(() => {
        useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { phase: "creating", sendTaken: false });
      });
    };
    /** Delete the draft while its send rests: the send goes with it, and nothing gives the message back. */
    const deleteResting = async (): Promise<void> => {
      const restingKey = resting.key;
      if (restingKey === null) throw new Error("no send rests");
      const inventory = await load(
        import("@/lib/drafts/draft-inventory-actions"),
      );
      const row = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      if (row === undefined)
        throw new Error("the draft left before its delete");
      let deleted = false;
      act(() => {
        deleted = inventory.deleteLandingDraftRow(row, null, null).deleted;
      });
      expect(deleted).toBe(true);
      expect(
        sendsPort.listUndeliveredSends(pendingName).entries[restingKey],
      ).toBe("null");
      expect(
        Object.keys(
          pendingStore.usePendingSandboxSendStore.getState().sends,
        ).filter((id) => !Object.hasOwn(pendingBefore, id)),
      ).toEqual([]);
      mark("project-deleted-draft");
      await wait(flushLandingDraftProjection());
      const typed = (draft: { readonly content: unknown }): boolean =>
        isDeepStrictEqual(draft.content, TYPED);
      expect(useLandingDraftStore.getState().drafts.some(typed)).toBe(false);
      expect(
        activeLedger.windows.get("window-1").landingDrafts.some(typed),
      ).toBe(false);
    };
    /**
     * Main refuses the published send's stage key, so the first press
     * creates nothing and the draft keeps the message. Unless `kept` is
     * `withdrawn`, main also refuses the handoff's own withdrawal, and the
     * kept send is dropped by the driver or left resting.
     */
    const pressRefused = async (
      kept: "withdrawn" | "driver" | "resting",
    ): Promise<void> => {
      const keySaved = stageStore.stagedCreateKeySaved;
      let refusedChecks = 0;
      const keySpy = vi
        .spyOn(stageStore, "stagedCreateKeySaved")
        .mockImplementation((surfaceKey, clientRequestId) => {
          if (refusedChecks > 0) return keySaved(surfaceKey, clientRequestId);
          refusedChecks += 1;
          return false;
        });
      testSpies.push(() => keySpy.mockRestore());
      const writeSends = sendsPort.writeUndeliveredSends;
      const pendingRecords = recordMapStoragePrefix(pendingName);
      let conflicts = kept === "withdrawn" ? 0 : 1;
      const writeSpy = vi
        .spyOn(sendsPort, "writeUndeliveredSends")
        .mockImplementation((writes, revision) => {
          const withdrawal = writes.some(
            (write) =>
              write.kind === "put" &&
              write.value === "null" &&
              write.key.startsWith(pendingRecords),
          );
          if (!withdrawal || conflicts === 0)
            return writeSends(writes, revision);
          conflicts -= 1;
          return {
            kind: "written",
            revision,
            outcomes: writes.map(() => "conflict" as const),
          };
        });
      testSpies.push(() => writeSpy.mockRestore());
      requireReadyStage();
      const stageAtPress = readStagedSandbox(SURFACE);
      fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
      mark("observe-refused-submit-terminal");
      const refusedTerminal = await observe(submitTerminal.promise);
      expect(refusedTerminal).toEqual({ kind: "resolved", value: false });
      expect(refusedChecks).toBe(1);
      expect(conflicts).toBe(0);
      keySpy.mockRestore();
      writeSpy.mockRestore();
      if (kept === "driver") await dropKeptRecord(stageAtPress);
      else if (kept === "resting") await holdRestingRecord();
      else expectWithdrawn(stageAtPress);
      expect(activeLedger.windows.get("window-1").landingDrafts).toContainEqual(
        expect.objectContaining({ id: draftId, content: TYPED }),
      );
      expect(
        requester
          .requestCompletions()
          .filter(({ method }) => method === "epic.create"),
      ).toEqual([]);
      submitTerminal = Promise.withResolvers<SubmitTerminal>();
      mark("composer-ready-again");
      await wait(
        waitFor(
          () => {
            const button = screen.getByRole("button", {
              name: "Submit landing",
            });
            if (!(button instanceof HTMLButtonElement) || button.disabled)
              throw new Error("composer not ready again");
          },
          { timeout: 15_000 },
        ),
      );
    };
    /** Press, change the pick while that press holds its staged attempt, press again. */
    const pressThenSupersede = async (): Promise<void> => {
      requireReadyStage();
      fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
      mark("hold-first-owner-read");
      await wait(ownerHeld.promise);
      // A pick changed after the first press supersedes it; the second
      // press, made while the first still holds the staged attempt,
      // carries the new pick.
      const toolbar = host.toolbar;
      if (toolbar === null) throw new Error("the composer has no toolbar");
      const picked = toolbar.getState().values.permission;
      act(() =>
        toolbar
          .getState()
          .setPermission(picked === "auto" ? "full_access" : "auto"),
      );
      fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
      mark("hold-second-admission");
      await wait(admissionHeld.promise);
      releaseOwner.resolve();
      mark("observe-superseded-submit-terminal");
      const supersededTerminal = await observe(submitTerminal.promise);
      expect(supersededTerminal).toEqual({ kind: "resolved", value: false });
      expect(actionCalls).toBe(0);
      submitTerminal = Promise.withResolvers<SubmitTerminal>();
      releaseAdmission.resolve();
    };
    await {
      accepted: () => Promise.resolve(),
      acceptedThenDriven: () => Promise.resolve(),
      acceptedThenCancelled: () => Promise.resolve(),
      cancelledWhileCreating: () => Promise.resolve(),
      afterRefusedHand: () => pressRefused("withdrawn"),
      afterKeptRecord: () => pressRefused("driver"),
      restingThenSent: () => pressRefused("resting"),
      restingThenDeleted: async () => {
        await pressRefused("resting");
        await deleteResting();
      },
      afterSupersededPress: () => Promise.resolve(),
      refused: () => Promise.resolve(),
      unknownAbsent: () => Promise.resolve(),
    }[outcome]();
    const pressAgain = async (): Promise<void> => {
      if (outcome === "afterSupersededPress") await pressThenSupersede();
      else {
        requireReadyStage();
        fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
      }
    };
    // Teardown runs when the test finishes.
    if (outcome === "restingThenDeleted") return;
    const { toast } = await load(import("sonner"));
    const failureToast = vi.spyOn(toast, "error");
    testSpies.push(() => failureToast.mockRestore());
    await pressAgain();
    mark("observe-submit-terminal");
    const terminal = await observe(submitTerminal.promise);
    expect(submitCalls).toBe(presses);
    if (terminal.kind !== "resolved")
      throw new Error(`staged gesture ${terminal.kind}`, {
        cause: terminal.error,
      });
    expect(terminal.value).toBe(true);
    expect(submittedPromise).not.toBeNull();
    expect(actionCalls).toBe(launches);
    expect(actionObservation).toEqual({ desktop: true, handCalled: true });

    const issuedKey = async () => {
      // A definite refusal can finish in main before submit resolves.
      if (beforeCreate === "kept") await wait(launch.promise);
      const pendingIds =
        beforeCreate === "kept"
          ? submittedIds
          : Object.keys(
              pendingStore.usePendingSandboxSendStore.getState().sends,
            ).filter((id) => !Object.hasOwn(pendingBefore, id));
      expect(pendingIds).toHaveLength(1);
      const [pendingId] = pendingIds;
      const pendingKey = recordMapStorageKey(pendingName, pendingId);
      expect(Object.hasOwn(mainPendingBefore.entries, pendingKey)).toBe(false);
      expect(
        sendsPort.listUndeliveredSends(pendingName).entries[pendingKey],
      ).toBeDefined();
      if (beforeCreate !== "kept") {
        expect(sendsPort.listUndeliveredSends(stageName)).not.toEqual(
          mainStagesBefore,
        );
        expect(readStagedSandbox(SURFACE)).toBeNull();
      }

      return { pendingId, pendingKey };
    };
    const { pendingId, pendingKey } = await issuedKey();

    const checkSecondPress = async (): Promise<void> => {
      await wait(siblingReady.promise);
      view?.unmount();
      await act(async () => {
        await pendingStore.usePendingSandboxSendStore.persist.rehydrate();
      });
      expect(pendingStore.readPendingSandboxSend(pendingId)).toBeNull();
      view = mountComposerWithDraftSurface(draftId, null, binding);
      act(() => host.installEditor?.());
      const button = screen.getByRole<HTMLButtonElement>("button", {
        name: "Submit landing",
      });
      await wait(waitFor(() => expect(button.disabled).toBe(false)));
      expect(readStagedSandbox(SURFACE)?.target).toEqual(NEW_STAGE);
      submitTerminal = Promise.withResolvers<SubmitTerminal>();
      launch = Promise.withResolvers<void>();
      fireEvent.click(button);
      expect(await observe(submitTerminal.promise)).toEqual({
        kind: "resolved",
        value: true,
      });
      expect(actionCalls).toBe(2);
      await wait(launch.promise);
      expect(submittedIds).toHaveLength(2);
      expect(submittedIds[1]).not.toBe(pendingId);
      expect(
        sendsPort.listUndeliveredSends(pendingName).entries[
          recordMapStorageKey(pendingName, submittedIds[1])
        ],
      ).toBe("null");
      expect(requester.sockets()).toHaveLength(0);
      expect(removalReply).toEqual({ kind: "source-kept" });
      const { supersedeReturnedSandbox } = await load(
        import("@/lib/sandboxes/returned-sandbox"),
      );
      const alternate = { ...NEW_STAGE, name: "other-work" };
      act(() => {
        supersedeReturnedSandbox(SURFACE);
        useStagedSandboxStore.getState().stage(SURFACE, alternate);
      });
      await act(async () => {
        await projection.flush();
        await pendingStore.usePendingSandboxSendStore.persist.rehydrate();
      });
      expect(
        activeLedger.windows
          .get("window-1")
          .landingDrafts.find((row) => row.id === draftId)?.returnedSandbox,
      ).toBeUndefined();
      expect(readStagedSandbox(SURFACE)?.target).toEqual(alternate);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((row) => row.id === draftId),
      ).toMatchObject({ content: TYPED, returnedSandbox: null });
    };

    const expectUnissued = async (): Promise<void> => {
      await wait(launch.promise);
      expect(
        requester
          .requestCompletions()
          .filter(({ method }) => method === "epic.create"),
      ).toEqual([]);
      expect(requester.sockets()).toHaveLength(0);
      const source = activeLedger.windows
        .get("window-1")
        .landingDrafts.find((row) => row.id === draftId);
      const state = useLandingDraftStore.getState();
      if (beforeCreate === "kept") {
        expect(removalReply).toEqual({ kind: "source-kept" });
        expect(source).toMatchObject({
          ...saved,
          returnedSandbox: { target: NEW_STAGE, userId: "user-a" },
        });
        expect(
          sendsPort.listUndeliveredSends(pendingName).entries[pendingKey],
        ).toBe("null");
        if (challenge === "retired" || challenge === "unavailable") {
          expect(lostChecks).toBe(2);
          expect(tabs.useTabsStore.getState().stripOrder).toEqual(
            expectedPair ? [expectedPair.left.ref] : [],
          );
          expect(state.drafts.some((row) => row.id === draftId)).toBe(false);
          const titles = toast
            .getToasts()
            .map((item) => ("title" in item ? item.title : null));
          expect(titles).not.toContain(
            "Your message wasn't sent. It's saved in your drafts.",
          );
          if (challenge === "retired") {
            expect(failureToast).toHaveBeenCalledOnce();
            expect(failureToast).toHaveBeenCalledWith(
              "This draft is no longer available.",
            );
            return;
          }
          expect(failureToast).toHaveBeenCalledOnce();
          expect(failureToast).toHaveBeenCalledWith(
            "Your message wasn't sent. Reopen this window and check Drafts.",
          );
          return;
        }
        if (challenge === "ipc") expect(lostChecks).toBe(1);
        expect(state.drafts.filter((row) => row.id === draftId)).toEqual([
          expect.objectContaining({ content: TYPED }),
        ]);
        expectReturnedLayout();
        expect(failureToast).not.toHaveBeenCalled();
      } else {
        expect(removalReply).toMatchObject({ kind: "source-removed" });
        expect(source).toBeUndefined();
        expect(state.drafts.some((row) => row.id === draftId)).toBe(false);
        expect(
          JSON.parse(
            sendsPort.listUndeliveredSends(pendingName).entries[pendingKey],
          ),
        ).toMatchObject({
          content: TYPED,
          epicConfirmed: false,
          dispatch: null,
        });
        expect(failureToast).toHaveBeenCalledWith(
          "Your message wasn't sent. It's waiting in this app. Check Drafts before sending again.",
        );
      }
      if (challenge === "press") return checkSecondPress();
      const driven = await mountDriver(() =>
        Promise.resolve({ kind: "unauthorized" }),
      );
      mark("reconcile-unissued-send");
      await wait(
        waitFor(() => {
          expect(
            pendingStore.usePendingSandboxSendStore.getState().sends[pendingId],
          ).toBeUndefined();
          expect(
            useLandingDraftStore
              .getState()
              .drafts.filter((row) => isDeepStrictEqual(row.content, TYPED)),
          ).toHaveLength(1);
        }),
      );
      expect(driven.calls()).toBe(0);
      expect(requester.sockets()).toHaveLength(0);
      if (beforeCreate === "kept") {
        expectReturnedLayout();
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find((row) => row.id === draftId)?.returnedSandbox?.target,
        ).toEqual(NEW_STAGE);
      }
    };
    if (beforeCreate !== null) {
      await expectUnissued();
      return;
    }

    // Main removes the source, then exactly one create goes to the host.
    mark("observe-create");
    const create = await wait(requester.nextRequest("epic.create"));
    const socket = await wait(requester.nextSocket());
    const completion = create.completion.then(
      (value) => ({ kind: "resolved" as const, value }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    mark("open-create-socket");
    await wait(queueFixture.writeOpen(socket));
    const nextFrame = socket.nextSend();
    socket.fireMessage(queueFixture.acceptedCreateOpenAck());
    mark("observe-create-frame");
    const readCreateFrame = async () => {
      const sent = await wait(nextFrame);
      if (sent.kind !== "request" || sent.method !== "epic.create")
        throw new Error("the staged create did not reach the host");
      return sent;
    };
    const frame = await readCreateFrame();
    const { epicId } =
      pendingStore.usePendingSandboxSendStore.getState().sends[pendingId];
    // Cancel, as the sending row's Cancel runs it: main takes the record back.
    const cancelWhileCreating = async (): Promise<void> => {
      const sendModule = await load(
        import("@/lib/sandboxes/pending-sandbox-send"),
      );
      mark("cancel-while-creating");
      expect(
        await wait(
          sendModule.returnMarkedPendingSandboxSend(
            pendingId,
            { ended: null },
            () => true,
          ),
        ),
      ).toBe(true);
    };
    await {
      accepted: () => Promise.resolve(),
      acceptedThenDriven: () => Promise.resolve(),
      acceptedThenCancelled: () => Promise.resolve(),
      cancelledWhileCreating: cancelWhileCreating,
      afterRefusedHand: () => Promise.resolve(),
      afterSupersededPress: () => Promise.resolve(),
      afterKeptRecord: () => Promise.resolve(),
      restingThenSent: () => Promise.resolve(),
      restingThenDeleted: () => Promise.resolve(),
      refused: () => Promise.resolve(),
      unknownAbsent: () => Promise.resolve(),
    }[outcome]();
    answerCreate(
      CREATE_ANSWERS[outcome],
      (answer) =>
        socket.fireMessage({
          kind: "response",
          requestId: frame.requestId,
          method: frame.method,
          schemaVersion: frame.schemaVersion,
          ...answer,
        }),
      () => socket.drop(),
    );
    mark("observe-create-completion");
    expect((await wait(completion)).kind).toBe(CREATE_COMPLETIONS[outcome]);
    // The task lookup proves the dropped create made no task.
    const serveAbsentLookup = async (): Promise<void> => {
      mark("observe-task-lookup");
      const lookup = await wait(requester.nextRequest("epic.getTaskContexts"));
      // The first create has no answer. Its pending ID is still the only
      // copy and a renderer refresh cannot make the original draft sendable.
      expect(submittedIds).toEqual([pendingId]);
      expect(
        pendingStore.readPendingSandboxSend(pendingId)?.epicConfirmed,
      ).toBe(false);
      expect(
        activeLedger.windows
          .get("window-1")
          .landingDrafts.some((d) => d.id === draftId),
      ).toBe(false);
      expect(
        useLandingDraftStore.getState().drafts.some((d) => d.id === draftId),
      ).toBe(false);
      expect(
        requester
          .requestCompletions()
          .filter((r) => r.method === "epic.create"),
      ).toHaveLength(1);
      const lookupSocket = await wait(requester.nextSocket());
      await wait(queueFixture.writeOpen(lookupSocket));
      const lookupFrame = lookupSocket.nextSend();
      lookupSocket.fireMessage(queueFixture.acceptedCreateOpenAck());
      const sent = await wait(lookupFrame);
      if (sent.kind !== "request")
        throw new Error("the task lookup did not reach the host");
      lookupSocket.fireMessage({
        kind: "response",
        requestId: sent.requestId,
        method: sent.method,
        schemaVersion: sent.schemaVersion,
        result: { tasks: { [epicId]: { status: "confirmed-absent" } } },
        error: null,
      });
      await wait(lookup.completion);
    };
    await {
      accepted: () => Promise.resolve(),
      acceptedThenDriven: () => Promise.resolve(),
      acceptedThenCancelled: () => Promise.resolve(),
      cancelledWhileCreating: () => Promise.resolve(),
      afterRefusedHand: () => Promise.resolve(),
      afterSupersededPress: () => Promise.resolve(),
      afterKeptRecord: () => Promise.resolve(),
      restingThenSent: () => Promise.resolve(),
      restingThenDeleted: () => Promise.resolve(),
      refused: () => Promise.resolve(),
      unknownAbsent: serveAbsentLookup,
    }[outcome]();
    mark("observe-launch");
    await wait(launch.promise);
    const expectAccepted = (): void => {
      expect(
        activeLedger.windows
          .get("window-1")
          .landingDrafts.find((draft) => draft.id === draftId),
      ).toBeUndefined();
      const stored =
        sendsPort.listUndeliveredSends(pendingName).entries[pendingKey];
      // Main's record names the host the task was created on.
      expect(JSON.parse(stored)).toMatchObject({
        taskHostId: hostId,
        sourceMirrorHostId: null,
      });
    };
    // The host refused the create: no task holds the message, so it
    // comes back to Drafts and the pending row goes.
    const expectReturned = (): Promise<void> =>
      wait(
        waitFor(() => {
          expect(
            useLandingDraftStore
              .getState()
              .drafts.some((draft) => isDeepStrictEqual(draft.content, TYPED)),
          ).toBe(true);
          expect(
            sendsPort.listUndeliveredSends(pendingName).entries[pendingKey],
          ).toBe("null");
        }),
      );
    await {
      accepted: expectAccepted,
      acceptedThenDriven: expectAccepted,
      acceptedThenCancelled: expectAccepted,
      cancelledWhileCreating: async () => {
        await expectReturned();
        expect(failureToast).not.toHaveBeenCalled();
      },
      afterRefusedHand: expectAccepted,
      afterSupersededPress: expectAccepted,
      afterKeptRecord: expectAccepted,
      // The send that rested for this draft went before the new one.
      restingThenSent: () => {
        expectAccepted();
        expect(
          sendsPort.listUndeliveredSends(pendingName).entries[
            resting.key ?? ""
          ],
        ).toBe("null");
      },
      restingThenDeleted: expectAccepted,
      refused: expectReturned,
      unknownAbsent: expectReturned,
    }[outcome]();
    expect(
      requester
        .requestCompletions()
        .filter(({ method }) => method === "epic.create"),
    ).toHaveLength(1);
    expect(
      requester
        .sockets()
        .flatMap(({ sentFrames }) =>
          sentFrames.filter(
            (sent) => sent.kind === "request" && sent.method === "epic.create",
          ),
        ),
    ).toHaveLength(1);
    /** Mount the app's driver over the record the real landing wrote to the real main. */
    async function mountDriver(
      create: () => Promise<SandboxCreateFetchResult>,
    ): Promise<{
      readonly created: Promise<void>;
      readonly calls: () => number;
    }> {
      const drivers = await load(
        import("@/components/sandboxes/pending-sandbox-sends"),
      );
      const runtime = await load(import("@/lib/host/runtime"));
      const created = Promise.withResolvers<void>();
      const createSpy = vi
        .spyOn(signedInAuth, "createSandbox")
        .mockImplementation(() => {
          created.resolve();
          return create();
        });
      testSpies.push(() => createSpy.mockRestore());
      const driverQuery = requestQuery;
      if (driverQuery === null) throw new Error("no composer query client");
      const driver = render(<drivers.PendingSandboxSendsDriver />, {
        wrapper: ({ children }) => (
          <QueryClientProvider client={driverQuery}>
            <runtime.HostRuntimeContext.Provider value={binding}>
              {children}
            </runtime.HostRuntimeContext.Provider>
          </QueryClientProvider>
        ),
      });
      preMainCloseDisposers.unshift(() => driver.unmount());
      return {
        created: created.promise,
        calls: () => createSpy.mock.calls.length,
      };
    }
    // The send's stage run reaches the cloud once.
    const expectDrivenCreate = async (): Promise<void> => {
      const driven = await mountDriver(() =>
        Promise.resolve({ kind: "unauthorized" }),
      );
      mark("observe-sandbox-create");
      await wait(driven.created);
      expect(driven.calls()).toBe(1);
    };
    // Cancel, as the row's Cancel runs it, while the create is out: main
    // takes the record back and the message returns to Drafts.
    const expectCancelReturns = async (): Promise<void> => {
      const answer = Promise.withResolvers<SandboxCreateFetchResult>();
      releaseBeforeDrain.push(() => answer.resolve({ kind: "unauthorized" }));
      const driven = await mountDriver(() => answer.promise);
      unfinished.push(answer.promise);
      mark("observe-sandbox-create");
      await wait(driven.created);
      const sendModule = await load(
        import("@/lib/sandboxes/pending-sandbox-send"),
      );
      mark("cancel-marked-send");
      expect(
        await wait(
          sendModule.returnMarkedPendingSandboxSend(
            pendingId,
            { ended: null },
            () => true,
          ),
        ),
      ).toBe(true);
      answer.resolve({ kind: "unauthorized" });
      expect(
        pendingStore.usePendingSandboxSendStore.getState().sends[pendingId],
      ).toBeUndefined();
      mark("observe-returned-draft");
      await wait(
        waitFor(() =>
          expect(
            useLandingDraftStore
              .getState()
              .drafts.some((draft) => isDeepStrictEqual(draft.content, TYPED)),
          ).toBe(true),
        ),
      );
    };
    const recoverRetiredSend = async (): Promise<void> => {
      if (
        typeof scenario === "string" ||
        !("reloadAfterRetirement" in scenario)
      )
        return;
      expect(absenceWhileHeld).toBe("held");
      expect(staleConfirmation).toBe("held");
      const ownership = await load(
        import("@/lib/sandboxes/pending-sandbox-send-ownership"),
      );
      ownership.forgetPendingSandboxSendHanded(pendingId);
      sendsPort.installDesktopUndeliveredSends(
        pendingMain.bridgeFor("window-1"),
      );
      await wait(
        Promise.all([
          pendingStore.usePendingSandboxSendStore.persist.rehydrate(),
          stageStore.useStagedSandboxStore.persist.rehydrate(),
        ]),
      );
      const reloaded = pendingStore.readPendingSandboxSend(pendingId);
      const source = reloaded?.landingSource;
      if (source === undefined)
        throw new Error("the reloaded send lost its landing source");
      expect(reloaded?.epicConfirmed).toBe(false);
      const retiredFor = (id: string) =>
        activeLedger.windows.stagedLandingSourceRetired(
          "window-1",
          "user-a",
          admission.writeAdmissionId ?? admission.admissionId,
          id,
          source,
          "settled-file",
        );
      expect(retiredFor(pendingId)).toBe(true);
      expect(retiredFor(`${pendingId}-different`)).toBe(false);

      const existence = await load(import("@/lib/epics/epic-existence-poll"));
      const hostClients = await load(import("@/lib/host/binding-host-client"));
      const hostClientSpy = vi
        .spyOn(hostClients, "resolveNamedHostClient")
        .mockImplementation((_binding, requestedHostId) =>
          requestedHostId === hostId ? requester.requester : null,
        );
      testSpies.push(() => hostClientSpy.mockRestore());
      const existenceSpy = vi
        .spyOn(existence, "probeEpicExistence")
        .mockResolvedValue(scenario.reloadAfterRetirement);
      testSpies.push(() => existenceSpy.mockRestore());
      let recordAtCreate: unknown;
      const driven = await mountDriver(() => {
        const raw =
          sendsPort.listUndeliveredSends(pendingName).entries[pendingKey];
        recordAtCreate = JSON.parse(raw);
        return Promise.resolve({ kind: "unauthorized" });
      });
      if (scenario.reloadAfterRetirement === "exists") {
        mark("observe-reloaded-sandbox-create");
        await wait(driven.created);
        expect(driven.calls()).toBe(1);
        expect(recordAtCreate).toMatchObject({ epicConfirmed: true });
      } else {
        mark("observe-reloaded-return");
        await expectReturned();
        expect(driven.calls()).toBe(0);
      }
      expect(existenceSpy).toHaveBeenCalledWith(requester.requester, epicId);
    };
    await {
      accepted: recoverRetiredSend,
      acceptedThenDriven: expectDrivenCreate,
      acceptedThenCancelled: expectCancelReturns,
      cancelledWhileCreating: () => Promise.resolve(),
      afterRefusedHand: () => Promise.resolve(),
      afterSupersededPress: () => Promise.resolve(),
      afterKeptRecord: () => Promise.resolve(),
      restingThenSent: () => Promise.resolve(),
      restingThenDeleted: () => Promise.resolve(),
      refused: () => Promise.resolve(),
      unknownAbsent: () => Promise.resolve(),
    }[outcome]();
  } catch (error: unknown) {
    bodyFailed = true;
    bodyError = error;
  }
  try {
    await finish();
  } catch (error: unknown) {
    if (bodyFailed)
      throw new AggregateError(
        [bodyError, error],
        "placement body and cleanup failed",
      );
    throw error;
  }
  if (bodyFailed) throw bodyError;
};
