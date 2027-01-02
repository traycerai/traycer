import { createElement, use } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { LiveTaskEnvironments } from "@/components/environments/live-task-environments";
import {
  TaskEnvironmentContext,
  useTaskHome,
} from "@/components/environments/task-environment-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  queryOptions,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { beforeEach, describe, expect, it } from "vitest";
import type {
  GetTaskContextsResponse,
  ListPinnedTasksResponse,
  ListTaskLight,
  ListTasksResponse,
  TaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { LIST_PINNED_TASKS_REQUEST } from "@/lib/view-replica/pinned-replica";
import { isFoundTaskContext } from "@traycer/protocol/host/epic/unary-schemas";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksFirstPageQueryOptions,
  cloudEpicTasksLastKnownQueryKey,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import { epicPinReadingListQueryOptions } from "@/lib/cloud-epic-tasks-query/reconciler-local-home-query";
import {
  findCachedTaskContext,
  readEpicTitlesFromCloudTaskCaches,
  reconcileAuthoritativeEpicTitleInCloudTaskCaches,
  removeDeletedEpicsFromCloudTaskCaches,
  setEpicLocalHomeInCloudTaskCaches,
  setEpicPinnedInCloudTaskCaches,
  updateEpicTitleInCloudTaskCaches,
  updateEpicTitleInTaskContextsCaches,
  writeCloudEpicTasksLastKnown,
} from "@/lib/cloud-epic-tasks-query/cache";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  cloudEpicTasksPageGeneration,
  cloudEpicTasksPageIdentity,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";

it("updates the open task from this viewer’s newest unambiguous placement", async () => {
  const client = new QueryClient();
  const first = directory.authorized[0];
  const sibling = {
    ...first,
    environmentId: "env_00000000000000000000000009",
    name: "Production",
    isDefault: false,
    orderKey: "b",
  };
  const before = useAuthStore.getState();
  const task = listTaskLight("epic-a", "A", "user-1");
  const home = {
    taskId: "epic-a",
    homeRevision: "7",
    homeEnvironmentId: first.environmentId,
  };
  function resolve(user: string, revision: string, environmentId: string) {
    client.setQueryData<GetTaskContextsResponse>(
      hostQueryKeys.epicTaskContexts("host-a", user, ["epic-a"]),
      {
        tasks: { "epic-a": foundTask(task) },
        homeByTaskId: {
          "epic-a": {
            ...home,
            homeRevision: revision,
            homeEnvironmentId: environmentId,
          },
        },
      },
    );
  }
  client.setQueryData<ListTasksResponse>(
    cloudEpicTasksQueryKey("host-a", "user-1", LIST_CLOUD_TASKS_REQUEST),
    { tasks: [{ ...task, taskHome: home }], hasMore: false },
  );
  resolve("user-2", "12", sibling.environmentId);
  try {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: {
        userId: "user-1",
        username: "Meera",
        directory: directoryPageSchema.parse({
          ...directory,
          authorized: [first, sibling],
        }),
      },
      shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
    });
    const { result, unmount } = renderHook(
      () => ({
        home: useTaskHome("epic-a"),
        unavailable: use(TaskEnvironmentContext)?.unavailableTaskIds?.has(
          "epic-a",
        ),
      }),
      {
        wrapper: ({ children }) =>
          createElement(
            QueryClientProvider,
            { client },
            createElement(LiveTaskEnvironments, { children }),
          ),
      },
    );
    expect(result.current.home?.id).toBe(first.environmentId);
    resolve("user-1", "7", sibling.environmentId);
    await waitFor(() => expect(result.current.home).toBeNull());
    resolve("user-1", "8", sibling.environmentId);
    await waitFor(() => expect(result.current.home?.name).toBe("Production"));
    resolve("user-1", "9", "env_00000000000000000000000008");
    await waitFor(() => expect(result.current.home).toBeNull());
    expect(result.current.unavailable).toBe(true);
    unmount();
  } finally {
    useAuthStore.setState(before, true);
    client.clear();
  }
});

