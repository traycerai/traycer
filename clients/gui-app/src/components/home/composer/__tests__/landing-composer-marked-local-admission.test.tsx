import "fake-indexeddb/auto";
import {
  mountComposerWithHostBinding,
  payloadAt,
  prepareComposerContent,
  sharedComposerMocks,
  TYPED,
} from "./landing-composer-real-actions-harness";
import { rm } from "node:fs/promises";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  HELD_LANDING_SEND_DEADLINE_MS,
  landingDraftContentFingerprint,
  type LandingSendsResponse,
  type LandingSendSettlement,
} from "@traycer-clients/shared/landing-send-operations";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { authQueryKeys } from "@/lib/query-keys";
import * as actionsModule from "@/components/home/hooks/use-landing-composer-actions";
import * as deadlineModule from "@/lib/epics/held-landing-sends";
import * as writePressModule from "@/hooks/use-write-press";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  LandingSendsTestMain,
} from "@/lib/persist/__tests__/landing-sends-test-main";
import {
  installDesktopLandingSends,
  type LandingSendsBridge,
} from "@/lib/persist/landing-sends-port";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import {
  markNewDraftAsNewTask,
  registerNewTaskTarget,
  __resetNewTaskActionsForTesting,
} from "@/components/task-bots/new-conversation-actions";
import * as newTaskActionsModule from "@/components/task-bots/new-conversation-actions";
import type {
  IntroDraftEnvironment,
  IntroDraftSpec,
} from "@/components/task-bots/intro-drafts";
import {
  applyLandingDraftDesktopProjection,
  flushLandingDraftProjection,
  landingDraftFingerprint,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import type { LandingSendDeadline } from "@/lib/epics/held-landing-sends";
import type { WritePress } from "@/hooks/use-write-press";
import type { LandingPlacementRefusal } from "@/lib/composer/landing-placement";
import type { LandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type { HostDirectoryFixture } from "./landing-composer-real-actions-harness";

const { host, createEpic } = sharedComposerMocks();
const LOCAL_HOST_ID = mockLocalHostEntry.hostId;
const LOCAL_ENVIRONMENT: IntroDraftEnvironment = {
  id: "local-marked-task",
  bucket: "local",
  ownerId: null,
  hostId: LOCAL_HOST_ID,
};
const TASK_SPEC: IntroDraftSpec = {
  kind: "task",
  environment: LOCAL_ENVIRONMENT,
  badgeColor: null,
};

type FixturePhase =
  | "fixture-started"
  | "main-started"
  | "projection-saved"
  | "owner-read-held"
  | "signout-delete-held"
  | "admission-started"
  | "owner-answer-returned"
  | "admission-settled"
  | "stamp-observed"
  | "create-dispatched"
  | "draft-removed"
  | "runtime-settled"
  | "duplicate-activity"
  | "disposal-started"
  | "startup-drain-incomplete"
  | "owner-drain-incomplete"
  | "runtime-drain-incomplete"
  | "settlement-drain-incomplete"
  | "projection-drain-incomplete"
  | "main-drain-incomplete"
  | "main-removed"
  | "disposal-finished";

type DrainPhase =
  | "startup-drain-incomplete"
  | "owner-drain-incomplete"
  | "runtime-drain-incomplete"
  | "settlement-drain-incomplete"
  | "projection-drain-incomplete"
  | "main-drain-incomplete";

type AwaitedEvent =
  | "fixture-start"
  | "sign-in"
  | "main-start"
  | "composer-ready"
  | "projection-flush"
  | "initial-owner-query"
  | "hold-start"
  | "deadline-start"
  | "write-press"
  | "owner-read"
  | "hold-release"
  | "admission-start"
  | "signout-delete"
  | "admission-result"
  | "owner-answer"
  | "admission-settled"
  | "deadline-terminal"
  | "owner-query-reset"
  | "settle-reply"
  | "runtime-idle"
  | "draft-removed";

interface ObservedSettlement {
  readonly kind: "settled" | "stale";
  readonly outcome: LandingSendSettlement;
}

interface AdmissionFixture {
  readonly wait: <T>(label: AwaitedEvent, work: Promise<T>) => Promise<T>;
  readonly stampAnswerKind: () => LandingSendsResponse["kind"] | "not-called";
  readonly actualHostCreateCount: () => number;
  readonly settleReply: Promise<ObservedSettlement>;
  readonly runtimeIdle: Promise<void>;
  readonly drain: (work: Promise<unknown>, incomplete: DrainPhase) => Promise<boolean>;
  readonly phase: (name: FixturePhase) => void;
  readonly cancelPending: () => void;
  readonly answerCreate: (answer: unknown) => void;
  readonly id: string;
  readonly windowId: string;
  readonly main: LandingSendsTestMain;
  readonly signIn: RealSignInBinding;
  readonly view: RenderResult;
  readonly ownerReadStarted: Promise<void>;
  readonly provisionalHoldStarted: Promise<{ hold: Promise<void> }>;
  readonly authOwnerAnswer: Promise<HostOwnershipResult>;
  readonly ownerAnswer: (result: HostOwnershipResult) => void;
  readonly answerDirectory: () => void;
  readonly admissionStarted: Promise<{ admission: Promise<LandingPlacementRefusal | null> | null }>;
  readonly admissionSettled: Promise<LandingPlacementRefusal | null>;
  readonly writePress: Promise<WritePress>;
  readonly deadline: Promise<LandingSendDeadline>;
  readonly deadlineTerminal: Promise<void>;
  readonly queryClient: NonNullable<typeof host.composerQueryClient>;
  readonly queryKey: readonly unknown[];
  readonly dispose: () => Promise<void>;
}

function localOwner(hostId: string): HostOwnershipResult {
  return {
    kind: "ok",
    host: {
      hostId,
      owner: { kind: "user", id: "user-a" },
      kind: "personal",
      sharingGeneration: null,
      environmentId: null,
    },
  };
}

function holdQueryUntil(
  queryClient: NonNullable<typeof host.composerQueryClient>,
  queryKey: readonly unknown[],
  matches: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  if (
    queryClient.getQueryCache().find({ queryKey, exact: true }) !== undefined &&
    matches()
  )
    return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let finished = false;
    let unsubscribe = (): void => undefined;
    const finish = (error: unknown): void => {
      if (finished) return;
      finished = true;
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      if (error !== null) reject(error);
      else resolve();
    };
    const onAbort = (): void => finish(signal.reason);
    const check = (): void => {
      if (
        queryClient.getQueryCache().find({ queryKey, exact: true }) ===
          undefined ||
        !matches()
      )
        return;
      finish(null);
    };
    unsubscribe = queryClient.getQueryCache().subscribe(check);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    else check();
  });
}

