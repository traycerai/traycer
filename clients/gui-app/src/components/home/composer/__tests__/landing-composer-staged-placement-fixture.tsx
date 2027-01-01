import "fake-indexeddb/auto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  act,
  fireEvent,
  isInaccessible,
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

// Transform the composer once at collection. Each case still loads fresh
// stores after installing its desktop bridge and resetting the module cache.
import "../landing-composer";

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

type AdmissionChange =
  | "thirdHost"
  | "remount"
  | "previousFailure"
  | "secondChange"
  | "differentText"
  | "differentHost"
  | "cancel"
  | "newer"
  | "recover"
  | "permission"
  | "settings"
  | "account"
  | "model"
  | "harness"
  | "chosenAccount"
  | "reasoning"
  | "speed"
  | "ultracode"
  | "movedAccount"
  | "heldAccount"
  | "cancelThenSend"
  | "cancelThenSendEdited"
  | "cancelThenSendHeld"
  | "retainedKey"
  | "guardedWithdrawal"
  | "refreshedCredit"
  | "otherHostThenSend"
  | "otherHostWorktree"
  | "edit"
  | "editor"
  | "pin"
  | "progress"
  | "provider"
  | "mirror"
  | "caret"
  | "strip"
  | "busy"
  | "catalog"
  | "rested"
  | "released";

type Placement =
  | keyof typeof CREATE_ANSWERS
  | { readonly reloadAfterRetirement: "exists" | "absent" };

export function stagedSend(
  scenario: Placement,
  signal: AbortSignal,
): Promise<void> {
  return runStagedSend(scenario, signal, null, {});
}

type CreatingCase = AdmissionChange | "firstWithFailure" | "thirdBusy";

export function sendWhileCreating(
  during: CreatingCase,
  signal: AbortSignal,
): Promise<void> {
  return runStagedSend("accepted", signal, during, {});
}

const OTHER_ACCOUNT = "other-profile";

/** The picks a press holds, each changed after it. */
const PICKS = new Set<AdmissionChange>([
  "permission",
  "settings",
  "account",
  "model",
  "harness",
  "chosenAccount",
  "reasoning",
  "speed",
  "ultracode",
  "heldAccount",
]);

const OWN_REFUSAL = { message: "This computer can't take a new task." };

const HELD_OR_REFUSED = new Set<AdmissionChange>([
  "previousFailure",
  "remount",
  "guardedWithdrawal",
  "retainedKey",
  "cancelThenSendHeld",
  "otherHostWorktree",
]);

/** The changes after which the person presses Send again. */
const PRESSED_AGAIN = new Set<AdmissionChange | null>([
  "newer",
  "cancelThenSend",
  "cancelThenSendEdited",
  "cancelThenSendHeld",
  "previousFailure",
  "remount",
  "retainedKey",
  "guardedWithdrawal",
  "refreshedCredit",
  "otherHostThenSend",
  "otherHostWorktree",
]);

/** The changes after which the second check sends the first press's message. */
const SENT_ON_SECOND_CHECK = new Set<AdmissionChange | null>([
  "pin",
  "edit",
  "editor",
  "catalog",
]);

/** The changes after which a second check of the press runs. */
const CHECKED_TWICE = new Set<AdmissionChange | null>([
  "secondChange",
  "cancel",
  "newer",
  "pin",
  "editor",
  "edit",
  "catalog",
  "cancelThenSend",
  "cancelThenSendEdited",
  "cancelThenSendHeld",
  "previousFailure",
  "remount",
  "retainedKey",
  "guardedWithdrawal",
  "refreshedCredit",
]);

const RETAINED_KEY = new Set<AdmissionChange | null>([
  "retainedKey",
  "previousFailure",
  "remount",
]);

function pressCounts(
  outcome: keyof typeof CREATE_ANSWERS,
  during: CreatingCase | null,
) {
  if (during === "firstWithFailure") return PRESSES[outcome];
  if (during === "thirdHost" || during === "thirdBusy")
    return { presses: 3, launches: 0 };
  return PRESSES[PRESSED_AGAIN.has(during) ? "afterSupersededPress" : outcome];
}

// Reuse the edit sequences, including all their draft and delivery checks.
function admissionChange(
  testCase: CreatingCase | null,
): AdmissionChange | null {
  if (testCase === "firstWithFailure") return "differentText";
  if (testCase === "thirdBusy") return "cancelThenSendEdited";
  return testCase;
}

interface RestingPress {
  readonly edit: boolean;
  readonly clear: boolean;
}

export function refuseAfterResting(press: RestingPress, signal: AbortSignal) {
  return runStagedSend("restingThenSent", signal, null, {
    restingPress: press,
  });
}

type RetryTiming = "before" | "at admission" | "upload at admission";

export function retrySuspended(timing: RetryTiming, signal: AbortSignal) {
  return runStagedSend("accepted", signal, "otherHostWorktree", {
    retryTiming: timing,
  });
}

