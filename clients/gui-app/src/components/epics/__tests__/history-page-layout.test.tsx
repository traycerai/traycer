/**
 * History's wide page end to end: the real `<EpicsListPanel>` with the real
 * search store, and only the host boundaries faked. jsdom evaluates no
 * container query, so the sidebar and the narrow row are both in the document.
 */
import "./stub-sweep-dialog-host-hooks";
import {
  computer,
  historyFilterSources,
  resetHistoryFilterSources,
} from "./history-filter-sources";
import { startSelectingTasks } from "./history-more-menu";

import type { ListTasksCompleteness } from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatSearchMessageHitsStatus } from "@/hooks/chats/use-chat-search-message-hits";

// The in-progress lift backfills running tasks through a host runtime this
// suite does not mount. Nothing is running here.
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContexts: () => ({
    tasksById: new Map(),
    localHomedTaskIds: new Set<string>(),
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
    refetchBatches: [],
  }),
}));

vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: () => ({
    data: { epics: {}, chats: {} },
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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import {
  EpicsListPanel,
  PickerEpicsListPanel,
} from "@/components/epics/epics-list-panel";
import { HistorySurface } from "@/components/epics/history-surface";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  HistoryFacets,
  UseHistoryQueryParams,
} from "@/hooks/home/use-history-query";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
  type HistorySearchState,
} from "@/lib/history-search";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

const testState = vi.hoisted(() => ({
  items: [] as HistoryItem[],
  hostId: "host-test" as string | null,
  facets: null as HistoryFacets | null,
  completeness: null as ListTasksCompleteness | null,
  createdSortAvailable: true,
  isFetching: false,
  refetch: vi.fn<() => Promise<void>>(),
  hits: { kind: "absent" } as ChatSearchMessageHitsStatus,
  /** Use the real message-hits hook instead of `hits`. */
  realHits: false,
  chatSearchClient: null as {
    readonly getActiveHostId: () => string;
    readonly onChange: () => () => void;
  } | null,
  hostEntry: null as HostDirectoryEntry | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => testState.chatSearchClient,
}));

vi.mock(
  "@/hooks/chats/use-chat-search-message-hits",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/chats/use-chat-search-message-hits")
      >();
    return {
      useChatSearchMessageHits: (
        args: Parameters<typeof actual.useChatSearchMessageHits>[0],
      ): ChatSearchMessageHitsStatus => {
        const real = actual.useChatSearchMessageHits(args);
        return testState.realHits ? real : testState.hits;
      },
    };
  },
);

vi.mock("@/hooks/chats/use-chat-search-tasks", () => ({
  useChatSearchTasks: () => new Map(),
}));

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => testState.hostEntry,
}));

vi.mock("@/hooks/home/use-history-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/home/use-history-query")>()),
  useHistoryQuery: (params: UseHistoryQueryParams) => ({
    data: {
      items: testState.items,
      availableRepos: [],
      availableWorkspaces: [],
      totalCount: testState.items.length,
      facets: testState.facets,
      worktreesByEpicId: new Map(),
      completeness: testState.completeness,
      chatHostFilterUnsupported: false,
      filterUnsupported: null,
      hostRequiresCloudToList: false,
    },
    sort: params.search.sort,
    createdSortAvailable: testState.createdSortAvailable,
    isPending: false,
    isFetching: testState.isFetching,
    cloudPagePending: false,
    isCountPending: false,
    error: null,
    hostId: testState.hostId,
    refetch: testState.refetch,
    refetchOnScreen: () => Promise.resolve(),
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
  }),
}));

vi.mock("@/hooks/epic/use-epic-batch-delete-mutation", () => {
  const nothingInFlight = (): boolean => false;
  return {
    useEpicBatchDelete: () => ({ isPending: false, mutate: vi.fn() }),
    usePendingDeleteEpicIds: () => new Set<string>(),
    useIsEpicDeleteInFlight: nothingInFlight,
    useEpicDeleteInFlightReader: () => nothingInFlight,
    useEpicDeleteRequestUserId: () => () => "user-test",
    useEpicDeleteDestination: () => () => ({
      kind: "direct",
      hostId: "host-test",
    }),
  };
});

