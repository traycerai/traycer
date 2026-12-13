/**
 * A thread's own menu in the Bots and Threads panels: Rename, Archive or
 * Unarchive, Share with task or Make private, and Delete, from the row's
 * context menu and its "...". The real tabs and rows over a real open-epic
 * store; only the writes the menu sends, the task's cloud chats and the
 * activity the host reports are replaced, so each write is a spy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  setCloudChats,
  setRunningChats,
} from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import { SET_CLOUD_CHAT_VISIBILITY_METHOD } from "@/hooks/epic/use-chat-sharing-support";
import { displayTitle } from "@/lib/display-title";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelThreadsTab } from "../task-panel-threads-tab";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { useOpenTaskBots } from "../use-task-bots";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostClientForHostIdMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).cloudChatQueriesMock(importOriginal),
);
vi.mock("@/lib/epic-selectors", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).epicSelectorsMock(importOriginal),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-older-host-update", () => ({
  useOlderHostUpdate: () => ({
    update: () => undefined,
    pending: false,
    writable: true,
    remotePending: false,
    remoteRequired: false,
    remoteRequested: false,
    localStatus: null,
    failure: null,
  }),
}));
vi.mock("@/hooks/host/use-host-provisioning-progress", () => ({
  useHostProvisioningProgress: () => null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const sends = vi.hoisted(() => ({
  archive: vi.fn(),
  archiveMany: vi.fn(),
  rename: vi.fn(),
  deleteChat: vi.fn(),
  visibility: vi.fn(),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChat: () => ({ mutate: sends.archive, isPending: false }),
  useEpicArchiveChats: () => ({
    mutateAsync: sends.archiveMany,
    isPending: false,
  }),
  useEpicRenameChat: () => ({ mutateAsync: sends.rename, isPending: false }),
  useEpicDeleteChat: () => ({
    mutateAsync: sends.deleteChat,
    isPending: false,
  }),
}));
vi.mock(
  "@/hooks/epic/use-epic-chat-visibility-mutations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-chat-visibility-mutations")
    >()),
    useEpicSetCloudChatVisibility: () => ({
      mutate: sends.visibility,
      isPending: false,
    }),
  }),
);

const EPIC_ID = "epic-thread-menu";
const HOST = "host-a";
const ME = "user-1";
const TAB = "tab-1";
const BOT = "bot-1";
const LIVE = "t-live";
const OLD_BOT = "bot-old";

function thread(id: string, title: string, overrides: Partial<ChatProjection>) {
  return chatProjection(id, {
    title,
    chatKind: "thread",
    threadOf: BOT,
    userId: ME,
    hostId: HOST,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

function bot(id: string, title: string, overrides: Partial<ChatProjection>) {
  return chatProjection(id, {
    title,
    chatKind: "bot",
    userId: ME,
    hostId: HOST,
    ...overrides,
  });
}

/** The task's own cloud row for a thread, task-visible or private. */
function published(
  chatId: string,
  visibility: "task" | "private",
): CloudChatSummary {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: ME },
    ownerHostId: "host-b",
    createdAt: 100,
    visibility,
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 300,
    headSha256: null,
    publishedAt: 300,
    throughRecordSeq: null,
    isOwnedByViewer: true,
  };
}

function warmTask(extra: ChatProjection[]): void {
  warmEpic(EPIC_ID, [
    bot(BOT, "Release helper", {}),
    thread(LIVE, "Live thread", {}),
    thread("t-old", "Old thread", { archivedAt: 50 }),
    bot(OLD_BOT, "Retired bot", { archivedAt: 40 }),
    thread("t-old-bot", "Retired bot thread", {
      threadOf: OLD_BOT,
      archivedAt: 41,
    }),
    ...extra,
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  act(() => {
    handle.store.setState({
      snapshotLoaded: true,
      permissionRole: "owner",
      connectionStatus: "open",
    });
  });
}

/** The task again, with more chats in it than the shared set holds. */
function warmTaskWith(extra: ChatProjection[]): void {
  coolAllEpics();
  warmTask(extra);
}

function setRole(role: "owner" | null): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({ permissionRole: role });
  });
}

function setConnection(status: "open" | "closed"): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({ connectionStatus: status });
  });
}

