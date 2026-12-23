import { refreshCloudEpicTasksOnHistoryInvalidation } from "@/lib/cloud-epic-tasks-query/cache";
import { createElement, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TaskKindFacts } from "@traycer/protocol/host/epic/task-kind";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  groupInputFromTask,
  groupTaskList,
  taskListEnvironments,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { HostLocalTasksProbes } from "@/components/layout/tabs/side-strip/host-local-tasks-probe";
import {
  useOpenTaskFacts,
  type OpenTaskFacts,
} from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import {
  useEpicGetTaskContexts,
  useEpicGetTaskContextsForClient,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The app's host: what `useHostClient` follows. */
const HOST_ID = "host-test";
/** Another computer, reached only through its own client. */
const HOST_A = "host-a";
const USER_ID = "user-test";
const OTHER_USER_ID = "user-other";
const TAB_ID = "tab-1";

const request = vi.fn();
const mockHostClient = {
  getActiveHostId: () => HOST_ID,
  getRequestContextUserId: () => USER_ID,
  onChange: () => () => undefined,
  request,
  requestWithSignal: request,
};
const requestA = vi.fn();
const hostAClient = {
  getActiveHostId: () => HOST_A,
  getRequestContextUserId: () => USER_ID,
  onChange: () => () => undefined,
  request: requestA,
  requestWithSignal: requestA,
};

vi.mock("@/lib/host", () => ({
  useHostClient: () => mockHostClient,
  useHostRuntimeClient: () => mockHostClient,
  useHostBinding: () => null,
}));
// Each named host its own client; any other name, the app's.
/** The account-wide pool: it lists tasks and refuses a write aimed at one. */
const requestPool = vi.fn();
const poolClient = {
  getActiveHostId: () => POOL_HOST_ID,
  getRequestContextUserId: () => USER_ID,
  onChange: () => () => undefined,
  request: requestPool,
  requestWithSignal: requestPool,
};
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveNamedHostClient: (_binding: unknown, hostId: string) => {
    if (hostId === HOST_A) return hostAClient;
    return hostId === POOL_HOST_ID ? poolClient : mockHostClient;
  },
}));

/** The listing's rows, and the host it names as the list's; `null` is the app's. */
const listPage = vi.hoisted(
  (): { tasks: ListTaskLight[]; hostId: string | null } => ({
    tasks: [],
    hostId: null,
  }),
);
/** The host each open task's session is served from. */
const sessionHosts = vi.hoisted(() => new Map<string, string>());
const openTask = vi.hoisted(() => ({ epicId: "", session: {} }));

// The task list's loaded pages: only what a case puts on them.
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: listPage.tasks,
    currentUserId: USER_ID,
    hostId: listPage.hostId ?? HOST_ID,
  }),
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({ epicId: openTask.epicId, hostId: HOST_ID }),
}));
// The organization the History menus' Labels submenu stands in: ready, with
// no labels, so Factory is the only row its tests look at.
vi.mock("@/hooks/organization/organization-context", async (load) => {
  const actual =
    await load<typeof import("@/hooks/organization/organization-context")>();
  const { organizationViewHookOverrides } =
    await import("@/__tests__/organization-view-source");
  const view = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  const organization = {
    supported: true,
    hostSupport: true,
    userId: "user-test",
    readView: () => view,
    subscribeView: () => () => undefined,
    register: () => () => undefined,
    openDialog: () => undefined,
    command: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
  };
  return {
    ...actual,
    useOrganization: () => organization,
    useOrganizationTasks: () => organization,
    ...organizationViewHookOverrides(() => view, actual.taskOrganization),
  };
});
/** Whether the task's computer advertises `epic.setTaskKind`. */
const hostSupport = vi.hoisted(() => ({
  setTaskKind: true,
  /** Hosts that never advertise it, as the pool does not. */
  without: [] as string[],
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: (hostId: string | null, method: string) =>
    method !== "epic.setTaskKind" ||
    (hostSupport.setTaskKind &&
      (hostId === null || !hostSupport.without.includes(hostId))),
}));
vi.mock("@/components/epic-canvas/view-tab-context", () => ({
  useEpicViewTabId: () => TAB_ID,
}));
vi.mock("@/lib/registries/epic-session-registry", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getOpenEpicRegistry: () => ({
    subscribe: () => () => undefined,
    peek: (epicId: string) =>
      epicId === openTask.epicId ? openTask.session : null,
  }),
  getEpicSessionHandleHostId: () => HOST_ID,
  getEpicSessionHostId: (epicId: string) => sessionHosts.get(epicId) ?? null,
}));