vi.mock("@/hooks/epic/use-task-delete-worktree-candidates-query", () => ({
  useTaskDeleteWorktreeCandidates: () => ({
    candidates: [],
    isError: false,
    isFetching: false,
  }),
}));

vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({ isPending: false, mutate: vi.fn() }),
}));

vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  useEpicSetPinned: () => ({ mutate: vi.fn() }),
  usePendingSetPinnedEpicIds: () => new Set<string>(),
}));

vi.mock("@/hooks/epic/use-epic-pin-local-home-support", () => ({
  useHistoryRowLocalHomePinSupported: () => false,
}));

vi.mock("@/hooks/epic/use-epic-activity-status", () => ({
  useEpicActivityStatus: (): "idle" => "idle",
}));

const stubHostClient = {
  getActiveHostId: () => "host-test",
  onChange: () => () => {},
};

const WORK_LAPTOP = computer("host-test", "Work laptop");

function historyItem(overrides: Partial<HistoryItem>): HistoryItem {
  return {
    listedByPeerId: "host-test",
    id: "history-epic-1",
    epicId: "epic-from-history",
    taskType: "epic",
    title: "Open from landing",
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
    ...overrides,
  };
}

function messageMatch(chatId: string): ChatSearchMessageMatch {
  return {
    epicId: "epic-from-history",
    ownerUserId: "user-1",
    chatId,
    title: `Chat ${chatId}`,
    lifecycleState: "active",
    updatedAt: 1_700_000_000_000,
    mark: null,
    matchCount: 1,
    best: {
      messageId: `${chatId}-m1`,
      tier: "assistant",
      createdAt: 1_700_000_000_000,
      interAgent: false,
      truncated: false,
      snippet: { text: "a matching line", highlights: [] },
    },
    messages: [],
  };
}

const HITS: ChatSearchMessageHitsStatus = {
  kind: "ready",
  results: {
    chatMatches: [],
    messageMatches: [messageMatch("chat-hit")],
    chatNextCursor: null,
    messageNextCursor: null,
  },
  expansionBase: {
    query: "matching",
    scope: { kind: "all-accessible-tasks" },
    tiers: null,
    roleFilter: "any",
    dateRange: null,
    harness: null,
    mode: "ranked",
  },
  requestKey: "matching",
  showMoreChats: () => {},
  showMoreMessages: () => {},
  loadingMore: false,
  loadMoreError: null,
  recheck: null,
};

function setSearch(patch: Partial<HistorySearchState>): void {
  useHistorySearchStore.setState({
    search: { ...DEFAULT_HISTORY_SEARCH, ...patch },
  });
}

const search = (): HistorySearchState =>
  useHistorySearchStore.getState().search;

/** A query long enough to be searched, and a client to search it with. */
function seedMessageSearch(): void {
  testState.chatSearchClient = stubHostClient;
  testState.hits = HITS;
  setSearch({ query: "matching" });
}