function queryIs(
  queryClient: NonNullable<typeof host.composerQueryClient>,
  key: readonly unknown[],
  status: string,
  fetchStatus: string,
): boolean {
  const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
  return query?.state.status === status && query.state.fetchStatus === fetchStatus;
}

async function makeAdmissionFixture(
  id: string,
  signal: AbortSignal,
): Promise<AdmissionFixture> {
  let signIn: RealSignInBinding | null = null;
  let main: LandingSendsTestMain | null = null;
  let view: RenderResult | null = null;
  let unregister = (): void => undefined;
  let answerDirectory = (): void => undefined;
  let activeDeadline: LandingSendDeadline | null = null;
  let disposePromise: Promise<void> | null = null;
  let stopStamp = (): void => undefined;
  let stopRuntime = (): void => undefined;
  let finishCreate = async (): Promise<void> => undefined;
  const createAnswer = Promise.withResolvers<unknown>();
  const phases = new Set<FixturePhase>();
  const phase = (name: FixturePhase): void => {
    if (phases.has(name)) return;
    phases.add(name);
    console.info(`[marked-local-admission] ${name}`);
  };
  phase("fixture-started");
  let unfinished = false;
  let lastAwait: AwaitedEvent = "fixture-start";
  const wait = async <T,>(label: AwaitedEvent, work: Promise<T>): Promise<T> => {
    lastAwait = label;
    try {
      return await untilAborted(work, signal);
    } catch (error: unknown) {
      throw new Error(`Admission fixture wait failed: ${label}`, { cause: error });
    }
  };
  const duplicateActivity = (): void => {
    unfinished = true;
    phase("duplicate-activity");
  };
  const drain = async (work: Promise<unknown>, incomplete: DrainPhase): Promise<boolean> => {
    try {
      await untilAborted(work, signal);
      return true;
    } catch (error: unknown) {
      if (!signal.aborted) throw error;
      unfinished = true;
      phase(incomplete);
      return false;
    }
  };
  let projectionDispose = async (): Promise<void> => undefined;
  let projectionDisposed = false;
  let projectionFlushError: unknown = null;
  let originalFetchDescriptor: PropertyDescriptor | undefined;
  let fetchDescriptorCaptured = false;
  const ownerAnswer = Promise.withResolvers<HostOwnershipResult>();
  const cancelPending = (): void => {
    activeDeadline?.expire();
    activeDeadline?.stop();
    ownerAnswer.resolve(localOwner(LOCAL_HOST_ID));
  };
  const dispose = (): Promise<void> => {
    if (disposePromise !== null) return disposePromise;
    disposePromise = (async () => {
      phase("disposal-started");
      let cleanupError: unknown = null;
      const attempt = (operation: () => void): void => {
        try {
          operation();
        } catch (error: unknown) {
          cleanupError ??= error;
        }
      };
      attempt(cancelPending);
      // Only Date is mocked in the expiry control; restore it before draining.
      attempt(() => vi.useRealTimers());
      createAnswer.resolve({ refusal: { message: "cleanup" } });
      attempt(answerDirectory);
      try {
        await finishCreate();
      } catch (error: unknown) {
        unfinished = true;
        phase("settlement-drain-incomplete");
        cleanupError ??= error;
      }
      attempt(stopRuntime);
      attempt(() => view?.unmount());
      attempt(answerDirectory);
      attempt(unregister);
      attempt(__resetNewTaskActionsForTesting);
      attempt(stopStamp);
      attempt(() => signIn?.dispose());
      try {
        try {
          await drain(projectionDispose(), "projection-drain-incomplete");
        } catch (error: unknown) {
          cleanupError ??= error;
        }
        try {
          if (main !== null) {
            main.stop();
            if (!unfinished && !signal.aborted) {
              const serviceDrained = await drain(main.service.flush(), "main-drain-incomplete");
              const diskDrained = serviceDrained && !signal.aborted &&
                await drain(main.disk.flush(), "main-drain-incomplete");
              if (diskDrained && !signal.aborted && !unfinished) {
                if (await drain(rm(main.directory, { recursive: true, force: true }), "main-drain-incomplete"))
                  phase("main-removed");
              } else if (signal.aborted) {
                unfinished = true;
                phase("main-drain-incomplete");
              }
            } else {
              unfinished = true;
              phase("main-drain-incomplete");
            }
          }
        } catch (error: unknown) {
          cleanupError ??= error;
        }
      } finally {
        attempt(cleanup);
        attempt(() => vi.restoreAllMocks());
        if (fetchDescriptorCaptured) {
          attempt(() => {
            if (originalFetchDescriptor === undefined)
              Reflect.deleteProperty(globalThis, "fetch");
            else
              Object.defineProperty(globalThis, "fetch", originalFetchDescriptor);
          });
          fetchDescriptorCaptured = false;
        }
      }
      if (projectionFlushError !== null) cleanupError ??= projectionFlushError;
      if (unfinished) {
        const incomplete = new Error(`Admission fixture teardown is incomplete; last awaited: ${lastAwait}`);
        if (cleanupError !== null)
          throw new AggregateError([cleanupError, incomplete], "Admission fixture cleanup failed");
        throw incomplete;
      }
      if (cleanupError !== null) throw cleanupError;
      phase("disposal-finished");
    })();
    return disposePromise;
  };

  onTestFinished(dispose);
  try {
    originalFetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    fetchDescriptorCaptured = true;
    const signInPromise = createRealSignInBinding().then((created) => {
      if (signal.aborted) {
        created.dispose();
        throw signal.reason;
      }
      return created;
    });
    const activeSignIn = await wait("sign-in", signInPromise);
    signIn = activeSignIn;
    const placement = createAccountHost({});
    placement.signIn("user-a");
    host.placementClient = placement.client;
    host.placementHostId = placement.hostId;
    const directory: HostDirectoryFixture = {
      findById: (hostId) =>
        hostId === LOCAL_HOST_ID
          ? mockLocalHostEntry
          : null,
      refresh: () => Promise.resolve([]),
      getLocalHostId: () => LOCAL_HOST_ID,
      onChange: () => ({ dispose: () => undefined }),
    };
    host.binding = { auth: activeSignIn.auth, directory };

    const mainStart = LandingSendsTestMain.start(null).then(async (started) => {
      if (signal.aborted) {
        started.stop();
        throw signal.reason;
      }
      return started;
    });
    main = await wait("main-start", mainStart);
    phase("main-started");
    const windowId = `admission-${id}`;
    const preload = main.openWindow(windowId);
    let stamped: { readonly epicId: string; readonly sentAt: number } | null = null;
    let stampAnswer: LandingSendsResponse["kind"] | "not-called" = "not-called";
    const settledStamp = Promise.withResolvers<ObservedSettlement>();
    const recordingBridge: LandingSendsBridge = {
      ...preload.landingSends,
      call: (request) => {
        const answer = preload.landingSends.call(request);
        if (request.kind === "stamp" && request.draftId === id)
          stampAnswer = answer.kind;
        if (request.kind === "stamp" && request.draftId === id && answer.kind === "stamped") {
          if (stamped !== null) duplicateActivity();
          else stamped = { epicId: request.stamp.epicId, sentAt: request.stamp.sentAt };
        }
        if (
          request.kind === "settle" && request.draftId === id &&
          stamped !== null && request.epicId === stamped.epicId &&
          request.sentAt === stamped.sentAt &&
          (answer.kind === "settled" || answer.kind === "stale")
        )
          settledStamp.resolve({ kind: answer.kind, outcome: request.outcome });
        return answer;
      },
    };
    installDesktopLandingSends(recordingBridge);
    const stampSubscription = preload.landingSends.onChange((view) => {
      if (view !== null && Object.hasOwn(view.stamps, id)) {
        phase("stamp-observed");
      }
    });
    stopStamp = () => stampSubscription.dispose();
    const projection = createDesktopPerWindowProjectionBridge({
      update: preload.updateWindowState,
    });
    setLandingDraftDesktopProjectionBridge(projection);
    projectionDispose = async () => {
      if (projectionDisposed) return;
      projectionDisposed = true;
      setLandingDraftDesktopProjectionBridge(null);
      if (signal.aborted) {
        unfinished = true;
        phase("projection-drain-incomplete");
        projection.dispose();
        return;
      }
      try {
        await projection.flush();
      } catch (error) {
        projectionFlushError = error;
      } finally {
        projection.dispose();
      }
    };
    applyLandingDraftDesktopProjection(preload.firstSnapshot());
    preload.onSnapshot(applyLandingDraftDesktopProjection);

    const ownerReadStarted = Promise.withResolvers<void>();
    const provisionalHoldStarted = Promise.withResolvers<{ hold: Promise<void> }>();
    const authOwnerAnswer = Promise.withResolvers<HostOwnershipResult>();
    let ownerReads = 0;
    vi.spyOn(activeSignIn.runnerHost, "readHostOwnership").mockImplementation(
      (_bearer, hostId) => {
        if (hostId !== LOCAL_HOST_ID)
          throw new Error(`unexpected owner query for ${hostId}`);
        ownerReads += 1;
        if (ownerReads === 1) return Promise.resolve(localOwner(hostId));
        if (ownerReads === 2) {
          phase("owner-read-held");
          ownerReadStarted.resolve();
          return ownerAnswer.promise;
        }
        throw new Error("unexpected extra local owner read");
      },
    );
    let authReadCount = 0;
    const readAuthOwner = activeSignIn.auth.readHostOwnership.bind(
      activeSignIn.auth,
    );
    vi.spyOn(activeSignIn.auth, "readHostOwnership").mockImplementation(
      async (...args) => {
        const result = await readAuthOwner(...args);
        authReadCount += 1;
        if (authReadCount === 2) {
          phase("owner-answer-returned");
          authOwnerAnswer.resolve(result);
        }
        return result;
      },
    );

    const admissionStarted = Promise.withResolvers<{
      admission: Promise<LandingPlacementRefusal | null> | null;
    }>();
    const admissionSettled = Promise.withResolvers<LandingPlacementRefusal | null>();
    const useActions = actionsModule.useLandingComposerActions;
    vi.spyOn(actionsModule, "useLandingComposerActions").mockImplementation(
      (target) => {
        const actions = useActions(target);
        const admit = actions.admitIntroDraft;
        const wrapped: LandingComposerActions = {
          ...actions,
          admitIntroDraft: (...args) => {
            const result = admit(...args);
            phase("admission-started");
            if (!(result instanceof Promise)) {
              admissionStarted.resolve({ admission: null });
              throw new Error("expected asynchronous owner admission");
            }
            admissionStarted.resolve({ admission: result });
            void result.then(
              (value) => {
                phase("admission-settled");
                admissionSettled.resolve(value);
              },
              () => {
                phase("admission-settled");
                admissionSettled.resolve(null);
              },
            );
            return result;
          },
        };
        return wrapped;
      },
    );

    const sendHold = newTaskActionsModule.newTaskSendHold;
    vi.spyOn(newTaskActionsModule, "newTaskSendHold").mockImplementation(
      (draftId) => {
        const hold = sendHold(draftId);
        if (draftId === id && hold !== null)
          provisionalHoldStarted.resolve({ hold });
        return hold;
      },
    );

    const capturedWritePress = Promise.withResolvers<WritePress>();
    const useWritePress = writePressModule.useWritePress;
    vi.spyOn(writePressModule, "useWritePress").mockImplementation(() => {
      const takeWritePress = useWritePress();
      return () => {
        const press = takeWritePress();
        capturedWritePress.resolve(press);
        return press;
      };
    });

    const deadlineStarted = Promise.withResolvers<LandingSendDeadline>();
    const deadlineTerminal = Promise.withResolvers<void>();
    const startDeadline = deadlineModule.startLandingSendDeadline;
    vi.spyOn(deadlineModule, "startLandingSendDeadline").mockImplementation(
      (startedAt) => {
        const deadline = startDeadline(startedAt);
        activeDeadline = deadline;
        const stop = deadline.stopIfUntransferred.bind(deadline);
        vi.spyOn(deadline, "stopIfUntransferred").mockImplementation(() => {
          stop();
          deadlineTerminal.resolve();
        });
        deadlineStarted.resolve(deadline);
        return deadline;
      },
    );

    useLandingDraftStore.getState().createDraftWithId(id, null);
    const runtime = draftRuntimeRegistry.getOrHydrate(id);
    if (runtime === null) throw new Error("the draft runtime is missing");
    const runtimeSettled = Promise.withResolvers<void>();
    let wasSubmitting = runtime.store.getState().isSubmitting;
    let submitting = wasSubmitting;
    let becameIdle = false;
    stopRuntime = runtime.store.subscribe((state) => {
      if (state.isSubmitting) {
        if (!submitting && becameIdle) duplicateActivity();
        wasSubmitting = true;
      } else if (wasSubmitting) {
        becameIdle = true;
        phase("runtime-settled");
        runtimeSettled.resolve();
      }
      submitting = state.isSubmitting;
    });
    let createCalled = false;
    createEpic.mockImplementation(() => {
      if (createCalled) duplicateActivity();
      createCalled = true;
      phase("create-dispatched");
      return createAnswer.promise;
    });
    finishCreate = async () => {
      if (runtime.store.getState().isSubmitting)
        await drain(runtimeSettled.promise, "runtime-drain-incomplete");
      if (createCalled && stamped === null) {
        unfinished = true;
        phase("settlement-drain-incomplete");
      }
      if (stamped !== null)
        await drain(settledStamp.promise, "settlement-drain-incomplete");
    };
    unregister = registerNewTaskTarget({
      spec: TASK_SPEC,
      environments: [],
      navigate: vi.fn(),
      answered: false,
    });
    let directoryAnswered = false;
    answerDirectory = () => {
      if (directoryAnswered) return;
      directoryAnswered = true;
      unregister();
      unregister = registerNewTaskTarget({
        spec: TASK_SPEC,
        environments: [],
        navigate: vi.fn(),
        answered: true,
      });
    };
    markNewDraftAsNewTask(id);
    view = mountComposerWithHostBinding(id, null, activeSignIn.binding);
    await wait("composer-ready", prepareComposerContent());
    act(() => draftRuntimeRegistry.flush(id));
    await wait("projection-flush", flushLandingDraftProjection());
    const mainCopy = main.windows
      .get(windowId)
      .landingDrafts.find((draft) => draft.id === id);
    if (mainCopy === undefined)
      throw new Error("the main window has not projected the marked draft");
    const rendererDraft = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === id);
    if (rendererDraft === undefined)
      throw new Error("the renderer draft is missing");
    expect(rendererDraft).toMatchObject({
      id,
      content: TYPED,
      intro: { kind: "task", environment: LOCAL_ENVIRONMENT },
    });
    expect(mainCopy.content).toBeNull();
    expect(mainCopy.deviceOnly).toMatchObject({
      content: TYPED,
      intro: { kind: "task", environment: LOCAL_ENVIRONMENT },
    });
    expect(landingDraftFingerprint(rendererDraft)).toBe(
      landingDraftContentFingerprint(TYPED),
    );
    phase("projection-saved");
    const queryClient = host.composerQueryClient;
    if (queryClient === null) throw new Error("composer QueryClient is missing");
    const queryKey = authQueryKeys.hostOwnership(
      activeSignIn.auth,
      "user-a",
      LOCAL_HOST_ID,
    );
    await wait(
      "initial-owner-query",
      holdQueryUntil(
        queryClient,
        queryKey,
        () => queryIs(queryClient, queryKey, "success", "idle"),
        signal,
      ),
    );

    if (main === null || view === null)
      throw new Error("the real composer fixture did not finish mounting");
    return {
      wait,
      stampAnswerKind: () => stampAnswer,
      actualHostCreateCount: () =>
        placement.messenger.calls.filter(({ method }) => method === "epic.create").length,
      settleReply: settledStamp.promise,
      runtimeIdle: runtimeSettled.promise,
      drain,
      phase,
      cancelPending,
      answerCreate: (answer) => createAnswer.resolve(answer),
      id,
      windowId,
      main,
      signIn: activeSignIn,
      view,
      ownerReadStarted: ownerReadStarted.promise,
      provisionalHoldStarted: provisionalHoldStarted.promise,
      authOwnerAnswer: authOwnerAnswer.promise,
      ownerAnswer: (result) => ownerAnswer.resolve(result),
      answerDirectory,
      admissionStarted: admissionStarted.promise,
      admissionSettled: admissionSettled.promise,
      writePress: capturedWritePress.promise,
      deadline: deadlineStarted.promise,
      deadlineTerminal: deadlineTerminal.promise,
      queryClient,
      queryKey,
      dispose,
    };
  } catch (error) {
    if (signal.aborted && (signIn === null || main === null)) {
      unfinished = true;
      phase("startup-drain-incomplete");
    }
    try {
      await dispose();
    } catch (cleanupError: unknown) {
      throw new AggregateError([error, cleanupError], `Admission fixture setup and cleanup failed; last awaited: ${lastAwait}`);
    }
    throw error;
  }
}

