import "fake-indexeddb/auto";
import {
  mountComposerWithHostBinding,
  payloadAt,
  prepareComposerContent,
  sharedComposerMocks,
  TYPED,
} from "./landing-composer-real-actions-harness";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  waitFor,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  HELD_LANDING_SEND_DEADLINE_MS,
  type LandingSendsRequest,
  type LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { QueryClientProvider } from "@tanstack/react-query";
import { useRefreshMovedHostOwnership } from "@/hooks/auth/use-host-ownership";
import { scopedPersistKey } from "@/lib/persist/keys";
import {
  useMoveActivityBridge,
  useMovingHost,
  type MoveActivity,
} from "@/stores/settings/move-activity";
import { authQueryKeys } from "@/lib/query-keys";
import * as actionsModule from "@/components/home/hooks/use-landing-composer-actions";
import * as deadlineModule from "@/lib/epics/held-landing-sends";
import * as writePressModule from "@/hooks/use-write-press";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import {
  installDesktopLandingSends,
  type LandingSendsBridge,
} from "@/lib/persist/landing-sends-port";
import { openBoundLandingWindow } from "@/components/home/__tests__/bound-landing-window.fixture";
import { markOpenedDraftAsNewTask } from "@/components/task-bots/intro-drafts";
import {
  flushLandingDraftProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import type { LandingSendDeadline } from "@/lib/epics/held-landing-sends";
import type { WritePress } from "@/hooks/use-write-press";
import type {
  LandingComposerActions,
  LandingPlacementRefusal,
} from "@/components/home/hooks/use-landing-composer-actions";
import type { HostDirectoryFixture } from "./landing-composer-real-actions-harness";

const { host, createEpic } = sharedComposerMocks();
const LOCAL_HOST_ID = mockLocalHostEntry.hostId;
const LOCAL_HOST_ENTRY = {
  hostId: LOCAL_HOST_ID,
  label: mockLocalHostEntry.label,
  kind: "local",
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "0.0.0-mock",
  transportDialability: "dialable",
} as const;

type FixturePhase =
  | "fixture-started"
  | "main-started"
  | "projection-saved"
  | "owner-read-held"
  | "signout-delete-held"
  | "admission-started"
  | "owner-answer-returned"
  | "admission-settled"
  | "delivery-recorded"
  | "create-dispatched"
  | "draft-removed"
  | "runtime-settled"
  | "duplicate-activity"
  | "disposal-started"
  | "startup-drain-incomplete"
  | "owner-drain-incomplete"
  | "runtime-drain-incomplete"
  | "settlement-drain-incomplete"
  | "main-drain-incomplete"
  | "main-removed"
  | "disposal-finished";

type DrainPhase =
  | "startup-drain-incomplete"
  | "owner-drain-incomplete"
  | "runtime-drain-incomplete"
  | "settlement-drain-incomplete"
  | "main-drain-incomplete";

type AwaitedEvent =
  | "fixture-start"
  | "sign-in"
  | "main-start"
  | "composer-ready"
  | "projection-flush"
  | "initial-owner-query"
  | "deadline-start"
  | "write-press"
  | "owner-read"
  | "admission-start"
  | "signout-delete"
  | "admission-result"
  | "owner-answer"
  | "admission-settled"
  | "deadline-terminal"
  | "create-dispatched"
  | "owner-query-reset"
  | "delivery-recorded"
  | "runtime-idle"
  | "draft-removed";

/** Main's record of this draft's delivery, made once its create is accepted. */
interface ObservedDelivery {
  readonly request: Extract<LandingSendsRequest, { kind: "retire-draft" }>;
  readonly answer: LandingSendsResponse["kind"];
}

interface AdmissionFixture {
  readonly wait: <T>(label: AwaitedEvent, work: Promise<T>) => Promise<T>;
  readonly deliveryRequests: () => readonly ObservedDelivery[];
  readonly actualHostCreateCount: () => number;
  readonly delivered: Promise<ObservedDelivery>;
  readonly runtimeIdle: Promise<void>;
  readonly drain: (
    work: Promise<unknown>,
    incomplete: DrainPhase,
  ) => Promise<boolean>;
  readonly phase: (name: FixturePhase) => void;
  readonly cancelPending: () => void;
  readonly answerCreate: (answer: unknown) => void;
  readonly id: string;
  readonly windowId: string;
  readonly main: LandingSendsTestMain;
  readonly signIn: RealSignInBinding;
  readonly view: RenderResult;
  readonly ownerReadStarted: Promise<void>;
  readonly authOwnerAnswer: Promise<HostOwnershipResult>;
  readonly ownerAnswer: (result: HostOwnershipResult) => void;
  readonly admissionStarted: Promise<{
    admission: Promise<LandingPlacementRefusal | null> | null;
  }>;
  readonly admissionSettled: Promise<LandingPlacementRefusal | null>;
  readonly writePress: Promise<WritePress>;
  readonly deadline: Promise<LandingSendDeadline>;
  readonly deadlineTerminal: Promise<void>;
  readonly createDispatched: Promise<void>;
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
    const finish = (error: Error | null): void => {
      if (finished) return;
      finished = true;
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      if (error !== null) reject(error);
      else resolve();
    };
    const onAbort = (): void =>
      finish(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Query hold aborted", { cause: signal.reason }),
      );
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
  const query = queryClient
    .getQueryCache()
    .find({ queryKey: key, exact: true });
  return (
    query?.state.status === status && query.state.fetchStatus === fetchStatus
  );
}

async function makeAdmissionFixture(
  id: string,
  signal: AbortSignal,
): Promise<AdmissionFixture> {
  let signIn: RealSignInBinding | null = null;
  let main: LandingSendsTestMain | null = null;
  let view: RenderResult | null = null;
  let activeDeadline: LandingSendDeadline | null = null;
  let disposePromise: Promise<void> | null = null;
  let closeMain = (_keepDirectory: boolean): Promise<void> => Promise.resolve();
  let stopRuntime = (): void => undefined;
  let finishCreate = (): Promise<void> => Promise.resolve();
  const createAnswer = Promise.withResolvers<unknown>();
  const phases = new Set<FixturePhase>();
  const phase = (name: FixturePhase): void => {
    phases.add(name);
  };
  const reached = (): string => [...phases].join(", ");
  phase("fixture-started");
  let unfinished = false;
  let lastAwait: AwaitedEvent = "fixture-start";
  const wait = async <T,>(
    label: AwaitedEvent,
    work: Promise<T>,
  ): Promise<T> => {
    lastAwait = label;
    try {
      return await untilAborted(work, signal);
    } catch (error: unknown) {
      throw new Error(`Admission fixture wait failed: ${label}`, {
        cause: error,
      });
    }
  };
  const duplicateActivity = (): void => {
    unfinished = true;
    phase("duplicate-activity");
  };
  const drain = async (
    work: Promise<unknown>,
    incomplete: DrainPhase,
  ): Promise<boolean> => {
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
      try {
        await finishCreate();
      } catch (error: unknown) {
        unfinished = true;
        phase("settlement-drain-incomplete");
        cleanupError ??= error;
      }
      attempt(stopRuntime);
      attempt(() => view?.unmount());
      attempt(() => signIn?.dispose());
      try {
        try {
          if (main !== null) {
            // Main keeps its files for inspection when teardown is incomplete.
            const keepDirectory = unfinished || signal.aborted;
            if (
              (await drain(
                closeMain(keepDirectory),
                "main-drain-incomplete",
              )) &&
              !keepDirectory
            )
              phase("main-removed");
            else {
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
              Object.defineProperty(
                globalThis,
                "fetch",
                originalFetchDescriptor,
              );
          });
          fetchDescriptorCaptured = false;
        }
      }
      if (unfinished) {
        const incomplete = new Error(
          `Admission fixture teardown is incomplete; last awaited: ${lastAwait}; phases reached: ${reached()}`,
        );
        if (cleanupError !== null)
          throw new AggregateError(
            [cleanupError, incomplete],
            "Admission fixture cleanup failed",
          );
        throw incomplete;
      }
      if (cleanupError instanceof Error) throw cleanupError;
      if (cleanupError !== null)
        throw new Error("Admission fixture cleanup failed", {
          cause: cleanupError,
        });
      phase("disposal-finished");
    })();
    return disposePromise;
  };

  onTestFinished(dispose);
  try {
    originalFetchDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "fetch",
    );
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
        hostId === LOCAL_HOST_ID ? LOCAL_HOST_ENTRY : null,
      refresh: () => Promise.resolve([]),
      refreshAfterJoinedMiss: () => undefined,
      getLocalHostId: () => LOCAL_HOST_ID,
      onChange: () => ({ dispose: () => undefined }),
    };
    host.binding = { auth: activeSignIn.auth, directory };

    // A desktop Send is confirmed under main's preference admission for the
    // signed-in account, so the window is bound as the app binds it.
    const windowId = `admission-${id}`;
    const bound = await wait(
      "main-start",
      openBoundLandingWindow(signal, {
        accountId: "user-a",
        windowId,
        directory: null,
        bindSends: true,
      }),
    );
    closeMain = (keepDirectory) => bound.close(keepDirectory);
    main = bound.desktop;
    phase("main-started");
    const deliveries: ObservedDelivery[] = [];
    const deliveryRecorded = Promise.withResolvers<ObservedDelivery>();
    const recordingBridge: LandingSendsBridge = {
      ...bound.sends,
      call: (request) => {
        const answer = bound.sends.call(request);
        if (request.kind === "retire-draft" && request.draftId === id) {
          const observed: ObservedDelivery = { request, answer: answer.kind };
          deliveries.push(observed);
          if (
            request.hostDelivered === true &&
            answer.kind === "draft-retired"
          ) {
            phase("delivery-recorded");
            deliveryRecorded.resolve(observed);
          }
        }
        return answer;
      },
    };
    installDesktopLandingSends(recordingBridge);

    const ownerReadStarted = Promise.withResolvers<void>();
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
    const admissionSettled =
      Promise.withResolvers<LandingPlacementRefusal | null>();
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
        const stop = deadline.stop.bind(deadline);
        vi.spyOn(deadline, "stop").mockImplementation(() => {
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
    const createDispatched = Promise.withResolvers<void>();
    createEpic.mockImplementation(() => {
      if (createCalled) duplicateActivity();
      createCalled = true;
      phase("create-dispatched");
      createDispatched.resolve();
      return createAnswer.promise;
    });
    finishCreate = async () => {
      if (runtime.store.getState().isSubmitting)
        await drain(runtimeSettled.promise, "runtime-drain-incomplete");
    };
    markOpenedDraftAsNewTask(id);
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
      intro: { kind: "task" },
    });
    expect(mainCopy.content).toBeNull();
    expect(mainCopy.deviceOnly).toMatchObject({
      content: TYPED,
      intro: { kind: "task" },
    });
    phase("projection-saved");
    const queryClient = host.composerQueryClient;
    if (queryClient === null)
      throw new Error("composer QueryClient is missing");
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

    return {
      wait,
      deliveryRequests: () => deliveries,
      actualHostCreateCount: () =>
        placement.messenger.calls.filter(
          ({ method }) => method === "epic.create",
        ).length,
      delivered: deliveryRecorded.promise,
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
      authOwnerAnswer: authOwnerAnswer.promise,
      ownerAnswer: (result) => ownerAnswer.resolve(result),
      admissionStarted: admissionStarted.promise,
      admissionSettled: admissionSettled.promise,
      writePress: capturedWritePress.promise,
      deadline: deadlineStarted.promise,
      deadlineTerminal: deadlineTerminal.promise,
      createDispatched: createDispatched.promise,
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
      throw new AggregateError(
        [error, cleanupError],
        `Admission fixture setup and cleanup failed; last awaited: ${lastAwait}; phases reached: ${reached()}`,
      );
    }
    throw error;
  }
}

