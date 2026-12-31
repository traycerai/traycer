/**
 * `useCurrentTasks` through the real query cache. The Start Page's Pinned group is the
 * ordered `epic.listPinned` read; History's first page supplies every other
 * group and is the Pinned source only when the host cannot answer that read.
 *
 * Only the edges are faked: the first-page hook and the pinned-list hook are
 * real `useQuery`s (so a patch on the first-page key reaches it, and
 * `isPlaceholderData` is TanStack's own).
 */
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  queryOptions,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  GetTaskContextsResponse,
  ListPinnedTasksResponse,
  ListTaskLight,
  ListTasksCompleteness,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useCurrentTasks,
  type CurrentTasks,
} from "@/hooks/home/use-current-tasks";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import {
  setEpicPinnedInCloudTaskCaches,
  updateEpicTitleInCloudTaskCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudEpicTasksPagesStore } from "@/stores/epics/cloud-epic-tasks-pages-store";
import {
  __setAgentActivityStateForTests,
  markAgentActivityReconnecting,
  noteAgentActivityConnectionStatus,
  TEST_LOCAL_ACTIVITY_HOST_ID,
} from "@/stores/agent-activity-store";
import {
  publishAgentActivity,
  resetAgentActivity,
} from "@/__tests__/agent-activity-harness";

const HOST_ID = "host-1";
const USER_ID = "user-1";
const SCOPE = { hostId: HOST_ID, userId: USER_ID };

interface LocalRowsReading {
  readonly tasks: ReadonlyArray<{
    readonly task: ListTaskLight;
    readonly hostId: string;
  }>;
  readonly pinnedStates: ReadonlyMap<string, boolean>;
  readonly hostIds: ReadonlyMap<string, string>;
  readonly isFetching: boolean;
  /** Some owner host's local read failed (no data is NOT the same as a miss). */
  readonly hasError: boolean;
  /** Re-reads the owner reads that failed. */
  readonly refetchFailed: () => void;
}

const NO_LOCAL_ROWS: LocalRowsReading = {
  tasks: [],
  pinnedStates: new Map(),
  hostIds: new Map(),
  isFetching: false,
  hasError: false,
  refetchFailed: () => undefined,
};

const PINNED_LIST_KEY = ["host", HOST_ID, "epic.listPinned", {}, USER_ID];

const testState = vi.hoisted(() => {
  const state: {
    firstPage: ListTasksResponse | undefined;
    placeholder: ListTasksResponse | undefined;
    pageRead: (() => Promise<ListTasksResponse>) | null;
    firstPageNeverSettles: boolean;
    /** What `epic.listPinned` answers; ignored when `pinnedError` is set. */
    pinnedResponse: ListPinnedTasksResponse | undefined;
    pinnedError: Error | undefined;
    pinnedNeverSettles: boolean;
    pinnedRead: (() => Promise<ListPinnedTasksResponse>) | null;
    /** The saved replica painted until the live `epic.listPinned` answers. */
    pinnedPlaceholder: ListPinnedTasksResponse | undefined;
    /** The peer that answers `epic.listPinned`. */
    pinnedPeerId: string;
    /** Session ids of the open tabs `useOpenTabEpicIds` reports. */
    openEpicIds: string[];
    /** What the owner-host local read answers for those tabs. */
    localRows: LocalRowsReading;
    /** Optional `epic.getTaskContexts` wire response for hydration cases. */
    taskContextsResponse: GetTaskContextsResponse | null;
  } = {
    firstPage: undefined,
    placeholder: undefined,
    pageRead: null,
    firstPageNeverSettles: false,
    pinnedResponse: undefined,
    pinnedError: undefined,
    pinnedNeverSettles: false,
    pinnedRead: null,
    pinnedPlaceholder: undefined,
    pinnedPeerId: "host-1",
    openEpicIds: [],
    localRows: {
      tasks: [],
      pinnedStates: new Map(),
      hostIds: new Map(),
      isFetching: false,
      hasError: false,
      refetchFailed: () => undefined,
    },
    taskContextsResponse: null,
  };
  return state;
});

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => {
    const query = useQuery(
      queryOptions<ListTasksResponse>({
        queryKey: cloudEpicTasksQueryKey(
          HOST_ID,
          USER_ID,
          LIST_CLOUD_TASKS_REQUEST,
        ),
        queryFn: () => {
          if (testState.pageRead) return testState.pageRead();
          if (testState.firstPageNeverSettles || !testState.firstPage) {
            return new Promise<ListTasksResponse>(() => undefined);
          }
          return Promise.resolve(testState.firstPage);
        },
        staleTime: Infinity,
        placeholderData: testState.placeholder,
      }),
    );
    return {
      query,
      hostId: HOST_ID,
      currentUserId: USER_ID,
      isCloudPagePending: false,
      initialLegRefused: false,
      pageIdentity: "current-tasks-page",
      refetch: query.refetch,
      refetchOnScreen: () =>
        query.isFetching ? Promise.resolve(undefined) : query.refetch(),
    };
  },
}));

