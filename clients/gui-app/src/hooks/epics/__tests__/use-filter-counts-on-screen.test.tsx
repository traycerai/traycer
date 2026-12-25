import {
  USER_ID,
  TEAM_HOST_ID,
  deferred,
  invokeHistoryLoader,
  directOwnerPermission,
  emptyLocalHistory,
  makeBinding,
  makeWrapper,
  mountServingPeer,
  serverHistoryTaskLight,
  settledPoolHistoryPage,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { describe, expect, it } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { ListTasksRequest } from "@traycer/protocol/host/epic/unary-schemas";
import { TabSurfaceActivityContext } from "@/components/layout/tab-surface-activity-context";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useFilterCountsOnScreen } from "@/hooks/epics/use-filter-counts-on-screen";
import {
  LIST_CLOUD_TASKS_REQUEST,
  listCloudTasksRequestForHistorySearch,
  type ListCloudTasksRequest,
} from "@/lib/cloud-epic-tasks-query";
import { refreshCloudEpicTasksOnHistoryInvalidation } from "@/lib/cloud-epic-tasks-query/cache";
import { parseHistorySearch } from "@/lib/history-search";

function mineCounted(count: number) {
  return {
    repos: [],
    workspaces: [],
    ownershipScopes: [{ value: "mine" as const, count }],
  };
}

/**
 * A window on a server with one list of tasks, so a count asked for is the
 * number of its rows. One older task sits behind "Show more".
 */
async function openWindow() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let taskIds = ["first-task", "second-task"];
  const sent: ListTasksRequest[] = [];
  // What the next read waits for, or whether it fails.
  let nextReadWaitsFor: Promise<void> | null = null;
  let nextReadFails = false;
  // A list whose reads an older computer answers, counts asked for or not.
  let olderComputerSort: string | null = null;
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => "filter-counts-on-screen",
    handlers: {
      "epic.listTasks": async (params) => {
        sent.push(params);
        const waitsFor = nextReadWaitsFor;
        nextReadWaitsFor = null;
        if (nextReadFails) {
          nextReadFails = false;
          throw new Error("The list could not be read");
        }
        await waitsFor;
        const rows = (ids: ReadonlyArray<string>) =>
          ids.map((id) =>
            serverHistoryTaskLight(id, null, directOwnerPermission()),
          );
        if (params.cursor !== undefined)
          return settledPoolHistoryPage(rows(["older-task"]), false, undefined);
        return {
          ...settledPoolHistoryPage(rows(taskIds), true, "older"),
          facets:
            params.omitFacets === "all" && params.sort !== olderComputerSort
              ? undefined
              : mineCounted(taskIds.length),
        };
      },
      "epic.localHistory.read": () => emptyLocalHistory,
    },
  });
  const binding = await makeBinding(
    queryClient,
    messenger,
    TEAM_HOST_ID,
    undefined,
  );
  for (const hostId of [TEAM_HOST_ID, POOL_HOST_ID])
    recordNegotiatedHostManifest(hostId, {
      "epic.listTasks": { major: 1, minor: 13 },
      "epic.localHistory.read": { major: 1, minor: 1 },
    });
  await mountServingPeer(
    { kind: "computer", hostId: TEAM_HOST_ID },
    [],
    TEAM_HOST_ID,
  );

  const Providers = makeWrapper(queryClient, binding);

  /** A list without a filter menu, like the tray's. */
  const listWithoutMenu = (request: ListCloudTasksRequest) =>
    renderHook(() => useCloudEpicTasksQuery(request, { enabled: true }), {
      wrapper: Providers,
    });

  /** A list with one, in a tab that is in front or behind. */
  const listWithMenu = (request: ListCloudTasksRequest, inFront: boolean) => {
    let visible = inFront;
    const drawnCounts: unknown[] = [];
    function InTab(props: { readonly children: ReactNode }): ReactElement {
      return (
        <Providers>
          <TabSurfaceActivityContext value={{ visible, focused: visible }}>
            {props.children}
          </TabSurfaceActivityContext>
        </Providers>
      );
    }
    const view = renderHook(
      () => {
        const list = useCloudEpicTasksQuery(request, { enabled: true });
        useFilterCountsOnScreen({
          hostId: list.hostId,
          userId: list.currentUserId,
        });
        drawnCounts.push(list.query.data?.facets);
        return list;
      },
      { wrapper: InTab },
    );
    return {
      ...view,
      drawnCounts,
      bringToFront: () => {
        visible = true;
        view.rerender();
      },
    };
  };

  const settled = () =>
    waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

  const createTaskWithoutWaiting = (): void => {
    taskIds = [`created-task-${taskIds.length}`, ...taskIds];
    act(() => {
      refreshCloudEpicTasksOnHistoryInvalidation(queryClient, {
        hostId: null,
        userId: USER_ID,
      });
    });
  };

  return {
    sent,
    settled,
    createTaskWithoutWaiting,
    openHistoryPage: () => {
      invokeHistoryLoader(queryClient, binding.hostClient, TEAM_HOST_ID);
    },
    holdNextRead: (until: Promise<void>) => {
      nextReadWaitsFor = until;
    },
    failNextRead: () => {
      nextReadFails = true;
    },
    answerAsOlderComputer: (sort: string) => {
      olderComputerSort = sort;
    },
    listWithoutMenu,
    listWithMenu,
    createTask: async () => {
      const reads = sent.length;
      createTaskWithoutWaiting();
      await waitFor(() => {
        expect(sent.length).toBeGreaterThan(reads);
      });
      await settled();
    },
  };
}