/** What main holds of this draft's delivery, as every window hears it. */
function mainDeliveries(fixture: AdmissionFixture) {
  return fixture.main
    .view()
    .deliveries.filter(({ draftId }) => draftId === fixture.id);
}

function resetLocalOwnerQuery(fixture: AdmissionFixture): Promise<void> {
  const reset: { started: Promise<void> | null } = { started: null };
  act(() => {
    reset.started = fixture.queryClient.resetQueries({
      queryKey: fixture.queryKey,
      exact: true,
    });
  });
  if (reset.started === null)
    throw new Error("owner query reset did not start");
  return reset.started;
}

/**
 * Press Send in the same task the owner read started in. The query tells its
 * observers on a later task, so the composer has not yet drawn the read
 * (`ownerReadPending`, which blocks Send once drawn): Send is accepted, and
 * its admission waits on the read in flight. That window is what this file
 * covers, so a press the composer would refuse fails here, not later as a
 * wait that never ends.
 */
function press(): void {
  const send = screen.getByRole<HTMLButtonElement>("button", {
    name: "Submit landing",
  });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
}

describe("a new task on the person's own computer admitted before Send", () => {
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

  it("holds visible and captured Send when a sibling dispatch goes silent before its verdict", ({
    signal,
  }) => checkSiblingSend("silent", signal));

  it("holds visible and captured Send when a sibling move retired before this window woke", ({
    signal,
  }) => checkSiblingSend("retired", signal));

  async function checkSiblingSend(
    order: "silent" | "retired",
    signal: AbortSignal,
  ) {
    const fixture = await makeAdmissionFixture(order + "-sibling", signal);
    const { queryClient, queryKey } = fixture;
    const bridge = renderHook(
      () => {
        useRefreshMovedHostOwnership("user-a");
        useMoveActivityBridge("user-a");
        return useMovingHost(LOCAL_HOST_ID);
      },
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    const send = () =>
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Submit landing",
      });
    const move: MoveActivity = {
      attemptId: crypto.randomUUID(),
      hostId: LOCAL_HOST_ID,
      hostName: "Atlas",
      userId: "user-a",
      sourceEnvironmentId: "orchard",
      targetEnvironmentId: "personal",
      direction: "team_to_personal",
      destinationKind: "personal",
      commitGeneration: 2,
      acceptanceId: crypto.randomUUID(),
      committed: false,
      stopped: false,
      lastAnswer: Date.now(),
    };
    const key = scopedPersistKey(
      "moving",
      move.userId,
      encodeURIComponent(move.hostId),
    );
    try {
      act(() => {
        queryClient.setQueryData(queryKey, {
          hostId: LOCAL_HOST_ID,
          kind: "machine",
          owner: { kind: "team", id: "t1", name: "Orchard" },
          sharingGeneration: 1,
          environmentId: move.sourceEnvironmentId,
        });
      });
      const prior = vi
        .mocked(actionsModule.useLandingComposerActions)
        .mock.results.at(-1);
      if (prior?.type !== "return") throw new Error("No composer actions");
      const captured = prior.value.resolveOwnerForCreate;
      expect(captured(null)).toMatchObject({ teamId: "t1" });
      expect(send().disabled).toBe(false);

      if (order === "retired") {
        const oldValue = JSON.stringify({
          ...move,
          committed: true,
          lastAnswer: Date.now() - 61_000,
        });
        act(() => {
          window.dispatchEvent(new StorageEvent("storage", { key, oldValue }));
        });
      } else {
        vi.useFakeTimers({ toFake: ["Date"] });
        const newValue = JSON.stringify(move);
        window.localStorage.setItem(key, newValue);
        act(() => {
          window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
        });
        expect(bridge.result.current).toBe(move.attemptId);
        expect(send().disabled).toBe(true);
        act(() => {
          vi.setSystemTime(move.lastAnswer + 60_000);
          document.dispatchEvent(new Event("visibilitychange"));
        });
        vi.useRealTimers();
      }
      expect(bridge.result.current).toBeNull();
      expect(send().disabled).toBe(true);
      const owner = captured({ teamId: "t1", slug: "orchard" });
      expect(owner).toBeInstanceOf(Promise);
      await fixture.wait("owner-read", fixture.ownerReadStarted);
      expect(fixture.actualHostCreateCount()).toBe(0);
      fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
      await expect(owner).resolves.toBeNull();
      await waitFor(() => expect(send().disabled).toBe(false));
    } finally {
      window.localStorage.removeItem(key);
      bridge.unmount();
      await fixture.dispose();
    }
  }

  it("does not submit the new task after its sign-in ends during owner admission", async ({
    signal,
  }) => {
    const fixture = await makeAdmissionFixture("new-task-stale-press", signal);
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
          const completed = await fixture.drain(
            allOutcomes,
            "owner-drain-incomplete",
          );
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

      // The owner read is pending when Send is pressed, so the admission
      // waits for its answer.
      const reset = resetLocalOwnerQuery(fixture);
      ownerReset = reset;
      await fixture.wait("owner-read", fixture.ownerReadStarted);
      expect(
        queryIs(fixture.queryClient, fixture.queryKey, "pending", "fetching"),
      ).toBe(true);

      press();
      const deadline = await fixture.wait("deadline-start", fixture.deadline);
      const originalWritePress = await fixture.wait(
        "write-press",
        fixture.writePress,
      );
      const originalSignIn = originalWritePress.signIn;
      if (originalSignIn === null)
        throw new Error("the Send did not capture a signed-in write press");
      expect(originalSignIn.isCurrent()).toBe(true);
      const { admission } = await fixture.wait(
        "admission-start",
        fixture.admissionStarted,
      );
      if (admission === null)
        throw new Error("expected asynchronous owner admission");
      expect(mainDeliveries(fixture)).toEqual([]);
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
      await expect(
        fixture.wait("admission-result", admission),
      ).resolves.toBeNull();
      await expect(
        fixture.wait("owner-answer", fixture.authOwnerAnswer),
      ).resolves.toEqual(localOwner(LOCAL_HOST_ID));
      await fixture.wait("admission-settled", fixture.admissionSettled);
      await fixture.wait("deadline-terminal", fixture.deadlineTerminal);
      await fixture.wait("owner-query-reset", reset);

      expect(deadline.signal.aborted).toBe(false);
      expect(deadline.pastDeadline()).toBe(false);
      expect(mainDeliveries(fixture)).toEqual([]);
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
        intro: { kind: "task" },
      });
    } finally {
      signal.removeEventListener("abort", releaseStaleGates);
      await dispose();
    }
  });

  it("keeps a separate deadline expiry from dispatching after the owner answer", async ({
    signal,
  }) => {
    const fixture = await makeAdmissionFixture(
      "new-task-expired-press",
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
      const reset = resetLocalOwnerQuery(fixture);
      ownerReset = reset;
      await fixture.wait("owner-read", fixture.ownerReadStarted);
      expect(
        queryIs(fixture.queryClient, fixture.queryKey, "pending", "fetching"),
      ).toBe(true);
      press();
      const deadline = await fixture.wait("deadline-start", fixture.deadline);
      const { admission } = await fixture.wait(
        "admission-start",
        fixture.admissionStarted,
      );
      if (admission === null)
        throw new Error("expected asynchronous owner admission");

      act(() => {
        vi.setSystemTime(deadline.startedAt + HELD_LANDING_SEND_DEADLINE_MS);
        // The timer calls this same expiry function; keep main's write timers real.
        deadline.expire();
      });
      expect(deadline.pastDeadline()).toBe(true);
      expect(deadline.signal.aborted).toBe(true);
      await fixture.wait("deadline-terminal", fixture.deadlineTerminal);

      fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
      await expect(
        fixture.wait("admission-result", admission),
      ).resolves.toBeNull();
      await expect(
        fixture.wait("owner-answer", fixture.authOwnerAnswer),
      ).resolves.toEqual(localOwner(LOCAL_HOST_ID));
      await fixture.wait("admission-settled", fixture.admissionSettled);
      await fixture.wait("owner-query-reset", reset);

      expect(mainDeliveries(fixture)).toEqual([]);
      expect(createEpic).not.toHaveBeenCalled();
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === fixture.id),
      ).toMatchObject({
        id: fixture.id,
        content: TYPED,
        intro: { kind: "task" },
      });
    } finally {
      signal.removeEventListener("abort", releaseOwnerGate);
      await dispose();
    }
  });

  it("creates and consumes the same new task, as Personal, when its owner answer and press are current", async ({
    signal,
  }) => {
    const fixture = await makeAdmissionFixture(
      "new-task-current-press",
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
      const reset = resetLocalOwnerQuery(fixture);
      ownerReset = reset;
      await fixture.wait("owner-read", fixture.ownerReadStarted);
      expect(
        queryIs(fixture.queryClient, fixture.queryKey, "pending", "fetching"),
      ).toBe(true);
      press();
      const deadline = await fixture.wait("deadline-start", fixture.deadline);
      const originalWritePress = await fixture.wait(
        "write-press",
        fixture.writePress,
      );
      const originalSignIn = originalWritePress.signIn;
      if (originalSignIn === null)
        throw new Error("the Send did not capture a signed-in write press");
      expect(originalSignIn.isCurrent()).toBe(true);
      const { admission } = await fixture.wait(
        "admission-start",
        fixture.admissionStarted,
      );
      if (admission === null)
        throw new Error("expected asynchronous owner admission");
      fixture.ownerAnswer(localOwner(LOCAL_HOST_ID));
      await expect(
        fixture.wait("admission-result", admission),
      ).resolves.toBeNull();
      await expect(
        fixture.wait("owner-answer", fixture.authOwnerAnswer),
      ).resolves.toEqual(localOwner(LOCAL_HOST_ID));
      await fixture.wait("admission-settled", fixture.admissionSettled);
      await fixture.wait("owner-query-reset", reset);
      await fixture.wait("deadline-terminal", fixture.deadlineTerminal);
      await fixture.wait("create-dispatched", fixture.createDispatched);
      expect({
        mutationCalls: createEpic.mock.calls.length,
        mockDispatchCount: host.createDispatchHostIds.length,
      }).toEqual({ mutationCalls: 1, mockDispatchCount: 1 });
      expect(host.createDispatchHostIds).toEqual([LOCAL_HOST_ID]);

      expect(originalSignIn.isCurrent()).toBe(true);
      expect(deadline.signal.aborted).toBe(false);
      // Main records the delivery once the host has accepted the create.
      expect(fixture.deliveryRequests()).toEqual([]);
      expect(mainDeliveries(fixture)).toEqual([]);
      expect(payloadAt(createEpic.mock.calls[0]?.[0], ["owner"])).toBeNull();
      expect(
        useLandingDraftStore
          .getState()
          .drafts.some(({ id }) => id === fixture.id),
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
      expect(
        await fixture.wait("delivery-recorded", fixture.delivered),
      ).toMatchObject({
        request: {
          draftId: fixture.id,
          hostDelivered: true,
          confirmedAccountId: "user-a",
          confirmedSource: { kind: "row" },
        },
        answer: "draft-retired",
      });
      expect(fixture.deliveryRequests()).toHaveLength(1);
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
  });
});