vi.mock("@/hooks/epic/use-epic-list-pinned-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-list-pinned-query")
    >();
  return {
    ...actual,
    useEpicListPinned: () =>
      useQuery(
        queryOptions<ListPinnedTasksResponse>({
          queryKey: [
            "host",
            testState.pinnedPeerId,
            "epic.listPinned",
            {},
            USER_ID,
          ],
          queryFn: () => {
            if (testState.pinnedRead) return testState.pinnedRead();
            if (testState.pinnedError !== undefined) {
              return Promise.reject(testState.pinnedError);
            }
            if (
              testState.pinnedNeverSettles ||
              testState.pinnedResponse === undefined
            ) {
              return new Promise<ListPinnedTasksResponse>(() => undefined);
            }
            return Promise.resolve(testState.pinnedResponse);
          },
          // The real hook stays disabled until a viewer is known.
          enabled: useCloudChatViewerId().length > 0,
          staleTime: Infinity,
          placeholderData: testState.pinnedPlaceholder,
        }),
      ),
    useEpicListPinnedPeerId: () => testState.pinnedPeerId,
  };
});

const NO_TASK_CONTEXTS = vi.hoisted(() => ({
  tasksById: new Map<string, never>(),
  localHomedTaskIds: new Set<string>(),
  refetch: () => Promise.resolve(),
  refetchBatches: [],
  isFetching: false,
}));

const taskContextRequests = vi.hoisted(() => [] as string[][]);

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", async () => {
  const { foundTaskContextRows } = await import("@/lib/epics/host-task-reads");
  const { withHistoryRowPeer } =
    await import("@/lib/history-composition/history-row-peer");
  return {
    useEpicGetTaskContexts: (ids: readonly string[]) => {
      taskContextRequests.push([...ids]);
      const response = testState.taskContextsResponse;
      if (response === null) return NO_TASK_CONTEXTS;
      const requested = new Set(ids);
      const tasksById = new Map(
        [...foundTaskContextRows(response).entries()]
          .filter(([taskId]) => requested.has(taskId))
          .map(
            ([taskId, row]) =>
              [taskId, withHistoryRowPeer(row, HOST_ID)] as const,
          ),
      );
      return {
        ...NO_TASK_CONTEXTS,
        tasksById,
        localHomedTaskIds: new Set(response.localHomedTaskIds ?? []),
      };
    },
  };
});

vi.mock("@/hooks/home/use-open-tab-epic-ids", () => ({
  useOpenTabEpicIds: () => testState.openEpicIds,
}));

// Only the owner-host read is faked (its transport path is covered against the
// real fetch path in the pinned-states probe); `useCurrentTasks` is real.
vi.mock(
  "@/hooks/epic/use-epic-task-pinned-states-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epic/use-epic-task-pinned-states-query")
      >();
    return { ...actual, useLocalHomedOpenTaskRows: () => testState.localRows };
  },
);

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const client = {
    getActiveHostId: () => HOST_ID,
    getRequestContextUserId: () => USER_ID,
  };
  return {
    ...actual,
    useHostClient: () => client,
    useHostBinding: () => ({ hostId: HOST_ID, hostClient: client }),
  };
});

