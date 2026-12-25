import "fake-indexeddb/auto";
import {
  historyPanelElement,
  makeWrapper,
  routedHistoryElement,
  serverHistoryTaskLight,
  settledPoolHistoryPage,
  teamEditorPermission,
  USER_ID,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import {
  computerHistoryServer,
  heldReply,
  historyServer,
  onePage,
  row,
  tick,
  type HistoryServer,
  type Reply,
} from "@/lib/history-composition/test-support/history-on-screen";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  createContext,
  createElement,
  Profiler,
  useContext,
  useEffect,
  type ReactElement,
} from "react";
import type {
  ListTasksRequest,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  EpicsListPanel,
  PickerEpicsListPanel,
} from "@/components/epics/epics-list-panel";
import { SidebarTaskHistory } from "@/components/layout/shell/sidebar-task-history";
import { useTrayEpicsSource } from "@/hooks/tray/use-tray-epics-source";
import { observeOwnHistoryRecordChange } from "@/hooks/home/use-optimistic-activity-history-items";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import {
  completeLocalHistoryRead,
  preservedCloudLocalHistoryRow,
  settledComputerCloudPageAt16,
  settledPoolTailPageAt16,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import {
  HISTORY_SEARCH_DEBOUNCE_MS,
  parseHistorySearch,
} from "@/lib/history-search";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";

/** Past the activity layer's debounce. */
const AFTER_ACTIVITY_DEBOUNCE_MS = 1_000;

function twoPages(params: ListTasksRequest): Promise<ListTasksResponse> {
  return Promise.resolve(
    params.cursor === undefined
      ? settledPoolHistoryPage([row("listed")], true, "page-two")
      : settledPoolTailPageAt16([row("older")], {
          hasMore: false,
          nextCursor: undefined,
        }),
  );
}

function shortFirstPage(params: ListTasksRequest): Promise<ListTasksResponse> {
  return Promise.resolve(
    params.cursor === undefined
      ? settledPoolHistoryPage([row("top"), row("bottom")], true, "page-two")
      : settledPoolTailPageAt16([row("older")], {
          hasMore: false,
          nextCursor: undefined,
        }),
  );
}

/** As {@link shortFirstPage}, once a new task has pushed "bottom" off it. */
function newTaskOnTop(params: ListTasksRequest): Promise<ListTasksResponse> {
  return params.cursor === undefined
    ? Promise.resolve(
        settledPoolHistoryPage([row("new"), row("top")], true, "page-two"),
      )
    : shortFirstPage(params);
}

/** A computer's own page of `ids`, its cloud half as `cloudPage` says. */
function computerPage(
  ids: ReadonlyArray<string>,
  cloudPage: "settled" | "pending",
): ListTasksResponse {
  const page = settledComputerCloudPageAt16(
    ids.map(row),
    { hasMore: false, nextCursor: undefined },
    USER_ID,
  );
  if (page.completeness === undefined)
    throw new Error("A settled page states its completeness");
  return { ...page, completeness: { ...page.completeness, cloudPage } };
}

/**
 * A computer that answers local-first: its local half, without the cloud rows,
 * to an `initial` read, and `revalidated` to the read that waits for them.
 */
function localFirst(revalidated: Reply): Reply {
  return (params) =>
    params.localFirstPhase === "revalidate"
      ? revalidated(params)
      : Promise.resolve(computerPage([], "pending"));
}

const unavailable: Reply = () => Promise.reject(new Error("list unavailable"));

/** What the panel says instead of, or beside, its rows. */
function statements(): ReadonlyArray<string> {
  return [
    "epics-list-loading",
    "epics-list-filter-loading",
    "epics-list-error",
    "epics-list-unavailable",
    "epics-list-reduced-coverage",
    "epics-list-empty",
  ].filter((id) => screen.queryByTestId(id) !== null);
}

interface MountedPanel {
  readonly showPane: (visible: boolean) => void;
  readonly unmount: () => void;
}

async function mountPanel(
  server: HistoryServer,
  search: object,
): Promise<MountedPanel> {
  const panel = historyPanelElement(
    server.queryClient,
    server.binding,
    parseHistorySearch({ ...search }),
  );
  const inPane = (visible: boolean): ReactElement =>
    createElement(PaneVisibilityContext.Provider, { value: visible }, panel);
  const view = render(inPane(true));
  await server.settle();
  return {
    showPane: (visible) => view.rerender(inPane(visible)),
    unmount: view.unmount,
  };
}

function ownActivity(taskId: string): void {
  act(() => {
    observeOwnHistoryRecordChange(USER_ID, taskId, Date.now());
  });
}

function openMoreMenu(): void {
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), {
    key: "Enter",
  });
}

