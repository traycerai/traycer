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
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import type { TaskKindFacts } from "@traycer/protocol/host/epic/task-kind";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { z } from "zod";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import {
  groupInputFromTask,
  groupTaskList,
  taskListEnvironments,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { HostLocalTasksProbes } from "@/components/layout/tabs/side-strip/host-local-tasks-probe";
import {
  taskListTabRows,
  useOpenTaskFacts,
  type OpenTaskFacts,
} from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import { landFactory } from "@/components/task-bots/factory-landing";
import {
  FactoryMenuItem,
  FactoryOfferDialogMount,
} from "@/components/task-bots/factory-offer-dialog";
import { useListedTask } from "@/components/task-bots/listed-task";
import {
  makeTaskAFactoryAction,
  useFactoryOfferStore,
} from "@/components/task-bots/new-conversation-actions";
import {
  useEpicGetTaskContexts,
  useEpicGetTaskContextsForClient,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { persistKey, STORE_KEYS } from "@/lib/persist";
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
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveNamedHostClient: (_binding: unknown, hostId: string) =>
    hostId === HOST_A ? hostAClient : mockHostClient,
}));

const listPage = vi.hoisted((): { tasks: ListTaskLight[] } => ({ tasks: [] }));
/** The host each open task's session is served from. */
const sessionHosts = vi.hoisted(() => new Map<string, string>());
const openTask = vi.hoisted(() => ({ epicId: "", session: {} }));

