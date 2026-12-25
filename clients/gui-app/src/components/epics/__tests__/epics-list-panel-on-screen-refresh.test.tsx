import "fake-indexeddb/auto";
import {
  historyPanelElement,
  routedHistoryElement,
  settledPoolHistoryPage,
  USER_ID,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import {
  heldReply,
  historyServer,
  onePage,
  row,
  SETTLE_MS,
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
  screen,
} from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import type {
  ListTasksRequest,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { SidebarTaskHistory } from "@/components/layout/shell/sidebar-task-history";
import { TASK_LIST_REFRESH_INTERVAL_MS } from "@/hooks/home/use-on-screen-list-refresh";
import { observeOwnHistoryRecordChange } from "@/hooks/home/use-optimistic-activity-history-items";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { settledPoolTailPageAt16 } from "@/lib/history-composition/test-support/history-wire-fixtures";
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

interface MountedPanel {
  readonly showPane: (visible: boolean) => void;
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
  await tick(SETTLE_MS);
  return { showPane: (visible) => view.rerender(inPane(visible)) };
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
  await tick(SETTLE_MS);
}

async function startSelecting(): Promise<void> {
  openMoreMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Select tasks" }));
  await tick(SETTLE_MS);
}

async function refreshByHand(): Promise<void> {
  if (screen.queryByTestId("epics-list-refresh") === null) openMoreMenu();
  fireEvent.click(screen.getByTestId("epics-list-refresh"));
  await tick(SETTLE_MS);
}

async function showMore(): Promise<void> {
  fireEvent.click(screen.getByTestId("epics-list-show-more"));
  await tick(SETTLE_MS);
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

      await tick(4 * TASK_LIST_REFRESH_INTERVAL_MS);
      expect(server.reads()).toHaveLength(before);

      act(() => show(panel, true));
      await tick(SETTLE_MS);
      expect(server.reads()).toHaveLength(before + 1);

      await tick(AFTER_ACTIVITY_DEBOUNCE_MS);
      expect(server.reads()).toHaveLength(before + 1);
    },
  );

  it("reads once per interval on screen, and not after it is hidden", async () => {
    const server = await historyServer(onePage);
    const panel = await mountPanel(server, {});
    const before = server.reads().length;

    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 1);
    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 2);

    act(() => panel.showPane(false));
    await tick(3 * TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 2);
  });

  it("keeps a page just read when shown, and reads it at the next tick", async () => {
    const server = await historyServer(onePage);
    const panel = await mountPanel(server, {});
    const before = server.reads().length;

    act(() => panel.showPane(false));
    await tick(1_000);
    act(() => panel.showPane(true));
    await tick(SETTLE_MS);
    expect(server.reads()).toHaveLength(before);

    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("makes one read per interval for two lists on the same page", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    await tick(5_000);
    await mountPanel(server, {});
    const before = server.reads().length;

    await tick(3 * TASK_LIST_REFRESH_INTERVAL_MS);

    expect(server.reads()).toHaveLength(before + 3);
  });

  it("asks for the first page alone at a tick and keeps every loaded row", async () => {
    const server = await historyServer(twoPages);
    await mountPanel(server, {});
    await showMore();
    const before = server.reads().length;

    await tick(TASK_LIST_REFRESH_INTERVAL_MS);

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
      await tick(TASK_LIST_REFRESH_INTERVAL_MS);
      act(() => panel.showPane(true));
      await tick(SETTLE_MS);
      expect(server.reads()).toHaveLength(before + readsPerChance);

      await tick(TASK_LIST_REFRESH_INTERVAL_MS);
      expect(server.reads()).toHaveLength(before + 2 * readsPerChance);
      expect(screen.queryByText("older") !== null).toBe(loadsSecondPage);
    },
  );

  it("states a failed read only when the person asked for it", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    const fail: Reply = () => Promise.reject(new Error("list unavailable"));
    const error = () => screen.queryByTestId("epics-list-error");

    server.serve(fail);
    const before = server.reads().length;
    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 1);
    expect(screen.getByText("listed")).toBeTruthy();
    expect(error()).toBeNull();

    await refreshByHand();
    expect(error()).not.toBeNull();

    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 3);
    expect(error()).not.toBeNull();

    server.serve(onePage);
    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(error()).toBeNull();
    expect(screen.getByText("listed")).toBeTruthy();
  });

  it("does not retry a failed first load on the timer", async () => {
    const server = await historyServer(() =>
      Promise.reject(new Error("list unavailable")),
    );
    await mountPanel(server, {});
    expect(screen.getByTestId("epics-list-error")).toBeTruthy();
    const before = server.reads().length;
    server.serve(onePage);

    await tick(3 * TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before);

    await refreshByHand();
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("holds the timer while tasks are being selected", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    await startSelecting();
    const before = server.reads().length;

    await tick(3 * TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before);

    await press("Cancel");
    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("leaves Select tasks enabled during a re-read", async () => {
    const server = await historyServer(onePage);
    await mountPanel(server, {});
    openMoreMenu();
    const held = heldReply(onePage);
    server.serve(held.reply);
    const before = server.reads().length;

    await tick(TASK_LIST_REFRESH_INTERVAL_MS);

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

    await tick(TASK_LIST_REFRESH_INTERVAL_MS);

    expect(server.reads()).toHaveLength(before + 1);
    expect(server.queryClient.isFetching()).toBe(1);
    expect(screen.getByTestId("epics-list-filtered-empty")).toBeTruthy();
    expect(screen.queryByTestId("epics-list-filter-loading")).toBeNull();
    await held.release();
  });

  it("lets a running Select all finish through a re-read", async () => {
    const server = await historyServer(twoPages);
    await mountPanel(server, {});
    await startSelecting();
    const secondPage = heldReply(twoPages);
    const firstPage = heldReply(twoPages);
    server.serve((params) =>
      params.cursor === undefined
        ? firstPage.reply(params)
        : secondPage.reply(params),
    );
    await press("Select all");
    const before = server.reads().length;

    ownActivity("listed");
    await tick(AFTER_ACTIVITY_DEBOUNCE_MS);
    expect(
      server
        .reads()
        .slice(before)
        .map((read) => read.cursor),
    ).toEqual([undefined]);
    await firstPage.release();
    await secondPage.release();

    expect(screen.getByRole("button", { name: "Deselect all" })).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: "Select older" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByText("Some tasks couldn't be loaded")).toBeNull();
  });

  it("reads nothing for the phone sidebar until it is shown", async () => {
    const server = await historyServer(onePage);
    const view = render(phoneSidebar(server, false));
    await tick(SETTLE_MS);
    const before = server.reads().length;

    await tick(2 * TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before);

    view.rerender(phoneSidebar(server, true));
    await tick(SETTLE_MS);
    expect(server.reads()).toHaveLength(before + 1);
    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 2);
  });

  it("reads a list the person turns back to, without waiting for a tick", async () => {
    const server = await historyServer(onePage);
    render(phoneSidebar(server, true));
    await tick(SETTLE_MS);
    const search = async (query: string): Promise<void> => {
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: query },
      });
      await tick(HISTORY_SEARCH_DEBOUNCE_MS + SETTLE_MS);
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