function task(
  epicId: string,
  pinned: boolean,
  title: string,
  home: "local" | "cloud" | undefined,
): ListTaskLight {
  return {
    epic: {
      light: {
        id: epicId,
        title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "in_progress",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    phase: null,
    pinned,
    ...(home === undefined ? {} : { home }),
  };
}

function pinnedTask(epicId: string): ListTaskLight {
  return task(epicId, true, epicId, undefined);
}

function page(
  tasks: readonly ListTaskLight[],
  nextCursor: string | null,
  completeness: ListTasksCompleteness | null,
): ListTasksResponse {
  return {
    tasks: [...tasks],
    hasMore: nextCursor !== null,
    ...(nextCursor === null ? {} : { nextCursor }),
    ...(completeness === null ? {} : { completeness }),
  };
}

function pinnedList(tasks: readonly ListTaskLight[]): ListPinnedTasksResponse {
  return { version: "1", tasks: [...tasks] };
}

const SETTLED: ListTasksCompleteness = {
  cloudPage: "settled",
  facets: "server",
  localRows: "none",
  sort: "server",
};

function unsupportedPinnedRead(): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: "epic.listPinned is not supported",
    requestId: "req-list-pinned",
    method: "epic.listPinned",
    fatalDetails: {
      code: "E_HOST_UNSUPPORTED",
      reason: "Method not advertised by this host",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
}

function wrapperFor(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function pinnedIds(result: { readonly current: CurrentTasks }): string[] {
  return result.current.groups.pinned.map((item) => item.epicId);
}

function pinnedTitle(
  result: { readonly current: CurrentTasks },
  epicId: string,
): string | undefined {
  return result.current.groups.pinned.find((item) => item.epicId === epicId)
    ?.title;
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
  testState.firstPage = undefined;
  testState.placeholder = undefined;
  testState.pageRead = null;
  testState.firstPageNeverSettles = false;
  testState.pinnedResponse = pinnedList([]);
  testState.pinnedError = undefined;
  testState.pinnedNeverSettles = false;
  testState.pinnedRead = null;
  testState.pinnedPlaceholder = undefined;
  testState.pinnedPeerId = HOST_ID;
  testState.openEpicIds = [];
  testState.localRows = NO_LOCAL_ROWS;
  testState.taskContextsResponse = null;
  taskContextRequests.length = 0;
  useCloudEpicTasksPagesStore.setState({
    pagesByIdentity: {},
    generationByIdentity: {},
    deletedEpicIdsByScope: {},
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
});

describe("useCurrentTasks Pinned group from epic.listPinned", () => {
  const POOL_PEER = "pool-peer";

  it("discards the empty read in flight before placement and asks the same peer again", async () => {
    const old = Promise.withResolvers<ListTasksResponse>();
    const next = Promise.withResolvers<ListTasksResponse>();
    const read = vi
      .fn<() => Promise<ListTasksResponse>>()
      .mockReturnValueOnce(old.promise)
      .mockReturnValue(next.promise);
    testState.pageRead = read;
    const client = newQueryClient();
    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(client),
    });
    expect(read).toHaveBeenCalledTimes(1);
    const refresh = result.current.refreshList();
    await act(async () => {
      old.resolve(page([], null, SETTLED));
      await old.promise;
    });
    expect(read).toHaveBeenCalledTimes(2);
    const key = cloudEpicTasksQueryKey(
      HOST_ID,
      USER_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    expect(client.getQueryData(key)).toBeUndefined();
    const answer = page([pinnedTask("later")], null, SETTLED);
    await act(async () => {
      next.resolve(answer);
      expect(await refresh).toBe(true);
    });
    expect(client.getQueryData(key)).toEqual(answer);
  });

  it.each(["late", "silent"])(
    "replaces %s pinned reads without disturbing a different peer",
    async (order) => {
      const old = Promise.withResolvers<ListPinnedTasksResponse>();
      const fresh = Promise.withResolvers<ListPinnedTasksResponse>();
      const read = vi
        .fn<() => Promise<ListPinnedTasksResponse>>()
        .mockReturnValueOnce(old.promise);
      if (order === "silent")
        read.mockReturnValueOnce(new Promise(() => undefined));
      testState.pinnedRead = read.mockReturnValue(fresh.promise);
      testState.firstPage = page([], null, SETTLED);
      const client = newQueryClient();
      const otherKey = ["host", POOL_PEER, "epic.listPinned", {}, USER_ID];
      const unrelated = Promise.withResolvers<ListPinnedTasksResponse>();
      const other = client.fetchQuery({
        queryKey: otherKey,
        queryFn: () => unrelated.promise,
      });
      const { result } = renderHook(() => useCurrentTasks(), {
        wrapper: wrapperFor(client),
      });
      const placed = result.current.refreshPins();
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      let current = placed;
      if (order === "silent") {
        current = result.current.refreshPins();
        await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
      } else {
        await act(async () => {
          old.resolve(pinnedList([]));
          await old.promise;
        });
      }
      expect(client.getQueryData(PINNED_LIST_KEY)).toBeUndefined();
      expect(result.current.pinsComplete).toBe(false);
      await act(async () => {
        fresh.resolve(pinnedList([pinnedTask("new-pin")]));
        expect(await current).toBe(true);
      });
      await waitFor(() => expect(pinnedIds(result)).toEqual(["new-pin"]));
      unrelated.resolve(pinnedList([]));
      await expect(other).resolves.toEqual(pinnedList([]));
    },
  );

  it("orders Pinned by the read, not by History's page, and claims completeness", async () => {
    testState.firstPage = page(
      [pinnedTask("a"), pinnedTask("b"), pinnedTask("history-only")],
      null,
      SETTLED,
    );
    testState.pinnedResponse = pinnedList([
      pinnedTask("b"),
      pinnedTask("c"),
      pinnedTask("a"),
    ]);

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(result.current.pinsComplete).toBe(true);
    });
    expect(pinnedIds(result)).toEqual(["b", "c", "a"]);
    expect(result.current.isPending).toBe(false);
  });

  it("stamps rows with the pinned peer when it differs from the list peer", async () => {
    testState.firstPage = page([pinnedTask("a")], null, SETTLED);
    testState.pinnedPeerId = POOL_PEER;
    testState.pinnedResponse = pinnedList([pinnedTask("a"), pinnedTask("b")]);

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(pinnedIds(result)).toEqual(["a", "b"]);
    });
    expect(result.current.pinnedPeerId).toBe(POOL_PEER);
    expect(result.current.listPeerId).toBe(HOST_ID);
    expect(
      result.current.groups.pinned.map((item) => item.listedByPeerId),
    ).toEqual([POOL_PEER, POOL_PEER]);
  });

  describe("with a working pinned task", () => {
    afterEach(() => {
      resetAgentActivity();
    });

    it("keeps it under In progress, not Pinned", async () => {
      testState.firstPage = page([], null, SETTLED);
      testState.pinnedResponse = pinnedList([
        pinnedTask("busy"),
        pinnedTask("idle"),
      ]);
      publishAgentActivity([
        {
          hostId: null,
          byEpic: { busy: { working: ["agent-1"], turn: ["agent-1"] } },
        },
      ]);

      const { result } = renderHook(() => useCurrentTasks(), {
        wrapper: wrapperFor(newQueryClient()),
      });

      await waitFor(() => {
        expect(pinnedIds(result)).toEqual(["idle"]);
      });
      expect(
        result.current.groups.inProgress.map((item) => item.epicId),
      ).toEqual(["busy"]);
    });
  });

  it("threads factory kind and badgeColor from epic.listPinned onto Pinned items", async () => {
    testState.firstPage = page([], null, SETTLED);
    testState.pinnedResponse = pinnedList([
      {
        ...pinnedTask("pinned-factory"),
        kind: "factory",
        appearance: { color: "green", mascot: null },
      },
      {
        ...pinnedTask("pinned-task"),
        kind: "task",
        appearance: null,
      },
    ]);

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(pinnedIds(result)).toEqual(["pinned-factory", "pinned-task"]);
    });
    expect(
      result.current.groups.pinned.map((item) => ({
        epicId: item.epicId,
        kind: item.kind,
        badgeColor: item.badgeColor,
      })),
    ).toEqual([
      { epicId: "pinned-factory", kind: "factory", badgeColor: "green" },
      { epicId: "pinned-task", kind: "task", badgeColor: null },
    ]);
  });

  describe("hydrated factory metadata from epic.getTaskContexts", () => {
    afterEach(() => {
      resetAgentActivity();
    });

    it("threads taskKindByTaskId onto hydrated In progress and Open factories", async () => {
      testState.firstPage = page([], null, SETTLED);
      testState.openEpicIds = ["open-factory"];
      publishAgentActivity([
        {
          hostId: null,
          byEpic: {
            "running-factory": { working: ["agent-1"], turn: ["agent-1"] },
          },
        },
      ]);
      testState.taskContextsResponse = {
        tasks: {
          "running-factory": {
            status: "found",
            task: task("running-factory", false, "Running factory", "cloud"),
          },
          "open-factory": {
            status: "found",
            task: task("open-factory", false, "Open factory", "cloud"),
          },
        },
        taskKindByTaskId: {
          "running-factory": {
            kind: "factory",
            appearance: { color: "purple", mascot: null },
          },
          "open-factory": {
            kind: "factory",
            appearance: { color: "amber", mascot: null },
          },
        },
      };

      const { result } = renderHook(() => useCurrentTasks(), {
        wrapper: wrapperFor(newQueryClient()),
      });

      await waitFor(() => {
        expect(
          result.current.groups.inProgress.map((item) => item.epicId),
        ).toEqual(["running-factory"]);
        expect(result.current.groups.open.map((item) => item.epicId)).toEqual([
          "open-factory",
        ]);
      });
      expect(result.current.groups.inProgress[0]).toMatchObject({
        epicId: "running-factory",
        kind: "factory",
        badgeColor: "purple",
      });
      expect(result.current.groups.open[0]).toMatchObject({
        epicId: "open-factory",
        kind: "factory",
        badgeColor: "amber",
      });
    });
  });

  it("never reads the saved replica as complete while the live read is pending", () => {
    testState.firstPage = page([], null, SETTLED);
    testState.pinnedPlaceholder = pinnedList([pinnedTask("saved-pin")]);
    testState.pinnedNeverSettles = true;

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    expect(pinnedIds(result)).toEqual(["saved-pin"]);
    expect(result.current.pinsComplete).toBe(false);
    expect(result.current.isPending).toBe(true);
  });

  it("neither confirms nor waits on pins before a viewer is known", async () => {
    testState.firstPage = page([], null, SETTLED);
    useAuthStore.getState().setSignedOut();

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
    });
    expect(result.current.pinsComplete).toBe(false);
  });

  it("withholds completeness and shows no stale pins when the read fails for any other reason", async () => {
    testState.firstPage = page([pinnedTask("history-pin")], null, SETTLED);
    testState.pinnedError = new Error("pool unreachable");

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
    });
    expect(result.current.pinsComplete).toBe(false);
    expect(pinnedIds(result)).toEqual([]);
  });
});

