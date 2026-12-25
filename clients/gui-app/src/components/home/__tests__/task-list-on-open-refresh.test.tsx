import "fake-indexeddb/auto";
import "../../../../__tests__/test-browser-apis";
import {
  makeWrapper,
  routedHistoryElement,
  settledPoolHistoryPage,
  USER_ID,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import {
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
import { createElement, type ReactElement, type ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ListPinnedTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "@/components/chat/composer/picker/composer-picker-store";
import { useMentionItems } from "@/components/chat/composer/picker/use-mention-items";
import { DashboardTaskPicker } from "@/components/factory-dashboard/dashboard-task-picker";
import { OpenEpicInNewWindowDialog } from "@/components/layout/dialogs/desktop/open-epic-in-new-window-dialog";
import { CurrentTasksSection } from "@/components/home/current-tasks-section";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import { epicsSource } from "@/lib/commands/sources/epics.source";
import { rootCommandContext } from "@/lib/commands/test-support/root-command-context";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { HISTORY_SEARCH_DEBOUNCE_MS } from "@/lib/history-search";
import {
  historyReplicaAddress,
  historyReplicaService,
} from "@/lib/view-replica/history-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";

/** A list page of `ids`, all pinned, in the order given. */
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

/** The account's pinned order, which is a list of its own. */
function pinnedOrder(
  ids: ReadonlyArray<string>,
): () => Promise<ListPinnedTasksResponse> {
  return () =>
    Promise.resolve({
      version: "1",
      tasks: ids.map((id) => ({ ...row(id), pinned: true })),
    });
}

/** A computer whose list page and pinned order disagree on the order. */
async function homeServer(): Promise<HistoryServer> {
  const server = await historyServer(pinnedPage(["pin-a", "pin-b"]));
  server.servePinned(pinnedOrder(["pin-b", "pin-a"]));
  return server;
}

interface Home {
  readonly pinned: () => ReadonlyArray<string>;
  readonly showPane: (visible: boolean) => void;
}

async function mountHome(server: HistoryServer): Promise<Home> {
  const section = routedHistoryElement(server.queryClient, server.binding, () =>
    createElement(CurrentTasksSection),
  );
  const inPane = (visible: boolean): ReactElement =>
    createElement(PaneVisibilityContext.Provider, { value: visible }, section);
  const view = render(inPane(true));
  await server.settle();
  return {
    pinned: () =>
      screen.queryAllByText(/^pin-/).map((title) => title.textContent),
    showPane: (visible) => view.rerender(inPane(visible)),
  };
}

interface Palette {
  readonly type: (text: string) => Promise<void>;
  readonly close: () => void;
  /** As leaving a sub-page does: the sources mount again for this opening. */
  readonly remountSources: () => void;
}

/** One opening of the palette on `text`, with the context it is built with. */
function openPalette(server: HistoryServer, text: string): Palette {
  const Providers = makeWrapper(server.queryClient, server.binding);
  const context = rootCommandContext();
  let typed = text;
  const sources = () =>
    renderHook(() => epicsSource.useItems(context), {
      wrapper: ({ children }: { readonly children: ReactNode }) =>
        createElement(
          Providers,
          null,
          createElement(PaletteQueryProvider, { value: typed }, children),
        ),
    });
  let view = sources();
  return {
    type: async (next) => {
      typed = next;
      view.rerender();
      await tick(HISTORY_SEARCH_DEBOUNCE_MS);
      await server.settle();
    },
    close: () => view.unmount(),
    remountSources: () => {
      view.unmount();
      view = sources();
    },
  };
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

const PICKERS = [
  {
    picker: "the command palette",
    open: (server: HistoryServer): (() => void) =>
      openPalette(server, "").close,
  },
  { picker: "the dashboard task picker", open: openDashboardPicker },
];

function openMention(picker: ComposerPickerStore, sessionId: number): void {
  picker.getState().openPicker({
    sessionId,
    kind: "mention",
    slashScope: null,
    slashTrigger: null,
    range: { from: 0, to: 1 },
    query: "",
    commit: () => undefined,
    dismiss: null,
    focusEditor: null,
    clientRect: null,
  });
}

function typeMention(picker: ComposerPickerStore, query: string): void {
  const { sessionId } = picker.getState();
  if (sessionId === null) throw new Error("The menu is closed");
  picker.getState().updateRange({
    sessionId,
    range: { from: 0, to: query.length + 1 },
    query,
    slashScope: null,
    clientRect: null,
  });
}

/** Leaves the unsearched page held and older than a list shown keeps. */
async function holdOldPage(server: HistoryServer): Promise<void> {
  const palette = openPalette(server, "");
  await server.settle();
  palette.close();
  await tick(5_000);
}

/** The reads of the unsearched page since there were `before` of any. */
function defaultReads(server: HistoryServer, before: number): number {
  return server
    .reads()
    .slice(before)
    .filter((read) => read.filters?.query === undefined).length;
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
  await server.settle();
}

/** A read the list made itself, as another list on screen would cause. */
async function reread(server: HistoryServer): Promise<void> {
  act(() => {
    void server.queryClient.refetchQueries({ type: "active" });
  });
  await tick(0);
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
      const server = await homeServer();
      const home = await mountHome(server);
      expect(home.pinned()).toEqual(["pin-b", "pin-a"]);
      const before = server.reads().length;
      const pinnedBefore = server.pinnedReads();
      act(() => show(home, false));
      server.servePinned(pinnedOrder(["pin-a", "pin-b"]));

      await tick(60_000);
      expect(server.reads()).toHaveLength(before);
      expect(server.pinnedReads()).toBe(pinnedBefore);

      act(() => show(home, true));
      await server.settle();
      expect(server.reads()).toHaveLength(before + 1);
      expect(server.pinnedReads()).toBe(pinnedBefore + 1);
      expect(home.pinned()).toEqual(["pin-a", "pin-b"]);
    },
  );

  it("reads Home's page once per interval while visible, and not the pins", async () => {
    const server = await homeServer();
    await mountHome(server);
    const before = server.reads().length;
    const pinnedBefore = server.pinnedReads();

    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 1);
    await tick(15_000);
    expect(server.reads()).toHaveLength(before + 2);
    expect(server.pinnedReads()).toBe(pinnedBefore);
  });

  it("keeps the pinned order when the read on show fails", async () => {
    const server = await homeServer();
    const home = await mountHome(server);
    act(() => home.showPane(false));
    await tick(5_000);
    server.servePinned(() => Promise.reject(new Error("pins unavailable")));
    const pinnedBefore = server.pinnedReads();

    act(() => home.showPane(true));
    await server.settle();

    expect(server.pinnedReads()).toBe(pinnedBefore + 1);
    expect(home.pinned()).toEqual(["pin-b", "pin-a"]);
    expect(screen.queryByText("Some pinned tasks couldn't load.")).toBeNull();
  });

  it.each(PICKERS)(
    "reads once as $picker opens over an old page",
    async ({ open }) => {
      const server = await historyServer(onePage);
      await holdOldPage(server);
      const before = server.reads().length;

      open(server);
      await server.settle();
      expect(server.reads()).toHaveLength(before + 1);

      await tick(30_000);
      expect(server.reads()).toHaveLength(before + 1);
    },
  );

  it.each(PICKERS)(
    "reads nothing for $picker until its window is shown",
    async ({ open }) => {
      const server = await historyServer(onePage);
      await holdOldPage(server);
      const before = server.reads().length;
      act(() => setDesktopWindowOnScreen(false));

      open(server);
      await server.settle();
      expect(server.reads()).toHaveLength(before);

      act(() => setDesktopWindowOnScreen(true));
      await server.settle();
      expect(server.reads()).toHaveLength(before + 1);
    },
  );

  it("reads the unsearched page once in one opening of the palette", async () => {
    const server = await historyServer(onePage);
    await holdOldPage(server);
    const before = server.reads().length;

    const palette = openPalette(server, "");
    await server.settle();
    await palette.type("release");
    await palette.type(">");
    await tick(5_000);
    await palette.type("");

    expect(defaultReads(server, before)).toBe(1);
  });

  it("reads for the palette only once it shows tasks", async () => {
    const server = await historyServer(onePage);
    await holdOldPage(server);
    const before = server.reads().length;

    const palette = openPalette(server, ">");
    await server.settle();
    expect(server.reads()).toHaveLength(before);

    await palette.type("");
    expect(defaultReads(server, before)).toBe(1);
  });

  it("does not read again as the palette comes back from a sub-page", async () => {
    const server = await historyServer(onePage);
    await holdOldPage(server);
    const before = server.reads().length;
    const palette = openPalette(server, "");
    await server.settle();
    await tick(5_000);

    palette.remountSources();
    await server.settle();

    expect(server.reads()).toHaveLength(before + 1);
  });

  it.each([
    {
      listing: "a search",
      list: (picker: ComposerPickerStore) => typeMention(picker, "listed"),
    },
    {
      listing: "the Tasks step",
      list: (picker: ComposerPickerStore) =>
        picker.getState().setStep({
          kind: "provider",
          providerId: "epic",
          stepId: "root",
          workspacePath: null,
        }),
    },
  ])(
    "reads once per opening of the mention menu, when $listing lists tasks",
    async ({ list }) => {
      const server = await historyServer(onePage);
      await holdOldPage(server);
      const before = server.reads().length;
      const picker = createComposerPickerStore();
      renderHook(
        () =>
          useMentionItems({
            pickerStore: picker,
            hostClient: null,
            mentionRoots: [],
            currentEpicId: null,
            currentChatId: null,
          }),
        { wrapper: makeWrapper(server.queryClient, server.binding) },
      );
      const openMenu = async (sessionId: number): Promise<void> => {
        act(() => openMention(picker, sessionId));
        await server.settle();
      };
      const settled = async (change: () => void): Promise<void> => {
        act(change);
        await tick(HISTORY_SEARCH_DEBOUNCE_MS);
        await server.settle();
      };

      await openMenu(1);
      expect(server.reads()).toHaveLength(before);

      await settled(() => list(picker));
      expect(defaultReads(server, before)).toBe(1);

      await tick(5_000);
      await settled(() => typeMention(picker, "liste"));
      await tick(15_000);
      expect(defaultReads(server, before)).toBe(1);

      act(() => picker.getState().closeSession(1));
      await openMenu(2);
      await settled(() => list(picker));
      expect(defaultReads(server, before)).toBe(2);
    },
  );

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

  it("states the failure of a Refresh asked over a saved page", async () => {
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
    await mountNewWindowDialog(server);
    expect(screen.getByTestId("open-epic-new-window-row-saved")).toBeTruthy();
    expect(screen.queryByText("Couldn't load tasks.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Refresh tasks" }));
    await server.settle();

    expect(screen.getByText("Couldn't load tasks.")).toBeTruthy();
  });

  it("shows the new-window dialog's own Refresh running and failing", async () => {
    const server = await historyServer(onePage);
    await mountNewWindowDialog(server);
    const refresh = screen.getByRole("button", { name: "Refresh tasks" });
    const held = heldReply(unavailable);
    server.serve(held.reply);

    fireEvent.click(refresh);
    await tick(0);
    expect(refresh.hasAttribute("disabled")).toBe(true);
    expect(refresh.querySelector(".lucide-refresh-cw")).toBeNull();

    await held.release();
    expect(screen.getByText("Couldn't load tasks.")).toBeTruthy();
  });
});