describe("removeDeletedEpicsFromCloudTaskCaches", () => {
  beforeEach(() => {
    useCloudEpicTasksPagesStore.setState({
      pagesByIdentity: {},
      generationByIdentity: {},
      deletedEpicIdsByScope: {},
    });
  });

  it("removes a local-home row without decrementing the cloud facets", () => {
    // The facets are the CLOUD's aggregate: a `home: "local"` row is
    // host-synthesized and prepended, never counted there.
    const queryClient = new QueryClient();
    const key = cloudEpicTasksQueryKey(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const facets: ListTasksResponse["facets"] = {
      repos: [
        { repoIdentifier: { owner: "traycer", repo: "gui-app" }, count: 1 },
      ],
      workspaces: [],
      ownershipScopes: [{ value: "mine", count: 1 }],
    };
    queryClient.setQueryData<ListTasksResponse>(key, {
      tasks: [
        {
          ...taskLight("epic-local", "Local", "traycer/gui-app", "user-1"),
          home: "local",
        },
        taskLight("epic-cloud", "Cloud", "traycer/gui-app", "user-1"),
      ],
      hasMore: false,
      facets,
    });

    removeDeletedEpicsFromCloudTaskCaches(
      queryClient,
      { hostId: null, userId: "user-1" },
      ["epic-local"],
    );

    const after = queryClient.getQueryData<ListTasksResponse>(key);
    expect(after?.tasks.map((task) => task.epic?.light?.id)).toEqual([
      "epic-cloud",
    ]);
    expect(after?.facets).toEqual(facets);
  });

  it("removes deleted epic rows and decrements facets for matching user caches", () => {
    const queryClient = new QueryClient();
    const matchingKey = cloudEpicTasksQueryKey(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const otherUserKey = cloudEpicTasksQueryKey(
      "host-a",
      "user-2",
      LIST_CLOUD_TASKS_REQUEST,
    );
    queryClient.setQueryData<ListTasksResponse>(matchingKey, {
      tasks: [
        taskLight("epic-a", "Alpha", "traycer/gui-app", "user-1"),
        taskLight("epic-b", "Beta", "traycer/server", "user-1"),
      ],
      hasMore: false,
      facets: {
        repos: [
          {
            repoIdentifier: { owner: "traycer", repo: "gui-app" },
            count: 1,
          },
          { repoIdentifier: { owner: "traycer", repo: "server" }, count: 1 },
        ],
        workspaces: [
          {
            workspaceIdentifier: {
              hostId: "host-a",
              workspacePath: "/repo/gui-app",
            },
            count: 1,
          },
          {
            workspaceIdentifier: {
              hostId: "host-a",
              workspacePath: "/repo/server",
            },
            count: 1,
          },
        ],
        ownershipScopes: [{ value: "mine", count: 2 }],
      },
    });
    queryClient.setQueryData<ListTasksResponse>(otherUserKey, {
      tasks: [taskLight("epic-a", "Alpha", "traycer/gui-app", "user-1")],
      hasMore: false,
    });

    removeDeletedEpicsFromCloudTaskCaches(
      queryClient,
      { hostId: null, userId: "user-1" },
      ["epic-a"],
    );

    const matching = queryClient.getQueryData<ListTasksResponse>(matchingKey);
    expect(matching?.tasks.map((task) => task.epic?.light?.id)).toEqual([
      "epic-b",
    ]);
    expect(matching?.facets).toEqual({
      repos: [
        { repoIdentifier: { owner: "traycer", repo: "server" }, count: 1 },
      ],
      workspaces: [
        {
          workspaceIdentifier: {
            hostId: "host-a",
            workspacePath: "/repo/server",
          },
          count: 1,
        },
      ],
      ownershipScopes: [{ value: "mine", count: 1 }],
    });
    expect(
      queryClient.getQueryData<ListTasksResponse>(otherUserKey)?.tasks,
    ).toHaveLength(1);
  });

  it("keeps the chat-host facet group when deleting, decrementing its counts", () => {
    // The group's PRESENCE is a sentinel: `useHistoryQuery` reads a missing
    // `chatHosts` as proof the server never applied the host filter and
    // withholds every row. Rebuilding facets without it would strand a
    // host-filtered list in "can't filter by host here" - permanently, since
    // these entries never refetch on their own.
    const queryClient = new QueryClient();
    const key = cloudEpicTasksQueryKey(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    queryClient.setQueryData<ListTasksResponse>(key, {
      tasks: [
        {
          ...taskLight("epic-a", "Alpha", "traycer/gui-app", "user-1"),
          chatHostIds: ["host-a", "host-b"],
        },
        {
          ...taskLight("epic-b", "Beta", "traycer/server", "user-1"),
          chatHostIds: ["host-b"],
        },
      ],
      hasMore: false,
      facets: {
        repos: [],
        workspaces: [],
        ownershipScopes: [{ value: "mine", count: 2 }],
        chatHosts: [
          { hostId: "host-a", count: 1 },
          { hostId: "host-b", count: 2 },
        ],
      },
    });

    removeDeletedEpicsFromCloudTaskCaches(
      queryClient,
      { hostId: null, userId: "user-1" },
      ["epic-a"],
    );

    expect(
      queryClient.getQueryData<ListTasksResponse>(key)?.facets?.chatHosts,
    ).toEqual([{ hostId: "host-b", count: 1 }]);
  });

  it("drops an account-wide deletion from ordered pool pins only for that viewer", () => {
    const client = new QueryClient();
    const key = [
      ...hostQueryKeys.method(
        POOL_HOST_ID,
        "epic.listPinned",
        LIST_PINNED_TASKS_REQUEST,
      ),
    ];
    const pins = {
      version: "5",
      tasks: ["c", "b", "a"].map((id) => listTaskLight(id, id, "user-1")),
    };
    const own = [...key, "user-1"];
    const other = [...key, "user-2"];
    client.setQueryData<ListPinnedTasksResponse>(own, pins);
    client.setQueryData<ListPinnedTasksResponse>(other, pins);

    removeDeletedEpicsFromCloudTaskCaches(
      client,
      { hostId: null, userId: "user-1" },
      ["b"],
    );

    expect(client.getQueryData(own)).toEqual({
      ...pins,
      tasks: [pins.tasks[0], pins.tasks[2]],
    });
    expect(client.getQueryState(own)?.isInvalidated).toBe(true);
    expect(client.getQueryData(other)).toEqual(pins);
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  });

  it("clears an already-retained deleted tail and rejects its late response", () => {
    const hostId = "host-a";
    const userId = "user-1";
    const identity = cloudEpicTasksPageIdentity(
      hostId,
      userId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const staleGeneration = cloudEpicTasksPageGeneration(identity);
    const deletedTail: ListTasksResponse = {
      tasks: [taskLight("epic-deleted", "Deleted", "traycer/gui-app", userId)],
      hasMore: false,
    };
    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(identity, staleGeneration, deletedTail);

    removeDeletedEpicsFromCloudTaskCaches(
      new QueryClient(),
      { hostId, userId },
      ["epic-deleted"],
    );

    expect(
      useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity],
    ).toBeUndefined();
    // This is the eventual cursor response from the request that captured
    // `staleGeneration` before deletion. The store must refuse resurrection.
    useCloudEpicTasksPagesStore
      .getState()
      .appendPage(identity, staleGeneration, deletedTail);
    expect(
      useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity],
    ).toBeUndefined();
  });

  it("removes a deleted epic from the host/user last-known fallback", () => {
    const queryClient = new QueryClient();
    const scope = { hostId: "host-a", userId: "user-1" };
    const lastKnownKey = cloudEpicTasksLastKnownQueryKey(
      scope.hostId,
      scope.userId,
    );
    queryClient.setQueryData<ListTasksResponse>(lastKnownKey, {
      tasks: [
        taskLight("epic-deleted", "Deleted", "traycer/gui-app", "user-1"),
      ],
      hasMore: false,
    });

    removeDeletedEpicsFromCloudTaskCaches(queryClient, scope, ["epic-deleted"]);

    expect(
      queryClient
        .getQueryData<ListTasksResponse>(lastKnownKey)
        ?.tasks.map((task) => task.epic?.light?.id),
    ).toEqual([]);
  });

  it("admits a late last-known fallback through the delete ledger", () => {
    const queryClient = new QueryClient();
    const scope = { hostId: "host-a", userId: "user-1" };
    const lastKnownKey = cloudEpicTasksLastKnownQueryKey(
      scope.hostId,
      scope.userId,
    );

    // The delete finishes before a different settled first page attempts to
    // refresh the shared fallback. The writer itself must remove the stale row
    // rather than relying on the cache having existed when delete ran.
    removeDeletedEpicsFromCloudTaskCaches(queryClient, scope, ["epic-deleted"]);
    writeCloudEpicTasksLastKnown(queryClient, scope, {
      tasks: [
        taskLight("epic-deleted", "Deleted", "traycer/gui-app", "user-1"),
      ],
      hasMore: false,
    });

    expect(
      queryClient
        .getQueryData<ListTasksResponse>(lastKnownKey)
        ?.tasks.map((task) => task.epic?.light?.id),
    ).toEqual([]);
  });

  it("admits a preserved first page and cursor tail after a tombstone", () => {
    const queryClient = new QueryClient();
    const scope = { hostId: "host-a", userId: "user-1" };
    const options = cloudEpicTasksFirstPageQueryOptions(
      scope.hostId,
      scope.userId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const normalPage: ListTasksResponse = {
      tasks: [
        taskLight("epic-orphan", "Orphan", "traycer/gui-app", scope.userId),
      ],
      hasMore: false,
    };

    queryClient.getQueryCache().build(queryClient, {
      queryKey: options.queryKey,
      queryFn: options.queryFn,
      structuralSharing: options.structuralSharing,
    });
    queryClient.setQueryData(options.queryKey, normalPage);
    removeDeletedEpicsFromCloudTaskCaches(queryClient, scope, ["epic-orphan"]);
    expect(
      queryClient.getQueryData<ListTasksResponse>(options.queryKey)?.tasks,
    ).toEqual([]);

    const preservedPage: ListTasksResponse = {
      tasks: [
        {
          ...listTaskLight("epic-orphan", "Orphan", scope.userId),
          preservation: "orphaned-local-edits",
        },
      ],
      hasMore: false,
    };

    // A late first-page delivery must be allowed back through the same
    // tombstone boundary when it carries the durable preservation marker.
    queryClient.setQueryData(options.queryKey, preservedPage);
    expect(
      queryClient
        .getQueryData<ListTasksResponse>(options.queryKey)
        ?.tasks.map((task) => task.epic?.light?.id),
    ).toEqual(["epic-orphan"]);

    // Cursor pages use the retained-page store rather than TanStack's first
    // page. The tombstone already exists, so this late tail must be admitted
    // for the preserved row and remain rejected for an ordinary row.
    const identity = cloudEpicTasksPageIdentity(
      scope.hostId,
      scope.userId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const generation = cloudEpicTasksPageGeneration(identity);
    useCloudEpicTasksPagesStore.getState().appendPage(identity, generation, {
      tasks: preservedPage.tasks,
      hasMore: false,
    });
    const retained =
      useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity];
    // Assert the tail landed before reading through it, so a page that never
    // arrived fails here rather than as an `undefined` in the row comparison.
    expect(retained).toHaveLength(1);
    expect(retained[0].tasks.map((task) => task.epic?.light?.id)).toEqual([
      "epic-orphan",
    ]);

    // The other half of that sentence, at the CURRENT generation: an ordinary
    // row for the tombstoned id is still refused. The earlier rejection in
    // this file uses a stale generation and so exercises the generation
    // guard; without this assertion a tombstone filter that admitted every
    // late row at the current generation would pass the suite.
    useCloudEpicTasksPagesStore.getState().appendPage(identity, generation, {
      tasks: [listTaskLight("epic-orphan", "Orphan", scope.userId)],
      hasMore: false,
    });
    const retainedAfterOrdinary =
      useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity];
    const ordinaryRows = retainedAfterOrdinary.flatMap((page) =>
      page.tasks.filter((task) => task.preservation !== "orphaned-local-edits"),
    );
    expect(ordinaryRows).toEqual([]);
  });
});

describe("setEpicLocalHomeInCloudTaskCaches", () => {
  it("patches the matching row in the cloud.listTasks.lastKnown cache", () => {
    const queryClient = new QueryClient();
    const scope = { hostId: "host-a", userId: "user-1" };
    const lastKnownKey = cloudEpicTasksLastKnownQueryKey(
      scope.hostId,
      scope.userId,
    );
    queryClient.setQueryData<ListTasksResponse>(lastKnownKey, {
      tasks: [listTaskLight("epic-local", "Local epic", scope.userId)],
      hasMore: false,
    });

    setEpicLocalHomeInCloudTaskCaches(queryClient, scope, "epic-local", true);

    expect(
      queryClient.getQueryData<ListTasksResponse>(lastKnownKey)?.tasks[0]?.home,
    ).toBe("local");
  });
});

describe("readEpicTitlesFromCloudTaskCaches", () => {
  it("reads titles for matching user caches before deleted rows are pruned", () => {
    const queryClient = new QueryClient();
    const matchingKey = cloudEpicTasksQueryKey(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const otherUserKey = cloudEpicTasksQueryKey(
      "host-a",
      "user-2",
      LIST_CLOUD_TASKS_REQUEST,
    );
    queryClient.setQueryData<ListTasksResponse>(matchingKey, {
      tasks: [
        taskLight("epic-a", " Alpha ", "traycer/gui-app", "user-1"),
        taskLight("epic-b", "Beta", "traycer/server", "user-1"),
      ],
      hasMore: false,
    });
    queryClient.setQueryData<ListTasksResponse>(otherUserKey, {
      tasks: [taskLight("epic-c", "Wrong user", "traycer/gui-app", "user-2")],
      hasMore: false,
    });

    expect(
      readEpicTitlesFromCloudTaskCaches(
        queryClient,
        { hostId: null, userId: "user-1" },
        ["epic-a", "epic-c", "missing"],
      ),
    ).toEqual({ "epic-a": "Alpha" });
  });
});

describe("updateEpicTitleInCloudTaskCaches", () => {
  it("updates cached history titles for matching user caches only", () => {
    const queryClient = new QueryClient();
    const matchingKey = cloudEpicTasksQueryKey(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const otherUserKey = cloudEpicTasksQueryKey(
      "host-a",
      "user-2",
      LIST_CLOUD_TASKS_REQUEST,
    );
    queryClient.setQueryData<ListTasksResponse>(matchingKey, {
      tasks: [
        taskLight("epic-a", "Alpha", "traycer/gui-app", "user-1"),
        taskLight("epic-b", "Beta", "traycer/server", "user-1"),
      ],
      hasMore: false,
    });
    queryClient.setQueryData<ListTasksResponse>(otherUserKey, {
      tasks: [taskLight("epic-a", "Alpha", "traycer/gui-app", "user-2")],
      hasMore: false,
    });

    updateEpicTitleInCloudTaskCaches(
      queryClient,
      { hostId: "host-a", userId: "user-1" },
      "epic-a",
      "Renamed Alpha",
    );

    expect(
      queryClient
        .getQueryData<ListTasksResponse>(matchingKey)
        ?.tasks.map((task) => task.epic?.light?.title),
    ).toEqual(["Renamed Alpha", "Beta"]);
    expect(
      queryClient
        .getQueryData<ListTasksResponse>(otherUserKey)
        ?.tasks.map((task) => task.epic?.light?.title),
    ).toEqual(["Alpha"]);
  });

  it("also patches matching epic.getTaskContexts batch-title caches", () => {
    const queryClient = new QueryClient();
    const listKey = cloudEpicTasksQueryKey(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const batchKey = hostQueryKeys.epicTaskContexts("host-a", "user-1", [
      "epic-a",
      "epic-b",
    ]);
    const otherUserBatchKey = hostQueryKeys.epicTaskContexts(
      "host-a",
      "user-2",
      ["epic-a"],
    );
    queryClient.setQueryData<ListTasksResponse>(listKey, {
      tasks: [taskLight("epic-a", "Alpha", "traycer/gui-app", "user-1")],
      hasMore: false,
    });
    queryClient.setQueryData<GetTaskContextsResponse>(batchKey, {
      tasks: {
        "epic-a": foundTask(listTaskLight("epic-a", "Alpha", "user-1")),
        "epic-b": foundTask(listTaskLight("epic-b", "Beta", "user-1")),
      },
    });
    queryClient.setQueryData<GetTaskContextsResponse>(otherUserBatchKey, {
      tasks: {
        "epic-a": foundTask(listTaskLight("epic-a", "Alpha", "user-2")),
      },
    });

    updateEpicTitleInCloudTaskCaches(
      queryClient,
      { hostId: "host-a", userId: "user-1" },
      "epic-a",
      "Renamed Alpha",
    );

    expect(
      queryClient
        .getQueryData<ListTasksResponse>(listKey)
        ?.tasks.map((task) => task.epic?.light?.title),
    ).toEqual(["Renamed Alpha"]);
    expect(taskTitleAt(queryClient, batchKey, "epic-a")).toBe("Renamed Alpha");
    expect(taskTitleAt(queryClient, batchKey, "epic-b")).toBe("Beta");
    expect(taskTitleAt(queryClient, otherUserBatchKey, "epic-a")).toBe("Alpha");
  });

  it("patches epic.listPinned entries for the same viewer across any serving tier while leaving other users untouched", () => {
    const queryClient = new QueryClient();
    const poolPinnedKey = [
      ...hostQueryKeys.method(
        POOL_HOST_ID,
        "epic.listPinned",
        LIST_PINNED_TASKS_REQUEST,
      ),
      "user-1",
    ];
    const otherUserPinnedKey = [
      ...hostQueryKeys.method(
        POOL_HOST_ID,
        "epic.listPinned",
        LIST_PINNED_TASKS_REQUEST,
      ),
      "user-2",
    ];
    queryClient.setQueryData<ListPinnedTasksResponse>(poolPinnedKey, {
      version: "5",
      tasks: [
        taskLight("epic-a", "Old Alpha", "traycer/gui-app", "user-1"),
        taskLight("epic-b", "Beta", "traycer/gui-app", "user-1"),
      ],
    });
    queryClient.setQueryData<ListPinnedTasksResponse>(otherUserPinnedKey, {
      version: "2",
      tasks: [taskLight("epic-a", "Old Alpha", "traycer/gui-app", "user-2")],
    });

    updateEpicTitleInCloudTaskCaches(
      queryClient,
      { hostId: "host-session", userId: "user-1" },
      "epic-a",
      "Renamed Alpha",
    );

    expect(
      queryClient
        .getQueryData<ListPinnedTasksResponse>(poolPinnedKey)
        ?.tasks.map((task) => task.epic?.light?.title),
    ).toEqual(["Renamed Alpha", "Beta"]);
    expect(
      queryClient
        .getQueryData<ListPinnedTasksResponse>(otherUserPinnedKey)
        ?.tasks.map((task) => task.epic?.light?.title),
    ).toEqual(["Old Alpha"]);
  });
});

describe("updateEpicTitleInTaskContextsCaches", () => {
  it("leaves unknown batch entries untouched", () => {
    const queryClient = new QueryClient();
    const batchKey = hostQueryKeys.epicTaskContexts("host-a", "user-1", [
      "epic-missing",
    ]);
    queryClient.setQueryData<GetTaskContextsResponse>(batchKey, {
      tasks: {
        "epic-missing": { status: "unknown", reason: "transport" },
      },
    });

    updateEpicTitleInTaskContextsCaches(
      queryClient,
      { hostId: "host-a", userId: "user-1" },
      "epic-missing",
      "Whatever",
    );

    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(batchKey)?.tasks,
    ).toEqual({
      "epic-missing": { status: "unknown", reason: "transport" },
    });
  });
});

describe("findCachedTaskContext", () => {
  it("answers from the newest batch that found the task", () => {
    const queryClient = new QueryClient();
    const hold = (
      taskIds: readonly string[],
      updatedAt: number,
      answer: GetTaskContextsResponse,
    ) =>
      queryClient.setQueryData<GetTaskContextsResponse>(
        hostQueryKeys.epicTaskContexts("host-a", "user-1", taskIds),
        answer,
        { updatedAt },
      );
    const inEnvironment = (environmentId: string): GetTaskContextsResponse => ({
      tasks: {
        "epic-a": foundTask(listTaskLight("epic-a", "Alpha", "user-1")),
      },
      ownerEnvironmentIdByTaskId: { "epic-a": environmentId },
    });
    hold(["epic-a"], 1, inEnvironment("env-team"));
    hold(["epic-a", "epic-b"], 3, inEnvironment("env-personal"));
    hold(["epic-a", "epic-c"], 2, inEnvironment("env-team"));
    hold(["epic-a", "epic-d"], 4, {
      tasks: { "epic-a": { status: "unknown", reason: "transport" } },
    });

    expect(
      findCachedTaskContext(
        queryClient,
        { hostId: null, userId: "user-1" },
        "epic-a",
      )?.ownerEnvironmentId,
    ).toBe("env-personal");
  });
});

describe("patching a cached task lookup", () => {
  const scope = { hostId: "host-a", userId: "user-1" };
  const batchKey = hostQueryKeys.epicTaskContexts("host-a", "user-1", [
    "epic-a",
  ]);
  const patches = [
    {
      name: "rename",
      patch: (queryClient: QueryClient) =>
        updateEpicTitleInTaskContextsCaches(
          queryClient,
          scope,
          "epic-a",
          "Renamed",
        ),
    },
    {
      name: "pin",
      patch: (queryClient: QueryClient) =>
        setEpicPinnedInCloudTaskCaches(queryClient, scope, "epic-a", true),
    },
  ];

  /** Whether the next read of the lookup, however patient, asks again. */
  async function readsAgain(queryClient: QueryClient): Promise<boolean> {
    let asked = false;
    await queryClient.fetchQuery({
      queryKey: batchKey,
      queryFn: () => {
        asked = true;
        return { tasks: {} };
      },
      staleTime: Infinity,
    });
    return asked;
  }

  function cachedLookup(): QueryClient {
    const queryClient = new QueryClient();
    queryClient.setQueryData<GetTaskContextsResponse>(batchKey, {
      tasks: {
        "epic-a": foundTask(listTaskLight("epic-a", "Alpha", "user-1")),
      },
    });
    return queryClient;
  }

  it.each(patches)(
    "leaves a lookup waiting for a new read still waiting after a $name",
    async ({ patch }) => {
      const queryClient = cachedLookup();
      await queryClient.invalidateQueries({
        queryKey: batchKey,
        refetchType: "none",
      });
      const before = queryClient.getQueryData(batchKey);

      patch(queryClient);

      expect(queryClient.getQueryData(batchKey)).not.toEqual(before);
      expect(await readsAgain(queryClient)).toBe(true);
    },
  );

  it.each(patches)(
    "does not make a current lookup be read again after a $name",
    async ({ patch }) => {
      const queryClient = cachedLookup();

      patch(queryClient);

      expect(await readsAgain(queryClient)).toBe(false);
    },
  );
});

describe("setEpicPinnedInCloudTaskCaches", () => {
  it("patches matching list and exact task-context caches", () => {
    const queryClient = new QueryClient();
    const listKey = cloudEpicTasksQueryKey(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const batchKey = hostQueryKeys.epicTaskContexts("host-a", "user-1", [
      "epic-a",
      "epic-b",
    ]);
    const otherUserBatchKey = hostQueryKeys.epicTaskContexts(
      "host-a",
      "user-2",
      ["epic-a"],
    );
    queryClient.setQueryData<ListTasksResponse>(listKey, {
      tasks: [taskLight("epic-a", "Alpha", "traycer/gui-app", "user-1")],
      hasMore: false,
    });
    queryClient.setQueryData<GetTaskContextsResponse>(batchKey, {
      tasks: {
        "epic-a": foundTask(listTaskLight("epic-a", "Alpha", "user-1")),
        "epic-b": foundTask(listTaskLight("epic-b", "Beta", "user-1")),
      },
    });
    queryClient.setQueryData<GetTaskContextsResponse>(otherUserBatchKey, {
      tasks: {
        "epic-a": foundTask(listTaskLight("epic-a", "Alpha", "user-2")),
      },
    });

    setEpicPinnedInCloudTaskCaches(
      queryClient,
      { hostId: "host-a", userId: "user-1" },
      "epic-a",
      true,
    );

    expect(
      queryClient.getQueryData<ListTasksResponse>(listKey)?.tasks[0]?.pinned,
    ).toBe(true);
    expect(taskPinnedAt(queryClient, batchKey, "epic-a")).toBe(true);
    expect(taskPinnedAt(queryClient, batchKey, "epic-b")).toBe(false);
    expect(taskPinnedAt(queryClient, otherUserBatchKey, "epic-a")).toBe(false);
  });
});

/**
 * The per-host pin READING cache also supplies Current tasks rows (title, home,
 * pin), so it takes the same title and delete writes as History's first page.
 */
describe("the pin-reading cache follows title and delete writes", () => {
  const PIN_SCOPE = { hostId: "host-pin", userId: "user-pin" };
  const PIN_PARAMS = {
    limit: 1,
    filters: { taskType: "epic" as const },
    extensionPhaseVersion: "1",
    extensionEpicVersion: "1",
  };

  function pinReadingOptions(userId: string) {
    return epicPinReadingListQueryOptions({
      hostId: PIN_SCOPE.hostId,
      userId,
      params: PIN_PARAMS,
      population: ["epic-pin-a"],
    });
  }

  function localRowFor(id: string, title: string, userId: string) {
    return { ...listTaskLight(id, title, userId), home: "local" as const };
  }

  function titlesAt(queryClient: QueryClient, key: readonly unknown[]) {
    return queryClient
      .getQueryData<ListTasksResponse>(key)
      ?.tasks.map((task) => task.epic?.light?.title);
  }

  beforeEach(() => {
    useCloudEpicTasksPagesStore.setState({
      pagesByIdentity: {},
      generationByIdentity: {},
      deletedEpicIdsByScope: {},
    });
  });

  it("renames a task on a retained page without resetting the cursor or another viewer", () => {
    const { hostId, userId } = PIN_SCOPE;
    const own = cloudEpicTasksPageIdentity(
      hostId,
      userId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const other = cloudEpicTasksPageIdentity(
      hostId,
      "other",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const generation = cloudEpicTasksPageGeneration(own);
    const page = {
      tasks: [listTaskLight("epic-a", "Old", userId)],
      hasMore: true,
      nextCursor: "c2",
    };
    const store = useCloudEpicTasksPagesStore.getState();
    store.appendPage(own, generation, page);
    store.appendPage(other, cloudEpicTasksPageGeneration(other), page);
    updateEpicTitleInCloudTaskCaches(
      new QueryClient(),
      PIN_SCOPE,
      "epic-a",
      " Renamed ",
    );

    const pages = useCloudEpicTasksPagesStore.getState().pagesByIdentity;
    expect(pages[own]).toEqual([
      { ...page, tasks: [listTaskLight("epic-a", "Renamed", userId)] },
    ]);
    expect(pages[other]).toEqual([page]);
    expect(cloudEpicTasksPageGeneration(own)).toBe(generation);
  });

  it("patches a title into the cached reading for its host and user only, and reads it back", () => {
    const queryClient = new QueryClient();
    const own = pinReadingOptions(PIN_SCOPE.userId).queryKey;
    const otherUser = pinReadingOptions("user-other").queryKey;
    queryClient.setQueryData<ListTasksResponse>(own, {
      tasks: [localRowFor("epic-pin-a", "Old", PIN_SCOPE.userId)],
      hasMore: false,
    });
    queryClient.setQueryData<ListTasksResponse>(otherUser, {
      tasks: [localRowFor("epic-pin-a", "Old", "user-other")],
      hasMore: false,
    });

    updateEpicTitleInCloudTaskCaches(
      queryClient,
      PIN_SCOPE,
      "epic-pin-a",
      "Renamed",
    );

    expect(titlesAt(queryClient, own)).toEqual(["Renamed"]);
    expect(titlesAt(queryClient, otherUser)).toEqual(["Old"]);
    expect(
      readEpicTitlesFromCloudTaskCaches(queryClient, PIN_SCOPE, ["epic-pin-a"]),
    ).toEqual({ "epic-pin-a": "Renamed" });
  });

  it("an authoritative rename cancels an in-flight reading, so its stale first delivery cannot land", async () => {
    const queryClient = new QueryClient();
    const options = pinReadingOptions(PIN_SCOPE.userId);
    let deliverStale: (page: ListTasksResponse) => void = () => undefined;
    const inFlight = queryClient.fetchQuery(
      queryOptions({
        ...options,
        queryFn: () =>
          new Promise<ListTasksResponse>((resolve) => {
            deliverStale = resolve;
          }),
      }),
    );
    const settled = inFlight.then(
      () => "resolved",
      () => "cancelled",
    );

    reconcileAuthoritativeEpicTitleInCloudTaskCaches(
      queryClient,
      PIN_SCOPE,
      "epic-pin-a",
      "Renamed",
    );
    deliverStale({
      tasks: [localRowFor("epic-pin-a", "Old", PIN_SCOPE.userId)],
      hasMore: false,
    });

    expect(await settled).toBe("cancelled");
    expect(queryClient.getQueryData(options.queryKey)).toBeUndefined();
  });

  it("removes a deleted epic from the cached reading and refuses its late delivery, admitting only a preserved row", () => {
    const queryClient = new QueryClient();
    const options = pinReadingOptions(PIN_SCOPE.userId);
    queryClient.getQueryCache().build(queryClient, {
      queryKey: options.queryKey,
      queryFn: options.queryFn,
      structuralSharing: options.structuralSharing,
    });
    queryClient.setQueryData<ListTasksResponse>(options.queryKey, {
      tasks: [localRowFor("epic-pin-gone", "Gone", PIN_SCOPE.userId)],
      hasMore: false,
    });
    // The SAME epic id, same user, on a sibling host: a delete scoped to host A
    // must leave it alone, in the cache and at the structural-sharing ledger.
    const sibling = epicPinReadingListQueryOptions({
      hostId: "host-pin-sibling",
      userId: PIN_SCOPE.userId,
      params: PIN_PARAMS,
      population: ["epic-pin-a"],
    });
    queryClient.getQueryCache().build(queryClient, {
      queryKey: sibling.queryKey,
      queryFn: sibling.queryFn,
      structuralSharing: sibling.structuralSharing,
    });
    queryClient.setQueryData<ListTasksResponse>(sibling.queryKey, {
      tasks: [localRowFor("epic-pin-gone", "Gone", PIN_SCOPE.userId)],
      hasMore: false,
    });

    removeDeletedEpicsFromCloudTaskCaches(queryClient, PIN_SCOPE, [
      "epic-pin-gone",
    ]);
    expect(titlesAt(queryClient, options.queryKey)).toEqual([]);
    expect(titlesAt(queryClient, sibling.queryKey)).toEqual(["Gone"]);
    // No tombstone on the sibling either: a fresh delivery of the same id lands.
    queryClient.setQueryData<ListTasksResponse>(sibling.queryKey, {
      tasks: [localRowFor("epic-pin-gone", "Gone again", PIN_SCOPE.userId)],
      hasMore: false,
    });
    expect(titlesAt(queryClient, sibling.queryKey)).toEqual(["Gone again"]);

    // A late delivery of the same ordinary row goes back through the ledger.
    queryClient.setQueryData<ListTasksResponse>(options.queryKey, {
      tasks: [localRowFor("epic-pin-gone", "Gone", PIN_SCOPE.userId)],
      hasMore: false,
    });
    expect(titlesAt(queryClient, options.queryKey)).toEqual([]);

    queryClient.setQueryData<ListTasksResponse>(options.queryKey, {
      tasks: [
        {
          ...localRowFor("epic-pin-gone", "Gone", PIN_SCOPE.userId),
          preservation: "orphaned-local-edits",
        },
      ],
      hasMore: false,
    });
    expect(titlesAt(queryClient, options.queryKey)).toEqual(["Gone"]);
  });
});

describe("cloudEpicTasksFirstPageQueryOptions cache writes", () => {
  beforeEach(() => {
    useCloudEpicTasksPagesStore.setState({
      pagesByIdentity: {},
      generationByIdentity: {},
      deletedEpicIdsByScope: {},
    });
  });

  it("keeps the previous empty page through an equal fetch", async () => {
    const fetchQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const options = cloudEpicTasksFirstPageQueryOptions(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const firstEmptyPage: ListTasksResponse = { tasks: [], hasMore: false };
    const equalEmptyPage: ListTasksResponse = { tasks: [], hasMore: false };

    await fetchQueryClient.fetchQuery(
      queryOptions({
        ...options,
        staleTime: 0,
        queryFn: () => Promise.resolve(firstEmptyPage),
      }),
    );
    await fetchQueryClient.fetchQuery(
      queryOptions({
        ...options,
        staleTime: 0,
        queryFn: () => Promise.resolve(equalEmptyPage),
      }),
    );

    expect(fetchQueryClient.getQueryData(options.queryKey)).toBe(
      firstEmptyPage,
    );
  });

  it("keeps the previous populated page through equal primary setQueryData", () => {
    const options = cloudEpicTasksFirstPageQueryOptions(
      "host-a",
      "user-1",
      LIST_CLOUD_TASKS_REQUEST,
    );
    const firstPopulatedPage: ListTasksResponse = {
      tasks: [listTaskLight("epic-a", "Alpha", "user-1")],
      hasMore: false,
    };
    const equalPopulatedPage: ListTasksResponse = {
      tasks: [listTaskLight("epic-a", "Alpha", "user-1")],
      hasMore: false,
    };
    // `setQueryData` uses the existing Query's options. Build that primary
    // Query with the production options first, matching the revalidation path
    // where a pending first page has already installed them.
    const setQueryClient = new QueryClient();
    setQueryClient.getQueryCache().build(setQueryClient, {
      queryKey: options.queryKey,
      queryFn: () => Promise.resolve(firstPopulatedPage),
      structuralSharing: options.structuralSharing,
    });
    setQueryClient.setQueryData(options.queryKey, firstPopulatedPage);
    setQueryClient.setQueryData(options.queryKey, equalPopulatedPage);

    expect(setQueryClient.getQueryData(options.queryKey)).toBe(
      firstPopulatedPage,
    );
  });
});

function taskLight(
  id: string,
  title: string,
  repo: string,
  createdBy: string,
): TaskLight {
  const [owner, repoName] = repo.split("/");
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
        createdAt: Date.parse("2026-04-22T10:00:00.000Z"),
        updatedAt: Date.parse("2026-04-22T11:00:00.000Z"),
        createdBy,
        version: "1.0.0",
      },
      permission: null,
      repos: [
        {
          task: { taskId: id, taskType: "epic" },
          repoIdentifier: {
            owner,
            repo: repoName,
          },
          createdAt: Date.parse("2026-04-22T10:00:00.000Z"),
          createdBy,
        },
      ],
      workspaces: [
        {
          task: { taskId: id, taskType: "epic" },
          hostId: "host-a",
          workspacePath: `/repo/${repoName}`,
          createdAt: Date.parse("2026-04-22T10:00:00.000Z"),
        },
      ],
      roomInfo: null,
    },
  };
}

function listTaskLight(
  id: string,
  title: string,
  createdBy: string,
): ListTaskLight {
  return {
    ...taskLight(id, title, "traycer/gui-app", createdBy),
    pinned: false,
  };
}

function foundTask(
  task: ListTaskLight,
): GetTaskContextsResponse["tasks"][string] {
  return { status: "found", task };
}

function taskTitleAt(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  taskId: string,
): string | undefined {
  const resolution =
    queryClient.getQueryData<GetTaskContextsResponse>(queryKey)?.tasks[taskId];
  return isFoundTaskContext(resolution)
    ? resolution.task.epic?.light?.title
    : undefined;
}

function taskPinnedAt(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  taskId: string,
): boolean | undefined {
  const resolution =
    queryClient.getQueryData<GetTaskContextsResponse>(queryKey)?.tasks[taskId];
  return isFoundTaskContext(resolution) ? resolution.task.pinned : undefined;
}