const runStagedSend = async (
  scenario: Placement,
  signal: AbortSignal,
  testCase: CreatingCase | null,
  {
    restingPress,
    retryTiming,
  }: { restingPress?: RestingPress; retryTiming?: RetryTiming },
): Promise<void> => {
  const firstWithFailure = testCase === "firstWithFailure";
  const thirdBusy = testCase === "thirdBusy";
  const during = admissionChange(testCase);
  const outcome = typeof scenario === "string" ? scenario : "accepted";
  // Each case loads its own bridges, stores and harness.
  vi.resetModules();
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
    let absenceWhileHeld: unknown;
    const confirmations: string[] = [];
    let staleConfirmation: unknown;
    sendsPort.installDesktopUndeliveredSends({
      ...pendingBridge,
      finishLandingReturn(request) {
        if (request.kind === "confirm-source")
          confirmations.push(request.pendingId);
        if (typeof scenario === "string" || request.kind !== "confirm-source")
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
    window.onSnapshot(applyLandingDraftDesktopProjection);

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
      refreshAfterJoinedMiss: () => undefined,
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
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: LockOptions,
          callback: () => Promise<void>,
        ) => Promise.resolve().then(callback),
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
    const { useWorktreeIntentStagingStore } = await load(
      import("@/stores/worktree/worktree-intent-staging-store"),
    );
    const worktreePath = "/workspace";
    const worktreeKey = () => ({
      surface: "landing" as const,
      hostId,
      draftId,
    });
    let suspendedAtBegin = false;
    const actualActions = actionsModule.useLandingComposerActions;
    let actionCalls = 0;
    let actionObservation: { desktop: boolean; handCalled: boolean } | null =
      null;
    let submitCalls = 0;
    let checkingAnotherPress = false;
    const { presses, launches } = pressCounts(outcome, testCase);
    let submittedPromise: Promise<unknown> | null = null;
    type SubmitTerminal =
      | { readonly kind: "resolved"; readonly value: unknown }
      | { readonly kind: "rejected"; readonly error: unknown }
      | { readonly kind: "threw"; readonly error: unknown };
    let submitTerminal = Promise.withResolvers<SubmitTerminal>();
    // Each press's own result, in the order pressed.
    const pressResults: unknown[] = [];
    host.observeSubmit = (observation) => {
      submitCalls += 1;
      if (observation.kind !== "threw") pressResults.push(observation.value);
      if (
        submitCalls > presses + Number(checkingAnotherPress) ||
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
    const launch = Promise.withResolvers<void>();
    // The first press's owner read and the second press's admission, held.
    const ownerHeld = Promise.withResolvers<void>();
    const releaseOwner = Promise.withResolvers<void>();
    const admissionHeld = Promise.withResolvers<void>();
    const releaseAdmission = Promise.withResolvers<void>();
    const acrossBalance = new Set<CreatingCase | null>([
      "firstWithFailure",
      "settings",
      "account",
      "model",
      "harness",
      "chosenAccount",
      "reasoning",
      "speed",
      "ultracode",
      "heldAccount",
      "provider",
      "caret",
    ]).has(testCase);
    const keepsKey = RETAINED_KEY.has(during);
    let ownerReadsForCreate = 0;
    let admissions = 0;
    /** The stage a refused press leaves: one let go of is staged again. */
    const stageLeft = () =>
      during === "rested" ||
      during === "released" ||
      during === "cancelThenSendEdited" ||
      during === "refreshedCredit"
        ? { phase: "staged" }
        : { phase: "creating", draftStart: true, sendTaken: false };
    /** One admission per check, and one owner read where that is what is held. */
    const expectChecks = () => {
      const count = CHECKED_TWICE.has(during) ? 2 : 1;
      // Soft, so a wrong send still finishes its create and reports these.
      expect.soft(admissions, "checks that ran").toBe(count);
      if (!acrossBalance) expect.soft(ownerReadsForCreate).toBe(count);
    };
    const holdAdmission = (
      actions: LandingComposerActions,
    ): Partial<LandingComposerActions> => {
      if (!during && outcome !== "afterSupersededPress") return {};
      const holdOwner: Partial<LandingComposerActions> = {
        resolveOwnerForCreate: (owner) => {
          ownerReadsForCreate += 1;
          const resolved = actions.resolveOwnerForCreate(owner);
          if (
            ownerReadsForCreate === 2 &&
            (during === "secondChange" ||
              during === "cancel" ||
              during === "refreshedCredit")
          ) {
            releaseBeforeDrain.push(releaseAdmission.resolve);
            admissionHeld.resolve();
            return releaseAdmission.promise.then(() => resolved);
          }
          if (ownerReadsForCreate > 1) return resolved;
          releaseBeforeDrain.push(() =>
            releaseOwner.reject(
              new Error("Owner read cancelled during teardown"),
            ),
          );
          ownerHeld.resolve();
          return releaseOwner.promise.then(() => resolved);
        },
      };
      return {
        ...(acrossBalance ? {} : holdOwner),
        admitIntroDraft: (sendingDraftId, sandbox) => {
          admissions += 1;
          const admitted = actions.admitIntroDraft(sendingDraftId, sandbox);
          if (
            (during === "thirdHost" || during === "remount") &&
            admissions === 3
          )
            return OWN_REFUSAL;
          const holdsFirst = during === "heldAccount" && admissions === 1;
          const holdsSecond =
            admissions === 2 &&
            (outcome === "afterSupersededPress" ||
              during === "newer" ||
              during === "otherHostThenSend");
          if (!holdsFirst && !holdsSecond) return admitted;
          releaseBeforeDrain.push(() =>
            releaseAdmission.reject(
              new Error("Admission cancelled during teardown"),
            ),
          );
          admissionHeld.resolve();
          // A refusal of its own, so the newer press ends with its answer
          // and no second create is needed.
          return releaseAdmission.promise.then(() =>
            during === "otherHostThenSend" ? OWN_REFUSAL : admitted,
          );
        },
      };
    };
    const actionSpy = vi
      .spyOn(actionsModule, "useLandingComposerActions")
      .mockImplementation((target) => {
        const actions = actualActions(target);
        return {
          ...actions,
          ...holdAdmission(actions),
          beginTask: (input) => {
            if (during === "otherHostWorktree") {
              expect(input.hostId).toBe(hostId);
              expect(input.runtime.draftId).toBe(draftId);
              useWorktreeIntentStagingStore
                .getState()
                .setSuspendedWorkspacePaths(worktreeKey(), [worktreePath]);
              suspendedAtBegin = true;
            }
            return actions.beginTask(input);
          },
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
            if (actionCalls > presses || cleanupStarted)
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
    let rested = false;
    const listModule = await load(
      import("@/hooks/sandboxes/use-sandbox-list-query"),
    );
    const { sandboxSummaryFixture } = await load(
      import("@/hooks/sandboxes/__tests__/sandbox-fixtures"),
    );
    const actualList = listModule.useSandboxList;
    const listSpy = vi
      .spyOn(listModule, "useSandboxList")
      .mockImplementation(() => {
        const list = actualList();
        if (!rested) return list;
        return Object.assign({}, list, {
          isError: false,
          data: {
            sandboxes: [
              sandboxSummaryFixture({
                id: "sandbox-1",
                hostId: "guest-1",
                state: "suspended",
              }),
            ],
          },
        });
      });
    testSpies.push(() => listSpy.mockRestore());
    const balanceStarted = Promise.withResolvers<void>();
    const releaseBalance = Promise.withResolvers<void>();

    const stageStartingDraft = () => {
      if (!during) return "Submit landing";
      if (acrossBalance) {
        releaseBeforeDrain.push(releaseBalance.resolve);
        host.authUserRefetch.mockImplementationOnce(async () => {
          balanceStarted.resolve();
          await releaseBalance.promise;
          return { data: null, isError: true };
        });
      }
      host.useRealSend = true;
      const clientRequestId = crypto.randomUUID();
      useStagedSandboxStore.getState().report(SURFACE, {
        ownerId: draftId,
        draftStart: true,
        clientRequestId,
        ...(keepsKey
          ? { keptCreateRequestId: clientRequestId }
          : { createdSandboxId: "sandbox-1", createdHostId: "guest-1" }),
        step: "booting",
      });
      return "Send";
    };
    const buttonName = stageStartingDraft();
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
    const watchRefresh = async () => {
      if (during !== "refreshedCredit" && !restingPress) return null;
      const { watchCredit } = await load(
        import("./landing-composer-credit-refresh-fixture"),
      );
      return watchCredit(testSpies);
    };
    const credit = await watchRefresh();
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
    const idleReady = () =>
      waitFor(
        () => {
          const button = screen.getByRole("button", { name: "Submit landing" });
          if (!(button instanceof HTMLButtonElement) || button.disabled)
            throw new Error("composer not ready");
          expect(host.composerHostId).toBe(hostId);
        },
        { timeout: 15_000 },
      );
    /** An early start's Send, waited for on the change that enables it. */
    const earlyStartReady = async (): Promise<void> => {
      const buttonReady = Promise.withResolvers<void>();
      const checkButton = () => {
        const button = screen.queryByRole("button", { name: buttonName });
        if (
          button instanceof HTMLButtonElement &&
          !button.disabled &&
          button.ariaDisabled !== "true"
        )
          buttonReady.resolve();
      };
      const observer = new MutationObserver(checkButton);
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      });
      try {
        checkButton();
        await wait(buttonReady.promise);
      } finally {
        observer.disconnect();
      }
      expect(host.composerHostId).toBe(hostId);
    };
    mark("composer-ready");
    const composerReady = () => (during ? earlyStartReady() : idleReady());
    await wait(composerReady());
    const leaveEarlierFailure = async (retry: boolean) => {
      if (!retry && during !== "previousFailure" && !firstWithFailure) return;
      const { sendingAttempt, sendingBeginInput } = await load(
        import("@/stores/home/__tests__/sending-draft-fixture"),
      );
      const task = draftRuntimeRegistry.getOrHydrate(draftId)?.pendingTask;
      if (!task) throw new Error("missing pending task");
      const attempt = sendingAttempt(draftId, TYPED);
      act(() => {
        expect(
          task.begin({
            ...sendingBeginInput(TYPED),
            hostId,
            userId: "user-a",
            saveHandoff: () => true,
          }),
        ).toBe(true);
        task.attach(attempt, hostId);
        if (retryTiming === "upload at admission")
          task.missingImages(attempt, ["missing"]);
        else task.filesStopped(attempt, "Missing file");
        task.finish(attempt);
      });
      expect(screen.getByRole("button", { name: /Retry/ })).toBeTruthy();
    };
    await leaveEarlierFailure(false);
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
        import("@/components/sandboxes/pending-sandbox-sends-driver"),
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
     * creates nothing and the draft keeps the message. With a blocked
     * withdrawal the handoff's record stays in main.
     */
    const refuseStageKey = (blockWithdrawal: boolean) => {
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
      let conflicts = blockWithdrawal ? 1 : 0;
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
      return () => {
        expect(refusedChecks).toBe(1);
        expect(conflicts).toBe(0);
        keySpy.mockRestore();
        writeSpy.mockRestore();
      };
    };
    const pressRefused = async (
      kept: "withdrawn" | "driver" | "resting",
    ): Promise<void> => {
      const verifyRefusal = refuseStageKey(kept !== "withdrawn");
      requireReadyStage();
      const stageAtPress = readStagedSandbox(SURFACE);
      fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
      mark("observe-refused-submit-terminal");
      const refusedTerminal = await observe(submitTerminal.promise);
      expect(refusedTerminal).toEqual({ kind: "resolved", value: false });
      verifyRefusal();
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
    const edited = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
    };
    const checkRestingPress = async (press: RestingPress) => {
      if (!credit) throw new Error("Expected the credit check");
      const notice = () => {
        const notices = screen.getAllByTestId("composer-host-notice");
        expect(notices).toHaveLength(1);
        return notices[0].textContent;
      };
      expect(notice()).toContain("Checking");
      if (press.edit) act(() => harness.editComposerContent(edited));
      credit.short();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
        expect(await observe(submitTerminal.promise)).toEqual({
          kind: "resolved",
          value: false,
        });
      });
      expect(host.authUserRefetch).toHaveBeenCalledTimes(2);
      expect(actionCalls).toBe(1);
      expect.soft(notice()).toMatch(press.edit ? /credit/i : /Checking/);
      if (press.clear) {
        await act(() =>
          pendingStore.usePendingSandboxSendStore.setState({
            sends: pendingBefore,
          }),
        );
        expect(notice()).toMatch(/credit/i);
      }
      expect(
        draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content,
      ).toEqual(press.edit ? edited : TYPED);
      expect(
        requester
          .requestCompletions()
          .filter(({ method }) => method === "epic.create"),
      ).toHaveLength(0);
    };
    if (restingPress) {
      await checkRestingPress(restingPress);
      return;
    }
    let healedEffort: string | null = null;
    let changedAt = 0;
    const changeDuringAdmission = (event: AdmissionChange) => {
      const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
      if (!runtime) throw new Error("missing source runtime");
      const revision = runtime.store.getState().contentRevision;
      const toolbar = harness.toolbar();
      const before = toolbar.getState();
      const permission =
        before.values.permission === "auto" ? "full_access" : "auto";
      const changePermission = () => before.setPermission(permission);
      const clearPin = () => {
        useSurfaceHostSelectionStore.getState().setSelection(SURFACE, null);
      };
      // Choose another host and a signed-in profile on that computer.
      const chooseHost = () => {
        before.setSelection({
          ...before.values.selection,
          profileId: harness.WORK_PROFILE,
        });
        void useStagedSandboxStore.getState().pick(SURFACE, null, hostId);
      };
      const apply: Record<AdmissionChange, () => void> = {
        newer: () => {
          expect(ownerReadsForCreate).toBe(1);
        },
        recover: () => {
          const stop = pendingStore.usePendingSandboxSendStore.subscribe(
            ({ sends }) => {
              if (
                Object.keys(sends).length > Object.keys(pendingBefore).length
              ) {
                stop();
                testSpies.push(runtime.beginWork());
              }
            },
          );
          testSpies.push(stop);
        },
        previousFailure: () => apply.retainedKey(),
        remount: () => apply.retainedKey(),
        thirdHost: () => apply.cancelThenSend(),
        retainedKey: () => {
          const key = readStagedSandbox(SURFACE)?.clientRequestId;
          expect(key).toBeTruthy();
          stageStore.cancelStagedSandboxByPerson(SURFACE);
          expect(readStagedSandbox(SURFACE)).toMatchObject({
            phase: "staged",
            draftStart: true,
            clientRequestId: key,
            keptCreateRequestId: key,
          });
          apply.recover();
        },
        guardedWithdrawal: () =>
          stageStore.cancelStagedSandboxByPerson(SURFACE),
        refreshedCredit: () => stageStore.cancelStagedSandboxByPerson(SURFACE),
        cancelThenSendHeld: () => {
          stageStore.cancelStagedSandboxByPerson(SURFACE);
          apply.recover();
        },
        differentHost: () => {
          useSurfaceHostSelectionStore
            .getState()
            .setSelection(SURFACE, "another-computer");
        },
        differentText: () => {
          harness.editComposerContent(edited);
        },
        // A stale check the person did not cause: the same computer, unpinned.
        secondChange: clearPin,
        cancel: clearPin,
        // The list stops offering the effort the press showed.
        catalog: () => {
          const { catalog } = before;
          before.setCatalog({
            ...catalog,
            models: catalog.models.map((model) => ({
              ...model,
              supportedReasoningEfforts: model.supportedReasoningEfforts.filter(
                (effort) => effort.id !== before.reasoning,
              ),
            })),
          });
          clearPin();
        },
        rested: () => {
          rested = true;
          useStagedSandboxStore
            .getState()
            .report(SURFACE, { step: "applying" });
        },
        // The app lets the stage go, with no press.
        released: () => {
          useStagedSandboxStore.getState().cancel(SURFACE);
        },
        permission: changePermission,
        model: () => {
          before.setSelection({
            ...before.values.selection,
            modelSlug: "another-model",
          });
        },
        harness: () => {
          before.setSelection({
            ...before.values.selection,
            harnessId: "codex",
          });
        },
        chosenAccount: () => {
          before.setSelection({
            ...before.values.selection,
            profileId: harness.WORK_PROFILE,
          });
        },
        reasoning: () => {
          before.setReasoning(before.reasoning === "high" ? "low" : "high");
        },
        speed: () => {
          before.setServiceTier("fast");
        },
        ultracode: () => {
          before.setUltracode(true);
        },
        // The provider's default account changes under an unchanged press.
        movedAccount: () => {
          if (before.catalog.hostId === null) throw new Error("no host");
          before.setDefaultAccount({
            harnessId: before.values.selection.harnessId,
            hostId: before.catalog.hostId,
            profileId: OTHER_ACCOUNT,
          });
          clearPin();
        },
        heldAccount: () => {
          before.setSelection({
            ...before.values.selection,
            profileId: harness.WORK_PROFILE,
          });
        },
        cancelThenSend: () => {
          stageStore.cancelStagedSandboxByPerson(SURFACE);
        },
        cancelThenSendEdited: () => {
          stageStore.cancelStagedSandboxByPerson(SURFACE);
        },
        otherHostThenSend: chooseHost,
        otherHostWorktree: () => {
          chooseHost();
          useWorktreeIntentStagingStore.getState().stageIntent(worktreeKey(), {
            entries: [
              {
                kind: "worktree",
                scripts: null,
                workspacePath: worktreePath,
                repoIdentifier: null,
                isPrimary: true,
                branch: {
                  type: "new",
                  name: "feature",
                  source: "main",
                  carryUncommittedChanges: false,
                },
              },
            ],
          });
        },
        settings: () => {
          useLandingDraftStore.getState().setDraftSettings(draftId, {
            ...EMPTY_TERMINAL,
            permissionMode: permission,
          });
        },
        account: () => {
          useLandingDraftStore.getState().setDraftSettings(draftId, {
            ...EMPTY_TERMINAL,
            profileId:
              before.values.selection.profileId === null
                ? harness.WORK_PROFILE
                : null,
          });
        },
        edit: () => {
          harness.editComposerContent(edited);
          harness.editComposerContent(TYPED);
        },
        editor: () => {
          if (!host.installEditor) throw new Error("missing editor");
          host.installEditor();
        },
        pin: clearPin,
        progress: () => {
          useStagedSandboxStore
            .getState()
            .report(SURFACE, { step: "applying" });
        },
        provider: () => {
          harness.updateProvidersQuery({
            providers: [...(host.providers ?? [])],
            status: "success",
          });
        },
        busy: () => {
          testSpies.push(runtime.beginWork());
          expect(runtime.canConsume()).toBe(false);
        },
        strip: () => {
          tabs.useTabsStore.getState().setStripOrder([]);
          expect(tabs.useTabsStore.getState().stripOrder).toEqual([]);
        },
        caret: () => {
          runtime.setSelection({ from: 2, to: 2 });
        },
        mirror: () => {
          runtime.applyHostDocument(TYPED, { from: 1, to: 1 }, true);
        },
      };
      changedAt = timing.sandboxTimingNow();
      act(apply[event]);
      const changed = toolbar.getState().values;
      if (event === "catalog") {
        healedEffort = toolbar.getState().reasoning;
        expect(healedEffort).not.toBe(before.reasoning);
        expect(changed).toEqual(before.values);
      }
      if (event === "settings" || event === "permission")
        expect(changed.permission).toBe(permission);
      if (event === "account")
        expect(changed.selection.profileId).not.toBe(
          before.values.selection.profileId,
        );
      if (PICKS.has(event)) expect(changed).not.toEqual(before.values);
      if (event === "movedAccount") {
        expect(changed).toEqual(before.values);
        expect(before.selection.profileId).toBe(harness.WORK_PROFILE);
        expect(toolbar.getState().selection.profileId).toBe(OTHER_ACCOUNT);
      }
      if (event === "pin") expect(host.composerHostId).toBe(hostId);
      const after = runtime.store.getState().contentRevision;
      if (event === "differentHost")
        expect(host.composerHostId).toBe("another-computer");
      if (event === "edit" || event === "differentText")
        expect(after).toBeGreaterThan(revision);
      else expect(after).toBe(revision);
    };
    const preparation = await load(
      import("@/components/home/hooks/prepare-desktop-landing-source"),
    );
    const prepare = vi.spyOn(preparation, "prepareDesktopLandingSource");
    testSpies.push(() => prepare.mockRestore());
    const timing = await load(
      import("@/lib/sandboxes/sandbox-delivery-timing"),
    );
    const timingStarted = vi.spyOn(timing, "beginSandboxCreateTiming");
    testSpies.push(() => timingStarted.mockRestore());
    const { toast } = await load(import("sonner"));
    const spyFailureToast = () => {
      const spy = vi.spyOn(toast, "error");
      testSpies.push(() => spy.mockRestore());
      return spy;
    };
    const spyAtPress = () => (during ? spyFailureToast() : null);
    const earlyFailureToast = spyAtPress();
    const clickSend = () => {
      const button = screen.getByRole("button", { name: buttonName });
      fireEvent.pointerDown(button);
      fireEvent.pointerUp(button);
      fireEvent.click(button, { detail: 1 });
    };
    const expectAnotherCheck = async () => {
      const next = await wait(
        Promise.race([
          admissionHeld.promise.then(() => "admitted"),
          submitTerminal.promise.then(() => "settled"),
        ]),
      );
      expect(
        next,
        "The unchanged draft must be checked again before Send settles",
      ).toBe("admitted");
    };
    const finishReplacement = async () => {
      const verify =
        during === "guardedWithdrawal" ? refuseStageKey(true) : null;
      clickSend();
      if (during === "otherHostWorktree") expect(suspendedAtBegin).toBe(true);
      expect(await pressResults[1]).toBe(false);
      verify?.();
      releaseOwner.resolve();
      expect(await pressResults[0]).toBe(false);
    };
    const holdSecondBalance = async () => {
      const read = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      releaseBeforeDrain.push(answer.resolve);
      host.authUserRefetch.mockImplementationOnce(async () => {
        read.resolve();
        await answer.promise;
        return { data: null, isError: true };
      });
      clickSend();
      await read.promise;
      return answer;
    };
    const finishEditedPress = async () => {
      const answer = await holdSecondBalance();
      act(() => harness.editComposerContent(edited));
      if (thirdBusy) {
        const stage = readStagedSandbox(SURFACE);
        clickSend();
        expect(await pressResults[2]).toBe(false);
        expect(readStagedSandbox(SURFACE)).toBe(stage);
      }
      releaseOwner.resolve();
      expect(await pressResults[0]).toBe(false);
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();
      answer.resolve();
      expect(await pressResults[1]).toBe(false);
    };
    const finishAdmission = async () => {
      if (during === "newer") {
        clickSend();
        await expectAnotherCheck();
        releaseOwner.resolve();
        const older = await observe(submitTerminal.promise);
        expect.soft(older, "Only the newer press may take the draft").toEqual({
          kind: "resolved",
          value: false,
        });
        // If the older press won, finish its create below before reporting the failure.
        if (older.kind === "resolved" && older.value === true) {
          releaseAdmission.resolve();
          if (submittedPromise) await observe(submittedPromise);
          return;
        }
        expect(actionCalls).toBe(0);
        expect(screen.queryByTestId("composer-host-notice")).toBeNull();
        submitTerminal = Promise.withResolvers<SubmitTerminal>();
        releaseAdmission.resolve();
        return;
      }
      // The second Send, with the first press's check still out.
      if (during && HELD_OR_REFUSED.has(during)) return finishReplacement();
      if (during === "cancelThenSend") {
        clickSend();
        await observe(submitTerminal.promise);
        releaseOwner.resolve();
        return;
      }
      if (during === "otherHostThenSend") {
        clickSend();
        await expectAnotherCheck();
        releaseOwner.resolve();
        // The older press ends first, and says nothing.
        expect(await pressResults[0]).toBe(false);
        expect(screen.queryByTestId("composer-host-notice")).toBeNull();
        releaseAdmission.resolve();
        expect(await pressResults[1]).toBe(false);
        return;
      }
      if (during === "cancelThenSendEdited") return finishEditedPress();
      if (acrossBalance) releaseBalance.resolve();
      else releaseOwner.resolve();
      if (during === "heldAccount") releaseAdmission.resolve();
      if (during === "secondChange" || during === "cancel") {
        await expectAnotherCheck();
        if (during === "cancel")
          stageStore.cancelStagedSandboxByPerson(SURFACE);
        else changeDuringAdmission("editor");
        releaseAdmission.resolve();
      }
    };
    const thirdHost = async () => {
      const answer = await holdSecondBalance();
      changeDuringAdmission("otherHostThenSend");
      await wait(earlyStartReady());
      await act(async () => {
        clickSend();
        expect(await pressResults[2]).toBe(false);
      });
      expect(screen.getByTestId("composer-host-notice").textContent).toContain(
        OWN_REFUSAL.message,
      );
      await act(async () => {
        releaseOwner.resolve();
        expect(await pressResults[0]).toBe(false);
        answer.resolve();
        expect(await pressResults[1]).toBe(false);
      });
    };
    const checkRetry = async (timing: RetryTiming) => {
      changeDuringAdmission("otherHostWorktree");
      await wait(earlyStartReady());
      await leaveEarlierFailure(true);
      if (timing === "before")
        act(() => {
          useWorktreeIntentStagingStore
            .getState()
            .setSuspendedWorkspacePaths(worktreeKey(), [worktreePath]);
        });
      const upload = timing === "upload at admission";
      const button = () =>
        screen.getByRole("button", { name: upload ? "Retry upload" : "Retry" });
      const message = upload ? "Some images couldn’t upload." : "Missing file";
      expect(screen.getByText(message)).toBeTruthy();
      fireEvent.click(button());
      expect(suspendedAtBegin).toBe(timing !== "before");
      expect(
        screen
          .getAllByRole("status")
          .filter(
            (node) =>
              node.textContent ===
              "Checking whether the worktree is available.",
          ),
      ).toHaveLength(1);
      expect(screen.getByText(message)).toBeTruthy();
      expect(button()).toBeTruthy();
      expect(earlyFailureToast).not.toHaveBeenCalled();
      expect(
        requester
          .requestCompletions()
          .filter(({ method }) => method === "epic.create"),
      ).toHaveLength(0);
    };
    const pressAgain = async (): Promise<void> => {
      if (outcome === "afterSupersededPress") await pressThenSupersede();
      else {
        requireReadyStage();
        const button = screen.getByRole("button", { name: buttonName });
        if (!during) fireEvent.click(button);
        else {
          // An account nobody chose follows the provider's default.
          if (during === "movedAccount")
            act(() => {
              harness.toolbar().getState().setAccountChosen(false);
            });
          clickSend();
          expect(submitCalls).toBe(1);
          const checkHeld = acrossBalance
            ? balanceStarted.promise
            : ownerHeld.promise;
          await wait(
            Promise.race([
              during === "heldAccount" ? admissionHeld.promise : checkHeld,
              submitTerminal.promise.then(() => {
                throw new Error("Send settled before the admission read");
              }),
            ]),
          );
          const stage = readStagedSandbox(SURFACE);
          if (!stage || !stageStore.preparingDraft(stage))
            throw new Error("no early start");
          expect(stageStore.stagedSandboxLineage(stage).draftSendChecks).toBe(
            1,
          );
          changeDuringAdmission(during);
          // A new destination offers Send again before it can be pressed.
          if (during === "otherHostThenSend" || during === "otherHostWorktree")
            await wait(earlyStartReady());
          if (during === "thirdHost") return thirdHost();
          if (credit) {
            credit.short();
            clickSend();
            await expectAnotherCheck();
            await credit.refresh();
            releaseOwner.resolve();
            expect(await pressResults[0]).toBe(false);
            await act(async () => {
              releaseAdmission.resolve();
              expect(await pressResults[1]).toBe(false);
            });
            expect(host.authUserRefetch).toHaveBeenCalledTimes(2);
            return;
          }
          await act(async () => {
            await finishAdmission();
            await observe(submitTerminal.promise);
          });
        }
      }
    };
    const launchAccepted = async (): Promise<boolean> => {
      if (retryTiming) {
        await checkRetry(retryTiming);
        return false;
      }
      if (outcome === "restingThenDeleted") return false;
      await pressAgain();
      mark("observe-submit-terminal");
      const terminal = await observe(submitTerminal.promise);
      expect(submitCalls).toBe(presses);
      if (terminal.kind !== "resolved")
        throw new Error(`staged gesture ${terminal.kind}`, {
          cause: terminal.error,
        });
      if (during === "remount") {
        mark("remount-ready");
        view?.unmount();
        requestQuery?.clear();
        view = mountComposerWithDraftSurface(draftId, null, binding);
        requestQuery = host.composerQueryClient;
        act(() => host.installEditor?.());
        // Select the same signed-in computer after the stage left the draft.
        changeDuringAdmission("otherHostThenSend");
        await wait(earlyStartReady());
        expect
          .soft(screen.queryByTestId("composer-host-notice")?.textContent)
          .toContain("Checking");
        checkingAnotherPress = true;
        clickSend();
        expect.soft(admissions).toBe(2);
        expect(await pressResults[2]).toBe(false);
      }
      const recovering = (): boolean => {
        if (
          during !== "recover" &&
          during !== "cancelThenSendHeld" &&
          !keepsKey &&
          during !== "guardedWithdrawal"
        )
          return false;
        if (during !== "recover") expectChecks();
        expect(terminal.value).toBe(false);
        expect(confirmations).toHaveLength(0);
        const live = Object.values(
          pendingStore.usePendingSandboxSendStore.getState().sends,
        );
        expect(live).toMatchObject([{ epicConfirmed: false }]);
        if (during === "previousFailure")
          expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
        expect(
          screen.queryByTestId("composer-host-notice")?.textContent,
        ).toContain("Checking");
        expect(
          screen.getByTestId("composer-host-notice").getAttribute("role"),
        ).toBe("status");
        // Nothing invites a second send while the first may still go.
        expect(earlyFailureToast).not.toHaveBeenCalled();
        if (during === "retainedKey" || during === "guardedWithdrawal") {
          expect(screen.getAllByTestId("composer-host-notice")).toHaveLength(1);
          expect(
            screen.getByTestId("composer-host-notice").textContent,
          ).not.toContain("Try again");
          checkingAnotherPress = true;
          clickSend();
          expect(actionCalls).toBe(1);
          expect(ownerReadsForCreate).toBe(2);
          expect(
            requester
              .requestCompletions()
              .filter(({ method }) => method === "epic.create"),
          ).toHaveLength(0);
        }
        // The notice lasts only while that send is on record.
        act(() => {
          pendingStore.usePendingSandboxSendStore.setState({
            sends: pendingBefore,
          });
        });
        expect(screen.queryByTestId("composer-host-notice")).toBeNull();
        return true;
      };
      const expectSingleRefusal = () => {
        if (!firstWithFailure && !thirdBusy) return;
        expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
        expect(
          screen.queryAllByText("Message not sent. Try again."),
        ).toHaveLength(1);
        expect(earlyFailureToast).not.toHaveBeenCalled();
      };
      const refused = (): boolean => {
        if (!during) return false;
        if (
          !PICKS.has(during) &&
          ![
            "movedAccount",
            "busy",
            "strip",
            "differentHost",
            "differentText",
            "secondChange",
            "cancel",
            "cancelThenSendEdited",
            "refreshedCredit",
            "permission",
            "settings",
            "account",
            "rested",
            "released",
          ].includes(during)
        ) {
          expect(
            terminal.value,
            "Send must complete for the unchanged draft and computer",
          ).toBe(true);
          return false;
        }
        expect
          .soft(terminal.value, "a press that no longer stands is not sent")
          .toBe(false);
        // A wrong send finishes its create first, so the failure above is
        // reported as itself and not as a teardown that timed out.
        if (terminal.value === true) return false;
        expectChecks();
        if (during === "busy") expect(prepare).toHaveReturnedWith(null);
        else if (during !== "strip") expect(prepare).not.toHaveBeenCalled();
        expect(confirmations).toHaveLength(0);
        expect(actionCalls).toBe(during === "strip" ? 1 : 0);
        expect(
          pendingStore.usePendingSandboxSendStore.getState().sends,
        ).toEqual(pendingBefore);
        if (during === "strip") {
          const entries = sendsPort.listUndeliveredSends(pendingName).entries;
          expect(
            Object.entries(entries)
              .filter(
                ([key]) =>
                  key !== pendingName &&
                  !Object.hasOwn(mainPendingBefore.entries, key),
              )
              .map(([, value]) => value),
          ).toEqual(["null"]);
        } else
          expect(sendsPort.listUndeliveredSends(pendingName)).toEqual(
            mainPendingBefore,
          );
        expect(
          draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content,
        ).toEqual(
          during === "differentText" || during === "cancelThenSendEdited"
            ? edited
            : TYPED,
        );
        if (during === "cancel") {
          expect(readStagedSandbox(SURFACE)?.phase).toBe("staged");
          expect(screen.queryByTestId("composer-host-notice")).toBeNull();
          return true;
        }
        expect(readStagedSandbox(SURFACE)).toMatchObject(stageLeft());
        expect(
          requester
            .requestCompletions()
            .filter(({ method }) => method === "epic.create"),
        ).toHaveLength(0);
        const notice = screen.queryByTestId("composer-host-notice");
        expectSingleRefusal();
        expect(
          notice?.textContent,
          "Send returned false with the draft intact and no pending record. Expected a visible refusal",
        ).toContain("Message not sent");
        expect(isInaccessible(screen.getByTestId("composer-host-notice"))).toBe(
          false,
        );
        return true;
      };
      if (during === "otherHostWorktree") {
        const answers = screen
          .getAllByRole("status")
          .filter(
            (node) =>
              node.textContent ===
              "Checking whether the worktree is available.",
          );
        expect(answers).toHaveLength(1);
        expect(
          screen.queryByTestId("composer-host-notice")?.textContent,
        ).toBeUndefined();
        expect(earlyFailureToast).not.toHaveBeenCalled();
        expect(actionCalls).toBe(0);
        expect(
          requester
            .requestCompletions()
            .filter(({ method }) => method === "epic.create"),
        ).toHaveLength(0);
        expect(
          draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState().content,
        ).toEqual(TYPED);
        return false;
      }
      if (during === "thirdHost") {
        expect(admissions).toBe(3);
        expect(actionCalls).toBe(0);
        expect(
          screen.getByTestId("composer-host-notice").textContent,
        ).toContain(OWN_REFUSAL.message);
        return false;
      }
      // The newer press answers with its own refusal, and with nothing else.
      if (during === "otherHostThenSend") {
        const notices = screen.getAllByTestId("composer-host-notice");
        expect(notices).toHaveLength(1);
        expect(notices[0].textContent).toContain(OWN_REFUSAL.message);
        expect(notices[0].textContent).not.toContain("Message not sent");
        // Both presses were admitted; only the first reads a sandbox owner.
        expect(admissions).toBe(2);
        expect(actionCalls).toBe(0);
        return false;
      }
      if (recovering() || refused()) return false;
      expect(terminal.value).toBe(true);
      expect(submittedPromise).not.toBeNull();
      expect(actionCalls).toBe(launches);
      expect(actionObservation).toEqual({ desktop: true, handCalled: true });

      return true;
    };
    if (!(await launchAccepted())) return;

    // One pending row, in memory and in main, holding the staged sandbox.
    const pendingIds = Object.keys(
      pendingStore.usePendingSandboxSendStore.getState().sends,
    ).filter((id) => !Object.hasOwn(pendingBefore, id));
    expect(pendingIds).toHaveLength(1);
    const [pendingId] = pendingIds;
    const pendingKey = recordMapStorageKey(pendingName, pendingId);
    expect(Object.hasOwn(mainPendingBefore.entries, pendingKey)).toBe(false);
    expect(
      sendsPort.listUndeliveredSends(pendingName).entries[pendingKey],
    ).toBeDefined();
    expect(sendsPort.listUndeliveredSends(stageName)).not.toEqual(
      mainStagesBefore,
    );
    expect(readStagedSandbox(SURFACE)).toBeNull();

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
    const lateFailureToast = () => earlyFailureToast ?? spyFailureToast();
    const failureToast = lateFailureToast();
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
      if (during) {
        const pending = pendingStore.readPendingSandboxSend(pendingId);
        expect(pending?.epicConfirmed).toBe(true);
        if (SENT_ON_SECOND_CHECK.has(during))
          expect
            .soft(
              timingStarted.mock.calls[0]?.[1],
              "timed from the person's press, not the second check",
            )
            .toBeLessThanOrEqual(changedAt);
        if (during === "cancelThenSend")
          expect(screen.queryByTestId("composer-host-notice")).toBeNull();
        if (healedEffort !== null)
          expect(pending?.settings).toMatchObject({
            reasoningEffort: healedEffort,
          });
        expectChecks();
        expect(confirmations).toEqual([pendingId]);
        if (!pending?.landingSource) throw new Error("missing source");
        expect(
          activeLedger.windows.stagedLandingSourceRetired(
            "window-1",
            "user-a",
            admission.writeAdmissionId ?? admission.admissionId,
            pendingId,
            pending.landingSource,
            "settled-file",
          ),
        ).toBe(true);
      }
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
    const mountDriver = async (
      create: () => Promise<SandboxCreateFetchResult>,
    ): Promise<{
      readonly created: Promise<void>;
      readonly calls: () => number;
    }> => {
      const drivers = await load(
        import("@/components/sandboxes/pending-sandbox-sends-driver"),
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
    };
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
      if (typeof scenario === "string") return;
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