describe("useCurrentTasks when epic.listPinned is unsupported", () => {
  beforeEach(() => {
    testState.pinnedError = unsupportedPinnedRead();
  });

  it("rechecks support at placement before treating History pins as complete", async () => {
    testState.firstPage = page([], null, SETTLED);
    const client = newQueryClient();
    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.pinsComplete).toBe(true));
    const fresh = Promise.withResolvers<ListPinnedTasksResponse>();
    const read = vi.fn(() => fresh.promise);
    testState.pinnedRead = read;
    const placed = result.current.refreshPins();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await act(async () => {
      fresh.resolve(pinnedList([pinnedTask("fresh")]));
      expect(await placed).toBe(true);
    });
    await waitFor(() => expect(pinnedIds(result)).toEqual(["fresh"]));
  });

  it("falls back to History's first-page pins, peered with the list peer", async () => {
    testState.firstPage = page(
      [pinnedTask("p1"), task("plain", false, "plain", undefined)],
      null,
      SETTLED,
    );
    testState.pinnedPeerId = "pool-peer";

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(result.current.pinsComplete).toBe(true);
    });
    expect(pinnedIds(result)).toEqual(["p1"]);
    expect(result.current.pinnedPeerId).toBe(HOST_ID);
    expect(result.current.isPending).toBe(false);
  });

  it.each(["truncated", "suppressed-unprovable-filter"] as const)(
    "withholds completeness, without pending, when the first page's localRows is %s",
    async (localRows) => {
      testState.firstPage = page([pinnedTask("cloud-pin")], null, {
        ...SETTLED,
        localRows,
      });

      const { result } = renderHook(() => useCurrentTasks(), {
        wrapper: wrapperFor(newQueryClient()),
      });

      await waitFor(() => {
        expect(pinnedIds(result)).toEqual(["cloud-pin"]);
      });
      await waitFor(() => {
        expect(result.current.isPending).toBe(false);
      });
      expect(result.current.pinsComplete).toBe(false);
    },
  );

  async function renderWithPlaceholderFirstPage(
    placeholder: ListTasksResponse,
  ) {
    testState.placeholder = placeholder;
    testState.firstPageNeverSettles = true;
    const queryClient = newQueryClient();
    const rendered = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(queryClient),
    });
    // The unsupported answer is what switches Pinned to the first page.
    await waitFor(() => {
      expect(queryClient.getQueryState(PINNED_LIST_KEY)?.status).toBe("error");
    });
    return rendered;
  }

  it("never reads a placeholder first page as complete/empty", async () => {
    // A filtered History page for the same host/user: empty and `hasMore:false`.
    const { result } = await renderWithPlaceholderFirstPage(
      page([], null, SETTLED),
    );

    expect(result.current.pinsComplete).toBe(false);
    expect(result.current.isPending).toBe(true);
    expect(result.current.groups.pinned).toEqual([]);
  });

  it("shows a placeholder's pinned rows without claiming completeness", async () => {
    const { result } = await renderWithPlaceholderFirstPage(
      page([pinnedTask("filtered-pin")], null, SETTLED),
    );

    expect(pinnedIds(result)).toEqual(["filtered-pin"]);
    expect(result.current.pinsComplete).toBe(false);
    expect(result.current.isPending).toBe(true);
  });

  it("claims completeness once the real first page settles", async () => {
    testState.firstPage = page([pinnedTask("real-pin")], null, SETTLED);
    testState.placeholder = page([], null, SETTLED);

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(result.current.pinsComplete).toBe(true);
    });
    expect(result.current.isPending).toBe(false);
    expect(pinnedIds(result)).toEqual(["real-pin"]);
  });

  it("unpins a first-page row immediately and restores it when the pin is rolled back", async () => {
    testState.firstPage = page(
      [pinnedTask("p1"), pinnedTask("p2")],
      null,
      SETTLED,
    );
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(queryClient),
    });
    await waitFor(() => {
      expect(pinnedIds(result)).toEqual(["p1", "p2"]);
    });

    act(() => {
      setEpicPinnedInCloudTaskCaches(queryClient, SCOPE, "p1", false);
    });
    await waitFor(() => {
      expect(pinnedIds(result)).toEqual(["p2"]);
    });

    // `onError` inverts the same patch.
    act(() => {
      setEpicPinnedInCloudTaskCaches(queryClient, SCOPE, "p1", true);
    });
    await waitFor(() => {
      expect(pinnedIds(result)).toEqual(["p1", "p2"]);
    });
  });

  it("renames a first-page pinned row", async () => {
    testState.firstPage = page([pinnedTask("p1")], null, SETTLED);
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(queryClient),
    });
    await waitFor(() => {
      expect(pinnedIds(result)).toEqual(["p1"]);
    });

    act(() => {
      updateEpicTitleInCloudTaskCaches(queryClient, SCOPE, "p1", "Renamed");
    });

    await waitFor(() => {
      expect(pinnedTitle(result, "p1")).toBe("Renamed");
    });
  });
});

