/**
 * History's page rows and date groups through the real `<EpicsListPanel>`,
 * with only what the page reads from a host faked.
 */
import "./stub-sweep-dialog-host-hooks";
import {
  historyFilterSources,
  resetHistoryFilterSources,
} from "./history-filter-sources";

import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";

// The in-progress lift backfills running tasks through a host runtime this
// suite does not mount.
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => {
  const emptyResult = () => ({
    tasksById: new Map(),
    resolutionsById: new Map(),
    pendingTaskIds: new Set<string>(),
    homeAnsweredTaskIds: new Set<string>(),
    localHomedTaskIds: new Set<string>(),
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
    refetchBatches: [],
  });
  return {
    useEpicGetTaskContexts: emptyResult,
    useEpicGetTaskContextsForClient: emptyResult,
  };
});

vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: () => ({
    data: {
      epics: useSyncExternalStore(subscribe, () => testState.indicators),
      chats: {},
    },
    copy: { kind: "released" as const },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));

import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useSyncExternalStore, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  collaboratorsResponse,
  createPersonAvatarHarness,
  type PersonAvatarHarness,
} from "@/components/comments/__tests__/person-avatar-test-support";
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import { historyPinUnavailableTooltip } from "@/components/epics/history-pin-availability";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { TooltipProvider } from "@/components/ui/tooltip";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { useInlineRename } from "@/hooks/ui/use-inline-rename";
import type { UseHistoryQueryParams } from "@/hooks/home/use-history-query";
import { collaboratorEntry } from "@/lib/identity/__tests__/collaborator-fixture";
import {
  DEFAULT_HISTORY_SEARCH,
  type HistorySearchState,
} from "@/lib/history-search";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import * as historyRow from "@/components/epics/use-history-row";
import { startSelectingTasks } from "./history-more-menu";
import { historyItem } from "./history-item-fixture";

const testState = vi.hoisted(() => ({
  items: [] as HistoryItem[],
  hasNextPage: false,
  nextPage: [] as HistoryItem[],
  fetchNextPage: vi.fn<() => void>(),
  activity: new Map<string, "turn">(),
  indicators: {} as SurfaceNotificationIndicators["epics"],
  rename: vi.fn<(epicId: string, title: string) => void>(),
  setPinned: vi.fn<(variables: { readonly epicId: string }) => void>(),
  pinPending: new Set<string>(),
  listeners: new Set<() => void>(),
}));

/** Stands in for the host's answers changing while History is open. */
function subscribe(listener: () => void): () => void {
  testState.listeners.add(listener);
  return () => testState.listeners.delete(listener);
}

function publish(change: () => void): void {
  act(() => {
    change();
    for (const listener of testState.listeners) listener();
  });
}

vi.mock("@/hooks/home/use-history-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/home/use-history-query")>()),
  useHistoryQuery: (params: UseHistoryQueryParams) => {
    const items = useSyncExternalStore(subscribe, () => testState.items);
    return {
      data: {
        items,
        availableRepos: [],
        availableWorkspaces: [],
        totalCount: items.length,
        facets: { repos: [], workspaces: [], ownershipScopes: [] },
        worktreesByEpicId: new Map(),
        completeness: null,
        chatHostFilterUnsupported: false,
        filterUnsupported: null,
        hostRequiresCloudToList: false,
      },
      sort: params.search.sort,
      createdSortAvailable: true,
      isPending: false,
      isFetching: false,
      cloudPagePending: false,
      isCountPending: false,
      error: null,
      hostId: "host-test",
      currentUserId: "user-test",
      localContextMatchKey: "[]",
      refetch: () => Promise.resolve(),
      refetchOnScreen: () => Promise.resolve(),
      fetchNextPage: testState.fetchNextPage,
      fetchAllItems: () => Promise.resolve(items),
      hasNextPage: testState.hasNextPage,
      hasUnloadedItems: testState.hasNextPage,
      isFetchingNextPage: false,
    };
  },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => null,
  useHostClient: () => ({
    onChange: () => () => undefined,
    getActiveHostId: () => "host-test",
    getRequestContextUserId: () => "user-test",
  }),
}));

vi.mock(
  "@/hooks/epic/use-epic-batch-delete-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-batch-delete-mutation")
    >()),
    useEpicBatchDelete: () => ({ isPending: false, mutate: vi.fn() }),
  }),
);

