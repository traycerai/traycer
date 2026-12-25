import "fake-indexeddb/auto";
import "../../../../__tests__/test-browser-apis";
import {
  makeWrapper,
  settledPoolHistoryPage,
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
  renderHook,
  screen,
} from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { DashboardTaskPicker } from "@/components/factory-dashboard/dashboard-task-picker";
import { OpenEpicInNewWindowDialog } from "@/components/layout/dialogs/desktop/open-epic-in-new-window-dialog";
import { useCurrentTasks } from "@/hooks/home/use-current-tasks";
import { TASK_LIST_REFRESH_INTERVAL_MS } from "@/hooks/home/use-on-screen-list-refresh";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import { epicsSource } from "@/lib/commands/sources/epics.source";
import { rootCommandContext } from "@/lib/commands/test-support/root-command-context";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";

/** Two pinned tasks, which Home lists in the order the page holds them. */
function pinnedPage(ids: ReadonlyArray<string>): Reply {
  return () =>
    Promise.resolve(
      settledPoolHistoryPage(
        ids.map((id) => ({ ...row(id), pinned: true })),
        false,
        undefined,
      ),
    );
}

interface Home {
  readonly pinned: () => ReadonlyArray<string>;
  readonly showPane: (visible: boolean) => void;
}

async function mountHome(server: HistoryServer): Promise<Home> {
  const Providers = makeWrapper(server.queryClient, server.binding);
  let paneVisible = true;
  const view = renderHook(() => useCurrentTasks(), {
    wrapper: ({ children }: { readonly children: ReactNode }) =>
      createElement(
        PaneVisibilityContext.Provider,
        { value: paneVisible },
        createElement(Providers, null, children),
      ),
  });
  await tick(SETTLE_MS);
  return {
    pinned: () => view.result.current.groups.pinned.map((item) => item.epicId),
    showPane: (visible: boolean) => {
      paneVisible = visible;
      view.rerender();
    },
  };
}

function openPalette(server: HistoryServer): () => void {
  const Providers = makeWrapper(server.queryClient, server.binding);
  const view = renderHook(() => epicsSource.useItems(rootCommandContext()), {
    wrapper: ({ children }: { readonly children: ReactNode }) =>
      createElement(
        Providers,
        null,
        createElement(PaletteQueryProvider, { value: "" }, children),
      ),
  });
  return view.unmount;
}

function openDashboardPicker(server: HistoryServer): () => void {
  const view = render(
    createElement(DashboardTaskPicker, {
      epicId: "other",
      picked: null,
      disabled: false,
      onPick: () => undefined,
    }),
    { wrapper: makeWrapper(server.queryClient, server.binding) },
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose a task" }));
  return view.unmount;
}

async function mountNewWindowDialog(server: HistoryServer): Promise<void> {
  render(
    createElement(OpenEpicInNewWindowDialog, {
      open: true,
      onOpenChange: () => undefined,
      close: () => undefined,
      flow: {
        isAvailable: true,
        requestOpenInNewWindow: () => undefined,
        pendingMove: null,
        waitForSync: () => undefined,
        cancelMove: () => undefined,
        discardAndMove: () => undefined,
      },
    }),
    { wrapper: makeWrapper(server.queryClient, server.binding) },
  );
  await tick(SETTLE_MS);
}

/** A read the list made itself, as another list on screen would cause. */
async function reread(server: HistoryServer): Promise<void> {
  act(() => {
    void server.queryClient.refetchQueries({ type: "active" });
  });
  await tick(SETTLE_MS);
}

const unavailable: Reply = () => Promise.reject(new Error("list unavailable"));

describe("Task lists outside History read when the person can see them", () => {
  // Lists save the page they read, which the next test would otherwise draw.
  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    setDesktopWindowOnScreen(true);
    await viewReplicaStore.evict({ kind: "identity-retired" });
  });

  it.each([
    {
      surface: "window",
      show: (_home: Home, visible: boolean) =>
        setDesktopWindowOnScreen(visible),
    },
    {
      surface: "pane",
      show: (home: Home, visible: boolean) => home.showPane(visible),
    },
  ])(
    "leaves Home alone while its $surface is hidden, then reads once on show",
    async ({ show }) => {
      const server = await historyServer(pinnedPage(["first", "second"]));
      const home = await mountHome(server);
      expect(home.pinned()).toEqual(["first", "second"]);
      const before = server.reads().length;
      act(() => show(home, false));
      server.serve(pinnedPage(["second", "first"]));

      await tick(4 * TASK_LIST_REFRESH_INTERVAL_MS);
      expect(server.reads()).toHaveLength(before);

      act(() => show(home, true));
      await tick(SETTLE_MS);
      expect(server.reads()).toHaveLength(before + 1);
      expect(home.pinned()).toEqual(["second", "first"]);
    },
  );

  it("reads Home once per interval while it is visible", async () => {
    const server = await historyServer(pinnedPage(["first"]));
    await mountHome(server);
    const before = server.reads().length;

    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 1);
    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 2);
  });

  it.each([
    { picker: "the command palette", open: openPalette },
    { picker: "the dashboard task picker", open: openDashboardPicker },
  ])("reads once as $picker opens over an old page", async ({ open }) => {
    const server = await historyServer(onePage);
    const close = open(server);
    await tick(SETTLE_MS);
    close();
    await tick(TASK_LIST_REFRESH_INTERVAL_MS);
    const before = server.reads().length;

    open(server);
    await tick(SETTLE_MS);
    expect(server.reads()).toHaveLength(before + 1);

    await tick(2 * TASK_LIST_REFRESH_INTERVAL_MS);
    expect(server.reads()).toHaveLength(before + 1);
  });

  it("shows nothing in the new-window dialog for a re-read, failed or not", async () => {
    const server = await historyServer(onePage);
    await mountNewWindowDialog(server);
    const refresh = screen.getByRole("button", { name: "Refresh tasks" });
    const expectQuietList = () => {
      expect(refresh.hasAttribute("disabled")).toBe(false);
      expect(refresh.querySelector(".lucide-refresh-cw")).not.toBeNull();
      expect(
        screen.getByTestId("open-epic-new-window-row-listed"),
      ).toBeTruthy();
      expect(screen.queryByText("Couldn't load tasks.")).toBeNull();
    };
    const held = heldReply(unavailable);
    server.serve(held.reply);

    await reread(server);
    expect(server.queryClient.isFetching()).toBe(1);
    expectQuietList();

    await held.release();
    expect(server.queryClient.isFetching()).toBe(0);
    expectQuietList();
  });

  it("shows the new-window dialog's own Refresh running and failing", async () => {
    const server = await historyServer(onePage);
    await mountNewWindowDialog(server);
    const refresh = screen.getByRole("button", { name: "Refresh tasks" });
    const held = heldReply(unavailable);
    server.serve(held.reply);

    fireEvent.click(refresh);
    await tick(SETTLE_MS);
    expect(refresh.hasAttribute("disabled")).toBe(true);
    expect(refresh.querySelector(".lucide-refresh-cw")).toBeNull();

    await held.release();
    expect(screen.getByText("Couldn't load tasks.")).toBeTruthy();
  });
});