describe("useCurrentTasks open task owned by another host", () => {
  const HOST_B = "host-b";

  it("shows it as an Open row carrying B (window follows A), the owner's row winning over a stale first-page mirror, and never queries the effective host for it", async () => {
    testState.firstPage = page(
      [task("open-b", true, "Stale mirror title", "cloud")],
      null,
      SETTLED,
    );
    testState.openEpicIds = ["open-b", "open-cloud"];
    testState.localRows = {
      tasks: [
        { task: task("open-b", false, "Owner title", "local"), hostId: HOST_B },
      ],
      pinnedStates: new Map([["open-b", false]]),
      hostIds: new Map([["open-b", HOST_B]]),
      isFetching: false,
      hasError: false,
      refetchFailed: () => undefined,
    };

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(result.current.groups.open.map((item) => item.title)).toEqual([
        "Owner title",
      ]);
    });
    expect(result.current.groups.open[0].hostId).toBe(HOST_B);
    expect(result.current.groups.open[0].isLocalHome).toBe(true);
    // The owner says unpinned; the mirror's `pinned: true` must not resurrect it.
    expect(pinnedIds(result)).toEqual([]);
    // Only the id the local read does not own goes to the effective host.
    expect(taskContextRequests.length).toBeGreaterThan(0);
    for (const ids of taskContextRequests) expect(ids).not.toContain("open-b");
  });

  it("drops a row read from a host that does not hold the session", async () => {
    testState.firstPage = page([], null, SETTLED);
    testState.openEpicIds = ["open-b"];
    testState.localRows = {
      tasks: [
        {
          task: task("open-b", false, "Wrong host", "local"),
          hostId: "host-c",
        },
      ],
      pinnedStates: new Map(),
      hostIds: new Map([["open-b", HOST_B]]),
      isFetching: false,
      hasError: false,
      refetchFailed: () => undefined,
    };

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });

    await waitFor(() => {
      expect(result.current.pinsComplete).toBe(true);
    });
    expect(result.current.groups.open).toEqual([]);
  });
});

