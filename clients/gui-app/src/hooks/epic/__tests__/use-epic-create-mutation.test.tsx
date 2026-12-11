import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EpicCreateOwner,
  ListTasksResponse,
  TaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
  type ListCloudTasksRequest,
} from "@/lib/cloud-epic-tasks-query";
import { useEpicCreateForClient } from "@/hooks/epic/use-epic-create-mutation";
import { useHostClient } from "@/lib/host";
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
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";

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
  readonly permission?: NonNullable<TaskLight["epic"]>["permission"];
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
}

type CapturedCreateResponseResolver = (
  response: ResponseOfMethod<HostRpcRegistry, "epic.create">,
  variables: RequestOfMethod<HostRpcRegistry, "epic.create"> & {
    readonly attachConfirmedChat?: (input: {
      readonly epicId: string;
      readonly chatId: string;
      readonly hostId: string;
    }) => void;
  },
  redispatch: () => Promise<ResponseOfMethod<HostRpcRegistry, "epic.create">>,
  press: WritePress,
) => Promise<ResponseOfMethod<HostRpcRegistry, "epic.create">>;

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

const testState = vi.hoisted(() => ({
  activeHostId: "host-1",
  requestContextUserId: "user-1",
  capturedOptions: null as CapturedCreateOptions | null,
  capturedResolveResponse: null as CapturedCreateResponseResolver | null,
  directoryEntries: [] as readonly HostDirectoryEntry[],
  capturedMapDispatchError: null as ((cause: unknown) => unknown) | null,
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    getActiveHostId: () => testState.activeHostId,
    getRequestContextUserId: () => testState.requestContextUserId,
  }),
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: (args: {
    readonly options: CapturedCreateOptions;
    readonly resolveResponse?: CapturedCreateResponseResolver;
    readonly mapDispatchError: (cause: unknown) => unknown;
  }) => {
    testState.capturedOptions = args.options;
    testState.capturedResolveResponse = args.resolveResponse ?? null;
    testState.capturedMapDispatchError = args.mapDispatchError;
    return { mutate: vi.fn(), isPending: false };
  },
}));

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
      permission: input.permission ?? null,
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

function makeFoldedCreateRequest(
  owner: EpicCreateOwner | null,
): RequestOfMethod<HostRpcRegistry, "epic.create"> {
  return createEpicRequestSchemaV15.parse({
    epic: {
      id: "epic-confirmed",
      title: "",
      initialUserPrompt: "First message",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "draft",
      createdAt: 1,
      updatedAt: 1,
      createdBy: "user-1",
      version: "1",
    },
    repoIdentifiers: [],
    workspaces: [],
    owner,
    chat: {
      chatId: "chat-confirmed",
      parentId: null,
      hostId: "host-1",
      title: "",
      worktreeIntent: null,
      initialMessage: {
        messageId: "message-1",
        clientActionId: "action-1",
        content: { type: "doc", content: [] },
        sender: { type: "user", userId: "user-1" },
        settings: {
          harnessId: "codex",
          model: "gpt-5-codex",
          permissionMode: "supervised",
          reasoningEffort: "high",
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        accountContext: { type: "PERSONAL" },
      },
    },
  });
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

describe("useEpicCreateForClient", () => {
  beforeEach(() => {
    testState.activeHostId = "host-1";
    testState.requestContextUserId = "user-1";
    testState.capturedOptions = null;
    testState.capturedResolveResponse = null;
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
      tasks: [cachedGeneratedTask],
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
      queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0]?.epic
        ?.light?.title,
    ).toBe("Generated history title");
  });
});