function RootOutlet(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Outlet />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderAt(component: () => ReactNode): void {
  const rootRoute = createRootRoute({ component: () => <RootOutlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

/** History with its search in the store, as the dialog has it. */
async function renderPage(): Promise<void> {
  renderAt(() => (
    <EpicsListPanel
      variant="page"
      className={undefined}
      onSelectEpic={null}
      onOpenItem={null}
      routeSearch={null}
      historyNowMs={null}
      autoFocusSearch={false}
    />
  ));
  await screen.findByRole("searchbox");
}

/** The `/epics` page, whose search lives in the URL. */
async function renderRoute() {
  const rootRoute = createRootRoute({ component: () => <RootOutlet /> });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    component: Outlet,
  });
  const indexRoute = createRoute({
    getParentRoute: () => historyRoute,
    path: "/",
    validateSearch: (raw) => historySearchParamsSchema.parse(raw),
    component: () => <HistorySurface />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([historyRoute.addChildren([indexRoute])]),
    history: createMemoryHistory({ initialEntries: ["/epics"] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByRole("searchbox");
  return router;
}

/** The History dialog: the real frame and its Escape handling. */
async function renderDialog(onClose: () => void): Promise<void> {
  renderAt(() => (
    <DialogPrimitive.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SystemTabModalSurface
        active={{ kind: "history", section: null }}
        editingTheme={false}
        onPromote={null}
        onClose={onClose}
      />
    </DialogPrimitive.Root>
  ));
  await screen.findByRole("searchbox");
}

const sidebar = () => screen.getByRole("complementary", { name: "Filters" });
const sidebarRow = (name: string) =>
  within(sidebar()).getByRole("button", { name });
const isOn = (name: string) =>
  sidebarRow(name).getAttribute("aria-pressed") === "true";
const chipNames = () => {
  const list = screen.queryByRole("list", { name: "Filters on" });
  return list === null
    ? []
    : within(list)
        .getAllByRole("listitem")
        .map((chip) => chip.textContent);
};
const filtersButton = () =>
  screen.getByRole("button", { name: /^Filters(, \d+ on)?$/ });
const searchBox = () => screen.getByRole<HTMLInputElement>("searchbox");
const type = (value: string) =>
  fireEvent.change(searchBox(), { target: { value } });

beforeEach(() => {
  window.localStorage.clear();
  resetHistoryFilterSources();
  historyFilterSources.labelNames = ["Review", "Ops"];
  historyFilterSources.directory = [WORK_LAPTOP];
  testState.items = [historyItem({})];
  testState.hostId = "host-test";
  testState.facets = {
    repos: [],
    workspaces: [],
    ownershipScopes: [],
    chatHosts: [{ hostId: "host-test", count: 2 }],
  };
  testState.completeness = null;
  testState.createdSortAvailable = true;
  testState.isFetching = false;
  testState.refetch.mockReset();
  testState.refetch.mockResolvedValue(undefined);
  testState.hits = { kind: "absent" };
  testState.realHits = false;
  testState.chatSearchClient = null;
  testState.hostEntry = null;
  queryClient.clear();
  __resetTabNavigationControllerForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  setSearch({});
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  restoreWindowWidth();
});

describe("History sidebar", () => {
  it.each([
    { row: "Review", on: { labelNames: ["Review"] }, off: { labelNames: [] } },
    {
      row: "Mine",
      on: { ownershipScopes: ["mine"] },
      off: { ownershipScopes: [] },
    },
    {
      row: "Work laptop",
      on: { chatHosts: ["host-test"] },
      off: { chatHosts: [] },
    },
  ])(
    "turns $row on with one click and off with the next",
    async ({ row, on, off }) => {
      await renderPage();
      expect(isOn(row)).toBe(false);

      fireEvent.click(sidebarRow(row));
      expect(search()).toMatchObject(on);
      expect(isOn(row)).toBe(true);

      fireEvent.click(sidebarRow(row));
      expect(search()).toMatchObject(off);
      expect(isOn(row)).toBe(false);
    },
  );

  it("shows Factories as one of three views, with no chip and no count", async () => {
    await renderPage();
    expect(isOn("All")).toBe(true);

    fireEvent.click(sidebarRow("Factories"));
    fireEvent.click(sidebarRow("Factories"));

    expect(search().taskKinds).toEqual(["factory"]);
    expect(isOn("Factories")).toBe(true);
    expect(isOn("All")).toBe(false);
    expect(chipNames()).toEqual([]);
    expect(filtersButton().getAttribute("aria-label")).toBe("Filters");

    fireEvent.click(sidebarRow("All"));
    expect(search().taskKinds).toEqual([]);
  });

  it("agrees with the chips and the search through clicks, a removed chip and Clear filters", async () => {
    setSearch({
      query: "land",
      sort: "title-asc",
      sortExplicit: true,
      taskKinds: ["factory"],
    });
    await renderPage();

    fireEvent.click(sidebarRow("Review"));
    fireEvent.click(sidebarRow("Ops"));
    fireEvent.click(
      within(
        within(sidebar()).getByRole("group", { name: "Match Labels" }),
      ).getByRole("button", { name: "All" }),
    );
    fireEvent.click(sidebarRow("Mine"));

    expect(chipNames()).toEqual(["Ops", "Review", "Mine"]);
    expect(filtersButton().getAttribute("aria-label")).toBe("Filters, 3 on");

    fireEvent.click(screen.getByRole("button", { name: "Remove Review" }));

    expect(search().labelNames).toEqual(["Ops"]);
    expect(isOn("Review")).toBe(false);
    expect(chipNames()).toEqual(["Ops", "Mine"]);
    expect(filtersButton().getAttribute("aria-label")).toBe("Filters, 2 on");

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));

    expect(search()).toMatchObject({
      labelNames: [],
      labelMode: "any",
      ownershipScopes: [],
      query: "land",
      sort: "title-asc",
      taskKinds: ["factory"],
    });
    expect(chipNames()).toEqual([]);
    expect(isOn("Ops")).toBe(false);
    expect(isOn("Mine")).toBe(false);
    expect(filtersButton().getAttribute("aria-label")).toBe("Filters");
  });

  it("writes the /epics URL, and follows it back and forward", async () => {
    const router = await renderRoute();

    fireEvent.click(sidebarRow("Mine"));
    await waitFor(() => expect(isOn("Mine")).toBe(true));
    expect(router.state.location.search).toMatchObject({
      historyOwnership: ["mine"],
    });

    act(() => {
      router.history.push("/epics?historyLabels=%5B%22Ops%22%5D");
    });
    await waitFor(() => expect(chipNames()).toEqual(["Ops"]));
    expect(isOn("Ops")).toBe(true);
    expect(isOn("Mine")).toBe(false);

    act(() => router.history.back());
    await waitFor(() => expect(chipNames()).toEqual(["Mine"]));
    expect(isOn("Mine")).toBe(true);
    expect(isOn("Ops")).toBe(false);

    act(() => router.history.forward());
    await waitFor(() => expect(chipNames()).toEqual(["Ops"]));
    expect(isOn("Ops")).toBe(true);
  });
});

describe("History sort", () => {
  const sortButton = (name: string) => screen.getByRole("button", { name });

  async function offeredSorts(current: string): Promise<(string | null)[]> {
    fireEvent.keyDown(sortButton(current), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    const names = within(menu)
      .getAllByRole("menuitemradio")
      .map((item) => item.textContent);
    fireEvent.keyDown(menu, { key: "Escape" });
    return names;
  }

  it("sorts typing by relevance, and offers it only while there is search text", async () => {
    await renderPage();
    expect(await offeredSorts("Most recent")).not.toContain("Relevance");

    type("land");
    expect(search().sort).toBe("relevance");
    expect(await offeredSorts("Relevance")).toContain("Relevance");

    type("");
    expect(search().sort).toBe("recent");
    expect(sortButton("Most recent")).toBeTruthy();
  });

  it("drops a picked Relevance when the box is emptied, and then sorts the next search again", async () => {
    setSearch({ query: "land", sort: "relevance", sortExplicit: true });
    await renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

    expect(search()).toMatchObject({
      query: "",
      sort: "recent",
      sortExplicit: false,
    });
  });

  it.each([true, false])(
    "offers Newest created only where the computer can order by it (%s)",
    async (available) => {
      testState.createdSortAvailable = available;
      await renderPage();

      expect(
        (await offeredSorts("Most recent")).includes("Newest created"),
      ).toBe(available);
    },
  );
});

describe("History empty and partial lists", () => {
  it.each([
    {
      name: "filters",
      seed: { ownershipScopes: ["mine" as const] },
      title: "No tasks match these filters",
      action: "Clear filters",
      after: { ownershipScopes: [] },
    },
    {
      name: "a search",
      seed: { query: "zzz" },
      title: "No tasks match this search",
      action: "Clear search",
      after: { query: "" },
    },
    {
      name: "a search with filters",
      seed: { query: "zzz", ownershipScopes: ["mine" as const] },
      title: "No tasks match this search with these filters",
      action: "Clear filters",
      after: { query: "zzz", ownershipScopes: [] },
    },
    {
      name: "only the Factories view",
      seed: { taskKinds: ["factory" as const] },
      title: "No factories yet",
      action: "Show all",
      after: { taskKinds: [] },
    },
  ])(
    "names $name as the reason and undoes it",
    async ({ seed, title, action, after }) => {
      testState.items = [];
      setSearch(seed);
      await renderPage();
      const empty = screen.getByTestId("epics-list-filtered-empty");
      expect(within(empty).getByRole("status").textContent).toBe(title);

      fireEvent.click(within(empty).getByRole("button", { name: action }));

      expect(search()).toMatchObject(after);
      expect(document.activeElement).toBe(searchBox());
    },
  );

  it("offers nothing to undo when there are no tasks at all", async () => {
    testState.items = [];
    await renderPage();

    const empty = screen.getByTestId("epics-list-empty");
    expect(empty.textContent).toBe("No tasks yetTasks you start show up here.");
    expect(within(empty).queryByRole("button")).toBeNull();
  });

  it("retries a list that may be missing tasks", async () => {
    testState.completeness = {
      cloudPage: "unavailable",
      facets: "partial",
      localRows: "present",
      sort: "loaded-union",
    };
    await renderPage();
    expect(screen.getByTestId("epics-list-reduced-coverage").textContent).toBe(
      "Some tasks may be missing from this list.",
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await Promise.resolve();
    });

    expect(testState.refetch).toHaveBeenCalledTimes(1);
    expect(historyFilterSources.refetchFacets).toHaveBeenCalledTimes(1);
  });

  it("shows a Retry under way without taking the button away", async () => {
    testState.isFetching = true;
    testState.completeness = {
      cloudPage: "unavailable",
      facets: "partial",
      localRows: "present",
      sort: "loaded-union",
    };
    await renderPage();

    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.hasAttribute("disabled")).toBe(false);
  });

  it("offers no Retry where a retry cannot help", async () => {
    testState.completeness = {
      cloudPage: "settled",
      facets: "partial",
      localRows: "suppressed-unprovable-filter",
      sort: "server",
    };
    await renderPage();

    expect(screen.getByTestId("epics-list-reduced-coverage").textContent).toBe(
      "Some tasks may be missing from this list.",
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("undoes the filters on the phone without raising its keyboard", async () => {
    testState.items = [];
    setSearch({ query: "zzz", ownershipScopes: ["mine"] });
    setWindowWidth(PHONE_WIDTH);
    await renderPage();
    const empty = await screen.findByTestId("epics-list-filtered-empty");

    fireEvent.click(
      within(empty).getByRole("button", { name: "Clear filters" }),
    );

    expect(search()).toMatchObject({ query: "zzz", ownershipScopes: [] });
    expect(document.activeElement).not.toBe(searchBox());
  });

  it("keeps the plain line with no button in the picker", async () => {
    testState.items = [];
    renderAt(() => (
      <PickerEpicsListPanel
        className={undefined}
        onSelectEpic={null}
        onOpenItem={null}
        historyNowMs={null}
        autoFocusSearch={false}
      />
    ));
    fireEvent.change(await screen.findByRole("searchbox"), {
      target: { value: "zzz" },
    });

    const empty = await screen.findByTestId("epics-list-filtered-empty");
    expect(empty.textContent).toBe("No tasks match these filters.");
    expect(within(empty).queryByRole("button")).toBeNull();
  });
});

describe("History message section", () => {
  it.each([
    { name: "a filter", seed: { labelNames: ["Review"] }, says: true },
    { name: "only search text", seed: {}, says: false },
    {
      name: "only the Factories view",
      seed: { taskKinds: ["factory" as const] },
      says: false,
    },
  ])(
    "names the computer, and says filters don't apply with $name: $says",
    async ({ seed, says }) => {
      seedMessageSearch();
      setSearch({ query: "matching", ...seed });
      testState.hostEntry = WORK_LAPTOP;
      await renderPage();

      expect(screen.getByRole("region", { name: /^Messages on/ })).toBeTruthy();
      expect(
        screen.getByRole("heading", { name: /^Messages on/ }).textContent,
      ).toBe(
        says
          ? "Messages on Work laptop · filters don't apply to messages"
          : "Messages on Work laptop",
      );
    },
  );

  it("walks tasks, then message results, and returns to the search box", async () => {
    seedMessageSearch();
    await renderPage();
    const task = screen.getByRole("link", {
      name: "Open task Open from landing",
    });
    const hit = screen.getByRole("button", { name: /Chat chat-hit/ });
    searchBox().focus();

    fireEvent.keyDown(searchBox(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(task);
    fireEvent.keyDown(task, { key: "ArrowDown" });
    expect(document.activeElement).toBe(hit);
    fireEvent.keyDown(hit, { key: "ArrowUp" });
    expect(document.activeElement).toBe(task);
    fireEvent.keyDown(task, { key: "ArrowUp" });
    expect(document.activeElement).toBe(searchBox());
  });

  it("shows one Connect a computer where hits would be, and the cloud's titles still show", async () => {
    vi.useFakeTimers();
    try {
      mountTestSelectionAuthority({ hosts: [] });
      testState.realHits = true;
      testState.hostId = null;
      testState.items = [historyItem({ title: "Cloud-listed task" })];
      testState.chatSearchClient = stubHostClient;
      setSearch({ query: "matching" });
      renderAt(() => (
        <EpicsListPanel
          variant="page"
          className={undefined}
          onSelectEpic={null}
          onOpenItem={null}
          routeSearch={null}
          historyNowMs={null}
          autoFocusSearch={false}
        />
      ));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(
        screen.getAllByTestId("history-message-hits-computer-needed"),
      ).toHaveLength(1);
      expect(screen.getByText("Cloud-listed task")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("History keyboard", () => {
  it("moves focus along the chips as Enter removes them, then to the search box", async () => {
    const user = userEvent.setup();
    setSearch({ labelNames: ["Review", "Ops"], ownershipScopes: ["mine"] });
    await renderPage();
    const remove = (name: string) =>
      screen.getByRole("button", { name: `Remove ${name}` });
    act(() => remove("Ops").focus());

    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(remove("Review"));
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(remove("Mine"));
    await user.keyboard("{Enter}");

    expect(document.activeElement).toBe(searchBox());
    expect(chipNames()).toEqual([]);
  });

  it("opens the same sections from Filters, and Escape and × give focus back", async () => {
    const user = userEvent.setup();
    await renderPage();
    const headings = (within_: HTMLElement) =>
      within(within_)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent);
    const inSidebar = headings(sidebar());
    const button = filtersButton();

    await user.click(button);
    const drawer = screen.getByRole("dialog", { name: "Filters" });
    expect(headings(drawer)).toEqual(inSidebar);
    await user.click(within(drawer).getByRole("button", { name: "Mine" }));
    expect(search().ownershipScopes).toEqual(["mine"]);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));

    await user.click(button);
    await user.click(screen.getByRole("button", { name: "Close filters" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("in the dialog, Escape clears the query first and closes it next", async () => {
    const user = userEvent.setup();
    seedMessageSearch();
    const onClose = vi.fn<() => void>();
    await renderDialog(onClose);
    act(() => searchBox().focus());

    await user.keyboard("{Escape}");

    expect(search().query).toBe("");
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  it("in the dialog's selection mode, Escape closes and leaves the query alone", async () => {
    const user = userEvent.setup();
    seedMessageSearch();
    const onClose = vi.fn<() => void>();
    await renderDialog(onClose);
    await startSelectingTasks();
    act(() => searchBox().focus());

    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalled();
    expect(search().query).toBe("matching");
  });
});