async function press(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name }));
  await tick(0);
}

async function startSelecting(): Promise<void> {
  openMoreMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Select tasks" }));
  await tick(0);
}

async function refreshByHand(server: HistoryServer): Promise<void> {
  if (screen.queryByTestId("epics-list-refresh") === null) openMoreMenu();
  fireEvent.click(screen.getByTestId("epics-list-refresh"));
  await server.settle();
}

async function showMore(): Promise<void> {
  fireEvent.click(screen.getByTestId("epics-list-show-more"));
  await tick(0);
}

function phoneSidebar(server: HistoryServer, shown: boolean): ReactElement {
  return routedHistoryElement(server.queryClient, server.binding, () =>
    createElement(SidebarTaskHistory, {
      onNavigate: () => undefined,
      shown,
      surface: "menu",
    }),
  );
}

/** The History panel in a pane, reporting each of its commits. */
function profiledPanel(
  server: HistoryServer,
  onRender: () => void,
): (visible: boolean) => ReactElement {
  const panel = historyPanelElement(
    server.queryClient,
    server.binding,
    parseHistorySearch({}),
  );
  return (visible) =>
    createElement(
      Profiler,
      { id: "history-panel", onRender },
      createElement(PaneVisibilityContext.Provider, { value: visible }, panel),
    );
}

