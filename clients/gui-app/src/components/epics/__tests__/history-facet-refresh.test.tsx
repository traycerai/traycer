import "fake-indexeddb/auto";
import {
  routedHistoryElement,
  settledPoolHistoryPage,
  USER_ID,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import {
  committed,
  heldReply,
  historyServer,
  historyServerWithFacetOmission,
  onePage,
  row,
  tick,
  type HistoryServer,
} from "@/lib/history-composition/test-support/history-on-screen";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { PickerEpicsListPanel } from "@/components/epics/epics-list-panel";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import {
  AFTER_ACTIVITY_DEBOUNCE_MS,
  twoPages,
  shortFirstPage,
  unavailable,
  mountPanel,
  ownActivity,
  press,
  startSelecting,
  showMore,
  phoneSidebar,
} from "@/lib/history-composition/test-support/history-refresh-fixtures";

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

async function tickRecentWithTwoTasks(server: HistoryServer): Promise<void> {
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
}

function changeSort(from: string, to: string): void {
  fireEvent.keyDown(screen.getByRole("button", { name: from }), {
    key: "Enter",
  });
  fireEvent.click(screen.getByRole("menuitemradio", { name: to }));
}

describe("History facet refresh", () => {
  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    setDesktopWindowOnScreen(true);
    await viewReplicaStore.evict({ kind: "identity-retired" });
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
    render(phoneSidebar(server));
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
    render(phoneSidebar(server));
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
    render(phoneSidebar(server));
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
    await tickRecentWithTwoTasks(server);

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

  it.each(["sort", "Clear"] as const)(
    "shows fresh counts when %s returns the picker to a cached page with filters closed",
    async (action) => {
      const server = await historyServerWithFacetOmission(onePage);
      render(pickerPanel(server));
      await server.settle();
      changeSort("Most recent", "Title A → Z");
      await server.settle();
      // History updates the cached Recent rows while the picker shows Title.
      await tickRecentWithTwoTasks(server);

      const beforeReturn = server.reads().length;
      if (action === "Clear") await press("Clear");
      else changeSort("Title A → Z", "Most recent");
      await server.settle();
      expect(screen.getByRole("button", { name: "Most recent" })).toBeTruthy();
      const beforeOpen = server.reads().length;

      // Capture the first visible counts before opening filters can repair them.
      fireEvent.click(screen.getByRole("button", { name: "Filter" }));
      const shown = screen.getByTestId("epics-filter-popover").textContent;
      await server.settle();
      expect(shown).toContain("Mine2");
      expect(beforeOpen).toBe(beforeReturn + 1);
      expect(server.reads()[beforeReturn]).not.toHaveProperty("omitFacets");
      expect(server.reads()).toHaveLength(beforeOpen);
    },
  );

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
    render(phoneSidebar(server));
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
});