/** The chat migration's verdict: these chats are set aside, read-only. */
function setAside(chatIds: ReadonlyArray<string>): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: {
          runId: 1,
          quiet: false,
          outcome: "done",
          reason: null,
          kindlessAreUpdating: false,
          exemptChatIds: [],
          uncheckedChatIds: [],
          setAsideChatIds: chatIds.map((chatId) => ({
            ownerUserId: ME,
            chatId,
          })),
          counts: {
            labelled: 0,
            unchecked: 0,
            setAside: chatIds.length,
            waiting: 0,
          },
        },
        lastFinished: null,
      },
    });
  });
}

/** What the host's archive of a chat does to the task's rows. */
function markArchived(chatId: string, archivedAt: number): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [chatId]: { ...state.chats.byId[chatId], archivedAt },
        },
      },
    }));
  });
}

function Tabs(props: { readonly tab: "bots" | "threads" }) {
  const bots = useOpenTaskBots(EPIC_ID);
  return props.tab === "bots" ? (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={TAB}
      sessionHostId={HOST}
      bots={bots}
      frontBotId={null}
    />
  ) : (
    <TaskPanelThreadsTab epicId={EPIC_ID} tabId={TAB} bots={bots} />
  );
}

function renderTab(tab: "bots" | "threads", inDrawer: boolean): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TooltipProvider>
        <TooltipsSuppressedProvider value={false}>
          <EpicSessionContext
            value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
          >
            <TaskPanelDrawerContext value={inDrawer ? () => undefined : null}>
              <Tabs tab={tab} />
            </TaskPanelDrawerContext>
          </EpicSessionContext>
        </TooltipsSuppressedProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function showArchived(on: boolean): void {
  act(() => {
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(
        EPIC_ID,
        on ? CHAT_ARCHIVE_VISIBILITY.All : CHAT_ARCHIVE_VISIBILITY.Unarchived,
      );
  });
}

const MANAGE_METHODS = {
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.deleteChat": { major: 1, minor: 2 },
  "epic.renameChat": { major: 1, minor: 1 },
  [SET_CLOUD_CHAT_VISIBILITY_METHOD]: { major: 1, minor: 1 },
};

beforeEach(() => {
  for (const spy of Object.values(sends)) spy.mockReset();
  sends.rename.mockResolvedValue({});
  sends.archiveMany.mockResolvedValue([{ status: "fulfilled" }]);
  sends.deleteChat.mockResolvedValue({
    deleted: true,
    publicationChatId: null,
  });
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST, MANAGE_METHODS);
  setCloudChats([published(LIVE, "private")]);
  setRunningChats([]);
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: ME, userName: "Person", email: "person@example.com" },
    contextMetadata: { userId: ME, username: ME },
  });
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  useTaskPanelStore.setState({ threadFilterByTabId: {} });
  useLeftPanelStore.setState({ chatArchiveVisibilityByEpicId: {} });
  warmTask([]);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  resetNegotiatedManifests();
  setCloudChats([]);
  setRunningChats([]);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useBotLeavingStore.setState(useBotLeavingStore.getInitialState(), true);
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  useDesktopDialogStore.setState({ reportIssueAvailable: false });
});

function entryLabels(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent.trim());
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

async function openMore(chatId: string): Promise<void> {
  await userEvent
    .setup()
    .click(screen.getByTestId(`epic-sidebar-more-${chatId}`));
}

function openContext(chatId: string): void {
  fireEvent.contextMenu(
    screen.getByTestId(`task-panel-thread-menu-host-${chatId}`),
    {
      clientX: 40,
      clientY: 12,
    },
  );
}

type MenuKind = "more" | "context";
const OPENERS: Record<MenuKind, (chatId: string) => Promise<void> | void> = {
  more: openMore,
  context: openContext,
};

/** The test id of one entry in the menu a kind opens. */
function entryId(kind: MenuKind, entry: string, chatId: string): string {
  return kind === "more"
    ? `epic-sidebar-${entry}-${chatId}`
    : `epic-sidebar-context-${entry}-${chatId}`;
}

const THREAD_MENU = ["Rename", "Archive", "Share with task", "Delete"];

