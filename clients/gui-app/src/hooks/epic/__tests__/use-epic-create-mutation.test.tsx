import type { ReactNode } from "react";
import { rm } from "node:fs/promises";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type {
  ListTasksResponse,
  TaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
  type ListCloudTasksRequest,
} from "@/lib/cloud-epic-tasks-query";
import { useEpicCreateForClient } from "@/hooks/epic/use-epic-create-mutation";
import { useHostClient } from "@/lib/host";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  flushLandingDraftProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
  applyLandingDraftDesktopProjection,
} from "@/stores/home/landing-draft-store";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { toast } from "sonner";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  EPIC_CREATE_SEED_HOLD_TIMEOUT_MS,
  clearEpicCreateSeedPending,
  markEpicCreateSeedPending,
  readEpicCreateSeed,
} from "@/lib/worktree/pending-epic-create-seeds";
import {
  HostMethodVersionUnsatisfiedError,
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
  mayHaveReachedHost,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  type ClientFrame,
  type HostFrame,
} from "@traycer/protocol/framework/ws-protocol";
import {
  acceptedCreateOpenAck,
  createQueuedEpicRequester,
  createQueuedEpicRequesterForIdentity,
  writeOpen,
  type CreateMutationSocket,
  type QueuedEpicRequester,
} from "@/hooks/epic/__tests__/queued-epic-create-fixture";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import {
  decideAtDeadline,
  startLandingSendDeadline,
  type LandingSendDeadline,
} from "@/lib/epics/held-landing-sends";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { draftMirrorAttemptSignal } from "@/lib/drafts/draft-mirror-write-lifetime";
import type {
  HostClient,
  HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import type {
  RequestOfMethod,
  RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { SendableEpicCreate } from "@/lib/composer/message-files";

interface TaskWorkspaceInput {
  readonly hostId: string;
  readonly workspacePath: string;
}

interface MakeTaskInput {
  readonly id: string;
  readonly title: string;
  readonly createdBy: string;
  readonly updatedAt: number;
  readonly repos: readonly string[];
  readonly workspaces: readonly TaskWorkspaceInput[];
}

interface CreateEpicMutationContext {
  readonly hostId: string | null;
  readonly userId: string | null;
}

/**
 * The slice of `epic.create`'s variables this suite's captured callbacks
 * actually read.
 *
 * `epic` is NOT optional here even though nothing below asserts on it: the
 * success path arms the create's binding-seed hold timer from `epic.id`, and a
 * hand-rolled variables shape that omits a field the source reads turns a real
 * call into a `TypeError` at run time while compiling clean. Name every field
 * the callbacks touch.
 */
interface CapturedCreateVariables {
  readonly epic: { readonly id: string };
  readonly chat: { readonly chatId: string } | null;
  readonly workspaces: readonly unknown[];
  readonly deadline?: LandingSendDeadline;
  readonly repairSignal?: AbortSignal;
}

type CapturedMutationVariables = SendableEpicCreate & {
  readonly deadline?: LandingSendDeadline;
  readonly deadlineOwnsOutcome?: true;
  readonly repairSignal?: AbortSignal;
  readonly issueCurrent?: (
    client: HostClient<HostRpcRegistry> | null,
  ) => boolean;
};

interface CapturedCreateOptions {
  readonly onMutate: (
    variables: CapturedCreateVariables,
  ) => CreateEpicMutationContext;
  readonly onSuccess: (
    response: { readonly task: TaskLight | null | undefined },
    variables: CapturedCreateVariables,
    ctx: CreateEpicMutationContext,
  ) => void;
  readonly onError: (
    error: HostRpcError,
    variables: CapturedCreateVariables,
    ctx: CreateEpicMutationContext | undefined,
  ) => void;
}

interface CapturedMutationConfig {
  readonly options: CapturedCreateOptions;
  readonly mapDispatchError: (
    cause: unknown,
    variables: CapturedMutationVariables,
  ) => unknown;
  readonly mapVariables: (
    variables: CapturedMutationVariables,
  ) => RequestOfMethod<HostRpcRegistry, "epic.create">;
  readonly dispatchSignalFor: (
    variables: CapturedMutationVariables,
  ) => AbortSignal | undefined;
  readonly idempotencyKey: (
    variables: CapturedMutationVariables,
  ) => string | null;
  readonly requiredHostMethodVersion: (
    variables: CapturedMutationVariables,
  ) => RequiredHostMethodVersion | null;
}

const testState = vi.hoisted(() => ({
  activeHostId: "host-1",
  requestContextUserId: "user-1",
  useRealHostMutation: false,
  capturedOptions: null as CapturedCreateOptions | null,
  directoryEntries: [] as readonly HostDirectoryEntry[],
  capturedMapDispatchError: null as
    | ((cause: unknown, variables: CapturedMutationVariables) => unknown)
    | null,
  capturedMapVariables: null as CapturedMutationConfig["mapVariables"] | null,
  capturedDispatchSignalFor: null as
    | CapturedMutationConfig["dispatchSignalFor"]
    | null,
  capturedIdempotencyKey: null as
    | CapturedMutationConfig["idempotencyKey"]
    | null,
  capturedRequiredHostMethodVersion: null as
    | CapturedMutationConfig["requiredHostMethodVersion"]
    | null,
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    getActiveHostId: () => testState.activeHostId,
    getRequestContextUserId: () => testState.requestContextUserId,
  }),
}));

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostMutation: (
      args: Parameters<typeof actual.useHostMutation>[0] &
        CapturedMutationConfig,
    ) => {
      if (testState.useRealHostMutation) return actual.useHostMutation(args);
      testState.capturedOptions = args.options;
      testState.capturedMapDispatchError = args.mapDispatchError;
      testState.capturedMapVariables = args.mapVariables;
      testState.capturedDispatchSignalFor = args.dispatchSignalFor;
      testState.capturedIdempotencyKey = args.idempotencyKey;
      testState.capturedRequiredHostMethodVersion =
        args.requiredHostMethodVersion;
      return { mutate: vi.fn(), isPending: false };
    },
  };
});

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: testState.directoryEntries }),
}));

vi.mock("sonner", () => {
  const base = vi.fn();
  return {
    toast: Object.assign(base, {
      error: vi.fn(),
      success: vi.fn(),
    }),
  };
});

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function makeTask(input: MakeTaskInput): TaskLight {
  return {
    epic: {
      light: {
        id: input.id,
        title: input.title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: input.updatedAt,
        updatedAt: input.updatedAt,
        createdBy: input.createdBy,
        version: "1",
      },
      permission: null,
      repos: input.repos.map((repo) => {
        const [owner, repoName] = repo.split("/");
        return {
          task: { taskId: input.id, taskType: "epic" as const },
          repoIdentifier: {
            owner,
            repo: repoName,
          },
          createdAt: input.updatedAt,
          createdBy: input.createdBy,
        };
      }),
      workspaces: input.workspaces.map((workspace) => ({
        task: { taskId: input.id, taskType: "epic" as const },
        hostId: workspace.hostId,
        workspacePath: workspace.workspacePath,
        createdAt: input.updatedAt,
      })),
      roomInfo: null,
    },
    phase: null,
  };
}

function taskIds(response: ListTasksResponse | undefined): readonly string[] {
  return response?.tasks.map((task) => task.epic?.light?.id ?? "") ?? [];
}

function repoFacetLabels(
  response: ListTasksResponse | undefined,
): readonly string[] {
  return (
    response?.facets?.repos.map(
      (facet) => `${facet.repoIdentifier.owner}/${facet.repoIdentifier.repo}`,
    ) ?? []
  );
}

function acceptedKeyedRetryOpenAck(): HostFrame {
  const ack = acceptedCreateOpenAck();
  if (ack.kind !== "openAck")
    throw new Error("expected the accepted create open acknowledgement");
  return {
    ...ack,
    capabilities: [UNARY_CAPABILITY_IDEMPOTENCY_KEY],
  };
}

type TransportCompletionOutcome =
  | { readonly kind: "resolved" }
  | { readonly kind: "rejected"; readonly error: unknown };

function observeTransportCompletion(
  completion: Promise<unknown>,
): Promise<TransportCompletionOutcome> {
  return completion.then(
    () => ({ kind: "resolved" as const }),
    (error: unknown) => ({ kind: "rejected" as const, error }),
  );
}

async function nextSocketBeforeMutationSettles<Value>(input: {
  readonly nextSocket: () => Promise<CreateMutationSocket>;
  readonly result: Promise<
    | { readonly kind: "resolved"; readonly value: Value }
    | { readonly kind: "rejected"; readonly error: unknown }
  >;
}): Promise<CreateMutationSocket> {
  const startup = await Promise.race([
    input.nextSocket().then((socket) => ({ kind: "socket" as const, socket })),
    input.result.then((outcome) => ({ kind: "result" as const, outcome })),
  ]);
  if (startup.kind === "socket") return startup.socket;
  if (startup.outcome.kind === "rejected") throw startup.outcome.error;
  throw new Error("the mutation settled before opening its host transport");
}

function startAbsentDeadlineLookup(input: {
  readonly epicId: string;
  readonly hostId: string;
}): {
  readonly lookupStarted: Promise<{
    readonly method: string;
    readonly taskIds: readonly string[];
  }>;
  readonly result: Promise<
    "landed" | "deadline-absent" | "deadline-given-up" | "awaiting-readiness"
  >;
  readonly releaseLookup: () => void;
} {
  const lookupStarted = Promise.withResolvers<{
    readonly method: string;
    readonly taskIds: readonly string[];
  }>();
  const lookupGate = Promise.withResolvers<void>();
  const deadlineLookup = (async (
    method: string,
    params: { readonly taskIds: readonly string[] },
  ) => {
    lookupStarted.resolve({ method, taskIds: params.taskIds });
    await lookupGate.promise;
    return {
      tasks: Object.fromEntries(
        params.taskIds.map((taskId) => [
          taskId,
          { status: "confirmed-absent" },
        ]),
      ),
    };
  }) as HostRequester<HostRpcRegistry>["request"];
  const result = decideAtDeadline(
    {
      accountId: "user-1",
      hostId: input.hostId,
      epicId: input.epicId,
      lookupBudget: "transport",
    },
    {
      clientFor: (hostId) =>
        hostId === input.hostId
          ? { request: deadlineLookup, requestWithSignal: deadlineLookup }
          : null,
    },
    Date.now() + HELD_LANDING_SEND_DEADLINE_MS,
  );
  return {
    lookupStarted: lookupStarted.promise,
    result,
    releaseLookup: () => lookupGate.resolve(),
  };
}