// Ready, and named by the client it is asked about, as a query's key is.
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (
    client: {
      readonly getActiveHostId: () => string;
      readonly getRequestContextUserId: () => string;
    } | null,
  ) => ({
    hostId: client === null ? null : client.getActiveHostId(),
    isReady: client !== null,
    hasRpcEndpoint: client !== null,
    canExecute: client !== null,
    requestContextUserId:
      client === null ? null : client.getRequestContextUserId(),
  }),
}));

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function listTaskLight(id: string, title: string): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
  };
}

function phaseTaskLight(id: string): ListTaskLight {
  return {
    phase: {
      light: {
        id,
        title: id,
        userQuery: "",
        phaseLength: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
  };
}

describe("useEpicGetTaskContexts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The dispatch-time preflight reads the live verdict: every production
    // caller of this hook is cloud-gated, so the fixture holds one.
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER_ID, userName: "U", email: "u@example.com" },
        { userId: USER_ID, username: "U" },
        [],
      );
    request.mockImplementation((method: string, params: unknown) => {
      if (method !== "epic.getTaskContexts") {
        return Promise.reject(new Error(`unexpected method: ${method}`));
      }
      const taskIds = (params as { taskIds: string[] }).taskIds;
      const tasks: GetTaskContextsResponse["tasks"] = {};
      for (const id of taskIds) {
        tasks[id] = { status: "found", task: listTaskLight(id, `Title ${id}`) };
      }
      return Promise.resolve({ tasks });
    });
  });

  afterEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  it.each([
    {
      host: "a @1.7 host, as pending first sync with its owner answered",
      siblings: {
        ownerEnvironmentIdByTaskId: {},
        syncPendingTaskIds: ["epic-context-only"],
      },
      syncPending: true,
      ownerAnswered: true,
    },
    {
      host: "a @1.6 host, with its owner answered and nothing about sync",
      siblings: { ownerEnvironmentIdByTaskId: {} },
      syncPending: undefined,
      ownerAnswered: true,
    },
    {
      host: "a @1.5 host, with neither",
      siblings: {},
      syncPending: undefined,
      ownerAnswered: false,
    },
  ])(
    "reads a context-only task from $host",
    async ({ siblings, syncPending, ownerAnswered }) => {
      const taskId = "epic-context-only";
      request.mockImplementationOnce(() =>
        Promise.resolve({
          tasks: {
            [taskId]: {
              status: "found",
              task: listTaskLight(taskId, "Context only"),
            },
          },
          ...siblings,
        }),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const { result } = renderHook(
        () => useEpicGetTaskContexts([taskId], USER_ID, { enabled: true }),
        { wrapper: makeWrapper(queryClient) },
      );

      await waitFor(() => {
        expect(result.current.tasksById.has(taskId)).toBe(true);
      });
      expect(result.current.tasksById.get(taskId)?.syncPending).toBe(
        syncPending,
      );
      expect(result.current.ownerEnvironmentAnsweredTaskIds.has(taskId)).toBe(
        ownerAnswered,
      );
    },
  );

  it("reuses a completed batch across a remount inside the stale window", async () => {
    // History remounts whenever the route is revisited. With the default zero
    // stale time each visit re-fanned the batch into one `POST /tasks/context`
    // per id, which is what made an idle host emit them continuously.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const taskIds = ["epic-a", "epic-b"];

    const first = renderHook(
      () => useEpicGetTaskContexts(taskIds, USER_ID, { enabled: true }),
      { wrapper: makeWrapper(queryClient) },
    );
    await waitFor(() => {
      expect(first.result.current.tasksById.get("epic-a")).toBeDefined();
    });
    expect(request).toHaveBeenCalledTimes(1);

    first.unmount();
    const second = renderHook(
      () => useEpicGetTaskContexts(taskIds, USER_ID, { enabled: true }),
      { wrapper: makeWrapper(queryClient) },
    );
    await waitFor(() => {
      expect(second.result.current.tasksById.get("epic-b")).toBeDefined();
    });

    expect(request).toHaveBeenCalledTimes(1);
  });

  it("explicitly refetches each capped batch inside the stale window", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const taskIds = Array.from({ length: 64 }, (_, index) => `epic-${index}`);
    const { result } = renderHook(
      () => useEpicGetTaskContexts(taskIds, USER_ID, { enabled: true }),
      { wrapper: makeWrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.tasksById.size).toBe(taskIds.length);
    });
    expect(request).toHaveBeenCalledTimes(2);

    await act(async () => {
      await result.current.refetch();
    });

    expect(request).toHaveBeenCalledTimes(4);
    const requestedIds = request.mock.calls.map((call) => {
      expect(call[0]).toBe("epic.getTaskContexts");
      const params = call[1] as { readonly taskIds: readonly string[] };
      expect(params.taskIds.length).toBeLessThanOrEqual(
        GET_TASK_CONTEXTS_MAX_IDS,
      );
      return params.taskIds;
    });
    expect(requestedIds.slice(0, 2).flat().toSorted()).toEqual(
      taskIds.toSorted(),
    );
    expect(requestedIds.slice(2).flat().toSorted()).toEqual(taskIds.toSorted());
  });

  it("refetches for a different user - a permission-scoped answer is never shared", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const taskIds = ["epic-a"];

    const { result, rerender } = renderHook(
      (props: { readonly userId: string }) =>
        useEpicGetTaskContexts(taskIds, props.userId, { enabled: true }),
      {
        wrapper: makeWrapper(queryClient),
        initialProps: { userId: USER_ID },
      },
    );
    await waitFor(() => {
      expect(result.current.tasksById.get("epic-a")).toBeDefined();
    });
    expect(request).toHaveBeenCalledTimes(1);

    rerender({ userId: OTHER_USER_ID });
    await waitFor(() => {
      expect(request).toHaveBeenCalledTimes(2);
    });
  });

  it("is pending until a batch first answers, and not while an answered batch refetches", async () => {
    // `isFetching` cannot tell these two apart, which is what a reader needs to
    // know to keep trusting a settled answer through its own refresh.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let answerFirst: (response: GetTaskContextsResponse) => void = () =>
      undefined;
    request.mockImplementationOnce(
      () =>
        new Promise<GetTaskContextsResponse>((resolve) => {
          answerFirst = resolve;
        }),
    );
    const { result } = renderHook(
      () => useEpicGetTaskContexts(["epic-a"], USER_ID, { enabled: true }),
      { wrapper: makeWrapper(queryClient) },
    );
    await waitFor(() => {
      expect(request).toHaveBeenCalledTimes(1);
    });
    expect(result.current.isPending).toBe(true);
    expect(result.current.isFetching).toBe(true);

    await act(async () => {
      answerFirst({
        tasks: {
          "epic-a": {
            status: "found",
            task: listTaskLight("epic-a", "Title epic-a"),
          },
        },
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
    });

    request.mockImplementationOnce(
      () => new Promise<GetTaskContextsResponse>(() => undefined),
    );
    act(() => {
      void result.current.refetch();
    });
    await waitFor(() => {
      expect(result.current.isFetching).toBe(true);
    });
    expect(result.current.isPending).toBe(false);
  });

  it("merges @1.4 recent activity into found rows and leaves it absent for older responses", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const activityTask = listTaskLight("epic-with-activity", "Activity task");
    const legacyTask = listTaskLight("epic-without-activity", "Legacy task");
    request
      .mockImplementationOnce(() =>
        Promise.resolve({
          tasks: {
            "epic-with-activity": { status: "found", task: activityTask },
          },
          recentAtByTaskId: { "epic-with-activity": 1_234 },
        }),
      )
      .mockImplementationOnce(() =>
        Promise.resolve({
          tasks: {
            "epic-without-activity": { status: "found", task: legacyTask },
          },
        }),
      );

    const withActivity = renderHook(
      () =>
        useEpicGetTaskContexts(["epic-with-activity"], USER_ID, {
          enabled: true,
        }),
      { wrapper: makeWrapper(queryClient) },
    );
    await waitFor(() => {
      expect(
        withActivity.result.current.tasksById.get("epic-with-activity")
          ?.recentAt,
      ).toBe(1_234);
    });

    const withoutActivity = renderHook(
      () =>
        useEpicGetTaskContexts(["epic-without-activity"], USER_ID, {
          enabled: true,
        }),
      { wrapper: makeWrapper(queryClient) },
    );
    await waitFor(() => {
      expect(
        withoutActivity.result.current.tasksById.has("epic-without-activity"),
      ).toBe(true);
    });

    expect(
      withoutActivity.result.current.tasksById.get("epic-without-activity")
        ?.recentAt,
    ).toBeUndefined();
  });
});