describe.each<MenuKind>(["more", "context"])(
  "an own thread in the Bots tab, from its %s menu",
  (kind) => {
    it("lists Rename, Archive, Share with task and Delete, in that order, and no New child agent or Copy ID", async () => {
      renderTab("bots", false);
      await OPENERS[kind](LIVE);

      expect(entryLabels()).toEqual(THREAD_MENU);
    });

    it("lists Make private for a task-visible thread", async () => {
      setCloudChats([published(LIVE, "task")]);
      renderTab("bots", false);
      await OPENERS[kind](LIVE);

      expect(entryLabels()).toEqual([
        "Rename",
        "Archive",
        "Make private",
        "Delete",
      ]);
    });

    it("archives that thread on its own host, and not its bot", async () => {
      renderTab("bots", false);
      await OPENERS[kind](LIVE);
      await userEvent
        .setup()
        .click(
          await screen.findByTestId(
            entryId(kind, "archive-item", LIVE).replace(
              "context-archive-item",
              "context-archive",
            ),
          ),
        );

      expect(sends.archive).toHaveBeenCalledTimes(1);
      expect(sends.archive).toHaveBeenCalledWith({
        epicId: EPIC_ID,
        chatId: LIVE,
        hostId: HOST,
        archived: true,
      });
    });

    it("soft-disables Archive with its reason while the thread works, and sends nothing", async () => {
      setRunningChats([LIVE]);
      renderTab("bots", false);
      await OPENERS[kind](LIVE);

      const archive = await screen.findByTestId(
        entryId(kind, "archive-item", LIVE).replace(
          "context-archive-item",
          "context-archive",
        ),
      );
      expect(isDisabled(archive)).toBe(true);
      expect(archive.textContent).toContain(
        "Can't archive while this thread is working",
      );
      await userEvent.setup().click(archive);
      expect(sends.archive).not.toHaveBeenCalled();
    });

    it("sets the thread's cloud row to task-visible from Share with task", async () => {
      renderTab("bots", false);
      await OPENERS[kind](LIVE);
      await userEvent
        .setup()
        .click(
          await screen.findByTestId(
            entryId(kind, "share-item", LIVE).replace(
              "context-share-item",
              "context-share",
            ),
          ),
        );

      expect(sends.visibility).toHaveBeenCalledWith({
        taskId: EPIC_ID,
        chatId: LIVE,
        visibility: "task",
      });
    });

    it("sets it back to private from Make private", async () => {
      setCloudChats([published(LIVE, "task")]);
      renderTab("bots", false);
      await OPENERS[kind](LIVE);
      await userEvent
        .setup()
        .click(
          await screen.findByTestId(
            entryId(kind, "share-item", LIVE).replace(
              "context-share-item",
              "context-share",
            ),
          ),
        );

      expect(sends.visibility).toHaveBeenCalledWith({
        taskId: EPIC_ID,
        chatId: LIVE,
        visibility: "private",
      });
    });

    it("disables Share with task, with the unpublished reason, when the thread has no cloud row", async () => {
      setCloudChats([]);
      renderTab("bots", false);
      await OPENERS[kind](LIVE);

      const share = await screen.findByTestId(
        entryId(kind, "share-item", LIVE).replace(
          "context-share-item",
          "context-share",
        ),
      );
      expect(isDisabled(share)).toBe(true);
      expect(share.textContent).toContain("Publishes shortly");
      await userEvent.setup().click(share);
      expect(sends.visibility).not.toHaveBeenCalled();
    });

    it("shows every entry disabled to a person who cannot edit", async () => {
      setRole(null);
      renderTab("bots", false);
      await OPENERS[kind](LIVE);

      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent.trim())).toEqual(THREAD_MENU);
      for (const item of items) expect(isDisabled(item)).toBe(true);
    });

    it("opens the delete confirmation, and deleting deletes that thread only", async () => {
      renderTab("bots", false);
      await OPENERS[kind](LIVE);
      const user = userEvent.setup();
      await user.click(
        await screen.findByTestId(entryId(kind, "delete", LIVE)),
      );

      expect(sends.deleteChat).not.toHaveBeenCalled();
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(/Live thread/)).not.toBeNull();
      await user.click(within(dialog).getByRole("button", { name: "Delete" }));

      await waitFor(() => {
        expect(sends.deleteChat).toHaveBeenCalledTimes(1);
      });
      expect(sends.deleteChat).toHaveBeenCalledWith({
        epicId: EPIC_ID,
        chatId: LIVE,
        hostId: HOST,
      });
    });

    it("renames: an input replaces the row, Enter sends the new title", async () => {
      renderTab("bots", false);
      await OPENERS[kind](LIVE);
      const user = userEvent.setup();
      await user.click(
        await screen.findByTestId(entryId(kind, "rename", LIVE)),
      );

      const input = await screen.findByTestId(
        `task-panel-thread-rename-input-${LIVE}`,
      );
      await user.clear(input);
      await user.type(input, "Renamed thread{Enter}");

      await waitFor(() => {
        expect(sends.rename).toHaveBeenCalledTimes(1);
      });
      expect(sends.rename).toHaveBeenCalledWith({
        epicId: EPIC_ID,
        chatId: LIVE,
        title: "Renamed thread",
        hostId: HOST,
      });
    });

    it("cancels a rename on Escape, sending nothing", async () => {
      renderTab("bots", false);
      await OPENERS[kind](LIVE);
      const user = userEvent.setup();
      await user.click(
        await screen.findByTestId(entryId(kind, "rename", LIVE)),
      );

      const input = await screen.findByTestId(
        `task-panel-thread-rename-input-${LIVE}`,
      );
      await user.type(input, "x{Escape}");

      expect(
        screen.queryByTestId(`task-panel-thread-rename-input-${LIVE}`),
      ).toBeNull();
      expect(screen.queryByText("Live thread")).not.toBeNull();
      expect(sends.rename).not.toHaveBeenCalled();
    });
  },
);