describe("useEpicCreateForClient confirmed chat attachment", () => {
  function renderOptions(): {
    readonly queryClient: QueryClient;
    readonly options: CapturedCreateOptions;
    readonly resolveResponse: CapturedCreateResponseResolver;
  } {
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
    const resolveResponse = testState.capturedResolveResponse;
    if (resolveResponse === null) {
      throw new Error("expected create response resolver");
    }
    return { queryClient, options, resolveResponse };
  }

  function currentWritePress(): WritePress {
    return {
      signIn: null,
      notice: { shows: () => true, hold: () => undefined },
      legs: new PressLegs(),
    };
  }

  it("waits for the successful create reply and attaches before the success callback runs", async () => {
    const { options, resolveResponse } = renderOptions();
    const events: string[] = [];
    const attachConfirmedChat = vi.fn(() => events.push("attach"));
    const variables = {
      ...makeFoldedCreateRequest(null),
      attachConfirmedChat,
    };
    const response = {
      roomInfo: null,
      task: makeTask({
        id: "epic-confirmed",
        title: "Created",
        createdBy: "user-1",
        updatedAt: 1,
        permission: {
          accessType: "direct",
          role: "owner",
          userId: "user-1",
          grantedBy: "user-1",
          grantedAt: 1,
        },
        repos: [],
        workspaces: [],
      }),
      initialTurnStarted: false,
    } satisfies ResponseOfMethod<HostRpcRegistry, "epic.create">;
    const createReply =
      Promise.withResolvers<ResponseOfMethod<HostRpcRegistry, "epic.create">>();
    const resolving = createReply.promise.then((confirmed) =>
      resolveResponse(
        confirmed,
        variables,
        () => Promise.resolve(confirmed),
        currentWritePress(),
      ),
    );

    expect(attachConfirmedChat).not.toHaveBeenCalled();
    createReply.resolve(response);
    await resolving;
    expect(attachConfirmedChat).toHaveBeenCalledWith({
      epicId: "epic-confirmed",
      chatId: "chat-confirmed",
      hostId: "host-1",
    });

    // `resolveResponse` is the create reply boundary; unrelated invalidations
    // and the destination route run from later settlement callbacks.
    const successVariables: CapturedCreateVariables = {
      epic: { id: "epic-confirmed" },
      chat: { chatId: "chat-confirmed" },
      workspaces: [],
    };
    options.onSuccess(response, successVariables, {
      hostId: "host-1",
      userId: null,
    });
    events.push("success-callback");
    expect(events).toEqual(["attach", "success-callback"]);
  });

  it("does not attach on refusal, failed create, or a team-owned create", async () => {
    const { options, resolveResponse } = renderOptions();
    const attachConfirmedChat = vi.fn();
    const personalVariables = {
      ...makeFoldedCreateRequest(null),
      attachConfirmedChat,
    };
    const refusal: ResponseOfMethod<HostRpcRegistry, "epic.create"> = {
      roomInfo: null,
      task: null,
      refusal: {
        kind: "local-store-unavailable",
        message: "The local store is unavailable.",
        remedy: "Rebind the local store.",
      },
    };
    await resolveResponse(
      refusal,
      personalVariables,
      () => Promise.resolve(refusal),
      currentWritePress(),
    );
    options.onError(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "create failed",
        requestId: "failed-create",
        method: "epic.create",
        fatalDetails: null,
      }),
      {
        epic: { id: "epic-confirmed" },
        chat: { chatId: "chat-confirmed" },
        workspaces: [],
      },
      { hostId: "host-1", userId: "user-1" },
    );

    const teamVariables = {
      ...makeFoldedCreateRequest({ kind: "team", teamId: "team-1" }),
      attachConfirmedChat,
    };
    const success = {
      roomInfo: null,
      task: makeTask({
        id: "epic-confirmed",
        title: "Team task",
        createdBy: "user-1",
        updatedAt: 1,
        permission: {
          accessType: "organization",
          role: "editor",
          organizationId: "team-1",
          grantedBy: "user-1",
          grantedAt: 1,
        },
        repos: [],
        workspaces: [],
      }),
      initialTurnStarted: false,
    } satisfies ResponseOfMethod<HostRpcRegistry, "epic.create">;
    for (const [request, response] of [
      [teamVariables, success],
      [personalVariables, success],
      [personalVariables, { ...success, task: null }],
      [personalVariables, { ...success, initialTurnStarted: null }],
    ] as const) {
      await resolveResponse(
        response,
        request,
        () => Promise.resolve(response),
        currentWritePress(),
      );
    }

    expect(attachConfirmedChat).not.toHaveBeenCalled();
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
    };

    const chatlessVariables: CapturedCreateVariables = {
      epic: { id: "epic-held" },
      chat: null,
      workspaces: [],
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