vi.mock("@/hooks/epic/use-task-delete-worktree-candidates-query", () => ({
  useTaskDeleteWorktreeCandidates: () => ({
    candidates: [],
    isError: false,
    isFetching: false,
  }),
}));

vi.mock("@/components/epics/history-title-rename", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/epics/history-title-rename")
  >()),
  useHistoryTitleRename: (item: HistoryItem, canEdit: boolean) => {
    const rename = useInlineRename({
      value: item.title,
      canEdit,
      onCommit: (title) => testState.rename(item.epicId, title),
    });
    return { ...rename, titleBusy: false };
  },
}));

vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  useEpicSetPinned: () => ({ mutate: testState.setPinned }),
  usePendingSetPinnedEpicIds: () =>
    useSyncExternalStore(subscribe, () => testState.pinPending),
}));

vi.mock("@/hooks/epic/use-epic-pin-local-home-support", () => ({
  useHistoryRowLocalHomePinSupported: () => false,
}));

vi.mock("@/hooks/epic/use-epic-activity-status", () => ({
  useEpicActivityStatus: (epicId: string | null) =>
    useSyncExternalStore(subscribe, () =>
      epicId === null ? "idle" : (testState.activity.get(epicId) ?? "idle"),
    ),
}));

function pinnedThenPlain(count: number): HistoryItem[] {
  return [
    ...Array.from({ length: count }, (_, index) => task(index, true)),
    task(count, false),
  ];
}

/** Listed in the order of `index`: each was worked on just before the last. */
function task(index: number, isPinned: boolean): HistoryItem {
  return historyItem({
    recentAtMs: 1_700_000_000_000 - index,
    id: `history-${index}`,
    epicId: `epic-${index}`,
    title: `Task ${index}`,
    isPinned,
  });
}

let people: PersonAvatarHarness;

function renderHistory(): void {
  const rootRoute = createRootRoute({
    component: (): ReactNode => (
      <QueryClientProvider client={people.queryClient}>
        <TooltipProvider>
          <Outlet />
        </TooltipProvider>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <EpicsListPanel
        variant="page"
        className={undefined}
        onSelectEpic={null}
        onOpenItem={null}
        routeSearch={null}
        historyNowMs={null}
        autoFocusSearch={false}
      />
    ),
  });
  const tabEpicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/task/$epicId/$tabId",
    component: () => <div data-testid="opened-epic" />,
  });
  render(
    <RouterProvider
      router={createRouter({
        routeTree: rootRoute.addChildren([indexRoute, tabEpicRoute]),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      })}
    />,
  );
}

function search(overrides: Partial<HistorySearchState>): void {
  useHistorySearchStore.setState({
    search: { ...DEFAULT_HISTORY_SEARCH, ...overrides },
  });
}

/** Each heading with the titles under it, in the order the page lists them. */
function outline(): ReadonlyArray<ReadonlyArray<string>> {
  const groups: string[][] = [];
  for (const child of screen.getByTestId("epics-list-rows").children) {
    const heading = child.querySelector("h3");
    if (heading !== null) {
      groups.push([heading.textContent]);
      continue;
    }
    const link = within(child as HTMLElement).getByRole("link", {
      name: /^Open task /,
    });
    groups
      .at(-1)
      ?.push(link.getAttribute("aria-label")?.slice("Open task ".length) ?? "");
  }
  return groups;
}