describe("the thread's menu on a phone", () => {
  it("shows the more button without hover", () => {
    renderTab("bots", true);

    const more = screen.getByTestId(`epic-sidebar-more-${LIVE}`);
    expect(more.className).toContain("opacity-100");
    expect(more.getAttribute("aria-label")).toBe(
      "Thread actions for Live thread",
    );
  });
});

describe("a thread in the Threads tab", () => {
  it.each<MenuKind>(["more", "context"])(
    "offers the same menu from its %s menu",
    async (kind) => {
      renderTab("threads", false);
      await OPENERS[kind](LIVE);

      expect(entryLabels()).toEqual(THREAD_MENU);
    },
  );

  it("archives that thread on its own host", async () => {
    renderTab("threads", false);
    await openMore(LIVE);
    await userEvent
      .setup()
      .click(await screen.findByTestId(`epic-sidebar-archive-item-${LIVE}`));

    expect(sends.archive).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: LIVE,
      hostId: HOST,
      archived: true,
    });
  });
});

describe("Show archived in the Bots tab", () => {
  it("lists an archived thread of a live bot under it, beside the N archived threads line", () => {
    showArchived(true);
    renderTab("bots", false);

    const rows = screen.getAllByTestId("task-panel-archived-thread-row");
    const old = rows.find((row) => row.dataset.chatId === "t-old");
    expect(old?.textContent).toContain("Old thread");
    expect(
      screen.getByTestId("task-panel-archived-threads-row").textContent,
    ).toContain("1 archived thread");
    expect(
      within(screen.getByTestId("task-panel-archived-threads-row")).getByRole(
        "button",
        { name: "Restore" },
      ),
    ).not.toBeNull();
  });

  it("offers Unarchive and Delete on it, and Unarchive restores that thread", async () => {
    setCloudChats([published("t-old", "private")]);
    showArchived(true);
    renderTab("bots", false);
    await openMore("t-old");

    expect(entryLabels()).toEqual([
      "Rename",
      "Unarchive",
      "Share with task",
      "Delete",
    ]);
    await userEvent
      .setup()
      .click(await screen.findByTestId("epic-sidebar-archive-item-t-old"));
    expect(sends.archive).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: "t-old",
      hostId: HOST,
      archived: false,
    });
  });

  it("lists an archived bot's archived threads under its row", () => {
    showArchived(true);
    renderTab("bots", false);

    const botRow = screen.getByTestId("task-panel-archived-bot-row");
    expect(botRow.dataset.chatId).toBe(OLD_BOT);
    const rows = screen.getAllByTestId("task-panel-archived-thread-row");
    expect(rows.map((row) => row.dataset.chatId)).toContain("t-old-bot");
  });

  it("lists no archived thread row while Show archived is off", () => {
    renderTab("bots", false);

    expect(screen.queryAllByTestId("task-panel-archived-thread-row")).toEqual(
      [],
    );
    expect(screen.queryByTestId("task-panel-archived-threads-row")).toBeNull();
  });
});