describe("useCurrentTasks when an owner host's local read fails", () => {
  const HOST_B = "host-b";

  beforeEach(() => {
    // A healthy cloud union: activity coverage reads "fleet" unless something
    // downgrades it, which is what these cases are about.
    noteAgentActivityConnectionStatus(
      TEST_LOCAL_ACTIVITY_HOST_ID,
      "open",
      null,
      null,
    );
    publishAgentActivity([]);
  });

  afterEach(() => {
    resetAgentActivity();
  });

  it.each([
    ["the owner read FAILED", "partial", true, true],
    ["the owner read succeeded and simply lacks the row", "fleet", true, false],
    ["no owner is known for the open tab yet", "fleet", false, false],
  ] as const)(
    "%s: coverage is %s (owner known: %s, read errored: %s), with no row and no fallback to the effective host",
    async (_name, expectedCoverage, ownerKnown, hasError) => {
      testState.firstPage = page([], null, SETTLED);
      testState.openEpicIds = ["open-b"];
      testState.localRows = {
        ...NO_LOCAL_ROWS,
        hostIds: ownerKnown ? new Map([["open-b", HOST_B]]) : new Map(),
        hasError,
      };

      const { result } = renderHook(() => useCurrentTasks(), {
        wrapper: wrapperFor(newQueryClient()),
      });

      await waitFor(() => {
        expect(result.current.pinsComplete).toBe(true);
      });
      expect(result.current.activityCoverage).toBe(expectedCoverage);
      expect(result.current.groups.open).toEqual([]);
      if (ownerKnown) {
        // A known owner is never second-guessed by asking the effective host.
        for (const ids of taskContextRequests) {
          expect(ids).not.toContain("open-b");
        }
      }
    },
  );

  it("releases the moved peer’s pin and still retries a failed read from another owner", async () => {
    const refetchFailed = vi.fn<() => void>();
    testState.firstPage = page([], null, SETTLED);
    testState.pinnedResponse = pinnedList([pinnedTask("on-a")]);
    testState.openEpicIds = ["open-b"];
    testState.localRows = {
      ...NO_LOCAL_ROWS,
      hostIds: new Map([["open-b", HOST_B]]),
      hasError: true,
      refetchFailed,
    };

    const { result } = renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });
    await waitFor(() => {
      expect(result.current.activityCoverage).toBe("partial");
    });

    await act(async () => {
      expect(await result.current.refreshHydration(HOST_ID)).toBe(true);
    });
    await waitFor(() => expect(pinnedIds(result)).toEqual(["on-a"]));
    expect(result.current.activityCoverage).toBe("partial");
    expect(refetchFailed).not.toHaveBeenCalled();
    act(() => result.current.retryActivity());

    expect(refetchFailed).toHaveBeenCalledOnce();
  });
});

