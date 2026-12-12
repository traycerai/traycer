import { queryOptions, QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GetTaskContextsResponse,
  ListTaskLight,
  ListTasksResponse,
  TaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { isFoundTaskContext } from "@traycer/protocol/host/epic/unary-schemas";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksFirstPageQueryOptions,
  cloudEpicTasksLastKnownQueryKey,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import { epicPinReadingListQueryOptions } from "@/lib/cloud-epic-tasks-query/reconciler-local-home-query";
import {
  readEpicTitlesFromCloudTaskCaches,
  reconcileAuthoritativeEpicTitleInCloudTaskCaches,
  recheckTaskContextAnswers,
  removeDeletedEpicsFromCloudTaskCaches,
  findCachedTaskContext,
  setEpicLocalHomeInCloudTaskCaches,
  setEpicPinnedInCloudTaskCaches,
  setEpicPinnedInTaskContextsCaches,
  updateEpicTitleInCloudTaskCaches,
  updateEpicTitleInTaskContextsCaches,
  subscribeToTaskContextsCaches,
  writeCloudEpicTasksLastKnown,
} from "@/lib/cloud-epic-tasks-query/cache";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  heldRead,
  recordPublications,
} from "@/lib/test-support/held-query-reads";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import { useTaskLossRegister } from "@/stores/epics/task-loss-register-store";
import {
  cloudEpicTasksPageGeneration,
  cloudEpicTasksPageIdentity,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";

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
    // host-synthesized and prepended, never counted there. RED before the fix:
    // removing it decremented the facet of a cloud epic that shares its repo,
    // so that cloud epic's count under-read by one.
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

    // host-a lost its only task and drops out; host-b keeps the survivor.
    expect(
      queryClient.getQueryData<ListTasksResponse>(key)?.facets?.chatHosts,
    ).toEqual([{ hostId: "host-b", count: 1 }]);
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

    // This is the already-cached first page at the moment a local deletion is
    // processed. The ordinary row is removed immediately.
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

/**
 * A person loses a task (a delete, or an access-loss signal) while the first
 * read of it is still out. That read holds nothing yet, so there is no cached
 * row to patch; what it brings back was asked before the loss, and a `found`
 * in it must not be published as the task's answer. Driven through the public
 * cache entry points with real observers, whose requests each case holds and
 * answers itself. Every case also holds reads the signal must not touch, and
 * resolves them LAST: their publication says the earlier answers have been
 * handled, one way or the other.
 */
describe("a presentation read still waiting for its first answer when a task is lost", () => {
  const USER = "user-lost";
  const TASK = "task-lost";
  const HOST_A = "host-a";
  const HOST_B = "host-b";

  beforeEach(() => {
    useTaskLossRegister.setState({ byUserId: {} });
    useCloudEpicTasksPagesStore.setState({
      pagesByIdentity: {},
      generationByIdentity: {},
      deletedEpicIdsByScope: {},
    });
  });

  /** The titles published for `key` so far, in order. */
  function titles(
    recorder: {
      readonly dataFor: <T>(key: readonly unknown[]) => T[];
    },
    key: readonly unknown[],
  ): Array<string | undefined> {
    return recorder.dataFor<GetTaskContextsResponse>(key).map(titleOf);
  }

  /** A `found` answer for the task, told apart from another by its title. */
  function foundTitled(taskId: string, title: string): GetTaskContextsResponse {
    return {
      tasks: { [taskId]: foundTask(listTaskLight(taskId, title, USER)) },
    };
  }

  function denied(taskId: string): GetTaskContextsResponse {
    return { tasks: { [taskId]: { status: "unknown", reason: "denied" } } };
  }

  function titleOf(response: GetTaskContextsResponse): string | undefined {
    const resolution = response.tasks[TASK];
    return isFoundTaskContext(resolution)
      ? resolution.task.epic?.light?.title
      : undefined;
  }

  it.each([
    ["tagged", null, [HOST_A, HOST_B], []],
    ["tagged", HOST_A, [HOST_A], [HOST_B]],
    ["untagged", null, [HOST_A, HOST_B], []],
    ["untagged", HOST_A, [HOST_A], [HOST_B]],
  ] as const)(
    "supersedes %s reads in scope %s without publishing the replaced answer",
    async (keyStyle, scopeHostId, superseded, untouched) => {
      const queryClient = new QueryClient();
      const recorder = recordPublications(queryClient);
      const keyOf = (host: string, userId: string, taskId: string) =>
        keyStyle === "tagged"
          ? openTaskContextReadKey(host, userId, taskId)
          : hostQueryKeys.epicTaskContexts(host, userId, [taskId]);
      const reads = new Map(
        [HOST_A, HOST_B].map((host) => [
          host,
          heldRead<GetTaskContextsResponse>(
            queryClient,
            keyOf(host, USER, TASK),
          ),
        ]),
      );
      const readFor = (host: typeof HOST_A | typeof HOST_B) => {
        const read = reads.get(host);
        if (read === undefined)
          throw new Error("No request for this test host.");
        return read;
      };
      const otherTask = heldRead<GetTaskContextsResponse>(
        queryClient,
        keyOf(HOST_A, USER, "task-other"),
      );
      const otherAccount = heldRead<GetTaskContextsResponse>(
        queryClient,
        keyOf(HOST_A, "user-other", TASK),
      );
      await Promise.all([
        ...[...reads.values()].map((read) => read.sent(1)),
        otherTask.sent(1),
        otherAccount.sent(1),
      ]);

      recheckTaskContextAnswers(
        queryClient,
        { hostId: scopeHostId, userId: USER },
        [TASK],
      );
      for (const host of superseded) {
        // Recheck dispatches the replacement synchronously. Check that before
        // waiting on any signals so a missing request fails immediately.
        expect(readFor(host).asked).toHaveLength(2);
      }
      for (const host of untouched) {
        expect(readFor(host).asked).toHaveLength(1);
      }
      expect(otherTask.asked).toHaveLength(1);
      expect(otherAccount.asked).toHaveLength(1);

      // The old owner reply arrives only after access was rechecked; the new
      // lower-role answer must be the one published for the task.
      for (const host of superseded) {
        readFor(host).asked[0]?.(foundTitled(TASK, "owner-before-recheck"));
        readFor(host).asked[1]?.(denied(TASK));
      }
      for (const host of untouched) {
        readFor(host).asked[0]?.(foundTitled(TASK, "untouched"));
      }
      otherTask.asked[0]?.(foundTitled("task-other", "other"));
      otherAccount.asked[0]?.(foundTitled(TASK, "theirs"));
      await recorder.published(keyOf(HOST_A, USER, "task-other"), 1);
      await recorder.published(keyOf(HOST_A, "user-other", TASK), 1);
      for (const host of superseded) {
        await recorder.published(keyOf(host, USER, TASK), 1);
      }
      for (const host of untouched) {
        await recorder.published(keyOf(host, USER, TASK), 1);
      }
      recorder.unsubscribe();

      for (const host of superseded) {
        expect(
          recorder.dataFor<GetTaskContextsResponse>(keyOf(host, USER, TASK)),
        ).toEqual([denied(TASK)]);
      }
      for (const host of untouched) {
        expect(titles(recorder, keyOf(host, USER, TASK))).toEqual([
          "untouched",
        ]);
      }
      expect(titles(recorder, keyOf(HOST_A, "user-other", TASK))).toEqual([
        "theirs",
      ]);
      for (const read of [...reads.values(), otherTask, otherAccount]) {
        read.stop();
      }
    },
  );
});

/**
 * A presentation read nobody observes, already marked stale by an invalidation
 * (a home or kind change, a reconnect), holds old data that a rename or a pin
 * then patches in place. The patch writes the right data but is not a fresh
 * answer: the read stays invalidated, with the old answer's timestamp, so its
 * next observer still asks the host. Reads the patch does not concern keep
 * their data, timestamp and invalidation exactly.
 */
describe("a patch over an inactive presentation read that was already invalidated", () => {
  const USER = "user-patched";
  const TASK = "task-patched";
  const OLD_UPDATED_AT = 1_000;
  const scope = { hostId: null, userId: USER };

  /** One settled read with a chosen answer time, and its answer's own row. */
  function settledAt(
    queryClient: QueryClient,
    key: readonly unknown[],
    taskId: string,
    title: string,
  ): GetTaskContextsResponse {
    const answer: GetTaskContextsResponse = {
      tasks: { [taskId]: foundTask(listTaskLight(taskId, title, USER)) },
    };
    queryClient.setQueryData(key, answer, { updatedAt: OLD_UPDATED_AT });
    return answer;
  }

  function rowOf(
    queryClient: QueryClient,
    key: readonly unknown[],
    taskId: string,
  ): { title: string | undefined; pinned: boolean | undefined } {
    return {
      title: taskTitleAt(queryClient, key, taskId),
      pinned: taskPinnedAt(queryClient, key, taskId),
    };
  }

  it.each([
    ["a rename", "rename"],
    ["a pin", "pin"],
    ["a rename and then a pin", "both"],
  ] as const)(
    "keeps the read invalidated, with its old timestamp, after %s",
    async (_label, patch) => {
      const queryClient = new QueryClient();
      const key = openTaskContextReadKey("host-a", USER, TASK);
      const otherTask = openTaskContextReadKey("host-a", USER, "task-other");
      const otherAccount = openTaskContextReadKey("host-a", "user-other", TASK);
      settledAt(queryClient, key, TASK, "Old title");
      const otherTaskAnswer = settledAt(
        queryClient,
        otherTask,
        "task-other",
        "Other title",
      );
      const otherAccountAnswer = settledAt(
        queryClient,
        otherAccount,
        TASK,
        "Their title",
      );
      // Nobody observes any of them: the invalidation marks the read stale and
      // asks nobody. The promise settles once that has been done.
      await queryClient.invalidateQueries({ queryKey: key });
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      const stateBefore = (queryKey: readonly unknown[]) => {
        const state = queryClient.getQueryState(queryKey);
        return {
          isInvalidated: state?.isInvalidated,
          dataUpdatedAt: state?.dataUpdatedAt,
        };
      };
      const otherTaskBefore = stateBefore(otherTask);
      const otherAccountBefore = stateBefore(otherAccount);

      if (patch === "rename" || patch === "both") {
        updateEpicTitleInTaskContextsCaches(
          queryClient,
          scope,
          TASK,
          "New title",
        );
      }
      if (patch === "pin" || patch === "both") {
        setEpicPinnedInTaskContextsCaches(queryClient, scope, TASK, true);
      }

      // The right data was written...
      expect(rowOf(queryClient, key, TASK)).toEqual({
        title: patch === "pin" ? "Old title" : "New title",
        pinned: patch === "rename" ? false : true,
      });
      // ...and it is still the stale read it was.
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(key)?.dataUpdatedAt).toBe(
        OLD_UPDATED_AT,
      );
      // Reads the patch does not concern are exactly as they were.
      expect(queryClient.getQueryData(otherTask)).toBe(otherTaskAnswer);
      expect(queryClient.getQueryData(otherAccount)).toBe(otherAccountAnswer);
      expect(stateBefore(otherTask)).toEqual(otherTaskBefore);
      expect(stateBefore(otherAccount)).toEqual(otherAccountBefore);
    },
  );

  it("leaves a read that was not invalidated fresh, and still patched", () => {
    const queryClient = new QueryClient();
    const key = openTaskContextReadKey("host-a", USER, TASK);
    settledAt(queryClient, key, TASK, "Old title");

    updateEpicTitleInTaskContextsCaches(queryClient, scope, TASK, "New title");

    expect(taskTitleAt(queryClient, key, TASK)).toBe("New title");
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
  });
});