describe("a thread row with no menu", () => {
  it("is a set-aside thread", () => {
    renderTab("bots", false);
    setAside([LIVE]);

    const row = screen.getAllByTestId("task-panel-thread-row")[0];
    expect(row.dataset.chatPowers).toBe("set-aside");
    expect(screen.queryByTestId(`epic-sidebar-more-${LIVE}`)).toBeNull();
    fireEvent.contextMenu(row);
    expect(screen.queryAllByRole("menuitem")).toEqual([]);
  });
});

describe("an archived set-aside thread", () => {
  it.each([
    { whose: "a live bot's", chatId: "t-old" },
    { whose: "an archived bot's", chatId: "t-old-bot" },
  ])(
    "under $whose bot offers Report alone: no menu host, no more button, no context menu",
    ({ chatId }) => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      showArchived(true);
      renderTab("bots", false);
      setAside([chatId]);

      const row = screen
        .getAllByTestId("task-panel-archived-thread-row")
        .find((candidate) => candidate.dataset.chatId === chatId);
      if (row === undefined) throw new Error("no archived thread row");
      expect(row.dataset.chatPowers).toBe("set-aside");
      expect(
        screen.queryByTestId(`task-panel-thread-menu-host-${chatId}`),
      ).toBeNull();
      expect(screen.queryByTestId(`epic-sidebar-more-${chatId}`)).toBeNull();
      fireEvent.contextMenu(row);
      expect(screen.queryAllByRole("menuitem")).toEqual([]);
      expect(
        within(row).getByRole("button", { name: "Report issue" }),
      ).not.toBeNull();
    },
  );
});

describe("a live thread that turns set-aside while its menu is open", () => {
  it("closes the menu and sends nothing", async () => {
    renderTab("bots", false);
    await openMore(LIVE);
    expect(entryLabels()).toEqual(THREAD_MENU);

    setAside([LIVE]);

    expect(screen.queryAllByRole("menuitem")).toEqual([]);
    expect(screen.queryByTestId(`epic-sidebar-more-${LIVE}`)).toBeNull();
    expect(sends.archive).not.toHaveBeenCalled();
    expect(sends.deleteChat).not.toHaveBeenCalled();
  });

  it("closes the delete confirmation and sends no delete", async () => {
    renderTab("bots", false);
    await openMore(LIVE);
    await userEvent
      .setup()
      .click(await screen.findByTestId(`epic-sidebar-delete-${LIVE}`));
    expect(await screen.findByRole("dialog")).not.toBeNull();

    setAside([LIVE]);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(sends.deleteChat).not.toHaveBeenCalled();
  });
});