interface QueueCaseResources {
  main: LandingSendsTestMain | null;
  unmount: (() => void) | null;
  deadline: LandingSendDeadline | null;
  releaseLookup: (() => void) | null;
  releaseRetry: (() => void) | null;
  result: Promise<unknown> | null;
  lookup: Promise<unknown> | null;
  transport: Promise<unknown> | null;
  flushProjection: (() => Promise<void>) | null;
  disposeProjection: (() => void) | null;
}

/** Own each started request even if a test aborts before it observes the socket. */
/** Run a case's cleanup after its body, reporting both failures when both fail. */
async function finishOwnedCase(
  finish: () => Promise<void>,
  bodyFailed: boolean,
  bodyError: unknown,
  message: string,
): Promise<void> {
  try {
    await finish();
  } catch (error: unknown) {
    if (bodyFailed) throw new AggregateError([bodyError, error], message);
    throw error;
  }
  if (bodyFailed) throw bodyError;
}

function ownQueueCase(
  signal: AbortSignal,
  queue: QueuedEpicRequester,
  queryClient: QueryClient,
  otherQueues: readonly QueuedEpicRequester[],
) {
  const queues = [queue, ...otherQueues];
  const previousAuth = useAuthStore.getState();
  const resources: QueueCaseResources = {
    main: null,
    unmount: null,
    deadline: null,
    releaseLookup: null,
    releaseRetry: null,
    result: null,
    lookup: null,
    transport: null,
    flushProjection: null,
    disposeProjection: null,
  };
  const interrupted = Promise.withResolvers<void>();
  const requests: Promise<void>[] = [];
  const errors: unknown[] = [];
  let startup: Promise<LandingSendsTestMain> | null = null;
  let incomplete = false;
  let cleanupStarted = false;
  let released = false;
  let lateRequest = false;
  let cleanupPhase = "not-started";
  const removal: { state: "not-started" | "pending" | "completed" | "failed" } =
    { state: "not-started" };
  let finishPromise: Promise<void> | null = null;
  const attempt = (operation: () => void): void => {
    try {
      operation();
    } catch (error: unknown) {
      incomplete = true;
      errors.push(error);
    }
  };
  const stopRequests = queues.map((item) =>
    item.onRequest((request) => {
      if (cleanupStarted) lateRequest = true;
      requests.push(
        request.completion.then(
          () => undefined,
          () => undefined,
        ),
      );
    }),
  );
  const release = (): void => {
    if (released) return;
    released = true;
    attempt(() => resources.releaseRetry?.());
    attempt(() => resources.releaseLookup?.());
    attempt(() => resources.unmount?.());
    for (const item of queues) attempt(() => item.requester.dispose());
    attempt(() => resources.deadline?.stop());
    if (resources.disposeProjection !== null)
      attempt(() => setLandingDraftDesktopProjectionBridge(null));
    attempt(() => {
      if (vi.isFakeTimers()) vi.clearAllTimers();
    });
    attempt(() => vi.useRealTimers());
  };
  const onAbort = (): void => {
    cleanupStarted = true;
    incomplete = true;
    release();
    attempt(() => resources.disposeProjection?.());
    resources.disposeProjection = null;
    attempt(() => resources.main?.stop());
    for (const item of queues)
      for (const socket of item.sockets()) attempt(() => socket.drop());
    interrupted.resolve();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  const wait = async <T,>(pending: Promise<T>): Promise<T> => {
    void pending.catch(() => undefined);
    signal.throwIfAborted();
    const outcome = await Promise.race([
      pending.then((value) => ({ kind: "value" as const, value })),
      interrupted.promise.then(() => ({ kind: "aborted" as const })),
    ]);
    if (outcome.kind === "aborted") throw signal.reason;
    signal.throwIfAborted();
    return outcome.value;
  };
  const acquireMain = (): Promise<LandingSendsTestMain> => {
    signal.throwIfAborted();
    if (cleanupStarted) throw new Error("queue teardown already started");
    startup = LandingSendsTestMain.start(null).then(
      (main) => {
        if (signal.aborted || cleanupStarted) {
          incomplete = true;
          main.stop();
          throw new Error("queue main acquired after teardown started");
        }
        resources.main = main;
        return main;
      },
      (error: unknown) => {
        incomplete = true;
        throw error;
      },
    );
    return wait(startup);
  };
  // Abort and teardown state change across awaits: read them through calls so
  // one check does not narrow them for the rest of a phase.
  const aborted = (): boolean => signal.aborted;
  const canContinue = (): boolean => !signal.aborted && !incomplete;
  const drain = async (start: () => Promise<unknown>): Promise<void> => {
    if (aborted()) {
      incomplete = true;
      return;
    }
    try {
      const done = await Promise.race([
        start().then(() => true),
        interrupted.promise.then(() => false),
      ]);
      if (!done) incomplete = true;
    } catch (error: unknown) {
      incomplete = true;
      errors.push(error);
    }
  };
  const allRequestCount = (): number =>
    queues.reduce((total, item) => total + item.requestCompletions().length, 0);
  const settleOwnedOperations = async (): Promise<void> => {
    const owned = [
      startup,
      resources.result,
      resources.lookup,
      resources.transport,
      ...requests,
    ].filter((item) => item !== null);
    cleanupPhase = "owned-operations";
    if (aborted()) {
      incomplete = true;
      return;
    }
    const all = Promise.allSettled(owned);
    await drain(() => all);
    if (aborted()) return;
    const outcomes = await all;
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") {
        incomplete = true;
        errors.push(outcome.reason);
      }
    }
  };
  const flushProjectionForTeardown = async (): Promise<void> => {
    const beforeProjection = resources.main;
    if (!aborted() && beforeProjection !== null) {
      cleanupPhase = "disk-before-projection";
      await drain(() => beforeProjection.disk.flush());
    }
    cleanupPhase = "projection-flush";
    const flushProjection = resources.flushProjection;
    if (!aborted() && flushProjection !== null) await drain(flushProjection);
  };
  const releaseSharedState = (): void => {
    cleanupPhase = "projection-dispose";
    attempt(() => resources.disposeProjection?.());
    resources.disposeProjection = null;
    for (const item of queues) attempt(() => item.releaseIdle());
    attempt(() => useAuthStore.setState(previousAuth));
    attempt(() => {
      testState.useRealHostMutation = false;
    });
    attempt(() => queryClient.clear());
    for (const stop of stopRequests) attempt(stop);
  };
  const removeDirectory = (main: LandingSendsTestMain): Promise<void> => {
    removal.state = "pending";
    const work = rm(main.directory, { recursive: true, force: true }).then(
      () => {
        removal.state = "completed";
      },
      (error: unknown) => {
        removal.state = "failed";
        throw error;
      },
    );
    void work.catch(() => undefined);
    return work;
  };
  const teardownMain = async (requestCount: number): Promise<void> => {
    const main = resources.main;
    if (main === null) return;
    cleanupPhase = "main-stop";
    attempt(() => main.stop());
    if (!canContinue()) {
      incomplete = true;
      return;
    }
    cleanupPhase = "service-flush";
    await drain(() => main.service.flush());
    if (canContinue()) {
      cleanupPhase = "disk-flush";
      await drain(() => main.disk.flush());
    }
    if (allRequestCount() !== requestCount) incomplete = true;
    if (canContinue()) {
      cleanupPhase = "durability-check";
      attempt(() => {
        if (
          !main.service.isDrained() ||
          main.service.unsavedStores().length > 0 ||
          !main.disk.isDrained()
        ) {
          incomplete = true;
          errors.push(
            new Error("queued create main has unfinished or unsaved writes"),
          );
        }
      });
    }
    if (canContinue() && errors.length === 0 && !lateRequest) {
      cleanupPhase = "remove-directory";
      await drain(() => removeDirectory(main));
    }
  };
  const reportTeardown = (): void => {
    const removalDisposition = (): string =>
      removal.state === "pending" ? "uncertain" : removal.state;
    if (incomplete || aborted())
      errors.push(
        new Error(
          `queued create fixture teardown incomplete: ${cleanupPhase}; removal=${removalDisposition()}`,
        ),
      );
    if (errors.length > 0)
      throw new AggregateError(
        errors,
        incomplete || aborted()
          ? `queued create fixture cleanup failed: teardown incomplete: ${cleanupPhase}; removal=${removalDisposition()}`
          : "queued create fixture cleanup failed",
      );
  };
  const finish = (): Promise<void> => {
    if (finishPromise !== null) return finishPromise;
    cleanupStarted = true;
    const finished = Promise.withResolvers<void>();
    finishPromise = finished.promise;
    void (async () => {
      release();
      await settleOwnedOperations();
      await flushProjectionForTeardown();
      releaseSharedState();
      const requestCount = allRequestCount();
      if (lateRequest || requestCount !== requests.length) incomplete = true;
      await teardownMain(requestCount);
      if (allRequestCount() !== requestCount) incomplete = true;
      signal.removeEventListener("abort", onAbort);
      reportTeardown();
    })().then(finished.resolve, finished.reject);
    return finishPromise;
  };
  onTestFinished(finish);
  return { resources, wait, acquireMain, finish };
}