function follows(first: Node, second: Node): boolean {
  return Boolean(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

function menuItems(): ReadonlyArray<string> {
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

async function rowNamed(title: string): Promise<HTMLElement> {
  const link = await screen.findByRole("link", { name: `Open task ${title}` });
  const row = link.closest("li");
  if (row === null) throw new Error(`expected a row for ${title}`);
  return row;
}

async function openMenuOf(title: string): Promise<HTMLElement> {
  const row = within(await rowNamed(title));
  fireEvent.contextMenu(row.getByTestId("epics-list-row-card"));
  return screen.findByRole("menu");
}

describe("History's page list", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetHistoryFilterSources();
    testState.items = [historyItem({})];
    testState.hasNextPage = false;
    testState.fetchNextPage.mockReset();
    testState.activity.clear();
    testState.indicators = {};
    testState.rename.mockReset();
    testState.setPinned.mockReset();
    testState.pinPending = new Set();
    people = createPersonAvatarHarness();
    historyFilterSources.organization.client = people.hostClient;
    __resetTabNavigationControllerForTesting();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    search({});
    useAuthStore.setState({ status: "signed-in" });
  });

  afterEach(() => {
    cleanup();
    people.dispose();
    historyFilterSources.organization.client = {};
    vi.useRealTimers();
  });

  it("draws the rows in sight first and every other one right after", async () => {
    testState.items = Array.from({ length: 60 }, (_, at) => task(at, false));
    const drawn = new Set<number>();
    const rows = new MutationObserver(() => {
      drawn.add(screen.queryAllByTestId("epics-list-row").length);
    });
    rows.observe(document.body, { childList: true, subtree: true });
    onTestFinished(() => rows.disconnect());
    renderHistory();
    await rowNamed("Task 59");
    expect(screen.getAllByTestId("epics-list-row")).toHaveLength(60);
    expect([...drawn].filter((count) => count > 0)[0]).toBe(40);
  });

  it("shows every pinned task, with no button beside the heading", async () => {
    testState.items = pinnedThenPlain(9);
    renderHistory();

    const heading = await screen.findByTestId("history-group-pinned");
    expect(
      screen
        .getAllByTestId("epics-list-row")
        .filter((row) => row.getAttribute("data-pinned") === "true"),
    ).toHaveLength(9);
    expect(within(heading).queryByRole("button")).toBeNull();
  });

  it("moves a task from Today to Yesterday when midnight passes, without asking again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 5, 15, 23, 59, 30));
    const worked = new Date(2026, 5, 15, 12, 0, 0).getTime();
    testState.items = [historyItem({ recentAtMs: worked })];
    renderHistory();
    await screen.findByTestId("history-group-today");

    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));

    expect(outline()).toEqual([["Yesterday", "Open from landing"]]);
    expect(testState.fetchNextPage).not.toHaveBeenCalled();
  });

  it("adds a later page's rows under the headings already there", async () => {
    const now = Date.now();
    const at = (index: number, timeMs: number): HistoryItem => ({
      ...task(index, false),
      recentAtMs: timeMs - index,
    });
    const longAgo = new Date(2020, 0, 15).getTime();
    testState.items = [at(0, now), at(1, longAgo)];
    testState.hasNextPage = true;
    testState.fetchNextPage.mockImplementation(() =>
      publish(() => {
        testState.items = [...testState.items, at(2, now), at(3, longAgo)];
      }),
    );
    renderHistory();

    fireEvent.click(await screen.findByTestId("epics-list-show-more"));

    expect(outline()).toEqual([
      ["Today", "Task 0", "Task 2"],
      ["January 2020", "Task 1", "Task 3"],
    ]);
  });

  it("renders only added and changed rows when Show more rebuilds the page", async () => {
    // Keep the first row pinned so the keyboard tab stop stays put.
    testState.items = [
      task(0, true),
      task(1, false),
      task(2, false),
      task(3, false),
      task(4, false),
    ];
    testState.hasNextPage = true;
    testState.fetchNextPage.mockImplementation(() =>
      publish(() => {
        testState.items = [
          task(0, true),
          { ...task(1, false), title: "Renamed" },
          task(2, true),
          { ...task(3, false), ownership: "shared", permissionRole: null },
          task(4, false),
          task(5, false),
        ];
      }),
    );
    renderHistory();
    const more = await screen.findByTestId("epics-list-show-more");

    // Every HistoryPageRow reads its rights when it renders.
    const reads = vi.spyOn(historyRow, "useHistoryRowRights");
    try {
      fireEvent.click(more);
      expect(new Set(reads.mock.calls.map(([item]) => item.epicId))).toEqual(
        new Set(["epic-1", "epic-2", "epic-3", "epic-5"]),
      );
    } finally {
      reads.mockRestore();
    }
    expect(await rowNamed("Renamed")).toBeDefined();
    expect((await rowNamed("Task 2")).getAttribute("data-pinned")).toBe("true");
    expect(
      within(await rowNamed("Task 3")).getByTestId(
        "epics-list-row-delete-disabled",
      ),
    ).toBeDefined();

    publish(() => {
      testState.indicators = {
        "epic-0": {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: true,
          unreadCount: 1,
          unreadWorthReading: true,
        },
      };
    });
    expect(screen.getByTestId("epics-list-row-done-epic-0")).toBeDefined();
  });

  it("uses the new home and delete permission when a row changes", async () => {
    testState.items = [
      { ...task(0, false), isLocalHome: true },
      { ...task(1, false), ownership: "shared", permissionRole: null },
    ];
    renderHistory();
    await rowNamed("Task 1");
    publish(() => {
      testState.items = [task(0, false), task(1, false)];
    });

    fireEvent.click(screen.getByRole("button", { name: "Pin Task 0 to top" }));
    expect(testState.setPinned).toHaveBeenCalledWith(
      expect.objectContaining({ epicId: "epic-0", isLocalHome: false }),
    );
    await openMenuOf("Task 1");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByTestId("delete-tasks-dialog")).toBeDefined();
  });

  it("keeps the selection across Show more and checks the current rights on each press", async () => {
    const restricted = historyItem({
      ...task(1, false),
      ownership: "shared",
      permissionRole: null,
    });
    testState.items = [task(0, false), restricted];
    testState.hasNextPage = true;
    testState.fetchNextPage.mockImplementation(() =>
      publish(() => {
        testState.items = [task(0, false), task(1, false), task(2, false)];
      }),
    );
    renderHistory();
    await startSelectingTasks();
    const box = (index: number) =>
      screen.getByRole("checkbox", { name: "Select Task " + index });
    fireEvent.click(box(0));
    expect(box(1).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("epics-list-show-more"));
    fireEvent.click(box(1));
    fireEvent.click(box(2));
    for (const index of [0, 1, 2])
      expect(box(index).getAttribute("aria-checked")).toBe("true");
    publish(() => {
      testState.items = [task(0, false), restricted, task(2, false)];
    });
    fireEvent.click(box(1));
    expect(box(1).getAttribute("aria-checked")).toBe("false");
    expect(box(0).getAttribute("aria-checked")).toBe("true");
    expect(box(2).getAttribute("aria-checked")).toBe("true");
  });

  describe("a row's marks", () => {
    it("keeps the same icon element while the task goes idle, working and needing you", async () => {
      renderHistory();
      const row = await rowNamed("Open from landing");
      const icon = row.querySelector("svg.lucide-layers");
      expect(icon).not.toBeNull();

      publish(() => testState.activity.set("epic-from-history", "turn"));
      expect(
        within(row).getByTestId("epics-list-row-activity-epic-from-history"),
      ).toBeDefined();
      expect(row.querySelector("svg.lucide-layers")).toBe(icon);

      publish(() => {
        testState.indicators = {
          "epic-from-history": {
            unreadFailure: false,
            pendingFork: false,
            pendingApproval: true,
            pendingInterview: false,
            unreadDone: false,
            unreadCount: 1,
            unreadWorthReading: false,
          },
        };
      });
      expect(within(row).getByText("Needs you")).toBeDefined();
      expect(row.querySelector("svg.lucide-layers")).toBe(icon);
    });

    it("puts the status, Open and Shared after the title in that order", async () => {
      testState.items = [
        historyItem({ ownership: "shared", permissionRole: null }),
      ];
      testState.indicators = {
        "epic-from-history": {
          unreadFailure: true,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      };
      useEpicCanvasStore
        .getState()
        .openEpicTab("epic-from-history", "Open from landing");
      renderHistory();
      const row = within(await rowNamed("Open from landing"));

      const inOrder = [
        row.getByText("Open from landing"),
        row.getByText("Failed"),
        row.getByTestId("task-history-open-epic-from-history"),
        row.getByText("Shared"),
      ];
      expect(
        inOrder.slice(1).every((mark, index) => follows(inOrder[index], mark)),
      ).toBe(true);
    });

    it("refuses Rename and both Deletes on a task the person has no role in, saying why", async () => {
      testState.items = [
        historyItem({ ownership: "shared", permissionRole: null }),
      ];
      renderHistory();
      const row = await rowNamed("Open from landing");
      const refusal = "You don't have permission to delete this task.";

      const action = within(row).getByTestId("epics-list-row-delete-disabled");
      expect(action.getAttribute("aria-disabled")).toBe("true");
      expect(tooltipTextNear(action)).toBe(refusal);

      fireEvent.contextMenu(within(row).getByTestId("epics-list-row-card"));
      const rename = await screen.findByTestId("epics-list-row-rename-menu");
      expect(rename.hasAttribute("data-disabled")).toBe(true);
      const remove = screen.getByTestId("epics-list-row-delete-menu");
      expect(remove.hasAttribute("data-disabled")).toBe(true);
      expect(within(remove).getByText(refusal)).toBeDefined();
    });
  });

  describe("a shared task", () => {
    beforeEach(() => {
      testState.items = [
        historyItem({
          ownership: "shared",
          permissionGrantedBy: "user-grace",
        }),
      ];
      people.setCollaboratorAnswer(
        collaboratorsResponse([
          collaboratorEntry("user-grace", {
            displayName: "Grace Hopper",
            avatarUrl: "",
          }),
        ]),
      );
    });

    /** What the row shows, without what only a screen reader is told. */
    function shownWords(row: HTMLElement): string {
      const copy = row.cloneNode(true) as HTMLElement;
      for (const hidden of copy.querySelectorAll(".sr-only")) hidden.remove();
      return copy.textContent;
    }

    it.each(["pointer", "keyboard"])(
      "asks who shared it only once the row is reached by %s",
      async (by) => {
        renderHistory();
        const row = await rowNamed("Open from landing");
        const card = within(row).getByTestId("epics-list-row-card");
        const link = within(row).getByRole("link", { name: /^Open task / });
        const before = shownWords(row);
        expect(before).toContain("Shared");
        expect(people.collaboratorRequests()).toBe(0);

        const reach = () => {
          if (by === "pointer") fireEvent.pointerEnter(card);
          else act(() => link.focus());
        };
        reach();
        const shared = await within(row).findByText("by Grace Hopper", {
          exact: false,
          selector: ".sr-only",
        });
        act(() => link.blur());
        reach();

        expect(people.collaboratorRequests()).toBe(1);
        expect(tooltipTextNear(shared)).toContain("Shared by Grace Hopper");
        expect(shownWords(row)).toBe(before);
      },
    );

    it.each([
      {
        stored: "a name that is an email address",
        displayName: "someone@example.com",
        email: "",
      },
      {
        stored: "no name and an email address",
        displayName: "",
        email: "someone@example.com",
      },
    ])(
      "never shows the address of a sharer with $stored",
      async ({ displayName, email }) => {
        people.setCollaboratorAnswer(
          collaboratorsResponse([
            {
              ...collaboratorEntry("user-grace", null),
              user: {
                userId: "user-grace",
                profile: { displayName, email, avatarUrl: "", handle: "" },
              },
            },
          ]),
        );
        renderHistory();
        const row = await rowNamed("Open from landing");
        fireEvent.pointerEnter(within(row).getByTestId("epics-list-row-card"));
        await waitFor(() => {
          expect(people.collaboratorRequests()).toBe(1);
          expect(people.queryClient.isFetching()).toBe(0);
        });

        expect(tooltipTextNear(within(row).getByText("Shared"))).toContain(
          "Shared with you",
        );
        expect(document.body.innerHTML).not.toContain("someone@example.com");
      },
    );
  });

  describe("by keyboard", () => {
    beforeEach(() => {
      testState.items = [task(0, false), task(1, false)];
    });

    function linkOf(index: number): HTMLElement {
      return screen.getByRole("link", { name: `Open task Task ${index}` });
    }

    /** Tabs from the top of the page until focus is in the list. */
    async function tabIntoList(user: UserEvent): Promise<void> {
      const list = await screen.findByTestId("epics-list-rows");
      for (let stop = 0; stop < 60; stop += 1) {
        await user.tab();
        if (list.contains(document.activeElement)) return;
      }
      throw new Error("Tab never reached the list");
    }

    it("is one Tab stop, which Up and Down move and Tab leaves and returns to", async () => {
      testState.items = [0, 1, 2].map((index) => task(index, false));
      const user = userEvent.setup();
      renderHistory();
      await tabIntoList(user);
      expect(document.activeElement).toBe(linkOf(0));

      await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
      expect(document.activeElement).toBe(linkOf(1));
      // From the middle row, so a stop on any other row would be found.
      await user.tab();
      expect(
        screen.getByTestId("epics-list-rows").contains(document.activeElement),
      ).toBe(false);

      await user.tab({ shift: true });
      expect(document.activeElement).toBe(linkOf(1));
    });

    it("stays on a row that is pinned below others from elsewhere", async () => {
      testState.items = [task(4, false)];
      const user = userEvent.setup();
      renderHistory();
      const link = await screen.findByRole("link", {
        name: "Open task Task 4",
      });
      await tabIntoList(user);
      expect(document.activeElement).toBe(link);

      publish(() => {
        testState.items = [0, 1, 2, 3, 4].map((index) => task(index, true));
      });

      expect(outline()).toEqual([
        ["Pinned", "Task 0", "Task 1", "Task 2", "Task 3", "Task 4"],
      ]);
      expect(document.activeElement).toBe(link);
    });

    it("opens the focused task on Enter", async () => {
      const user = userEvent.setup();
      renderHistory();
      await tabIntoList(user);
      await user.keyboard("{ArrowDown}{Enter}");

      expect(await screen.findByTestId("opened-epic")).toBeDefined();
      expect(
        useEpicCanvasStore.getState().resolveTabIdForEpic("epic-1"),
      ).not.toBeNull();
    });

    it("renames from ⋯, reached with Right, and returns to the same row", async () => {
      const user = userEvent.setup();
      renderHistory();
      await tabIntoList(user);
      await user.keyboard("{ArrowDown}{ArrowRight}");
      const row = within(await rowNamed("Task 1"));
      expect(
        row
          .getByRole("toolbar", { name: "Actions for Task 1" })
          .contains(document.activeElement),
      ).toBe(true);
      const more = row.getByRole("button", {
        name: "More actions for Task 1",
      });
      for (
        let step = 0;
        step < 6 && document.activeElement !== more;
        step += 1
      ) {
        await user.keyboard("{ArrowRight}");
      }
      expect(document.activeElement).toBe(more);

      await user.keyboard("{Enter}");
      await screen.findByRole("menu");
      await user.keyboard("{Escape}");
      expect(document.activeElement).toBe(more);

      await user.keyboard("{Enter}");
      await screen.findByRole("menu");
      // Opened by key, the menu is on its first item: Rename.
      await user.keyboard("{Enter}");
      const input = await screen.findByRole("textbox", {
        name: "Rename Task 1",
      });
      await user.clear(input);
      await user.type(input, "Renamed{Enter}");

      expect(testState.rename).toHaveBeenCalledWith("epic-1", "Renamed");
      expect(document.activeElement).toBe(linkOf(1));
    });

    it("pins once, and can stay on Pin while that is saved", async () => {
      const user = userEvent.setup();
      renderHistory();
      await tabIntoList(user);
      await user.keyboard("{ArrowRight}{Enter}");
      const pin = screen.getByRole("button", { name: "Pin Task 0 to top" });
      expect(document.activeElement).toBe(pin);

      publish(() => {
        testState.pinPending = new Set(["epic-0"]);
      });
      await user.keyboard("{Enter}");

      expect(testState.setPinned).toHaveBeenCalledTimes(1);
      expect(pin.getAttribute("aria-disabled")).toBe("true");
      // A disabled button would drop the focus it holds.
      expect(pin.hasAttribute("disabled")).toBe(false);
    });

    it.each([
      { item: "Delete", dialog: "delete-tasks-dialog" },
      { item: "Sweep Worktrees…", dialog: "sweep-worktrees-dialog" },
    ])("returns to the row when $item is cancelled", async (action) => {
      testState.items = [
        task(0, false),
        { ...task(1, false), chatHostIds: ["host-elsewhere"] },
      ];
      const user = userEvent.setup();
      renderHistory();
      await tabIntoList(user);
      await user.keyboard("{ArrowDown}");
      const row = await rowNamed("Task 1");
      const more = within(row).getByRole("button", {
        name: "More actions for Task 1",
      });
      act(() => more.focus());
      await user.keyboard("{Enter}");
      await screen.findByRole("menu");

      act(() => screen.getByRole("menuitem", { name: action.item }).focus());
      await user.keyboard("{Enter}");
      await screen.findByTestId(action.dialog);
      await user.keyboard("{Escape}");

      await waitFor(() => expect(document.activeElement).toBe(more));
      expect(screen.queryByTestId(action.dialog)).toBeNull();
    });
  });

  it("offers the same menu from ⋯ and from a right click", async () => {
    renderHistory();
    const row = within(await rowNamed("Open from landing"));

    fireEvent.click(
      row.getByRole("button", { name: "More actions for Open from landing" }),
    );
    await screen.findByRole("menu");
    const fromButton = menuItems();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.contextMenu(row.getByTestId("epics-list-row-card"));
    await screen.findByRole("menu");

    expect(fromButton).toContain("Rename");
    expect(menuItems()).toEqual(fromButton);
  });

  describe("the menu's Pin", () => {
    it.each([
      { name: "Pin", isPinned: false },
      { name: "Unpin", isPinned: true },
    ])("asks to $name", async ({ name, isPinned }) => {
      testState.items = [task(0, isPinned)];
      renderHistory();
      await openMenuOf("Task 0");

      fireEvent.click(screen.getByRole("menuitem", { name }));

      expect(testState.setPinned).toHaveBeenCalledExactlyOnceWith({
        epicId: "epic-0",
        pinned: !isPinned,
        isLocalHome: false,
        hostId: null,
      });
    });

    it.each([
      {
        when: "the task cannot be pinned, saying why",
        isLocalHome: true,
        pending: [],
        text: `Pin${historyPinUnavailableTooltip("local-home")}`,
      },
      {
        when: "a pin is being saved",
        isLocalHome: false,
        pending: ["epic-0"],
        text: "Pin",
      },
    ])("is off while $when", async ({ isLocalHome, pending, text }) => {
      testState.items = [{ ...task(0, false), isLocalHome }];
      testState.pinPending = new Set(pending);
      renderHistory();
      await openMenuOf("Task 0");
      const pin = screen.getByTestId("epics-list-row-pin-menu");

      fireEvent.click(pin);

      expect(testState.setPinned).not.toHaveBeenCalled();
      expect(pin.getAttribute("aria-disabled")).toBe("true");
      expect(pin.textContent).toBe(text);
    });
  });

  describe("a row in use", () => {
    const day = 24 * 60 * 60_000;
    /** Task 1 last worked on `daysAgo`, above or below its neighbours. */
    const worked = (daysAgo: number, isPinned: boolean): HistoryItem => ({
      ...task(1, isPinned),
      recentAtMs: Date.now() - daysAgo * day,
    });
    const neighbours = [0, 2].map((index) => ({
      ...task(index, false),
      recentAtMs: Date.now() - 40 * day - index,
    }));
    const pinned = [2, 3, 4].map((index) => task(index, true));

    async function startRenaming(title: string): Promise<HTMLElement> {
      await openMenuOf(title);
      fireEvent.click(screen.getByTestId("epics-list-row-rename-menu"));
      const input = await screen.findByRole("textbox", {
        name: `Rename ${title}`,
      });
      // The closing menu lets go of focus a frame later.
      await waitFor(() => expect(document.activeElement).toBe(input));
      expect(screen.queryByRole("menu")).toBeNull();
      fireEvent.change(input, { target: { value: "Half typed" } });
      return input;
    }

    it.each([
      {
        move: "an agent starts working in it",
        from: worked(400, false),
        to: worked(0, false),
        group: "today",
      },
      {
        move: "it is pinned",
        from: worked(400, false),
        to: worked(400, true),
        group: "pinned",
      },
      {
        move: "it is unpinned",
        from: worked(400, true),
        to: worked(400, false),
        group: null,
      },
    ])("keeps its half-typed title when $move", async ({ from, to, group }) => {
      testState.items = [...neighbours, from];
      renderHistory();
      const input = await startRenaming("Task 1");

      publish(() => {
        testState.items = [...neighbours, to];
      });

      if (group === null) {
        expect(screen.queryByTestId("history-group-pinned")).toBeNull();
      } else {
        expect(screen.getByTestId(`history-group-${group}`)).toBeDefined();
      }
      expect(document.activeElement).toBe(input);
      expect(input).toHaveProperty("value", "Half typed");
    });

    it("keeps its open menu when it is pinned below others", async () => {
      testState.items = [...pinned, worked(400, false)];
      renderHistory();
      const menu = await openMenuOf("Task 1");

      publish(() => {
        testState.items = [...pinned, worked(400, true)];
      });

      expect(screen.getByRole("menu")).toBe(menu);
    });
  });
});