function ids(
  tasks: ReadonlyArray<{
    readonly epic?: { readonly light: { readonly id: string } | null } | null;
  }>,
): string[] {
  return tasks.map((task) => task.epic?.light?.id ?? "");
}

describe("useFilterCountsOnScreen", () => {
  it("opens a list that is behind on the counts at hand, reads it once with counts and keeps the older pages", async () => {
    const app = await openWindow();
    const background = app.listWithoutMenu(LIST_CLOUD_TASKS_REQUEST);
    await waitFor(() => {
      expect(background.result.current.query.isSuccess).toBe(true);
    });
    act(() => {
      background.result.current.fetchNextPage();
    });
    await waitFor(() => {
      expect(ids(background.result.current.tasks)).toContain("older-task");
    });
    await app.createTask();
    expect(app.sent.at(-1)?.omitFacets).toBe("all");
    const reads = app.sent.length;

    const list = app.listWithMenu(LIST_CLOUD_TASKS_REQUEST, true);

    expect(list.drawnCounts[0]).toEqual(mineCounted(2));
    await waitFor(() => {
      expect(list.result.current.query.data?.facets).toEqual(mineCounted(3));
    });
    await app.settled();
    expect(app.sent.slice(reads)).toHaveLength(1);
    expect(app.sent.at(-1)).not.toHaveProperty("omitFacets");
    expect(ids(list.result.current.tasks)).toContain("older-task");
  });

  it("reads only the lists that are behind when a menu comes on screen", async () => {
    const app = await openWindow();
    const behind = app.listWithoutMenu({
      ...LIST_CLOUD_TASKS_REQUEST,
      sort: "created-desc",
    });
    await waitFor(() => {
      expect(behind.result.current.query.isSuccess).toBe(true);
    });
    await app.createTask();
    const current = app.listWithoutMenu(LIST_CLOUD_TASKS_REQUEST);
    await waitFor(() => {
      expect(current.result.current.query.isSuccess).toBe(true);
    });
    const reads = app.sent.length;

    app.listWithMenu(LIST_CLOUD_TASKS_REQUEST, true);

    await waitFor(() => {
      expect(behind.result.current.query.data?.facets).toEqual(mineCounted(3));
    });
    await app.settled();
    expect(app.sent.slice(reads).map((request) => request.sort)).toEqual([
      "created-desc",
    ]);
  });

  it("counts a list in a tab behind another as closed until the tab is shown", async () => {
    const app = await openWindow();
    const list = app.listWithMenu(LIST_CLOUD_TASKS_REQUEST, false);
    await waitFor(() => {
      expect(list.result.current.query.isSuccess).toBe(true);
    });
    await app.createTask();
    expect(app.sent.at(-1)?.omitFacets).toBe("all");
    expect(list.result.current.query.data?.facets).toEqual(mineCounted(2));
    const reads = app.sent.length;

    act(() => {
      list.bringToFront();
    });

    await waitFor(() => {
      expect(list.result.current.query.data?.facets).toEqual(mineCounted(3));
    });
    await app.settled();
    expect(app.sent.slice(reads)).toHaveLength(1);
    expect(app.sent.at(-1)).not.toHaveProperty("omitFacets");
  });

  it("asks a refresh of the plain list for counts while the open list is filtered", async () => {
    const app = await openWindow();
    const background = app.listWithoutMenu(LIST_CLOUD_TASKS_REQUEST);
    const filtered = app.listWithMenu(
      { ...LIST_CLOUD_TASKS_REQUEST, filters: { ownershipScopes: ["mine"] } },
      true,
    );
    await waitFor(() => {
      expect(background.result.current.query.isSuccess).toBe(true);
      expect(filtered.result.current.query.isSuccess).toBe(true);
    });
    const reads = app.sent.length;

    await app.createTask();

    const plain = app.sent
      .slice(reads)
      .filter((request) => request.filters === null);
    expect(plain).toHaveLength(1);
    expect(plain[0]).not.toHaveProperty("omitFacets");
  });

  it("reads an out-of-date list once, with counts, for the History page's loader", async () => {
    const app = await openWindow();
    const request = listCloudTasksRequestForHistorySearch(
      parseHistorySearch({}),
    );
    const closed = app.listWithoutMenu(request);
    await waitFor(() => {
      expect(closed.result.current.query.isSuccess).toBe(true);
    });
    closed.unmount();
    app.createTaskWithoutWaiting();
    const reads = app.sent.length;

    app.openHistoryPage();

    await waitFor(() => {
      expect(app.sent).toHaveLength(reads + 1);
    });
    await app.settled();
    expect(app.sent).toHaveLength(reads + 1);
    expect(app.sent.at(-1)).not.toHaveProperty("omitFacets");

    // The loader's hold on the counts ends with its read.
    const list = app.listWithoutMenu(request);
    expect(list.result.current.query.data?.facets).toEqual(mineCounted(3));
    await app.createTask();
    expect(app.sent.at(-1)?.omitFacets).toBe("all");
  });

  it("reads once with counts after a read without them that was under way when the menu came on screen", async () => {
    const app = await openWindow();
    const background = app.listWithoutMenu(LIST_CLOUD_TASKS_REQUEST);
    await waitFor(() => {
      expect(background.result.current.query.isSuccess).toBe(true);
    });
    await app.createTask();
    const answer = deferred<void>();
    app.holdNextRead(answer.promise);
    const reads = app.sent.length;
    app.createTaskWithoutWaiting();
    await waitFor(() => {
      expect(app.sent).toHaveLength(reads + 1);
    });

    const list = app.listWithMenu(LIST_CLOUD_TASKS_REQUEST, true);
    act(() => {
      answer.resolve();
    });

    await waitFor(() => {
      expect(list.result.current.query.data?.facets).toEqual(mineCounted(4));
    });
    await app.settled();
    expect(app.sent.slice(reads).map((read) => read.omitFacets)).toEqual([
      "all",
      undefined,
    ]);
  });

  it("brings the counts with the next read that succeeds after the one at the opening failed", async () => {
    const app = await openWindow();
    const background = app.listWithoutMenu(LIST_CLOUD_TASKS_REQUEST);
    await waitFor(() => {
      expect(background.result.current.query.isSuccess).toBe(true);
    });
    await app.createTask();
    app.failNextRead();
    const reads = app.sent.length;
    const list = app.listWithMenu(LIST_CLOUD_TASKS_REQUEST, true);
    await waitFor(() => {
      expect(app.sent).toHaveLength(reads + 1);
    });
    await app.settled();
    expect(list.result.current.query.data?.facets).toEqual(mineCounted(2));

    await app.createTask();

    expect(app.sent.at(-1)).not.toHaveProperty("omitFacets");
    await waitFor(() => {
      expect(list.result.current.query.data?.facets).toEqual(mineCounted(4));
    });
  });

  it("starts no read for counts an older computer sent although none were asked for", async () => {
    const app = await openWindow();
    app.answerAsOlderComputer("recent");
    const older = app.listWithoutMenu(LIST_CLOUD_TASKS_REQUEST);
    // Left without its counts, so the wait below is for a read that happens.
    const behind = app.listWithoutMenu({
      ...LIST_CLOUD_TASKS_REQUEST,
      sort: "created-desc",
    });
    await waitFor(() => {
      expect(older.result.current.query.isSuccess).toBe(true);
      expect(behind.result.current.query.isSuccess).toBe(true);
    });
    await app.createTask();
    expect(app.sent.slice(-2).map((read) => read.omitFacets)).toEqual([
      "all",
      "all",
    ]);
    const reads = app.sent.length;

    app.listWithMenu(LIST_CLOUD_TASKS_REQUEST, true);

    await waitFor(() => {
      expect(behind.result.current.query.data?.facets).toEqual(mineCounted(3));
    });
    await app.settled();
    expect(app.sent.slice(reads).map((read) => read.sort)).toEqual([
      "created-desc",
    ]);
  });
});