describe("useEpicCreateForClient", () => {
  beforeEach(() => {
    testState.activeHostId = "host-1";
    testState.requestContextUserId = "user-1";
    testState.capturedOptions = null;
    testState.capturedMapDispatchError = null;
    testState.capturedMapVariables = null;
    testState.capturedDispatchSignalFor = null;
    testState.capturedIdempotencyKey = null;
    testState.capturedRequiredHostMethodVersion = null;
    testState.useRealHostMutation = false;
  });

  it("patches every matching cloud task cache for the active host and user", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const defaultRequest: ListCloudTasksRequest = LIST_CLOUD_TASKS_REQUEST;
    const mineRequest: ListCloudTasksRequest = {
      ...LIST_CLOUD_TASKS_REQUEST,
      filters: { ownershipScopes: ["mine"] },
    };
    const sharedRequest: ListCloudTasksRequest = {
      ...LIST_CLOUD_TASKS_REQUEST,
      filters: { ownershipScopes: ["shared"] },
    };
    const queryRequest: ListCloudTasksRequest = {
      ...LIST_CLOUD_TASKS_REQUEST,
      filters: { query: "unmatched" },
      sort: "relevance",
    };
    const oldTask = makeTask({
      id: "old",
      title: "Old epic",
      createdBy: "user-1",
      updatedAt: 1,
      repos: [],
      workspaces: [],
    });
    const createdTask = makeTask({
      id: "new",
      title: "New epic",
      createdBy: "user-1",
      updatedAt: 2,
      repos: [],
      workspaces: [],
    });

    for (const request of [
      defaultRequest,
      mineRequest,
      sharedRequest,
      queryRequest,
    ]) {
      queryClient.setQueryData<ListTasksResponse>(
        cloudEpicTasksQueryKey("host-1", "user-1", request),
        { tasks: [oldTask], hasMore: false },
      );
    }

    renderHook(() => useEpicCreateForClient(useHostClient()), {
      wrapper: makeWrapper(queryClient),
    });
    const options = testState.capturedOptions;
    if (options === null) throw new Error("expected mutation options");

    const track = vi.spyOn(Analytics.getInstance(), "track");
    track.mockClear();
    const stagedVariables = {
      epic: { id: "epic-1" },
      chat: null,
      workspaces: [],
    };
    options.onSuccess(
      { task: createdTask },
      stagedVariables,
      options.onMutate(stagedVariables),
    );

    // The started/created pair must agree on the mode derived from the SAME
    // variables - a mismatch would corrupt the task-creation funnel.
    expect(track).toHaveBeenCalledWith(AnalyticsEvent.TaskCreationStarted, {
      source: "direct_ui",
      mode: "chat",
      workspace_count: 0,
    });
    expect(track).toHaveBeenCalledWith(AnalyticsEvent.TaskCreated, {
      mode: "chat",
    });
    track.mockRestore();

    expect(
      taskIds(
        queryClient.getQueryData(
          cloudEpicTasksQueryKey("host-1", "user-1", defaultRequest),
        ),
      ),
    ).toEqual(["new", "old"]);
    expect(
      taskIds(
        queryClient.getQueryData(
          cloudEpicTasksQueryKey("host-1", "user-1", mineRequest),
        ),
      ),
    ).toEqual(["new", "old"]);
    expect(
      taskIds(
        queryClient.getQueryData(
          cloudEpicTasksQueryKey("host-1", "user-1", sharedRequest),
        ),
      ),
    ).toEqual(["old"]);
    expect(
      taskIds(
        queryClient.getQueryData(
          cloudEpicTasksQueryKey("host-1", "user-1", queryRequest),
        ),
      ),
    ).toEqual(["old"]);
  });

  it("keeps pinned cached tasks ahead of a newly created task", () => {
    const queryClient = new QueryClient();
    const pinnedTask = {
      ...makeTask({
        id: "pinned",
        title: "Pinned epic",
        createdBy: "user-1",
        updatedAt: 1,
        repos: [],
        workspaces: [],
      }),
      pinned: true,
    };
    const createdTask = makeTask({
      id: "new",
      title: "New epic",
      createdBy: "user-1",
      updatedAt: 2,
      repos: [],
      workspaces: [],
    });
    const queryKey = cloudEpicTasksQueryKey(
      "host-1",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    queryClient.setQueryData<ListTasksResponse>(queryKey, {
      tasks: [pinnedTask],
      hasMore: false,
    });
    renderHook(() => useEpicCreateForClient(useHostClient()), {
      wrapper: makeWrapper(queryClient),
    });
    const options = testState.capturedOptions;
    if (options === null) throw new Error("expected mutation options");

    const stagedVariables = {
      epic: { id: "epic-1" },
      chat: null,
      workspaces: [],
    };
    options.onSuccess(
      { task: createdTask },
      stagedVariables,
      options.onMutate(stagedVariables),
    );

    expect(taskIds(queryClient.getQueryData(queryKey))).toEqual([
      "pinned",
      "new",
    ]);
  });

  it.each([
    { sort: "recent", activity: true },
    { sort: "recent", activity: false },
    { sort: "last-viewed", activity: false },
  ] as const)(
    "keeps $sort order on creation (activity keys $activity)",
    ({ sort, activity }) => {
      const queryClient = new QueryClient();
      const task = (id: string, updatedAt: number) =>
        makeTask({
          id,
          title: id,
          createdBy: "user-1",
          updatedAt,
          repos: [],
          workspaces: [],
        });
      const queryKey = cloudEpicTasksQueryKey("host-1", "user-1", {
        ...LIST_CLOUD_TASKS_REQUEST,
        sort,
      });
      queryClient.setQueryData<ListTasksResponse>(queryKey, {
        tasks: [
          { ...task("activity-a", 10), ...(activity ? { recentAt: 300 } : {}) },
          {
            ...task("activity-b", 200),
            ...(activity ? { recentAt: 250 } : {}),
          },
        ],
        hasMore: false,
      });
      renderHook(() => useEpicCreateForClient(useHostClient()), {
        wrapper: makeWrapper(queryClient),
      });
      const options = testState.capturedOptions;
      if (options === null) throw new Error("expected mutation options");
      const stagedVariables = {
        epic: { id: "epic-1" },
        chat: null,
        workspaces: [],
      };
      options.onSuccess(
        { task: task("created", 400) },
        stagedVariables,
        options.onMutate(stagedVariables),
      );

      expect(taskIds(queryClient.getQueryData(queryKey))).toEqual([
        "created",
        "activity-a",
        "activity-b",
      ]);
      if (activity) {
        const delayed = { ...stagedVariables, epic: { id: "delayed" } };
        options.onSuccess(
          { task: task("delayed", 275) },
          delayed,
          options.onMutate(delayed),
        );
        expect(taskIds(queryClient.getQueryData(queryKey))).toEqual([
          "created",
          "activity-a",
          "delayed",
          "activity-b",
        ]);
      }
    },
  );

  it("lands a new task atop a created-desc page below pinned rows, whatever an existing row's updatedAt", () => {
    const queryClient = new QueryClient();
    const task = (id: string, createdAt: number, updatedAt: number) => {
      const base = makeTask({
        id,
        title: id,
        createdBy: "user-1",
        updatedAt,
        repos: [],
        workspaces: [],
      });
      const epic = base.epic;
      if (epic === null || epic === undefined || !epic.light) {
        throw new Error("no epic");
      }
      return {
        ...base,
        epic: { ...epic, light: { ...epic.light, createdAt } },
      };
    };
    const pinnedOld = { ...task("pinned", 1, 1), pinned: true };
    // Created before the new task but touched long after it.
    const lateEdit = task("late-edit", 5, 1000);
    const request = {
      ...LIST_CLOUD_TASKS_REQUEST,
      sort: "created-desc" as const,
    };
    const queryKey = cloudEpicTasksQueryKey("host-1", "user-1", request);
    queryClient.setQueryData<ListTasksResponse>(queryKey, {
      tasks: [pinnedOld, lateEdit],
      hasMore: false,
    });
    renderHook(() => useEpicCreateForClient(useHostClient()), {
      wrapper: makeWrapper(queryClient),
    });
    const options = testState.capturedOptions;
    if (options === null) throw new Error("expected mutation options");

    const stagedVariables = {
      epic: { id: "epic-1" },
      chat: null,
      workspaces: [],
    };
    options.onSuccess(
      { task: task("new", 10, 10) },
      stagedVariables,
      options.onMutate(stagedVariables),
    );

    expect(taskIds(queryClient.getQueryData(queryKey))).toEqual([
      "pinned",
      "new",
      "late-edit",
    ]);
  });

  it("patches cached facets only when the created task matches the cache request", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const defaultRequest: ListCloudTasksRequest = LIST_CLOUD_TASKS_REQUEST;
    const repoFilteredRequest: ListCloudTasksRequest = {
      ...LIST_CLOUD_TASKS_REQUEST,
      filters: {
        repoIdentifiers: [{ owner: "traycer", repo: "gui-app" }],
        repoMatchMode: "any",
      },
    };
    const oldTask = makeTask({
      id: "old",
      title: "Old epic",
      createdBy: "user-1",
      updatedAt: 1,
      repos: ["traycer/gui-app"],
      workspaces: [],
    });
    const createdTask = makeTask({
      id: "new",
      title: "New epic",
      createdBy: "user-1",
      updatedAt: 2,
      repos: ["traycer/host"],
      workspaces: [{ hostId: "host-1", workspacePath: "/Users/me/host" }],
    });
    const initialFacets: NonNullable<ListTasksResponse["facets"]> = {
      repos: [
        {
          repoIdentifier: { owner: "traycer", repo: "gui-app" },
          count: 1,
        },
      ],
      workspaces: [],
      ownershipScopes: [
        { value: "mine", count: 1 },
        { value: "shared", count: 0 },
      ],
    };

    queryClient.setQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey("host-1", "user-1", defaultRequest),
      { tasks: [oldTask], hasMore: false, facets: initialFacets },
    );
    queryClient.setQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey("host-1", "user-1", repoFilteredRequest),
      { tasks: [oldTask], hasMore: false, facets: initialFacets },
    );

    renderHook(() => useEpicCreateForClient(useHostClient()), {
      wrapper: makeWrapper(queryClient),
    });
    const options = testState.capturedOptions;
    if (options === null) throw new Error("expected mutation options");

    const stagedVariables = {
      epic: { id: "epic-1" },
      chat: null,
      workspaces: [],
    };
    options.onSuccess(
      { task: createdTask },
      stagedVariables,
      options.onMutate(stagedVariables),
    );

    const defaultResponse = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey("host-1", "user-1", defaultRequest),
    );
    expect(taskIds(defaultResponse)).toEqual(["new", "old"]);
    expect(repoFacetLabels(defaultResponse)).toEqual([
      "traycer/gui-app",
      "traycer/host",
    ]);
    expect(defaultResponse?.facets?.workspaces).toEqual([
      {
        workspaceIdentifier: {
          hostId: "host-1",
          workspacePath: "/Users/me/host",
        },
        count: 1,
      },
    ]);
    expect(defaultResponse?.facets?.ownershipScopes).toEqual([
      { value: "mine", count: 2 },
      { value: "shared", count: 0 },
    ]);

    const repoFilteredResponse = queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey("host-1", "user-1", repoFilteredRequest),
    );
    expect(taskIds(repoFilteredResponse)).toEqual(["old"]);
    expect(repoFacetLabels(repoFilteredResponse)).toEqual(["traycer/gui-app"]);
    expect(repoFilteredResponse?.facets?.workspaces).toEqual([]);
    expect(repoFilteredResponse?.facets?.ownershipScopes).toEqual([
      { value: "mine", count: 1 },
      { value: "shared", count: 0 },
    ]);
  });

  it("does not optimistically insert a newly created plain task into a taskKinds- or label-filtered History cache", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const unfilteredKey = cloudEpicTasksQueryKey(
      "host-1",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const factoryFilteredKey = cloudEpicTasksQueryKey("host-1", "user-1", {
      ...LIST_CLOUD_TASKS_REQUEST,
      filters: { taskKinds: ["factory"], labelMatchMode: "any" },
    });
    const labelFilteredKey = cloudEpicTasksQueryKey("host-1", "user-1", {
      ...LIST_CLOUD_TASKS_REQUEST,
      filters: { labelNames: ["Ops"], labelMatchMode: "any" },
    });
    const existingTask = makeTask({
      id: "existing",
      title: "Existing task",
      createdBy: "user-1",
      updatedAt: 1,
      repos: [],
      workspaces: [],
    });
    const createdTask = makeTask({
      id: "new-plain",
      title: "New plain task",
      createdBy: "user-1",
      updatedAt: 2,
      repos: [],
      workspaces: [],
    });

    for (const key of [unfilteredKey, factoryFilteredKey, labelFilteredKey]) {
      queryClient.setQueryData<ListTasksResponse>(key, {
        tasks: [existingTask],
        hasMore: false,
      });
    }

    renderHook(() => useEpicCreateForClient(useHostClient()), {
      wrapper: makeWrapper(queryClient),
    });
    const options = testState.capturedOptions;
    if (options === null) throw new Error("expected mutation options");

    const stagedVariables = {
      epic: { id: "new-plain" },
      chat: null,
      workspaces: [],
    };
    options.onSuccess(
      { task: createdTask },
      stagedVariables,
      options.onMutate(stagedVariables),
    );

    expect(taskIds(queryClient.getQueryData(unfilteredKey))).toEqual([
      "new-plain",
      "existing",
    ]);
    expect(taskIds(queryClient.getQueryData(factoryFilteredKey))).toEqual([
      "existing",
    ]);
    expect(taskIds(queryClient.getQueryData(labelFilteredKey))).toEqual([
      "existing",
    ]);
  });

  it("preserves an existing generated title when the live epic session is gone", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const cachedGeneratedTask = makeTask({
      id: "new",
      title: "Generated history title",
      createdBy: "user-1",
      updatedAt: 2,
      repos: [],
      workspaces: [],
    });
    const staleCreateResponseTask = makeTask({
      id: "new",
      title: "Initial user prompt",
      createdBy: "user-1",
      updatedAt: 2,
      repos: [],
      workspaces: [],
    });
    const queryKey = cloudEpicTasksQueryKey(
      "host-1",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    queryClient.setQueryData<ListTasksResponse>(queryKey, {
      tasks: [{ ...cachedGeneratedTask, pinned: true, recentAt: 333 }],
      hasMore: false,
    });

    renderHook(() => useEpicCreateForClient(useHostClient()), {
      wrapper: makeWrapper(queryClient),
    });
    const options = testState.capturedOptions;
    if (options === null) throw new Error("expected mutation options");

    const stagedVariables = {
      epic: { id: "epic-1" },
      chat: null,
      workspaces: [],
    };
    options.onSuccess(
      { task: staleCreateResponseTask },
      stagedVariables,
      options.onMutate(stagedVariables),
    );

    expect(
      queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0],
    ).toMatchObject({
      epic: { light: { title: "Generated history title" } },
      pinned: true,
      recentAt: 333,
    });
  });
});