describe("useCurrentTasks activity coverage through a start", () => {
  afterEach(() => {
    resetAgentActivity();
  });

  function renderCoverage() {
    testState.firstPage = page([], null, SETTLED);
    return renderHook(() => useCurrentTasks(), {
      wrapper: wrapperFor(newQueryClient()),
    });
  }

  it("is pending before any stream has reported", () => {
    const { result } = renderCoverage();

    expect(result.current.activityCoverage).toBe("pending");
  });

  it("stays pending while the stream connects and opens without a state frame", () => {
    const { result } = renderCoverage();

    act(() => {
      noteAgentActivityConnectionStatus(
        TEST_LOCAL_ACTIVITY_HOST_ID,
        "connecting",
        null,
        null,
      );
    });
    expect(result.current.activityCoverage).toBe("pending");
    act(() => {
      noteAgentActivityConnectionStatus(
        TEST_LOCAL_ACTIVITY_HOST_ID,
        "open",
        null,
        null,
      );
    });
    expect(result.current.activityCoverage).toBe("pending");
  });

  it("is fleet once a cloud-served frame stamped connected lands", () => {
    const { result } = renderCoverage();

    act(() => {
      noteAgentActivityConnectionStatus(
        TEST_LOCAL_ACTIVITY_HOST_ID,
        "open",
        null,
        null,
      );
      publishAgentActivity([]);
    });

    expect(result.current.activityCoverage).toBe("fleet");
  });

  it("is partial once a local plane with no cloud link answers", () => {
    const { result } = renderCoverage();

    act(() => {
      noteAgentActivityConnectionStatus(
        TEST_LOCAL_ACTIVITY_HOST_ID,
        "open",
        null,
        null,
      );
      __setAgentActivityStateForTests({}, "local", null);
    });

    expect(result.current.activityCoverage).toBe("partial");
  });

  it.each<["reconnecting" | "closed"]>([["reconnecting"], ["closed"]])(
    "is none when the stream drops to %s before any frame",
    (status) => {
      const { result } = renderCoverage();
      act(() => {
        noteAgentActivityConnectionStatus(
          TEST_LOCAL_ACTIVITY_HOST_ID,
          "connecting",
          null,
          null,
        );
      });

      act(() => {
        noteAgentActivityConnectionStatus(
          TEST_LOCAL_ACTIVITY_HOST_ID,
          status,
          null,
          null,
        );
      });

      expect(result.current.activityCoverage).toBe("none");
    },
  );

  it("is none after markAgentActivityReconnecting on an asked slice", () => {
    const { result } = renderCoverage();
    act(() => {
      noteAgentActivityConnectionStatus(
        TEST_LOCAL_ACTIVITY_HOST_ID,
        "connecting",
        null,
        null,
      );
    });

    act(() => markAgentActivityReconnecting());

    expect(result.current.activityCoverage).toBe("none");
  });

  it("stays none through a new connecting attempt after a failure", () => {
    const { result } = renderCoverage();
    act(() => {
      noteAgentActivityConnectionStatus(
        TEST_LOCAL_ACTIVITY_HOST_ID,
        "reconnecting",
        null,
        null,
      );
    });
    expect(result.current.activityCoverage).toBe("none");

    act(() => {
      noteAgentActivityConnectionStatus(
        TEST_LOCAL_ACTIVITY_HOST_ID,
        "connecting",
        null,
        null,
      );
    });

    expect(result.current.activityCoverage).toBe("none");
  });
});