describe("Show archived lists every archived thread, titled or not", () => {
  const FALLBACK = displayTitle("", "thread");

  function archivedRow(chatId: string): HTMLElement {
    const row = screen
      .getAllByTestId("task-panel-archived-thread-row")
      .find((candidate) => candidate.dataset.chatId === chatId);
    if (row === undefined) throw new Error(`no archived row for ${chatId}`);
    return row;
  }

  it.each([
    { what: "an untitled thread", extra: {} },
    {
      what: "an untitled thread with an anchor message",
      extra: { anchorMessageId: "message-1" },
    },
  ])(
    "lists $what with its fallback title, its menu and its place in the count and in Restore",
    async ({ extra }) => {
      setCloudChats([published("t-blank", "private")]);
      warmTaskWith([thread("t-blank", "", { archivedAt: 60, ...extra })]);
      showArchived(true);
      renderTab("bots", false);

      expect(archivedRow("t-blank").textContent).toContain(FALLBACK);
      const line = screen.getByTestId("task-panel-archived-threads-row");
      expect(line.textContent).toContain("2 archived threads");
      await openMore("t-blank");
      expect(entryLabels()).toEqual([
        "Rename",
        "Unarchive",
        "Share with task",
        "Delete",
      ]);

      await userEvent.setup().keyboard("{Escape}");
      await userEvent
        .setup()
        .click(within(line).getByRole("button", { name: "Restore" }));
      await waitFor(() => {
        expect(sends.archiveMany).toHaveBeenCalledTimes(1);
      });
      const [call] = sends.archiveMany.mock.calls[0] as [
        { chats: ReadonlyArray<{ chatId: string }> },
      ];
      expect(call.chats.map((chat) => chat.chatId).sort()).toEqual([
        "t-blank",
        "t-old",
      ]);
    },
  );

  it("keeps a live untitled anchored thread's row, with Unarchive and Delete, once it is archived from its own menu", async () => {
    setCloudChats([published("t-anchored", "private")]);
    warmTaskWith([thread("t-anchored", "", { anchorMessageId: "message-2" })]);
    showArchived(true);
    renderTab("bots", false);
    await openMore("t-anchored");
    await userEvent
      .setup()
      .click(await screen.findByTestId("epic-sidebar-archive-item-t-anchored"));
    expect(sends.archive).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      chatId: "t-anchored",
      hostId: HOST,
      archived: true,
    });

    markArchived("t-anchored", 70);

    expect(archivedRow("t-anchored").textContent).toContain(FALLBACK);
    await openMore("t-anchored");
    expect(entryLabels()).toEqual([
      "Rename",
      "Unarchive",
      "Share with task",
      "Delete",
    ]);
    expect(
      screen.getByTestId("task-panel-archived-threads-row").textContent,
    ).toContain("2 archived threads");
  });

  it("lists a titled archived thread under an untitled archived bot, with the bot's own row and fallback title", async () => {
    warmTaskWith([
      bot("bot-blank", "", { archivedAt: 42 }),
      thread("t-kept", "Kept thread", {
        threadOf: "bot-blank",
        archivedAt: 43,
      }),
    ]);
    showArchived(true);
    renderTab("bots", false);

    const botRow = screen
      .getAllByTestId("task-panel-archived-bot-row")
      .find((candidate) => candidate.dataset.chatId === "bot-blank");
    if (botRow === undefined) throw new Error("no archived row for the bot");
    expect(botRow.textContent).toContain(displayTitle("", "bot"));
    expect(botRow.textContent).toContain("1 thread");
    expect(archivedRow("t-kept").textContent).toContain("Kept thread");

    await userEvent
      .setup()
      .click(within(botRow).getByRole("button", { name: "Restore" }));
    await waitFor(() => {
      expect(sends.archiveMany).toHaveBeenCalledTimes(2);
    });
    const [threads] = sends.archiveMany.mock.calls[1] as [
      { chats: ReadonlyArray<{ chatId: string }> },
    ];
    expect(threads.chats.map((chat) => chat.chatId)).toEqual(["t-kept"]);
  });

  it("lists neither an agent that states a parent bot nor a chat the host is still moving", () => {
    warmTaskWith([
      chatProjection("agent-typed", {
        title: "Typed agent",
        chatKind: "agent",
        threadOf: BOT,
        hostId: HOST,
        userId: ME,
        archivedAt: 80,
      }),
      thread("t-moving", "Moving thread", {
        archivedAt: 81,
        pendingMove: true,
      }),
    ]);
    showArchived(true);
    renderTab("bots", false);

    expect(
      screen
        .getAllByTestId("task-panel-archived-thread-row")
        .map((row) => row.dataset.chatId)
        .sort(),
    ).toEqual(["t-old", "t-old-bot"]);
    expect(
      screen.getByTestId("task-panel-archived-threads-row").textContent,
    ).toContain("1 archived thread");
  });
});

describe.each<{ tab: "bots" | "threads" }>([
  { tab: "bots" },
  { tab: "threads" },
])("an open delete confirmation in the $tab tab", ({ tab }) => {
  async function openConfirmation(): Promise<void> {
    renderTab(tab, false);
    await openMore(LIVE);
    await userEvent
      .setup()
      .click(await screen.findByTestId(`epic-sidebar-delete-${LIVE}`));
    expect(await screen.findByRole("dialog")).not.toBeNull();
  }

  it("closes when the person is demoted to a viewer, and sends no delete", async () => {
    await openConfirmation();

    setRole(null);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(sends.deleteChat).not.toHaveBeenCalled();
  });

  it("closes when the connection closes, and sends no delete", async () => {
    await openConfirmation();

    setConnection("closed");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(sends.deleteChat).not.toHaveBeenCalled();
  });
});