// The task list's loaded pages: only what a case puts on them.
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: listPage.tasks,
    currentUserId: USER_ID,
    hostId: HOST_ID,
  }),
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({ epicId: openTask.epicId, hostId: HOST_ID }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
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
  const FACTS: Readonly<Record<string, TaskKindFacts>> = {
    [FACTORY_ID]: {
      kind: "factory",
      appearance: { color: "green", mascot: null },
    },
    [TASK_ID]: { kind: "task" },
    [LOCAL_ID]: { kind: "task" },
  };
  const MAKE_FACTORY = "Make this task a factory";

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
      tasks[id] = { status: "found", task: listTaskLight(id, id) };
      if (Object.hasOwn(FACTS, id)) taskKindByTaskId[id] = FACTS[id];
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
  ): Promise<GetTaskContextsResponse> {
    if (method !== "epic.getTaskContexts") {
      return Promise.reject(new Error(`unexpected method: ${method}`));
    }
    return Promise.resolve(answer((params as { taskIds: string[] }).taskIds));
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

  /** The new factories a reload would still finish, read where a reload reads them. */
  function persistedLandingIds(): readonly string[] {
    const raw = localStorage.getItem(persistKey(STORE_KEYS.factoryLandings));
    if (raw === null) return [];
    const persisted = z
      .object({
        state: z.object({ byEpicId: z.record(z.string(), z.unknown()) }),
      })
      .parse(JSON.parse(raw));
    return Object.keys(persisted.state.byEpicId);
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

  function renderPanelMenu(taskId: string): void {
    openTask.epicId = taskId;
    render(
      <DropdownMenu open>
        <DropdownMenuContent>
          <ReadKind taskId={taskId} />
          <FactoryMenuItem />
        </DropdownMenuContent>
      </DropdownMenu>,
      { wrapper },
    );
  }

  function renderOffer(taskId: string): void {
    openTask.epicId = taskId;
    useFactoryOfferStore.setState({ target: { taskId, tabId: TAB_ID } });
    render(<FactoryOfferDialogMount epicId={taskId} />, { wrapper });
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
    useFactoryOfferStore.setState({ target: null });
    request.mockImplementation(answerRequest);
  });

  afterEach(() => {
    cleanup();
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

  it("puts a factory no loaded page names under Factories, in its colour", async () => {
    const facts = renderOpenTaskFacts([FACTORY_ID]);
    await waitFor(() => {
      expect(facts()?.byId.get(FACTORY_ID)?.kind).toBe("factory");
    });
    const model = groupTaskList({
      rows: [...(facts()?.byId.values() ?? [])],
      environments: taskListEnvironments([], []),
      viewerId: USER_ID,
      tickedIds: new Set(),
      openTaskId: FACTORY_ID,
    });
    expect(
      model.categories.map((category) => [
        category.kind,
        category.sections.flatMap((section) =>
          section.rows.map((row) => row.id),
        ),
      ]),
    ).toEqual([
      ["factory", [FACTORY_ID]],
      ["task", []],
    ]);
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

  it("reads a task's kind for its panel through the host serving its session, never the app's", async () => {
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
    renderPanelMenu(TASK_ID);

    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe("factory:false");
    });
    expect(screen.queryByRole("menuitem", { name: MAKE_FACTORY })).toBeNull();
    expect(
      request.mock.calls
        .filter(([method]) => method === "epic.getTaskContexts")
        .flatMap((call) => (call[1] as { taskIds: string[] }).taskIds),
    ).not.toContain(TASK_ID);
  });

  it("offers no conversion on a tab no read has answered yet", () => {
    const tab = {
      kind: "epic",
      id: "tab-unread",
      epicId: "epic-unread",
      hostId: null,
      route: "/epics/epic-unread",
      name: "Unread",
      icon: null,
      canClose: true,
      canDuplicate: true,
      canOpenInNewWindow: true,
    } as const;
    const rows = taskListTabRows({
      stripRows: [
        {
          itemId: "item-unread",
          stripIndex: 0,
          memberOffset: 0,
          groupStart: null,
          group: null,
          hidden: false,
        },
      ],
      items: [{ kind: "tab", id: "item-unread", tab }],
      facts: new Map(),
      localHostById: new Map(),
      introDrafts: [],
      environments: taskListEnvironments([], []),
      tickedIds: new Set(),
      viewerId: USER_ID,
      activeItemId: null,
    });
    expect(rows.map((row) => [row.id, makeTaskAFactoryAction(row)])).toEqual([
      ["epic-unread", null],
    ]);
  });

  it("offers no conversion on a factory a loaded page lists without its kind", async () => {
    listPage.tasks = [listTaskLight(FACTORY_ID, FACTORY_ID)];
    renderPanelMenu(FACTORY_ID);
    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe("factory:false");
    });
    expect(screen.queryByRole("menuitem", { name: MAKE_FACTORY })).toBeNull();
  });

  it("offers no conversion while a task's kind is only an absence", async () => {
    renderPanelMenu(UNSTATED_ID);
    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe(
        "unstated:false",
      );
    });
    expect(screen.queryByRole("menuitem", { name: MAKE_FACTORY })).toBeNull();
  });

  it("offers no conversion on a task kept only on this computer", async () => {
    renderPanelMenu(LOCAL_ID);
    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe("task:true");
    });
    expect(screen.queryByRole("menuitem", { name: MAKE_FACTORY })).toBeNull();
  });

  it("offers no conversion on a listed task its read finds kept only on this computer", async () => {
    listPage.tasks = [listTaskLight(LOCAL_ID, LOCAL_ID)];
    renderPanelMenu(LOCAL_ID);
    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe("task:true");
    });
    expect(screen.queryByRole("menuitem", { name: MAKE_FACTORY })).toBeNull();
  });

  it("offers conversion on a task whose read names it a task", async () => {
    renderPanelMenu(TASK_ID);
    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe("task:false");
    });
    expect(screen.getByRole("menuitem", { name: MAKE_FACTORY })).toBeTruthy();
  });

  it("keeps an open offer from converting a task that reads as a factory", async () => {
    let answerRead: (response: GetTaskContextsResponse) => void = () =>
      undefined;
    request.mockImplementation((method: string) =>
      method === "epic.getTaskContexts"
        ? new Promise<GetTaskContextsResponse>((resolve) => {
            answerRead = resolve;
          })
        : Promise.reject(new Error(`unexpected method: ${method}`)),
    );
    renderOffer(FACTORY_ID);
    const confirm = await screen.findByRole("button", {
      name: "Make it a factory",
    });
    expect(confirm.hasAttribute("disabled")).toBe(true);

    act(() => {
      answerRead(answer([FACTORY_ID]));
    });
    await screen.findByText("This task is already a factory.");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    expect(setTaskKindCalls()).toBe(0);
  });

  it("says a task whose read answered nothing could not be read, and still closes", async () => {
    renderOffer(DENIED_ID);
    await screen.findByText("This task couldn't be read.");
    expect(
      screen
        .getByRole("button", { name: "Make it a factory" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(useFactoryOfferStore.getState().target).toBeNull();
  });

  it("says a listed task whose kind its read leaves unknown could not be read", async () => {
    listPage.tasks = [listTaskLight(UNSTATED_ID, UNSTATED_ID)];
    renderOffer(UNSTATED_ID);
    await screen.findByText("This task couldn't be read.");
    expect(
      screen
        .getByRole("button", { name: "Make it a factory" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("closes the offer with a plain message when the conversion is refused", async () => {
    const toastError = vi.spyOn(toast, "error");
    request.mockImplementation((method: string, params: unknown) =>
      method === "epic.setTaskKind"
        ? Promise.reject(refused("FORBIDDEN"))
        : answerRequest(method, params),
    );
    renderOffer(TASK_ID);
    const confirm = await screen.findByRole("button", {
      name: "Make it a factory",
    });
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(useFactoryOfferStore.getState().target).toBeNull();
    });
    expect(toastError.mock.calls).toEqual([
      ["Couldn't make this task a factory."],
    ]);
    expect(setTaskKindCalls()).toBe(1);
  });

  it("never sends a refused new factory's kind again, and offers no Try again", async () => {
    vi.useFakeTimers();
    const toastError = vi.spyOn(toast, "error");
    request.mockImplementation(() => Promise.reject(refused("FORBIDDEN")));
    landFactory({
      hostId: HOST_ID,
      epicId: "epic-landing-refused",
      badgeColor: "green",
    });
    await vi.advanceTimersByTimeAsync(200_000);

    expect(setTaskKindCalls()).toBe(1);
    expect(toastError.mock.calls).toHaveLength(1);
    expect(toastError.mock.calls[0]?.[1]).not.toHaveProperty("action");
    expect(persistedLandingIds()).not.toContain("epic-landing-refused");
  });

  it("keeps a new factory's landing, with Try again, when the host's answer is not a refusal", async () => {
    vi.useFakeTimers();
    const toastError = vi.spyOn(toast, "error");
    request.mockImplementation(() => Promise.reject(refused("RPC_ERROR")));
    landFactory({
      hostId: HOST_ID,
      epicId: "epic-landing-unreached",
      badgeColor: "green",
    });
    await vi.advanceTimersByTimeAsync(200_000);

    expect(setTaskKindCalls()).toBe(1);
    expect(toastError.mock.calls[0]?.[1]).toHaveProperty("action");
    expect(persistedLandingIds()).toContain("epic-landing-unreached");
  });

  it("sends a new factory's kind again when the cloud did not save it", async () => {
    vi.useFakeTimers();
    const toastError = vi.spyOn(toast, "error");
    request
      .mockImplementationOnce(() =>
        Promise.reject(refused("E_WRITE_NOT_APPLIED")),
      )
      .mockImplementationOnce(() => Promise.resolve({}));
    landFactory({
      hostId: HOST_ID,
      epicId: "epic-landing-unsaved",
      badgeColor: "green",
    });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(setTaskKindCalls()).toBe(2);
    expect(toastError).not.toHaveBeenCalled();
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