describe("a host's answer about where its tasks are kept", () => {
  const LOCAL = "epic-local";
  const ELSEWHERE = "epic-elsewhere";
  const UNDECIDED = "epic-undecided";

  function found(ids: readonly string[]): GetTaskContextsResponse["tasks"] {
    const tasks: GetTaskContextsResponse["tasks"] = {};
    for (const id of ids) {
      tasks[id] = { status: "found", task: listTaskLight(id, id) };
    }
    return tasks;
  }

  /** A host that keeps `LOCAL` only on itself and cannot decide `UNDECIDED`. */
  function answerWithHome(
    method: string,
    params: unknown,
  ): Promise<GetTaskContextsResponse> {
    if (method !== "epic.getTaskContexts") {
      return Promise.reject(new Error(`unexpected method: ${method}`));
    }
    const ids = (params as { taskIds: string[] }).taskIds;
    return Promise.resolve({
      tasks: found(ids.filter((id) => id !== UNDECIDED)),
      localHomedTaskIds: ids.filter((id) => id === LOCAL),
    });
  }

  function newQueryClient(): QueryClient {
    return new QueryClient({ defaultOptions: { queries: { retry: false } } });
  }

  /** Host A's read, through the client the app resolves for A by name. */
  function renderHostARead(
    queryClient: QueryClient,
    taskIds: readonly string[],
    initial: { readonly userId: string; readonly enabled: boolean },
  ) {
    return renderHook(
      (props: { readonly userId: string; readonly enabled: boolean }) =>
        useEpicGetTaskContextsForClient(
          useHostClientForHostId(HOST_A),
          taskIds,
          props.userId,
          { enabled: props.enabled },
        ),
      { wrapper: makeWrapper(queryClient), initialProps: initial },
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER_ID, userName: "U", email: "u@example.com" },
        { userId: USER_ID, username: "U" },
        [],
      );
    request.mockImplementation(answerWithHome);
    requestA.mockImplementation(answerWithHome);
  });

  afterEach(() => {
    useAuthStore.getState().setSignedOut();
  });

  it("asks host A through A's own client while the app is on another host, and files the answer under A", async () => {
    const queryClient = newQueryClient();
    const { result } = renderHostARead(queryClient, [LOCAL], {
      userId: USER_ID,
      enabled: true,
    });
    await waitFor(() => {
      expect(result.current.localHomedTaskIds.has(LOCAL)).toBe(true);
    });
    expect(requestA).toHaveBeenCalledTimes(1);
    expect(requestA.mock.calls[0]?.slice(0, 2)).toEqual([
      "epic.getTaskContexts",
      { taskIds: [LOCAL] },
    ]);
    expect(request).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope(HOST_A, "epic.getTaskContexts"),
      }),
    ).toHaveLength(1);
    expect(
      queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope(HOST_ID, "epic.getTaskContexts"),
      }),
    ).toHaveLength(0);
  });

  it("answers for each id the host found, local or not, and not for one it could not decide", async () => {
    const { result } = renderHostARead(
      newQueryClient(),
      [LOCAL, ELSEWHERE, UNDECIDED],
      { userId: USER_ID, enabled: true },
    );
    await waitFor(() => {
      expect(result.current.homeAnsweredTaskIds.size).toBeGreaterThan(0);
    });
    expect([...result.current.homeAnsweredTaskIds].toSorted()).toEqual(
      [ELSEWHERE, LOCAL].toSorted(),
    );
    expect([...result.current.localHomedTaskIds]).toEqual([LOCAL]);
  });

  it("keeps another host's context row free of this host's pending marker", async () => {
    const sharedCache = newQueryClient();
    request.mockImplementationOnce(() =>
      Promise.resolve({
        tasks: found([LOCAL]),
        syncPendingTaskIds: [LOCAL],
      }),
    );
    const first = renderHook(
      () => useEpicGetTaskContexts([LOCAL], USER_ID, { enabled: true }),
      { wrapper: makeWrapper(sharedCache) },
    );
    await waitFor(() =>
      expect(first.result.current.tasksById.get(LOCAL)?.syncPending).toBe(true),
    );
    requestA.mockImplementationOnce(() =>
      Promise.resolve({ tasks: found([LOCAL]), syncPendingTaskIds: [] }),
    );
    const { result } = renderHostARead(sharedCache, [LOCAL], {
      userId: USER_ID,
      enabled: true,
    });
    await waitFor(() => {
      expect(result.current.tasksById.has(LOCAL)).toBe(true);
    });
    expect(result.current.tasksById.get(LOCAL)).not.toHaveProperty(
      "syncPending",
    );
    expect(first.result.current.tasksById.get(LOCAL)?.syncPending).toBe(true);
    request.mockImplementationOnce(() =>
      Promise.resolve({
        tasks: found([LOCAL]),
        syncPendingTaskIds: [],
      }),
    );
    act(() =>
      refreshCloudEpicTasksOnHistoryInvalidation(sharedCache, {
        hostId: HOST_ID,
        userId: USER_ID,
      }),
    );
    await waitFor(() =>
      expect(first.result.current.tasksById.get(LOCAL)).toMatchObject({
        listedByPeerId: HOST_ID,
      }),
    );
    await waitFor(() =>
      expect(
        first.result.current.tasksById.get(LOCAL)?.syncPending,
      ).toBeUndefined(),
    );
    expect(requestA).toHaveBeenCalledTimes(1);
  });

  it("reads again when History changes during the first read, and drops the older answer", async () => {
    const queryClient = newQueryClient();
    let answerFirst: (response: GetTaskContextsResponse) => void = () =>
      undefined;
    request.mockImplementationOnce(
      () =>
        new Promise<GetTaskContextsResponse>((resolve) => {
          answerFirst = resolve;
        }),
    );
    request.mockImplementationOnce(() =>
      Promise.resolve({ tasks: found([LOCAL]), syncPendingTaskIds: [] }),
    );
    const { result } = renderHook(
      () => useEpicGetTaskContexts([LOCAL], USER_ID, { enabled: true }),
      { wrapper: makeWrapper(queryClient) },
    );
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    act(() =>
      refreshCloudEpicTasksOnHistoryInvalidation(queryClient, {
        hostId: HOST_ID,
        userId: USER_ID,
      }),
    );
    await waitFor(() => expect(result.current.tasksById.has(LOCAL)).toBe(true));
    await act(async () => {
      answerFirst({ tasks: found([LOCAL]), syncPendingTaskIds: [LOCAL] });
      await Promise.resolve();
    });

    expect(request).toHaveBeenCalledTimes(2);
    expect(result.current.tasksById.get(LOCAL)?.syncPending).toBeUndefined();
  });

  it("takes no answer from an older host's batch, which carries no home marker", async () => {
    requestA.mockImplementation(() =>
      Promise.resolve({ tasks: found([LOCAL, ELSEWHERE]) }),
    );
    const { result } = renderHostARead(newQueryClient(), [LOCAL, ELSEWHERE], {
      userId: USER_ID,
      enabled: true,
    });
    await waitFor(() => {
      expect(result.current.tasksById.size).toBe(2);
    });
    expect(result.current.homeAnsweredTaskIds.size).toBe(0);
    expect(result.current.localHomedTaskIds.size).toBe(0);
  });

  it("keeps which batch carried the marker: only that batch's ids are answered", async () => {
    const taskIds = Array.from(
      { length: GET_TASK_CONTEXTS_MAX_IDS + 2 },
      (_, index) => `epic-${String(index)}`,
    );
    requestA.mockImplementation((_method: string, params: unknown) => {
      const ids = (params as { taskIds: string[] }).taskIds;
      // The first batch from a host that marks home; the second, as an older
      // negotiation would, with no marker.
      return Promise.resolve(
        ids.includes("epic-0")
          ? { tasks: found(ids), localHomedTaskIds: [] }
          : { tasks: found(ids) },
      );
    });
    const { result } = renderHostARead(newQueryClient(), taskIds, {
      userId: USER_ID,
      enabled: true,
    });
    await waitFor(() => {
      expect(result.current.tasksById.size).toBe(taskIds.length);
    });
    expect([...result.current.homeAnsweredTaskIds].toSorted()).toEqual(
      taskIds.slice(0, GET_TASK_CONTEXTS_MAX_IDS).toSorted(),
    );
  });

  it("does not carry A's answer over to another account", async () => {
    const { result, rerender } = renderHostARead(newQueryClient(), [LOCAL], {
      userId: USER_ID,
      enabled: true,
    });
    await waitFor(() => {
      expect(result.current.localHomedTaskIds.has(LOCAL)).toBe(true);
    });
    requestA.mockImplementation(
      () => new Promise<GetTaskContextsResponse>(() => undefined),
    );

    rerender({ userId: OTHER_USER_ID, enabled: true });

    await waitFor(() => {
      expect(requestA).toHaveBeenCalledTimes(2);
    });
    expect(result.current.homeAnsweredTaskIds.size).toBe(0);
    expect(result.current.localHomedTaskIds.size).toBe(0);
  });

  it("sends nothing to A while the cloud verdict holds the read back", async () => {
    const { result } = renderHostARead(newQueryClient(), [LOCAL], {
      userId: USER_ID,
      enabled: false,
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(requestA).not.toHaveBeenCalled();
    expect(result.current.homeAnsweredTaskIds.size).toBe(0);
  });

  it("checks the verdict again at dispatch: a read enabled without one sends nothing to A", async () => {
    useAuthStore.getState().setSignedOut();
    const { result } = renderHostARead(newQueryClient(), [LOCAL], {
      userId: USER_ID,
      enabled: true,
    });
    await waitFor(() => {
      const { error } = result.current;
      // The refusal the dispatch-time check raises, not a host's answer.
      expect(error instanceof HostRpcError ? error.requestId : null).toBe(
        "client-pre-flight",
      );
    });
    expect(requestA).not.toHaveBeenCalled();
    expect(result.current.homeAnsweredTaskIds.size).toBe(0);
  });
});

