import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  __resetCloudEpicTasksClientsForTests,
  cloudEpicTasksFirstPageQueryOptions,
  fetchCloudEpicTasksCursorPageByHostId,
  LIST_CLOUD_TASKS_REQUEST,
  registerCloudEpicTasksClient,
} from "@/lib/cloud-epic-tasks-query";
import { reconcileAuthoritativeEpicTitleInCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import { fetchHostLocalHistoryPageByHostId } from "@/lib/cloud-epic-tasks-query/query";
import { __resetHistoryContributionsForTests } from "@/lib/history-composition/history-local-contribution";
import {
  completeLocalHistoryRead,
  preservedCloudLocalHistoryRow,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { attachEpicSessionWriteThroughs } from "@/lib/registries/epic-session-write-throughs";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { listTaskLight } from "@/components/chat/__tests__/agent-reference-chip-support";

const USER_ID = "user-1";
const EPIC_ID = "epic-tab-title";
const USER_PROFILE = { userId: USER_ID, userName: "User 1", email: "u@test" };
const USER_CONTEXT = { userId: USER_ID, username: USER_ID };

afterEach(() => {
  getOpenEpicRegistry().disposeAll();
  __resetCloudEpicTasksClientsForTests();
  __resetHistoryContributionsForTests();
  useAuthStore.getState().setSignedOut();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("task list tab title write-through", () => {
  it("updates every open tab from the arriving list, ignoring older cached lists", async () => {
    const { queryClient, tabId, read, key } = fixture(USER_ID);
    const canvas = useEpicCanvasStore.getState();
    const sibling = canvas.duplicateTab(tabId);
    const order = useEpicCanvasStore.getState().openTabOrder;
    queryClient.setQueryData(key(10), taskList("Cached title"));

    const answer = await read(20);
    await answer("New title");
    queryClient.setQueryData(key(10), taskList("Cached title"));

    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual([tabId, sibling]);
    expect(state.openTabOrder).toBe(order);
    expect(order.map((id) => state.tabsById[id]?.name)).toEqual([
      "New title",
      "New title",
    ]);
  });

  it("keeps the same title on both tabs when a late answer predates a sibling rename", async () => {
    const { read, tabId } = fixture(USER_ID);
    useEpicCanvasStore.getState().duplicateTab(tabId);
    const first = await read(10);
    const second = await read(20);
    await second("Old title");
    await first("Stale title");
    const { openTabOrder, tabsById } = useEpicCanvasStore.getState();
    expect(openTabOrder.map((id) => tabsById[id]?.name)).toEqual([
      "Old title",
      "Old title",
    ]);
  });

  it("keeps the local home title when a pool cursor returns a cloud copy", async () => {
    const { queryClient, listTasks, localHistory, name } = fixture(USER_ID);
    localHistory.localHomeRows.push({
      ...listTaskLight(EPIC_ID, "Local title"),
      home: "local",
    });
    localHistory.localRows = "present";
    listTasks.mockResolvedValueOnce({
      tasks: [],
      hasMore: true,
      nextCursor: "next",
    });
    await queryClient.fetchQuery(
      cloudEpicTasksFirstPageQueryOptions(
        poolEntry.hostId,
        USER_ID,
        LIST_CLOUD_TASKS_REQUEST,
      ),
    );
    expect(name()).toBe("Local title");
    listTasks.mockResolvedValueOnce(taskList("Cloud copy"));
    const page = await fetchCloudEpicTasksCursorPageByHostId(
      poolEntry.hostId,
      USER_ID,
      {
        request: LIST_CLOUD_TASKS_REQUEST,
        cursor: "next",
        abortSignal: undefined,
        queryClient,
      },
    );
    expect(page.tasks[0]?.epic?.light?.title).toBe("Cloud copy");
    expect(name()).toBe("Local title");
  });

  it("keeps a cloud title when a local probe returns preserved edits", async () => {
    const { hostId, read, localHistory, name } = fixture(USER_ID);
    const answer = await read(10);
    await answer("Cloud title");
    localHistory.preservedRows.push(
      preservedCloudLocalHistoryRow(EPIC_ID, "Orphan", 1, 1),
    );
    localHistory.localRows = "present";
    const page = await fetchHostLocalHistoryPageByHostId(hostId, USER_ID, {
      filters: null,
      abortSignal: undefined,
      requestContextPolicy: "require-current",
    });
    expect(page.tasks[0]?.epic?.light?.title).toBe("Orphan");
    expect(name()).toBe("Cloud title");
  });

  it.each(["New title", "Old title"])(
    "keeps a direct rename to %j when an older list answer arrives late",
    async (title) => {
      const { queryClient, hostId, read, name } = fixture(USER_ID);
      const answer = await read(20);
      reconcileAuthoritativeEpicTitleInCloudTaskCaches(
        queryClient,
        { hostId, userId: USER_ID },
        EPIC_ID,
        title,
      );
      await answer("Stale title");
      expect(name()).toBe(title);
    },
  );

  it("keeps the session title while live and after a rename and release during a read", async () => {
    const { queryClient, tabId, read, name } = fixture(USER_ID);
    const { handle } = newEmptyEpicSessionForUser(
      EPIC_ID,
      "host-session",
      USER_ID,
    );
    handle.store.setState((state) => ({
      snapshotLoaded: true,
      hostTransportStatus: "open",
      epic: { ...state.epic, title: "First title" },
    }));
    const attachment = attachEpicSessionWriteThroughs({
      epicId: EPIC_ID,
      handle,
      readTabIds: () => [tabId],
      queryClient,
      cacheUserId: USER_ID,
      isCurrent: () => true,
    });
    try {
      const liveAnswer = await read(10);
      await liveAnswer("Conflicting title");
      expect(name()).toBe("First title");

      const lateAnswer = await read(20);
      handle.store.setState((state) => ({
        epic: { ...state.epic, title: "Session title" },
      }));
      attachment.detach();
      getOpenEpicRegistry().disposeAll();
      await lateAnswer("First title");
      expect(name()).toBe("Session title");
    } finally {
      attachment.detach();
    }
  });

  it.each(["reopen", "sign in again"])(
    "drops an outstanding answer after %s",
    async (action) => {
      const { read, name, tabId } = fixture(USER_ID);
      const first = await read(10);
      if (action === "reopen") {
        useEpicCanvasStore.getState().closeTab(tabId);
        useEpicCanvasStore.getState().setActiveTab(tabId);
      } else {
        useAuthStore.getState().setSignedOut();
        useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
      }
      await first("Stale title");
      expect(name()).toBe("Old title");
      const second = await read(20);
      await second("Current title");
      expect(name()).toBe("Current title");
    },
  );

  it("ignores a task list fetched for another account", async () => {
    const { read, name } = fixture("user-2");
    const answer = await read(20);
    await answer("Other account title");
    expect(name()).toBe("Old title");
  });

  it("accepts a concurrent answer when another omits the task", async () => {
    const { read, name } = fixture(USER_ID);
    const first = await read(10);
    const second = await read(20);
    await second(null);
    await first("New title");
    expect(name()).toBe("New title");
  });

  it("keeps a newer list title when an earlier request finishes last", async () => {
    const { read, name } = fixture(USER_ID);
    const first = await read(10);
    const second = await read(20);
    await second("New title");
    await first("Stale title");
    expect(name()).toBe("New title");
  });

  it.each(["", "Untitled", "Untitled task", "Old title"])(
    "leaves the store untouched for an absent or unchanged title %j",
    async (title) => {
      const { read } = fixture(USER_ID);
      const answer = await read(20);
      const before = useEpicCanvasStore.getState();
      await answer(title);
      expect(useEpicCanvasStore.getState()).toBe(before);
    },
  );
});

function fixture(clientUserId: string) {
  const localHistory = completeLocalHistoryRead([], [], []);
  const listTasks = vi.fn<() => Promise<ListTasksResponse>>();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "tab-title-list",
    handlers: {
      "epic.listTasks": listTasks,
      "epic.localHistory.read": () => localHistory,
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      [mockLocalHostEntry, poolEntry].find(
        (entry) => entry.hostId === hostId,
      ) ?? null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: {
        userId: clientUserId,
        username: clientUserId,
        providerHandle: null,
      },
      origin: "renderer",
    }),
  );
  const hostId = mockLocalHostEntry.hostId;
  useAuthStore.getState().setSignedIn(USER_PROFILE, USER_CONTEXT, []);
  registerCloudEpicTasksClient(
    hostId,
    spine.createRequester(mockLocalHostEntry),
  );
  registerCloudEpicTasksClient(
    poolEntry.hostId,
    spine.createRequester(poolEntry),
  );
  const tabId = useEpicCanvasStore
    .getState()
    .openEpicTabInBackground(EPIC_ID, "Old title");
  const options = (limit: number) =>
    cloudEpicTasksFirstPageQueryOptions(hostId, clientUserId, {
      ...LIST_CLOUD_TASKS_REQUEST,
      limit,
    });
  return {
    queryClient,
    listTasks,
    localHistory,
    hostId,
    tabId,
    name: () => useEpicCanvasStore.getState().tabsById[tabId]?.name,
    key: (limit: number) => options(limit).queryKey,
    read: async (limit: number) => {
      const answer = Promise.withResolvers<ListTasksResponse>();
      const started = Promise.withResolvers<void>();
      listTasks.mockImplementationOnce(() => {
        started.resolve();
        return answer.promise;
      });
      const pending = queryClient.fetchQuery(options(limit));
      await started.promise;
      return (title: string | null) => {
        answer.resolve(
          title === null ? { tasks: [], hasMore: false } : taskList(title),
        );
        return pending;
      };
    },
  };
}

function taskList(title: string): ListTasksResponse {
  return { tasks: [listTaskLight(EPIC_ID, title)], hasMore: false };
}