describe("History reads its page while it is on screen", () => {
  // Panels save the page they list, which the next test would otherwise draw.
  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    setDesktopWindowOnScreen(true);
    await viewReplicaStore.evict({ kind: "identity-retired" });
  });

  it.each([
    {
      surface: "window",
      show: (_panel: MountedPanel, visible: boolean) =>
        setDesktopWindowOnScreen(visible),
    },
    {
      surface: "pane",
      show: (panel: MountedPanel, visible: boolean) => panel.showPane(visible),
    },
  ])(
    "reads nothing while its $surface is hidden, then once on show",
    async ({ show }) => {
      const server = await historyServer(onePage);
      const panel = await mountPanel(server, {});
      const before = server.reads().length;
      act(() => show(panel, false));
      ownActivity("listed");

      await tick(60_000);
      expect(server.reads()).toHaveLength(before);

      act(() => show(panel, true));
      await server.settle();
      expect(server.reads()).toHaveLength(before + 1);

      await tick(AFTER_ACTIVITY_DEBOUNCE_MS);
      expect(server.reads()).toHaveLength(before + 1);
    },
  );

  it("reads once per interval on screen, and not after it is hidden", async () => {
    const server = await historyServer(onePage);
    const panel = await mountPanel(server, {});
    const before = server.reads().length;

    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 2);

    act(() => panel.showPane(false));
    await tick(45_000);
    expect(server.reads()).toHaveLength(before + 2);
  });

  it("keeps a page just read when shown, and reads it at the next tick", async () => {
    const server = await historyServer(onePage);
    const panel = await mountPanel(server, {});
    const before = server.reads().length;

    act(() => panel.showPane(false));
    await tick(1_000);
    act(() => panel.showPane(true));
    await server.settle();
    expect(server.reads()).toHaveLength(before);

    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("makes one read per interval for two lists on the same page", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    await tick(5_000);
    await mountPanel(server, {});
    const before = server.reads().length;

    await tick(45_000);

    expect(server.reads()).toHaveLength(before + 3);
  });

  it("asks for the first page alone at a tick and keeps every loaded row", async () => {
    const server = await historyServer(twoPages);
    await mountPanel(server, {});
    await showMore();
    const before = server.reads().length;

    await tick(15_000);

    expect(
      server
        .reads()
        .slice(before)
        .map((read) => read.cursor),
    ).toEqual([undefined]);
    expect(screen.getByText("listed")).toBeTruthy();
    expect(screen.getByText("older")).toBeTruthy();
  });

  it.each([
    { pages: "one page", loadsSecondPage: false, readsPerChance: 1 },
    { pages: "a second page", loadsSecondPage: true, readsPerChance: 0 },
  ])(
    "reads an order that cannot keep pages only with nothing to lose: $pages",
    async ({ loadsSecondPage, readsPerChance }) => {
      const server = await historyServer(twoPages);
      const panel = await mountPanel(server, { historySort: "oldest" });
      if (loadsSecondPage) await showMore();
      const before = server.reads().length;

      act(() => panel.showPane(false));
      await tick(15_000);
      act(() => panel.showPane(true));
      await server.settle();
      expect(server.reads()).toHaveLength(before + readsPerChance);

      await tick(15_000);
      expect(server.reads()).toHaveLength(before + 2 * readsPerChance);
      expect(screen.queryByText("older") !== null).toBe(loadsSecondPage);
    },
  );

  it("states a failed read only when the person asked for it", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    const error = () => screen.queryByTestId("epics-list-error");

    server.serve(unavailable);
    const before = server.reads().length;
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
    expect(screen.getByText("listed")).toBeTruthy();
    expect(error()).toBeNull();

    await refreshByHand(server);
    expect(error()).not.toBeNull();

    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 3);
    expect(error()).not.toBeNull();

    server.serve(onePage);
    await tick(15_000);
    expect(error()).toBeNull();
    expect(screen.getByText("listed")).toBeTruthy();
  });

  it("does not retry a failed first load on the timer", async () => {
    const server = await historyServer(unavailable);
    await mountPanel(server, {});
    expect(screen.getByTestId("epics-list-error")).toBeTruthy();
    const before = server.reads().length;
    server.serve(onePage);

    await tick(45_000);
    expect(server.reads()).toHaveLength(before);

    await refreshByHand(server);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("holds the timer while tasks are being selected", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    await startSelecting();
    const before = server.reads().length;

    await tick(45_000);
    expect(server.reads()).toHaveLength(before);

    await press("Cancel");
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("leaves Select tasks enabled during a re-read", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    openMoreMenu();
    const held = heldReply(onePage);
    server.serve(held.reply);
    const before = server.reads().length;

    await tick(15_000);

    expect(server.reads()).toHaveLength(before + 1);
    expect(server.queryClient.isFetching()).toBe(1);
    expect(
      screen
        .getByRole("menuitem", { name: "Select tasks" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    await held.release();
  });

  it("keeps saying nothing matches while an empty filtered list is re-read", async () => {
    const nothing: Reply = () =>
      Promise.resolve(settledPoolHistoryPage([], false, undefined));
    const server = await historyServer(nothing);
    await mountPanel(server, { historyQuery: "absent" });
    expect(screen.getByTestId("epics-list-filtered-empty")).toBeTruthy();
    const held = heldReply(nothing);
    server.serve(held.reply);
    const before = server.reads().length;

    await tick(15_000);

    expect(server.reads()).toHaveLength(before + 1);
    expect(server.queryClient.isFetching()).toBe(1);
    expect(screen.getByTestId("epics-list-filtered-empty")).toBeTruthy();
    expect(screen.queryByTestId("epics-list-filter-loading")).toBeNull();
    await held.release();
  });

  it("lets a running Select all hold every task through a re-read", async () => {
    const server = await historyServer(shortFirstPage);
    await mountPanel(server, {});
    await startSelecting();
    // Selecting holds the timer, so a second list's read on show is the re-read.
    await tick(5_000);
    const reread = heldReply(newTaskOnTop);
    const cursorRead = heldReply(newTaskOnTop);
    server.serve((params) =>
      params.cursor === undefined
        ? reread.reply(params)
        : cursorRead.reply(params),
    );
    const before = server.reads().length;
    render(phoneSidebar(server, true));
    await tick(0);
    await press("Select all");
    expect(
      server
        .reads()
        .slice(before)
        .map((read) => read.cursor),
    ).toEqual([undefined, "page-two"]);

    await reread.release();
    await cursorRead.release();

    expect(screen.getByRole("button", { name: "Deselect all" })).toBeTruthy();
    for (const id of ["top", "bottom", "older"])
      expect(
        screen
          .getByRole("checkbox", { name: `Select ${id}` })
          .getAttribute("aria-checked"),
      ).toBe("true");
    expect(screen.queryByText("Some tasks couldn't be loaded")).toBeNull();
  });

  it("lands the rows of a Show more that a tick's read crosses", async () => {
    const server = await historyServer(shortFirstPage);
    await mountPanel(server, {});
    const reread = heldReply(newTaskOnTop);
    const cursorRead = heldReply(newTaskOnTop);
    server.serve((params) =>
      params.cursor === undefined
        ? reread.reply(params)
        : cursorRead.reply(params),
    );
    const before = server.reads().length;
    await tick(15_000);
    await showMore();
    expect(
      server
        .reads()
        .slice(before)
        .map((read) => read.cursor),
    ).toEqual([undefined, "page-two"]);

    await reread.release();
    await cursorRead.release();

    for (const id of ["top", "bottom", "older"])
      expect(screen.getByText(id)).toBeTruthy();
  });

  it("sends no tick while a cursor read is in flight", async () => {
    const server = await historyServer(shortFirstPage);
    await mountPanel(server, {});
    const cursorRead = heldReply(shortFirstPage);
    server.serve((params) =>
      params.cursor === undefined
        ? shortFirstPage(params)
        : cursorRead.reply(params),
    );
    await showMore();
    const before = server.reads().length;

    await tick(15_000);
    expect(server.reads()).toHaveLength(before);

    await cursorRead.release();
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it.each([
    { outcome: "lands", answer: "new rows" },
    { outcome: "fails", answer: "failure" },
  ])(
    "keeps the rows while a local-first computer's cloud half is read and $outcome",
    async ({ answer }) => {
      const server = await computerHistoryServer(() =>
        Promise.resolve(computerPage(["old"], "settled")),
      );
      await mountPanel(server, {});
      const cloudHalf = heldReply(
        answer === "failure"
          ? unavailable
          : () => Promise.resolve(computerPage(["newer"], "settled")),
      );
      server.serve(localFirst(cloudHalf.reply));
      const before = server.reads().length;

      await tick(15_000);
      expect(server.reads().length).toBeGreaterThan(before);
      expect(screen.getByText("old")).toBeTruthy();
      expect(statements()).toEqual([]);

      await cloudHalf.release();
      expect(
        screen.getByText(answer === "failure" ? "old" : "newer"),
      ).toBeTruthy();
      expect(statements()).toEqual([]);
    },
  );

  it("keeps the cloud rows when only the computer's local rows can be read", async () => {
    // A row shared with the person, which the computer cannot vouch for.
    const server = await historyServer(() =>
      Promise.resolve(
        settledPoolHistoryPage(
          [
            serverHistoryTaskLight("shared", null, teamEditorPermission()),
            row("own"),
          ],
          false,
          undefined,
        ),
      ),
    );
    await mountPanel(server, {});
    server.serveLocalHistory(() =>
      completeLocalHistoryRead(
        [],
        [preservedCloudLocalHistoryRow("orphan", "Orphan", 100, 1)],
        [],
      ),
    );
    server.serve(unavailable);
    const before = server.reads().length;

    await tick(15_000);
    await server.settle();

    expect(server.reads()).toHaveLength(before + 1);
    expect(screen.getByText("shared")).toBeTruthy();
    expect(statements()).toEqual([]);
  });

  it("keeps every loaded row for a list that mounts after a failed tick", async () => {
    const server = await historyServer(twoPages);
    await mountPanel(server, {});
    await showMore();
    server.serve(unavailable);
    await tick(15_000);
    await server.settle();
    server.serve(twoPages);
    const before = server.reads().length;

    render(phoneSidebar(server, true));
    await tick(2_900);

    expect(server.reads()).toHaveLength(before);
    expect(screen.getAllByText("listed")).toHaveLength(2);
    expect(screen.getAllByText("older")).toHaveLength(2);
  });

  it("states an asked Refresh's failure on its own search alone", async () => {
    const byQuery: Reply = (params) =>
      Promise.resolve(
        settledPoolHistoryPage(
          [row(params.filters?.query ?? "listed")],
          false,
          undefined,
        ),
      );
    const server = await historyServer(byQuery);
    const RouteSearch = createContext(parseHistorySearch({}));
    function Panel(): ReactElement {
      return createElement(EpicsListPanel, {
        variant: "page",
        className: undefined,
        onSelectEpic: null,
        onOpenItem: null,
        routeSearch: useContext(RouteSearch),
        historyNowMs: null,
        autoFocusSearch: false,
      });
    }
    const panel = routedHistoryElement(server.queryClient, server.binding, () =>
      createElement(Panel),
    );
    const searching = (query: string): ReactElement =>
      createElement(
        RouteSearch.Provider,
        { value: parseHistorySearch({ historyQuery: query }) },
        panel,
      );
    const view = render(searching(""));
    const search = async (query: string): Promise<void> => {
      view.rerender(searching(query));
      await tick(HISTORY_SEARCH_DEBOUNCE_MS);
      await tick(0);
    };
    // The tray keeps the unsearched page observed, as it does in the app.
    renderHook(() => useTrayEpicsSource(), {
      wrapper: makeWrapper(server.queryClient, server.binding),
    });
    await server.settle();
    await search("beta");
    await search("");
    const refresh = heldReply(unavailable);
    server.serve((params) =>
      params.filters?.query === undefined
        ? refresh.reply(params)
        : byQuery(params),
    );
    openMoreMenu();
    fireEvent.click(screen.getByTestId("epics-list-refresh"));
    await tick(0);
    await search("beta");

    await refresh.release();
    expect(screen.getByText("beta")).toBeTruthy();
    expect(screen.queryByTestId("epics-list-error")).toBeNull();

    await search("");
    expect(screen.getByTestId("epics-list-error")).toBeTruthy();
  });

  it("keeps a failed Refresh's error on screen while Retry runs", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    server.serve(unavailable);
    await refreshByHand(server);
    const error = () => screen.queryByTestId("epics-list-error");
    const retry = async (answer: Reply) => {
      const held = heldReply(answer);
      server.serve(held.reply);
      fireEvent.click(screen.getByTestId("epics-list-error-retry"));
      await tick(0);
      expect(error()).not.toBeNull();
      expect(
        screen.getByTestId("epics-list-refresh").getAttribute("aria-busy"),
      ).toBe("true");
      await held.release();
    };

    await retry(unavailable);
    expect(error()).not.toBeNull();

    await retry(onePage);
    expect(error()).toBeNull();
    expect(screen.getByText("listed")).toBeTruthy();
  });

  it("reads once as the split destination picker opens, and not again", async () => {
    const server = await historyServer(onePage);
    const picker = (): ReactElement =>
      routedHistoryElement(server.queryClient, server.binding, () =>
        createElement(PickerEpicsListPanel, {
          className: undefined,
          onSelectEpic: null,
          onOpenItem: null,
          historyNowMs: null,
          autoFocusSearch: false,
        }),
      );
    const first = render(picker());
    await server.settle();
    first.unmount();
    await tick(5_000);
    const before = server.reads().length;

    render(picker());
    await server.settle();
    expect(server.reads()).toHaveLength(before + 1);

    await tick(30_000);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("waits a whole interval after a tick whose read failed", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    server.serve(unavailable);
    await tick(5_000);
    render(phoneSidebar(server, true));
    await tick(0);
    await tick(10_000);
    const afterFirstTick = server.reads().length;

    await tick(14_900);
    expect(server.reads()).toHaveLength(afterFirstTick);

    await tick(100);
    expect(server.reads()).toHaveLength(afterFirstTick + 1);
  });

  it("attempts one read per interval for two lists on one page, failed ones too", async () => {
    const server = await historyServer(onePage);
    render(
      historyPanelElement(
        server.queryClient,
        server.binding,
        parseHistorySearch({}),
      ),
    );
    await tick(0);
    // Exactly half an interval apart, where neither list's own timer would find
    // the other's read fresh. Only flushes, so the clock does not drift.
    await tick(7_500);
    render(phoneSidebar(server, true));
    await tick(0);
    server.serve(unavailable);
    await tick(7_500);
    const before = server.reads().length;

    await tick(60_000);

    expect(server.reads()).toHaveLength(before + 4);
  });

  it("goes on reading for the second list once the first has gone", async () => {
    const server = await historyServer(onePage);
    const first = await mountPanel(server, {});
    await tick(5_000);
    render(phoneSidebar(server, true));
    await server.settle();
    first.unmount();
    const before = server.reads().length;

    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 2);
  });

  it.each([
    { answering: "the pool", serve: historyServer },
    { answering: "a computer", serve: computerHistoryServer },
  ])(
    "wakes no hidden list when $answering returns an unchanged page",
    async ({ serve }) => {
      // Clear of the minute boundary at which row times are drawn again.
      const unchanged: Reply = () =>
        Promise.resolve(
          settledPoolHistoryPage([row("listed")], false, undefined),
        );
      const server = await serve(unchanged);
      vi.setSystemTime(new Date(2026, 0, 5, 12, 0, 5));
      server.serveLocalHistory(() =>
        completeLocalHistoryRead(
          [],
          [preservedCloudLocalHistoryRow("orphan", "Orphan", 100, 1)],
          [],
        ),
      );
      const commits = { panel: 0, tray: 0 };
      // The hidden two mount first, as the tray does: before any page exists.
      const panel = profiledPanel(server, () => {
        commits.panel += 1;
      });
      render(panel(false));
      renderHook(
        () => {
          useTrayEpicsSource();
          useEffect(() => {
            commits.tray += 1;
          });
        },
        { wrapper: makeWrapper(server.queryClient, server.binding) },
      );
      render(phoneSidebar(server, true));
      await server.settle();
      // The first re-read may still settle what mounting left owing.
      await tick(15_000);
      await server.settle();
      const before = { ...commits };
      const reads = server.reads().length;

      await tick(15_000);
      await server.settle();

      expect(server.reads()).toHaveLength(reads + 1);
      expect(commits).toEqual(before);
    },
  );

  it("leaves a hidden History asleep after a Refresh the person asked for", async () => {
    const server = await historyServer(onePage);
    vi.setSystemTime(new Date(2026, 0, 5, 12, 0, 5));
    let commits = 0;
    const panel = profiledPanel(server, () => {
      commits += 1;
    });
    const view = render(panel(true));
    await server.settle();
    await refreshByHand(server);
    view.rerender(panel(false));
    render(phoneSidebar(server, true));
    await server.settle();
    await tick(15_000);
    await server.settle();
    const before = commits;
    const reads = server.reads().length;

    await tick(15_000);
    await server.settle();

    expect(server.reads()).toHaveLength(reads + 1);
    expect(commits).toBe(before);
  });

  it("reads nothing for the phone sidebar until it is shown", async () => {
    const server = await historyServer(onePage);
    const view = render(phoneSidebar(server, false));
    await server.settle();
    const before = server.reads().length;

    await tick(30_000);
    expect(server.reads()).toHaveLength(before);

    view.rerender(phoneSidebar(server, true));
    await server.settle();
    expect(server.reads()).toHaveLength(before + 1);
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 2);
  });

  it("reads a list the person turns back to, without waiting for a tick", async () => {
    const server = await historyServer(onePage);
    render(phoneSidebar(server, true));
    await server.settle();
    const search = async (query: string): Promise<void> => {
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: query },
      });
      await tick(HISTORY_SEARCH_DEBOUNCE_MS);
      await server.settle();
    };
    await search("listed");
    await tick(5_000);
    const before = server.reads().length;

    await search("");

    expect(
      server
        .reads()
        .slice(before)
        .map((read) => read.filters?.query),
    ).toEqual([undefined]);
  });
});