describe("a task the list reads by id", () => {
  /** No tab names a host: each task is read on the list's. */
  const NO_SERVING_HOSTS: ReadonlyMap<string, string> = new Map();
  const FACTORY_ID = "epic-factory";
  const TASK_ID = "epic-task";
  const LOCAL_ID = "epic-local";
  const DENIED_ID = "epic-denied";
  const PHASE_ID = "phase-1";
  /** More than the longest a written kind is held busy awaiting its read-back. */
  const KIND_READ_BACK_WINDOW_MS = 20_000;
  const FACTS: Readonly<Record<string, TaskKindFacts>> = {
    [FACTORY_ID]: {
      kind: "factory",
      appearance: { color: "green", mascot: null },
    },
    [TASK_ID]: { kind: "task" },
    [LOCAL_ID]: { kind: "task" },
    [PHASE_ID]: { kind: "task" },
  };

  /** The kinds the fake host has been told to hold, over `FACTS`. */
  const writtenKinds = new Map<string, TaskKindFacts>();
  /**
   * The host's answer: every id found with the kind its row names, except one
   * the cloud refused to say anything about.
   */
  function answer(taskIds: readonly string[]): GetTaskContextsResponse {
    const tasks: GetTaskContextsResponse["tasks"] = {};
    const taskKindByTaskId: Record<string, TaskKindFacts> = {};
    for (const id of taskIds) {
      if (id === DENIED_ID) {
        tasks[id] = { status: "unknown", reason: "denied" };
        continue;
      }
      tasks[id] = {
        status: "found",
        task: id === PHASE_ID ? phaseTaskLight(id) : listTaskLight(id, id),
      };
      const facts =
        writtenKinds.get(id) ?? (Object.hasOwn(FACTS, id) ? FACTS[id] : null);
      if (facts !== null) taskKindByTaskId[id] = facts;
    }
    return {
      tasks,
      taskKindByTaskId,
      localHomedTaskIds: taskIds.filter((id) => id === LOCAL_ID),
    };
  }

  function answerRequest(
    method: string,
    params: unknown,
  ): Promise<GetTaskContextsResponse | object> {
    if (method === "epic.setTaskKind") {
      const write = params as {
        epicId: string;
        kind: "task" | "factory";
        appearance: { color: string; mascot: null } | null;
      };
      writtenKinds.set(
        write.epicId,
        write.kind === "factory" && write.appearance !== null
          ? { kind: "factory", appearance: write.appearance }
          : { kind: "task" },
      );
      return Promise.resolve({});
    }
    if (method !== "epic.getTaskContexts") {
      return Promise.reject(new Error(`unexpected method: ${method}`));
    }
    const taskIds = (params as { taskIds: string[] }).taskIds;
    return Promise.resolve(answer(taskIds));
  }

  function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
    return createElement(makeWrapper(new QueryClient()), null, children);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: USER_ID, userName: "U", email: "u@example.com" },
        { userId: USER_ID, username: "U" },
        [],
      );
    listPage.tasks = [];
    listPage.hostId = null;
    hostSupport.setTaskKind = true;
    hostSupport.without = [];
    writtenKinds.clear();
    request.mockImplementation(answerRequest);
  });

  afterEach(() => {
    cleanup();
    // A change of kind is held busy for a while after it is written: let it
    // lapse, so no case leaves the next one's task busy.
    if (vi.isFakeTimers()) vi.advanceTimersByTime(KIND_READ_BACK_WINDOW_MS);
    vi.restoreAllMocks();
    vi.useRealTimers();
    useAuthStore.getState().setSignedOut();
    sessionHosts.clear();
  });

  /** The list's facts, with the probes that read its tasks mounted. */
  function OpenTaskFactsProbed(props: {
    readonly taskIds: readonly string[];
    readonly onFacts: (facts: OpenTaskFacts) => void;
  }): ReactNode {
    const { onFacts } = props;
    const facts = useOpenTaskFacts(props.taskIds, NO_SERVING_HOSTS);
    useEffect(() => {
      onFacts(facts);
    }, [facts, onFacts]);
    return (
      <HostLocalTasksProbes
        taskIdsByHost={facts.unkindedIdsByHost}
        userId={facts.viewerId}
      />
    );
  }

  /** The latest facts the list has for `taskIds`. */
  function renderOpenTaskFacts(
    taskIds: readonly string[],
  ): () => OpenTaskFacts | null {
    let latest: OpenTaskFacts | null = null;
    render(
      <OpenTaskFactsProbed
        taskIds={taskIds}
        onFacts={(facts) => {
          latest = facts;
        }}
      />,
      { wrapper },
    );
    return () => latest;
  }

  it("puts a factory no loaded page names as a factory, in its colour", async () => {
    const facts = renderOpenTaskFacts([FACTORY_ID]);
    await waitFor(() => {
      expect(facts()?.byId.get(FACTORY_ID)?.kind).toBe("factory");
    });
    const model = groupTaskList({
      rows: [...(facts()?.byId.values() ?? [])],
      environments: taskListEnvironments([], []),
      viewerId: USER_ID,
      groupBy: "kind",
    });
    expect(
      model.environmentSections.map((section) => [
        section.key,
        section.rows.map((row) => [row.id, row.kind]),
      ]),
    ).toEqual([["shared", [[FACTORY_ID, "factory"]]]]);
    expect(facts()?.byId.get(FACTORY_ID)?.badgeColor).toBe("green");
  });

  it("takes a factory's kind from its own read when a loaded page lists it without one", async () => {
    listPage.tasks = [listTaskLight(FACTORY_ID, FACTORY_ID)];
    const facts = renderOpenTaskFacts([FACTORY_ID]);
    await waitFor(() => {
      expect(facts()?.byId.get(FACTORY_ID)?.kind).toBe("factory");
    });
    expect(facts()?.byId.get(FACTORY_ID)?.badgeColor).toBe("green");
  });

  it("draws a colour it has no art for as the unset tile, and a known one in its own", () => {
    const fillOf = (color: string): string | null => {
      const row = groupInputFromTask({
        ...listTaskLight(FACTORY_ID, FACTORY_ID),
        kind: "factory",
        appearance: { color, mascot: null },
      });
      const { container, unmount } = render(
        <FactoryBadge color={row?.badgeColor ?? null} className={undefined} />,
      );
      const fill =
        container.querySelector("rect")?.getAttribute("fill") ?? null;
      unmount();
      return fill;
    };
    expect(fillOf("a-colour-added-later")).toBe("#7d8582");
    expect(fillOf("green")).toBe("#3fa66a");
  });
});