function resetLocalOwnerQuery(fixture: AdmissionFixture): Promise<void> {
  let reset: Promise<void> | null = null;
  act(() => {
    reset = fixture.queryClient.resetQueries({
      queryKey: fixture.queryKey,
      exact: true,
    });
  });
  if (reset === null) throw new Error("owner query reset did not start");
  return reset;
}

function press(): void {
  fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
}

describe("a marked local task admitted before Send", () => {
  afterEach(() => {
    useAuthStore.setState({
      status: "signed-out",
      contextMetadata: null,
      profile: null,
    });
    host.placementClient = null;
    host.binding = null;
    setLandingDraftDesktopProjectionBridge(null);
  });

  it(
    "does not submit the original local draft after its sign-in ends during owner admission",
    async ({ signal }) => {
      const fixture = await makeAdmissionFixture(
        "marked-local-stale-press",
        signal,
      );
      onTestFinished(fixture.dispose);
      const originalEra = fixture.signIn.auth.currentAuthEra();
      let signOut: Promise<boolean> | null = null;
      const deleteStarted = Promise.withResolvers<void>();
      const deleteRelease = Promise.withResolvers<void>();
      let ownerReset: Promise<void> | null = null;
      let disposePromise: Promise<void> | null = null;
      const releaseStaleGates = (): void => {
        fixture.cancelPending();
        fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
        deleteRelease.resolve();
      };
      signal.addEventListener("abort", releaseStaleGates, { once: true });
      if (signal.aborted) releaseStaleGates();
      const dispose = (): Promise<void> => {
        if (disposePromise !== null) return disposePromise;
        disposePromise = (async () => {
        releaseStaleGates();
        deleteRelease.resolve();
        try {
          const pending: Promise<unknown>[] = [];
          if (signOut !== null) pending.push(signOut);
          if (ownerReset !== null) pending.push(ownerReset);
          const allOutcomes = Promise.allSettled(pending);
          const completed = await fixture.drain(allOutcomes, "owner-drain-incomplete");
          const outcomes = completed ? await allOutcomes : [];
          const rejected = outcomes.find(
            (outcome): outcome is PromiseRejectedResult =>
              outcome.status === "rejected",
          );
          if (rejected !== undefined) throw rejected.reason;
        } finally {
          await fixture.dispose();
        }
        })();
        return disposePromise;
      };
      onTestFinished(dispose);
      const deleteIfAccount =
        fixture.signIn.runnerHost.tokenStore.deleteIfAccount.bind(
          fixture.signIn.runnerHost.tokenStore,
        );
      vi.spyOn(
        fixture.signIn.runnerHost.tokenStore,
        "deleteIfAccount",
      ).mockImplementation(async (...args) => {
        fixture.phase("signout-delete-held");
        deleteStarted.resolve();
        await deleteRelease.promise;
        return deleteIfAccount(...args);
      });

      try {
        expect(
          screen.getByRole<HTMLButtonElement>("button", {
            name: "Submit landing",
          }).disabled,
        ).toBe(false);

        press();
        const { hold } = await fixture.wait("hold-start", fixture.provisionalHoldStarted);
        const deadline = await fixture.wait("deadline-start", fixture.deadline);
        const originalWritePress = await fixture.wait("write-press", fixture.writePress);
        const originalSignIn = originalWritePress.signIn;
        if (originalSignIn === null)
          throw new Error("the Send did not capture a signed-in write press");
        expect(originalSignIn.isCurrent()).toBe(true);
        const reset = resetLocalOwnerQuery(fixture);
        ownerReset = reset;
        await fixture.wait("owner-read", fixture.ownerReadStarted);
        expect(
          queryIs(fixture.queryClient, fixture.queryKey, "pending", "fetching"),
        ).toBe(true);
        expect(fixture.main.stamps()).toEqual({});
        expect(createEpic).not.toHaveBeenCalled();
        act(() => fixture.answerDirectory());
        await fixture.wait("hold-release", hold);
        const { admission } = await fixture.wait("admission-start", fixture.admissionStarted);
        if (admission === null) throw new Error("expected asynchronous owner admission");
        expect(fixture.main.stamps()).toEqual({});
        expect(createEpic).not.toHaveBeenCalled();

        signOut = fixture.signIn.auth.signOut();
        await fixture.wait("signout-delete", deleteStarted.promise);
        expect(originalSignIn.isCurrent()).toBe(false);
        expect(fixture.signIn.auth.currentAuthEra()).toEqual(originalEra);
        expect(deadline.signal.aborted).toBe(false);
        expect(deadline.pastDeadline()).toBe(false);
        expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-a");
        expect(
          queryIs(fixture.queryClient, fixture.queryKey, "pending", "fetching"),
        ).toBe(true);

        fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
        await expect(fixture.wait("admission-result", admission)).resolves.toBeNull();
        await expect(
          fixture.wait("owner-answer", fixture.authOwnerAnswer),
        ).resolves.toEqual(localOwner(LOCAL_HOST_ID));
        await fixture.wait("admission-settled", fixture.admissionSettled);
        await fixture.wait("deadline-terminal", fixture.deadlineTerminal);
        await fixture.wait("owner-query-reset", reset);

        expect(deadline.signal.aborted).toBe(false);
        expect(deadline.pastDeadline()).toBe(false);
        expect(fixture.main.stamps()).toEqual({});
        expect(createEpic).not.toHaveBeenCalled();
        expect(
          Object.values(useInitialChatHandoffStore.getState().handoffs),
        ).toEqual([]);
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === fixture.id),
        ).toMatchObject({
          id: fixture.id,
          content: TYPED,
          intro: { environment: LOCAL_ENVIRONMENT },
        });
      } finally {
        signal.removeEventListener("abort", releaseStaleGates);
        await dispose();
      }
    },
  );

  it(
    "keeps a separate deadline expiry from dispatching after the owner answer",
    async ({ signal }) => {
      const fixture = await makeAdmissionFixture(
        "marked-local-expired-press",
        signal,
      );
      onTestFinished(fixture.dispose);
      let ownerReset: Promise<void> | null = null;
      let disposePromise: Promise<void> | null = null;
      const releaseOwnerGate = (): void => {
        fixture.cancelPending();
        fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
      };
      signal.addEventListener("abort", releaseOwnerGate, { once: true });
      if (signal.aborted) releaseOwnerGate();
      const dispose = (): Promise<void> => {
        if (disposePromise !== null) return disposePromise;
        disposePromise = (async () => {
          releaseOwnerGate();
          try {
            if (ownerReset !== null)
              await fixture.drain(ownerReset, "owner-drain-incomplete");
          } finally {
            await fixture.dispose();
          }
        })();
        return disposePromise;
      };
      onTestFinished(dispose);
      try {
        vi.useFakeTimers({ toFake: ["Date"] });
        press();
        const { hold } = await fixture.wait("hold-start", fixture.provisionalHoldStarted);
        const deadline = await fixture.wait("deadline-start", fixture.deadline);
        const reset = resetLocalOwnerQuery(fixture);
        ownerReset = reset;
        await fixture.wait("owner-read", fixture.ownerReadStarted);
        expect(
          queryIs(fixture.queryClient, fixture.queryKey, "pending", "fetching"),
        ).toBe(true);
        act(() => fixture.answerDirectory());
        await fixture.wait("hold-release", hold);
        const { admission } = await fixture.wait("admission-start", fixture.admissionStarted);
        if (admission === null) throw new Error("expected asynchronous owner admission");

        act(() => {
          vi.setSystemTime(deadline.startedAt + HELD_LANDING_SEND_DEADLINE_MS);
          // The timer calls this same expiry function; keep main's write timers real.
          deadline.expire();
        });
        expect(deadline.pastDeadline()).toBe(true);
        expect(deadline.signal.aborted).toBe(true);
        await fixture.wait("deadline-terminal", fixture.deadlineTerminal);

        fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
        await expect(fixture.wait("admission-result", admission)).resolves.toBeNull();
        await expect(
          fixture.wait("owner-answer", fixture.authOwnerAnswer),
        ).resolves.toEqual(localOwner(LOCAL_HOST_ID));
        await fixture.wait("admission-settled", fixture.admissionSettled);
        await fixture.wait("owner-query-reset", reset);

        expect(fixture.main.stamps()).toEqual({});
        expect(createEpic).not.toHaveBeenCalled();
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === fixture.id),
        ).toMatchObject({
          id: fixture.id,
          content: TYPED,
          intro: { environment: LOCAL_ENVIRONMENT },
        });
      } finally {
        signal.removeEventListener("abort", releaseOwnerGate);
        await dispose();
      }
    },
  );

  it(
    "creates and consumes the same marked local draft when its owner answer and press are current",
    async ({ signal }) => {
      const fixture = await makeAdmissionFixture(
        "marked-local-current-press",
        signal,
      );
      onTestFinished(fixture.dispose);
      let ownerReset: Promise<void> | null = null;
      let stopDraftWatch = (): void => undefined;
      let disposePromise: Promise<void> | null = null;
      const releaseOwnerGate = (): void => {
        fixture.cancelPending();
        fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
      };
      signal.addEventListener("abort", releaseOwnerGate, { once: true });
      if (signal.aborted) releaseOwnerGate();
      const dispose = (): Promise<void> => {
        if (disposePromise !== null) return disposePromise;
        disposePromise = (async () => {
          releaseOwnerGate();
          stopDraftWatch();
          try {
            if (ownerReset !== null)
              await fixture.drain(ownerReset, "owner-drain-incomplete");
          } finally {
            await fixture.dispose();
          }
        })();
        return disposePromise;
      };
      onTestFinished(dispose);

      try {

        press();
        const { hold } = await fixture.wait("hold-start", fixture.provisionalHoldStarted);
        const deadline = await fixture.wait("deadline-start", fixture.deadline);
        const originalWritePress = await fixture.wait("write-press", fixture.writePress);
        const originalSignIn = originalWritePress.signIn;
        if (originalSignIn === null)
          throw new Error("the Send did not capture a signed-in write press");
        expect(originalSignIn.isCurrent()).toBe(true);
        const reset = resetLocalOwnerQuery(fixture);
        ownerReset = reset;
        await fixture.wait("owner-read", fixture.ownerReadStarted);
        expect(
          queryIs(fixture.queryClient, fixture.queryKey, "pending", "fetching"),
        ).toBe(true);
        act(() => fixture.answerDirectory());
        await fixture.wait("hold-release", hold);
        const { admission } = await fixture.wait("admission-start", fixture.admissionStarted);
        if (admission === null) throw new Error("expected asynchronous owner admission");
        fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
        await expect(fixture.wait("admission-result", admission)).resolves.toBeNull();
        await expect(
          fixture.wait("owner-answer", fixture.authOwnerAnswer),
        ).resolves.toEqual(localOwner(LOCAL_HOST_ID));
        await fixture.wait("admission-settled", fixture.admissionSettled);
        await fixture.wait("owner-query-reset", reset);
        await fixture.wait("deadline-terminal", fixture.deadlineTerminal);
        expect(fixture.stampAnswerKind()).toBe("stamped");
        expect({
          mutationCalls: createEpic.mock.calls.length,
          mockDispatchCount: host.createDispatchHostIds.length,
        }).toEqual({ mutationCalls: 1, mockDispatchCount: 1 });
        expect(host.createDispatchHostIds).toEqual([LOCAL_HOST_ID]);

        expect(originalSignIn.isCurrent()).toBe(true);
        expect(deadline.signal.aborted).toBe(false);
        expect(fixture.main.stamps()[fixture.id]).toMatchObject({
          hostId: LOCAL_HOST_ID,
          accountId: "user-a",
          fingerprint: landingDraftContentFingerprint(TYPED),
        });
        expect(payloadAt(createEpic.mock.calls[0]?.[0], ["owner"])).toBeNull();
        expect(
          useLandingDraftStore.getState().drafts.some(({ id }) => id === fixture.id),
        ).toBe(true);
        const draftRemoved = Promise.withResolvers<void>();
        stopDraftWatch = useLandingDraftStore.subscribe(() => {
          if (
            useLandingDraftStore
              .getState()
              .drafts.every(({ id }) => id !== fixture.id)
          ) {
            fixture.phase("draft-removed");
            draftRemoved.resolve();
          }
        });
        fixture.answerCreate({ roomInfo: null });
        expect(await fixture.wait("settle-reply", fixture.settleReply)).toEqual({
          kind: "settled",
          outcome: "landed",
        });
        await fixture.wait("runtime-idle", fixture.runtimeIdle);
        expect(fixture.actualHostCreateCount()).toBe(0);
        await fixture.wait("draft-removed", draftRemoved.promise);
        stopDraftWatch();
        stopDraftWatch = (): void => undefined;
        expect(
          useLandingDraftStore
            .getState()
            .drafts.every(({ id }) => id !== fixture.id),
        ).toBe(true);
      } finally {
        signal.removeEventListener("abort", releaseOwnerGate);
        await dispose();
      }
    },
  );
});
