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
  committed,
  computerHistoryServer,
  heldReply,
  historyServer,
  historyServerWithFacetOmission,
  historyServerWithAppRetries,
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
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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
  incompleteLocalHistoryRead,
  preservedCloudLocalHistoryRow,
  settledComputerCloudPageAt16,
  settledPoolTailPageAt16,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import {
  HISTORY_SEARCH_DEBOUNCE_MS,
  parseHistorySearch,
} from "@/lib/history-search";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import {
  historyReplicaAddress,
  historyReplicaService,
} from "@/lib/view-replica/history-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import {
  hasInFlightCloudEpicTasksNextPage,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";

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

/** Ticks to times counted from now: waiting for a read moves the clock. */
function clockFromNow(): (ms: number) => Promise<void> {
  const start = Date.now();
  return (ms) => tick(start + ms - Date.now());
}

/** A promise the test resolves when it calls `open`. */
function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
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

function pickerPanel(server: HistoryServer): ReactElement {
  return routedHistoryElement(server.queryClient, server.binding, () =>
    createElement(PickerEpicsListPanel, {
      className: undefined,
      onSelectEpic: null,
      onOpenItem: null,
      historyNowMs: null,
      autoFocusSearch: false,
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
    // This shared fixture negotiates epic.listTasks@1.11, so the tick keeps
    // the full legacy response shape on this host.
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 2);
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");

    act(() => panel.showPane(false));
    await tick(45_000);
    expect(server.reads()).toHaveLength(before + 2);
  });

  it("omits facets on a negotiated 1.13 tick, preserves cached counts, and updates visible rows", async () => {
    const server = await historyServerWithFacetOmission((params) => {
      const page = settledPoolHistoryPage(
        [row(params.omitFacets === "all" ? "refreshed" : "listed")],
        false,
        undefined,
      );
      if (params.omitFacets !== "all") return Promise.resolve(page);
      const { facets: _facets, ...rowsOnly } = page;
      return Promise.resolve(rowsOnly);
    });
    await mountPanel(server, {});
    expect(screen.getByText("listed")).toBeTruthy();
    const prior = server.queryClient.getQueryData<ListTasksResponse>(
      cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    );
    expect(prior?.facets).toBeDefined();

    await tick(15_000);
    await server.settle();

    expect(server.reads().at(-1)).toEqual(
      expect.objectContaining({ omitFacets: "all" }),
    );
    expect(screen.getByText("refreshed")).toBeTruthy();
    expect(screen.queryByText("listed")).toBeNull();
    expect(
      server.queryClient.getQueryData<ListTasksResponse>(
        cloudEpicTasksQueryKey(POOL_HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
      )?.facets,
    ).toEqual(prior?.facets);
  });

  it("replaces a rows-only sidebar tick with a full read when opening filters", async () => {
    const server = await historyServerWithFacetOmission(onePage);
    render(phoneSidebar(server, true));
    await server.settle();
    const rowsTick = heldReply(() =>
      Promise.resolve(settledPoolHistoryPage([row("stale")], false, undefined)),
    );
    const full = heldReply(() =>
      Promise.resolve(settledPoolHistoryPage([row("fresh")], false, undefined)),
    );
    server.serve((params) =>
      params.omitFacets === "all" ? rowsTick.reply(params) : full.reply(params),
    );
    const before = server.reads().length;

    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
    expect(server.reads().at(-1)).toEqual(
      expect.objectContaining({ omitFacets: "all" }),
    );
    fireEvent.click(screen.getByTestId("sidebar-task-history-filter"));
    await committed(() => expect(server.reads()).toHaveLength(before + 2));
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    await full.release(server.expectIdle);
    await rowsTick.release(server.expectIdle);
    expect(screen.getByText("fresh")).toBeTruthy();
    expect(screen.queryByText("stale")).toBeNull();
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 3);
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
  });

  it("uses a full tick for a chat host filter at 1.13", async () => {
    const server = await historyServerWithFacetOmission(onePage);
    await mountPanel(server, { historyChatHosts: ["studio"] });
    const before = server.reads().length;
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
    expect(server.reads().at(-1)?.filters?.chatHostIds).toEqual(["studio"]);
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    await server.settle();
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 2);
    expect(server.reads().at(-1)?.filters?.chatHostIds).toEqual(["studio"]);
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
  });

  it("defers a sidebar facet refresh while History holds selection", async () => {
    const server = await historyServerWithFacetOmission(onePage);
    await mountPanel(server, {});
    render(phoneSidebar(server, true));
    await server.settle();
    server.serve((params) =>
      Promise.resolve(
        params.omitFacets === "all"
          ? settledPoolHistoryPage([row("rows-only")], false, undefined)
          : settledPoolHistoryPage([row("full")], false, undefined),
      ),
    );
    await tick(15_000);
    await server.settle();
    expect(screen.getAllByText("rows-only").length).toBeGreaterThan(0);

    await startSelecting();
    const before = server.reads().length;
    fireEvent.click(screen.getByTestId("sidebar-task-history-filter"));
    await committed(() =>
      expect(screen.getByTestId("sidebar-task-history-filters")).toBeTruthy(),
    );
    expect(server.reads()).toHaveLength(before);
    expect(screen.getAllByText("rows-only").length).toBeGreaterThan(0);

    fireEvent.keyDown(document, { key: "Escape" });
    await committed(() =>
      expect(screen.queryByTestId("sidebar-task-history-filters")).toBeNull(),
    );
    await press("Cancel");
    await committed(() => expect(server.reads()).toHaveLength(before + 1));
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    await server.settle();
    expect(screen.getAllByText("full").length).toBeGreaterThan(0);
  });

  it("keeps a renewed selection when a deferred reply lands and reads again on release", async () => {
    const server = await historyServerWithFacetOmission(onePage);
    await mountPanel(server, {});
    render(phoneSidebar(server, true));
    await server.settle();
    await startSelecting();
    const deferred = heldReply(() =>
      Promise.resolve(
        settledPoolHistoryPage([row("replacement")], false, undefined),
      ),
    );
    server.serve(deferred.reply);
    fireEvent.click(screen.getByTestId("sidebar-task-history-filter"));
    await committed(() =>
      expect(screen.getByTestId("sidebar-task-history-filters")).toBeTruthy(),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    await committed(() =>
      expect(screen.queryByTestId("sidebar-task-history-filters")).toBeNull(),
    );
    await press("Cancel");
    await committed(() => expect(server.queryClient.isFetching()).toBe(1));
    await startSelecting();
    await press("Select all");
    expect(document.body.textContent).toContain("1 selected");
    await deferred.release(server.expectIdle);
    expect(document.body.textContent).toContain("1 selected");
    expect(screen.queryAllByText("replacement")).toHaveLength(0);
    expect(screen.getAllByText("listed").length).toBeGreaterThan(0);

    const beforeRelease = server.reads().length;
    server.serve(() =>
      Promise.resolve(
        settledPoolHistoryPage([row("released")], false, undefined),
      ),
    );
    await press("Cancel");
    await committed(() =>
      expect(screen.getAllByText("released").length).toBeGreaterThan(0),
    );
    expect(server.reads()).toHaveLength(beforeRelease + 1);
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
  });

  it("opens picker filters with full counts after a rows-only tick", async () => {
    const server = await historyServerWithFacetOmission(onePage);
    const panel = await mountPanel(server, {});
    const beforeTick = server.reads().length;
    server.serve((params) => {
      const page = settledPoolHistoryPage(
        [row("alice"), row("bob")],
        false,
        undefined,
      );
      if (params.omitFacets === "all") {
        const { facets: _facets, ...rowsOnly } = page;
        return Promise.resolve(rowsOnly);
      }
      return Promise.resolve(page);
    });
    await tick(15_000);
    await server.settle();
    expect(server.reads()).toHaveLength(beforeTick + 1);
    expect(server.reads().at(-1)).toHaveProperty("omitFacets", "all");
    panel.unmount();

    const beforePicker = server.reads().length;
    render(pickerPanel(server));
    await committed(() =>
      expect(server.reads()).toHaveLength(beforePicker + 1),
    );
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    await server.settle();
    const beforeFilter = server.reads().length;
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await committed(() =>
      expect(screen.getByTestId("epics-filter-popover").textContent).toContain(
        "Mine2",
      ),
    );
    expect(server.reads()).toHaveLength(beforeFilter);
  });

  it("keeps the full picker rows when its request beats a pending 1.13 tick", async () => {
    const server = await historyServerWithFacetOmission(onePage);
    await mountPanel(server, {});
    const rowsTick = heldReply(() =>
      Promise.resolve(
        settledPoolHistoryPage([row("late-rows")], false, undefined),
      ),
    );
    const fullPickerRead = heldReply(() =>
      Promise.resolve(
        settledPoolHistoryPage([row("picker-rows")], false, undefined),
      ),
    );
    server.serve((params) =>
      params.omitFacets === "all"
        ? rowsTick.reply(params)
        : fullPickerRead.reply(params),
    );
    const beforeTick = server.reads().length;
    await tick(15_000);
    expect(server.reads()).toHaveLength(beforeTick + 1);
    render(pickerPanel(server));
    await committed(() => expect(server.reads()).toHaveLength(beforeTick + 2));
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    await fullPickerRead.release(server.expectIdle);
    expect(screen.getAllByText("picker-rows").length).toBeGreaterThan(0);
    await rowsTick.release(server.expectIdle);
    expect(screen.getAllByText("picker-rows").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("late-rows")).toHaveLength(0);
  });

  it("keeps Select all through an activity reply while its last page is pending", async () => {
    const server = await historyServerWithFacetOmission(shortFirstPage);
    await mountPanel(server, {});
    const activity = heldReply(() =>
      Promise.resolve(
        settledPoolHistoryPage([row("replacement")], false, undefined),
      ),
    );
    const cursor = heldReply(shortFirstPage);
    server.serve((params) =>
      params.cursor === undefined
        ? activity.reply(params)
        : cursor.reply(params),
    );
    const before = server.reads().length;
    ownActivity("top");
    await tick(AFTER_ACTIVITY_DEBOUNCE_MS);
    await startSelecting();
    await press("Select all");
    expect(
      server
        .reads()
        .slice(before)
        .map((read) => read.cursor),
    ).toEqual([undefined, "page-two"]);

    await activity.release(() =>
      expect(server.queryClient.isFetching()).toBe(0),
    );
    expect(screen.queryAllByText("replacement")).toHaveLength(0);
    expect(screen.getByText("top")).toBeTruthy();
    await cursor.release(server.expectIdle);
    expect(screen.getByRole("button", { name: "Deselect all" })).toBeTruthy();
    expect(screen.queryAllByText("replacement")).toHaveLength(0);
    for (const id of ["top", "bottom", "older"]) {
      expect(
        screen
          .getByRole("checkbox", { name: `Select ${id}` })
          .getAttribute("aria-checked"),
      ).toBe("true");
    }
  });

  it.each(["before settlement", "before a save", "after settlement"] as const)(
    "picker filters show Mine 4 when opened %s across Show more",
    async (when) => {
      const server = await historyServerWithFacetOmission(twoPages);
      const panel = await mountPanel(server, {});
      const cursor = heldReply(twoPages);
      server.serve(async (params) => {
        if (params.cursor !== undefined) return cursor.reply(params);
        const page = settledPoolHistoryPage(
          [row("alice"), row("bob"), row("third")],
          true,
          "page-two",
        );
        if (params.omitFacets !== "all") return page;
        const { facets: _facets, ...rowsOnly } = page;
        return rowsOnly;
      });
      await tick(15_000);
      await server.settle();
      expect(server.reads().at(-1)).toHaveProperty("omitFacets", "all");
      await showMore();
      await committed(() =>
        expect(server.reads().at(-1)?.cursor).toBe("page-two"),
      );

      render(pickerPanel(server));
      await committed(() =>
        expect(screen.getByRole("button", { name: "Filter" })).toBeTruthy(),
      );
      if (when !== "after settlement") {
        fireEvent.click(screen.getByRole("button", { name: "Filter" }));
        await committed(() =>
          expect(screen.getByTestId("epics-filter-popover")).toBeTruthy(),
        );
      }
      if (when === "before a save") {
        const popover = screen.getByTestId("epics-filter-popover");
        expect(popover.textContent).toContain("Mine2");
        ownActivity("alice");
        await tick(AFTER_ACTIVITY_DEBOUNCE_MS);
        await committed(() => expect(popover.textContent).toContain("Mine4"));
        expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
      }
      await cursor.release(server.expectIdle);
      if (when === "after settlement") {
        fireEvent.click(screen.getByRole("button", { name: "Filter" }));
        await committed(() =>
          expect(screen.getByTestId("epics-filter-popover")).toBeTruthy(),
        );
      }
      panel.unmount();
      await server.settle();
      expect(screen.getByTestId("epics-filter-popover").textContent).toContain(
        "Mine4",
      );
    },
  );

  it.each(["failure", "cancellation", "failed fallback"] as const)(
    "picker makes one full read after Show more and a joined save (%s)",
    async (outcome) => {
      const server = await historyServerWithFacetOmission(twoPages);
      const panel = await mountPanel(server, {});
      const cursor = heldReply(twoPages);
      const activity = heldReply(unavailable);
      const page = settledPoolHistoryPage(
        [row("alice"), row("bob"), row("third")],
        true,
        "page-two",
      );
      const { facets: _facets, ...rowsOnly } = page;
      server.serve(async (params) => {
        if (params.cursor !== undefined) return cursor.reply(params);
        return params.omitFacets === "all" ? rowsOnly : page;
      });
      await tick(15_000);
      await server.settle();
      expect(server.reads().at(-1)).toHaveProperty("omitFacets", "all");
      await showMore();
      await committed(() =>
        expect(server.reads().at(-1)?.cursor).toBe("page-two"),
      );
      render(pickerPanel(server));
      await committed(() =>
        expect(screen.getByRole("button", { name: "Filter" })).toBeTruthy(),
      );
      fireEvent.click(screen.getByRole("button", { name: "Filter" }));
      await committed(() =>
        expect(
          screen.getByTestId("epics-filter-popover").textContent,
        ).toContain("Mine2"),
      );
      const readsBeforeActivity = server.reads().length;
      server.serve(activity.reply);
      ownActivity("alice");
      await tick(AFTER_ACTIVITY_DEBOUNCE_MS);
      await committed(() => expect(server.queryClient.isFetching()).toBe(1));
      expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");

      await cursor.release(() =>
        expect(server.queryClient.isMutating()).toBe(0),
      );
      expect(server.queryClient.isFetching()).toBe(1);
      let fallbackReads = 0;
      server.serve((params) => {
        fallbackReads += 1;
        if (outcome === "failed fallback" && fallbackReads === 1)
          return unavailable(params);
        return Promise.resolve(page);
      });
      panel.unmount();
      if (outcome === "cancellation") {
        await act(async () => {
          await server.queryClient.cancelQueries({
            queryKey: cloudEpicTasksQueryKey(
              POOL_HOST_ID,
              USER_ID,
              LIST_CLOUD_TASKS_REQUEST,
            ),
          });
        });
      }
      await activity.release(() => expect(fallbackReads).toBe(1));
      await server.settle();
      expect(screen.getByTestId("epics-filter-popover").textContent).toContain(
        outcome === "failed fallback" ? "Mine2" : "Mine4",
      );
      const fullReads = server
        .reads()
        .slice(readsBeforeActivity)
        .filter(
          (read) => read.cursor === undefined && read.omitFacets === undefined,
        );
      expect(fullReads).toHaveLength(2);
      expect(fallbackReads).toBe(1);
    },
  );

  it("does not duplicate a pending 1.11 tick when sidebar filters open", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    render(phoneSidebar(server, true));
    await server.settle();
    const pendingTick = heldReply(() =>
      Promise.resolve(
        settledPoolHistoryPage([row("tick-row")], false, undefined),
      ),
    );
    server.serve(pendingTick.reply);
    const before = server.reads().length;
    await tick(15_000);
    fireEvent.click(screen.getByTestId("sidebar-task-history-filter"));
    await committed(() =>
      expect(screen.getByTestId("sidebar-task-history-filters")).toBeTruthy(),
    );
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    await pendingTick.release(server.expectIdle);
    expect(server.reads()).toHaveLength(before + 1);
    expect(screen.getAllByText("tick-row").length).toBeGreaterThan(0);
  });

  it("keeps full counts and repo facets on oldest ticks across paging", async () => {
    const server = await historyServerWithFacetOmission(twoPages);
    await mountPanel(server, { historySort: "oldest" });
    server.serve((params) => {
      if (params.cursor !== undefined) return twoPages(params);
      const page = settledPoolHistoryPage(
        [row("alice"), row("bob")],
        true,
        "page-two",
      );
      const withMoreRepo = {
        ...page,
        facets: {
          ...page.facets,
          repos: [
            { repoIdentifier: { owner: "acme", repo: "more" }, count: 1 },
          ],
        },
      };
      if (params.omitFacets !== "all") return Promise.resolve(withMoreRepo);
      const { facets: _facets, ...rowsOnly } = withMoreRepo;
      return Promise.resolve(rowsOnly);
    });
    const before = server.reads().length;
    await tick(15_000);
    await server.settle();
    expect(server.reads()).toHaveLength(before + 1);
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    await showMore();
    await server.settle();
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    await server.settle();
    expect(screen.getByTestId("history-filter-drawer").textContent).toContain(
      "more",
    );
    expect(screen.getByText("older")).toBeTruthy();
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
    const server = await historyServerWithFacetOmission(onePage);
    await mountPanel(server, {});
    const error = () => screen.queryByTestId("epics-list-error");

    server.serve(unavailable);
    const before = server.reads().length;
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
    expect(screen.getByText("listed")).toBeTruthy();
    expect(error()).toBeNull();

    await refreshByHand(server);
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    expect(error()).not.toBeNull();

    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 3);
    expect(error()).not.toBeNull();

    server.serve(onePage);
    await tick(15_000);
    expect(error()).toBeNull();
    expect(screen.getByText("listed")).toBeTruthy();
  });

  it("states a failed Refresh over a saved copy until one succeeds", async () => {
    const server = await historyServer(unavailable);
    await viewReplicaStore.warm(USER_ID);
    const address = historyReplicaAddress(
      USER_ID,
      POOL_HOST_ID,
      LIST_CLOUD_TASKS_REQUEST,
    );
    if (address === null) throw new Error("Missing replica address");
    viewReplicaStore.write(
      historyReplicaService,
      address,
      settledPoolHistoryPage([row("saved")], false, undefined),
      { observedAt: Date.now(), sourceGeneration: null },
    );
    await mountPanel(server, {});
    const error = () => screen.queryByTestId("epics-list-error");
    expect(screen.getByText("saved")).toBeTruthy();
    expect(error()).toBeNull();

    await refreshByHand(server);
    expect(error()).not.toBeNull();

    server.serve(onePage);
    // Past the spinner's minimum, during which the button takes no press.
    await tick(1_000);
    await refreshByHand(server);
    expect(error()).toBeNull();
    expect(screen.getByText("listed")).toBeTruthy();
    expect(screen.queryByText("saved")).toBeNull();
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

  it.each(["History", "the sidebar"])(
    "holds the page the sidebar shows while History selects, $0 on it first",
    async (first) => {
      const server = await historyServer(onePage);
      const panel = historyPanelElement(
        server.queryClient,
        server.binding,
        parseHistorySearch({}),
      );
      const inPane = (visible: boolean): ReactElement =>
        createElement(
          PaneVisibilityContext.Provider,
          { value: visible },
          panel,
        );
      const sidebar = phoneSidebar(server, true);
      if (first === "the sidebar") render(sidebar);
      const history = render(inPane(true));
      if (first === "History") render(sidebar);
      await server.settle();
      await startSelecting();
      const before = server.reads().length;

      await tick(15_000);
      await tick(15_000);
      expect(server.reads()).toHaveLength(before);

      await press("Cancel");
      await tick(15_000);
      expect(server.reads()).toHaveLength(before + 1);

      await startSelecting();
      history.rerender(inPane(false));
      await tick(15_000);
      expect(server.reads()).toHaveLength(before + 2);
      await tick(15_000);
      expect(server.reads()).toHaveLength(before + 3);
    },
  );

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
    await held.release(server.expectIdle);
  });

  it("keeps saying nothing matches while an empty filtered list is re-read", async () => {
    const nothing: Reply = () =>
      Promise.resolve(settledPoolHistoryPage([], false, undefined));
    const server = await historyServerWithFacetOmission(nothing);
    await mountPanel(server, { historyQuery: "absent" });
    expect(screen.getByTestId("epics-list-filtered-empty")).toBeTruthy();
    const held = heldReply(nothing);
    server.serve(held.reply);
    const before = server.reads().length;

    await tick(15_000);

    expect(server.reads()).toHaveLength(before + 1);
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");
    expect(server.queryClient.isFetching()).toBe(1);
    expect(screen.getByTestId("epics-list-filtered-empty")).toBeTruthy();
    expect(screen.queryByTestId("epics-list-filter-loading")).toBeNull();
    await held.release(server.expectIdle);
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

    await reread.release(() => expect(server.queryClient.isFetching()).toBe(0));
    await cursorRead.release(server.expectIdle);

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

    await reread.release(() => expect(server.queryClient.isFetching()).toBe(0));
    await cursorRead.release(server.expectIdle);

    for (const id of ["top", "bottom", "older"])
      expect(screen.getByText(id)).toBeTruthy();
  });

  it("keeps the rows of a Show more that started and landed inside a tick's read", async () => {
    const server = await historyServer(shortFirstPage);
    await mountPanel(server, {});
    // Its bottom row is on neither the page it replaces nor a loaded one, so
    // applying it would clear the loaded rows.
    const reread = heldReply(() =>
      Promise.resolve(
        settledPoolHistoryPage([row("top"), row("unseen")], true, "page-two"),
      ),
    );
    server.serve((params) =>
      params.cursor === undefined
        ? reread.reply(params)
        : shortFirstPage(params),
    );
    await tick(15_000);
    await showMore();
    await committed(() => expect(server.queryClient.isMutating()).toBe(0));
    expect(screen.getByText("older")).toBeTruthy();

    await reread.release(server.expectIdle);
    for (const id of ["top", "bottom", "older"])
      expect(screen.getByText(id)).toBeTruthy();

    server.serve(newTaskOnTop);
    const before = server.reads().length;
    await tick(15_000);
    await server.settle();
    expect(server.reads()).toHaveLength(before + 1);
    for (const id of ["new", "top", "bottom", "older"])
      expect(screen.getByText(id)).toBeTruthy();
  });

  it("counts a cursor read as in flight until its page is appended", async () => {
    const server = await historyServer(shortFirstPage);
    await mountPanel(server, {});
    const inFlightAsAppended: Array<{ identity: string; inFlight: boolean }> =
      [];
    const unsubscribe = useCloudEpicTasksPagesStore.subscribe(
      (state, previous) => {
        for (const [identity, pages] of Object.entries(state.pagesByIdentity)) {
          if (pages === previous.pagesByIdentity[identity]) continue;
          inFlightAsAppended.push({
            identity,
            inFlight: hasInFlightCloudEpicTasksNextPage(identity),
          });
        }
      },
    );

    await showMore();
    await committed(server.expectIdle);
    unsubscribe();

    expect(inFlightAsAppended.map((page) => page.inFlight)).toEqual([true]);
    expect(
      hasInFlightCloudEpicTasksNextPage(inFlightAsAppended[0].identity),
    ).toBe(false);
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

    await cursorRead.release(server.expectIdle);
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

      await cloudHalf.release(server.expectIdle);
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

  /** The computer's answer with one row that the cloud page does not have. */
  const oneLocalRow = () =>
    completeLocalHistoryRead(
      [],
      [preservedCloudLocalHistoryRow("orphan", "Orphan", 100, 1)],
      [],
    );
  const unreadable = (): never => {
    throw new Error("local history unavailable");
  };
  const newCloudPage: Reply = () =>
    Promise.resolve(settledPoolHistoryPage([row("newer")], false, undefined));

  it.each([
    {
      tick: "fails to read it, beside a new cloud page",
      local: unreadable,
      cloud: newCloudPage,
      shown: ["newer", "Orphan"],
    },
    {
      tick: "reads neither half",
      local: unreadable,
      cloud: unavailable,
      shown: ["listed", "Orphan"],
    },
    {
      tick: "reads that it has none",
      local: () => completeLocalHistoryRead([], [], []),
      cloud: newCloudPage,
      shown: ["newer"],
    },
  ])(
    "shows the computer's rows it last gave when a tick $tick",
    async ({ local, cloud, shown }) => {
      const server = await historyServer(onePage);
      server.serveLocalHistory(oneLocalRow);
      await mountPanel(server, {});
      expect(screen.getByText("Orphan")).toBeTruthy();
      server.serveLocalHistory(local);
      server.serve(cloud);
      const before = server.reads().length;

      await tick(15_000);
      await server.settle();

      expect(server.reads()).toHaveLength(before + 1);
      expect(
        ["listed", "newer", "Orphan"].filter(
          (title) => screen.queryByText(title) !== null,
        ),
      ).toEqual(shown);
      expect(statements()).toEqual([]);
    },
  );

  it("shows the computer's rows while a tick waits for its store to open", async () => {
    const server = await historyServer(onePage);
    server.serveLocalHistory(oneLocalRow);
    await mountPanel(server, {});
    const { opened, open } = gate();
    let asked = 0;
    server.serveLocalHistory(() => {
      asked += 1;
      // The read that waits for the store is held until the test opens it.
      return asked === 1
        ? incompleteLocalHistoryRead(true)
        : opened.then(oneLocalRow);
    });

    await tick(15_000);

    expect(asked).toBe(2);
    expect(screen.getByText("Orphan")).toBeTruthy();
    expect(screen.getByText("listed")).toBeTruthy();
    expect(statements()).toEqual([]);
    open();
    await server.settle();
    expect(screen.getByText("Orphan")).toBeTruthy();
  });

  /** A computer's settled page of `ids`, with what it says of local rows. */
  const statingPage = (
    ids: ReadonlyArray<string>,
    localRows: "none" | "present" | "truncated" | null,
  ): ListTasksResponse => {
    const { completeness, ...page } = computerPage(ids, "settled");
    if (localRows === null) return page;
    if (completeness === undefined)
      throw new Error("A settled page states its completeness");
    return { ...page, completeness: { ...completeness, localRows } };
  };

  it.each([
    {
      says: "it has no local rows",
      answer: statingPage(["newer"], "none"),
      shown: ["newer"],
    },
    {
      says: "it has another local row",
      answer: statingPage(["newer", "other"], "present"),
      shown: ["newer", "other"],
    },
    {
      says: "its local rows are cut short",
      answer: statingPage(["newer"], "truncated"),
      shown: ["newer", "Orphan"],
    },
    {
      says: "nothing of its local rows",
      answer: statingPage(["newer"], null),
      shown: ["newer", "Orphan"],
    },
  ])(
    "weighs a row kept from before against a computer's page that says $says",
    async ({ answer, shown }) => {
      const server = await computerHistoryServer(() =>
        Promise.resolve(computerPage(["listed"], "settled")),
      );
      server.serveLocalHistory(oneLocalRow);
      await mountPanel(server, {});
      expect(screen.getByText("Orphan")).toBeTruthy();
      server.serveLocalHistory(unreadable);
      server.serve(() => Promise.resolve(answer));
      const onScreen = (): ReadonlyArray<string> =>
        ["listed", "newer", "other", "Orphan"].filter(
          (title) => screen.queryByText(title) !== null,
        );

      for (let ticks = 0; ticks < 2; ticks += 1) {
        const before = server.reads().length;
        await tick(15_000);
        await server.settle();
        expect(server.reads().length).toBeGreaterThan(before);
        expect(onScreen()).toEqual(shown);
      }
    },
  );

  it.each([
    { change: "one more", after: ["orphan", "extra"] },
    { change: "one fewer", after: [] },
  ])(
    "leaves the list alone when a tick that Select all crosses reads $change local row",
    async ({ after }) => {
      const localRows = (ids: ReadonlyArray<string>) =>
        completeLocalHistoryRead(
          [],
          ids.map((id) => preservedCloudLocalHistoryRow(id, id, 100, 1)),
          [],
        );
      const threePages: Reply = (params) => {
        if (params.cursor === undefined) return shortFirstPage(params);
        return Promise.resolve(
          params.cursor === "page-three"
            ? settledPoolTailPageAt16([row("oldest")], {
                hasMore: false,
                nextCursor: undefined,
              })
            : settledPoolTailPageAt16([row("older")], {
                hasMore: true,
                nextCursor: "page-three",
              }),
        );
      };
      const server = await historyServer(threePages);
      server.serveLocalHistory(() => localRows(["orphan"]));
      await mountPanel(server, {});
      await showMore();
      await committed(server.expectIdle);
      const onScreen = (): ReadonlyArray<string> =>
        ["orphan", "extra"].filter((id) => screen.queryByText(id) !== null);
      expect(onScreen()).toEqual(["orphan"]);

      const tickList = heldReply(threePages);
      const cursorList = heldReply(threePages);
      server.serve((params) =>
        params.cursor === undefined
          ? tickList.reply(params)
          : cursorList.reply(params),
      );
      const tickLocal = gate();
      const cursorLocal = gate();
      let localReads = 0;
      server.serveLocalHistory(() => {
        localReads += 1;
        // The tick's read, then the cursor's; any later one sees the change.
        if (localReads === 1)
          return tickLocal.opened.then(() => localRows(after));
        if (localReads === 2)
          return cursorLocal.opened.then(() => localRows(["orphan"]));
        return localRows(after);
      });
      await tick(15_000);
      expect(localReads).toBe(1);
      await startSelecting();
      await press("Select all");

      tickLocal.open();
      await tick(0);
      // The cursor's read waited its turn behind the tick's, and is held.
      expect(localReads).toBe(2);
      expect(onScreen()).toEqual(["orphan"]);

      await tickList.release(() =>
        expect(server.queryClient.isFetching()).toBe(0),
      );
      expect(onScreen()).toEqual(["orphan"]);
      cursorLocal.open();
      await cursorList.release(server.expectIdle);
      expect(screen.getByRole("button", { name: "Deselect all" })).toBeTruthy();
      for (const id of ["top", "bottom", "older", "oldest"])
        expect(
          screen
            .getByRole("checkbox", { name: `Select ${id}` })
            .getAttribute("aria-checked"),
        ).toBe("true");
      expect(screen.queryByText("Some tasks couldn't be loaded")).toBeNull();

      server.serve(threePages);
      await press("Cancel");
      await tick(15_000);
      await server.settle();
      expect(onScreen()).toEqual(after);
    },
  );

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
    const search = async (query: string, landed: () => void): Promise<void> => {
      view.rerender(searching(query));
      await tick(HISTORY_SEARCH_DEBOUNCE_MS);
      await committed(landed);
    };
    const listed = (title: string) => () =>
      expect(screen.getByText(title)).toBeTruthy();
    // The tray keeps the unsearched page observed, as it does in the app.
    renderHook(() => useTrayEpicsSource(), {
      wrapper: makeWrapper(server.queryClient, server.binding),
    });
    await server.settle();
    await search("beta", listed("beta"));
    await search("", listed("listed"));
    const refresh = heldReply(unavailable);
    server.serve((params) =>
      params.filters?.query === undefined
        ? refresh.reply(params)
        : byQuery(params),
    );
    openMoreMenu();
    fireEvent.click(screen.getByTestId("epics-list-refresh"));
    await committed(() => expect(server.queryClient.isFetching()).toBe(1));
    await search("beta", listed("beta"));

    await refresh.release(server.expectIdle);
    expect(screen.getByText("beta")).toBeTruthy();
    expect(screen.queryByTestId("epics-list-error")).toBeNull();

    await search("", () =>
      expect(screen.getByTestId("epics-list-error")).toBeTruthy(),
    );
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
      await committed(() =>
        expect(
          screen.getByTestId("epics-list-refresh").getAttribute("aria-busy"),
        ).toBe("true"),
      );
      expect(error()).not.toBeNull();
      await held.release(server.expectIdle);
    };

    await retry(unavailable);
    expect(error()).not.toBeNull();

    await retry(onePage);
    expect(error()).toBeNull();
    expect(screen.getByText("listed")).toBeTruthy();
  });

  it("reads once as the split destination picker opens, and not again", async () => {
    const server = await historyServerWithFacetOmission(onePage);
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
    expect(server.reads().at(-1)).not.toHaveProperty("omitFacets");

    await tick(30_000);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("waits a whole interval after a tick whose read failed", async () => {
    const server = await historyServerWithAppRetries(onePage);
    const tickUntil = clockFromNow();
    await mountPanel(server, {});
    server.serve(unavailable);
    await tickUntil(5_000);
    render(phoneSidebar(server, true));
    await server.settle();
    await tickUntil(15_000);
    const afterFirstTick = server.reads().length;

    await tickUntil(29_900);
    expect(server.reads()).toHaveLength(afterFirstTick);

    await tickUntil(30_000);
    expect(server.reads()).toHaveLength(afterFirstTick + 1);
  });

  it("attempts one read per interval for two lists on one page, failed ones too", async () => {
    const server = await historyServerWithAppRetries(onePage);
    const tickUntil = clockFromNow();
    render(
      historyPanelElement(
        server.queryClient,
        server.binding,
        parseHistorySearch({}),
      ),
    );
    await server.settle();
    // Exactly half an interval apart, where neither list's own timer would find
    // the other's read fresh.
    await tickUntil(7_500);
    render(phoneSidebar(server, true));
    await server.settle();
    server.serve(unavailable);
    await tickUntil(15_000);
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
