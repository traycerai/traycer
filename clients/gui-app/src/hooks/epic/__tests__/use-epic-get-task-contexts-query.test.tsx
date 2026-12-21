import { refreshCloudEpicTasksOnHistoryInvalidation } from "@/lib/cloud-epic-tasks-query/cache";
import { createElement, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { userEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import type { TaskKindFacts } from "@traycer/protocol/host/epic/task-kind";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  groupInputFromTask,
  groupTaskList,
  TASK_LIST_BADGE_COLORS,
  taskListEnvironments,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { HostLocalTasksProbes } from "@/components/layout/tabs/side-strip/host-local-tasks-probe";
import {
  useOpenTaskFacts,
  type OpenTaskFacts,
} from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import {
  HistoryOrganizationDropdown,
  HistoryTaskOrganizationMenu,
} from "@/components/organization/task-organization-menu";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import {
  FactoryLabelItem,
  FactoryLabelSheetRow,
} from "@/components/task-bots/factory-label";
import { useListedTask } from "@/components/task-bots/listed-task";
import { registerTaskListActions } from "@/components/task-bots/new-conversation-actions";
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

  it("marks a task in a context-only host answer as pending first sync", async () => {
    request.mockImplementationOnce(() =>
      Promise.resolve({
        tasks: {
          "epic-context-only": {
            status: "found",
            task: listTaskLight("epic-context-only", "Context only"),
          },
        },
        syncPendingTaskIds: ["epic-context-only"],
      }),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result } = renderHook(
      () =>
        useEpicGetTaskContexts(["epic-context-only"], USER_ID, {
          enabled: true,
        }),
      { wrapper: makeWrapper(queryClient) },
    );

    await waitFor(() => {
      expect(
        result.current.tasksById.get("epic-context-only")?.syncPending,
      ).toBe(true);
    });
  });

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
  const UNSTATED_ID = "epic-unstated";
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
  /** While set, the host holds back every read of task contexts until it settles. */
  let readGate: Promise<void> | null = null;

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
    return readGate === null
      ? Promise.resolve(answer(taskIds))
      : readGate.then(() => answer(taskIds));
  }

  function refused(
    code: "FORBIDDEN" | "E_WRITE_NOT_APPLIED" | "RPC_ERROR",
  ): HostRpcError {
    return new HostRpcError({
      code,
      message: "Not saved",
      requestId: "req-kind",
      method: "epic.setTaskKind",
      fatalDetails: null,
    });
  }

  function setTaskKindCalls(): number {
    return request.mock.calls.filter(
      ([method]) => method === "epic.setTaskKind",
    ).length;
  }

  function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
    return createElement(makeWrapper(new QueryClient()), null, children);
  }

  /** What the task's own read says it is, beside the panel's menu. */
  function ReadKind(props: { readonly taskId: string }): ReactNode {
    const { row } = useListedTask(props.taskId);
    return (
      <span data-testid="read-kind">
        {row === null
          ? "unread"
          : `${row.kind ?? "unstated"}:${String(row.homeLocal)}`}
      </span>
    );
  }

  /**
   * The Factory label as a task tab's Labels menu draws it, opened. Resolves
   * once the task's own read has answered, so a case asserts the settled row.
   */
  async function renderFactoryLabel(
    taskId: string,
    canEdit: boolean,
    rightsUnknown: boolean,
  ): Promise<HTMLElement> {
    // The busy window after a write is a timer: fake, so each case ends it.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openTask.epicId = taskId;
    render(
      <ContextMenu>
        <ContextMenuTrigger>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <ReadKind taskId={taskId} />
          <FactoryLabelItem
            taskId={taskId}
            canEdit={canEdit}
            rightsUnknown={rightsUnknown}
            dropdown={false}
          />
        </ContextMenuContent>
      </ContextMenu>,
      { wrapper },
    );
    return openFactoryMenu(true);
  }

  /**
   * Opens the menu again, as a press on the row does. With `settled`, once
   * its task's read has answered; without, as it stands, for a case that
   * holds the read.
   */
  async function openFactoryMenu(settled: boolean): Promise<HTMLElement> {
    fireEvent.contextMenu(screen.getByText("Open"));
    const item = await screen.findByRole("menuitemcheckbox", {
      name: /Factory/,
    });
    if (settled) {
      await waitFor(() => {
        expect(item.textContent).not.toContain("Checking this task…");
      });
    }
    return item;
  }

  function kindWrite(): unknown {
    return request.mock.calls.find(
      ([method]) => method === "epic.setTaskKind",
    )?.[1];
  }

  function isDisabled(item: HTMLElement): boolean {
    return item.getAttribute("aria-disabled") === "true";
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
    readGate = null;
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
      groupBy: "none",
    });
    expect(
      model.environmentSections.map((section) => [
        section.key,
        section.rows.map((row) => [row.id, row.kind]),
      ]),
    ).toEqual([["personal", [[FACTORY_ID, "factory"]]]]);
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

  it("reads a task's kind for its Factory label through the host serving its session, never the app's", async () => {
    sessionHosts.set(TASK_ID, HOST_A);
    // Host A has it as a factory; the app's host has a task of that id.
    requestA.mockImplementation(() =>
      Promise.resolve({
        tasks: {
          [TASK_ID]: {
            status: "found",
            task: listTaskLight(TASK_ID, TASK_ID),
          },
        },
        taskKindByTaskId: { [TASK_ID]: FACTS[FACTORY_ID] },
        localHomedTaskIds: [],
      }),
    );
    const item = await renderFactoryLabel(TASK_ID, true, false);

    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe("factory:false");
    });
    expect(item.getAttribute("aria-checked")).toBe("true");
    expect(
      request.mock.calls
        .filter(([method]) => method === "epic.getTaskContexts")
        .flatMap((call) => (call[1] as { taskIds: string[] }).taskIds),
    ).not.toContain(TASK_ID);

    fireEvent.click(item);
    await waitFor(() => {
      expect(requestA).toHaveBeenCalledWith("epic.setTaskKind", {
        epicId: TASK_ID,
        kind: "task",
        appearance: null,
      });
    });
    expect(kindWrite()).toBeUndefined();
  });

  /**
   * The Factory label as the phone's Labels sheet draws it. Resolves once the
   * task's own read has answered, so a case asserts the settled row.
   */
  async function renderFactorySheetRow(
    taskId: string,
    canEdit: boolean,
    onPressed: () => void,
  ): Promise<HTMLElement> {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openTask.epicId = taskId;
    render(
      <FactoryLabelSheetRow
        taskId={taskId}
        canEdit={canEdit}
        rightsUnknown={false}
        onPressed={onPressed}
      />,
      { wrapper },
    );
    const row = await screen.findByRole("checkbox", { name: /Factory/ });
    await waitFor(() => {
      expect(row.textContent).not.toContain("Checking this task…");
    });
    return row;
  }

  it("ticks a task into a factory from the phone's Labels sheet, which then closes", async () => {
    const onPressed = vi.fn();
    const row = await renderFactorySheetRow(TASK_ID, true, onPressed);
    expect(row.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(row);

    await waitFor(() => {
      expect(kindWrite()).toEqual({
        epicId: TASK_ID,
        kind: "factory",
        appearance: { color: TASK_LIST_BADGE_COLORS[0], mascot: null },
      });
    });
    expect(onPressed).toHaveBeenCalledOnce();
  });

  it("is disabled in the phone's Labels sheet for a task the person may not edit, and a press neither writes nor closes it", async () => {
    const onPressed = vi.fn();
    const row = await renderFactorySheetRow(TASK_ID, false, onPressed);

    expect(row.hasAttribute("disabled")).toBe(true);
    expect(row.textContent).toContain("You can't edit this task.");
    fireEvent.click(row);
    expect(setTaskKindCalls()).toBe(0);
    expect(onPressed).not.toHaveBeenCalled();
  });

  it("ticks a task into a factory in the first colour no listed factory has, and closes the menu", async () => {
    const item = await renderFactoryLabel(TASK_ID, true, false);
    expect(item.getAttribute("aria-checked")).toBe("false");
    expect(isDisabled(item)).toBe(false);

    fireEvent.click(item);

    await waitFor(() => {
      expect(kindWrite()).toEqual({
        epicId: TASK_ID,
        kind: "factory",
        appearance: { color: TASK_LIST_BADGE_COLORS[0], mascot: null },
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("takes the next colour when a listed factory already has the first", async () => {
    listPage.tasks = [
      {
        ...listTaskLight("epic-other", "epic-other"),
        kind: "factory",
        appearance: { color: TASK_LIST_BADGE_COLORS[0], mascot: null },
      },
    ];
    const item = await renderFactoryLabel(TASK_ID, true, false);

    fireEvent.click(item);

    await waitFor(() => {
      expect(kindWrite()).toEqual({
        epicId: TASK_ID,
        kind: "factory",
        appearance: { color: TASK_LIST_BADGE_COLORS[1], mascot: null },
      });
    });
  });

  it("takes the colour its environment's list gives a new factory over the global next one", async () => {
    const unregister = registerTaskListActions({
      openTask: () => undefined,
      factoryBadgeColor: () => "pink",
      taskEnvironmentId: () => "environment-1",
    });
    try {
      const item = await renderFactoryLabel(TASK_ID, true, false);

      fireEvent.click(item);

      await waitFor(() => {
        expect(kindWrite()).toEqual({
          epicId: TASK_ID,
          kind: "factory",
          appearance: { color: "pink", mascot: null },
        });
      });
    } finally {
      unregister();
    }
  });

  it("shows a factory ticked in its own colour, and unticking makes it a task without one and closes the menu", async () => {
    const item = await renderFactoryLabel(FACTORY_ID, true, false);

    expect(item.getAttribute("aria-checked")).toBe("true");
    expect(item.querySelector("rect")?.getAttribute("fill")).toBe("#3fa66a");
    fireEvent.click(item);

    await waitFor(() => {
      expect(kindWrite()).toEqual({
        epicId: FACTORY_ID,
        kind: "task",
        appearance: null,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it.each([
    [
      "a task kept only on this computer",
      LOCAL_ID,
      true,
      "A task kept only on this computer can't be a factory.",
    ],
    [
      "a task whose read answered nothing",
      DENIED_ID,
      true,
      "This task couldn't be read.",
    ],
    [
      "a listed task whose kind its read leaves unknown",
      UNSTATED_ID,
      true,
      "This task couldn't be read.",
    ],
    ["a phase", PHASE_ID, true, "Only a task can be a factory."],
    [
      "a task the person may not edit",
      TASK_ID,
      false,
      "You can't edit this task.",
    ],
  ] as const)(
    "is disabled with its reason for %s, and sends nothing when pressed",
    async (_title, taskId, canEdit, reason) => {
      const item = await renderFactoryLabel(taskId, canEdit, false);

      expect(isDisabled(item)).toBe(true);
      expect(item.textContent).toContain(reason);
      fireEvent.click(item);
      expect(setTaskKindCalls()).toBe(0);
    },
  );

  it("is disabled, saying it is checking, while the task's kind is on its way", async () => {
    request.mockImplementation(
      () => new Promise<GetTaskContextsResponse>(() => undefined),
    );
    openTask.epicId = TASK_ID;
    render(
      <ContextMenu>
        <ContextMenuTrigger>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <FactoryLabelItem
            taskId={TASK_ID}
            canEdit
            rightsUnknown={false}
            dropdown={false}
          />
        </ContextMenuContent>
      </ContextMenu>,
      { wrapper },
    );
    fireEvent.contextMenu(screen.getByText("Open"));

    const item = await screen.findByRole("menuitemcheckbox", {
      name: /Factory/,
    });
    await waitFor(() => {
      expect(item.textContent).toContain("Checking this task…");
    });
    expect(isDisabled(item)).toBe(true);
    fireEvent.click(item);
    expect(setTaskKindCalls()).toBe(0);
  });

  it("is disabled when the task's computer cannot make factories yet", async () => {
    hostSupport.setTaskKind = false;
    const item = await renderFactoryLabel(TASK_ID, true, false);

    expect(isDisabled(item)).toBe(true);
    expect(item.textContent).toContain(
      "This task's computer can't make factories yet.",
    );
    fireEvent.click(item);
    expect(setTaskKindCalls()).toBe(0);
  });

  it("says it could not check the person's rights when the task's details failed to load, and sends nothing", async () => {
    const item = await renderFactoryLabel(TASK_ID, true, true);

    expect(isDisabled(item)).toBe(true);
    expect(item.textContent).toContain(
      "Couldn't check whether you can change this task.",
    );
    fireEvent.click(item);
    expect(setTaskKindCalls()).toBe(0);
  });

  describe("pressed, until the new kind is read back", () => {
    it("stays disabled while the read-back is held after a successful write, and a second press sends nothing", async () => {
      const item = await renderFactoryLabel(TASK_ID, true, false);
      readGate = new Promise<void>(() => undefined);

      fireEvent.click(item);
      await waitFor(() => {
        expect(writtenKinds.get(TASK_ID)?.kind).toBe("factory");
      });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      const reopened = await openFactoryMenu(false);

      expect(isDisabled(reopened)).toBe(true);
      expect(reopened.textContent).toContain("Checking this task…");
      fireEvent.click(reopened);
      expect(setTaskKindCalls()).toBe(1);
    });

    it("stays disabled when the menu is closed and reopened while the write is still pending", async () => {
      let failWrite: () => void = () => undefined;
      request.mockImplementation((method: string, params: unknown) =>
        method === "epic.setTaskKind"
          ? new Promise<unknown>((_resolve, reject) => {
              failWrite = () => {
                reject(refused("RPC_ERROR"));
              };
            })
          : answerRequest(method, params),
      );
      const item = await renderFactoryLabel(TASK_ID, true, false);

      fireEvent.click(item);
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      const reopened = await openFactoryMenu(true);

      expect(isDisabled(reopened)).toBe(true);
      fireEvent.click(reopened);
      expect(setTaskKindCalls()).toBe(1);
      // Ends the write, so the task is not left busy for the next case.
      failWrite();
      await waitFor(() => {
        expect(isDisabled(reopened)).toBe(false);
      });
    });

    it("is pressable again, with the new tick, once the read-back answers", async () => {
      const item = await renderFactoryLabel(TASK_ID, true, false);
      let release: () => void = () => undefined;
      readGate = new Promise<void>((resolve) => {
        release = resolve;
      });

      fireEvent.click(item);
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      release();
      const reopened = await openFactoryMenu(true);

      await waitFor(() => {
        expect(reopened.getAttribute("aria-checked")).toBe("true");
      });
      expect(isDisabled(reopened)).toBe(false);
    });

    it("is pressable again at once when the write fails", async () => {
      request.mockImplementation((method: string, params: unknown) =>
        method === "epic.setTaskKind"
          ? Promise.reject(refused("FORBIDDEN"))
          : answerRequest(method, params),
      );
      const item = await renderFactoryLabel(TASK_ID, true, false);

      fireEvent.click(item);
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      const reopened = await openFactoryMenu(true);

      expect(isDisabled(reopened)).toBe(false);
      expect(reopened.getAttribute("aria-checked")).toBe("false");
    });

    it("drops its spinner after 15 seconds but stays disabled, checking, until the held read-back answers", async () => {
      const item = await renderFactoryLabel(TASK_ID, true, false);
      let release: () => void = () => undefined;
      readGate = new Promise<void>((resolve) => {
        release = resolve;
      });

      fireEvent.click(item);
      await waitFor(() => {
        expect(writtenKinds.get(TASK_ID)?.kind).toBe("factory");
      });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      const BRAILLE_SPINNER = /[\u2800-\u28FF]/;
      expect((await openFactoryMenu(false)).textContent).toMatch(
        BRAILLE_SPINNER,
      );
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      act(() => {
        vi.advanceTimersByTime(KIND_READ_BACK_WINDOW_MS);
      });

      const held = await openFactoryMenu(false);
      expect(held.textContent).not.toMatch(BRAILLE_SPINNER);
      expect(held.textContent).toContain("Checking this task…");
      expect(isDisabled(held)).toBe(true);
      release();
      await waitFor(() => {
        expect(held.textContent).not.toContain("Checking this task…");
      });
      expect(isDisabled(held)).toBe(false);
      expect(held.getAttribute("aria-checked")).toBe("true");
    });
  });

  it.each([
    ["FORBIDDEN", TASK_ID, "Couldn't make this task a factory."],
    [
      "E_WRITE_NOT_APPLIED",
      TASK_ID,
      "Couldn't make this task a factory. Try again.",
    ],
    ["FORBIDDEN", FACTORY_ID, "Couldn't make this factory a task."],
    [
      "E_WRITE_NOT_APPLIED",
      FACTORY_ID,
      "Couldn't make this factory a task. Try again.",
    ],
  ] as const)(
    "says a refused write (%s) on %s plainly: %s",
    async (code, taskId, message) => {
      const toastError = vi.spyOn(toast, "error");
      request.mockImplementation((method: string, params: unknown) =>
        method === "epic.setTaskKind"
          ? Promise.reject(refused(code))
          : answerRequest(method, params),
      );
      const item = await renderFactoryLabel(taskId, true, false);

      fireEvent.click(item);

      await waitFor(() => {
        expect(toastError.mock.calls).toEqual([[message]]);
      });
      expect(setTaskKindCalls()).toBe(1);
    },
  );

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

  describe("from a History row's organize menu", () => {
    /** A History row for `taskId`, as the list builds one for a cloud task. */
    function historyRow(taskId: string): HistoryItem {
      return {
        listedByPeerId: HOST_ID,
        id: taskId,
        epicId: taskId,
        taskType: "epic",
        title: "History task",
        initialUserPrompt: "",
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_000_000,
        updatedLabel: "about 2 hours ago",
        updatedBucket: "today",
        linkedRepos: [],
        linkedWorkspaces: [],
        chatHostIds: null,
        pullRequestNumbers: [],
        worktreeBranches: [],
        worktreePaths: [],
        ownership: "mine",
        permissionRole: "owner",
        isPinned: false,
      };
    }

    /**
     * How a row's menu is reached: the phone's "⋯" dropdown or the desktop's
     * right-click menu, both the History components that mount the menu.
     */
    const PATHS = ["the phone's ⋯ dropdown", "the right-click menu"] as const;
    type Path = (typeof PATHS)[number];

    /** The query client of the menu `openHistoryFactory` mounted. */
    let historyClient = new QueryClient();

    /**
     * The row's Factory label, with the menu open at Labels. Resolves once
     * the task's own read has answered, so a case asserts the settled row.
     */
    async function openHistoryFactory(
      path: Path,
      taskId: string,
      canEdit: boolean,
    ): Promise<HTMLElement> {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const item = historyRow(taskId);
      historyClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const wrapper = makeWrapper(historyClient);
      if (path === PATHS[0]) {
        render(<HistoryOrganizationDropdown item={item} canEdit={canEdit} />, {
          wrapper,
        });
        await user.click(
          screen.getByRole("button", { name: "Organize History task" }),
        );
      } else {
        render(
          <ContextMenu>
            <ContextMenuTrigger>Open</ContextMenuTrigger>
            <ContextMenuContent>
              <HistoryTaskOrganizationMenu item={item} canEdit={canEdit} />
            </ContextMenuContent>
          </ContextMenu>,
          { wrapper },
        );
        fireEvent.contextMenu(screen.getByText("Open"));
      }
      fireEvent.click(await screen.findByRole("menuitem", { name: "Labels" }));
      return screen.findByRole("menuitemcheckbox", { name: /Factory/ });
    }

    /** Once the task's read has answered, which is when its row is settled. */
    async function settled(item: HTMLElement): Promise<HTMLElement> {
      await waitFor(() => {
        expect(item.textContent).not.toContain("Checking this task…");
      });
      return item;
    }

    it.each(PATHS)(
      "is disabled, saying it is checking, while the task's read has not answered, from %s",
      async (path) => {
        request.mockImplementation(
          () => new Promise<GetTaskContextsResponse>(() => undefined),
        );

        const item = await openHistoryFactory(path, TASK_ID, true);

        await waitFor(() => {
          expect(item.textContent).toContain("Checking this task…");
        });
        expect(isDisabled(item)).toBe(true);
        fireEvent.click(item);
        expect(setTaskKindCalls()).toBe(0);
      },
    );

    it.each(PATHS)(
      "ticks a task into a factory with a factory appearance, from %s",
      async (path) => {
        const item = await settled(
          await openHistoryFactory(path, TASK_ID, true),
        );
        expect(item.textContent).toContain("System");
        expect(item.getAttribute("aria-checked")).toBe("false");

        fireEvent.click(item);

        await waitFor(() => {
          expect(kindWrite()).toEqual({
            epicId: TASK_ID,
            kind: "factory",
            appearance: { color: TASK_LIST_BADGE_COLORS[0], mascot: null },
          });
        });
        expect(requestA).not.toHaveBeenCalled();
      },
    );

    it.each(PATHS)(
      "shows a factory ticked and unticking makes it a task without an appearance, from %s",
      async (path) => {
        const item = await settled(
          await openHistoryFactory(path, FACTORY_ID, true),
        );
        expect(item.getAttribute("aria-checked")).toBe("true");

        fireEvent.click(item);

        await waitFor(() => {
          expect(kindWrite()).toEqual({
            epicId: FACTORY_ID,
            kind: "task",
            appearance: null,
          });
        });
      },
    );

    it("lists Factory under System labels in the Labels panel", async () => {
      const item = await settled(
        await openHistoryFactory(PATHS[0], TASK_ID, true),
      );

      expect(
        within(screen.getByRole("group", { name: "System labels" })).getByRole(
          "menuitemcheckbox",
          { name: /Factory/ },
        ),
      ).toBe(item);
    });

    it.each([
      [
        "a task kept only on this computer",
        LOCAL_ID,
        true,
        "A task kept only on this computer can't be a factory.",
      ],
      [
        "a task whose read answered nothing",
        DENIED_ID,
        true,
        "This task couldn't be read.",
      ],
      [
        "a listed task whose kind its read leaves unknown",
        UNSTATED_ID,
        true,
        "This task couldn't be read.",
      ],
      ["a phase", PHASE_ID, true, "Only a task can be a factory."],
      [
        "a task the person may not edit",
        TASK_ID,
        false,
        "You can't edit this task.",
      ],
    ] as const)(
      "is disabled with its reason for %s, and sends nothing when pressed",
      async (_title, taskId, canEdit, reason) => {
        const item = await settled(
          await openHistoryFactory(PATHS[0], taskId, canEdit),
        );

        expect(isDisabled(item)).toBe(true);
        expect(item.textContent).toContain(reason);
        fireEvent.click(item);
        expect(setTaskKindCalls()).toBe(0);
      },
    );

    it("is disabled from the right-click menu for a task the person may not edit", async () => {
      const item = await settled(
        await openHistoryFactory(PATHS[1], TASK_ID, false),
      );

      expect(isDisabled(item)).toBe(true);
      expect(item.textContent).toContain("You can't edit this task.");
      fireEvent.click(item);
      expect(setTaskKindCalls()).toBe(0);
    });

    it("is disabled when the task's computer cannot make factories yet", async () => {
      hostSupport.setTaskKind = false;
      const item = await settled(
        await openHistoryFactory(PATHS[0], TASK_ID, true),
      );

      expect(isDisabled(item)).toBe(true);
      expect(item.textContent).toContain(
        "This task's computer can't make factories yet.",
      );
      fireEvent.click(item);
      expect(setTaskKindCalls()).toBe(0);
    });

    it("is disabled, checking, while a refresh of its read is held, and disabled as unreadable when the refresh fails, sending no write", async () => {
      const item = await settled(
        await openHistoryFactory(PATHS[0], TASK_ID, true),
      );
      expect(isDisabled(item)).toBe(false);
      let failRefresh: (error: Error) => void = () => undefined;
      readGate = new Promise<void>((_resolve, reject) => {
        failRefresh = reject;
      });

      act(() => {
        void historyClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes("epic.getTaskContexts"),
        });
      });

      await waitFor(() => {
        expect(item.textContent).toContain("Checking this task…");
      });
      expect(isDisabled(item)).toBe(true);
      fireEvent.click(item);
      expect(setTaskKindCalls()).toBe(0);

      failRefresh(new Error("offline"));
      await waitFor(() => {
        expect(item.textContent).toContain("This task couldn't be read.");
      });
      expect(item.textContent).not.toContain("Checking this task…");
      expect(isDisabled(item)).toBe(true);
      fireEvent.click(item);
      expect(setTaskKindCalls()).toBe(0);
    });

    it("waits for the computer serving the task to read it, however another computer's listing names its kind, and writes only there", async () => {
      // The list's computer names the kind (a cloud task); the session is on A.
      listPage.tasks = [
        { ...listTaskLight(TASK_ID, TASK_ID), kind: "task", home: "cloud" },
      ];
      sessionHosts.set(TASK_ID, HOST_A);
      let answerRead: () => void = () => undefined;
      requestA.mockImplementation((method: string, params: unknown) =>
        method === "epic.getTaskContexts"
          ? new Promise<void>((resolve) => {
              answerRead = resolve;
            }).then(() => answer((params as { taskIds: string[] }).taskIds))
          : answerRequest(method, params),
      );
      const item = await openHistoryFactory(PATHS[0], TASK_ID, true);

      await waitFor(() => {
        expect(requestA).toHaveBeenCalledWith(
          "epic.getTaskContexts",
          { taskIds: [TASK_ID] },
          expect.anything(),
        );
      });
      expect(item.textContent).toContain("Checking this task…");
      expect(isDisabled(item)).toBe(true);
      fireEvent.click(item);
      expect(setTaskKindCalls()).toBe(0);
      expect(requestA).not.toHaveBeenCalledWith(
        "epic.setTaskKind",
        expect.anything(),
      );

      answerRead();
      await waitFor(() => {
        expect(isDisabled(item)).toBe(false);
      });
      fireEvent.click(item);
      await waitFor(() => {
        expect(requestA).toHaveBeenCalledWith("epic.setTaskKind", {
          epicId: TASK_ID,
          kind: "factory",
          appearance: { color: TASK_LIST_BADGE_COLORS[0], mascot: null },
        });
      });
      const order = (method: string): number =>
        requestA.mock.invocationCallOrder[
          requestA.mock.calls.findIndex(([called]) => called === method)
        ];
      expect(order("epic.getTaskContexts")).toBeLessThan(
        order("epic.setTaskKind"),
      );
      expect(setTaskKindCalls()).toBe(0);
    });

    it("with no session, reads, checks and writes on the computer the app follows, never the pool that lists the tasks", async () => {
      listPage.hostId = POOL_HOST_ID;
      hostSupport.without = [POOL_HOST_ID];
      const item = await settled(
        await openHistoryFactory(PATHS[0], TASK_ID, true),
      );

      expect(item.textContent).not.toContain(
        "This task's computer can't make factories yet.",
      );
      expect(isDisabled(item)).toBe(false);
      fireEvent.click(item);

      await waitFor(() => {
        expect(kindWrite()).toEqual({
          epicId: TASK_ID,
          kind: "factory",
          appearance: { color: TASK_LIST_BADGE_COLORS[0], mascot: null },
        });
      });
      expect(request).toHaveBeenCalledWith(
        "epic.getTaskContexts",
        { taskIds: [TASK_ID] },
        expect.anything(),
      );
      expect(requestPool).not.toHaveBeenCalled();
    });

    it("never writes a task another computer serves through the app's host when that computer cannot read it", async () => {
      sessionHosts.set(TASK_ID, HOST_A);
      requestA.mockImplementation(() =>
        Promise.resolve({
          tasks: { [TASK_ID]: { status: "unknown", reason: "denied" } },
          taskKindByTaskId: {},
          localHomedTaskIds: [],
        }),
      );
      // The app's host would read it, so a write through it would go through.
      const item = await settled(
        await openHistoryFactory(PATHS[0], TASK_ID, true),
      );

      expect(item.textContent).toContain("This task couldn't be read.");
      expect(isDisabled(item)).toBe(true);
      fireEvent.click(item);
      expect(setTaskKindCalls()).toBe(0);
      expect(
        requestA.mock.calls.filter(([method]) => method === "epic.setTaskKind"),
      ).toEqual([]);
      expect(requestA).toHaveBeenCalledWith(
        "epic.getTaskContexts",
        { taskIds: [TASK_ID] },
        expect.anything(),
      );
    });

    it("writes a task another computer serves to the computer that read it, and to no other", async () => {
      sessionHosts.set(TASK_ID, HOST_A);
      requestA.mockImplementation(answerRequest);
      request.mockImplementation(() =>
        Promise.reject(new Error("the app's host was asked")),
      );
      const item = await settled(
        await openHistoryFactory(PATHS[0], TASK_ID, true),
      );
      expect(isDisabled(item)).toBe(false);

      fireEvent.click(item);

      await waitFor(() => {
        expect(requestA).toHaveBeenCalledWith("epic.setTaskKind", {
          epicId: TASK_ID,
          kind: "factory",
          appearance: { color: TASK_LIST_BADGE_COLORS[0], mascot: null },
        });
      });
      expect(request).not.toHaveBeenCalled();
    });
  });
});