describe("useEpicCreateForClient queued dispatch lifetime", () => {
  it("keeps an unstamped create live through the real host socket", async ({
    signal,
  }) => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const queue = createQueuedEpicRequester(null);
    const { requester, nextSocket, sockets } = queue;
    const owned = ownQueueCase(signal, queue, queryClient, []);
    let bodyFailed = false;
    let bodyError: unknown = null;
    try {
      signal.throwIfAborted();
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-1",
          userName: "User One",
          email: "user-1@example.com",
        },
        contextMetadata: { userId: "user-1", username: "user-1" },
      });
      testState.useRealHostMutation = true;
      const rendered = renderHook(() => useEpicCreateForClient(requester), {
        wrapper: makeWrapper(queryClient),
      });
      owned.resources.unmount = rendered.unmount;
      const mutationVariables: CapturedMutationVariables = {
        epic: {
          id: "epic-unstamped-live-control",
          title: "Unstamped control",
          initialUserPrompt: "Control prompt",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: Date.now(),
          updatedAt: Date.now(),
          createdBy: "user-1",
          version: "1",
        },
        repoIdentifiers: [],
        workspaces: [],
        owner: null,
        chat: null,
      };
      const resultPromise =
        rendered.result.current.mutateAsync(mutationVariables);
      const result = resultPromise.then(
        (value) => ({ kind: "resolved" as const, value }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      owned.resources.result = result;
      const socket = await owned.wait(
        nextSocketBeforeMutationSettles({ nextSocket, result }),
      );
      const request = queue
        .requestCompletions()
        .find(({ method }) => method === "epic.create")?.completion;
      if (request === undefined)
        throw new Error("the live create transport did not start");
      const transport = observeTransportCompletion(request);
      owned.resources.transport = transport;
      const opened = await owned.wait(
        Promise.race([
          writeOpen(socket).then(() => ({ kind: "open" as const })),
          transport.then((outcome) => ({
            kind: "transport" as const,
            outcome,
          })),
        ]),
      );
      if (opened.kind !== "open")
        throw new Error("the live create settled before OPEN");
      const requestWritten = socket.nextSend();
      socket.fireMessage(acceptedCreateOpenAck());
      const first = await owned.wait(
        Promise.race([
          requestWritten.then((frame) => ({ kind: "frame" as const, frame })),
          transport.then((outcome) => ({
            kind: "transport" as const,
            outcome,
          })),
        ]),
      );
      if (first.kind !== "frame" || first.frame.kind !== "request")
        throw new Error("the live create settled before its request frame");
      const frame = first.frame;
      expect(frame).toMatchObject({
        method: "epic.create",
        idempotencyKey: mutationVariables.epic.id,
      });
      expect(frame.params).toEqual({
        epic: mutationVariables.epic,
        repoIdentifiers: [],
        workspaces: [],
        owner: null,
        chat: null,
      });
      socket.fireMessage({
        kind: "response",
        requestId: frame.requestId,
        method: frame.method,
        schemaVersion: frame.schemaVersion,
        result: { roomInfo: null, task: null, initialTurnStarted: true },
        error: null,
      });
      const response = await owned.wait(resultPromise);
      expect(response).toMatchObject({
        roomInfo: null,
        initialTurnStarted: true,
      });
      expect(
        sockets().flatMap(({ sentFrames }) =>
          sentFrames.filter(
            (sent) => sent.kind === "request" && sent.method === "epic.create",
          ),
        ),
      ).toEqual([frame]);
    } catch (error: unknown) {
      bodyFailed = true;
      bodyError = error;
    }
    await finishOwnedCase(
      owned.finish,
      bodyFailed,
      bodyError,
      "queue case and cleanup failed",
    );
  });

  it.for([
    "same-client",
    "same-host-replacement",
    "different-host-replacement",
  ] as const)(
    "checks the original create authority after the hook's client changes: %s",
    async (scenario, { signal }) => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: 0 },
          mutations: { retry: false },
        },
      });
      const original = createQueuedEpicRequesterForIdentity({
        hostId: "host-original",
        userId: "user-1",
        retryPolicy: null,
      });
      const replacementHostId =
        scenario === "different-host-replacement"
          ? "host-replacement"
          : "host-original";
      const replacement = createQueuedEpicRequesterForIdentity({
        hostId: replacementHostId,
        userId: "user-1",
        retryPolicy: null,
      });
      const owned = ownQueueCase(signal, original, queryClient, [replacement]);
      const { resources } = owned;
      let bodyFailed = false;
      let bodyError: unknown = null;
      try {
        signal.throwIfAborted();
        useAuthStore.setState({
          status: "signed-in",
          profile: {
            userId: "user-1",
            userName: "User One",
            email: "user-1@example.com",
          },
          contextMetadata: { userId: "user-1", username: "user-1" },
        });
        testState.useRealHostMutation = true;
        const originalHostId = original.requester.getActiveHostId();
        expect(originalHostId).toBe("host-original");
        expect(replacement.requester).not.toBe(original.requester);
        expect(replacement.requester.getActiveHostId()).toBe(replacementHostId);
        if (scenario === "same-host-replacement")
          expect(replacementHostId).toBe(originalHostId);
        const rendered = renderHook(
          ({ client }: { readonly client: HostClient<HostRpcRegistry> }) =>
            useEpicCreateForClient(client),
          {
            initialProps: { client: original.requester },
            wrapper: makeWrapper(queryClient),
          },
        );
        resources.unmount = rendered.unmount;
        const originalMutate = rendered.result.current.mutateAsync;
        rendered.rerender({
          client:
            scenario === "same-client"
              ? original.requester
              : replacement.requester,
        });
        expect(rendered.result.current.mutateAsync).toBe(originalMutate);
        const checkedClients: Array<HostClient<HostRpcRegistry> | null> = [];
        const variables: CapturedMutationVariables = {
          epic: {
            id: "epic-original-client-authority",
            title: "Original client authority",
            initialUserPrompt: "Original host message",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "active",
            createdAt: Date.now(),
            updatedAt: Date.now(),
            createdBy: "user-1",
            version: "1",
          },
          repoIdentifiers: [],
          workspaces: [],
          owner: null,
          chat: null,
          issueCurrent: (actual) => {
            checkedClients.push(actual);
            return (
              actual === original.requester &&
              actual.getActiveHostId() === originalHostId
            );
          },
        };
        const operation = originalMutate(variables);
        const result = operation.then(
          (value) => ({ kind: "resolved" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
        resources.result = result;
        if (scenario !== "same-client") {
          const first = await owned.wait(
            Promise.race([
              result.then((outcome) => ({ kind: "result" as const, outcome })),
              original
                .nextSocket()
                .then(() => ({ kind: "original-socket" as const })),
              replacement
                .nextSocket()
                .then(() => ({ kind: "replacement-socket" as const })),
            ]),
          );
          if (first.kind !== "result")
            throw new Error("a stale client create opened a host socket");
          expect(first.outcome.kind).toBe("rejected");
          if (first.outcome.kind !== "rejected")
            throw new Error("a stale client create unexpectedly resolved");
          expect(first.outcome.error).toBeInstanceOf(HostRequestAbortedError);
          expect(first.outcome.error).toMatchObject({
            method: "epic.create",
            requestId: "client-cancelled",
            mayHaveDispatched: false,
          });
          if (!(first.outcome.error instanceof HostRpcError))
            throw new Error(
              "the stale client refusal was not a typed host error",
            );
          expect(
            hostWriteFailureOutcome(first.outcome.error, replacementHostId),
          ).toBe("not-sent");
          expect(checkedClients).toContain(replacement.requester);
          expect(
            original
              .requestCompletions()
              .filter(({ method }) => method === "epic.create"),
          ).toEqual([]);
          expect(
            replacement
              .requestCompletions()
              .filter(({ method }) => method === "epic.create"),
          ).toEqual([]);
          expect(
            [...original.sockets(), ...replacement.sockets()].flatMap(
              ({ sentFrames }) =>
                sentFrames.filter(
                  (frame) =>
                    frame.kind === "request" && frame.method === "epic.create",
                ),
            ),
          ).toEqual([]);
        } else {
          const socket = await owned.wait(
            nextSocketBeforeMutationSettles({
              nextSocket: original.nextSocket,
              result,
            }),
          );
          const request = original
            .requestCompletions()
            .find(({ method }) => method === "epic.create")?.completion;
          if (request === undefined)
            throw new Error("the same-client create did not reach transport");
          const transport = observeTransportCompletion(request);
          resources.transport = transport;
          const opened = await owned.wait(
            Promise.race([
              writeOpen(socket).then(() => ({ kind: "open" as const })),
              transport.then((outcome) => ({
                kind: "transport" as const,
                outcome,
              })),
            ]),
          );
          if (opened.kind !== "open")
            throw new Error("the same-client create ended before OPEN");
          const sent = socket.nextSend();
          socket.fireMessage(acceptedCreateOpenAck());
          const next = await owned.wait(
            Promise.race([
              sent.then((frame) => ({ kind: "frame" as const, frame })),
              transport.then((outcome) => ({
                kind: "transport" as const,
                outcome,
              })),
            ]),
          );
          if (next.kind !== "frame" || next.frame.kind !== "request")
            throw new Error(
              "the same-client create ended before its request frame",
            );
          const frame = next.frame;
          expect(frame.method).toBe("epic.create");
          expect(frame.params).toEqual({
            epic: variables.epic,
            repoIdentifiers: [],
            workspaces: [],
            owner: null,
            chat: null,
          });
          expect(frame.params).not.toHaveProperty("issueCurrent");
          expect(checkedClients.length).toBeGreaterThanOrEqual(2);
          expect(
            checkedClients.every((client) => client === original.requester),
          ).toBe(true);
          socket.fireMessage({
            kind: "response",
            requestId: frame.requestId,
            method: frame.method,
            schemaVersion: frame.schemaVersion,
            result: { roomInfo: null, task: null, initialTurnStarted: true },
            error: null,
          });
          expect((await owned.wait(result)).kind).toBe("resolved");
          expect(
            original
              .sockets()
              .flatMap(({ sentFrames }) =>
                sentFrames.filter(
                  (sentFrame) =>
                    sentFrame.kind === "request" &&
                    sentFrame.method === "epic.create",
                ),
              ),
          ).toEqual([frame]);
          expect(
            replacement
              .requestCompletions()
              .filter(({ method }) => method === "epic.create"),
          ).toEqual([]);
          expect(
            replacement
              .sockets()
              .flatMap(({ sentFrames }) =>
                sentFrames.filter(
                  (sentFrame) =>
                    sentFrame.kind === "request" &&
                    sentFrame.method === "epic.create",
                ),
              ),
          ).toEqual([]);
        }
      } catch (error: unknown) {
        bodyFailed = true;
        bodyError = error;
      }
      await finishOwnedCase(
        owned.finish,
        bodyFailed,
        bodyError,
        "client identity case and cleanup failed",
      );
    },
  );

  it.for(["live", "invalidated"] as const)(
    "checks the queued create's issue guard at the real host frame boundary: %s",
    async (scenario, { signal }) => {
      const previousAuth = useAuthStore.getState();
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: 0 },
          mutations: { retry: false },
        },
      });
      const { requester, nextSocket, requestCompletions } =
        createQueuedEpicRequester(null);
      let unmount: (() => void) | null = null;
      let result: Promise<
        | { readonly kind: "resolved"; readonly value: unknown }
        | { readonly kind: "rejected"; readonly error: unknown }
      > | null = null;
      let transport: Promise<TransportCompletionOutcome> | null = null;
      const interrupted = Promise.withResolvers<void>();
      const abort = (): void => {
        try {
          requester.dispose();
        } finally {
          interrupted.resolve();
        }
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) interrupted.resolve();
      const wait = async <T,>(pending: Promise<T>): Promise<T> => {
        signal.throwIfAborted();
        const answer = await Promise.race([
          pending.then((value) => ({ kind: "value" as const, value })),
          interrupted.promise.then(() => ({ kind: "aborted" as const })),
        ]);
        if (answer.kind === "aborted") throw signal.reason;
        signal.throwIfAborted();
        return answer.value;
      };
      let finishPromise: Promise<void> | null = null;
      const finish = (): Promise<void> => {
        if (finishPromise !== null) return finishPromise;
        finishPromise = (async () => {
          const errors: unknown[] = [];
          const attempt = (action: () => void): void => {
            try {
              action();
            } catch (error: unknown) {
              errors.push(error);
            }
          };
          attempt(() => unmount?.());
          attempt(() => requester.dispose());
          const drains = [result, transport].filter((p) => p !== null);
          const completed = await Promise.race([
            Promise.allSettled(drains).then(() => true),
            interrupted.promise.then(() => false),
          ]);
          if (!completed || signal.aborted)
            errors.push(new Error("queued create fixture drain incomplete"));
          attempt(() => useAuthStore.setState(previousAuth));
          attempt(() => {
            testState.useRealHostMutation = false;
          });
          attempt(() => queryClient.clear());
          signal.removeEventListener("abort", abort);
          if (errors.length > 0)
            throw new AggregateError(
              errors,
              "queued create fixture cleanup failed",
            );
        })();
        return finishPromise;
      };
      onTestFinished(finish);
      try {
        signal.throwIfAborted();
        useAuthStore.setState({
          status: "signed-in",
          profile: {
            userId: "user-1",
            userName: "User One",
            email: "user-1@example.com",
          },
          contextMetadata: { userId: "user-1", username: "user-1" },
        });
        testState.useRealHostMutation = true;
        const rendered = renderHook(() => useEpicCreateForClient(requester), {
          wrapper: makeWrapper(queryClient),
        });
        unmount = rendered.unmount;
        let issueCurrent = true;
        const variables: CapturedMutationVariables = {
          epic: {
            id: "epic-issue-guard-control",
            title: "Queue guard control",
            initialUserPrompt: "The original message",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "active",
            createdAt: Date.now(),
            updatedAt: Date.now(),
            createdBy: "user-1",
            version: "1",
          },
          repoIdentifiers: [],
          workspaces: [],
          owner: null,
          chat: null,
          issueCurrent: () => issueCurrent,
        };
        const operation = rendered.result.current.mutateAsync(variables);
        result = operation.then(
          (value) => ({ kind: "resolved" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
        const socket = await wait(
          nextSocketBeforeMutationSettles({ nextSocket, result }),
        );
        const request = requestCompletions().find(
          ({ method }) => method === "epic.create",
        )?.completion;
        if (request === undefined)
          throw new Error("the create transport did not start");
        transport = observeTransportCompletion(request);
        await wait(writeOpen(socket));
        signal.throwIfAborted();
        expect(socket.sentFrames.map((frame) => frame.kind)).toEqual(["open"]);
        if (scenario === "invalidated") issueCurrent = false;
        const nextFrame = socket
          .nextSend()
          .then((frame) => ({ kind: "frame" as const, frame }));
        socket.fireMessage(acceptedCreateOpenAck());
        const first = await wait(
          Promise.race([
            nextFrame,
            transport.then((outcome) => ({
              kind: "transport" as const,
              outcome,
            })),
          ]),
        );
        signal.throwIfAborted();
        if (scenario === "invalidated") {
          expect(first.kind).toBe("transport");
          if (first.kind !== "transport")
            throw new Error("invalidated create issued a frame");
          expect(first.outcome.kind).toBe("rejected");
          expect((await wait(result)).kind).toBe("rejected");
          expect(
            socket.sentFrames.filter(
              (frame) =>
                frame.kind === "request" && frame.method === "epic.create",
            ),
          ).toEqual([]);
        } else {
          expect(first.kind).toBe("frame");
          if (first.kind !== "frame" || first.frame.kind !== "request")
            throw new Error("live create did not issue its request frame");
          const frame = first.frame;
          expect(frame).toMatchObject({
            method: "epic.create",
            idempotencyKey: variables.epic.id,
          });
          expect(frame.params).toEqual({
            epic: variables.epic,
            repoIdentifiers: [],
            workspaces: [],
            owner: null,
            chat: null,
          });
          socket.fireMessage({
            kind: "response",
            requestId: frame.requestId,
            method: frame.method,
            schemaVersion: frame.schemaVersion,
            result: { roomInfo: null, task: null, initialTurnStarted: true },
            error: null,
          });
          expect((await wait(result)).kind).toBe("resolved");
          expect(
            socket.sentFrames.filter(
              (sent) =>
                sent.kind === "request" && sent.method === "epic.create",
            ),
          ).toEqual([frame]);
        }
      } finally {
        await finish();
      }
    },
  );

  it("keeps a queued create sealed at the wall-clock cutoff while the deadline lookup is held", async ({
    signal,
  }) => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const queue = createQueuedEpicRequester(null);
    const { requester, nextSocket, requestCompletions } = queue;
    const owned = ownQueueCase(signal, queue, queryClient, []);
    const { resources } = owned;
    let transportCompletion: Promise<TransportCompletionOutcome> | null = null;
    let bodyFailed = false;
    let bodyError: unknown = null;
    try {
      signal.throwIfAborted();
      const desktop = await owned.acquireMain();
      const origin = desktop.openWindow("origin");
      installDesktopLandingSends(origin.landingSends);
      const projection = createDesktopPerWindowProjectionBridge({
        update: origin.updateWindowState,
      });
      resources.flushProjection = () => projection.flush();
      resources.disposeProjection = () => projection.dispose();
      setLandingDraftDesktopProjectionBridge(projection);
      applyLandingDraftDesktopProjection(origin.firstSnapshot());
      origin.onSnapshot(applyLandingDraftDesktopProjection);
      const draftId = "draft-queued-before-first-create-frame";
      const epicId = "epic-queued-before-first-create-frame";
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      await owned.wait(flushLandingDraftProjection());

      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-1",
          userName: "User One",
          email: "user-1@example.com",
        },
        contextMetadata: { userId: "user-1", username: "user-1" },
      });
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const pressDeadline = startLandingSendDeadline(Date.now());
      resources.deadline = pressDeadline;

      testState.useRealHostMutation = true;
      const rendered = renderHook(() => useEpicCreateForClient(requester), {
        wrapper: makeWrapper(queryClient),
      });
      resources.unmount = rendered.unmount;
      const mutationVariables: CapturedMutationVariables = {
        epic: {
          id: epicId,
          title: "Queued create",
          initialUserPrompt: "Queued prompt",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: pressDeadline.startedAt,
          updatedAt: pressDeadline.startedAt,
          createdBy: "user-1",
          version: "1",
        },
        repoIdentifiers: [],
        workspaces: [],
        owner: null,
        chat: null,
        deadline: pressDeadline,
        deadlineOwnsOutcome: true,
        repairSignal: draftMirrorAttemptSignal(pressDeadline.signal),
      };
      const resultPromise = rendered.result.current
        .mutateAsync(mutationVariables)
        .then(
          (value) => ({ kind: "resolved" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
      resources.result = resultPromise;
      const socket = await owned.wait(
        nextSocketBeforeMutationSettles({
          nextSocket,
          result: resultPromise,
        }),
      );
      const requestCompletion = requestCompletions().find(
        ({ method }) => method === "epic.create",
      )?.completion;
      if (requestCompletion === undefined)
        throw new Error(
          "expected the underlying transport request after socket creation",
        );
      transportCompletion = observeTransportCompletion(requestCompletion);
      resources.transport = transportCompletion;
      await owned.wait(writeOpen(socket));
      expect(socket.sentFrames).toHaveLength(1);
      expect(socket.sentFrames[0]?.kind).toBe("open");

      const cutoff = pressDeadline.startedAt + HELD_LANDING_SEND_DEADLINE_MS;
      pressDeadline.stop();
      vi.setSystemTime(cutoff);
      expect(pressDeadline.signal.aborted).toBe(false);

      const deadlineLookup = startAbsentDeadlineLookup({
        epicId,
        hostId: "host-1",
      });
      resources.releaseLookup = deadlineLookup.releaseLookup;
      resources.lookup = deadlineLookup.result;
      vi.advanceTimersByTime(0);
      const lookupStart = await owned.wait(
        Promise.race([
          deadlineLookup.lookupStarted.then((request) => ({
            kind: "started" as const,
            request,
          })),
          deadlineLookup.result.then((result) => ({
            kind: "settled" as const,
            result,
          })),
        ]),
      );
      if (lookupStart.kind !== "started")
        throw new Error(
          `deadline decision ended before lookup: ${lookupStart.result}`,
        );
      expect(lookupStart.request).toEqual({
        method: "epic.getTaskContexts",
        taskIds: [epicId],
      });
      expect(desktop.draftIds("origin")).toContain(draftId);

      const nextSocketSend = socket.nextSend().then((frame) => ({
        kind: "frame" as const,
        frame,
      }));
      socket.fireMessage(acceptedCreateOpenAck());
      const transportOrFrame = await owned.wait(
        Promise.race([
          transportCompletion.then((outcome) => ({
            kind: "transport" as const,
            outcome,
          })),
          nextSocketSend,
        ]),
      );
      expect(transportOrFrame.kind).toBe("transport");
      if (transportOrFrame.kind !== "transport")
        throw new Error("the expired queued create reached the host socket");
      expect(transportOrFrame.outcome.kind).toBe("rejected");
      const outcome = await owned.wait(resultPromise);
      expect(outcome.kind).toBe("rejected");
      if (outcome.kind !== "rejected")
        throw new Error("expected the queued create to be refused");
      expect(outcome.error).toBeInstanceOf(Error);
      expect(pressDeadline.signal.aborted).toBe(false);
      expect(socket.closeCalls).toEqual([]);
      expect(
        socket.sentFrames.filter(
          (frame) => frame.kind === "request" && frame.method === "epic.create",
        ),
      ).toEqual([]);
      expect(
        socket.sentFrames.filter((frame) => frame.kind === "cancel"),
      ).toEqual([]);
      expect(desktop.draftIds("origin")).toContain(draftId);

      deadlineLookup.releaseLookup();
      expect(await owned.wait(deadlineLookup.result)).toBe("deadline-absent");
      expect(desktop.draftIds("origin")).toContain(draftId);
      expect(socket.closeCalls).toEqual([]);
    } catch (error: unknown) {
      bodyFailed = true;
      bodyError = error;
    }
    await finishOwnedCase(
      owned.finish,
      bodyFailed,
      bodyError,
      "queue case and cleanup failed",
    );
  });

  it("keeps an aborted queued guard closed after the clock rolls back", async ({
    signal,
  }) => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const queue = createQueuedEpicRequester(null);
    const { requester, nextSocket, requestCompletions } = queue;
    const owned = ownQueueCase(signal, queue, queryClient, []);
    const { resources } = owned;
    let transportCompletion: Promise<TransportCompletionOutcome> | null = null;
    let bodyFailed = false;
    let bodyError: unknown = null;
    try {
      signal.throwIfAborted();
      const desktop = await owned.acquireMain();
      const origin = desktop.openWindow("origin");
      installDesktopLandingSends(origin.landingSends);
      const projection = createDesktopPerWindowProjectionBridge({
        update: origin.updateWindowState,
      });
      resources.flushProjection = () => projection.flush();
      resources.disposeProjection = () => projection.dispose();
      setLandingDraftDesktopProjectionBridge(projection);
      applyLandingDraftDesktopProjection(origin.firstSnapshot());
      origin.onSnapshot(applyLandingDraftDesktopProjection);
      const draftId = "draft-queued-deadline-clock-rollback";
      const epicId = "epic-queued-deadline-clock-rollback";
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      await owned.wait(flushLandingDraftProjection());
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-1",
          userName: "User One",
          email: "user-1@example.com",
        },
        contextMetadata: { userId: "user-1", username: "user-1" },
      });

      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const pressedAt = Date.now() - HELD_LANDING_SEND_DEADLINE_MS + 1_000;
      const pressDeadline = startLandingSendDeadline(pressedAt);
      resources.deadline = pressDeadline;

      const cutoff = pressedAt + HELD_LANDING_SEND_DEADLINE_MS;

      testState.useRealHostMutation = true;
      const rendered = renderHook(() => useEpicCreateForClient(requester), {
        wrapper: makeWrapper(queryClient),
      });
      resources.unmount = rendered.unmount;
      const mutationVariables: CapturedMutationVariables = {
        epic: {
          id: epicId,
          title: "Queued create past cutoff",
          initialUserPrompt: "Queued prompt",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: pressedAt,
          updatedAt: pressedAt,
          createdBy: "user-1",
          version: "1",
        },
        repoIdentifiers: [],
        workspaces: [],
        owner: null,
        chat: null,
        deadline: pressDeadline,
        deadlineOwnsOutcome: true,
        repairSignal: draftMirrorAttemptSignal(pressDeadline.signal),
      };
      const resultPromise = rendered.result.current
        .mutateAsync(mutationVariables)
        .then(
          (value) => ({ kind: "resolved" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
      resources.result = resultPromise;
      const socket = await owned.wait(
        nextSocketBeforeMutationSettles({
          nextSocket,
          result: resultPromise,
        }),
      );
      const requestCompletion = requestCompletions().find(
        ({ method }) => method === "epic.create",
      )?.completion;
      if (requestCompletion === undefined)
        throw new Error(
          "expected the underlying transport request after socket creation",
        );
      transportCompletion = observeTransportCompletion(requestCompletion);
      resources.transport = transportCompletion;
      await owned.wait(writeOpen(socket));
      expect(socket.sentFrames).toHaveLength(1);
      expect(socket.sentFrames[0]?.kind).toBe("open");

      vi.advanceTimersByTime(1_000);
      const deadlineLookup = startAbsentDeadlineLookup({
        epicId,
        hostId: "host-1",
      });
      resources.releaseLookup = deadlineLookup.releaseLookup;
      resources.lookup = deadlineLookup.result;
      const lookupStart = await owned.wait(
        Promise.race([
          deadlineLookup.lookupStarted.then((request) => ({
            kind: "started" as const,
            request,
          })),
          deadlineLookup.result.then((result) => ({
            kind: "settled" as const,
            result,
          })),
        ]),
      );
      if (lookupStart.kind !== "started")
        throw new Error(
          `deadline decision ended before lookup: ${lookupStart.result}`,
        );
      expect(lookupStart.request).toEqual({
        method: "epic.getTaskContexts",
        taskIds: [epicId],
      });
      expect(pressDeadline.signal.aborted).toBe(true);
      expect(desktop.draftIds("origin")).toContain(draftId);
      const queuedSend = socket.nextSend().then((frame) => ({
        kind: "frame" as const,
        frame,
      }));
      const waiterOutcomeOrFrame = await owned.wait(
        Promise.race([
          resultPromise.then((outcome) => ({
            kind: "waiter" as const,
            outcome,
          })),
          queuedSend,
        ]),
      );
      expect(waiterOutcomeOrFrame.kind).toBe("waiter");
      if (waiterOutcomeOrFrame.kind !== "waiter")
        throw new Error("the timed-out queued create reached the host socket");
      expect(waiterOutcomeOrFrame.outcome.kind).toBe("rejected");
      if (waiterOutcomeOrFrame.outcome.kind !== "rejected")
        throw new Error("expected the deadline waiter to reject");
      expect(waiterOutcomeOrFrame.outcome.error).toBeInstanceOf(
        HostRequestAbortedError,
      );
      expect(waiterOutcomeOrFrame.outcome.error).toMatchObject({
        method: "epic.create",
        mayHaveDispatched: true,
      });

      vi.setSystemTime(cutoff - 1);
      socket.fireMessage(acceptedCreateOpenAck());
      const rollbackTransportOrFrame = await owned.wait(
        Promise.race([
          transportCompletion.then((outcome) => ({
            kind: "transport" as const,
            outcome,
          })),
          queuedSend,
        ]),
      );
      expect(rollbackTransportOrFrame.kind).toBe("transport");
      if (rollbackTransportOrFrame.kind !== "transport")
        throw new Error("the clock rollback reopened the expired create frame");
      expect(rollbackTransportOrFrame.outcome.kind).toBe("rejected");
      expect(pressDeadline.signal.aborted).toBe(true);
      expect(socket.closeCalls).toEqual([]);
      expect(
        socket.sentFrames.filter(
          (frame) => frame.kind === "request" && frame.method === "epic.create",
        ),
      ).toEqual([]);
      expect(
        socket.sentFrames.filter((frame) => frame.kind === "cancel"),
      ).toEqual([]);

      deadlineLookup.releaseLookup();
      expect(await owned.wait(deadlineLookup.result)).toBe("deadline-absent");
      expect(desktop.draftIds("origin")).toContain(draftId);
      expect(socket.closeCalls).toEqual([]);
    } catch (error: unknown) {
      bodyFailed = true;
      bodyError = error;
    }
    await finishOwnedCase(
      owned.finish,
      bodyFailed,
      bodyError,
      "queue case and cleanup failed",
    );
  });

  it("settles an issued create waiter while its socket and deadline lookup remain live", async ({
    signal,
  }) => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const queue = createQueuedEpicRequester(null);
    const { requester, nextSocket, sockets, requestCompletions } = queue;
    const owned = ownQueueCase(signal, queue, queryClient, []);
    const { resources } = owned;
    let transportCompletion: Promise<TransportCompletionOutcome> | null = null;
    let bodyFailed = false;
    let bodyError: unknown = null;
    try {
      signal.throwIfAborted();
      const desktop = await owned.acquireMain();
      const origin = desktop.openWindow("origin");
      installDesktopLandingSends(origin.landingSends);
      const projection = createDesktopPerWindowProjectionBridge({
        update: origin.updateWindowState,
      });
      resources.flushProjection = () => projection.flush();
      resources.disposeProjection = () => projection.dispose();
      setLandingDraftDesktopProjectionBridge(projection);
      applyLandingDraftDesktopProjection(origin.firstSnapshot());
      origin.onSnapshot(applyLandingDraftDesktopProjection);
      const draftId = "draft-issued-create-deadline";
      const epicId = "epic-issued-create-deadline";
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      await owned.wait(flushLandingDraftProjection());

      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-1",
          userName: "User One",
          email: "user-1@example.com",
        },
        contextMetadata: { userId: "user-1", username: "user-1" },
      });
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const pressedAt = Date.now() - HELD_LANDING_SEND_DEADLINE_MS + 1_000;
      const pressDeadline = startLandingSendDeadline(pressedAt);
      resources.deadline = pressDeadline;

      const cutoff = pressedAt + HELD_LANDING_SEND_DEADLINE_MS;

      testState.useRealHostMutation = true;
      const rendered = renderHook(() => useEpicCreateForClient(requester), {
        wrapper: makeWrapper(queryClient),
      });
      resources.unmount = rendered.unmount;
      const mutationVariables: CapturedMutationVariables = {
        epic: {
          id: epicId,
          title: "Issued create",
          initialUserPrompt: "Issued prompt",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: pressedAt,
          updatedAt: pressedAt,
          createdBy: "user-1",
          version: "1",
        },
        repoIdentifiers: [],
        workspaces: [],
        owner: null,
        chat: null,
        deadline: pressDeadline,
        deadlineOwnsOutcome: true,
        repairSignal: draftMirrorAttemptSignal(pressDeadline.signal),
      };
      const resultPromise = rendered.result.current
        .mutateAsync(mutationVariables)
        .then(
          (value) => ({ kind: "resolved" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
      resources.result = resultPromise;
      const socket = await owned.wait(
        nextSocketBeforeMutationSettles({
          nextSocket,
          result: resultPromise,
        }),
      );
      const requestCompletion = requestCompletions().find(
        ({ method }) => method === "epic.create",
      )?.completion;
      if (requestCompletion === undefined)
        throw new Error(
          "expected the underlying transport request after socket creation",
        );
      transportCompletion = observeTransportCompletion(requestCompletion);
      resources.transport = transportCompletion;
      await owned.wait(writeOpen(socket));
      const requestWritten = socket.nextSend();
      socket.fireMessage(acceptedCreateOpenAck());
      const firstFrame = await owned.wait(requestWritten);
      if (firstFrame.kind !== "request")
        throw new Error("expected the issued epic.create request frame");
      expect(firstFrame).toMatchObject({
        method: "epic.create",
        idempotencyKey: epicId,
      });
      expect(firstFrame.params).toEqual({
        epic: mutationVariables.epic,
        repoIdentifiers: [],
        workspaces: [],
        owner: null,
        chat: null,
      });
      expect(firstFrame).not.toHaveProperty("params.deadline");
      expect(firstFrame).not.toHaveProperty("params.repairSignal");

      vi.advanceTimersByTime(1_000);
      const deadlineLookup = startAbsentDeadlineLookup({
        epicId,
        hostId: "host-1",
      });
      resources.releaseLookup = deadlineLookup.releaseLookup;
      resources.lookup = deadlineLookup.result;
      const lookupStart = await owned.wait(
        Promise.race([
          deadlineLookup.lookupStarted.then((request) => ({
            kind: "started" as const,
            request,
          })),
          deadlineLookup.result.then((result) => ({
            kind: "settled" as const,
            result,
          })),
        ]),
      );
      if (lookupStart.kind !== "started")
        throw new Error(
          `deadline decision ended before lookup: ${lookupStart.result}`,
        );
      expect(lookupStart.request).toEqual({
        method: "epic.getTaskContexts",
        taskIds: [epicId],
      });
      expect(pressDeadline.signal.aborted).toBe(true);
      const outcome = await owned.wait(resultPromise);
      expect(outcome.kind).toBe("rejected");
      if (outcome.kind !== "rejected")
        throw new Error("expected the timed-out waiter to settle locally");
      expect(outcome.error).toBeInstanceOf(HostRequestAbortedError);
      expect(outcome.error).toMatchObject({
        method: "epic.create",
        mayHaveDispatched: true,
      });
      expect(desktop.draftIds("origin")).toContain(draftId);
      expect(socket.closeCalls).toEqual([]);
      expect(
        socket.sentFrames.filter((frame) => frame.kind === "cancel"),
      ).toEqual([]);

      socket.fireMessage({
        kind: "response",
        requestId: firstFrame.requestId,
        method: firstFrame.method,
        schemaVersion: firstFrame.schemaVersion,
        result: { roomInfo: null, task: null, initialTurnStarted: true },
        error: null,
      });
      expect(await owned.wait(resultPromise)).toBe(outcome);
      expect(await owned.wait(transportCompletion)).toEqual({
        kind: "resolved",
      });
      vi.setSystemTime(cutoff - 1);
      expect(pressDeadline.signal.aborted).toBe(true);
      expect(socket.closeCalls).toEqual([]);

      deadlineLookup.releaseLookup();
      expect(await owned.wait(deadlineLookup.result)).toBe("deadline-absent");
      expect(desktop.draftIds("origin")).toContain(draftId);
      expect(
        sockets().flatMap(({ sentFrames }) =>
          sentFrames.filter(
            (frame) =>
              frame.kind === "request" && frame.method === "epic.create",
          ),
        ),
      ).toEqual([firstFrame]);
      expect(socket.closeCalls).toEqual([]);
    } catch (error: unknown) {
      bodyFailed = true;
      bodyError = error;
    }
    await finishOwnedCase(
      owned.finish,
      bodyFailed,
      bodyError,
      "queue case and cleanup failed",
    );
  });

  it("keeps the earlier keyed frame ambiguous while refusing a post-deadline replay", async ({
    signal,
  }) => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const retrySleeping = Promise.withResolvers<void>();
    const releaseRetry = Promise.withResolvers<void>();
    const queue = createQueuedEpicRequester({
      maxRetries: 1,
      initialDelayMs: 1,
      maxDelayMs: 1,
      sleep: () => {
        retrySleeping.resolve();
        return releaseRetry.promise;
      },
      random: () => 0.5,
    });
    const { requester, nextSocket, sockets, requestCompletions } = queue;
    const owned = ownQueueCase(signal, queue, queryClient, []);
    const { resources } = owned;
    resources.releaseRetry = () => releaseRetry.resolve();
    let transportCompletion: Promise<TransportCompletionOutcome> | null = null;
    let bodyFailed = false;
    let bodyError: unknown = null;
    try {
      signal.throwIfAborted();
      const desktop = await owned.acquireMain();
      const origin = desktop.openWindow("origin");
      installDesktopLandingSends(origin.landingSends);
      const projection = createDesktopPerWindowProjectionBridge({
        update: origin.updateWindowState,
      });
      resources.flushProjection = () => projection.flush();
      resources.disposeProjection = () => projection.dispose();
      setLandingDraftDesktopProjectionBridge(projection);
      applyLandingDraftDesktopProjection(origin.firstSnapshot());
      origin.onSnapshot(applyLandingDraftDesktopProjection);
      const draftId = "draft-keyed-first-frame-before-cutoff";
      const epicId = "epic-keyed-first-frame-before-cutoff";
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      await owned.wait(flushLandingDraftProjection());
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-1",
          userName: "User One",
          email: "user-1@example.com",
        },
        contextMetadata: { userId: "user-1", username: "user-1" },
      });

      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const pressedAt = Date.now() - HELD_LANDING_SEND_DEADLINE_MS + 1_000;
      const pressDeadline = startLandingSendDeadline(pressedAt);
      resources.deadline = pressDeadline;

      testState.useRealHostMutation = true;
      const rendered = renderHook(() => useEpicCreateForClient(requester), {
        wrapper: makeWrapper(queryClient),
      });
      resources.unmount = rendered.unmount;
      const mutationVariables: CapturedMutationVariables = {
        epic: {
          id: epicId,
          title: "Keyed queued create",
          initialUserPrompt: "Keyed queued prompt",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: pressDeadline.startedAt,
          updatedAt: pressDeadline.startedAt,
          createdBy: "user-1",
          version: "1",
        },
        repoIdentifiers: [],
        workspaces: [],
        owner: null,
        chat: null,
        deadline: pressDeadline,
        deadlineOwnsOutcome: true,
        repairSignal: draftMirrorAttemptSignal(pressDeadline.signal),
      };
      const resultPromise = rendered.result.current
        .mutateAsync(mutationVariables)
        .then(
          (value) => ({ kind: "resolved" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
      resources.result = resultPromise;
      const firstSocket = await owned.wait(
        nextSocketBeforeMutationSettles({
          nextSocket,
          result: resultPromise,
        }),
      );
      const requestCompletion = requestCompletions().find(
        ({ method }) => method === "epic.create",
      )?.completion;
      if (requestCompletion === undefined)
        throw new Error(
          "expected the underlying transport request after socket creation",
        );
      transportCompletion = observeTransportCompletion(requestCompletion);
      resources.transport = transportCompletion;
      await owned.wait(writeOpen(firstSocket));
      const firstRequestWritten = firstSocket.nextSend();
      firstSocket.fireMessage(acceptedKeyedRetryOpenAck());
      const firstFrame = await owned.wait(firstRequestWritten);
      if (firstFrame.kind !== "request")
        throw new Error("expected the first keyed create frame");
      expect(firstFrame).toMatchObject({
        method: "epic.create",
        idempotencyKey: epicId,
      });
      expect(firstFrame.params).toEqual({
        epic: mutationVariables.epic,
        repoIdentifiers: [],
        workspaces: [],
        owner: null,
        chat: null,
      });
      expect(firstFrame).not.toHaveProperty("params.deadline");
      expect(firstFrame).not.toHaveProperty("params.repairSignal");

      firstSocket.drop();
      await owned.wait(retrySleeping.promise);
      const cutoff = pressDeadline.startedAt + HELD_LANDING_SEND_DEADLINE_MS;

      vi.advanceTimersByTime(1_000);
      const deadlineLookup = startAbsentDeadlineLookup({
        epicId,
        hostId: "host-1",
      });
      resources.releaseLookup = deadlineLookup.releaseLookup;
      resources.lookup = deadlineLookup.result;
      const lookupStart = await owned.wait(
        Promise.race([
          deadlineLookup.lookupStarted.then((request) => ({
            kind: "started" as const,
            request,
          })),
          deadlineLookup.result.then((result) => ({
            kind: "settled" as const,
            result,
          })),
        ]),
      );
      if (lookupStart.kind !== "started")
        throw new Error(
          `deadline decision ended before lookup: ${lookupStart.result}`,
        );
      expect(lookupStart.request).toEqual({
        method: "epic.getTaskContexts",
        taskIds: [epicId],
      });
      expect(pressDeadline.signal.aborted).toBe(true);
      expect(desktop.draftIds("origin")).toContain(draftId);
      expect(firstSocket.closeCalls).toEqual([]);
      expect(
        firstSocket.sentFrames.filter((frame) => frame.kind === "cancel"),
      ).toEqual([]);

      deadlineLookup.releaseLookup();
      expect(await owned.wait(deadlineLookup.result)).toBe("deadline-absent");
      expect(desktop.draftIds("origin")).toContain(draftId);
      vi.setSystemTime(cutoff - 1);
      expect(pressDeadline.signal.aborted).toBe(true);

      const replaySocketOrTransport = Promise.race([
        nextSocket().then((socket) => ({ kind: "socket" as const, socket })),
        transportCompletion.then((outcome) => ({
          kind: "transport" as const,
          outcome,
        })),
      ]);
      releaseRetry.resolve();
      const retryAttempt = await owned.wait(replaySocketOrTransport);
      let transportOutcome: TransportCompletionOutcome;
      let replayFrame: ClientFrame | null = null;
      if (retryAttempt.kind === "transport") {
        transportOutcome = retryAttempt.outcome;
      } else {
        await owned.wait(writeOpen(retryAttempt.socket));
        const secondRequestWritten = retryAttempt.socket.nextSend();
        retryAttempt.socket.fireMessage(acceptedKeyedRetryOpenAck());
        const afterReplay = await owned.wait(
          Promise.race([
            secondRequestWritten.then((frame) => ({
              kind: "frame" as const,
              frame,
            })),
            transportCompletion.then((settled) => ({
              kind: "transport" as const,
              settled,
            })),
          ]),
        );
        if (afterReplay.kind === "frame") {
          replayFrame = afterReplay.frame;
          retryAttempt.socket.drop();
          transportOutcome = await owned.wait(transportCompletion);
        } else {
          transportOutcome = afterReplay.settled;
        }
      }

      expect(transportOutcome.kind).toBe("rejected");
      if (transportOutcome.kind !== "rejected")
        throw new Error(
          "expected the real retry transport to remain ambiguous",
        );
      expect(mayHaveReachedHost(transportOutcome.error)).toBe(true);
      expect(replayFrame).toBeNull();
      const waiterOutcome = await owned.wait(resultPromise);
      expect(waiterOutcome.kind).toBe("rejected");
      if (waiterOutcome.kind !== "rejected")
        throw new Error("expected the keyed create waiter to remain ambiguous");
      expect(waiterOutcome.error).toBeInstanceOf(HostRequestAbortedError);
      expect(waiterOutcome.error).toMatchObject({
        method: "epic.create",
        mayHaveDispatched: true,
      });
      expect(mayHaveReachedHost(waiterOutcome.error)).toBe(true);
      expect(
        sockets().flatMap(({ sentFrames }) =>
          sentFrames.filter(
            (frame) =>
              frame.kind === "request" && frame.method === "epic.create",
          ),
        ),
      ).toEqual([firstFrame]);
      expect(firstSocket.closeCalls).toEqual([]);
    } catch (error: unknown) {
      bodyFailed = true;
      bodyError = error;
    }
    await finishOwnedCase(
      owned.finish,
      bodyFailed,
      bodyError,
      "queue case and cleanup failed",
    );
  });
});