describe("findCachedTaskContext", () => {
  const USER = "user-cached-context";
  const TASK = "task-cached-context";

  it.each([
    [
      "without an embedded id",
      { ...listTaskLight(TASK, "Missing", USER), epic: null },
    ],
    [
      "with a different embedded id",
      listTaskLight("task-other", "Other", USER),
    ],
  ] as const)(
    "does not lend a found row %s to the requested task",
    (_case, task) => {
      const queryClient = new QueryClient();
      const key = hostQueryKeys.epicTaskContexts("host-a", USER, [TASK]);
      queryClient.setQueryData<GetTaskContextsResponse>(key, {
        tasks: { [TASK]: foundTask(task) },
      });

      expect(
        findCachedTaskContext(
          queryClient,
          { hostId: null, userId: USER },
          TASK,
        ),
      ).toBeNull();
    },
  );
});

describe("subscribeToTaskContextsCaches", () => {
  const USER = "user-task-context-reader";
  const OTHER_USER = "user-task-context-other";
  const HOST = "host-task-context-reader";
  const OTHER_HOST = "host-task-context-other";
  const TASK = "task-context-reader";

  afterEach(() => {
    vi.useRealTimers();
  });

  it("notifies only for the named task in tagged and batch caches", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    const queryClient = new QueryClient();
    const scope = { hostId: HOST, userId: USER };
    const taskIds = Array.from({ length: 50 }, (_, index) =>
      index === 0 ? TASK : `task-unrelated-${index}`,
    );
    const taggedKeys = new Map<string, readonly unknown[]>();

    for (const taskId of taskIds) {
      const key = openTaskContextReadKey(HOST, USER, taskId);
      taggedKeys.set(taskId, key);
      queryClient.setQueryData<GetTaskContextsResponse>(
        key,
        {
          tasks: {
            [taskId]: foundTask(
              listTaskLight(taskId, `Initial ${taskId}`, USER),
            ),
          },
        },
        { updatedAt: Date.now() },
      );
    }

    const batchTaskId = "task-batch-neighbor";
    const batchKey = hostQueryKeys.epicTaskContexts(
      HOST,
      USER,
      [TASK, batchTaskId].toSorted(),
    );
    queryClient.setQueryData<GetTaskContextsResponse>(
      batchKey,
      {
        tasks: {
          [TASK]: foundTask(listTaskLight(TASK, "Batch initial", USER)),
          [batchTaskId]: foundTask(
            listTaskLight(batchTaskId, "Batch neighbor", USER),
          ),
        },
      },
      { updatedAt: Date.now() },
    );

    const otherViewerKey = openTaskContextReadKey(HOST, OTHER_USER, TASK);
    const otherHostKey = openTaskContextReadKey(OTHER_HOST, USER, TASK);
    queryClient.setQueryData<GetTaskContextsResponse>(otherViewerKey, {
      tasks: {
        [TASK]: foundTask(listTaskLight(TASK, "Other viewer", OTHER_USER)),
      },
    });
    queryClient.setQueryData<GetTaskContextsResponse>(otherHostKey, {
      tasks: { [TASK]: foundTask(listTaskLight(TASK, "Other host", USER)) },
    });

    const snapshotTitles: Array<string | null> = [];
    const unsubscribe = subscribeToTaskContextsCaches(
      queryClient,
      scope,
      TASK,
      () => {
        const snapshot = findCachedTaskContext(queryClient, scope, TASK);
        snapshotTitles.push(snapshot?.task.epic?.light?.title ?? null);
      },
    );

    const publish = (
      key: readonly unknown[],
      taskId: string,
      title: string,
    ): void => {
      vi.setSystemTime(new Date(Date.now() + 1));
      queryClient.setQueryData<GetTaskContextsResponse>(
        key,
        {
          tasks: {
            [taskId]: foundTask(listTaskLight(taskId, title, USER)),
          },
        },
        { updatedAt: Date.now() },
      );
    };

    for (const taskId of taskIds.slice(1)) {
      const key = taggedKeys.get(taskId);
      if (key === undefined) throw new Error(`No tagged cache for ${taskId}`);
      publish(key, taskId, `Updated ${taskId}`);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshotTitles).toEqual([]);

    const taskKey = taggedKeys.get(TASK);
    if (taskKey === undefined) {
      throw new Error("No tagged cache for the target task");
    }
    publish(taskKey, TASK, "Target updated");
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshotTitles).toEqual(["Target updated"]);

    vi.setSystemTime(new Date(Date.now() + 1));
    queryClient.setQueryData<GetTaskContextsResponse>(
      batchKey,
      {
        tasks: {
          [TASK]: foundTask(listTaskLight(TASK, "Batch updated", USER)),
          [batchTaskId]: foundTask(
            listTaskLight(batchTaskId, "Batch neighbor updated", USER),
          ),
        },
      },
      { updatedAt: Date.now() },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshotTitles).toEqual(["Target updated", "Target updated"]);

    publish(otherViewerKey, TASK, "Other viewer updated");
    publish(otherHostKey, TASK, "Other host updated");
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshotTitles).toEqual(["Target updated", "Target updated"]);

    unsubscribe();
    publish(taskKey, TASK, "After unsubscribe");
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshotTitles).toEqual(["Target updated", "Target updated"]);
  });
});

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