describe("useEpicCreateForClient seed hold", () => {
  afterEach(() => {
    vi.useRealTimers();
    clearEpicCreateSeedPending("epic-held", "chat-held");
    clearEpicCreateSeedPending("epic-other", "chat-other");
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  it("onSuccess arms the pair's timer even when ctx.hostId is null, and the timer still fires a release", () => {
    vi.useFakeTimers();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const released: number[] = [];
    markEpicCreateSeedPending("epic-held", "chat-held", {
      hostId: "host-1",
      seededMessageId: "msg-1",
      seedRows: true,
      heldForDeferredCreate: true,
      release: () => {
        released.push(1);
      },
    });
    renderHook(() => useEpicCreateForClient(useHostClient()), {
      wrapper: makeWrapper(queryClient),
    });
    const options = testState.capturedOptions;
    if (options === null) throw new Error("expected mutation options");

    options.onSuccess(
      { task: null },
      {
        epic: { id: "epic-held" },
        chat: { chatId: "chat-held" },
        workspaces: [],
      },
      { hostId: null, userId: null },
    );
    expect(released).toEqual([]);
    expect(readEpicCreateSeed("epic-held", "chat-held")).not.toBeNull();

    vi.advanceTimersByTime(EPIC_CREATE_SEED_HOLD_TIMEOUT_MS);
    expect(released).toEqual([1]);
    expect(readEpicCreateSeed("epic-held", "chat-held")).toBeNull();
  });

  it("onSuccess invalidation skips a held epic and still invalidates every other epic on the host", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const heldKey = hostQueryKeys.method(
      "host-1",
      "worktree.listBindingsForEpic",
      { epicId: "epic-held" },
    );
    const otherKey = hostQueryKeys.method(
      "host-1",
      "worktree.listBindingsForEpic",
      { epicId: "epic-other" },
    );
    queryClient.setQueryData(heldKey, { rows: [{ runningDir: "/seed" }] });
    queryClient.setQueryData(otherKey, { rows: [] });
    markEpicCreateSeedPending("epic-held", "chat-held", {
      hostId: "host-1",
      seededMessageId: "msg-1",
      seedRows: true,
      heldForDeferredCreate: true,
      release: () => undefined,
    });

    renderHook(() => useEpicCreateForClient(useHostClient()), {
      wrapper: makeWrapper(queryClient),
    });
    const options = testState.capturedOptions;
    if (options === null) throw new Error("expected mutation options");

    options.onSuccess(
      { task: null },
      {
        epic: { id: "epic-held" },
        chat: { chatId: "chat-held" },
        workspaces: [],
      },
      { hostId: "host-1", userId: "user-1" },
    );

    expect(queryClient.getQueryState(heldKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(otherKey)?.isInvalidated).toBe(true);
  });

  describe("onError - home Send owns ambiguous chat-create outcomes", () => {
    function renderOptions(): CapturedCreateOptions {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      renderHook(() => useEpicCreateForClient(useHostClient()), {
        wrapper: makeWrapper(queryClient),
      });
      const options = testState.capturedOptions;
      if (options === null) throw new Error("expected mutation options");
      return options;
    }

    const chatVariables: CapturedCreateVariables = {
      epic: { id: "epic-held" },
      chat: { chatId: "chat-held" },
      workspaces: [],
      deadline: undefined,
      repairSignal: undefined,
    };

    const chatlessVariables: CapturedCreateVariables = {
      epic: { id: "epic-held" },
      chat: null,
      workspaces: [],
      deadline: undefined,
      repairSignal: undefined,
    };

    const chatMutationVariables: CapturedMutationVariables = {
      epic: {
        id: "epic-held",
        title: "Held epic",
        initialUserPrompt: "A held prompt",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "active",
        createdAt: 1,
        updatedAt: 1,
        createdBy: "user-1",
        version: "1",
      },
      repoIdentifiers: [],
      workspaces: [],
      owner: null,
      chat: null,
    };

    const ambiguousDrop = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "WebSocket closed before next frame",
      requestId: "req-drop",
      method: "epic.create",
      fatalDetails: null,
    });

    it("leaves an ambiguous chat create to its home Send owner", () => {
      renderOptions().onError(ambiguousDrop, chatVariables, {
        hostId: "host-1",
        userId: "user-1",
      });
      expect(toast).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("keeps the immediate notice for an ambiguous create without a chat", () => {
      renderOptions().onError(ambiguousDrop, chatlessVariables, {
        hostId: "host-1",
        userId: "user-1",
      });
      expect(toast).toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("keeps the red notice for a definite host refusal", () => {
      renderOptions().onError(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "host refused",
          requestId: "req-refuse",
          method: "epic.create",
          fatalDetails: null,
        }),
        chatVariables,
        { hostId: "host-1", userId: "user-1" },
      );
      expect(toast.error).toHaveBeenCalled();
    });

    function sendFloorRefusal(hostId: string | null): void {
      const options = renderOptions();
      const mapDispatchError = testState.capturedMapDispatchError;
      if (mapDispatchError === null)
        throw new Error("expected the dispatch error mapper");
      const refused = mapDispatchError(
        new HostMethodVersionUnsatisfiedError({
          requirement: {
            method: "epic.create",
            version: { major: 1, minor: 1 },
          },
          negotiated: { major: 1, minor: 0 },
          requestId: "req-floor",
          method: "epic.create",
          hostId: "host-1",
        }),
        chatMutationVariables,
      );
      if (!(refused instanceof HostRpcError))
        throw new Error("expected the mapper to return a HostRpcError");
      options.onError(refused, chatVariables, {
        hostId,
        userId: "user-1",
      });
    }

    it("keeps the composer's device-specific sentence for an epic.create floor refusal", () => {
      testState.directoryEntries = [
        {
          hostId: "host-1",
          label: "Work Mac",
          kind: "local",
          websocketUrl: "ws://127.0.0.1:1/rpc",
          version: null,
          transportDialability: "dialable",
        },
      ];
      sendFloorRefusal("host-1");

      expect(toast.error).toHaveBeenCalledWith("Couldn't create task.", {
        description:
          "Traycer couldn't confirm your sign-in, and Work Mac can't create tasks on this device without it. Sign in again, or update the device and try again.",
      });
    });

    it("uses the current task wording when an epic.create floor refusal has no host id", () => {
      testState.directoryEntries = [];
      sendFloorRefusal(null);

      expect(toast.error).toHaveBeenCalledWith("Couldn't create task.", {
        description:
          "Traycer couldn't confirm your sign-in, and This device can't create tasks on this device without it. Sign in again, or update the device and try again.",
      });
    });

    it("keeps the pre-send notice for a transport failure", () => {
      renderOptions().onError(
        new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "Dial failed before the request was sent",
          requestId: "req-retryable",
          method: "epic.create",
          fatalDetails: null,
        }),
        chatVariables,
        { hostId: "host-1", userId: "user-1" },
      );
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalled();
    });
  });
});
